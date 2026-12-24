package dev.reflex.phone.ui

import android.animation.ValueAnimator
import android.graphics.Paint
import android.graphics.Path
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlin.math.*

@Composable
internal fun ReelAudioArtwork(playback: ReelPlayback, media: FeedMediaModel, preview: Boolean) {
    val palette = LocalMeniscus.current
    val moving = playback.playing && ValueAnimator.areAnimatorsEnabled()
    var time by remember(playback) { mutableDoubleStateOf(0.0) }
    var level by remember(playback) { mutableDoubleStateOf(0.0) }
    LaunchedEffect(playback, moving) {
        if (!moving) {
            time = 0.0
            level = 0.0
            return@LaunchedEffect
        }
        var lastSample = 0L
        var last = 0L
        while (true) withFrameNanos { now ->
            if (now - last >= 32_000_000L) {
                last = now
                time = now / 1e9
            }
            if (now - lastSample >= 85_000_000L) {
                lastSample = now
                val next = playback.meter.level
                level += (next - level) * if (next > level) 0.8 else 0.32
            }
        }
    }
    val layers = remember { Array(8) { Path() } }
    val paint = remember(palette.ink) { Paint(Paint.ANTI_ALIAS_FLAG).apply { color = palette.ink.toArgb() } }
    BoxWithConstraints(Modifier.fillMaxSize().background(palette.canvasBg), contentAlignment = Alignment.Center) {
        val diameter = minOf(maxWidth * .62f, maxHeight * (if (preview) .75f else .34f), 230.dp)
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Canvas(Modifier.size(diameter)) {
                // Same projection and eight brightness bands as AudioOrb.tsx.
                val t = time
                val energy = level
                layers.forEach { it.rewind() }
                for (row in 1 until 40) {
                    val latitude = row * PI / 40
                    val y = cos(latitude)
                    val ring = sin(latitude)
                    val count = max(4, (76 * ring).toInt())
                    val ripple = sin(y * 7 - t * 2.4)
                    for (col in 0 until count) {
                        val angle = col * 2 * PI / count + t * .32 + y * .6
                        val x = ring * cos(angle)
                        val z = ring * sin(angle)
                        val r = 88 + energy * 9 + (3 + energy * 9) * ripple * sin(2 * angle + t)
                        val light = (.48 + z * .44 - x * .24 - y * .18).coerceIn(0.0, 1.0)
                        layers[(light * 7).toInt()].addCircle(
                            (110 + r * (.94 * x - .34 * y)).toFloat(),
                            (110 + r * (.34 * x + .94 * y)).toFloat(),
                            (.425 + light * 1.125).toFloat(), Path.Direction.CW)
                    }
                }
                drawIntoCanvas {
                    val canvas = it.nativeCanvas
                    canvas.save()
                    canvas.scale(size.width / 220f, size.height / 220f)
                    layers.forEachIndexed { i, path ->
                        paint.alpha = ((.09 + i * .13) * 255).roundToInt()
                        canvas.drawPath(path, paint)
                    }
                    canvas.restore()
                }
            }
            if (!preview) {
                Text(media.displayPath.ifBlank { media.path }.substringAfterLast('/'), color = palette.ink,
                    modifier = Modifier.padding(horizontal = 26.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                var seconds by remember(playback) { mutableLongStateOf(0L) }
                LaunchedEffect(playback, playback.playing) {
                    do {
                        seconds = (playback.player?.currentPosition ?: 0L) / 1000
                        delay(250)
                    } while (playback.playing)
                }
                val action = if (playback.wantsPlay) "Pause" else "Play"
                Text("$action  ·  ${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}", color = palette.inkMuted)
            }
        }
    }
}
