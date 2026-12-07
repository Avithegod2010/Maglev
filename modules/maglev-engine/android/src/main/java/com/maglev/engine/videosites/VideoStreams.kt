package com.maglev.engine.videosites

import com.maglev.engine.EngineHost
import com.maglev.engine.share.QuickSharePrefs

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
     * [extra] goes into the options after them (an MP3's format, bitrate, title, artist and cover).
     */
    fun add(info: VideoSiteInfo.Info, option: VideoSiteInfo.Option, pageUrl: String, folder: String?, extra: Map<String, Any?> = emptyMap(), batch: String? = null, format: String? = null, noSite: Boolean = false): Map<String, Any?> =
        addStream(VideoSiteInfo.addOptions(info, option, pageUrl, folder, batch, format, noSite = noSite) + extra, option.video.url, option.height, option.audioOnly)

    /**
     * The same for a playlist at [streamUrl] with the finished [opts]: the Audio plan's stream source comes in here, since
     * it is not one of the info's rows. [height] picks the picture of a master playlist; [audioOnly] takes its sound.
     */
    fun addStream(opts: Map<String, Any?>, streamUrl: String, height: Int?, audioOnly: Boolean): Map<String, Any?> {
        val probe = EngineHost.probeStream(streamUrl, mapOf("headers" to opts["headers"]), PROBE_MS)
        // The background job and the queue word a failure by its read code, so a locked or unreadable playlist takes the
        // site codes' wording ("This video is locked", "Maglev can't save this video"); a live one keeps `STREAM_LIVE`.
        if (probe["ok"] != true) {
            return when (probe["code"]) {
                "STREAM_PROTECTED" -> probe + ("code" to VideoSites.PROTECTED)
                "STREAM_UNSUPPORTED" -> probe + ("code" to "SITE_NO_FORMAT")
                else -> probe
            }
        }
        val stream = selection(probe, height, audioOnly)
            ?: return mapOf("ok" to false, "code" to "SITE_NO_FORMAT", "message" to "Maglev can't save this kind of stream yet.")
        // A sound row is saved as an `.m4a`: the engine copies the sound out of the saved stream (as `startVideoSiteStream` asks).
        val withSound = if (audioOnly) opts + ("extractAudio" to true) else opts
        return EngineHost.addDownload(streamUrl, withSound + ("stream" to stream))
    }
}

/**
 * How the work with no screen (the Quick card's job and the playlist queue) adds Audio: the sound the Audio settings ask
 * for, picked by [AudioLadder.plan], or the read's own Audio only row when the plan has none. One place, so the two paths
 * can't drift apart.
 */
internal object AudioAdd {
    /** What one read will save as Audio: the planned source, or the Audio only row of the read. */
    class Choice(val prefs: QuickSharePrefs.AudioPrefs, val plan: AudioLadder.Plan?, val row: VideoSiteInfo.Option?) {
        /** The size the download itself takes, for the space check; null when the site states none. */
        val needBytes: Long? get() = plan?.source?.estBytes ?: row?.estBytes

        /** Opus and MP3 carry a title, an artist and a cover; M4A and an original file are saved as they come. */
        val wantsCover: Boolean get() = plan?.save?.audioFormat != null || (plan == null && prefs.format == "mp3")
    }

    /** Null when the read has nothing Maglev can save as Audio. */
    fun choose(info: VideoSiteInfo.Info, prefs: QuickSharePrefs.AudioPrefs): Choice? {
        val plan = AudioLadder.plan(info, prefs.format, prefs.quality, prefs.mp3)
        val row = if (plan == null) VideoSiteInfo.pick(info, "audio") else null
        return if (plan == null && row == null) null else Choice(prefs, plan, row)
    }

    /**
     * Adds the download for [choice]. [coverPath] is a picture in app storage (see [CoverFetch]) or null. The caller
     * deletes the picture afterwards, whatever this returns. [extra] is merged into the add's options last (a batch's
     * `paused` and `origin`).
     */
    fun add(info: VideoSiteInfo.Info, choice: Choice, pageUrl: String, folder: String?, coverPath: String?, batch: String? = null, extra: Map<String, Any?> = emptyMap(), noSite: Boolean = false): Map<String, Any?> {
        val plan = choice.plan
        if (plan != null) {
            val opts = AudioLadder.addOptions(info, plan, pageUrl, folder, coverPath, batch, noSite) + extra
            val source = plan.source
            return if (source.stream != null) VideoStreams.addStream(opts, source.part.url, null, true)
            else EngineHost.addDownload(source.part.url, opts)
        }
        val row = choice.row ?: return mapOf("ok" to false, "code" to "SITE_NO_FORMAT")
        // No sound-only file to choose between: today's Audio only row. Only an MP3 setting changes it, into an MP3 that
        // carries the video's title, its channel and its picture.
        if (choice.prefs.format != "mp3") {
            return if (row.stream != null) VideoStreams.add(info, row, pageUrl, folder, extra, batch = batch, noSite = noSite)
            else EngineHost.addDownload(row.video.url, VideoSiteInfo.addOptions(info, row, pageUrl, folder, batch, noSite = noSite) + extra)
        }
        val base = LinkedHashMap(VideoSiteInfo.addOptions(info, row, pageUrl, folder, batch, "mp3", noSite = noSite))
        // The converter implies the extraction, as the Download options screen sends it.
        base.remove("extractAudio")
        base["name"] = VideoSiteInfo.fileName(info, row).substringBeforeLast('.') + ".mp3"
        val mp3 = LinkedHashMap<String, Any?>(extra)
        mp3["audioFormat"] = "mp3"
        mp3["mp3Bitrate"] = AudioLadder.mp3Kbps(choice.prefs.mp3)
        mp3["audioTitle"] = info.title
        info.uploader?.takeIf { it.isNotEmpty() }?.let { mp3["audioArtist"] = it }
        coverPath?.let { mp3["audioCoverPath"] = it }
        return if (row.stream != null) VideoStreams.addStream(base + mp3, row.video.url, row.height, true)
        else EngineHost.addDownload(row.video.url, base + mp3)
    }
}
