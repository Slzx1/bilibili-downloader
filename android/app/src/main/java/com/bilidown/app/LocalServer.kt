package com.bilidown.app

import android.content.Context
import io.ktor.server.cio.CIO
import io.ktor.server.engine.ApplicationEngine
import io.ktor.server.engine.embeddedServer
import java.net.ServerSocket

class LocalServer(
    private val context: Context,
    private val onEnsureStoragePermission: suspend () -> Boolean = { true }
) {

    private var engine: ApplicationEngine? = null
    private var _port: Int = 0

    val port: Int get() = _port

    fun start(): Int {
        // 优先绑定固定本地端口，使 WebView localStorage（如深浅主题）跨重启保持；冲突时回退系统动态端口
        _port = try {
            ServerSocket(18923).use { it.localPort }
        } catch (_: Exception) {
            ServerSocket(0).use { it.localPort }
        }

        val biliConfig = BiliConfig(context)
        val biliAuth = BiliAuth(biliConfig)
        val historyManager = HistoryManager(context)
        val biliParser = BiliParser(biliConfig)
        val biliDownloader = BiliDownloader(context, biliParser, biliConfig)
        val taskManager = TaskManager(biliParser, biliDownloader, historyManager)

        engine = embeddedServer(CIO, host = "127.0.0.1", port = _port) {
            configureRoutes(
                context = context,
                biliParser = biliParser,
                biliAuth = biliAuth,
                taskManager = taskManager,
                historyManager = historyManager,
                biliConfig = biliConfig,
                onEnsureStoragePermission = onEnsureStoragePermission
            )
        }.also { it.start(wait = false) }

        return _port
    }

    fun stop() {
        engine?.stop(500, 1000)
        engine = null
    }
}
