package com.maglev.engine.storage

import android.content.Context
import android.os.StatFs
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/**
 * Where an MP3 conversion is written and how it gets its real name. Same rules as a join (see [StreamMuxer]): the file
 * under the real name only ever appears whole, because the work happens in a temp file and one rename in the same
 * folder puts it in place; temp files are deleted on any failure; an app that is closed mid-way converts again.
 *
 * Two routes, like the join. When the save folder is shared storage (Download/Maglev) and there is room, the MP3 is
 * written in the app's own storage and copied over in large sequential writes. The encoder seeks back once at the end
 * to write its length header, which is slow through shared storage. Otherwise it is written straight to
 * `<name>.mux.tmp` in the save folder. A cut-short run leaves `<name>.mux.tmp` (removed when the conversion starts
 * again) or a work file (removed by [StreamMuxer.sweepWork] at the next start).
 */
internal object Mp3Route {
    /** Plain words for the person. */
    const val FAILED = "Couldn't make the MP3. Try again."

    private const val STORAGE_FULL = Mp3Converter.STORAGE_FULL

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

    /** How one conversion went, for the log. Sizes and times only. */
    data class Report(val route: String, val bytes: Long)

    private const val WORK_DIR = "join"
    private const val COPY_BUFFER = 256 * 1024

    /** The share of the bar reached once the file is copied and synced; 1000 comes after the rename. */
    private const val SYNC_PERMILLE = 990

    internal fun isAppStorage(context: Context, folder: File): Boolean {
        val roots = ArrayList<File>()
        context.filesDir.parentFile?.let { roots.add(it) }
        for (d in context.getExternalFilesDirs(null)) d?.parentFile?.let { roots.add(it) }
        val path = try { folder.canonicalPath } catch (_: Throwable) { folder.absolutePath }
        return roots.any { root ->
            val r = try { root.canonicalPath } catch (_: Throwable) { root.absolutePath }
            path == r || path.startsWith(r + File.separator)
        }
    }

    /**
     * Converts [source] to an MP3 at [output] (which must not exist). The work file for download [id] is gone when this
     * returns, whatever happened. Throws [StreamMuxer.MuxException] with a plain message.
     */
    fun convert(
        context: Context,
        id: String,
        source: File,
        output: File,
        spec: Mp3Converter.Spec,
        isCancelled: () -> Boolean,
        onProgress: (Int) -> Unit,
    ): Report {
        if (output.exists()) throw StreamMuxer.MuxException("The output file already exists")
        val folder = output.parentFile ?: throw StreamMuxer.MuxException(FAILED)
        val tmp = File(folder, output.name + ".mux.tmp")
        // A conversion is about as big as its source; a small Opus file becomes a bigger MP3, so plan for three times.
        val need = source.length() * 3
        val work = workFile(context, id, folder, need)
        tmp.delete()
        work?.delete()
        try {
            val t0 = android.os.SystemClock.elapsedRealtime()
            if (work == null) {
                Mp3Converter.convert(source, tmp, spec, isCancelled, onProgress)
                val t1 = android.os.SystemClock.elapsedRealtime()
                onProgress(SYNC_PERMILLE)
                syncFile(tmp)
                android.util.Log.i("Mp3Route", "mp3 $id: decode ${t1 - t0} ms, sync ${android.os.SystemClock.elapsedRealtime() - t1} ms")
            } else {
                // No sync here: the work file is thrown away after the copy, and a cut-short run starts over. The copy can
                // take a while on shared storage; the bar moves from the encoder's end to the sync value until the rename.
                Mp3Converter.convert(source, work, spec, isCancelled, onProgress)
                val t1 = android.os.SystemClock.elapsedRealtime()
                copyDurably(work, tmp, isCancelled, onProgress)
                android.util.Log.i("Mp3Route", "mp3 $id: decode ${t1 - t0} ms, copy ${android.os.SystemClock.elapsedRealtime() - t1} ms")
                work.delete()
            }
            // The check at the top ran minutes ago. Claim the name now in one step that fails if anything took it meanwhile
            // (createNewFile is exclusive), so the rename below only ever replaces our own empty placeholder and never
            // another file. The name belongs to the download's record, so a taken name fails the job instead of moving on.
            if (!output.createNewFile()) throw StreamMuxer.MuxException("The output file already exists")
            if (!tmp.renameTo(output)) {
                output.delete()
                throw StreamMuxer.MuxException(FAILED)
            }
            // Only now is the file whole and in place; the conversion reported at most 990 until here.
            onProgress(1000)
            return Report(if (work == null) "save folder" else "app storage", output.length())
        } catch (e: StreamMuxer.MuxException) {
            // The encoder reports a full disk itself; this also catches a failure whose cause it could not see.
            val full = e.message == STORAGE_FULL || (e.message == FAILED && outOfRoom(folder, work))
            work?.delete()
            tmp.delete()
            throw if (full) StreamMuxer.MuxException(STORAGE_FULL) else e
        } catch (t: Throwable) {
            val full = StreamMuxer.isOutOfSpace(t) || outOfRoom(folder, work)
            work?.delete()
            tmp.delete()
            if (t is Mp3Converter.Cancelled) throw t
            android.util.Log.w("Mp3Route", "conversion failed (${t.javaClass.simpleName})")
            throw StreamMuxer.MuxException(if (full) STORAGE_FULL else FAILED)
        }
    }

    /** The app-storage work file to use, or null when the MP3 should be written straight into [folder]. */
    private fun workFile(context: Context, id: String, folder: File, need: Long): File? {
        if (isAppStorage(context, folder)) return null
        val dir = File(context.noBackupFilesDir, WORK_DIR)
        dir.mkdirs()
        val fits = try {
            val w = StatFs(dir.path)
            val d = StatFs(folder.path)
            StreamMuxer.roomForWork(need, w.availableBytes, w.totalBytes, d.availableBytes, d.totalBytes)
        } catch (_: IllegalArgumentException) {
            false
        }
        return if (fits) File(dir, StreamMuxer.workName(id).removeSuffix(".mp4") + ".mp3") else null
    }

    private fun syncFile(f: File) {
        FileOutputStream(f, true).use { it.fd.sync() }
    }

    /**
     * Copies [from] to [to] and syncs it. The copy is the slow step on shared storage, so it reports its share of the
     * bar (from the encoder's end up to [SYNC_PERMILLE]) one chunk at a time, and stops when the download is removed.
     */
    internal fun copyDurably(from: File, to: File, isCancelled: () -> Boolean, onProgress: (Int) -> Unit) {
        val total = from.length()
        FileInputStream(from).use { input ->
            FileOutputStream(to).use { out ->
                val buf = ByteArray(COPY_BUFFER)
                var done = 0L
                while (true) {
                    if (isCancelled()) throw Mp3Converter.Cancelled()
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    done += n
                    if (total > 0) {
                        val span = SYNC_PERMILLE - Mp3Converter.ENCODED_PERMILLE
                        onProgress(Mp3Converter.ENCODED_PERMILLE + (span * done / total).toInt().coerceIn(0, span))
                    }
                }
                out.flush()
                out.fd.sync()
            }
        }
    }
}
