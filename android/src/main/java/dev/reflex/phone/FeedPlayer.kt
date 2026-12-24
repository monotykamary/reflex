package dev.reflex.phone

import android.net.Uri
import android.view.Gravity
import android.webkit.CookieManager
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.ImageButton
import android.graphics.drawable.GradientDrawable
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.ui.PlayerView
import okhttp3.OkHttpClient
import org.json.JSONObject

/** PlayerView's default SurfaceView lets Android render HDR or tone-map for SDR.
 * Only the paired page gets this port. It supplies a feed path, never a URL,
 * credentials, headers or a playlist. Never forward the cookie on redirects. */
@androidx.media3.common.util.UnstableApi
internal class FeedPlayer(private val fullscreen: DesktopFullscreen) {
    private var channel: WebMessagePort? = null
    private var player: ExoPlayer? = null
    private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()

    private fun addSoundControl(view: PlayerView, active: ExoPlayer) {
        val context = view.context
        val sound = ImageButton(context).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(0xDD202126.toInt())
                setStroke(context.dp(1), 0x33FFFFFF)
            }
            setColorFilter(android.graphics.Color.WHITE)
            fun sync() {
                val muted = active.volume == 0f
                contentDescription = if (muted) "Unmute" else "Mute"
                setImageResource(if (muted) android.R.drawable.ic_lock_silent_mode else android.R.drawable.ic_lock_silent_mode_off)
            }
            sync()
            setOnClickListener {
                active.volume = if (active.volume == 0f) 1f else 0f
                sync()
            }
        }
        view.addView(sound, FrameLayout.LayoutParams(context.dp(46), context.dp(46), Gravity.TOP or Gravity.END).apply {
            topMargin = context.dp(14)
            marginEnd = context.dp(14)
        })
        view.setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { sound.visibility = it })
    }

    fun disconnect() {
        channel?.close()
        channel = null
        if (player != null) fullscreen.exit()
    }

    fun pause() { player?.pause() }

    /** Native Compose hook into the exact same Media3 HDR SurfaceView fullscreen player. */
    fun playNative(
        context: android.content.Context,
        origin: String,
        path: String,
        machine: String,
        onDismiss: () -> Unit = {},
    ): Boolean {
        if (player != null) return false
        val uri = Uri.parse("$origin/api/media").buildUpon()
            .appendQueryParameter("path", path)
            .appendQueryParameter("machine", machine).build()
        val cookie = CookieManager.getInstance().getCookie(uri.toString()) ?: return false
        val data = OkHttpDataSource.Factory(client).setDefaultRequestProperties(mapOf("Cookie" to cookie))
        val source = ProgressiveMediaSource.Factory(data).createMediaSource(MediaItem.fromUri(uri))
        val view = PlayerView(context)
        val active = ExoPlayer.Builder(context).build()
        player = active
        view.player = active
        active.volume = 1f
        addSoundControl(view, active)
        active.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                if (player === active) fullscreen.exit()
            }
        })
        fullscreen.enter(view) {
            view.player = null
            active.release()
            player = null
            onDismiss()
        }
        if (player !== active) return false
        active.setMediaSource(source)
        active.playWhenReady = true
        active.prepare()
        return true
    }

    fun connect(web: WebView, origin: String) {
        disconnect()
        val ports = web.createWebMessageChannel()
        val receiver = ports[0]
        channel = receiver
        receiver.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (channel !== receiver) return
                fun reply(result: JSONObject) {
                    if (channel === receiver) receiver.postMessage(WebMessage(result.toString()))
                }
                val error = JSONObject().put("failed", true)
                val request = runCatching { JSONObject(message.data ?: "") }.getOrNull()
                val page = Uri.parse(web.url ?: "")
                if (request == null || player != null || !web.hasWindowFocus() || !web.isShown ||
                    "${page.scheme}://${page.authority}" != origin) return reply(error)
                val uri = Uri.parse("$origin/api/media").buildUpon()
                    .appendQueryParameter("path", request.optString("path"))
                    .appendQueryParameter("machine", request.optString("machine")).build()
                val cookie = CookieManager.getInstance().getCookie(uri.toString()) ?: return reply(error)
                val data = OkHttpDataSource.Factory(client).setDefaultRequestProperties(mapOf("Cookie" to cookie))
                val source = ProgressiveMediaSource.Factory(data).createMediaSource(MediaItem.fromUri(uri))
                val view = PlayerView(web.context)
                val active = ExoPlayer.Builder(web.context).build()
                player = active
                view.player = active
                active.volume = if (request.optBoolean("muted", true)) 0f else 1f
                addSoundControl(view, active)
                var failed = false
                active.addListener(object : Player.Listener {
                    override fun onPlayerError(error: PlaybackException) {
                        if (player !== active) return
                        failed = true
                        fullscreen.exit()
                    }
                })
                fullscreen.enter(view) {
                    val result = JSONObject().put("ms", active.currentPosition)
                        .put("playing", active.playWhenReady && active.playbackState != Player.STATE_ENDED)
                        .put("muted", active.volume == 0f)
                    view.player = null
                    active.release()
                    player = null
                    reply(if (failed) error else result)
                }
                if (player !== active) return
                active.setMediaSource(source)
                active.seekTo(request.optLong("ms").coerceAtLeast(0))
                active.playWhenReady = request.optBoolean("playing")
                active.prepare()
            }
        })
        web.postWebMessage(WebMessage("reflex-feed-video", arrayOf(ports[1])), Uri.parse(origin))
    }
}
