package com.maglev.engine.browser

import android.content.Context
import android.net.ConnectivityManager
import android.net.DnsResolver
import android.net.Network
import android.os.Build
import android.os.CancellationSignal
import androidx.annotation.RequiresApi
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit

/** What a DNS answer says about one name: the CNAME names it points through, in order, and how long that holds. */
class CnameAnswer(val chain: List<String>, val ttlSeconds: Long)

/**
 * A tracker can hide behind a site's own subdomain (`metrics.example.com` is a CNAME for `example.com.tracker.net`);
 * the lists block the target but the page only names the subdomain. This finds the targets so the lists can be asked
 * about them too. The lookup goes through the phone's own resolver (so Private DNS applies) and never blocks a request
 * for more than [WAIT_MS]: on a slow answer the request loads and the answer is there next time. Any failure means
 * "no targets" (the request loads as before).
 */
object CnameUncloak {
    const val WAIT_MS = 150L
    const val MAX_CHAIN = 8
    const val MAX_HOSTS = 2000
    const val MIN_TTL_S = 5 * 60L
    const val MAX_TTL_S = 60 * 60L
    // A failed or timed-out lookup is remembered briefly, so a broken resolver doesn't add a wait to every request.
    private const val FAILURE_TTL_S = 60L
    const val MAX_SITES = 200
    const val MAX_HOSTS_PER_SITE = 20

    private class Entry(val chain: List<String>, val expiresAt: Long)

