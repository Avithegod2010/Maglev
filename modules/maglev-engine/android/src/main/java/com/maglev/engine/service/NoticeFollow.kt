package com.maglev.engine.service

import android.content.Context
import com.maglev.engine.service.DownloadNoticeModel.Item
import com.maglev.engine.service.DownloadNoticeModel.Kind
import com.maglev.engine.service.DownloadNoticeModel.Phase

/**
 * Which downloads get a notification of their own. The user's choice (and the big-download rule) is kept in
 * SharedPreferences so it survives Android restarting the service; the pure rules below take plain values so the JVM
 * tests can check them.
 *
 * A key is followed when the user turned it on, or when the big-download switch is on, its size is known to be over
 * 1 GiB and the user hasn't turned it off. At most [MAX_SHOWN] have a notice at once, newest-followed first; the rest
 * stay in the summary until a slot frees.
 */
object NoticeFollow {
    private const val PREFS = "maglev_notice_follow"
    private const val KEY_FOLLOWED = "followed"
    private const val KEY_UNFOLLOWED = "unfollowed"
    private const val AT_PREFIX = "at:"

    /** The setting's own file; the setting page writes it, this only reads it. Off until something sets it. */
    const val SETTINGS_PREFS = "maglev_notice"
    const val KEY_BIG_OWN = "bigDownloadOwnNotice"

    /** Over this many bytes (1 GiB) a download is "big". An unknown size never is. */
    const val BIG_BYTES = 1_073_741_824L
    const val MAX_SHOWN = 5

    fun isBig(totalBytes: Long) = totalBytes > BIG_BYTES

    /**
     * A torrent with every byte in that isn't seeding yet (paused, or waiting for Wi-Fi to seed). It has nothing left to
     * download, so it is treated as finished. A link download at 100% may still be checking its file, so it isn't.
     */
    private fun seedOnly(i: Item) = i.kind == Kind.TORRENT && i.finished

    /** Phases whose item gets a notice of its own: unfinished, not stopped for good, and known by name. */
    private fun hasChildPhase(i: Item, initGivenUp: Boolean) = !i.errored && !seedOnly(i) && when (i.phase) {
        Phase.DOWNLOADING, Phase.QUEUED, Phase.CHECKING, Phase.PAUSED, Phase.PAUSED_RULE -> true
        // The summary stops counting a torrent stuck without metadata after 10 minutes; so does its own notice.
        Phase.INITIALIZING -> !initGivenUp
        Phase.SEEDING, Phase.READING -> false
    }

    /** Every unfinished item that is followed, by the user's choice or by the big rule. */
    fun effective(items: List<Item>, followed: Set<String>, unfollowed: Set<String>, bigOwn: Boolean): Set<String> {
        val out = HashSet<String>()
        for (i in items) {
            // A finished torrent waiting to seed has nothing left to download, so it never gets a notice of its own.
            if (i.errored || seedOnly(i) || i.phase == Phase.SEEDING || i.phase == Phase.READING) continue
            if (i.key in followed || (bigOwn && isBig(i.total) && i.key !in unfollowed)) out.add(i.key)
        }
        return out
    }

    /**
     * The items that get a notice now: followed, not swiped away, newest-followed first, at most [MAX_SHOWN]. A
     * follow with no time (the big rule's) sorts after explicit ones, then by when the item was added.
     */
    fun pick(items: List<Item>, effective: Set<String>, followedAt: Map<String, Long>, dismissed: Set<String>, initGivenUp: Boolean): List<Item> =
        items
            .filter { it.key in effective && it.key !in dismissed && hasChildPhase(it, initGivenUp) }
            .sortedWith(compareByDescending<Item> { followedAt[it.key] ?: 0L }.thenByDescending { it.addedAt })
            .take(MAX_SHOWN)

    /**
     * One per download: the first [MAX_SHOWN] unfinished items in the rows' order, each with a notice of its own. The
     * user's follows and the big rule don't apply in this mode (they are kept for when the user switches back); a
     * notice swiped away stays away until the item ends, as a followed one does.
     */
    fun pickEach(items: List<Item>, dismissed: Set<String>, initGivenUp: Boolean): List<Item> =
        DownloadNoticeModel.inRowOrder(items.filter { hasChildPhase(it, initGivenUp) && it.key !in dismissed }).take(MAX_SHOWN)

    /**
     * The keys that may stay stored: still in the list and not finished, failed or seeding. [hold] are keys the list
     * shows in a state the model has no phase for (a torrent being moved), which is not an end.
     */
    fun keep(items: List<Item>, hold: Set<String>): Set<String> =
        items.filter { !it.errored && !seedOnly(it) && it.phase != Phase.SEEDING }.map { it.key }.toSet() + hold

    // region stored state

