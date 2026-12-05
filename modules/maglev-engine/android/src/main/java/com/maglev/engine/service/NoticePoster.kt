package com.maglev.engine.service

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log

/**
 * The one place that posts and cancels the summary, the batch-done notice and the notifications of single downloads.
 * It belongs to the engine, not to the service, and has a thread of its own that lives as long as the process: the poll
 * that ends the last batch is often the poll that stops the service, and a post queued on the service's handler would
 * be dropped when the service is destroyed. Callers hand over content from any thread; everything below runs on that
 * one thread, so a post can never land after the cancel that was meant to remove it.
 *
 * Android drops updates above about five a second per app, and a dropped one can be the last, which leaves a stale
 * bar. So: the summary posts at most once a second and a single download's notice once every 2 s; across all of them
 * at most 4 posts in any second (the video queue, debrid and the updater share the app's budget), the batch-done
 * notice first, then the summary, then single downloads oldest-waiting first. A post whose content is the same as the
 * last one is skipped. Cancels are never delayed and don't count: they aren't enqueues.
 */
object NoticePoster {
    private const val TAG = "MaglevNotices"

    const val SUMMARY_INTERVAL_MS = 1_000L
    const val CHILD_INTERVAL_MS = 2_000L
    private const val WINDOW_MS = 1_000L
    private const val WINDOW_MAX = 4
    /** A single download's notice is reposted this often, which renews its timeout. */
    private const val KEEP_ALIVE_MS = 10 * 60_000L
    /** The notice of a single download goes by itself this long after its last post, if nothing renews it. */
    const val CHILD_TIMEOUT_MS = 30 * 60_000L
    private const val RECONCILE_MS = 1_000L
    private const val CHILD_WAIT_MS = 250L

    /** Ids of single downloads' notices: their own band, above the debrid one, so no other notice can share an id. */
    const val CHILD_BAND_START = 0x0200_0000
    const val CHILD_BAND_END = CHILD_BAND_START + 0xFFFF

    fun isChildId(id: Int) = id in CHILD_BAND_START..CHILD_BAND_END

    private enum class Prio { BATCH, SUMMARY, CHILD }

    /**
     * What to post: [key] is its content key, [build] makes the notification on the poster's thread. [group]: the
     * summary as a group summary, or a child in that group (One per download).
     */
    private class Request(val key: String, val group: Boolean = false, val build: (Context) -> Notification)

    private class Entry(val id: Int, val prio: Prio, val interval: Long) {
        var wanted: Request? = null
        var waitingSince = 0L
        var lastKey: String? = null
        var lastReq: Request? = null
        var lastPostAt = 0L
        /** The last post was in the group (a child) or its summary. */
        var lastGroup = false
    }

    private var thread: HandlerThread? = null
    private var handler: Handler? = null
    private var ctx: Context? = null

    // Everything below is touched only on the poster's thread.
    private val entries = HashMap<Int, Entry>()
    private val window = ArrayDeque<Long>()
    private var reconcileOn = false
    private var lastReconcileAt = 0L
    /** The summary on screen is a group summary. */
    private var summaryGrouped = false
    /**
     * Children whose cancel waits for the summary to be posted without its group: with the last child gone, Android may
     * remove a group summary, and this one is the service's notification.
     */
    private val deferred = HashSet<Int>()

    private val tickRunnable = Runnable { tick() }

    /**
     * A post handed over before a cancel must never outlive it. Cancels run in queue order here, and each also bumps
     * its id's count (the band's for [cancelBand]) on the caller's thread, so a post handed over under an older count
     * is dropped even if the two calls race onto the queue.
     */
    private val cancelGen = java.util.concurrent.ConcurrentHashMap<Int, Int>()
    private val bandGen = java.util.concurrent.atomic.AtomicInteger()

    @Synchronized
    fun attach(context: Context) {
        if (ctx != null) return
        ctx = context.applicationContext
        val t = HandlerThread("maglev-notices").also { it.start() }
        thread = t
        handler = Handler(t.looper)
    }

