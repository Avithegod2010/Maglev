package com.maglev.engine.videosites

import com.maglev.engine.EngineHost

/**
 * Adds a video-site row that is a playlist (a site that only streams, such as SoundCloud) through the stream download
 * the browser's stream sheet uses: the playlist is read once (`probeStream`), then `addDownload` gets the variant as
 * `options.stream`. The work with no screen (the Quick card's background job and the playlist queue) calls this where
 * it would call `EngineHost.addDownload` for a file. The choice of variant mirrors `chooseStreamSelection` in
 * utils/videoSiteStream.ts.
 */
object VideoStreams {
    /** How long the playlist read may take, as the stream sheet's. */
    private const val PROBE_MS = 15_000L

    private fun d(v: Any?): Double = (v as? Number)?.toDouble() ?: 0.0

    /** A sound-only variant: no height and codecs that name no picture. As `isAudioOnly` in components/browser/streamChoice.ts. */
    private fun isAudioOnly(v: Map<String, Any?>): Boolean {
        val codecs = (v["codecs"] as? String)?.trim().orEmpty()
        return v["height"] == null && codecs.isNotEmpty() && !VIDEO_CODEC.containsMatchIn(codecs)
    }

    private val VIDEO_CODEC = Regex("(^|,)\\s*(avc[1-4]|hvc1|hev1|vp0?[89]|av01|dv[ah][1e]|mp4v|theora)", RegexOption.IGNORE_CASE)

    private fun tallest(list: List<Map<String, Any?>>): Map<String, Any?>? =
        list.maxWithOrNull(compareBy<Map<String, Any?>>({ d(it["height"]) }, { d(it["bandwidth"]) }))

    /**
     * The `options.stream` for a probe's answer, or null when it holds no variant. A media playlist has one variant; a
     * master playlist gives the picture at the row's [height] (the tallest at or below it; when every variant is taller, the shortest), and for
     * [audioOnly] the sound-only variant, else the one with the most bandwidth. A variant whose sound is its own track
     * takes the first track.
     */
    internal fun selection(probe: Map<String, Any?>, height: Int?, audioOnly: Boolean): Map<String, Any?>? {
        @Suppress("UNCHECKED_CAST")
        val variants = (probe["variants"] as? List<Map<String, Any?>>).orEmpty()
        if (variants.isEmpty()) return null
        val picked = (if (audioOnly) {
            val sounds = variants.filter { isAudioOnly(it) }
            (if (sounds.isNotEmpty()) sounds else variants).maxByOrNull { d(it["bandwidth"]) }
        } else {
            val sized = variants.filter { it["height"] != null }
            if (height == null || sized.isEmpty()) {
                tallest(variants)
            } else {
                val under = sized.filter { d(it["height"]) <= height }
                if (under.isNotEmpty()) tallest(under) else sized.minByOrNull { d(it["height"]) }
            }
        }) ?: return null
        val sel = linkedMapOf<String, Any?>("kind" to probe["kind"], "variantId" to picked["id"])
        if (picked["audio"] == "separate") {
            @Suppress("UNCHECKED_CAST")
            val tracks = (probe["audio_tracks"] as? List<Map<String, Any?>>) ?: (probe["audioTracks"] as? List<Map<String, Any?>>).orEmpty()
            sel["audioId"] = tracks.firstOrNull()?.get("id")
        }
        return sel
    }

    /**
     * Reads the row's playlist and adds the stream download with [options] (what `VideoSiteInfo.addOptions` builds, which
     * already holds the headers, page address, name and folder). Returns the engine's answer, or the probe's own error
     * (a locked playlist comes back as `SITE_PROTECTED`, an unreadable one as `SITE_NO_FORMAT`, a live one as `STREAM_LIVE`).
     */
    fun add(info: VideoSiteInfo.Info, option: VideoSiteInfo.Option, pageUrl: String, folder: String?): Map<String, Any?> {
        val opts = VideoSiteInfo.addOptions(info, option, pageUrl, folder)
        val probe = EngineHost.probeStream(option.video.url, mapOf("headers" to opts["headers"]), PROBE_MS)
        // The background job and the queue word a failure by its read code, so a locked or unreadable playlist takes the
        // site codes' wording ("This video is locked", "Maglev can't save this video"); a live one keeps `STREAM_LIVE`.
        if (probe["ok"] != true) {
            return when (probe["code"]) {
                "STREAM_PROTECTED" -> probe + ("code" to VideoSites.PROTECTED)
                "STREAM_UNSUPPORTED" -> probe + ("code" to "SITE_NO_FORMAT")
                else -> probe
            }
        }
        val stream = selection(probe, option.height, option.audioOnly)
            ?: return mapOf("ok" to false, "code" to "SITE_NO_FORMAT", "message" to "Maglev can't save this kind of stream yet.")
        // A sound row is saved as an `.m4a`: the engine copies the sound out of the saved stream (as `startVideoSiteStream` asks).
        val withSound = if (option.audioOnly) opts + ("extractAudio" to true) else opts
        return EngineHost.addDownload(option.video.url, withSound + ("stream" to stream))
    }
}
