package com.bilidown.app

import android.content.Context
import io.ktor.http.ContentDisposition
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.Application
import io.ktor.server.application.call
import io.ktor.server.application.install
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondOutputStream
import io.ktor.server.response.respondTextWriter
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.InputStream

@Serializable
private data class ParseRequest(val url: String = "", val page: Int? = null)

@Serializable
private data class DownloadRequest(
    val url: String = "",
    val format_id: String? = null,
    val download_subtitles: Boolean = false,
    val audio_only: Boolean = false,
    val page: Int? = null
)

@Serializable
private data class BatchRequest(
    val urls: List<String> = emptyList(),
    val format_id: String? = null,
    val download_subtitles: Boolean = false,
    val audio_only: Boolean = false,
    val pages: List<Int>? = null,
    val expand_pages: Boolean = true
)

@Serializable
private data class BatchDeleteRequest(val ids: List<String> = emptyList())

@Serializable
private data class BiliConfigRequest(val sessdata: String = "")

@Serializable
private data class SwitchAccountRequest(val uid: String = "")

@Serializable
private data class SettingsRequest(
    val proxy: String? = null,
    val disclaimer_dismissed: Boolean? = null
)

private val sseJson = Json { ignoreUnknownKeys = true; encodeDefaults = true }

private fun isSafeAssetName(name: String): Boolean {
    return name.isNotBlank() && "/" !in name && "\\" !in name && ".." !in name
}

/**
 * 配置所有 HTTP 路由：与桌面端 FastAPI 路由 100% 对齐，前后端统一。
 */
