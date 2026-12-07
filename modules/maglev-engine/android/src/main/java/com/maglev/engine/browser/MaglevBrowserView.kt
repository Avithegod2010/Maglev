package com.maglev.engine.browser

import com.maglev.engine.browser.filters.CosmeticBridge
import com.maglev.engine.browser.filters.CosmeticScripts
import com.maglev.engine.browser.filters.FilterStore
import com.maglev.engine.browser.filters.RedirectResponse
import com.maglev.engine.browser.filters.RequestType
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.view.KeyEvent
import android.view.MotionEvent
import org.json.JSONObject
import org.json.JSONTokener
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.SslErrorHandler
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import kotlin.concurrent.thread
import android.util.Log
import android.widget.FrameLayout
import com.maglev.engine.videosites.signin.PrivateMarker
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import androidx.webkit.ScriptHandler
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.net.URISyntaxException
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * The in-app browser view: an ExpoView that hosts one android.webkit.WebView,
 * checks every request against the filter lists in `shouldInterceptRequest` (filters/FilterStore), lists the media and files the page loads, and refuses what the browser rules refuse
 * (off-site app links, local-network hosts and the like). One page at a time; the WebView lives only while the view is mounted.
 */
@SuppressLint("ViewConstructor", "SetJavaScriptEnabled", "ClickableViewAccessibility")
class MaglevBrowserView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {

    // Event names are the property names; they must match Events(...) in MaglevEngineModule.
    private val onPage by EventDispatcher<Map<String, Any?>>()
    private val onFound by EventDispatcher<Map<String, Any?>>()
    private val onBlockedCount by EventDispatcher<Map<String, Any?>>()
    private val onDownloadRequest by EventDispatcher<Map<String, Any?>>()
    private val onMagnet by EventDispatcher<Map<String, Any?>>()
    private val onRefused by EventDispatcher<Map<String, Any?>>()
    private val onCrashed by EventDispatcher<Map<String, Any?>>()
    private val onPageNote by EventDispatcher<Map<String, Any?>>()
    private val onNewWindow by EventDispatcher<Map<String, Any?>>()
    private val onPopupRequest by EventDispatcher<Map<String, Any?>>()
    private val onPopupBlocked by EventDispatcher<Map<String, Any?>>()
    private val onLongPress by EventDispatcher<Map<String, Any?>>()
    private val onMediaHit by EventDispatcher<Map<String, Any?>>()
    private val onFindResult by EventDispatcher<Map<String, Any?>>()
    // A main-frame load the lists block as a page (`$document`), or the first engine that never came.
    private val onBlockedPage by EventDispatcher<Map<String, Any?>>()
    // Reload start / end.
    private val onReloadState by EventDispatcher<Map<String, Any?>>()

    override val shouldUseAndroidLayout: Boolean = true

    private val mainHandler = Handler(Looper.getMainLooper())
    private val tracker = FoundTracker()
    // Headers of recent page requests, for playlists found later by their response type (StreamSniff).
    private val recentHeaders = RecentRequestHeaders()
    // Per page load: which playlists found by type become items, and whether a player frame's blob: video was noted.
    private val sniffGate = StreamSniffGate()
    @Volatile private var sniffBlobNoted = false
    // Per page load: a playlist (HLS or DASH) became an item, by address or by type.
    @Volatile private var streamFound = false
    // Per page load: the items StreamSniff added. A frame reports a playlist once, so Scan again puts these back.
    private val sniffed = ArrayList<FoundItem>()
    private val blockedPage = AtomicInteger(0)
    private val blockedTotal = AtomicInteger(0)
    /** Made once per view. The count restarts at 0 when a tab's view is made again, and this id is how the app tells. */
    private val viewId = java.util.UUID.randomUUID().toString()
    private val flushScheduled = AtomicBoolean(false)
    private val flushRunnable = Runnable { flush() }
    // Delayed page scan after a same-document navigation. Main thread only.
    private val scanRunnable = Runnable { if (!destroyed) scan() }
    // resetFound() arrived while the page was loading: scan once the load ends.
    private var scanAfterLoad = false

    private var webView: WebView
    private var defaultUserAgent: String = ""
    // Cached so shouldInterceptRequest (background thread) never touches webView.settings.
    @Volatile private var currentUserAgent: String = ""
    @Volatile private var destroyed = false

