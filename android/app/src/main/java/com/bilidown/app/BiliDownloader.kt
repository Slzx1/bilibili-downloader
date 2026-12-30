package com.bilidown.app

import android.content.Context
import com.arthenica.ffmpegkit.FFmpegKit
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.regex.Pattern

typealias ProgressCallback = (progress: ProgressInfo) -> Unit

class BiliDownloader(
    private val context: Context,
    private val parser: BiliParser,
    private val biliConfig: BiliConfig
) {
    class DownloadCancelledError(message: String = "任务已取消") : Exception(message)

    /**
     * 协同取消令牌：触发 cancel() 时立即中断当前 OkHttp 流、FFmpeg 会话与重连退避等待。
     */
    class CancelToken {
        private val cancelled = AtomicBoolean(false)
        private val latch = CountDownLatch(1)
        private val activeCall = AtomicReference<Call?>(null)
        private val activeFfmpegId = AtomicReference<Long?>(null)

        fun isCancelled(): Boolean = cancelled.get()

        fun attachCall(call: Call?) {
            activeCall.set(call)
            if (cancelled.get()) {
                try { call?.cancel() } catch (_: Exception) {}
            }
        }

        fun attachFfmpegSession(sessionId: Long?) {
            activeFfmpegId.set(sessionId)
            if (cancelled.get() && sessionId != null) {
                try { FFmpegKit.cancel(sessionId) } catch (_: Exception) {}
            }
        }

        /** 可中断等待：若在等待期间被取消，立刻返回 true。 */
        fun sleepInterruptibly(delayMs: Long): Boolean {
            if (cancelled.get()) return true
            return try {
                latch.await(delayMs, TimeUnit.MILLISECONDS) || cancelled.get()
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                true
            }
        }

        fun cancel() {
            if (cancelled.compareAndSet(false, true)) {
                latch.countDown()
                try { activeCall.get()?.cancel() } catch (_: Exception) {}
                activeFfmpegId.get()?.let { id ->
                    try { FFmpegKit.cancel(id) } catch (_: Exception) {}
                }
            }
        }
    }

    companion object {
        private val RETRY_BACKOFF_MS = longArrayOf(2_000L, 4_000L, 8_000L, 12_000L, 16_000L)
        private const val CHUNK_SIZE = 64 * 1024
        private const val PROGRESS_INTERVAL_MS = 200L
        private val CONTENT_RANGE_TOTAL_RE = Pattern.compile("/(\\d+)\\s*$")
    }

    private fun taskCacheDir(taskId: String?): File {
        val safeKey = (taskId ?: "").replace(Regex("[^0-9A-Za-z_-]"), "")
            .ifEmpty { UUID.randomUUID().toString().replace("-", "").take(12) }
        return File(File(context.cacheDir, "dl_cache"), safeKey)
    }

    fun cleanupTaskCache(taskId: String?) {
        if (taskId.isNullOrBlank()) return
        try {
            val dir = taskCacheDir(taskId)
            if (dir.exists()) dir.deleteRecursively()
        } catch (_: Exception) {}
    }

    private fun buildStem(info: BiliParser.ParseInfo, fallback: String): String {
        val base = info.title.ifEmpty { fallback }
        return if (info.pages.size > 1) {
            val part = info.partTitle.trim()
            if (part.isNotEmpty() && part != base) {
                parser.safeFilename("${base}_P${info.currentPage}_$part", fallback)
            } else {
                parser.safeFilename("${base}_P${info.currentPage}", fallback)
            }
        } else {
            parser.safeFilename(base, fallback)
        }
    }

    fun downloadVideo(
        url: String,
        formatId: String?,
        progressCallback: ProgressCallback? = null,
        page: Int? = null,
        parsedInfo: BiliParser.ParseInfo? = null,
        taskId: String? = null,
        cancelToken: CancelToken? = null
    ): String {
        if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()

        val info = parsedInfo ?: parser.parse(url, page = page)
        if (info.formats.isEmpty()) throw BiliParser.BiliError("无可用视频流")

        val targetQn = formatId ?: info.formats.first().id
        val selected = info.formats.find { it.id == targetQn } ?: info.formats.first()
        if (selected.id != targetQn && progressCallback != null) {
            progressCallback(
                ProgressInfo(
                    status = "downloading", percent = 0,
                    speed = "已调整为 ${selected.resolution}", eta = ""
                )
            )
        }

        val videoUrl = info.streamUrls[selected.id]
            ?: throw BiliParser.BiliError("清晰度 ${selected.resolution} 无视频流 URL")
        val audioUrl = parser.getBestAudioUrl(info.dash)

        val persistentCache = !taskId.isNullOrBlank()
        val cacheDir = taskCacheDir(taskId).apply { mkdirs() }
        val videoTmp = File(cacheDir, "video.part")
        val videoDone = File(cacheDir, "video.done")
        val audioTmp = File(cacheDir, "audio.part")
        val audioDone = File(cacheDir, "audio.done")
        val mergedTmp = File(cacheDir, "out.mp4")
        val qnFile = File(cacheDir, "qn.txt")

        val savedQn = if (qnFile.exists()) qnFile.readText().trim() else ""
        if (savedQn.isNotEmpty() && savedQn != selected.id) {
            videoTmp.delete()
            videoDone.delete()
        }
        qnFile.writeText(selected.id)

        val client = newDownloadClient()
        val stem = buildStem(info, "video")

        try {
            if (videoDone.exists() && videoTmp.exists() && videoTmp.length() > 0L) {
                progressCallback?.invoke(
                    ProgressInfo(status = "downloading", percent = 82, speed = "断点续传", eta = "")
                )
            } else {
                streamDownload(
                    videoUrl, client, videoTmp, progressCallback, 0, 82, "视频",
                    cancelToken = cancelToken, doneMarker = videoDone
                )
            }

            if (audioDone.exists() && audioTmp.exists() && audioTmp.length() > 0L) {
                progressCallback?.invoke(
                    ProgressInfo(status = "downloading", percent = 95, speed = "断点续传", eta = "")
                )
            } else {
                streamDownload(
                    audioUrl, client, audioTmp, progressCallback, 82, 95, "音频",
                    cancelToken = cancelToken, doneMarker = audioDone
                )
            }

            if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()

            progressCallback?.invoke(
                ProgressInfo(status = "merging", percent = 95, speed = "合并中", eta = "")
            )
            mergedTmp.delete()
            FFmpegHelper.mergeAudioVideo(
                videoTmp.absolutePath,
                audioTmp.absolutePath,
                mergedTmp.absolutePath,
                isCancelled = { cancelToken?.isCancelled() == true },
                onSessionStart = { id -> cancelToken?.attachFfmpegSession(id) },
                onSessionEnd = { cancelToken?.attachFfmpegSession(null) }
            )
            if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()

            val published = MediaStorageHelper.publishFile(context, mergedTmp, stem, ".mp4")
            cacheDir.deleteRecursively()
            return published
        } catch (e: FFmpegHelper.FFmpegCancelledError) {
            cacheDir.deleteRecursively()
            throw DownloadCancelledError(e.message ?: "任务已取消")
        } catch (e: DownloadCancelledError) {
            cacheDir.deleteRecursively()
            throw e
        } catch (e: FFmpegHelper.FFmpegError) {
            mergedTmp.delete()
            if (!persistentCache) cacheDir.deleteRecursively()
            throw BiliParser.BiliError(e.message ?: "ffmpeg 合并失败")
        } catch (e: Exception) {
            mergedTmp.delete()
            if (cancelToken?.isCancelled() == true) {
                cacheDir.deleteRecursively()
                throw DownloadCancelledError()
            }
            // 网络失败时保留分片缓存，供用户恢复网络后手动断点续传
            if (!persistentCache) cacheDir.deleteRecursively()
            throw e
        }
    }

    fun downloadAudio(
        url: String,
        progressCallback: ProgressCallback? = null,
        page: Int? = null,
        parsedInfo: BiliParser.ParseInfo? = null,
        taskId: String? = null,
        cancelToken: CancelToken? = null
    ): String {
        if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()

        val info = parsedInfo ?: parser.parse(url, page = page)
        val audioUrl = parser.getBestAudioUrl(info.dash)

        val persistentCache = !taskId.isNullOrBlank()
        val cacheDir = taskCacheDir(taskId).apply { mkdirs() }
        val audioTmp = File(cacheDir, "audio.part")
        val audioDone = File(cacheDir, "audio.done")
        val mp3Tmp = File(cacheDir, "out.mp3")
        val client = newDownloadClient()
        val stem = buildStem(info, "audio")

        try {
            if (audioDone.exists() && audioTmp.exists() && audioTmp.length() > 0L) {
                progressCallback?.invoke(
                    ProgressInfo(status = "downloading", percent = 90, speed = "断点续传", eta = "")
                )
            } else {
                streamDownload(
                    audioUrl, client, audioTmp, progressCallback, 0, 90, "音频",
                    cancelToken = cancelToken, doneMarker = audioDone
                )
            }

            if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()

            progressCallback?.invoke(
                ProgressInfo(status = "merging", percent = 90, speed = "转码 MP3", eta = "")
            )
            mp3Tmp.delete()
            FFmpegHelper.convertToMp3(
                audioTmp.absolutePath,
                mp3Tmp.absolutePath,
                isCancelled = { cancelToken?.isCancelled() == true },
                onSessionStart = { id -> cancelToken?.attachFfmpegSession(id) },
                onSessionEnd = { cancelToken?.attachFfmpegSession(null) }
            )
            if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()

            val published = MediaStorageHelper.publishFile(context, mp3Tmp, stem, ".mp3")
            cacheDir.deleteRecursively()
            return published
        } catch (e: FFmpegHelper.FFmpegCancelledError) {
            cacheDir.deleteRecursively()
            throw DownloadCancelledError(e.message ?: "任务已取消")
        } catch (e: DownloadCancelledError) {
            cacheDir.deleteRecursively()
            throw e
        } catch (e: FFmpegHelper.FFmpegError) {
            mp3Tmp.delete()
            if (!persistentCache) cacheDir.deleteRecursively()
            throw BiliParser.BiliError(e.message ?: "ffmpeg 转码失败")
        } catch (e: Exception) {
            mp3Tmp.delete()
            if (cancelToken?.isCancelled() == true) {
                cacheDir.deleteRecursively()
                throw DownloadCancelledError()
            }
            if (!persistentCache) cacheDir.deleteRecursively()
            throw e
        }
    }

    private fun streamDownload(
        url: String,
        client: OkHttpClient,
        dest: File,
        progressCallback: ProgressCallback?,
        weightStart: Int,
        weightEnd: Int,
        label: String,
        cancelToken: CancelToken?,
        doneMarker: File?
    ) {
        val maxRetries = RETRY_BACKOFF_MS.size
        var lastPercent = weightStart

        for (attempt in 0..maxRetries) {
            if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()
            try {
                lastPercent = downloadWithResume(
                    url, client, dest, progressCallback, weightStart, weightEnd, cancelToken, doneMarker
                )
                return
            } catch (e: DownloadCancelledError) {
                throw e
            } catch (e: java.io.IOException) {
                if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()
                if (attempt < maxRetries) {
                    val delayMs = RETRY_BACKOFF_MS[attempt]
                    val delaySec = delayMs / 1000L
                    try {
                        progressCallback?.invoke(
                            ProgressInfo(
                                status = "downloading",
                                percent = lastPercent,
                                speed = "网络重连 ${attempt + 1}/$maxRetries (${delaySec}s)",
                                eta = ""
                            )
                        )
                    } catch (_: Exception) {}
                    if (cancelToken != null) {
                        if (cancelToken.sleepInterruptibly(delayMs)) throw DownloadCancelledError()
                    } else {
                        Thread.sleep(delayMs)
                    }
                    continue
                }
                throw BiliParser.BiliError("下载${label}流失败（自动重试 $maxRetries 次仍失败，可网络恢复后断点续传）：${e.message}")
            }
        }
    }

    private fun formatSpeed(bytesPerSec: Double): String {
        if (bytesPerSec <= 0) return ""
        return when {
            bytesPerSec >= 1024 * 1024 -> String.format("%.1f MB/s", bytesPerSec / (1024 * 1024))
            bytesPerSec >= 1024 -> String.format("%.0f KB/s", bytesPerSec / 1024)
            else -> "${bytesPerSec.toInt()} B/s"
        }
    }

    private fun formatEta(seconds: Double): String {
        if (seconds <= 0 || seconds > 86400) return ""
        val sec = seconds.toLong()
        val m = (sec % 3600) / 60
        val s = sec % 60
        val h = sec / 3600
        return if (h > 0) String.format("%02d:%02d:%02d", h, m, s)
        else String.format("%02d:%02d", m, s)
    }

    private fun downloadWithResume(
        url: String,
        client: OkHttpClient,
        dest: File,
        progressCallback: ProgressCallback?,
        weightStart: Int,
        weightEnd: Int,
        cancelToken: CancelToken?,
        doneMarker: File?
    ): Int {
        if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()
        val resumePos = if (dest.exists()) dest.length() else 0L
        val requestBuilder = Request.Builder().url(url)
        BiliParser.HEADERS.forEach { (k, v) -> requestBuilder.header(k, v) }
        if (resumePos > 0) requestBuilder.header("Range", "bytes=$resumePos-")

        val call = client.newCall(requestBuilder.build())
        cancelToken?.attachCall(call)
        var lastPercent = weightStart
        try {
            call.execute().use { resp: Response ->
                if (resp.code == 416 && resumePos > 0L) {
                    val cr = resp.header("Content-Range") ?: ""
                    val m = CONTENT_RANGE_TOTAL_RE.matcher(cr)
                    if (m.find()) {
                        val totalLen = m.group(1)?.toLongOrNull() ?: 0L
                        if (totalLen > 0L && resumePos >= totalLen) {
                            doneMarker?.writeText("ok")
                            return weightEnd
                        }
                    }
                    dest.delete()
                    throw java.io.IOException("断点校验异常，重新下载")
                }

                if (!resp.isSuccessful) throw java.io.IOException("HTTP ${resp.code}")

                val contentLength = resp.body?.contentLength() ?: 0L
                val actualResume = if (resumePos > 0 && resp.code == 200) 0L else resumePos
                val total = if (contentLength > 0) contentLength + actualResume else 0L

                if (total > 0 && actualResume > 0) {
                    val ratio = (actualResume.toDouble() / total).coerceAtMost(1.0)
                    lastPercent = weightStart + (ratio * (weightEnd - weightStart)).toInt()
                    try {
                        progressCallback?.invoke(
                            ProgressInfo(
                                status = "downloading",
                                percent = lastPercent,
                                speed = "断点续传中",
                                eta = ""
                            )
                        )
                    } catch (_: Exception) {}
                }

                dest.parentFile?.mkdirs()
                val raf = RandomAccessFile(dest, "rw")
                try {
                    if (actualResume == 0L && dest.length() > 0L) {
                        raf.setLength(0L)
                    }
                    raf.seek(actualResume)
                    val inputStream = resp.body?.byteStream() ?: throw java.io.IOException("无响应体")
                    val buffer = ByteArray(CHUNK_SIZE)
                    var downloaded = actualResume
                    var sessionBytes = 0L
                    val startMs = System.currentTimeMillis()
                    var lastEmitMs = 0L

                    while (true) {
                        if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()
                        val read = inputStream.read(buffer)
                        if (read == -1) break
                        raf.write(buffer, 0, read)
                        downloaded += read
                        sessionBytes += read

                        val now = System.currentTimeMillis()
                        if (progressCallback != null && total > 0 &&
                            (now - lastEmitMs >= PROGRESS_INTERVAL_MS || downloaded >= total)
                        ) {
                            lastEmitMs = now
                            val elapsedSec = ((now - startMs).coerceAtLeast(50L)) / 1000.0
                            val bps = sessionBytes / elapsedSec
                            val remBytes = (total - downloaded).coerceAtLeast(0L)
                            val etaSec = if (bps > 0) remBytes / bps else 0.0
                            val ratio = (downloaded.toDouble() / total).coerceAtMost(1.0)
                            lastPercent = weightStart + (ratio * (weightEnd - weightStart)).toInt()
                            try {
                                progressCallback(
                                    ProgressInfo(
                                        status = "downloading",
                                        percent = lastPercent,
                                        speed = formatSpeed(bps),
                                        eta = formatEta(etaSec)
                                    )
                                )
                            } catch (_: Exception) {}
                        }
                    }

                    if (cancelToken?.isCancelled() == true) throw DownloadCancelledError()
                    if (total > 0 && downloaded < total) {
                        throw java.io.IOException("连接提前中断 ($downloaded/$total)")
                    }
                } finally {
                    raf.close()
                }
            }
            doneMarker?.writeText("ok")
            return weightEnd
        } finally {
            cancelToken?.attachCall(null)
        }
    }

    private fun newDownloadClient(): OkHttpClient {
        return OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }
}
