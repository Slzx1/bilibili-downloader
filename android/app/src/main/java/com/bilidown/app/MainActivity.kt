package com.bilidown.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.KeyEvent
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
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
import kotlin.concurrent.thread

class MainActivity : ComponentActivity() {

    private lateinit var rootContainer: FrameLayout
    private var webView: WebView? = null
    private var localServer: LocalServer? = null

    @Volatile
    private var serverPort: Int = 0
    @Volatile
    private var safeTopDp: Float = 0f
    @Volatile
    private var safeBottomDp: Float = 0f
    @Volatile
    private var destroyedFlag: Boolean = false
    @Volatile
    private var loadRetryCount: Int = 0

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

    private fun isActivityUsable(): Boolean = !destroyedFlag && !isFinishing && !isDestroyed

    private fun isSystemNightMode(config: Configuration = resources.configuration): Boolean {
        return (config.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    }

    private fun applySystemBarAppearance(isDark: Boolean) {
        if (!isActivityUsable()) return
        try {
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.isAppearanceLightStatusBars = !isDark
            controller.isAppearanceLightNavigationBars = !isDark
            val bg = if (isDark) Color.parseColor("#0D0F12") else Color.parseColor("#F5F6F8")
            window.decorView.setBackgroundColor(bg)
            if (this::rootContainer.isInitialized) rootContainer.setBackgroundColor(bg)
            webView?.setBackgroundColor(bg)
        } catch (_: Exception) {}
    }

    private fun pushSafeAreaToWeb() {
        val wv = webView ?: return
        if (!isActivityUsable()) return
        val top = safeTopDp
        val bottom = safeBottomDp
        wv.post {
            if (!isActivityUsable() || webView !== wv) return@post
            try {
                wv.evaluateJavascript(
                    "document.documentElement.style.setProperty('--safe-top','${top}px');" +
                        "document.documentElement.style.setProperty('--safe-bottom','${bottom}px');",
                    null
                )
            } catch (_: Exception) {}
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
        if (!isActivityUsable()) return false

        return permissionMutex.withLock {
            if (ContextCompat.checkSelfPermission(
                    this, Manifest.permission.WRITE_EXTERNAL_STORAGE
                ) == PackageManager.PERMISSION_GRANTED
            ) {
                return@withLock true
            }
            if (!isActivityUsable()) return@withLock false
            val deferred = CompletableDeferred<Boolean>()
            pendingPermissionResult = deferred
            runOnUiThread {
                if (!isActivityUsable()) {
                    deferred.complete(false)
                    return@runOnUiThread
                }
                try {
                    requestStoragePermission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                } catch (e: Exception) {
                    CrashLogger.recordNonFatal(this, "Permission", "Launch permission dialog failed", e)
                    deferred.complete(false)
                }
            }
            deferred.await()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun mountWebView(port: Int) {
        if (!isActivityUsable()) return
        val existing = webView
        if (existing != null) {
            rootContainer.removeView(existing)
            try { existing.destroy() } catch (_: Exception) {}
            webView = null
        }

        val wv = try {
            WebView(this)
        } catch (t: Throwable) {
            CrashLogger.recordNonFatal(this, "WebView", "Failed to construct WebView", t)
            showFallbackMessage("系统 WebView 组件暂不可用，请更新或重启后再试。")
            return
        }

        wv.apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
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
                    loadRetryCount = 0
                    pushSafeAreaToWeb()
                    val dark = isSystemNightMode()
                    if (isActivityUsable() && view != null) {
                        try {
                            view.evaluateJavascript(
                                "window.__onSystemThemeChange && window.__onSystemThemeChange($dark);",
                                null
                            )
                        } catch (_: Exception) {}
                    }
                }

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?
                ) {
                    super.onReceivedError(view, request, error)
                    if (request?.isForMainFrame == true && loadRetryCount < 3 && serverPort > 0) {
                        loadRetryCount++
                        val delay = loadRetryCount * 350L
                        view?.postDelayed({
                            if (isActivityUsable() && webView === view) {
                                view.loadUrl("http://127.0.0.1:$serverPort/")
                            }
                        }, delay)
                    }
                }

                override fun onRenderProcessGone(
                    view: WebView?,
                    detail: RenderProcessGoneDetail?
                ): Boolean {
                    // 关键防闪退：系统低内存或 FFmpeg 峰值导致 WebView 渲染进程被回收时，自动重建而非强退整个 App
                    val crashed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        detail?.didCrash() == true
                    } else false
                    CrashLogger.recordNonFatal(
                        this@MainActivity,
                        "WebViewRenderer",
                        "Render process gone (didCrash=$crashed), auto-recovering"
                    )
                    runOnUiThread {
                        if (isActivityUsable() && serverPort > 0) {
                            mountWebView(serverPort)
                        }
                    }
                    return true
                }
            }
            webChromeClient = WebChromeClient()
        }

        webView = wv
        rootContainer.removeAllViews()
        rootContainer.addView(wv)
        wv.loadUrl("http://127.0.0.1:$port/")
        pushSafeAreaToWeb()
    }

    private fun showFallbackMessage(message: String) {
        if (!isActivityUsable()) return
        rootContainer.removeAllViews()
        val tv = TextView(this).apply {
            text = message
            textSize = 15f
            gravity = Gravity.CENTER
            setPadding(48, 48, 48, 48)
            setTextColor(if (isSystemNightMode()) Color.parseColor("#F1F5F9") else Color.parseColor("#0F172A"))
        }
        rootContainer.addView(
            tv,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CrashLogger.install(applicationContext)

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

        rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        setContentView(rootContainer)
        applySystemBarAppearance(isSystemNightMode())

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { _, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            safeTopDp = bars.top / density
            safeBottomDp = bars.bottom / density
            pushSafeAreaToWeb()
            insets
        }
        ViewCompat.requestApplyInsets(rootContainer)

        val server = LocalServer(
            context = applicationContext,
            onEnsureStoragePermission = { ensureStoragePermissionOnDemand() }
        )
        localServer = server

        // 在后台线程启动本地 Ktor 服务，避免主线程 Socket 绑定阻塞或竞态崩溃
        thread(start = true, isDaemon = true, name = "local-server-start") {
            try {
                val port = server.start()
                serverPort = port
                runOnUiThread {
                    if (isActivityUsable()) {
                        mountWebView(port)
                    }
                }
            } catch (t: Throwable) {
                CrashLogger.recordNonFatal(this, "LocalServerStart", "Startup failed", t)
                runOnUiThread {
                    showFallbackMessage("本地服务启动失败，请关闭后台后重试。\n${t.message ?: ""}")
                }
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (!isActivityUsable()) return
        val dark = isSystemNightMode(newConfig)
        val wv = webView ?: return
        wv.post {
            if (!isActivityUsable() || webView !== wv) return@post
            try {
                wv.evaluateJavascript(
                    "window.__onSystemThemeChange && window.__onSystemThemeChange($dark);",
                    null
                )
            } catch (_: Exception) {}
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        val wv = webView
        if (keyCode == KeyEvent.KEYCODE_BACK && wv != null && wv.canGoBack()) {
            wv.goBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onDestroy() {
        destroyedFlag = true
        pendingPermissionResult?.complete(false)
        pendingPermissionResult = null
        val wv = webView
        webView = null
        if (wv != null) {
            try {
                if (this::rootContainer.isInitialized) rootContainer.removeView(wv)
                wv.stopLoading()
                wv.destroy()
            } catch (_: Exception) {}
        }
        localServer?.stop()
        localServer = null
        super.onDestroy()
    }
}
