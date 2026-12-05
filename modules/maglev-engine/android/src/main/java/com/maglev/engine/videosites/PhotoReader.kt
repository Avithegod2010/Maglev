package com.maglev.engine.videosites

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Reads the photos of a post on a site where yt-dlp finds no video: X, Bluesky, Tumblr and Flickr. Each site has its own rule for full-size photos, from the site's own public data and never with an account,
 * a key or cookies; the page's preview picture (`og:image`) is used only where the site offers nothing better, and only
 * after yt-dlp said the post has no video, so a video's cover is never taken for a photo. Reddit (its public JSON
 * now needs an account), Imgur (its data needs a client id), Threads (a login wall) and Facebook and VK (sign-in) are
 * left out on purpose.
 *
 * The answer has the shape the read's `trim` gives (`title`, `extractor_key`, empty `formats`, `images` by place,
 * `video_items` for the videos among them), so the screens and the queue treat it like an Instagram post. Pinterest is
 * not here: yt-dlp already gives a photo pin's sizes, kept by `VideoSites.imagesOf`.
 */
object PhotoReader {
    private const val TIMEOUT_MS = 15_000
    private const val MAX_BYTES = 3 * 1024 * 1024
    private const val MAX_PHOTOS = 20
    private const val UA = "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"

    /** The sites this reads, by the name `videoHosts.json` gives them. */
    private val SITES = setOf("X", "Bluesky", "Tumblr", "Flickr")

    /** The site name for [url] when this reads it, else null. */
    fun siteOf(url: String): String? {
        val h = VideoHosts.hostOf(url) ?: return null
        val name = when {
            h == "x.com" || h.endsWith(".x.com") || h == "twitter.com" || h.endsWith(".twitter.com") -> "X"
            h == "bsky.app" || h.endsWith(".bsky.app") -> "Bluesky"
            h == "tumblr.com" || h.endsWith(".tumblr.com") -> "Tumblr"
            h == "flickr.com" || h.endsWith(".flickr.com") -> "Flickr"
            else -> null
        }
        return name?.takeIf { it in SITES }
    }

    /** True for a site whose posts can hold photos and videos together, read by place (a tweet). */
    fun mixes(url: String): Boolean = siteOf(url) == "X"

    /**
     * Lets a Stop or the time limit break a photo lookup: it disconnects the requests in flight (a blocked read then
     * fails at once) and makes the next request or body read refuse. [HttpURLConnection]'s own timeouts only bound
     * each wait for data, not the lookup as a whole.
     */
    class Stop(private val limitMs: Long = 45_000) {
        // The clock starts when the photo lookup does ([begin]), not when the read was made: yt-dlp may have run first.
        @Volatile private var deadline = Long.MAX_VALUE
        @Volatile private var stopped = false
        private val active = java.util.concurrent.ConcurrentHashMap.newKeySet<HttpURLConnection>()

        fun stop() {
            stopped = true
            for (c in active) try { c.disconnect() } catch (_: Throwable) { }
        }

        internal fun begin() {
            deadline = System.nanoTime() + limitMs * 1_000_000
        }

        internal fun over(): Boolean = stopped || System.nanoTime() > deadline

        internal fun track(c: HttpURLConnection) {
            active += c
            // A stop that landed before this connection was tracked must not leave it open.
            if (over()) c.disconnect()
        }

        internal fun untrack(c: HttpURLConnection) {
            active -= c
        }
    }

    /** The lookup running on this thread, so every request below honours its [Stop] without being passed it. */
    private val current = ThreadLocal<Stop>()

    /** The post's photos as a trimmed read, or null when there are none (or the site couldn't be reached or [stop] fired). */
    fun read(url: String, stop: Stop = Stop()): JSONObject? = try {
        current.set(stop)
        stop.begin()
        when (siteOf(url)) {
            "X" -> x(url)
            "Bluesky" -> bluesky(url)
            "Tumblr" -> tumblr(url)
            "Flickr" -> flickr(url)
            else -> null
        }
    } catch (t: Throwable) {
        null
    } finally {
        current.remove()
    }

    // region answer

    /** One item of a post: a photo with its sizes, or a video with its picture and length. */
    internal class Item(val photo: List<Size>?, val videoThumb: String? = null, val videoSec: Double? = null)

    internal class Size(val url: String, val w: Int, val h: Int)

