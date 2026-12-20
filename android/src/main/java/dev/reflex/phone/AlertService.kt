package dev.reflex.phone

import android.Manifest.permission.POST_NOTIFICATIONS
import android.app.*
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.os.*
import android.webkit.CookieManager
import okhttp3.*
import org.json.JSONArray
import java.util.concurrent.TimeUnit

// User-started, persistent connection to the paired Mac. No cloud relay or screen capture.
class AlertService : Service() {
    private val prefs by lazy { getSharedPreferences("phone", MODE_PRIVATE) }
    private val manager by lazy { getSystemService(NotificationManager::class.java) }
    private val main = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder().pingInterval(30, TimeUnit.SECONDS)
        .followRedirects(false).build()
    private var socket: WebSocket? = null
    private var previous: Set<String>? = null
    private var retry = 2000L

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        manager.createNotificationChannel(NotificationChannel("monitor", "Mac connection", NotificationManager.IMPORTANCE_LOW))
        manager.createNotificationChannel(NotificationChannel("alerts", "Prompts and feed", NotificationManager.IMPORTANCE_HIGH))
        startForeground(901, status("Connecting to your Mac…"))
        if (socket == null) connect()
        return START_STICKY
    }

    private fun notification(channel: String, title: String, text: String): Notification.Builder {
        val open = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (channel == "alerts") open.action = OPEN_FEED
        return Notification.Builder(this, channel).setSmallIcon(R.drawable.reflex)
            .setContentTitle(title).setContentText(text)
            .setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
    }

    private fun status(text: String) = notification("monitor", "Reflex notifications", text)
        .setOngoing(true).setOnlyAlertOnce(true).build()

    private fun connect() {
        val host = prefs.getString("origin", null)
        if (host == null || !prefs.getBoolean("alerts", false) || !manager.areNotificationsEnabled()) {
            stopSelf()
            return
        }
        val cookie = CookieManager.getInstance().getCookie("$host/")
            ?.split(";")?.map { it.trim() }?.firstOrNull { it.startsWith("reflex_session=") }
        if (cookie.isNullOrEmpty()) {
            stopSelf()
            return
        }
        val request = Request.Builder().url("$host/ws/alerts")
            .header("Origin", host).header("Cookie", cookie).build()
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                main.post {
                    if (socket === ws) {
                        retry = 2000L
                        manager.notify(901, status("Listening for prompts and feed updates"))
                    }
                }
            }

            override fun onMessage(ws: WebSocket, text: String) {
                val ids = runCatching {
                    val array = JSONArray(text)
                    (0 until array.length()).map { array.getString(it) }.toSet()
                }.getOrNull() ?: return
                main.post {
                    if (socket !== ws || host != prefs.getString("origin", null)) return@post
                    val old = previous
                    previous = ids
                    if (old == null || (Build.VERSION.SDK_INT >= 33 &&
                            checkSelfPermission(POST_NOTIFICATIONS) != PERMISSION_GRANTED)) return@post
                    val fresh = ids - old
                    if (fresh.any { it.startsWith("prompt:") }) manager.notify(902,
                        notification("alerts", "Reflex needs you", "An agent is waiting for your response.").setAutoCancel(true).build())
                    if (fresh.any { it.startsWith("feed:") }) manager.notify(903,
                        notification("alerts", "Reflex feed", "You have a new post or reply.").setAutoCancel(true).build())
                }
            }

            override fun onClosing(ws: WebSocket, code: Int, reason: String) {
                ws.close(1000, null)
                reconnect(ws)
            }

            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                reconnect(ws)
            }
        })
    }

    private fun reconnect(ws: WebSocket) {
        main.post {
            if (socket !== ws) return@post
            socket = null
            manager.notify(901, status("Mac unavailable. Reconnecting…"))
            main.postDelayed({ connect() }, retry)
            retry = minOf(60000L, retry * 2)
        }
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        socket?.cancel()
        socket = null
        manager.cancel(902)
        manager.cancel(903)
        super.onDestroy()
    }

    companion object { const val OPEN_FEED = "dev.reflex.phone.OPEN_FEED" }
}
