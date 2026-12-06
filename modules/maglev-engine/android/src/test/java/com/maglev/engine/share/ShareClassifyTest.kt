package com.maglev.engine.share

import java.io.File
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Runs the vectors in `modules/maglev-engine/src/shareClassify.fixture.json`, the same file the node test reads. */
class ShareClassifyTest {
    private fun fixture(): JSONArray {
        val candidates = listOf(
            "../src/shareClassify.fixture.json", // Gradle runs unit tests from the android/ folder
            "src/shareClassify.fixture.json",
            "modules/maglev-engine/src/shareClassify.fixture.json",
        )
        val f = candidates.map { File(it) }.firstOrNull { it.exists() }
            ?: error("shareClassify.fixture.json not found from ${File(".").absolutePath}")
        return JSONArray(f.readText())
    }

    private fun str(o: org.json.JSONObject, k: String): String? = if (o.isNull(k)) null else o.getString(k)

    @Test fun everyVector() {
        val v = fixture()
        assertTrue(v.length() > 20)
        for (i in 0 until v.length()) {
            val o = v.getJSONObject(i)
            val got = ShareClassify.classify(str(o, "text"), str(o, "mime"))
            val label = o.getString("label")
            assertEquals(label, o.getString("kind").uppercase(), got.kind.name)
            assertEquals("$label source", str(o, "source"), got.source)
            assertEquals("$label name", str(o, "name"), got.name)
            assertEquals("$label infoHash", str(o, "infoHash"), got.infoHash)
        }
    }

    // Issue #89: Kiwi sends VIEW <url> with the file name in com.android.extra.filename.
    private fun page(url: String) = ShareClassify.classify(url, null)

    @Test fun handOffNameTurnsAPageLinkIntoAFile() {
        val c = ShareClassify.withHandOffName(page("https://cdn.example.com/dl?id=5"), "Report 2026.pdf")
        assertEquals(ShareKind.FILE_LINK, c.kind)
        assertEquals("https://cdn.example.com/dl?id=5", c.source)
        assertEquals("Report 2026.pdf", c.name)
    }

    @Test fun handOffNameFillsAMissingName() {
        val typed = ShareClassify.classify("https://x.example/get", "application/octet-stream")
        assertEquals(null, typed.name)
        assertEquals("disk.iso", ShareClassify.withHandOffName(typed, "disk.iso").name)
    }

    @Test fun handOffNameKeepsTheLinkName() {
        val c = ShareClassify.withHandOffName(page("https://x.example/a/movie.mkv"), "other.mkv")
        assertEquals(ShareKind.FILE_LINK, c.kind)
        assertEquals("movie.mkv", c.name)
    }

    @Test fun handOffTorrentName() {
        val c = ShareClassify.withHandOffName(page("https://x.example/t?id=9"), "ubuntu.torrent")
        assertEquals(ShareKind.TORRENT_FILE, c.kind)
        assertEquals("ubuntu", c.name)
    }

    @Test fun handOffNameIsOnlyTheLastSegment() {
        assertEquals("evil.zip", ShareClassify.withHandOffName(page("https://x.example/d"), "../../evil.zip").name)
    }

    @Test fun noOrBlankHandOffNameChangesNothing() {
        val p = page("https://x.example/news/article")
        assertEquals(p, ShareClassify.withHandOffName(p, null))
        assertEquals(p, ShareClassify.withHandOffName(p, "  "))
        val m = ShareClassify.classify("magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567", null)
        assertEquals(m, ShareClassify.withHandOffName(m, "x.zip"))
    }

    @Test fun aMagnetWithEncodedColonsKeepsItsHash() {
        val m = ShareClassify.classify("magnet:?xt=urn%3Abtih%3A0123456789ABCDEF0123456789abcdef01234567", null)
        assertEquals(ShareKind.MAGNET, m.kind)
        assertEquals("0123456789abcdef0123456789abcdef01234567", m.infoHash)
    }

    @Test fun nullTextIsNone() = assertEquals(ShareKind.NONE, ShareClassify.classify(null, null).kind)

    // Issue #162: a file next to the link, a blank text, or the link only in a later place.
    @Test fun firstCandidateWithALinkWins() {
        val url = "https://github.com/Kaos599/Maglev/releases/download/v0.33/Maglev-v0.33-arm64-v8a.apk"
        val got = ShareClassify.classifyFirst(listOf("content://com.soul/file/1", null, "", url), "text/plain")
        assertEquals(url, got.source)
        assertTrue(got.kind != ShareKind.NONE)
    }

    @Test fun firstCandidateKeepsTheEarlierLink() {
        val magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=x"
        val got = ShareClassify.classifyFirst(listOf(magnet, "https://example.com/a.zip"), null)
        assertEquals(ShareKind.MAGNET, got.kind)
    }

    @Test fun noCandidateIsNone() =
        assertEquals(ShareKind.NONE, ShareClassify.classifyFirst(listOf(null, "", "hello", "content://x/y"), "text/plain").kind)

    @Test fun handOffShapeHasNamesAndTypesOnly() {
        val s = ShareClassify.describeHandOff(
            "android.intent.action.SEND", "text/plain", null,
            listOf("android.intent.extra.TEXT" to "SpannableString"), listOf("text SpannableString"),
        )
        assertTrue(s.contains("action: android.intent.action.SEND"))
        assertTrue(s.contains("android.intent.extra.TEXT: SpannableString"))
        assertTrue(s.contains("data: none"))
        assertTrue(!s.contains("http"))
    }

    // Links that came through "Open with": only the path says what a link is.

    private fun open(url: String, mime: String? = null, name: String? = null) = ShareClassify.classifyWebLink(url, mime, name)

    @Test fun openWithPathRulesDecide() {
        assertEquals(ShareKind.TORRENT_FILE, open("https://x.example/a/ubuntu.torrent").kind)
        assertEquals(ShareKind.FILE_LINK, open("https://x.example/files/app.zip").kind)
        assertEquals(ShareKind.WEB_PAGE, open("https://x.example/news/article").kind)
    }

    @Test fun openWithQueryNeverMakesAFileOrTorrent() {
        assertEquals(ShareKind.WEB_PAGE, open("https://x.example/view?f=a.torrent").kind)
        assertEquals(ShareKind.WEB_PAGE, open("https://x.example/get?f=a.zip").kind)
    }

    @Test fun openWithNeverMakesAMagnet() {
        val c = open("https://x.example/go?u=magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567")
        assertEquals(ShareKind.WEB_PAGE, c.kind)
    }

    @Test fun openWithTypeOrNameFromADownloadManagerIsAFile() {
        assertEquals(ShareKind.FILE_LINK, open("https://x.example/dl?id=5", mime = "application/octet-stream").kind)
        assertEquals("a.bin", open("https://x.example/dl?id=5", name = "a.bin").name)
        assertEquals(ShareKind.TORRENT_FILE, open("https://x.example/dl?id=5", name = "a.torrent").kind)
        assertEquals(ShareKind.WEB_PAGE, open("https://x.example/news", mime = "text/html").kind)
    }
}
