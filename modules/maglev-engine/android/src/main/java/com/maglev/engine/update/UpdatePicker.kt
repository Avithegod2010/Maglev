package com.maglev.engine.update

import android.content.Context
import android.os.Build
import android.util.Log
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.MalformedURLException
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

/**
 * Which release to offer. One picker for the app (through the native module) and the background job.
 *
 * The signed check:
 *  1. `GET /repositories/<id>/releases?per_page=100` (the id survives renames and transfers), following
 *     `Link: rel="next"` while a page still holds a release newer than the installed one.
 *  2. For every release that has them, `maglev-update.json` and its `.sig` from the release's own download URLs
 *     (github.com, not counted against the API limit), verified with a pinned update key ([UpdateKeys]). A missing,
 *     unsigned, malformed or mismatched manifest only skips that release: the next one is read.
 *  3. Every verified manifest's `pulled` list joins the saved union ([UpdateStore.addPulled]), for good.
 *  4. [pick]: not a draft or a prerelease (the unsigned flag can only skip), not pulled, minSdk at most this phone's,
 *     an APK for one of its ABIs (else universal) whose versionCode is above the installed one and not marked "can't
 *     install here", and `requiresFromVersionCode` at most the installed base code. The highest base code wins.
 *
 * When `api.github.com` can't answer (rate limited, a network or HTTP error, or a remembered rate-limit wait is still
 * open), [checkViaGithub] reads the latest release's manifest and signature from github.com's own download address
 * instead, which has no API limit, and verifies it the same way. It never calls the API.
 *
 * Nothing found through GitHub's tags and digests alone is ever offered on its own. Two unsigned paths exist, and
 * both run every APK check and write nothing to the trusted memory:
 *  - the crash backup: 1.1.2's list reader ([ReleasePicker]), used only when the signed check throws (a bug in it),
 *    never when it simply finds nothing;
 *  - the manual check, Settings > Updates > "Check GitHub without the update signature".
 */
object UpdatePicker {
    private const val TAG = "MaglevUpdatePicker"
    /** Kaos599/Maglev's repository id. GitHub keeps it through renames and transfers. */
    const val REPO_ID = 1441873455L
    /** Its owner and name, for the github.com addresses of [checkViaGithub] and release pages. These can change on a rename. */
    const val REPO_SLUG = "Kaos599/Maglev"
    private const val RELEASES_BASE = "https://github.com/$REPO_SLUG/releases"
    const val LIST_URL = "https://api.github.com/repositories/$REPO_ID/releases?per_page=100"
    /** Ten pages of 100 releases is far more than will ever be newer than an installed copy. */
    private const val MAX_PAGES = 10
    private const val NOTES_MAX_CHARS = 4000
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 15_000
    private const val MAX_REDIRECTS = 5
    /** Verified manifests kept on disk, so a daily check fetches only the new ones. */
    private const val MAX_CACHED = 400

    const val MODE_SIGNED = "signed"
    const val MODE_BACKUP = "backup"
    const val MODE_MANUAL = "manual"

