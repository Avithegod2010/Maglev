package com.maglev.engine.storage

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import androidx.documentfile.provider.DocumentFile
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/** Storage Access Framework helpers: persisted permission, tree to path, copy into a tree. */
object SafStorageManager {
    private val treeLocks = ConcurrentHashMap<String, Any>()
    private fun lockFor(treeUri: Uri): Any = treeLocks.computeIfAbsent(treeUri.toString()) { Any() }

    /** Looks up a child ignoring ASCII/Unicode case so existing `videos` matches `Videos`. */
    private fun findChildIgnoreCase(dir: DocumentFile, name: String): DocumentFile? {
        val children = try { dir.listFiles() } catch (_: Exception) { return dir.findFile(name) }
        var fallback: DocumentFile? = null
        for (child in children) {
            val cname = child.name ?: continue
            if (cname == name) return child
            if (fallback == null && cname.equals(name, ignoreCase = true)) fallback = child
        }
        return fallback
    }

    /** Finds or creates a direct child directory under [treeUri], serialized per tree. */
    private fun findOrCreateSubdir(treeUri: Uri, parent: DocumentFile, name: String): DocumentFile? =
        synchronized(lockFor(treeUri)) {
            val existing = findChildIgnoreCase(parent, name)
            when {
                existing != null && existing.isDirectory && existing.canWrite() -> existing
                existing == null -> parent.createDirectory(name)?.takeIf { it.isDirectory && it.canWrite() }
                else -> null
            }
        }

    fun takePersistablePermission(context: Context, treeUri: Uri): Boolean {
        return try {
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            context.contentResolver.takePersistableUriPermission(treeUri, flags)
            true
        } catch (_: Exception) {
            false
        }
    }

    /** True while the app still holds read and write on [treeUri]. */
    fun hasPersistedPermission(context: Context, treeUri: Uri): Boolean =
        context.contentResolver.persistedUriPermissions.any {
            it.uri == treeUri && it.isReadPermission && it.isWritePermission
        }

    /** `primary:Movies/X` becomes `/storage/emulated/0/Movies/X`. Other volumes map to `/storage/<id>/...`. */
    fun treeToPosixPath(treeUri: Uri): String? {
        return try {
            val docId = DocumentsContract.getTreeDocumentId(treeUri)
            val idx = docId.indexOf(':')
            if (idx < 0) return null
            val volume = docId.substring(0, idx)
            val rel = docId.substring(idx + 1)
            val root = if (volume == "primary") "/storage/emulated/0" else "/storage/$volume"
            if (rel.isEmpty()) root else "$root/$rel"
        } catch (_: Exception) {
            null
        }
    }

    /**
     * The external-storage document for a POSIX path, the reverse of [treeToPosixPath]: `/storage/emulated/0/Download/X`
     * becomes `primary:Download/X`, and `/storage/1234-ABCD/X` (an SD card) becomes `1234-ABCD:X`. Null for a path on no
     * shared volume (app-private folders), which the picker can't open at.
     */
    fun documentUriForPath(path: String): Uri? {
        val clean = path.trimEnd('/')
        val primary = "/storage/emulated/0"
        val docId = when {
            clean == primary -> "primary:"
            clean.startsWith("$primary/") -> "primary:" + clean.removePrefix("$primary/")
            clean.startsWith("/storage/") -> {
                val rest = clean.removePrefix("/storage/")
                val volume = rest.substringBefore('/')
                if (volume.isEmpty() || volume == "emulated" || volume == "self") return null
                "$volume:" + rest.substringAfter('/', "")
            }
            else -> return null
        }
        return try {
            DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", docId)
        } catch (_: Exception) {
            null
        }
    }

    fun displayName(context: Context, treeUri: Uri): String =
        DocumentFile.fromTreeUri(context, treeUri)?.name ?: treeUri.lastPathSegment ?: "Selected folder"

    /** Shown when the picked folder can't be opened at all. The export maps this one to "pick the folder again". */
    const val FOLDER_GONE = "Folder is no longer available"

    /** True when the tree root itself can be read/created under [treeUri]. */
    fun isRootWritable(context: Context, treeUri: Uri): Boolean {
        val root = DocumentFile.fromTreeUri(context, treeUri) ?: return false
        return root.exists() && root.isDirectory && root.canWrite()
    }

    /** True when [name] is absent (can be created on demand) or is a writable directory under [treeUri]. */
    fun isTypeFolderUsable(context: Context, treeUri: Uri, name: String): Boolean {
        val root = DocumentFile.fromTreeUri(context, treeUri) ?: return true
        if (!root.exists() || !root.isDirectory || !root.canWrite()) return true
        val existing = findChildIgnoreCase(root, name) ?: return true
        return existing.isDirectory && existing.canWrite()
    }

