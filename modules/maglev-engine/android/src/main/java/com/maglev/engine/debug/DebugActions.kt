package com.maglev.engine.debug

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.util.Log
import com.maglev.engine.DebugLogRedactor
import com.maglev.engine.EngineHost
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/**
 * The doing half of the pull request build's debug hooks (the dump is the reading half). One action per broadcast;
 * its answer is files/debug/action-<id>.json: {id, action, status, ok, error?, result?, at}. status is "running" while an
 * action waits for the app and "done" once ok is known. A caller polls that file, or runs a dump.
 *
 * Actions that need nothing from the screen run here. The rest are events to the JS app ([MaglevDebugModule]), which runs
 * them with the functions its screens call and reports back through [finishFromApp]. When the app is not up the answer
 * says so; nothing here fails silently. Results pass through the dump's redactor, and no action signs in or returns
 * cookies, tokens or history.
 */
object DebugActions {
    const val ACTION = "com.maglev.pr.DEBUG_ACTION"
    private const val TAG = "MaglevDebugAction"
    private const val MAX_ARGS_CHARS = 8000
    private const val MAX_RESULT_CHARS = 30000
    private const val APP_WAIT_SECS = 120L
    private const val MAX_SHARE_CHARS = 4000

    /** How long an app action waits for Maglev to come to the front before it answers app_not_ready. */
    private const val FRONT_WAIT_MS = 2500L

    /** How long a dump waits for the app to send a fresh screen state before it writes what it has. */
    private const val UI_REFRESH_WAIT_MS = 1500L
    private val ID_OK = Regex("[A-Za-z0-9_.-]{1,48}")

    /** One catalog line: what an action is called, its arguments, and whether it runs here or in the app. */
    private class Entry(val name: String, val args: String, val runsIn: String, val about: String)

    /** The JS handlers in utils/debug/debugActions.ts must name exactly the "app" entries (scripts/test-debug-log.js checks). */
    private val catalog = listOf(
        Entry("open", "route (a path like /settings/network), params? {k:v}; or link (a maglev:// link)", "app", "Go to a screen through the router and answer with the route it landed on. Fails with unknown_route for a path no screen has, and with redirected when the app sent you elsewhere (onboarding, for one); the landed route is in result."),
        Entry("add_link", "url, quality? (a height like 720, or audio), parts? (1, 2, 4, 8, 16 or 32), folder? (a path), start? (default true)", "app", "Add a link through the Add a link screen: read it, set the options, press Start."),
        Entry("add_links", "urls [..], review? (stop at the review list), quality?, paused?", "app", "Add several links through Add multiple links and its review list."),
        Entry("add_torrent", "source (magnet, .torrent link or file path), start? (default true), anyway? (press Add anyway when the screen offers it, for a duplicate or a magnet with no metadata yet)", "app", "Open Add torrent with the source and press its start button. A torrent the app starts by itself (Add without asking) counts as started."),
        Entry("share_text", "text", "native", "Send text to Maglev's share entry, as a share from another app does."),
        Entry("set_setting", "key (a dotted path in the settings store, like appearance.theme; browser.<pref> for a browser pref like browser.privateBrowsing; tabs.<tab> for a tab, like tabs.browse), value", "app", "Change one setting that exists in the settings, browser prefs or tab prefs; unknown keys are refused. The dump's appSettings section shows the current values."),
        Entry("transfer", "id (from the dump), op (pause|resume|remove|remove_keep_files|retry)", "app", "Act on one torrent or link download the way its row does."),
        Entry("undo", "none", "app", "Press the Undo on the notice or bar that offers it. Waits up to 3 s for it to show, so it can follow add_links at once."),
        Entry("stop_maglev", "none", "native", "Settings > Stop Maglev, without the dialog."),
        Entry("sheet", "button (the label of a button on the open sheet or dialog)", "app", "Press a named button of the sheet or dialog that is open now."),
        Entry("press", "button (a label: the visible text or the accessibility label of a button, icon button, switch row, tab or settings row; the whole label, or a prefix that only one control has)", "app", "Press a named control as a tap would. A switch row is toggled and the answer says what it was. A label that is not found, or a prefix that fits several, fails and lists what is pressable."),
        Entry("back", "none", "app", "Go back one screen."),
        Entry("list_actions", "none", "native", "This list."),
    )

