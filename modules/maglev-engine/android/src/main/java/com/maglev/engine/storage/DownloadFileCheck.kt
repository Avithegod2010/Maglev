package com.maglev.engine.storage

import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.DocumentsContract
import java.io.File

/**
 * Looks at the file of a finished link download: is it still where Maglev left it? It only reads; it never creates,
 * moves or deletes anything.
 *
 * The file lives at `folder/name` for the default folder, a direct custom folder, and staging before the copy. Once
 * the copy into a custom folder is done the staged file is freed, and the file is the document the copy created.
 *
 * "Can't look" is its own answer, never "absent": an unmounted volume, an SD card that is out, a revoked folder
 * permission or a folder that is itself gone all read as [Seen.UNKNOWN], so the row keeps what it showed and the
 * storage screens explain the folder problem.
 */
object DownloadFileCheck {
    enum class Seen { PRESENT, ABSENT, UNKNOWN }

    /** Blocking (a content query for a copied file), call from IO. */
    fun look(context: Context, folder: String, name: String, copyUri: String?): Seen {
        if (name.isEmpty()) return Seen.UNKNOWN
        val dir = File(folder)
        if (File(dir, name).isFile) return Seen.PRESENT
        if (copyUri != null) return lookDocument(context, Uri.parse(copyUri))
        return if (folderReadable(dir)) Seen.ABSENT else Seen.UNKNOWN
    }

    /**
     * True when [dir] exists on mounted storage and can be listed, so a file missing from it is really gone.
     * A path outside shared storage (the app's own folder) reports MEDIA_UNKNOWN and is judged by the listing.
     */
    private fun folderReadable(dir: File): Boolean {
        val state = try {
            Environment.getExternalStorageState(dir)
        } catch (_: Exception) {
            Environment.MEDIA_UNKNOWN
        }
        if (state != Environment.MEDIA_MOUNTED && state != Environment.MEDIA_MOUNTED_READ_ONLY &&
            state != Environment.MEDIA_UNKNOWN
        ) return false
        return try {
            dir.isDirectory && dir.list() != null
        } catch (_: SecurityException) {
            false
        }
    }

    /**
     * The document Maglev's copy created in the user's folder. Its folder must still be granted and readable first:
     * the documents provider answers "no such document" for a whole volume that is gone, too.
     */
    private fun lookDocument(context: Context, doc: Uri): Seen {
        val tree = try {
            DocumentsContract.buildTreeDocumentUri(doc.authority, DocumentsContract.getTreeDocumentId(doc))
        } catch (_: Exception) {
            return Seen.UNKNOWN
        }
        if (!SafStorageManager.hasPersistedPermission(context, tree)) return Seen.UNKNOWN
        val root = try {
            DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        } catch (_: Exception) {
            return Seen.UNKNOWN
        }
        if (exists(context, root) != true) return Seen.UNKNOWN
        return when (exists(context, doc)) {
            true -> Seen.PRESENT
            false -> Seen.ABSENT
            null -> Seen.UNKNOWN
        }
    }

    /**
     * True when the provider returns a row for [uri], false when it says there is no such document (a null cursor,
     * no row, FileNotFoundException, or the IllegalArgumentException the external storage provider throws for a
     * path that no longer exists), null when it refused or failed some other way.
     */
    private fun exists(context: Context, uri: Uri): Boolean? = try {
        context.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID), null, null, null)
            ?.use { it.moveToFirst() } ?: false
    } catch (_: java.io.FileNotFoundException) {
        false
    } catch (_: IllegalArgumentException) {
        false
    } catch (_: SecurityException) {
        null
    } catch (_: Exception) {
        null
    }
}
