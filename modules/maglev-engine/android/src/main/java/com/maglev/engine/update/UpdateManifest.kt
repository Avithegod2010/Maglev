package com.maglev.engine.update

import android.util.Base64
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import org.json.JSONArray
import org.json.JSONObject

/**
 * One release's `maglev-update.json`, read only after its signature checks out with a pinned update key.
 *
 * The file:
 * ```
 * { "schema": 1, "tag": "v1.3", "versionName": "1.3", "versionCode": 10300, "publishedAt": "…",
 *   "minSdk": 24, "requiresFromVersionCode": 0,
 *   "assets": [ { "abi": "arm64-v8a", "name": "Maglev-v1.3-arm64-v8a.apk", "versionCode": 103004,
 *                 "sha256": "<64 hex>", "size": 41943040 }, … ],
 *   "pulled": [ { "versionCode": 10201, "tag": "v1.2.1" } ] }
 * ```
 * `versionCode` at the top is the base code (major × 10,000 + minor × 100 + patch); each asset's is the APK's own,
 * base × 10 + ABI digit. `requiresFromVersionCode` is a base code too. `pulled` lists every release ever pulled and
 * only grows.
 *
 * This parser ships in the stepping stone and can never change on the phones that run it, so the format only ever
 * grows: `schema` stays 1 for good (a file with any other value is skipped), new fields are ignored, and an asset or
 * pulled entry this version can't read is skipped on its own, never the whole file. The release workflow checks every
 * new manifest against the same rules (scripts/lib/stone-manifest.js).
 *
 * [parse] never throws. A file this version can't read gives null, so the picker skips that release and reads the next.
 */
object UpdateManifest {
    const val SCHEMA = 1
    const val FILE = "maglev-update.json"
    const val SIG_FILE = "maglev-update.json.sig"
    /** The manifest is a few kilobytes; anything far larger is not one. */
    const val MAX_BYTES = 256 * 1024
    const val MAX_SIG_BYTES = 4 * 1024
    /** GitHub refuses release files of 2 GiB or more, so a manifest that says more is wrong. */
    const val MAX_APK_BYTES = 2L * 1024 * 1024 * 1024
    /** Google Play's cap on versionCode; every store we use stays under it. */
    private const val MAX_VERSION_CODE = 2_100_000_000L
    private val SHA_RE = Regex("^[0-9a-f]{64}$")
    private val NAME_RE = Regex("^[A-Za-z0-9._+-]{1,200}$")

    class Asset(val abi: String, val name: String, val versionCode: Long, val sha256: String, val size: Long)

    class Pulled(val versionCode: Long, val tag: String)

    class Manifest(
        val tag: String,
        val versionName: String,
        /** Base code. */
        val versionCode: Long,
        val minSdk: Int,
        /** Base code. */
        val requiresFromVersionCode: Long,
        val assets: List<Asset>,
        val pulled: List<Pulled>,
    )

    /**
     * True when [sigB64] is a `SHA256withECDSA` signature of exactly [bytes] under one of [keys] (base64 SPKI).
     * Never throws.
     */
    fun verify(bytes: ByteArray, sigB64: String, keys: List<String>): Boolean {
        val sig = try { Base64.decode(sigB64.trim(), Base64.DEFAULT) } catch (_: Throwable) { return false }
        if (sig.isEmpty()) return false
        return keys.any { k ->
            try {
                val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.decode(k, Base64.DEFAULT)))
                val v = Signature.getInstance("SHA256withECDSA")
                v.initVerify(key)
                v.update(bytes)
                v.verify(sig)
            } catch (_: Throwable) {
                false
            }
        }
    }

    /** A whole number in a JSON field, or null for anything else (strings, fractions, out of range). */
    private fun whole(o: JSONObject, key: String, min: Long, max: Long): Long? {
        val v = o.opt(key) as? Number ?: return null
        val d = v.toDouble()
        if (d != Math.floor(d) || d.isInfinite()) return null
        val l = v.toLong()
        return if (l in min..max) l else null
    }

    private fun text(o: JSONObject, key: String): String? = (o.opt(key) as? String)?.takeIf { it.isNotEmpty() && it.length <= 200 }

    /** The verified bytes as a [Manifest], or null when the file isn't one this version can read. Never throws. */
    fun parse(bytes: ByteArray): Manifest? = try {
        parseOrNull(JSONObject(String(bytes, Charsets.UTF_8)))
    } catch (_: Throwable) {
        null
    }

    private fun parseOrNull(o: JSONObject): Manifest? {
        if (whole(o, "schema", 0, Int.MAX_VALUE.toLong()) != SCHEMA.toLong()) return null
        val tag = text(o, "tag") ?: return null
        val versionName = text(o, "versionName") ?: return null
        val base = whole(o, "versionCode", 1, MAX_VERSION_CODE / 10) ?: return null
        val minSdk = whole(o, "minSdk", 1, 1000)?.toInt() ?: return null
        val requires = if (o.has("requiresFromVersionCode")) whole(o, "requiresFromVersionCode", 0, MAX_VERSION_CODE / 10) ?: return null else 0L
        val rawAssets = o.opt("assets") as? JSONArray ?: return null
        val assets = ArrayList<Asset>()
        // An entry this version can't read is skipped alone, so a later kind of asset never hides the release.
        for (k in 0 until rawAssets.length()) {
            val a = rawAssets.opt(k) as? JSONObject ?: continue
            val abi = text(a, "abi") ?: continue
            val name = text(a, "name")?.takeIf { NAME_RE.matches(it) } ?: continue
            val vc = whole(a, "versionCode", 1, MAX_VERSION_CODE) ?: continue
            // Every APK belongs to this release: its code is the base code with one ABI digit added.
            if (vc / 10 != base) continue
            val sha = (a.opt("sha256") as? String)?.lowercase()?.takeIf { SHA_RE.matches(it) } ?: continue
            val size = whole(a, "size", 1, MAX_APK_BYTES - 1) ?: continue
            assets.add(Asset(abi, name, vc, sha, size))
        }
        val pulled = ArrayList<Pulled>()
        val rawPulled = o.opt("pulled")
        if (rawPulled != null && rawPulled != JSONObject.NULL) {
            if (rawPulled !is JSONArray) return null
            for (k in 0 until rawPulled.length()) {
                val p = rawPulled.opt(k) as? JSONObject ?: continue
                val vc = whole(p, "versionCode", 1, MAX_VERSION_CODE / 10) ?: continue
                pulled.add(Pulled(vc, text(p, "tag") ?: ""))
            }
        }
        return Manifest(tag, versionName, base, minSdk, requires, assets, pulled)
    }
}
