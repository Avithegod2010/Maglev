package com.maglev.engine.browser

import android.content.Context
import android.os.StatFs
import android.util.Log
import android.webkit.JavascriptInterface
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.UUID
import kotlin.concurrent.thread

/** A file the page built that now sits in Maglev's hands, ready for the download sheet. */
class ReadyFile(val url: String, val name: String, val mime: String, val size: Long, val installer: Boolean)

/** What [PageFileJobs] needs from the browser view. The calls marked main thread are only made there. */
interface PageFileHost {
    val context: Context
    fun alive(): Boolean
    /** Main thread. Did the user just ask for a download (a tap on this page)? [consume] uses up that tap. */
    fun userAsked(consume: Boolean): Boolean
    /** Main thread. Runs [js] in the page; [done] gets the script's result text. */
    fun runJs(js: String, done: ((String?) -> Unit)? = null)
    /** Main thread. */
    fun ready(f: ReadyFile)
    /** Main thread. One of the file notes the screen words: fileBusy, fileFailed, fileTooBig, fileNoSpace. */
    fun note(kind: String)
    fun post(r: () -> Unit)
    /** One line for a tester reading logcat; only pull request builds write it, so the released app stays quiet. */
    fun trace(line: String)
}

/**
 * Saves files a page builds itself: a Download or Export button that makes a blob: or data: address. Only the page can
 * read a blob: address, so a small script in the page reads the file in slices and passes each to [PageFileBridge],
 * which appends it to a temporary file; the finished file is then handed to the download sheet through [HandOver].
 * A data: address is decoded here. Both honour the download hold rule: nothing is copied unless the user just tapped.
 * One job per address; a job is dropped, with its partial file, when the page navigates or the tab closes.
 *
 * The page can see everything its own scripts see, so the view key and the per-job secret keep honest mistakes apart
 * (a stale script, a second frame); they are not a security boundary against the page. The real gate is the tap rule:
 * nothing is copied unless the user just tapped, and the user still sees the save sheet before anything is saved.
 * Known limit: a blob made in another site's frame, or a page whose content policy forbids reading blob: addresses,
 * cannot be read from here, so those downloads end with the "couldn't save" note.
 */
class PageFileJobs(private val host: PageFileHost) {
    private enum class State { PENDING, ACTIVE }

    private class Job(val id: String, val url: String, val name: String, val mime: String, val size: Long) {
        var part: File? = null
        var out: OutputStream? = null
        var written = 0L
        var state = State.PENDING
        /** Handed to the page with the go-ahead; later slices of this job must carry it. */
        val secret: String = UUID.randomUUID().toString().replace("-", "")
    }

    /** The key the page script sends with each call. A new page gets the script again, so one key per view is enough. */
    private val key = UUID.randomUUID().toString().replace("-", "")
    private val lock = Any()
    private val jobs = HashMap<String, Job>()
    private val recent = HashMap<String, Long>()
    private val granted = HashMap<String, Long>()
    private var hintName: String? = null
    private var hintAt = 0L

    val bridge = PageFileBridge(this)

    /** The script that hooks a[download] clicks and reads blobs for the page. Safe to run again in the same page. */
    fun script(): String = HOOK_JS.replace("%KEY%", key)

    // region From the page (bridge threads)

    internal fun begin(json: String?) {
        val o = parse(json) ?: return host.trace("blob report ignored: wrong key or bad message")
        val id = o.optString("id")
        val url = o.optString("url")
        if (!ID_RE.matches(id) || !url.startsWith("blob:", ignoreCase = true) || url.length > MAX_URL) {
            return host.trace("blob report ignored: bad id or address")
        }
        val size = o.optLong("size", -1)
        host.trace("blob reported by the page: size=$size mime=${o.optString("mime")}")
        val name = PageFileName.pick(o.optString("name"), null, o.optString("mime"))
        val mime = HandOver.safeMime(o.optString("mime"))
        host.post { decide(Job(id, url, name, mime, size)) }
    }

    internal fun lost(json: String?) {
        parse(json) ?: return
        host.trace("blob lost: the page could not read it")
        host.post {
            // Only a page the user just tapped on explains itself; a page that probes blob addresses on its own stays quiet.
            if (host.alive() && host.userAsked(false)) host.note("fileFailed")
        }
    }

