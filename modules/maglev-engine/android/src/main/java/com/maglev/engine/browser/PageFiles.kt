package com.maglev.engine.browser

import java.io.ByteArrayOutputStream
import java.io.OutputStream

/**
 * Streaming base64 decoder. Whitespace is skipped, "=" ends the data, padding is optional. Output goes through a small
 * buffer: call [finish] when the text ends. Written for files of hundreds of MB, so nothing is held whole.
 */
class B64Decoder(private val out: OutputStream) {
    private var acc = 0
    private var n = 0
    private var ended = false
    private val buf = ByteArray(8192)
    private var len = 0

    /** Bytes produced so far (all of them after [finish]). */
    var count = 0L
        private set

    fun feed(s: CharSequence) {
        for (i in 0 until s.length) feed(s[i])
    }

    fun feed(c: Char) {
        if (ended) return
        if (c == '=') { ended = true; return }
        if (c == ' ' || c == '\n' || c == '\r' || c == '\t') return
        val v = if (c.code < 128) TABLE[c.code] else -1
        if (v < 0) throw IllegalArgumentException("not base64")
        acc = (acc shl 6) or v
        if (++n == 4) {
            put(acc shr 16); put(acc shr 8); put(acc)
            acc = 0; n = 0
        }
    }

    fun finish() {
        when (n) {
            0 -> {}
            1 -> throw IllegalArgumentException("cut-off base64")
            2 -> put(acc shr 4)
            3 -> { put(acc shr 10); put(acc shr 2) }
        }
        acc = 0; n = 0
        flush()
    }

    private fun put(b: Int) {
        if (len == buf.size) flush()
        buf[len++] = b.toByte()
        count++
    }

    private fun flush() {
        if (len > 0) { out.write(buf, 0, len); len = 0 }
    }

    private companion object {
        val TABLE = IntArray(128) { -1 }.also { t ->
            val a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
            for (i in a.indices) t[a[i].code] = i
            t['-'.code] = 62
            t['_'.code] = 63
        }
    }
}

/** A data: address a page offered as a download: the type it says, and the decoded bytes. */
object DataUrl {
    /** The longest address taken, in characters. A page can build one of any size; this keeps the work bounded. */
    const val MAX_CHARS = 48 * 1024 * 1024

    class Parsed(val mime: String, val base64: Boolean, val start: Int)

    fun parse(url: String): Parsed? {
        if (!url.startsWith("data:", ignoreCase = true)) return null
        // The type and flags are short; a comma further in than this is not a data address worth reading.
        val comma = url.indexOf(',', 0).takeIf { it in 0..4096 } ?: return null
        val parts = url.substring(5, comma).split(';').map { it.trim() }
        val first = parts.firstOrNull().orEmpty()
        val base64 = parts.any { it.equals("base64", ignoreCase = true) }
        // No type and base64 data is binary as far as a name goes; a plain text address is text.
        val mime = if (first.contains('/')) first.lowercase() else if (base64) "application/octet-stream" else "text/plain"
        return Parsed(mime, base64, comma + 1)
    }

    /** Decodes the payload into [out] and returns the byte count. Throws [IllegalArgumentException] on bad data. */
    fun writeTo(url: String, p: Parsed, out: OutputStream): Long {
        if (p.base64) {
            val d = B64Decoder(out)
            var i = p.start
            while (i < url.length) {
                val c = url[i]
                if (c == '%') {
                    val h = hex(url, i + 1)
                    if (h < 0) throw IllegalArgumentException("bad escape")
                    d.feed(h.toChar())
                    i += 3
                } else {
                    d.feed(c)
                    i++
                }
            }
            d.finish()
            return d.count
        }
        val buf = ByteArray(8192)
        var len = 0
        var total = 0L
        fun put(b: Int) {
            if (len == buf.size) { out.write(buf, 0, len); len = 0 }
            buf[len++] = b.toByte()
            total++
        }
        var i = p.start
        while (i < url.length) {
            val c = url[i]
            when {
                c == '%' -> {
                    val h = hex(url, i + 1)
                    if (h < 0) { put('%'.code); i++ } else { put(h); i += 3 }
                }
                c.code < 0x80 -> { put(c.code); i++ }
                else -> {
                    // Text that is not escaped is UTF-8 on the wire.
                    var cp = c.code
                    if (Character.isHighSurrogate(c) && i + 1 < url.length && Character.isLowSurrogate(url[i + 1])) {
                        cp = Character.toCodePoint(c, url[i + 1])
                        i++
                    }
                    i++
                    when {
                        cp < 0x800 -> { put(0xC0 or (cp shr 6)); put(0x80 or (cp and 0x3F)) }
                        cp < 0x10000 -> { put(0xE0 or (cp shr 12)); put(0x80 or ((cp shr 6) and 0x3F)); put(0x80 or (cp and 0x3F)) }
                        else -> {
                            put(0xF0 or (cp shr 18)); put(0x80 or ((cp shr 12) and 0x3F))
                            put(0x80 or ((cp shr 6) and 0x3F)); put(0x80 or (cp and 0x3F))
                        }
                    }
                }
            }
        }
        if (len > 0) out.write(buf, 0, len)
        return total
    }

