package dev.reflex.phone.ui

import android.app.Activity
import android.view.HapticFeedbackConstants
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowInsetsController
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.focusable
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.ListAlt
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.automirrored.rounded.ScreenShare
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.AlternateEmail
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.AttachFile
import androidx.compose.material.icons.rounded.CheckCircleOutline
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.DesktopMac
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Keyboard
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardHide
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.PersonOutline
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.SmartDisplay
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.drawable.toDrawable
import dev.reflex.phone.Finder
import dev.reflex.phone.R
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

enum class ReflexTab(val label: String, val icon: ImageVector) {
    AGENTS("Agents", Icons.AutoMirrored.Rounded.ListAlt),
    FEED("Feed", Icons.Rounded.SmartDisplay),
    MACS("Macs", Icons.Rounded.DesktopMac),
    PROFILES("Profiles", Icons.Rounded.PersonOutline),
    SETTINGS("Settings", Icons.Rounded.Settings),
}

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
    val isSharing: Boolean,
    val shareCode: String?,
    val shareJoined: Boolean,
    val alertsEnabled: Boolean,
    val accessibilityReady: Boolean,
    val openFeedSignal: Int = 0,
    val appPrefs: ReflexAppPreferences = ReflexAppPreferences(),
    val onUpdatePrefs: (ReflexAppPreferences) -> Unit = {},
    val onScanPairQr: () -> Unit,
    val onOpenQrImage: () -> Unit,
    val onPastePairLink: () -> Unit,
    val onSignOut: () -> Unit = {},
    val onScanShareQr: () -> Unit,
    val onShareWithPin: () -> Unit,
    val onStopSharing: () -> Unit,
    val onToggleAlerts: () -> Unit,
    val onOpenAccessibilitySettings: () -> Unit,
    val onPlayNativeFeedVideo: (FeedItemModel) -> Unit,
    val onPickImageForUpload: (onPicked: (name: String, dataUrl: String, preview: ImageBitmap?) -> Unit) -> Unit = {},
    val onSwitchToLegacyWebView: () -> Unit,
    val onStartVoiceDictation: (onResult: (String) -> Unit) -> Unit,
    val desktopWebChromeClient: () -> WebChromeClient = { WebChromeClient() },
)

