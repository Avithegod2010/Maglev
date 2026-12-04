package com.maglev.engine.browser.filters

import android.net.Uri
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject

/**
 * Element hiding for one WebView (phase 2 of handbook/designs/filter-engine.md; the page model is
 * specs/filter-lists/PageBlocking.tla).
 *
 * The WebView runs [CosmeticScripts.start] at document start in every frame. That script calls [forUrl] and puts the
 * answer in before the page's own scripts run, which is the model's `startScript` design: the answer is synchronous,
 * so `ScriptletsFirst` holds. The generic hider and the procedural runner go in an isolated world when the WebView has
 * one and talk through [onWorldMessage]; otherwise they run inside the start script and call [hiddenIds].
 *
 * Every answer is judged by the page the WebView shows, never by the frame's own address (`FrameOrigin`): the top
 * frame by its own address (it is the page), any other frame by [pageHost]. [blockingFor] is the same switch the
 * network check uses, so a site in Allowed sites, an exempt visit and the main switch all give an empty answer
 * (`OffMeansOff`).
 *
 * Answers carry only public list data. Pages can call [forUrl] with any address, so caps keep one page from
 * making this expensive: sizes, the cache's total size, and engine lookups per window. Only a lookup costs: an answer
 * from the cache is free. Lookups are counted per host the address names, so a page that floods one host's budget
 * starves only that host, never the frames of other hosts. [blockSocket] has no cap: running out of budget must never
 * let a blocked socket through, and its check costs what a request check costs.
 */
