package dev.reflex.phone.ui

import android.app.Activity
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.core.graphics.drawable.toDrawable
import org.json.JSONArray
import org.json.JSONObject

@Immutable
data class ReflexAppPreferences(
    val appearance: String = "system",       // system | light | dark
    val terminalTheme: String = "Auto",      // Auto | Tokyo Night | ...
    val terminalFontSize: Float = 12f,       // 8.5..22
    val scaleObserver: Boolean = true,       // true = On, false = Pan 1:1
    val keyboardScale: String = "normal",    // compact | normal | tall
    val keyCalloutPopup: Boolean = true,
    val haptics: Boolean = true,
    val keyRepeat: Boolean = true,
    val cornerFlicks: Boolean = false,
    val hardwareUppercase: Boolean = true,
    val optimisticEcho: Boolean = true,
    val useImagesForRouting: Boolean = true,
)

data class NativeHostActions(
    val pairedOrigin: String?,
    val alertsEnabled: Boolean,
    val accessibilityReady: Boolean,
    val openFeedSignal: Int = 0,
    val appPrefs: ReflexAppPreferences = ReflexAppPreferences(),
    val onUpdatePrefs: (ReflexAppPreferences) -> Unit = {},
    val onScanPairQr: () -> Unit,
    val onOpenQrImage: () -> Unit,
    val onPastePairLink: () -> Unit,
    val onSignOut: () -> Unit = {},
    val onToggleAlerts: () -> Unit,
    val onOpenAccessibilitySettings: () -> Unit,
    val onPickImageForUpload: (onPicked: (name: String, dataUrl: String, preview: String) -> Unit) -> Unit = {},
    val onSwitchToLegacyWebView: () -> Unit,
    val webChromeClient: () -> WebChromeClient,
    val hasHardwareKeyboard: () -> Boolean,
    val onPageCreated: (WebView, String) -> Unit,
    val onPageReady: (WebView) -> Unit,
    val onPageClosed: (WebView) -> Unit,
    val onPhoneMenu: () -> Unit,
    val onOpenLink: (android.net.Uri) -> Unit,
)

private enum class Tab { AGENTS, FEED, DESKTOPS, PROFILES, SETTINGS }

