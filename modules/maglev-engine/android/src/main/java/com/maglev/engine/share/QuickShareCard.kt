package com.maglev.engine.share

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.text.Layout
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.maglev.engine.R

/** What a button on the card does. The activity decides how. */
enum class CardAction {
    DOWNLOAD, DOWNLOAD_ANYWAY, OPEN_IN_MAGLEV, FREE_UP_SPACE, FIND_VIDEOS, CLOSE, COPY_DETAILS, TRY_AGAIN,
    MORE_OPTIONS, OPEN_BROWSER, CHOOSE_VIDEOS, GET_PLAYLIST, READ_VIDEO, UPDATE,
    // Sign-in for video sites: Sign in to {site}, Try again with my account, Open (Download options), Use a cookies file
    // and Open cookies file (the settings page), Open settings (Privacy and site data), and the next-time question's answers.
    SIGN_IN, TRY_ACCOUNT, OPEN_OPTIONS, OTHER_WAYS, PRIVATE_SETTINGS, ASK_YES, ASK_NO,
    // Change, beside the Ask each time hint a card shows when Download right away is on.
    CHANGE_SETTINGS,
}

enum class Glyph { MAGNET, FILE, PAGE, WARNING }

class CardButton(val action: CardAction, val label: String, val enabled: Boolean = true)

/** A button on the video card: [primary] is the filled accent one. */
class VButton(
    val action: CardAction,
    val label: String,
    val primary: Boolean,
    val enabled: Boolean = true,
    /** A muted line under the button ("Opens Maglev's browser. Come back here when you're done."). */
    val caption: String? = null,
)

/** The next-time question under a read that worked with your account: [text], the YouTube [risk] line, and Yes and No. */
class Question(val text: String, val risk: String?, val yes: VButton, val no: VButton)

class VChip(val label: String, val checked: Boolean)

/** Pixelarticons (MIT) the native card draws, as their 24x24 path data. Same family as the app's PixelIcon. */
enum class Icon(val path: String) {
    VIDEO("M20 17V7h2v10zm-2-2V9h2v6zM2 7h2v10H2zm14 0h2v10h-2zM4 5h12v2H4zm0 12h12v2H4z"),
    QUEUE("M10 5h12v2H10zm0 4h8v2h-8zm0 4h12v2H10zm0 4h8v2h-8zm-4-6H4V9h2v2ZM4 9H2V7h2v2Zm4 0H6V7h2v2ZM6 7H4V5h2v2Zm-2 6h2v2H4zm0 4h2v2H4zm-2 0v-2h2v2zm4 0v-2h2v2z"),
    CLOCK("M6 2h12v2H6zM2 6h2v12H2zm18 0h2v12h-2zm-2-2h2v2h-2zM4 4h2v2H4zm2 18h12v-2H6zm12-2h2v-2h-2zM4 20h2v-2H4zm7-14h2v7h-2zm2 7h2v2h-2zm2 2h2v2h-2z"),
    LOCK("M5 8h14v2H5zm0 12h14v2H5zM3 10h2v10H3zm16 0h2v10h-2zM7 4h2v4H7zm2-2h6v2H9zm6 2h2v4h-2z"),
    WARNING("M2 10h2v2H2zm0 4h2v-2H2zm20-4h-2v2h2zm0 4h-2v-2h2zM4 8h2v2H4zm0 8h2v-2H4zm16-8h-2v2h2zm0 8h-2v-2h2zM6 6h2v2H6zm0 12h2v-2H6zM18 6h-2v2h2zm0 12h-2v-2h2zM8 4h2v2H8zm0 16h2v-2H8zm8-16h-2v2h2zm0 16h-2v-2h2zM10 2h2v2h-2zm0 20h2v-2h-2zm4-20h-2v2h2zm0 20h-2v-2h2zm-3-5h2v-2h-2zm0-4h2V7h-2z"),
}

/** An error or "taking too long" block: [error] moves the screen reader's focus to its title when it appears. */
class Notice(val icon: Icon, val title: String, val body: String, val meta: String?, val error: Boolean)

