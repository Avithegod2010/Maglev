package com.maglev.engine.debug

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * `adb shell am broadcast -a com.maglev.pr.DEBUG_DUMP -n com.maglev.pr/com.maglev.engine.debug.DebugDumpReceiver`
 * writes the state to files/debug/state.json. Declared only in pull request builds (plugins/withPrBuild.js), with
 * android:permission=DUMP so only the shell can send it; [PrDebugHooks.enabled] is checked again as a second lock.
 */
class DebugDumpReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != "com.maglev.pr.DEBUG_DUMP" || !PrDebugHooks.enabled(context)) return
        // The dump asks the engine and reads logcat: keep it off the main thread, but hold the process until it is written.
        val pending = goAsync()
        Thread {
            try {
                val file = PrDebugHooks.write(context.applicationContext)
                if (file == null) Log.w("MaglevDebug", "dump could not be written")
            } catch (e: Throwable) {
                Log.w("MaglevDebug", "dump failed: " + e.javaClass.simpleName)
            } finally {
                pending.finish()
            }
        }.start()
    }
}