    /**
     * Copies [source] into the tree at [relativePath] (segments separated by `/`).
     * Skips files that already exist with the same size unless [replace] is set. Blocking, call from IO.
     * Returns null on success (or when the target exists with the source size) and a plain-English error otherwise.
     * A missing source is a failure.
     */
    fun copyFileIntoTree(context: Context, treeUri: Uri, relativePath: String, source: File, replace: Boolean = false): String? {
        if (!source.exists()) return "Missing file: $relativePath"
        val root = DocumentFile.fromTreeUri(context, treeUri) ?: return FOLDER_GONE
        val parts = relativePath.split('/').filter { it.isNotEmpty() }
        if (parts.isEmpty()) return null
        var dir: DocumentFile = root
        for (seg in parts.dropLast(1)) {
            dir = findOrCreateSubdir(treeUri, dir, seg) ?: return "Could not create folder $seg"
        }
        val name = parts.last()
        val existing = findChildIgnoreCase(dir, name)
        if (!replace && existing != null && sameBytes(context, existing, source)) return null
        return placeCopy(context, dir, name, source, replaceExisting = true, pendingKey = null).error
    }

    /** What [copyTorrentFileIntoTree] did. [writtenRel] is the path in the tree the file now has. */
    data class FileCopy(val error: String?, val writtenRel: String?)

    /**
     * Copies one torrent file into the tree at [relativePath] and never replaces a file Maglev didn't write. [earlier]
     * is the tree path an earlier run of this same copy recorded for this file: only that file may be skipped (same
     * size) or replaced (a copy that was cut short). Anything else at the target, a file of the user's or a folder,
     * stays untouched and the copy gets a free name (`Movie (1).mkv`). [record] is told the path about to be written,
     * before the rename, so a copy killed right after it is still recognised as Maglev's own. Blocking, call from IO.
     */
    fun copyTorrentFileIntoTree(
        context: Context,
        treeUri: Uri,
        relativePath: String,
        source: File,
        earlier: String?,
        record: (String) -> Unit,
    ): FileCopy {
        if (!source.exists()) return FileCopy("Missing file: $relativePath", null)
        val root = DocumentFile.fromTreeUri(context, treeUri) ?: return FileCopy(FOLDER_GONE, null)
        val parts = relativePath.split('/').filter { it.isNotEmpty() }
        if (parts.isEmpty()) return FileCopy(null, null)
        var dir: DocumentFile = root
        val dirNames = ArrayList<String>()
        for (seg in parts.dropLast(1)) {
            dir = findOrCreateSubdir(treeUri, dir, seg) ?: return FileCopy("Could not create folder $seg", null)
            dirNames.add(dir.name ?: seg)
        }
        val dirRel = dirNames.joinToString("/")
        fun relOf(n: String) = if (dirRel.isEmpty()) n else "$dirRel/$n"
        val ownName = earlier
            ?.takeIf { it.substringBeforeLast('/', "").equals(dirRel, ignoreCase = true) }
            ?.substringAfterLast('/')
        val own = ownName?.let { findChildIgnoreCase(dir, it) }?.takeIf { it.isFile }
        if (own != null && sameBytes(context, own, source)) {
            return FileCopy(null, relOf(own.name ?: parts.last()))
        }
        // A file already there with the very same bytes (read in before the download, or put there by the user) needs
        // no second copy. Equal size alone proves nothing, so a different file keeps its name and this one gets a free name.
        val sameName = findChildIgnoreCase(dir, parts.last())?.takeIf { it.isFile && it.name != own?.name }
        if (sameName != null && sameBytes(context, sameName, source)) {
            return FileCopy(null, relOf(sameName.name ?: parts.last()))
        }
        val out = placeCopy(
            context, dir, parts.last(), source, replaceExisting = false, pendingKey = null,
            ownName = own?.let { it.name ?: parts.last() },
            onTarget = { record(relOf(it)) },
        )
        return if (out.error != null) FileCopy(out.error, null) else FileCopy(null, relOf(out.name ?: parts.last()))
    }

    /** What [copyNewFileIntoTree] did. [error] is null on success; [uri] and [name] name the document it created. */
    data class CopyOutcome(
        val error: String?,
        val uri: Uri?,
        val name: String?,
        val fellBackToRoot: Boolean = false,
        val resolvedSubfolder: String? = null,
    )

