package com.maglev.engine.videosites.signin

import android.content.Context
import com.maglev.engine.videosites.VideoWork
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * A playlist's yes: `grants.json` is `[{queue, site, at}]`, at most one entry per queue and site, written to disk before
 * the queue it belongs to (`QueueAccount.tla`). Each entry re-checks [allows] when its read needs your account, and
 * [SignInFiles.write] checks again under the same lock, so a stop that lands between the two still wins.
 *
 * Every function takes [SignInFiles.lock] itself (it is reentrant), so a caller never nests it with `VideoWork.lock`
 * except through [sweep], which takes them one after the other, never together.
 */
object SignInGrants {
    private const val FILE = "grants.json"

    private fun file(c: Context) = File(SignInFiles.dir(c), FILE)

    private fun read(c: Context): MutableList<JSONObject> {
        val text = SignInFiles.readText(file(c)) ?: return mutableListOf()
        return try {
            val a = JSONArray(text)
            (0 until a.length()).mapNotNull { a.optJSONObject(it) }.toMutableList()
        } catch (_: Throwable) { mutableListOf() }
    }

    private fun write(c: Context, items: List<JSONObject>) {
        SignInFiles.writeAtomic(file(c), JSONArray(items).toString().toByteArray(Charsets.UTF_8))
    }

    /**
     * Step 0: may a read for [site] use your account? [Need.Explicit] yes; [Need.Listed] the site is on the list;
     * [Need.Grant] the site is listed or the queue has a grant for it.
     */
    fun allows(c: Context, site: String, need: Need): Boolean = synchronized(SignInFiles.lock) { allowsLocked(c, site, need) }

    /** [allows] for a caller that already holds [SignInFiles.lock]. */
    internal fun allowsLocked(c: Context, site: String, need: Need): Boolean = when (need) {
        Need.Explicit -> true
        Need.Listed -> SignInStore.isListedLocked(c, site)
        is Need.Grant -> SignInStore.isListedLocked(c, site) || hasGrantLocked(c, need.queueId, site)
    }

    private fun hasGrantLocked(c: Context, queueId: String, site: String): Boolean =
        read(c).any { it.optString("queue") == queueId && it.optString("site") == site }

    /** True when [queueId] has a grant for [site]. */
    fun hasGrant(c: Context, queueId: String, site: String): Boolean = synchronized(SignInFiles.lock) { hasGrantLocked(c, queueId, site) }

    /** The sites [queueId] has grants for. */
    fun sitesOf(c: Context, queueId: String): List<String> = synchronized(SignInFiles.lock) {
        read(c).filter { it.optString("queue") == queueId }.map { it.optString("site") }
    }

    /**
     * `YouStart(yes)` / `YouRetry`: from `videoQueueStart` (before the queue is written) and `videoQueueRetryWithAccount`
     * (once per site). Adds the grant unless that queue already has one for that site, and syncs. Throws
     * `SIGN_IN_UNAVAILABLE` when it can't be written: the caller must not write the queue then.
     */
    fun grant(c: Context, queueId: String, site: String) {
        try {
            synchronized(SignInFiles.lock) {
                val items = read(c)
                if (items.any { it.optString("queue") == queueId && it.optString("site") == site }) return
                items.add(JSONObject().put("queue", queueId).put("site", site).put("at", System.currentTimeMillis()))
                write(c, items)
            }
        } catch (t: Throwable) {
            throw SignInException(SignInCodes.UNAVAILABLE, site, cause = t)
        }
    }

    /** `YouStop`: removes every grant for [site], inside the same lock section as the site's removal from the list. Call under [SignInFiles.lock]. */
    internal fun revokeLocked(c: Context, site: String) {
        val items = read(c)
        val kept = items.filter { it.optString("site") != site }
        if (kept.size != items.size) write(c, kept)
    }

    /** Removes every grant for [site] and syncs. */
    fun revoke(c: Context, site: String) = synchronized(SignInFiles.lock) { revokeLocked(c, site) }

    /**
     * `RevokeQueue`: removes [queueId]'s grants and syncs. From `PlaylistQueue` after it marks the queue done, from
     * `videoQueueStop` and `videoWorkDismiss` after their `VideoWork.lock` step, and from `videoQueueStopAccount`.
     * Returns whether there was one.
     */
    fun revokeQueue(c: Context, queueId: String): Boolean = synchronized(SignInFiles.lock) {
        val items = read(c)
        val kept = items.filter { it.optString("queue") != queueId }
        if (kept.size != items.size) {
            write(c, kept)
            true
        } else {
            false
        }
    }

    /**
     * `Restart`: only at `EngineHost`'s start, before Maglev takes any bridge call or resumes a queue. Reads which queues
     * are running (under `VideoWork.lock`, released), then under [SignInFiles.lock] drops every grant whose queue isn't one
     * of them. Never from [grant]: a sweep there could drop another start's grant written a moment before its queue file.
     */
    fun sweep(c: Context) {
        try {
            val running = synchronized(VideoWork.lock) { VideoWork.all(c) }
                .filter { it.optString("kind") == "queue" && it.optString("state") == "running" }
                .map { it.optString("id") }
                .toSet()
            sweep(c, running)
        } catch (_: Throwable) { }
    }

    /** [sweep] with the running queues' ids given. */
    internal fun sweep(c: Context, runningQueueIds: Set<String>) {
        synchronized(SignInFiles.lock) {
            val items = read(c)
            val kept = items.filter { it.optString("queue") in runningQueueIds }
            if (kept.size != items.size) write(c, kept)
        }
    }
}
