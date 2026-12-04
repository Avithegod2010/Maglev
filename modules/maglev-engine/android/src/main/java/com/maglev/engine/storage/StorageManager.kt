package com.maglev.engine.storage

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import androidx.core.content.ContextCompat
import java.io.File

/**
 * Where the engine writes new torrents. By default that is `Download/Maglev`, visible in file managers. A custom folder
 * is written directly when Maglev can write to its path, and otherwise staged and copied when the torrent completes.
 */
data class DownloadTarget(
    /** Absolute POSIX directory handed to Rust as the output folder. */
    val path: String,
    /** True when the public Download/Maglev folder was not usable. */
    val fallback: Boolean,
    /** Tree URI of the user's custom folder, or null. */
    val treeUri: String?,
    /** "default", "direct" or "staging". */
    val mode: String,
)

object StorageManager {
    private const val PREFS = "maglev_storage"
    private const val KEY_URI = "tree_uri"
    private const val KEY_PATH = "tree_path"
    private const val KEY_MODE = "tree_mode"
    private const val KEY_NAME = "tree_name"
    private const val KEY_COPIED = "copied_ids"
    private const val KEY_SORT_FALLBACK = "saf_sort_fallback_ids"
    private const val PROBE = ".maglev_probe"

    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** App-private staging root. Seeding continues from here for staging-mode torrents. */
    fun stagingDir(context: Context): File {
        val base = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
        return File(base, "Staging").also { it.mkdirs() }
    }

    fun sessionDir(context: Context): File = File(context.filesDir, "session").also { it.mkdirs() }

    /** Public `Download/Maglev`, only when it exists or can be created, and a write probe passes. */
    fun resolveDefaultDownloadDir(context: Context): Pair<File, Boolean> {
        val canTryPublic = Build.VERSION.SDK_INT > Build.VERSION_CODES.P ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
            PackageManager.PERMISSION_GRANTED
        if (canTryPublic) {
            try {
                @Suppress("DEPRECATION")
                val pub = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Maglev")
                pub.mkdirs()
                if (probeWritable(pub)) return pub to false
            } catch (_: Exception) {
                // fall through to the app-specific folder
            }
        }
        val fallbackDir = File(
            context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir,
            "Maglev",
        )
        fallbackDir.mkdirs()
        return fallbackDir to true
    }

    /** Creates and deletes a file in [dir]. */
    private val probeCache = java.util.concurrent.ConcurrentHashMap<String, Pair<Boolean, Long>>()
    private const val PROBE_TTL_MS = 60_000L

    /**
     * True when a file can be written in [dir]. Cached per folder for a minute: each probe write in
     * shared storage makes MediaProvider log an error, and storage status is read often.
     */
    fun probeWritable(dir: File): Boolean {
        val key = dir.absolutePath
        val now = android.os.SystemClock.elapsedRealtime()
        probeCache[key]?.let { (ok, at) -> if (now - at < PROBE_TTL_MS) return ok }
        return probeUncached(dir).also { probeCache[key] = it to now }
    }

    private fun probeUncached(dir: File): Boolean {
        return try {
            if (!dir.exists() && !dir.mkdirs()) return false
            val probe = File(dir, PROBE)
            probe.writeText("ok")
            val ok = probe.exists()
            probe.delete()
            ok
        } catch (_: Exception) {
            false
        }
    }

    /** Resolves the directory new torrents go to, honoring a persisted custom folder. */
    fun activeTarget(context: Context): DownloadTarget {
        val p = prefs(context)
        val uri = p.getString(KEY_URI, null)
        val mode = p.getString(KEY_MODE, null)
        if (uri != null && mode != null) {
            if (mode == "direct") {
                val path = p.getString(KEY_PATH, null)
                if (path != null && probeWritable(File(path))) {
                    return DownloadTarget(path, false, uri, "direct")
                }
            }
            if (mode == "staging" || mode == "direct") {
                // A direct folder that stopped working falls back to staging so downloads keep going.
                return DownloadTarget(stagingDir(context).absolutePath, false, uri, "staging")
            }
        }
        val (dir, fallback) = resolveDefaultDownloadDir(context)
        return DownloadTarget(dir.absolutePath, fallback, null, "default")
    }

