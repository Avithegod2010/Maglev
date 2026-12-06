package com.maglev.engine.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CompletionPolicyTest {
    @Test fun notifiesOnEdgeAfterDownloading() = assertTrue(CompletionPolicy.shouldNotify(false, true, true))
    @Test fun recheckNeverNotifies() = assertFalse(CompletionPolicy.shouldNotify(false, true, false))
    @Test fun firstSightingNeverNotifies() = assertFalse(CompletionPolicy.shouldNotify(null, true, true))
    @Test fun alreadyFinishedNeverNotifies() = assertFalse(CompletionPolicy.shouldNotify(true, true, true))
    @Test fun stillUnfinishedNeverNotifies() = assertFalse(CompletionPolicy.shouldNotify(false, false, true))

    @Test fun quietEdgeNeverNotifies() = assertFalse(CompletionPolicy.shouldNotify(false, true, true, quiet = true))
    @Test fun notQuietStillNotifies() = assertTrue(CompletionPolicy.shouldNotify(false, true, true, quiet = false))

    @Test fun bodyWithSize() = assertEquals("Downloaded · 1.5 GB", CompletionPolicy.body(1_610_612_736L))
    @Test fun bodyMegabytes() = assertEquals("Downloaded · 700.0 MB", CompletionPolicy.body(700L * 1024 * 1024))
    @Test fun bodyKilobytes() = assertEquals("Downloaded · 2 KB", CompletionPolicy.body(2048))
    @Test fun bodyBytes() = assertEquals("Downloaded · 12 B", CompletionPolicy.body(12))
    @Test fun bodyUnknownSize() = assertEquals("Downloaded", CompletionPolicy.body(0))
    @Test fun summaryTitle() = assertEquals("3 downloads finished", CompletionPolicy.summaryTitle(3))
    @Test fun summaryTitleOne() = assertEquals("1 download finished", CompletionPolicy.summaryTitle(1))
}

class DownloadNoticeTextTest {
    private val sep = DownloadNoticeText.SEP

    @Test fun etaWords() {
        assertEquals("under 1 min", DownloadNoticeText.eta(30))
        assertEquals("4 min", DownloadNoticeText.eta(200))
        assertEquals("2 h 5 min", DownloadNoticeText.eta(7500))
        assertNull(DownloadNoticeText.eta(-1))
    }

    @Test fun etaAboutKeepsUnderOneMinuteWithoutAbout() {
        assertEquals("about 4 min left", DownloadNoticeText.etaAbout(200))
        assertEquals("under 1 min left", DownloadNoticeText.etaAbout(10))
        assertNull(DownloadNoticeText.etaAbout(-1))
    }

    @Test fun shortNameIsKept() = assertEquals("Ubuntu.iso", DownloadNoticeText.cutName("Ubuntu.iso"))

    @Test fun longNameIsCutInTheMiddleAndKeepsItsExtension() {
        val cut = DownloadNoticeText.cutName("A".repeat(60) + ".mkv")
        assertEquals(40, cut.length)
        assertTrue(cut.endsWith(".mkv"))
        assertTrue(cut.contains("…"))
        assertTrue(cut.startsWith("AAAA"))
    }

    @Test fun cutNeverSplitsAPair() {
        val name = "😀".repeat(30) + ".png"
        val cut = DownloadNoticeText.cutName(name)
        assertFalse(Character.isHighSurrogate(cut[cut.indexOf('…') - 1]))
        assertFalse(Character.isLowSurrogate(cut[cut.indexOf('…') + 1]))
    }

    @Test fun oneText() = assertEquals("45%${sep}2.00 MB/s${sep}3 min left", DownloadNoticeText.oneText(45, 2L * 1024 * 1024, 180))
    @Test fun oneTextWithoutPercentOrEta() = assertEquals("2.00 MB/s", DownloadNoticeText.oneText(-1, 2L * 1024 * 1024, -1))

    @Test fun severalTitle() = assertEquals(
        "3 on the way${sep}2.00 MB/s${sep}about 4 min left", DownloadNoticeText.severalTitle(3, 2L * 1024 * 1024, 200),
    )

    @Test fun severalTitleWithoutEta() = assertEquals("3 on the way${sep}2.00 MB/s", DownloadNoticeText.severalTitle(3, 2L * 1024 * 1024, -1))
    @Test fun savedLine() = assertEquals("2 on the way${sep}1 saved", DownloadNoticeText.savedTitle(2, 1))
    @Test fun mixedTitle() = assertEquals("1 on the way${sep}1 seeding${sep}1 reading", DownloadNoticeText.mixedTitle(1, 1, 1, 0))
    @Test fun mixedTitleLeavesOutZeros() = assertEquals("1 seeding${sep}2 reading", DownloadNoticeText.mixedTitle(0, 1, 2, 0))
    @Test fun mixedText() = assertEquals("2.00 MB/s down${sep}180 KB/s up", DownloadNoticeText.mixedText(2L * 1024 * 1024, 180L * 1024))
    @Test fun mixedTextEmptyWhenNothingMoves() = assertEquals("", DownloadNoticeText.mixedText(0, 0))

    @Test fun rows() {
        assertEquals("Ubuntu.iso${sep}45%", DownloadNoticeText.rowDownloading("Ubuntu.iso", 45, 0))
        assertEquals("Ubuntu.iso${sep}120.0 MB", DownloadNoticeText.rowDownloading("Ubuntu.iso", -1, 120L * 1024 * 1024))
        assertEquals("Mint.iso${sep}Seeding ↑ 180 KB/s", DownloadNoticeText.rowSeeding("Mint.iso", 180L * 1024))
        assertEquals("youtube.com${sep}Reading…", DownloadNoticeText.rowReading("youtube.com"))
        assertEquals("Album.zip${sep}Waiting", DownloadNoticeText.rowQueued("Album.zip"))
        assertEquals("+2 more", DownloadNoticeText.moreRow(2))
    }

    @Test fun waitingStates() {
        assertEquals("3 downloads will go on by themselves", DownloadNoticeText.goOnByThemselves(3))
        assertEquals("1 download will go on by itself", DownloadNoticeText.goOnByThemselves(1))
        val wifi = TransferSummary(pausedByRules = 3, ruleReason = "wifi_only")
        assertEquals("Paused: waiting for Wi-Fi", DownloadNoticeText.stateTitle(wifi))
        assertEquals("3 downloads will go on by themselves", DownloadNoticeText.stateText(wifi))
        val vpn = TransferSummary(pausedByRules = 2, ruleReason = "vpn_required")
        assertEquals("Paused: waiting for VPN", DownloadNoticeText.stateTitle(vpn))
        assertEquals("Turn on your VPN to go on", DownloadNoticeText.stateText(vpn))
    }