    internal fun nameHint(json: String?) {
        val o = parse(json) ?: return
        synchronized(lock) {
            hintName = o.optString("name")
            hintAt = now()
        }
    }

    internal fun chunk(id: String, secret: String?, text: String?): Boolean {
        if (text == null || text.length > MAX_CHUNK_CHARS) return false
        val j = synchronized(lock) { jobs[id] }?.takeIf { it.state == State.ACTIVE && it.secret == secret } ?: return false
        return try {
            synchronized(j) {
                val out = j.out ?: return false
                val d = B64Decoder(out)
                d.feed(text)
                d.finish()
                j.written += d.count
                if (j.written > j.size) throw IOException("more than it said")
            }
            true
        } catch (t: Throwable) {
            Log.w(TAG, "chunk refused: " + t.javaClass.simpleName)
            drop(j, "fileFailed")
            false
        }
    }

    internal fun end(id: String, secret: String?, total: String?) {
        val j = synchronized(lock) { jobs[id] }?.takeIf { it.state == State.ACTIVE && it.secret == secret } ?: return
        val part = synchronized(j) {
            try { j.out?.close() } catch (_: IOException) {}
            j.out = null
            j.part
        } ?: return
        if (j.written != j.size || total?.toLongOrNull() != j.size) {
            host.trace("blob copy short: wrote ${j.written} of ${j.size}")
            drop(j, "fileFailed")
            return
        }
        host.trace("blob copied: ${j.size} bytes")
        synchronized(lock) { jobs.remove(id) }
        finish(part, j.name, j.mime, j.size)
    }

    internal fun fail(id: String, secret: String?) {
        val j = synchronized(lock) { jobs[id] }?.takeIf { it.secret == secret } ?: return
        drop(j, "fileFailed")
    }

    private fun parse(json: String?): JSONObject? {
        if (json == null || json.length > MAX_JSON) return null
        return try {
            JSONObject(json).takeIf { it.optString("k") == key }
        } catch (_: Exception) {
            null
        }
    }

    // endregion

    // region Main thread

    /** The page reported a blob it holds. Decides whether to copy it, then tells the page to go ahead or let go. */
    private fun decide(j: Job) {
        if (!host.alive()) return
        val viaDownload = synchronized(lock) { granted.remove(j.url) != null }
        val tooMany = synchronized(lock) { jobs.size >= MAX_JOBS || jobs.containsKey(j.id) || recentSeen(j.url) }
        if (tooMany || !(viaDownload || host.userAsked(true))) {
            // No note: a page that runs on its own must stay quiet. The log says why, for a tester.
            Log.i(TAG, "blob refused: " + if (tooMany) "busy or repeated" else "no tap")
            return go(j, false)
        }
        if (j.size <= 0) return go(j, false).also { host.note("fileFailed") }
        if (j.size > MAX_BYTES) return go(j, false).also { host.note("fileTooBig") }
        val part = try {
            val dir = HandOver.folder(host.context)
            // The engine saves a second copy while this one is still held, so the file needs room twice.
            if (freeBytes(dir) < 2 * j.size + SPACE_MARGIN) {
                host.note("fileNoSpace")
                return go(j, false)
            }
            HandOver.newPart(host.context)
        } catch (_: IOException) {
            host.note("fileFailed")
            return go(j, false)
        }
        try {
            j.part = part
            j.out = part.outputStream().buffered(64 * 1024)
        } catch (_: IOException) {
            part.delete()
            host.note("fileFailed")
            return go(j, false)
        }
        j.state = State.ACTIVE
        synchronized(lock) {
            jobs[j.id] = j
            recent[j.url] = now()
        }
        if (j.size > BUSY_NOTE_BYTES) host.note("fileBusy")
        host.trace("blob taken: reading ${j.size} bytes from the page")
        go(j, true)
    }

    private fun go(j: Job, ok: Boolean) {
        host.runJs("window.__maglevBS&&window.__maglevBS.go(" + JSONObject.quote(j.id) + "," + ok + "," + JSONObject.quote(if (ok) j.secret else "") + ")")
    }

