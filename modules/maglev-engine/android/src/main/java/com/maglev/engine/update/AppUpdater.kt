package com.maglev.engine.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import com.maglev.engine.EngineHost
import com.maglev.engine.util.Json
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask

/**
 * In-app updater.
 * Downloads one APK from GitHub's release servers, verifies it, and hands it to PackageInstaller.
 * It uses its own HttpURLConnection, so nothing appears in Transfers.
 * Every entry point refuses with MANAGED when another app owns updates.
 *
 * What a download and an install expect (size, versionCode, how the release was found) comes from the offer the
 * picker remembered for that SHA-256 ([UpdateStore.offerFor]), not from the caller.
 */
object AppUpdater {
    /**
     * Where a download may start and every hop of a redirect must stay: https on github.com or on a host under
     * githubusercontent.com. GitHub moves release files between several of those hosts (objects, release-assets and
     * whatever comes next), so a fixed list would strand every phone the day it changes. The host is not what we trust:
     * the signed manifest, the SHA-256 and the APK's signing certificate are.
     */
    private const val GITHUB_HOST = "github.com"
    private const val GITHUB_CONTENT_SUFFIX = ".githubusercontent.com"
    private const val PACKAGE = "com.maglev"
    /** GitHub refuses release files of 2 GiB or more; no update can be larger. There is no lower fixed cap. */
    private const val MAX_BYTES = 2048L * 1024 * 1024
    /** Room for the APK, the session's copy of it, and the installed app. */
    private const val SPACE_FACTOR = 2.5
    private const val MAX_REDIRECTS = 5
    private const val READ_TIMEOUT_MS = 60_000
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val PROGRESS_EVERY_MS = 250L
    private const val PREFS = "maglev_update"
    private const val KEY_INSTALLING = "installing_version"

    /** Set by MaglevEngineModule on activity foreground and background. */
    @Volatile
    var inForeground: Boolean = false

    @Volatile
    private var cancelled = false
    private val lock = Any()
    private var inflight: FutureTask<Map<String, Any?>>? = null
    private var inflightSha: String? = null

    private class UpdateException(val code: String, message: String, val reason: String? = null) : Exception(message)

    private const val INVALID = "This update didn't pass Maglev's checks, so it wasn't installed."

    /**
     * What `verify` holds the file to. [size] and [versionCode] are 0 when unknown (an unsigned offer); [signed] says
     * the SHA-256 and size come from a signed manifest, so a refusal after they match is about the release, not the
     * download, and may be remembered as "can't install here". [base] is the base code the offer's tag stands for
     * (unsigned offers), 0 when unknown: the APK inside must be that release, not another one served at its address.
     */
    class Expect(val sha256: String, val size: Long = 0L, val versionCode: Long = 0L, val signed: Boolean = false, val base: Long = 0L)

    /** Null when every check passes. [lasting]: the refusal will not change on this phone until Maglev is updated. */
    class Refusal(val reason: String, val lasting: Boolean)

    private fun expectFor(context: Context, sha256: String): Expect {
        val o = UpdateStore.offerFor(context, sha256)
        if (o == null) return Expect(sha256)
        val signed = o.mode == UpdatePicker.MODE_SIGNED
        return Expect(sha256, o.size, if (signed) o.versionCode else 0L, signed, if (signed) 0L else o.versionCode / 10)
    }

    /** https on GitHub's own hosts (see [GITHUB_HOST]), on the default port, nothing else. */
    fun isAllowedUrl(url: String): Boolean {
        val u = try { URL(url) } catch (e: Exception) { return false }
        if (u.protocol != "https" || (u.port != -1 && u.port != 443)) return false
        val host = u.host.lowercase()
        return host == GITHUB_HOST || host.endsWith(GITHUB_CONTENT_SUFFIX)
    }

    private fun updatesDir(context: Context): File = File(context.cacheDir, "updates").also { it.mkdirs() }

    private fun failure(code: String, message: String): Map<String, Any?> = Json.failure(code, message)

    private fun managed(context: Context): Map<String, Any?>? =
        if (InstallSource.managedBy(context) != null) failure("MANAGED", "Another app updates Maglev.") else null

    // region download

    fun cancelDownload() {
        cancelled = true
    }

