"""YouTube 视频提供者：yt-dlp + impersonate 浏览器指纹。

实现思路：
yt-dlp extract_info / download,开启 `impersonate` 让 yt-dlp 走 curl_cffi
模拟 Chrome 浏览器的 TLS/SSL 指纹,绕过 YouTube 对 Python urllib SSL 指纹的拦截
(这是 SSL EOF 错误的根因——不是代理失效,是 YouTube 在 SSL 握手层断连)。

模块保持同步实现(task_manager 已有线程池)。

与 bilibili_provider.py 同结构输出,便于 parser/downloader 统一分发。
"""
from __future__ import annotations

import os
import re
import sys
import time
import logging
from pathlib import Path
from urllib.parse import urlparse

import yt_dlp

from ..config import DOWNLOAD_DIR, FFMPEG_PATH
from ._filename_utils import safe_filename as _safe_filename


logger = logging.getLogger("youtube")
# 确保 [youtube] stage=... 日志能输出到终端:uvicorn 默认只配置自己的 logger,
# 不会捕获其他 logger 的 propagate 输出。这里给 youtube logger 加独立 StreamHandler。
if not logger.handlers:
    _h = logging.StreamHandler()
    _h.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(_h)
    logger.setLevel(logging.INFO)
    logger.propagate = False  # 避免被 root logger 重复输出


def _get_system_proxy() -> str | None:
    """获取系统代理 URL,优先级:HTTPS_PROXY 环境变量 > Windows 注册表系统代理。

    YouTube 在中国大陆必须走代理访问。Python 默认不读 Windows 系统代理,
    导致 yt-dlp 直连 YouTube 被 GFF 拦截(SSL EOF 错误)。
    此函数自动检测系统代理并返回,供 yt-dlp opts["proxy"] 使用。

    Returns:
        代理 URL(如 "http://127.0.0.1:7890")或 None(无代理)。
    """
    # 1. 优先环境变量(标准做法,跨平台)
    for key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
        v = os.environ.get(key)
        if v:
            return v
    # 2. Windows:读注册表系统代理(IE/Edge 设置的代理,Clash/V2Ray 会写入)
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
                        # ProxyServer 可能是 "127.0.0.1:7890" 或 "http=...;https=..."
                        if "=" in server:
                            for part in server.split(";"):
                                if part.startswith("https="):
                                    return part[6:]
                                if part.startswith("http="):
                                    return part[5:]
                            # 全协议相同时直接用
                            return server.split("=")[-1]
                        return f"http://{server}"
        except Exception:
            pass
    return None


# 模块级缓存:启动时检测一次,避免每次请求都读注册表
_SYSTEM_PROXY = _get_system_proxy()
if _SYSTEM_PROXY:
    logger.info(f"[youtube] 检测到系统代理: {_SYSTEM_PROXY}")
else:
    logger.warning(
        "[youtube] 未检测到系统代理。YouTube 在中国大陆必须走代理, "
        "如遇 SSL EOF 错误请配置系统代理或设置 HTTPS_PROXY 环境变量后重启后端。"
    )


# ---------------------------------------------------------------------------
# yt-dlp impersonate 浏览器指纹模拟
# ---------------------------------------------------------------------------
# 背景:yt-dlp 默认用 Python urllib/requests 发请求,其 SSL 指纹(TLS ClientHello
# cipher suites 顺序、扩展等)与真实浏览器不同,YouTube 据此识别并断连
# (表现为 SSL EOF: UNEXPECTED_EOF_WHILE_READING)。
# yt-dlp 2024.10+ 支持 `impersonate` 选项,通过 curl_cffi 模拟真实浏览器的
# TLS/HTTP2 指纹。这是解决 SSL EOF 问题的最简洁方案,无需 Scrapling。
#
# 此处一次性构造 ImpersonateTarget,所有 yt-dlp 调用(opts)复用。
# 若环境未装 curl_cffi(impersonate 后端),回退为 None,走原始 urllib 路径。
def _make_impersonate_target():
    """构造 yt-dlp impersonate 目标(Chrome 浏览器)。

    成功返回 ImpersonateTarget(client="chrome"),失败(未装 curl_cffi 或
    yt-dlp 版本不支持)返回 None。
    """
    try:
        from yt_dlp.networking.impersonate import ImpersonateTarget
        # 简单探测 curl_cffi 是否可用(不实际发请求),避免运行时才报错
        import curl_cffi  # noqa: F401
        return ImpersonateTarget(client="chrome")
    except (ImportError, ModuleNotFoundError) as e:
        logger.warning(
            f"[youtube] impersonate 不可用({e}),将走原始 urllib 路径。"
            f"建议安装 curl_cffi: pip install curl_cffi"
        )
        return None


