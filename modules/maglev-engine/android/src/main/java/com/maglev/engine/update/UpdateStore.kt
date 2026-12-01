package com.maglev.engine.update

import android.content.Context
import org.json.JSONObject

/**
 * What the updater remembers across checks, in one SharedPreferences file.
 *
 * Only two things are trusted memory, and both are written only from signed facts:
 *  - **pulled**: the union of the `pulled` lists of every verified manifest ever read. It only grows, so deleting the
 *    newest manifest and clearing GitHub's prerelease flag can't bring a pulled release back.
 *  - **can't install here**: APK versionCodes that `verify` or Android refused for a reason that doesn't change, with
 *    bytes that matched the signed manifest. Cleared when Maglev itself is updated.
 *
 * The rest is bookkeeping for one release on its way in: the offer the last check made (so an install knows how it
 * was found and what it expects), the session waiting on Android's confirm screen, the `FAILURE_BLOCKED` count, and
 * what is being installed right now, when a signed check last succeeded, and an install result that arrived while the app
 * wasn't listening. The unsigned paths write none of the trusted memory.
 */
object UpdateStore {
    private const val PREFS = "maglev_update_trust"
    private const val KEY_PULLED = "pulled"
    private const val KEY_CANT = "cant_install"
    private const val KEY_BLOCKED = "blocked"
    private const val KEY_FOR_CODE = "for_version_code"
    private const val KEY_OFFERS = "offers"
    private const val KEY_SESSION = "session"
    private const val KEY_INSTALLING = "installing"
    private const val KEY_LAST_GOOD = "last_good_check"
    private const val KEY_RESULT = "install_result"
    private const val KEY_REFUSED = "refused"
    /** "Install automatically" stops trying after this many FAILURE_BLOCKED answers; a tap still installs. */
    const val RETRY_LIMIT = 2
    /** Offers kept for installs still to come: the newest few are plenty (a check makes one). */
    private const val MAX_OFFERS = 4

    private val lock = Any()

    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun obj(c: Context, key: String): JSONObject =
        prefs(c).getString(key, null)?.let { try { JSONObject(it) } catch (_: Exception) { null } } ?: JSONObject()

    private fun put(c: Context, key: String, o: JSONObject?) {
        prefs(c).edit().apply { if (o == null) remove(key) else putString(key, o.toString()) }.apply()
    }

    /**
     * Forgets "can't install here", the blocked count and the install in flight once Maglev's own versionCode changed:
     * an update (or a version installed by hand) may install what the old one couldn't. Called at the start of every
     * check and install. Never forgets pulled releases.
     */
    fun clearIfUpdated(c: Context) {
        val now = AppUpdater.installedVersionCode(c) ?: return
        synchronized(lock) {
            val p = prefs(c)
            if (p.getLong(KEY_FOR_CODE, -1L) == now) return
            p.edit().remove(KEY_CANT).remove(KEY_BLOCKED).remove(KEY_SESSION).remove(KEY_INSTALLING).remove(KEY_OFFERS)
                .putLong(KEY_FOR_CODE, now).apply()
        }
    }

    // region pulled

    /** Base versionCodes of every release a verified manifest said was pulled. */
    fun pulled(c: Context): Set<Long> = synchronized(lock) { obj(c, KEY_PULLED).keys().asSequence().mapNotNull { it.toLongOrNull() }.toSet() }

    /** Adds to the pulled union. Only ever called with lists from manifests whose signature checked out. */
    fun addPulled(c: Context, entries: Map<Long, String>) {
        if (entries.isEmpty()) return
        synchronized(lock) { addPulledLocked(c, entries) }
    }

    private fun addPulledLocked(c: Context, entries: Map<Long, String>) {
        val o = obj(c, KEY_PULLED)
        var changed = false
        for ((code, tag) in entries) {
            if (!o.has(code.toString())) {
                o.put(code.toString(), tag)
                changed = true
            }
        }
        if (changed) put(c, KEY_PULLED, o)
    }

    // endregion

    // region can't install here

    fun cantInstall(c: Context): Set<Long> = synchronized(lock) { obj(c, KEY_CANT).keys().asSequence().mapNotNull { it.toLongOrNull() }.toSet() }

