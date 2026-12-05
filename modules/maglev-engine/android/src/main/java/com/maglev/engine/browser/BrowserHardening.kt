package com.maglev.engine.browser

/**
 * Pure rules for downloads without a tap, Back-button hijacking and HTTPS-first.
 * Mirrored in `utils/browser/hardening.ts`. No Android types.
 */
object DownloadRules {
    /**
     * A download the user asked for: it came from a navigation they typed or tapped ([userLoad]), or a tap ended within
     * [PopupRules.TAP_MS] and no other download used that tap yet ([usesSoFar] is 0). [tapAgeMs] is null with no tap.
     */
    fun tapped(tapAgeMs: Long?, usesSoFar: Int, userLoad: Boolean, samePage: Boolean = false, loading: Boolean = false): Boolean =
        userLoad || (
            tapAgeMs != null && tapAgeMs >= 0 && usesSoFar == 0 &&
                (tapAgeMs <= PopupRules.TAP_MS || (samePage && (tapAgeMs <= VOUCH_MS || loading)))
            )

    // A tap vouches for downloads from the same main-frame document for 30 s
    // (longer while a load that tap started is still in flight). [samePage] is true while the document has not changed since the tap.
    const val VOUCH_MS = 30_000L
}

/** Navigations that follow a real touch or key press. */
object NavRules {
    const val JUMP_MS = 1000L

    /**
     * A main-frame navigation with a user gesture, first of its kind for this touch, within [JUMP_MS] of a touch or key press
     * ([inputAgeMs], null when none) is the user's even when the tap was not on a link. Pop-ups and new windows do not use this.
     */
    fun trustedJump(gesture: Boolean, nthInGesture: Int, inputAgeMs: Long?): Boolean =
        gesture && nthInGesture == 0 && inputAgeMs != null && inputAgeMs in 0..JUMP_MS

    /** A switch applies to the normalized sending site. A tap can vouch for a link, but never for its server hops. */
    fun blocksRedirect(
        sourceHost: String?,
        destinationHost: String?,
        blockedHosts: Set<String>,
        serverRedirect: Boolean,
        trustedTap: () -> Boolean,
    ): Boolean =
        RegistrableHost.siteOf(sourceHost) in blockedHosts &&
            !RegistrableHost.sameSite(sourceHost, destinationHost) &&
            (serverRedirect || !trustedTap())

    /** An automatic app handoff leaves the site even when the app link has no host. */
    fun blocksAppRedirect(
        sourceHost: String?,
        blockedHosts: Set<String>,
        serverRedirect: Boolean,
        trustedTap: () -> Boolean,
    ): Boolean =
        RegistrableHost.siteOf(sourceHost) in blockedHosts && (serverRedirect || !trustedTap())

    fun allowsRedirect(
        sourceHost: String?,
        destinationHost: String?,
        blockedSites: Set<String>,
        pairs: Set<Pair<String, String>>,
    ): Boolean {
        val source = sourceHost?.trim()?.lowercase()?.trimEnd('.') ?: return false
        val destination = destinationHost?.trim()?.lowercase()?.trimEnd('.') ?: return false
        if (RegistrableHost.siteOf(source) !in blockedSites) return false
        // A leading "www." is the same place to a person, so a saved pair matches with or without it. Any other subdomain stays exact.
        val from = source.removePrefix("www.")
        val to = destination.removePrefix("www.")
        return pairs.any { (s, d) -> s.trim().lowercase().trimEnd('.').removePrefix("www.") == from && d.trim().lowercase().trimEnd('.').removePrefix("www.") == to }
    }
}

/** User activation since the previous history entry. Main thread only. */
class ActivationLatch {
    private var armed = false
    fun arm() { armed = true }

    /** True when something armed the latch since the last take; clears it. */
    fun take(): Boolean {
        val a = armed
        armed = false
        return a
    }

    companion object {
        /** Enter, numpad Enter and D-pad centre count as activation (android.view.KeyEvent codes 66, 160, 23). */
        fun isActivationKey(keyCode: Int): Boolean = keyCode == 66 || keyCode == 160 || keyCode == 23
    }
}

object BackRules {
    /**
     * How many entries Back steps over. [userMade] has one flag per history entry (index 0 is the oldest), true when the
     * user made the entry (typed, tapped, reloaded). [current] is the index of the page on screen. Back lands on the
     * nearest earlier entry the user made, or on the first entry. 0 means nothing is behind. An unknown flag counts as made.
     */
    fun steps(userMade: List<Boolean>, current: Int): Int {
        if (current <= 0) return 0
        var i = current - 1
        while (i > 0 && !(userMade.getOrNull(i) ?: true)) i--
        return current - i
    }
}

/** What made each history entry, kept next to WebView's own list. Main thread only. */
class HistoryFlags {
    private val urls = ArrayList<String>()
    private val made = ArrayList<Boolean>()
    private var index = -1

    /** A copy of the flags, kept with a slept tab's saved page state (TabStates). */
    class Snapshot(val urls: List<String>, val made: List<Boolean>, val index: Int)

    /** One flag per entry, oldest first. */
    fun flags(): List<Boolean> = made

