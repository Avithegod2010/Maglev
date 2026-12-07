package com.maglev.engine.network

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.telephony.TelephonyManager
import android.util.Log
import com.maglev.engine.NativeCore
import com.maglev.engine.util.Json
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** What the person chose for Boost, as the governance push carries it. Saved so a headless restart knows it too. */
data class BoostPrefs(
    val enabled: Boolean = false,
    val limitMb: Int = 1000,
    /** "day" or "month". */
    val period: String = "day",
    /** The day a month's count restarts, 1 to 31. A day past the month's end means its last day. */
    val monthStartDay: Int = 1,
    val chargingOnly: Boolean = false,
    /** A proxy is set: mobile data would bypass it, so Boost cannot run. */
    val proxySet: Boolean = false,
) {
    /** 0 means no limit. */
    val limitBytes: Long get() = limitMb.toLong() * 1_000_000L

    companion object {
        /** Reads the `boost` object of the governance payload. Anything missing or odd reads as the default. */
        fun fromRules(raw: Any?): BoostPrefs {
            val m = raw as? Map<*, *> ?: return BoostPrefs()
            val d = BoostPrefs()
            return BoostPrefs(
                enabled = m["enabled"] == true,
                // 0 is "No limit"; a negative or missing value reads as the default.
                limitMb = (m["limitMb"] as? Number)?.toInt()?.takeIf { it == 0 || it in 50..1_000_000 } ?: d.limitMb,
                period = if (m["period"] == "month") "month" else "day",
                monthStartDay = ((m["monthStartDay"] as? Number)?.toInt() ?: d.monthStartDay).coerceIn(1, 31),
                chargingOnly = m["chargingOnly"] == true,
                proxySet = m["proxySet"] == true,
            )
        }
    }
}

/** Everything the decision reads. Plain values, so the precedence can be tested without Android. */
internal data class BoostInputs(
    val enabled: Boolean = false,
    val wifiOnly: Boolean = false,
    val vpnOnly: Boolean = false,
    val proxySet: Boolean = false,
    /** A VPN is the default network now, or was in the last 60 seconds. */
    val vpn: Boolean = false,
    val roaming: Boolean = false,
    val dataSaver: Boolean = false,
    val batterySaver: Boolean = false,
    val hot: Boolean = false,
    val chargingOnly: Boolean = false,
    val charging: Boolean = true,
    val capHit: Boolean = false,
    val stopped: Boolean = false,
    /** The engine is up and the library is loaded. */
    val engineUp: Boolean = true,
    /** Something Boost may help is downloading (held through the 30 s release wait). */
    val wanted: Boolean = false,
    /** The default network is Wi-Fi or Ethernet and not a VPN. */
    val onWifi: Boolean = false,
)

/** The state names the app and the notification use. */
internal object BoostPolicy {
    const val OFF = "off"
    const val IDLE = "idle"
    const val WAITING = "waiting"
    const val UNAVAILABLE = "unavailable"
    const val BOOSTING = "boosting"
    const val LIMIT = "limit"
    const val VPN = "vpn"
    const val ROAMING = "roaming"
    const val BATTERY_SAVER = "batterySaver"
    const val HOT = "hot"
    const val DATA_SAVER = "dataSaver"
    const val PROXY = "proxy"
    const val WIFI_ONLY = "wifiOnly"
    const val VPN_ONLY = "vpnOnly"
    const val CHARGING = "charging"
    const val STOPPED = "stopped"

    /** Why Boost cannot or must not run, first match by precedence, or null when nothing blocks it. */
    fun blocker(i: BoostInputs): String? = when {
        !i.enabled -> OFF
        i.wifiOnly -> WIFI_ONLY
        i.vpnOnly -> VPN_ONLY
        i.proxySet -> PROXY
        i.vpn -> VPN
        i.roaming -> ROAMING
        i.dataSaver -> DATA_SAVER
        i.batterySaver -> BATTERY_SAVER
        i.hot -> HOT
        i.chargingOnly && !i.charging -> CHARGING
        i.capHit -> LIMIT
        i.stopped -> STOPPED
        else -> null
    }

