package dev.reflex.phone.ui

import android.annotation.SuppressLint
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.DesktopMac
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.LaptopMac
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Pin
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.StopCircle
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Macs / Remote Desktops Screen — 100% Parity with `frontend/src/Desktops.tsx`:
 * - MacBook vs Mac mini detection icons
 * - Stream/Connect, Watch (read-only), Stop
 * - Mic status tags (`Mic · Reflex Microphone`, `Set up Reflex Microphone`)
 * - Missing permission buttons (`Open Screen Recording Settings` / `Open Accessibility Settings`)
 * - CUA supervised agent approval / takeover / resume / deny / stop cards
 * - Stream Quality settings card (`Sharp`/`Balanced`/`Low BW`/`Stock`, toggles, Advanced encoder controls)
 * - Preserved This Phone (Screen Share) card
 */
@Composable
fun DesktopsScreen(
    ws: WorkspaceSnapshot,
    host: NativeHostActions,
    bridge: ReflexCoreBridge,
) {
    val p = LocalMeniscus.current
    var advancedOpen by remember { mutableStateOf(false) }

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
                        text = "Make sure Reflex is running on your Mac over Tailscale, then tap refresh.",
                        color = p.inkMuted,
                        fontSize = 13.sp,
                    )
                }
            }
        } else {
            items(ws.desktops, key = { it.id }) { machine ->
                DesktopMachineCard(
                    machine = machine,
                    starting = machine.id in ws.startingDesktopIds || machine.phase == "starting",
                    bridge = bridge,
                )
            }
        }

        // Stream Quality Settings card (matching Desktops.tsx StreamQuality)
        ws.desktopQuality?.let { quality ->
            item(key = "stream-quality") {
                StreamQualityCard(
                    quality = quality,
                    advancedOpen = advancedOpen,
                    onToggleAdvanced = { advancedOpen = !advancedOpen },
                    onUpdate = { patch -> bridge.updateDesktopSettings(patch) },
                )
            }
        }

        // This Phone (Native Android Screen Share & Remote Control Card)
        item(key = "this-phone-card") {
            ThisPhoneShareCard(host = host)
        }
    }
}

