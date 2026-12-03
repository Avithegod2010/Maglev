package com.maglev.engine.videosites.signin

import android.content.Context
import android.system.Os
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.SecureRandom

/**
 * The cookies file of one read, and the one lock the whole sign-in package shares (specs/video-sites-cookies,
 * `SignInFiles.tla`). Each public function is one model action under [lock]:
 *
 * - [reserve] (`Reserve`): sweeps, records a fresh name in `run.json` and syncs it, and only then returns the name.
 * - [write] (`Write`): for the browser source refuses unless the private marker is clear and its epoch is the one the
 *   read saw, checks the read is still allowed, then creates the file 0600.
 * - [release] (`Release`): deletes the file, then its record.
 * - [sweep] (`Sweep`): deletes every file in `run/` that is not a live record of this process.
 *
 * Never call `CookieManager` while holding [lock], and never wait for the main thread under it. Everything sits in
 * `noBackupFilesDir/signin/`, which Auto Backup and device transfer skip.
 */
object SignInFiles {
    /** Shared by [PrivateMarker], [SignInGrants] and [SignInStore]. Held for disk work only. */
    val lock = Any()

    private const val DIR = "signin"
    private const val RUN_DIR = "run"
    private const val READS_DIR = "reads"
    private const val LEDGER = "run.json"
    private const val MODE_DIR = 448 // 0700
    private const val MODE_FILE = 384 // 0600

    // Declared first: an object's properties are set in the order they are written, and PROC below needs it. With the
    // order swapped, PROC ran randomHex while this was still null, the object failed to load, and every sign-in call
    // after that threw.
    private val random = SecureRandom()

    /** This process's id: a record of another process is a leftover. The same idea as `VideoJobs.PROC`. */
    val PROC: String = randomHex(8)

    internal fun randomHex(bytes: Int): String {
        val b = ByteArray(bytes)
        random.nextBytes(b)
        return b.joinToString("") { "%02x".format(it) }
    }

    /** `noBackupFilesDir/signin/`, created 0700. */
    fun dir(c: Context): File = File(c.applicationContext.noBackupFilesDir, DIR).also { ensureDir(it) }

    private fun runDir(c: Context): File = File(dir(c), RUN_DIR).also { ensureDir(it) }

    /** The read cache for reads with your account (same format as `files/video-reads/`). */
    fun readsDir(c: Context): File = File(dir(c), READS_DIR).also { ensureDir(it) }

    private fun ensureDir(d: File) {
        if (!d.isDirectory) d.mkdirs()
        try { Os.chmod(d.path, MODE_DIR) } catch (_: Throwable) { }
    }

