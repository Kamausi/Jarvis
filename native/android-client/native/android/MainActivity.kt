package dev.jarvis.os

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.WebViewFeature
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebViewClient
import com.getcapacitor.Plugin
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray

// The dashboard uses no native HTTP proxy, cookie bridge, or mutable WebView asset root.
// Capacitor 7 registers its core handlers first, followed by these explicit app registrations.
@CapacitorPlugin(name = "CapacitorHttp") class DisabledHttp : Plugin()
@CapacitorPlugin(name = "CapacitorCookies") class DisabledCookies : Plugin()
@CapacitorPlugin(name = "WebView") class FixedAssetRoot : Plugin()

class MainActivity : BridgeActivity() {
    @Volatile var dashboardVisible = false
        private set
    @Volatile var foreground = false
        private set
    private fun local(uri: Uri) = uri.scheme == "https" && uri.host == "localhost" && uri.userInfo == null && uri.port == -1
    private fun dashboard(uri: Uri) = local(uri) && uri.encodedPath in setOf("/", "/index.html")
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(DisabledHttp::class.java)
        registerPlugin(DisabledCookies::class.java)
        registerPlugin(FixedAssetRoot::class.java)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) registerPlugin(JarvisDevicePlugin::class.java)
        super.onCreate(savedInstanceState)
        val instance = getBridge() ?: return
        val view = instance.webView
        view.removeJavascriptInterface("androidBridge") // remove the legacy fallback if registration failed
        view.settings.allowFileAccess = false
        view.settings.allowContentAccess = false
        val entries = assets.open("public/jarvis-paths.json").bufferedReader().use { JSONArray(it.readText()) }
        val paths = (0 until entries.length()).map { entries.getString(it) }.toSet() + "/"
        instance.setWebViewClient(object : BridgeWebViewClient(instance) {
            override fun shouldOverrideUrlLoading(web: WebView, req: WebResourceRequest): Boolean {
                val uri = req.url
                if (local(uri) && uri.encodedPath in paths && (dashboard(uri) || uri.encodedPath == "/browser-lab.html")) return false
                if (req.isForMainFrame && req.hasGesture() && uri.scheme == "https" && !local(uri)) {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
                }
                return true
            }
            @Deprecated("Android API 23 navigation callback")
            override fun shouldOverrideUrlLoading(web: WebView, url: String): Boolean {
                val uri = Uri.parse(url)
                return !(dashboard(uri) || (local(uri) && uri.encodedPath == "/browser-lab.html"))
            }
            override fun onPageStarted(web: WebView, url: String, icon: android.graphics.Bitmap?) {
                dashboardVisible = dashboard(Uri.parse(url))
                super.onPageStarted(web,url,icon)
            }
            override fun shouldInterceptRequest(web: WebView, req: WebResourceRequest): WebResourceResponse? {
                val uri = req.url
                if (local(uri) && req.method == "GET" && uri.encodedPath in paths) return super.shouldInterceptRequest(web,req)
                val response = """{"error":"The packaged native client serves local device controls. Use the Node-served dashboard for host APIs."}"""
                return WebResourceResponse("application/json","UTF-8",503,"Unavailable",mapOf("Cache-Control" to "no-store"),response.byteInputStream())
            }
        })
        // The first load was scheduled by BridgeActivity before our client was installed.
        dashboardVisible = view.url?.let { dashboard(Uri.parse(it)) } ?: false
    }
    override fun onResume() { super.onResume(); foreground=true }
    override fun onPause() { foreground=false; super.onPause() }
    fun permitsDeviceCall() = foreground && dashboardVisible && !isFinishing && !isDestroyed
}
