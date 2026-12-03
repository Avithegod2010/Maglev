package com.maglev.engine.videosites.signin

import android.content.Context

/**
 * Two small things that live in memory only, so a process that Android closed simply forgets them:
 *
 * - The Quick card's one-shot **sign-in tickets**: `issue(site)` makes 128 random bits kept for 2 minutes;
 *   `take(ticket)` answers the site once and deletes the ticket. A `maglev://` link from anywhere else has no ticket
 *   Kotlin issued, so it can't open the sign-in tab.
 * - The sign-in tab's **cookie notes** (`signInBeginTab`, `signInRecordTab`): the (domain, name) of each cookie the jar
 *   held for the site when the tab's first page had loaded, so only a cookie that appeared after that counts as a sign-in, and only a sign-in cookie (see `SignInCookies.signedInSince`).
 */
object SignInTickets {
    const val TTL_MS = 2 * 60 * 1000L
    private const val MAX_TICKETS = 64

    private class Ticket(val site: String, val expiresAt: Long)
    private class Note(val token: String, val names: Set<String>)

    private val lock = Any()
    private val tickets = LinkedHashMap<String, Ticket>()
    private val notes = HashMap<String, Note>()

    internal var clock: () -> Long = { System.currentTimeMillis() }

    private fun dropExpired(now: Long) {
        tickets.entries.removeAll { it.value.expiresAt <= now }
    }

    /** A ticket for [site], good for [TTL_MS], once. */
    fun issue(site: String): String = synchronized(lock) {
        val now = clock()
        dropExpired(now)
        while (tickets.size >= MAX_TICKETS) tickets.remove(tickets.keys.first())
        val t = SignInFiles.randomHex(16)
        tickets[t] = Ticket(site, now + TTL_MS)
        t
    }

    /** The site [ticket] was issued for, once; null for an unknown, used or expired ticket. */
    fun take(ticket: String?): String? {
        if (ticket == null) return null
        return synchronized(lock) {
            dropExpired(clock())
            tickets.remove(ticket)?.site
        }
    }

    /**
     * `signInBeginTab`: notes what the jar holds for [site] now, under a new token. Opening the tab again replaces the note.
     * `SIGN_IN_BROWSER_UNSUPPORTED` without `GET_COOKIE_INFO`. Holds no lock while it reads the jar.
     */
    fun beginTab(site: String): String {
        val names = SignInCookies.noteNames(site)
        val token = SignInFiles.randomHex(16)
        synchronized(lock) { notes[site] = Note(token, names) }
        return token
    }

    /**
     * `signInRecordTab`: when the jar now holds a cookie for [site] that the note didn't, records "signed in here" (and for
     * `youtube.com` clears the stale flag) and returns true. Otherwise, or when the note is gone (an unknown token, Android
     * closed Maglev), records nothing and returns false. The note is dropped when the token matches.
     */
    fun recordTab(c: Context, site: String, token: String?): Boolean {
        val note = synchronized(lock) {
            val n = notes[site]
            if (n != null && n.token == token) notes.remove(site) else null
        } ?: return false
        val signedIn = try { SignInCookies.signedInSince(note.names, site) } catch (_: SignInException) { return false }
        if (!signedIn) return false
        SignInStore.recordHere(c, site)
        if (site == SignInSites.YOUTUBE) SignInStore.setYtStale(c, false)
        return true
    }
}
