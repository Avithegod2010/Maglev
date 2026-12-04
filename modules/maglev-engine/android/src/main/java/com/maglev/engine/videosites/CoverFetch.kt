package com.maglev.engine.videosites

import android.content.Context
import android.net.Uri
import com.maglev.engine.browser.LocalHost
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

/**
 * Fetches a video's thumbnail into the app's own cache so an Opus or MP3 download can carry it as its cover. The engine
 * (`EngineHost.addDownload`) copies a cover into a file of the download's own and only reads one inside app storage, so
 * the picture goes to the cache folder, is handed over as `audioCoverPath`, and is deleted again right after the add.
 *
 * Meant for the background threads the Quick card's job and the playlist queue already run on. A missing, unreachable,
 * local or too large picture is just no cover: this never fails a download.
 */
object CoverFetch {
    private const val DIR = "covers-in"
    /** A thumbnail is never this big; anything larger is skipped rather than held. */
    const val MAX_BYTES = 2 * 1024 * 1024
    private const val TIMEOUT_MS = 5000
    /** A picture left behind by Android closing Maglev mid-add is swept after this long. */
    private const val STALE_MS = 60 * 60 * 1000L

    private fun dir(c: Context) = File(c.cacheDir, DIR)

    /** The path of the saved picture, or null when there is none to save. Https only, never a local address. */
    fun fetch(c: Context, link: String?): String? {
        if (link.isNullOrEmpty() || !link.startsWith("https://", ignoreCase = true)) return null
        val host = Uri.parse(link).host ?: return null
        if (LocalHost.isLanHost(host)) return null
        var out: File? = null
        return try {
            val folder = dir(c).also { it.mkdirs() }
            sweep(folder)
            val file = File(folder, UUID.randomUUID().toString() + ".img")
            out = file
            val conn = URL(link).openConnection() as HttpURLConnection
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            // A redirect could lead to a local address, which the host check above never saw.
            conn.instanceFollowRedirects = false
            try {
                if (conn.responseCode != 200 || conn.contentLength > MAX_BYTES) {
                    null
                } else {
                    var total = 0
                    var tooBig = false
                    conn.inputStream.use { s ->
                        file.outputStream().use { o ->
                            val buf = ByteArray(16 * 1024)
                            while (true) {
                                val n = s.read(buf)
                                if (n < 0) break
                                total += n
                                if (total > MAX_BYTES) { tooBig = true; break }
                                o.write(buf, 0, n)
                            }
                        }
                    }
                    if (tooBig || total == 0) null else file.path
                }
            } finally {
                conn.disconnect()
            }
        } catch (t: Throwable) {
            null
        }.also { if (it == null) out?.let { f -> runCatching { f.delete() } } }
    }

    /** Deletes a picture [fetch] made; any other path is left alone. */
    fun delete(c: Context, path: String?) {
        if (path.isNullOrEmpty()) return
        val f = File(path)
        val inside = try { f.canonicalPath.startsWith(dir(c).canonicalPath + File.separator) } catch (_: Throwable) { false }
        if (inside) runCatching { f.delete() }
    }

    private fun sweep(folder: File) {
        val now = System.currentTimeMillis()
        for (f in folder.listFiles().orEmpty()) if (now - f.lastModified() > STALE_MS) runCatching { f.delete() }
    }
}
