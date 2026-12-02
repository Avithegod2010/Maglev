package com.maglev.engine.videosites

import android.content.Context
import android.net.Uri
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import com.maglev.engine.EngineHost
import com.maglev.engine.storage.StorageManager
import com.maglev.engine.subtitles.SubtitleFiles
import kotlinx.coroutines.launch
import java.io.File

/**
 * The site's subtitles for one video download (Download options' "Save subtitles").
 *
 * They are fetched right after the download is added, because the read's subtitle links expire. The files wait in
 * `files/subs-staging/<downloadId>/` and are written next to the video, under its final name, when the video finishes,
 * so a renamed video (" (1)") gets matching subtitle names and a SAF folder gets them like the video. Removing the
 * download deletes the folder. A failure never touches the video: the finished notice says so instead.
 *
 * One lock ([lock]) guards a folder's state (`fetching`, `failed` or ready). Each function below is one model step:
 * [start] adds the folder and marks it fetching, the fetch's end writes `failed` or clears `fetching`, [place] puts
 * ready files next to a finished video, and [discard] removes the folder (a late fetch then finds it gone and stops).
 */
object SubtitleStaging {
    private const val TAG = "SubtitleStaging"
    private const val FETCHING = ".fetching"
    private const val FAILED = ".failed"
    private const val FILES = "files"

    /** Shown on the finished notice when the video was saved but its subtitles were not. */
    const val TROUBLE_NOTE = "Saved the video. Couldn't get the subtitles."

    /** An unclaimed folder (its download is gone from the list) older than this is swept. */
    private const val SWEEP_AFTER_MS = 7L * 24 * 60 * 60 * 1000

    private val lock = Any()
    /** Download ids being written out right now. Guarded by [lock]. */
    private val placing = HashSet<String>()

    private fun root(context: Context) = File(context.filesDir, "subs-staging")
    private fun dir(context: Context, id: String) = File(root(context), id)
    private fun holderOf(id: String) = "subs-$id"

    /** Starts the fetch for [downloadId] and returns at once. [languages] are the site's own codes, as the read listed them. */
    fun start(context: Context, url: String, languages: List<String>, downloadId: String) {
        if (languages.isEmpty() || !downloadId.matches(Regex("[A-Za-z0-9_-]+"))) return
        val holder = holderOf(downloadId)
        synchronized(lock) {
            val d = dir(context, downloadId)
            d.mkdirs()
            File(d, FETCHING).writeText("")
        }
        VideoSites.reserve(holder)
        EngineHost.ioScope.launch {
            val ok = try {
                VideoSites.fetchSubtitles(context, url, languages, File(dir(context, downloadId), FILES), holder).isNotEmpty()
            } catch (t: Throwable) {
                false
            }
            synchronized(lock) {
                val d = dir(context, downloadId)
                // Discarded while fetching (the download was removed): leave nothing behind.
                if (!d.isDirectory) return@synchronized
                File(d, FETCHING).delete()
                if (!ok) File(d, FAILED).writeText("")
            }
        }
    }

    /** The download was removed: stop its fetch and delete what it fetched. */
    fun discard(context: Context, downloadId: String) {
        synchronized(lock) {
            VideoSites.cancel(holderOf(downloadId))
            dir(context, downloadId).deleteRecursively()
        }
    }

    /**
     * Called on every poll with the download list. For each finished video whose subtitles are ready it writes them
     * next to the video on the IO scope; [trouble] is called once when they could not be fetched or written.
     * [copiedUri] gives the document a finished download's copy into the user's folder created, or null while it waits.
     */
    fun place(context: Context, downloads: List<Map<String, Any?>>, copiedUri: (String) -> String?, trouble: (Map<String, Any?>) -> Unit) {
        val ids = root(context).list() ?: return
        if (ids.isEmpty()) return
        val byId = HashMap<String, Map<String, Any?>>()
        for (d in downloads) (d["id"] as? String)?.let { byId[it] = d }
        for (id in ids) {
            val d = byId[id]
            val folder = dir(context, id)
            if (d == null) {
                if (System.currentTimeMillis() - folder.lastModified() > SWEEP_AFTER_MS) synchronized(lock) { folder.deleteRecursively() }
                continue
            }
            if (d["state"] != "finished") continue
            val ready = synchronized(lock) { if (File(folder, FETCHING).exists() || !placing.add(id)) null else File(folder, FAILED).exists() }
                ?: continue
            EngineHost.ioScope.launch {
                try {
                    placeOne(context, d, id, failed = ready, copiedUri, trouble)
                } finally {
                    synchronized(lock) { placing.remove(id) }
                }
            }
        }
    }

    private fun placeOne(context: Context, d: Map<String, Any?>, id: String, failed: Boolean, copiedUri: (String) -> String?, trouble: (Map<String, Any?>) -> Unit) {
        val folder = d["folder"] as? String
        val name = d["name"] as? String
        if (folder == null || name == null) return
        var wrote = !failed
        if (!failed) {
            val staged = StorageManager.customUri(context) != null && StorageManager.isStagingPath(context, folder)
            val copied = if (staged) copiedUri(id) else null
            // The video's copy into the user's folder isn't there yet: try again on a later poll.
            if (staged && copied == null) return
            val video = copied ?: File(folder, name).absolutePath
            val finalName = if (copied != null) DocumentFile.fromSingleUri(context, Uri.parse(copied))?.name ?: name else name
            val base = finalName.substringBeforeLast('.', finalName)
            val files = File(dir(context, id), FILES).listFiles()?.filter { it.isFile } ?: emptyList()
            for (f in files) {
                // yt-dlp wrote "sub.<language>.<ext>".
                val tail = f.name.removePrefix("sub.")
                try {
                    SubtitleFiles.save(context, video, "$base.$tail", f.readBytes(), replace = true)
                } catch (t: Throwable) {
                    Log.w(TAG, "could not write a subtitle: ${t.message}")
                    wrote = false
                }
            }
            if (files.isEmpty()) wrote = false
        }
        synchronized(lock) { dir(context, id).deleteRecursively() }
        if (!wrote) trouble(d)
    }
}
