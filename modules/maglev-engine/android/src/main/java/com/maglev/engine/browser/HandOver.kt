package com.maglev.engine.browser

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

/**
 * Hands a file Maglev already holds (one a page built itself) to the download engine, so it is saved, named, sorted and
 * listed exactly like a link. The engine only fetches addresses, so the file is offered once at an unguessable address
 * on this phone's loopback port, which only this phone can reach, and is deleted when the transfers have read all of it
 * or nobody asks for it for a while. Range requests are answered, so the engine's size check (a one-byte range) and
 * parts both work.
 */
object HandOver {
    private const val DIR = "page-files"
    /** A file nobody asked for (the save sheet was closed) goes after this long. */
    private const val UNTOUCHED_MS = 30 * 60 * 1000L
    /** A file the engine has read from but not finished (a paused download) goes after this long without a request. */
    private const val IDLE_MS = 2 * 60 * 60 * 1000L
    private const val HEAD_LIMIT = 16 * 1024
    private const val SOCKET_TIMEOUT_MS = 30_000

    private class Entry(val file: File, val name: String, val mime: String, val size: Long) {
        val created = System.currentTimeMillis()
        @Volatile var touchedAt = 0L
        val served = AtomicLong(0)
    }

    private val entries = ConcurrentHashMap<String, Entry>()
    private var server: ServerSocket? = null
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

    /** The address to give the engine for [part] (finished, never written to again), or null when no port could be opened. */
    fun offer(part: File, name: String, mime: String): String? {
        val port = start() ?: return null
        reap()
        val token = UUID.randomUUID().toString().replace("-", "")
        entries[token] = Entry(part, name, mime.ifBlank { "application/octet-stream" }, part.length())
        return "http://127.0.0.1:$port/$token/" + Uri.encode(name)
    }

    @Synchronized
    private fun start(): Int? {
        server?.let { if (!it.isClosed) return it.localPort }
        return try {
            val s = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
            server = s
            thread(name = "HandOver", isDaemon = true) {
                while (!s.isClosed) {
                    val sock = try { s.accept() } catch (_: IOException) { break }
                    thread(isDaemon = true) { serve(sock) }
                }
            }
            s.localPort
        } catch (_: IOException) {
            null
        }
    }

    private fun drop(token: String) {
        entries.remove(token)?.file?.delete()
    }

    private fun reap() {
        val now = System.currentTimeMillis()
        for ((token, e) in entries) {
            val gone = if (e.touchedAt == 0L) now - e.created > UNTOUCHED_MS else now - e.touchedAt > IDLE_MS
            if (gone) drop(token)
        }
    }

    private fun readHead(inp: InputStream): String? {
        val sb = StringBuilder()
        while (sb.length < HEAD_LIMIT) {
            val b = inp.read()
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
        try {
            sock.use { s ->
                s.soTimeout = SOCKET_TIMEOUT_MS
                val head = readHead(s.getInputStream()) ?: return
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
                var written = 0L
                try {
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
                            written += n
                            left -= n
                            e.touchedAt = System.currentTimeMillis()
                        }
                    }
                    out.flush()
                } finally {
                    // The size check asks for one byte and is not the transfer. Once the transfers have read the whole
                    // file there is nothing left to serve, so the copy goes.
                    if (len > 1 && written > 0 && e.served.addAndGet(written) >= size) drop(token)
                }
            }
        } catch (_: IOException) {
            // The reader went away; the file stays for its next request.
        }
    }
}
