package com.maglev.engine.share

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.service.BackgroundStart
import com.maglev.engine.service.MaglevTorrentService
import com.maglev.engine.service.StorageGuard
import com.maglev.engine.storage.Admission
import com.maglev.engine.util.Json
import java.io.File

/**
 * Everything the quick share card asks of the engine. Blocking: call from a
 * worker thread. It reuses the add paths the feed drain uses (`EngineHost.addTorrent`, `EngineHost.addDownload`); nothing
 * here invents a value. An unknown size stays null.
 */
object QuickShareAdd {
    private const val METADATA_MS = 10_000L
    private const val PROBE_MS = 8_000L
    private const val MAX_TORRENT_BYTES = 10 * 1024 * 1024
    private val BUSY_STATUSES = setOf(429, 503)

    data class Info(val name: String?, val sizeBytes: Long?, val fileCount: Int?, val infoHash: String?)
    data class Existing(val percent: Int)
    /** [shortfallBytes]: what the user must free for the share to fit. [othersPending]: unfinished downloads hold part of the space. */
    data class LowSpace(val shortfallBytes: Long, val othersPending: Boolean)
    data class Outcome(val ok: Boolean, val code: String?, val duplicate: Boolean, val serviceBlocked: Boolean)

    /** Starts the engine from Rust's saved config when this process has no engine yet. True when it is running. */
    fun startEngine(c: Context): Boolean {
        EngineHost.attach(c)
        return EngineHost.ensureStarted()["ok"] == true
    }

