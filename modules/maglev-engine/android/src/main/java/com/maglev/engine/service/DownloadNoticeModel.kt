package com.maglev.engine.service

/**
 * What the download notifications say, worked out from the engine's lists with no Android types so the JVM tests can
 * check it. [build] makes the summary; [DownloadBatch] counts what finished and says when to make the one sound.
 * [TransferSummary] is unchanged and still drives the service and restart decisions; the notification reads this.
 *
 * Items carry a key: `t:<id>` for a torrent, `d:<id>` for a link download, `v:<id>` for a video still being read.
 */
object DownloadNoticeModel {
    enum class Kind { TORRENT, VIDEO, LINK }

    enum class Phase { DOWNLOADING, QUEUED, CHECKING, INITIALIZING, SEEDING, PAUSED, PAUSED_RULE, READING }

    /**
     * One row of the lists. [total] 0 means the size is unknown. [paused] covers a pause by the user and by the
     * schedule; [PAUSED_RULE] is a wait on Wi-Fi, battery, charging, VPN or storage, which goes on by itself.
     * [errored] items are stopped for good and are never on the way.
     */
    data class Item(
        val key: String,
        val name: String,
        val kind: Kind,
        val phase: Phase,
        val done: Long = 0,
        val total: Long = 0,
        val downBps: Long = 0,
        val upBps: Long = 0,
        val etaSecs: Long = -1,
        val addedAt: Long = 0,
        val errored: Boolean = false,
        /** What holds a [Phase.PAUSED_RULE] item (`wifi_only`, `battery`, ...), so its own notice can say why. */
        val pausedBy: String? = null,
        /** The engine says every byte is in: a torrent can say so while paused, before it starts seeding. */
        val complete: Boolean = false,
        /** A link download checking or converting its file: the engine ignores Pause then, so no Pause button is offered. */
        val verifying: Boolean = false,
    ) {
        /** Every byte is in: a torrent paused by a rule in this state is a seed waiting, not a download. */
        val finished: Boolean get() = complete || (total > 0 && done >= total)
    }

    /** A video the Quick card is still reading. It has no key of its own until it becomes a download. */
    data class Reading(val id: String, val host: String, val createdAt: Long)

    /** A finished item of the open batch, shown as a full slot. */
    data class Saved(val key: String, val name: String, val size: Long, val kind: Kind, val at: Long)

    data class Seg(val length: Int, val color: Int)

    /** One download's part of the bar: one or two segments, 100 long in all. */
    data class Slot(val segs: List<Seg>)

    /**
     * Everything [Notifications.ongoing] needs. [title] and [text] are the collapsed view, [rows] the expanded one
     * (at most 3 and a "+N more"). [slots] are drawn on Android 16, [barPct] on older Android (-1 is indeterminate).
     */
    data class Notice(
        val title: String,
        val text: String,
        val rows: List<String>,
        val showBar: Boolean,
        val slots: List<Slot>,
        val indeterminate: Boolean,
        val barPct: Int,
        val chip: String?,
        val promote: Boolean,
        val publicTitle: String,
        val publicText: String,
        val pauseAll: Boolean,
        val resumeAll: Boolean,
        val openLabel: String,
        /** Key of the one item a tap opens, or null for Transfers. */
        val tapKey: String?,
        /** A route of its own (`free-space`), or null. */
        val tapRoute: String?,
        /** Boost's line for the header, or null. */
        val boostText: String? = null,
        /** Boost is running or waiting for mobile data, so Stop boost is offered when an action slot is free. */
        val boostStoppable: Boolean = false,
        /** One per download with at least one child showing: this is the group's summary. */
        val grouped: Boolean = false,
    ) {
        /** The text of the expanded view: the line under the title, then the rows. */
        val expandedText: String get() = (listOf(text).filter { it.isNotEmpty() } + rows).joinToString("\n")

        /** The one progress value of the Android 16 bar: every slot full. */
        val progressMax: Int get() = slots.sumOf { it.segs.sumOf { s -> s.length } }

        /** Same content, same key: a post with an unchanged key is skipped by the poster. */
        val contentKey: String get() = toString()
    }

