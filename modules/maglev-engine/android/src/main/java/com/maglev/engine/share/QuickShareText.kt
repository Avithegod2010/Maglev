package com.maglev.engine.share

/** Card copy. Mirrors `quickShareCopy` in constants/copy.ts; scripts/test-quick-share.js keeps the two equal. */
object QuickShareText {
    const val GETTING_DETAILS = "Getting details…"
    const val MAGNET_NAME = "Magnet link"
    const val TORRENT_NAME = "Torrent file"
    const val ADDING = "Adding…"
    const val SIZE_UNKNOWN = "Size unknown"
    const val SAVES_TO = "Saves to"
    const val DOWNLOAD = "Download"
    const val DOWNLOAD_ANYWAY = "Download anyway"
    const val OPEN_IN_MAGLEV = "Open in Maglev"
    const val FREE_UP_SPACE = "Free up space"
    const val FIND_VIDEOS = "Find videos on this page"
    const val CLOSE = "Close"
    const val CANCEL = "Cancel"
    const val WEB_PAGE = "This is a web page, not a file"
    const val CHECKING = "Checking the link…"
    const val SERVER_BUSY = "The server is busy"
    const val COULD_NOT_CHECK = "Couldn't check this link"
    const val TRY_AGAIN = "Try again"
    const val NO_LINK = "No link in what you shared"
    const val COPY_DETAILS = "Copy details"
    const val DETAILS_COPIED = "Copied. Paste it into your bug report."
    const val ALREADY_IN = "Already in Maglev"
    const val ADDED = "Added to Maglev"
    const val ADDED_SERVICE_LATER = "Added to Maglev. It starts when you open the app."
    const val COULD_NOT_ADD = "Couldn't add that. Try again."
    const val ENGINE_FAILED = "Maglev couldn't start. Open the app and try again."

    /** The low-space line: the space to free, as formatted by the card. Mirrors `quickShareCopy.notEnoughSpace`. */
    fun notEnoughSpace(shortfall: String, othersPending: Boolean) =
        "Not enough space. Free up $shortfall to download this." + if (othersPending) " Your other downloads are using the rest." else ""

    /** A magnet sent to the default debrid service; it reaches the service a few seconds later. Mirrors `quickShareCopy.sendingTo`. */
    fun sendingTo(service: String) = "Sending to $service"

    /** Some files of a share were skipped. [total] is how many the user shared. Mirrors `quickShareCopy.someKept`. */
    fun someKept(kept: Int, total: Int) = "Added $kept of $total files. The rest couldn't be read."

    // The Quick card for a video link. Mirrors `quickShareCopy.video`.
    const val EXPERIMENTAL = "Experimental"
    const val READING_VIDEO = "Reading the video…"
    const val LOOKING_FOR_VIDEO = "Looking for a video on this page…"
    const val READING_PLAYLIST = "Reading the playlist…"
    const val STILL_READING = "Still reading. Some sites take a while."
    const val GETTING_READY = "Getting video support ready…"
    const val MORE_OPTIONS = "More options"
    const val PICK_QUALITY = "Pick a quality"
    const val READ_THIS_VIDEO = "Read this video"
    const val PAGE_LINK_TITLE = "A link to a video page"
    const val PART_OF_PLAYLIST = "Part of a playlist"
    const val GET_PLAYLIST = "Get the playlist"
    const val CHOOSE_VIDEOS = "Choose videos"
    const val OPEN_IN_BROWSER = "Open in Maglev's browser"
    const val UPDATE_NOW = "Update now"
    const val ADDING_TO_MAGLEV = "Adding to Maglev"
    const val SLOW_TITLE = "This site is taking too long"
    const val SLOW_BODY = "Maglev keeps trying for a little longer. You can also open it in Maglev's browser."
    const val PLAYLIST_TITLE = "This link is a playlist"
    const val PLAYLIST_BODY = "Choose which videos to download."
    const val TOO_LONG_BODY = "Try again, or open it in Maglev's browser."
    const val NO_SPACE_TITLE = "Not enough space for this video"
    const val ALREADY_BODY = "It's in Transfers."
    const val SHOW = "Show"
    // Download right away: the bar, and the lines a card shows when the share opened it anyway. Mirrors
    // `quickShareCopy.bar` and `quickShareCopy.video` in constants/copy.ts.
    const val BAR_STARTS_LATER = "It starts when you open the app."
    const val BAR_ALREADY = "Already adding this video"
    const val BAR_CANCELLED = "Cancelled"
    const val UNDO = "Undo"
    const val ASK_HINT = "You chose Ask each time for video quality. To download without this card, pick a quality in Settings › Video sites."
    const val CHANGE = "Change"
    const val NEEDS_NOTIFICATIONS = "Download right away needs notifications. Turn them on in Settings."
    /** The bar's muted line before anything is read: the site and what will be saved, never a claim about the video. */
    fun barLine(site: String, what: String) = "$site · $what"
    const val STORAGE_TITLE = "Maglev can't save to your download folder"
    const val STORAGE_BODY = "Pick the folder again in Storage settings."
    const val OPEN_STORAGE = "Open storage settings"

