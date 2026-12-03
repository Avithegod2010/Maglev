package com.maglev.engine.storage

import android.content.Context
import android.media.MediaFormat
import android.os.StatFs
import android.util.Log
import androidx.media3.datasource.FileDataSource
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.inspector.MediaExtractorCompat
import com.maglev.engine.NativeCore
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.ByteBuffer

/**
 * Saves the Opus sound of a downloaded file (WebM or Ogg from a video site) as an Ogg Opus `.opus` file with a title,
 * an artist and a cover, without decoding or encoding it again.
 *
 * Media3's extractor reads the Opus packets out of the container and Rust (`nativeOpus*`) writes the Ogg pages and the
 * Opus headers. The routes follow [Mp3Route]: the file under the real name only ever appears whole, because the work
 * happens in a temp file and one rename in the same folder puts it in place; temp files are deleted on any failure; an
 * app that is closed mid-way converts again from the kept source. Two routes, like the join: straight to
 * `<name>.mux.tmp` in the save folder when that is app storage, otherwise a work file in app storage that is copied over
 * in large sequential writes (shared storage is slow for many small writes).
 *
 * Blocking: call it on an IO thread. Nothing here logs a path.
 */
internal object OpusRoute {
    /** Plain words for the person. */
    const val FAILED = "Couldn't make the Opus file. Try again."
    private const val NO_OPUS = "This sound isn't Opus, so it can't be saved as an Opus file"

    private const val STORAGE_FULL = Mp3Converter.STORAGE_FULL
    private const val TAG = "OpusRoute"
    private const val OPUS_MIME = "audio/opus"

    /** The replies of `nativeOpusOpen` (negative) and of `nativeOpusWrite` / `nativeOpusFinish` (not 0). */
    private const val NATIVE_NO_SPACE = 1
    private const val NATIVE_OPEN_NO_SPACE = -1L

    /**
     * The rewrap reports 0 to this (the same 900 the MP3 decode stops at), the copy out of app storage 900 to 990 (see
     * [Mp3Route.copyDurably]), and 1000 comes once the file is in place and renamed. The row shows a real number
     * the whole way, so a slow copy to shared storage never looks like a stuck bar.
     */
    private const val PERMILLE_CAP = Mp3Converter.DECODE_PERMILLE_CAP

    /** The share of the bar reached once the file is written and synced. */
    private const val SYNC_PERMILLE = 990

    /** A packet is at most a few KB; the buffer grows when a sample is larger. */
    private const val SAMPLE_BUFFER = 64 * 1024

    private const val WORK_DIR = "join"

    /** What goes into the tags: [cover] is a JPEG already sized for a tag (see [Mp3Converter.prepareCover]), empty for none. */
    class Spec(val title: String, val artist: String, val cover: ByteArray)

    /** How one conversion went, for the log. Sizes only. */
    data class Report(val route: String, val bytes: Long)

    private fun nearlyFull(path: File?): Boolean = try {
        path != null && StatFs(path.path).availableBytes < 4L * 1024 * 1024
    } catch (_: Throwable) {
        false
    }

    /**
     * True when the volume the half-written file lives on, or the save folder's volume, has almost no room. Read while
     * the half file still exists: deleting it first would free the very space whose lack made the write fail.
     */
    private fun outOfRoom(folder: File, work: File?): Boolean = nearlyFull(folder) || nearlyFull(work?.parentFile)

    /**
     * Writes the Opus sound of [source] to [output] (which must not exist). The work file for download [id] is gone when
     * this returns, whatever happened. Throws [StreamMuxer.MuxException] with a plain message, or
     * [Mp3Converter.Cancelled] when [isCancelled] turned true.
     */
    fun convert(
        context: Context,
        id: String,
        source: File,
        output: File,
        spec: Spec,
        isCancelled: () -> Boolean,
        onProgress: (Int) -> Unit,
    ): Report {
        if (output.exists()) throw StreamMuxer.MuxException("The output file already exists")
        val folder = output.parentFile ?: throw StreamMuxer.MuxException(FAILED)
        val tmp = File(folder, output.name + ".mux.tmp")
        // The packets are copied, so the file is about as big as its source, plus the cover.
        val need = source.length() * 2
        val work = workFile(context, id, folder, need)
        tmp.delete()
        work?.delete()
        try {
            if (work == null) {
                rewrap(source, tmp, spec, isCancelled, onProgress)
                onProgress(SYNC_PERMILLE)
                syncFile(tmp)
            } else {
                // No sync here: the work file is thrown away after the copy, and a cut-short run starts over. The copy can
                // take a while on shared storage, so it reports its own share of the bar.
                rewrap(source, work, spec, isCancelled, onProgress)
                Mp3Route.copyDurably(work, tmp, isCancelled, onProgress)
                work.delete()
            }
            if (!tmp.renameTo(output)) throw StreamMuxer.MuxException(FAILED)
            // Only now is the file whole and in place; the bar was at 990 at most until here.
            onProgress(1000)
            return Report(if (work == null) "save folder" else "app storage", output.length())
        } catch (e: StreamMuxer.MuxException) {
            val full = e.message == STORAGE_FULL || (e.message == FAILED && outOfRoom(folder, work))
            work?.delete()
            tmp.delete()
            throw if (full) StreamMuxer.MuxException(STORAGE_FULL) else e
        } catch (t: Throwable) {
            val full = StreamMuxer.isOutOfSpace(t) || outOfRoom(folder, work)
            work?.delete()
            tmp.delete()
            if (t is Mp3Converter.Cancelled) throw t
            Log.w(TAG, "conversion failed (${t.javaClass.simpleName})")
            throw StreamMuxer.MuxException(if (full) STORAGE_FULL else FAILED)
        }
    }

