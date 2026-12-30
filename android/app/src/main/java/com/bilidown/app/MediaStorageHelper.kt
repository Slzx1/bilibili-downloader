package com.bilidown.app

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileInputStream
import java.io.InputStream

/**
 * 统一媒体存储层（方案 A）：
 * - Android 10+ (API 29+)：通过官方 MediaStore.Downloads 写入公共 Download/VideoFetcher/，
 *   无需任何危险存储权限弹窗，系统相册与文件管理器立即可见。
 * - Android 6–9 (API 24–28)：使用公共 Download/VideoFetcher/（按需申请 WRITE_EXTERNAL_STORAGE）
 *   并触发 MediaScannerConnection 扫描入库；未授权时回退到应用私有目录。
 */
object MediaStorageHelper {

    private const val SUB_DIR = "VideoFetcher"

    data class StoredEntry(
        val name: String,
        val size: Long,
        val pathOrUri: String,
        val mtimeSec: Long
    )

    data class OpenableFile(
        val name: String,
        val mimeType: String,
        val openStream: () -> InputStream?
    )

    fun getFallbackPrivateDir(context: Context): File {
        val base = context.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: context.filesDir
        val dir = File(base, "BiliDownloads")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    fun getLegacyPublicDir(): File {
        return File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
            SUB_DIR
        )
    }

    private fun uniqueLegacyFile(dir: File, stem: String, ext: String): File {
        var candidate = File(dir, "$stem$ext")
        if (!candidate.exists()) return candidate
        var idx = 1
        while (true) {
            candidate = File(dir, "$stem ($idx)$ext")
            if (!candidate.exists()) return candidate
            idx++
        }
    }

    private fun guessMime(ext: String): String {
        return when (ext.lowercase().trimStart('.')) {
            "mp4" -> "video/mp4"
            "mp3" -> "audio/mpeg"
            "m4a" -> "audio/mp4"
            "webm" -> "video/webm"
            else -> "application/octet-stream"
        }
    }

