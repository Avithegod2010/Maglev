package com.maglev.engine.storage

import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AdtsAacTest {
    private fun frame(payload: ByteArray = byteArrayOf(1, 2, 3), crc: Boolean = false, rate: Int = 4, profile: Int = 1, blocks: Int = 0): ByteArray {
        val header = if (crc) 9 else 7
        val length = header + payload.size
        return byteArrayOf(0xff.toByte(), (if (crc) 0xf0 else 0xf1).toByte(), ((profile shl 6) or (rate shl 2)).toByte(),
            (0x80 or (length shr 11)).toByte(), (length shr 3).toByte(), (((length and 7) shl 5) or 0x1f).toByte(),
            (0xfc or blocks).toByte()) + (if (crc) byteArrayOf(0x12, 0x34) else byteArrayOf()) + payload
    }
    private fun parse(bytes: ByteArray, expected: AdtsAac.Config? = null) = AdtsAac.parse(ByteBuffer.wrap(bytes), bytes.size, expected)
    private fun fails(bytes: ByteArray, expected: AdtsAac.Config? = null) {
        try { parse(bytes, expected); throw AssertionError("invalid ADTS was accepted") } catch (_: StreamMuxer.MuxException) {}
    }

    @Test fun splitsAll31FramesAndStripsTransportHeaders() {
        val plain = frame()
        val bytes = ByteArray(plain.size * 31) { plain[it % plain.size] }
        val batch = parse(bytes)!!
        assertEquals(31, batch.frames.size)
        assertEquals(44100, batch.config.sampleRate)
        assertEquals(2, batch.config.channelCount)
        assertArrayEquals(byteArrayOf(0x12, 0x10), batch.config.audioSpecificConfig())
        batch.frames.forEach { assertArrayEquals(byteArrayOf(1, 2, 3), bytes.copyOfRange(it.offset, it.offset + it.size)) }
    }

    @Test fun consumesBothCrcBytesButKeepsTheEntireRawPayload() {
        val bytes = frame(crc = true) + frame()
        val batch = parse(bytes)!!
        assertEquals(listOf(AdtsAac.Frame(9, 3), AdtsAac.Frame(19, 3)), batch.frames)
    }

    @Test fun nativeRawAacIsUnchangedButRecognizedAdtsIsSticky() {
        val raw = byteArrayOf(0x21, 0x10, 3)
        assertNull(parse(raw))
        fails(raw, parse(frame())!!.config)
    }

    @Test fun malformedOrUnsupportedFramesFailBeforeAnyBatchIsWritten() {
        fails(frame().dropLast(1).toByteArray())
        fails(frame() + byteArrayOf(0xff.toByte()))
        fails(frame(crc = true).copyOf(8))
        fails(frame(rate = 15))
        fails(frame(profile = 0))
        fails(frame(blocks = 1))
        fails(frame() + frame(rate = 3))
        fails(frame(payload = byteArrayOf()))
        fails(frame().also { it[1] = 0xf7.toByte() })
        fails(frame().also { it[3] = 0 }) // channel configuration zero needs unsupported PCE parsing
    }

    @Test fun boundedBatchRejectsExcessiveFrames() {
        val one = frame()
        fails(ByteArray(one.size * 4097) { one[it % one.size] })
    }

    @Test fun earlyGroupedPacketIntervalDoesNotOverlapPreviousFrames() {
        val clock = AdtsAac.Clock(44100)
        val first = clock.timestamps(100_000, 31)
        val early = clock.timestamps(100_000 + 28804L * 1_000_000 / 44100, 31)
        assertEquals(100_000L, first[0])
        assertTrue(early[0] > first.last())
        assertEquals(100_000L + 31L * 1024 * 1_000_000 / 44100, early[0])
        assertEquals(100_000L + 62L * 1024 * 1_000_000 / 44100, clock.endUs)
    }

    @Test fun rationalClockHasNoAccumulatedRoundingDriftAndPreservesGaps() {
        val clock = AdtsAac.Clock(44100)
        var count = 0L
        repeat(909) {
            val source = 250_000L + count * 1024 * 1_000_000 / 44100
            val times = clock.timestamps(source, 31)
            assertEquals(source, times.first())
            count += 31
        }
        assertEquals(250_000L + count * 1024 * 1_000_000 / 44100, clock.endUs)
        val gap = clock.endUs + 400_000
        assertEquals(gap, clock.timestamps(gap, 1).single())
        assertEquals(gap + 1024L * 1_000_000 / 44100, clock.endUs)
    }
}
