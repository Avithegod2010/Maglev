package com.maglev.engine.videosites.signin

import com.maglev.engine.browser.RegistrableHost

/**
 * Which site an account belongs to, and what Maglev knows about each site's sign-in. Pure, no Android types.
 * The tables are the ones in specs/video-sites-cookies/README.md (Sites, aliases and extractors).
 */
object SignInSites {
    /** Registrable host to site, for hosts that are another name for a site. */
    val ALIASES: Map<String, String> = mapOf(
        "youtu.be" to "youtube.com",
        "youtube-nocookie.com" to "youtube.com",
        "twitter.com" to "x.com",
        "fb.watch" to "facebook.com",
        "fb.com" to "facebook.com",
        "instagr.am" to "instagram.com",
        "redd.it" to "reddit.com",
        "b23.tv" to "bilibili.com",
        "nico.ms" to "nicovideo.jp",
    )

    /** Hosting suffixes a video link may use. An account on one would cover every user's site under it. */
    val SHARED_HOSTS: Set<String> = setOf(
        "github.io", "gitlab.io", "blogspot.com", "netlify.app", "vercel.app", "pages.dev", "web.app",
        "firebaseapp.com", "appspot.com", "herokuapp.com", "neocities.org", "glitch.me",
    )

    /** The extractor name before any `:` in yt-dlp's `ERROR: [name] …` tag, to the site that extractor belongs to. */
    val EXTRACTORS: Map<String, String> = mapOf(
        "youtube" to "youtube.com",
        "instagram" to "instagram.com",
        "twitter" to "x.com",
        "facebook" to "facebook.com",
        "reddit" to "reddit.com",
        "tiktok" to "tiktok.com",
        "vimeo" to "vimeo.com",
        "twitch" to "twitch.tv",
        "dailymotion" to "dailymotion.com",
        "bilibili" to "bilibili.com",
        "biliintl" to "bilibili.tv",
        "niconico" to "nicovideo.jp",
        "patreon" to "patreon.com",
        "soundcloud" to "soundcloud.com",
    )

    const val YOUTUBE = "youtube.com"

    private const val YOUTUBE_SIGN_IN =
        "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F"

    /** Extra URLs read for cookies, beside the site's own pages. */
    private val EXTRA_URLS: Map<String, List<String>> = mapOf(YOUTUBE to listOf("https://music.youtube.com/"))

    /** Cookie names the cap never drops. */
    private val AUTH_COOKIES: Map<String, Set<String>> = mapOf(
        YOUTUBE to setOf(
            "LOGIN_INFO", "SID", "HSID", "SSID", "APISID", "SAPISID",
            "__Secure-1PSID", "__Secure-3PSID", "__Secure-1PAPISID", "__Secure-3PAPISID",
        ),
    )

    /** Domains Stop and sign out expires as well, because the site signs itself back in from them. */
    private val AUTH_DOMAINS: Map<String, List<String>> = mapOf(
        YOUTUBE to listOf("google.com", "accounts.google.com", "accounts.youtube.com"),
    )

    private val HOST_RE = Regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$")

    /**
     * The host of [input], which may be a bare host (`www.youtube.com`), a site (`youtube.com`) or a link. Lower case, no
     * port, no user info, no trailing dot. Null when nothing usable is there.
     */
    fun hostOf(input: String?): String? {
        var s = input?.trim()?.lowercase() ?: return null
        // A cookie's domain column: `.youtube.com` (include subdomains) or `#HttpOnly_.youtube.com`. Without this a
        // browser's cookies.txt indexes no site at all.
        s = s.removePrefix("#httponly_").trimStart('.')
        if (s.isEmpty()) return null
        val scheme = s.indexOf("://")
        if (scheme >= 0) s = s.substring(scheme + 3)
        s = s.substringBefore('/').substringBefore('?').substringBefore('#')
        s = s.substringAfterLast('@')
        if (s.startsWith("[")) return null // an IPv6 literal is never a site
        s = s.substringBefore(':').trimEnd('.')
        return s.ifEmpty { null }
    }

    /**
     * The site an account for [input] belongs to: `ALIASES[RegistrableHost.of(host)] ?: RegistrableHost.of(host)`.
     * Null (the caller answers `SIGN_IN_BAD_SITE`) for an empty result, an IP address, `localhost`, a single label, a name
     * that isn't a host, and a shared hosting suffix.
     */
    fun siteOf(input: String?): String? {
        val host = hostOf(input) ?: return null
        if (host.all { it.isDigit() || it == '.' } || host == "localhost" || host.endsWith(".localhost")) return null
        val reg = RegistrableHost.of(host)
        if (reg.isEmpty() || !reg.contains('.') || !HOST_RE.matches(host)) return null
        val site = ALIASES[reg] ?: reg
        if (reg in SHARED_HOSTS || site in SHARED_HOSTS) return null
        return site
    }

    /** The site the extractor named in yt-dlp's `[tag]` belongs to, or null (also for `generic`: the link decides). */
    fun siteForExtractor(tag: String?): String? {
        val name = tag?.substringBefore(':')?.trim()?.lowercase() ?: return null
        return EXTRACTORS[name]
    }

    /** True when [domain] (a cookie's, with or without a leading dot or `#HttpOnly_`) is [site] or one of its subdomains. */
    fun covers(site: String, domain: String): Boolean {
        val d = domain.removePrefix("#HttpOnly_").trimStart('.').lowercase()
        return d == site || d.endsWith(".$site")
    }

    /** The page the sign-in tab opens: YouTube's, else [pageUrl] when it belongs to [site], else the site's home. */
    fun signInPage(site: String, pageUrl: String?): String {
        if (site == YOUTUBE) return YOUTUBE_SIGN_IN
        return if (pageUrl != null && siteOf(pageUrl) == site) pageUrl else "https://$site/"
    }

    fun extraUrls(site: String): List<String> = EXTRA_URLS[site] ?: emptyList()

    /** Cookie names the cap keeps first, or empty when the site has none known. */
    fun authCookieNames(site: String): Set<String> = AUTH_COOKIES[site] ?: emptySet()

    /** Domains (beside the site) that Stop and sign out expires too. */
    fun authDomains(site: String): List<String> = AUTH_DOMAINS[site] ?: emptyList()
}
