package com.maglev.engine.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FoundClassifierTest {
    private fun net(url: String, accept: String? = null, range: Boolean = false, hls: Boolean = false) =
        FoundClassifier.classifyNetwork(url, accept, range, hls)

    private fun page(url: String, hint: String? = null) = FoundClassifier.classifyPage(url, hint)

    // ---- network: video and audio ----

    @Test fun networkVideoExtensions() {
        for (e in listOf("mp4", "m4v", "webm", "mkv", "mov", "avi", "ts")) {
            val c = net("https://cdn.example.com/v/clip.$e")
            assertNotNull(e, c)
            assertEquals(e, "video", c!!.kind)
            assertEquals(e, e, c.ext)
            assertNull(e, c.stream)
        }
    }

    @Test fun networkAudioExtensions() {
        for (e in listOf("mp3", "m4a", "aac", "flac", "ogg", "opus", "wav")) {
            val c = net("https://cdn.example.com/a/track.$e")
            assertNotNull(e, c)
            assertEquals(e, "audio", c!!.kind)
        }
    }

    @Test fun hlsPlaylistIsAVideoStream() {
        val c = net("https://cdn.example.com/live/master.m3u8")!!
        assertEquals("video", c.kind)
        assertEquals("hls", c.stream)
    }

    @Test fun dashManifestIsAVideoStream() {
        val c = net("https://cdn.example.com/live/manifest.mpd")!!
        assertEquals("video", c.kind)
        assertEquals("dash", c.stream)
    }

    @Test fun tsIsIgnoredOnceAnHlsPlaylistWasSeen() {
        assertNull(net("https://cdn.example.com/seg/0001.ts", hls = true))
        assertNotNull(net("https://cdn.example.com/seg/0001.ts", hls = false))
    }

    @Test fun networkIgnoresImagesDocumentsAndOthers() {
        for (e in listOf("jpg", "png", "gif", "webp", "svg", "pdf", "zip", "js", "css", "html", "json")) {
            assertNull(e, net("https://cdn.example.com/x/file.$e"))
        }
    }

    @Test fun networkUsesAcceptOnRangedRequestsWithoutExtension() {
        assertEquals("video", net("https://cdn.example.com/stream/12345", accept = "video/mp4", range = true)!!.kind)
        assertEquals("audio", net("https://cdn.example.com/stream/12345", accept = "audio/mpeg", range = true)!!.kind)
        assertNull(net("https://cdn.example.com/stream/12345", accept = "video/mp4", range = false))
        assertNull(net("https://cdn.example.com/stream/12345", accept = "*/*", range = true))
    }

    @Test fun networkSkipsBlobDataAndOtherSchemes() {
        assertNull(net("blob:https://example.com/3f2a"))
        assertNull(net("data:video/mp4;base64,AAAA"))
        assertNull(net("ftp://example.com/a.mp4"))
    }

    // ---- extension, query and fragment ----

    @Test fun extensionIgnoresQueryAndFragment() {
        assertEquals("mp4", FoundClassifier.extensionOf("https://e.com/a/b.mp4?token=1.2.3"))
        assertEquals("mp4", FoundClassifier.extensionOf("https://e.com/a/b.MP4#t=10"))
        assertEquals("mp4", FoundClassifier.extensionOf("https://e.com/a/b.mp4?x=y#frag"))
    }

    @Test fun extensionTakesTheLastSuffix() = assertEquals("gz", FoundClassifier.extensionOf("https://e.com/a.tar.gz"))

    @Test fun extensionIsNullWithoutADotInTheLastSegment() {
        assertNull(FoundClassifier.extensionOf("https://e.com/v1.2/stream"))
        assertNull(FoundClassifier.extensionOf("https://e.com/"))
        assertNull(FoundClassifier.extensionOf("https://e.com/file."))
    }

    @Test fun extensionDotInQueryDoesNotCount() = assertNull(FoundClassifier.extensionOf("https://e.com/watch?v=a.mp4"))

    // ---- page scan: every file extension the scan recognises ----

    @Test fun pageDocumentExtensions() {
        for (e in listOf("pdf", "epub", "mobi", "djvu", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "txt", "rtf", "csv", "md")) {
            val c = page("https://e.com/files/book.$e")
            assertNotNull(e, c)
            assertEquals(e, "document", c!!.kind)
            assertFalse(e, c.installer)
        }
    }

    @Test fun pageOtherExtensions() {
        for (e in listOf("zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso", "torrent", "srt", "vtt", "ass")) {
            val c = page("https://e.com/files/pack.$e")
            assertNotNull(e, c)
            assertEquals(e, "other", c!!.kind)
            assertFalse(e, c.installer)
        }
    }

    @Test fun pageImageExtensions() {
        for (e in listOf("jpg", "jpeg", "png", "gif", "webp", "avif")) {
            assertEquals(e, "image", page("https://e.com/p/pic.$e")!!.kind)
        }
    }

    @Test fun pageVideoAndAudioLinks() {
        assertEquals("video", page("https://e.com/m/movie.mkv")!!.kind)
        assertEquals("audio", page("https://e.com/m/song.flac")!!.kind)
        assertEquals("hls", page("https://e.com/m/live.m3u8")!!.stream)
        assertEquals("dash", page("https://e.com/m/live.mpd")!!.stream)
    }

    @Test fun installersAreOtherWithTheFlag() {
        for (e in listOf("apk", "exe", "msi", "dmg", "bat", "cmd", "scr")) {
            val c = page("https://e.com/get/setup.$e")
            assertNotNull(e, c)
            assertEquals(e, "other", c!!.kind)
            assertTrue(e, c.installer)
        }
    }

    @Test fun installerFlagReachesTheItem() {
        val c = page("https://e.com/get/setup.exe")!!
        val item = FoundClassifier.item("https://e.com/get/setup.exe", c, "page", "https://e.com/", "Page")!!
        assertEquals("other", item.kind)
        assertTrue(item.installer)
    }

    @Test fun pageLinkWithoutKnownExtensionIsIgnored() {
        assertNull(page("https://e.com/about"))
        assertNull(page("https://e.com/page.html"))
    }

    @Test fun pageHintGivesAKindForUnknownExtensions() {
        assertEquals("video", page("https://e.com/stream/123", "video")!!.kind)
        assertEquals("audio", page("https://e.com/stream/123", "audio")!!.kind)
        assertEquals("image", page("https://e.com/img/123", "image")!!.kind)
        assertNull(page("https://e.com/stream/123", "link"))
    }

    @Test fun pageSkipsBlobAndDataUrls() {
        assertNull(page("blob:https://e.com/3f2a", "video"))
        assertNull(page("data:image/png;base64,AAAA", "image"))
    }

    // ---- normalization and dedupe ----

    @Test fun normalizeLowercasesSchemeAndHostAndDropsFragment() =
        assertEquals("https://example.com/Path/A.mp4?x=1", FoundClassifier.normalize("HTTPS://Example.COM/Path/A.mp4?x=1#t=5"))

    @Test fun normalizeDropsRangeAndBytesParameters() {
        assertEquals("https://e.com/a.mp4?id=7", FoundClassifier.normalize("https://e.com/a.mp4?id=7&range=0-1023"))
        assertEquals("https://e.com/a.mp4?id=7", FoundClassifier.normalize("https://e.com/a.mp4?bytes=0-99&id=7"))
        assertEquals("https://e.com/a.mp4", FoundClassifier.normalize("https://e.com/a.mp4?Range=0-1&BYTES=2"))
    }

    @Test fun normalizeKeepsOtherQueryParametersInOrder() =
        assertEquals("https://e.com/a.mp4?b=2&a=1", FoundClassifier.normalize("https://e.com/a.mp4?b=2&a=1"))

    @Test fun normalizeAddsASlashForAnEmptyPath() = assertEquals("https://e.com/", FoundClassifier.normalize("https://e.com"))

    @Test fun normalizeRejectsOtherSchemes() {
        assertNull(FoundClassifier.normalize("blob:https://e.com/x"))
        assertNull(FoundClassifier.normalize("data:text/plain,hi"))
        assertNull(FoundClassifier.normalize("ftp://e.com/a"))
        assertNull(FoundClassifier.normalize("javascript:alert(1)"))
        assertNull(FoundClassifier.normalize(null))
        assertNull(FoundClassifier.normalize("https://"))
    }

    @Test fun sameFileWithDifferentRangeGetsTheSameId() {
        val a = FoundClassifier.idOf(FoundClassifier.normalize("https://E.com/a.mp4?range=0-10#x")!!)
        val b = FoundClassifier.idOf(FoundClassifier.normalize("https://e.com/a.mp4")!!)
        assertEquals(a, b)
        assertEquals(16, a.length)
    }

    @Test fun differentQueryGetsADifferentId() {
        val a = FoundClassifier.idOf(FoundClassifier.normalize("https://e.com/a.mp4?id=1")!!)
        val b = FoundClassifier.idOf(FoundClassifier.normalize("https://e.com/a.mp4?id=2")!!)
        assertNotEquals(a, b)
    }

    @Test fun nameIsTheDecodedLastSegment() {
        assertEquals("My Movie.mp4", FoundClassifier.nameOf("https://e.com/v/My%20Movie.mp4?x=1"))
        assertEquals("e.com", FoundClassifier.nameOf("https://e.com/"))
    }

    // ---- tracker ----

    private fun it(i: Int) = FoundClassifier.item("https://e.com/v$i.mp4", Classified("video", "mp4", null, false), "network", "https://e.com/", "P")!!

    @Test fun trackerDedupesById() {
        val t = FoundTracker()
        assertTrue(t.add(it(1)))
        assertFalse(t.add(it(1)))
        assertEquals(1, t.size())
    }

    @Test fun trackerDrainReturnsOnlyNewItemsOnce() {
        val t = FoundTracker()
        t.add(it(1))
        t.add(it(2))
        assertEquals(2, t.drain().size)
        assertEquals(0, t.drain().size)
        t.add(it(3))
        assertEquals(listOf("v3.mp4"), t.drain().map { x -> x.name })
    }

    @Test fun trackerKeepsTheNewestFiveHundred() {
        val t = FoundTracker()
        for (i in 1..510) t.add(it(i))
        assertEquals(FoundClassifier.MAX_ITEMS, t.size())
        val names = t.drain().map { x -> x.name }
        assertEquals(500, names.size)
        assertEquals("v11.mp4", names.first())
        assertEquals("v510.mp4", names.last())
    }

    @Test fun trackerClearForgetsEverything() {
        val t = FoundTracker()
        t.add(it(1))
        t.clear()
        assertEquals(0, t.size())
        assertTrue(t.add(it(1)))
    }

    @Test fun itemStoresHttpRefererAndUserAgent() {
        val c = Classified("video", "m3u8", "hls", false)
        val item = FoundClassifier.item(
            "https://cdn.test/master.m3u8", c, "network", "https://site.test/watch", "Watch",
            referer = "https://player.test/embed", userAgent = "Mozilla/5.0 Test",
        )!!
        assertEquals("https://player.test/embed", item.referer)
        assertEquals("Mozilla/5.0 Test", item.userAgent)
        val map = item.toMap()
        assertEquals("https://player.test/embed", map["referer"])
        assertEquals("Mozilla/5.0 Test", map["userAgent"])

        val blankRef = FoundClassifier.item(
            "https://cdn.test/master.m3u8", c, "network", "https://site.test/watch", "Watch",
            referer = "about:blank", userAgent = "  ",
        )!!
        assertNull(blankRef.referer)
        assertNull(blankRef.userAgent)
    }

    @Test fun trackerMergesRefererFromLaterNetworkHit() {
        val t = FoundTracker()
        val c = Classified("video", "m3u8", "hls", false)
        val fromScan = FoundClassifier.item("https://cdn.test/master.m3u8", c, "page", "https://site.test/watch", "Watch")!!
        val fromNet = FoundClassifier.item(
            "https://cdn.test/master.m3u8", c, "network", "https://site.test/watch", "Watch",
            referer = "https://player.test/", userAgent = "Mozilla/5.0 Test",
        )!!

        assertTrue(t.add(fromScan))
        assertEquals(1, t.drain().size)

        // Same URL from network brings Referer and User-Agent: merged and queued for flush.
        assertTrue(t.add(fromNet))
        assertEquals(1, t.size())
        val flushed = t.drain()
        assertEquals(1, flushed.size)
        assertEquals("https://player.test/", flushed[0].referer)
        assertEquals("Mozilla/5.0 Test", flushed[0].userAgent)

        // A repeat with no new header info is still deduped.
        assertFalse(t.add(fromNet))
    }

    // ---- playlists found by response type ----

    @Test fun mimeMakesAStreamWhateverTheAddress() {
        val megavid = FoundClassifier.classifyByMime("https://s-91.megavid.test/i/a/b/s/deeznuts.txt", "application/vnd.apple.mpegurl")!!
        assertEquals("video", megavid.kind)
        assertEquals("hls", megavid.stream)
        assertEquals("m3u8", megavid.ext)
        assertEquals("hls", FoundClassifier.classifyByMime("https://cdnx.test/uwu/v1.FuVKDycOKx", "application/x-mpegURL; charset=utf-8")!!.stream)
        assertEquals("hls", FoundClassifier.classifyByMime("https://s-94.test/i/x/p/sQEw.jpg", "audio/mpegurl")!!.stream)
        val dash = FoundClassifier.classifyByMime("https://cdn.test/manifest", "application/dash+xml")!!
        assertEquals("dash", dash.stream)
        assertEquals("mpd", dash.ext)
        assertNull(FoundClassifier.classifyByMime("https://cdn.test/a.txt", "text/plain"))
        assertNull(FoundClassifier.classifyByMime("https://cdn.test/a.m3u8", null))
        assertNull(FoundClassifier.classifyByMime("blob:https://cdn.test/1", "application/vnd.apple.mpegurl"))
    }

    @Test fun sniffGateDedupesRotatingTokensAndCapsAHost() {
        val g = StreamSniffGate(perHost = 3)
        assertTrue(g.admit("https://s-94.test/i/x/master.txt?token=a"))
        assertFalse(g.admit("https://s-94.test/i/x/master.txt?token=b"))
        assertFalse(g.admit("https://S-94.test/i/x/master.txt#f"))
        assertTrue(g.admit("https://s-94.test/i/x/p/v.jpg"))
        assertTrue(g.admit("https://s-94.test/i/x/p/a.jpg"))
        assertFalse(g.admit("https://s-94.test/i/x/p/b.jpg"))
        assertTrue(g.admit("https://other.test/i/x/master.txt"))
        assertFalse(g.admit("data:text/plain,x"))
        g.clear()
        assertTrue(g.admit("https://s-94.test/i/x/p/b.jpg"))
    }

    @Test fun recentHeadersRememberTheRequestByAddress() {
        val h = RecentRequestHeaders(cap = 2)
        h.put("https://cdnx.test/uwu/v1.abc#x", "https://megacloud.test/", "UA-1")
        assertEquals(SeenHeaders("https://megacloud.test/", "UA-1"), h.get("https://CDNX.test/uwu/v1.abc"))
        // A request seen without a Referer is remembered as such, so none is made up for it later.
        h.put("https://a.test/1", null, " ")
        assertEquals(SeenHeaders(null, null), h.get("https://a.test/1"))
        h.put("https://a.test/2", "https://p.test/", null)
        h.put("https://a.test/3", "https://p.test/", null)
        assertNull("the oldest goes past the cap", h.get("https://cdnx.test/uwu/v1.abc"))
        assertNotNull(h.get("https://a.test/3"))
    }

    @Test fun sniffMessagesAreValidated() {
        val m = StreamSniff.parse("""{"t":"m","u":"https://s-91.test/s/deeznuts.txt","m":"application/vnd.apple.mpegurl","f":"https://megacloud.test/e/1?k=2"}""")!!
        assertEquals("https://s-91.test/s/deeznuts.txt", m.url)
        assertEquals("https://megacloud.test/e/1?k=2", m.frameUrl)
        assertFalse(m.blob)
        assertTrue(StreamSniff.parse("""{"t":"b","f":"https://megacloud.test/e/1"}""")!!.blob)
        assertNull(StreamSniff.parse("""{"t":"m","u":"https://a.test/x.js","m":"text/javascript"}"""))
        assertNull(StreamSniff.parse("""{"t":"m","u":"javascript:1","m":"application/vnd.apple.mpegurl"}"""))
        assertNull(StreamSniff.parse("""{"t":"x"}"""))
        assertNull(StreamSniff.parse("not json"))
        assertNull(StreamSniff.parse("x".repeat(StreamSniff.MAX_MESSAGE_CHARS + 1)))
        assertNull(StreamSniff.parse("""{"t":"m","f":"blob:x"}""")?.frameUrl)
    }

    @Test fun sniffRefererIsWhatTheRequestSentOrWhatABrowserWould() {
        val page = "https://animex.test/watch/1"
        val frame = "https://megacloud.test/e/1?k=secret"
        val cross = "https://cdnx.test/uwu/v1.abc"
        val same = "https://megacloud.test/s/deeznuts.txt"
        assertEquals("https://megacloud.test/", StreamSniff.refererFor(SeenHeaders("https://megacloud.test/", "UA"), cross, frame, "https://megacloud.test", page))
        // The request went out with no Referer (a no-referrer page): none is made up.
        assertNull(StreamSniff.refererFor(SeenHeaders(null, "UA"), cross, frame, "https://megacloud.test", page))
        // Not seen: a cross-origin playlist gets only the frame's origin, a same-origin one the frame address.
        assertEquals("https://megacloud.test/", StreamSniff.refererFor(null, cross, frame, "https://megacloud.test", page))
        assertEquals(frame, StreamSniff.refererFor(null, same, frame, "https://megacloud.test", page))
        // A frame that claims another origin than the WebView reported only gets its real origin.
        assertEquals("https://megacloud.test/", StreamSniff.refererFor(null, same, "https://animex.test/e/1", "https://megacloud.test", page))
        assertEquals(page, StreamSniff.refererFor(null, cross, null, "null", page))
        assertEquals(page, StreamSniff.refererFor(null, cross, null, null, page))
    }

    @Test fun aPlaylistResponsePromotesAnEarlierFileEntry() {
        val url = "https://cdn.test/s/deeznuts.txt"
        val t = FoundTracker()
        val asLink = PageScan.toItem(ScanEntry(url, "link", 0, 0), "https://site.test/w", "W")!!
        assertEquals("document", asLink.kind)
        assertTrue(t.add(asLink))
        t.drain()
        val sniffed = FoundClassifier.item(
            url, FoundClassifier.classifyByMime(url, "application/vnd.apple.mpegurl")!!, "stream-sniff", "https://site.test/w", "W",
            mime = "application/vnd.apple.mpegurl",
        )!!
        assertTrue(t.add(sniffed))
        val out = t.drain().single()
        assertEquals("video", out.kind)
        assertEquals("hls", out.stream)
        assertEquals("m3u8", out.ext)
        assertEquals("stream-sniff", out.source)
        assertFalse("a stream is never turned back into a file", t.add(asLink))
    }

    @Test fun sniffedItemKeepsItsRealHeadersAndDedupesWithTheNetworkHit() {
        val url = "https://cdn.test/live/master.m3u8?t=1"
        val fromNet = FoundClassifier.item(url, net(url)!!, "network", "https://site.test/w", "W", referer = "https://p.test/")!!
        val fromSniff = FoundClassifier.item(
            url, FoundClassifier.classifyByMime(url, "application/vnd.apple.mpegurl")!!, "stream-sniff", "https://site.test/w", "W",
            mime = "application/vnd.apple.mpegurl", referer = "https://p.test/",
        )!!
        assertEquals(fromNet.id, fromSniff.id)
        val t = FoundTracker()
        assertTrue(t.add(fromNet))
        assertFalse("the same playlist found both ways is one item", t.add(fromSniff))
        assertEquals(1, t.size())
    }

    @Test fun logsNeverCarryTheToken() {
        assertEquals("https://s-94.test/i/x/master.txt", FoundClassifier.forLog("https://s-94.test/i/x/master.txt?token=secret#a"))
        assertEquals("", FoundClassifier.forLog(null))
    }
}
