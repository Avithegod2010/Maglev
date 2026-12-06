package com.maglev.engine.browser

import java.security.MessageDigest

/** One file the page loads or links to (`FoundItem`). */
data class FoundItem(
    val id: String,
    val url: String,
    val kind: String,
    val mime: String?,
    val ext: String?,
    val name: String,
    val size: Long?,
    val width: Int?,
    val height: Int?,
    val source: String,
    val stream: String?,
    val pageUrl: String,
    val pageTitle: String,
    /** Referer header of the intercepted network request (e.g. an embedded player iframe), when captured. */
    val referer: String? = null,
    /** User-Agent header of the intercepted network request (or the active WebView UA), when captured. */
    val userAgent: String? = null,
    /**
     * Every User-Agent worth trying for this item, best first, at most [FoundClassifier.MAX_USER_AGENTS]. The first is
     * [userAgent]. Some hosts bind a playlist token to the exact UA that loaded the player, and the UA on the playlist
     * request is not always that one, so the app tries them in turn.
     */
    val userAgents: List<String> = emptyList(),
    /** Installer types get a warning in the UI. Not part of the JS shape: the UI derives it from [ext]. */
    val installer: Boolean = false,
) {
    fun toMap(): Map<String, Any?> = linkedMapOf(
        "id" to id, "url" to url, "kind" to kind, "mime" to mime, "ext" to ext, "name" to name,
        "size" to size?.toDouble(), "width" to width, "height" to height, "source" to source, "stream" to stream,
        "pageUrl" to pageUrl, "pageTitle" to pageTitle, "referer" to referer, "userAgent" to userAgent, "userAgents" to userAgents,
    )
}

/** What an extension means: the kind, an optional stream type and the installer flag. */
data class Classified(val kind: String, val ext: String?, val stream: String?, val installer: Boolean)

/**
 * Turns URLs into kinds. Pure Kotlin, no Android classes.
 */
object FoundClassifier {
    private val video = setOf("mp4", "m4v", "webm", "mkv", "mov", "avi", "ts")
    private val audio = setOf("mp3", "m4a", "aac", "flac", "ogg", "opus", "wav")
    private val image = setOf("jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "svg")
    private val document = setOf(
        "pdf", "epub", "mobi", "djvu", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
        "odt", "ods", "odp", "txt", "rtf", "csv", "md",
    )
    private val other = setOf(
        "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso", "apk", "exe", "dmg", "torrent",
        "srt", "vtt", "ass", "msi", "bat", "cmd", "scr",
    )
    /** Installers and scripts: shown as `other` with a warning. */
    val installers = setOf("apk", "exe", "msi", "dmg", "bat", "cmd", "scr")

    const val MAX_ITEMS = 500

    private val urlRe = Regex("^(https?)://([^/?#]*)([^?#]*)(\\?[^#]*)?(#.*)?$", RegexOption.IGNORE_CASE)
    private val dropParams = setOf("range", "bytes")

    /**
     * The normalized form used for dedupe: lowercase scheme and host, no fragment, no `range`/`bytes` query
     * parameters (other query parameters stay, in order). Null for anything that isn't http or https
     * (so `blob:` and `data:` are skipped).
     */
    fun normalize(url: String?): String? {
        val m = urlRe.matchEntire(url?.trim() ?: return null) ?: return null
        val scheme = m.groupValues[1].lowercase()
        val authority = m.groupValues[2]
        if (authority.isEmpty()) return null
        val at = authority.lastIndexOf('@')
        val userinfo = if (at >= 0) authority.substring(0, at + 1) else ""
        val hostPort = authority.substring(at + 1).lowercase()
        if (hostPort.isEmpty()) return null
        val path = m.groupValues[3].ifEmpty { "/" }
        val query = m.groupValues[4].removePrefix("?")
        val kept = if (query.isEmpty()) emptyList() else query.split('&').filter { part ->
            part.isNotEmpty() && part.substringBefore('=').lowercase() !in dropParams
        }
        val q = if (kept.isEmpty()) "" else "?" + kept.joinToString("&")
        return "$scheme://$userinfo$hostPort$path$q"
    }

    /** A stable id for a normalized URL: the first 16 hex digits of its SHA-256. */
    fun idOf(normalized: String): String {
        val d = MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray(Charsets.UTF_8))
        return d.take(8).joinToString("") { "%02x".format(it) }
    }

