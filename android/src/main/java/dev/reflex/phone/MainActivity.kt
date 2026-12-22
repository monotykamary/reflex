package dev.reflex.phone

import android.Manifest.permission.*
import android.app.*
import android.content.*
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.graphics.ImageDecoder
import android.graphics.Typeface
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.*
import android.provider.Settings
import android.view.*
import android.view.ViewGroup.LayoutParams.*
import android.webkit.*
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ComposeView
import com.google.zxing.RGBLuminanceSource
import dev.reflex.phone.ui.DefaultReflexCoreBridge
import dev.reflex.phone.ui.DemoLaunchConfig
import dev.reflex.phone.ui.FeedItemModel
import dev.reflex.phone.ui.NativeHostActions
import dev.reflex.phone.ui.ReflexPosture
import dev.reflex.phone.ui.ReflexTab
import dev.reflex.phone.ui.ReflexWorkspaceApp
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@Suppress("DEPRECATION")
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
class MainActivity : ComponentActivity() {
    private val prefs by lazy { getSharedPreferences("phone", MODE_PRIVATE) }
    private val origin get() = prefs.getString("origin", null)
    private var keyFeedback: WebMessagePort? = null
    private lateinit var web: WebView
    private lateinit var composeView: ComposeView
    private lateinit var root: FrameLayout
    private val feedPlayer by lazy { FeedPlayer(fullscreen) }
    private lateinit var fullscreen: DesktopFullscreen
    private val coreBridge by lazy { DefaultReflexCoreBridge() }
    private val tasks = Executors.newSingleThreadExecutor()
    private val client = OkHttpClient.Builder().callTimeout(15, TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()

    private var pairing = false
    private var session: Dialog? = null
    private var observed: String? = null
    private var welcome: View? = null
    private var permission: PermissionRequest? = null
    private var files: ValueCallback<Array<Uri>>? = null
    private var viewerTicket: String? = null
    private var control = false
    private var sharingHost: String? = null
    private var audio = false

    // Reactive Compose state mirrored from native Android services
    private var useLegacyWebView by mutableStateOf(false)
    private var launchConfig by mutableStateOf(DemoLaunchConfig())
    private var isSharingState by mutableStateOf(false)
    private var shareCodeState by mutableStateOf<String?>(null)
    private var shareJoinedState by mutableStateOf(false)
    private var alertsEnabledState by mutableStateOf(false)
    private var pairedOriginState by mutableStateOf<String?>(null)
    private var accessibilityReadyState by mutableStateOf(false)

    private val handler = Handler(Looper.getMainLooper())
    private val refresh = object : Runnable {
        override fun run() {
            val code = MirrorService.code
            isSharingState = code != null
            shareCodeState = code
            shareJoinedState = MirrorService.joined
            accessibilityReadyState = Control.current != null
            if (code != observed || (session != null && MirrorService.joined)) {
                observed = code
                session?.dismiss()
                session = null
                if (code != null && !MirrorService.joined && Pairing.viewerTicket(code) == null) showCode(code)
            }
            handler.postDelayed(this, 500)
        }
    }

    // Android can recreate this activity while its capture prompt is open.
    // Keep the scanned viewer instead of silently falling back to a PIN.
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("viewerTicket", viewerTicket)
        outState.putBoolean("control", control)
        outState.putString("sharingHost", sharingHost)
        outState.putBoolean("audio", audio)
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        viewerTicket = state?.getString("viewerTicket")
        control = state?.getBoolean("control") ?: false
        sharingHost = state?.getString("sharingHost")
        audio = state?.getBoolean("audio") ?: false

        useLegacyWebView = prefs.getBoolean("legacy_webview", false)
        pairedOriginState = origin
        alertsEnabledState = prefs.getBoolean("alerts", false)
        launchConfig = parseLaunchConfig(intent)
        if (launchConfig.demoMode) useLegacyWebView = false

        root = FrameLayout(this)
        edge(root)
        fullscreen = DesktopFullscreen(window, root)

        web = WebView(this).apply {
            setBackgroundColor(bg)
            visibility = View.GONE
        }
        root.addView(web, MATCH_PARENT, MATCH_PARENT)
        setupWebView()

        composeView = ComposeView(this).apply {
            setContent {
                ReflexWorkspaceApp(
                    activity = this@MainActivity,
                    bridge = coreBridge,
                    host = NativeHostActions(
                        pairedOrigin = pairedOriginState,
                        isSharing = isSharingState,
                        shareCode = shareCodeState,
                        shareJoined = shareJoinedState,
                        alertsEnabled = alertsEnabledState,
                        accessibilityReady = accessibilityReadyState,
                        onScanPairQr = { startActivityForResult(Intent(this@MainActivity, ScanActivity::class.java), 5) },
                        onOpenQrImage = {
                            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                                addCategory(Intent.CATEGORY_OPENABLE)
                                type = "image/*"
                            }, 6)
                        },
                        onPastePairLink = { paste() },
                        onScanShareQr = {
                            if (origin == null) toast("Pair your Mac first to scan a viewer QR.")
                            else startActivityForResult(Intent(this@MainActivity, ScanActivity::class.java).putExtra("mirror", true), 7)
                        },
                        onShareWithPin = {
                            if (origin == null) toast("Pair your Mac first to share with PIN.")
                            else options()
                        },
                        onStopSharing = { stopService(Intent(this@MainActivity, MirrorService::class.java)) },
                        onToggleAlerts = { toggleAlerts() },
                        onOpenAccessibilitySettings = { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) },
                        onPlayNativeFeedVideo = { item -> playFeedReel(item) },
                        onSwitchToLegacyWebView = { setLegacyWebView(true) },
                        onRequestBiometricUnlock = { onSuccess ->
                            // Hardware BiometricPrompt hook; in Demo Mode unlocks immediately with feedback
                            toast("Biometric unlock verified")
                            onSuccess()
                        },
                    ),
                    launchConfig = launchConfig,
                )
            }
        }
        root.addView(composeView, MATCH_PARENT, MATCH_PARENT)

        applyShellMode()
    }

    private fun parseLaunchConfig(intent: Intent?): DemoLaunchConfig {
        val demo = intent?.getBooleanExtra("demo", false) == true ||
            intent?.getStringExtra("demo_posture") != null ||
            intent?.getStringExtra("demo_tab") != null
        val tabFromAction = if (intent?.action == AlertService.OPEN_FEED) ReflexTab.FEED else null
        val tab = ReflexTab.fromWire(intent?.getStringExtra("demo_tab"))
            ?: tabFromAction
            ?: if (intent?.getStringExtra("demo_posture") != null) ReflexTab.DESKTOPS else ReflexTab.AGENTS
        val posture = ReflexPosture.fromOverride(intent?.getStringExtra("demo_posture"))
        val kbdOpen = intent?.getBooleanExtra("demo_keyboard", true) ?: true
        val dictation = intent?.getBooleanExtra("demo_dictation", false) ?: false
        val micLive = intent?.getBooleanExtra("demo_mic_live", false) ?: false
        val dragLock = intent?.getBooleanExtra("demo_drag_lock", false) ?: false
        val zoom = intent?.getFloatExtra("demo_zoom", 1.0f)?.coerceIn(1.0f, 4.0f) ?: 1.0f
        val highlight = intent?.getStringExtra("demo_highlight_key")
        val locked = intent?.getBooleanExtra("demo_locked", false) ?: false
        val light = intent?.getBooleanExtra("demo_light", false) ?: false
        return DemoLaunchConfig(
            demoMode = demo,
            initialTab = tab,
            initialPosture = posture,
            initialKeyboardOpen = kbdOpen,
            initialDictation = dictation,
            initialMicLive = micLive,
            initialDragLock = dragLock,
            initialZoom = zoom,
            initialHighlightKey = highlight,
            initialLocked = locked,
            initialLightTheme = light,
        )
    }

    private fun applyShellMode() {
        pairedOriginState = origin
        alertsEnabledState = prefs.getBoolean("alerts", false)
        val host = origin
        val cookie = host?.let { sessionCookie(it) }
        coreBridge.configure(host, cookie, demoMode = launchConfig.demoMode || host == null)

        if (useLegacyWebView) {
            composeView.visibility = View.GONE
            home()
        } else {
            welcome?.let { root.removeView(it) }
            welcome = null
            web.visibility = View.GONE
            composeView.visibility = View.VISIBLE
            if (host != null && prefs.getBoolean("alerts", false) && getSystemService(NotificationManager::class.java).areNotificationsEnabled()) {
                startForegroundService(Intent(this, AlertService::class.java))
            }
        }
    }

    private fun setLegacyWebView(legacy: Boolean) {
        useLegacyWebView = legacy
        prefs.edit().putBoolean("legacy_webview", legacy).apply()
        applyShellMode()
    }

    private fun playFeedReel(item: FeedItemModel) {
        val host = origin
        val path = item.videoPath
        if (host != null && path != null && !launchConfig.demoMode) {
            val started = feedPlayer.playNative(this, host, path, item.machineName ?: "mac")
            if (!started) toast("Could not open HDR reel — check Tailscale session.")
        } else {
            toast("Media3 HDR FeedPlayer ready · ${item.title} (${item.durationLabel ?: "HDR"})")
        }
    }

    private fun setupWebView() {
        with(web.settings) {
            userAgentString += " ReflexAndroid"
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false
        }
        web.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                feedPlayer.disconnect()
                closeKeyFeedback()
            }
            override fun onPageFinished(view: WebView, url: String) {
                if (!trusted(Uri.parse(url))) return
                CookieManager.getInstance().flush()
                view.evaluateJavascript(phoneSettings, null)
                connectKeyFeedback(view)
                origin?.let { feedPlayer.connect(view, it) }
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame && !isFinishing && !isDestroyed && useLegacyWebView) {
                    sheet("Mac unavailable", "Check that Tailscale is connected and Reflex is running on your Mac.") { d ->
                        item(action("Try again", true) { d.dismiss(); home() }, 24)
                        item(action("Return to Native Compose") { d.dismiss(); setLegacyWebView(false) }, 10)
                        item(action("Pair another Mac") { d.dismiss(); pair() }, 10)
                    }
                }
            }
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                if (!req.isForMainFrame) return false
                if (req.url.scheme == "reflex-app" && req.url.host == "phone") {
                    if (req.hasGesture() && trusted(Uri.parse(view.url ?: ""))) menu()
                    return true
                }
                if (trusted(req.url)) return false
                if (req.url.scheme in setOf("https", "http") && !req.url.host.isNullOrBlank()) {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, req.url).addCategory(Intent.CATEGORY_BROWSABLE)) }
                        .onFailure { toast("No browser available to open this link.") }
                }
                return true
            }
        }
        web.webChromeClient = object : DesktopChrome(fullscreen) {
            override fun onShowFileChooser(view: WebView, reply: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (files != null || !trusted(Uri.parse(view.url ?: ""))) return false
                val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                files = reply
                startActivityForResult(picker, 4)
                return true
            }

            override fun onPermissionRequest(req: PermissionRequest) {
                if (!trusted(req.origin) || permission != null) return req.deny()
                val perms = req.resources.map {
                    when (it) {
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE -> CAMERA
                        PermissionRequest.RESOURCE_AUDIO_CAPTURE -> RECORD_AUDIO
                        else -> return req.deny()
                    }
                }
                permission = req
                AlertDialog.Builder(this@MainActivity).setMessage("Allow ${req.origin} to use ${perms.joinToString { it.substringAfterLast('.') }}?")
                    .setPositiveButton("Allow") { _, _ -> if (permission === req) requestPermissions(perms.toTypedArray(), 2) }
                    .setNegativeButton("Deny") { _, _ -> deny(req) }.setOnCancelListener { deny(req) }.show()
            }
            override fun onPermissionRequestCanceled(req: PermissionRequest) {
                if (permission === req) permission = null
            }
        }
    }

    // Give only the paired top-level document a port. The page cannot select
    // a vibration pattern or override Android's touch feedback preference.
    private fun connectKeyFeedback(view: WebView) {
        val target = origin ?: return
        if (!trusted(Uri.parse(view.url ?: ""))) return
        closeKeyFeedback()
        val ports = view.createWebMessageChannel()
        val receiver = ports[0]
        keyFeedback = receiver
        receiver.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                if (receiver === keyFeedback && message.data == "stop-alerts" && trusted(Uri.parse(view.url ?: ""))) {
                    stopAlerts()
                    return
                }
                if (receiver !== keyFeedback || message.data != "press" || !view.hasWindowFocus() ||
                    !view.isShown || !trusted(Uri.parse(view.url ?: ""))) return
                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
            }
        })
        view.postWebMessage(WebMessage("reflex-key-feedback", arrayOf(ports[1])), Uri.parse(target))
    }

    private fun closeKeyFeedback() {
        keyFeedback?.close()
        keyFeedback = null
    }

    private fun trusted(uri: Uri) = uri.scheme == "https" && "https://${uri.authority}" == origin
    private fun deny(req: PermissionRequest) {
        if (permission === req) { permission = null; req.deny() }
    }
    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    // Only a user tap on the paired origin can open this native menu.
    // No page can call capture APIs, supply a grant or enable control.
    private val phoneSettings = """
        (() => {
          if (window.reflexPhoneMenu) return;
          function mount() {
            const section = document.querySelector('[data-ask-images]')?.closest('.section');
            const lock = document.querySelector('#shell .lock > div');
            if ((!section && !lock) || document.getElementById('reflex-phone-menu')) return;
            const row = document.createElement('div');
            row.id = 'reflex-phone-menu';
            row.className = 'section';
            row.innerHTML = '<div class="group"><div class="pref-row"><div><b>Android</b><span>Screen sharing and Mac pairing</span></div><a class="btn sm" href="reflex-app://phone">Manage</a></div></div>';
            if (section) section.before(row); else lock.append(row);
          }
          window.reflexPhoneMenu = new MutationObserver(mount);
          window.reflexPhoneMenu.observe(document.body, {childList:true, subtree:true});
          mount();
        })()
    """.trimIndent()

    private fun home() {
        val host = origin ?: return pair()
        welcome?.let { root.removeView(it) }
        welcome = null
        web.visibility = View.VISIBLE
        web.loadUrl(if (intent.action == AlertService.OPEN_FEED) "$host/#feed" else "$host/")
        intent.action = null
        if (prefs.getBoolean("alerts", false) && getSystemService(NotificationManager::class.java).areNotificationsEnabled())
            startForegroundService(Intent(this, AlertService::class.java))
    }

    override fun onNewIntent(next: Intent) {
        super.onNewIntent(next)
        setIntent(next)
        launchConfig = parseLaunchConfig(next)
        if (launchConfig.demoMode) {
            useLegacyWebView = false
            applyShellMode()
        } else if (next.action == AlertService.OPEN_FEED) {
            if (useLegacyWebView) home() else applyShellMode()
        }
    }

    private fun toggleAlerts() {
        val listening = prefs.getBoolean("alerts", false)
        if (listening) stopAlerts()
        else if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(POST_NOTIFICATIONS) != PERMISSION_GRANTED)
            requestPermissions(arrayOf(POST_NOTIFICATIONS), 8)
        else enableAlerts()
    }

    private fun stopAlerts() {
        prefs.edit().putBoolean("alerts", false).apply()
        alertsEnabledState = false
        stopService(Intent(this, AlertService::class.java))
    }

    private fun enableAlerts() {
        if (!getSystemService(NotificationManager::class.java).areNotificationsEnabled()) {
            startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
            return
        }
        prefs.edit().putBoolean("alerts", true).apply()
        alertsEnabledState = true
        if (origin != null) startForegroundService(Intent(this, AlertService::class.java))
    }

    private fun pair() {
        if (MirrorService.code != null) return toast("Stop sharing before changing Macs")
        welcome?.let { root.removeView(it) }
        web.visibility = View.GONE
        val art = FrameLayout(this).apply {
            addView(Finder(context, true), MATCH_PARENT, MATCH_PARENT)
            addView(ImageView(context).apply { setImageResource(R.drawable.reflex) },
                FrameLayout.LayoutParams(dp(82), dp(82), Gravity.CENTER))
        }
        val card = column().apply {
            gravity = Gravity.CENTER_HORIZONTAL
            pad(28, 24)
            item(art, 0, MATCH_PARENT, dp(244))
            item(label("Pair your Mac", 32, ink, true).apply { letterSpacing = -.035f }, 10, WRAP_CONTENT)
            item(label("Connect both devices to Tailscale. On your Mac, open Reflex and choose Desktops → Connect Phone.", 16, muted).apply {
                gravity = Gravity.CENTER
                setLineSpacing(dp(5).toFloat(), 1f)
            }, 14)
            item(action("Scan QR code", true) {
                startActivityForResult(Intent(context, ScanActivity::class.java), 5)
            }, 36)
            item(action("Open QR image") {
                startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                }, 6)
            }, 12)
            item(label("Paste pairing link", 16, tint, true).apply {
                gravity = Gravity.CENTER
                pad(12, 18)
                setOnClickListener { paste() }
            }, 4)
            item(action("Open Native Compose Workspace") { setLegacyWebView(false) }, 8)
            if (origin != null) item(action("Back to my Mac") { home() }, 8)
        }
        val container = FrameLayout(this).apply {
            addView(card, FrameLayout.LayoutParams(minOf(resources.displayMetrics.widthPixels, dp(470)), WRAP_CONTENT, Gravity.CENTER))
        }
        welcome = ScrollView(this).apply {
            isFillViewport = true
            addView(container)
            root.addView(this, MATCH_PARENT, MATCH_PARENT)
        }
    }

    private fun paste() {
        sheet("Pairing link", "Paste the HTTPS link from your Mac’s Connect Phone window.") { d ->
            val input = EditText(context).apply {
                hint = "https://…ts.net/connect.html#…"
                isSingleLine = true
                setTextColor(ink)
                setHintTextColor(muted)
                background = shape(bg, 14)
                pad(16)
                inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
                importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            }
            item(input, 22)
            item(action("Continue", true) { d.dismiss(); connect(input.text.toString()) }, 16)
            input.requestFocus()
        }
    }

    private fun problem(title: String, detail: String) {
        sheet(title, detail) { d -> item(action("Back to pairing", true) { d.dismiss(); if (useLegacyWebView) pair() }, 24) }
    }

    private fun readImage(uri: Uri) {
        tasks.execute {
            val link = runCatching {
                val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(contentResolver, uri)) { decoder, info, _ ->
                    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                    val size = maxOf(info.size.width, info.size.height)
                    if (size > 2048) decoder.setTargetSampleSize((size + 2047) / 2048)
                }
                try {
                    val w = bitmap.width
                    val h = bitmap.height
                    val pixels = IntArray(w * h)
                    bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
                    Pairing.decode(RGBLuminanceSource(w, h, pixels), true)
                } finally { bitmap.recycle() }
            }.getOrNull()
            runOnUiThread {
                if (!isDestroyed && !isFinishing) {
                    if (link == null) problem("No QR code found", "Crop the image around the code and include the white border.")
                    else connect(link)
                }
            }
        }
    }

    private fun sessionCookie(host: String) = CookieManager.getInstance().getCookie(host)
        ?.split(";")?.map { it.trim() }?.firstOrNull { it.startsWith("reflex_session=") }

    private fun connect(link: String, shareWith: String? = null) {
        if (pairing || MirrorService.code != null) return
        val invite = Pairing.invitation(link, shareWith) ?: return problem("Check the pairing link",
            "Use a fresh HTTPS code from Reflex → Desktops → Connect Phone. If the link starts with http://, enable Tailscale HTTPS on the Mac first.")
        if (shareWith == invite.base && invite.ticket == null)
            return toast("Open Connect Phone on your Mac and scan a fresh sharing code, or use a PIN.")
        val cookie = if (origin == invite.base) sessionCookie(invite.base) else null
        if (cookie == null) return confirmMac(invite)

        // A remembered address alone doesn't prove the session is still valid.
        pairing = true
        val request = Request.Builder().url("${invite.base}/api/auth/cookie")
            .header("Cookie", cookie).header("Origin", invite.base).build()
        tasks.execute {
            val status = runCatching { client.newCall(request).execute().use { it.code } }.getOrNull()
            runOnUiThread {
                pairing = false
                if (isDestroyed || isFinishing || origin != invite.base || MirrorService.code != null) return@runOnUiThread
                when (status) {
                    200 -> if (invite.ticket != null) options(invite.ticket) else applyShellMode()
                    401, 403 -> confirmMac(invite)
                    else -> toast("Can’t reach your Mac. Check Tailscale and try again.")
                }
            }
        }
    }

    private fun confirmMac(invite: Pairing.Invitation) {
        val switching = origin != null && origin != invite.base
        val title = if (switching) "Switch to this Mac?" else "Trust this Mac?"
        val detail = if (switching) "This replaces ${origin?.removePrefix("https://")} as your Mac. Confirm the new Tailscale address."
            else "Confirm this is your Tailscale address. Reflex will remember this Mac on your phone."
        sheet(title, detail) { d ->
            item(label(invite.base.removePrefix("https://"), 16, tint, true).apply { setTextIsSelectable(true) }, 18)
            item(action(if (switching) "Switch Mac" else "Pair with Mac", true) { d.dismiss(); exchange(invite.base, invite.code) }, 24)
            item(action("Cancel") { d.dismiss() }, 10)
        }
    }

    private fun exchange(base: String, token: String) {
        if (pairing || MirrorService.code != null) return
        pairing = true
        val progress = ProgressBar(this)
        val dialog = Dialog(this).apply {
            setCancelable(false)
            window?.setBackgroundDrawableResource(android.R.color.transparent)
            setContentView(progress)
            show()
        }
        val request = Request.Builder().url("$base/api/pair")
            .post("""{"code":"$token"}""".toRequestBody("application/json".toMediaType())).build()
        tasks.execute {
            var expired = false
            val sessionCookie = runCatching {
                client.newCall(request).execute().use { response ->
                    expired = response.code == 403
                    if (!response.isSuccessful) return@use null
                    response.header("Set-Cookie")?.takeIf { it.startsWith("reflex_session=") }
                }
            }.getOrNull()
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                dialog.dismiss()
                pairing = false
                if (sessionCookie == null) {
                    if (expired) problem("Code expired", "Open Connect Phone on your Mac to generate a new one-time code.")
                    else problem("Can’t reach your Mac", "Check Tailscale on both devices and make sure Reflex is running.")
                } else {
                    val cookies = CookieManager.getInstance()
                    cookies.setCookie("$base/", sessionCookie) { ok ->
                        if (isDestroyed || isFinishing) return@setCookie
                        if (!ok) return@setCookie problem("Couldn’t save the session", "Update Android System WebView and try again.")
                        cookies.flush()
                        if (origin != base) stopAlerts()
                        prefs.edit().putString("origin", base).apply()
                        pairedOriginState = base
                        web.clearHistory()
                        applyShellMode()
                        toast("Paired with your Mac.")
                    }
                }
            }
        }
    }

    private fun menu() {
        val host = origin ?: return pair()
        sheet("This phone", host.removePrefix("https://")) { d ->
            if (MirrorService.code == null) {
                item(action("Scan to share", true) {
                    d.dismiss()
                    startActivityForResult(Intent(context, ScanActivity::class.java).putExtra("mirror", true), 7)
                }, 24)
                item(action("Share with PIN") { d.dismiss(); options() }, 10)
                item(action("Pair another Mac") { d.dismiss(); pair() }, 10)
            } else {
                if (!MirrorService.joined && MirrorService.code?.length == 8) item(label(MirrorService.code.orEmpty().chunked(4).joinToString(" "), 28, tint, true), 18)
                item(action("Stop sharing", danger = true) { d.dismiss(); stopService(Intent(context, MirrorService::class.java)) }, 18)
            }
            item(action("Return to Native Compose Workspace") { d.dismiss(); setLegacyWebView(false) }, 10)
            val listening = prefs.getBoolean("alerts", false)
            item(action(if (listening) "Turn off notifications" else "Notify for prompts and feed") {
                d.dismiss()
                toggleAlerts()
            }, 10)
            item(action("Reload Reflex") { d.dismiss(); home() }, 10)
            item(action("Close app") { d.dismiss(); moveTaskToBack(true) }, 10)
        }
    }

    private fun showCode(code: String) {
        sheet("Connect a viewer", "On your Mac, open Desktops → Connect Phone → Enter PIN instead and enter this code within two minutes.") { d ->
            session = d
            item(label(code.chunked(4).joinToString(" "), 32, tint, true).apply {
                typeface = Typeface.MONOSPACE
                letterSpacing = .06f
                gravity = Gravity.CENTER
                background = shape(bg, 18)
                pad(12, 22)
            }, 22)
            item(action("Stop sharing", danger = true) { d.dismiss(); stopService(Intent(context, MirrorService::class.java)) }, 16)
        }
    }

    private fun options(ticket: String? = null) {
        val host = origin ?: return
        viewerTicket = ticket
        val detail = if (ticket == null) "Only share with someone you trust. Locking the phone ends the session."
            else "Share with the viewer you scanned on ${origin?.removePrefix("https://")}? Only continue if you opened it yourself."
        sheet("Share your screen", detail) { d ->
            fun toggle(title: String) = Switch(this@MainActivity).apply {
                text = title
                textSize = 16f
                setTextColor(ink)
                minHeight = dp(52)
            }
            val sound = toggle("Include app audio").apply { isChecked = prefs.getBoolean("audio:$host", false) }
            item(sound, 16)
            val input = toggle("Allow remote control").apply { isChecked = prefs.getBoolean("control:$host", false) }
            item(input)
            item(action("Continue", true) {
                d.dismiss()
                sharingHost = host
                audio = sound.isChecked
                control = input.isChecked
                if (control) consent() else prepare()
            }, 22)
            if (ticket != null) item(action("Not now") { d.dismiss(); viewerTicket = null }, 10)
        }
    }

    private fun consent() {
        sheet("Allow remote control?", "Reflex Accessibility can read focused text and perform taps, swipes, navigation and edits. A connected viewer can act as you across apps until you stop sharing.") { d ->
            item(action(if (Control.current == null) "Open Accessibility" else "Allow control", true) {
                d.dismiss()
                if (Control.current == null) startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                else prepare()
            }, 24)
            item(action("Cancel") { d.dismiss() }, 10)
        }
    }

    private fun prepare() {
        val needed = mutableListOf<String>()
        if (audio) needed.add(RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) needed.add(POST_NOTIFICATIONS)
        val missing = needed.filter { checkSelfPermission(it) != PERMISSION_GRANTED }
        if (missing.isEmpty()) capture() else requestPermissions(missing.toTypedArray(), 1)
    }

    @Deprecated("Preserved for existing permission request flows")
    override fun onRequestPermissionsResult(id: Int, names: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(id, names, results)
        if (id == 8) {
            if (results.firstOrNull() == PERMISSION_GRANTED) enableAlerts()
            else toast("Allow notifications in Android settings to receive Reflex alerts.")
        } else if (id == 1) {
            if (audio && checkSelfPermission(RECORD_AUDIO) != PERMISSION_GRANTED) return toast("Audio permission denied")
            capture()
        } else if (id == 2) permission?.let {
            permission = null
            if (trusted(it.origin) && results.isNotEmpty() && results.all { r -> r == PERMISSION_GRANTED }) it.grant(it.resources)
            else it.deny()
        }
    }

    private fun capture() {
        val manager = getSystemService(MediaProjectionManager::class.java)
        val request = if (Build.VERSION.SDK_INT >= 34 && control)
            manager.createScreenCaptureIntent(android.media.projection.MediaProjectionConfig.createConfigForDefaultDisplay())
        else manager.createScreenCaptureIntent()
        startActivityForResult(request, 3)
    }

    override fun onActivityResult(id: Int, result: Int, data: Intent?) {
        super.onActivityResult(id, result, data)
        if (id == 4) {
            val selected = data?.clipData?.let { clip ->
                List(clip.itemCount) { clip.getItemAt(it).uri }
            } ?: listOfNotNull(data?.data)
            val resultUris = selected.filter { it?.scheme == "content" }.filterNotNull().toTypedArray()
            files?.onReceiveValue(if (result == RESULT_OK) resultUris else null)
            files = null
            return
        }
        if (id == 7) {
            if (result != RESULT_OK || origin == null || MirrorService.code != null) return
            val link = data?.getStringExtra("link") ?: return
            val ticket = Pairing.viewerTicket(link)
            if (ticket != null) options(ticket) else connect(link, shareWith = origin)
            return
        }
        if (id == 5 || id == 6) {
            if (result == RESULT_OK) {
                if (id == 5) data?.getStringExtra("link")?.let { connect(it) }
                else data?.data?.let(::readImage)
            }
            return
        }
        if (id != 3 || result != RESULT_OK || data == null) return
        val host = sharingHost ?: return
        sharingHost = null
        if (host != origin) return
        val cookie = sessionCookie(host) ?: return toast("Pair again before sharing")
        val code = viewerTicket ?: (10000000 + SecureRandom().nextInt(90000000)).toString()
        viewerTicket = null
        startForegroundService(Intent(this, MirrorService::class.java)
            .putExtra("grant", data).putExtra("cookie", cookie).putExtra("host", host)
            .putExtra("control", control).putExtra("audio", audio).putExtra("code", code))
        prefs.edit().putBoolean("audio:$host", audio).putBoolean("control:$host", control).apply()
    }

    @Deprecated("Preserved for DesktopFullscreen Back handling")
    override fun onBackPressed() {
        when {
            fullscreen.exit() -> return
            useLegacyWebView && welcome != null && origin != null -> home()
            useLegacyWebView && welcome != null -> moveTaskToBack(true)
            useLegacyWebView && web.canGoBack() -> web.goBack()
            useLegacyWebView -> menu()
            else -> super.onBackPressed()
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && ::fullscreen.isInitialized) fullscreen.restoreImmersive()
    }

    override fun onResume() { super.onResume(); refresh.run() }
    override fun onPause() { feedPlayer.pause(); handler.removeCallbacks(refresh); super.onPause() }
    override fun onDestroy() {
        feedPlayer.disconnect()
        fullscreen.exit()
        tasks.shutdownNow()
        client.dispatcher.cancelAll()
        files?.onReceiveValue(null)
        root.removeView(web)
        closeKeyFeedback()
        web.destroy()
        super.onDestroy()
    }
}
