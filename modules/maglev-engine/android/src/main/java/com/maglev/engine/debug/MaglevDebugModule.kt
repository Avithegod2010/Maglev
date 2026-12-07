package com.maglev.engine.debug

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The two calls the debug trace needs, in a module of their own: MaglevEngineModule's definition is already at the
 * JVM's method size limit. Register it in modules/maglev-engine/expo-module.config.json.
 */
class MaglevDebugModule : Module() {
    private val context: Context?
        get() = appContext.reactContext?.applicationContext

    override fun definition() = ModuleDefinition {
        Name("MaglevDebug")

        // How much debugging this build carries (see PrDebugHooks.level): 0 in the released app. JS reads it once.
        Function("debugLevel") { context?.let { PrDebugHooks.level(it) } ?: 0 }

        // Level 2 only: JS sends the screen state, and PrDebugHooks drops it at any other level.
        Function("setUiTrace") { json: String ->
            context?.let { PrDebugHooks.setUi(it, json) }
        }
    }
}