    // Sign-in for video sites. Mirrors `signInCopy` in constants/copy.ts (the card's words).
    const val NEEDS_TITLE_SHORT = "Needs your account"
    const val SIGN_IN_CAPTION = "Opens Maglev's browser. Come back here when you're done."
    const val TRY_WITH_ACCOUNT = "Try again with my account"
    const val ANOTHER_ACCOUNT = "Sign in with another account"
    const val OTHER_WAYS = "Use a cookies file"
    const val OPEN_COOKIES_FILE = "Open cookies file"
    const val OPEN_SETTINGS = "Open settings"
    const val OPEN = "Open"
    const val YES = "Yes"
    const val NO = "No"
    const val YT_RISK = "Using your account for lots of downloads can get it limited or banned by YouTube."
    const val PRIVATE_SIGN_IN_TITLE = "Private browsing is on"
    const val PRIVATE_SIGN_IN_BODY = "On this phone, signing in only lasts until you leave the browser."
    fun signInTo(site: String) = "Sign in to $site"
    fun signedInTo(site: String) = "Signed in to $site"
    fun askNextTime(site: String) = "Use your account on $site automatically next time?"

    /** The site's name in a sentence, or "This site" when the read didn't name one. */
    private fun siteOr(site: String?) = site?.takeIf { it.isNotEmpty() } ?: "This site"

    /** The quality line before the read: the setting, never a claim about the video. */
    fun upTo(quality: String) = "Up to $quality"

    /** The Video | Audio switch. */
    const val SWITCH_LABEL = "Save as"
    const val VIDEO = "Video"
    const val AUDIO = "Audio"
    const val PHOTO = "Photo"
    /** On Photo: one photo with its size when the read gave one, or every photo of a carousel. As `photoCopy` in constants/copy.ts. */
    fun youllGetPhoto(width: Int?, height: Int?) = if (width != null && height != null) "You'll get the photo · $width × $height" else "You'll get the photo"
    fun youllGetAllPhotos(n: Int) = "You'll get all $n photos"
    const val PHOTOS_ONE_BY_ONE = "Full size, saved one after another."
    /** All, for a post of photos and videos: every item, photos as photos and videos as video. As `photoCopy` in constants/copy.ts. */
    const val ALL = "All"
    fun youllGetEverything(photos: Int, videos: Int) =
        "You'll get " + (if (photos == 1) "1 photo" else "$photos photos") + " and " + (if (videos == 1) "1 video" else "$videos videos")
    fun allOneByOne(quality: String) =
        if (quality == "best") "Photos full size, videos at their best, saved one after another." else "Photos full size, videos up to $quality, saved one after another."

    /** The quality line before the read, in Audio: the format, never a claim about the video. */
    const val M4A_AUDIO = "M4A audio"
    const val MP3_AUDIO = "MP3 audio"

    /** The Audio format setting as the line before the read says it: what will be saved, not a claim about the video. */
    fun audioBeforeRead(format: String) = when (format) {
        "best" -> "Best quality audio"
        "original" -> "Original audio"
        "opus" -> "Opus audio"
        "mp3" -> MP3_AUDIO
        else -> M4A_AUDIO
    }
    const val NO_AUDIO = "This video has no sound Maglev can save."
    const val TALLEST = "The tallest this video has"

    /** "You'll get 1080p video · 252 MB", "You'll get 1080p video · ~252 MB", "You'll get M4A audio · size unknown": what the read says the file will be. */
    /** [size] is already a size label from `VideoSiteInfo.sizeLabel`, null when the site gave none. */
    fun youllGet(what: String, size: String?) = "You'll get $what · ${size ?: "size unknown"}"
    /** [line] is the Audio plan's own line ("Opus audio, 160 kbps · ~4.1 MB"): the kind, the bitrate and the size in one. */
    fun youllGetLine(line: String) = "You'll get $line"
    fun postVideos(n: Int) = "This post has $n videos. Maglev saves the first."
    fun playlistMeta(n: Int) = if (n == 1) "Playlist · 1 video" else "Playlist · $n videos"
    fun firstOf(shown: Int, total: Int) = "Showing the first $shown of $total"
    fun unavailableLine(n: Int) =
        if (n == 1) "1 video can't be downloaded. It's private or removed." else "$n videos can't be downloaded. They're private or removed."
    fun tooLong(host: String) = "$host took too long to answer"
    fun freeUp(size: String) = "Free up $size to download it."