    @Test fun pausedByYouAndSeedingOnlyKeepTheirWords() {
        val paused = TransferSummary(pausedByUser = 3, pausedByAll = 3)
        assertEquals("Paused · 3 downloads", DownloadNoticeText.stateTitle(paused))
        assertEquals("Tap Resume all to continue", DownloadNoticeText.stateText(paused))
        // Paused by hand only: Resume all wouldn't start them, so the text doesn't name it.
        val byHand = TransferSummary(pausedByUser = 1)
        assertEquals("Paused · 1 download", DownloadNoticeText.stateTitle(byHand))
        assertEquals("", DownloadNoticeText.stateText(byHand))
        val seeding = TransferSummary(seeding = 2, upBps = 180L * 1024)
        assertEquals("Seeding 2 torrents", DownloadNoticeText.stateTitle(seeding))
        assertEquals("↑ 180 KB/s", DownloadNoticeText.stateText(seeding))
    }

    @Test fun publicVersions() {
        assertEquals("3 on the way${sep}2.00 MB/s", DownloadNoticeText.publicOnWay(3, 2L * 1024 * 1024))
        assertEquals("1 download${sep}45%", DownloadNoticeText.publicChild(45))
        assertEquals("All saved${sep}3 files", DownloadNoticeText.batchPublic(3, true))
        assertEquals("1 file saved", DownloadNoticeText.batchPublic(1, true))
        assertEquals("2 files saved", DownloadNoticeText.batchPublic(2, false))
    }

    @Test fun batchTitles() {
        assertEquals("Ubuntu.iso", DownloadNoticeText.batchTitle(listOf("Ubuntu.iso"), 0, 0))
        assertEquals("All saved${sep}3 files", DownloadNoticeText.batchTitle(listOf("a", "b", "c"), 0, 0))
        assertEquals("2 saved${sep}1 stopped", DownloadNoticeText.batchTitle(listOf("a", "b"), 1, 0))
        assertEquals("2 saved${sep}1 paused", DownloadNoticeText.batchTitle(listOf("a", "b"), 0, 1))
        assertEquals("1 saved${sep}1 stopped", DownloadNoticeText.batchTitle(listOf("a"), 1, 0))
    }

    @Test fun batchTexts() {
        assertEquals("Saved${sep}1.5 GB", DownloadNoticeText.batchText(listOf("a"), 1_610_612_736L, true))
        assertEquals("Saved", DownloadNoticeText.batchText(listOf("a"), 0, true))
        assertEquals("a, b", DownloadNoticeText.batchText(listOf("a", "b"), 0, false))
    }
}

class DownloadNoticeModelTest {
    private val sep = DownloadNoticeText.SEP
    private val mib = 1024L * 1024
    private val m = DownloadNoticeModel
    private val dl = DownloadNoticeModel.Phase.DOWNLOADING

    private fun item(
        key: String,
        phase: DownloadNoticeModel.Phase = dl,
        kind: DownloadNoticeModel.Kind = DownloadNoticeModel.Kind.TORRENT,
        done: Long = 0,
        total: Long = 100 * mib,
        bps: Long = mib,
        eta: Long = -1,
        added: Long = 0,
        name: String = "$key.iso",
        up: Long = 0,
    ) = DownloadNoticeModel.Item(key, name, kind, phase, done, total, bps, up, eta, added)

    private fun summary(
        downloading: Int = 0, queued: Int = 0, seeding: Int = 0, paused: Int = 0, init: Int = 0,
        rules: Int = 0, reason: String? = null, down: Long = 0, up: Long = 0, byAll: Int = 0,
    ) = TransferSummary(
        downloading = downloading, seeding = seeding, queued = queued, pausedByUser = paused, downBps = down, upBps = up,
        pausedByRules = rules, initializing = init, ruleReason = reason, pausedByAll = byAll,
    )

    private fun build(items: List<DownloadNoticeModel.Item>, s: TransferSummary, followed: Set<String> = emptySet(), saved: List<DownloadNoticeModel.Saved> = emptyList()) =
        m.build(items, followed, s, saved)

    private fun three() = listOf(item("a"), item("b"), item("c"))

    @Test fun boostLineAndStopReachTheSummaryInEveryState() {
        val boost = TransferSummary(downloading = 3, boostText = "Boost on", boostStoppable = true)
        val n = build(three(), boost)
        assertEquals("Boost on", n.boostText)
        assertTrue(n.boostStoppable)
        val waiting = build(emptyList(), TransferSummary(pausedByRules = 1, ruleReason = "wifi_only", boostText = "Boost on", boostStoppable = true))
        assertEquals("Boost on", waiting.boostText)
        assertTrue(waiting.boostStoppable)
        assertEquals(null, build(three(), summary(downloading = 3)).boostText)
    }

    // region counts, ETA, copy

    @Test fun threeDownloadsHaveOneLineWithEta() {
        val n = build(three(), summary(downloading = 3))
        // 300 MiB left at 3 MiB/s is 100 s.
        assertEquals("3 on the way${sep}3.00 MB/s${sep}about 2 min left", n.title)
        assertEquals("", n.text)
        assertTrue(n.promote)
        assertTrue(n.pauseAll)
        assertFalse(n.resumeAll)
        assertEquals("Open Maglev", n.openLabel)
    }

    @Test fun oneDownloadKeepsItsNameAndTheEnginesEta() {
        val n = build(listOf(item("a", done = 45 * mib, bps = 2 * mib, eta = 180, name = "Ubuntu-24.04.iso")), summary(downloading = 1))
        assertEquals("Ubuntu-24.04.iso", n.title)
        assertEquals("45%${sep}2.00 MB/s${sep}3 min left", n.text)
        assertEquals("45%", n.chip)
        assertEquals("a", n.tapKey)
        assertTrue(n.rows.isEmpty())
        assertEquals("1 on the way${sep}2.00 MB/s", n.publicTitle)
        assertEquals("Unlock to see more", n.publicText)
    }

    @Test fun severalPublicVersionHasNoNames() {
        val n = build(three(), summary(downloading = 3))
        assertEquals("3 on the way${sep}3.00 MB/s", n.publicTitle)
        assertEquals("Unlock to see more", n.publicText)
        assertNull(n.tapKey)
    }

    @Test fun etaIsLeftOutWhenAnythingIsQueued() {
        assertEquals(-1L, m.etaSecs(listOf(item("a"), item("b", phase = DownloadNoticeModel.Phase.QUEUED))))
    }

