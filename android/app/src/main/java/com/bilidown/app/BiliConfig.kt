package com.bilidown.app

import android.content.Context

/**
 * B站登录凭据管理：持久化 SESSDATA / bili_jct / DedeUserID / refresh_token。
 */
class BiliConfig(context: Context) {

    companion object {
        private const val PREFS_NAME = "bili_config"
        private const val KEY_SESSDATA = "sessdata"
        private const val KEY_BILI_JCT = "bili_jct"
        private const val KEY_DEDE_USER_ID = "dedeuserid"
        private const val KEY_DEDE_CKMD5 = "dedeuserid_ckmd5"
        private const val KEY_REFRESH_TOKEN = "refresh_token"
        private const val KEY_DISCLAIMER_DISMISSED = "disclaimer_dismissed"
    }

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun isDisclaimerDismissed(): Boolean = prefs.getBoolean(KEY_DISCLAIMER_DISMISSED, false)

    fun setDisclaimerDismissed(value: Boolean) {
        prefs.edit().putBoolean(KEY_DISCLAIMER_DISMISSED, value).apply()
    }

    fun getSessdata(): String = prefs.getString(KEY_SESSDATA, "") ?: ""

    fun getCookies(): Map<String, String> {
        val map = LinkedHashMap<String, String>()
        val entries = listOf(
            "SESSDATA" to prefs.getString(KEY_SESSDATA, ""),
            "bili_jct" to prefs.getString(KEY_BILI_JCT, ""),
            "DedeUserID" to prefs.getString(KEY_DEDE_USER_ID, ""),
            "DedeUserID__ckMd5" to prefs.getString(KEY_DEDE_CKMD5, "")
        )
        for ((k, v) in entries) {
            val s = (v ?: "").trim()
            if (s.isNotEmpty()) map[k] = s
        }
        return map
    }

    fun setSessdata(value: String?) {
        val cleaned = value?.trim() ?: ""
        if (cleaned.isEmpty()) {
            clearAuth()
        } else {
            prefs.edit().putString(KEY_SESSDATA, cleaned).apply()
        }
    }

    fun setAuthData(
        sessdata: String,
        biliJct: String = "",
        dedeUserId: String = "",
        dedeCkMd5: String = "",
        refreshToken: String = ""
    ) {
        prefs.edit().apply {
            putString(KEY_SESSDATA, sessdata.trim())
            if (biliJct.isNotEmpty()) putString(KEY_BILI_JCT, biliJct.trim())
            if (dedeUserId.isNotEmpty()) putString(KEY_DEDE_USER_ID, dedeUserId.trim())
            if (dedeCkMd5.isNotEmpty()) putString(KEY_DEDE_CKMD5, dedeCkMd5.trim())
            if (refreshToken.isNotEmpty()) putString(KEY_REFRESH_TOKEN, refreshToken.trim())
            apply()
        }
    }

    fun clearAuth() {
        prefs.edit()
            .remove(KEY_SESSDATA)
            .remove(KEY_BILI_JCT)
            .remove(KEY_DEDE_USER_ID)
            .remove(KEY_DEDE_CKMD5)
            .remove(KEY_REFRESH_TOKEN)
            .apply()
    }
}
