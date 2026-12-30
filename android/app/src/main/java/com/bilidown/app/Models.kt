package com.bilidown.app

import kotlinx.serialization.Serializable

/**
 * 视频格式（清晰度）信息。
 */
@Serializable
data class VideoFormat(
    val id: String,
    val resolution: String,
    val height: Int = 0,
    val ext: String = "mp4",
    val filesize: Long = 0,
    val vcodec: String = "unknown",
    val acodec: String = "none",
    val fps: Double = 0.0
)

/**
 * B站分P信息。
 */
@Serializable
data class VideoPage(
    val page: Int,
    val cid: Long,
    val part: String,
    val duration: Int = 0
)

/**
 * 解析结果（与桌面端 FastAPI 结构一致）。
 */
@Serializable
data class ParseResult(
    val title: String,
    val part_title: String = "",
    val thumbnail: String = "",
    val duration: Int = 0,
    val uploader: String = "",
    val url: String,
    val platform: String = "bilibili",
    val formats: List<VideoFormat> = emptyList(),
    val subtitles: List<String> = emptyList(),
    val pages: List<VideoPage> = emptyList(),
    val current_page: Int = 1
)

/**
 * 下载任务状态。
 */
@Serializable
data class TaskStatus(
    val id: String,
    val url: String,
    val title: String = "",
    val platform: String = "",
    val page: Int? = null,
    val format_id: String? = null,
    val download_subtitles: Boolean = false,
    val audio_only: Boolean = false,
    val status: String = "pending",
    val progress: ProgressInfo = ProgressInfo(),
    val error: String? = null,
    val file_path: String? = null,
    val created_at: String = ""
)

@Serializable
data class ProgressInfo(
    val status: String = "pending",
    val percent: Int = 0,
    val speed: String = "",
    val eta: String = ""
)

/**
 * SSE 进度消息。
 */
@Serializable
data class ProgressMessage(
    val type: String,
    val status: String = "",
    val percent: Int = 0,
    val speed: String = "",
    val eta: String = "",
    val file_path: String = "",
    val error: String = ""
)

/**
 * 历史记录条目。
 */
@Serializable
data class HistoryRecord(
    val id: String,
    val url: String,
    val title: String,
    val file_path: String,
    val platform: String = "",
    val time: String
)

/**
 * 文件信息。
 */
@Serializable
data class FileInfo(
    val name: String,
    val size: Long,
    val path: String,
    val mtime: Long
)

@Serializable
data class QrGenerateResult(
    val url: String,
    val qrcode_key: String
)

@Serializable
data class StoredBiliAccount(
    val uid: String,
    val mid: Long = 0,
    val uname: String = "",
    val face: String = "",
    val vip_status: Int = 0,
    val vip_type: Int = 0,
    val vip_label: String = "",
    val sessdata: String = "",
    val bili_jct: String = "",
    val dedeuserid: String = "",
    val dedeuserid_ckmd5: String = "",
    val refresh_token: String = ""
)

@Serializable
data class BiliAccountSummary(
    val uid: String,
    val mid: Long = 0,
    val uname: String = "",
    val face: String = "",
    val vip_label: String = "",
    val active: Boolean = false
)

@Serializable
data class BiliLoginStatus(
    val logged_in: Boolean = false,
    val has_sessdata: Boolean = false,
    val expired: Boolean = false,
    val need_refresh: Boolean = false,
    val uid: String = "",
    val uname: String = "",
    val face: String = "",
    val mid: Long = 0,
    val vip_status: Int = 0,
    val vip_type: Int = 0,
    val vip_label: String = "",
    val accounts: List<BiliAccountSummary> = emptyList()
)

@Serializable
data class QrPollResult(
    val status: String,
    val message: String,
    val user: BiliLoginStatus? = null
)

@Serializable
data class AppSettings(
    val proxy: String = "",
    val effective_proxy: String = "",
    val disclaimer_dismissed: Boolean = false,
    val platforms: List<String> = listOf("bilibili"),
    val can_open_folder: Boolean = false,
    val ffmpeg: Boolean = true
)

@Serializable
data class SettingsSaveResponse(
    val ok: Boolean = true,
    val disclaimer_dismissed: Boolean = false
)

@Serializable
data class HealthResponse(
    val ok: Boolean = true,
    val ffmpeg: Boolean = true,
    val platforms: List<String> = listOf("bilibili"),
    val can_open_folder: Boolean = false
)

@Serializable
data class HistoryResponse(
    val total: Int,
    val items: List<HistoryRecord>
)

@Serializable
data class BatchCreateResponse(
    val batch_id: String,
    val count: Int
)

@Serializable
data class BatchStatusResponse(
    val batch_id: String,
    val total: Int,
    val completed: Int,
    val failed: Int,
    val cancelled: Int = 0,
    val tasks: List<TaskStatus>
)

@Serializable
data class CrashLogResponse(
    val available: Boolean = false,
    val log: String = ""
)
