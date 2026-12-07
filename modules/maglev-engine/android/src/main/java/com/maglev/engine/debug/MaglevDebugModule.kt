package com.maglev.engine.debug

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The calls the debug hooks need, in a module of their own: MaglevEngineModule's definition is already at the JVM's
 * method size limit. Register it in modules/maglev-engine/expo-module.config.json.
 */
class MaglevDebugModule : Module() {
    private val context: Context?
        get() = appContext.reactContext?.applicationContext

    override fun definition() = ModuleDefinition {
        Name("MaglevDebug")

        // A debug action for the app (see DebugActions). JS listens only in pull request builds.
        // debugUiRefresh: a dump asks JS for the screen state as it is now.
        Events("debugAction", "debugUiRefresh")
        OnCreate {
            DebugActions.toApp = { body -> sendEvent("debugAction", body) }
            DebugActions.refreshApp = { sendEvent("debugUiRefresh", emptyMap<String, Any?>()) }
        }
        OnDestroy {
            DebugActions.toApp = null
            DebugActions.refreshApp = null
            DebugActions.appReady = false
        }

        // How much debugging this build carries (see PrDebugHooks.level): 0 in the released app. JS reads it once.
        Function("debugLevel") { context?.let { PrDebugHooks.level(it) } ?: 0 }

        // JS sends the screen state (on every change at level 2, when a dump asks at level 1); PrDebugHooks drops it at level 0.
        Function("setUiTrace") { json: String ->
            context?.let { PrDebugHooks.setUi(it, json) }
        }

        // JS sends its settings after a dump asked for the state; this also lets the waiting dump go on.
        Function("setAppSettings") { json: String ->
            context?.let { PrDebugHooks.setAppSettings(it, json) }
        }

        // JS says its action handler is listening, so a debug action is not sent into nothing.
        Function("debugActionsReady") { ready: Boolean ->
            DebugActions.appReady = ready && (context?.let { PrDebugHooks.enabled(it) } ?: false)
        }

        // JS's answer to an action: ok, an error text, and a JSON object as text. Ignored outside pull request builds.
        Function("debugActionDone") { id: String, ok: Boolean, error: String?, resultJson: String? ->
            context?.let { if (PrDebugHooks.enabled(it)) DebugActions.finishFromApp(it, id, ok, error, resultJson) }
        }
    }
}
