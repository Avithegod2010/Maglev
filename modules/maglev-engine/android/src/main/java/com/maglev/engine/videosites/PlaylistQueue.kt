package com.maglev.engine.videosites

import android.content.Context
import android.util.Log
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.service.BackgroundStart
import com.maglev.engine.service.MaglevTorrentService
import com.maglev.engine.share.ShareClassify
import com.maglev.engine.share.ShareKind
import com.maglev.engine.share.LinkSignIn
import com.maglev.engine.share.QuickShareAdd
import com.maglev.engine.share.QuickSharePrefs
import com.maglev.engine.util.Json
import com.maglev.engine.videosites.signin.SignInException
import com.maglev.engine.videosites.signin.SignInGrants
import com.maglev.engine.videosites.signin.SignInSites
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The playlist queue ([model](../../../../../../../../../../specs/video-sites-quick/PlaylistQueue.tla)): the videos
 * picked in Choose videos, added one at a time under the foreground service, with every step written to disk first.
 *
 * - An entry is marked `reading`, read with a 90 s limit (then its read is killed and it's `timeout`), marked
 *   `adding`, added, and given its result. Nothing else moves while it runs.
 * - Stop adding kills the read and gives every entry left `stopped`. The add itself checks the queue still runs under
 *   [VideoWork.lock], which Stop also takes, so nothing is added after the tap.
 * - The engine never refuses an add for space (on a full disk it adds the download paused with `storage_full`), so the
 *   queue checks first: a `storage_full` pause before each entry, and the free space before adding one whose size is
 *   known. Either stops the queue: every entry left is `no_space`.
 * - After Android closed Maglev, an entry left at `adding` is looked up in Transfers by its page link first (compared
 *   the way the engine saves it, [VideoWork.pageLinkMatches]): there it's `added`; otherwise it's read and added again.
 *   So nothing is added twice.
 * - A read can end on a code every later entry would get too (a rate limit, private browsing, a cookies file that can't be
 *   read, a browser that can't share its sign-in, no sign-in for the site): [stopItself] (`ListStopsItself`) gives the
 *   entry its failure and every entry left `listStopped`, saves the reason, and ends the queue as done, not as stopped by
 *   you. [retryWithAccount] (`YouRetryWithAccount`) runs the entries that needed your account again, under a grant.
 * - A queue's grant to use your account (`SignInGrants`, model `QueueAccount.tla`) is written before the queue, and ends
 *   with it: done, stopped, full or dismissed.
 *
 * The same queue also runs "Add multiple links" (a batch: `batch: true`, each entry has a `kind`). The runner takes every
 * entry that is not a video page first (a magnet or a file link is quick), then the video pages, one entry at a time. Before
 * a torrent or a video page is marked `adding` it is looked up in Transfers; a file link is left to the engine's refusal of
 * the same link. Either way a copy ends `duplicate` and `preexisting`, and the batch never removes it. A restart finds an
 * entry at `adding` by its hash, page link or the mark on its download, so a match is this batch's own add. Undo ([undo])
 * stops the batch and removes what it added; a torrent's files go with it only when none was on disk before the add.
 */
object PlaylistQueue {
    private const val TAG = "MaglevQueue"
    /** Each entry's read limit: one stuck site can't hold the queue. */
    const val ENTRY_LIMIT_MS = 90_000L

    /** One queue takes at most this many entries; the screen says so, and this keeps a bad caller from writing a huge file. */
    const val MAX_ENTRIES = 500

    private val running = AtomicBoolean(false)
    private val timer = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "maglev-queue-timer").apply { isDaemon = true } }

    /** The holder id of the entry read in flight, so Stop can kill it. */
    @Volatile private var currentHolder: String? = null
    @Volatile private var currentQueue: String? = null

    private const val SIGN_PRIVATE = "SIGN_IN_PRIVATE"
    private const val SIGN_MISSING = "SIGN_IN_MISSING"
    private const val SIGN_FILE_UNREADABLE = "SIGN_IN_FILE_UNREADABLE"
    private const val SIGN_BROWSER_UNSUPPORTED = "SIGN_IN_BROWSER_UNSUPPORTED"

    private val FINAL = setOf("added", "duplicate", "failed", "timeout", "no_space", "stopped", "listStopped", "removed")
    private val IN_FLIGHT = setOf("waiting", "reading", "adding")
    /** Entry results the Wi-Fi only check applies to before the runner takes the entry. */
    private val NETWORK_WAITS = setOf("waiting", "adding")

    /** Every step of a batch entry has a limit, so one stuck host can't hold the rest. */
    private const val PROBE_MS = 30_000L
    private const val PAGE_GUESS_MS = 20_000L
    private const val METADATA_MS = 30_000L

    private val RUNNING = setOf("running")
    private val UNDOING = setOf("undoing")
    private val KINDS = setOf("video", "torrent", "file", "stream", "link")

    /** Codes that every later entry would get too: the list stops itself (`ListStopsItself`). */
    private val STOPS_LIST = setOf(
        VideoSites.RATE_LIMITED, SIGN_PRIVATE, SIGN_MISSING, SIGN_FILE_UNREADABLE, SIGN_BROWSER_UNSUPPORTED,
    )
    /** The codes that say an entry needs your account: Try these with my account runs them again. */
    private val NEEDS_ACCOUNT = setOf(VideoSites.NEEDS_LOGIN, SIGN_MISSING)
    /** `photo`: every entry is one photo of a post (its link carries its place, `img_index`), saved full size as it is. */
    private val QUALITIES = setOf("best", "2160p", "1440p", "1080p", "720p", "480p", "360p", "audio", "photo")

    /**
     * `videoQueueStart`: writes the queue to disk (synced) before it answers, then starts it. [spec] is
     * `{title, pageUrl, quality, audio?, folder?, signIn?, usedSite?, useAccount?, noSite?, entries: [{id, title, url, kind?: photo|video}]}` with only the picked
     * entries. `signIn` is `auto` or `off` and is kept with the queue. `useAccount` (Choose videos' "Use my account for these
     * N videos") writes a grant for this queue and `usedSite` before the queue is written (`YouStart(yes)`); without a
     * `usedSite` it is refused and nothing is written.
     */
    fun start(c: Context, spec: Map<String, Any?>): Map<String, Any?> {
        val entries = Json.list(spec["entries"]).take(MAX_ENTRIES)
        if (entries.isEmpty()) return Json.failure("INVALID_ARGUMENT", "Pick at least one video.")
        val quality = (spec["quality"] as? String)?.takeIf { it in QUALITIES } ?: "720p"
        val useAccount = spec["useAccount"] == true
        val usedSite = (spec["usedSite"] as? String)?.takeIf { it.isNotBlank() }?.let { SignInSites.siteOf(it) }
        if (useAccount && usedSite == null) return Json.failure("INVALID_ARGUMENT", "Pick the site the account is for.")
        val id = VideoWork.newId("queue")
        val arr = JSONArray()
        // Every update finds its entry by id, so two entries sharing one (the screen numbers entries without an id per page)
        // would have the second one's result written onto the first and the second left waiting for good.
        val usedIds = HashSet<String>()
        for ((i, e) in entries.withIndex()) {
            val url = (e["url"] as? String)?.trim() ?: continue
            if (!Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(url)) continue
            var eid = (e["id"] as? String)?.ifEmpty { null } ?: "e$i"
            if (!usedIds.add(eid)) {
                eid = "$eid#$i"
                usedIds.add(eid)
            }
            val entry = JSONObject()
                .put("id", eid)
                .put("title", (e["title"] as? String) ?: "")
                .put("url", url)
                .put("result", "waiting")
            // In a queue of a post's photos and videos ("All"): a photo is saved as the photo whatever the queue's quality, and a video under its own title.
            (e["kind"] as? String)?.takeIf { it == "photo" || it == "video" }?.let { entry.put("kind", it) }
            arr.put(entry)
        }
        if (arr.length() == 0) return Json.failure("INVALID_ARGUMENT", "Pick at least one video.")
        val q = JSONObject()
            .put("id", id)
            .put("kind", "queue")
            .put("title", (spec["title"] as? String) ?: "")
            .put("pageUrl", (spec["pageUrl"] as? String) ?: "")
            .put("quality", quality)
            .put("signIn", if (spec["signIn"] == VideoSites.SIGN_IN_OFF) VideoSites.SIGN_IN_OFF else VideoSites.SIGN_IN_AUTO)
            .put("state", "running")
            .put("createdAt", System.currentTimeMillis())
            .put("entries", arr)
        if (usedSite != null) q.put("usedSite", usedSite)
        // Saved with the queue so every entry's add (and a Try again) keeps the host out of Stats for a post opened from private browsing.
        if (spec["noSite"] == true) q.put("noSite", true)
        // The Audio settings at the moment the queue starts, so changing them later doesn't change a running queue. An
        // `audio` object in the spec wins; a value missing from it or not known takes the current setting.
        if (quality == "audio") q.put("audio", audioSnapshot(c, spec))
        (spec["folder"] as? String)?.takeIf { it.isNotBlank() }?.let { q.put("folder", it) }
        // Restore: every download this queue adds waits paused. Saved with the queue, so Android closing Maglev keeps it.
        if (spec["paused"] == true) q.put("paused", true)
        // The grant first, then the queue (a grant after it could be lost to Android closing Maglev in between, and the queue
        // would run again with no yes). A grant that can't be written means no queue: never one that silently has no yes.
        if (useAccount && usedSite != null) {
            try {
                SignInGrants.grant(c, id, usedSite)
            } catch (e: SignInException) {
                return Json.failure(e.code, e.code, mapOf("site" to usedSite))
            }
        }
        try {
            synchronized(VideoWork.lock) { VideoWork.save(c, q) }
        } catch (t: Throwable) {
            if (useAccount) SignInGrants.revokeQueue(c, id)
            return Json.failure("DISK_FULL", "Couldn't save the list of videos.")
        }
        // The app is on screen, so Android lets the service start; it keeps running while the queue has work.
        BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c)
        return mapOf("ok" to true, "id" to id)
    }

    private fun audioSnapshot(c: Context, spec: Map<String, Any?>): JSONObject {
        val given = spec["audio"] as? Map<*, *>
        val now = QuickSharePrefs.audio(c)
        return JSONObject()
            .put("audioFormat", (given?.get("audioFormat") as? String)?.takeIf { it in QuickSharePrefs.AUDIO_FORMATS } ?: now.format)
            .put("audioQuality", (given?.get("audioQuality") as? String)?.takeIf { it in QuickSharePrefs.AUDIO_QUALITIES } ?: now.quality)
            .put("mp3Bitrate", (given?.get("mp3Bitrate") as? String)?.takeIf { it in QuickSharePrefs.MP3_BITRATES } ?: now.mp3)
    }

    /**
     * `linkQueueStart`: a batch of links of mixed kinds. [spec] is `{title, quality, audio?, folder?, paused, entries:
     * [{kind, url, title?}]}`. Written to disk (synced) before it answers, so a batch is all there or not there. A kind
     * that isn't known, or a link that doesn't fit its kind, is left out; the ids stay index-based (`e0`, `e1`…).
     */
    fun startLinks(c: Context, spec: Map<String, Any?>): Map<String, Any?> {
        val given = Json.list(spec["entries"]).take(MAX_ENTRIES)
        val quality = (spec["quality"] as? String)?.takeIf { it in QUALITIES } ?: "720p"
        val arr = JSONArray()
        for ((i, e) in given.withIndex()) {
            val kind = (e["kind"] as? String)?.takeIf { it in KINDS } ?: continue
            val url = (e["url"] as? String)?.trim().orEmpty()
            if (!BatchRules.fitsKind(kind, url)) continue
            arr.put(
                JSONObject()
                    .put("id", "e$i")
                    .put("title", (e["title"] as? String) ?: "")
                    .put("url", url)
                    .put("kind", kind)
                    .put("result", "waiting"),
            )
        }
        if (arr.length() == 0) return Json.failure("INVALID_ARGUMENT", "Pick at least one link.")
        // The runner cannot work without the downloader: say so now, so the screen offers to start it, and nothing is saved.
        EngineHost.attach(c)
        val started = EngineHost.ensureStarted()
        if (started["ok"] != true) return Json.failure("NOT_INITIALIZED", (started["message"] as? String) ?: "The downloader isn't running.")
        val id = VideoWork.newId("queue")
        val q = JSONObject()
            .put("id", id)
            .put("kind", "queue")
            .put("batch", true)
            .put("title", (spec["title"] as? String) ?: "")
            .put("pageUrl", "")
            .put("quality", quality)
            .put("signIn", VideoSites.SIGN_IN_AUTO)
            .put("paused", spec["paused"] == true)
            .put("state", "running")
            .put("createdAt", System.currentTimeMillis())
            .put("entries", arr)
        if (quality == "audio") q.put("audio", audioSnapshot(c, spec))
        (spec["folder"] as? String)?.takeIf { it.isNotBlank() }?.let { q.put("folder", it) }
        try {
            synchronized(VideoWork.lock) { VideoWork.save(c, q) }
        } catch (t: Throwable) {
            return Json.failure("DISK_FULL", "Couldn't save the list of links.")
        }
        BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c)
        return mapOf("ok" to true, "id" to id)
    }

    /** `linkQueueGet`: the queue with every entry, for Show details. */
    fun get(c: Context, id: String): Map<String, Any?> {
        val q = synchronized(VideoWork.lock) { VideoWork.load(c, id) } ?: return Json.failure("NOT_FOUND", "That list is gone.")
        if (q.optString("kind") != "queue") return Json.failure("NOT_FOUND", "That list is gone.")
        return mapOf("ok" to true, "queue" to toMap(q, withEntries = true))
    }

    /**
     * `videoQueueStartAll`: under [VideoWork.lock] the queue stops holding its adds (the add step reads the flag under the same
     * lock, so an entry is either added paused and listed here, or added after the flag went and running), and the ids of
     * the downloads it already added are taken. They are resumed after the lock is released. A queue that is gone or was
     * never held still resumes nothing harmful: every id it lists was added by it.
     */
    fun startAll(c: Context, id: String): Map<String, Any?> {
        val ids = try {
            synchronized(VideoWork.lock) {
                val q = VideoWork.load(c, id) ?: return mapOf("ok" to true, "started" to 0)
                if (q.optBoolean("paused", false)) {
                    q.remove("paused")
                    VideoWork.save(c, q)
                }
                entries(q).mapNotNull { resumeTarget(it) }
            }
        } catch (t: Throwable) {
            return Json.failure("DISK_FULL", "Couldn't save the list of videos.")
        }
        var started = 0
        for ((torrent, d) in ids) if ((if (torrent) EngineHost.resumeTorrent(d) else EngineHost.resumeDownload(d))["ok"] == true) started++
        return mapOf("ok" to true, "started" to started)
    }

    /** What Start all resumes for an added entry: its id, and whether it is a torrent (resumed as a torrent). Null when it was not added or has no id. */
    private fun resumeTarget(e: JSONObject): Pair<Boolean, String>? =
        if (e.optString("result") != "added") null else e.optString("downloadId").ifEmpty { null }?.let { (e.optString("kind") == "torrent") to it }

    /** `videoQueueStop`: kills the read in flight and gives every entry left `stopped`. */
    fun stop(c: Context, id: String): Map<String, Any?> {
        synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, id) ?: return mapOf("ok" to true)
            if (q.optString("state") != "running" && q.optString("state") != "waitingNetwork") return mapOf("ok" to true)
            adoptAdding(q)
            endAll(q, "stopped")
            q.put("state", "stopped")
            VideoWork.save(c, q)
        }
        if (currentQueue == id) currentHolder?.let { VideoSites.cancel(it) }
        // After the VideoWork step: the queue's grant ends with it.
        SignInGrants.revokeQueue(c, id)
        VideoNotices.queueEnded(c, VideoWork.load(c, id) ?: return mapOf("ok" to true))
        EngineHost.pollNow()
        return mapOf("ok" to true)
    }

    /**
     * Undo on the share bar for a post shared with Download right away: the queue that saves the post's photos goes as if
     * it had never started, and what it added is removed. The queue file goes under [VideoWork.lock], which every add holds
     * while it adds and writes its result, so nothing is added after this and every add so far is on an entry. A file the
     * engine only reused (already in the folder) is left on disk. No notice: the bar already says it was cancelled.
     */
    fun takeBack(c: Context, id: String) {
        val added = synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, id) ?: return
            if (q.optString("kind") != "queue") return
            val ids = entries(q).filter { it.optString("result") == "added" }.mapNotNull { it.optString("downloadId").ifEmpty { null } }
            VideoWork.delete(c, id)
            ids
        }
        if (currentQueue == id) currentHolder?.let { VideoSites.cancel(it) }
        SignInGrants.revokeQueue(c, id)
        VideoNotices.cancel(c, id)
        if (added.isNotEmpty()) {
            val rows = downloads()
            for (d in added) {
                try {
                    EngineHost.removeDownload(d, BatchRules.downloadFilesOurs(rows.firstOrNull { it["id"] == d }))
                } catch (t: Throwable) {
                    Log.w(TAG, "couldn't remove a taken-back add: ${t.javaClass.simpleName}")
                }
            }
        }
        EngineHost.pollNow()
    }

    /** Starts the runner thread when it isn't running. */
    fun kick(c: Context) {
        if (!running.compareAndSet(false, true)) return
        Thread({
            // True only when the loop left because no queue was running. A runner that quit for another reason must not
            // start itself again, or an engine that can't start would spin.
            var drained = false
            try {
                drained = loop(c)
            } catch (t: Throwable) {
                Log.w(TAG, "queue runner stopped: ${t.javaClass.simpleName}")
            } finally {
                running.set(false)
                EngineHost.pollNow()
            }
            // A queue saved just as the loop saw none had its `kick` refused, because this thread still counted as running.
            // Looking again after the flag is cleared closes that gap: either this sees the queue or its kick sees the flag clear.
            if (drained && nextRunning(c) != null) kick(c)
        }, "maglev-queue").start()
    }

    private fun nextRunning(c: Context): JSONObject? = synchronized(VideoWork.lock) {
        val now = System.currentTimeMillis()
        VideoWork.all(c).firstOrNull {
            it.optString("kind") == "queue" && it.optString("state") in LIVE && (undoRetryAt[it.optString("id")] ?: 0L) <= now
        }
    }

    /** An Undo whose remove the engine refused (a torrent still moving its files) waits until then, so other queues go on. */
    private val undoRetryAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private const val UNDO_RETRY_MS = 30_000L

    /** A queue the runner works on: running, or a batch whose Undo still has removes to finish. */
    private val LIVE = setOf("running", "undoing")

    private fun entries(q: JSONObject): List<JSONObject> {
        val arr = q.getJSONArray("entries")
        return (0 until arr.length()).map { arr.getJSONObject(it) }
    }

    private fun endAll(q: JSONObject, result: String) {
        for (e in entries(q)) if (e.optString("result") !in FINAL) e.put("result", result)
    }

    /**
     * The Stats tag's batch id: 12 hex characters, the same for every entry of one queue run. Made from the queue's own
     * random id, so it needs no field in the saved queue and is the same after a restart.
     */
    private fun batchOf(qid: String): String =
        java.security.MessageDigest.getInstance("SHA-256").digest(qid.toByteArray()).take(6).joinToString("") { "%02x".format(it) }

    /**
     * Applies [change] to entry [eid] of queue [qid] on disk, only while the queue is in one of [states] (running unless
     * said otherwise: after Stop a late answer is refused). False when it isn't. Undo's removes write with [UNDOING].
     */
    private fun update(c: Context, qid: String, eid: String, states: Set<String> = RUNNING, change: (JSONObject, JSONObject) -> Unit): Boolean = synchronized(VideoWork.lock) {
        val q = VideoWork.load(c, qid) ?: return false
        if (q.optString("state") !in states) return false
        val e = entries(q).firstOrNull { it.optString("id") == eid } ?: return false
        change(q, e)
        VideoWork.save(c, q)
        true
    }

    private fun storageFull(c: Context, qid: String) {
        synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, qid) ?: return
            if (q.optString("state") != "running") return
            adoptAdding(q)
            endAll(q, "no_space")
            q.put("state", "full")
            VideoWork.save(c, q)
        }
        SignInGrants.revokeQueue(c, qid)
        VideoWork.load(c, qid)?.let { VideoNotices.queueEnded(c, it) }
    }

    /**
     * `ListStopsItself`: entry [eid]'s read ended on [code], which every later entry would get too. Under [VideoWork.lock]
     * and only while the queue runs (after your Stop the write is refused, as for any answer): the entry keeps its failure,
     * every entry still waiting, reading or adding becomes `listStopped`, the reason is saved, and the queue ends as done.
     * [SIGN_MISSING] is the one reason that Try these with my account can fix (`stoppedWhy` is `account`).
     */
    private fun stopItself(c: Context, qid: String, eid: String, code: String, site: String?, source: String?) {
        val ended = synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, qid) ?: return@synchronized false
            if (q.optString("state") != "running") return@synchronized false
            adoptAdding(q)
            for (x in entries(q)) {
                if (x.optString("id") == eid) {
                    markEntryFailed(x, code, site, source)
                } else if (x.optString("result") in IN_FLIGHT) {
                    x.put("result", "listStopped")
                }
            }
            q.put("state", "done").put("listStoppedBy", code).put("stoppedWhy", if (code == SIGN_MISSING) "account" else "other")
            if (site != null) q.put("listStoppedSite", site) else q.remove("listStoppedSite")
            VideoWork.save(c, q)
            true
        }
        if (!ended) return
        SignInGrants.revokeQueue(c, qid)
        VideoWork.load(c, qid)?.let { VideoNotices.queueEnded(c, it) }
        EngineHost.pollNow()
    }

    /**
     * `videoQueueRetryWithAccount` (`YouRetryWithAccount`): on a queue that is done, writes one grant per site the entries
     * need (each entry that ended on [VideoSites.NEEDS_LOGIN] or `SIGN_IN_MISSING` kept its `site`; one with none uses the
     * playlist page's), then, under [VideoWork.lock], sets the queue's `signIn` to `auto`, those entries and the entries the
     * list stopped after `SIGN_IN_MISSING` back to waiting, and runs the queue again. `INVALID_STATE` for a queue that isn't
     * done, that you stopped, that filled the disk, that stopped itself for another reason, or that has no entry to run.
     * The grants are written first, with no VideoWork lock held (`SignInFiles.lock`, then `VideoWork.lock`, as the model).
     */
    fun retryWithAccount(c: Context, id: String): Map<String, Any?> = synchronized(retryLock) { retryWithAccountLocked(c, id) }

    /**
     * One retry at a time. A second tap that arrives while the first is writing grants waits, then finds the queue running
     * and is refused before it writes anything, so its refusal can never revoke the grants the first one just made.
     * Taken before every other lock and never inside one, so it can't deadlock with them.
     */
    private val retryLock = Any()

    private fun retryWithAccountLocked(c: Context, id: String): Map<String, Any?> {
        val refused = Json.failure("INVALID_STATE", "These can't be run again.")
        val q0 = synchronized(VideoWork.lock) { VideoWork.load(c, id) } ?: return refused
        val sites = retrySites(q0) ?: return refused
        if (sites.isEmpty()) return refused
        try {
            for (site in sites) SignInGrants.grant(c, id, site)
        } catch (e: SignInException) {
            return Json.failure(e.code, e.code, mapOf("site" to (e.site ?: "")))
        }
        val ok = synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, id) ?: return@synchronized false
            val again = retrySites(q) ?: return@synchronized false
            if (again.isEmpty()) return@synchronized false
            val stoppedForAccount = q.optString("listStoppedBy") == SIGN_MISSING
            val sites = q.optJSONObject("stoppedSites")
            for (x in entries(q)) {
                val r = x.optString("result")
                // A batch's entry was stopped for its own site's reason; a playlist's for the one reason of the whole list.
                val listStoppedForAccount = if (q.optBoolean("batch")) sites?.optString(BatchRules.siteOf(x.optString("url"))) == SIGN_MISSING else stoppedForAccount
                if ((r == "failed" && x.optString("code") in NEEDS_ACCOUNT) || (r == "listStopped" && listStoppedForAccount)) {
                    x.put("result", "waiting")
                    x.remove("code"); x.remove("site"); x.remove("source")
                }
            }
            q.put("signIn", VideoSites.SIGN_IN_AUTO).put("state", "running")
            q.remove("listStoppedBy"); q.remove("listStoppedSite"); q.remove("stoppedWhy")
            // Only the sites that were stopped for want of an account run again; a rate-limited site stays stopped.
            if (sites != null) for (k in sites.keys().asSequence().toList()) if (sites.optString(k) == SIGN_MISSING) sites.remove(k)
            VideoWork.save(c, q)
            true
        }
        if (!ok) {
            // Refused after the grants: they belong to a queue that doesn't run, so they go now.
            SignInGrants.revokeQueue(c, id)
            return refused
        }
        VideoNotices.cancel(c, id)
        BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c)
        return mapOf("ok" to true)
    }

    /**
     * The sites [q]'s retry would need your account for, or null when it isn't offered: the queue isn't done, it stopped
     * itself for another reason, or it has no entry to run. Pure; reads the queue only.
     */
    private fun retrySites(q: JSONObject): Set<String>? {
        if (q.optString("kind") != "queue" || q.optString("state") != "done") return null
        val batch = q.optBoolean("batch")
        // A playlist stopped for another reason has nothing to retry; a batch decides per site below.
        if (!batch && q.optString("stoppedWhy") == "other") return null
        val page = SignInSites.siteOf(q.optString("pageUrl"))
        val stoppedForAccount = q.optString("listStoppedBy") == SIGN_MISSING
        val stoppedSite = q.optString("listStoppedSite").ifEmpty { null }
        val sites = q.optJSONObject("stoppedSites")
        val out = LinkedHashSet<String>()
        var any = false
        for (x in entries(q)) {
            val r = x.optString("result")
            if (r == "failed" && x.optString("code") in NEEDS_ACCOUNT) {
                any = true
                (x.optString("site").ifEmpty { null } ?: if (batch) BatchRules.siteOf(x.optString("url")).ifEmpty { null } else page)?.let { out.add(it) }
            } else if (r == "listStopped" && batch) {
                val site = BatchRules.siteOf(x.optString("url"))
                if (sites?.optString(site) == SIGN_MISSING) {
                    any = true
                    site.ifEmpty { null }?.let { out.add(it) }
                }
            } else if (r == "listStopped" && stoppedForAccount) {
                any = true
                (stoppedSite ?: page)?.let { out.add(it) }
            }
        }
        return if (any) out else null
    }

    /**
     * A batch's version of [stopItself]: entry [eid]'s read ended on [code], which every later entry on the same site would
     * get too. The entry keeps its failure and the waiting video entries on that site become `listStopped`, with the reason
     * saved per site in `stoppedSites`. Entries on other sites and entries that are not video pages carry on. Under
     * [VideoWork.lock] and only while the batch runs.
     */
    private fun stopSite(c: Context, qid: String, eid: String, code: String, site: String?, source: String?) {
        synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, qid) ?: return
            if (q.optString("state") != "running") return
            val list = entries(q)
            val me = list.firstOrNull { it.optString("id") == eid } ?: return
            val key = BatchRules.siteOf(me.optString("url"))
            adoptAdding(q)
            markEntryFailed(me, code, site, source)
            for (x in list) {
                if (x !== me && x.optString("result") in IN_FLIGHT && BatchRules.stoppedBy(x.optString("kind").ifEmpty { "video" }, BatchRules.siteOf(x.optString("url")), key)) {
                    x.put("result", "listStopped")
                }
            }
            val sites = q.optJSONObject("stoppedSites") ?: JSONObject().also { q.put("stoppedSites", it) }
            sites.put(key, code)
            // Try these with my account is offered while any site stopped for want of an account.
            val why = if (sites.keys().asSequence().any { sites.optString(it) == SIGN_MISSING }) "account" else "other"
            q.put("stoppedWhy", why)
            VideoWork.save(c, q)
        }
    }

    /** An entry's failure: its code, and the site that asked for an account and where it would have come from. */
    private fun markEntryFailed(x: JSONObject, code: String, site: String?, source: String?) {
        x.put("result", "failed").put("code", code)
        if (site != null) x.put("site", site) else x.remove("site")
        if (source != null) x.put("source", source) else x.remove("source")
    }

    /** The engine's list, read once: torrents and link downloads. Empty when the engine can't answer. */
    private fun snapshot(): Map<String, Any?> {
        val list = EngineHost.call { NativeCore.nativeListTorrents() }
        return if (list["ok"] == true) list else emptyMap()
    }

    private fun downloads(): List<Map<String, Any?>> = Json.list(snapshot()["downloads"])

    private fun diskFull(): Boolean = downloads().any { it["paused_by"] == "storage_full" }

    private fun isRunning(c: Context, qid: String): Boolean =
        synchronized(VideoWork.lock) { VideoWork.load(c, qid)?.optString("state") == "running" }

    /** The engine's id for entry [e]'s add, or null. A batch finds its own add by its mark (or the torrent's hash), a playlist by page link. */
    private fun findAdd(q: JSONObject, e: JSONObject, snap: Map<String, Any?>): String? {
        if (!q.optBoolean("batch")) {
            return Json.list(snap["downloads"]).firstOrNull { VideoWork.pageLinkMatches(it["page_url"] as? String, e.optString("url")) }?.get("id") as? String
        }
        if (e.optString("kind") == "torrent") {
            val hash = e.optString("hash").ifEmpty { null } ?: BatchRules.magnetHash(e.optString("url")) ?: return null
            return Json.list(snap["torrents"]).firstOrNull { (it["id"] as? String)?.lowercase() == hash }?.get("id") as? String
        }
        val mark = BatchRules.mark(q.optString("id"), e.optString("id"))
        return Json.list(snap["downloads"]).firstOrNull { it["origin"] == mark }?.get("id") as? String
    }

    /**
     * Call under [VideoWork.lock]: an entry left at `adding` may have reached the engine, so it is looked up and, when found,
     * is `added` (never ended blindly as stopped, which would leave a download behind that Undo can't see).
     */
    private fun adoptAdding(q: JSONObject) {
        // A playlist queue keeps its own rule (an entry cut off at `adding` is looked up when it runs again): its page-link
        // look-up could take another copy of the same video for its own.
        if (!q.optBoolean("batch")) return
        val cut = entries(q).filter { it.optString("result") == "adding" }
        if (cut.isEmpty()) return
        val snap = snapshot()
        for (e in cut) findAdd(q, e, snap)?.let { markAdded(e, it) }
    }

    /**
     * One write under [VideoWork.lock]: the look-up in Transfers ([there]) and its outcome. True when entry [eid] is now
     * `adding`; false when it was there first (`duplicate` and `preexisting`) or the batch no longer runs.
     */
    private fun claim(c: Context, qid: String, eid: String, there: (Map<String, Any?>) -> Boolean, extra: (JSONObject) -> Unit = {}): Boolean = synchronized(VideoWork.lock) {
        val q = VideoWork.load(c, qid) ?: return false
        if (q.optString("state") != "running") return false
        val x = entries(q).firstOrNull { it.optString("id") == eid } ?: return false
        if (there(snapshot())) {
            x.put("result", "duplicate").put("preexisting", true)
            VideoWork.save(c, q)
            return false
        }
        x.put("result", "adding")
        extra(x)
        VideoWork.save(c, q)
        true
    }

    /** Runs queues until none is running. True when it left for that reason, false when the engine didn't start. */
    private fun loop(c: Context): Boolean {
        if (!QuickShareAdd.startEngine(c)) {
            Log.w(TAG, "engine didn't start; the queue waits for the next start")
            return false
        }
        // A batch that waited for Wi-Fi before Android closed Maglev carries on when Wi-Fi is there now.
        if (!EngineHost.wifiOnlyBlocked()) wakeWaiting(c)
        while (true) {
            val q = nextRunning(c) ?: return true
            val qid = q.getString("id")
            if (q.optString("state") == "undoing") {
                // A remove the engine refused leaves the batch undoing and never written done with a download left behind.
                // It steps aside for a while (other queues carry on) and the runner is kicked again to retry it.
                if (finishUndo(c, q)) {
                    undoRetryAt.remove(qid)
                } else {
                    undoRetryAt[qid] = System.currentTimeMillis() + UNDO_RETRY_MS
                    timer.schedule({ kick(c) }, UNDO_RETRY_MS, TimeUnit.MILLISECONDS)
                }
                continue
            }
            val batch = q.optBoolean("batch")
            val list = entries(q)
            // Only a batch takes its quick kinds first. A playlist or post queue keeps its order: an All queue's photo and
            // video entries carry a kind too, and must not be reordered by it.
            val kinds = list.map { if (batch) it.optString("kind").ifEmpty { "video" } else "video" }
            val at = BatchRules.nextIndex(list.map { it.optString("result") }, kinds)
            val e = list.getOrNull(at)
            if (e == null) {
                synchronized(VideoWork.lock) {
                    val fresh = VideoWork.load(c, qid)
                    if (fresh != null && fresh.optString("state") == "running") {
                        fresh.put("state", "done")
                        VideoWork.save(c, fresh)
                    }
                }
                // After the VideoWork step: the queue's grant ends with it.
                SignInGrants.revokeQueue(c, qid)
                VideoWork.load(c, qid)?.let { VideoNotices.queueEnded(c, it) }
                continue
            }
            // Probes and reads use data: with Wi-Fi only on and no Wi-Fi the batch waits, and is not busy while it does.
            // An entry cut off at `adding` waits too: when its add isn't found it is probed or read again.
            if (batch && e.optString("result") in NETWORK_WAITS && BatchRules.needsNetwork(e.optString("kind"), e.optString("url")) && EngineHost.wifiOnlyBlocked()) {
                waitForNetwork(c, qid)
                continue
            }
            val total = list.size
            val number = if (batch) list.count { it.optString("result") in FINAL } + 1 else at + 1
            // Under the lock Stop takes, and only while the queue runs, so progress never covers the result notice.
            synchronized(VideoWork.lock) {
                if (VideoWork.load(c, qid)?.optString("state") == "running") VideoNotices.queueProgress(c, qid, number, total)
            }
            if (diskFull()) { storageFull(c, qid); continue }
            try {
                runEntry(c, q, e)
            } catch (t: Throwable) {
                // One entry going wrong in an unexpected way still gets a result, so the queue moves on and finishes.
                Log.w(TAG, "entry failed: ${t.javaClass.simpleName}")
                val eid = e.optString("id")
                update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", VideoSites.FAILED) }
            }
        }
    }

    private fun waitForNetwork(c: Context, qid: String) {
        synchronized(VideoWork.lock) {
            val fresh = VideoWork.load(c, qid) ?: return
            if (fresh.optString("state") != "running") return
            fresh.put("state", "waitingNetwork")
            VideoWork.save(c, fresh)
        }
        VideoNotices.cancel(c, qid)
        EngineHost.pollNow()
        // Wi-Fi may have come back between the check and this write; its wake-up found the batch still running then.
        if (!EngineHost.wifiOnlyBlocked()) wakeWaiting(c)
    }

    /** Puts every batch that waited for Wi-Fi back to running. True when there was one. */
    private fun wakeWaiting(c: Context): Boolean = synchronized(VideoWork.lock) {
        var any = false
        for (q in VideoWork.all(c)) {
            if (q.optString("kind") == "queue" && q.optString("state") == "waitingNetwork") {
                q.put("state", "running")
                VideoWork.save(c, q)
                any = true
            }
        }
        any
    }

    /** Wi-Fi is back: the batches that waited for it carry on. Called by the transfer rules' network watch. */
    fun networkBack(c: Context) {
        if (!wakeWaiting(c)) return
        BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c)
    }

    /** The Audio settings a queue was started with, or the current ones for a queue saved without them. */
    private fun audioPrefsOf(c: Context, q: JSONObject): QuickSharePrefs.AudioPrefs {
        val a = q.optJSONObject("audio") ?: return QuickSharePrefs.audio(c)
        val now = QuickSharePrefs.audio(c)
        return QuickSharePrefs.AudioPrefs(
            a.optString("audioFormat").takeIf { it in QuickSharePrefs.AUDIO_FORMATS } ?: now.format,
            a.optString("audioQuality").takeIf { it in QuickSharePrefs.AUDIO_QUALITIES } ?: now.quality,
            a.optString("mp3Bitrate").takeIf { it in QuickSharePrefs.MP3_BITRATES } ?: now.mp3,
        )
    }

    /**
     * The option every add of a batch carries: the mark recovery and Undo find the add by. Whether the add waits paused is
     * not here: it is read from the queue under the lock (`holdOf`), so a Start all is seen by an add that was already prepared.
     */
    private fun batchExtra(q: JSONObject, qid: String, eid: String): Map<String, Any?> =
        if (!q.optBoolean("batch")) emptyMap() else linkedMapOf("origin" to BatchRules.mark(qid, eid))

    private fun folderOf(q: JSONObject): String? = q.optString("folder").ifEmpty { null }

    /** Writes an add's answer on entry [x]. True when the disk is full. */
    private fun settle(x: JSONObject, res: Map<String, Any?>, batch: Boolean, mark: String, recovering: Boolean = false, knownId: String? = null): Boolean {
        when {
            // The engine can refresh an existing download and answer with its id: that one is not ours, so it stays protected from Undo.
            res["ok"] == true && batch && !recovering && refreshedOther(res, mark) -> { x.put("result", "duplicate"); x.put("preexisting", true) }
            res["ok"] == true -> markAdded(x, (res["id"] as? String) ?: knownId)
            // The engine refuses a second torrent with one hash. For an entry cut off at `adding` that second one is our own.
            res["code"] == "DUPLICATE" && recovering -> markAdded(x, (res["id"] as? String) ?: knownId)
            res["code"] == "DUPLICATE" -> { x.put("result", "duplicate"); if (batch) x.put("preexisting", true) }
            res["code"] == "DISK_FULL" -> { x.put("result", "no_space"); return true }
            else -> x.put("result", "failed").put("code", BatchRules.failureCode(res["code"] as? String))
        }
        return false
    }

    /**
     * True when the answer's download is one that already existed: it carries another mark (or none). A torrent's id is not
     * a download, so it is never found here and stays ours.
     */
    private fun refreshedOther(res: Map<String, Any?>, mark: String): Boolean {
        val id = res["id"] as? String ?: return false
        val d = downloads().firstOrNull { it["id"] == id } ?: return false
        return d["origin"] != mark
    }

    private fun markAdded(x: JSONObject, id: String?) {
        x.put("result", "added")
        if (id != null) x.put("downloadId", id)
    }

    /**
     * Runs [add] under [VideoWork.lock], after checking the queue still runs (Stop and Undo take the same lock, so nothing is
     * added after the tap), and writes its answer on the entry. Null when it did not run; otherwise true when the disk is full.
     */
    private fun commit(c: Context, qid: String, eid: String, recovering: Boolean = false, knownId: String? = null, add: (JSONObject) -> Map<String, Any?>): Boolean? =
        synchronized(VideoWork.lock) {
            val fresh = VideoWork.load(c, qid) ?: return@synchronized null
            if (fresh.optString("state") != "running") return@synchronized null
            val res = add(fresh)
            val x = entries(fresh).firstOrNull { it.optString("id") == eid } ?: return@synchronized null
            val full = settle(x, res, fresh.optBoolean("batch"), BatchRules.mark(qid, eid), recovering, knownId)
            VideoWork.save(c, fresh)
            full
        }

    private fun runEntry(c: Context, q: JSONObject, e: JSONObject) {
        if (!q.optBoolean("batch")) {
            runVideo(c, q, e, quiet = false)
            return
        }
        when (e.optString("kind").ifEmpty { "video" }) {
            "torrent" -> runTorrent(c, q, e)
            "file", "link" -> runFile(c, q, e)
            "stream" -> runStream(c, q, e, e.getString("url"))
            else -> runVideo(c, q, e, quiet = false)
        }
    }

    // region batch entries

    private fun runTorrent(c: Context, q: JSONObject, e: JSONObject) {
        val qid = q.getString("id")
        val eid = e.getString("id")
        val url = e.getString("url")
        var recovering = e.optString("result") == "adding"
        val saved = e.optString("hash").ifEmpty { null }
        var hash = saved ?: BatchRules.magnetHash(url)
        // A .torrent link is fetched once and that same copy is read for its hash and then added, so a link whose file changes
        // between two fetches cannot be saved under one hash and added as another.
        var source = url
        var temp: java.io.File? = null
        try {
            if (recovering && hash != null && Json.list(snapshot()["torrents"]).any { (it["id"] as? String)?.lowercase() == hash }) {
                // At `adding` it is ours (anything older was caught before `adding`).
                val found: String = hash ?: return
                update(c, qid, eid) { _, y -> markAdded(y, found) }
                return
            }
            // A magnet's hash is in its link. A .torrent link has none before it is fetched, so it is fetched on every run (one
            // cut off at `adding` that is not in Transfers too), and the copy read here is the one added: a saved hash is only
            // ever the hash of a file this code added or is about to.
            if (BatchRules.magnetHash(url) == null) {
                if (!isRunning(c, qid)) return
                val (local, fetchFailure) = EngineHost.fetchTorrentOnce(url)
                if (local != url && EngineHost.isTempCopy(url)) temp = java.io.File(local)
                source = local
                val meta = fetchFailure ?: EngineHost.resolveMetadata(local, METADATA_MS)
                val fetched = (meta["info_hash"] as? String)?.lowercase()
                if (fetched == null) {
                    update(c, qid, eid) { _, y -> y.put("result", BatchRules.resultFor(meta["code"] as? String)).put("code", BatchRules.failureCode(meta["code"] as? String)) }
                    return
                }
                // Another file than the one the cut-off add saved: it is a new add, checked for ownership like any other. The new hash
                // and the entry leaving `adding` are one write, so Undo never sees a hash nobody has checked as ours.
                val changed = recovering && fetched != saved
                if (changed) recovering = false
                hash = fetched
                if (fetched != saved && !update(c, qid, eid) { _, y -> y.put("hash", fetched); if (changed) y.put("result", "waiting") }) return
            }
            addTorrentEntry(c, q, qid, eid, source, hash ?: return, recovering)
        } finally {
            temp?.delete()
        }
    }

    private fun addTorrentEntry(c: Context, q: JSONObject, qid: String, eid: String, source: String, hash: String, recovering: Boolean) {
        val wanted = hash
        val inTorrents = { snap: Map<String, Any?> -> Json.list(snap["torrents"]).any { (it["id"] as? String)?.lowercase() == wanted } }
        if (recovering) {
            // At `adding` it is ours (anything older was caught before `adding`).
            if (inTorrents(snapshot())) { update(c, qid, eid) { _, y -> markAdded(y, wanted) }; return }
        } else if (!claim(c, qid, eid, inTorrents)) {
            return
        }
        val opts = LinkedHashMap<String, Any?>()
        opts["paused"] = false
        folderOf(q)?.let { opts["outputFolder"] = it }
        val full = commit(c, qid, eid, recovering = recovering, knownId = hash) { fresh -> EngineHost.addTorrent(source, opts + holdOf(fresh)) }
        if (full == true) storageFull(c, qid)
    }

    /** A file link or a link of unknown kind: probed, then added with the probe's name; a page that isn't a file is read quietly. */
    private fun runFile(c: Context, q: JSONObject, e: JSONObject) {
        val qid = q.getString("id")
        val eid = e.getString("id")
        val url = e.getString("url")
        if (e.optString("result") == "adding" && adoptByMark(c, qid, eid)) return
        if (!isRunning(c, qid)) return
        // The browser's sign-in for this link (its exact address only; none in a private session), so a file behind a login
        // is not refused. The same headers go with the add below.
        val signIn = LinkSignIn.headersFor(c, url).let { if (it.isEmpty()) emptyMap<String, Any?>() else mapOf<String, Any?>("headers" to it) }
        val probe = EngineHost.probeUrl(url, signIn, PROBE_MS)
        if (probe["ok"] != true) {
            when (val code = (probe["code"] as? String)?.uppercase()) {
                "IS_STREAM" -> runStream(c, q, e, url)
                // The server says it is not a file (or refuses a plain request): the page may still hold a video, unless
                // its site already stopped the batch (a rate limit, an account), which a read would only ask again.
                "NOT_A_FILE", "LINK_REFUSED" -> if (!failIfSiteStopped(c, qid, eid, url)) runVideo(c, q, e, quiet = true)
                else -> update(c, qid, eid) { _, y -> y.put("result", BatchRules.resultFor(code)).put("code", BatchRules.failureCode(code)) }
            }
            return
        }
        val size = (probe["size"] as? Number)?.toLong()
        if (size != null && QuickShareAdd.lowSpace(size) != null) { storageFull(c, qid); return }
        if (!claimLink(c, qid, eid)) return
        val opts = LinkedHashMap<String, Any?>(batchExtra(q, qid, eid))
        opts.putAll(signIn)
        (probe["name"] as? String)?.takeIf { it.isNotBlank() }?.let { opts["name"] = it }
        folderOf(q)?.let { opts["folder"] = it }
        val full = commit(c, qid, eid) { fresh -> EngineHost.addDownload(url, opts + holdOf(fresh)) }
        if (full == true) storageFull(c, qid)
    }

    /** True, and the entry failed with its site's stop reason, when [url]'s site already stopped this batch. */
    private fun failIfSiteStopped(c: Context, qid: String, eid: String, url: String): Boolean = synchronized(VideoWork.lock) {
        val q = VideoWork.load(c, qid) ?: return false
        if (q.optString("state") != "running") return false
        val code = BatchRules.guessStoppedBy(BatchRules.siteOf(url), q.optJSONObject("stoppedSites")?.optString(BatchRules.siteOf(url))) ?: return false
        val x = entries(q).firstOrNull { it.optString("id") == eid } ?: return false
        x.put("result", "failed").put("code", code)
        VideoWork.save(c, q)
        true
    }

    /** A playlist link (HLS or DASH): the variant the batch quality asks for, by the 1.3 rule, through the stream download. */
    private fun runStream(c: Context, q: JSONObject, e: JSONObject, url: String) {
        val qid = q.getString("id")
        val eid = e.getString("id")
        if (e.optString("result") == "adding" && adoptByMark(c, qid, eid)) return
        if (!isRunning(c, qid)) return
        val probe = EngineHost.probeStream(url, emptyMap(), PROBE_MS)
        if (probe["ok"] != true) {
            val code = when (val raw = probe["code"] as? String) {
                "STREAM_PROTECTED" -> VideoSites.PROTECTED
                "STREAM_UNSUPPORTED" -> "SITE_NO_FORMAT"
                else -> raw
            }
            update(c, qid, eid) { _, y -> y.put("result", BatchRules.resultFor(code)).put("code", BatchRules.failureCode(code)) }
            return
        }
        val quality = q.optString("quality", "720p")
        val sound = quality == "audio"
        val stream = VideoStreams.selection(probe, BatchRules.heightOf(quality), sound)
        if (stream == null) {
            update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", "SITE_NO_FORMAT") }
            return
        }
        if (!claimLink(c, qid, eid)) return
        val opts = LinkedHashMap<String, Any?>(batchExtra(q, qid, eid))
        folderOf(q)?.let { opts["folder"] = it }
        // A sound row is saved as an `.m4a`: the engine copies the sound out of the saved stream.
        if (sound) {
            opts["extractAudio"] = true
            // A bare stream has no read to plan a source from, so only an MP3 setting changes the saved file: it is converted at the saved bitrate.
            val prefs = audioPrefsOf(c, q)
            if (prefs.format == "mp3") {
                opts["audioFormat"] = "mp3"
                opts["mp3Bitrate"] = AudioLadder.mp3Kbps(prefs.mp3)
            }
        }
        opts["stream"] = stream
        val full = commit(c, qid, eid) { fresh -> EngineHost.addDownload(url, opts + holdOf(fresh)) }
        if (full == true) storageFull(c, qid)
    }

    /**
     * The `adding` write before a file or stream is added. The list's saved link drops the query, so it can't tell
     * `/download` from `/download?id=1`; a copy is left to the engine, which refuses the same link whole (DUPLICATE, written
     * as `duplicate` and `preexisting`) or answers with the download it refreshed (also `preexisting`).
     */
    private fun claimLink(c: Context, qid: String, eid: String): Boolean = claim(c, qid, eid, { false })

    /** After a restart at `adding`: the download carrying this entry's mark is ours (a same link added elsewhere has none). True when found. */
    private fun adoptByMark(c: Context, qid: String, eid: String): Boolean {
        val mark = BatchRules.mark(qid, eid)
        val found = downloads().firstOrNull { it["origin"] == mark } ?: return false
        update(c, qid, eid) { _, x -> markAdded(x, found["id"] as? String) }
        return true
    }

    // endregion

    /**
     * A video page. For a playlist entry or a batch's video: read with the 90 s limit, pick by quality, check space, mark
     * `adding`, add under the lock. [quiet] is a batch link that was not a file and is read as a guess (20 s): a page with
     * no video there ends as `NOT_A_FILE_NO_VIDEO`, not as the page's own error.
     */
    private fun runVideo(c: Context, q: JSONObject, e: JSONObject, quiet: Boolean) {
        val qid = q.getString("id")
        val eid = e.getString("id")
        val url = e.getString("url")
        val batch = q.optBoolean("batch")
        // An entry left at "adding" when Android closed Maglev may have reached the engine just before: look first.
        if (e.optString("result") == "adding") {
            val mark = BatchRules.mark(qid, eid)
            // A batch finds its own add by its mark, so the same link added from elsewhere meanwhile is not taken as ours.
            val found = downloads().firstOrNull { if (batch) it["origin"] == mark else VideoWork.pageLinkMatches(it["page_url"] as? String, url) }
            if (found != null) {
                update(c, qid, eid) { _, x -> x.put("result", "added"); (found["id"] as? String)?.let { x.put("downloadId", it) } }
                return
            }
        }
        // A batch is written at `adding` and at each result only, so a 500-link batch costs about 1,000 synced writes.
        val live = if (batch) isRunning(c, qid) else update(c, qid, eid) { _, x -> x.put("result", "reading") }
        if (!live) return
        val holder = "queue-$qid-$eid"
        // Registered before Stop can see it, so a Stop between here and the read's start still stops the read.
        VideoSites.reserve(holder)
        currentHolder = holder
        currentQueue = qid
        val timedOut = AtomicBoolean(false)
        val limit = timer.schedule({ timedOut.set(true); VideoSites.cancel(holder) }, if (quiet) PAGE_GUESS_MS else ENTRY_LIMIT_MS, TimeUnit.MILLISECONDS)
        val json: String? = try {
            // The queue's `signIn` and its id: a read that needs your account may use it only for a listed site or a site the
            // queue has a grant for, checked again where the cookies file is written.
            // A photo reads its post without the place, so the read cache answers every photo of one post after the first.
            val readUrl = if (isPhoto(q, e)) VideoHosts.postLink(url) else url
            VideoSites.read(c, readUrl, holder, false, null, q.optString("signIn", VideoSites.SIGN_IN_AUTO), qid).json
        } catch (x: VideoSites.VideoSitesException) {
            when {
                timedOut.get() -> update(c, qid, eid) { _, y -> y.put("result", "timeout") }
                x.code == VideoSites.CANCELLED -> Unit // Stop adding: the entry already says so
                // A guess at a page that isn't a known video site: any answer that doesn't prove a video is there is "no video".
                quiet && !BatchRules.provesVideo(x.code) -> update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", "NOT_A_FILE_NO_VIDEO") }
                x.code in STOPS_LIST -> if (batch) stopSite(c, qid, eid, x.code, x.site, x.source) else stopItself(c, qid, eid, x.code, x.site, x.source)
                else -> update(c, qid, eid) { _, y -> markEntryFailed(y, x.code, x.site, x.source) }
            }
            null
        } finally {
            limit.cancel(false)
            currentHolder = null
            currentQueue = null
        }
        if (json == null) return
        val info = try { VideoSiteInfo.build(JSONObject(json), QuickSharePrefs.soundLanguage(c)) { VideoHosts.siteOf(VideoHosts.all(c), it) != null } } catch (t: Throwable) { null }
        if (isPhoto(q, e)) { addPhoto(c, q, e, info); return }
        // A song (a JioSaavn album's entries) has no picture to pick a height for: it saves as Audio whatever the chip says,
        // as the Quick card does for a sound-only read.
        val soundOnly = info != null && info.options.isNotEmpty() && info.options.none { !it.audioOnly }
        val quality = if (soundOnly) "audio" else q.optString("quality", "720p")
        // Audio follows the Audio settings the queue was started with; a queue saved without them uses the current ones.
        val audio = if (quality == "audio" && info != null) AudioAdd.choose(info, audioPrefsOf(c, q)) else null
        val option = if (quality == "audio") null else info?.let { VideoSiteInfo.pick(it, quality) }
        if (info == null || (audio == null && option == null)) {
            val noVideo = quiet && (info == null || info.options.isEmpty())
            update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", if (noVideo) "NOT_A_FILE_NO_VIDEO" else "SITE_NO_FORMAT") }
            return
        }
        val readTitle = if (e.optString("title").isEmpty() && info.title.isNotEmpty()) info.title else null
        if (readTitle != null && !batch) update(c, qid, eid) { _, y -> y.put("title", readTitle) }
        val need = audio?.needBytes ?: option?.estBytes
        if (need != null && QuickShareAdd.lowSpace(need) != null) { storageFull(c, qid); return }
        // Ownership is decided in the same write as `adding`: a copy that appeared while the page was read is not ours. The
        // batch's title rides on that write.
        val marked = if (batch) {
            // A copy of the same page that is the other kind (sound or picture) is a request to add it, as on the Quick card.
            // Undo still spares what was there (see `settle`).
            val wantsSound = audio != null
            claim(c, qid, eid, { snap -> Json.list(snap["downloads"]).any { d -> VideoWork.pageLinkMatches(d["page_url"] as? String, url) && VideoJobs.isSound(d) == wantsSound } }) { x -> if (readTitle != null) x.put("title", readTitle) }
        } else {
            update(c, qid, eid) { _, y -> y.put("result", "adding") }
        }
        if (!marked) return
        // The picture is fetched before the lock Stop takes, so a slow thumbnail never delays a Stop.
        val cover = if (audio?.wantsCover == true) CoverFetch.fetch(c, info.thumbnail) else null
        val extra = batchExtra(q, qid, eid)
        val folder = folderOf(q)
        var full: Boolean? = null
        try {
            val tag = batchOf(qid)
            val hidden = q.optBoolean("noSite", false)
            // A video of a post's photos and videos (All) is named by the title the screen gave it, with its place in the post,
            // like its photos. A batch's title is only the review row's label, so a batch video keeps the name its read gives.
            val named = if (!batch && e.optString("kind") == "video") e.optString("title").ifEmpty { null } else null
            full = commit(c, qid, eid) { fresh ->
                // The hold is read from the copy loaded under the lock, so a Start all that landed meanwhile is seen.
                val add = extra + holdOf(fresh)
                if (audio != null) {
                    AudioAdd.add(info, audio, url, folder, cover, tag, add, hidden)
                } else {
                    val row = option!!
                    if (row.stream != null) VideoStreams.add(info, row, url, folder, add, batch = tag, noSite = hidden) else EngineHost.addDownload(row.video.url, VideoSiteInfo.addOptions(info, row, url, folder, tag, named = named, noSite = hidden) + add)
                }
            }
        } finally {
            CoverFetch.delete(c, cover)
        }
        if (full == true || diskFull()) storageFull(c, qid)
    }

    /**
     * `linkQueueUndo`: Stop adding, then remove what this batch added. Under the lock the batch becomes `undoing` and every
     * entry left becomes `stopped`; an entry at `adding` is looked up first and, when the engine has it, is `added` so the
     * removes below take it (an add may have reached the engine just before). The read in flight is killed. The removes are done by the runner, so Android closing
     * Maglev in between leaves `undoing` on disk and the next start finishes them. Idempotent.
     */
    fun undo(c: Context, id: String): Map<String, Any?> {
        synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, id) ?: return mapOf("ok" to true)
            if (!q.optBoolean("batch")) return Json.failure("INVALID_STATE", "That list can't be undone.")
            if (q.optString("state") == "undoing" || q.optString("state") == "undone") return mapOf("ok" to true)
            adoptAdding(q)
            endAll(q, "stopped")
            q.put("state", "undoing")
            VideoWork.save(c, q)
        }
        if (currentQueue == id) currentHolder?.let { VideoSites.cancel(it) }
        SignInGrants.revokeQueue(c, id)
        VideoNotices.cancel(c, id)
        BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c)
        EngineHost.pollNow()
        return mapOf("ok" to true)
    }

    /**
     * Removes what an `undoing` batch added, writes `removed` on each entry as it goes, then `undone`. Every remove is safe to
     * repeat (a missing id is fine), so a restart in the middle just runs the rest. Only entries that are `added` and not
     * `preexisting` are touched; an entry cut off at `adding` is looked up first and removed if it went in.
     */
    private fun finishUndo(c: Context, q: JSONObject): Boolean {
        val qid = q.getString("id")
        var left = false
        for (e in entries(q)) {
            val eid = e.getString("id")
            val target = e.optString("downloadId").ifEmpty { null }
            if (!BatchRules.undoRemoves(e.optString("result"), e.optBoolean("preexisting")) || target == null) continue
            // The torrent with only what it fetched, or the download with its partial file.
            // A busy engine gets a few short tries before the batch waits for the next start.
            var removed = false
            // A torrent added over files already on disk reuses them: its files go only when none was there before the add.
            // A download can do the same: with sorting on, a video already in its type folder (left there by "Remove, keep
            // files") is kept as the new download's file without fetching anything, and an earlier part file of the same
            // link or video is carried on from. Neither file was only the batch's.
            val torrent = e.optString("kind") == "torrent"
            val snap = snapshot()
            val withFiles = if (torrent) {
                BatchRules.torrentFilesOurs(Json.list(snap["torrents"]).firstOrNull { (it["id"] as? String)?.lowercase() == target.lowercase() })
            } else {
                BatchRules.downloadFilesOurs(Json.list(snap["downloads"]).firstOrNull { it["id"] == target })
            }
            for (attempt in 0 until 3) {
                val res = if (torrent) EngineHost.deleteTorrent(target, withFiles) else EngineHost.removeDownload(target, withFiles)
                if (res["ok"] == true || res["code"] == "NOT_FOUND") { removed = true; break }
                Thread.sleep(1_000)
            }
            if (removed) update(c, qid, eid, UNDOING) { _, x -> x.put("result", "removed") } else left = true
        }
        if (left) return false
        synchronized(VideoWork.lock) {
            val fresh = VideoWork.load(c, qid) ?: return true
            if (fresh.optString("state") != "undoing") return true
            fresh.put("state", "undone")
            VideoWork.save(c, fresh)
        }
        VideoNotices.cancel(c, qid)
        EngineHost.pollNow()
        return true
    }

    /** The add option that keeps a restored queue's download paused, read from the queue as just loaded under the lock. */
    private fun holdOf(q: JSONObject): Map<String, Any?> = if (q.optBoolean("paused", false)) mapOf("paused" to true) else emptyMap()

    /** A photo entry: every entry of a Photo queue, or one marked `photo` in a queue of a post's photos and videos. */
    private fun isPhoto(q: JSONObject, e: JSONObject): Boolean = q.optString("quality") == "photo" || e.optString("kind") == "photo"

    /**
     * A photo entry after its read: the photo at the entry's place in the post (`img_index`, 1 when the link has none),
     * added as a plain file that keeps the entry's link as its page, so an expired link is read again by place. The same
     * steps as a video entry: "adding" on disk first, then the add under the lock Stop takes, only while the queue runs.
     */
    private fun addPhoto(c: Context, q: JSONObject, e: JSONObject, info: VideoSiteInfo.Info?) {
        val qid = q.getString("id")
        val eid = e.getString("id")
        val url = e.getString("url")
        val position = VideoHosts.photoPosition(url) ?: 1
        val photo = info?.photos?.firstOrNull { it.position == position }
        if (info == null || photo == null) {
            // The post no longer has a photo at that place (it was edited or removed).
            update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", VideoSites.VIDEO_UNAVAILABLE) }
            return
        }
        val given = VideoSiteInfo.cleanTitle(e.optString("title"))
        // A restored photo's title is its saved file name, which already ends in the extension.
        val name = if (given.isNotEmpty()) VideoSiteInfo.withExt(given, photo.ext) else VideoSiteInfo.photoFileName(info, photo)
        if (!update(c, qid, eid) { _, y -> y.put("result", "adding") }) return
        var full = false
        synchronized(VideoWork.lock) {
            val fresh = VideoWork.load(c, qid) ?: return
            if (fresh.optString("state") != "running") return
            val folder = q.optString("folder").ifEmpty { null }
            val res = EngineHost.addDownload(photo.url, VideoSiteInfo.photoAddOptions(photo, url, name, folder, fresh.optBoolean("noSite", false)) + holdOf(fresh))
            val x = entries(fresh).first { it.optString("id") == eid }
            when {
                res["ok"] == true -> { x.put("result", "added"); (res["id"] as? String)?.let { x.put("downloadId", it) } }
                res["code"] == "DUPLICATE" -> x.put("result", "duplicate")
                res["code"] == "DISK_FULL" -> { x.put("result", "no_space"); full = true }
                else -> x.put("result", "failed").put("code", (res["code"] as? String) ?: "SITE_FAILED")
            }
            VideoWork.save(c, fresh)
        }
        if (full || diskFull()) storageFull(c, qid)
    }

    /** The queue as `videoWorkList` sends it. A batch sends counts and no entries unless [withEntries] (`linkQueueGet`). */
    fun toMap(q: JSONObject, withEntries: Boolean = false): Map<String, Any?> {
        val list = entries(q)
        val batch = q.optBoolean("batch")
        val out = linkedMapOf<String, Any?>(
            "id" to q.optString("id"),
            "title" to q.optString("title"),
            "pageUrl" to q.optString("pageUrl"),
            "state" to q.optString("state"),
            "total" to list.size,
            "done" to list.count { it.optString("result") in FINAL },
            "createdAt" to q.optLong("createdAt"),
            "entries" to (if (batch && !withEntries) emptyList() else list.map { e ->
                val row = linkedMapOf<String, Any?>(
                    "id" to e.optString("id"),
                    "title" to e.optString("title"),
                    "url" to e.optString("url"),
                    // What an All queue's entry is (photo or video), so a Try again sends it back the same way.
                    "kind" to (if (e.has("kind")) e.optString("kind") else null),
                    "result" to e.optString("result"),
                    "code" to (if (e.has("code")) e.optString("code") else null),
                    "site" to (if (e.has("site")) e.optString("site") else null),
                    "source" to (if (e.has("source")) e.optString("source") else null),
                )
                if (batch) {
                    row["kind"] = e.optString("kind").ifEmpty { "video" }
                    if (e.optBoolean("preexisting")) row["preexisting"] = true
                }
                row
            }),
            // Why the list stopped itself (an error code), and the site it concerned, for "The list stopped. {reason}".
            "listStoppedBy" to (if (q.has("listStoppedBy")) q.optString("listStoppedBy") else null),
            "listStoppedSite" to (if (q.has("listStoppedSite")) q.optString("listStoppedSite") else null),
            "stoppedWhy" to (if (q.has("stoppedWhy")) q.optString("stoppedWhy") else null),
            "usedSite" to (if (q.has("usedSite")) q.optString("usedSite") else null),
            // Kept so a Try again on the queue screen starts the new queue with the same Stats privacy.
            "noSite" to (if (q.optBoolean("noSite", false)) true else null),
            // What the queue was started with, so a plain Try again on the queue screen keeps it.
            "quality" to q.optString("quality", "720p"),
            "signIn" to q.optString("signIn", VideoSites.SIGN_IN_AUTO),
            "folder" to (if (q.has("folder")) q.optString("folder") else null),
            // The Audio settings the queue runs with, kept so a Try again keeps them.
            "audio" to q.optJSONObject("audio")?.let { a -> linkedMapOf("audioFormat" to a.optString("audioFormat"), "audioQuality" to a.optString("audioQuality"), "mp3Bitrate" to a.optString("mp3Bitrate")) },
        )
        if (batch) {
            out["batch"] = true
            out["counts"] = BatchRules.counts(list.map { it.optString("result") })
            // One reason per site, for "Try these with my account" and the lines that name a stopped site.
            out["stoppedSites"] = q.optJSONObject("stoppedSites")?.let { o -> o.keys().asSequence().associateWith { k -> o.optString(k) } } ?: emptyMap<String, String>()
            out["listStoppedBy"] = null
            out["listStoppedSite"] = null
        }
        return out
    }
}