    /** The lowercase extension of the last path segment ("tar.gz" gives "gz"), or null. */
    fun extensionOf(url: String): String? {
        val path = pathOf(url)
        val seg = path.substringAfterLast('/')
        val dot = seg.lastIndexOf('.')
        if (dot < 0 || dot == seg.length - 1) return null
        val ext = seg.substring(dot + 1).lowercase()
        return if (ext.length in 1..7 && ext.all { it.isLetterOrDigit() }) ext else null
    }

    private fun pathOf(url: String): String {
        val m = urlRe.matchEntire(url.trim())
        return m?.groupValues?.get(3) ?: url.substringBefore('#').substringBefore('?')
    }

    /** The file name: the last path segment, percent-decoded, or the host when the path is empty. */
    fun nameOf(url: String): String {
        val m = urlRe.matchEntire(url.trim())
        val seg = pathOf(url).trimEnd('/').substringAfterLast('/')
        val decoded = percentDecode(seg)
        if (decoded.isNotEmpty()) return decoded
        return m?.groupValues?.get(2)?.substringAfterLast('@')?.substringBefore(':') ?: url
    }

    private fun percentDecode(s: String): String {
        if (!s.contains('%')) return s
        val out = java.io.ByteArrayOutputStream()
        var i = 0
        val bytes = s.toByteArray(Charsets.UTF_8)
        while (i < bytes.size) {
            val b = bytes[i].toInt()
            if (b == '%'.code && i + 2 < bytes.size) {
                val hi = Character.digit(bytes[i + 1].toInt().toChar(), 16)
                val lo = Character.digit(bytes[i + 2].toInt().toChar(), 16)
                if (hi >= 0 && lo >= 0) {
                    out.write(hi * 16 + lo)
                    i += 3
                    continue
                }
            }
            out.write(b)
            i++
        }
        return out.toString(Charsets.UTF_8.name())
    }

    private fun byExtension(ext: String?): Classified? {
        if (ext == null) return null
        return when (ext) {
            "m3u8" -> Classified("video", ext, "hls", false)
            "mpd" -> Classified("video", ext, "dash", false)
            in video -> Classified("video", ext, null, false)
            in audio -> Classified("audio", ext, null, false)
            in image -> Classified("image", ext, null, false)
            in document -> Classified("document", ext, null, false)
            in other -> Classified("other", ext, null, ext in installers)
            else -> null
        }
    }

    /**
     * A request the WebView made. Video, audio and streams only: images are not taken from
     * the network. `.ts` counts only when no HLS playlist has been seen on this page ([hlsSeen]), because then it is a
     * segment. When the path has no known extension, an `Accept` that names video/ or audio/ on a ranged request
     * decides ([accept], [hasRange]).
     */
    fun classifyNetwork(url: String, accept: String? = null, hasRange: Boolean = false, hlsSeen: Boolean = false): Classified? {
        if (normalize(url) == null) return null
        val ext = extensionOf(url)
        val c = byExtension(ext)
        if (c != null) {
            if (c.kind != "video" && c.kind != "audio") return null
            if (ext == "ts" && hlsSeen) return null
            return c
        }
        if (hasRange && accept != null) {
            val a = accept.trim().lowercase()
            if (a.startsWith("video/")) return Classified("video", ext, null, false)
            if (a.startsWith("audio/")) return Classified("audio", ext, null, false)
        }
        return null
    }

    private val hlsMimes = setOf("application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl", "audio/x-mpegurl")

    /**
     * A response the page's own player fetched, judged by its `Content-Type` instead of its address. Players on
     * streaming sites load playlists from addresses ending in `.txt`, `.jpg` or nothing at all, but the server still
     * names the type honestly. Only HLS and DASH playlists count: the engine reads a playlist by its content, so the
     * fake extension doesn't matter, and the item takes the playlist's real one.
     */
    fun classifyByMime(url: String, mime: String?): Classified? {
        if (normalize(url) == null) return null
        val m = mime?.substringBefore(';')?.trim()?.lowercase() ?: return null
        return when (m) {
            in hlsMimes -> Classified("video", "m3u8", "hls", false)
            "application/dash+xml" -> Classified("video", "mpd", "dash", false)
            else -> null
        }
    }

