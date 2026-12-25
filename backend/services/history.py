"""历史记录与本地文件管理服务：基于原子写 JSON 管理历史记录与下载目录文件。"""
from __future__ import annotations

import json
import os
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

from ..config import DOWNLOAD_DIR, HISTORY_FILE


def _is_within_download_dir(path: Path) -> bool:
    """校验路径严格位于 DOWNLOAD_DIR 内部，防止路径穿越删除外部文件。"""
    try:
        base = DOWNLOAD_DIR.resolve()
        target = path.resolve()
        target.relative_to(base)
        return target != base
    except (OSError, ValueError):
        return False


class HistoryManager:
    """下载历史管理器：读写 history.json，并提供本地下载文件查询与安全删除。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()

    def add_record(self, url: str, title: str, file_path: str, platform: str) -> dict:
        record = {
            "id": uuid.uuid4().hex,
            "url": url,
            "title": title,
            "file_path": file_path,
            "platform": platform,
            "time": datetime.now().isoformat(),
        }
        with self._lock:
            records = self._read_all()
            records.append(record)
            self._write_all(records)
        return record

    def get_history(self, limit: int = 50, offset: int = 0) -> dict:
        with self._lock:
            records = self._read_all()
        records.sort(key=lambda x: x.get("time", ""), reverse=True)
        total = len(records)
        offset = max(0, offset)
        limit = max(0, limit)
        items = records[offset:offset + limit]
        return {"total": total, "items": items}

    def delete_record(self, record_id: str) -> bool:
        with self._lock:
            records = self._read_all()
            target = None
            for i, r in enumerate(records):
                if r.get("id") == record_id:
                    target = records.pop(i)
                    break
            if target is None:
                return False
            self._write_all(records)
        self._safe_remove(target.get("file_path"))
        return True

    def delete_records(self, record_ids: list[str]) -> int:
        if not record_ids:
            return 0
        id_set = set(record_ids)
        deleted_files: list[str] = []
        with self._lock:
            records = self._read_all()
            kept = []
            for r in records:
                if r.get("id") in id_set:
                    fp = r.get("file_path")
                    if fp:
                        deleted_files.append(fp)
                else:
                    kept.append(r)
            actual_deleted = len(records) - len(kept)
            if actual_deleted > 0:
                self._write_all(kept)
        for fp in deleted_files:
            self._safe_remove(fp)
        return actual_deleted

    def get_files(self) -> list[dict]:
        files: list[dict] = []
        if not DOWNLOAD_DIR.exists():
            return files
        for entry in DOWNLOAD_DIR.iterdir():
            if not entry.is_file() or entry.name == ".gitkeep":
                continue
            try:
                stat = entry.stat()
            except OSError:
                continue
            files.append({
                "name": entry.name,
                "size": stat.st_size,
                "path": str(entry),
                "mtime": stat.st_mtime,
            })
        files.sort(key=lambda x: x["mtime"], reverse=True)
        return files

    def get_file_path(self, filename: str) -> Optional[Path]:
        """根据文件名安全定位下载目录内文件，防止路径穿越。"""
        if not filename or "/" in filename or "\\" in filename or filename in (".", ".."):
            return None
        candidate = DOWNLOAD_DIR / filename
        if not _is_within_download_dir(candidate) or not candidate.is_file():
            return None
        return candidate

    def delete_file(self, filename: str) -> bool:
        """安全删除下载目录中的单个文件。"""
        target = self.get_file_path(filename)
        if target is None:
            return False
        try:
            target.unlink()
            return True
        except OSError:
            return False

    def _safe_remove(self, file_path: Optional[str]) -> None:
        if not file_path:
            return
        try:
            p = Path(file_path)
            if _is_within_download_dir(p) and p.is_file():
                p.unlink()
        except OSError:
            pass

    def _read_all(self) -> list:
        if not HISTORY_FILE.exists():
            return []
        try:
            with open(HISTORY_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (json.JSONDecodeError, OSError):
            return []
        return data if isinstance(data, list) else []

    def _write_all(self, records: list) -> None:
        HISTORY_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = HISTORY_FILE.with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(records, f, ensure_ascii=False, indent=2)
        os.replace(tmp, HISTORY_FILE)


history_manager = HistoryManager()
