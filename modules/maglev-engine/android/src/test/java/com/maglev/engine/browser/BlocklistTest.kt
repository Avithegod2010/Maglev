package com.maglev.engine.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream

class BlocklistTest {
    private fun line(s: String) = BlocklistParser.parseLine(s)

    @Test fun hostsLineWithZeroAddress() = assertEquals(listOf("ads.example.com"), line("0.0.0.0 ads.example.com"))
    @Test fun hostsLineWithLoopbackAddress() = assertEquals(listOf("track.example.net"), line("127.0.0.1   track.example.net"))
    @Test fun hostsLineWithTrailingComment() = assertEquals(listOf("ads.example.com"), line("0.0.0.0 ads.example.com # tracker"))
    @Test fun hostsLineWithSeveralNames() = assertEquals(listOf("a.example.com", "b.example.com"), line("0.0.0.0 a.example.com b.example.com"))
    @Test fun hostsLineWithOtherAddressIsIgnored() = assertEquals(emptyList<String>(), line("192.168.1.1 router.example.com"))
    @Test fun hostsLineIsLowercased() = assertEquals(listOf("ads.example.com"), line("0.0.0.0 ADS.Example.COM"))

    @Test fun adblockDomainRule() = assertEquals(listOf("ads.example.com"), line("||ads.example.com^"))
    @Test fun adblockRuleWithOptionsIsIgnored() = assertEquals(emptyList<String>(), line("||ads.example.com^\$third-party"))
    @Test fun adblockRuleWithPathIsIgnored() = assertEquals(emptyList<String>(), line("||example.com/ads/banner.js^"))
    @Test fun adblockRuleWithoutCaretIsIgnored() = assertEquals(emptyList<String>(), line("||example.com"))
    @Test fun adblockRuleWithWildcardIsIgnored() = assertEquals(emptyList<String>(), line("||ads*.example.com^"))
    @Test fun adblockExceptionIsIgnored() = assertEquals(emptyList<String>(), line("@@||ads.example.com^"))
    @Test fun cosmeticRuleIsIgnored() = assertEquals(emptyList<String>(), line("example.com##.ad-banner"))
    @Test fun cosmeticExceptionIsIgnored() = assertEquals(emptyList<String>(), line("example.com#@#.ad-banner"))
    @Test fun adblockCommentAndHeaderAreIgnored() {
        assertEquals(emptyList<String>(), line("! Title: some list"))
        assertEquals(emptyList<String>(), line("[Adblock Plus 2.0]"))
    }

    @Test fun plainDomainLine() = assertEquals(listOf("ads.example.com"), line("  ads.example.com  "))
    @Test fun plainLineWithTrailingDot() = assertEquals(listOf("ads.example.com"), line("ads.example.com."))
    @Test fun hashCommentsAndBlankLinesAreIgnored() {
        assertEquals(emptyList<String>(), line("# a comment"))
        assertEquals(emptyList<String>(), line("   "))
        assertEquals(emptyList<String>(), line(""))
    }

    @Test fun invalidHostsAreIgnored() {
        assertEquals(emptyList<String>(), line("0.0.0.0 -bad.example.com"))
        assertEquals(emptyList<String>(), line("0.0.0.0 bad_name.example.com"))
        assertEquals(emptyList<String>(), line("0.0.0.0 exa mple"))
        assertEquals(emptyList<String>(), line("0.0.0.0 example..com"))
        assertEquals(emptyList<String>(), line("0.0.0.0 " + "a".repeat(64) + ".com"))
        assertEquals(emptyList<String>(), line("0.0.0.0 " + "a.".repeat(130) + "com"))
        assertEquals(emptyList<String>(), line("example.com/path"))
    }

    @Test fun bareTopLevelNamesAreIgnored() {
        assertEquals(emptyList<String>(), line("com"))
        assertEquals(emptyList<String>(), line("0.0.0.0 com"))
    }

    @Test fun ipAddressesAreNotDomains() {
        assertEquals(emptyList<String>(), line("0.0.0.0 1.2.3.4"))
        assertEquals(emptyList<String>(), line("1.2.3.4"))
    }

    @Test fun localhostTypeNamesAreIgnored() {
        for (n in listOf("localhost", "localhost.localdomain", "local", "broadcasthost", "ip6-localhost", "ip6-allnodes", "my.localhost", "printer.local", "nas.lan", "x.home.arpa", "host.localdomain")) {
            assertEquals("0.0.0.0 $n", emptyList<String>(), line("0.0.0.0 $n"))
        }
        assertEquals(emptyList<String>(), line("127.0.0.1 localhost"))
        assertEquals(emptyList<String>(), line("::1 localhost"))
    }

    @Test fun punycodeLabelsAreValid() = assertEquals(listOf("xn--e1afmkfd.example"), line("0.0.0.0 xn--e1afmkfd.example"))

