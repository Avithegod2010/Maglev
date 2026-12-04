package com.maglev.engine.debrid

import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.maglev.engine.EngineHost
import com.maglev.engine.R
import com.maglev.engine.service.BackgroundStart
import com.maglev.engine.service.MaglevTorrentService
import com.maglev.engine.service.Notifications
import kotlinx.coroutines.delay
import java.util.concurrent.TimeUnit

/**
 * One check of the debrid jobs, with Maglev closed. Enqueued while some job needs the engine's poller, cancelled when
 * none does ([DebridWait.sync]). WorkManager's shortest period is 15 minutes, which is the period asked for; a job the
 * service fetches with no peers is checked hourly, and the checks stop after [DebridWait.GIVE_UP_MS] without progress.
 *
 * The round is awaited ([EngineHost.awaitDebridRound]): WorkManager holds the process and a wake lock only while
 * [doWork] runs. If the round started downloads in this process, the worker moves to the foreground with the download
 * notification so they are not cut off when it ends; if Android refuses that (a foreground start from the background
 * on Android 12+), it holds them for what is left of its time, and the download service takes over as soon as a
 * start is allowed. Waiting alone never puts anything in the foreground.
 *
 * WorkManager: https://developer.android.com/reference/androidx/work/PeriodicWorkRequest.Builder,
 * https://developer.android.com/develop/background-work/background-tasks/persistent/how-to/long-running,
 * https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work#expedited
 */
class DebridWaitWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val c = applicationContext
        if (DebridWait.checkNow(c) != true) return Result.success()
        val foreground = try {
            setForeground(DebridWait.foregroundInfo(c, EngineHost.ongoingNotification(c)))
            true
        } catch (e: Exception) {
            Log.w(TAG, "could not hold the downloads in the foreground: ${e.javaClass.simpleName}: ${e.message}")
            false
        }
        val until = SystemClock.elapsedRealtime() + if (foreground) HOLD_FOREGROUND_MS else HOLD_BACKGROUND_MS
        while (SystemClock.elapsedRealtime() < until && !isStopped) {
            delay(HOLD_STEP_MS)
            // The download service runs now (the app opened, or a start was allowed): it holds the downloads itself.
            if (MaglevTorrentService.instance?.isForeground == true) break
            if (!EngineHost.pollTransfersBusy()) break
        }
        return Result.success()
    }

    /** Asked for by an expedited run on Android 11 and older, which WorkManager runs as a foreground service. */
    override suspend fun getForegroundInfo(): ForegroundInfo = DebridWait.foregroundInfo(applicationContext, null)

    private companion object {
        const val TAG = "MaglevDebridWait"
        const val HOLD_STEP_MS = 10_000L
        /** A worker's own limit is 10 minutes; this leaves room to end cleanly. */
        const val HOLD_BACKGROUND_MS = 8 * 60_000L
        /** In the foreground a worker may run longer; the data-sync type is allowed 6 hours a day on Android 15. */
        const val HOLD_FOREGROUND_MS = 5 * 60 * 60_000L
    }
}

object DebridWait {
    private const val TAG = "MaglevDebridWait"
    const val UNIQUE = "maglev-debrid-wait"
    private const val UNIQUE_NOW = "maglev-debrid-now"
    private const val PREFS = "maglev_debrid_wait"
    private const val KEY_SIGNATURE = "signature"
    private const val KEY_CHANGED_AT = "changed_at"

    /** Phases in which a job is in the middle of a step the engine's poller drives by itself. */
    val MID_STEP = setOf("checking", "adding", "ready", "removing")
    private val NEEDS_POLLER = MID_STEP + "cloud"

    /**
     * With no change in any job for this long, the closed-app checks stop. The job stays as it is; opening Maglev starts
     * them again. Two days covers a slow torrent the service is still fetching without waking the phone for weeks.
     */
    const val GIVE_UP_MS = 48 * 60 * 60_000L
    private const val PERIOD_MIN = 15L
    /** While every job that waits sits on the service with no peers, nothing is likely to change soon: hourly. */
    private const val SLOW_PERIOD_MIN = 60L

    /** What the closed-app checks need to know about the jobs, from one poll. */
    data class State(val needed: Boolean, val allNoPeers: Boolean, val signature: String)

    /** Download states in which a file still moves and so needs something to keep the process alive. */
    private val RUNNING_DOWNLOAD = setOf("downloading", "resolving", "verifying", "queued")

