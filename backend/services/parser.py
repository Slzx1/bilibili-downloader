"""视频解析服务模块：按平台分发到 B站或 YouTube provider。"""
from __future__ import annotations

from ._url_utils import extract_url
from .bilibili_provider import parse_bilibili, is_bilibili, BiliError
from .youtube_provider import parse_youtube, is_youtube, YouTubeError


class ParseError(Exception):
    """解析过程中出现的错误（URL 不支持、视频不存在、需登录等）。"""


def _strip_private(info: dict) -> dict:
    """剥离下划线开头的内部复用字段，不暴露给前端。"""
    result = {k: v for k, v in info.items() if not k.startswith("_")}
    result["formats"] = [
        {k: v for k, v in f.items() if not k.startswith("_")}
        for f in info.get("formats", [])
    ]
    return result


def parse_video_internal(url: str, page: int | None = None) -> dict:
    """内部解析接口：保留 _dash / _session 等复用字段供下载流程复用，避免二次请求。"""
    cleaned = extract_url(url)
    if not cleaned:
        raise ParseError("请输入有效的视频链接")

    if is_bilibili(cleaned):
        try:
            return parse_bilibili(cleaned, page=page)
        except BiliError as e:
            raise ParseError(str(e)) from e

    if is_youtube(cleaned):
        try:
            return parse_youtube(cleaned)
        except YouTubeError as e:
            raise ParseError(f"[{e.stage}] {e}") from e
        except Exception as e:
            raise ParseError(f"解析失败：{e}") from e

    raise ParseError("暂不支持该链接，目前支持哔哩哔哩和 YouTube")


def parse_video(url: str, page: int | None = None) -> dict:
    """解析视频元数据（对外安全结构，已剥离内部字段）。"""
    return _strip_private(parse_video_internal(url, page=page))
