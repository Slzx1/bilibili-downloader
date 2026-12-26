package com.bilidown.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class MainActivity : ComponentActivity() {

    private lateinit var webView: WebView
    private lateinit var localServer: LocalServer

    @Volatile
    private var safeTopDp: Float = 0f
    @Volatile
    private var safeBottomDp: Float = 0f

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

    private fun isSystemNightMode(config: Configuration = resources.configuration): Boolean {
        return (config.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    }

    private fun applySystemBarAppearance(isDark: Boolean) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
        val bg = if (isDark) Color.parseColor("#0D0F12") else Color.parseColor("#F5F6F8")
        window.decorView.setBackgroundColor(bg)
        if (this::webView.isInitialized) {
            webView.setBackgroundColor(bg)
        }
    }

    private fun pushSafeAreaToWeb() {
        if (!this::webView.isInitialized) return
        val top = safeTopDp
        val bottom = safeBottomDp
        webView.post {
            webView.evaluateJavascript(
                "document.documentElement.style.setProperty('--safe-top','${top}px');" +
                    "document.documentElement.style.setProperty('--safe-bottom','${bottom}px');",
                null
            )
        }
    }

    private inner class AndroidBridge {
        @JavascriptInterface
        fun isSystemDark(): Boolean = isSystemNightMode()

        @JavascriptInterface
        fun onThemeChanged(isDark: Boolean) {
            runOnUiThread {
                applySystemBarAppearance(isDark)
            }
        }
    }

    private suspend fun ensureStoragePermissionOnDemand(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return true
        val granted = ContextCompat.checkSelfPermission(
            this, Manifest.permission.WRITE_EXTERNAL_STORAGE
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) return true

        return permissionMutex.withLock {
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

        // Edge-to-Edge：消除顶部刘海/状态栏黑色条，使界面自然延伸到屏幕顶部
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isStatusBarContrastEnforced = false
            window.isNavigationBarContrastEnforced = false
        }
        applySystemBarAppearance(isSystemNightMode())

        localServer = LocalServer(
            context = this,
            onEnsureStoragePermission = { ensureStoragePermissionOnDemand() }
        )
        val port = localServer.start()

        webView = WebView(this).apply {
            setBackgroundColor(if (isSystemNightMode()) Color.parseColor("#0D0F12") else Color.parseColor("#F5F6F8"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            settings.builtInZoomControls = false
            settings.displayZoomControls = false
            settings.setSupportZoom(false)
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false

            addJavascriptInterface(AndroidBridge(), "AndroidBridge")

            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    pushSafeAreaToWeb()
                    val dark = isSystemNightMode()
                    view?.evaluateJavascript(
                        "window.__onSystemThemeChange && window.__onSystemThemeChange($dark);",
                        null
                    )
                }
            }
            webChromeClient = WebChromeClient()

            loadUrl("http://127.0.0.1:$port/")
        }

        ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            safeTopDp = bars.top / density
            safeBottomDp = bars.bottom / density
            pushSafeAreaToWeb()
            insets
        }

        setContentView(webView)
        ViewCompat.requestApplyInsets(webView)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val dark = isSystemNightMode(newConfig)
        if (this::webView.isInitialized) {
            webView.post {
                webView.evaluateJavascript(
                    "window.__onSystemThemeChange && window.__onSystemThemeChange($dark);",
                    null
                )
            }
        }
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
