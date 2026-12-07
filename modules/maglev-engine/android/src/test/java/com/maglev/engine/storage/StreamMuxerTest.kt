package com.maglev.engine.storage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The pure decisions of the muxer. The platform classes themselves need a device. */
class StreamMuxerTest {
    @Test fun aStreamIsRewrappedOnlyForTheVideoAndSoundAnMp4PlaysEverywhere() {
        assertTrue(StreamMuxer.canRewrap("video/avc", "audio/mp4a-latm"))
        assertTrue(StreamMuxer.canRewrap("video/hevc", "audio/mp4a-latm"))
        // A stream with no sound track is rewrapped as picture only.
        assertTrue(StreamMuxer.canRewrap("video/avc", null))
        // Anything else stays the `.ts` it downloaded as.
        assertFalse(StreamMuxer.canRewrap("video/avc", "audio/ac3"))
        assertFalse(StreamMuxer.canRewrap("video/avc", "audio/mpeg"))
        assertFalse(StreamMuxer.canRewrap("video/mpeg2", "audio/mp4a-latm"))
        assertFalse(StreamMuxer.canRewrap(null, "audio/mp4a-latm"))
    }

    @Test fun aSplicedInBreakInTheTimestampsStopsTheRewrap() {
        // The first sample of a track can be anywhere.
        assertFalse(StreamMuxer.timeJumps(Long.MIN_VALUE, 90_000_000_000))
        // Reordered frames step back a little; that is normal.
        assertFalse(StreamMuxer.timeJumps(10_000_000, 9_900_000))
        assertFalse(StreamMuxer.timeJumps(10_000_000, 10_040_000))
        // An ad break restarts the clock, or jumps it far ahead.
        assertTrue(StreamMuxer.timeJumps(10_000_000, 100_000))
        assertTrue(StreamMuxer.timeJumps(10_000_000, 60_000_000))
    }

    @Test fun earlierSampleGoesFirst() {
        assertEquals(StreamMuxer.Source.VIDEO, StreamMuxer.nextSource(100, 200))
        assertEquals(StreamMuxer.Source.AUDIO, StreamMuxer.nextSource(300, 200))
        assertEquals(StreamMuxer.Source.VIDEO, StreamMuxer.nextSource(200, 200))
    }

    @Test fun anEndedSourceLetsTheOtherFinish() {
        assertEquals(StreamMuxer.Source.AUDIO, StreamMuxer.nextSource(null, 500))
        assertEquals(StreamMuxer.Source.VIDEO, StreamMuxer.nextSource(500, null))
        assertEquals(StreamMuxer.Source.NONE, StreamMuxer.nextSource(null, null))
    }

    @Test fun aNegativeSampleTimeIsNotTheEnd() {
        // AAC priming and B-frame offsets give a first sample just below zero.
        assertEquals(StreamMuxer.Source.AUDIO, StreamMuxer.nextSource(0, -1_400))
        assertEquals(StreamMuxer.Source.VIDEO, StreamMuxer.nextSource(-5_000, 0))
        assertEquals(-1_400L, StreamMuxer.timeBase(0, -1_400))
    }

    @Test fun theEarlierFirstSampleBecomesTimeZero() {
        assertEquals(1_400_000L, StreamMuxer.timeBase(1_500_000, 1_400_000))
        assertEquals(1_500_000L, StreamMuxer.timeBase(1_500_000, null))
        assertEquals(0L, StreamMuxer.timeBase(null, null))
    }

    @Test fun aPartThatStopsWellShortOfItsDeclaredLengthIsCutOff() {
        assertTrue(StreamMuxer.endsTooEarly(30_000_000, 60_000_000))
        assertFalse(StreamMuxer.endsTooEarly(59_900_000, 60_000_000))
        assertFalse(StreamMuxer.endsTooEarly(1_000_000, null))
        assertFalse(StreamMuxer.endsTooEarly(0, 0))
    }

