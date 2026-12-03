package com.maglev.engine.videosites.signin

import android.content.Context
import android.webkit.CookieManager
import androidx.webkit.CookieManagerCompat
import androidx.webkit.WebViewFeature
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** One cookie, as a Netscape line holds it. [expires] is epoch seconds, 0 for a session cookie. */
data class Cookie(
    val domain: String,
    val path: String,
    val name: String,
    val value: String,
    val expires: Long,
    val secure: Boolean,
    val httpOnly: Boolean,
)

/**
 * The cookies a read hands to yt-dlp: taken from the browser's Default jar, or from the imported file; filtered to one
 * site; capped; and written as Netscape lines. Nothing here holds [SignInFiles.lock] (a `CookieManager` call must never
 * run under it), and nothing here logs a cookie.
 *
 * `CookieManagerCompat.getCookieInfo` (androidx.webkit 1.6+, needs `WebViewFeature.GET_COOKIE_INFO`) returns one
 * Set-Cookie-style string per cookie for a URL, HttpOnly ones included:
 * https://developer.android.com/reference/androidx/webkit/CookieManagerCompat#getCookieInfo(android.webkit.CookieManager,java.lang.String)
 */
object SignInCookies {
    const val MAX_COOKIES = 500
    private const val HEADER_HTTPONLY = "#HttpOnly_"

