package com.maglev.engine.share

import android.content.Context
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebSettings
import com.maglev.engine.videosites.signin.PrivateMarker

/**
 * The sign-in a pasted or shared file link goes out with: the cookies the in-app browser holds for that exact URL
 * (`CookieManager.getCookie(url)` only returns cookies that match that URL's host, path and scheme) and the browser's own
 * user agent, which a clearance cookie is tied to. Without them a file that needs the user's login on that site comes
 * back as Forbidden.
 *
 * Only the Default profile's jar is read. A private tab has its own profile, so its cookies are never in it; on a phone
 * without profiles the one jar may hold private cookies while the private marker is set, and then nothing is read. The
 * engine drops the link's cookie on a redirect to another host (`redirect::hop_headers`). Cookie values are never logged.
 */
object LinkSignIn {
    /** `Cookie` and `User-Agent` for [url], or an empty map when the browser holds no cookie for it. */
    fun headersFor(c: Context?, url: String): Map<String, Any?> {
        if (c == null || !isHttps(url)) return emptyMap()
        val cookie = cookieFor(c, url)
        if (cookie.isEmpty()) return emptyMap()
        val out = LinkedHashMap<String, Any?>()
        out["Cookie"] = cookie
        browserUserAgent(c)?.let { out["User-Agent"] = it }
        return out
    }

    /** Only https links: the engine's client has no HSTS, so a cookie must never go out in clear text, and a magnet, file or data link has no site to sign in to. */
    internal fun isHttps(url: String): Boolean {
        val scheme = try { Uri.parse(url.trim()).scheme } catch (_: Exception) { null } ?: return false
        return scheme.equals("https", ignoreCase = true)
    }

    private fun cookieFor(c: Context, url: String): String = try {
        if (PrivateMarker.isDirty(c)) "" else CookieManager.getInstance().getCookie(url.trim()) ?: ""
    } catch (_: Throwable) {
        ""
    }

    private fun browserUserAgent(c: Context): String? = try {
        WebSettings.getDefaultUserAgent(c).ifEmpty { null }
    } catch (_: Throwable) {
        null
    }
}
