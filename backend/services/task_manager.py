"""任务管理器模块：基于 asyncio + 线程池管理下载任务生命周期，并通过订阅队列向 SSE 客户端推送实时进度。"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import AsyncGenerator, Optional

from ._url_utils import extract_url
from .downloader import download_audio, download_video
from .history import history_manager
from .parser import parse_video_internal

logger = logging.getLogger(__name__)

# 任务状态常量
PENDING = "pending"
DOWNLOADING = "downloading"
MERGING = "merging"
COMPLETED = "completed"
FAILED = "failed"

TIER_PREFIX = "tier:"


def _pick_format_id_by_tier(formats: list, target_height: Optional[int]) -> Optional[str]:
    """从解析结果的 formats 中按目标高度选最接近且 ≤ 目标的 format_id。"""
    if not formats:
        return None
    if target_height is None:
        return str(formats[0].get("id", ""))

    def parse_height(f: dict) -> int:
        if f.get("height"):
            try:
                return int(f["height"])
            except (ValueError, TypeError):
                pass
        res = str(f.get("resolution", ""))
        m = re.search(r"(\d+)\s*[x×]\s*(\d+)", res)
        if m:
            return int(m.group(2))
        m = re.search(r"(\d+)\s*p", res, re.IGNORECASE)
        if m:
            return int(m.group(1))
        return 0

    candidates = [(f, parse_height(f)) for f in formats]
    candidates = [(f, h) for f, h in candidates if h > 0 and h <= target_height]
    if not candidates:
        all_with_h = [(f, parse_height(f)) for f in formats if parse_height(f) > 0]
        if all_with_h:
            all_with_h.sort(key=lambda x: x[1])
            return str(all_with_h[0][0].get("id", ""))
        return None
    candidates.sort(key=lambda x: x[1], reverse=True)
    return str(candidates[0][0].get("id", ""))


class TaskManager:
    """下载任务管理器（单例）：创建任务、线程池下载、SSE 进度广播、失败重试。"""

    def __init__(self) -> None:
        self._tasks: dict[str, dict] = {}
        self._subscribers: dict[str, set[asyncio.Queue]] = {}
        self._batches: dict[str, list[str]] = {}
        self._executor: ThreadPoolExecutor = ThreadPoolExecutor(max_workers=4)
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def create_task(
        self,
        url: str,
        format_id: Optional[str] = None,
        download_subtitles: bool = False,
        audio_only: bool = False,
        page: Optional[int] = None,
    ) -> str:
        """创建单个下载任务并提交到线程池，返回 task_id。"""
        task_id = uuid.uuid4().hex
        cleaned_url = extract_url(url)
        self._tasks[task_id] = {
            "id": task_id,
            "url": cleaned_url,
            "title": "",
            "platform": "",
            "page": page,
            "format_id": format_id,
            "download_subtitles": download_subtitles,
            "audio_only": audio_only,
            "status": PENDING,
            "progress": {"status": PENDING, "percent": 0, "speed": "", "eta": ""},
            "error": None,
            "file_path": None,
            "created_at": datetime.now().isoformat(),
        }
        self._subscribers.setdefault(task_id, set())
        self._executor.submit(self._run_download, task_id)
        return task_id

    def retry_task(self, task_id: str) -> Optional[dict]:
        """重试失败的任务（原 task_id 重置并重新调度，便于批次与前端直接复用）。"""
        task = self._tasks.get(task_id)
        if not task:
            return None
        if task["status"] not in (FAILED, COMPLETED):
            return task
        task["status"] = PENDING
        task["error"] = None
        task["file_path"] = None
        task["progress"] = {"status": PENDING, "percent": 0, "speed": "", "eta": ""}
        self._executor.submit(self._run_download, task_id)
        return task

    def create_batch(
        self,
        urls: list[str],
        format_id: Optional[str] = None,
        download_subtitles: bool = False,
        audio_only: bool = False,
        pages: Optional[list[int]] = None,
    ) -> str:
        """为一批 URL（或单视频的多个分P）创建下载任务，返回 batch_id。"""
        batch_id = uuid.uuid4().hex
        task_ids: list[str] = []
        if pages and len(urls) == 1:
            base_url = extract_url(urls[0])
            for p in pages:
                task_id = self.create_task(
                    base_url, format_id, download_subtitles, audio_only, page=p
                )
                task_ids.append(task_id)
        else:
            for url in urls:
                task_id = self.create_task(url, format_id, download_subtitles, audio_only)
                task_ids.append(task_id)
        self._batches[batch_id] = task_ids
        return batch_id

    def get_task_status(self, task_id: str) -> Optional[dict]:
        return self._tasks.get(task_id)

    def get_batch_status(self, batch_id: str) -> Optional[dict]:
        task_ids = self._batches.get(batch_id)
        if task_ids is None:
            return None
        tasks = [self._tasks.get(tid, {}) for tid in task_ids]
        completed = sum(1 for t in tasks if t.get("status") == COMPLETED)
        failed = sum(1 for t in tasks if t.get("status") == FAILED)
        return {
            "batch_id": batch_id,
            "total": len(tasks),
            "completed": completed,
            "failed": failed,
            "tasks": tasks,
        }

    async def subscribe(
        self, task_id: str, heartbeat_interval: float = 15.0
    ) -> AsyncGenerator[dict, None]:
        """订阅任务进度，带心跳保活。"""
        queue: asyncio.Queue = asyncio.Queue()
        self._subscribers.setdefault(task_id, set()).add(queue)
        try:
            task = self._tasks.get(task_id)
            if task:
                status = task.get("status")
                if status == COMPLETED:
                    await queue.put({
                        "type": "completed",
                        "status": COMPLETED,
                        "percent": 100,
                        "speed": "",
                        "eta": "",
                        "file_path": task.get("file_path", ""),
                    })
                elif status == FAILED:
                    await queue.put({
                        "type": "error",
                        "status": FAILED,
                        "percent": (task.get("progress") or {}).get("percent", 0),
                        "speed": "",
                        "eta": "",
                        "error": task.get("error", ""),
                    })
            while True:
                try:
                    message = await asyncio.wait_for(queue.get(), timeout=heartbeat_interval)
                except asyncio.TimeoutError:
                    message = {"type": "heartbeat"}
                yield message
                if message.get("type") in ("completed", "error"):
                    break
        finally:
            subs = self._subscribers.get(task_id)
            if subs:
                subs.discard(queue)

    def _broadcast(self, task_id: str, message: dict) -> None:
        subscribers = self._subscribers.get(task_id)
        if not subscribers:
            return
        if self._loop is None or not self._loop.is_running():
            return
        for queue in list(subscribers):
            try:
                asyncio.run_coroutine_threadsafe(queue.put(message), self._loop)
            except RuntimeError:
                continue

    def _run_download(self, task_id: str) -> None:
        """在线程池中执行下载任务：单次解析并复用元数据，消除重复上游请求。"""
        task = self._tasks.get(task_id)
        if not task:
            return
        url = task["url"]
        format_id = task["format_id"]
        download_subtitles = task["download_subtitles"]
        audio_only = task.get("audio_only", False)
        page = task.get("page")

        def progress_callback(d: dict) -> None:
            try:
                cb_status = d.get("status", DOWNLOADING)
                progress_info = {
                    "status": cb_status,
                    "percent": d.get("percent", 0),
                    "speed": d.get("speed", ""),
                    "eta": d.get("eta", ""),
                }
                self._tasks[task_id]["progress"] = progress_info
                if cb_status == DOWNLOADING:
                    self._tasks[task_id]["status"] = DOWNLOADING
                elif cb_status == MERGING:
                    self._tasks[task_id]["status"] = MERGING
                self._broadcast(task_id, {"type": "progress", **progress_info})
            except Exception:
                pass

        try:
            self._tasks[task_id]["status"] = DOWNLOADING
            self._broadcast(task_id, {
                "type": "progress",
                "status": DOWNLOADING,
                "percent": 0,
                "speed": "解析中",
                "eta": "",
            })

            # 统一解析一次，同时获取 title / platform / formats / _dash，
            # 既修复 audio_only 历史记录缺少标题与平台的问题，也避免下载阶段二次解析。
            parsed_info = parse_video_internal(url, page=page)
            title = parsed_info.get("title") or url
            part_title = parsed_info.get("part_title") or ""
            display_title = (
                f"{title} · P{parsed_info.get('current_page', page)} {part_title}".strip()
                if part_title
                else title
            )
            platform = parsed_info.get("platform", "")
            self._tasks[task_id]["title"] = display_title
            self._tasks[task_id]["platform"] = platform

            if audio_only:
                file_path = download_audio(
                    url, progress_callback, page=page, parsed_info=parsed_info
                )
            else:
                actual_format_id = format_id
                fid_str = str(format_id) if format_id is not None else ""
                if fid_str.startswith(TIER_PREFIX):
                    tier_val = fid_str[len(TIER_PREFIX):]
                    try:
                        target_height: Optional[int] = int(tier_val)
                    except ValueError:
                        target_height = None
                    picked = _pick_format_id_by_tier(
                        parsed_info.get("formats", []), target_height
                    )
                    actual_format_id = picked
                elif not fid_str:
                    actual_format_id = _pick_format_id_by_tier(
                        parsed_info.get("formats", []), None
                    )

                file_path = download_video(
                    url,
                    actual_format_id,
                    download_subtitles,
                    progress_callback,
                    page=page,
                    parsed_info=parsed_info,
                )

            self._tasks[task_id]["status"] = COMPLETED
            self._tasks[task_id]["file_path"] = file_path
            self._tasks[task_id]["progress"] = {
                "status": COMPLETED,
                "percent": 100,
                "speed": "",
                "eta": "",
            }

            try:
                history_manager.add_record(
                    url=parsed_info.get("url") or url,
                    title=display_title,
                    file_path=file_path,
                    platform=platform,
                )
            except Exception:
                pass

            self._broadcast(task_id, {
                "type": "completed",
                "status": COMPLETED,
                "percent": 100,
                "speed": "",
                "eta": "",
                "file_path": file_path,
            })
        except Exception as e:
            err_msg = str(e) or e.__class__.__name__
            logger.error(
                "下载任务失败 task_id=%s url=%s audio_only=%s\n%s",
                task_id, url, audio_only, err_msg, exc_info=True,
            )
            last_pct = (self._tasks[task_id].get("progress") or {}).get("percent", 0)
            self._tasks[task_id]["status"] = FAILED
            self._tasks[task_id]["error"] = err_msg
            self._tasks[task_id]["progress"] = {
                "status": FAILED,
                "percent": last_pct,
                "speed": "",
                "eta": "",
            }
            self._broadcast(task_id, {
                "type": "error",
                "status": FAILED,
                "percent": last_pct,
                "speed": "",
                "eta": "",
                "error": err_msg,
            })


task_manager = TaskManager()