    /**
     * A `.torrent` the core can read: it only takes absolute paths. A `file://` URI becomes its path; a `content://`
     * URI is copied into the cache while the activity still holds the read grant. Null when it cannot be read.
     */
    fun localize(c: Context, source: String): String? {
        if (source.startsWith("file://", ignoreCase = true)) return Uri.parse(source).path
        if (!source.startsWith("content://", ignoreCase = true)) return null
        return try {
            val dir = File(c.cacheDir, "torrents").also { it.mkdirs() }
            val out = File(dir, "quick-${System.currentTimeMillis()}.torrent")
            c.contentResolver.openInputStream(Uri.parse(source))?.use { input ->
                out.outputStream().use { o ->
                    val buf = ByteArray(16 * 1024)
                    var total = 0
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_TORRENT_BYTES) { out.delete(); return null }
                        o.write(buf, 0, n)
                    }
                }
            } ?: return null
            // A torrent file is a bencoded dictionary: it starts with 'd'.
            if (out.length() == 0L || out.inputStream().use { it.read() } != 'd'.code) { out.delete(); null } else out.absolutePath
        } catch (e: Exception) {
            null
        }
    }

    /** The file name a content URI reports, as it is. Null when it does not say. */
    fun fileName(c: Context, source: String): String? = try {
        c.contentResolver.query(Uri.parse(source), arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    } catch (e: Exception) {
        null
    }

    /** The file name a content URI reports, without `.torrent`. Null when it does not say. */
    fun displayName(c: Context, source: String): String? = try {
        c.contentResolver.query(Uri.parse(source), arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0)?.replace(Regex("\\.torrent$", RegexOption.IGNORE_CASE), "")?.ifEmpty { null } else null
        }
    } catch (e: Exception) {
        null
    }

    /** Name, size and file count from the core. A failure leaves the fields null (shown as unknown). */
    fun inspect(cls: ShareClass, localTorrent: String?): Info = when (cls.kind) {
        ShareKind.MAGNET, ShareKind.TORRENT_FILE -> {
            val src = localTorrent ?: cls.source ?: return Info(null, null, null, null)
            val meta = EngineHost.resolveMetadata(src, METADATA_MS)
            if (meta["ok"] != true) Info(null, null, null, cls.infoHash)
            else Info(
                (meta["name"] as? String)?.ifEmpty { null },
                Json.long(meta["total_bytes"]).takeIf { it > 0 },
                Json.list(meta["files"]).size.takeIf { it > 0 },
                (meta["info_hash"] as? String)?.lowercase() ?: cls.infoHash,
            )
        }
        ShareKind.FILE_LINK -> (askServer(cls.source ?: "", PROBE_MS) as? Answer.File)?.info ?: Info(null, null, null, null)
        else -> Info(null, null, null, null)
    }

    /** What the server said when asked about a link. See [askServer]. */
    sealed class Answer {
        /** A file, with the name and size where the server says them. */
        data class File(val info: Info) : Answer()
        /** The server answered, and called it a web page (HTML). The only answer that earns the page card. */
        object Page : Answer()
        /** HTTP 403 on a link with no file extension: often a page that refuses plain requests. It gets a quiet read. */
        object Forbidden : Answer()
        /** The server is overloaded: HTTP 429 or 503. Asking again in a moment may work. */
        object Busy : Answer()
        /** Any other failure: another HTTP status, no network, a blocked request, or the engine's own timeout. */
        object Failed : Answer()
    }

    /**
     * What the server says a link is, with the request Add a link makes. A file gives its name and size where the
     * server says them. The engine calls an answer a page when its content type is HTML, whatever the
     * Content-Disposition says, and its download refuses the same answers, so the card never offers Download for a
     * link the download would turn down. That HTML answer and a video playlist (IS_STREAM, a bare .m3u8 or .mpd) are
     * [Answer.Page]: both go on to the quiet read for video, which can take a playlist. HTTP 429 and 503 are [Answer.Busy];
     * every other failure is [Answer.Failed], so a card never calls a link a page that the server did not call a page.
     * It never carries the browser's sign-in: the card opens from a share any app can send, and a request with the
     * user's cookies must only follow the user's own tap.
     */
    fun askServer(url: String, timeoutMs: Long): Answer {
        if (url.isEmpty() || timeoutMs <= 0) return Answer.Failed
        return answerOf(EngineHost.probeUrl(url, emptyMap(), timeoutMs))
    }

    /** Download options holding the browser's sign-in for [url], or none. */
    private fun signInOptions(c: Context, url: String): Map<String, Any?> {
        val headers = LinkSignIn.headersFor(c, url)
        return if (headers.isEmpty()) emptyMap() else mapOf("headers" to headers)
    }

    /** Sorts a `probeUrl` result by its `ok`, `code` and `http_status` keys (the failure map is built in error.rs). */
    internal fun answerOf(probe: Map<String, Any?>): Answer {
        if (probe["ok"] == true) {
            return Answer.File(Info((probe["name"] as? String)?.ifEmpty { null }, (probe["size"] as? Number)?.toLong()?.takeIf { it > 0 }, null, null))
        }
        return when (probe["code"] as? String) {
            // A bare playlist is not a file either, and the read for video is what can save it.
            "NOT_A_FILE", "IS_STREAM" -> Answer.Page
            // A 403 with no sign-in details is reported as LINK_REFUSED, never as HTTP_STATUS.
            "LINK_REFUSED" -> Answer.Forbidden
            "HTTP_STATUS" -> when ((probe["http_status"] as? Number)?.toInt() ?: -1) {
                in BUSY_STATUSES -> Answer.Busy
                403 -> Answer.Forbidden
                else -> Answer.Failed
            }
            else -> Answer.Failed
        }
    }

    /** `scheme://host/path`: how the downloads list shows a link (no user, query or fragment). */
    fun displayUrl(url: String): String {
        val m = Regex("^(https?)://([^\\s/?#]+)([^\\s?#]*)", RegexOption.IGNORE_CASE).find(url.trim()) ?: return ""
        val host = m.groupValues[2].substringAfterLast('@')
        return "${m.groupValues[1].lowercase()}://$host${m.groupValues[3].ifEmpty { "/" }}"
    }

    /** The torrent or download already in Maglev for this source, with how far it is. Null when it is new. */
    fun findExisting(cls: ShareClass, info: Info): Existing? {
        val list = EngineHost.call { NativeCore.nativeListTorrents() }
        if (list["ok"] != true) return null
        if (cls.kind == ShareKind.FILE_LINK) {
            val shown = displayUrl(cls.source ?: return null)
            val d = Json.list(list["downloads"]).firstOrNull { (it["url_display"] as? String) == shown } ?: return null
            val size = Json.long(d["size"])
            val pct = if (d["state"] == "finished") 100 else if (size > 0) (Json.long(d["downloaded"]) * 100 / size).toInt() else 0
            return Existing(pct.coerceIn(0, 100))
        }
        val hash = (cls.infoHash ?: info.infoHash) ?: return null
        val t = Json.list(list["torrents"]).firstOrNull { (it["id"] as? String).equals(hash, ignoreCase = true) } ?: return null
        val total = Json.long(t["total_bytes"])
        val pct = if (t["finished"] == true) 100 else if (total > 0) (Json.long(t["progress_bytes"]) * 100 / total).toInt() else 0
        return Existing(pct.coerceIn(0, 100))
    }

    /**
     * "Free up X": the same admission check the feed drain uses (`Admission`). Null when it fits or cannot be judged.
     * X is need minus budget, rounded up to a whole MiB so freeing it is always enough (freeUpLine in
     * utils/admissionCopy.ts uses the same rule). The card shows no "free" figure: part of the phone's free space
     * is kept for the phone, so such a figure would disagree with Android's Settings.
     */
    fun lowSpace(needBytes: Long): LowSpace? {
        val space = EngineHost.freeSpace()
        if (space["ok"] != true) return null
        val staged = space["mode"] == "staging"
        val ownFree = Json.long(space["freeBytes"])
        val free = if (staged) (space["targetFreeBytes"] as? Number)?.toLong()?.coerceAtMost(ownFree) ?: ownFree else ownFree
        val list = EngineHost.call { NativeCore.nativeListTorrents() }
        // Torrents and link downloads both still need space.
        val pending = if (list["ok"] == true) Admission.pendingNeedFromList(list) else 0L
        // Judge against what the storage rule keeps free (StorageGuard), or the card offers Download for a
        // transfer that is paused as Storage full the moment it starts. The text shows the space Maglev can use.
        val usable = StorageGuard.shareCardFree(free, Json.long(space["totalBytes"]))
        val out = Admission.admit(usable, pending, if (staged) 2 else 1, needBytes)
        if (out.result != Admission.Result.DoesntFit) return null
        val mib = 1024L * 1024
        val shortfall = (out.need - out.budget).coerceAtLeast(1L)
        return LowSpace((shortfall + mib - 1) / mib * mib, pending > 0)
    }

    /**
     * Adds the source. Starts the engine and the foreground service first (the card is on screen, so Android allows it).
     * A refused service start is reported, not hidden: the add still happens.
     */
    fun add(c: Context, cls: ShareClass, localTorrent: String?, signedIn: Boolean = false): Outcome {
        if (!startEngine(c)) return Outcome(false, "ENGINE_UNAVAILABLE", false, false)
        val serviceStarted = BackgroundStart.start(c, MaglevTorrentService.ACTION_START)
        val res = if (cls.kind == ShareKind.FILE_LINK) {
            EngineHost.addDownload(cls.source ?: "", (if (signedIn) signInOptions(c, cls.source ?: "") else emptyMap()) + mapOf("stats" to mapOf("via" to "share")))
        } else {
            EngineHost.addTorrent(localTorrent ?: cls.source ?: "", mapOf("stats" to mapOf("via" to "share")))
        }
        val ok = res["ok"] == true
        val code = res["code"] as? String
        return Outcome(ok, code, code == "DUPLICATE", !serviceStarted)
    }
}
