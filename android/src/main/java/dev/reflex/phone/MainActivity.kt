package dev.reflex.phone

import android.Manifest.permission.*
import android.app.*
import android.content.*
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.*
import android.provider.Settings
import android.view.*
import android.webkit.*
import android.widget.*
import com.google.zxing.integration.android.IntentIntegrator
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.security.SecureRandom

@Suppress("DEPRECATION")
class MainActivity : Activity() {
    private val prefs by lazy { getSharedPreferences("phone", MODE_PRIVATE) }
    private val origin get() = prefs.getString("origin", null)
    private lateinit var web: WebView
    private lateinit var share: Button
    private var permission: PermissionRequest? = null
    private var files: ValueCallback<Array<Uri>>? = null
    private var control = false
    private var audio = false
    private val handler = Handler(Looper.getMainLooper())
    private val refresh = object : Runnable {
        override fun run() {
            val code = MirrorService.code
            share.text = if (code == null) "Share screen" else "Stop · $code"
            share.isEnabled = origin != null
            handler.postDelayed(this, 500)
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(22, 24, 28))
            setOnApplyWindowInsetsListener { view, insets ->
                val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(i.left, i.top, i.right, i.bottom)
                WindowInsets.CONSUMED
            }
        }
        window.setDecorFitsSystemWindows(false)
        val bar = LinearLayout(this)
        fun button(label: String, action: () -> Unit) = Button(this).apply {
            text = label
            isAllCaps = false
            setOnClickListener { action() }
            bar.addView(this, LinearLayout.LayoutParams(0, -2, 1f))
        }
        button("Reflex") { origin?.let { web.loadUrl("$it/") } ?: pair() }
        share = button("Share screen") {
            if (MirrorService.code != null) stopService(Intent(this, MirrorService::class.java))
            else options()
        }
        button("Pair") { if (MirrorService.code == null) pair() else toast("Stop sharing first") }
        root.addView(bar)
        web = WebView(this)
        root.addView(web, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                if (!req.isForMainFrame || trusted(req.url)) return false
                if (req.url.scheme == "https") runCatching { startActivity(Intent(Intent.ACTION_VIEW, req.url)) }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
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
        origin?.let { web.loadUrl("$it/") } ?: pair()
    }

    private fun trusted(uri: Uri) = uri.scheme == "https" && "https://${uri.authority}" == origin
    private fun deny(req: PermissionRequest) {
        if (permission === req) { permission = null; req.deny() }
    }
    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    private fun pair() {
        val input = EditText(this).apply { hint = "https://…ts.net/?p=…"; isSingleLine = true }
        AlertDialog.Builder(this).setTitle("Pair with your Mac")
            .setMessage("Connect Tailscale. Open Desktops → Pair QR on your Mac, then scan or paste its HTTPS link.")
            .setView(input).setPositiveButton("Scan QR") { _, _ ->
                IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
                    .setBeepEnabled(false).setPrompt("Scan your Reflex pairing code").initiateScan()
            }.setNeutralButton("Use link") { _, _ -> connect(input.text.toString().trim()) }
            .setNegativeButton("Cancel", null).show()
    }

    private fun connect(link: String) {
        val url = link.toHttpUrlOrNull()
        val p = url?.queryParameter("p")
        if (url == null || !url.isHttps || !url.host.endsWith(".ts.net") || url.encodedPath != "/" ||
            url.port != 443 || p.isNullOrBlank() || url.username != "" || url.password != "") {
            return toast("Use the HTTPS pairing QR from Reflex on your tailnet.")
        }
        val base = "https://${url.host}"
        AlertDialog.Builder(this).setTitle("Trust this Mac?").setMessage(base)
            .setPositiveButton("Pair") { _, _ ->
                prefs.edit().putString("origin", base).apply()
                web.loadUrl("$base/?p=${Uri.encode(p)}")
            }.setNegativeButton("Cancel", null).show()
    }

    private fun options() {
        val choices = booleanArrayOf(false, false)
        AlertDialog.Builder(this).setTitle("Share with ${origin?.removePrefix("https://")}")
            .setMultiChoiceItems(arrayOf("Allow control of the entire phone", "Share supported app audio"), choices) { _, i, on -> choices[i] = on }
            .setPositiveButton("Continue") { _, _ ->
                control = choices[0]
                audio = choices[1]
                if (control) {
                    AlertDialog.Builder(this).setTitle("Allow remote control?")
                        .setMessage("Reflex Accessibility can read focused text and perform taps, swipes, navigation and edits for the viewer. Choose Entire screen. Anyone connected with your code can act as you until you stop sharing.")
                        .setNegativeButton("Cancel", null)
                        .setPositiveButton(if (Control.current == null) "Open Accessibility" else "Allow") { _, _ ->
                            if (Control.current == null) startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                            else prepare()
                        }.show()
                } else prepare()
            }.setNegativeButton("Cancel", null).show()
    }

    private fun prepare() {
        val needed = mutableListOf<String>()
        if (audio) needed.add(RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) needed.add(POST_NOTIFICATIONS)
        val missing = needed.filter { checkSelfPermission(it) != PERMISSION_GRANTED }
        if (missing.isEmpty()) capture() else requestPermissions(missing.toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(id: Int, names: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(id, names, results)
        if (id == 1) {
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
        IntentIntegrator.parseActivityResult(id, result, data)?.let { scan ->
            scan.contents?.let { connect(it) }
            return
        }
        if (id != 3 || result != RESULT_OK || data == null) return
        val host = origin ?: return
        val cookie = CookieManager.getInstance().getCookie(host)?.split(";")?.map { it.trim() }
            ?.firstOrNull { it.startsWith("reflex_session=") } ?: return toast("Pair again before sharing")
        val code = (10000000 + SecureRandom().nextInt(90000000)).toString()
        startForegroundService(Intent(this, MirrorService::class.java)
            .putExtra("grant", data).putExtra("cookie", cookie).putExtra("host", host)
            .putExtra("control", control).putExtra("audio", audio).putExtra("code", code))
        toast("On your Mac open Reflex web → Desktops → Android. Enter $code")
    }

    override fun onBackPressed() { if (web.canGoBack()) web.goBack() else super.onBackPressed() }
    override fun onResume() { super.onResume(); refresh.run() }
    override fun onPause() { handler.removeCallbacks(refresh); super.onPause() }
    override fun onDestroy() { files?.onReceiveValue(null); web.destroy(); super.onDestroy() }
}
