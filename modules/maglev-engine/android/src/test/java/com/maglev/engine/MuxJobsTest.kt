package com.maglev.engine

import com.maglev.engine.storage.StreamMuxer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** runPendingMuxes: which downloads get a join (MuxTracker) and what a join does (MuxRunner). */
class MuxJobsTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun dl(id: String, state: String = "verifying", mux: Boolean = true, folder: String = "/f", name: String = "a.mp4", extractAudio: Boolean = false) =
        mapOf<String, Any?>("id" to id, "state" to state, "mux_needed" to mux, "extract_audio" to extractAudio, "folder" to folder, "name" to name)

    // ---- MuxTracker -----------------------------------------------------------------------------------------

    @Test fun nothingPendingGivesNoJobs() {
        val t = MuxTracker()
        assertTrue(t.claim(emptyList()).isEmpty())
        assertTrue(t.claim(listOf(dl("a", state = "downloading", mux = false), dl("b", state = "finished", mux = false))).isEmpty())
        // verifying without mux_needed is an ordinary download being checked
        assertTrue(t.claim(listOf(dl("c", mux = false))).isEmpty())
    }

    @Test fun onePendingGivesOneJobWithItsFiles() {
        val jobs = MuxTracker().claim(listOf(dl("a", folder = "/dl", name = "clip 720p.mp4")))
        assertEquals(1, jobs.size)
        assertEquals("a", jobs[0].id)
        assertEquals(File("/dl", "clip 720p.mp4.video.part"), jobs[0].video)
        assertEquals(File("/dl", "clip 720p.mp4.audio.part"), jobs[0].audio)
        assertEquals(File("/dl", "clip 720p.mp4"), jobs[0].output)
    }

    // ---- MP4 rewrap of a single MPEG-TS stream -------------------------------------------------------------

    @Test fun aRewrapIsClaimedFromItsFlagAndReadsTheOneDownloadedFile() {
        val row = dl("r", folder = "/dl", name = "clip.mp4") + ("remux_to_mp4" to true)
        val tracker = MuxTracker()
        val job = tracker.claim(listOf(row)).single()
        assertTrue(job.remux)
        assertEquals(File("/dl", "clip.mp4.part"), job.source)
        assertEquals(File("/dl", "clip.mp4"), job.output)
        assertTrue(tracker.claim(listOf(row)).isEmpty())
        // A join, and a download saved before the flag existed, are not rewraps.
        assertFalse(MuxTracker().claim(listOf(dl("j"))).single().remux)
        // An audio save is never a rewrap, whatever the row says.
        assertFalse(MuxTracker().claim(listOf(dl("e", extractAudio = true) + ("remux_to_mp4" to true))).single().remux)
    }

    @Test fun aRewrapWritesTheMp4FromTheOneFileOnly() {
        val j = MuxJob("r", tmp.newFolder().path, "clip.mp4", remux = true)
        j.source.writeText("ts bytes")
        val told = Told()
        val r = MuxRunner.run(j, { _, _, _ -> throw AssertionError("no join") }, told::finish,
            extract = { _, _ -> throw AssertionError("no sound copy") },
            remux = { src, out ->
                assertEquals(j.source, src)
                out.writeText("mp4")
            })
        assertEquals(MuxOutcome.JOINED, r)
        assertEquals(listOf(Triple("r", true, "")), told.calls)
    }

    @Test fun aFailedRewrapIsReportedSoRustKeepsTheTsAndNothingIsLeftUnderTheMp4Name() {
        val j = MuxJob("r", tmp.newFolder().path, "clip.mp4", remux = true)
        j.source.writeText("ts bytes")
        val told = Told()
        val r = MuxRunner.run(j, { _, _, _ -> }, told::finish, remux = { _, _ -> throw StreamMuxer.MuxException(StreamMuxer.CANT_JOIN) })
        assertEquals(MuxOutcome.FAILED_REPORTED, r)
        assertEquals(Triple("r", false, StreamMuxer.CANT_JOIN), told.calls.single())
        assertTrue(j.source.isFile)
        assertFalse(j.output.exists())
        // Anything the platform threw goes the same way: a failure report, never an exception out of the runner.
        val again = Told()
        assertEquals(MuxOutcome.FAILED_REPORTED, MuxRunner.run(j, { _, _, _ -> }, again::finish, remux = { _, _ -> throw IllegalArgumentException("muxer") }))
        assertEquals(false, again.calls.single().second)
    }

    @Test fun aRewrapFinishedBeforeTheAppDiedIsReportedWithoutRewrappingAgain() {
        val j = MuxJob("r", tmp.newFolder().path, "clip.mp4", remux = true)
        j.source.writeText("ts bytes")
        j.output.writeText("mp4 from before")
        val told = Told()
        assertEquals(MuxOutcome.JOINED, MuxRunner.run(j, { _, _, _ -> }, told::finish, remux = { _, _ -> throw AssertionError("rewrapped twice") }))
        assertEquals("mp4 from before", j.output.readText())
    }

    @Test fun aWaitIsHandedOutOnceNotOnEveryPoll() {
        val t = MuxTracker()
        assertEquals(1, t.claim(listOf(dl("a"))).size)
        assertTrue(t.claim(listOf(dl("a"))).isEmpty())
        assertTrue(t.claim(listOf(dl("a"))).isEmpty())
    }

    @Test fun retryAfterAFailureJoinsAgain() {
        val t = MuxTracker()
        assertEquals(1, t.claim(listOf(dl("a"))).size)
        // MUX_FAILED: the download is in error, so it leaves the waiting set and the id is forgotten
        assertTrue(t.claim(listOf(dl("a", state = "error", mux = false))).isEmpty())
        // Retry makes it verifying again
        assertEquals(1, t.claim(listOf(dl("a"))).size)
    }

    @Test fun releaseLetsTheNextPollRetryAnUnreportedJoin() {
        val t = MuxTracker()
        val job = t.claim(listOf(dl("a"))).single()
        assertTrue(t.claim(listOf(dl("a"))).isEmpty())
        t.release(job.id)
        assertEquals(1, t.claim(listOf(dl("a"))).size)
    }

    @Test fun aNewProcessStartsTheWaitAgain() {
        // After a restart the tracker is empty and the saved download is still waiting.
        assertEquals(1, MuxTracker().claim(listOf(dl("a"))).size)
        assertEquals(1, MuxTracker().claim(listOf(dl("a"))).size)
    }

    @Test fun twoWaitsAreIndependentAndEntriesWithoutFolderOrNameAreSkipped() {
        val t = MuxTracker()
        val jobs = t.claim(listOf(dl("a"), dl("b"), mapOf("id" to "c", "state" to "verifying", "mux_needed" to true)))
        assertEquals(listOf("a", "b"), jobs.map { it.id })
    }

    // ---- MuxRunner ------------------------------------------------------------------------------------------

    private class Told {
        val calls = ArrayList<Triple<String, Boolean, String>>()
        var accept = true
        fun finish(id: String, ok: Boolean, msg: String): Boolean {
            calls.add(Triple(id, ok, msg))
            return accept
        }
    }

    private fun job(withParts: Boolean = true): MuxJob {
        val dir = tmp.newFolder()
        val j = MuxJob("a", dir.path, "clip.mp4")
        if (withParts) {
            j.video.writeText("v")
            j.audio.writeText("a")
        }
        return j
    }

    private val writeOutput: (File, File, File) -> Unit = { _, _, o -> o.writeText("joined") }

    @Test fun successWritesTheOutputAndReportsOk() {
        val j = job()
        val told = Told()
        val r = MuxRunner.run(j, writeOutput, told::finish)
        assertEquals(MuxOutcome.JOINED, r)
        assertEquals(listOf(Triple("a", true, "")), told.calls)
        assertTrue(j.output.isFile)
    }

    @Test fun aMuxFailureIsReportedWithItsMessageAndLeavesThePartsForRetry() {
        val j = job()
        val told = Told()
        val r = MuxRunner.run(j, { _, _, _ -> throw StreamMuxer.MuxException("The video part has no video track") }, told::finish)
        assertEquals(MuxOutcome.FAILED_REPORTED, r)
        assertEquals(listOf(Triple("a", false, "The video part has no video track")), told.calls)
        assertTrue(j.video.isFile && j.audio.isFile) // Rust keeps the parts (Effect::KeepPart); Retry joins again
        assertFalse(j.output.exists())
    }

    @Test fun anUnexpectedErrorIsReportedInPlainWordsWithoutDetails() {
        val j = job()
        val told = Told()
        MuxRunner.run(j, { _, _, _ -> throw IllegalStateException("secret path /x/y") }, told::finish)
        assertEquals(Triple("a", false, "Couldn't join the video and audio. Try again."), told.calls.single())
    }

    @Test fun anUnexpectedErrorWhileTakingTheSoundIsAlsoInPlainWords() {
        val dir = tmp.newFolder()
        val j = MuxJob("e", dir.path, "clip.m4a", extractAudio = true)
        j.source.writeText("mp4bytes")
        val told = Told()
        MuxRunner.run(j, { _, _, _ -> }, told::finish, extract = { _, _ -> throw java.io.IOException("/storage/x") })
        assertEquals(Triple("e", false, "Couldn't take the sound from this video. Try again."), told.calls.single())
    }

    @Test fun aMissingPartFailsWithoutStartingTheMuxer() {
        for (missing in listOf("video", "audio", "both")) {
            val j = job()
            if (missing != "audio") j.video.delete()
            if (missing != "video") j.audio.delete()
            var muxed = false
            val told = Told()
            val r = MuxRunner.run(j, { _, _, _ -> muxed = true }, told::finish)
            assertEquals(missing, MuxOutcome.FAILED_REPORTED, r)
            assertFalse(missing, muxed)
            assertEquals(false, told.calls.single().second)
            assertEquals("A downloaded part is missing", told.calls.single().third)
        }
    }

    @Test fun restartAfterAJoinThatRustNeverHeardAboutReportsItAsJoined() {
        // The app died after the muxer renamed its temp file and before nativeFinishMux. The output is there,
        // the parts are still there, and the muxer would refuse with "already exists" on every retry.
        val j = job()
        j.output.writeText("joined earlier")
        var muxed = false
        val told = Told()
        val r = MuxRunner.run(j, { _, _, _ -> muxed = true }, told::finish)
        assertEquals(MuxOutcome.JOINED, r)
        assertFalse("must not mux over the finished file", muxed)
        assertEquals(listOf(Triple("a", true, "")), told.calls)
        assertEquals("joined earlier", j.output.readText())
    }

    @Test fun anEmptyLeftoverOutputIsReplacedByANewJoin() {
        val j = job()
        j.output.writeText("")
        val told = Told()
        assertEquals(MuxOutcome.JOINED, MuxRunner.run(j, writeOutput, told::finish))
        assertEquals("joined", j.output.readText())
    }

    @Test fun ifRustCannotBeToldTheFileThisRunMadeIsRemoved() {
        val j = job()
        val told = Told().also { it.accept = false }
        val r = MuxRunner.run(j, writeOutput, told::finish)
        assertEquals(MuxOutcome.NOT_REPORTED, r)
        assertFalse(j.output.exists())
        assertTrue(j.video.isFile && j.audio.isFile)
    }

    @Test fun ifRustCannotBeToldAFileFromBeforeTheRestartIsKept() {
        val j = job()
        j.output.writeText("joined earlier")
        val told = Told().also { it.accept = false }
        assertEquals(MuxOutcome.NOT_REPORTED, MuxRunner.run(j, writeOutput, told::finish))
        assertTrue(j.output.isFile)
    }

    @Test fun runningTheSameJobTwiceAfterASuccessIsIdempotent() {
        val j = job()
        val told = Told()
        assertEquals(MuxOutcome.JOINED, MuxRunner.run(j, writeOutput, told::finish))
        assertEquals(MuxOutcome.JOINED, MuxRunner.run(j, { _, _, _ -> throw AssertionError("muxed twice") }, told::finish))
        assertEquals(2, told.calls.size)
    }

    // ---- extractAudio jobs ----------------------------------------------------------------------------------

    @Test fun extractAudioClaimSetsFlagAndSourcePart() {
        val jobs = MuxTracker().claim(listOf(dl("e", folder = "/dl", name = "clip.m4a", extractAudio = true)))
        assertEquals(1, jobs.size)
        assertTrue(jobs[0].extractAudio)
        assertEquals(File("/dl", "clip.m4a.part"), jobs[0].source)
        assertEquals(File("/dl", "clip.m4a"), jobs[0].output)
    }

    @Test fun extractAudioWritesOutputAndReportsOk() {
        val dir = tmp.newFolder()
        val j = MuxJob("e", dir.path, "clip.m4a", extractAudio = true)
        j.source.writeText("mp4bytes")
        val told = Told()
        val r = MuxRunner.run(j, { _, _, _ -> throw AssertionError("mux must not run") }, told::finish, extract = { _, o -> o.writeText("m4abytes") })
        assertEquals(MuxOutcome.JOINED, r)
        assertEquals(listOf(Triple("e", true, "")), told.calls)
        assertEquals("m4abytes", j.output.readText())
    }

    @Test fun extractAudioMissingPartFailsWithoutStartingExtractor() {
        val dir = tmp.newFolder()
        val j = MuxJob("e", dir.path, "clip.m4a", extractAudio = true)
        var ran = false
        val told = Told()
        val r = MuxRunner.run(j, { _, _, _ -> }, told::finish, extract = { _, _ -> ran = true })
        assertEquals(MuxOutcome.FAILED_REPORTED, r)
        assertFalse(ran)
        assertEquals(Triple("e", false, "A downloaded part is missing"), told.calls.single())
    }

    @Test fun extractAudioFailureKeepsSourcePartForRetryAndRestartReusesFinishedOutput() {
        val dir = tmp.newFolder()
        val j = MuxJob("e", dir.path, "clip.m4a", extractAudio = true)
        j.source.writeText("mp4bytes")
        val told = Told()
        val failRes = MuxRunner.run(j, { _, _, _ -> }, told::finish, extract = { _, _ -> throw StreamMuxer.MuxException("This video has no sound track") })
        assertEquals(MuxOutcome.FAILED_REPORTED, failRes)
        assertTrue(j.source.isFile)
        assertFalse(j.output.exists())

        // Simulate restart after output was written before Rust heard about it.
        j.output.writeText("extracted earlier")
        var ran = false
        val okRes = MuxRunner.run(j, { _, _, _ -> }, told::finish, extract = { _, _ -> ran = true })
        assertEquals(MuxOutcome.JOINED, okRes)
        assertFalse(ran)
    }
}
