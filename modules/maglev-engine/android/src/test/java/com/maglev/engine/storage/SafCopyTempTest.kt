package com.maglev.engine.storage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SafCopyTempTest {
    @Test
    fun `temp names carry the marker and are recognized across provider extensions`() {
        val tmp = SafCopyTemp.tempName("movie.mp4")
        val tagged = SafCopyTemp.tempName("movie.mp4", "ab12cd34")
        assertEquals("movie.mp4.maglev.tmp", tmp)
        assertEquals("movie.mp4.ab12cd34.maglev.tmp", tagged)
        assertTrue(SafCopyTemp.isTempName(tmp))
        assertTrue(SafCopyTemp.isTempName(tagged))
        assertTrue(SafCopyTemp.isTempName("$tmp.bin"))
        assertFalse(SafCopyTemp.isTempName("movie.mp4"))
        assertFalse(SafCopyTemp.isTempName(null))
    }

    @Test
    fun `a leftover temp file never causes FreeName to number the real file`() {
        val taken = setOf(SafCopyTemp.tempName("movie.mp4"))
        assertEquals("movie.mp4", FreeName.pick("movie.mp4") { it in taken })
    }
}
