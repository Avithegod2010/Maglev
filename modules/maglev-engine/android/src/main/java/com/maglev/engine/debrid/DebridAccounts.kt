package com.maglev.engine.debrid

import android.content.Context
import android.util.Log
import com.maglev.engine.NativeCore
import com.maglev.engine.util.Json
import org.json.JSONObject

/**
 * Everything Kotlin does for a debrid account: stores the key, hands it to the Rust engine, and runs sign-in through Rust.
 *
 * Rust keeps keys in memory only, so [handTokensToEngine] runs at every start, app or headless (`EngineHost.startEngine`
 * calls it right after `nativeInit`). Calling it before the engine is initialised is fine: Rust's registry is process-wide.
 * Answers are raw snake_case maps like the rest of the engine's; the bridge camelizes them. No answer holds a key.
 */
object DebridAccounts {
    /**
     * Gives Rust each saved key that is not marked bad. A service with no usable key gets nothing: an empty key would
     * cancel its jobs, and a job that waits for "Sign in again" must keep waiting. Forgetting is [disconnect]'s job.
     */
    fun handTokensToEngine(c: Context) {
        if (!NativeCore.loaded) return
        for (s in DebridService.values()) {
            if (!DebridTokenStore.hasKey(c, s) || DebridTokenStore.isBad(c, s)) continue
            // A Keystore that fails for a moment gets a second try. A key that can never open is marked bad, so the app
            // says "Sign in again"; it is not deleted, and Rust moves the service's jobs to the same question.
            var read = DebridTokenStore.read(c, s)
            if (read is DebridTokenStore.Read.Later) {
                Thread.sleep(300)
                read = DebridTokenStore.read(c, s)
            }
            when (read) {
                is DebridTokenStore.Read.Key -> NativeCore.nativeSetDebridToken(s.wire, read.plain)
                DebridTokenStore.Read.Dead -> DebridTokenStore.setBad(c, s, true)
                else -> Log.w(TAG, "the Keystore did not open the ${s.wire} key; it will be tried again at the next start")
            }
        }
    }

    /** Saves a new key and gives it to Rust. False when the Keystore refused to store it. */
    fun connect(c: Context, service: DebridService, token: String): Boolean {
        if (!DebridTokenStore.save(c, service, token)) return false
        if (NativeCore.loaded) NativeCore.nativeSetDebridToken(service.wire, token.trim())
        return true
    }

    /**
     * Forgets the key everywhere: the store, and Rust, which ends the service's jobs but keeps their unfinished files and
     * records what stays on the service. The app asks the user about those before it calls this.
     */
    fun disconnect(c: Context, service: DebridService) {
        DebridTokenStore.forget(c, service)
        if (NativeCore.loaded) NativeCore.nativeSetDebridToken(service.wire, "")
    }

    private const val TAG = "DebridAccounts"

    private fun call(block: () -> String): Map<String, Any?> = try {
        Json.parseObject(block())
    } catch (t: Throwable) {
        Log.w(TAG, "native call failed", t)
        Json.failure("INTERNAL", "Engine call failed")
    }

    private fun isOk(m: Map<String, Any?>) = m["ok"] == true

    private val ACCOUNT_FIELDS = listOf("account_id", "name", "plan", "premium_until", "is_trial")

    /** The non-secret part of an account answer, kept so the Settings page can show it without a call. */
    private fun rememberAccount(c: Context, service: DebridService, res: Map<String, Any?>) {
        val o = JSONObject()
        for (k in ACCOUNT_FIELDS) if (res.containsKey(k)) o.put(k, res[k] ?: JSONObject.NULL)
        DebridTokenStore.saveAccount(c, service, o.toString())
    }

    /** `debridAccounts()`: one entry per service, from what Kotlin saved. */
    fun accounts(c: Context): List<Map<String, Any?>> = DebridService.values().map { s ->
        val connected = DebridTokenStore.hasKey(c, s)
        val cached = DebridTokenStore.account(c, s)?.let { Json.parseObject(it) } ?: emptyMap()
        linkedMapOf<String, Any?>(
            "service" to s.wire,
            "connected" to connected,
            "state" to if (connected && DebridTokenStore.isBad(c, s)) "sign_in" else "ok",
            "name" to (if (connected) cached["name"] else null),
            "plan" to (if (connected) cached["plan"] ?: "unknown" else "unknown"),
            "premium_until" to (if (connected) cached["premium_until"] else null),
            "is_trial" to (connected && cached["is_trial"] == true),
        )
    }

