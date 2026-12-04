package com.maglev.engine.browser.filters

import android.util.Base64
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream

/**
 * What a request answered by a `$redirect` rule gets: the resource's own body (a 1x1 image, an empty script) with a 200,
 * instead of the network error any other block gets. The page is meant to load it: these stubs stand in for scripts and
 * images a site waits for. The engine hands the body as a `data:` URL; this turns it into a response a WebView can use.
 *
 * `Access-Control-Allow-Origin: *` is the point of the headers: without it a cross-origin `fetch()` or a `crossorigin`
 * script would fail with a CORS error the page may treat as "an ad blocker is here"; with the harmless body and these
 * headers it succeeds the way it would have against the real server. `Cross-Origin-Resource-Policy: cross-origin` keeps a
 * page that isolates itself (COEP) from refusing it.
 */
object RedirectResponse {
    private const val MAX_BYTES = 512 * 1024

    /** The mime type and bytes in a `data:<mime>;base64,<body>` URL, or null for anything else or too much data. */
    fun parse(dataUrl: String): Pair<String, ByteArray>? {
        if (!dataUrl.startsWith("data:")) return null
        val comma = dataUrl.indexOf(',')
        if (comma < 0 || dataUrl.length > MAX_BYTES * 2) return null
        val head = dataUrl.substring(5, comma)
        if (!head.endsWith(";base64")) return null
        val mime = head.removeSuffix(";base64").ifEmpty { return null }
        val bytes = try {
            Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return if (bytes.size > MAX_BYTES) null else mime to bytes
    }

    /** The response for a blocked request whose rule redirects to a loaded resource, or null for a plain block. */
    fun responseFor(url: String, sourceUrl: String, type: String, method: String): WebResourceResponse? {
        val data = FilterStore.redirectFor(url, sourceUrl, type, method) ?: return null
        val (mime, bytes) = parse(data) ?: return null
        val text = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("xml")
        return WebResourceResponse(
            mime,
            if (text) "utf-8" else null,
            200,
            "OK",
            mapOf(
                "Access-Control-Allow-Origin" to "*",
                "Cross-Origin-Resource-Policy" to "cross-origin",
                "Cache-Control" to "no-store",
            ),
            ByteArrayInputStream(bytes),
        )
    }
}