    /** The trimmed answer for [items] in their order (their place is their index + 1). Null when none is a photo. */
    internal fun answer(site: String, title: String, page: String, items: List<Item>): JSONObject? {
        val images = JSONArray()
        val videos = JSONArray()
        for ((i, item) in items.withIndex()) {
            val position = i + 1
            val sizes = item.photo
            if (sizes != null) {
                val ok = sizes.filter { it.url.startsWith("https://", ignoreCase = true) }
                if (ok.isEmpty() || images.length() >= MAX_PHOTOS) continue
                val cands = JSONArray()
                for (s in ok) {
                    val c = JSONObject().put("url", s.url)
                    if (s.w > 0) c.put("width", s.w)
                    if (s.h > 0) c.put("height", s.h)
                    cands.put(c)
                }
                images.put(JSONObject().put("position", position).put("candidates", cands))
            } else {
                val v = JSONObject().put("position", position)
                item.videoThumb?.takeIf { it.startsWith("https://", ignoreCase = true) }?.let { v.put("thumbnail", it) }
                item.videoSec?.takeIf { it > 0 }?.let { v.put("duration", it) }
                videos.put(v)
            }
        }
        if (images.length() == 0) return null
        val out = JSONObject()
            .put("title", title.trim().ifEmpty { "Post on $site" })
            .put("extractor_key", site)
            .put("webpage_url", page)
            .put("formats", JSONArray())
            .put("images", images)
        val first = images.getJSONObject(0).getJSONArray("candidates")
        out.put("thumbnail", first.getJSONObject(0).getString("url"))
        if (videos.length() > 0) out.put("video_items", videos)
        return out
    }

    /**
     * Adds a tweet's photos to its video read (a tweet with both), so All is offered: the photos by place and where its
     * videos are. [trimmed] is left alone when the tweet has no photo.
     */
    fun mixInto(trimmed: JSONObject, photos: JSONObject?): JSONObject {
        if (photos == null || !photos.has("images") || !photos.has("video_items")) return trimmed
        trimmed.put("images", photos.getJSONArray("images"))
        trimmed.put("video_items", photos.getJSONArray("video_items"))
        return trimmed
    }

