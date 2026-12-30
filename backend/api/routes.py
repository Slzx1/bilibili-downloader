"""API 路由层：定义所有对外 HTTP 端点。

涵盖视频解析、单/批量与多P下载、失败重试、SSE 实时进度、
B站扫码登录与状态检测、应用设置、历史记录与本地文件管理。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, StreamingResponse

from ..config import DOWNLOAD_DIR
from ..services.bili_auth import (
    BiliAuthError,
    generate_qrcode,
    get_login_status,
    logout as bili_logout,
    poll_qrcode,
    remove_account as remove_bili_account,
    switch_account as switch_bili_account,
)
from ..services.bili_config import bili_config
from ..services.history import history_manager
from ..services.merger import check_ffmpeg
from ..services.parser import ParseError, parse_video
from ..services.task_manager import task_manager
from ..services.youtube_provider import get_effective_proxy
from .schemas import (
    BatchDeleteRequest,
    BatchRequest,
    BiliConfigRequest,
    DownloadRequest,
    ParseRequest,
    SettingsRequest,
    SwitchAccountRequest,
)

router = APIRouter(prefix="/api")


@router.get("/health")
def health():
    """健康检查与运行环境能力。"""
    return {
        "ok": True,
        "ffmpeg": check_ffmpeg(),
        "platforms": ["bilibili", "youtube"],
        "can_open_folder": True,
    }


@router.get("/debug/crash-log")
def get_crash_log():
    """崩溃日志读取（Android 原生端记录崩溃栈，桌面端返回空）。"""
    return {"available": False, "log": ""}


@router.delete("/debug/crash-log")
def clear_crash_log():
    """清空崩溃日志占位路由。"""
    return {"available": False, "log": ""}


@router.post("/parse")
def parse(req: ParseRequest):
    """解析视频元数据：标题、封面、时长、清晰度、字幕与分P列表。"""
    try:
        return parse_video(req.url, page=req.page)
    except ParseError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/download")
def download(req: DownloadRequest):
    """创建单个下载任务，返回 task_id。"""
    task_id = task_manager.create_task(
        url=req.url,
        format_id=req.format_id,
        download_subtitles=req.download_subtitles,
        audio_only=req.audio_only,
        page=req.page,
    )
    return {"task_id": task_id}


@router.post("/tasks/{task_id}/retry")
def retry_task(task_id: str):
    """重试失败（断点续传）或已取消/已结束的任务。"""
    task = task_manager.retry_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    return {"task_id": task_id, "status": task["status"]}


@router.post("/tasks/{task_id}/cancel")
def cancel_task(task_id: str):
    """取消下载任务并清理临时分片缓存（含失败后保留的断点分片）。"""
    task = task_manager.cancel_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    return {"task_id": task_id, "status": task["status"]}


@router.get("/tasks/{task_id}/progress")
async def task_progress(task_id: str):
    """SSE 端点：实时推送任务下载进度，带防缓冲响应头与 15s 心跳保活。"""
    if task_manager.get_task_status(task_id) is None:
        raise HTTPException(status_code=404, detail="任务不存在")

    async def event_stream():
        async for msg in task_manager.subscribe(task_id):
            if msg.get("type") == "heartbeat":
                yield ": heartbeat\n\n"
                continue
            yield f"data: {json.dumps(msg, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/batch")
def batch(req: BatchRequest):
    """批量下载：支持多个 URL、自动展开 B站多P，或单视频的多个分P（pages）。"""
    urls = [u.strip() for u in req.urls if u and u.strip()]
    if not urls:
        raise HTTPException(status_code=400, detail="URL 列表为空")

    pages = [int(p) for p in (req.pages or []) if int(p) >= 1]
    batch_id, count = task_manager.create_batch(
        urls=urls,
        format_id=req.format_id,
        download_subtitles=req.download_subtitles,
        audio_only=req.audio_only,
        pages=pages or None,
        expand_pages=bool(req.expand_pages),
    )
    return {"batch_id": batch_id, "count": count}


@router.post("/batch/{batch_id}/cancel")
def cancel_batch(batch_id: str):
    """取消批次中所有未完成的任务并清理临时缓存。"""
    status = task_manager.cancel_batch(batch_id)
    if status is None:
        raise HTTPException(status_code=404, detail="批次不存在")
    return status


@router.get("/tasks/{task_id}")
def get_task(task_id: str):
    """查询单任务状态。"""
    status = task_manager.get_task_status(task_id)
    if status is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    return status


@router.get("/batch/{batch_id}")
def get_batch(batch_id: str):
    """查询批次下所有任务的状态汇总。"""
    status = task_manager.get_batch_status(batch_id)
    if status is None:
        raise HTTPException(status_code=404, detail="批次不存在")
    return status


@router.get("/history")
def get_history(limit: int = 50, offset: int = 0):
    """分页查询下载历史，按时间倒序。"""
    return history_manager.get_history(limit=limit, offset=offset)


@router.delete("/history/{record_id}", status_code=204)
def delete_history(record_id: str):
    """删除一条历史记录并删除对应本地文件。"""
    if not history_manager.delete_record(record_id):
        raise HTTPException(status_code=404, detail="记录不存在")
    return None


@router.post("/history/batch-delete")
def batch_delete_history(req: BatchDeleteRequest):
    """批量删除历史记录及其对应本地文件，返回实际删除数量。"""
    deleted = history_manager.delete_records(req.ids)
    return {"deleted": deleted}


# ---------- B站账号认证（扫码登录 + 状态检测 + 手动 Cookie 兼容） ----------


@router.get("/bili/qrcode/generate")
def bili_qrcode_generate():
    """生成 B站 Web 端扫码登录二维码。"""
    try:
        return generate_qrcode()
    except BiliAuthError as e:
        raise HTTPException(status_code=502, detail=str(e))


@router.get("/bili/qrcode/poll")
def bili_qrcode_poll(qrcode_key: str):
    """轮询扫码状态并在确认后自动换取并持久化登录 Cookie。"""
    try:
        return poll_qrcode(qrcode_key)
    except BiliAuthError as e:
        raise HTTPException(status_code=502, detail=str(e))


@router.get("/bili/status")
def bili_status():
    """查询当前 B站账号登录态、用户信息与过期/刷新状态。"""
    return get_login_status()


@router.post("/bili/logout")
def bili_logout_endpoint():
    """退出当前 B站活跃账号，若有其他已保存账号则自动切换。"""
    return bili_logout()


@router.post("/bili/accounts/switch")
def bili_switch_account(req: SwitchAccountRequest):
    """切换当前活跃 B站账号。"""
    status = switch_bili_account(req.uid)
    if status is None:
        raise HTTPException(status_code=404, detail="账号不存在")
    return status


@router.delete("/bili/accounts/{uid}")
def bili_remove_account(uid: str):
    """删除指定已保存的 B站账号。"""
    status = remove_bili_account(uid)
    if status is None:
        raise HTTPException(status_code=404, detail="账号不存在")
    return status


@router.get("/bili/config")
def get_bili_config():
    """兼容旧接口：读取 SESSDATA。"""
    return {"sessdata": bili_config.get_sessdata()}


@router.post("/bili/config")
def save_bili_config(req: BiliConfigRequest):
    """兼容旧接口：手动保存或清除 SESSDATA。"""
    bili_config.set_sessdata(req.sessdata)
    return {"ok": True}


# ---------- 应用设置（代理与能力探测） ----------


@router.get("/settings")
def get_settings():
    """返回应用配置与当前端能力，供统一前端自动适配桌面端与 Android 端。"""
    return {
        "proxy": bili_config.get_proxy(),
        "effective_proxy": get_effective_proxy() or "",
        "disclaimer_dismissed": bili_config.get_disclaimer_dismissed(),
        "platforms": ["bilibili", "youtube"],
        "can_open_folder": True,
        "ffmpeg": check_ffmpeg(),
    }


@router.post("/settings")
def save_settings(req: SettingsRequest):
    """保存应用设置（动态代理、免责声明永久关闭等，即时生效）。"""
    if req.proxy is not None:
        bili_config.set_proxy(req.proxy)
    if req.disclaimer_dismissed is not None:
        bili_config.set_disclaimer_dismissed(req.disclaimer_dismissed)
    return {
        "ok": True,
        "proxy": bili_config.get_proxy(),
        "effective_proxy": get_effective_proxy() or "",
        "disclaimer_dismissed": bili_config.get_disclaimer_dismissed(),
    }


# ---------- 本地文件管理 ----------


@router.get("/files")
def list_files():
    """列出本地下载目录中的文件。"""
    return history_manager.get_files()


@router.get("/files/{filename}/download")
def download_local_file(filename: str):
    """通过浏览器直接下载本地已保存文件。"""
    path = history_manager.get_file_path(filename)
    if path is None:
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(path=str(path), filename=path.name)


@router.delete("/files/{filename}", status_code=204)
def delete_local_file(filename: str):
    """安全删除下载目录中的单个文件。"""
    if not history_manager.delete_file(filename):
        raise HTTPException(status_code=404, detail="文件不存在")
    return None


@router.post("/files/open-dir")
def open_download_dir():
    """在系统文件管理器中打开本地下载目录（桌面端专用）。"""
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    target = str(DOWNLOAD_DIR.resolve())
    try:
        if sys.platform == "win32":
            os.startfile(target)  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", target])
        else:
            subprocess.Popen(["xdg-open", target])
        return {"ok": True, "path": target}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"无法打开目录：{e}")
