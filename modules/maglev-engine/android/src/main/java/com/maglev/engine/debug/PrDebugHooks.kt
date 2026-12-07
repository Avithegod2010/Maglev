package com.maglev.engine.debug

import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.WebView
import com.maglev.engine.DebugLog
import com.maglev.engine.DebugLogRedactor
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.browser.MaglevBrowserView
import com.maglev.engine.util.Json
import com.maglev.engine.videosites.VideoWork
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * Debugging hooks for pull request builds, so a phone agent can read the app's state over adb without screenshots.
 * They exist only when plugins/withPrBuild.js wrote the marker below into the manifest, and the dump receiver is
 * declared in that manifest alone, so the released app has neither the marker nor the receiver and every call here
 * does nothing.
 *
 * How much a build carries is its level, chosen by a label on the pull request: 0 none, 1 the state dump and WebView
 * inspection and a screen state sent when a dump asks (the marker alone), 2 also a screen state kept up to date with the
 * open sheets (the level meta-data below).
 */
object PrDebugHooks {
    private const val TAG = "MaglevDebug"
    private const val MARKER = "com.maglev.engine.PR_DEBUG_HOOKS"
    private const val LEVEL = "com.maglev.engine.PR_DEBUG_LEVEL"
    private const val MAX_UI_CHARS = 6000
    private const val MAX_APP_SETTINGS_CHARS = 20000
    private const val MAX_ERROR_LINES = 40
    private const val MAX_FOUND = 100

    /**
     * 0 in the released app and in a pull request build labelled off (no marker), 1 with the marker alone, 2 when the
     * manifest also names level 2. Read from the manifest each time: it is cheap and nothing can change it at run time.
     */
    fun level(c: Context): Int = try {
        val meta = c.packageManager.getApplicationInfo(c.packageName, PackageManager.GET_META_DATA).metaData
        if (meta?.getBoolean(MARKER, false) != true) 0 else meta.getInt(LEVEL, 1).coerceIn(1, 2)
    } catch (_: Exception) {
        0
    }

    /** True only in a pull request build that has debug hooks: level 1 or 2. */
    fun enabled(c: Context): Boolean = level(c) >= 1

    /** One line per step of Stop Maglev, under its own tag, in pull request builds only. */
    fun stopLog(c: Context?, msg: String) {
        if (c != null && enabled(c)) Log.i("MaglevStop", msg)
    }

    /** The screen state JS last sent, as JSON text. */
    @Volatile
    private var ui: String? = null

    /** The app's own settings JS last sent (plain values only), as JSON text. */
    @Volatile
    private var appSettings: String? = null

    /**
     * Keeps the screen state the app reports: the route, open sheets, keyboard, focused field and pressable buttons.
     * At level 2 JS sends it on every change; at level 1 only when a dump asks. Only objects of limited size are kept,
     * and the dump cleans the text again.
     */
    fun setUi(c: Context, json: String) {
        if (level(c) < 1 || json.length > MAX_UI_CHARS) return
        try {
            val o = JSONObject(json)
            ui = o.toString()
            // The verbose part of level 2: one line per change, for `adb logcat -s MaglevDebug`.
            Log.i(TAG, "ui route=" + o.optString("route") + " sheets=" + o.optJSONArray("sheets") + " keyboard=" + o.optString("keyboard"))
        } catch (_: Exception) {
            Log.w(TAG, "ui state ignored")
        }
    }

    /**
     * Keeps the app settings JS reports (the settings store, browser prefs and tab prefs, plain values only) and tells a
     * waiting dump the state is complete. JS sends this last, after the screen state.
     */
    fun setAppSettings(c: Context, json: String) {
        if (level(c) >= 1 && json.length <= MAX_APP_SETTINGS_CHARS) {
            try {
                appSettings = JSONObject(json).toString()
            } catch (_: Exception) {
                Log.w(TAG, "app settings ignored")
            }
        }
        DebugActions.uiRefreshed()
    }

