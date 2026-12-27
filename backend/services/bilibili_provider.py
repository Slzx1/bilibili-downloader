"""B站专用数据提供者：直接调用 B站官方 API，绕过 yt-dlp 的 412 反爬问题。

实现思路（逆向 B站 Web 端接口流程）：
1. 规范化 URL，支持 b23.tv 短链重定向、裸 BV 号、分享文案与 ?p=N 分P 参数
2. 访问 B站首页，从响应 Set-Cookie 获取 buvid3（风控指纹，无需登录），并注入已保存登录态
3. 调用 /x/web-interface/view 拿到视频元数据与全部分P列表（pages）
4. 调用 /x/player/playurl 拿到指定分P的 DASH 视频流和音频流 URL
5. 用 requests 流式下载 video + audio 分片（支持断点续传与实时速率/ETA 计算），再用 ffmpeg 合并为 mp4
"""
from __future__ import annotations

import re
import shutil
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import requests

from ..config import DOWNLOAD_DIR
from ._filename_utils import safe_filename as _safe_filename, unique_output_path
from ._url_utils import extract_url, match_domain
from .bili_config import bili_config
from .merger import merge_audio_video, convert_to_mp3, MergeError, MergeCancelledError


class BiliError(Exception):
    """B站解析或下载过程中的错误。"""


class BiliCancelledError(BiliError):
    """用户主动取消 B站下载。"""


_RETRY_BACKOFF_SECONDS = (2, 4, 8, 12, 16)
_CONTENT_RANGE_TOTAL_RE = re.compile(r"/(\d+)\s*$")


def _task_cache_dir(task_id: str | None) -> Path:
    key = re.sub(r"[^0-9A-Za-z_-]", "", task_id or "") or uuid.uuid4().hex[:12]
    return Path(tempfile.gettempdir()) / "videofetcher_cache" / key


def cleanup_bili_cache(task_id: str | None) -> None:
    """清理指定任务的临时分片缓存目录（容忍不存在）。"""
    if not task_id:
        return
    try:
        cache_dir = _task_cache_dir(task_id)
        if cache_dir.exists():
            shutil.rmtree(cache_dir, ignore_errors=True)
    except OSError:
        pass


# 浏览器伪装头
_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Referer": "https://www.bilibili.com",
    "Origin": "https://www.bilibili.com",
}

_BVID_RE = re.compile(r"BV[0-9A-Za-z]{10}")
_AVID_RE = re.compile(r"(?:^|[/?&])av(\d+)", re.IGNORECASE)


def is_bilibili(url: str) -> bool:
    """判断 URL（或分享文案/裸 BV 号）是否为 B站链接。"""
    cleaned = extract_url(url)
    return match_domain(cleaned, "bilibili.com", "b23.tv")


def _parse_fps(raw) -> float:
    """安全解析帧率字段，兼容 '60'、'29.97' 与分数字符串 '30000/1001'。"""
    if raw is None or raw == "":
        return 0.0
    if isinstance(raw, (int, float)):
        return round(float(raw), 2)
    s = str(raw).strip()
    if "/" in s:
        parts = s.split("/", 1)
        try:
            num, den = float(parts[0]), float(parts[1])
            return round(num / den, 2) if den else 0.0
        except ValueError:
            return 0.0
    try:
        return round(float(s), 2)
    except ValueError:
        return 0.0


def _resolve_short_url(sess: requests.Session, url: str) -> str:
    """若为 b23.tv 短链，跟随重定向获取真实 bilibili.com 链接。"""
    if not match_domain(url, "b23.tv"):
        return url
    try:
        r = sess.get(url, allow_redirects=True, timeout=15)
        if r.url:
            return r.url
    except requests.RequestException as e:
        raise BiliError(f"解析 b23.tv 短链失败：{e}") from e
    return url


def _extract_video_id(url: str) -> tuple[str | None, int | None]:
    """从 URL 中提取 (bvid, aid)。"""
    m = _BVID_RE.search(url)
    if m:
        return m.group(0), None
    m_av = _AVID_RE.search(url)
    if m_av:
        return None, int(m_av.group(1))
    raise BiliError("无法从链接提取视频 ID，请确认是 B站视频链接")