    const val MAX_ROWS = 3
    const val MAX_SLOTS = 5
    const val SLOT_LEN = 100
    /** A done or rest part shorter than this is folded into its neighbour so no segment is too short to draw. */
    const val MIN_PART = 4

    const val TORRENT_DONE = 0xFF00E5FF.toInt()
    const val VIDEO_DONE = 0xFF00A3B5.toInt()
    const val LINK_DONE = 0xFF5E9DA6.toInt()
    const val TRACK = 0xFF454A4E.toInt()
    const val REST_DONE = 0xFF8A9196.toInt()

    fun keyOfTorrent(id: String) = "t:$id"
    fun keyOfDownload(id: String) = "d:$id"
    fun keyOfReading(id: String) = "v:$id"

    /** How many of [items] are paused by you and in [held], the keys Pause all stopped. */
    fun pausedByAllCount(items: List<Item>, held: Set<String>): Int =
        if (held.isEmpty()) 0 else items.count { !it.errored && it.phase == Phase.PAUSED && it.key in held }

    /** The id after the `t:` / `d:` prefix, or null for a video being read. */
    fun idOf(key: String): String? = if (key.startsWith("t:") || key.startsWith("d:")) key.substring(2) else null

    /**
     * The route a tap on one item opens, with the id still raw (the caller encodes it). Null for a video being read.
     * A link download's id (`dl_…`) goes through the torrent route too: the app turns it into the download's own page.
     */
    fun routeOf(key: String): Pair<String, String>? = idOf(key)?.let { "torrent" to it }

    private fun long(v: Any?): Long = (v as? Number)?.toLong() ?: 0L

    private fun pausedPhase(by: Any?): Phase = when (by) {
        null, "user", "schedule" -> Phase.PAUSED
        else -> Phase.PAUSED_RULE
    }

    /** Torrents, link downloads and the videos still being read, as items. Rows in a state nothing here shows are left out. */
    fun items(
        torrents: List<Map<String, Any?>>,
        downloads: List<Map<String, Any?>>,
        reading: List<Reading>,
    ): List<Item> {
        val out = ArrayList<Item>()
        for (t in torrents) {
            val id = t["id"] as? String ?: continue
            val state = t["state"] as? String
            val phase = when (state) {
                "DOWNLOADING" -> Phase.DOWNLOADING
                "QUEUED" -> Phase.QUEUED
                "CHECKING" -> Phase.CHECKING
                "INITIALIZING" -> Phase.INITIALIZING
                "SEEDING" -> Phase.SEEDING
                "PAUSED" -> pausedPhase(t["paused_by"])
                else -> null
            }
            // A torrent with an error that isn't running is stopped for good. One still moving, or being moved, is not.
            val errored = t["error"] != null && (phase == null || phase == Phase.PAUSED) && state != "MOVING"
            if (phase == null && !errored) continue
            out.add(
                Item(
                    keyOfTorrent(id), t["name"] as? String ?: id, Kind.TORRENT, phase ?: Phase.PAUSED,
                    done = long(t["progress_bytes"]), total = long(t["total_bytes"]),
                    downBps = long(t["down_bps"]), upBps = long(t["up_bps"]),
                    etaSecs = (t["eta_secs"] as? Number)?.toLong() ?: -1L,
                    addedAt = long(t["added_at"]), errored = errored, pausedBy = t["paused_by"] as? String,
                    complete = t["finished"] == true,
                ),
            )
        }
        for (d in downloads) {
            val id = d["id"] as? String ?: continue
            val state = d["state"] as? String
            val phase = when (state) {
                "downloading", "resolving", "verifying" -> Phase.DOWNLOADING
                "queued" -> Phase.QUEUED
                "paused" -> pausedPhase(d["paused_by"])
                else -> null
            }
            // A download that needs a new link has stopped as surely as one with an error: the batch counts it as
            // stopped instead of letting "All saved" hide it.
            val errored = state == "error" || state == "needs_link"
            if (phase == null && !errored) continue
            val kind = if (d["from_read"] == true || d["site"] != null) Kind.VIDEO else Kind.LINK
            out.add(
                Item(
                    keyOfDownload(id), d["name"] as? String ?: id, kind, phase ?: Phase.PAUSED,
                    done = long(d["downloaded"]), total = long(d["size"]),
                    downBps = long(d["down_bps"]), upBps = 0,
                    etaSecs = (d["eta"] as? Number)?.toLong() ?: -1L,
                    addedAt = long(d["added_at"]), errored = errored, pausedBy = d["paused_by"] as? String,
                    verifying = state == "verifying",
                ),
            )
        }
        for (r in reading) {
            out.add(Item(keyOfReading(r.id), r.host, Kind.VIDEO, Phase.READING, addedAt = r.createdAt))
        }
        return out
    }

