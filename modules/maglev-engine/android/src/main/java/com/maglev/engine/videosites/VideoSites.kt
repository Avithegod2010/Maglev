package com.maglev.engine.videosites

import android.content.Context
import android.util.Log
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import java.io.BufferedInputStream
import java.io.InputStream
import java.util.zip.ZipInputStream
import org.json.JSONArray
import org.json.JSONObject

/**
 * Video sites. yt-dlp, through youtubedl-android, only finds the file addresses of a video page. Maglev's own
 * downloader fetches them. The library is initialised on the first resolve, never on the main thread (the caller runs
 * [resolve] on an IO thread).
 *
 * Library API, version 0.18.1: `YoutubeDL.init(context)`, `execute(request, processId, callback)` and
 * `destroyProcessById(processId)`.
 * https://github.com/yausername/youtubedl-android/blob/0.18.1/library/src/main/java/com/yausername/youtubedl_android/YoutubeDL.kt
 */
object VideoSites {
    class VideoSitesException(val code: String, message: String) : Exception(message)

    const val NOT_SUPPORTED = "SITE_NOT_SUPPORTED"
    const val NEEDS_LOGIN = "SITE_NEEDS_LOGIN"
    const val NO_VIDEO = "SITE_NO_VIDEO"
    const val FAILED = "SITE_FAILED"
    const val UNAVAILABLE = "VIDEO_SITES_UNAVAILABLE"
    /** A read failed while the library's built-in copy still runs: the sites refuse that copy. The screen offers Update now. */
    const val OUTDATED = "VIDEO_SITES_OUTDATED"
    private const val OUTDATED_MESSAGE =
        "Video support still runs the version that came with the app, and sites refuse it. Maglev gets the new one by itself on Wi-Fi, or tap Update now."

    @Volatile
    private var ready = false

    private const val TAG = "MaglevVideoSites"

    @Volatile
    private var installedCache: Triple<Long, Long, String?>? = null

    /**
     * What the Settings row shows: the version read from the yt-dlp file that actually runs, null before the first read
     * or update put one in place (the built-in copy), or "unknown" when the file can't be read. No saved tag is
     * consulted, so nothing can say a version the file doesn't have.
     */
    fun versionLabel(context: Context): String? = try {
        if (YtDlpInstall.file(context).isFile) installedVersion(context) ?: "unknown" else null
    } catch (t: Throwable) {
        null
    }

    /** The version inside the yt-dlp file that runs, or null when there is no file yet or it can't be read. */
    fun installedVersion(context: Context): String? = try {
        val f = YtDlpInstall.file(context)
        if (!f.isFile) {
            null
        } else {
            val key = f.length() to f.lastModified()
            val hit = installedCache
            if (hit != null && hit.first == key.first && hit.second == key.second) {
                hit.third
            } else {
                val v = try {
                    f.inputStream().use { zipVersion(it) }
                } catch (t: Throwable) {
                    null
                }
                if (v == null) Log.w(TAG, "couldn't read the version inside the yt-dlp file (${f.length()} bytes)")
                installedCache = Triple(key.first, key.second, v)
                v
            }
        }
    } catch (t: Throwable) {
        null
    }

    /**
     * A yt-dlp file is a zip behind a `#!/usr/bin/env python3` line. Reads `__version__` from `yt_dlp/version.py`
     * (an early entry) by streaming from the first local file header, so the zip's offsets don't matter.
     */
    internal fun zipVersion(raw: InputStream): String? {
        val input = BufferedInputStream(raw, 8192)
        input.mark(4096)
        val head = ByteArray(4096)
        val n = input.read(head).coerceAtLeast(0)
        input.reset()
        var start = -1
        for (i in 0 until n - 3) {
            if (head[i] == 'P'.code.toByte() && head[i + 1] == 'K'.code.toByte() && head[i + 2] == 3.toByte() && head[i + 3] == 4.toByte()) {
                start = i
                break
            }
        }
        if (start < 0) return null
        var skipped = 0L
        while (skipped < start) {
            val s = input.skip(start - skipped)
            if (s <= 0) return null
            skipped += s
        }
        val zip = ZipInputStream(input)
        while (true) {
            val entry = zip.nextEntry ?: return null
            if (entry.name == "yt_dlp/version.py") {
                val text = zip.readBytes().toString(Charsets.UTF_8)
                return Regex("""__version__\s*=\s*['"]([^'"]+)['"]""").find(text)?.groupValues?.get(1)
            }
        }
    }

    /**
     * True while the yt-dlp that runs is not one this app checked and saw run: a fresh install still on the library's
     * built-in copy (a year behind the sites), or a copy left by an older Maglev. [VideoSitesUpdater] then asks for one
     * update soon instead of waiting for the daily one.
     */
    fun needsUpdateSoon(context: Context): Boolean = try {
        !YtDlpInstall.runsCheckedDownload(context)
    } catch (t: Throwable) {
        false
    }

    data class UpdateResult(val status: String, val version: String?)

    const val UPDATED = "updated"
    const val CURRENT = "current"
    const val UPDATE_FAILED = "failed"

