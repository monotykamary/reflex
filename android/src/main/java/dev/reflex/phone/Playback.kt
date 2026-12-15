package dev.reflex.phone

import android.annotation.SuppressLint
import android.media.*
import android.media.projection.MediaProjection
import android.util.Log
import okhttp3.WebSocket
import okio.ByteString.Companion.toByteString
import kotlin.concurrent.thread

/** Capture only opt-in application playback. Never fall back to microphone input. */
class Playback(private val projection: MediaProjection) {
    @Volatile private var stopped = false
    private var started = false
    fun stop() { stopped = true }
    fun start(socket: WebSocket) {
        if (started) return
        started = true
        thread(name = "Reflex playback") {
            try { stream(socket) } catch (e: Exception) {
                if (!stopped) {
                    Log.w("Reflex", "Playback capture unavailable", e)
                    socket.send("""{"t":"audioError"}""")
                }
            }
        }
    }

    @SuppressLint("MissingPermission") // MainActivity requests RECORD_AUDIO before projection
    private fun stream(ws: WebSocket) {
        val capture = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).build()
        val format = AudioFormat.Builder().setSampleRate(48000).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build()
        val recorder = AudioRecord.Builder().setAudioFormat(format)
            .setAudioPlaybackCaptureConfig(capture).setBufferSizeInBytes(38400).build()
        var encoder: MediaCodec? = null
        try {
            val codec = MediaCodec.createEncoderByType("audio/opus")
            encoder = codec
            codec.configure(MediaFormat.createAudioFormat("audio/opus", 48000, 2).apply {
                setInteger(MediaFormat.KEY_BIT_RATE, 96000)
            }, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            recorder.startRecording()
            val info = MediaCodec.BufferInfo()
            var samples = 0L
            while (!stopped) {
                val i = codec.dequeueInputBuffer(10000)
                if (i >= 0) {
                    val buffer = codec.getInputBuffer(i)!!
                    val n = recorder.read(buffer, minOf(buffer.capacity(), 3840))
                    check(n > 0)
                    codec.queueInputBuffer(i, 0, n, samples * 1000000 / 48000, 0)
                    samples += n / 4
                }
                while (!stopped) {
                    val j = codec.dequeueOutputBuffer(info, 0)
                    if (j < 0) break
                    if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 && ws.queueSize() < 256000) {
                        val packet = ByteArray(info.size + 1)
                        packet[0] = 2
                        codec.getOutputBuffer(j)!!.get(packet, 1, info.size)
                        ws.send(packet.toByteString())
                    }
                    codec.releaseOutputBuffer(j, false)
                }
            }
        } finally {
            recorder.release()
            encoder?.release()
        }
    }
}
