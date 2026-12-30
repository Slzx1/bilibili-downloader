package com.bilidown.app

import android.content.Context
import io.ktor.server.cio.CIO
import io.ktor.server.engine.ApplicationEngine
import io.ktor.server.engine.embeddedServer
import java.net.ServerSocket
import kotlin.concurrent.thread

class LocalServer(
    private val context: Context,
    private val onEnsureStoragePermission: suspend () -> Boolean = { true }
) {

    @Volatile
    private var engine: ApplicationEngine? = null
    @Volatile
    private var _port: Int = 0

    val port: Int get() = _port

    @Synchronized
    fun start(): Int {
        if (engine != null && _port > 0) return _port

        val appCtx = context.applicationContext
        val biliConfig = BiliConfig(appCtx)
        val biliAuth = BiliAuth(biliConfig)
        val historyManager = HistoryManager(appCtx)
        val biliParser = BiliParser(biliConfig)
        val biliDownloader = BiliDownloader(appCtx, biliParser, biliConfig)
        val taskManager = TaskManager(biliParser, biliDownloader, historyManager)

        // 优先直接尝试固定端口 18923（保持 WebView localStorage 跨重启一致），避免 ServerSocket 探测后的竞态冲突
        val candidates = mutableListOf(18923)
        repeat(4) {
            try {
                ServerSocket(0).use { candidates.add(it.localPort) }
            } catch (_: Exception) {}
        }

        var lastErr: Exception? = null
        for (candidatePort in candidates.distinct()) {
            try {
                val srv = embeddedServer(CIO, host = "127.0.0.1", port = candidatePort) {
                    configureRoutes(
                        context = appCtx,
                        biliParser = biliParser,
                        biliAuth = biliAuth,
                        taskManager = taskManager,
                        historyManager = historyManager,
                        biliConfig = biliConfig,
                        onEnsureStoragePermission = onEnsureStoragePermission
                    )
                }
                srv.start(wait = false)
                engine = srv
                _port = candidatePort
                return _port
            } catch (e: Exception) {
                lastErr = e
                CrashLogger.recordNonFatal(appCtx, "LocalServer", "Bind port $candidatePort failed", e)
            }
        }
        throw IllegalStateException("本地服务启动失败：${lastErr?.message}", lastErr)
    }

    @Synchronized
    fun stop() {
        val current = engine ?: return
        engine = null
        _port = 0
        // 放到后台线程优雅关闭，避免主线程 onDestroy 阻塞或触发 ANR
        thread(start = true, isDaemon = true, name = "local-server-stop") {
            try {
                current.stop(300, 800)
            } catch (_: Exception) {}
        }
    }
}
