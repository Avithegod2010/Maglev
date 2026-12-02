package com.maglev.engine.storage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.util.Log
import com.maglev.engine.NativeCore
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteOrder

/**
 * Turns the sound of a downloaded file (AAC, Opus, anything Android decodes) into an MP3 file.
 *
 * Android has an MP3 decoder but no encoder, so the work is split: this class decodes with `MediaCodec` and the Rust
 * core encodes with LAME (`nativeMp3*`). Sound moves in small chunks (one decoder buffer at a time), each chunk is
 * encoded and written before the next is read, so a one-hour track needs no more memory than a one-minute one.
 *
 * The caller owns the file: [convert] writes to [dest] (a temp file the caller renames when this returns) and leaves a
 * half file behind on any failure for the caller to delete. Blocking: call it on an IO thread. Nothing here logs a path.
 */
internal object Mp3Converter {
    private const val TAG = "Mp3Converter"

    /** Plain words for the person. Class names and codec names stay in the log. */
    private const val FAILED = "Couldn't make the MP3. Try again."
    private const val NO_SOUND = "This video has no sound track"
    private const val UNSUPPORTED = "This sound format can't be turned into an MP3"

    /** Shorts per call into the encoder: 32 KB of sound, a few tenths of a second. Even, so stereo frames never split. */
    private const val CHUNK_SHORTS = 16384
    private const val DEQUEUE_TIMEOUT_US = 10_000L

    /** LAME takes a picture of at most 128 KB; leave room for the tag around it. */
    private const val MAX_COVER_BYTES = 120 * 1024
    private const val MAX_COVER_SIDE = 600

    /** The converter was told to stop because the download is gone. Not a failure worth a message. */
    class Cancelled : RuntimeException("conversion cancelled")

    /**
     * What to make: [kbps] 0 is variable bit rate (about 190 kbps, "Normal"), otherwise constant ("Small" is 128). [cover]
     * is the picture as a JPEG already sized for a tag (see [prepareCover]), empty for none.
     */
    class Spec(val kbps: Int, val title: String, val artist: String, val cover: ByteArray)

