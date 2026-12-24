package dev.reflex.phone.ui

import android.content.Context
import android.net.Uri
import android.view.LayoutInflater
import android.webkit.CookieManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.media3.common.*
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import dev.reflex.phone.R
import okhttp3.OkHttpClient
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.sqrt

// Forward the paired cookie only to the paired origin, never to a redirect.
private val reelClient = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
internal class ReelMeter : TeeAudioProcessor.AudioBufferSink {
    @Volatile var level = 0f
        private set
    private var pcm16 = false

    override fun flush(sampleRateHz: Int, channelCount: Int, encoding: Int) {
        pcm16 = encoding == C.ENCODING_PCM_16BIT
        level = 0f
    }

    override fun handleBuffer(buffer: ByteBuffer) {
        if (!pcm16) return
        val samples = buffer.order(ByteOrder.nativeOrder())
        val count = samples.remaining() / 2
        if (count == 0) return
        var sum = 0.0
        var index = samples.position()
        repeat(count) {
            val sample = samples.getShort(index) / 32768.0
            sum += sample * sample
            index += 2
        }
        level = (3 * sqrt(sum / count)).coerceAtMost(1.0).toFloat()
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
private class MeterRenderers(context: Context, val meter: ReelMeter) : DefaultRenderersFactory(context) {
    override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): AudioSink =
        DefaultAudioSink.Builder(context)
            .setAudioProcessors(arrayOf(TeeAudioProcessor(meter)))
            .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
            .build()
}

internal class ReelPlayback(video: Boolean) {
    var player by mutableStateOf<ExoPlayer?>(null)
    val meter = ReelMeter()
    var wantsPlay by mutableStateOf(video)
    var playing by mutableStateOf(false)
    var failed by mutableStateOf(false)
    var portrait by mutableStateOf(false)
    var fullscreen by mutableStateOf(false)
}

// Only the active vertical page and active horizontal slide enter this effect.
// Mute, comments and fullscreen all keep the same decoder and timeline.
@Composable
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
internal fun rememberReelPlayback(
    origin: String?,
    media: FeedMediaModel,
    muted: Boolean,
    onEnded: () -> Unit,
    loop: Boolean,
): ReelPlayback {
    val context = LocalContext.current.applicationContext
    val owner = LocalLifecycleOwner.current
    val lifecycle by owner.lifecycle.currentStateAsState()
    val video = media.kind == "video"
    val state = remember(origin, media.machine, media.path, media.kind) { ReelPlayback(video) }
    val ended by rememberUpdatedState(onEnded)
    DisposableEffect(state, owner) {
        val uri = origin?.let {
            Uri.parse("$it/api/media").buildUpon()
                .appendQueryParameter("path", media.path)
                .appendQueryParameter("machine", media.machine).build()
        }
        val cookie = uri?.let { CookieManager.getInstance().getCookie(it.toString()) }
        if (uri == null || cookie.isNullOrEmpty()) {
            state.failed = true
            return@DisposableEffect onDispose {}
        }
        val data = OkHttpDataSource.Factory(reelClient).setDefaultRequestProperties(mapOf("Cookie" to cookie))
        val renderers = if (video) DefaultRenderersFactory(context) else MeterRenderers(context, state.meter)
        val player = ExoPlayer.Builder(context, renderers).build()
        state.player = player
        player.volume = if (muted) 0f else 1f
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) { state.playing = isPlaying }
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                // Fullscreen controls act on the same player. Preserve a manual
                // pause across surface changes without saving a background pause.
                if (state.fullscreen && owner.lifecycle.currentState == Lifecycle.State.RESUMED &&
                    reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) {
                    state.wantsPlay = playWhenReady
                }
            }
            override fun onVideoSizeChanged(videoSize: VideoSize) {
                state.portrait = videoSize.height > videoSize.width * videoSize.pixelWidthHeightRatio * 1.05f
            }
            override fun onPlayerError(error: PlaybackException) { state.failed = true }
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_ENDED) {
                    state.wantsPlay = false
                    ended()
                }
            }
        })
        player.setMediaSource(ProgressiveMediaSource.Factory(data).createMediaSource(MediaItem.fromUri(uri)))
        player.prepare()
        onDispose { player.release() }
    }
    val active = lifecycle == Lifecycle.State.RESUMED
    LaunchedEffect(state.player, active, state.wantsPlay, muted, loop, state.fullscreen) {
        val player = state.player ?: return@LaunchedEffect
        player.repeatMode = if (video && (loop || state.fullscreen)) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
        player.volume = if (muted) 0f else 1f
        if (active && state.wantsPlay) {
            if (player.playbackState == Player.STATE_ENDED) player.seekTo(0)
            player.play()
        } else player.pause()
    }
    return state
}

@Composable
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
internal fun ReelPlayerSurface(
    playback: ReelPlayback,
    media: FeedMediaModel,
    muted: Boolean,
    preview: Boolean,
    onToggleMute: () -> Unit,
) {
    val player = playback.player
    if (playback.failed) {
        Text(if (media.kind == "video") "Video unavailable" else "Audio unavailable", color = Color.White)
        return
    }
    if (player == null) return
    val audio = media.kind == "audio"
    fun toggle() {
        if (audio && !playback.wantsPlay && muted) onToggleMute()
        playback.wantsPlay = !playback.wantsPlay
    }
    if (playback.fullscreen) {
        Dialog(onDismissRequest = { playback.fullscreen = false },
            properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
            Box(Modifier.fillMaxSize().background(Color.Black)) {
                // The native SurfaceView preserves HDR in fullscreen.
                AndroidView(factory = { PlayerView(it).apply { this.player = player } },
                    modifier = Modifier.fillMaxSize(), onRelease = { it.player = null })
                Row(Modifier.fillMaxWidth().statusBarsPadding().padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                    IconButton({ playback.fullscreen = false }, Modifier.background(Color.Black.copy(alpha = 0.6f), CircleShape)) {
                        Icon(Icons.Rounded.Close, "Close fullscreen", tint = Color.White)
                    }
                    IconButton(onToggleMute, Modifier.background(Color.Black.copy(alpha = 0.6f), CircleShape)) {
                        Icon(if (muted) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp,
                            if (muted) "Unmute" else "Mute", tint = Color.White)
                    }
                }
            }
        }
        return
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (audio) {
            ReelAudioArtwork(playback, media, preview)
        } else {
            AndroidView(
                factory = { LayoutInflater.from(it).inflate(R.layout.reel_video, null) as PlayerView },
                modifier = Modifier.fillMaxSize(),
                update = {
                    it.player = player
                    it.resizeMode = if (playback.portrait && !preview) AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                        else AspectRatioFrameLayout.RESIZE_MODE_FIT
                },
                onRelease = { it.player = null },
            )
        }
        Box(Modifier.fillMaxSize().clickable(onClickLabel = if (playback.wantsPlay) "Pause" else "Play") { toggle() },
            contentAlignment = Alignment.Center) {
            if (!audio && !playback.wantsPlay) {
                Icon(Icons.Rounded.PlayArrow, "Resume", tint = Color.White,
                    modifier = Modifier.size(48.dp).background(Color.Black.copy(alpha = 0.48f), CircleShape).padding(10.dp))
            }
        }
    }
}