    /** [versionCode] is the APK's own code. [why] is for the debug log only. */
    fun rememberCantInstall(c: Context, versionCode: Long, why: String) = synchronized(lock) {
        val o = obj(c, KEY_CANT)
        o.put(versionCode.toString(), why)
        put(c, KEY_CANT, o)
    }

    // endregion

    // region FAILURE_BLOCKED

    fun blockedCount(c: Context, versionCode: Long): Int = synchronized(lock) { obj(c, KEY_BLOCKED).optInt(versionCode.toString(), 0) }

    fun addBlocked(c: Context, versionCode: Long) = synchronized(lock) {
        val o = obj(c, KEY_BLOCKED)
        val n = o.optInt(versionCode.toString(), 0)
        o.put(versionCode.toString(), (n + 1).coerceAtMost(RETRY_LIMIT))
        put(c, KEY_BLOCKED, o)
    }

    // endregion

    // region offers

    /** Remembers what a check offered, by the APK's SHA-256, so the install can recheck the same way. */
    fun rememberOffer(c: Context, offer: UpdatePicker.Offer) = synchronized(lock) {
        val o = obj(c, KEY_OFFERS)
        o.put(offer.sha256, offer.toJson().put("at", System.currentTimeMillis()))
        while (o.length() > MAX_OFFERS) {
            var oldest: String? = null
            var at = Long.MAX_VALUE
            for (k in o.keys()) {
                val t = o.optJSONObject(k)?.optLong("at", 0L) ?: 0L
                if (t < at) { at = t; oldest = k }
            }
            o.remove(oldest ?: break)
        }
        put(c, KEY_OFFERS, o)
    }

    /** Every offer still remembered. */
    fun offers(c: Context): List<UpdatePicker.Offer> = synchronized(lock) {
        val o = obj(c, KEY_OFFERS)
        o.keys().asSequence().mapNotNull { UpdatePicker.Offer.fromJson(o.optJSONObject(it)) }.toList()
    }

    fun offerFor(c: Context, sha256: String): UpdatePicker.Offer? = synchronized(lock) {
        UpdatePicker.Offer.fromJson(obj(c, KEY_OFFERS).optJSONObject(sha256.lowercase()))
    }

    // endregion

    // region the install in flight

    /**
     * What was committed to PackageInstaller: the APK's versionCode and SHA-256, how it was found, and the session's id
     * (-1 when unknown), so the app can ask whether Android still holds that session.
     */
    class Installing(val versionCode: Long, val sha256: String, val mode: String, val path: String, val sessionId: Int = -1)

    fun setInstalling(c: Context, i: Installing?) = synchronized(lock) {
        put(c, KEY_INSTALLING, i?.let {
            JSONObject().put("versionCode", it.versionCode).put("sha256", it.sha256).put("mode", it.mode).put("path", it.path).put("sessionId", it.sessionId)
        })
    }

    fun installing(c: Context): Installing? {
        synchronized(lock) {
        val o = prefs(c).getString(KEY_INSTALLING, null)?.let { try { JSONObject(it) } catch (_: Exception) { null } } ?: return null
        val sha = o.optString("sha256").ifEmpty { return null }
        return Installing(o.optLong("versionCode", 0L), sha, o.optString("mode", UpdatePicker.MODE_SIGNED), o.optString("path"), o.optInt("sessionId", -1))
        }
    }

    /** The session waiting on Android's confirm screen, so a check that sees its release pulled can abandon it. */
    fun setSession(c: Context, sessionId: Int, versionCode: Long) = synchronized(lock) {
        put(c, KEY_SESSION, JSONObject().put("id", sessionId).put("versionCode", versionCode))
    }

    fun clearSession(c: Context) = synchronized(lock) { put(c, KEY_SESSION, null) }

    /** (session id, APK versionCode) or null. */
    fun session(c: Context): Pair<Int, Long>? {
        synchronized(lock) {
        val o = prefs(c).getString(KEY_SESSION, null)?.let { try { JSONObject(it) } catch (_: Exception) { null } } ?: return null
        val id = o.optInt("id", -1)
        return if (id < 0) null else id to o.optLong("versionCode", 0L)
        }
    }

