package com.maglev.engine.browser

import android.content.Context
import android.net.Uri
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Hands a file Maglev already holds (one a page built itself) to the download engine, so it is saved, named, sorted and
 * listed exactly like a link. The engine only fetches addresses, so the file is offered at an unguessable address on
 * this phone's loopback port. Range requests are answered, so the engine's size check (a one-byte range) and parts both
 * work.
 *
 * A copy lives as long as its download needs it: the engine's poll reports each download ([reportDownloads]), and the
 * copy goes when its download finished or was removed. A copy whose download never appeared (the save sheet was closed)
 * goes after [UNLISTED_MS]. A run that ended takes its copies with it (the address names a port that no longer exists),
 * so a download that was interrupted by Android closing Maglev has to be saved again from the page.
 */
object HandOver {
    private const val DIR = "page-files"
    private const val UNLISTED_MS = 30 * 60 * 1000L
    /** A download the poll stopped reporting without ever finishing (the service was off) frees its copy after this. */
    private const val STALE_MS = 12 * 60 * 60 * 1000L
    /** The most bytes held for downloads that have not finished. Older copies nobody asked for go first. */
    private const val MAX_HELD = 3L * 1024 * 1024 * 1024
    private const val HEAD_LIMIT = 16 * 1024
    private const val HEAD_DEADLINE_MS = 5_000L
    private const val CONNECTION_MAX_MS = 15 * 60 * 1000L
    private const val WORKERS = 4
    private const val REAP_EVERY_S = 60L

    private class Entry(val file: File, val name: String, val mime: String, val size: Long) {
        val created = System.currentTimeMillis()
        @Volatile var touchedAt = 0L
        /** The engine's list has shown this download at least once. */
        @Volatile var listed = false
    }

    private val entries = ConcurrentHashMap<String, Entry>()
    private var server: ServerSocket? = null
    private var pool: ThreadPoolExecutor? = null
    private var reaper: ScheduledExecutorService? = null
    private var swept = false

    /** The folder for files being copied out of a page. The first call in a run empties it: whatever is there is from a run that ended. */
    @Synchronized
    fun folder(c: Context): File {
        val d = File(c.cacheDir, DIR)
        if (!swept) {
            swept = true
            d.listFiles()?.forEach { it.delete() }
        }
        d.mkdirs()
        return d
    }

    fun newPart(c: Context): File = File.createTempFile("part", ".tmp", folder(c))

    /** A type that is safe in a header: letters, digits and a few signs, as type/subtype. Anything else is a plain file. */
    fun safeMime(raw: String?): String {
        val m = raw?.substringBefore(';')?.trim()?.lowercase().orEmpty()
        return if (Regex("[a-z0-9][a-z0-9!#&^_.+-]{0,60}/[a-z0-9][a-z0-9!#&^_.+-]{0,60}").matches(m)) m else "application/octet-stream"
    }

    /**
     * The address to give the engine for [part] (finished, never written to again), or null when no port could be opened
     * or too much is already held for downloads that have not finished.
     */
    fun offer(part: File, name: String, mime: String): String? {
        val size = part.length()
        reap()
        // Copies nobody has asked for yet make room for this one, oldest first.
        var held = entries.values.sumOf { it.size }
        if (held + size > MAX_HELD) {
            for ((token, e) in entries.entries.filter { !it.value.listed }.sortedBy { it.value.created }) {
                if (held + size <= MAX_HELD) break
                held -= e.size
                drop(token)
            }
            if (held + size > MAX_HELD) return null
        }
        // The copy is listed before the port is opened, so an idle check in between can't close the port it is about to need.
        val token = UUID.randomUUID().toString().replace("-", "")
        entries[token] = Entry(part, name, safeMime(mime), size)
        val port = start()
        if (port == null) {
            entries.remove(token)
            return null
        }
        return "http://127.0.0.1:$port/$token/" + Uri.encode(name)
    }

    /**
     * The engine's downloads, as the poll lists them. A copy goes when its download finished, or when a download it had
     * been listed under is gone (removed).
     */
    fun reportDownloads(rows: List<Map<String, Any?>>) {
        if (entries.isEmpty()) return
        val states = HashMap<String, String?>()
        for (r in rows) {
            val u = r["url_display"] as? String ?: continue
            val at = u.indexOf("://127.0.0.1:")
            if (at < 0) continue
            val token = u.substring(at + 13).substringAfter('/', "").substringBefore('/')
            if (entries.containsKey(token)) states[token] = r["state"] as? String
        }
        for ((token, e) in entries) {
            if (states.containsKey(token)) {
                e.listed = true
                if (states[token] == "finished") drop(token)
            } else if (e.listed) {
                drop(token)
            }
        }
        reap()
    }

