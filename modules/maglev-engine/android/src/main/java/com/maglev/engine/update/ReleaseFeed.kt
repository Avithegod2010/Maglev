package com.maglev.engine.update

import android.content.Context
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * The one place that asks GitHub's API for a release list, for the app's own check and for the background job alike,
 * so both share the same validators and the same back-off. Two lists come through here: the paged list the picker
 * reads ([UpdatePicker.LIST_URL] and its `Link: rel="next"` pages) and 1.1.2's 20-release list, which the crash backup
 * and the manual unsigned check still read ([ReleasePicker.RELEASES_URL]).
 *
 * - It sends `If-None-Match` with the ETag of the last answer it kept. A 304 hands back that kept list, so nothing
 *   is downloaded twice.
 * - After a 403 or 429 it asks again only once GitHub's wait is over: `retry-after` seconds, else `x-ratelimit-reset`
 *   when `x-ratelimit-remaining` is 0, else one hour. The wait is capped at a day.
 * - No token, no cookies, and nothing but the app version in its User-Agent.
 *
 * GitHub's rules: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api and
 * https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api. (An unauthenticated 304 still counts
 * toward the hourly limit, so the ETag saves the download, not the request.)
 */
object ReleaseFeed {
    private const val PREFS = "maglev_update_feed"
    private const val KEY_ETAG = "etag"
    private const val KEY_NEXT = "next"
    private const val KEY_RETRY_AT = "retry_at"
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 15_000
    /** A page of 100 releases is about 500 KB. Anything far larger is not the list. */
    private const val MAX_BODY = 8 * 1024 * 1024
    /** Only the API host serves the list, on every page. */
    private const val API_PREFIX = "https://api.github.com/"
    private val NEXT_RE = Regex("<([^>]+)>\\s*;\\s*rel=\"next\"")
    private const val DEFAULT_WAIT_MS = 60L * 60 * 1000
    private const val MAX_WAIT_MS = 24L * 60 * 60 * 1000

    sealed class Result {
        /** [next]: the URL of the next page from GitHub's `Link` header, or null on the last page. */
        class Ok(val body: String, val next: String? = null) : Result()
        class Failed(val code: String, val retryAt: Long? = null) : Result()
    }

    private val lock = Any()

    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    /** One kept answer per URL: the list and each page of the paged list. */
    private fun slot(url: String): String =
        java.security.MessageDigest.getInstance("SHA-256").digest(url.toByteArray()).take(8).joinToString("") { "%02x".format(it) }

    private fun cacheFile(c: Context, url: String) = File(c.cacheDir, "update-feed-${slot(url)}.json")

    /** 1.1.2's 20-release list. Blocking. Call off the main thread. */
    fun fetch(context: Context, appVersion: String): Result = fetchUrl(context, appVersion, ReleasePicker.RELEASES_URL)

    /** Any release list on api.github.com, with its own ETag and the shared rate-limit wait. Blocking. */
    fun fetchUrl(context: Context, appVersion: String, url: String): Result {
        if (!url.startsWith(API_PREFIX)) return Result.Failed("HTTP_STATUS")
        return synchronized(lock) { fetchLocked(context.applicationContext, appVersion, url) }
    }

    /** The `rel="next"` URL of a `Link` header, only when it stays on the API host. */
    fun nextPage(link: String?): String? {
        val m = NEXT_RE.find(link ?: return null) ?: return null
        return m.groupValues[1].takeIf { it.startsWith(API_PREFIX) }
    }

    private fun fetchLocked(c: Context, appVersion: String, url: String): Result {
        val p = prefs(c)
        val now = System.currentTimeMillis()
        val retryAt = p.getLong(KEY_RETRY_AT, 0L)
        // A wait longer than the cap means the clock moved back; drop it rather than wait for it.
        if (retryAt > now && retryAt - now <= MAX_WAIT_MS) return Result.Failed("RATE_LIMITED", retryAt)
        val key = slot(url)
        val cached = cacheFile(c, url)
        val etag = if (cached.isFile) p.getString("$KEY_ETAG:$key", null) else null
        var conn: HttpURLConnection? = null
        try {
            conn = URL(url).openConnection() as HttpURLConnection
            conn.connectTimeout = CONNECT_TIMEOUT_MS
            conn.readTimeout = READ_TIMEOUT_MS
            conn.useCaches = false
            conn.setRequestProperty("Accept", "application/vnd.github+json")
            conn.setRequestProperty("User-Agent", "Maglev/$appVersion")
            if (etag != null) conn.setRequestProperty("If-None-Match", etag)
            val code = conn.responseCode
            when {
                code == 304 && etag != null -> {
                    val body = try { cached.readText() } catch (e: IOException) { null }
                    if (body != null) return Result.Ok(body, p.getString("$KEY_NEXT:$key", null))
                    p.edit().remove("$KEY_ETAG:$key").apply()
                    return Result.Failed("NETWORK")
                }
                code == 200 -> {
                    val bytes = conn.inputStream.use { input ->
                        val out = java.io.ByteArrayOutputStream()
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            if (out.size() > MAX_BODY) throw IOException("release list too large")
                        }
                        out.toByteArray()
                    }
                    val body = String(bytes, Charsets.UTF_8)
                    val newTag = conn.getHeaderField("ETag")
                    val next = nextPage(conn.getHeaderField("Link"))
                    try {
                        cached.writeText(body)
                        p.edit().apply {
                            if (newTag != null) putString("$KEY_ETAG:$key", newTag) else remove("$KEY_ETAG:$key")
                            if (next != null) putString("$KEY_NEXT:$key", next) else remove("$KEY_NEXT:$key")
                        }.remove(KEY_RETRY_AT).apply()
                    } catch (e: IOException) {
                        p.edit().remove("$KEY_ETAG:$key").apply()
                    }
                    return Result.Ok(body, next)
                }
                code == 403 || code == 429 -> {
                    val until = now + waitMs(conn, now)
                    p.edit().putLong(KEY_RETRY_AT, until).apply()
                    return Result.Failed("RATE_LIMITED", until)
                }
                else -> return Result.Failed("HTTP_STATUS")
            }
        } catch (e: IOException) {
            return Result.Failed("NETWORK")
        } catch (e: Exception) {
            return Result.Failed("NETWORK")
        } finally {
            conn?.disconnect()
        }
    }

    private fun waitMs(conn: HttpURLConnection, now: Long): Long {
        val retryAfter = conn.getHeaderField("Retry-After")?.trim()?.toLongOrNull()
        val remaining = conn.getHeaderField("X-RateLimit-Remaining")?.trim()
        val reset = conn.getHeaderField("X-RateLimit-Reset")?.trim()?.toLongOrNull()
        val ms = when {
            retryAfter != null && retryAfter > 0 -> retryAfter * 1000
            remaining == "0" && reset != null -> reset * 1000 - now
            else -> DEFAULT_WAIT_MS
        }
        return ms.coerceIn(60_000L, MAX_WAIT_MS)
    }

    /** Forgets the kept lists and the wait, after Maglev was updated (another version reads the list differently). */
    fun forget(context: Context) {
        val c = context.applicationContext
        c.cacheDir.listFiles()?.forEach { if (it.name.startsWith("update-feed")) it.delete() }
        prefs(c).edit().clear().apply()
    }
}
