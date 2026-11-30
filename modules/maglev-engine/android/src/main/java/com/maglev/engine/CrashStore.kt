package com.maglev.engine

import android.content.Context
import android.os.Build
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Crash records kept on the phone, in `filesDir/crashes`. Nothing here is sent anywhere: the debug log export
 * reads these files back when the user shares a report. Kotlin writes `crash-*` (uncaught exceptions) and
 * `exits-*` (process exit reasons); the Rust core writes `panic-*` into the same folder.
 */
object CrashStore {
    const val DIR = "crashes"
    const val CRASH_PREFIX = "crash-"
    const val EXITS_PREFIX = "exits-"
    private const val PANIC_PREFIX = "panic-"

    /** Newest files kept per kind, so the folder stays small however often the app dies. */
    private const val KEEP_FILES = 10
    private const val MAX_STACK_CHARS = 16 * 1024

    /** What one exported report may take from the store, newest first. */
    private const val REPORT_MAX_CHARS = 48 * 1024

    private val storagePath = Regex("""/(?:storage|sdcard|data/(?:user|data)|mnt/(?:sdcard|media_rw))\b[^\s)'",;]*""")

    fun dir(c: Context): File = File(c.filesDir, DIR)

    /** Time as UTC ISO text. Built per call because SimpleDateFormat is not thread safe. */
    fun isoTime(ms: Long): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))

    /**
     * Pure text of one uncaught-exception record. [stack] is already the full stack trace text; it is redacted
     * and cut here. A redaction failure falls back to the exception class and the frames, which hold no messages.
     */
    fun formatCrash(
        threadName: String, timeMs: Long, versionName: String, versionCode: Long, error: Throwable, stack: String,
    ): String {
        val body = try {
            scrub(stack.take(MAX_STACK_CHARS * 4)).take(MAX_STACK_CHARS)
        } catch (t: Throwable) {
            (error.javaClass.name + "\n" + error.stackTrace.joinToString("\n") { "\tat $it" }).take(MAX_STACK_CHARS)
        }
        return buildString {
            append("Maglev uncaught exception\n")
            append("Time: ").append(isoTime(timeMs)).append('\n')
            append("Thread: ").append(scrub(threadName)).append('\n')
            append("App: ").append(versionName).append(" (").append(versionCode).append(")\n")
            append("Android: ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append(")\n")
            append(body).append('\n')
        }
    }

    /** The debug log redaction plus storage paths, which that redaction leaves alone. */
    fun scrub(text: String): String = storagePath.replace(DebugLogRedactor.redact(text), "<path>")

    /** Writes one record. Names sort by time (fixed-width milliseconds). Never throws. */
    fun write(c: Context, prefix: String, timeMs: Long, text: String) {
        try {
            val d = dir(c)
            if (!d.isDirectory && !d.mkdirs()) return
            File(d, "%s%013d-%d.txt".format(Locale.US, prefix, timeMs, Thread.currentThread().id)).writeText(text, Charsets.UTF_8)
            prune(d, prefix)
        } catch (t: Throwable) {
            // Recording is best effort; it must never get in the way of what called it.
        }
    }

    private fun prune(d: File, prefix: String) {
        val names = d.listFiles()?.filter { it.isFile && it.name.startsWith(prefix) }?.sortedBy { it.name } ?: return
        names.take((names.size - KEEP_FILES).coerceAtLeast(0)).forEach { it.delete() }
    }

    /**
     * The "Crashes and exits" section of the debug log: the stored records, newest first, cut at a budget.
     * The records were redacted when written; the caller redacts the whole text again.
     */
    fun reportSection(c: Context): String {
        val files = try {
            dir(c).listFiles()?.filter {
                it.isFile && (it.name.startsWith(CRASH_PREFIX) || it.name.startsWith(PANIC_PREFIX) || it.name.startsWith(EXITS_PREFIX))
            } ?: emptyList()
        } catch (t: Throwable) {
            emptyList()
        }
        if (files.isEmpty()) return "(none recorded)"
        // Names carry the time after the prefix, so sort on that part.
        val newestFirst = files.sortedByDescending { it.name.substringAfter('-') }
        val out = StringBuilder()
        for (f in newestFirst) {
            val text = try { f.readText(Charsets.UTF_8) } catch (t: Throwable) { continue }
            if (out.length + text.length > REPORT_MAX_CHARS) {
                out.append("(older records left out)")
                break
            }
            out.append(text.trimEnd()).append("\n\n")
        }
        return out.toString().trimEnd()
    }
}
