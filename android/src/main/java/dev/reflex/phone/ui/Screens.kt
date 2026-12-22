package dev.reflex.phone.ui

import android.app.Activity
import android.view.HapticFeedbackConstants
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTransformGestures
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DesktopMac
import androidx.compose.material.icons.rounded.DynamicFeed
import androidx.compose.material.icons.rounded.HighQuality
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Keyboard
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.automirrored.rounded.ScreenShare
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material.icons.rounded.Web
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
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

                    // Floating Ask / Route Bar on Agents & Feed
                    if (activeTab == ReflexTab.AGENTS || activeTab == ReflexTab.FEED) {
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
// 2. INBOX / FEED SCREEN (Hooks Directly into FeedPlayer Media3 HDR)
// ---------------------------------------------------------------------------

@Composable
private fun FeedScreen(
    items: List<FeedItemModel>,
    onPlayReel: (FeedItemModel) -> Unit,
    onMarkRead: (String) -> Unit,
    onSnooze: (String) -> Unit,
    onReply: (String, String) -> Unit,
) {
    val p = LocalMeniscus.current
    var filter by remember { mutableStateOf("All") }
    var replyingId by remember { mutableStateOf<String?>(null) }
    var replyDraft by remember { mutableStateOf("") }

    val filtered = items.filter { item ->
        !item.snoozed && when (filter) {
            "Needs You" -> item.kind == "ask"
            "Reels" -> item.kind == "reel"
            "Done" -> item.kind == "ready"
            else -> true
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Inbox & Reels", color = p.ink, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("All", "Needs You", "Reels", "Done").forEach { tab ->
                        val active = filter == tab
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(if (active) p.toneWorking else p.surfaceCard)
                                .border(1.dp, if (active) Color.Transparent else p.glassRim, RoundedCornerShape(999.dp))
                                .clickable { filter = tab }
                                .padding(horizontal = 13.dp, vertical = 6.dp),
                        ) {
                            Text(tab, color = if (active) Color.White else p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }

        items(filtered, key = { it.id }) { item ->
            val shape = RoundedCornerShape(20.dp)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(shape)
                    .background(p.surfaceCard)
                    .border(1.dp, if (item.unread) Color(item.accentHex).copy(alpha = 0.55f) else p.glassRim, shape)
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AgentBead(status = if (item.kind == "ask") "blocked" else if (item.kind == "ready") "done" else "working", size = 7.dp)
                    Text(item.author, color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.weight(1f))
                    Text(item.timestamp, color = p.inkMuted, fontSize = 11.sp)
                }

                Text(item.title, color = p.ink, fontSize = 15.5.sp, fontWeight = FontWeight.SemiBold)
                Text(item.summary, color = p.inkMuted, fontSize = 13.sp, lineHeight = 18.sp)

                // Reel HDR video card launching native Media3 FeedPlayer!
                if (item.videoPath != null) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(136.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(
                                Brush.linearGradient(
                                    listOf(
                                        Color(item.accentHex).copy(alpha = 0.35f),
                                        Color(0xFF0E1118),
                                        Color(0xFF1A2236),
                                    ),
                                ),
                            )
                            .border(1.dp, p.glassRim, RoundedCornerShape(14.dp))
                            .clickable { onPlayReel(item) },
                    ) {
                        Row(
                            modifier = Modifier.align(Alignment.TopStart).padding(10.dp),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (item.isHdr) {
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(Color.Black.copy(alpha = 0.65f))
                                        .padding(horizontal = 6.dp, vertical = 3.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                                ) {
                                    Icon(Icons.Rounded.HighQuality, contentDescription = null, tint = p.toneDone, modifier = Modifier.size(13.dp))
                                    Text("HDR · Media3", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                            item.durationLabel?.let { dur ->
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(Color.Black.copy(alpha = 0.65f))
                                        .padding(horizontal = 6.dp, vertical = 3.dp),
                                ) {
                                    Text(dur, color = Color.White, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
                                }
                            }
                        }

                        Box(
                            modifier = Modifier
                                .align(Alignment.Center)
                                .size(48.dp)
                                .meniscusGlass(CircleShape, elevation = 10.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.PlayArrow, contentDescription = "Play HDR Reel", tint = Color.White, modifier = Modifier.size(28.dp))
                        }

                        Text(
                            text = item.videoPath,
                            color = Color.White.copy(alpha = 0.7f),
                            fontSize = 10.5.sp,
                            fontFamily = FontFamily.Monospace,
                            modifier = Modifier.align(Alignment.BottomStart).padding(10.dp),
                        )
                    }
                }

                // Replies thread
                item.replies.forEach { r ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.surfaceElevated)
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(r.author, color = p.toneWorking, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                        Text(r.text, color = p.ink, fontSize = 12.sp, modifier = Modifier.weight(1f))
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        "Reply",
                        color = p.toneWorking,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.clickable { replyingId = if (replyingId == item.id) null else item.id },
                    )
                    if (item.unread) {
                        Text("Mark read", color = p.inkMuted, fontSize = 12.sp, modifier = Modifier.clickable { onMarkRead(item.id) })
                    }
                    Text("Snooze", color = p.inkMuted, fontSize = 12.sp, modifier = Modifier.clickable { onSnooze(item.id) })
                }

                if (replyingId == item.id) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = replyDraft,
                            onValueChange = { replyDraft = it },
                            placeholder = { Text("Write a reply…", fontSize = 12.5.sp) },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(p.toneWorking)
                                .clickable {
                                    onReply(item.id, replyDraft)
                                    replyDraft = ""
                                    replyingId = null
                                }
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                        ) {
                            Text("Send", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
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
