package com.maglev.engine.share

import java.net.URLDecoder

/** What a share is. */
enum class ShareKind { MAGNET, TORRENT_FILE, FILE_LINK, WEB_PAGE, NONE }

data class ShareClass(val kind: ShareKind, val source: String?, val name: String?, val infoHash: String?)

/**
 * Pure JVM twin of `modules/maglev-engine/src/shareClassify.ts`. Same regexes, same order, same extension list.
 * `ShareClassifyTest` runs both against `shareClassify.fixture.json`. No android.* imports.
 */
object ShareClassify {
    private val I = setOf(RegexOption.IGNORE_CASE)
    private val MAGNET = Regex("magnet:\\?[^\\s\"'<>]+", I)
    private val TORRENT_URL = Regex("https?://[^\\s\"'<>]+\\.torrent(?:\\?[^\\s\"'<>]*)?", I)
    private val WEB_URL = Regex("https?://[^\\s\"'<>]+", I)
    private val LOCAL_URI = Regex("^(?:content|file)://[^\\s\"'<>]+", I)
    private val TRAILING = Regex("[.,;:!?)\\]}]+$")
    // A magnet may carry its colons percent-encoded; the add screen reads those too.
    private val BTIH = Regex("(?:^|[?&])xt=urn(?::|%3A)btih(?::|%3A)([a-z0-9]+)", I)
    private val TORRENT_MIME = Regex("^application/x-(?:bittorrent|torrent)$")
    private val PAGE_MIME = Regex("^(?:text/html|application/xhtml\\+xml)$")
    /** A type a browser attaches to a download. Not text/: shared text arrives as text/plain, and that is not a file. */
    private val TYPED_MIME = Regex("^(?:application|video|audio|image|font|binary)/")

    val FILE_EXTENSIONS = setOf(
        "zip", "7z", "rar", "tar", "gz", "tgz", "xz", "bz2", "iso", "img", "dmg", "exe", "msi", "apk", "deb",
        "mp4", "mkv", "webm", "avi", "mov", "m4v", "mp3", "flac", "wav", "ogg", "opus", "m4a", "aac",
        "pdf", "epub", "cbz", "cbr",
    )

    private const val BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

    /** Percent-decoding that keeps `+` literal (like decodeURIComponent). Malformed input comes back unchanged. */
    private fun safeDecode(s: String): String = try {
        URLDecoder.decode(s.replace("+", "%2B"), "UTF-8")
    } catch (e: IllegalArgumentException) {
        s
    }

    private fun base32ToHex(s: String): String? {
        val bits = StringBuilder()
        for (ch in s.uppercase()) {
            val v = BASE32.indexOf(ch)
            if (v < 0) return null
            bits.append(v.toString(2).padStart(5, '0'))
        }
        val hex = StringBuilder()
        var i = 0
        while (i + 8 <= bits.length) {
            hex.append(bits.substring(i, i + 8).toInt(2).toString(16).padStart(2, '0'))
            i += 8
        }
        return if (hex.length == 40) hex.toString() else null
    }

    private fun btihToHex(raw: String): String? = when {
        Regex("^[0-9a-f]{40}$", I).matches(raw) -> raw.lowercase()
        raw.length == 32 -> base32ToHex(raw)
        else -> null
    }

    private fun magnetName(magnet: String): String? {
        val q = magnet.substring(magnet.indexOf('?') + 1)
        for (part in q.split('&')) {
            val eq = part.indexOf('=')
            if (eq < 0 || part.substring(0, eq).lowercase() != "dn") continue
            val v = safeDecode(part.substring(eq + 1).replace('+', ' ')).trim()
            return v.ifEmpty { null }
        }
        return null
    }

    private fun lastSegment(uri: String): String {
        val noQuery = uri.split('?', '#')[0]
        val afterScheme = noQuery.replace(Regex("^[a-z][a-z0-9+.-]*://", I), "")
        val slash = afterScheme.lastIndexOf('/')
        return if (slash < 0) "" else safeDecode(afterScheme.substring(slash + 1))
    }

    private fun extensionOf(segment: String): String {
        val dot = segment.lastIndexOf('.')
        return if (dot < 0) "" else segment.substring(dot + 1).lowercase()
    }

    private fun none() = ShareClass(ShareKind.NONE, null, null, null)