    @Test fun etaIsLeftOutForAnUnknownSizeOrNoSpeed() {
        assertEquals(-1L, m.etaSecs(listOf(item("a"), item("b", total = 0))))
        assertEquals(-1L, m.etaSecs(listOf(item("a", bps = 0), item("b", bps = 0))))
    }

    @Test fun etaForSeveralIsLeftOverSpeed() {
        assertEquals(100L, m.etaSecs(three()))
    }

    @Test fun etaForOneIsTheEnginesOwn() {
        assertEquals(77L, m.etaSecs(listOf(item("a", eta = 77))))
        assertEquals(-1L, m.etaSecs(listOf(item("a", eta = -1))))
    }

    @Test fun titleWithoutEtaWhenQueued() {
        val n = build(three() + item("q", phase = DownloadNoticeModel.Phase.QUEUED), summary(downloading = 3, queued = 1))
        assertEquals("4 on the way${sep}3.00 MB/s", n.title)
    }

    @Test fun chipIsSummedDoneOverSummedTotal() {
        val n = build(listOf(item("a", done = 50 * mib), item("b", done = 0)), summary(downloading = 2))
        assertEquals("25%", n.chip)
    }

    @Test fun sizeUnknownLeavesTheChipOutAndTheBarIndeterminate() {
        val n = build(listOf(item("a", total = 0, done = 5 * mib, bps = mib), item("b", total = 0, bps = mib)), summary(downloading = 2))
        assertNull(n.chip)
        assertTrue(n.indeterminate)
        assertEquals(1, n.slots.size)
        assertEquals(m.TORRENT_DONE, n.slots[0].segs[0].color)
        assertEquals(-1, n.barPct)
    }

    @Test fun mixedWithSeedingAndReading() {
        val items = listOf(
            item("a", done = 45 * mib, bps = 2 * mib, name = "Ubuntu.iso"),
            item("s", phase = DownloadNoticeModel.Phase.SEEDING, total = 100 * mib, done = 100 * mib, bps = 0, up = 180L * 1024, name = "Mint.iso"),
            DownloadNoticeModel.Item("v:1", "youtube.com", DownloadNoticeModel.Kind.VIDEO, DownloadNoticeModel.Phase.READING),
        )
        val n = build(items, summary(downloading = 1, seeding = 1, up = 180L * 1024, down = 2 * mib))
        assertEquals("1 on the way${sep}1 seeding${sep}1 reading", n.title)
        assertEquals("2.00 MB/s down${sep}180 KB/s up", n.text)
        assertEquals(
            listOf("Ubuntu.iso${sep}45%", "youtube.com${sep}Reading…", "Mint.iso${sep}Seeding ↑ 180 KB/s"), n.rows,
        )
    }

    @Test fun readingOnlyIsAnIndeterminateBar() {
        val n = build(listOf(DownloadNoticeModel.Item("v:1", "youtube.com", DownloadNoticeModel.Kind.VIDEO, DownloadNoticeModel.Phase.READING)), summary())
        assertEquals("1 reading", n.title)
        assertTrue(n.indeterminate)
        assertFalse(n.promote)
        assertNull(n.chip)
    }

    @Test fun finishedInTheBatchShowInTheLine() {
        val saved = listOf(DownloadNoticeModel.Saved("t:z", "z.iso", 10, DownloadNoticeModel.Kind.TORRENT, 0))
        val n = build(listOf(item("a", done = 10 * mib), item("b", done = 20 * mib)), summary(downloading = 2), saved = saved)
        assertEquals("2 on the way${sep}1 saved", n.title)
        // 170 MiB left at 2 MiB/s is 85 s.
        assertEquals("2.00 MB/s${sep}about 2 min left", n.text)
        assertEquals("Open", n.openLabel)
        // The finished slot comes first and is full.
        assertEquals(3, n.slots.size)
        assertEquals(listOf(DownloadNoticeModel.Seg(100, m.TORRENT_DONE)), n.slots[0].segs)
    }

    @Test fun everythingOnTheWayHasItsOwnNotification() {
        val n = build(listOf(item("a"), item("b")), summary(downloading = 2), followed = setOf("a", "b"))
        assertEquals("2 on the way", n.title)
        assertEquals("Each has its own notification", n.text)
        assertFalse(n.showBar)
        assertTrue(n.pauseAll)
    }

    @Test fun aFollowedDownloadsNameNeverReachesTheQueuedFallback() {
        val items = listOf(item("a"), item("q", phase = DownloadNoticeModel.Phase.QUEUED))
        val s = TransferSummary(downloading = 1, queued = 1, primaryName = "a.iso")
        val n = build(items, s, followed = setOf("a"))
        assertFalse(n.title.contains("a.iso"))
        assertFalse(n.publicTitle.contains("a.iso"))
        assertEquals("Waiting for a free slot", n.text)
    }

    @Test fun aFollowedItemLeavesTheCount() {
        val n = build(three(), summary(downloading = 3), followed = setOf("a"))
        assertTrue(n.title.startsWith("2 on the way"))
        assertEquals(2, n.slots.size)
    }

    @Test fun seedingOnlyHasNoBar() {
        val n = build(listOf(item("s", phase = DownloadNoticeModel.Phase.SEEDING, up = 180L * 1024)), summary(seeding = 1, up = 180L * 1024))
        assertEquals("Seeding 1 torrent", n.title)
        assertFalse(n.showBar)
        // One seeding torrent: a tap opens its page.
        assertEquals("s", n.tapKey)
    }

    @Test fun twoSeedingTorrentsOpenTransfers() {
        val items = listOf(item("s1", phase = DownloadNoticeModel.Phase.SEEDING), item("s2", phase = DownloadNoticeModel.Phase.SEEDING))
        assertNull(build(items, summary(seeding = 2)).tapKey)
    }

    @Test fun aFinishedTorrentThatSeedsHasOneSlotNotTwo() {
        val saved = listOf(DownloadNoticeModel.Saved("s", "s.iso", 10, DownloadNoticeModel.Kind.TORRENT, 0))
        val items = listOf(item("s", phase = DownloadNoticeModel.Phase.SEEDING, up = 5), item("a", done = 10 * mib), item("b", done = 20 * mib))
        val n = build(items, summary(downloading = 2, seeding = 1), saved = saved)
        // The saved slot, then one per download.
        assertEquals(3, n.slots.size)
    }