    private fun hex(s: String, at: Int): Int {
        if (at + 1 >= s.length) return -1
        val a = Character.digit(s[at], 16)
        val b = Character.digit(s[at + 1], 16)
        return if (a < 0 || b < 0) -1 else a * 16 + b
    }
}

/** The name of a file a page built itself (a blob: or data: download). */
object PageFileName {
    private val byMime = mapOf(
        "text/plain" to "txt", "text/csv" to "csv", "text/html" to "html", "text/markdown" to "md",
        "text/calendar" to "ics", "text/vcard" to "vcf", "text/xml" to "xml", "application/xml" to "xml",
        "application/json" to "json", "application/pdf" to "pdf", "application/zip" to "zip",
        "application/x-zip-compressed" to "zip", "application/gzip" to "gz", "application/x-tar" to "tar",
        "application/vnd.ms-excel" to "xls", "application/msword" to "doc",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" to "xlsx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" to "docx",
        "application/vnd.android.package-archive" to "apk",
        "image/png" to "png", "image/jpeg" to "jpg", "image/gif" to "gif", "image/webp" to "webp",
        "image/svg+xml" to "svg", "audio/mpeg" to "mp3", "audio/mp4" to "m4a", "audio/ogg" to "ogg", "audio/wav" to "wav",
        "video/mp4" to "mp4", "video/webm" to "webm",
    )

    /** A safe file name: no folders, no control characters, at most 120 characters. Blank when nothing is left. */
    fun clean(raw: String?): String {
        if (raw == null) return ""
        val base = raw.substringAfterLast('/').substringAfterLast('\\')
        val kept = base.filter { it.code >= 32 && it.code != 127 && it !in "<>:\"|?*" }.trim().trim('.')
        return if (kept.length > 120) kept.take(120).trim() else kept
    }

    /** The name in a Content-Disposition header, or null. The filename* form wins over plain filename. */
    fun fromDisposition(d: String?): String? {
        if (d.isNullOrBlank()) return null
        Regex("filename\\*\\s*=\\s*[^']*'[^']*'([^;]+)", RegexOption.IGNORE_CASE).find(d)?.let {
            val v = clean(pctDecode(it.groupValues[1].trim().trim('"')))
            if (v.isNotEmpty()) return v
        }
        Regex("filename\\s*=\\s*(\"([^\"]*)\"|[^;]+)", RegexOption.IGNORE_CASE).find(d)?.let {
            val v = clean((it.groups[2]?.value ?: it.groupValues[1]).trim())
            if (v.isNotEmpty()) return v
        }
        return null
    }

    fun extOf(name: String): String? {
        val dot = name.lastIndexOf('.')
        if (dot <= 0 || dot == name.length - 1) return null
        val e = name.substring(dot + 1).lowercase()
        return if (e.length in 1..7 && e.all { it.isLetterOrDigit() }) e else null
    }

    fun extForMime(mime: String?): String? = byMime[mime?.substringBefore(';')?.trim()?.lowercase()]

    /** The page's own name (the link's download attribute) first, then Content-Disposition, then "download" with the type's extension. */
    fun pick(attr: String?, disposition: String?, mime: String?): String {
        val name = clean(attr).ifEmpty { fromDisposition(disposition).orEmpty() }
        val ext = extForMime(mime)
        if (name.isNotEmpty()) return if (extOf(name) == null && ext != null) "$name.$ext" else name
        return if (ext != null) "download.$ext" else "download"
    }

    private fun pctDecode(s: String): String {
        val out = ByteArrayOutputStream()
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c == '%' && i + 2 < s.length && Character.digit(s[i + 1], 16) >= 0 && Character.digit(s[i + 2], 16) >= 0) {
                out.write(Character.digit(s[i + 1], 16) * 16 + Character.digit(s[i + 2], 16))
                i += 3
            } else {
                out.write(c.toString().toByteArray(Charsets.UTF_8))
                i++
            }
        }
        return String(out.toByteArray(), Charsets.UTF_8)
    }
}
