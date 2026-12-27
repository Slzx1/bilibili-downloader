"""API 请求模型：定义前端调用接口所需的 Pydantic 入参结构。"""
from __future__ import annotations

from pydantic import BaseModel


class ParseRequest(BaseModel):
    """视频解析请求，支持指定 B站分P号。"""

    url: str
    page: int | None = None


class DownloadRequest(BaseModel):
    """单个视频下载请求，支持指定 B站分P号。"""

    url: str
    format_id: str | None = None
    download_subtitles: bool = False
    audio_only: bool = False
    page: int | None = None


class BatchRequest(BaseModel):
    """批量下载请求：支持多 URL 列表、自动展开 B站多P，或单视频的多个分P（pages）。"""

    urls: list[str] = []
    format_id: str | None = None
    download_subtitles: bool = False
    audio_only: bool = False
    pages: list[int] | None = None
    expand_pages: bool = True


class BatchDeleteRequest(BaseModel):
    """历史记录批量删除请求。"""

    ids: list[str]


class BiliConfigRequest(BaseModel):
    """B站手动 SESSDATA 配置请求。"""

    sessdata: str


class SwitchAccountRequest(BaseModel):
    """切换 B站活跃账号请求。"""

    uid: str


class SettingsRequest(BaseModel):
    """应用设置更新请求（动态代理、免责声明永久关闭等）。"""

    proxy: str | None = None
    disclaimer_dismissed: bool | None = None