    /** Reads every packet of the Opus track of [source] and writes them to [dest]; the half file is the caller's to delete. */
    private fun rewrap(source: File, dest: File, spec: Spec, isCancelled: () -> Boolean, onProgress: (Int) -> Unit) {
        var handle = 0L
        var input: FileInputStream? = null
        var ex: MediaExtractorCompat? = null
        try {
            try {
                val fileInput = FileInputStream(source)
                input = fileInput
                // The descriptor must outlive the extractor, which reads through it.
                val extractor = MediaExtractorCompat(DefaultExtractorsFactory(), FileDataSource.Factory())
                ex = extractor
                extractor.setDataSource(fileInput.fd)
            } catch (t: Throwable) {
                Log.w(TAG, "can't read the source (${t.javaClass.simpleName})")
                throw StreamMuxer.MuxException(FAILED)
            }
            val reader = ex ?: throw StreamMuxer.MuxException(FAILED)
            val track = (0 until reader.trackCount).firstOrNull {
                reader.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.lowercase() == OPUS_MIME
            } ?: throw StreamMuxer.MuxException(NO_OPUS)
            reader.selectTrack(track)
            val format = reader.getTrackFormat(track)
            // The OpusHead packet. Media3 keeps it as the first piece of the track's setup data for both containers: the
            // Matroska extractor's codec private and the Ogg extractor's first packet, which MediaFormat calls csd-0.
            // https://github.com/androidx/media/blob/1.11.1/libraries/extractor/src/main/java/androidx/media3/extractor/mkv/MatroskaExtractor.java
            // https://github.com/androidx/media/blob/1.11.1/libraries/extractor/src/main/java/androidx/media3/extractor/ogg/OpusReader.java
            val head = format.getByteBuffer("csd-0")?.let { b ->
                val d = b.duplicate()
                ByteArray(d.remaining()).also { d.get(it) }
            } ?: throw StreamMuxer.MuxException(FAILED)
            val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else -1L

            handle = NativeCore.nativeOpusOpen(dest.path, head, spec.title, spec.artist, spec.cover, "image/jpeg")
            if (handle == NATIVE_OPEN_NO_SPACE) { handle = 0L; throw StreamMuxer.MuxException(STORAGE_FULL) }
            if (handle <= 0L) { handle = 0L; throw StreamMuxer.MuxException(FAILED) }

            val sourceBytes = source.length()
            var bytesRead = 0L
            var packets = 0
            var lastPermille = Int.MIN_VALUE
            var buf = ByteBuffer.allocate(SAMPLE_BUFFER)
            onProgress(-1)
            while (true) {
                if (isCancelled()) throw Mp3Converter.Cancelled()
                if (reader.sampleTrackIndex < 0) break
                buf.clear()
                val n = try {
                    reader.readSampleData(buf, 0)
                } catch (_: RuntimeException) {
                    // A sample larger than the buffer: read it again into one that fits.
                    val need = reader.sampleSize
                    if (need <= buf.capacity() || need > Int.MAX_VALUE) throw StreamMuxer.MuxException(FAILED)
                    buf = ByteBuffer.allocate(need.toInt())
                    reader.readSampleData(buf, 0)
                }
                if (n < 0) break
                val timeUs = reader.sampleTime
                if (n > 0) {
                    // A heap buffer, so the bytes are read from its array whatever position the extractor left it at.
                    val packet = buf.array().copyOfRange(buf.arrayOffset(), buf.arrayOffset() + n)
                    val r = NativeCore.nativeOpusWrite(handle, packet)
                    if (r == NATIVE_NO_SPACE) throw StreamMuxer.MuxException(STORAGE_FULL)
                    if (r != 0) throw StreamMuxer.MuxException(FAILED)
                    packets++
                    bytesRead += n
                }
                val p = when {
                    durationUs > 0 && timeUs >= 0 -> (timeUs * PERMILLE_CAP / durationUs).toInt()
                    sourceBytes > 0 -> (bytesRead * PERMILLE_CAP / sourceBytes).toInt()
                    else -> -1
                }.coerceIn(-1, PERMILLE_CAP)
                if (p >= 0 && p != lastPermille) {
                    lastPermille = p
                    onProgress(p)
                }
                reader.advance()
            }
            if (packets == 0) throw StreamMuxer.MuxException(FAILED)
            val h = handle
            handle = 0L
            when (NativeCore.nativeOpusFinish(h)) {
                0 -> {}
                NATIVE_NO_SPACE -> throw StreamMuxer.MuxException(STORAGE_FULL)
                else -> throw StreamMuxer.MuxException(FAILED)
            }
        } finally {
            if (handle != 0L) NativeCore.nativeOpusAbort(handle)
            try { ex?.release() } catch (_: Throwable) {}
            try { input?.close() } catch (_: Throwable) {}
        }
    }

    /** The app-storage work file to use, or null when the file should be written straight into [folder]. */
    private fun workFile(context: Context, id: String, folder: File, need: Long): File? {
        if (Mp3Route.isAppStorage(context, folder)) return null
        val dir = File(context.noBackupFilesDir, WORK_DIR)
        dir.mkdirs()
        val fits = try {
            val w = StatFs(dir.path)
            val d = StatFs(folder.path)
            StreamMuxer.roomForWork(need, w.availableBytes, w.totalBytes, d.availableBytes, d.totalBytes)
        } catch (_: IllegalArgumentException) {
            false
        }
        return if (fits) File(dir, StreamMuxer.workName(id).removeSuffix(".mp4") + ".opus") else null
    }

    private fun syncFile(f: File) {
        FileOutputStream(f, true).use { it.fd.sync() }
    }
}
