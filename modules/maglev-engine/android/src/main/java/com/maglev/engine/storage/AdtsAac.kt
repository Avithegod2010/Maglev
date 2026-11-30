package com.maglev.engine.storage

import java.nio.ByteBuffer

/** ADTS framing only; AAC payloads remain compressed. Header fields follow FFmpeg adts_header.c. */
internal object AdtsAac {
    private val rates = intArrayOf(96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350)
    private const val MAX_BATCH_BYTES = 4 * 1024 * 1024
    private const val MAX_FRAMES = 4096

    data class Config(val rateIndex: Int, val channels: Int) {
        val sampleRate: Int get() = rates[rateIndex]
        val channelCount: Int get() = if (channels == 7) 8 else channels
        fun audioSpecificConfig(): ByteArray = byteArrayOf(((2 shl 3) or (rateIndex shr 1)).toByte(), (((rateIndex and 1) shl 7) or (channels shl 3)).toByte())
    }
    data class Frame(val offset: Int, val size: Int)
    data class Batch(val config: Config, val frames: List<Frame>)

    /** Null means native raw AAC. An ADTS-looking but invalid batch always fails. */
    fun parse(data: ByteBuffer, size: Int, expected: Config? = null): Batch? {
        fun byte(i: Int) = data.get(i).toInt() and 255
        fun bad(): Nothing = throw StreamMuxer.MuxException("The downloaded AAC audio has invalid or unsupported ADTS framing")
        if (size < 0 || size > data.limit() || size > MAX_BATCH_BYTES) bad()
        val sync = size > 0 && byte(0) == 255 && (size == 1 || byte(1) and 0xf0 == 0xf0)
        if (!sync) {
            if (expected != null) bad()
            return null
        }
        var cursor = 0
        var config = expected
        val frames = ArrayList<Frame>()
        while (cursor < size) {
            if (size - cursor < 7 || frames.size >= MAX_FRAMES) bad()
            val b1 = byte(cursor + 1)
            val b2 = byte(cursor + 2)
            val b3 = byte(cursor + 3)
            if (byte(cursor) != 255 || b1 and 0xf6 != 0xf0 || (b2 shr 6) + 1 != 2) bad()
            val rate = (b2 shr 2) and 15
            val channels = ((b2 and 1) shl 2) or (b3 shr 6)
            if (rate !in rates.indices || channels !in 1..7 || byte(cursor + 6) and 3 != 0) bad()
            val current = Config(rate, channels)
            if (config != null && current != config) bad()
            config = current
            val header = if (b1 and 1 == 0) 9 else 7
            val length = ((b3 and 3) shl 11) or (byte(cursor + 4) shl 3) or (byte(cursor + 5) shr 5)
            if (length <= header || length > size - cursor) bad()
            frames.add(Frame(cursor + header, length - header))
            cursor += length
        }
        return Batch(config ?: bad(), frames)
    }

    /** Rational frame clock prevents per-frame rounding drift and clamps overlapping extractor batches. */
    class Clock(private val sampleRate: Int) {
        private var anchorUs: Long? = null
        private var frames = 0L
        private fun nextUs(): Long = (anchorUs ?: 0L) + frames * 1024L * 1_000_000L / sampleRate
        val endUs: Long get() = nextUs()

        fun timestamps(sourceUs: Long, count: Int): LongArray {
            require(sourceUs >= 0 && count in 1..MAX_FRAMES && sampleRate in rates)
            // Ignore timestamp rounding within one PCM sample; preserve larger source gaps.
            if (anchorUs == null || sourceUs > nextUs() + (1_000_000L + sampleRate - 1) / sampleRate) {
                anchorUs = sourceUs
                frames = 0
            }
            return LongArray(count) { nextUs().also { frames++ } }
        }
    }
}
