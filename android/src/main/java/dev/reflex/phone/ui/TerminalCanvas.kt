package dev.reflex.phone.ui

import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily as AndroidFontFamily
import android.graphics.fonts.FontStyle
import android.net.Uri
import android.view.HapticFeedbackConstants
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.roundToInt

// ---------------------------------------------------------------------------
// All 8 Terminal Themes + Auto (1:1 exact palette with web/app.js THEMES)
// ---------------------------------------------------------------------------

@Immutable
data class TerminalThemeSpec(
    val name: String,
    val background: Color,
    val foreground: Color,
    val ansi16: List<Color>,
) {
    val swatchAccent: Color get() = ansi16.getOrElse(4) { foreground }
    val isLight: Boolean
        get() {
            val luma = 0.299f * background.red + 0.587f * background.green + 0.114f * background.blue
            return luma > 0.6f
        }

    fun resolveColor(color: AnsiCellColor, isBg: Boolean): Color? = when (color) {
        AnsiCellColor.Default -> null
        is AnsiCellColor.Rgb -> color.color
        is AnsiCellColor.Indexed -> resolveAnsi256(color.index)
    }

    fun resolveAnsi256(idx: Int): Color = when {
        idx in 0..15 -> ansi16.getOrElse(idx) { foreground }
        idx in 16..231 -> {
            val n = idx - 16
            fun channel(x: Int) = if (x == 0) 0 else 55 + 40 * x
            val r = channel(n / 36)
            val g = channel((n / 6) % 6)
            val b = channel(n % 6)
            Color(r, g, b)
        }
        else -> {
            val gray = (8 + (idx.coerceIn(232, 255) - 232) * 10).coerceIn(0, 255)
            Color(gray, gray, gray)
        }
    }
}

object TerminalThemes {
    private fun hex(s: String): Color {
        val clean = s.trim().removePrefix("#")
        val value = clean.toLong(16)
        return Color(
            red = ((value shr 16) and 0xFF).toInt(),
            green = ((value shr 8) and 0xFF).toInt(),
            blue = (value and 0xFF).toInt(),
        )
    }

    private fun spec(name: String, bg: String, fg: String, palette: String): TerminalThemeSpec =
        TerminalThemeSpec(
            name = name,
            background = hex(bg),
            foreground = hex(fg),
            ansi16 = palette.trim().split(Regex("\\s+")).map(::hex),
        )

    val tokyoNight = spec(
        "Tokyo Night",
        "#1a1b26",
        "#c0caf5",
        "#15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5",
    )
    val tokyoNightStorm = spec(
        "Tokyo Night Storm",
        "#24283b",
        "#c0caf5",
        "#1d202f #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5",
    )
    val tokyoNightDay = spec(
        "Tokyo Night Day",
        "#e1e2e7",
        "#3760bf",
        "#e9e9ed #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #6172b0 #a1a6c5 #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #3760bf",
    )
    val catppuccinMocha = spec(
        "Catppuccin Mocha",
        "#1e1e2e",
        "#cdd6f4",
        "#45475a #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #bac2de #585b70 #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #a6adc8",
    )
    val catppuccinLatte = spec(
        "Catppuccin Latte",
        "#eff1f5",
        "#4c4f69",
        "#5c5f77 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #acb0be #6c6f85 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #bcc0cc",
    )
    val dracula = spec(
        "Dracula",
        "#282a36",
        "#f8f8f2",
        "#21222c #ff5555 #50fa7b #f1fa8c #bd93f9 #ff79c6 #8be9fd #f8f8f2 #6272a4 #ff6e6e #69ff94 #ffffa5 #d6acff #ff92df #a4ffff #ffffff",
    )
    val gruvboxDark = spec(
        "Gruvbox Dark",
        "#1d2021",
        "#ebdbb2",
        "#282828 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #a89984 #928374 #fb4934 #b8bb26 #fabd2f #83a598 #d3869b #8ec07c #ebdbb2",
    )
    val githubLight = spec(
        "GitHub Light",
        "#ffffff",
        "#1f2328",
        "#24292f #cf222e #116329 #4d2d00 #0969da #8250df #1b7c83 #6e7781 #57606a #a40e26 #1a7f37 #633c01 #218bff #a475f9 #3192aa #8c959f",
    )

    val namedThemes: List<TerminalThemeSpec> = listOf(
        tokyoNight,
        tokyoNightStorm,
        tokyoNightDay,
        catppuccinMocha,
        catppuccinLatte,
        dracula,
        gruvboxDark,
        githubLight,
    )

