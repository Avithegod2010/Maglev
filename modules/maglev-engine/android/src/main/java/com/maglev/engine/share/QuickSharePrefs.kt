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

    /** Called from the module's setGovernance. Keys that are missing leave the saved value alone. */
    fun save(c: Context, rules: Map<String, Any?>) {
        val e = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (rules.containsKey("quickAdd")) e.putBoolean(KEY_ADD_WITHOUT_ASKING, rules["quickAdd"] == true)
        (rules["appearanceMode"] as? String)?.let { if (it in MODES) e.putString(KEY_APPEARANCE_MODE, it) }
        (rules["videoQuality"] as? String)?.let { if (it in VIDEO_QUALITIES) e.putString(KEY_VIDEO_QUALITY, it) }
        e.apply()
    }

    fun addWithoutAsking(c: Context): Boolean =
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ADD_WITHOUT_ASKING, false)

    /** "oled", "dim", "light" or "system". Before the app ever pushed one: "oled" (the app default). */
    fun appearanceMode(c: Context): String =
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_APPEARANCE_MODE, "oled") ?: "oled"

    /** The Video quality setting: "best" (up to 1080p), "1080p", "720p" or "ask". Before the app ever pushed one: "best". */
    fun videoQuality(c: Context): String =
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_VIDEO_QUALITY, "best") ?: "best"

    private val MODES = setOf("oled", "dim", "light", "system")
    private val VIDEO_QUALITIES = setOf("best", "1080p", "720p", "ask")
}
