package com.maglev.engine.debrid

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.maglev.engine.EngineHost
import com.maglev.engine.service.BackgroundStart
import com.maglev.engine.service.MaglevTorrentService
import java.util.concurrent.TimeUnit

/**
 * One check of the torrents a debrid service is still fetching, with Maglev closed. Enqueued while some job waits on
 * a service, cancelled when none does ([DebridWait.sync]); WorkManager's shortest period is 15 minutes, which is the
 * period asked for.
 *
 * WorkManager: https://developer.android.com/reference/androidx/work/PeriodicWorkRequest.Builder,
 * https://developer.android.com/reference/androidx/work/ExistingPeriodicWorkPolicy#KEEP
 */
class DebridWaitWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        DebridWait.checkNow(applicationContext)
        return Result.success()
    }
}

object DebridWait {
    private const val TAG = "MaglevDebridWait"
    const val UNIQUE = "maglev-debrid-wait"

    @Volatile private var enqueued: Boolean? = null

    /** Called on every poll. Acts only when "some job waits on a service" changes (or at the first poll of a process). */
    fun sync(c: Context, anyWaiting: Boolean) {
        if (enqueued == anyWaiting) return
        enqueued = anyWaiting
        try {
            val wm = WorkManager.getInstance(c)
            if (anyWaiting) {
                val req = PeriodicWorkRequest.Builder(DebridWaitWorker::class.java, 15, TimeUnit.MINUTES)
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                    .build()
                // KEEP leaves a running schedule alone, so the 15 minutes are not restarted by every app open.
                wm.enqueueUniquePeriodicWork(UNIQUE, ExistingPeriodicWorkPolicy.KEEP, req)
            } else {
                wm.cancelUniqueWork(UNIQUE)
            }
        } catch (e: Exception) {
            Log.w(TAG, "could not update the debrid wait work: ${e.message}")
            enqueued = null
        }
    }

    /**
     * One round. With the engine up in this process its own 5 second poller does the checks already. Otherwise the
     * service is started headless the way [com.maglev.engine.ResolveRetry] does; if that is refused (background-start
     * rule) the engine is started in this process.
     */
    fun checkNow(c: Context) {
        EngineHost.attach(c)
        if (EngineHost.engineRunning()) return
        if (MaglevTorrentService.instance != null) {
            EngineHost.debridWaitRound()
        } else if (!BackgroundStart.start(c, MaglevTorrentService.ACTION_DEBRID_WAIT)) {
            EngineHost.debridWaitRound()
        }
    }
}