    /** Device code (TorBox, Real-Debrid) or PIN (AllDebrid); Offcloud has none. Answers `{user_code, verify_url, expires_in_sec, interval_sec}`. */
    fun connectStart(service: DebridService): Map<String, Any?> = call { NativeCore.nativeDebridSignInStart(service.wire) }

    /**
     * One poll. When the user approved, the key from Rust is saved and given back to Rust; the answer holds only the
     * state and the account's name.
     */
    fun connectPoll(c: Context, service: DebridService): Map<String, Any?> {
        val res = call { NativeCore.nativeDebridSignInPoll(service.wire) }
        if (!isOk(res)) return res
        if (res["state"] != "connected") return linkedMapOf("ok" to true, "state" to res["state"])
        val key = res["key"] as? String ?: return Json.failure("DEBRID_UNKNOWN", "The service didn't send a key")
        if (!connect(c, service, key)) return Json.failure("INTERNAL", "Maglev couldn't keep the key safe on this phone")
        rememberAccount(c, service, res)
        return linkedMapOf("ok" to true, "state" to "connected", "name" to res["name"])
    }

    fun connectCancel(service: DebridService): Map<String, Any?> = call { NativeCore.nativeDebridSignInCancel(service.wire) }

    /** A pasted key: Rust asks the service first, and the key is kept only when it works. Answers `{name}` or `DEBRID_SIGN_IN`. */
    fun saveKey(c: Context, service: DebridService, key: String): Map<String, Any?> {
        val res = call { NativeCore.nativeDebridCheckKey(service.wire, key.trim()) }
        if (!isOk(res)) return res
        if (!connect(c, service, key)) return Json.failure("INTERNAL", "Maglev couldn't keep the key safe on this phone")
        rememberAccount(c, service, res)
        return linkedMapOf("ok" to true, "name" to res["name"])
    }

    /** Asks the service about the saved key. A refused key is marked bad here, so the Settings page says "Sign in again". */
    fun refreshAccount(c: Context, service: DebridService): Map<String, Any?> {
        if (!DebridTokenStore.hasKey(c, service)) return linkedMapOf("ok" to true)
        val res = call { NativeCore.nativeDebridAccount(service.wire) }
        when {
            isOk(res) -> rememberAccount(c, service, res)
            res["code"] == "DEBRID_SIGN_IN" -> DebridTokenStore.setBad(c, service, true)
        }
        return res
    }

    /**
     * The snapshot's `debrid_accounts`: a service Rust says is signed out gets the bad mark, so a restart does not hand
     * the refused key back. Runs on every poll; the mark is written only when it changes.
     */
    fun syncBadMarks(c: Context, listAnswer: Map<String, Any?>) {
        for (a in Json.list(listAnswer["debrid_accounts"])) {
            val s = (a["service"] as? String)?.let { DebridService.fromWire(it) } ?: continue
            if (a["state"] == "sign_in" && !DebridTokenStore.isBad(c, s)) DebridTokenStore.setBad(c, s, true)
            (a["plan"] as? String)?.let { keepPlan(c, s, it) }
        }
    }

    /**
     * Rust re-reads the plan after a plan-type refusal (a paid plan that ran out, a Free one that was upgraded). The
     * saved copy follows, so the screens gate on the plan the service last reported. Written only when it changes.
     */
    private fun keepPlan(c: Context, service: DebridService, plan: String) {
        if (!DebridTokenStore.hasKey(c, service)) return
        val saved = DebridTokenStore.account(c, service)?.let { Json.parseObject(it) } ?: return
        if (saved["plan"] == plan) return
        val o = JSONObject()
        for (k in ACCOUNT_FIELDS) if (saved.containsKey(k)) o.put(k, saved[k] ?: JSONObject.NULL)
        o.put("plan", plan)
        DebridTokenStore.saveAccount(c, service, o.toString())
    }
}