    @Test fun pausedByYouOffersResumeAll() {
        val n = build(listOf(item("a", phase = DownloadNoticeModel.Phase.PAUSED)), summary(paused = 1, byAll = 1))
        assertEquals("Paused · 1 download", n.title)
        assertTrue(n.resumeAll)
        assertFalse(n.pauseAll)
    }

    @Test fun aPauseByHandAloneOffersNoResumeAll() {
        // Resume all starts only what Pause all stopped, so with downloads running and one paused by hand it isn't offered.
        val items = three() + item("p", phase = DownloadNoticeModel.Phase.PAUSED)
        val n = build(items, summary(downloading = 3, paused = 1))
        assertTrue(n.pauseAll)
        assertFalse(n.resumeAll)
    }

    @Test fun pausedByAllCountsOnlyPausedItemsPauseAllStopped() {
        val items = listOf(
            item("a", phase = DownloadNoticeModel.Phase.PAUSED),
            item("b", phase = DownloadNoticeModel.Phase.PAUSED),
            item("c"),
        )
        assertEquals(1, DownloadNoticeModel.pausedByAllCount(items, setOf("a", "c")))
        assertEquals(0, DownloadNoticeModel.pausedByAllCount(items, emptySet()))
    }

    @Test fun waitingForWifiWinsOverAPauseByHand() {
        // Wi-Fi only on mobile data with one download paused by hand: the wait is the news, and the waiting ones are counted.
        val items = listOf(
            item("a", phase = DownloadNoticeModel.Phase.PAUSED_RULE),
            item("b", phase = DownloadNoticeModel.Phase.PAUSED_RULE),
            item("p", phase = DownloadNoticeModel.Phase.PAUSED),
        )
        val n = build(items, summary(paused = 1, rules = 2, reason = "wifi_only"))
        assertEquals("Paused: waiting for Wi-Fi", n.title)
        assertEquals("2 downloads will go on by themselves", n.text)
        assertFalse(n.pauseAll)
        assertFalse(n.resumeAll)
        // After Pause all, its downloads can still be started from here.
        assertTrue(build(items, summary(paused = 1, rules = 2, reason = "wifi_only", byAll = 1)).resumeAll)
    }

    @Test fun waitingForWifiOffersOnlyOpen() {
        val n = build(listOf(item("a", phase = DownloadNoticeModel.Phase.PAUSED_RULE)), summary(rules = 3, reason = "wifi_only"))
        assertEquals("Paused: waiting for Wi-Fi", n.title)
        assertEquals("3 downloads will go on by themselves", n.text)
        assertFalse(n.pauseAll)
        assertFalse(n.resumeAll)
        assertFalse(n.showBar)
    }

    @Test fun storageFullOpensTheStoragePage() {
        val n = build(emptyList(), summary(rules = 1, reason = "storage_full"))
        assertEquals("free-space", n.tapRoute)
    }

    @Test fun lookingForInfoCountsUntilTheGiveUp() {
        val a = item("a", phase = DownloadNoticeModel.Phase.INITIALIZING, total = 0, bps = 0)
        assertEquals("Looking for torrent info…", build(listOf(a), summary(init = 1)).text)
        // The summary gave up (init 0): the item no longer counts as on the way.
        val gone = build(listOf(a), summary(init = 0))
        assertFalse(gone.showBar)
        assertEquals("Maglev", gone.title)
    }

    // endregion

    // region rows

    @Test fun rowsAreCappedAtThreeThenMore() {
        val items = (1..5).map { item("k$it", bps = it * mib, done = 10L * it * mib, name = "file$it.iso") }
        val n = build(items, summary(downloading = 5))
        assertEquals(4, n.rows.size)
        // Fastest first.
        assertEquals("file5.iso${sep}50%", n.rows[0])
        assertEquals("+2 more", n.rows[3])
    }

    @Test fun rowOrderIsDownloadingReadingQueuedSeeding() {
        val items = listOf(
            item("s", phase = DownloadNoticeModel.Phase.SEEDING, up = 5, name = "seed.iso"),
            item("q", phase = DownloadNoticeModel.Phase.QUEUED, name = "queued.iso"),
            DownloadNoticeModel.Item("v:1", "site.com", DownloadNoticeModel.Kind.VIDEO, DownloadNoticeModel.Phase.READING),
            item("d", name = "down.iso", done = 10 * mib),
        )
        val n = build(items, summary(downloading = 1, queued = 1, seeding = 1))
        assertEquals(
            listOf("down.iso${sep}10%", "site.com${sep}Reading…", "queued.iso${sep}Waiting"),
            n.rows.take(3),
        )
        assertEquals("+1 more", n.rows[3])
    }

    @Test fun aTieInSpeedGoesToTheNewest() {
        val n = build(listOf(item("old", added = 1, name = "old.iso"), item("new", added = 2, name = "new.iso")), summary(downloading = 2))
        assertTrue(n.rows[0].startsWith("new.iso"))
    }

    @Test fun aLongNameIsCutToFortyWithItsExtension() {
        val n = build(listOf(item("a", name = "B".repeat(70) + ".mkv"), item("b")), summary(downloading = 2))
        val name = n.rows[0].substringBefore(sep)
        assertEquals(40, name.length)
        assertTrue(name.endsWith(".mkv"))
    }

    @Test fun expandedTextJoinsTheLineAndTheRows() {
        val n = build(three(), summary(downloading = 3))
        assertEquals(n.rows.joinToString("\n"), n.expandedText)
    }

    // endregion

    // region slots

    @Test fun oneSlotPerDownloadWithItsOwnFill() {
        val n = build(
            listOf(item("a", done = 45 * mib), item("b", kind = DownloadNoticeModel.Kind.VIDEO, done = 72 * mib), item("c", kind = DownloadNoticeModel.Kind.LINK, done = 20 * mib)),
            summary(downloading = 3),
        )
        assertEquals(3, n.slots.size)
        assertEquals(listOf(DownloadNoticeModel.Seg(45, m.TORRENT_DONE), DownloadNoticeModel.Seg(55, m.TRACK)), n.slots.first { it.segs[0].color == m.TORRENT_DONE }.segs)
        assertTrue(n.slots.any { it.segs[0] == DownloadNoticeModel.Seg(72, m.VIDEO_DONE) })
        assertTrue(n.slots.any { it.segs[0] == DownloadNoticeModel.Seg(20, m.LINK_DONE) })
        assertEquals(300, n.progressMax)
    }

    @Test fun onePercentIsAnEmptySlotAndNinetyNineAFullOne() {
        assertEquals(listOf(DownloadNoticeModel.Seg(100, m.TRACK)), m.slotFor(1, m.TORRENT_DONE).segs)
        assertEquals(listOf(DownloadNoticeModel.Seg(100, m.TORRENT_DONE)), m.slotFor(99, m.TORRENT_DONE).segs)
    }