    /** Resolves `<tree>/<subfolder>` when writable, or returns `"" to true` (fall back to tree root) if blocked. */
    fun prepareSubfolderInTree(context: Context, treeUri: Uri, subfolder: String?): Pair<String, Boolean> {
        val clean = subfolder?.trim() ?: ""
        if (clean.isEmpty()) return "" to false
        val root = DocumentFile.fromTreeUri(context, treeUri) ?: return "" to false
        if (!root.exists() || !root.isDirectory || !root.canWrite()) return "" to false
        val dir = findOrCreateSubdir(treeUri, root, clean)
        return if (dir != null) ((dir.name ?: clean) to false) else ("" to true)
    }

    /**
     * Copies [source] into `<tree>/<subfolder>` when usable, or the root of the tree otherwise if that subfolder is
     * missing/blocked. Never falls back on write errors inside a usable subfolder so storage-full and transient errors
     * surface directly.
     */
    fun copyNewFileIntoTree(
        context: Context,
        treeUri: Uri,
        name: String,
        source: File,
        pendingKey: String? = null,
        subfolder: String? = null,
    ): CopyOutcome {
        if (!source.exists()) return CopyOutcome("Missing file: $name", null, null)
        val root = DocumentFile.fromTreeUri(context, treeUri) ?: return CopyOutcome(FOLDER_GONE, null, null)
        val cleanSub = subfolder?.trim().orEmpty()
        var fellBack = false
        var actualSub: String? = null
        var dir: DocumentFile = root
        if (cleanSub.isNotEmpty()) {
            val resolvedSub = findOrCreateSubdir(treeUri, root, cleanSub)
            if (resolvedSub != null) {
                dir = resolvedSub
                actualSub = resolvedSub.name ?: cleanSub
            } else {
                fellBack = true
            }
        }
        if (pendingKey != null) {
            // The earlier run renamed its verified temp and died before it was marked copied: the file is ours.
            val pending = StorageManager.pendingFinal(context, pendingKey)
            if (pending != null) {
                val doneSub = dir.findFile(pending)
                val doneRoot = if (doneSub == null && dir != root) root.findFile(pending) else null
                val done = doneSub ?: doneRoot
                if (done != null && done.isFile && done.length() == source.length()) {
                    return CopyOutcome(null, done.uri, done.name ?: pending, fellBack || doneRoot != null, if (doneRoot != null) null else actualSub)
                }
                StorageManager.clearPendingFinal(context, pendingKey)
            }
        }
        val first = placeCopy(context, dir, name, source, replaceExisting = false, pendingKey = pendingKey)
        return first.copy(fellBackToRoot = fellBack, resolvedSubfolder = actualSub)
    }

