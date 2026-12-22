package dev.reflex.phone.ui

import android.app.Activity
import android.view.HapticFeedbackConstants
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.CheckCircleOutline
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DesktopMac
import androidx.compose.material.icons.rounded.DynamicFeed
import androidx.compose.material.icons.rounded.HighQuality
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Keyboard
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.automirrored.rounded.ScreenShare
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Snooze
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material.icons.rounded.Web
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
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.hypot

enum class ReflexTab(val wireName: String, val label: String, val icon: ImageVector) {
    AGENTS("agents", "Agents", Icons.Rounded.Hub),
    FEED("feed", "Feed", Icons.Rounded.DynamicFeed),
    TERMINAL("terminal", "Terminal", Icons.Rounded.Terminal),
    DESKTOPS("desktop", "Desktops", Icons.Rounded.DesktopMac),
    SETTINGS("settings", "Settings", Icons.Rounded.Settings),
    ;

    companion object {
        fun fromWire(value: String?): ReflexTab? = when (value?.trim()?.lowercase()) {
            "agents", "home" -> AGENTS
            "feed", "inbox", "reels" -> FEED
            "terminal", "term" -> TERMINAL
            "desktop", "desktops", "mac", "voxl" -> DESKTOPS
            "settings", "prefs" -> SETTINGS
            else -> null
        }
    }
}

@Immutable
data class DemoLaunchConfig(
    val demoMode: Boolean = false,
    val initialTab: ReflexTab = ReflexTab.AGENTS,
    val initialPosture: ReflexPosture? = null,
    val initialKeyboardOpen: Boolean = true,
    val initialDictation: Boolean = false,
    val initialMicLive: Boolean = false,
    val initialDragLock: Boolean = false,
    val initialZoom: Float = 1.0f,
    val initialHighlightKey: String? = null,
    val initialLocked: Boolean = false,
    val initialLightTheme: Boolean = false,
)

data class NativeHostActions(
    val pairedOrigin: String?,
    val isSharing: Boolean,
    val shareCode: String?,
    val shareJoined: Boolean,
    val alertsEnabled: Boolean,
    val accessibilityReady: Boolean,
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
    val onRequestBiometricUnlock: (onSuccess: () -> Unit) -> Unit,
)

