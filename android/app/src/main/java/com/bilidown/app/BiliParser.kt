package com.bilidown.app

import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.regex.Pattern

/**
 * B站视频解析器：支持分享文案提取、b23.tv 短链解析、裸 BV、多P视频与登录态注入。
 */
class BiliParser(private val biliConfig: BiliConfig) {

    class BiliError(message: String) : Exception(message)

    data class ParseInfo(
        val title: String,
        val partTitle: String,
        val thumbnail: String,
        val duration: Int,
        val uploader: String,
        val url: String,
        val platform: String,
        val formats: List<VideoFormat>,
        val pages: List<VideoPage>,
        val currentPage: Int,
        val bvid: String,
        val cid: Long,
        val aid: Long,
        val dash: JSONObject,
        val streamUrls: Map<String, String>
    )

    companion object {
        private val SAFE_TITLE_RE = Pattern.compile("[^\\u4e00-\\u9fffA-Za-z0-9\\s\\-_]")
        private val MULTI_UNDERSCORE_RE = Pattern.compile("_{2,}")
        private val URL_RE = Pattern.compile("https?://[^\\s<>\"'\\]）】》]+", Pattern.CASE_INSENSITIVE)
        private val BARE_DOMAIN_RE = Pattern.compile(
            "\\b((?:www\\.|m\\.)?(?:bilibili\\.com|b23\\.tv)/[^\\s<>\"'\\]）】》]+)",
            Pattern.CASE_INSENSITIVE
        )
        private val BVID_RE = Pattern.compile("BV[0-9A-Za-z]{10}")
        private val AVID_RE = Pattern.compile("(?:^|[/?&])av(\\d+)", Pattern.CASE_INSENSITIVE)

        internal val HEADERS = mapOf(
            "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept" to "*/*",
            "Accept-Language" to "zh-CN,zh;q=0.9",
            "Referer" to "https://www.bilibili.com",
            "Origin" to "https://www.bilibili.com"
        )
    }

    fun extractUrl(raw: String): String {
        val text = raw.trim()
        if (text.isEmpty()) return ""
        val mUrl = URL_RE.matcher(text)
        if (mUrl.find()) return mUrl.group().trimEnd('.', ',', ';', ':', '!', '?', '，', '。', '；', '：', '！', '？')
        val mBare = BARE_DOMAIN_RE.matcher(text)
        if (mBare.find()) {
            val bare = mBare.group(1) ?: ""
            return "https://" + bare.trimEnd('.', ',', ';', ':', '!', '?', '，', '。', '；', '：', '！', '？')
        }
        val mBv = BVID_RE.matcher(text)
        if (mBv.find()) return "https://www.bilibili.com/video/${mBv.group()}"
        return text
    }

    private fun matchDomain(url: String, vararg domains: String): Boolean {
        val host = try { URI(url).host?.lowercase() } catch (_: Exception) { null } ?: return false
        return domains.any { d -> host == d || host.endsWith(".$d") }
    }

    fun isBilibili(url: String): Boolean {
        val cleaned = extractUrl(url)
        return matchDomain(cleaned, "bilibili.com", "b23.tv")
    }

    private fun parseFps(raw: String?): Double {
        val s = raw?.trim() ?: ""
        if (s.isEmpty()) return 0.0
        if ("/" in s) {
            val parts = s.split("/", limit = 2)
            val num = parts[0].toDoubleOrNull() ?: return 0.0
            val den = parts[1].toDoubleOrNull() ?: return 0.0
            return if (den != 0.0) Math.round((num / den) * 100.0) / 100.0 else 0.0
        }
        return s.toDoubleOrNull() ?: 0.0
    }

    private fun extractPageNum(url: String): Int? {
        val query = try { URI(url).query } catch (_: Exception) { null } ?: return null
        for (pair in query.split("&")) {
            val parts = pair.split("=", limit = 2)
            if (parts.size == 2 && parts[0] == "p") {
                val p = parts[1].toIntOrNull()
                if (p != null && p >= 1) return p
            }
        }
        return null
    }