/**
 * Everything the video card shows. [title] null means an error replaced the card ([notice] alone). [row] is the pair
 * of buttons side by side (More options, Download), [stack] full-width buttons under it, [hint] "Get the playlist".
 */
class VideoCardState(
    val site: String,
    val tileIcon: Icon,
    val duration: String?,
    val title: String?,
    val status: String?,
    val bar: Boolean,
    val notice: Notice?,
    val quality: String?,
    val lines: List<String>,
    val chips: List<VChip>,
    val warning: String?,
    val savesTo: String?,
    val row: List<VButton>,
    val stack: List<VButton>,
    val hint: VButton?,
    /** The Video | Audio switch: two choices, one checked. Empty when the card has no choice to offer. */
    val segment: List<VChip> = emptyList(),
    /** "Use your account on {site} automatically next time?", above Download after a read with your account worked. */
    val question: Question? = null,
)

/** Everything the card shows. The activity builds one per state; [QuickShareCard.render] draws it. */
data class CardState(
    val glyph: Glyph,
    val title: String,
    val detail: String?,
    val savesTo: String?,
    val warning: String?,
    val primary: CardButton,
    val secondary: CardButton?,
    /** A moving bar under the text: the card is waiting on something with no amount to show. */
    val busy: Boolean = false,
)

/** Colours of the three app themes (constants/theme.ts palettes). Kotlin holds a copy because the card runs with no JS. */
class CardPalette(
    val dim: Int, val card: Int, val raised: Int, val border: Int, val text: Int, val muted: Int,
    val accent: Int, val onAccent: Int, val warning: Int, val cyan: Int,
)

/**
 * The bottom card, drawn with plain Android Views (no Compose): void dim, surface card, 1px hairline, no shadow,
 * accent primary button, 44dp targets.
 */
