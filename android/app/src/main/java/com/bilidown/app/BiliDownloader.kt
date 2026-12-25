package com.bilidown.app

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.TimeUnit

typealias ProgressCallback = (progress: ProgressInfo) -> Unit

class BiliDownloader(
    private val context: Context,
    private val parser: BiliParser,
    private val biliConfig: BiliConfig
) {

    companion object {
        private const val MAX_RETRIES = 3
        private const val CHUNK_SIZE = 64 * 1024
        private const val RETRY_DELAY_MS = 1500L
        private const val PROGRESS_INTERVAL_MS = 200L
    }

    private fun uniqueFile(dir: File, stem: String, ext: String): File {
        var candidate = File(dir, "$stem$ext")
        if (!candidate.exists()) return candidate
        var idx = 1
        while (true) {
            candidate = File(dir, "$stem ($idx)$ext")
            if (!candidate.exists()) return candidate
            idx++
        }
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
        parsedInfo: BiliParser.ParseInfo? = null
    ): String {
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

        val outputDir = HistoryManager.getDownloadDir(context)
        val outputPath = uniqueFile(outputDir, buildStem(info, "video"), ".mp4").absolutePath

        val tmpId = UUID.randomUUID().toString().take(8)
        val videoTmp = File(context.cacheDir, "bili_${tmpId}_v.mp4")
        val audioTmp = File(context.cacheDir, "bili_${tmpId}_a.m4a")
        val client = newDownloadClient()

        try {
            streamDownload(videoUrl, client, videoTmp, progressCallback, 0, 82, "视频")
            streamDownload(audioUrl, client, audioTmp, progressCallback, 82, 95, "音频")

            progressCallback?.invoke(
                ProgressInfo(status = "merging", percent = 95, speed = "合并中", eta = "")
            )
            FFmpegHelper.mergeAudioVideo(videoTmp.absolutePath, audioTmp.absolutePath, outputPath)
            return outputPath
        } catch (e: FFmpegHelper.FFmpegError) {
            throw BiliParser.BiliError(e.message ?: "ffmpeg 合并失败")
        } finally {
            videoTmp.delete()
            audioTmp.delete()
        }
    }

    fun downloadAudio(
        url: String,
        progressCallback: ProgressCallback? = null,
        page: Int? = null,
        parsedInfo: BiliParser.ParseInfo? = null
    ): String {
        val info = parsedInfo ?: parser.parse(url, page = page)
        val audioUrl = parser.getBestAudioUrl(info.dash)

        val outputDir = HistoryManager.getDownloadDir(context)
        val outputPath = uniqueFile(outputDir, buildStem(info, "audio"), ".mp3").absolutePath

        val tmpId = UUID.randomUUID().toString().take(8)
        val audioTmp = File(context.cacheDir, "bili_${tmpId}_a.m4a")
        val client = newDownloadClient()

        try {
            streamDownload(audioUrl, client, audioTmp, progressCallback, 0, 90, "音频")
            progressCallback?.invoke(
                ProgressInfo(status = "merging", percent = 90, speed = "转码 MP3", eta = "")
            )
            FFmpegHelper.convertToMp3(audioTmp.absolutePath, outputPath)
            return outputPath
        } catch (e: FFmpegHelper.FFmpegError) {
            throw BiliParser.BiliError(e.message ?: "ffmpeg 转码失败")
        } finally {
            audioTmp.delete()
        }
    }

    private fun streamDownload(
        url: String,
        client: OkHttpClient,
        dest: File,
        progressCallback: ProgressCallback?,
        weightStart: Int,
        weightEnd: Int,
        label: String
    ) {
        var attempt = 0
        while (true) {
            attempt++
            try {
                downloadWithResume(url, client, dest, progressCallback, weightStart, weightEnd, label)
                return
            } catch (e: java.io.IOException) {
                if (attempt < MAX_RETRIES) {
                    Thread.sleep(RETRY_DELAY_MS)
                    continue
                }
                throw BiliParser.BiliError("下载${label}流失败（重试 $MAX_RETRIES 次仍失败）：${e.message}")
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
        label: String
    ) {
        val resumePos = if (dest.exists()) dest.length() else 0L
        val requestBuilder = Request.Builder().url(url)
        BiliParser.HEADERS.forEach { (k, v) -> requestBuilder.header(k, v) }
        if (resumePos > 0) requestBuilder.header("Range", "bytes=$resumePos-")

        client.newCall(requestBuilder.build()).execute().use { resp: Response ->
            if (!resp.isSuccessful) throw java.io.IOException("HTTP ${resp.code}")

            val contentLength = resp.body?.contentLength() ?: 0L
            val actualResume = if (resumePos > 0 && resp.code == 200) 0L else resumePos
            val total = if (contentLength > 0) contentLength + actualResume else 0L

            val raf = RandomAccessFile(dest, "rw")
            try {
                raf.seek(actualResume)
                val inputStream = resp.body?.byteStream() ?: throw java.io.IOException("无响应体")
                val buffer = ByteArray(CHUNK_SIZE)
                var downloaded = actualResume
                var sessionBytes = 0L
                val startMs = System.currentTimeMillis()
                var lastEmitMs = 0L

                while (true) {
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
                        val percent = weightStart + (ratio * (weightEnd - weightStart)).toInt()
                        try {
                            progressCallback(
                                ProgressInfo(
                                    status = "downloading",
                                    percent = percent,
                                    speed = formatSpeed(bps),
                                    eta = formatEta(etaSec)
                                )
                            )
                        } catch (_: Exception) {}
                    }
                }
            } finally {
                raf.close()
            }
        }
    }

    private fun newDownloadClient(): OkHttpClient {
        return OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }
}
