package dev.reflex.phone.ui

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.AccessibilityNew
import androidx.compose.material.icons.rounded.DesktopMac
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Web
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

// ---------------------------------------------------------------------------
// 4. PROFILES SCREEN (1:1 Parity with `frontend/src/Profiles.tsx`)
// ---------------------------------------------------------------------------

@Composable
fun ProfilesScreen(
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
                        .border(0.75.dp, p.line, RoundedCornerShape(999.dp))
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
                    text = "Couldn't refresh profiles. Check your connection and try again.",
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
                        .border(0.75.dp, p.line, shape)
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text("No profiles found", color = p.ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        text = "No Claude, Codex, or Antigravity profiles on this machine yet.",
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
    val grouped = remember(profile.windows) { groupProfileLimits(profile.windows) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surfaceCard)
            .border(0.75.dp, p.line, shape)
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
                        text = profileText(profile.name, p.isDark),
                        color = p.ink,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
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
                    .border(0.75.dp, p.line, RoundedCornerShape(999.dp))
                    .clickable { onStartSession() }
                    .padding(horizontal = 11.dp, vertical = 6.dp),
            ) {
                Text("New", color = p.toneWorking, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        if (!profile.refreshOwner.isNullOrBlank()) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(Icons.Rounded.DesktopMac, contentDescription = null, tint = p.inkMuted, modifier = Modifier.size(14.dp))
                Text(
                    text = "Refresh owner · ${profile.refreshOwner}",
                    color = p.inkMuted,
                    fontSize = 11.5.sp,
                )
            }
        }

        if (grouped.isEmpty()) {
            Text("Usage unavailable", color = p.inkDim, fontSize = 12.sp)
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                grouped.forEach { grp ->
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = grp.group,
                            color = p.ink,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        grp.entries.forEach { (span, w) ->
                            val pct = w.percent.coerceIn(0, 100)
                            val barColor = when {
                                pct >= 90 -> p.toneDanger
                                pct >= 70 -> p.toneBlocked
                                else -> p.toneWorking
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        text = span.ifBlank { w.label.ifBlank { "Quota" } },
                                        color = p.inkMuted,
                                        fontSize = 11.5.sp,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier.widthIn(min = 38.dp),
                                    )
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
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
                                    Text(
                                        text = "$pct% used",
                                        color = p.ink,
                                        fontSize = 11.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        fontFamily = FontFamily.Monospace,
                                    )
                                }
                                if (w.resetsAtMs != null && pct > 0) {
                                    Text(
                                        text = "Resets ${formatShortTimestamp(w.resetsAtMs)}",
                                        color = p.inkDim,
                                        fontSize = 10.5.sp,
                                    )
                                }
                            }
                        }
                    }
                }
                if (profile.usageStale && profile.usageAtMs != null) {
                    Text(
                        text = "Refresh failed · Last known ${formatShortTimestamp(profile.usageAtMs)}",
                        color = p.toneBlocked,
                        fontSize = 11.5.sp,
                    )
                }
            }
        }

        if (profile.currentMachines.isNotEmpty() || profile.behindMachines.isNotEmpty()) {
            val syncScroll = rememberScrollState()
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalFadeEdges(syncScroll, edgeWidth = 22.dp)
                    .horizontalScroll(syncScroll),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                profile.currentMachines.forEach { m ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(p.toneDone.copy(alpha = 0.14f))
                            .padding(horizontal = 8.dp, vertical = 3.dp),
                    ) {
                        Text("✓ $m", color = p.toneDone, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                    }
                }
                profile.behindMachines.forEach { m ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(p.toneBlocked.copy(alpha = 0.16f))
                            .padding(horizontal = 8.dp, vertical = 3.dp),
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
// 5. SETTINGS SCREEN (1:1 Parity with `frontend/src/Settings.tsx`)
// ---------------------------------------------------------------------------

@Composable
fun SettingsScreen(
    ws: WorkspaceSnapshot,
    host: NativeHostActions,
    onUpdatePrefs: (ReflexAppPreferences) -> Unit,
) {
    val p = LocalMeniscus.current
    val prefs = host.appPrefs
    val cardShape = RoundedCornerShape(16.dp)

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "settings-header") {
            Text("Settings", color = p.ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        }

        // Section 1: Ask
        item(key = "ask-section") {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SettingsSectionLabel("Ask")
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(cardShape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.line, cardShape),
                ) {
                    SettingsToggleRow(
                        title = "Use images for routing",
                        subtitle = if (ws.decisionImagesAvailable) {
                            "Send up to four previews to the decision model while typing on this device."
                        } else {
                            "Text only. Check the decision model and routing settings on your Mac."
                        },
                        checked = prefs.useImagesForRouting && ws.decisionImagesAvailable,
                        enabled = ws.decisionImagesAvailable,
                        onCheckedChange = { onUpdatePrefs(prefs.copy(useImagesForRouting = it)) },
                    )
                }
            }
        }

        // Section 2: Appearance
        item(key = "appearance") {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SettingsSectionLabel("Appearance")
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(cardShape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.line, cardShape)
                        .padding(14.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(p.surfaceElevated)
                            .padding(3.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        listOf(
                            "system" to "System",
                            "light" to "Light",
                            "dark" to "Dark",
                        ).forEach { (key, label) ->
                            val active = prefs.appearance == key
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(if (active) p.surfaceCard else Color.Transparent)
                                    .clickable { onUpdatePrefs(prefs.copy(appearance = key)) }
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
        }

        // Section 3: Terminal Theme (All 8 themes + Auto swatch grid!)
        item(key = "terminal-themes") {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SettingsSectionLabel("Terminal Theme")
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(cardShape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.line, cardShape)
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val allNames = TerminalThemes.allOptionNames
                    allNames.chunked(3).forEach { rowNames ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            rowNames.forEach { name ->
                                val resolved = TerminalThemes.resolve(name, p.isDark)
                                val selected = prefs.terminalTheme.equals(name, ignoreCase = true)
                                Column(
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(80.dp)
                                        .clip(RoundedCornerShape(11.dp))
                                        .background(if (selected) p.toneWorking.copy(alpha = 0.14f) else p.surfaceElevated)
                                        .border(
                                            width = if (selected) 1.5.dp else 0.75.dp,
                                            color = if (selected) p.toneWorking else p.line,
                                            shape = RoundedCornerShape(11.dp),
                                        )
                                        .clickable { onUpdatePrefs(prefs.copy(terminalTheme = name)) }
                                        .padding(horizontal = 6.dp, vertical = 7.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .height(30.dp)
                                            .clip(RoundedCornerShape(7.dp))
                                            .background(resolved.background)
                                            .border(0.5.dp, p.line, RoundedCornerShape(7.dp)),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(
                                            text = "Aa",
                                            color = resolved.swatchAccent,
                                            fontSize = 13.5.sp,
                                            fontWeight = FontWeight.Bold,
                                            fontFamily = FontFamily.Monospace,
                                        )
                                    }
                                    Text(
                                        text = name,
                                        color = if (selected) p.toneWorking else p.ink,
                                        fontSize = 10.sp,
                                        lineHeight = 12.sp,
                                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        textAlign = TextAlign.Center,
                                    )
                                }
                            }
                            repeat(3 - rowNames.size) {
                                Spacer(Modifier.weight(1f))
                            }
                        }
                    }
                }
            }
        }

        // Section 4: Mobile Terminal & Code Keyboard (exact parity with Settings.tsx PreferencesList)
        item(key = "terminal-keyboard-prefs") {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SettingsSectionLabel("Mobile Terminal & Code Keyboard")
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(cardShape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.line, cardShape),
                ) {
                    // Terminal font size - / +
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Terminal font size", color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text("Pinch to zoom inside any terminal.", color = p.inkMuted, fontSize = 12.sp)
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(p.surfaceElevated)
                                    .border(0.75.dp, p.line, RoundedCornerShape(8.dp))
                                    .clickable {
                                        val next = (prefs.terminalFontSize - 1f).coerceIn(8.5f, 22f)
                                        onUpdatePrefs(prefs.copy(terminalFontSize = next))
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                Text("−", color = p.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                            }
                            Text(
                                text = "${prefs.terminalFontSize.roundToInt()}px",
                                color = p.ink,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                fontFamily = FontFamily.Monospace,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.widthIn(min = 38.dp),
                            )
                            Box(
                                modifier = Modifier
                                    .size(32.dp)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(p.surfaceElevated)
                                    .border(0.75.dp, p.line, RoundedCornerShape(8.dp))
                                    .clickable {
                                        val next = (prefs.terminalFontSize + 1f).coerceIn(8.5f, 22f)
                                        onUpdatePrefs(prefs.copy(terminalFontSize = next))
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                Text("+", color = p.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }

                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)

                    // Scale Mac-sized terminal (On / Pan 1:1)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onUpdatePrefs(prefs.copy(scaleObserver = !prefs.scaleObserver)) }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Scale Mac-sized terminal", color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text("Fit a wider Mac window cleanly without taking its size.", color = p.inkMuted, fontSize = 12.sp)
                        }
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .background(if (prefs.scaleObserver) p.toneWorking else p.surfaceElevated)
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Text(
                                text = if (prefs.scaleObserver) "On" else "Pan 1:1",
                                color = if (prefs.scaleObserver) Color.White else p.ink,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }

                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)

                    // Keyboard height S / M / L
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Keyboard height", color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text("Size of keys in Code Keys.", color = p.inkMuted, fontSize = 12.sp)
                        }
                        Row(
                            modifier = Modifier
                                .width(132.dp)
                                .clip(RoundedCornerShape(9.dp))
                                .background(p.surfaceElevated)
                                .padding(3.dp),
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            listOf("compact" to "S", "normal" to "M", "tall" to "L").forEach { (key, lbl) ->
                                val active = prefs.keyboardScale == key
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(if (active) p.surfaceCard else Color.Transparent)
                                        .clickable { onUpdatePrefs(prefs.copy(keyboardScale = key)) }
                                        .padding(vertical = 6.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(lbl, color = if (active) p.ink else p.inkMuted, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }

                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    SettingsToggleRow(
                        title = "Key callout popup",
                        subtitle = "Show a magnified key on holds and swipes.",
                        checked = prefs.keyCalloutPopup,
                        onCheckedChange = { onUpdatePrefs(prefs.copy(keyCalloutPopup = it)) },
                    )
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    SettingsToggleRow(
                        title = "Haptic feedback",
                        subtitle = "Subtle vibration on key taps.",
                        checked = prefs.haptics,
                        onCheckedChange = { onUpdatePrefs(prefs.copy(haptics = it)) },
                    )
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    SettingsToggleRow(
                        title = "Key repeat",
                        subtitle = "Hold a key or arrow to repeat.",
                        checked = prefs.keyRepeat,
                        onCheckedChange = { onUpdatePrefs(prefs.copy(keyRepeat = it)) },
                    )
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    SettingsToggleRow(
                        title = "Corner flick hints",
                        subtitle = "Show subtle secondary symbol labels on key corners.",
                        checked = prefs.cornerFlicks,
                        onCheckedChange = { onUpdatePrefs(prefs.copy(cornerFlicks = it)) },
                    )
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    SettingsToggleRow(
                        title = "Clamshell uppercase keycaps",
                        subtitle = "Match MacBook hardware keycaps on foldables & landscape.",
                        checked = prefs.hardwareUppercase,
                        onCheckedChange = { onUpdatePrefs(prefs.copy(hardwareUppercase = it)) },
                    )
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    SettingsToggleRow(
                        title = "Optimistic typing",
                        subtitle = "Instant local Rust cell-grid echo on remote/mobile links.",
                        checked = prefs.optimisticEcho,
                        onCheckedChange = { onUpdatePrefs(prefs.copy(optimisticEcho = it)) },
                    )
                }
            }
        }

        // Section 5: Connection & Phone
        item(key = "connection-phone") {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SettingsSectionLabel("Connection & Phone")
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(cardShape)
                        .background(p.surfaceCard)
                        .border(0.75.dp, p.line, cardShape),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            AgentBead(status = if (ws.connected) "done" else "idle", size = 8.dp)
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Paired Mac", color = p.ink, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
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

                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    SettingsToggleRow(
                        title = "Notifications",
                        subtitle = "Agent prompts, new feed posts and replies on this device.",
                        checked = host.alertsEnabled,
                        onCheckedChange = { host.onToggleAlerts() },
                    )
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { host.onOpenAccessibilitySettings() }
                            .padding(horizontal = 14.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(
                            Icons.Rounded.AccessibilityNew,
                            contentDescription = null,
                            tint = if (host.accessibilityReady) p.toneDone else p.inkMuted,
                            modifier = Modifier.size(19.dp),
                        )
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
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { host.onSwitchToLegacyWebView() }
                            .padding(horizontal = 14.dp, vertical = 13.dp),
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
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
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
                    HorizontalDivider(thickness = 0.75.dp, color = p.hair)
                    // Sign Out danger row (matching Settings.tsx signout-row)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Sign out this device", color = p.ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text("Clears local session cookie and lets you pair again with a fresh QR code.", color = p.inkMuted, fontSize = 12.sp)
                        }
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(9.dp))
                                .background(p.toneDanger.copy(alpha = 0.16f))
                                .border(0.75.dp, p.toneDanger.copy(alpha = 0.45f), RoundedCornerShape(9.dp))
                                .clickable { host.onSignOut() }
                                .padding(horizontal = 11.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.Logout, contentDescription = null, tint = p.toneDanger, modifier = Modifier.size(15.dp))
                            Text("Sign Out", color = p.toneDanger, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsSectionLabel(title: String) {
    val p = LocalMeniscus.current
    Text(
        text = title,
        color = p.inkMuted,
        fontSize = 12.5.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(horizontal = 4.dp),
    )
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
            .border(0.75.dp, p.line, RoundedCornerShape(10.dp))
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
    enabled: Boolean = true,
) {
    val p = LocalMeniscus.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled) { onCheckedChange(!checked) }
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = if (enabled) p.ink else p.inkDim, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = p.inkMuted, fontSize = 12.sp)
        }
        Switch(
            checked = checked,
            enabled = enabled,
            onCheckedChange = onCheckedChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Color.White,
                checkedTrackColor = p.toneWorking,
            ),
        )
    }
}