    /** What a check offers: the same fields as `UpdateInfo` in utils/update/check.ts. */
    data class Offer(
        val version: String,
        val tag: String,
        val notes: String,
        val pageUrl: String,
        val apkUrl: String,
        val sha256: String,
        val size: Long,
        /** The APK's own versionCode (base × 10 + ABI digit). */
        val versionCode: Long,
        /** 0 when unknown (the unsigned paths). */
        val minSdk: Int,
        /** [MODE_SIGNED], [MODE_BACKUP] or [MODE_MANUAL]. */
        val mode: String,
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("version", version).put("tag", tag).put("notes", notes).put("pageUrl", pageUrl)
            .put("apkUrl", apkUrl).put("sha256", sha256).put("size", size)
            .put("versionCode", versionCode).put("minSdk", minSdk).put("mode", mode)

        fun toMap(): Map<String, Any?> = linkedMapOf(
            "version" to version, "tag" to tag, "notes" to notes, "pageUrl" to pageUrl,
            "apkUrl" to apkUrl, "sha256" to sha256, "size" to size.toDouble(),
            "versionCode" to versionCode.toDouble(), "minSdk" to minSdk.toDouble(), "mode" to mode,
        )

        companion object {
            fun fromJson(o: JSONObject?): Offer? {
                if (o == null) return null
                val sha = o.optString("sha256")
                if (!Regex("^[0-9a-f]{64}$").matches(sha)) return null
                val version = o.optString("version").ifEmpty { return null }
                val tag = o.optString("tag").ifEmpty { return null }
                val apkUrl = o.optString("apkUrl").ifEmpty { return null }
                val pageUrl = o.optString("pageUrl").ifEmpty { return null }
                val mode = o.optString("mode").takeIf { it == MODE_SIGNED || it == MODE_BACKUP || it == MODE_MANUAL } ?: MODE_BACKUP
                return Offer(
                    version, tag, o.optString("notes"), pageUrl, apkUrl, sha,
                    o.optLong("size", 0L).coerceAtLeast(0L), o.optLong("versionCode", 0L).coerceAtLeast(0L),
                    o.optInt("minSdk", 0).coerceAtLeast(0), mode,
                )
            }
        }
    }

    /** The newest release this phone's Android is too old for: "Maglev [version] needs Android [minSdk]". */
    class NewerAndroid(val version: String, val minSdk: Int)

    sealed class Result {
        /**
         * [reason]: `found`; `none` (nothing newer that installs here); `unverified` (the newest release has no
         * manifest that checks out, so nothing is offered); `noKey` (this build pins no update key).
         * [pulled]: base versionCodes of every pulled release known so far (the signed union, plus newer releases
         * GitHub marks prerelease right now), so the app can drop a saved find. Only for taking things away.
         */
        class Found(
            val offer: Offer?,
            val reason: String,
            val newerAndroid: NewerAndroid?,
            val pulled: Set<Long>,
            /** True when the answer came from github.com's latest-release manifest, not from the API's list. */
            val viaGithub: Boolean = false,
            /** With [viaGithub]: the tag of the latest-release manifest that was read, whatever it offered. */
            val latestTag: String? = null,
            /** With [viaGithub]: that manifest's own base versionCode, even when it offered nothing for this phone. */
            val latestCode: Long? = null,
            /** With [viaGithub]: when the API said to ask again, so a failed install recheck can say so. */
            val apiRetryAt: Long? = null,
        ) : Result()
        class Failed(val code: String, val retryAt: Long? = null) : Result()
    }

    fun Result.toMap(): Map<String, Any?> = when (this) {
        is Result.Found -> linkedMapOf(
            "ok" to true,
            "info" to offer?.toMap(),
            "reason" to reason,
            "newerAndroid" to newerAndroid?.let { mapOf("version" to it.version, "minSdk" to it.minSdk.toDouble()) },
            "pulled" to pulled.map { it.toDouble() },
            "source" to if (viaGithub) "github" else "api",
        )
        is Result.Failed -> linkedMapOf("ok" to false, "code" to code, "message" to "Couldn't check for updates.", "retryAt" to retryAt?.toDouble())
    }

    // region model: the pure pick

    class Asset(val id: Long, val name: String, val url: String)

    /** One entry of GitHub's release list, as far as the picker reads it. */
    class Row(
        val id: Long,
        val tag: String,
        val draft: Boolean,
        val prerelease: Boolean,
        val pageUrl: String,
        val notes: String,
        val assets: List<Asset>,
    )

    class Pick(val offer: Offer?, val newerAndroid: NewerAndroid?)

