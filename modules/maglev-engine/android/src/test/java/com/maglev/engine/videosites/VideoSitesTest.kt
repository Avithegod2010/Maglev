package com.maglev.engine.videosites

import com.maglev.engine.videosites.signin.Cookie
import com.maglev.engine.videosites.signin.SignInSites
import com.maglev.engine.videosites.signin.SignInSource
import com.maglev.engine.videosites.signin.SignInStore
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoSitesTest {
    @Test fun aBrowserCookiesFileIndexesItsDottedDomains() {
        val tab = "\t"
        val text = "# Netscape HTTP Cookie File\n" +
            ".youtube.com${tab}TRUE${tab}/${tab}TRUE${tab}0${tab}SID${tab}x\n" +
            "#HttpOnly_.google.com${tab}TRUE${tab}/${tab}TRUE${tab}0${tab}HSID${tab}y\n" +
            "example.org${tab}FALSE${tab}/${tab}FALSE${tab}0${tab}a${tab}b\n"
        val sites = SignInStore.parseNetscape(text, 0).cookies.mapNotNull { SignInSites.siteOf(it.domain) }.distinct().sorted()
        assertEquals(listOf("example.org", "google.com", "youtube.com"), sites)
        assertEquals("youtube.com", SignInSites.siteOf(".youtube.com"))
    }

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
        assertEquals("JioSaavn", page("https://www.jiosaavn.com/song/leja-re/OQsEfQFVUXk"))
        assertEquals("JioSaavn", page("https://www.saavn.com/s/song/hindi/Saathiya/O-Humdum-Suniyo-Re/KAMiazoCblU"))
        assertEquals(null, page("https://www.jiosaavn.com/"))
        assertEquals("Snapchat", page("https://www.snapchat.com/spotlight/W7_EDlXWTBiXAEEniNoMPw"))
        assertEquals("Snapchat", page("https://www.snapchat.com/t/AbCd1234"))
        assertEquals("Snapchat", page("https://story.snapchat.com/p/some-story"))
        assertEquals(null, page("https://www.snapchat.com/"))
    }

    @Test fun jioSaavnAlbumsAndListsArePlaylists() {
        for (u in listOf(
            "https://www.jiosaavn.com/album/96/buIOjYZDrNA_",
            "https://www.jiosaavn.com/s/playlist/2279fbe391defa793ad7076929a2f5c9/mood-english/LlJ8ZWT1ibN5084vKHRj2Q__",
            "https://www.jiosaavn.com/featured/taaza-tunes/Me5RridRfDk_",
            "https://www.jiosaavn.com/artist/krsna-songs/rYLBEve2z3U_",
        )) {
            assertTrue(u, VideoHosts.isJioSaavnList(u))
            assertTrue(u, VideoHosts.isPlaylist(u))
        }
        assertFalse(VideoHosts.isPlaylist("https://www.jiosaavn.com/song/leja-re/OQsEfQFVUXk"))
        assertFalse(VideoHosts.isPlaylist("https://evil.test/album/a/b"))
        assertTrue(VideoHosts.isPlaylist("https://www.youtube.com/playlist?list=PL123"))
    }

    @Test fun aListEntryLosesYtDlpsOwnFragment() {
        val raw = JSONObject().put("id", "L1").put("entries", org.json.JSONArray(listOf(
            JSONObject().put("id", "OQsEfQFVUXk").put("title", "Leja Re")
                .put("url", "https://www.jiosaavn.com/song/leja-re/OQsEfQFVUXk#__youtubedl_smuggle=%7B%22id%22%3A%22x%22%7D"),
        )))
        val row = VideoSites.trimPlaylist(raw).getJSONArray("entries").getJSONObject(0)
        assertEquals("https://www.jiosaavn.com/song/leja-re/OQsEfQFVUXk", row.getString("url"))
        assertEquals("https://a.test/x#top", VideoSites.plainEntryUrl("https://a.test/x#top"))
    }

    @Test fun snapchatLinksAreSortedBeforeAnyRead() {
        assertEquals("https://www.snapchat.com/spotlight/W7_abc", VideoHosts.snapchatSpotlight("https://www.snapchat.com/spotlight/W7_abc"))
        assertEquals("https://www.snapchat.com/spotlight/W7_abc", VideoHosts.snapchatSpotlight("https://www.snapchat.com/@someone/spotlight/W7_abc?share_id=1"))
        assertTrue(VideoHosts.isSnapchatShort("https://snapchat.com/t/AbCd1234"))
        assertFalse(VideoHosts.isSnapchatStory("https://snapchat.com/t/AbCd1234"))
        assertTrue(VideoHosts.isSnapchatStory("https://story.snapchat.com/p/some-story"))
        assertTrue(VideoHosts.isSnapchatStory("https://www.snapchat.com/add/someone"))
        assertTrue(VideoHosts.isSnapchatStory("https://www.snapchat.com/@someone"))
        assertFalse(VideoHosts.isSnapchatStory("https://www.snapchat.com/spotlight/W7_abc"))
        assertFalse(VideoHosts.isSnapchat("https://notsnapchat.com/spotlight/x"))
    }

    @Test fun aBrokenSnapchatReaderSaysSoPlainly() {
        for (code in listOf(VideoSites.FAILED, VideoSites.NOT_SUPPORTED, VideoSites.NO_VIDEO, VideoSites.OUTDATED)) {
            assertEquals(code, VideoSites.SNAPCHAT_DOWN, VideoSites.snapchatError(VideoSites.VideoSitesException(code, "x")).code)
        }
        for (code in listOf(VideoSites.VIDEO_UNAVAILABLE, VideoSites.CANCELLED, VideoSites.READ_TIMEOUT, VideoSites.SNAPCHAT_STORY)) {
            assertEquals(code, VideoSites.snapchatError(VideoSites.VideoSitesException(code, "x")).code)
        }
    }

    private fun thumbs(vararg w: Int) = org.json.JSONArray(w.map { JSONObject().put("url", "https://scontent.cdninstagram.com/v/p$it.jpg").put("width", it).put("height", it) })

    @Test fun anInstagramCarouselKeepsItsPhotosByPlace() {
        val video = JSONObject().put("id", "v").put("title", "Video by someone")
            .put("formats", org.json.JSONArray(listOf(JSONObject().put("url", "https://scontent.cdninstagram.com/v/a.mp4").put("protocol", "https"))))
        val photo = { JSONObject().put("id", "p").put("title", "Video by someone").put("formats", org.json.JSONArray()).put("thumbnails", thumbs(150, 640, 1080)) }
        val raw = JSONObject().put("_type", "playlist").put("title", "Post by someone").put("extractor_key", "Instagram")
            .put("entries", org.json.JSONArray(listOf(video, photo(), photo())))
        val out = VideoSites.trim(raw)
        val images = out.getJSONArray("images")
        assertEquals(listOf(2, 3), (0 until images.length()).map { images.getJSONObject(it).getInt("position") })
        assertEquals(1, out.getInt("playlist_count"))
        assertEquals(1, out.getJSONArray("formats").length())
        val info = VideoSiteInfo.build(out)
        assertEquals(listOf(2, 3), info.photos.map { it.position })
        assertEquals(1080, info.photos[0].width)
        assertTrue(info.photos[0].url.endsWith("p1080.jpg"))
        assertTrue(info.photos[0].preview.endsWith("p150.jpg"))
        assertEquals("Post by someone 2.jpg", VideoSiteInfo.photoFileName(info.copy(title = "Post by someone"), info.photos[0]))
    }

    @Test fun aCarouselOfPhotosOnlyIsOnePostNotAPlaylist() {
        val photo = { JSONObject().put("title", "Video by someone").put("formats", org.json.JSONArray()).put("thumbnails", thumbs(640, 1080)) }
        val raw = JSONObject().put("_type", "playlist").put("title", "Post by someone").put("extractor_key", "Instagram")
            .put("entries", org.json.JSONArray(listOf(photo(), photo())))
        val out = VideoSites.trim(raw)
        assertFalse(out.optString("_type") == "playlist")
        assertEquals("Post by someone", out.getString("title"))
        assertEquals(0, out.getInt("playlist_count"))
        assertEquals(2, VideoSiteInfo.build(out).photos.size)
    }

    @Test fun onlyInstagramPostsHavePhotos() {
        val raw = JSONObject().put("extractor_key", "Twitter").put("formats", org.json.JSONArray()).put("thumbnails", thumbs(640))
        assertFalse(VideoSites.trim(raw).has("images"))
        val one = JSONObject().put("extractor_key", "Instagram").put("formats", org.json.JSONArray()).put("thumbnails", thumbs(320, 1080))
        assertEquals(1, VideoSites.trim(one).getJSONArray("images").getJSONObject(0).getInt("position"))
    }

    @Test fun aPhotoLinkCarriesItsPlace() {
        val post = "https://www.instagram.com/p/C1abc/"
        assertEquals(3, VideoHosts.photoPosition("$post?img_index=3"))
        assertEquals(null, VideoHosts.photoPosition(post))
        assertEquals(post, VideoHosts.postLink("$post?img_index=3"))
        assertEquals("$post?a=1&b=2", VideoHosts.postLink("$post?a=1&img_index=3&b=2"))
        assertEquals("$post?img_index=5", VideoHosts.photoLink("$post?img_index=2", 5))
        assertEquals(post, com.maglev.engine.share.QuickVideoFlow.photoPage(post, 1, 1))
        assertEquals("$post?img_index=1", com.maglev.engine.share.QuickVideoFlow.photoPage(post, 1, 3))
        assertTrue(VideoHosts.isInstagram("https://www.instagram.com/p/x/"))
        assertFalse(VideoHosts.isInstagram("https://instagram.com.evil.test/p/x/"))
    }

    @Test fun aReelIsNeverAPhotoEvenWithoutItsFormats() {
        // A reel: Video and Audio, and its cover is not a photo.
        val reel = JSONObject().put("extractor_key", "Instagram").put("duration", 12.5)
            .put("formats", org.json.JSONArray(listOf(JSONObject().put("url", "https://scontent.cdninstagram.com/v/a.mp4").put("protocol", "https"))))
            .put("thumbnails", thumbs(640, 1080))
        assertFalse(VideoSites.trim(reel).has("images"))
        // A reel whose formats didn't come still has its length: no photo from its cover, so the read ends on "no video".
        val bare = JSONObject().put("extractor_key", "Instagram").put("duration", 12.5).put("formats", org.json.JSONArray()).put("thumbnails", thumbs(1080))
        assertFalse(VideoSites.trim(bare).has("images"))
    }

    @Test fun aMixedCarouselSaysWhereItsVideosAreAndReadsOneByPlace() {
        fun video(id: String, d: Double) = JSONObject().put("id", id).put("duration", d).put("thumbnail", "https://scontent.cdninstagram.com/v/$id.jpg")
            .put("formats", org.json.JSONArray(listOf(JSONObject().put("url", "https://scontent.cdninstagram.com/v/$id.mp4").put("protocol", "https"))))
        val photo = { JSONObject().put("id", "p").put("formats", org.json.JSONArray()).put("thumbnails", thumbs(640, 1080)) }
        val raw = JSONObject().put("_type", "playlist").put("title", "Post by someone").put("extractor_key", "Instagram")
            .put("entries", org.json.JSONArray(listOf(photo(), video("v2", 8.0), photo(), video("v4", 20.0))))
        val out = VideoSites.trim(raw)
        val items = out.getJSONArray("video_items")
        assertEquals(listOf(2, 4), (0 until items.length()).map { items.getJSONObject(it).getInt("position") })
        assertEquals("v2", out.getString("id"))
        val info = VideoSiteInfo.build(out)
        assertTrue(info.mixed)
        assertEquals(listOf(1, 3), info.photos.map { it.position })
        assertEquals(listOf(2, 4), info.videoItems.map { it.position })
        assertEquals(20.0, info.videoItems[1].durationSec)
        // The video at a place (`img_index`): what a queue entry of All reads.
        assertEquals("v4", VideoSites.trim(raw, 4).getString("id"))
        // A place that holds a photo falls back to the first video.
        assertEquals("v2", VideoSites.trim(raw, 3).getString("id"))
        // A queue entry whose video has no formats on a later read fails instead of saving the first video.
        assertTrue(VideoSites.requestedVideoMissing(raw, 3))
        assertFalse(VideoSites.requestedVideoMissing(raw, 4))
        assertFalse(VideoSites.requestedVideoMissing(raw, null))
        assertFalse(VideoSites.requestedVideoMissing(JSONObject().put("entries", org.json.JSONArray(listOf(photo(), photo()))), 2))
        // A post of photos only, and a video alone, are not mixed.
        val photosOnly = JSONObject().put("_type", "playlist").put("extractor_key", "Instagram").put("entries", org.json.JSONArray(listOf(photo(), photo())))
        assertFalse(VideoSiteInfo.build(VideoSites.trim(photosOnly)).mixed)
        assertFalse(VideoSites.trim(photosOnly).has("video_items"))
        val videosOnly = JSONObject().put("_type", "playlist").put("extractor_key", "Instagram").put("entries", org.json.JSONArray(listOf(video("a", 3.0), video("b", 4.0))))
        assertFalse(VideoSites.trim(videosOnly).has("images"))
        assertFalse(VideoSiteInfo.build(VideoSites.trim(videosOnly)).mixed)
        assertEquals("best", com.maglev.engine.share.QuickVideoFlow.allQuality("2160p"))
        assertEquals("720p", com.maglev.engine.share.QuickVideoFlow.allQuality("720p"))
        assertEquals("best", com.maglev.engine.share.QuickVideoFlow.allQuality("ask"))
    }

    @Test fun photoSitesReadByTheirOwnRules() {
        // X's embed token, as JavaScript works it out: ((id / 1e15) * PI).toString(36) without zeros and dots.
        assertEquals("3uchycv2wqc", PhotoReader.xToken("1585341984679469056"))
        assertEquals("6dq1a2xwd93", PhotoReader.xToken("20"))
        assertEquals("a", PhotoReader.radix36(10.0))
        // A tweet with a photo and a video: the photo by its place, the video's place kept for All.
        val items = listOf(
            PhotoReader.Item(listOf(PhotoReader.Size("https://pbs.twimg.com/media/A?format=png&name=orig", 2000, 1000))),
            PhotoReader.Item(null, "https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/b.jpg", 12.0),
        )
        val out = PhotoReader.answer("X", "Post by @a", "https://x.com/a/status/1", items)!!
        val info = VideoSiteInfo.build(out)
        assertEquals(listOf(1), info.photos.map { it.position })
        assertEquals("png", info.photos[0].ext)
        assertEquals(listOf(2), info.videoItems.map { it.position })
        assertTrue(info.options.isEmpty())
        // Only videos: no photo answer at all (a video's picture is not a photo).
        assertEquals(null, PhotoReader.answer("X", "t", "https://x.com/a/status/1", listOf(PhotoReader.Item(null, "https://p/b.jpg", 3.0))))
        // A video read gets the tweet's photos only when there are photos and videos together.
        val video = JSONObject().put("formats", org.json.JSONArray(listOf(JSONObject().put("url", "https://v/a.mp4"))))
        assertTrue(PhotoReader.mixInto(JSONObject(video.toString()), out).has("images"))
        val photosOnly = PhotoReader.answer("X", "t", "u", items.take(1))
        assertFalse(PhotoReader.mixInto(JSONObject(video.toString()), photosOnly).has("images"))
        assertEquals("X", PhotoReader.siteOf("https://twitter.com/a/status/1"))
        // A Bluesky original names its file type in the fragment; a Tumblr video page is not a photo post; pin.it is Pinterest.
        assertEquals("png", VideoSiteInfo.photoExtOf("https://pds.example/xrpc/com.atproto.sync.getBlob?did=d&cid=c#format=png"))
        assertTrue(PhotoReader.isVideoPage("<meta property=\"og:type\" content=\"video.other\"><meta property=\"og:image\" content=\"https://a/b.jpg\">"))
        assertFalse(PhotoReader.isVideoPage("<meta property=\"og:type\" content=\"article\"><meta property=\"og:image\" content=\"https://a/b.jpg\">"))
        assertTrue(VideoHosts.isPinterest("https://pin.it/abc"))
        assertEquals(null, PhotoReader.siteOf("https://www.youtube.com/watch?v=x"))
        // The page's pictures: every og:image in order, unescaped, https only; Tumblr asked at its largest size.
        val html = """<meta property="og:image" content="https://64.media.tumblr.com/a/s640x960/b.jpg"><meta name="og:image" content='https://x.test/c.jpg?a=1&amp;b=2'><meta property="og:image" content="http://x.test/d.jpg">"""
        assertEquals(listOf("https://64.media.tumblr.com/a/s640x960/b.jpg", "https://x.test/c.jpg?a=1&b=2"), PhotoReader.ogImages(html))
        assertEquals("https://64.media.tumblr.com/a/s2048x3072/b.jpg", PhotoReader.biggestTumblr("https://64.media.tumblr.com/a/s640x960/b.jpg"))
        assertEquals("first line", PhotoReader.titleOf("first line https://t.co/x\nsecond", "f"))
    }

    @Test fun anXItemIsPlacedInItsPath() {
        val post = "https://x.com/a/status/123"
        assertEquals(3, VideoHosts.photoPosition("$post/photo/3"))
        assertEquals(2, VideoHosts.photoPosition("$post/video/2?s=20"))
        assertEquals("$post?s=20", VideoHosts.postLink("$post/video/2?s=20"))
        assertEquals("$post/photo/4?s=20", VideoHosts.photoLink("$post/photo/1?s=20", 4))
        assertEquals("$post/photo/1", com.maglev.engine.share.QuickVideoFlow.photoPage(post, 1, 2))
        assertEquals("png", VideoSiteInfo.photoExtOf("https://pbs.twimg.com/media/A?format=png&name=orig"))
    }

    @Test fun aPinterestPhotoPinKeepsItsSizes() {
        val pin = JSONObject().put("extractor_key", "Pinterest").put("formats", org.json.JSONArray()).put("thumbnails", thumbs(236, 736, 1200))
        assertEquals(1, VideoSites.trim(pin).getJSONArray("images").length())
        val videoPin = JSONObject(pin.toString()).put("duration", 9.0)
        assertFalse(VideoSites.trim(videoPin).has("images"))
        assertTrue(VideoHosts.isPinterest("https://in.pinterest.com/pin/1/"))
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

    // The classify table of specs/video-sites-cookies: what a read with or without your account says on stderr.

    private val ytAuth = listOf(
        Cookie(".youtube.com", "/", "LOGIN_INFO", "login-info-value", 0L, true, true),
        Cookie(".youtube.com", "/", "SAPISID", "sapisid-value-1234", 0L, true, false),
    )
    private val withYoutube = VideoSites.AccountUse("youtube.com", SignInSource.BROWSER, ytAuth)
    private val ageGate = "ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users. " +
        "Use --cookies-from-browser or --cookies for the authentication."
    private val rotatedWarning = "WARNING: [youtube] The provided YouTube account cookies are no longer valid. " +
        "They have likely been rotated in the browser as a security measure."

    @Test fun ageGateWithoutAccountNeedsLogin() {
        val e = VideoSites.classify(ageGate, null, "youtube.com")
        assertEquals(VideoSites.NEEDS_LOGIN, e.code)
        assertEquals("youtube.com", e.site)
    }

    @Test fun ageGateWithGoodAccountIsBlocked() {
        val e = VideoSites.classify(ageGate, withYoutube, "youtube.com")
        assertEquals(VideoSites.BLOCKED_WITH_SIGN_IN, e.code)
        assertFalse(e.stale)
    }

    @Test fun rotatedCookiesAreRefusedAndStale() {
        val e = VideoSites.classify("$rotatedWarning\n$ageGate", withYoutube, "youtube.com")
        assertEquals(VideoSites.SIGN_IN_REFUSED, e.code)
        assertTrue(e.stale)
    }

    @Test fun rotatedWarningWithUnrelatedErrorIsNotASignIn() {
        val e = VideoSites.classify("$rotatedWarning\nERROR: [youtube] x: Requested format is not available", withYoutube, "youtube.com")
        assertEquals(VideoSites.FAILED, e.code)
        assertTrue(e.stale)
    }

    @Test fun warningsNeverMakeASignIn() {
        val a = VideoSites.classify(
            "WARNING: [youtube] x: sign in may help\nERROR: unable to download video data: HTTP Error 403: Forbidden", withYoutube, "youtube.com",
        )
        assertEquals(VideoSites.FAILED, a.code)
        val b = VideoSites.classify("WARNING: some cookies were dropped\nERROR: Unable to connect to host", null, "example.com")
        assertEquals(VideoSites.FAILED, b.code)
    }

    @Test fun privateVideoWithCookiesHintOffersSignIn() {
        val e = VideoSites.classify(
            "ERROR: [youtube] x: Private video. Sign in if you've been granted access to this video. Use --cookies for the authentication.",
            null, "youtube.com",
        )
        assertEquals(VideoSites.NEEDS_LOGIN, e.code)
    }

    @Test fun removedVideoStaysUnavailable() {
        val e = VideoSites.classify("ERROR: [youtube] x: Video unavailable. This video has been removed by the uploader", null, "youtube.com")
        assertEquals(VideoSites.VIDEO_UNAVAILABLE, e.code)
    }

    @Test fun embeddedVideoAsksForTheEmbeddedSite() {
        val e = VideoSites.classify("ERROR: [generic] Unable to download webpage\n$ageGate", null, "blog.example")
        assertEquals(VideoSites.NEEDS_LOGIN, e.code)
        assertEquals("youtube.com", e.site)
    }

    @Test fun otherSiteNamesItsOwnSite() {
        val e = VideoSites.classify("ERROR: [instagram] x: This content requires login. Use --cookies for the authentication.", null, "instagram.com")
        assertEquals(VideoSites.NEEDS_LOGIN, e.code)
        assertEquals("instagram.com", e.site)
    }

    @Test fun membersOnlyWithAccountIsRefused() {
        val e = VideoSites.classify(
            "ERROR: [youtube] x: This video is only available to members. Join this channel to get access.", withYoutube, "youtube.com",
        )
        assertEquals(VideoSites.SIGN_IN_REFUSED, e.code)
    }

    @Test fun rateLimitIsItsOwnCode() {
        val msg = "ERROR: [youtube] x: This content isn't available, try again later. The current session has been rate-limited by YouTube for up to an hour."
        assertEquals(VideoSites.RATE_LIMITED, VideoSites.classify(msg, null, "youtube.com").code)
        assertEquals(VideoSites.RATE_LIMITED, VideoSites.classify(msg, withYoutube, "youtube.com").code)
    }

    @Test fun cookieValuesNeverSurviveTheScrub() {
        val e = VideoSites.classify("ERROR: Unable to connect: sapisid-value-1234", withYoutube, "youtube.com")
        assertFalse((e.message ?: "").contains("sapisid-value-1234"))
    }

    @Test fun aBatchTakesQuickLinksBeforeVideoPages() {
        val kinds = listOf("video", "torrent", "video", "file")
        assertEquals(1, BatchRules.nextIndex(List(4) { "waiting" }, kinds))
        assertEquals(3, BatchRules.nextIndex(listOf("waiting", "added", "waiting", "waiting"), kinds))
        assertEquals(0, BatchRules.nextIndex(listOf("waiting", "added", "waiting", "added"), kinds))
        assertEquals(2, BatchRules.nextIndex(listOf("added", "added", "adding", "waiting"), kinds))
        assertEquals(-1, BatchRules.nextIndex(listOf("added", "failed", "stopped", "removed"), kinds))
    }

    @Test fun aSiteStopOnlyStopsVideoPagesOnThatSite() {
        assertEquals("youtube.com", BatchRules.siteOf("https://youtu.be/abc"))
        assertEquals("example.org", BatchRules.siteOf("https://www.example.org/a"))
        assertTrue(BatchRules.stoppedBy("video", "youtube.com", "youtube.com"))
        assertFalse(BatchRules.stoppedBy("video", "vimeo.com", "youtube.com"))
        assertFalse(BatchRules.stoppedBy("torrent", "youtube.com", "youtube.com"))
        // A link that isn't a file on a stopped site (an embed page) fails with the stop's code instead of reading it.
        assertEquals("youtube.com", BatchRules.siteOf("https://www.youtube.com/embed/abc"))
        assertEquals(VideoSites.RATE_LIMITED, BatchRules.guessStoppedBy("youtube.com", VideoSites.RATE_LIMITED))
        assertNull(BatchRules.guessStoppedBy("youtube.com", ""))
        assertNull(BatchRules.guessStoppedBy("", VideoSites.RATE_LIMITED))
    }

    @Test fun batchCountsAndUndoTargets() {
        val c = BatchRules.counts(listOf("added", "added", "duplicate", "removed", "waiting", "adding", "no_space"))
        assertEquals(2, c["added"]); assertEquals(1, c["duplicate"]); assertEquals(2, c["waiting"]); assertEquals(1, c["noSpace"])
        assertTrue(BatchRules.undoRemoves("added", false))
        assertFalse(BatchRules.undoRemoves("added", true))
        assertFalse(BatchRules.undoRemoves("duplicate", false))
    }

    @Test fun batchLinkRules() {
        assertTrue(BatchRules.fitsKind("torrent", "magnet:?xt=urn:btih:abc"))
        assertFalse(BatchRules.fitsKind("file", "magnet:?xt=urn:btih:abc"))
        assertFalse(BatchRules.needsNetwork("torrent", "magnet:?xt=urn:btih:abc"))
        assertTrue(BatchRules.needsNetwork("torrent", "https://a.test/x.torrent"))
        assertEquals("q1:e3", BatchRules.mark("q1", "e3"))
        // Undo deletes a torrent's files only when the engine found none of them on disk at the add.
        assertTrue(BatchRules.torrentFilesOurs(mapOf("files_were_there" to false)))
        assertFalse(BatchRules.torrentFilesOurs(mapOf("files_were_there" to true)))
        assertFalse(BatchRules.torrentFilesOurs(mapOf("id" to "abc")))
        assertFalse(BatchRules.torrentFilesOurs(null))
        assertEquals(1080, BatchRules.heightOf("1080p"))
        assertEquals(null, BatchRules.heightOf("audio"))
        assertEquals("timeout", BatchRules.resultFor("METADATA_TIMEOUT"))
    }
}