    fun clear() {
        urls.clear()
        made.clear()
        index = -1
    }

    fun snapshot(): Snapshot = Snapshot(ArrayList(urls), ArrayList(made), index)

    /** Puts back what [snapshot] copied, for a WebView whose back/forward list was restored from the same moment. */
    fun restore(s: Snapshot) {
        clear()
        if (s.urls.size != s.made.size) return
        urls.addAll(s.urls)
        made.addAll(s.made)
        index = s.index
    }

    /**
     * WebView reported [url] at position [current] of its list (doUpdateVisitedHistory). One step forward to an entry we
     * have not seen is a new entry and takes [userMade]; the same position is a replace or a reload and keeps the flag
     * (true wins); anything else is Back or Forward and keeps what was stored.
     */
    fun visited(url: String, current: Int, userMade: Boolean) {
        if (current < 0) return
        val prev = index
        index = current
        if (current == prev + 1 && (current >= made.size || urls[current] != url)) {
            while (made.size > current) {
                made.removeAt(made.size - 1)
                urls.removeAt(urls.size - 1)
            }
            urls.add(url)
            made.add(userMade)
            return
        }
        while (made.size <= current) {
            urls.add(url)
            made.add(true)
        }
        if (current == prev) {
            urls[current] = url
            if (userMade) made[current] = true
        }
    }

    /** Back should step over the current entry when it is [url] (a failed HTTPS try). */
    fun skipIfUrl(url: String) {
        if (index in 0 until made.size && urls[index] == url) made[index] = false
    }
}

object HttpsFirst {
    private val http = Regex("^http://([^/?#]*)(.*)$", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))

    /** Host of [url], lower case, no port, no trailing dot. Null when there is none. */
    fun hostOf(url: String?): String? {
        val m = Regex("^[a-z][a-z0-9+.-]*://([^/?#]*)", RegexOption.IGNORE_CASE).find(url?.trim() ?: return null) ?: return null
        var a = m.groupValues[1]
        a = a.substring(a.lastIndexOf('@') + 1)
        if (a.startsWith("[")) return a.trimStart('[').substringBefore(']').lowercase()
        return a.substringBefore(':').lowercase().trimEnd('.').ifEmpty { null }
    }

    /**
     * The https:// twin of a main-frame http:// [url], or null when it must stay http: not http, an IP address, a LAN or
     * local name, a port other than 80, a user name in the address, or a host in [fallbackHosts].
     */
    fun upgrade(url: String, fallbackHosts: Set<String>, method: String = "GET"): String? {
        // Only GET is ever upgraded: a form post must not be replayed on another scheme.
        if (!method.equals("GET", ignoreCase = true)) return null
        val m = http.matchEntire(url.trim()) ?: return null
        val authority = m.groupValues[1]
        val rest = m.groupValues[2]
        if (authority.isEmpty() || authority.contains('@') || authority.startsWith("[")) return null
        val colon = authority.indexOf(':')
        val hostPart = if (colon >= 0) authority.substring(0, colon) else authority
        if (colon >= 0) {
            val port = authority.substring(colon + 1)
            if (port != "80" && port.isNotEmpty()) return null
        }
        val h = hostPart.lowercase().trimEnd('.')
        if (h.isEmpty() || LocalHost.parseV4(h) != null || LocalHost.isLanHost(h) || h in fallbackHosts) return null
        return "https://$hostPart$rest"
    }

    /** An https try that has not committed after this long falls back to http (Chrome's HTTPS-Upgrades uses 3 s too). */
    const val TRY_MS = 3000L

    private fun bare(host: String?): String? = host?.removePrefix("www.")

    /** [host] without a leading www., for comparing the hosts a try has touched. */
    fun bareHost(host: String): String = host.removePrefix("www.")

    /** [url] for matching history entries: WebView records `https://host` as `https://host/`, so a bare root gets its slash. */
    fun historyKey(url: String): String {
        val u = url.trim()
        val m = Regex("^([a-z][a-z0-9+.-]*://[^/?#]*)$", RegexOption.IGNORE_CASE).matchEntire(u) ?: return u
        return m.groupValues[1] + "/"
    }

    /** [url] is on [host] (or its www. twin). */
    fun sameHost(host: String?, url: String?): Boolean = host != null && bare(host) == bare(hostOf(url))

    /** An error or SSL failure for [failedUrl] while the upgrade of [pendingHost] had not loaded yet. */
    fun isUpgradeFailure(pendingHost: String?, failedUrl: String?): Boolean = sameHost(pendingHost, failedUrl)

    /**
     * What to tell the user when a main-frame address has no host: `redirectNotFound` when a server redirect led there,
     * `notFound` for an address the user typed or tapped. Neither is a certificate problem.
     */
    fun notFoundReason(viaRedirect: Boolean): String = if (viaRedirect) "redirectNotFound" else "notFound"

    /** The server answered the https try with a redirect to http on the same host: a loop. */
    fun isLoop(pendingHost: String?, redirectUrl: String): Boolean =
        pendingHost != null && redirectUrl.trim().startsWith("http://", ignoreCase = true) && isUpgradeFailure(pendingHost, redirectUrl)
}
