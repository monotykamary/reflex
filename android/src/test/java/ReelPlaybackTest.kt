package dev.reflex.phone.ui

import androidx.media3.common.C
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.*
import org.junit.Test

class ReelPlaybackTest {
    @Test fun onlyVideoStartsAutomatically() {
        val video = ReelPlayback(video = true)
        assertTrue(video.wantsPlay)
        assertFalse(ReelPlayback(video = false).wantsPlay)
        video.wantsPlay = false
        video.fullscreen = true
        assertFalse(video.wantsPlay)
    }

    @Test fun meterReadsPcmWithoutConsumingAudio() {
        val meter = ReelMeter()
        meter.flush(48000, 1, C.ENCODING_PCM_16BIT)
        val pcm = ByteBuffer.allocate(6).order(ByteOrder.nativeOrder())
        pcm.putShort(32000).putShort(-4096).putShort(4096)
        pcm.position(2)
        meter.handleBuffer(pcm)
        assertEquals(2, pcm.position())
        assertEquals(0.375f, meter.level, 0.0001f)
        pcm.rewind()
        meter.handleBuffer(pcm)
        assertEquals(1f, meter.level, 0f)
        meter.handleBuffer(ByteBuffer.allocate(4))
        assertEquals(0f, meter.level, 0f)
        meter.flush(48000, 1, C.ENCODING_PCM_FLOAT)
        meter.handleBuffer(pcm)
        assertEquals(0f, meter.level, 0f)
    }
}
