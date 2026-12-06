package com.maglev.engine.share

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Toast
import androidx.core.view.WindowCompat
import com.maglev.engine.EngineHost
import com.maglev.engine.debrid.DebridService
import com.maglev.engine.storage.StorageManager
import com.maglev.engine.videosites.VideoHosts
import com.maglev.engine.videosites.VideoJobs
import com.maglev.engine.videosites.VideoNotices
import java.util.concurrent.Executors
import kotlin.math.ln
import kotlin.math.pow

/**
 * The quick share card. A translucent activity that floats over the app the user
 * shared from. It receives magnet, .torrent, text and http(s) file links, shows what they are, and adds them to the
 * engine without opening Maglev's own window. "Open in Maglev" leaves the link in [ShareHandoff] and starts MainActivity
 * plainly. The same activity is the way in for Maglev's own notification and tile taps ([ShareHandoff.routeIntent]), so
 * that no page link is ever the start intent of the task.
 */
class QuickShareActivity : Activity() {
    private val ui = Handler(Looper.getMainLooper())
    private val worker = Executors.newCachedThreadPool() // inspect() can wait 10 s; Download must not queue behind it

    private lateinit var original: Intent
    private lateinit var cls: ShareClass
    private var card: QuickShareCard? = null
    /** The Quick card for a video link, when this share is one. Main thread only. */
    private var video: QuickVideoFlow? = null
    /** The bar of a share that started at once (Download right away), and the job it confirmed. Main thread only. */
    private var bar: QuickShareBar? = null
    private var barJob: String? = null
    private val closeBar = Runnable { finish() }