    /**
     * Runs [block] on the poster's thread, in the order callers asked. Cancels keep that order too: one that jumped
     * ahead of a post handed over earlier would let that post bring the notice back after it was meant to be gone.
     */
    private fun onThread(block: () -> Unit) {
        val h = handler ?: return
        val r = Runnable {
            try {
                block()
            } catch (t: Throwable) {
                Log.w(TAG, "notice step failed", t)
            }
        }
        h.post(r)
    }

    private fun now() = SystemClock.uptimeMillis()

    // region public API

    /**
     * The summary's next content. Posted at most once a second, the newest content replacing what waits, and skipped
     * when it equals what is showing.
     */
    fun postSummary(notice: DownloadNoticeModel.Notice) {
        submit(Notifications.ID_ONGOING, Prio.SUMMARY, SUMMARY_INTERVAL_MS, Request(notice.contentKey, notice.grouped) { Notifications.ongoing(it, notice) })
    }

    /** The one sound: posted ahead of everything else that waits, and every time it is handed over. */
    fun postBatchDone(done: DownloadBatch.Done, openFile: PendingIntent?) {
        // A batch can end twice with the same names; each must be heard, so the key is never "unchanged".
        val key = "batch:" + SystemClock.elapsedRealtimeNanos()
        submit(Notifications.ID_BATCH_DONE, Prio.BATCH, 0L, Request(key, false) { Notifications.batchDone(it, done, openFile) })
    }

    /**
     * Content for one download's notice, in the child band ([isChildId]). At most one post per 2 s, reposted every 10
     * minutes while unchanged. [key] changes whenever [build]'s result would.
     */
    fun postChild(id: Int, key: String, group: Boolean, build: (Context) -> Notification) {
        require(isChildId(id)) { "not a child id: $id" }
        // The same content in or out of the group is a different post.
        submit(id, Prio.CHILD, CHILD_INTERVAL_MS, Request(if (group) "$key|group" else key, group, build))
    }

    /** Removes a notice at once and forgets anything waiting for it, so a late update can't bring it back. */
    fun cancel(id: Int) {
        cancelGen.merge(id, 1) { a, b -> a + b }
        onThread {
            val e = entries[id]
            if (e != null) {
                e.wanted = null
                e.lastKey = null
                e.lastReq = null
            }
            if (id == Notifications.ID_ONGOING) {
                summaryGrouped = false
                ctx?.let { Notifications.cancel(it, id) }
                flushDeferred()
                return@onThread
            }
            if (!isChildId(id)) {
                ctx?.let { Notifications.cancel(it, id) }
                return@onThread
            }
            entries.remove(id)
            ctx?.let { cancelChildren(it, listOf(id)) }
        }
    }

    /** Cancels every notice in the child band. The batch-done notice is a finished notice and stays. */
    fun cancelBand() {
        bandGen.incrementAndGet()
        onThread {
            // The engine is stopping: nothing is wanted, and no sweep should run until it starts and polls again.
            reconcileOn = false
            val c = ctx ?: return@onThread
            deferred.clear()
            for (id in entries.keys.filter { isChildId(it) }) {
                entries.remove(id)
                Notifications.cancel(c, id)
            }
            for (id in activeBandIds(c)) Notifications.cancel(c, id)
        }
    }

    /** Cancels every notice of the child band that isn't in [ids] (single downloads that left the wanted set). */
    fun retainChildren(ids: Set<Int>) {
        onThread {
            val c = ctx ?: return@onThread
            val gone = entries.keys.filter { isChildId(it) && it !in ids }
            gone.forEach { entries.remove(it) }
            cancelChildren(c, gone)
        }
    }

    /**
     * The engine has started: leftovers of an earlier process can't be told from wanted notices until the first good
     * poll says which downloads still exist, so the sweep waits for [onGoodPoll].
     */
    fun onEngineStarted() {
        onThread { reconcileOn = false }
    }

    /** A poll's list call succeeded: from now on every tick sweeps the child band of what isn't wanted. */
    fun onGoodPoll() {
        onThread {
            if (!reconcileOn) {
                reconcileOn = true
                schedule(now())
            }
        }
    }