    /** What the Settings line and the debug log say about the last check (`result` in the status file). */
    const val RESULT_UPDATED = "updated"
    const val RESULT_CURRENT = "current"
    const val RESULT_FAILED = "failed"
    const val RESULT_BLOCKED = "blocked"
    /** The newest release failed its test run on this phone's Python, so the previous copy stayed. */
    const val RESULT_ROLLED_BACK = "rolledBack"

    private val updateLock = Any()

    /**
     * Replaces yt-dlp with its newest stable release, or finds it already in place. Never throws: any failure is
     * `failed`, and the copy in use stays. Two calls never run at once; the second waits and then finds it current.
     *
     * Steps (see the self-updating-parts model): check the newest release's SHA-256 against the file in use, download
     * next to it, check the download's SHA-256, read its version, then swap and test-run under the write lock
     * ([YtDlpInstall.install]), which rolls back when the run fails.
     *
     * [manual] is "Check now" or an Update button. It may use mobile data even with "Update on mobile data" off,
     * because the person asked for it now. Both kinds honour Wi-Fi only and VPN only, as every other download does.
     */
    fun update(context: Context, manual: Boolean): UpdateResult = synchronized(updateLock) { updateLocked(context, manual) }

    @Suppress("UNUSED_PARAMETER")
    private fun updateLocked(context: Context, manual: Boolean): UpdateResult {
        return try {
            ensureInit(context)
            if (com.maglev.engine.browser.BrowserGovernance.blockedReason(context) != null) {
                note(context, RESULT_BLOCKED, null, checked = false)
                return UpdateResult(UPDATE_FAILED, versionLabel(context))
            }
            val latest = YtDlpRelease.latest()
            val running = YtDlpInstall.runningSha256(context)
            if (running == latest.sha256) {
                // In place already, and its bytes are the published ones: from now on it counts as checked.
                YtDlpInstall.writeStatus(context) { it.put("installedSha", running) }
                note(context, RESULT_CURRENT, null, checked = true)
                return UpdateResult(CURRENT, versionLabel(context))
            }
            if (latest.sha256 == YtDlpInstall.readStatus(context).optString("badSha", "")) {
                // This release already failed its test run here. Keep the copy that works until a newer one is out.
                note(context, RESULT_ROLLED_BACK, null, checked = true)
                return UpdateResult(UPDATE_FAILED, versionLabel(context))
            }
            val tmp = YtDlpInstall.downloadFile(context)
            val got = YtDlpRelease.download(latest.tag, tmp)
            if (got != latest.sha256) {
                tmp.delete()
                Log.w(TAG, "yt-dlp ${latest.tag}: the download's SHA-256 doesn't match SHA2-256SUMS; deleted")
                note(context, RESULT_FAILED, "The download didn't match its published checksum.", checked = true)
                return UpdateResult(UPDATE_FAILED, versionLabel(context))
            }
            val version = try {
                tmp.inputStream().use { zipVersion(it) }
            } catch (t: Throwable) {
                null
            }
            when (YtDlpInstall.install(context, version)) {
                YtDlpInstall.Outcome.INSTALLED -> {
                    YtDlpInstall.writeStatus(context) { it.put("installedSha", latest.sha256).remove("badSha") }
                    Log.i(TAG, "yt-dlp ${version ?: latest.tag} installed and ran")
                    note(context, RESULT_UPDATED, null, checked = true)
                    UpdateResult(UPDATED, versionLabel(context))
                }
                YtDlpInstall.Outcome.ROLLED_BACK -> {
                    YtDlpInstall.writeStatus(context) { it.put("badSha", latest.sha256) }
                    note(context, RESULT_ROLLED_BACK, "yt-dlp ${version ?: latest.tag} didn't run on this phone.", checked = true)
                    UpdateResult(UPDATE_FAILED, versionLabel(context))
                }
                YtDlpInstall.Outcome.BUSY -> {
                    tmp.delete()
                    note(context, RESULT_FAILED, "A video was being read the whole time. It tries again later.", checked = true)
                    UpdateResult(UPDATE_FAILED, versionLabel(context))
                }
                YtDlpInstall.Outcome.FAILED -> {
                    tmp.delete()
                    note(context, RESULT_FAILED, "Couldn't save the new copy.", checked = true)
                    UpdateResult(UPDATE_FAILED, versionLabel(context))
                }
            }
        } catch (e: YtDlpRelease.ReleaseException) {
            Log.w(TAG, "yt-dlp check failed: ${e.code} ${e.message}")
            note(context, RESULT_FAILED, e.message, checked = false)
            UpdateResult(UPDATE_FAILED, versionLabel(context))
        } catch (t: Throwable) {
            Log.w(TAG, "yt-dlp update failed: ${t.message}")
            note(context, RESULT_FAILED, t.message?.take(200), checked = false)
            UpdateResult(UPDATE_FAILED, versionLabel(context))
        }
    }

    /** Records the outcome; [checked] moves "checked …" only when GitHub was reached. Never throws. */
    private fun note(context: Context, result: String, error: String?, checked: Boolean) {
        YtDlpInstall.writeStatus(context) {
            it.put("result", result)
            if (error == null) it.remove("error") else it.put("error", error)
            if (checked) it.put("checkedAt", System.currentTimeMillis())
        }
        Log.i(TAG, "yt-dlp status: ${statusLine(context)}")
    }

