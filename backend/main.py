"""FastAPI 应用主入口：创建 app、lifespan 生命周期、挂载路由与静态资源。"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import sys
import threading
import webbrowser

from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .api.routes import router
from .config import FRONTEND_DIR, HOST, PORT
from .services.merger import check_ffmpeg
from .services.task_manager import task_manager

# 打包模式标志（PyInstaller 运行时 sys.frozen = True）
_IS_FROZEN = getattr(sys, "frozen", False)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """应用生命周期管理（替代弃用的 @app.on_event('startup')）。"""
    task_manager.set_loop(asyncio.get_running_loop())
    if not check_ffmpeg():
        print("警告：ffmpeg 不可用，音视频合并与 MP3 转码将失败，请安装 ffmpeg 并加入 PATH")
    if _IS_FROZEN:
        url = f"http://{HOST}:{PORT}"
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
        print(f"服务已启动：{url}（即将自动打开浏览器）")
    yield


app = FastAPI(title="VideoFetcher", description="视频下载工具", lifespan=lifespan)

# CORS（仅允许本机回环地址访问）
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        f"http://127.0.0.1:{PORT}",
        f"http://localhost:{PORT}",
        "http://127.0.0.1:8000",
        "http://localhost:8000",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)

# 挂载 API 路由（前缀 /api，在静态资源之前注册以保证优先级）
app.include_router(router)


@app.get("/service-worker.js")
def service_worker():
    """清除历史残留的 Service Worker 注册，避免控制台 404 噪音。"""
    js = (
        "self.addEventListener('install', e => self.skipWaiting());"
        "self.addEventListener('activate', e => e.waitUntil(self.registration.unregister()));"
    )
    return Response(content=js, media_type="application/javascript")


# 挂载前端静态资源
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.main:app", host=HOST, port=PORT, reload=not _IS_FROZEN)