    /**
     * A job needs the poller while it is not over and not waiting for the user: being checked or added, fetched by the
     * service, getting its links, removing its copy, or downloading with a file that waits for a fresh link.
     *
     * [serviceHolds]: the download service runs in the foreground. Until it does, a job whose files are downloading
     * also counts: the worker that started them may be all that keeps them going (Android can refuse the service a
     * start from the background), and cancelling the periodic work would stop that worker too. Once the service holds
     * them, or they stop, the checks still to come are cancelled.
     */
    fun state(jobs: List<Map<String, Any?>>, downloads: List<Map<String, Any?>>, serviceHolds: Boolean): State {
        val relinking = downloads.filter { it["state"] == "needs_link" }.mapNotNull { it["debrid_job_id"] as? String }.toSet()
        val unheld = if (serviceHolds) emptySet() else
            downloads.filter { it["state"] in RUNNING_DOWNLOAD }.mapNotNull { it["debrid_job_id"] as? String }.toSet()
        val live = jobs.filter { j ->
            val phase = j["phase"] as? String
            val id = j["id"] as? String
            phase in NEEDS_POLLER || (phase == "downloading" && (id in relinking || id in unheld))
        }
        val allNoPeers = live.isNotEmpty() && live.all { it["phase"] == "cloud" && it["no_peers"] == true }
        // Progress is any change of phase or of the service's percentage.
        val signature = live.joinToString("|") { "${it["id"]}:${it["phase"]}:${it["cloud_progress"]}" }
        return State(live.isNotEmpty(), allNoPeers, signature)
    }

    /** The period in force, in minutes (0: no work); null until the first poll of this process. */
    @Volatile private var applied: Long? = null

    /**
     * Called on every poll. The periodic work runs while some job needs the poller, every [PERIOD_MIN] or
     * [SLOW_PERIOD_MIN] minutes, and stops once nothing changed for [GIVE_UP_MS] while the app was out of sight.
     */
    fun sync(c: Context, s: State, appInForeground: Boolean) {
        val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (p.getString(KEY_SIGNATURE, null) != s.signature || (appInForeground && s.needed)) {
            p.edit().putString(KEY_SIGNATURE, s.signature).putLong(KEY_CHANGED_AT, now).apply()
        }
        val stale = now - p.getLong(KEY_CHANGED_AT, now) >= GIVE_UP_MS
        val period = when {
            !s.needed || stale -> 0L
            s.allNoPeers -> SLOW_PERIOD_MIN
            else -> PERIOD_MIN
        }
        apply(c, period)
    }

    /** A job was just saved and needs the poller: the periodic work runs at the normal pace until the next poll decides. */
    fun startNow(c: Context) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(KEY_CHANGED_AT, System.currentTimeMillis()).apply()
        apply(c, PERIOD_MIN)
    }

    private fun apply(c: Context, period: Long) {
        if (applied == period) return
        applied = period
        try {
            val wm = WorkManager.getInstance(c)
            if (period > 0) {
                val req = PeriodicWorkRequest.Builder(DebridWaitWorker::class.java, period, TimeUnit.MINUTES)
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                    .build()
                // UPDATE keeps a running schedule (the period is not restarted at every app open) and takes a new period.
                wm.enqueueUniquePeriodicWork(UNIQUE, ExistingPeriodicWorkPolicy.UPDATE, req)
            } else {
                wm.cancelUniqueWork(UNIQUE)
            }
        } catch (e: Exception) {
            Log.w(TAG, "could not update the debrid wait work: ${e.message}")
            applied = null
        }
    }

    /** The app came to the front: the no-progress clock starts again, so checks that gave up resume. */
    fun onAppOpened(c: Context) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(KEY_CHANGED_AT, System.currentTimeMillis()).apply()
    }

    /**
     * One expedited check now, for a job saved from a screen that is closing (Quick Share): the service has not seen it
     * yet, and the process may go before the engine's next round. Runs as ordinary work when Android has no expedited
     * quota left.
     */
    fun checkSoon(c: Context) {
        try {
            val req = OneTimeWorkRequest.Builder(DebridWaitWorker::class.java)
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(c).enqueueUniqueWork(UNIQUE_NOW, ExistingWorkPolicy.KEEP, req)
        } catch (e: Exception) {
            Log.w(TAG, "could not ask for a debrid check now: ${e.message}")
        }
    }

    /**
     * One round. With neither the download service nor the engine running here, the service is started headless the
     * way [com.maglev.engine.ResolveRetry] does and runs the round under its own notification. Otherwise (the service
     * or the engine runs already, or the background start is refused) the round runs in this process and is awaited.
     *
     * True when downloads run in this process at the end of the round; false when none do or the service took the
     * round; null when it could not run.
     */
    suspend fun checkNow(c: Context): Boolean? {
        EngineHost.attach(c)
        if (MaglevTorrentService.instance == null && !EngineHost.engineRunning() &&
            BackgroundStart.start(c, MaglevTorrentService.ACTION_DEBRID_WAIT)
        ) {
            return false
        }
        return EngineHost.awaitDebridRound()
    }

    /** The notification a worker shows while it holds the round or its downloads in the foreground. */
    fun foregroundInfo(c: Context, ongoing: android.app.Notification?): ForegroundInfo {
        Notifications.ensureChannels(c)
        val n = ongoing ?: NotificationCompat.Builder(c, Notifications.CH_TRANSFERS)
            .setSmallIcon(R.drawable.ic_tile_maglev)
            .setContentTitle("Checking your debrid transfers")
            .setOngoing(true)
            .setSilent(true)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(Notifications.ID_DEBRID_WORK, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(Notifications.ID_DEBRID_WORK, n)
        }
    }
}
