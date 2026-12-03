package com.maglev.engine.videosites.signin

import android.content.Context
import org.json.JSONObject
import java.io.File

/**
 * The private-browsing marker for WebViews without profiles (the fallback; `SignInFiles.tla`, `DESIGN = "marker"`).
 * There is one cookie jar for the whole app, so a flag on disk says "the jar may hold private cookies". It is set when a
 * private view opens, checked before a read takes the jar's cookies and again before it writes them, and only a full
 * cleanup (every cookie removed) clears it.
 *
 * `private.json` is `{epoch, dirty}`; the count of open private views is memory only (a closed process has none).
 * Every function runs under [SignInFiles.lock] and does disk work only. The cleanup's removal
 * (`CookieManager.removeAllCookies`) runs on the main thread with no lock held: see [runCleanup].
 *
 * A missing file is a clear marker; a file that can't be read is a set one, because a wrong "clear" would let private
 * cookies into a read.
 */
object PrivateMarker {
    private const val FILE = "private.json"

    data class State(val epoch: Long, val dirty: Boolean)

    /** How many private views are open now (fallback only). Guarded by [SignInFiles.lock]. */
    private var count = 0

    private fun file(c: Context) = File(SignInFiles.dir(c), FILE)

    /** Reads the marker. Call under [SignInFiles.lock]. */
    internal fun stateLocked(c: Context): State {
        val f = file(c)
        if (!f.exists()) return State(0, false)
        return try {
            val j = JSONObject(f.readText(Charsets.UTF_8))
            State(j.optLong("epoch", 0), j.optBoolean("dirty", true))
        } catch (_: Throwable) {
            State(0, true)
        }
    }

    private fun save(c: Context, s: State) {
        SignInFiles.writeAtomic(file(c), JSONObject().put("epoch", s.epoch).put("dirty", s.dirty).toString().toByteArray(Charsets.UTF_8))
    }

    /** `ForRead`: `{epoch, dirty}` for a read that uses the browser. With `dirty` the read ends at once on `SIGN_IN_PRIVATE`. */
    fun forRead(c: Context): State = synchronized(SignInFiles.lock) { stateLocked(c) }

    /** True while the marker is set. */
    fun isDirty(c: Context): Boolean = forRead(c).dirty

    /**
     * `PrivateOn` (fallback): from creating a private view or `setPrivateMode(true)`, before any page loads. Count + 1,
     * epoch + 1, marker set, written and synced. Throws when it can't be written: the caller must not load the page.
     */
    fun mark(c: Context) {
        synchronized(SignInFiles.lock) {
            val s = stateLocked(c)
            save(c, State(s.epoch + 1, true))
            count++
        }
    }

    /**
     * `PrivateOff`: from `setPrivateMode(false)` and the view's destroy. Count - 1. Returns true when no private view is
     * left and the marker is set, so the caller should run [runCleanup].
     */
    fun unmark(c: Context): Boolean = synchronized(SignInFiles.lock) {
        if (count > 0) count--
        count == 0 && stateLocked(c).dirty
    }

    /**
     * `WipeBegin`, at count 0 with the marker set and at `EngineHost`'s start with it set. Returns a token (the epoch)
     * only when no private view is open, else null. The caller then removes every cookie on the main thread and calls [clear].
     */
    fun beginCleanup(c: Context): Long? = synchronized(SignInFiles.lock) {
        val s = stateLocked(c)
        if (s.dirty && count == 0) s.epoch else null
    }

    /**
     * `WipeClear`, in the removal's callback after `flush`: clears the marker only with a [token], a count of 0, and the
     * epoch still equal to the token (no private view opened since). Returns whether it cleared.
     */
    fun clear(c: Context, token: Long?): Boolean = synchronized(SignInFiles.lock) {
        val s = stateLocked(c)
        if (token != null && count == 0 && s.epoch == token) {
            save(c, State(s.epoch, false))
            true
        } else {
            false
        }
    }

    /**
     * Begin, remove, clear, in order. [remove] must remove every cookie (and flush) on the main thread, holding no lock,
     * and call its `done` argument from the removal's callback, which is what `BrowserData.clear(cookies = true, …)` does.
     * Does nothing when the marker is clear or a private view is open.
     */
    fun runCleanup(c: Context, remove: (done: () -> Unit) -> Unit) {
        val token = beginCleanup(c) ?: return
        remove { clear(c, token) }
    }
}
