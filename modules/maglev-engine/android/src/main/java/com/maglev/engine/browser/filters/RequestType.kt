package com.maglev.engine.browser.filters

/**
 * WebView doesn't say what kind of request `shouldInterceptRequest` sees, and filter rules can be limited to one kind
 * (`$script`, `$image`, `$media`, `$xmlhttprequest`...). This guesses it: the main frame is the page; then
 * `Sec-Fetch-Dest` when WebView passes it; then `X-Requested-With` and the first type in `Accept` (stylesheets, images,
 * media and JSON requests send telling values); then the path's extension (scripts, fonts and XHR send `*` / `*`); then
 * a `Range` header (a player reading a video); else `other`. Where it can't tell, it names two types and the caller
 * blocks only when both block ([candidates]), so a wrong guess under-blocks rather than breaking a player.
 *
 * A frame is told apart from a `fetch()` that asks for HTML by [isFrame]. Getting it wrong either way breaks pages:
 * `$subdocument` rules are meant for frames, and exceptions are too. An ad player's own frame that a list allows with
 * `@@...$subdocument` but whose host it blocks fails to load when it is taken for `other`, and a player waiting on that
 * frame never starts its video.
 *
 * Measured by tvshields on Android TV: https://github.com/merytech1/tvshields/blob/develop/docs/architecture.md
 */
object RequestType {
    private val scripts = setOf("js", "mjs", "cjs")
    private val images = setOf("png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico", "bmp")
    private val fonts = setOf("woff", "woff2", "ttf", "otf", "eot")
    private val media = setOf("mp4", "webm", "m4s", "m4a", "m4v", "mp3", "ogg", "oga", "ogv", "wav", "aac", "flac", "opus")

    // Playlists, manifests and stream segments. Like media files, a player fetches them with XHR (hls.js, dash.js,
    // video.js feed the bytes to the <video> element) or hands them to the <video> element itself, and lists write player
    // fixes for either type (`@@||host^*.m4s$xhr`, `@@||host^$media,domain=...`), so both are tried.
    private val streams = setOf("m3u8", "m3u", "mpd", "ts", "m2ts", "cmfv", "cmfa", "key")

    private val PLAYER = listOf("media", "xmlhttprequest")
    private val FETCH = listOf("xmlhttprequest", "other")

    /** The most likely type. The first of [candidates]. */
    fun guess(isMainFrame: Boolean, headers: Map<String, String>?, url: String): String =
        candidates(isMainFrame, headers, url).first()

    /**
     * The types the request may be, most likely first. One type when the headers or the extension say for sure; two when
     * it is a guess between them. A caller blocks when a candidate blocks and none has an exception overriding it. Player fixes in the lists are typed
     * exceptions (`@@||cdn^$media,xmlhttprequest,domain=...`) while the rule they fix is often untyped (a domain list);
     * checked as the wrong type the exception misses and the video's playlist or segments fail. Checking each candidate
     * lets such an exception win, and an untyped rule still blocks every candidate (so does a typed rule for one of them), so plain ad and tracker rules keep
     * working.
     */
    fun candidates(isMainFrame: Boolean, headers: Map<String, String>?, url: String): List<String> {
        if (isMainFrame) return listOf("document")
        // Missing in most intercepted requests (WebView hands over the headers from before Sec-Fetch-* is added), but
        // exact when it is there.
        when (header(headers, "Sec-Fetch-Dest")?.trim()?.lowercase()) {
            "iframe", "frame" -> return listOf("subdocument")
            "script", "worker", "sharedworker", "serviceworker" -> return listOf("script")
            "style" -> return listOf("stylesheet")
            "image" -> return listOf("image")
            "font" -> return listOf("font")
            "video", "audio", "track" -> return listOf("media")
            "object", "embed" -> return listOf("object")
            "empty" -> return FETCH
        }
        if (header(headers, "X-Requested-With")?.trim().equals("XMLHttpRequest", ignoreCase = true)) return listOf("xmlhttprequest")
        val first = firstAccept(header(headers, "Accept"))
        when {
            first == "text/css" -> return listOf("stylesheet")
            first.startsWith("image/") -> return listOf("image")
            first.startsWith("video/") || first.startsWith("audio/") -> return listOf("media")
            first == "application/json" || first.endsWith("+json") -> return listOf("xmlhttprequest")
            first == "text/html" -> return if (isFrame(headers)) listOf("subdocument") else listOf("other", "xmlhttprequest")
        }
        when (extensionOf(url)) {
            in scripts -> return listOf("script")
            "css" -> return listOf("stylesheet")
            in images -> return listOf("image")
            in fonts -> return listOf("font")
            in media, in streams -> return PLAYER
        }
        // A byte range with no telling extension is a player reading a video (`/video?id=`, `/stream/<hash>`).
        if (header(headers, "Range") != null) return PLAYER
        // A cross-origin fetch with no other sign is most likely XHR or fetch().
        if (header(headers, "Sec-Fetch-Mode")?.trim().equals("cors", ignoreCase = true)) return FETCH
        // Nothing to go on: script fetches send `*` / `*` and no extension just as often as anything else does.
        return listOf("other", "xmlhttprequest")
    }

    /**
     * True when a request that is not the main frame loads a frame. `Sec-Fetch-Dest` says so when WebView passes it,
     * but WebView hands `shouldInterceptRequest` the headers from before the network stack adds the `Sec-Fetch-*` ones,
     * so it is usually missing. Then the navigation's own headers tell: every frame navigation sends
     * `Upgrade-Insecure-Requests: 1` and an `Accept` that starts `text/html,application/xhtml+xml`. A `fetch()` sends
     * neither unless its script sets them by hand.
     */
    fun isFrame(headers: Map<String, String>?): Boolean {
        val dest = header(headers, "Sec-Fetch-Dest")?.trim()?.lowercase()
        if (!dest.isNullOrEmpty()) return dest == "iframe" || dest == "frame"
        val accept = header(headers, "Accept") ?: return false
        if (firstAccept(accept) != "text/html") return false
        val types = accept.split(',').map { it.substringBefore(';').trim().lowercase() }
        return header(headers, "Upgrade-Insecure-Requests")?.trim() == "1" || "application/xhtml+xml" in types
    }

    private fun header(headers: Map<String, String>?, name: String): String? =
        headers?.entries?.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

    private fun firstAccept(accept: String?): String =
        accept?.substringBefore(',')?.substringBefore(';')?.trim()?.lowercase().orEmpty()

    /** The last path segment's extension, lower case, without the query or fragment. Empty when there is none. */
    fun extensionOf(url: String): String {
        val noFrag = url.substringBefore('#')
        val noQuery = noFrag.substringBefore('?')
        val afterScheme = noQuery.substringAfter("://", noQuery)
        val path = afterScheme.substringAfter('/', "")
        val last = path.substringAfterLast('/')
        val dot = last.lastIndexOf('.')
        if (dot < 0 || dot == last.length - 1) return ""
        return last.substring(dot + 1).lowercase()
    }
}