    // Props. adBlock, allowHosts, pageHost, nonce and hlsSeen are read on WebView's background threads.
    @Volatile private var adBlock = true
    @Volatile private var allowHosts: List<String> = emptyList()
    private var desktopMode = false
    // 28: text size in percent, 50..200. Applied again to every WebView this view creates.
    private var textZoom = 100
    // Third-party cookies are blocked unless the user turns "Block cookies from other sites" off.
    // Declared before init, which builds the first WebView and reads it.
    private var blockThirdPartyCookies = true
    // Global Privacy Control: the Sec-GPC header on main-frame loads and navigator.globalPrivacyControl in pages.
    // Declared before init, like the cookie flag, because the first WebView reads it.
    private var globalPrivacyControl = true
    private var gpcScript: ScriptHandler? = null
    // The file hook's document-start registration (see installFileHook).
    private var fileHookScript: ScriptHandler? = null
    // "Try https first". Off: http:// addresses load as they are, with no https try.
    private var httpsFirst = true
    // Private browsing: the page cache is bypassed (LOAD_NO_CACHE). Cookies are wiped from JS when the browser is left.
    private var privateMode = false
    // The private profile this view's WebView uses (WebViewCompat.setProfile), or null for the Default profile. Its cookies
    // never enter the Default jar a read with your account looks at. Main thread only.
    private var profileName: String? = null
    // True while this view holds one count of the fallback private marker (phones with no profiles, or a setProfile that
    // threw). Main thread only.
    private var markedFallback = false
    // The marker couldn't be written: this view loads nothing until private mode changes, because a page loaded now would
    // set cookies the marker doesn't know about.
    private var privateRefused = false
    // Hosts whose https try failed in this view while private. Never shared with normal tabs; forgotten when private mode changes or the view is destroyed.
    private val privateFallbackHosts: MutableSet<String> =
        java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap<String, Boolean>())
    private var pendingUrl: String? = null
    private var requestedUrl: String? = null

    // 24.10. Main thread only.
    private var active = true
    private var popupPolicy = "ask"
    private var popupAllowHosts: List<String> = emptyList()
    // Sites whose untapped pop-ups, redirects and app hand-offs are always refused. Main thread only.
    private var popupBlockHosts: List<String> = emptyList()
    private var redirectBlockHosts: Set<String> = emptySet()
    private var redirectAllowPairs: Set<Pair<String, String>> = emptySet()
    // A server hop can arrive before WebView's visible URL changes. Keep the last main-frame request for its source.
    private var navigationUrl: String? = null
    // The current document has finished loading at least once. Redirects during its first load are part of the page.
    private var loadedOnce = false
    // A view mounted hidden finishes its first load before it is paused (a paused WebView may not load).
    private var firstLoadDone = false
    private var pausePending = false
    // Pop-up capture WebViews that exist right now. Main thread only.
    private val captures = HashSet<WebView>()
    // The last main-frame navigation was a server redirect: it continues the load, so it does not start a new document.
    private var redirectInFlight = false
    // One-shot allowance for the exact URL followRedirect loads, so the redirect rule does not hold it again.
    private var followAllowUrl: String? = null
    // When the last tap ended (uptimeMillis), 0 while a touch is still down. Main thread.
    private var tapAt = 0L
    // Windows and cross-site navigations already let through for the current tap. A second one in one tap is not the user's.
    private var tapUses = 0
    // Back-button hijacking: what made each history entry, whether the navigation in flight is the user's, and
    // how many entries and downloads the current tap has already vouched for.
    private val history = HistoryFlags()
    private var pendingUserNav = false
    private var entryTapUses = 0
    private var dlTapUses = 0
    // The https try that has not loaded yet. It ends only when its https page commits, it falls back, or a new
    // navigation replaces it. host/httpUrl are the address the user asked for (what a fallback loads and remembers);
    // hosts are every host the try has touched through redirects, so a failure or commit on any of them is its own;
    // seen are the http addresses already upgraded in this try, to spot a redirect loop.
    private class HttpsTry(val host: String, val httpsUrl: String, val httpUrl: String) {
        val hosts = mutableSetOf(HttpsFirst.bareHost(host))
        val seen = mutableSetOf(httpUrl)
        // The https address this try is loading now (the first one, or the latest redirect hop).
        var lastHttps = httpsUrl
        fun owns(url: String?): Boolean = HttpsFirst.hostOf(url)?.let { HttpsFirst.bareHost(it) in hosts } == true
    }
    private var upgrade: HttpsTry? = null
    // Bumped by every load the user starts (startLoad, a followed redirect, Back, Forward, Reload, Stop), so a load that
    // waited for the lists (startLoad) doesn't start after the user went elsewhere. Main thread.
    private var startToken = 0
    // Failed https addresses whose error page WebView has not put in its history yet. The error page commits a moment
    // after the fallback starts, so it is marked "skip on Back" when it is recorded, not when the fallback begins.
    // Cleared once the http page that replaced them is recorded.
    private val failedHttpsPending = mutableSetOf<String>()
    private var fallbackHttpPending: String? = null
    // One timer per try, so a server that never answers https still falls back to http.
    private val upgradeTimeout = Runnable { onUpgradeTimeout() }
    // Which main-frame document the last tap vouches for. docEpoch changes with every new document.
    private var docEpoch = 0
    private var vouchEpoch = -1
    private var vouchCarry = false
    // When the last key press happened, and user activation since the previous history entry.
    private var keyAt = 0L
    private val activation = ActivationLatch()

    // Per page load.
    @Volatile private var pageHost: String? = null
    // Element hiding for this view. It reads the same switch the network check does (`blockingOn`), and the page the view shows.
    private val cosmetic = CosmeticBridge(blockingFor = { host -> blockingOn(host) }, pageHost = { pageHost })
    @Volatile private var curUrl: String = ""
    // URL of the current document, kept to tell a same-document navigation (pushState) from a fragment change.
    // Also the source the filter lists judge a request by, read on WebView's request threads.
    @Volatile private var docUrl: String? = null
    // "Reload without blocking": the site (registrable domain) whose visit is exempt, until the tab goes to another site.
    @Volatile private var exemptSite: String? = null
    // The blocked page's Open anyway: this one address loads once without the page check.
    @Volatile private var allowOnceUrl: String? = null
    @Volatile private var curTitle: String = ""
    // From the start of a navigation until the new page's title arrives, the WebView may still report the old page's title.
    @Volatile private var titleStale = false
    @Volatile private var nonce: String = ""
    @Volatile private var hlsSeen = false
    @Volatile private var lastFlush = 0L
    private var progress = 0
    private var loading = false
    /** The address of the main-frame request WebView made last (every redirect hop too). Background thread writes. */
    @Volatile private var mainRequestUrl: String? = null
    // The address the last main-frame server redirect pointed at; null once a navigation that is not a redirect starts.
    // A load that fails on it was reached through the site's own redirect, not typed or tapped by the user.
    private var redirectTarget: String? = null
    /** The address whose certificate was refused as a main-frame load; null when none. Main thread. */
    private var sslRefusedUrl: String? = null
    private var lastSentPage = -1
    private var lastSentTotal = -1

    // What the user typed in the address bar (the url prop and loadUrl). Only those may open blocked or LAN pages.
    private var typedUrl: String? = null
    private var typedHost: String? = null
    // Where the url prop came from: "link" (a maglev:// deep link or the card) loads through the link-tap refusals and is never typed.
    private var urlFromLink = false
    // The tab this view shows (prop tabId), '' when unknown. Its page state is saved in TabStates when the view
    // is destroyed and restored instead of the first load when the tab wakes. restoreTried: only before the first load.
    private var tabId = ""
    private var restoreTried = false

    // Fullscreen video.
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var customViewHost: ViewGroup? = null
    private var previousOrientation: Int = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED

    private val bridge = PageScanBridge { json -> onScanReport(json) }

    // Files the page builds itself (blob: and data: downloads), copied out when the user tapped Download or Export.
    private val fileJobs = PageFileJobs(object : PageFileHost {
        override val context: Context get() = this@MaglevBrowserView.context
        override fun alive() = !destroyed
        override fun userAsked(consume: Boolean): Boolean {
            // The same rule a link download follows: a tap on this page, used once.
            val asked = DownloadRules.tapped(tapAge(), dlTapUses, pendingUserNav, vouchEpoch == docEpoch, loading)
            if (consume) {
                dlTapUses++
                pendingUserNav = false
            }
            return asked
        }
        override fun runJs(js: String, done: ((String?) -> Unit)?) {
            if (destroyed) return
            webView.evaluateJavascript(js, if (done == null) null else ValueCallback<String> { r -> done(r) })
        }
        override fun ready(f: ReadyFile) {
            // The finished file reaches the screen as an ordinary tapped download; its address is the hand-over on this phone.
            onDownloadRequest(
                mapOf(
                    "tapped" to true,
                    "url" to f.url,
                    "mime" to f.mime.ifBlank { null },
                    "size" to f.size.toDouble(),
                    "name" to f.name,
                    "userAgent" to webView.settings.userAgentString,
                    "referer" to (webView.url ?: curUrl).ifEmpty { null },
                    "handed" to true,
                    "installer" to f.installer,
                ),
            )
        }
        override fun note(kind: String) {
            onPageNote(mapOf("note" to kind))
        }
        override fun post(r: () -> Unit) {
            mainHandler.post { r() }
        }
        override fun trace(line: String) {
            if (prBuild) Log.i(FILE_TAG, line)
        }
    })

    // Pull to reload. The WebView sits inside this layout (https://developer.android.com/reference/androidx/swiperefreshlayout/widget/SwipeRefreshLayout).
    // The stock progress circle is shown and follows the finger on the UI thread; colours come from the refreshColor / refreshBackground props.
    private val refresh = SwipeRefreshLayout(context)
    // The refresh layout measures and lays out only the first child it saw, and keeps it for good. The WebView is swapped
    // (crash, private mode), so it sits in this holder, which stays: a WebView added straight to the layout later would never get a size.
    private val webHolder = FrameLayout(context)
    private val density = context.resources.displayMetrics.density
    // SwipeRefreshLayout's trigger distance (72 dp), in px. Progress 1 is a drag of exactly this distance.
    private val pullTriggerPx = PULL_TRIGGER_DP * density
    // A text selection or the find bar is active, so a downward drag must not reload. Main thread.
    private var selectionHold = false
    private var findActive = false
    // One reload from start to end: `start` is sent once and `end` once per start. Main thread.
    private var reloadActive = false
    // The page has been seen loading during this reload; its end (loading false) then ends the reload.
    private var reloadSeenLoading = false
    // The injected script that finds media under a long press (prop mediaHitScript), and the dark pages switch.
    private var mediaHitJs = ""
    private var darkPages = false
    // Safety: a reload that never reports loaded ends after PULL_SAFETY_MS.
    private val reloadSafety = Runnable { if (!destroyed) endReload() }

    init {
        MinerList.warm(context)
        FilterStore.warm(context)
        refresh.setOnRefreshListener {
            reload()
            // A pull that could not reload (no page and no address) must not leave the layout refreshing.
            if (!reloadActive) refresh.isRefreshing = false
        }
        refresh.setOnChildScrollUpCallback { _, _ -> selectionHold || findActive || webView.canScrollVertically(-1) }
        // Dark-theme defaults (surfaceRaised disc, lime arc) until the refreshBackground / refreshColor props arrive.
        refresh.setProgressBackgroundColorSchemeColor(DEFAULT_REFRESH_DISC)
        refresh.setColorSchemeColors(DEFAULT_REFRESH_ARC)
        refresh.setDistanceToTriggerSync(pullTriggerPx.toInt())
        addView(refresh, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        refresh.addView(webHolder, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        webView = createWebView()
        webHolder.addView(webView, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        liveViews.add(this)
        CnameUncloak.init(context)
    }

    // region Props and commands (called on the main thread)

    fun setUrl(url: String) {
        if (url == requestedUrl) return
        requestedUrl = url
        pendingUrl = url
    }

    /** "link" for a deep link or card URL (not typed), anything else for the address bar. Applied with the url. */
    fun setUrlSource(source: String) {
        urlFromLink = source == "link"
    }

    /** The tab id, read before the first load to find a saved page state (TabStates). */
    fun setTabId(value: String) {
        tabId = value
    }

    fun setAdBlock(value: Boolean) {
        adBlock = value
    }

    /**
     * "Reload without blocking" (true) or "Reload with blocking" (false): this tab's visit to the current site, never
     * Allowed sites. The exemption ends by itself when the page moves to another site (onPageStarted).
     */
    fun setVisitExempt(on: Boolean) {
        if (destroyed) return
        val host = currentHost()
        exemptSite = if (on && host != null) RegistrableHost.siteOf(host) else null
        emitPage()
        reload()
    }

    /** The blocked page's Open anyway: [raw] loads once without the page check; the next visit is blocked again. */
    fun openAnyway(raw: String) {
        if (destroyed) return
        allowOnceUrl = raw.trim()
        loadTyped(raw)
    }

    fun setAllowAdsHosts(hosts: List<String>) {
        allowHosts = hosts.map { it.trim().lowercase().trimStart('.') }.filter { it.isNotEmpty() }
    }

    fun setDesktopMode(value: Boolean) {
        if (value == desktopMode) return
        desktopMode = value
        applyUserAgent()
        if (!destroyed && webView.url != null) reloadMainFrame()
    }

    /** 28: text size in percent. Clamped to 50..200. Pinch zoom is separate and stays on. */
    fun setTextZoom(value: Int) {
        val v = value.coerceIn(50, 200)
        if (v == textZoom) return
        textZoom = v
        if (!destroyed) webView.settings.textZoom = v
    }

    /**
     * "Block cookies from other sites". On (the default) means third-party cookies are refused. Applied to
     * the live WebView now and to every WebView created later (createWebView).
     */
    fun setBlockThirdPartyCookies(value: Boolean) {
        blockThirdPartyCookies = value
        if (!destroyed) CookieManager.getInstance().setAcceptThirdPartyCookies(webView, !value)
    }

    /**
     * "Ask sites not to sell or share my data". Takes effect on the next load: the header is read at each load and the
     * page script is added to or taken off the live WebView, so pages already open keep what they had.
     */
    fun setGlobalPrivacyControl(value: Boolean) {
        globalPrivacyControl = value
        if (!destroyed) applyGpcScript(webView)
    }

    /**
     * Registers (or removes) the document-start script that sets navigator.globalPrivacyControl. It runs in the page's
     * own world in every frame, apart from the ad blocker's script, so it works with blocking off for a site. A WebView
     * without document-start scripts still sends the header.
     */
    private fun applyGpcScript(w: WebView) {
        try { gpcScript?.remove() } catch (_: Throwable) {}
        gpcScript = null
        if (!globalPrivacyControl) return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        try {
            gpcScript = WebViewCompat.addDocumentStartJavaScript(w, GPC_SCRIPT, setOf("*"))
        } catch (t: Throwable) {
            Log.w("MaglevBrowserView", "GPC script not registered: ${t.message}")
        }
    }

    /**
     * Puts the file hook in every document before its own scripts run, so a blob the page makes from the first moment is
     * seen. A WebView without document-start scripts still gets it after the load (injectScripts); the script returns at
     * once when it is already there, and only acts in the top frame.
     */
    private fun installFileHook(w: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        try {
            fileHookScript = WebViewCompat.addDocumentStartJavaScript(w, fileJobs.script(), setOf("*"))
        } catch (t: Throwable) {
            Log.w("MaglevBrowserView", "file hook not registered: ${t.message}")
        }
    }

    /**
     * Every main-frame load goes through here so the Sec-GPC header goes out where Maglev controls the request. Links
     * the page itself follows are not Maglev's requests; the page script covers what those pages can read. The old DNT
     * header is not sent: it is deprecated and only adds a fingerprinting signal.
     */
    private fun loadMain(url: String) {
        navigationUrl = url
        if (globalPrivacyControl) webView.loadUrl(url, mapOf("Sec-GPC" to "1")) else webView.loadUrl(url)
    }

    /** "Try https first". Read at each load, so it takes effect on the next load. */
    fun setHttpsFirst(value: Boolean) {
        httpsFirst = value
    }

    /**
     * Private browsing: stop reading the page cache, and keep this view's cookies out of the Default profile.
     *
     * On a WebView with profiles the view's WebView gets its own `private-<n>` profile before anything touches it
     * (`WebViewCompat.setProfile` throws after a navigation or `evaluateJavascript`, and can't be undone), so a view that has
     * already shown a page is rebuilt in the right profile and loads its current address again. Without profiles, or when
     * `setProfile` threw, the view counts on the on-disk marker instead (`PrivateMarker`), set before any page loads.
     * https://developer.android.com/reference/androidx/webkit/WebViewCompat#setProfile(android.webkit.WebView,java.lang.String)
     */
    fun setPrivateMode(value: Boolean) {
        if (value == privateMode) return
        privateMode = value
        privateFallbackHosts.clear()
        if (destroyed) return
        if (value) {
            if (restoreTried || webView.url != null) rebuildForPrivacy() else applyPrivate(webView)
        } else {
            val hadProfile = profileName != null
            releasePrivacy()
            if (hadProfile) rebuildForPrivacy()
        }
        webView.settings.cacheMode = if (value) WebSettings.LOAD_NO_CACHE else WebSettings.LOAD_DEFAULT
    }

    /**
     * Gives [w] (a WebView nothing has touched yet) its private profile, or counts this view on the marker. The view's
     * profile name is kept across a rebuild (a crash), so its private cookies survive it.
     */
    private fun applyPrivate(w: WebView) {
        val kept = profileName
        if (kept != null) {
            try {
                WebViewCompat.setProfile(w, kept)
                return
            } catch (t: Throwable) {
                Log.w(PRIVACY_TAG, "setProfile failed again: ${t.javaClass.simpleName}")
                // The name goes along so the last view out deletes the profile the failed call may have created.
                PrivateProfiles.viewClosed(kept)
                profileName = null
            }
        } else if (PrivateProfiles.supported()) {
            val name = PrivateProfiles.viewOpened()
            try {
                WebViewCompat.setProfile(w, name)
                profileName = name
                return
            } catch (t: Throwable) {
                // Not private through a profile: the marker keeps the Default jar's reads honest instead.
                Log.w(PRIVACY_TAG, "setProfile failed: ${t.javaClass.simpleName}")
                PrivateProfiles.viewClosed(name)
            }
        }
        if (!markedFallback) {
            try {
                PrivateMarker.mark(context)
                markedFallback = true
                privateRefused = false
            } catch (t: Throwable) {
                Log.w(PRIVACY_TAG, "private marker not written: ${t.javaClass.simpleName}")
                privateRefused = true
            }
        }
    }

    /** This view stops being private: gives back its profile count and its count on the marker (the last one cleans up). */
    private fun releasePrivacy() {
        val name = profileName
        if (name != null) {
            PrivateProfiles.viewClosed(name)
            profileName = null
        }
        privateRefused = false
        if (markedFallback) {
            markedFallback = false
            try {
                if (PrivateMarker.unmark(context)) {
                    // The last private view is gone: every cookie goes, then the marker clears (`PrivateMarker.runCleanup`).
                    PrivateMarker.runCleanup(context) { done -> BrowserData.clear(context, null, true, false) { done() } }
                }
            } catch (t: Throwable) {
                Log.w(PRIVACY_TAG, "private cleanup not started: ${t.javaClass.simpleName}")
            }
        }
    }

    /** Builds a new WebView in the profile [privateMode] now calls for and loads the current address in it. */
    private fun rebuildForPrivacy() {
        val address = webView.url ?: curUrl
        swapWebView(webView)
        emitPage()
        if (address.isNotBlank() && !address.equals("about:blank", ignoreCase = true)) loadRequested(address)
    }

    /** Pull to reload on or off. */
    fun setPullToRefresh(value: Boolean) {
        refresh.isEnabled = value
        if (!value) refresh.isRefreshing = false
    }

    /** The arc colour of the pull circle, `#RRGGBB`. A bad value keeps the previous colour. */
    fun setRefreshColor(value: String) {
        val color = try { Color.parseColor(value) } catch (e: IllegalArgumentException) { return }
        refresh.setColorSchemeColors(color)
    }

    /** The disc colour behind the arc, `#RRGGBB`. A bad value keeps the previous colour. */
    fun setRefreshBackground(value: String) {
        val color = try { Color.parseColor(value) } catch (e: IllegalArgumentException) { return }
        refresh.setProgressBackgroundColorSchemeColor(color)
    }

    /** The script from utils/browser/mediaHitScript.ts, injected next to the page scan. */
    fun setMediaHitScript(value: String) {
        mediaHitJs = value
    }

    /** Allow algorithmic darkening of pages that have no dark look. Takes effect on the next page load. */
    fun setDarkPages(value: Boolean) {
        darkPages = value
        if (!destroyed) applyDarkPages(webView)
    }

    private fun supportsDarkPages(): Boolean = try {
        WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)
    } catch (_: Throwable) {
        false
    }

    // https://developer.android.com/reference/androidx/webkit/WebSettingsCompat#setAlgorithmicDarkeningAllowed(android.webkit.WebSettings,boolean)
    private fun applyDarkPages(w: WebView) {
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                WebSettingsCompat.setAlgorithmicDarkeningAllowed(w.settings, darkPages)
            }
        } catch (_: Throwable) {
            // An old WebView: pages stay as they are.
        }
    }

    /** Forget this site's localStorage and sessionStorage (main frame only). The screen reloads afterwards. */
    fun clearSiteStorage() {
        if (destroyed || webView.url == null) return
        webView.evaluateJavascript("try{localStorage.clear();sessionStorage.clear()}catch(e){}", null)
    }

    /** 28: highlight matches of [query] in the page. An empty query clears them. Results come as onFindResult. */
    fun findInPage(query: String, promise: Promise) {
        if (destroyed) {
            promise.reject("VIEW_GONE", "The browser was closed.", null)
            return
        }
        findActive = query.isNotEmpty()
        if (query.isEmpty()) webView.clearMatches() else webView.findAllAsync(query)
        promise.resolve(null)
    }

    fun findNext(forward: Boolean, promise: Promise) {
        if (destroyed) {
            promise.reject("VIEW_GONE", "The browser was closed.", null)
            return
        }
        webView.findNext(forward)
        promise.resolve(null)
    }

    fun clearFind(promise: Promise) {
        if (destroyed) {
            promise.reject("VIEW_GONE", "The browser was closed.", null)
            return
        }
        findActive = false
        webView.clearMatches()
        promise.resolve(null)
    }

    fun setActive(value: Boolean) {
        if (value == active) return
        active = value
        if (destroyed) return
        applyActive()
    }

    /** Hidden tab: stop the WebView's rendering and silence media. Timers are never paused: that would stall every WebView in the process. */
    private fun applyActive() {
        if (active) {
            pausePending = false
            webView.onResume()
        } else if (firstLoadDone) {
            pauseNow()
        } else if (!pausePending) {
            // First load not finished: pause after onPageFinished, or after FIRST_LOAD_PAUSE_MS at the latest.
            pausePending = true
            mainHandler.postDelayed({ if (pausePending && !destroyed && !active) pauseNow() }, FIRST_LOAD_PAUSE_MS)
        }
    }

    private fun pauseNow() {
        pausePending = false
        webView.onPause()
        webView.evaluateJavascript(PAUSE_MEDIA_JS, null)
    }

    fun setPopupPolicy(value: String) {
        popupPolicy = when (value) {
            "block", "allow" -> value
            else -> "ask"
        }
    }

    fun setPopupAllowHosts(hosts: List<String>) {
        popupAllowHosts = hosts.map { PopupRules.normalizeSite(it) }.filter { it.isNotEmpty() }
    }

    fun setPopupBlockHosts(hosts: List<String>) {
        popupBlockHosts = hosts.map { PopupRules.normalizeSite(it) }.filter { it.isNotEmpty() }
    }

    fun setRedirectBlockHosts(hosts: List<String>) {
        redirectBlockHosts = hosts.map(RegistrableHost::siteOf).filter { it.isNotEmpty() }.toSet()
    }

    fun setRedirectAllowPairs(pairs: List<List<String>>) {
        redirectAllowPairs = pairs.mapNotNull { pair ->
            if (pair.size == 2) pair[0] to pair[1] else null
        }.toSet()
    }

    /** Called after all props of an update are set. Loads the url prop when it changed. */
    fun applyProps() {
        val u = pendingUrl ?: return
        pendingUrl = null
        // A woken tab takes back its history and scroll position instead of loading the url again.
        if (!restoreTried) {
            restoreTried = true
            if (restoreSaved()) return
        }
        loadRequested(u)
    }

    /**
     * Restores the page state this tab saved when its view was destroyed. Must run before any load on the new
     * WebView: restoreState "should be called" before the WebView "has had a chance to build state (load pages, create a
     * back/forward list, etc.)" (https://developer.android.com/reference/android/webkit/WebView#restoreState(android.os.Bundle)).
     * True when WebView took it; false (nothing saved, or restoreState returned null) means the caller loads the url.
     */
    private fun restoreSaved(): Boolean {
        if (destroyed || tabId.isEmpty()) return false
        val saved = TabStates.take(tabId) ?: return false
        if (webView.url != null || webView.copyBackForwardList().size > 0) return false
        val list = try {
            webView.restoreState(saved.bundle)
        } catch (_: Throwable) {
            null
        }
        if (list == null || list.size == 0) return false
        navigationUrl = list.currentItem?.url
        typedUrl = saved.typedUrl
        typedHost = saved.typedHost
        history.restore(saved.history)
        pendingUserNav = false
        loadedOnce = false
        redirectInFlight = false
        upgrade = null
        mainHandler.removeCallbacks(upgradeTimeout)
        emitPage()
        return true
    }

    /**
     * Saves this tab's page state (back/forward list, with each entry's scroll position) for when it wakes.
     * A view with no page drops any older state instead. Called before the WebView is torn down. Main thread.
     * https://developer.android.com/reference/android/webkit/WebView#saveState(android.os.Bundle)
     */
    private fun saveForWake() {
        if (tabId.isEmpty() || privateMode) return
        try {
            if (webView.copyBackForwardList().size == 0) {
                TabStates.drop(tabId)
                return
            }
            val bundle = Bundle()
            val list = webView.saveState(bundle)
            if (list == null || list.size == 0) {
                TabStates.drop(tabId)
            } else {
                TabStates.put(tabId, TabStates.Saved(bundle, typedUrl, typedHost, history.snapshot()))
            }
        } catch (_: Throwable) {
            TabStates.drop(tabId)
        }
    }

    /** Loads the url prop the way its source says: a link through the link-tap refusals, a typed address as typed. */
    private fun loadRequested(url: String) {
        if (urlFromLink) loadFromLink(url) else loadTyped(url)
    }

    fun goBack() {
        if (destroyed) return
        startToken++
        // Back leaves fullscreen first (onPage.canGoBack is true while a video is fullscreen).
        if (customView != null) {
            exitFullscreen()
            return
        }
        if (!webView.canGoBack()) return
        cancelUpgrade()
        // Back steps over entries the page added without a tap, to the last one the user made.
        val backForward = webView.copyBackForwardList()
        val steps = BackRules.steps(history.flags(), backForward.currentIndex)
        navigationUrl = backForward.getItemAtIndex(backForward.currentIndex - steps)?.url
        if (steps > 1) webView.goBackOrForward(-steps) else webView.goBack()
    }

    fun goForward() {
        if (destroyed || !webView.canGoForward()) return
        startToken++
        cancelUpgrade()
        val backForward = webView.copyBackForwardList()
        navigationUrl = backForward.getItemAtIndex(backForward.currentIndex + 1)?.url
        webView.goForward()
    }

    fun reload() {
        if (destroyed) return
        startToken++
        // A reload during an https try reloads the https address: give it a fresh clock so it can still fall back.
        armUpgradeTimeout()
        if (webView.url != null) {
            beginReload()
            reloadMainFrame()
        } else {
            requestedUrl?.let {
                beginReload()
                loadRequested(it)
            }
        }
    }

    /**
     * A reload started (pull, menu or command). Sends `start` once; every call restarts the safety timer.
     * The matching `end` comes from endReload(). Main thread.
     */
    private fun beginReload() {
        mainHandler.removeCallbacks(reloadSafety)
        mainHandler.postDelayed(reloadSafety, PULL_SAFETY_MS)
        if (reloadActive) return
        reloadActive = true
        reloadSeenLoading = false
        // A reload from the menu or a command shows the circle too (a pull already has it showing).
        if (refresh.isEnabled && !refresh.isRefreshing) refresh.isRefreshing = true
        onReloadState(mapOf("state" to "start"))
    }

    /** Ends the reload started by beginReload (one `end` per `start`) and stops the spinner. Main thread. */
    private fun endReload() {
        mainHandler.removeCallbacks(reloadSafety)
        if (refresh.isRefreshing) refresh.isRefreshing = false
        if (!reloadActive) return
        reloadActive = false
        reloadSeenLoading = false
        onReloadState(mapOf("state" to "end"))
    }

    private fun reloadMainFrame() {
        navigationUrl = webView.url
        webView.reload()
    }

    fun stop() {
        if (destroyed) return
        startToken++
        navigationUrl = null
        webView.stopLoading()
        // stopLoading does not always end with onPageFinished; the bar must not stay on Stop.
        loading = false
        cancelUpgrade()
        endReload()
        emitPage()
    }

    /** A URL the user typed (or the screen set). Checked for scheme only; blocked and LAN hosts are allowed. */
    fun loadTyped(raw: String) {
        if (destroyed) return
        val url = raw.trim()
        val uri = Uri.parse(url)
        val scheme = uri.scheme?.lowercase()
        if (url != "about:blank" && scheme != "http" && scheme != "https") {
            onRefused(mapOf("url" to url, "reason" to "scheme"))
            return
        }
        typedUrl = url
        typedHost = uri.host?.lowercase()
        startLoad(url)
    }

    /**
     * A deep link or card URL (maglev://browser?url=). It is not typed, so it gets the same
     * main-frame refusals as a link tap (mainFrameRefusal: scheme, ad-blocked host, LAN host) and the refusal
     * notice (onRefused). Any earlier typed allowance of this view is dropped first.
     */
    fun loadFromLink(raw: String) {
        if (destroyed) return
        val url = raw.trim()
        typedUrl = null
        typedHost = null
        val reason = mainFrameRefusal(Uri.parse(url), asked = true)
        if (reason != null) {
            refuse(url, reason)
            return
        }
        startLoad(url)
    }

    /**
     * The load itself, shared by typed and link loads. The caller has already checked the URL. A load Maglev starts with
     * loadUrl never passes shouldOverrideUrlLoading, so the tracking parameters a `$removeparam` rule strips are taken
     * off here, before the https try: the page, the address bar and history all get the clean address. Right after a
     * cold start the lists may not be ready yet; the load then waits for them off the main thread, as the page's own
     * request would, so the first page opened from another app is cleaned too.
     */
    private fun startLoad(url: String) {
        // A private view whose marker couldn't be written loads nothing: its cookies would go unnoticed.
        if (privateRefused) return
        // Once the view has loaded something, a saved state may no longer be restored.
        restoreTried = true
        val token = ++startToken
        if (cleanable(url) && !FilterStore.ready()) {
            thread(name = "maglev-clean-url", isDaemon = true) {
                try {
                    FilterStore.awaitPage(context)
                } catch (_: Throwable) {
                }
                mainHandler.post { if (!destroyed && token == startToken) beginLoad(withoutTracking(url)) }
            }
            return
        }
        beginLoad(withoutTracking(url))
    }

    /** A GET page address the lists may clean: http(s) with blocking on for its site. Main thread. */
    private fun cleanable(url: String): Boolean {
        val uri = Uri.parse(url)
        val scheme = uri.scheme?.lowercase()
        return (scheme == "http" || scheme == "https") && blockingOn(uri.host?.lowercase())
    }

    /** [url] without the tracking parameters a `$removeparam` rule strips, or [url] itself. Main thread. */
    private fun withoutTracking(url: String): String = if (cleanable(url)) FilterStore.rewriteUrl(url, url) ?: url else url

    private fun beginLoad(url: String) {
        // A new load: its own script redirects are part of the page until it has finished once.
        loadedOnce = false
        // loadUrl never calls shouldOverrideUrlLoading, so a typed or reloaded address must drop the last redirect's marker here.
        redirectTarget = null
        redirectInFlight = false
        pendingUserNav = true
        failedHttpsPending.clear()
        fallbackHttpPending = null
        // A typed http:// address is tried as https:// first; this load replaces any earlier try.
        val https = httpsTryFor(url)
        val host = HttpsFirst.hostOf(https)
        upgrade = if (https != null && host != null) HttpsTry(host, https, url) else null
        armUpgradeTimeout()
        loadMain(https ?: url)
    }

    /** The https try for [url], or null when "Try https first" is off. Every other HttpsFirst rule still applies. */
    private fun httpsTryFor(url: String, method: String = "GET"): String? =
        if (httpsFirst) HttpsFirst.upgrade(url, fallbackHostsInUse(), method) else null

    /** Private tabs keep their own fallback hosts so normal tabs can't observe what was visited. */
    private fun fallbackHostsInUse(): MutableSet<String> = if (privateMode) privateFallbackHosts else httpsFallbackHosts

    /**
     * Loads a held redirect the user said yes to. Not typed, so the refusals (scheme, blocked host, LAN)
     * still apply. The redirect rule does not hold this exact URL again.
     */
    fun followRedirect(raw: String, promise: Promise) {
        if (destroyed) {
            promise.reject("VIEW_GONE", "The browser was closed.", null)
            return
        }
        val url = raw.trim()
        startToken++
        val reason = mainFrameRefusal(Uri.parse(url), asked = true)
        if (reason != null) {
            refuse(url, reason)
        } else {
            cancelUpgrade()
            val clean = withoutTracking(url)
            val https = httpsTryFor(clean)
            val host = HttpsFirst.hostOf(https)
            if (https != null && host != null) {
                upgrade = HttpsTry(host, https, clean)
                armUpgradeTimeout()
                followAllowUrl = https
                loadMain(https)
            } else {
                followAllowUrl = clean
                loadMain(clean)
            }
        }
        promise.resolve(null)
    }

    /**
     * Opens an intent:, market:, tel:, mailto: or custom-scheme URL in another app. Only called after the user
     * said yes (or the policy allows). Never throws: a failure is `opened:false`.
     */
    fun openApp(raw: String, promise: Promise) {
        if (destroyed) {
            promise.reject("VIEW_GONE", "The browser was closed.", null)
            return
        }
        val source = docUrl ?: sourceUrl()
        val (opened, fallback) = startApp(raw.trim())
        val fallbackBlocked = fallback != null && blockAppFallback(fallback, source)
        promise.resolve(mapOf("opened" to opened, "fallbackUrl" to fallback.takeUnless { fallbackBlocked }, "fallbackBlocked" to fallbackBlocked))
    }

    /** Returns (opened, fallbackUrl). Never throws. */
    private fun startApp(url: String): Pair<Boolean, String?> {
        var fallback: String? = null
        try {
            val scheme = Uri.parse(url).scheme?.lowercase() ?: return Pair(false, null)
            if (scheme in NEVER_START_SCHEMES) return Pair(false, null)
            val intent: Intent
            if (scheme == "intent") {
                intent = try {
                    Intent.parseUri(url, Intent.URI_INTENT_SCHEME)
                } catch (_: URISyntaxException) {
                    return Pair(false, null)
                }
                fallback = intent.getStringExtra("browser_fallback_url")?.takeIf { isWebUrl(it) }
                // The page chose these fields: drop the ones that could aim the intent at a specific component.
                intent.addCategory(Intent.CATEGORY_BROWSABLE)
                intent.component = null
                intent.selector = null
                intent.clipData = null
                intent.removeExtra("browser_fallback_url")
                // Never aim a page's intent at Maglev itself.
                if (intent.`package` == context.packageName) return Pair(false, fallback)
                val dataScheme = intent.data?.scheme?.lowercase()
                if (dataScheme != null && (dataScheme in DANGEROUS_SCHEMES || dataScheme == "maglev")) return Pair(false, fallback)
            } else {
                intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                intent.addCategory(Intent.CATEGORY_BROWSABLE)
            }
            // The page chose the flags. Clear them all (every FLAG_GRANT_*, CLEAR_TASK...) and keep only NEW_TASK.
            intent.flags = 0
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            return Pair(true, null)
        } catch (_: ActivityNotFoundException) {
            return Pair(false, fallback)
        } catch (_: Throwable) {
            return Pair(false, fallback)
        }
    }

    private fun isWebUrl(u: String): Boolean {
        val s = Uri.parse(u).scheme?.lowercase()
        return s == "http" || s == "https"
    }

    fun scan() {
        if (destroyed || webView.url == null) return
        webView.evaluateJavascript(PageScan.scanScript(nonce.ifEmpty { newNonce() }), null)
        if (mediaHitJs.isNotEmpty()) webView.evaluateJavascript(mediaHitJs, null)
        webView.evaluateJavascript(PageScan.RESCAN_JS, null)
    }

    /**
     * Forget what this document reported and scan again. Idempotent. A page still loading is scanned
     * when the load ends. A destroyed view rejects with VIEW_GONE.
     */
    fun resetFound(promise: Promise) {
        if (destroyed) {
            promise.reject("VIEW_GONE", "The browser was closed.", null)
            return
        }
        tracker.clear()
        val again = synchronized(sniffed) { ArrayList(sniffed) }
        if (again.isNotEmpty()) {
            for (item in again) tracker.add(item)
            scheduleFlush()
        }
        if (loading) scanAfterLoad = true else scan()
        promise.resolve(null)
    }

    /** True when both URLs are the same document: scheme, host, path and query equal, fragment ignored. */
    private fun sameDocument(a: String?, b: String?): Boolean {
        if (a == null || b == null) return a == b
        val x = Uri.parse(a)
        val y = Uri.parse(b)
        return x.scheme.equals(y.scheme, ignoreCase = true) &&
            x.host.equals(y.host, ignoreCase = true) &&
            x.path.orEmpty() == y.path.orEmpty() &&
            x.query.orEmpty() == y.query.orEmpty()
    }

    fun clearData(cookies: Boolean, cache: Boolean) {
        if (destroyed) return
        BrowserData.clear(context, webView, cookies, cache) { }
    }

    /** Forgets this screen's back/forward list (history is cleared from the history screen's side too). Main thread. */
    fun clearHistoryList() {
        if (destroyed) return
        webView.clearHistory()
    }

    /** Called by React Native when the view is dropped (OnViewDestroys). */
    fun destroyBrowser() {
        if (destroyed) return
        saveForWake()
        destroyed = true
        liveViews.remove(this)
        privateFallbackHosts.clear()
        mainHandler.removeCallbacksAndMessages(null)
        fileJobs.abortAll()
        for (c in captures.toList()) destroyCapture(c)
        exitFullscreen()
        tearDown(webView)
        // After the WebView is gone: the profile's folder is deleted at the next start, and the last private view on a
        // phone without profiles starts the cleanup that signs the browser out.
        releasePrivacy()
    }

    /** Stops and destroys one pop-up capture view. Safe to call twice. Main thread. */
    private fun destroyCapture(c: WebView) {
        if (!captures.remove(c)) return
        try {
            c.stopLoading()
            c.destroy()
        } catch (_: Throwable) {
        }
    }

    // endregion

    // region WebView setup

    private fun createWebView(): WebView {
        // Hardware key presses (dispatchKeyEvent) and IME actions or keys (InputConnection) count as user input.
        // https://developer.android.com/reference/android/view/View#dispatchKeyEvent(android.view.KeyEvent)
        // https://developer.android.com/reference/android/view/inputmethod/InputConnectionWrapper
        val w = object : WebView(context) {
            override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                if (event.action == KeyEvent.ACTION_DOWN || event.action == KeyEvent.ACTION_UP) noteKey(event.keyCode)
                return super.dispatchKeyEvent(event)
            }

            override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
                val base = super.onCreateInputConnection(outAttrs) ?: return null
                return object : InputConnectionWrapper(base, true) {
                    override fun sendKeyEvent(event: KeyEvent): Boolean {
                        noteKey(event.keyCode)
                        return super.sendKeyEvent(event)
                    }

                    override fun performEditorAction(editorAction: Int): Boolean {
                        noteKey(KeyEvent.KEYCODE_ENTER)
                        return super.performEditorAction(editorAction)
                    }
                }
            }
        }
        // Before anything else touches the WebView: setProfile throws after a navigation or evaluateJavascript.
        if (privateMode) applyPrivate(w)
        // Black hides the white flash before a page paints. Old WebViews (Android 8 and 9) show this colour
        // through any page without its own background, which turns plain pages black, so they get white.
        w.setBackgroundColor(if (supportsDarkPages()) Color.BLACK else Color.WHITE)
        val s = w.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.setSupportMultipleWindows(true)
        // Untapped window.open must reach onCreateWindow so the view can decide (ask, block or allow).
        s.javaScriptCanOpenWindowsAutomatically = true
        s.mediaPlaybackRequiresUserGesture = true
        s.setSupportZoom(true)
        s.builtInZoomControls = true
        s.displayZoomControls = false
        s.textZoom = textZoom
        s.cacheMode = if (privateMode) WebSettings.LOAD_NO_CACHE else WebSettings.LOAD_DEFAULT
        applyDarkPages(w)
        w.setFindListener { ordinal, total, done ->
            if (!destroyed) onFindResult(mapOf("active" to ordinal, "total" to total, "done" to done))
        }
        s.useWideViewPort = true
        s.loadWithOverviewMode = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) s.setSafeBrowsingEnabled(true)
        // Pull request builds only (an app id of its own, never the released app): pages can be inspected over USB
        // with chrome://inspect, and every blocked request is logged, so a page broken by blocking can be traced.
        if (context.packageName == PR_PACKAGE) {
            prBuild = true
            WebView.setWebContentsDebuggingEnabled(true)
        }
        if (defaultUserAgent.isEmpty()) defaultUserAgent = s.userAgentString
        val ua = if (desktopMode) desktopUserAgent(defaultUserAgent) else defaultUserAgent
        s.userAgentString = ua
        currentUserAgent = ua

        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(w, !blockThirdPartyCookies)

        w.addJavascriptInterface(bridge, PageScan.BRIDGE_NAME)
        w.addJavascriptInterface(fileJobs.bridge, PageFileJobs.BRIDGE_NAME)
        // Element hiding: the start script and its bridge, before the first load so every frame gets them.
        cosmetic.install(w)
        installStreamSniff(w)
        applyGpcScript(w)
        installFileHook(w)
        w.webViewClient = browserClient()
        // After applyPrivate: a private tab's service workers live in its own profile and need the check there too.
        watchServiceWorkers(w)
        w.webChromeClient = chromeClient()
        w.setDownloadListener { url, userAgent, contentDisposition, mimeType, contentLength ->
            onDownload(url, userAgent, contentDisposition, mimeType, contentLength)
        }
        // Long press on a link or image opens the screen's menu instead of the system one.
        w.setOnLongClickListener { v -> onLongPressed(v as WebView) }
        // Let the page scroll inside React Native parents.
        w.setOnTouchListener { _, ev ->
            requestDisallowInterceptTouchEvent(true)
            // A new touch ends the hold a long press put on pull to reload (the selection is gone or being edited with handles).
            if (ev.actionMasked == MotionEvent.ACTION_DOWN) selectionHold = false
            noteTouch(ev.actionMasked)
            false
        }
        return w
    }

    private fun desktopUserAgent(ua: String): String =
        ua.replace(Regex("\\(Linux; Android[^)]*\\)"), "(X11; Linux x86_64)").replace(" Mobile", "")

    private fun applyUserAgent() {
        if (destroyed) return
        val ua = if (desktopMode) desktopUserAgent(defaultUserAgent) else defaultUserAgent
        webView.settings.userAgentString = ua
        currentUserAgent = ua
    }

    private fun tearDown(w: WebView) {
        try {
            w.stopLoading()
            w.removeJavascriptInterface(PageScan.BRIDGE_NAME)
            w.removeJavascriptInterface(PageFileJobs.BRIDGE_NAME)
            w.setWebChromeClient(null)
            w.webViewClient = WebViewClient()
            (w.parent as? ViewGroup)?.removeView(w)
            w.destroy()
        } catch (_: Throwable) {
            // Already gone.
        }
    }

    /** The renderer died: build a fresh WebView. It stays blank until the screen asks for a reload. */
    private fun recreateAfterCrash(dead: WebView) {
        if (destroyed || dead !== webView) return
        swapWebView(dead)
        onCrashed(emptyMap())
        emitPage()
    }

    /**
     * Tears [dead] down and builds a fresh WebView in the profile [privateMode] now calls for (the crash path and the
     * private-mode change share it). The new one stays blank until something loads it.
     */
    private fun swapWebView(dead: WebView) {
        exitFullscreen()
        tearDown(dead)
        resetPageState()
        webView = createWebView()
        webHolder.addView(webView, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        endReload()
        loadedOnce = false
        redirectInFlight = false
        navigationUrl = null
        history.clear()
        pendingUserNav = false
        upgrade = null
        mainHandler.removeCallbacks(upgradeTimeout)
        failedHttpsPending.clear()
        fallbackHttpPending = null
        if (!active) webView.onPause()
        loading = false
        progress = 0
    }

    // endregion

    // region Events

    private fun emitPage() {
        if (destroyed) return
        val w = webView
        val url = w.url ?: ""
        curUrl = url
        val liveTitle = w.title ?: ""
        curTitle = if (titleStale) "" else liveTitle
        // The reload ends once the page it started has been seen loading and has finished.
        if (reloadActive) {
            if (loading) {
                reloadSeenLoading = true
            } else if (reloadSeenLoading) {
                endReload()
            }
        }
        onPage(
            mapOf(
                "url" to url,
                "title" to liveTitle,
                "canGoBack" to (customView != null || w.canGoBack()),
                "canGoForward" to w.canGoForward(),
                "loading" to loading,
                "progress" to progress,
                "secure" to (url.startsWith("https://", ignoreCase = true) && sslRefusedUrl != url),
                "sslRefused" to (sslRefusedUrl != null),
                "userAgent" to w.settings.userAgentString,
                "visitExempt" to (exemptSite != null),
            ),
        )
    }

    private fun scheduleFlush() {
        if (destroyed) return
        if (!flushScheduled.compareAndSet(false, true)) return
        val wait = maxOf(0L, FLUSH_MS - (SystemClock.uptimeMillis() - lastFlush))
        mainHandler.postDelayed(flushRunnable, wait)
    }

    /** Sends new items and the blocked count. Runs on the main thread, at most once every [FLUSH_MS]. */
    private fun flush() {
        flushScheduled.set(false)
        lastFlush = SystemClock.uptimeMillis()
        if (destroyed) return
        val items = tracker.drain()
        if (items.isNotEmpty()) onFound(mapOf("items" to items.map { it.toMap() }))
        val p = blockedPage.get()
        val t = blockedTotal.get()
        if (p != lastSentPage || t != lastSentTotal) {
            lastSentPage = p
            lastSentTotal = t
            onBlockedCount(mapOf("page" to p, "total" to t, "view" to viewId))
        }
    }

    private fun refuse(url: String, reason: String) {
        onRefused(mapOf("url" to url, "reason" to reason))
    }

    // endregion

    // region Page state

    private fun newNonce(): String {
        val n = java.util.UUID.randomUUID().toString().replace("-", "")
        nonce = n
        return n
    }

    private fun resetPageState() {
        tracker.clear()
        sniffGate.clear()
        synchronized(sniffed) { sniffed.clear() }
        sniffBlobNoted = false
        streamFound = false
        blockedPage.set(0)
        hlsSeen = false
        newNonce()
        lastSentPage = 0
        onBlockedCount(mapOf("page" to 0, "total" to blockedTotal.get(), "view" to viewId))
        lastSentTotal = blockedTotal.get()
    }

    private fun hostAllowsAds(host: String?): Boolean {
        if (host == null) return false
        val h = host.lowercase()
        return allowHosts.any { h == it || h.endsWith(".$it") }
    }

    /** Blocking applies to a page on [host]: the main switch is on, the site isn't in Allowed sites, the visit isn't exempt. */
    private fun blockingOn(host: String?): Boolean {
        if (!adBlock || hostAllowsAds(host)) return false
        val exempt = exemptSite
        return exempt == null || !RegistrableHost.sameSite(host, exempt)
    }

    private fun postBlockedPage(url: String, reason: String, list: String?) {
        mainHandler.post { if (!destroyed) onBlockedPage(mapOf("url" to url, "reason" to reason, "list" to list)) }
    }

    /**
     * Pull request builds only: one logcat line per finished load saying whether the file hook and its bridge are in the
     * page, so "nothing happened" on a download button can be told apart from a page the hook never reached.
     */
    private fun traceFileHook(view: WebView) {
        if (!prBuild) return
        view.evaluateJavascript("(window.__maglevBS?'hook in page':'hook missing')+', bridge '+typeof window.${PageFileJobs.BRIDGE_NAME}") { r ->
            Log.i(FILE_TAG, "page loaded: ${r ?: "no answer"}")
        }
    }

    private fun injectScripts(view: WebView) {
        // Main frame only: evaluateJavascript does not reach sub-frames.
        val n = nonce.ifEmpty { newNonce() }
        view.evaluateJavascript(PageScan.scanScript(n), null)
        view.evaluateJavascript(fileJobs.script(), null)
        if (mediaHitJs.isNotEmpty()) view.evaluateJavascript(mediaHitJs, null)
        // A WebView without document-start scripts gets the same script late (main frame only), once per document.
        if (!cosmetic.startScriptActive && blockingOn(pageHost)) {
            view.evaluateJavascript(CosmeticScripts.start(withHider = true, once = true), null)
        }
    }

    /**
     * Registers [StreamSniff.SCRIPT] in every frame, in the isolated world. A WebView without isolated worlds gets
     * nothing: the page's world would let any page send fake playlists, and the address-based checks still run.
     */
    private fun installStreamSniff(w: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD)) return
        var listener = false
        try {
            val rules = setOf("*")
            val world = WebViewCompat.getExecutionWorld(w, CosmeticScripts.WORLD_NAME)
            WebViewCompat.addWebMessageListener(w, StreamSniff.WORLD_OBJECT, rules, world) { _, m, origin, main, _ ->
                onSniffMessage(m.data, origin, main)
            }
            listener = true
            WebViewCompat.addJavaScriptOnEvent(w, StreamSniff.SCRIPT, WebViewCompat.INJECTION_EVENT_DOCUMENT_START, rules, world)
        } catch (t: Throwable) {
            Log.w("MaglevBrowserView", "stream sniff not registered: ${t.message}")
            if (listener) try { WebViewCompat.removeWebMessageListener(w, StreamSniff.WORLD_OBJECT) } catch (_: Throwable) {}
        }
    }

    /** A playlist a frame fetched, found by its response type, or a player frame's blob: video. Main thread. */
    private fun onSniffMessage(data: String?, origin: Uri?, isMainFrame: Boolean) {
        if (destroyed) return
        val m = StreamSniff.parse(data) ?: return
        if (m.blob) {
            // The main frame's own blob: video is the page scan's to report.
            if (!isMainFrame && !sniffBlobNoted) {
                sniffBlobNoted = true
                // The note says the player can't be saved, which is wrong once its playlist is in the tray. The
                // playlist usually arrives before the video has metadata, but its message may trail; wait a moment.
                val page = nonce
                mainHandler.postDelayed({
                    if (!destroyed && page == nonce && !streamFound) onPageNote(mapOf("note" to "blob"))
                }, BLOB_NOTE_WAIT_MS)
            }
            return
        }
        val url = m.url ?: return
        val c = FoundClassifier.classifyByMime(url, m.mime) ?: return
        if (!sniffGate.admit(url)) return
        if (c.stream == "hls") hlsSeen = true
        streamFound = true
        val seen = recentHeaders.get(url)
        val referer = StreamSniff.refererFor(seen, origin?.toString(), curUrl)
        val ua = seen?.userAgent ?: currentUserAgent.takeIf { it.isNotEmpty() }
        val item = FoundClassifier.item(url, c, "stream-sniff", curUrl, curTitle, mime = m.mime, referer = referer, userAgent = ua) ?: return
        Log.i("MaglevBrowserView", "stream found by type: ${FoundClassifier.forLog(url)}")
        tracker.setPageUserAgents(null, currentUserAgent)
        synchronized(sniffed) { if (sniffed.size < MAX_SNIFFED) sniffed.add(item) }
        if (tracker.add(item)) scheduleFlush()
    }

    private fun onScanReport(json: String) {
        // Runs on a WebView bridge thread. The report is untrusted: parse() checks nonce, size and fields.
        val report = PageScan.parse(json, nonce) ?: return
        var added = false
        if (report.userAgent != null && tracker.setPageUserAgents(report.userAgent, currentUserAgent)) added = true
        for (e in report.entries) {
            val item = PageScan.toItem(e, curUrl, curTitle) ?: continue
            if (tracker.add(item)) added = true
        }
        if (added) scheduleFlush()
        if (report.eme) mainHandler.post { if (!destroyed) onPageNote(mapOf("note" to "drm")) }
        if (report.blob) mainHandler.post { if (!destroyed) onPageNote(mapOf("note" to "blob")) }
    }

    private fun onDownload(url: String?, userAgent: String?, disposition: String?, mime: String?, length: Long) {
        if (destroyed || url == null) return
        // A file the page built itself has no address to fetch: it is copied out of the page (blob:) or decoded (data:).
        val isBlob = url.startsWith("blob:", ignoreCase = true)
        if (isBlob || url.startsWith("data:", ignoreCase = true)) {
            if (loading) {
                loading = false
                emitPage()
            }
            if (isBlob) fileJobs.fromBlobDownload(url, disposition, mime) else fileJobs.fromDataDownload(url, disposition)
            return
        }
        val norm = FoundClassifier.normalize(url) ?: return
        val cleanMime = mime?.takeIf { it.isNotBlank() && it != "application/octet-stream" }
        val name = URLUtil.guessFileName(norm, disposition, mime)
        val size = if (length > 0) length else null
        // A navigation that became a download never reaches onPageFinished.
        if (loading) {
            loading = false
            emitPage()
        }
        // A download counts as asked for when the user typed or tapped to get it. Otherwise it only joins the Files list.
        // The tap vouches for the same document for 30 s (and while its load is in flight).
        val tapped = DownloadRules.tapped(tapAge(), dlTapUses, pendingUserNav, vouchEpoch == docEpoch, loading)
        dlTapUses++
        pendingUserNav = false
        onDownloadRequest(
            mapOf(
                "tapped" to tapped,
                "url" to norm,
                "mime" to mime?.takeIf { it.isNotBlank() },
                "size" to size?.toDouble(),
                "name" to name,
                "userAgent" to (userAgent ?: webView.settings.userAgentString),
                "referer" to (webView.url ?: curUrl).ifEmpty { null },
            ),
        )
        // Leave referer null here (pageUrl already covers it) so a later network hit's iframe Referer wins merge.
        val ua = (userAgent ?: webView.settings.userAgentString).ifEmpty { null }
        val c = FoundClassifier.classifyPage(norm) ?: Classified(kindFromMime(cleanMime), FoundClassifier.extensionOf(norm), null, false)
        val item = FoundClassifier.item(norm, c, "download", curUrl, curTitle, mime = cleanMime, size = size, userAgent = ua)
        if (item != null && tracker.add(item)) scheduleFlush()
    }

    private fun kindFromMime(mime: String?): String = when {
        mime == null -> "other"
        mime.startsWith("video/") -> "video"
        mime.startsWith("audio/") -> "audio"
        mime.startsWith("image/") -> "image"
        mime == "application/pdf" || mime.startsWith("text/") -> "document"
        else -> "other"
    }

    // endregion

    // region Navigation rules

    private fun isTyped(uri: Uri): Boolean {
        val t = typedUrl ?: return false
        if (FoundClassifier.normalize(t) != null && FoundClassifier.normalize(t) == FoundClassifier.normalize(uri.toString())) return true
        // Moving around inside the site the user typed (a NAS login page, a router menu) stays allowed.
        val th = typedHost ?: return false
        return uri.host?.equals(th, ignoreCase = true) == true
    }

    /**
     * The refusal reason for a main-frame navigation to [uri], or null when it may load. A page the filter lists block is
     * refused only when nobody asked for it ([asked] false: a script's jump, a new window); a tapped link or a link
     * handed to Maglev loads, and shouldInterceptRequest shows the blocked page in its place.
     */
    private fun mainFrameRefusal(uri: Uri, asked: Boolean): String? {
        val scheme = uri.scheme?.lowercase()
        if (scheme == "about") return if (uri.toString() == "about:blank") null else "scheme"
        if (scheme != "http" && scheme != "https") return "scheme"
        if (isTyped(uri)) return null
        val host = uri.host
        if (!asked && blockingOn(host) && FilterStore.check(uri.toString(), uri.toString(), "document", "GET") == 1) return "popup"
        if (LocalHost.isLanHost(host)) return "local"
        return null
    }

    /** Remembers when the user last tapped, so a pop-up or a jump to another site can be told from a tap on a real link. */
    private fun noteTouch(action: Int) {
        if (action == android.view.MotionEvent.ACTION_DOWN) {
            tapUses = 0
            entryTapUses = 0
            dlTapUses = 0
            tapAt = 0L
        } else if (action == android.view.MotionEvent.ACTION_UP) {
            tapAt = SystemClock.uptimeMillis()
            vouchEpoch = docEpoch // the tap vouches for this document
            activation.arm() // counts as user activation for Back history
        }
    }

    /** A key press reached the page (hardware key or IME). Enter and D-pad centre are user activation and count as input for the 1 s gesture rule for main-frame jumps. */
    private fun noteKey(keyCode: Int) {
        keyAt = SystemClock.uptimeMillis()
        if (ActivationLatch.isActivationKey(keyCode)) {
            activation.arm() // counts as user activation for Back history
            vouchEpoch = docEpoch // the tap vouches for this document
            tapUses = 0 // a new key press is a new input for the 1 s gesture rule for main-frame jumps
        }
    }

    /** Milliseconds since the last touch ended or key was pressed, whichever is newer; null when neither happened. */
    private fun inputAge(): Long? {
        val t = tapAge()
        val k = if (keyAt == 0L) null else SystemClock.uptimeMillis() - keyAt
        return if (t == null) k else if (k == null) t else minOf(t, k)
    }

    /** Milliseconds since the last tap ended, or null when there was none (or a touch is still down). */
    private fun tapAge(): Long? = if (tapAt == 0L) null else SystemClock.uptimeMillis() - tapAt

    private fun recentTap(): Boolean = tapAge()?.let { it in 0..PopupRules.TAP_MS } == true

    /** Writes the history entry WebView just made, with whether the user made it. */
    private fun recordHistory(url: String) {
        val index = webView.copyBackForwardList().currentIndex
        val key = HttpsFirst.historyKey(url)
        if (key in failedHttpsPending) {
            // The failed https try's error page: never a Back stop, and it must not use up the user's navigation,
            // which belongs to the http page loading next.
            failedHttpsPending.remove(key)
            history.visited(url, index, false)
            history.skipIfUrl(url)
            return
        }
        if (fallbackHttpPending == key) {
            fallbackHttpPending = null
            failedHttpsPending.clear()
        }
        // User-made when any user activation happened since the previous entry, not only within 3 s.
        val activated = activation.take()
        val userMade = pendingUserNav || activated
        pendingUserNav = false
        history.visited(url, index, userMade)
    }

    /**
     * The try is done only when an https page on one of its hosts shows. A late callback for the previous http page
     * says nothing about the try and must leave it (and its timer) alone.
     */
    private fun endTryIfCommitted(url: String?) {
        val up = upgrade ?: return
        if (url != null && url.startsWith("https://", ignoreCase = true) && up.owns(url)) cancelUpgrade()
    }

    /** Cancels any pending https-first upgrade and its timeout. */
    private fun cancelUpgrade() {
        upgrade = null
        mainHandler.removeCallbacks(upgradeTimeout)
    }

    /**
     * The https try failed (error, certificate, timeout or a redirect loop): load the original http address and, when
     * the device is online, never upgrade that host again this session. An offline failure says nothing about the
     * site, so the host is not remembered. The posted loadUrl does not go through shouldOverrideUrlLoading or
     * startLoad, so this http load is not upgraded a second time and cannot loop.
     */
    private fun fallBackToHttp(failedUrl: String? = null) {
        val up = upgrade ?: return
        cancelUpgrade()
        if (isOnline()) fallbackHostsInUse().add(up.host)
        // The failed https page (the first try or a redirect hop) must not be a Back stop, and the http load is still
        // the user's request.
        for (u in setOfNotNull(up.httpsUrl, up.lastHttps, failedUrl)) {
            history.skipIfUrl(u)
            failedHttpsPending.add(HttpsFirst.historyKey(u))
        }
        fallbackHttpPending = HttpsFirst.historyKey(up.httpUrl)
        pendingUserNav = true
        mainHandler.post { if (!destroyed) loadMain(up.httpUrl) }
    }

    /** Starts the clock for the https try in [upgrade] (none when there is no try). Redirect hops do not restart it. */
    private fun armUpgradeTimeout() {
        mainHandler.removeCallbacks(upgradeTimeout)
        if (upgrade != null) mainHandler.postDelayed(upgradeTimeout, HttpsFirst.TRY_MS)
    }

    private fun onUpgradeTimeout() {
        if (destroyed || upgrade == null) return
        fallBackToHttp()
    }

    /**
     * True when the device has a validated internet connection. ConnectivityManager.getNetworkCapabilities needs
     * ACCESS_NETWORK_STATE, which the manifest declares.
     * https://developer.android.com/reference/android/net/ConnectivityManager#getNetworkCapabilities(android.net.Network)
     */
    private fun isOnline(): Boolean = try {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val caps = cm.getNetworkCapabilities(cm.activeNetwork)
        caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    } catch (_: Exception) {
        true
    }

    /** True when the last tap ended recently on a link that leads to [host]'s site ("*": an image link, address unknown). */
    private fun tappedLinkTo(host: String?): Boolean {
        if (tapAt == 0L || SystemClock.uptimeMillis() - tapAt > PopupRules.TAP_MS) return false
        val hit = webView.hitTestResult
        val linkHost = when (hit.type) {
            WebView.HitTestResult.SRC_ANCHOR_TYPE -> hit.extra?.let { Uri.parse(it).host?.lowercase() }
            WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> "*"
            else -> null
        }
        return PopupRules.tapMatchesLink(linkHost, host)
    }

    /** Tap trust for a window or a jump to [host]; counts it so a second one from the same tap is not trusted. */
    private fun trustTap(gesture: Boolean, host: String?, jump: Boolean = false): Boolean {
        // A main-frame jump with a gesture within 1 s of a touch or key press is trusted off-link too.
        val ok = PopupRules.trusted(gesture, RegistrableHost.same(host, currentHost()), tappedLinkTo(host), tapUses) ||
            (jump && NavRules.trustedJump(gesture, tapUses, inputAge()))
        if (gesture) tapUses++
        return ok
    }

    private fun currentHost(): String? = webView.url?.let { Uri.parse(it).host } ?: pageHost

    private fun hostAllowsPopups(host: String?): Boolean = PopupRules.hostListed(host, popupAllowHosts)

    private fun hostBlocksPopups(host: String?): Boolean = PopupRules.hostListed(host, popupBlockHosts)

    /** T4 for the page now showing. [gesture] is the trusted-tap flag (see trustTap). */
    private fun decide(gesture: Boolean, kind: String): String {
        val page = currentHost() ?: pageHost
        return PopupRules.decide(popupPolicy, hostAllowsPopups(page), hostBlocksPopups(page), gesture, kind)
    }

    private fun sourceUrl(): String = webView.url ?: curUrl

    /** onPopupBlocked {url, kind, sourceUrl}: sourceUrl is the page that tried to open the target. */
    private fun emitBlocked(url: String, kind: String, source: String = sourceUrl(), canOpenSiteRedirectOnce: Boolean? = null) {
        val event = mutableMapOf<String, Any?>("url" to url, "kind" to kind, "sourceUrl" to source)
        if (canOpenSiteRedirectOnce != null) event["siteRedirect"] = mapOf("canOpenOnce" to canOpenSiteRedirectOnce)
        onPopupBlocked(event)
    }

    /**
     * [gesture] is the page's own flag for a window (`isUserGesture` of `onCreateWindow`), sent only for a window so the
     * screen can tell a tapped one from a script's; [openerTabId] names this view's tab for the child it may open.
     */
    private fun emitRequest(url: String, kind: String, gesture: Boolean = false, blocked: Boolean = false) {
        val m = linkedMapOf<String, Any?>("url" to url, "kind" to kind, "sourceUrl" to sourceUrl())
        if (kind == "window") {
            m["gesture"] = gesture
            m["blocked"] = blocked
            m["openerTabId"] = tabId
        }
        onPopupRequest(m)
    }

    /** True for a scheme that hands the URL to another app, as opposed to web, magnet and the always-refused ones. */
    private fun isAppScheme(scheme: String?): Boolean =
        scheme != null && scheme != "http" && scheme != "https" && scheme != "about" && scheme != "magnet" &&
            scheme !in DANGEROUS_SCHEMES

    /** A main-frame navigation to another app's scheme. */
    private fun handleAppNavigation(url: String, gesture: Boolean, source: String) {
        when (decide(gesture, "app")) {
            PopupRules.OPEN -> {
                val r = startApp(url)
                // Same as the card's Open: an app that isn't there falls back to the page the link offers.
                val fb = r.second
                if (!r.first && fb != null && mainFrameRefusal(Uri.parse(fb), asked = gesture) == null && !blockAppFallback(fb, source)) {
                    followAllowUrl = fb
                    loadMain(fb)
                }
            }
            PopupRules.ASK -> emitRequest(url, "app")
            else -> emitBlocked(url, "app")
        }
    }

    private fun blockAppFallback(url: String, source: String): Boolean {
        val from = HttpsFirst.hostOf(source)
        val to = HttpsFirst.hostOf(url)
        if (NavRules.allowsRedirect(from, to, redirectBlockHosts, redirectAllowPairs)) return false
        if (!NavRules.blocksRedirect(from, to, redirectBlockHosts, serverRedirect = true) { false }) return false
        stopSiteRedirect(url, "redirect", source, canOpenOnce = true, serverRedirect = false)
        return true
    }

    private fun stopSiteRedirect(url: String, kind: String, source: String, canOpenOnce: Boolean, serverRedirect: Boolean) {
        emitBlocked(url, kind, source, canOpenSiteRedirectOnce = canOpenOnce)
        redirectInFlight = false
        pendingUserNav = false
        vouchCarry = false
        if (serverRedirect) {
            followAllowUrl = null
            stop()
        }
    }

    /** A new window the page asked for. Main thread. */
    private fun handleNewWindow(raw: String, gesture: Boolean) {
        val url = raw.trim()
        if (url.isEmpty() || url.equals("about:blank", ignoreCase = true)) return
        // A new window to a page the lists block is almost always a pop-under ad: refused, tap or not.
        val reason = mainFrameRefusal(Uri.parse(url), asked = false)
        if (reason != null) {
            refuse(url, reason)
            return
        }
        // A tap only opens a window freely when it was on a link to that site (or the site is the page's own), and only
        // the first window of a tap. Overlay taps and a burst of windows from one tap follow the pop-up setting instead.
        if (trustTap(gesture, Uri.parse(url).host)) {
            onNewWindow(mapOf("url" to url, "gesture" to true, "openerTabId" to tabId))
            return
        }
        when (decide(false, "window")) {
            PopupRules.OPEN -> onNewWindow(mapOf("url" to url, "gesture" to false, "openerTabId" to tabId))
            PopupRules.ASK -> emitRequest(url, "window", gesture)
            // A tapped window the policy refuses still reaches the screen: a sign-in tab opens it ("Continue with
            // Google" is a window.open), any other tab counts it as blocked there. Only the screen knows which tab it is.
            else -> if (gesture) emitRequest(url, "window", true, blocked = true) else emitBlocked(url, "window")
        }
    }

    /** Long press on a link or image. Returns true only when it emits, which suppresses the system menu. */
    private fun onLongPressed(w: WebView): Boolean {
        if (destroyed || !active || w !== webView) return false
        val hit = w.hitTestResult
        val extra = hit.extra
        when (hit.type) {
            WebView.HitTestResult.SRC_ANCHOR_TYPE -> {
                if (!isLongPressUrl(extra, allowMagnet = true)) return false
                requestLinkDetails(w, "link", extra, null)
                return true
            }
            WebView.HitTestResult.IMAGE_TYPE -> {
                if (!isLongPressUrl(extra, allowMagnet = false)) return false
                emitLongPress("image", null, extra, null)
                return true
            }
            WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> {
                if (!isLongPressUrl(extra, allowMagnet = false)) return false
                requestLinkDetails(w, "imageLink", null, extra)
                return true
            }
            else -> {
                // Usually UNKNOWN_TYPE over a <video>. The listener must answer now, so it answers false (a text
                // selection starts as usual) and asks the page script, which cached the hit on touch start. The page
                // script also cancels its own contextmenu event on a hit, so no system menu opens over the video.
                selectionHold = true
                askMediaHit(w)
                return false
            }
        }
    }

    /** Calls window.__maglevMediaHit() and emits onMediaHit when it returns a maglev-media-hit payload. */
    private fun askMediaHit(w: WebView) {
        w.evaluateJavascript("window.__maglevMediaHit && window.__maglevMediaHit()") { value ->
            if (destroyed || w !== webView || value.isNullOrEmpty() || value == "null") return@evaluateJavascript
            try {
                // The callback value is a JSON string literal: decode it once to get the payload text.
                val payload = JSONTokener(value).nextValue() as? String ?: return@evaluateJavascript
                if (payload.isEmpty() || payload.length > MAX_MEDIA_HIT_CHARS) return@evaluateJavascript
                if (JSONObject(payload).optString("type") != "maglev-media-hit") return@evaluateJavascript
                selectionHold = false
                onMediaHit(mapOf("json" to payload))
            } catch (_: Throwable) {
                // Not a payload: nothing to show.
            }
        }
    }

    private fun isLongPressUrl(u: String?, allowMagnet: Boolean): Boolean {
        if (u.isNullOrBlank()) return false
        val s = Uri.parse(u).scheme?.lowercase()
        return s == "http" || s == "https" || (allowMagnet && s == "magnet")
    }

    /**
     * Asks the WebView for the focused link's url and title (requestFocusNodeHref, "url" key). Emits once: from the
     * answer, or after 400 ms from what the hit test already gave.
     */
    private fun requestLinkDetails(w: WebView, kind: String, fallbackUrl: String?, imageUrl: String?) {
        val emitted = AtomicBoolean(false)
        fun emit(url: String?, title: String?, src: String?) {
            if (!emitted.compareAndSet(false, true) || destroyed) return
            val href = url?.takeIf { isLongPressUrl(it, allowMagnet = true) } ?: fallbackUrl?.takeIf { isLongPressUrl(it, allowMagnet = true) }
            val image = imageUrl ?: src?.takeIf { isLongPressUrl(it, allowMagnet = false) }
            val text = title?.trim()?.takeIf { it.isNotEmpty() }
            when {
                kind == "imageLink" && href == null -> if (image != null) emitLongPress("image", null, image, null)
                kind == "imageLink" -> emitLongPress("imageLink", href, image, text)
                href != null -> emitLongPress("link", href, null, text)
            }
        }
        val reply = Handler(Looper.getMainLooper()) { m ->
            val data = m.data
            emit(data?.getString("url"), data?.getString("title"), data?.getString("src"))
            true
        }
        mainHandler.postDelayed({ emit(null, null, null) }, 400L)
        w.requestFocusNodeHref(reply.obtainMessage())
    }

    private fun emitLongPress(kind: String, url: String?, imageUrl: String?, text: String?) {
        onLongPress(mapOf("kind" to kind, "url" to url, "imageUrl" to imageUrl, "text" to text))
    }

    // endregion

    // region Clients

    private fun browserClient() = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            // Background thread. Touches only thread-safe state.
            if (destroyed) return null
            val uri = request.url ?: return null
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") return null
            val host = uri.host
            val url = uri.toString()
            if (request.isForMainFrame) {
                mainRequestUrl = url
                if (blockingOn(host)) {
                    // A page waits (at most one budget, silently) for an engine built from the lists on now, so it never
                    // loads unblocked. If even the APK's lists can't build, it shows "Blocking couldn't start".
                    if (!FilterStore.awaitPage(context)) {
                        postBlockedPage(url, "couldntStart", null)
                        return blankPage()
                    }
                    // A POST is let through: answering it here would drop its body.
                    if ((request.method ?: "GET").equals("GET", ignoreCase = true)) {
                        if (allowOnceUrl != null && allowOnceUrl == url) {
                            allowOnceUrl = null
                        } else if (FilterStore.check(url, url, "document", "GET") == 1) {
                            postBlockedPage(url, "list", FilterStore.listFor(host))
                            return blankPage()
                        }
                    }
                }
                noteNetwork(url, request.requestHeaders, mainFrame = true)
                return null
            }
            val page = pageHost
            val source = docUrl ?: page?.let { "https://$it/" } ?: url
            val frame = frameSource(request.requestHeaders, page)
            val blocked = blockedAnswer(url, host, page, source, request.requestHeaders, request.method ?: "GET", blockingOn(page), frame)
            if (blocked != null) {
                blockedPage.incrementAndGet()
                blockedTotal.incrementAndGet()
                scheduleFlush()
                return blocked
            }
            noteNetwork(url, request.requestHeaders)
            return null
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url ?: return true
            val scheme = uri.scheme?.lowercase()
            if (scheme == "magnet") {
                if (request.hasGesture()) onMagnet(mapOf("uri" to uri.toString())) else refuse(uri.toString(), "scheme")
                return true
            }
            if (!request.isForMainFrame) {
                // Sub-frames: only web pages load; anything else is refused, but never reported as a refusal of the page.
                return scheme != "http" && scheme != "https" && uri.toString() != "about:blank"
            }
            redirectInFlight = request.isRedirect
            redirectTarget = if (request.isRedirect) uri.toString() else null
            // A server redirect never reaches shouldInterceptRequest, so the page's current address is taken here too:
            // a certificate error on the redirect's target must still show the refusal.
            mainRequestUrl = uri.toString()
            // A link the user tapped (or a navigation with a gesture) is theirs; a script's jump is not.
            if (!request.isRedirect) {
                pendingUserNav = request.hasGesture() || (recentTap() && entryTapUses++ == 0)
                if (pendingUserNav) vouchCarry = true // the new document inherits the tap vouch
            }
            val source by lazy(LazyThreadSafetyMode.NONE) {
                if (request.isRedirect) navigationUrl ?: sourceUrl() else docUrl ?: sourceUrl()
            }
            // One decision covers the site rule and the normal pop-up check. Server hops never spend a tap.
            val trustedTap by lazy(LazyThreadSafetyMode.NONE) { trustTap(request.hasGesture(), uri.host, jump = true) }
            if (isAppScheme(scheme)) {
                // An app link has no host to match a tapped link against, so a request Android marks as the user's own
                // gesture is the tap, the same rule the pop-up policy uses for app hand-offs.
                if (NavRules.blocksAppRedirect(HttpsFirst.hostOf(source), redirectBlockHosts, request.isRedirect) { request.hasGesture() }) {
                    stopSiteRedirect(uri.toString(), "app", source, canOpenOnce = false, serverRedirect = request.isRedirect)
                } else {
                    redirectInFlight = false
                    handleAppNavigation(uri.toString(), request.hasGesture(), source)
                }
                return true
            }
            val reason = mainFrameRefusal(uri, asked = pendingUserNav && !request.isRedirect)
            if (reason != null) {
                redirectInFlight = false
                refuse(uri.toString(), reason)
                return true
            }
            val allowedOnce = followAllowUrl != null && followAllowUrl == uri.toString()
            var siteAllowsRedirect = false
            if ((!allowedOnce || request.isRedirect) && (scheme == "http" || scheme == "https") &&
                redirectBlockHosts.isNotEmpty()
            ) {
                val from = HttpsFirst.hostOf(source)
                val to = HttpsFirst.hostOf(uri.toString())
                siteAllowsRedirect = NavRules.allowsRedirect(from, to, redirectBlockHosts, redirectAllowPairs)
                if (!siteAllowsRedirect && NavRules.blocksRedirect(
                        from, to, redirectBlockHosts, request.isRedirect,
                    ) { trustedTap }
                ) {
                    stopSiteRedirect(uri.toString(), "redirect", source, request.method == "GET", request.isRedirect)
                    return true
                }
            }
            if (allowedOnce) followAllowUrl = null
            // The usual pop-up policy holds untapped cross-site jumps after the document has loaded.
            val held = !allowedOnce && !siteAllowsRedirect && scheme != "about" && !request.isRedirect && loadedOnce &&
                !RegistrableHost.same(uri.host, currentHost()) && !trustedTap
            if (held) {
                when (decide(false, "redirect")) {
                    PopupRules.OPEN -> {
                        // The page goes elsewhere, so a pending https try is replaced and its timer must not fire.
                        cancelUpgrade()
                        navigationUrl = uri.toString()
                        return false
                    }
                    PopupRules.ASK -> emitRequest(uri.toString(), "redirect")
                    else -> emitBlocked(uri.toString(), "redirect")
                }
                redirectInFlight = false
                return true
            }
            // Like Chrome's HTTPS-Upgrades: a redirect hop stays inside the pending try; any other new navigation replaces it.
            val pending = upgrade
            val url = uri.toString()
            // `$removeparam`: a GET navigation to a page with blocking on loads the address without the tracking parameters.
            // Only the main frame: a WebView can't send a subresource anywhere else. Nothing waits here, this is the UI thread.
            if ((scheme == "http" || scheme == "https") && (request.method ?: "GET").equals("GET", ignoreCase = true) && blockingOn(uri.host)) {
                val clean = FilterStore.rewriteUrl(url, url)
                if (clean != null) {
                    redirectInFlight = false
                    // The cleaned address is what loads, so a failure there still belongs to the redirect.
                    if (request.isRedirect) redirectTarget = clean
                    mainHandler.post { if (!destroyed) loadMain(clean) }
                    return true
                }
            }
            if (scheme == "http") {
                if (request.isRedirect && pending != null) {
                    if (pending.hosts.any { HttpsFirst.isLoop(it, url) } || url in pending.seen) {
                        // https sent us back to http, or the same http address came round again: give up on https.
                        fallBackToHttp()
                        return true
                    }
                    val https = httpsTryFor(url, request.method ?: "GET")
                    val host = HttpsFirst.hostOf(https)
                    if (https != null && host != null) {
                        // The hop joins the same try; its timer keeps running and a fallback still loads the original address.
                        pending.seen.add(url)
                        pending.hosts.add(HttpsFirst.bareHost(host))
                        pending.lastHttps = https
                        redirectInFlight = false
                        // The upgraded address is what loads, so a failure there still belongs to the redirect.
                        redirectTarget = https
                        mainHandler.post { if (!destroyed) loadMain(https) }
                        return true
                    }
                    // A hop that can't be upgraded (excluded host) loads as http; the try ends because the page went elsewhere.
                    cancelUpgrade()
                    navigationUrl = url
                    return false
                }
                // Only GET is ever upgraded. A new http navigation starts its own try and replaces any pending one.
                val https = httpsTryFor(url, request.method ?: "GET")
                val host = HttpsFirst.hostOf(https)
                if (https != null && host != null) {
                    upgrade = HttpsTry(host, https, url)
                    armUpgradeTimeout()
                    redirectInFlight = false
                    mainHandler.post { if (!destroyed) loadMain(https) }
                    return true
                }
            }
            if (pending != null) {
                // An https hop inside the try keeps it (its failure or commit is recognised); anything else replaces it.
                if (request.isRedirect && scheme == "https") HttpsFirst.hostOf(url)?.let { pending.hosts.add(HttpsFirst.bareHost(it)) }
                else cancelUpgrade()
            }
            navigationUrl = url
            return false
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            // Every sub-resource the lists block fails on purpose (ERR_FAILED) and lands here: it is never a page failure.
            if (!request.isForMainFrame) return
            val failed = request.url?.toString()
            val lookup = error.errorCode == WebViewClient.ERROR_HOST_LOOKUP
            val pending = upgrade
            val viaRedirect = lookup && failed != null && redirectTarget?.substringBefore('#') == failed.substringBefore('#')
            if (pending != null && pending.owns(failed)) {
                // Like Chrome, any main-frame failure of the try falls back, whatever the error code (an empty reply
                // arrives as ERROR_UNKNOWN). An http error status never gets here: the server answered.
                // A name that doesn't exist on a redirect hop is the site's mistake: http can't fix it.
                // isUpgradeFailure treats a www twin as the same host, so a redirect to a missing twin is told apart here.
                if (!lookup || (!viaRedirect && HttpsFirst.isUpgradeFailure(pending.host, failed))) {
                    fallBackToHttp(failed)
                    return
                }
                cancelUpgrade()
            }
            // A host that doesn't exist is not a security problem. The page WebView shows stays; this says why in plain words.
            if (lookup && failed != null) {
                refuse(failed, HttpsFirst.notFoundReason(viaRedirect))
            }
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            if (destroyed) return
            pageHost = url?.let { Uri.parse(it).host?.lowercase() }
            if (url != null) mainRequestUrl = url
            // A new load ends the last refusal; its own certificate error, if any, comes after this.
            sslRefusedUrl = null
            // Start the lookups for this site's remembered names now, so the first request finds them answered.
            CnameUncloak.prefetch(pageHost)
            // "Reload without blocking" lasts one visit: another site ends it.
            exemptSite?.let { if (!RegistrableHost.sameSite(pageHost, it)) exemptSite = null }
            docUrl = url
            // A new top-level load starts a new document; a server redirect hop continues the current load.
            if (!redirectInFlight) loadedOnce = false
            if (!redirectInFlight) {
                navigationUrl = url
                // The old document's blobs are gone with it; a copy in flight can't finish.
                fileJobs.abortAll()
                docEpoch++
                // A navigation the tap started carries the vouch to the new document.
                if (vouchCarry) vouchEpoch = docEpoch
                vouchCarry = false
            }
            redirectInFlight = false
            followAllowUrl = null
            mainHandler.removeCallbacks(scanRunnable)
            scanAfterLoad = false
            titleStale = true
            resetPageState()
            loading = true
            progress = 0
            emitPage()
            injectScripts(view)
        }

        override fun onPageCommitVisible(view: WebView, url: String?) {
            if (destroyed) return
            endTryIfCommitted(url)
            injectScripts(view)
            emitPage()
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (destroyed) return
            titleStale = false
            loading = false
            progress = 100
            loadedOnce = true
            endTryIfCommitted(url)
            if (!firstLoadDone) {
                firstLoadDone = true
                if (!active && pausePending) pauseNow()
            }
            injectScripts(view)
            traceFileHook(view)
            if (scanAfterLoad) {
                scanAfterLoad = false
                scan()
            }
            emitPage()
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            if (destroyed) return
            if (url != null && !isReload) recordHistory(url)
            pageHost = url?.let { Uri.parse(it).host?.lowercase() } ?: pageHost
            // PushState/replaceState to another document URL never fires onPageStarted. Treat it as a new
            // document. A fragment-only change, a reload, or a URL we have already seen does nothing here.
            val prev = docUrl
            // While a load is in flight this is a server redirect or the load committing, not an SPA navigation:
            // remember the final URL but keep what the load has found so far.
            if (loading && url != null) {
                docUrl = url
                emitPage()
                return
            }
            if (!isReload && url != null && prev != null && !sameDocument(prev, url)) {
                docUrl = url
                mainHandler.removeCallbacks(scanRunnable)
                resetPageState()
                emitPage()
                mainHandler.postDelayed(scanRunnable, 600L)
                return
            }
            if (!isReload && url != null && prev == null) docUrl = url
            emitPage()
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
            // A certificate problem on the https try is not shown as a refusal; the http address loads instead.
            if (upgrade?.owns(error.url) == true) {
                fallBackToHttp(error.url)
                return
            }
            // Only the page WebView is loading counts. A certificate problem on an image, script or frame inside a page
            // (an ad host that is let through, say) fails that one load and says nothing about the page or its lock.
            val failed = error.url ?: return
            if (failed.substringBefore('#') != mainRequestUrl?.substringBefore('#')) return
            sslRefusedUrl = failed
            emitPage()
            refuse(failed, "ssl")
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            mainHandler.post { recreateAfterCrash(view) }
            return true
        }
    }

    private fun chromeClient() = object : WebChromeClient() {
        // Pull request builds only: a page's own script errors go to logcat under the file tag, so a download button whose
        // script throws before it makes a link shows up as that error instead of as silence.
        override fun onConsoleMessage(m: ConsoleMessage): Boolean {
            if (prBuild && m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                Log.i(FILE_TAG, "page error: ${m.message()} (line ${m.lineNumber()})")
            }
            return false
        }

        override fun onProgressChanged(view: WebView, newProgress: Int) {
            if (destroyed) return
            progress = newProgress
            loading = newProgress < 100
            emitPage()
        }

        override fun onReceivedTitle(view: WebView, title: String?) {
            if (destroyed) return
            titleStale = false
            emitPage()
        }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            showFullscreen(view, callback)
        }

        override fun onHideCustomView() {
            exitFullscreen()
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
            if (destroyed) return false
            // At most MAX_CAPTURES at once. Returning false without sending resultMsg is valid
            // (WebChromeClient.onCreateWindow: "Otherwise, return false"; window.open then returns null).
            if (captures.size >= MAX_CAPTURES) {
                // The address is not known yet, so this only counts the blocked pop-up.
                emitBlocked("", "window")
                return false
            }
            val capture = WebView(view.context)
            capture.settings.javaScriptEnabled = false
            captures.add(capture)
            val handled = AtomicBoolean(false)
            fun handle(url: String) {
                if (!handled.compareAndSet(false, true)) return
                mainHandler.post {
                    destroyCapture(capture)
                    if (!destroyed) handleNewWindow(url, isUserGesture)
                }
            }
            // A capture that never reports a target is destroyed after CAPTURE_TIMEOUT_MS.
            mainHandler.postDelayed({
                handled.set(true)
                destroyCapture(capture)
            }, CAPTURE_TIMEOUT_MS)
            capture.webViewClient = object : WebViewClient() {
                // The capture view never loads anything: every request is answered empty.
                override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse? {
                    if (r.isForMainFrame) handle(r.url.toString())
                    return noContent()
                }

                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                    handle(r.url.toString())
                    return true
                }

                override fun onPageStarted(v: WebView, url: String?, favicon: Bitmap?) {
                    if (url != null) handle(url)
                }
            }
            transport.webView = capture
            resultMsg.sendToTarget()
            return true
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            request.deny()
            mainHandler.post { if (!destroyed) refuse(request.origin?.toString() ?: "", "permission") }
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            callback.invoke(origin, false, false)
            refuse(origin, "permission")
        }

        // JS dialogs are suppressed: alert, confirm and prompt cancel; leaving a page is allowed.
        override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
            result.cancel()
            return true
        }

        override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
            result.cancel()
            return true
        }

        override fun onJsPrompt(view: WebView, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean {
            result.cancel()
            return true
        }

        override fun onJsBeforeUnload(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
            result.confirm()
            return true
        }

        // No file upload chooser.
        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean {
            filePathCallback.onReceiveValue(null)
            return true
        }
    }

    /** What a blocked main-frame load shows under the app's blocked page: nothing, and nothing cached. */
    private fun blankPage() = WebResourceResponse(
        "text/html", "utf-8", 200, "OK", mapOf("Cache-Control" to "no-store"),
        ByteArrayInputStream("<!doctype html><meta name=\"viewport\" content=\"width=device-width\"><title></title>".toByteArray()),
    )

    /** A sub-resource or main request the page made. Background thread. */
    private fun noteNetwork(url: String, headers: Map<String, String>?, mainFrame: Boolean = false) {
        var accept: String? = null
        var hasRange = false
        var referer: String? = null
        var ua: String? = null
        if (headers != null) {
            for ((k, v) in headers) {
                when {
                    k.equals("Accept", ignoreCase = true) -> accept = v
                    k.equals("Range", ignoreCase = true) -> hasRange = true
                    k.equals("Referer", ignoreCase = true) -> referer = v
                    k.equals("User-Agent", ignoreCase = true) -> ua = v
                }
            }
        }
        val c = FoundClassifier.classifyNetwork(url, accept, hasRange, hlsSeen)
        if (c == null) {
            // Kept for StreamSniff: a playlist behind a fake extension looks like this until its response type is known.
            // Images, styles and documents are never playlists, so they don't push the player's requests out.
            val a = accept?.trim()?.lowercase().orEmpty()
            if (!a.startsWith("image/") && !a.startsWith("text/css") && !a.startsWith("text/html")) {
                recentHeaders.put(url, referer, ua)
            }
            return
        }
        if (c.stream == "hls") hlsSeen = true
        if (c.stream != null) streamFound = true
        // Capture the request's own Referer (e.g. an embedded iframe player) and UA without touching webView.settings off-main-thread.
        val resolvedUa = ua?.trim()?.takeIf { it.isNotEmpty() } ?: currentUserAgent.takeIf { it.isNotEmpty() }
        // The page's own request arrives before the view has moved to it, so curUrl and curTitle still belong to the
        // page being left. A playlist opened directly is its own page and has no title.
        val pageUrl = if (mainFrame) url else curUrl
        val pageTitle = if (mainFrame) "" else curTitle
        val item = FoundClassifier.item(url, c, "network", pageUrl, pageTitle, referer = referer, userAgent = resolvedUa) ?: return
        // Every distinct UA a request carried is kept (the playlist's may differ from the one the player page was served to).
        tracker.setPageUserAgents(null, currentUserAgent)
        if (tracker.add(item)) scheduleFlush()
    }

    // endregion

    // region Fullscreen video

    private fun showFullscreen(view: View, callback: WebChromeClient.CustomViewCallback) {
        if (destroyed || customView != null) {
            callback.onCustomViewHidden()
            return
        }
        customView = view
        customViewCallback = callback
        view.setBackgroundColor(Color.BLACK)
        val activity = appContext.currentActivity
        if (activity != null) {
            // Over the whole screen, system bars hidden; landscape allowed while it lasts.
            val decor = activity.window.decorView as ViewGroup
            decor.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            customViewHost = decor
            previousOrientation = activity.requestedOrientation
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
            val controller = WindowCompat.getInsetsController(activity.window, decor)
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            customViewHost = this
        }
        emitPage()
    }

    private fun exitFullscreen() {
        val view = customView ?: return
        val host = customViewHost
        val callback = customViewCallback
        customView = null
        customViewCallback = null
        customViewHost = null
        host?.removeView(view)
        val activity = appContext.currentActivity
        if (activity != null && host != null && host !== this) {
            activity.requestedOrientation = previousOrientation
            WindowCompat.getInsetsController(activity.window, activity.window.decorView)
                .show(WindowInsetsCompat.Type.systemBars())
        }
        try {
            callback?.onCustomViewHidden()
        } catch (_: Throwable) {
        }
        emitPage()
    }

    // endregion

    companion object {
        /** Found items and the blocked count go out at most this often. */
        const val FLUSH_MS = 250L
        /** How long a player frame's blob: video waits for its playlist before the "can't save" note shows. */
        const val BLOB_NOTE_WAIT_MS = 2000L
        /** Items StreamSniff keeps per page for Scan again. */
        const val MAX_SNIFFED = 100

        private const val PRIVACY_TAG = "MaglevBrowserView"

        /** The pull request build's app id (plugins/withPrBuild.js). The released app is com.maglev and never matches. */
        private const val PR_PACKAGE = "com.maglev.pr"
        /** Set once a view of a pull request build is made: only then are blocked requests logged ([logBlocked]). */
        @Volatile private var prBuild = false
        /** The logcat tag for files a page builds (blob: and data:), shared with [PageFileJobs] so one filter shows both. */
        private const val FILE_TAG = "PageFileJobs"
        // Defined on the prototype, like the real property, so `"globalPrivacyControl" in navigator` and the getter both work.
        private const val GPC_SCRIPT = "try{Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:function(){return true},configurable:true,enumerable:true})}catch(e){}"

        /** Never handed to another app by openApp; web pages and about: are not "apps" either. */
        private val DANGEROUS_SCHEMES = setOf("file", "content", "javascript", "data", "blob")
        private val NEVER_START_SCHEMES = DANGEROUS_SCHEMES + setOf("http", "https", "about")

        /** Hosts whose https try failed this app session while online. They are not upgraded again. */
        private val httpsFallbackHosts: MutableSet<String> =
            java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap<String, Boolean>())

        private const val PULL_SAFETY_MS = 15_000L
        /** SwipeRefreshLayout's trigger distance. */
        private const val PULL_TRIGGER_DP = 72f
        private const val DEFAULT_REFRESH_DISC = 0xFF161B22.toInt()
        private const val DEFAULT_REFRESH_ARC = 0xFFCCFF00.toInt()
        private const val MAX_MEDIA_HIT_CHARS = 20_000

        private const val MAX_CAPTURES = 3
        private const val CAPTURE_TIMEOUT_MS = 3000L
        private const val FIRST_LOAD_PAUSE_MS = 10_000L
        private const val PAUSE_MEDIA_JS = "document.querySelectorAll('video,audio').forEach(function(m){m.pause()})"

        /**
         * How a blocked sub-resource fails. true: as a network error ([FailingStream]), so fetch() and XHR reject the way
         * they do under a desktop blocker, and pages that test for one see it. false: WebView's own 404 for a response
         * with no body, which fires onerror on scripts and images but lets fetch() resolve. Kept as the fallback in case a
         * WebView version stops treating the failing stream as a network error.
         */
        private const val BLOCK_AS_NETWORK_ERROR = true

        // Profile.DEFAULT_PROFILE_NAME, for WebViews too old to have profiles.
        private const val DEFAULT_PROFILE = "Default"

        /** Views not yet destroyed. A service worker belongs to no view, so its requests are judged by all of them. */
        private val liveViews = CopyOnWriteArraySet<MaglevBrowserView>()

        /**
         * The page address and found files of the tab on screen, for the pull request build's state dump. Falls back to
         * the last live view when none is showing.
         */
        fun foundForDump(): Pair<String, List<FoundItem>>? {
            val views = liveViews.filter { !it.destroyed }
            val v = views.firstOrNull { it.isShown } ?: views.lastOrNull() ?: return null
            return v.curUrl to v.tracker.snapshot()
        }

        /** Profiles whose service workers already go through [serviceWorkerClient]. Main thread only. */
        private val watchedProfiles = HashSet<String>()

        /**
         * WebViewClient.shouldInterceptRequest never sees what a service worker fetches, so a site's worker could load
         * what the lists block. This client answers those requests the way [blockedAnswer] answers a page's. Never
         * throws: an exception here would crash the app.
         */
        private val serviceWorkerClient = object : ServiceWorkerClient() {
            override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? = try {
                serviceWorkerAnswer(request)
            } catch (_: Throwable) {
                null
            }
        }

        /** Sends the service workers of [w]'s profile through [serviceWorkerClient], once per profile. Main thread. */
        private fun watchServiceWorkers(w: WebView) {
            var name = DEFAULT_PROFILE
            try {
                val profile = if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) WebViewCompat.getProfile(w) else null
                name = profile?.name ?: DEFAULT_PROFILE
                if (!watchedProfiles.add(name)) return
                val controller = profile?.serviceWorkerController ?: ServiceWorkerController.getInstance()
                controller.setServiceWorkerClient(serviceWorkerClient)
            } catch (t: Throwable) {
                watchedProfiles.remove(name)
                Log.w(PRIVACY_TAG, "service worker client not set: ${t.javaClass.simpleName}")
            }
        }

        /**
         * A service worker's request. Its page is the Referer (or Origin) the worker sends, and blocking applies only when
         * every open view has it on for that site, so Allowed sites, the main switch and a tab's "Reload without blocking"
         * all let it through. When the worker sends neither header the site is unknown: blocking then applies only if
         * every open view has it on for the page it shows. These blocks are not added to a tab's count: the worker is not
         * tied to one tab, and its page's own request may already have been counted.
         */
        private fun serviceWorkerAnswer(request: WebResourceRequest): WebResourceResponse? {
            val uri = request.url ?: return null
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") return null
            val views = liveViews.filter { !it.destroyed }
            if (views.isEmpty()) return null
            val headers = request.requestHeaders
            val from = headerValue(headers, "Referer") ?: headerValue(headers, "Origin")
            val fromUri = from?.let { Uri.parse(it) }
            val page = fromUri?.host?.lowercase()
            val url = uri.toString()
            val filtersOn = if (page != null) views.all { it.blockingOn(page) } else views.all { it.blockingOn(it.pageHost) }
            val source = if (page != null) "${fromUri?.scheme ?: "https"}://$page/" else url
            return blockedAnswer(url, uri.host, page, source, headers, request.method ?: "GET", filtersOn)
        }

        private fun headerValue(headers: Map<String, String>?, name: String): String? =
            headers?.entries?.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value?.takeIf { it.isNotBlank() }

        /**
         * The page of the frame a sub-resource comes from, when that frame is on another host than the tab's page: the
         * request's Referer, cut to its origin. Null when there is none, or it is the tab's own host. Lists judge
         * `domain=` and first/third party against the frame that asks, so a video player embedded from another site is
         * judged as that site: its fixes (`@@||cdn^$xmlhttprequest,domain=player.example`) apply, and its own CDN is
         * first-party to it.
         */
        private fun frameSource(headers: Map<String, String>?, page: String?): String? {
            if (page == null) return null
            val ref = headerValue(headers, "Referer") ?: return null
            return try {
                val u = Uri.parse(ref)
                val scheme = u.scheme?.lowercase()
                val host = u.host?.lowercase()
                if ((scheme != "http" && scheme != "https") || host.isNullOrEmpty() || host.equals(page, ignoreCase = true)) null
                else "$scheme://$host/"
            } catch (_: Throwable) {
                null
            }
        }

        // What a stylesheet loads names the stylesheet as its Referer, not a frame, so these keep the tab's page.
        private val LOADED_BY_STYLESHEETS = setOf("image", "font", "stylesheet")

        /**
         * The answer for a sub-resource the miner list or the filter lists block, or null to let it load. [filtersOn] is
         * the switch for the page ([page]) the request belongs to; the miner list applies whatever it says. [frame] is the
         * page of the cross-site frame that asks ([frameSource]), judged as the source instead of [source]. Any thread.
         */
        private fun blockedAnswer(
            url: String, host: String?, page: String?, source: String, headers: Map<String, String>?, method: String, filtersOn: Boolean,
            frame: String? = null,
        ): WebResourceResponse? {
            if (host == null) return null
            // The miner list is its own check, whatever the ad-block setting or the site's switch.
            if (!host.equals(page, ignoreCase = true) && MinerList.matcher().matches(host)) return failedLoad(headers)
            // Every subresource, the site's own included: first-party rules are part of the lists.
            if (!filtersOn) return null
            // When the type is a guess between two, it is blocked only if both are: a player's typed exception wins.
            val types = RequestType.candidates(false, headers, url)
            val type = types.first()
            val from = if (frame != null && type !in LOADED_BY_STYLESHEETS) frame else source
            if (!blocksAll(url, from, types, method)) {
                // The lists let the name through, but it may be a site's own subdomain that is a CNAME for a tracker.
                // A video or a player's playlist on the site's own subdomain is not checked this way: it is first-party
                // to the page, and its CDN's name (a third party) is on lists for other reasons. Whatever goes wrong in
                // the uncloak step, the request loads as it would have.
                try {
                    if ("media" !in types && CnameUncloak.eligible(host, page)) {
                        CnameUncloak.noteHost(host, page)
                        for (target in CnameUncloak.targetsFor(host)) {
                            val swapped = CnameUncloak.swapHost(url, target) ?: continue
                            // A site's own XHR stays first-party under its CDN's name, so only rules for that name whatever
                            // the party block it.
                            val cnameFrom = if (type == "xmlhttprequest") "https://$target/" else from
                            if (blocksAll(swapped, cnameFrom, types, method)) {
                                logBlocked("cname", types, url, cnameFrom, target)
                                return failedLoad(headers)
                            }
                        }
                    }
                } catch (_: Throwable) {
                }
                return null
            }
            // A `$redirect` rule answers with its resource (a stub the page waits for, served as a 200); any other block fails.
            // The block may come from any candidate type (an XHR-only redirect rule on a request guessed as other or XHR),
            // so the replacement is looked up for each; a type that doesn't block has none.
            val stub = types.firstNotNullOfOrNull { RedirectResponse.responseFor(url, from, it, method) }
            logBlocked(if (stub != null) "redirect" else "list", types, url, from, host)
            return stub ?: failedLoad(headers)
        }

        /**
         * True when the lists block [url] as at least one of [types] and no type has an exception that overrides a block.
         * A type no rule matches says nothing (a `$media` rule still blocks a video guessed as media or XHR), while a
         * typed exception, which a player's fixes use, wins over a block for the other type.
         */
        private fun blocksAll(url: String, source: String, types: List<String>, method: String): Boolean {
            var blocked = false
            for (t in types) {
                when (FilterStore.check(url, source, t, method)) {
                    1 -> blocked = true
                    2 -> return false
                }
            }
            return blocked
        }

        /**
         * One logcat line per blocked request, in pull request builds only: how it was blocked, the guessed types, the
         * host and path, the source host it was judged against, and the list with a rule for [ruleHost] (or "unknown"
         * when the rule is a path or type rule that the host search can't find). Never the query or fragment (they can
         * carry ids and tokens), never a header or cookie. The list search reads files, so it runs on a thread of its own.
         */
        private fun logBlocked(how: String, types: List<String>, url: String, source: String, ruleHost: String?) {
            if (!prBuild) return
            try {
                val u = Uri.parse(url)
                val line = "$how ${types.joinToString("|")} ${u.host}${u.path ?: ""} src=${Uri.parse(source).host}"
                blockLog.execute {
                    val list = try {
                        ruleHost?.let { h -> blockLists.getOrPut(h) { FilterStore.listFor(h) ?: "unknown" } } ?: "unknown"
                    } catch (_: Throwable) {
                        "unknown"
                    }
                    Log.i(BLOCK_TAG, "$line list=$list")
                }
            } catch (_: Throwable) {
            }
        }

        // Made on the first logged block, so the released app never starts the thread.
        private val blockLog by lazy { java.util.concurrent.Executors.newSingleThreadExecutor() }
        private val blockLists = java.util.concurrent.ConcurrentHashMap<String, String>()

        private const val BLOCK_TAG = "MaglevBlocked"

        /**
         * A blocked load that must look blocked. A frame is the exception: it gets an empty, transparent 200 page, not the
         * network error. A failed frame shows WebView's grey "Webpage not available" box inside the site, and the page's
         * start script (CosmeticScripts.FRAMES) cannot collapse every frame the network check refuses: ones with no `src`
         * that script navigates, ones that reach a blocked address by redirect, and ones the script judges differently.
         * The trade-off is that a test site may count a few frames as loaded; a broken-looking page is worse. Frames the
         * script does recognise are still hidden.
         */
        private fun failedLoad(headers: Map<String, String>?): WebResourceResponse {
            if (isFrameRequest(headers)) {
                return WebResourceResponse("text/html", "utf-8", ByteArrayInputStream(EMPTY_FRAME.toByteArray(Charsets.UTF_8)))
            }
            return if (BLOCK_AS_NETWORK_ERROR) WebResourceResponse(null, null, FailingStream()) else WebResourceResponse("text/plain", "utf-8", null)
        }

        private fun isFrameRequest(headers: Map<String, String>?): Boolean = RequestType.isFrame(headers)

        private const val EMPTY_FRAME =
            "<!doctype html><meta name=\"color-scheme\" content=\"light dark\"><style>html,body{margin:0;background:transparent}</style>"

        /** An empty 204: the load succeeds with nothing in it. */
        private fun noContent() =
            WebResourceResponse("text/plain", "utf-8", 204, "No Content", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }
}

/**
 * The body of a blocked load. WebView asks a response's stream for available() before it sends any headers; when that
 * throws, the load ends as net::ERR_FAILED (a network error, not an HTTP status), so fetch() rejects with "Failed to
 * fetch", XHR fires onerror and so do scripts and images. WebView logs one line per such load ("Got exception when calling
 * available()"). read() says end of stream in case a WebView ever reads without asking first.
 */
private class FailingStream : InputStream() {
    override fun available(): Int = throw IOException("blocked")
    override fun read(): Int = -1
    override fun read(b: ByteArray, off: Int, len: Int): Int = -1
}
