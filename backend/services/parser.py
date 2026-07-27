"""视频解析服务模块。

支持 B站（走 bilibili_provider 直调官方 API，绕过 yt-dlp 的 412 反爬）
与 YouTube（走 youtube_provider：yt-dlp + impersonate 模拟浏览器指纹）。
按 URL 分发到对应 provider，对外结构一致。
"""
from .bilibili_provider import parse_bilibili, is_bilibili, BiliError
from .youtube_provider import parse_youtube, is_youtube, YouTubeError


class ParseError(Exception):
    """解析过程中出现的错误（URL 不支持、视频不存在、需登录等）。"""


def parse_video(url: str) -> dict:
    """解析视频元数据，不触发下载。

    Args:
        url: 视频 URL（B站或 YouTube）。

    Returns:
        包含 title / thumbnail / duration / uploader / url / platform /
        formats / subtitles 字段的字典。

    Raises:
        ParseError: 链接不支持、视频不存在、需要登录或解析异常时抛出。
    """
    if is_bilibili(url):
        try:
            info = parse_bilibili(url)
        except BiliError as e:
            raise ParseError(str(e)) from e
        # 剥离内部字段（_bvid/_cid/_dash 等顶层 + formats 内的 _base_url），不暴露到前端
        result = {k: v for k, v in info.items() if not k.startswith("_")}
        result["formats"] = [
            {k: v for k, v in f.items() if not k.startswith("_")}
            for f in info.get("formats", [])
        ]
        return result
    if is_youtube(url):
        try:
            return parse_youtube(url)
        except YouTubeError as e:
            raise ParseError(f"[{e.stage}] {e}") from e
        except Exception as e:
            raise ParseError(f"解析失败: {e}") from e
    raise ParseError("不支持的平台,目前仅支持 B站和 YouTube")