    @Test fun partsAreFoldedBelowFour() {
        assertEquals(listOf(DownloadNoticeModel.Seg(100, m.TRACK)), m.slotFor(3, m.VIDEO_DONE).segs)
        assertEquals(listOf(DownloadNoticeModel.Seg(4, m.VIDEO_DONE), DownloadNoticeModel.Seg(96, m.TRACK)), m.slotFor(4, m.VIDEO_DONE).segs)
        assertEquals(listOf(DownloadNoticeModel.Seg(96, m.VIDEO_DONE), DownloadNoticeModel.Seg(4, m.TRACK)), m.slotFor(96, m.VIDEO_DONE).segs)
        assertEquals(listOf(DownloadNoticeModel.Seg(100, m.VIDEO_DONE)), m.slotFor(97, m.VIDEO_DONE).segs)
        assertEquals(listOf(DownloadNoticeModel.Seg(100, m.VIDEO_DONE)), m.slotFor(100, m.VIDEO_DONE).segs)
        assertEquals(listOf(DownloadNoticeModel.Seg(100, m.TRACK)), m.slotFor(0, m.VIDEO_DONE).segs)
    }

    @Test fun everySegmentIsAtLeastFourLong() {
        for (p in 0..100) assertTrue("pct $p", m.slotFor(p, m.LINK_DONE).segs.all { it.length >= m.MIN_PART })
    }

    @Test fun oneAndNinetyNineStillMakeTwoSlots() {
        val n = build(listOf(item("a", done = 1 * mib), item("b", done = 99 * mib)), summary(downloading = 2))
        assertEquals(2, n.slots.size)
        assertEquals(200, n.progressMax)
    }

    @Test fun sixItemsMakeFiveSlotsTheLastIsTheRest() {
        // Speeds 6..1 put items 5 and 6 (50% done each) in "the rest".
        val items = (1..6).map { item("k$it", bps = (7L - it) * mib, done = (if (it >= 5) 50 else 10) * mib) }
        val n = build(items, summary(downloading = 6))
        assertEquals(5, n.slots.size)
        assertEquals(listOf(DownloadNoticeModel.Seg(50, m.REST_DONE), DownloadNoticeModel.Seg(50, m.TRACK)), n.slots[4].segs)
        assertEquals(500, n.progressMax)
        assertTrue(n.slots.sumOf { it.segs.size } <= 10)
    }

    @Test fun theRestSlotIsEmptyWhenNothingThereIsKnown() {
        val items = (1..6).map { item("k$it", bps = (7L - it) * mib, total = if (it >= 5) 0 else 100 * mib) }
        val n = build(items, summary(downloading = 6))
        assertEquals(listOf(DownloadNoticeModel.Seg(100, m.TRACK)), n.slots[4].segs)
    }

    @Test fun savedItemsTakeSlotsToo() {
        val saved = (1..5).map { DownloadNoticeModel.Saved("t:s$it", "s$it", 100, DownloadNoticeModel.Kind.TORRENT, 0) }
        val n = build(listOf(item("a")), summary(downloading = 1), saved = saved)
        assertEquals(5, n.slots.size)
    }

    @Test fun seedingGetsAFullSlotWhileSomethingElseRuns() {
        val n = build(
            listOf(item("a", done = 10 * mib), item("s", phase = DownloadNoticeModel.Phase.SEEDING, up = 5)),
            summary(downloading = 1, seeding = 1),
        )
        assertEquals(2, n.slots.size)
        assertTrue(n.slots.any { it.segs == listOf(DownloadNoticeModel.Seg(100, m.TORRENT_DONE)) })
    }

    @Test fun plainBarPercentIsThePercentOfWhatDownloads() {
        val n = build(listOf(item("a", done = 20 * mib), item("b", done = 40 * mib)), summary(downloading = 2))
        assertEquals(30, n.barPct)
    }

    // endregion

    // region items from the engine's lists

    @Test fun itemsFromTheLists() {
        val torrents = listOf(
            mapOf("id" to "abc", "name" to "A", "state" to "DOWNLOADING", "progress_bytes" to 5L, "total_bytes" to 10L, "down_bps" to 3L),
            mapOf("id" to "def", "name" to "B", "state" to "PAUSED", "paused_by" to "wifi_only"),
            mapOf("id" to "ghi", "name" to "C", "state" to "PAUSED", "paused_by" to "user"),
            mapOf("id" to "mov", "name" to "D", "state" to "MOVING"),
        )
        val downloads = listOf(
            mapOf("id" to "dl_1", "name" to "V", "state" to "downloading", "from_read" to true, "downloaded" to 4L, "size" to 8L),
            mapOf("id" to "dl_2", "name" to "L", "state" to "resolving"),
            mapOf("id" to "dl_3", "name" to "F", "state" to "finished"),
            mapOf("id" to "dl_4", "name" to "E", "state" to "error"),
            mapOf("id" to "dl_5", "name" to "N", "state" to "needs_link"),
        )
        val items = m.items(torrents, downloads, listOf(DownloadNoticeModel.Reading("j1", "youtube.com", 1)))
        assertEquals(listOf("t:abc", "t:def", "t:ghi", "d:dl_1", "d:dl_2", "d:dl_4", "d:dl_5", "v:j1"), items.map { it.key })
        assertEquals(DownloadNoticeModel.Phase.PAUSED_RULE, items[1].phase)
        assertEquals(DownloadNoticeModel.Phase.PAUSED, items[2].phase)
        assertEquals(DownloadNoticeModel.Kind.VIDEO, items[3].kind)
        assertEquals(DownloadNoticeModel.Kind.LINK, items[4].kind)
        assertTrue(items[5].errored)
        // Needs a new link: stopped, like an error.
        assertTrue(items[6].errored)
        assertEquals(DownloadNoticeModel.Phase.READING, items[7].phase)
    }

    @Test fun aTapOpensTheTorrentRouteForBothKinds() {
        assertEquals("torrent" to "abc", m.routeOf("t:abc"))
        assertEquals("torrent" to "dl_1", m.routeOf("d:dl_1"))
        assertNull(m.routeOf("v:j1"))
    }

    // endregion
}

class DownloadBatchTest {
    private val m = DownloadNoticeModel
    private fun item(key: String, phase: DownloadNoticeModel.Phase = DownloadNoticeModel.Phase.DOWNLOADING, errored: Boolean = false) =
        DownloadNoticeModel.Item(key, key, DownloadNoticeModel.Kind.TORRENT, phase, errored = errored)