    @Synchronized
    private fun start(): Int? {
        server?.let { if (!it.isClosed) return it.localPort }
        return try {
            val s = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
            server = s
            // A few workers and a short queue: a program on the phone that opens many connections gets turned away, and
            // the transfers keep their turn.
            val p = ThreadPoolExecutor(WORKERS, WORKERS, 30, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(8), { r ->
                Thread(r, "HandOver").also { it.isDaemon = true }
            }, ThreadPoolExecutor.AbortPolicy())
            p.allowCoreThreadTimeOut(true)
            pool = p
            val acceptor = Thread({
                while (!s.isClosed) {
                    val sock = try { s.accept() } catch (_: IOException) { break }
                    try {
                        p.execute { serve(sock) }
                    } catch (_: Exception) {
                        try { sock.close() } catch (_: IOException) {}
                    }
                }
            }, "HandOverAccept")
            acceptor.isDaemon = true
            acceptor.start()
            if (reaper == null) {
                reaper = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "HandOverReap").also { it.isDaemon = true } }
                    .also { it.scheduleWithFixedDelay({ reap() }, REAP_EVERY_S, REAP_EVERY_S, TimeUnit.SECONDS) }
            }
            s.localPort
        } catch (_: IOException) {
            null
        }
    }

    /** Frees copies whose time is up, and closes the port when nothing is left to serve. */
    private fun reap() {
        val now = System.currentTimeMillis()
        for ((token, e) in entries) {
            val gone = if (!e.listed) now - maxOf(e.created, e.touchedAt) > UNLISTED_MS else now - maxOf(e.created, e.touchedAt) > STALE_MS
            if (gone) drop(token)
        }
        closeIfIdle()
    }

    private fun drop(token: String) {
        entries.remove(token)?.file?.delete()
        closeIfIdle()
    }

    @Synchronized
    private fun closeIfIdle() {
        if (entries.isNotEmpty()) return
        try { server?.close() } catch (_: IOException) {}
        server = null
        pool?.shutdown()
        pool = null
        reaper?.shutdownNow()
        reaper = null
    }

    /** The request head, read with one deadline for the whole of it (a client that trickles bytes is cut off). */
    private fun readHead(s: Socket): String? {
        val inp = BufferedInputStream(s.getInputStream(), 2048)
        val sb = StringBuilder()
        val end = System.nanoTime() + HEAD_DEADLINE_MS * 1_000_000L
        while (sb.length < HEAD_LIMIT) {
            val left = (end - System.nanoTime()) / 1_000_000L
            if (left <= 0) return null
            s.soTimeout = left.toInt().coerceAtLeast(1)
            val b = try { inp.read() } catch (_: IOException) { return null }
            if (b < 0) return null
            sb.append(b.toChar())
            if (sb.length >= 4 && sb.endsWith("\r\n\r\n")) return sb.toString()
        }
        return null
    }

    private fun status(out: OutputStream, line: String, extra: String = "") {
        out.write(("HTTP/1.1 $line\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n").toByteArray(Charsets.ISO_8859_1))
        out.flush()
    }

    private fun serve(sock: Socket) {
        // A connection cannot hold a worker for ever, whether it never sends or never reads.
        val cutter = Thread({
            try { Thread.sleep(CONNECTION_MAX_MS) } catch (_: InterruptedException) { return@Thread }
            try { sock.close() } catch (_: IOException) {}
        }, "HandOverCut")
        cutter.isDaemon = true
        cutter.start()
        try {
            sock.use { s ->
                val head = readHead(s) ?: return
                val lines = head.split("\r\n")
                val first = lines[0].split(' ')
                val out = s.getOutputStream()
                if (first.size < 2) return
                val method = first[0]
                if (method != "GET" && method != "HEAD") return status(out, "405 Method Not Allowed")
                val token = first[1].removePrefix("/").substringBefore('/').substringBefore('?')
                val e = entries[token]
                if (e == null || !e.file.exists()) return status(out, "404 Not Found")
                val size = e.size
                var start = 0L
                var end = size - 1
                var partial = false
                val range = lines.drop(1).firstOrNull { it.startsWith("range:", ignoreCase = true) }?.substringAfter(':')?.trim()
                if (range != null && range.startsWith("bytes=", ignoreCase = true) && !range.contains(',')) {
                    val spec = range.substring(6).trim()
                    val a = spec.substringBefore('-').trim()
                    val b = spec.substringAfter('-', "").trim()
                    var ok = true
                    if (a.isEmpty()) {
                        val n = b.toLongOrNull()
                        if (n == null || n <= 0) ok = false else start = maxOf(0L, size - n)
                    } else {
                        val sv = a.toLongOrNull()
                        if (sv == null) ok = false else start = sv
                        if (b.isNotEmpty()) {
                            val ev = b.toLongOrNull()
                            if (ev == null) ok = false else end = minOf(end, ev)
                        }
                    }
                    if (!ok || start > end || start >= size) return status(out, "416 Range Not Satisfiable", "Content-Range: bytes */$size\r\n")
                    partial = true
                }
                val len = end - start + 1
                val ascii = e.name.map { if (it.code in 32..126 && it != '"' && it != '\\') it else '_' }.joinToString("")
                val h = StringBuilder()
                h.append(if (partial) "HTTP/1.1 206 Partial Content\r\n" else "HTTP/1.1 200 OK\r\n")
                if (partial) h.append("Content-Range: bytes $start-$end/$size\r\n")
                h.append("Content-Type: ").append(e.mime).append("\r\n")
                h.append("Content-Length: ").append(len).append("\r\n")
                h.append("Content-Disposition: attachment; filename=\"").append(ascii).append("\"; filename*=UTF-8''").append(Uri.encode(e.name)).append("\r\n")
                h.append("Accept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")
                out.write(h.toString().toByteArray(Charsets.ISO_8859_1))
                e.touchedAt = System.currentTimeMillis()
                if (method == "HEAD") { out.flush(); return }
                FileInputStream(e.file).use { f ->
                    var skip = start
                    while (skip > 0) {
                        val n = f.skip(skip)
                        if (n <= 0) break
                        skip -= n
                    }
                    val buf = ByteArray(64 * 1024)
                    var left = len
                    while (left > 0) {
                        val n = f.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                        if (n < 0) break
                        out.write(buf, 0, n)
                        left -= n
                        e.touchedAt = System.currentTimeMillis()
                    }
                }
                out.flush()
            }
        } catch (_: IOException) {
            // The reader went away; the copy stays for its next request.
        } finally {
            cutter.interrupt()
        }
    }
}