    private fun kindColor(k: Kind) = when (k) {
        Kind.TORRENT -> TORRENT_DONE
        Kind.VIDEO -> VIDEO_DONE
        Kind.LINK -> LINK_DONE
    }

    /** True for what the summary counts as on the way. A given-up INITIALIZING torrent doesn't count. */
    private fun onWayPhase(p: Phase, initGivenUp: Boolean) = when (p) {
        Phase.DOWNLOADING, Phase.QUEUED, Phase.CHECKING, Phase.READING -> true
        Phase.INITIALIZING -> !initGivenUp
        else -> false
    }

    /** The expanded rows' order: downloading by speed (newest on a tie), reading, queued, then seeding. */
    private fun rank(i: Item) = when (i.phase) {
        Phase.DOWNLOADING -> 0
        Phase.READING -> 1
        Phase.SEEDING -> 3
        else -> 2
    }

    /** [items] in the expanded rows' order, which is also the order One per download picks its children in. */
    fun inRowOrder(items: List<Item>): List<Item> = items.sortedWith(ROW_ORDER)

    private val ROW_ORDER: Comparator<Item> = Comparator { a, b ->
        val r = rank(a).compareTo(rank(b))
        when {
            r != 0 -> r
            a.phase == Phase.DOWNLOADING -> {
                val s = b.downBps.compareTo(a.downBps)
                if (s != 0) s else b.addedAt.compareTo(a.addedAt)
            }
            a.phase == Phase.SEEDING -> {
                val s = b.upBps.compareTo(a.upBps)
                if (s != 0) s else b.addedAt.compareTo(a.addedAt)
            }
            else -> b.addedAt.compareTo(a.addedAt)
        }
    }

    private fun pctOf(done: Long, total: Long): Int =
        if (total > 0) ((done.coerceAtLeast(0) * 100) / total).toInt().coerceIn(0, 100) else -1

    /**
     * The slot for a bar part that is [pct] done (-1: nothing known). Under [MIN_PART] done is an empty slot, and
     * under [MIN_PART] left is a full one, so 1% and 99% both still draw.
     */
    fun slotFor(pct: Int, color: Int): Slot = when {
        pct < MIN_PART -> Slot(listOf(Seg(SLOT_LEN, TRACK)))
        SLOT_LEN - pct < MIN_PART -> Slot(listOf(Seg(SLOT_LEN, color)))
        else -> Slot(listOf(Seg(pct, color), Seg(SLOT_LEN - pct, TRACK)))
    }

    private fun slotOf(i: Item): Slot = when (i.phase) {
        Phase.SEEDING -> Slot(listOf(Seg(SLOT_LEN, kindColor(i.kind))))
        Phase.READING -> Slot(listOf(Seg(SLOT_LEN, TRACK)))
        else -> slotFor(pctOf(i.done, i.total), kindColor(i.kind))
    }

    /** True when the item's slot says how far it is (so the bar is not "indeterminate"). */
    private fun known(i: Item) = i.phase == Phase.SEEDING || (i.phase != Phase.READING && i.total > 0)