/**
 * The batch's decisions, kept pure so a JVM test can read them. No Android types.
 */
internal object BatchRules {
    /** The mark `addDownload` saves with a batch's add; recovery and Undo find the add by it. */
    fun mark(queueId: String, entryId: String) = "$queueId:$entryId"

    /** A link fits its kind: a torrent is a magnet or a web link to a .torrent; every other kind is a web link. */
    fun fitsKind(kind: String, url: String): Boolean {
        val web = Regex("^https?://\\S+$", RegexOption.IGNORE_CASE).containsMatchIn(url)
        return when (kind) {
            "torrent" -> web || Regex("^magnet:\\?\\S+$", RegexOption.IGNORE_CASE).containsMatchIn(url)
            else -> web
        }
    }

    /** True for the kinds that use data before anything is added: everything but a magnet (the engine's own rule holds it). */
    fun needsNetwork(kind: String, url: String): Boolean = !(kind == "torrent" && url.startsWith("magnet:", ignoreCase = true))

    /**
     * The next entry to run: one cut off at `adding` first, then one at `reading`, then the waiting entries that are not video
     * pages (quick, no yt-dlp), then the waiting video pages. -1 when none is left. [kinds] is `video` for a playlist entry.
     */
    fun nextIndex(results: List<String>, kinds: List<String>): Int {
        val adding = results.indexOf("adding")
        if (adding >= 0) return adding
        val reading = results.indexOf("reading")
        if (reading >= 0) return reading
        val quick = results.indices.firstOrNull { results[it] == "waiting" && kinds[it] != "video" }
        if (quick != null) return quick
        return results.indices.firstOrNull { results[it] == "waiting" } ?: -1
    }