    @Test fun parseCollectsFromAllFormatsAndDedupes() {
        val text = """
            # hosts
            127.0.0.1 localhost
            0.0.0.0 a.example.com
            0.0.0.0 a.example.com
            ! adblock
            ||b.example.com^
            c.example.com
            example.org##.x
        """.trimIndent()
        assertEquals(setOf("a.example.com", "b.example.com", "c.example.com"), BlocklistParser.parse(text))
    }

    @Test fun parseHandlesWindowsLineEndings() =
        assertEquals(setOf("a.example.com", "b.example.com"), BlocklistParser.parse("0.0.0.0 a.example.com\r\n0.0.0.0 b.example.com\r\n"))

    @Test fun fewerThanOneThousandDomainsIsInvalid() {
        val set = (1 until BlocklistParser.MIN_DOMAINS).map { "d$it.example.com" }.toSet()
        try {
            BlocklistParser.requireEnough(set)
            fail("expected LIST_INVALID")
        } catch (e: BlocklistException) {
            assertEquals("LIST_INVALID", e.code)
            assertEquals("That list doesn't look like a block list.", e.message)
        }
    }

    @Test fun oneThousandDomainsIsEnough() {
        val set = (0 until BlocklistParser.MIN_DOMAINS).map { "d$it.example.com" }.toSet()
        BlocklistParser.requireEnough(set)
    }

    @Test fun readCappedReturnsTextUnderTheCap() =
        assertEquals("hello", BlocklistParser.readCapped(ByteArrayInputStream("hello".toByteArray()), 10))

    @Test fun readCappedAcceptsExactlyTheCap() =
        assertEquals(10, BlocklistParser.readCapped(ByteArrayInputStream(ByteArray(10) { 'a'.code.toByte() }), 10).length)

    @Test fun readCappedRejectsOneByteOver() {
        try {
            BlocklistParser.readCapped(ByteArrayInputStream(ByteArray(11) { 'a'.code.toByte() }), 10)
            fail("expected LIST_TOO_LARGE")
        } catch (e: BlocklistException) {
            assertEquals("LIST_TOO_LARGE", e.code)
        }
    }

    @Test fun onlyHttpsAddressesAreAccepted() {
        assertTrue(BlocklistParser.isHttpsUrl("https://example.com/list.txt"))
        assertTrue(BlocklistParser.isHttpsUrl("HTTPS://example.com/list.txt"))
        assertFalse(BlocklistParser.isHttpsUrl("http://example.com/list.txt"))
        assertFalse(BlocklistParser.isHttpsUrl("ftp://example.com/list.txt"))
        assertFalse(BlocklistParser.isHttpsUrl("https://"))
        assertFalse(BlocklistParser.isHttpsUrl("example.com/list.txt"))
    }

    // ---- matcher ----

    private val set = DomainSet(setOf("ads.com", "tracker.example.net"))

    @Test fun matchesTheDomainItself() = assertTrue(set.matches("ads.com"))
    @Test fun matchesASubdomain() = assertTrue(set.matches("a.b.ads.com"))
    @Test fun matchIsCaseInsensitive() = assertTrue(set.matches("CDN.Ads.COM"))
    @Test fun matchIgnoresTrailingDot() = assertTrue(set.matches("x.ads.com."))
    @Test fun doesNotMatchASiblingWithTheSameSuffixText() = assertFalse(set.matches("notads.com"))
    @Test fun doesNotMatchAParentOfAnEntry() {
        assertFalse(set.matches("example.net"))
        assertFalse(set.matches("net"))
    }
    @Test fun doesNotMatchUnrelatedHosts() = assertFalse(set.matches("example.org"))
    @Test fun nullAndEmptyHostsDoNotMatch() {
        assertFalse(set.matches(null))
        assertFalse(set.matches(""))
    }
    @Test fun emptySetMatchesNothing() = assertFalse(DomainSet.EMPTY.matches("ads.com"))
    @Test fun sizeCountsDomains() = assertEquals(2, set.size)

    // CNAME uncloaking: the answer reader and the host swap.
    private fun name(vararg labels: String): ByteArray =
        labels.flatMap { l -> listOf(l.length.toByte()) + l.toByteArray().toList() }.plus(0.toByte()).toByteArray()

    private fun u16(v: Int) = byteArrayOf((v shr 8).toByte(), v.toByte())

    private fun record(owner: ByteArray, type: Int, ttl: Int, rdata: ByteArray) =
        owner + u16(type) + u16(1) + u16(0) + u16(ttl) + u16(rdata.size) + rdata

    // The question is for type A, as the lookup sends it; a resolver answers it with the whole chain.
    private fun message(answers: List<ByteArray>): ByteArray =
        u16(1) + u16(0x8180) + u16(1) + u16(answers.size) + u16(0) + u16(0) +
            name("metrics", "example", "com") + u16(1) + u16(1) + answers.fold(ByteArray(0)) { a, b -> a + b }