    /**
     * Blocking. Call off the main thread. The app's own updater and the background check both come here, and only one
     * thread writes the file: a second call for the same release joins the running one, and a call for another release
     * waits for it to end first.
     */
    fun download(context: Context, url: String, sha256: String, size: Long, requireVpn: Boolean = false): Map<String, Any?> {
        managed(context)?.let { return it }
        // A copy signed with another key can never install a release, so it never downloads one.
        if (ReleaseSigner.isForeign(context)) return failure("FOREIGN_BUILD", "This copy of Maglev was built by someone else, so it can't update itself.")
        // VPN only (Settings > Network) also covers a download the user started by hand.
        if (requireVpn && network(context)["vpn"] != true) return failure("BLOCKED", "Your network settings block this download right now.")
        if (!isAllowedUrl(url)) return failure("UPDATE_INVALID", INVALID).plus("reason" to "unexpected address").also {
            Log.w("AppUpdater", "refused: unexpected address")
            UpdateAudit.record(context, "system", "verify", "downloading", "refused", "unexpected address")
        }
        if (!Regex("^[0-9a-fA-F]{64}$").matches(sha256)) return failure("UPDATE_INVALID", INVALID)
        val want = sha256.lowercase()
        // A signed offer's size is the manifest's; the caller's number is only used when nothing better is known.
        val expect = expectFor(context, want).let { if (it.size > 0) it else Expect(want, size.coerceAtLeast(0L), it.versionCode, it.signed, it.base) }
        var task: FutureTask<Map<String, Any?>>? = null
        var mine = false
        while (true) {
            var other: FutureTask<Map<String, Any?>>? = null
            synchronized(lock) {
                val cur = inflight
                if (cur != null && !cur.isDone && inflightSha == want) {
                    task = cur
                    mine = false
                } else if (cur != null && !cur.isDone) {
                    other = cur
                } else {
                    cancelled = false
                    task = FutureTask { runDownload(context.applicationContext, url, expect) }
                    inflight = task
                    inflightSha = want
                    mine = true
                }
            }
            val wait = other ?: break
            try { wait.get() } catch (e: Exception) { /* its caller reports it */ }
        }
        val run = task ?: return failure("NETWORK", "Couldn't download the update.")
        if (mine) run.run()
        return try {
            run.get()
        } catch (e: ExecutionException) {
            failure("NETWORK", "Couldn't download the update.")
        }
    }

    private fun runDownload(context: Context, url: String, expect: Expect): Map<String, Any?> {
        val sha256 = expect.sha256
        val dir = updatesDir(context)
        val part = File(dir, "$sha256.apk.part")
        val done = File(dir, "$sha256.apk")
        try {
            if (done.exists()) {
                if (verify(context, done, expect) == null) return mapOf("ok" to true, "path" to done.absolutePath)
                done.delete()
            }
            if (expect.size > MAX_BYTES) throw UpdateException("UPDATE_INVALID", INVALID, "too large")
            if (part.length() > MAX_BYTES || (expect.size > 0 && part.length() > expect.size)) part.delete()
            if (expect.size > 0 && freeBytes(context, dir) < (expect.size * SPACE_FACTOR).toLong() - part.length()) {
                throw UpdateException("STORAGE_FULL", "There isn't enough space to download the update.")
            }
            fetch(url, part, expect.size)
            if (done.exists()) done.delete()
            if (!part.renameTo(done)) throw UpdateException("STORAGE_FULL", "Couldn't save the update.")
            etagFile(part).delete()
            val bad = verify(context, done, expect)
            if (bad != null) {
                done.delete()
                // The signed bytes arrived and this phone can't take them: remembered, so it isn't fetched again daily.
                if (bad.lasting && expect.signed && expect.versionCode > 0) {
                    UpdateStore.rememberCantInstall(context, expect.versionCode, bad.reason)
                    throw UpdateException("CANT_INSTALL_HERE", "This update can't install on this phone.", bad.reason)
                }
                throw UpdateException("UPDATE_INVALID", INVALID, bad.reason)
            }
            return mapOf("ok" to true, "path" to done.absolutePath)
        } catch (e: UpdateException) {
            // A file that failed its checks isn't fetched again by the background job for a day.
            if (e.code == "UPDATE_INVALID") UpdateStore.rememberRefused(context, sha256)
            if (e.code == "UPDATE_INVALID" || e.code == "CANT_INSTALL_HERE") {
                part.delete()
                etagFile(part).delete()
                done.delete()
            }
            // Without the reason a report can't say why a file was turned away (verify's and the download's own checks).
            if (e.reason != null) {
                Log.w("AppUpdater", "refused: ${e.reason}")
                UpdateAudit.record(context, "system", "verify", "downloading", "refused", e.reason)
            }
            val failed = failure(e.code, e.message ?: "Couldn't download the update.")
            return if (e.reason != null) failed.plus("reason" to e.reason) else failed
        } catch (e: IOException) {
            return ioFailure(e)
        } catch (e: Exception) {
            return failure("NETWORK", "Couldn't download the update.")
        }
    }