    val allOptionNames: List<String> = listOf("Auto") + namedThemes.map { it.name }

    fun resolve(name: String, isDark: Boolean): TerminalThemeSpec {
        if (name == "Auto" || name.isBlank()) {
            return if (isDark) tokyoNight else tokyoNightDay
        }
        return namedThemes.firstOrNull { it.name.equals(name, ignoreCase = true) }
            ?: if (isDark) tokyoNight else tokyoNightDay
    }
}

// ---------------------------------------------------------------------------
// Terminal Font Fallback Chain (Geist Mono -> JuliaMono Symbols -> Nerd Symbols)
// Uses Android API 30+ Typeface.CustomFallbackBuilder so symbols like ⏺ ⏵⏵ ⎿ ✻ ❯ ✓ ↳
// render as razor-sharp vector glyphs BEFORE Android's system/emoji fallback.
// ---------------------------------------------------------------------------

private val prompt = Regex("""^[│┃║▎▌]?\s*[❯›>](\s|$)""")
private val menu = Regex("""^[│┃║▎▌]?\s*[❯>▸•›]\s*\d+[.)]\s|(?i)press (any key|enter)""")

internal fun TerminalGridSnapshot.isEditorRow(row: Int): Boolean {
    if (scrollOffset != 0 || inReplay || row !in lines.indices) return false
    fun text(i: Int) = lines[i].spans.joinToString("") { it.text }.trim()
    fun rule(i: Int) = text(i).count { it in "─━═" } >= 4
    fun near(i: Int) = row == i || (row == i + 1 && text(row).isEmpty())
    val start = (lines.size - 18).coerceAtLeast(0)
    for (i in lines.lastIndex downTo start) {
        val line = text(i)
        if (!prompt.containsMatchIn(line) || menu.containsMatchIn(line)) continue
        val top = (i - 1 downTo start).firstOrNull(::rule)
        val bottom = (i + 1..lines.lastIndex).firstOrNull(::rule)
        if (top != null && bottom != null && bottom - top <= 12 &&
            (top..bottom).none { menu.containsMatchIn(text(it)) }) return row in top..bottom
        return near(i) || (cursorVisible && cursorRow in i..i + 4 && row in i..cursorRow)
    }
    return !alternateScreen && cursorVisible && cursorRow in lines.indices &&
        !menu.containsMatchIn(text(cursorRow)) && near(cursorRow)
}

private object TerminalFontCache {
    data class Typefaces(val regular: Typeface, val bold: Typeface)

    @Volatile
    private var cached: Typefaces? = null

    fun get(context: Context): Typefaces {
        cached?.let { return it }
        return synchronized(this) {
            cached?.let { return@synchronized it }
            val built = runCatching {
                val assets = context.assets
                val geistReg = Font.Builder(assets, "fonts/geist_mono.ttf")
                    .setWeight(FontStyle.FONT_WEIGHT_NORMAL)
                    .setSlant(FontStyle.FONT_SLANT_UPRIGHT)
                    .setFontVariationSettings("'wght' 400")
                    .build()
                val geistBold = Font.Builder(assets, "fonts/geist_mono.ttf")
                    .setWeight(FontStyle.FONT_WEIGHT_BOLD)
                    .setSlant(FontStyle.FONT_SLANT_UPRIGHT)
                    .setFontVariationSettings("'wght' 700")
                    .build()
                val geistFamily = AndroidFontFamily.Builder(geistReg)
                    .addFont(geistBold)
                    .build()
                val juliaFamily = AndroidFontFamily.Builder(
                    Font.Builder(assets, "fonts/juliamono_symbols.ttf").build(),
                ).build()
                val nerdFamily = AndroidFontFamily.Builder(
                    Font.Builder(assets, "fonts/nerd_symbols.ttf").build(),
                ).build()

                val regular = Typeface.CustomFallbackBuilder(geistFamily)
                    .addCustomFallback(juliaFamily)
                    .addCustomFallback(nerdFamily)
                    .setSystemFallback("monospace")
                    .setStyle(FontStyle(FontStyle.FONT_WEIGHT_NORMAL, FontStyle.FONT_SLANT_UPRIGHT))
                    .build()
                val bold = Typeface.CustomFallbackBuilder(geistFamily)
                    .addCustomFallback(juliaFamily)
                    .addCustomFallback(nerdFamily)
                    .setSystemFallback("monospace")
                    .setStyle(FontStyle(FontStyle.FONT_WEIGHT_BOLD, FontStyle.FONT_SLANT_UPRIGHT))
                    .build()
                Typefaces(regular = regular, bold = bold)
            }.getOrElse {
                Typefaces(
                    regular = Typeface.MONOSPACE,
                    bold = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD),
                )
            }
            cached = built
            built
        }
    }
}

