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
 */
object PlaylistQueue {
    private const val TAG = "MaglevQueue"
    /** Each entry's read limit: one stuck site can't hold the queue. */
    const val ENTRY_LIMIT_MS = 90_000L

    private val running = AtomicBoolean(false)
    private val timer = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "maglev-queue-timer").apply { isDaemon = true } }

    /** The holder id of the entry read in flight, so Stop can kill it. */
    @Volatile private var currentHolder: String? = null
    @Volatile private var currentQueue: String? = null

    private val FINAL = setOf("added", "duplicate", "failed", "timeout", "no_space", "stopped")
    private val QUALITIES = setOf("best", "1080p", "720p", "480p", "360p", "audio")

    /**
     * `videoQueueStart`: writes the queue to disk (synced) before it answers, then starts it. [spec] is
     * `{title, pageUrl, quality, folder?, entries: [{id, title, url}]}` with only the picked entries.
     */
    fun start(c: Context, spec: Map<String, Any?>): Map<String, Any?> {
        val entries = Json.list(spec["entries"])
        if (entries.isEmpty()) return Json.failure("INVALID_ARGUMENT", "Pick at least one video.")
        val quality = (spec["quality"] as? String)?.takeIf { it in QUALITIES } ?: "720p"
        val id = VideoWork.newId("queue")
        val arr = JSONArray()
        for ((i, e) in entries.withIndex()) {
            val url = (e["url"] as? String)?.trim() ?: continue
            if (!Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(url)) continue
            arr.put(
                JSONObject()
                    .put("id", (e["id"] as? String)?.ifEmpty { null } ?: "e$i")
                    .put("title", (e["title"] as? String) ?: "")
                    .put("url", url)
                    .put("result", "waiting"),
            )
        }
        if (arr.length() == 0) return Json.failure("INVALID_ARGUMENT", "Pick at least one video.")
        val q = JSONObject()
            .put("id", id)
            .put("kind", "queue")
            .put("title", (spec["title"] as? String) ?: "")
            .put("pageUrl", (spec["pageUrl"] as? String) ?: "")
            .put("quality", quality)
            .put("state", "running")
            .put("createdAt", System.currentTimeMillis())
            .put("entries", arr)
        (spec["folder"] as? String)?.takeIf { it.isNotBlank() }?.let { q.put("folder", it) }
        try {
            synchronized(VideoWork.lock) { VideoWork.save(c, q) }
        } catch (t: Throwable) {
            return Json.failure("DISK_FULL", "Couldn't save the list of videos.")
        }
        // The app is on screen, so Android lets the service start; it keeps running while the queue has work.
        BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        kick(c)
        return mapOf("ok" to true, "id" to id)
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
        VideoNotices.queueEnded(c, VideoWork.load(c, id) ?: return mapOf("ok" to true))
        EngineHost.pollNow()
        return mapOf("ok" to true)
    }

    /** Starts the runner thread when it isn't running. */
    fun kick(c: Context) {
        if (!running.compareAndSet(false, true)) return
        Thread({
            try {
                loop(c)
            } catch (t: Throwable) {
                Log.w(TAG, "queue runner stopped: ${t.message}")
            } finally {
                running.set(false)
                EngineHost.pollNow()
            }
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
        VideoWork.load(c, qid)?.let { VideoNotices.queueEnded(c, it) }
    }

    private fun downloads(): List<Map<String, Any?>> {
        val list = EngineHost.call { NativeCore.nativeListTorrents() }
        return if (list["ok"] == true) Json.list(list["downloads"]) else emptyList()
    }

    private fun diskFull(): Boolean = downloads().any { it["paused_by"] == "storage_full" }

    private fun loop(c: Context) {
        if (!QuickShareAdd.startEngine(c)) {
            Log.w(TAG, "engine didn't start; the queue waits for the next start")
            return
        }
        while (true) {
            val q = nextRunning(c) ?: return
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
                Log.w(TAG, "entry failed: ${t.message}")
                val eid = e.optString("id")
                update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", VideoSites.FAILED) }
            }
        }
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
            VideoSites.resolve(c, url, holder)
        } catch (x: VideoSites.VideoSitesException) {
            when {
                timedOut.get() -> update(c, qid, eid) { _, y -> y.put("result", "timeout") }
                x.code == VideoSites.CANCELLED -> Unit // Stop adding: the entry already says so
                else -> update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", x.code) }
            }
            null
        } finally {
            limit.cancel(false)
            currentHolder = null
            currentQueue = null
        }
        if (json == null) return
        val info = try { VideoSiteInfo.build(JSONObject(json), QuickSharePrefs.soundLanguage(c)) { VideoHosts.siteOf(VideoHosts.all(c), it) != null } } catch (t: Throwable) { null }
        val option = info?.let { VideoSiteInfo.pick(it, q.optString("quality", "720p")) }
        if (info == null || option == null) {
            update(c, qid, eid) { _, y -> y.put("result", "failed").put("code", "SITE_NO_FORMAT") }
            return
        }
        if (e.optString("title").isEmpty() && info.title.isNotEmpty()) update(c, qid, eid) { _, y -> y.put("title", info.title) }
        if (option.estBytes != null && QuickShareAdd.lowSpace(option.estBytes) != null) { storageFull(c, qid); return }
        if (!update(c, qid, eid) { _, y -> y.put("result", "adding") }) return
        // The add happens under the lock Stop takes, after checking the queue still runs: nothing is added after Stop.
        var full = false
        synchronized(VideoWork.lock) {
            val fresh = VideoWork.load(c, qid) ?: return
            if (fresh.optString("state") != "running") return
            val folder = q.optString("folder").ifEmpty { null }
            val res = if (option.stream != null) VideoStreams.add(info, option, url, folder) else EngineHost.addDownload(option.video.url, VideoSiteInfo.addOptions(info, option, url, folder))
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
                    "result" to e.optString("result"),
                    "code" to (if (e.has("code")) e.optString("code") else null),
                )
            },
        )
    }
}
