package com.maglev.engine.videosites

/**
 * The sound ladder for the work that runs with no screen (the Quick card, its background job and the playlist queue):
 * the sound-only files of a read as bitrate rungs, the rung a quality setting takes, and what the format setting saves.
 * It follows utils/audioLadder.ts rule for rule, so the card picks the same file the Download options screen does.
 */
object AudioLadder {
    /** One sound-only file of the sound track in use. [codec] is `opus`, `aac`, `mp3`, `flac` or `wav`; [stream] is `hls` or `dash` for a playlist. */
    data class Source(
        val id: String,
        val codec: String,
        val kbps: Int?,
        val ext: String,
        val estBytes: Long?,
        /** True only when [estBytes] is the file's real length. */
        val sizeExact: Boolean,
        val part: VideoSiteInfo.Part,
        val stream: String?,
    )

    /** Sources that sound the same size and quality. [best] and [smallest] are set only on a ladder of two or more rungs. */
    data class Rung(val kbps: Int?, val lossless: Boolean, val sources: List<Source>, val best: Boolean, val smallest: Boolean)

    /** What a pick writes: the extension, whether a playlist is copied into the file, and the engine's `audioFormat` (`opus` or `mp3`) and `mp3Bitrate` (0 is variable). */
    data class Save(val ext: String, val extractAudio: Boolean, val audioFormat: String?, val mp3Bitrate: Int?)

    /** What the background paths save for Audio: the picked source, the save, the format used, the file name and the card line. */
    data class Plan(val source: Source, val save: Save, val format: String, val rung: Rung, val name: String, val line: String)

    private val CODEC_ORDER = listOf("flac", "wav", "opus", "aac", "mp3")
    private fun isLossless(s: Source) = s.codec == "flac" || s.codec == "wav"

    private fun canSave(s: Source, format: String): Boolean = when (format) {
        "opus" -> s.codec == "opus"
        "m4a" -> s.codec == "aac"
        else -> true
    }

    /** Within a rung: a plain file before a playlist, then flac, wav, opus, aac, mp3, then the higher bitrate, then an exact size. */
    private val IN_RUNG = Comparator<Source> { a, b ->
        val stream = (if (a.stream != null) 1 else 0) - (if (b.stream != null) 1 else 0)
        if (stream != 0) return@Comparator stream
        val codec = CODEC_ORDER.indexOf(a.codec) - CODEC_ORDER.indexOf(b.codec)
        if (codec != 0) return@Comparator codec
        val rate = (b.kbps ?: -1) - (a.kbps ?: -1)
        if (rate != 0) return@Comparator rate
        (if (b.sizeExact) 1 else 0) - (if (a.sizeExact) 1 else 0)
    }

    /**
     * The rungs for a format, best first. Lossless files are one rung on top; the rest are walked from the highest bitrate
     * down and join the current rung when within 8 kbps or 10% of its first file. Files with no bitrate share the last rung.
     */
    fun ladder(sources: List<Source>, format: String): List<Rung> {
        val kept = sources.filter { canSave(it, format) }
        val rungs = ArrayList<Pair<Int?, MutableList<Source>>>()
        val lossless = kept.filter { isLossless(it) }
        val losslessAt = if (lossless.isNotEmpty()) {
            rungs += lossless.mapNotNull { it.kbps }.maxOrNull() to lossless.toMutableList()
            true
        } else {
            false
        }
        val lossy = kept.filter { !isLossless(it) }
        var current: Pair<Int?, MutableList<Source>>? = null
        for (s in lossy.filter { it.kbps != null }.sortedByDescending { it.kbps }) {
            val k = s.kbps!!
            val c = current
            if (c != null && c.first!! - k <= maxOf(8, Math.round(c.first!! * 0.1).toInt())) {
                c.second += s
            } else {
                val fresh = k to mutableListOf(s)
                rungs += fresh
                current = fresh
            }
        }
        val unknown = lossy.filter { it.kbps == null }
        if (unknown.isNotEmpty()) rungs += (null as Int?) to unknown.toMutableList()
        val many = rungs.size >= 2
        return rungs.mapIndexed { i, (kbps, list) ->
            Rung(kbps, losslessAt && i == 0, list.sortedWith(IN_RUNG), many && i == 0, many && i == rungs.size - 1)
        }
    }