    /**
     * At most [MAX_SLOTS] slots. Past that the first four keep their own and the fifth is "the rest": the summed done
     * over the summed total of everything else, in the lighter tint.
     */
    fun slotsFor(shown: List<Item>, saved: List<Saved>): List<Slot> {
        val all = saved.map { Slot(listOf(Seg(SLOT_LEN, kindColor(it.kind)))) to it.key } + shown.map { slotOf(it) to it.key }
        if (all.size <= MAX_SLOTS) return all.map { it.first }
        val own = all.take(MAX_SLOTS - 1).map { it.first }
        val restKeys = all.drop(MAX_SLOTS - 1).map { it.second }.toSet()
        val rest = shown.filter { it.key in restKeys }
        // A saved item past the fourth slot is done in full: it adds its whole size to both sides, or nothing when unknown.
        val savedRest = saved.filter { it.key in restKeys && it.size > 0 }
        val done = rest.filter { it.total > 0 }.sumOf { it.done.coerceAtMost(it.total) } + savedRest.sumOf { it.size }
        val total = rest.filter { it.total > 0 }.sumOf { it.total } + savedRest.sumOf { it.size }
        return own + slotFor(pctOf(done, total), REST_DONE)
    }

    /** Download speed over [items]. */
    private fun speedOf(items: List<Item>) = items.filter { it.phase == Phase.DOWNLOADING }.sumOf { it.downBps }

    /**
     * Seconds left over everything on the way, or -1 when it can't be said: something is not downloading (its time is
     * unknown), a downloading item's size is unknown, or nothing moves. One download keeps the engine's own figure.
     */
    fun etaSecs(onWay: List<Item>): Long {
        if (onWay.isEmpty() || onWay.any { it.phase != Phase.DOWNLOADING }) return -1
        if (onWay.size == 1) return onWay[0].etaSecs
        if (onWay.any { it.total <= 0 }) return -1
        val speed = speedOf(onWay)
        if (speed <= 0) return -1
        val left = onWay.sumOf { (it.total - it.done).coerceAtLeast(0) }
        return left / speed
    }

    private fun rowOf(i: Item): String = when (i.phase) {
        Phase.DOWNLOADING -> DownloadNoticeText.rowDownloading(i.name, pctOf(i.done, i.total), i.done)
        Phase.SEEDING -> DownloadNoticeText.rowSeeding(i.name, i.upBps)
        Phase.READING -> DownloadNoticeText.rowReading(i.name)
        Phase.CHECKING -> DownloadNoticeText.rowChecking(i.name)
        Phase.INITIALIZING -> DownloadNoticeText.rowLooking(i.name)
        else -> DownloadNoticeText.rowQueued(i.name)
    }

    /** The first button of a followed item's own notice: Pause while it runs or waits, Resume once the user paused it, none while it cannot pause. */
    enum class ChildAction { PAUSE, RESUME, NONE }

    /** One followed download's own notice. [slot] is its bar; [pct] -1 means the size is unknown (a moving bar). */
    data class Child(
        val key: String,
        val title: String,
        val text: String,
        val slot: Slot,
        val pct: Int,
        val action: ChildAction,
        val publicText: String,
    ) {
        /** Same content, same key: the poster skips a post whose key hasn't changed. */
        val contentKey: String get() = toString()
    }

