package dev.reflex.phone.ui

import android.provider.Settings
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI
import kotlin.math.cos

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

/**
 * Dynamic horizontal fade-edge alpha mask matching web/styles.css `.fade-left` / `.fade-right`.
 * MUST be placed BEFORE `.horizontalScroll(scrollState)` so the mask operates in viewport bounds.
 * Dynamically activates on the left when [scrollState.canScrollBackward] and on the right when
 * [scrollState.canScrollForward].
 */
fun Modifier.horizontalFadeEdges(
    scrollState: ScrollState,
    edgeWidth: Dp = 26.dp,
): Modifier = this
    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
    .drawWithContent {
        drawContent()
        val width = size.width
        if (width <= 1f) return@drawWithContent
        val leftFade = scrollState.canScrollBackward
        val rightFade = scrollState.canScrollForward
        if (!leftFade && !rightFade) return@drawWithContent
        val edgePx = edgeWidth.toPx().coerceIn(1f, width * 0.45f)
        val leftFraction = (edgePx / width).coerceIn(0.01f, 0.45f)
        val rightFraction = (1f - edgePx / width).coerceIn(0.55f, 0.99f)
        val stops = buildList {
            if (leftFade) {
                add(0f to Color.Transparent)
                add(leftFraction to Color.Black)
            } else {
                add(0f to Color.Black)
            }
            if (rightFade) {
                add(rightFraction to Color.Black)
                add(1f to Color.Transparent)
            } else {
                add(1f to Color.Black)
            }
        }
        drawRect(
            brush = Brush.horizontalGradient(
                colorStops = stops.toTypedArray(),
                startX = 0f,
                endX = width,
            ),
            blendMode = BlendMode.DstIn,
        )
    }

/**
 * Dynamic vertical bottom fade mask so scrollable text articles fade gently instead of clipping mid-glyph.
 * MUST be placed BEFORE `.verticalScroll(scrollState)`.
 */
fun Modifier.verticalFadeEdges(
    scrollState: ScrollState,
    edgeHeight: Dp = 24.dp,
): Modifier = this
    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
    .drawWithContent {
        drawContent()
        val height = size.height
        if (height <= 1f) return@drawWithContent
        val topFade = scrollState.canScrollBackward
        val bottomFade = scrollState.canScrollForward
        if (!topFade && !bottomFade) return@drawWithContent
        val edgePx = edgeHeight.toPx().coerceIn(1f, height * 0.35f)
        val topFraction = (edgePx / height).coerceIn(0.01f, 0.35f)
        val bottomFraction = (1f - edgePx / height).coerceIn(0.65f, 0.99f)
        val stops = buildList {
            if (topFade) {
                add(0f to Color.Transparent)
                add(topFraction to Color.Black)
            } else {
                add(0f to Color.Black)
            }
            if (bottomFade) {
                add(bottomFraction to Color.Black)
                add(1f to Color.Transparent)
            } else {
                add(1f to Color.Black)
            }
        }
        drawRect(
            brush = Brush.verticalGradient(
                colorStops = stops.toTypedArray(),
                startY = 0f,
                endY = height,
            ),
            blendMode = BlendMode.DstIn,
        )
    }

/** Emil Kowalski motion discipline: ease-out quint, <= 300ms, bounce-free UI springs. */
object MeniscusMotion {
    val EaseOutQuint = CubicBezierEasing(0.23f, 1f, 0.32f, 1f)

    fun <T> enter(reduceMotion: Boolean): FiniteAnimationSpec<T> =
        if (reduceMotion) tween(120, easing = LinearEasing)
        else tween(240, easing = EaseOutQuint)

    fun <T> exit(reduceMotion: Boolean): FiniteAnimationSpec<T> =
        if (reduceMotion) tween(100, easing = LinearEasing)
        else tween(160, easing = EaseOutQuint)

    fun <T> swap(reduceMotion: Boolean): FiniteAnimationSpec<T> =
        if (reduceMotion) tween(120, easing = LinearEasing)
        else tween(200, easing = EaseOutQuint)

    fun <T> micro(reduceMotion: Boolean): FiniteAnimationSpec<T> =
        if (reduceMotion) tween(80, easing = LinearEasing)
        else tween(120, easing = EaseOutQuint)

