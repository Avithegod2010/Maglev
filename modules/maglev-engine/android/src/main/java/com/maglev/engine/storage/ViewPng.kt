package com.maglev.engine.storage

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import java.io.File
import kotlin.math.roundToInt

/**
 * Draws one on-screen view to a PNG in the cache folder, so the Stats year ticket can be shared as an image. The draw is
 * scaled, not resized, so text stays sharp at any width. The file has no metadata and is deleted on the next app start.
 */
object ViewPng {
    private const val DIR = "stats"
    private val NAME = Regex("^maglev-\\d{4}-ticket\\.png$")

    /** Writes [view] at [widthPx] wide. Returns the file, or null when the name or the view is not usable. */
    fun write(context: Context, view: View, widthPx: Int, fileName: String): File? {
        if (!NAME.matches(fileName) || view.width <= 0 || view.height <= 0 || widthPx !in 200..4096) return null
        val scale = widthPx.toFloat() / view.width
        val bitmap = Bitmap.createBitmap(widthPx, (view.height * scale).roundToInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap)
            canvas.scale(scale, scale)
            view.draw(canvas)
            val dir = File(context.cacheDir, DIR).apply { mkdirs() }
            val out = File(dir, fileName)
            out.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            return out
        } finally {
            bitmap.recycle()
        }
    }

    /**
     * Finds the view for a React tag. This module does not compile against React Native, so the lookup goes through
     * reflection on the two classes the running app has.
     */
    fun resolve(reactContext: Context, tag: Int): View? = try {
        val helper = Class.forName("com.facebook.react.uimanager.UIManagerHelper")
        val rcClass = Class.forName("com.facebook.react.bridge.ReactContext")
        val ui = helper.getMethod("getUIManagerForReactTag", rcClass, Int::class.javaPrimitiveType).invoke(null, reactContext, tag)
        val api = Class.forName("com.facebook.react.uimanager.UIManager")
        if (ui == null) null else api.getMethod("resolveView", Int::class.javaPrimitiveType).invoke(ui, tag) as? View
    } catch (_: Throwable) {
        null
    }

    /** Removes every ticket image left from an earlier run. */
    fun clean(context: Context) {
        File(context.cacheDir, DIR).deleteRecursively()
    }
}
