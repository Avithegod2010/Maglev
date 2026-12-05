package com.maglev.engine.share

/**
 * Pure JVM twin of the finder in `utils/linkBatch.ts`: which links a block of text holds, as keys. Same pattern, same
 * trimming, same keys, same order. `LinkFinderTest` runs both against `utils/linkBatch.fixture.json`.
 * "Two or more links" in a share always means two or more distinct keys. No android.* imports.
 */
object LinkFinder {
    private val I = setOf(RegexOption.IGNORE_CASE)
    private val FINDER = Regex("magnet:\\?[^\\s\"'<>]+|(?:https?|ftp|file|content)://[^\\s\"'<>]+|intent:[^\\s\"'<>]+", I)
    private val HEX_HASH = Regex("^[0-9a-f]{40}$", I)
    private val BASE32_HASH = Regex("^[a-z2-7]{32}$", I)
    private val HTTP_URL = Regex("^(https?)://([^\\s/?#]+)([^\\s?#]*)(\\?[^\\s#]*)?(#\\S*)?$", I)
    private val KEY_PARTS = Regex("^https?://([^/?#]+)([^?#]*)(\\?[^#]*)?", I)
    private val BTIH = Regex("urn:btih:([a-z0-9]+)", I)
    private val SHARE_HOSTS = Regex("^(?:(?:www|m|mobile)\\.)?(?:youtube\\.com|youtu\\.be|x\\.com|twitter\\.com|instagram\\.com|reddit\\.com|facebook\\.com|tiktok\\.com)$", I)
    private val SHARE_PARAMS = Regex("^(?:s|si|t|feature|ref|ref_src|ref_url|pp)$", I)
    private val ANY_TRACKING = Regex("^(?:utm_.*|fbclid|igsh|igshid)$", I)
    private const val BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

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

    private fun hashOf(raw: String, bare: Boolean = false): String? = when {
        HEX_HASH.matches(raw) -> raw.lowercase()
        BASE32_HASH.matches(raw) && (!bare || raw.any { it in '2'..'7' }) -> base32ToHex(raw)
        else -> null
    }

    /** Counts once and trims by index, so a link followed by thousands of `)` stays linear. */
    private fun trimLink(raw: String): String {
        var opens = 0
        var closes = 0
        for (ch in raw) {
            if (ch == '(') opens++ else if (ch == ')') closes++
        }
        var end = raw.length
        while (end > 0) {
            val last = raw[end - 1]
            if (last in ".,;:!?'\"]}") {
                end--
            } else if (last == ')' && closes > opens) {
                closes--
                end--
            } else {
                break
            }
        }
        return raw.substring(0, end)
    }

    /**
     * Twin of `batchKey` in linkBatch.ts: the share-tracking parameters and the www/m/mobile prefix go only on the video
     * and social hosts. Elsewhere m.example.com may be another server with other files.
     */
    internal fun batchKey(url: String): String {
        val m = KEY_PARTS.find(url.trim()) ?: return ""
        val shareHost = SHARE_HOSTS.matches(m.groupValues[1])
        var host = m.groupValues[1].lowercase()
        if (shareHost) host = host.replace(Regex("^(www|m|mobile)\\."), "")
        var path = if (m.groupValues[2] == "/") "" else m.groupValues[2].trimEnd('/')
        val params = m.groupValues[3].removePrefix("?").split('&').filter { it.isNotEmpty() }.toMutableList()
        if (host == "twitter.com") host = "x.com"
        if (host == "youtu.be") {
            params.add(0, "v=" + path.removePrefix("/"))
            host = "youtube.com"
            path = "/watch"
        }
        val kept = params.filter { p ->
            val name = p.substringBefore('=')
            !ANY_TRACKING.matches(name) && !(shareHost && SHARE_PARAMS.matches(name))
        }.sortedBy { it.substringBefore('=') } // stable: repeated names keep their order, a server may read the first
        return host + path + (if (kept.isEmpty()) "" else "?" + kept.joinToString("&"))
    }

    /** The first `xt` holding a btih, read after decoding, so `xt=urn%3Abtih%3A...` counts as the add screen counts it. */
    private fun magnetHash(magnet: String): String? {
        for (part in magnet.substring(magnet.indexOf('?') + 1).split('&')) {
            val eq = part.indexOf('=')
            if (eq < 0 || !part.substring(0, eq).equals("xt", ignoreCase = true)) continue
            val value = try {
                java.net.URLDecoder.decode(part.substring(eq + 1), "UTF-8")
            } catch (_: IllegalArgumentException) {
                part.substring(eq + 1)
            }
            val hash = BTIH.matchEntire(value)?.groupValues?.get(1)?.let { hashOf(it) }
            if (hash != null) return hash
        }
        return null
    }

    private fun keyOf(raw: String): String? {
        val url = trimLink(raw)
        if (url.startsWith("magnet:", ignoreCase = true)) {
            return magnetHash(url)?.let { "btih:$it" }
        }
        if (Regex("^(?:ftp|file|content|intent):", I).containsMatchIn(url)) return url.lowercase()
        val m = HTTP_URL.find(url) ?: return null
        val authority = m.groupValues[2]
        val host = if (authority.contains('@')) authority.substring(authority.lastIndexOf('@') + 1) else authority
        if (host.isEmpty() || host.startsWith(":")) return null
        return batchKey(url)
    }

    /** The keys of every link in [text], in order, each key once. */
    fun keys(text: String?): List<String> {
        val out = LinkedHashSet<String>()
        for (line in (text ?: "").split(Regex("\r\n|\r|\n"))) {
            val bare = hashOf(line.trim(), true)
            if (bare != null) {
                out.add("btih:$bare")
                continue
            }
            for (m in FINDER.findAll(line)) keyOf(m.value)?.let { out.add(it) }
        }
        return out.toList()
    }

    /** How many different links [text] holds. */
    fun countLinks(text: String?): Int = keys(text).size
}
