package com.maglev.engine.videosites

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import com.maglev.engine.service.DownloadNoticeModel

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

    /** Engine start: a kill mid-save leaves `<id>.json.tmp`; delete those a day old. */
    fun sweepTmp(c: Context) {
        com.maglev.engine.util.StaleTmp.sweep(dir(c), listOf(".json.tmp"))
    }

    /** [busy]'s answer until the next write: the service asks on every poll, and the files change far less often. */
    @Volatile private var busyCache: Boolean? = null

    /** [readingJobs]'s answer until the next write, so the notification's poll never reads the disk. */
    @Volatile private var readingCache: List<DownloadNoticeModel.Reading>? = null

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
        readingCache = null
        if (!tmp.renameTo(f)) {
            tmp.delete()
            throw java.io.IOException("Couldn't save $id")
        }
    }

    /** Ids are made by [newId]; anything with a path character in it is not one of ours. */
    fun safeId(id: String): Boolean = id.isNotEmpty() && id.all { it.isLetterOrDigit() || it == '-' || it == '_' }

    fun load(c: Context, id: String): JSONObject? = if (!safeId(id)) null else try {
        File(dir(c), "$id.json").takeIf { it.isFile }?.let { JSONObject(it.readText()) }
    } catch (t: Throwable) {
        Log.w(TAG, "unreadable $id: ${t.javaClass.simpleName}")
        null
    }

    /** Every saved item, oldest first. */
    fun all(c: Context): List<JSONObject> = (dir(c).listFiles() ?: emptyArray())
        .filter { it.isFile && it.name.endsWith(".json") }
        .mapNotNull { f -> try { JSONObject(f.readText()) } catch (t: Throwable) { null } }
        .sortedBy { it.optLong("createdAt") }

    fun delete(c: Context, id: String) {
        if (!safeId(id)) return
        File(dir(c), "$id.json").delete()
        busyCache = null
        readingCache = null
    }

    /** True while a queue runs or a job waits: the foreground service keeps running and a restart picks them up. */
    fun busy(c: Context): Boolean = busyCache ?: synchronized(lock) {
        // Under the lock every write takes, so a write can't land between reading the files and caching the answer.
        val now = try {
            // `undoing` is live: the runner finishes an Undo's removes after a restart.
            all(c).any { (it.optString("kind") == "queue" && it.optString("state") in setOf("running", "undoing")) || (it.optString("kind") == "job" && it.optString("state") in setOf("waiting", "reading", "adding")) }
        } catch (t: Throwable) {
            false
        }
        busyCache = now
        now
    }

    /**
     * The video jobs still being read (`waiting` or `reading`), for the download notification's count and rows. A job
     * in `adding` is left out: it is about to appear as a download, and counting both would count it twice.
     */
    fun readingJobs(c: Context): List<DownloadNoticeModel.Reading> = readingCache ?: synchronized(lock) {
        val now = try {
            all(c).filter { it.optString("kind") == "job" && it.optString("state") in setOf("waiting", "reading") }
                .map { DownloadNoticeModel.Reading(it.optString("id"), hostOf(it.optString("url")), it.optLong("createdAt")) }
        } catch (t: Throwable) {
            emptyList()
        }
        readingCache = now
        now
    }

    /** "youtube.com" from a page link; the whole link, cut, when it has no host. */
    private fun hostOf(url: String): String = try {
        java.net.URI(url).host?.removePrefix("www.")?.takeIf { it.isNotEmpty() } ?: url.take(40)
    } catch (t: Throwable) {
        url.take(40)
    }

    /** Starts the runners for whatever is on disk. Safe to call any number of times. */
    fun resume(c: Context) {
        PlaylistQueue.kick(c.applicationContext)
        VideoJobs.resume(c.applicationContext)
    }

    /** `videoWorkList()`: the queues and jobs that still have something to show, for Transfers. */
    fun list(c: Context): Map<String, Any?> {
        val items = synchronized(lock) { all(c) }
        // `usesAccount`: the queue has a grant to use your account, so its card on Transfers offers Stop using my account.
        val queues = items.filter { it.optString("kind") == "queue" }.map {
            val row = LinkedHashMap(PlaylistQueue.toMap(it))
            row["usesAccount"] = it.optString("state") == "running" && try {
                com.maglev.engine.videosites.signin.SignInGrants.sitesOf(c, it.optString("id")).isNotEmpty()
            } catch (_: Throwable) {
                false
            }
            row
        }
        val jobs = items.filter { it.optString("kind") == "job" }.map { VideoJobs.toMap(it) }
        return mapOf("ok" to true, "queues" to queues, "jobs" to jobs)
    }

    /**
     * True when [saved], a download's `page_url`, is the page link [url]. The engine saves a page link with a
     * secret-looking query (or a user name and password) cut down to scheme, host and path, so a plain comparison would
     * miss it after a restart and the entry would be added twice. Mirrors the engine's `has_secret_query` and `safe_url`.
     */
    fun pageLinkMatches(saved: String?, url: String): Boolean {
        if (saved.isNullOrEmpty()) return false
        if (saved == url) return true
        val u = try { java.net.URI(url) } catch (t: Throwable) { return false }
        val host = u.host ?: return false
        val login = !u.rawUserInfo.isNullOrEmpty()
        if (!login && !hasSecretQuery(u.rawQuery)) return false
        val port = if (u.port >= 0) ":${u.port}" else ""
        return saved == "${u.scheme}://$host$port${u.rawPath ?: ""}"
    }

    private val SECRET_WORDS = setOf(
        "token", "secret", "password", "passwd", "pwd", "signature", "sig", "credential", "credentials", "session",
        "sessionid", "apikey", "key", "auth", "authorization", "jwt", "sas", "expires", "expire", "sign", "hm", "rlkey",
    )
    private val SECRET_PARTS = listOf("token", "apikey", "signature", "secret", "password")

    private fun hasSecretQuery(rawQuery: String?): Boolean {
        if (rawQuery.isNullOrEmpty()) return false
        return rawQuery.split('&').any { pair ->
            val k = try {
                java.net.URLDecoder.decode(pair.substringBefore('='), "UTF-8").lowercase()
            } catch (t: Throwable) {
                pair.substringBefore('=').lowercase()
            }
            k.startsWith("x-amz-") || k.startsWith("x-goog-") || SECRET_PARTS.any { k.contains(it) } ||
                k.split(Regex("[^a-z0-9]")).any { it in SECRET_WORDS }
        }
    }

    /** Forgets a finished queue or a failed job. A running queue or a waiting job is refused. */
    fun dismiss(c: Context, id: String): Map<String, Any?> = synchronized(lock) {
        val item = load(c, id) ?: return@synchronized mapOf("ok" to true)
        // A batch that waits for Wi-Fi or is being undone is still work: Undo is never left half done by a dismiss.
        val live = (item.optString("kind") == "queue" && item.optString("state") in setOf("running", "waitingNetwork", "undoing")) ||
            (item.optString("kind") == "job" && item.optString("state") != "failed")
        if (live) return@synchronized mapOf("ok" to false, "code" to "INVALID_STATE", "message" to "It's still running.")
        delete(c, id)
        VideoNotices.cancel(c, id)
        mapOf("ok" to true)
    }
}