    /** WebView reported a blob: download it was not hooked for (a script set location, or the hook was late). */
    fun fromBlobDownload(url: String, disposition: String?, mime: String?) {
        host.trace("blob download from WebView: mime=$mime")
        if (url.length > MAX_URL) return
        val seen = synchronized(lock) { recentSeen(url) || granted.containsKey(url) }
        if (seen || !host.userAsked(true)) {
            Log.i(TAG, "blob download not taken: " + if (seen) "already handled" else "no tap")
            return
        }
        val name = hintFor() ?: PageFileName.pick(null, disposition, mime)
        synchronized(lock) { granted[url] = now() }
        val call = "(window.__maglevBS&&window.__maglevBS.grab(" + JSONObject.quote(url) + "," + JSONObject.quote(name) + "," +
            JSONObject.quote(mime ?: "") + ",true))?1:0"
        host.runJs(call) { r ->
            host.trace("blob download handed to the page hook: " + if (r == "1") "reading" else "hook missing or address unreadable ($r)")
            if (r != "1") {
                synchronized(lock) { granted.remove(url) }
                host.note("fileFailed")
            }
        }
    }

    /** WebView reported a data: download. The bytes are in the address, so they are decoded here, off the main thread. */
    fun fromDataDownload(url: String, disposition: String?) {
        host.trace("data: download from WebView: ${url.length} chars")
        val seen = synchronized(lock) { recentSeen(dataKey(url)) }
        if (seen || !host.userAsked(true)) return
        if (url.length > DataUrl.MAX_CHARS) return host.note("fileTooBig")
        val parsed = DataUrl.parse(url)
        if (parsed == null) return host.note("fileFailed")
        synchronized(lock) { recent[dataKey(url)] = now() }
        val name = PageFileName.pick(hintFor(), disposition, parsed.mime)
        val part = try {
            if (freeBytes(HandOver.folder(host.context)) < 2 * url.length.toLong() + SPACE_MARGIN) return host.note("fileNoSpace")
            HandOver.newPart(host.context)
        } catch (_: IOException) {
            return host.note("fileFailed")
        }
        thread(name = "DataUrlSave", isDaemon = true) {
            try {
                part.outputStream().use { DataUrl.writeTo(url, parsed, it) }
                if (part.length() == 0L) throw IOException("empty")
                finish(part, name, parsed.mime, part.length())
            } catch (t: Throwable) {
                Log.w(TAG, "data: save failed: " + t.javaClass.simpleName)
                part.delete()
                host.post { if (host.alive()) host.note("fileFailed") }
            }
        }
    }

    /** The page navigated or the tab closed: every copy in flight stops and its partial file goes. */
    fun abortAll() {
        val all = synchronized(lock) { jobs.values.toList().also { jobs.clear() } }
        for (j in all) cleanup(j)
    }

    // endregion

    private fun hintFor(): String? = synchronized(lock) {
        if (now() - hintAt < HINT_MS && !hintName.isNullOrBlank()) hintName else null
    }

    /** Called with the lock free. Drops a job after a failure and tells the page to stop reading. */
    private fun drop(j: Job, noteKind: String?) {
        // A job that is already gone was dropped on purpose (the page navigated or the tab closed): no note for that.
        if (synchronized(lock) { jobs.remove(j.id) } == null) return
        cleanup(j)
        host.post {
            if (!host.alive()) return@post
            host.runJs("window.__maglevBS&&window.__maglevBS.stop(" + JSONObject.quote(j.id) + ")")
            if (noteKind != null) host.note(noteKind)
        }
    }

    private fun cleanup(j: Job) {
        synchronized(j) {
            try { j.out?.close() } catch (_: IOException) {}
            j.out = null
            j.part?.delete()
            j.part = null
        }
    }

    /** Offers a finished file to the engine and tells the screen. Any thread. */
    private fun finish(part: File, name: String, mime: String, size: Long) {
        val url = HandOver.offer(part, name, mime)
        host.trace(if (url == null) "hand-over refused the file" else "file ready for the save sheet: $size bytes")
        if (url == null) {
            part.delete()
            host.post { if (host.alive()) host.note("fileFailed") }
            return
        }
        val ext = PageFileName.extOf(name)
        val installer = ext != null && ext in FoundClassifier.installers
        host.post { if (host.alive()) host.ready(ReadyFile(url, name, mime, size, installer)) else part.delete() }
    }