def _extract_page_num(url: str) -> int | None:
    """从 URL 查询参数中提取分P号（如 ?p=3 -> 3）。"""
    try:
        qs = parse_qs(urlparse(url).query)
        raw = (qs.get("p") or [None])[0]
        if raw is not None:
            p = int(raw)
            if p >= 1:
                return p
    except (ValueError, TypeError):
        pass
    return None


def _new_session() -> requests.Session:
    """创建带浏览器伪装头的会话，注入已保存登录态并获取 buvid3 cookie。"""
    sess = requests.Session()
    sess.headers.update(_HEADERS)
    for name, val in bili_config.get_cookies().items():
        sess.cookies.set(name, val, domain=".bilibili.com")
    try:
        sess.get("https://www.bilibili.com/", timeout=10)
    except requests.RequestException:
        pass
    return sess


def _fetch_view(sess: requests.Session, bvid: str | None, aid: int | None) -> dict:
    """调用 view API 获取视频基本信息与分P列表。"""
    params = {"bvid": bvid} if bvid else {"aid": aid}
    try:
        r = sess.get(
            "https://api.bilibili.com/x/web-interface/view",
            params=params,
            timeout=15,
        )
        r.raise_for_status()
        data = r.json()
    except (requests.RequestException, ValueError) as e:
        raise BiliError(f"请求 B站视频信息失败：{e}") from e

    if data.get("code") != 0:
        raise BiliError(f"B站返回错误：{data.get('message', '未知错误')}")

    return data["data"]


def _fetch_playurl(sess: requests.Session, bvid: str, cid: int, qn: int = 127) -> dict:
    """调用 playurl API 获取 DASH 流信息。"""
    try:
        r = sess.get(
            "https://api.bilibili.com/x/player/playurl",
            params={"bvid": bvid, "cid": cid, "qn": qn, "fnval": 4048, "fourk": 1},
            timeout=15,
        )
        r.raise_for_status()
        data = r.json()
    except (requests.RequestException, ValueError) as e:
        raise BiliError(f"请求 B站视频流失败：{e}") from e

    if data.get("code") != 0:
        raise BiliError(f"B站返回错误：{data.get('message', '未知错误')}")

    dash = (data.get("data") or {}).get("dash")
    if not dash:
        raise BiliError("该视频未返回 DASH 流，暂不支持（可尝试登录后重试）")
    return dash


def _normalize_bili_formats(dash: dict) -> list[dict]:
    """整理 formats 列表，按清晰度降序，同清晰度优先 avc1（兼容度最高）。"""
    video_streams = dash.get("video", []) or []
    seen_qn: dict[int, dict] = {}
    for v in video_streams:
        qn = v.get("id")
        if qn is None:
            continue
        existing = seen_qn.get(qn)
        codec = str(v.get("codecs") or "")
        # 同清晰度优先 avc1（H.264 兼容度最高），避免仅支持 HEVC/AV1 的播放器黑屏
        if existing is None or (
            "avc1" in codec.lower() and "avc1" not in str(existing.get("codecs") or "").lower()
        ):
            seen_qn[qn] = v

    formats = []
    for qn in sorted(seen_qn.keys(), reverse=True):
        v = seen_qn[qn]
        height = int(v.get("height") or 0)
        fps = _parse_fps(v.get("frame_rate") or v.get("frameRate"))
        formats.append({
            "id": str(qn),
            "resolution": f"{height}p" if height else "unknown",
            "height": height,
            "ext": "mp4",
            "filesize": 0,
            "vcodec": v.get("codecs", "unknown"),
            "acodec": "none",
            "fps": fps,
            "_base_url": v.get("baseUrl") or v.get("base_url") or "",
        })
    return formats


def _format_speed(bytes_per_sec: float) -> str:
    if bytes_per_sec <= 0:
        return ""
    if bytes_per_sec >= 1024 * 1024:
        return f"{bytes_per_sec / (1024 * 1024):.1f} MB/s"
    if bytes_per_sec >= 1024:
        return f"{bytes_per_sec / 1024:.0f} KB/s"
    return f"{int(bytes_per_sec)} B/s"


