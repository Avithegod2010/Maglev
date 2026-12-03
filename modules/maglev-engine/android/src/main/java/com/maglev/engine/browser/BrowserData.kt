package com.maglev.engine.browser

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import com.maglev.engine.EngineHost
import com.maglev.engine.videosites.signin.SignInStore
import kotlinx.coroutines.launch

/**
 * Clears what the browser keeps.
 * History is not cleared here: the JS store owns it, and the screen's back/forward list is cleared by the view.
 *
 * Every cookie clear also drops every "signed in here" record of the sign-in feature (`SignInStore.dropAllHere`): the
 * jar those records vouched for is empty. The private-browsing cleanup on phones without profiles runs through here
 * (`PrivateMarker.runCleanup` passes [clear] as its removal), so its callback is where the marker is cleared.
 */
object BrowserData {
    /**
     * Runs on the main thread (WebView APIs require it) and calls [done] when finished.
     * [cookies] covers cookies and web storage (the Cloudflare checks' sign-ins go too); [cache] covers the WebView cache
     * and form data. [view] is the live WebView when the browser screen is open; otherwise a short-lived one clears the
     * shared cache.
     */
    fun clear(context: Context, view: WebView?, cookies: Boolean, cache: Boolean, done: () -> Unit) {
        val run = Runnable {
            var finished = false
            fun finish() {
                if (finished) return
                finished = true
                done()
            }
            try {
                if (cookies) {
                    try {
                        WebStorage.getInstance().deleteAllData()
                    } catch (_: Exception) {
                    }
                }
                if (cache) {
                    if (view != null) {
                        view.clearCache(true)
                        view.clearFormData()
                    } else {
                        val tmp = WebView(context.applicationContext)
                        tmp.clearCache(true)
                        tmp.clearFormData()
                        tmp.destroy()
                    }
                }
                if (cookies) {
                    // Private profiles nothing uses any more (a delete that failed earlier) go with the rest.
                    PrivateProfiles.deleteUnused()
                    val cm = CookieManager.getInstance()
                    cm.removeAllCookies {
                        cm.flush()
                        // The records are a file write under the sign-in lock: off the main thread, and before [done], so a
                        // screen that asks for the status right after sees them gone.
                        EngineHost.ioScope.launch {
                            try {
                                SignInStore.dropAllHere(context.applicationContext)
                            } catch (_: Throwable) {
                                // A record that stays is dropped by the next refused read; the clear itself worked.
                            }
                            finish()
                        }
                    }
                } else {
                    finish()
                }
            } catch (_: Throwable) {
                finish()
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) run.run() else Handler(Looper.getMainLooper()).post(run)
    }
}