    /**
     * The address without its query: scheme, lowercase host and path. Two playlist hits that differ only in a
     * rotating token are the same stream.
     */
    fun streamKey(url: String): String? = normalize(url)?.substringBefore('?')

    /** [url] with its query and fragment cut off, for logs: tokens in playlist links are credentials. */
    fun forLog(url: String?): String = url?.substringBefore('#')?.substringBefore('?').orEmpty()

    /**
     * A URL the page scan found. [hint] is the kind the tag implies (`video`, `audio`, `image`);
     * with a hint an unknown extension still gives that kind. Without one (an `<a href>`) only known extensions count.
     */
    fun classifyPage(url: String, hint: String? = null): Classified? {
        if (normalize(url) == null) return null
        val ext = extensionOf(url)
        val c = byExtension(ext)
        if (c != null) return c
        return if (hint == "video" || hint == "audio" || hint == "image") Classified(hint, ext, null, false) else null
    }

    private fun httpHeaderUrl(raw: String?): String? {
        val trimmed = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return if (trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true)) {
            trimmed
        } else {
            null
        }
    }

    /** Builds an item, or null when the URL is not http(s) or not classifiable for [source]. */
    fun item(
        url: String,
        c: Classified,
        source: String,
        pageUrl: String,
        pageTitle: String,
        mime: String? = null,
        size: Long? = null,
        width: Int? = null,
        height: Int? = null,
        referer: String? = null,
        userAgent: String? = null,
    ): FoundItem? {
        val n = normalize(url) ?: return null
        return FoundItem(
            id = idOf(n), url = n, kind = c.kind, mime = mime, ext = c.ext, name = nameOf(n),
            size = size, width = width, height = height, source = source, stream = c.stream,
            pageUrl = pageUrl, pageTitle = pageTitle,
            referer = httpHeaderUrl(referer),
            userAgent = userAgent?.trim()?.takeIf { it.isNotEmpty() },
            userAgents = listOfNotNull(userAgent?.trim()?.takeIf { it.isNotEmpty() }),
            installer = c.installer,
        )
    }

    const val MAX_USER_AGENTS = 3

    /**
     * Orders the candidates: the frame's own `navigator.userAgent` first (the UA the page was served to), then the
     * UAs seen on the item's requests in the order they arrived, then the WebView setting. Deduped, capped.
     */
    fun orderUserAgents(requestUas: List<String>, frameUa: String?, settingsUa: String?): List<String> =
        (listOfNotNull(frameUa) + requestUas + listOfNotNull(settingsUa))
            .map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(MAX_USER_AGENTS)
}

/**
 * Per page load: dedupes by id, keeps the newest [FoundClassifier.MAX_ITEMS], and hands out only items not yet sent.
 * Thread-safe (network callbacks arrive on WebView's threads, the page scan on the main thread).
 */
class FoundTracker(private val cap: Int = FoundClassifier.MAX_ITEMS) {
    private val items = LinkedHashMap<String, FoundItem>()
    private val pending = ArrayList<FoundItem>()
    // UAs seen on each item's own requests, in arrival order. The item's candidate list is built from these.
    private val requestUas = HashMap<String, List<String>>()
    private var frameUa: String? = null
    private var settingsUa: String? = null

    private fun candidates(id: String) = FoundClassifier.orderUserAgents(requestUas[id].orEmpty(), frameUa, settingsUa)

    /** Records the page's own UA and the WebView setting UA. Items already held pick them up and are queued again. */
    @Synchronized
    fun setPageUserAgents(frame: String?, settings: String?): Boolean {
        val f = frame?.trim()?.takeIf { it.isNotEmpty() } ?: frameUa
        val s = settings?.trim()?.takeIf { it.isNotEmpty() } ?: settingsUa
        if (f == frameUa && s == settingsUa) return false
        frameUa = f
        settingsUa = s
        var changed = false
        for ((id, prev) in items.entries.toList()) {
            val list = candidates(id)
            if (list == prev.userAgents) continue
            val merged = prev.copy(userAgent = list.firstOrNull() ?: prev.userAgent, userAgents = list)
            items[id] = merged
            pending.removeAll { it.id == id }
            pending.add(merged)
            changed = true
        }
        return changed
    }

