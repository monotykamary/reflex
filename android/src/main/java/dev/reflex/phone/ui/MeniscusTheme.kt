package dev.reflex.phone.ui

import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext

/**
 * Meniscus x Nimvo Design Tokens matching web/styles.css (exact Light & Dark neutral surfaces
 * and semantic tones) & macOS Design.swift.
 */
@Immutable
data class MeniscusPalette(
    val isDark: Boolean,
    val canvasBg: Color,        // --bg
    val surfaceCard: Color,     // --surface
    val surface2: Color,        // --surface2
    val surfaceElevated: Color, // --raise solid/tinted control fill
    val raise: Color,           // --raise translucent chip/hover fill
    val line: Color,            // --line border
    val hair: Color,            // --hair divider
    val ink: Color,             // --ink
    val inkMuted: Color,        // --ink2
    val inkDim: Color,          // --ink3
    val glassVeil: Color,
    val glassCapsule: Color,
    val glassRim: Color,
    val glassRimTop: Color,
    val deckShell: Color,
    val deckKeywell: Color,
    val deckKeywellRim: Color,
    val keyFill: Color,
    val keyModFill: Color,
    val keyRim: Color,
    val keyPressedGlow: Color,
    val keyPressedHalo: Color,
    val keyLatched: Color,
    val keyLocked: Color,
    val keyLegendPrimary: Color,
    val keyLegendSecondary: Color,
    val padSurface: Color,
    val padTouchHalo: Color,
    val padTouchHaloRim: Color,
    val padDragLockOutline: Color,
    val toneWorking: Color,     // --tone-working
    val toneBlocked: Color,     // --tone-blocked
    val toneDone: Color,        // --tone-done
    val toneIdle: Color,        // --grey
    val toneMicLive: Color,     // --tone-mic-live
    val toneRemote: Color,      // --tone-remote
    val toneRoute: Color,       // --tone-route
    val toneDanger: Color,      // --red
    val commitPrimaryBg: Color,
    val commitPrimaryInk: Color,
)

val MeniscusDarkPalette = MeniscusPalette(
    isDark = true,
    canvasBg = Color(0xFF0B0B0D),
    surfaceCard = Color(0xFF151518),
    surface2 = Color(0xFF1C1C21),
    surfaceElevated = Color(0xFF1C1C21),
    raise = Color(0x0EFFFFFF),
    line = Color(0x1AFFFFFF),
    hair = Color(0x13FFFFFF),
    ink = Color(0xFFF0F0F3),
    inkMuted = Color(0xA3F0F0F3),
    inkDim = Color(0x66F0F0F3),
    glassVeil = Color(0x99181B23),
    glassCapsule = Color(0x731C202A),
    glassRim = Color(0x29FFFFFF),
    glassRimTop = Color(0x38FFFFFF),
    deckShell = Color(0xEB10141C),
    deckKeywell = Color(0x400A0B10),
    deckKeywellRim = Color(0x1CFFFFFF),
    keyFill = Color(0x0FFFFFFF),
    keyModFill = Color(0x08FFFFFF),
    keyRim = Color(0x12FFFFFF),
    keyPressedGlow = Color(0xFF3B82F6),
    keyPressedHalo = Color(0xA63B82F6),
    keyLatched = Color(0xD65C8CFF),
    keyLocked = Color(0xFF3B82F6),
    keyLegendPrimary = Color(0xE8F0F0F3),
    keyLegendSecondary = Color(0x5CF0F0F3),
    padSurface = Color(0xC4262932),
    padTouchHalo = Color(0x5C3B82F6),
    padTouchHaloRim = Color(0xA63B82F6),
    padDragLockOutline = Color(0xC75CA0FF),
    toneWorking = Color(0xFF5C8CFF),
    toneBlocked = Color(0xFFFFB021),
    toneDone = Color(0xFF40D187),
    toneIdle = Color(0xFF70707A),
    toneMicLive = Color(0xFFFF8A2B),
    toneRemote = Color(0xFF29B3C7),
    toneRoute = Color(0xFF9E7AFF),
    toneDanger = Color(0xFFF25F66),
    commitPrimaryBg = Color(0xFFF0F0F3),
    commitPrimaryInk = Color(0xFF0B0B0D),
)

