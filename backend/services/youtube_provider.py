"""YouTube 视频提供者：yt-dlp + impersonate 浏览器指纹。

实现思路：
yt-dlp extract_info / download，开启 `impersonate` 让 yt-dlp 走 curl_cffi
模拟 Chrome 浏览器的 TLS/SSL 指纹，绕过 YouTube 对 Python urllib SSL 指纹的拦截。
动态读取代理配置（用户设置 > 环境变量 > Windows 注册表），修改代理后即时生效无需重启。
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import sys
import tempfile
import time
import uuid
from pathlib import Path

import yt_dlp

from ..config import DOWNLOAD_DIR, FFMPEG_PATH
from ._filename_utils import safe_filename as _safe_filename, unique_output_path
from ._url_utils import extract_url, match_domain
from .bili_config import bili_config


logger = logging.getLogger("youtube")
if not logger.handlers:
    _h = logging.StreamHandler()
    _h.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(_h)
    logger.setLevel(logging.INFO)
    logger.propagate = False


def get_effective_proxy() -> str | None:
    """动态获取生效代理，优先级：应用设置 > 环境变量 > Windows 系统注册表代理。"""
    # 1. 应用设置面板配置（即时生效）
    configured = bili_config.get_proxy()
    if configured:
        return configured

    # 2. 环境变量（跨平台）
    for key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
        v = os.environ.get(key)
        if v:
            return v

    # 3. Windows 注册表系统代理
    if sys.platform == "win32":
        try:
            import winreg
            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            ) as key:
                enable, _ = winreg.QueryValueEx(key, "ProxyEnable")
                if enable == 1:
                    server, _ = winreg.QueryValueEx(key, "ProxyServer")
                    if server:
                        if "=" in server:
                            for part in server.split(";"):
                                if part.startswith("https="):
                                    return part[6:]
                                if part.startswith("http="):
                                    return part[5:]
                            return server.split("=")[-1]
                        return f"http://{server}"
        except Exception:
            pass
    return None


def _make_impersonate_target():
    """构造 yt-dlp impersonate 目标（Chrome 浏览器）。"""
    try:
        from yt_dlp.networking.impersonate import ImpersonateTarget
        import curl_cffi  # noqa: F401
        return ImpersonateTarget(client="chrome")
    except (ImportError, ModuleNotFoundError) as e:
        logger.warning(f"[youtube] impersonate 不可用({e})，将走默认网络层")
        return None


_IMPERSONATE = _make_impersonate_target()


class YouTubeError(Exception):
    """YouTube 解析或下载过程中的错误，带 stage 属性标识失败阶段。"""

    def __init__(self, message: str, stage: str = "unknown") -> None:
        super().__init__(message)
        self.stage = stage


class YouTubeCancelledError(YouTubeError):
    """用户主动取消 YouTube 下载。"""


def _yt_cache_dir(task_id: str | None) -> Path:
    key = re.sub(r"[^0-9A-Za-z_-]", "", task_id or "") or uuid.uuid4().hex[:12]
    return Path(tempfile.gettempdir()) / "videofetcher_cache" / f"yt_{key}"


def cleanup_youtube_cache(task_id: str | None) -> None:
    """清理 YouTube 任务临时缓存目录。"""
    if not task_id:
        return
    try:
        d = _yt_cache_dir(task_id)
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)
    except OSError:
        pass


_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")
_SUBTITLE_EXTS = {".vtt", ".srt", ".ass", ".ssa", ".lrc", ".ttml", ".srv1", ".srv2", ".srv3", ".json3"}
_PREFERRED_AUTO_SUBS = ("zh-Hans", "zh-CN", "zh-Hant", "zh-TW", "en", "ja", "ko")


def _strip_ansi(s: str) -> str:
    return _ANSI_RE.sub("", s)


def _apply_default_opts(opts: dict) -> str | None:
    """注入动态代理与浏览器指纹，返回当前生效代理。"""
    proxy = get_effective_proxy()
    if proxy:
        opts["proxy"] = proxy
    if _IMPERSONATE:
        opts["impersonate"] = _IMPERSONATE
    return proxy


def is_youtube(url: str) -> bool:
    """判断 URL（或分享文本）是否为 YouTube 链接。"""
    cleaned = extract_url(url)
    return match_domain(cleaned, "youtube.com", "youtu.be")


def _log_stage(stage: str, ok: bool, elapsed: float, **extra) -> None:
    status = "ok" if ok else "FAIL"
    msg = f"[youtube] stage={stage} {status} elapsed={elapsed:.2f}s"
    if extra:
        msg += " " + " ".join(f"{k}={v}" for k, v in extra.items())
    if ok:
        logger.info(msg)
    else:
        logger.warning(msg)


def _log_enter(stage: str, **extra) -> None:
    msg = f"[youtube] stage={stage} ENTER"
    if extra:
        msg += " " + " ".join(f"{k}={v}" for k, v in extra.items())
    logger.info(msg)


def _codec_priority(vcodec: str, ext: str) -> int:
    """同高度流排序优先级：优先 H.264 (avc1) + mp4，兼容性最好。"""
    vc = (vcodec or "").lower()
    score = 0
    if "avc1" in vc or "h264" in vc:
        score += 30
    elif "vp9" in vc or "vp09" in vc:
        score += 20
    elif "av01" in vc:
        score += 10
    if (ext or "").lower() == "mp4":
        score += 5
    return score


def _normalize_subtitles(info: dict) -> list[dict]:
    """将 yt-dlp subtitles / automatic_captions 规范化为 [{lang, name, auto_generated}]。"""
    result: list[dict] = []
    seen: set[str] = set()

    def _label(lang: str, entries) -> str:
        if isinstance(entries, list) and entries:
            first = entries[0]
            if isinstance(first, dict) and first.get("name"):
                return str(first["name"])
        return lang

    manual = info.get("subtitles") or {}
    for lang, entries in manual.items():
        if lang in seen or lang == "live_chat":
            continue
        seen.add(lang)
        result.append({
            "lang": lang,
            "name": _label(lang, entries),
            "auto_generated": False,
        })

    auto = info.get("automatic_captions") or {}
    # 自动字幕通常有 100+ 语种，优先展示常用语言，避免前端刷屏
    auto_langs = [l for l in _PREFERRED_AUTO_SUBS if l in auto]
    if not auto_langs:
        auto_langs = list(auto.keys())[:6]
    for lang in auto_langs:
        if lang in seen:
            continue
        seen.add(lang)
        result.append({
            "lang": lang,
            "name": _label(lang, auto.get(lang)),
            "auto_generated": True,
        })

    return result


def _normalize_info(info: dict, url: str) -> dict:
    """把 yt-dlp info 字典转为与 B站统一的结构（按高度去重并保留最优编码）。"""
    best_by_height: dict[int, tuple[tuple, dict]] = {}
    for f in info.get("formats", []) or []:
        vcodec = f.get("vcodec")
        ext = str(f.get("ext") or "")
        height = int(f.get("height") or 0)
        if not vcodec or vcodec == "none" or height <= 0 or ext == "mhtml":
            continue
        fps = round(float(f.get("fps") or 0), 2)
        tbr = float(f.get("tbr") or f.get("vbr") or 0)
        rank = (_codec_priority(str(vcodec), ext), fps, tbr)
        item = {
            "id": str(f.get("format_id") or f.get("id") or ""),
            "resolution": f"{height}p",
            "height": height,
            "ext": "mp4",
            "filesize": int(f.get("filesize") or f.get("filesize_approx") or 0),
            "vcodec": str(vcodec),
            "acodec": str(f.get("acodec") or "none"),
            "fps": fps,
        }
        prev = best_by_height.get(height)
        if prev is None or rank > prev[0]:
            best_by_height[height] = (rank, item)

    formats = [
        best_by_height[h][1]
        for h in sorted(best_by_height.keys(), reverse=True)
    ]

    return {
        "title": info.get("title", ""),
        "part_title": "",
        "thumbnail": info.get("thumbnail", ""),
        "duration": int(info.get("duration") or 0),
        "uploader": info.get("uploader") or info.get("channel", ""),
        "url": info.get("webpage_url") or url,
        "platform": "youtube",
        "formats": formats,
        "subtitles": _normalize_subtitles(info),
        "pages": [],
        "current_page": 1,
    }


def parse_youtube(url: str) -> dict:
    """解析 YouTube 视频元数据，返回与 B站统一结构字典。"""
    cleaned_url = extract_url(url)
    opts: dict = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
    }
    proxy = _apply_default_opts(opts)

    start = time.time()
    _log_enter("extract_info", url=cleaned_url)
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(cleaned_url, download=False)
        _log_stage("extract_info", True, time.time() - start)
        return _normalize_info(info, cleaned_url)
    except Exception as e:
        err = str(e)
        err_lower = err.lower()
        _log_stage("extract_info", False, time.time() - start, error=err)
        if "ssl" in err_lower or "eof" in err_lower or "timed out" in err_lower:
            if not proxy:
                raise YouTubeError(
                    "网络连接失败，请先在设置中配置代理地址或开启系统代理",
                    stage="extract_info",
                ) from e
            raise YouTubeError(
                f"网络连接失败，请检查代理 {proxy} 是否正常运行",
                stage="extract_info",
            ) from e
        raise YouTubeError(f"解析失败：{err}", stage="extract_info") from e


def _make_progress_hook(progress_callback, multi_stream: bool = True, cancel_event=None):
    """构造 yt-dlp progress_hook：平滑单调映射双流进度，并支持即时取消。"""
    state = {"stream_idx": 0, "last_emit": 0.0}

    def _hook(d):
        if cancel_event is not None and cancel_event.is_set():
            raise YouTubeCancelledError("任务已取消", stage="download")
        try:
            status = d.get("status")
            if status == "downloading":
                now = time.monotonic()
                raw_percent = str(d.get("_percent_str", "0"))
                percent_str = _strip_ansi(raw_percent).strip().rstrip("%").strip()
                try:
                    raw_pct = float(percent_str)
                except (ValueError, TypeError):
                    raw_pct = 0.0

                if now - state["last_emit"] < 0.2 and raw_pct < 99.5:
                    return
                state["last_emit"] = now

                if multi_stream:
                    if state["stream_idx"] == 0:
                        mapped = raw_pct * 0.82
                    else:
                        mapped = 82.0 + raw_pct * 0.13
                else:
                    mapped = raw_pct * 0.90

                speed = _strip_ansi(str(d.get("_speed_str", ""))).strip()
                eta = _strip_ansi(str(d.get("_eta_str", ""))).strip()
                if speed in ("Unknown B/s", "N/A"):
                    speed = ""
                if eta in ("Unknown", "N/A"):
                    eta = ""

                if progress_callback:
                    progress_callback({
                        "status": "downloading",
                        "percent": min(95, int(mapped)),
                        "speed": speed,
                        "eta": eta,
                    })
            elif status == "finished":
                state["stream_idx"] += 1
                if progress_callback and (not multi_stream or state["stream_idx"] >= 2):
                    progress_callback({
                        "status": "merging",
                        "percent": 95,
                        "speed": "处理中",
                        "eta": "",
                    })
        except YouTubeCancelledError:
            raise
        except Exception:
            pass

    return _hook


def _publish_from_cache(cache_dir: Path, expected_stem: str, ext: str, final_stem: str) -> str:
    """将 yt-dlp 在任务缓存目录生成的成品（及字幕）移动到 DOWNLOAD_DIR，并清理缓存目录。"""
    candidates = [
        p for p in cache_dir.iterdir()
        if p.is_file() and p.name.startswith(expected_stem) and not p.name.endswith(".part")
    ]
    media = [p for p in candidates if p.suffix.lower() not in _SUBTITLE_EXTS]
    exact_ext = [p for p in media if p.suffix.lower() == ext.lower()]
    matches = exact_ext or media
    if not matches:
        raise YouTubeError("下载完成后未找到输出文件", stage="download")
    matches.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    src = matches[0]
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    target = unique_output_path(DOWNLOAD_DIR, final_stem, src.suffix or ext)
    shutil.move(str(src), str(target))

    # 同步移动附带字幕
    for sub in candidates:
        if sub.suffix.lower() in _SUBTITLE_EXTS and sub.exists():
            sub_target = target.with_name(target.stem + sub.name[len(expected_stem):])
            try:
                shutil.move(str(sub), str(sub_target))
            except OSError:
                pass

    shutil.rmtree(cache_dir, ignore_errors=True)
    return str(target)


def download_youtube(
    url: str,
    format_id,
    download_subtitles: bool,
    progress_callback,
    parsed_info: dict | None = None,
    task_id: str | None = None,
    cancel_event=None,
) -> str:
    """下载 YouTube 视频并合并为 mp4（支持取消与跨失败断点续传）。"""
    if cancel_event is not None and cancel_event.is_set():
        raise YouTubeCancelledError("任务已取消", stage="download")

    cleaned_url = extract_url(url)
    info = parsed_info if parsed_info else parse_youtube(cleaned_url)
    safe_title = _safe_filename(info.get("title") or "", "video")
    persistent_cache = bool(task_id)
    cache_dir = _yt_cache_dir(task_id)
    cache_dir.mkdir(parents=True, exist_ok=True)
    work_stem = "media"
    outtmpl = str(cache_dir / f"{work_stem}.%(ext)s")

    if format_id:
        fmt = f"{format_id}+bestaudio[ext=m4a]/{format_id}+bestaudio/{format_id}/best"
    else:
        fmt = "bestvideo*+bestaudio/best"

    opts: dict = {
        "outtmpl": outtmpl,
        "ffmpeg_location": FFMPEG_PATH,
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "continuedl": True,
        "retries": 5,
        "fragment_retries": 5,
        "merge_output_format": "mp4",
        "format": fmt,
        "writesubtitles": bool(download_subtitles),
        "writeautomaticsub": bool(download_subtitles),
        "subtitleslangs": ["zh-Hans", "zh-CN", "en"],
    }
    _apply_default_opts(opts)
    opts["progress_hooks"] = [_make_progress_hook(progress_callback, multi_stream=True, cancel_event=cancel_event)]

    try:
        _run_ytdlp_download(cleaned_url, opts, "download", format_tag=format_id or "best")
        if cancel_event is not None and cancel_event.is_set():
            raise YouTubeCancelledError("任务已取消", stage="download")
        return _publish_from_cache(cache_dir, work_stem, ".mp4", safe_title)
    except YouTubeCancelledError:
        shutil.rmtree(cache_dir, ignore_errors=True)
        raise
    except Exception:
        if not persistent_cache:
            shutil.rmtree(cache_dir, ignore_errors=True)
        raise


def download_youtube_audio(
    url: str,
    progress_callback,
    parsed_info: dict | None = None,
    task_id: str | None = None,
    cancel_event=None,
) -> str:
    """仅下载 YouTube 音频并转码为 mp3（支持取消与跨失败断点续传）。"""
    if cancel_event is not None and cancel_event.is_set():
        raise YouTubeCancelledError("任务已取消", stage="download")

    cleaned_url = extract_url(url)
    info = parsed_info if parsed_info else parse_youtube(cleaned_url)
    safe_title = _safe_filename(info.get("title") or "", "audio")
    persistent_cache = bool(task_id)
    cache_dir = _yt_cache_dir(task_id)
    cache_dir.mkdir(parents=True, exist_ok=True)
    work_stem = "audio"
    outtmpl = str(cache_dir / f"{work_stem}.%(ext)s")

    opts: dict = {
        "outtmpl": outtmpl,
        "ffmpeg_location": FFMPEG_PATH,
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "continuedl": True,
        "retries": 5,
        "fragment_retries": 5,
        "format": "bestaudio/best",
        "postprocessors": [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "2",
            },
        ],
    }
    _apply_default_opts(opts)
    opts["progress_hooks"] = [_make_progress_hook(progress_callback, multi_stream=False, cancel_event=cancel_event)]

    try:
        _run_ytdlp_download(cleaned_url, opts, "download", format_tag="bestaudio")
        if cancel_event is not None and cancel_event.is_set():
            raise YouTubeCancelledError("任务已取消", stage="download")
        return _publish_from_cache(cache_dir, work_stem, ".mp3", safe_title)
    except YouTubeCancelledError:
        shutil.rmtree(cache_dir, ignore_errors=True)
        raise
    except Exception:
        if not persistent_cache:
            shutil.rmtree(cache_dir, ignore_errors=True)
        raise


def _run_ytdlp_download(url: str, opts: dict, stage: str, format_tag=None) -> None:
    start = time.time()
    _log_enter(stage, url=url, format=format_tag if format_tag is not None else "")
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.download([url])
    except YouTubeCancelledError:
        raise
    except Exception as e:
        _log_stage(stage, False, time.time() - start, error=str(e))
        raise YouTubeError(f"下载失败：{e}", stage=stage) from e


def _locate_download(expected_path: str, stem: str, ext: str) -> str:
    """定位下载产物：优先精确匹配，回退时排除字幕文件。"""
    if os.path.exists(expected_path):
        actual_path = expected_path
    else:
        candidates = [
            p for p in Path(DOWNLOAD_DIR).iterdir()
            if p.is_file() and p.name.startswith(stem) and p.suffix.lower() not in _SUBTITLE_EXTS
        ]
        exact_ext = [p for p in candidates if p.suffix.lower() == ext.lower()]
        matches = exact_ext or candidates
        if not matches:
            raise YouTubeError("下载完成后未找到输出文件", stage="download")
        matches.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        actual_path = str(matches[0])

    bytes_size = 0
    try:
        bytes_size = os.path.getsize(actual_path)
    except OSError:
        pass
    _log_stage("download", True, 0, bytes=bytes_size, file=actual_path)
    return actual_path