    /** A post's text as a title: the first line, without links, at most 80 characters. */
    internal fun titleOf(text: String?, fallback: String): String {
        val line = (text ?: "").replace(Regex("https?://\\S+"), " ").lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() } ?: ""
        val clean = line.replace(Regex("\\s+"), " ").trim()
        return (if (clean.length > 80) clean.take(80).trimEnd() else clean).ifEmpty { fallback }
    }

    // endregion

    // region fetch

    /** A GET of a fixed public address (never one taken whole from the shared link). Null on any failure or a non-200. */
    /** Whether [url] answers a one-byte read now (200 or 206), without taking its body. */
    private fun reachable(url: String): Boolean {
        if (!url.startsWith("https://", ignoreCase = true)) return false
        val stop = current.get()
        if (stop?.over() == true) return false
        val conn = URL(url).openConnection() as HttpURLConnection
        stop?.track(conn)
        // A redirect could lead to a local address the host check never saw: it counts as not reachable.
        conn.instanceFollowRedirects = false
        conn.connectTimeout = TIMEOUT_MS
        conn.readTimeout = TIMEOUT_MS
        conn.setRequestProperty("User-Agent", UA)
        conn.setRequestProperty("Range", "bytes=0-0")
        return try {
            (conn.responseCode == 200 || conn.responseCode == 206) && conn.url.protocol.equals("https", ignoreCase = true)
        } catch (t: Throwable) {
            false
        } finally {
            stop?.untrack(conn)
            conn.disconnect()
        }
    }

    private fun get(url: String, ua: String = UA, headers: Map<String, String> = emptyMap()): String? {
        if (!url.startsWith("https://", ignoreCase = true)) return null
        val stop = current.get()
        if (stop?.over() == true) return null
        val conn = URL(url).openConnection() as HttpURLConnection
        stop?.track(conn)
        conn.connectTimeout = TIMEOUT_MS
        conn.readTimeout = TIMEOUT_MS
        conn.setRequestProperty("User-Agent", ua)
        conn.setRequestProperty("Accept-Language", "en")
        for ((k, v) in headers) conn.setRequestProperty(k, v)
        return try {
            if (conn.responseCode != 200) return null
            // An https address may only redirect to https (HttpURLConnection never follows a change of protocol).
            if (!conn.url.protocol.equals("https", ignoreCase = true)) return null
            val bytes = conn.inputStream.use { s ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val n = s.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > MAX_BYTES || stop?.over() == true) return null
                }
                out.toByteArray()
            }
            String(bytes, Charsets.UTF_8)
        } finally {
            stop?.untrack(conn)
            conn.disconnect()
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    // endregion

    // region X

    /**
     * The token X's embed asks with: `((id / 1e15) * π).toString(36)` without its zeros and dot, as react-tweet and
     * yt-dlp work it out. [radix36] is JavaScript's Number.prototype.toString(36).
     */
    internal fun xToken(id: String): String = radix36((id.toDouble() / 1e15) * Math.PI).replace(Regex("[0.]"), "")

    /** JavaScript's `Number.prototype.toString(radix)` for a positive finite number (V8's DoubleToRadixCString). */
    internal fun radix36(value: Double, radix: Int = 36): String {
        val chars = "0123456789abcdefghijklmnopqrstuvwxyz"
        if (value == 0.0) return "0"
        var integer = Math.floor(value)
        var fraction = value - integer
        var delta = maxOf(Math.nextUp(0.0), 0.5 * (Math.nextUp(value) - value))
        val frac = StringBuilder()
        if (fraction >= delta) {
            while (true) {
                fraction *= radix
                delta *= radix
                val digit = fraction.toInt()
                frac.append(chars[digit])
                fraction -= digit
                if (fraction > 0.5 || (fraction == 0.5 && (digit and 1) == 1)) {
                    if (fraction + delta > 1) {
                        // Round up, carrying into the digits before, and into the whole part past the first.
                        while (true) {
                            if (frac.isEmpty()) { integer += 1; break }
                            val last = chars.indexOf(frac[frac.length - 1])
                            frac.setLength(frac.length - 1)
                            if (last + 1 < radix) { frac.append(chars[last + 1]); break }
                        }
                        break
                    }
                }
                if (fraction < delta) break
            }
        }
        val whole = StringBuilder()
        do {
            val rem = integer % radix
            whole.append(chars[rem.toInt()])
            integer = (integer - rem) / radix
        } while (integer > 0)
        whole.reverse()
        return if (frac.isEmpty()) whole.toString() else "$whole.$frac"
    }

    private fun x(url: String): JSONObject? {
        val id = Regex("/status(?:es)?/(\\d{5,25})").find(VideoHosts.pathOf(url))?.groupValues?.get(1) ?: return null
        val body = get("https://cdn.syndication.twimg.com/tweet-result?id=$id&token=${xToken(id)}&lang=en") ?: return null
        val t = JSONObject(body)
        val media = t.optJSONArray("mediaDetails") ?: return null
        val items = ArrayList<Item>()
        for (i in 0 until media.length()) {
            val m = media.optJSONObject(i) ?: continue
            val link = m.optString("media_url_https", "")
            when (m.optString("type")) {
                "photo" -> {
                    val info = m.optJSONObject("original_info")
                    // `name=orig` is the photo as it was posted; X keeps the file type in `format`.
                    val ext = link.substringAfterLast('.', "jpg").substringBefore('?').ifEmpty { "jpg" }
                    val base = link.substringBeforeLast('.')
                    items += Item(listOf(Size("$base?format=$ext&name=orig", info?.optInt("width", 0) ?: 0, info?.optInt("height", 0) ?: 0)))
                }
                else -> items += Item(null, link, m.optJSONObject("video_info")?.optDouble("duration_millis", 0.0)?.let { it / 1000.0 })
            }
        }
        val user = t.optJSONObject("user")?.optString("screen_name", "") ?: ""
        val title = titleOf(t.optString("text", ""), if (user.isNotEmpty()) "Post by @$user" else "Post on X")
        return answer("X", title, url, items)
    }

    // endregion

    // region Bluesky

    private fun bluesky(url: String): JSONObject? {
        val m = Regex("^/profile/([^/]+)/post/([\\w]+)").find(VideoHosts.pathOf(url)) ?: return null
        val actor = m.groupValues[1]
        val rkey = m.groupValues[2]
        val api = "https://public.api.bsky.app/xrpc"
        val did = if (actor.startsWith("did:")) actor else {
            JSONObject(get("$api/com.atproto.identity.resolveHandle?handle=${enc(actor)}") ?: return null).optString("did").ifEmpty { return null }
        }
        val uri = "at://$did/app.bsky.feed.post/$rkey"
        val body = get("$api/app.bsky.feed.getPostThread?uri=${enc(uri)}&depth=0&parentHeight=0") ?: return null
        val post = JSONObject(body).optJSONObject("thread")?.optJSONObject("post") ?: return null
        var embed = post.optJSONObject("embed") ?: return null
        // A quote post with photos keeps them under `media`.
        if (embed.optString("\$type").startsWith("app.bsky.embed.recordWithMedia")) embed = embed.optJSONObject("media") ?: return null
        if (!embed.optString("\$type").startsWith("app.bsky.embed.images")) return null
        val images = embed.optJSONArray("images") ?: return null
        // `fullsize` is a re-encoded copy; the file as uploaded is the blob on the author's own server (PDS).
        // The directory is optional: when it can't be reached the post still has its copies.
        val pds = try { pdsOf(did) } catch (_: Exception) { null }
        val blobs = blobsOf(post.optJSONObject("record")?.optJSONObject("embed"))
        val items = ArrayList<Item>()
        for (i in 0 until images.length()) {
            val img = images.optJSONObject(i) ?: continue
            val ratio = img.optJSONObject("aspectRatio")
            val w = ratio?.optInt("width", 0) ?: 0
            val h = ratio?.optInt("height", 0) ?: 0
            val blob = blobs.getOrNull(i)
            // The file type travels in the fragment (never sent to the server) so the saved name matches the bytes. The original is
            // offered only when its server answers now, so a server that is down or refuses leaves the copy, which then works.
            val original = if (pds != null && blob != null) "$pds/xrpc/com.atproto.sync.getBlob?did=${enc(did)}&cid=${enc(blob.first)}#format=${blob.second}" else null
            val usable = original?.takeIf { reachable(it.substringBefore('#')) }
            // A reachable original is the only choice: left beside the copy, the builders' "a jpg wins a tie" rule would pick the
            // re-encoded jpg over a png or webp original of the same size.
            items += Item(listOf(Size(usable ?: img.optString("fullsize"), w, h)))
        }
        val handle = post.optJSONObject("author")?.optString("handle", "") ?: ""
        val text = post.optJSONObject("record")?.optString("text", "")
        return answer("Bluesky", titleOf(text, if (handle.isNotEmpty()) "Post by @$handle" else "Post on Bluesky"), url, items)
    }

    /** The author's server (`AtprotoPersonalDataServer` in the DID document), https only, or null. */
    private fun pdsOf(did: String): String? {
        if (!did.startsWith("did:plc:")) return null
        val doc = JSONObject(get("https://plc.directory/${enc(did)}") ?: return null)
        val services = doc.optJSONArray("service") ?: return null
        for (i in 0 until services.length()) {
            val sv = services.optJSONObject(i) ?: continue
            if (sv.optString("type") != "AtprotoPersonalDataServer") continue
            val end = sv.optString("serviceEndpoint").trimEnd('/')
            // The host comes from the author's own document: never one on the local network.
            val host = end.removePrefix("https://")
            // A public-looking name can still point at a phone on the local network, so the name is looked up too.
            if (Regex("^https://[\\w.-]+$").matches(end) && !com.maglev.engine.browser.LocalHost.isLanHost(host) && !resolvesLocally(host)) return end
        }
        return null
    }

    /** True when [host] resolves to this phone or to any address on a local network, or does not resolve at all. */
    private fun resolvesLocally(host: String): Boolean = try {
        java.net.InetAddress.getAllByName(host).any { a ->
            val b = a.address
            a.isAnyLocalAddress || a.isLoopbackAddress || a.isLinkLocalAddress || a.isSiteLocalAddress || a.isMulticastAddress ||
                // Unique-local IPv6 (fc00::/7) and shared carrier-grade IPv4 (100.64.0.0/10) are not covered by the checks above.
                (b.size == 16 && (b[0].toInt() and 0xFE) == 0xFC) ||
                (b.size == 4 && b[0].toInt() == 100 && (b[1].toInt() and 0xC0) == 64)
        }
    } catch (_: Exception) {
        true
    }

    /** The blob ids and file types of the post's own images, in order (`record.embed.images[].image`). */
    private fun blobsOf(embed: JSONObject?): List<Pair<String, String>> {
        var e = embed ?: return emptyList()
        if (e.optString("\$type").startsWith("app.bsky.embed.recordWithMedia")) e = e.optJSONObject("media") ?: return emptyList()
        val arr = e.optJSONArray("images") ?: return emptyList()
        return (0 until arr.length()).mapNotNull {
            val image = arr.optJSONObject(it)?.optJSONObject("image") ?: return@mapNotNull null
            val cid = image.optJSONObject("ref")?.optString("\$link")?.takeIf { l -> Regex("^\\w+$").matches(l) } ?: return@mapNotNull null
            // The blob's own type (`image/png`), so a png or webp original isn't saved under a jpg name.
            val ext = when (image.optString("mimeType").substringAfter('/').lowercase()) { "png" -> "png"; "webp" -> "webp"; else -> "jpg" }
            cid to ext
        }
    }

    // endregion

    // region page pictures (Tumblr, Flickr)

    /** Every `og:image` of a page, in order, unescaped. */
    internal fun ogImages(html: String): List<String> {
        val out = ArrayList<String>()
        for (tag in Regex("<meta\\b[^>]*>", RegexOption.IGNORE_CASE).findAll(html)) {
            val t = tag.value
            if (!Regex("(?:property|name)\\s*=\\s*[\"']og:image(?::url|:secure_url)?[\"']", RegexOption.IGNORE_CASE).containsMatchIn(t)) continue
            val c = Regex("content\\s*=\\s*\"([^\"]*)\"|content\\s*=\\s*'([^']*)'", RegexOption.IGNORE_CASE).find(t) ?: continue
            val v = (c.groupValues[1].ifEmpty { c.groupValues[2] }).replace("&amp;", "&").trim()
            if (v.startsWith("https://", ignoreCase = true) && v !in out) out += v
        }
        return out
    }

    /** The page's title (`og:title`), or "". */
    private fun ogTitle(html: String): String {
        val tag = Regex("<meta\\b[^>]*og:title[^>]*>", RegexOption.IGNORE_CASE).find(html)?.value ?: return ""
        return Regex("content\\s*=\\s*\"([^\"]*)\"", RegexOption.IGNORE_CASE).find(tag)?.groupValues?.get(1)
            ?.replace("&amp;", "&")?.replace("&#39;", "'")?.replace("&quot;", "\"")?.trim() ?: ""
    }

    private fun tumblr(url: String): JSONObject? {
        val h = VideoHosts.hostOf(url) ?: return null
        val path = VideoHosts.pathOf(url)
        val (blog, id) = if (h == "tumblr.com" || h == "www.tumblr.com") {
            val m = Regex("^/([\\w-]+)/(\\d+)").find(path) ?: return null
            m.groupValues[1] to m.groupValues[2]
        } else {
            val m = Regex("^/post/(\\d+)").find(path) ?: return null
            h.removeSuffix(".tumblr.com") to m.groupValues[1]
        }
        if (!Regex("^[\\w-]+$").matches(blog)) return null
        // The address and the "WhatsApp" agent yt-dlp uses: Tumblr then sends the plain post page.
        val html = get("https://$blog.tumblr.com/post/$id", ua = "WhatsApp/2.0") ?: return null
        // A video post's page carries its cover as `og:image` too: a post that says it is a video is never photos.
        if (isVideoPage(html)) return null
        // A post's pictures are its photos; the blog's avatar never is.
        val photos = ogImages(html).filter { !it.contains("avatar", ignoreCase = true) }.map { biggestTumblr(it) }
        return answer("Tumblr", ogTitle(html).ifEmpty { "Post by $blog" }, url, photos.map { Item(listOf(Size(it, 0, 0))) })
    }

    /** True when the page says the post is a video (`og:type` of video, or an `og:video` tag). */
    internal fun isVideoPage(html: String): Boolean =
        Regex("<meta\\b[^>]*(?:property|name)\\s*=\\s*[\"']og:video(?::[\\w]+)?[\"']", RegexOption.IGNORE_CASE).containsMatchIn(html) ||
            Regex("<meta\\b[^>]*(?:property|name)\\s*=\\s*[\"']og:type[\"'][^>]*content\\s*=\\s*[\"']video", RegexOption.IGNORE_CASE).containsMatchIn(html) ||
            Regex("<meta\\b[^>]*content\\s*=\\s*[\"']video[^>]*(?:property|name)\\s*=\\s*[\"']og:type[\"']", RegexOption.IGNORE_CASE).containsMatchIn(html)

    /** Tumblr's sized link (`/s640x960/`) asked at its largest size (`/s2048x3072/`, the biggest Tumblr serves). */
    internal fun biggestTumblr(link: String): String =
        if (Regex("^https://\\d*\\.?media\\.tumblr\\.com/").containsMatchIn(link)) link.replace(Regex("/s\\d+x\\d+(/|$)"), "/s2048x3072$1") else link

    private fun flickr(url: String): JSONObject? {
        val m = Regex("^/photos/([^/]+)/(\\d+)").find(VideoHosts.pathOf(url)) ?: return null
        val page = "https://www.flickr.com/photos/${m.groupValues[1]}/${m.groupValues[2]}/"
        // oEmbed gives the largest public size up to the asked width; the original needs a key, so this is the best without.
        val body = get("https://www.flickr.com/services/oembed/?format=json&maxwidth=4096&maxheight=4096&url=${enc(page)}") ?: return null
        val o = JSONObject(body)
        if (o.optString("type") != "photo") return null
        val link = o.optString("url")
        return answer("Flickr", o.optString("title").ifEmpty { "Photo on Flickr" }, url, listOf(Item(listOf(Size(link, o.optInt("width"), o.optInt("height"))))))
    }

    // endregion
}