    /** Epoch ms of the last check that reached GitHub, or 0 when there was none on this phone. */
    fun lastCheck(context: Context): Long = YtDlpInstall.readStatus(context).optLong("checkedAt", 0L)

    /** One line for the debug log: version in use, last check, result and error. */
    fun statusLine(context: Context): String {
        val s = YtDlpInstall.readStatus(context)
        return "running=${versionLabel(context) ?: "built-in"} checked=${YtDlpInstall.runsCheckedDownload(context)} " +
            "lastCheckAt=${s.optLong("checkedAt", 0L)} result=${s.optString("result", "none")} error=${s.optString("error", "")}"
    }

    /** `{ version, lastCheckAt, result, error, builtIn }` for Settings. */
    fun report(context: Context): Map<String, Any?> {
        val s = YtDlpInstall.readStatus(context)
        val last = s.optLong("checkedAt", 0L)
        return linkedMapOf(
            "version" to versionLabel(context),
            "lastCheckAt" to (if (last > 0L) last.toDouble() else null),
            "result" to (if (s.has("result")) s.optString("result") else null),
            "error" to (if (s.has("error")) s.optString("error") else null),
            "builtIn" to !YtDlpInstall.runsCheckedDownload(context),
        )
    }

    /**
     * Starts the library once per process, never on the main thread. Before that, puts back a previous yt-dlp whose
     * replacement never finished its test run ([YtDlpInstall.recover]); the library's init then copies its built-in
     * copy in only if the path is still empty.
     */
    /** True once the library is up in this process: the first read after an install unpacks Python first. */
    fun isReady(): Boolean = ready

    /** Starts the library now, on the caller's thread, so a card can start its clocks only once reads can run. */
    fun prepare(context: Context) = ensureInit(context)

    private fun ensureInit(context: Context) {
        if (ready) return
        synchronized(this) {
            if (ready) return
            try {
                YtDlpInstall.recover(context)
                YoutubeDL.init(context)
            } catch (t: Throwable) {
                throw VideoSitesException(UNAVAILABLE, "Video sites aren't available in this build.")
            }
            ready = true
        }
    }


    // region reads

    /**
     * One yt-dlp read of one link. Every read runs under its own process id (`maglev-read-<n>`), because
     * `YoutubeDL.execute(request, processId, callback)` refuses an id that is already in its map. Several holders can
     * wait on one read (the card, then the background job that takes it over, or Download options attaching to it);
     * the read is killed only when the last holder lets go.
     */
    private class Read(val url: String, val processId: String) {
        val holders = HashSet<String>()
        val done = java.util.concurrent.CountDownLatch(1)
        @Volatile var json: String? = null
        @Volatile var error: VideoSitesException? = null
        @Volatile var finished = false
        @Volatile var killing = false
    }

    private val readSeq = java.util.concurrent.atomic.AtomicLong()
    private val readsLock = Any()
    /** Live reads by link. Guarded by [readsLock]. */
    private val readsByUrl = HashMap<String, Read>()
    /** Live reads by holder id. Guarded by [readsLock]. */
    private val readsByHolder = HashMap<String, Read>()
    /**
     * Holders [reserve]d by a bridge call whose read hasn't started yet (it starts on another thread). Guarded by
     * [readsLock]. A [cancel] that arrives in that gap moves the holder to [cancelledEarly], and the read refuses to start.
     */
    private val reserved = HashSet<String>()
    private val cancelledEarly = HashSet<String>()

    /** How long a read answer stays usable for a download: site links expire. */
    const val FRESH_MS = 10 * 60 * 1000L
    /** Cache files older than this are deleted. */
    private const val CACHE_KEEP_MS = 30 * 60 * 1000L
    /** How often a kill is repeated until the read's `execute` returns. */
    private const val KILL_RETRY_MS = 200L

    const val CANCELLED = "CANCELLED"
    const val STREAM_ONLY = "SITE_STREAM_ONLY"
    const val PROTECTED = "SITE_PROTECTED"
    const val VIDEO_UNAVAILABLE = "SITE_UNAVAILABLE"
    const val UPCOMING = "SITE_UPCOMING"
    const val LIVE = "STREAM_LIVE"
    const val PLAYLIST_EMPTY = "PLAYLIST_EMPTY"
    const val READ_TIMEOUT = "READ_TIMEOUT"
    const val LAN_ADDRESS = "LAN_ADDRESS"

    /** A fresh holder id for a caller that doesn't bring one (`maglev-hold-<n>`). */
    fun newHolder(): String = "maglev-hold-${readSeq.incrementAndGet()}"

    /**
     * Registers [holder] before its read starts on another thread, so a [cancel] in between isn't lost: call it on the
     * caller's thread, before launching the read. The read then refuses to start ([CANCELLED]).
     */
    fun reserve(holder: String) {
        synchronized(readsLock) { reserved += holder }
    }

