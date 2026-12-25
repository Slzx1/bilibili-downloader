"""公共文件名工具：B站/YouTube provider 共享的安全文件名转换与防覆盖路径生成。"""
from __future__ import annotations

import re
from pathlib import Path


# 文件名白名单：仅保留中文、字母、数字、空白、连字符、下划线
# 全角标点（！：，等）会被替换为下划线，避免 ffmpeg 在 Windows 上无法识别输出格式
_SAFE_TITLE_RE = re.compile(r"[^\u4e00-\u9fffA-Za-z0-9\s\-_]")
_MULTI_UNDERSCORE_RE = re.compile(r"_{2,}")


def safe_filename(title: str, fallback: str = "video", max_len: int = 100) -> str:
    """将标题转为安全的文件名（仅含中文/字母/数字/空格/-/_）。"""
    cleaned = _SAFE_TITLE_RE.sub("_", title or fallback)
    cleaned = _MULTI_UNDERSCORE_RE.sub("_", cleaned)
    cleaned = cleaned[:max_len].strip(" _-")
    return cleaned or fallback


def unique_output_path(directory: Path, stem: str, ext: str) -> Path:
    """生成不与现有文件冲突的输出路径（如 title.mp4 -> title (1).mp4）。

    Args:
        directory: 输出目录。
        stem: 不含扩展名的文件名。
        ext: 带点号的扩展名，如 ".mp4" / ".mp3"。
    """
    ext = ext if ext.startswith(".") else f".{ext}"
    candidate = directory / f"{stem}{ext}"
    if not candidate.exists():
        return candidate
    idx = 1
    while True:
        candidate = directory / f"{stem} ({idx}){ext}"
        if not candidate.exists():
            return candidate
        idx += 1
