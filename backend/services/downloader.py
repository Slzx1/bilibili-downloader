"""视频下载服务模块：按 URL 分发到对应平台 provider，支持复用已解析元数据。"""
from __future__ import annotations

from ._url_utils import extract_url
from .bilibili_provider import (
    download_bilibili,
    download_bilibili_audio,
    is_bilibili,
    cleanup_bili_cache,
    BiliError,
    BiliCancelledError,
)
from .youtube_provider import (
    download_youtube,
    download_youtube_audio,
    is_youtube,
    cleanup_youtube_cache,
    YouTubeError,
    YouTubeCancelledError,
)


class DownloadError(Exception):
    """下载过程中出现的错误。"""


class DownloadCancelledError(DownloadError):
    """用户主动取消下载任务。"""


def cleanup_task_cache(task_id: str | None) -> None:
    """清理任务对应的临时分片缓存（B站与 YouTube 共用按 task_id 命名的缓存目录）。"""
    cleanup_bili_cache(task_id)
    cleanup_youtube_cache(task_id)


def download_video(
    url: str,
    format_id,
    download_subtitles: bool,
    progress_callback,
    page: int | None = None,
    parsed_info: dict | None = None,
    task_id: str | None = None,
    cancel_event=None,
) -> str:
    """下载视频并合并为 mp4，返回最终文件绝对路径。"""
    cleaned = extract_url(url)
    if is_bilibili(cleaned):
        try:
            return download_bilibili(
                cleaned,
                format_id,
                download_subtitles,
                progress_callback,
                page=page,
                parsed_info=parsed_info,
                task_id=task_id,
                cancel_event=cancel_event,
            )
        except BiliCancelledError as e:
            raise DownloadCancelledError(str(e)) from e
        except BiliError as e:
            raise DownloadError(str(e)) from e
    if is_youtube(cleaned):
        try:
            return download_youtube(
                cleaned,
                format_id,
                download_subtitles,
                progress_callback,
                parsed_info=parsed_info,
                task_id=task_id,
                cancel_event=cancel_event,
            )
        except YouTubeCancelledError as e:
            raise DownloadCancelledError(str(e)) from e
        except YouTubeError as e:
            raise DownloadError(str(e)) from e
    raise DownloadError("暂不支持该链接，目前支持哔哩哔哩和 YouTube")


def download_audio(
    url: str,
    progress_callback,
    page: int | None = None,
    parsed_info: dict | None = None,
    task_id: str | None = None,
    cancel_event=None,
) -> str:
    """仅下载音频并转码为 mp3，返回最终文件绝对路径。"""
    cleaned = extract_url(url)
    if is_bilibili(cleaned):
        try:
            return download_bilibili_audio(
                cleaned,
                progress_callback,
                page=page,
                parsed_info=parsed_info,
                task_id=task_id,
                cancel_event=cancel_event,
            )
        except BiliCancelledError as e:
            raise DownloadCancelledError(str(e)) from e
        except BiliError as e:
            raise DownloadError(str(e)) from e
    if is_youtube(cleaned):
        try:
            return download_youtube_audio(
                cleaned,
                progress_callback,
                parsed_info=parsed_info,
                task_id=task_id,
                cancel_event=cancel_event,
            )
        except YouTubeCancelledError as e:
            raise DownloadCancelledError(str(e)) from e
        except YouTubeError as e:
            raise DownloadError(str(e)) from e
    raise DownloadError("暂不支持该链接，目前支持哔哩哔哩和 YouTube")
