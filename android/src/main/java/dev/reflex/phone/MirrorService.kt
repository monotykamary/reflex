package dev.reflex.phone

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.hardware.display.*
import android.media.*
import android.media.projection.*
import android.os.*
import android.view.Surface
import android.view.WindowManager
import android.widget.Toast
import okhttp3.*
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit

class MirrorService : Service() {
    companion object {
        var joined = false; private set
        var code: String? = null; private set
        private val client = OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false).build()
    }
    private val main = Handler(Looper.getMainLooper())
    private var screenLock: PowerManager.WakeLock? = null
    private var projection: MediaProjection? = null
    private var screen: VirtualDisplay? = null
    private var video: MediaCodec? = null
    private var surface: Surface? = null
    private var sound: Playback? = null
    private var socket: WebSocket? = null
    private var control = false
    private var connected = false
    private var frame = 0
    private var dimensions = 0 to 0
    private var needsSync = false
    private var waitingKey = false
    private var ended = false
    private val displayManager by lazy { getSystemService(DisplayManager::class.java) }
    private val listener = object : DisplayManager.DisplayListener {
        override fun onDisplayRemoved(id: Int) {}
        override fun onDisplayAdded(id: Int) {}
        override fun onDisplayChanged(id: Int) {
            if (id == 0 && Build.VERSION.SDK_INT < 34) fullSize()
        }
    }
    private val callback = object : MediaProjection.Callback() {
        override fun onStop() = finish("Sharing stopped")
        override fun onCapturedContentResize(width: Int, height: Int) = resize(width, height)
    }
    private val locked = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = finish("Phone screen off")
    }
    override fun onBind(intent: Intent?) = null
    private fun notification(text: String): Notification {
        val stop = PendingIntent.getService(this, 1, Intent(this, MirrorService::class.java).setAction("stop"), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, "screen").setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle("Reflex · " + if (control) "Phone control" else "View only")
            .setContentText(text).setOngoing(true).setVisibility(Notification.VISIBILITY_SECRET)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build()).build()
    }

    // FLAG_KEEP_SCREEN_ON stops working when the user switches to the app
    // being shared. Allow dimming, and never wake a manually locked phone.
    @android.annotation.SuppressLint("WakelockTimeout")
    @Suppress("DEPRECATION")
    private fun keepScreenOn() {
        screenLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.SCREEN_DIM_WAKE_LOCK, "Reflex:Mirror")
        screenLock?.acquire()
    }

    @Suppress("DEPRECATION")
    override fun onStartCommand(intent: Intent, flags: Int, id: Int): Int {
        if (intent.action == "stop") { finish("Sharing stopped"); return START_NOT_STICKY }
        if (code != null || ended) return START_NOT_STICKY
        val host = intent.getStringExtra("host")!!
        code = intent.getStringExtra("code")!!
        control = intent.getBooleanExtra("control", false)
        val notifications = getSystemService(NotificationManager::class.java)
        notifications.createNotificationChannel(NotificationChannel("screen", "Screen sharing", NotificationManager.IMPORTANCE_LOW))
        startForeground(1, notification("Waiting for viewer on $host"), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        try {
            val grant = intent.getParcelableExtra<Intent>("grant")!!
            val p = getSystemService(MediaProjectionManager::class.java).getMediaProjection(Activity.RESULT_OK, grant)!!
            projection = p
            p.registerCallback(callback, main)
            registerReceiver(locked, IntentFilter(Intent.ACTION_SCREEN_OFF))
            keepScreenOn()
            displayManager.registerDisplayListener(listener, main)
            if (intent.getBooleanExtra("audio", false)) sound = Playback(p)
            val request = Request.Builder().url("$host/ws/phone/source")
                .header("Cookie", intent.getStringExtra("cookie")!!).header("Origin", host).build()
            socket = client.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(ws: WebSocket, response: Response) { ws.send(intent.getStringExtra("code")!!) }
                override fun onMessage(ws: WebSocket, text: String) {
                    main.post {
                        if (ended) return@post
                        when {
                            text == "joined" && !connected -> {
                                joined = true
                                connected = true
                                notifications.notify(1, notification("Connected to $host"))
                                fullSize()
                            }
                            text == "kf" -> sync()
                            text == "au,1" && connected -> sound?.start(ws)
                            text == "au,0" && connected -> sound?.pause()
                            control && connected && text.length <= 4096 -> Control.current?.applyCommand(text)
                        }
                    }
                }
                override fun onClosing(ws: WebSocket, status: Int, reason: String) {
                    main.post {
                        if (!joined && Pairing.viewerTicket(code.orEmpty()) != null)
                            finish("Viewer QR expired or unavailable. Scan a new code on your paired Mac.")
                        else finish("Viewer disconnected")
                    }
                }
                override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                    main.post { finish("Connection failed. Check Tailscale, pairing and Reflex version.") }
                }
            })
            main.postDelayed({ if (!connected) finish("Viewer timed out") }, 120000)
        } catch (_: Exception) { finish("Could not start screen capture. Check permissions.") }
        return START_NOT_STICKY
    }

    private fun fullSize() {
        val bounds = getSystemService(WindowManager::class.java).maximumWindowMetrics.bounds
        resize(bounds.width(), bounds.height())
    }

    private fun resize(width: Int, height: Int) {
        if (!connected || ended || width <= 0 || height <= 0) return
        val scale = minOf(1.0, 1600.0 / maxOf(width, height))
        fun aligned(n: Int) = (n * scale / 8).toInt().coerceAtLeast(1) * 8
        val w = aligned(width)
        val h = aligned(height)
        if (dimensions == (w to h)) return
        dimensions = w to h
        try {
            screen?.surface = null
            releaseVideo()
            val format = MediaFormat.createVideoFormat("video/avc", w, h).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, 4_000_000)
                setInteger(MediaFormat.KEY_FRAME_RATE, 30)
                setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER, 30f)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
                setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 500_000L)
                setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
            }
            val encoder = MediaCodec.createEncoderByType("video/avc")
            video = encoder
            encoder.setCallback(VideoOutput(), main)
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            surface = encoder.createInputSurface()
            socket?.send("""{"t":"hello","os":"android","w":$w,"h":$h,"audio":${sound != null},"readOnly":${!control}}""")
            waitingKey = true
            encoder.start()
            val dpi = resources.displayMetrics.densityDpi
            if (screen == null) {
                screen = checkNotNull(projection!!.createVirtualDisplay("Reflex", w, h, dpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, main))
            } else {
                screen!!.resize(w, h, dpi)
                screen!!.surface = surface
            }
        } catch (_: Exception) { finish("Screen encoder unavailable") }
    }

    private fun sync() {
        runCatching { video?.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) }) }
    }

    private inner class VideoOutput : MediaCodec.Callback() {
        var config = byteArrayOf()
        override fun onInputBufferAvailable(codec: MediaCodec, index: Int) {}
        override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) {
            config = byteArrayOf()
            for (key in listOf("csd-0", "csd-1")) format.getByteBuffer(key)?.let { buf ->
                config += ByteArray(buf.remaining()).also { buf.get(it) }
            }
        }
        override fun onError(codec: MediaCodec, error: MediaCodec.CodecException) {
            if (video === codec) finish("Video encoder stopped")
        }
        override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
            if (video !== codec || ended) return
            try {
                val ws = socket ?: return
                if (info.size == 0 || info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) return
                val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
                if (ws.queueSize() > 512_000) { needsSync = true; waitingKey = true; return }
                if (needsSync) { needsSync = false; if (!key) { sync(); return } }
                if (waitingKey && !key) return
                waitingKey = false
                val bytes = ByteArray(info.size)
                codec.getOutputBuffer(index)!!.get(bytes)
                ws.send(Wire.video(++frame, key, config, bytes).toByteString())
            } finally { codec.releaseOutputBuffer(index, false) }
        }
    }

    private fun finish(reason: String) {
        if (ended) return
        ended = true
        Toast.makeText(this, reason, Toast.LENGTH_LONG).show()
        stopSelf()
    }
    private fun releaseVideo() {
        video?.release()
        video = null
        surface?.release()
        surface = null
    }
    override fun onDestroy() {
        ended = true
        screenLock?.takeIf { it.isHeld }?.release()
        screenLock = null
        joined = false
        code = null
        main.removeCallbacksAndMessages(null)
        runCatching { unregisterReceiver(locked) }
        displayManager.unregisterDisplayListener(listener)
        socket?.cancel()
        sound?.stop()
        screen?.release()
        releaseVideo()
        projection?.unregisterCallback(callback)
        projection?.stop()
        super.onDestroy()
    }
}