    /**
     * Error titles (banner style) per read error code. An unknown code is "Couldn't read this video". [source] only
     * matters for a missing sign-in: the cookies file has nothing for the site, or the browser isn't signed in.
     */
    fun errorTitle(code: String?, source: String? = null): String = when (code) {
        "SITE_NOT_SUPPORTED" -> "No video Maglev can read here"
        "SITE_STREAM_ONLY" -> "Save this one from Maglev's browser"
        "SITE_NO_FORMAT" -> "Maglev can't save this video"
        "SITE_PROTECTED" -> "This video is locked"
        "SITE_UNAVAILABLE" -> "This video isn't available"
        "SITE_NEEDS_LOGIN" -> "Needs your account"
        "SITE_SIGN_IN_REFUSED" -> "Your account can't watch this"
        "SITE_BLOCKED_WITH_SIGN_IN" -> "YouTube blocked it"
        "SITE_RATE_LIMITED" -> "Too many videos for now"
        "SIGN_IN_PRIVATE" -> "Private browsing is on"
        "SIGN_IN_BROWSER_UNSUPPORTED" -> "Can't use Maglev's browser"
        "SIGN_IN_MISSING" -> if (source == "file") "Not in your cookies file" else "Needs your account"
        "SIGN_IN_FILE_UNREADABLE" -> "Import your cookies file again"
        "SIGN_IN_UNAVAILABLE" -> "Couldn't use your account"
        "SITE_NO_VIDEO" -> "No video in this post"
        "SITE_SNAPCHAT_DOWN" -> "Try Snapchat again later"
        "SITE_SNAPCHAT_STORY" -> "Maglev can't save this from Snapchat"
        "STREAM_LIVE" -> "This is a live stream"
        "SITE_UPCOMING" -> "This video hasn't started yet"
        "NETWORK" -> "You're offline"
        "VIDEO_SITES_OUTDATED" -> "Video support needs an update"
        "VIDEO_SITES_UNAVAILABLE" -> "Video sites aren't available"
        "PLAYLIST_EMPTY" -> "Nothing to download in this playlist"
        "LAN_ADDRESS" -> "This address is on your own network"
        else -> "Couldn't read this video"
    }

    /**
     * The error's body. An unknown code gets the failed read's. [site] is the site that asked for an account
     * (`details.site`) and [source] where the account would have come from (`details.source`); neither is ever yt-dlp's text.
     */
    fun errorBody(code: String?, site: String? = null, source: String? = null): String = when (code) {
        "SITE_NOT_SUPPORTED" -> "Open it in Maglev's browser to find the video."
        "SITE_STREAM_ONLY" -> "This site sends the video in small pieces. Open it in Maglev's browser, play it, then tap the video in Find videos."
        "SITE_NO_FORMAT" -> "The site offers it in a way Maglev can't save yet. Open it in Maglev's browser to look for another copy."
        "SITE_PROTECTED" -> "The site locks this video, so Maglev can't save it."
        "SITE_UNAVAILABLE" -> "It may be private, removed or blocked where you are."
        "SITE_NEEDS_LOGIN" -> "${siteOr(site)} only shows this video to people who are signed in."
        "SITE_SIGN_IN_REFUSED" -> "Your ${if (site != null) "$site " else ""}account can't watch this video. It may be for members only or private."
        "SITE_BLOCKED_WITH_SIGN_IN" -> "YouTube blocked this video even with your account. Signing in again won't help. Try again later."
        "SITE_RATE_LIMITED" -> "YouTube is limiting your account or connection for up to an hour. Try again later."
        "SIGN_IN_PRIVATE" -> "Turn off private browsing to use your account. On this phone, turning it off also signs you out of every site in Maglev's browser."
        "SIGN_IN_BROWSER_UNSUPPORTED" -> "Maglev's browser can't share its sign-in on this phone."
        "SIGN_IN_MISSING" ->
            if (source == "file") "The cookies file you imported has nothing for ${site ?: "this site"}." else "${siteOr(site)} only shows this video to people who are signed in."
        "SIGN_IN_FILE_UNREADABLE" -> "Maglev can't open the cookies file you imported any more."
        "SIGN_IN_UNAVAILABLE" -> "Maglev couldn't use your account just now. Try again."
        "SITE_NO_VIDEO" -> "There's no video in this post. Open it in Maglev's browser to see it."
        "SITE_SNAPCHAT_DOWN" -> "Snapchat isn't working right now. Maglev updates its video reader on its own, so try again later."
        "SITE_SNAPCHAT_STORY" -> "Snapchat stories and profiles can't be saved."
        "STREAM_LIVE" -> "Maglev can save it once the stream has ended."
        "SITE_UPCOMING" -> "Try again once it's out."
        "READ_TIMEOUT" -> "The site didn't answer in time. Try again."
        "NETWORK" -> "Connect to the internet, then try again."
        "VIDEO_SITES_OUTDATED" -> "Video support still runs the version that came with the app, and sites refuse it. Maglev gets the new one by itself on Wi-Fi, or tap Update now."
        "VIDEO_SITES_UNAVAILABLE" -> "Video sites aren't available in this build."
        "PLAYLIST_EMPTY" -> "It's empty, or every video in it is private or removed."
        "LAN_ADDRESS" -> "Maglev doesn't read video from addresses on your own network."
        else -> "Something went wrong on the site's side. Try again."
    }
}

