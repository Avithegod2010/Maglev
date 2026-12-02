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

    private const val STORAGE_FULL = "Not enough space. Free up some storage, then try again."

    private fun diskNearlyFull(folder: File): Boolean = try {
        StatFs(folder.path).availableBytes < 4L * 1024 * 1024
    } catch (_: Throwable) {
        false
    }

    /** How one conversion went, for the log. Sizes and times only. */
    data class Report(val route: String, val bytes: Long)

    private const val WORK_DIR = "join"
    private const val COPY_BUFFER = 1024 * 1024

    private fun isAppStorage(context: Context, folder: File): Boolean {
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
            if (work == null) {
                Mp3Converter.convert(source, tmp, spec, isCancelled, onProgress)
                syncFile(tmp)
            } else {
                // No sync here: the work file is thrown away after the copy, and a cut-short run starts over.
                Mp3Converter.convert(source, work, spec, isCancelled, onProgress)
                copyDurably(work, tmp)
                work.delete()
            }
            if (!tmp.renameTo(output)) throw StreamMuxer.MuxException(FAILED)
            return Report(if (work == null) "save folder" else "app storage", output.length())
        } catch (e: StreamMuxer.MuxException) {
            work?.delete()
            tmp.delete()
            // The encoder only says "failed" when a write fails; a full disk is the usual reason, so say so.
            throw if (e.message == FAILED && diskNearlyFull(folder)) StreamMuxer.MuxException(STORAGE_FULL) else e
        } catch (t: Throwable) {
            work?.delete()
            tmp.delete()
            if (t is Mp3Converter.Cancelled) throw t
            android.util.Log.w("Mp3Route", "conversion failed (${t.javaClass.simpleName})")
            throw StreamMuxer.MuxException(if (StreamMuxer.isOutOfSpace(t)) STORAGE_FULL else FAILED)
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

    private fun copyDurably(from: File, to: File) {
        FileInputStream(from).use { input ->
            FileOutputStream(to).use { out ->
                input.copyTo(out, COPY_BUFFER)
                out.flush()
                out.fd.sync()
            }
        }
    }
}
