package com.maglev.engine.browser

import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewFeature

/**
 * Private browsing on WebViews that support profiles (`WebViewFeature.MULTI_PROFILE`): each private WebView gets its own
 * profile before anything touches it, so its cookies never enter the Default profile's jar, which is the only jar a read
 * with your account looks at (specs/video-sites-cookies, `SignInFiles.tla`, `DESIGN = "profiles"`).
 *
 * Maglev's own code only names and deletes profiles. `MaglevBrowserView` calls `WebViewCompat.setProfile(view, name)` on
 * the main thread, before `loadUrl` or `evaluateJavascript`; if that throws, the view is private through
 * [com.maglev.engine.videosites.signin.PrivateMarker] instead.
 *
 * Docs: https://developer.android.com/reference/androidx/webkit/ProfileStore
 *       https://developer.android.com/reference/androidx/webkit/WebViewCompat#setProfile(android.webkit.WebView,java.lang.String)
 */
object PrivateProfiles {
    private const val TAG = "MaglevPrivateProfiles"

    /** Every private profile's name starts with this; [sweep] deletes only such names. */
    const val PREFIX = "private-"

    private val lock = Any()
    private var open = 0
    private var session = 0

    /** True when private views can get their own profile. */
    fun supported(): Boolean = try {
        WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
    } catch (_: Throwable) {
        false
    }

    /** True for a name this object made. */
    fun isPrivateName(name: String?): Boolean = name != null && name.startsWith(PREFIX)

    /**
     * A private view is being created: the profile name for it. `private-<process id>-<n>`; `n` is new each time the number
     * of private views goes from 0 to 1, so a later private session in the same process starts empty. Views created while
     * another is open share the session's profile. Pair every call with [viewClosed] (also when `setProfile` throws).
     */
    fun viewOpened(): String = synchronized(lock) {
        if (open == 0) session++
        open++
        "$PREFIX${android.os.Process.myPid()}-$session"
    }

    /** A private view was destroyed, or left private mode, or never got its profile. */
    fun viewClosed() = synchronized(lock) { if (open > 0) open-- }

    /**
     * `ProfileDelete`, at `EngineHost`'s start before any WebView exists in the process: deletes every profile whose name
     * starts with [PREFIX] (the sessions of earlier processes). Runs on the main thread (posts there from another); holds
     * no lock. A throw (a living WebView uses the profile, or it was loaded) leaves that profile for the next start.
     */
    fun sweep() {
        if (!supported()) return
        val run = Runnable {
            try {
                val store = ProfileStore.getInstance()
                for (name in store.allProfileNames) {
                    if (!isPrivateName(name)) continue
                    try {
                        store.deleteProfile(name)
                    } catch (t: Throwable) {
                        Log.w(TAG, "profile kept: ${t.javaClass.simpleName}")
                    }
                }
            } catch (t: Throwable) {
                Log.w(TAG, "sweep skipped: ${t.javaClass.simpleName}")
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) run.run() else Handler(Looper.getMainLooper()).post(run)
    }
}
