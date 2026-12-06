package com.maglev.engine.share

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.util.Log
import com.maglev.engine.browser.LocalHost
import com.maglev.engine.videosites.AudioAdd
import com.maglev.engine.videosites.AudioLadder
import com.maglev.engine.videosites.PlaylistQueue
import com.maglev.engine.videosites.VideoHosts
import com.maglev.engine.videosites.VideoJobs
import com.maglev.engine.videosites.VideoSiteInfo
import com.maglev.engine.videosites.VideoSites
import com.maglev.engine.videosites.signin.SignInCookies
import com.maglev.engine.videosites.signin.SignInSites
import com.maglev.engine.videosites.signin.SignInSources
import com.maglev.engine.videosites.signin.SignInStore
import com.maglev.engine.videosites.signin.SignInTickets
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The Quick card for a video link ([model](../../../../../../../../../../specs/video-sites-quick/QuickCard.tla)). It
 * opens at once, before anything is read; Download and More options are on at once and stay on while the read runs,
 * also after 60 s. Each model action is one function here, on the main thread:
 *
 * - [share] (`YouShare`), [kill] (`YouClose`, and the old read on a second share), [tryAgain] (`YouTryAgain`),
 *   [pickQuality], [pickType], [download] (`YouTapDownload`), [moreOptions] (`YouTapMoreOptions`), [chooseVideos], [openBrowser].
 * - [onAnswer] is `ReadAnswers` for the card's read: only the read the card waits for ([readId]) is shown, and a
 *   killed read shows nothing. [sixtySeconds] and [hardLimit] are the timers, started once yt-dlp is ready.
 * - A read's answer goes stale after [VideoSites.FRESH_MS]: Download writes the job with no answer then, so the job
 *   reads again ([VideoJobs.create] decides by the answer's time).
 */
class QuickVideoFlow(
    private val app: Context,
    private val ui: Handler,
    private val worker: ExecutorService,
    private val host: Host,
) {
    /** What the card needs from its activity. */
    interface Host {
        fun render()
        fun finishCard()
        fun launch(link: String, trustedUrl: String?)
        fun toast(text: String)
        fun folderName(): String
        fun gone(): Boolean
    }

    /** The model's `card`: what the card shows. `PAGE_LINK` is a link from a web page, not read until you tap. */
    enum class Phase { PAGE_LINK, READING, SLOW, VIDEO, PLAYLIST, ERROR }

    private sealed class Result {
        class Video(
            val json: String, val info: VideoSiteInfo.Info, val trimmed: JSONObject,
            /** The space check for the video row and for the audio row: the card's switch picks which one counts. */
            val lowVideo: QuickShareAdd.LowSpace?, val lowAudio: QuickShareAdd.LowSpace?,
            /** The Audio the settings ask for, when the read has sound-only files to choose from; null saves the Audio only row. */
            val plan: AudioLadder.Plan?,
            /** The site to ask "Use your account automatically next time?" about, when a read with your account just worked. */
            val askSite: String? = null,
        ) : Result()
        class Playlist(val title: String, val count: Int, val shown: Int, val unavailable: Int, val truncated: Boolean) : Result()
        /** [site] and [source] are the error's `details`; [snap] is what Maglev knows about [site]'s sign-in, for the block. */
        class Failed(
            val code: String, val site: String? = null, val source: String? = null, val snap: SignInSources.Snapshot? = null,
            val browserOk: Boolean = true,
        ) : Result()
    }

    var phase = Phase.READING
        private set
    private var url = ""
    private var sharedTitle: String? = null
    /** "host" (a known video host and path), or "page" (a server check said page or 403): the quiet read. */
    private var via = "host"
    private val quality = QuickSharePrefs.videoQuality(app)
    /** The Quick card's switch: starts on the Save as setting and changes this download only. */
    private var audio = QuickSharePrefs.videoType(app) == "audio"
    /** Photo on the switch: the post's photos, saved full size through the playlist queue. Only offered when the read has photos. */
    private var photo = false
    /** All on the switch: every item of a post with photos and videos, photos as photos and videos as video. Where such a post opens. */
    private var all = false
    private val phoneLanguage = QuickSharePrefs.soundLanguage(app)
    private val audioPrefs = QuickSharePrefs.audio(app)

    private var readSeq = 0
    /** The read the card waits for; 0 for none. */
    private var readId = 0
    private var holder: String? = null
    /** When the current read began (epoch ms); handed to Download options so the 3-minute limit isn't restarted. */
    private var readStartedAt = 0L
    private var preparing = false
    private var still = false
    private var errCode: String? = null
    private var errSite: String? = null
    private var errSource: String? = null
    private var errSnap: SignInSources.Snapshot? = null
    private var errBrowserOk = true
    /** The next read's `signIn`: "auto", or "on" after Try again with my account. */
    private var signInMode = SIGN_AUTO
    /** The next-time question was answered (or the card moved on): it doesn't come back for this card. */
    private var askDone = false
    private var video: Result.Video? = null
    private var answerAt = 0L
    private var playlist: Result.Playlist? = null
    private var picked: Int? = null
    /** Download or More options was tapped: the card is on its way out and ignores any answer. */
    private var leaving = false
    private var addFailed = false
    /**
     * A muted line the share adds when Download right away is on but the card opened anyway because notifications are
     * off: a failure after the bar would have nowhere to show.
     */
    var shareNote: String? = null
    /** Download right away is on and Video quality is Ask each time: a line under the chips says how to skip the card. */
    var askHint = false
    var picture: Bitmap? = null
        private set
    private var pictureFrom: String? = null

    private val stillTimer = Runnable { still = true; host.render() }
    private val slowTimer = Runnable { sixtySeconds() }
    private val hardTimer = Runnable { hardLimit() }
    private val pageTimer = Runnable { pageGiveUp() }

    /** The page-link card also offers the browser when the link came through Open with: that person may only want to watch. */
    private var openInBrowserLine = false

    private val isPlaylistLink get() = VideoHosts.isPlaylist(url)

    // region the model's actions

    /** `YouShare`: a link on a known video host is read at once; [fromPage] links wait for a tap. */
    fun share(link: String, title: String?, viaPage: Boolean, fromPage: Boolean, viaAlias: Boolean = false) {
        url = link
        openInBrowserLine = viaAlias
        sharedTitle = title?.trim()?.takeIf { it.isNotEmpty() && !it.startsWith("http", ignoreCase = true) }
        via = if (viaPage) "page" else "host"
        if (fromPage) {
            phase = Phase.PAGE_LINK
            host.render()
            return
        }
        VideoHosts.youTubeId(url)?.let { fetchPicture("https://i.ytimg.com/vi/$it/hqdefault.jpg") }
        startRead(fresh = false)
    }

    /** The share couldn't write its job: the card it opened instead says so, and Download tries again. */
    fun writeFailed() {
        addFailed = true
        host.render()
    }

    /** The lines the share path adds to a reading or read card. */
    private fun shareLines(): List<String> = listOfNotNull(shareNote, if (askHint && asks) QuickShareText.ASK_HINT else null)

    /** Change, beside the Ask each time hint: Settings › Video sites with Video quality in view. */
    private fun changeButton(): List<VButton> = if (askHint && asks) listOf(VButton(CardAction.CHANGE_SETTINGS, QuickShareText.CHANGE, primary = false)) else emptyList()

    fun changeSettings() {
        if (leaving) return
        leaving = true
        host.launch("maglev://settings/video-sites?focus=video-sites-quality", null)
    }

    /** Kills the card's read and forgets it: `YouClose`, a second share, Try again and the hard limit all go through here. */
    fun kill() {
        clocks(false)
        holder?.let { VideoSites.cancel(it) }
        holder = null
        readId = 0
    }

    /** `YouTryAgain`: on "taking too long" or a failed read. The old read is killed and a fresh one starts, with a new clock. */
    fun tryAgain() {
        if (phase != Phase.SLOW && phase != Phase.ERROR && phase != Phase.PAGE_LINK) return
        // A link from a web page fetches nothing, its picture included, until this tap.
        if (phase == Phase.PAGE_LINK) VideoHosts.youTubeId(url)?.let { fetchPicture("https://i.ytimg.com/vi/$it/hqdefault.jpg") }
        kill()
        startRead(fresh = true)
    }

    /**
     * Try again with my account: a fresh read with `signIn: "on"` (Maglev picks where the account comes from). Only from a
     * sign-in error; the job a Download then saves keeps `auto`, so it uses your account only for a listed site.
     */
    fun tryWithAccount() {
        if (phase != Phase.ERROR) return
        kill()
        startRead(fresh = true, mode = SIGN_ON)
    }

    /**
     * Sign in to {site} (and Sign in with another account): Download options opens with Maglev's sign-in tab on top. The card
     * has no screen under the browser, so it asks Kotlin for a one-shot ticket for the site (128 random bits, in memory, 2
     * minutes) that Download options takes once (`signInTakeTicket`). A link from a web page can't carry a ticket Kotlin issued.
     */
    fun signIn() {
        val site = errSite ?: return
        if (phase != Phase.ERROR || leaving) return
        leaving = true
        val ticket = SignInTickets.issue(site)
        host.launch("maglev://download-options?url=" + Uri.encode(url) + "&signInTicket=" + Uri.encode(ticket), url)
    }

    /** Open: Download options for the link, which reads again and shows the code's block. */
    fun openOptions() {
        if (leaving) return
        leaving = true
        host.launch("maglev://download-options?url=" + Uri.encode(url), url)
    }

    /** Use a cookies file, Open cookies file: Settings → Sites that use your account, with that section open. */
    fun otherWays() = host.launch("maglev://settings/video-sites-sign-in?other=1", null)

    /** Open settings for a private-browsing refusal: Settings → Browser → Privacy and site data. */
    fun privateSettings() = host.launch("maglev://settings/browser-privacy", null)

    /** The next-time question: Yes adds the site to Sites that use your account, No never asks again for it. */
    fun answerNextTime(yes: Boolean) {
        val site = video?.askSite ?: return
        if (askDone) return
        askDone = true
        host.render()
        worker.execute {
            try {
                if (yes) SignInStore.addSite(app, site) else SignInStore.declineSite(app, site)
            } catch (t: Throwable) {
                Log.w(TAG, "next-time answer not saved: ${t.javaClass.simpleName}")
            }
        }
    }

    fun pickQuality(i: Int) {
        if (phase != Phase.VIDEO || !asks) return
        // The chip's place in the list is not its row's place when the audio rows are left out of the chips.
        picked = askIndexes().getOrNull(i) ?: return
        host.render()
    }

    private enum class Kind { ALL, VIDEO, AUDIO, PHOTO }

    /**
     * The All | Video | Audio | Photo switch: [i] is the place of the half tapped among the kinds the read has ([kinds]). It
     * changes this download only, and needs no new read: every row comes from the read the card already has.
     */
    fun pickType(i: Int) {
        if (leaving || phase !in ACTION_PHASES) return
        val next = kinds().getOrNull(i) ?: return
        if (next == kind()) return
        setKind(next)
        host.render()
    }

    private fun setKind(k: Kind) {
        all = k == Kind.ALL
        audio = k == Kind.AUDIO
        photo = k == Kind.PHOTO
    }

    private fun kind(): Kind = if (all) Kind.ALL else if (photo) Kind.PHOTO else if (audio) Kind.AUDIO else Kind.VIDEO

    /**
     * The kinds the switch offers, in its order: only what the post has. A video (a reel) is Video and Audio, never Photo:
     * its cover is not a photo. Photos only is Photo alone. Photos and videos together add All. Before the read, Video
     * and Audio (a card can't know about photos yet).
     */
    private fun kinds(): List<Kind> = listOfNotNull(
        Kind.ALL.takeIf { isMixed() }, Kind.VIDEO.takeIf { hasVideo() }, Kind.AUDIO.takeIf { hasAudio() }, Kind.PHOTO.takeIf { hasPhoto() },
    )

    /** True when the read found photos in the post (Instagram). False before the read. */
    private fun hasPhoto(): Boolean = video?.info?.photos?.isNotEmpty() == true

    /** A post with photos and videos (and a video Maglev can save): All is offered and is where the card opens. */
    private fun isMixed(): Boolean = video?.info?.mixed == true && hasVideo()

    /** "Ask each time" applies to pictures only: Audio has no heights to ask about, a photo is saved full size, and All uses the setting's height. */
    private val asks get() = quality == "ask" && !audio && !photo && !all

    /** True when the read has a row that saves as audio. A card that hasn't read yet assumes it does. */
    private fun hasAudio(): Boolean = video?.let { it.plan != null || it.info.options.any { o -> o.audioOnly } } ?: true

    /** True when the read has a picture row. A card that hasn't read yet assumes it does. */
    private fun hasVideo(): Boolean = video?.info?.options?.any { !it.audioOnly } ?: true

    /** The switch is only a choice when the read has two kinds or more. */
    private fun hasSwitch(): Boolean = kinds().size > 1

    /** The rows "Ask each time" lists as chips: with the switch on the card, Audio is the switch's job, not a chip's. */
    private fun askIndexes(): List<Int> =
        video?.info?.options?.withIndex()?.filter { !hasSwitch() || !it.value.audioOnly }?.map { it.index } ?: emptyList()

    private fun downloadEnabled(): Boolean {
        if (leaving) return false
        if (phase !in ACTION_PHASES) return false
        if (photo) return phase == Phase.VIDEO && hasPhoto()
        if (all) return phase == Phase.VIDEO && isMixed()
        if (audio && phase == Phase.VIDEO && !hasAudio()) return false
        return !asks || (phase == Phase.VIDEO && picked != null)
    }

    /** The quality the job uses: the setting, "audio" for Audio, or the chip picked with "Ask each time". */
    private fun jobQuality(): String {
        if (audio) return "audio"
        if (quality != "ask") return quality
        val o = video?.info?.options?.getOrNull(picked ?: -1) ?: return "best"
        return when {
            o.audioOnly -> "audio"
            o.height != null -> "${o.height}p"
            else -> "best"
        }
    }

    /**
     * `YouTapDownload`. The job is written to disk before the card closes. A read still running goes to the job; a
     * fresh answer is added as it is; a stale one (10 minutes old) is read again by the job.
     */
    fun download(anyway: Boolean = false) {
        if (!downloadEnabled()) return
        if (photo || all) { downloadItems(all); return }
        leaving = true
        addFailed = false
        clocks(false)
        val reading = phase == Phase.READING || phase == Phase.SLOW
        val cardHolder = if (reading) holder else null
        val v = video
        val title = v?.info?.title?.ifEmpty { null } ?: sharedTitle
        val q = jobQuality()
        val answer = if (phase == Phase.VIDEO) v?.json else null
        val at = if (answer != null) answerAt else null
        val link = url
        host.render()
        worker.execute {
            val id = VideoJobs.create(app, link, title, q, cardHolder, answer, at, anyway = anyway)
            ui.post {
                if (id != null) {
                    // The read is the job's now: closing the card must not kill it.
                    if (cardHolder != null) { holder = null; readId = 0 }
                    host.toast(QuickShareText.ADDING_TO_MAGLEV)
                    host.finishCard()
                } else {
                    leaving = false
                    addFailed = true
                    host.render()
                }
            }
        }
    }

    /**
     * Download on Photo or All: every photo of the post (and on All every video too) goes to the playlist queue, written to
     * disk before the card closes. Each entry is the post link with the item's place (`img_index`): a photo reads the post
     * once (the read cache answers the rest) and saves the photo at that place; a video reads its own place. A later fresh
     * link is found by place too.
     */
    private fun downloadItems(withVideos: Boolean) {
        val v = video ?: return
        val photos = v.info.photos
        if (photos.isEmpty()) return
        leaving = true
        addFailed = false
        clocks(false)
        host.render()
        val link = url
        worker.execute {
            val spec = itemsSpec(v.info, link, withVideos, quality)
            // The read used your account for a site you have not listed: each entry reads the post again, so the queue needs the grant.
            val askSite = v.askSite
            val granted = if (askSite != null) spec + mapOf("usedSite" to askSite, "useAccount" to true) else spec
            val res = try { PlaylistQueue.start(app, granted) } catch (t: Throwable) { mapOf("ok" to false) }
            ui.post {
                if (res["ok"] == true) {
                    host.toast(QuickShareText.ADDING_TO_MAGLEV)
                    host.finishCard()
                } else {
                    leaving = false
                    addFailed = true
                    host.render()
                }
            }
        }
    }

    /**
     * `YouTapMoreOptions`: Download options in Maglev. A read still running goes with it: its hold moves to a holder id
     * the screen takes over (`maglev://download-options?url=&holder=`), so the read is never read twice and never
     * left running. If the screen never takes it, the 3-minute limit lets the read go. A finished read waits in the
     * read cache with its time, which the screen checks for age.
     */
    fun moreOptions() {
        if (leaving || phase !in ACTION_PHASES) return
        leaving = true
        clocks(false)
        var held: String? = null
        holder?.let { h ->
            val options = "options-" + VideoSites.newHolder()
            if (VideoSites.handOver(h, options)) {
                held = options
                val left = (readStartedAt + VideoJobs.READ_LIMIT_MS - System.currentTimeMillis()).coerceAtLeast(0)
                OPTIONS_TIMER.schedule({ VideoSites.cancel(options) }, left, TimeUnit.MILLISECONDS)
            }
        }
        holder = null
        readId = 0
        host.launch("maglev://download-options?url=" + Uri.encode(url) + (held?.let { "&holder=" + Uri.encode(it) + "&since=" + readStartedAt } ?: ""), url)
    }

    /** `YouChooseVideos`: a playlist always opens the picker. */
    fun chooseVideos() {
        if (phase != Phase.PLAYLIST) return
        host.launch("maglev://choose-videos?url=" + Uri.encode(url), url)
    }

    /** "Get the playlist" on a video that is part of one. */
    fun getPlaylist() {
        val list = playlistOf(url) ?: return
        val link = "https://www.youtube.com/playlist?list=" + Uri.encode(list)
        host.launch("maglev://choose-videos?url=" + Uri.encode(link), link)
    }

    /** `YouOpenBrowser`: the page in Maglev's browser, where a found stream opens the stream sheet. */
    fun openBrowser() = host.launch("maglev://browser?url=" + Uri.encode(url), null)

    fun update() = host.launch("maglev://settings/updates", null)

    /** An error's step: its main or second button. */
    fun step(s: ErrorStep) = when (s) {
        ErrorStep.BROWSER -> openBrowser()
        ErrorStep.RETRY -> tryAgain()
        ErrorStep.CLOSE -> host.finishCard()
        ErrorStep.UPDATE -> update()
        ErrorStep.OPEN -> openOptions()
    }

    // endregion

    // region reads and timers

    private fun startRead(fresh: Boolean, mode: String = SIGN_AUTO) {
        signInMode = mode
        askDone = false
        val id = ++readSeq
        val h = VideoSites.newHolder()
        // Registered now, so a close before the read starts still stops it.
        VideoSites.reserve(h)
        readId = id
        holder = h
        readStartedAt = System.currentTimeMillis()
        phase = Phase.READING
        errCode = null
        errSite = null
        errSource = null
        errSnap = null
        still = false
        video = null
        playlist = null
        picked = null
        preparing = !VideoSites.isReady()
        host.render()
        val link = url
        val list = isPlaylistLink
        val q = quality
        worker.execute {
            val result = try {
                // The first read after an install unpacks Python. The clocks start once that's done.
                VideoSites.prepare(app)
                ui.post { if (id == readId) { preparing = false; clocks(true); host.render() } }
                if (list) playlistResult(VideoSites.readPlaylist(app, link, 1, h, mode).json)
                else videoResult(VideoSites.read(app, link, h, fresh, null, mode), q)
            } catch (e: VideoSites.VideoSitesException) {
                failed(e)
            } catch (t: Throwable) {
                // The exception's class only: its text can be yt-dlp's, which can hold the account's cookies.
                Log.w(TAG, "read failed: ${t.javaClass.simpleName}")
                Result.Failed(VideoSites.FAILED)
            }
            ui.post { onAnswer(id, result) }
        }
    }

    /** Builds what the card shows from a read, off the main thread: the quality pick and the space check. */
    private fun videoResult(answer: VideoSites.Answer, q: String): Result {
        val json = answer.json
        val trimmed = JSONObject(json)
        if (trimmed.optString("_type") == "playlist") return Result.Failed(PLAYLIST)
        val info = VideoSiteInfo.build(trimmed, phoneLanguage) { VideoHosts.siteOf(VideoHosts.all(app), it) != null }
        // A page no site-specific reader knows: no formats at all is just a page, not a video Maglev can't save.
        if (via == "page" && (trimmed.optJSONArray("formats")?.length() ?: 0) == 0 && info.photos.isEmpty()) return Result.Failed(VideoSites.NOT_SUPPORTED)
        if (info.options.isEmpty() && info.photos.isEmpty()) return Result.Failed("SITE_NO_FORMAT")
        fun low(bytes: Long?): QuickShareAdd.LowSpace? =
            bytes?.let { try { QuickShareAdd.lowSpace(it) } catch (t: Throwable) { null } }
        // A read with your account worked: ask about the site once, unless it is listed or you already said No.
        val askSite = if (answer.signIn.used) answer.signIn.site.takeIf { it.isNotEmpty() && !SignInStore.isListed(app, it) && !SignInStore.isDeclined(app, it) } else null
        // The Audio the settings ask for, chosen once here so the card's line and its space check agree.
        val audioChoice = AudioAdd.choose(info, audioPrefs)
        return Result.Video(
            json, info, trimmed, low(if (q == "ask") null else VideoSiteInfo.pick(info, q)?.estBytes), low(audioChoice?.needBytes),
            audioChoice?.plan, askSite,
        )
    }

    /**
     * A failed read with what the sign-in block needs, found off the main thread (`SignInSources.snapshot` reads the jar and
     * the files): the error's site and source, whether Maglev knows you're signed in, whether its browser can share a sign-in.
     */
    private fun failed(e: VideoSites.VideoSitesException): Result {
        val site = e.site
        val askedFor = e.code == VideoSites.NEEDS_LOGIN || (e.code == SIGN_MISSING && e.source != "file")
        val snap = if (site != null && askedFor) try { SignInSources.snapshot(app, site) } catch (t: Throwable) { null } else null
        val ok = try { SignInCookies.browserSupported() } catch (t: Throwable) { false }
        return Result.Failed(e.code, site, e.source, snap, ok)
    }

    private fun playlistResult(json: String): Result {
        val o = JSONObject(json)
        val entries = o.optJSONArray("entries")
        val shown = entries?.length() ?: 0
        val count = o.optInt("playlist_count", shown).coerceAtLeast(shown)
        // Entries left out as private or removed: the site's count minus what's listed, when the list isn't cut at 100.
        val truncated = o.optBoolean("truncated")
        val unavailable = if (truncated) 0 else (count - shown).coerceAtLeast(0)
        return Result.Playlist(o.optString("title").trim(), count, shown, unavailable, truncated)
    }

    /** `ReadAnswers` for the card's read. A read the card no longer waits for, or a killed one, changes nothing. */
    private fun onAnswer(id: Int, r: Result) {
        if (id != readId || id == 0 || leaving || host.gone()) return
        if (r is Result.Failed && r.code == VideoSites.CANCELLED) return
        clocks(false)
        holder = null
        when (r) {
            is Result.Video -> {
                video = r
                // A read with only one kind decides the mode: audio-only pages (SoundCloud) save as audio whatever Save as says,
                // and a silent video can't be saved as audio.
                // The choices match the post: photos only open on Photo, photos and videos on All, a video (or a sound) on
                // Video or Audio as before; Photo is never picked for a video, whose cover is not a photo.
                when {
                    !hasVideo() && !hasAudio() && hasPhoto() -> setKind(Kind.PHOTO)
                    isMixed() -> setKind(Kind.ALL)
                    else -> {
                        all = false
                        photo = false
                        if (!hasVideo()) audio = true else if (!hasAudio()) audio = false
                    }
                }
                answerAt = System.currentTimeMillis()
                phase = Phase.VIDEO
                if (picture == null) r.info.thumbnail?.let { fetchPicture(it) }
            }
            is Result.Playlist -> { playlist = r; phase = Phase.PLAYLIST }
            is Result.Failed -> {
                if (r.code == PLAYLIST) {
                    phase = Phase.PLAYLIST
                    playlist = null
                } else {
                    errCode = codeShown(r.code)
                    errSite = r.site
                    errSource = r.source
                    errSnap = r.snap
                    errBrowserOk = r.browserOk
                    phase = Phase.ERROR
                }
            }
        }
        host.render()
    }

    /**
     * The code a failed read shows. On a page no site-specific reader knows (the server check called it a page), only a
     * failure that proves a video is there keeps its own message; every other one is "no video here", which has a way
     * out (Maglev's browser) and is where a page link always ended.
     */
    private fun codeShown(code: String): String =
        if (via == "page" && code !in PAGE_KEEPS) VideoSites.NOT_SUPPORTED else code

    /**
     * `PageGiveUp`: a guess on an unlisted page takes about 20 s, not the 60 s a known site gets. The read is killed and
     * the card says the site didn't answer, with Try again and Maglev's browser.
     */
    private fun pageGiveUp() {
        if (phase != Phase.READING || readId == 0 || via != "page") return
        kill()
        errCode = VideoSites.READ_TIMEOUT
        phase = Phase.ERROR
        host.render()
    }

    /** `SixtySecondsPass`: "This site is taking too long". The read keeps going, so a late answer still lands. */
    private fun sixtySeconds() {
        if (phase != Phase.READING || readId == 0) return
        phase = Phase.SLOW
        host.render()
    }

    /** `HardLimit`: 3 minutes with no answer. The read is killed and the card says it couldn't read the video. */
    private fun hardLimit() {
        if (phase != Phase.SLOW || readId == 0) return
        kill()
        errCode = VideoSites.READ_TIMEOUT
        phase = Phase.ERROR
        host.render()
    }

    private fun clocks(on: Boolean) {
        ui.removeCallbacks(stillTimer)
        ui.removeCallbacks(slowTimer)
        ui.removeCallbacks(hardTimer)
        ui.removeCallbacks(pageTimer)
        if (!on) return
        ui.postDelayed(stillTimer, STILL_MS)
        if (via == "page") {
            ui.postDelayed(pageTimer, PAGE_MS)
            return
        }
        ui.postDelayed(slowTimer, SLOW_MS)
        ui.postDelayed(hardTimer, HARD_MS)
    }

    // endregion

    // region picture

    /** The thumbnail, fetched off the main thread: https only, never a local address, at most 2 MB. */
    private fun fetchPicture(link: String) {
        if (!link.startsWith("https://", ignoreCase = true) || pictureFrom == link) return
        val h = Uri.parse(link).host ?: return
        if (LocalHost.isLanHost(h)) return
        pictureFrom = link
        worker.execute {
            val b = try {
                val c = URL(link).openConnection() as HttpURLConnection
                c.connectTimeout = 5000
                c.readTimeout = 5000
                c.instanceFollowRedirects = false
                try {
                    if (c.responseCode != 200 || c.contentLength > MAX_PICTURE) null
                    else c.inputStream.use { s ->
                        val bytes = s.readBytes().takeIf { it.size <= MAX_PICTURE } ?: return@use null
                        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                        var sample = 1
                        while (bounds.outWidth / (sample * 2) >= 640) sample *= 2
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
                    }
                } finally {
                    c.disconnect()
                }
            } catch (t: Throwable) {
                null
            }
            if (b != null) ui.post { if (!host.gone() && pictureFrom == link) { picture = b; host.render() } }
        }
    }

    // endregion

    // region what the card shows

    fun state(): VideoCardState {
        val site = siteName()
        val close = VButton(CardAction.CLOSE, QuickShareText.CLOSE, primary = false)
        val folder = host.folderName()
        val pl = playlist
        return when (phase) {
            Phase.ERROR -> errorCard(site)
            Phase.PLAYLIST -> {
                val lines = ArrayList<String>()
                if (pl != null && pl.truncated) lines += QuickShareText.firstOf(pl.shown, pl.count)
                if (pl != null && pl.unavailable > 0) lines += QuickShareText.unavailableLine(pl.unavailable)
                VideoCardState(
                    site, Icon.QUEUE, null, pl?.title?.ifEmpty { null } ?: sharedTitle ?: QuickShareText.PLAYLIST_TITLE, null, false, null,
                    pl?.let { QuickShareText.playlistMeta(it.count) }, lines, emptyList(), null, folder,
                    listOf(close, VButton(CardAction.CHOOSE_VIDEOS, QuickShareText.CHOOSE_VIDEOS, primary = true)), emptyList(), null,
                )
            }
            Phase.PAGE_LINK -> VideoCardState(
                site, Icon.VIDEO, null, sharedTitle ?: QuickShareText.PAGE_LINK_TITLE, null, false, null, null,
                listOf(VideoHosts.hostOf(url) ?: url), emptyList(), null, folder,
                listOf(VButton(CardAction.READ_VIDEO, QuickShareText.READ_THIS_VIDEO, primary = false), downloadButton()),
                if (openInBrowserLine) listOf(VButton(CardAction.OPEN_BROWSER, QuickShareText.OPEN_IN_BROWSER, primary = false)) else emptyList(),
                null, segment(),
            )
            Phase.READING, Phase.SLOW -> {
                val list = isPlaylistLink
                val waiting = if (list) QuickShareText.READING_PLAYLIST else if (via == "page") QuickShareText.LOOKING_FOR_VIDEO else QuickShareText.READING_VIDEO
                val title = sharedTitle ?: waiting
                val status = when {
                    preparing -> QuickShareText.GETTING_READY
                    still -> QuickShareText.STILL_READING
                    sharedTitle != null -> waiting
                    else -> null
                }
                val slow = phase == Phase.SLOW
                VideoCardState(
                    site, if (list) Icon.QUEUE else Icon.VIDEO, null, title, if (slow) null else status, !slow,
                    if (slow) Notice(Icon.CLOCK, QuickShareText.SLOW_TITLE, QuickShareText.SLOW_BODY, null, error = true) else null,
                    if (list) null else if (audio) QuickShareText.audioBeforeRead(audioPrefs.format) else if (quality == "ask") null else QuickShareText.upTo(quality), if (list) emptyList() else shareLines(), emptyList(),
                    if (addFailed) QuickShareText.COULD_NOT_ADD else null, folder,
                    // Download and More options stay on, also after 60 s: the read keeps going.
                    if (list) listOf(close) else listOf(VButton(CardAction.MORE_OPTIONS, QuickShareText.MORE_OPTIONS, primary = false, enabled = !leaving), downloadButton()),
                    if (slow) listOf(
                        VButton(CardAction.TRY_AGAIN, QuickShareText.TRY_AGAIN, primary = false),
                        VButton(CardAction.OPEN_BROWSER, QuickShareText.OPEN_IN_BROWSER, primary = false),
                    // A guess on an unlisted page can be called off: Close stops the read with the card.
                    ) else if (via == "page") listOf(VButton(CardAction.CLOSE, QuickShareText.CANCEL, primary = false)) else changeButton(),
                    null,
                    if (list) emptyList() else segment(),
                )
            }
            Phase.VIDEO -> if (photo || all) photoCard(site, folder) else {
                val v = video!!
                val info = v.info
                val ask = asks
                val pick = when {
                    audio -> VideoSiteInfo.pick(info, "audio")
                    ask -> info.options.getOrNull(picked ?: -1)
                    else -> VideoSiteInfo.pick(info, quality)
                }
                val lines = ArrayList<String>()
                val count = v.trimmed.optInt("playlist_count", 0)
                if (count > 1) lines += QuickShareText.postVideos(count)
                // The height line tells the truth: when the video has nothing at the asked height, it says so.
                val want = quality.removeSuffix("p").toIntOrNull()
                val tallest = info.options.filter { !it.audioOnly }.maxOfOrNull { it.height ?: 0 } ?: 0
                if (!audio && !ask && want != null && pick?.height != null && pick.height < want && pick.height == tallest) lines += QuickShareText.TALLEST
                lines += shareLines()
                val low = if (ask) null else if (audio) v.lowAudio else v.lowVideo
                val row = if (low != null) {
                    listOf(
                        VButton(CardAction.FREE_UP_SPACE, QuickShareText.FREE_UP_SPACE, primary = false),
                        VButton(CardAction.DOWNLOAD_ANYWAY, QuickShareText.DOWNLOAD_ANYWAY, primary = true, enabled = !leaving),
                    )
                } else {
                    listOf(VButton(CardAction.MORE_OPTIONS, QuickShareText.MORE_OPTIONS, primary = false, enabled = !leaving), downloadButton())
                }
                val warning = when {
                    addFailed -> QuickShareText.COULD_NOT_ADD
                    audio && pick == null && v.plan == null -> QuickShareText.NO_AUDIO
                    low != null -> QuickShareText.notEnoughSpace(VideoSiteInfo.bytes(low.shortfallBytes), low.othersPending)
                    else -> null
                }
                VideoCardState(
                    site, Icon.VIDEO, info.durationSec?.let { duration(it) }, info.title.ifEmpty { null } ?: sharedTitle ?: titleFallback(info),
                    null, false, null,
                    if (ask) null else if (audio && v.plan != null) QuickShareText.youllGetLine(v.plan.line) else pick?.let { QuickShareText.youllGet(if (it.audioOnly) (if (audioPrefs.format == "mp3") QuickShareText.MP3_AUDIO else QuickShareText.M4A_AUDIO) else (it.height?.let { h -> "${h}p video" } ?: "video") + (info.soundName?.let { n -> ", $n sound" } ?: ""), it.estBytes?.let { b -> if (it.extractAudio) "downloads ${VideoSiteInfo.sizeLabel(b, false)}" else VideoSiteInfo.sizeLabel(b, it.sizeExact) }) }, lines,
                    if (ask) askIndexes().map { i -> VChip(chipLabel(info.options[i]), picked == i) } else emptyList(),
                    warning, folder, row,
                    if (low != null) listOf(VButton(CardAction.MORE_OPTIONS, QuickShareText.MORE_OPTIONS, primary = false, enabled = !leaving)) else changeButton(),
                    if (playlistOf(url) != null) VButton(CardAction.GET_PLAYLIST, QuickShareText.GET_PLAYLIST, primary = false) else null,
                    // One choice isn't a switch: a read with only pictures or only audio leaves it out.
                    if (hasSwitch()) segment() else emptyList(),
                    question = nextTimeQuestion(v),
                )
            }
        }
    }

    /**
     * An error replaces the card: the reason, then its way out. A sign-in code shows the block of the spec's table
     * ([signInBlock]); every other code keeps its main and second step ([VideoErrorSteps]).
     */
    private fun errorCard(siteName: String): VideoCardState {
        val code = errCode
        val shown = QuickShareAdd.displayUrl(url).removePrefix("https://").removePrefix("http://")
        val block = signInBlock(code)
        val notice: Notice
        val stack: List<VButton>
        if (block != null) {
            notice = Notice(block.icon, block.title, block.body, shown, error = true)
            stack = block.buttons
        } else {
            val (main, second) = VideoErrorSteps.of(code)
            val icon = when (code) {
                "SITE_PROTECTED", "SITE_UNAVAILABLE" -> Icon.LOCK
                else -> Icon.WARNING
            }
            notice = Notice(icon, QuickShareText.errorTitle(code, errSource), QuickShareText.errorBody(code, errSite, errSource), shown, error = true)
            stack = listOfNotNull(stepButton(main, true), second?.let { stepButton(it, false) })
        }
        return VideoCardState(
            siteName, Icon.VIDEO, null, null, null, false, notice,
            null, emptyList(), emptyList(), null, null, emptyList(), stack, null,
        )
    }

    private class SignInBlock(val icon: Icon, val title: String, val body: String, val buttons: List<VButton>)

    /**
     * The sign-in block for [code] (spec: A video needs your account, and the code table), or null for a code that isn't one.
     * Same buttons and rules as the screens, with no switch. Without `GET_COOKIE_INFO` no Sign in button is shown anywhere.
     */
    private fun signInBlock(code: String?): SignInBlock? {
        val site = errSite
        val close = VButton(CardAction.CLOSE, QuickShareText.CLOSE, primary = false)
        val otherWays = VButton(CardAction.OTHER_WAYS, QuickShareText.OTHER_WAYS, primary = true)
        return when (code) {
            VideoSites.NEEDS_LOGIN, SIGN_MISSING -> {
                if (code == SIGN_MISSING && errSource == "file") {
                    return SignInBlock(
                        Icon.LOCK, QuickShareText.errorTitle(code, errSource), QuickShareText.errorBody(code, site, errSource),
                        listOf(VButton(CardAction.OTHER_WAYS, QuickShareText.OPEN_COOKIES_FILE, primary = true), close),
                    )
                }
                val title = QuickShareText.NEEDS_TITLE_SHORT
                val snap = errSnap
                if (site == null || snap == null) {
                    // Nothing known about the site: the way on is Download options, which reads again and shows the block.
                    return SignInBlock(Icon.LOCK, title, QuickShareText.errorBody(VideoSites.NEEDS_LOGIN, site, null), listOf(stepButton(ErrorStep.OPEN, true), close))
                }
                val body = QuickShareText.errorBody(VideoSites.NEEDS_LOGIN, site, null)
                when {
                    // A phone without profiles with private browsing in use: signing in only lasts until you leave the browser.
                    snap.privateActive && !snap.fileCovers && snap.browserAvailable ->
                        SignInBlock(Icon.LOCK, QuickShareText.PRIVATE_SIGN_IN_TITLE, QuickShareText.PRIVATE_SIGN_IN_BODY,
                            listOf(VButton(CardAction.PRIVATE_SETTINGS, QuickShareText.OPEN_SETTINGS, primary = true), close))
                    !snap.browserAvailable -> SignInBlock(
                        Icon.WARNING, title, body,
                        listOfNotNull(otherWays, if (snap.fileCovers && !snap.fileUnreadable) VButton(CardAction.TRY_ACCOUNT, QuickShareText.TRY_WITH_ACCOUNT, primary = false) else null),
                    )
                    snap.known -> SignInBlock(
                        Icon.LOCK, title, body + "\n" + QuickShareText.signedInTo(site),
                        listOf(
                            VButton(CardAction.TRY_ACCOUNT, QuickShareText.TRY_WITH_ACCOUNT, primary = true),
                            VButton(CardAction.SIGN_IN, QuickShareText.ANOTHER_ACCOUNT, primary = false),
                        ),
                    )
                    else -> SignInBlock(
                        Icon.LOCK, title, body,
                        listOf(
                            VButton(CardAction.SIGN_IN, QuickShareText.signInTo(site), primary = true, caption = QuickShareText.SIGN_IN_CAPTION),
                            VButton(CardAction.TRY_ACCOUNT, QuickShareText.TRY_WITH_ACCOUNT, primary = false),
                        ),
                    )
                }
            }
            VideoSites.SIGN_IN_REFUSED -> SignInBlock(
                Icon.LOCK, QuickShareText.errorTitle(code), QuickShareText.errorBody(code, site),
                listOfNotNull(
                    VButton(CardAction.CLOSE, QuickShareText.CLOSE, primary = true),
                    if (site != null && errBrowserOk) VButton(CardAction.SIGN_IN, QuickShareText.ANOTHER_ACCOUNT, primary = false) else null,
                ),
            )
            // Signing in again won't help: Try again reads once more with the same account.
            VideoSites.BLOCKED_WITH_SIGN_IN -> SignInBlock(
                Icon.CLOCK, QuickShareText.errorTitle(code), QuickShareText.errorBody(code, site),
                listOf(VButton(CardAction.CLOSE, QuickShareText.CLOSE, primary = true), VButton(CardAction.TRY_ACCOUNT, QuickShareText.TRY_AGAIN, primary = false)),
            )
            VideoSites.RATE_LIMITED -> SignInBlock(
                Icon.CLOCK, QuickShareText.errorTitle(code), QuickShareText.errorBody(code, site), listOf(VButton(CardAction.CLOSE, QuickShareText.CLOSE, primary = true)),
            )
            SIGN_PRIVATE -> SignInBlock(
                Icon.LOCK, QuickShareText.errorTitle(code), QuickShareText.errorBody(code, site),
                listOf(VButton(CardAction.PRIVATE_SETTINGS, QuickShareText.OPEN_SETTINGS, primary = true), close),
            )
            SIGN_BROWSER_UNSUPPORTED -> SignInBlock(
                Icon.WARNING, QuickShareText.errorTitle(code), QuickShareText.errorBody(code, site), listOf(otherWays, close),
            )
            SIGN_FILE_UNREADABLE -> SignInBlock(
                Icon.LOCK, QuickShareText.errorTitle(code), QuickShareText.errorBody(code, site),
                listOf(VButton(CardAction.OTHER_WAYS, QuickShareText.OPEN_COOKIES_FILE, primary = true), close),
            )
            SIGN_UNAVAILABLE -> SignInBlock(
                Icon.LOCK, QuickShareText.errorTitle(code), QuickShareText.errorBody(code, site),
                listOf(VButton(CardAction.TRY_AGAIN, QuickShareText.TRY_AGAIN, primary = true), close),
            )
            else -> null
        }
    }

    private fun segment(): List<VChip> = kinds().map { k ->
        VChip(when (k) { Kind.ALL -> QuickShareText.ALL; Kind.VIDEO -> QuickShareText.VIDEO; Kind.AUDIO -> QuickShareText.AUDIO; Kind.PHOTO -> QuickShareText.PHOTO }, k == kind())
    }

    /** A title for a read with none: the first row's file name, or the first photo's. */
    private fun titleFallback(info: VideoSiteInfo.Info): String =
        (info.options.firstOrNull()?.let { VideoSiteInfo.fileName(info, it) } ?: info.photos.firstOrNull()?.let { VideoSiteInfo.photoFileName(info, it) } ?: "")
            .substringBeforeLast('.')

    /**
     * The card on Photo ("You'll get the photo · 1080 × 1350", "You'll get all 5 photos") or on All ("You'll get 3 photos
     * and 2 videos").
     */
    private fun photoCard(site: String, folder: String?): VideoCardState {
        val v = video!!
        val info = v.info
        val photos = info.photos
        val line = when {
            all -> QuickShareText.youllGetEverything(photos.size, info.videoItems.size)
            photos.size == 1 -> QuickShareText.youllGetPhoto(photos[0].width, photos[0].height)
            else -> QuickShareText.youllGetAllPhotos(photos.size)
        }
        val lines = when {
            all -> listOf(QuickShareText.allOneByOne(allQuality(quality)))
            photos.size > 1 -> listOf(QuickShareText.PHOTOS_ONE_BY_ONE)
            else -> emptyList()
        }
        return VideoCardState(
            site, Icon.VIDEO, null, info.title.ifEmpty { null } ?: sharedTitle ?: titleFallback(info),
            null, false, null, line, lines, emptyList(),
            if (addFailed) QuickShareText.COULD_NOT_ADD else null, folder,
            listOf(VButton(CardAction.MORE_OPTIONS, QuickShareText.MORE_OPTIONS, primary = false, enabled = !leaving), downloadButton()),
            emptyList(), null,
            if (hasSwitch()) segment() else emptyList(),
            question = nextTimeQuestion(v),
        )
    }

    /** "Use your account automatically next time?", asked once after a read that used your account for a site not on the list. */
    private fun nextTimeQuestion(v: Result.Video): Question? = v.askSite?.takeIf { !askDone && !leaving }?.let { askedSite ->
        Question(
            QuickShareText.askNextTime(askedSite),
            if (askedSite == SignInSites.YOUTUBE) QuickShareText.YT_RISK else null,
            VButton(CardAction.ASK_YES, QuickShareText.YES, primary = true),
            VButton(CardAction.ASK_NO, QuickShareText.NO, primary = false),
        )
    }

    private fun downloadButton(): VButton {
        val label = if (asks && !(phase == Phase.VIDEO && picked != null)) QuickShareText.PICK_QUALITY else QuickShareText.DOWNLOAD
        return VButton(CardAction.DOWNLOAD, label, primary = true, enabled = downloadEnabled())
    }

    private fun stepButton(s: ErrorStep, primary: Boolean): VButton = when (s) {
        ErrorStep.BROWSER -> VButton(CardAction.OPEN_BROWSER, QuickShareText.OPEN_IN_BROWSER, primary)
        ErrorStep.RETRY -> VButton(CardAction.TRY_AGAIN, QuickShareText.TRY_AGAIN, primary)
        ErrorStep.CLOSE -> VButton(CardAction.CLOSE, QuickShareText.CLOSE, primary)
        ErrorStep.UPDATE -> VButton(CardAction.UPDATE, QuickShareText.UPDATE_NOW, primary)
        ErrorStep.OPEN -> VButton(CardAction.OPEN_OPTIONS, QuickShareText.OPEN, primary)
    }

    /** A listed site's own name; any other site is named from what the read found ("Snapchat"), else its host. */
    private fun siteName(): String {
        val list = VideoHosts.all(app)
        VideoHosts.siteOf(list, url)?.name?.let { return it }
        val t = video?.trimmed
        return VideoHosts.displayName(url, t?.optString("webpage_url"), t?.optString("extractor_key"))
    }

    private fun chipLabel(o: VideoSiteInfo.Option): String = VideoSiteInfo.line(o)

    // endregion

    companion object {
        private const val TAG = "MaglevVideoCard"
        const val STILL_MS = 8_000L
        const val SLOW_MS = 60_000L
        const val HARD_MS = 3 * 60_000L
        /** How long a read of an unlisted page, guessed from the server check, may take before the card gives up. */
        const val PAGE_MS = 20_000L
        private const val MAX_PICTURE = 2 * 1024 * 1024
        private const val PLAYLIST = "PLAYLIST"
        private const val SIGN_AUTO = VideoSites.SIGN_IN_AUTO
        private const val SIGN_ON = VideoSites.SIGN_IN_ON
        private const val SIGN_MISSING = "SIGN_IN_MISSING"
        private const val SIGN_PRIVATE = "SIGN_IN_PRIVATE"
        private const val SIGN_BROWSER_UNSUPPORTED = "SIGN_IN_BROWSER_UNSUPPORTED"
        private const val SIGN_FILE_UNREADABLE = "SIGN_IN_FILE_UNREADABLE"
        private const val SIGN_UNAVAILABLE = "SIGN_IN_UNAVAILABLE"
        /** The failures of an unlisted page's read that prove a video is there, so they keep their own message. */
        private val PAGE_KEEPS = setOf(
            "SITE_NEEDS_LOGIN", "SITE_PROTECTED", "VIDEO_SITES_OUTDATED", "SITE_STREAM_ONLY", "STREAM_LIVE", "SITE_UPCOMING",
            "NETWORK", "LAN_ADDRESS", VideoSites.READ_TIMEOUT, VideoSites.CANCELLED,
            VideoSites.SIGN_IN_REFUSED, VideoSites.BLOCKED_WITH_SIGN_IN, VideoSites.RATE_LIMITED, SIGN_MISSING, SIGN_PRIVATE,
            SIGN_BROWSER_UNSUPPORTED, SIGN_FILE_UNREADABLE, SIGN_UNAVAILABLE,
        )
        private val ACTION_PHASES = setOf(Phase.PAGE_LINK, Phase.READING, Phase.SLOW, Phase.VIDEO)

        /** Lets a read handed to the add screen go after 3 minutes if the screen never joined it. Outlives the card. */
        private val OPTIONS_TIMER = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "maglev-options-timer").apply { isDaemon = true } }

        /** `4:12`, `1:02:03`. */
        fun duration(sec: Double): String {
            val s = sec.toLong()
            val h = s / 3600
            val m = (s % 3600) / 60
            val r = s % 60
            return if (h > 0) String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, r) else String.format(java.util.Locale.US, "%d:%02d", m, r)
        }

        /**
         * The page link a photo is saved with: the post with its place (`img_index`) when the post has more than one photo
         * or the photo isn't the first item, else the post alone. Mirrors `photoPage` in utils/videoSites.ts.
         */
        fun photoPage(url: String, position: Int, count: Int): String =
            if (count > 1 || position > 1) VideoHosts.photoLink(url, position) else VideoHosts.postLink(url)

        /**
         * The playlist queue of a post's photos (Photo), or of its photos and videos (All): one entry per item, each the post
         * link with the item's place. Shared by the card's Download and the background job, so both save the same things.
         */
        fun itemsSpec(info: VideoSiteInfo.Info, link: String, withVideos: Boolean, videoSetting: String): Map<String, Any?> {
            val videos = if (withVideos) info.videoItems else emptyList()
            val count = info.photos.size + videos.size
            val base = VideoSiteInfo.cleanTitle(info.title).ifEmpty { QuickShareText.PHOTO }
            val items = info.photos.map { p -> p.position to true } + videos.map { it.position to false }
            val entries = items.sortedBy { it.first }.map { (position, isPhoto) ->
                val e = mapOf(
                    "id" to (if (isPhoto) "photo-$position" else "video-$position"),
                    "title" to if (count > 1) "$base $position" else base,
                    "url" to photoPage(link, position, count),
                )
                if (withVideos) e + ("kind" to (if (isPhoto) "photo" else "video")) else e
            }
            return mapOf(
                "title" to (info.title.ifEmpty { base }), "pageUrl" to VideoHosts.postLink(link),
                "quality" to (if (withVideos) allQuality(videoSetting) else "photo"),
                "signIn" to VideoSites.SIGN_IN_AUTO, "entries" to entries,
            )
        }

        /** The queue quality All saves a post's videos at: the Video quality setting, "best" (up to 1080p) for a taller one or Ask each time. */
        fun allQuality(setting: String): String = if (setting in setOf("1080p", "720p", "480p", "360p")) setting else "best"

        /** The playlist id of a single video that's part of one (`watch?v=…&list=…`), never an automatic mix (`RD…`). */
        fun playlistOf(url: String): String? {
            val h = VideoHosts.hostOf(url) ?: return null
            if (h != "youtube.com" && !h.endsWith(".youtube.com")) return null
            if (VideoHosts.youTubeId(url) == null) return null
            val list = Regex("[?&]list=([^&#]+)").find(url)?.groupValues?.get(1) ?: return null
            return list.takeIf { it.isNotEmpty() && !it.startsWith("RD", ignoreCase = true) }
        }
    }
}
