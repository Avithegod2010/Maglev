package com.maglev.engine.browser.filters

import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** A fetch failure. [code] is `NETWORK`, `HTTP_STATUS`, `LIST_TOO_LARGE` or `LIST_INVALID`; [host] is the list's own host. */
class FetchException(val code: String, message: String, val host: String?) : Exception(message)

/** `If-None-Match` and `If-Modified-Since` for one address. */
data class Validators(val etag: String?, val lastModified: String?)

/**
 * One list's answer. [text] is null on 304. [mirror] is true when the copy came from jsDelivr at a pinned commit:
 * such a copy is never accepted over the change cap.
 */
class Fetched(val text: String?, val validators: Validators?, val mirror: Boolean)

/**
 * Downloads one filter list: https only, redirects that stay on https, 10 MB at most, 30 s time-outs, and
 * `!#include` lines replaced by the file they name in the same folder (uBlock Origin's `filters.txt` is mostly
 * includes). When the list's own host can't be reached or answers with an error, and the list lives on GitHub, the
 * copy is taken from jsDelivr, but only at the newest commit of that file that is at least a day old: jsDelivr serves
 * any GitHub repository, so a fresh commit there gets no more trust than a day's wait gives the list's makers to
 * notice it. If GitHub can't name that commit, there is no fallback and the update waits for the next day.
 */
object FilterFetch {
    const val MAX_BYTES = 10 * 1024 * 1024
    private const val TIMEOUT_MS = 30_000
    private const val MAX_REDIRECTS = 5
    private const val DAY_MS = 24 * 60 * 60 * 1000L
    private val INCLUDE = Regex("^!#include\\s+(\\S+)\\s*$")
    private val SAME_FOLDER = Regex("^[A-Za-z0-9._-]+\\.txt$")
    /** Put where each include was, so a stored text shows it had includes (and is fetched whole next time). */
    const val INCLUDE_MARK = "! *** "

    fun hostOf(url: String): String? = try {
        URL(url).host?.lowercase()
    } catch (_: Exception) {
        null
    }

    /**
     * Fetches [list]. [validators] are sent only for a list without includes: a 304 for `filters.txt` says nothing
     * about the files it includes, which change every day.
     */
    fun fetch(list: FilterList, validators: Validators?, now: Long = System.currentTimeMillis()): Fetched {
        val host = hostOf(list.url)
        // A list from uBlock Origin's catalog that lives on GitHub is taken the safe way first, like the catalog file:
        // jsDelivr's copy at a commit a day old. When that can't be had (GitHub's API limits), its own address is used.
        if (list.pinnedFirst && list.github != null) {
            try {
                val sha = pinnedCommit(list.github, now)
                if (sha != null) {
                    val mirrored = fetchFrom("https://cdn.jsdelivr.net/gh/${list.github.repo}@$sha/${list.github.path}", null, list.format, host)
                    return Fetched(mirrored.text, null, mirror = true)
                }
            } catch (_: Exception) {
                // Fall through to the list's own address.
            }
        }
        return try {
            fetchFrom(list.url, validators, list.format, host)
        } catch (e: FetchException) {
            if (e.code != "NETWORK" && e.code != "HTTP_STATUS") throw e
            val gh = list.github ?: throw e
            val pinned: String? = try {
                pinnedCommit(gh, now)
            } catch (_: Exception) {
                null
            }
            val sha = pinned ?: throw e
            try {
                val mirrored = fetchFrom("https://cdn.jsdelivr.net/gh/${gh.repo}@$sha/${gh.path}", null, list.format, host)
                Fetched(mirrored.text, null, mirror = true)
            } catch (_: FetchException) {
                throw e
            }
        }
    }

    private fun fetchFrom(url: String, validators: Validators?, format: String, host: String?): Fetched {
        val (code, text, v) = get(url, validators, host)
        if (code == 304) return Fetched(null, validators, mirror = false)
        val body = text ?: ""
        if (body.trimStart().startsWith("<")) throw FetchException("LIST_INVALID", "The list address sent a web page, not a list.", host)
        val expanded = if (format == "standard") expandIncludes(body, url.substring(0, url.lastIndexOf('/') + 1), host) else body
        if (expanded.length > MAX_BYTES) throw FetchException("LIST_TOO_LARGE", "That list is too big (over 10 MB).", host)
        return Fetched(expanded, v, mirror = false)
    }