class QuickShareCard(
    private val context: Context,
    private val palette: CardPalette,
    private val onAction: (CardAction) -> Unit,
    private val onDismiss: () -> Unit,
    var onChip: (Int) -> Unit = {},
    var onSegment: (Int) -> Unit = {},
) {
    companion object {
        /** One cycle of the indeterminate bar, and the share of the track its two segments cover (same as the app's ProgressBar). */
        private const val SWEEP_MS = 2000L
        private const val PRIMARY_SHARE = 0.4f
        private const val SECONDARY_SHARE = 0.25f
        private val SWEEP_EASING = android.view.animation.PathInterpolator(0.4f, 0f, 0.2f, 1f)

        /** `mode` is the saved Appearance mode: oled, dim, light or system (system follows the phone). */
        fun palette(context: Context, mode: String): CardPalette {
            val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
            val resolved = if (mode == "system") (if (night) "dim" else "light") else mode
            return when (resolved) {
                "light" -> CardPalette(
                    dim = Color.parseColor("#8015171A"), card = Color.parseColor("#FFFFFF"), raised = Color.parseColor("#ECECE4"),
                    border = Color.parseColor("#DAD9CF"), text = Color.parseColor("#15171A"), muted = Color.parseColor("#52555C"),
                    accent = Color.parseColor("#4D7C0F"), onAccent = Color.parseColor("#FFFFFF"), warning = Color.parseColor("#8A5200"),
                    cyan = Color.parseColor("#0369A1"),
                )
                "dim" -> CardPalette(
                    dim = Color.parseColor("#99111317"), card = Color.parseColor("#181B21"), raised = Color.parseColor("#1F232A"),
                    border = Color.parseColor("#2A2F38"), text = Color.parseColor("#ECEEF1"), muted = Color.parseColor("#A3AAB5"),
                    accent = Color.parseColor("#CCFF00"), onAccent = Color.parseColor("#111317"), warning = Color.parseColor("#FFB020"),
                    cyan = Color.parseColor("#00E5FF"),
                )
                else -> CardPalette(
                    dim = Color.parseColor("#9905070A"), card = Color.parseColor("#0D1117"), raised = Color.parseColor("#161B22"),
                    border = Color.parseColor("#1F2937"), text = Color.parseColor("#F3F4F6"), muted = Color.parseColor("#8B949E"),
                    accent = Color.parseColor("#CCFF00"), onAccent = Color.parseColor("#05070A"), warning = Color.parseColor("#FFB020"),
                    cyan = Color.parseColor("#00E5FF"),
                )
            }
        }

        private val GLYPHS = mapOf(
            Glyph.MAGNET to listOf(".aa..aa.", ".aa..aa.", ".XX..XX.", ".XX..XX.", ".XX..XX.", ".XXXXXX.", "..XXXX.."),
            Glyph.FILE to listOf("XXXXXX..", "X....XX.", "X....X.X", "X....XXX", "X......X", "X......X", "X......X", "XXXXXXXX"),
            Glyph.PAGE to listOf("XXXXXXXX", "X......X", "XXXXXXXX", "X.X..X.X", "X..XX..X", "X.X..X.X", "X......X", "XXXXXXXX"),
            Glyph.WARNING to listOf("...XX...", "...XX...", "..X..X..", "..X..X..", ".X.XX.X.", ".X.XX.X.", "X......X", "XXXXXXXX"),
        )
        private const val NOTICE_TITLE = "notice-title"
        private val CLOSE = listOf("X......X", ".X....X.", "..X..X..", "...XX...", "...XX...", "..X..X..", ".X....X.", "X......X")
    }

    private val density = context.resources.displayMetrics.density
    private fun dp(v: Int) = (v * density).toInt()

    private val root = FrameLayout(context)
    private lateinit var headerLabel: TextView
    private lateinit var headerMark: View
    private lateinit var headerTag: TextView
    private val card = LinearLayout(context)
    private val body = LinearLayout(context)

    val view: View get() = root

    init {
        root.setBackgroundColor(palette.dim)
        root.setOnClickListener { onDismiss() }
        card.orientation = LinearLayout.VERTICAL
        card.setOnClickListener { } // a tap on the card does not reach the dim behind it
        card.background = GradientDrawable().apply {
            setColor(palette.card)
            setStroke(dp(1), palette.border)
            cornerRadii = floatArrayOf(dp(16).toFloat(), dp(16).toFloat(), dp(16).toFloat(), dp(16).toFloat(), 0f, 0f, 0f, 0f)
        }
        val side = dp(16)
        card.setPadding(side, dp(8), side, side)
        root.addView(card, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        // Edge to edge (Android 15+): keep the buttons clear of the navigation bar.
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            card.setPadding(side + bars.left, dp(8), side + bars.right, side + bars.bottom)
            insets
        }
        body.orientation = LinearLayout.VERTICAL
        card.addView(header())
        card.addView(body)
        card.alpha = 0f
        card.translationY = dp(48).toFloat()
        root.post { card.animate().alpha(1f).translationY(0f).setDuration(160).start() }
    }

    private fun header(): View {
        val row = LinearLayout(context)
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER_VERTICAL
        // The real Maglev mark (res/drawable/maglev_mark.xml, generated by scripts/build-logo.py), not a redrawn copy.
        headerMark = ImageView(context).apply {
            setImageResource(R.drawable.maglev_mark)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        row.addView(headerMark)
        headerLabel = label("Maglev", 13f, palette.muted, bold = true).apply { setPadding(dp(8), 0, 0, 0) }
        row.addView(headerLabel)
        // "Experimental" next to a video site's name while video links are experimental: text, not colour alone.
        headerTag = label(QuickShareText.EXPERIMENTAL, 11f, palette.muted, bold = true).apply {
            setPadding(dp(7), dp(2), dp(7), dp(2))
            background = GradientDrawable().apply { setStroke(dp(1), palette.border); cornerRadius = dp(10).toFloat() }
            visibility = View.GONE
        }
        row.addView(headerTag, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = dp(8) })
        row.addView(View(context), LinearLayout.LayoutParams(0, 1, 1f))
        val close = FrameLayout(context)
        close.contentDescription = QuickShareText.CLOSE
        close.isClickable = true
        close.setOnClickListener { onDismiss() }
        close.addView(PixelView(context, CLOSE, mapOf('X' to palette.text), dp(2)), FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        row.addView(close, LinearLayout.LayoutParams(dp(44), dp(44)))
        return row
    }

    private fun label(text: String, sp: Float, color: Int, bold: Boolean = false) = TextView(context).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
        setTextColor(color)
        typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        includeFontPadding = false
    }

    /** The plain card's header: the Maglev mark and name. */
    private fun plainHeader() {
        headerMark.visibility = View.VISIBLE
        headerLabel.text = "Maglev"
        headerLabel.setPadding(dp(8), 0, 0, 0)
        headerTag.visibility = View.GONE
    }

    /** Draws [s]. Call on the main thread. */
    fun render(s: CardState) {
        plainHeader()
        body.removeAllViews()
        val top = LinearLayout(context)
        top.orientation = LinearLayout.HORIZONTAL
        top.gravity = Gravity.CENTER_VERTICAL
        val tile = FrameLayout(context)
        tile.background = GradientDrawable().apply { setColor(palette.raised); setStroke(dp(1), palette.border); cornerRadius = dp(10).toFloat() }
        val tint = if (s.glyph == Glyph.WARNING) palette.warning else palette.text
        tile.addView(
            PixelView(context, GLYPHS.getValue(s.glyph), mapOf('X' to tint, 'a' to palette.cyan), dp(3)),
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER),
        )
        top.addView(tile, LinearLayout.LayoutParams(dp(48), dp(48)))
        val text = LinearLayout(context)
        text.orientation = LinearLayout.VERTICAL
        text.addView(label(s.title, 17f, palette.text, bold = true).apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.MIDDLE })
        s.detail?.let { text.addView(label(it, 13f, palette.muted).apply { setPadding(0, dp(4), 0, 0); maxLines = 2; ellipsize = TextUtils.TruncateAt.END }) }
        top.addView(text, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { leftMargin = dp(12) })
        body.addView(top, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        if (s.busy) body.addView(barView(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(4)).apply { topMargin = dp(14) })
        s.savesTo?.let { body.addView(label("${QuickShareText.SAVES_TO} $it", 13f, palette.muted).apply { setPadding(0, dp(14), 0, 0); maxLines = 1; ellipsize = TextUtils.TruncateAt.MIDDLE }) }
        // Balanced line breaks: a two-line warning splits evenly instead of leaving one word on the last line.
        s.warning?.let { body.addView(label(it, 13f, palette.warning, bold = true).apply { setPadding(0, dp(10), 0, 0); breakStrategy = Layout.BREAK_STRATEGY_BALANCED }) }
        body.addView(button(s.primary, primary = true), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)).apply { topMargin = dp(16) })
        s.secondary?.let { body.addView(button(it, primary = false), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)).apply { topMargin = dp(8) }) }
    }

    // region video card

    private var picture: AspectFrame? = null
    private var pictureBitmap: Bitmap? = null
    private var bar: View? = null
    private var lastNotice: String? = null

    /** Draws the Quick card for a video link (variant C, the big picture). Call on the main thread. */
    fun renderVideo(v: VideoCardState) {
        headerMark.visibility = View.GONE
        headerLabel.text = v.site
        headerLabel.setPadding(0, 0, 0, 0)
        headerTag.visibility = View.VISIBLE
        body.removeAllViews()
        val n = v.notice
        if (n != null && v.title == null) {
            // An error replaces the card: the reason, then its way out.
            body.addView(noticeView(n), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) })
        } else {
            body.addView(pictureView(v), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) })
            v.title?.let { gap(label(it, 15f, palette.text, bold = true).apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.END }) }
            v.status?.let {
                gap(label(it, 12f, palette.muted).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE })
            }
            if (v.segment.isNotEmpty()) gap(segmentView(v.segment))
            if (v.bar) gap(barView(), dp(3))
            n?.let { gap(noticeView(it)) }
            v.quality?.let { gap(label(it, 13f, palette.text).apply { fontFeatureSettings = "tnum" }) }
            v.lines.forEach { gap(label(it, 12f, palette.muted).apply { fontFeatureSettings = "tnum" }) }
            if (v.chips.isNotEmpty()) gap(chipsView(v.chips))
        }
        v.warning?.let { gap(label(it, 13f, palette.warning, bold = true).apply { breakStrategy = Layout.BREAK_STRATEGY_BALANCED }) }
        v.savesTo?.let { gap(label("${QuickShareText.SAVES_TO} $it", 12f, palette.muted).apply { maxLines = 1; ellipsize = TextUtils.TruncateAt.MIDDLE }) }
        if (v.row.isNotEmpty()) {
            val row = LinearLayout(context)
            row.orientation = LinearLayout.HORIZONTAL
            v.row.forEachIndexed { i, b ->
                row.addView(button(CardButton(b.action, b.label, b.enabled), b.primary), LinearLayout.LayoutParams(0, dp(48), 1f).apply { if (i > 0) leftMargin = dp(8) })
            }
            gap(row, dp(48), top = 16)
        }
        v.question?.let { q ->
            gap(label(q.text, 14f, palette.text, bold = true), top = 16)
            q.risk?.let { gap(label(it, 12f, palette.muted), top = 4) }
            val answers = LinearLayout(context)
            answers.orientation = LinearLayout.HORIZONTAL
            listOf(q.yes, q.no).forEachIndexed { i, b ->
                answers.addView(button(CardButton(b.action, b.label, b.enabled), b.primary), LinearLayout.LayoutParams(0, dp(48), 1f).apply { if (i > 0) leftMargin = dp(8) })
            }
            gap(answers, dp(48), top = 8)
        }
        v.stack.forEach { b ->
            gap(button(CardButton(b.action, b.label, b.enabled), b.primary), dp(48), top = 8)
            b.caption?.let { gap(label(it, 12f, palette.muted), top = 4) }
        }
        v.hint?.let { h ->
            body.addView(View(context).apply { setBackgroundColor(palette.border) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply { topMargin = dp(12) })
            val row = LinearLayout(context)
            row.orientation = LinearLayout.HORIZONTAL
            row.gravity = Gravity.CENTER_VERTICAL
            row.addView(label(QuickShareText.PART_OF_PLAYLIST, 13f, palette.muted), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            row.addView(label(h.label, 14f, palette.accent, bold = true).apply {
                gravity = Gravity.CENTER_VERTICAL
                minHeight = dp(44)
                setPadding(dp(8), 0, 0, 0)
                isClickable = true
                setOnClickListener { onAction(h.action) }
            })
            body.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44)))
        }
        // An error that replaces the card takes the screen reader's focus to its title; a landed read leaves focus alone.
        val key = n?.let { it.title + it.body }
        if (n != null && n.error && key != lastNotice) {
            body.post { body.findViewWithTag<View>(NOTICE_TITLE)?.performAccessibilityAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null) }
        }
        lastNotice = key
    }

    /** The video's thumbnail once it has one, before that a 16:9 surface tile with [Icon.VIDEO] (or a playlist's queue). */
    fun setPicture(b: Bitmap?) {
        pictureBitmap = b
    }

    private fun gap(v: View, height: Int = ViewGroup.LayoutParams.WRAP_CONTENT, top: Int = 12) {
        (v.parent as? ViewGroup)?.removeView(v)
        body.addView(v, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height).apply { topMargin = dp(top) })
    }

    private fun pictureView(v: VideoCardState): View {
        val f = picture ?: AspectFrame(context).also { picture = it }
        (f.parent as? ViewGroup)?.removeView(f)
        f.removeAllViews()
        f.background = GradientDrawable().apply { setColor(palette.raised); setStroke(dp(1), palette.border); cornerRadius = dp(10).toFloat() }
        f.clipToOutline = true
        val b = pictureBitmap
        if (b != null && v.tileIcon == Icon.VIDEO) {
            f.addView(ImageView(context).apply {
                setImageBitmap(b)
                scaleType = ImageView.ScaleType.CENTER_CROP
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        } else {
            f.addView(IconView(context, v.tileIcon, palette.muted, dp(32)), FrameLayout.LayoutParams(dp(32), dp(32), Gravity.CENTER))
        }
        v.duration?.let { d ->
            f.addView(label(d, 11f, Color.WHITE, bold = true).apply {
                fontFeatureSettings = "tnum"
                setPadding(dp(5), dp(1), dp(5), dp(1))
                background = GradientDrawable().apply { setColor(Color.argb(0xBF, 0, 0, 0)); cornerRadius = dp(4).toFloat() }
            }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.END or Gravity.BOTTOM).apply { setMargins(0, 0, dp(6), dp(6)) })
        }
        return f
    }

    /**
     * The indeterminate bar for a read that has no amount to show: a long and a short segment cross the track on
     * one clock, over and over, like Material 3's indeterminate linear progress
     * (https://m3.material.io/components/progress-indicators/specs). It never stops while it is on the card, so a
     * slow read does not look frozen. Android's "remove animations" setting (animator scale 0) leaves a still, faint
     * full-width fill instead. The loop runs only while the bar is attached to a window.
     */
    private fun barView(): View {
        bar?.let { return it }
        val track = FrameLayout(context)
        track.background = GradientDrawable().apply { setColor(palette.border); cornerRadius = dp(2).toFloat() }
        track.clipToOutline = true
        track.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        val still = reduceMotion()
        val primary = View(context).apply { setBackgroundColor(if (still) (palette.cyan and 0x00FFFFFF) or 0x59000000 else palette.cyan) }
        val secondary = View(context).apply { setBackgroundColor(palette.cyan); visibility = if (still) View.GONE else View.VISIBLE }
        track.addView(primary, FrameLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT))
        track.addView(secondary, FrameLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT))
        var w = 0
        // Re-parenting (every render() takes the bar off the card and puts it back) must not restart the loop
        // from zero: the play time is kept across the detach and restored on the next attach.
        var savedPlayTime = 0L
        val clock = android.animation.ValueAnimator.ofFloat(0f, 1f).apply {
            duration = SWEEP_MS
            repeatCount = android.animation.ValueAnimator.INFINITE
            interpolator = android.view.animation.LinearInterpolator()
            addUpdateListener {
                val t = it.animatedValue as Float
                primary.translationX = sweepX(t, 0f, 0.6f, -w * PRIMARY_SHARE, w.toFloat())
                secondary.translationX = sweepX(t, 0.25f, 0.85f, -w * SECONDARY_SHARE, w.toFloat())
            }
        }
        track.addOnLayoutChangeListener { _, l, _, r, _, _, _, _, _ ->
            val nw = r - l
            if (nw > 0 && nw != w) {
                w = nw
                if (still) {
                    primary.layoutParams = FrameLayout.LayoutParams(nw, ViewGroup.LayoutParams.MATCH_PARENT)
                } else {
                    primary.layoutParams = FrameLayout.LayoutParams((nw * PRIMARY_SHARE).toInt(), ViewGroup.LayoutParams.MATCH_PARENT)
                    secondary.layoutParams = FrameLayout.LayoutParams((nw * SECONDARY_SHARE).toInt(), ViewGroup.LayoutParams.MATCH_PARENT)
                }
            }
        }
        if (!still) {
            track.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(v: View) {
                    if (!clock.isStarted) {
                        clock.start()
                        clock.currentPlayTime = savedPlayTime
                    }
                }
                override fun onViewDetachedFromWindow(v: View) {
                    if (clock.isStarted) savedPlayTime = clock.currentPlayTime % SWEEP_MS
                    clock.cancel()
                }
            })
        }
        bar = track
        return track
    }

    /**
     * Reduce motion for the card. React Native reads the transition scale for its own bars, so the card treats
     * either that or the animator scale being 0 as "no motion": Android's "remove animations" sets both, and a
     * person who turned off only one still means it.
     */
    private fun reduceMotion(): Boolean {
        fun scale(name: String) = android.provider.Settings.Global.getFloat(context.contentResolver, name, 1f)
        return scale(android.provider.Settings.Global.TRANSITION_ANIMATION_SCALE) == 0f ||
            scale(android.provider.Settings.Global.ANIMATOR_DURATION_SCALE) == 0f
    }

    /** One segment's position at clock [t]: it eases from [from] to [to] between [t0] and [t1], and waits off the track either side. */
    private fun sweepX(t: Float, t0: Float, t1: Float, from: Float, to: Float): Float {
        val f = ((t - t0) / (t1 - t0)).coerceIn(0f, 1f)
        return from + (to - from) * SWEEP_EASING.getInterpolation(f)
    }

    private fun noticeView(n: Notice): View {
        val box = LinearLayout(context)
        box.orientation = LinearLayout.VERTICAL
        val head = LinearLayout(context)
        head.orientation = LinearLayout.HORIZONTAL
        head.gravity = Gravity.CENTER_VERTICAL
        head.addView(IconView(context, n.icon, palette.warning, dp(20)), LinearLayout.LayoutParams(dp(20), dp(20)))
        head.addView(label(n.title, 15f, palette.text, bold = true).apply {
            tag = NOTICE_TITLE
            ViewCompat.setAccessibilityHeading(this, true)
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { leftMargin = dp(8) })
        box.addView(head)
        box.addView(label(n.body, 13f, palette.muted).apply { setPadding(0, dp(6), 0, 0); breakStrategy = Layout.BREAK_STRATEGY_BALANCED })
        n.meta?.let { box.addView(label(it, 12f, palette.muted).apply { setPadding(0, dp(6), 0, 0); maxLines = 1; ellipsize = TextUtils.TruncateAt.MIDDLE }) }
        return box
    }

    /**
     * The Video | Audio switch: a radio group of two equal halves in one hairline frame, 44dp tall. The checked half
     * is the accent colour on a faint accent fill; it changes this download only.
     */
    private fun segmentView(items: List<VChip>): View {
        val row = LinearLayout(context)
        row.orientation = LinearLayout.HORIZONTAL
        row.contentDescription = QuickShareText.SWITCH_LABEL
        row.background = GradientDrawable().apply { setColor(Color.TRANSPARENT); setStroke(dp(1), palette.border); cornerRadius = dp(10).toFloat() }
        items.forEachIndexed { i, c ->
            row.addView(label(c.label, 14f, if (c.checked) palette.accent else palette.text, bold = c.checked).apply {
                gravity = Gravity.CENTER
                minHeight = dp(44)
                background = GradientDrawable().apply {
                    setColor(if (c.checked) ColorUtils.setAlphaComponent(palette.accent, 0x1F) else Color.TRANSPARENT)
                    cornerRadius = dp(10).toFloat()
                }
                isClickable = true
                isSelected = c.checked
                accessibilityDelegate = object : View.AccessibilityDelegate() {
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.className = "android.widget.RadioButton"
                        info.isCheckable = true
                        info.isChecked = c.checked
                    }
                }
                setOnClickListener { if (!c.checked) onSegment(i) }
            }, LinearLayout.LayoutParams(0, dp(44), 1f))
        }
        return row
    }

    /** Quality chips for "Ask each time": a radio group, wrapping, 44dp tall. */
    private fun chipsView(chips: List<VChip>): View {
        val flow = FlowLayout(context, dp(8))
        flow.contentDescription = QuickShareText.PICK_QUALITY
        chips.forEachIndexed { i, c ->
            val color = if (c.checked) palette.accent else palette.text
            flow.addView(label(c.label, 13f, color, bold = c.checked).apply {
                fontFeatureSettings = "tnum"
                gravity = Gravity.CENTER
                minHeight = dp(44)
                setPadding(dp(14), 0, dp(14), 0)
                background = GradientDrawable().apply {
                    setColor(if (c.checked) ColorUtils.setAlphaComponent(palette.accent, 0x1F) else Color.TRANSPARENT)
                    setStroke(dp(1), if (c.checked) palette.accent else palette.border)
                    cornerRadius = dp(22).toFloat()
                }
                isClickable = true
                isSelected = c.checked
                accessibilityDelegate = object : View.AccessibilityDelegate() {
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.className = "android.widget.RadioButton"
                        info.isCheckable = true
                        info.isChecked = c.checked
                    }
                }
                setOnClickListener { onChip(i) }
            })
        }
        return flow
    }

    // endregion

    private fun button(b: CardButton, primary: Boolean): View {
        val fill = if (primary) palette.accent else Color.TRANSPARENT
        val pressedFill = if (primary) ColorUtils.setAlphaComponent(palette.accent, 0xCC) else palette.raised
        fun shape(color: Int) = GradientDrawable().apply {
            setColor(color)
            cornerRadius = dp(10).toFloat()
            if (!primary) setStroke(dp(1), palette.border)
        }
        val tv = label(b.label, 15f, if (primary) palette.onAccent else palette.text, bold = true).apply {
            gravity = Gravity.CENTER
            minHeight = dp(44)
            isEnabled = b.enabled
            alpha = if (b.enabled) 1f else 0.5f
            background = StateListDrawable().apply {
                addState(intArrayOf(android.R.attr.state_pressed), shape(pressedFill))
                addState(intArrayOf(), shape(fill))
            }
            isClickable = b.enabled
            setOnClickListener { if (b.enabled) onAction(b.action) }
        }
        return tv
    }
}

