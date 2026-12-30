package com.bilidown.app

import android.content.Context
import android.os.Build
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 轻量本地崩溃日志记录器：
 * 捕获未处理异常与 WebView 渲染进程回收等关键事件，持久化到本地 filesDir，
 * 便于偶发闪退时在设置弹窗中一键复制定位。
 */
object CrashLogger {

    private const val LOG_FILE_NAME = "last_crash.log"
    private const val MAX_LOG_BYTES = 16 * 1024
    private val installed = AtomicBoolean(false)

    fun install(context: Context) {
        if (!installed.compareAndSet(false, true)) return
        val appCtx = context.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            try {
                writeEntry(appCtx, "FATAL (${thread.name})", throwable)
            } catch (_: Throwable) {}
            previous?.uncaughtException(thread, throwable)
        }
    }

    fun recordNonFatal(context: Context, tag: String, detail: String, throwable: Throwable? = null) {
        try {
            writeEntry(context.applicationContext, "NON-FATAL ($tag): $detail", throwable)
        } catch (_: Throwable) {}
    }

    fun readLog(context: Context): String {
        return try {
            val file = File(context.applicationContext.filesDir, LOG_FILE_NAME)
            if (!file.exists()) "" else file.readText(Charsets.UTF_8)
        } catch (_: Exception) {
            ""
        }
    }

    fun clearLog(context: Context) {
        try {
            val file = File(context.applicationContext.filesDir, LOG_FILE_NAME)
            if (file.exists()) file.delete()
        } catch (_: Exception) {}
    }

    @Synchronized
    private fun writeEntry(context: Context, header: String, throwable: Throwable?) {
        val ts = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
        val sb = StringBuilder()
        sb.append("[$ts] $header\n")
        sb.append("App: BV Loader ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})\n")
        sb.append("Device: ${Build.MANUFACTURER} ${Build.MODEL} | Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})\n")
        if (throwable != null) {
            val sw = StringWriter()
            throwable.printStackTrace(PrintWriter(sw))
            sb.append(sw.toString())
        }
        sb.append("\n---\n")

        val file = File(context.filesDir, LOG_FILE_NAME)
        val existing = if (file.exists()) {
            try { file.readText(Charsets.UTF_8) } catch (_: Exception) { "" }
        } else ""
        val combined = sb.toString() + existing
        val trimmed = if (combined.length > MAX_LOG_BYTES) combined.substring(0, MAX_LOG_BYTES) else combined
        file.writeText(trimmed, Charsets.UTF_8)
    }
}