    /**
     * The pick, from the rows and their verified manifests. Pure: everything it reads is an argument.
     * [installed] is the installed APK's versionCode; [abis] is `Build.SUPPORTED_ABIS`, preferred first.
     */
    fun pick(
        rows: List<Row>,
        manifests: Map<Long, UpdateManifest.Manifest>,
        pulled: Set<Long>,
        cantInstall: Set<Long>,
        sdk: Int,
        abis: List<String>,
        installed: Long,
    ): Pick {
        val installedBase = installed / 10
        var best: Offer? = null
        var newer: UpdateManifest.Manifest? = null
        for (row in rows) {
            // GitHub's flag is not signed, so it only ever skips a release.
            if (row.draft || row.prerelease) continue
            val m = manifests[row.id] ?: continue
            if (m.tag != row.tag) continue
            if (m.versionCode in pulled) continue
            if (m.versionCode <= installedBase) continue
            if (m.minSdk > sdk) {
                if (newer == null || m.versionCode > newer.versionCode) newer = m
                continue
            }
            // A stepping stone later on: this release installs only over a recent enough version.
            if (m.requiresFromVersionCode > installedBase) continue
            val asset = chooseAsset(m, abis, installed, cantInstall) ?: continue
            val file = row.assets.firstOrNull { it.name == asset.name } ?: continue
            if (best != null && m.versionCode <= best.versionCode / 10) continue
            best = Offer(
                version = m.versionName, tag = m.tag, notes = row.notes, pageUrl = row.pageUrl, apkUrl = file.url,
                sha256 = asset.sha256, size = asset.size, versionCode = asset.versionCode, minSdk = m.minSdk, mode = MODE_SIGNED,
            )
        }
        val bestBase = best?.versionCode?.div(10) ?: installedBase
        val tooNew = newer?.takeIf { it.versionCode > bestBase }?.let { NewerAndroid(it.versionName, it.minSdk) }
        return Pick(best, tooNew)
    }

    /** This phone's ABIs in order, then universal: the first APK that is newer and not refused here. */
    private fun chooseAsset(m: UpdateManifest.Manifest, abis: List<String>, installed: Long, cant: Set<Long>): UpdateManifest.Asset? {
        for (abi in abis + "universal") {
            val a = m.assets.firstOrNull { it.abi == abi } ?: continue
            if (a.versionCode > installed && a.versionCode !in cant) return a
        }
        return null
    }

    /** Release list JSON to rows. A body that isn't a list of objects gives null. */
    fun parseRows(body: String): List<Row>? {
        val arr = try { JSONArray(body) } catch (_: Exception) { return null }
        val rows = ArrayList<Row>()
        for (k in 0 until arr.length()) {
            val r = arr.opt(k) as? JSONObject ?: continue
            val id = (r.opt("id") as? Number)?.toLong() ?: continue
            val tag = r.opt("tag_name") as? String ?: continue
            val assets = ArrayList<Asset>()
            val raw = r.opt("assets") as? JSONArray
            if (raw != null) {
                for (j in 0 until raw.length()) {
                    val a = raw.opt(j) as? JSONObject ?: continue
                    val aid = (a.opt("id") as? Number)?.toLong() ?: continue
                    val name = a.opt("name") as? String ?: continue
                    val url = a.opt("browser_download_url") as? String ?: continue
                    assets.add(Asset(aid, name, url))
                }
            }
            val page = r.opt("html_url") as? String ?: "$RELEASES_BASE/tag/$tag"
            val notes = (r.opt("body") as? String)?.take(NOTES_MAX_CHARS) ?: ""
            rows.add(Row(id, tag, r.opt("draft") == true, r.opt("prerelease") == true, page, notes, assets))
        }
        return rows
    }

    // endregion

    // region the signed check