    /** Bytes Android can give this folder: StorageManager.getAllocatableBytes on API 26+, which counts cache it may clear. */
    private fun freeBytes(context: Context, dir: File): Long {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val sm = context.getSystemService(Context.STORAGE_SERVICE) as android.os.storage.StorageManager
                return sm.getAllocatableBytes(sm.getUuidForPath(dir))
            } catch (e: Exception) {
                // Fall back to what the file system says.
            }
        }
        return dir.usableSpace
    }

    /** The ETag of the response a `.part` file came from, so a resume asks for the same bytes (If-Range). */
    private fun etagFile(part: File) = File(part.parentFile, part.name + ".etag")

    /** Deletes a release's files, unless that release is downloading right now. */
    fun deleteRelease(context: Context, sha256: String) {
        val sha = sha256.lowercase()
        synchronized(lock) { if (inflight?.isDone == false && inflightSha == sha) return }
        val dir = updatesDir(context)
        File(dir, "$sha.apk").delete()
        File(dir, "$sha.apk.part").delete()
        File(dir, "$sha.apk.part.etag").delete()
    }

    private fun ioFailure(e: IOException): Map<String, Any?> =
        if ((e.message ?: "").contains("ENOSPC") || (e.message ?: "").contains("No space left")) {
            failure("STORAGE_FULL", "There isn't enough space to download the update.")
        } else {
            failure("NETWORK", "Couldn't download the update.")
        }

    /** Opens the connection, following at most [MAX_REDIRECTS] hops. Each hop must stay on an allowed host. */
    private fun connect(start: String, from: Long, ifRange: String?): HttpURLConnection {
        var current = URL(start)
        var hops = 0
        while (true) {
            if (!isAllowedUrl(current.toString())) throw UpdateException("UPDATE_INVALID", INVALID, "unexpected address")
            val c = current.openConnection() as HttpURLConnection
            c.instanceFollowRedirects = false
            c.connectTimeout = CONNECT_TIMEOUT_MS
            c.readTimeout = READ_TIMEOUT_MS
            c.setRequestProperty("User-Agent", "Maglev")
            c.setRequestProperty("Accept", "application/octet-stream")
            if (from > 0) {
                c.setRequestProperty("Range", "bytes=$from-")
                // The bytes on disk belong to this ETag; if the file changed, the server sends all of it (200).
                if (ifRange != null) c.setRequestProperty("If-Range", ifRange)
            }
            val code = c.responseCode
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                val loc = c.getHeaderField("Location")
                c.disconnect()
                if (loc == null || ++hops > MAX_REDIRECTS) throw UpdateException("NETWORK", "Couldn't download the update.")
                current = URL(current, loc)
                continue
            }
            return c
        }
    }

    private fun fetch(url: String, part: File, expectedSize: Long) {
        var restarted = false
        val tagFile = etagFile(part)
        val limit = if (expectedSize > 0) expectedSize else MAX_BYTES
        while (true) {
            var from = if (part.exists()) part.length() else 0L
            // A weak ETag can't be used with If-Range, so without a strong one the download starts over.
            val savedTag = try { tagFile.takeIf { it.isFile }?.readText()?.trim()?.takeIf { it.isNotEmpty() && !it.startsWith("W/") } } catch (e: IOException) { null }
            if (from > 0 && savedTag == null) {
                part.delete()
                from = 0L
            }
            val c = connect(url, from, savedTag)
            try {
                val code = c.responseCode
                if (code == 416 && from > 0 && !restarted) {
                    part.delete()
                    tagFile.delete()
                    restarted = true
                    continue
                }
                val append: Boolean
                var total = -1L
                when (code) {
                    206 -> {
                        val range = c.getHeaderField("Content-Range")
                        // Bytes that don't start where the file on disk ends can't be appended: start over once.
                        val start = range?.substringAfter("bytes ", "")?.substringBefore('-')?.trim()?.toLongOrNull()
                        if (start != from) {
                            if (restarted) throw UpdateException("NETWORK", "Couldn't download the update.")
                            part.delete()
                            tagFile.delete()
                            restarted = true
                            continue
                        }
                        append = true
                        total = range?.substringAfter('/', "")?.toLongOrNull() ?: -1L
                    }
                    200 -> {
                        // The server ignored Range, the file changed (If-Range), or there was nothing to resume: start from zero.
                        append = false
                        from = 0L
                        total = c.contentLengthLong
                    }
                    else -> throw UpdateException("HTTP_STATUS", "The download server answered $code.")
                }
                if (total <= 0) total = expectedSize
                // The signed size is the size: a server that says otherwise is serving something else.
                if (total > limit || (expectedSize > 0 && total != expectedSize)) throw UpdateException("UPDATE_INVALID", INVALID, "size mismatch")
                val etag = c.getHeaderField("ETag")
                try { if (etag != null) tagFile.writeText(etag) else tagFile.delete() } catch (e: IOException) { /* resumes from zero */ }
                var bytes = from
                var lastEmit = 0L
                c.inputStream.use { input ->
                    java.io.FileOutputStream(part, append).use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            if (cancelled) throw UpdateException("CANCELLED", "The download was cancelled.")
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            bytes += n
                            if (bytes > MAX_BYTES || bytes > limit) throw UpdateException("UPDATE_INVALID", INVALID, "too large")
                            val now = System.currentTimeMillis()
                            if (now - lastEmit >= PROGRESS_EVERY_MS) {
                                lastEmit = now
                                progress(bytes, total)
                            }
                        }
                    }
                }
                progress(bytes, total)
                return
            } finally {
                c.disconnect()
            }
        }
    }

    private fun progress(bytes: Long, total: Long) {
        EngineHost.emitter?.invoke("onUpdateProgress", mapOf("bytes" to bytes.toDouble(), "total" to total.toDouble()))
    }

    // endregion

    // region verify

    private fun sha256Hex(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    @Suppress("DEPRECATION")
    private fun flags(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES
        else PackageManager.GET_SIGNATURES

    private fun archiveInfo(pm: PackageManager, path: String, flags: Int = flags()): PackageInfo? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(path, PackageManager.PackageInfoFlags.of(flags.toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(path, flags)
        }

    private fun installedInfo(pm: PackageManager, pkg: String): PackageInfo =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(flags().toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(pkg, flags())
        }

    @Suppress("DEPRECATION")
    private fun versionOf(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode
        else info.versionCode.toLong()

    private fun digests(sigs: Array<android.content.pm.Signature>?): Set<String> =
        (sigs ?: emptyArray()).map { s -> MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) } }.toSet()

    /** The installed app's current signer(s): apkContentsSigners on API 28+, signatures below. */
    private fun signers(info: PackageInfo): Set<String> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) digests(info.signingInfo?.apkContentsSigners)
        else {
            @Suppress("DEPRECATION")
            digests(info.signatures)
        }

    /**
     * Every certificate a downloaded archive may sign as: its rotation lineage (signingCertificateHistory, original
     * first), else its content signers, else GET_SIGNATURES (below API 28, or when signingInfo came back null for an
     * archive, as reported on some phones). Empty when none can be read; that is never remembered as a refusal.
     */
    private fun archiveLineage(pm: PackageManager, path: String, info: PackageInfo): Set<String> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val si = info.signingInfo
            if (si != null) {
                val history = digests(si.signingCertificateHistory)
                if (history.isNotEmpty()) return history
                val content = digests(si.apkContentsSigners)
                if (content.isNotEmpty()) return content
            }
        }
        @Suppress("DEPRECATION")
        val old = archiveInfo(pm, path, PackageManager.GET_SIGNATURES) ?: return emptySet()
        @Suppress("DEPRECATION")
        return digests(old.signatures)
    }

    /** The ABIs an APK carries native code for (`lib/<abi>/`). Empty for an APK with none. */
    private fun nativeAbis(file: File): Set<String> = try {
        java.util.zip.ZipFile(file).use { zip ->
            zip.entries().asSequence().mapNotNull { e ->
                val n = e.name
                if (n.startsWith("lib/") && n.count { it == '/' } >= 2) n.substring(4, n.indexOf('/', 4)) else null
            }.toSet()
        }
    } catch (e: Exception) {
        emptySet()
    }

    /** The active network as the update rules see it: online, on a metered link (not NET_CAPABILITY_NOT_METERED), on a VPN. */
    fun network(context: Context): Map<String, Any?> {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
        val caps = try { cm.activeNetwork?.let { cm.getNetworkCapabilities(it) } } catch (e: Exception) { null }
        return linkedMapOf(
            "ok" to true,
            "connected" to (caps?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET) == true),
            "metered" to (caps == null || !caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_NOT_METERED)),
            "vpn" to (caps?.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN) == true),
        )
    }

    /** The installed versionCode (base * 10 + ABI digit, plugins/withAbiSplits.js), or null when unreadable. */
    fun installedVersionCode(context: Context): Long? = try {
        val pm = context.packageManager
        val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0L))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(context.packageName, 0)
        }
        versionOf(info)
    } catch (e: Exception) {
        null
    }

    /**
     * The checks before every install, from every path. Returns null when all pass, otherwise the refusal:
     *  1. SHA-256 (and the size, when known) equal the offer's, which for a signed offer is the manifest's;
     *  2. the package is com.maglev;
     *  3. its versionCode equals the manifest's for that APK (signed offers) or belongs to the offer's tag (unsigned
     *     offers), is above the installed one, and is not a release this phone knows was pulled (every mode);
     *  4. its minSdk is at most this phone's, and its native code suits one of the phone's ABIs;
     *  5. its signer lineage holds the installed copy's signer, which is one of the pinned release certificates.
     * Once the bytes match, every refusal but an unreadable signer or an unreadable installed app is lasting.
     */
    fun verify(context: Context, file: File, expect: Expect): Refusal? {
        if (!file.isFile) return Refusal("missing file", false)
        if (expect.size > 0 && file.length() != expect.size) return Refusal("size mismatch", false)
        if (sha256Hex(file) != expect.sha256.lowercase()) return Refusal("sha256 mismatch", false)
        val pm = context.packageManager
        val archive = archiveInfo(pm, file.absolutePath) ?: return Refusal("unreadable package", expect.signed)
        if (archive.packageName != PACKAGE) return Refusal("wrong package", true)
        val installed = try { installedInfo(pm, context.packageName) } catch (e: Exception) { return Refusal("installed app unreadable", false) }
        val code = versionOf(archive)
        if (expect.versionCode > 0 && code != expect.versionCode) return Refusal("versionCode not the manifest's", true)
        if (expect.base > 0 && code / 10 != expect.base) return Refusal("versionCode not the tag's", true)
        // Whatever path found it, a release this phone knows was pulled never installs.
        if (code / 10 in UpdateStore.pulled(context)) return Refusal("pulled", true)
        if (code <= versionOf(installed)) return Refusal("not newer", true)
        val minSdk = archive.applicationInfo?.minSdkVersion ?: return Refusal("unreadable package", false)
        if (minSdk > Build.VERSION.SDK_INT) return Refusal("needs a newer Android", true)
        val abis = nativeAbis(file)
        if (abis.isNotEmpty() && abis.none { it in Build.SUPPORTED_ABIS }) return Refusal("no code for this phone's ABI", true)
        val own = signers(installed)
        if (own.isEmpty()) return Refusal("installed signer unreadable", false)
        // Only a copy signed with a pinned release certificate (or one it rotated from) updates itself.
        if (ReleaseSigner.check(context) != ReleaseSigner.RELEASE) return Refusal("not a release copy", false)
        val lineage = archiveLineage(pm, file.absolutePath, archive)
        if (lineage.isEmpty()) return Refusal("signer unreadable", false)
        // Key rotation: the archive's lineage holds the installed signer (API 28+ phones see the new key with history).
        if (own.intersect(lineage).isEmpty()) return Refusal("different signer", true)
        return null
    }

    // endregion

    // region install

    private fun inUpdatesDir(context: Context, path: String): File? {
        val f = File(path)
        val dir = updatesDir(context).canonicalFile
        return if (f.canonicalFile.parentFile == dir) f else null
    }

    /**
     * Rechecks the release, verifies the file again, then commits a PackageInstaller session. [silent] is "Install
     * automatically": it asks Android for no confirmation where it allows it, and stops after
     * [UpdateStore.RETRY_LIMIT] FAILURE_BLOCKED answers for this release (a tap still installs).
     */
    fun install(context: Context, path: String, silent: Boolean, sha256: String): Map<String, Any?> {
        managed(context)?.let { return it }
        val file = inUpdatesDir(context, path) ?: return failure("UPDATE_INVALID", INVALID)
        // The release sha comes from the caller (pending), not from the file name.
        if (!Regex("^[0-9a-fA-F]{64}$").matches(sha256)) return failure("UPDATE_INVALID", INVALID)
        val sha = sha256.lowercase()
        UpdateStore.clearIfUpdated(context)
        UpdateStore.clearResult(context)
        val offer = UpdateStore.offerFor(context, sha)
        val expect = expectFor(context, sha)
        // Only a release found through a verified manifest installs without a tap, whatever the caller asked.
        val quiet = silent && offer?.mode == UpdatePicker.MODE_SIGNED
        if (quiet && offer != null && UpdateStore.blockedCount(context, offer.versionCode) >= UpdateStore.RETRY_LIMIT) {
            return failure("INSTALL_BLOCKED", "Android blocked the update. Tap to try again.")
        }
        // A fresh check right before the session: still the pick, and not pulled. The check asks the API, then
        // github.com's signed manifest, so one of them being down doesn't stop an install.
        val again = UpdatePicker.recheck(context, sha)
        val againCode: String? = again.code
        when (againCode) {
            null -> UpdateAudit.record(context, "system", "recheck", "installing", "installing", "ok")
            "UPDATE_PULLED", "UPDATE_SUPERSEDED" -> {
                UpdateAudit.record(context, "system", "recheck", "installing", "refused", againCode)
                deleteRelease(context, sha)
                return failure(againCode ?: "UPDATE_SUPERSEDED", "This update is no longer offered.")
            }
            // No answer that settles it from the API or from github.com. Nothing says this release isn't pulled, so
            // it waits: a file that passed its checks earlier is not proof of that.
            else -> {
                UpdateAudit.record(context, "system", "recheck", "installing", "refused", "CHECK_FIRST")
                return failure("CHECK_FIRST", "Couldn't check the update again. Try again later.")
                    .plus("retryAt" to again.retryAt?.toDouble())
            }
        }
        val refused = verify(context, file, expect)
        if (refused != null) {
            file.delete()
            Log.w("AppUpdater", "refused: ${refused.reason}")
            UpdateAudit.record(context, "system", "verify", "installing", "refused", refused.reason)
            if (refused.lasting && expect.signed && offer != null) {
                UpdateStore.rememberCantInstall(context, offer.versionCode, refused.reason)
                return failure("CANT_INSTALL_HERE", "This update can't install on this phone.").plus("reason" to refused.reason)
            }
            return failure("UPDATE_INVALID", INVALID).plus("reason" to refused.reason)
        }
        val pm = context.packageManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !pm.canRequestPackageInstalls()) {
            return mapOf("ok" to true, "status" to "needs_permission")
        }
        val archive = archiveInfo(pm, file.absolutePath)
        val version = archive?.versionName
        val code = archive?.let { versionOf(it) } ?: 0L
        val installer = pm.packageInstaller
        // A session left by an earlier try (a stuck confirm screen, a killed install) would hold its own copy of the file.
        // Forgotten at once, so the abandoned session's ABORTED answer can't pass for this install's (see the receiver).
        UpdateStore.installing(context)?.sessionId?.let { abandon(installer, it) }
        UpdateStore.setInstalling(context, null)
        var sessionId = -1
        return try {
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(PACKAGE)
            params.setSize(file.length())
            if (quiet && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                // Android honours this only on a package's first install; on an update it does nothing. Harmless.
                try { params.setRequestUpdateOwnership(true) } catch (e: SecurityException) { /* not granted */ }
            }
            val id = installer.createSession(params)
            sessionId = id
            installer.openSession(id).use { session ->
                file.inputStream().use { input ->
                    session.openWrite("maglev.apk", 0, file.length()).use { out ->
                        input.copyTo(out)
                        session.fsync(out)
                    }
                }
                val intent = Intent(context, UpdateInstallReceiver::class.java).setAction(UpdateInstallReceiver.ACTION_STATUS)
                // FLAG_MUTABLE: the system adds the status extras to this intent (required on API 31+).
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                val pi = PendingIntent.getBroadcast(context, id, intent, flags)
                setInstalling(context, version)
                UpdateStore.setInstalling(context, UpdateStore.Installing(code, sha, offer?.mode ?: UpdatePicker.MODE_BACKUP, file.absolutePath, id))
                session.commit(pi.intentSender)
            }
            mapOf("ok" to true, "status" to "started", "sessionId" to id.toDouble())
        } catch (e: IOException) {
            abandon(installer, sessionId)
            clearInstalling(context)
            UpdateStore.setInstalling(context, null)
            if ((e.message ?: "").contains("ENOSPC") || (e.message ?: "").contains("No space left")) {
                failure("STORAGE_FULL", "There isn't enough space to install the update.")
            } else {
                failure("INSTALL_FAILED", "Android didn't install the update.")
            }
        } catch (e: Exception) {
            abandon(installer, sessionId)
            clearInstalling(context)
            UpdateStore.setInstalling(context, null)
            failure("INSTALL_FAILED", "Android didn't install the update.")
        }
    }

    /**
     * For an install the app thinks is running: whether PackageInstaller still holds the committed session, and the
     * result that arrived while JS wasn't listening, for this session only. It stays stored until the app asks again
     * with that result's `resultId`, after it applied it. No session and no result means the install ended
     * without telling anyone, and the app offers Install again.
     */
    fun installStatus(context: Context, consumeId: Long?): Map<String, Any?> {
        val now = UpdateStore.installing(context)
        val live = now != null && now.sessionId >= 0 &&
            try { context.packageManager.packageInstaller.getSessionInfo(now.sessionId) != null } catch (e: Exception) { false }
        return linkedMapOf("ok" to true, "live" to live, "result" to UpdateStore.result(context, consumeId))
    }

    private fun abandon(installer: PackageInstaller, id: Int) {
        if (id < 0) return
        try { installer.abandonSession(id) } catch (e: Exception) { /* already gone */ }
    }

    /** Opens "Install unknown apps" for Maglev (ACTION_MANAGE_UNKNOWN_APP_SOURCES). Returns an error message or null. */
    fun openInstallPermissionSettings(context: Context): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
        return try {
            val i = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
            context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            null
        } catch (e: Exception) {
            e.message ?: "Settings aren't available"
        }
    }

    // endregion

    // region state

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun setInstalling(context: Context, version: String?) {
        prefs(context).edit().apply { if (version == null) remove(KEY_INSTALLING) else putString(KEY_INSTALLING, version) }.apply()
    }

    fun installingVersion(context: Context): String? = prefs(context).getString(KEY_INSTALLING, null)

    fun clearInstalling(context: Context) = setInstalling(context, null)

    /**
     * Deletes everything in cacheDir/updates except [keepPath] (the pending update) and the `.apk` / `.apk.part` of
     * [keepSha] (the pending or available release, so a half download resumes), at startup.
     */
    fun cleanup(context: Context, keepPath: String?, keepSha: String? = null) {
        val keep = keepPath?.let { runCatching { File(it).canonicalFile }.getOrNull() }
        val sha = keepSha?.lowercase()?.takeIf { Regex("^[0-9a-f]{64}$").matches(it) }
        updatesDir(context).listFiles()?.forEach { f ->
            val matchesSha = sha != null && (f.name == "$sha.apk" || f.name == "$sha.apk.part" || f.name == "$sha.apk.part.etag")
            if (matchesSha) return@forEach
            if (keep == null || f.canonicalFile != keep) f.delete()
        }
    }

    // endregion
}