    /** Writes [bytes] to a temp name, syncs, then renames, so Android closing Maglev leaves the old file or the new one. */
    internal fun writeAtomic(target: File, bytes: ByteArray) {
        val tmp = File(target.parentFile, target.name + ".tmp")
        FileOutputStream(tmp).use { out ->
            out.write(bytes)
            out.fd.sync()
        }
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw java.io.IOException("write failed")
        }
    }

    internal fun readText(f: File): String? = try { if (f.isFile) f.readText(Charsets.UTF_8) else null } catch (_: Throwable) { null }

    /** Deletes the cached reads that used your account. Called when the site list or the cookies file changes. */
    fun clearReadCache(c: Context) {
        try { readsDir(c).listFiles()?.forEach { it.delete() } } catch (_: Throwable) { }
    }

    // ---- The ledger (run.json): [{name, proc, at}] ----

    private fun readLedger(c: Context): MutableList<JSONObject> {
        val text = readText(File(dir(c), LEDGER)) ?: return mutableListOf()
        return try {
            val a = JSONArray(text)
            (0 until a.length()).mapNotNull { a.optJSONObject(it) }.toMutableList()
        } catch (_: Throwable) { mutableListOf() }
    }

    private fun writeLedger(c: Context, records: List<JSONObject>) {
        writeAtomic(File(dir(c), LEDGER), JSONArray(records).toString().toByteArray(Charsets.UTF_8))
    }

    private fun ledgerCoded(block: () -> Unit) {
        try { block() } catch (e: SignInException) { throw e } catch (t: Throwable) { throw SignInException(SignInCodes.UNAVAILABLE, cause = t) }
    }

    /** The file's absolute path, for `--cookies`. Only call it for a name [reserve] returned. */
    fun pathOf(c: Context, name: String): String = File(runDir(c), safeName(name)).absolutePath

    private fun safeName(name: String): String {
        require(name.matches(Regex("[0-9a-f]{32}\\.txt"))) { "bad name" }
        return name
    }

    /** `Reserve`. Sweeps first, then records a fresh name (128 random bits) and syncs the ledger before returning it. */
    fun reserve(c: Context): String {
        var name = ""
        ledgerCoded {
            synchronized(lock) {
                sweepLocked(c)
                name = randomHex(16) + ".txt"
                val records = readLedger(c)
                records.add(JSONObject().put("name", name).put("proc", PROC).put("at", System.currentTimeMillis()))
                writeLedger(c, records)
            }
        }
        return name
    }

    /**
     * `Write`. Creates the file for [name] with [lines] (the Netscape header first) and returns its path.
     *
     * For the browser source, refuses unless the private marker is still clear **and** its epoch is [epoch], the one
     * [PrivateMarker.forRead] returned: `SIGN_IN_PRIVATE`. Then checks [need] again for [site]: not met means nothing is
     * written and `SITE_NEEDS_LOGIN`. So a stop that lands after the first check is honoured here.
     */
    fun write(c: Context, name: String, site: String, lines: List<String>, source: SignInSource, epoch: Long, need: Need): String {
        var path = ""
        ledgerCoded {
            synchronized(lock) {
                if (source == SignInSource.BROWSER) {
                    val st = PrivateMarker.stateLocked(c)
                    if (st.dirty || st.epoch != epoch) throw SignInException(SignInCodes.PRIVATE, site, source)
                }
                if (!SignInGrants.allowsLocked(c, site, need)) throw SignInException(SignInCodes.NEEDS_LOGIN, site, source)
                if (readLedger(c).none { it.optString("name") == name && it.optString("proc") == PROC }) {
                    throw SignInException(SignInCodes.UNAVAILABLE, site, source)
                }
                val f = File(runDir(c), safeName(name))
                f.createNewFile()
                // 0600 right after creating it and before any byte is written.
                Os.chmod(f.path, MODE_FILE)
                FileOutputStream(f).use { out ->
                    out.write(("# Netscape HTTP Cookie File\n" + lines.joinToString("") { it + "\n" }).toByteArray(Charsets.UTF_8))
                    out.fd.sync()
                }
                path = f.absolutePath
            }
        }
        return path
    }

    /** `Release`, in the read's `finally`: deletes the file, then removes the record and syncs the ledger. Never throws. */
    fun release(c: Context, name: String) {
        try {
            synchronized(lock) {
                File(runDir(c), safeName(name)).delete()
                val records = readLedger(c)
                val kept = records.filter { it.optString("name") != name }
                if (kept.size != records.size) writeLedger(c, kept)
            }
        } catch (_: Throwable) { }
    }

    /**
     * `Sweep`, from `EngineHost`'s start and from every [reserve]: lists `run/` and deletes every file that is not in a
     * record of this process, then drops the records of other processes. Listing the folder (not only the ledger) is what
     * finds a file a yt-dlp process wrote back after its read ended.
     */
    fun sweep(c: Context) {
        try { synchronized(lock) { sweepLocked(c) } } catch (_: Throwable) { }
    }

    private fun sweepLocked(c: Context) {
        val records = readLedger(c)
        val mine = records.filter { it.optString("proc") == PROC }
        val live = mine.map { it.optString("name") }.toSet()
        runDir(c).listFiles()?.forEach { if (it.name !in live) it.delete() }
        if (mine.size != records.size) writeLedger(c, mine)
    }

    /** Names of the files in `run/` right now (for a check that a read leaves none behind). */
    fun runFiles(c: Context): List<String> = runDir(c).list()?.sorted() ?: emptyList()
}