    private fun DownloadBatch.save(key: String, at: Long = 0) = recordSaved(key, "$key.iso", 100, DownloadNoticeModel.Kind.TORRENT, at)

    @Test fun aFinishWithNoBatchOpensAndClosesOne() {
        val b = DownloadBatch()
        b.save("t:a")
        val done = b.observe(emptyList(), false, 1000)
        assertEquals(listOf("t:a"), done!!.saved.map { it.key })
        assertFalse(b.isOpen())
        assertNull(b.observe(emptyList(), false, 2000))
    }

    @Test fun theBatchStaysOpenWhileSomethingIsOnTheWay() {
        val b = DownloadBatch()
        assertNull(b.observe(listOf(item("t:a"), item("t:b")), false, 0))
        b.save("t:a")
        assertNull(b.observe(listOf(item("t:b")), false, 1000))
        assertEquals(1, b.savedSnapshot().size)
        b.save("t:b")
        assertEquals(2, b.observe(emptyList(), false, 2000)!!.saved.size)
    }

    @Test fun aRemovedFileLeavesTheBatch() {
        val b = DownloadBatch()
        b.observe(listOf(item("t:a"), item("t:b")), false, 0)
        b.save("t:a")
        assertTrue(b.forget("t:a"))
        assertFalse(b.hasSaved("t:a"))
        b.save("t:b")
        assertEquals(listOf("t:b"), b.observe(emptyList(), false, 1000)!!.saved.map { it.key })
    }

    @Test fun aBatchWhoseOnlyFileWasRemovedSaysNothing() {
        val b = DownloadBatch()
        b.observe(listOf(item("t:a"), item("t:b")), false, 0)
        b.save("t:a")
        b.forget("t:a")
        assertNull(b.observe(emptyList(), false, 1000))
    }

    @Test fun aPendingOpenActionHoldsTheBatch() {
        val b = DownloadBatch()
        b.save("t:a")
        b.expectOpen()
        assertNull(b.observe(emptyList(), false, 0))
        b.settleOpen()
        assertNotNull(b.observe(emptyList(), false, 1))
    }

    @Test fun settleNeverGoesBelowZero() {
        val b = DownloadBatch()
        b.settleOpen()
        b.save("t:a")
        assertNotNull(b.observe(emptyList(), false, 0))
    }

    @Test fun aBatchWithNothingSavedSaysNothing() {
        val b = DownloadBatch()
        assertNull(b.observe(listOf(item("t:a")), false, 0))
        assertTrue(b.isOpen())
        assertNull(b.observe(emptyList(), false, 1000))
        assertFalse(b.isOpen())
    }

    @Test fun aWaitOnARuleHoldsTheBatchOpen() {
        val b = DownloadBatch()
        b.save("t:a")
        assertNull(b.observe(listOf(item("t:w", DownloadNoticeModel.Phase.PAUSED_RULE)), false, 0))
        assertNotNull(b.observe(listOf(item("t:w", DownloadNoticeModel.Phase.PAUSED)), false, 1))
    }

    @Test fun aDownloadThatNeedsANewLinkCountsAsStopped() {
        val b = DownloadBatch()
        val running = DownloadNoticeModel.items(emptyList(), listOf(mapOf<String, Any?>("id" to "x", "state" to "downloading")), emptyList())
        b.observe(running, false, 0)
        b.save("t:a")
        val needsLink = DownloadNoticeModel.items(emptyList(), listOf(mapOf<String, Any?>("id" to "x", "state" to "needs_link")), emptyList())
        assertTrue(needsLink.single().errored)
        assertEquals(1, b.observe(needsLink, false, 1)!!.stopped)
    }

    @Test fun aFinishedSeedWaitingOnARuleDoesNotHoldTheBatch() {
        val b = DownloadBatch()
        b.save("t:a")
        val seedWaiting = DownloadNoticeModel.Item("t:s", "s", DownloadNoticeModel.Kind.TORRENT, DownloadNoticeModel.Phase.PAUSED_RULE, done = 100, total = 100)
        assertNotNull(b.observe(listOf(seedWaiting), false, 0))
        val unfinished = DownloadNoticeModel.Item("t:u", "u", DownloadNoticeModel.Kind.TORRENT, DownloadNoticeModel.Phase.PAUSED_RULE, done = 40, total = 100)
        b.save("t:b")
        assertNull(b.observe(listOf(unfinished), false, 1))
    }

    @Test fun aPauseByYouDoesNotHoldTheBatchAndIsCounted() {
        val b = DownloadBatch()
        b.observe(listOf(item("t:p"), item("t:a")), false, 0)
        b.save("t:a")
        val done = b.observe(listOf(item("t:p", DownloadNoticeModel.Phase.PAUSED)), false, 1)!!
        assertEquals(1, done.paused)
        assertEquals(0, done.stopped)
    }

    @Test fun anErrorIsNotAlsoCountedAsPaused() {
        val b = DownloadBatch()
        b.observe(listOf(item("t:e"), item("t:a"), item("t:p")), false, 0)
        b.save("t:a")
        val done = b.observe(listOf(item("t:e", DownloadNoticeModel.Phase.PAUSED, errored = true), item("t:p", DownloadNoticeModel.Phase.PAUSED)), false, 1)!!
        assertEquals(1, done.stopped)
        assertEquals(1, done.paused)
    }

    @Test fun anErrorIsCountedAsStopped() {
        val b = DownloadBatch()
        b.observe(listOf(item("t:e"), item("t:a")), false, 0)
        b.save("t:a")
        val done = b.observe(listOf(item("t:e", DownloadNoticeModel.Phase.PAUSED, errored = true)), false, 1)!!
        assertEquals(1, done.stopped)
    }

    @Test fun anItemThatWasNeverInTheBatchIsNotCounted() {
        val b = DownloadBatch()
        b.save("t:a")
        val done = b.observe(listOf(item("t:old", DownloadNoticeModel.Phase.PAUSED), item("t:bad", DownloadNoticeModel.Phase.PAUSED, errored = true)), false, 1)!!
        assertEquals(0, done.paused)
        assertEquals(0, done.stopped)
    }

    @Test fun aGivenUpInitializingTorrentDoesNotHoldTheBatch() {
        val b = DownloadBatch()
        b.save("t:a")
        assertNull(b.observe(listOf(item("t:i", DownloadNoticeModel.Phase.INITIALIZING)), false, 0))
        assertNotNull(b.observe(listOf(item("t:i", DownloadNoticeModel.Phase.INITIALIZING)), true, 1))
    }

