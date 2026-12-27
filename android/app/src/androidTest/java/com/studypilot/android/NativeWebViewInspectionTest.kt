package com.studypilot.android

import android.util.Base64
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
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
