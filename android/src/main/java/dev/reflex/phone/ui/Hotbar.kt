package dev.reflex.phone.ui

import android.view.HapticFeedbackConstants
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Backspace
import androidx.compose.material.icons.automirrored.rounded.KeyboardReturn
import androidx.compose.material.icons.rounded.AttachFile
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.DesktopMac
import androidx.compose.material.icons.rounded.Fingerprint
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.Keyboard
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Nightlight
import androidx.compose.material.icons.rounded.OpenInFull
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.TouchApp
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material.icons.rounded.ViewAgenda
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.WbSunny
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin

@Immutable
data class HotbarDesktopState(
    val focusedAppId: String = "ai.reflex.terminal",
    val activeDisplayPreset: VirtualDisplayPreset = VirtualDisplayPreset.BALANCED,
    val virtualDisplaySolo: Boolean = false,
    val audioEnabled: Boolean = true,
    val sleeping: Boolean = false,
    val cameraPassthrough: Boolean = false,
    val micPassthroughLive: Boolean = false,
)

@Immutable
data class HotbarLinkStats(
    val encryptedLan: Boolean = true,
    val routeLabel: String = "Tailscale",
    val fps: Int = 60,
    val mbps: Int = 12,
    val decodeMs: Int = 4,
    val rttMs: Int = 8,
    val batteryPct: Int = 100,
    val charging: Boolean = false,
    val linkQualityDots: Int = 5,
)

// ---------------------------------------------------------------------------
// 1. Floating 3-Capsule Liquid Glass Bottom Hotbar (§4.1)
// ---------------------------------------------------------------------------

