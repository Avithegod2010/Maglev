package com.maglev.engine.share

import android.content.Context
import com.maglev.engine.util.Json
import com.maglev.engine.videosites.VideoWork
import java.io.File
import java.io.InputStream

/**
 * Text shared to Maglev that holds more than one link. The share card runs without JS, so it writes the text to
 * `files/link-share/<id>.txt` and opens the app's review list with the id; the list takes it once ([take]), which deletes
 * the file. A file nobody took is swept after an hour.
 */
object LinkShare {
    private const val DIR = "link-share"

    /** The most text read: a shared .txt of mirrors is a few hundred links, and this keeps a huge stream from being loaded whole. */
    const val MAX_BYTES = 2 * 1024 * 1024
    const val MAX_AGE_MS = 60 * 60 * 1000L

    private fun dir(c: Context) = File(c.filesDir, DIR)

    /** A share with two or more different links goes to the review list; one link keeps the Quick card. */
    fun wantsReview(text: String?): Boolean = LinkFinder.countLinks(text) >= 2

    /**
     * Reads at most [limit] bytes of [input] as text. The cap is applied while reading, so a huge stream is never held whole.
     * A text that was cut stops at its last line break or space, so no link is left half read at the end.
     */
    fun readCapped(input: InputStream, limit: Int = MAX_BYTES): String {
        val buf = ByteArray(limit + 1)
        var n = 0
        while (n < buf.size) {
            val r = input.read(buf, n, buf.size - n)
            if (r < 0) break
            n += r
        }
        return capText(String(buf, 0, minOf(n, limit), Charsets.UTF_8), n > limit)
    }

    /** [text] as it is, or, when [cut], up to its last whitespace (a cut can also end inside a multi-byte character). */
    internal fun capText(text: String, cut: Boolean): String {
        if (!cut) return text
        val last = text.indexOfLast { it.isWhitespace() }
        return if (last >= 0) text.substring(0, last) else ""
    }

    /** Writes [text] under a new safe id and returns the id, or null when it can't be written. */
    fun put(c: Context, text: String): String? = try {
        val id = VideoWork.newId("share")
        val d = dir(c).also { it.mkdirs() }
        val tmp = File(d, "$id.txt.tmp")
        tmp.writeText(text, Charsets.UTF_8)
        if (tmp.renameTo(File(d, "$id.txt"))) id else { tmp.delete(); null }
    } catch (t: Throwable) {
        null
    }

    /** `linkShareTake`: the text, once. The file is deleted when read. NOT_FOUND for an id that isn't ours or is gone. */
    fun take(c: Context, id: String): Map<String, Any?> {
        if (!VideoWork.safeId(id)) return Json.failure("NOT_FOUND", "That list of links is gone.")
        val f = File(dir(c), "$id.txt")
        if (!f.isFile) return Json.failure("NOT_FOUND", "That list of links is gone.")
        return try {
            val text = f.readText(Charsets.UTF_8)
            mapOf("ok" to true, "text" to text)
        } catch (t: Throwable) {
            Json.failure("NOT_FOUND", "That list of links is gone.")
        } finally {
            f.delete()
        }
    }

    /** Engine start: texts nobody opened for an hour go. */
    fun sweep(c: Context) {
        try {
            val cutoff = System.currentTimeMillis() - MAX_AGE_MS
            dir(c).listFiles()?.forEach { if (it.lastModified() < cutoff) it.delete() }
        } catch (t: Throwable) {
            // The next start tries again.
        }
    }
}
