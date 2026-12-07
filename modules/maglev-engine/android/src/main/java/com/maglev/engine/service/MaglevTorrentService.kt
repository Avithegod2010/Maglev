package com.maglev.engine.service

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.ServiceCompat
import com.maglev.engine.EngineHost
import com.maglev.engine.RestartEntry
import com.maglev.engine.RestartEntryKind
import com.maglev.engine.browser.HistoryWipe

/**
 * Foreground service (specialUse on API 34+, dataSync below) that keeps the process alive while torrents run.
 * Started and stopped by [EngineHost] from telemetry; JS never manages it.
 */
class MaglevTorrentService : Service() {

    companion object {
        /** Long enough for a headless engine start; short enough that a stray start is gone before the user notices. */
        private const val IDLE_WATCHDOG_MS = 30_000L
        const val ACTION_START = "com.maglev.engine.action.START"
        const val ACTION_UPDATE = "com.maglev.engine.action.UPDATE"
        const val ACTION_PAUSE_ALL = "com.maglev.engine.action.PAUSE_ALL"
        const val ACTION_RESUME_ALL = "com.maglev.engine.action.RESUME_ALL"
        const val ACTION_SHUTDOWN = "com.maglev.engine.action.SHUTDOWN"
        /** The notification's Stop boost: Boost pauses for the downloads running now. */
        const val ACTION_STOP_BOOST = "com.maglev.engine.action.STOP_BOOST"
        /** Alarm or notification tap: the schedule allows transfers again. */
        const val ACTION_SCHEDULE_RESUME = "com.maglev.engine.action.SCHEDULE_RESUME"
        /** Worker or notification tap: add queued feed matches. */
        const val ACTION_DRAIN_FEED_ADDS = "com.maglev.engine.action.DRAIN_FEED_ADDS"
        /** Boot, package update or app-open check: start the engine headless. */
        const val ACTION_RESTART = "com.maglev.engine.action.RESTART"
        /** Hourly worker or network change: clear no_peers tags. */
        const val ACTION_RESOLVE_RETRY = "com.maglev.engine.action.RESOLVE_RETRY"
        const val ACTION_DEBRID_WAIT = "com.maglev.engine.action.DEBRID_WAIT"
        /** The playlist queue notification's Stop adding. */
        const val ACTION_STOP_QUEUE = "com.maglev.engine.action.STOP_QUEUE"
        const val EXTRA_QUEUE_ID = "com.maglev.engine.extra.QUEUE_ID"
        /** A background video job's Try again, from its notification. */
        const val ACTION_RETRY_JOB = "com.maglev.engine.action.RETRY_JOB"
        const val EXTRA_JOB_ID = "com.maglev.engine.extra.JOB_ID"
        /** A followed download's own notification: Pause, Resume, Cancel. The verb and key ride in the data. */
        const val ACTION_NOTICE_PAUSE = "com.maglev.engine.action.NOTICE_PAUSE"
        const val ACTION_NOTICE_RESUME = "com.maglev.engine.action.NOTICE_RESUME"
        const val ACTION_NOTICE_CANCEL = "com.maglev.engine.action.NOTICE_CANCEL"
        private const val NOTICE_SCHEME = "maglev-notice"

        /** `maglev-notice:<verb>:<key>`, so every button is a PendingIntent of its own whatever the extras. */
        fun noticeData(verb: String, key: String): Uri = Uri.fromParts(NOTICE_SCHEME, "$verb:$key", null)

        /** Reads `<verb>:<key>` back from a notice action's data, or null when it isn't one. */
        fun parseNotice(data: Uri?): Pair<String, String>? {
            if (data?.scheme != NOTICE_SCHEME) return null
            val spec = data.schemeSpecificPart ?: return null
            val at = spec.indexOf(':')
            if (at <= 0 || at == spec.length - 1) return null
            return spec.substring(0, at) to spec.substring(at + 1)
        }

        /**
         * API 34+ foreground type. specialUse has no 6-hour cap (dataSync does on Android 15).
         * Google Play requires a written specialUse justification, so a Play build should set this to false.
         * When false, API 34+ falls back to dataSync, which is also declared in the manifest.
         */
        const val USE_SPECIAL_USE_FGS = true

        private const val TAG = "MaglevService"
        private const val LOCK_TIMEOUT_MS = 15 * 60 * 1000L
        private const val LOCK_REFRESH_MS = 10 * 60 * 1000L

        /** Seeding holds the locks only while upload is busy: above this speed within the last [UPLOAD_LOCK_HOLD_MS]. */
        const val UPLOAD_LOCK_BPS = 32L * 1024
        const val UPLOAD_LOCK_HOLD_MS = 60_000L

        /**
         * Locks are for moving bytes, not for waiting. Held while something downloads, resolves, hashes or streams,
         * or while upload ran above [UPLOAD_LOCK_BPS] in the last [UPLOAD_LOCK_HOLD_MS]. Idle seeding holds nothing.
         * [lastFastUpAt] is 0 when upload has not been fast yet.
         */
        fun wantsLocks(s: TransferSummary, lastFastUpAt: Long, now: Long): Boolean {
            if (s.downloading > 0 || s.initializing > 0 || s.checking > 0 || s.streaming) return true
            return lastFastUpAt != 0L && now - lastFastUpAt <= UPLOAD_LOCK_HOLD_MS
        }

        @Volatile
        var instance: MaglevTorrentService? = null
            private set
    }

