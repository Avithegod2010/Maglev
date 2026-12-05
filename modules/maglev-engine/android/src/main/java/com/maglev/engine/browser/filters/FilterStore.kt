package com.maglev.engine.browser.filters

import android.content.Context
import android.util.Log
import com.maglev.engine.NativeCore
import com.maglev.engine.browser.BrowserGovernance
import com.maglev.engine.lists.ListsUpdater
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * The browser's filter engine on the Kotlin side: the lists switched on, the generations on disk, the epoch, the swap
 * lock, the compile budget, the count of tries at start, and the update pipeline. Rust holds the engine pages read
 * (`native/maglev-core/src/filters`). Each step below is one action of `specs/filter-lists/FilterLists.tla`, named in
 * its comment; the model's rules are what this must keep.
 *
 * On disk, in `filesDir/browser/filters/`:
 * ```
 * gen-<n>/lists/<id>.txt   one generation: the list texts
 * gen-<n>/engine.bin       and the engine compiled from exactly the lists in manifest.json "engine"
 * gen-<n>/manifest.json    each text's "Updated" time, validators, rule counts and checksum
 * current                  names the generation in use; replaced with one atomic rename, under the lock
 * tries                    compiles started at start since an engine last went live
 * staging-<epoch>/         a job's texts and engine; deleted at every start and when the job is given up
 * ```
 * A generation is whole before the rename of `current` and after it, so Android can close Maglev at any step.
 *
 * Every job reads the epoch when it starts. A switch, a page that stopped waiting, or a compile that failed or ran out
 * of time adds one, so every running job is stale: a compile in Rust can't be stopped, but its result can only go
 * live under [lock] while its epoch is still the current one, so a stale job deletes its files and ends.
 */
object FilterStore {
    /**
     * The longest a page waits for an engine, and the longest a compile may take before it counts as failed. The APK's
     * texts are the exception: they compile with no limit.
     */
    const val BUDGET_MS = 10_000L
    private const val DEBOUNCE_MS = 500L
    /** Starts whose compile never finished before the APK's texts are used instead. */
    private const val MAX_TRIES = 2
    /** A list may add or remove at most this share of its rules in one update (more as its copy ages)... */
    private const val CHANGE_CAP = 0.05

    /** The share of unreadable lines a catalog list's first download may have. */
    private const val FIRST_CATALOG_UNREADABLE = 0.25
    /** ...unless its own host has served such a change for this long. */
    private const val CAP_GRACE_MS = 3 * 24 * 60 * 60 * 1000L
    private const val DAY_MS = 24 * 60 * 60 * 1000L
    /** The cap grows by this much for every day the copy in use is old. */
    private const val AGE_CAP_PER_DAY = 0.01
    private const val TAG = "MaglevFilters"
    private const val PREFS = "maglev_filters"
    private const val RESOURCES_ASSET = "filter-resources.json"
    private const val ASSETS = "filters"

    /** One list's text in a generation. */
    private data class Meta(
        val updatedAt: Long?,
        val etag: String?,
        val lastModified: String?,
        val rules: Int,
        val bad: Int,
        val sha: String,
        /** The text came with the APK, so it is as old as the build. */
        val apk: Boolean = false,
    ) {
        fun toJson(): JSONObject = JSONObject().put("updatedAt", updatedAt ?: JSONObject.NULL)
            .put("etag", etag ?: JSONObject.NULL).put("lastModified", lastModified ?: JSONObject.NULL)
            .put("rules", rules).put("bad", bad).put("sha", sha).put("apk", apk)

        companion object {
            fun of(o: JSONObject) = Meta(
                if (o.isNull("updatedAt")) null else o.optLong("updatedAt"),
                if (o.isNull("etag")) null else o.optString("etag"),
                if (o.isNull("lastModified")) null else o.optString("lastModified"),
                o.optInt("rules"), o.optInt("bad"), o.optString("sha"), o.optBoolean("apk"),
            )
        }
    }

    /** A generation: its folder, its texts ([lists], the model's `have`) and the lists its engine holds. */
    private class Gen(val dir: File, val lists: Map<String, Meta>, val engine: Set<String>) {
        val have: Set<String> get() = lists.keys
        fun text(id: String) = File(File(dir, "lists"), "$id.txt")
        val engineFile get() = File(dir, "engine.bin")
    }

    /** What the checks made of one downloaded text: used, refused (and why it matters to the row), or held back. */
    private sealed class Checked {
        class Ok(val rules: Int, val bad: Int) : Checked()
        object Refused : Checked()
        /** Not wrong, only a bigger change than the copy in use's age explains: the copy stays and nothing is shown. */
        object Held : Checked()
    }

    /** A list text that passed its checks, waiting in a staging folder. */
    private class Staged(val meta: Meta)

    // java.lang.Object, not Any: pages wait on it (wait/notifyAll) for the engine they need.
    private val lock = java.lang.Object()
    private var app: Context? = null
    private var started = false
    private var epoch = 0L
    private var active: Gen? = null

    /** Moves each time an engine goes live, so what was worked out from the old one (the cosmetic cache) is dropped. */
    @Volatile var engineSerial = 0L
        private set
    private var enabled: Set<String> = FilterCatalog.bundledIds
    private var custom: Map<String, String> = emptyMap()
    /** The switched-on lists of uBlock Origin's catalog: id to (address, format). Sent by JS and saved with the switches. */
    private var catalog: Map<String, Pair<String, String>> = emptyMap()
    /** Catalog lists Maglev switched on itself (not a tap): their first download that fails is retried, not undone. */
    private var quiet: Set<String> = emptySet()
    /** The current epoch's job: idle, fetch, compile or test. */
    private var job = "idle"
    private var jobKind = ""
    /** The running compile is of the APK's texts alone, which CI proved build (the model's FloorCompile). */
    private var jobFloor = false
    /** The APK's texts themselves failed to compile (only a broken build can do that): pages show "Blocking couldn't start". */
    private var floorFailed = false
    private var want: Set<String> = emptySet()
    private var downloading: Set<String> = emptySet()
    /** A first download that didn't work: `download` (a host didn't answer) or `refused` (its text failed a check). */
    private var failedFirst: Map<String, String> = emptyMap()
    private var failedUpdate: Set<String> = emptySet()
    /** Lists switched on whose first download is held back by Wi-Fi only, VPN only or "Update lists automatically". */
    private var waiting: Set<String> = emptySet()
    private var reverted: List<String>? = null
    private var revertCount = 0
    private var lastUpdate: Map<String, Any?>? = null

    /** Receives every status change (the module sends it to JS as `onFilterStatus`). */
    @Volatile var listener: ((Map<String, Any?>) -> Unit)? = null