private fun parseHexColorOrNull(hex: String?): Color? {
    if (hex.isNullOrBlank()) return null
    val clean = hex.trim().removePrefix("#")
    if (clean.length != 6) return null
    val v = clean.toLongOrNull(16) ?: return null
    return Color(
        red = ((v shr 16) and 0xFF).toInt(),
        green = ((v shr 8) and 0xFF).toInt(),
        blue = (v and 0xFF).toInt(),
    )
}

fun copyVisibleScreenText(snapshot: TerminalGridSnapshot): String =
    snapshot.lines
        .joinToString("\n") { line -> line.spans.joinToString("") { it.text } }
        .trimEnd()

/**
 * Real Live Terminal Canvas backed 100% by Rust `TerminalSessionHandle`:
 * - Geist Mono + JuliaMono Symbols + Nerd Symbols custom fallback chain (ZERO tofu boxes)
 * - Exact cell-coordinate `echoOverlay` rendering + backspace `clearCols` erasure
 * - All 8 Terminal Themes (+ Auto) with live ANSI-16 recoloring
 * - `scaleObserver` smooth horizontal fit for Mac-sized PTYs + floating `Mac · cols×rows · Fit to phone` pill
 * - Real 5000-line Rust scrollback (`setScrollOffset`) + `↓ Live` jump pill
 * - Clickable `TerminalUrlMatch` links + pinch-to-zoom font size + long-press line copy
 */
