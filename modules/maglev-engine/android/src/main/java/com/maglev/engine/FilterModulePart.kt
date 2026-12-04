package com.maglev.engine

import android.content.Context
import com.maglev.engine.browser.filters.FilterStore
import com.maglev.engine.lists.ListsUpdater
import com.maglev.engine.util.Json
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import kotlinx.coroutines.launch

/**
 * The browser filter lists' module functions (handbook/engine-boundary.md, "Browser filter lists"). They live here,
 * out of MaglevEngineModule.definition(), which is near the JVM's 64 KB method limit; definition() calls this once.
 * Every call resolves an envelope and never rejects.
 */
internal fun ModuleDefinitionBuilder.filterFunctions(context: () -> Context?) {

    // The lists switched on and the addresses added before 1.4. Saved at once, applied 500 ms after the last call.
    AsyncFunction("filtersConfigure") { config: Map<String, Any?>, promise: Promise ->
        val c = context()
        if (c == null) {
            promise.resolve(Json.failure("ENGINE_UNAVAILABLE", "Module is not attached"))
        } else {
            EngineHost.ioScope.launch {
                promise.resolve(
                    try {
                        val enabled = (config["enabled"] as? List<*>)?.filterIsInstance<String>() ?: emptyList()
                        val custom = LinkedHashMap<String, String>()
                        (config["custom"] as? List<*>)?.forEach { item ->
                            val m = item as? Map<*, *> ?: return@forEach
                            val id = m["id"] as? String
                            val url = m["url"] as? String
                            if (id != null && url != null && id.startsWith("custom-")) custom[id] = url
                        }
                        val catalog = LinkedHashMap<String, Pair<String, String>>()
                        (config["catalog"] as? List<*>)?.forEach { item ->
                            val m = item as? Map<*, *> ?: return@forEach
                            val id = m["id"] as? String
                            val url = m["url"] as? String
                            val format = m["format"] as? String
                            if (id != null && url != null && format != null) catalog[id] = url to format
                        }
                        val quiet = (config["quiet"] as? List<*>)?.filterIsInstance<String>() ?: emptyList()
                        FilterStore.configure(c, enabled, custom, catalog, quiet)
                        FilterStore.status()
                    } catch (t: Throwable) {
                        Json.failure("INTERNAL", t.message ?: "The filter lists call failed")
                    },
                )
            }
        }
    }

    AsyncFunction("filtersStatus") { promise: Promise ->
        val c = context()
        if (c == null) {
            promise.resolve(Json.failure("ENGINE_UNAVAILABLE", "Module is not attached"))
        } else {
            FilterStore.warm(c)
            promise.resolve(FilterStore.status())
        }
    }

    // Update now. Blocking for as long as the downloads and the compile take, so it runs on the IO pool.
    AsyncFunction("filtersUpdateNow") { promise: Promise ->
        val c = context()
        if (c == null) {
            promise.resolve(Json.failure("ENGINE_UNAVAILABLE", "Module is not attached"))
        } else {
            EngineHost.ioScope.launch {
                ListsUpdater.clearKilled(c)
                promise.resolve(
                    try {
                        FilterStore.update(c)
                    } catch (t: Throwable) {
                        Json.failure("INTERNAL", t.message ?: "The filter lists call failed")
                    },
                )
            }
        }
    }
}
