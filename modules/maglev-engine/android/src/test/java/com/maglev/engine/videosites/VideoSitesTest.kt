package com.maglev.engine.videosites

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoSitesTest {
    @Test fun unsupportedSite() =
        assertEquals(VideoSites.NOT_SUPPORTED, VideoSites.classify("ERROR: Unsupported URL: https://a.test/x").code)

    @Test fun loginNeeded() {
        assertEquals(VideoSites.NEEDS_LOGIN, VideoSites.classify("ERROR: Sign in to confirm you are not a bot").code)
        assertEquals(VideoSites.NEEDS_LOGIN, VideoSites.classify("rate-limit reached or login required").code)
    }

    @Test fun anythingElseFails() {
        assertEquals(VideoSites.FAILED, VideoSites.classify("HTTP Error 500").code)
        assertEquals(VideoSites.FAILED, VideoSites.classify(null).code)
    }

    @Test fun trimKeepsOnlyWhatTheAppNeeds() {
        val raw = JSONObject(
            """{"title":"T","thumbnail":null,"duration":5,"uploader":"x","description":"long text",
               "formats":[{"format_id":"1","url":"https://a.test/1","ext":"mp4","fragments":[1,2],"height":720}]}""",
        )
        val out = VideoSites.trim(raw)
        assertEquals("T", out.getString("title"))
        assertFalse(out.has("thumbnail"))
        assertEquals("x", out.getString("uploader"))
        assertFalse(out.has("description"))
        val f = out.getJSONArray("formats").getJSONObject(0)
        assertEquals(720, f.getInt("height"))
        assertFalse(f.has("fragments"))
    }

    @Test fun aPlaylistResultGivesItsFirstEntry() {
        val raw = JSONObject("""{"_type":"playlist","entries":[{"title":"A","formats":[{"format_id":"x","url":"u"}]}]}""")
        val out = VideoSites.trim(raw)
        assertEquals("A", out.getString("title"))
        assertTrue(out.getJSONArray("formats").length() == 1)
    }

    /** The host list is shared with TypeScript, so every pattern must also be valid Java regex. */
    @Test fun everyHostPatternReadsInJava() {
        val text = java.io.File("../../../constants/videoHosts.json").readText()
        val list = VideoHosts.parse(text)
        assertEquals(JSONObject(text).getJSONArray("hosts").length(), list.size)
        fun page(u: String) = VideoHosts.videoPage(list, u)?.name
        assertEquals("YouTube", page("https://m.youtube.com/watch?v=dQw4w9WgXcQ"))
        assertEquals(null, page("https://www.youtube.com/@channel"))
        assertEquals("Twitch", page("https://clips.twitch.tv/SomeClipSlug"))
        assertEquals(null, page("https://www.twitch.tv/somechannel"))
        assertEquals("Facebook", page("https://www.facebook.com/share/v/1AbCdEf/"))
        assertEquals(null, page("https://www.linkedin.com/feed/"))
        assertEquals("LinkedIn", page("https://www.linkedin.com/posts/someone_activity-123"))
        assertEquals("dQw4w9WgXcQ", VideoHosts.youTubeId("https://youtu.be/dQw4w9WgXcQ?t=3"))
        assertTrue(VideoHosts.isYouTubePlaylist("https://www.youtube.com/playlist?list=PL123"))
        assertFalse(VideoHosts.isYouTubePlaylist("https://www.youtube.com/playlist?list=RDabc"))
    }

    @Test fun streamOnlyLockedLiveAndUpcomingAreTheirOwnErrors() {
        fun fmts(vararg p: Pair<String, Boolean>) = JSONObject().put(
            "formats", org.json.JSONArray(p.map { JSONObject().put("protocol", it.first).put("has_drm", it.second) }),
        )
        assertEquals(VideoSites.STREAM_ONLY, VideoSites.checkReadable(fmts("m3u8_native" to false, "http_dash_segments" to false))?.code)
        // Playlists the stream path can save (SoundCloud's AAC) make a readable page; picture-only, Opus and locked ones don't.
        fun stream(vcodec: String, acodec: String, drm: Boolean = false) = JSONObject()
            .put("protocol", "m3u8_native").put("url", "https://s.test/a.m3u8").put("vcodec", vcodec).put("acodec", acodec).put("has_drm", drm)
        fun read(vararg f: JSONObject) = JSONObject().put("formats", org.json.JSONArray(f.toList()))
        assertEquals(null, VideoSites.checkReadable(read(stream("none", "mp4a.40.2"))))
        assertEquals(VideoSites.STREAM_ONLY, VideoSites.checkReadable(read(stream("avc1.4D401F", "none")))?.code)
        assertEquals(VideoSites.STREAM_ONLY, VideoSites.checkReadable(read(stream("none", "opus")))?.code)
        assertEquals(VideoSites.PROTECTED, VideoSites.checkReadable(read(stream("none", "mp4a.40.2", drm = true)))?.code)
        assertEquals(VideoSites.PROTECTED, VideoSites.checkReadable(fmts("https" to true, "m3u8_native" to true))?.code)
        assertEquals(null, VideoSites.checkReadable(fmts("https" to false, "m3u8_native" to false)))
        assertEquals(VideoSites.LIVE, VideoSites.checkReadable(JSONObject().put("is_live", true))?.code)
        assertEquals(VideoSites.UPCOMING, VideoSites.checkReadable(JSONObject().put("live_status", "is_upcoming"))?.code)
        // A private video is unavailable, not a sign-in.
        assertEquals(VideoSites.VIDEO_UNAVAILABLE, VideoSites.classify("ERROR: Private video. Sign in if you've been granted access").code)
    }
}