val MeniscusLightPalette = MeniscusPalette(
    isDark = false,
    canvasBg = Color(0xFFF4F4F6),
    surfaceCard = Color(0xFFFFFFFF),
    surface2 = Color(0xFFFAFAFA),
    surfaceElevated = Color(0xFFECEEF3),
    raise = Color(0x0B101016),
    line = Color(0x1A101016),
    hair = Color(0x11101016),
    ink = Color(0xFF141418),
    inkMuted = Color(0xA3141418),
    inkDim = Color(0x6B141418),
    glassVeil = Color(0xC2F6F7FA),
    glassCapsule = Color(0xC7FFFFFF),
    glassRim = Color(0x1C101016),
    glassRimTop = Color(0xE0FFFFFF),
    deckShell = Color(0xEBEFF1F5),
    deckKeywell = Color(0x85D8DCE4),
    deckKeywellRim = Color(0x1F101016),
    keyFill = Color(0xF0FFFFFF),
    keyModFill = Color(0xEBE2E5EC),
    keyRim = Color(0x17101016),
    keyPressedGlow = Color(0xFF2563EB),
    keyPressedHalo = Color(0x732563EB),
    keyLatched = Color(0xFF3B6CF6),
    keyLocked = Color(0xFF2563EB),
    keyLegendPrimary = Color(0xE6141418),
    keyLegendSecondary = Color(0x61141418),
    padSurface = Color(0xD6FFFFFF),
    padTouchHalo = Color(0x3D3B6CF6),
    padTouchHaloRim = Color(0x8C3B6CF6),
    padDragLockOutline = Color(0xB83B6CF6),
    toneWorking = Color(0xFF3B6CF6),
    toneBlocked = Color(0xFFD98200),
    toneDone = Color(0xFF1D9A5A),
    toneIdle = Color(0xFF92929B),
    toneMicLive = Color(0xFFE66A00),
    toneRemote = Color(0xFF0E8FA3),
    toneRoute = Color(0xFF7856EE),
    toneDanger = Color(0xFFE04349),
    commitPrimaryBg = Color(0xFF141418),
    commitPrimaryInk = Color(0xFFFFFFFF),
)

enum class MeniscusThemeMode(val prefKey: String) {
    SYSTEM("system"),
    LIGHT("light"),
    DARK("dark"),
    ;

    companion object {
        fun fromPref(value: String?): MeniscusThemeMode = when (value?.lowercase()) {
            "light" -> LIGHT
            "dark" -> DARK
            else -> SYSTEM
        }
    }
}

val LocalMeniscus = compositionLocalOf { MeniscusDarkPalette }
val LocalReduceMotion = compositionLocalOf { false }

@Composable
fun MeniscusTheme(
    mode: MeniscusThemeMode = MeniscusThemeMode.SYSTEM,
    reduceMotionOverride: Boolean? = null,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val systemDark = isSystemInDarkTheme()
    val useDark = when (mode) {
        MeniscusThemeMode.DARK -> true
        MeniscusThemeMode.LIGHT -> false
        MeniscusThemeMode.SYSTEM -> systemDark
    }
    val palette = remember(useDark) { meniscusPaletteFromRust(useDark) }
    val osReduced = remember(context) {
        runCatching {
            Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
        }.getOrDefault(false)
    }
    val reduceMotion = reduceMotionOverride ?: osReduced

    val m3Scheme = if (useDark) {
        darkColorScheme(
            primary = palette.toneWorking,
            onPrimary = Color.White,
            secondary = palette.toneRoute,
            background = palette.canvasBg,
            surface = palette.surfaceCard,
            surfaceVariant = palette.surfaceElevated,
            onBackground = palette.ink,
            onSurface = palette.ink,
            onSurfaceVariant = palette.inkMuted,
            error = palette.toneDanger,
        )
    } else {
        lightColorScheme(
            primary = palette.toneWorking,
            onPrimary = Color.White,
            secondary = palette.toneRoute,
            background = palette.canvasBg,
            surface = palette.surfaceCard,
            surfaceVariant = palette.surfaceElevated,
            onBackground = palette.ink,
            onSurface = palette.ink,
            onSurfaceVariant = palette.inkMuted,
            error = palette.toneDanger,
        )
    }

    CompositionLocalProvider(
        LocalMeniscus provides palette,
        LocalReduceMotion provides reduceMotion,
    ) {
        MaterialTheme(colorScheme = m3Scheme, content = content)
    }
}
