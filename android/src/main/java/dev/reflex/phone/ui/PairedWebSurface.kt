package dev.reflex.phone.ui

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.ui.unit.dp
import android.view.KeyEvent
import android.view.ViewGroup.LayoutParams
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.delay
import org.json.JSONObject

private fun ReflexAppPreferences.terminalOptions(dark: Boolean) = JSONObject()
    .put("appearance", if (dark) "dark" else "light").put("theme", terminalTheme)
    .put("font", terminalFontSize).put("observer", scaleObserver).put("scale", keyboardScale)
    .put("haptics", haptics).put("preview", keyCalloutPopup).put("repeat", keyRepeat)
    .put("flicks", cornerFlicks).put("uppercase", hardwareUppercase)
    .put("echo", optimisticEcho).toString()

internal data class WebRoute(val surface: String, val argument: String = "") {
    fun location(): String = when (surface) {
        "terminal" -> "#terminal/${Uri.encode(argument)}"
        "feed", "desktops" -> "&reflexHost=$surface#$surface"
        "new" -> "&reflexHost=new" + if (argument.isBlank()) "" else "&profile=${Uri.encode(argument)}"
        else -> error("Unknown web route")
    }
}

// Android's cookie store holds the paired session. Neither the URL nor the
// message bridge carries a credential. Only the paired top-level page can act.
@Composable
internal fun PairedWebSurface(
    origin: String,
    route: WebRoute,
    host: NativeHostActions,
    onClose: () -> Unit,
    onImmersive: (Boolean) -> Unit,
    onSelected: (String) -> Unit,
    onCreated: (String) -> Unit,
) {
    val palette = LocalMeniscus.current
    val dark = palette.isDark
    var failed by remember { mutableStateOf(!origin.startsWith("https://")) }
    var attempt by remember { mutableStateOf(0) }
    var ready by remember(attempt) { mutableStateOf(false) }
    var active by remember { mutableStateOf<WebView?>(null) }
    var terminal by remember { mutableStateOf(route.surface == "terminal") }
    BackHandler {
        val page = active
        if (page == null || !ready || failed || route.surface == "terminal") onClose()
        else page.evaluateJavascript("window.reflexHostBack?.()", null)
    }
    if (failed) {
        Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically)) {
            Text("Couldn’t open ${route.surface} on your Mac.", color = LocalMeniscus.current.ink)
            Text("Check your connection or update Reflex on the Mac. Older versions can use the classic web app.",
                color = LocalMeniscus.current.inkMuted)
            Button(onClick = { attempt++; failed = !origin.startsWith("https://") }) { Text("Retry") }
            Button(onClick = host.onSwitchToLegacyWebView) { Text("Open Classic Web App") }
            Button(onClick = onClose) { Text("Back") }
        }
        return
    }
    LaunchedEffect(ready, attempt) {
        if (!ready) {
            delay(12_000)
            failed = true
        }
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { context ->
                object : WebView(context) {
                    // Android can request its IME even for inputmode=none when
                    // "Show virtual keyboard" is enabled for a Bluetooth keyboard.
                    // Hardware input below goes directly to the terminal.
                    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? =
                        if (terminal && host.hasHardwareKeyboard()) null else super.onCreateInputConnection(outAttrs)

                    // Chromium consumes hardware keys before the standard View key
                    // listener. Keep KeyDeck modifiers, deferring text fields to Chromium.
                    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                        if (!terminal || !ready || event.action != KeyEvent.ACTION_DOWN ||
                            !url.orEmpty().startsWith("$origin/")) return super.dispatchKeyEvent(event)
                        val bytes = KeyDeckEncoder.hardwareInput(event) ?: return super.dispatchKeyEvent(event)
                        val key = KeyEvent(event)
                        evaluateJavascript("window.reflexTerminalInput?.(${JSONObject.quote(bytes)})") { sent ->
                            if (sent != "true" && isAttachedToWindow) super.dispatchKeyEvent(key)
                        }
                        return true
                    }
                }.apply {
                    alpha = 0f
                    setBackgroundColor(palette.canvasBg.toArgb())
                    // Chromium uses the layout parameters to decide whether the
                    // document should grow to fit content or fill its viewport.
                    layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
                    settings.apply {
                        javaScriptEnabled = true
                        domStorageEnabled = true
                        allowFileAccess = false
                        allowContentAccess = false
                        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                        mediaPlaybackRequiresUserGesture = false
                        userAgentString += " ReflexAndroid"
                    }
                    active = this
                    host.onPageCreated(this, origin)
                    webChromeClient = host.webChromeClient()
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                            if (!request.isForMainFrame) return false
                            val target = request.url
                            if ("${target.scheme}://${target.authority}" == origin) return false
                            if (request.hasGesture() && view.url.orEmpty().startsWith("$origin/")) {
                                if (target.scheme == "reflex-app" && target.host == "phone") host.onPhoneMenu()
                                else if (target.scheme in setOf("https", "http")) host.onOpenLink(target)
                            }
                            return true
                        }

                        override fun onPageFinished(view: WebView, url: String) {
                            if (active === view && url.startsWith("$origin/")) host.onPageReady(view)
                        }

                        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                            if (active === view && request.isForMainFrame) failed = true
                        }

                        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                            if (active === view && request.isForMainFrame) failed = true
                        }
                    }
                    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                        var awaitingFrame = false
                        WebViewCompat.addWebMessageListener(this, "ReflexTerminal", setOf(origin)) {
                                view, message, _, mainFrame, _ ->
                            if (!mainFrame || active !== view) return@addWebMessageListener
                            val state = runCatching { JSONObject(message.data!!) }.getOrNull()
                                ?: return@addWebMessageListener
                            if (route.surface == "terminal") {
                                if (!state.has("pane")) return@addWebMessageListener
                                val next = state.optString("pane")
                                if (next.isBlank()) onClose() else onSelected(next)
                            } else {
                                if (state.optString("surface") != route.surface) return@addWebMessageListener
                                when (state.optString("event")) {
                                    "exit" -> onClose()
                                    "created" -> if (route.surface == "new") onCreated(state.optString("pane"))
                                    "ready", "state" -> {
                                        terminal = state.optBoolean("terminal")
                                        onImmersive(terminal || state.optBoolean("streaming"))
                                    }
                                    else -> return@addWebMessageListener
                                }
                            }
                            // The bridge can report ready before Chromium has drawn
                            // the themed page. Keep the canvas visible until it can.
                            if (!ready && !awaitingFrame) {
                                awaitingFrame = true
                                view.postVisualStateCallback(0L, object : WebView.VisualStateCallback() {
                                    override fun onComplete(requestId: Long) {
                                        if (active !== view || failed) return
                                        view.requestFocus()
                                        ready = true
                                    }
                                })
                            }
                        }
                        val options = Uri.encode(host.appPrefs.terminalOptions(dark))
                        loadUrl("$origin/?terminalPrefs=$options${route.location()}")
                    } else failed = true
                }
            },
            update = {
                it.setBackgroundColor(palette.canvasBg.toArgb())
                it.alpha = if (ready) 1f else 0f
            },
            onRelease = { view ->
                if (active === view) active = null
                host.onPageClosed(view)
                if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                    WebViewCompat.removeWebMessageListener(view, "ReflexTerminal")
                }
                view.stopLoading()
                view.destroy()
            },
        )
        if (!ready) CircularProgressIndicator()
    }
}
