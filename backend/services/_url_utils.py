"""URL 解析与校验公共工具。

职责：
1. 从用户粘贴的文本（支持 B站分享文案、裸 BV 号、缺少协议头的链接）中提取规范化 URL
2. 严格按域名后缀校验平台，避免钓鱼域名误判（如 evilbilibili.com）
"""
from __future__ import annotations

import re
from urllib.parse import urlparse

_URL_RE = re.compile(r"https?://[^\s<>\"'\]）】》]+", re.IGNORECASE)
_BVID_RE = re.compile(r"\b(BV[0-9A-Za-z]{10})\b")
_BARE_DOMAIN_RE = re.compile(
    r"\b((?:www\.|m\.)?(?:bilibili\.com|b23\.tv|youtube\.com|youtu\.be)/[^\s<>\"'\]）】》]+)",
    re.IGNORECASE,
)


def extract_url(raw: str) -> str:
    """从粘贴文本中提取规范化视频 URL。

    支持：
    - 标准 http(s):// 链接
    - B站分享文案（如 "【标题】 https://b23.tv/xxxxxx"）
    - 无协议头的域名链接（如 "www.bilibili.com/video/BV..."）
    - 裸 BV 号（如 "BV1KvLS64EK1"）
    """
    text = (raw or "").strip()
    if not text:
        return ""

    # 1. 优先提取显式 http(s) URL
    m = _URL_RE.search(text)
    if m:
        return m.group(0).rstrip(".,;:!?，。；：！？")

    # 2. 缺少协议头的常见域名链接
    m = _BARE_DOMAIN_RE.search(text)
    if m:
        return "https://" + m.group(1).rstrip(".,;:!?，。；：！？")

    # 3. 裸 BV 号
    m = _BVID_RE.search(text)
    if m:
        return f"https://www.bilibili.com/video/{m.group(1)}"

    return text


def match_domain(url: str, *domains: str) -> bool:
    """严格判断 URL 的 hostname 是否匹配指定域名或其子域。"""
    try:
        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()
    except Exception:
        return False
    if not host:
        return False
    for d in domains:
        d = d.lower()
        if host == d or host.endswith("." + d):
            return True
    return False