/**
 * What a read error offers: Maglev's browser, a new read, Close, the video support update, or Open (Download options for
 * the link, where the sign-in block is).
 */
enum class ErrorStep { BROWSER, RETRY, CLOSE, UPDATE, OPEN }

/**
 * The main and second action for each read error. Mirrors `videoSiteErrorAction` in utils/videoSites.ts: Try again
 * only where a second read can work, Maglev's browser where it can still save the video, Close where neither helps.
 * Any code not listed is a failed read.
 */
object VideoErrorSteps {
    fun of(code: String?): Pair<ErrorStep, ErrorStep?> = when (code) {
        // A sign-in code opens Download options, which reads again and shows the code's block (RATE_LIMITED has no way on).
        "SITE_NEEDS_LOGIN", "SITE_SIGN_IN_REFUSED", "SITE_BLOCKED_WITH_SIGN_IN", "SIGN_IN_PRIVATE", "SIGN_IN_MISSING",
        "SIGN_IN_FILE_UNREADABLE", "SIGN_IN_BROWSER_UNSUPPORTED", "SIGN_IN_UNAVAILABLE" -> ErrorStep.OPEN to ErrorStep.CLOSE
        "SITE_RATE_LIMITED" -> ErrorStep.CLOSE to null
        "SITE_NOT_SUPPORTED", "SITE_NO_FORMAT", "SITE_STREAM_ONLY", "SITE_UNAVAILABLE", "SITE_NO_VIDEO", "PLAYLIST_EMPTY" ->
            ErrorStep.BROWSER to ErrorStep.CLOSE
        "SITE_PROTECTED", "SITE_UPCOMING", "SITE_SNAPCHAT_DOWN", "SITE_SNAPCHAT_STORY", "LAN_ADDRESS", "VIDEO_SITES_UNAVAILABLE" -> ErrorStep.CLOSE to null
        "STREAM_LIVE" -> ErrorStep.CLOSE to ErrorStep.BROWSER
        "VIDEO_SITES_OUTDATED" -> ErrorStep.UPDATE to ErrorStep.CLOSE
        "NETWORK" -> ErrorStep.RETRY to ErrorStep.CLOSE
        else -> ErrorStep.RETRY to ErrorStep.BROWSER
    }

    /**
     * The one action a background job's notification and its Transfers line offer, as `VideoJob.action` names it.
     * Mirrors `videoJobAction` in utils/videoSites.ts. Every code has one: where the card would only close, a job that
     * may be out by now offers Try again, a post with nothing to save opens it in Maglev's browser, and the rest Show
     * (Transfers, where the line explains and can be dismissed). A full or lost download folder opens Storage settings.
     */
    fun jobAction(code: String?): String = when (code) {
        "SITE_UPCOMING" -> "try_again"
        "SITE_PROTECTED", "LAN_ADDRESS", "VIDEO_SITES_UNAVAILABLE", "SITE_RATE_LIMITED" -> "show"
        "PERMISSION", "DISK_FULL" -> "storage"
        else -> {
            val (main, second) = of(code)
            when (if (main != ErrorStep.CLOSE) main else second ?: ErrorStep.CLOSE) {
                ErrorStep.BROWSER -> "open_browser"
                ErrorStep.RETRY -> "try_again"
                ErrorStep.UPDATE -> "update"
                ErrorStep.OPEN -> "open"
                ErrorStep.CLOSE -> "show"
            }
        }
    }
}
