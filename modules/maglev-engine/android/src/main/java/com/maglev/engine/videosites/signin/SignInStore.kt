package com.maglev.engine.videosites.signin

import android.content.Context
import android.net.Uri
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * What Maglev keeps about sign-in, in `noBackupFilesDir/signin/`: `sites.json` (the list, the "signed in here" records,
 * the sites you answered No for, YouTube's stale flag) and the imported cookies file (`cookies.enc`, `cookies.json`).
 * Every mutator runs under [SignInFiles.lock] and does disk work only.
 *
 * The cookies file is AES-256-GCM (12-byte IV, then ciphertext and tag) under the Keystore key `maglev_signin`: no user
 * authentication and no unlocked-device requirement, because background reads run while the phone is locked. The same
 * pattern as `DebridTokenStore`. Not `androidx.security:security-crypto` (deprecated) and not `expo-secure-store` (a
 * headless start has no JS).
 * https://developer.android.com/reference/android/security/keystore/KeyGenParameterSpec.Builder
 * https://developer.android.com/reference/android/security/keystore/KeyPermanentlyInvalidatedException
 */
object SignInStore {
    private const val SITES = "sites.json"
    private const val ENC = "cookies.enc"
    private const val INFO = "cookies.json"
    private const val STAGED = ".new"
    private const val ALIAS = "maglev_signin"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
    private const val IV_BYTES = 12

    /** A cookies file over this many bytes, or lines, is refused (`COOKIES_FILE_TOO_BIG`). */
    const val MAX_BYTES = 2 * 1024 * 1024
    const val MAX_LINES = 5000

    // ---- sites.json ----

    data class Site(val site: String, val addedAt: Long)

    private fun sitesFile(c: Context) = File(SignInFiles.dir(c), SITES)

    private fun readSites(c: Context): JSONObject {
        val text = SignInFiles.readText(sitesFile(c)) ?: return JSONObject().put("v", 1)
        return try { JSONObject(text) } catch (_: Throwable) { JSONObject().put("v", 1) }
    }

    private fun writeSites(c: Context, j: JSONObject) {
        SignInFiles.writeAtomic(sitesFile(c), j.put("v", 1).toString().toByteArray(Charsets.UTF_8))
    }

    private fun unavailable(site: String? = null, t: Throwable? = null) = SignInException(SignInCodes.UNAVAILABLE, site, cause = t)

    private inline fun <T> locked(site: String? = null, block: () -> T): T {
        try {
            return synchronized(SignInFiles.lock) { block() }
        } catch (e: SignInException) {
            throw e
        } catch (t: Throwable) {
            throw unavailable(site, t)
        }
    }

    private fun siteList(j: JSONObject): MutableList<Site> {
        val a = j.optJSONArray("sites") ?: return mutableListOf()
        return (0 until a.length()).mapNotNull { a.optJSONObject(it) }
            .map { Site(it.optString("site"), it.optLong("addedAt")) }.filter { it.site.isNotEmpty() }.toMutableList()
    }

    private fun putSites(j: JSONObject, sites: List<Site>) {
        j.put("sites", JSONArray(sites.map { JSONObject().put("site", it.site).put("addedAt", it.addedAt) }))
    }

    private fun strings(j: JSONObject, key: String): MutableList<String> {
        val a = j.optJSONArray(key) ?: return mutableListOf()
        return (0 until a.length()).map { a.optString(it) }.filter { it.isNotEmpty() }.toMutableList()
    }

    /** Every listed site, oldest first. */
    fun listSites(c: Context): List<Site> = synchronized(SignInFiles.lock) { siteList(readSites(c)).sortedBy { it.addedAt } }

    fun isListed(c: Context, site: String): Boolean = synchronized(SignInFiles.lock) { isListedLocked(c, site) }

    internal fun isListedLocked(c: Context, site: String): Boolean = siteList(readSites(c)).any { it.site == site }

    fun isDeclined(c: Context, site: String): Boolean = synchronized(SignInFiles.lock) { site in strings(readSites(c), "declined") }

    /** `YouAddSite`: adds [site], or does nothing if listed; takes it off the declined list; empties the read cache. */
    fun addSite(c: Context, site: String) {
        locked(site) {
            val j = readSites(c)
            val sites = siteList(j)
            if (sites.none { it.site == site }) sites.add(Site(site, System.currentTimeMillis()))
            putSites(j, sites)
            j.put("declined", JSONArray(strings(j, "declined").filter { it != site }))
            writeSites(c, j)
        }
        SignInFiles.clearReadCache(c)
    }

    /** The next-time question's No: the site goes on the declined list until you add it. */
    fun declineSite(c: Context, site: String) {
        locked(site) {
            val j = readSites(c)
            val d = strings(j, "declined")
            if (site !in d) d.add(site)
            j.put("declined", JSONArray(d))
            writeSites(c, j)
        }
    }

    /**
     * `YouStop`: removes [site] from the list and every queue grant for it, in one [SignInFiles.lock] section, then
     * empties the read cache. Returns whether the site was listed. (Expiring the browser's cookies is the caller's step,
     * through [SignInCookies.expire], with no lock held.)
     */
    fun removeSite(c: Context, site: String): Boolean {
        val was = locked(site) {
            val j = readSites(c)
            val sites = siteList(j)
            val had = sites.removeAll { it.site == site }
            putSites(j, sites)
            writeSites(c, j)
            SignInGrants.revokeLocked(c, site)
            had
        }
        SignInFiles.clearReadCache(c)
        return was
    }

    // ---- "signed in here" records and YouTube's stale flag ----

    fun hasHere(c: Context, site: String): Boolean = synchronized(SignInFiles.lock) { readSites(c).optJSONObject("here")?.has(site) == true }

    /** Records "signed in here" for [site] (the sign-in tab came back with a new cookie). */
    fun recordHere(c: Context, site: String) = locked(site) {
        val j = readSites(c)
        val here = j.optJSONObject("here") ?: JSONObject()
        here.put(site, System.currentTimeMillis())
        writeSites(c, j.put("here", here))
    }

    /** Drops the record for each of [sites]: a clear of their cookies, or a read with the browser that was refused. Never throws. */
    fun dropHere(c: Context, sites: Collection<String>) {
        try {
            synchronized(SignInFiles.lock) {
                val j = readSites(c)
                val here = j.optJSONObject("here") ?: return
                val gone = sites.filter { here.has(it) }
                if (gone.isEmpty()) return
                gone.forEach { here.remove(it) }
                writeSites(c, j.put("here", here))
            }
        } catch (_: Throwable) { }
    }

    /** Drops every record: `BrowserData.clear` with cookies, the fallback cleanup. Never throws. */
    fun dropAllHere(c: Context) {
        try {
            synchronized(SignInFiles.lock) {
                val j = readSites(c)
                val here = j.optJSONObject("here")
                if (here == null || here.length() == 0) return
                writeSites(c, j.put("here", JSONObject()))
            }
        } catch (_: Throwable) { }
    }

    /** YouTube's stale flag: yt-dlp warned the account cookies were rotated (set), or a later read or sign-in cleared it. */
    fun ytStale(c: Context): Boolean = synchronized(SignInFiles.lock) { readSites(c).optBoolean("ytStale", false) }

    fun setYtStale(c: Context, stale: Boolean) {
        try {
            synchronized(SignInFiles.lock) {
                val j = readSites(c)
                if (j.optBoolean("ytStale", false) == stale) return
                writeSites(c, j.put("ytStale", stale))
            }
        } catch (_: Throwable) { }
    }

    // ---- The imported cookies file ----

    data class FileInfo(val importedAt: Long, val sites: List<String>, val cookies: Int, val unreadable: Boolean)
    data class ImportResult(val sites: List<String>, val cookies: Int, val skipped: Int)

    private fun encFile(c: Context) = File(SignInFiles.dir(c), ENC)
    private fun infoFile(c: Context) = File(SignInFiles.dir(c), INFO)

    /**
     * An import writes two files that belong together. Both are staged under `.new` names first (each written whole, then
     * renamed into the staged name), then renamed over the real ones, the encrypted file first. A kill leaves one of:
     * only the staged encrypted file (the info never got staged: dropped, the old pair stays), both staged (rolled
     * forward), or only the staged info (the encrypted file already moved: rolled forward). Runs under the lock, before
     * anything reads the pair, and costs two `exists` checks when nothing is staged.
     */
    private fun settleImport(c: Context): Unit = synchronized(SignInFiles.lock) {
        val encNew = File(SignInFiles.dir(c), ENC + STAGED)
        val infoNew = File(SignInFiles.dir(c), INFO + STAGED)
        if (!encNew.exists() && !infoNew.exists()) return@synchronized Unit
        try {
            if (infoNew.isFile) {
                if (encNew.isFile && !encNew.renameTo(encFile(c))) throw java.io.IOException("rename failed")
                if (!infoNew.renameTo(infoFile(c))) throw java.io.IOException("rename failed")
            } else {
                encNew.delete()
            }
            Unit
        } catch (_: Throwable) {
            // Left staged: the next read tries again. The old pair is untouched until a rename succeeds.
            Unit
        }
    }

    /** Engine start: settles a half import, and deletes a day-old `.tmp` that a killed atomic write left behind. */
    fun sweepTmp(c: Context) {
        settleImport(c)
        com.maglev.engine.util.StaleTmp.sweep(SignInFiles.dir(c), listOf(".json.tmp", ".enc.tmp", ".new.tmp"))
    }

    /** What `cookies.json` says (no values), or null when nothing was imported. */
    fun fileInfo(c: Context): FileInfo? = synchronized(SignInFiles.lock) {
        settleImport(c)
        val text = SignInFiles.readText(infoFile(c))
        if (text == null) {
            null
        } else try {
            val j = JSONObject(text)
            FileInfo(j.optLong("importedAt"), strings(j, "sites"), j.optInt("cookies"), j.optBoolean("unreadable", false))
        } catch (_: Throwable) { null }
    }

    /** True when the imported file covers [site] (readable or not: an unreadable file still ends the read on `SIGN_IN_FILE_UNREADABLE`). */
    fun fileCovers(c: Context, site: String): Boolean = fileInfo(c)?.sites?.contains(site) == true

    private class MissingKey : Exception()

    private fun secretKey(create: Boolean): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = try {
            ks.getKey(ALIAS, null) as? SecretKey
        } catch (e: UnrecoverableKeyException) {
            // A key that is lost for good: importing again starts a new one.
            if (!create) throw e
            ks.deleteEntry(ALIAS)
            null
        }
        if (existing != null) return existing
        if (!create) throw MissingKey()
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) spec.setUnlockedDeviceRequired(false)
        gen.init(spec.build())
        return gen.generateKey()
    }

    private fun encrypt(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey(create = true))
        return cipher.iv + cipher.doFinal(plain)
    }

    private fun decrypt(raw: ByteArray): ByteArray {
        if (raw.size <= IV_BYTES + GCM_TAG_BITS / 8) throw AEADBadTagException("short")
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(create = false), GCMParameterSpec(GCM_TAG_BITS, raw, 0, IV_BYTES))
        return cipher.doFinal(raw, IV_BYTES, raw.size - IV_BYTES)
    }

    /**
     * The imported cookies, decrypted. A file that can't be opened for good (`AEADBadTagException`,
     * `KeyPermanentlyInvalidatedException`, or the key is gone) is deleted, `cookies.json` says `unreadable: true`, and this
     * throws `SIGN_IN_FILE_UNREADABLE`. Any other Keystore or I/O error is `SIGN_IN_UNAVAILABLE` and the file is kept.
     * No file at all is an empty list.
     */
    fun readFileCookies(c: Context): List<Cookie> {
        val raw: ByteArray = synchronized(SignInFiles.lock) {
            settleImport(c)
            val enc = encFile(c)
            if (!enc.isFile) {
                if (fileInfo(c)?.unreadable == true) throw SignInException(SignInCodes.FILE_UNREADABLE, source = SignInSource.FILE)
                return emptyList()
            }
            try { enc.readBytes() } catch (t: Throwable) { throw unavailable(t = t) }
        }
        // The Keystore call holds no lock: the Keystore can take its time.
        val plain = try {
            decrypt(raw)
        } catch (_: AEADBadTagException) {
            markUnreadable(c)
            throw SignInException(SignInCodes.FILE_UNREADABLE, source = SignInSource.FILE)
        } catch (_: KeyPermanentlyInvalidatedException) {
            markUnreadable(c)
            throw SignInException(SignInCodes.FILE_UNREADABLE, source = SignInSource.FILE)
        } catch (_: MissingKey) {
            markUnreadable(c)
            throw SignInException(SignInCodes.FILE_UNREADABLE, source = SignInSource.FILE)
        } catch (t: Throwable) {
            throw unavailable(t = t)
        }
        return try {
            parseNetscape(String(plain, Charsets.UTF_8), nowSec = 0).cookies
        } catch (_: SignInException) {
            markUnreadable(c)
            throw SignInException(SignInCodes.FILE_UNREADABLE, source = SignInSource.FILE)
        }
    }

    private fun markUnreadable(c: Context) {
        try {
            synchronized(SignInFiles.lock) {
                val old = fileInfo(c)
                encFile(c).delete()
                val j = JSONObject().put("importedAt", old?.importedAt ?: 0).put("sites", JSONArray(old?.sites ?: emptyList<String>()))
                    .put("cookies", old?.cookies ?: 0).put("unreadable", true)
                SignInFiles.writeAtomic(infoFile(c), j.toString().toByteArray(Charsets.UTF_8))
            }
        } catch (_: Throwable) { }
    }

    /** `signInRemoveCookies`: removes the whole file. `SIGN_IN_UNAVAILABLE` if it can't be removed. */
    fun removeFile(c: Context) {
        locked {
            val e = encFile(c)
            val i = infoFile(c)
            File(SignInFiles.dir(c), ENC + STAGED).delete()
            File(SignInFiles.dir(c), INFO + STAGED).delete()
            if ((e.exists() && !e.delete()) || (i.exists() && !i.delete())) throw unavailable()
        }
        SignInFiles.clearReadCache(c)
    }

    // ---- The import parser (pure) ----

    data class Parsed(val cookies: List<Cookie>, val skipped: Int)

    private val HEADER_RE = Regex("^#\\s*(Netscape\\s+)?HTTP Cookie File", RegexOption.IGNORE_CASE)

    /**
     * Parses a Netscape `cookies.txt`: a BOM and CRLF are fine; the first non-blank line must be the header (as yt-dlp
     * requires); a `#HttpOnly_` prefix marks an HttpOnly cookie; other `#` lines and blank lines are skipped silently; a
     * data line needs 7 tab-separated fields, a numeric expiry and a name, else it counts as skipped; so does an expired
     * line when [nowSec] is above 0. Throws `COOKIES_FILE_TOO_BIG` over [MAX_LINES] lines, `COOKIES_FILE_JSON` for a JSON
     * export, `COOKIES_FILE_NOT_NETSCAPE` without the header. A later duplicate of (domain, path, name) replaces the earlier.
     */
    fun parseNetscape(textIn: String, nowSec: Long): Parsed {
        val text = textIn.removePrefix("﻿")
        val first = text.trimStart().firstOrNull()
        if (first == '[' || first == '{') throw SignInException(SignInCodes.FILE_JSON)
        val lines = text.split('\n')
        if (lines.size > MAX_LINES) throw SignInException(SignInCodes.FILE_TOO_BIG)
        val firstLine = lines.firstOrNull { it.trim().isNotEmpty() }?.trim() ?: throw SignInException(SignInCodes.FILE_NOT_NETSCAPE)
        if (!HEADER_RE.containsMatchIn(firstLine)) throw SignInException(SignInCodes.FILE_NOT_NETSCAPE)
        val out = LinkedHashMap<Triple<String, String, String>, Cookie>()
        var skipped = 0
        var headerSeen = false
        for (raw in lines) {
            var line = raw.trimEnd('\r')
            if (line.isBlank()) continue
            if (!headerSeen) { headerSeen = true; continue } // the header line itself
            var httpOnly = false
            if (line.startsWith("#HttpOnly_")) {
                httpOnly = true
                line = line.removePrefix("#HttpOnly_")
            } else if (line.trimStart().startsWith("#")) {
                continue
            }
            val f = line.split('\t')
            if (f.size != 7) { skipped++; continue }
            val expires = f[4].trim().toLongOrNull()
            var domain = f[0].trim().lowercase()
            val name = f[5]
            if (expires == null || expires < 0 || domain.isEmpty() || name.isEmpty()) { skipped++; continue }
            val sub = f[1].trim().equals("TRUE", ignoreCase = true)
            if (sub && !domain.startsWith(".")) domain = ".$domain"
            if (nowSec > 0 && expires != 0L && expires <= nowSec) { skipped++; continue }
            val ck = Cookie(domain, f[2].trim().ifEmpty { "/" }, name, f[6], expires, f[3].trim().equals("TRUE", ignoreCase = true), httpOnly)
            out[Triple(ck.domain, ck.path, ck.name)] = ck
        }
        return Parsed(out.values.toList(), skipped)
    }

    private fun readCapped(input: InputStream): ByteArray {
        val buf = ByteArrayOutputStream()
        val chunk = ByteArray(16 * 1024)
        while (true) {
            val n = input.read(chunk)
            if (n < 0) break
            buf.write(chunk, 0, n)
            if (buf.size() > MAX_BYTES) throw SignInException(SignInCodes.FILE_TOO_BIG)
        }
        return buf.toByteArray()
    }

    /**
     * `signInImportCookies`: reads [uri] (only `content://`), keeps the valid unexpired lines encrypted, replaces any
     * earlier file, and empties the read cache. Over 2 MB is `COOKIES_FILE_TOO_BIG`; a file that can't be opened is
     * `COOKIES_FILE_UNREADABLE`; the Keystore refusing is `SIGN_IN_UNAVAILABLE` (nothing is stored then).
     */
    fun importFromUri(c: Context, uri: String): ImportResult {
        val u = Uri.parse(uri)
        if (u.scheme != "content") throw SignInException(SignInCodes.FILE_UNREADABLE_IMPORT)
        val bytes = try {
            c.contentResolver.openInputStream(u)?.use { readCapped(it) } ?: throw SignInException(SignInCodes.FILE_UNREADABLE_IMPORT)
        } catch (e: SignInException) {
            throw e
        } catch (t: Throwable) {
            throw SignInException(SignInCodes.FILE_UNREADABLE_IMPORT, cause = t)
        }
        return importBytes(c, bytes)
    }

    internal fun importBytes(c: Context, bytes: ByteArray): ImportResult {
        if (bytes.size > MAX_BYTES) throw SignInException(SignInCodes.FILE_TOO_BIG)
        val parsed = parseNetscape(String(bytes, Charsets.UTF_8), System.currentTimeMillis() / 1000)
        if (parsed.cookies.isEmpty()) throw SignInException(SignInCodes.FILE_EMPTY)
        // Maglev stores only lines it built itself.
        val plain = ("# Netscape HTTP Cookie File\n" + parsed.cookies.joinToString("") { SignInCookies.toNetscapeLine(it) + "\n" })
            .toByteArray(Charsets.UTF_8)
        val sites = parsed.cookies.mapNotNull { SignInSites.siteOf(it.domain) }.distinct().sorted()
        val packed = try { encrypt(plain) } catch (t: Throwable) { throw unavailable(t = t) }
        locked {
            settleImport(c)
            val info = JSONObject().put("importedAt", System.currentTimeMillis()).put("sites", JSONArray(sites))
                .put("cookies", parsed.cookies.size).put("unreadable", false)
            // Stage both, then move both: a kill never leaves a new encrypted file beside the old info (see settleImport).
            val encNew = File(SignInFiles.dir(c), ENC + STAGED)
            val infoNew = File(SignInFiles.dir(c), INFO + STAGED)
            try {
                SignInFiles.writeAtomic(encNew, packed)
                SignInFiles.writeAtomic(infoNew, info.toString().toByteArray(Charsets.UTF_8))
            } catch (t: Throwable) {
                encNew.delete()
                infoNew.delete()
                throw t
            }
            settleImport(c)
            if (infoNew.exists() || encNew.exists()) throw unavailable()
        }
        SignInFiles.clearReadCache(c)
        return ImportResult(sites, parsed.cookies.size, parsed.skipped)
    }
}
