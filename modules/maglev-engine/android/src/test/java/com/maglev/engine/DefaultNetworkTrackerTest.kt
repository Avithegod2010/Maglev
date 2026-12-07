package com.maglev.engine

import com.maglev.engine.network.BoostInputs
import com.maglev.engine.network.BoostPolicy
import com.maglev.engine.network.BoostPrefs
import com.maglev.engine.network.DefaultNetworkTracker
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DefaultNetworkTrackerTest {
    @Test fun firstNetworkIsNotASwitch() {
        val t = DefaultNetworkTracker<String>()
        assertFalse(t.available("wifi"))
    }

    @Test fun sameNetworkAgainIsNotASwitch() {
        val t = DefaultNetworkTracker<String>()
        t.available("wifi")
        assertFalse(t.available("wifi"))
    }

    @Test fun wifiToMobileIsASwitch() {
        val t = DefaultNetworkTracker<String>()
        t.available("wifi")
        assertTrue(t.available("cell"))
    }

    @Test fun lossOfTheDefaultClearsEverything() {
        val t = DefaultNetworkTracker<String>()
        t.available("wifi")
        assertTrue(t.lost("wifi"))
        // Back after a full loss: nothing was transferring, so not a switch.
        assertFalse(t.available("wifi"))
    }

    @Test fun lateLossOfTheOldNetworkIsIgnored() {
        val t = DefaultNetworkTracker<String>()
        t.available("wifi")
        t.available("cell")
        assertFalse(t.lost("wifi"))
        assertTrue(t.lost("cell"))
    }

    @Test fun resetForgetsTheNetwork() {
        val t = DefaultNetworkTracker<String>()
        t.available("wifi")
        t.reset()
        assertFalse(t.available("cell"))
    }

    private val running = BoostInputs(enabled = true, wanted = true, onWifi = true)

    @Test fun boostRunsWhenNothingBlocksIt() {
        assertTrue(BoostPolicy.wants(running))
        assertEquals("waiting", BoostPolicy.state(running, handleSet = false, unavailable = false))
        assertEquals("boosting", BoostPolicy.state(running, handleSet = true, unavailable = false))
        assertEquals("unavailable", BoostPolicy.state(running, handleSet = false, unavailable = true))
    }

    @Test fun precedenceFollowsTheList() {
        val all = running.copy(wifiOnly = true, vpnOnly = true, proxySet = true, vpn = true, roaming = true, dataSaver = true,
            batterySaver = true, hot = true, chargingOnly = true, charging = false, capHit = true, stopped = true)
        assertEquals("wifiOnly", BoostPolicy.blocker(all))
        assertEquals("vpnOnly", BoostPolicy.blocker(all.copy(wifiOnly = false)))
        assertEquals("vpn", BoostPolicy.blocker(all.copy(wifiOnly = false, vpnOnly = false, proxySet = false)))
        assertEquals("limit", BoostPolicy.blocker(running.copy(capHit = true, stopped = true)))
        assertEquals("stopped", BoostPolicy.blocker(running.copy(stopped = true)))
        assertEquals("off", BoostPolicy.blocker(all.copy(enabled = false)))
    }

    @Test fun idleWithoutWorkOrWifi() {
        assertEquals("idle", BoostPolicy.state(running.copy(wanted = false), handleSet = false, unavailable = false))
        assertEquals("idle", BoostPolicy.state(running.copy(onWifi = false), handleSet = false, unavailable = false))
    }

    @Test fun thermalHasHysteresis() {
        assertEquals(android.os.PowerManager.THERMAL_STATUS_SEVERE, BoostPolicy.THERMAL_SEVERE)
        assertEquals(android.os.PowerManager.THERMAL_STATUS_MODERATE, BoostPolicy.THERMAL_MODERATE)
        assertTrue(BoostPolicy.hot(false, android.os.PowerManager.THERMAL_STATUS_SEVERE))
        assertFalse(BoostPolicy.hot(false, android.os.PowerManager.THERMAL_STATUS_MODERATE))
        assertTrue(BoostPolicy.hot(true, android.os.PowerManager.THERMAL_STATUS_MODERATE))
        assertFalse(BoostPolicy.hot(true, android.os.PowerManager.THERMAL_STATUS_LIGHT))
    }

    @Test fun notificationTextUsesDecimalSizes() {
        assertEquals("Boost mode \u00B7 312 MB of 1 GB today", BoostPolicy.subText("boosting", true, 312_400_000L, 1_000_000_000L, "day"))
        assertEquals("Boost mode \u00B7 1.5 GB of 2 GB this month", BoostPolicy.subText("boosting", true, 1_500_000_000L, 2_000_000_000L, "month"))
        assertEquals("Boost mode \u00B7 312 MB today", BoostPolicy.subText("boosting", true, 312_400_000L, 0L, "day"))
        assertEquals("Boost mode \u00B7 1.5 GB this month", BoostPolicy.subText("boosting", true, 1_500_000_000L, 0L, "month"))
        assertEquals(0L, BoostPrefs.fromRules(mapOf("limitMb" to 0)).limitBytes)
        assertEquals(1000, BoostPrefs.fromRules(mapOf("limitMb" to -5)).limitMb)
        assertEquals(1000, BoostPrefs.fromRules(mapOf("limitMb" to 10)).limitMb)
        assertEquals(1000, BoostPrefs.fromRules(mapOf("limitMb" to 2_000_000)).limitMb)
        assertEquals(750, BoostPrefs.fromRules(mapOf("limitMb" to 750)).limitMb)
        assertEquals(null, BoostPolicy.subText("boosting", false, 0L, 1L, "day"))
        assertEquals(null, BoostPolicy.subText("stopped", true, 0L, 1L, "day"))
    }
}