    /** [validateUrl], letting go of [holder]'s reservation when the link is refused before any read. */
    private fun validateFor(holder: String, url: String): String = try {
        validateUrl(url)
    } catch (e: VideoSitesException) {
        synchronized(readsLock) { reserved -= holder; cancelledEarly -= holder }
        throw e
    }

    /** Takes [holder] out of [reserved]. Throws [CANCELLED] when it was cancelled before its read started. Call under [readsLock]. */
    private fun claimLocked(holder: String) {
        reserved -= holder
        if (cancelledEarly.remove(holder)) throw VideoSitesException(CANCELLED, "Stopped.")
    }

    /** A link made safe to read: http(s), a host, no control characters or spaces, not on the local network. */
    private fun validateUrl(url: String): String {
        val clean = url.trim()
        val hasBadChar = clean.any { it.code < 0x20 || it.code == 0x7F || it.isWhitespace() }
        val host = if (!hasBadChar && Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(clean)) {
            android.net.Uri.parse(clean).host
        } else {
            null
        }
        if (host.isNullOrBlank()) throw VideoSitesException(FAILED, "Couldn't read this video. Try again.")
        // The same guard the browser uses for a typed address: a page must not make Maglev read a phone on the network.
        if (com.maglev.engine.browser.LocalHost.isLanHost(host)) {
            throw VideoSitesException(LAN_ADDRESS, "Maglev doesn't read video from addresses on your own network.")
        }
        return clean
    }

    /**
     * Runs yt-dlp for [url] and returns the trimmed JSON text (see [trim]). Throws [VideoSitesException]; a read killed
     * by [cancel] throws [CANCELLED]. [holder] names this caller's hold on the read, for [cancel] and [handOver].
     * An answer read less than [FRESH_MS] ago is returned from the cache, and a read of the same link that is still
     * running is joined, so the card, its background job and Download options never read one link twice. [fresh] skips
     * the cache (a refresh of expired links, or Try again): a running read is still joined, since it is fresh.
     */
    fun resolve(context: Context, url: String, holder: String = newHolder(), fresh: Boolean = false, takeOver: String? = null): String {
        val clean = validateFor(holder, url)
        val read: Read
        val starts: Boolean
        val hit: String?
        // One lock for the whole take-over (`YouTapMoreOptions`): claim the reservation, move [takeOver]'s hold here, read
        // the cache and join or start a read. A cancel can only land before this block (the read then refuses to start) or
        // after it (the holder then owns a live read), never in between.
        try {
            synchronized(readsLock) {
                claimLocked(holder)
                val handed = takeOver != null && handOverLocked(takeOver, holder)
                // A read taken over is joined as it is; otherwise a fresh cache entry answers before any running read.
                hit = if (!handed && !fresh) cached(context, clean) else null
                val running = if (handed) readsByHolder[holder] else readsByUrl[clean]?.takeIf { !it.killing && !it.finished }
                if (hit != null) {
                    read = Read(clean, "maglev-read-cache")
                    starts = false
                } else if (running != null) {
                    read = running
                    starts = false
                } else {
                    read = Read(clean, "maglev-read-${readSeq.incrementAndGet()}")
                    readsByUrl[clean] = read
                    starts = true
                }
                if (hit == null) {
                    read.holders += holder
                    readsByHolder[holder] = read
                }
            }
        } catch (e: VideoSitesException) {
            // Cancelled before the take-over: the card's read has no screen to wait for it, so it is let go too.
            if (takeOver != null) cancel(takeOver)
            throw e
        }
        if (hit != null) return hit
        try {
            if (starts) run(context, read) else read.done.await()
            read.error?.let { throw it }
            return read.json ?: throw VideoSitesException(FAILED, "Couldn't read this video. Try again.")
        } finally {
            synchronized(readsLock) {
                read.holders -= holder
                if (readsByHolder[holder] === read) readsByHolder.remove(holder)
            }
        }
    }

    /** The read itself, on the caller's thread. Records the answer on [read] and wakes every holder. */
    private fun run(context: Context, read: Read) {
        try {
            ensureInit(context) // never downloads here: a read must not wait on yt-dlp's download (VideoSitesUpdater does that)
            val request = YoutubeDLRequest(read.url)
            request.addOption("--dump-single-json")
            request.addOption("--no-playlist")
            request.addOption("--no-warnings")
            request.addOption("--socket-timeout", 20)
            val raw = executeJson(context, read, request)
            val trimmed = trim(raw)
            checkReadable(trimmed)?.let { throw it }
            val text = trimmed.toString()
            read.json = text
            store(context, read.url, text)
        } catch (e: VideoSitesException) {
            read.error = e
        } catch (t: Throwable) {
            read.error = VideoSitesException(FAILED, "Couldn't read this video. Try again.")
        } finally {
            synchronized(readsLock) {
                read.finished = true
                if (readsByUrl[read.url] === read) readsByUrl.remove(read.url)
            }
            read.done.countDown()
        }
    }