    fun saveCustomFolder(context: Context, uri: String, path: String?, mode: String, name: String) {
        prefs(context).edit()
            .putString(KEY_URI, uri).putString(KEY_PATH, path).putString(KEY_MODE, mode).putString(KEY_NAME, name)
            .apply()
    }

    fun clearCustomFolder(context: Context) {
        prefs(context).edit().remove(KEY_URI).remove(KEY_PATH).remove(KEY_MODE).remove(KEY_NAME).apply()
    }

    fun customUri(context: Context): String? = prefs(context).getString(KEY_URI, null)
    fun customName(context: Context): String? = prefs(context).getString(KEY_NAME, null)

    fun isStagingPath(context: Context, outputFolder: String): Boolean {
        val root = stagingDir(context).absolutePath
        return outputFolder == root || outputFolder.startsWith(root + File.separator)
    }

    /**
     * Frees the staged files of a torrent whose copy in the user's tree is verified by size. Seeding reads from
     * staging, so call this only when the torrent is removed with its files kept in
     * the tree, or has stopped seeding for good. Returns bytes freed. Blocking, call from IO.
     */
    fun freeStagedFiles(context: Context, outputFolder: String, relPaths: List<String>, id: String? = null): Long {
        val tree = customUri(context)?.let { android.net.Uri.parse(it) } ?: return 0L
        if (!isStagingPath(context, outputFolder)) return 0L
        val prefix = id?.let { copiedPrefix(context, it) }?.takeIf { it.isNotEmpty() }
        val written = id?.let { copiedFilesIn(context, it, tree.toString()) }
        return StagingCleanup.free(stagingDir(context), File(outputFolder), relPaths) { rel, f ->
            // With a record, only the file Maglev wrote counts: a same-size file of the user's proves nothing.
            val destRel = if (written != null) written[rel] else if (prefix != null) "$prefix/$rel" else rel
            destRel != null && SafStorageManager.copyMatches(context, tree, destRel, f)
        }
    }

    /**
     * Frees a staged link download once its copy in the user's tree is verified by size: the file, then the
     * unfinished `.part` and `.maglev-dl.json` leftovers. Returns bytes freed.
     * Blocking, call from IO.
     */
    fun freeStagedDownload(context: Context, folder: String, name: String, targetName: String = name): Long {
        val tree = customUri(context)?.let { android.net.Uri.parse(it) } ?: return 0L
        if (!isStagingPath(context, folder)) return 0L
        val leftovers = setOf("$name.part", "$name.maglev-dl.json")
        return StagingCleanup.free(stagingDir(context), File(folder), listOf(name) + leftovers) { rel, f ->
            // The copy may have a different name than the staged file (a free name in the user's folder).
            rel in leftovers || SafStorageManager.copyMatches(context, tree, if (rel == name) targetName else rel, f)
        }
    }

    private fun copiedKey(id: String, folder: String, tree: String) = "$id|$folder|$tree"

    /** A marker is valid only for the same torrent, output folder and destination tree. */
    fun isCopied(context: Context, id: String, folder: String, tree: String): Boolean =
        prefs(context).getStringSet(KEY_COPIED, emptySet())?.contains(copiedKey(id, folder, tree)) == true

    fun markCopied(context: Context, id: String, folder: String, tree: String) {
        val p = prefs(context)
        val next = HashSet(p.getStringSet(KEY_COPIED, emptySet()) ?: emptySet())
        next.add(copiedKey(id, folder, tree))
        p.edit().putStringSet(KEY_COPIED, next).apply()
    }

    private fun copiedUriKey(id: String) = "copied_uri:$id"
    private fun copiedPrefixKey(id: String) = "copied_prefix:$id"

    /** The document Maglev created in the user's tree for a link download, so Delete file removes exactly it. */
    fun markCopiedUri(context: Context, id: String, uri: String) {
        prefs(context).edit().putString(copiedUriKey(id), uri).apply()
    }

    fun copiedUri(context: Context, id: String): String? = prefs(context).getString(copiedUriKey(id), null)

    private const val KEY_TEMPS = "saf_temp_uris"
    private val tempLock = Any()

