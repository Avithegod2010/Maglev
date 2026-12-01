package com.maglev.engine.videosites

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Kotlin pick gives the rows scripts/test-video-sites.js expects from the TypeScript pick, on the same saved reads. */
class VideoSiteInfoTest {
    private fun fixture(name: String) = JSONObject(java.io.File("../../../scripts/fixtures/video-sites/$name.json").readText())

    @Test fun youTubeMatchesTheAppPick() {
        val info = VideoSiteInfo.build(fixture("youtube"))
        val videos = info.options.filter { !it.audioOnly }
        assertEquals("1080,720,480,360,240,144", videos.joinToString(",") { it.height.toString() })
        assertEquals("299+140", videos.first().id)
        assertEquals("audio-140", info.options.last().id)
        assertEquals(7, info.options.size)
        assertEquals("1080p · about 255 MB", VideoSiteInfo.line(videos.first()))
        assertEquals(720, VideoSiteInfo.pick(info, "720p")?.height)
        assertTrue(VideoSiteInfo.pick(info, "audio")?.audioOnly == true)
        val opts = VideoSiteInfo.addOptions(info, videos.first(), "https://www.youtube.com/watch?v=x", null)
        assertTrue(opts["parts"] is Map<*, *> && (opts["name"] as String).endsWith(" 1080p.mp4"))
    }

    @Test fun xAndInstagramMatchTheAppPick() {
        val x = VideoSiteInfo.build(fixture("x"))
        assertEquals("360:http-832,180:http-256,null:audio-extract-http-256", x.options.joinToString(",") { "${it.height}:${it.id}" })
        assertEquals(4843570L, x.options.first().estBytes)
        val ig = VideoSiteInfo.build(fixture("instagram"))
        assertEquals("2,audio-extract-2", ig.options.joinToString(",") { it.id })
        assertEquals(true, VideoSiteInfo.addOptions(ig, ig.options.last(), "https://www.instagram.com/reel/a/", null)["extractAudio"])
    }
}
