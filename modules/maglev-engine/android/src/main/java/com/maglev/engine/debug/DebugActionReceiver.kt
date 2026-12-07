package com.maglev.engine.debug

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * `adb shell am broadcast -a com.maglev.pr.DEBUG_ACTION -n com.maglev.pr/com.maglev.engine.debug.DebugActionReceiver --es action <name> --es args '<json>' --es id <id>`
 * runs one debug action and writes files/debug/action-<id>.json (see [DebugActions]). It has the same locks as the dump
 * receiver: declared only in pull request builds (plugins/withPrBuild.js), android:permission=DUMP so only the shell can
 * send it, and [PrDebugHooks.enabled] checked again here.
 */
class DebugActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != DebugActions.ACTION || !PrDebugHooks.enabled(context)) return
        // The work is off the main thread; the broadcast is held until the answer is written or the app has the action.
        val pending = goAsync()
        DebugActions.handle(
            context.applicationContext,
            intent.getStringExtra("action"),
            intent.getStringExtra("args"),
            intent.getStringExtra("id"),
        ) { pending.finish() }
    }
}
