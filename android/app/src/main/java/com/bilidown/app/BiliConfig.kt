package com.bilidown.app

import android.content.Context
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import java.security.MessageDigest

/**
 * 多账号 B站凭据与偏好设置管理（SharedPreferences 持久化，兼容旧版单账号自动迁移）。
 */
class BiliConfig(context: Context) {

    companion object {
        private const val PREFS_NAME = "bili_config"
        private const val KEY_SESSDATA = "sessdata"
        private const val KEY_BILI_JCT = "bili_jct"
        private const val KEY_DEDE_USER_ID = "dedeuserid"
        private const val KEY_DEDE_CKMD5 = "dedeuserid_ckmd5"
        private const val KEY_REFRESH_TOKEN = "refresh_token"
        private const val KEY_ACCOUNTS_JSON = "accounts_json"
        private const val KEY_ACTIVE_UID = "active_uid"
        private const val KEY_DISCLAIMER_DISMISSED = "disclaimer_dismissed"
    }

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val lock = Any()

    private fun fallbackUid(sessdata: String): String {
        val digest = MessageDigest.getInstance("SHA-1").digest(sessdata.toByteArray())
        val hex = digest.take(5).joinToString("") { "%02x".format(it) }
        return "acc_$hex"
    }

    private fun readAccountsLocked(): Pair<MutableList<StoredBiliAccount>, String> {
        val raw = prefs.getString(KEY_ACCOUNTS_JSON, "") ?: ""
        val accounts = if (raw.isNotEmpty()) {
            try {
                json.decodeFromString(ListSerializer(StoredBiliAccount.serializer()), raw).toMutableList()
            } catch (_: Exception) {
                mutableListOf()
            }
        } else {
            mutableListOf()
        }
        var activeUid = prefs.getString(KEY_ACTIVE_UID, "") ?: ""

        // 兼容旧版单账号字段自动迁移
        val legacySess = (prefs.getString(KEY_SESSDATA, "") ?: "").trim()
        if (accounts.isEmpty() && legacySess.isNotEmpty()) {
            val dede = (prefs.getString(KEY_DEDE_USER_ID, "") ?: "").trim()
            val uid = dede.ifEmpty { fallbackUid(legacySess) }
            accounts.add(
                StoredBiliAccount(
                    uid = uid,
                    mid = dede.toLongOrNull() ?: 0L,
                    sessdata = legacySess,
                    bili_jct = (prefs.getString(KEY_BILI_JCT, "") ?: "").trim(),
                    dedeuserid = dede,
                    dedeuserid_ckmd5 = (prefs.getString(KEY_DEDE_CKMD5, "") ?: "").trim(),
                    refresh_token = (prefs.getString(KEY_REFRESH_TOKEN, "") ?: "").trim()
                )
            )
            activeUid = uid
            writeAccountsLocked(accounts, activeUid)
        }

        if (accounts.isNotEmpty() && accounts.none { it.uid == activeUid }) {
            activeUid = accounts.first().uid
        } else if (accounts.isEmpty()) {
            activeUid = ""
        }
        return accounts to activeUid
    }

    private fun writeAccountsLocked(accounts: List<StoredBiliAccount>, activeUid: String) {
        val serialized = json.encodeToString(ListSerializer(StoredBiliAccount.serializer()), accounts)
        val active = accounts.find { it.uid == activeUid }
        prefs.edit().apply {
            putString(KEY_ACCOUNTS_JSON, serialized)
            putString(KEY_ACTIVE_UID, activeUid)
            if (active != null) {
                putString(KEY_SESSDATA, active.sessdata)
                putString(KEY_BILI_JCT, active.bili_jct)
                putString(KEY_DEDE_USER_ID, active.dedeuserid)
                putString(KEY_DEDE_CKMD5, active.dedeuserid_ckmd5)
                putString(KEY_REFRESH_TOKEN, active.refresh_token)
            } else {
                remove(KEY_SESSDATA)
                remove(KEY_BILI_JCT)
                remove(KEY_DEDE_USER_ID)
                remove(KEY_DEDE_CKMD5)
                remove(KEY_REFRESH_TOKEN)
            }
            apply()
        }
    }

    fun isDisclaimerDismissed(): Boolean = prefs.getBoolean(KEY_DISCLAIMER_DISMISSED, false)

    fun setDisclaimerDismissed(value: Boolean) {
        prefs.edit().putBoolean(KEY_DISCLAIMER_DISMISSED, value).apply()
    }

    fun getActiveAccount(): StoredBiliAccount? = synchronized(lock) {
        val (accounts, activeUid) = readAccountsLocked()
        accounts.find { it.uid == activeUid }
    }

    fun listAccountsPublic(): List<BiliAccountSummary> = synchronized(lock) {
        val (accounts, activeUid) = readAccountsLocked()
        accounts.map { a ->
            BiliAccountSummary(
                uid = a.uid,
                mid = a.mid,
                uname = a.uname,
                face = a.face,
                vip_label = a.vip_label,
                active = a.uid == activeUid
            )
        }
    }

