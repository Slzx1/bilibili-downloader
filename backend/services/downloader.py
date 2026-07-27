"""视频下载服务模块。

支持 B站（走 bilibili_provider：直调 API + requests 下载 + ffmpeg 合并）
与 YouTube（走 youtube_provider：yt-dlp + impersonate 模拟浏览器指纹）。
按 URL 分发到对应 provider，签名与回调协议完全不变。
本模块保持同步实现，调用方（task_manager）负责在独立线程中调用。
"""
from .bilibili_provider import (
    download_bilibili,
    download_bilibili_audio,
    is_bilibili,
    BiliError,
)
from .youtube_provider import (
    download_youtube,
    download_youtube_audio,
    is_youtube,
    YouTubeError,
)


class DownloadError(Exception):
    """下载过程中出现的错误。"""


def download_video(url, format_id, download_subtitles, progress_callback) -> str:
    """下载视频。

    Args:
        url: 视频 URL（B站或 YouTube）。
        format_id: 选定的格式 ID；为 None 时使用最佳质量。
        download_subtitles: 是否同时下载字幕。
        progress_callback: 进度回调函数，接收 dict 参数。

    Returns:
        下载完成后文件的绝对路径。

    Raises:
        DownloadError: 下载过程中发生错误时抛出。
    """
    if is_bilibili(url):
        try:
            return download_bilibili(url, format_id, download_subtitles, progress_callback)
        except BiliError as e:
            raise DownloadError(str(e)) from e
    if is_youtube(url):
        try:
            return download_youtube(url, format_id, download_subtitles, progress_callback)
        except YouTubeError as e:
            # e 已含 stage 信息，直接转字符串
            raise DownloadError(str(e)) from e
    raise DownloadError("不支持的平台,目前仅支持 B站和 YouTube")


def download_audio(url, progress_callback) -> str:
    """仅下载音频并转码为 mp3。

    Args:
        url: 视频 URL（B站或 YouTube）。
        progress_callback: 进度回调函数，接收 dict 参数。

    Returns:
        下载完成后 mp3 文件的绝对路径。

    Raises:
        DownloadError: 下载过程中发生错误时抛出。
    """
    if is_bilibili(url):
        try:
            return download_bilibili_audio(url, progress_callback)
        except BiliError as e:
            raise DownloadError(str(e)) from e
    if is_youtube(url):
        try:
            return download_youtube_audio(url, progress_callback)
        except YouTubeError as e:
            raise DownloadError(str(e)) from e
    raise DownloadError("不支持的平台,目前仅支持 B站和 YouTube")