    /** A `.torrent` copied to a path the core can read (content:// shares), or the path of a file:// share. */
    @Volatile private var localTorrent: String? = null
    @Volatile private var info = QuickShareAdd.Info(null, null, null, null)
    @Volatile private var existing: QuickShareAdd.Existing? = null
    @Volatile private var lowSpace: QuickShareAdd.LowSpace? = null
    @Volatile private var loaded = false
    @Volatile private var engineFailed = false
    @Volatile private var adding = false
    @Volatile private var addError = false
    @Volatile private var displayName: String? = null
    private var shape: String = ""
    /** True while the card asks the server what a link is ([askServer]). Main thread only. */
    private var checking = false
    /** Why the card could not place the link, once asking is over without a file or page answer. Null otherwise. Main thread only. */
    private var unsure: Unsure? = null
    /** Counts the asks, so "Try again" can tell a late answer of an earlier ask from the current one. Main thread only. */
    private var askId = 0
    /** After [ASK_MS] with no answer, the card stops waiting and says it couldn't check the link (not that it is a page). */
    private val giveUp = Runnable {
        if (checking) {
            checking = false
            unsure = Unsure.FAILED
            Log.i(TAG, "no answer in time, showing the couldn't check card")
            render()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        EngineHost.attach(applicationContext)
        original = intent ?: Intent()
        // Maglev's own notification and tile taps: no card, straight to the app through the one-shot store. The card is
        // exported, so only an allowlisted route is accepted; a rejected one just closes. Reading an extra unpacks the
        // whole extras bundle, and a caller can put a class we do not have in it, which throws. An uncaught throw here
        // would take the engine's process down with the card, so the read is guarded like every other one in this file.
        val route = try { original.getStringExtra(ShareHandoff.EXTRA_OPEN_ROUTE) } catch (e: Exception) { null }
        if (route != null) {
            if (ShareHandoff.allowedRoute(route)) launchApp(route) else rejectRoute()
            return
        }
        // Maglev's own route intents carry maglev:// data and no action. One whose route we could not read is rejected.
        // Only a maglev:// route may close the card without showing anything: whatever another app sends ends on a card,
        // an add or the app, at worst the "No link" card with Copy details, so a hand-off we misread still gets reported.
        if (original.action == null && original.data?.scheme.equals("maglev", ignoreCase = true)) {
            rejectRoute()
            return
        }
        // One card at a time: an older card (another task's instance) kills its read and closes.
        CurrentCard.claim(this)
        // Some browsers (Soul Browser, issue #309) send a download to the card by name with no action: the link as data and
        // a mime type. That is the VIEW it means, so treat it as one: the link is read from data, a file name extra applies,
        // and a BROWSABLE one still counts as coming from a web page. Copy details keeps the shape as it was sent.
        val shapeAsSent = if (original.action == null) handOffShape(original) else null
        if (original.action == null && original.data != null) original.action = Intent.ACTION_VIEW
        if (original.action == Intent.ACTION_SEND_MULTIPLE) {
            // Several torrent files: MainActivity queues them (utils/shareQueue.ts).
            openMaglev(null)
            return
        }
        // Two or more links, or a shared text file, go to the app's review list; one link keeps this card.
        if (handOffToReview(shapeAsSent)) return
        showCard(shapeAsSent)
    }

    /** Classifies the hand-off and shows the card (or adds, or opens the app) for it. */
    private fun showCard(shapeAsSent: String?) {
        // Opened through the browser alias (Open with on a plain web link). The component name is read from the activity and
        // from the intent, because a second link that reaches a card already on screen (onNewIntent, then recreate) may be
        // delivered to an instance that was started by the activity's own name. A caller can also name the alias on an
        // explicit intent, so this never earns trust: it only makes the card stricter, like a BROWSABLE VIEW.
        val viaAlias = original.action == Intent.ACTION_VIEW &&
            (componentName.className == OPEN_WEB_LINK || original.component?.className == OPEN_WEB_LINK)
        // The link of an alias hand-off is its data, and only that: an alias link is an address, not text to search.
        val aliasLink = if (viaAlias) original.dataString?.takeIf { WEB_LINK.matches(it) } else null
        val (texts, mime) = candidates(original)
        cls = if (aliasLink != null) ShareClassify.classifyWebLink(aliasLink, original.type, handOffName(original))
        else ShareClassify.classifyFirst(texts, mime)
        if (cls.kind == ShareKind.NONE) {
            shape = shapeAsSent ?: handOffShape(original)
            Log.i(TAG, "No link in a hand-off:\n$shape")
        }
        if (aliasLink == null && original.action == Intent.ACTION_VIEW) cls = ShareClassify.withHandOffName(cls, handOffName(original))
        // A web page can start a BROWSABLE VIEW, and so can any app through the alias, so those always show the card and
        // never earn the trusted mark below. An Open with from a chat app usually carries no BROWSABLE, so the alias counts too.
        val fromBrowser = viaAlias || (original.action == Intent.ACTION_VIEW && original.hasCategory(Intent.CATEGORY_BROWSABLE))
        // Video sites: one video's page on a known site (constants/videoHosts.json, shared with the app) gets the Quick
        // card at once, reading in the background. A channel or a feed on the same site doesn't match its path rule and
        // takes the server check below. A link from a web page is not read until you tap.
        if (cls.kind == ShareKind.WEB_PAGE && VideoHosts.videoPage(applicationContext, cls.source) != null) {
            val link = cls.source ?: ""
            // Download right away: one video starts with the saved defaults and a small bar, no card. A link from a web
            // page never starts a download without a tap, and a playlist always needs Choose videos.
            if (!fromBrowser && !VideoHosts.isYouTubePlaylist(link) && QuickSharePrefs.shareDownloads(applicationContext)) {
                shareDirect(link)
                return
            }
            startVideo(link, viaPage = false, fromPage = fromBrowser, viaAlias = aliasLink != null)
            return
        }
        // Any other link that came through the alias is a page: it opens in Maglev's browser with the rules of a tapped link
        // (the same route as Find videos), with no card and no request from here. A link that is really a file is caught by
        // the browser's own download handling.
        if (aliasLink != null && cls.kind == ShareKind.WEB_PAGE) {
            launchApp("maglev://browser?url=" + Uri.encode(aliasLink))
            return
        }
        // With a debrid service connected, a magnet is not read from peers before the user chose where it downloads: it goes
        // straight to the default service, or opens Add torrent where the choice is made. The card reads nothing.
        if (cls.kind == ShareKind.MAGNET) {
            when (val route = ShareDebrid.routeFor(applicationContext, QuickSharePrefs.addWithoutAsking(applicationContext) && !fromBrowser)) {
                ShareDebrid.Route.Maglev -> {}
                ShareDebrid.Route.OpenAdd -> { openMaglev(null); return }
                is ShareDebrid.Route.Send -> { setContentView(View(this)); sendToService(route.service); return }
            }
        }
        val addable = cls.kind == ShareKind.MAGNET || cls.kind == ShareKind.TORRENT_FILE || cls.kind == ShareKind.FILE_LINK
        if (addable && !fromBrowser && QuickSharePrefs.addWithoutAsking(applicationContext)) {
            setContentView(View(this))
            addWithoutCard()
            return
        }
        // A link whose name doesn't say what it is (10Mb.dat, /get?id=5) may still be a file: ask its server before
        // calling it a page. A BROWSABLE VIEW can come from a web page, which must not make Maglev send requests.
        checking = cls.kind == ShareKind.WEB_PAGE && !fromBrowser
        val c = QuickShareCard(this, QuickShareCard.palette(this, QuickSharePrefs.appearanceMode(applicationContext)), ::onAction, ::finish)
        card = c
        setContentView(c.view)
        render()
        if (addable) inspect() else if (checking) askServer()
    }

    /**
     * Text with two or more different links (or a shared `text/plain` file) is not one card's work. It is written to a file
     * the app reads once, and the app opens its review list with it. True when the card handed the share over (or is reading
     * the shared file to decide); false when the share is one link or none and the card carries on.
     */
    private fun handOffToReview(shapeAsSent: String?): Boolean {
        val i = original
        val key = when (i.action) {
            Intent.ACTION_SEND -> Intent.EXTRA_TEXT
            Intent.ACTION_PROCESS_TEXT -> Intent.EXTRA_PROCESS_TEXT
            else -> return false
        }
        val text = try { i.getCharSequenceExtra(key)?.toString() } catch (e: Exception) { null }
        if (LinkShare.wantsReview(text)) {
            setContentView(View(this))
            // The cap is in bytes, as for a shared file, and a cut ends at a space so no link is left half there.
            reviewLater(shapeAsSent) { LinkShare.readCapped(text!!.byteInputStream()) }
            return true
        }
        val stream = textStream(i) ?: return false
        setContentView(View(this))
        // A file's one link would be lost to the card (it classifies the intent, not the text just read), so a file with any link goes to the review list.
        reviewLater(shapeAsSent, minLinks = 1) {
            try { contentResolver.openInputStream(stream)?.use { LinkShare.readCapped(it) } } catch (e: Exception) { null }
        }
        return true
    }

    /** A shared text file: `text/plain` with a content:// stream. Never a file:// path, which another app could aim at Maglev's own files. */
    @Suppress("DEPRECATION")
    private fun textStream(i: Intent): Uri? {
        if (i.action != Intent.ACTION_SEND || i.type?.lowercase()?.startsWith("text/plain") != true) return null
        val uri = try {
            if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        } catch (e: Exception) { null }
        return uri?.takeIf { it.scheme.equals("content", ignoreCase = true) }
    }

    /**
     * Off the main thread: reads the text with [read], and when it holds two or more links writes it and opens the review
     * list; otherwise this share is classified as before.
     */
    private fun reviewLater(shapeAsSent: String?, minLinks: Int = 2, read: () -> String?) {
        val app = applicationContext
        worker.execute {
            val text = read()
            val id = if (text != null && LinkFinder.countLinks(text) >= minLinks) LinkShare.put(app, text) else null
            ui.post {
                if (isDestroyed) return@post
                if (id != null) launchApp("maglev://add-links?file=" + Uri.encode(id)) else showCard(shapeAsSent)
            }
        }
    }

    /**
     * A second share while this card is on top (`singleTop`): the new link replaces the card. The card is built again
     * for it, and this card's read is killed on the way ([onDestroy]); the configuration stays as it is.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        recreate()
    }

    /** A newer card took over ([CurrentCard]): this one's read is killed and it closes. */
    fun replaced() {
        video?.kill()
        finish()
    }

    /** A tap outside the bar reaches the app behind (the window doesn't hold it) and closes the bar. It never undoes. */
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (bar != null && event.action == MotionEvent.ACTION_OUTSIDE) {
            finish()
            return true
        }
        return super.onTouchEvent(event)
    }