    private val lock = Any()
    private var loaded = false
    private var followed: Set<String> = emptySet()
    private var unfollowed: Set<String> = emptySet()
    private var followedAt: Map<String, Long> = emptyMap()
    /** Swiped away this process: not shown again until the item ends or the user turns follow on again. */
    private val dismissed = HashSet<String>()

    private fun load(c: Context) {
        if (loaded) return
        val p = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        followed = p.getStringSet(KEY_FOLLOWED, null)?.toSet() ?: emptySet()
        unfollowed = p.getStringSet(KEY_UNFOLLOWED, null)?.toSet() ?: emptySet()
        followedAt = p.all.filterKeys { it.startsWith(AT_PREFIX) }.mapNotNull { (k, v) ->
            (v as? Long)?.let { k.removePrefix(AT_PREFIX) to it }
        }.toMap()
        loaded = true
    }

    private fun save(c: Context) {
        val e = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        e.putStringSet(KEY_FOLLOWED, followed).putStringSet(KEY_UNFOLLOWED, unfollowed)
        // Drop the times of keys no longer followed, so the file doesn't grow.
        val p = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        for (k in p.all.keys) if (k.startsWith(AT_PREFIX) && k.removePrefix(AT_PREFIX) !in followedAt) e.remove(k)
        for ((k, v) in followedAt) e.putLong(AT_PREFIX + k, v)
        e.apply()
    }

    private fun bigOwn(c: Context) =
        c.applicationContext.getSharedPreferences(SETTINGS_PREFS, Context.MODE_PRIVATE).getBoolean(KEY_BIG_OWN, false)

    /** The user turned follow on or off for [key]. Turning it on also brings back a notice they swiped away. */
    fun set(c: Context, key: String, on: Boolean, nowMs: Long) = synchronized(lock) {
        load(c)
        if (on) {
            followed = followed + key
            unfollowed = unfollowed - key
            followedAt = followedAt + (key to nowMs)
            dismissed.remove(key)
        } else {
            followed = followed - key
            // Remembered, so the big rule doesn't switch it back on.
            unfollowed = unfollowed + key
            followedAt = followedAt - key
        }
        save(c)
    }

    /** The notice was swiped away: a "not now". The stored follow stays. */
    fun dismiss(key: String) = synchronized(lock) { dismissed.add(key) }

    /** One per download's children this poll. Call after [onPoll], which forgets the swipes of items that ended. */
    fun eachNow(items: List<Item>, initGivenUp: Boolean): List<Item> = synchronized(lock) { pickEach(items, dismissed, initGivenUp) }

    /** What the menu's switch shows: every unfinished item that is followed, the big rule included. */
    fun effectiveNow(c: Context, items: List<Item>): Set<String> = synchronized(lock) {
        load(c)
        effective(items, followed, unfollowed, bigOwn(c))
    }

    /**
     * One poll whose list call succeeded: forgets what ended, then says which items get a notice. Pruning only here,
     * so an empty list from a half-started engine can never wipe the user's choices.
     */
    fun onPoll(c: Context, items: List<Item>, hold: Set<String>, initGivenUp: Boolean): List<Item> = synchronized(lock) {
        load(c)
        val keepKeys = keep(items, hold)
        val f = followed.filter { it in keepKeys }.toSet()
        val u = unfollowed.filter { it in keepKeys }.toSet()
        if (f.size != followed.size || u.size != unfollowed.size) {
            followed = f
            unfollowed = u
            followedAt = followedAt.filterKeys { it in f }
            save(c)
        }
        dismissed.retainAll(keepKeys)
        val eff = effective(items, followed, unfollowed, bigOwn(c))
        pick(items, eff, followedAt, dismissed, initGivenUp)
    }

    // endregion
}

/**
 * Notification ids for followed downloads: `0x0200_0000 + (key.hashCode() and 0xFFFF)`, and the next free one in the
 * band when two keys land on the same. Kept in memory; after a restart ids may move, and the poster's sweep removes
 * the old ones. Only the poll thread asks, but the lock keeps tests and any other caller safe.
 */
object NoticeIds {
    private val ids = HashMap<String, Int>()

    @Synchronized
    fun idFor(key: String): Int {
        ids[key]?.let { return it }
        val span = NoticePoster.CHILD_BAND_END - NoticePoster.CHILD_BAND_START + 1
        val taken = ids.values.toSet()
        var id = NoticePoster.CHILD_BAND_START + (key.hashCode() and 0xFFFF)
        var tries = 0
        while (id in taken && tries < span) {
            id = if (id >= NoticePoster.CHILD_BAND_END) NoticePoster.CHILD_BAND_START else id + 1
            tries++
        }
        ids[key] = id
        return id
    }

    /** Forgets the ids of keys that are no longer wanted, so they can be reused. */
    @Synchronized
    fun retain(keys: Set<String>) {
        ids.keys.retainAll(keys)
    }

    @Synchronized
    fun clear() = ids.clear()
}