    @Test fun aLongOpenBatchFlushesAfterTenMinutesAndStaysOpen() {
        val b = DownloadBatch()
        val waiting = listOf(item("t:w"))
        b.observe(waiting, false, 0)
        b.save("t:a", at = 1000)
        assertNull(b.observe(waiting, false, 1000 + DownloadBatch.QUIET_FLUSH_MS - 1))
        val done = b.observe(waiting, false, 1000 + DownloadBatch.QUIET_FLUSH_MS)!!
        assertEquals(listOf("t:a"), done.saved.map { it.key })
        assertTrue(b.isOpen())
        assertTrue(b.savedSnapshot().isEmpty())
        // The next finish starts a new wait and the same batch ends normally.
        b.save("t:b", at = 1000 + DownloadBatch.QUIET_FLUSH_MS + 5)
        assertEquals(listOf("t:b"), b.observe(emptyList(), false, 1000 + DownloadBatch.QUIET_FLUSH_MS + 6)!!.saved.map { it.key })
    }

    @Test fun shutdownFlushesWhatIsSavedAndClosesTheBatch() {
        val b = DownloadBatch()
        b.observe(listOf(item("t:w")), false, 0)
        b.save("t:a")
        val done = b.flush()
        assertEquals(listOf("t:a"), done!!.saved.map { it.key })
        assertFalse(b.isOpen())
        assertNull(b.flush())
    }

    @Test fun flushWithNothingSavedSaysNothing() {
        val b = DownloadBatch()
        b.observe(listOf(item("t:w")), false, 0)
        assertNull(b.flush())
    }

    @Test fun theSameFinishIsCountedOnce() {
        val b = DownloadBatch()
        b.save("t:a")
        b.save("t:a")
        assertEquals(1, b.savedSnapshot().size)
    }

    @Test fun theSizeIsRefinedWhenTheDetailIsRead() {
        val b = DownloadBatch()
        b.save("t:a")
        b.refineSize("t:a", 555)
        b.refineSize("t:a", 0)
        assertEquals(555L, b.savedSnapshot()[0].size)
    }

    @Test fun followedItemsHoldTheBatchLikeAnyOther() {
        // The batch sees every item, whatever the summary leaves out of its count.
        val b = DownloadBatch()
        b.save("t:a")
        assertNull(b.observe(listOf(item("t:f")), false, 0))
    }
}

class NoticeFollowTest {
    private val gib = 1024L * 1024 * 1024

    private fun item(
        key: String,
        p: DownloadNoticeModel.Phase = DownloadNoticeModel.Phase.DOWNLOADING,
        total: Long = 100,
        added: Long = 0,
        errored: Boolean = false,
        by: String? = null,
    ) = DownloadNoticeModel.Item(
        key, "$key.iso", DownloadNoticeModel.Kind.LINK, p, done = total / 2, total = total, addedAt = added, errored = errored, pausedBy = by,
    )

    @Test fun aFinishedTorrentWaitingToSeedIsNeverFollowed() {
        val row = mapOf<String, Any?>("id" to "s", "name" to "s", "state" to "PAUSED", "paused_by" to "seed_metered", "finished" to true, "total_bytes" to 0L)
        val seed = DownloadNoticeModel.items(listOf(row), emptyList(), emptyList()).single()
        assertTrue(seed.finished)
        assertEquals(emptySet<String>(), NoticeFollow.effective(listOf(seed), setOf("t:s"), emptySet(), true))
        assertEquals(emptySet<String>(), NoticeFollow.keep(listOf(seed), emptySet()))
        assertEquals(emptyList<DownloadNoticeModel.Item>(), NoticeFollow.pick(listOf(seed), setOf("t:s"), emptyMap(), emptySet(), false))
        // A link download at 100% may still be checking its file: it keeps its notice until it is really done.
        val checking = item("d:c").copy(done = 100, total = 100)
        assertEquals(setOf("d:c"), NoticeFollow.effective(listOf(checking), setOf("d:c"), emptySet(), false))
    }

    @Test fun onePerDownloadTakesTheFirstFiveInRowOrderAndSkipsSwipedAndEnded() {
        val items = (1..7).map { item("d:$it", added = it.toLong()) } +
            item("d:q", p = DownloadNoticeModel.Phase.QUEUED) +
            item("d:err", errored = true) +
            item("t:seed", p = DownloadNoticeModel.Phase.SEEDING)
        val picked = NoticeFollow.pickEach(items, emptySet(), false)
        assertEquals(5, picked.size)
        // Downloading first, newest first on equal speed; the queued one is past the five.
        assertEquals(listOf("d:7", "d:6", "d:5", "d:4", "d:3"), picked.map { it.key })
        assertEquals(false, NoticeFollow.pickEach(items, setOf("d:7"), false).any { it.key == "d:7" })
        assertEquals(listOf("d:q"), NoticeFollow.pickEach(items.filter { it.key == "d:q" || it.key == "t:seed" || it.key == "d:err" }, emptySet(), false).map { it.key })
    }

    @Test fun bigNeedsTheSwitchAKnownSizeOverOneGibAndNoOptOut() {
        val big = item("t:big", total = 2 * gib)
        val small = item("d:small", total = 50L * 1024 * 1024)
        val unknown = item("d:unknown", total = 0)
        val exactly = item("d:exact", total = gib)
        val all = listOf(big, small, unknown, exactly)
        assertEquals(emptySet<String>(), NoticeFollow.effective(all, emptySet(), emptySet(), false))
        assertEquals(setOf("t:big"), NoticeFollow.effective(all, emptySet(), emptySet(), true))
        assertEquals(emptySet<String>(), NoticeFollow.effective(all, emptySet(), setOf("t:big"), true))
    }

    @Test fun aFollowedItemStaysFollowedWhateverItsSize() {
        val small = item("d:small", total = 10)
        assertEquals(setOf("d:small"), NoticeFollow.effective(listOf(small), setOf("d:small"), emptySet(), false))
    }

    @Test fun seedingAndReadingItemsAreNeverFollowed() {
        val items = listOf(item("t:s", DownloadNoticeModel.Phase.SEEDING), item("v:r", DownloadNoticeModel.Phase.READING))
        assertEquals(emptySet<String>(), NoticeFollow.effective(items, setOf("t:s", "v:r"), emptySet(), false))
    }

