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

    /** Some files of a share were skipped. [total] is how many the user shared. Mirrors `quickShareCopy.someKept`. */
    fun someKept(kept: Int, total: Int) = "Added $kept of $total files. The rest couldn't be read."
}
