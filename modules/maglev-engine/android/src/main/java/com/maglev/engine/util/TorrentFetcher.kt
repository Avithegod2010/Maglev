package com.maglev.engine.util

import android.content.Context
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.Authenticator
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.PasswordAuthentication
import java.net.Proxy
import java.net.URL

/** Downloads `http://` and `https://` .torrent files in Kotlin, so a link can be read once and that one copy used for both its hash and its add. */
object TorrentFetcher {
    private const val TIMEOUT_MS = 30_000
    private const val MAX_BYTES = 10 * 1024 * 1024
    private const val KEEP_MS = 7L * 24 * 3600 * 1000

    fun isHttps(source: String): Boolean =
        source.startsWith("https://", ignoreCase = true) && !source.startsWith("magnet:", ignoreCase = true)

    /** A plain web address the core would otherwise fetch itself, once per call: https, or http as the single Add screen takes it. */
    fun isWeb(source: String): Boolean = isHttps(source) || source.startsWith("http://", ignoreCase = true)

    /** A SOCKS5 proxy with the login its address carries, if any. */
    class Socks(val proxy: Proxy, val login: PasswordAuthentication?)

    /**
     * Reads the saved `socks5://[user:pass@]host:port` address. Null when there is no proxy; a failure envelope when one is
     * saved but cannot be read, so a fetch never goes out directly past a proxy the user turned on.
     */
    fun socksFrom(proxyUrl: String?): Pair<Socks?, Map<String, Any?>?> {
        val raw = proxyUrl?.trim().orEmpty()
        if (raw.isEmpty()) return null to null
        val bad = null to Json.failure("NETWORK", "The proxy address could not be read.")
        val rest = raw.substringAfter("://", "")
        if (rest.isEmpty()) return bad
        val hostPort = rest.substringAfterLast('@')
        val host = hostPort.substringBeforeLast(':', "")
        val port = hostPort.substringAfterLast(':', "").toIntOrNull()
        if (host.isEmpty() || port == null || port !in 1..65535) return bad
        val creds = if (rest.contains('@')) rest.substringBeforeLast('@') else null
        val login = creds?.let {
            // The proxy login is stored percent-encoded or plain; either way the part before the first ':' is the user.
            PasswordAuthentication(java.net.URLDecoder.decode(it.substringBefore(':'), "UTF-8"), java.net.URLDecoder.decode(it.substringAfter(':', ""), "UTF-8").toCharArray())
        }
        // Unresolved, so the proxy looks the name up and the lookup does not leave the phone directly.
        return Socks(Proxy(Proxy.Type.SOCKS, InetSocketAddress.createUnresolved(host, port)), login) to null
    }

    /** Returns the absolute path of the saved file, or a failure envelope. Goes through [socks] when the user has a proxy on. */
    fun fetch(context: Context, url: String, socks: Socks? = null): Pair<String?, Map<String, Any?>?> {
        if (socks?.login == null) return fetchNow(context, url, socks)
        // The login is handed over through the process-wide authenticator, so one proxied fetch at a time may set it.
        synchronized(authLock) {
            Authenticator.setDefault(object : Authenticator() {
                override fun getPasswordAuthentication(): PasswordAuthentication? =
                    if (requestorType == Authenticator.RequestorType.SERVER && requestingProtocol?.startsWith("SOCKS", ignoreCase = true) == true) socks.login else null
            })
            try {
                return fetchNow(context, url, socks)
            } finally {
                Authenticator.setDefault(null)
            }
        }
    }

    private val authLock = Any()

    private fun fetchNow(context: Context, url: String, socks: Socks?): Pair<String?, Map<String, Any?>?> {
        var conn: HttpURLConnection? = null
        try {
            val deadline = System.currentTimeMillis() + TIMEOUT_MS
            conn = (URL(url).let { if (socks != null) it.openConnection(socks.proxy) else it.openConnection() } as HttpURLConnection).apply {
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "Maglev")
            }
            val code = conn.responseCode
            if (code !in 200..299) return null to Json.failure("NETWORK", "The server answered with error $code.")
            val out = ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            conn.inputStream.use { input ->
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > MAX_BYTES) return null to Json.failure("INVALID_SOURCE", "That file is too large to be a torrent.")
                    if (System.currentTimeMillis() > deadline) return null to Json.failure("NETWORK", "The download took too long.")
                }
            }
            val bytes = out.toByteArray()
            if (bytes.isEmpty() || bytes[0] != 'd'.code.toByte()) {
                return null to Json.failure("INVALID_SOURCE", "That link is not a torrent file.")
            }
            val dir = File(context.cacheDir, "torrents").also { it.mkdirs() }
            prune(dir)
            val f = File(dir, "${url.hashCode().toUInt()}-${System.currentTimeMillis()}.torrent")
            f.writeBytes(bytes)
            return f.absolutePath to null
        } catch (e: java.net.SocketTimeoutException) {
            return null to Json.failure("NETWORK", "The server took too long to answer.")
        } catch (e: java.net.MalformedURLException) {
            return null to Json.failure("INVALID_SOURCE", "That link is not valid.")
        } catch (e: Exception) {
            return null to Json.failure("NETWORK", "Could not download the torrent file.")
        } finally {
            conn?.disconnect()
        }
    }

    private fun prune(dir: File) {
        val cutoff = System.currentTimeMillis() - KEEP_MS
        dir.listFiles()?.forEach { if (it.lastModified() < cutoff) it.delete() }
    }
}