    private val ptr = byteArrayOf(0xc0.toByte(), 12)

    @Test fun cnameChainFollowsTwoHopsInATypeAAnswer() {
        // What a resolver sends for an A query: the two CNAMEs, then the address at the end of the chain.
        val msg = message(listOf(
            record(ptr, 5, 900, name("example", "com", "tracker", "net")),
            record(name("example", "com", "tracker", "net"), 5, 300, name("edge", "cdn", "net")),
            record(name("edge", "cdn", "net"), 1, 60, byteArrayOf(1, 2, 3, 4)),
        ))
        val r = DnsAnswer.cnameChain(msg, "metrics.example.com")!!
        assertEquals(listOf("example.com.tracker.net", "edge.cdn.net"), r.chain)
        assertEquals(300L, r.ttlSeconds)
    }

    @Test fun cnameChainHandlesRecordsOutOfOrder() {
        val msg = message(listOf(
            record(name("edge", "cdn", "net"), 1, 60, byteArrayOf(1, 2, 3, 4)),
            record(name("example", "com", "tracker", "net"), 5, 300, name("edge", "cdn", "net")),
            record(name("edge", "cdn", "net"), 28, 60, ByteArray(16)),
            record(ptr, 5, 900, name("example", "com", "tracker", "net")),
        ))
        assertEquals(listOf("example.com.tracker.net", "edge.cdn.net"), DnsAnswer.cnameChain(msg, "metrics.example.com")!!.chain)
    }

    @Test fun cnameChainEmptyWhenNoCname() {
        val msg = message(listOf(record(ptr, 1, 60, byteArrayOf(1, 2, 3, 4)), record(ptr, 28, 60, ByteArray(16))))
        assertEquals(emptyList<String>(), DnsAnswer.cnameChain(msg, "metrics.example.com")!!.chain)
    }

    @Test fun cnameChainStopsAtLoop() {
        val msg = message(listOf(
            record(byteArrayOf(0xc0.toByte(), 12), 5, 60, name("a", "tracker", "net")),
            record(name("a", "tracker", "net"), 5, 60, name("metrics", "example", "com")),
        ))
        assertEquals(listOf("a.tracker.net"), DnsAnswer.cnameChain(msg, "metrics.example.com")!!.chain)
    }

    @Test fun cnameChainCappedAtEight() {
        val answers = ArrayList<ByteArray>()
        var owner = byteArrayOf(0xc0.toByte(), 12)
        for (i in 1..12) {
            val target = name("h$i", "tracker", "net")
            answers.add(record(owner, 5, 60, target))
            owner = target
        }
        assertEquals(8, DnsAnswer.cnameChain(message(answers), "metrics.example.com")!!.chain.size)
    }

    @Test fun cnameChainRejectsPointerLoop() {
        val bad = message(listOf(record(byteArrayOf(0xc0.toByte(), 12), 5, 60, byteArrayOf(0xc0.toByte(), 0))))
        // The record's data is the last two bytes; make the pointer aim at itself.
        val at = bad.size - 2
        bad[at] = 0xc0.toByte()
        bad[at + 1] = at.toByte()
        assertEquals(null, DnsAnswer.cnameChain(bad, "metrics.example.com"))
    }

    @Test fun cnameChainRejectsTruncatedAnswers() {
        val whole = message(listOf(record(byteArrayOf(0xc0.toByte(), 12), 5, 60, name("a", "tracker", "net"))))
        for (n in 0 until whole.size) assertEquals("length $n", null, DnsAnswer.cnameChain(whole.copyOf(n), "metrics.example.com"))
    }

    @Test fun cnameTargetsOnTheSameSiteAreSkipped() {
        assertEquals(listOf("x.tracker.net"), CnameUncloak.foreignTargets("metrics.example.com", listOf("edge.example.com", "x.tracker.net")))
    }

    @Test fun cnameEligibility() {
        assertTrue(CnameUncloak.eligible("metrics.example.com", "www.example.com"))
        assertTrue(CnameUncloak.eligible("www.example.com", "www.example.com"))
        assertFalse(CnameUncloak.eligible("ads.other.net", "www.example.com"))
        assertFalse(CnameUncloak.eligible("localhost", "localhost"))
        assertFalse(CnameUncloak.eligible("192.168.1.5", "192.168.1.5"))
        assertFalse(CnameUncloak.eligible("metrics.example.com", null))
    }

    @Test fun swapHostKeepsPortPathAndQuery() {
        assertEquals("https://a.tracker.net:8443/p/x.js?q=1#h", CnameUncloak.swapHost("https://m.example.com:8443/p/x.js?q=1#h", "a.tracker.net"))
        assertEquals("http://a.tracker.net/", CnameUncloak.swapHost("http://m.example.com/", "a.tracker.net"))
        assertEquals("https://a.tracker.net?x=1", CnameUncloak.swapHost("https://m.example.com?x=1", "a.tracker.net"))
    }
}