    /** `execute` under the read lock and this read's process id. Maps a kill to [CANCELLED] and every failure to a code. */
    private fun executeJson(context: Context, read: Read, request: YoutubeDLRequest): JSONObject {
        // A kill that landed before the process started: don't start it. The kill loop covers the gap after this check.
        if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
        val out = try {
            // The read lock keeps a swap of the yt-dlp file away while this runs.
            YtDlpInstall.reading { YoutubeDL.execute(request, read.processId, null).out }
        } catch (e: YoutubeDL.CanceledException) {
            throw VideoSitesException(CANCELLED, "Stopped.")
        } catch (t: Throwable) {
            if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
            val e = classify(t.message)
            // A plain failure on the built-in copy is almost always that copy's age, so say so instead of "Try again".
            if (e.code == FAILED && !YtDlpInstall.runsCheckedDownload(context)) throw VideoSitesException(OUTDATED, OUTDATED_MESSAGE)
            throw e
        }
        if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
        return try {
            JSONObject(out.trim())
        } catch (e: Exception) {
            throw VideoSitesException(FAILED, "Couldn't read this video. Try again.")
        }
    }

    /**
     * Lets go of [holder]'s hold on its read. When no other holder waits, the read is killed: `destroyProcessById` is
     * called every [KILL_RETRY_MS] until the read's `execute` returns, because a call made before the process started
     * finds nothing to kill. False when [holder] holds no live read.
     */
    fun cancel(holder: String): Boolean {
        val read: Read
        synchronized(readsLock) {
            val found = readsByHolder.remove(holder)
            if (found == null) {
                // Reserved but not started yet: mark it, and the read refuses to start.
                if (!reserved.remove(holder)) return false
                cancelledEarly += holder
                return true
            }
            read = found
            read.holders -= holder
            // A hold handed over before its read was claimed: the claim must refuse (see [handOver] and [resolve]).
            if (reserved.remove(holder)) cancelledEarly += holder
            if (read.holders.isNotEmpty() || read.finished) return true
            read.killing = true
            if (readsByUrl[read.url] === read) readsByUrl.remove(read.url)
        }
        Thread({
            while (read.done.count > 0) {
                try {
                    YoutubeDL.destroyProcessById(read.processId)
                } catch (t: Throwable) {
                    // The library isn't up yet: the read hasn't started, and the next round tries again.
                }
                try { read.done.await(KILL_RETRY_MS, java.util.concurrent.TimeUnit.MILLISECONDS) } catch (e: InterruptedException) { return@Thread }
            }
        }, "maglev-read-kill").start()
        return true
    }

    /** Moves [from]'s hold on a read to [to] in one step, so the read never has no holder in between. */
    fun handOver(from: String, to: String): Boolean = synchronized(readsLock) { handOverLocked(from, to) }

    /** [handOver] under [readsLock]. */
    private fun handOverLocked(from: String, to: String): Boolean {
        val read = readsByHolder.remove(from) ?: return false
        read.holders -= from
        if (read.finished || read.killing) return false
        read.holders += to
        readsByHolder[to] = read
        return true
    }

