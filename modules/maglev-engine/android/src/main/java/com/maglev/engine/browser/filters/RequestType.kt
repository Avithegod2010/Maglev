package com.maglev.engine.browser.filters

/**
 * WebView doesn't say what kind of request `shouldInterceptRequest` sees, and filter rules can be limited to one kind
 * (`$script`, `$image`, `$subdocument`...). This guesses it the way the design page sets out: the main frame is the
 * page; then the first type in `Accept` (stylesheets and images send telling values); then the path's extension
 * (scripts, fonts and XHR send `*` / `*`); else `other`. Rules with no type still match `other`, so a wrong guess
 * mostly under-blocks.
 *
 * The one guess that could over-block is a page: `$subdocument` rules are meant for frames, and a `fetch()` that asks
 * for HTML must not be taken for one. So `text/html` counts as a frame only when the request is not the main frame and
 * `Sec-Fetch-Dest` (when WebView passes it) says `iframe` or `frame`.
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
        var accept: String? = null
        var dest: String? = null
        if (headers != null) {
            for ((k, v) in headers) {
                if (k.equals("Accept", ignoreCase = true)) accept = v
                else if (k.equals("Sec-Fetch-Dest", ignoreCase = true)) dest = v
            }
        }
        val first = accept?.substringBefore(',')?.substringBefore(';')?.trim()?.lowercase().orEmpty()
        when {
            first == "text/css" -> return "stylesheet"
            first.startsWith("image/") -> return "image"
            first == "text/html" -> {
                val d = dest?.trim()?.lowercase()
                return if (d == "iframe" || d == "frame") "subdocument" else "other"
            }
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
