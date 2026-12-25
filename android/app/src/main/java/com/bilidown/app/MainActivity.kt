package com.bilidown.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class MainActivity : ComponentActivity() {

    private lateinit var webView: WebView
    private lateinit var localServer: LocalServer

    // 按需权限申请同步锁：仅 Android 6–9 在点击下载且未授权时弹出系统原生权限窗
    private val permissionMutex = Mutex()
    @Volatile
    private var pendingPermissionResult: CompletableDeferred<Boolean>? = null

    private val requestStoragePermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        pendingPermissionResult?.complete(granted)
        pendingPermissionResult = null
    }

    /**
     * 按需申请存储权限：
     * - Android 10+ (API 29+)：使用 MediaStore.Downloads，无需任何存储权限弹窗，直接返回 true。
     * - Android 6–9 (API 24–28)：若已授予 WRITE_EXTERNAL_STORAGE 则直接返回 true；
     *   若尚未授权，触发系统原生权限请求弹窗，等待用户选择后继续下载。
     */
    private suspend fun ensureStoragePermissionOnDemand(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return true
        val granted = ContextCompat.checkSelfPermission(
            this, Manifest.permission.WRITE_EXTERNAL_STORAGE
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) return true

        return permissionMutex.withLock {
            // 双重检查：避免并发批量下载时重复弹窗
            if (ContextCompat.checkSelfPermission(
                    this, Manifest.permission.WRITE_EXTERNAL_STORAGE
                ) == PackageManager.PERMISSION_GRANTED
            ) {
                return@withLock true
            }
            val deferred = CompletableDeferred<Boolean>()
            pendingPermissionResult = deferred
            runOnUiThread {
                requestStoragePermission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
            }
            deferred.await()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // 启动本地 HTTP 服务（立即启动，不在启动时抢占式弹权限窗）
        localServer = LocalServer(
            context = this,
            onEnsureStoragePermission = { ensureStoragePermissionOnDemand() }
        )
        val port = localServer.start()

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            settings.builtInZoomControls = false
            settings.displayZoomControls = false
            settings.setSupportZoom(false)
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false

            webViewClient = WebViewClient()
            webChromeClient = WebChromeClient()

            loadUrl("http://127.0.0.1:$port/")
        }

        setContentView(webView)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && this::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onDestroy() {
        pendingPermissionResult?.complete(false)
        pendingPermissionResult = null
        if (this::webView.isInitialized) webView.destroy()
        if (this::localServer.isInitialized) localServer.stop()
        super.onDestroy()
    }
}