    private fun resolveShortUrl(client: OkHttpClient, url: String): String {
        if (!matchDomain(url, "b23.tv")) return url
        return try {
            val req = Request.Builder()
                .url(url)
                .apply { HEADERS.forEach { (k, v) -> header(k, v) } }
                .build()
            client.newCall(req).execute().use { resp -> resp.request.url.toString() }
        } catch (e: Exception) {
            throw BiliError("解析 b23.tv 短链失败：${e.message}")
        }
    }

    private fun extractVideoId(url: String): Pair<String?, Long?> {
        val mBv = BVID_RE.matcher(url)
        if (mBv.find()) return mBv.group() to null
        val mAv = AVID_RE.matcher(url)
        if (mAv.find()) return null to mAv.group(1)?.toLongOrNull()
        throw BiliError("无法从链接提取视频 ID，请确认是 B站视频链接")
    }

    fun parse(url: String, page: Int? = null): ParseInfo {
        val cleaned = extractUrl(url)
        val client = newClient()
        val resolvedUrl = resolveShortUrl(client, cleaned)
        val (initBvid, initAid) = extractVideoId(resolvedUrl)
        val targetPage = if (page != null && page >= 1) page else extractPageNum(resolvedUrl)

        val viewData = fetchViewApi(client, initBvid, initAid)
        val data = viewData.optJSONObject("data") ?: throw BiliError("视频数据为空或触发风控")
        val bvid = data.optString("bvid", "").ifEmpty { initBvid ?: "" }
        val aid = data.optLong("aid", initAid ?: 0L)
        val title = data.optString("title", "")

        val rawPages = data.optJSONArray("pages")
        val pages = mutableListOf<VideoPage>()
        if (rawPages != null) {
            for (i in 0 until rawPages.length()) {
                val p = rawPages.getJSONObject(i)
                val pCid = p.optLong("cid", 0L)
                if (pCid != 0L) {
                    pages.add(
                        VideoPage(
                            page = p.optInt("page", i + 1),
                            cid = pCid,
                            part = p.optString("part", "P${i + 1}"),
                            duration = p.optInt("duration", 0)
                        )
                    )
                }
            }
        }

        var currentPage = 1
        var partTitle = ""
        var duration = data.optInt("duration", 0)
        var cid = data.optLong("cid", 0L)

        if (pages.isNotEmpty()) {
            val chosen = targetPage?.let { tp -> pages.find { it.page == tp } } ?: pages.first()
            currentPage = chosen.page
            cid = chosen.cid
            partTitle = if (pages.size > 1) chosen.part else ""
            if (pages.size > 1 && chosen.duration > 0) duration = chosen.duration
        }

        if (cid == 0L || bvid.isEmpty()) throw BiliError("未能获取视频 cid/bvid")

        val dash = fetchPlayurlApi(client, bvid, cid)
        val videoStreams = dash.optJSONArray("video") ?: throw BiliError("无视频流")

        val seenQn = LinkedHashMap<Int, JSONObject>()
        for (i in 0 until videoStreams.length()) {
            val v = videoStreams.getJSONObject(i)
            val qn = v.optInt("id")
            if (qn == 0) continue
            val existing = seenQn[qn]
            val codec = v.optString("codecs", "").lowercase()
            if (existing == null || ("avc1" in codec && "avc1" !in existing.optString("codecs", "").lowercase())) {
                seenQn[qn] = v
            }
        }

        val formats = seenQn.keys.sortedDescending().map { qn ->
            val v = seenQn[qn]!!
            val height = v.optInt("height", 0)
            val rawFps = v.optString("frame_rate", "").ifEmpty { v.optString("frameRate", "") }
            VideoFormat(
                id = qn.toString(),
                resolution = if (height > 0) "${height}p" else "unknown",
                height = height,
                ext = "mp4",
                filesize = 0,
                vcodec = v.optString("codecs", "unknown"),
                acodec = "none",
                fps = parseFps(rawFps)
            )
        }

        val streamUrls = seenQn.entries.associate { (qn, v) ->
            qn.toString() to (v.optString("baseUrl").ifEmpty { v.optString("base_url") })
        }

        var pic = data.optString("pic", "")
        if (pic.startsWith("http://")) pic = "https://" + pic.substring(7)

        val canonicalUrl = buildString {
            append("https://www.bilibili.com/video/").append(bvid)
            if (pages.size > 1 && currentPage > 1) append("?p=").append(currentPage)
        }

        return ParseInfo(
            title = title,
            partTitle = partTitle,
            thumbnail = pic,
            duration = duration,
            uploader = data.optJSONObject("owner")?.optString("name", "") ?: "",
            url = canonicalUrl,
            platform = "bilibili",
            formats = formats,
            pages = pages,
            currentPage = currentPage,
            bvid = bvid,
            cid = cid,
            aid = aid,
            dash = dash,
            streamUrls = streamUrls
        )
    }