    fun upsertAccount(
        sessdata: String,
        biliJct: String = "",
        dedeUserId: String = "",
        dedeCkMd5: String = "",
        refreshToken: String = "",
        mid: Long = 0L,
        uname: String = "",
        face: String = "",
        vipStatus: Int = 0,
        vipType: Int = 0,
        vipLabel: String = "",
        activate: Boolean = true
    ): StoredBiliAccount = synchronized(lock) {
        val cleanSess = sessdata.trim()
        val cleanDede = dedeUserId.trim()
        val uid = when {
            mid > 0L -> mid.toString()
            cleanDede.isNotEmpty() -> cleanDede
            else -> fallbackUid(cleanSess)
        }
        val (accounts, curActive) = readAccountsLocked()
        val idx = accounts.indexOfFirst {
            it.uid == uid || (mid > 0L && it.mid == mid) || (cleanSess.isNotEmpty() && it.sessdata == cleanSess)
        }
        val existing = if (idx >= 0) accounts[idx] else null
        val updated = StoredBiliAccount(
            uid = uid,
            mid = if (mid > 0L) mid else (existing?.mid ?: 0L),
            uname = uname.ifEmpty { existing?.uname ?: "" },
            face = face.ifEmpty { existing?.face ?: "" },
            vip_status = if (uname.isNotEmpty()) vipStatus else (existing?.vip_status ?: 0),
            vip_type = if (uname.isNotEmpty()) vipType else (existing?.vip_type ?: 0),
            vip_label = if (uname.isNotEmpty()) vipLabel else (existing?.vip_label ?: ""),
            sessdata = cleanSess,
            bili_jct = biliJct.trim().ifEmpty { existing?.bili_jct ?: "" },
            dedeuserid = cleanDede.ifEmpty { existing?.dedeuserid ?: "" },
            dedeuserid_ckmd5 = dedeCkMd5.trim().ifEmpty { existing?.dedeuserid_ckmd5 ?: "" },
            refresh_token = refreshToken.trim().ifEmpty { existing?.refresh_token ?: "" }
        )
        if (idx >= 0) accounts[idx] = updated else accounts.add(updated)
        val nextActive = if (activate || curActive.isEmpty()) uid else curActive
        writeAccountsLocked(accounts, nextActive)
        updated
    }

    fun updateActiveProfile(
        mid: Long,
        uname: String,
        face: String,
        vipStatus: Int,
        vipType: Int,
        vipLabel: String
    ) = synchronized(lock) {
        val (accounts, activeUid) = readAccountsLocked()
        val idx = accounts.indexOfFirst { it.uid == activeUid }
        if (idx < 0) return
        val cur = accounts[idx]
        val newUid = if (mid > 0L) mid.toString() else cur.uid
        val updated = cur.copy(
            uid = newUid,
            mid = mid,
            uname = uname,
            face = face,
            vip_status = vipStatus,
            vip_type = vipType,
            vip_label = vipLabel
        )
        accounts[idx] = updated
        val deduped = if (newUid != activeUid) {
            accounts.filterIndexed { i, a -> i == idx || a.uid != newUid }
        } else accounts
        writeAccountsLocked(deduped, newUid)
    }

    fun switchAccount(uid: String): Boolean = synchronized(lock) {
        val target = uid.trim()
        val (accounts, _) = readAccountsLocked()
        if (accounts.none { it.uid == target }) return false
        writeAccountsLocked(accounts, target)
        true
    }

    fun removeAccount(uid: String? = null): Boolean = synchronized(lock) {
        val (accounts, activeUid) = readAccountsLocked()
        val target = uid?.trim()?.takeIf { it.isNotEmpty() } ?: activeUid
        val kept = accounts.filterNot { it.uid == target }
        if (kept.size == accounts.size) return false
        val nextActive = if (kept.any { it.uid == activeUid }) activeUid else (kept.firstOrNull()?.uid ?: "")
        writeAccountsLocked(kept, nextActive)
        true
    }

    fun getSessdata(): String = getActiveAccount()?.sessdata ?: ""

    fun getCookies(): Map<String, String> {
        val acc = getActiveAccount() ?: return emptyMap()
        val map = LinkedHashMap<String, String>()
        val entries = listOf(
            "SESSDATA" to acc.sessdata,
            "bili_jct" to acc.bili_jct,
            "DedeUserID" to acc.dedeuserid,
            "DedeUserID__ckMd5" to acc.dedeuserid_ckmd5
        )
        for ((k, v) in entries) {
            val s = v.trim()
            if (s.isNotEmpty()) map[k] = s
        }
        return map
    }

    fun setSessdata(value: String?) {
        val cleaned = value?.trim() ?: ""
        if (cleaned.isEmpty()) removeAccount(null)
        else upsertAccount(sessdata = cleaned, activate = true)
    }

    fun setAuthData(
        sessdata: String,
        biliJct: String = "",
        dedeUserId: String = "",
        dedeCkMd5: String = "",
        refreshToken: String = ""
    ) {
        upsertAccount(
            sessdata = sessdata,
            biliJct = biliJct,
            dedeUserId = dedeUserId,
            dedeCkMd5 = dedeCkMd5,
            refreshToken = refreshToken,
            activate = true
        )
    }

    fun clearAuth() {
        removeAccount(null)
    }
}