    /** The installed app's versionName, which GitHub sees in the User-Agent. */
    fun versionName(c: Context): String = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            c.packageManager.getPackageInfo(c.packageName, android.content.pm.PackageManager.PackageInfoFlags.of(0L)).versionName
        } else {
            @Suppress("DEPRECATION")
            c.packageManager.getPackageInfo(c.packageName, 0).versionName
        }
    } catch (_: Exception) {
        null
    } ?: "0"

    /**
     * The check every caller uses: the signed picker, and 1.1.2's list reader only if the signed picker throws.
     * Blocking; call off the main thread. Never throws.
     */
    fun check(context: Context, appVersion: String = versionName(context)): Result {
        val c = context.applicationContext
        return try {
            checkSigned(c, appVersion)
        } catch (t: Throwable) {
            Log.w(TAG, "the signed check failed, reading the release list without signatures: ${t.javaClass.simpleName}")
            try { checkUnsigned(c, appVersion, MODE_BACKUP) } catch (_: Throwable) { Result.Failed("NETWORK") }
        }
    }

    /** Network and status failures come back as [Result.Failed]; only a bug throws. */
    private fun checkSigned(c: Context, appVersion: String): Result {
        UpdateStore.clearIfUpdated(c)
        val installed = AppUpdater.installedVersionCode(c) ?: return Result.Failed("NETWORK")
        val keys = UpdateKeys.pinned()
        if (keys.isEmpty()) return Result.Found(null, "noKey", null, UpdateStore.pulled(c))
        val installedBase = installed / 10
        val rows = ArrayList<Row>()
        val manifests = HashMap<Long, UpdateManifest.Manifest>()
        val seen = HashSet<String>()
        var url: String? = LIST_URL
        var pages = 0
        while (url != null && pages < MAX_PAGES) {
            val res = ReleaseFeed.fetchUrl(c, appVersion, url)
            // Rate limited (or still waiting out a limit), offline from the API, or an answer that isn't a list:
            // github.com's own manifest can still say what the newest release is.
            if (res is ReleaseFeed.Result.Failed) return checkViaGithub(c, installed, keys, res)
            val ok = res as ReleaseFeed.Result.Ok
            val page = parseRows(ok.body) ?: return checkViaGithub(c, installed, keys, ReleaseFeed.Result.Failed("HTTP_STATUS"))
            var holdsNewer = false
            for (row in page) {
                rows.add(row)
                if (row.draft) continue
                val m = try {
                    manifestOf(c, row, keys, seen)
                } catch (e: MalformedURLException) {
                    // An address that can't be read never will be: the same as a missing manifest.
                    null
                } catch (e: IOException) {
                    // A prerelease, or a release at or below the installed version, can't be the offer, and every newer
                    // manifest carries the whole pulled list, so its failed download doesn't stop the check.
                    val tagBase = ReleasePicker.baseCode(row.tag)
                    if (row.prerelease || (tagBase != null && tagBase <= installedBase)) continue
                    return Result.Failed("NETWORK")
                } ?: continue
                manifests[row.id] = m
                if (m.versionCode > installedBase) holdsNewer = true
            }
            pages++
            url = if (holdsNewer) ok.next else null
        }
        pruneCache(c, seen)
        val learned = HashMap<Long, String>()
        // Only a published release's list is believed for good: a prerelease (a rolling beta) or a draft is not a
        // release, and what it says must not be able to hide a release for ever. Its manifest still feeds `flagged`.
        for (row in rows) {
            if (row.prerelease || row.draft) continue
            val m = manifests[row.id] ?: continue
            for (p in m.pulled) learned[p.versionCode] = p.tag
        }
        UpdateStore.addPulled(c, learned)
        // A check that verified no manifest at all learned nothing, so it doesn't count as a good one.
        if (manifests.isNotEmpty()) UpdateStore.markChecked(c)
        val pulled = UpdateStore.pulled(c)
        val gone = pulled + flagged(rows, installedBase) { manifests[it.id]?.versionCode }
        dropPulled(c, gone)
        val p = pick(rows, manifests, pulled, UpdateStore.cantInstall(c), Build.VERSION.SDK_INT, Build.SUPPORTED_ABIS.toList(), installed)
        p.offer?.let { UpdateStore.rememberOffer(c, it) }
        val newest = rows.firstOrNull { !it.draft && !it.prerelease }
        // The installed release itself (or an older one) without a manifest hides nothing: that is up to date.
        val newestBase = newest?.let { manifests[it.id]?.versionCode ?: ReleasePicker.baseCode(it.tag) }
        val reason = when {
            p.offer != null -> "found"
            newest != null && manifests[newest.id] == null && (newestBase == null || newestBase > installedBase) -> "unverified"
            else -> "none"
        }
        return Result.Found(p.offer, reason, p.newerAndroid, gone)
    }

    /**
     * The check without the API: the latest release's signed manifest from github.com's download address, which
     * redirects to GitHub's file host and counts against no API limit. Verified with the pinned keys like any manifest,
     * and its `pulled` list joins the saved union. The offer's address is built from the tag and the manifest's asset
     * name (`releases/download/<tag>/<name>`), with empty notes: the API holds the notes and this path doesn't call it.
     * [why] is the API's failure, returned as this check's own when github.com can't answer either, so a rate limit
     * keeps its retry time.
     *
     * "Latest" is the release GitHub marks latest, which can trail a patch release that was published without the mark;
     * only the API sees those. That costs a delay, never a wrong install: [pick] still needs a newer versionCode.
     */
    private fun checkViaGithub(c: Context, installed: Long, keys: List<String>, why: ReleaseFeed.Result.Failed): Result {
        val m = fallbackManifest(keys) ?: return Result.Failed(why.code, why.retryAt)
        learnPulled(c, m)
        UpdateStore.markChecked(c)
        val pulled = UpdateStore.pulled(c)
        dropPulled(c, pulled)
        val row = fallbackRow(m)
        val p = if (row == null) Pick(null, null)
        else pick(listOf(row), mapOf(row.id to m), pulled, UpdateStore.cantInstall(c), Build.VERSION.SDK_INT, Build.SUPPORTED_ABIS.toList(), installed)
        p.offer?.let { UpdateStore.rememberOffer(c, it) }
        return Result.Found(p.offer, if (p.offer != null) "found" else "none", p.newerAndroid, pulled, viaGithub = true, latestTag = m.tag, latestCode = m.versionCode, apiRetryAt = why.retryAt)
    }

    /**
     * Only called with the manifest of `releases/latest`, which GitHub never gives to a draft or a prerelease, so its
     * list is a published release's list like the API path's.
     */
    private fun learnPulled(c: Context, m: UpdateManifest.Manifest) {
        UpdateStore.addPulled(c, m.pulled.associate { it.versionCode to it.tag })
    }

    /** The latest release's verified manifest from github.com, or null when it can't be had, verified or read. Never throws. */
    private fun fallbackManifest(keys: List<String>): UpdateManifest.Manifest? {
        if (keys.isEmpty()) return null
        return try {
            val bytes = getSmall("$RELEASES_BASE/latest/download/${UpdateManifest.FILE}", UpdateManifest.MAX_BYTES) ?: return null
            val sig = getSmall("$RELEASES_BASE/latest/download/${UpdateManifest.SIG_FILE}", UpdateManifest.MAX_SIG_BYTES) ?: return null
            if (!UpdateManifest.verify(bytes, sig.toString(Charsets.US_ASCII), keys)) null else UpdateManifest.parse(bytes)
        } catch (_: Exception) {
            null
        }
    }

    private val TAG_RE = Regex("^[A-Za-z0-9._+-]{1,200}$")

    /**
     * A release row for [pick] built from a manifest alone: one asset per manifest entry, at the address GitHub serves
     * it from. Null when the tag has characters a download address shouldn't carry. The id 0 is never a real release.
     */
    fun fallbackRow(m: UpdateManifest.Manifest): Row? {
        if (!TAG_RE.matches(m.tag)) return null
        val assets = m.assets.map { Asset(0L, it.name, "$RELEASES_BASE/download/${m.tag}/${it.name}") }
        return Row(0L, m.tag, false, false, "$RELEASES_BASE/tag/${m.tag}", "", assets)
    }

    /**
     * Base codes of releases newer than the installed one that GitHub marks prerelease. Between a pull and the next
     * signed manifest, that flag is all a phone has. It is not signed, so it only ever takes things away (a find, a
     * downloaded file, a waiting confirm screen) and is never saved as pulled: clearing it must not bring back
     * anything a signed list holds, and setting it must not hide a release for good.
     */
    private fun flagged(rows: List<Row>, installedBase: Long, signedCode: (Row) -> Long?): Set<Long> {
        val out = HashSet<Long>()
        for (row in rows) {
            if (row.draft || !row.prerelease) continue
            val code = signedCode(row) ?: ReleasePicker.baseCode(row.tag) ?: continue
            if (code > installedBase) out.add(code)
        }
        return out
    }

    private fun cacheDir(c: Context) = File(c.filesDir, "update-manifests").also { it.mkdirs() }

    /**
     * The release's verified manifest, or null when it has none, its signature doesn't check out, it can't be read,
     * or it names another release. Throws IOException only when the network failed, so the check is retried rather
     * than offering an older release because a newer manifest didn't arrive.
     */
    private fun manifestOf(c: Context, row: Row, keys: List<String>, seen: MutableSet<String>): UpdateManifest.Manifest? {
        val file = row.assets.firstOrNull { it.name == UpdateManifest.FILE } ?: return null
        val sig = row.assets.firstOrNull { it.name == UpdateManifest.SIG_FILE } ?: return null
        // A replaced file gets a new asset id, so a cached copy never outlives what GitHub serves.
        val key = "${row.id}-${file.id}-${sig.id}"
        seen.add(key)
        val dir = cacheDir(c)
        val cachedBody = File(dir, "$key.json")
        val cachedSig = File(dir, "$key.sig")
        var bytes: ByteArray? = null
        var sigText: String? = null
        if (cachedBody.isFile && cachedSig.isFile) {
            bytes = try { cachedBody.readBytes() } catch (_: IOException) { null }
            sigText = try { cachedSig.readText() } catch (_: IOException) { null }
        }
        val fromCache = bytes != null && sigText != null && UpdateManifest.verify(bytes, sigText, keys)
        if (!fromCache) {
            bytes = getSmall(file.url, UpdateManifest.MAX_BYTES) ?: return null
            sigText = getSmall(sig.url, UpdateManifest.MAX_SIG_BYTES)?.toString(Charsets.US_ASCII) ?: return null
            if (!UpdateManifest.verify(bytes, sigText, keys)) return null
            try {
                cachedBody.writeBytes(bytes)
                cachedSig.writeText(sigText)
            } catch (_: IOException) {
                // Read again next time.
            }
        }
        val m = UpdateManifest.parse(bytes!!) ?: return null
        // A manifest copied onto another release says so by its tag, and is skipped.
        if (m.tag != row.tag) return null
        return m
    }

    private fun pruneCache(c: Context, seen: Set<String>) {
        val files = cacheDir(c).listFiles() ?: return
        if (files.size <= MAX_CACHED) return
        for (f in files) if (f.name.substringBeforeLast('.') !in seen) f.delete()
    }

    /**
     * A small file from a release's download URL: https on an allowed host on every hop. Null on 404 or 410 (the file
     * is gone) and for anything over [max] bytes. IOException on a network failure or any other status.
     */
    private fun getSmall(start: String, max: Int): ByteArray? {
        var current = URL(start)
        var hops = 0
        while (true) {
            if (!AppUpdater.isAllowedUrl(current.toString())) return null
            val conn = current.openConnection() as HttpURLConnection
            try {
                conn.instanceFollowRedirects = false
                conn.connectTimeout = CONNECT_TIMEOUT_MS
                conn.readTimeout = READ_TIMEOUT_MS
                conn.useCaches = false
                conn.setRequestProperty("User-Agent", "Maglev")
                conn.setRequestProperty("Accept", "application/octet-stream")
                val code = conn.responseCode
                if (code in setOf(301, 302, 303, 307, 308)) {
                    val loc = conn.getHeaderField("Location") ?: throw IOException("redirect without a location")
                    if (++hops > MAX_REDIRECTS) throw IOException("too many redirects")
                    current = URL(current, loc)
                    continue
                }
                if (code == 404 || code == 410) return null
                if (code != 200) throw IOException("status $code")
                if (conn.contentLengthLong > max) return null
                conn.inputStream.use { input ->
                    val out = ByteArrayOutputStream()
                    val buf = ByteArray(8 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        if (out.size() > max) return null
                    }
                    return out.toByteArray()
                }
            } finally {
                conn.disconnect()
            }
        }
    }

    /**
     * A check that sees a release pulled: the confirm screen waiting with it is abandoned, its downloaded files are
     * deleted, and the background job forgets it found it. The app drops its own saved find from [Result.Found.pulled].
     */
    private fun dropPulled(c: Context, pulled: Set<Long>) {
        if (pulled.isEmpty()) return
        UpdateStore.session(c)?.let { (id, vc) ->
            if (vc / 10 in pulled) {
                try { c.packageManager.packageInstaller.abandonSession(id) } catch (_: Exception) { /* already gone */ }
                UpdateStore.clearSession(c)
                UpdateNotices.clear(c, "ready")
            }
        }
        UpdateStore.installing(c)?.let { i ->
            if (i.versionCode / 10 in pulled) {
                AppUpdater.deleteRelease(c, i.sha256)
                UpdateStore.setInstalling(c, null)
                AppUpdater.clearInstalling(c)
                UpdateNotices.clear(c, "ready")
            }
        }
        // Any file of a pulled release goes, unless it is downloading right now; the recheck before any install still refuses it.
        var droppedOffer = false
        for (o in UpdateStore.offers(c)) if (o.versionCode / 10 in pulled) {
            AppUpdater.deleteRelease(c, o.sha256)
            droppedOffer = true
        }
        // A notice about a dropped find would only lead to a refusal, with or without a session or install record.
        if (droppedOffer) {
            UpdateNotices.clear(c, "available")
            UpdateNotices.clear(c, "ready")
        }
        UpdateSchedule.foundCode(c)?.let {
            if (it / 10 in pulled) {
                UpdateSchedule.clearFound(c)
                // The job's notices were about this release; their Install would only be refused now.
                UpdateNotices.clear(c, "available")
                UpdateNotices.clear(c, "ready")
            }
        }
    }

    // endregion

    // region the unsigned paths

    /**
     * 1.1.2's 20-release list, read by tag with GitHub's digests: the crash backup ([MODE_BACKUP]) and the manual
     * check ([MODE_MANUAL]). Skips a release the saved pulled list names, writes nothing to the trusted memory, and
     * leaves every APK check to `verify`.
     */
    fun checkUnsigned(context: Context, appVersion: String, mode: String): Result {
        val c = context.applicationContext
        UpdateStore.clearIfUpdated(c)
        val installed = AppUpdater.installedVersionCode(c) ?: return Result.Failed("NETWORK")
        val res = ReleaseFeed.fetch(c, appVersion)
        if (res is ReleaseFeed.Result.Failed) return Result.Failed(res.code, res.retryAt)
        val list = try { JSONArray((res as ReleaseFeed.Result.Ok).body) } catch (_: Exception) { return Result.Failed("HTTP_STATUS") }
        val pulled = UpdateStore.pulled(c)
        val digit = installed % 10
        val gone = pulled + flagged(listRows(list), installed / 10) { null }
        dropPulled(c, gone)
        var best: ReleasePicker.Release? = null
        for (k in 0 until list.length()) {
            val r = ReleasePicker.parseRelease(list.opt(k), appVersion, installed) ?: continue
            val base = ReleasePicker.baseCode(r.tag) ?: continue
            if (base in pulled) continue
            if (best == null || ReleasePicker.isNewer(r.tag, best.version)) best = r
        }
        val offer = best?.let { r ->
            Offer(r.version, r.tag, r.notes, r.pageUrl, r.apkUrl, r.sha256, r.size, (ReleasePicker.baseCode(r.tag) ?: 0L) * 10 + digit, 0, mode)
        }
        offer?.let { UpdateStore.rememberOffer(c, it) }
        return Result.Found(offer, if (offer != null) "found" else "none", null, gone)
    }

    /** The draft and prerelease flags and tags of 1.1.2's list, for [flagged]. */
    private fun listRows(list: JSONArray): List<Row> {
        val out = ArrayList<Row>()
        for (k in 0 until list.length()) {
            val r = list.opt(k) as? JSONObject ?: continue
            val tag = r.opt("tag_name") as? String ?: continue
            out.add(Row(0L, tag, r.opt("draft") == true, r.opt("prerelease") == true, "", "", emptyList()))
        }
        return out
    }

    // endregion

    // region the recheck before an install

    /** [code] null: still the pick. Otherwise the refusal, or the check's own failure with [retryAt] when GitHub's wait is known. */
    class Rechecked(val code: String?, val retryAt: Long? = null)

    /**
     * Right before a session opens: the release behind [sha256] is still what a fresh check offers, the same way it
     * was found, and not pulled. [Rechecked.code] is null when it is; otherwise `UPDATE_PULLED`, `UPDATE_SUPERSEDED`
     * (something else is the pick now), or the check's own failure (`NETWORK`, `RATE_LIMITED`, …), which means no
     * answer was had that settles it, and the install waits.
     *
     * The API is asked first. Behind a rate limit the signed check has already fallen back to github.com's manifest
     * ([Result.Found.viaGithub]). That manifest names only the latest release, and a pull doesn't touch it: pulling flips
     * a release to prerelease and moves the latest mark, but the pulled list is only written by the next release. So
     * the fallback clears an install in one case: the latest release IS the one being installed, which then isn't
     * pulled. A newer latest supersedes it; an older or different one says nothing about it, and the install waits.
     */
    fun recheck(context: Context, sha256: String): Rechecked {
        val c = context.applicationContext
        val was = UpdateStore.offerFor(c, sha256) ?: return Rechecked("UPDATE_SUPERSEDED")
        val res = if (was.mode == MODE_MANUAL) checkUnsigned(c, versionName(c), MODE_MANUAL) else check(c)
        return when (res) {
            is Result.Failed -> if (was.mode == MODE_MANUAL) recheckManualViaGithub(c, was, res) else Rechecked(res.code, res.retryAt)
            is Result.Found -> when {
                was.versionCode / 10 in res.pulled -> Rechecked("UPDATE_PULLED")
                !res.viaGithub -> if (res.offer?.sha256 == sha256.lowercase()) Rechecked(null) else Rechecked("UPDATE_SUPERSEDED")
                // The manifest's own code: the latest may exist without an offer for this phone (minSdk, ABI, refused).
                (res.latestCode ?: 0L) > was.versionCode / 10 -> Rechecked("UPDATE_SUPERSEDED")
                sameTag(res.latestTag, was.tag) -> Rechecked(null)
                else -> Rechecked("NETWORK", res.apiRetryAt)
            }
        }
    }

    /**
     * A manual find reads the API's tag list, which is out of reach here. github.com's signed manifest holds the pulled
     * list and the latest release; the same rule as [recheck] applies: only the latest release being this very one
     * clears it.
     */
    /**
     * Two tags name the same release: signed offers carry the manifest's tag and manual ones the release's, both written
     * `v<major>.<minor>`, but a case or `v` difference must not make the latest release look like a stranger.
     */
    fun sameTag(a: String?, b: String?): Boolean {
        fun norm(t: String?) = t?.trim()?.lowercase()?.removePrefix("v")
        val x = norm(a)
        return x != null && x.isNotEmpty() && x == norm(b)
    }

    private fun recheckManualViaGithub(c: Context, was: Offer, why: Result.Failed): Rechecked {
        val m = fallbackManifest(UpdateKeys.pinned()) ?: return Rechecked(why.code, why.retryAt)
        learnPulled(c, m)
        UpdateStore.markChecked(c)
        val base = was.versionCode / 10
        return when {
            base in UpdateStore.pulled(c) -> Rechecked("UPDATE_PULLED")
            m.versionCode > base -> Rechecked("UPDATE_SUPERSEDED")
            sameTag(m.tag, was.tag) -> Rechecked(null)
            else -> Rechecked(why.code, why.retryAt)
        }
    }

    // endregion
}
