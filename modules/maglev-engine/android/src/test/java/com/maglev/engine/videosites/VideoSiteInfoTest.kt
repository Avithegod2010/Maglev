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
        assertEquals("2160,1440,1080,720,480,360,240,144", videos.joinToString(",") { it.height.toString() })
        assertEquals("315+140,308+140", videos.take(2).joinToString(",") { it.id })
        val p1080 = videos.first { it.height == 1080 }
        assertEquals("299+140", p1080.id)
        assertEquals("audio-140", info.options.last().id)
        assertEquals(9, info.options.size)
        assertEquals("1080p · 255 MB", VideoSiteInfo.line(p1080))
        assertEquals("Audio only · 9.8 MB", VideoSiteInfo.line(info.options.last()))
        assertTrue(info.options.all { it.audioOnly || it.sizeExact })
        assertEquals(1080, VideoSiteInfo.pick(info, "1080p")?.height)
        assertEquals(2160, VideoSiteInfo.pick(info, "2160p")?.height)
        assertEquals(720, VideoSiteInfo.pick(info, "720p")?.height)
        assertTrue(VideoSiteInfo.pick(info, "audio")?.audioOnly == true)
        val opts = VideoSiteInfo.addOptions(info, p1080, "https://www.youtube.com/watch?v=x", null)
        assertTrue(opts["parts"] is Map<*, *> && (opts["name"] as String).endsWith(" 1080p.mp4"))
    }

    @Test fun hdrPicturesAreNeverOffered() {
        assertTrue(VideoSiteInfo.pictureJoins("vp09.00.51.08", "SDR"))
        assertTrue(VideoSiteInfo.pictureJoins("av01.0.13M.08", null))
        assertTrue(!VideoSiteInfo.pictureJoins("vp09.02.51.10", "HDR10"))
        assertTrue(!VideoSiteInfo.pictureJoins("av01.0.13M.10", null))
        assertTrue(!VideoSiteInfo.pictureJoins("hvc1.2.4.L153", null))
        assertTrue(!VideoSiteInfo.pictureJoins("avc1.640028", "HDR10"))
    }

    @Test fun xAndInstagramMatchTheAppPick() {
        val x = VideoSiteInfo.build(fixture("x"))
        assertEquals("360:http-832,180:http-256,null:audio-extract-http-256", x.options.joinToString(",") { "${it.height}:${it.id}" })
        assertEquals(4843570L, x.options.first().estBytes)
        assertEquals("360p · ~4.6 MB", VideoSiteInfo.line(x.options.first()))
        // Taken out of a video: the number is the download, never plain.
        assertEquals("Audio only · downloads ~1.7 MB", VideoSiteInfo.line(x.options.last()))
        assertEquals(false, x.options.last().sizeExact)
        val ig = VideoSiteInfo.build(fixture("instagram"))
        // Unknown size is a dash, as the app shows it.
        assertEquals("Video · —", VideoSiteInfo.line(ig.options.first()))
        assertEquals("2,audio-extract-2", ig.options.joinToString(",") { it.id })
        assertEquals(true, VideoSiteInfo.addOptions(ig, ig.options.last(), "https://www.instagram.com/reel/a/", null)["extractAudio"])
    }

    @Test fun aSizeFromAPageOffTheListIsAGuess() {
        val generic = fixture("youtube").put("extractor_key", "Generic").put("webpage_url", "https://blog.example.net/post")
        val info = VideoSiteInfo.build(generic)
        assertTrue(info.options.none { it.sizeExact })
        assertTrue(info.options.none { it.video.size != null })
        assertEquals("1080p · ~255 MB", VideoSiteInfo.line(info.options.first { it.height == 1080 }))
        val offList = VideoSiteInfo.build(fixture("youtube").put("webpage_url", "https://blog.example.net/post")) { false }
        assertTrue(offList.options.none { it.sizeExact })
        val listed = VideoSiteInfo.build(fixture("youtube").put("webpage_url", "https://www.youtube.com/watch?v=x")) { true }
        assertTrue(listed.options.last().sizeExact)
    }
}
