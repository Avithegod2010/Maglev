package com.maglev.engine.videosites.signin

/** Where a read's account comes from (spec: Where your account comes from). [wire] is what the bridge reports. */
enum class SignInSource(val wire: String) {
    BROWSER("browser"),
    FILE("file");

    companion object {
        fun fromWire(s: String?): SignInSource? = values().firstOrNull { it.wire == s }
    }
}

/** Error codes the sign-in package throws. The text a person sees is copy for the code, never anything from here. */
object SignInCodes {
    const val NEEDS_LOGIN = "SITE_NEEDS_LOGIN"
    const val PRIVATE = "SIGN_IN_PRIVATE"
    const val BROWSER_UNSUPPORTED = "SIGN_IN_BROWSER_UNSUPPORTED"
    const val MISSING = "SIGN_IN_MISSING"
    const val FILE_UNREADABLE = "SIGN_IN_FILE_UNREADABLE"
    const val UNAVAILABLE = "SIGN_IN_UNAVAILABLE"
    const val BAD_SITE = "SIGN_IN_BAD_SITE"
    const val FILE_UNREADABLE_IMPORT = "COOKIES_FILE_UNREADABLE"
    const val FILE_TOO_BIG = "COOKIES_FILE_TOO_BIG"
    const val FILE_JSON = "COOKIES_FILE_JSON"
    const val FILE_NOT_NETSCAPE = "COOKIES_FILE_NOT_NETSCAPE"
    const val FILE_EMPTY = "COOKIES_FILE_EMPTY"
}

/**
 * A failure with a code and nothing else a person could read. The message is the code itself, so a log line or a stack
 * trace can never carry a cookie, a path or yt-dlp's text. [site] and [source] become `details.site` and `details.source`.
 */
class SignInException(
    val code: String,
    val site: String? = null,
    val source: SignInSource? = null,
    cause: Throwable? = null,
) : Exception(code, cause)

/**
 * Why a read may use your account (spec step 0). [Explicit]: you tapped it. [Listed]: an `auto` read, so the site must
 * be on the list. [Grant]: a queue entry, so the site is listed or the queue has a grant for it.
 */
sealed class Need {
    object Explicit : Need()
    object Listed : Need()
    data class Grant(val queueId: String) : Need()
}
