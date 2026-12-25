package com.bilidown.app

import android.content.Context
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

class HistoryManager(private val context: Context) {

    companion object {
        private const val PREFS_NAME = "bili_history"
        private const val KEY_RECORDS = "records"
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
        MediaStorageHelper.deleteByPathOrUri(context, filePath)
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
        filesToDelete.forEach { MediaStorageHelper.deleteByPathOrUri(context, it) }
        return count
    }

    fun getFiles(): List<FileInfo> {
        return MediaStorageHelper.listFiles(context).map { entry ->
            FileInfo(
                name = entry.name,
                size = entry.size,
                path = entry.pathOrUri,
                mtime = entry.mtimeSec
            )
        }
    }

    fun openFileByName(filename: String): MediaStorageHelper.OpenableFile? {
        return MediaStorageHelper.openByName(context, filename)
    }

    fun deleteFileByName(filename: String): Boolean {
        return MediaStorageHelper.deleteByName(context, filename)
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
}