    /** Decodes [source] and writes the MP3 to [dest]. Polls [isCancelled] between chunks; reports thousandths (-1 = unknown). */
    fun convert(source: File, dest: File, spec: Spec, isCancelled: () -> Boolean, onProgress: (Int) -> Unit) {
        val ex = MediaExtractor()
        var codec: MediaCodec? = null
        var handle = 0L
        try {
            try {
                ex.setDataSource(source.path)
            } catch (t: Throwable) {
                Log.w(TAG, "can't read the source (${t.javaClass.simpleName})")
                throw StreamMuxer.MuxException(FAILED)
            }
            val track = (0 until ex.trackCount).firstOrNull {
                ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: throw StreamMuxer.MuxException(NO_SOUND)
            ex.selectTrack(track)
            val inFormat = ex.getTrackFormat(track)
            val mime = inFormat.getString(MediaFormat.KEY_MIME) ?: throw StreamMuxer.MuxException(NO_SOUND)
            val durationUs = if (inFormat.containsKey(MediaFormat.KEY_DURATION)) inFormat.getLong(MediaFormat.KEY_DURATION) else -1L
            // A surround track is mixed down by the decoder, so the encoder only ever sees mono or stereo.
            inFormat.setInteger("max-output-channel-count", 2)
            inFormat.setInteger("aac-max-output-channel_count", 2)

            val dec = try {
                MediaCodec.createDecoderByType(mime).also { it.configure(inFormat, null, null, 0); it.start() }
            } catch (t: Throwable) {
                Log.w(TAG, "no decoder for $mime (${t.javaClass.simpleName})")
                throw StreamMuxer.MuxException(UNSUPPORTED)
            }
            codec = dec

            var rate = if (inFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) inFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) else 0
            var channels = if (inFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) inFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT) else 0
            val pcm = ShortArray(CHUNK_SHORTS)
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            var lastPermille = Int.MIN_VALUE
            onProgress(-1)

            while (!outputDone) {
                if (isCancelled()) throw Cancelled()
                if (!inputDone) {
                    val i = dec.dequeueInputBuffer(DEQUEUE_TIMEOUT_US)
                    if (i >= 0) {
                        val buf = dec.getInputBuffer(i)!!
                        val n = ex.readSampleData(buf, 0)
                        if (n < 0) {
                            dec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            dec.queueInputBuffer(i, 0, n, ex.sampleTime, 0)
                            ex.advance()
                        }
                    }
                }
                val o = dec.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US)
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    val f = dec.outputFormat
                    rate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    // Decoders hand out 16-bit sound unless asked otherwise. Anything else is not read as if it were.
                    if (f.containsKey(MediaFormat.KEY_PCM_ENCODING) && f.getInteger(MediaFormat.KEY_PCM_ENCODING) != android.media.AudioFormat.ENCODING_PCM_16BIT) {
                        throw StreamMuxer.MuxException(UNSUPPORTED)
                    }
                } else if (o >= 0) {
                    if (info.size > 0) {
                        if (handle == 0L) {
                            if (channels !in 1..2 || rate <= 0) throw StreamMuxer.MuxException(UNSUPPORTED)
                            handle = NativeCore.nativeMp3Open(dest.path, rate, channels, spec.kbps, spec.title, spec.artist, spec.cover)
                            if (handle == 0L) throw StreamMuxer.MuxException(FAILED)
                        }
                        val out = dec.getOutputBuffer(o)!!
                        out.position(info.offset)
                        out.limit(info.offset + info.size)
                        val shorts = out.order(ByteOrder.nativeOrder()).asShortBuffer()
                        while (shorts.hasRemaining()) {
                            val n = minOf(shorts.remaining(), pcm.size)
                            shorts.get(pcm, 0, n)
                            if (!NativeCore.nativeMp3Encode(handle, pcm, n)) throw StreamMuxer.MuxException(FAILED)
                        }
                        if (durationUs > 0 && info.presentationTimeUs >= 0) {
                            val p = (info.presentationTimeUs * 1000 / durationUs).toInt().coerceIn(0, 1000)
                            if (p != lastPermille) {
                                lastPermille = p
                                onProgress(p)
                            }
                        }
                    }
                    dec.releaseOutputBuffer(o, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                }
            }
            if (handle == 0L) throw StreamMuxer.MuxException(NO_SOUND)
            val h = handle
            handle = 0L
            if (!NativeCore.nativeMp3Finish(h)) throw StreamMuxer.MuxException(FAILED)
            onProgress(1000)
        } finally {
            if (handle != 0L) NativeCore.nativeMp3Abort(handle)
            try { codec?.stop() } catch (_: Throwable) {}
            try { codec?.release() } catch (_: Throwable) {}
            try { ex.release() } catch (_: Throwable) {}
        }
    }

    /**
     * The picture for the tag: the saved thumbnail, scaled so its longest side is at most 600 px and saved as a JPEG under
     * 120 KB. Empty when there is no picture, it can't be read, or it won't fit; the MP3 is then made without a cover.
     */
    fun prepareCover(file: File?): ByteArray {
        if (file == null || !file.isFile) return ByteArray(0)
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return ByteArray(0)
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_COVER_SIDE) sample *= 2
            val decoded = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
                ?: return ByteArray(0)
            val scale = MAX_COVER_SIDE.toFloat() / maxOf(decoded.width, decoded.height)
            val bmp = if (scale < 1f) {
                Bitmap.createScaledBitmap(decoded, (decoded.width * scale).toInt().coerceAtLeast(1), (decoded.height * scale).toInt().coerceAtLeast(1), true)
            } else {
                decoded
            }
            var quality = 90
            while (quality >= 40) {
                val out = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.JPEG, quality, out)
                if (out.size() <= MAX_COVER_BYTES) return out.toByteArray()
                quality -= 10
            }
            ByteArray(0)
        } catch (t: Throwable) {
            Log.w(TAG, "cover skipped (${t.javaClass.simpleName})")
            ByteArray(0)
        }
    }
}