    /** Whether Boost should hold a request for mobile data: nothing blocks it, there is work and it is on Wi-Fi. */
    fun wants(i: BoostInputs): Boolean = blocker(i) == null && i.engineUp && i.wanted && i.onWifi

    /** The state to show. [handleSet] is whether mobile data is in use, [unavailable] whether waiting has gone on too long. */
    fun state(i: BoostInputs, handleSet: Boolean, unavailable: Boolean): String {
        blocker(i)?.let { return it }
        if (!i.engineUp || !i.wanted || !i.onWifi) return IDLE
        return when {
            handleSet -> BOOSTING
            unavailable -> UNAVAILABLE
            else -> WAITING
        }
    }

    /** Thermal hysteresis: hot from SEVERE up, back to normal only below MODERATE. */
    fun hot(previous: Boolean, thermalStatus: Int): Boolean = when {
        thermalStatus >= THERMAL_SEVERE -> true
        thermalStatus < THERMAL_MODERATE -> false
        else -> previous
    }

    // PowerManager.THERMAL_STATUS_MODERATE and THERMAL_STATUS_SEVERE (CRITICAL is 4), as plain
    // numbers so the policy stays testable off the device.
    const val THERMAL_MODERATE = 2
    const val THERMAL_SEVERE = 3

    /** Decimal units, as the limit chips read: 312 MB, 1 GB, 1.5 GB. */
    fun size(bytes: Long): String {
        if (bytes >= 999_500_000L) {
            val tenths = (bytes + 50_000_000L) / 100_000_000L
            return if (tenths % 10 == 0L) "${tenths / 10} GB" else "${tenths / 10}.${tenths % 10} GB"
        }
        return "${(bytes.coerceAtLeast(0L)) / 1_000_000L} MB"
    }

    /** The notification's sub-text, or null when there is nothing to say. */
    fun subText(state: String, downloading: Boolean, usedBytes: Long, limitBytes: Long, period: String): String? {
        if (!downloading) return null
        return when (state) {
            BOOSTING -> {
                val span = if (period == "month") "this month" else "today"
                if (limitBytes > 0L) "Boost mode · ${size(usedBytes)} of ${size(limitBytes)} $span" else "Boost mode · ${size(usedBytes)} $span"
            }
            WAITING, UNAVAILABLE -> "Boost mode · waiting for mobile data"
            LIMIT -> "Boost mode paused · limit reached"
            VPN -> "Boost mode off · VPN on"
            ROAMING -> "Boost mode off · roaming"
            BATTERY_SAVER -> "Boost mode paused · battery saver"
            HOT -> "Boost mode paused · phone is warm"
            DATA_SAVER -> "Boost mode off · Data Saver on"
            CHARGING -> "Boost mode paused · not charging"
            else -> null
        }
    }
}

/**
 * Holds mobile data for downloads while Wi-Fi is the default network, and gives it back when anything says stop.
 *
 * Every input change only records the input and calls [evaluate]. [evaluate] is one step under [lock]: it works out
 * whether Boost is wanted, then asks Android for (or releases) the mobile network and tells Rust which network handle
 * to use. Nothing else touches the request or the handle.
 */