    override fun onDestroy() {
        ui.removeCallbacks(closeBar)
        // The card's read dies with it: closing, Back, a tap outside and a second share all end here.
        video?.kill()
        CurrentCard.release(this)
        // Stop waiting for the server. The request itself can't be interrupted, so it ends on its own timeout and its
        // answer is dropped: a closed card never changes and never starts a download.
        checking = false
        ui.removeCallbacks(giveUp)
        worker.shutdown()
        super.onDestroy()
    }

    // region intent

    /**
     * Every place a hand-off can carry the link, in order (issue #162). Text extras are read as CharSequence: a browser
     * that sends styled text (a SpannableString) gets null from getStringExtra, and the link was lost. A shared file
     * no longer hides the URL text next to it: [ShareClassify.classifyFirst] keeps the first candidate with a link.
     */
    @Suppress("DEPRECATION")
    private fun candidates(i: Intent): Pair<List<String?>, String?> {
        val out = ArrayList<String?>()
        fun text(key: String) = try { i.getCharSequenceExtra(key)?.toString() } catch (e: Exception) { null }
        fun uri(key: String) = try {
            if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(key, Uri::class.java)?.toString() else i.getParcelableExtra<Uri>(key)?.toString()
        } catch (e: Exception) { null }
        fun plain(key: String) = try { i.extras?.get(key)?.toString() } catch (e: Exception) { null }
        when (i.action) {
            Intent.ACTION_SEND -> { out += uri(Intent.EXTRA_STREAM); out += text(Intent.EXTRA_TEXT) }
            Intent.ACTION_VIEW -> out += i.dataString
            // Text-selection menu: the selected text, read only. We never return replacement text, so the selection stays as it was.
            Intent.ACTION_PROCESS_TEXT -> return listOf(text(Intent.EXTRA_PROCESS_TEXT)) to null
            else -> return emptyList<String?>() to null
        }
        val clip = i.clipData
        if (clip != null) for (n in 0 until clip.itemCount) {
            val item = clip.getItemAt(n)
            out += item.uri?.toString()
            out += item.text?.toString()
        }
        out += text(Intent.EXTRA_TEXT)
        out += text(Intent.EXTRA_SUBJECT)
        out += uri(Intent.EXTRA_ORIGINATING_URI)
        for (k in LINK_EXTRAS) out += plain(k)
        return out to i.type
    }

    /** The hand-off's shape for "Copy details" and the log: names and value types only (ShareClassify.describeHandOff). */
    @Suppress("DEPRECATION")
    private fun handOffShape(i: Intent): String {
        val extras = try {
            i.extras?.keySet()?.sorted()?.map { k -> k to (i.extras?.get(k)?.javaClass?.simpleName ?: "null") } ?: emptyList()
        } catch (e: Exception) { emptyList() }
        val clip = i.clipData
        val items = if (clip == null) emptyList() else (0 until clip.itemCount).map { n ->
            val item = clip.getItemAt(n)
            listOfNotNull(item.uri?.scheme?.let { s -> "uri $s" }, item.text?.let { t -> "text ${t.javaClass.simpleName}" }, item.intent?.let { "intent" })
                .joinToString(" + ").ifEmpty { "empty" }
        }
        return ShareClassify.describeHandOff(i.action, i.type, i.data?.scheme, extras, items)
    }

    /** The file name a browser sends with a download hand-off: ADM's extra first, then the generic one. */
    private fun handOffName(i: Intent): String? = try {
        i.getStringExtra("com.android.extra.filename") ?: i.getStringExtra("filename")
    } catch (e: Exception) {
        null // a caller can put any type under these keys
    }