    /** The notice a followed item gets: its name, one line of state, one bar. Items with no phase of its own never come here. */
    fun childOf(i: Item): Child {
        // Every byte is in while a file is checked or converted: a full bar and no speed would say nothing about what is left.
        val pct = if (i.verifying) -1 else pctOf(i.done, i.total)
        val text = when (i.phase) {
            Phase.DOWNLOADING -> if (i.verifying) DownloadNoticeText.CHILD_FINISHING else DownloadNoticeText.oneText(pct, i.downBps, i.etaSecs)
            Phase.PAUSED -> DownloadNoticeText.childPaused(pct)
            Phase.PAUSED_RULE -> DownloadNoticeText.childWaitingRule(i.pausedBy, pct)
            Phase.CHECKING -> DownloadNoticeText.CHILD_CHECKING
            Phase.INITIALIZING -> DownloadNoticeText.CHILD_LOOKING
            else -> DownloadNoticeText.CHILD_QUEUED
        }
        return Child(
            key = i.key,
            title = i.name,
            text = text,
            slot = if (i.verifying) slotFor(-1, kindColor(i.kind)) else slotOf(i),
            pct = pct,
            action = when {
                i.phase == Phase.PAUSED -> ChildAction.RESUME
                i.verifying -> ChildAction.NONE
                else -> ChildAction.PAUSE
            },
            publicText = DownloadNoticeText.publicChild(pct),
        )
    }

    /**
     * The summary notification. [followed] holds the keys that have a notification of their own: they leave the
     * counts, rows and bar. [saved] is the open batch's finished items. [s] says what the engine as a whole is doing
     * and covers the states with nothing on the way.
     */
    fun build(items: List<Item>, followed: Set<String>, s: TransferSummary, saved: List<Saved>): Notice {
        val initGivenUp = s.initializing == 0
        val live = items.filter { !it.errored }
        val onWay = live.filter { onWayPhase(it.phase, initGivenUp) && it.key !in followed }
        val followedWay = live.filter { onWayPhase(it.phase, initGivenUp) && it.key in followed }
        val seeding = live.filter { it.phase == Phase.SEEDING }
        val reading = onWay.count { it.phase == Phase.READING }
        val downloading = onWay.filter { it.phase == Phase.DOWNLOADING }
        val pauseAll = s.busy > 0
        // Resume all starts only what Pause all stopped: with nothing of that kind it would do nothing.
        val resumeAll = s.pausedByAll > 0
        val storageFull = s.busy == 0 && s.pausedByRules > 0 && s.ruleReason == "storage_full"
        val route = if (storageFull) "free-space" else null

        fun state(title: String, text: String, tapKey: String? = null) = Notice(
            title, text, emptyList(), false, emptyList(), false, -1, null, false,
            title, "", pauseAll, resumeAll, DownloadNoticeText.OPEN_MAGLEV, tapKey, route,
            boostText = s.boostText, boostStoppable = s.boostStoppable,
        )

        if (onWay.isEmpty()) {
            if (followedWay.isNotEmpty()) {
                val t = DownloadNoticeText.everyOwnTitle(followedWay.size)
                return state(t, DownloadNoticeText.EACH_HAS_OWN)
            }
            // One seeding torrent and nothing downloading: the tap opens its page, as it did before.
            return state(DownloadNoticeText.stateTitle(s), DownloadNoticeText.stateText(s), seeding.singleOrNull()?.key)
        }

        val nonReading = onWay.size - reading
        val mixed = seeding.isNotEmpty() || reading > 0
        val speed = speedOf(onWay)
        val eta = etaSecs(onWay)
        val oneDownload = !mixed && saved.isEmpty() && onWay.size == 1 && downloading.size == 1
        val only = if (oneDownload) downloading[0] else null

        val title: String
        val text: String
        var publicTitle: String? = null
        when {
            mixed -> {
                title = DownloadNoticeText.mixedTitle(nonReading, seeding.size, reading, saved.size)
                text = DownloadNoticeText.mixedText(speed, seeding.sumOf { it.upBps })
            }
            saved.isNotEmpty() -> {
                title = DownloadNoticeText.savedTitle(onWay.size, saved.size)
                text = DownloadNoticeText.speedEtaText(speed, eta)
            }
            only != null -> {
                title = only.name
                text = DownloadNoticeText.oneText(pctOf(only.done, only.total), only.downBps, only.etaSecs)
                publicTitle = DownloadNoticeText.publicOnWay(1, only.downBps)
            }
            downloading.isNotEmpty() -> {
                title = DownloadNoticeText.severalTitle(onWay.size, speed, eta)
                text = ""
                publicTitle = DownloadNoticeText.publicOnWay(onWay.size, speed)
            }
            else -> {
                // Only queued, checking or looking for info: the engine's own words, with the bar of what is known. The
                // engine's counts still hold the downloads that have their own notice; with those left out, no name can
                // reach this title (or the lock screen, which shows it).
                val rest = s.copy(downloading = 0, primaryName = null, primaryEtaSecs = -1, downloadingPct = -1)
                title = DownloadNoticeText.stateTitle(rest)
                text = DownloadNoticeText.stateText(rest)
            }
        }

        // Seeding items get a slot and a row only while something else is on the way (that is always true here). One
        // that finished in this batch already has its full slot among the saved ones, so it is not shown twice.
        val savedKeys = saved.map { it.key }.toSet()
        val shown = (onWay + seeding.filter { it.key !in savedKeys }).sortedWith(ROW_ORDER)
        val rowItems = if (shown.size > 1 || mixed) shown else emptyList()
        val rows = if (rowItems.size > MAX_ROWS) {
            rowItems.take(MAX_ROWS).map { rowOf(it) } + DownloadNoticeText.moreRow(rowItems.size - MAX_ROWS)
        } else {
            rowItems.map { rowOf(it) }
        }

        val slots = slotsFor(shown, saved)
        val indeterminate = saved.isEmpty() && shown.none { known(it) }

        val barItems = if (downloading.isNotEmpty()) downloading else onWay.filter { it.phase != Phase.READING }
        val withSize = barItems.filter { it.total > 0 }
        val totalSize = withSize.sumOf { it.total }
        val barPct = if (totalSize > 0) pctOf(withSize.sumOf { it.done.coerceAtMost(it.total) }, totalSize) else -1
        val chipPct = if (downloading.isNotEmpty()) {
            val d = downloading.filter { it.total > 0 }
            val tot = d.sumOf { it.total }
            if (tot > 0) pctOf(d.sumOf { it.done.coerceAtMost(it.total) }, tot) else -1
        } else {
            -1
        }

        val tapKey = if (downloading.size == 1 && onWay.size == 1) downloading[0].key else null

        return Notice(
            title = title,
            text = text,
            rows = rows,
            showBar = true,
            slots = if (indeterminate) listOf(Slot(listOf(Seg(SLOT_LEN, TORRENT_DONE)))) else slots,
            indeterminate = indeterminate,
            barPct = barPct,
            chip = if (chipPct >= 0) "$chipPct%" else null,
            promote = downloading.isNotEmpty(),
            publicTitle = publicTitle ?: title,
            publicText = if (publicTitle != null) DownloadNoticeText.UNLOCK_TO_SEE_MORE else "",
            pauseAll = pauseAll,
            resumeAll = resumeAll,
            openLabel = if (saved.isNotEmpty()) DownloadNoticeText.OPEN else DownloadNoticeText.OPEN_MAGLEV,
            tapKey = tapKey,
            tapRoute = route,
            boostText = s.boostText,
            boostStoppable = s.boostStoppable,
        )
    }
}

