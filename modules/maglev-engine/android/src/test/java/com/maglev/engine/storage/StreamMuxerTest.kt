package com.maglev.engine.storage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The pure decisions of the muxer. The platform classes themselves need a device. */
class StreamMuxerTest {
    @Test fun earlierSampleGoesFirst() {
        assertEquals(StreamMuxer.Source.VIDEO, StreamMuxer.nextSource(100, 200))
        assertEquals(StreamMuxer.Source.AUDIO, StreamMuxer.nextSource(300, 200))
        assertEquals(StreamMuxer.Source.VIDEO, StreamMuxer.nextSource(200, 200))
    }

    @Test fun anEndedSourceLetsTheOtherFinish() {
        assertEquals(StreamMuxer.Source.AUDIO, StreamMuxer.nextSource(-1, 500))
        assertEquals(StreamMuxer.Source.VIDEO, StreamMuxer.nextSource(500, -1))
        assertEquals(StreamMuxer.Source.NONE, StreamMuxer.nextSource(-1, -1))
    }

    @Test fun theEarlierFirstSampleBecomesTimeZero() {
        assertEquals(1_400_000L, StreamMuxer.timeBase(1_500_000, 1_400_000))
        assertEquals(1_500_000L, StreamMuxer.timeBase(1_500_000, -1))
        assertEquals(0L, StreamMuxer.timeBase(-1, -1))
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

    @Test fun mpegTsIsRecognisedByItsSyncBytes() {
        val ts = ByteArray(189).also { it[0] = 0x47; it[188] = 0x47 }
        assertTrue(StreamMuxer.looksLikeMpegTs(ts, 189))
        assertFalse(StreamMuxer.looksLikeMpegTs(ts, 100))
        assertFalse(StreamMuxer.looksLikeMpegTs(ByteArray(189), 189))
    }

    @Test fun vp9SetupGetsALevelForThePictureSize() {
        val hd = StreamMuxer.vp9Setup(1920, 1080)
        val uhd = StreamMuxer.vp9Setup(3840, 2160)
        assertEquals(12, hd.size)
        assertEquals(40.toByte(), hd[5])
        assertEquals(50.toByte(), uhd[5])
        assertEquals(8.toByte(), uhd[8])
    }
}