    fun <T> springNoBounce(reduceMotion: Boolean): FiniteAnimationSpec<T> =
        if (reduceMotion) tween(120, easing = LinearEasing)
        else spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 460f)

    fun <T> arrive(reduceMotion: Boolean): FiniteAnimationSpec<T> =
        if (reduceMotion) tween(120, easing = LinearEasing)
        else spring(dampingRatio = 0.65f, stiffness = 420f)
}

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

/**
 * Floating Liquid Glass capsule / pill surface (Tier 4 elevation).
 */
@Composable
fun Modifier.meniscusGlass(
    shape: Shape = RoundedCornerShape(999.dp),
    fill: Color? = null,
    borderColor: Color? = null,
    elevation: Dp = 10.dp,
): Modifier {
    val p = LocalMeniscus.current
    val baseFill = fill ?: p.glassCapsule
    val topSheen = if (p.isDark) Color(0x1EFFFFFF) else Color(0x70FFFFFF)
    val bottomTint = if (p.isDark) Color(0x18000000) else Color(0x0A101016)
    val rim = borderColor ?: p.glassRim
    return this
        .shadow(
            elevation = elevation,
            shape = shape,
            ambientColor = Color.Black.copy(alpha = if (p.isDark) 0.55f else 0.2f),
            spotColor = Color.Black.copy(alpha = if (p.isDark) 0.55f else 0.2f),
        )
        .clip(shape)
        .background(baseFill, shape)
        .background(
            Brush.verticalGradient(listOf(topSheen, Color.Transparent, bottomTint)),
            shape,
        )
        .border(
            width = 1.dp,
            brush = Brush.verticalGradient(listOf(p.glassRimTop, rim, rim.copy(alpha = rim.alpha * 0.65f))),
            shape = shape,
        )
}

/**
 * Airy, flat Nimvo Liquid Glass capsule surface.
 */
@Composable
fun Modifier.nimvoFlatCapsule(
    shape: Shape = RoundedCornerShape(999.dp),
    borderColor: Color? = null,
): Modifier {
    val p = LocalMeniscus.current
    val baseUnderlay = if (p.isDark) Color.Black.copy(alpha = 0.28f) else Color.White.copy(alpha = 0.62f)
    val frostTint = if (p.isDark) Color.White.copy(alpha = 0.14f) else Color.White.copy(alpha = 0.28f)
    val rim = borderColor ?: if (p.isDark) Color.White.copy(alpha = 0.18f) else Color(0x1C101016)
    return this
        .clip(shape)
        .background(baseUnderlay, shape)
        .background(frostTint, shape)
        .border(width = 0.5.dp, color = rim, shape = shape)
}

/**
 * Tier 1 — Outer KeyDeck / Trackpad frosted tray shell.
 */
@Composable
fun Modifier.deckShellSurface(topRadius: Dp = 24.dp): Modifier {
    val p = LocalMeniscus.current
    val shape = RoundedCornerShape(topStart = topRadius, topEnd = topRadius)
    return this
        .clip(shape)
        .background(p.deckShell, shape)
        .background(
            Brush.verticalGradient(
                listOf(
                    if (p.isDark) Color.White.copy(alpha = 0.07f) else Color.White.copy(alpha = 0.35f),
                    Color.Transparent,
                ),
            ),
            shape,
        )
        .border(
            width = 0.5.dp,
            brush = Brush.verticalGradient(listOf(p.glassRim, Color.Transparent)),
            shape = shape,
        )
}

/**
 * Tier 2 — Recessed inner keywell housing with razor-thin hairline rim.
 */
@Composable
fun Modifier.recessedKeywell(radius: Dp = 15.dp): Modifier {
    val p = LocalMeniscus.current
    val shape = RoundedCornerShape(radius)
    return this
        .clip(shape)
        .background(p.deckKeywell, shape)
        .border(0.5.dp, p.deckKeywellRim, shape)
}

