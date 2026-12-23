package dev.reflex.phone.ui

import android.graphics.Paint
import android.graphics.Typeface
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlin.math.floor
import kotlin.math.roundToInt

fun copyVisibleScreenText(snapshot: TerminalGridSnapshot): String =
    snapshot.lines
        .joinToString("\n") { line -> line.spans.joinToString("") { it.text } }
        .trimEnd()

/**
 * Real Live Terminal Canvas backed by Rust `vt100` (`TerminalSessionHandle`) over `/ws/term`.
 * - Renders actual PTY grid rows, 24-bit RGB / 256-color / ANSI colors, bold/dim/underline
 * - Strictly clipped (`clipToBounds()`) so terminal output never bleeds over headers or toolbars
 * - Draws cursor at the real PTY `(cursorRow, cursorCol)` with optimistic echo prediction
 * - Reports fitted `(cols, rows)` on layout & pinch-to-zoom so server PTY resizes cleanly
 * - Zero fake hardcoded prompts or mock output
 */
@Composable
fun ReflexTerminalCanvas(
    snapshot: TerminalGridSnapshot,
    modifier: Modifier = Modifier,
    onGridSizeChanged: (cols: Int, rows: Int) -> Unit = { _, _ -> },
    onTapFocus: () -> Unit = {},
) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    val density = LocalDensity.current
    val clipboard = LocalClipboardManager.current
    val reduce = LocalReduceMotion.current

    var fontSizeSp by remember { mutableFloatStateOf(11.0f) }
    var scrollOffsetPx by remember { mutableFloatStateOf(0f) }
    var selectedLineIdx by remember { mutableStateOf<Int?>(null) }
    var showZoomPill by remember { mutableStateOf(false) }

    LaunchedEffect(snapshot.paneId) {
        scrollOffsetPx = 0f
        selectedLineIdx = null
    }

    LaunchedEffect(showZoomPill, fontSizeSp) {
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
            targetValue = 0.25f,
            animationSpec = infiniteRepeatable(tween(650, easing = LinearEasing), RepeatMode.Reverse),
            label = "cursorBlink",
        )
        v
    }

    val textPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.MONOSPACE
        }
    }
    val boldPaint = remember {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }
    }

    val bgColor = if (p.isDark) Color(0xFF0E1017) else Color(0xFFF6F7FB)
    val defaultFg = if (p.isDark) Color(0xFFE6E9F2) else Color(0xFF1A1D2B)

    BoxWithConstraints(
        modifier = modifier
            .clipToBounds()
            .background(bgColor)
            .pointerInput(Unit) {
                detectTransformGestures { _, pan, zoom, _ ->
                    if (zoom != 1f) {
                        fontSizeSp = (fontSizeSp * zoom).coerceIn(8.5f, 20f)
                        showZoomPill = true
                    }
                    scrollOffsetPx = (scrollOffsetPx + pan.y).coerceIn(0f, 1800f)
                }
            }
            .pointerInput(snapshot.lines, fontSizeSp, scrollOffsetPx) {
                detectTapGestures(
                    onTap = {
                        selectedLineIdx = null
                        onTapFocus()
                    },
                    onLongPress = { offset ->
                        view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                        val lineH = with(density) { (fontSizeSp * 1.38f).sp.toPx() }
                        val idx = ((offset.y - with(density) { 8.dp.toPx() } + scrollOffsetPx) / lineH).toInt()
                        if (idx in snapshot.lines.indices) {
                            selectedLineIdx = idx
                        }
                    },
                )
            },
    ) {
        val availW = with(density) { (maxWidth - 20.dp).toPx().coerceAtLeast(100f) }
        val availH = with(density) { (maxHeight - 16.dp).toPx().coerceAtLeast(100f) }

        LaunchedEffect(availW, availH, fontSizeSp) {
            val fontPx = with(density) { fontSizeSp.sp.toPx() }
            textPaint.textSize = fontPx
            val charW = textPaint.measureText("M").coerceAtLeast(6f)
            val lineH = (fontPx * 1.38f).coerceAtLeast(12f)
            val fittedCols = floor(availW / charW).toInt().coerceIn(32, 220)
            val fittedRows = floor(availH / lineH).toInt().coerceIn(10, 100)
            delay(180)
            onGridSizeChanged(fittedCols, fittedRows)
        }

        if (snapshot.lines.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = when {
                        snapshot.paneId.isBlank() -> "Select an agent to open its live terminal"
                        snapshot.connecting -> "Connecting to ${snapshot.paneTitle}…"
                        !snapshot.connected -> "Disconnected · tap to reconnect"
                        else -> "Waiting for terminal output…"
                    },
                    color = p.inkMuted,
                    fontSize = 13.sp,
                    fontFamily = FontFamily.Monospace,
                )
            }
        } else {
            Canvas(
                modifier = Modifier
                    .fillMaxSize()
                    .clipToBounds()
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            ) {
                val fontPx = with(density) { fontSizeSp.sp.toPx() }
                textPaint.textSize = fontPx
                boldPaint.textSize = fontPx
                val fm = textPaint.fontMetrics
                val lineHeight = fontPx * 1.38f
                val charWidth = textPaint.measureText("M")

                val lines = snapshot.lines
                val totalHeight = lines.size * lineHeight
                val baseStartY = if (totalHeight > size.height) {
                    size.height - totalHeight + scrollOffsetPx
                } else {
                    0f
                }

                lines.forEachIndexed { idx, line ->
                    val topY = baseStartY + idx * lineHeight
                    if (topY + lineHeight < -lineHeight || topY > size.height + lineHeight) return@forEachIndexed
                    val baseline = topY - fm.ascent

                    if (selectedLineIdx == idx) {
                        drawRect(
                            color = p.toneWorking.copy(alpha = 0.25f),
                            topLeft = Offset(0f, topY),
                            size = Size(size.width, lineHeight),
                        )
                    }

                    var cursorX = 0f
                    line.spans.forEach { span ->
                        val paint = if (span.bold) boldPaint else textPaint
                        paint.color = (span.fg ?: defaultFg).copy(alpha = if (span.dim) 0.55f else 1f).toArgb()
                        val width = paint.measureText(span.text)
                        span.bg?.let { bg ->
                            drawRect(color = bg, topLeft = Offset(cursorX, topY), size = Size(width, lineHeight))
                        }
                        drawIntoCanvas { canvas ->
                            canvas.nativeCanvas.drawText(span.text, cursorX, baseline, paint)
                        }
                        if (span.underline) {
                            drawLine(
                                color = (span.fg ?: defaultFg).copy(alpha = 0.85f),
                                start = Offset(cursorX, baseline + 1.5.dp.toPx()),
                                end = Offset(cursorX + width, baseline + 1.5.dp.toPx()),
                                strokeWidth = 1.dp.toPx(),
                            )
                        }
                        cursorX += width
                    }

                    // Draw live cursor + optimistic echo at real PTY cursorRow/cursorCol
                    if (idx == snapshot.cursorRow) {
                        var cx = snapshot.cursorCol * charWidth
                        if (snapshot.optimisticEcho.isNotEmpty()) {
                            textPaint.color = p.toneWorking.toArgb()
                            val echoW = textPaint.measureText(snapshot.optimisticEcho)
                            drawIntoCanvas { canvas ->
                                canvas.nativeCanvas.drawText(snapshot.optimisticEcho, cx, baseline, textPaint)
                            }
                            cx += echoW
                        }
                        drawRect(
                            color = p.toneWorking.copy(alpha = cursorAlpha),
                            topLeft = Offset(cx, topY + 1.dp.toPx()),
                            size = Size(charWidth * 0.85f, lineHeight - 2.dp.toPx()),
                        )
                    }
                }
            }
        }

        AnimatedVisibility(
            visible = scrollOffsetPx > 36f,
            modifier = Modifier.align(Alignment.BottomEnd).padding(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .meniscusGlass(RoundedCornerShape(999.dp), elevation = 6.dp)
                    .clickable { scrollOffsetPx = 0f }
                    .padding(horizontal = 12.dp, vertical = 6.dp),
            ) {
                Text("↓ Live", color = p.ink, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        AnimatedVisibility(
            visible = showZoomPill,
            modifier = Modifier.align(Alignment.TopEnd).padding(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .meniscusGlass(RoundedCornerShape(999.dp), elevation = 6.dp)
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text(
                    text = "${fontSizeSp.roundToInt()}sp",
                    color = p.ink,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Bold,
                    fontFamily = FontFamily.Monospace,
                )
            }
        }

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