    /**
     * Adds [item] unless its id is already known. When a known item lacks `referer` or `userAgent` (for example from
     * an earlier page scan) and the new hit brings them, merges them into the stored entry and queues it for flush.
     */
    @Synchronized
    fun add(item: FoundItem): Boolean {
        val prev = items[item.id]
        if (prev != null) {
            // A response that proved this address is a playlist (an earlier hit took it for a file by its address)
            // turns the entry into a stream, so it lands under Video and opens the stream sheet.
            val promote = item.stream != null && prev.stream == null
            val nextReferer = prev.referer ?: item.referer
            val seen = requestUas[item.id].orEmpty()
            requestUas[item.id] = (seen + item.userAgents).distinct().take(FoundClassifier.MAX_USER_AGENTS)
            val list = candidates(item.id)
            val nextUserAgent = list.firstOrNull() ?: prev.userAgent ?: item.userAgent
            if (!promote && nextReferer == prev.referer && list == prev.userAgents && nextUserAgent == prev.userAgent) return false
            val base = if (promote) prev.copy(kind = item.kind, ext = item.ext, stream = item.stream, mime = item.mime ?: prev.mime, source = item.source) else prev
            val merged = base.copy(referer = nextReferer, userAgent = nextUserAgent, userAgents = list)
            items[item.id] = merged
            pending.removeAll { it.id == item.id }
            pending.add(merged)
            return true
        }
        requestUas[item.id] = item.userAgents
        val list = candidates(item.id)
        val stored = if (list.isEmpty()) item else item.copy(userAgent = list.first(), userAgents = list)
        items[item.id] = stored
        pending.add(stored)
        while (items.size > cap) {
            val oldest = items.keys.iterator().next()
            items.remove(oldest)
            requestUas.remove(oldest)
            pending.removeAll { it.id == oldest }
        }
        return true
    }

    /** The items added since the last call, oldest first. */
    @Synchronized
    fun drain(): List<FoundItem> {
        if (pending.isEmpty()) return emptyList()
        val out = ArrayList(pending)
        pending.clear()
        return out
    }

    @Synchronized
    fun size(): Int = items.size

    /** Every item held, oldest first (the pull request build's state dump). */
    @Synchronized
    fun snapshot(): List<FoundItem> = items.values.toList()

    @Synchronized
    fun clear() {
        items.clear()
        pending.clear()
        requestUas.clear()
    }
}

/** What a page request carried, kept so a playlist found later by its type gets the request's real headers. */
data class SeenHeaders(val referer: String?, val userAgent: String?)

/**
 * The headers of the last [cap] page requests that weren't classified, by normalized address. A playlist with a fake
 * extension is only recognised after its response arrives (by its type, in the page), and by then the request is
 * gone; this is where its Referer and User-Agent are looked up. Thread-safe: requests arrive on WebView's threads.
 */
class RecentRequestHeaders(private val cap: Int = 256) {
    private val map = object : LinkedHashMap<String, SeenHeaders>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, SeenHeaders>?) = size > cap
    }

    /** Kept even with no Referer: a request seen without one must not get one made up later. */
    @Synchronized
    fun put(url: String, referer: String?, userAgent: String?) {
        val key = FoundClassifier.normalize(url) ?: return
        map[key] = SeenHeaders(referer?.trim()?.takeIf { it.isNotEmpty() }, userAgent?.trim()?.takeIf { it.isNotEmpty() })
    }

    @Synchronized
    fun get(url: String): SeenHeaders? = FoundClassifier.normalize(url)?.let { map[it] }

    @Synchronized
    fun clear() = map.clear()
}

/**
 * Which playlists found by their type become items, per page load. A player asks for the same playlist again with a
 * fresh token every few seconds, and some fetch a new master each time you switch server, so: one item per address
 * (the query ignored), and at most [perHost] per host. Thread-safe.
 */
class StreamSniffGate(private val perHost: Int = MAX_PER_HOST) {
    private val keys = HashSet<String>()
    private val hosts = HashMap<String, Int>()

    @Synchronized
    fun admit(url: String): Boolean {
        val key = FoundClassifier.streamKey(url) ?: return false
        if (key in keys) return false
        val host = key.substringAfter("://").substringBefore('/')
        val n = hosts[host] ?: 0
        if (n >= perHost) return false
        keys.add(key)
        hosts[host] = n + 1
        return true
    }

    @Synchronized
    fun clear() {
        keys.clear()
        hosts.clear()
    }

    companion object {
        const val MAX_PER_HOST = 8
    }
}