_IMPERSONATE = _make_impersonate_target()
if _IMPERSONATE:
    logger.info("[youtube] impersonate=chrome 已启用,可绕过 YouTube SSL 指纹拦截")


class YouTubeError(Exception):
    """YouTube 解析或下载过程中的错误，带 stage 属性标识失败阶段。"""

    def __init__(self, message: str, stage: str = "unknown") -> None:
        super().__init__(message)
        self.stage = stage


# ANSI 颜色码正则：yt-dlp 的 _percent_str / _speed_str / _eta_str 在某些情况下
# （即使 quiet=True）仍会带颜色码（如 \x1b[0;32m），传到前端会显示成乱码符号。
# 此处统一剥离，确保下发的进度字符串是纯文本。
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


def _strip_ansi(s: str) -> str:
    """剥离 ANSI 颜色码，返回纯文本。"""
    return _ANSI_RE.sub("", s)


def _apply_default_opts(opts: dict) -> None:
    """注入系统代理和浏览器指纹（如配置）。"""
    if _SYSTEM_PROXY:
        opts["proxy"] = _SYSTEM_PROXY
    if _IMPERSONATE:
        opts["impersonate"] = _IMPERSONATE


def is_youtube(url: str) -> bool:
    """判断 URL 是否为 YouTube 链接。

    用 endswith 严格匹配域名后缀，避免钓鱼域（如 youtube.com.evil.com）。
    遵循项目 RFC 6265 教训：cookie 域匹配必须用 endswith，不能用 in。
    """
    try:
        netloc = urlparse(url).netloc.lower()
    except Exception:
        return False
    return netloc.endswith("youtube.com") or netloc.endswith("youtu.be")


def _log_stage(stage: str, ok: bool, elapsed: float, **extra) -> None:
    """输出结构化日志：[youtube] stage=<name> ok/FAIL elapsed=<x>s <extras>。"""
    status = "ok" if ok else "FAIL"
    msg = f"[youtube] stage={stage} {status} elapsed={elapsed:.2f}s"
    if extra:
        msg += " " + " ".join(f"{k}={v}" for k, v in extra.items())
    if ok:
        logger.info(msg)
    else:
        logger.warning(msg)


def _log_enter(stage: str, **extra) -> None:
    """阶段开始日志：让用户立刻看到"正在执行哪个阶段"，避免卡住时无任何输出。

    与 _log_stage 配对：_log_enter 在阶段开始时打 ENTER，_log_stage 在结束时打 ok/FAIL。
    """
    msg = f"[youtube] stage={stage} ENTER"
    if extra:
        msg += " " + " ".join(f"{k}={v}" for k, v in extra.items())
    logger.info(msg)


def _normalize_info(info: dict, url: str) -> dict:
    """把 yt-dlp info 字典转为与 B站同结构字典。

    formats 仅含视频流（vcodec 存在且不为 "none"），按高度降序排序。
    """
    formats = []
    for f in info.get("formats", []) or []:
        vcodec = f.get("vcodec")
        if vcodec and vcodec != "none":
            width = int(f.get("width") or 0)
            height = int(f.get("height") or 0)
            formats.append({
                "id": str(f.get("format_id") or f.get("id") or ""),
                "resolution": f"{width}x{height}",
                "ext": f.get("ext", ""),
                "filesize": f.get("filesize") or f.get("filesize_approx") or 0,
                "vcodec": vcodec,
                "acodec": f.get("acodec", "none"),
                "fps": float(f.get("fps") or 0),
                "_height": height,  # 内部字段：用于排序，下发前剔除
            })
    formats.sort(key=lambda x: x["_height"], reverse=True)
    for f in formats:
        del f["_height"]

    subtitles = (
        list(info.get("subtitles", {}).keys())
        + list(info.get("automatic_captions", {}).keys())
    )

    return {
        "title": info.get("title", ""),
        "thumbnail": info.get("thumbnail", ""),
        "duration": int(info.get("duration") or 0),
        "uploader": info.get("uploader") or info.get("channel", ""),
        "url": url,
        "platform": "youtube",
        "formats": formats,
        "subtitles": subtitles,
    }


