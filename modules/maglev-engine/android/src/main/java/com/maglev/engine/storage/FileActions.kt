package com.maglev.engine.storage

import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import androidx.core.content.FileProvider
import java.io.File

/** Open, share and reveal files through FileProvider (POSIX paths) or document URIs (SAF). */
object FileActions {
    private const val EXTERNAL_DOCS = "com.android.externalstorage.documents"

    fun authority(context: Context) = context.packageName + ".maglev.fileprovider"

    /** Resolves a content URI for a torrent file (or candidate SAF relative paths), or null. */
    private fun resolveUri(context: Context, outputFolder: String, relPath: String, altSafPath: String? = null, treeExact: Boolean = false, treeUri: String? = null): Uri? {
        val f = File(outputFolder, relPath)
        if (f.exists()) {
            return try {
                FileProvider.getUriForFile(context, authority(context), f)
            } catch (_: IllegalArgumentException) {
                null
            }
        }
        // [treeUri] is the folder a copy was saved in, which may not be the one picked now.
        val tree = treeUri ?: StorageManager.customUri(context) ?: return null
        val parsed = Uri.parse(tree)
        if (!altSafPath.isNullOrEmpty()) {
            SafStorageManager.findInTree(context, parsed, altSafPath)?.uri?.let { return it }
        }
        // [treeExact]: Maglev recorded where it saved this file, so a file of the same name elsewhere is not it.
        if (treeExact) return null
        return SafStorageManager.findInTree(context, parsed, relPath)?.uri
    }

    /** What [open] did. */
    sealed class OpenResult {
        object Opened : OpenResult()
        /** The file is fine but no installed app handles its type. */
        object NoApp : OpenResult()
        /** The file is missing or access was refused; [message] is plain English. */
        data class Failed(val message: String) : OpenResult()
    }

    fun open(context: Context, outputFolder: String, relPath: String, altSafPath: String? = null, treeExact: Boolean = false, treeUri: String? = null): OpenResult {
        val uri = resolveUri(context, outputFolder, relPath, altSafPath, treeExact, treeUri) ?: return OpenResult.Failed("File not found")
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, SafStorageManager.mimeFor(relPath))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            context.startActivity(intent)
            OpenResult.Opened
        } catch (_: ActivityNotFoundException) {
            OpenResult.NoApp
        } catch (e: SecurityException) {
            OpenResult.Failed(e.message ?: "Access denied")
        }
    }

    /** Opens a document by its URI (the copy Maglev made in the user's folder). */
    fun openUri(context: Context, uri: Uri, name: String): OpenResult {
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, SafStorageManager.mimeFor(name))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            context.startActivity(intent)
            OpenResult.Opened
        } catch (_: ActivityNotFoundException) {
            OpenResult.NoApp
        } catch (e: SecurityException) {
            OpenResult.Failed(e.message ?: "Access denied")
        }
    }

    /** Returns null on success or a plain-English error. */
    fun openFile(context: Context, outputFolder: String, relPath: String, altSafPath: String? = null, treeExact: Boolean = false, treeUri: String? = null): String? =
        when (val r = open(context, outputFolder, relPath, altSafPath, treeExact, treeUri)) {
            OpenResult.Opened -> null
            OpenResult.NoApp -> "No app can open this file"
            is OpenResult.Failed -> r.message
        }

    fun shareFile(context: Context, outputFolder: String, relPath: String, altSafPath: String? = null, treeExact: Boolean = false, treeUri: String? = null): String? {
        val uri = resolveUri(context, outputFolder, relPath, altSafPath, treeExact, treeUri) ?: return "File not found"
        val send = Intent(Intent.ACTION_SEND)
            .setType(SafStorageManager.mimeFor(relPath))
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val chooser = Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return start(context, chooser, "Sharing is not available")
    }

    /** Shares a document by its URI (the copy Maglev made in the user's folder). Null on success, else a plain message. */
    fun shareUri(context: Context, uri: Uri, name: String): String? {
        val send = Intent(Intent.ACTION_SEND)
            .setType(SafStorageManager.mimeFor(name))
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val chooser = Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return start(context, chooser, "Sharing is not available")
    }

    /** Shares a file at a POSIX path the FileProvider covers. Returns null on success or a plain-English error. */
    fun shareLocalFile(context: Context, file: File, mime: String): String? {
        val uri = try {
            FileProvider.getUriForFile(context, authority(context), file)
        } catch (_: IllegalArgumentException) {
            return "Sharing is not available for this folder"
        }
        val send = Intent(Intent.ACTION_SEND)
            .setType(mime)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val chooser = Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return start(context, chooser, "Sharing is not available")
    }

    /**
     * Opens the folder. Tries ACTION_VIEW on the folder's document URI (the system Files app and most file
     * managers open it), then the system Downloads list. Returns null on success, else a plain message.
     */
    fun openFolder(context: Context, outputFolder: String): String? {
        val docUri = folderDocumentUri(context, outputFolder)
        if (docUri != null) {
            val view = Intent(Intent.ACTION_VIEW)
                .setDataAndType(docUri, DocumentsContract.Document.MIME_TYPE_DIR)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (start(context, view, "") == null) return null
            // Not ACTION_OPEN_DOCUMENT_TREE: that is a "grant access to this folder" picker, not a file browser.
        }
        val fallback = Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return if (start(context, fallback, "") == null) null else "No file manager could open this folder"
    }

    private fun folderDocumentUri(context: Context, outputFolder: String): Uri? {
        val tree = StorageManager.customUri(context)
        if (tree != null && StorageManager.isStagingPath(context, outputFolder)) {
            val t = Uri.parse(tree)
            return DocumentsContract.buildDocumentUriUsingTree(t, DocumentsContract.getTreeDocumentId(t))
        }
        val prefix = "/storage/emulated/0/"
        if (outputFolder.startsWith(prefix)) {
            val rel = outputFolder.removePrefix(prefix).trimEnd('/')
            return DocumentsContract.buildDocumentUri(EXTERNAL_DOCS, "primary:$rel")
        }
        return null
    }

    private fun start(context: Context, intent: Intent, notFound: String): String? {
        return try {
            context.startActivity(intent)
            null
        } catch (_: ActivityNotFoundException) {
            notFound
        } catch (e: SecurityException) {
            e.message ?: "Access denied"
        }
    }
}