@Composable
fun ReflexTerminalCanvas(
    snapshot: TerminalGridSnapshot,
    themeName: String = "Auto",
    fontSizeSp: Float = 12f,
    scaleObserver: Boolean = true,
    modifier: Modifier = Modifier,
    onFontSizeChanged: (Float) -> Unit = {},
    onGridSizeChanged: (cols: Int, rows: Int) -> Unit = { _, _ -> },
    onScrollRows: (Int) -> Unit = {},
    onScrollOffsetChanged: (Int) -> Unit = {},
    onTakeOwnership: () -> Unit = {},
    onTapFocus: () -> Unit = {},
) {
    val p = LocalMeniscus.current
    val context = LocalContext.current
    val view = LocalView.current
    val density = LocalDensity.current
    val clipboard = LocalClipboardManager.current
    val reduce = LocalReduceMotion.current

    val activeTheme = remember(themeName, p.isDark) { TerminalThemes.resolve(themeName, p.isDark) }
    val typefaces = remember(context) { TerminalFontCache.get(context) }

    var localFontSp by remember(fontSizeSp) { mutableFloatStateOf(fontSizeSp.coerceIn(8.5f, 22f)) }
    var panXOffsetPx by remember { mutableFloatStateOf(0f) }
    var scrollRemainderPx by remember { mutableFloatStateOf(0f) }
    var selectedLineIdx by remember { mutableStateOf<Int?>(null) }
    var showZoomPill by remember { mutableStateOf(false) }

    LaunchedEffect(snapshot.paneId) {
        panXOffsetPx = 0f
        scrollRemainderPx = 0f
        selectedLineIdx = null
    }

    LaunchedEffect(showZoomPill, localFontSp) {
        if (showZoomPill) {
            delay(1400)
            showZoomPill = false
        }
    }

    val cursorAlpha = if (reduce) {
        1f
    } else {
        val transition = rememberInfiniteTransition(label = "termCursor")
        val v by transition.animateFloat(
            initialValue = 1f,
            targetValue = 0.28f,
            animationSpec = infiniteRepeatable(tween(620, easing = LinearEasing), RepeatMode.Reverse),
            label = "cursorBlink",
        )
        v
    }

    val textPaint = remember(typefaces) {
        Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            typeface = typefaces.regular
        }
    }
    val boldPaint = remember(typefaces) {
        Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
            typeface = typefaces.bold
        }
    }

    val bgColor = activeTheme.background
    val defaultFg = activeTheme.foreground
    val cursorColor = activeTheme.swatchAccent

    BoxWithConstraints(
        modifier = modifier
            .clipToBounds()
            .background(bgColor),
    ) {
        val padH = 4.dp
        val padV = 4.dp
        val padHPx = with(density) { padH.toPx() }
        val padVPx = with(density) { padV.toPx() }
        val availW = with(density) { (maxWidth - padH * 2).toPx().coerceAtLeast(100f) }
        val availH = with(density) { (maxHeight - padV * 2).toPx().coerceAtLeast(100f) }

        val baseFontPx = with(density) { localFontSp.sp.toPx() }
        val (baseCharW, baseLineH) = remember(baseFontPx, textPaint) {
            textPaint.textSize = baseFontPx
            // xterm applies lineHeight to the measured font box, not the em size.
            val metrics = textPaint.fontMetrics
            val lineHeight = (metrics.descent - metrics.ascent + metrics.leading) * 1.24f
            textPaint.measureText("M").coerceAtLeast(5f) to lineHeight.coerceAtLeast(12f)
        }
        val fittedCols = floor(availW / baseCharW).toInt().coerceIn(24, 240)
        val fittedRows = floor(availH / baseLineH).toInt().coerceIn(8, 120)

        val isObservingWiderMac = snapshot.observingOther && !snapshot.owns && snapshot.cols > fittedCols
        val scaleFactor = if (scaleObserver || !isObservingWiderMac) {
            min(1f, availW / (snapshot.cols.coerceAtLeast(1) * baseCharW))
        } else {
            1f
        }
        val effectiveCharW = baseCharW * scaleFactor
        val effectiveLineH = baseLineH * scaleFactor
        // A fixed remote grid can be taller than the phone, especially during
        // keyboard transitions. Keep the live cursor and scrollback tail visible.
        val visibleRows = floor(availH / effectiveLineH).toInt().coerceAtLeast(1)
        val anchorRow = if (snapshot.scrollOffset == 0 && snapshot.cursorVisible) {
            snapshot.cursorRow.coerceAtMost(snapshot.lines.lastIndex)
        } else snapshot.lines.lastIndex
        val firstRow = (anchorRow + 1 - visibleRows).coerceAtLeast(0)
        val maxPanX = if (isObservingWiderMac && !scaleObserver) {
            ((snapshot.cols * baseCharW) - availW).coerceAtLeast(0f)
        } else {
            0f
        }

        LaunchedEffect(maxPanX) {
            if (maxPanX <= 0f) panXOffsetPx = 0f
            else panXOffsetPx = panXOffsetPx.coerceIn(0f, maxPanX)
        }

        LaunchedEffect(snapshot.paneId, snapshot.connected, snapshot.owns, snapshot.inReplay, fittedCols, fittedRows) {
            delay(160)
            onGridSizeChanged(fittedCols, fittedRows)
        }

        // Geometry and snapshot changes must not cancel an in-progress gesture.
        val liveGrid by androidx.compose.runtime.rememberUpdatedState(snapshot)
        val tapFocus by androidx.compose.runtime.rememberUpdatedState(onTapFocus)
        val dragLineHeight by androidx.compose.runtime.rememberUpdatedState(effectiveLineH)
        val dragLimit by androidx.compose.runtime.rememberUpdatedState(maxPanX)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(snapshot.paneId) {
                    detectTransformGestures { _, pan, zoom, _ ->
                        if (zoom != 1f) {
                            val next = (localFontSp * zoom).coerceIn(8.5f, 22f)
                            if (next != localFontSp) {
                                localFontSp = next
                                showZoomPill = true
                                onFontSizeChanged(next)
                            }
                        }
                        if (dragLimit > 0f && pan.x != 0f) {
                            panXOffsetPx = (panXOffsetPx - pan.x).coerceIn(0f, dragLimit)
                        }
                        if (pan.y != 0f && zoom == 1f) {
                            scrollRemainderPx += pan.y
                            val rows = (scrollRemainderPx / dragLineHeight).toInt()
                            if (rows != 0) {
                                scrollRemainderPx -= rows * dragLineHeight
                                onScrollRows(rows)
                            }
                        }
                    }
                }
                .pointerInput(snapshot.paneId, effectiveCharW, effectiveLineH, panXOffsetPx, firstRow) {
                    detectTapGestures(
                        onTap = { offset ->
                            selectedLineIdx = null
                            val tappedRow = firstRow + floor((offset.y - padVPx) / effectiveLineH).toInt()
                            val tappedCol = floor((offset.x - padHPx + panXOffsetPx) / effectiveCharW).toInt()
                            val matchedUrl = liveGrid.urls.firstOrNull { u ->
                                u.row == tappedRow && tappedCol in u.startCol until u.endCol
                            }
                            if (matchedUrl != null) {
                                runCatching {
                                    context.startActivity(
                                        Intent(Intent.ACTION_VIEW, Uri.parse(matchedUrl.url))
                                            .addCategory(Intent.CATEGORY_BROWSABLE),
                                    )
                                }
                            } else if (!liveGrid.connected || liveGrid.isEditorRow(tappedRow)) {
                                tapFocus()
                            }
                        },
                        onLongPress = { offset ->
                            view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                            val idx = firstRow + floor((offset.y - padVPx) / effectiveLineH).toInt()
                            if (idx in liveGrid.lines.indices) {
                                selectedLineIdx = idx
                            }
                        },
                    )
                },
        ) {
            if (snapshot.lines.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        text = when {
                            snapshot.paneId.isBlank() -> "Select an agent to open its live terminal"
                            snapshot.connecting -> "Connecting to ${snapshot.paneTitle}…"
                            !snapshot.connected -> "Disconnected · tap to reconnect"
                            else -> "Waiting for terminal output…"
                        },
                        color = defaultFg.copy(alpha = 0.6f),
                        fontSize = 13.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            } else {
                Canvas(
                    modifier = Modifier
                        .fillMaxSize()
                        .clipToBounds()
                        .padding(horizontal = padH, vertical = padV),
                ) {
                    val renderFontPx = baseFontPx * scaleFactor
                    textPaint.textSize = renderFontPx
                    boldPaint.textSize = renderFontPx
                    val fm = textPaint.fontMetrics
                    val lineHeight = effectiveLineH
                    val charWidth = effectiveCharW

                    val echo = snapshot.echoOverlay?.takeIf { !it.suppressed }
                    val urlsByRow = snapshot.urls.groupBy { it.row }

                    snapshot.lines.forEachIndexed { idx, line ->
                        val topY = (idx - firstRow) * lineHeight
                        if (topY + lineHeight < 0f || topY > size.height + lineHeight) return@forEachIndexed
                        val baseline = topY + (lineHeight - fm.ascent - fm.descent) / 2f

                        if (selectedLineIdx == idx) {
                            drawRect(
                                color = cursorColor.copy(alpha = 0.25f),
                                topLeft = Offset(0f, topY),
                                size = Size(size.width, lineHeight),
                            )
                        }

                        var colCursor = 0
                        line.spans.forEach { span ->
                            val paint = if (span.bold) boldPaint else textPaint
                            val resolvedFg = if (span.inverse) {
                                activeTheme.resolveColor(span.bg, isBg = true) ?: bgColor
                            } else {
                                activeTheme.resolveColor(span.fg, isBg = false) ?: defaultFg
                            }
                            val resolvedBg = if (span.inverse) {
                                activeTheme.resolveColor(span.fg, isBg = false) ?: defaultFg
                            } else {
                                activeTheme.resolveColor(span.bg, isBg = true)
                            }
                            paint.color = resolvedFg.copy(alpha = if (span.dim) 0.55f else 1f).toArgb()
                            val x = (colCursor * charWidth) - panXOffsetPx
                            val cellSpanWidth = span.cells * charWidth
                            if (resolvedBg != null) {
                                drawRect(
                                    color = resolvedBg,
                                    topLeft = Offset(x, topY),
                                    size = Size(cellSpanWidth, lineHeight),
                                )
                            }
                            drawIntoCanvas { canvas ->
                                canvas.nativeCanvas.drawText(span.text, x, baseline, paint)
                            }
                            if (span.underline) {
                                drawLine(
                                    color = resolvedFg.copy(alpha = 0.85f),
                                    start = Offset(x, baseline + 1.5.dp.toPx()),
                                    end = Offset(x + cellSpanWidth, baseline + 1.5.dp.toPx()),
                                    strokeWidth = 1.dp.toPx(),
                                )
                            }
                            colCursor += span.cells
                        }

                        // Subtle underline for detected clickable URLs on this row
                        urlsByRow[idx]?.forEach { urlMatch ->
                            val ux = (urlMatch.startCol * charWidth) - panXOffsetPx
                            val uw = ((urlMatch.endCol - urlMatch.startCol).coerceAtLeast(1) * charWidth)
                            drawLine(
                                color = cursorColor.copy(alpha = 0.45f),
                                start = Offset(ux, baseline + 1.5.dp.toPx()),
                                end = Offset(ux + uw, baseline + 1.5.dp.toPx()),
                                strokeWidth = 0.9.dp.toPx(),
                            )
                        }

                        // Exact cell-coordinate Rust OptimisticEcho overlay rendering
                        if (echo != null && idx == echo.row && snapshot.scrollOffset == 0) {
                            val echoX = (echo.col * charWidth) - panXOffsetPx
                            val eraseCells = maxOf(echo.clearCols, echo.text.length)
                            if (eraseCells > 0) {
                                val eraseBg = parseHexColorOrNull(echo.bgHex) ?: bgColor
                                drawRect(
                                    color = eraseBg,
                                    topLeft = Offset(echoX, topY),
                                    size = Size(eraseCells * charWidth + 1f, lineHeight),
                                )
                            }
                            if (echo.text.isNotEmpty()) {
                                textPaint.color = defaultFg.toArgb()
                                drawIntoCanvas { canvas ->
                                    canvas.nativeCanvas.drawText(echo.text, echoX, baseline, textPaint)
                                }
                            }
                            if (echo.showCaret) {
                                val caretX = ((echo.col + echo.text.length) * charWidth) - panXOffsetPx
                                drawRect(
                                    color = cursorColor.copy(alpha = cursorAlpha),
                                    topLeft = Offset(caretX, topY + 1.dp.toPx()),
                                    size = Size(charWidth * 0.85f, lineHeight - 2.dp.toPx()),
                                )
                            }
                        } else if (
                            echo == null &&
                            snapshot.scrollOffset == 0 &&
                            snapshot.cursorVisible &&
                            idx == snapshot.cursorRow
                        ) {
                            val cx = (snapshot.cursorCol * charWidth) - panXOffsetPx
                            drawRect(
                                color = cursorColor.copy(alpha = cursorAlpha),
                                topLeft = Offset(cx, topY + 1.dp.toPx()),
                                size = Size(charWidth * 0.85f, lineHeight - 2.dp.toPx()),
                            )
                        }
                    }
                }
            }

            // Floating non-layout-shifting Mac-sized observer pill (ONLY when observing another viewer)
            AnimatedVisibility(
                visible = !snapshot.inReplay && snapshot.observingOther && !snapshot.owns && snapshot.connected,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(10.dp),
            ) {
                Row(
                    modifier = Modifier
                        .meniscusGlass(RoundedCornerShape(999.dp), elevation = 8.dp)
                        .clickable { onTakeOwnership() }
                        .padding(horizontal = 11.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Text(
                        text = "Mac · ${snapshot.cols}×${snapshot.rows}",
                        color = p.inkMuted,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(p.toneWorking.copy(alpha = 0.18f))
                            .border(0.5.dp, p.toneWorking.copy(alpha = 0.45f), RoundedCornerShape(999.dp))
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = "Fit to phone",
                            color = p.toneWorking,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }

            // Scrollback jump-to-live button
            AnimatedVisibility(
                visible = snapshot.scrollOffset > 0,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .meniscusGlass(RoundedCornerShape(999.dp), elevation = 6.dp)
                        .clickable { onScrollOffsetChanged(0) }
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                ) {
                    Text(
                        text = "↓ Live (+${snapshot.scrollOffset})",
                        color = p.ink,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            // Pinch-to-zoom HUD pill
            AnimatedVisibility(
                visible = showZoomPill,
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .meniscusGlass(RoundedCornerShape(999.dp), elevation = 6.dp)
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text(
                        text = "${localFontSp.roundToInt()}px",
                        color = p.ink,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }

            // Long-press line copy bar
            selectedLineIdx?.let { idx ->
                val rawLine = snapshot.lines.getOrNull(idx)?.spans?.joinToString("") { it.text }.orEmpty()
                Row(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .padding(top = 8.dp)
                        .meniscusGlass(RoundedCornerShape(999.dp), elevation = 10.dp)
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Line selected", color = p.inkMuted, fontSize = 11.5.sp)
                    Text(
                        "Copy",
                        color = p.toneWorking,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.clickable {
                            clipboard.setText(AnnotatedString(rawLine))
                            selectedLineIdx = null
                        },
                    )
                    Text(
                        "Cancel",
                        color = p.ink,
                        fontSize = 12.sp,
                        modifier = Modifier.clickable { selectedLineIdx = null },
                    )
                }
            }
        }
    }
}