def parse_youtube(url: str) -> dict:
    """解析 YouTube 视频元数据，返回与 B站同结构字典。

    主路径用 yt-dlp extract_info + impersonate(Chrome SSL 指纹)。
    所有路径失败时抛 YouTubeError(stage="extract_info")。
    """
    opts: dict = {
        "quiet": True,
        "no_warnings": True,
    }
    _apply_default_opts(opts)

    start = time.time()
    _log_enter("extract_info", url=url)
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
        _log_stage("extract_info", True, time.time() - start)
        return _normalize_info(info, url)
    except Exception as e:
        err = str(e)
        err_lower = err.lower()
        _log_stage("extract_info", False, time.time() - start, error=err)
        # SSL EOF / 超时:网络层问题,优先怀疑代理
        # 注:开启 impersonate 后理论上不会再有 SSL 指纹拦截;若仍出现,基本就是代理失效
        if "ssl" in err_lower or "eof" in err_lower or "timed out" in err_lower:
            if not _SYSTEM_PROXY:
                raise YouTubeError(
                    "网络连接失败(SSL EOF)。检测到未配置代理,YouTube 在中国大陆必须走代理。"
                    "请在系统设置代理(如 Clash 127.0.0.1:7890)后重启后端, "
                    "或设置 HTTPS_PROXY 环境变量。",
                    stage="extract_info",
                ) from e
            raise YouTubeError(
                f"网络连接失败(SSL EOF),代理 {_SYSTEM_PROXY} 可能失效。"
                f"请检查代理软件是否正在运行,端口是否正确(通常 Clash 为 7890)。",
                stage="extract_info",
            ) from e
        raise YouTubeError(f"解析失败: {err}", stage="extract_info") from e


def _make_progress_hook(progress_callback):
    """构造 yt-dlp progress_hook 回调，把 yt-dlp 内部状态转为前端协议。

    进度回调异常隔离（try/except 包裹，不影响下载主流程）。
    """
    def _hook(d):
        try:
            status = d.get("status")
            if status == "downloading":
                # yt-dlp 的 _percent_str 可能带 ANSI 颜色码（即使 quiet=True），
                # 必须剥离后再解析，否则 float() 失败回退到 0，进度条不动。
                raw_percent = str(d.get("_percent_str", "0"))
                percent_str = _strip_ansi(raw_percent).strip().rstrip("%").strip()
                try:
                    percent = float(percent_str)
                except (ValueError, TypeError):
                    percent = 0.0
                speed = _strip_ansi(str(d.get("_speed_str", ""))).strip()
                eta = _strip_ansi(str(d.get("_eta_str", ""))).strip()
                progress_callback({
                    "status": "downloading",
                    "percent": percent,
                    "speed": speed,
                    "eta": eta,
                })
            elif status == "finished":
                progress_callback({
                    "status": "merging",
                    "percent": 95,
                    "speed": "处理中",
                    "eta": "",
                })
        except Exception:
            # 进度回调失败不影响下载主流程
            pass
    return _hook


def download_youtube(url: str, format_id, download_subtitles: bool, progress_callback) -> str:
    """下载 YouTube 视频，合并为 mp4。

    Args:
        url: YouTube 视频 URL。
        format_id: 选定的格式 ID；为 None 时用 bestvideo+bestaudio/best。
        download_subtitles: 是否同时下载字幕。
        progress_callback: 进度回调，接收 {status, percent, speed, eta, file_path}。

    Returns:
        合并后 mp4 文件的绝对路径。
    """
    info = parse_youtube(url)
    safe_title = _safe_filename(info["title"], "video")
    # outtmpl 必须用 %(ext)s 让 yt-dlp 自由处理扩展名：
    # - DASH 流下载时先存临时文件 xxx.f137.mp4 / xxx.f140.m4a
    # - ffmpeg 合并后由 merge_output_format=mp4 决定最终扩展名
    # - 若写死 .mp4，yt-dlp 会跳过 DASH 合并流程，直接选 progressive 低清流（用户反馈的 12.3MB 现象）
    final_mp4 = str(DOWNLOAD_DIR / f"{safe_title}.mp4")
    outtmpl = str(DOWNLOAD_DIR / f"{safe_title}.%(ext)s")
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

    # YouTube 720p+ 都是 DASH 流（音视频分离），format_id 对应的是纯视频流。
    # 必须同时下载音频流再用 ffmpeg 合并，否则文件无声。
    #
    # format 字符串语法说明（实测验证，见下方注释）：
    # - 错误写法 "bestvideo[format_id=X]+bestaudio" 会被 yt-dlp 解释为"在 bestvideo 排序结果中
    #   过滤 format_id=X"，当 X 不是最高清时匹配为空，整个 format 失败回退到 /best，
    #   选了 progressive 低清流（用户反馈的 12.3MB 现象）。
    # - 正确写法 "X+bestaudio[ext=m4a]/best" 直接用 format_id 选视频流，配 m4a 音频流
    #   （140 号 AAC，与 mp4 容器天然兼容，合并无需重编码）。若无 m4a 音频则回退 best。
    if format_id:
        fmt = f"{format_id}+bestaudio[ext=m4a]/best"
    else:
        fmt = "bestvideo*+bestaudio/best"

    opts: dict = {
        "outtmpl": outtmpl,
        "ffmpeg_location": FFMPEG_PATH,
        "quiet": True,
        "no_warnings": True,
        "merge_output_format": "mp4",
        "format": fmt,
        "writesubtitles": bool(download_subtitles),
        "writeautomaticsub": bool(download_subtitles),
    }
    _apply_default_opts(opts)
    if progress_callback:
        opts["progress_hooks"] = [_make_progress_hook(progress_callback)]

    _run_ytdlp_download(url, opts, "download")
    # 定位实际产物：merge_output_format=mp4 会保证最终合并为 .mp4
    # 但若视频本身是 progressive 流（无合并），yt-dlp 可能保留原扩展名
    return _locate_download(final_mp4, safe_title, ".mp4")