/** Returns Meniscus tone color for an agent status string. */
fun MeniscusPalette.toneForStatus(status: String): Color = when (status.lowercase()) {
    "working", "running" -> toneWorking
    "blocked", "ask", "needs_input" -> toneBlocked
    "done", "ready", "reply" -> toneDone
    "route" -> toneRoute
    "remote" -> toneRemote
    else -> toneIdle
}

/**
 * Agent Bead of Light matching Design.swift `Bead`.
 */
@Composable
fun AgentBead(
    status: String,
    modifier: Modifier = Modifier,
    size: Dp = 9.dp,
    pulseTrigger: Int = 0,
) {
    val p = LocalMeniscus.current
    val reduce = LocalReduceMotion.current
    val tone = p.toneForStatus(status)
    val isWorking = status == "working" || status == "running"
    val isBlocked = status == "blocked" || status == "ask"
    val isIdle = status == "idle" || status == "unknown"

    val breatheAlpha = if (isWorking && !reduce) {
        val transition = rememberInfiniteTransition(label = "beadBreathe")
        val phase by transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 2800, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "beadPhase",
        )
        0.775f + 0.225f * cos(2.0 * PI * phase).toFloat()
    } else {
        1f
    }

    val bumpScale by animateFloatAsState(
        targetValue = if (pulseTrigger % 2 == 1 && !reduce) 1.25f else 1f,
        animationSpec = MeniscusMotion.arrive(reduce),
        label = "beadBump",
    )

    Box(
        modifier = modifier
            .size(size * 2.1f)
            .graphicsLayer {
                alpha = breatheAlpha
                scaleX = bumpScale
                scaleY = bumpScale
            }
            .drawBehind {
                val center = Offset(this.size.width / 2f, this.size.height / 2f)
                val r = size.toPx() / 2f
                if (!isIdle) {
                    drawCircle(
                        brush = Brush.radialGradient(
                            colors = listOf(tone.copy(alpha = 0.55f), Color.Transparent),
                            center = center,
                            radius = r * 2.1f,
                        ),
                        radius = r * 2.1f,
                        center = center,
                    )
                }
                if (isBlocked) {
                    drawCircle(
                        color = tone.copy(alpha = 0.65f),
                        radius = r * 1.85f,
                        center = center,
                        style = Stroke(width = 1.4.dp.toPx()),
                    )
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(size)
                .clip(CircleShape)
                .background(tone),
        )
    }
}

/** Indeterminate violet edge shimmer while Jev routes an Ask query (Design.swift ThinkingLine). */
@Composable
fun ThinkingLine(modifier: Modifier = Modifier) {
    val p = LocalMeniscus.current
    val reduce = LocalReduceMotion.current
    val phase = if (reduce) {
        0.5f
    } else {
        val transition = rememberInfiniteTransition(label = "thinkingLine")
        val value by transition.animateFloat(
            initialValue = 0f,
            targetValue = 1f,
            animationSpec = infiniteRepeatable(
                animation = tween(durationMillis = 900, easing = LinearEasing),
                repeatMode = RepeatMode.Restart,
            ),
            label = "thinkingPhase",
        )
        value
    }
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(2.5.dp)
            .drawBehind {
                val eased = if (phase < 0.5f) 2f * phase * phase else 1f - (-2f * phase + 2f) * (-2f * phase + 2f) / 2f
                val bandW = size.width * 0.42f
                val startX = size.width * (-0.42f + 1.42f * eased)
                drawRect(
                    brush = Brush.horizontalGradient(
                        colors = listOf(Color.Transparent, p.toneRoute.copy(alpha = 0.92f), Color.Transparent),
                        startX = startX,
                        endX = startX + bandW,
                    ),
                )
            },
    )
}

/** Compact keycap badge showing which key answers an agent Peek option (Design.swift KeyCap). */
@Composable
fun MeniscusKeyCapBadge(
    key: String,
    tint: Color = LocalMeniscus.current.toneWorking,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(5.dp)
    Box(
        modifier = modifier
            .size(20.dp)
            .clip(shape)
            .background(tint.copy(alpha = 0.18f))
            .border(0.75.dp, tint.copy(alpha = 0.35f), shape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = key,
            color = tint,
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            fontFamily = FontFamily.Monospace,
        )
    }
}
