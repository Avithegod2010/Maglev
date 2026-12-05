package com.maglev.engine.videosites

import android.content.Context
import android.util.Log
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.service.BackgroundStart
import com.maglev.engine.service.MaglevTorrentService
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

    private val FINAL = setOf("added", "duplicate", "failed", "timeout", "no_space", "stopped", "listStopped")
    private val IN_FLIGHT = setOf("waiting", "reading", "adding")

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
     * `{title, pageUrl, quality, audio?, folder?, signIn?, usedSite?, useAccount?, entries: [{id, title, url, kind?: photo|video}]}` with only the picked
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
        // The Audio settings at the moment the queue starts, so changing them later doesn't change a running queue. An
        // `audio` object in the spec wins; a value missing from it or not known takes the current setting.
        if (quality == "audio") {
            val given = spec["audio"] as? Map<*, *>
            val now = QuickSharePrefs.audio(c)
            q.put(
                "audio",
                JSONObject()
                    .put("audioFormat", (given?.get("audioFormat") as? String)?.takeIf { it in QuickSharePrefs.AUDIO_FORMATS } ?: now.format)
                    .put("audioQuality", (given?.get("audioQuality") as? String)?.takeIf { it in QuickSharePrefs.AUDIO_QUALITIES } ?: now.quality)
                    .put("mp3Bitrate", (given?.get("mp3Bitrate") as? String)?.takeIf { it in QuickSharePrefs.MP3_BITRATES } ?: now.mp3),
            )
        }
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
                entries(q).filter { it.optString("result") == "added" }.mapNotNull { it.optString("downloadId").ifEmpty { null } }
            }
        } catch (t: Throwable) {
            return Json.failure("DISK_FULL", "Couldn't save the list of videos.")
        }
        var started = 0
        for (d in ids) if (EngineHost.resumeDownload(d)["ok"] == true) started++
        return mapOf("ok" to true, "started" to started)
    }

    /** `videoQueueStop`: kills the read in flight and gives every entry left `stopped`. */
    fun stop(c: Context, id: String): Map<String, Any?> {
        synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, id) ?: return mapOf("ok" to true)
            if (q.optString("state") != "running") return mapOf("ok" to true)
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
        VideoWork.all(c).firstOrNull { it.optString("kind") == "queue" && it.optString("state") == "running" }
    }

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

    /** Applies [change] to entry [eid] of queue [qid] on disk, only while the queue still runs. False when it doesn't. */
    private fun update(c: Context, qid: String, eid: String, change: (JSONObject, JSONObject) -> Unit): Boolean = synchronized(VideoWork.lock) {
        val q = VideoWork.load(c, qid) ?: return false
        if (q.optString("state") != "running") return false
        val e = entries(q).firstOrNull { it.optString("id") == eid } ?: return false
        change(q, e)
        VideoWork.save(c, q)
        true
    }

    private fun storageFull(c: Context, qid: String) {
        synchronized(VideoWork.lock) {
            val q = VideoWork.load(c, qid) ?: return
            if (q.optString("state") != "running") return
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

    /** An entry's failure: its code, and the site that asked for an account and where it would have come from. */
    private fun markEntryFailed(x: JSONObject, code: String, site: String?, source: String?) {
        x.put("result", "failed").put("code", code)
        if (site != null) x.put("site", site) else x.remove("site")
        if (source != null) x.put("source", source) else x.remove("source")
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
            for (x in entries(q)) {
                val r = x.optString("result")
                if ((r == "failed" && x.optString("code") in NEEDS_ACCOUNT) || (r == "listStopped" && stoppedForAccount)) {
                    x.put("result", "waiting")
                    x.remove("code"); x.remove("site"); x.remove("source")
                }
            }
            q.put("signIn", VideoSites.SIGN_IN_AUTO).put("state", "running")
            q.remove("listStoppedBy"); q.remove("listStoppedSite"); q.remove("stoppedWhy")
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
        if (q.optString("stoppedWhy") == "other") return null
        val page = SignInSites.siteOf(q.optString("pageUrl"))
        val stoppedForAccount = q.optString("listStoppedBy") == SIGN_MISSING
        val stoppedSite = q.optString("listStoppedSite").ifEmpty { null }
        val out = LinkedHashSet<String>()
        var any = false
        for (x in entries(q)) {
            val r = x.optString("result")
            if (r == "failed" && x.optString("code") in NEEDS_ACCOUNT) {
                any = true
                (x.optString("site").ifEmpty { null } ?: page)?.let { out.add(it) }
            } else if (r == "listStopped" && stoppedForAccount) {
                any = true
                (stoppedSite ?: page)?.let { out.add(it) }
            }
        }
        return if (any) out else null
    }

    private fun downloads(): List<Map<String, Any?>> {
        val list = EngineHost.call { NativeCore.nativeListTorrents() }
        return if (list["ok"] == true) Json.list(list["downloads"]) else emptyList()
    }

    private fun diskFull(): Boolean = downloads().any { it["paused_by"] == "storage_full" }

    /** Runs queues until none is running. True when it left for that reason, false when the engine didn't start. */
    private fun loop(c: Context): Boolean {
        if (!QuickShareAdd.startEngine(c)) {
            Log.w(TAG, "engine didn't start; the queue waits for the next start")
            return false
        }
        while (true) {
            val q = nextRunning(c) ?: return true
            val qid = q.getString("id")
            val list = entries(q)
            val e = list.firstOrNull { it.optString("result") == "adding" } ?: list.firstOrNull { it.optString("result") == "reading" }
                ?: list.firstOrNull { it.optString("result") == "waiting" }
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
            val total = list.size
            val at = list.indexOf(e) + 1
            // Under the lock Stop takes, and only while the queue runs, so progress never covers the result notice.
            synchronized(VideoWork.lock) {
                if (VideoWork.load(c, qid)?.optString("state") == "running") VideoNotices.queueProgress(c, qid, at, total)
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

    private fun runEntry(c: Context, q: JSONObject, e: JSONObject) {
        val qid = q.getString("id")
        val eid = e.getString("id")
        val url = e.getString("url")
        // An entry left at "adding" when Android closed Maglev may have reached the engine just before: look first.
        if (e.optString("result") == "adding") {
            val found = downloads().firstOrNull { VideoWork.pageLinkMatches(it["page_url"] as? String, url) }
            if (found != null) {
                update(c, qid, eid) { _, x -> x.put("result", "added"); (found["id"] as? String)?.let { x.put("downloadId", it) } }
                return
            }
        }
        if (!update(c, qid, eid) { _, x -> x.put("result", "reading") }) return
        val holder = "queue-$qid-$eid"
        // Registered before Stop can see it, so a Stop between here and the read's start still stops the read.
        VideoSites.reserve(holder)
        currentHolder = holder
        currentQueue = qid
        val timedOut = AtomicBoolean(false)
        val limit = timer.schedule({ timedOut.set(true); VideoSites.cancel(holder) }, ENTRY_LIMIT_MS, TimeUnit.MILLISECONDS)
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
                x.code in STOPS_LIST -> stopItself(c, qid, eid, x.code, x.site, x.source)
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
            update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", "SITE_NO_FORMAT") }
            return
        }
        if (e.optString("title").isEmpty() && info.title.isNotEmpty()) update(c, qid, eid) { _, y -> y.put("title", info.title) }
        val need = audio?.needBytes ?: option?.estBytes
        if (need != null && QuickShareAdd.lowSpace(need) != null) { storageFull(c, qid); return }
        if (!update(c, qid, eid) { _, y -> y.put("result", "adding") }) return
        // The picture is fetched before the lock Stop takes, so a slow thumbnail never delays a Stop.
        val cover = if (audio?.wantsCover == true) CoverFetch.fetch(c, info.thumbnail) else null
        // The add happens under the lock Stop takes, after checking the queue still runs: nothing is added after Stop.
        var full = false
        try {
            synchronized(VideoWork.lock) {
                val fresh = VideoWork.load(c, qid) ?: return
                if (fresh.optString("state") != "running") return
                val folder = q.optString("folder").ifEmpty { null }
                // A video of a post's photos and videos (All) is named by the title the screen gave it, with its place in the post, like its photos.
                val named = if (e.optString("kind") == "video") e.optString("title").ifEmpty { null } else null
                val batch = batchOf(qid)
                // Read from the fresh copy under the lock, so a Start all that landed meanwhile is seen.
                val hold = holdOf(fresh)
                val res = if (audio != null) {
                    AudioAdd.add(info, audio, url, folder, cover, batch, hold)
                } else {
                    val row = option!!
                    if (row.stream != null) VideoStreams.add(info, row, url, folder, hold, batch = batch) else EngineHost.addDownload(row.video.url, VideoSiteInfo.addOptions(info, row, url, folder, batch, named = named) + hold)
                }
                val x = entries(fresh).first { it.optString("id") == eid }
                when {
                    res["ok"] == true -> { x.put("result", "added"); (res["id"] as? String)?.let { x.put("downloadId", it) } }
                    res["code"] == "DUPLICATE" -> x.put("result", "duplicate")
                    res["code"] == "DISK_FULL" -> { x.put("result", "no_space"); full = true }
                    else -> x.put("result", "failed").put("code", (res["code"] as? String) ?: "SITE_FAILED")
                }
                VideoWork.save(c, fresh)
            }
        } finally {
            CoverFetch.delete(c, cover)
        }
        if (full || diskFull()) storageFull(c, qid)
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
        val name = if (given.isNotEmpty()) "$given.${photo.ext}" else VideoSiteInfo.photoFileName(info, photo)
        if (!update(c, qid, eid) { _, y -> y.put("result", "adding") }) return
        var full = false
        synchronized(VideoWork.lock) {
            val fresh = VideoWork.load(c, qid) ?: return
            if (fresh.optString("state") != "running") return
            val folder = q.optString("folder").ifEmpty { null }
            val res = EngineHost.addDownload(photo.url, VideoSiteInfo.photoAddOptions(photo, url, name, folder) + holdOf(fresh))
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

    /** The queue as `videoWorkList` sends it. */
    fun toMap(q: JSONObject): Map<String, Any?> {
        val list = entries(q)
        return linkedMapOf(
            "id" to q.optString("id"),
            "title" to q.optString("title"),
            "pageUrl" to q.optString("pageUrl"),
            "state" to q.optString("state"),
            "total" to list.size,
            "done" to list.count { it.optString("result") in FINAL },
            "entries" to list.map { e ->
                linkedMapOf(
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
            },
            // Why the list stopped itself (an error code), and the site it concerned, for "The list stopped. {reason}".
            "listStoppedBy" to (if (q.has("listStoppedBy")) q.optString("listStoppedBy") else null),
            "listStoppedSite" to (if (q.has("listStoppedSite")) q.optString("listStoppedSite") else null),
            "stoppedWhy" to (if (q.has("stoppedWhy")) q.optString("stoppedWhy") else null),
            "usedSite" to (if (q.has("usedSite")) q.optString("usedSite") else null),
            // What the queue was started with, so a plain Try again on the queue screen keeps it.
            "quality" to q.optString("quality", "720p"),
            "signIn" to q.optString("signIn", VideoSites.SIGN_IN_AUTO),
            "folder" to (if (q.has("folder")) q.optString("folder") else null),
            // The Audio settings the queue runs with, kept so a Try again keeps them.
            "audio" to q.optJSONObject("audio")?.let { a -> linkedMapOf("audioFormat" to a.optString("audioFormat"), "audioQuality" to a.optString("audioQuality"), "mp3Bitrate" to a.optString("mp3Bitrate")) },
        )
    }
}