@Composable
fun ReflexWorkspaceApp(
    activity: Activity,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
) {
    var activeTab by remember { mutableStateOf(ReflexTab.AGENTS) }
    var returnTab by remember { mutableStateOf(ReflexTab.AGENTS) }
    var openTerminalPane by remember { mutableStateOf<String?>(null) }
    var showNewSessionSheet by remember { mutableStateOf(false) }
    var newSheetInitialTab by remember { mutableStateOf("spawn") }
    var newSheetPresetHarness by remember { mutableStateOf<String?>(null) }

    BackHandler(enabled = activeTab == ReflexTab.FEED) { activeTab = returnTab }
    val ws by bridge.workspace.collectAsState()
    val terminal by bridge.terminal.collectAsState()
    val feed by bridge.feed.collectAsState()

    val themeMode = remember(host.appPrefs.appearance) {
        MeniscusThemeMode.fromPref(host.appPrefs.appearance)
    }

    val postureState = rememberFoldPostureState(
        activity = activity,
        overridePosture = null,
        matchDeviceShape = false,
    )

    LaunchedEffect(host.openFeedSignal) {
        if (host.openFeedSignal > 0 && host.pairedOrigin != null) {
            openTerminalPane = null
            bridge.detachTerminal()
            bridge.closeActiveDesktop()
            if (activeTab != ReflexTab.FEED) returnTab = activeTab
            activeTab = ReflexTab.FEED
        }
    }

    LaunchedEffect(ws.toastMessage) {
        if (ws.toastMessage != null) {
            delay(2_600)
            bridge.clearToast()
        }
    }

    MeniscusTheme(mode = themeMode) {
        val p = LocalMeniscus.current

        SideEffect {
            val streaming = ws.activeDesktopUrl != null
            val bgArgb = if (streaming) android.graphics.Color.BLACK else p.canvasBg.toArgb()
            activity.window.setBackgroundDrawable(bgArgb.toDrawable())
            activity.window.decorView.setBackgroundColor(bgArgb)
            activity.findViewById<android.view.ViewGroup>(android.R.id.content)?.getChildAt(0)?.setBackgroundColor(bgArgb)
            val lightFlag = if (streaming || p.isDark) 0 else (
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                )
            activity.window.insetsController?.setSystemBarsAppearance(
                lightFlag,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
            )
        }

        if (host.pairedOrigin == null) {
            PairYourMacOnboarding(host = host)
            return@MeniscusTheme
        }

        val needsYouCount = ws.livePrompts.size
        val unreadFeedCount = remember(feed) { feed.count { it.unread || it.isActionableAsk } }
        val anyDesktopRunning = remember(ws.desktops) { ws.desktops.any { it.phase == "running" } }
        val fullscreenDesktopActive = ws.activeDesktopUrl != null

        fun openAgentTerminal(paneId: String) {
            bridge.selectAgentPane(paneId)
            openTerminalPane = paneId
        }

        fun closeAgentTerminal() {
            openTerminalPane = null
            bridge.detachTerminal()
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(p.canvasBg),
        ) {
            when {
                fullscreenDesktopActive -> {
                    BackHandler(enabled = true) { bridge.closeActiveDesktop() }
                    EmbeddedDesktopViewer(
                        window = activity.window,
                        url = ws.activeDesktopUrl!!,
                        machineName = ws.activeDesktopName ?: "Mac",
                        machineId = ws.activeDesktopMachineId,
                        chromeClientFactory = host.desktopWebChromeClient,
                        onBack = { bridge.closeActiveDesktop() },
                        onStop = { id -> bridge.stopDesktop(id) },
                    )
                }

                openTerminalPane != null -> {
                    BackHandler(enabled = true) { closeAgentTerminal() }
                    SessionTerminalOverlay(
                        paneId = openTerminalPane!!,
                        ws = ws,
                        terminal = terminal,
                        postureState = postureState,
                        bridge = bridge,
                        host = host,
                        onSwitchPane = { nextPane -> openAgentTerminal(nextPane) },
                        onCloseOverlay = { closeAgentTerminal() },
                    )
                }

                else -> {
                    Column(modifier = Modifier.fillMaxSize()) {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth()
                                .clipToBounds(),
                        ) {
                            when (activeTab) {
                                ReflexTab.AGENTS -> AgentsScreen(
                                    ws = ws,
                                    host = host,
                                    bridge = bridge,
                                    onOpenAgent = { openAgentTerminal(it) },
                                    onOpenNewSheet = { tab, preset ->
                                        newSheetInitialTab = tab
                                        newSheetPresetHarness = preset
                                        showNewSessionSheet = true
                                    },
                                    onOpenPhoneShare = { activeTab = ReflexTab.MACS },
                                )

                                ReflexTab.FEED -> FeedScreen(
                                    items = feed,
                                    onBack = { activeTab = returnTab },
                                    bridge = bridge,
                                    host = host,
                                    onPlayNativeVideo = { host.onPlayNativeFeedVideo(it) },
                                    onOpenAgentTerminal = { pane -> openAgentTerminal(pane) },
                                )

                                ReflexTab.MACS -> DesktopsScreen(
                                    ws = ws,
                                    host = host,
                                    bridge = bridge,
                                )

                                ReflexTab.PROFILES -> ProfilesScreen(
                                    ws = ws,
                                    bridge = bridge,
                                    onLaunchProfile = { profileName ->
                                        newSheetInitialTab = "spawn"
                                        newSheetPresetHarness = profileName
                                        showNewSessionSheet = true
                                    },
                                )

                                ReflexTab.SETTINGS -> SettingsScreen(
                                    ws = ws,
                                    host = host,
                                    onUpdatePrefs = host.onUpdatePrefs,
                                )
                            }
                        }

                        ReflexBottomNavBar(
                            activeTab = activeTab,
                            needsYouCount = needsYouCount,
                            unreadFeedCount = unreadFeedCount,
                            anyDesktopRunning = anyDesktopRunning,
                            onSelect = { tab ->
                                if (activeTab != ReflexTab.FEED) returnTab = activeTab
                                activeTab = tab
                                if (tab == ReflexTab.PROFILES && ws.profiles.isEmpty() && !ws.profilesLoading) {
                                    bridge.fetchProfiles()
                                }
                            },
                        )
                    }
                }
            }

            AnimatedVisibility(
                visible = ws.toastMessage != null,
                enter = fadeIn() + slideInVertically { -20 },
                exit = fadeOut() + slideOutVertically { -20 },
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = 12.dp, start = 20.dp, end = 20.dp),
            ) {
                ws.toastMessage?.let { msg ->
                    Box(
                        modifier = Modifier
                            .meniscusGlass(RoundedCornerShape(999.dp), elevation = 10.dp)
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                    ) {
                        Text(
                            text = msg,
                            color = p.ink,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            if (showNewSessionSheet) {
                NewOrResumeSessionSheet(
                    ws = ws,
                    bridge = bridge,
                    initialTab = newSheetInitialTab,
                    presetHarness = newSheetPresetHarness,
                    onDismiss = { showNewSessionSheet = false },
                    onPaneOpened = { pane ->
                        showNewSessionSheet = false
                        openAgentTerminal(pane)
                    },
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Shared Visual Primitives
// ---------------------------------------------------------------------------

@DrawableRes
internal fun harnessDrawableRes(harness: String): Int {
    return when (harness.lowercase().substringBefore('[').trim()) {
        "agy" -> R.drawable.logo_agy
        "claude" -> R.drawable.logo_claude
        "codex" -> R.drawable.logo_codex
        "pi", "pi-fabric" -> R.drawable.logo_pi
        "opencode" -> R.drawable.logo_opencode
        "amp" -> R.drawable.logo_amp
        else -> R.drawable.reflex
    }
}

@Composable
fun HarnessLogoTile(
    harness: String,
    modifier: Modifier = Modifier,
    size: Dp = 26.dp,
    cornerRadius: Dp = 8.dp,
) {
    val p = LocalMeniscus.current
    val base = harness.lowercase().substringBefore('[').trim()
    val res = harnessDrawableRes(base)
    val shape = RoundedCornerShape(cornerRadius)
    val tileBg = when {
        base == "codex" -> Color.White
        p.isDark -> Color(0xFF1F222D)
        else -> Color(0xFFECEEF4)
    }
    Box(
        modifier = modifier
            .size(size)
            .clip(shape)
            .background(tileBg)
            .border(0.75.dp, p.line, shape),
        contentAlignment = Alignment.Center,
    ) {
        Image(
            painter = painterResource(res),
            contentDescription = base.ifBlank { "Reflex" },
            contentScale = ContentScale.Fit,
            modifier = Modifier
                .fillMaxSize()
                .padding(if (base == "codex") 2.dp else 3.5.dp),
        )
    }
}

@Composable
private fun ProfilePill(
    profile: String,
    harness: String,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    val tint = profileTint(harness, p.isDark)
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(tint.copy(alpha = if (p.isDark) 0.18f else 0.12f))
            .border(0.5.dp, tint.copy(alpha = 0.28f), RoundedCornerShape(999.dp))
            .padding(horizontal = 6.5.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Icon(Icons.Rounded.Person, contentDescription = null, tint = tint, modifier = Modifier.size(10.5.dp))
        Text("[$profile]", color = tint, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
private fun MachineBadge(
    machine: String,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(6.dp))
            .background(p.toneRemote.copy(alpha = if (p.isDark) 0.18f else 0.12f))
            .border(0.5.dp, p.toneRemote.copy(alpha = 0.34f), RoundedCornerShape(6.dp))
            .padding(horizontal = 6.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Icon(Icons.Rounded.Computer, contentDescription = null, tint = p.toneRemote, modifier = Modifier.size(10.5.dp))
        Text(machine, color = p.toneRemote, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

private fun statusWord(status: String): String = when (status.lowercase()) {
    "blocked", "ask" -> "Needs you"
    "working", "running" -> "Working"
    "done", "ready" -> "Done"
    else -> "Idle"
}

private fun statusSortOrder(status: String): Int = when (status.lowercase()) {
    "blocked", "ask" -> 0
    "working", "running" -> 1
    "done", "ready" -> 2
    else -> 3
}

// ---------------------------------------------------------------------------
// Unpaired Onboarding Screen
// ---------------------------------------------------------------------------

@Composable
private fun PairYourMacOnboarding(host: NativeHostActions) {
    val p = LocalMeniscus.current
    val primaryFill = if (p.isDark) Color(0xFF9DB6FF) else Color(0xFF2E5FE8)
    val primaryInk = if (p.isDark) Color(0xFF0B0B0E) else Color.White
    val secondaryFill = if (p.isDark) Color(0xFF1F212B) else Color(0xFFE6E9F2)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(p.canvasBg),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 460.dp)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 28.dp, vertical = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(196.dp),
                contentAlignment = Alignment.Center,
            ) {
                AndroidView(
                    factory = { ctx ->
                        FrameLayout(ctx).apply {
                            addView(Finder(ctx, true), MATCH_PARENT, MATCH_PARENT)
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                )
                Image(
                    painter = painterResource(R.drawable.reflex),
                    contentDescription = "Reflex",
                    modifier = Modifier
                        .size(76.dp)
                        .clip(RoundedCornerShape(20.dp)),
                )
            }

            Spacer(Modifier.height(6.dp))

            Text(
                text = "Pair your Mac",
                color = p.ink,
                fontSize = 29.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.7).sp,
                textAlign = TextAlign.Center,
            )

            Spacer(Modifier.height(10.dp))

            Text(
                text = "Connect both devices to Tailscale. On your Mac, open Reflex and choose Desktops → Connect Phone.",
                color = p.inkMuted,
                fontSize = 15.sp,
                lineHeight = 21.sp,
                textAlign = TextAlign.Center,
            )

            Spacer(Modifier.height(24.dp))

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(primaryFill)
                    .clickable { host.onScanPairQr() },
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.QrCodeScanner, contentDescription = null, tint = primaryInk, modifier = Modifier.size(19.dp))
                Spacer(Modifier.width(8.dp))
                Text("Scan QR code", color = primaryInk, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
            }

            Spacer(Modifier.height(10.dp))

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(secondaryFill)
                    .border(0.75.dp, p.line, RoundedCornerShape(16.dp))
                    .clickable { host.onOpenQrImage() },
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.Image, contentDescription = null, tint = p.ink, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Open QR image", color = p.ink, fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold)
            }

            Spacer(Modifier.height(6.dp))

            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(12.dp))
                    .clickable { host.onPastePairLink() }
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(Icons.Rounded.Link, contentDescription = null, tint = p.toneWorking, modifier = Modifier.size(17.dp))
                Text("Paste pairing link", color = p.toneWorking, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            }

            Spacer(Modifier.height(4.dp))

            Text(
                text = "Open Classic Web App",
                color = p.inkDim,
                fontSize = 12.5.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable { host.onSwitchToLegacyWebView() }
                    .padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
    }
}

// ---------------------------------------------------------------------------
// Floating Glass 5-Tab Bottom Navigation Bar
// ---------------------------------------------------------------------------

@Composable
private fun ReflexBottomNavBar(
    activeTab: ReflexTab,
    needsYouCount: Int,
    unreadFeedCount: Int,
    anyDesktopRunning: Boolean,
    onSelect: (ReflexTab) -> Unit,
) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    val activePillBg = if (p.isDark) Color(0x2E5C8CFF) else Color(0x1F3B6CF6)

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(60.dp)
                .meniscusGlass(
                    shape = RoundedCornerShape(999.dp),
                    fill = if (p.isDark) Color(0xE0141720) else Color(0xF2FFFFFF),
                    elevation = 14.dp,
                )
                .padding(horizontal = 6.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ReflexTab.entries.forEach { tab ->
                val selected = tab == activeTab
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (selected) activePillBg else Color.Transparent)
                        .clickable {
                            view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                            onSelect(tab)
                        },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Box(contentAlignment = Alignment.TopEnd) {
                        Icon(
                            imageVector = tab.icon,
                            contentDescription = tab.label,
                            tint = if (selected) p.toneWorking else p.inkMuted,
                            modifier = Modifier
                                .padding(horizontal = 6.dp, vertical = 1.dp)
                                .size(21.dp),
                        )
                        when {
                            tab == ReflexTab.AGENTS && needsYouCount > 0 -> {
                                NavCountBadge(needsYouCount, p.toneBlocked, Color(0xFF141418))
                            }
                            tab == ReflexTab.FEED && unreadFeedCount > 0 -> {
                                NavCountBadge(unreadFeedCount, p.toneWorking, Color.White)
                            }
                            tab == ReflexTab.MACS && anyDesktopRunning -> {
                                Box(
                                    modifier = Modifier
                                        .size(7.dp)
                                        .clip(CircleShape)
                                        .background(p.toneDone),
                                )
                            }
                        }
                    }
                    Text(
                        text = tab.label,
                        color = if (selected) p.toneWorking else p.inkMuted,
                        fontSize = 10.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun NavCountBadge(
    count: Int,
    background: Color,
    contentColor: Color,
) {
    val label = if (count > 99) "99+" else count.toString()
    Box(
        modifier = Modifier
            .height(16.dp)
            .widthIn(min = 16.dp)
            .clip(CircleShape)
            .background(background)
            .padding(horizontal = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            color = contentColor,
            fontSize = 9.5.sp,
            fontWeight = FontWeight.Bold,
            lineHeight = 10.sp,
        )
    }
}

// ---------------------------------------------------------------------------
// 1. AGENTS SCREEN (Dynamic Fade-Edge Pills + `📎` Image & `@` Machine Ask)
// ---------------------------------------------------------------------------

private data class TreeAgentRow(
    val agent: AgentModel,
    val depth: Int,
)

@Composable
private fun AgentsScreen(
    ws: WorkspaceSnapshot,
    host: NativeHostActions,
    bridge: ReflexCoreBridge,
    onOpenAgent: (String) -> Unit,
    onOpenNewSheet: (tab: String, presetHarness: String?) -> Unit,
    onOpenPhoneShare: () -> Unit,
) {
    val p = LocalMeniscus.current
    var searchQuery by remember { mutableStateOf("") }
    var filterHarness by remember { mutableStateOf("all") }
    var filterMachine by remember { mutableStateOf("all") }
    var filterStatus by remember { mutableStateOf("all") }
    var armedClosePane by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(armedClosePane) {
        if (armedClosePane != null) {
            delay(3_500)
            armedClosePane = null
        }
    }

    val workingCount = remember(ws.agents) { ws.agents.count { it.status == "working" } }
    val harnesses = remember(ws.agents) {
        ws.agents.map { it.baseHarness }.filter { it.isNotBlank() }.distinct().sorted()
    }
    val machines = remember(ws.agents, ws.knownMachines) {
        (ws.agents.mapNotNull { it.remoteHost } + ws.knownMachines).filter { it.isNotBlank() }.distinct().sorted()
    }

    val treeRows = remember(ws.agents, searchQuery, filterHarness, filterMachine, filterStatus) {
        val needle = searchQuery.trim().lowercase()
        val filtered = ws.agents.filter { a ->
            if (filterHarness != "all" && a.baseHarness != filterHarness) return@filter false
            if (filterMachine == "local" && a.remoteHost != null) return@filter false
            if (filterMachine != "all" && filterMachine != "local" && a.remoteHost != filterMachine) return@filter false
            if (filterStatus != "all" && a.status != filterStatus) return@filter false
            if (needle.isNotEmpty()) {
                val hay = "${a.displayTitle} ${a.harness} ${a.profile.orEmpty()} ${a.cwd} ${a.repo} ${a.remoteHost.orEmpty()}".lowercase()
                if (needle !in hay) return@filter false
            }
            true
        }.sortedBy { statusSortOrder(it.status) }

        val listedIds = filtered.map { it.id }.toSet()
        fun validParent(a: AgentModel): String? =
            a.parent?.takeIf { it != a.id && it in listedIds }

        val result = mutableListOf<TreeAgentRow>()
        val placed = mutableSetOf<String>()
        fun place(a: AgentModel, depth: Int) {
            if (!placed.add(a.id)) return
            result.add(TreeAgentRow(a, depth.coerceAtMost(3)))
            filtered.filter { validParent(it) == a.id }.forEach { child ->
                place(child, depth + 1)
            }
        }
        filtered.filter { validParent(it) == null }.forEach { place(it, 0) }
        filtered.forEach { place(it, 0) }
        result
    }

    val hasActiveFilter = searchQuery.isNotBlank() ||
        filterHarness != "all" ||
        filterMachine != "all" ||
        filterStatus != "all"

    Column(modifier = Modifier.fillMaxSize()) {
        // Top Header Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Image(
                painter = painterResource(R.drawable.reflex),
                contentDescription = "Reflex",
                modifier = Modifier
                    .size(28.dp)
                    .clip(RoundedCornerShape(8.dp)),
            )
            Text(
                text = "Reflex",
                color = p.ink,
                fontSize = 20.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = (-0.4).sp,
            )

            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.line, RoundedCornerShape(999.dp))
                    .padding(horizontal = 10.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                AgentBead(
                    status = when {
                        !ws.connected && ws.loading -> "working"
                        !ws.connected -> "idle"
                        workingCount > 0 -> "working"
                        else -> "done"
                    },
                    size = 6.dp,
                )
                Text(
                    text = when {
                        !ws.connected && ws.loading -> "Connecting…"
                        !ws.connected -> "Offline"
                        workingCount > 0 -> "$workingCount working"
                        else -> "${ws.agents.size} live"
                    },
                    color = p.inkMuted,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                )
            }

            Spacer(Modifier.weight(1f))

            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(if (host.isSharing) p.toneDone.copy(alpha = 0.2f) else p.surfaceCard)
                    .border(0.75.dp, if (host.isSharing) p.toneDone.copy(alpha = 0.55f) else p.line, CircleShape)
                    .clickable { onOpenPhoneShare() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ScreenShare,
                    contentDescription = "Share phone screen",
                    tint = if (host.isSharing) p.toneDone else p.inkMuted,
                    modifier = Modifier.size(17.dp),
                )
            }

            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.line, CircleShape)
                    .clickable { bridge.refreshNow() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.Refresh, contentDescription = "Refresh", tint = p.inkMuted, modifier = Modifier.size(17.dp))
            }
        }

        // Scrollable Content
        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!ws.connected && !ws.loading && !ws.errorMessage.isNullOrBlank()) {
                item(key = "offline-banner") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(p.surfaceCard)
                            .border(1.dp, p.toneDanger.copy(alpha = 0.45f), RoundedCornerShape(14.dp))
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(Icons.Rounded.WarningAmber, contentDescription = null, tint = p.toneDanger, modifier = Modifier.size(18.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Can't reach ${ws.hostLabel.ifBlank { "Mac" }}", color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                            Text(ws.errorMessage, color = p.inkMuted, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(p.toneWorking)
                                .clickable { bridge.refreshNow() }
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Text("Retry", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }

            // Search bar
            if (ws.agents.isNotEmpty() || searchQuery.isNotEmpty()) {
                item(key = "search") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(42.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(p.surfaceCard)
                            .border(0.75.dp, p.line, RoundedCornerShape(12.dp))
                            .padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(Icons.Rounded.Search, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(18.dp))
                        Box(modifier = Modifier.weight(1f)) {
                            if (searchQuery.isEmpty()) {
                                Text(
                                    text = "Search agents, harnesses, folders, or Macs…",
                                    color = p.inkMuted,
                                    fontSize = 13.5.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            BasicTextField(
                                value = searchQuery,
                                onValueChange = { searchQuery = it },
                                singleLine = true,
                                textStyle = TextStyle(color = p.ink, fontSize = 13.5.sp),
                                cursorBrush = SolidColor(p.toneWorking),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        if (searchQuery.isNotEmpty()) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = "Clear search",
                                tint = p.inkMuted,
                                modifier = Modifier
                                    .size(17.dp)
                                    .clickable { searchQuery = "" },
                            )
                        }
                    }
                }
            }

            // Horizontal Filter Chips WITH Dynamic Fade-Edge Mask (NO more hard `Worki|` cut!)
            if (ws.agents.isNotEmpty() && (harnesses.size > 1 || machines.isNotEmpty() || ws.agents.size > 2)) {
                item(key = "filters") {
                    val filterScroll = rememberScrollState()
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalFadeEdges(filterScroll, edgeWidth = 28.dp)
                            .horizontalScroll(filterScroll)
                            .padding(end = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        FilterChipPill(
                            label = "All",
                            active = filterHarness == "all" && filterStatus == "all" && filterMachine == "all",
                            onClick = {
                                filterHarness = "all"
                                filterStatus = "all"
                                filterMachine = "all"
                            },
                        )
                        harnesses.forEach { h ->
                            FilterChipPill(
                                label = h,
                                active = filterHarness == h,
                                harnessIcon = h,
                                onClick = { filterHarness = if (filterHarness == h) "all" else h },
                            )
                        }
                        if (machines.isNotEmpty()) {
                            FilterChipPill(
                                label = "This Mac",
                                active = filterMachine == "local",
                                onClick = { filterMachine = if (filterMachine == "local") "all" else "local" },
                            )
                            machines.forEach { m ->
                                FilterChipPill(
                                    label = m,
                                    active = filterMachine == m,
                                    onClick = { filterMachine = if (filterMachine == m) "all" else m },
                                )
                            }
                        }
                        listOf("working" to "Working", "blocked" to "Needs you", "done" to "Done").forEach { (st, lbl) ->
                            FilterChipPill(
                                label = lbl,
                                active = filterStatus == st,
                                onClick = { filterStatus = if (filterStatus == st) "all" else st },
                            )
                        }
                    }
                }
            }

            // NEEDS YOU cards
            if (ws.livePrompts.isNotEmpty()) {
                item(key = "needs-header") {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "NEEDS YOU",
                            color = p.toneBlocked,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.7.sp,
                        )
                        Box(
                            modifier = Modifier
                                .clip(CircleShape)
                                .background(p.toneBlocked.copy(alpha = 0.2f))
                                .padding(horizontal = 7.dp, vertical = 1.dp),
                        ) {
                            Text("${ws.livePrompts.size}", color = p.toneBlocked, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
                items(ws.livePrompts, key = { "prompt-${it.id}" }) { q ->
                    val agent = ws.agents.firstOrNull { it.id == q.pane }
                    NeedsInputCard(
                        question = q,
                        harness = agent?.baseHarness ?: q.agent.substringBefore(" · ").trim(),
                        onPickOption = { opt -> bridge.answerPrompt(q.id, q.pane, opt.key) },
                        onOpenTerminal = { if (q.pane.isNotBlank()) onOpenAgent(q.pane) },
                        onDismiss = { bridge.dismissPrompt(q.id) },
                    )
                }
            }

            // AGENTS N + "+ New / Resume" header
            item(key = "agents-header") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Text("Agents", color = p.inkMuted, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        val countLabel = if (hasActiveFilter) "${treeRows.size}/${ws.agents.size}" else "${ws.agents.size}"
                        Text(countLabel, color = p.inkDim, fontSize = 12.5.sp, fontFamily = FontFamily.Monospace)
                    }
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .clickable { onOpenNewSheet("spawn", null) }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Icon(Icons.Rounded.Add, contentDescription = null, tint = p.toneWorking, modifier = Modifier.size(15.dp))
                        Text("New / Resume", color = p.toneWorking, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            // Main Agents Grouped Card
            item(key = "agents-card") {
                val shape = RoundedCornerShape(16.dp)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(shape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.line, shape),
                ) {
                    when {
                        ws.loading && ws.agents.isEmpty() -> {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(24.dp),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                CircularProgressIndicator(color = p.toneWorking, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(10.dp))
                                Text("Connecting to ${ws.hostLabel}…", color = p.inkMuted, fontSize = 13.5.sp)
                            }
                        }

                        treeRows.isEmpty() -> {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 26.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = if (ws.agents.isNotEmpty()) "No matching agents" else "No agents running",
                                    color = p.ink,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Text(
                                    text = if (ws.agents.isNotEmpty()) "Try clearing your search or filter above."
                                    else "Ask below or tap + New / Resume to launch one.",
                                    color = p.inkMuted,
                                    fontSize = 13.sp,
                                    textAlign = TextAlign.Center,
                                )
                                if (hasActiveFilter) {
                                    Spacer(Modifier.height(4.dp))
                                    Text(
                                        text = "Clear filters",
                                        color = p.toneWorking,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(8.dp))
                                            .clickable {
                                                searchQuery = ""
                                                filterHarness = "all"
                                                filterMachine = "all"
                                                filterStatus = "all"
                                            }
                                            .padding(horizontal = 10.dp, vertical = 5.dp),
                                    )
                                }
                            }
                        }

                        else -> {
                            treeRows.forEachIndexed { idx, row ->
                                if (idx > 0) {
                                    HorizontalDivider(
                                        thickness = 0.75.dp,
                                        color = p.hair,
                                        modifier = Modifier.padding(start = if (row.depth > 0) 36.dp else 14.dp),
                                    )
                                }
                                AgentHierarchyRow(
                                    agent = row.agent,
                                    depth = row.depth,
                                    armedClose = armedClosePane == row.agent.id,
                                    onTap = { onOpenAgent(row.agent.id) },
                                    onCloseTap = {
                                        if (armedClosePane == row.agent.id) {
                                            armedClosePane = null
                                            bridge.closeAgent(row.agent.id)
                                        } else {
                                            armedClosePane = row.agent.id
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            }

            // Updates OR All clear
            if (ws.inboxUpdates.isNotEmpty()) {
                item(key = "updates-header") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Updates · ${ws.inboxUpdates.size}", color = p.inkMuted, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            text = "Clear",
                            color = p.toneWorking,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { bridge.dismissAllUpdates() }
                                .padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                }
                item(key = "updates-card") {
                    val shape = RoundedCornerShape(16.dp)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(shape)
                            .background(p.surfaceCard)
                            .border(0.75.dp, p.line, shape),
                    ) {
                        ws.inboxUpdates.forEachIndexed { idx, u ->
                            if (idx > 0) HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                            val ag = ws.agents.firstOrNull { it.id == u.pane }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = u.pane.isNotBlank() && !u.pane.startsWith("bg:")) {
                                        onOpenAgent(u.pane)
                                    }
                                    .padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                AgentBead(status = if (u.kind == "ready" || u.kind == "reply") "done" else "idle", size = 7.dp)
                                HarnessLogoTile(
                                    harness = ag?.baseHarness ?: u.agent.substringBefore(" · ").trim(),
                                    size = 24.dp,
                                    cornerRadius = 7.dp,
                                )
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                    Text(u.agent.ifBlank { "Reflex" }, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    if (u.title.isNotBlank()) {
                                        Text(u.title, color = p.inkMuted, fontSize = 12.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                                Icon(
                                    imageVector = Icons.Rounded.Close,
                                    contentDescription = "Dismiss",
                                    tint = p.inkDim,
                                    modifier = Modifier.size(18.dp).clickable { bridge.dismissPrompt(u.id) },
                                )
                            }
                        }
                    }
                }
            } else if (ws.livePrompts.isEmpty() && ws.agents.isNotEmpty()) {
                item(key = "all-clear") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(p.surfaceCard)
                            .border(0.75.dp, p.hair, RoundedCornerShape(14.dp))
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(Icons.Rounded.CheckCircleOutline, contentDescription = null, tint = p.toneDone, modifier = Modifier.size(20.dp))
                        Column {
                            Text("All clear", color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                            Text("Nothing needs you right now.", color = p.inkMuted, fontSize = 12.sp)
                        }
                    }
                }
            }

            // Stopped sessions
            if (ws.stopped.isNotEmpty()) {
                item(key = "stopped-header") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Stopped sessions", color = p.inkMuted, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            text = "All recent",
                            color = p.toneWorking,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { onOpenNewSheet("resume", null) }
                                .padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                }
                item(key = "stopped-card") {
                    val shape = RoundedCornerShape(16.dp)
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(shape)
                            .background(p.surfaceCard)
                            .border(0.75.dp, p.line, shape),
                    ) {
                        ws.stopped.take(5).forEachIndexed { idx, s ->
                            if (idx > 0) HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 11.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                HarnessLogoTile(harness = s.harness, size = 26.dp)
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                    Text(
                                        text = s.title.ifBlank { s.folder.ifBlank { s.name } },
                                        color = p.ink,
                                        fontSize = 13.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = profileText(listOfNotNull(profileSpec(s.harness, s.profile), s.folder.takeIf { it.isNotBlank() }, s.why.takeIf { it.isNotBlank() })
                                            .joinToString(" · "), p.isDark),
                                        color = p.inkMuted,
                                        fontSize = 11.5.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(p.toneWorking.copy(alpha = 0.16f))
                                        .border(0.75.dp, p.toneWorking.copy(alpha = 0.4f), RoundedCornerShape(999.dp))
                                        .clickable { bridge.resumeStopped(s.pane) }
                                        .padding(horizontal = 12.dp, vertical = 6.dp),
                                ) {
                                    Text("Resume", color = p.toneWorking, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }
            }
        }

        // Bottom Ask Composer Bar WITH 📎 Image Attach + @ Machine Picker (matching Web App!)
        AskAgentsComposerDock(
            routing = ws.askRouting,
            candidates = ws.askCandidates,
            routeNote = ws.lastRouteNote,
            remoteMachines = machines,
            useImagesForRouting = host.appPrefs.useImagesForRouting && ws.decisionImagesAvailable,
            bridge = bridge,
            host = host,
            onQueryChanged = { q, imgs, mach -> bridge.fetchAskCandidates(q, imgs, mach) },
            onClearCandidates = { bridge.clearAskCandidates() },
            onSend = { prompt, cand, imgs, mach -> bridge.sendAskQuery(prompt, cand, imgs, mach) },
        )
    }
}

@Composable
private fun FilterChipPill(
    label: String,
    active: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    harnessIcon: String? = null,
) {
    val p = LocalMeniscus.current
    val bg = if (active) p.commitPrimaryBg else p.surfaceCard
    val fg = if (active) p.commitPrimaryInk else p.ink
    val rim = if (active) Color.Transparent else p.line

    Row(
        modifier = modifier
            .height(32.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(bg)
            .border(0.75.dp, rim, RoundedCornerShape(999.dp))
            .clickable { onClick() }
            .padding(horizontal = if (harnessIcon != null) 10.dp else 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (harnessIcon != null) {
            Image(
                painter = painterResource(harnessDrawableRes(harnessIcon)),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.size(15.dp).clip(RoundedCornerShape(4.dp)),
            )
        }
        Text(
            text = profileText(label, if (active) !p.isDark else p.isDark),
            color = fg,
            fontSize = 12.5.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
            maxLines = 1,
        )
    }
}

@Composable
private fun NeedsInputCard(
    question: PeekQuestion,
    harness: String,
    onPickOption: (PeekOption) -> Unit,
    onOpenTerminal: () -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalMeniscus.current
    val accentColor = if (question.kind == "route") p.toneRoute else p.toneBlocked
    val shape = RoundedCornerShape(16.dp)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surfaceCard)
            .border(1.25.dp, accentColor.copy(alpha = 0.55f), shape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AgentBead(status = if (question.kind == "route") "route" else "blocked", size = 8.dp)
            HarnessLogoTile(harness = harness, size = 26.dp)
            Column(modifier = Modifier.weight(1f)) {
                Text(question.title.ifBlank { question.agent }, color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (question.agent.isNotBlank()) {
                    Text(question.agent, color = p.inkMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (question.pane.isNotBlank()) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(p.surfaceElevated)
                        .border(0.5.dp, p.line, RoundedCornerShape(8.dp))
                        .clickable { onOpenTerminal() }
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                ) {
                    Text("Open", color = p.ink, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            Icon(Icons.Rounded.Close, contentDescription = "Dismiss", tint = p.inkMuted, modifier = Modifier.size(18.dp).clickable { onDismiss() })
        }

        if (question.prompt.isNotBlank() && question.prompt != question.title) {
            ReflexMarkdownText(
                markdown = question.prompt,
                textColor = p.ink.copy(alpha = 0.92f),
                mutedColor = p.inkMuted,
                codeBg = p.surfaceElevated,
                codeFg = p.ink,
                linkColor = p.toneWorking,
                fontSize = 13.5.sp,
                lineHeight = 19.sp,
                compact = true,
                maxCompactLines = 5,
            )
        }

        if (question.options.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                question.options.forEach { opt ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(11.dp))
                            .background(p.surfaceElevated)
                            .border(0.75.dp, p.line, RoundedCornerShape(11.dp))
                            .clickable { onPickOption(opt) }
                            .padding(horizontal = 10.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                    ) {
                        MeniscusKeyCapBadge(key = opt.key, tint = accentColor)
                        Text(opt.label, color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}

@Composable
private fun AgentHierarchyRow(
    agent: AgentModel,
    depth: Int,
    armedClose: Boolean,
    onTap: () -> Unit,
    onCloseTap: () -> Unit,
) {
    val p = LocalMeniscus.current
    val indent = (depth * 18).dp
    val titleScroll = rememberScrollState()

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onTap() }
            .padding(start = 12.dp + indent, end = 10.dp, top = 11.dp, bottom = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        if (depth > 0) {
            Text("↳", color = p.inkDim, fontSize = 13.sp, fontWeight = FontWeight.Medium)
        }

        AgentBead(status = agent.status, size = 7.5.dp, pulseTrigger = agent.pulse)

        HarnessLogoTile(harness = agent.baseHarness, size = 28.dp, cornerRadius = 8.dp)

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .horizontalFadeEdges(titleScroll, edgeWidth = 20.dp)
                        .horizontalScroll(titleScroll),
                ) {
                    Text(
                        text = profileText(agent.displayTitle, p.isDark),
                        color = p.ink,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                    )
                }
                agent.profile?.let { prof ->
                    ProfilePill(profile = prof, harness = agent.baseHarness)
                }
                agent.remoteHost?.let { m ->
                    MachineBadge(machine = m)
                }
            }
            val sub = listOfNotNull(
                agent.baseHarness.takeIf { it.isNotBlank() },
                agent.repo.takeIf { it.isNotBlank() },
                statusWord(agent.status),
            ).joinToString(" · ")
            Text(sub, color = p.inkMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }

        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .background(if (armedClose) p.toneDanger.copy(alpha = 0.2f) else Color.Transparent)
                .border(
                    width = if (armedClose) 0.75.dp else 0.dp,
                    color = if (armedClose) p.toneDanger.copy(alpha = 0.6f) else Color.Transparent,
                    shape = RoundedCornerShape(8.dp),
                )
                .clickable { onCloseTap() }
                .padding(horizontal = if (armedClose) 8.dp else 5.dp, vertical = 4.dp),
            contentAlignment = Alignment.Center,
        ) {
            if (armedClose) {
                Text("Close", color = p.toneDanger, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
            } else {
                Icon(Icons.Rounded.Close, contentDescription = "Close session", tint = p.inkDim, modifier = Modifier.size(16.dp))
            }
        }

        Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.inkDim, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun AskAgentsComposerDock(
    routing: Boolean,
    candidates: List<AskCandidateModel>,
    routeNote: String?,
    remoteMachines: List<String>,
    useImagesForRouting: Boolean,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    onQueryChanged: (query: String, images: List<String>, machine: String?) -> Unit,
    onClearCandidates: () -> Unit,
    onSend: (prompt: String, candidate: AskCandidateModel?, images: List<String>, machine: String?) -> Unit,
) {
    val p = LocalMeniscus.current
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var attachedImages by remember { mutableStateOf<List<UploadedAttachment>>(emptyList()) }
    var uploading by remember { mutableStateOf(false) }
    var selectedMachine by remember { mutableStateOf<String?>(null) }
    var showMachineMenu by remember { mutableStateOf(false) }

    LaunchedEffect(query, attachedImages, selectedMachine, useImagesForRouting) {
        if (query.trim().length < 2 && attachedImages.isEmpty()) {
            onClearCandidates()
            return@LaunchedEffect
        }
        delay(350)
        val imgsForRouting = if (useImagesForRouting) attachedImages.take(4).map { it.path } else emptyList()
        onQueryChanged(query, imgsForRouting, selectedMachine)
    }

    fun submitAsk(cand: AskCandidateModel? = null) {
        if (query.isBlank() && attachedImages.isEmpty()) return
        val prompt = query.trim()
        val imgPaths = attachedImages.map { it.path }
        val mach = selectedMachine
        query = ""
        attachedImages = emptyList()
        onSend(prompt, cand, imgPaths, mach)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .imePadding(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Live Ranked Candidates from /api/candidates
        AnimatedVisibility(visible = candidates.isNotEmpty() && (query.isNotBlank() || attachedImages.isNotEmpty())) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.line, RoundedCornerShape(14.dp))
                    .padding(vertical = 4.dp),
            ) {
                candidates.take(4).forEachIndexed { idx, cand ->
                    if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = p.hair)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { submitAsk(cand) }
                            .padding(horizontal = 12.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                    ) {
                        HarnessLogoTile(harness = cand.kind ?: "reflex", size = 22.dp, cornerRadius = 6.dp)
                        Column(modifier = Modifier.weight(1f)) {
                            Text(cand.label, color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (cand.detail.isNotBlank()) {
                                Text(cand.detail, color = p.inkMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        val actionLabel = when (cand.actionType) {
                            "spawn" -> "New"
                            "resume" -> "Resume"
                            else -> "Send"
                        }
                        Text("$actionLabel · ${cand.scorePct}%", color = p.toneWorking, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, fontFamily = FontFamily.Monospace)
                    }
                }
            }
        }

        // Attached image thumbnails tray
        if (attachedImages.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                attachedImages.forEachIndexed { idx, att ->
                    Box(modifier = Modifier.size(50.dp)) {
                        if (att.preview != null) {
                            Image(
                                bitmap = att.preview,
                                contentDescription = att.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .fillMaxSize()
                                    .clip(RoundedCornerShape(10.dp))
                                    .border(0.75.dp, p.line, RoundedCornerShape(10.dp)),
                            )
                        } else {
                            Box(
                                modifier = Modifier.fillMaxSize().clip(RoundedCornerShape(10.dp)).background(p.surfaceElevated),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.Image, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(18.dp))
                            }
                        }
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .size(17.dp)
                                .clip(CircleShape)
                                .background(Color.Black.copy(alpha = 0.72f))
                                .clickable { attachedImages = attachedImages.filterIndexed { i, _ -> i != idx } },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Close, contentDescription = "Remove image", tint = Color.White, modifier = Modifier.size(10.dp))
                        }
                    }
                }
            }
        }

        // Pill input bar matching Web App (`📎` + `@` + input + `↑`)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(22.dp))
                .background(p.surfaceCard)
                .border(0.75.dp, p.line, RoundedCornerShape(22.dp)),
        ) {
            if (routing) ThinkingLine()
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 6.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                // 📎 Image attach button
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .clickable(enabled = !uploading) {
                            host.onPickImageForUpload { name, dataUrl, preview ->
                                uploading = true
                                scope.launch {
                                    val path = bridge.uploadImage(name, dataUrl)
                                    uploading = false
                                    if (path != null) {
                                        attachedImages = attachedImages + UploadedAttachment(path, name, preview)
                                    }
                                }
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    if (uploading) {
                        CircularProgressIndicator(color = p.toneWorking, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                    } else {
                        Icon(Icons.Rounded.AttachFile, contentDescription = "Attach image", tint = p.inkMuted, modifier = Modifier.size(18.dp))
                    }
                }

                // @ Machine selector chip when remote machines exist
                if (remoteMachines.isNotEmpty()) {
                    Box {
                        Row(
                            modifier = Modifier
                                .height(30.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (selectedMachine != null) p.toneRemote.copy(alpha = 0.18f) else Color.Transparent)
                                .clickable { showMachineMenu = true }
                                .padding(horizontal = if (selectedMachine != null) 8.dp else 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.AlternateEmail,
                                contentDescription = "Target machine",
                                tint = if (selectedMachine != null) p.toneRemote else p.inkMuted,
                                modifier = Modifier.size(17.dp),
                            )
                            selectedMachine?.let { m ->
                                Text(m, color = p.toneRemote, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                            }
                        }
                        DropdownMenu(expanded = showMachineMenu, onDismissRequest = { showMachineMenu = false }) {
                            DropdownMenuItem(
                                text = { Text("Any machine", fontWeight = if (selectedMachine == null) FontWeight.Bold else FontWeight.Normal) },
                                onClick = { showMachineMenu = false; selectedMachine = null },
                            )
                            DropdownMenuItem(
                                text = { Text("This Mac", fontWeight = if (selectedMachine == "local") FontWeight.Bold else FontWeight.Normal) },
                                onClick = { showMachineMenu = false; selectedMachine = "local" },
                            )
                            remoteMachines.forEach { m ->
                                DropdownMenuItem(
                                    text = { Text("@$m", fontWeight = if (selectedMachine == m) FontWeight.Bold else FontWeight.Normal) },
                                    onClick = { showMachineMenu = false; selectedMachine = m },
                                )
                            }
                        }
                    }
                }

                Box(modifier = Modifier.weight(1f).padding(horizontal = 4.dp)) {
                    if (query.isEmpty()) {
                        Text("Ask your agents…", color = p.inkMuted, fontSize = 14.sp)
                    }
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = TextStyle(color = p.ink, fontSize = 14.sp),
                        cursorBrush = SolidColor(p.toneWorking),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(onSend = { submitAsk(null) }),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                val canSend = (query.isNotBlank() || attachedImages.isNotEmpty()) && !routing
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(if (canSend) p.commitPrimaryBg else p.surfaceElevated)
                        .clickable(enabled = canSend) { submitAsk(null) },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ArrowUpward,
                        contentDescription = "Send",
                        tint = if (canSend) p.commitPrimaryInk else p.inkDim,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
            if (!routeNote.isNullOrBlank()) {
                Text(
                    text = routeNote,
                    color = p.toneRoute,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 7.dp),
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------
// + New / Resume Session Bottom Sheet
// ---------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NewOrResumeSessionSheet(
    ws: WorkspaceSnapshot,
    bridge: ReflexCoreBridge,
    initialTab: String,
    presetHarness: String?,
    onDismiss: () -> Unit,
    onPaneOpened: (String) -> Unit,
) {
    val p = LocalMeniscus.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var tab by remember { mutableStateOf(initialTab) }
    var folderQuery by remember { mutableStateOf("") }
    var selectedFolder by remember { mutableStateOf("") }
    var selectedHarness by remember { mutableStateOf(presetHarness ?: ws.defaultHarness) }
    var promptText by remember { mutableStateOf("") }
    var resumeQuery by remember { mutableStateOf("") }

    LaunchedEffect(tab) {
        bridge.fetchConfig()
        if (tab == "spawn") bridge.fetchFolders(folderQuery) else bridge.fetchRecentSessions(resumeQuery)
    }

    LaunchedEffect(folderQuery) {
        if (tab == "spawn") {
            delay(220)
            bridge.fetchFolders(folderQuery)
        }
    }

    LaunchedEffect(ws.folders) {
        if (selectedFolder.isBlank() && ws.folders.isNotEmpty()) {
            selectedFolder = ws.folders.first().path
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = p.surfaceCard,
        contentColor = p.ink,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(p.surfaceElevated)
                    .padding(3.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                listOf("spawn" to "New Session", "resume" to "Resume Recent").forEach { (id, lbl) ->
                    val active = tab == id
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(9.dp))
                            .background(if (active) p.surfaceCard else Color.Transparent)
                            .clickable { tab = id }
                            .padding(vertical = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(lbl, color = if (active) p.ink else p.inkMuted, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            if (tab == "spawn") {
                Text("Project folder", color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                OutlinedTextField(
                    value = folderQuery,
                    onValueChange = { folderQuery = it },
                    placeholder = { Text("Search folders or type /path…", fontSize = 13.sp) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = p.ink,
                        unfocusedTextColor = p.ink,
                        focusedBorderColor = p.toneWorking,
                        unfocusedBorderColor = p.line,
                    ),
                )

                val folderList = ws.folders
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 170.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(p.surfaceElevated)
                        .verticalScroll(rememberScrollState()),
                ) {
                    when {
                        ws.foldersLoading && folderList.isEmpty() -> {
                            Text("Loading folders…", color = p.inkMuted, fontSize = 13.sp, modifier = Modifier.padding(14.dp))
                        }
                        folderList.isEmpty() && folderQuery.trim().startsWith("/") -> {
                            val custom = folderQuery.trim()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(if (selectedFolder == custom) p.toneWorking.copy(alpha = 0.18f) else Color.Transparent)
                                    .clickable { selectedFolder = custom }
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                            ) {
                                Text("Use $custom", color = p.toneWorking, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                        folderList.isEmpty() -> {
                            Text("No matching folders", color = p.inkMuted, fontSize = 13.sp, modifier = Modifier.padding(14.dp))
                        }
                        else -> {
                            folderList.forEachIndexed { idx, f ->
                                if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = p.hair)
                                val sel = selectedFolder == f.path
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(if (sel) p.toneWorking.copy(alpha = 0.18f) else Color.Transparent)
                                        .clickable { selectedFolder = f.path }
                                        .padding(horizontal = 12.dp, vertical = 9.dp),
                                ) {
                                    Text(f.name, color = if (sel) p.toneWorking else p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                                    Text(
                                        text = listOfNotNull(f.shortPath.takeIf { it.isNotBlank() }, f.branch.takeIf { it.isNotBlank() }).joinToString(" · "),
                                        color = p.inkMuted,
                                        fontSize = 11.5.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }

                Text("Agent", color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                val choices = remember(ws.harnessChoices, presetHarness) {
                    val base = ws.harnessChoices.toMutableList()
                    if (!presetHarness.isNullOrBlank() && presetHarness !in base) base.add(0, presetHarness)
                    base
                }
                val choiceScroll = rememberScrollState()
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalFadeEdges(choiceScroll, edgeWidth = 22.dp)
                        .horizontalScroll(choiceScroll),
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    choices.forEach { choice ->
                        FilterChipPill(
                            label = choice,
                            active = selectedHarness == choice,
                            harnessIcon = choice,
                            onClick = { selectedHarness = choice },
                        )
                    }
                }

                OutlinedTextField(
                    value = promptText,
                    onValueChange = { promptText = it },
                    placeholder = { Text("Initial prompt (optional)…", fontSize = 13.sp) },
                    maxLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = p.ink,
                        unfocusedTextColor = p.ink,
                        focusedBorderColor = p.toneWorking,
                        unfocusedBorderColor = p.line,
                    ),
                )

                val effectiveFolder = selectedFolder.ifBlank { folderQuery.trim().takeIf { it.startsWith("/") }.orEmpty() }
                val canStart = effectiveFolder.isNotBlank()
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(46.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (canStart) p.toneWorking else p.surfaceElevated)
                        .clickable(enabled = canStart) {
                            val baseKind = selectedHarness.substringBefore('[').trim()
                            val prof = Regex("""\[([^\]]+)]""").find(selectedHarness)?.groupValues?.getOrNull(1)
                            bridge.spawnSession(
                                cwd = effectiveFolder,
                                kind = baseKind,
                                profile = prof,
                                prompt = promptText,
                                onPaneReady = onPaneOpened,
                            )
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = profileText("Start $selectedHarness session", true),
                        color = if (canStart) Color.White else p.inkDim,
                        fontSize = 14.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            } else {
                OutlinedTextField(
                    value = resumeQuery,
                    onValueChange = { resumeQuery = it },
                    placeholder = { Text("Filter recent sessions…", fontSize = 13.sp) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = p.ink,
                        unfocusedTextColor = p.ink,
                        focusedBorderColor = p.toneWorking,
                        unfocusedBorderColor = p.line,
                    ),
                )

                val needle = resumeQuery.trim().lowercase()
                val recentFiltered = remember(ws.recentSessions, needle) {
                    ws.recentSessions.filter { s ->
                        needle.isEmpty() || "${s.title} ${s.harness} ${s.profile.orEmpty()} ${s.cwd}".lowercase().contains(needle)
                    }
                }
                val stoppedFiltered = remember(ws.stopped, needle) {
                    ws.stopped.filter { s ->
                        needle.isEmpty() || "${s.title} ${s.harness} ${s.profile.orEmpty()} ${s.cwd}".lowercase().contains(needle)
                    }
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 320.dp)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (recentFiltered.isEmpty() && stoppedFiltered.isEmpty()) {
                        Text("No recent sessions available to resume.", color = p.inkMuted, fontSize = 13.5.sp, modifier = Modifier.padding(vertical = 20.dp))
                    }
                    recentFiltered.take(25).forEach { s ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.surfaceElevated)
                                .clickable {
                                    val mode = when (s.state) {
                                        "elsewhere" -> "fork"
                                        "running" -> "attach"
                                        else -> "resume"
                                    }
                                    bridge.resumeSession(s.cwd, s.harness, s.profile, s.id, mode, onPaneReady = onPaneOpened)
                                }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            HarnessLogoTile(harness = s.harness, size = 26.dp)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(s.title.ifBlank { s.folder.ifBlank { s.harness } }, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    text = profileText(listOfNotNull(profileSpec(s.harness, s.profile), s.folder.takeIf { it.isNotBlank() }, if (s.ageHours > 0) "${s.ageHours}h ago" else null).joinToString(" · "), p.isDark),
                                    color = p.inkMuted,
                                    fontSize = 11.5.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Icon(Icons.AutoMirrored.Rounded.ArrowForward, contentDescription = "Resume", tint = p.toneWorking, modifier = Modifier.size(16.dp))
                        }
                    }
                    if (recentFiltered.isEmpty()) {
                        stoppedFiltered.forEach { s ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(p.surfaceElevated)
                                    .clickable {
                                        bridge.resumeSession(s.cwd, s.harness, s.profile, s.session, if (s.session.isBlank()) "continue" else "", onPaneReady = onPaneOpened)
                                    }
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                HarnessLogoTile(harness = s.harness, size = 26.dp)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(s.title.ifBlank { s.folder.ifBlank { s.name } }, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(profileText("${profileSpec(s.harness, s.profile)} · ${s.folder}", p.isDark), color = p.inkMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                Icon(Icons.AutoMirrored.Rounded.ArrowForward, contentDescription = "Resume", tint = p.toneWorking, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// PUSHED FULL-SCREEN SESSION / TERMINAL SCREEN
// ---------------------------------------------------------------------------

@Composable
private fun SessionTerminalOverlay(
    paneId: String,
    ws: WorkspaceSnapshot,
    terminal: TerminalGridSnapshot,
    postureState: FoldPostureState,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    onSwitchPane: (String) -> Unit,
    onCloseOverlay: () -> Unit,
) {
    val p = LocalMeniscus.current
    val clipboard = LocalClipboardManager.current
    val prefs = host.appPrefs

    var keyDeckVisible by remember { mutableStateOf(true) }
    var showSwitcher by remember { mutableStateOf(false) }
    var showMoreMenu by remember { mutableStateOf(false) }
    var showThemeMenu by remember { mutableStateOf(false) }
    var dictationState by remember { mutableStateOf(DictationState()) }

    val activeAgent = remember(ws.agents, paneId) { ws.agents.firstOrNull { it.id == paneId } }
    val title = activeAgent?.displayTitle ?: terminal.paneTitle.ifBlank { paneId }
    val harness = activeAgent?.baseHarness ?: terminal.harness
    val status = activeAgent?.status ?: if (terminal.connected) "working" else "idle"

    fun pasteClipboard() {
        clipboard.getText()?.text?.takeIf { it.isNotEmpty() }?.let { clip ->
            bridge.sendTerminalInput(clip)
        }
    }

    val terminalFocus = remember { FocusRequester() }
    val systemKeyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    LaunchedEffect(paneId, keyDeckVisible) {
        terminalFocus.requestFocus()
        if (keyDeckVisible) systemKeyboard?.hide()
    }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .focusRequester(terminalFocus)
            .onPreviewKeyEvent { event ->
                val key = event.nativeKeyEvent
                val bytes = KeyDeckEncoder.hardwareNavigation(key) ?: return@onPreviewKeyEvent false
                if (key.action == android.view.KeyEvent.ACTION_DOWN) bridge.sendTerminalInput(bytes)
                true
            }
            .focusable()
            .background(p.canvasBg),
    ) {
        // Solid Top Header Bar (STRICTLY separate from terminal canvas)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(p.surfaceCard)
                .padding(horizontal = 6.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .clickable { onCloseOverlay() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back", tint = p.ink, modifier = Modifier.size(21.dp))
            }

            // Centered clickable title -> dropdown session switcher
            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.Center) {
                Column(
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { showSwitcher = true }
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        HarnessLogoTile(harness = harness, size = 19.dp, cornerRadius = 5.dp)
                        Text(
                            text = profileText(title, p.isDark),
                            color = p.ink,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 190.dp),
                        )
                        Icon(Icons.Rounded.KeyboardArrowDown, contentDescription = "Switch session", tint = p.inkMuted, modifier = Modifier.size(16.dp))
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        AgentBead(status = status, size = 5.5.dp)
                        val connText = when {
                            terminal.connecting -> "Connecting…"
                            terminal.connected -> "Live"
                            else -> "Offline"
                        }
                        val meta = listOfNotNull(statusWord(status), activeAgent?.remoteHost, connText).joinToString(" · ")
                        Text(meta, color = p.inkMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }

                DropdownMenu(expanded = showSwitcher, onDismissRequest = { showSwitcher = false }) {
                    if (ws.agents.isEmpty()) {
                        DropdownMenuItem(text = { Text("No other live agents", color = p.inkMuted) }, onClick = { showSwitcher = false })
                    } else {
                        ws.agents.forEach { a ->
                            DropdownMenuItem(
                                leadingIcon = { HarnessLogoTile(harness = a.baseHarness, size = 22.dp, cornerRadius = 6.dp) },
                                text = {
                                    Column {
                                        Text(
                                            text = profileText(a.displayTitle, p.isDark),
                                            fontWeight = if (a.id == paneId) FontWeight.Bold else FontWeight.Medium,
                                            color = if (a.id == paneId) p.toneWorking else p.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = profileText(listOfNotNull(profileSpec(a.harness, a.profile), a.repo.takeIf { it.isNotBlank() }, a.remoteHost).joinToString(" · "), p.isDark),
                                            fontSize = 11.sp,
                                            color = p.inkMuted,
                                            maxLines = 1,
                                        )
                                    }
                                },
                                trailingIcon = { AgentBead(status = a.status, size = 6.dp) },
                                onClick = {
                                    showSwitcher = false
                                    onSwitchPane(a.id)
                                },
                            )
                        }
                    }
                }
            }

            // KeyDeck visibility toggle
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .clickable { keyDeckVisible = !keyDeckVisible },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = if (keyDeckVisible) Icons.Rounded.KeyboardHide else Icons.Rounded.Keyboard,
                    contentDescription = if (keyDeckVisible) "Hide keyboard" else "Show keyboard",
                    tint = if (keyDeckVisible) p.toneWorking else p.inkMuted,
                    modifier = Modifier.size(20.dp),
                )
            }

            // More menu (Fit/Release, Terminal Theme picker, Copy screen, Paste, Show on Mac, Close session)
            Box {
                Box(
                    modifier = Modifier
                        .size(38.dp)
                        .clip(CircleShape)
                        .clickable { showMoreMenu = true },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.MoreHoriz, contentDescription = "More options", tint = p.ink, modifier = Modifier.size(21.dp))
                }
                DropdownMenu(expanded = showMoreMenu, onDismissRequest = { showMoreMenu = false }) {
                    if (!terminal.owns && (terminal.macOpen || terminal.observingOther)) {
                        DropdownMenuItem(
                            text = { Text("Fit terminal to phone") },
                            onClick = {
                                showMoreMenu = false
                                bridge.takeTerminalOwnership()
                            },
                        )
                    } else if (terminal.macOpen && terminal.owns) {
                        DropdownMenuItem(
                            text = { Text("Release size back to Mac") },
                            onClick = {
                                showMoreMenu = false
                                bridge.releaseTerminalOwnership()
                            },
                        )
                    }
                    DropdownMenuItem(
                        leadingIcon = { Icon(Icons.Rounded.Palette, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        text = { Text("Theme · ${prefs.terminalTheme}") },
                        onClick = {
                            showMoreMenu = false
                            showThemeMenu = true
                        },
                    )
                    DropdownMenuItem(
                        leadingIcon = { Icon(Icons.Rounded.ContentCopy, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        text = { Text("Copy screen") },
                        onClick = {
                            showMoreMenu = false
                            val text = copyVisibleScreenText(terminal)
                            if (text.isNotBlank()) clipboard.setText(AnnotatedString(text))
                        },
                    )
                    DropdownMenuItem(
                        leadingIcon = { Icon(Icons.Rounded.ContentPaste, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        text = { Text("Paste clipboard") },
                        onClick = {
                            showMoreMenu = false
                            pasteClipboard()
                        },
                    )
                    DropdownMenuItem(
                        leadingIcon = { Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        text = { Text("Show on Mac") },
                        onClick = {
                            showMoreMenu = false
                            bridge.focusAgentOnMac(paneId)
                        },
                    )
                    HorizontalDivider(thickness = 0.5.dp, color = p.hair)
                    DropdownMenuItem(
                        leadingIcon = { Icon(Icons.Rounded.DeleteOutline, contentDescription = null, tint = p.toneDanger, modifier = Modifier.size(18.dp)) },
                        text = { Text("Close session", color = p.toneDanger, fontWeight = FontWeight.SemiBold) },
                        onClick = {
                            showMoreMenu = false
                            bridge.closeAgent(paneId)
                            onCloseOverlay()
                        },
                    )
                }

                // Terminal Theme picker dropdown (All 8 themes + Auto)
                DropdownMenu(expanded = showThemeMenu, onDismissRequest = { showThemeMenu = false }) {
                    TerminalThemes.allOptionNames.forEach { name ->
                        val resolved = TerminalThemes.resolve(name, p.isDark)
                        val selected = prefs.terminalTheme.equals(name, ignoreCase = true)
                        DropdownMenuItem(
                            leadingIcon = {
                                Box(
                                    modifier = Modifier
                                        .size(20.dp)
                                        .clip(RoundedCornerShape(5.dp))
                                        .background(resolved.background)
                                        .border(0.75.dp, p.line, RoundedCornerShape(5.dp)),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text("A", color = resolved.swatchAccent, fontSize = 10.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                                }
                            },
                            text = {
                                Text(
                                    text = if (selected) "✓ $name" else name,
                                    color = if (selected) p.toneWorking else p.ink,
                                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                )
                            },
                            onClick = {
                                showThemeMenu = false
                                host.onUpdatePrefs(prefs.copy(terminalTheme = name))
                            },
                        )
                    }
                }
            }
        }

        HorizontalDivider(thickness = 0.75.dp, color = p.hair)

        // Live Rust vt100 + OptimisticEcho + GeistMono/JuliaMono/Nerd Terminal Canvas
        ReflexTerminalCanvas(
            snapshot = terminal,
            themeName = prefs.terminalTheme,
            fontSizeSp = prefs.terminalFontSize,
            scaleObserver = prefs.scaleObserver,
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .clipToBounds(),
            onFontSizeChanged = { nextSize ->
                host.onUpdatePrefs(prefs.copy(terminalFontSize = nextSize))
            },
            onGridSizeChanged = { cols, rows -> bridge.resizeTerminal(cols, rows) },
            onScrollOffsetChanged = { offset -> bridge.setTerminalScrollOffset(offset) },
            onTakeOwnership = { bridge.takeTerminalOwnership() },
            onTapFocus = {
                terminalFocus.requestFocus()
                if (!terminal.connected && !terminal.connecting) {
                    bridge.selectAgentPane(paneId)
                }
            },
        )

        // Clean Nimvo KeyDeck (100% real working controls, fade-edge shortcuts, honors ALL Settings prefs)
        AnimatedVisibility(visible = keyDeckVisible) {
            ReflexKeyDeck(
                mode = KeyDeckMode.TERMINAL,
                fullClamshell = postureState.posture.prefersFullKeyboard,
                focusedApp = DefaultMacApps.claude,
                customShortcuts = ws.customShortcuts,
                dictation = dictationState,
                micPassthroughLive = false,
                keyboardScale = prefs.keyboardScale,
                keyCalloutPopup = prefs.keyCalloutPopup,
                hapticsEnabled = prefs.haptics,
                keyRepeatEnabled = prefs.keyRepeat,
                showCornerFlicks = prefs.cornerFlicks,
                hardwareUppercaseClamshell = prefs.hardwareUppercase,
                onEmitOutput = { label, encoded, _ ->
                    bridge.sendTerminalInput(encoded, label)
                },
                onShortcutTap = { sc ->
                    val payload = sc.steps.joinToString("")
                    bridge.sendTerminalInput(payload, sc.label)
                },
                onPasteClipboard = { pasteClipboard() },
                onAddShortcut = { bridge.addCustomShortcut(it) },
                onStartDictation = {
                    host.onStartVoiceDictation { spoken ->
                        if (spoken.isNotBlank()) {
                            dictationState = dictationState.copy(
                                active = true,
                                transcript = spoken,
                                history = (listOf(spoken) + dictationState.history).take(5),
                            )
                        }
                    }
                },
                onCancelDictation = {
                    dictationState = dictationState.copy(active = false, transcript = "")
                },
                onCommitDictation = { sendReturn ->
                    val text = dictationState.transcript
                    dictationState = dictationState.copy(active = false, transcript = "")
                    bridge.commitDictationToTerminal(text, sendReturn)
                },
                onCycleDictationLanguage = {
                    val next = if (dictationState.language == "English") "Auto" else "English"
                    dictationState = dictationState.copy(language = next)
                },
                onToggleMacMic = {
                    host.onStartVoiceDictation { spoken ->
                        if (spoken.isNotBlank()) bridge.commitDictationToTerminal(spoken, sendReturn = false)
                    }
                },
                onSelectApp = {},
                onToggleTrackpadOrDismiss = { keyDeckVisible = false },
            )
        }
    }
}
