package com.maglev.engine.storage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SafCopyTempTest {
    @Test
    fun `temp names carry the marker and a tag, and a provider extension after it is still recognised`() {
        val tagged = SafCopyTemp.tempName("movie.mp4", "ab12cd34")
        assertEquals("movie.mp4.ab12cd34.maglev.tmp", tagged)
        assertNotEquals(tagged, SafCopyTemp.tempName("movie.mp4", "ffffffff"))
        assertTrue(SafCopyTemp.isTempName(tagged))
        assertTrue(SafCopyTemp.isTempName("$tagged.mp4"))
        assertFalse(SafCopyTemp.isTempName("movie.mp4"))
        assertFalse(SafCopyTemp.isTempName(null))
    }

    @Test
    fun `a leftover temp file never causes FreeName to number the real file`() {
        val taken = setOf(SafCopyTemp.tempName("movie.mp4", "ab12cd34"))
        assertEquals("movie.mp4", FreeName.pick("movie.mp4") { it in taken })
    }
}