/**
 * Counts what finishes while things are on the way, so one notification with one sound can say so when it is over.
 * A batch opens when something is on the way (followed items included) or a finish is seen, and ends when nothing is
 * on the way, held by a wait on a rule, and no finish still waits for its Open action. All calls lock, because the
 * poll thread and the IO thread that builds an Open action both touch it.
 */
class DownloadBatch {
    /** What a finished batch says. */
    data class Done(
        val saved: List<DownloadNoticeModel.Saved>,
        val stopped: Int,
        val paused: Int,
    )

    private var open = false
    private val saved = ArrayList<DownloadNoticeModel.Saved>()
    private val seen = HashSet<String>()
    private val stoppedKeys = HashSet<String>()
    private var pending = 0

    /**
     * Records a finish. Called on the poll thread at the finish edge itself, so the next poll can't end the batch
     * before it knows. A finish with no batch open opens one.
     */
    @Synchronized
    fun recordSaved(key: String, name: String, size: Long, kind: DownloadNoticeModel.Kind, nowMs: Long) {
        if (saved.any { it.key == key }) return
        open = true
        saved.add(DownloadNoticeModel.Saved(key, name, size, kind, nowMs))
    }

    /** The size read from the detail once the Open action was built: more exact than the list row's. */
    @Synchronized
    fun refineSize(key: String, size: Long) {
        if (size <= 0) return
        val i = saved.indexOfFirst { it.key == key }
        if (i >= 0) saved[i] = saved[i].copy(size = size)
    }

