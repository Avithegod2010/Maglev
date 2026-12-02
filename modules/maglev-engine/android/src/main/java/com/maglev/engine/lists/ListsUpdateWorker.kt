package com.maglev.engine.lists

import android.app.ActivityManager
import android.content.Context
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.maglev.engine.browser.filters.FilterStore
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Keeps the browser's filter lists current with Maglev closed: once a day, on an unmetered network (the same rule as
 * the app's own daily check, which never spends mobile data on the lists). It exists only while "Update lists
 * automatically" is on. Which lists are on is read from [FilterStore], which JS keeps in step, so the job needs nothing
 * from the JavaScript side.
 *
 * The update is [FilterStore.update]: conditional requests, the checks, one compile and the canaries, and a swap only
 * when everything passed. Wi-Fi only and VPN only are checked there too.
 *
 * A compile can take the process down on a phone short of memory. After two daily runs in a row that never came back,
 * the job stops until Maglev is updated or Update now is tapped, so it can't keep killing the app in the background.
 * On a low-RAM phone it also waits until the process has been up a couple of minutes, so it doesn't start in a process
 * the low-memory killer is about to take.
 *
 * WorkManager: https://developer.android.com/reference/androidx/work/PeriodicWorkRequest.Builder,
 * https://developer.android.com/reference/androidx/work/NetworkType#UNMETERED,
 * https://developer.android.com/reference/androidx/work/ExistingPeriodicWorkPolicy#KEEP
 */
object ListsUpdater {
    const val UNIQUE = "maglev-lists-update"
    private const val PREFS = "maglev_lists_work"
    private const val AUTO = "auto"
    private const val KILLS = "killedRuns"
    private const val KILLS_STAMP = "killedRunsInstall"
    private const val MAX_KILLED = 2
    private const val LOW_RAM_UPTIME_MS = 2 * 60 * 1000L

    /** Schedules the daily job, or cancels it. Safe to call often. Never throws. */
    fun apply(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(AUTO, enabled).apply()
        try {
            val wm = WorkManager.getInstance(context)
            if (!enabled) {
                wm.cancelUniqueWork(UNIQUE)
                return
            }
            val req = PeriodicWorkRequest.Builder(ListsUpdateWorker::class.java, 1, TimeUnit.DAYS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build())
                .build()
            // KEEP leaves the running schedule alone.
            wm.enqueueUniquePeriodicWork(UNIQUE, ExistingPeriodicWorkPolicy.KEEP, req)
        } catch (t: Throwable) {
            Log.w("MaglevLists", "could not schedule the list update: ${t.message}")
        }
    }

    /** "Update lists automatically": on until JS says otherwise. Lists that arrive without a tap follow it too. */
    fun autoOn(context: Context): Boolean = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(AUTO, true)

    /** Update now was tapped: the daily job may run again. */
    fun clearKilled(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt(KILLS, 0).apply()
    }

    /** When this copy of Maglev was installed or updated: an app update clears the count of killed runs. */
    private fun installStamp(context: Context): Long = try {
        context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime
    } catch (_: Exception) {
        0L
    }

    /** Null when the daily run may go ahead, else why it waits. */
    internal fun holdReason(context: Context): String? {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val stamp = installStamp(context)
        if (p.getLong(KILLS_STAMP, -1L) != stamp) p.edit().putLong(KILLS_STAMP, stamp).putInt(KILLS, 0).apply()
        if (p.getInt(KILLS, 0) >= MAX_KILLED) return "two runs in a row never finished"
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val uptime = SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()
        if (am?.isLowRamDevice == true && uptime < LOW_RAM_UPTIME_MS) return LOW_RAM_WAIT
        return null
    }

    internal const val LOW_RAM_WAIT = "low-RAM phone, process just started"

    /** Counted before the run and cleared after it, so a run the process never came back from stays counted. */
    internal fun markRun(context: Context, running: Boolean) {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        p.edit().putInt(KILLS, if (running) p.getInt(KILLS, 0) + 1 else 0).commit()
    }
}

/** One daily try. No network or a server error is retried twice; a list that fails its checks waits for tomorrow. */
class ListsUpdateWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val c = applicationContext
        val hold = ListsUpdater.holdReason(c)
        if (hold != null) {
            Log.i("MaglevLists", "background filter update waits: $hold")
            return@withContext if (hold == ListsUpdater.LOW_RAM_WAIT) Result.retry() else Result.success()
        }
        try {
            ListsUpdater.markRun(c, true)
            val r = FilterStore.update(c)
            ListsUpdater.markRun(c, false)
            val kind = (r["result"] as? Map<*, *>)?.get("kind") as? String
            Log.i("MaglevLists", "background filter update: ${kind ?: r["code"]}")
            if (kind == "failed" && runAttemptCount < 2) Result.retry() else Result.success()
        } catch (t: Throwable) {
            ListsUpdater.markRun(c, false)
            Log.w("MaglevLists", "background filter update failed: ${t.message}")
            Result.success()
        }
    }
}