    /**
     * The service just called startForeground with its own notification. That post is not the poster's, so it counts
     * towards the budget, and what the poster last posted can no longer be trusted: the first poll's content goes out.
     */
    fun onForegroundStart() {
        onThread {
            val t = now()
            window.addLast(t)
            entries.getOrPut(Notifications.ID_ONGOING) { Entry(Notifications.ID_ONGOING, Prio.SUMMARY, SUMMARY_INTERVAL_MS) }.also {
                it.lastKey = null
                it.lastPostAt = t
            }
        }
    }

    /**
     * The service is gone and took its notification with it. A summary still waiting for its turn must not be posted
     * now: nothing would own it, and an ongoing notification nobody removes would stay. This runs in order behind every
     * post the service handed over before it was destroyed, so it clears them all.
     */
    fun onServiceStopped() {
        onThread {
            entries[Notifications.ID_ONGOING]?.let {
                it.wanted = null
                it.lastKey = null
                it.lastReq = null
            }
            summaryGrouped = false
            ctx?.let { Notifications.cancel(it, Notifications.ID_ONGOING) }
            flushDeferred()
        }
    }

    /**
     * Cancels children whose entries are already gone. While the summary on screen is the group's summary, the last
     * posted children of the group wait in [deferred] until the summary is posted without the group.
     */
    private fun cancelChildren(c: Context, ids: List<Int>) {
        if (ids.isEmpty()) return
        val groupLeft = entries.values.any { it.prio == Prio.CHILD && it.lastKey != null && it.lastGroup }
        if (summaryGrouped && !groupLeft) {
            deferred.addAll(ids)
            return
        }
        ids.forEach { Notifications.cancel(c, it) }
    }

    private fun flushDeferred() {
        val c = ctx ?: return
        deferred.forEach { Notifications.cancel(c, it) }
        deferred.clear()
    }

    /**
     * A grouped summary waits until a child of the group is up, and the group's last child waits to leave it until the
     * summary is out of the group, so Android never holds a group summary on its own.
     */
    private fun waitsForChild(e: Entry): Boolean {
        val req = e.wanted ?: return false
        if (e.id == Notifications.ID_ONGOING) {
            return req.group && entries.values.none { it.prio == Prio.CHILD && it.lastKey != null && it.lastGroup }
        }
        // A child leaving the group (One per download switched off while it stays followed) is the group losing a
        // child: the last one waits, like its cancel, until the summary is posted without the group.
        return e.prio == Prio.CHILD && summaryGrouped && !req.group && e.lastGroup && e.lastKey != null &&
            entries.values.none { it !== e && it.prio == Prio.CHILD && it.lastKey != null && it.lastGroup }
    }

    // endregion

    private fun submit(id: Int, prio: Prio, interval: Long, req: Request) {
        val gen = cancelGen[id] ?: 0
        val band = bandGen.get()
        onThread {
            // A cancel arrived after this was handed over: it already removed the notice, and this must not bring it back.
            if ((cancelGen[id] ?: 0) != gen || (isChildId(id) && bandGen.get() != band)) return@onThread
            // Wanted again before its deferred cancel ran: it stays.
            deferred.remove(id)
            val e = entries.getOrPut(id) { Entry(id, prio, interval) }
            // Android 14 and later let the user swipe the service's notification away while the service runs. The
            // summary comes every poll, so an unchanged one that is no longer on screen is posted again.
            if (id == Notifications.ID_ONGOING && req.key == e.lastKey && !isShowing(id)) e.lastKey = null
            if (req.key == e.lastKey) {
                // Same as what shows: nothing to post, and whatever waited with other content is stale.
                e.wanted = null
                e.lastReq = req
                return@onThread
            }
            if (e.wanted == null) e.waitingSince = now()
            e.wanted = req
            tick()
        }
    }