@Composable
fun ReflexWorkspaceApp(activity: Activity, bridge: ReflexCoreBridge, host: NativeHostActions) {
    val ws by bridge.workspace.collectAsState()
    val mobile = rememberMobileHost(activity)
    var tab by remember(host.pairedOrigin) { mutableStateOf(Tab.AGENTS) }
    var previous by remember(host.pairedOrigin) { mutableStateOf(Tab.AGENTS) }
    var overlay by remember(host.pairedOrigin) { mutableStateOf<WebRoute?>(null) }
    var immersive by remember(tab) { mutableStateOf(false) }

    fun select(next: Tab) {
        if (next == tab) return
        activity.window.insetsController?.hide(WindowInsets.Type.ime())
        if (tab != Tab.FEED) previous = tab
        tab = next
    }

    LaunchedEffect(host.openFeedSignal) {
        if (host.openFeedSignal > 0 && host.pairedOrigin != null) {
            overlay = null
            select(Tab.FEED)
        }
    }
    LaunchedEffect(ws.toastMessage) {
        ws.toastMessage?.let {
            Toast.makeText(activity, it, Toast.LENGTH_SHORT).show()
            bridge.clearToast()
        }
    }
    MeniscusTheme(mode = MeniscusThemeMode.fromPref(host.appPrefs.appearance)) {
        val palette = LocalMeniscus.current
        val dark = palette.isDark
        SideEffect {
            val bg = if (immersive) android.graphics.Color.BLACK else palette.canvasBg.toArgb()
            activity.window.setBackgroundDrawable(bg.toDrawable())
            activity.window.decorView.setBackgroundColor(bg)
            activity.findViewById<android.view.ViewGroup>(android.R.id.content)?.getChildAt(0)?.setBackgroundColor(bg)
            val flags = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            activity.window.insetsController?.setSystemBarsAppearance(if (immersive || dark) 0 else flags, flags)
        }
        val origin = host.pairedOrigin
        if (origin == null) {
            val snapshot = JSONObject().put("screen", "pairing").put("dark", dark).put("connected", false)
                .put("pairingActions", JSONArray(listOf("scan", "image", "paste", "classic")))
            mobile.Screen("pairing", snapshot.toString(), Modifier.fillMaxSize()) { action ->
                if (action.optString("type") == "pairing") when (action.optString("id")) {
                    "scan" -> host.onScanPairQr()
                    "image" -> host.onOpenQrImage()
                    "paste" -> host.onPastePairLink()
                    "classic" -> host.onSwitchToLegacyWebView()
                }
            }
            return@MeniscusTheme
        }

        val composer = rememberComposer(origin, host, bridge, ws)
        val vertical = LocalConfiguration.current.run { screenWidthDp >= 700 && screenWidthDp > screenHeightDp }
        val showTabs = tab != Tab.FEED && !immersive && overlay == null
        val route = overlay ?: when (tab) {
            Tab.FEED -> WebRoute("feed")
            Tab.DESKTOPS -> WebRoute("desktops")
            else -> null
        }
        fun openOverlay(route: WebRoute) {
            activity.window.insetsController?.hide(WindowInsets.Type.ime())
            overlay = route
        }
        fun openTerminal(pane: String) {
            bridge.selectAgentPane(pane)
            openOverlay(WebRoute("terminal", pane))
        }
        fun dismiss() {
            immersive = false
            if (overlay != null) overlay = null else select(previous)
        }
        Box(Modifier.fillMaxSize().background(palette.canvasBg)) {
            // Keep the same WebView instance alive through rotation and fullscreen changes.
            Box(Modifier.fillMaxSize().padding(
                start = if (showTabs && vertical) 64.dp else 0.dp,
                bottom = if (showTabs && !vertical) 66.dp else 0.dp,
            )) {
                if (route != null) {
                    key(origin, route) {
                        PairedWebSurface(origin, route, host,
                            onClose = ::dismiss,
                            onImmersive = { immersive = it },
                            onSelected = bridge::selectAgentPane,
                            onCreated = { pane ->
                                bridge.refreshNow()
                                if (pane.isBlank()) dismiss() else openTerminal(pane)
                            },
                        )
                    }
                } else when (tab) {
                    Tab.AGENTS -> mobile.Screen("agents", ws.mobileAgents(dark, composer.snapshot), Modifier.fillMaxSize()) { action ->
                        if (!composer.handle(action)) {
                            bridge.handleAgentAction(action, ::openTerminal, { openOverlay(WebRoute("new")) })
                        }
                    }
                    Tab.PROFILES -> ProfilesScreen(ws, bridge, mobile) { openOverlay(WebRoute("new", it)) }
                    Tab.SETTINGS -> mobile.Screen("settings", host.mobileSettings(ws, dark), Modifier.fillMaxSize(), dispatch = host::handleSetting)
                    else -> Unit
                }
            }
            // Feed owns the full viewport. Preserve the underlying tab and its
            // mounted icons so Back can reveal the bar on the very first frame.
            val active = if (tab == Tab.FEED) previous else tab
            val nav = JSONObject().put("screen", "navigation").put("active", active.name.lowercase())
                .put("connected", ws.connected).put("vertical", vertical).put("dark", dark)
                .put("questions", ws.livePrompts.size).put("feed", ws.feedOpen ?: 0)
                .put("streaming", ws.desktopRunning)
            val modifier = if (vertical) Modifier.fillMaxHeight().width(64.dp)
                // Paint to the edge. Keep labels above the gesture handle
                // and leave at least 48 dp for each tab after RN padding.
                else Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(66.dp)
                    .background(palette.surfaceCard).padding(bottom = 5.dp)
            mobile.Screen("navigation", nav.toString(), modifier, visible = showTabs) { action ->
                if (action.optString("type") == "tab") {
                    Tab.entries.find { it.name.lowercase() == action.optString("id") }?.let(::select)
                }
            }
        }
    }
}