    /**
     * The site an entry belongs to for a stop: the account's site (youtube.com for youtu.be), else the link's host. A rate
     * limit error carries no site, so the entry's own link decides. Empty when the link has no host.
     */
    fun siteOf(url: String?): String = SignInSites.siteOf(url) ?: VideoHosts.hostOf(url) ?: ""

    /** Does a stop on [stoppedSite] stop entry of [kind] on [entrySite]? Only video pages on the same site. */
    fun stoppedBy(kind: String, entrySite: String, stoppedSite: String): Boolean = kind == "video" && entrySite == stoppedSite

    /**
     * The code a link that isn't a file fails with, without a read, when its site ([stoppedCode] for [entrySite]) already
     * stopped the batch; null when the site carries on. A file on that site was still added: only the read is skipped.
     */
    fun guessStoppedBy(entrySite: String, stoppedCode: String?): String? =
        stoppedCode?.takeIf { entrySite.isNotEmpty() && it.isNotEmpty() }

    /** The share of each result, as `videoWorkList` sends them (keyed `noSpace`, the shape the bridge sends anyway). */
    fun counts(results: List<String>): Map<String, Int> = linkedMapOf(
        "added" to results.count { it == "added" },
        "duplicate" to results.count { it == "duplicate" },
        "failed" to results.count { it == "failed" },
        "timeout" to results.count { it == "timeout" },
        "noSpace" to results.count { it == "no_space" },
        "stopped" to results.count { it == "stopped" },
        "listStopped" to results.count { it == "listStopped" },
        "removed" to results.count { it == "removed" },
        "waiting" to results.count { it == "waiting" || it == "reading" || it == "adding" },
    )

