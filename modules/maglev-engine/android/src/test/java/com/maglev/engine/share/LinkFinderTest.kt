package com.maglev.engine.share

import java.io.File
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Runs the vectors in `utils/linkBatch.fixture.json`, the same file the node test reads. */
class LinkFinderTest {
    private fun fixture(): JSONArray {
        val candidates = listOf(
            "../../../utils/linkBatch.fixture.json", // Gradle runs unit tests from modules/maglev-engine/android
            "../../utils/linkBatch.fixture.json",
            "utils/linkBatch.fixture.json",
        )
        val f = candidates.map { File(it) }.firstOrNull { it.exists() }
            ?: error("linkBatch.fixture.json not found from ${File(".").absolutePath}")
        return JSONArray(f.readText())
    }

    @Test fun everyVector() {
        val v = fixture()
        assertTrue(v.length() > 10)
        for (i in 0 until v.length()) {
            val o = v.getJSONObject(i)
            val want = o.getJSONArray("keys").let { a -> (0 until a.length()).map { a.getString(it) } }
            assertEquals(o.getString("label"), want, LinkFinder.keys(o.getString("text")))
        }
    }

    @Test fun twoCopiesOfOneLinkAreOneLink() =
        assertEquals(1, LinkFinder.countLinks("https://a.example/x https://a.example/x?utm_source=z"))

    @Test fun nullTextHasNoLinks() = assertEquals(0, LinkFinder.countLinks(null))

    @Test fun twoLinksGoToReviewAndOneDoesNot() {
        assertTrue(LinkShare.wantsReview("https://a.example/x and https://b.example/y"))
        assertEquals(false, LinkShare.wantsReview("https://a.example/x"))
    }

    @Test fun aCutTextStopsAtItsLastBreak() {
        assertEquals("https://a.test/1\nhttps://a.test/2", LinkShare.capText("https://a.test/1\nhttps://a.test/2\nhttps://a.t", true))
        assertEquals("abc", LinkShare.capText("abc", false))
        val big = "https://a.test/x ".repeat(10)
        assertEquals(33, LinkShare.readCapped(big.byteInputStream(), 40).length)
    }
}
