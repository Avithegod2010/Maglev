package com.maglev.engine.storage

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import java.io.File

/**
 * The document-provider side of taking over another app's files. Android 11 and later let Maglev see such a file by
 * path but not open it; through a folder the person allowed in Android's picker, the provider opens and deletes it in
 * its own process. The copy, the checks and the rename happen in the engine; this only opens and deletes.
 */
object Takeover {
    /** True when the folder behind [treeUri] is [path] or holds it. */
    fun covers(treeUri: Uri, path: String): Boolean {
        val root = SafStorageManager.treeToPosixPath(treeUri)?.trimEnd('/') ?: return false
        val p = path.trimEnd('/')
        return p == root || p.startsWith("$root/")
    }

    /** A folder Maglev may read and write that holds [path] (a folder picked in Settings or an earlier Continue), or null. */
    fun grantFor(context: Context, path: String): Uri? =
        context.contentResolver.persistedUriPermissions
            .filter { it.isReadPermission && it.isWritePermission && covers(it.uri, path) }
            .map { it.uri }
            .firstOrNull()

    /**
     * Where the picker opens: the default download folder when [path] is inside it, so one grant covers every later
     * case there and no picker is needed again; otherwise the torrent's own folder.
     */
    fun pickAt(defaultDir: File, path: String): String {
        val root = defaultDir.absolutePath.trimEnd('/')
        return if (path == root || path.startsWith("$root/")) root else path
    }

    /** The document for [path] inside the allowed folder [treeUri]. */
    private fun documentIn(treeUri: Uri, path: String): Uri? {
        val single = SafStorageManager.documentUriForPath(path) ?: return null
        return try {
            DocumentsContract.buildDocumentUriUsingTree(treeUri, DocumentsContract.getDocumentId(single))
        } catch (_: Exception) {
            null
        }
    }

    /**
     * What the engine calls during a take-over, on the same thread as the native call. [open] hands over a read-only
     * descriptor the engine then owns; [delete] removes the original once its copy is complete and checked.
     * A null [treeUri] (the grant is gone) opens and deletes nothing, so the engine stops with "No access".
     */
    class Io(private val context: Context, private val treeUri: Uri?) {
        fun open(path: String): Int {
            val tree = treeUri ?: return -1
            val uri = documentIn(tree, path) ?: return -1
            return try {
                context.contentResolver.openFileDescriptor(uri, "r")?.detachFd() ?: -1
            } catch (_: Exception) {
                -1
            }
        }

        fun delete(path: String): Boolean {
            val tree = treeUri ?: return false
            val uri = documentIn(tree, path) ?: return false
            return try {
                DocumentsContract.deleteDocument(context.contentResolver, uri)
            } catch (_: java.io.FileNotFoundException) {
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    /**
     * Replace for another app's files that matched nothing: they are deleted through the allowed folder first, because
     * the engine can't delete them by path. Maglev's own files are left for the engine. False when one couldn't go.
     */
    fun deleteForeign(context: Context, paths: List<String>): Boolean {
        for (p in paths) {
            val f = File(p)
            if (!f.exists() || canWrite(f)) continue
            val tree = grantFor(context, p) ?: return false
            if (!Io(context, tree).delete(p)) return false
        }
        return true
    }

    /** The engine's own test: open for writing without creating or cutting the file. */
    private fun canWrite(f: File): Boolean = try {
        java.io.FileOutputStream(f, true).close()
        true
    } catch (_: Exception) {
        false
    }
}