    /** `best`, `original` and `mp3` always, `opus` when an Opus file exists, `m4a` when an AAC one does; empty with no sources. */
    fun formatsOffered(sources: List<Source>): List<String> {
        if (sources.isEmpty()) return emptyList()
        return buildList {
            add("best")
            add("original")
            if (sources.any { it.codec == "opus" }) add("opus")
            if (sources.any { it.codec == "aac" }) add("m4a")
            add("mp3")
        }
    }

    /** The format used for a setting: itself when offered (`best` always is), else Opus falls to M4A (or Original) and M4A to MP3. */
    fun effectiveFormat(pref: String, sources: List<Source>): String {
        if (sources.isEmpty()) return if (pref == "mp3") "mp3" else "m4a"
        val offered = formatsOffered(sources)
        if (pref in offered) return pref
        return when (pref) {
            "opus" -> if ("m4a" in offered) "m4a" else "original"
            "m4a" -> "mp3"
            else -> pref
        }
    }

    /** Best is the top rung, Smallest the bottom, a number the highest rung at or under it (else the bottom). A cap never takes lossless. */
    fun pickRung(ladder: List<Rung>, quality: String): Rung? {
        if (ladder.isEmpty()) return null
        if (quality == "best") return ladder.first()
        if (quality == "smallest") return ladder.last()
        val cap = quality.toIntOrNull() ?: return ladder.first()
        return ladder.firstOrNull { !it.lossless && it.kbps != null && it.kbps <= cap } ?: ladder.last()
    }

    /** The MP3 bitrate in kbps; 0 is variable (LAME quality 2). */
    fun mp3Kbps(p: String): Int = if (p == "variable") 0 else p.toIntOrNull() ?: 0

    /**
     * The format a source is actually saved as. `best` is its natural form: Opus becomes an Opus file, AAC an M4A, and
     * MP3, FLAC and WAV are kept as they are (`original`). Every other format is itself.
     */
    fun resolvedFormat(source: Source, format: String): String {
        if (format != "best") return format
        return when (source.codec) {
            "opus" -> "opus"
            "aac" -> "m4a"
            else -> "original"
        }
    }

    fun saveOf(source: Source, pref: String, mp3: String): Save {
        val format = resolvedFormat(source, pref)
        if (format == "mp3") return Save("mp3", false, "mp3", mp3Kbps(mp3))
        if (format == "opus" && source.codec == "opus") return Save("opus", false, "opus", null)
        // A playlist is copied into an .m4a as it is; a plain file keeps its own extension unless M4A was asked for.
        if (source.stream != null) return Save("m4a", true, null, null)
        return Save(if (format == "m4a") "m4a" else source.ext, false, null, null)
    }

    private data class Est(val bytes: Long?, val exact: Boolean)

    private fun estimate(rung: Rung, format: String, mp3: String, durationSec: Double?): Est {
        // A rung with no source has no file to size; a ladder never builds one, but a caller may.
        val s = rung.sources.firstOrNull()
        if (format != "mp3") return if (s == null) Est(null, false) else Est(s.estBytes, s.estBytes != null && s.sizeExact)
        val fixed = mp3Kbps(mp3)
        val kbps = if (fixed > 0) fixed else minOf(190, s?.kbps ?: rung.kbps ?: 190)
        return Est(if (durationSec != null && durationSec > 0) Math.round(kbps * 1000 * durationSec / 8) else null, false)
    }

    /** "160 kbps · Best · ~4.1 MB", "Lossless (FLAC) · 31 MB", "Audio · 3 MB" with no bitrate, "—" for an unknown size. */
    fun rungLabel(rung: Rung, format: String, mp3: String, durationSec: Double?): String {
        val head = when {
            rung.lossless -> "Lossless (${if (rung.sources.firstOrNull()?.codec == "wav") "WAV" else "FLAC"})"
            rung.kbps != null -> "${rung.kbps} kbps"
            else -> "Audio"
        }
        val est = estimate(rung, format, mp3, durationSec)
        val parts = ArrayList<String>()
        parts += head
        if (rung.best) parts += "Best"
        if (rung.smallest) parts += "Smallest"
        parts += est.bytes?.let { VideoSiteInfo.sizeLabel(it, est.exact) } ?: "—"
        return parts.joinToString(" · ")
    }