    fun classify(text: String?, mime: String?): ShareClass {
        val t = (text ?: "").trim()
        if (t.isEmpty()) return none()
        val type = (mime ?: "").substringBefore(';').trim().lowercase()

        val magnet = MAGNET.find(t)?.value
        if (magnet != null) {
            val raw = BTIH.find(magnet.substring(magnet.indexOf('?')))?.groupValues?.get(1)
            val hash = raw?.let { btihToHex(it) }
            if (hash != null) return ShareClass(ShareKind.MAGNET, magnet, magnetName(magnet), hash)
        }

        val torrentUrl = TORRENT_URL.find(t)?.value
        if (torrentUrl != null) {
            val source = torrentUrl.replace(TRAILING, "")
            val name = lastSegment(source).replace(Regex("\\.torrent$", I), "").ifEmpty { null }
            return ShareClass(ShareKind.TORRENT_FILE, source, name, null)
        }

        val local = LOCAL_URI.find(t)?.value
        if (local != null && t.startsWith(local)) {
            val seg = lastSegment(local)
            val isTorrent = Regex("\\.torrent$", I).containsMatchIn(local.split('?', '#')[0]) || TORRENT_MIME.matches(type)
            if (isTorrent) {
                val name = if (Regex("\\.torrent$", I).containsMatchIn(seg)) seg.replace(Regex("\\.torrent$", I), "") else null
                return ShareClass(ShareKind.TORRENT_FILE, local, name, null)
            }
            return none()
        }

        val url = WEB_URL.find(t)?.value?.replace(TRAILING, "") ?: return none()
        if (TORRENT_MIME.matches(type)) return ShareClass(ShareKind.TORRENT_FILE, url, null, null)
        if (PAGE_MIME.matches(type)) return ShareClass(ShareKind.WEB_PAGE, url, null, null)
        val seg = lastSegment(url)
        val known = FILE_EXTENSIONS.contains(extensionOf(seg))
        if (TYPED_MIME.containsMatchIn(type)) return ShareClass(ShareKind.FILE_LINK, url, if (known) seg else null, null)
        if (known) return ShareClass(ShareKind.FILE_LINK, url, seg, null)
        return ShareClass(ShareKind.WEB_PAGE, url, null, null)
    }

    /**
     * A link that came through "Open with" (the browser alias): the link is the whole address, not text to search, so it is
     * judged stricter than a share. A magnet in the query is not a magnet, and `?f=a.torrent` or `?f=a.zip` is a page:
     * only the path says what the link is. A type or a file name a download manager sent with it counts as a file.
     * Never returns [ShareKind.MAGNET] or [ShareKind.NONE].
     */
    fun classifyWebLink(url: String, mime: String?, fileName: String?): ShareClass {
        val link = url.trim()
        val type = (mime ?: "").substringBefore(';').trim().lowercase()
        val seg = lastSegment(link)
        val torrentExt = Regex("\\.torrent$", I)
        fun torrent(name: String?) = ShareClass(ShareKind.TORRENT_FILE, link, name?.replace(torrentExt, "")?.ifEmpty { null }, null)
        if (TORRENT_MIME.matches(type) || torrentExt.containsMatchIn(seg)) return torrent(if (torrentExt.containsMatchIn(seg)) seg else null)
        if (PAGE_MIME.matches(type)) return ShareClass(ShareKind.WEB_PAGE, link, null, null)
        val named = (fileName ?: "").replace('\\', '/').substringAfterLast('/').trim()
        if (torrentExt.containsMatchIn(named)) return torrent(named)
        val known = FILE_EXTENSIONS.contains(extensionOf(seg))
        if (known) return ShareClass(ShareKind.FILE_LINK, link, seg, null)
        if (TYPED_MIME.containsMatchIn(type) || named.isNotEmpty()) return ShareClass(ShareKind.FILE_LINK, link, named.ifEmpty { null }, null)
        return ShareClass(ShareKind.WEB_PAGE, link, null, null)
    }

    /**
     * Issue #162: a hand-off can carry the link in more than one place, and some places can hold something that is not a
     * link (a content:// file next to the URL text, a blank subject). Classifies each candidate in order and keeps the
     * first one that is a magnet, torrent, file link or page. All blank or link-free gives NONE.
     */
    fun classifyFirst(candidates: List<String?>, mime: String?): ShareClass {
        for (c in candidates) {
            val got = classify(c, mime)
            if (got.kind != ShareKind.NONE) return got
        }
        return none()
    }

    /**
     * What a hand-off looked like, for the "Copy details" button and the log (issue #162): the action, the type, the
     * data's scheme, and each extra's name with its value's type. Never a value, so no link or cookie is copied.
     */
    fun describeHandOff(action: String?, type: String?, dataScheme: String?, extras: List<Pair<String, String>>, clipItems: List<String>): String {
        val ex = if (extras.isEmpty()) "none" else extras.joinToString(", ") { "${it.first}: ${it.second}" }
        val clip = if (clipItems.isEmpty()) "none" else clipItems.joinToString(", ")
        return listOf(
            "action: ${action ?: "none"}",
            "type: ${type ?: "none"}",
            "data: ${dataScheme ?: "none"}",
            "extras: $ex",
            "clip: $clip",
        ).joinToString("\n")
    }

    /**
     * A download a browser handed over by name (issue #89). Kiwi and its forks send
     * VIEW <url> with no type and the name in `com.android.extra.filename`, so `/dl?id=5` would read as a web page.
     * The name wins only when the link has none; only its last path segment is used. Magnets are left alone.
     */
    fun withHandOffName(c: ShareClass, fileName: String?): ShareClass {
        val name = (fileName ?: "").replace('\\', '/').substringAfterLast('/').trim()
        if (name.isEmpty() || c.source == null) return c
        if (c.kind != ShareKind.WEB_PAGE && c.kind != ShareKind.FILE_LINK) return c
        if (c.kind == ShareKind.FILE_LINK && c.name != null) return c
        if (Regex("\\.torrent$", I).containsMatchIn(name)) {
            return ShareClass(ShareKind.TORRENT_FILE, c.source, name.replace(Regex("\\.torrent$", I), "").ifEmpty { null }, null)
        }
        return ShareClass(ShareKind.FILE_LINK, c.source, name, null)
    }
}