    private val pool = Executors.newCachedThreadPool { r -> Thread(r, "maglev-filters").apply { isDaemon = true } }
    private val timer = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "maglev-filters-timer").apply { isDaemon = true } }
    private var pendingApply: ScheduledFuture<*>? = null
    /** The switches [pendingApply] will apply, so a page can apply them at once instead of waiting out the debounce. */
    private var pendingNext: Set<String>? = null

    private fun root(c: Context) = File(c.filesDir, "browser/filters")

    // region Start (the model's Start and Load)

    /** Loads or compiles the first engine in the background, once per process. Safe from any thread. */
    fun warm(context: Context) {
        synchronized(lock) {
            if (started) return
            started = true
            app = context.applicationContext
            readPrefs(context.applicationContext)
        }
        if (!NativeCore.loaded) return
        pool.execute {
            try {
                startUp()
            } catch (t: Throwable) {
                Log.w(TAG, "start failed: ${t.message}")
                synchronized(lock) { if (active == null && job == "idle") startCompileLocked("start", floor = true) }
            }
        }
    }

    private fun startUp() {
        val c = app ?: return
        val root = root(c)
        root.mkdirs()
        // Staging left by a process Android closed: the generation in use is whole without it.
        root.listFiles()?.forEach { if (it.name.startsWith("staging-")) it.deleteRecursively() }
        loadResources(c)
        val gen = readCurrent(root)
        root.listFiles()?.forEach { if (it.isDirectory && it.name.startsWith("gen-") && it != gen?.dir) it.deleteRecursively() }
        if (gen != null) {
            val target = synchronized(lock) { enabled intersect gen.have }
            // engine.bin is loaded only when it was built from exactly the lists switched on now.
            if (gen.engine == target && gen.engineFile.isFile) {
                var loaded = false
                // The model's Load is one step: the check that nothing else started and the load itself are under one
                // lock, so Rust never holds an engine that Kotlin doesn't know about.
                synchronized(lock) {
                    if (active == null && job == "idle") {
                        val r = JSONObject(NativeCore.nativeFiltersLoad(gen.engineFile.path, -1))
                        if (r.optBoolean("ok")) {
                            active = gen
                            engineSerial++
                            writeTries(c, 0)
                            afterLiveLocked()
                            lock.notifyAll()
                            loaded = true
                        } else {
                            Log.i(TAG, "engine.bin not usable (${r.optString("code")}), compiling the stored texts")
                        }
                    }
                }
                if (loaded) {
                    Log.i(TAG, "engine loaded: ${gen.engine.size} lists")
                    emit()
                    return
                }
            }
        }
        synchronized(lock) {
            // A page that waited a whole budget may already have started the APK's texts.
            if (active != null || job != "idle") return
            val tries = readTries(c)
            if (gen == null || tries >= MAX_TRIES) {
                // First launch has only the APK's texts; after two starts that never finished compiling, the stored
                // texts are left alone and the APK's are used.
                if (gen == null) writeTries(c, minOf(tries + 1, MAX_TRIES))
                startCompileLocked("start", floor = true)
            } else {
                writeTries(c, tries + 1)
                startCompileLocked("start", floor = false, base = gen)
            }
        }
        emit()
    }

    private fun readCurrent(root: File): Gen? = try {
        val name = File(root, "current").readText().trim()
        val dir = File(root, name)
        if (!name.startsWith("gen-") || !dir.isDirectory) null else readGen(dir)
    } catch (_: Exception) {
        null
    }

    private fun readGen(dir: File): Gen? = try {
        val m = JSONObject(File(dir, "manifest.json").readText())
        val lists = LinkedHashMap<String, Meta>()
        val lo = m.getJSONObject("lists")
        for (k in lo.keys()) if (File(File(dir, "lists"), "$k.txt").isFile) lists[k] = Meta.of(lo.getJSONObject(k))
        val ea = m.getJSONArray("engine")
        Gen(dir, lists, (0 until ea.length()).map { ea.getString(it) }.toSet())
    } catch (_: Exception) {
        null
    }

    // endregion

    // region Pages (RequestPage, OpenPage, PageTimeOut)

    /** An engine built from the lists switched on now is in use (the model's CanOpen). */
    private fun canOpenLocked(): Boolean {
        val a = active ?: return false
        return a.engine == (enabled intersect a.have)
    }

    /**
     * Called for every main-frame request before anything else. Waits for an engine built from the lists switched on
     * now, at most one budget. Then, with an engine in use, the change being applied is given up (the switches go
     * back) and the page opens on it; with none, Maglev drops to the APK's texts and keeps waiting for them as long as
     * they compile. Returns false only when they failed (a broken build): the page shows "Blocking couldn't start",
     * never an unblocked page.
     */
    fun awaitPage(context: Context): Boolean {
        if (!NativeCore.loaded) return true
        warm(context)
        // A switch still inside its 500 ms debounce applies now: a page opened right after a list is switched off must
        // not use that list.
        val next = synchronized(lock) {
            val n = pendingNext
            if (n != null) {
                pendingApply?.cancel(false)
                pendingApply = null
                pendingNext = null
            }
            n
        }
        if (next != null) applySwitches(next)
        var gaveUp = false
        synchronized(lock) {
            // "Try again" after the APK's texts failed: one more try of them.
            if (active == null && job == "idle" && floorFailed) {
                floorFailed = false
                startCompileLocked("start", floor = true)
            }
            var deadline = System.currentTimeMillis() + BUDGET_MS
            while (!canOpenLocked()) {
                val left = deadline - System.currentTimeMillis()
                if (left > 0) {
                    lock.wait(left)
                    continue
                }
                if (active != null) {
                    // PageTimeOut with an engine in use.
                    Log.w(TAG, "a page waited one budget for $jobKind; giving the change up")
                    giveUpLocked()
                    revertLocked()
                    idleLocked()
                    gaveUp = true
                    break
                }
                if (floorFailed) return false
                if (jobFloor && (job == "compile" || job == "test")) {
                    // The APK's texts are compiling and that never gives up (it is the only thing below them), so the
                    // page keeps waiting. Another page that woke at the same moment lands here too, right after the
                    // first one started that compile.
                    deadline = System.currentTimeMillis() + BUDGET_MS
                    continue
                }
                // PageTimeOut at start: the APK's texts, and one more budget.
                giveUpLocked()
                startCompileLocked("start", floor = true)
                deadline = System.currentTimeMillis() + BUDGET_MS
            }
        }
        if (gaveUp) emit()
        return true
    }

    /** True when [awaitPage] would return at once: an engine built from the lists switched on now is in use. */
    fun ready(): Boolean {
        if (!NativeCore.loaded) return true
        return synchronized(lock) { pendingNext == null && canOpenLocked() }
    }

    /** One request against the engine in use: 1 block, 0 allow, 2 a block overridden by an exception, -1 no engine, -2 an address it can't read. */
    fun check(url: String, sourceUrl: String, type: String, method: String): Int {
        if (!NativeCore.loaded) return -1
        return try {
            NativeCore.nativeFiltersCheck(url, sourceUrl, type, method)
        } catch (_: Throwable) {
            -1
        }
    }

    /**
     * Gives the engine the scriptlet and redirect resources the APK carries (`assets/filter-resources.json`, built in CI), so
     * every engine compiled or loaded afterwards has them. Missing is fine: scriptlets then inject nothing and a
     * `$redirect` is a plain block. Runs before the first engine load.
     */
    private fun loadResources(c: Context) {
        try {
            val dest = File(root(c), "filter-resources.json")
            c.assets.open(RESOURCES_ASSET).use { input -> dest.outputStream().use { input.copyTo(it) } }
            val r = JSONObject(NativeCore.nativeFiltersResources(dest.path))
            if (r.optBoolean("ok")) Log.i(TAG, "filter resources: ${r.optInt("count")}") else Log.w(TAG, "filter resources not usable: ${r.optString("code")}")
        } catch (_: java.io.FileNotFoundException) {
            Log.i(TAG, "no filter resources in this build")
        } catch (t: Throwable) {
            Log.w(TAG, "filter resources not loaded: ${t.message}")
        }
    }

    /** The body to answer a blocked request with when its rule is a `$redirect` whose resource is loaded: a `data:` URL, or null. */
    fun redirectFor(url: String, sourceUrl: String, type: String, method: String): String? {
        if (!NativeCore.loaded) return null
        return try {
            val r = JSONObject(NativeCore.nativeFiltersRedirect(url, sourceUrl, type, method))
            if (r.optBoolean("ok") && !r.isNull("redirect")) r.optString("redirect").takeIf { it.startsWith("data:") } else null
        } catch (_: Throwable) {
            null
        }
    }

    /** The address a main-frame GET should go to instead, when a `$removeparam` rule strips something, or null. */
    fun rewriteUrl(url: String, sourceUrl: String): String? {
        if (!NativeCore.loaded) return null
        return try {
            val r = JSONObject(NativeCore.nativeFiltersRewrite(url, sourceUrl))
            if (r.optBoolean("ok") && !r.isNull("url")) r.optString("url").takeIf { it.isNotEmpty() && it != url } else null
        } catch (_: Throwable) {
            null
        }
    }

    /** The cosmetic resources of one address, or null when no engine is in use yet or the call failed. Any thread. */
    fun cosmetic(url: String): JSONObject? {
        if (!NativeCore.loaded) return null
        return try {
            JSONObject(NativeCore.nativeFiltersCosmetic(url)).takeIf { it.optBoolean("ok") && it.optBoolean("ready") }
        } catch (_: Throwable) {
            null
        }
    }

    /** `{selectors}` for the classes and ids a page has (JSON arrays), or null. Any thread. */
    fun hiddenIds(classesJson: String, idsJson: String, exceptionsJson: String): JSONObject? {
        if (!NativeCore.loaded) return null
        return try {
            JSONObject(NativeCore.nativeFiltersHiddenIds(classesJson, idsJson, exceptionsJson)).takeIf { it.optBoolean("ok") }
        } catch (_: Throwable) {
            null
        }
    }

    // endregion

    // region Switches (Toggle)

    /**
     * The lists switched on and the addresses added before 1.4, from JS. Saved at once (the daily job and the next cold
     * start read them without JS); applied 500 ms after the last call, so quick taps make one rebuild.
     */
    fun configure(
        context: Context,
        enabledIds: Collection<String>,
        customLists: Map<String, String>,
        catalogLists: Map<String, Pair<String, String>> = emptyMap(),
        quietIds: Collection<String> = emptyList(),
    ) {
        warm(context)
        synchronized(lock) {
            custom = customLists.filter { (_, u) -> u.startsWith("https://", ignoreCase = true) }
            // Only an entry that FilterCatalog accepts (its id of the catalog's shape, https, a known format) counts.
            catalog = catalogLists.filter { (id, v) -> FilterCatalog.catalog(id, v.first, v.second) != null }
            quiet = quietIds.toSet()
            val next = enabledIds.filter { it in custom || it in catalog || FilterCatalog.builtIn(it) != null }.toSet()
            context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("enabled", JSONArray(next.toList()).toString())
                .putString("custom", JSONObject(custom).toString())
                .putString("catalog", JSONObject(catalog.mapValues { (_, v) -> JSONObject().put("url", v.first).put("format", v.second) }).toString())
                .apply()
            // A tap back to what is already applied cancels the change still waiting.
            pendingApply?.cancel(false)
            pendingApply = null
            pendingNext = null
            if (next == enabled) return
            pendingNext = next
            pendingApply = timer.schedule(Runnable { applyPending(next) }, DEBOUNCE_MS, TimeUnit.MILLISECONDS)
        }
    }

    private fun applyPending(next: Set<String>) {
        synchronized(lock) {
            // A page already applied it, or a newer tap replaced it.
            if (pendingNext !== next) return
            pendingNext = null
            pendingApply = null
        }
        applySwitches(next)
    }

    private fun applySwitches(next: Set<String>) {
        synchronized(lock) {
            if (next == enabled) return
            val before = enabled
            enabled = next
            reverted = null
            failedFirst = failedFirst.filterKeys { it in next }
            waiting = waiting intersect next
            val a = active
            if (a == null) {
                // No engine yet: the compile at start goes on and goes live; Swap applies the switches right after.
                Log.i(TAG, "switches changed before the first engine; applied after it")
            } else {
                val newOff = (next - before).filter { it !in a.have }.toSet()
                val otherChange = (before - next) + ((next - before) - newOff)
                if (otherChange.isEmpty() && newOff.isNotEmpty() && job == "idle") {
                    // A list that isn't on the phone: download it first; pages keep the engine in use until it is in.
                    // A list Maglev switched on itself (a default, the phone's region) is not a tap: it obeys "Update
                    // lists automatically" and stays on, retrying, if the first download fails.
                    startFetchLocked("download", newOff, user = newOff.any { it !in quiet })
                } else {
                    giveUpLocked()
                    startCompileLocked("rebuild", floor = false, base = a)
                }
            }
            lock.notifyAll()
        }
        emit()
    }

    /** After a failed or timed-out compile with an engine in use: the switches go back to that engine's lists. */
    private fun revertLocked() {
        val a = active ?: return
        val before = enabled
        enabled = a.engine + (enabled - (a.have + want))
        val changed = (before - enabled) + (enabled - before)
        if (changed.isNotEmpty()) {
            reverted = changed.toList()
            revertCount++
            app?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.putString("enabled", JSONArray(enabled.toList()).toString())?.apply()
            Log.w(TAG, "couldn't apply the change; switches back for $changed")
        }
    }

    // endregion

    // region Jobs

    /** Makes every running job stale (the model's GiveUp). */
    private fun giveUpLocked() {
        epoch++
        job = "idle"
    }

    private fun idleLocked() {
        job = "idle"
        jobKind = ""
        jobFloor = false
        want = emptySet()
    }

    /** When a job ends without a swap: rebuild if a switch left the engine behind (the model's EndJob). */
    private fun endJobLocked() {
        val a = active
        if (a != null && a.engine != (enabled intersect a.have)) startCompileLocked("rebuild", floor = false, base = a) else idleLocked()
    }

    /**
     * Starts a compile under the current epoch: of the APK's texts ([floor], the model's ToFloor), or of [base]'s texts
     * with [staged] ones put in their place. Runs on its own thread.
     */
    private fun startCompileLocked(kind: String, floor: Boolean, base: Gen? = null, staged: Map<String, Staged> = emptyMap()) {
        val e = epoch
        val have = if (floor) FilterCatalog.bundledIds else (base?.have ?: emptySet()) + staged.keys
        job = "compile"
        jobKind = kind
        jobFloor = floor && staged.isEmpty()
        if (jobFloor) floorFailed = false
        want = enabled intersect have
        val wantNow = want
        pool.execute { runCompile(e, kind, floor, base, staged, wantNow) }
    }

    /**
     * One compile job to its end. Returns `live`, `canary` (a downloaded text failed a canary), `failed` or `stale`.
     * When a switch changed while it compiled, the engine that was ready can't go live as it is: the job goes round
     * again in this same call with the switches as they are now, so its outcome is the last round's, and whoever
     * started it (Update now, say) hears the truth. A job that fails deletes its staging folder before it says so:
     * the next job of the same epoch starts in an empty one.
     */
    private fun runCompile(e: Long, kind: String, floor: Boolean, base: Gen?, staged: Map<String, Staged>, wantIds: Set<String>): String {
        val c = app ?: return "stale"
        var b = base
        var w = wantIds
        try {
            while (true) {
                val r = compileRound(e, kind, floor, b, staged, w)
                if (r != "behind") return r
                synchronized(lock) {
                    w = want
                    b = active
                }
            }
        } catch (t: Throwable) {
            Log.w(TAG, "the $kind compile threw: ${t.message}")
            File(root(c), "staging-$e").deleteRecursively()
            compileFailed(e, staged.isNotEmpty(), canary = false)
            return "failed"
        }
    }

    private fun compileRound(e: Long, kind: String, floor: Boolean, base: Gen?, staged: Map<String, Staged>, wantIds: Set<String>): String {
        val c = app ?: return "stale"
        val staging = File(root(c), "staging-$e")
        val lists = File(staging, "lists")
        val metas = LinkedHashMap<String, Meta>()
        try {
            lists.mkdirs()
            if (floor) {
                for (id in FilterCatalog.bundledIds) copyAsset(c, id, File(lists, "$id.txt"))?.let { metas[id] = it }
            } else if (base != null) {
                for ((id, m) in base.lists) {
                    if (id in staged) continue
                    linkOrCopy(base.text(id), File(lists, "$id.txt"))
                    metas[id] = m
                }
            }
            for ((id, s) in staged) metas[id] = s.meta
            // A build without one of its lists would give an engine that blocks less than the switches say, and
            // pages would open that way. That is the floor failing, not a smaller engine.
            if (floor && staged.isEmpty()) {
                val missing = wantIds.filter { it !in metas }
                if (missing.isNotEmpty()) throw IllegalStateException("the APK has no readable text for $missing")
            }
        } catch (t: Throwable) {
            Log.w(TAG, "couldn't stage the texts: ${t.message}")
            staging.deleteRecursively()
            compileFailed(e, staged.isNotEmpty(), canary = false)
            return "failed"
        }
        val specs = JSONArray()
        for (id in wantIds) {
            if (id !in metas) continue
            specs.put(JSONObject().put("id", id).put("path", File(lists, "$id.txt").path).put("format", formatOf(id)).put("trusted", id in FilterCatalog.trustedIds))
        }
        val out = File(staging, "engine.bin")
        val future = pool.submit<String> { NativeCore.nativeFiltersCompile(e, specs.toString(), out.path) }
        val answer = try {
            // The APK's texts are the floor: nothing sits below them, so a slow phone gets as long as it needs.
            if (floor && staged.isEmpty()) future.get() else future.get(BUDGET_MS, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            Log.w(TAG, "the $kind compile ran over its budget")
            // The compile keeps going in Rust; once it ends, whatever it kept is freed and its files deleted.
            pool.execute {
                try {
                    future.get()
                } catch (_: Throwable) {
                }
                NativeCore.nativeFiltersDrop(e)
                synchronized(lock) { if (e != epoch) staging.deleteRecursively() }
            }
            compileFailed(e, staged.isNotEmpty(), canary = false, overBudget = true)
            return "failed"
        } catch (t: Throwable) {
            Log.w(TAG, "the $kind compile failed: ${t.message}")
            staging.deleteRecursively()
            compileFailed(e, staged.isNotEmpty(), canary = false)
            return "failed"
        }
        val r = JSONObject(answer)
        if (!r.optBoolean("ok")) {
            val code = r.optString("code")
            Log.w(TAG, "the $kind compile was refused: $code ${r.optString("message")}")
            staging.deleteRecursively()
            val canary = code == "FILTERS_CANARY"
            compileFailed(e, staged.isNotEmpty(), canary = canary)
            return if (canary && staged.isNotEmpty()) "canary" else "failed"
        }
        Log.i(TAG, "compiled ${wantIds.size} lists for $kind in ${r.optLong("ms")} ms, ${r.optLong("bytes")} bytes")
        return swap(e, staging, metas, wantIds, staged, floor)
    }

    /**
     * The new engine was written, read back and passed the canaries (the model's Swap). Under the lock and only for
     * the current epoch: one rename promotes texts and engine together, then Rust swaps its pointer.
     */
    private fun swap(e: Long, staging: File, metas: Map<String, Meta>, built: Set<String>, staged: Map<String, Staged>, floor: Boolean): String {
        val c = app ?: return "stale"
        var stale = false
        var outcome = "live"
        synchronized(lock) {
            if (e != epoch) {
                stale = true
            } else {
                val have2 = metas.keys
                val behind = built != (enabled intersect have2)
                val a = active
                if (behind && a != null) {
                    // A switch changed the lists while this compiled: compile the switches now, in the same job. The staged
                    // texts stay in the staging folder, which the next round reuses.
                    job = "compile"
                    want = enabled intersect have2
                    return "behind"
                }
                val now = System.currentTimeMillis()
                val finalMetas = metas.mapValues { (id, m) -> if (id in staged) m.copy(updatedAt = now) else m }
                val promoted = promote(c, staging, finalMetas, built)
                if (promoted == null) {
                    outcome = "failed"
                    Log.w(TAG, "couldn't promote the new generation")
                    staging.deleteRecursively()
                    NativeCore.nativeFiltersDrop(e)
                    if (a == null) {
                        giveUpLocked()
                        floorOrHoldLocked(floor && staged.isEmpty())
                    } else {
                        revertLocked()
                        idleLocked()
                    }
                    lock.notifyAll()
                    return@synchronized
                }
                val r = JSONObject(NativeCore.nativeFiltersLoad(promoted.engineFile.path, e))
                if (!r.optBoolean("ok")) {
                    outcome = "failed"
                    Log.w(TAG, "the new engine didn't load: ${r.optString("code")}")
                    if (a == null) {
                        giveUpLocked()
                        floorOrHoldLocked(floor && staged.isEmpty())
                    } else {
                        revertLocked()
                        idleLocked()
                    }
                    lock.notifyAll()
                    return@synchronized
                }
                val old = active
                active = promoted
                engineSerial++
                writeTries(c, 0)
                failedUpdate = failedUpdate - staged.keys
                waiting = waiting - staged.keys
                failedFirst = failedFirst - staged.keys
                if (old != null && old.dir != promoted.dir) old.dir.deleteRecursively()
                if (behind) {
                    // Switched during the first compile: that engine is live, now build the switches.
                    startCompileLocked("rebuild", floor = false, base = promoted)
                } else {
                    afterLiveLocked()
                }
                lock.notifyAll()
            }
        }
        if (stale) {
            // ZombieEnds: a job of an older epoch is refused, and its files go.
            Log.i(TAG, "a given-up job finished; refused")
            staging.deleteRecursively()
            NativeCore.nativeFiltersDrop(e)
            return "stale"
        }
        emit()
        return outcome
    }

    /**
     * With no engine in use and the last job lost: compile the APK's texts, unless that job already was them (a full
     * disk, say). Then nothing below them is left, and pages show "Blocking couldn't start" with Try again instead of
     * compiling the same texts in a loop.
     */
    private fun floorOrHoldLocked(wasFloor: Boolean) {
        if (wasFloor) {
            idleLocked()
            floorFailed = true
        } else {
            startCompileLocked("start", floor = true)
        }
    }

    /** After an engine went live: a list switched on that isn't on the phone is fetched, else nothing runs. */
    private fun afterLiveLocked() {
        val a = active ?: return
        // A list that already failed to download waits for the daily update instead of being fetched at every start.
        // A list only the APK carries whose copy in use differs from the APK's (the app was updated) is taken again now.
        val outdated = enabled.filter { id ->
            val l = FilterCatalog.builtIn(id)
            val m = a.lists[id]
            l != null && l.bundled && !l.refresh && m != null && apkShaLocked(id)?.let { it != m.sha } == true
        }
        val missing = enabled - a.have - failedFirst.keys + outdated
        if (missing.isNotEmpty()) startFetchLocked("download", missing, user = false) else idleLocked()
    }

    /** The hash of the APK's copy of a list, read once per process: the APK can't change while it runs. */
    private val apkShas = HashMap<String, String?>()

    private fun apkShaLocked(id: String): String? = apkShas.getOrPut(id) {
        try {
            app?.assets?.open("$ASSETS/$id.txt")?.use { sha256(it.readBytes().toString(Charsets.UTF_8)) }
        } catch (_: Exception) {
            null
        }
    }

    /** A compile failed, was refused by a canary, or ran over its budget (RebuildFails, CanaryFails). */
    private fun compileFailed(e: Long, hadStaged: Boolean, canary: Boolean, overBudget: Boolean = false) {
        synchronized(lock) {
            if (e != epoch) return
            if (overBudget) giveUpLocked()
            val a = active
            val wasFloor = jobFloor
            when {
                a == null && wasFloor -> {
                    // The APK's texts themselves: nothing below them. Pages show "Blocking couldn't start".
                    Log.w(TAG, "the APK's lists didn't compile")
                    idleLocked()
                    floorFailed = true
                }
                a == null -> {
                    // At start: the APK's texts, which CI compiled with this adblock-rust.
                    if (!overBudget) giveUpLocked()
                    startCompileLocked("start", floor = true)
                }
                canary && hadStaged -> {
                    // A downloaded text stopped blocking known ads: drop it, keep the switches.
                    failedUpdate = failedUpdate + (jobStagedIds ?: emptySet())
                    idleLocked()
                    endJobLocked()
                }
                else -> {
                    revertLocked()
                    idleLocked()
                    if (hadStaged) endJobLocked()
                }
            }
            lock.notifyAll()
        }
        emit()
    }

    /** The lists the running update staged, for the "Couldn't update" rows when its canary fails. */
    private var jobStagedIds: Set<String>? = null

    // endregion

    // region Updates (StartUpdate, Fetch, AfterFetch)

    /** What one fetch job ended with, for Update now's line. */
    private class FetchOutcome {
        val failedHosts = LinkedHashSet<String>()
        val failed = LinkedHashSet<String>()
        val refused = LinkedHashSet<String>()
        var staged = 0
        var live = false
        var stale = false
    }

    /**
     * Update now, or the daily job: every list that is on, with conditional requests, the checks, one compile and the
     * canaries. Blocking. Answers the `UpdateResult` of the boundary page, or a failure envelope.
     */
    fun update(context: Context): Map<String, Any?> {
        warm(context)
        BrowserGovernance.blockedReason(context)?.let { return mapOf("ok" to false, "code" to "BLOCKED", "message" to it) }
        if (!NativeCore.loaded) return mapOf("ok" to false, "code" to "ENGINE_UNAVAILABLE", "message" to "The filter engine isn't available.")
        val (e, todo) = synchronized(lock) {
            // StartUpdate needs an engine in use and nothing else running; wait a little for a rebuild to end.
            val deadline = System.currentTimeMillis() + 3 * BUDGET_MS
            while (active == null || job != "idle") {
                val left = deadline - System.currentTimeMillis()
                if (left <= 0) return mapOf("ok" to false, "code" to "INVALID_STATE", "message" to "Blocking is busy. Try again in a moment.")
                lock.wait(left)
            }
            job = "fetch"
            jobKind = "update"
            epoch to enabled
        }
        emit()
        val outcome = try {
            runFetch(e, todo, "update")
        } catch (t: Throwable) {
            abortFetch(e, t)
            emit()
            return mapOf("ok" to false, "code" to "OTHER", "message" to "The update stopped unexpectedly. Try again.")
        }
        val result = resultOf(outcome)
        synchronized(lock) { if (!outcome.stale) lastUpdate = result }
        emit()
        return mapOf("ok" to true, "result" to result)
    }

    private fun resultOf(o: FetchOutcome): Map<String, Any?> = when {
        o.stale -> mapOf("kind" to "stopped", "lists" to emptyList<String>(), "hosts" to emptyList<String>())
        o.failed.isNotEmpty() -> mapOf("kind" to "failed", "lists" to o.failed.toList(), "hosts" to o.failedHosts.toList())
        o.refused.isNotEmpty() -> mapOf("kind" to "refused", "lists" to o.refused.toList(), "hosts" to emptyList<String>())
        o.live -> mapOf("kind" to "updated", "lists" to emptyList<String>(), "hosts" to emptyList<String>())
        else -> mapOf("kind" to "upToDate", "lists" to emptyList<String>(), "hosts" to emptyList<String>())
    }

    /** A first download of lists switched on that aren't on the phone, on its own thread. */
    private fun startFetchLocked(kind: String, all: Set<String>, user: Boolean) {
        // A download obeys the network rules like an update does. One nobody tapped (a list that came with the
        // migration, say) also waits for "Update lists automatically". The list stays switched on and is fetched by
        // the next daily update or Update now. A bundled list the phone has no copy of comes from the APK, which needs
        // no network, so it never waits.
        val local = all.filter { id -> listDef(id)?.let { fromApk(it, null) } == true }.toSet()
        val held = kind == "download" && app?.let { BrowserGovernance.blockedReason(it) != null || (!user && !ListsUpdater.autoOn(it)) } != false
        val ids = if (held) local else all
        if (held) {
            Log.i(TAG, "download of ${all - local} waits for the network rules")
            waiting = waiting + (all - local)
            if (ids.isEmpty()) {
                idleLocked()
                return
            }
        }
        waiting = waiting - ids
        val e = epoch
        job = "fetch"
        jobKind = kind
        jobFloor = false
        want = emptySet()
        // Taking a list from the APK is no download: its row doesn't say "Downloading".
        val remote = ids - local
        downloading = downloading + remote
        pool.execute {
            try {
                runFetch(e, ids, kind, user)
            } catch (t: Throwable) {
                abortFetch(e, t)
            }
            synchronized(lock) {
                downloading = downloading - remote
                lock.notifyAll()
            }
            emit()
        }
    }

    /** A fetch job threw something unexpected: its files go and the store is idle again, so nothing waits on it for ever. */
    private fun abortFetch(e: Long, t: Throwable) {
        Log.w(TAG, "the fetch job threw: ${t.message}")
        app?.let { File(root(it), "staging-$e").deleteRecursively() }
        synchronized(lock) {
            if (e == epoch && job != "idle") idleLocked()
            jobStagedIds = null
            lock.notifyAll()
        }
    }

    /**
     * Fetches [ids] into `staging-<e>`, checks each, and compiles them with the texts in use when any passed. Every
     * step first checks that [e] is still the current epoch: a switch gives the job up.
     */
    private fun runFetch(e: Long, ids: Set<String>, kind: String, user: Boolean = false): FetchOutcome {
        val c = app ?: return FetchOutcome().also { it.stale = true }
        val o = FetchOutcome()
        val staging = File(root(c), "staging-$e")
        File(staging, "lists").mkdirs()
        val base = synchronized(lock) { active }
        val staged = LinkedHashMap<String, Staged>()
        for (id in ids) {
            if (synchronized(lock) { e != epoch }) {
                o.stale = true
                staging.deleteRecursively()
                return o
            }
            val list = listDef(id) ?: continue
            val old = base?.lists?.get(id)
            val oldFile = base?.text(id)?.takeIf { old != null && it.isFile }
            if (fromApk(list, old)) {
                // The APK's copy, which CI compiled and ran the canaries on: no network, no download error, no checks.
                val target = File(File(staging, "lists"), "$id.txt")
                val m = copyAsset(c, id, target)
                if (m == null || (old != null && m.sha == old.sha)) {
                    target.delete()
                    if (m == null) Log.w(TAG, "$id: the APK has no readable copy")
                    continue
                }
                staged[id] = Staged(m)
                continue
            }
            try {
                val hasIncludes = oldFile != null && oldFile.useLines { lines -> lines.any { it.startsWith(FilterFetch.INCLUDE_MARK) } }
                val v = if (old != null && !hasIncludes) Validators(old.etag, old.lastModified) else null
                val f = FilterFetch.fetch(list, v, haveCopy = old != null, user = user)
                val text = f.text ?: continue // 304: nothing changes
                val sha = sha256(text)
                if (old != null && sha == old.sha) continue
                val target = File(File(staging, "lists"), "$id.txt")
                target.writeText(text)
                val checked = checkList(c, list, target, oldFile, old, f.mirror)
                if (checked !is Checked.Ok) {
                    if (checked is Checked.Refused) o.refused.add(id)
                    target.delete()
                    continue
                }
                staged[id] = Staged(Meta(null, f.validators?.etag, f.validators?.lastModified, checked.rules, checked.bad, sha))
            } catch (x: FetchException) {
                Log.w(TAG, "$id: ${x.code} ${x.message}")
                if (x.code == "NETWORK" || x.code == "HTTP_STATUS") {
                    o.failed.add(id)
                    x.host?.let { o.failedHosts.add(it) }
                } else {
                    o.refused.add(id)
                }
            } catch (t: Throwable) {
                Log.w(TAG, "$id: ${t.message}")
                o.failed.add(id)
            }
        }
        o.staged = staged.size
        val runCompileHere: Boolean
        synchronized(lock) {
            if (e != epoch) {
                o.stale = true
                staging.deleteRecursively()
                return o
            }
            if (kind == "update") failedUpdate = (failedUpdate - ids) + o.failed + o.refused
            if (kind == "download") {
                // A first download that failed says so on its row. Only a switch the user tapped goes back off; a list
                // that came with the migration stays on and is tried again with the next update. Done here, before the
                // compile, so the swap doesn't fetch the same list again straight away.
                val bad = (o.failed + o.refused) intersect enabled
                if (bad.isNotEmpty()) {
                    failedFirst = failedFirst + bad.associateWith { if (it in o.refused) "refused" else "download" }
                    if (user) switchOffLocked(bad)
                }
            }
            if (staged.isEmpty()) {
                // AfterFetch with nothing staged: rebuild if a switch left the engine behind, else idle.
                staging.deleteRecursively()
                endJobLocked()
                lock.notifyAll()
                runCompileHere = false
            } else {
                job = "compile"
                jobFloor = false
                jobStagedIds = staged.keys.toSet()
                want = enabled intersect ((base?.have ?: emptySet()) + staged.keys)
                runCompileHere = true
            }
        }
        if (!runCompileHere) {
            emit()
            return o
        }
        emit()
        val w = synchronized(lock) { want }
        when (runCompile(e, kind, floor = false, base = base, staged = staged, wantIds = w)) {
            "live" -> o.live = true
            "stale" -> o.stale = true
            // A canary failed, or the compile failed or ran out of time: the copies in use stay.
            else -> o.refused.addAll(staged.keys)
        }
        synchronized(lock) {
            jobStagedIds = null
            if (kind == "download" && !o.stale && !o.live && e == epoch) {
                // A downloaded list whose engine failed its canary is still off the phone.
                val bad = (staged.keys intersect enabled) - (active?.have ?: emptySet())
                if (bad.isNotEmpty()) {
                    failedFirst = failedFirst + bad.associateWith { "refused" }
                    if (user) switchOffLocked(bad)
                }
            }
        }
        return o
    }

    /**
     * Whether [list]'s text comes from the APK instead of the network: always for a list only the APK carries, and for
     * any bundled list the phone has no copy of yet (one added by an app update, whose stored texts predate it). Such a
     * list is on the phone as soon as it is compiled, and its row never shows a download error.
     */
    private fun fromApk(list: FilterList, old: Meta?): Boolean = list.bundled && (!list.refresh || old == null)

    /** A tapped switch whose first download failed goes back off, and the saved switches follow. */
    private fun switchOffLocked(ids: Set<String>) {
        enabled = enabled - ids
        app?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.putString("enabled", JSONArray(enabled.toList()).toString())?.apply()
    }

    /**
     * The checks on one downloaded text, after transport: shape (enough rules, few unreadable lines), shrink (not under
     * half the copy in use) and the change cap. Returns (rules, bad lines), or null when the text is refused.
     */
    private fun checkList(c: Context, list: FilterList, file: File, oldFile: File?, old: Meta?, mirror: Boolean): Checked {
        val r = JSONObject(NativeCore.nativeFiltersInspect(file.path, list.format, oldFile?.path ?: ""))
        if (!r.optBoolean("ok")) return Checked.Refused
        val rules = r.optInt("rules")
        val bad = r.optInt("bad_lines")
        val added = r.optInt("added")
        val removed = r.optInt("removed")
        if (rules < list.floor) {
            Log.w(TAG, "${list.id}: refused, $rules rules is under its floor of ${list.floor}")
            return Checked.Refused
        }
        // uBlock Origin's lists use options only uBlock Origin reads (`$urlskip` is 15% of uBO privacy), so the share of
        // unreadable lines is compared with the copy in use, not with a fixed 5%.
        val share = bad.toDouble() / (rules + bad).coerceAtLeast(1)
        val oldShare = old?.let { it.bad.toDouble() / (it.rules + it.bad).coerceAtLeast(1) } ?: 0.0
        // A catalog list's first download has no copy to compare with. uBlock Origin's URL tracking list alone has 6.7%
        // lines this engine can't read (`$removeparam` with no value, regex values) and its privacy list 15.7%, yet both
        // are sound, so that first copy gets a wider allowance; later copies are held to the one in use.
        val firstCatalog = old == null && list.pinnedFirst
        if (share > (if (firstCatalog) FIRST_CATALOG_UNREADABLE else maxOf(0.05, oldShare + 0.05))) {
            Log.w(TAG, "${list.id}: refused, ${"%.1f".format(share * 100)}% unreadable lines")
            return Checked.Refused
        }
        if (old != null && rules * 2 < old.rules) {
            Log.w(TAG, "${list.id}: refused, $rules rules is under half of the ${old.rules} in use")
            return Checked.Refused
        }
        val prefs = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        // A text from the APK is as old as the build, and lists change every day: its first update is whatever the
        // list became since, so the cap doesn't apply to it. For a downloaded copy the cap grows with its age, a point
        // a day, so a phone that was off for a month isn't held up by a month of ordinary edits.
        val ageDays = old?.updatedAt?.let { ((now - it) / DAY_MS).coerceAtLeast(0) } ?: 0L
        val cap = CHANGE_CAP + AGE_CAP_PER_DAY * ageDays
        if (old != null && !old.apk && old.rules > 0 && (added + removed).toDouble() / old.rules > cap) {
            Log.w(TAG, "${list.id}: ${added} rules added and ${removed} removed, over the change cap of ${"%.0f".format(cap * 100)}%")
            logDiffSample(list.id, file, oldFile)
            // A copy from jsDelivr's pinned commit is only a fallback for the list's own host, so it never passes the cap
            // alone; for a catalog list it IS the route (pinnedFirst), and waits out the same three days as any other.
            if (mirror && !list.pinnedFirst) return Checked.Held
            val since = prefs.getLong("capSince.${list.id}", 0L)
            if (since == 0L) {
                prefs.edit().putLong("capSince.${list.id}", now).apply()
                return Checked.Held
            }
            // The same kind of change, served by the list's own host for three days: a real rewrite, accepted.
            if (now - since < CAP_GRACE_MS) return Checked.Held
            Log.i(TAG, "${list.id}: over the change cap for three days from its own host; accepted")
        }
        prefs.edit().remove("capSince.${list.id}").apply()
        return Checked.Ok(rules, bad)
    }

    /** The first 50 rules added and removed, into the debug log, so a report shows what changed. */
    private fun logDiffSample(id: String, file: File, oldFile: File?) {
        if (oldFile == null) return
        try {
            val now = file.readLines().filter { it.isNotBlank() && !it.startsWith("!") }.toHashSet()
            val before = oldFile.readLines().filter { it.isNotBlank() && !it.startsWith("!") }.toHashSet()
            Log.i(TAG, "$id added: ${(now - before).take(50)}")
            Log.i(TAG, "$id removed: ${(before - now).take(50)}")
        } catch (_: Throwable) {
        }
    }

    // endregion

    // region The blocked page

    /**
     * Which list holds a rule that blocks [host] as a page, for the blocked page's "is on <list>". The engine says only
     * whether to block (it keeps no source unless every rule's text is kept, which would cost megabytes), so this looks
     * for the usual page rules (`||host^`, `||host^$doc`, a hosts line) for the host and its parents in the texts in
     * use. Null when none is found; the page then says "one of your filter lists". Off the main thread: it reads files.
     */
    fun listFor(host: String?): String? {
        if (host.isNullOrEmpty()) return null
        val a = synchronized(lock) { active } ?: return null
        val names = ArrayList<String>()
        var h = host.lowercase().trimEnd('.')
        while (h.contains('.')) {
            names.add(h)
            h = h.substringAfter('.')
        }
        // The strings a rule for one of these names starts or ends with, made once, not for every line of 7 MB of lists.
        val starts = names.flatMap { listOf("||$it^", "||$it\$") }
        val ends = names.map { " $it" }
        val order = FilterCatalog.reasonOrder + (a.engine - FilterCatalog.reasonOrder.toSet())
        for (id in order) {
            if (id !in a.engine) continue
            val f = a.text(id)
            if (!f.isFile) continue
            try {
                val found = f.useLines { lines ->
                    lines.any { line ->
                        // Most lines are not a page rule at all; "||" and a hosts line's address are cheap to test first.
                        (line.startsWith("||") && starts.any { line.startsWith(it) }) ||
                            ends.any { line.endsWith(it) } || names.any { line == it }
                    }
                }
                if (found) return id
            } catch (_: Throwable) {
            }
        }
        return null
    }

    // endregion

    // region Status

    fun status(): Map<String, Any?> = synchronized(lock) { statusLocked() }

    private fun statusLocked(): Map<String, Any?> {
        val a = active
        val state = when {
            a == null -> "starting"
            job == "idle" -> "ready"
            jobKind == "update" -> "updating"
            // A first download keeps the engine in use: a page opens on it and doesn't wait for the download or its compile.
            jobKind == "download" -> "ready"
            else -> "applying"
        }
        val ids = FilterCatalog.builtIn.map { it.id } + custom.keys + catalog.keys
        val lists = ids.map { id ->
            mapOf(
                "id" to id,
                "url" to (custom[id] ?: catalog[id]?.first ?: FilterCatalog.builtIn(id)?.url),
                "custom" to (id in custom),
                "on" to (id in enabled),
                "onPhone" to (a?.lists?.containsKey(id) == true),
                "updatedAt" to a?.lists?.get(id)?.updatedAt?.toDouble(),
                "rules" to a?.lists?.get(id)?.rules?.toDouble(),
                "downloading" to (id in downloading),
                "failed" to when (id) {
                    in failedFirst -> failedFirst[id]
                    in waiting -> "waiting"
                    in failedUpdate -> "update"
                    else -> null
                },
            )
        }
        return mapOf(
            "ok" to true,
            "state" to state,
            "lists" to lists,
            "reverted" to reverted,
            "revertCount" to revertCount,
            "lastUpdate" to lastUpdate,
        )
    }

    private fun emit() {
        val l = listener ?: return
        try {
            l(status())
        } catch (_: Throwable) {
        }
    }

    // endregion

    // region Files and prefs

    private fun readPrefs(c: Context) {
        val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        try {
            p.getString("enabled", null)?.let { s ->
                val a = JSONArray(s)
                enabled = (0 until a.length()).map { a.getString(it) }.toSet()
            }
            p.getString("custom", null)?.let { s ->
                val o = JSONObject(s)
                custom = o.keys().asSequence().associateWith { o.getString(it) }
            }
            p.getString("catalog", null)?.let { s ->
                val o = JSONObject(s)
                catalog = o.keys().asSequence().mapNotNull { id ->
                    val e = o.optJSONObject(id) ?: return@mapNotNull null
                    id to (e.optString("url") to e.optString("format"))
                }.filter { (id, v) -> FilterCatalog.catalog(id, v.first, v.second) != null }.toMap()
            }
        } catch (_: Exception) {
            // Unreadable: the defaults, as on a fresh install.
        }
    }

    private fun listDef(id: String): FilterList? = FilterCatalog.builtIn(id)
        ?: custom[id]?.let { FilterCatalog.custom(id, it) }
        ?: catalog[id]?.let { FilterCatalog.catalog(id, it.first, it.second) }

    private fun formatOf(id: String) = listDef(id)?.format ?: "standard"

    private fun readTries(c: Context): Int = try {
        File(root(c), "tries").readText().trim().toInt()
    } catch (_: Exception) {
        0
    }

    private fun writeTries(c: Context, n: Int) {
        try {
            writeAtomic(File(root(c), "tries"), n.toString().toByteArray())
        } catch (_: Exception) {
        }
    }

    /** The APK's copy of a list into [dest], with its "Updated" time from its first line. Null when the APK has none. */
    private fun copyAsset(c: Context, id: String, dest: File): Meta? = try {
        c.assets.open("$ASSETS/$id.txt").use { input -> FileOutputStream(dest).use { input.copyTo(it) } }
        val first = dest.bufferedReader().use { it.readLine() } ?: ""
        val at = first.removePrefix("! maglev-updated-at:").trim().toLongOrNull()?.takeIf { first.startsWith("! maglev-updated-at:") }
        val r = JSONObject(NativeCore.nativeFiltersInspect(dest.path, formatOf(id), ""))
        Meta(at, null, null, r.optInt("rules"), r.optInt("bad_lines"), sha256(dest.readText()), apk = true)
    } catch (_: Exception) {
        null
    }

    private fun linkOrCopy(src: File, dest: File) {
        try {
            android.system.Os.link(src.path, dest.path)
        } catch (_: Throwable) {
            src.copyTo(dest, overwrite = true)
        }
    }

    /** Renames the staging folder to the next generation and points `current` at it (one atomic rename). */
    private fun promote(c: Context, staging: File, metas: Map<String, Meta>, built: Set<String>): Gen? = try {
        val root = root(c)
        val n = (root.listFiles()?.mapNotNull { it.name.removePrefix("gen-").toLongOrNull() }?.maxOrNull() ?: 0L) + 1
        val lists = JSONObject()
        for ((id, m) in metas) lists.put(id, m.toJson())
        val manifest = JSONObject().put("engine", JSONArray(built.toList())).put("lists", lists)
        writeAtomic(File(staging, "manifest.json"), manifest.toString().toByteArray())
        val dir = File(root, "gen-$n")
        if (!staging.renameTo(dir)) throw IllegalStateException("rename failed")
        writeAtomic(File(root, "current"), "gen-$n".toByteArray())
        Gen(dir, metas, built)
    } catch (t: Throwable) {
        Log.w(TAG, "promote failed: ${t.message}")
        null
    }

    private fun writeAtomic(target: File, bytes: ByteArray) {
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, target.name + ".tmp")
        FileOutputStream(tmp).use { out ->
            out.write(bytes)
            out.flush()
            out.fd.sync()
        }
        if (!tmp.renameTo(target)) {
            tmp.delete()
            throw IllegalStateException("rename failed")
        }
    }

    private fun sha256(text: String): String {
        val d = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
        return d.joinToString("") { "%02x".format(it) }
    }

    // endregion
}
