"""公共文件名工具：B站/YouTube provider 共享的安全文件名转换。

抽出自 bilibili_provider._safe_filename 和 youtube_provider._safe_filename
（两者实现完全一致），避免重复定义。
"""
from __future__ import annotations

import re


# 文件名白名单：仅保留中文、字母、数字、空白、连字符、下划线
# 全角标点（！：，等）会被替换为下划线，避免 ffmpeg 在 Windows 上无法识别输出格式
_SAFE_TITLE_RE = re.compile(r"[^\u4e00-\u9fffA-Za-z0-9\s\-_]")


def safe_filename(title: str, fallback: str = "video") -> str:
    """将标题转为安全的文件名（仅含中文/字母/数字/空格/-/_）。"""
    return _SAFE_TITLE_RE.sub("_", title or fallback)[:100].strip() or fallback
