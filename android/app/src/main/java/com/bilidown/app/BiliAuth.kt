package com.bilidown.app

import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.regex.Pattern

/**
 * B站 Web 端扫码登录、登录态校验与登出（兼容 2026 crossDomain ticket 换票流程）。
 */
class BiliAuth(private val biliConfig: BiliConfig) {

    class AuthError(message: String) : Exception(message)

    companion object {
        private const val QR_GENERATE_URL =
            "https://passport.bilibili.com/x/passport-login/web/qrcode/generate?source=main-fe-header"
        private const val QR_POLL_URL =
            "https://passport.bilibili.com/x/passport-login/web/qrcode/poll"
        private const val NAV_URL = "https://api.bilibili.com/x/web-interface/nav"
        private const val COOKIE_INFO_URL =
            "https://passport.bilibili.com/x/passport-login/web/cookie/info"
        private const val UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        private val LINK_RE = Pattern.compile("https?://[^\"'\\s<>]+")
    }

    private fun newSessionClient(): Pair<OkHttpClient, ConcurrentHashMap<String, String>> {
        val collected = ConcurrentHashMap<String, String>()
        val jar = object : CookieJar {
            override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
                for (c in cookies) {
                    if (c.name.isNotEmpty() && c.value.isNotEmpty()) {
                        collected[c.name] = c.value
                    }
                }
            }

            override fun loadForRequest(url: HttpUrl): List<Cookie> {
                if (!url.host.endsWith("bilibili.com") && !url.host.endsWith("biligame.com")) {
                    return emptyList()
                }
                val domain = if (url.host.endsWith("biligame.com")) "biligame.com" else "bilibili.com"
                return collected.entries.map { (k, v) ->
                    Cookie.Builder().name(k).value(v).domain(domain).path("/").build()
                }
            }
        }
        val client = OkHttpClient.Builder()
            .cookieJar(jar)
            .followRedirects(true)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .build()
        return client to collected
    }

    private fun parseQuery(urlStr: String): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        val query = try { URI(urlStr).rawQuery } catch (_: Exception) { null } ?: return out
        for (pair in query.split("&")) {
            val idx = pair.indexOf('=')
            if (idx > 0) {
                val k = URLDecoder.decode(pair.substring(0, idx), "UTF-8")
                val v = URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
                out[k] = v
            }
        }
        return out
    }

    private fun collectRawSetCookies(resp: Response, sink: MutableMap<String, String>) {
        var cur: Response? = resp
        while (cur != null) {
            for (h in cur.headers("Set-Cookie")) {
                val pair = h.substringBefore(';')
                val idx = pair.indexOf('=')
                if (idx > 0) {
                    val name = pair.substring(0, idx).trim()
                    val value = pair.substring(idx + 1).trim()
                    if (name.isNotEmpty() && value.isNotEmpty()) {
                        sink[name] = value
                    }
                }
            }
            cur = cur.priorResponse
        }
    }

    fun generateQrCode(): QrGenerateResult {
        val (client, _) = newSessionClient()
        val req = Request.Builder()
            .url(QR_GENERATE_URL)
            .header("User-Agent", UA)
            .header("Referer", "https://passport.bilibili.com/")
            .build()
        val payload = try {
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) throw AuthError("获取二维码失败：HTTP ${resp.code}")
                JSONObject(resp.body?.string() ?: "{}")
            }
        } catch (e: AuthError) {
            throw e
        } catch (e: Exception) {
            throw AuthError("获取二维码失败：${e.message}")
        }

        if (payload.optInt("code", -1) != 0) {
            throw AuthError(payload.optString("message", "获取二维码失败"))
        }
        val data = payload.optJSONObject("data") ?: throw AuthError("二维码数据为空")
        val url = data.optString("url", "")
        val key = data.optString("qrcode_key", "")
        if (url.isEmpty() || key.isEmpty()) throw AuthError("二维码数据不完整")
        return QrGenerateResult(url = url, qrcode_key = key)
    }

    fun pollQrCode(qrcodeKey: String): QrPollResult {
        if (qrcodeKey.isBlank()) throw AuthError("缺少 qrcode_key")
        val (client, cookies) = newSessionClient()
        val pollUrl = "$QR_POLL_URL?qrcode_key=${URLEncoder.encode(qrcodeKey, "UTF-8")}&source=main-fe-header"
        val req = Request.Builder()
            .url(pollUrl)
            .header("User-Agent", UA)
            .header("Referer", "https://passport.bilibili.com/")
            .build()

        val payload = try {
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) throw AuthError("查询扫码状态失败：HTTP ${resp.code}")
                collectRawSetCookies(resp, cookies)
                JSONObject(resp.body?.string() ?: "{}")
            }
        } catch (e: AuthError) {
            throw e
        } catch (e: Exception) {
            throw AuthError("查询扫码状态失败：${e.message}")
        }

        if (payload.optInt("code", -1) != 0) {
            throw AuthError(payload.optString("message", "查询扫码状态失败"))
        }
        val data = payload.optJSONObject("data") ?: return QrPollResult("error", "响应异常")
        return when (val code = data.optInt("code", -1)) {
            86101 -> QrPollResult("waiting", "等待扫码")
            86090 -> QrPollResult("scanned", "已扫码，请在手机确认")
            86038 -> QrPollResult("expired", "二维码已过期")
            0 -> handleConfirmed(client, cookies, data)
            else -> QrPollResult("error", data.optString("message", "扫码失败 ($code)"))
        }
    }

    private fun handleConfirmed(
        client: OkHttpClient,
        cookies: MutableMap<String, String>,
        data: JSONObject
    ): QrPollResult {
        val successUrl = data.optString("url", "")
        val refreshToken = data.optString("refresh_token", "")

        if (successUrl.isNotEmpty()) {
            val qs = parseQuery(successUrl)
            for (k in listOf("SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5")) {
                if (!cookies.containsKey(k) && !qs[k].isNullOrEmpty()) {
                    cookies[k] = qs[k]!!
                }
            }
            val ticket = qs["ticket"]
            if (!cookies.containsKey("SESSDATA") && !ticket.isNullOrEmpty()) {
                val gourl = URLEncoder.encode(qs["gourl"] ?: "https://www.bilibili.com", "UTF-8")
                val candidates = listOf(
                    successUrl,
                    "https://passport.biligame.com/x/passport-login/web/crossDomain?ticket=$ticket&gourl=$gourl",
                    "https://passport.bilibili.com/x/passport-login/web/crossDomain?ticket=$ticket&gourl=$gourl",
                    "https://passport.biligame.com/crossDomain?ticket=$ticket&gourl=$gourl"
                ).distinct()
                for (u in candidates) {
                    fetchAndCollect(client, u, cookies)
                    if (cookies.containsKey("SESSDATA")) break
                }
            } else if (!cookies.containsKey("SESSDATA")) {
                fetchAndCollect(client, successUrl, cookies)
            }
        }

        val sessdata = cookies["SESSDATA"]?.trim() ?: ""
        if (sessdata.isEmpty()) {
            return QrPollResult("error", "扫码已确认，但未能提取到 SESSDATA")
        }

        biliConfig.setAuthData(
            sessdata = sessdata,
            biliJct = cookies["bili_jct"] ?: "",
            dedeUserId = cookies["DedeUserID"] ?: "",
            dedeCkMd5 = cookies["DedeUserID__ckMd5"] ?: "",
            refreshToken = refreshToken
        )

        return QrPollResult("confirmed", "登录成功", user = getLoginStatus())
    }

    private fun fetchAndCollect(
        client: OkHttpClient,
        url: String,
        cookies: MutableMap<String, String>
    ) {
        try {
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", UA)
                .header("Referer", "https://passport.bilibili.com/")
                .build()
            val body = client.newCall(req).execute().use { resp ->
                collectRawSetCookies(resp, cookies)
                resp.body?.string() ?: ""
            }
            if (!cookies.containsKey("SESSDATA") && body.isNotEmpty()) {
                val m = LINK_RE.matcher(body)
                while (m.find() && !cookies.containsKey("SESSDATA")) {
                    val link = m.group().replace("\\u0026", "&").replace("&amp;", "&")
                    val low = link.lowercase()
                    if (low.contains("sso") && (low.contains("bilibili.com") || low.contains("biligame.com"))) {
                        try {
                            val subReq = Request.Builder().url(link).header("User-Agent", UA).build()
                            client.newCall(subReq).execute().use { r2 ->
                                collectRawSetCookies(r2, cookies)
                            }
                        } catch (_: Exception) {}
                    }
                }
            }
        } catch (_: Exception) {}
    }

    fun getLoginStatus(): BiliLoginStatus {
        val active = biliConfig.getActiveAccount()
        val saved = biliConfig.getCookies()
        val activeUid = active?.uid ?: ""
        if (saved["SESSDATA"].isNullOrEmpty()) {
            return BiliLoginStatus(
                logged_in = false,
                has_sessdata = false,
                accounts = biliConfig.listAccountsPublic()
            )
        }

        val cookieHeader = saved.entries.joinToString("; ") { "${it.key}=${it.value}" }
        val client = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build()

        val payload = try {
            val req = Request.Builder()
                .url(NAV_URL)
                .header("User-Agent", UA)
                .header("Referer", "https://www.bilibili.com/")
                .header("Cookie", cookieHeader)
                .build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    return BiliLoginStatus(
                        logged_in = false,
                        has_sessdata = true,
                        uid = activeUid,
                        uname = active?.uname ?: "",
                        face = active?.face ?: "",
                        mid = active?.mid ?: 0L,
                        vip_label = active?.vip_label ?: "",
                        accounts = biliConfig.listAccountsPublic()
                    )
                }
                JSONObject(resp.body?.string() ?: "{}")
            }
        } catch (_: Exception) {
            return BiliLoginStatus(
                logged_in = false,
                has_sessdata = true,
                uid = activeUid,
                uname = active?.uname ?: "",
                face = active?.face ?: "",
                mid = active?.mid ?: 0L,
                vip_label = active?.vip_label ?: "",
                accounts = biliConfig.listAccountsPublic()
            )
        }

        val data = payload.optJSONObject("data")
        val isLogin = payload.optInt("code", -1) == 0 && (data?.optBoolean("isLogin", false) == true)
        if (!isLogin || data == null) {
            return BiliLoginStatus(
                logged_in = false,
                has_sessdata = true,
                expired = true,
                uid = activeUid,
                uname = active?.uname ?: "",
                face = active?.face ?: "",
                mid = active?.mid ?: 0L,
                accounts = biliConfig.listAccountsPublic()
            )
        }

        val vipStatus = data.optInt("vipStatus", 0)
        val vipType = data.optInt("vipType", 0)
        val vipLabel = if (vipStatus == 1) {
            if (vipType >= 2) "年度大会员" else "大会员"
        } else ""

        var face = data.optString("face", "")
        if (face.startsWith("http://")) face = "https://" + face.substring(7)
        val uname = data.optString("uname", "")
        val mid = data.optLong("mid", 0L)

        biliConfig.updateActiveProfile(
            mid = mid,
            uname = uname,
            face = face,
            vipStatus = vipStatus,
            vipType = vipType,
            vipLabel = vipLabel
        )

        var needRefresh = false
        val csrf = saved["bili_jct"] ?: ""
        if (csrf.isNotEmpty()) {
            try {
                val cReq = Request.Builder()
                    .url("$COOKIE_INFO_URL?csrf=${URLEncoder.encode(csrf, "UTF-8")}")
                    .header("User-Agent", UA)
                    .header("Cookie", cookieHeader)
                    .build()
                client.newCall(cReq).execute().use { resp ->
                    if (resp.isSuccessful) {
                        val cData = JSONObject(resp.body?.string() ?: "{}").optJSONObject("data")
                        needRefresh = cData?.optBoolean("refresh", false) == true
                    }
                }
            } catch (_: Exception) {}
        }

        return BiliLoginStatus(
            logged_in = true,
            has_sessdata = true,
            expired = false,
            need_refresh = needRefresh,
            uid = if (mid > 0L) mid.toString() else activeUid,
            uname = uname,
            face = face,
            mid = mid,
            vip_status = vipStatus,
            vip_type = vipType,
            vip_label = vipLabel,
            accounts = biliConfig.listAccountsPublic()
        )
    }

    fun switchAccount(uid: String): BiliLoginStatus? {
        if (!biliConfig.switchAccount(uid)) return null
        return getLoginStatus()
    }

    fun removeAccount(uid: String): BiliLoginStatus? {
        if (!biliConfig.removeAccount(uid)) return null
        return getLoginStatus()
    }

    fun logout(): BiliLoginStatus {
        biliConfig.clearAuth()
        return getLoginStatus()
    }
}