@Composable
private fun DesktopMachineCard(
    machine: DesktopMachineModel,
    starting: Boolean,
    bridge: ReflexCoreBridge,
) {
    val p = LocalMeniscus.current
    val running = machine.phase == "running"
    val shape = RoundedCornerShape(16.dp)
    val isMini = remember(machine.name, machine.host, machine.model) {
        listOfNotNull(machine.name, machine.host, machine.model).joinToString(" ").lowercase().contains("mini")
    }
    val machineIcon = when {
        isMini -> Icons.Rounded.Dns
        machine.model?.lowercase()?.contains("book") == true || machine.name.lowercase().contains("book") -> Icons.Rounded.LaptopMac
        else -> Icons.Rounded.DesktopMac
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surfaceCard)
            .border(
                width = if (running) 1.25.dp else 0.75.dp,
                color = if (running) p.toneDone.copy(alpha = 0.55f) else p.line,
                shape = shape,
            )
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // Machine header
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(11.dp))
                    .background(if (machine.local) p.toneWorking.copy(alpha = 0.14f) else p.surfaceElevated),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = machineIcon,
                    contentDescription = null,
                    tint = if (running) p.toneDone else if (machine.local) p.toneWorking else p.ink,
                    modifier = Modifier.size(21.dp),
                )
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = machine.name,
                        color = p.ink,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (machine.local) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(p.toneWorking.copy(alpha = 0.16f))
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                        ) {
                            Text("This Mac", color = p.toneWorking, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                val subtitle = listOfNotNull(
                    if (machine.local) null else machine.host,
                    machine.model?.takeIf { it != "This Mac" },
                ).joinToString(" · ")
                if (subtitle.isNotBlank()) {
                    Text(subtitle, color = p.inkMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }

        // Status line + Mic status badge
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            val statusText = when {
                starting -> "Starting voxl…"
                running -> listOfNotNull(
                    "Streaming",
                    if (machine.viewers > 0) "${machine.viewers} viewer${if (machine.viewers == 1) "" else "s"}" else null,
                    if (machine.readOnly) "Watch" else null,
                ).joinToString(" · ")
                !machine.online -> "Offline"
                !machine.voxlInstalled -> "voxl not installed"
                else -> listOfNotNull(
                    "Ready",
                    machine.voxlVersion?.let { "voxl $it" },
                ).joinToString(" · ")
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                modifier = Modifier.weight(1f),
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

            if (!machine.micDevice.isNullOrBlank()) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.toneDone.copy(alpha = 0.14f))
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(Icons.Rounded.Mic, contentDescription = null, tint = p.toneDone, modifier = Modifier.size(12.dp))
                    Text("Mic · ${machine.micDevice}", color = p.toneDone, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                }
            } else if (machine.micMissingLoopback) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.surfaceElevated)
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                ) {
                    Text("Set up Reflex Microphone", color = p.inkMuted, fontSize = 10.5.sp, fontWeight = FontWeight.Medium)
                }
            }
        }

        // Error / Missing Permissions Banner + System Settings buttons
        val showErrorBox = (!machine.error.isNullOrBlank() && !running) ||
            (machine.accessibilityWarning && running) ||
            (!machine.voxlInstalled && !running)
        if (showErrorBox) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(p.toneDanger.copy(alpha = 0.10f))
                    .border(0.75.dp, p.toneDanger.copy(alpha = 0.35f), RoundedCornerShape(10.dp))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val msg = when {
                    machine.accessibilityWarning && running ->
                        "Accessibility permission is missing on ${machine.name} — video works, input is blocked."
                    !machine.error.isNullOrBlank() -> machine.error
                    else -> "Install voxl on ${if (machine.local) "this Mac" else machine.name} to stream."
                }
                Row(
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(Icons.Rounded.WarningAmber, contentDescription = null, tint = p.toneDanger, modifier = Modifier.size(16.dp))
                    Text(msg, color = p.ink, fontSize = 12.sp, lineHeight = 17.sp)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (machine.errorCode == "screen_recording_denied") {
                        PermissionShortcutPill("Open Screen Recording Settings") {
                            bridge.openDesktopPermissions(machine.id, "screen")
                        }
                    }
                    if (machine.errorCode == "accessibility_denied" || machine.accessibilityWarning) {
                        PermissionShortcutPill("Open Accessibility Settings") {
                            bridge.openDesktopPermissions(machine.id, "accessibility")
                        }
                    }
                }
            }
        }

        // CUA Supervised Agent Control Section (matching Desktops.tsx)
        machine.cua?.let { cua ->
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(p.toneBlocked.copy(alpha = 0.12f))
                    .border(0.75.dp, p.toneBlocked.copy(alpha = 0.4f), RoundedCornerShape(12.dp))
                    .padding(11.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = "${cua.controller} · ${if (cua.busy) "running" else cua.state} · ${cua.tool}",
                    color = p.ink,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                )
                if (cua.existingProfile) {
                    Text(
                        text = "Includes signed-in Chromium profile",
                        color = p.toneBlocked,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                Text(
                    text = "${if (cua.observe) "Screen reads only" else "Full desktop access"} · expires after 5 min idle",
                    color = p.inkMuted,
                    fontSize = 11.5.sp,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val primaryLabel = when (cua.state) {
                        "pending" -> when {
                            cua.observe -> "Allow viewing"
                            cua.existingProfile -> "Allow control + profile"
                            else -> "Allow control"
                        }
                        "active" -> "Take over"
                        else -> "Resume"
                    }
                    val primaryAction = when (cua.state) {
                        "pending" -> "approve"
                        "active" -> "pause"
                        else -> "resume"
                    }
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(36.dp)
                            .clip(RoundedCornerShape(9.dp))
                            .background(p.toneWorking)
                            .clickable {
                                if (cua.state == "active") {
                                    bridge.startAndConnectDesktop(machine.id, machine.name, readOnly = false, takeoverId = cua.id)
                                } else {
                                    bridge.controlDesktopCua(machine.id, cua.id, primaryAction)
                                }
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(primaryLabel, color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                    Box(
                        modifier = Modifier
                            .height(36.dp)
                            .clip(RoundedCornerShape(9.dp))
                            .background(p.surfaceElevated)
                            .border(0.75.dp, p.glassRim, RoundedCornerShape(9.dp))
                            .clickable { bridge.controlDesktopCua(machine.id, cua.id, "stop") }
                            .padding(horizontal = 14.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(if (cua.state == "pending") "Deny" else "Stop", color = p.ink, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }

        // Primary action row: Stream/Connect + Watch (or Stop when live)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val canConnect = machine.online && machine.voxlInstalled && !starting
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(40.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (canConnect) p.toneWorking else p.surfaceElevated)
                    .clickable(enabled = canConnect) {
                        bridge.startAndConnectDesktop(machine.id, machine.name, readOnly = running && machine.readOnly)
                    },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = when {
                        starting -> "Starting…"
                        running -> "Connect"
                        else -> "Stream"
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
            } else {
                Row(
                    modifier = Modifier
                        .height(40.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(p.surfaceElevated)
                        .border(0.75.dp, p.line, RoundedCornerShape(10.dp))
                        .clickable(enabled = canConnect) {
                            bridge.startAndConnectDesktop(machine.id, machine.name, readOnly = true)
                        }
                        .padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Icon(Icons.Rounded.Visibility, contentDescription = null, tint = if (canConnect) p.ink else p.inkDim, modifier = Modifier.size(15.dp))
                    Text("Watch", color = if (canConnect) p.ink else p.inkDim, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable
private fun PermissionShortcutPill(label: String, onClick: () -> Unit) {
    val p = LocalMeniscus.current
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(p.surfaceCard)
            .border(0.75.dp, p.line, RoundedCornerShape(8.dp))
            .clickable { onClick() }
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        Text(label, color = p.ink, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun StreamQualityCard(
    quality: DesktopQualitySettings,
    advancedOpen: Boolean,
    onToggleAdvanced: () -> Unit,
    onUpdate: (Map<String, Any>) -> Unit,
) {
    val p = LocalMeniscus.current
    val shape = RoundedCornerShape(16.dp)
    val profiles = listOf(
        "sharp" to "Sharp",
        "balanced" to "Balanced",
        "low-bandwidth" to "Low BW",
        "stock" to "Stock",
    )
    fun fmtMbps(kbps: Int): String = if (kbps % 1000 == 0) "${kbps / 1000}" else String.format("%.1f", kbps / 1000.0)
    val summary = "${quality.preset} · CRF ${quality.crf} (still ${quality.paintoverCrf}) · ${fmtMbps(quality.minKbps)}–${fmtMbps(quality.maxKbps)} Mbps · ${quality.framerate} fps"

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text("Stream Quality", color = p.inkMuted, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Text(
                text = if (quality.profile == "custom") "Custom" else quality.profile,
                color = p.inkDim,
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
            )
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(p.surfaceCard)
                .border(0.75.dp, p.line, shape),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(p.surfaceElevated)
                        .padding(3.dp),
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    profiles.forEach { (id, lbl) ->
                        val active = quality.profile == id
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(7.dp))
                                .background(if (active) p.surfaceCard else Color.Transparent)
                                .clickable { onUpdate(mapOf("profile" to id)) }
                                .padding(vertical = 7.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(lbl, color = if (active) p.ink else p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                        }
                    }
                }
                Text(summary, color = p.inkMuted, fontSize = 11.5.sp, fontFamily = FontFamily.Monospace)
            }

            HorizontalDivider(thickness = 0.75.dp, color = p.hair)
            QualityToggleRow(
                title = "Live Stats HUD",
                subtitle = "Show fps, Mbps, decode/server ms & codec on streams.",
                active = quality.showStats,
                onClick = { onUpdate(mapOf("showStats" to !quality.showStats)) },
            )
            HorizontalDivider(thickness = 0.75.dp, color = p.hair)
            QualityToggleRow(
                title = "System Audio",
                subtitle = "Stream desktop audio (Opus ${(quality.audioBitrate / 1000).coerceAtLeast(64)} kbps).",
                active = quality.audioEnabled,
                onClick = { onUpdate(mapOf("audioEnabled" to !quality.audioEnabled)) },
            )
            if (quality.audioEnabled) {
                HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                QualityCycleRow(
                    title = "Audio Buffer",
                    subtitle = "Smooths video bursts & Tailscale jitter.",
                    currentLabel = when (quality.audioBuffer) {
                        "low" -> "Low (50ms)"
                        "smooth" -> "Smooth"
                        else -> "Adaptive"
                    },
                    onClick = {
                        val next = when (quality.audioBuffer) {
                            "adaptive" -> "low"
                            "low" -> "smooth"
                            else -> "adaptive"
                        }
                        onUpdate(mapOf("audioBuffer" to next))
                    },
                )
            }
            HorizontalDivider(thickness = 0.75.dp, color = p.hair)
            QualityToggleRow(
                title = "Match Viewer Resolution",
                subtitle = "Use the closest available display mode. Portrait requires a portrait mode on the Mac.",
                active = quality.enableResize,
                onClick = { onUpdate(mapOf("enableResize" to !quality.enableResize)) },
            )
            HorizontalDivider(thickness = 0.75.dp, color = p.hair)
            QualityCycleRow(
                title = "Clipboard Sync",
                subtitle = "Direction for copy/paste sync with Mac.",
                currentLabel = when (quality.enableClipboard) {
                    "true" -> "Two-way"
                    "in" -> "To Mac"
                    "out" -> "From Mac"
                    else -> "Off"
                },
                onClick = {
                    val next = when (quality.enableClipboard) {
                        "true" -> "in"
                        "in" -> "out"
                        "out" -> "false"
                        else -> "true"
                    }
                    onUpdate(mapOf("enableClipboard" to next))
                },
            )
            HorizontalDivider(thickness = 0.75.dp, color = p.hair)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onToggleAdvanced() }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("Advanced Encoder & Capture Settings", color = p.inkMuted, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                Icon(
                    imageVector = if (advancedOpen) Icons.Rounded.KeyboardArrowUp else Icons.Rounded.KeyboardArrowDown,
                    contentDescription = null,
                    tint = p.inkMuted,
                    modifier = Modifier.size(18.dp),
                )
            }
            AnimatedVisibility(visible = advancedOpen) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(p.surface2)
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    QualityCycleRow(
                        title = "Framerate Cap",
                        subtitle = "Maximum capture FPS.",
                        currentLabel = "${quality.framerate} fps",
                        onClick = {
                            val opts = listOf(15, 24, 30, 45, 60, 90, 120)
                            val next = opts[(opts.indexOf(quality.framerate) + 1) % opts.size]
                            onUpdate(mapOf("framerate" to next))
                        },
                        padded = false,
                    )
                    QualityToggleRow(
                        title = "Host Cursor in Video",
                        subtitle = "Include macOS hardware cursor in stream.",
                        active = quality.showCursor,
                        onClick = { onUpdate(mapOf("showCursor" to !quality.showCursor)) },
                        padded = false,
                    )
                    QualityToggleRow(
                        title = "Adaptive Threads",
                        subtitle = "Automatically adjust encoder threads.",
                        active = quality.adaptiveThreads,
                        onClick = { onUpdate(mapOf("adaptiveThreads" to !quality.adaptiveThreads)) },
                        padded = false,
                    )
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(p.surfaceElevated)
                            .border(0.75.dp, p.line, RoundedCornerShape(8.dp))
                            .clickable { onUpdate(mapOf("profile" to "sharp")) }
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                    ) {
                        Text("Reset to Sharp", color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}

@Composable
private fun QualityToggleRow(
    title: String,
    subtitle: String,
    active: Boolean,
    onClick: () -> Unit,
    padded: Boolean = true,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onClick() }
            .padding(horizontal = if (padded) 14.dp else 0.dp, vertical = if (padded) 11.dp else 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = p.inkMuted, fontSize = 11.5.sp)
        }
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .background(if (active) p.toneWorking else p.surfaceElevated)
                .padding(horizontal = 12.dp, vertical = 6.dp),
        ) {
            Text(if (active) "On" else "Off", color = if (active) Color.White else p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun QualityCycleRow(
    title: String,
    subtitle: String,
    currentLabel: String,
    onClick: () -> Unit,
    padded: Boolean = true,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onClick() }
            .padding(horizontal = if (padded) 14.dp else 0.dp, vertical = if (padded) 11.dp else 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = p.ink, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = p.inkMuted, fontSize = 11.5.sp)
        }
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .background(p.surfaceElevated)
                .border(0.75.dp, p.line, RoundedCornerShape(8.dp))
                .padding(horizontal = 11.dp, vertical = 6.dp),
        ) {
            Text(currentLabel, color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        }
    }
}

@Composable
private fun ThisPhoneShareCard(host: NativeHostActions) {
    val p = LocalMeniscus.current
    val shape = RoundedCornerShape(16.dp)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surfaceCard)
            .border(
                width = if (host.isSharing) 1.25.dp else 0.75.dp,
                color = if (host.isSharing) p.toneDone.copy(alpha = 0.55f) else p.line,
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
                        .border(0.75.dp, p.line, RoundedCornerShape(10.dp))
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

// ---------------------------------------------------------------------------
// Fixed EmbeddedDesktopViewer — ZERO Recomposition Reload, Cookie Flush,
// Canvas Auto-Fallback (?present=canvas), Defensive No-Fake-Chrome CSS,
// Error Banner, Single Auto-Dimming Top-Left Pill (ZERO Top-Right Collision!)
// ---------------------------------------------------------------------------

internal fun appendDesktopQueryParam(baseUrl: String, key: String, value: String): String {
    if (baseUrl.isBlank()) return baseUrl
    val hashIdx = baseUrl.indexOf('#')
    val beforeHash = if (hashIdx >= 0) baseUrl.substring(0, hashIdx) else baseUrl
    val fragment = if (hashIdx >= 0) baseUrl.substring(hashIdx) else ""
    val qIdx = beforeHash.indexOf('?')
    val pathPart = if (qIdx >= 0) beforeHash.substring(0, qIdx) else beforeHash
    val existingQuery = if (qIdx >= 0) beforeHash.substring(qIdx + 1) else ""
    val pairs = existingQuery
        .split('&')
        .filter { it.isNotBlank() }
        .filterNot { it.substringBefore('=') == key }
        .toMutableList()
    pairs.add("$key=$value")
    return "$pathPart?${pairs.joinToString("&")}$fragment"
}

private fun Modifier.streamControlSurface() = clip(CircleShape)
    .background(Color(0xD9222328))
    .border(1.dp, Color.White.copy(alpha = 0.14f), CircleShape)

private const val DEFENSIVE_HIDE_FAKE_CHROME_JS = """
(() => {
  if (document.getElementById('rx-android-clean-style')) return;
  const st = document.createElement('style');
  st.id = 'rx-android-clean-style';
  st.textContent = '#rx-edge-mag, #rx-status-hud, #rx-scroll-wheel { display: none !important; visibility: hidden !important; pointer-events: none !important; }';
  (document.head || document.documentElement).appendChild(st);

  // Older Mac viewers can refocus the hidden input on a delayed I-beam update.
  const syncKeyboard = () => {
    if (!document.body.classList.contains('reflex-keydeck-open')) return;
    const input = document.getElementById('kbd');
    if (!input) return;
    if (document.activeElement === input) input.blur();
    input.setAttribute('inputmode', 'none');
    input.readOnly = true;
    input.disabled = true;
  };
  new MutationObserver(syncKeyboard).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('focus', e => {
    if (e.target.id === 'kbd') syncKeyboard();
  }, true);
  syncKeyboard();
})();
"""

private const val DETECT_BLACK_VIDEO_JS = """
(() => {
  const v = document.querySelector('video');
  const c = document.querySelector('canvas');
  if (!v) return 'no-video';
  const cVisible = c && c.offsetWidth > 20 && c.offsetHeight > 20;
  if (cVisible) return 'canvas-active';
  if (v.srcObject && v.videoWidth === 0) return 'black-video';
  return 'ok';
})();
"""

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun EmbeddedDesktopViewer(
    window: android.view.Window,
    url: String,
    machineName: String,
    machineId: String?,
    chromeClientFactory: () -> WebChromeClient,
    onBack: () -> Unit,
    onStop: (String) -> Unit,
) {
    val p = LocalMeniscus.current
    var immersive by remember(url) { mutableStateOf(true) }
    if (immersive) {
        androidx.compose.runtime.DisposableEffect(window) {
            val controller = window.insetsController ?: return@DisposableEffect onDispose {}
            val behavior = controller.systemBarsBehavior
            val bars = android.view.WindowInsets.Type.systemBars()
            controller.systemBarsBehavior = android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(bars)
            onDispose {
                controller.systemBarsBehavior = behavior
                controller.show(bars)
            }
        }
    }
    androidx.activity.compose.BackHandler(enabled = immersive) { immersive = false }
    var useCanvasMode by remember(url) { mutableStateOf(false) }
    var reloadNonce by remember { mutableIntStateOf(0) }
    var loadedKey by remember { mutableStateOf("") }
    var isLoading by remember { mutableStateOf(true) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var showMenu by remember { mutableStateOf(false) }
    var pillExpanded by remember { mutableStateOf(true) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }

    val targetUrl = remember(url, useCanvasMode) {
        if (useCanvasMode) appendDesktopQueryParam(url, "present", "canvas") else url
    }
    val desiredKey = "$targetUrl#$reloadNonce"

    // Auto-dim top-left pill after 4s of inactivity so it never crowds the desktop
    LaunchedEffect(pillExpanded, showMenu) {
        if (pillExpanded && !showMenu) {
            delay(4_000)
            pillExpanded = false
        }
    }

    // Automatic fallback to ?present=canvas if MediaStreamTrackGenerator renders 0 video frames
    LaunchedEffect(loadedKey, isLoading, useCanvasMode) {
        if (isLoading || useCanvasMode || errorMessage != null) return@LaunchedEffect
        delay(3_200)
        webViewRef?.evaluateJavascript(DETECT_BLACK_VIDEO_JS) { raw ->
            val result = raw?.trim()?.trim('"')
            if (result == "black-video") {
                useCanvasMode = true
            }
        }
    }

    var interacting by remember { mutableStateOf(false) }
    var idleJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    val interactionScope = androidx.compose.runtime.rememberCoroutineScope()
    val pillAlpha by animateFloatAsState(
        targetValue = if (pillExpanded || showMenu || errorMessage != null) 1f else if (interacting) 0.18f else 0.56f,
        label = "desktopPillAlpha",
    )

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        AndroidView(
            factory = { ctx ->
                WebView(ctx).apply {
                    // CRITICAL: Explicit MATCH_PARENT tells Compose AndroidViewHolder to measure
                    // WebView with MeasureSpec.EXACTLY so CSS 100vh / height:100% <video> & <canvas>
                    // never collapse to 0px height!
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    webViewRef = this
                    setOnTouchListener { _, event ->
                        interacting = true
                        idleJob?.cancel()
                        if (event.actionMasked == android.view.MotionEvent.ACTION_UP ||
                            event.actionMasked == android.view.MotionEvent.ACTION_CANCEL) {
                            idleJob = interactionScope.launch { delay(950); interacting = false }
                        }
                        false
                    }
                    setBackgroundColor(android.graphics.Color.BLACK)
                    with(settings) {
                        userAgentString += " ReflexAndroid"
                        javaScriptEnabled = true
                        domStorageEnabled = true
                        useWideViewPort = true
                        loadWithOverviewMode = true
                        allowFileAccess = false
                        allowContentAccess = false
                        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                        mediaPlaybackRequiresUserGesture = false
                    }
                    val cm = CookieManager.getInstance()
                    cm.setAcceptCookie(true)
                    cm.setAcceptThirdPartyCookies(this, true)
                    cm.flush()

                    webViewClient = object : WebViewClient() {
                        override fun onPageStarted(view: WebView, pageUrl: String?, favicon: android.graphics.Bitmap?) {
                            isLoading = true
                            errorMessage = null
                        }

                        override fun onPageFinished(view: WebView, pageUrl: String?) {
                            isLoading = false
                            CookieManager.getInstance().flush()
                            view.evaluateJavascript(DEFENSIVE_HIDE_FAKE_CHROME_JS, null)
                        }

                        override fun onReceivedError(
                            view: WebView,
                            request: WebResourceRequest,
                            error: WebResourceError,
                        ) {
                            if (request.isForMainFrame) {
                                isLoading = false
                                errorMessage = error.description?.toString()?.ifBlank { "Unable to connect to desktop stream" }
                                    ?: "Unable to connect to desktop stream"
                            }
                        }

                        override fun onReceivedHttpError(
                            view: WebView,
                            request: WebResourceRequest,
                            errorResponse: WebResourceResponse,
                        ) {
                            if (request.isForMainFrame && errorResponse.statusCode >= 400) {
                                isLoading = false
                                errorMessage = "Desktop stream returned HTTP ${errorResponse.statusCode}"
                            }
                        }
                    }
                    webChromeClient = chromeClientFactory()
                    if (targetUrl.isNotBlank()) {
                        loadedKey = desiredKey
                        loadUrl(targetUrl)
                    }
                }
            },
            update = { view ->
                webViewRef = view
                // NEVER reload on Compose recomposition — ONLY load when desiredKey actually changes!
                if (desiredKey != loadedKey && targetUrl.isNotBlank()) {
                    loadedKey = desiredKey
                    CookieManager.getInstance().flush()
                    view.loadUrl(targetUrl)
                }
            },
            onRelease = { view ->
                if (webViewRef === view) webViewRef = null
                view.stopLoading()
                view.loadUrl("about:blank")
                view.destroy()
            },
            modifier = Modifier.fillMaxSize(),
        )

        // Subtle loading indicator while desktop stream initializes
        if (isLoading && errorMessage == null) {
            Row(
                modifier = Modifier
                    .align(Alignment.Center)
                    .streamControlSurface()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                CircularProgressIndicator(color = p.toneWorking, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                Text(
                    text = "Connecting to $machineName…",
                    color = Color.White,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        // Error overlay with Retry & Canvas mode buttons (never a silent black void!)
        errorMessage?.let { err ->
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(horizontal = 24.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(Color(0xE6151720))
                    .border(1.dp, p.toneDanger.copy(alpha = 0.5f), RoundedCornerShape(20.dp))
                    .padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(Icons.Rounded.WarningAmber, contentDescription = null, tint = p.toneDanger, modifier = Modifier.size(30.dp))
                Text("Desktop stream unavailable", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Text(err, color = Color.White.copy(alpha = 0.72f), fontSize = 13.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.toneWorking)
                            .clickable {
                                errorMessage = null
                                reloadNonce++
                            }
                            .padding(horizontal = 16.dp, vertical = 9.dp),
                    ) {
                        Text("Retry", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(Color.White.copy(alpha = 0.12f))
                            .clickable {
                                errorMessage = null
                                useCanvasMode = !useCanvasMode
                            }
                            .padding(horizontal = 14.dp, vertical = 9.dp),
                    ) {
                        Text(
                            text = if (useCanvasMode) "Standard mode" else "Canvas mode",
                            color = Color.White,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }

        // Single sleek auto-dimming Top-Left pill (`← <machineName> ⋮`) — ZERO top-right HUD collision!
        Box(
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(12.dp)
                .graphicsLayer { alpha = pillAlpha },
        ) {
            Row(
                modifier = Modifier
                    .streamControlSurface()
                    .padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .clickable { if (immersive) immersive = false else onBack() }
                        .padding(horizontal = 4.dp, vertical = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                        contentDescription = if (immersive) "Exit fullscreen" else "Exit desktop view",
                        tint = Color.White,
                        modifier = Modifier.size(16.dp),
                    )
                    Text(
                        text = machineName,
                        color = Color.White,
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .clip(CircleShape)
                        .clickable {
                            pillExpanded = true
                            showMenu = true
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Rounded.MoreVert,
                        contentDescription = "Stream controls",
                        tint = Color.White.copy(alpha = 0.9f),
                        modifier = Modifier.size(16.dp),
                    )
                }
            }

            DropdownMenu(
                expanded = showMenu,
                onDismissRequest = { showMenu = false },
            ) {
                DropdownMenuItem(
                    text = { Text(if (immersive) "Exit fullscreen" else "Fullscreen") },
                    onClick = {
                        showMenu = false
                        immersive = !immersive
                    },
                )
                DropdownMenuItem(
                    text = { Text(if (useCanvasMode) "✓ Canvas mode (compatible)" else "Canvas mode (compatible)") },
                    onClick = {
                        showMenu = false
                        useCanvasMode = !useCanvasMode
                    },
                )
                DropdownMenuItem(
                    text = { Text("Reload stream") },
                    onClick = {
                        showMenu = false
                        reloadNonce++
                    },
                )
                if (!machineId.isNullOrBlank()) {
                    HorizontalDivider(thickness = 0.5.dp, color = p.hair)
                    DropdownMenuItem(
                        text = { Text("Stop stream", color = p.toneDanger, fontWeight = FontWeight.SemiBold) },
                        onClick = {
                            showMenu = false
                            onStop(machineId)
                        },
                    )
                }
            }
        }
    }
}