def _format_eta(seconds: float) -> str:
    if seconds <= 0 or seconds > 86400:
        return ""
    sec = int(seconds)
    m, s = divmod(sec, 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def parse_bilibili(url: str, page: int | None = None) -> dict:
    """解析 B站视频元数据（支持短链、裸 BV、多P视频）。

    Args:
        url: B站视频链接或分享文案。
        page: 指定分P号（1-based）；未传入时优先使用 URL 中的 ?p=N，默认 P1。

    Returns:
        包含 title, thumbnail, duration, uploader, url, platform, formats,
        subtitles, pages, current_page 及内部复用字段的字典。
    """
    cleaned_url = extract_url(url)
    sess = _new_session()
    resolved_url = _resolve_short_url(sess, cleaned_url)

    bvid, aid = _extract_video_id(resolved_url)
    target_page = page if (page is not None and page >= 1) else _extract_page_num(resolved_url)

    # 步骤1：view API 拿基本信息与全部分P
    d = _fetch_view(sess, bvid, aid)
    bvid = d.get("bvid") or bvid
    aid = d.get("aid") or aid
    title = d.get("title", "")
    raw_pages = d.get("pages") or []

    pages = [
        {
            "page": int(p.get("page") or idx + 1),
            "cid": int(p.get("cid") or 0),
            "part": str(p.get("part") or f"P{idx + 1}"),
            "duration": int(p.get("duration") or 0),
        }
        for idx, p in enumerate(raw_pages)
        if p.get("cid")
    ]

    # 确定目标分P对应的 cid 与标题
    current_page = 1
    part_title = ""
    duration = int(d.get("duration") or 0)
    cid = d.get("cid")

    if pages:
        chosen = None
        if target_page is not None:
            chosen = next((p for p in pages if p["page"] == target_page), None)
        if chosen is None:
            chosen = pages[0]
        current_page = chosen["page"]
        cid = chosen["cid"]
        part_title = chosen["part"]
        if len(pages) > 1 and chosen["duration"] > 0:
            duration = chosen["duration"]

    if not cid or not bvid:
        raise BiliError("未能获取视频 cid/bvid")

    # 步骤2：playurl API 拿 DASH 流
    dash = _fetch_playurl(sess, bvid, int(cid))
    formats = _normalize_bili_formats(dash)

    pic = str(d.get("pic") or "")
    if pic.startswith("http://"):
        pic = "https://" + pic[7:]

    canonical_url = f"https://www.bilibili.com/video/{bvid}"
    if len(pages) > 1 and current_page > 1:
        canonical_url += f"?p={current_page}"

    return {
        "title": title,
        "part_title": part_title if len(pages) > 1 else "",
        "thumbnail": pic,
        "duration": duration,
        "uploader": (d.get("owner") or {}).get("name", ""),
        "url": canonical_url,
        "platform": "bilibili",
        "formats": formats,
        "subtitles": [],
        "pages": pages,
        "current_page": current_page,
        # 内部字段：供 download_bilibili 复用，避免重复请求
        "_bvid": bvid,
        "_cid": int(cid),
        "_aid": aid,
        "_dash": dash,
        "_session": sess,
    }


def _pick_best_audio_url(dash: dict) -> str:
    """从 dash 中选带宽最高的音频流 URL。"""
    audio_streams = list(dash.get("audio", []) or [])
    if not audio_streams:
        raise BiliError("无音频流")
    audio_streams.sort(key=lambda a: a.get("bandwidth", 0), reverse=True)
    return audio_streams[0].get("baseUrl") or audio_streams[0].get("base_url") or ""


def _cleanup_tmpfiles(paths) -> None:
    """清理临时分片文件（容忍不存在）。"""
    for tmp in paths:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass


def _build_output_stem(info: dict, fallback: str) -> str:
    """根据视频标题和分P信息构造安全文件名 stem。"""
    base = info.get("title") or fallback
    pages = info.get("pages") or []
    if len(pages) > 1:
        p = info.get("current_page", 1)
        part = (info.get("part_title") or "").strip()
        if part and part != base:
            return _safe_filename(f"{base}_P{p}_{part}", fallback)
        return _safe_filename(f"{base}_P{p}", fallback)
    return _safe_filename(base, fallback)


def expand_bilibili_pages(url: str) -> list[dict]:
    """轻量展开 B站多P视频（仅请求 view API，不请求 playurl）。

    规则：
    - 若链接显式携带 ?p=N，不展开，返回该单P。
    - 若未携带 ?p= 且视频含多个分P，展开为全部分P列表。
    - 若解析失败或仅单P，回退为单条原始链接。
    """
    cleaned = extract_url(url)
    if not is_bilibili(cleaned):
        return [{"url": cleaned, "page": None, "title": ""}]
    try:
        sess = _new_session()
        resolved = _resolve_short_url(sess, cleaned)
        explicit_page = _extract_page_num(resolved)
        if explicit_page is not None:
            return [{"url": resolved, "page": explicit_page, "title": ""}]

        bvid, aid = _extract_video_id(resolved)
        d = _fetch_view(sess, bvid, aid)
        bvid = d.get("bvid") or bvid
        title = str(d.get("title") or "")
        raw_pages = [p for p in (d.get("pages") or []) if p.get("cid")]
        if len(raw_pages) <= 1 or not bvid:
            return [{"url": resolved, "page": None, "title": title}]

        canonical = f"https://www.bilibili.com/video/{bvid}"
        items = []
        for idx, p in enumerate(raw_pages):
            pnum = int(p.get("page") or idx + 1)
            part = str(p.get("part") or f"P{pnum}").strip()
            disp = f"{title} · P{pnum} {part}".strip() if title else f"P{pnum} {part}".strip()
            items.append({"url": canonical, "page": pnum, "title": disp})
        return items
    except Exception:
        return [{"url": cleaned, "page": None, "title": ""}]


def download_bilibili(
    url: str,
    format_id,
    download_subtitles: bool,
    progress_callback,
    page: int | None = None,
    parsed_info: dict | None = None,
    task_id: str | None = None,
    cancel_event=None,
) -> str:
    """下载 B站视频：支持取消、5 次指数退避自动重试与跨失败断点续传，ffmpeg 合并为 mp4。"""
    if cancel_event is not None and cancel_event.is_set():
        raise BiliCancelledError("任务已取消")

    info = parsed_info if (parsed_info and "_dash" in parsed_info) else parse_bilibili(url, page=page)
    formats = info["formats"]
    if not formats:
        raise BiliError("无可用视频流")

    target_qn = str(format_id) if format_id else formats[0]["id"]
    selected = next((f for f in formats if f["id"] == target_qn), formats[0])
    if selected["id"] != target_qn and progress_callback:
        progress_callback({
            "status": "downloading",
            "percent": 0,
            "speed": f"已调整为 {selected['resolution']}",
            "eta": "",
        })

    video_url = selected["_base_url"]
    if not video_url:
        raise BiliError(f"清晰度 {selected['resolution']} 无视频流 URL")

    dash = info["_dash"]
    audio_url = _pick_best_audio_url(dash)

    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    stem = _build_output_stem(info, "video")
    output_path = str(unique_output_path(DOWNLOAD_DIR, stem, ".mp4"))

    persistent_cache = bool(task_id)
    cache_dir = _task_cache_dir(task_id)
    cache_dir.mkdir(parents=True, exist_ok=True)
    video_tmp = cache_dir / "video.part"
    video_done = cache_dir / "video.done"
    audio_tmp = cache_dir / "audio.part"
    audio_done = cache_dir / "audio.done"
    qn_file = cache_dir / "qn.txt"

    # 若重试时选定清晰度变化，重置视频分片避免混拼流
    saved_qn = qn_file.read_text(encoding="utf-8").strip() if qn_file.exists() else ""
    if saved_qn and saved_qn != str(selected["id"]):
        _cleanup_tmpfiles((video_tmp, video_done))
    qn_file.write_text(str(selected["id"]), encoding="utf-8")

    sess = info.get("_session") or _new_session()

    try:
        if video_done.exists() and video_tmp.exists() and video_tmp.stat().st_size > 0:
            if progress_callback:
                progress_callback({"status": "downloading", "percent": 82, "speed": "断点续传", "eta": ""})
        else:
            _stream_download(
                video_url, sess, video_tmp, progress_callback, 0, 82, "视频",
                cancel_event=cancel_event, done_marker=video_done,
            )

        if audio_done.exists() and audio_tmp.exists() and audio_tmp.stat().st_size > 0:
            if progress_callback:
                progress_callback({"status": "downloading", "percent": 95, "speed": "断点续传", "eta": ""})
        else:
            _stream_download(
                audio_url, sess, audio_tmp, progress_callback, 82, 95, "音频",
                cancel_event=cancel_event, done_marker=audio_done,
            )

        if cancel_event is not None and cancel_event.is_set():
            raise BiliCancelledError("任务已取消")

        if progress_callback:
            progress_callback({"status": "merging", "percent": 95, "speed": "合并中", "eta": ""})
        try:
            merge_audio_video(str(video_tmp), str(audio_tmp), output_path, cancel_event=cancel_event)
        except MergeCancelledError as e:
            raise BiliCancelledError(str(e)) from e
        except MergeError as e:
            raise BiliError(str(e)) from e

        shutil.rmtree(cache_dir, ignore_errors=True)
        return output_path
    except BiliCancelledError:
        shutil.rmtree(cache_dir, ignore_errors=True)
        raise
    except Exception:
        # 失败时保留已下载分片，供用户网络恢复后手动断点续传
        if not persistent_cache:
            shutil.rmtree(cache_dir, ignore_errors=True)
        raise


def download_bilibili_audio(
    url: str,
    progress_callback,
    page: int | None = None,
    parsed_info: dict | None = None,
    task_id: str | None = None,
    cancel_event=None,
) -> str:
    """仅下载 B站视频的音频流并转码为 mp3，支持取消与跨失败断点续传。"""
    if cancel_event is not None and cancel_event.is_set():
        raise BiliCancelledError("任务已取消")

    info = parsed_info if (parsed_info and "_dash" in parsed_info) else parse_bilibili(url, page=page)
    dash = info["_dash"]
    audio_url = _pick_best_audio_url(dash)

    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    stem = _build_output_stem(info, "audio")
    output_path = str(unique_output_path(DOWNLOAD_DIR, stem, ".mp3"))

    persistent_cache = bool(task_id)
    cache_dir = _task_cache_dir(task_id)
    cache_dir.mkdir(parents=True, exist_ok=True)
    audio_tmp = cache_dir / "audio.part"
    audio_done = cache_dir / "audio.done"
    sess = info.get("_session") or _new_session()

    try:
        if audio_done.exists() and audio_tmp.exists() and audio_tmp.stat().st_size > 0:
            if progress_callback:
                progress_callback({"status": "downloading", "percent": 90, "speed": "断点续传", "eta": ""})
        else:
            _stream_download(
                audio_url, sess, audio_tmp, progress_callback, 0, 90, "音频",
                cancel_event=cancel_event, done_marker=audio_done,
            )

        if cancel_event is not None and cancel_event.is_set():
            raise BiliCancelledError("任务已取消")

        if progress_callback:
            progress_callback({"status": "merging", "percent": 90, "speed": "转码 MP3", "eta": ""})
        try:
            convert_to_mp3(str(audio_tmp), output_path, cancel_event=cancel_event)
        except MergeCancelledError as e:
            raise BiliCancelledError(str(e)) from e
        except MergeError as e:
            raise BiliError(str(e)) from e

        shutil.rmtree(cache_dir, ignore_errors=True)
        return output_path
    except BiliCancelledError:
        shutil.rmtree(cache_dir, ignore_errors=True)
        raise
    except Exception:
        if not persistent_cache:
            shutil.rmtree(cache_dir, ignore_errors=True)
        raise


def _stream_download(
    url: str,
    sess: requests.Session,
    dest: Path,
    progress_callback,
    weight_start: int,
    weight_end: int,
    label: str,
    cancel_event=None,
    done_marker: Path | None = None,
) -> None:
    """流式下载分片到 dest，支持 5 次指数退避自动重试、Range 断点续传与即时取消。"""
    max_retries = len(_RETRY_BACKOFF_SECONDS)
    last_percent = weight_start

    for attempt in range(max_retries + 1):
        if cancel_event is not None and cancel_event.is_set():
            raise BiliCancelledError("任务已取消")

        try:
            resume_pos = dest.stat().st_size if dest.exists() else 0
            headers = {}
            if resume_pos > 0:
                headers["Range"] = f"bytes={resume_pos}-"

            with sess.get(url, stream=True, timeout=(10, 60), headers=headers) as r:
                # 416 Range Not Satisfiable：检查是否早已完整下载
                if r.status_code == 416 and resume_pos > 0:
                    cr = r.headers.get("Content-Range", "")
                    m = _CONTENT_RANGE_TOTAL_RE.search(cr)
                    if m and resume_pos >= int(m.group(1)) > 0:
                        if done_marker is not None:
                            done_marker.write_text("ok", encoding="utf-8")
                        return
                    # 否则本地分片异常，清空重下
                    _cleanup_tmpfiles((dest,))
                    raise requests.ConnectionError("断点校验异常，重新下载")

                if resume_pos > 0 and r.status_code == 200:
                    resume_pos = 0
                    mode = "wb"
                else:
                    mode = "ab" if resume_pos > 0 else "wb"
                r.raise_for_status()

                content_len = int(r.headers.get("Content-Length", 0) or 0)
                total = (content_len + resume_pos) if content_len > 0 else 0
                downloaded = resume_pos
                session_bytes = 0
                start_ts = time.monotonic()
                last_emit_ts = 0.0

                if total > 0 and resume_pos > 0:
                    ratio = min(downloaded / total, 1.0)
                    last_percent = weight_start + int(ratio * (weight_end - weight_start))
                    if progress_callback:
                        try:
                            progress_callback({
                                "status": "downloading",
                                "percent": last_percent,
                                "speed": "断点续传中",
                                "eta": "",
                            })
                        except Exception:
                            pass

                with open(dest, mode) as f:
                    for chunk in r.iter_content(chunk_size=1024 * 64):
                        if cancel_event is not None and cancel_event.is_set():
                            raise BiliCancelledError("任务已取消")
                        if not chunk:
                            continue
                        f.write(chunk)
                        chunk_len = len(chunk)
                        downloaded += chunk_len
                        session_bytes += chunk_len

                        now = time.monotonic()
                        if progress_callback and total > 0 and (
                            now - last_emit_ts >= 0.2 or downloaded >= total
                        ):
                            last_emit_ts = now
                            elapsed = max(now - start_ts, 0.05)
                            bps = session_bytes / elapsed
                            remaining_bytes = max(total - downloaded, 0)
                            eta_sec = (remaining_bytes / bps) if bps > 0 else 0
                            ratio = min(downloaded / total, 1.0)
                            last_percent = weight_start + int(ratio * (weight_end - weight_start))
                            try:
                                progress_callback({
                                    "status": "downloading",
                                    "percent": last_percent,
                                    "speed": _format_speed(bps),
                                    "eta": _format_eta(eta_sec),
                                })
                            except Exception:
                                pass

                if cancel_event is not None and cancel_event.is_set():
                    raise BiliCancelledError("任务已取消")

                # 防止连接被半途掐断返回提前 EOF
                if total > 0 and downloaded < total:
                    raise requests.ConnectionError(f"连接提前中断 ({downloaded}/{total})")

            if done_marker is not None:
                done_marker.write_text("ok", encoding="utf-8")
            return
        except BiliCancelledError:
            raise
        except (requests.Timeout, requests.ConnectionError, OSError) as e:
            if attempt < max_retries:
                delay = _RETRY_BACKOFF_SECONDS[attempt]
                if progress_callback:
                    try:
                        progress_callback({
                            "status": "downloading",
                            "percent": last_percent,
                            "speed": f"网络重连 {attempt + 1}/{max_retries} ({delay}s)",
                            "eta": "",
                        })
                    except Exception:
                        pass
                if cancel_event is not None:
                    if cancel_event.wait(delay):
                        raise BiliCancelledError("任务已取消")
                else:
                    time.sleep(delay)
                continue
            raise BiliError(f"下载{label}流失败（自动重试 {max_retries} 次仍失败，可网络恢复后断点续传）：{e}") from e
        except requests.RequestException as e:
            raise BiliError(f"下载{label}流失败：{e}") from e