    @Test fun aFullDiskIsRecognisedThroughTheCauseChain() {
        assertTrue(StreamMuxer.isOutOfSpace(RuntimeException("x", java.io.IOException("write failed: ENOSPC (No space left on device)"))))
        assertFalse(StreamMuxer.isOutOfSpace(java.io.IOException("Permission denied")))
    }

    @Test fun roomForAJoinCountsTheMuxersExtraSpace() {
        val gb = 1024L * 1024 * 1024
        assertFalse(StreamMuxer.roomForWork(gb, 2 * gb + 40 * 1024 * 1024, 100 * gb, 0, 100 * gb))
        assertTrue(StreamMuxer.roomForWork(gb, 3 * gb, 100 * gb, 0, 100 * gb))
    }

    @Test fun h264FromAnyContainerIsWrittenWithLengthPrefixes() {
        // Media3's extractors give start-code (Annex B) samples for mp4, fMP4, WebM and MPEG-TS alike.
        val sps = byteArrayOf(0, 0, 0, 1, 0x67, 0x64, 0x00, 0x1F, 0xAC.toByte(), 0xD9.toByte(), 0x40, 0x50, 0x05, 0xBB.toByte(), 0x01, 0x10, 0, 0, 3, 0, 0x10, 0, 0, 3, 3, 0xC0.toByte(), 0xF1.toByte(), 0x83.toByte(), 0x19, 0x60)
        val pps = byteArrayOf(0, 0, 0, 1, 0x68, 0xEB.toByte(), 0xE3.toByte(), 0xCB.toByte(), 0x22, 0xC0.toByte())
        val format = androidx.media3.common.Format.Builder()
            .setSampleMimeType("video/avc").setWidth(1280).setHeight(720)
            .setInitializationData(listOf(sps, pps)).build()
        val file = java.io.File.createTempFile("annexb", ".mp4")
        try {
            java.io.FileOutputStream(file).use { out ->
                val muxer = StreamMuxer.newMuxer(out)
                val track = muxer.addTrack(format)
                val nal = byteArrayOf(0x65, 1, 2, 3, 4, 5)
                val sample = java.nio.ByteBuffer.wrap(byteArrayOf(0, 0, 0, 1) + nal)
                muxer.writeSampleData(track, sample, androidx.media3.muxer.BufferInfo(0, sample.remaining(), 1))
                try {
                    muxer.close()
                } catch (e: RuntimeException) {
                    throw AssertionError("close failed: $e at ${e.stackTrace.take(6).joinToString(" | ")} cause=${e.cause}", e)
                }
            }
            val bytes = file.readBytes()
            assertTrue("no mdat box", indexOf(bytes, "mdat".toByteArray()) > 0)
            val prefixed = byteArrayOf(0, 0, 0, 6, 0x65, 1, 2, 3, 4, 5)
            val startCode = byteArrayOf(0, 0, 0, 1, 0x65, 1, 2, 3, 4, 5)
            assertTrue("the sample must start with a 4-byte length", indexOf(bytes, prefixed) >= 0)
            assertEquals("a start code must not reach the file", -1, indexOf(bytes, startCode))
        } finally {
            file.delete()
        }
    }

    private fun indexOf(haystack: ByteArray, needle: ByteArray): Int {
        outer@ for (i in 0..haystack.size - needle.size) {
            for (j in needle.indices) if (haystack[i + j] != needle[j]) continue@outer
            return i
        }
        return -1
    }

    @Test fun onlyRealRotationsAreApplied() {
        assertEquals(90, StreamMuxer.validRotation(90))
        assertEquals(0, StreamMuxer.validRotation(0))
        assertNull(StreamMuxer.validRotation(45))
        assertNull(StreamMuxer.validRotation(null))
    }

    // ---- what Mp4Muxer takes -------------------------------------------------------------------------------

