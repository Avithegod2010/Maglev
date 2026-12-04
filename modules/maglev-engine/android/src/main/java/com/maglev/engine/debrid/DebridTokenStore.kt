package com.maglev.engine.debrid

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.InvalidKeyException
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The debrid services Maglev can sign in to. [wire] is the name Rust and the bridge use; [label] is the name people see.
 * Only TorBox has been tried on a real account; the app marks the others Experimental.
 */
enum class DebridService(val wire: String, val label: String) {
    TORBOX("torbox", "TorBox"),
    ALLDEBRID("alldebrid", "AllDebrid"),
    REALDEBRID("realdebrid", "Real-Debrid"),
    OFFCLOUD("offcloud", "Offcloud");

    companion object {
        fun fromWire(s: String): DebridService? = values().firstOrNull { it.wire == s }
    }
}

/**
 * Where the API keys live.
 *
 * Each key is encrypted with an AES-GCM key that never leaves the Android Keystore (alias [ALIAS]); the ciphertext sits in
 * the private SharedPreferences file [PREFS], which `plugins/withBackupRules.js` keeps out of Android backup. A restore onto
 * another phone brings no Keystore key, so a ciphertext that can't be opened for good is marked bad and the service asks
 * the user to sign in again. A key is never deleted behind the user's back, and reading it never changes the store.
 *
 * Not `androidx.security:security-crypto` (deprecated) and not `expo-secure-store`: a headless start has no JS to read it.
 * Rust holds the keys in memory only; [DebridAccounts.handTokensToEngine] hands them over at every start.
 *
 * The bad-key mark sits beside the key. It says "the service refused this key": the app shows "Sign in again" and the engine
 * is not given the key.
 */
object DebridTokenStore {
    private const val ALIAS = "maglev_debrid"
    private const val PREFS = "maglev_debrid"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
    private const val KEY_PREFIX = "key_"
    private const val BAD_PREFIX = "bad_"
    private const val ACCOUNT_PREFIX = "acct_"

    private val lock = Any()

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun secretKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    /** iv (12 bytes) followed by the ciphertext, base64 without wrapping. */
    internal fun pack(iv: ByteArray, ciphertext: ByteArray): String =
        Base64.encodeToString(iv + ciphertext, Base64.NO_WRAP)

    private fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        return pack(cipher.iv, cipher.doFinal(plain.toByteArray(Charsets.UTF_8)))
    }

    /** What opening a saved key came to. */
    sealed class Read {
        data class Key(val plain: String) : Read()

        /** Nothing can open this ciphertext any more (the Keystore key is gone or changed, or the bytes are damaged). */
        object Dead : Read()

        /** The Keystore failed for now (after boot, an OEM hiccup). The key may open next time. */
        object Later : Read()
    }

    private fun decrypt(packed: String): Read {
        val raw = try { Base64.decode(packed, Base64.NO_WRAP) } catch (_: IllegalArgumentException) { return Read.Dead }
        if (raw.size <= 12) return Read.Dead
        return try {
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(GCM_TAG_BITS, raw, 0, 12))
            Read.Key(String(cipher.doFinal(raw, 12, raw.size - 12), Charsets.UTF_8))
        } catch (_: AEADBadTagException) {
            Read.Dead
        } catch (_: InvalidKeyException) {
            // Includes KeyPermanentlyInvalidatedException.
            Read.Dead
        } catch (_: Exception) {
            Read.Later
        }
    }

    /** Saves [token] (trimmed) for [service] and clears the bad mark. False when the Keystore refused; nothing is stored then. */
    fun save(c: Context, service: DebridService, token: String): Boolean = synchronized(lock) {
        val t = token.trim()
        if (t.isEmpty()) return false
        val packed = try { encrypt(t) } catch (_: Exception) { return false }
        prefs(c).edit().putString(KEY_PREFIX + service.wire, packed).remove(BAD_PREFIX + service.wire).apply()
        true
    }

    /** Opens the saved key. Changes nothing: the debug-log export reads keys through here too. */
    fun read(c: Context, service: DebridService): Read? = synchronized(lock) {
        val packed = prefs(c).getString(KEY_PREFIX + service.wire, null) ?: return null
        decrypt(packed)
    }

    /** The saved key, or null when none is saved or it can't be opened right now. Never changes the store. */
    fun get(c: Context, service: DebridService): String? = (read(c, service) as? Read.Key)?.plain

    fun forget(c: Context, service: DebridService) = synchronized(lock) { forgetLocked(c, service) }

    private fun forgetLocked(c: Context, service: DebridService) {
        prefs(c).edit().remove(KEY_PREFIX + service.wire).remove(BAD_PREFIX + service.wire)
            .remove(ACCOUNT_PREFIX + service.wire).apply()
    }

    /** What the service last said about the account (name, plan, end date): never the key. JSON text. */
    fun saveAccount(c: Context, service: DebridService, json: String) = synchronized(lock) {
        prefs(c).edit().putString(ACCOUNT_PREFIX + service.wire, json).apply()
    }

    fun account(c: Context, service: DebridService): String? = prefs(c).getString(ACCOUNT_PREFIX + service.wire, null)

    fun hasKey(c: Context, service: DebridService): Boolean =
        prefs(c).getString(KEY_PREFIX + service.wire, null) != null

    fun setBad(c: Context, service: DebridService, bad: Boolean) = synchronized(lock) {
        prefs(c).edit().apply { if (bad) putBoolean(BAD_PREFIX + service.wire, true) else remove(BAD_PREFIX + service.wire) }.apply()
    }

    fun isBad(c: Context, service: DebridService): Boolean = prefs(c).getBoolean(BAD_PREFIX + service.wire, false)

    /** Every key that opens and isn't marked bad, by service. For the log redactor and the engine hand-over. Read only. */
    fun usableKeys(c: Context): Map<DebridService, String> {
        val out = linkedMapOf<DebridService, String>()
        for (s in DebridService.values()) {
            if (isBad(c, s)) continue
            get(c, s)?.let { out[s] = it }
        }
        return out
    }
}