    /** MainActivity with the original intent, or with [uri] when given. Then this card goes away. */
    private fun openMaglev(uri: Uri?) {
        val link = if (::cls.isInitialized) cls.source else null
        val isLocalUri = link != null && (link.startsWith("content://", true) || link.startsWith("file://", true))
        when {
            uri != null -> launchApp(uri.toString())
            // MainActivity does not read PROCESS_TEXT: hand it the link that was found in the selection.
            original.action == Intent.ACTION_PROCESS_TEXT && link != null -> launchApp(link)
            // Several torrent files, or one local file: copy each while this card still holds the read grant.
            original.action == Intent.ACTION_SEND_MULTIPLE -> keepLocalTorrents(streamUris(original), true)
            link != null && isLocalUri -> keepLocalTorrents(listOf(link), false)
            // Hand over the extracted link directly (e.g. from SpannableString, clipData, EXTRA_SUBJECT, LINK_EXTRAS,
            // or EXTRA_TEXT alongside a preview image EXTRA_STREAM) so MainActivity does not re-parse and lose it.
            link != null -> launchApp(link)
            else -> launchApp(null)
        }
    }

    private fun rejectRoute() {
        Log.w(TAG, "route rejected")
        finish()
    }

    /** The link waits in the one-shot store and the app starts with no data. Null starts the app with nothing waiting. */
    private fun launchApp(link: String?, trustedUrl: String? = null) {
        val launcher = packageManager.getLaunchIntentForPackage(packageName)
        val main = launcher?.component
        if (launcher == null || main == null) { finish(); return }
        // A link carried as the start intent would come back whenever Android rebuilt the task. Kept in the store, it is
        // read once and gone, so a later start from the launcher icon is never mistaken for this share.
        if (link != null) ShareHandoff.put(applicationContext, link, trustedUrl)
        val i = Intent(launcher)
        i.component = main
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            startActivity(i)
        } catch (e: Exception) {
            // Nothing to show: the card still closes.
        }
        finish()
    }

    /**
     * Copies each local .torrent into the cache (off the main thread) and hands over the copies, because the read grant
     * of the original dies with this card. Several files travel as one packed maglev://share link. A file that cannot be
     * kept is skipped and a toast says how many were kept; if none can, the card says so and nothing opens.
     */
    private fun keepLocalTorrents(sources: List<String>, packed: Boolean) {
        val app = applicationContext
        worker.execute {
            val kept = sources.take(ShareHandoff.MAX_FILES).mapNotNull { ShareHandoff.keepLocalTorrent(app, it, original.type) }
            ui.post {
                if (isDestroyed) return@post
                when {
                    kept.isEmpty() -> { toast(QuickShareText.COULD_NOT_ADD); finish() }
                    !packed && kept.size == 1 -> launchApp(kept[0])
                    else -> {
                        if (kept.size < sources.size) toast(QuickShareText.someKept(kept.size, sources.size))
                        launchApp("maglev://share?" + kept.joinToString("&") { "u=" + Uri.encode(it) })
                    }
                }
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun streamUris(i: Intent): List<String> {
        val out = ArrayList<String>()
        try {
            val list: List<Uri>? = if (Build.VERSION.SDK_INT >= 33) i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            else i.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
            list?.forEach { out += it.toString() }
        } catch (e: Exception) {
            // A sender can put any type under the key: fall through to the clip.
        }
        val clip = i.clipData
        if (out.isEmpty() && clip != null) for (n in 0 until clip.itemCount) clip.getItemAt(n).uri?.let { out += it.toString() }
        return out
    }

    // endregion

    // region state

    private fun host(url: String?): String? = url?.let {
        val h = Regex("^https?://([^/?#]+)", RegexOption.IGNORE_CASE).find(it)?.groupValues?.get(1)?.substringAfterLast('@')
            ?: return@let null
        when {
            h.startsWith('[') -> h.indexOf(']').takeIf { i -> i > 0 }?.let { i -> h.substring(0, i + 1) } ?: h
            else -> h.substringBefore(':')
        }.takeIf { it.isNotEmpty() }
    }

    private fun folderName(): String {
        val t = StorageManager.activeTarget(applicationContext)
        val tree = t.treeUri
        if (tree != null && t.mode != "default") {
            val last = Uri.parse(tree).lastPathSegment ?: ""
            return last.substringAfter(':').ifEmpty { last }.ifEmpty { t.path }
        }
        return t.path.trimEnd('/').split('/').filter { it.isNotEmpty() }.takeLast(2).joinToString("/")
    }

    private fun size(bytes: Long): String {
        if (bytes < 1) return "0 B"
        val units = arrayOf("B", "KB", "MB", "GB", "TB")
        var i = (ln(bytes.toDouble()) / ln(1024.0)).toInt().coerceIn(0, units.size - 1)
        var v = bytes / 1024.0.pow(i)
        if (v >= 1023.5 && i < units.size - 1) { i += 1; v /= 1024 }
        return "${if (i == 0 || v >= 99.95) String.format(java.util.Locale.US, "%.0f", v) else String.format(java.util.Locale.US, "%.1f", v)} ${units[i]}"
    }

    private fun render() {
        val v = video
        if (v != null) {
            card?.setPicture(v.picture)
            card?.renderVideo(v.state())
        } else {
            card?.render(stateNow())
        }
    }

    /**
     * Starts the Quick card for [url]: a known video host ([viaPage] false), or a page or 403 the server check answered
     * (the quiet read, of the shared link itself: the probe gives no final URL for those).
     */
    private fun startVideo(url: String, viaPage: Boolean, fromPage: Boolean, viaAlias: Boolean = false) {
        val app = applicationContext
        val host = object : QuickVideoFlow.Host {
            override fun render() = this@QuickShareActivity.render()
            override fun finishCard() = finish()
            override fun launch(link: String, trustedUrl: String?) = launchApp(link, trustedUrl)
            override fun toast(text: String) = this@QuickShareActivity.toast(text)
            override fun folderName(): String = this@QuickShareActivity.folderName()
            override fun gone(): Boolean = isDestroyed || isFinishing
        }
        val flow = QuickVideoFlow(app, ui, worker, host)
        video = flow
        if (card == null) {
            val c = QuickShareCard(this, QuickShareCard.palette(this, QuickSharePrefs.appearanceMode(app)), ::onAction, ::finish, flow::pickQuality, flow::pickType)
            card = c
            setContentView(c.view)
        } else {
            card?.onChip = flow::pickQuality
            card?.onSegment = flow::pickType
        }
        flow.share(url, sharedTitle(original), viaPage, fromPage, viaAlias)
    }

    /**
     * `YouShareDirect`: a share with Download right away on. Anything that needs a choice still gets the card: Ask each
     * time for video (with a line saying how to skip it), or notifications off (a failure after the bar would have
     * nowhere to show). Otherwise the job is written first and the bar shows only once it is on disk; a job that couldn't
     * be written opens the card with "Couldn't add that. Try again.", so the share is never lost quietly.
     */
    private fun shareDirect(url: String) {
        val app = applicationContext
        val audio = QuickSharePrefs.videoType(app) == "audio"
        val quality = QuickSharePrefs.videoQuality(app)
        // Ask each time is a promise to ask, for pictures only: with Save as on Audio there is nothing to ask.
        if (!audio && quality == "ask") {
            startVideo(url, viaPage = false, fromPage = false)
            video?.askHint = true
            render()
            return
        }
        if (!VideoNotices.canPost(app)) {
            startVideo(url, viaPage = false, fromPage = false)
            video?.shareNote = QuickShareText.NEEDS_NOTIFICATIONS
            render()
            return
        }
        val site = VideoHosts.siteOf(VideoHosts.all(app), url)?.name ?: VideoHosts.hostOf(url)?.removePrefix("www.") ?: url
        val what = if (audio) QuickShareText.audioBeforeRead(QuickSharePrefs.audio(app).format) else QuickShareText.upTo(quality)
        val title = sharedTitle(original)?.trim()?.takeIf { it.isNotEmpty() && !it.startsWith("http", ignoreCase = true) }
        worker.execute {
            val out = VideoJobs.createDirect(app, url, title, if (audio) "audio" else quality)
            ui.post {
                if (isDestroyed || isFinishing) return@post
                when (out) {
                    is VideoJobs.Direct.Added -> showBar(
                        QuickShareText.ADDING_TO_MAGLEV,
                        if (out.serviceStarted) QuickShareText.barLine(site, what) else QuickShareText.BAR_STARTS_LATER,
                        out.id,
                    )
                    VideoJobs.Direct.Already -> showBar(QuickShareText.BAR_ALREADY, site, null)
                    VideoJobs.Direct.Failed -> {
                        startVideo(url, viaPage = false, fromPage = false)
                        video?.writeFailed()
                    }
                }
            }
        }
    }

    /**
     * Shrinks this activity to the bar: a window only as tall as the bar, at the bottom, that lets every tap outside it
     * through to the app behind (and closes on that tap). [job] is the job Undo takes back; null shows Open only.
     */
    private fun showBar(title: String, line: String?, job: String?) {
        val w = window
        w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        w.setGravity(Gravity.BOTTOM)
        w.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
        w.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH)
        val b = QuickShareBar(this, QuickShareCard.palette(this, QuickSharePrefs.appearanceMode(applicationContext)))
        bar = b
        barJob = job
        val open = QuickShareBar.Action(QuickShareText.OPEN) { launchApp("maglev://from/notification") }
        val actions = if (job != null) listOf(QuickShareBar.Action(QuickShareText.UNDO) { undo() }, open) else listOf(open)
        b.show(title, line, actions)
        setContentView(b.view)
        ui.postDelayed(closeBar, QuickShareBar.showMs(this))
    }

    /** Undo on the bar: the job goes at whatever state it reached, then "Cancelled" for a moment. Nothing is posted. */
    private fun undo() {
        val id = barJob ?: return
        barJob = null
        val app = applicationContext
        worker.execute { VideoJobs.cancel(app, id) }
        ui.removeCallbacks(closeBar)
        bar?.show(QuickShareText.BAR_CANCELLED, null, emptyList())
        ui.postDelayed(closeBar, QuickShareBar.CANCELLED_MS)
    }

    /** The title the sending app put with the link (the YouTube app does), shown until the read brings the real one. */
    private fun sharedTitle(i: Intent): String? = try {
        (i.getCharSequenceExtra(Intent.EXTRA_TITLE) ?: i.getCharSequenceExtra(Intent.EXTRA_SUBJECT))?.toString()
    } catch (e: Exception) {
        null
    }

    private fun stateNow(): CardState {
        val open = CardButton(CardAction.OPEN_IN_MAGLEV, QuickShareText.OPEN_IN_MAGLEV)
        val close = CardButton(CardAction.CLOSE, QuickShareText.CLOSE)
        return when (cls.kind) {
            ShareKind.NONE -> CardState(
                Glyph.WARNING, QuickShareText.NO_LINK, null, null, null, close,
                CardButton(CardAction.COPY_DETAILS, QuickShareText.COPY_DETAILS),
            )
            ShareKind.WEB_PAGE -> {
                val u = unsure
                when {
                    checking -> CardState(Glyph.PAGE, QuickShareText.CHECKING, host(cls.source), null, null, close, null, busy = true)
                    // Find videos opens the link in Maglev's browser, which also handles a link that turns out to be a file.
                    u != null -> CardState(
                        Glyph.WARNING, if (u == Unsure.BUSY) QuickShareText.SERVER_BUSY else QuickShareText.COULD_NOT_CHECK,
                        host(cls.source), null, null,
                        CardButton(CardAction.TRY_AGAIN, QuickShareText.TRY_AGAIN),
                        CardButton(CardAction.FIND_VIDEOS, QuickShareText.FIND_VIDEOS),
                    )
                    else -> CardState(
                        Glyph.PAGE, QuickShareText.WEB_PAGE, host(cls.source), null, null,
                        CardButton(CardAction.FIND_VIDEOS, QuickShareText.FIND_VIDEOS), close,
                    )
                }
            }
            else -> {
                val glyph = if (cls.kind == ShareKind.FILE_LINK) Glyph.FILE else Glyph.MAGNET
                val title = info.name ?: displayName ?: cls.name ?: when (cls.kind) {
                    ShareKind.MAGNET -> QuickShareText.MAGNET_NAME
                    ShareKind.TORRENT_FILE -> QuickShareText.TORRENT_NAME
                    else -> QuickShareAdd.displayUrl(cls.source ?: "").ifEmpty { QuickShareText.SIZE_UNKNOWN }
                }
                val source = when (cls.kind) {
                    ShareKind.MAGNET -> QuickShareText.MAGNET_NAME
                    ShareKind.TORRENT_FILE -> host(cls.source) ?: QuickShareText.TORRENT_NAME
                    else -> host(cls.source) ?: ""
                }
                val sizeText = when {
                    info.sizeBytes != null -> size(info.sizeBytes!!) + (info.fileCount?.takeIf { it > 1 }?.let { " · $it files" } ?: "")
                    !loaded -> QuickShareText.GETTING_DETAILS
                    else -> QuickShareText.SIZE_UNKNOWN
                }
                val detail = listOf(sizeText, source).filter { it.isNotEmpty() }.joinToString(" · ")
                val e = existing
                val low = lowSpace
                when {
                    engineFailed -> CardState(Glyph.WARNING, title, detail, null, QuickShareText.ENGINE_FAILED, close, open)
                    e != null -> CardState(glyph, title, "${QuickShareText.ALREADY_IN} · ${e.percent}% done", null, null, open, null)
                    low != null -> CardState(
                        Glyph.WARNING, title, detail, folderName(), QuickShareText.notEnoughSpace(size(low.shortfallBytes), low.othersPending),
                        CardButton(CardAction.DOWNLOAD_ANYWAY, QuickShareText.DOWNLOAD_ANYWAY, !adding),
                        CardButton(CardAction.FREE_UP_SPACE, QuickShareText.FREE_UP_SPACE),
                    )
                    else -> CardState(
                        glyph, title, detail, folderName(), if (addError) QuickShareText.COULD_NOT_ADD else null,
                        if (adding) CardButton(CardAction.DOWNLOAD, QuickShareText.ADDING, false) else CardButton(CardAction.DOWNLOAD, QuickShareText.DOWNLOAD),
                        open,
                    )
                }
            }
        }
    }

    // endregion

    // region work

    /** Reads what the source is: starts the engine, asks the core, checks for a duplicate and for space. Updates the card when done. */
    private fun inspect() {
        val app = applicationContext
        worker.execute {
            if (cls.kind == ShareKind.TORRENT_FILE && cls.source?.let { it.startsWith("content://", true) || it.startsWith("file://", true) } == true) {
                localTorrent = QuickShareAdd.localize(app, cls.source!!)
                if (cls.name == null && cls.source!!.startsWith("content://", true)) displayName = QuickShareAdd.displayName(app, cls.source!!)
                ui.post { render() }
            }
            if (!QuickShareAdd.startEngine(app)) {
                engineFailed = true
                loaded = true
                ui.post { render() }
                return@execute
            }
            settle(cls, QuickShareAdd.inspect(cls, localTorrent))
            ui.post { render() }
        }
    }

    /** What the card knows once the source is read, plus the duplicate and space checks. Worker thread. */
    private fun settle(c: ShareClass, got: QuickShareAdd.Info) {
        info = got
        existing = QuickShareAdd.findExisting(c, got)
        lowSpace = if (existing == null) got.sizeBytes?.let { QuickShareAdd.lowSpace(it) } else null
        loaded = true
    }

    /**
     * Asks the server what the link is, with the request Add a link makes, and waits at most [ASK_MS] for engine start
     * and answer together. A file answer turns the card into the file card, with the name and size the server gave. Only
     * a page answer (HTML) gives the page card. A busy server, any other failure or no answer in time gives the
     * "couldn't check" card, which can ask again ([retryAsk]). Download is offered, not started, unless "Add without
     * asking" is on: then a file answer adds the link at once, like a link whose name already says it is a file.
     */
    private fun askServer() {
        val url = cls.source
        if (url == null) { checking = false; unsure = Unsure.FAILED; render(); return }
        val app = applicationContext
        val id = ++askId
        val deadline = SystemClock.elapsedRealtime() + ASK_MS
        ui.removeCallbacks(giveUp)
        ui.postDelayed(giveUp, ASK_MS)
        worker.execute {
            val answer = if (QuickShareAdd.startEngine(app)) {
                QuickShareAdd.askServer(url, deadline - SystemClock.elapsedRealtime())
            } else {
                QuickShareAdd.Answer.Failed
            }
            ui.post { onServerAnswer(id, url, answer) }
        }
    }

    /** "Try again": a new ask with a fresh [ASK_MS]. The earlier ask's answer, if it still comes, is ignored by its id. */
    private fun retryAsk() {
        if (checking || unsure == null) return
        unsure = null
        checking = true
        render()
        askServer()
    }

    /** Main thread. Ignored once the card closed, stopped waiting, or asked again, so a late answer changes nothing. */
    private fun onServerAnswer(id: Int, url: String, answer: QuickShareAdd.Answer) {
        if (id != askId || !checking || isDestroyed) return
        checking = false
        ui.removeCallbacks(giveUp)
        when (answer) {
            is QuickShareAdd.Answer.File -> {
                Log.i(TAG, "the server says the link is a file")
                val c = ShareClass(ShareKind.FILE_LINK, url, answer.info.name, null)
                cls = c
                info = answer.info
                // Add without asking promises that file links start at once. A name like 10Mb.dat only turns out to be a
                // file here, so the setting has to apply to this answer too. Only a share gets here (a link a web page
                // opened never asks the server), and the add carries no cookies, like any add without a card.
                if (QuickSharePrefs.addWithoutAsking(applicationContext)) {
                    adding = true
                    render()
                    addWithoutCard()
                    return
                }
                worker.execute {
                    settle(c, answer.info)
                    ui.post { if (!isDestroyed) render() }
                }
            }
            // A page, or a 403 on a link with no file extension, gets a quiet read of the shared link.
            QuickShareAdd.Answer.Page -> { Log.i(TAG, "the server says the link is a page"); startVideo(url, viaPage = true, fromPage = false); return }
            QuickShareAdd.Answer.Forbidden -> { Log.i(TAG, "the server refused the check (403)"); startVideo(url, viaPage = true, fromPage = false); return }
            QuickShareAdd.Answer.Busy -> { Log.i(TAG, "the server is busy"); unsure = Unsure.BUSY }
            QuickShareAdd.Answer.Failed -> { Log.i(TAG, "the server could not be asked"); unsure = Unsure.FAILED }
        }
        render()
    }

    private fun onAction(a: CardAction) {
        val v = video
        if (v != null) {
            when (a) {
                CardAction.CLOSE -> finish()
                CardAction.DOWNLOAD -> v.download()
                CardAction.DOWNLOAD_ANYWAY -> v.download(anyway = true)
                CardAction.MORE_OPTIONS -> v.moreOptions()
                CardAction.TRY_AGAIN, CardAction.READ_VIDEO -> v.tryAgain()
                CardAction.OPEN_BROWSER, CardAction.FIND_VIDEOS -> v.openBrowser()
                CardAction.CHOOSE_VIDEOS -> v.chooseVideos()
                CardAction.GET_PLAYLIST -> v.getPlaylist()
                CardAction.UPDATE -> v.update()
                CardAction.SIGN_IN -> v.signIn()
                CardAction.TRY_ACCOUNT -> v.tryWithAccount()
                CardAction.OPEN_OPTIONS -> v.openOptions()
                CardAction.OTHER_WAYS -> v.otherWays()
                CardAction.PRIVATE_SETTINGS -> v.privateSettings()
                CardAction.ASK_YES -> v.answerNextTime(true)
                CardAction.ASK_NO -> v.answerNextTime(false)
                CardAction.CHANGE_SETTINGS -> v.changeSettings()
                CardAction.FREE_UP_SPACE -> openMaglev(Uri.parse("maglev://free-space"))
                CardAction.OPEN_IN_MAGLEV, CardAction.COPY_DETAILS -> Unit
            }
            return
        }
        when (a) {
            CardAction.CLOSE -> finish()
            CardAction.OPEN_IN_MAGLEV -> openMaglev(null)
            CardAction.FREE_UP_SPACE -> openMaglev(Uri.parse("maglev://free-space"))
            CardAction.TRY_AGAIN -> retryAsk()
            CardAction.FIND_VIDEOS -> openMaglev(Uri.parse("maglev://browser?url=" + Uri.encode(cls.source ?: "")))
            CardAction.DOWNLOAD, CardAction.DOWNLOAD_ANYWAY -> download()
            CardAction.COPY_DETAILS -> copyDetails()
            CardAction.MORE_OPTIONS, CardAction.OPEN_BROWSER, CardAction.CHOOSE_VIDEOS, CardAction.GET_PLAYLIST,
            CardAction.READ_VIDEO, CardAction.UPDATE, CardAction.SIGN_IN, CardAction.TRY_ACCOUNT, CardAction.OPEN_OPTIONS,
            CardAction.OTHER_WAYS, CardAction.PRIVATE_SETTINGS, CardAction.ASK_YES, CardAction.ASK_NO, CardAction.CHANGE_SETTINGS -> Unit
        }
    }

    /** Copies the hand-off's shape (no values) so a bug report can say how the other app sent it (issue #162). */
    private fun copyDetails() {
        try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("Maglev share details", shape))
            Toast.makeText(this, QuickShareText.DETAILS_COPIED, Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            // Nothing else to do: the card stays.
        }
    }

    private fun download() {
        if (adding) return
        adding = true
        addError = false
        render()
        val app = applicationContext
        worker.execute {
            // A magnet still being read must stop first, or the add would wait for it.
            cls.infoHash?.let { if (!loaded) EngineHost.cancelResolve(it) }
            if (cls.kind == ShareKind.TORRENT_FILE && localTorrent == null && cls.source?.startsWith("content://", true) == true) {
                localTorrent = QuickShareAdd.localize(app, cls.source!!)
            }
            // Only the user's own tap on Download attaches the browser's sign-in; a share alone never does.
            val out = QuickShareAdd.add(app, cls, localTorrent, signedIn = true)
            ui.post { finishAdd(out) }
        }
    }

    /** No card: add now, say so with a Toast, close. A duplicate says so instead. */
    private fun addWithoutCard() {
        val app = applicationContext
        worker.execute {
            if (cls.kind == ShareKind.TORRENT_FILE && cls.source?.let { it.startsWith("content://", true) || it.startsWith("file://", true) } == true) {
                localTorrent = QuickShareAdd.localize(app, cls.source!!)
            }
            val out = QuickShareAdd.add(app, cls, localTorrent)
            ui.post { finishAdd(out) }
        }
    }

    /** No card: send the magnet to the service now, say so with a Toast, close. A failure opens Add torrent instead. */
    private fun sendToService(service: DebridService) {
        val source = cls.source ?: run { finish(); return }
        val app = applicationContext
        worker.execute {
            val out = ShareDebrid.send(app, source, service)
            ui.post {
                when {
                    out.ok -> { toast(ShareDebrid.sendingText(service)); finish() }
                    out.duplicate -> { toast(QuickShareText.ALREADY_IN); finish() }
                    // The service said no (signed out, plan, network): Add torrent explains it and offers Download directly.
                    else -> openMaglev(null)
                }
            }
        }
    }

    private fun finishAdd(out: QuickShareAdd.Outcome) {
        adding = false
        when {
            out.ok -> {
                toast(if (out.serviceBlocked) QuickShareText.ADDED_SERVICE_LATER else QuickShareText.ADDED)
                finish()
            }
            out.duplicate -> {
                if (card == null) { toast(QuickShareText.ALREADY_IN); finish(); return }
                // The card may have closed while the add ran; the worker is shut down then, and execute would throw.
                if (isDestroyed) return
                existing = QuickShareAdd.Existing(0)
                render()
                worker.execute {
                    val e = QuickShareAdd.findExisting(cls, info)
                    if (e != null) { existing = e; ui.post { render() } }
                }
            }
            out.code == "ENGINE_UNAVAILABLE" -> {
                if (card == null) { toast(QuickShareText.ENGINE_FAILED); finish(); return }
                engineFailed = true
                render()
            }
            else -> {
                if (card == null) { toast(QuickShareText.COULD_NOT_ADD); finish(); return }
                addError = true
                render()
            }
        }
    }

    private fun toast(text: String) {
        Toast.makeText(applicationContext, text, Toast.LENGTH_SHORT).show()
    }

    // endregion

    /** The one card on screen, process-wide. A share from another app can make a new instance in another task. Main thread. */
    private object CurrentCard {
        private var ref: java.lang.ref.WeakReference<QuickShareActivity>? = null

        fun claim(a: QuickShareActivity) {
            val old = ref?.get()
            ref = java.lang.ref.WeakReference(a)
            if (old != null && old !== a && !old.isFinishing) old.replaced()
        }

        fun release(a: QuickShareActivity) {
            if (ref?.get() === a) ref = null
        }
    }

    /** Why a link could not be placed: the server said it is busy (429, 503), or it could not be asked or did not answer. */
    private enum class Unsure { BUSY, FAILED }

    private companion object {
        const val TAG = "MaglevShare"

        /** The manifest alias that makes Maglev a browser (plugins/withShareIntents.js), fully qualified like the app icon aliases. */
        const val OPEN_WEB_LINK = "com.maglev.OpenWebLink"

        /** An http(s) address and nothing else, the only data the alias filter lets in. */
        val WEB_LINK = Regex("^https?://\\S+$", RegexOption.IGNORE_CASE)

        /** How long the card asks a server what a link is before it gives up and says it could not check. */
        const val ASK_MS = 5_000L

        /** Extras download managers (1DM, ADM) and some browsers use for the link (issue #162). Read only as text. */
        val LINK_EXTRAS = listOf("url", "link", "uri", "android.intent.extra.URL", "com.android.browser.application_id_url")
    }
}
