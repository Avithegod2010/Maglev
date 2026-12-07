package com.maglev.engine.videosites

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        // The Stats tag says video, the quality saved and the run it belongs to.
        val tag = opts["stats"] as Map<*, *>
        assertEquals("video", tag["via"])
        assertEquals("1080p", tag["format"])
        assertEquals(null, tag["batch"])
        assertEquals("0123456789ab", (VideoSiteInfo.addOptions(info, p1080, "https://www.youtube.com/watch?v=x", null, "0123456789ab")["stats"] as Map<*, *>)["batch"])
        assertEquals("mp3", (VideoSiteInfo.addOptions(info, info.options.last(), "https://www.youtube.com/watch?v=x", null, null, "mp3")["stats"] as Map<*, *>)["format"])
    }

    /** The same photo pick scripts/test-video-sites.js checks for the TypeScript builder. */
    @Test fun photosPickTheLargestSizeAndAJpgOnATie() {
        fun c(u: String, w: Int? = null, h: Int? = null) = JSONObject().put("url", "https://scontent.cdninstagram.com/v/$u?stp=x&oe=1").apply {
            if (w != null) put("width", w)
            if (h != null) put("height", h)
        }
        val r = JSONObject().put("title", "Post by someone").put("extractor_key", "Instagram").put("formats", org.json.JSONArray())
            .put("images", org.json.JSONArray(listOf(
                JSONObject().put("position", 2).put("candidates", org.json.JSONArray(listOf(c("s150.jpg", 150, 150), c("p640.webp", 640, 800), c("p1080.webp", 1080, 1350), c("p1080.jpg", 1080, 1350)))),
                JSONObject().put("position", 3).put("candidates", org.json.JSONArray(listOf(c("n1.jpg"), c("n2.heic")))),
            )))
        val info = VideoSiteInfo.build(r)
        assertTrue(info.options.isEmpty())
        assertEquals(listOf(2, 3), info.photos.map { it.position })
        assertTrue(info.photos[0].url.contains("p1080.jpg"))
        assertEquals("jpg", info.photos[0].ext)
        assertTrue(info.photos[1].url.contains("n2.heic"))
        assertEquals("heic", info.photos[1].ext)
        assertEquals(null, info.photos[1].width)
        assertEquals("jpg", VideoSiteInfo.photoExtOf("https://a.test/x"))
        // A restored photo's name already ends in its extension, in any case.
        assertEquals("Post iOS!.jpg", VideoSiteInfo.withExt("Post iOS!.jpg", "jpg"))
        assertEquals("Post.JPG", VideoSiteInfo.withExt("Post.JPG", "jpg"))
        assertEquals("Post.jpg", VideoSiteInfo.withExt("Post", "jpg"))
    }

    /** The choices match the post: a sound (SoundCloud) or a video (YouTube, X) never gets Photo or All, whatever its cover. */
    @Test fun aSoundOrAVideoHasNoPhotos() {
        for (name in listOf("soundcloud", "youtube", "x", "instagram")) {
            val info = VideoSiteInfo.build(fixture(name))
            assertTrue(name, info.photos.isEmpty())
            assertTrue(name, info.videoItems.isEmpty())
            assertFalse(name, info.mixed)
        }
        // Bad places are skipped, and a picture link must be https.
        val r = JSONObject().put("video_items", org.json.JSONArray(listOf(
            JSONObject().put("position", 0), JSONObject().put("position", 2).put("thumbnail", "http://a.test/x.jpg").put("duration", 4.0),
            JSONObject().put("position", 2), JSONObject().put("position", 1).put("thumbnail", "https://a.test/y.jpg"),
        )))
        val items = VideoSiteInfo.videoItemsOf(r)
        assertEquals(listOf(1, 2), items.map { it.position })
        assertEquals("https://a.test/y.jpg", items[0].thumbnail)
        assertEquals(null, items[1].thumbnail)
        assertEquals(4.0, items[1].durationSec)
    }

    /** A JioSaavn song: two plain m4a files with no codec named (128 and 320 kbps). It is Audio only, the 320 one. */
    @Test fun aJioSaavnSongIsAudioAtItsBestBitrate() {
        fun f(kbps: Int) = JSONObject().put("format_id", "$kbps").put("url", "https://aac.saavncdn.com/$kbps.mp4")
            .put("ext", "m4a").put("abr", kbps).put("vcodec", "none").put("protocol", "https")
        val info = VideoSiteInfo.build(
            JSONObject().put("title", "Leja Re").put("id", "OQsEfQFVUXk").put("extractor_key", "JioSaavnSong").put("duration", 224)
                .put("formats", org.json.JSONArray(listOf(f(128), f(320)))),
        )
        assertTrue(info.options.isNotEmpty() && info.options.all { it.audioOnly })
        assertEquals("audio-320", info.options.first().id)
        assertEquals(null, VideoSiteInfo.pick(info, "1080p"))
        assertEquals("audio-320", VideoSiteInfo.pick(info, "audio")?.id)
    }

    @Test fun streamOnlySiteGivesAnAudioRowForTheStreamPath() {
        val info = VideoSiteInfo.build(fixture("soundcloud"))
        assertEquals(1, info.options.size)
        val o = info.options.single()
        assertEquals("audio-hls_aac_160k", o.id)
        assertEquals("hls", o.stream)
        assertTrue(o.audioOnly)
        assertEquals(4_800_000L, o.estBytes)
        assertEquals("Audio only · ~4.6 MB", VideoSiteInfo.line(o))
        val opts = VideoSiteInfo.addOptions(info, o, "https://soundcloud.com/forss/flickermood", null)
        assertEquals("https://soundcloud.com/", (opts["headers"] as Map<*, *>)["Referer"])
        assertTrue(opts["parts"] == null && opts["extractAudio"] == null)
    }

    @Test fun aJobFollowsTheKindTheReadHas() {
        val prefs = com.maglev.engine.share.QuickSharePrefs.AudioPrefs("best", "best", "variable")
        // Save as Video on a sound-only read (a SoundCloud track) saves the sound, as the card does.
        val (sound, row) = VideoJobs.kindFor(VideoSiteInfo.build(fixture("soundcloud")), "1080p", prefs, "1080p")
        assertTrue(sound != null && row == null)
        // A read with both kinds keeps what Save as says.
        val yt = VideoSiteInfo.build(fixture("youtube"))
        val (a1, v1) = VideoJobs.kindFor(yt, "720p", prefs, "1080p")
        assertTrue(a1 == null && v1?.height == 720)
        val (a2, v2) = VideoJobs.kindFor(yt, "audio", prefs, "1080p")
        assertTrue(a2 != null && v2 == null)
        // Save as Audio on a read with no sound Maglev can save takes the picture at the Video quality setting.
        val noSound = yt.copy(options = yt.options.filter { !it.audioOnly }, audioSources = emptyList())
        val (a3, v3) = VideoJobs.kindFor(noSound, "audio", prefs, "480p")
        assertTrue(a3 == null && v3?.height == 480)
    }

    @Test fun anMp3PlaylistIsNotAnAudioRow() {
        // Only AAC is copied into an .m4a; an MP3 playlist would be saved as something no player opens.
        val raw = JSONObject("""{"title":"x","formats":[{"format_id":"m","url":"https://s.test/m.m3u8","ext":"mp3","vcodec":"none","acodec":"mp3","abr":128,"protocol":"m3u8_native"}]}""")
        assertEquals(0, VideoSiteInfo.build(raw).options.size)
    }

    @Test fun plainFilesWinOverPlaylists() {
        val f = org.json.JSONArray(
            listOf(
                JSONObject("{\"format_id\":\"hls-a\",\"url\":\"https://s.test/a.m3u8\",\"ext\":\"m4a\",\"vcodec\":\"none\",\"acodec\":\"mp4a.40.2\",\"abr\":256,\"tbr\":256,\"protocol\":\"m3u8_native\"}"),
                JSONObject("{\"format_id\":\"a\",\"url\":\"https://s.test/a.m4a\",\"ext\":\"m4a\",\"vcodec\":\"none\",\"acodec\":\"mp4a.40.2\",\"abr\":128,\"tbr\":128,\"filesize\":1600000,\"protocol\":\"https\"}"),
                JSONObject("{\"format_id\":\"hls-720\",\"url\":\"https://s.test/720.m3u8\",\"ext\":\"mp4\",\"vcodec\":\"avc1.4D401F\",\"acodec\":\"mp4a.40.2\",\"height\":720,\"tbr\":3000,\"protocol\":\"m3u8_native\"}"),
                JSONObject("{\"format_id\":\"p360\",\"url\":\"https://s.test/360.mp4\",\"ext\":\"mp4\",\"vcodec\":\"avc1.4D401E\",\"acodec\":\"mp4a.40.2\",\"height\":360,\"tbr\":500,\"filesize\":6000000,\"protocol\":\"https\"}"),
            ),
        )
        val info = VideoSiteInfo.build(JSONObject().put("title", "mixed").put("duration", 100).put("formats", f))
        assertEquals("p360,audio-a", info.options.joinToString(",") { it.id })
        assertTrue(info.options.all { it.stream == null })
    }

    @Test fun streamVariantChoiceMatchesTheApp() {
        fun v(id: String, h: Int?, bw: Int, codecs: String, audio: String) = mapOf("id" to id, "height" to h, "bandwidth" to bw, "codecs" to codecs, "audio" to audio)
        val master = mapOf(
            "kind" to "hls",
            "variants" to listOf(v("v1", 1080, 3000000, "avc1.640028,mp4a.40.2", "separate"), v("v2", 720, 1500000, "avc1.64001f,mp4a.40.2", "muxed"), v("v3", null, 128000, "mp4a.40.2", "muxed")),
            "audio_tracks" to listOf(mapOf("id" to "a0")),
        )
        assertEquals("v2", VideoStreams.selection(master, 720, false)?.get("variantId"))
        assertEquals("v1", VideoStreams.selection(master, 1440, false)?.get("variantId"))
        assertEquals("v2", VideoStreams.selection(master, 480, false)?.get("variantId"))
        assertEquals("v3", VideoStreams.selection(master, null, true)?.get("variantId"))
        assertEquals("a0", VideoStreams.selection(master, 1080, false)?.get("audioId"))
        val media = mapOf("kind" to "hls", "variants" to listOf(v("v0", null, 0, "", "muxed")))
        assertEquals("v0", VideoStreams.selection(media, null, true)?.get("variantId"))
        assertEquals("v0", VideoStreams.selection(media, 720, false)?.get("variantId"))
        assertEquals(null, VideoStreams.selection(mapOf("kind" to "hls", "variants" to emptyList<Any>()), null, true))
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
