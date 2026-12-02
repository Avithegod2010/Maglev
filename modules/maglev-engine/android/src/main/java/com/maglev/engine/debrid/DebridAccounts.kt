package com.maglev.engine.debrid

import android.content.Context
import com.maglev.engine.NativeCore

/**
 * Hands the saved keys to the Rust engine. Rust keeps them in memory only, so this runs at every start, app or headless
 * (the call sites are wired with the engine start in the next part). Calling it before the engine is initialised is fine:
 * Rust's registry is process-wide.
 */
object DebridAccounts {
    /** Sets each service's key in Rust: the saved one, or an empty string (forget) when there is none or it is marked bad. */
    fun handTokensToEngine(c: Context) {
        if (!NativeCore.loaded) return
        val keys = DebridTokenStore.usableKeys(c)
        for (s in DebridService.values()) {
            NativeCore.nativeSetDebridToken(s.wire, keys[s] ?: "")
        }
    }

    /** Saves a new key and gives it to Rust. False when the Keystore refused to store it. */
    fun connect(c: Context, service: DebridService, token: String): Boolean {
        if (!DebridTokenStore.save(c, service, token)) return false
        if (NativeCore.loaded) NativeCore.nativeSetDebridToken(service.wire, token.trim())
        return true
    }

    /** Forgets the key everywhere: the store, and Rust (which also cancels that service's jobs once jobs exist). */
    fun disconnect(c: Context, service: DebridService) {
        DebridTokenStore.forget(c, service)
        if (NativeCore.loaded) NativeCore.nativeSetDebridToken(service.wire, "")
    }
}
