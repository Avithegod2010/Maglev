package com.maglev.engine.videosites.signin

/**
 * Takes cookie values out of text that came from a read with your account. youtubedl-android throws with yt-dlp's whole
 * stderr as the message, and that can hold the cookie lines it was given. Everything from such a read goes through
 * [scrub] before anything else sees it. Pure.
 */
object SignInRedact {
    /** Cookie values shorter than this are left alone: replacing "1" would wreck every message. */
    const val MIN_VALUE = 4
    const val MASK = "…"

    /**
     * Replaces each of [values] (4 or more characters) with "…", and removes every line that starts with one of
     * [domains] (with or without a leading dot or the `#HttpOnly_` prefix): that is how yt-dlp prints a cookie line it skipped.
     */
    fun scrub(text: String?, values: Collection<String>, domains: Collection<String> = emptyList()): String {
        if (text.isNullOrEmpty()) return ""
        val doms = domains.map { it.removePrefix("#HttpOnly_").trimStart('.').lowercase() }.filter { it.isNotEmpty() }.toSet()
        val kept = if (doms.isEmpty()) text.lines() else text.lines().filterNot { line ->
            val l = line.trimStart().removePrefix("#HttpOnly_").trimStart('.').lowercase()
            doms.any { l.startsWith(it) }
        }
        var out = kept.joinToString("\n")
        // Longest first, so a value that holds another one is replaced whole.
        for (v in values.filter { it.length >= MIN_VALUE }.distinct().sortedByDescending { it.length }) {
            out = out.replace(v, MASK)
        }
        return out
    }

    /** [scrub] for a list of cookies: their values and their domains. */
    fun scrub(text: String?, cookies: List<Cookie>): String =
        scrub(text, cookies.map { it.value }, cookies.map { it.domain })
}
