package com.maglev.engine.videosites.signin

import android.content.Context

/**
 * Where a read's account comes from, and what Maglev knows about a site's sign-in (specs/video-sites-cookies: Where your
 * account comes from; decision 16). Reads the jar and the file, never the list or the grants (those are
 * [SignInGrants.allows], step 0). Holds no lock while it touches `CookieManager`.
 */
object SignInSources {
    /** The row's status word (the Settings table). */
    object Status {
        const val SIGNED_IN = "signedIn"
        const val NOT_SIGNED_IN = "notSignedIn"
        const val SIGNED_IN_HERE = "signedInHere"
        const val NOT_SIGNED_IN_YET = "notSignedInYet"
        const val FILE = "file"
        const val PRIVATE = "private"
    }

    /** What `signInStatus` answers for one site. [browserSignedIn] is known for `youtube.com` only. */
    data class Snapshot(
        val site: String,
        val listed: Boolean,
        val declined: Boolean,
        val known: Boolean,
        val status: String,
        val browserAvailable: Boolean,
        val browserFound: Boolean,
        val browserSignedIn: Boolean?,
        val browserHere: Boolean,
        val fileCovers: Boolean,
        val fileUnreadable: Boolean,
        val privateActive: Boolean,
        val stale: Boolean,
    ) {
        /** The bridge answer's shape (`SignInStatus`). Never holds a cookie name or value. */
        fun toMap(): Map<String, Any?> = mapOf(
            "site" to site,
            "listed" to listed,
            "declined" to declined,
            "known" to known,
            "status" to status,
            "browser" to mapOf("available" to browserAvailable, "found" to browserFound, "signedIn" to browserSignedIn, "here" to browserHere),
            "file" to mapOf("covers" to fileCovers, "unreadable" to fileUnreadable),
            "privateActive" to privateActive,
            "stale" to stale,
        )
    }

    /**
     * "Maglev knows the browser is signed in" (decision 16, without the file): for `youtube.com`, yt-dlp's auth-cookie check
     * passes on the jar and the stale flag is clear; for any other site, the "signed in here" record is set and the jar
     * still has cookies for it. Cookies from visiting a site never count.
     */
    private fun browserKnown(c: Context, site: String, jar: List<Cookie>): Boolean =
        if (site == SignInSites.YOUTUBE) SignInCookies.hasYoutubeAuth(jar) && !SignInStore.ytStale(c)
        else SignInStore.hasHere(c, site) && jar.isNotEmpty()

    private fun jarOrEmpty(site: String, available: Boolean): List<Cookie> =
        if (!available) emptyList() else try { SignInCookies.jar(site) } catch (_: Throwable) { emptyList() }

    /**
     * `SignInSources.pick(site)`, at every read that uses your account, in this order:
     * 1. the browser, signed in (`GET_COOKIE_INFO`, marker clear, [browserKnown]);
     * 2. the cookies file, when it covers the site (an unreadable one ends the read later, in `collect`);
     * 3. the browser, whatever it has (the jar holds at least one cookie for the site);
     * 4. otherwise `SIGN_IN_BROWSER_UNSUPPORTED` (steps 1 and 3 skipped for a missing `GET_COOKIE_INFO`), `SIGN_IN_PRIVATE`
     *    (skipped for the marker), or `SIGN_IN_MISSING` with source `browser`.
     */
    fun pick(c: Context, site: String): SignInSource {
        val available = SignInCookies.browserSupported()
        val dirty = PrivateMarker.isDirty(c)
        val browserUsable = available && !dirty
        val jar = jarOrEmpty(site, browserUsable)
        if (browserUsable && browserKnown(c, site, jar)) return SignInSource.BROWSER
        if (SignInStore.fileCovers(c, site)) return SignInSource.FILE
        if (browserUsable && jar.isNotEmpty()) return SignInSource.BROWSER
        throw when {
            !available -> SignInException(SignInCodes.BROWSER_UNSUPPORTED, site, SignInSource.BROWSER)
            dirty -> SignInException(SignInCodes.PRIVATE, site, SignInSource.BROWSER)
            else -> SignInException(SignInCodes.MISSING, site, SignInSource.BROWSER)
        }
    }

    /** True when Maglev knows you're signed in to [site]: see [snapshot]. */
    fun known(c: Context, site: String): Boolean = snapshot(c, site).known

    /**
     * Everything `signInStatus` reports. The status word: with the fallback marker set, `file` when the readable file covers
     * the site, else `private`; otherwise the browser's sign-in (`signedIn` for YouTube, `signedInHere` for others), else
     * `file`, else `notSignedIn` (YouTube) or `notSignedInYet`.
     */
    fun snapshot(c: Context, site: String): Snapshot {
        val available = SignInCookies.browserSupported()
        val dirty = PrivateMarker.isDirty(c)
        val jar = jarOrEmpty(site, available)
        val yt = site == SignInSites.YOUTUBE
        val info = SignInStore.fileInfo(c)
        val covers = info?.sites?.contains(site) == true
        val unreadable = covers && info?.unreadable == true
        val fileOk = covers && !unreadable
        val stale = yt && SignInStore.ytStale(c)
        val browserOk = !dirty && browserKnown(c, site, jar)
        val status = when {
            dirty -> if (fileOk) Status.FILE else Status.PRIVATE
            browserOk -> if (yt) Status.SIGNED_IN else Status.SIGNED_IN_HERE
            fileOk -> Status.FILE
            else -> if (yt) Status.NOT_SIGNED_IN else Status.NOT_SIGNED_IN_YET
        }
        return Snapshot(
            site = site,
            listed = SignInStore.isListed(c, site),
            declined = SignInStore.isDeclined(c, site),
            known = status == Status.SIGNED_IN || status == Status.SIGNED_IN_HERE || status == Status.FILE,
            status = status,
            browserAvailable = available,
            browserFound = jar.isNotEmpty(),
            browserSignedIn = if (yt) available && SignInCookies.hasYoutubeAuth(jar) else null,
            browserHere = SignInStore.hasHere(c, site) && jar.isNotEmpty(),
            fileCovers = covers,
            fileUnreadable = unreadable,
            privateActive = dirty,
            stale = stale,
        )
    }

    /** The status word for [site], for a list row. */
    fun status(c: Context, site: String): String = snapshot(c, site).status
}