    @Test fun atMostFiveShownNewestFollowedFirst() {
        val items = (1..7).map { item("d:$it") }
        val at = (1..7).associate { "d:$it" to it * 10L }
        val shown = NoticeFollow.pick(items, items.map { it.key }.toSet(), at, emptySet(), false)
        assertEquals(listOf("d:7", "d:6", "d:5", "d:4", "d:3"), shown.map { it.key })
    }

    @Test fun aSixthFollowTakesAFreedSlot() {
        val items = (1..6).map { item("d:$it") }
        val at = (1..6).associate { "d:$it" to it * 10L }
        val keys = items.map { it.key }.toSet()
        assertEquals(false, NoticeFollow.pick(items, keys, at, emptySet(), false).any { it.key == "d:1" })
        val after = NoticeFollow.pick(items.filter { it.key != "d:6" }, keys - "d:6", at, emptySet(), false)
        assertEquals(true, after.any { it.key == "d:1" })
    }

    @Test fun theBigRuleSortsAfterExplicitFollowsThenByAge() {
        val items = listOf(item("d:old", added = 1), item("d:new", added = 9), item("d:mine", added = 0))
        val shown = NoticeFollow.pick(items, setOf("d:old", "d:new", "d:mine"), mapOf("d:mine" to 5L), emptySet(), false)
        assertEquals(listOf("d:mine", "d:new", "d:old"), shown.map { it.key })
    }

    @Test fun aSwipedAwayNoticeIsLeftOutSoTheSummaryCountsItAgain() {
        val items = listOf(item("d:a"), item("d:b"))
        val shown = NoticeFollow.pick(items, setOf("d:a", "d:b"), emptyMap(), setOf("d:a"), false)
        assertEquals(listOf("d:b"), shown.map { it.key })
    }

    @Test fun pausedAndWaitingItemsKeepTheirNoticeButSeedingErrorsAndGivenUpLookupsDoNot() {
        val items = listOf(
            item("d:p", DownloadNoticeModel.Phase.PAUSED), item("d:r", DownloadNoticeModel.Phase.PAUSED_RULE), item("d:q", DownloadNoticeModel.Phase.QUEUED),
            item("d:e", errored = true), item("t:i", DownloadNoticeModel.Phase.INITIALIZING),
        )
        val keys = items.map { it.key }.toSet()
        assertEquals(setOf("d:p", "d:r", "d:q", "t:i"), NoticeFollow.pick(items, keys, emptyMap(), emptySet(), false).map { it.key }.toSet())
        assertEquals(setOf("d:p", "d:r", "d:q"), NoticeFollow.pick(items, keys, emptyMap(), emptySet(), true).map { it.key }.toSet())
    }

    @Test fun whatEndedIsForgottenButAMovingTorrentIsNot() {
        val items = listOf(item("d:live"), item("t:seed", DownloadNoticeModel.Phase.SEEDING), item("d:bad", errored = true))
        assertEquals(setOf("d:live", "t:moving"), NoticeFollow.keep(items, setOf("t:moving")))
    }

    @Test fun anEmptyListKeepsNothingSoOnlyAGoodPollMayPrune() {
        // The rule is that Kotlin calls keep() only after a successful list call; an empty answer would drop everything.
        assertEquals(emptySet<String>(), NoticeFollow.keep(emptyList(), emptySet()))
    }

    @Test fun idsStayInTheirBandAndKeepTheirKey() {
        NoticeIds.clear()
        val a = NoticeIds.idFor("d:a")
        assertEquals(a, NoticeIds.idFor("d:a"))
        assertTrue(NoticePoster.isChildId(a))
        assertEquals(NoticePoster.CHILD_BAND_START + ("d:a".hashCode() and 0xFFFF), a)
    }

    @Test fun twoKeysWithTheSameHashGetDifferentIds() {
        NoticeIds.clear()
        // "Aa" and "BB" have the same hashCode.
        assertEquals("Aa".hashCode(), "BB".hashCode())
        val a = NoticeIds.idFor("Aa")
        val b = NoticeIds.idFor("BB")
        assertTrue(a != b)
        assertTrue(NoticePoster.isChildId(b))
        NoticeIds.retain(setOf("BB"))
        // Once the first is forgotten its id is free again.
        assertEquals(a, NoticeIds.idFor("Aa"))
    }

    @Test fun theNoticeSaysItsStateAndOffersTheRightFirstButton() {
        val m = DownloadNoticeModel
        val down = m.childOf(item("d:a").copy(downBps = 2 * 1024 * 1024, etaSecs = 180))
        assertEquals("d:a.iso", down.title)
        assertEquals("50% · 2.00 MB/s · 3 min left", down.text)
        assertEquals(DownloadNoticeModel.ChildAction.PAUSE, down.action)
        assertEquals("1 download · 50%", down.publicText)

        val paused = m.childOf(item("d:a", DownloadNoticeModel.Phase.PAUSED))
        assertEquals("Paused · 50%", paused.text)
        assertEquals(DownloadNoticeModel.ChildAction.RESUME, paused.action)

        val rule = m.childOf(item("d:a", DownloadNoticeModel.Phase.PAUSED_RULE, by = "wifi_only"))
        assertEquals("Waiting for Wi-Fi · 50%", rule.text)
        assertEquals(DownloadNoticeModel.ChildAction.PAUSE, rule.action)

        assertEquals("Waiting for a free slot", m.childOf(item("d:a", DownloadNoticeModel.Phase.QUEUED)).text)

        // The engine ignores Pause while a file is being checked or converted, so the notice offers none.
        val verifying = m.childOf(item("d:a").copy(verifying = true))
        assertEquals(DownloadNoticeModel.ChildAction.NONE, verifying.action)
        assertEquals("Finishing the file…", verifying.text)
        assertEquals(-1, verifying.pct)
    }

    @Test fun anUnknownSizeShowsNoPercent() {
        val c = DownloadNoticeModel.childOf(item("d:a", DownloadNoticeModel.Phase.PAUSED, total = 0))
        assertEquals("Paused", c.text)
        assertEquals(-1, c.pct)
        assertEquals("1 download", c.publicText)
    }

    @Test fun theSummaryLeavesFollowedItemsOutOfItsCount() {
        val items = listOf(item("d:a"), item("d:b"), item("d:c"))
        val s = TransferSummary(downloading = 3, downBps = 1)
        val n = DownloadNoticeModel.build(items, setOf("d:a"), s, emptyList())
        assertTrue(n.title.startsWith("2 on the way"))
        val all = DownloadNoticeModel.build(items, setOf("d:a", "d:b", "d:c"), s, emptyList())
        assertEquals("3 on the way", all.title)
        assertEquals("Each has its own notification", all.text)
    }
}