    data class ExpandedPageItem(
        val url: String,
        val page: Int? = null,
        val title: String = ""
    )

    /**
     * 轻量展开 B站多P链接（仅请求 view 接口，不请求 playurl）。
     * - 链接显式携带 ?p=N 时不展开，仅返回指定 P。
     * - 无 ?p= 且含多P时展开为全部分P。
     * - 解析失败或单P时回退为单条任务。
     */
    fun expandPages(url: String): List<ExpandedPageItem> {
        val cleaned = extractUrl(url)
        if (!isBilibili(cleaned)) return listOf(ExpandedPageItem(url = cleaned))
        return try {
            val client = newClient()
            val resolved = resolveShortUrl(client, cleaned)
            val explicitPage = extractPageNum(resolved)
            if (explicitPage != null) {
                return listOf(ExpandedPageItem(url = resolved, page = explicitPage))
            }
            val (initBvid, initAid) = extractVideoId(resolved)
            val viewData = fetchViewApi(client, initBvid, initAid)
            val data = viewData.optJSONObject("data") ?: return listOf(ExpandedPageItem(url = resolved))
            val bvid = data.optString("bvid", "").ifEmpty { initBvid ?: "" }
            val title = data.optString("title", "")
            val rawPages = data.optJSONArray("pages")
            if (rawPages == null || rawPages.length() <= 1 || bvid.isEmpty()) {
                return listOf(ExpandedPageItem(url = resolved, title = title))
            }
            val canonical = "https://www.bilibili.com/video/$bvid"
            val result = mutableListOf<ExpandedPageItem>()
            for (i in 0 until rawPages.length()) {
                val p = rawPages.getJSONObject(i)
                if (p.optLong("cid", 0L) == 0L) continue
                val pnum = p.optInt("page", i + 1)
                val part = p.optString("part", "P$pnum").trim()
                val disp = if (title.isNotEmpty()) "$title · P$pnum $part".trim() else "P$pnum $part".trim()
                result.add(ExpandedPageItem(url = canonical, page = pnum, title = disp))
            }
            if (result.isEmpty()) listOf(ExpandedPageItem(url = resolved, title = title)) else result
        } catch (_: Exception) {
            listOf(ExpandedPageItem(url = cleaned))
        }
    }

    fun toParseResult(info: ParseInfo): ParseResult {
        return ParseResult(
            title = info.title,
            part_title = info.partTitle,
            thumbnail = info.thumbnail,
            duration = info.duration,
            uploader = info.uploader,
            url = info.url,
            platform = info.platform,
            formats = info.formats,
            subtitles = emptyList(),
            pages = info.pages,
            current_page = info.currentPage
        )
    }

    fun safeFilename(title: String?, fallback: String): String {
        val replaced = SAFE_TITLE_RE.matcher(title ?: fallback).replaceAll("_")
        val collapsed = MULTI_UNDERSCORE_RE.matcher(replaced).replaceAll("_")
        val truncated = if (collapsed.length > 100) collapsed.substring(0, 100) else collapsed
        return truncated.trim(' ', '_', '-').ifEmpty { fallback }
    }

