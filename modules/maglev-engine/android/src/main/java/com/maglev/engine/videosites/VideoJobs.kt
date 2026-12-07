package com.maglev.engine.videosites

import android.content.Context
import android.net.Uri
import android.util.Log
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.service.BackgroundStart
import com.maglev.engine.service.MaglevTorrentService
import com.maglev.engine.share.QuickShareAdd
import com.maglev.engine.share.QuickSharePrefs
import com.maglev.engine.share.QuickVideoFlow
import com.maglev.engine.share.QuickShareText
import com.maglev.engine.share.VideoErrorSteps
import com.maglev.engine.util.Json
import org.json.JSONObject
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The Quick card's background job ([model](../../../../../../../../../../specs/video-sites-quick/QuickCard.tla)): a
 * Download tapped on the card, written to disk before the card closes and run under the foreground service until the
 * video is added or a notification says why not. Each model action is one function here, each write under
 * [VideoWork.lock]:
 *
 * - [create] is `YouTapDownload`: the job is saved as `reading` when the card's read still runs (the read is handed
 *   over, so it isn't read twice), `adding` with the card's answer when that answer is fresh, or `waiting` when it is
 *   10 minutes old or older (its file links may have expired).
 * - [startRead] is `JobStartsRead`, [read] is the job's `ReadAnswers` or `JobHardLimit` (3 minutes), [add] is
 *   `JobAdds` (the add and its result written under one lock) and [lookUp] is `JobLooksUp`.
 * - A job is `added` by deleting its file; `failed` keeps a line on Transfers and posts a notification with the reason
 *   and one action, so a muted channel can't hide it.
 * - After Android closed Maglev, a job saved by another process ([PROC]) at `reading` reads again, and one at `adding`
 *   looks in Transfers by its page link first, compared the way the engine saves it, so the video is never added twice.
 */
object VideoJobs {
    private const val TAG = "MaglevVideoJob"
    /** The job's read limit, as the card's: a site that never answers ends on "took too long". */
    const val READ_LIMIT_MS = 3 * 60 * 1000L

    /** This process. A job saved by another one was cut off when Android closed Maglev. */
    private val PROC = VideoWork.newId("proc")