fun Application.configureRoutes(
    context: Context,
    biliParser: BiliParser,
    biliAuth: BiliAuth,
    taskManager: TaskManager,
    historyManager: HistoryManager,
    biliConfig: BiliConfig,
    onEnsureStoragePermission: suspend () -> Boolean = { true }
) {
    install(ContentNegotiation) {
        json(Json {
            ignoreUnknownKeys = true
            encodeDefaults = true
        })
    }

    routing {
        // ===== 静态资源（由 Gradle 自动同步自根 frontend/ 目录） =====
        get("/") {
            call.respondAsset(context, "frontend/index.html", ContentType.Text.Html)
        }
        get("/css/{file}") {
            val file = call.parameters["file"] ?: ""
            if (!isSafeAssetName(file)) {
                call.respond(HttpStatusCode.BadRequest)
                return@get
            }
            call.respondAsset(context, "frontend/css/$file", ContentType.Text.CSS)
        }
        get("/js/{file}") {
            val file = call.parameters["file"] ?: ""
            if (!isSafeAssetName(file)) {
                call.respond(HttpStatusCode.BadRequest)
                return@get
            }
            call.respondAsset(context, "frontend/js/$file", ContentType.Text.JavaScript)
        }
        get("/assets/{file}") {
            val file = call.parameters["file"] ?: ""
            if (!isSafeAssetName(file)) {
                call.respond(HttpStatusCode.BadRequest)
                return@get
            }
            val ct = when (file.substringAfterLast('.', "").lowercase()) {
                "js", "mjs" -> ContentType.Text.JavaScript
                "css" -> ContentType.Text.CSS
                "svg" -> ContentType.Image.SVG
                "png" -> ContentType.Image.PNG
                "jpg", "jpeg" -> ContentType.Image.JPEG
                "webp" -> ContentType.parse("image/webp")
                "woff2" -> ContentType.parse("font/woff2")
                "json" -> ContentType.Application.Json
                else -> ContentType.Application.OctetStream
            }
            call.respondAsset(context, "frontend/assets/$file", ct)
        }

        // ===== API 路由 =====
        route("/api") {

            get("/health") {
                call.respond(
                    HealthResponse(
                        ok = true,
                        ffmpeg = true,
                        platforms = listOf("bilibili"),
                        can_open_folder = false
                    )
                )
            }

            get("/debug/crash-log") {
                val log = CrashLogger.readLog(context)
                call.respond(CrashLogResponse(available = true, log = log))
            }

            delete("/debug/crash-log") {
                CrashLogger.clearLog(context)
                call.respond(CrashLogResponse(available = true, log = ""))
            }

            get("/settings") {
                call.respond(
                    AppSettings(
                        disclaimer_dismissed = biliConfig.isDisclaimerDismissed(),
                        platforms = listOf("bilibili"),
                        can_open_folder = false,
                        ffmpeg = true
                    )
                )
            }

            post("/settings") {
                val req = call.receive<SettingsRequest>()
                if (req.disclaimer_dismissed != null) {
                    biliConfig.setDisclaimerDismissed(req.disclaimer_dismissed)
                }
                call.respond(
                    SettingsSaveResponse(
                        ok = true,
                        disclaimer_dismissed = biliConfig.isDisclaimerDismissed()
                    )
                )
            }

            // 解析视频元数据（支持短链、裸 BV、多P）
            post("/parse") {
                val req = call.receive<ParseRequest>()
                try {
                    if (!biliParser.isBilibili(req.url)) {
                        call.respond(
                            HttpStatusCode.BadRequest,
                            mapOf("detail" to "暂不支持该链接，Android 端仅支持哔哩哔哩")
                        )
                        return@post
                    }
                    val info = biliParser.parse(req.url, page = req.page)
                    call.respond(biliParser.toParseResult(info))
                } catch (e: Exception) {
                    call.respond(
                        HttpStatusCode.BadRequest,
                        mapOf("detail" to (e.message ?: "解析失败"))
                    )
                }
            }

            // 创建单视频 / 单分P下载任务（Android 6–9 按需申请存储权限）
            post("/download") {
                val req = call.receive<DownloadRequest>()
                onEnsureStoragePermission()
                val taskId = taskManager.createTask(
                    url = req.url,
                    formatId = req.format_id,
                    downloadSubtitles = req.download_subtitles,
                    audioOnly = req.audio_only,
                    page = req.page
                )
                call.respond(mapOf("task_id" to taskId))
            }

            // 重试任务（失败任务自动断点续传，取消任务重新下载）
            post("/tasks/{task_id}/retry") {
                val taskId = call.parameters["task_id"] ?: ""
                val task = taskManager.retryTask(taskId)
                if (task == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "任务不存在"))
                    return@post
                }
                call.respond(mapOf("task_id" to taskId, "status" to task.status))
            }

            // 取消任务并清理临时分片缓存
            post("/tasks/{task_id}/cancel") {
                val taskId = call.parameters["task_id"] ?: ""
                val task = taskManager.cancelTask(taskId)
                if (task == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "任务不存在"))
                    return@post
                }
                call.respond(mapOf("task_id" to taskId, "status" to task.status))
            }

            // 批量下载 / 多分P批量下载（默认自动展开 B站多P）
            post("/batch") {
                val req = call.receive<BatchRequest>()
                val urls = req.urls.map { it.trim() }.filter { it.isNotEmpty() }
                if (urls.isEmpty()) {
                    call.respond(HttpStatusCode.BadRequest, mapOf("detail" to "URL 列表为空"))
                    return@post
                }
                onEnsureStoragePermission()
                val pages = req.pages?.filter { it >= 1 }?.takeIf { it.isNotEmpty() }
                val (batchId, count) = taskManager.createBatch(
                    urls = urls,
                    formatId = req.format_id,
                    downloadSubtitles = req.download_subtitles,
                    audioOnly = req.audio_only,
                    pages = pages,
                    expandPages = req.expand_pages
                )
                call.respond(BatchCreateResponse(batch_id = batchId, count = count))
            }

            // 取消批次中所有未完成任务
            post("/batch/{batch_id}/cancel") {
                val batchId = call.parameters["batch_id"] ?: ""
                val status = taskManager.cancelBatch(batchId)
                if (status == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "批次不存在"))
                    return@post
                }
                call.respond(status)
            }

            // 查询任务状态
            get("/tasks/{task_id}") {
                val taskId = call.parameters["task_id"] ?: ""
                val status = taskManager.getTaskStatus(taskId)
                if (status == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "任务不存在"))
                    return@get
                }
                call.respond(status)
            }

            // SSE 进度推送
            get("/tasks/{task_id}/progress") {
                val taskId = call.parameters["task_id"] ?: ""
                if (taskManager.getTaskStatus(taskId) == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "任务不存在"))
                    return@get
                }
                call.response.headers.append(HttpHeaders.CacheControl, "no-cache")
                call.response.headers.append(HttpHeaders.Connection, "keep-alive")
                call.respondTextWriter(ContentType.Text.EventStream) {
                    try {
                        taskManager.subscribe(taskId).collect { msg ->
                            if (msg.type == "heartbeat") {
                                write(": heartbeat\n\n")
                            } else {
                                val json = sseJson.encodeToString(ProgressMessage.serializer(), msg)
                                write("data: $json\n\n")
                            }
                            flush()
                        }
                    } catch (_: Exception) {}
                }
            }

            // 查询批次状态
            get("/batch/{batch_id}") {
                val batchId = call.parameters["batch_id"] ?: ""
                val status = taskManager.getBatchStatus(batchId)
                if (status == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "批次不存在"))
                    return@get
                }
                call.respond(status)
            }

            // 历史记录
            get("/history") {
                val limit = call.parameters["limit"]?.toIntOrNull() ?: 50
                val offset = call.parameters["offset"]?.toIntOrNull() ?: 0
                call.respond(historyManager.getHistory(limit, offset))
            }

            delete("/history/{record_id}") {
                val recordId = call.parameters["record_id"] ?: ""
                if (!historyManager.deleteRecord(recordId)) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "记录不存在"))
                    return@delete
                }
                call.respond(HttpStatusCode.NoContent)
            }

            post("/history/batch-delete") {
                val req = call.receive<BatchDeleteRequest>()
                val deleted = historyManager.deleteRecords(req.ids)
                call.respond(mapOf("deleted" to deleted))
            }

            // B站扫码登录与状态
            get("/bili/qrcode/generate") {
                try {
                    call.respond(biliAuth.generateQrCode())
                } catch (e: Exception) {
                    call.respond(HttpStatusCode.BadGateway, mapOf("detail" to (e.message ?: "生成二维码失败")))
                }
            }

            get("/bili/qrcode/poll") {
                val key = call.parameters["qrcode_key"] ?: ""
                try {
                    call.respond(biliAuth.pollQrCode(key))
                } catch (e: Exception) {
                    call.respond(HttpStatusCode.BadGateway, mapOf("detail" to (e.message ?: "查询扫码状态失败")))
                }
            }

            get("/bili/status") {
                call.respond(biliAuth.getLoginStatus())
            }

            post("/bili/logout") {
                call.respond(biliAuth.logout())
            }

            post("/bili/accounts/switch") {
                val req = call.receive<SwitchAccountRequest>()
                val status = biliAuth.switchAccount(req.uid)
                if (status == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "账号不存在"))
                    return@post
                }
                call.respond(status)
            }

            delete("/bili/accounts/{uid}") {
                val uid = call.parameters["uid"] ?: ""
                val status = biliAuth.removeAccount(uid)
                if (status == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "账号不存在"))
                    return@delete
                }
                call.respond(status)
            }

            // 兼容手动 SESSDATA 接口
            get("/bili/config") {
                call.respond(mapOf("sessdata" to biliConfig.getSessdata()))
            }

            post("/bili/config") {
                val req = call.receive<BiliConfigRequest>()
                biliConfig.setSessdata(req.sessdata)
                call.respond(mapOf("ok" to true))
            }

            // 本地文件管理
            get("/files") {
                call.respond(historyManager.getFiles())
            }

            get("/files/{filename}/download") {
                val filename = call.parameters["filename"] ?: ""
                val openable = historyManager.openFileByName(filename)
                if (openable == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "文件不存在"))
                    return@get
                }
                val stream = openable.openStream()
                if (stream == null) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "无法读取文件"))
                    return@get
                }
                call.response.header(
                    HttpHeaders.ContentDisposition,
                    ContentDisposition.Attachment.withParameter(
                        ContentDisposition.Parameters.FileName, openable.name
                    ).toString()
                )
                val ct = ContentType.parse(openable.mimeType)
                call.respondOutputStream(ct) {
                    stream.use { input -> input.copyTo(this, bufferSize = 64 * 1024) }
                }
            }

            delete("/files/{filename}") {
                val filename = call.parameters["filename"] ?: ""
                if (!historyManager.deleteFileByName(filename)) {
                    call.respond(HttpStatusCode.NotFound, mapOf("detail" to "文件不存在"))
                    return@delete
                }
                call.respond(HttpStatusCode.NoContent)
            }
        }
    }
}

private suspend fun io.ktor.server.application.ApplicationCall.respondAsset(
    context: Context,
    path: String,
    contentType: ContentType
) {
    val asset = try {
        context.assets.open(path)
    } catch (_: Exception) {
        respond(HttpStatusCode.NotFound)
        return
    }
    asset.use { stream: InputStream ->
        val bytes = stream.readBytes()
        respondBytes(bytes, contentType)
    }
}