    private val handler = Handler(Looper.getMainLooper())
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var lockAcquiredAt = 0L
    private var lastFastUpAt = 0L

    /** True once startForeground succeeded. [EngineHost] only stops a service that reached this state. */
    @Volatile
    var isForeground: Boolean = false
        private set

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        EngineHost.attach(applicationContext)
        Notifications.ensureChannels(this)
        StorageHealthDriver.start(this)
    }

    /**
     * Ends the service now: notification removed, no restart. Safe to call from any thread, and when the service is
     * already going. [onDestroy] runs the rest of the clean-up.
     */
    fun stopNow() {
        handler.post {
            com.maglev.engine.debug.PrDebugHooks.stopLog(this, "service: stopForeground(REMOVE) and stopSelf")
            isForeground = false
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
    }

    /**
     * A start that left no engine and no video work behind (a worker raced a stop, an action that found nothing to do)
     * would keep an ongoing notification for nothing: nobody polls, so nobody would stop it.
     */
    private val idleWatchdog = Runnable {
        val idle = !EngineHost.isRunning() && !com.maglev.engine.videosites.VideoWork.busy(applicationContext)
        com.maglev.engine.debug.PrDebugHooks.stopLog(this, "watchdog: engine running=${EngineHost.isRunning()}, idle=$idle")
        if (idle) stopNow()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // startForegroundService() obliges us to call startForeground() for every start, whatever the action.
        if (!enterForeground()) {
            stopSelf()
            return START_NOT_STICKY
        }
        handler.removeCallbacks(idleWatchdog)
        handler.postDelayed(idleWatchdog, IDLE_WATCHDOG_MS)
        com.maglev.engine.debug.PrDebugHooks.stopLog(this, "service: start action=${intent?.action}")
        // A null intent means Android restarted us after the process died. No JS is running.
        if (intent == null) {
            RestartEntry.run(this, RestartEntryKind.StickyRestart)
            EngineHost.headlessStart()
            return START_STICKY
        }
        when (intent.action) {
            ACTION_RESTART -> EngineHost.headlessStart(countKill = false)
            ACTION_RESOLVE_RETRY -> EngineHost.resolveRetry()
            ACTION_DEBRID_WAIT -> EngineHost.debridWaitRound()
            ACTION_PAUSE_ALL -> EngineHost.pauseAllFromNotification()
            ACTION_RESUME_ALL -> EngineHost.resumeAllFromNotification()
            ACTION_NOTICE_PAUSE, ACTION_NOTICE_RESUME, ACTION_NOTICE_CANCEL ->
                parseNotice(intent.data)?.let { (verb, key) -> EngineHost.noticeAction(verb, key) }
            ACTION_SHUTDOWN -> EngineHost.shutdownFromNotification()
            // Native calls: never on the main thread.
            ACTION_STOP_BOOST -> Thread({ EngineHost.boostStop() }, "maglev-boost-stop").start()
            ACTION_SCHEDULE_RESUME -> EngineHost.scheduleResume()
            ACTION_DRAIN_FEED_ADDS -> EngineHost.drainFeedAdds()
            ACTION_STOP_QUEUE -> intent.getStringExtra(EXTRA_QUEUE_ID)?.let { id ->
                val c = applicationContext
                Thread({ com.maglev.engine.videosites.PlaylistQueue.stop(c, id) }, "maglev-queue-stop").start()
            }
            ACTION_RETRY_JOB -> intent.getStringExtra(EXTRA_JOB_ID)?.let { id ->
                val c = applicationContext
                Thread({ com.maglev.engine.videosites.VideoJobs.retry(c, id) }, "maglev-job-retry").start()
            }
            else -> Unit
        }
        // Sticky so Android restarts us after a kill. EngineHost stops the service itself when nothing is wanted.
        return START_STICKY
    }

    /** The type argument is ignored below API 29 by ServiceCompat. */
    private fun foregroundType(): Int = when {
        Build.VERSION.SDK_INT >= 34 && USE_SPECIAL_USE_FGS -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        else -> 0
    }

    private fun enterForeground(): Boolean {
        return try {
            // The last content the engine worked out, else a plain "Maglev": it has to be on screen at once.
            val n = Notifications.ongoing(this, EngineHost.foregroundNotice())
            ServiceCompat.startForeground(this, Notifications.ID_ONGOING, n, foregroundType())
            // That post isn't the poster's: it counts towards its budget and the first poll's content must still go out.
            NoticePoster.onForegroundStart()
            isForeground = true
            true
        } catch (e: Exception) {
            // ForegroundServiceStartNotAllowedException (API 31+), SecurityException for a missing type permission, and similar.
            Log.w(TAG, "startForeground refused: ${e.javaClass.simpleName}: ${e.message}")
            EngineHost.onServiceStartBlocked(e.message ?: e.javaClass.simpleName)
            false
        }
    }

    /** Called from the engine poller. Thread-safe. The notification itself goes through [NoticePoster]. */
    fun onSummary(s: TransferSummary, notice: DownloadNoticeModel.Notice) {
        handler.post {
            val at = SystemClock.elapsedRealtime()
            if (s.upBps > UPLOAD_LOCK_BPS) lastFastUpAt = at
            updateLocks(wantsLocks(s, lastFastUpAt, at))
            if (isForeground) NoticePoster.postSummary(notice)
        }
    }

    /** Android 15 dataSync timeout. Must stop within seconds. Pause via governance, tell the user. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(TAG, "foreground service timeout, type=$fgsType")
        EngineHost.onFgsTimeout()
        Notifications.notifyTimeout(this)
        stopSelf()
    }

    @Suppress("DEPRECATION")
    private fun updateLocks(active: Boolean) {
        val now = SystemClock.elapsedRealtime()
        if (active) {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Maglev:transfer").apply { setReferenceCounted(false) }
            }
            // API 34+ remaps WIFI_MODE_FULL_HIGH_PERF to LOW_LATENCY, which only works with the screen on and the app in
            // front, and can lower throughput. A background transfer gains nothing from it, so no Wi-Fi lock there.
            // https://developer.android.com/reference/android/net/wifi/WifiManager#WIFI_MODE_FULL_LOW_LATENCY
            if (wifiLock == null && Build.VERSION.SDK_INT < 34) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                wifiLock = wm?.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Maglev:wifi")?.apply { setReferenceCounted(false) }
            }
            val stale = now - lockAcquiredAt >= LOCK_REFRESH_MS
            if (wakeLock?.isHeld != true || stale) {
                try {
                    wakeLock?.acquire(LOCK_TIMEOUT_MS)
                    if (wifiLock?.isHeld != true) wifiLock?.acquire()
                    lockAcquiredAt = now
                } catch (e: Exception) {
                    Log.w(TAG, "lock acquire failed: ${e.message}")
                }
            }
        } else {
            releaseLocks()
        }
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {
        }
        lockAcquiredAt = 0L
        lastFastUpAt = 0L
    }

    /** The app was swiped away while the service runs: empty the browser history if the user asked for that. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        HistoryWipe.wipeIfArmed(applicationContext)
        super.onTaskRemoved(rootIntent)
    }

    /** `adb shell dumpsys activity service` prints the state dump in pull request builds; the released app prints nothing. */
    override fun dump(fd: java.io.FileDescriptor?, writer: java.io.PrintWriter, args: Array<out String>?) {
        if (com.maglev.engine.debug.PrDebugHooks.enabled(this)) writer.println(com.maglev.engine.debug.PrDebugHooks.dumpText(applicationContext))
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        StorageHealthDriver.stop(this)
        releaseLocks()
        isForeground = false
        instance = null
        // The notices of single downloads aren't the service's, so Android keeps them: the poster removes them (on its
        // own thread, which this destroy can't take down). The batch-done notice is a finished notice and stays.
        NoticePoster.cancelBand()
        EngineHost.markCleanStop()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        NoticePoster.onServiceStopped()
        super.onDestroy()
    }
}