/** A grid of squares from text rows. Characters not in [colors] stay empty. */
class PixelView(context: Context, private val rows: List<String>, private val colors: Map<Char, Int>, private val cell: Int) : View(context) {
    private val paint = Paint().apply { style = Paint.Style.FILL; isAntiAlias = false }
    private val cols = rows.maxOf { it.length }

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(cols * cell, rows.size * cell)
    }

    override fun onDraw(canvas: Canvas) {
        for ((y, row) in rows.withIndex()) {
            for ((x, ch) in row.withIndex()) {
                val c = colors[ch] ?: continue
                paint.color = c
                canvas.drawRect((x * cell).toFloat(), (y * cell).toFloat(), ((x + 1) * cell).toFloat(), ((y + 1) * cell).toFloat(), paint)
            }
        }
    }
}

/** A frame 16:9 as tall as it is wide: the video card's picture. */
class AspectFrame(context: Context) : FrameLayout(context) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(w * 9 / 16, MeasureSpec.EXACTLY))
    }
}

/** One Pixelarticons icon drawn from its path data at [size] px. */
class IconView(context: Context, icon: Icon, color: Int, private val size: Int) : View(context) {
    private val path = androidx.core.graphics.PathParser.createPathFromPathData(icon.path)
    private val paint = Paint().apply { style = Paint.Style.FILL; isAntiAlias = false; this.color = color }

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) = setMeasuredDimension(size, size)

    override fun onDraw(canvas: Canvas) {
        canvas.save()
        canvas.scale(size / 24f, size / 24f)
        canvas.drawPath(path, paint)
        canvas.restore()
    }
}

/** Lays children out in rows, wrapping, with [gap] between them. */
class FlowLayout(context: Context, private val gap: Int) : ViewGroup(context) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val max = MeasureSpec.getSize(widthMeasureSpec)
        var x = 0
        var y = 0
        var line = 0
        for (i in 0 until childCount) {
            val ch = getChildAt(i)
            ch.measure(MeasureSpec.makeMeasureSpec(max, MeasureSpec.AT_MOST), MeasureSpec.UNSPECIFIED)
            if (x > 0 && x + ch.measuredWidth > max) { x = 0; y += line + gap; line = 0 }
            x += ch.measuredWidth + gap
            line = maxOf(line, ch.measuredHeight)
        }
        setMeasuredDimension(max, y + line)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val max = r - l
        var x = 0
        var y = 0
        var line = 0
        for (i in 0 until childCount) {
            val ch = getChildAt(i)
            if (x > 0 && x + ch.measuredWidth > max) { x = 0; y += line + gap; line = 0 }
            ch.layout(x, y, x + ch.measuredWidth, y + ch.measuredHeight)
            x += ch.measuredWidth + gap
            line = maxOf(line, ch.measuredHeight)
        }
    }
}
