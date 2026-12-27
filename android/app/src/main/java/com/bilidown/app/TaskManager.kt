package com.bilidown.app

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * 下载任务管理器：协程调度 + 取消与缓存清理 + 断点重试 + 多P展开 + SSE 进度广播。
 */
class TaskManager(
    private val biliParser: BiliParser,
    private val biliDownloader: BiliDownloader,
    private val historyManager: HistoryManager
) {
    companion object {
        private const val MAX_CONCURRENCY = 4
        private const val HEARTBEAT_INTERVAL_MS = 15_000L
        private const val TIER_PREFIX = "tier:"

        const val PENDING = "pending"
        const val DOWNLOADING = "downloading"
        const val MERGING = "merging"
        const val COMPLETED = "completed"
        const val FAILED = "failed"
        const val CANCELLED = "cancelled"
    }

    private data class TaskInfo(
        var status: TaskStatus,
        var cancelToken: BiliDownloader.CancelToken = BiliDownloader.CancelToken(),
        var job: Job? = null,
        var subscribers: MutableList<Channel<ProgressMessage>> = mutableListOf()
    )

    private val tasks = ConcurrentHashMap<String, TaskInfo>()
    private val batches = ConcurrentHashMap<String, MutableList<String>>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val semaphore = Semaphore(MAX_CONCURRENCY)

    private fun nowIso(): String {
        return SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(Date())
    }

    private fun pickFormatIdByTier(formats: List<VideoFormat>, targetHeight: Int?): String? {
        if (formats.isEmpty()) return null
        if (targetHeight == null) return formats.first().id
        val withHeight = formats.map { f ->
            val h = if (f.height > 0) f.height else {
                Regex("(\\d+)p", RegexOption.IGNORE_CASE).find(f.resolution)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            }
            f to h
        }
        val candidates = withHeight.filter { it.second in 1..targetHeight }
        if (candidates.isEmpty()) {
            return withHeight.filter { it.second > 0 }.minByOrNull { it.second }?.first?.id
        }
        return candidates.maxByOrNull { it.second }?.first?.id
    }

    fun createTask(
        url: String,
        formatId: String? = null,
        downloadSubtitles: Boolean = false,
        audioOnly: Boolean = false,
        page: Int? = null,
        title: String = ""
    ): String {
        val taskId = UUID.randomUUID().toString().replace("-", "")
        val cleanedUrl = biliParser.extractUrl(url)
        val taskStatus = TaskStatus(
            id = taskId,
            url = cleanedUrl,
            title = title,
            page = page,
            format_id = formatId,
            download_subtitles = downloadSubtitles,
            audio_only = audioOnly,
            status = PENDING,
            created_at = nowIso()
        )
        tasks[taskId] = TaskInfo(status = taskStatus)
        scheduleTask(taskId)
        return taskId
    }

    fun cancelTask(taskId: String): TaskStatus? {
        val taskInfo = tasks[taskId] ?: return null
        if (taskInfo.status.status == COMPLETED) return taskInfo.status

        taskInfo.cancelToken.cancel()
        taskInfo.job?.cancel()

        val lastPct = taskInfo.status.progress.percent
        taskInfo.status = taskInfo.status.copy(
            status = CANCELLED,
            error = null,
            progress = ProgressInfo(status = CANCELLED, percent = lastPct)
        )
        biliDownloader.cleanupTaskCache(taskId)

        broadcast(
            taskId,
            ProgressMessage(
                type = "cancelled",
                status = CANCELLED,
                percent = lastPct
            )
        )
        return taskInfo.status
    }

    fun cancelBatch(batchId: String): BatchStatusResponse? {
        val taskIds = batches[batchId] ?: return null
        for (tid in taskIds) {
            val t = tasks[tid]?.status
            if (t != null && t.status != COMPLETED) {
                cancelTask(tid)
            }
        }
        return getBatchStatus(batchId)
    }

    fun retryTask(taskId: String): TaskStatus? {
        val taskInfo = tasks[taskId] ?: return null
        val cur = taskInfo.status.status
        if (cur != FAILED && cur != CANCELLED && cur != COMPLETED) return taskInfo.status

        // 失败重试保留当前进度与分片以实现断点续传；取消/完成后重下从 0% 开始
        val keepPct = if (cur == FAILED) taskInfo.status.progress.percent else 0
        if (cur != FAILED) {
            biliDownloader.cleanupTaskCache(taskId)
        }

        taskInfo.cancelToken = BiliDownloader.CancelToken()
        taskInfo.status = taskInfo.status.copy(
            status = PENDING,
            error = null,
            file_path = null,
            progress = ProgressInfo(status = PENDING, percent = keepPct)
        )
        scheduleTask(taskId)
        return taskInfo.status
    }

    private fun scheduleTask(taskId: String) {
        val taskInfo = tasks[taskId] ?: return
        val token = taskInfo.cancelToken
        taskInfo.job = scope.launch {
            if (token.isCancelled()) {
                biliDownloader.cleanupTaskCache(taskId)
                return@launch
            }
            semaphore.acquire()
            try {
                if (token.isCancelled()) {
                    biliDownloader.cleanupTaskCache(taskId)
                    return@launch
                }
                runDownload(taskId, token)
            } finally {
                semaphore.release()
            }
        }
    }

    suspend fun createBatch(
        urls: List<String>,
        formatId: String? = null,
        downloadSubtitles: Boolean = false,
        audioOnly: Boolean = false,
        pages: List<Int>? = null,
        expandPages: Boolean = true
    ): Pair<String, Int> {
        val batchId = UUID.randomUUID().toString().replace("-", "")
        val taskIds = mutableListOf<String>()
        if (!pages.isNullOrEmpty() && urls.size == 1) {
            val baseUrl = biliParser.extractUrl(urls[0])
            for (p in pages) {
                taskIds.add(createTask(baseUrl, formatId, downloadSubtitles, audioOnly, page = p))
            }
        } else if (expandPages) {
            val expandedGroups = withContext(Dispatchers.IO) {
                coroutineScope {
                    urls.map { u ->
                        async {
                            if (biliParser.isBilibili(u)) biliParser.expandPages(u)
                            else listOf(BiliParser.ExpandedPageItem(url = biliParser.extractUrl(u)))
                        }
                    }.awaitAll()
                }
            }
            for (group in expandedGroups) {
                for (item in group) {
                    taskIds.add(
                        createTask(
                            item.url,
                            formatId,
                            downloadSubtitles,
                            audioOnly,
                            page = item.page,
                            title = item.title
                        )
                    )
                }
            }
        } else {
            for (url in urls) {
                taskIds.add(createTask(url, formatId, downloadSubtitles, audioOnly))
            }
        }
        batches[batchId] = taskIds
        return batchId to taskIds.size
    }

    fun getTaskStatus(taskId: String): TaskStatus? = tasks[taskId]?.status

    fun getBatchStatus(batchId: String): BatchStatusResponse? {
        val taskIds = batches[batchId] ?: return null
        val taskList = taskIds.mapNotNull { tasks[it]?.status }
        val completed = taskList.count { it.status == COMPLETED }
        val failed = taskList.count { it.status == FAILED }
        val cancelled = taskList.count { it.status == CANCELLED }
        return BatchStatusResponse(
            batch_id = batchId,
            total = taskList.size,
            completed = completed,
            failed = failed,
            cancelled = cancelled,
            tasks = taskList
        )
    }

    fun subscribe(taskId: String): Flow<ProgressMessage> = flow {
        val taskInfo = tasks[taskId] ?: return@flow
        val channel = Channel<ProgressMessage>(Channel.BUFFERED)

        synchronized(taskInfo) {
            taskInfo.subscribers.add(channel)
        }

        val status = taskInfo.status.status
        when (status) {
            COMPLETED -> channel.trySend(
                ProgressMessage(
                    type = "completed", status = COMPLETED, percent = 100,
                    file_path = taskInfo.status.file_path ?: ""
                )
            )
            FAILED -> channel.trySend(
                ProgressMessage(
                    type = "error", status = FAILED, percent = taskInfo.status.progress.percent,
                    error = taskInfo.status.error ?: ""
                )
            )
            CANCELLED -> channel.trySend(
                ProgressMessage(
                    type = "cancelled", status = CANCELLED, percent = taskInfo.status.progress.percent
                )
            )
        }

        try {
            while (true) {
                val msg = withTimeoutOrNull(HEARTBEAT_INTERVAL_MS) { channel.receive() }
                if (msg == null) {
                    emit(ProgressMessage(type = "heartbeat"))
                } else {
                    emit(msg)
                    if (msg.type == "completed" || msg.type == "error" || msg.type == "cancelled") break
                }
            }
        } finally {
            synchronized(taskInfo) { taskInfo.subscribers.remove(channel) }
            channel.close()
        }
    }

    private fun runDownload(taskId: String, cancelToken: BiliDownloader.CancelToken) {
        val taskInfo = tasks[taskId] ?: return
        if (cancelToken.isCancelled() || taskInfo.status.status == CANCELLED) {
            biliDownloader.cleanupTaskCache(taskId)
            return
        }

        val task = taskInfo.status
        val url = task.url
        val formatId = task.format_id
        val audioOnly = task.audio_only
        val page = task.page

        val progressCallback: ProgressCallback = { progress ->
            if (!cancelToken.isCancelled() && taskInfo.status.status != CANCELLED) {
                val cbStatus = progress.status
                taskInfo.status = taskInfo.status.copy(
                    status = when (cbStatus) {
                        "downloading" -> DOWNLOADING
                        "merging" -> MERGING
                        else -> taskInfo.status.status
                    },
                    progress = progress
                )
                broadcast(
                    taskId,
                    ProgressMessage(
                        type = "progress",
                        status = cbStatus,
                        percent = progress.percent,
                        speed = progress.speed,
                        eta = progress.eta
                    )
                )
            }
        }

        try {
            val initPct = taskInfo.status.progress.percent
            taskInfo.status = taskInfo.status.copy(status = DOWNLOADING)
            broadcast(
                taskId,
                ProgressMessage(
                    type = "progress",
                    status = DOWNLOADING,
                    percent = initPct,
                    speed = if (initPct > 0) "准备中" else "解析中"
                )
            )

            if (!biliParser.isBilibili(url)) {
                throw IllegalArgumentException("暂不支持该链接，Android 端仅支持哔哩哔哩")
            }

            val parsedInfo = biliParser.parse(url, page = page)
            if (cancelToken.isCancelled()) throw BiliDownloader.DownloadCancelledError()

            val displayTitle = if (parsedInfo.partTitle.isNotEmpty()) {
                "${parsedInfo.title} · P${parsedInfo.currentPage} ${parsedInfo.partTitle}"
            } else {
                parsedInfo.title.ifEmpty { url }
            }
            taskInfo.status = taskInfo.status.copy(title = displayTitle, platform = "bilibili")

            val filePath = if (audioOnly) {
                biliDownloader.downloadAudio(
                    url,
                    progressCallback,
                    page = page,
                    parsedInfo = parsedInfo,
                    taskId = taskId,
                    cancelToken = cancelToken
                )
            } else {
                val actualFormatId = when {
                    formatId.isNullOrBlank() -> pickFormatIdByTier(parsedInfo.formats, null)
                    formatId.startsWith(TIER_PREFIX) -> {
                        val targetH = formatId.removePrefix(TIER_PREFIX).toIntOrNull()
                        pickFormatIdByTier(parsedInfo.formats, targetH)
                    }
                    else -> formatId
                }
                biliDownloader.downloadVideo(
                    url,
                    actualFormatId,
                    progressCallback,
                    page = page,
                    parsedInfo = parsedInfo,
                    taskId = taskId,
                    cancelToken = cancelToken
                )
            }

            if (cancelToken.isCancelled()) throw BiliDownloader.DownloadCancelledError()

            taskInfo.status = taskInfo.status.copy(
                status = COMPLETED,
                file_path = filePath,
                progress = ProgressInfo(status = COMPLETED, percent = 100)
            )

            try {
                historyManager.addRecord(
                    url = parsedInfo.url,
                    title = displayTitle,
                    filePath = filePath,
                    platform = "bilibili"
                )
            } catch (_: Exception) {}

            broadcast(
                taskId,
                ProgressMessage(
                    type = "completed",
                    status = COMPLETED,
                    percent = 100,
                    file_path = filePath
                )
            )
        } catch (_: BiliDownloader.DownloadCancelledError) {
            markCancelled(taskId, taskInfo)
        } catch (_: CancellationException) {
            markCancelled(taskId, taskInfo)
        } catch (e: Exception) {
            if (cancelToken.isCancelled()) {
                markCancelled(taskId, taskInfo)
                return
            }
            val errMsg = e.message ?: e.javaClass.simpleName
            val lastPct = taskInfo.status.progress.percent
            taskInfo.status = taskInfo.status.copy(
                status = FAILED,
                error = errMsg,
                progress = ProgressInfo(status = FAILED, percent = lastPct)
            )
            broadcast(
                taskId,
                ProgressMessage(
                    type = "error",
                    status = FAILED,
                    percent = lastPct,
                    error = errMsg
                )
            )
        }
    }

    private fun markCancelled(taskId: String, taskInfo: TaskInfo) {
        biliDownloader.cleanupTaskCache(taskId)
        val lastPct = taskInfo.status.progress.percent
        taskInfo.status = taskInfo.status.copy(
            status = CANCELLED,
            error = null,
            progress = ProgressInfo(status = CANCELLED, percent = lastPct)
        )
        broadcast(
            taskId,
            ProgressMessage(
                type = "cancelled",
                status = CANCELLED,
                percent = lastPct
            )
        )
    }

    private fun broadcast(taskId: String, message: ProgressMessage) {
        val taskInfo = tasks[taskId] ?: return
        synchronized(taskInfo) {
            for (channel in taskInfo.subscribers.toList()) {
                channel.trySend(message)
            }
        }
    }
}
