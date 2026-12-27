package com.bilidown.app

import com.arthenica.ffmpegkit.FFmpegKit
import com.arthenica.ffmpegkit.FFmpegKitConfig
import com.arthenica.ffmpegkit.ReturnCode
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicReference

/**
 * ffmpeg-kit 封装：音视频合并 + 音频转码 MP3（支持即时取消）。
 */
object FFmpegHelper {

    /** 自定义异常：ffmpeg 执行失败 */
    open class FFmpegError(message: String) : Exception(message)

    /** 自定义异常：用户主动取消 ffmpeg */
    class FFmpegCancelledError(message: String = "任务已取消") : FFmpegError(message)

    fun isAvailable(): Boolean {
        return try {
            FFmpegKitConfig.getFFmpegVersion()
            true
        } catch (e: Exception) {
            false
        }
    }

    fun mergeAudioVideo(
        videoPath: String,
        audioPath: String,
        outputPath: String,
        isCancelled: () -> Boolean = { false },
        onSessionStart: (Long) -> Unit = {},
        onSessionEnd: () -> Unit = {}
    ) {
        if (isCancelled()) throw FFmpegCancelledError()
        if (!File(videoPath).exists()) {
            throw FFmpegError("视频文件不存在：$videoPath")
        }
        if (!File(audioPath).exists()) {
            throw FFmpegError("音频文件不存在：$audioPath")
        }

        File(outputPath).parentFile?.mkdirs()
        val command = "-i \"$videoPath\" -i \"$audioPath\" -c copy -y \"$outputPath\""
        executeCommand(command, "合并", isCancelled, onSessionStart, onSessionEnd)
    }

    fun convertToMp3(
        inputPath: String,
        outputPath: String,
        isCancelled: () -> Boolean = { false },
        onSessionStart: (Long) -> Unit = {},
        onSessionEnd: () -> Unit = {}
    ) {
        if (isCancelled()) throw FFmpegCancelledError()
        if (!File(inputPath).exists()) {
            throw FFmpegError("输入音频文件不存在：$inputPath")
        }

        File(outputPath).parentFile?.mkdirs()
        val command = "-y -i \"$inputPath\" -c:a libmp3lame -f mp3 -q:a 2 \"$outputPath\""
        executeCommand(command, "转码MP3", isCancelled, onSessionStart, onSessionEnd)
    }

    private fun executeCommand(
        command: String,
        label: String,
        isCancelled: () -> Boolean,
        onSessionStart: (Long) -> Unit,
        onSessionEnd: () -> Unit
    ) {
        val latch = CountDownLatch(1)
        val completedRef = AtomicReference<com.arthenica.ffmpegkit.FFmpegSession?>(null)
        val session = FFmpegKit.executeAsync(command) { completed ->
            completedRef.set(completed)
            latch.countDown()
        }
        onSessionStart(session.sessionId)
        if (isCancelled()) {
            FFmpegKit.cancel(session.sessionId)
        }
        try {
            latch.await()
        } catch (_: InterruptedException) {
            FFmpegKit.cancel(session.sessionId)
            Thread.currentThread().interrupt()
            throw FFmpegCancelledError()
        } finally {
            onSessionEnd()
        }

        val finished = completedRef.get() ?: session
        val rc = finished.returnCode
        if (isCancelled() || ReturnCode.isCancel(rc)) {
            throw FFmpegCancelledError()
        }
        if (!ReturnCode.isSuccess(rc)) {
            val logs = finished.allLogsAsString ?: ""
            val tail = if (logs.length > 500) logs.takeLast(500) else logs
            throw FFmpegError("ffmpeg${label}失败（返回码 $rc）：$tail")
        }
    }
}
