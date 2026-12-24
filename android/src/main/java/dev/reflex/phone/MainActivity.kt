package dev.reflex.phone

import android.Manifest.permission.*
import android.app.*
import android.content.*
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.graphics.Typeface
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.*
import android.provider.OpenableColumns
import android.provider.Settings
import android.speech.RecognizerIntent
import android.util.Base64
import android.util.Log
import android.view.*
import android.view.ViewGroup.LayoutParams.*
import android.webkit.*
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.ComposeView
import com.google.zxing.RGBLuminanceSource
import dev.reflex.phone.ui.DefaultReflexCoreBridge
import dev.reflex.phone.ui.FeedItemModel
import dev.reflex.phone.ui.NativeHostActions
import dev.reflex.phone.ui.ReflexAppPreferences
import dev.reflex.phone.ui.ReflexWorkspaceApp
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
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
    private var pendingVoiceCallback: ((String) -> Unit)? = null
    private var pendingImageCallback: ((name: String, dataUrl: String, preview: ImageBitmap?) -> Unit)? = null

    // Reactive Compose state mirrored from native Android services & persisted preferences
    private var useLegacyWebView by mutableStateOf(false)
    private var openFeedSignal by mutableIntStateOf(0)
    private var isSharingState by mutableStateOf(false)
    private var shareCodeState by mutableStateOf<String?>(null)
    private var shareJoinedState by mutableStateOf(false)
    private var alertsEnabledState by mutableStateOf(false)
    private var pairedOriginState by mutableStateOf<String?>(null)
    private var accessibilityReadyState by mutableStateOf(false)
    private var appPrefsState by mutableStateOf(ReflexAppPreferences())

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
        appPrefsState = loadAppPreferences()
        coreBridge.setOptimisticEchoEnabled(appPrefsState.optimisticEcho)
        if (intent?.action == AlertService.OPEN_FEED) openFeedSignal++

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
                        openFeedSignal = openFeedSignal,
                        appPrefs = appPrefsState,
                        onUpdatePrefs = { next ->
                            appPrefsState = next
                            saveAppPreferences(next)
                            coreBridge.setOptimisticEchoEnabled(next.optimisticEcho)
                        },
                        onScanPairQr = { startActivityForResult(Intent(this@MainActivity, ScanActivity::class.java), 5) },
                        onOpenQrImage = {
                            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                                addCategory(Intent.CATEGORY_OPENABLE)
                                type = "image/*"
                            }, 6)
                        },
                        onPastePairLink = { paste() },
                        onSignOut = { signOutMac() },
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
                        onPickImageForUpload = { callback -> launchImageUploadPicker(callback) },
                        onSwitchToLegacyWebView = { setLegacyWebView(true) },
                        onStartVoiceDictation = { callback -> launchVoiceDictation(callback) },
                        desktopWebChromeClient = { createDesktopWebChromeClient() },
                    ),
                )
            }
        }
        root.addView(composeView, MATCH_PARENT, MATCH_PARENT)

        applyShellMode()
    }

    private fun loadAppPreferences(): ReflexAppPreferences = ReflexAppPreferences(
        appearance = prefs.getString("pref_appearance", "system") ?: "system",
        terminalTheme = prefs.getString("pref_term_theme", "Auto") ?: "Auto",
        terminalFontSize = prefs.getFloat("pref_term_fs", 12f).coerceIn(8.5f, 22f),
        scaleObserver = prefs.getBoolean("pref_scale_observer", true),
        keyboardScale = prefs.getString("pref_kbd_scale", "normal") ?: "normal",
        keyCalloutPopup = prefs.getBoolean("pref_kbd_preview", true),
        haptics = prefs.getBoolean("pref_kbd_haptics", true),
        keyRepeat = prefs.getBoolean("pref_kbd_repeat", true),
        cornerFlicks = prefs.getBoolean("pref_corner_flicks", false),
        hardwareUppercase = prefs.getBoolean("pref_hw_upper", true),
        optimisticEcho = prefs.getBoolean("pref_opt_echo", true),
        useImagesForRouting = prefs.getBoolean("pref_ask_images", true),
    )

    private fun saveAppPreferences(p: ReflexAppPreferences) {
        prefs.edit()
            .putString("pref_appearance", p.appearance)
            .putString("pref_term_theme", p.terminalTheme)
            .putFloat("pref_term_fs", p.terminalFontSize)
            .putBoolean("pref_scale_observer", p.scaleObserver)
            .putString("pref_kbd_scale", p.keyboardScale)
            .putBoolean("pref_kbd_preview", p.keyCalloutPopup)
            .putBoolean("pref_kbd_haptics", p.haptics)
            .putBoolean("pref_kbd_repeat", p.keyRepeat)
            .putBoolean("pref_corner_flicks", p.cornerFlicks)
            .putBoolean("pref_hw_upper", p.hardwareUppercase)
            .putBoolean("pref_opt_echo", p.optimisticEcho)
            .putBoolean("pref_ask_images", p.useImagesForRouting)
            .apply()
    }

    private fun signOutMac() {
        stopAlerts()
        if (MirrorService.code != null) {
            stopService(Intent(this, MirrorService::class.java))
        }
        prefs.edit().remove("origin").apply()
        val cm = CookieManager.getInstance()
        cm.removeAllCookies {
            cm.flush()
            runOnUiThread {
                if (!isDestroyed && !isFinishing) {
                    pairedOriginState = null
                    coreBridge.configure(null, null)
                    web.clearHistory()
                    toast("Signed out")
                }
            }
        }
    }

    // Keep recognition scoped to the paired page. No JavascriptInterface in child frames.
    private open inner class VoiceChrome(private val desktop: Boolean = false) : DesktopChrome(fullscreen) {
        protected fun allowed(uri: Uri): Boolean {
            if (trusted(uri)) return true
            if (!desktop || uri.scheme != "https" || uri.host.isNullOrBlank()) return false
            val launch = coreBridge.workspace.value.activeDesktopUrl?.let(Uri::parse) ?: return false
            return launch.scheme == "https" && launch.authority == uri.authority
        }

        override fun onShowFileChooser(view: WebView, reply: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            if (files != null || !allowed(Uri.parse(view.url.orEmpty()))) return false
            val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
            }
            files = reply
            runCatching { startActivityForResult(picker, 4) }.onFailure {
                files = null
                reply.onReceiveValue(null)
                toast("No file picker available.")
            }
            return true
        }

        override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean {
            if (message != "reflex:voice-typing") return false
            if (!allowed(Uri.parse(url)) || Uri.parse(url).authority != Uri.parse(view.url.orEmpty()).authority ||
                !view.isShown || !view.hasWindowFocus() || pendingVoiceCallback != null) {
                result.cancel()
                return true
            }
            launchVoiceDictation({ text ->
                if (text.isBlank() || !view.isAttachedToWindow || view.url != url) result.cancel()
                else result.confirm(text)
            }, defaultValue)
            return true
        }
    }

    private fun createDesktopWebChromeClient(): WebChromeClient = object : VoiceChrome(desktop = true) {
        override fun onConsoleMessage(cm: ConsoleMessage): Boolean {
            Log.d("ReflexDesktopWeb", "${cm.messageLevel()}: ${cm.message()} (${cm.sourceId()}:${cm.lineNumber()})")
            return true
        }

        override fun onPermissionRequest(req: PermissionRequest) {
            val reqOrigin = req.origin
            val isTrusted = allowed(reqOrigin)
            if (!isTrusted || permission != null) {
                req.deny()
                return
            }
            val perms = req.resources.mapNotNull {
                when (it) {
                    PermissionRequest.RESOURCE_VIDEO_CAPTURE -> CAMERA
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE -> RECORD_AUDIO
                    else -> null
                }
            }
            if (perms.isEmpty() || perms.size != req.resources.size) {
                req.deny()
                return
            }
            val alreadyGranted = perms.all { checkSelfPermission(it) == PERMISSION_GRANTED }
            if (alreadyGranted) {
                req.grant(req.resources)
                return
            }
            permission = req
            AlertDialog.Builder(this@MainActivity)
                .setMessage("Allow ${reqOrigin.host ?: reqOrigin} to use ${perms.joinToString { it.substringAfterLast('.') }}?")
                .setPositiveButton("Allow") { _, _ ->
                    if (permission === req) requestPermissions(perms.toTypedArray(), 2)
                }
                .setNegativeButton("Deny") { _, _ -> deny(req) }
                .setOnCancelListener { deny(req) }
                .show()
        }

        override fun onPermissionRequestCanceled(req: PermissionRequest) {
            if (permission === req) permission = null
        }
    }

    private fun launchImageUploadPicker(onPicked: (name: String, dataUrl: String, preview: ImageBitmap?) -> Unit) {
        pendingImageCallback = onPicked
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "image/*"
        }
        runCatching {
            startActivityForResult(intent, 10)
        }.onFailure {
            pendingImageCallback = null
            toast("Unable to open photo picker.")
        }
    }

    private fun decodePickedImageForUpload(uri: Uri) {
        val cb = pendingImageCallback
        pendingImageCallback = null
        if (cb == null) return
        tasks.execute {
            val result = runCatching {
                val fileName = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                    ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
                    ?.takeIf { it.isNotBlank() }
                    ?: "image.jpg"
                val bmp = ImageDecoder.decodeBitmap(ImageDecoder.createSource(contentResolver, uri)) { decoder, info, _ ->
                    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                    val maxDim = maxOf(info.size.width, info.size.height)
                    if (maxDim > 1600) {
                        decoder.setTargetSampleSize((maxDim + 1599) / 1600)
                    }
                }
                val out = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.JPEG, 85, out)
                val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                val dataUrl = "data:image/jpeg;base64,$b64"
                Triple(fileName, dataUrl, bmp.asImageBitmap())
            }.getOrNull()
            runOnUiThread {
                if (!isDestroyed && !isFinishing) {
                    if (result != null) {
                        cb(result.first, result.second, result.third)
                    } else {
                        toast("Could not read selected image.")
                    }
                }
            }
        }
    }

    private fun launchVoiceDictation(onResult: (String) -> Unit, language: String? = null) {
        pendingVoiceCallback = onResult
        val speechIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PROMPT, "Voice typing")
            if (!language.isNullOrBlank()) putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
        }
        runCatching {
            startActivityForResult(speechIntent, 9)
        }.onFailure {
            pendingVoiceCallback = null
            onResult("")
            toast("Voice dictation is not available on this device.")
        }
    }

    private fun applyShellMode() {
        pairedOriginState = origin
        alertsEnabledState = prefs.getBoolean("alerts", false)
        val host = origin
        val cookie = host?.let { sessionCookie(it) }
        coreBridge.configure(host, cookie)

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
        val host = origin ?: return toast("Pair your Mac first.")
        val path = item.videoPath ?: return toast("This post does not contain a video reel.")
        val started = feedPlayer.playNative(this, host, path, item.machineName ?: "")
        if (!started) toast("Could not open HDR reel — check Tailscale session.")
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
        web.webChromeClient = object : VoiceChrome() {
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
        if (next.action == AlertService.OPEN_FEED) {
            openFeedSignal++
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
            val okOrigin = trusted(it.origin) || (it.origin?.scheme == "https" && it.origin?.host?.endsWith(".ts.net") == true)
            if (okOrigin && results.isNotEmpty() && results.all { r -> r == PERMISSION_GRANTED }) it.grant(it.resources)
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
        if (id == 9) {
            val cb = pendingVoiceCallback
            pendingVoiceCallback = null
            if (result == RESULT_OK) {
                val spoken = data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull().orEmpty()
                cb?.invoke(spoken)
            } else cb?.invoke("")
            return
        }
        if (id == 10) {
            if (result == RESULT_OK) {
                data?.data?.let(::decodePickedImageForUpload) ?: run { pendingImageCallback = null }
            } else {
                pendingImageCallback = null
            }
            return
        }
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
        coreBridge.close()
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