    @Test fun commonPicturesAndAacJoin() {
        assertTrue(StreamMuxer.canJoin("video/avc", "audio/mp4a-latm"))
        assertTrue(StreamMuxer.canJoin("video/hevc", "audio/mp4a-latm"))
        assertTrue(StreamMuxer.canJoin("video/x-vnd.on2.vp9", "audio/mp4a-latm"))
        assertTrue(StreamMuxer.canJoin("video/av01", "audio/mp4a-latm"))
        assertTrue(StreamMuxer.canJoin("VIDEO/AVC", "audio/mp4a-latm"))
    }

    @Test fun formatsTheMuxerCannotWriteAreRefused() {
        assertFalse(StreamMuxer.canJoin("video/x-vnd.on2.vp8", "audio/mp4a-latm"))
        assertFalse(StreamMuxer.canJoin("video/dolby-vision", "audio/mp4a-latm"))
        assertFalse(StreamMuxer.canJoin("video/avc", "audio/vorbis"))
        assertFalse(StreamMuxer.canJoin("video/avc", "audio/ac3"))
        assertFalse(StreamMuxer.canJoin(null, "audio/mp4a-latm"))
        assertFalse(StreamMuxer.canJoin("video/avc", null))
    }

    @Test fun opusFollowsTheSwitchThatTracksTheMedia3Fix() {
        assertEquals(StreamMuxer.OPUS_IN_MP4, StreamMuxer.canJoin("video/x-vnd.on2.vp9", "audio/opus"))
        assertEquals(StreamMuxer.OPUS_IN_MP4, StreamMuxer.canExtractAudio("audio/opus"))
        assertTrue(StreamMuxer.canExtractAudio("audio/mp4a-latm"))
        assertFalse(StreamMuxer.canExtractAudio("audio/vorbis"))
    }

    @Test fun everythingAcceptedIsSomethingMp4MuxerListsAsSupported() {
        val video = listOf("video/avc", "video/hevc", "video/x-vnd.on2.vp9", "video/av01")
        val audio = listOf("audio/mp4a-latm", "audio/opus")
        for (v in video) assertTrue(v, androidx.media3.muxer.Mp4Muxer.SUPPORTED_VIDEO_SAMPLE_MIME_TYPES.contains(v))
        for (a in audio) assertTrue(a, androidx.media3.muxer.Mp4Muxer.SUPPORTED_AUDIO_SAMPLE_MIME_TYPES.contains(a))
    }

    @Test fun ytDlpCodecNamesMapToTheSameRule() {
        assertTrue(StreamMuxer.canJoinCodecs("avc1.640028", "mp4a.40.2"))
        assertTrue(StreamMuxer.canJoinCodecs("vp09.00.40.08", "mp4a.40.2"))
        assertTrue(StreamMuxer.canJoinCodecs("av01.0.08M.08", "mp4a.40.2"))
        assertTrue(StreamMuxer.canJoinCodecs("hvc1.1.6.L93", "mp4a.40.2"))
        assertEquals(StreamMuxer.OPUS_IN_MP4, StreamMuxer.canJoinCodecs("vp09.00.40.08", "opus"))
        assertFalse(StreamMuxer.canJoinCodecs("vp8", "mp4a.40.2"))
        assertFalse(StreamMuxer.canJoinCodecs("vp09.02.50.10", "mp4a.40.2"))
        assertFalse(StreamMuxer.canJoinCodecs("vp09.01.40.08", "mp4a.40.2"))
        assertFalse(StreamMuxer.canJoinCodecs("avc1.640028", "mp4a.69"))
        assertFalse(StreamMuxer.canJoinCodecs("avc1.640028", "mp4a.a5"))
        assertFalse(StreamMuxer.canJoinCodecs("none", "mp4a.40.2"))
        assertFalse(StreamMuxer.canJoinCodecs(null, null))
    }

    // ---- messages --------------------------------------------------------------------------------------------