    /** True when this WebView can hand out cookies with their attributes. Without it there is no browser source. */
    fun browserSupported(): Boolean = try {
        WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO)
    } catch (_: Throwable) {
        false
    }

    // ---- Pure: parsing, filtering, capping, writing ----

    private val DATE_FORMATS = listOf("EEE, dd MMM yyyy HH:mm:ss zzz", "EEE, dd-MMM-yyyy HH:mm:ss zzz", "EEE, dd-MMM-yy HH:mm:ss zzz")

    internal fun parseHttpDate(s: String): Long {
        for (f in DATE_FORMATS) {
            try {
                val fmt = SimpleDateFormat(f, Locale.US).apply { timeZone = TimeZone.getTimeZone("GMT"); isLenient = false }
                return fmt.parse(s.trim())!!.time / 1000
            } catch (_: Throwable) { }
        }
        return 0
    }

    /**
     * One string from `getCookieInfo`: `name=value; domain=…; path=…; expires=…; secure; httponly; samesite=…`. A host-only
     * cookie has its host as the domain (no leading dot); a `Domain=` cookie has a leading dot. [urlHost] stands in for a
     * missing domain. SameSite and Partitioned have no Netscape field and are dropped. Null for a line with no `=`.
     */
    fun parseCookieInfo(line: String, urlHost: String): Cookie? {
        val parts = line.split(';')
        val first = parts[0]
        val eq = first.indexOf('=')
        if (eq < 0) return null
        val name = first.substring(0, eq).trim()
        val value = first.substring(eq + 1).trim()
        var domain = urlHost
        var path = "/"
        var expires = 0L
        var secure = false
        var httpOnly = false
        for (attr in parts.drop(1)) {
            val a = attr.trim()
            val k = a.substringBefore('=').trim().lowercase()
            val v = if (a.contains('=')) a.substringAfter('=').trim() else ""
            when (k) {
                "domain" -> if (v.isNotEmpty()) domain = v
                "path" -> if (v.isNotEmpty()) path = v
                "expires" -> expires = parseHttpDate(v)
                "secure" -> secure = true
                "httponly" -> httpOnly = true
            }
        }
        return Cookie(domain.lowercase(), path, name, value, expires, secure, httpOnly)
    }

    /** A cookie that can be written as one Netscape line: it has a name, and no tab, CR or LF in its name, value, domain or path. */
    private fun writable(c: Cookie): Boolean =
        c.name.isNotEmpty() && c.domain.isNotEmpty() &&
            listOf(c.name, c.value, c.domain, c.path).none { s -> s.any { it == '\t' || it == '\r' || it == '\n' } }

    /**
     * Keeps a cookie only when its domain is [site] or one of its subdomains, it can be written as one line, and it hasn't
     * expired ([nowSec] in epoch seconds). The first of each (domain, path, name) wins.
     */
    fun filterForSite(cookies: List<Cookie>, site: String, nowSec: Long): List<Cookie> {
        val seen = HashSet<Triple<String, String, String>>()
        val out = ArrayList<Cookie>()
        for (c in cookies) {
            if (!SignInSites.covers(site, c.domain) || !writable(c)) continue
            if (c.expires != 0L && c.expires <= nowSec) continue
            if (seen.add(Triple(c.domain, c.path, c.name))) out.add(c)
        }
        return out
    }

    /**
     * At most [MAX_COOKIES]. Over it, the site's auth cookie names are kept first, then the rest by most specific domain
     * and longest path. A site with no auth names known and over the cap throws `SIGN_IN_UNAVAILABLE` rather than drop
     * cookies at random.
     */
    fun capped(cookies: List<Cookie>, site: String): List<Cookie> {
        if (cookies.size <= MAX_COOKIES) return cookies
        val auth = SignInSites.authCookieNames(site)
        if (auth.isEmpty()) throw SignInException(SignInCodes.UNAVAILABLE, site)
        val specific = compareByDescending<Cookie> { it.domain.trimStart('.').count { ch -> ch == '.' } }.thenByDescending { it.path.length }
        val (keep, rest) = cookies.partition { it.name in auth }
        return (keep.sortedWith(specific) + rest.sortedWith(specific)).take(MAX_COOKIES)
    }

    /** The Netscape line for [c] (tab-separated, no newline). An HttpOnly cookie's line starts with `#HttpOnly_`, which yt-dlp reads. */
    fun toNetscapeLine(c: Cookie): String {
        val sub = if (c.domain.startsWith(".")) "TRUE" else "FALSE"
        val prefix = if (c.httpOnly) HEADER_HTTPONLY else ""
        return listOf(prefix + c.domain, sub, c.path.ifEmpty { "/" }, if (c.secure) "TRUE" else "FALSE", c.expires.toString(), c.name, c.value)
            .joinToString("\t")
    }

    /**
     * yt-dlp's own check that a YouTube jar is signed in (`_has_auth_cookies`): `LOGIN_INFO` and one of `SAPISID`,
     * `__Secure-1PAPISID`, `__Secure-3PAPISID`, for youtube.com.
     */
    fun hasYoutubeAuth(cookies: List<Cookie>): Boolean {
        val mine = cookies.filter { SignInSites.covers(SignInSites.YOUTUBE, it.domain) }.map { it.name }.toSet()
        return "LOGIN_INFO" in mine && listOf("SAPISID", "__Secure-1PAPISID", "__Secure-3PAPISID").any { it in mine }
    }

    // ---- The browser's jar ----

    /** The URLs asked for cookies: the page (scheme, host and path only, when it belongs to [site]), the site's home pages, its extras. */
    internal fun urlsFor(site: String, pageUrl: String?): List<String> {
        val urls = LinkedHashSet<String>()
        if (pageUrl != null && SignInSites.siteOf(pageUrl) == site) {
            val s = pageUrl.substringBefore('#').substringBefore('?')
            if (s.startsWith("https://") || s.startsWith("http://")) urls.add(s)
        }
        urls.add("https://$site/")
        urls.add("https://www.$site/")
        urls.add("https://m.$site/")
        urls.addAll(SignInSites.extraUrls(site))
        return urls.toList()
    }

    /**
     * The Default profile's jar for [site], after `flush()` (so a rotation the page just made survives Android closing
     * Maglev during the read). Never a private profile. Holds no lock. `SIGN_IN_BROWSER_UNSUPPORTED` without
     * `GET_COOKIE_INFO`; `SIGN_IN_UNAVAILABLE` for anything unexpected.
     */
    fun jar(site: String, pageUrl: String? = null): List<Cookie> {
        if (!browserSupported()) throw SignInException(SignInCodes.BROWSER_UNSUPPORTED, site, SignInSource.BROWSER)
        try {
            val cm = CookieManager.getInstance()
            cm.flush()
            val all = ArrayList<Cookie>()
            for (u in urlsFor(site, pageUrl)) {
                val host = SignInSites.hostOf(u) ?: continue
                for (line in CookieManagerCompat.getCookieInfo(cm, u)) parseCookieInfo(line, host)?.let { all.add(it) }
            }
            return filterForSite(all, site, System.currentTimeMillis() / 1000)
        } catch (e: SignInException) {
            throw e
        } catch (t: Throwable) {
            throw SignInException(SignInCodes.UNAVAILABLE, site, SignInSource.BROWSER, t)
        }
    }

    /**
     * `JarRead`: the cookies for a read, ready to write. Browser: [jar], then the cap. File: the imported lines for the
     * site (`SIGN_IN_FILE_UNREADABLE` when it can't be decrypted). Nothing for the site is `SIGN_IN_MISSING` with the source.
     * Holds no lock.
     */
    fun collect(c: Context, site: String, source: SignInSource, pageUrl: String? = null): List<Cookie> {
        val raw = when (source) {
            SignInSource.BROWSER -> jar(site, pageUrl)
            SignInSource.FILE -> filterForSite(SignInStore.readFileCookies(c), site, System.currentTimeMillis() / 1000)
        }
        if (raw.isEmpty()) throw SignInException(SignInCodes.MISSING, site, source)
        return capped(raw, site)
    }

    /** True when the jar has at least one cookie for [site] (never means signed in). False without `GET_COOKIE_INFO`. */
    fun found(site: String): Boolean = try { jar(site).isNotEmpty() } catch (_: Throwable) { false }

    private fun noteKey(c: Cookie): String = c.domain + "\t" + c.name

    /** The (domain, name) of every cookie the jar holds for [site], for the sign-in tab's note. */
    fun noteNames(site: String): Set<String> = jar(site).map { noteKey(it) }.toSet()

    /**
     * True when [now] holds a sign-in cookie that [before] (the note's keys) didn't. A site with known auth cookie names
     * counts only those. Otherwise a login page's own CSRF or consent cookie must not count, so only a new cookie that
     * outlives the session (has an expiry) and is Secure or HttpOnly does.
     */
    fun signedInSince(before: Set<String>, now: List<Cookie>, site: String): Boolean {
        val auth = SignInSites.authCookieNames(site)
        return now.any { c ->
            noteKey(c) !in before &&
                if (auth.isNotEmpty()) c.name in auth else c.expires != 0L && (c.secure || c.httpOnly)
        }
    }

    /** [signedInSince] against the jar as it is now. */
    fun signedInSince(before: Set<String>, site: String): Boolean = signedInSince(before, jar(site), site)

    /**
     * Expires the cookies of each of [domains] (a site, its subdomains) in the Default jar: every cookie `getCookieInfo`
     * returns for them, in its own form (host-only or `Domain=`) and path, then `flush()`. Returns how many cookie names
     * were expired. Drops the "signed in here" record of each site it touches (and of each domain asked). Holds no lock
     * while it touches `CookieManager`. A cookie on a deeper path than the pages asked for is missed.
     */
    fun expire(c: Context, domains: Collection<String>): Int {
        val names = HashSet<String>()
        val touched = LinkedHashSet<String>()
        try {
            val cm = CookieManager.getInstance()
            val supported = browserSupported()
            for (d in domains.map { it.trim().trimStart('.').lowercase() }.filter { it.isNotEmpty() }) {
                touched.add(SignInSites.siteOf(d) ?: d)
                if (!supported) continue
                val found = ArrayList<Cookie>()
                for (u in urlsFor(d, null)) {
                    val host = SignInSites.hostOf(u) ?: continue
                    for (line in try { CookieManagerCompat.getCookieInfo(cm, u) } catch (_: Throwable) { emptyList() }) {
                        parseCookieInfo(line, host)?.let { found.add(it) }
                    }
                }
                for (ck in found) {
                    if (!SignInSites.covers(d, ck.domain) || ck.name.isEmpty()) continue
                    val hostOnly = !ck.domain.startsWith(".")
                    val host = ck.domain.trimStart('.')
                    val sb = StringBuilder(ck.name).append("=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=").append(ck.path)
                    if (!hostOnly) sb.append("; Domain=").append(ck.domain)
                    if (ck.secure) sb.append("; Secure")
                    cm.setCookie("https://$host/", sb.toString())
                    names.add(ck.domain + "\t" + ck.name)
                    SignInSites.siteOf(ck.domain)?.let { touched.add(it) }
                }
            }
            cm.flush()
        } catch (_: Throwable) { }
        SignInStore.dropHere(c, touched)
        return names.size
    }
}
