package com.maglev.engine.debrid

import android.content.Context
import com.maglev.engine.EngineHost
import com.maglev.engine.NativeCore
import com.maglev.engine.storage.StorageManager
import com.maglev.engine.util.Json
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import kotlinx.coroutines.launch

/**
 * The module functions for debrid services. They live here, out of MaglevEngineModule.definition(), which is at the
 * JVM's 64 KB method limit; definition() calls this once.
 *
 * AsyncFunction DSL: https://docs.expo.dev/modules/module-api/#asyncfunction
 */
internal fun ModuleDefinitionBuilder.debridFunctions(context: () -> Context?) {
    /** Runs [block] off the serialized engine thread and resolves its answer camelized, like the module's `io`. */
    fun debrid(promise: Promise, block: (Context) -> Map<String, Any?>) {
        val c = context()
        if (c == null) {
            promise.resolve(Json.failure("ENGINE_UNAVAILABLE", "Module is not attached"))
            return
        }
        EngineHost.ioScope.launch {
            val result = try {
                block(c)
            } catch (t: Throwable) {
                Json.failure("INTERNAL", t.message ?: "Engine call failed")
            }
            promise.resolve(Json.camelize(result))
        }
    }

    /** [debrid] for a call about one service. An unknown service name is `INVALID_ARGUMENT`. */
    fun debridWith(promise: Promise, service: String, block: (Context, DebridService) -> Map<String, Any?>) {
        val s = DebridService.fromWire(service)
        if (s == null) {
            promise.resolve(Json.failure("INVALID_ARGUMENT", "Unknown debrid service"))
            return
        }
        debrid(promise) { c -> block(c, s) }
    }

    // Debrid services (TorBox, AllDebrid, Real-Debrid, Offcloud). Accounts, keys and sign-in run in Kotlin; checks, jobs and file choices go to
    // Rust. No answer holds a key. All of it is off the serialized engine thread: the calls reach a service over the net.
    AsyncFunction("debridAccounts") { promise: Promise ->
        debrid(promise) { c -> linkedMapOf("ok" to true, "accounts" to DebridAccounts.accounts(c)) }
    }
    AsyncFunction("debridConnectStart") { service: String, promise: Promise ->
        debridWith(promise, service) { _, s -> DebridAccounts.connectStart(s) }
    }
    AsyncFunction("debridConnectPoll") { service: String, promise: Promise ->
        debridWith(promise, service) { c, s -> DebridAccounts.connectPoll(c, s).also { EngineHost.pollNow() } }
    }
    AsyncFunction("debridConnectCancel") { service: String, promise: Promise ->
        debridWith(promise, service) { _, s -> DebridAccounts.connectCancel(s) }
    }
    AsyncFunction("debridSaveKey") { service: String, key: String, promise: Promise ->
        debridWith(promise, service) { c, s -> DebridAccounts.saveKey(c, s, key).also { EngineHost.pollNow() } }
    }
    AsyncFunction("debridDisconnect") { service: String, promise: Promise ->
        debridWith(promise, service) { c, s ->
            DebridAccounts.disconnect(c, s)
            EngineHost.pollNow()
            linkedMapOf("ok" to true)
        }
    }
    // `{ ok: true, account }` even when the service refused the key (the entry then says `sign_in`); only a call that
    // could not ask (no network, service down) is an error.
    AsyncFunction("debridRefreshAccount") { service: String, promise: Promise ->
        debridWith(promise, service) { c, s ->
            val res = DebridAccounts.refreshAccount(c, s)
            if (res["ok"] == true || res["code"] == "DEBRID_SIGN_IN") {
                val account = DebridAccounts.accounts(c).first { it["service"] == s.wire }
                linkedMapOf("ok" to true, "account" to account)
            } else {
                res
            }
        }
    }
    AsyncFunction("debridCheck") { service: String, source: String, promise: Promise ->
        debridWith(promise, service) { _, s -> EngineHost.call { NativeCore.nativeDebridCheck(s.wire, source) } }
    }
    AsyncFunction("addDebridTorrent") { source: String, options: Map<String, Any?>?, promise: Promise ->
        debrid(promise) { c ->
            val opts = LinkedHashMap(Json.snakeify(options ?: emptyMap<String, Any?>()) as Map<String, Any?>)
            if (DebridService.fromWire(opts["service"] as? String ?: "") == null) {
                return@debrid Json.failure("INVALID_ARGUMENT", "Unknown debrid service")
            }
            if (opts["folder"] == null) opts["folder"] = StorageManager.activeTarget(c).path
            EngineHost.call { NativeCore.nativeAddDebridTorrent(source, Json.toJson(opts)) }.also { EngineHost.pollNow() }
        }
    }
    AsyncFunction("debridJobAction") { id: String, action: String, promise: Promise ->
        debrid(promise) { _ -> EngineHost.call { NativeCore.nativeDebridJobAction(id, action) }.also { EngineHost.pollNow() } }
    }
    // `filesJson` is `"all"` or a JSON list of file keys.
    AsyncFunction("debridChooseFiles") { id: String, filesJson: String, promise: Promise ->
        debrid(promise) { _ -> EngineHost.call { NativeCore.nativeDebridChooseFiles(id, filesJson) }.also { EngineHost.pollNow() } }
    }
    AsyncFunction("debridToTorrent") { id: String, promise: Promise ->
        debrid(promise) { _ -> EngineHost.call { NativeCore.nativeDebridToTorrent(id) }.also { EngineHost.pollNow() } }
    }
    AsyncFunction("debridRefreshLink") { id: String, promise: Promise ->
        debrid(promise) { _ -> EngineHost.call { NativeCore.nativeDebridRefreshLink(id) }.also { EngineHost.pollNow() } }
    }
}