    /**
     * 将临时成品文件（已由 FFmpeg 合并/转码完成）发布到最终存储位置，
     * 返回持久路径或 content:// URI。
     */
    fun publishFile(context: Context, sourceFile: File, stem: String, ext: String): String {
        val cleanExt = if (ext.startsWith(".")) ext else ".$ext"
        val mime = guessMime(cleanExt)

        // Android 10+ (API 29+)：优先通过 MediaStore.Downloads 零权限写入公共 Download/VideoFetcher/
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                val resolver = context.contentResolver
                val relativePath = "${Environment.DIRECTORY_DOWNLOADS}/$SUB_DIR"
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, "$stem$cleanExt")
                    put(MediaStore.MediaColumns.MIME_TYPE, mime)
                    put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    try {
                        resolver.openOutputStream(uri)?.use { out ->
                            FileInputStream(sourceFile).use { input ->
                                input.copyTo(out, bufferSize = 64 * 1024)
                            }
                        } ?: throw IllegalStateException("无法打开 MediaStore 输出流")

                        val done = ContentValues().apply {
                            put(MediaStore.MediaColumns.IS_PENDING, 0)
                        }
                        resolver.update(uri, done, null, null)
                        return uri.toString()
                    } catch (e: Exception) {
                        // 写入失败时清理残留占位条目
                        try {
                            resolver.delete(uri, null, null)
                        } catch (_: Exception) {}
                        throw e
                    }
                }
            } catch (_: Exception) {
                // 极端 ROM 异常时回退到私有目录，不让下载失败
            }
            val dest = uniqueLegacyFile(getFallbackPrivateDir(context), stem, cleanExt)
            sourceFile.copyTo(dest, overwrite = true)
            return dest.absolutePath
        }

        // Android 6–9：优先写入公共 Download/VideoFetcher/ 并触发媒体扫描，无权限则回退私有目录
        val publicDir = getLegacyPublicDir()
        val targetDir = if (canWriteDir(publicDir)) publicDir else getFallbackPrivateDir(context)
        val dest = uniqueLegacyFile(targetDir, stem, cleanExt)
        sourceFile.copyTo(dest, overwrite = true)
        if (targetDir == publicDir) {
            try {
                MediaScannerConnection.scanFile(context, arrayOf(dest.absolutePath), arrayOf(mime), null)
            } catch (_: Exception) {}
        }
        return dest.absolutePath
    }

    private fun canWriteDir(dir: File): Boolean {
        if (!dir.exists() && !dir.mkdirs()) return false
        val probe = File(dir, ".write_test")
        return try {
            if (probe.createNewFile()) {
                probe.delete()
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    /**
     * 列出已下载文件（Android 10+ 合并查询 MediaStore.Downloads 与私有回退目录）。
     */
    fun listFiles(context: Context): List<StoredEntry> {
        val result = mutableListOf<StoredEntry>()
        val seenNames = HashSet<String>()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val projection = arrayOf(
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_MODIFIED
            )
            val relLike = "${Environment.DIRECTORY_DOWNLOADS}/$SUB_DIR%"
            val selection = "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ? AND ${MediaStore.MediaColumns.IS_PENDING} = 0"
            try {
                resolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    projection,
                    selection,
                    arrayOf(relLike),
                    "${MediaStore.MediaColumns.DATE_MODIFIED} DESC"
                )?.use { cursor ->
                    val idCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
                    val nameCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
                    val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
                    val mtimeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_MODIFIED)
                    while (cursor.moveToNext()) {
                        val id = cursor.getLong(idCol)
                        val name = cursor.getString(nameCol) ?: continue
                        if (name == ".gitkeep" || !seenNames.add(name)) continue
                        val uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                        result.add(
                            StoredEntry(
                                name = name,
                                size = cursor.getLong(sizeCol),
                                pathOrUri = uri.toString(),
                                mtimeSec = cursor.getLong(mtimeCol)
                            )
                        )
                    }
                }
            } catch (_: Exception) {}
        } else {
            val publicDir = getLegacyPublicDir()
            appendDirFiles(publicDir, result, seenNames)
        }

        // 兼容历史/回退存放在私有目录中的文件
        appendDirFiles(getFallbackPrivateDir(context), result, seenNames)
        return result.sortedByDescending { it.mtimeSec }
    }

    private fun appendDirFiles(dir: File, out: MutableList<StoredEntry>, seen: MutableSet<String>) {
        val files = dir.listFiles()?.filter { it.isFile && it.name != ".gitkeep" } ?: return
        for (f in files) {
            if (!seen.add(f.name)) continue
            out.add(
                StoredEntry(
                    name = f.name,
                    size = f.length(),
                    pathOrUri = f.absolutePath,
                    mtimeSec = f.lastModified() / 1000
                )
            )
        }
    }

    /**
     * 按路径或 content:// URI 删除文件（仅允许删除本应用可控范围）。
     */
    fun deleteByPathOrUri(context: Context, pathOrUri: String): Boolean {
        if (pathOrUri.isBlank()) return false
        if (pathOrUri.startsWith("content://")) {
            return try {
                context.contentResolver.delete(Uri.parse(pathOrUri), null, null) > 0
            } catch (_: Exception) {
                false
            }
        }
        return try {
            val target = File(pathOrUri).canonicalFile
            val allowedRoots = listOf(
                getLegacyPublicDir().canonicalFile,
                getFallbackPrivateDir(context).canonicalFile
            )
            if (allowedRoots.any { root -> target.path.startsWith(root.path + File.separator) } && target.isFile) {
                target.delete()
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun isSafeFileName(filename: String): Boolean {
        return filename.isNotBlank() && "/" !in filename && "\\" !in filename && filename != "." && filename != ".."
    }

    /**
     * 按文件名查找可读取流（用于 /api/files/{filename}/download）。
     */
    fun openByName(context: Context, filename: String): OpenableFile? {
        if (!isSafeFileName(filename)) return null

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val uri = findMediaStoreUriByName(context, filename)
            if (uri != null) {
                val ext = filename.substringAfterLast('.', "")
                return OpenableFile(
                    name = filename,
                    mimeType = guessMime(ext),
                    openStream = { context.contentResolver.openInputStream(uri) }
                )
            }
        } else {
            val f = File(getLegacyPublicDir(), filename)
            if (f.isFile) {
                val ext = filename.substringAfterLast('.', "")
                return OpenableFile(filename, guessMime(ext)) { FileInputStream(f) }
            }
        }

        val fallback = File(getFallbackPrivateDir(context), filename)
        if (fallback.isFile) {
            val ext = filename.substringAfterLast('.', "")
            return OpenableFile(filename, guessMime(ext)) { FileInputStream(fallback) }
        }
        return null
    }

    /**
     * 按文件名删除文件（用于 DELETE /api/files/{filename}）。
     */
    fun deleteByName(context: Context, filename: String): Boolean {
        if (!isSafeFileName(filename)) return false
        var deleted = false

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val uri = findMediaStoreUriByName(context, filename)
            if (uri != null) {
                try {
                    if (context.contentResolver.delete(uri, null, null) > 0) deleted = true
                } catch (_: Exception) {}
            }
        } else {
            val f = File(getLegacyPublicDir(), filename)
            if (f.isFile && f.delete()) deleted = true
        }

        val fallback = File(getFallbackPrivateDir(context), filename)
        if (fallback.isFile && fallback.delete()) deleted = true
        return deleted
    }

    private fun findMediaStoreUriByName(context: Context, filename: String): Uri? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val resolver = context.contentResolver
        val relLike = "${Environment.DIRECTORY_DOWNLOADS}/$SUB_DIR%"
        val selection = "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ? AND ${MediaStore.MediaColumns.DISPLAY_NAME} = ?"
        return try {
            resolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.MediaColumns._ID),
                selection,
                arrayOf(relLike, filename),
                "${MediaStore.MediaColumns.DATE_MODIFIED} DESC"
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val id = cursor.getLong(cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID))
                    ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                } else null
            }
        } catch (_: Exception) {
            null
        }
    }
}
