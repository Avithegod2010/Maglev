package com.maglev.engine.videosites

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

/**
 * Video work that outlives a screen, kept on disk: the playlist queues ([PlaylistQueue]) and the Quick card's background
 * jobs ([VideoJobs]). One JSON file per item in `files/video-work/`, written to a temporary name, synced, then renamed,
 * so Android closing Maglev mid-write leaves the old file or the new one, never half of one. The foreground service runs
 * while any item still has work ([busy]), and restarts it after Android closed Maglev.
 */
object VideoWork {
    private const val TAG = "MaglevVideoWork"
    private const val DIR = "video-work"
    val lock = Any()

    private fun dir(c: Context) = File(c.filesDir, DIR).also { it.mkdirs() }

    /** [busy]'s answer until the next write: the service asks on every poll, and the files change far less often. */
    @Volatile private var busyCache: Boolean? = null

    fun newId(prefix: String): String = "$prefix-${System.currentTimeMillis().toString(36)}-${(Math.random() * 1e6).toLong().toString(36)}"

    /** Writes [item] durably under its `id`. Call under [lock]. */
    fun save(c: Context, item: JSONObject) {
        val id = item.getString("id")
        val f = File(dir(c), "$id.json")
        val tmp = File(dir(c), "$id.json.tmp")
        FileOutputStream(tmp).use { out ->
            out.write(item.toString().toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        busyCache = null
        if (!tmp.renameTo(f)) {
            tmp.delete()
            throw java.io.IOException("Couldn't save $id")
        }
    }

    fun load(c: Context, id: String): JSONObject? = try {
        File(dir(c), "$id.json").takeIf { it.isFile }?.let { JSONObject(it.readText()) }
    } catch (t: Throwable) {
        Log.w(TAG, "unreadable $id: ${t.message}")
        null
    }

    /** Every saved item, oldest first. */
    fun all(c: Context): List<JSONObject> = (dir(c).listFiles() ?: emptyArray())
        .filter { it.isFile && it.name.endsWith(".json") }
        .mapNotNull { f -> try { JSONObject(f.readText()) } catch (t: Throwable) { null } }
        .sortedBy { it.optLong("createdAt") }

    fun delete(c: Context, id: String) {
        File(dir(c), "$id.json").delete()
        busyCache = null
    }

    /** True while a queue runs or a job waits: the foreground service keeps running and a restart picks them up. */
    fun busy(c: Context): Boolean = busyCache ?: synchronized(lock) {
        // Under the lock every write takes, so a write can't land between reading the files and caching the answer.
        val now = try {
            all(c).any { (it.optString("kind") == "queue" && it.optString("state") == "running") || (it.optString("kind") == "job" && it.optString("state") in setOf("waiting", "reading")) }
        } catch (t: Throwable) {
            false
        }
        busyCache = now
        now
    }

    /** Starts the runners for whatever is on disk. Safe to call any number of times. */
    fun resume(c: Context) {
        PlaylistQueue.kick(c.applicationContext)
    }

    /** `videoWorkList()`: the queues and jobs that still have something to show, for Transfers. */
    fun list(c: Context): Map<String, Any?> {
        val items = synchronized(lock) { all(c) }
        val queues = items.filter { it.optString("kind") == "queue" }.map { PlaylistQueue.toMap(it) }
        return mapOf("ok" to true, "queues" to queues, "jobs" to emptyList<Any>())
    }

    /** Forgets a finished queue or a failed job. A running queue or a waiting job is refused. */
    fun dismiss(c: Context, id: String): Map<String, Any?> = synchronized(lock) {
        val item = load(c, id) ?: return@synchronized mapOf("ok" to true)
        val live = (item.optString("kind") == "queue" && item.optString("state") == "running") ||
            (item.optString("kind") == "job" && item.optString("state") != "failed")
        if (live) return@synchronized mapOf("ok" to false, "code" to "INVALID_STATE", "message" to "It's still running.")
        delete(c, id)
        VideoNotices.cancel(c, id)
        mapOf("ok" to true)
    }
}
