package com.maglev.engine.videosites

import android.content.Context
import android.util.Log
import com.maglev.engine.videosites.signin.Cookie
import com.maglev.engine.videosites.signin.Need
import com.maglev.engine.videosites.signin.PrivateMarker
import com.maglev.engine.videosites.signin.SignInCodes
import com.maglev.engine.videosites.signin.SignInCookies
import com.maglev.engine.videosites.signin.SignInException
import com.maglev.engine.videosites.signin.SignInFiles
import com.maglev.engine.videosites.signin.SignInGrants
import com.maglev.engine.videosites.signin.SignInRedact
import com.maglev.engine.videosites.signin.SignInSites
import com.maglev.engine.videosites.signin.SignInSource
import com.maglev.engine.videosites.signin.SignInSources
import com.maglev.engine.videosites.signin.SignInStore
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import com.yausername.youtubedl_android.YoutubeDLResponse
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
    /**
     * A read that ended on [code]. [site] and [source] become `details.site` and `details.source` (the site of the extractor
     * that asked for an account, and where the account would have come from). [stale] is YouTube's rotated-cookies warning,
     * seen on a read that used your account. The message is English for the log only; screens show copy keyed by [code].
     */
    class VideoSitesException(
        val code: String,
        message: String,
        val site: String? = null,
        val source: String? = null,
        val stale: Boolean = false,
    ) : Exception(message) {
        /** `details` for the bridge's failure envelope; empty when there is nothing to say. */
        fun details(): Map<String, Any?> {
            val d = linkedMapOf<String, Any?>()
            if (site != null) d["site"] = site
            if (source != null) d["source"] = source
            return d
        }
    }

    /** What `signIn` says about an answer: whether it came from a read with your account, for which site and from where. */
    data class SignInUse(val used: Boolean, val site: String, val source: String?, val stale: Boolean) {
        fun toMap(): Map<String, Any?> = linkedMapOf("used" to used, "site" to site, "source" to source, "stale" to stale)
    }

    /** A read's answer: the trimmed JSON text and how your account was used for it. */
    class Answer(val json: String, val signIn: SignInUse)

    /** What a read with your account sent. [cookies] are what [classify] scrubs out of yt-dlp's text. */
    class AccountUse(val site: String, val source: SignInSource, val cookies: List<Cookie>)

    const val NOT_SUPPORTED = "SITE_NOT_SUPPORTED"
    const val NEEDS_LOGIN = "SITE_NEEDS_LOGIN"
    const val SIGN_IN_REFUSED = "SITE_SIGN_IN_REFUSED"
    const val BLOCKED_WITH_SIGN_IN = "SITE_BLOCKED_WITH_SIGN_IN"
    const val RATE_LIMITED = "SITE_RATE_LIMITED"
    const val SIGN_IN_AUTO = "auto"
    const val SIGN_IN_ON = "on"
    const val SIGN_IN_OFF = "off"

    /** `signIn` from the bridge: `on`, `off`, and `auto` for anything else (the default). */
    fun modeOf(signIn: String?): String = when (signIn) {
        SIGN_IN_ON -> SIGN_IN_ON
        SIGN_IN_OFF -> SIGN_IN_OFF
        else -> SIGN_IN_AUTO
    }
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
            Log.w(TAG, "yt-dlp check failed: ${e.code}")
            note(context, RESULT_FAILED, e.message, checked = false)
            UpdateResult(UPDATE_FAILED, versionLabel(context))
        } catch (t: Throwable) {
            Log.w(TAG, "yt-dlp update failed: ${t.javaClass.simpleName}")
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
    private class Read(
        val url: String,
        val processId: String,
        /** The join key (see [joinKey]); empty for a read that is never joined. */
        val key: String = "",
        val mode: String = SIGN_IN_OFF,
        /** The queue whose grant an entry's read may use, or null. */
        val queueId: String? = null,
        val fresh: Boolean = false,
    ) {
        val holders = HashSet<String>()
        val done = java.util.concurrent.CountDownLatch(1)
        @Volatile var answer: Answer? = null
        @Volatile var error: VideoSitesException? = null
        @Volatile var finished = false
        @Volatile var killing = false
        /** Breaks the photo lookup of this read (a Stop must not wait for it). */
        val photoStop = PhotoReader.Stop()
        /** The page yt-dlp is given when it isn't [url]: where a Snapchat short link leads. Null reads [url]. */
        @Volatile var target: String? = null
    }

    private val readSeq = java.util.concurrent.atomic.AtomicLong()
    private val readsLock = Any()
    /** Live reads by join key. Guarded by [readsLock]. */
    private val readsByKey = HashMap<String, Read>()
    /** Live reads by holder id. Guarded by [readsLock]. */
    private val readsByHolder = HashMap<String, Read>()
    /**
     * Holders [reserve]d by a bridge call whose read hasn't started yet (it starts on another thread). Guarded by
     * [readsLock]. A [cancel] that arrives in that gap moves the holder to [cancelledEarly], and the read refuses to start.
     */
    private val reserved = HashSet<String>()
    private val cancelledEarly = HashSet<String>()

    /**
     * The join key of a read: `url`, the mode and the source decided at start, so a read that is still running is joined
     * only by a caller that would have read the same way. `startSource` is `-` for `off` and `auto` (an `auto` read always
     * starts without your account) and the picked source for `on`. A queue entry's `auto` read is told apart by its queue,
     * so it never joins a read whose account step another caller's grant allowed.
     */
    private fun joinKey(url: String, mode: String, queueId: String?, startSource: String): String =
        url + "\u0000" + (if (mode == SIGN_IN_AUTO && queueId != null) "auto+$queueId" else mode) + "\u0000" + startSource

    /**
     * The site the last read of [url] that needed an account named (the extractor's, which can differ from the link's),
     * so Try again with my account asks for the right site. In memory, small, and only a hint: without it the link's site is used.
     */
    private val askedSites = object : LinkedHashMap<String, String>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?): Boolean = size > 64
    }

    private fun asked(url: String): String? = synchronized(askedSites) { askedSites[url] }
    private fun remember(url: String, site: String) { synchronized(askedSites) { askedSites[url] = site } }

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
    /** Snapchat's reader failed: Snapchat changes its pages often and the reader catches up on its own. */
    const val SNAPCHAT_DOWN = "SITE_SNAPCHAT_DOWN"
    /** A Snapchat story, profile or Discover page: no reader saves these. */
    const val SNAPCHAT_STORY = "SITE_SNAPCHAT_STORY"
    private const val SNAPCHAT_DOWN_MESSAGE = "Snapchat isn't working right now. Maglev updates its video reader on its own, so try again later."
    private const val SNAPCHAT_STORY_MESSAGE = "Snapchat stories and profiles can't be saved."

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

    /** [resolve]'s answer as the JSON text only, for callers that don't report how your account was used. */
    fun resolve(
        context: Context, url: String, holder: String = newHolder(), fresh: Boolean = false, takeOver: String? = null,
        signIn: String? = null, queueId: String? = null,
    ): String = read(context, url, holder, fresh, takeOver, signIn, queueId).json

    /**
     * Runs yt-dlp for [url] and returns the trimmed JSON text (see [trim]) with how your account was used. Throws
     * [VideoSitesException]; a read killed by [cancel] throws [CANCELLED]. [holder] names this caller's hold on the read,
     * for [cancel] and [handOver]. An answer read less than [FRESH_MS] ago is returned from the cache, and a read of the
     * same link that is still running is joined, so the card, its background job and Download options never read one link
     * twice. [fresh] skips the cache (a refresh of expired links, or Try again): a running read is still joined, since it
     * is fresh.
     *
     * [signIn] is `auto` (the default: the read starts without your account and uses it only when the site asks, and
     * only when the site is listed, or [queueId]'s queue has a grant), `on` (you tapped Try again with my account) or
     * `off`. Whether the account may be used is decided again under the lock where its cookies file is written.
     */
    fun read(
        context: Context, url: String, holder: String = newHolder(), fresh: Boolean = false, takeOver: String? = null,
        signIn: String? = null, queueId: String? = null,
    ): Answer {
        val clean = validateFor(holder, url)
        val mode = modeOf(signIn)
        // The source `on` would read from, for the join key only. A failure here is the read's own to report.
        val startSource = if (mode == SIGN_IN_ON) {
            val site = asked(clean) ?: SignInSites.siteOf(clean)
            try { if (site == null) "?" else SignInSources.pick(context, site).wire } catch (t: Throwable) { "?" }
        } else {
            "-"
        }
        val key = joinKey(clean, mode, queueId, startSource)
        val read: Read
        val starts: Boolean
        val hit: Answer?
        // One lock for the whole take-over (`YouTapMoreOptions`): claim the reservation, move [takeOver]'s hold here, read
        // the cache and join or start a read. A cancel can only land before this block (the read then refuses to start) or
        // after it (the holder then owns a live read), never in between.
        try {
            synchronized(readsLock) {
                claimLocked(holder)
                // A hold already on a live read (the card's read handed to a job before the job began) is that read's: a
                // second read would overwrite the holder's entry and leave the first one nobody can cancel.
                val handed = (takeOver != null && handOverLocked(takeOver, holder)) ||
                    readsByHolder[holder]?.let { !it.finished && !it.killing } == true
                // A read taken over is joined as it is; otherwise a fresh cache entry answers before any running read.
                // A read with your account has its own cache (`signin/reads/`), looked in where its source is known.
                hit = if (!handed && !fresh && mode != SIGN_IN_ON) cachedAnswer(context, clean) else null
                val running = if (handed) readsByHolder[holder] else readsByKey[key]?.takeIf { !it.killing && !it.finished }
                if (hit != null) {
                    read = Read(clean, "maglev-read-cache")
                    starts = false
                } else if (running != null) {
                    read = running
                    starts = false
                } else {
                    read = Read(clean, "maglev-read-${readSeq.incrementAndGet()}", key, mode, queueId, fresh)
                    readsByKey[key] = read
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
            return read.answer ?: throw VideoSitesException(FAILED, "Couldn't read this video. Try again.")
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
            if (VideoHosts.isSnapchat(read.url)) read.target = snapchatTarget(read)
            read.answer = withPolicy(
                context, read,
                plain = { photosOr(context, read) { videoOnce(context, read, null) } },
                account = { site, need -> viaAccount(context, read, site, need) { acct -> photosOr(context, read) { videoOnce(context, read, acct) } } },
            )
        } catch (e: VideoSitesException) {
            read.error = if (VideoHosts.isSnapchat(read.url)) snapchatError(e) else e
        } catch (t: Throwable) {
            read.error = VideoSitesException(FAILED, "Couldn't read this video. Try again.")
        } finally {
            synchronized(readsLock) {
                read.finished = true
                if (readsByKey[read.key] === read) readsByKey.remove(read.key)
            }
            read.done.countDown()
        }
    }

    /**
     * The page yt-dlp reads for a Snapchat link: a short link (`/t/…`) is followed to where it leads first, and a
     * Spotlight page in the `/@user/spotlight/<id>` form becomes the `/spotlight/<id>` form yt-dlp's reader knows. A
     * story, a profile or anything else Snapchat ends on [SNAPCHAT_STORY] at once, without a read that can only fail.
     */
    private fun snapchatTarget(read: Read): String {
        val landed = if (VideoHosts.isSnapchatShort(read.url)) followRedirects(read.url) ?: return read.url else read.url
        if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
        VideoHosts.snapchatSpotlight(landed)?.let { return it }
        // A short link that led off Snapchat, or nowhere Maglev could follow: yt-dlp follows it itself.
        if (!VideoHosts.isSnapchat(landed) || VideoHosts.isSnapchatShort(landed)) return landed
        throw VideoSitesException(SNAPCHAT_STORY, SNAPCHAT_STORY_MESSAGE)
    }

    /**
     * A failed Snapchat read in plain words. yt-dlp's Snapchat reader breaks each time Snapchat changes its pages, which
     * shows as a failed read, an unknown page or no video. Saying "try again" or "open the browser" would send people
     * round in circles, so those say Snapchat isn't working and that a fixed reader arrives by itself. Every other code keeps
     * its own meaning (removed, offline, timed out, stopped).
     */
    internal fun snapchatError(e: VideoSitesException): VideoSitesException = when (e.code) {
        FAILED, NOT_SUPPORTED, NO_VIDEO, OUTDATED -> VideoSitesException(SNAPCHAT_DOWN, SNAPCHAT_DOWN_MESSAGE)
        else -> e
    }

    private const val REDIRECT_HOPS = 5
    private const val REDIRECT_TIMEOUT_MS = 8000

    /**
     * Where [url] leads after its redirects, at most [REDIRECT_HOPS] of them, https only and never to an address on the
     * phone's own network (each hop is checked before it is opened). Null when it can't be followed; the caller then
     * hands the original link to yt-dlp, which follows redirects itself.
     */
    private fun followRedirects(url: String): String? {
        var at = url
        repeat(REDIRECT_HOPS) {
            val host = android.net.Uri.parse(at).host ?: return null
            if (!at.startsWith("https://", ignoreCase = true) || com.maglev.engine.browser.LocalHost.isLanHost(host)) return null
            val conn = try { java.net.URL(at).openConnection() as java.net.HttpURLConnection } catch (t: Throwable) { return null }
            try {
                conn.instanceFollowRedirects = false
                conn.connectTimeout = REDIRECT_TIMEOUT_MS
                conn.readTimeout = REDIRECT_TIMEOUT_MS
                val code = conn.responseCode
                if (code !in 300..399) return at
                val next = conn.getHeaderField("Location")?.trim()?.ifEmpty { null } ?: return at
                at = java.net.URL(java.net.URL(at), next).toString()
            } catch (t: Throwable) {
                return null
            } finally {
                conn.disconnect()
            }
        }
        return at
    }

    /**
     * What a read does about your account, in one place for a video, a playlist page and a subtitles fetch.
     * `on`: straight to your account, for the site the last read named (else the link's). `off`: never. `auto`: [plain]
     * first; only when it ends on [NEEDS_LOGIN] and the site is listed (or the queue has a grant) does [account] run, and
     * [account]'s file write checks that again. A site that isn't allowed leaves the first error as it was.
     */
    private fun <T> withPolicy(context: Context, read: Read, plain: () -> T, account: (String, Need) -> T): T {
        val linkSite = SignInSites.siteOf(read.url)
        if (read.mode == SIGN_IN_ON) {
            val site = asked(read.url) ?: linkSite ?: throw VideoSitesException(SignInCodes.BAD_SITE, SignInCodes.BAD_SITE)
            return account(site, Need.Explicit)
        }
        try {
            return plain()
        } catch (e: VideoSitesException) {
            if (e.code != NEEDS_LOGIN) throw e
            val site = e.site ?: linkSite ?: throw e
            // Whatever the mode, Try again with my account then asks for the site this error named.
            remember(read.url, site)
            if (read.mode != SIGN_IN_AUTO) throw e
            val need: Need = if (read.queueId != null) Need.Grant(read.queueId) else Need.Listed
            if (!SignInGrants.allows(context, site, need)) throw e
            return account(site, need)
        }
    }

    /** A cookies file for one read: where it is, and what was put in it. */
    private class Account(val use: AccountUse, val path: String)

    private fun fromSignIn(e: SignInException) = VideoSitesException(e.code, e.code, e.site, e.source?.wire)

    private fun unavailable(site: String) = VideoSitesException(SignInCodes.UNAVAILABLE, SignInCodes.UNAVAILABLE, site)

    /** Runs [block] and turns what the sign-in package throws into a [VideoSitesException] that holds only a code. */
    private fun <T> coded(site: String, block: () -> T): T = try {
        block()
    } catch (e: VideoSitesException) {
        throw e
    } catch (e: SignInException) {
        throw fromSignIn(e)
    } catch (t: Throwable) {
        throw unavailable(site)
    }

    /**
     * The read sequence with your account (spec: How a read uses your account), after the policy allowed it: pick the
     * source (no lock), check the private marker (browser), collect the site's cookies (no lock, no `CookieManager` call
     * under `SignInFiles.lock`), reserve, write the file (the lock; it checks the marker's epoch and the need again),
     * [body], and release in `finally`. A cached answer for the picked source comes first, unless the read is fresh.
     * What the read says afterwards (a refusal, YouTube's rotation warning) is recorded before the answer leaves.
     */
    private fun viaAccount(context: Context, read: Read, site: String, need: Need, body: (Account) -> Answer): Answer {
        val source = pickSource(context, site)
        if (!read.fresh) cachedAccount(context, read.url, source, site)?.let { return it }
        val answer = withAccountFile(context, read, site, need, source, body)
        storeAccount(context, read.url, source, site, answer.json)
        return answer
    }

    /** [viaAccount] for a playlist page or a subtitles call: no cache of its own. */
    private fun <T> viaAccountUncached(context: Context, read: Read, site: String, need: Need, body: (Account) -> T): T =
        withAccountFile(context, read, site, need, pickSource(context, site), body)

    /** `SignInSources.pick`, with a browser source that has nothing dropping the site's "signed in here" record. */
    private fun pickSource(context: Context, site: String): SignInSource = coded(site) {
        try {
            SignInSources.pick(context, site)
        } catch (e: SignInException) {
            dropHereWhenMissing(context, site, e)
            throw e
        }
    }

    /** From the private-marker check to the file's release, for an already picked [source]. */
    private fun <T> withAccountFile(context: Context, read: Read, site: String, need: Need, source: SignInSource, body: (Account) -> T): T {
        val epoch = coded(site) {
            if (source == SignInSource.BROWSER) {
                val st = PrivateMarker.forRead(context)
                if (st.dirty) throw SignInException(SignInCodes.PRIVATE, site, source)
                st.epoch
            } else {
                0L
            }
        }
        val cookies = coded(site) {
            try {
                SignInCookies.collect(context, site, source, read.url)
            } catch (e: SignInException) {
                dropHereWhenMissing(context, site, e)
                throw e
            }
        }
        val name = coded(site) { SignInFiles.reserve(context) }
        try {
            val path = coded(site) {
                SignInFiles.write(context, name, site, cookies.map { SignInCookies.toNetscapeLine(it) }, source, epoch, need)
            }
            return try {
                body(Account(AccountUse(site, source, cookies), path))
            } catch (e: VideoSitesException) {
                afterRefusal(context, site, source, e)
                throw e
            }
        } finally {
            SignInFiles.release(context, name)
        }
    }

    /** A browser read that found nothing for the site: its "signed in here" record is no longer true. */
    private fun dropHereWhenMissing(context: Context, site: String, e: SignInException) {
        if (e.code == SignInCodes.MISSING && e.source == SignInSource.BROWSER) SignInStore.dropHere(context, listOf(site))
    }

    /**
     * A read with your account ended on an error: YouTube's rotation warning sets the stale flag; a refusal sets it for
     * YouTube, and for the browser source drops the site's "signed in here" record, so the next block offers Sign in first.
     */
    private fun afterRefusal(context: Context, site: String, source: SignInSource, e: VideoSitesException) {
        try {
            val refused = e.code == SIGN_IN_REFUSED
            if (site == SignInSites.YOUTUBE && (e.stale || refused)) noteStale(context, true)
            if (refused && source == SignInSource.BROWSER) SignInStore.dropHere(context, listOf(site))
        } catch (_: Throwable) {
            // The flag is a hint for the next block; the read's own error is what matters.
        }
    }

    private fun noteStale(context: Context, stale: Boolean) {
        if (SignInStore.ytStale(context) != stale) SignInStore.setYtStale(context, stale)
    }

    /** True when [err] (yt-dlp's scrubbed stderr) has yt-dlp's `WARNING:` that the account cookies were rotated. */
    internal fun rotated(err: String?): Boolean = linesOf(err, "WARNING:").any { it.lowercase().contains(ROTATED_HINT) }

    private const val ROTATED_HINT = "account cookies are no longer valid"

    /**
     * One yt-dlp run of one request for [read], with [acct]'s cookies file when it is not null. A read without your account
     * keeps `--no-warnings`; one with it leaves it out so the rotation warning reaches stderr. Maps a kill to [CANCELLED]
     * and every failure to a code ([classify] scrubs yt-dlp's text first). [build] adds the request's own options.
     */
    private fun <T> runRequest(
        context: Context, read: Read, acct: Account?, build: (YoutubeDLRequest) -> Unit, finish: (YoutubeDLResponse, Account?) -> T,
    ): T {
        // A kill that landed before the process started: don't start it. The kill loop covers the gap after this check.
        if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
        val request = YoutubeDLRequest(read.target ?: read.url)
        build(request)
        if (acct == null) request.addOption("--no-warnings") else request.addOption("--cookies", acct.path)
        request.addOption("--socket-timeout", 20)
        val resp = try {
            // The read lock keeps a swap of the yt-dlp file away while this runs.
            YtDlpInstall.reading { YoutubeDL.execute(request, read.processId, null) }
        } catch (e: YoutubeDL.CanceledException) {
            throw VideoSitesException(CANCELLED, "Stopped.")
        } catch (t: Throwable) {
            if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
            val e = classify(t.message, acct?.use, SignInSites.siteOf(read.url))
            // A plain failure on the built-in copy is almost always that copy's age, so say so instead of "Try again".
            if (e.code == FAILED && !YtDlpInstall.runsCheckedDownload(context)) throw VideoSitesException(OUTDATED, OUTDATED_MESSAGE)
            throw e
        }
        if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
        return finish(resp, acct)
    }

    /** Sites whose yt-dlp read gives a photo post's own sizes (Instagram, Pinterest): read with no video allowed. */
    private fun keepsPhotos(url: String): Boolean = VideoHosts.isInstagram(url) || VideoHosts.isPinterest(url)

    /** The read's errors that can mean "a post of photos" on a site [PhotoReader] reads. */
    private val PHOTO_FALLBACK = setOf(NO_VIDEO, NOT_SUPPORTED, FAILED, OUTDATED, "SITE_NO_FORMAT")

    /**
     * The read on a site with photo posts: yt-dlp first (it reads the videos); when it finds no video, the site's own
     * photo reader. Only then, so a video's cover is never a photo. A tweet with photos and videos gets its photos added
     * to the video read, so All is offered. The photo answer is cached like any read.
     */
    private fun photosOr(context: Context, read: Read, ytdlp: () -> Answer): Answer {
        if (PhotoReader.siteOf(read.url) == null) return ytdlp()
        val answer = try {
            ytdlp()
        } catch (e: VideoSitesException) {
            if (e.code !in PHOTO_FALLBACK || read.killing) throw e
            val photos = PhotoReader.read(VideoHosts.postLink(read.url), read.photoStop)
            // The lookup is its own request, which a Stop or the time limit can't break: check after it, even when it found nothing.
            if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
            if (photos == null) throw e
            val text = photos.toString()
            store(context, read.url, text)
            return Answer(text, SignInUse(false, SignInSites.siteOf(read.url) ?: "", null, false))
        }
        // A video picked by its place is that video alone.
        if (!PhotoReader.mixes(read.url) || VideoHosts.photoPosition(read.url) != null) return answer
        val photos = PhotoReader.read(VideoHosts.postLink(read.url), read.photoStop)
        if (read.killing) throw VideoSitesException(CANCELLED, "Stopped.")
        if (photos == null) {
            // The video-only answer was held back from the cache until the photos were looked for.
            if (!answer.signIn.used) store(context, read.url, answer.json)
            return answer
        }
        val text = PhotoReader.mixInto(JSONObject(answer.json), photos).toString()
        if (!answer.signIn.used) store(context, read.url, text)
        return Answer(text, answer.signIn)
    }

    /** True when [photosOr] adds photos to this link's video read, so it caches the answer itself. */
    private fun holdsForPhotos(url: String): Boolean =
        PhotoReader.mixes(url) && VideoHosts.photoPosition(url) == null

    /** One video read, without your account ([acct] null) or with it. */
    private fun videoOnce(context: Context, read: Read, acct: Account?): Answer = runRequest(
        context, read, acct,
        build = {
            it.addOption("--dump-single-json")
            it.addOption("--no-playlist")
            // A photo post has no video: without this yt-dlp stops on "There is no video in this post" and its photos are lost.
            if (keepsPhotos(read.url)) it.addOption("--ignore-no-formats-error")
        },
        finish = { resp, a -> finishVideo(context, read, resp, a) },
    )

    private fun finishVideo(context: Context, read: Read, resp: YoutubeDLResponse, acct: Account?): Answer {
        val raw = try {
            JSONObject(resp.out.trim())
        } catch (e: Exception) {
            throw VideoSitesException(FAILED, "Couldn't read this video. Try again.")
        }
        val use = useOf(context, read.url, acct, resp)
        // An Instagram link with `img_index` (a carousel item Maglev saved by its place) reads the video at that place.
        val position = if (VideoHosts.isInstagram(read.url)) VideoHosts.photoPosition(read.url) else null
        // A queue entry asked for one video; if that one is gone on this read, saving the first video under its name is wrong.
        // Only a queue read is that strict: a link someone pasted with a place that holds a photo still opens the post's choices.
        if (read.queueId != null && requestedVideoMissing(raw, position)) throw VideoSitesException(FAILED, "Couldn't read this video. Try again.")
        val trimmed = trim(raw, position)
        // A post with neither a video nor a photo: what yt-dlp would have said without --ignore-no-formats-error.
        if ((trimmed.optJSONArray("formats")?.length() ?: 0) == 0 && !trimmed.has("images") && keepsPhotos(read.url)) {
            throw VideoSitesException(NO_VIDEO, "There's no video in this post. Open it in Maglev's browser to see it.")
        }
        checkReadable(trimmed)?.let { throw it }
        val text = trimmed.toString()
        // A tweet's answer is cached by photosOr once its photos are looked for: caching it now would hand a video-only answer to a second reader meanwhile.
        if (acct == null && !holdsForPhotos(read.url)) store(context, read.url, text)
        return Answer(text, use)
    }

    /** `signIn` for an answer: unused, or used with the source and YouTube's stale flag (recorded here too). */
    private fun useOf(context: Context, url: String, acct: Account?, resp: YoutubeDLResponse): SignInUse {
        if (acct == null) return SignInUse(false, SignInSites.siteOf(url) ?: "", null, false)
        val site = acct.use.site
        val stale = site == SignInSites.YOUTUBE && rotated(SignInRedact.scrub(resp.err, acct.use.cookies))
        if (site == SignInSites.YOUTUBE) {
            try { noteStale(context, stale) } catch (_: Throwable) { }
        }
        return SignInUse(true, site, acct.use.source.wire, stale)
    }

    /** The answer from a fresh cache entry: read without your account, so it says so. */
    private fun cachedAnswer(context: Context, url: String): Answer? =
        cached(context, url)?.let { Answer(it, SignInUse(false, SignInSites.siteOf(url) ?: "", null, false)) }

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
            read.photoStop.stop()
            if (readsByKey[read.key] === read) readsByKey.remove(read.key)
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
    fun isReading(url: String): Boolean = synchronized(readsLock) {
        val u = url.trim()
        readsByKey.values.any { it.url == u && !it.finished && !it.killing }
    }

    // endregion

    // region read cache

    private fun cacheDir(context: Context) = java.io.File(context.filesDir, "video-reads").also { it.mkdirs() }

    private fun digest(key: String): String {
        val d = java.security.MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
        return d.joinToString("") { "%02x".format(it) }.take(32) + ".json"
    }

    private fun cacheFile(context: Context, url: String): java.io.File = java.io.File(cacheDir(context), digest(url))

    /**
     * A read with your account is cached apart, in `signin/reads/`, keyed on what was actually used (`url`, the source):
     * `files/video-reads/` holds only reads without it, and never what an account's page showed.
     */
    private fun accountCacheFile(context: Context, url: String, source: SignInSource): java.io.File =
        java.io.File(SignInFiles.readsDir(context), digest(url + "\u0000" + source.wire))

    private fun sweepOld(dir: java.io.File?, now: Long) {
        dir?.listFiles()?.forEach { if (now - it.lastModified() > CACHE_KEEP_MS) it.delete() }
    }

    /** The cached read of [url] when it is less than [FRESH_MS] old, else null. Also sweeps entries over 30 minutes old. */
    fun cached(context: Context, url: String): String? = try {
        val now = System.currentTimeMillis()
        sweepOld(cacheDir(context), now)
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

    /** The cached read of [url] made with your account from [source], when it is less than [FRESH_MS] old. */
    private fun cachedAccount(context: Context, url: String, source: SignInSource, site: String): Answer? = try {
        val now = System.currentTimeMillis()
        sweepOld(SignInFiles.readsDir(context), now)
        val f = accountCacheFile(context, url, source)
        if (!f.isFile) {
            null
        } else {
            val o = JSONObject(f.readText())
            val json = o.optString("json")
            if (o.optString("url") == url && json.isNotEmpty() && now - o.optLong("readAt") in 0 until FRESH_MS) {
                Answer(json, SignInUse(true, o.optString("site").ifEmpty { site }, source.wire, false))
            } else {
                null
            }
        }
    } catch (t: Throwable) {
        null
    }

    /** When the cached read of [url] was made (epoch ms), however old, or null when there is none. Download options shows the age it checks. */
    fun readAt(context: Context, url: String): Long? {
        fun at(f: java.io.File): Long? = try {
            if (!f.isFile) null else JSONObject(f.readText()).takeIf { it.optString("url") == url }?.optLong("readAt")?.takeIf { it > 0L }
        } catch (t: Throwable) {
            null
        }
        val files = try {
            listOf(cacheFile(context, url)) + SignInSource.values().map { accountCacheFile(context, url, it) }
        } catch (t: Throwable) {
            emptyList()
        }
        return files.mapNotNull { at(it) }.maxOrNull()
    }

    /**
     * Forgets every cached read, with your account or without. Called after a new yt-dlp is installed: answers from the old
     * one may hold links it read wrongly, and the new one should get its chance.
     */
    fun clearReadCache(context: Context) {
        try {
            cacheDir(context).listFiles()?.forEach { it.delete() }
        } catch (t: Throwable) {
            // A stale entry only lives 10 minutes anyway.
        }
        SignInFiles.clearReadCache(context)
    }

    private fun writeCache(f: java.io.File, body: JSONObject) {
        try {
            val tmp = java.io.File(f.path + ".tmp")
            tmp.writeText(body.toString())
            if (!tmp.renameTo(f)) tmp.delete()
        } catch (t: Throwable) {
            // A cache miss only costs a second read.
        }
    }

    private fun store(context: Context, url: String, json: String) {
        try {
            writeCache(cacheFile(context, url), JSONObject().put("url", url).put("readAt", System.currentTimeMillis()).put("json", json))
        } catch (t: Throwable) {
            // A cache miss only costs a second read.
        }
    }

    private fun storeAccount(context: Context, url: String, source: SignInSource, site: String, json: String) {
        try {
            writeCache(
                accountCacheFile(context, url, source),
                JSONObject().put("url", url).put("readAt", System.currentTimeMillis()).put("site", site).put("json", json),
            )
        } catch (t: Throwable) {
            // A cache miss only costs a second read.
        }
    }

    // endregion

    // region errors

    private val EXTRACTOR_TAG = Regex("""\[([A-Za-z0-9:_-]+)]""")

    /** The lines of [text] that start with [prefix] (yt-dlp's `ERROR:` and `WARNING:` lines), trimmed at the start. */
    private fun linesOf(text: String?, prefix: String): List<String> =
        (text ?: "").lines().map { it.trimStart() }.filter { it.startsWith(prefix) }

    /** The site of the extractor named in the first of [lines] that has a known one, else null (the link decides). */
    private fun extractorSite(lines: List<String>): String? {
        for (line in lines) {
            val tag = EXTRACTOR_TAG.find(line.removePrefix("ERROR:"))?.groupValues?.get(1)
            SignInSites.siteForExtractor(tag)?.let { return it }
        }
        return null
    }

    /**
     * Maps yt-dlp's error text to an app error code (spec: How Kotlin tells them apart). The text is scrubbed of the
     * cookies [use] sent first, then only its `ERROR:` lines are read (the whole text when it has none, a crash with no
     * yt-dlp line); its `WARNING:` lines only say whether YouTube rotated the account cookies. [use] is null for a read
     * without your account; [linkSite] is the link's site, the answer for a sign-in error whose extractor isn't known.
     *
     * Unavailable is checked before the bare login words ("private video" is not a sign-in), but after yt-dlp's own
     * `--cookies` hint, so a private video offers your sign-in.
     */
    fun classify(message: String?, use: AccountUse? = null, linkSite: String? = null): VideoSitesException {
        val text = if (use != null) SignInRedact.scrub(message, use.cookies) else (message ?: "")
        val errorLines = linesOf(text, "ERROR:")
        val errors = if (errorLines.isEmpty()) listOf(text) else errorLines
        val m = errors.joinToString("\n").lowercase()
        val stale = use != null && use.site == SignInSites.YOUTUBE && rotated(text)
        fun failed(code: String, msg: String) = VideoSitesException(code, msg, use?.site, null, stale)
        fun signIn(hint: (String) -> Boolean): VideoSitesException {
            val asking = errors.firstOrNull { hint(it.lowercase()) } ?: errors.first()
            val site = extractorSite(listOf(asking)) ?: extractorSite(errors) ?: linkSite
            if (use == null) {
                return VideoSitesException(
                    NEEDS_LOGIN, "This site only shows the video to signed-in people. Open it in Maglev's browser, sign in and play it.",
                    site,
                )
            }
            val aboutAccount = ACCOUNT_HINTS.any { m.contains(it) }
            val blocked = site == SignInSites.YOUTUBE && SignInCookies.hasYoutubeAuth(use.cookies) && !stale && !aboutAccount
            return if (blocked) {
                VideoSitesException(BLOCKED_WITH_SIGN_IN, "YouTube blocked this video even with your account.", site, null, stale)
            } else {
                VideoSitesException(SIGN_IN_REFUSED, "The site didn't accept your account for this video.", site, null, stale)
            }
        }
        return when {
            m.contains("unsupported url") ->
                failed(NOT_SUPPORTED, "No video Maglev can read here. Open it in Maglev's browser to find the video.")
            NO_VIDEO_HINTS.any { m.contains(it) } -> failed(NO_VIDEO, "There's no video in this post. Open it in Maglev's browser to see it.")
            DRM_HINTS.any { m.contains(it) } -> failed(PROTECTED, "The site locks this video, so Maglev can't save it.")
            m.contains("rate-limited by youtube") -> failed(RATE_LIMITED, "YouTube is limiting this connection or account for up to an hour.")
            m.contains("--cookies") -> signIn { it.contains("--cookies") }
            UNAVAILABLE_HINTS.any { m.contains(it) } -> failed(VIDEO_UNAVAILABLE, "It may be private, removed or blocked where you are.")
            UPCOMING_HINTS.any { m.contains(it) } -> failed(UPCOMING, "Try again once it's out.")
            LOGIN_HINTS.any { m.contains(it) } -> signIn { line -> LOGIN_HINTS.any { line.contains(it) } }
            else -> failed(FAILED, "Couldn't read this video. Try again.")
        }
    }

    /** Words that say the account itself can't watch this video (a members-only or private one), not that YouTube blocked it. */
    private val ACCOUNT_HINTS = listOf("members-only", "join this channel", "private video", "granted access")

    /**
     * What yt-dlp says when the page is real but holds no video, for example a text or picture post on X
     * ("No video could be found in this tweet", "There's no video in this tweet") or "No video formats found".
     */
    private val NO_VIDEO_HINTS = listOf(
        "no video could be found", "no video in this", "no video formats found", "no media found", "there is no video",
        // X on a photo picked by its place ("Media #1 is not a video"), Imgur and Flickr on a photo.
        "is not a video",
    )

    private val DRM_HINTS = listOf("drm protected", "widevine", "is drm", "drm-protected")

    private val UNAVAILABLE_HINTS = listOf(
        "video unavailable", "has been removed", "private video", "not available in your country", "video is private",
        "this video is unavailable", "no longer available", "been terminated", "geo restrict",
        // Not the bare "is not available": yt-dlp also says "Requested format is not available", which isn't this.
        "video is not available", "is not available in your", "this video is not available",
    )

    private val UPCOMING_HINTS = listOf("premieres in", "this live event will begin", "is upcoming")

    /** The bare word "cookies" is not here: a `WARNING:` that mentions them says nothing about this read's error. */
    private val LOGIN_HINTS = listOf(
        "login", "log in", "sign in", "members-only", "join this channel", "confirm your age", "age-restricted",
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

    /** True when [position] names an entry without formats while the post has other videos, so [trim] would fall back to another one. */
    fun requestedVideoMissing(raw: JSONObject, position: Int?): Boolean {
        if (position == null || raw.has("formats")) return false
        val entries = raw.optJSONArray("entries") ?: return false
        fun hasVideo(i: Int) = (entries.optJSONObject(i)?.optJSONArray("formats")?.length() ?: 0) > 0
        if (position < 1 || position > entries.length() || hasVideo(position - 1)) return false
        return (0 until entries.length()).any { hasVideo(it) }
    }

    /**
     * Keeps only what the app needs: title, thumbnail, duration, site, live state, the formats' addresses, codecs,
     * sizes and headers, and the subtitle languages (`{language: [ext]}`, no links: they expire, so subtitles are
     * fetched again at add time). A page with several videos gives its first one and says how many in `playlist_count`;
     * with [position] (1-based) it gives the video at that place when there is one there.
     */
    fun trim(raw: JSONObject, position: Int? = null): JSONObject {
        val entries = raw.optJSONArray("entries")
        val picked = if (!raw.has("formats") && entries != null) {
            var found: JSONObject? = position?.let { entries.optJSONObject(it - 1) }
                ?.takeIf { (it.optJSONArray("formats")?.length() ?: 0) > 0 }
            for (i in 0 until entries.length()) {
                if (found != null) break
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
        val images = imagesOf(raw, if (picked != null) entries else null)
        if (picked != null && entries != null) {
            // With photos in the post, the count is of its videos: the photos are their own choice, not "the first".
            var videos = 0
            for (i in 0 until entries.length()) if ((entries.optJSONObject(i)?.optJSONArray("formats")?.length() ?: 0) > 0) videos++
            out.put("playlist_count", if (images != null) videos else entries.length())
        }
        if (images != null) {
            out.put("images", images)
            // A post of photos and videos: where each video is, so "All" can save every item in its place.
            if (picked != null && entries != null) {
                val videos = JSONArray()
                for (i in 0 until entries.length()) {
                    val entry = entries.optJSONObject(i) ?: continue
                    if ((entry.optJSONArray("formats")?.length() ?: 0) == 0) continue
                    val v = JSONObject().put("position", i + 1)
                    val thumb = if (entry.isNull("thumbnail")) "" else entry.optString("thumbnail", "")
                    if (thumb.startsWith("https://", ignoreCase = true)) v.put("thumbnail", thumb)
                    val d = entry.optDouble("duration", 0.0)
                    if (d > 0) v.put("duration", d)
                    videos.put(v)
                }
                if (videos.length() > 0) out.put("video_items", videos)
            }
            // A post of photos only: the post is the title, and it is one page, not a playlist to pick from.
            if ((src.optJSONArray("formats")?.length() ?: 0) == 0) {
                if (raw.has("title") && !raw.isNull("title")) out.put("title", raw.get("title"))
                if (out.optString("_type") == "playlist") out.remove("_type")
            }
        }
        val formats = JSONArray()
        val list = src.optJSONArray("formats")
        if (list != null) {
            for (i in 0 until list.length()) {
                val f = list.optJSONObject(i) ?: continue
                val keep = JSONObject()
                for (k in FORMAT_KEYS) {
                    if (f.has(k) && !f.isNull(k)) keep.put(k, f.get(k))
                }
                dropSecretHeaders(keep.optJSONObject("http_headers"))
                formats.put(keep)
            }
        }
        out.put("formats", formats)
        trimSubtitles(src.optJSONObject("subtitles"))?.let { out.put("subtitles", it) }
        trimSubtitles(src.optJSONObject("automatic_captions"))?.let { out.put("automatic_captions", it) }
        return out
    }

    private const val MAX_IMAGES = 20
    private const val MAX_IMAGE_SIZES = 12

    /**
     * The photos of an Instagram post, each with its place in the post (1-based) and its picture links with their
     * sizes (`{position, candidates: [{url, width, height}]}`); the info builders pick the largest. A photo is an item
     * with no formats and some pictures: the single post itself, or each such item of a carousel ([entries]). Only
     * https links are kept. Null when there are none, and for every other site (a video there with no formats is not
     * a photo of its own thumbnail).
     */
    internal fun imagesOf(raw: JSONObject, entries: JSONArray?): JSONArray? {
        val key = raw.optString("extractor_key", "")
        if (!key.startsWith("Instagram", ignoreCase = true) && !key.startsWith("Pinterest", ignoreCase = true)) return null
        val out = JSONArray()
        fun add(item: JSONObject, position: Int) {
            if (out.length() >= MAX_IMAGES) return
            if ((item.optJSONArray("formats")?.length() ?: 0) > 0) return
            // A video whose formats didn't come (a refused or partial read) still has a length: its cover is not a photo.
            if (item.optDouble("duration", 0.0) > 0) return
            val list = item.optJSONArray("thumbnails") ?: return
            val sizes = ArrayList<JSONObject>()
            for (i in 0 until list.length()) {
                val t = list.optJSONObject(i) ?: continue
                val u = if (t.isNull("url")) "" else t.optString("url", "").trim()
                if (!u.startsWith("https://", ignoreCase = true)) continue
                val c = JSONObject().put("url", u)
                val w = t.optInt("width", 0)
                val h = t.optInt("height", 0)
                if (w > 0) c.put("width", w)
                if (h > 0) c.put("height", h)
                sizes += c
            }
            if (sizes.isEmpty()) return
            // yt-dlp lists the best last: keep the end of a long list.
            out.put(JSONObject().put("position", position).put("candidates", JSONArray(sizes.takeLast(MAX_IMAGE_SIZES))))
        }
        if (entries != null) {
            for (i in 0 until entries.length()) entries.optJSONObject(i)?.let { add(it, i + 1) }
        } else {
            add(raw, 1)
        }
        return if (out.length() > 0) out else null
    }

    /**
     * An older yt-dlp puts the account's `Cookie` (and sometimes `Authorization`) in each format's `http_headers`. Those
     * would travel to the screen and into a saved add, so they are removed here, case-insensitively; the download adds the
     * account's cookies itself.
     */
    private fun dropSecretHeaders(headers: JSONObject?) {
        if (headers == null) return
        for (k in headers.keys().asSequence().toList()) {
            if (k.equals("Cookie", ignoreCase = true) || k.equals("Authorization", ignoreCase = true)) headers.remove(k)
        }
    }

    private val SUBTITLE_LANG = Regex("[A-Za-z0-9_-]{1,20}")

    /** `{language: [{ext, url, …}]}` → `{language: [ext]}`; live chat and other non-text tracks are left out. */
    private fun trimSubtitles(subs: JSONObject?): JSONObject? {
        if (subs == null) return null
        val out = JSONObject()
        val keys = subs.keys()
        while (keys.hasNext()) {
            val lang = keys.next()
            // A language becomes part of the saved file's name, so only plain code characters pass (never `/` or `..`).
            if (lang == "live_chat" || !SUBTITLE_LANG.matches(lang)) continue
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

    /** [readPlaylist]'s answer as the JSON text only. */
    fun resolvePlaylist(
        context: Context, url: String, start: Int = 1, holder: String = newHolder(), signIn: String? = null, queueId: String? = null,
    ): String = readPlaylist(context, url, start, holder, signIn, queueId).json

    /**
     * Lists a playlist's entries flat (no format read per video), [PLAYLIST_PAGE] at a time from [start] (1-based).
     * One more entry than a page is asked for, so `truncated` can say whether there are more. [signIn] works as for [read]:
     * a private playlist asks for your account (`on`, or `auto` for a listed site).
     */
    fun readPlaylist(
        context: Context, url: String, start: Int = 1, holder: String = newHolder(), signIn: String? = null, queueId: String? = null,
    ): Answer {
        val clean = validateFor(holder, url)
        val first = start.coerceAtLeast(1)
        val read = Read(clean, "maglev-read-${readSeq.incrementAndGet()}", "", modeOf(signIn), queueId, fresh = true)
        synchronized(readsLock) {
            claimLocked(holder)
            read.holders += holder
            readsByHolder[holder] = read
        }
        try {
            ensureInit(context)
            val once = { acct: Account? ->
                runRequest(
                    context, read, acct,
                    build = {
                        it.addOption("--dump-single-json")
                        it.addOption("--flat-playlist")
                        it.addOption("--yes-playlist")
                        it.addOption("--playlist-items", "$first-${first + PLAYLIST_PAGE}")
                    },
                    finish = { resp, a ->
                        val raw = try {
                            JSONObject(resp.out.trim())
                        } catch (e: Exception) {
                            throw VideoSitesException(FAILED, "Couldn't read this video. Try again.")
                        }
                        val use = useOf(context, clean, a, resp)
                        val out = trimPlaylist(raw, first)
                        if (first == 1 && out.getJSONArray("entries").length() == 0) {
                            throw VideoSitesException(PLAYLIST_EMPTY, "It's empty, or every video in it is private or removed.")
                        }
                        Answer(out.toString(), use)
                    },
                )
            }
            return withPolicy(
                context, read,
                plain = { once(null) },
                account = { site, need -> viaAccountUncached(context, read, site, need) { acct -> once(acct) } },
            )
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
     * One https picture link for a playlist row, or null. Flat reads give either a `thumbnail` or a `thumbnails` list;
     * from a list, the smallest one at least 288 px wide fits the small row best. Only https is
     * kept because the app shows no plain http pictures. A YouTube video with none gets its standard small picture.
     */
    private fun entryThumbnail(e: JSONObject, id: String): String? {
        fun https(u: String?): String? = u?.trim()?.takeIf { it.startsWith("https://", ignoreCase = true) }
        https(if (e.isNull("thumbnail")) null else e.optString("thumbnail", ""))?.let { return it }
        val list = e.optJSONArray("thumbnails")
        if (list != null) {
            // The smallest picture at least 288 px wide fits the row and decodes cheaply; else the largest below that.
            // A list with no widths falls back to its last link.
            var enough: String? = null
            var enoughW = Int.MAX_VALUE
            var under: String? = null
            var underW = 0
            var last: String? = null
            for (i in 0 until list.length()) {
                val t = list.optJSONObject(i) ?: continue
                val u = https(if (t.isNull("url")) null else t.optString("url", "")) ?: continue
                last = u
                val w = t.optInt("width", 0)
                if (w >= 288 && w < enoughW) { enough = u; enoughW = w }
                else if (w in 1..287 && w > underW) { under = u; underW = w }
            }
            (enough ?: under ?: last)?.let { return it }
        }
        val extractor = if (e.isNull("ie_key")) "" else e.optString("ie_key", "")
        val link = if (e.isNull("url")) "" else e.optString("url", "")
        val ytId = VideoHosts.youTubeId(link)
            ?: id.takeIf {
                if (extractor.equals("Youtube", ignoreCase = true)) it.matches(Regex("^[A-Za-z0-9_-]{6,32}$"))
                else link.isEmpty() && it.matches(Regex("^[A-Za-z0-9_-]{11}$"))
            }
        return ytId?.let { "https://i.ytimg.com/vi/$it/mqdefault.jpg" }
    }

    /**
     * An entry link without the data yt-dlp tucks into its fragment for itself (`#__youtubedl_smuggle=…`, which JioSaavn's
     * lists add). The song page reads the same without it, and the link is shown, saved as the page and read again later.
     */
    internal fun plainEntryUrl(url: String): String {
        val at = url.indexOf("#__youtubedl_smuggle=")
        return if (at >= 0) url.substring(0, at) else url
    }

    /**
     * Keeps playlist metadata and up to [PLAYLIST_PAGE] entries (`id`, `title`, `url`, `duration`, `availability`,
     * `thumbnail`, `live_status`). Private, removed and other unavailable entries are left out before the page is counted, so a page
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
            // A YouTube flat list can give an entry only its id, so an id alone gets a YouTube watch link.
            val link = when {
                rawUrl.startsWith("https://", ignoreCase = true) || rawUrl.startsWith("http://", ignoreCase = true) -> plainEntryUrl(rawUrl)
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
            entryThumbnail(e, id)?.let { row.put("thumbnail", it) }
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
     * [signIn] is `auto` or `off`: like a read, the call starts without your account and uses it only when the site asks
     * and is listed.
     */
    fun fetchSubtitles(
        context: Context, url: String, languages: List<String>, dir: java.io.File, holder: String = newHolder(), signIn: String? = null,
    ): List<java.io.File> {
        val clean = validateFor(holder, url)
        if (languages.isEmpty()) {
            synchronized(readsLock) { claimLocked(holder) }
            return emptyList()
        }
        dir.mkdirs()
        val mode = if (modeOf(signIn) == SIGN_IN_ON) SIGN_IN_AUTO else modeOf(signIn)
        val read = Read(clean, "maglev-read-${readSeq.incrementAndGet()}", "", mode, null, fresh = true)
        synchronized(readsLock) {
            claimLocked(holder)
            read.holders += holder
            readsByHolder[holder] = read
        }
        // A second short call: it never takes more than the read limit, or the staged subtitles end as failed.
        limitRead(holder, null)
        try {
            ensureInit(context)
            val once = { acct: Account? ->
                runRequest(
                    context, read, acct,
                    build = {
                        it.addOption("--skip-download")
                        it.addOption("--no-playlist")
                        it.addOption("--write-subs")
                        it.addOption("--write-auto-subs")
                        it.addOption("--sub-langs", languages.filter { l -> SUBTITLE_LANG.matches(l) }.joinToString(","))
                        it.addOption("--sub-format", "vtt/srt/best")
                        it.addOption("-o", java.io.File(dir, "sub.%(ext)s").absolutePath)
                    },
                    finish = { _, _ -> dir.listFiles()?.filter { it.isFile && (it.name.endsWith(".vtt") || it.name.endsWith(".srt")) } ?: emptyList() },
                )
            }
            return withPolicy(
                context, read,
                plain = { once(null) },
                account = { site, need -> viaAccountUncached(context, read, site, need) { acct -> once(acct) } },
            )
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