    /** Posts what is due, sweeps the child band, and sets the next wake-up. */
    private fun tick() {
        val c = ctx ?: return
        val t = now()
        while (window.isNotEmpty() && t - window.first() >= WINDOW_MS) window.removeFirst()

        // A single download's notice that nothing renewed for a while is reposted so its timeout starts again.
        for (e in entries.values) {
            if (e.prio == Prio.CHILD && e.wanted == null && e.lastKey != null && t - e.lastPostAt >= KEEP_ALIVE_MS) {
                e.wanted = e.lastReq
                e.lastKey = null
                e.waitingSince = t
            }
        }

        val due = entries.values
            .filter { it.wanted != null && (it.lastPostAt == 0L || t - it.lastPostAt >= it.interval) }
            .sortedWith(compareBy<Entry>({ it.prio.ordinal }, { it.waitingSince }))
        for (e in due) {
            if (window.size >= WINDOW_MAX) break
            if (waitsForChild(e)) continue
            val req = e.wanted ?: continue
            val ok = try {
                Notifications.post(c, e.id, req.build(c))
            } catch (th: Throwable) {
                Log.w(TAG, "post failed for ${e.id}", th)
                false
            }
            e.wanted = null
            e.lastPostAt = t
            e.lastReq = req
            // Not handed to the system (notifications off): try again with the next content instead of skipping it.
            e.lastKey = if (ok) req.key else null
            e.lastGroup = req.group
            window.addLast(t)
            if (e.id == Notifications.ID_ONGOING && ok) {
                summaryGrouped = req.group
                // The summary is out of the group now: the children it held back can go.
                if (!req.group) flushDeferred()
            } else if (ok && e.prio == Prio.CHILD && req.group) {
                // A replacement child is up in the group, so the group is no longer down to its last children and the
                // ones that waited to leave can go now.
                flushDeferred()
            }
        }

        if (reconcileOn && t - lastReconcileAt >= RECONCILE_MS) {
            lastReconcileAt = t
            reconcile(c, t)
        }
        schedule(t)
    }

    /**
     * Cancels every id in the child band that isn't wanted, which also catches ids left by an earlier process. A wanted
     * one that Android removed (its timeout passed while the phone slept) is posted again.
     */
    private fun reconcile(c: Context, t: Long) {
        val active = activeBandIds(c)
        for (id in active) {
            if (entries[id]?.lastReq == null && id !in deferred) Notifications.cancel(c, id)
        }
        for (e in entries.values) {
            if (e.prio == Prio.CHILD && e.lastKey != null && e.id !in active && t - e.lastPostAt >= 3_000L) {
                e.wanted = e.lastReq
                e.lastKey = null
                e.waitingSince = t
            }
        }
    }

    private fun isShowing(id: Int): Boolean = try {
        val nm = ctx?.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        // Unknown counts as showing: a failed lookup must not turn into a post every second.
        nm?.activeNotifications?.any { it.id == id } ?: true
    } catch (_: Exception) {
        true
    }

    private fun activeBandIds(c: Context): List<Int> = try {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.activeNotifications.map { it.id }.filter { isChildId(it) }
    } catch (_: Exception) {
        emptyList()
    }

    /** The earliest time anything is due: a waiting post's turn, or the window making room. */
    private fun schedule(t: Long) {
        val h = handler ?: return
        var next = Long.MAX_VALUE
        for (e in entries.values) {
            if (e.wanted != null) {
                val turn = if (e.lastPostAt == 0L) t else e.lastPostAt + e.interval
                var at = maxOf(turn, t)
                // Waiting for a child: the child's own post wakes the thread; this only keeps a slow retry.
                if (waitsForChild(e)) at = maxOf(at, t + CHILD_WAIT_MS)
                if (window.size >= WINDOW_MAX) at = maxOf(at, window.first() + WINDOW_MS)
                next = minOf(next, at)
            } else if (e.prio == Prio.CHILD && e.lastKey != null) {
                next = minOf(next, e.lastPostAt + KEEP_ALIVE_MS)
            }
        }
        // The sweep wakes the thread by itself only while single downloads' notices exist; otherwise it rides on the next post.
        if (reconcileOn && entries.values.any { it.prio == Prio.CHILD }) next = minOf(next, lastReconcileAt + RECONCILE_MS)
        h.removeCallbacks(tickRunnable)
        if (next == Long.MAX_VALUE) return
        h.postAtTime(tickRunnable, next)
    }
}