    private val running: MutableSet<String> = Collections.synchronizedSet(HashSet())
    private val timer = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "maglev-job-timer").apply { isDaemon = true } }

    private val QUALITIES = setOf("best", "2160p", "1440p", "1080p", "720p", "480p", "360p", "audio")

    private fun holderOf(id: String) = "job-$id"

    /**
     * `YouTapDownload`. Writes the job (synced) and starts it; the card closes after this returns. [cardHolder] is the
     * card's read when it still runs, [answer] and [readAt] the card's answer when it has one. Null when the job
     * couldn't be saved, so the card stays and says so. [signIn] is `auto` or `off` (a job keeps nothing else: a card read
     * with "on" is saved as `auto`, so the job uses your account only for a listed site, after the site asks). [anyway]
     * is Download anyway on a card that showed "Not enough space": the job skips its own space check, and keeps that
     * across a retry or a restart because it is saved with the job.
     */
    fun create(
        c: Context, url: String, title: String?, quality: String, cardHolder: String?, answer: String?, readAt: Long?,
        signIn: String? = null, anyway: Boolean = false,
    ): String? {
        val id = VideoWork.newId("job")
        val now = System.currentTimeMillis()
        val fresh = answer != null && readAt != null && now - readAt in 0 until VideoSites.FRESH_MS
        val state = when {
            cardHolder != null -> "reading"
            fresh -> "adding"
            else -> "waiting"
        }
        val j = JSONObject()
            .put("id", id)
            .put("kind", "job")
            .put("url", url)
            .put("title", title ?: "")
            .put("quality", quality.takeIf { it in QUALITIES } ?: "best")
            .put("signIn", if (signIn == VideoSites.SIGN_IN_OFF) VideoSites.SIGN_IN_OFF else VideoSites.SIGN_IN_AUTO)
            .put("state", state)
            .put("proc", PROC)
            .put("createdAt", now)
        if (anyway) j.put("anyway", true)
        if (state == "adding") j.put("answer", answer).put("readAt", readAt)
        // A stale answer is read again past the 10-minute read cache.
        if (state == "waiting") j.put("fresh", true)
        try {
            synchronized(VideoWork.lock) { VideoWork.save(c, j) }
        } catch (t: Throwable) {
            Log.w(TAG, "couldn't save the job: ${t.javaClass.simpleName}")
            return null
        }
        // The card's read now belongs to the job: closing the card no longer kills it.
        if (cardHolder != null) VideoSites.handOver(cardHolder, holderOf(id))
        BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c, id)
        return id
    }

    /** What [createDirect] did with a share. */
    sealed class Direct {
        /** The job is on disk. [serviceStarted] is false when Android refused the foreground service from the share. */
        class Added(val id: String, val serviceStarted: Boolean) : Direct()
        /** A job for this page link is still waiting, reading or adding: no second one. */
        object Already : Direct()
        /** The job couldn't be written. The share opens the card instead, so it is never lost quietly. */
        object Failed : Direct()
    }

    /**
     * `YouShareDirect`: a share with Download right away on. The check for a live job of the same page link and the
     * write are one step under [VideoWork.lock]: two shares of one link from two apps reach two activity instances, and
     * a check outside the lock would let both write a job. The job starts at `waiting` and may use the read cache, as
     * nothing was read for it yet. [quality] is the Video quality setting's height, or `audio`.
     */
    fun createDirect(c: Context, url: String, title: String?, quality: String): Direct {
        val id = VideoWork.newId("job")
        val j = JSONObject()
            .put("id", id)
            .put("kind", "job")
            .put("url", url)
            .put("title", title ?: "")
            .put("quality", quality.takeIf { it in QUALITIES } ?: "best")
            .put("signIn", VideoSites.SIGN_IN_AUTO)
            .put("state", "waiting")
            .put("proc", PROC)
            .put("createdAt", System.currentTimeMillis())
        val already = try {
            synchronized(VideoWork.lock) {
                val live = VideoWork.all(c).any {
                    it.optString("kind") == "job" && it.optString("state") in BUSY && VideoWork.pageLinkMatches(it.optString("url"), url)
                }
                if (!live) VideoWork.save(c, j)
                live
            }
        } catch (t: Throwable) {
            Log.w(TAG, "couldn't save the job: ${t.javaClass.simpleName}")
            return Direct.Failed
        }
        if (already) return Direct.Already
        val started = BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c, id)
        return Direct.Added(id, started)
    }

    /** How long Undo can still take back a download the job added. The bar never stays longer than this. */
    const val RECENT_ADD_MS = 30_000L

    /**
     * What each job added, by job id, kept in memory for [RECENT_ADD_MS] so Undo can remove it: one download, or for a
     * post's photos the queue that saves them ([queueId]; the job itself is gone once that queue is on disk).
     */
    private class RecentAdd(val downloadId: String?, val at: Long, val queueId: String? = null)
    private val recentAdds = java.util.concurrent.ConcurrentHashMap<String, RecentAdd>()

    /**
     * `YouUndo` and Cancel in Transfers: takes the job back at any state. Under [VideoWork.lock] the job file goes (the
     * runner then finds no file and stops; an add holds the same lock, so this lands wholly before or after it), or,
     * when the job already added its video, the download's id is taken from the in-memory record. Then the read is
     * killed and that download removed with its partial files. `{ok: true}` once the job is gone, or was already.
     */
    fun cancel(c: Context, id: String): Map<String, Any?> {
        var wasReading = false
        var added: String? = null
        var addedQueue: String? = null
        // The tap is what Undo's window is measured to: waiting for the lock behind another job's add must not use it up.
        // A download that lands after the tap (the add held the lock) still counts, so there is no lower bound on the age.
        val tapped = System.currentTimeMillis()
        synchronized(VideoWork.lock) {
            val j = VideoWork.load(c, id)
            if (j != null) {
                if (j.optString("kind") != "job") return mapOf("ok" to false, "code" to "INVALID_STATE", "message" to "Not a video job.")
                wasReading = j.optString("state") == "reading"
                VideoWork.delete(c, id)
            } else {
                val recent = recentAdds.remove(id)?.takeIf { tapped - it.at < RECENT_ADD_MS }
                added = recent?.downloadId
                addedQueue = recent?.queueId
            }
        }
        // A killed read ends on CANCELLED; its `fail` finds no file and posts nothing.
        if (wasReading) VideoSites.cancel(holderOf(id))
        VideoNotices.cancel(c, id)
        added?.let { dl ->
            try {
                EngineHost.removeDownload(dl, deleteFiles = true)
            } catch (t: Throwable) {
                Log.w(TAG, "couldn't remove the added download: ${t.javaClass.simpleName}")
            }
        }
        // A post's photos went to a queue of their own: Undo stops it and removes what it added.
        addedQueue?.let { q ->
            try {
                PlaylistQueue.takeBack(c, q)
            } catch (t: Throwable) {
                Log.w(TAG, "couldn't take back the photo list: ${t.javaClass.simpleName}")
            }
        }
        return mapOf("ok" to true)
    }

    /** Runs every job on disk that still has work. Safe to call any number of times. */
    fun resume(c: Context) {
        val ids = synchronized(VideoWork.lock) {
            VideoWork.all(c).filter { it.optString("kind") == "job" && it.optString("state") in BUSY }.map { it.optString("id") }
        }
        ids.forEach { kick(c, it) }
    }

    /** The notification's Try again: a failed job reads again (past the read cache). */
    fun retry(c: Context, id: String) {
        val ok = synchronized(VideoWork.lock) {
            val j = VideoWork.load(c, id) ?: return@synchronized false
            if (j.optString("state") != "failed") return@synchronized false
            j.put("state", "waiting").put("fresh", true).put("proc", PROC)
            j.remove("code"); j.remove("message"); j.remove("action"); j.remove("site"); j.remove("source")
            VideoWork.save(c, j)
            true
        }
        if (!ok) return
        VideoNotices.cancel(c, id)
        BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c, id)
    }

    private val BUSY = setOf("waiting", "reading", "adding")

    /** One runner thread per job; a job already running here isn't started twice. */
    private fun kick(c: Context, id: String) {
        if (!running.add(id)) return
        Thread({
            var clean = false
            try {
                run(c.applicationContext, id)
                clean = true
            } catch (t: Throwable) {
                // Something unexpected still ends on a notification, never on a silent stop.
                // The class only: a read's own text can be yt-dlp's, which can hold the account's cookies.
                Log.w(TAG, "job failed: ${(t as? VideoSites.VideoSitesException)?.code ?: t.javaClass.simpleName}")
                fail(c, id, VideoSites.FAILED)
            } finally {
                running.remove(id)
                synchronized(readSlots) { readSlots.remove(id) }
                EngineHost.pollNow()
            }
            // A Try again that landed while this thread was leaving had its `kick` refused (the id still counted as
            // running). Looking again after the id is released closes that gap. Only after a clean run, so a failure
            // that could not be saved can't loop.
            if (clean && synchronized(VideoWork.lock) { (VideoWork.load(c, id)?.optString("state") ?: "") in BUSY }) kick(c, id)
        }, "maglev-job").start()
    }

    private fun run(c: Context, id: String) {
        if (!QuickShareAdd.startEngine(c)) {
            fail(c, id, "ENGINE_UNAVAILABLE")
            return
        }
        while (true) {
            val j = synchronized(VideoWork.lock) { VideoWork.load(c, id) } ?: return
            val cutOff = j.optString("proc") != PROC
            when (j.optString("state")) {
                "waiting" -> if (!awaitReadSlot(c, id) || !startRead(c, id)) return
                // A read cut off by Android closing Maglev died with it: read again.
                "reading" -> if (!read(c, j, fresh = cutOff || j.optBoolean("fresh"))) return
                "adding" -> if (cutOff) { if (!lookUp(c, j)) return } else if (!add(c, id)) return
                else -> return
            }
        }
    }

    /**
     * Jobs whose yt-dlp read runs or is about to. Each read is a heavy process, so a job at `waiting` starts its read
     * only while fewer than Active downloads (Settings › Speed and sharing) are running; the rest wait at `waiting`
     * ("Waiting to start…" in Transfers). Reads are counted apart from downloads, so a read never waits behind downloads
     * already running. A read handed over by the card or resumed at `reading` is counted but never held back, and a
     * lower setting never stops a read that started. In memory only: it changes nothing on disk.
     */
    private val readSlots: MutableSet<String> = HashSet()

    private fun readLimit(): Int = try {
        (EngineHost.call { NativeCore.nativeGetEffectiveConfig() }["max_active_downloads"] as? Number)?.toInt()?.takeIf { it > 0 }
    } catch (t: Throwable) {
        null
    } ?: 3

    /** Waits for a read slot. False when the job moved on while it waited (Undo or Cancel). */
    private fun awaitReadSlot(c: Context, id: String): Boolean {
        var limit = readLimit()
        var waited = 0
        while (true) {
            synchronized(readSlots) {
                if (id in readSlots || readSlots.size < limit) {
                    readSlots.add(id)
                    return true
                }
            }
            if (synchronized(VideoWork.lock) { VideoWork.load(c, id)?.optString("state") } != "waiting") return false
            Thread.sleep(1000)
            // The setting can change while a job waits.
            if (++waited % 10 == 0) limit = readLimit()
        }
    }

    /** Applies [change] to job [id] on disk while it is at [from]. False when it moved on (or is gone). */
    private fun step(c: Context, id: String, from: String, change: (JSONObject) -> Unit): Boolean = synchronized(VideoWork.lock) {
        val j = VideoWork.load(c, id) ?: return false
        if (j.optString("state") != from) return false
        change(j)
        j.put("proc", PROC)
        VideoWork.save(c, j)
        true
    }

    /** `JobStartsRead`: a job with no read (a stale card, or a Try again) starts its own, past the read cache. */
    private fun startRead(c: Context, id: String): Boolean = step(c, id, "waiting") { it.put("state", "reading").put("fresh", true) }

    /**
     * The job's read: joins the card's read it took over, or reads. A video becomes `adding` with its answer; a playlist
     * or an error ends on a notification; the 3-minute limit kills the read and ends on "took too long".
     */
    private fun read(c: Context, j: JSONObject, fresh: Boolean): Boolean {
        val id = j.getString("id")
        val url = j.getString("url")
        if (VideoHosts.isPlaylist(url)) { playlist(c, id); return false }
        val holder = holderOf(id)
        synchronized(readSlots) { readSlots.add(id) }
        // Cancel deletes the job under this lock and then kills the read by its holder. Checking the job and reserving
        // the holder in one step means a Cancel in between either leaves no job here (no read starts) or finds the
        // reservation to cancel; otherwise a cancelled job's read would run to its time limit.
        val alive = synchronized(VideoWork.lock) {
            val here = VideoWork.load(c, id) != null
            if (here) VideoSites.reserve(holder)
            here
        }
        if (!alive) {
            synchronized(readSlots) { readSlots.remove(id) }
            return false
        }
        val timedOut = AtomicBoolean(false)
        val limit = timer.schedule({ timedOut.set(true); VideoSites.cancel(holder) }, READ_LIMIT_MS, TimeUnit.MILLISECONDS)
        val json = try {
            // `auto`: the read starts without your account and uses it only when the site asks and is listed (re-checked
            // where its cookies file is written); `off` never does.
            VideoSites.read(c, url, holder, fresh, null, j.optString("signIn", VideoSites.SIGN_IN_AUTO)).json
        } catch (e: VideoSites.VideoSitesException) {
            when {
                timedOut.get() -> fail(c, id, VideoSites.READ_TIMEOUT)
                // Nothing else kills a job's read, so a kill here is a read that went wrong: it still ends visibly.
                e.code == VideoSites.CANCELLED -> fail(c, id, VideoSites.FAILED)
                else -> fail(c, id, e.code, site = e.site, source = e.source)
            }
            return false
        } finally {
            limit.cancel(false)
            synchronized(readSlots) { readSlots.remove(id) }
        }
        val trimmed = try { JSONObject(json) } catch (t: Throwable) { fail(c, id, VideoSites.FAILED); return false }
        if (trimmed.optString("_type") == "playlist") { playlist(c, id); return false }
        val title = trimmed.optString("title").trim()
        return step(c, id, "reading") {
            it.put("state", "adding").put("answer", json).put("readAt", System.currentTimeMillis())
            it.remove("fresh")
            if (title.isNotEmpty()) it.put("title", title)
        }
    }

    /**
     * `JobLooksUp`: a job at `adding` when Android closed Maglev may have reached the engine just before. Found in
     * Transfers by its page link, it's added; otherwise this process adds it now.
     */
    private fun lookUp(c: Context, j: JSONObject): Boolean {
        val id = j.getString("id")
        val url = j.getString("url")
        val list = EngineHost.call { NativeCore.nativeListTorrents() }
        val downloads = if (list["ok"] == true) Json.list(list["downloads"]) else emptyList()
        if (downloads.any { VideoWork.pageLinkMatches(it["page_url"] as? String, url) }) {
            synchronized(VideoWork.lock) { VideoWork.delete(c, id) }
            return false
        }
        return step(c, id, "adding") { }
    }

    /**
     * `JobAdds`: picks the quality in Kotlin and adds the download; the add and its result are written under one lock.
     * An answer 10 minutes old (the job sat on disk across a restart) is read again first, since its file links may
     * have expired.
     */
    private fun add(c: Context, id: String): Boolean {
        val j = synchronized(VideoWork.lock) { VideoWork.load(c, id) } ?: return false
        val url = j.getString("url")
        val readAt = j.optLong("readAt", 0L)
        val answer = j.optString("answer").ifEmpty { null }
        if (answer == null || System.currentTimeMillis() - readAt !in 0 until VideoSites.FRESH_MS) {
            return step(c, id, "adding") { it.put("state", "waiting").put("fresh", true); it.remove("answer"); it.remove("readAt") }
        }
        val info = try { VideoSiteInfo.build(JSONObject(answer), QuickSharePrefs.soundLanguage(c)) { VideoHosts.siteOf(VideoHosts.all(c), it) != null } } catch (t: Throwable) { null }
        val quality = j.optString("quality", "best")
        // A post with photos: a photo-only post has no video row to pick, and a mixed one is saved the way the card's All is
        // (every photo and video), so both go to the playlist queue instead of one video. Audio was asked for: one sound stays.
        val hasVideo = info?.options?.any { !it.audioOnly } == true
        if (info != null && info.photos.isNotEmpty() && (!hasVideo || (info.mixed && quality != "audio"))) {
            return addPhotos(c, id, url, info, withVideos = info.mixed && hasVideo)
        }
        val (audio, option) = if (info == null) null to null else kindFor(info, quality, QuickSharePrefs.audio(c), QuickSharePrefs.videoQuality(c))
        if (info == null || (audio == null && option == null)) { fail(c, id, "SITE_NO_FORMAT"); return false }
        if (!j.optBoolean("anyway")) (audio?.needBytes ?: option?.estBytes)?.let { need ->
            QuickShareAdd.lowSpace(need)?.let { low -> fail(c, id, NO_SPACE, VideoSiteInfo.bytes(low.shortfallBytes)); return false }
        }
        // The engine's own duplicate check compares file links, and a video site's file links change on every read, so a
        // video already in Transfers is found by its page link and kind instead.
        if (inTransfers(url, audio != null)) { fail(c, id, DUPLICATE); return false }
        // The picture is fetched before the lock, so a slow thumbnail never holds what the lock protects.
        val cover = if (audio?.wantsCover == true) CoverFetch.fetch(c, info.thumbnail) else null
        try {
            synchronized(VideoWork.lock) {
                val fresh = VideoWork.load(c, id) ?: return false
                if (fresh.optString("state") != "adding") return false
                // Another job for this page link may have added it since the check above: one live job at a time is not
                // enough when a failed job is retried beside a new share, so look again right before the add.
                if (inTransfers(url, audio != null)) { fail(c, id, DUPLICATE); return false }
                val res = if (audio != null) {
                    AudioAdd.add(info, audio, url, null, cover)
                } else {
                    val row = option!!
                    if (row.stream != null) VideoStreams.add(info, row, url, null) else EngineHost.addDownload(row.video.url, VideoSiteInfo.addOptions(info, row, url, null))
                }
                when {
                    res["ok"] == true -> {
                        VideoWork.delete(c, id)
                        (res["id"] as? String)?.let { remember(id, it) }
                    }
                    else -> {
                        val ended = if (res["code"] == "DUPLICATE") DUPLICATE else (res["code"] as? String) ?: VideoSites.FAILED
                        markFailed(fresh, ended)
                        VideoWork.save(c, fresh)
                        // Posted under the lock Cancel deletes under, so a cancelled job can't get its alert back.
                        notify(c, fresh, ended, null)
                    }
                }
            }
        } finally {
            CoverFetch.delete(c, cover)
        }
        return false
    }

    /**
     * The photos of a post, through the playlist queue the card's Photo and All use. The job ends once the queue is on disk;
     * if the app dies between the two, the job runs again and the queue's own duplicate check skips what already saved.
     */
    private fun addPhotos(c: Context, id: String, url: String, info: VideoSiteInfo.Info, withVideos: Boolean): Boolean {
        val spec = QuickVideoFlow.itemsSpec(info, url, withVideos, QuickSharePrefs.videoQuality(c))
        val res = try { PlaylistQueue.start(c, spec) } catch (t: Throwable) { mapOf("ok" to false) }
        val queue = (res["id"] as? String)?.takeIf { res["ok"] == true }
        val cancelled = synchronized(VideoWork.lock) {
            val fresh = VideoWork.load(c, id) ?: return@synchronized true
            if (queue != null) {
                VideoWork.delete(c, id)
                // Remembered under the lock Undo takes, so Undo finds either the job or this queue, never neither.
                rememberQueue(id, queue)
            } else {
                markFailed(fresh, VideoSites.FAILED)
                VideoWork.save(c, fresh)
                notify(c, fresh, VideoSites.FAILED, null)
            }
            false
        }
        // Undo landed while the queue was being written (the job file was already gone): the queue must not run on.
        if (cancelled && queue != null) PlaylistQueue.takeBack(c, queue)
        return false
    }

    private fun remember(jobId: String, downloadId: String) = keep(jobId, RecentAdd(downloadId, System.currentTimeMillis()))

    private fun rememberQueue(jobId: String, queueId: String) = keep(jobId, RecentAdd(null, System.currentTimeMillis(), queueId))

    private fun keep(jobId: String, add: RecentAdd) {
        // Kept well past the Undo window: a tap that waited for the lock behind this add is still measured to the tap, so a
        // record must not be dropped here the moment its window passes.
        val now = add.at
        recentAdds.entries.removeIf { now - it.value.at > RECENT_ADD_MS * 4 }
        recentAdds[jobId] = add
    }

    private val AUDIO_EXTS = setOf("m4a", "mp3", "opus", "ogg", "oga", "flac", "wav", "aac", "weba")

    /** True when Transfers already has a download of [url] of the same kind (sound or picture). */
    private fun inTransfers(url: String, audio: Boolean): Boolean {
        val list = try { EngineHost.call { NativeCore.nativeListTorrents() } } catch (t: Throwable) { return false }
        if (list["ok"] != true) return false
        return Json.list(list["downloads"]).any {
            VideoWork.pageLinkMatches(it["page_url"] as? String, url) && isSound(it) == audio
        }
    }

    /** True when a Transfers download is sound. The saved kind decides; a download from before it was recorded falls back to its extension. */
    fun isSound(download: Map<String, Any?>): Boolean {
        val ext = (download["name"] as? String)?.substringAfterLast('.', "")?.lowercase() ?: ""
        return download["sound"] as? Boolean ?: (ext in AUDIO_EXTS)
    }

    /**
     * What the job saves, as the card switches itself: a read with only sound (a SoundCloud track) saves sound whatever
     * Save as says, and one with no sound Maglev can save saves the picture. Audio follows the Audio settings (format,
     * sound quality, MP3 bitrate); a picture row follows [quality], or the Video quality setting ([videoQuality]) when the
     * job was saved as Audio. Both null when the read has no row Maglev can save.
     */
    internal fun kindFor(
        info: VideoSiteInfo.Info, quality: String, prefs: QuickSharePrefs.AudioPrefs, videoQuality: String,
    ): Pair<AudioAdd.Choice?, VideoSiteInfo.Option?> {
        val sound = AudioAdd.choose(info, prefs)
        val pictures = info.options.any { !it.audioOnly }
        val asAudio = when {
            !pictures -> true
            sound == null -> false
            else -> quality == "audio"
        }
        if (asAudio) return sound to null
        // "Ask each time" has no height: a job only gets here with Save as on Audio, so the default height stands in.
        val height = if (quality == "audio") videoQuality.takeIf { it != "ask" } ?: "1080p" else quality
        return null to VideoSiteInfo.pick(info, height)
    }

    private const val PLAYLIST = "PLAYLIST"
    private const val NO_SPACE = "NO_SPACE"
    private const val DUPLICATE = "DUPLICATE"
    /** The engine's answers to an add when the download folder can't be written: the job says to pick it again. */
    private val STORAGE_CODES = setOf("PERMISSION", "DISK_FULL")

    private fun playlist(c: Context, id: String) = fail(c, id, PLAYLIST)

    /** The step a code's notification offers, as the Transfers line names it (`VideoJob.action`). Every code has one. */
    private fun actionOf(code: String): String = when (code) {
        PLAYLIST -> "choose_videos"
        NO_SPACE -> "free_space"
        DUPLICATE, "ENGINE_UNAVAILABLE" -> "show"
        VideoSites.READ_TIMEOUT -> "try_again"
        else -> VideoErrorSteps.jobAction(code)
    }

    private fun titleOf(code: String, url: String, source: String?): String = when (code) {
        PLAYLIST -> QuickShareText.PLAYLIST_TITLE
        NO_SPACE -> QuickShareText.NO_SPACE_TITLE
        DUPLICATE -> QuickShareText.ALREADY_IN
        "ENGINE_UNAVAILABLE" -> QuickShareText.ENGINE_FAILED
        in STORAGE_CODES -> QuickShareText.STORAGE_TITLE
        VideoSites.READ_TIMEOUT -> QuickShareText.tooLong(VideoHosts.hostOf(url)?.removePrefix("www.") ?: url)
        else -> QuickShareText.errorTitle(code, source)
    }

    private fun bodyOf(code: String, extra: String?, site: String?, source: String?): String = when (code) {
        PLAYLIST -> QuickShareText.PLAYLIST_BODY
        NO_SPACE -> QuickShareText.freeUp(extra ?: "some space")
        DUPLICATE -> QuickShareText.ALREADY_BODY
        "ENGINE_UNAVAILABLE" -> ""
        in STORAGE_CODES -> QuickShareText.STORAGE_BODY
        VideoSites.READ_TIMEOUT -> QuickShareText.TOO_LONG_BODY
        else -> QuickShareText.errorBody(code, site, source)
    }

    private fun markFailed(j: JSONObject, code: String, extra: String? = null, site: String? = null, source: String? = null) {
        j.put("state", "failed").put("code", code).put("message", bodyOf(code, extra, site, source))
        // The site that asked for an account and where it would have come from (`details` on the bridge's errors).
        if (site != null) j.put("site", site) else j.remove("site")
        if (source != null) j.put("source", source) else j.remove("source")
        j.put("action", actionOf(code))
        j.remove("answer")
        j.remove("readAt")
    }

    /** Ends the job on a notification and a Transfers line. Nothing more happens to it until Try again or Dismiss. */
    private fun fail(c: Context, id: String, code: String, extra: String? = null, site: String? = null, source: String? = null) {
        // The post is made under the lock Cancel deletes under: a job Cancel took back between the save and the post
        // would otherwise get its alert (and a Try again that does nothing) back.
        synchronized(VideoWork.lock) {
            val j = VideoWork.load(c, id) ?: return
            if (j.optString("state") == "failed") return
            markFailed(j, code, extra, site, source)
            VideoWork.save(c, j)
            notify(c, j, code, extra)
        }
    }

    private fun notify(c: Context, j: JSONObject, code: String, extra: String?) {
        val site = j.optString("site").ifEmpty { null }
        val source = j.optString("source").ifEmpty { null }
        val id = j.getString("id")
        val url = j.getString("url")
        val step = actionOf(code)
        val (label, route) = when (step) {
            "choose_videos" -> QuickShareText.CHOOSE_VIDEOS to "choose-videos?url=" + Uri.encode(url)
            "open_browser" -> QuickShareText.OPEN_IN_BROWSER to "browser?url=" + Uri.encode(url)
            "free_space" -> QuickShareText.FREE_UP_SPACE to "free-space"
            "update" -> QuickShareText.UPDATE_NOW to "settings/updates"
            "open" -> QuickShareText.OPEN to "download-options?url=" + Uri.encode(url)
            "try_again" -> QuickShareText.TRY_AGAIN to null
            "storage" -> QuickShareText.OPEN_STORAGE to "settings/storage"
            else -> QuickShareText.SHOW to "from/notification"
        }
        VideoNotices.jobFailed(c, id, titleOf(code, url, source), bodyOf(code, extra, site, source).ifEmpty { url }, label, route, retry = step == "try_again")
    }

    /** A job as `videoWorkList` sends it. */
    fun toMap(j: JSONObject): Map<String, Any?> = linkedMapOf(
        "id" to j.optString("id"),
        "url" to j.optString("url"),
        "title" to j.optString("title"),
        "state" to j.optString("state"),
        "code" to (if (j.has("code")) j.optString("code") else null),
        "message" to (if (j.has("message")) j.optString("message") else null),
        "action" to (if (j.has("action")) j.optString("action") else null),
        "site" to (if (j.has("site")) j.optString("site") else null),
        "source" to (if (j.has("source")) j.optString("source") else null),
    )
}
