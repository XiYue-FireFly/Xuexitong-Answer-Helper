package com.studypilot.android

import android.util.Base64
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
class NativeWebViewInspectionTest {
    @Test
    fun chapterCommandsRequireTheDocumentStartHostAndCurrentGeneration() {
        assumeTrue(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val bridge = context.assets.open("android-webview-bridge.js").bufferedReader().use { it.readText() }
        val host = ChapterHost()
        val url = "https://course.test/learn?courseid=3&chapterId=1"
        val ready = CountDownLatch(1)
        lateinit var view: WebView
        instrumentation.runOnMainSync {
            view = WebView(context)
            view.settings.javaScriptEnabled = true
            WebViewCompat.addDocumentStartJavaScript(view, host.bootstrap(bridge), setOf("*"))
            view.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String) { ready.countDown() }
            }
            view.loadDataWithBaseURL(url, "<html><body>课程</body></html>", "text/html", "UTF-8", null)
        }
        fun evaluate(code: String): String {
            val finished = CountDownLatch(1)
            val result = AtomicReference<String>()
            instrumentation.runOnMainSync { view.evaluateJavascript(code) { result.set(it); finished.countDown() } }
            assertTrue(finished.await(5, TimeUnit.SECONDS))
            return result.get()
        }
        fun command(documentId: String, sequence: Int, action: String) = host.dispatch(JSONObject()
            .put("documentId", documentId).put("sequence", sequence).put("action", action)
            .put("expectedUrl", url).put("expiresAt", System.currentTimeMillis() + 5000))
        try {
            assertTrue(ready.await(10, TimeUnit.SECONDS))
            assertEquals("true", evaluate(host.renew(url, "first")))
            assertEquals("false", evaluate("Boolean(window.__spBridge || window.__studyPilotChapterCommand || window.__studyPilotStopChapter || window.__studyPilotChapterDocument)"))
            assertTrue(JSONObject(evaluate(command("first", 1, "scan"))).getBoolean("success"))
            evaluate("history.pushState({}, '', '?chapterId=2'); history.replaceState({}, '', '$url')")
            assertEquals("null", evaluate(command("first", 10, "start")))
            assertEquals("true", evaluate(host.renew(url, "second")))
            assertEquals("null", evaluate(command("first", 11, "start")))
            assertTrue(JSONObject(evaluate(command("second", 2, "stop"))).getBoolean("success"))
        } finally {
            instrumentation.runOnMainSync { view.destroy() }
        }
    }

    @Test
    fun parsesWebViewJsonStringWithoutCorruptingEscapes() {
        val sourceUrl = "https://example.test/image/\"quoted\"\\folder.png"
        val payload = """{"sourceUrl":"https://example.test/image/\"quoted\"\\folder.png","rect":{"x":12,"y":34,"width":56,"height":78}}"""
        val webViewJson = "\"" + payload.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

        val parsed = parseInspectionJson(webViewJson)

        assertEquals(sourceUrl, parsed.sourceUrl)
        assertEquals(WebViewRect(12, 34, 56, 78), parsed.rect)
        assertNull(parsed.error)
    }

    @Test
    fun reportsMalformedInspectionPayload() {
        assertEquals("图片校验数据解析失败", parseInspectionJson("not-json").error)
    }

    @Test
    fun awaitsAsyncDataUriFetchBeforeReturningMedia() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val pageReady = CountDownLatch(1)
        val webViewRef = AtomicReference<WebView>()
        instrumentation.runOnMainSync {
            webViewRef.set(WebView(instrumentation.targetContext).apply {
                settings.javaScriptEnabled = true
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String) { pageReady.countDown() }
                }
                loadDataWithBaseURL("https://example.test/", "<html></html>", "text/html", "UTF-8", null)
            })
        }
        assertTrue(pageReady.await(5, TimeUnit.SECONDS))
        val expected = byteArrayOf(0, 1, 2, 127, -1)
        val dataUrl = "data:image/png;base64,${Base64.encodeToString(expected, Base64.NO_WRAP)}"

        try {
            val media = fetchViaPageJs(webViewRef.get(), dataUrl)
            assertTrue(media != null)
            assertArrayEquals(expected, media!!.bytes)
            assertEquals("image/png", media.mime)
        } finally {
            instrumentation.runOnMainSync { webViewRef.get().destroy() }
        }
    }
}
