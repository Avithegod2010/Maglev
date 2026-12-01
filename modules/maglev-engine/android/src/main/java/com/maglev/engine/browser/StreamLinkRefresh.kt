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

    /**
     * Reads [frameUrl] with [userAgent] and returns a link with [foundUrl]'s path, or a failure envelope.
     * [cookie] belongs to [frameUrl]'s site. [referer] is the tab's page when [frameUrl] is a frame inside it.
     */
    fun resolve(frameUrl: String, foundUrl: String, userAgent: String, cookie: String?, referer: String?, timeoutMs: Long): Map<String, Any?> {
        val readMs = maxOf(timeoutMs, MIN_READ_MS.toLong()).toInt()
        // A cross-site playlist request carries only the player's origin as Referer (the browsers' default referrer
        // policy). That root address is the site's home page, not the player, so read the tab's page instead and look
        // for the player among its iframes.
        val outer = referer?.takeIf { it.isNotBlank() && originOnly(frameUrl) }
        val page = outer ?: frameUrl
        val sites = listOfNotNull(hostOf(frameUrl), hostOf(page))
        val html = try {
            fetch(page, userAgent, if (RegistrableHost.same(hostOf(page), hostOf(frameUrl))) cookie else null, if (outer != null) null else referer, readMs)
        } catch (e: IllegalArgumentException) {
            return Json.failure("INVALID_SOURCE", "That page address isn't one Maglev can read.")
        } catch (e: java.net.SocketTimeoutException) {
            return Json.failure("NETWORK", "The page took too long to answer.")
        } catch (e: Exception) {
            return Json.failure("NETWORK", "Couldn't read the page.")
        }
        findFresh(foundUrl, html)?.let { return linkedMapOf("ok" to true, "url" to it, "userAgent" to userAgent) }
        // The player is often an iframe of the page: read those too, a few at most, the player's own site first.
        for (src in iframeSources(html, page, sites).take(MAX_IFRAMES)) {
            val inner = try {
                fetch(src, userAgent, if (RegistrableHost.same(hostOf(src), hostOf(frameUrl))) cookie else null, page, readMs)
            } catch (e: Exception) {
                continue
            }
            findFresh(foundUrl, inner)?.let { return linkedMapOf("ok" to true, "url" to it, "userAgent" to userAgent) }
        }
        return Json.failure("NOT_FOUND", "The page doesn't hold a new link for this stream.")
    }

    private val iframeRe = Regex("""<iframe[^>]+?src\s*=\s*["']([^"']+)["']""", RegexOption.IGNORE_CASE)

    /**
     * Absolute http(s) addresses of the iframes in [html] whose site is one of [sites] (default: [base]'s), ordered
     * by [sites] so the player's own site comes first.
     */
    fun iframeSources(html: String, base: String, sites: List<String> = emptyList()): List<String> {
        val baseUrl = try { URL(base) } catch (_: Exception) { return emptyList() }
        val wanted = sites.ifEmpty { listOf(baseUrl.host) }
        return iframeRe.findAll(html).mapNotNull { m ->
            try {
                val u = URL(baseUrl, unescape(m.groupValues[1]).trim())
                val rank = wanted.indexOfFirst { RegistrableHost.same(u.host, it) }
                if ((u.protocol == "http" || u.protocol == "https") && rank >= 0) rank to u.toString() else null
            } catch (_: Exception) { null }
        }.toList().sortedBy { it.first }.map { it.second }.distinct()
    }

    /** True for an address with no path beyond "/" and no query, such as a Referer cut down to its origin. */
    fun originOnly(url: String): Boolean = try {
        val u = URI(url)
        u.host != null && (u.rawPath.isNullOrEmpty() || u.rawPath == "/") && u.rawQuery == null
    } catch (_: Exception) { false }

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
    // Only the short tail after the payload is matched with a regex. A regex over the quoted payload itself recurses
    // once per character in java.util.regex and overflows the stack on a real player script (tens of KB).
    private val argsRe = Regex("""\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'""")
    private const val SPLIT = ".split('|')"
    private val wordRe = Regex("""\b\w+\b""")

    /** Every packed script found in [text], unpacked. Never throws. */
    fun unpackAll(text: String): List<String> {
        val out = ArrayList<String>()
        var from = 0
        while (out.size < 8) {
            val start = text.indexOf("}('", from)
            if (start < 0) break
            from = start + 3
            val payloadEnd = quoteEnd(text, start + 3) ?: continue
            val args = argsRe.find(text, payloadEnd + 1)?.takeIf { it.range.first == payloadEnd + 1 } ?: continue
            val wordsStart = args.range.last + 1
            val wordsEnd = quoteEnd(text, wordsStart) ?: continue
            if (!text.startsWith(SPLIT, wordsEnd + 1)) continue
            val base = args.groupValues[1].toIntOrNull() ?: continue
            val count = args.groupValues[2].toIntOrNull() ?: continue
            if (base !in 2..95 || count !in 0..200_000) continue
            val words = unescapeJs(text.substring(wordsStart, wordsEnd)).split('|')
            out.add(unpack(unescapeJs(text.substring(start + 3, payloadEnd)), base, count, words))
            from = wordsEnd
        }
        return out
    }

    /** The index of the `'` that closes a single-quoted JS string whose body starts at [from], skipping `\` escapes. */
    private fun quoteEnd(s: String, from: Int): Int? {
        var i = from
        while (i < s.length) {
            when (s[i]) {
                '\\' -> i += 2
                '\'' -> return i
                else -> i++
            }
        }
        return null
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
