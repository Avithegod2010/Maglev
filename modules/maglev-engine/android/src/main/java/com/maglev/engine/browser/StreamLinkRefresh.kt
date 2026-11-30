package com.maglev.engine.browser

import com.maglev.engine.util.Json
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

/**
 * Re-reads the page a found stream came from and finds a fresh link to the same playlist.
 *
 * Some hosts sign the playlist link when they serve the player page and tie the signature to the User-Agent that
 * asked for the page. When none of the WebView's UAs gets the link accepted, the app reads the page once itself with
 * one known UA and uses the link that page hands out, together with that same UA. No host is named here: the link is
 * recognised by its path alone. Taking the page-read-and-unpack idea from a contributor's host-specific version.
 */
object StreamLinkRefresh {
    private const val CONNECT_MS = 10_000
    /** The page is often slow to build its player script, so the read gets longer than a probe. */
    const val MIN_READ_MS = 10_000
    private const val MAX_BYTES = 2 * 1024 * 1024
    private const val MAX_REDIRECTS = 3
    private const val MAX_IFRAMES = 3

    private val urlRe = Regex("""https?://[^\s"'<>\\()]+""", RegexOption.IGNORE_CASE)

    /** Reads [frameUrl] with [userAgent] and returns a link with [foundUrl]'s path, or a failure envelope. */
    fun resolve(frameUrl: String, foundUrl: String, userAgent: String, cookie: String?, referer: String?, timeoutMs: Long): Map<String, Any?> {
        val readMs = maxOf(timeoutMs, MIN_READ_MS.toLong()).toInt()
        val html = try {
            fetch(frameUrl, userAgent, cookie, referer, readMs)
        } catch (e: IllegalArgumentException) {
            return Json.failure("INVALID_SOURCE", "That page address isn't one Maglev can read.")
        } catch (e: java.net.SocketTimeoutException) {
            return Json.failure("NETWORK", "The page took too long to answer.")
        } catch (e: Exception) {
            return Json.failure("NETWORK", "Couldn't read the page.")
        }
        findFresh(foundUrl, html)?.let { return linkedMapOf("ok" to true, "url" to it, "userAgent" to userAgent) }
        // The referer is often the outer page and the player an iframe of it: read those too, a few at most.
        for (src in iframeSources(html, frameUrl).take(MAX_IFRAMES)) {
            val inner = try {
                fetch(src, userAgent, if (RegistrableHost.same(hostOf(src), hostOf(frameUrl))) cookie else null, frameUrl, readMs)
            } catch (e: Exception) {
                continue
            }
            findFresh(foundUrl, inner)?.let { return linkedMapOf("ok" to true, "url" to it, "userAgent" to userAgent) }
        }
        return Json.failure("NOT_FOUND", "The page doesn't hold a new link for this stream.")
    }

    private val iframeRe = Regex("""<iframe[^>]+?src\s*=\s*["']([^"']+)["']""", RegexOption.IGNORE_CASE)

    /** Absolute http(s) addresses of the iframes in [html] on the same site as [base]. */
    fun iframeSources(html: String, base: String): List<String> {
        val baseUrl = try { URL(base) } catch (_: Exception) { return emptyList() }
        return iframeRe.findAll(html).mapNotNull { m ->
            try {
                val u = URL(baseUrl, unescape(m.groupValues[1]).trim())
                if ((u.protocol == "http" || u.protocol == "https") && RegistrableHost.same(u.host, baseUrl.host)) u.toString() else null
            } catch (_: Exception) { null }
        }.distinct().toList()
    }

    /** A link in [page] (or in a script it packs) whose path equals [foundUrl]'s, preferring a changed one on the same host. */
    fun findFresh(foundUrl: String, page: String): String? {
        val path = pathOf(foundUrl) ?: return null
        val host = hostOf(foundUrl)
        val texts = ArrayList<String>()
        texts.add(page)
        texts.addAll(PackedScript.unpackAll(page))
        val seen = LinkedHashSet<String>()
        for (t in texts) {
            for (m in urlRe.findAll(unescape(t))) {
                val u = m.value.trimEnd('.', ',', ';', ')')
                if (pathOf(u) == path) seen.add(u)
            }
        }
        val fresh = seen.filter { it != foundUrl }
        return fresh.firstOrNull { hostOf(it) == host } ?: fresh.firstOrNull() ?: seen.firstOrNull()
    }

