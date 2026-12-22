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
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.ui.draw.clip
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
import kotlin.math.roundToInt

/**
 * Native Jetpack Compose Canvas ANSI Terminal renderer.
 * - Full ANSI color span painting with crisp monospace typography
 * - Optimistic Echo prediction highlight until remote daemon confirms
 * - Vertical inertia scroll, pinch-to-zoom font scaling (9sp..22sp), long-press line selection & copy
 */
@Composable
fun ReflexTerminalCanvas(
    snapshot: TerminalGridSnapshot,
    modifier: Modifier = Modifier,
    onTapFocus: () -> Unit = {},
) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    val density = LocalDensity.current
    val clipboard = LocalClipboardManager.current
    val reduce = LocalReduceMotion.current

    var fontSizeSp by remember { mutableFloatStateOf(10.6f) }
    var scrollOffsetPx by remember { mutableFloatStateOf(0f) }
    var selectedLineIdx by remember { mutableStateOf<Int?>(null) }
    var showZoomPill by remember { mutableStateOf(false) }

    LaunchedEffect(showZoomPill, fontSizeSp) {
        if (showZoomPill) {
            delay(1400)
            showZoomPill = false
        }
    }

    // Cursor blink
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

    val allLines = remember(snapshot) {
        val promptSpans = buildList {
            add(AnsiSpan(snapshot.promptPrefix, fg = Color(0xFF40D187), bold = true))
            if (snapshot.inputLine.isNotEmpty()) {
                add(AnsiSpan(snapshot.inputLine, fg = Color(0xFFF4F5F8)))
            }
            if (snapshot.optimisticEcho.isNotEmpty()) {
                add(
                    AnsiSpan(
                        text = snapshot.optimisticEcho,
                        fg = Color(0xFF9AC0FF),
                        underline = true,
                    ),
                )
            }
        }
        snapshot.lines + TerminalLine(id = -1, spans = promptSpans)
    }

    val bgColor = if (p.isDark) Color(0xFF0A0C10) else Color(0xFF12151C)
    val defaultFg = Color(0xFFF0F2F7)

    Box(
        modifier = modifier
            .background(bgColor)
            .pointerInput(Unit) {
                detectTransformGestures { _, pan, zoom, _ ->
                    if (zoom != 1f) {
                        fontSizeSp = (fontSizeSp * zoom).coerceIn(9f, 22f)
                        showZoomPill = true
                    }
                    scrollOffsetPx = (scrollOffsetPx + pan.y).coerceIn(0f, 1200f)
                }
            }
            .pointerInput(allLines, fontSizeSp, scrollOffsetPx) {
                detectTapGestures(
                    onTap = {
                        selectedLineIdx = null
                        onTapFocus()
                    },
                    onLongPress = { offset ->
                        view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                        val lineH = with(density) { (fontSizeSp * 1.48f).sp.toPx() }
                        val totalH = allLines.size * lineH
                        val startY = (size.height - totalH - with(density) { 18.dp.toPx() }).coerceAtMost(with(density) { 14.dp.toPx() }) + scrollOffsetPx
                        val idx = ((offset.y - startY) / lineH).toInt()
                        if (idx in allLines.indices) {
                            selectedLineIdx = idx
                        }
                    },
                )
            },
    ) {
        Canvas(modifier = Modifier.fillMaxSize().padding(horizontal = 10.dp, vertical = 8.dp)) {
            val fontPx = with(density) { fontSizeSp.sp.toPx() }
            textPaint.textSize = fontPx
            boldPaint.textSize = fontPx
            val fm = textPaint.fontMetrics
            val lineHeight = fontPx * 1.48f
            val charWidth = textPaint.measureText("M")

            val totalHeight = allLines.size * lineHeight
            val baseStartY = if (totalHeight > size.height) {
                size.height - totalHeight + scrollOffsetPx
            } else {
                0f
            }

            allLines.forEachIndexed { idx, line ->
                val topY = baseStartY + idx * lineHeight
                if (topY + lineHeight < -lineHeight || topY > size.height + lineHeight) return@forEachIndexed
                val baseline = topY - fm.ascent

                if (selectedLineIdx == idx) {
                    drawRect(
                        color = p.toneWorking.copy(alpha = 0.28f),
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
                            color = p.toneWorking.copy(alpha = 0.85f),
                            start = Offset(cursorX, baseline + 2.dp.toPx()),
                            end = Offset(cursorX + width, baseline + 2.dp.toPx()),
                            strokeWidth = 1.5.dp.toPx(),
                        )
                    }
                    cursorX += width
                }

                // Active prompt cursor block on the last row
                if (idx == allLines.lastIndex) {
                    drawRect(
                        color = p.toneWorking.copy(alpha = cursorAlpha),
                        topLeft = Offset(cursorX + 1.dp.toPx(), topY + 1.dp.toPx()),
                        size = Size(charWidth * 0.85f, lineHeight - 3.dp.toPx()),
                    )
                }
            }
        }

        // Scrollback return pill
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

        // Pinch-to-zoom font HUD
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

        // Long-press selection Copy Bar
        selectedLineIdx?.let { idx ->
            val rawLine = allLines.getOrNull(idx)?.spans?.joinToString("") { it.text }.orEmpty()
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