    /**
     * Remembers a temp document Maglev created in a picked folder, before any byte is written. Startup removes exactly
     * these URIs after an interrupted copy and never anything by name, so a user's own file can't be swept. Written
     * with commit() so the entry is on disk before the copy can be killed.
     */
    fun recordTemp(context: Context, uri: String) = synchronized(tempLock) {
        val p = prefs(context)
        val next = HashSet(p.getStringSet(KEY_TEMPS, emptySet()) ?: emptySet())
        if (next.add(uri)) p.edit().putStringSet(KEY_TEMPS, next).commit()
        Unit
    }

    /** Drops a temp document from the record once it is renamed or deleted. */
    fun forgetTemp(context: Context, uri: String) = synchronized(tempLock) {
        val p = prefs(context)
        val next = HashSet(p.getStringSet(KEY_TEMPS, emptySet()) ?: emptySet())
        if (next.remove(uri)) p.edit().putStringSet(KEY_TEMPS, next).commit()
        Unit
    }

    fun recordedTemps(context: Context): Set<String> = synchronized(tempLock) {
        HashSet(prefs(context).getStringSet(KEY_TEMPS, emptySet()) ?: emptySet())
    }

    private fun pendingFinalKey(id: String) = "pending_final:$id"

    /** The final name a link copy is about to rename its verified temp to, so a retry after process death can adopt it. */
    fun markPendingFinal(context: Context, id: String, name: String) {
        prefs(context).edit().putString(pendingFinalKey(id), name).commit()
    }

    fun pendingFinal(context: Context, id: String): String? = prefs(context).getString(pendingFinalKey(id), null)

    fun clearPendingFinal(context: Context, id: String) {
        val p = prefs(context)
        if (p.contains(pendingFinalKey(id))) p.edit().remove(pendingFinalKey(id)).apply()
    }

    private const val KEY_COPIED_FILES = "copied_files:"
    private const val KEY_COPIED_FILES_TREE = "copied_files_tree:"
    private val copiedFilesLock = Any()

    /**
     * What a torrent's copy into the user's tree wrote: the torrent's own relative path of each file mapped to the
     * path in the tree it was actually saved under (`Videos/Movie (1).mkv` when the user's `Movie.mkv` was in the way).
     * Null when no copy of this torrent started under this version. A path in here was free or Maglev's own when it
     * was recorded, which is how a redone copy tells its own earlier file from one the user put there. The paths belong
     * to the folder [copiedFilesTree] names, so anything that replaces or deletes through them must go through
     * [copiedFilesIn] or resolve them in that folder, never in whichever folder is picked now.
     */
    fun copiedFiles(context: Context, id: String): Map<String, String>? {
        val raw = prefs(context).getString(KEY_COPIED_FILES + id, null) ?: return null
        return try {
            val o = org.json.JSONObject(raw)
            val m = LinkedHashMap<String, String>()
            for (k in o.keys()) m[k] = o.getString(k)
            m
        } catch (_: Exception) {
            null
        }
    }

    /**
     * The picked folder (tree URI) the paths in [copiedFiles] were saved in, or null for a record written before the
     * folder was kept. Its meaning is unknown then: it may be the folder picked now or an earlier one.
     */
    fun copiedFilesTree(context: Context, id: String): String? = prefs(context).getString(KEY_COPIED_FILES_TREE + id, null)

    /**
     * The recorded copies that are safe to skip, replace or delete inside [tree], the folder a copy is about to write
     * to or a file is about to be removed from. Null when there is no record. An empty map when there is a record but it
     * is not known to belong to [tree]: a same-named file there is the user's, so nothing in it may be touched. A record
     * without a folder counts for [tree] only when a finished copy into exactly that folder is on file.
     */
    fun copiedFilesIn(context: Context, id: String, tree: String): Map<String, String>? {
        val recorded = copiedFiles(context, id) ?: return null
        val recordedTree = copiedFilesTree(context, id)
        val mine = if (recordedTree != null) recordedTree == tree else wasCopiedIn(context, id, tree)
        return if (mine) recorded else emptyMap()
    }

