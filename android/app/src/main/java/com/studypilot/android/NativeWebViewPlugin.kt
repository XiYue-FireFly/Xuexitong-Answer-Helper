package com.studypilot.android

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect as AndroidRect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.KeyEvent
import android.view.PixelCopy
import android.content.Context
import android.content.res.Configuration
import android.view.inputmethod.InputMethodManager
import android.webkit.*
import android.widget.FrameLayout
import androidx.core.graphics.Insets
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebMessageCompat
import com.getcapacitor.JSObject
import com.getcapacitor.JSArray
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONTokener
import org.json.`JSONObject` as JsonObject
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

private data class AndroidTask(
    val sourceUrl: String,
    val sourceTabId: String,
    var byteCount: Long = 0L,
    val mediaCache: ConcurrentHashMap<String, StoredMedia> = ConcurrentHashMap()
)
internal data class StoredMedia(val bytes: ByteArray, val mime: String, val digest: String)
internal data class WebViewInspection(val sourceUrl: String?, val rect: WebViewRect?, val error: String?)
internal data class WebViewRect(val x: Int, val y: Int, val width: Int, val height: Int)

internal fun parseInspectionJson(raw: String?): WebViewInspection {
    if (raw == null || raw == "null") return WebViewInspection(null, null, "图片校验失败")
    return try {
        val decoded = JSONTokener(raw).nextValue()
        val json = if (decoded is String) JsonObject(decoded) else decoded as? JsonObject
            ?: throw IllegalArgumentException("inspection payload is not an object")
        val error = if (json.has("error")) json.getString("error") else null
        if (error != null) return WebViewInspection(null, null, error)
        val sourceUrl = if (json.has("sourceUrl") && !json.isNull("sourceUrl")) json.getString("sourceUrl") else null
        val rect = if (json.has("rect") && !json.isNull("rect")) {
            val value = json.getJSONObject("rect")
            WebViewRect(value.getInt("x"), value.getInt("y"), value.getInt("width"), value.getInt("height"))
        } else null
        WebViewInspection(sourceUrl, rect, null)
    } catch (_: Exception) {
        WebViewInspection(null, null, "图片校验数据解析失败")
    }
}

internal fun fetchViaPageJs(wv: WebView, url: String): StoredMedia? {
    val requestId = UUID.randomUUID().toString()
    val requestIdJson = JsonObject.quote(requestId)
    val urlJson = JsonObject.quote(url)
    val registry = "window.__studyPilotMediaFetchResults"
    val startScript = """
(function() {
  var results = $registry = $registry || {};
  results[$requestIdJson] = { ready: false };
  fetch($urlJson).then(function(response) {
    if (!response.ok) throw new Error('HTTP ' + response.status);
    var mime = (response.headers.get('content-type') || 'image/png').split(';')[0].trim();
    return response.arrayBuffer().then(function(buffer) {
      if (buffer.byteLength > 8388608) throw new Error('单张图片超过 8 MiB');
      results[$requestIdJson] = { ready: true, mime: mime, bytes: Array.from(new Uint8Array(buffer)) };
    });
  }).catch(function(error) {
    results[$requestIdJson] = { ready: true, error: String(error && error.message || error) };
  });
  return true;
})()
""".trimIndent()
    val pollScript = """(function(){var r=window.__studyPilotMediaFetchResults;return r&&r[$requestIdJson]||null;})()"""
    val cleanupScript = """(function(){var r=window.__studyPilotMediaFetchResults;if(r)delete r[$requestIdJson];})()"""
    val result = java.util.concurrent.atomic.AtomicReference<StoredMedia?>(null)
    val completed = java.util.concurrent.atomic.AtomicBoolean(false)
    val latch = java.util.concurrent.CountDownLatch(1)
    val handler = Handler(Looper.getMainLooper())
    lateinit var poll: Runnable
    poll = object : Runnable {
        override fun run() {
            if (completed.get()) return
            wv.evaluateJavascript(pollScript) { raw ->
                try {
                    val value = JSONTokener(raw ?: "null").nextValue() as? JsonObject
                    if (value?.optBoolean("ready") == true) {
                        if (!value.has("error")) {
                            val array = value.getJSONArray("bytes")
                            val bytes = ByteArray(array.length()) { index -> array.getInt(index).toByte() }
                            result.set(StoredMedia(bytes, value.optString("mime", "image/png"), sha256ForMedia(bytes)))
                        }
                        if (completed.compareAndSet(false, true)) latch.countDown()
                    } else {
                        handler.postDelayed(poll, 50)
                    }
                } catch (_: Exception) {
                    if (completed.compareAndSet(false, true)) latch.countDown()
                }
            }
        }
    }
    wv.post {
        wv.evaluateJavascript(startScript) {
            if (!completed.get()) handler.post(poll)
        }
    }
    val finished = latch.await(15, TimeUnit.SECONDS)
    completed.set(true)
    handler.post {
        handler.removeCallbacks(poll)
        wv.evaluateJavascript(cleanupScript, null)
    }
    return if (finished) result.get() else null
}

