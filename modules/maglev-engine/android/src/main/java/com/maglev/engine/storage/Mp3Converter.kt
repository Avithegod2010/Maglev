package com.maglev.engine.storage

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.SystemClock
import android.util.Log
import com.maglev.engine.NativeCore
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteOrder
import java.util.UUID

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
    const val STORAGE_FULL = "Not enough space. Free up some storage, then try again."
    private const val NO_SOUND = "This video has no sound track"
    private const val UNSUPPORTED = "This sound format can't be turned into an MP3"

    /** Shorts per call into the encoder: 32 KB of sound, a few tenths of a second. Even, so stereo frames never split. */
    private const val CHUNK_SHORTS = 16384
    private const val DEQUEUE_TIMEOUT_US = 10_000L

    /** A decoder that hands out nothing for this long has stalled; the conversion fails instead of hanging for ever. */
    private const val STALL_MS = 30_000L

    /**
     * Decode and encode progress stops here. The rest of the bar belongs to the steps after it (copying the file out of
     * app storage and flushing it, which [Mp3Route] reports), so the percent keeps rising until the file is in place;
     * 1000 is reported by the caller once it is renamed.
     */
    const val DECODE_PERMILLE_CAP = 900

    /** Reported just before the encoder's last flush, so the bar doesn't sit at the decode's cap while it runs. */
    private const val FINISH_START_PERMILLE = 920

    /** Reported once the encoder has finished; the steps after it (copy, sync) take the bar from here. */
    const val ENCODED_PERMILLE = 950

    /** The replies of `nativeMp3Open` (negative) and of `nativeMp3Encode` / `nativeMp3Finish` (not 0). */
    private const val NATIVE_NO_SPACE = 1
    private const val NATIVE_OPEN_NO_SPACE = -1L

    /** LAME takes a picture of at most 128 KB; leave room for the tag around it. */
    private const val MAX_COVER_BYTES = 120 * 1024
    private const val MAX_COVER_SIDE = 600

    /** The converter was told to stop because the download is gone. Not a failure worth a message. */
    class Cancelled : RuntimeException("conversion cancelled")

    /**
     * What to make: [kbps] 0 is variable bit rate (about 190 kbps on music), otherwise a constant rate of that many kbps (96, 128, 192, 256, 320). [cover]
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
            // Hardware and AAC decoders can mix a surround track down themselves; software Opus and Vorbis decoders
            // cannot, so more than two channels is also mixed down here ([downmixToStereo]).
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
            // What the encoder was opened with. A decoder that changes its format later cannot be followed.
            var openRate = 0
            var openChannels = 0
            var openRawChannels = 0
            val pcm = ShortArray(CHUNK_SHORTS)
            var raw = ShortArray(0)
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            var lastPermille = Int.MIN_VALUE
            // A fragmented MP4 or a stream's sound often has no duration in its header. Then the share of the source
            // file already read is the progress: it is a real count, and it only moves forward.
            val sourceBytes = source.length()
            var bytesRead = 0L
            var lastActivity = SystemClock.elapsedRealtime()
            onProgress(-1)

            while (!outputDone) {
                if (isCancelled()) throw Cancelled()
                if (SystemClock.elapsedRealtime() - lastActivity > STALL_MS) {
                    Log.w(TAG, "the decoder stopped producing sound")
                    throw StreamMuxer.MuxException(FAILED)
                }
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
                            bytesRead += n
                            ex.advance()
                        }
                    }
                }
                val o = dec.dequeueOutputBuffer(info, DEQUEUE_TIMEOUT_US)
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    lastActivity = SystemClock.elapsedRealtime()
                    val f = dec.outputFormat
                    rate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    // Decoders hand out 16-bit sound unless asked otherwise. Anything else is not read as if it were.
                    if (f.containsKey(MediaFormat.KEY_PCM_ENCODING) && f.getInteger(MediaFormat.KEY_PCM_ENCODING) != android.media.AudioFormat.ENCODING_PCM_16BIT) {
                        throw StreamMuxer.MuxException(UNSUPPORTED)
                    }
                    // The encoder is already writing at the old rate and channel count; never feed it something else.
                    if (handle != 0L && (rate != openRate || channels != openRawChannels)) {
                        Log.w(TAG, "the sound format changed mid-stream")
                        throw StreamMuxer.MuxException(UNSUPPORTED)
                    }
                } else if (o >= 0) {
                    lastActivity = SystemClock.elapsedRealtime()
                    if (info.size > 0) {
                        if (handle == 0L) {
                            if (rate <= 0 || !canDownmix(channels)) throw StreamMuxer.MuxException(UNSUPPORTED)
                            openRate = rate
                            openChannels = encoderChannels(channels)
                            openRawChannels = channels
                            handle = NativeCore.nativeMp3Open(dest.path, rate, openChannels, spec.kbps, spec.title, spec.artist, spec.cover)
                            if (handle == NATIVE_OPEN_NO_SPACE) { handle = 0L; throw StreamMuxer.MuxException(STORAGE_FULL) }
                            if (handle <= 0L) { handle = 0L; throw StreamMuxer.MuxException(FAILED) }
                            // Whole frames per read, so a downmix never splits one.
                            if (channels > 2) raw = ShortArray(channels * (CHUNK_SHORTS / 2))
                        }
                        val out = dec.getOutputBuffer(o)!!
                        out.position(info.offset)
                        out.limit(info.offset + info.size)
                        val shorts = out.order(ByteOrder.nativeOrder()).asShortBuffer()
                        while (shorts.hasRemaining()) {
                            val count = if (channels > 2) {
                                val n = minOf(shorts.remaining() - shorts.remaining() % channels, raw.size)
                                if (n <= 0) break
                                shorts.get(raw, 0, n)
                                downmixToStereo(raw, n, channels, pcm)
                            } else {
                                val n = minOf(shorts.remaining(), pcm.size)
                                shorts.get(pcm, 0, n)
                                n
                            }
                            val r = NativeCore.nativeMp3Encode(handle, pcm, count)
                            if (r == NATIVE_NO_SPACE) throw StreamMuxer.MuxException(STORAGE_FULL)
                            if (r != 0) throw StreamMuxer.MuxException(FAILED)
                        }
                        val share = when {
                            durationUs > 0 && info.presentationTimeUs >= 0 -> (info.presentationTimeUs * 1000 / durationUs).toInt()
                            sourceBytes > 0 -> (bytesRead * 1000 / sourceBytes).toInt()
                            else -> -1
                        }
                        val p = (if (share < 0) -1 else share * DECODE_PERMILLE_CAP / 1000).coerceIn(-1, DECODE_PERMILLE_CAP)
                        if (p > lastPermille) {
                            lastPermille = p
                            onProgress(p)
                        }
                    }
                    dec.releaseOutputBuffer(o, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                }
            }
            if (handle == 0L) throw StreamMuxer.MuxException(NO_SOUND)
            val h = handle
            handle = 0L
            onProgress(FINISH_START_PERMILLE)
            when (NativeCore.nativeMp3Finish(h)) {
                0 -> onProgress(ENCODED_PERMILLE)
                NATIVE_NO_SPACE -> throw StreamMuxer.MuxException(STORAGE_FULL)
                else -> throw StreamMuxer.MuxException(FAILED)
            }
        } finally {
            if (handle != 0L) NativeCore.nativeMp3Abort(handle)
            try { codec?.stop() } catch (_: Throwable) {}
            try { codec?.release() } catch (_: Throwable) {}
            try { ex.release() } catch (_: Throwable) {}
        }
    }

    /** 1 channel stays mono; anything else is encoded as stereo. */
    private fun encoderChannels(channels: Int) = if (channels == 1) 1 else 2

    /** Mono and stereo pass straight through; 3 to 6 and 8 channels can be mixed down. */
    private fun canDownmix(channels: Int) = channels in 1..6 || channels == 8

    /**
     * Mixes [n] interleaved samples of [channels] channels (order as Android lays them out: front left and right, then
     * centre, low-frequency, side or back pairs) down to stereo in [out]. Centre and surrounds are added at about 0.7
     * (-3 dB) and the low-frequency channel is dropped; the sum is divided so that a full-scale input cannot clip.
     * Returns the number of samples written to [out].
     */
    internal fun downmixToStereo(src: ShortArray, n: Int, channels: Int, out: ShortArray): Int {
        val frames = n / channels
        // Weights of every channel for the left and the right output.
        val left = FloatArray(channels)
        val right = FloatArray(channels)
        left[0] = 1f
        right[1] = 1f
        val c = 0.7071f
        when (channels) {
            3 -> { left[2] = c; right[2] = c }
            4 -> { left[2] = c; right[3] = c }
            5 -> { left[2] = c; right[2] = c; left[3] = c; right[4] = c }
            6 -> { left[2] = c; right[2] = c; left[4] = c; right[5] = c }
            8 -> { left[2] = c; right[2] = c; left[4] = c; right[5] = c; left[6] = c; right[7] = c }
        }
        val norm = 1f / (1f + left.drop(1).sum())
        for (f in 0 until frames) {
            var l = 0f
            var r = 0f
            for (ch in 0 until channels) {
                val v = src[f * channels + ch].toFloat()
                l += v * left[ch]
                r += v * right[ch]
            }
            out[2 * f] = (l * norm).toInt().coerceIn(-32768, 32767).toShort()
            out[2 * f + 1] = (r * norm).toInt().coerceIn(-32768, 32767).toShort()
        }
        return frames * 2
    }

    // ---- the cover picture ------------------------------------------------------------------------------------

    /** Each download gets its own copy of the picture here, so nothing shared (the thumbnail cache) is ever deleted. */
    private const val COVER_DIR = "covers"
    private const val MAX_COVER_SOURCE_BYTES = 20L * 1024 * 1024

    private fun coverDir(context: Context) = File(context.noBackupFilesDir, COVER_DIR)

    private fun canonical(f: File): String = try { f.canonicalPath } catch (_: Throwable) { f.absolutePath }

    /** True for a picture file this class made for a download (and so may read and delete). */
    fun isOwnCover(context: Context, f: File): Boolean = canonical(f).startsWith(canonical(coverDir(context)) + File.separator)

    /**
     * Copies the picture at [path] to a new file of this download's own and returns its path. Null when there is no
     * picture, it is outside the app's own storage, or it can't be copied: the MP3 is then made without a cover.
     */
    fun adoptCover(context: Context, path: String?): String? {
        if (path.isNullOrEmpty()) return null
        val src = File(path)
        if (isOwnCover(context, src)) return src.path
        if (!src.isFile || src.length() > MAX_COVER_SOURCE_BYTES || !Mp3Route.isAppStorage(context, src)) return null
        return try {
            val dir = coverDir(context).also { it.mkdirs() }
            val dst = File(dir, UUID.randomUUID().toString() + ".img")
            src.inputStream().use { i -> dst.outputStream().use { o -> i.copyTo(o) } }
            dst.path
        } catch (t: Throwable) {
            Log.w(TAG, "cover not copied (${t.javaClass.simpleName})")
            null
        }
    }

    /** Deletes [path] when it is one of this class's own pictures; anything else is left alone. */
    fun deleteCover(context: Context, path: String?) {
        if (path.isNullOrEmpty()) return
        val f = File(path)
        if (isOwnCover(context, f)) runCatching { f.delete() }
    }

    /** Deletes pictures no download refers to ([keep]) that are older than [minAgeMs] (a new add may not show yet). */
    fun sweepCovers(context: Context, keep: Set<String>, minAgeMs: Long): Int {
        val now = System.currentTimeMillis()
        var n = 0
        val kept = keep.map { canonical(File(it)) }.toSet()
        for (f in coverDir(context).listFiles().orEmpty()) {
            if (canonical(f) in kept || now - f.lastModified() < minAgeMs) continue
            if (runCatching { f.delete() }.getOrDefault(false)) n++
        }
        return n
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