class CosmeticBridge(
    private val blockingFor: (host: String?) -> Boolean,
    private val pageHost: () -> String?,
) {
    /** True once [install] registered the start script; false means the caller runs it from `onPageStarted`. */
    @Volatile var startScriptActive = false
        private set

    /** Replies by address, most recently used last. [cacheChars] is their total length, held under [MAX_CACHE_CHARS]. */
    private val cache = LinkedHashMap<String, String>(16, 0.75f, true)
    private var cacheChars = 0L
    private var cacheSerial = -1L
    /** Engine lookups per host in the current window; the least recently used host goes first past [MAX_HOSTS]. */
    private val urlCalls = LinkedHashMap<String, Window>(16, 0.75f, true)
    private val idCalls = Window(MAX_ID_CALLS)

    /**
     * Registers the start script, the JavaScript interface and, where the WebView has isolated worlds, the world and its
     * message listener. Call once, on the UI thread, before the first load.
     */
    fun install(webView: WebView) {
        webView.addJavascriptInterface(this, CosmeticScripts.BRIDGE_NAME)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        var start: ScriptHandler? = null
        var listener = false
        try {
            val rules = setOf("*")
            val world = WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD)
            start = WebViewCompat.addDocumentStartJavaScript(webView, CosmeticScripts.start(withHider = !world, once = false), rules)
            if (world) {
                val w = WebViewCompat.getExecutionWorld(webView, CosmeticScripts.WORLD_NAME)
                WebViewCompat.addWebMessageListener(webView, CosmeticScripts.WORLD_OBJECT, rules, w) { v, m, o, main, r -> onWorldMessage(v, m, o, main, r) }
                listener = true
                WebViewCompat.addJavaScriptOnEvent(webView, CosmeticScripts.isolated(), WebViewCompat.INJECTION_EVENT_DOCUMENT_START, rules, w)
            }
            startScriptActive = true
        } catch (t: Throwable) {
            // A WebView that claims the feature and refuses it: the page falls back to the late script. A start script
            // that did register is taken out again first, or the page would get it at document start and the late one
            // from onPageStarted too, and run every scriptlet twice (the late script's guard can't see the early one).
            Log.w(TAG, "start script not registered: ${t.message}")
            try { start?.remove() } catch (_: Throwable) {}
            if (listener) try { WebViewCompat.removeWebMessageListener(webView, CosmeticScripts.WORLD_OBJECT) } catch (_: Throwable) {}
        }
    }

    /** The CSS selectors, procedural filters and generic-hide state for [url]. `{}` when nothing applies. */
    @JavascriptInterface
    fun forUrl(url: String?, top: Boolean): String = answerUrl(url, top)

    /** The generic selectors for the classes and ids a page has. `{}` when nothing applies. */
    @JavascriptInterface
    fun hiddenIds(classes: String?, ids: String?, exceptions: String?): String = answerIds(classes, ids, exceptions)

    /**
     * Whether a `$websocket` rule blocks [url], asked by the page's wrapped `WebSocket` before it connects. Judged by the
     * page's switch like everything else here; false when blocking is off or no engine is in use. There is no call cap:
     * a cap that answered "allow" once spent would let a page open a blocked socket after 100 cheap calls.
     */
    @JavascriptInterface
    fun blockSocket(url: String?, pageUrl: String?): Boolean {
        if (url == null || pageUrl == null || url.length > MAX_URL_CHARS || pageUrl.length > MAX_URL_CHARS) return false
        val host = pageHost()
        if (host == null || !blockingFor(host)) return false
        return FilterStore.check(url, pageUrl, "websocket", "GET") == 1
    }

    /** The same yes/no for `navigator.sendBeacon`, judged as a `ping`. Nothing else about the lists leaves this call. */
    @JavascriptInterface
    fun blockBeacon(url: String?, pageUrl: String?): Boolean {
        if (url == null || pageUrl == null || url.length > MAX_URL_CHARS || pageUrl.length > MAX_URL_CHARS) return false
        val scheme = Uri.parse(url).scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return false
        val host = pageHost()
        if (host == null || !blockingFor(host)) return false
        return FilterStore.check(url, pageUrl, "ping", "POST") == 1
    }

    /** Whether the network check would refuse [url] as a frame, so the page's script can collapse that `<iframe>`. */
    @JavascriptInterface
    fun blockFrame(url: String?, pageUrl: String?): Boolean {
        if (url == null || pageUrl == null || url.length > MAX_URL_CHARS || pageUrl.length > MAX_URL_CHARS) return false
        val scheme = Uri.parse(url).scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return false
        val host = pageHost()
        if (host == null || !blockingFor(host)) return false
        return FilterStore.check(url, pageUrl, "subdocument", "GET") == 1
    }

    internal fun answerUrl(url: String?, top: Boolean): String {
        if (url == null || url.length > MAX_URL_CHARS) return EMPTY
        val uri = try { Uri.parse(url) } catch (_: Exception) { return EMPTY }
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return EMPTY
        // The top frame is the page; any other frame is judged by the page the WebView shows.
        val host = if (top) uri.host else pageHost()
        if (host == null || !blockingFor(host)) return EMPTY
        val key = "$scheme://${uri.authority}${uri.path.orEmpty()}"
        val serial = FilterStore.engineSerial
        synchronized(cache) {
            if (cacheSerial != serial) {
                cache.clear()
                cacheChars = 0
                cacheSerial = serial
            }
            cache[key]?.let { return it }
        }
        // Only a lookup is charged, to the host the address names.
        if (!takeLookup(uri.host.orEmpty())) return EMPTY
        val raw = FilterStore.cosmetic(url) ?: return EMPTY
        val reply = shape(raw)
        synchronized(cache) {
            // The engine moved while this answer was built: it belongs to the old one, so it isn't kept.
            if (cacheSerial == serial && FilterStore.engineSerial == serial) remember(key, reply)
        }
        return reply
    }

    private fun takeLookup(host: String): Boolean {
        val w = synchronized(urlCalls) {
            val bucket = urlCalls.getOrPut(host) { Window(MAX_URL_CALLS) }
            // [host] was just used, so it is last; the first one is the least recently used.
            if (urlCalls.size > MAX_HOSTS) urlCalls.remove(urlCalls.keys.first())
            bucket
        }
        return w.take()
    }

    /** Adds a reply under [cache]'s lock, then drops the least recently used ones until the total fits. */
    private fun remember(key: String, reply: String) {
        cache.put(key, reply)?.let { cacheChars -= it.length }
        cacheChars += reply.length
        val oldest = cache.entries.iterator()
        while ((cacheChars > MAX_CACHE_CHARS || cache.size > CACHE_SIZE) && oldest.hasNext()) {
            val e = oldest.next()
            if (e.key == key) continue
            cacheChars -= e.value.length
            oldest.remove()
        }
    }

    internal fun answerIds(classes: String?, ids: String?, exceptions: String?): String {
        if (classes == null || ids == null || exceptions == null) return EMPTY
        if (classes.length > MAX_ARG_CHARS || ids.length > MAX_ARG_CHARS || exceptions.length > MAX_ARG_CHARS) return EMPTY
        if (!idCalls.take()) return EMPTY
        // The hider only exists on a page that got a non-empty answer, but a page can call this directly.
        val host = pageHost()
        if (host == null || !blockingFor(host)) return EMPTY
        val r = FilterStore.hiddenIds(classes, ids, exceptions) ?: return EMPTY
        val out = JSONArray()
        var chars = 0
        val sel = r.optJSONArray("selectors") ?: return EMPTY
        for (i in 0 until minOf(sel.length(), MAX_SELECTORS)) {
            val s = sel.optString(i)
            chars += s.length
            if (chars > MAX_REPLY_CHARS) break
            out.put(s)
        }
        return JSONObject().put("selectors", out).toString()
    }

    /** The isolated world's questions: `{t:"init", url}` and `{t:"ids", n, classes, ids, exceptions}`. */
    private fun onWorldMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        reply: JavaScriptReplyProxy,
    ) {
        val data = message.data ?: return
        if (data.length > MAX_ARG_CHARS * 3) return
        val m = try { JSONObject(data) } catch (_: Exception) { return }
        when (m.optString("t")) {
            "init" -> {
                // isMainFrame comes from the WebView, not from the page.
                val a = JSONObject(answerUrl(m.optString("url"), isMainFrame))
                reply.postMessage(a.put("t", "init").toString())
            }
            "ids" -> {
                val a = JSONObject(
                    answerIds(m.optJSONArray("classes")?.toString(), m.optJSONArray("ids")?.toString(), m.optJSONArray("exceptions")?.toString()),
                )
                reply.postMessage(a.put("t", "ids").put("n", m.optInt("n")).toString())
            }
        }
    }

    /** The engine's answer cut to the caps, as the JSON the scripts read. */
    private fun shape(raw: JSONObject): String {
        val out = JSONObject()
        out.put("css", capped(raw.optJSONArray("hide"), MAX_SELECTORS))
        out.put("procedural", capped(raw.optJSONArray("procedural"), MAX_PROCEDURAL))
        out.put("exceptions", capped(raw.optJSONArray("exceptions"), MAX_SELECTORS))
        out.put("generichide", raw.optBoolean("generichide"))
        // A script over its own cap is left out; the CSS and the rest still go.
        raw.optString("script").takeIf { it.isNotEmpty() && it.length <= MAX_SCRIPT_CHARS }?.let { out.put("script", it) }
        val s = out.toString()
        // Over the size cap: send nothing rather than half a list that hides the wrong things.
        return if (s.length > MAX_REPLY_CHARS) EMPTY else s
    }

    private fun capped(a: JSONArray?, max: Int): JSONArray {
        val out = JSONArray()
        if (a != null) for (i in 0 until minOf(a.length(), max)) out.put(a.optString(i))
        return out
    }

    /** At most [max] takes per [WINDOW_MS]. */
    private class Window(private val max: Int) {
        private var start = 0L
        private var n = 0

        @Synchronized
        fun take(): Boolean {
            val now = System.currentTimeMillis()
            if (now - start > WINDOW_MS) {
                start = now
                n = 0
            }
            return ++n <= max
        }
    }

    companion object {
        private const val TAG = "CosmeticBridge"
        const val EMPTY = "{}"
        const val CACHE_SIZE = 64
        /** About 4 MB of UTF-16: a few pages' worth of the largest replies, instead of 64 of them. */
        const val MAX_CACHE_CHARS = 2L * 1024 * 1024
        const val MAX_HOSTS = 64
        const val MAX_SELECTORS = 4000
        const val MAX_PROCEDURAL = 2000
        const val MAX_REPLY_CHARS = 256 * 1024
        const val MAX_ARG_CHARS = 64 * 1024
        const val MAX_URL_CHARS = 2048
        const val MAX_SCRIPT_CHARS = 192 * 1024
        /** Engine lookups per host per window: a frame asks once per document; a cached answer costs nothing. */
        const val MAX_URL_CALLS = 200
        const val MAX_ID_CALLS = 120
        const val WINDOW_MS = 10_000L
    }
}