class BoostController(
    context: Context,
    initial: BoostPrefs,
    /** Called when the state changes, from any thread. */
    private val onStateChanged: () -> Unit = {},
) {
    private val appContext = context.applicationContext
    private val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private val pm = appContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
    private val tm = appContext.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager

    private val lock = Any()
    private val executor = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "maglev-boost").apply { isDaemon = true }
    }
    private var timer: ScheduledFuture<*>? = null

    // Inputs, written only under [lock].
    private var prefs = initial
    private var wifiOnly = false
    private var vpnOnly = false
    private var defaultWifi = false
    private var defaultVpn = false
    private var vpnSeenAt = 0L
    private var charging = true
    private var dataSaver = false
    private var batterySaver = false
    private var hot = false
    private var roaming = false
    private var userStopped = false
    private var engineUp = false

    // What the engine last said.
    private var wanted = false
    private var wantedFalseSince = 0L
    private var capHit = false
    private var usedBytes = 0L
    private var limitBytes = initial.limitBytes
    private var period = initial.period
    private var mobileBps = 0L
    private var mobileConns = 0L
    private var lastPollAt = 0L

    // The request and the handle.
    private var callback: ConnectivityManager.NetworkCallback? = null
    private var cellNet: Network? = null
    private var cellUsable = false
    private var bindFailed = false
    private var bindFailedAt = 0L
    /** The handle Rust holds as far as Kotlin knows. -1 is unknown and forces a push. */
    private var appliedHandle = -1L
    private var waitingSince = 0L
    private var requestRetryAt = 0L
    private var requestFailed = false
    private var lastReleaseAt = 0L
    private var pushedLimit: String? = null

    @Volatile private var state = BoostPolicy.OFF
    @Volatile private var downloading = false

    private var saverReceiver: BroadcastReceiver? = null
    private var powerReceiver: BroadcastReceiver? = null
    private var thermalListener: Any? = null

    companion object {
        private const val TAG = "MaglevBoost"
        private const val IDLE_RELEASE_MS = 30_000L
        private const val VPN_QUIET_MS = 60_000L
        private const val RELEASE_FLOOR_MS = 10_000L
        private const val UNAVAILABLE_AFTER_MS = 20_000L
        private const val REQUEST_RETRY_MS = 60_000L
        private const val POLL_MS = 2_000L
        private const val BIND_RETRY_MS = 30_000L
    }

    // region lifecycle

    /** Starts watching Data Saver, battery saver and heat. Safe to call twice. */
    fun start() {
        synchronized(lock) {
            if (saverReceiver != null) return
            saverReceiver = register(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED)
            powerReceiver = register(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startThermal()
            pushLimitLocked()
            evaluateLocked()
        }
    }

    private fun register(action: String): BroadcastReceiver? {
        val r = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                // The receiver runs on the main thread; evaluate may call into the engine.
                try {
                    executor.execute { evaluate() }
                } catch (_: Exception) {
                }
            }
        }
        return try {
            appContext.registerReceiver(r, IntentFilter(action))
            r
        } catch (_: Exception) {
            null
        }
    }

    @android.annotation.SuppressLint("NewApi")
    private fun startThermal() {
        val manager = pm ?: return
        try {
            val l = PowerManager.OnThermalStatusChangedListener { status ->
                synchronized(lock) { hot = BoostPolicy.hot(hot, status) }
                evaluate()
            }
            manager.addThermalStatusListener(executor, l)
            thermalListener = l
            hot = BoostPolicy.hot(false, manager.currentThermalStatus)
        } catch (_: Exception) {
            // No thermal service: Boost runs without the heat check.
        }
    }

    /** The engine is up (also after a restart of its session): the handle and the limit are pushed again. */
    fun engineStarted() {
        synchronized(lock) {
            engineUp = NativeCore.loaded
            appliedHandle = -1L
            pushedLimit = null
            wanted = false
            wantedFalseSince = 0L
            pushLimitLocked()
            readStatusLocked()
            evaluateLocked()
        }
    }

    /** The engine shuts down: mobile data is given back and every watcher is removed. */
    fun shutdown() {
        synchronized(lock) {
            // The handle goes to 0 while the engine still counts as up, before the request is released.
            if (NativeCore.loaded && appliedHandle != 0L) setHandleLocked(0L)
            engineUp = false
            wanted = false
            wantedFalseSince = 0L
            evaluateLocked()
            timer?.cancel(false)
            timer = null
            saverReceiver?.let { unregister(it) }
            powerReceiver?.let { unregister(it) }
            saverReceiver = null
            powerReceiver = null
            thermalListener?.let { l ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        pm?.removeThermalStatusListener(l as PowerManager.OnThermalStatusChangedListener)
                    } catch (_: Exception) {
                    }
                }
            }
            thermalListener = null
        }
        executor.shutdown()
    }

    private fun unregister(r: BroadcastReceiver) {
        try {
            appContext.unregisterReceiver(r)
        } catch (_: Exception) {
        }
    }

    // endregion

    // region inputs

    /** The setting, the limit and the proxy flag. Pushes the limit to Rust when it changed. */
    fun setPrefs(p: BoostPrefs) {
        synchronized(lock) {
            prefs = p
            pushLimitLocked()
            if (engineUp) readStatusLocked()
            evaluateLocked()
        }
    }

    /** What governance knows: the default network, the Wi-Fi only and VPN only rules, and charging. */
    fun setInputs(wifiOrEthernet: Boolean, vpn: Boolean, charging: Boolean, wifiOnly: Boolean, vpnOnly: Boolean) {
        synchronized(lock) {
            defaultWifi = wifiOrEthernet
            defaultVpn = vpn
            this.charging = charging
            this.wifiOnly = wifiOnly
            this.vpnOnly = vpnOnly
            evaluateLocked()
        }
    }

    /** The status poll tick. Reads Rust's flags (at most every 2 s) and evaluates. */
    fun poll() {
        synchronized(lock) {
            if (!prefs.enabled || !engineUp) return
            val now = SystemClock.elapsedRealtime()
            if (now - lastPollAt < POLL_MS - 100) return
            lastPollAt = now
            readStatusLocked()
            evaluateLocked()
        }
    }

    /** Stop boost: Boost pauses for the downloads running now, and comes back when downloads next start from idle. */
    fun stop() {
        synchronized(lock) {
            if (wanted) userStopped = true
            evaluateLocked()
        }
    }

    /** Reset count: Rust writes 0 for this period, then the limit flag is read again. */
    fun resetCount(): Map<String, Any?> {
        synchronized(lock) {
            val res = nativeJson { NativeCore.nativeResetBoostCount() }
            if (engineUp) readStatusLocked()
            evaluateLocked()
            return res
        }
    }

    // endregion

    // region outputs

    /** The shape `getBoostStatus` returns. Numbers are as of the last read. */
    fun status(): Map<String, Any?> {
        synchronized(lock) {
            if (engineUp && NativeCore.loaded) {
                readStatusLocked()
                evaluateLocked()
            }
            return linkedMapOf(
                "state" to state,
                "downloading" to (wanted && defaultWifi && !defaultVpn),
                "mobileBps" to mobileBps.toDouble(),
                "usedBytes" to usedBytes.toDouble(),
                "limitBytes" to limitBytes.toDouble(),
                "period" to period,
                "mobileConnections" to mobileConns.toDouble(),
            )
        }
    }

    /** The notification's sub-text, or null. */
    fun notice(): String? {
        synchronized(lock) {
            if (!prefs.enabled) return null
            return BoostPolicy.subText(state, downloading, usedBytes, limitBytes, period)
        }
    }

    /** Whether the notification offers Stop boost. */
    fun stoppable(): Boolean = downloading && (state == BoostPolicy.BOOSTING || state == BoostPolicy.WAITING || state == BoostPolicy.UNAVAILABLE)

    // endregion

    // region evaluate

    /** For callers outside the lock (timers, broadcasts, network callbacks). */
    fun evaluate() {
        synchronized(lock) { evaluateLocked() }
    }

    /**
     * The one step. Reads the recorded inputs, works out whether Boost is wanted, then requests or releases mobile data
     * and sets the handle. The handle goes to 0 before the request is released, so no socket outlives its right to the
     * mobile network.
     */
    private fun evaluateLocked() {
        val now = SystemClock.elapsedRealtime()
        val enabled = prefs.enabled
        if (enabled) readAndroidLocked()
        if (defaultVpn) vpnSeenAt = now
        val vpnRecent = defaultVpn || (vpnSeenAt != 0L && now - vpnSeenAt < VPN_QUIET_MS)
        val holding = callback != null || appliedHandle > 0L
        // Only "nothing is downloading" waits 30 s; every other reason releases at once.
        val heldWanted = wanted || (holding && wantedFalseSince != 0L && now - wantedFalseSince < IDLE_RELEASE_MS)
        val inputs = BoostInputs(
            enabled = enabled,
            wifiOnly = wifiOnly,
            vpnOnly = vpnOnly,
            proxySet = prefs.proxySet,
            vpn = vpnRecent,
            roaming = roaming,
            dataSaver = dataSaver,
            batterySaver = batterySaver,
            hot = hot,
            chargingOnly = prefs.chargingOnly,
            charging = charging,
            capHit = capHit,
            stopped = userStopped,
            engineUp = engineUp && NativeCore.loaded,
            wanted = heldWanted,
            onWifi = defaultWifi && !defaultVpn,
        )
        val want = BoostPolicy.wants(inputs)
        var retryAt = 0L

        if (!want) {
            // Handle off first: it cancels every mobile connection before it returns. Only then is the request given back.
            if (inputs.engineUp && appliedHandle != 0L) setHandleLocked(0L)
            if (callback != null) releaseLocked(now)
            waitingSince = 0L
            requestFailed = false
        } else {
            if (callback == null) {
                if (now < requestRetryAt) {
                    retryAt = requestRetryAt
                } else if (now - lastReleaseAt < RELEASE_FLOOR_MS) {
                    retryAt = lastReleaseAt + RELEASE_FLOOR_MS
                } else {
                    requestLocked(now)
                }
            }
            // Android's callbacks are the main source, but a missed or late one must not leave Boost waiting for good.
            if (callback != null && !(cellNet != null && cellUsable)) adoptCellularLocked()
            val net = cellNet
            val handle = if (callback != null && net != null && cellUsable && !bindFailed) net.networkHandle else 0L
            if (handle != appliedHandle) setHandleLocked(handle)
            if (appliedHandle > 0L) {
                waitingSince = 0L
            } else if (waitingSince == 0L) {
                waitingSince = now
            }
        }

        val unavailable = want && appliedHandle <= 0L &&
            (requestFailed || bindFailed || (waitingSince != 0L && now - waitingSince >= UNAVAILABLE_AFTER_MS))
        val next = BoostPolicy.state(inputs, appliedHandle > 0L, unavailable)
        downloading = inputs.wanted && inputs.onWifi && enabled
        if (next != state) {
            Log.i(
                TAG,
                "boost $state -> $next (wanted=$wanted cap=$capHit wifi=${inputs.onWifi} vpn=$vpnRecent roaming=$roaming " +
                    "saver=$dataSaver battery=$batterySaver hot=$hot handle=${appliedHandle > 0L})",
            )
            state = next
            try {
                onStateChanged()
            } catch (_: Exception) {
            }
        }
        scheduleLocked(now, vpnRecent && !defaultVpn, holding, want, retryAt, waitingSince != 0L && want && appliedHandle <= 0L && !unavailable)
    }

    /** Re-evaluates at the earliest moment a timer-driven input changes. */
    private fun scheduleLocked(now: Long, vpnCounting: Boolean, holding: Boolean, want: Boolean, retryAt: Long, waiting: Boolean) {
        var at = Long.MAX_VALUE
        // Only a moment still ahead counts, so a timer that cannot act never spins.
        fun consider(t: Long) {
            if (t > now && t < at) at = t
        }
        if (vpnCounting) consider(vpnSeenAt + VPN_QUIET_MS)
        if (holding && !wanted && wantedFalseSince != 0L) consider(wantedFalseSince + IDLE_RELEASE_MS)
        if (want) consider(retryAt)
        if (waiting) consider(waitingSince + UNAVAILABLE_AFTER_MS)
        timer?.cancel(false)
        timer = null
        if (at == Long.MAX_VALUE || executor.isShutdown) return
        val delay = at - now + 50L
        try {
            timer = executor.schedule({ evaluate() }, delay, TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
        }
    }

    private fun readAndroidLocked() {
        batterySaver = try {
            pm?.isPowerSaveMode == true
        } catch (_: Exception) {
            false
        }
        dataSaver = try {
            cm?.restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
        } catch (_: Exception) {
            false
        }
        roaming = try {
            tm?.isNetworkRoaming == true
        } catch (_: SecurityException) {
            false
        } catch (_: Exception) {
            false
        }
    }

    private fun setHandleLocked(handle: Long) {
        val res = nativeJson { NativeCore.nativeSetBoostNetwork(handle) }
        Log.i(TAG, "boost handle ${if (handle > 0L) "set" else "cleared"} ok=${res["ok"] == true}")
        if (res["ok"] == true) appliedHandle = handle
    }

    private fun requestLocked(now: Long) {
        val manager = cm
        if (manager == null) {
            requestFailed = true
            requestRetryAt = now + REQUEST_RETRY_MS
            return
        }
        val cb = Cb()
        try {
            manager.requestNetwork(
                NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    // Not NOT_ROAMING: Android 16 throws IllegalArgumentException for it in an app's request, so roaming is
                    // judged from the capabilities of the network it delivers (see usableMobile).
                    .build(),
                cb,
            )
            callback = cb
            cellNet = null
            cellUsable = false
            bindFailed = false
            requestFailed = false
            waitingSince = now
            Log.i(TAG, "boost asks Android for mobile data")
        } catch (e: Exception) {
            // A build without the permission, the per-app request limit, or a capability the platform refuses. Shows
            // as unavailable and tries again later.
            Log.w(TAG, "boost request refused", e)
            requestFailed = true
            requestRetryAt = now + REQUEST_RETRY_MS
        }
    }

    /**
     * Not enough that the network is up: the carrier's network must reach the internet and not be roaming.
     * NET_CAPABILITY_NOT_ROAMING only exists from Android 9; before that hasCapability answers false for it on every
     * network, so Boost would never find a usable one. There the network's own roaming flag decides.
     */
    @Suppress("DEPRECATION")
    private fun usableMobile(network: Network, caps: NetworkCapabilities): Boolean {
        if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_ROAMING)
        }
        val info = try { cm?.getNetworkInfo(network) } catch (_: Exception) { null }
        return info != null && !info.isRoaming
    }

    /**
     * Asks the system directly for the mobile network the held request keeps up, and for its capabilities. Runs on
     * every evaluate while the callbacks have not produced a usable network, so Boost still finds it if Android's
     * callback was late, lost, or reported capabilities before the network validated.
     */
    @Suppress("DEPRECATION")
    private fun adoptCellularLocked() {
        val manager = cm ?: return
        try {
            val net = cellNet ?: manager.allNetworks.firstOrNull { n ->
                val c = manager.getNetworkCapabilities(n)
                c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
                    !c.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
                    c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            } ?: return
            val caps = manager.getNetworkCapabilities(net) ?: return
            val usable = usableMobile(net, caps)
            if (cellNet != net || cellUsable != usable) {
                Log.i(TAG, "mobile network found by asking Android: usable=$usable caps=$caps")
            }
            cellNet = net
            cellUsable = usable
        } catch (_: Exception) {
            // The callbacks stay the only source.
        }
    }

    private fun releaseLocked(now: Long) {
        val cb = callback ?: return
        try {
            cm?.unregisterNetworkCallback(cb)
        } catch (_: Exception) {
        }
        callback = null
        cellNet = null
        cellUsable = false
        bindFailed = false
        lastReleaseAt = now
    }

    // endregion

    // region engine

    private fun pushLimitLocked() {
        if (!NativeCore.loaded) return
        val json = "{\"enabled\":${prefs.enabled},\"limit_bytes\":${prefs.limitBytes},\"period\":\"${prefs.period}\",\"month_start_day\":${prefs.monthStartDay}}"
        if (json == pushedLimit) return
        val res = nativeJson { NativeCore.nativeSetBoostLimit(json) }
        if (res["ok"] == true) pushedLimit = json
        limitBytes = prefs.limitBytes
        period = prefs.period
    }

    /** Reads Rust's status into the recorded inputs. */
    private fun readStatusLocked() {
        if (!NativeCore.loaded) return
        val res = nativeJson { NativeCore.nativeBoostStatus() }
        if (res["ok"] != true) return
        usedBytes = Json.long(res["used_bytes"])
        limitBytes = Json.long(res["limit_bytes"]).takeIf { it > 0L } ?: prefs.limitBytes
        period = (res["period"] as? String) ?: prefs.period
        mobileBps = Json.long(res["mobile_bps"])
        mobileConns = Json.long(res["mobile_conns"])
        capHit = res["cap_hit"] == true
        val w = res["wanted"] == true
        val now = SystemClock.elapsedRealtime()
        if (w) {
            wantedFalseSince = 0L
        } else {
            if (wanted || wantedFalseSince == 0L) wantedFalseSince = now
            // A stop lasts as long as the downloads it was meant for.
            userStopped = false
        }
        wanted = w
        // Rust dropped the handle itself after failed binds: the mobile network is unusable until Android reports it again.
        if (res["bind_failed"] == true && appliedHandle > 0L && res["handle_set"] != true) {
            bindFailed = true
            bindFailedAt = now
            appliedHandle = -1L
            Log.w(TAG, "boost mobile sockets would not bind, errno=${Json.long(res["bind_errno"])}")
        }
    }

    private fun nativeJson(block: () -> String): Map<String, Any?> {
        if (!NativeCore.loaded) return Json.failure("ENGINE_UNAVAILABLE", "Engine library is not loaded")
        return try {
            Json.parseObject(block())
        } catch (t: Throwable) {
            Log.w(TAG, "native call failed", t)
            Json.failure("INTERNAL", t.message ?: "Engine call failed")
        }
    }

    // endregion

    /** Android's answers for the one request this controller holds. Each one records and evaluates. */
    private inner class Cb : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            synchronized(lock) {
                if (callback !== this) return
                Log.i(TAG, "mobile network available")
                cellNet = network
                cellUsable = false
                bindFailed = false
                evaluateLocked()
            }
        }

        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
            synchronized(lock) {
                if (callback !== this) return
                if (cellNet == null) cellNet = network
                if (cellNet != network) return
                // Not enough that the network is up: the carrier's network must reach the internet and not be roaming.
                val usable = usableMobile(network, caps)
                if (usable != cellUsable) Log.i(TAG, "mobile network usable=$usable caps=$caps")
                cellUsable = usable
                val now = SystemClock.elapsedRealtime()
                // A new report from Android lets a failed bind try again, but not on every signal-strength update.
                if (bindFailed && now - bindFailedAt >= BIND_RETRY_MS) bindFailed = false
                evaluateLocked()
            }
        }

        override fun onUnavailable() {
            Log.i(TAG, "Android says no mobile network can be had")
        }

        override fun onLost(network: Network) {
            synchronized(lock) {
                if (callback !== this) return
                Log.i(TAG, "mobile network lost")
                if (cellNet == network) {
                    cellNet = null
                    cellUsable = false
                }
                evaluateLocked()
            }
        }
    }
}