@Composable
fun FloatingThreeCapsuleHotbar(
    collapsed: Boolean,
    onToggleCollapsed: () -> Unit,
    desktop: HotbarDesktopState,
    pointerMode: PointerMode,
    keyboardVisible: Boolean,
    blockedAgentCount: Int,
    anyAgentWorking: Boolean,
    customShortcuts: List<ShortcutSpec>,
    currentPosture: ReflexPosture,
    onOpenSettings: () -> Unit,
    onSelectDisplayPreset: (VirtualDisplayPreset) -> Unit,
    onToggleSoloDisplay: () -> Unit,
    onSelectPointerMode: (PointerMode) -> Unit,
    onSelectPostureOverride: (ReflexPosture?) -> Unit,
    onOpenAgentPeek: () -> Unit,
    onToggleAudio: () -> Unit,
    onSendAttachment: () -> Unit,
    onToggleSleep: () -> Unit,
    onSendActionKey: (label: String, code: String) -> Unit,
    onToggleCamera: () -> Unit,
    onOpenAsk: () -> Unit,
    onMicTap: () -> Unit,
    onToggleMacMic: () -> Unit,
    onToggleKeyboard: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    val reduce = LocalReduceMotion.current

    var showDisplayMenu by remember { mutableStateOf(false) }
    var showControlsMenu by remember { mutableStateOf(false) }

    val capsuleHeight = if (currentPosture == ReflexPosture.UNFOLDED) 38.dp else 36.dp

    Column(
        modifier = modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        AnimatedContent(
            targetState = collapsed,
            transitionSpec = {
                fadeIn(MeniscusMotion.enter(reduce)) togetherWith fadeOut(MeniscusMotion.exit(reduce))
            },
            label = "hotbarCollapse",
        ) { isCollapsed ->
            if (isCollapsed) {
                // Single centered low-profile floating grabber pill
                Box(
                    modifier = Modifier
                        .size(width = 50.dp, height = 18.dp)
                        .nimvoFlatCapsule(RoundedCornerShape(999.dp))
                        .clickable {
                            view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                            onToggleCollapsed()
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .width(26.dp)
                            .height(2.5.dp)
                            .clip(CircleShape)
                            .background(p.ink.copy(alpha = 0.55f)),
                    )
                }
            } else {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    // Whisper-thin 2.5dp collapse handle tucked closely above hotbar
                    Box(
                        modifier = Modifier
                            .padding(bottom = 3.dp)
                            .size(width = 36.dp, height = 8.dp)
                            .clickable {
                                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                onToggleCollapsed()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .width(26.dp)
                                .height(2.5.dp)
                                .clip(CircleShape)
                                .background(p.ink.copy(alpha = 0.28f)),
                        )
                    }

                    // The 3 Sleek, Flat, Airy Separated Liquid Glass Capsules (8dp gap)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        // CAPSULE 1: System, Display, Layout, Flat Inline Meniscus Agent Bead
                        Row(
                            modifier = Modifier
                                .height(capsuleHeight)
                                .nimvoFlatCapsule(RoundedCornerShape(999.dp))
                                .padding(horizontal = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            HotbarIconButton(Icons.Rounded.Settings, "Settings", onClick = onOpenSettings)
                            Box {
                                HotbarIconButton(
                                    icon = Icons.Rounded.DesktopMac,
                                    contentDescription = "Displays",
                                    tint = if (desktop.virtualDisplaySolo) p.toneWorking else p.ink,
                                    onClick = { showDisplayMenu = true },
                                )
                                DropdownMenu(expanded = showDisplayMenu, onDismissRequest = { showDisplayMenu = false }) {
                                    VirtualDisplayPreset.entries.forEach { preset ->
                                        DropdownMenuItem(
                                            text = {
                                                val mark = if (desktop.activeDisplayPreset == preset) "✓ " else ""
                                                Text("$mark${preset.label} (${preset.widthPx}×${preset.heightPx})")
                                            },
                                            onClick = { showDisplayMenu = false; onSelectDisplayPreset(preset) },
                                        )
                                    }
                                    DropdownMenuItem(
                                        text = {
                                            Text(
                                                if (desktop.virtualDisplaySolo) "Bring back physical Mac screens"
                                                else "Use only Virtual Display (darken Mac)",
                                                color = p.toneWorking,
                                            )
                                        },
                                        onClick = { showDisplayMenu = false; onToggleSoloDisplay() },
                                    )
                                }
                            }
                            Box {
                                HotbarIconButton(
                                    icon = Icons.Rounded.ViewAgenda,
                                    contentDescription = "Controls layout",
                                    tint = if (pointerMode != PointerMode.SCREEN_AS_TRACKPAD) p.toneWorking else p.ink,
                                    onClick = { showControlsMenu = true },
                                )
                                DropdownMenu(expanded = showControlsMenu, onDismissRequest = { showControlsMenu = false }) {
                                    PointerMode.entries.forEach { m ->
                                        DropdownMenuItem(
                                            text = { Text((if (pointerMode == m) "✓ " else "") + m.label) },
                                            onClick = { showControlsMenu = false; onSelectPointerMode(m) },
                                        )
                                    }
                                    DropdownMenuItem(
                                        text = { Text("Posture: Auto (WindowManager)") },
                                        onClick = { showControlsMenu = false; onSelectPostureOverride(null) },
                                    )
                                    listOf(
                                        ReflexPosture.PORTRAIT,
                                        ReflexPosture.COVER,
                                        ReflexPosture.CLAMSHELL,
                                        ReflexPosture.UNFOLDED,
                                    ).forEach { post ->
                                        DropdownMenuItem(
                                            text = { Text("Preview ${post.label}") },
                                            onClick = { showControlsMenu = false; onSelectPostureOverride(post) },
                                        )
                                    }
                                }
                            }

                            // Slot 4: Compact, flat inline Meniscus Agent Bead (no chunky inner pill!)
                            val agentStatus = when {
                                blockedAgentCount > 0 -> "blocked"
                                anyAgentWorking -> "working"
                                else -> "done"
                            }
                            Row(
                                modifier = Modifier
                                    .height(28.dp)
                                    .clip(CircleShape)
                                    .clickable { onOpenAgentPeek() }
                                    .padding(horizontal = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                AgentBead(status = agentStatus, size = 6.dp)
                                if (blockedAgentCount > 0) {
                                    Text(
                                        text = "$blockedAgentCount",
                                        color = p.toneBlocked,
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }

                        // CAPSULE 2: Flat Horizontally Scrollable App-Context & Mac Actions (ZERO nested boxes!)
                        val focusedApp = DefaultMacApps.byId(desktop.focusedAppId)
                        Row(
                            modifier = Modifier
                                .weight(1f, fill = false)
                                .widthIn(min = 120.dp, max = 460.dp)
                                .height(capsuleHeight)
                                .nimvoFlatCapsule(RoundedCornerShape(999.dp))
                                .horizontalScroll(rememberScrollState())
                                .padding(horizontal = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            // Active Mac App glyph sitting flat directly on translucent capsule
                            Text(
                                text = focusedApp.badgeGlyph,
                                color = p.ink.copy(alpha = 0.92f),
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFamily = FontFamily.Monospace,
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .clickable { onSendActionKey("${focusedApp.name} shortcuts", "app") }
                                    .padding(horizontal = 6.dp, vertical = 4.dp),
                            )

                            HotbarIconButton(
                                icon = if (desktop.audioEnabled) Icons.AutoMirrored.Rounded.VolumeUp else Icons.AutoMirrored.Rounded.VolumeOff,
                                contentDescription = "Mac audio",
                                tint = if (desktop.audioEnabled) p.ink else p.inkMuted,
                                onClick = onToggleAudio,
                            )
                            HotbarIconButton(Icons.Rounded.AttachFile, "Send to Mac", onClick = onSendAttachment)
                            HotbarIconButton(
                                icon = if (desktop.sleeping) Icons.Rounded.WbSunny else Icons.Rounded.Nightlight,
                                contentDescription = "Sleep or wake Mac",
                                tint = if (desktop.sleeping) p.toneBlocked else p.ink,
                                onClick = onToggleSleep,
                            )
                            HotbarIconButton(
                                icon = Icons.Rounded.TouchApp,
                                contentDescription = "Direct Touch Mode",
                                activeFill = if (pointerMode == PointerMode.DIRECT_TOUCH) p.keyPressedGlow.copy(alpha = 0.85f) else null,
                                tint = if (pointerMode == PointerMode.DIRECT_TOUCH) Color.White else p.ink,
                                onClick = {
                                    onSelectPointerMode(
                                        if (pointerMode == PointerMode.DIRECT_TOUCH) PointerMode.SCREEN_AS_TRACKPAD
                                        else PointerMode.DIRECT_TOUCH,
                                    )
                                },
                            )
                            HotbarIconButton(Icons.AutoMirrored.Rounded.KeyboardReturn, "Return") { onSendActionKey("return", "\r") }
                            HotbarIconButton(Icons.AutoMirrored.Rounded.Backspace, "Delete") { onSendActionKey("delete", "\u007f") }
                            HotbarTextButton("esc") { onSendActionKey("esc", "\u001b") }
                            HotbarIconButton(Icons.Rounded.Search, "Spotlight") { onSendActionKey("Spotlight ⌘Space", "spotlight") }
                            HotbarIconButton(Icons.Rounded.GridView, "Arrange Windows") { onSendActionKey("Arrange Windows", "arrange") }
                            HotbarIconButton(
                                icon = Icons.Rounded.Videocam,
                                contentDescription = "Reflex Camera",
                                activeFill = if (desktop.cameraPassthrough) p.toneDone.copy(alpha = 0.85f) else null,
                                tint = if (desktop.cameraPassthrough) Color.White else p.ink,
                                onClick = onToggleCamera,
                            )
                            HotbarIconButton(Icons.Rounded.ContentPaste, "Paste") { onSendActionKey("Paste ⌘V", "paste") }
                            customShortcuts.forEach { sc ->
                                HotbarTextButton(sc.label) { onSendActionKey(sc.chordDisplay, sc.chordDisplay) }
                            }
                        }

                        // CAPSULE 3: Reflex Ask/Switcher, Mic (clean circular tint ONLY when active), Keyboard
                        Row(
                            modifier = Modifier
                                .height(capsuleHeight)
                                .nimvoFlatCapsule(RoundedCornerShape(999.dp))
                                .padding(horizontal = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            HotbarIconButton(
                                icon = Icons.Rounded.AutoAwesome,
                                contentDescription = "Reflex Ask",
                                tint = p.ink.copy(alpha = 0.92f),
                                onClick = onOpenAsk,
                            )
                            Box(
                                modifier = Modifier
                                    .size(28.dp)
                                    .clip(CircleShape)
                                    .background(if (desktop.micPassthroughLive) p.toneMicLive else Color.Transparent)
                                    .pointerInput(Unit) {
                                        awaitEachGesture {
                                            awaitFirstDown()
                                            val up = withTimeoutOrNull(360) {
                                                while (true) {
                                                    val e = awaitPointerEvent()
                                                    if (e.changes.all { !it.pressed }) return@withTimeoutOrNull true
                                                }
                                            }
                                            if (up != null) onMicTap() else onToggleMacMic()
                                        }
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Mic,
                                    contentDescription = "Mic",
                                    tint = if (desktop.micPassthroughLive) Color.White else p.ink,
                                    modifier = Modifier.size(17.dp),
                                )
                            }
                            HotbarIconButton(
                                icon = Icons.Rounded.Keyboard,
                                contentDescription = "Keyboard",
                                activeFill = if (keyboardVisible) p.commitPrimaryBg else null,
                                tint = if (keyboardVisible) p.commitPrimaryInk else p.ink,
                                onClick = onToggleKeyboard,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HotbarIconButton(
    icon: ImageVector,
    contentDescription: String,
    tint: Color = LocalMeniscus.current.ink,
    activeFill: Color? = null,
    onClick: () -> Unit,
) {
    val view = LocalView.current
    Box(
        modifier = Modifier
            .size(28.dp)
            .clip(CircleShape)
            .background(activeFill ?: Color.Transparent)
            .clickable {
                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                onClick()
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = contentDescription, tint = tint.copy(alpha = if (activeFill != null) 1f else 0.92f), modifier = Modifier.size(16.5.dp))
    }
}

@Composable
private fun HotbarTextButton(label: String, onClick: () -> Unit) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    Box(
        modifier = Modifier
            .height(28.dp)
            .clip(CircleShape)
            .clickable {
                view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                onClick()
            }
            .padding(horizontal = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = p.ink.copy(alpha = 0.92f), fontSize = 11.5.sp, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}

// ---------------------------------------------------------------------------
// 2. Floating Camera-Style Zoom Scrubber Bar (§4.2 — sleek flat 32dp)
// ---------------------------------------------------------------------------

@Composable
fun FloatingZoomScrubber(
    zoom: Float,
    onZoomChange: (Float) -> Unit,
    onFit: () -> Unit,
    onToggleFullscreen: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    var lastTickStep by remember { mutableStateOf((zoom * 10f).roundToInt()) }

    Row(
        modifier = modifier.padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .weight(1f, fill = false)
                .widthIn(min = 230.dp, max = 350.dp)
                .height(32.dp)
                .nimvoFlatCapsule(RoundedCornerShape(999.dp))
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = String.format(Locale.US, "%.1f×", zoom),
                color = p.ink,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.SemiBold,
                fontFamily = FontFamily.Monospace,
            )

            // Interactive tick dial (1.0x .. 4.0x)
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(20.dp)
                    .pointerInput(Unit) {
                        detectHorizontalDragGestures { _, dragAmount ->
                            val delta = dragAmount / 130f
                            val next = (zoom + delta).coerceIn(1.0f, 4.0f)
                            val snapped = listOf(1.0f, 1.5f, 2.0f, 3.0f, 4.0f).firstOrNull { abs(next - it) < 0.04f } ?: next
                            val step = (snapped * 10f).roundToInt()
                            if (step != lastTickStep) {
                                lastTickStep = step
                                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                            }
                            onZoomChange(snapped)
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                Canvas(modifier = Modifier.fillMaxSize()) {
                    val ticks = 21
                    val spacing = size.width / (ticks - 1)
                    val norm = ((zoom - 1.0f) / 3.0f).coerceIn(0f, 1f)
                    val activeIdx = (norm * (ticks - 1)).roundToInt()
                    for (i in 0 until ticks) {
                        val x = i * spacing
                        val isMajor = i % 5 == 0
                        val isIndicator = i == activeIdx
                        val h = when {
                            isIndicator -> size.height * 0.85f
                            isMajor -> size.height * 0.56f
                            else -> size.height * 0.34f
                        }
                        val color = when {
                            isIndicator -> p.toneWorking
                            isMajor -> p.ink.copy(alpha = 0.72f)
                            else -> p.ink.copy(alpha = 0.32f)
                        }
                        drawLine(
                            color = color,
                            start = Offset(x, (size.height - h) / 2f),
                            end = Offset(x, (size.height + h) / 2f),
                            strokeWidth = if (isIndicator) 2.2.dp.toPx() else 1.dp.toPx(),
                            cap = StrokeCap.Round,
                        )
                    }
                }
            }

            // Plain flat 100% Fit action (no chunky inner pill)
            Text(
                text = "100% Fit",
                color = p.ink.copy(alpha = 0.92f),
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable {
                        view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                        onFit()
                    }
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }

        // Expand / Fullscreen flat circle
        Box(
            modifier = Modifier
                .size(32.dp)
                .nimvoFlatCapsule(CircleShape)
                .clickable { onToggleFullscreen() },
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Rounded.OpenInFull, contentDescription = "Toggle fullscreen", tint = p.ink, modifier = Modifier.size(15.dp))
        }
    }
}

// ---------------------------------------------------------------------------
// 3. Borderless Top-Right Minimal Status HUD (Clock + 270° Battery + 5-Dot Link)
// ---------------------------------------------------------------------------

@Composable
fun TopRightStatusHud(
    stats: HotbarLinkStats,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    var showPopover by remember { mutableStateOf(false) }
    var clockText by remember { mutableStateOf(currentClock()) }

    LaunchedEffect(Unit) {
        while (true) {
            clockText = currentClock()
            delay(30_000)
        }
    }

    // Completely borderless & background-free floating HUD directly over wallpaper!
    Box(modifier = modifier) {
        Column(
            modifier = Modifier
                .clickable { showPopover = !showPopover }
                .padding(horizontal = 4.dp, vertical = 2.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Icon(
                imageVector = Icons.Rounded.Lock,
                contentDescription = if (stats.encryptedLan) "Encrypted LAN" else "Tailscale",
                tint = Color.White.copy(alpha = 0.85f),
                modifier = Modifier.size(9.5.dp),
            )
            Text(
                text = clockText,
                style = TextStyle(
                    color = Color.White.copy(alpha = 0.94f),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                    fontFamily = FontFamily.Monospace,
                    shadow = Shadow(
                        color = Color.Black.copy(alpha = 0.72f),
                        offset = Offset(0f, 1.5f),
                        blurRadius = 6f,
                    ),
                ),
            )
            // 28dp Borderless Circular Battery (270° arc) + Bottom 5-Dot Link Quality Ring + Wi-Fi icon
            Box(modifier = Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                Canvas(modifier = Modifier.fillMaxSize()) {
                    val stroke = 2.2.dp.toPx()
                    val inset = stroke / 2f + 1.dp.toPx()
                    val arcSize = Size(size.width - inset * 2, size.height - inset * 2)
                    val topLeft = Offset(inset, inset)

                    // Subtle shadow halo behind ring for contrast over bright wallpapers
                    drawCircle(
                        color = Color.Black.copy(alpha = 0.22f),
                        radius = size.minDimension / 2f,
                    )

                    // Background track (270° from 135° to 405°)
                    drawArc(
                        color = Color.White.copy(alpha = 0.24f),
                        startAngle = 135f,
                        sweepAngle = 270f,
                        useCenter = false,
                        topLeft = topLeft,
                        size = arcSize,
                        style = Stroke(width = stroke, cap = StrokeCap.Round),
                    )
                    // Battery level arc
                    val batteryColor = when {
                        stats.charging -> p.toneDone
                        stats.batteryPct < 20 -> p.toneBlocked
                        else -> Color.White.copy(alpha = 0.92f)
                    }
                    drawArc(
                        color = batteryColor,
                        startAngle = 135f,
                        sweepAngle = 270f * (stats.batteryPct.coerceIn(0, 100) / 100f),
                        useCenter = false,
                        topLeft = topLeft,
                        size = arcSize,
                        style = Stroke(width = stroke, cap = StrokeCap.Round),
                    )
                    // 5 radial quality dots inside the bottom 90° gap
                    val radius = (size.minDimension / 2f) - inset
                    val cx = size.width / 2f
                    val cy = size.height / 2f
                    for (i in 0 until 5) {
                        val deg = 122.0 - i * 16.0
                        val rad = deg * PI / 180.0
                        val dx = cx + (radius * cos(rad)).toFloat()
                        val dy = cy + (radius * sin(rad)).toFloat()
                        val lit = i < stats.linkQualityDots
                        val dotColor = when {
                            !lit -> Color.White.copy(alpha = 0.22f)
                            stats.linkQualityDots <= 2 -> p.toneBlocked
                            else -> Color.White
                        }
                        drawCircle(color = dotColor, radius = 1.4.dp.toPx(), center = Offset(dx, dy))
                    }
                }
                Icon(
                    imageVector = Icons.Rounded.Wifi,
                    contentDescription = stats.routeLabel,
                    tint = Color.White.copy(alpha = 0.94f),
                    modifier = Modifier.size(11.dp),
                )
            }
        }

        DropdownMenu(expanded = showPopover, onDismissRequest = { showPopover = false }) {
            DropdownMenuItem(
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("voxl · ${stats.routeLabel}", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                        Text("${stats.fps} fps · ${stats.mbps} Mbps · decode ${stats.decodeMs}ms · RTT ${stats.rttMs}ms", fontSize = 11.5.sp, color = p.inkMuted)
                        Text("Battery ${stats.batteryPct}%${if (stats.charging) " (charging)" else ""}", fontSize = 11.5.sp, color = p.toneDone)
                    }
                },
                onClick = { showPopover = false },
            )
        }
    }
}

private fun currentClock(): String = SimpleDateFormat("h:mm", Locale.US).format(Date())

// ---------------------------------------------------------------------------
// 4. Top Notification Banners: Drag Lock, Orange Mac Mic, Biometric Unlock
// ---------------------------------------------------------------------------

@Composable
fun DragLockBanner(
    onRelease: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = modifier
            .height(34.dp)
            .meniscusGlass(
                shape = RoundedCornerShape(999.dp),
                fill = p.keyPressedGlow.copy(alpha = 0.34f),
                borderColor = p.padDragLockOutline,
                elevation = 10.dp,
            )
            .clickable { onRelease() }
            .padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(Icons.Rounded.Lock, contentDescription = null, tint = Color.White, modifier = Modifier.size(14.dp))
        Text("Tap to let go", color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun MacMicPassthroughBanner(
    onTurnOff: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = modifier
            .height(34.dp)
            .meniscusGlass(
                shape = RoundedCornerShape(999.dp),
                fill = p.toneMicLive.copy(alpha = 0.92f),
                borderColor = Color.White.copy(alpha = 0.45f),
                elevation = 10.dp,
            )
            .clickable { onTurnOff() }
            .padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(Color.White))
        Text("Your Mac hears this phone", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        Text("· Turn off", color = Color.White.copy(alpha = 0.85f), fontSize = 12.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
fun MacIsListeningPromptCard(
    onUseOnce: () -> Unit,
    onAlways: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    Column(
        modifier = modifier
            .widthIn(max = 330.dp)
            .meniscusGlass(RoundedCornerShape(20.dp), borderColor = p.toneWorking.copy(alpha = 0.55f), elevation = 14.dp)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(Icons.Rounded.Mic, contentDescription = null, tint = p.toneMicLive, modifier = Modifier.size(18.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text("Your Mac is listening", color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                Text("Use this phone as Reflex Microphone?", color = p.inkMuted, fontSize = 11.5.sp)
            }
            Icon(Icons.Rounded.Close, contentDescription = "Dismiss", tint = p.inkMuted, modifier = Modifier.size(18.dp).clickable { onDismiss() })
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(999.dp))
                    .background(p.toneMicLive)
                    .clickable { onUseOnce() }
                    .padding(vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text("Use phone mic", color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
            }
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(p.ink.copy(alpha = 0.12f))
                    .clickable { onAlways() }
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text("Always", color = p.ink, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
fun BiometricUnlockCard(
    hostName: String,
    routeLabel: String,
    onUnlockBiometrics: () -> Unit,
    onTypePassword: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    Column(
        modifier = modifier
            .widthIn(max = 310.dp)
            .meniscusGlass(RoundedCornerShape(24.dp), elevation = 16.dp)
            .padding(18.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(Icons.Rounded.Lock, contentDescription = null, tint = p.ink, modifier = Modifier.size(22.dp))
        Text("Unlock your Mac", color = p.ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        Text("$hostName · Locked · $routeLabel", color = p.inkMuted, fontSize = 12.sp)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(999.dp))
                .background(p.commitPrimaryBg)
                .clickable { onUnlockBiometrics() }
                .padding(vertical = 11.dp),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.Fingerprint, contentDescription = null, tint = p.commitPrimaryInk, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(7.dp))
            Text("Continue with Biometrics", color = p.commitPrimaryInk, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
        }
        Text(
            "Type password",
            color = p.toneWorking,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.clickable { onTypePassword() }.padding(4.dp),
        )
    }
}

// ---------------------------------------------------------------------------
// 5. Dedicated Trackpad + 350ms Drag Lock + Machined Cover Scroll Wheel
// ---------------------------------------------------------------------------

@Composable
fun NimvoTrackpadDeck(
    dragLocked: Boolean,
    showCoverScrollWheel: Boolean,
    micPassthroughLive: Boolean,
    leftHanded: Boolean = false,
    onPointerEvent: (RemotePointerEvent) -> Unit,
    onDragLockChange: (Boolean) -> Unit,
    onOpenKeyboard: () -> Unit,
    onMicTap: () -> Unit,
    onToggleMacMic: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenAgentPeek: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()

    var touchPos by remember { mutableStateOf<Offset?>(null) }
    var scrollRippleY by remember { mutableFloatStateOf(-1f) }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .deckShellSurface(22.dp)
            .padding(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Trackpad (+ optional right-edge machined scroll wheel in Cover posture)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            // Main Trackpad Surface
            val padShape = RoundedCornerShape(16.dp)
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(padShape)
                    .background(p.padSurface)
                    .border(
                        width = if (dragLocked) 1.75.dp else 1.dp,
                        color = if (dragLocked) p.padDragLockOutline else p.deckKeywellRim,
                        shape = padShape,
                    )
                    .pointerInput(dragLocked) {
                        awaitEachGesture {
                            val down = awaitFirstDown()
                            val startPos = down.position
                            touchPos = startPos
                            var maxPointers = 1
                            var movedTotal = 0f
                            var engagedLockNow = false

                            val lockJob = scope.launch {
                                delay(350)
                                if (movedTotal < 16f && maxPointers == 1 && !dragLocked) {
                                    engagedLockNow = true
                                    view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                                    onDragLockChange(true)
                                    onPointerEvent(RemotePointerEvent.DragLockChanged(true))
                                }
                            }

                            var prevPos = startPos
                            var prevMultiY = startPos.y
                            var total3Dx = 0f
                            var total3Dy = 0f

                            while (true) {
                                val event = awaitPointerEvent()
                                val active = event.changes.filter { it.pressed }
                                if (active.size > maxPointers) maxPointers = active.size
                                if (active.isEmpty()) break

                                if (active.size == 1) {
                                    val pos = active.first().position
                                    val dx = pos.x - prevPos.x
                                    val dy = pos.y - prevPos.y
                                    movedTotal += hypot(dx.toDouble(), dy.toDouble()).toFloat()
                                    if (movedTotal > 16f) lockJob.cancel()
                                    touchPos = pos
                                    // S-curve velocity sensitivity (§5.3)
                                    val speed = hypot(dx.toDouble(), dy.toDouble()).toFloat()
                                    val gain = when {
                                        speed < 4f -> 0.65f
                                        speed > 24f -> 2.2f
                                        else -> 1.15f
                                    }
                                    onPointerEvent(
                                        RemotePointerEvent.MoveDelta(
                                            dx = (dx * gain) / size.width.coerceAtLeast(1),
                                            dy = (dy * gain) / size.height.coerceAtLeast(1),
                                        ),
                                    )
                                    prevPos = pos
                                } else if (active.size == 2) {
                                    lockJob.cancel()
                                    val avgY = active.map { it.position.y }.average().toFloat()
                                    val dy = avgY - prevMultiY
                                    prevMultiY = avgY
                                    movedTotal += abs(dy)
                                    onPointerEvent(RemotePointerEvent.Scroll(0f, dy / 100f))
                                } else if (active.size >= 3) {
                                    lockJob.cancel()
                                    val avgX = active.map { it.position.x }.average().toFloat()
                                    val avgY = active.map { it.position.y }.average().toFloat()
                                    total3Dx += avgX - prevPos.x
                                    total3Dy += avgY - prevMultiY
                                    prevPos = Offset(avgX, avgY)
                                    prevMultiY = avgY
                                }
                            }

                            lockJob.cancel()
                            touchPos = null

                            if (!engagedLockNow) {
                                when {
                                    maxPointers >= 3 && hypot(total3Dx.toDouble(), total3Dy.toDouble()) > 45.0 -> {
                                        val dir = if (abs(total3Dx) > abs(total3Dy)) {
                                            if (total3Dx > 0) "right" else "left"
                                        } else {
                                            if (total3Dy > 0) "down" else "up"
                                        }
                                        onPointerEvent(RemotePointerEvent.ThreeFingerSwipe(dir))
                                    }
                                    maxPointers == 2 && movedTotal < 20f -> {
                                        view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                        onPointerEvent(RemotePointerEvent.Click(secondary = true))
                                    }
                                    maxPointers == 1 && movedTotal < 16f -> {
                                        view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
                                        if (dragLocked) {
                                            onDragLockChange(false)
                                            onPointerEvent(RemotePointerEvent.DragLockChanged(false))
                                        } else {
                                            onPointerEvent(RemotePointerEvent.Click(secondary = false))
                                        }
                                    }
                                }
                            }
                        }
                    },
            ) {
                // Translucent blue 44dp finger contact halo (§2.1 pad.touchHalo)
                Canvas(modifier = Modifier.fillMaxSize()) {
                    touchPos?.let { pos ->
                        val r = 22.dp.toPx()
                        drawCircle(color = p.padTouchHalo, radius = r, center = pos)
                        drawCircle(color = p.padTouchHaloRim, radius = r, center = pos, style = Stroke(1.5.dp.toPx()))
                    }
                }

                // Subtle instructional hint in center
                Column(
                    modifier = Modifier.align(Alignment.Center),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = if (dragLocked) "🔒 Drag Locked · Slide to move · Tap to drop" else "↖ Trackpad · Tap to click · Hold 350ms to drag",
                        color = if (dragLocked) p.padDragLockOutline else p.inkDim,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }

                // Portrait bottom-corner thumb buttons (when not Cover dock)
                if (!showCoverScrollWheel) {
                    val kbdAlign = if (leftHanded) Alignment.BottomEnd else Alignment.BottomStart
                    val micAlign = if (leftHanded) Alignment.BottomStart else Alignment.BottomEnd

                    Box(
                        modifier = Modifier
                            .align(kbdAlign)
                            .padding(10.dp)
                            .size(44.dp)
                            .meniscusGlass(CircleShape, elevation = 8.dp)
                            .clickable { onOpenKeyboard() },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.Keyboard, contentDescription = "Keyboard", tint = p.ink, modifier = Modifier.size(20.dp))
                    }

                    Box(
                        modifier = Modifier
                            .align(micAlign)
                            .padding(10.dp)
                            .size(44.dp)
                            .meniscusGlass(
                                CircleShape,
                                fill = if (micPassthroughLive) p.toneMicLive else p.glassCapsule,
                                elevation = 8.dp,
                            )
                            .clickable { onMicTap() },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.Mic,
                            contentDescription = "Dictate",
                            tint = if (micPassthroughLive) Color.White else p.ink,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }

            // Machined Right-Edge Vertical Scroll Wheel (Cover Screen Posture §6.1)
            if (showCoverScrollWheel) {
                Box(
                    modifier = Modifier
                        .width(34.dp)
                        .fillMaxHeight()
                        .recessedKeywell(14.dp)
                        .pointerInput(Unit) {
                            detectVerticalDragGestures(
                                onDragEnd = { scrollRippleY = -1f },
                                onDragCancel = { scrollRippleY = -1f },
                            ) { change, dragAmount ->
                                scrollRippleY = change.position.y
                                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                                onPointerEvent(RemotePointerEvent.Scroll(0f, dragAmount / 60f))
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Canvas(modifier = Modifier.fillMaxSize().padding(vertical = 12.dp)) {
                        val grooves = 16
                        val step = size.height / grooves
                        for (i in 0..grooves) {
                            val y = i * step
                            val dist = if (scrollRippleY >= 0f) abs(y - scrollRippleY) else 999f
                            val lit = dist < 32f
                            drawLine(
                                color = if (lit) p.toneWorking else p.ink.copy(alpha = 0.22f),
                                start = Offset(size.width * 0.24f, y),
                                end = Offset(size.width * 0.76f, y),
                                strokeWidth = if (lit) 2.dp.toPx() else 1.2.dp.toPx(),
                                cap = StrokeCap.Round,
                            )
                        }
                    }
                    Text("↕", color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }

        // Cover Posture 3-Part Bottom Dock: Box centering keeps the 44dp Mic dead-center over the gesture bar
        if (showCoverScrollWheel) {
            Box(
                modifier = Modifier.fillMaxWidth().height(44.dp),
            ) {
                Row(
                    modifier = Modifier
                        .align(Alignment.CenterStart)
                        .height(40.dp)
                        .meniscusGlass(RoundedCornerShape(999.dp), elevation = 6.dp)
                        .padding(horizontal = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    HotbarIconButton(Icons.Rounded.Keyboard, "Keyboard", onClick = onOpenKeyboard)
                    HotbarIconButton(Icons.Rounded.Settings, "Settings", onClick = onOpenSettings)
                    Box(modifier = Modifier.clickable { onOpenAgentPeek() }.padding(horizontal = 4.dp)) {
                        AgentBead(status = "blocked", size = 8.dp)
                    }
                }

                // Center Big Blue (or Orange Mac Mic) Circular Mic (44dp) — geometrically dead-center
                Box(
                    modifier = Modifier
                        .align(Alignment.Center)
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(if (micPassthroughLive) p.toneMicLive else p.keyPressedGlow)
                        .border(1.dp, Color.White.copy(alpha = 0.35f), CircleShape)
                        .clickable { onMicTap() },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.Mic, contentDescription = "Mic", tint = Color.White, modifier = Modifier.size(22.dp))
                }

                Row(
                    modifier = Modifier
                        .align(Alignment.CenterEnd)
                        .height(40.dp)
                        .meniscusGlass(RoundedCornerShape(999.dp), elevation = 6.dp)
                        .padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    HotbarTextButton("↩") { onPointerEvent(RemotePointerEvent.Click(false)) }
                    HotbarTextButton("⌘") { onToggleMacMic() }
                }
            }
        }
    }
}
