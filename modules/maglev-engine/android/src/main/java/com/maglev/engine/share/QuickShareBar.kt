package com.maglev.engine.share

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * The small bar a share shows when "When you share a link" is Download right away: a tile icon, a title, a muted line
 * and up to two text buttons (Undo, Open). It is drawn in the card's palette, sits at the bottom inside the system bars
 * with 16 dp on each side, and is only as tall as its content; the activity's window wraps it, so the rest of the screen
 * stays the app behind. It shows no spinner and no moving dot: the text says what happened.
 */
class QuickShareBar(private val context: Context, private val palette: CardPalette) {
    private val density = context.resources.displayMetrics.density
    private fun dp(v: Int) = (v * density).toInt()

    private val root = FrameLayout(context)
    private val bar = LinearLayout(context)
    private val title = label("", 15f, palette.text, bold = true)
    private val line = label("", 13f, palette.muted)
    private val buttons = LinearLayout(context)

    val view: View get() = root

    init {
        bar.orientation = LinearLayout.HORIZONTAL
        bar.gravity = Gravity.CENTER_VERTICAL
        bar.background = GradientDrawable().apply {
            setColor(palette.card)
            setStroke(dp(1), palette.border)
            cornerRadius = dp(12).toFloat()
        }
        bar.setPadding(dp(12), dp(8), dp(4), dp(8))
        val tile = FrameLayout(context).apply {
            background = GradientDrawable().apply { setColor(palette.raised); cornerRadius = dp(8).toFloat() }
            addView(IconView(context, Icon.VIDEO, palette.accent, dp(20)), FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        }
        bar.addView(tile, LinearLayout.LayoutParams(dp(36), dp(36)))
        val text = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), 0, dp(8), 0)
            addView(title)
            addView(line)
        }
        title.maxLines = 2
        line.maxLines = 2
        line.ellipsize = TextUtils.TruncateAt.END
        line.setPadding(0, dp(2), 0, 0)
        bar.addView(text, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        buttons.orientation = LinearLayout.HORIZONTAL
        bar.addView(buttons)
        val side = dp(16)
        root.addView(bar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        root.setPadding(side, 0, side, side)
        // Edge to edge: keep the bar inside the navigation bar and clear of the screen's sides.
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            root.setPadding(side + bars.left, 0, side + bars.right, side + bars.bottom)
            insets
        }
        // The title is what a screen reader says once when the bar appears.
        ViewCompat.setAccessibilityLiveRegion(title, ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE)
    }

    /** A text button of the bar: at least 44 × 44 dp, the accent colour, no fill until pressed. */
    class Action(val label: String, val onPress: () -> Unit)

    /** Shows [titleText] and [lineText] (null hides the line) with [actions], replacing whatever the bar showed. */
    fun show(titleText: String, lineText: String?, actions: List<Action>) {
        title.text = titleText
        line.text = lineText ?: ""
        line.visibility = if (lineText.isNullOrEmpty()) View.GONE else View.VISIBLE
        buttons.removeAllViews()
        for (a in actions) buttons.addView(button(a), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    private fun button(a: Action): View = label(a.label, 15f, palette.accent, bold = true).apply {
        gravity = Gravity.CENTER
        minHeight = dp(44)
        minWidth = dp(44)
        setPadding(dp(12), 0, dp(12), 0)
        background = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_pressed), GradientDrawable().apply { setColor(palette.raised); cornerRadius = dp(10).toFloat() })
            addState(intArrayOf(), GradientDrawable().apply { setColor(Color.TRANSPARENT) })
        }
        isClickable = true
        setOnClickListener { a.onPress() }
    }

    private fun label(text: String, sp: Float, color: Int, bold: Boolean = false) = TextView(context).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
        setTextColor(color)
        typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        includeFontPadding = false
    }

    companion object {
        /** How long the bar stays with nobody touching it. */
        const val SHOW_MS = 4_000L
        /** After Undo: "Cancelled", then the bar closes. */
        const val CANCELLED_MS = 1_500L

        /**
         * How long the bar stays: 4 s, or longer when TalkBack or another service asks for more time to reach Undo.
         * Never longer than Undo can take back an added video, so Undo on a bar still on screen always works.
         */
        fun showMs(context: Context): Long {
            val am = context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager
            val asked = if (android.os.Build.VERSION.SDK_INT >= 29 && am != null) {
                am.getRecommendedTimeoutMillis(SHOW_MS.toInt(), AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS).toLong()
            } else {
                SHOW_MS
            }
            return asked.coerceIn(SHOW_MS, com.maglev.engine.videosites.VideoJobs.RECENT_ADD_MS - 2_000L)
        }
    }
}