    private fun expandIncludes(text: String, folder: String, host: String?): String {
        if (!text.contains("!#include")) return text
        val out = StringBuilder(text.length * 2)
        for (line in text.lineSequence()) {
            val m = INCLUDE.find(line.trim())
            if (m == null) {
                out.append(line).append('\n')
                continue
            }
            val name = m.groupValues[1]
            // Same folder only, as uBlock Origin itself allows; one level, which is all its lists use.
            if (!SAME_FOLDER.matches(name)) continue
            val (_, sub, _) = get(folder + name, null, host)
            out.append(INCLUDE_MARK).append(name).append(" ***\n")
            for (l in (sub ?: "").lineSequence()) if (!INCLUDE.matches(l.trim())) out.append(l).append('\n')
        }
        return out.toString()
    }

    /** The newest commit of [gh]'s file that is at least a day old, from GitHub's commits API. */
    fun pinnedCommit(gh: GitHubSource, now: Long): String? {
        val until = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(now - DAY_MS))
        val url = "https://api.github.com/repos/${gh.repo}/commits?sha=${enc(gh.branch)}&path=${enc(gh.path)}&until=${enc(until)}&per_page=1"
        val (_, text, _) = get(url, null, "api.github.com", accept = "application/vnd.github+json")
        val a = JSONArray(text ?: "[]")
        if (a.length() == 0) return null
        val sha = a.getJSONObject(0).optString("sha")
        return sha.takeIf { Regex("^[0-9a-f]{40}$").matches(it) }
    }

    private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8")

    private fun get(start: String, validators: Validators?, host: String?, accept: String = "text/plain, */*"): Triple<Int, String?, Validators?> {
        var url = start
        var hops = 0
        while (true) {
            if (!url.startsWith("https://", ignoreCase = true)) throw FetchException("NETWORK", "The list address isn't https.", host)
            val conn = try {
                URL(url).openConnection() as HttpURLConnection
            } catch (_: Exception) {
                throw FetchException("NETWORK", "That list address isn't valid.", host)
            }
            try {
                conn.connectTimeout = TIMEOUT_MS
                conn.readTimeout = TIMEOUT_MS
                conn.instanceFollowRedirects = false
                conn.setRequestProperty("Accept", accept)
                validators?.etag?.let { conn.setRequestProperty("If-None-Match", it) }
                validators?.lastModified?.let { conn.setRequestProperty("If-Modified-Since", it) }
                val code = conn.responseCode
                if (code in 300..399 && code != 304) {
                    val next = conn.getHeaderField("Location")
                    if (next == null || ++hops > MAX_REDIRECTS) throw FetchException("NETWORK", "The list address redirected too many times.", host)
                    url = URL(URL(url), next).toString()
                    continue
                }
                if (code == 304 && validators != null) return Triple(304, null, validators)
                if (code != 200) throw FetchException("HTTP_STATUS", "The list server answered $code.", host)
                if (conn.contentLengthLong > MAX_BYTES) throw FetchException("LIST_TOO_LARGE", "That list is too big (over 10 MB).", host)
                val text = conn.inputStream.use { readCapped(it, host) }
                return Triple(200, text, Validators(conn.getHeaderField("ETag"), conn.getHeaderField("Last-Modified")))
            } catch (e: FetchException) {
                throw e
            } catch (_: IOException) {
                throw FetchException("NETWORK", "Couldn't reach the list. Check your connection and try again.", host)
            } finally {
                conn.disconnect()
            }
        }
    }

    private fun readCapped(input: InputStream, host: String?): String {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        var total = 0
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            total += n
            if (total > MAX_BYTES) throw FetchException("LIST_TOO_LARGE", "That list is too big (over 10 MB).", host)
            out.write(buf, 0, n)
        }
        return out.toString(Charsets.UTF_8.name())
    }
}