    /** Needs the lock. True when this address was copied (or is being copied) within the last few seconds. */
    private fun recentSeen(url: String): Boolean {
        val t = now()
        recent.entries.removeAll { t - it.value > DUP_MS }
        granted.entries.removeAll { t - it.value > DUP_MS }
        return recent.containsKey(url)
    }

    /** A short stand-in for a data: address in the duplicate list, which would otherwise hold the whole file. */
    private fun dataKey(url: String) = "data:" + url.length + ":" + url.hashCode()

    private fun now() = System.currentTimeMillis()

    private fun freeBytes(dir: File): Long = try { StatFs(dir.path).availableBytes } catch (_: Throwable) { Long.MAX_VALUE }

    companion object {
        const val BRIDGE_NAME = "MaglevFileBridge"
        private const val TAG = "PageFileJobs"
        /** The largest blob taken. Larger files are refused with a note instead of filling the phone. */
        const val MAX_BYTES = 2L * 1024 * 1024 * 1024
        private const val BUSY_NOTE_BYTES = 8L * 1024 * 1024
        private const val SPACE_MARGIN = 64L * 1024 * 1024
        private const val MAX_JOBS = 2
        private const val MAX_URL = 4096
        private const val MAX_JSON = 16 * 1024
        private const val MAX_CHUNK_CHARS = 1_500_000
        private const val DUP_MS = 4_000L
        private const val HINT_MS = 5_000L
        private val ID_RE = Regex("[A-Za-z0-9]{8,48}")

        /**
         * Runs in the page's own world, once per document (a second run only returns). A click on a[download] with a blob:
         * address starts reading the blob in that same moment, because a page often revokes the address right after the
         * click and a revoked address cannot be read any more. The blob itself stays readable. data: links only leave
         * their download name here; WebView hands the address itself to the download listener.
         */
        private val HOOK_JS = """
(function(K){
  var S = window.__maglevBS;
  if (S) return;
  // Only the page itself: another frame's blobs are not this tab's to save.
  try { if (window.top !== window) return; } catch (e) { return; }
  S = window.__maglevBS = { jobs: {}, seen: {}, blobs: {} };
  // The bridge is looked up at each call: this script can run before WebView has put the bridge on the page, and it must
  // be in place by then so that a blob the page makes is seen from the first moment.
  var B = {
    begin: function(a){ return window.MaglevFileBridge.begin(a); },
    lost: function(a){ return window.MaglevFileBridge.lost(a); },
    nameHint: function(a){ return window.MaglevFileBridge.nameHint(a); },
    chunk: function(a, b, c){ return window.MaglevFileBridge.chunk(a, b, c); },
    end: function(a, b, c){ return window.MaglevFileBridge.end(a, b, c); },
    fail: function(a, b){ return window.MaglevFileBridge.fail(a, b); }
  };
  var CH = 262144;
  function rid(){ return Math.random().toString(36).slice(2, 12) + Date.now().toString(36); }
  function say(f, o){ try { o.k = K; return B[f](JSON.stringify(o)); } catch (e) {} }
  function slice64(blob){
    return new Promise(function(ok, bad){
      var r = new FileReader();
      r.onload = function(){ var s = String(r.result); ok(s.slice(s.indexOf(',') + 1)); };
      r.onerror = function(){ bad(r.error); };
      r.readAsDataURL(blob);
    });
  }
  // The blob itself is kept for a moment when the page makes an address for it. A page often revokes the address in the
  // same breath as the click, and reading a revoked address fails; the blob can still be read. Only a few, and only
  // small enough totals, are kept, so a page that makes many large blobs is not held in memory.
  var held = [];
  var oc2 = URL.createObjectURL, orv = URL.revokeObjectURL;
  URL.createObjectURL = function(o){
    var u = oc2.apply(this, arguments);
    try {
      if (typeof Blob !== 'undefined' && o instanceof Blob) {
        S.blobs[u] = o;
        held.push(u);
        var sum = 0;
        for (var i = held.length - 1; i >= 0; i--) {
          var hb = S.blobs[held[i]];
          sum += hb ? hb.size : 0;
          if (i < held.length - 4 || sum > 268435456) { delete S.blobs[held[i]]; held.splice(i, 1); }
        }
      }
    } catch (e) {}
    return u;
  };
  URL.revokeObjectURL = function(u){
    try { var k = String(u); setTimeout(function(){ delete S.blobs[k]; }, 10000); } catch (e) {}
    return orv.apply(this, arguments);
  };
  S.grab = function(url, name, mime, viaDownload, ev){
    if (!/^blob:/i.test(url)) return false;
    var t = Date.now();
    if (S.seen[url] && t - S.seen[url] < 4000) return true;
    var p;
    var kept = S.blobs[url];
    try {
      p = kept ? Promise.resolve(kept) : fetch(url).then(function(r){ if (!r.ok) throw new Error('no'); return r.blob(); });
    } catch (e) { return false; }
    S.seen[url] = t;
    var id = rid();
    var j = S.jobs[id] = { blob: null, url: url };
    p.then(function(b){
      if (ev && ev.defaultPrevented) { delete S.jobs[id]; return; }
      j.blob = b;
      say('begin', { id: id, url: url, name: name || '', mime: b.type || mime || '', size: b.size });
    }, function(){
      delete S.jobs[id];
      delete S.seen[url];
      say('lost', { url: url });
    });
    return true;
  };
  S.go = function(id, ok, sec){
    var j = S.jobs[id];
    if (!j || !j.blob) return;
    // A refused tap leaves nothing behind, so the next tap on the same link is looked at again.
    if (!ok) { delete S.seen[j.url]; delete S.jobs[id]; return; }
    var b = j.blob, off = 0, total = b.size;
    (function next(){
      if (!S.jobs[id]) return;
      if (off >= total) { delete S.jobs[id]; try { B.end(id, sec, String(total)); } catch (e) {} return; }
      var end = Math.min(off + CH, total);
      slice64(b.slice(off, end)).then(function(s){
        var more = false;
        try { more = B.chunk(id, sec, s) === true; } catch (e) {}
        if (!more) { delete S.jobs[id]; return; }
        off = end;
        next();
      }, function(){ delete S.jobs[id]; try { B.fail(id, sec); } catch (e) {} });
    })();
  };
  S.stop = function(id){ var j = S.jobs[id]; if (j) delete S.seen[j.url]; delete S.jobs[id]; };
  function onAnchor(a, ev){
    try {
      if (!a || !a.hasAttribute || !a.hasAttribute('download')) return;
      var h = a.href;
      if (!h) return;
      var name = a.getAttribute('download') || '';
      if (/^blob:/i.test(h)) S.grab(h, name, '', false, ev);
      else if (/^data:/i.test(h)) say('nameHint', { name: name });
    } catch (e) {}
  }
  document.addEventListener('click', function(e){
    var t = e.target;
    while (t && t.nodeType === 1 && t.tagName !== 'A') t = t.parentNode;
    if (t && t.tagName === 'A') onAnchor(t, e);
  }, true);
  var oc = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function(){ onAnchor(this, null); return oc.apply(this, arguments); };
  // A link made and clicked from script with a synthetic click event (the usual save-as helper) never calls click().
  var od = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = function(e){
    try { if (e && e.type === 'click' && this instanceof HTMLAnchorElement) onAnchor(this, e); } catch (x) {}
    return od.apply(this, arguments);
  };
})('%KEY%');
"""
    }
}

/**
 * The one object the page can call to hand over a file. A job starts with the view's key and every later call carries the
 * job's secret, and a slice is only taken for a job this side accepted, so a stale script or another frame writes nothing.
 */
class PageFileBridge(private val jobs: PageFileJobs) {
    @JavascriptInterface fun begin(json: String?) = jobs.begin(json)
    @JavascriptInterface fun lost(json: String?) = jobs.lost(json)
    @JavascriptInterface fun nameHint(json: String?) = jobs.nameHint(json)
    @JavascriptInterface fun chunk(id: String?, secret: String?, text: String?): Boolean = id != null && jobs.chunk(id, secret, text)
    @JavascriptInterface fun end(id: String?, secret: String?, total: String?) { if (id != null) jobs.end(id, secret, total) }
    @JavascriptInterface fun fail(id: String?, secret: String?) { if (id != null) jobs.fail(id, secret) }
}