    /**
     * Lets chrome://inspect reach every WebView of the app (the browser tab, sign-in pages). Process wide. WebView
     * throws when this is toggled off the UI thread, and the module starts on the JS thread, so it is posted to the
     * main looper; a failure here must never take the app down.
     */
    fun install(c: Context) {
        if (!enabled(c)) return
        val turnOn = Runnable {
            try {
                WebView.setWebContentsDebuggingEnabled(true)
            } catch (e: Throwable) {
                Log.w(TAG, "WebView debugging not turned on: " + e.javaClass.simpleName)
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) turnOn.run() else Handler(Looper.getMainLooper()).post(turnOn)
    }

    /** Where adb reads the dump: /sdcard/Android/data/<package>/files/debug/state.json. */
    fun write(c: Context): File? {
        if (!enabled(c)) return null
        val dir = File(c.getExternalFilesDir(null) ?: return null, "debug")
        if (!dir.isDirectory && !dir.mkdirs()) return null
        val file = File(dir, "state.json")
        // The screen state would otherwise be as old as the last action or route change; ask the app for it now.
        DebugActions.refreshUi()
        val text = dump(c).toString(2)
        file.writeText(text, Charsets.UTF_8)
        Log.i(TAG, summary(text))
        return file
    }

    /** The text `dumpsys activity service` prints. */
    fun dumpText(c: Context): String = if (enabled(c)) dump(c).toString(2) else "debug hooks are off"

    private fun summary(text: String): String {
        val o = JSONObject(text)
        val t = o.optJSONObject("transfers")
        return "dump v=" + o.optString("version") +
            " torrents=" + (t?.optJSONArray("torrents")?.length() ?: 0) +
            " downloads=" + (t?.optJSONArray("downloads")?.length() ?: 0) +
            " queues=" + (o.optJSONObject("queues")?.optJSONArray("queues")?.length() ?: 0) +
            " found=" + (o.optJSONObject("browser")?.optJSONArray("found")?.length() ?: 0) +
            " notifications=" + (o.optJSONArray("notifications")?.length() ?: 0) +
            " file=state.json"
    }

    /**
     * The state as JSON. Never holds cookies, sign-in data, debrid keys or browsing history: the engine's settings go
     * through the debug log's redactor, found files are only the current tab's, and the whole text is cleaned again
     * (URL queries, saved keys) before it is written.
     */
    fun dump(c: Context): JSONObject {
        val out = JSONObject()
        out.put("version", versionText(c))
        out.put("android", "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")")
        out.put("time", System.currentTimeMillis())
        out.put("transfers", section { transfers() })
        out.put("queues", section { VideoWork.list(c) })
        out.put("boost", section { EngineHost.boostStatus() })
        out.put("network", section { EngineHost.networkState() })
        out.put("settings", section { settings() })
        if (level(c) >= 1) out.put("appSettings", section { appSettings?.let { JSONObject(it) } })
        out.put("browser", section { browser() })
        out.put("channels", section { channels(c) })
        out.put("notifications", section { notifications(c) })
        out.put("recentErrors", JSONArray(recentErrors()))
        if (level(c) >= 1) out.put("ui", section { ui?.let { JSONObject(it) } })
        // A saved debrid key is removed by its exact text too, wherever it ended up.
        val secrets = try {
            com.maglev.engine.debrid.DebridTokenStore.usableKeys(c).values
        } catch (_: Throwable) {
            emptyList<String>()
        }
        return JSONObject(DebugLogRedactor.redact(out.toString(), secrets))
    }

    /** One part failing must not lose the rest: it becomes {error}. */
    private fun section(block: () -> Any?): Any = try {
        val v = block()
        when (v) {
            null -> JSONObject.NULL
            is Map<*, *> -> JSONObject(Json.toJson(v))
            is List<*> -> JSONArray(Json.toJson(v))
            else -> v
        }
    } catch (e: Throwable) {
        JSONObject().put("error", e.javaClass.simpleName)
    }

    private fun versionText(c: Context): String {
        val info = c.packageManager.getPackageInfo(c.packageName, 0)
        @Suppress("DEPRECATION")
        val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        return "${info.versionName} ($code)"
    }

    /** Torrents and link downloads with the fields a check needs; the engine may not be up, then `engine` says so. */
    private fun transfers(): Map<String, Any?> {
        val list = EngineHost.listTorrents()
        if (list["ok"] != true) return mapOf("engine" to "unavailable", "code" to (list["code"] ?: list["error"]))
        fun rows(kind: String, v: Any?) = Json.list(v).map { t ->
            val err = t["error"] as? Map<*, *>
            linkedMapOf<String, Any?>(
                "id" to t["id"], "name" to t["name"], "kind" to (t["kind"] ?: kind), "state" to t["state"],
                "pausedBy" to (t["pausedBy"] ?: t["paused_by"]),
                "progressBytes" to (t["progressBytes"] ?: t["progress_bytes"]),
                "totalBytes" to (t["totalBytes"] ?: t["total_bytes"]),
                "downBps" to (t["downBps"] ?: t["down_bps"]),
                "upBps" to (t["upBps"] ?: t["up_bps"]),
                "errorCode" to err?.get("code"),
            )
        }
        return linkedMapOf(
            "engine" to "up",
            "torrents" to rows("torrent", list["torrents"]),
            "downloads" to rows("download", list["downloads"]),
        )
    }

    private fun settings(): Any? = DebugLogRedactor.redactConfig(Json.parseObject(NativeCore.nativeGetEffectiveConfig()))

    /** What the tab on screen has found. Addresses lose their queries; no referer, user agent or history. */
    private fun browser(): Map<String, Any?>? {
        val (page, items) = MaglevBrowserView.foundForDump() ?: return null
        return linkedMapOf(
            "pageUrl" to page,
            "found" to items.takeLast(MAX_FOUND).map {
                linkedMapOf(
                    "id" to it.id, "url" to it.url, "kind" to it.kind, "ext" to it.ext, "name" to it.name,
                    "size" to it.size, "source" to it.source, "stream" to it.stream,
                )
            },
        )
    }

    private fun channels(c: Context): List<Map<String, Any?>> {
        if (Build.VERSION.SDK_INT < 26) return emptyList()
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return nm.notificationChannels.map {
            mapOf("id" to it.id, "name" to it.name.toString(), "importance" to it.importance)
        }
    }

    private fun notifications(c: Context): List<Map<String, Any?>> {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return nm.activeNotifications.map {
            val x = it.notification
            mapOf(
                "id" to it.id,
                "channel" to (if (Build.VERSION.SDK_INT >= 26) x.channelId else null),
                "title" to x.extras.getCharSequence(android.app.Notification.EXTRA_TITLE)?.toString(),
                "text" to x.extras.getCharSequence(android.app.Notification.EXTRA_TEXT)?.toString(),
                "ongoing" to ((x.flags and android.app.Notification.FLAG_ONGOING_EVENT) != 0),
            )
        }
    }

    /** Warnings and errors this process logged lately, cleaned by the debug log's redactor. */
    private fun recentErrors(): List<String> =
        DebugLogRedactor.redact(DebugLog.logcat(MAX_ERROR_LINES, "W")).lines().filter { it.isNotBlank() }
}