    /**
     * The folder and the tree paths Delete with files may remove for [id]: the record's own folder, and only while the
     * app still holds access to it. Null when nothing is known to be Maglev's, so nothing is deleted.
     */
    fun copiesToDelete(context: Context, id: String): Pair<android.net.Uri, List<String>>? {
        val recorded = copiedFiles(context, id) ?: return null
        val treeStr = copiedFilesTree(context, id)
            ?: customUri(context)?.takeIf { wasCopiedIn(context, id, it) }
            ?: return null
        val tree = android.net.Uri.parse(treeStr)
        if (!SafStorageManager.hasPersistedPermission(context, tree)) return null
        return tree to recorded.values.toList()
    }

    /**
     * Records that [rel] is saved (or about to be, right before the rename) at [actualRel] in [tree]. Durable. A record
     * made for another folder is dropped first, so its paths are never read against this one; what it left in the old
     * folder stays there.
     */
    fun recordCopiedFile(context: Context, id: String, rel: String, actualRel: String, tree: String) = synchronized(copiedFilesLock) {
        val p = prefs(context)
        val recordedTree = copiedFilesTree(context, id)
        val same = copiedFiles(context, id) == null || (if (recordedTree != null) recordedTree == tree else wasCopiedIn(context, id, tree))
        val o = if (same) {
            try { org.json.JSONObject(p.getString(KEY_COPIED_FILES + id, null) ?: "{}") } catch (_: Exception) { org.json.JSONObject() }
        } else org.json.JSONObject()
        if (!same || o.optString(rel, "") != actualRel) {
            o.put(rel, actualRel)
            p.edit().putString(KEY_COPIED_FILES + id, o.toString()).putString(KEY_COPIED_FILES_TREE + id, tree).commit()
        }
        Unit
    }

    /** True once a copy of [id] into the user's tree finished, by any version. */
    fun wasCopied(context: Context, id: String): Boolean =
        prefs(context).getStringSet(KEY_COPIED, emptySet())?.any { it.startsWith("$id|") } == true

    /** True once a copy of [id] finished into exactly [tree]. A copy into another folder says nothing about this one. */
    fun wasCopiedIn(context: Context, id: String, tree: String): Boolean =
        prefs(context).getStringSet(KEY_COPIED, emptySet())?.any { it.startsWith("$id|") && it.endsWith("|$tree") } == true

    fun markCopiedPrefix(context: Context, id: String, prefix: String) {
        prefs(context).edit().putString(copiedPrefixKey(id), prefix).apply()
    }

    fun copiedPrefix(context: Context, id: String): String? = prefs(context).getString(copiedPrefixKey(id), null)

    fun markSortFallback(context: Context, id: String) {
        val p = prefs(context)
        val next = HashSet(p.getStringSet(KEY_SORT_FALLBACK, emptySet()) ?: emptySet())
        if (next.add(id)) p.edit().putStringSet(KEY_SORT_FALLBACK, next).apply()
    }

    fun hasSortFallback(context: Context, id: String): Boolean =
        prefs(context).getStringSet(KEY_SORT_FALLBACK, emptySet())?.contains(id) == true

    fun hasAnySortFallback(context: Context): Boolean =
        prefs(context).getStringSet(KEY_SORT_FALLBACK, emptySet())?.isNotEmpty() == true

    /** Forget every marker of a torrent, used when it is deleted. */
    fun clearCopied(context: Context, id: String) {
        val p = prefs(context)
        clearPendingFinal(context, id)
        val ed = p.edit()
        var touched = false
        synchronized(copiedFilesLock) {
            if (p.contains(KEY_COPIED_FILES + id)) { ed.remove(KEY_COPIED_FILES + id); touched = true }
            if (p.contains(KEY_COPIED_FILES_TREE + id)) { ed.remove(KEY_COPIED_FILES_TREE + id); touched = true }
        }
        if (p.contains(copiedUriKey(id))) { ed.remove(copiedUriKey(id)); touched = true }
        if (p.contains(copiedPrefixKey(id))) { ed.remove(copiedPrefixKey(id)); touched = true }
        val next = HashSet(p.getStringSet(KEY_COPIED, emptySet()) ?: emptySet())
        if (next.removeAll { it.startsWith("$id|") }) { ed.putStringSet(KEY_COPIED, next); touched = true }
        val fb = HashSet(p.getStringSet(KEY_SORT_FALLBACK, emptySet()) ?: emptySet())
        if (fb.remove(id)) { ed.putStringSet(KEY_SORT_FALLBACK, fb); touched = true }
        if (touched) ed.apply()
    }
}
