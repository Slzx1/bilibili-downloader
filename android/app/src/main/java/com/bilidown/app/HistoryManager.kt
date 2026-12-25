package com.bilidown.app

import android.content.Context
import android.os.Environment
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

class HistoryManager(private val context: Context) {

    companion object {
        private const val PREFS_NAME = "bili_history"
        private const val KEY_RECORDS = "records"

        fun getDownloadDir(context: Context): File {
            val publicDir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "VideoFetcher"
            )
            if (publicDir.exists() || publicDir.mkdirs()) {
                val testFile = File(publicDir, ".write_test")
                try {
                    if (testFile.createNewFile()) {
                        testFile.delete()
                        return publicDir
                    }
                } catch (_: Exception) {}
            }
            val fallbackDir = File(
                context.getExternalFilesDir(Environment.DIRECTORY_MOVIES),
                "BiliDownloads"
            )
            if (!fallbackDir.exists()) fallbackDir.mkdirs()
            return fallbackDir
        }
    }

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val lock = Any()

    private fun nowIso(): String {
        return SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(Date())
    }

    fun addRecord(url: String, title: String, filePath: String, platform: String): HistoryRecord {
        val record = HistoryRecord(
            id = UUID.randomUUID().toString().replace("-", ""),
            url = url,
            title = title,
            file_path = filePath,
            platform = platform,
            time = nowIso()
        )
        synchronized(lock) {
            val records = readAll().toMutableList()
            records.add(record)
            writeAll(records)
        }
        return record
    }

    fun getHistory(limit: Int = 50, offset: Int = 0): HistoryResponse {
        synchronized(lock) {
            val records = readAll().sortedByDescending { it.time }
            val total = records.size
            val safeOffset = offset.coerceAtLeast(0)
            val safeLimit = limit.coerceAtLeast(0)
            val items = records.drop(safeOffset).take(safeLimit)
            return HistoryResponse(total = total, items = items)
        }
    }

    fun deleteRecord(recordId: String): Boolean {
        val filePath: String
        synchronized(lock) {
            val records = readAll().toMutableList()
            val target = records.find { it.id == recordId } ?: return false
            records.remove(target)
            writeAll(records)
            filePath = target.file_path
        }
        deleteFile(filePath)
        return true
    }

    fun deleteRecords(recordIds: List<String>): Int {
        if (recordIds.isEmpty()) return 0
        val idSet = recordIds.toSet()
        val filesToDelete: List<String>
        val count: Int
        synchronized(lock) {
            val records = readAll()
            val toDelete = records.filter { it.id in idSet }
            val kept = records.filterNot { it.id in idSet }
            if (toDelete.isNotEmpty()) writeAll(kept)
            filesToDelete = toDelete.map { it.file_path }
            count = toDelete.size
        }
        filesToDelete.forEach { deleteFile(it) }
        return count
    }

    fun getFiles(): List<FileInfo> {
        val dir = getDownloadDir(context)
        val files = dir.listFiles()?.filter { it.isFile && it.name != ".gitkeep" } ?: emptyList()
        return files.map { f ->
            FileInfo(
                name = f.name,
                size = f.length(),
                path = f.absolutePath,
                mtime = f.lastModified() / 1000
            )
        }.sortedByDescending { it.mtime }
    }

    fun getFileByName(filename: String): File? {
        if (filename.isBlank() || "/" in filename || "\\" in filename || filename == "." || filename == "..") {
            return null
        }
        val dir = getDownloadDir(context).canonicalFile
        val target = File(dir, filename).canonicalFile
        if (!target.path.startsWith(dir.path + File.separator) || !target.isFile) {
            return null
        }
        return target
    }

    fun deleteFileByName(filename: String): Boolean {
        val target = getFileByName(filename) ?: return false
        return try {
            target.delete()
        } catch (_: Exception) {
            false
        }
    }

    private fun readAll(): List<HistoryRecord> {
        val jsonStr = prefs.getString(KEY_RECORDS, "") ?: ""
        if (jsonStr.isEmpty()) return emptyList()
        return try {
            json.decodeFromString(ListSerializer(HistoryRecord.serializer()), jsonStr)
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun writeAll(records: List<HistoryRecord>) {
        val jsonStr = json.encodeToString(ListSerializer(HistoryRecord.serializer()), records)
        prefs.edit().putString(KEY_RECORDS, jsonStr).apply()
    }

    private fun deleteFile(filePath: String) {
        try {
            val dir = getDownloadDir(context).canonicalFile
            val target = File(filePath).canonicalFile
            if (target.path.startsWith(dir.path + File.separator) && target.isFile) {
                target.delete()
            }
        } catch (_: Exception) {}
    }
}