    private val running = ConcurrentHashMap<String, Pending>()
    private val worker = Executors.newCachedThreadPool { r -> Thread(r, "MaglevDebugAction").apply { isDaemon = true } }
    private val timers = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "MaglevDebugActionTimer").apply { isDaemon = true } }

    private class Pending(val action: String, val timeout: ScheduledFuture<*>)

    /** The app side, set by [MaglevDebugModule] while it lives; null when JS is not up. */
    @Volatile
    var toApp: ((Map<String, Any?>) -> Unit)? = null

    /** Asks JS for a fresh screen state (a dump calls it), set by [MaglevDebugModule] like [toApp]. */
    @Volatile
    var refreshApp: (() -> Unit)? = null

    /** True once the JS handler is listening. Reset when the module goes away. */
    @Volatile
    var appReady = false

    @Volatile
    private var refreshLatch: CountDownLatch? = null

    /**
     * Asks the app for its screen state and waits a moment for it, so a dump shows the screen as it is now and not as it
     * was at the last action. Gives up quietly: the dump then carries the state the app sent last. Never on the main thread.
     */
    fun refreshUi() {
        val ask = refreshApp ?: return
        if (!appReady) return
        val latch = CountDownLatch(1)
        refreshLatch = latch
        try {
            ask()
            latch.await(UI_REFRESH_WAIT_MS, TimeUnit.MILLISECONDS)
        } catch (_: Throwable) {
            // A dump must not fail because the app did not answer.
        } finally {
            if (refreshLatch === latch) refreshLatch = null
        }
    }

    /** The app has sent its last part of a fresh state. */
    fun uiRefreshed() {
        refreshLatch?.countDown()
    }

    /**
     * True when Maglev has a screen the user can see (foreground or visible). A background process still runs its
     * engine service, but its JS side is throttled and an action sent to it would hang until the timeout.
     */
    private fun inFront(c: Context): Boolean = try {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
            info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
    } catch (_: Throwable) {
        true
    }

    /**
     * Called by the receiver on the main thread. Everything runs on a worker (an answer file is written, and the saved
     * debrid keys are read to clean it), and [done] tells the receiver it may let go of the broadcast. Never throws.
     */
    fun handle(c: Context, action: String?, argsText: String?, idText: String?, done: () -> Unit) {
        worker.execute {
            try {
                handleNow(c, action, argsText, idText)
            } finally {
                done()
            }
        }
    }

    private fun handleNow(c: Context, action: String?, argsText: String?, idText: String?) {
        val id = if (idText != null && ID_OK.matches(idText)) idText else "a" + System.currentTimeMillis()
        val name = action?.trim().orEmpty()
        try {
            if (idText != null && id != idText) return finish(c, id, name, false, "bad_id: use 1-48 letters, digits, . _ -", null)
            val entry = catalog.firstOrNull { it.name == name }
                ?: return finish(c, id, name, false, "unknown_action: " + (if (name.isEmpty()) "none given (--es action <name>)" else name) + ". Run list_actions.", null)
            if ((argsText?.length ?: 0) > MAX_ARGS_CHARS) return finish(c, id, name, false, "bad_args: more than $MAX_ARGS_CHARS characters", null)
            val args = try {
                if (argsText.isNullOrBlank()) JSONObject() else JSONObject(argsText)
            } catch (_: Exception) {
                return finish(c, id, name, false, "bad_args: --es args must be a JSON object", null)
            }
            File(dir(c), "action-$id.json").delete()
            Log.i(TAG, "run id=$id action=$name runs=" + entry.runsIn)
            if (entry.runsIn == "native") {
                runNative(c, id, name, args)
            } else {
                sendToApp(c, id, name, args)
            }
        } catch (e: Throwable) {
            finish(c, id, name, false, "internal: " + e.javaClass.simpleName, null)
        }
    }

    private fun sendToApp(c: Context, id: String, name: String, args: JSONObject) {
        val send = toApp
        if (send == null || !appReady) {
            return finish(c, id, name, false, "app_not_ready: the Maglev app is not running or its screens have not started; open the app and send it again", null)
        }
        // A cold start or a screen that has just come up needs a moment; after that a background app answers at once, not in 120 s.
        val frontBy = System.currentTimeMillis() + FRONT_WAIT_MS
        while (!inFront(c) && System.currentTimeMillis() < frontBy) Thread.sleep(100)
        if (!inFront(c)) {
            return finish(c, id, name, false, "app_not_ready: Maglev is in the background or the screen is off; bring it to the front (adb shell monkey -p " + c.packageName + " -c android.intent.category.LAUNCHER 1) and send it again", null)
        }
        val timeout = timers.schedule(Runnable {
            if (running.remove(id) != null) finish(c, id, name, false, "app_no_answer: the app did not answer in $APP_WAIT_SECS s", null)
        }, APP_WAIT_SECS, TimeUnit.SECONDS)
        running[id] = Pending(name, timeout)
        write(c, id, name, "running", null, null, null)
        try {
            send(mapOf("id" to id, "action" to name, "args" to args.toString()))
        } catch (e: Throwable) {
            running.remove(id)?.timeout?.cancel(false)
            finish(c, id, name, false, "app_send_failed: " + e.javaClass.simpleName, null)
        }
    }

    /** The app's answer to an action it was sent. An id nobody waits for is ignored. */
    fun finishFromApp(c: Context, id: String, ok: Boolean, error: String?, resultJson: String?) {
        val p = running.remove(id) ?: return
        p.timeout.cancel(false)
        val result = try {
            if (resultJson.isNullOrBlank()) null else JSONObject(resultJson)
        } catch (_: Exception) {
            null
        }
        finish(c, id, p.action, ok, error, result)
    }

    private fun runNative(c: Context, id: String, name: String, args: JSONObject) {
        try {
            when (name) {
                "list_actions" -> finish(c, id, name, true, null, JSONObject().put("actions", JSONArray().also { list ->
                    catalog.forEach { list.put(JSONObject().put("name", it.name).put("args", it.args).put("runsIn", it.runsIn).put("about", it.about)) }
                }))
                "share_text" -> shareText(c, id, name, args)
                "stop_maglev" -> {
                    // The stop ends the process, so the answer is written first.
                    val was = EngineHost.isRunning()
                    finish(c, id, name, true, null, JSONObject().put("engineWasRunning", was))
                    EngineHost.shutdownFromNotification()
                }
                else -> finish(c, id, name, false, "unknown_action: $name", null)
            }
        } catch (e: Throwable) {
            finish(c, id, name, false, "internal: " + e.javaClass.simpleName, null)
        }
    }

    /** The intent a share from another app sends, aimed at the share card's activity. */
    private fun shareText(c: Context, id: String, name: String, args: JSONObject) {
        val text = args.optString("text", "")
        if (text.isBlank()) return finish(c, id, name, false, "bad_args: text is required", null)
        if (text.length > MAX_SHARE_CHARS) return finish(c, id, name, false, "bad_args: text is longer than $MAX_SHARE_CHARS characters", null)
        val intent = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, text)
            .setClassName(c.packageName, "com.maglev.engine.share.QuickShareActivity")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            c.startActivity(intent)
            finish(c, id, name, true, null, JSONObject().put("sent", true))
        } catch (e: Exception) {
            // Android 10+ can refuse to start a screen from the background; the answer says so.
            finish(c, id, name, false, "start_blocked: " + e.javaClass.simpleName + ". Bring Maglev to the front and send it again.", null)
        }
    }

    private fun finish(c: Context, id: String, name: String, ok: Boolean, error: String?, result: JSONObject?) {
        write(c, id, name, "done", ok, error, result)
    }

    private fun dir(c: Context): File {
        val d = File(c.getExternalFilesDir(null) ?: c.filesDir, "debug")
        if (!d.isDirectory) d.mkdirs()
        return d
    }

    /** Writes through a temporary file, so a caller polling the answer never reads half of it. */
    private fun write(c: Context, id: String, name: String, status: String, ok: Boolean?, error: String?, result: JSONObject?) {
        try {
            val o = JSONObject().put("id", id).put("action", name).put("status", status).put("at", System.currentTimeMillis())
            if (ok != null) o.put("ok", ok)
            if (error != null) o.put("error", error)
            if (result != null) o.put("result", result)
            // Cleaned the way the dump is: addresses lose their queries, keys and cookies are removed.
            val secrets = try {
                com.maglev.engine.debrid.DebridTokenStore.usableKeys(c).values
            } catch (_: Throwable) {
                emptyList<String>()
            }
            var text = DebugLogRedactor.redact(o.toString(2), secrets)
            if (text.length > MAX_RESULT_CHARS) {
                text = JSONObject().put("id", id).put("action", name).put("status", status).put("ok", false).put("at", System.currentTimeMillis())
                    .put("error", "result_too_big: more than $MAX_RESULT_CHARS characters").toString(2)
            }
            val d = dir(c)
            val tmp = File(d, "action-$id.tmp")
            tmp.writeText(text, Charsets.UTF_8)
            if (!tmp.renameTo(File(d, "action-$id.json"))) Log.w(TAG, "answer for $id could not be moved into place")
            Log.i(TAG, "id=$id action=$name status=$status" + (if (ok != null) " ok=$ok" else "") + (if (error != null) " error=" + error.take(80) else ""))
        } catch (e: Throwable) {
            Log.w(TAG, "answer for $id could not be written: " + e.javaClass.simpleName)
        }
    }
}