    private fun unescape(s: String): String =
        s.replace("\\/", "/").replace("\\u002F", "/", ignoreCase = true).replace("\\u0026", "&", ignoreCase = true)
            .replace("&amp;", "&")

    private fun pathOf(url: String): String? = try { URI(url).rawPath?.takeIf { it.isNotEmpty() } } catch (_: Exception) { null }
    private fun hostOf(url: String): String? = try { URI(url).host?.lowercase() } catch (_: Exception) { null }

    private fun fetch(start: String, ua: String, cookie: String?, referer: String?, readMs: Int): String {
        var url = start
        for (hop in 0..MAX_REDIRECTS) {
            val u = URL(url)
            require(u.protocol == "http" || u.protocol == "https")
            // A page address that points at the local network is never read.
            require(!LocalHost.isLanHost(u.host))
            val conn = u.openConnection() as HttpURLConnection
            try {
                conn.connectTimeout = CONNECT_MS
                conn.readTimeout = readMs
                conn.instanceFollowRedirects = false
                conn.setRequestProperty("User-Agent", ua)
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,*/*;q=0.8")
                if (!referer.isNullOrBlank()) conn.setRequestProperty("Referer", referer)
                if (!cookie.isNullOrBlank()) conn.setRequestProperty("Cookie", cookie)
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location") ?: throw IllegalStateException("redirect without target")
                    url = URL(u, loc).toString()
                    continue
                }
                if (code !in 200..299) throw IllegalStateException("status $code")
                val out = ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                conn.inputStream.use { input ->
                    while (out.size() < MAX_BYTES) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                    }
                }
                return out.toString(Charsets.UTF_8.name())
            } finally {
                conn.disconnect()
            }
        }
        throw IllegalStateException("too many redirects")
    }
}

/**
 * Unpacks scripts made by the common Dean Edwards packer: `eval(function(p,a,c,k,e,d){...}('payload',base,count,'w|o|r|d|s'.split('|'),0,{}))`.
 * The payload is the real script with every word swapped for its index in the word list, written in base [a].
 */
object PackedScript {
    private val packedRe = Regex(
        """\}\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\.split\('\|'\)""",
        RegexOption.DOT_MATCHES_ALL,
    )
    private val wordRe = Regex("""\b\w+\b""")

    /** Every packed script found in [text], unpacked. Never throws. */
    fun unpackAll(text: String): List<String> {
        val out = ArrayList<String>()
        for (m in packedRe.findAll(text)) {
            val base = m.groupValues[2].toIntOrNull() ?: continue
            val count = m.groupValues[3].toIntOrNull() ?: continue
            if (base !in 2..95 || count !in 0..200_000) continue
            val words = unescapeJs(m.groupValues[4]).split('|')
            out.add(unpack(unescapeJs(m.groupValues[1]), base, count, words))
        }
        return out
    }

    /** Index in the packer's alphabet: digits, then lowercase, then (from 36 up) the characters from code 65 on. */
    private fun encode(n: Int, base: Int): String {
        val head = if (n < base) "" else encode(n / base, base)
        val c = n % base
        return head + if (c > 35) (c + 29).toChar().toString() else c.toString(36)
    }

    fun unpack(payload: String, base: Int, count: Int, words: List<String>): String {
        val dict = HashMap<String, String>(count * 2)
        for (i in 0 until minOf(count, words.size)) {
            val w = words[i]
            dict[encode(i, base)] = if (w.isEmpty()) encode(i, base) else w
        }
        return wordRe.replace(payload) { dict[it.value] ?: it.value }
    }

    private fun unescapeJs(s: String): String {
        if (!s.contains('\\')) return s
        val sb = StringBuilder(s.length)
        var i = 0
        while (i < s.length) {
            val ch = s[i]
            if (ch == '\\' && i + 1 < s.length) {
                val n = s[i + 1]
                sb.append(when (n) { 'n' -> '\n'; 't' -> '\t'; 'r' -> '\r'; else -> n })
                i += 2
            } else {
                sb.append(ch)
                i++
            }
        }
        return sb.toString()
    }
}