    @Test fun platformFailuresReadAsPlainEnglish() {
        assertEquals("Couldn't join the video and audio. Try again.", StreamMuxer.failedMessage(extractAudio = false))
        assertEquals("Couldn't take the sound from this video. Try again.", StreamMuxer.failedMessage(extractAudio = true))
        for (m in listOf(StreamMuxer.failedMessage(false), StreamMuxer.failedMessage(true), StreamMuxer.CANT_JOIN)) {
            assertFalse(m, m.contains("Exception") || m.contains("("))
        }
    }

    // ---- reading the parts -----------------------------------------------------------------------------------

    @Test fun vp9SetupGetsALevelForThePictureSize() {
        val hd = StreamMuxer.vp9Setup(1920, 1080)
        val uhd = StreamMuxer.vp9Setup(3840, 2160)
        assertEquals(12, hd.size)
        assertEquals(40.toByte(), hd[5])
        assertEquals(50.toByte(), uhd[5])
        assertEquals(8.toByte(), uhd[8])
        assertEquals(51.toByte(), StreamMuxer.vp9Setup(3840, 2160, 60f)[5])
        assertEquals(2.toByte(), StreamMuxer.vp9Setup(1920, 1080, 30f, 10)[2])
    }

    @Test fun onlyPlainAndTenBitHdrVp9AreJoined() {
        assertTrue(StreamMuxer.vp9Joinable(0, 8))
        assertTrue(StreamMuxer.vp9Joinable(2, 10))
        assertFalse(StreamMuxer.vp9Joinable(2, 12))
        assertFalse(StreamMuxer.vp9Joinable(2, 8))
        assertFalse(StreamMuxer.vp9Joinable(0, 10))
        assertFalse(StreamMuxer.vp9Joinable(1, 8))
        assertFalse(StreamMuxer.vp9Joinable(3, 10))
    }

    @Test fun vp9BitDepthTrustsTheStreamThenTheHdrTransfer() {
        assertEquals(10, StreamMuxer.vp9BitDepth(10, null))
        // The extractor says 8 when nothing states a depth; a PQ or HLG picture is still 10-bit.
        assertEquals(10, StreamMuxer.vp9BitDepth(8, androidx.media3.common.C.COLOR_TRANSFER_ST2084))
        assertEquals(10, StreamMuxer.vp9BitDepth(null, androidx.media3.common.C.COLOR_TRANSFER_HLG))
        assertEquals(8, StreamMuxer.vp9BitDepth(8, androidx.media3.common.C.COLOR_TRANSFER_SDR))
        assertEquals(8, StreamMuxer.vp9BitDepth(-1, null))
        assertEquals(12, StreamMuxer.vp9BitDepth(12, null))
    }

    @Test fun vp9SetupDataStatesItsProfileAndDepthInBothForms() {
        // The WebM form Maglev fills in for a file with none.
        assertEquals(0 to 8, StreamMuxer.vp9ProfileAndDepth(StreamMuxer.vp9Setup(1920, 1080)))
        assertEquals(2 to 10, StreamMuxer.vp9ProfileAndDepth(StreamMuxer.vp9Setup(3840, 2160, 60f, 10)))
        // The mp4 form (vpcC: version 1, flags, profile 2, level 51, 10 bit with 4:2:0 and limited range, then colour codes).
        val vpcC = byteArrayOf(1, 0, 0, 0, 2, 51, 0xA2.toByte(), 9, 16, 9, 0, 0)
        assertEquals(2 to 10, StreamMuxer.vp9ProfileAndDepth(vpcC))
        assertNull(StreamMuxer.vp9ProfileAndDepth(null))
        assertNull(StreamMuxer.vp9ProfileAndDepth(byteArrayOf(1, 1)))
        assertNull(StreamMuxer.vp9ProfileAndDepth(byteArrayOf(9, 9, 9, 9, 9)))
    }
}
