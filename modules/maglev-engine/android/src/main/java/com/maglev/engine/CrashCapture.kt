package com.maglev.engine

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.util.Log
import java.io.File

/**
 * Starts crash capture as early as the app process allows. A ContentProvider is created before
 * `Application.onCreate`, in every process start (activity, boot receiver, foreground service), and it needs no
 * edit to the generated app project: the library manifest merges in.
 */
class CrashInitProvider : ContentProvider() {
    override fun onCreate(): Boolean {
        val c = context ?: return false
        try {
            CrashCapture.install(c.applicationContext ?: c)
        } catch (t: Throwable) {
            Log.w("MaglevCrash", "crash capture not installed", t)
        }
        return true
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}

/** Uncaught-exception records and process exit reasons. All of it stays in the app's private storage. */
object CrashCapture {
    private const val TAG = "MaglevCrash"
    private const val PREFS = "maglev_crash"
    private const val KEY_EXIT_SEEN = "exit_seen_at"
    private const val MAX_EXITS = 16
    private const val TRACE_DIR = "traces"
    private const val MAX_TRACE_BYTES = 256 * 1024
    private const val KEEP_TRACES = 3

    @Volatile private var installed = false

    fun install(app: Context) {
        if (installed) return
        installed = true
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                record(app, thread, error)
            } catch (t: Throwable) {
                // Nothing may stop the previous handler from running.
            }
            previous?.uncaughtException(thread, error)
        }
        // The one read of the exit history per process start, off the main thread.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Thread({ recordExitReasons(app) }, "maglev-exit-reasons").apply { isDaemon = true }.start()
        }
    }

    private fun record(app: Context, thread: Thread, error: Throwable) {
        var name = "unknown"
        var code = 0L
        try {
            val info = app.packageManager.getPackageInfo(app.packageName, 0)
            name = info.versionName ?: name
            @Suppress("DEPRECATION")
            code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        } catch (t: Throwable) {
            // The version stays "unknown"; the stack is what matters.
        }
        val now = System.currentTimeMillis()
        val text = CrashStore.formatCrash(thread.name, now, name, code, error, Log.getStackTraceString(error))
        CrashStore.write(app, CrashStore.CRASH_PREFIX, now, text)
    }

    /** Adds one line per process exit newer than the last one seen. Runs once per process start. */
    private fun recordExitReasons(app: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        try {
            val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val seen = prefs.getLong(KEY_EXIT_SEEN, 0L)
            val am = app.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val fresh = am.getHistoricalProcessExitReasons(app.packageName, 0, MAX_EXITS)
                .filter { it.timestamp > seen }
                .sortedBy { it.timestamp }
            if (fresh.isEmpty()) return
            val lines = StringBuilder("Maglev process exits\n")
            for (info in fresh) lines.append(exitLine(app, info)).append('\n')
            val now = System.currentTimeMillis()
            CrashStore.write(app, CrashStore.EXITS_PREFIX, now, CrashStore.scrub(lines.toString()))
            prefs.edit().putLong(KEY_EXIT_SEEN, fresh.last().timestamp).apply()
        } catch (t: Throwable) {
            Log.w(TAG, "exit reasons unavailable", t)
        }
    }

    private fun exitLine(app: Context, info: ApplicationExitInfo): String {
        val traceNote = saveTraceIfWanted(app, info)
        return buildString {
            append(CrashStore.isoTime(info.timestamp)).append("  ")
            append("reason=").append(reasonName(info.reason))
            append(" status=").append(info.status)
            append(" importance=").append(importanceName(info.importance))
            append(" pss=").append(info.pss).append("KB rss=").append(info.rss).append("KB")
            append(" process=").append(info.processName)
            info.description?.takeIf { it.isNotBlank() }?.let { append(" description=").append(it) }
            if (traceNote != null) append(" trace=").append(traceNote)
        }
    }

    /**
     * ANR traces (API 30+) and native crash tombstones (API 31+) are copied, capped, into `crashes/traces`. They hold
     * thread stacks and, for a tombstone, a binary dump, so they are not put into the shared text report.
     */
    private fun saveTraceIfWanted(app: Context, info: ApplicationExitInfo): String? {
        val wanted = info.reason == ApplicationExitInfo.REASON_ANR ||
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && info.reason == ApplicationExitInfo.REASON_CRASH_NATIVE)
        if (!wanted) return null
        return try {
            val stream = info.traceInputStream ?: return "none"
            val dir = File(CrashStore.dir(app), TRACE_DIR)
            if (!dir.isDirectory && !dir.mkdirs()) return "not saved"
            val out = File(dir, "%013d-%s.trace".format(java.util.Locale.US, info.timestamp, reasonName(info.reason)))
            var total = 0
            stream.use { input ->
                out.outputStream().use { sink ->
                    val buf = ByteArray(8192)
                    while (total < MAX_TRACE_BYTES) {
                        val n = input.read(buf, 0, minOf(buf.size, MAX_TRACE_BYTES - total))
                        if (n < 0) break
                        sink.write(buf, 0, n)
                        total += n
                    }
                }
            }
            val files = dir.listFiles()?.sortedBy { it.name } ?: emptyList()
            files.take((files.size - KEEP_TRACES).coerceAtLeast(0)).forEach { it.delete() }
            "saved $total bytes on the phone"
        } catch (t: Throwable) {
            "not saved"
        }
    }

    internal fun reasonName(reason: Int): String = when (reason) {
        ApplicationExitInfo.REASON_ANR -> "ANR"
        ApplicationExitInfo.REASON_CRASH -> "CRASH"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "CRASH_NATIVE"
        ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "DEPENDENCY_DIED"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE_USAGE"
        ApplicationExitInfo.REASON_EXIT_SELF -> "EXIT_SELF"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INITIALIZATION_FAILURE"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY"
        ApplicationExitInfo.REASON_OTHER -> "OTHER"
        ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "PERMISSION_CHANGE"
        ApplicationExitInfo.REASON_SIGNALED -> "SIGNALED"
        ApplicationExitInfo.REASON_USER_REQUESTED -> "USER_REQUESTED"
        // Added after API 30; the literals avoid a dependency on a newer compile SDK for the names.
        11 -> "USER_STOPPED"
        14 -> "FREEZER"
        15 -> "PACKAGE_STATE_CHANGE"
        16 -> "PACKAGE_UPDATED"
        else -> "UNKNOWN($reason)"
    }

    private fun importanceName(importance: Int): String = when (importance) {
        ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND -> "FOREGROUND"
        ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE -> "FOREGROUND_SERVICE"
        ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE -> "VISIBLE"
        ActivityManager.RunningAppProcessInfo.IMPORTANCE_PERCEPTIBLE -> "PERCEPTIBLE"
        ActivityManager.RunningAppProcessInfo.IMPORTANCE_SERVICE -> "SERVICE"
        ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED -> "CACHED"
        else -> importance.toString()
    }
}