    /** The Audio only row for a source and what it saves, as the add path and the file name expect it. */
    fun optionOf(source: Source, save: Save): VideoSiteInfo.Option = VideoSiteInfo.Option(
        "audio-${source.id}", null, true, save.extractAudio, save.ext, source.estBytes, source.part, null, source.estBytes != null && source.sizeExact, source.stream,
    )

    private fun extLabel(ext: String): String = when (ext.lowercase()) {
        "webm" -> "WebM"
        "m4a" -> "M4A"
        "mp3" -> "MP3"
        "opus" -> "Opus"
        "ogg" -> "Ogg"
        "flac" -> "FLAC"
        "wav" -> "WAV"
        else -> ext.uppercase()
    }

    /**
     * The sound to save for a read, or null when it has no sound-only source (use the Audio only row the read has, the one
     * taken out of a video). The format is the setting's, or the nearest the read offers.
     */
    fun plan(info: VideoSiteInfo.Info, formatPref: String, qualityPref: String, mp3Pref: String): Plan? {
        if (info.audioSources.isEmpty()) return null
        val format = effectiveFormat(formatPref, info.audioSources)
        val rung = pickRung(ladder(info.audioSources, format), qualityPref) ?: return null
        val source = rung.sources.firstOrNull() ?: return null
        val save = saveOf(source, format, mp3Pref)
        val name = VideoSiteInfo.fileName(info, optionOf(source, save))
        val est = estimate(rung, format, mp3Pref, info.durationSec)
        val head = when (resolvedFormat(source, format)) {
            "mp3" -> "MP3 audio"
            "opus" -> "Opus audio"
            "m4a" -> "M4A audio"
            else -> "Original audio (${extLabel(save.ext)})"
        }
        val rate = when {
            format == "mp3" -> if (mp3Kbps(mp3Pref) > 0) "${mp3Kbps(mp3Pref)} kbps" else "Variable"
            rung.lossless -> "Lossless"
            rung.kbps != null -> "${rung.kbps} kbps"
            else -> null
        }
        val size = est.bytes?.let { VideoSiteInfo.sizeLabel(it, est.exact) } ?: "—"
        return Plan(source, save, format, rung, name, listOfNotNull(head, rate, size).joinToString(" · "))
    }

    /**
     * `addDownload` options for a plan: what [VideoSiteInfo.addOptions] builds for the sound's row, plus `audioFormat`
     * and `mp3Bitrate` for a conversion, `audioTitle` (the video's title), `audioArtist` (the uploader) and
     * `audioCoverPath` (when [coverPath] is given, for Opus and MP3).
     *
     * A source that is a playlist (`plan.source.stream` is `hls` or `dash`) comes back in the same shape [VideoStreams.add]
     * builds from a row, with `extractAudio` set, but without `options.stream`. The caller must read the playlist
     * (`EngineHost.probeStream(plan.source.part.url, ...)`), build the selection with [VideoStreams.selection] (audioOnly
     * true) and call `EngineHost.addDownload(plan.source.part.url, options + ("stream" to selection))`.
     * [VideoStreams.add] itself takes a row and does not carry these extra keys.
     */
    fun addOptions(info: VideoSiteInfo.Info, plan: Plan, pageUrl: String, folder: String?, coverPath: String?, batch: String? = null, noSite: Boolean = false): Map<String, Any?> {
        val opts = LinkedHashMap(VideoSiteInfo.addOptions(info, optionOf(plan.source, plan.save), pageUrl, folder, batch, resolvedFormat(plan.source, plan.format), noSite = noSite))
        val convert = plan.save.audioFormat
        if (convert != null) {
            opts["audioFormat"] = convert
            if (convert == "mp3") opts["mp3Bitrate"] = plan.save.mp3Bitrate ?: 0
            if (info.title.isNotBlank()) opts["audioTitle"] = info.title
            info.uploader?.takeIf { it.isNotBlank() }?.let { opts["audioArtist"] = it }
            if (coverPath != null) opts["audioCoverPath"] = coverPath
        }
        return opts
    }
}