    private val limitTimer = java.util.concurrent.Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "maglev-read-limit").apply { isDaemon = true } }

    /**
     * Kills [holder]'s read at the 3-minute limit ([VideoJobs.READ_LIMIT_MS]) counted from [since] (epoch ms; now when
     * missing or not in the past 3 minutes). A read taken over from the Quick card has already used part of it. A read
     * that has ended by then makes this a no-op, and the caller sees [CANCELLED] when the limit hits.
     */
    fun limitRead(holder: String, since: Long?) {
        val now = System.currentTimeMillis()
        val start = if (since != null && since in (now - VideoJobs.READ_LIMIT_MS)..now) since else now
        val wait = (start + VideoJobs.READ_LIMIT_MS - now).coerceAtLeast(0)
        limitTimer.schedule({ cancel(holder) }, wait, java.util.concurrent.TimeUnit.MILLISECONDS)
    }

    /** True while [url] has a read running that isn't being killed. */
    fun isReading(url: String): Boolean = synchronized(readsLock) { readsByUrl[url.trim()]?.let { !it.finished && !it.killing } == true }

    // endregion

    // region read cache

    private fun cacheDir(context: Context) = java.io.File(context.filesDir, "video-reads").also { it.mkdirs() }

    private fun cacheFile(context: Context, url: String): java.io.File {
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(url.toByteArray(Charsets.UTF_8))
        return java.io.File(cacheDir(context), digest.joinToString("") { "%02x".format(it) }.take(32) + ".json")
    }

    /** The cached read of [url] when it is less than [FRESH_MS] old, else null. Also sweeps entries over 30 minutes old. */
    fun cached(context: Context, url: String): String? = try {
        val now = System.currentTimeMillis()
        cacheDir(context).listFiles()?.forEach { if (now - it.lastModified() > CACHE_KEEP_MS) it.delete() }
        val f = cacheFile(context, url)
        if (!f.isFile) {
            null
        } else {
            val o = JSONObject(f.readText())
            if (o.optString("url") == url && now - o.optLong("readAt") in 0 until FRESH_MS) o.optString("json").ifEmpty { null } else null
        }
    } catch (t: Throwable) {
        null
    }

    /** When the cached read of [url] was made (epoch ms), however old, or null when there is none. Download options shows the age it checks. */
    fun readAt(context: Context, url: String): Long? = try {
        val f = cacheFile(context, url)
        if (!f.isFile) null else JSONObject(f.readText()).takeIf { it.optString("url") == url }?.optLong("readAt")?.takeIf { it > 0L }
    } catch (t: Throwable) {
        null
    }

    /**
     * Forgets every cached read. Called after a new yt-dlp is installed: answers from the old one may hold links it
     * read wrongly, and the new one should get its chance.
     */
    fun clearReadCache(context: Context) {
        try {
            cacheDir(context).listFiles()?.forEach { it.delete() }
        } catch (t: Throwable) {
            // A stale entry only lives 10 minutes anyway.
        }
    }

    private fun store(context: Context, url: String, json: String) {
        try {
            val f = cacheFile(context, url)
            val tmp = java.io.File(f.path + ".tmp")
            tmp.writeText(JSONObject().put("url", url).put("readAt", System.currentTimeMillis()).put("json", json).toString())
            if (!tmp.renameTo(f)) tmp.delete()
        } catch (t: Throwable) {
            // A cache miss only costs a second read.
        }
    }

    // endregion

    // region errors

    /** Maps yt-dlp's error text to an app error code. Unavailable is checked before sign-in: "private video" is not a sign-in. */
    fun classify(message: String?): VideoSitesException {
        val m = (message ?: "").lowercase()
        return when {
            m.contains("unsupported url") ->
                VideoSitesException(NOT_SUPPORTED, "No video Maglev can read here. Open it in Maglev's browser to find the video.")
            NO_VIDEO_HINTS.any { m.contains(it) } ->
                VideoSitesException(NO_VIDEO, "There's nothing here to download.")
            DRM_HINTS.any { m.contains(it) } ->
                VideoSitesException(PROTECTED, "The site locks this video, so Maglev can't save it.")
            UNAVAILABLE_HINTS.any { m.contains(it) } ->
                VideoSitesException(VIDEO_UNAVAILABLE, "It may be private, removed or blocked where you are.")
            UPCOMING_HINTS.any { m.contains(it) } ->
                VideoSitesException(UPCOMING, "Try again once it's out.")
            LOGIN_HINTS.any { m.contains(it) } ->
                VideoSitesException(
                    NEEDS_LOGIN,
                    "This site only shows the video to signed-in people. Open it in Maglev's browser, sign in and play it.",
                )
            else -> VideoSitesException(FAILED, "Couldn't read this video. Try again.")
        }
    }

    /**
     * What yt-dlp says when the page is real but holds no video, for example a text or picture post on X
     * ("No video could be found in this tweet", "There's no video in this tweet") or "No video formats found".
     */
    private val NO_VIDEO_HINTS = listOf(
        "no video could be found", "no video in this", "no video formats found", "no media found", "there is no video",
    )

    private val DRM_HINTS = listOf("drm protected", "widevine", "is drm", "drm-protected")

    private val UNAVAILABLE_HINTS = listOf(
        "video unavailable", "has been removed", "private video", "not available in your country", "video is private",
        "this video is unavailable", "no longer available", "been terminated", "geo restrict",
        // Not the bare "is not available": yt-dlp also says "Requested format is not available", which isn't this.
        "video is not available", "is not available in your", "this video is not available",
    )

    private val UPCOMING_HINTS = listOf("premieres in", "this live event will begin", "is upcoming")

    private val LOGIN_HINTS = listOf(
        "login", "log in", "sign in", "cookies", "members-only", "confirm your age", "age-restricted",
    )

    /**
     * A read that answered but holds nothing Maglev can save: a live or upcoming stream, a video locked on every format,
     * or one sent only in small pieces (HLS or DASH) that the stream path can't save. Null when it has a plain file or a
     * stream it can save, or no formats at all (the
     * screen then says what it says for no video). Pure: works on the trimmed JSON.
     */
    fun checkReadable(trimmed: JSONObject): VideoSitesException? {
        val liveStatus = trimmed.optString("live_status", "")
        if (liveStatus == "is_upcoming") return VideoSitesException(UPCOMING, "Try again once it's out.")
        if (trimmed.optBoolean("is_live", false) || liveStatus == "is_live") {
            return VideoSitesException(LIVE, "Maglev can save it once the stream has ended.")
        }
        val formats = trimmed.optJSONArray("formats") ?: return null
        if (formats.length() == 0) return null
        var plain = 0
        var pieces = 0
        var locked = 0
        var savable = 0
        for (i in 0 until formats.length()) {
            val f = formats.optJSONObject(i) ?: continue
            if (f.optBoolean("has_drm", false)) { locked++; continue }
            val p = f.optString("protocol", "")
            if (p == "https" || p == "http") plain++
            else if (p.startsWith("m3u8") || p == "http_dash_segments") {
                pieces++
                if (VideoSiteInfo.streamSavable(f)) savable++
            }
        }
        if (locked == formats.length()) return VideoSitesException(PROTECTED, "The site locks this video, so Maglev can't save it.")
        // Pieces Maglev can save through the stream path are a readable page (SoundCloud); only the rest is stream-only.
        if (plain == 0 && pieces > 0 && savable == 0) {
            return VideoSitesException(
                STREAM_ONLY,
                "This site sends the video in small pieces. Open it in Maglev's browser, play it, then tap the video in Find videos.",
            )
        }
        return null
    }

    // endregion

    // region trim

    private val TOP_KEYS = listOf(
        "id", "title", "uploader", "thumbnail", "duration", "extractor_key", "webpage_url", "is_live", "live_status", "_type",
        "playlist_count",
    )
    private val FORMAT_KEYS = listOf(
        "format_id", "url", "ext", "vcodec", "acodec", "height", "width", "filesize", "filesize_approx",
        "tbr", "abr", "audio_channels", "protocol", "http_headers", "language", "language_preference", "format_note",
        "has_drm", "dynamic_range", "manifest_url",
    )

    /**
     * Keeps only what the app needs: title, thumbnail, duration, site, live state, the formats' addresses, codecs,
     * sizes and headers, and the subtitle languages (`{language: [ext]}`, no links: they expire, so subtitles are
     * fetched again at add time). A page with several videos gives its first one and says how many in `playlist_count`.
     */
    fun trim(raw: JSONObject): JSONObject {
        val entries = raw.optJSONArray("entries")
        val picked = if (!raw.has("formats") && entries != null) {
            var found: JSONObject? = null
            for (i in 0 until entries.length()) {
                val entry = entries.optJSONObject(i) ?: continue
                val fmts = entry.optJSONArray("formats")
                if (fmts != null && fmts.length() > 0) {
                    found = entry
                    break
                }
            }
            found ?: entries.optJSONObject(0)
        } else {
            null
        }
        val src = picked ?: raw
        val out = JSONObject()
        for (k in TOP_KEYS) {
            if (src.has(k) && !src.isNull(k)) out.put(k, src.get(k))
        }
        if (picked != null && entries != null) out.put("playlist_count", entries.length())
        val formats = JSONArray()
        val list = src.optJSONArray("formats")
        if (list != null) {
            for (i in 0 until list.length()) {
                val f = list.optJSONObject(i) ?: continue
                val keep = JSONObject()
                for (k in FORMAT_KEYS) {
                    if (f.has(k) && !f.isNull(k)) keep.put(k, f.get(k))
                }
                formats.put(keep)
            }
        }
        out.put("formats", formats)
        trimSubtitles(src.optJSONObject("subtitles"))?.let { out.put("subtitles", it) }
        trimSubtitles(src.optJSONObject("automatic_captions"))?.let { out.put("automatic_captions", it) }
        return out
    }

    /** `{language: [{ext, url, …}]}` → `{language: [ext]}`; live chat and other non-text tracks are left out. */
    private fun trimSubtitles(subs: JSONObject?): JSONObject? {
        if (subs == null) return null
        val out = JSONObject()
        val keys = subs.keys()
        while (keys.hasNext()) {
            val lang = keys.next()
            if (lang == "live_chat" || lang.length > 20) continue
            val tracks = subs.optJSONArray(lang) ?: continue
            val exts = JSONArray()
            val seen = HashSet<String>()
            for (i in 0 until tracks.length()) {
                val ext = tracks.optJSONObject(i)?.optString("ext", "") ?: ""
                if (ext in SUBTITLE_EXTS && seen.add(ext)) exts.put(ext)
            }
            if (exts.length() > 0) out.put(lang, exts)
        }
        return if (out.length() > 0) out else null
    }

    private val SUBTITLE_EXTS = setOf("vtt", "srt", "ttml", "srv1", "srv2", "srv3", "json3")

    // endregion

    // region playlists

    private val PLAYLIST_KEYS = listOf("id", "title", "extractor_key", "webpage_url", "playlist_count")
    const val PLAYLIST_PAGE = 100

    /**
     * Lists a playlist's entries flat (no format read per video), [PLAYLIST_PAGE] at a time from [start] (1-based).
     * One more entry than a page is asked for, so `truncated` can say whether there are more.
     */
    fun resolvePlaylist(context: Context, url: String, start: Int = 1, holder: String = newHolder()): String {
        val clean = validateFor(holder, url)
        val first = start.coerceAtLeast(1)
        val read = Read(clean, "maglev-read-${readSeq.incrementAndGet()}")
        synchronized(readsLock) {
            claimLocked(holder)
            read.holders += holder
            readsByHolder[holder] = read
        }
        try {
            ensureInit(context)
            val request = YoutubeDLRequest(clean)
            request.addOption("--dump-single-json")
            request.addOption("--flat-playlist")
            request.addOption("--yes-playlist")
            request.addOption("--no-warnings")
            request.addOption("--socket-timeout", 20)
            request.addOption("--playlist-items", "$first-${first + PLAYLIST_PAGE}")
            val raw = executeJson(context, read, request)
            val out = trimPlaylist(raw, first)
            if (first == 1 && out.getJSONArray("entries").length() == 0) {
                throw VideoSitesException(PLAYLIST_EMPTY, "It's empty, or every video in it is private or removed.")
            }
            return out.toString()
        } finally {
            synchronized(readsLock) {
                read.finished = true
                read.holders -= holder
                if (readsByHolder[holder] === read) readsByHolder.remove(holder)
            }
            read.done.countDown()
        }
    }

    /** Entry availabilities that can't be downloaded: shown, never ticked. */
    val UNAVAILABLE_ENTRY = setOf("private", "premium_only", "subscriber_only", "needs_auth", "removed")

    /** Titles yt-dlp gives an entry it can't show when the entry has no availability. */
    private val UNAVAILABLE_TITLES = setOf("[Private video]", "[Deleted video]", "[Unavailable video]")

    /**
     * Keeps playlist metadata and up to [PLAYLIST_PAGE] entries (`id`, `title`, `url`, `duration`, `availability`,
     * `live_status`). Private, removed and other unavailable entries are left out before the page is counted, so a page
     * holds up to 100 videos that can be downloaded. `next` is the 1-based position the next page starts at, and
     * `truncated` says the playlist may go on after it.
     */
    fun trimPlaylist(raw: JSONObject, start: Int = 1): JSONObject {
        val out = JSONObject()
        for (k in PLAYLIST_KEYS) {
            if (raw.has(k) && !raw.isNull(k)) out.put(k, raw.get(k))
        }
        out.put("start", start)
        val list = raw.optJSONArray("entries")
        val kept = JSONArray()
        val total = list?.length() ?: 0
        var used = 0
        while (used < total && kept.length() < PLAYLIST_PAGE) {
            val e = list?.optJSONObject(used)
            used++
            if (e == null) continue
            val id = if (e.isNull("id")) "" else e.optString("id", "").trim()
            val title = if (e.isNull("title")) "" else e.optString("title", "").trim()
            val rawUrl = if (e.isNull("url")) "" else e.optString("url", "").trim()
            val availability = if (e.isNull("availability")) "" else e.optString("availability", "")
            if (availability in UNAVAILABLE_ENTRY || title in UNAVAILABLE_TITLES) continue
            // Playlists are YouTube-only in 1.3, so an entry with only an id gets a YouTube watch link.
            val link = when {
                rawUrl.startsWith("https://", ignoreCase = true) || rawUrl.startsWith("http://", ignoreCase = true) -> rawUrl
                id.matches(Regex("^[A-Za-z0-9_-]{6,32}$")) -> "https://www.youtube.com/watch?v=$id"
                else -> ""
            }
            if (link.isEmpty()) continue
            val row = JSONObject()
            if (id.isNotEmpty()) row.put("id", id)
            if (title.isNotEmpty()) row.put("title", title)
            row.put("url", link)
            if (e.has("duration") && !e.isNull("duration")) row.put("duration", e.get("duration"))
            if (availability.isNotEmpty()) row.put("availability", availability)
            if (e.has("live_status") && !e.isNull("live_status")) row.put("live_status", e.get("live_status"))
            kept.put(row)
        }
        // yt-dlp is asked for one entry more than a page: when it sent that many, the playlist may go on.
        out.put("truncated", used < total || total > PLAYLIST_PAGE)
        out.put("next", start + used)
        out.put("entries", kept)
        return out
    }

    // endregion

    // region subtitles

    /**
     * Saves the site's subtitles for [languages] into [dir] with a short second yt-dlp call (the read's subtitle links
     * expire quickly). Returns the files written; an empty list when the site gave none. Throws [VideoSitesException].
     */
    fun fetchSubtitles(context: Context, url: String, languages: List<String>, dir: java.io.File, holder: String = newHolder()): List<java.io.File> {
        val clean = validateFor(holder, url)
        if (languages.isEmpty()) {
            synchronized(readsLock) { claimLocked(holder) }
            return emptyList()
        }
        dir.mkdirs()
        val read = Read(clean, "maglev-read-${readSeq.incrementAndGet()}")
        synchronized(readsLock) {
            claimLocked(holder)
            read.holders += holder
            readsByHolder[holder] = read
        }
        // A second short call: it never takes more than the read limit, or the staged subtitles end as failed.
        limitRead(holder, null)
        try {
            ensureInit(context)
            val request = YoutubeDLRequest(clean)
            request.addOption("--skip-download")
            request.addOption("--no-playlist")
            request.addOption("--no-warnings")
            request.addOption("--write-subs")
            request.addOption("--write-auto-subs")
            request.addOption("--sub-langs", languages.joinToString(","))
            request.addOption("--sub-format", "vtt/srt/best")
            request.addOption("--socket-timeout", 20)
            request.addOption("-o", java.io.File(dir, "sub.%(ext)s").absolutePath)
            if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
            try {
                YtDlpInstall.reading { YoutubeDL.execute(request, read.processId, null) }
            } catch (e: YoutubeDL.CanceledException) {
                throw VideoSitesException(CANCELLED, "Stopped.")
            } catch (t: Throwable) {
                throw classify(t.message)
            }
            return dir.listFiles()?.filter { it.isFile && (it.name.endsWith(".vtt") || it.name.endsWith(".srt")) } ?: emptyList()
        } finally {
            synchronized(readsLock) {
                read.finished = true
                read.holders -= holder
                if (readsByHolder[holder] === read) readsByHolder.remove(holder)
            }
            read.done.countDown()
        }
    }

    // endregion
}