    /** A finish whose Open action is still being built: the batch can't end until [settleOpen]. */
    @Synchronized
    fun expectOpen() {
        pending++
    }

    @Synchronized
    fun settleOpen() {
        if (pending > 0) pending--
    }

    /**
     * [key] was removed or its file deleted: it leaves the saved list, so a later end of the batch doesn't name a file
     * that is gone. True when it was there.
     */
    @Synchronized
    fun forget(key: String): Boolean = saved.removeAll { it.key == key }

    @Synchronized
    fun hasSaved(key: String): Boolean = saved.any { it.key == key }

    /** The finished items so far, for the summary's "N saved" and the finished slots. */
    @Synchronized
    fun savedSnapshot(): List<DownloadNoticeModel.Saved> = ArrayList(saved)

    @Synchronized
    fun isOpen(): Boolean = open

    private fun doneOf(items: List<DownloadNoticeModel.Item>): Done = Done(
        ArrayList(saved),
        stoppedKeys.size,
        items.count { !it.errored && it.phase == DownloadNoticeModel.Phase.PAUSED && it.key in seen },
    )

    private fun reset() {
        open = false
        saved.clear()
        seen.clear()
        stoppedKeys.clear()
    }

    /**
     * Called once per poll after the finishes are recorded. Returns what to announce when the batch ended with something
     * saved, or when it has stayed open so long that "N saved" must not wait any longer. A batch that ends with nothing
     * saved says nothing.
     */
    @Synchronized
    fun observe(items: List<DownloadNoticeModel.Item>, initGivenUp: Boolean, nowMs: Long): Done? {
        val holding = items.filter {
            !it.errored && when (it.phase) {
                DownloadNoticeModel.Phase.DOWNLOADING, DownloadNoticeModel.Phase.QUEUED, DownloadNoticeModel.Phase.CHECKING,
                DownloadNoticeModel.Phase.READING -> true
                // A finished torrent held by "no seeding on mobile data" has nothing left to save, so it can't hold the batch.
                DownloadNoticeModel.Phase.PAUSED_RULE -> !it.finished
                DownloadNoticeModel.Phase.INITIALIZING -> !initGivenUp
                else -> false
            }
        }
        if (holding.isNotEmpty()) {
            open = true
            holding.forEach { seen.add(it.key) }
        }
        for (i in items) if (i.errored && i.key in seen) stoppedKeys.add(i.key)
        if (!open) return null
        if (holding.isEmpty() && pending == 0) {
            val d = if (saved.isNotEmpty()) doneOf(items) else null
            reset()
            return d
        }
        // A stalled or waiting item holds the batch open for hours: the finished files are told after 10 minutes.
        if (saved.isNotEmpty() && nowMs - saved[0].at >= QUIET_FLUSH_MS) {
            val d = doneOf(items)
            saved.clear()
            stoppedKeys.clear()
            return d
        }
        return null
    }

    /** Shutdown: what is saved so far, whatever is still on the way. Leaves the batch closed. */
    @Synchronized
    fun flush(items: List<DownloadNoticeModel.Item> = emptyList()): Done? {
        val d = if (saved.isNotEmpty()) doneOf(items) else null
        reset()
        pending = 0
        return d
    }

    companion object {
        const val QUIET_FLUSH_MS = 10 * 60_000L
    }
}