    private val cache = object : LinkedHashMap<String, Entry>(256, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Entry>?) = size > MAX_HOSTS
    }
    // Names seen per site, for prefetch. Never written to disk.
    private val seen = object : LinkedHashMap<String, LinkedHashSet<String>>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, LinkedHashSet<String>>?) = size > MAX_SITES
    }
    private val inFlight = ConcurrentHashMap<String, CompletableFuture<List<String>?>>()
    private val direct = Executor { it.run() }

    @Volatile private var connectivity: ConnectivityManager? = null

    /** Gives the lookup a way to reach the phone's resolver. Safe to call again. */
    fun init(context: Context) {
        if (connectivity == null) {
            connectivity = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        }
    }

    /** True when [host] is worth a lookup: a name (not an address, not localhost) on the page's own site. */
    fun eligible(host: String?, page: String?): Boolean {
        if (host.isNullOrEmpty() || page.isNullOrEmpty()) return false
        val h = host.lowercase().trimEnd('.')
        if (h == "localhost" || h.endsWith(".localhost") || h.contains(':') || h.all { it.isDigit() || it == '.' }) return false
        return RegistrableHost.same(h, page)
    }

    /**
     * The CNAME targets of [host] that are on another site than [host] itself (an internal CDN name is not a disguise),
     * in chain order. Empty when there are none, when the answer is late, or on Android before 10. Any thread; waits at
     * most [WAIT_MS] on a miss and holds no lock while it does.
     */
    fun targetsFor(host: String): List<String> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return emptyList()
        val key = host.lowercase().trimEnd('.')
        val now = System.currentTimeMillis()
        val hit = synchronized(cache) { cache[key] }
        var chain: List<String>? = null
        if (hit != null && hit.expiresAt > now) {
            chain = hit.chain
        } else {
            val future = lookup(key)
            chain = try {
                future.get(WAIT_MS, TimeUnit.MILLISECONDS)
            } catch (_: Throwable) {
                null
            }
        }
        return foreignTargets(key, chain ?: return emptyList())
    }

    /** The running lookup for [key], or a new one. */
    private fun lookup(key: String): CompletableFuture<List<String>?> {
        // putIfAbsent, then start: a lookup that finishes at once must not remove its entry before it is added.
        val fresh = CompletableFuture<List<String>?>()
        val running = inFlight.putIfAbsent(key, fresh)
        if (running == null) startLookup(key, fresh)
        return running ?: fresh
    }

    /**
     * Notes that [host] (on the page's own site) was asked for, so the next visit to the site can look it up before the
     * page asks. Kept in memory only: up to [MAX_SITES] sites with up to [MAX_HOSTS_PER_SITE] names each, least recently
     * used first out.
     */
    fun noteHost(host: String, page: String?) {
        if (!eligible(host, page)) return
        val h = host.lowercase().trimEnd('.')
        synchronized(seen) {
            val names = seen.getOrPut(RegistrableHost.of(page)) { LinkedHashSet() }
            names.remove(h)
            names.add(h)
            if (names.size > MAX_HOSTS_PER_SITE) names.remove(names.first())
        }
    }

    /**
     * Starts the lookups for the names remembered for [page]'s site whose answer is missing or stale, without waiting.
     * A cold lookup often takes longer than [WAIT_MS], so this is what lets a repeat visit's first request see its
     * answer. Never throws.
     */
    fun prefetch(page: String?) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || page.isNullOrEmpty()) return
            val names = synchronized(seen) { seen[RegistrableHost.of(page)]?.toList() } ?: return
            val now = System.currentTimeMillis()
            for (name in names) {
                val hit = synchronized(cache) { cache[name] }
                if (hit == null || hit.expiresAt <= now) lookup(name)
            }
        } catch (_: Throwable) {
        }
    }

    /** The names in [chain] outside [host]'s own site. Pure. */
    fun foreignTargets(host: String, chain: List<String>): List<String> =
        chain.filter { !RegistrableHost.same(it, host) }

    private fun startLookup(key: String, future: CompletableFuture<List<String>?>) {
        future.whenComplete { _, _ -> inFlight.remove(key, future) }
        val cm = connectivity
        val network = try { cm?.activeNetwork } catch (_: Throwable) { null }
        if (network == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            remember(key, null, 0)
            future.complete(null)
            return
        }
        try {
            query(network, key, future)
        } catch (_: Throwable) {
            remember(key, null, 0)
            future.complete(null)
        }
    }

    /**
     * Collects the answers to one name's A and AAAA queries. A resolver answers a CNAME-type query with only the record
     * at the queried name, but an A (or AAAA) query returns the whole chain, so those are what is asked. Both go out at
     * once so an IPv6-only network is not slower; the result completes on the A answer when it has a chain, else when
     * both are in.
     */
    private class Pending(val key: String, val future: CompletableFuture<List<String>?>) {
        private var remaining = 2
        private var ok = false
        private var done = false
        private val chain = LinkedHashSet<String>()
        private var ttl = Long.MAX_VALUE

        fun answer(viaA: Boolean, parsed: CnameAnswer?) {
            var finish = false
            synchronized(this) {
                if (done) return
                remaining--
                if (parsed != null) {
                    ok = true
                    chain.addAll(parsed.chain)
                    if (parsed.chain.isNotEmpty() && parsed.ttlSeconds > 0) ttl = minOf(ttl, parsed.ttlSeconds)
                }
                if (remaining == 0 || (viaA && chain.isNotEmpty())) {
                    done = true
                    finish = true
                }
            }
            if (!finish) return
            val result = if (ok) chain.toList() else null
            remember(key, result, if (ttl == Long.MAX_VALUE) 0 else ttl)
            future.complete(result)
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun query(network: Network, key: String, future: CompletableFuture<List<String>?>) {
        val pending = Pending(key, future)
        for (type in intArrayOf(DnsResolver.TYPE_A, DnsResolver.TYPE_AAAA)) {
            val viaA = type == DnsResolver.TYPE_A
            try {
                DnsResolver.getInstance().rawQuery(
                    network, key, DnsResolver.CLASS_IN, type, DnsResolver.FLAG_EMPTY, direct, CancellationSignal(),
                    object : DnsResolver.Callback<ByteArray> {
                        override fun onAnswer(answer: ByteArray, rcode: Int) {
                            pending.answer(viaA, if (rcode == 0) DnsAnswer.cnameChain(answer, key) else null)
                        }

                        override fun onError(error: DnsResolver.DnsException) {
                            pending.answer(viaA, null)
                        }
                    },
                )
            } catch (_: Throwable) {
                pending.answer(viaA, null)
            }
        }
    }

    /** Stores a result. A null [chain] is a failure and is kept for a short time only. */
    private fun remember(key: String, chain: List<String>?, ttlSeconds: Long) {
        val ttl = if (chain == null) FAILURE_TTL_S else ttlSeconds.coerceIn(MIN_TTL_S, MAX_TTL_S)
        val entry = Entry(chain ?: emptyList(), System.currentTimeMillis() + ttl * 1000)
        synchronized(cache) { cache[key] = entry }
    }

    /** [url] with its host swapped for [to], keeping scheme, port and path. Null when [url] has no authority. Pure. */
    fun swapHost(url: String, to: String): String? {
        val start = url.indexOf("://").takeIf { it > 0 }?.plus(3) ?: return null
        var end = url.length
        for (c in "/?#") { val i = url.indexOf(c, start); if (i in start until end) end = i }
        val authority = url.substring(start, end)
        val at = authority.lastIndexOf('@')
        val hostPort = authority.substring(at + 1)
        val port = hostPort.lastIndexOf(':').takeIf { it >= 0 && !hostPort.endsWith("]") }?.let { hostPort.substring(it) } ?: ""
        return url.substring(0, start) + authority.substring(0, at + 1) + to + port + url.substring(end)
    }
}

/** A small, bounds-checked reader for the CNAME records of a DNS answer (RFC 1035). Pure, no Android types. */
object DnsAnswer {
    private const val TYPE_CNAME = 5
    private const val CLASS_IN = 1
    private const val MAX_JUMPS = 16

    /**
     * The CNAME chain that starts at [host] in [msg], and the smallest TTL on it, or null when [msg] is not a readable
     * answer. A name with no CNAME gives an empty chain. The chain is capped at [CnameUncloak.MAX_CHAIN] and stops at a
     * loop.
     */
    fun cnameChain(msg: ByteArray, host: String): CnameAnswer? {
        try {
            if (msg.size < 12) return null
            val questions = u16(msg, 4)
            val answers = u16(msg, 6)
            var p = 12
            repeat(questions) {
                p = skipName(msg, p) + 4
                if (p > msg.size) return null
            }
            val next = HashMap<String, String>()
            var minTtl = Long.MAX_VALUE
            repeat(answers) {
                val owner = readName(msg, p) ?: return null
                p = skipName(msg, p)
                if (p + 10 > msg.size) return null
                val type = u16(msg, p)
                val cls = u16(msg, p + 2)
                val ttl = u32(msg, p + 4)
                val len = u16(msg, p + 8)
                p += 10
                if (p + len > msg.size) return null
                if (type == TYPE_CNAME && cls == CLASS_IN) {
                    val target = readName(msg, p) ?: return null
                    if (!next.containsKey(owner)) next[owner] = target
                    minTtl = minOf(minTtl, ttl)
                }
                p += len
            }
            val chain = ArrayList<String>()
            var at = host.lowercase().trimEnd('.')
            val seen = HashSet<String>().apply { add(at) }
            while (chain.size < CnameUncloak.MAX_CHAIN) {
                val to = next[at] ?: break
                if (!seen.add(to)) break
                chain.add(to)
                at = to
            }
            return CnameAnswer(chain, if (minTtl == Long.MAX_VALUE) 0 else minTtl)
        } catch (_: IndexOutOfBoundsException) {
            return null
        }
    }

    private fun u16(b: ByteArray, i: Int) = ((b[i].toInt() and 0xff) shl 8) or (b[i + 1].toInt() and 0xff)
    private fun u32(b: ByteArray, i: Int) = (u16(b, i).toLong() shl 16) or u16(b, i + 2).toLong()

    /** The offset just after the name that starts at [start]: past a pointer's two bytes, or past the final zero label. */
    private fun skipName(b: ByteArray, start: Int): Int {
        var p = start
        while (true) {
            if (p >= b.size) throw IndexOutOfBoundsException()
            val len = b[p].toInt() and 0xff
            if (len == 0) return p + 1
            if (len and 0xc0 == 0xc0) return p + 2
            p += 1 + len
        }
    }

    /** The lowercased dotted name at [start], following compression pointers at most [MAX_JUMPS] times; null if malformed. */
    private fun readName(b: ByteArray, start: Int): String? {
        val sb = StringBuilder()
        var p = start
        var jumps = 0
        while (true) {
            if (p >= b.size) return null
            val len = b[p].toInt() and 0xff
            if (len == 0) break
            if (len and 0xc0 == 0xc0) {
                if (p + 1 >= b.size || ++jumps > MAX_JUMPS) return null
                p = ((len and 0x3f) shl 8) or (b[p + 1].toInt() and 0xff)
                continue
            }
            if (len > 63 || p + 1 + len > b.size) return null
            if (sb.isNotEmpty()) sb.append('.')
            for (i in 0 until len) sb.append((b[p + 1 + i].toInt() and 0xff).toChar().lowercaseChar())
            if (sb.length > 253) return null
            p += 1 + len
        }
        return sb.toString()
    }
}