    // endregion

    // region the last good check

    /** A check that verified at least one signed manifest just succeeded (shown in the debug log). */
    fun markChecked(c: Context) = synchronized(lock) { prefs(c).edit().putLong(KEY_LAST_GOOD, System.currentTimeMillis()).apply() }

    /** Epoch ms of the last such check, or null. */
    fun lastChecked(c: Context): Long? = synchronized(lock) { prefs(c).getLong(KEY_LAST_GOOD, 0L).takeIf { it > 0L } }

    // endregion

    // region an install result nobody was listening for

    /**
     * Keeps the install session's answer when [com.maglev.engine.EngineHost.emitter] is null (Maglev's JS isn't
     * running), so the next resume can show it instead of dropping it. Only the latest is kept.
     */
    fun putResult(c: Context, body: Map<String, Any?>, sessionId: Int, recordCleared: Boolean = false) = synchronized(lock) {
        put(c, KEY_RESULT, JSONObject().apply {
            put("ok", body["ok"] == true)
            put("session", sessionId)
            // The receiver forgot the install itself (Android refused it for good) after matching this session to it,
            // so the missing install record must not make this result look like an earlier session's.
            if (recordCleared) put("recordCleared", true)
            put("at", System.currentTimeMillis())
            (body["status"] as? String)?.let { put("status", it) }
            (body["code"] as? String)?.let { put("code", it) }
            (body["message"] as? String)?.let { put("message", it) }
            (body["retryAt"] as? Number)?.let { put("retryAt", it.toDouble()) }
        })
    }

    fun clearResult(c: Context) = synchronized(lock) { put(c, KEY_RESULT, null) }

    /**
     * The kept result as an `onUpdateResult` body, only when it belongs to the session of the install in flight (a
     * result from an earlier session is old news). It carries `resultId`. It is forgotten only when [consumeId] is that
     * id: the app asks again with it after applying the result, so one it couldn't apply isn't lost, and one that
     * arrived in between isn't thrown away with it.
     */
    fun result(c: Context, consumeId: Long?): Map<String, Any?>? {
        synchronized(lock) {
            val o = prefs(c).getString(KEY_RESULT, null)?.let { try { JSONObject(it) } catch (_: Exception) { null } } ?: return null
            val rec = installing(c)
            val mine = o.optInt("session", -1) == (rec?.sessionId ?: -2) || (rec == null && o.optBoolean("recordCleared", false))
            if (!mine) {
                put(c, KEY_RESULT, null)
                return null
            }
            val id = o.optLong("at", 0L)
            if (consumeId != null && consumeId == id) put(c, KEY_RESULT, null)
            val out = linkedMapOf<String, Any?>("ok" to o.optBoolean("ok", false), "resultId" to id.toDouble(), "sessionId" to o.optInt("session", -1).toDouble())
            if (o.has("status")) out["status"] = o.optString("status")
            if (o.has("code")) out["code"] = o.optString("code")
            if (o.has("message")) out["message"] = o.optString("message")
            if (o.has("retryAt")) out["retryAt"] = o.optDouble("retryAt")
            return out
        }
    }

    // endregion

    // region files that failed their checks

    /** A download whose bytes failed the signed size or hash: the background job leaves that exact file alone for a day. */
    fun rememberRefused(c: Context, sha256: String) = synchronized(lock) {
        val o = obj(c, KEY_REFUSED)
        o.put(sha256.lowercase(), System.currentTimeMillis())
        while (o.length() > 8) {
            var oldest: String? = null
            var at = Long.MAX_VALUE
            for (k in o.keys()) {
                val t = o.optLong(k, 0L)
                if (t < at) { at = t; oldest = k }
            }
            o.remove(oldest ?: break)
        }
        put(c, KEY_REFUSED, o)
    }

    /** True when [sha256] failed its checks in the last [ms]. A time in the future counts as old. */
    fun isRefused(c: Context, sha256: String, ms: Long): Boolean = synchronized(lock) {
        val age = System.currentTimeMillis() - obj(c, KEY_REFUSED).optLong(sha256.lowercase(), 0L)
        age in 0 until ms
    }

    // endregion
}