    /** Undo removes an entry that is `added` and not `preexisting`. An entry cut off at `adding` was looked up under the lock first. */
    fun undoRemoves(result: String, preexisting: Boolean): Boolean = !preexisting && result == "added"

    /** The info hash of a magnet, lower case (a base-32 hash is converted), or null for anything else. */
    fun magnetHash(source: String): String? =
        ShareClassify.classify(source, null).takeIf { it.kind == ShareKind.MAGNET }?.infoHash

    /**
     * True when a batch's Undo may delete torrent [row]'s files with it: the engine found none of them on disk when it was
     * added. Unknown (no row, a magnet still reading its metadata) keeps them: nothing you had before is ever deleted.
     */
    fun torrentFilesOurs(row: Map<String, Any?>?): Boolean = row?.get("files_were_there") == false

    /**
     * A download's file is the batch's to delete unless the engine found it already in the folder (`kept_existing`): a
     * finished file it kept, or a part file it carried on from. A download the list no longer shows has nothing left to keep, so its partial file goes.
     */
    fun downloadFilesOurs(row: Map<String, Any?>?): Boolean = row?.get("kept_existing") != true

    /** The picture height a batch quality asks for; null for best and audio. */
    fun heightOf(quality: String): Int? = quality.removeSuffix("p").toIntOrNull()

    /** A read's answer that proves a video is on the page, so a guess keeps its own message. */
    fun provesVideo(code: String): Boolean =
        code == VideoSites.NEEDS_LOGIN || code == VideoSites.RATE_LIMITED || code == VideoSites.PROTECTED || code.startsWith("SIGN_IN_")

    /** `timeout` for an answer that means a step ran out of time, else `failed`. */
    fun resultFor(code: String?): String = if (code == "METADATA_TIMEOUT" || code == "TIMEOUT") "timeout" else "failed"

    fun failureCode(code: String?): String = code ?: VideoSites.FAILED
}
