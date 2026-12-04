package com.maglev.engine.browser.filters

/**
 * WebView doesn't say what kind of request `shouldInterceptRequest` sees, and filter rules can be limited to one kind
 * (`$script`, `$image`, `$subdocument`...). This guesses it the way the design page sets out: the main frame is the
 * page; then the first type in `Accept` (stylesheets and images send telling values); then the path's extension
 * (scripts, fonts and XHR send `*` / `*`); else `other`. Rules with no type still match `other`, so a wrong guess
 * mostly under-blocks.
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
    private val media = setOf("mp4", "webm", "m4s", "m4a", "mp3", "ogg", "oga", "ogv", "wav", "aac", "flac", "opus")

    fun guess(isMainFrame: Boolean, headers: Map<String, String>?, url: String): String {
        if (isMainFrame) return "document"
        val first = firstAccept(header(headers, "Accept"))
        when {
            first == "text/css" -> return "stylesheet"
            first.startsWith("image/") -> return "image"
            first == "text/html" -> return if (isFrame(headers)) "subdocument" else "other"
        }
        return when (extensionOf(url)) {
            in scripts -> "script"
            "css" -> "stylesheet"
            in images -> "image"
            in fonts -> "font"
            in media -> "media"
            else -> "other"
        }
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