private fun sha256ForMedia(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256")
    .digest(bytes).joinToString("") { "%02x".format(it) }

internal class ChapterHost {
    private val binding = "__spChapter" + UUID.randomUUID().toString().replace("-", "")
    private val authorization = UUID.randomUUID().toString()
    private val historyKey = UUID.randomUUID().toString()
    var documentId: String? = null
    var ready = false

    fun bootstrap(bridge: String) = """
        const $binding = (() => {
          "use strict";
          $bridge
          return __spBridge.createChapterHost("$authorization", "$historyKey");
        })();
    """.trimIndent()

    fun historyChanged(message: String?) = documentId != null && message == historyKey + documentId

    fun renew(url: String, next: String) =
        "typeof $binding === 'object' && $binding?.renew('$authorization', ${JsonObject.quote(url)}, ${JsonObject.quote(next)})"

    fun dispatch(detail: JsonObject) =
        "typeof $binding === 'object' && $binding ? $binding.dispatch('$authorization', $detail) : null"
}

@CapacitorPlugin(name = "NativeWebView")
class NativeWebViewPlugin : Plugin() {
    private var studyWebView: WebView? = null
    private var container: BrowserOverlayLayout? = null
    private val tabs = linkedMapOf<String, WebView>()
    private val chapterHosts = mutableMapOf<String, ChapterHost>()
    private var activeTabId = "study"
    private var currentUrl = ""
    private var currentTitle = ""
    private var isLoading = false
    private var headerHeight = 50
    private var tabHeight = 56
    private var browserBackgroundColor: Int? = null
    private fun browserColor(): Int = browserBackgroundColor ?: if (
        context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    ) Color.rgb(14, 25, 45) else Color.rgb(241, 248, 255)
    private var keyboardVisible = false
    private val handler = Handler(Looper.getMainLooper())
    private var foreground = true
    private val captures = java.util.concurrent.Executors.newSingleThreadExecutor()
    private val tasks = ConcurrentHashMap<String, AndroidTask>()
    private val IMAGE_LIMIT = 8 * 1024 * 1024L
    private val TASK_LIMIT = 32 * 1024 * 1024L
    private val bridgeScript by lazy {
        context.assets.open("android-webview-bridge.js").bufferedReader().use { it.readText() }
    }
    private val okHttpClient: OkHttpClient by lazy {
        OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS).followRedirects(true).build()
    }

    override fun load() {
        super.load()
        activity.window.decorView.post { setupWebView() }
    }

    override fun handleOnResume() { foreground = true; notifyListeners("visibilityChanged", JSObject().put("visible", true)) }

    override fun handleOnStop() {
        foreground = false
        notifyListeners("visibilityChanged", JSObject().put("visible", false))
        if (TaskStatusService.active) tabs.values.forEach { it.onResume() }
    }

    override fun handleOnDestroy() {
        foreground = false; captures.shutdown()
        chapterHosts.clear()
        tasks.clear()
        tabs.values.forEach { view -> (view.parent as? ViewGroup)?.removeView(view); view.destroy() }
        tabs.clear(); studyWebView = null; container = null
    }

    private fun renewChapter(tabId: String, view: WebView, url: String) {
        val host = chapterHosts[tabId] ?: return
        if (tabs[tabId] !== view) return
        val next = UUID.randomUUID().toString()
        host.documentId = next
        host.ready = false
        view.evaluateJavascript(host.renew(url, next)) { result ->
            if (tabs[tabId] !== view || host.documentId != next) return@evaluateJavascript
            host.ready = result == "true" && view.url == url
            notifyNavigation(tabId)
        }
    }

    private fun createBrowser(tabId: String): WebView = WebView(context).apply {
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            loadWithOverviewMode = true
            useWideViewPort = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            mediaPlaybackRequiresUserGesture = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(true)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
        setBackgroundColor(browserColor())
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            val host = ChapterHost()
            chapterHosts[tabId] = host
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(this, "__studyPilotChapterHistory", setOf("*")) { view, message, origin, main, _ ->
                    if (main && origin.scheme in setOf("http", "https") && message.type == WebMessageCompat.TYPE_STRING && host.historyChanged(message.data)) {
                        view.url?.let { renewChapter(tabId, view, it) }
                    }
                }
            }
            WebViewCompat.addDocumentStartJavaScript(this, host.bootstrap(bridgeScript), setOf("*"))
        }
        webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                if (tabs[tabId] !== view) return
                chapterHosts[tabId]?.apply { documentId = null; ready = false }
                if (tabId == "study") { currentUrl = url; isLoading = true }
                notifyNavigation(tabId, true)
            }
            override fun onPageFinished(view: WebView, url: String) {
                if (tabs[tabId] !== view || view.url != url) return
                if (tabId == "study") { currentUrl = url; currentTitle = view.title ?: ""; isLoading = false }
                if (chapterHosts.containsKey(tabId)) renewChapter(tabId, view, url)
                else view.evaluateJavascript("(() => {\n$bridgeScript\n})();", null)
                notifyNavigation(tabId, false)
            }
            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                if (tabs[tabId] !== view) return
                if (chapterHosts[tabId]?.documentId != null) renewChapter(tabId, view, url)
                if (tabId == "study") currentUrl = url
                notifyNavigation(tabId)
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    if (tabId == "study") isLoading = false
                    android.util.Log.e("StudyPilot", "Load error: " + error.description)
                    notifyNavigation(tabId, false)
                }
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                return !url.startsWith("https://") && !url.startsWith("http://") && url != "about:blank"
            }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView, title: String) {
                if (tabId == "study") currentTitle = title
                notifyNavigation(tabId)
            }
            override fun onProgressChanged(view: WebView, progress: Int) {
                if (tabId == "study") isLoading = progress < 100
                notifyNavigation(tabId, progress < 100)
            }
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                android.util.Log.d("StudyPilot", "JS: " + message.message())
                return true
            }
            override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
            override fun onCloseWindow(window: WebView) { closeBrowser(tabId) }
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message): Boolean {
                if (!isUserGesture) return false
                // Give window.open / target=_blank its own browser and history,
                // including about:blank popups whose URL is assigned later.
                val popup = addBrowser()
                (resultMsg.obj as WebView.WebViewTransport).webView = popup
                resultMsg.sendToTarget()
                return true
            }
        }
    }

    private fun setupWebView() {
        if (container != null) return
        val bridgeView = bridge?.webView ?: run { handler.postDelayed({ setupWebView() }, 100); return }
        val root = activity.findViewById<FrameLayout>(android.R.id.content) ?: return
        var toolContainer: View = bridgeView
        while (toolContainer.parent is View && toolContainer.parent !== root) {
            toolContainer = toolContainer.parent as View
        }
        if (toolContainer.parent !== root) return
        val overlay = BrowserOverlayLayout(context)
        container = overlay
        // CSS transparency alone does not clear the native WebView's white background.
        bridgeView.setBackgroundColor(Color.TRANSPARENT)
        toolContainer.setBackgroundColor(Color.TRANSPARENT)
        root.removeView(toolContainer)
        root.addView(overlay, FrameLayout.LayoutParams(-1, -1))
        studyWebView = createBrowser("study")
        tabs["study"] = studyWebView!!
        overlay.addView(studyWebView, browserLayout())
        overlay.addView(toolContainer, FrameLayout.LayoutParams(-1, -1))
        overlay.browser = studyWebView
        val density = context.resources.displayMetrics.density
        overlay.headerBottom = headerHeight * density
        ViewCompat.setOnApplyWindowInsetsListener(overlay) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val typing = ime.bottom > bars.bottom
            if (keyboardVisible != typing) {
                keyboardVisible = typing
                tabs.values.forEach { it.layoutParams = browserLayout() }
            }
            val lp = view.layoutParams as FrameLayout.LayoutParams
            val bottom = maxOf(bars.bottom, ime.bottom)
            if (lp.topMargin != bars.top || lp.bottomMargin != bottom || lp.leftMargin != bars.left || lp.rightMargin != bars.right) {
                lp.setMargins(bars.left, bars.top, bars.right, bottom)
                view.layoutParams = lp
            }
            // Both WebViews already fit above the IME and inside the safe area.
            // Pass zero managed insets so descendants cannot apply them again.
            // A new object (rather than CONSUMED) lets WebView recalculate its
            // safe-area CSS when the keyboard closes or the phone rotates.
            WindowInsetsCompat.Builder(insets)
                .setInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime(), Insets.NONE)
                .setInsetsIgnoringVisibility(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
                .build()
        }
        ViewCompat.requestApplyInsets(overlay)
        activity.onBackPressedDispatcher.addCallback(activity, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // The Capacitor WebView has no page history; the active native
                // browser does. Dismiss tools first, then navigate that browser.
                bridgeView.evaluateJavascript("""
                    (function() {
                        var dialog = document.querySelector('dialog[open]');
                        if (dialog) {
                            if (typeof dialog.requestClose === 'function') dialog.requestClose();
                            else dialog.close();
                            return true;
                        }
                        if (document.querySelector('.mobile-url-input, .mobile-sheet.is-open')) {
                            window.dispatchEvent(new Event('studypilot:show-source'));
                            return true;
                        }
                        return false;
                    })()
                """.trimIndent()) { handled ->
                    if (handled != "true" && !activity.isFinishing && !activity.isDestroyed) {
                        val browser = container?.browser
                        if (browser?.canGoBack() == true) browser.goBack()
                        else activity.moveTaskToBack(true)
                    }
                }
            }
        })
        studyWebView!!.loadUrl("https://i.chaoxing.com")
    }

    private fun browserLayout() = FrameLayout.LayoutParams(-1, -1).apply {
        val density = context.resources.displayMetrics.density
        topMargin = (headerHeight * density).toInt()
        // The dock floats over the browser; it must never shorten its viewport.
        // In the very short IME viewport reserve the tool hit area so a
        // focused login field cannot end up beneath the floating controls.
        bottomMargin = if (keyboardVisible) (tabHeight * density).toInt() else 0
    }
    private fun state(tabId: String, loading: Boolean? = null): JSObject {
        val view = tabs[tabId]
        return JSObject().apply {
            put("tabId", tabId); put("activeTabId", activeTabId)
            put("chapterDocumentId", chapterHosts[tabId]?.takeIf { it.ready }?.documentId ?: "")
            put("url", view?.url ?: ""); put("title", view?.title ?: "")
            put("loading", loading ?: (if (tabId == "study") isLoading else (view?.progress ?: 0) < 100))
            put("canGoBack", view?.canGoBack() ?: false); put("canGoForward", view?.canGoForward() ?: false)
        }
    }
    private fun notifyNavigation(tabId: String, loading: Boolean? = null) {
        notifyListeners("navigationChanged", state(tabId, loading))
    }
    private fun target(call: PluginCall, defaultTab: String = activeTabId): WebView? {
        val id = call.getString("tabId") ?: defaultTab
        return tabs[id] ?: run { call.reject("原标签已关闭或浏览器尚未就绪。"); null }
    }

    @PluginMethod
    fun setLayout(call: PluginCall) {
        activity.runOnUiThread {
            val overlay = container ?: run { call.reject("浏览器尚未就绪。"); return@runOnUiThread }
            headerHeight = call.getInt("headerHeight", 50) ?: 50
            tabHeight = call.getInt("tabHeight", 56) ?: 56
            val density = context.resources.displayMetrics.density
            overlay.headerBottom = headerHeight * density
            val dock = call.getObject("dockBounds")
            if (dock != null) {
                val x = dock.optDouble("x", 0.0).toFloat() * density
                val y = dock.optDouble("y", 0.0).toFloat() * density
                val width = dock.optDouble("width", 0.0).toFloat() * density
                val height = dock.optDouble("height", 0.0).toFloat() * density
                overlay.dockBounds.set(x, y, x + width, y + height)
            }
            overlay.modalOpen = call.getBoolean("modalOpen", false) ?: false
            overlay.panelOpen = call.getBoolean("panelOpen", false) ?: false
            val themeColor = when (call.getString("theme")) {
                "dark" -> Color.rgb(14, 25, 45)
                "light" -> Color.rgb(241, 248, 255)
                else -> browserColor()
            }
            val colorChanged = browserBackgroundColor != themeColor
            browserBackgroundColor = themeColor
            tabs.values.forEach { view ->
                val next = browserLayout()
                val previous = view.layoutParams as? FrameLayout.LayoutParams
                if (previous == null || previous.topMargin != next.topMargin || previous.bottomMargin != next.bottomMargin) {
                    view.layoutParams = next
                }
                if (colorChanged) view.setBackgroundColor(themeColor)
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun captureToolSurface(call: PluginCall) {
        activity.runOnUiThread {
            val view = bridge.webView
            val density = context.resources.displayMetrics.density
            val x = ((call.getFloat("x") ?: 0f) * density).toInt().coerceIn(0, maxOf(0, view.width - 1))
            val y = ((call.getFloat("y") ?: 0f) * density).toInt().coerceIn(0, maxOf(0, view.height - 1))
            val width = ((call.getFloat("width") ?: 0f) * density).toInt().coerceAtMost(view.width - x)
            val height = ((call.getFloat("height") ?: 0f) * density).toInt().coerceAtMost(view.height - y)
            if (width <= 0 || height <= 0 || !view.isAttachedToWindow) {
                call.resolve(JSObject().put("dataUrl", "")); return@runOnUiThread
            }
            // Ephemeral, bounded screenshot of app-owned UI. Nothing is persisted.
            val scale = minOf(1f, 560f / width, 900f / height)
            val bitmap = Bitmap.createBitmap(maxOf(1, (width * scale).toInt()), maxOf(1, (height * scale).toInt()), Bitmap.Config.ARGB_8888)
            fun finish(success: Boolean) {
                try {
                    if (!success) { call.resolve(JSObject().put("dataUrl", "")); return }
                    val bytes = ByteArrayOutputStream()
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 88, bytes)
                    call.resolve(JSObject().put("dataUrl", "data:image/jpeg;base64," + android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP)))
                } finally { bitmap.recycle() }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val location = IntArray(2)
                view.getLocationInWindow(location)
                val rect = AndroidRect(location[0] + x, location[1] + y, location[0] + x + width, location[1] + y + height)
                try {
                    PixelCopy.request(activity.window, rect, bitmap,
                        PixelCopy.OnPixelCopyFinishedListener { result -> finish(result == PixelCopy.SUCCESS) }, handler)
                } catch (_: IllegalArgumentException) { finish(false) }
            } else {
                val canvas = Canvas(bitmap)
                canvas.scale(scale, scale)
                canvas.translate(-x.toFloat(), -y.toFloat())
                view.draw(canvas)
                finish(true)
            }
        }
    }

    @PluginMethod
    fun captureBackdrop(call: PluginCall) = captureBrowser(call, false)

    @PluginMethod
    fun selectionHaptic(call: PluginCall) {
        activity.runOnUiThread {
            bridge.webView.performHapticFeedback(android.view.HapticFeedbackConstants.CLOCK_TICK)
            call.resolve()
        }
    }

    @PluginMethod
    fun captureDockBackdrop(call: PluginCall) = captureBrowser(call, true)

    private fun captureBrowser(call: PluginCall, dock: Boolean) {
        activity.runOnUiThread {
            val browser = container?.browser
            if (!foreground || browser == null || browser.width <= 0 || browser.height <= 0 || !browser.isAttachedToWindow) {
                call.resolve(JSObject().put("dataUrl", "")); return@runOnUiThread
            }
            // Record only the source WebView. Copying the composed window also
            // copies our glass, creating feedback and duplicate text on each tick.
            val overlay = container!!
            val density = resourcesDensity()
            // Coordinates belong to the transparent shell, not to the source
            // page's viewport. Include a gutter for rays bent across the rim.
            val gutter = 24 * density
            val x = if (dock) (((call.getFloat("x") ?: 0f) * density - gutter).toInt()).coerceIn(0, overlay.width - 1) else 0
            val y = if (dock) (((call.getFloat("y") ?: 0f) * density - gutter).toInt()).coerceIn(0, overlay.height - 1) else 0
            val right = if (dock) (((call.getFloat("x") ?: 0f) + (call.getFloat("width") ?: 0f)) * density + gutter).toInt().coerceIn(x + 1, overlay.width) else overlay.width
            val bottom = if (dock) (((call.getFloat("y") ?: 0f) + (call.getFloat("height") ?: 0f)) * density + gutter).toInt().coerceIn(y + 1, overlay.height) else overlay.height
            val width = right - x
            val height = bottom - y
            val scale = minOf(1f, (if (dock) 480f else 320f) / width)
            val bitmap = Bitmap.createBitmap(maxOf(1, (width * scale).toInt()), maxOf(1, (height * scale).toInt()), Bitmap.Config.ARGB_8888)
            try {
                val canvas = Canvas(bitmap)
                canvas.drawColor(browserColor()); canvas.scale(scale, scale)
                // View.draw() bypasses the parent's drawChild scroll transform.
                // Sample the visible viewport, including document scrolling.
                canvas.translate((browser.left - x - browser.scrollX).toFloat(), (browser.top - y - browser.scrollY).toFloat())
                browser.draw(canvas)
                // Compression never occupies the UI thread. Each JS consumer
                // waits for its capture+decode before requesting the next frame.
                captures.execute {
                    try {
                        val bytes = ByteArrayOutputStream(); bitmap.compress(Bitmap.CompressFormat.JPEG, if (dock) 80 else 72, bytes)
                        call.resolve(JSObject().put("dataUrl", "data:image/jpeg;base64," + android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP))
                            .put("bounds", JSObject().put("x", x / density).put("y", y / density).put("width", width / density).put("height", height / density)))
                    } finally { bitmap.recycle() }
                }
            } catch (_: RuntimeException) {
                bitmap.recycle(); call.resolve(JSObject().put("dataUrl", ""))
            }
        }
    }
    private fun resourcesDensity() = context.resources.displayMetrics.density

    @PluginMethod
    fun loadUrl(call: PluginCall) {
        val url = call.getString("url") ?: return call.reject("url required")
        if (!url.startsWith("https://") && !url.startsWith("http://")) return call.reject("仅支持 HTTP/HTTPS 网页。")
        activity.runOnUiThread { target(call)?.let { it.loadUrl(url); call.resolve() } }
    }
    @PluginMethod
    fun createTab(call: PluginCall) {
        val url = call.getString("url") ?: return call.reject("url required")
        if (!url.startsWith("https://") && !url.startsWith("http://")) return call.reject("无效网页地址。")
        activity.runOnUiThread {
            if (container == null) return@runOnUiThread call.reject("浏览器尚未就绪。")
            val view = addBrowser()
            val id = activeTabId
            view.loadUrl(url)
            call.resolve(state(id, true))
        }
    }
    private fun addBrowser(): WebView {
        val id = "tab_" + UUID.randomUUID().toString()
        val view = createBrowser(id)
        tabs[id] = view
        container!!.addView(view, 0, browserLayout())
        focus(id)
        return view
    }
    private fun focus(id: String) {
        val changed = activeTabId != id
        if (changed) tabs[activeTabId]?.let { renewChapter(activeTabId, it, it.url.orEmpty()) }
        if (changed) tabs[activeTabId]?.clearFocus()
        activeTabId = id
        tabs.forEach { (key, view) -> view.visibility = if (key == id) View.VISIBLE else View.INVISIBLE }
        container?.browser = tabs[id]
        tabs[id]?.requestFocus()
        if (changed) {
            // The previous AI editor's IME otherwise keeps covering the source page.
            val inputMethod = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
            inputMethod.hideSoftInputFromWindow(container?.windowToken, 0)
        }
        notifyNavigation(id)
    }
    @PluginMethod
    fun listTabs(call: PluginCall) {
        activity.runOnUiThread {
            val list = JSArray()
            tabs.keys.forEach { list.put(state(it)) }
            call.resolve(JSObject().put("tabs", list).put("activeTabId", activeTabId))
        }
    }
    private fun closeBrowser(id: String) {
        if (!tabs.containsKey(id) || tabs.size <= 1) return
        val ids = tabs.keys.toList()
        val index = ids.indexOf(id)
        val view = tabs.remove(id)!!
        chapterHosts.remove(id)
        if (id == "study") studyWebView = null
        container?.removeView(view)
        view.stopLoading()
        view.destroy()
        if (activeTabId == id) focus(ids[if (index > 0) index - 1 else 1])
        else notifyNavigation(activeTabId)
    }
    @PluginMethod
    fun closeTab(call: PluginCall) {
        val id = call.getString("tabId") ?: return call.reject("tabId required")
        activity.runOnUiThread {
            if (!tabs.containsKey(id)) return@runOnUiThread call.reject("原标签已关闭。")
            if (tabs.size <= 1) return@runOnUiThread call.reject("请保留至少一个标签页。")
            closeBrowser(id)
            call.resolve()
        }
    }
    @PluginMethod
    fun sendEnter(call: PluginCall) {
        activity.runOnUiThread {
            val view = target(call) ?: return@runOnUiThread
            val id = call.getString("tabId") ?: activeTabId
            // Physical keys need the target WebView to hold focus, also after rotation.
            focus(id)
            view.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER))
            view.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER))
            call.resolve()
        }
    }
    @PluginMethod
    fun focusTab(call: PluginCall) {
        val id = call.getString("tabId") ?: return call.reject("tabId required")
        activity.runOnUiThread {
            if (!tabs.containsKey(id)) return@runOnUiThread call.reject("原标签已关闭。")
            focus(id); call.resolve(state(id))
        }
    }
    @PluginMethod
    fun getState(call: PluginCall) {
        activity.runOnUiThread {
            if (target(call) == null) return@runOnUiThread
            call.resolve(state(call.getString("tabId") ?: activeTabId))
        }
    }
    @PluginMethod
    fun goBack(call: PluginCall) { activity.runOnUiThread { target(call)?.let { it.goBack(); call.resolve() } } }
    @PluginMethod
    fun goForward(call: PluginCall) { activity.runOnUiThread { target(call)?.let { it.goForward(); call.resolve() } } }
    @PluginMethod
    fun reload(call: PluginCall) { activity.runOnUiThread { target(call)?.let { it.reload(); call.resolve() } } }
    @PluginMethod
    fun setVisible(call: PluginCall) { call.resolve() }
    @PluginMethod
    fun resizeSplit(call: PluginCall) { call.resolve() } // compatibility: never resize the browser

    @PluginMethod
    fun getDiagnostics(call: PluginCall) {
        activity.runOnUiThread {
            val report = "Browser: " + state(activeTabId).toString() +
                "\nBrowser size: " + container?.browser?.width + "x" + container?.browser?.height +
                "\nOverlay size: " + container?.width + "x" + container?.height +
                "\nTouch regions: header=" + container?.headerBottom + ", dock=" + container?.dockBounds
            call.resolve(JSObject().put("report", report))
        }
    }

    // evaluateJavascript returns immediately for Promises. Store each completed result by request ID.
    private fun evaluateAsync(view: WebView, code: String, call: PluginCall, unwrap: Boolean = false) {
        val id = UUID.randomUUID().toString()
        val key = JsonObject.quote(id)
        val wrapped = """
(function() {
  var results = window.__spNativeResults || (window.__spNativeResults = {});
  Promise.resolve().then(function() { return ($code); }).then(function(value) {
    results[$key] = {ok:true, value:value === undefined ? null : value};
  }, function(error) { results[$key] = {ok:false,error:String(error && error.message || error)}; });
})()
""".trimIndent()
        view.evaluateJavascript(wrapped, null)
        val deadline = android.os.SystemClock.uptimeMillis() + 12000
        val poll = object : Runnable {
            override fun run() {
                view.evaluateJavascript("(window.__spNativeResults || {})[$key] || null") { raw ->
                    if (raw != null && raw != "null") {
                        view.evaluateJavascript("delete window.__spNativeResults[$key]", null)
                        try {
                            val result = JsonObject(raw)
                            if (!result.optBoolean("ok")) call.reject(result.optString("error"))
                            else if (unwrap) call.resolve(JSObject(result.getJSONObject("value").toString()))
                            else call.resolve(JSObject().put("result", result.opt("value")))
                        } catch (error: Exception) { call.reject("网页结果解析失败: " + error.message) }
                    } else if (android.os.SystemClock.uptimeMillis() < deadline) handler.postDelayed(this, 50)
                    else {
                        view.evaluateJavascript("delete (window.__spNativeResults || {})[$key]", null)
                        call.reject("原题目页面响应超时，请等待页面就绪后重试。")
                    }
                }
            }
        }
        handler.postDelayed(poll, 25)
    }

    @PluginMethod
    fun executeScript(call: PluginCall) {
        val code = call.getString("code") ?: return call.reject("code required")
        activity.runOnUiThread { target(call)?.let { evaluateAsync(it, code, call) } }
    }
    @PluginMethod
    fun injectBridge(call: PluginCall) {
        activity.runOnUiThread {
            target(call)?.evaluateJavascript("(() => {\n$bridgeScript\n})(); Boolean(window.__studyPilotAndroidBridge)") { value ->
                if (value == "true") call.resolve() else call.reject("题目页面桥接未能初始化。")
            }
        }
    }
    @PluginMethod
    fun dispatchBridgeEvent(call: PluginCall) {
        val event = call.getString("event") ?: return call.reject("event required")
        val channel = call.getString("resultChannel") ?: return call.reject("resultChannel required")
        val allowed = mapOf("studypilot:android-extract" to "studypilot:android-extract-result",
            "studypilot:android-apply" to "studypilot:android-apply-result",
            "studypilot:android-exam-next" to "studypilot:android-exam-next-result",
            "studypilot:chapter-learning-command" to "studypilot:chapter-learning-command-result")
        if (allowed[event] != channel) return call.reject("无效桥接事件。")
        val detail = try { JsonObject(call.getString("detail") ?: "{}") } catch (error: Exception) { return call.reject("无效请求。") }
        if (event == "studypilot:chapter-learning-command") {
            activity.runOnUiThread { dispatchChapter(call, detail) }
            return
        }
        val id = UUID.randomUUID().toString()
        detail.put("requestId", id)
        val eventJson = JsonObject.quote(event)
        val channelJson = JsonObject.quote(channel)
        val idJson = JsonObject.quote(id)
        val code = """
new Promise(function(resolve, reject) {
  var timer = setTimeout(function() { window.removeEventListener($channelJson, listener); reject(new Error('题目页面响应超时。')); }, 11000);
  function listener(ev) {
    if (!ev.detail || ev.detail.requestId !== $idJson) return;
    clearTimeout(timer); window.removeEventListener($channelJson, listener); resolve(ev.detail);
  }
  window.addEventListener($channelJson, listener);
  window.dispatchEvent(new CustomEvent($eventJson, {detail:$detail}));
})
""".trimIndent()
        activity.runOnUiThread {
            target(call)?.let { view ->
                evaluateAsync(view, code, call, true)
            }
        }
    }

    private fun dispatchChapter(call: PluginCall, detail: JsonObject) {
        val tabId = call.getString("tabId") ?: return call.reject("缺少章节标签页。")
        val view = tabs[tabId] ?: return call.reject("章节标签页已关闭。")
        val documentId = detail.optString("documentId")
        val url = detail.optString("expectedUrl")
        val host = chapterHosts[tabId] ?: return call.reject("当前 WebView 不支持安全的章节操作。")
        fun current() = tabs[tabId] === view && activeTabId == tabId && host.ready && host.documentId == documentId && view.url == url
        if (!current() || (!url.startsWith("https://") && !url.startsWith("http://"))) return call.reject("章节页面已切换。")
        val script = host.dispatch(detail)
        var settled = false
        val timeout = Runnable {
            if (!settled) {
                settled = true
                call.reject("章节页面响应超时。")
            }
        }
        handler.postDelayed(timeout, 5000)
        view.evaluateJavascript(script) { raw ->
            if (settled) return@evaluateJavascript
            settled = true
            handler.removeCallbacks(timeout)
            if (!current() || raw == null || raw == "null") call.reject("章节页面已切换或尚未就绪。")
            else try { call.resolve(JSObject(raw)) } catch (_: Exception) { call.reject("章节状态解析失败。") }
        }
    }

    @PluginMethod
    fun clearSession(call: PluginCall) {
        activity.runOnUiThread {
            tabs.values.forEach { view -> view.clearCache(true); view.clearHistory() }
            tasks.clear()
            CookieManager.getInstance().removeAllCookies(null)
            CookieManager.getInstance().flush()
            WebStorage.getInstance().deleteAllData()
            notifyNavigation(activeTabId)
            call.resolve()
        }
    }

    // ──────────────── Task lease (image session management) ────────────────

    @PluginMethod
    fun leaseWebAITask(call: PluginCall) {
        val sessionId = call.getString("sessionId") ?: run { call.reject("sessionId required"); return }
        val sourceUrl = call.getString("sourceUrl") ?: ""
        activity.runOnUiThread {
            val id = call.getString("sourceTabId") ?: tabs.entries.firstOrNull { it.value.url == sourceUrl }?.key
            if (id == null || tabs[id]?.url != sourceUrl) return@runOnUiThread call.reject("原题目页面已变化，请重新抓题。")
            val old = tasks[sessionId]
            if (old != null && (old.sourceTabId != id || old.sourceUrl != sourceUrl)) return@runOnUiThread call.reject("任务原题目来源已变化。")
            tasks.getOrPut(sessionId) { AndroidTask(sourceUrl, id) }
            call.resolve(JSObject().put("ok", true).put("sessionId", sessionId))
        }
    }

    @PluginMethod
    fun releaseWebAITask(call: PluginCall) {
        val sessionId = call.getString("sessionId") ?: run { call.resolve(); return }
        tasks.remove(sessionId)
        call.resolve()
    }

    // ──────────────── Image reading (含图题) ────────────────

    /**
     * Reads an image from the question page.
     * Priority: http(s) via OkHttp+cookies → data:/blob: via in-page fetch → canvas screenshot crop
     * Returns { ok, bytes (number array), mime, digest } matching Electron's MediaResult shape.
     */
    @PluginMethod
    fun readQuestionMedia(call: PluginCall) {
        val sessionId = call.getString("sessionId") ?: run { call.reject("sessionId required"); return }
        val questionHash = call.getString("questionHash") ?: run { call.reject("questionHash required"); return }
        val mediaId = call.getString("mediaId") ?: run { call.reject("mediaId required"); return }
        val selector = call.getString("selector") ?: run { call.reject("selector required"); return }
        val sourceUrl = call.getString("sourceUrl") // optional

        val task = tasks[sessionId] ?: return call.reject("原题目图片会话尚未绑定，请重新抓题。")
        val cacheKey = "$questionHash:$mediaId"
        val cached = task.mediaCache[cacheKey]
        if (cached != null) {
            call.resolve(mediaResult(cached))
            return
        }

        // Step 1: inject inspection JS on UI thread, then do network work on background thread
        activity.runOnUiThread {
            val wv = tabs[task.sourceTabId]
            if (wv == null || wv.url != task.sourceUrl) { call.reject("原题目页面已变化，请重新抓题。"); return@runOnUiThread }

            val inspectJs = buildInspectJs(selector, sourceUrl)
            wv.evaluateJavascript(inspectJs) { raw ->
                Thread {
                    try {
                        val inspection = parseInspection(raw)
                        if (inspection.error != null) { call.reject(inspection.error); return@Thread }

                        val resolvedUrl = inspection.sourceUrl
                        val media: StoredMedia? = when {
                            // Path A: http(s) URL — fetch with cookies
                            resolvedUrl != null && resolvedUrl.startsWith("http") -> {
                                fetchWithCookies(resolvedUrl, task.sourceUrl)
                            }
                            // Path B: data:/blob: — in-page fetch via JS
                            resolvedUrl != null && (resolvedUrl.startsWith("data:") || resolvedUrl.startsWith("blob:")) -> {
                                fetchViaPageJs(wv, resolvedUrl)
                            }
                            // Path C: screenshot crop
                            inspection.rect != null -> {
                                screenshotCrop(wv, inspection.rect)
                            }
                            else -> null
                        }

                        if (media == null) { call.reject("图片无法读取"); return@Thread }
                        if (media.bytes.size > IMAGE_LIMIT) { call.reject("单张图片超过 8 MiB"); return@Thread }
                        if (task.byteCount + media.bytes.size > TASK_LIMIT) { call.reject("本任务图片总量超过 32 MiB"); return@Thread }

                        task.byteCount += media.bytes.size
                        task.mediaCache[cacheKey] = media
                        call.resolve(mediaResult(media))
                    } catch (e: Exception) {
                        call.reject(e.message ?: "图片读取失败")
                    }
                }.start()
            }
        }
    }

    // ──────────────── Helpers ────────────────

    private fun buildInspectJs(selector: String, sourceUrl: String?): String {
        val selectorJson = JsonObject.quote(selector)
        val sourceUrlJson = if (sourceUrl != null) JsonObject.quote(sourceUrl) else "null"
        // Inline version of Electron's inspectSourceMedia, adapted for Android
        return """
(function() {
  var sel = $selectorJson;
  var expectedUrl = $sourceUrlJson;
  var element;
  try { element = document.querySelector(sel); } catch(e) { return JSON.stringify({error:'图片定位无效'}); }
  if (!element || !/^(?:IMG|SVG|CANVAS)${'$'}/.test(element.tagName)) return JSON.stringify({error:'题目图片已不存在'});
  var ancestors = [];
  for (var n = element; n; n = n.parentElement) ancestors.push(n);
  for (var i = 0; i < ancestors.length; i++) {
    var s = window.getComputedStyle(ancestors[i]);
    if (s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse') return JSON.stringify({error:'图片区域不可读取'});
  }
  var img = element;
  var lazy = element.getAttribute('data-original')||element.getAttribute('data-src')||element.getAttribute('data-lazy-src')||element.getAttribute('data-url');
  var rawSrc = (img.currentSrc)||lazy||(element.getAttribute('src'))||'';
  var resolvedUrl;
  try { resolvedUrl = rawSrc ? new URL(rawSrc, document.baseURI).href : null; } catch(e) { resolvedUrl = null; }
  if (resolvedUrl && !/^(https?:|data:|blob:)/.test(resolvedUrl)) resolvedUrl = null;
  if (expectedUrl && resolvedUrl && resolvedUrl !== expectedUrl) resolvedUrl = expectedUrl;
  var rect = element.getBoundingClientRect();
  var visible = rect.width>0 && rect.height>0;
  return JSON.stringify({
    sourceUrl: resolvedUrl || null,
    rect: visible ? {x:Math.floor(rect.x),y:Math.floor(rect.y),width:Math.ceil(rect.width),height:Math.ceil(rect.height)} : null
  });
})()
""".trimIndent()
    }

    private fun parseInspection(raw: String?): WebViewInspection = parseInspectionJson(raw)

    private fun fetchWithCookies(url: String, referer: String): StoredMedia? {
        val cookies = CookieManager.getInstance().getCookie(url) ?: ""
        val req = Request.Builder()
            .url(url)
            .header("Referer", referer)
            .apply { if (cookies.isNotEmpty()) header("Cookie", cookies) }
            .build()
        val resp = okHttpClient.newCall(req).execute()
        if (!resp.isSuccessful) return null
        val body = resp.body ?: return null
        val mime = (resp.header("Content-Type") ?: "image/png").split(";").first().trim().lowercase()
        if (!mime.startsWith("image/")) return null
        val bytes = body.bytes()
        return StoredMedia(bytes, mime, sha256Hex(bytes))
    }

    private fun screenshotCrop(wv: WebView, rect: WebViewRect): StoredMedia? {
        if (rect.width <= 0 || rect.height <= 0) return null
        val scale = wv.scale
        val px = (rect.x * scale).toInt()
        val py = (rect.y * scale).toInt()
        val pw = (rect.width * scale).toInt()
        val ph = (rect.height * scale).toInt()

        var bitmap: Bitmap? = null
        val latch = java.util.concurrent.CountDownLatch(1)
        activity.runOnUiThread {
            try {
                val full = Bitmap.createBitmap(wv.width, wv.height, Bitmap.Config.ARGB_8888)
                val canvas = Canvas(full)
                wv.draw(canvas)
                val safeX = px.coerceIn(0, (full.width - 1).coerceAtLeast(0))
                val safeY = py.coerceIn(0, (full.height - 1).coerceAtLeast(0))
                val safeW = pw.coerceIn(1, full.width - safeX)
                val safeH = ph.coerceIn(1, full.height - safeY)
                bitmap = Bitmap.createBitmap(full, safeX, safeY, safeW, safeH)
                full.recycle()
            } catch (_: Exception) {}
            latch.countDown()
        }
        latch.await(10, TimeUnit.SECONDS)
        val bmp = bitmap ?: return null
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        val bytes = out.toByteArray()
        return StoredMedia(bytes, "image/png", sha256Hex(bytes))
    }

    private fun mediaResult(media: StoredMedia): JSObject {
        val ret = JSObject()
        ret.put("ok", true)
        ret.put("mime", media.mime)
        ret.put("digest", media.digest)
        // Build a JSON number array for bytes — Capacitor bridges number[] cleanly
        val arr = com.getcapacitor.JSArray()
        for (b in media.bytes) arr.put(b.toInt() and 0xFF)
        ret.put("bytes", arr)
        return ret
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

}