    /** True when the provider lets Maglev rename the document at [uri] (some SD cards and cloud providers don't). */
    private fun renameSupported(context: Context, uri: Uri): Boolean = try {
        context.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_FLAGS), null, null, null)?.use { c ->
            c.moveToFirst() && (c.getInt(0) and DocumentsContract.Document.FLAG_SUPPORTS_RENAME) != 0
        } ?: false
    } catch (_: Exception) {
        false
    }

    /** Streams [source] into the document at [uri] and returns null when the written size matches. */
    private fun writeVerified(context: Context, doc: DocumentFile, source: File, label: String): String? {
        return try {
            context.contentResolver.openOutputStream(doc.uri, "wt")?.use { out ->
                source.inputStream().use { it.copyTo(out, 256 * 1024) }
                out.flush()
            } ?: return "Couldn't write $label in your folder."
            if (doc.length() != source.length()) "Copy of $label didn't finish. Maglev will try again." else null
        } catch (e: Exception) {
            e.message ?: "Copy failed for $label"
        }
    }

    /** The old direct write: create [name] and fill it. Used when the provider can't rename. Deletes only what it made. */
    private fun writeDirect(context: Context, dir: DocumentFile, name: String, source: File): CopyOutcome {
        val target = dir.createFile(mimeFor(name), name) ?: return CopyOutcome("Couldn't create $name in your folder.", null, null)
        val err = writeVerified(context, target, source, name)
        if (err != null) {
            try { target.delete() } catch (_: Exception) {}
            return CopyOutcome(err, null, null)
        }
        return CopyOutcome(null, target.uri, target.name ?: name)
    }

    /**
     * Shared copy: temp document, verify, rename. [replaceExisting] replaces a file of the same name right before
     * the rename; otherwise a free name is chosen. An existing folder with the target name is never touched.
     * A temp that held a verified full copy is deleted only after the final name holds the same bytes.
     */
    private fun placeCopy(
        context: Context,
        dir: DocumentFile,
        name: String,
        source: File,
        replaceExisting: Boolean,
        pendingKey: String?,
        ownName: String? = null,
        onTarget: ((String) -> Unit)? = null,
    ): CopyOutcome {
        // [ownName] is Maglev's own earlier copy of this file: the one existing file that may be replaced.
        fun targetName(): String = when {
            replaceExisting -> name
            ownName != null -> ownName
            else -> FreeName.pick(name) { dir.findFile(it) != null }
        }
        // Removes the old file of the same name, never a folder.
        fun clearTarget(target: String): String? {
            if (!replaceExisting && ownName == null) return null
            val old = dir.findFile(target) ?: return null
            if (!old.isFile) return "A folder named $target is in the way. Rename or remove it, then Maglev will try again."
            return if (try { old.delete() } catch (_: Exception) { false }) null else "Couldn't replace $target in your folder."
        }

        val first = targetName()
        if (replaceExisting) {
            val blocker = dir.findFile(first)
            if (blocker != null && !blocker.isFile) return CopyOutcome(
                "A folder named $first is in the way. Rename or remove it, then Maglev will try again.", null, null,
            )
        }
        val tag = java.util.UUID.randomUUID().toString().take(8)
        val tmp = dir.createFile(mimeFor(first), SafCopyTemp.tempName(first, tag))
            ?: return CopyOutcome("Couldn't create $first in your folder.", null, null)
        val tmpKey = tmp.uri.toString()
        StorageManager.recordTemp(context, tmpKey)

        if (!renameSupported(context, tmp.uri)) {
            removeTemp(context, tmpKey)
            return synchronized(lockFor(dir.uri)) {
                onTarget?.invoke(first)
                clearTarget(first)?.let { return CopyOutcome(it, null, null) }
                writeDirect(context, dir, first, source)
            }
        }

        val err = writeVerified(context, tmp, source, first)
        if (err != null) {
            removeTemp(context, tmpKey)
            return CopyOutcome(err, null, null)
        }

        // Name choice, clearing the old file and the rename run under one lock per folder, so two copies that finish
        // with the same name cannot pick the same free name or delete the file the other just placed. The byte copy
        // above stays outside it.
        return synchronized(lockFor(dir.uri)) {
            // The temp now holds every byte. From here it is deleted only once the final name holds them too.
            val target = targetName()
            if (pendingKey != null) StorageManager.markPendingFinal(context, pendingKey, target)
            onTarget?.invoke(target)
            clearTarget(target)?.let {
                // The old file is still there, so nothing was lost; the source also stays until a copy succeeds.
                removeTemp(context, tmpKey)
                return CopyOutcome(it, null, null)
            }
            val renamed = try { DocumentsContract.renameDocument(context.contentResolver, tmp.uri, target) } catch (_: Exception) { null }
            if (renamed != null) {
                StorageManager.forgetTemp(context, tmpKey)
                return CopyOutcome(null, renamed, DocumentFile.fromSingleUri(context, renamed)?.name ?: target)
            }
            // A provider can fail the call after doing the rename: the temp then already has its final name.
            val now = DocumentFile.fromSingleUri(context, tmp.uri)
            if (now?.name != null && !SafCopyTemp.isTempName(now.name)) {
                StorageManager.forgetTemp(context, tmpKey)
                return CopyOutcome(null, now.uri, now.name)
            }
            val direct = writeDirect(context, dir, target, source)
            if (direct.error == null) {
                removeTemp(context, tmpKey)
                return direct
            }
            // Neither the rename nor a direct write worked. The verified temp stays so the bytes are not lost, and it is
            // taken off the startup cleanup record so nothing deletes it behind the user's back.
            StorageManager.forgetTemp(context, tmpKey)
            return CopyOutcome("Couldn't finish saving $target in your folder. The copy is kept as ${tmp.name}.", null, null)
        }
    }

    /**
     * Deletes the temp document Maglev recorded at [uriStr], but only while it still carries the temp marker, so a
     * provider that keeps the same URI across a rename can't lose a finished file. True when nothing is left to do.
     */
    private fun removeTemp(context: Context, uriStr: String): Boolean {
        val uri = Uri.parse(uriStr)
        val doc = try { DocumentFile.fromSingleUri(context, uri) } catch (_: Exception) { null }
        val name = try { doc?.name } catch (_: Exception) { null }
        val gone = when {
            doc == null || name == null -> true // no such document any more
            !SafCopyTemp.isTempName(name) -> true // renamed into a real file: leave it
            else -> deleteDocument(context, uri)
        }
        if (gone) StorageManager.forgetTemp(context, uriStr)
        return gone
    }

    /**
     * Removes temp documents an earlier run recorded and never finished. [recorded] is a snapshot taken before any
     * copy of this run started, so a copy in progress is never in it. Only recorded URIs are touched, never a name
     * match. Blocking, call from IO. Returns how many leftovers were removed.
     */
    fun sweepRecordedTemps(context: Context, recorded: Set<String>): Int {
        var removed = 0
        for (uriStr in recorded) {
            val before = DocumentFile.fromSingleUri(context, Uri.parse(uriStr))?.name
            if (removeTemp(context, uriStr) && SafCopyTemp.isTempName(before)) removed++
        }
        return removed
    }

    /** Deletes one document by its URI. True when it is gone (a missing document counts). */
    fun deleteDocument(context: Context, uri: Uri): Boolean = try {
        DocumentsContract.deleteDocument(context.contentResolver, uri)
    } catch (_: java.io.FileNotFoundException) {
        true
    } catch (_: Exception) {
        false
    }

    /** True when the tree holds a file at [relativePath] with the same bytes as [source]. Blocking, call from IO. */
    fun copyMatches(context: Context, treeUri: Uri, relativePath: String, source: File): Boolean {
        val doc = try { findInTree(context, treeUri, relativePath) } catch (_: Exception) { null } ?: return false
        return sameBytes(context, doc, source)
    }

    /**
     * True when [doc] and [source] are the same size and hash the same (SHA-256 of each, read through the provider).
     * An empty file or one that can't be read is never "the same": the caller then copies or keeps both.
     */
    fun sameBytes(context: Context, doc: DocumentFile, source: File): Boolean {
        if (!doc.isFile || !source.isFile) return false
        val len = source.length()
        if (len <= 0L || doc.length() != len) return false
        return try {
            val theirs = context.contentResolver.openInputStream(doc.uri)?.use { sha256(it) } ?: return false
            val ours = source.inputStream().use { sha256(it) }
            theirs.contentEquals(ours)
        } catch (_: Exception) {
            false
        }
    }

    private fun sha256(input: java.io.InputStream): ByteArray {
        val md = java.security.MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(256 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            md.update(buf, 0, n)
        }
        return md.digest()
    }

    /**
     * Reads the file at [relativePath] in the tree into [dest] through the provider, so the engine's own check can use
     * it. Writes a temp name and renames, so a cut-off read never leaves a half file under the real name. Never
     * overwrites: an existing [dest] or a tree file longer than [maxLength] is left alone. True when [dest] now holds it.
     */
    fun readIntoStaging(context: Context, treeUri: Uri, relativePath: String, dest: File, maxLength: Long): Boolean {
        if (dest.exists()) return false
        val doc = try { findInTree(context, treeUri, relativePath) } catch (_: Exception) { null } ?: return false
        if (!doc.isFile || doc.length() <= 0L || doc.length() > maxLength) return false
        val tmp = File(dest.parentFile, dest.name + ".maglev-read")
        return try {
            dest.parentFile?.mkdirs()
            context.contentResolver.openInputStream(doc.uri)?.use { input ->
                tmp.outputStream().use { input.copyTo(it, 256 * 1024) }
            } ?: return false
            if (tmp.length() == doc.length() && tmp.renameTo(dest)) true else { tmp.delete(); false }
        } catch (_: Exception) {
            tmp.delete()
            false
        }
    }

    /** Finds a document in the tree by relative path (case-insensitively on folder/file names), or null. */
    fun findInTree(context: Context, treeUri: Uri, relativePath: String): DocumentFile? {
        var cur: DocumentFile = DocumentFile.fromTreeUri(context, treeUri) ?: return null
        for (seg in relativePath.split('/').filter { it.isNotEmpty() }) {
            cur = findChildIgnoreCase(cur, seg) ?: return null
        }
        return cur
    }

    /**
     * Deletes the document at [relativePath] in the tree, then each parent folder it leaves empty.
     * True when nothing is left at that path (a missing document counts). Blocking, call from IO.
     */
    fun deleteFromTree(context: Context, treeUri: Uri, relativePath: String): Boolean {
        val doc = findInTree(context, treeUri, relativePath) ?: return true
        val deleted = try { doc.delete() } catch (_: Exception) { false }
        if (!deleted) return false
        var parent = relativePath.trimEnd('/').substringBeforeLast('/', "")
        while (parent.isNotEmpty()) {
            val dir = findInTree(context, treeUri, parent) ?: break
            val empty = try { dir.isDirectory && dir.listFiles().isEmpty() } catch (_: Exception) { false }
            if (!empty || !dir.delete()) break
            parent = parent.substringBeforeLast('/', "")
        }
        return true
    }

    fun mimeFor(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        return android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
    }
}