    fun getBestAudioUrl(dash: JSONObject): String {
        val audioStreams = dash.optJSONArray("audio") ?: throw BiliError("无音频流")
        var best: JSONObject? = null
        var bestBandwidth = -1L
        for (i in 0 until audioStreams.length()) {
            val a = audioStreams.getJSONObject(i)
            val bw = a.optLong("bandwidth", 0)
            if (bw > bestBandwidth) {
                bestBandwidth = bw
                best = a
            }
        }
        best ?: throw BiliError("无音频流")
        return best.optString("baseUrl").ifEmpty { best.optString("base_url") }
    }

    private fun newClient(): OkHttpClient {
        val savedCookies = biliConfig.getCookies()
        val cookieStore = ConcurrentHashMap<String, List<Cookie>>()

        val cookieJar = object : CookieJar {
            override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
                cookieStore[url.host] = cookies
            }

            override fun loadForRequest(url: HttpUrl): List<Cookie> {
                val cookies = cookieStore[url.host]?.toMutableList() ?: mutableListOf()
                if (savedCookies.isNotEmpty() && url.host.endsWith("bilibili.com")) {
                    for ((k, v) in savedCookies) {
                        cookies.add(
                            Cookie.Builder()
                                .name(k)
                                .value(v)
                                .domain("bilibili.com")
                                .path("/")
                                .build()
                        )
                    }
                }
                return cookies
            }
        }

        val client = OkHttpClient.Builder()
            .cookieJar(cookieJar)
            .followRedirects(true)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .build()

        try {
            val req = Request.Builder()
                .url("https://www.bilibili.com/")
                .apply { HEADERS.forEach { (k, v) -> header(k, v) } }
                .build()
            client.newCall(req).execute().close()
        } catch (_: Exception) {}

        return client
    }

    private fun fetchViewApi(client: OkHttpClient, bvid: String?, aid: Long?): JSONObject {
        val query = if (!bvid.isNullOrEmpty()) "bvid=$bvid" else "aid=$aid"
        val url = "https://api.bilibili.com/x/web-interface/view?$query"
        val req = Request.Builder()
            .url(url)
            .apply { HEADERS.forEach { (k, v) -> header(k, v) } }
            .build()

        val data = try {
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) throw BiliError("请求 B站视频信息失败：HTTP ${resp.code}")
                JSONObject(resp.body?.string() ?: "{}")
            }
        } catch (e: BiliError) {
            throw e
        } catch (e: Exception) {
            throw BiliError("请求 B站视频信息失败：${e.message}")
        }

        if (data.optInt("code", -1) != 0) {
            throw BiliError("B站返回错误：${data.optString("message", "未知错误")}")
        }
        return data
    }

    private fun fetchPlayurlApi(client: OkHttpClient, bvid: String, cid: Long): JSONObject {
        val url = "https://api.bilibili.com/x/player/playurl?bvid=$bvid&cid=$cid&qn=127&fnval=4048&fourk=1"
        val req = Request.Builder()
            .url(url)
            .apply { HEADERS.forEach { (k, v) -> header(k, v) } }
            .build()

        val data = try {
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) throw BiliError("请求 B站视频流失败：HTTP ${resp.code}")
                JSONObject(resp.body?.string() ?: "{}")
            }
        } catch (e: BiliError) {
            throw e
        } catch (e: Exception) {
            throw BiliError("请求 B站视频流失败：${e.message}")
        }

        if (data.optInt("code", -1) != 0) {
            throw BiliError("B站返回错误：${data.optString("message", "未知错误")}")
        }

        return data.optJSONObject("data")?.optJSONObject("dash")
            ?: throw BiliError("该视频未返回 DASH 流，暂不支持（可尝试登录后重试）")
    }
}
