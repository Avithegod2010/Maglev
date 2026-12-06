package com.maglev.engine.browser

import com.maglev.engine.browser.filters.RequestType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserHardeningTest {
    // ---- downloads ----
    @Test fun downloadNeedsATapOrAUserLoad() {
        assertFalse(DownloadRules.tapped(null, 0, false))
        assertTrue(DownloadRules.tapped(null, 0, true))
        assertTrue(DownloadRules.tapped(500L, 0, false))
        assertTrue(DownloadRules.tapped(PopupRules.TAP_MS, 0, false))
    }

    @Test fun oldTapOrUsedTapDoesNotCount() {
        assertFalse(DownloadRules.tapped(PopupRules.TAP_MS + 1, 0, false))
        assertFalse(DownloadRules.tapped(100L, 1, false))
        assertTrue(DownloadRules.tapped(100L, 1, true))
    }

    @Test fun redirectSwitchBlocksServerHopsAndUntappedCrossSiteJumps() {
        val blocked = setOf("example.com")
        assertTrue(NavRules.blocksRedirect("m.example.com", "elsewhere.test", blocked, true) {
            error("A server hop must not spend the tap")
        })
        assertTrue(NavRules.blocksRedirect("www.example.com", "elsewhere.test", blocked, false) { false })
        assertTrue(NavRules.blocksRedirect("www.m.example.com", "elsewhere.test", blocked, false) { false })
        assertFalse(NavRules.blocksRedirect("example.com", "elsewhere.test", blocked, false) { true })
    }

    @Test fun redirectSwitchAppliesOnlyToTheSendingHostAndAnotherSite() {
        val blocked = setOf("example.com")
        val unexpectedTapCheck: () -> Boolean = { error("No redirect check for this navigation") }
        assertFalse(NavRules.blocksRedirect("example.com", "m.example.com", blocked, false, unexpectedTapCheck))
        assertTrue(NavRules.blocksRedirect("go.example.com", "elsewhere.test", blocked, true, unexpectedTapCheck))
        assertFalse(NavRules.blocksRedirect("example.com", "go.example.com", blocked, true, unexpectedTapCheck))
        assertFalse(NavRules.blocksRedirect("elsewhere.test", "example.com", blocked, true, unexpectedTapCheck))
        assertFalse(NavRules.blocksRedirect("example.com", "elsewhere.test", emptySet(), true, unexpectedTapCheck))
        assertFalse(NavRules.blocksRedirect(null, "elsewhere.test", blocked, true, unexpectedTapCheck))
        assertTrue(NavRules.blocksRedirect(HttpsFirst.hostOf("http://[::1]/"), "elsewhere.test", setOf("::1"), true, unexpectedTapCheck))
    }

    @Test fun redirectSwitchKeepsHostingServiceTenantsSeparate() {
        val blocked = setOf("alice.github.io")
        val noTap: () -> Boolean = { error("No tap check for a server hop") }
        assertTrue(NavRules.blocksRedirect("go.alice.github.io", "bob.github.io", blocked, true, noTap))
        assertFalse(NavRules.blocksRedirect("alice.github.io", "go.alice.github.io", blocked, true, noTap))
        assertFalse(NavRules.blocksRedirect("bob.github.io", "elsewhere.test", blocked, true, noTap))
    }

    @Test fun automaticAppHandoffUsesTheSameSiteRule() {
        val optedIn = setOf("example.com")
        val unasked = { false }
        val directTap = { true }
        assertTrue(NavRules.blocksAppRedirect("go.example.com", optedIn, true) { error("Server hop used a tap") })
        assertTrue(NavRules.blocksAppRedirect("example.com", optedIn, false, unasked))
        assertFalse(NavRules.blocksAppRedirect("example.com", optedIn, false, directTap))
        assertFalse(NavRules.blocksAppRedirect("example.com", emptySet(), true) { error("Unlisted site used a tap") })
    }

    @Test fun webFallbackReceivesAnIndependentSiteDecision() {
        val optedIn = setOf("example.com")
        val noTap = { error("An app fallback must not reuse the app tap") }
        assertTrue(NavRules.blocksRedirect("example.com", "another.test", optedIn, true, noTap))
        assertFalse(NavRules.blocksRedirect("example.com", "go.example.com", optedIn, true, noTap))
        assertFalse(NavRules.blocksRedirect("example.com", "another.test", emptySet(), true, noTap))
    }

    @Test fun savedRedirectOnlyMatchesItsSendingAndReceivingHost() {
        val blocked = setOf("example.com", "idp.test", "www.github.io")
        val pairs = setOf("go.example.com" to "idp.test", "www.github.io" to "idp.test", "www.example.com" to "m.idp.test")
        assertTrue(NavRules.allowsRedirect("go.example.com", "idp.test", blocked, pairs))
        assertFalse(NavRules.allowsRedirect("example.com", "idp.test", blocked, pairs))
        assertFalse(NavRules.allowsRedirect("go.example.com", "sibling.idp.test", blocked, pairs))
        assertFalse(NavRules.allowsRedirect("idp.test", "example.com", blocked, pairs))
        assertFalse(NavRules.allowsRedirect("go.example.com", "idp.test", emptySet(), pairs))
        assertTrue(NavRules.allowsRedirect("www.github.io", "idp.test", blocked, pairs))
        assertTrue(NavRules.allowsRedirect("www.example.com", "m.idp.test", blocked, pairs))
        assertFalse(NavRules.allowsRedirect("www.example.com", "idp.test", blocked, pairs))
        assertFalse(NavRules.allowsRedirect("m.example.com", "m.idp.test", blocked, pairs))
    }

    @Test fun wwwIsTheSamePlaceOnBothSidesOfASavedRedirect() {
        val blocked = setOf("example.com")
        val bare = setOf("example.com" to "idp.test")
        assertTrue(NavRules.allowsRedirect("www.example.com", "www.idp.test", blocked, bare))
        assertTrue(NavRules.allowsRedirect("example.com", "idp.test", blocked, bare))
        val withWww = setOf("www.example.com" to "www.idp.test")
        assertTrue(NavRules.allowsRedirect("example.com", "idp.test", blocked, withWww))
        assertFalse(NavRules.allowsRedirect("example.com", "m.idp.test", blocked, withWww))
        assertFalse(NavRules.allowsRedirect("go.example.com", "idp.test", blocked, bare))
    }

    // ---- back ----
    @Test fun backLandsOnTheNearestUserEntry() {
        assertEquals(2, BackRules.steps(listOf(true, true, false, false), 3))
        assertEquals(1, BackRules.steps(listOf(true, true, true), 2))
        assertEquals(2, BackRules.steps(listOf(true, true, false, true), 3))
    }

    @Test fun backGoesToTheFirstWhenEveryOtherEntryIsNoTap() {
        assertEquals(3, BackRules.steps(listOf(false, false, false, false), 3))
        assertEquals(2, BackRules.steps(listOf(true, false, false), 2))
    }

    @Test fun nothingBehindMeansZero() {
        assertEquals(0, BackRules.steps(listOf(true), 0))
        assertEquals(0, BackRules.steps(emptyList(), 0))
    }

    @Test fun unknownFlagsCountAsMade() {
        assertEquals(1, BackRules.steps(emptyList(), 4))
        assertEquals(1, BackRules.steps(listOf(true), 3))
        assertEquals(1, BackRules.steps(emptyList(), 1))
    }

    @Test fun historyRecordsNewEntriesAndKeepsFlagsOnTraversal() {
        val h = HistoryFlags()
        h.visited("https://a.test/", 0, true)
        h.visited("https://a.test/b", 1, true)
        h.visited("https://a.test/b#x", 2, false) // pushState spam
        h.visited("https://a.test/b#y", 3, false)
        assertEquals(listOf(true, true, false, false), h.flags())
        // Back to entry 1 and forward again: nothing changes.
        h.visited("https://a.test/b", 1, false)
        assertEquals(listOf(true, true, false, false), h.flags())
        h.visited("https://a.test/b#x", 2, true)
        assertEquals(listOf(true, true, false, false), h.flags())
    }

    @Test fun newEntryAfterBackDropsTheForwardEntries() {
        val h = HistoryFlags()
        h.visited("https://a.test/", 0, true)
        h.visited("https://a.test/1", 1, true)
        h.visited("https://a.test/2", 2, false)
        h.visited("https://a.test/1", 1, false)
        h.visited("https://a.test/3", 2, true)
        assertEquals(listOf(true, true, true), h.flags())
    }

    @Test fun replaceKeepsTheFlagAndTrueWins() {
        val h = HistoryFlags()
        h.visited("https://a.test/", 0, true)
        h.visited("https://a.test/1", 1, false)
        h.visited("https://a.test/1b", 1, false)
        assertEquals(listOf(true, false), h.flags())
        h.visited("https://a.test/1c", 1, true)
        assertEquals(listOf(true, true), h.flags())
    }

    @Test fun skipIfUrlOnlyMarksTheMatchingCurrentEntry() {
        val h = HistoryFlags()
        h.visited("http://a.test/", 0, true)
        h.visited("https://b.test/", 1, true)
        h.skipIfUrl("https://other.test/")
        assertEquals(listOf(true, true), h.flags())
        h.skipIfUrl("https://b.test/")
        assertEquals(listOf(true, false), h.flags())
    }

    // ---- https first ----
    private val none = emptySet<String>()

    @Test fun upgradesPlainHttp() {
        assertEquals("https://example.com/a?b=1#c", HttpsFirst.upgrade("http://example.com/a?b=1#c", none))
        assertEquals("https://example.com", HttpsFirst.upgrade("HTTP://example.com", none))
    }

    @Test fun port80IsDroppedOtherPortsStayHttp() {
        assertEquals("https://example.com/x", HttpsFirst.upgrade("http://example.com:80/x", none))
        assertNull(HttpsFirst.upgrade("http://example.com:8080/x", none))
    }

    @Test fun exemptions() {
        assertNull(HttpsFirst.upgrade("https://example.com/", none))
        assertNull(HttpsFirst.upgrade("http://localhost/", none))
        assertNull(HttpsFirst.upgrade("http://192.168.1.5/", none))
        assertNull(HttpsFirst.upgrade("http://8.8.8.8/", none))
        assertNull(HttpsFirst.upgrade("http://[2001:db8::1]/", none))
        assertNull(HttpsFirst.upgrade("http://nas/", none))
        assertNull(HttpsFirst.upgrade("http://router.local/", none))
        assertNull(HttpsFirst.upgrade("http://user@example.com/", none))
        assertNull(HttpsFirst.upgrade("http://example.com/", setOf("example.com")))
    }

    @Test fun failureAndLoop() {
        assertTrue(HttpsFirst.isUpgradeFailure("example.com", "https://example.com/a"))
        assertTrue(HttpsFirst.isUpgradeFailure("example.com", "https://www.example.com/"))
        assertFalse(HttpsFirst.isUpgradeFailure("example.com", "https://other.test/"))
        assertFalse(HttpsFirst.isUpgradeFailure(null, "https://example.com/"))
        assertTrue(HttpsFirst.isLoop("example.com", "http://example.com/"))
        assertTrue(HttpsFirst.isLoop("example.com", "http://www.example.com/x"))
        assertFalse(HttpsFirst.isLoop("example.com", "https://example.com/"))
        assertFalse(HttpsFirst.isLoop("example.com", "http://other.test/"))
    }

    @Test fun aMissingHostIsNotASecurityProblem() {
        assertEquals("redirectNotFound", HttpsFirst.notFoundReason(true))
        assertEquals("notFound", HttpsFirst.notFoundReason(false))
        // A redirect hop with no such name is not the typed host, so it never counts as the https try failing.
        assertFalse(HttpsFirst.isUpgradeFailure("jwplayer.com", "https://www.https/"))
        assertTrue(HttpsFirst.isUpgradeFailure("jwplayer.com", "https://www.jwplayer.com/"))
    }

    @Test fun hostOfStripsPortAndUser() {
        assertEquals("example.com", HttpsFirst.hostOf("http://u:p@Example.com:8080/x"))
        assertEquals("2001:db8::1", HttpsFirst.hostOf("http://[2001:db8::1]:80/"))
        assertNull(HttpsFirst.hostOf("not a url"))
    }

    // ---- request type of a frame ----
    // The headers WebView hands shouldInterceptRequest for an iframe navigation: no Sec-Fetch-Dest, the navigation's
    // Accept and Upgrade-Insecure-Requests.
    private val frameNav = mapOf(
        "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
        "Upgrade-Insecure-Requests" to "1",
        "Referer" to "https://news.example/",
    )

    @Test fun aFrameNavigationWithoutSecFetchDestIsASubdocument() {
        val url = "https://imasdk.googleapis.com/js/core/bridge3.801.1_en.html"
        assertEquals("subdocument", RequestType.guess(false, frameNav, url))
        assertTrue(RequestType.isFrame(frameNav))
        assertEquals("subdocument", RequestType.guess(false, mapOf("accept" to "text/html", "upgrade-insecure-requests" to "1"), url))
        assertEquals("document", RequestType.guess(true, frameNav, url))
    }

    @Test fun secFetchDestDecidesWhenItIsThere() {
        assertEquals("subdocument", RequestType.guess(false, mapOf("Accept" to "text/html", "Sec-Fetch-Dest" to "iframe"), "https://a.example/f"))
        assertEquals(listOf("xmlhttprequest", "other"), RequestType.candidates(false, frameNav + ("Sec-Fetch-Dest" to "empty"), "https://a.example/f"))
        assertEquals(listOf("media"), RequestType.candidates(false, mapOf("Accept" to "*/*", "Sec-Fetch-Dest" to "video"), "https://a.example/v"))
    }

    // ---- request type of a video player's requests ----
    @Test fun aPlayersRequestsAreMediaOrXhrNeverOnlyOther() {
        val star = mapOf("Accept" to "*/*")
        // hls.js / video.js fetch playlists and segments with XHR; a <video> can load them too: both are tried.
        assertEquals(listOf("media", "xmlhttprequest"), RequestType.candidates(false, star, "https://cdn.example/hls/master.m3u8?t=1"))
        assertEquals(listOf("media", "xmlhttprequest"), RequestType.candidates(false, star, "https://cdn.example/hls/seg-1-v1-a1.ts"))
        assertEquals(listOf("media", "xmlhttprequest"), RequestType.candidates(false, star, "https://cdn.example/dash/manifest.mpd"))
        // A <video> reading an address with no extension sends a byte range.
        assertEquals(listOf("media", "xmlhttprequest"), RequestType.candidates(false, star + ("Range" to "bytes=0-"), "https://cdn.example/video?id=123"))
        assertEquals(listOf("media"), RequestType.candidates(false, mapOf("Accept" to "video/webm,video/ogg,video/*;q=0.9,*/*;q=0.5"), "https://cdn.example/v"))
        assertEquals(listOf("media", "xmlhttprequest"), RequestType.candidates(false, star, "https://cdn.example/clip.mp4"))
        assertEquals(listOf("xmlhttprequest"), RequestType.candidates(false, star + ("X-Requested-With" to "XMLHttpRequest"), "https://a.example/api"))
        assertEquals(listOf("xmlhttprequest"), RequestType.candidates(false, mapOf("Accept" to "application/json, text/plain, */*"), "https://a.example/api"))
        assertEquals(listOf("xmlhttprequest", "other"), RequestType.candidates(false, star + ("Sec-Fetch-Mode" to "cors"), "https://a.example/api"))
        // WebView's own X-Requested-With (the app id) says nothing about XHR.
        assertEquals(listOf("other", "xmlhttprequest"), RequestType.candidates(false, star + ("X-Requested-With" to "com.maglev"), "https://a.example/api"))
        assertEquals("script", RequestType.guess(false, star + ("Range" to "bytes=0-"), "https://cdn.example/player.js"))
    }

    @Test fun aFetchForHtmlIsNotAFrame() {
        assertEquals("other", RequestType.guess(false, mapOf("Accept" to "text/html"), "https://a.example/partial"))
        assertEquals("other", RequestType.guess(false, mapOf("Accept" to "*/*"), "https://a.example/page.html"))
        assertFalse(RequestType.isFrame(mapOf("Accept" to "*/*", "Upgrade-Insecure-Requests" to "1")))
        assertFalse(RequestType.isFrame(null))
        assertEquals("script", RequestType.guess(false, mapOf("Accept" to "*/*"), "https://imasdk.googleapis.com/js/sdkloader/ima3.js"))
        assertEquals("media", RequestType.guess(false, mapOf("Accept" to "*/*"), "https://cdn.example/seg-1.m4s"))
    }

    // ---- an address typed without a scheme ----
    @Test fun aBareHostTypedAsHttpIsTriedAsHttpsFirst() {
        // The address bar turns a bare host into http:// so the https try can fall back on a certificate error.
        assertEquals("https://example.com", HttpsFirst.upgrade("http://example.com", emptySet()))
        assertEquals("https://example.com/a?b=1", HttpsFirst.upgrade("http://example.com/a?b=1", emptySet()))
        assertNull(HttpsFirst.upgrade("https://example.com", emptySet()))
    }

    // ---- files a page builds itself (data: and blob: downloads) ----
    private fun decodeData(url: String): String {
        val p = DataUrl.parse(url)!!
        val out = java.io.ByteArrayOutputStream()
        DataUrl.writeTo(url, p, out)
        return String(out.toByteArray(), Charsets.UTF_8)
    }

    @Test fun dataUrlBase64AndPercentText() {
        assertEquals("hello", decodeData("data:text/plain;base64,aGVsbG8="))
        // Padding is optional, and the escaped form of the signs still decodes.
        assertEquals("hello", decodeData("data:text/plain;base64,aGVsbG8"))
        assertEquals("a?>", decodeData("data:text/plain;base64,YT8%2B"))
        assertEquals("a b,c", decodeData("data:text/plain,a%20b%2Cc"))
        assertEquals("café", decodeData("data:text/plain;charset=utf-8,café"))
        assertEquals("text/csv", DataUrl.parse("data:text/csv;charset=utf-8,a,b")!!.mime)
        assertEquals("text/plain", DataUrl.parse("data:,x")!!.mime)
        assertNull(DataUrl.parse("data:no-comma"))
        // Binary data with no stated type is not named like a text file.
        assertEquals("application/octet-stream", DataUrl.parse("data:;base64,AAEC")!!.mime)
        // A type goes into a header only when it is a plain type/subtype.
        assertEquals("text/csv", HandOver.safeMime("text/csv; charset=utf-8"))
        assertEquals("application/octet-stream", HandOver.safeMime("text/html\r\nSet-Cookie: x=1"))
        assertEquals("application/octet-stream", HandOver.safeMime(null))
        assertNull(DataUrl.parse("https://example.com/"))
    }

    @Test fun base64DecoderRejectsGarbageAndCountsBytes() {
        val out = java.io.ByteArrayOutputStream()
        val d = B64Decoder(out)
        d.feed("aGVs bG8=")
        d.finish()
        assertEquals(5L, d.count)
        assertEquals("hello", out.toString("UTF-8"))
        assertTrue(runCatching { B64Decoder(java.io.ByteArrayOutputStream()).feed("a!b") }.isFailure)
        assertTrue(runCatching { B64Decoder(java.io.ByteArrayOutputStream()).also { it.feed("a"); it.finish() } }.isFailure)
    }

    @Test fun pageFileNameFollowsTheLinkThenTheHeader() {
        assertEquals("report.csv", PageFileName.pick("report.csv", null, "text/csv"))
        assertEquals("report.csv", PageFileName.pick("report", null, "text/csv"))
        assertEquals("a.txt", PageFileName.pick("../../a.txt", null, null))
        assertEquals("x.pdf", PageFileName.pick(null, "attachment; filename=\"x.pdf\"", null))
        assertEquals("naïve.txt", PageFileName.pick(null, "attachment; filename*=UTF-8''na%C3%AFve.txt", "text/plain"))
        assertEquals("download.json", PageFileName.pick("", null, "application/json"))
        assertEquals("download", PageFileName.pick(null, null, null))
    }
}
