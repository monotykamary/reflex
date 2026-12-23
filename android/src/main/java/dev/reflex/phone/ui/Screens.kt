package dev.reflex.phone.ui

import android.annotation.SuppressLint
import android.app.Activity
import android.view.HapticFeedbackConstants
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowInsetsController
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.core.graphics.drawable.toDrawable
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
import androidx.compose.foundation.layout.aspectRatio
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
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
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
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.CheckCircle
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
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.KeyboardHide
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.PersonOutline
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Pin
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.SmartDisplay
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material.icons.rounded.Web
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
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
import dev.reflex.phone.Finder
import dev.reflex.phone.R
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class ReflexTab(val label: String, val icon: ImageVector) {
    AGENTS("Agents", Icons.AutoMirrored.Rounded.ListAlt),
    FEED("Feed", Icons.Rounded.SmartDisplay),
    MACS("Macs", Icons.Rounded.DesktopMac),
    PROFILES("Profiles", Icons.Rounded.PersonOutline),
    SETTINGS("Settings", Icons.Rounded.Settings),
}

data class NativeHostActions(
    val pairedOrigin: String?,
    val isSharing: Boolean,
    val shareCode: String?,
    val shareJoined: Boolean,
    val alertsEnabled: Boolean,
    val accessibilityReady: Boolean,
    val openFeedSignal: Int = 0,
    val onScanPairQr: () -> Unit,
    val onOpenQrImage: () -> Unit,
    val onPastePairLink: () -> Unit,
    val onScanShareQr: () -> Unit,
    val onShareWithPin: () -> Unit,
    val onStopSharing: () -> Unit,
    val onToggleAlerts: () -> Unit,
    val onOpenAccessibilitySettings: () -> Unit,
    val onPlayNativeFeedVideo: (FeedItemModel) -> Unit,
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
    var themeMode by remember { mutableStateOf(MeniscusThemeMode.SYSTEM) }
    var activeTab by remember { mutableStateOf(ReflexTab.AGENTS) }
    var openTerminalPane by remember { mutableStateOf<String?>(null) }
    var showNewSessionSheet by remember { mutableStateOf(false) }
    var newSheetInitialTab by remember { mutableStateOf("spawn") }
    var newSheetPresetHarness by remember { mutableStateOf<String?>(null) }
    var showCornerFlicks by remember { mutableStateOf(false) }
    var hardwareUppercase by remember { mutableStateOf(true) }

    val ws by bridge.workspace.collectAsState()
    val terminal by bridge.terminal.collectAsState()
    val feed by bridge.feed.collectAsState()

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

        // Keep Android status/navigation bar colors, root inset padding bg, and icon contrast aligned with Light/Dark theme
        SideEffect {
            val bgArgb = p.canvasBg.toArgb()
            activity.window.setBackgroundDrawable(bgArgb.toDrawable())
            activity.window.decorView.setBackgroundColor(bgArgb)
            activity.findViewById<android.view.ViewGroup>(android.R.id.content)?.getChildAt(0)?.setBackgroundColor(bgArgb)
            val lightFlag = if (p.isDark) 0 else (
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
                        showCornerFlicks = showCornerFlicks,
                        hardwareUppercase = hardwareUppercase,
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
                                    bridge = bridge,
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
                                    themeMode = themeMode,
                                    onThemeChange = { themeMode = it },
                                    showCornerFlicks = showCornerFlicks,
                                    onShowCornerFlicksChange = { showCornerFlicks = it },
                                    hardwareUppercase = hardwareUppercase,
                                    onHardwareUppercaseChange = { hardwareUppercase = it },
                                )
                            }
                        }

                        ReflexBottomNavBar(
                            activeTab = activeTab,
                            needsYouCount = needsYouCount,
                            unreadFeedCount = unreadFeedCount,
                            anyDesktopRunning = anyDesktopRunning,
                            onSelect = { tab ->
                                activeTab = tab
                                if (tab == ReflexTab.PROFILES && ws.profiles.isEmpty() && !ws.profilesLoading) {
                                    bridge.fetchProfiles()
                                }
                            },
                        )
                    }
                }
            }

            // Global floating toast banner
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
// Shared Cohesive Visual Primitives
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
            .border(0.75.dp, p.glassRim.copy(alpha = 0.6f), shape),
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
    val base = harness.lowercase().substringBefore('[').trim()
    val tint = when (base) {
        "claude" -> if (p.isDark) Color(0xFFD97757) else Color(0xFFB55233)
        "agy" -> if (p.isDark) Color(0xFF6BA4FF) else Color(0xFF2E6CE6)
        "codex" -> if (p.isDark) Color(0xFF8B88FF) else Color(0xFF5A54D6)
        else -> p.inkMuted
    }
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(tint.copy(alpha = if (p.isDark) 0.18f else 0.12f))
            .border(0.5.dp, tint.copy(alpha = 0.28f), RoundedCornerShape(999.dp))
            .padding(horizontal = 6.5.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Icon(
            imageVector = Icons.Rounded.Person,
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(10.5.dp),
        )
        Text(
            text = profile,
            color = tint,
            fontSize = 10.5.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
        )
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
        Icon(
            imageVector = Icons.Rounded.Computer,
            contentDescription = null,
            tint = p.toneRemote,
            modifier = Modifier.size(10.5.dp),
        )
        Text(
            text = machine,
            color = p.toneRemote,
            fontSize = 10.5.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
        )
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
// Unpaired Rich Onboarding Screen (Finder Viewfinder + Tailscale + QR/Link)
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

            // Primary CTA — exact label "Scan QR code" preserved for accessibility & smoke tests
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
                Icon(
                    imageVector = Icons.Rounded.QrCodeScanner,
                    contentDescription = null,
                    tint = primaryInk,
                    modifier = Modifier.size(19.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "Scan QR code",
                    color = primaryInk,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }

            Spacer(Modifier.height(10.dp))

            // Secondary button — "Open QR image"
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(secondaryFill)
                    .border(0.75.dp, p.glassRim, RoundedCornerShape(16.dp))
                    .clickable { host.onOpenQrImage() },
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Image,
                    contentDescription = null,
                    tint = p.ink,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "Open QR image",
                    color = p.ink,
                    fontSize = 15.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }

            Spacer(Modifier.height(6.dp))

            // Text button — exact label "Paste pairing link" preserved for smoke tests
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(12.dp))
                    .clickable { host.onPastePairLink() }
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Link,
                    contentDescription = null,
                    tint = p.toneWorking,
                    modifier = Modifier.size(17.dp),
                )
                Text(
                    text = "Paste pairing link",
                    color = p.toneWorking,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                )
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
                                NavCountBadge(
                                    count = needsYouCount,
                                    background = p.toneBlocked,
                                    contentColor = Color(0xFF141418),
                                )
                            }
                            tab == ReflexTab.FEED && unreadFeedCount > 0 -> {
                                NavCountBadge(
                                    count = unreadFeedCount,
                                    background = p.toneWorking,
                                    contentColor = Color.White,
                                )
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
// 1. AGENTS SCREEN (Cohesive with macOS & Web App + Nimvo Native Polish)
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
    val machines = remember(ws.agents) {
        ws.agents.mapNotNull { it.remoteHost }.distinct().sorted()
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

            // Live status pill (• N working / Offline / Connecting)
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.glassRim, RoundedCornerShape(999.dp))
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

            // Share screen shortcut icon
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(if (host.isSharing) p.toneDone.copy(alpha = 0.2f) else p.surfaceCard)
                    .border(0.75.dp, if (host.isSharing) p.toneDone.copy(alpha = 0.55f) else p.glassRim, CircleShape)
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

            // Refresh icon
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.glassRim, CircleShape)
                    .clickable { bridge.refreshNow() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Refresh,
                    contentDescription = "Refresh",
                    tint = p.inkMuted,
                    modifier = Modifier.size(17.dp),
                )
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
            // Connection / Error Banner when offline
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

            // Search bar (matching Web App)
            if (ws.agents.isNotEmpty() || searchQuery.isNotEmpty()) {
                item(key = "search") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(42.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(p.surfaceCard)
                            .border(0.75.dp, p.glassRim, RoundedCornerShape(12.dp))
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

            // Horizontal Filter Chips WITH Real Harness Logos (matching Web App)
            if (ws.agents.isNotEmpty() && (harnesses.size > 1 || machines.isNotEmpty() || ws.agents.size > 2)) {
                item(key = "filters") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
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

            // NEEDS YOUR INPUT cards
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
                            Text(
                                text = "${ws.livePrompts.size}",
                                color = p.toneBlocked,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                            )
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
                        Text(
                            text = "Agents",
                            color = p.inkMuted,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        val countLabel = if (hasActiveFilter) "${treeRows.size}/${ws.agents.size}" else "${ws.agents.size}"
                        Text(
                            text = countLabel,
                            color = p.inkDim,
                            fontSize = 12.5.sp,
                            fontFamily = FontFamily.Monospace,
                        )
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
                        Text(
                            text = "New / Resume",
                            color = p.toneWorking,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }

            // Main Agents Grouped Card (rounded-16dp, 1dp hairline dividers, parent/child tree)
            item(key = "agents-card") {
                val shape = RoundedCornerShape(16.dp)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(shape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), shape),
                ) {
                    when {
                        ws.loading && ws.agents.isEmpty() -> {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(24.dp),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                CircularProgressIndicator(
                                    color = p.toneWorking,
                                    strokeWidth = 2.dp,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(Modifier.width(10.dp))
                                Text("Connecting to ${ws.hostLabel}…", color = p.inkMuted, fontSize = 13.5.sp)
                            }
                        }

                        treeRows.isEmpty() -> {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 20.dp, vertical = 26.dp),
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
                                    text = if (ws.agents.isNotEmpty()) {
                                        "Try clearing your search or filter above."
                                    } else {
                                        "Ask below or tap + New / Resume to launch one."
                                    },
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
                                        color = p.glassRim.copy(alpha = 0.45f),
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

            // Non-ask Inbox Updates section OR All clear card (matching web/app.js!)
            if (ws.inboxUpdates.isNotEmpty()) {
                item(key = "updates-header") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "Updates · ${ws.inboxUpdates.size}",
                            color = p.inkMuted,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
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
                            .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), shape),
                    ) {
                        ws.inboxUpdates.forEachIndexed { idx, u ->
                            if (idx > 0) {
                                HorizontalDivider(thickness = 0.75.dp, color = p.glassRim.copy(alpha = 0.45f))
                            }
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
                                AgentBead(
                                    status = if (u.kind == "ready" || u.kind == "reply") "done" else "idle",
                                    size = 7.dp,
                                )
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
                                    modifier = Modifier
                                        .size(18.dp)
                                        .clickable { bridge.dismissPrompt(u.id) },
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
                            .border(0.75.dp, p.glassRim.copy(alpha = 0.55f), RoundedCornerShape(14.dp))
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

            // Stopped / Interruptible sessions quick resume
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
                            .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), shape),
                    ) {
                        ws.stopped.take(5).forEachIndexed { idx, s ->
                            if (idx > 0) {
                                HorizontalDivider(thickness = 0.75.dp, color = p.glassRim.copy(alpha = 0.45f))
                            }
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 11.dp),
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
                                        text = listOfNotNull(s.harness.takeIf { it.isNotBlank() }, s.folder.takeIf { it.isNotBlank() }, s.why.takeIf { it.isNotBlank() })
                                            .joinToString(" · "),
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

        // Bottom Ask Composer Bar wired to live /api/candidates + /api/send
        AskAgentsComposerDock(
            routing = ws.askRouting,
            candidates = ws.askCandidates,
            routeNote = ws.lastRouteNote,
            onQueryChanged = { q -> bridge.fetchAskCandidates(q) },
            onClearCandidates = { bridge.clearAskCandidates() },
            onSend = { prompt, cand -> bridge.sendAskQuery(prompt, cand) },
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
    val rim = if (active) Color.Transparent else p.glassRim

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
                modifier = Modifier
                    .size(15.dp)
                    .clip(RoundedCornerShape(4.dp)),
            )
        }
        Text(
            text = label,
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
                Text(
                    text = question.title.ifBlank { question.agent },
                    color = p.ink,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (question.agent.isNotBlank()) {
                    Text(
                        text = question.agent,
                        color = p.inkMuted,
                        fontSize = 11.5.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (question.pane.isNotBlank()) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(p.surfaceElevated)
                        .border(0.5.dp, p.glassRim, RoundedCornerShape(8.dp))
                        .clickable { onOpenTerminal() }
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                ) {
                    Text("Open", color = p.ink, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            Icon(
                imageVector = Icons.Rounded.Close,
                contentDescription = "Dismiss",
                tint = p.inkMuted,
                modifier = Modifier
                    .size(18.dp)
                    .clickable { onDismiss() },
            )
        }

        if (question.prompt.isNotBlank() && question.prompt != question.title) {
            Text(
                text = question.prompt,
                color = p.ink.copy(alpha = 0.92f),
                fontSize = 13.5.sp,
                lineHeight = 19.sp,
                maxLines = 5,
                overflow = TextOverflow.Ellipsis,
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
                            .border(0.75.dp, p.glassRim, RoundedCornerShape(11.dp))
                            .clickable { onPickOption(opt) }
                            .padding(horizontal = 10.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                    ) {
                        MeniscusKeyCapBadge(key = opt.key, tint = accentColor)
                        Text(
                            text = opt.label,
                            color = p.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                        )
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

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onTap() }
            .padding(start = 12.dp + indent, end = 10.dp, top = 11.dp, bottom = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        if (depth > 0) {
            Text(
                text = "↳",
                color = p.inkDim,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
            )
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
                Text(
                    text = agent.displayTitle,
                    color = p.ink,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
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
            Text(
                text = sub,
                color = p.inkMuted,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        // Two-step close button (matches web/app.js armedClosePane)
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

        Icon(
            imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
            contentDescription = null,
            tint = p.inkDim,
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun AskAgentsComposerDock(
    routing: Boolean,
    candidates: List<AskCandidateModel>,
    routeNote: String?,
    onQueryChanged: (String) -> Unit,
    onClearCandidates: () -> Unit,
    onSend: (String, AskCandidateModel?) -> Unit,
) {
    val p = LocalMeniscus.current
    var query by remember { mutableStateOf("") }

    LaunchedEffect(query) {
        if (query.trim().length < 2) {
            onClearCandidates()
            return@LaunchedEffect
        }
        delay(350)
        onQueryChanged(query)
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .imePadding(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // Live Ranked Candidates from /api/candidates
        AnimatedVisibility(visible = candidates.isNotEmpty() && query.isNotBlank()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.glassRim, RoundedCornerShape(14.dp))
                    .padding(vertical = 4.dp),
            ) {
                candidates.take(4).forEachIndexed { idx, cand ->
                    if (idx > 0) {
                        HorizontalDivider(thickness = 0.5.dp, color = p.glassRim.copy(alpha = 0.4f))
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                val text = query.trim()
                                query = ""
                                onSend(text, cand)
                            }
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
                        Text(
                            text = "$actionLabel · ${cand.scorePct}%",
                            color = p.toneWorking,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                }
            }
        }

        // Pill input bar matching Web App
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(22.dp))
                .background(p.surfaceCard)
                .border(0.75.dp, p.glassRim, RoundedCornerShape(22.dp)),
        ) {
            if (routing) ThinkingLine()
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(modifier = Modifier.weight(1f)) {
                    if (query.isEmpty()) {
                        Text(
                            text = "Ask your agents…",
                            color = p.inkMuted,
                            fontSize = 14.sp,
                        )
                    }
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = TextStyle(color = p.ink, fontSize = 14.sp),
                        cursorBrush = SolidColor(p.toneWorking),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(
                            onSend = {
                                if (query.isNotBlank()) {
                                    val prompt = query.trim()
                                    query = ""
                                    onSend(prompt, null)
                                }
                            },
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                val canSend = query.isNotBlank() && !routing
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(if (canSend) p.commitPrimaryBg else p.surfaceElevated)
                        .clickable(enabled = canSend) {
                            val prompt = query.trim()
                            query = ""
                            onSend(prompt, null)
                        },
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
// + New / Resume Session Bottom Sheet (1:1 Parity with Web App #newSheet)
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
        if (tab == "spawn") {
            bridge.fetchFolders(folderQuery)
        } else {
            bridge.fetchRecentSessions(resumeQuery)
        }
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
            // Segmented tabs: New Session | Resume Recent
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
                        Text(
                            text = lbl,
                            color = if (active) p.ink else p.inkMuted,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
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
                        unfocusedBorderColor = p.glassRim,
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
                                if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = p.glassRim.copy(alpha = 0.4f))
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
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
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
                        unfocusedBorderColor = p.glassRim,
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
                        text = "Start $selectedHarness session",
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
                        unfocusedBorderColor = p.glassRim,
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
                        Text(
                            text = "No recent sessions available to resume.",
                            color = p.inkMuted,
                            fontSize = 13.5.sp,
                            modifier = Modifier.padding(vertical = 20.dp),
                        )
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
                                    bridge.resumeSession(
                                        cwd = s.cwd,
                                        kind = s.harness,
                                        profile = s.profile,
                                        sessionId = s.id,
                                        mode = mode,
                                        onPaneReady = onPaneOpened,
                                    )
                                }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            HarnessLogoTile(harness = s.harness, size = 26.dp)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(s.title.ifBlank { s.folder.ifBlank { s.harness } }, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    text = listOfNotNull(
                                        s.harness.takeIf { it.isNotBlank() },
                                        s.profile,
                                        s.folder.takeIf { it.isNotBlank() },
                                        if (s.ageHours > 0) "${s.ageHours}h ago" else null,
                                    ).joinToString(" · "),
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
                                        bridge.resumeSession(
                                            cwd = s.cwd,
                                            kind = s.harness,
                                            profile = s.profile,
                                            sessionId = s.session,
                                            mode = if (s.session.isBlank()) "continue" else "",
                                            onPaneReady = onPaneOpened,
                                        )
                                    }
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                HarnessLogoTile(harness = s.harness, size = 26.dp)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(s.title.ifBlank { s.folder.ifBlank { s.name } }, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text("${s.harness} · ${s.folder}", color = p.inkMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
// PUSHED FULL-SCREEN SESSION / TERMINAL SCREEN (Not a bottom tab!)
// ---------------------------------------------------------------------------

@Composable
private fun SessionTerminalOverlay(
    paneId: String,
    ws: WorkspaceSnapshot,
    terminal: TerminalGridSnapshot,
    postureState: FoldPostureState,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    showCornerFlicks: Boolean,
    hardwareUppercase: Boolean,
    onSwitchPane: (String) -> Unit,
    onCloseOverlay: () -> Unit,
) {
    val p = LocalMeniscus.current
    val clipboard = LocalClipboardManager.current

    var keyDeckVisible by remember { mutableStateOf(true) }
    var showSwitcher by remember { mutableStateOf(false) }
    var showMoreMenu by remember { mutableStateOf(false) }
    var dictationState by remember { mutableStateOf(DictationState()) }

    val activeAgent = remember(ws.agents, paneId) { ws.agents.firstOrNull { it.id == paneId } }
    val title = activeAgent?.displayTitle ?: terminal.paneTitle.ifBlank { paneId }
    val harness = activeAgent?.baseHarness ?: terminal.harness
    val status = activeAgent?.status ?: if (terminal.connected) "working" else "idle"

    Column(
        modifier = Modifier
            .fillMaxSize()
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
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "Back",
                    tint = p.ink,
                    modifier = Modifier.size(21.dp),
                )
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
                            text = title,
                            color = p.ink,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 190.dp),
                        )
                        Icon(
                            imageVector = Icons.Rounded.KeyboardArrowDown,
                            contentDescription = "Switch session",
                            tint = p.inkMuted,
                            modifier = Modifier.size(16.dp),
                        )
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
                        val meta = listOfNotNull(
                            statusWord(status),
                            activeAgent?.remoteHost,
                            connText,
                        ).joinToString(" · ")
                        Text(
                            text = meta,
                            color = p.inkMuted,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                DropdownMenu(
                    expanded = showSwitcher,
                    onDismissRequest = { showSwitcher = false },
                ) {
                    if (ws.agents.isEmpty()) {
                        DropdownMenuItem(
                            text = { Text("No other live agents", color = p.inkMuted) },
                            onClick = { showSwitcher = false },
                        )
                    } else {
                        ws.agents.forEach { a ->
                            DropdownMenuItem(
                                leadingIcon = { HarnessLogoTile(harness = a.baseHarness, size = 22.dp, cornerRadius = 6.dp) },
                                text = {
                                    Column {
                                        Text(
                                            text = a.displayTitle,
                                            fontWeight = if (a.id == paneId) FontWeight.Bold else FontWeight.Medium,
                                            color = if (a.id == paneId) p.toneWorking else p.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Text(
                                            text = listOfNotNull(a.baseHarness, a.repo.takeIf { it.isNotBlank() }, a.remoteHost).joinToString(" · "),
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

            // More menu (Copy screen, Paste, Fit to phone, Show on Mac, Close session)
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
                    if (terminal.ownerLabel == "other") {
                        DropdownMenuItem(
                            text = { Text("Fit terminal to phone") },
                            onClick = {
                                showMoreMenu = false
                                bridge.takeTerminalOwnership()
                            },
                        )
                    } else if (terminal.macOpen && terminal.ownerLabel == "phone") {
                        DropdownMenuItem(
                            text = { Text("Give size back to Mac") },
                            onClick = {
                                showMoreMenu = false
                                bridge.releaseTerminalOwnership()
                            },
                        )
                    }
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
                            clipboard.getText()?.text?.takeIf { it.isNotEmpty() }?.let { clip ->
                                bridge.sendTerminalInput(clip)
                            }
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
                    HorizontalDivider(thickness = 0.5.dp, color = p.glassRim)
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
            }
        }

        // Optional clean ownership bar when Mac owns PTY size
        if (terminal.ownerLabel == "other") {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(p.surfaceElevated)
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "Mac sized · ${terminal.cols}×${terminal.rows}",
                    color = p.inkMuted,
                    fontSize = 11.5.sp,
                    fontFamily = FontFamily.Monospace,
                )
                Text(
                    text = "Fit to phone",
                    color = p.toneWorking,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable { bridge.takeTerminalOwnership() }
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                )
            }
        }

        HorizontalDivider(thickness = 0.75.dp, color = p.glassRim.copy(alpha = 0.55f))

        // Strictly Clipped Live Rust vt100 Terminal Viewport
        ReflexTerminalCanvas(
            snapshot = terminal,
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .clipToBounds(),
            onGridSizeChanged = { cols, rows -> bridge.resizeTerminal(cols, rows) },
            onTapFocus = {
                if (!terminal.connected && !terminal.connecting) {
                    bridge.selectAgentPane(paneId)
                }
            },
        )

        // Clean Nimvo KeyDeck
        AnimatedVisibility(visible = keyDeckVisible) {
            ReflexKeyDeck(
                mode = KeyDeckMode.TERMINAL,
                fullClamshell = postureState.posture.prefersFullKeyboard,
                focusedApp = DefaultMacApps.claude,
                customShortcuts = ws.customShortcuts,
                dictation = dictationState,
                micPassthroughLive = false,
                showCornerFlicks = showCornerFlicks,
                hardwareUppercaseClamshell = hardwareUppercase,
                onEmitOutput = { label, encoded, _ ->
                    bridge.sendTerminalInput(encoded, label)
                },
                onShortcutTap = { sc ->
                    val payload = sc.steps.joinToString("")
                    bridge.sendTerminalInput(payload, sc.label)
                },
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
                    val next = when (dictationState.language) {
                        "English" -> "Auto"
                        else -> "English"
                    }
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

// ---------------------------------------------------------------------------
// 2. FEED SCREEN (Strict Column Layout — Zero Overlapping Elements!)
// ---------------------------------------------------------------------------

private enum class FeedFilter(val label: String) {
    ALL("All"),
    ASKING("Needs you"),
    UNREAD("Unread"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FeedScreen(
    items: List<FeedItemModel>,
    bridge: ReflexCoreBridge,
    onPlayNativeVideo: (FeedItemModel) -> Unit,
    onOpenAgentTerminal: (String) -> Unit,
) {
    val p = LocalMeniscus.current
    val scope = rememberCoroutineScope()
    var filter by remember { mutableStateOf(FeedFilter.ALL) }
    var repliesSheetPostId by remember { mutableStateOf<String?>(null) }
    var replyDraft by remember { mutableStateOf("") }

    val filtered = remember(items, filter) {
        when (filter) {
            FeedFilter.ALL -> items
            FeedFilter.ASKING -> items.filter { it.isActionableAsk }
            FeedFilter.UNREAD -> items.filter { it.unread }
        }
    }

    val pagerState = rememberPagerState(pageCount = { filtered.size.coerceAtLeast(1) })
    val currentPost = filtered.getOrNull(pagerState.currentPage)

    LaunchedEffect(currentPost?.id) {
        currentPost?.let { post ->
            if (post.unread) bridge.markFeedRead(post.id)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(p.canvasBg),
    ) {
        // Segmented story progress bar (tight top padding)
        if (filtered.isNotEmpty()) {
            val shownBars = filtered.size.coerceAtMost(24)
            val activeBar = if (filtered.size <= 24) pagerState.currentPage else {
                ((pagerState.currentPage.toFloat() / filtered.size.coerceAtLeast(1)) * shownBars).toInt().coerceIn(0, shownBars - 1)
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                repeat(shownBars) { idx ->
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(2.5.dp)
                            .clip(CircleShape)
                            .background(
                                when {
                                    idx == activeBar -> p.ink
                                    idx < activeBar -> p.ink.copy(alpha = 0.45f)
                                    else -> p.ink.copy(alpha = 0.16f)
                                },
                            ),
                    )
                }
            }
        }

        // Compact Top HUD Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = if (filtered.isEmpty()) "0 / 0" else "${pagerState.currentPage + 1} / ${filtered.size}",
                color = p.inkMuted,
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
            )

            Row(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FeedFilter.entries.forEach { f ->
                    FilterChipPill(
                        label = f.label,
                        active = filter == f,
                        onClick = {
                            filter = f
                            scope.launch { pagerState.scrollToPage(0) }
                        },
                    )
                }
            }

            if (filtered.size > 1) {
                Box(
                    modifier = Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(p.surfaceCard)
                        .clickable(enabled = pagerState.currentPage > 0) {
                            scope.launch { pagerState.animateScrollToPage((pagerState.currentPage - 1).coerceAtLeast(0)) }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.KeyboardArrowUp, contentDescription = "Previous", tint = p.ink, modifier = Modifier.size(18.dp))
                }
                Box(
                    modifier = Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(p.surfaceCard)
                        .clickable(enabled = pagerState.currentPage < filtered.lastIndex) {
                            scope.launch { pagerState.animateScrollToPage((pagerState.currentPage + 1).coerceAtMost(filtered.lastIndex)) }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.KeyboardArrowDown, contentDescription = "Next", tint = p.ink, modifier = Modifier.size(18.dp))
                }
            }

            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .background(p.surfaceCard)
                    .clickable { bridge.refreshNow() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.Refresh, contentDescription = "Refresh feed", tint = p.inkMuted, modifier = Modifier.size(16.dp))
            }
        }

        // Main Content Viewport (Strictly bounded — NEVER overlaps footer!)
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .clipToBounds(),
        ) {
            if (filtered.isEmpty()) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(32.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Icon(Icons.Rounded.SmartDisplay, contentDescription = null, tint = p.inkDim, modifier = Modifier.size(40.dp))
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = if (items.isEmpty()) "No feed updates yet" else "No matching feed posts",
                        color = p.ink,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = "Agent discoveries, decisions, screenshots, and reels appear here live.",
                        color = p.inkMuted,
                        fontSize = 13.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            } else {
                VerticalPager(
                    state = pagerState,
                    modifier = Modifier.fillMaxSize(),
                ) { pageIdx ->
                    val post = filtered.getOrNull(pageIdx) ?: return@VerticalPager
                    FeedPostCardBody(
                        post = post,
                        bridge = bridge,
                        onPlayVideo = { onPlayNativeVideo(post) },
                        onSelectOption = { opt -> bridge.replyFeed(post.id, opt.label, opt.key) },
                    )
                }
            }
        }

        // Strictly Separated Footer (Author Row + Inline Reply Pill)
        if (currentPost != null) {
            HorizontalDivider(thickness = 0.75.dp, color = p.glassRim.copy(alpha = 0.55f))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(p.surfaceCard)
                    .padding(horizontal = 14.dp, vertical = 10.dp)
                    .imePadding(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // Author row
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    HarnessLogoTile(
                        harness = currentPost.authorKind.ifBlank { currentPost.author },
                        size = 24.dp,
                        cornerRadius = 7.dp,
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "@${currentPost.author}",
                            color = p.ink,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        val meta = listOfNotNull(
                            currentPost.project.takeIf { it.isNotBlank() },
                            currentPost.machineName,
                            currentPost.timestamp.takeIf { it.isNotBlank() },
                        ).joinToString(" · ")
                        if (meta.isNotBlank()) {
                            Text(
                                text = meta,
                                color = p.inkMuted,
                                fontSize = 11.5.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }

                    // Open agent terminal button
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.surfaceElevated)
                            .border(0.75.dp, p.glassRim, RoundedCornerShape(999.dp))
                            .clickable {
                                bridge.openFeedAuthor(currentPost.id) { pane ->
                                    onOpenAgentTerminal(pane)
                                }
                            }
                            .padding(horizontal = 11.dp, vertical = 6.dp),
                    ) {
                        Text("Open", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }

                    // Replies pill
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.surfaceElevated)
                            .border(0.75.dp, p.glassRim, RoundedCornerShape(999.dp))
                            .clickable { repliesSheetPostId = currentPost.id }
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(Icons.Rounded.ChatBubbleOutline, contentDescription = "Replies", tint = p.inkMuted, modifier = Modifier.size(14.dp))
                        Text("${currentPost.replies.size}", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }

                // Inline reply input pill
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.surfaceElevated)
                        .border(0.75.dp, p.glassRim, RoundedCornerShape(999.dp))
                        .padding(start = 14.dp, end = 5.dp, top = 5.dp, bottom = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Box(modifier = Modifier.weight(1f)) {
                        if (replyDraft.isEmpty()) {
                            Text(
                                text = "Reply to ${currentPost.author}…",
                                color = p.inkMuted,
                                fontSize = 13.5.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        BasicTextField(
                            value = replyDraft,
                            onValueChange = { replyDraft = it },
                            singleLine = true,
                            textStyle = TextStyle(color = p.ink, fontSize = 13.5.sp),
                            cursorBrush = SolidColor(p.toneWorking),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                            keyboardActions = KeyboardActions(
                                onSend = {
                                    if (replyDraft.isNotBlank()) {
                                        bridge.replyFeed(currentPost.id, replyDraft)
                                        replyDraft = ""
                                    }
                                },
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    val canReply = replyDraft.isNotBlank()
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(if (canReply) p.toneWorking else Color.Transparent)
                            .clickable(enabled = canReply) {
                                bridge.replyFeed(currentPost.id, replyDraft)
                                replyDraft = ""
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.Send,
                            contentDescription = "Send reply",
                            tint = if (canReply) Color.White else p.inkDim,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
            }
        }
    }

    // Replies ModalBottomSheet
    val sheetPost = remember(items, repliesSheetPostId) {
        repliesSheetPostId?.let { id -> items.firstOrNull { it.id == id } }
    }
    if (sheetPost != null) {
        FeedRepliesSheet(
            post = sheetPost,
            onDismiss = { repliesSheetPostId = null },
            onSendReply = { text -> bridge.replyFeed(sheetPost.id, text) },
        )
    }
}

@Composable
private fun FeedPostCardBody(
    post: FeedItemModel,
    bridge: ReflexCoreBridge,
    onPlayVideo: () -> Unit,
    onSelectOption: (FeedOptionModel) -> Unit,
) {
    val p = LocalMeniscus.current
    val firstImg = post.firstImage
    val hasVideo = post.videoPath != null

    var loadedBitmap by remember(firstImg?.path, firstImg?.machine) { mutableStateOf<ImageBitmap?>(null) }
    var imageLoading by remember(firstImg?.path, firstImg?.machine) { mutableStateOf(firstImg != null) }

    LaunchedEffect(firstImg?.path, firstImg?.machine) {
        if (firstImg == null) {
            loadedBitmap = null
            imageLoading = false
            return@LaunchedEffect
        }
        imageLoading = true
        loadedBitmap = bridge.loadMediaBitmap(firstImg.path, firstImg.machine)
        imageLoading = false
    }

    val kindTone = when (post.kind.lowercase()) {
        "ask", "decision", "blocker" -> p.toneBlocked
        "discovery", "review" -> p.toneRoute
        else -> p.toneWorking
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Visual media stage (image or video)
        if (firstImg != null || hasVideo) {
            val mediaShape = RoundedCornerShape(16.dp)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 200.dp, max = 380.dp)
                    .clip(mediaShape)
                    .background(if (p.isDark) Color(0xFF0E1017) else Color(0xFFE7E9F2))
                    .border(0.75.dp, p.glassRim, mediaShape)
                    .clickable(enabled = hasVideo) { onPlayVideo() },
                contentAlignment = Alignment.Center,
            ) {
                when {
                    loadedBitmap != null -> {
                        Image(
                            bitmap = loadedBitmap!!,
                            contentDescription = firstImg?.displayPath ?: post.title,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    imageLoading -> {
                        CircularProgressIndicator(color = p.toneWorking, strokeWidth = 2.dp, modifier = Modifier.size(26.dp))
                    }
                    hasVideo -> {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.padding(24.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(56.dp)
                                    .clip(CircleShape)
                                    .background(p.toneWorking),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.PlayArrow, contentDescription = "Play HDR video", tint = Color.White, modifier = Modifier.size(32.dp))
                            }
                            Text("Play HDR video reel", color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                if (hasVideo && loadedBitmap != null) {
                    Box(
                        modifier = Modifier
                            .size(54.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.65f))
                            .border(1.dp, Color.White.copy(alpha = 0.4f), CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.PlayArrow, contentDescription = "Play video", tint = Color.White, modifier = Modifier.size(30.dp))
                    }
                }
            }
        }

        // Clean Text / Decision Card
        val cardShape = RoundedCornerShape(18.dp)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(cardShape)
                .background(p.surfaceCard)
                .border(
                    width = if (post.isActionableAsk) 1.25.dp else 0.75.dp,
                    color = if (post.isActionableAsk) kindTone.copy(alpha = 0.5f) else p.glassRim.copy(alpha = 0.7f),
                    shape = cardShape,
                )
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(kindTone.copy(alpha = 0.16f))
                        .padding(horizontal = 9.dp, vertical = 3.dp),
                ) {
                    Text(
                        text = post.kind.uppercase(Locale.US),
                        color = kindTone,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.6.sp,
                    )
                }
                if (post.status == "resolved") {
                    Text("Resolved", color = p.toneDone, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                }
                if (post.project.isNotBlank()) {
                    Text(
                        text = post.project,
                        color = p.inkMuted,
                        fontSize = 11.5.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            if (post.title.isNotBlank()) {
                Text(
                    text = post.title,
                    color = p.ink,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    lineHeight = 23.sp,
                )
            }

            if (post.summary.isNotBlank()) {
                Text(
                    text = post.summary,
                    color = p.ink.copy(alpha = 0.9f),
                    fontSize = 14.sp,
                    lineHeight = 21.sp,
                )
            }

            if (post.options.isNotEmpty()) {
                Spacer(Modifier.height(2.dp))
                Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    post.options.forEach { opt ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.surfaceElevated)
                                .border(0.75.dp, p.glassRim, RoundedCornerShape(12.dp))
                                .clickable { onSelectOption(opt) }
                                .padding(horizontal = 11.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            MeniscusKeyCapBadge(key = opt.key, tint = kindTone)
                            Text(opt.label, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FeedRepliesSheet(
    post: FeedItemModel,
    onDismiss: () -> Unit,
    onSendReply: (String) -> Unit,
) {
    val p = LocalMeniscus.current
    var draft by remember { mutableStateOf("") }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = p.surfaceCard,
        contentColor = p.ink,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "Replies (${post.replies.size})",
                color = p.ink,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
            )

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 300.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (post.replies.isEmpty()) {
                    Text("No replies yet. Write a response below.", color = p.inkMuted, fontSize = 13.sp, modifier = Modifier.padding(vertical = 12.dp))
                } else {
                    post.replies.forEach { r ->
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.surfaceElevated)
                                .padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(r.authorLabel, color = p.ink, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                                Text(r.timeAgo, color = p.inkMuted, fontSize = 11.sp)
                            }
                            Text(r.text, color = p.ink.copy(alpha = 0.9f), fontSize = 13.5.sp, lineHeight = 19.sp)
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it },
                    placeholder = { Text("Add a reply…", fontSize = 13.sp) },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = p.ink,
                        unfocusedTextColor = p.ink,
                        focusedBorderColor = p.toneWorking,
                        unfocusedBorderColor = p.glassRim,
                    ),
                )
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(if (draft.isNotBlank()) p.toneWorking else p.surfaceElevated)
                        .clickable(enabled = draft.isNotBlank()) {
                            onSendReply(draft)
                            draft = ""
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = "Send",
                        tint = if (draft.isNotBlank()) Color.White else p.inkDim,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 3. MACS / DESKTOPS SCREEN (Live /api/desktops + Embedded voxl + Phone Share)
// ---------------------------------------------------------------------------

@Composable
private fun DesktopsScreen(
    ws: WorkspaceSnapshot,
    host: NativeHostActions,
    bridge: ReflexCoreBridge,
) {
    val p = LocalMeniscus.current

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "header") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column {
                    Text("Macs", color = p.ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text(
                        text = ws.hostLabel.ifBlank { "Tailscale" },
                        color = p.inkMuted,
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                }
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.glassRim, CircleShape)
                        .clickable { bridge.refreshNow() },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.Refresh, contentDescription = "Refresh desktops", tint = p.inkMuted, modifier = Modifier.size(17.dp))
                }
            }
        }

        if (ws.desktops.isEmpty()) {
            item(key = "no-desktops") {
                val shape = RoundedCornerShape(16.dp)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(shape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.glassRim, shape)
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text("No Macs available yet", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        text = "Make sure Reflex is running on your Mac over Tailscale, then pull or tap refresh.",
                        color = p.inkMuted,
                        fontSize = 13.sp,
                    )
                }
            }
        } else {
            items(ws.desktops, key = { it.id }) { machine ->
                val starting = machine.id in ws.startingDesktopIds || machine.phase == "starting"
                val running = machine.phase == "running"
                val shape = RoundedCornerShape(16.dp)

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(shape)
                        .background(p.surfaceCard)
                        .border(
                            width = if (running) 1.25.dp else 0.75.dp,
                            color = if (running) p.toneDone.copy(alpha = 0.55f) else p.glassRim.copy(alpha = 0.7f),
                            shape = shape,
                        )
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(38.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(p.surfaceElevated),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.DesktopMac, contentDescription = null, tint = if (running) p.toneDone else p.ink, modifier = Modifier.size(20.dp))
                        }
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(machine.name, color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (machine.local) {
                                    Box(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(p.toneWorking.copy(alpha = 0.16f))
                                            .padding(horizontal = 6.dp, vertical = 1.dp),
                                    ) {
                                        Text("Host", color = p.toneWorking, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                            val statusText = when {
                                starting -> "Starting voxl…"
                                running -> listOfNotNull(
                                    "Streaming",
                                    if (machine.viewers > 0) "${machine.viewers} viewer${if (machine.viewers == 1) "" else "s"}" else null,
                                    machine.model,
                                ).joinToString(" · ")
                                !machine.online -> "Offline"
                                !machine.voxlInstalled -> "voxl not installed"
                                else -> listOfNotNull(
                                    "Ready",
                                    machine.model ?: machine.os,
                                    machine.voxlVersion?.let { "voxl $it" },
                                ).joinToString(" · ")
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                AgentBead(
                                    status = when {
                                        running -> "done"
                                        starting -> "blocked"
                                        !machine.online -> "idle"
                                        else -> "working"
                                    },
                                    size = 6.dp,
                                )
                                Text(statusText, color = p.inkMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }

                    if (!machine.error.isNullOrBlank()) {
                        Text(machine.error, color = p.toneDanger, fontSize = 12.sp)
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val canConnect = machine.online && machine.voxlInstalled && !starting
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .height(40.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (canConnect) p.toneWorking else p.surfaceElevated)
                                .clickable(enabled = canConnect) {
                                    bridge.startAndConnectDesktop(machine.id, machine.name)
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = when {
                                    starting -> "Starting…"
                                    running -> "Open Desktop"
                                    else -> "Connect"
                                },
                                color = if (canConnect) Color.White else p.inkDim,
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        if (running) {
                            Box(
                                modifier = Modifier
                                    .height(40.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(p.toneDanger.copy(alpha = 0.16f))
                                    .border(0.75.dp, p.toneDanger.copy(alpha = 0.45f), RoundedCornerShape(10.dp))
                                    .clickable { bridge.stopDesktop(machine.id) }
                                    .padding(horizontal = 16.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text("Stop", color = p.toneDanger, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }
        }

        // This Phone (Native Android Screen Share & Remote Control Card)
        item(key = "this-phone-card") {
            val shape = RoundedCornerShape(16.dp)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(shape)
                    .background(p.surfaceCard)
                    .border(
                        width = if (host.isSharing) 1.25.dp else 0.75.dp,
                        color = if (host.isSharing) p.toneDone.copy(alpha = 0.55f) else p.glassRim.copy(alpha = 0.7f),
                        shape = shape,
                    )
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(38.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.surfaceElevated),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.PhoneAndroid,
                            contentDescription = null,
                            tint = if (host.isSharing) p.toneDone else p.ink,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text("This Phone (Screen Share)", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            text = when {
                                host.isSharing && host.shareJoined -> "Viewer connected · sharing live"
                                host.isSharing -> "Waiting for viewer on Mac"
                                else -> "Stream this Android screen to your Mac"
                            },
                            color = if (host.isSharing) p.toneDone else p.inkMuted,
                            fontSize = 12.sp,
                        )
                    }
                }

                if (host.isSharing) {
                    val code = host.shareCode
                    if (!host.shareJoined && !code.isNullOrBlank() && code.length == 8) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(p.surfaceElevated)
                                .padding(vertical = 12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text("PAIRING PIN", color = p.inkMuted, fontSize = 10.5.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp)
                            Text(
                                text = code.chunked(4).joinToString(" "),
                                color = p.toneWorking,
                                fontSize = 26.sp,
                                fontWeight = FontWeight.Bold,
                                fontFamily = FontFamily.Monospace,
                                letterSpacing = 2.sp,
                            )
                        }
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(42.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.toneDanger.copy(alpha = 0.18f))
                            .border(0.75.dp, p.toneDanger.copy(alpha = 0.5f), RoundedCornerShape(10.dp))
                            .clickable { host.onStopSharing() },
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.StopCircle, contentDescription = null, tint = p.toneDanger, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(7.dp))
                        Text("Stop sharing", color = p.toneDanger, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(
                            modifier = Modifier
                                .weight(1f)
                                .height(40.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(p.toneWorking)
                                .clickable { host.onScanShareQr() },
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.QrCodeScanner, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Scan to share", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                        Row(
                            modifier = Modifier
                                .weight(1f)
                                .height(40.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(p.surfaceElevated)
                                .border(0.75.dp, p.glassRim, RoundedCornerShape(10.dp))
                                .clickable { host.onShareWithPin() },
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.Pin, contentDescription = null, tint = p.ink, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Share with PIN", color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }

                // Accessibility readiness status row
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(p.surfaceElevated)
                        .clickable { host.onOpenAccessibilitySettings() }
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.AccessibilityNew,
                        contentDescription = null,
                        tint = if (host.accessibilityReady) p.toneDone else p.inkMuted,
                        modifier = Modifier.size(18.dp),
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Remote touch control (Accessibility)", color = p.ink, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                        Text(
                            text = if (host.accessibilityReady) "Enabled — Mac can tap & type on this phone" else "Tap to enable in Android Accessibility settings",
                            color = if (host.accessibilityReady) p.toneDone else p.inkMuted,
                            fontSize = 11.sp,
                        )
                    }
                    Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.inkDim, modifier = Modifier.size(17.dp))
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun EmbeddedDesktopViewer(
    url: String,
    machineName: String,
    machineId: String?,
    chromeClientFactory: () -> WebChromeClient,
    onBack: () -> Unit,
    onStop: (String) -> Unit,
) {
    val p = LocalMeniscus.current
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        AndroidView(
            factory = { ctx ->
                WebView(ctx).apply {
                    setBackgroundColor(android.graphics.Color.BLACK)
                    with(settings) {
                        userAgentString += " ReflexAndroid"
                        javaScriptEnabled = true
                        domStorageEnabled = true
                        allowFileAccess = false
                        allowContentAccess = false
                        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                        mediaPlaybackRequiresUserGesture = false
                    }
                    CookieManager.getInstance().setAcceptCookie(true)
                    CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
                    webViewClient = WebViewClient()
                    webChromeClient = chromeClientFactory()
                    loadUrl(url)
                }
            },
            update = { view ->
                if (view.url != url && !url.isBlank()) {
                    view.loadUrl(url)
                }
            },
            onRelease = { view ->
                view.stopLoading()
                view.loadUrl("about:blank")
                view.destroy()
            },
            modifier = Modifier.fillMaxSize(),
        )

        // Sleek floating top-left Back pill
        Row(
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(12.dp)
                .meniscusGlass(
                    shape = RoundedCornerShape(999.dp),
                    fill = Color(0xC012141B),
                    elevation = 10.dp,
                )
                .clickable { onBack() }
                .padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Disconnect view", tint = Color.White, modifier = Modifier.size(16.dp))
            Text(machineName, color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
        }

        if (!machineId.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(12.dp)
                    .meniscusGlass(
                        shape = RoundedCornerShape(999.dp),
                        fill = Color(0xC032161C),
                        borderColor = p.toneDanger.copy(alpha = 0.5f),
                        elevation = 10.dp,
                    )
                    .clickable { onStop(machineId) }
                    .padding(horizontal = 12.dp, vertical = 7.dp),
            ) {
                Text("Stop stream", color = Color(0xFFFFA4AB), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 4. PROFILES SCREEN (Live GET /api/profiles matching frontend/src/Profiles.tsx)
// ---------------------------------------------------------------------------

@Composable
private fun ProfilesScreen(
    ws: WorkspaceSnapshot,
    bridge: ReflexCoreBridge,
    onLaunchProfile: (String) -> Unit,
) {
    val p = LocalMeniscus.current

    LaunchedEffect(Unit) {
        if (ws.profiles.isEmpty() && !ws.profilesLoading) {
            bridge.fetchProfiles()
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "profiles-header") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column {
                    Text("Profiles", color = p.ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text("Live account usage & sync status", color = p.inkMuted, fontSize = 12.sp)
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.glassRim, RoundedCornerShape(999.dp))
                        .clickable(enabled = !ws.profilesLoading) { bridge.fetchProfiles() }
                        .padding(horizontal = 12.dp, vertical = 7.dp),
                ) {
                    Text(
                        text = if (ws.profilesLoading) "Loading…" else "Refresh",
                        color = if (ws.profilesLoading) p.inkMuted else p.ink,
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        if (!ws.profilesError.isNullOrBlank()) {
            item(key = "profiles-error") {
                Text(
                    text = "Couldn't refresh profiles: ${ws.profilesError}",
                    color = p.toneDanger,
                    fontSize = 13.sp,
                )
            }
        }

        if (ws.profilesLoading && ws.profiles.isEmpty()) {
            item(key = "profiles-loading") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 32.dp),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(color = p.toneWorking, strokeWidth = 2.dp, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(10.dp))
                    Text("Loading profiles…", color = p.inkMuted, fontSize = 13.5.sp)
                }
            }
        } else if (ws.profiles.isEmpty()) {
            item(key = "profiles-empty") {
                val shape = RoundedCornerShape(16.dp)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(shape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.glassRim, shape)
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text("No profiles found", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        text = "No Claude, Codex, or Antigravity profiles are configured on this Mac yet.",
                        color = p.inkMuted,
                        fontSize = 13.sp,
                    )
                }
            }
        } else {
            items(ws.profiles, key = { it.name }) { profile ->
                ProfileUsageCard(
                    profile = profile,
                    onStartSession = { onLaunchProfile(profile.name) },
                )
            }
        }
    }
}

@Composable
private fun ProfileUsageCard(
    profile: ProfileModel,
    onStartSession: () -> Unit,
) {
    val p = LocalMeniscus.current
    val shape = RoundedCornerShape(16.dp)
    val hasWarning = profile.warning || profile.behindMachines.isNotEmpty() || profile.usageStale || profile.windows.isEmpty()

    val tokenLife = remember(profile.tokenExpiresMs) {
        val exp = profile.tokenExpiresMs ?: return@remember null
        val mins = ((exp - System.currentTimeMillis()) / 60_000L).toInt()
        when {
            mins < 0 -> "token expired"
            mins < 60 -> "token ${mins}m left"
            mins < 2880 -> "token ${mins / 60}h left"
            else -> "token ${mins / 1440}d left"
        }
    }
    val subtitle = listOfNotNull(profile.plan, tokenLife).joinToString(" · ")
        .ifBlank { if (hasWarning) "Check usage" else "Signed in" }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surfaceCard)
            .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), shape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            HarnessLogoTile(harness = profile.harness, size = 34.dp, cornerRadius = 9.dp)
            Column(modifier = Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = profile.name,
                        color = p.ink,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (profile.isDefault) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(p.toneWorking.copy(alpha = 0.16f))
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                        ) {
                            Text("Default", color = p.toneWorking, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
                Text(
                    text = subtitle,
                    color = if (hasWarning) p.toneBlocked else p.inkMuted,
                    fontSize = 12.sp,
                )
            }
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(p.surfaceElevated)
                    .border(0.75.dp, p.glassRim, RoundedCornerShape(999.dp))
                    .clickable { onStartSession() }
                    .padding(horizontal = 11.dp, vertical = 6.dp),
            ) {
                Text("New", color = p.toneWorking, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        if (!profile.refreshOwner.isNullOrBlank()) {
            Text(
                text = "Refresh owner · ${profile.refreshOwner}",
                color = p.inkMuted,
                fontSize = 11.5.sp,
            )
        }

        if (profile.windows.isEmpty()) {
            Text("Usage unavailable", color = p.inkDim, fontSize = 12.sp)
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                profile.windows.forEach { w ->
                    val pct = w.percent.coerceIn(0, 100)
                    val barColor = when {
                        pct >= 90 -> p.toneDanger
                        pct >= 70 -> p.toneBlocked
                        else -> p.toneWorking
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(w.label.ifBlank { "Quota" }, color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                            Text(
                                text = "$pct% used",
                                color = p.ink,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFamily = FontFamily.Monospace,
                            )
                        }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(6.dp)
                                .clip(CircleShape)
                                .background(p.surfaceElevated),
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxHeight()
                                    .fillMaxWidth(pct / 100f)
                                    .clip(CircleShape)
                                    .background(barColor),
                            )
                        }
                        if (w.resetsAtMs != null && pct > 0) {
                            Text(
                                text = "Resets ${formatShortTimestamp(w.resetsAtMs)}",
                                color = p.inkDim,
                                fontSize = 11.sp,
                            )
                        }
                    }
                }
            }
        }

        if (profile.currentMachines.isNotEmpty() || profile.behindMachines.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                profile.currentMachines.forEach { m ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(p.toneDone.copy(alpha = 0.14f))
                            .padding(horizontal = 7.dp, vertical = 3.dp),
                    ) {
                        Text("✓ $m", color = p.toneDone, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                    }
                }
                profile.behindMachines.forEach { m ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(p.toneBlocked.copy(alpha = 0.16f))
                            .padding(horizontal = 7.dp, vertical = 3.dp),
                    ) {
                        Text("⚠ $m · Behind", color = p.toneBlocked, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}

private fun formatShortTimestamp(epochMs: Long): String =
    SimpleDateFormat("MMM d, h:mm a", Locale.getDefault()).format(Date(epochMs))

// ---------------------------------------------------------------------------
// 5. SETTINGS SCREEN
// ---------------------------------------------------------------------------

@Composable
private fun SettingsScreen(
    ws: WorkspaceSnapshot,
    host: NativeHostActions,
    themeMode: MeniscusThemeMode,
    onThemeChange: (MeniscusThemeMode) -> Unit,
    showCornerFlicks: Boolean,
    onShowCornerFlicksChange: (Boolean) -> Unit,
    hardwareUppercase: Boolean,
    onHardwareUppercaseChange: (Boolean) -> Unit,
) {
    val p = LocalMeniscus.current
    val cardShape = RoundedCornerShape(16.dp)

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "settings-header") {
            Text("Settings", color = p.ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        }

        // Paired Mac card
        item(key = "paired-mac") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(cardShape)
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), cardShape)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    AgentBead(status = if (ws.connected) "done" else "idle", size = 8.dp)
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Paired Mac", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            text = host.pairedOrigin?.removePrefix("https://") ?: "Not paired",
                            color = p.inkMuted,
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    SettingsActionPill("Scan QR", Icons.Rounded.QrCodeScanner, host.onScanPairQr, Modifier.weight(1f))
                    SettingsActionPill("QR Image", Icons.Rounded.Image, host.onOpenQrImage, Modifier.weight(1f))
                    SettingsActionPill("Paste Link", Icons.Rounded.Link, host.onPastePairLink, Modifier.weight(1f))
                }
            }
        }

        // Appearance selector
        item(key = "appearance") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(cardShape)
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), cardShape)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Appearance", color = p.ink, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(p.surfaceElevated)
                        .padding(3.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    listOf(
                        MeniscusThemeMode.SYSTEM to "System",
                        MeniscusThemeMode.DARK to "Dark",
                        MeniscusThemeMode.LIGHT to "Light",
                    ).forEach { (m, label) ->
                        val active = themeMode == m
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(8.dp))
                                .background(if (active) p.surfaceCard else Color.Transparent)
                                .clickable { onThemeChange(m) }
                                .padding(vertical = 8.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = label,
                                color = if (active) p.ink else p.inkMuted,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
            }
        }

        // Notifications & Phone Control
        item(key = "notifications-control") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(cardShape)
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), cardShape),
            ) {
                SettingsToggleRow(
                    title = "Background alerts",
                    subtitle = "Notify when agents need input or post to Feed",
                    checked = host.alertsEnabled,
                    onCheckedChange = { host.onToggleAlerts() },
                )
                HorizontalDivider(thickness = 0.75.dp, color = p.glassRim.copy(alpha = 0.45f))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { host.onOpenAccessibilitySettings() }
                        .padding(horizontal = 14.dp, vertical = 13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(Icons.Rounded.AccessibilityNew, contentDescription = null, tint = if (host.accessibilityReady) p.toneDone else p.inkMuted, modifier = Modifier.size(19.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Phone Accessibility control", color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                        Text(
                            text = if (host.accessibilityReady) "Active" else "Off — tap to open Android settings",
                            color = if (host.accessibilityReady) p.toneDone else p.inkMuted,
                            fontSize = 12.sp,
                        )
                    }
                    Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.inkDim, modifier = Modifier.size(18.dp))
                }
            }
        }

        // KeyDeck preferences
        item(key = "keydeck-prefs") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(cardShape)
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), cardShape),
            ) {
                SettingsToggleRow(
                    title = "Corner flick hints",
                    subtitle = "Show subtle secondary symbol labels on key corners",
                    checked = showCornerFlicks,
                    onCheckedChange = onShowCornerFlicksChange,
                )
                HorizontalDivider(thickness = 0.75.dp, color = p.glassRim.copy(alpha = 0.45f))
                SettingsToggleRow(
                    title = "Clamshell uppercase keycaps",
                    subtitle = "Match MacBook hardware keycaps on foldables & landscape",
                    checked = hardwareUppercase,
                    onCheckedChange = onHardwareUppercaseChange,
                )
            }
        }

        // Classic Web App Fallback + Rust Core Info
        item(key = "classic-and-core") {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(cardShape)
                    .background(p.surfaceCard)
                    .border(0.75.dp, p.glassRim.copy(alpha = 0.7f), cardShape),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { host.onSwitchToLegacyWebView() }
                        .padding(horizontal = 14.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(Icons.Rounded.Web, contentDescription = null, tint = p.toneWorking, modifier = Modifier.size(19.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Open Classic Web App", color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                        Text("Switch to the WebView shell hosted by your Mac", color = p.inkMuted, fontSize = 12.sp)
                    }
                    Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, contentDescription = null, tint = p.inkDim, modifier = Modifier.size(18.dp))
                }
                HorizontalDivider(thickness = 0.75.dp, color = p.glassRim.copy(alpha = 0.45f))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column {
                        Text("Rust Core (libreflex_client)", color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                        Text(
                            text = if (ws.rustCoreActive) {
                                "v${ws.rustCoreVersion ?: "0.1.0"} · ${ws.rustTokenVersion ?: "meniscus"}"
                            } else {
                                "JVM fallback mode"
                            },
                            color = p.inkMuted,
                            fontSize = 11.5.sp,
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                    AgentBead(status = if (ws.rustCoreActive) "done" else "idle", size = 7.dp)
                }
            }
        }
    }
}

@Composable
private fun SettingsActionPill(
    label: String,
    icon: ImageVector,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = modifier
            .height(38.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(p.surfaceElevated)
            .border(0.75.dp, p.glassRim, RoundedCornerShape(10.dp))
            .clickable { onClick() }
            .padding(horizontal = 8.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = p.ink, modifier = Modifier.size(15.dp))
        Spacer(Modifier.width(5.dp))
        Text(label, color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
private fun SettingsToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onCheckedChange(!checked) }
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = p.inkMuted, fontSize = 12.sp)
        }
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = p.toneWorking,
            ),
        )
    }
}