def download_youtube_audio(url: str, progress_callback) -> str:
    """仅下载 YouTube 音频，用 yt-dlp 内置 FFmpegExtractAudio 转码为 mp3。

    Args:
        url: YouTube 视频 URL。
        progress_callback: 进度回调，接收 {status, percent, speed, eta, file_path}。

    Returns:
        转码后 mp3 文件的绝对路径。
    """
    info = parse_youtube(url)
    safe_title = _safe_filename(info["title"], "audio")
    final_mp3 = str(DOWNLOAD_DIR / f"{safe_title}.mp3")
    outtmpl = str(DOWNLOAD_DIR / f"{safe_title}.%(ext)s")
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

    opts: dict = {
        "outtmpl": outtmpl,
        "ffmpeg_location": FFMPEG_PATH,
        "quiet": True,
        "no_warnings": True,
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
    if progress_callback:
        opts["progress_hooks"] = [_make_progress_hook(progress_callback)]

    _run_ytdlp_download(url, opts, "download", format_tag="bestaudio")
    # 定位实际产物：先精确匹配 .mp3，再 glob 回退
    return _locate_download(final_mp3, safe_title, ".mp3")


def _run_ytdlp_download(url: str, opts: dict, stage: str, format_tag=None) -> None:
    """执行 yt-dlp 下载，统一打 enter/FAIL 日志，失败抛 YouTubeError。

    成功的 ok 日志由调用方（_locate_download 找到文件后）打出，
    避免下载完成但文件未落盘时误报成功。

    Args:
        url: 视频 URL。
        opts: yt-dlp 选项字典。
        stage: 阶段名（用于日志），通常为 "download"。
        format_tag: 日志中标记的 format，默认与 format_id 一致或 "bestaudio"。
    """
    start = time.time()
    _log_enter(stage, url=url, format=format_tag if format_tag is not None else "")
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.download([url])
    except Exception as e:
        _log_stage(stage, False, time.time() - start, error=str(e))
        raise YouTubeError(f"下载失败: {e}", stage=stage) from e


def _locate_download(expected_path: str, safe_title: str, ext: str) -> str:
    """定位下载产物：先精确匹配 expected_path，否则按 safe_title+ext glob 回退。

    Args:
        expected_path: 期望的最终文件路径（如 .../xxx.mp4）。
        safe_title: 已净化的标题，用于 glob 匹配。
        ext: 期望扩展名（如 ".mp4" / ".mp3"）。

    Returns:
        实际产物绝对路径。找不到时抛 YouTubeError(stage="download")。
    """
    if os.path.exists(expected_path):
        actual_path = expected_path
    else:
        # 回退查找：先找指定扩展名，再找任意扩展名
        matches = list(Path(DOWNLOAD_DIR).glob(f"{safe_title}*{ext}"))
        if not matches:
            matches = list(Path(DOWNLOAD_DIR).glob(f"{safe_title}*"))
        if not matches:
            raise YouTubeError("下载完成后文件不存在", stage="download")
        actual_path = str(matches[0])

    bytes_size = 0
    try:
        bytes_size = os.path.getsize(actual_path)
    except OSError:
        pass
    _log_stage("download", True, 0, bytes=bytes_size, file=actual_path)
    return actual_path
