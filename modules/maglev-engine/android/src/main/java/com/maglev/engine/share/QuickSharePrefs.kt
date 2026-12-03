package com.maglev.engine.share

import android.content.Context

/**
 * Settings the quick share card reads in its own activity, with no JS running.
 * JS pushes them inside the `setGovernance` payload (`quickAdd`, `appearanceMode`); the module saves them here.
 */
object QuickSharePrefs {
    const val PREFS = "maglev_quickshare"
    const val KEY_ADD_WITHOUT_ASKING = "add_without_asking"
    const val KEY_APPEARANCE_MODE = "appearance_mode"
    const val KEY_VIDEO_QUALITY = "video_quality"
    const val KEY_VIDEO_TYPE = "video_type"
    const val KEY_SOUND_LANGUAGE = "sound_language"

    /** Called from the module's setGovernance. Keys that are missing leave the saved value alone. */
    fun save(c: Context, rules: Map<String, Any?>) {
        val e = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (rules.containsKey("quickAdd")) e.putBoolean(KEY_ADD_WITHOUT_ASKING, rules["quickAdd"] == true)
        (rules["appearanceMode"] as? String)?.let { if (it in MODES) e.putString(KEY_APPEARANCE_MODE, it) }
        (rules["videoQuality"] as? String)?.let { if (it in VIDEO_QUALITIES) e.putString(KEY_VIDEO_QUALITY, it) }
        (rules["videoType"] as? String)?.let { if (it in VIDEO_TYPES) e.putString(KEY_VIDEO_TYPE, it) }
        (rules["soundLanguage"] as? String)?.let { if (it in SOUND_LANGUAGES) e.putString(KEY_SOUND_LANGUAGE, it) }
        e.apply()
    }

    fun addWithoutAsking(c: Context): Boolean =
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ADD_WITHOUT_ASKING, false)

    /** "oled", "dim", "light" or "system". Before the app ever pushed one: "oled" (the app default). */
    fun appearanceMode(c: Context): String =
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_APPEARANCE_MODE, "oled") ?: "oled"

    /**
     * The Video quality setting: "2160p", "1440p", "1080p", "720p", "480p", "360p" or "ask". Before the app ever
     * pushed one: "1080p". A "best" saved by an older build reads as "1080p", so nobody starts getting 4K unasked.
     */
    fun videoQuality(c: Context): String {
        val v = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_VIDEO_QUALITY, DEFAULT_QUALITY)
        return if (v == null || v == "best") DEFAULT_QUALITY else v
    }

    /** "video" or "audio": what the Quick card starts on. Before the app ever pushed one: "video". */
    fun videoType(c: Context): String =
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_VIDEO_TYPE, "video") ?: "video"

    /**
     * The phone's language code ("en") when the Sound language setting is "Phone's language", else null (the
     * original sound). The video's own track list decides whether the phone's language exists; the original is the
     * fallback.
     */
    fun soundLanguage(c: Context): String? {
        val v = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_SOUND_LANGUAGE, "original")
        return if (v == "phone") java.util.Locale.getDefault().language.takeIf { it.isNotEmpty() } else null
    }

    private const val DEFAULT_QUALITY = "1080p"

    private val MODES = setOf("oled", "dim", "light", "system")
    private val VIDEO_QUALITIES = setOf("2160p", "1440p", "1080p", "720p", "480p", "360p", "ask")
    private val VIDEO_TYPES = setOf("video", "audio")
    private val SOUND_LANGUAGES = setOf("original", "phone")
}
