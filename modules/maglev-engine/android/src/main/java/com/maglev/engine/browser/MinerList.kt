package com.maglev.engine.browser

import android.content.Context
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Crypto-mining domains (assets/miners.txt). Checked on every subresource whatever the ad-block switch, Allowed sites
 * or a visit's exemption say, so a site can never mine on the phone. The ad and tracker lists are the filter engine's
 * (filters/FilterStore); this small set stays a [DomainSet] in Kotlin. Immutable once loaded, so request threads read
 * it without locks.
 */
object MinerList {
    private const val ASSET = "miners.txt"
    private val started = AtomicBoolean(false)
    private val ready = CountDownLatch(1)
    @Volatile private var set = DomainSet.EMPTY

    /** Loads the list in the background, once. Safe from any thread. */
    fun warm(context: Context) {
        if (!started.compareAndSet(false, true)) return
        val app = context.applicationContext
        Thread({
            try {
                set = DomainSet(app.assets.open(ASSET).use { BlocklistParser.parse(BlocklistParser.readCapped(it)) })
            } catch (_: Throwable) {
                // No miner list: the filter lists still block what they hold.
            } finally {
                ready.countDown()
            }
        }, "maglev-miners").start()
    }

    /** The mining domains. Waits briefly for the first load (a few KB): request threads only, never the main thread. */
    fun matcher(): DomainSet {
        if (ready.count > 0) ready.await(3, TimeUnit.SECONDS)
        return set
    }
}