@Composable
fun ReflexWorkspaceApp(
    activity: Activity,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    launchConfig: DemoLaunchConfig,
) {
    var themeMode by remember(launchConfig.initialLightTheme) {
        mutableStateOf(if (launchConfig.initialLightTheme) MeniscusThemeMode.LIGHT else MeniscusThemeMode.DARK)
    }
    var reduceMotionPref by remember { mutableStateOf<Boolean?>(null) }
    var postureOverride by remember(launchConfig.initialPosture) { mutableStateOf(launchConfig.initialPosture) }
    var activeTab by remember(launchConfig.initialTab) { mutableStateOf(launchConfig.initialTab) }
    var showCornerFlicks by remember { mutableStateOf(true) }
    var hardwareUppercase by remember { mutableStateOf(true) }
    var leftHanded by remember { mutableStateOf(false) }
    var matchDeviceShape by remember { mutableStateOf(true) }

    val ws by bridge.workspace.collectAsState()
    val terminal by bridge.terminal.collectAsState()
    val feed by bridge.feed.collectAsState()

    val postureState = rememberFoldPostureState(
        activity = activity,
        overridePosture = postureOverride,
        matchDeviceShape = matchDeviceShape,
        onVirtualDisplayResize = { _, preset ->
            if (activeTab == ReflexTab.DESKTOPS) {
                bridge.setVirtualDisplayPreset(preset)
            }
        },
    )

    // Apply demo startup states cleanly
    LaunchedEffect(launchConfig) {
        if (launchConfig.initialMicLive) bridge.setMicPassthrough(true)
        if (launchConfig.initialLocked) bridge.setDesktopLocked(true)
    }

    MeniscusTheme(mode = themeMode, reduceMotionOverride = reduceMotionPref) {
        val p = LocalMeniscus.current
        var showAskSheet by remember { mutableStateOf(false) }
        var showSharePhoneSheet by remember { mutableStateOf(false) }

        val blockedCount = ws.agents.count { it.status == "blocked" }
        val workingAny = ws.agents.any { it.status == "working" }
        val unreadFeedCount = feed.count { it.unread && !it.snoozed }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(p.canvasBg),
        ) {
            if (activeTab == ReflexTab.DESKTOPS) {
                // Fullscreen Nimvo Remote Desktop Stage (hides 5-tab bar per spec §7.1!)
                DesktopStageScreen(
                    ws = ws,
                    postureState = postureState,
                    bridge = bridge,
                    host = host,
                    launchConfig = launchConfig,
                    showCornerFlicks = showCornerFlicks,
                    hardwareUppercase = hardwareUppercase,
                    leftHanded = leftHanded,
                    onExitDesktop = { activeTab = ReflexTab.AGENTS },
                    onOpenSettings = { activeTab = ReflexTab.SETTINGS },
                    onSelectPostureOverride = { postureOverride = it },
                    onOpenAsk = { showAskSheet = true },
                    onOpenSharePhone = { showSharePhoneSheet = true },
                )
            } else {
                // Standard Meniscus 5-Tab Workspace Shell
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .statusBarsPadding()
                        .navigationBarsPadding(),
                ) {
                    // Main Destination Viewport
                    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                        when (activeTab) {
                            ReflexTab.AGENTS -> AgentsScreen(
                                ws = ws,
                                onSelectAgent = { agent ->
                                    bridge.selectAgentPane(agent.id)
                                    activeTab = ReflexTab.TERMINAL
                                },
                                onReplyPeek = { agentId, reply -> bridge.replyToAgent(agentId, reply) },
                                onOpenDesktop = { activeTab = ReflexTab.DESKTOPS },
                                onOpenAsk = { showAskSheet = true },
                                onOpenSharePhone = { showSharePhoneSheet = true },
                                isSharing = host.isSharing,
                            )
                            ReflexTab.FEED -> FeedScreen(
                                items = feed,
                                onPlayReel = { item -> host.onPlayNativeFeedVideo(item) },
                                onMarkRead = { bridge.markFeedRead(it) },
                                onSnooze = { bridge.snoozeFeed(it) },
                                onReply = { id, text -> bridge.replyFeed(id, text) },
                            )
                            ReflexTab.TERMINAL -> TerminalWorkspaceScreen(
                                ws = ws,
                                terminal = terminal,
                                postureState = postureState,
                                bridge = bridge,
                                showCornerFlicks = showCornerFlicks,
                                hardwareUppercase = hardwareUppercase,
                                initialDictation = launchConfig.initialDictation,
                            )
                            ReflexTab.SETTINGS -> SettingsScreen(
                                ws = ws,
                                host = host,
                                themeMode = themeMode,
                                onThemeChange = { themeMode = it },
                                reduceMotion = reduceMotionPref == true,
                                onReduceMotionChange = { reduceMotionPref = it },
                                postureOverride = postureOverride,
                                onPostureChange = { postureOverride = it },
                                showCornerFlicks = showCornerFlicks,
                                onShowCornerFlicksChange = { showCornerFlicks = it },
                                hardwareUppercase = hardwareUppercase,
                                onHardwareUppercaseChange = { hardwareUppercase = it },
                                leftHanded = leftHanded,
                                onLeftHandedChange = { leftHanded = it },
                                matchDeviceShape = matchDeviceShape,
                                onMatchDeviceShapeChange = { matchDeviceShape = it },
                                onOpenSharePhone = { showSharePhoneSheet = true },
                                onEnterDemoDesktop = {
                                    bridge.configure(host.pairedOrigin, null, demoMode = true)
                                    activeTab = ReflexTab.DESKTOPS
                                },
                            )
                            ReflexTab.DESKTOPS -> Unit
                        }
                    }

                    // Floating Ask / Route Bar on Agents (Feed has its own Reels inline reply bar)
                    if (activeTab == ReflexTab.AGENTS) {
                        AskRouteComposeDock(
                            routing = ws.askRouting,
                            routeNote = ws.lastRouteNote,
                            onSend = { bridge.sendAskQuery(it) },
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        )
                    }

                    // Meniscus Liquid Glass 5-Tab Bottom Navigation Bar
                    MeniscusBottomTabBar(
                        activeTab = activeTab,
                        blockedAgentCount = blockedCount,
                        anyAgentWorking = workingAny,
                        unreadFeedCount = unreadFeedCount,
                        onSelect = { activeTab = it },
                    )
                }
            }

            // Floating Ask Modal (triggered from Desktops Hotbar Capsule 3 ✨)
            if (showAskSheet) {
                FloatingAskDialog(
                    routing = ws.askRouting,
                    routeNote = ws.lastRouteNote,
                    onSend = { bridge.sendAskQuery(it) },
                    onDismiss = { showAskSheet = false },
                )
            }

            // Share Android Phone Sheet (direct native hooks to MirrorService & Control)
            if (showSharePhoneSheet) {
                AndroidPhoneShareDialog(
                    host = host,
                    onDismiss = { showSharePhoneSheet = false },
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Meniscus Bottom Tab Bar & Ask/Route Compose Dock
// ---------------------------------------------------------------------------

@Composable
private fun MeniscusBottomTabBar(
    activeTab: ReflexTab,
    blockedAgentCount: Int,
    anyAgentWorking: Boolean,
    unreadFeedCount: Int,
    onSelect: (ReflexTab) -> Unit,
) {
    val p = LocalMeniscus.current
    val view = LocalView.current

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 10.dp, vertical = 6.dp)
            .height(56.dp)
            .meniscusGlass(RoundedCornerShape(999.dp), elevation = 12.dp)
            .padding(horizontal = 8.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ReflexTab.entries.forEach { tab ->
            val selected = tab == activeTab
            Column(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(999.dp))
                    .background(if (selected) p.ink.copy(alpha = 0.13f) else Color.Transparent)
                    .clickable {
                        view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                        onSelect(tab)
                    }
                    .padding(vertical = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Box(contentAlignment = Alignment.TopEnd) {
                    Icon(
                        imageVector = tab.icon,
                        contentDescription = tab.label,
                        tint = if (selected) p.toneWorking else p.inkMuted,
                        modifier = Modifier.size(20.dp),
                    )
                    if (tab == ReflexTab.AGENTS && (blockedAgentCount > 0 || anyAgentWorking)) {
                        AgentBead(
                            status = if (blockedAgentCount > 0) "blocked" else "working",
                            size = 5.5.dp,
                            modifier = Modifier.offset(x = 7.dp, y = (-3).dp),
                        )
                    } else if (tab == ReflexTab.FEED && unreadFeedCount > 0) {
                        Box(
                            modifier = Modifier
                                .offset(x = 5.dp, y = (-2).dp)
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(p.toneBlocked),
                        )
                    }
                }
                Spacer(Modifier.height(2.dp))
                Text(
                    text = tab.label,
                    color = if (selected) p.ink else p.inkMuted,
                    fontSize = 10.sp,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun AskRouteComposeDock(
    routing: Boolean,
    routeNote: String?,
    onSend: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    var text by remember { mutableStateOf("") }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .meniscusGlass(RoundedCornerShape(20.dp), elevation = 8.dp),
    ) {
        if (routing) ThinkingLine()
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(Icons.Rounded.AutoAwesome, contentDescription = "Ask", tint = p.toneRoute, modifier = Modifier.size(18.dp))
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                placeholder = { Text("Ask or route to any agent (⌥⌥)…", fontSize = 13.sp, color = p.inkMuted) },
                singleLine = true,
                modifier = Modifier.weight(1f),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = Color.Transparent,
                    unfocusedBorderColor = Color.Transparent,
                    focusedTextColor = p.ink,
                    unfocusedTextColor = p.ink,
                ),
            )
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(if (text.isNotBlank()) p.toneRoute else p.ink.copy(alpha = 0.1f))
                    .clickable {
                        if (text.isNotBlank()) {
                            onSend(text)
                            text = ""
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.AutoMirrored.Rounded.Send,
                    contentDescription = "Route",
                    tint = if (text.isNotBlank()) Color.White else p.inkMuted,
                    modifier = Modifier.size(16.dp),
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
                modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 7.dp),
            )
        }
    }
}

// ---------------------------------------------------------------------------
// 1. AGENTS + PEEK QUESTION CARDS SCREEN
// ---------------------------------------------------------------------------

@Composable
private fun AgentsScreen(
    ws: WorkspaceSnapshot,
    onSelectAgent: (AgentModel) -> Unit,
    onReplyPeek: (String, String) -> Unit,
    onOpenDesktop: () -> Unit,
    onOpenAsk: () -> Unit,
    onOpenSharePhone: () -> Unit,
    isSharing: Boolean,
) {
    val p = LocalMeniscus.current
    val blockedAgents = ws.agents.filter { it.peekQuestion != null }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Reflex", color = p.ink, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        AgentBead(status = if (ws.connected) "done" else "idle", size = 6.dp)
                        Text(
                            text = ws.hostLabel + if (ws.demoMode) " · Demo" else "",
                            color = p.inkMuted,
                            fontSize = 11.5.sp,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box(
                        modifier = Modifier
                            .meniscusGlass(RoundedCornerShape(999.dp), elevation = 6.dp)
                            .clickable { onOpenSharePhone() }
                            .padding(horizontal = 11.dp, vertical = 7.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            Icon(
                                Icons.AutoMirrored.Rounded.ScreenShare,
                                contentDescription = "Share phone",
                                tint = if (isSharing) p.toneDone else p.ink,
                                modifier = Modifier.size(15.dp),
                            )
                            Text(if (isSharing) "Sharing" else "Phone", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.toneWorking)
                            .clickable { onOpenDesktop() }
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            Icon(Icons.Rounded.DesktopMac, contentDescription = null, tint = Color.White, modifier = Modifier.size(15.dp))
                            Text("Mac", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }

        // Peek Question Cards for blocked agents
        items(blockedAgents, key = { "peek-${it.id}" }) { agent ->
            val q = agent.peekQuestion ?: return@items
            PeekQuestionCard(
                agent = agent,
                question = q,
                onPickOption = { opt -> onReplyPeek(agent.id, opt) },
                onOpenTerminal = { onSelectAgent(agent) },
            )
        }

        item {
            Text("ACTIVE SESSIONS", color = p.inkMuted, fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp)
        }

        items(ws.agents, key = { it.id }) { agent ->
            AgentSessionCard(agent = agent, onClick = { onSelectAgent(agent) })
        }
    }
}

@Composable
fun PeekQuestionCard(
    agent: AgentModel,
    question: PeekQuestion,
    onPickOption: (String) -> Unit,
    onOpenTerminal: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    val shape = RoundedCornerShape(20.dp)
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surfaceCard)
            .border(1.25.dp, p.toneBlocked.copy(alpha = 0.55f), shape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AgentBead(status = "blocked", size = 8.dp)
            Text(agent.name, color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Text("NEEDS YOU", color = p.toneBlocked, fontSize = 10.5.sp, fontWeight = FontWeight.Bold)
        }
        Text(question.prompt, color = p.ink, fontSize = 13.5.sp, lineHeight = 19.sp)
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            question.options.forEachIndexed { idx, opt ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(p.surfaceElevated)
                        .border(0.75.dp, p.glassRim, RoundedCornerShape(12.dp))
                        .clickable { onPickOption(opt) }
                        .padding(horizontal = 10.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    MeniscusKeyCapBadge(key = "${idx + 1}", tint = p.toneBlocked)
                    Text(opt, color = p.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
        ) {
            Text(
                "Open Terminal →",
                color = p.toneWorking,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.clickable { onOpenTerminal() }.padding(4.dp),
            )
        }
    }
}

@Composable
private fun AgentSessionCard(agent: AgentModel, onClick: () -> Unit) {
    val p = LocalMeniscus.current
    val shape = RoundedCornerShape(18.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surfaceCard)
            .border(1.dp, p.glassRim.copy(alpha = 0.65f), shape)
            .clickable { onClick() }
            .padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        AgentBead(status = agent.status, size = 9.dp, pulseTrigger = agent.pulse)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(agent.name, color = p.ink, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
                if (agent.remoteHost != null) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(p.toneRemote.copy(alpha = 0.2f))
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text(agent.remoteHost, color = p.toneRemote, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                Spacer(Modifier.weight(1f))
                Text(agent.updatedAgo, color = p.inkMuted, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
            }
            Text(
                text = "${agent.repo} · ${agent.branch}",
                color = p.inkMuted,
                fontSize = 11.5.sp,
                fontFamily = FontFamily.Monospace,
            )
            Text(
                text = agent.lastLine,
                color = p.ink.copy(alpha = 0.88f),
                fontSize = 12.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

// ---------------------------------------------------------------------------
// 2. INSTAGRAM / TIKTOK REELS FEED SCREEN (Matches macOS InboxView.swift)
//    - Full-bleed edge-to-edge VerticalPager snapping reels
//    - Instagram Stories segmented top progress bar (left/right edge tap)
//    - Floating minimal top chrome ("For You", All/Asking/Reels, 1/N)
//    - Right-side overlaid vertical action rail (Comments, HDR Play, Clean View,
//      Mark Read/Done, Snooze)
//    - Bottom cinema scrim author + expandable 2-line caption + quick inline
//      reply pill + 2.dp bottom-edge hairline playback scrubber
//    - Adaptive foldable layout (>= 600.dp wide: 9:16 cinema stage + inline
//      Comments drawer; narrow portrait: full-bleed + ModalBottomSheet)
// ---------------------------------------------------------------------------

private enum class FeedReelFilter(val label: String) {
    ALL("All"),
    ASKING("Asking"),
    REELS("Reels"),
}

private enum class ReelSlideKind { HERO, DETAILS, ACTIVITY }

private fun parseReelDurationSeconds(label: String?): Int {
    if (label.isNullOrBlank()) return 18
    val parts = label.trim().split(":")
    if (parts.size == 2) {
        val m = parts[0].toIntOrNull()
        val s = parts[1].toIntOrNull()
        if (m != null && s != null) return (m * 60 + s).coerceAtLeast(1)
    }
    return label.filter { it.isDigit() }.toIntOrNull()?.coerceAtLeast(1) ?: 18
}

private fun formatReelTime(seconds: Int): String {
    val clamped = seconds.coerceAtLeast(0)
    val mins = clamped / 60
    val secs = clamped % 60
    return "$mins:${secs.toString().padStart(2, '0')}"
}

private fun reelKindDisplayLabel(item: FeedItemModel): String = when {
    item.videoPath != null -> if (item.isHdr) "HDR Reel" else "Reel"
    item.kind == "ask" -> "Asking"
    item.kind == "ready" -> "Ready"
    item.kind == "reply" -> "Reply"
    else -> "Update"
}

private fun reelStatusForBead(kind: String): String = when (kind) {
    "ask" -> "blocked"
    "ready" -> "done"
    else -> "working"
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FeedScreen(
    items: List<FeedItemModel>,
    onPlayReel: (FeedItemModel) -> Unit,
    onMarkRead: (String) -> Unit,
    onSnooze: (String) -> Unit,
    onReply: (String, String) -> Unit,
) {
    val p = LocalMeniscus.current
    val reduceMotion = LocalReduceMotion.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()

    var filter by remember { mutableStateOf(FeedReelFilter.ALL) }
    var hudHidden by remember { mutableStateOf(false) }
    var commentsPostId by remember { mutableStateOf<String?>(null) }
    var statusBanner by remember { mutableStateOf<String?>(null) }

    val filtered = remember(items, filter) {
        items.filter { item ->
            !item.snoozed && when (filter) {
                FeedReelFilter.ALL -> true
                FeedReelFilter.ASKING -> item.kind == "ask"
                FeedReelFilter.REELS -> item.kind == "reel" || item.videoPath != null
            }
        }
    }
    val unreadCount = remember(items) { items.count { it.unread && !it.snoozed } }

    val pagerState = rememberPagerState(initialPage = 0, pageCount = { filtered.size })

    // Keep pager & overlays coherent when filter or item list changes
    LaunchedEffect(filter) {
        commentsPostId = null
        if (filtered.isNotEmpty()) pagerState.scrollToPage(0)
    }
    LaunchedEffect(filtered.size) {
        if (filtered.isEmpty()) {
            hudHidden = false
            commentsPostId = null
        } else if (pagerState.currentPage >= filtered.size) {
            pagerState.scrollToPage(filtered.lastIndex)
        }
    }
    LaunchedEffect(pagerState.currentPage) {
        commentsPostId = null
    }
    LaunchedEffect(statusBanner) {
        if (statusBanner != null) {
            delay(2200)
            statusBanner = null
        }
    }

    val activeItem = filtered.getOrNull(pagerState.currentPage)
    val commentsItem = commentsPostId?.let { id -> filtered.firstOrNull { it.id == id } }
    val activeIsCinema = activeItem?.videoPath != null

    val emitBanner: (String) -> Unit = { msg -> statusBanner = msg }

    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val isWideFoldable = maxWidth >= 600.dp

        @Composable
        fun ReelsViewport(
            modifier: Modifier = Modifier,
            roundedStage: Boolean = false,
        ) {
            val stageShape = if (roundedStage) RoundedCornerShape(22.dp) else RoundedCornerShape(0.dp)
            Box(
                modifier = modifier
                    .clip(stageShape)
                    .background(if (activeIsCinema) Color(0xFF06070B) else p.canvasBg)
                    .then(
                        if (roundedStage) {
                            Modifier.border(
                                width = 1.dp,
                                color = if (activeIsCinema) Color.White.copy(alpha = 0.14f) else p.glassRim,
                                shape = stageShape,
                            )
                        } else {
                            Modifier
                        },
                    ),
            ) {
                if (filtered.isEmpty()) {
                    ReelEmptyStage(
                        filter = filter,
                        onResetFilter = { filter = FeedReelFilter.ALL },
                    )
                } else {
                    VerticalPager(
                        state = pagerState,
                        modifier = Modifier.fillMaxSize(),
                        key = { index -> filtered.getOrNull(index)?.id ?: index },
                        beyondViewportPageCount = 1,
                    ) { page ->
                        val item = filtered.getOrNull(page) ?: return@VerticalPager
                        val isActive = page == pagerState.currentPage
                        InstagramReelPage(
                            item = item,
                            isActive = isActive,
                            hudHidden = hudHidden,
                            commentsOpen = commentsPostId == item.id,
                            statusBanner = if (isActive) statusBanner else null,
                            onPlayReel = {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                onPlayReel(item)
                            },
                            onToggleComments = {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                commentsPostId = if (commentsPostId == item.id) null else item.id
                            },
                            onToggleHud = {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                hudHidden = !hudHidden
                                if (hudHidden) commentsPostId = null
                            },
                            onMarkRead = {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                onMarkRead(item.id)
                                emitBanner("Marked read · @${item.author}")
                            },
                            onSnooze = {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                commentsPostId = null
                                onSnooze(item.id)
                                emitBanner("Snoozed · @${item.author}")
                            },
                            onReply = { text ->
                                val clean = text.trim()
                                if (clean.isNotEmpty()) {
                                    view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                    onReply(item.id, clean)
                                    emitBanner("Sent to @${item.author}")
                                }
                            },
                        )
                    }
                }

                // Floating minimal top chrome ("For You" + All/Asking/Reels + 1/N) — hidden in Clean View
                AnimatedVisibility(
                    visible = !hudHidden,
                    enter = fadeIn(MeniscusMotion.micro(reduceMotion)),
                    exit = fadeOut(MeniscusMotion.micro(reduceMotion)),
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .padding(top = if (filtered.isNotEmpty()) 20.dp else 12.dp, start = 12.dp, end = 12.dp),
                ) {
                    ReelFloatingTopChrome(
                        filter = filter,
                        onSelectFilter = {
                            view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                            filter = it
                        },
                        currentIndex = pagerState.currentPage,
                        totalCount = filtered.size,
                        unreadCount = unreadCount,
                        onDark = activeIsCinema,
                        onJumpTop = {
                            if (filtered.isNotEmpty() && pagerState.currentPage > 0) {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                scope.launch { pagerState.animateScrollToPage(0) }
                            }
                        },
                    )
                }

                // Subtle floating restore icon when Clean Viewing mode hides the HUD
                AnimatedVisibility(
                    visible = hudHidden && filtered.isNotEmpty(),
                    enter = fadeIn(MeniscusMotion.micro(reduceMotion)),
                    exit = fadeOut(MeniscusMotion.micro(reduceMotion)),
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(top = 14.dp, end = 14.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(Color.Black.copy(alpha = 0.44f))
                            .border(0.75.dp, Color.White.copy(alpha = 0.24f), CircleShape)
                            .clickable {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                hudHidden = false
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Visibility,
                            contentDescription = "Show HUD",
                            tint = Color.White.copy(alpha = 0.88f),
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
            }
        }

        if (isWideFoldable) {
            // Unfolded Wide Foldable Layout: centered/left 9:16 cinema reel stage + optional inline Comments drawer
            val stageHeight = (maxHeight - 20.dp).coerceAtLeast(360.dp)
            val commentsWidth = 340.dp
            val availableForStage = if (commentsItem != null) {
                (maxWidth - commentsWidth - 32.dp).coerceAtLeast(300.dp)
            } else {
                (maxWidth - 48.dp).coerceAtLeast(320.dp)
            }
            val stageWidth = (stageHeight * (9f / 16f)).coerceIn(320.dp, 460.dp).coerceAtMost(availableForStage)

            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .background(if (p.isDark) Color(0xFF06070B) else p.canvasBg),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .padding(vertical = 10.dp, horizontal = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        ReelsViewport(
                            modifier = Modifier
                                .width(stageWidth)
                                .fillMaxHeight(),
                            roundedStage = true,
                        )

                        // Subtle Mac-style vertical pager steppers beside the 9:16 stage on wide displays
                        if (!hudHidden && filtered.size > 1 && commentsItem == null) {
                            Column(
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                val canPrev = pagerState.currentPage > 0
                                val canNext = pagerState.currentPage < filtered.lastIndex
                                Box(
                                    modifier = Modifier
                                        .size(36.dp)
                                        .nimvoFlatCapsule(CircleShape)
                                        .clickable(enabled = canPrev) {
                                            scope.launch { pagerState.animateScrollToPage(pagerState.currentPage - 1) }
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Rounded.KeyboardArrowUp,
                                        contentDescription = "Previous reel",
                                        tint = if (canPrev) p.ink else p.inkDim,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .size(36.dp)
                                        .nimvoFlatCapsule(CircleShape)
                                        .clickable(enabled = canNext) {
                                            scope.launch { pagerState.animateScrollToPage(pagerState.currentPage + 1) }
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Rounded.KeyboardArrowDown,
                                        contentDescription = "Next reel",
                                        tint = if (canNext) p.ink else p.inkDim,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                            }
                        }
                    }
                }

                // Inline Foldable Comments Side Drawer
                AnimatedVisibility(
                    visible = commentsItem != null,
                    enter = fadeIn(MeniscusMotion.enter(reduceMotion)) + expandHorizontally(MeniscusMotion.enter(reduceMotion)),
                    exit = fadeOut(MeniscusMotion.exit(reduceMotion)) + shrinkHorizontally(MeniscusMotion.exit(reduceMotion)),
                ) {
                    val item = commentsItem ?: return@AnimatedVisibility
                    Box(
                        modifier = Modifier
                            .width(commentsWidth)
                            .fillMaxHeight()
                            .padding(top = 10.dp, bottom = 10.dp, end = 12.dp)
                            .clip(RoundedCornerShape(22.dp))
                            .background(p.surfaceCard)
                            .border(1.dp, p.glassRim, RoundedCornerShape(22.dp)),
                    ) {
                        InstagramCommentsPanel(
                            item = item,
                            onReply = { text ->
                                val clean = text.trim()
                                if (clean.isNotEmpty()) {
                                    view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                    onReply(item.id, clean)
                                    emitBanner("Sent to @${item.author}")
                                }
                            },
                            onClose = { commentsPostId = null },
                        )
                    }
                }
            }
        } else {
            // Narrow Portrait Phone / Cover Screen: full-bleed edge-to-edge VerticalPager + ModalBottomSheet
            ReelsViewport(
                modifier = Modifier.fillMaxSize(),
                roundedStage = false,
            )

            if (commentsItem != null) {
                val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
                ModalBottomSheet(
                    onDismissRequest = { commentsPostId = null },
                    sheetState = sheetState,
                    containerColor = p.surfaceCard,
                    contentColor = p.ink,
                    shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
                    dragHandle = {
                        Box(
                            modifier = Modifier
                                .padding(top = 10.dp, bottom = 2.dp)
                                .width(38.dp)
                                .height(4.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(p.inkMuted.copy(alpha = 0.35f)),
                        )
                    },
                ) {
                    InstagramCommentsPanel(
                        item = commentsItem,
                        onReply = { text ->
                            val clean = text.trim()
                            if (clean.isNotEmpty()) {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                onReply(commentsItem.id, clean)
                                emitBanner("Sent to @${commentsItem.author}")
                            }
                        },
                        onClose = { commentsPostId = null },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 340.dp, max = 560.dp)
                            .imePadding(),
                    )
                }
            }
        }
    }
}

@Composable
private fun InstagramReelPage(
    item: FeedItemModel,
    isActive: Boolean,
    hudHidden: Boolean,
    commentsOpen: Boolean,
    statusBanner: String?,
    onPlayReel: () -> Unit,
    onToggleComments: () -> Unit,
    onToggleHud: () -> Unit,
    onMarkRead: () -> Unit,
    onSnooze: () -> Unit,
    onReply: (String) -> Unit,
) {
    val p = LocalMeniscus.current
    val reduceMotion = LocalReduceMotion.current
    val view = LocalView.current
    val isCinema = item.videoPath != null
    val accentColor = remember(item.accentHex) { Color(item.accentHex) }

    val slides = remember(item.id, item.videoPath, item.replies.size) {
        buildList {
            add(ReelSlideKind.HERO)
            add(ReelSlideKind.DETAILS)
            if (item.videoPath != null || item.replies.isNotEmpty()) {
                add(ReelSlideKind.ACTIVITY)
            }
        }
    }
    val totalDurationSec = remember(item.durationLabel) { parseReelDurationSeconds(item.durationLabel) }

    var slideIndex by remember(item.id) { mutableIntStateOf(0) }
    var slideProgress by remember(item.id) { mutableFloatStateOf(0f) }
    var playbackProgress by remember(item.id) { mutableFloatStateOf(if (isCinema) 0.16f else 0f) }
    var isPaused by remember(item.id) { mutableStateOf(false) }
    var captionExpanded by remember(item.id) { mutableStateOf(false) }
    var replyDraft by remember(item.id) { mutableStateOf("") }
    var replyFocused by remember(item.id) { mutableStateOf(false) }

    if (slideIndex >= slides.size) {
        slideIndex = slides.lastIndex.coerceAtLeast(0)
    }

    // Smooth Instagram Stories top segment progress + bottom hairline scrubber advancement
    LaunchedEffect(isActive, slideIndex, slides.size, isPaused, commentsOpen, replyFocused, captionExpanded, reduceMotion) {
        if (!isActive || isPaused || commentsOpen || replyFocused || captionExpanded) return@LaunchedEffect
        if (reduceMotion) {
            slideProgress = 0.35f
            if (!isCinema) playbackProgress = (slideIndex + 0.35f) / slides.size.toFloat()
            return@LaunchedEffect
        }
        val tickMs = 50L
        val slideStep = tickMs / 6500f
        val videoStep = tickMs / (totalDurationSec * 1000f)
        while (true) {
            delay(tickMs)
            val nextSlide = slideProgress + slideStep
            if (nextSlide >= 1f) {
                slideProgress = 0f
                slideIndex = (slideIndex + 1) % slides.size
                break
            } else {
                slideProgress = nextSlide
            }
            if (isCinema) {
                val nextPlay = playbackProgress + videoStep
                playbackProgress = if (nextPlay >= 1f) 0f else nextPlay
            } else {
                playbackProgress = ((slideIndex + slideProgress) / slides.size.toFloat()).coerceIn(0f, 1f)
            }
        }
    }

    val activeSlide = slides.getOrElse(slideIndex) { ReelSlideKind.HERO }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(if (isCinema) Color(0xFF06070B) else p.canvasBg)
            .pointerInput(item.id, slides.size, hudHidden, isCinema, activeSlide) {
                detectTapGestures(
                    onTap = { offset ->
                        val width = size.width.toFloat().coerceAtLeast(1f)
                        when {
                            offset.x < width * 0.25f -> {
                                // Instagram Stories left-edge tap: step backward
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                slideProgress = 0f
                                slideIndex = if (slideIndex > 0) slideIndex - 1 else slides.lastIndex
                            }
                            offset.x > width * 0.75f -> {
                                // Instagram Stories right-edge tap: step forward
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                slideProgress = 0f
                                slideIndex = (slideIndex + 1) % slides.size
                            }
                            hudHidden -> {
                                // Center tap in Clean View restores HUD
                                onToggleHud()
                            }
                            isCinema && activeSlide == ReelSlideKind.HERO -> {
                                // Center tap on cinema video launches native Media3 HDR FeedPlayer
                                onPlayReel()
                            }
                            else -> {
                                // Center tap on text/detail slides pauses/resumes story progression
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                isPaused = !isPaused
                            }
                        }
                    },
                )
            },
    ) {
        // Layer 1: Full-Bleed Visual Stage (Cinema HDR Video OR Adaptive Meniscus Light/Dark Glass)
        when {
            isCinema && activeSlide == ReelSlideKind.HERO -> {
                ReelCinemaHeroStage(
                    item = item,
                    accent = accentColor,
                    hudHidden = hudHidden,
                    playbackProgress = playbackProgress,
                    totalDurationSec = totalDurationSec,
                    isPaused = isPaused,
                    onPlayReel = onPlayReel,
                )
            }
            !isCinema && activeSlide == ReelSlideKind.HERO -> {
                ReelTextHeroStage(
                    item = item,
                    accent = accentColor,
                    hudHidden = hudHidden,
                    isPaused = isPaused,
                    onQuickReply = onReply,
                    onMarkRead = onMarkRead,
                )
            }
            activeSlide == ReelSlideKind.DETAILS -> {
                ReelDetailSlide(
                    item = item,
                    accent = accentColor,
                    isCinema = isCinema,
                    onPlayReel = onPlayReel,
                )
            }
            else -> {
                ReelActivitySlide(
                    item = item,
                    accent = accentColor,
                    isCinema = isCinema,
                    onOpenComments = onToggleComments,
                )
            }
        }

        // Top subtle cinema scrim so Stories bar & "For You" chrome stay legible over visuals
        if (isCinema && !hudHidden) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .height(104.dp)
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(
                                Color.Black.copy(alpha = 0.56f),
                                Color.Black.copy(alpha = 0.18f),
                                Color.Transparent,
                            ),
                        ),
                    ),
            )
        }

        // Layer 2: Instagram Stories Segmented Top Progress Bar (hidden cleanly in Clean View)
        AnimatedVisibility(
            visible = !hudHidden,
            enter = fadeIn(MeniscusMotion.micro(reduceMotion)),
            exit = fadeOut(MeniscusMotion.micro(reduceMotion)),
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .padding(top = 6.dp, start = 12.dp, end = 12.dp),
        ) {
            InstagramStoryProgressBar(
                slideCount = slides.size,
                activeIndex = slideIndex,
                activeProgress = slideProgress,
                repliedSlideIndex = if (item.replies.isNotEmpty() && slides.size >= 3) 2 else -1,
                onDark = isCinema,
                onSelectSlide = { target ->
                    view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                    slideIndex = target
                    slideProgress = 0f
                },
            )
        }

        // Layer 3: Bottom Cinema Scrim + Author + Expandable Caption + Quick Inline Reply Capsule
        AnimatedVisibility(
            visible = !hudHidden,
            enter = fadeIn(MeniscusMotion.micro(reduceMotion)),
            exit = fadeOut(MeniscusMotion.micro(reduceMotion)),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth(),
        ) {
            Box(modifier = Modifier.fillMaxWidth()) {
                ReelBottomCaptionAndComposer(
                    item = item,
                    isCinema = isCinema,
                    accent = accentColor,
                    slideIndex = slideIndex,
                    slideCount = slides.size,
                    expanded = captionExpanded,
                    onToggleExpanded = { captionExpanded = !captionExpanded },
                    statusBanner = statusBanner,
                    replyDraft = replyDraft,
                    onReplyDraftChange = { replyDraft = it },
                    replyFocused = replyFocused,
                    onReplyFocusChange = { replyFocused = it },
                    onSubmitReply = {
                        val trimmed = replyDraft.trim()
                        if (trimmed.isNotEmpty()) {
                            onReply(trimmed)
                            replyDraft = ""
                        }
                    },
                    onPlayReel = onPlayReel,
                )

                // Layer 4: Right-Side Overlaid Vertical Instagram/TikTok Action Rail
                ReelRightActionRail(
                    item = item,
                    isCinema = isCinema,
                    commentsOpen = commentsOpen,
                    onPlayReel = onPlayReel,
                    onToggleComments = onToggleComments,
                    onToggleHud = onToggleHud,
                    onMarkRead = onMarkRead,
                    onSnooze = onSnooze,
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(end = 10.dp, bottom = 68.dp),
                )
            }
        }

        // Layer 5: 2.dp Bottom-Edge Hairline Playback Progress Bar (scrubbable!)
        ReelBottomHairlineScrubber(
            progress = playbackProgress,
            totalDurationSec = totalDurationSec,
            showTimecode = isCinema,
            onDark = isCinema,
            onScrub = { fraction ->
                playbackProgress = fraction.coerceIn(0f, 1f)
            },
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth(),
        )
    }
}

@Composable
private fun InstagramStoryProgressBar(
    slideCount: Int,
    activeIndex: Int,
    activeProgress: Float,
    repliedSlideIndex: Int,
    onDark: Boolean,
    onSelectSlide: (Int) -> Unit,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (i in 0 until slideCount) {
            val fillFraction = when {
                i < activeIndex -> 1f
                i == activeIndex -> activeProgress.coerceIn(0f, 1f)
                else -> 0f
            }
            val hasNotes = i == repliedSlideIndex
            val trackColor = if (onDark) Color.White.copy(alpha = 0.28f) else p.ink.copy(alpha = 0.16f)
            val fillColor = when {
                hasNotes -> Color(0xFF619EFF)
                onDark -> Color.White.copy(alpha = 0.95f)
                else -> p.ink.copy(alpha = 0.88f)
            }
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clickable { onSelectSlide(i) }
                    .padding(vertical = 4.dp),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(2.5.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(trackColor),
                ) {
                    if (fillFraction > 0.001f) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth(fillFraction)
                                .fillMaxHeight()
                                .clip(RoundedCornerShape(999.dp))
                                .background(fillColor),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ReelFloatingTopChrome(
    filter: FeedReelFilter,
    onSelectFilter: (FeedReelFilter) -> Unit,
    currentIndex: Int,
    totalCount: Int,
    unreadCount: Int,
    onDark: Boolean,
    onJumpTop: () -> Unit,
) {
    val p = LocalMeniscus.current
    val pillBg = if (onDark) Color.Black.copy(alpha = 0.46f) else p.glassCapsule
    val pillBorder = if (onDark) Color.White.copy(alpha = 0.20f) else p.glassRim
    val primaryInk = if (onDark) Color.White else p.ink
    val mutedInk = if (onDark) Color.White.copy(alpha = 0.70f) else p.inkMuted

    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        // Left: "For You" glass pill
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(pillBg)
                .border(0.75.dp, pillBorder, RoundedCornerShape(999.dp))
                .clickable { onJumpTop() }
                .padding(horizontal = 10.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            if (unreadCount > 0) {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(p.toneWorking),
                )
            }
            Text(
                text = "For You",
                color = primaryInk,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
            )
        }

        // Center: Compact filter switcher (All / Asking / Reels)
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(pillBg)
                .border(0.75.dp, pillBorder, RoundedCornerShape(999.dp))
                .padding(2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            FeedReelFilter.entries.forEach { tab ->
                val active = tab == filter
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(
                            when {
                                active && onDark -> Color.White.copy(alpha = 0.24f)
                                active -> p.toneWorking
                                else -> Color.Transparent
                            },
                        )
                        .clickable { onSelectFilter(tab) }
                        .padding(horizontal = 9.dp, vertical = 4.dp),
                ) {
                    Text(
                        text = tab.label,
                        color = when {
                            active -> Color.White
                            else -> mutedInk
                        },
                        fontSize = 10.5.sp,
                        fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }
        }

        // Right: Reel index pill (1 / N)
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(999.dp))
                .background(pillBg)
                .border(0.75.dp, pillBorder, RoundedCornerShape(999.dp))
                .clickable(enabled = totalCount > 0 && currentIndex > 0) { onJumpTop() }
                .padding(horizontal = 9.dp, vertical = 5.dp),
        ) {
            Text(
                text = if (totalCount == 0) "0 / 0" else "${currentIndex + 1} / $totalCount",
                color = primaryInk,
                fontSize = 10.5.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun ReelCinemaHeroStage(
    item: FeedItemModel,
    accent: Color,
    hudHidden: Boolean,
    playbackProgress: Float,
    totalDurationSec: Int,
    isPaused: Boolean,
    onPlayReel: () -> Unit,
) {
    val p = LocalMeniscus.current
    val elapsedSec = (playbackProgress * totalDurationSec).toInt().coerceIn(0, totalDurationSec)

    Box(modifier = Modifier.fillMaxSize()) {
        // High-contrast cinema atmospheric backdrop + procedural cinema frame cue
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height

            drawRect(
                brush = Brush.verticalGradient(
                    colors = listOf(
                        Color(0xFF0A0D16),
                        Color(0xFF07080D),
                        Color(0xFF050609),
                    ),
                ),
            )
            // Volumetric accent glow
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(accent.copy(alpha = 0.40f), accent.copy(alpha = 0.12f), Color.Transparent),
                    center = Offset(w * 0.28f, h * 0.28f),
                    radius = w * 0.95f,
                ),
                radius = w * 0.95f,
                center = Offset(w * 0.28f, h * 0.28f),
            )
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(Color(0xFF29B3C7).copy(alpha = 0.22f), Color.Transparent),
                    center = Offset(w * 0.82f, h * 0.56f),
                    radius = w * 0.78f,
                ),
                radius = w * 0.78f,
                center = Offset(w * 0.82f, h * 0.56f),
            )

            // Cinema viewport frame silhouette representing the native HDR recording
            val frameW = w * 0.84f
            val frameH = (h * 0.34f).coerceIn(140.dp.toPx(), 260.dp.toPx())
            val frameLeft = (w - frameW) / 2f
            val frameTop = h * 0.25f
            val corner = CornerRadius(20.dp.toPx(), 20.dp.toPx())

            drawRoundRect(
                brush = Brush.linearGradient(
                    colors = listOf(
                        Color(0xFF131826).copy(alpha = 0.86f),
                        Color(0xFF0C0F18).copy(alpha = 0.92f),
                    ),
                    start = Offset(frameLeft, frameTop),
                    end = Offset(frameLeft + frameW, frameTop + frameH),
                ),
                topLeft = Offset(frameLeft, frameTop),
                size = Size(frameW, frameH),
                cornerRadius = corner,
            )
            drawRoundRect(
                brush = Brush.linearGradient(
                    colors = listOf(
                        Color.White.copy(alpha = 0.26f),
                        accent.copy(alpha = 0.42f),
                        Color.White.copy(alpha = 0.08f),
                    ),
                ),
                topLeft = Offset(frameLeft, frameTop),
                size = Size(frameW, frameH),
                cornerRadius = corner,
                style = Stroke(width = 1.dp.toPx()),
            )

            // Minimal cinema telemetry waveform inside preview frame
            val barCount = 24
            val barSpace = (frameW - 40.dp.toPx()) / barCount
            val baseY = frameTop + frameH * 0.74f
            for (i in 0 until barCount) {
                val norm = i.toFloat() / (barCount - 1).coerceAtLeast(1)
                val wave = 0.32f + 0.68f * abs(kotlin.math.sin((norm * 6.4f + playbackProgress * 6.28f).toDouble())).toFloat()
                val barH = frameH * 0.20f * wave
                val activeBar = norm <= playbackProgress
                val bx = frameLeft + 20.dp.toPx() + i * barSpace
                drawRoundRect(
                    color = if (activeBar) accent.copy(alpha = 0.9f) else Color.White.copy(alpha = 0.16f),
                    topLeft = Offset(bx, baseY - barH),
                    size = Size(3.dp.toPx(), barH),
                    cornerRadius = CornerRadius(2.dp.toPx(), 2.dp.toPx()),
                )
            }
        }

        // Top-left HDR + Duration + Machine pills (hidden cleanly in Clean View)
        if (!hudHidden) {
            Row(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(top = 60.dp, start = 14.dp, end = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (item.isHdr) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(Color.Black.copy(alpha = 0.62f))
                            .border(0.75.dp, Color.White.copy(alpha = 0.20f), RoundedCornerShape(999.dp))
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.HighQuality,
                            contentDescription = "HDR",
                            tint = p.toneDone,
                            modifier = Modifier.size(13.dp),
                        )
                        Text(
                            text = "HDR · Media3",
                            color = Color.White,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                item.durationLabel?.let { dur ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(Color.Black.copy(alpha = 0.62f))
                            .border(0.75.dp, Color.White.copy(alpha = 0.18f), RoundedCornerShape(999.dp))
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Text(
                            text = "${formatReelTime(elapsedSec)} / $dur",
                            color = Color.White.copy(alpha = 0.92f),
                            fontSize = 10.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                item.machineName?.let { machine ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(Color.Black.copy(alpha = 0.50f))
                            .border(0.75.dp, Color.White.copy(alpha = 0.14f), RoundedCornerShape(999.dp))
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Text(
                            text = machine,
                            color = Color.White.copy(alpha = 0.80f),
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
        }

        // Center Play Trigger into native Media3 HDR FeedPlayer
        if (!hudHidden) {
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .offset(y = (-34).dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(68.dp)
                        .clip(CircleShape)
                        .background(
                            Brush.radialGradient(
                                colors = listOf(
                                    accent.copy(alpha = 0.36f),
                                    Color.Black.copy(alpha = 0.62f),
                                ),
                            ),
                        )
                        .border(1.25.dp, Color.White.copy(alpha = 0.36f), CircleShape)
                        .clickable { onPlayReel() },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = if (isPaused) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = "Play fullscreen HDR reel",
                        tint = Color.White,
                        modifier = Modifier.size(34.dp),
                    )
                }
                Text(
                    text = "Tap to watch in HDR",
                    color = Color.White.copy(alpha = 0.82f),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    style = TextStyle(
                        shadow = Shadow(
                            color = Color.Black.copy(alpha = 0.8f),
                            offset = Offset(0f, 1.5f),
                            blurRadius = 6f,
                        ),
                    ),
                )
            }
        }
    }
}

@Composable
private fun ReelTextHeroStage(
    item: FeedItemModel,
    accent: Color,
    hudHidden: Boolean,
    isPaused: Boolean,
    onQuickReply: (String) -> Unit,
    onMarkRead: () -> Unit,
) {
    val p = LocalMeniscus.current
    val kindTone = when (item.kind) {
        "ask" -> p.toneBlocked
        "ready" -> p.toneDone
        else -> p.toneWorking
    }

    Box(modifier = Modifier.fillMaxSize()) {
        // Adaptive Meniscus Light/Dark ambient radial backdrop matching macOS ReelBackdrop
        ReelAmbientBackdrop(accent = accent)

        // Centered editorial Meniscus glass spotlight (airy, full-reel silhouette)
        Column(
            modifier = Modifier
                .align(Alignment.Center)
                .fillMaxWidth()
                .padding(start = 20.dp, end = if (hudHidden) 20.dp else 68.dp)
                .offset(y = (-36).dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(kindTone.copy(alpha = if (p.isDark) 0.20f else 0.14f))
                        .border(0.75.dp, kindTone.copy(alpha = 0.36f), RoundedCornerShape(999.dp))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    AgentBead(status = reelStatusForBead(item.kind), size = 6.dp)
                    Text(
                        text = reelKindDisplayLabel(item).uppercase(),
                        color = kindTone,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.7.sp,
                    )
                }
                if (item.unread) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.toneWorking.copy(alpha = 0.18f))
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Text(
                            text = "NEW",
                            color = p.toneWorking,
                            fontSize = 9.5.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.5.sp,
                        )
                    }
                }
                if (isPaused && !hudHidden) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.ink.copy(alpha = 0.10f))
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Text("PAUSED", color = p.inkMuted, fontSize = 9.5.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }

            // Airy Meniscus Glass editorial block
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(22.dp))
                    .background(if (p.isDark) p.surfaceCard.copy(alpha = 0.72f) else p.surfaceCard.copy(alpha = 0.88f))
                    .border(1.dp, if (item.unread) kindTone.copy(alpha = 0.42f) else p.glassRim, RoundedCornerShape(22.dp))
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = item.title,
                    color = p.ink,
                    fontSize = 21.sp,
                    fontWeight = FontWeight.Bold,
                    lineHeight = 27.sp,
                )
                Text(
                    text = item.summary,
                    color = p.inkMuted,
                    fontSize = 14.sp,
                    lineHeight = 21.sp,
                )

                // Quick action choices on Ask reels (mirrors macOS InboxView postOptions)
                if (item.kind == "ask" && !hudHidden) {
                    Column(
                        verticalArrangement = Arrangement.spacedBy(7.dp),
                        modifier = Modifier.padding(top = 4.dp),
                    ) {
                        val quickOptions = listOf(
                            "1" to "Approve & ship default",
                            "2" to "Hold — let's review first",
                        )
                        quickOptions.forEach { (key, label) ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(p.surfaceElevated.copy(alpha = 0.9f))
                                    .border(0.75.dp, p.glassRim, RoundedCornerShape(12.dp))
                                    .clickable { onQuickReply(label) }
                                    .padding(horizontal = 11.dp, vertical = 9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(9.dp),
                            ) {
                                MeniscusKeyCapBadge(key = key, tint = kindTone)
                                Text(
                                    text = label,
                                    color = p.ink,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                } else if (item.kind == "ready" && !hudHidden) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(12.dp))
                            .background(p.toneDone.copy(alpha = 0.14f))
                            .border(0.75.dp, p.toneDone.copy(alpha = 0.30f), RoundedCornerShape(12.dp))
                            .clickable { onMarkRead() }
                            .padding(horizontal = 11.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.CheckCircle,
                            contentDescription = null,
                            tint = p.toneDone,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = if (item.unread) "Verified · Tap to mark read" else "Verified & acknowledged",
                            color = p.ink,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ReelDetailSlide(
    item: FeedItemModel,
    accent: Color,
    isCinema: Boolean,
    onPlayReel: () -> Unit,
) {
    val p = LocalMeniscus.current
    val primaryInk = if (isCinema) Color.White else p.ink
    val secondaryInk = if (isCinema) Color.White.copy(alpha = 0.76f) else p.inkMuted
    val cardBg = if (isCinema) Color(0xFF10131C).copy(alpha = 0.88f) else p.surfaceCard.copy(alpha = 0.90f)
    val cardBorder = if (isCinema) Color.White.copy(alpha = 0.18f) else p.glassRim

    Box(modifier = Modifier.fillMaxSize()) {
        if (isCinema) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(accent.copy(alpha = 0.24f), Color(0xFF07080D), Color(0xFF050609)),
                        ),
                    ),
            )
        } else {
            ReelAmbientBackdrop(accent = accent)
        }

        Column(
            modifier = Modifier
                .align(Alignment.Center)
                .fillMaxWidth()
                .padding(start = 20.dp, end = 68.dp)
                .offset(y = (-34).dp)
                .clip(RoundedCornerShape(22.dp))
                .background(cardBg)
                .border(1.dp, cardBorder, RoundedCornerShape(22.dp))
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(11.dp),
        ) {
            Text(
                text = "REEL BRIEF · SLIDE 2",
                color = accent,
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 0.8.sp,
            )
            Text(
                text = item.title,
                color = primaryInk,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                lineHeight = 24.sp,
            )
            Text(
                text = item.summary,
                color = secondaryInk,
                fontSize = 13.5.sp,
                lineHeight = 20.sp,
            )
            HorizontalDivider(color = cardBorder)
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = "Agent: @${item.author} · ${item.timestamp}",
                    color = secondaryInk,
                    fontSize = 11.5.sp,
                    fontFamily = FontFamily.Monospace,
                )
                if (item.machineName != null) {
                    Text(
                        text = "Host: ${item.machineName}",
                        color = secondaryInk,
                        fontSize = 11.5.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                }
                if (item.videoPath != null) {
                    Text(
                        text = "Media: ${item.videoPath}",
                        color = secondaryInk,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (item.videoPath != null) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.toneWorking)
                        .clickable { onPlayReel() }
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(Icons.Rounded.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                    Text("Open Fullscreen HDR", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable
private fun ReelActivitySlide(
    item: FeedItemModel,
    accent: Color,
    isCinema: Boolean,
    onOpenComments: () -> Unit,
) {
    val p = LocalMeniscus.current
    val primaryInk = if (isCinema) Color.White else p.ink
    val secondaryInk = if (isCinema) Color.White.copy(alpha = 0.74f) else p.inkMuted
    val cardBg = if (isCinema) Color(0xFF10131C).copy(alpha = 0.88f) else p.surfaceCard.copy(alpha = 0.90f)
    val cardBorder = if (isCinema) Color.White.copy(alpha = 0.18f) else p.glassRim

    Box(modifier = Modifier.fillMaxSize()) {
        if (isCinema) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(Color(0xFF121828), Color(0xFF07080D), Color(0xFF050609)),
                        ),
                    ),
            )
        } else {
            ReelAmbientBackdrop(accent = accent)
        }

        Column(
            modifier = Modifier
                .align(Alignment.Center)
                .fillMaxWidth()
                .padding(start = 20.dp, end = 68.dp)
                .offset(y = (-34).dp)
                .clip(RoundedCornerShape(22.dp))
                .background(cardBg)
                .border(1.dp, cardBorder, RoundedCornerShape(22.dp))
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                Icon(Icons.Rounded.ChatBubbleOutline, contentDescription = null, tint = p.toneWorking, modifier = Modifier.size(16.dp))
                Text(
                    text = "THREAD ACTIVITY (${item.replies.size})",
                    color = p.toneWorking,
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.7.sp,
                )
            }

            if (item.replies.isEmpty()) {
                Text(
                    text = "No notes on this reel yet. Tap below or use the reply pill to message @${item.author}.",
                    color = secondaryInk,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                )
            } else {
                item.replies.takeLast(3).forEach { r ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(if (isCinema) Color.White.copy(alpha = 0.08f) else p.surfaceElevated)
                            .padding(horizontal = 11.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(r.author, color = primaryInk, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            Text(r.timeAgo, color = secondaryInk, fontSize = 10.5.sp, fontFamily = FontFamily.Monospace)
                        }
                        Text(r.text, color = secondaryInk, fontSize = 12.5.sp, lineHeight = 18.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    }
                }
            }

            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(if (isCinema) Color.White.copy(alpha = 0.14f) else p.surfaceElevated)
                    .border(0.75.dp, cardBorder, RoundedCornerShape(999.dp))
                    .clickable { onOpenComments() }
                    .padding(horizontal = 13.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(Icons.Rounded.ChatBubbleOutline, contentDescription = null, tint = primaryInk, modifier = Modifier.size(14.dp))
                Text("Open Comments Thread", color = primaryInk, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun ReelAmbientBackdrop(accent: Color) {
    val p = LocalMeniscus.current
    val primaryAlpha = if (p.isDark) 0.22f else 0.11f
    val secondaryAlpha = if (p.isDark) 0.12f else 0.06f
    Canvas(modifier = Modifier.fillMaxSize()) {
        drawRect(color = p.canvasBg)
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(accent.copy(alpha = primaryAlpha), Color.Transparent),
                center = Offset(size.width * 0.18f, size.height * 0.20f),
                radius = size.width * 0.85f,
            ),
            radius = size.width * 0.85f,
            center = Offset(size.width * 0.18f, size.height * 0.20f),
        )
        drawCircle(
            brush = Brush.radialGradient(
                colors = listOf(p.toneWorking.copy(alpha = secondaryAlpha), Color.Transparent),
                center = Offset(size.width * 0.85f, size.height * 0.78f),
                radius = size.width * 0.75f,
            ),
            radius = size.width * 0.75f,
            center = Offset(size.width * 0.85f, size.height * 0.78f),
        )
    }
}

@Composable
private fun ReelRightActionRail(
    item: FeedItemModel,
    isCinema: Boolean,
    commentsOpen: Boolean,
    onPlayReel: () -> Unit,
    onToggleComments: () -> Unit,
    onToggleHud: () -> Unit,
    onMarkRead: () -> Unit,
    onSnooze: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (item.videoPath != null) {
            ReelRailActionButton(
                icon = Icons.Rounded.PlayArrow,
                label = if (item.isHdr) "HDR" else "Play",
                contentDescription = "Play fullscreen HDR video",
                onDark = isCinema,
                active = true,
                activeFill = p.toneWorking.copy(alpha = 0.92f),
                onClick = onPlayReel,
            )
        }

        ReelRailActionButton(
            icon = Icons.Rounded.ChatBubbleOutline,
            label = if (item.replies.isEmpty()) "Reply" else "${item.replies.size}",
            contentDescription = "Open comments",
            onDark = isCinema,
            badgeCount = item.replies.size.takeIf { it > 0 },
            active = commentsOpen,
            activeFill = p.toneWorking.copy(alpha = 0.92f),
            onClick = onToggleComments,
        )

        ReelRailActionButton(
            icon = Icons.Rounded.VisibilityOff,
            label = "Clean",
            contentDescription = "Hide HUD for clean view",
            onDark = isCinema,
            onClick = onToggleHud,
        )

        ReelRailActionButton(
            icon = if (item.unread) Icons.Rounded.CheckCircleOutline else Icons.Rounded.CheckCircle,
            label = if (item.unread) "Read" else "Done",
            contentDescription = "Mark read",
            onDark = isCinema,
            iconTintOverride = if (!item.unread) p.toneDone else null,
            onClick = onMarkRead,
        )

        ReelRailActionButton(
            icon = Icons.Rounded.Snooze,
            label = "Snooze",
            contentDescription = "Snooze reel",
            onDark = isCinema,
            onClick = onSnooze,
        )
    }
}

@Composable
private fun ReelRailActionButton(
    icon: ImageVector,
    label: String,
    contentDescription: String,
    onDark: Boolean,
    badgeCount: Int? = null,
    active: Boolean = false,
    activeFill: Color = Color(0xFF3B6CF6),
    iconTintOverride: Color? = null,
    onClick: () -> Unit,
) {
    val p = LocalMeniscus.current
    val discBg = when {
        active -> activeFill
        onDark -> Color.Black.copy(alpha = 0.56f)
        else -> p.glassCapsule
    }
    val discRim = when {
        active -> Color.White.copy(alpha = 0.36f)
        onDark -> Color.White.copy(alpha = 0.22f)
        else -> p.glassRim
    }
    val iconTint = iconTintOverride ?: when {
        active || onDark -> Color.White
        else -> p.ink
    }
    val labelColor = if (onDark) Color.White else p.inkMuted

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(3.dp),
        modifier = Modifier.clickable { onClick() },
    ) {
        Box(contentAlignment = Alignment.TopEnd) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .background(discBg)
                    .border(0.85.dp, discRim, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = contentDescription,
                    tint = iconTint,
                    modifier = Modifier.size(19.dp),
                )
            }
            if (badgeCount != null) {
                Box(
                    modifier = Modifier
                        .offset(x = 3.dp, y = (-3).dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.toneWorking)
                        .padding(horizontal = 4.5.dp, vertical = 1.dp),
                ) {
                    Text(
                        text = "$badgeCount",
                        color = Color.White,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }
        Text(
            text = label,
            color = labelColor,
            fontSize = 10.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            style = if (onDark) {
                TextStyle(
                    shadow = Shadow(
                        color = Color.Black.copy(alpha = 0.90f),
                        offset = Offset(0f, 1f),
                        blurRadius = 4f,
                    ),
                )
            } else {
                TextStyle.Default
            },
        )
    }
}

@Composable
private fun ReelBottomCaptionAndComposer(
    item: FeedItemModel,
    isCinema: Boolean,
    accent: Color,
    slideIndex: Int,
    slideCount: Int,
    expanded: Boolean,
    onToggleExpanded: () -> Unit,
    statusBanner: String?,
    replyDraft: String,
    onReplyDraftChange: (String) -> Unit,
    replyFocused: Boolean,
    onReplyFocusChange: (Boolean) -> Unit,
    onSubmitReply: () -> Unit,
    onPlayReel: () -> Unit,
) {
    val p = LocalMeniscus.current
    val primaryInk = if (isCinema) Color.White else p.ink
    val secondaryInk = if (isCinema) Color.White.copy(alpha = 0.80f) else p.inkMuted
    val kindColor = when {
        isCinema && item.kind == "ask" -> Color(0xFFFFCA57)
        isCinema && item.kind == "ready" -> Color(0xFF7CE8B3)
        isCinema -> Color.White.copy(alpha = 0.92f)
        item.kind == "ask" -> p.toneBlocked
        item.kind == "ready" -> p.toneDone
        else -> p.toneWorking
    }
    val textShadow = if (isCinema) {
        Shadow(color = Color.Black.copy(alpha = 0.85f), offset = Offset(0f, 1.5f), blurRadius = 5f)
    } else {
        null
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (isCinema) {
                    Modifier.background(
                        Brush.verticalGradient(
                            0.0f to Color.Transparent,
                            0.34f to Color.Black.copy(alpha = 0.48f),
                            0.76f to Color.Black.copy(alpha = 0.88f),
                            1.0f to Color.Black.copy(alpha = 0.96f),
                        ),
                    )
                } else {
                    Modifier
                },
            )
            .padding(top = if (isCinema) 46.dp else 12.dp, bottom = 10.dp)
            .imePadding(),
        verticalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        // Author + Expandable 2-line Caption (clears right vertical action rail)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 14.dp, end = 66.dp)
                .then(
                    if (expanded && isCinema) {
                        Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .background(Color.Black.copy(alpha = 0.78f))
                            .border(0.75.dp, Color.White.copy(alpha = 0.18f), RoundedCornerShape(14.dp))
                            .padding(11.dp)
                    } else {
                        Modifier
                    },
                ),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            if (!statusBanner.isNullOrBlank()) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (isCinema) Color.Black.copy(alpha = 0.74f) else p.surfaceElevated)
                        .border(0.75.dp, if (isCinema) Color.White.copy(alpha = 0.22f) else p.glassRim, RoundedCornerShape(999.dp))
                        .padding(horizontal = 9.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Icon(Icons.Rounded.CheckCircle, contentDescription = null, tint = p.toneDone, modifier = Modifier.size(12.dp))
                    Text(
                        text = statusBanner,
                        color = primaryInk,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // Author row: AgentBead + bold @author + kind pill + timestamp
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                AgentBead(status = reelStatusForBead(item.kind), size = 6.5.dp)
                Text(
                    text = "@${item.author}",
                    color = primaryInk,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = TextStyle(shadow = textShadow),
                )
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (isCinema) Color.Black.copy(alpha = 0.50f) else kindColor.copy(alpha = 0.14f))
                        .border(0.6.dp, kindColor.copy(alpha = 0.36f), RoundedCornerShape(999.dp))
                        .padding(horizontal = 7.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = reelKindDisplayLabel(item),
                        color = kindColor,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Text(
                    text = item.timestamp,
                    color = secondaryInk,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    maxLines = 1,
                    style = TextStyle(shadow = textShadow),
                )
            }

            // Title + expandable 2-line summary (tap to expand/collapse)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onToggleExpanded() },
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(
                    text = item.title,
                    color = primaryInk,
                    fontSize = 14.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = if (expanded) Int.MAX_VALUE else 1,
                    overflow = TextOverflow.Ellipsis,
                    style = TextStyle(shadow = textShadow),
                )
                Text(
                    text = item.summary,
                    color = secondaryInk,
                    fontSize = 12.5.sp,
                    lineHeight = 17.5.sp,
                    maxLines = if (expanded) Int.MAX_VALUE else 2,
                    overflow = TextOverflow.Ellipsis,
                    style = TextStyle(shadow = textShadow),
                )
                if (item.summary.length > 72 || expanded) {
                    Text(
                        text = if (expanded) "Show less" else "more",
                        color = if (isCinema) Color.White else p.toneWorking,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            // Compact media attachment pill (matching macOS mediaAndFileStrip)
            if (item.videoPath != null) {
                val shortFile = item.videoPath.substringAfterLast('/')
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(Color.White.copy(alpha = 0.13f))
                        .border(0.6.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(999.dp))
                        .clickable { onPlayReel() }
                        .padding(horizontal = 8.dp, vertical = 3.5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Icon(Icons.Rounded.Movie, contentDescription = null, tint = accent, modifier = Modifier.size(11.dp))
                    Text(
                        text = shortFile,
                        color = Color.White.copy(alpha = 0.90f),
                        fontSize = 10.5.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 170.dp),
                    )
                    Text(
                        text = "${slideIndex + 1}/$slideCount",
                        color = Color.White.copy(alpha = 0.72f),
                        fontSize = 10.sp,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }

        // Sleek translucent bottom "Reply to <author>…" capsule + circular send button
        val canSend = replyDraft.isNotBlank()
        val capsuleFill = if (isCinema) Color.Black.copy(alpha = 0.66f) else p.surfaceElevated.copy(alpha = 0.92f)
        val capsuleBorder = when {
            isCinema && replyFocused -> Color.White.copy(alpha = 0.48f)
            isCinema -> Color.White.copy(alpha = 0.22f)
            replyFocused -> p.toneWorking.copy(alpha = 0.55f)
            else -> p.glassRim
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp)
                .heightIn(min = 42.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(capsuleFill)
                .border(0.85.dp, capsuleBorder, RoundedCornerShape(999.dp))
                .padding(start = 15.dp, end = 5.dp, top = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (replyDraft.isEmpty()) {
                    Text(
                        text = "Reply to ${item.author}…",
                        color = if (isCinema) Color.White.copy(alpha = 0.56f) else p.inkMuted,
                        fontSize = 13.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                BasicTextField(
                    value = replyDraft,
                    onValueChange = onReplyDraftChange,
                    singleLine = true,
                    textStyle = TextStyle(
                        color = primaryInk,
                        fontSize = 13.sp,
                    ),
                    cursorBrush = SolidColor(if (isCinema) Color.White else p.toneWorking),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { onSubmitReply() }),
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged { onReplyFocusChange(it.isFocused) },
                )
            }

            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(
                        if (canSend) p.toneWorking
                        else if (isCinema) Color.White.copy(alpha = 0.14f) else p.ink.copy(alpha = 0.08f),
                    )
                    .clickable(enabled = canSend) { onSubmitReply() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.Send,
                    contentDescription = "Send reply",
                    tint = if (canSend) Color.White else if (isCinema) Color.White.copy(alpha = 0.45f) else p.inkMuted,
                    modifier = Modifier.size(15.dp),
                )
            }
        }
    }
}

@Composable
private fun ReelBottomHairlineScrubber(
    progress: Float,
    totalDurationSec: Int,
    showTimecode: Boolean,
    onDark: Boolean,
    onScrub: (Float) -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    var scrubbing by remember { mutableStateOf(false) }
    val clamped = progress.coerceIn(0f, 1f)
    val barHeight by animateDpAsState(
        targetValue = if (scrubbing) 4.5.dp else 2.dp,
        label = "scrubberHeight",
    )
    val trackColor = if (onDark) Color.White.copy(alpha = if (scrubbing) 0.30f else 0.20f) else p.ink.copy(alpha = 0.14f)
    val fillColor = if (onDark) Color.White.copy(alpha = if (scrubbing) 1f else 0.90f) else p.toneWorking

    Box(
        modifier = modifier
            .height(if (scrubbing) 28.dp else 10.dp)
            .pointerInput(Unit) {
                detectHorizontalDragGestures(
                    onDragStart = { offset ->
                        scrubbing = true
                        val w = size.width.toFloat().coerceAtLeast(1f)
                        onScrub((offset.x / w).coerceIn(0f, 1f))
                    },
                    onHorizontalDrag = { change, _ ->
                        change.consume()
                        val w = size.width.toFloat().coerceAtLeast(1f)
                        onScrub((change.position.x / w).coerceIn(0f, 1f))
                    },
                    onDragEnd = { scrubbing = false },
                    onDragCancel = { scrubbing = false },
                )
            },
        contentAlignment = Alignment.BottomStart,
    ) {
        if (scrubbing && showTimecode) {
            val sec = (clamped * totalDurationSec).toInt().coerceIn(0, totalDurationSec)
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .clip(RoundedCornerShape(999.dp))
                    .background(Color.Black.copy(alpha = 0.84f))
                    .border(0.6.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(999.dp))
                    .padding(horizontal = 8.dp, vertical = 2.dp),
            ) {
                Text(
                    text = "${formatReelTime(sec)} / ${formatReelTime(totalDurationSec)}",
                    color = Color.White,
                    fontSize = 10.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(barHeight)
                .background(trackColor),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(clamped)
                    .fillMaxHeight()
                    .background(fillColor),
            )
        }
    }
}

@Composable
private fun InstagramCommentsPanel(
    item: FeedItemModel,
    onReply: (String) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    var draft by remember(item.id) { mutableStateOf("") }
    val accent = remember(item.accentHex) { Color(item.accentHex) }

    Column(modifier = modifier.fillMaxSize()) {
        // Header: centered "Comments" + count + right close button (matches macOS instagramCommentsSheet)
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
        ) {
            Row(
                modifier = Modifier.align(Alignment.Center),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = "Comments",
                    color = p.ink,
                    fontSize = 14.5.sp,
                    fontWeight = FontWeight.Bold,
                )
                if (item.replies.isNotEmpty()) {
                    Text(
                        text = "${item.replies.size}",
                        color = p.inkMuted,
                        fontSize = 12.5.sp,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            Box(
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .size(28.dp)
                    .clip(CircleShape)
                    .background(p.surfaceElevated)
                    .clickable { onClose() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = "Close comments",
                    tint = p.inkMuted,
                    modifier = Modifier.size(16.dp),
                )
            }
        }

        HorizontalDivider(color = p.glassRim)

        // Scrollable threaded replies
        if (item.replies.isEmpty()) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.ChatBubbleOutline,
                    contentDescription = null,
                    tint = p.inkMuted.copy(alpha = 0.55f),
                    modifier = Modifier.size(32.dp),
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    text = "No comments yet",
                    color = p.ink,
                    fontSize = 14.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = "Start a thread with @${item.author} below.",
                    color = p.inkMuted,
                    fontSize = 12.5.sp,
                    textAlign = TextAlign.Center,
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                items(item.replies, key = { it.id }) { r ->
                    val isYou = r.author.equals("You", ignoreCase = true)
                    val isAuthor = !isYou && r.author.equals(item.author, ignoreCase = true)
                    val avatarColor = if (isYou) p.toneWorking else accent
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clip(CircleShape)
                                .background(avatarColor.copy(alpha = 0.20f))
                                .border(0.75.dp, avatarColor.copy(alpha = 0.40f), CircleShape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = r.author.firstOrNull()?.uppercaseChar()?.toString() ?: "A",
                                color = avatarColor,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = r.author,
                                    color = p.ink,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                                if (isAuthor) {
                                    Box(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(999.dp))
                                            .background(p.surfaceElevated)
                                            .padding(horizontal = 6.dp, vertical = 1.dp),
                                    ) {
                                        Text("Author", color = p.inkMuted, fontSize = 9.5.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                                Text(
                                    text = r.timeAgo,
                                    color = p.inkMuted,
                                    fontSize = 11.sp,
                                    fontFamily = FontFamily.Monospace,
                                )
                            }
                            Text(
                                text = r.text,
                                color = p.ink.copy(alpha = 0.92f),
                                fontSize = 13.5.sp,
                                lineHeight = 19.sp,
                            )
                        }
                    }
                }
            }
        }

        HorizontalDivider(color = p.glassRim)

        // Live pinned bottom reply input bar
        val canSend = draft.isNotBlank()
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .background(p.toneWorking.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center,
            ) {
                Text("Y", color = p.toneWorking, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
            Row(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 40.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(p.surfaceElevated)
                    .border(0.85.dp, p.glassRim, RoundedCornerShape(999.dp))
                    .padding(start = 14.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier = Modifier.weight(1f),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (draft.isEmpty()) {
                        Text(
                            text = "Add a comment for ${item.author}…",
                            color = p.inkMuted,
                            fontSize = 13.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    BasicTextField(
                        value = draft,
                        onValueChange = { draft = it },
                        singleLine = true,
                        textStyle = TextStyle(color = p.ink, fontSize = 13.sp),
                        cursorBrush = SolidColor(p.toneWorking),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(
                            onSend = {
                                if (draft.isNotBlank()) {
                                    onReply(draft)
                                    draft = ""
                                }
                            },
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Box(
                    modifier = Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(if (canSend) p.toneWorking else p.ink.copy(alpha = 0.08f))
                        .clickable(enabled = canSend) {
                            onReply(draft)
                            draft = ""
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Send,
                        contentDescription = "Post comment",
                        tint = if (canSend) Color.White else p.inkMuted,
                        modifier = Modifier.size(14.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun ReelEmptyStage(
    filter: FeedReelFilter,
    onResetFilter: () -> Unit,
) {
    val p = LocalMeniscus.current
    Box(modifier = Modifier.fillMaxSize()) {
        ReelAmbientBackdrop(accent = p.toneWorking)
        Column(
            modifier = Modifier
                .align(Alignment.Center)
                .padding(horizontal = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = when (filter) {
                    FeedReelFilter.ALL -> "No reels right now"
                    FeedReelFilter.ASKING -> "No agents asking right now"
                    FeedReelFilter.REELS -> "No video reels right now"
                },
                color = p.ink,
                fontSize = 17.sp,
                fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center,
            )
            Text(
                text = "New agent updates and HDR reels will snap in here.",
                color = p.inkMuted,
                fontSize = 13.sp,
                textAlign = TextAlign.Center,
            )
            if (filter != FeedReelFilter.ALL) {
                Box(
                    modifier = Modifier
                        .padding(top = 4.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.toneWorking)
                        .clickable { onResetFilter() }
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                ) {
                    Text("Show All Reels", color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 3. NATIVE TERMINAL WORKSPACE SCREEN (Canvas + KeyDeck Terminal Mode)
// ---------------------------------------------------------------------------

@Composable
private fun TerminalWorkspaceScreen(
    ws: WorkspaceSnapshot,
    terminal: TerminalGridSnapshot,
    postureState: FoldPostureState,
    bridge: ReflexCoreBridge,
    showCornerFlicks: Boolean,
    hardwareUppercase: Boolean,
    initialDictation: Boolean,
) {
    val p = LocalMeniscus.current
    var keyboardVisible by remember { mutableStateOf(true) }
    var dictation by remember(initialDictation) {
        mutableStateOf(
            DictationState(
                active = initialDictation,
                transcript = if (initialDictation) "run gradle testDebugUnitTest and verify clamshell posture" else "",
            ),
        )
    }

    Column(modifier = Modifier.fillMaxSize()) {
        // Pane switcher header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(p.surfaceCard)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ws.agents.forEach { agent ->
                val selected = agent.id == ws.selectedPaneId
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (selected) p.toneWorking.copy(alpha = 0.22f) else p.surfaceElevated)
                        .border(1.dp, if (selected) p.toneWorking else p.glassRim, RoundedCornerShape(999.dp))
                        .clickable { bridge.selectAgentPane(agent.id) }
                        .padding(horizontal = 10.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    AgentBead(status = agent.status, size = 6.5.dp)
                    Text(agent.name, color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        // Native Compose Canvas Terminal
        ReflexTerminalCanvas(
            snapshot = terminal,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            onTapFocus = { keyboardVisible = true },
        )

        // Unified Reflex KeyDeck in Terminal Mode
        AnimatedVisibility(visible = keyboardVisible) {
            ReflexKeyDeck(
                mode = KeyDeckMode.TERMINAL,
                fullClamshell = postureState.posture.prefersFullKeyboard,
                focusedApp = DefaultMacApps.claude,
                customShortcuts = ws.customShortcuts,
                dictation = dictation,
                micPassthroughLive = ws.desktop.micPassthroughLive,
                showCornerFlicks = showCornerFlicks,
                hardwareUppercaseClamshell = hardwareUppercase,
                onEmitOutput = { _, encoded, _ -> bridge.sendTerminalInput(encoded) },
                onShortcutTap = { sc ->
                    val bytes = when (sc.label) {
                        "/clear" -> "/clear\r"
                        "⇧⇥" -> "\u001b[Z"
                        "Esc" -> "\u001b"
                        "⌃C" -> "\u0003"
                        else -> sc.label
                    }
                    bridge.sendTerminalInput(bytes)
                },
                onAddShortcut = { bridge.addCustomShortcut(it) },
                onStartDictation = {
                    dictation = dictation.copy(
                        active = true,
                        transcript = "git status && gradle testDebugUnitTest",
                    )
                },
                onCancelDictation = { dictation = dictation.copy(active = false) },
                onCommitDictation = { sendReturn ->
                    val text = dictation.transcript
                    dictation = dictation.copy(active = false, transcript = "")
                    bridge.commitDictationToTerminal(text, sendReturn)
                },
                onCycleDictationLanguage = {
                    dictation = dictation.copy(language = if (dictation.language == "English") "Español" else "English")
                },
                onToggleMacMic = { bridge.setMicPassthrough(!ws.desktop.micPassthroughLive) },
                onSelectApp = { bridge.selectFocusedMacApp(it) },
                onToggleTrackpadOrDismiss = { keyboardVisible = false },
            )
        }

        if (!keyboardVisible) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(p.surfaceCard)
                    .clickable { keyboardVisible = true }
                    .padding(vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(Icons.Rounded.Keyboard, contentDescription = null, tint = p.toneWorking, modifier = Modifier.size(16.dp))
                    Text("Show KeyDeck", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 4. DESKTOPS STAGE — FULL NIMVO REMOTE MAC + 5 FOLDABLE POSTURES
// ---------------------------------------------------------------------------

@Composable
private fun DesktopStageScreen(
    ws: WorkspaceSnapshot,
    postureState: FoldPostureState,
    bridge: ReflexCoreBridge,
    host: NativeHostActions,
    launchConfig: DemoLaunchConfig,
    showCornerFlicks: Boolean,
    hardwareUppercase: Boolean,
    leftHanded: Boolean,
    onExitDesktop: () -> Unit,
    onOpenSettings: () -> Unit,
    onSelectPostureOverride: (ReflexPosture?) -> Unit,
    onOpenAsk: () -> Unit,
    onOpenSharePhone: () -> Unit,
) {
    val p = LocalMeniscus.current
    val desktop = ws.desktop
    val posture = postureState.posture

    var keyboardVisible by remember(posture, launchConfig.initialKeyboardOpen) {
        mutableStateOf(
            when (posture) {
                ReflexPosture.COVER -> false
                ReflexPosture.CLAMSHELL -> launchConfig.initialKeyboardOpen
                ReflexPosture.PORTRAIT -> launchConfig.initialKeyboardOpen
                ReflexPosture.UNFOLDED, ReflexPosture.LANDSCAPE_SLAB -> false
            },
        )
    }
    var pointerMode by remember(posture) {
        mutableStateOf(
            if (posture.showsThreeCapsuleHotbar) PointerMode.SCREEN_AS_TRACKPAD
            else PointerMode.TRACKPAD,
        )
    }
    var hotbarCollapsed by remember { mutableStateOf(false) }
    var zoom by remember(launchConfig.initialZoom) { mutableFloatStateOf(launchConfig.initialZoom) }
    var dragLocked by remember(launchConfig.initialDragLock) { mutableStateOf(launchConfig.initialDragLock) }
    var showAgentPeekOverlay by remember { mutableStateOf(false) }
    var dictation by remember(launchConfig.initialDictation) {
        mutableStateOf(
            DictationState(
                active = launchConfig.initialDictation,
                transcript = if (launchConfig.initialDictation) "Change the background in the home screen." else "",
            ),
        )
    }

    val focusedApp = DefaultMacApps.byId(desktop.focusedAppId)
    val blockedAgents = ws.agents.filter { it.status == "blocked" }
    val workingAny = ws.agents.any { it.status == "working" }

    // Auto-clear desktop toast
    LaunchedEffect(desktop.lastToast) {
        if (desktop.lastToast != null) {
            delay(2400)
            bridge.clearDesktopToast()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.linearGradient(
                    colors = listOf(Color(0xFF0E1629), Color(0xFF1A1432), Color(0xFF0C1E2B)),
                ),
            )
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        when (posture) {
            // ── POSTURE 2: 90° CLAMSHELL / TABLETOP (Top Mac Display + 14dp Hinge Crease + Bottom 6-Row Deck)
            ReflexPosture.CLAMSHELL -> {
                Column(modifier = Modifier.fillMaxSize()) {
                    // Top Half: Edge-to-edge Remote Mac Display (ZERO bottom chrome over macOS Dock!)
                    Box(modifier = Modifier.fillMaxWidth().weight(0.45f)) {
                        RemoteMacCanvasSurface(
                            desktop = desktop,
                            focusedApp = focusedApp,
                            zoom = zoom,
                            pointerMode = pointerMode,
                            dragLocked = dragLocked,
                            showDock = true,
                            onZoomChange = { zoom = it },
                            onPointerEvent = { bridge.sendRemotePointer(it) },
                            onDragLockChange = { dragLocked = it },
                            modifier = Modifier.fillMaxSize(),
                        )
                        DesktopTopOverlays(
                            desktop = desktop,
                            posture = posture,
                            dragLocked = dragLocked,
                            isSharingPhone = host.isSharing,
                            onExit = onExitDesktop,
                            onSharePhone = onOpenSharePhone,
                            onReleaseDragLock = { dragLocked = false; bridge.sendRemotePointer(RemotePointerEvent.DragLockChanged(false)) },
                            onTurnOffMacMic = { bridge.setMicPassthrough(false) },
                            onAcceptMacMic = { bridge.setMicPassthrough(true) },
                            onDismissMacMicPrompt = { bridge.setMacListeningPrompt(false) },
                        )
                    }

                    // 14dp Pure Black Hinge Crease Dead Zone (zero interactive targets!)
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(postureState.hingeHeightDp.coerceAtLeast(14.dp))
                            .background(Color.Black),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .width(64.dp)
                                .height(2.dp)
                                .clip(CircleShape)
                                .background(Color.White.copy(alpha = 0.14f)),
                        )
                    }

                    // Bottom Half: Full 6-Row Backlit Clamshell KeyDeck OR Clamshell Trackpad
                    Box(modifier = Modifier.fillMaxWidth().weight(0.55f), contentAlignment = Alignment.BottomCenter) {
                        if (keyboardVisible) {
                            ReflexKeyDeck(
                                mode = KeyDeckMode.DESKTOP,
                                fullClamshell = true,
                                focusedApp = focusedApp,
                                customShortcuts = ws.customShortcuts,
                                dictation = dictation,
                                micPassthroughLive = desktop.micPassthroughLive,
                                showCornerFlicks = false,
                                hardwareUppercaseClamshell = hardwareUppercase,
                                demoHighlightKeyId = launchConfig.initialHighlightKey ?: "c-j",
                                onEmitOutput = { lbl, enc, act -> bridge.sendRemoteKey(lbl, enc, act) },
                                onShortcutTap = { sc -> bridge.sendRemoteKey(sc.chordDisplay, sc.chordDisplay, true) },
                                onAddShortcut = { bridge.addCustomShortcut(it) },
                                onStartDictation = {
                                    dictation = dictation.copy(active = true, transcript = "Change the background in the home screen.")
                                },
                                onCancelDictation = { dictation = dictation.copy(active = false) },
                                onCommitDictation = { ret ->
                                    val t = dictation.transcript
                                    dictation = dictation.copy(active = false, transcript = "")
                                    bridge.commitDictationToDesktop(t, ret)
                                },
                                onCycleDictationLanguage = {
                                    dictation = dictation.copy(language = if (dictation.language == "English") "Español" else "English")
                                },
                                onToggleMacMic = { bridge.setMicPassthrough(!desktop.micPassthroughLive) },
                                onSelectApp = { bridge.selectFocusedMacApp(it) },
                                onToggleTrackpadOrDismiss = { keyboardVisible = false },
                            )
                        } else {
                            NimvoTrackpadDeck(
                                dragLocked = dragLocked,
                                showCoverScrollWheel = false,
                                micPassthroughLive = desktop.micPassthroughLive,
                                leftHanded = leftHanded,
                                onPointerEvent = { bridge.sendRemotePointer(it) },
                                onDragLockChange = { dragLocked = it },
                                onOpenKeyboard = { keyboardVisible = true },
                                onMicTap = {
                                    dictation = dictation.copy(active = true, transcript = "Change the background in the home screen.")
                                    keyboardVisible = true
                                },
                                onToggleMacMic = { bridge.setMicPassthrough(!desktop.micPassthroughLive) },
                                onOpenSettings = onOpenSettings,
                                onOpenAgentPeek = { showAgentPeekOverlay = true },
                                modifier = Modifier.fillMaxSize(),
                            )
                        }
                    }
                }
            }

            // ── POSTURE 3 & 5: UNFOLDED FLAT / LANDSCAPE (100% Full-Bleed Mac + Floating 3-Capsule Hotbar)
            ReflexPosture.UNFOLDED, ReflexPosture.LANDSCAPE_SLAB -> {
                Box(modifier = Modifier.fillMaxSize()) {
                    RemoteMacCanvasSurface(
                        desktop = desktop,
                        focusedApp = focusedApp,
                        zoom = zoom,
                        pointerMode = pointerMode,
                        dragLocked = dragLocked,
                        showDock = false,
                        onZoomChange = { zoom = it },
                        onPointerEvent = { bridge.sendRemotePointer(it) },
                        onDragLockChange = { dragLocked = it },
                        modifier = Modifier.fillMaxSize(),
                    )

                    DesktopTopOverlays(
                        desktop = desktop,
                        posture = posture,
                        dragLocked = dragLocked,
                        isSharingPhone = host.isSharing,
                        onExit = onExitDesktop,
                        onSharePhone = onOpenSharePhone,
                        onReleaseDragLock = { dragLocked = false; bridge.sendRemotePointer(RemotePointerEvent.DragLockChanged(false)) },
                        onTurnOffMacMic = { bridge.setMicPassthrough(false) },
                        onAcceptMacMic = { bridge.setMicPassthrough(true) },
                        onDismissMacMicPrompt = { bridge.setMacListeningPrompt(false) },
                    )

                    // Slim Right-Edge Magnifier handle (§4.2)
                    Box(
                        modifier = Modifier
                            .align(Alignment.CenterEnd)
                            .padding(end = 6.dp)
                            .size(width = 6.dp, height = 46.dp)
                            .clip(CircleShape)
                            .background(Color.White.copy(alpha = 0.28f))
                            .clickable { zoom = if (zoom > 1.05f) 1.0f else 2.5f },
                    )

                    // Bottom floating stack: Zoom Scrubber + 3-Capsule Liquid Glass Hotbar (tucked cleanly near bottom edge)
                    Column(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .padding(bottom = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        AnimatedVisibility(visible = zoom > 1.02f) {
                            FloatingZoomScrubber(
                                zoom = zoom,
                                onZoomChange = { zoom = it },
                                onFit = { zoom = 1.0f },
                                onToggleFullscreen = { hotbarCollapsed = !hotbarCollapsed },
                            )
                        }

                        if (keyboardVisible) {
                            ReflexKeyDeck(
                                mode = KeyDeckMode.DESKTOP,
                                fullClamshell = true,
                                focusedApp = focusedApp,
                                customShortcuts = ws.customShortcuts,
                                dictation = dictation,
                                micPassthroughLive = desktop.micPassthroughLive,
                                showCornerFlicks = false,
                                hardwareUppercaseClamshell = hardwareUppercase,
                                demoHighlightKeyId = launchConfig.initialHighlightKey,
                                onEmitOutput = { lbl, enc, act -> bridge.sendRemoteKey(lbl, enc, act) },
                                onShortcutTap = { sc -> bridge.sendRemoteKey(sc.chordDisplay, sc.chordDisplay, true) },
                                onAddShortcut = { bridge.addCustomShortcut(it) },
                                onStartDictation = {
                                    dictation = dictation.copy(active = true, transcript = "Change the background in the home screen.")
                                },
                                onCancelDictation = { dictation = dictation.copy(active = false) },
                                onCommitDictation = { ret ->
                                    val t = dictation.transcript
                                    dictation = dictation.copy(active = false, transcript = "")
                                    bridge.commitDictationToDesktop(t, ret)
                                },
                                onCycleDictationLanguage = {
                                    dictation = dictation.copy(language = if (dictation.language == "English") "Español" else "English")
                                },
                                onToggleMacMic = { bridge.setMicPassthrough(!desktop.micPassthroughLive) },
                                onSelectApp = { bridge.selectFocusedMacApp(it) },
                                onToggleTrackpadOrDismiss = { keyboardVisible = false },
                            )
                        } else {
                            FloatingThreeCapsuleHotbar(
                                collapsed = hotbarCollapsed,
                                onToggleCollapsed = { hotbarCollapsed = !hotbarCollapsed },
                                desktop = desktop,
                                pointerMode = pointerMode,
                                keyboardVisible = keyboardVisible,
                                blockedAgentCount = blockedAgents.size,
                                anyAgentWorking = workingAny,
                                customShortcuts = ws.customShortcuts,
                                currentPosture = posture,
                                onOpenSettings = onOpenSettings,
                                onSelectDisplayPreset = { bridge.setVirtualDisplayPreset(it, announce = true) },
                                onToggleSoloDisplay = { bridge.toggleVirtualDisplaySolo() },
                                onSelectPointerMode = { pointerMode = it },
                                onSelectPostureOverride = onSelectPostureOverride,
                                onOpenAgentPeek = { showAgentPeekOverlay = true },
                                onToggleAudio = { bridge.toggleDesktopAudio() },
                                onSendAttachment = { bridge.sendRemoteKey("Send photo/file to Mac", "attach", true) },
                                onToggleSleep = { bridge.toggleDesktopSleep() },
                                onSendActionKey = { lbl, code -> bridge.sendRemoteKey(lbl, code, true) },
                                onToggleCamera = { bridge.toggleCameraPassthrough() },
                                onOpenAsk = onOpenAsk,
                                onMicTap = {
                                    dictation = dictation.copy(active = true, transcript = "Change the background in the home screen.")
                                    keyboardVisible = true
                                },
                                onToggleMacMic = { bridge.setMicPassthrough(!desktop.micPassthroughLive) },
                                onToggleKeyboard = { keyboardVisible = !keyboardVisible },
                            )
                        }
                    }
                }
            }

            // ── POSTURE 1 & 4: PORTRAIT PHONE & FOLDED COVER SCREEN
            ReflexPosture.PORTRAIT, ReflexPosture.COVER -> {
                val isCover = posture == ReflexPosture.COVER
                Column(modifier = Modifier.fillMaxSize()) {
                    // Top Half: Live Remote Mac Display
                    Box(modifier = Modifier.fillMaxWidth().weight(if (keyboardVisible) 0.43f else 0.50f)) {
                        RemoteMacCanvasSurface(
                            desktop = desktop,
                            focusedApp = focusedApp,
                            zoom = zoom,
                            pointerMode = pointerMode,
                            dragLocked = dragLocked,
                            showDock = true,
                            onZoomChange = { zoom = it },
                            onPointerEvent = { bridge.sendRemotePointer(it) },
                            onDragLockChange = { dragLocked = it },
                            modifier = Modifier.fillMaxSize(),
                        )
                        DesktopTopOverlays(
                            desktop = desktop,
                            posture = posture,
                            dragLocked = dragLocked,
                            isSharingPhone = host.isSharing,
                            onExit = onExitDesktop,
                            onSharePhone = onOpenSharePhone,
                            onReleaseDragLock = { dragLocked = false; bridge.sendRemotePointer(RemotePointerEvent.DragLockChanged(false)) },
                            onTurnOffMacMic = { bridge.setMicPassthrough(false) },
                            onAcceptMacMic = { bridge.setMicPassthrough(true) },
                            onDismissMacMicPrompt = { bridge.setMacListeningPrompt(false) },
                        )

                        // Floating Zoom Scrubber over lower edge of Mac canvas if zoomed
                        androidx.compose.animation.AnimatedVisibility(
                            visible = zoom > 1.02f,
                            modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 8.dp),
                        ) {
                            FloatingZoomScrubber(
                                zoom = zoom,
                                onZoomChange = { zoom = it },
                                onFit = { zoom = 1.0f },
                                onToggleFullscreen = { onSelectPostureOverride(ReflexPosture.UNFOLDED) },
                            )
                        }
                    }

                    // Bottom Half: Compact 5-Row Playful Mac KeyDeck OR Dedicated Trackpad (+ Cover Scroll Wheel)
                    Box(
                        modifier = Modifier.fillMaxWidth().weight(if (keyboardVisible) 0.57f else 0.50f),
                        contentAlignment = Alignment.BottomCenter,
                    ) {
                        if (keyboardVisible) {
                            ReflexKeyDeck(
                                mode = KeyDeckMode.DESKTOP,
                                fullClamshell = false,
                                focusedApp = focusedApp,
                                customShortcuts = ws.customShortcuts,
                                dictation = dictation,
                                micPassthroughLive = desktop.micPassthroughLive,
                                showCornerFlicks = showCornerFlicks,
                                hardwareUppercaseClamshell = false,
                                demoHighlightKeyId = launchConfig.initialHighlightKey,
                                onEmitOutput = { lbl, enc, act -> bridge.sendRemoteKey(lbl, enc, act) },
                                onShortcutTap = { sc -> bridge.sendRemoteKey(sc.chordDisplay, sc.chordDisplay, true) },
                                onAddShortcut = { bridge.addCustomShortcut(it) },
                                onStartDictation = {
                                    dictation = dictation.copy(active = true, transcript = "Change the background in the home screen.")
                                },
                                onCancelDictation = { dictation = dictation.copy(active = false) },
                                onCommitDictation = { ret ->
                                    val t = dictation.transcript
                                    dictation = dictation.copy(active = false, transcript = "")
                                    bridge.commitDictationToDesktop(t, ret)
                                },
                                onCycleDictationLanguage = {
                                    dictation = dictation.copy(language = if (dictation.language == "English") "Español" else "English")
                                },
                                onToggleMacMic = { bridge.setMicPassthrough(!desktop.micPassthroughLive) },
                                onSelectApp = { bridge.selectFocusedMacApp(it) },
                                onToggleTrackpadOrDismiss = { keyboardVisible = false },
                            )
                        } else {
                            NimvoTrackpadDeck(
                                dragLocked = dragLocked,
                                showCoverScrollWheel = isCover,
                                micPassthroughLive = desktop.micPassthroughLive,
                                leftHanded = leftHanded,
                                onPointerEvent = { bridge.sendRemotePointer(it) },
                                onDragLockChange = { dragLocked = it },
                                onOpenKeyboard = { keyboardVisible = true },
                                onMicTap = {
                                    dictation = dictation.copy(active = true, transcript = "Change the background in the home screen.")
                                    keyboardVisible = true
                                },
                                onToggleMacMic = { bridge.setMicPassthrough(!desktop.micPassthroughLive) },
                                onOpenSettings = onOpenSettings,
                                onOpenAgentPeek = { showAgentPeekOverlay = true },
                                modifier = Modifier.fillMaxSize(),
                            )
                        }
                    }
                }
            }
        }

        // Biometric Unlock Card over locked remote Mac (§4.3)
        AnimatedVisibility(
            visible = desktop.locked,
            enter = fadeIn() + slideInVertically { 40 },
            exit = fadeOut() + slideOutVertically { 40 },
            modifier = Modifier.align(Alignment.Center),
        ) {
            BiometricUnlockCard(
                hostName = desktop.hostName,
                routeLabel = desktop.stats.routeLabel,
                onUnlockBiometrics = {
                    host.onRequestBiometricUnlock { bridge.unlockDesktopWithBiometrics() }
                },
                onTypePassword = {
                    bridge.unlockDesktopWithBiometrics()
                    keyboardVisible = true
                },
            )
        }

        // Floating Meniscus Agent Peek Overlay (does not disconnect stream! §1 & §4.1)
        if (showAgentPeekOverlay) {
            Dialog(onDismissRequest = { showAgentPeekOverlay = false }) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .meniscusGlass(RoundedCornerShape(24.dp), fill = p.deckShell, elevation = 18.dp)
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            AgentBead(status = if (blockedAgents.isNotEmpty()) "blocked" else "working", size = 8.dp)
                            Text("Reflex Agents (Live Stream Active)", color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        }
                        Icon(Icons.Rounded.Close, contentDescription = "Close", tint = p.inkMuted, modifier = Modifier.size(18.dp).clickable { showAgentPeekOverlay = false })
                    }
                    val peekTarget = blockedAgents.firstOrNull()
                    if (peekTarget?.peekQuestion != null) {
                        PeekQuestionCard(
                            agent = peekTarget,
                            question = peekTarget.peekQuestion,
                            onPickOption = { opt ->
                                bridge.replyToAgent(peekTarget.id, opt)
                                showAgentPeekOverlay = false
                            },
                            onOpenTerminal = {
                                showAgentPeekOverlay = false
                                onExitDesktop()
                            },
                        )
                    } else {
                        Text("All agents are humming smoothly.", color = p.inkMuted, fontSize = 13.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun DesktopTopOverlays(
    desktop: RemoteDesktopState,
    posture: ReflexPosture,
    dragLocked: Boolean,
    isSharingPhone: Boolean,
    onExit: () -> Unit,
    onSharePhone: () -> Unit,
    onReleaseDragLock: () -> Unit,
    onTurnOffMacMic: () -> Unit,
    onAcceptMacMic: () -> Unit,
    onDismissMacMicPrompt: () -> Unit,
) {
    val p = LocalMeniscus.current
    Box(modifier = Modifier.fillMaxSize()) {
        // Ultra-minimal borderless Top-Left Back control (keeps remote desktop pure & unobstructed)
        Row(
            modifier = Modifier.align(Alignment.TopStart).padding(start = 8.dp, top = 24.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable { onExit() }
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back", tint = Color.White.copy(alpha = 0.55f), modifier = Modifier.size(13.dp))
                Text(posture.label, color = Color.White.copy(alpha = 0.55f), fontSize = 10.5.sp, fontWeight = FontWeight.Medium)
            }
            if (isSharingPhone) {
                Box(
                    modifier = Modifier
                        .height(24.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.toneDone.copy(alpha = 0.85f))
                        .clickable { onSharePhone() }
                        .padding(horizontal = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("Phone Live", color = Color.Black, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                }
            }
        }

        // Top-Center Priority Notification Banner (max 1 at a time §4.3, below macOS menu bar)
        Box(modifier = Modifier.align(Alignment.TopCenter).padding(top = 26.dp)) {
            when {
                dragLocked -> DragLockBanner(onRelease = onReleaseDragLock)
                desktop.micPassthroughLive -> MacMicPassthroughBanner(onTurnOff = onTurnOffMacMic)
                desktop.macIsListeningPrompt -> MacIsListeningPromptCard(
                    onUseOnce = onAcceptMacMic,
                    onAlways = onAcceptMacMic,
                    onDismiss = onDismissMacMicPrompt,
                )
                desktop.lastToast != null -> {
                    Box(
                        modifier = Modifier
                            .meniscusGlass(RoundedCornerShape(999.dp), elevation = 8.dp)
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(desktop.lastToast, color = p.ink, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }

        // Top-Right Minimal Status HUD (Clock + 270° Battery Ring + 5-Dot Link Gauge)
        TopRightStatusHud(
            stats = desktop.stats,
            modifier = Modifier.align(Alignment.TopEnd).padding(top = 24.dp, end = 10.dp),
        )
    }
}

/**
 * Interactive Remote Mac Desktop Surface (`voxl` canvas) supporting Screen-as-Trackpad,
 * Direct Touch, Pinch-to-Zoom, 350ms Drag-Lock outline, and live macOS window preview.
 */
@Composable
private fun RemoteMacCanvasSurface(
    desktop: RemoteDesktopState,
    focusedApp: MacAppContext,
    zoom: Float,
    pointerMode: PointerMode,
    dragLocked: Boolean,
    showDock: Boolean = true,
    onZoomChange: (Float) -> Unit,
    onPointerEvent: (RemotePointerEvent) -> Unit,
    onDragLockChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val outlineColor = if (dragLocked) p.padDragLockOutline else Color.Transparent

    Box(
        modifier = modifier
            .clip(RoundedCornerShape(8.dp))
            .background(
                Brush.linearGradient(
                    colors = listOf(Color(0xFF10192E), Color(0xFF1A1432), Color(0xFF0E2230)),
                ),
            )
            .border(if (dragLocked) 2.dp else 0.dp, outlineColor, RoundedCornerShape(8.dp))
            .pointerInput(pointerMode, dragLocked, zoom) {
                if (pointerMode == PointerMode.DIRECT_TOUCH) {
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        onPointerEvent(
                            RemotePointerEvent.DirectMove(
                                down.position.x / size.width.coerceAtLeast(1),
                                down.position.y / size.height.coerceAtLeast(1),
                                dragging = true,
                            ),
                        )
                        while (true) {
                            val event = awaitPointerEvent()
                            val ch = event.changes.firstOrNull { it.pressed } ?: break
                            onPointerEvent(
                                RemotePointerEvent.DirectMove(
                                    ch.position.x / size.width.coerceAtLeast(1),
                                    ch.position.y / size.height.coerceAtLeast(1),
                                    dragging = true,
                                ),
                            )
                        }
                    }
                } else {
                    detectTransformGestures { _, pan, gestureZoom, _ ->
                        if (abs(gestureZoom - 1f) > 0.01f) {
                            onZoomChange((zoom * gestureZoom).coerceIn(1.0f, 4.0f))
                        } else if (pointerMode == PointerMode.SCREEN_AS_TRACKPAD) {
                            onPointerEvent(
                                RemotePointerEvent.MoveDelta(
                                    pan.x / size.width.coerceAtLeast(1),
                                    pan.y / size.height.coerceAtLeast(1),
                                ),
                            )
                        }
                    }
                }
            },
    ) {
        // Scaled macOS Sequoia desktop viewport
        Box(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    scaleX = zoom
                    scaleY = zoom
                },
        ) {
            // Subtle macOS Menu Bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(20.dp)
                    .background(Color.Black.copy(alpha = 0.42f))
                    .padding(horizontal = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("", color = Color.White, fontSize = 10.sp)
                Text(focusedApp.name, color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                Text("File", color = Color.White.copy(alpha = 0.78f), fontSize = 9.5.sp)
                Text("Edit", color = Color.White.copy(alpha = 0.78f), fontSize = 9.5.sp)
                Text("View", color = Color.White.copy(alpha = 0.78f), fontSize = 9.5.sp)
                Text("Window", color = Color.White.copy(alpha = 0.78f), fontSize = 9.5.sp)
                Spacer(Modifier.weight(1f))
                Text(
                    "${desktop.activeDisplayPreset.widthPx}×${desktop.activeDisplayPreset.heightPx} @2×",
                    color = Color.White.copy(alpha = 0.6f),
                    fontSize = 9.sp,
                    fontFamily = FontFamily.Monospace,
                )
            }

            // Active macOS App Window (Claude Code / Ghostty / Xcode / Chrome)
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .fillMaxWidth(0.88f)
                    .padding(top = 24.dp, bottom = 26.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color(0xEE13151C))
                    .border(1.dp, Color.White.copy(alpha = 0.14f), RoundedCornerShape(12.dp)),
            ) {
                // macOS traffic lights + title
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color(0xFF1B1E28))
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFFFF5F56)))
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFFFFBD2E)))
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFF27C93F)))
                    Spacer(Modifier.width(6.dp))
                    Text(
                        "${focusedApp.name} — ${desktop.hostName}",
                        color = Color.White.copy(alpha = 0.85f),
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                    )
                    Spacer(Modifier.weight(1f))
                    if (desktop.lastKeyPulse.isNotEmpty()) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(5.dp))
                                .background(p.toneWorking.copy(alpha = 0.28f))
                                .padding(horizontal = 5.dp, vertical = 1.dp),
                        ) {
                            Text(desktop.lastKeyPulse, color = Color(0xFF9AC0FF), fontSize = 9.5.sp, fontFamily = FontFamily.Monospace)
                        }
                    }
                }

                // Window content showing live code & focused text cursor receiving KeyDeck/Dictation
                Column(
                    modifier = Modifier.padding(11.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Text(
                        "✳ Claude Code · option-a-android",
                        color = Color(0xFFD97757),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        fontFamily = FontFamily.Monospace,
                    )
                    Text(
                        "✓ MeniscusTheme · KeyDeck · Hotbar · FoldPosture · TerminalCanvas",
                        color = Color(0xFF40D187),
                        fontSize = 10.5.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    // Focused live input box reflecting every KeyDeck tap and dictation commit!
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(Color(0xFF0C0E14))
                            .border(1.dp, p.toneWorking.copy(alpha = 0.5f), RoundedCornerShape(8.dp))
                            .padding(horizontal = 9.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("> ", color = p.toneWorking, fontSize = 11.5.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                        Text(
                            text = desktop.typedBuffer + "▌",
                            color = Color.White,
                            fontSize = 11.5.sp,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            // macOS Dock pill at very bottom (visible unobstructed in Clamshell/Portrait; auto-hidden under Unfolded hotbar)
            if (showDock) {
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 5.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(Color.White.copy(alpha = 0.14f))
                        .border(0.5.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(10.dp))
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    DefaultMacApps.all.forEach { app ->
                        Box(
                            modifier = Modifier
                                .size(16.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(app.badgeColor),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(app.badgeGlyph.take(1), color = Color.White, fontSize = 8.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            // Crisp live macOS Arrow Pointer
            Canvas(modifier = Modifier.fillMaxSize()) {
                val px = desktop.cursorX * size.width
                val py = desktop.cursorY * size.height
                val arrow = Path().apply {
                    moveTo(px, py)
                    lineTo(px, py + 15.dp.toPx())
                    lineTo(px + 4.dp.toPx(), py + 11.5.dp.toPx())
                    lineTo(px + 9.5.dp.toPx(), py + 11.5.dp.toPx())
                    close()
                }
                if (dragLocked) {
                    drawCircle(
                        color = p.padTouchHalo,
                        radius = 16.dp.toPx(),
                        center = Offset(px, py),
                    )
                }
                drawPath(arrow, color = Color.Black)
                drawPath(arrow, color = Color.White, style = Stroke(width = 1.4.dp.toPx()))
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 5. SETTINGS SCREEN (Pairing, MirrorService, Control, Foldable & WebView Toggle)
// ---------------------------------------------------------------------------

@Composable
private fun SettingsScreen(
    ws: WorkspaceSnapshot,
    host: NativeHostActions,
    themeMode: MeniscusThemeMode,
    onThemeChange: (MeniscusThemeMode) -> Unit,
    reduceMotion: Boolean,
    onReduceMotionChange: (Boolean) -> Unit,
    postureOverride: ReflexPosture?,
    onPostureChange: (ReflexPosture?) -> Unit,
    showCornerFlicks: Boolean,
    onShowCornerFlicksChange: (Boolean) -> Unit,
    hardwareUppercase: Boolean,
    onHardwareUppercaseChange: (Boolean) -> Unit,
    leftHanded: Boolean,
    onLeftHandedChange: (Boolean) -> Unit,
    matchDeviceShape: Boolean,
    onMatchDeviceShapeChange: (Boolean) -> Unit,
    onOpenSharePhone: () -> Unit,
    onEnterDemoDesktop: () -> Unit,
) {
    val p = LocalMeniscus.current

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text("Settings", color = p.ink, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        }

        // Mac Pairing Card
        item {
            SettingsCard(title = "Paired Mac & Tailscale") {
                Text(
                    text = host.pairedOrigin?.removePrefix("https://") ?: "Not paired (Interactive Demo Mode)",
                    color = if (host.pairedOrigin != null) p.toneDone else p.toneWorking,
                    fontSize = 13.sp,
                    fontFamily = FontFamily.Monospace,
                )
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SettingsActionButton("Scan QR", Icons.Rounded.QrCodeScanner, primary = true, modifier = Modifier.weight(1f)) {
                        host.onScanPairQr()
                    }
                    SettingsActionButton("Paste Link", Icons.Rounded.Cast, primary = false, modifier = Modifier.weight(1f)) {
                        host.onPastePairLink()
                    }
                }
                Spacer(Modifier.height(8.dp))
                SettingsActionButton("Launch Remote Mac Stage", Icons.Rounded.DesktopMac, primary = false, modifier = Modifier.fillMaxWidth()) {
                    onEnterDemoDesktop()
                }
            }
        }

        // Native Android Services Card (Preserved 100% intact!)
        item {
            SettingsCard(title = "Android Native Services") {
                SettingsRowItem(
                    title = "Share This Phone Screen",
                    subtitle = if (host.isSharing) "MirrorService live (${host.shareCode ?: "connected"})" else "MediaProjection + MediaCodec + Playback audio",
                    trailing = {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (host.isSharing) p.toneDanger else p.toneWorking)
                                .clickable { onOpenSharePhone() }
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Text(if (host.isSharing) "Manage" else "Share", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    },
                )
                SettingsRowItem(
                    title = "Accessibility Remote Control",
                    subtitle = if (host.accessibilityReady) "Control service active" else "Enable in Android Accessibility for remote touches",
                    trailing = {
                        Text(
                            if (host.accessibilityReady) "Ready" else "Open",
                            color = if (host.accessibilityReady) p.toneDone else p.toneWorking,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable { host.onOpenAccessibilitySettings() }.padding(6.dp),
                        )
                    },
                )
                SettingsToggleRow(
                    title = "Background Alerts (AlertService)",
                    subtitle = "Persistent Tailscale listener for prompts & feed",
                    checked = host.alertsEnabled,
                    onCheckedChange = { host.onToggleAlerts() },
                )
            }
        }

        // Foldable Posture Preview & Nimvo Ergonomics
        item {
            SettingsCard(title = "Foldable Posture & Nimvo KeyDeck") {
                Text("Posture Override (WindowInfoTracker)", color = p.inkMuted, fontSize = 12.sp)
                Spacer(Modifier.height(6.dp))
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    val options: List<Pair<String, ReflexPosture?>> = listOf(
                        "Auto" to null,
                        "Portrait" to ReflexPosture.PORTRAIT,
                        "Cover" to ReflexPosture.COVER,
                        "90° Clamshell" to ReflexPosture.CLAMSHELL,
                        "Unfolded" to ReflexPosture.UNFOLDED,
                    )
                    options.forEach { (label, value) ->
                        val sel = postureOverride == value
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (sel) p.toneWorking else p.surfaceElevated)
                                .clickable { onPostureChange(value) }
                                .padding(horizontal = 11.dp, vertical = 6.dp),
                        ) {
                            Text(label, color = if (sel) Color.White else p.ink, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                Spacer(Modifier.height(10.dp))
                SettingsToggleRow("Corner-Flick Code Symbols", "Swipe corners for [] {} ; : ' \" / ?", showCornerFlicks, onShowCornerFlicksChange)
                SettingsToggleRow("Hardware Uppercase in Clamshell", "Classic Apple keyboard legends on 6-row deck", hardwareUppercase, onHardwareUppercaseChange)
                SettingsToggleRow("Match Device Shape", "250ms debounced Virtual Display aspect sync", matchDeviceShape, onMatchDeviceShapeChange)
                SettingsToggleRow("Left-Handed Trackpad Controls", "Swap bottom-corner Keyboard & Mic buttons", leftHanded, onLeftHandedChange)
            }
        }

        // Appearance & Fallback WebView
        item {
            SettingsCard(title = "Appearance & WebView Fallback") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    MeniscusThemeMode.entries.forEach { m ->
                        val sel = themeMode == m
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (sel) p.toneWorking else p.surfaceElevated)
                                .clickable { onThemeChange(m) }
                                .padding(vertical = 8.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(m.name.lowercase().replaceFirstChar { it.uppercase() }, color = if (sel) Color.White else p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
                SettingsToggleRow("Reduced Motion", "Disable bead breathing, scale & blur motion", reduceMotion, onReduceMotionChange)
                Spacer(Modifier.height(8.dp))
                SettingsActionButton("Switch to Legacy WebView Shell", Icons.Rounded.Web, primary = false, modifier = Modifier.fillMaxWidth()) {
                    host.onSwitchToLegacyWebView()
                }
            }
        }
    }
}

@Composable
private fun SettingsCard(title: String, content: @Composable () -> Unit) {
    val p = LocalMeniscus.current
    val shape = RoundedCornerShape(20.dp)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surfaceCard)
            .border(1.dp, p.glassRim, shape)
            .padding(14.dp),
    ) {
        Text(title, color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(10.dp))
        content()
    }
}

@Composable
private fun SettingsRowItem(title: String, subtitle: String, trailing: @Composable () -> Unit) {
    val p = LocalMeniscus.current
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = p.inkMuted, fontSize = 11.5.sp)
        }
        trailing()
    }
}

@Composable
private fun SettingsToggleRow(title: String, subtitle: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    val p = LocalMeniscus.current
    SettingsRowItem(
        title = title,
        subtitle = subtitle,
        trailing = {
            Switch(
                checked = checked,
                onCheckedChange = onCheckedChange,
                colors = SwitchDefaults.colors(checkedThumbColor = Color.White, checkedTrackColor = p.toneWorking),
            )
        },
    )
}

@Composable
private fun SettingsActionButton(
    label: String,
    icon: ImageVector,
    primary: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(if (primary) p.toneWorking else p.surfaceElevated)
            .border(1.dp, if (primary) Color.Transparent else p.glassRim, RoundedCornerShape(14.dp))
            .clickable { onClick() }
            .padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = if (primary) Color.White else p.ink, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(7.dp))
        Text(label, color = if (primary) Color.White else p.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

// ---------------------------------------------------------------------------
// Dialogs: Floating Ask & Android Phone MirrorService / Control Sharing
// ---------------------------------------------------------------------------

@Composable
private fun FloatingAskDialog(
    routing: Boolean,
    routeNote: String?,
    onSend: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val p = LocalMeniscus.current
    Dialog(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .meniscusGlass(RoundedCornerShape(24.dp), fill = p.deckShell, elevation = 18.dp)
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("Ask Reflex (⌥⌥)", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Icon(Icons.Rounded.Close, contentDescription = "Close", tint = p.inkMuted, modifier = Modifier.size(18.dp).clickable { onDismiss() })
            }
            AskRouteComposeDock(routing = routing, routeNote = routeNote, onSend = onSend)
        }
    }
}

@Composable
private fun AndroidPhoneShareDialog(
    host: NativeHostActions,
    onDismiss: () -> Unit,
) {
    val p = LocalMeniscus.current
    Dialog(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .meniscusGlass(RoundedCornerShape(24.dp), fill = p.deckShell, elevation = 18.dp)
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Rounded.PhoneAndroid, contentDescription = null, tint = p.toneWorking)
                Text("Share This Android Phone", color = p.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                Icon(Icons.Rounded.Close, contentDescription = "Close", tint = p.inkMuted, modifier = Modifier.clickable { onDismiss() })
            }
            Text(
                "Uses native MediaProjection + H.264 MediaCodec + optional Accessibility remote control over your private Tailscale Mac.",
                color = p.inkMuted,
                fontSize = 12.5.sp,
                lineHeight = 17.sp,
            )
            if (host.isSharing) {
                if (!host.shareJoined && host.shareCode?.length == 8) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .recessedKeywell(14.dp)
                            .padding(vertical = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            host.shareCode.chunked(4).joinToString(" "),
                            color = p.toneWorking,
                            fontSize = 26.sp,
                            fontWeight = FontWeight.Bold,
                            fontFamily = FontFamily.Monospace,
                        )
                    }
                }
                SettingsActionButton("Stop Sharing Screen", Icons.Rounded.StopCircle, primary = true, modifier = Modifier.fillMaxWidth()) {
                    host.onStopSharing()
                    onDismiss()
                }
            } else {
                SettingsActionButton("Scan Viewer QR on Mac", Icons.Rounded.QrCodeScanner, primary = true, modifier = Modifier.fillMaxWidth()) {
                    onDismiss()
                    host.onScanShareQr()
                }
                SettingsActionButton("Share with 8-Digit PIN", Icons.AutoMirrored.Rounded.ScreenShare, primary = false, modifier = Modifier.fillMaxWidth()) {
                    onDismiss()
                    host.onShareWithPin()
                }
            }
        }
    }
}
