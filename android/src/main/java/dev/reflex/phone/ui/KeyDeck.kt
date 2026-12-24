package dev.reflex.phone.ui

import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardReturn
import androidx.compose.material.icons.automirrored.rounded.VolumeDown
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.Apps
import androidx.compose.material.icons.rounded.Backspace
import androidx.compose.material.icons.rounded.BrightnessHigh
import androidx.compose.material.icons.rounded.BrightnessLow
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.Dashboard
import androidx.compose.material.icons.rounded.FastForward
import androidx.compose.material.icons.rounded.FastRewind
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.TouchApp
import androidx.compose.material.icons.rounded.ViewAgenda
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.Popup
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin

// ---------------------------------------------------------------------------
// Pure Kotlin KeyDeck Modifier State Machine & Encoders (Unit-Tested)
// Aligned strictly with frontend/src/keyboard/transitions.ts & layout.ts
// ---------------------------------------------------------------------------

enum class ModMode { OFF, ONE_SHOT, LOCKED }

enum class ModKey(val symbol: String, val label: String) {
    SHIFT("⇧", "shift"),
    CONTROL("^", "control"),
    OPTION("⌥", "option"),
    COMMAND("⌘", "command"),
    FN("🌐", "fn"),
    CAPS("⇪", "caps lock"),
}

@Immutable
data class KeyDeckModifiers(
    val shift: ModMode = ModMode.OFF,
    val control: ModMode = ModMode.OFF,
    val option: ModMode = ModMode.OFF,
    val command: ModMode = ModMode.OFF,
    val fn: ModMode = ModMode.OFF,
    val caps: ModMode = ModMode.OFF,
) {
    val isShiftEffective: Boolean get() = shift != ModMode.OFF || caps != ModMode.OFF
    val isFnActive: Boolean get() = fn != ModMode.OFF
    val hasNonShiftModifier: Boolean get() = control != ModMode.OFF || option != ModMode.OFF || command != ModMode.OFF || fn != ModMode.OFF

    fun modeOf(key: ModKey): ModMode = when (key) {
        ModKey.SHIFT -> shift
        ModKey.CONTROL -> control
        ModKey.OPTION -> option
        ModKey.COMMAND -> command
        ModKey.FN -> fn
        ModKey.CAPS -> caps
    }
}

object KeyDeckTransitions {
    private fun cycleStandard(m: ModMode): ModMode = when (m) {
        ModMode.OFF -> ModMode.ONE_SHOT
        ModMode.ONE_SHOT -> ModMode.LOCKED
        ModMode.LOCKED -> ModMode.OFF
    }

    private fun cycleShift(m: ModMode): ModMode = when (m) {
        ModMode.OFF -> ModMode.ONE_SHOT
        ModMode.ONE_SHOT -> ModMode.OFF
        ModMode.LOCKED -> ModMode.OFF
    }

    private fun consumeOneShot(m: ModMode): ModMode = if (m == ModMode.ONE_SHOT) ModMode.OFF else m

    fun tap(state: KeyDeckModifiers, key: ModKey): KeyDeckModifiers = when (key) {
        ModKey.SHIFT -> state.copy(shift = cycleShift(state.shift))
        ModKey.CONTROL -> state.copy(control = cycleStandard(state.control))
        ModKey.OPTION -> state.copy(option = cycleStandard(state.option))
        ModKey.COMMAND -> state.copy(command = cycleStandard(state.command))
        ModKey.FN -> state.copy(fn = cycleStandard(state.fn))
        ModKey.CAPS -> state.copy(caps = if (state.caps == ModMode.LOCKED) ModMode.OFF else ModMode.LOCKED)
    }

    fun holdShift(state: KeyDeckModifiers): KeyDeckModifiers = state.copy(shift = ModMode.LOCKED)

    fun consume(state: KeyDeckModifiers): KeyDeckModifiers = state.copy(
        shift = consumeOneShot(state.shift),
        control = consumeOneShot(state.control),
        option = consumeOneShot(state.option),
        command = consumeOneShot(state.command),
        fn = consumeOneShot(state.fn),
        // Caps stays locked until explicitly toggled
    )

    fun reset(): KeyDeckModifiers = KeyDeckModifiers()
}

object KeyDeckEncoder {
    private const val ESC = "\u001b"
    private const val TAB = "\t"
    private const val BACKSPACE = "\u007f"
    private const val CR = "\r"

    private fun modifierParameter(mods: KeyDeckModifiers): Int =
        1 + (if (mods.shift != ModMode.OFF) 1 else 0) +
            (if (mods.option != ModMode.OFF) 2 else 0) +
            (if (mods.control != ModMode.OFF) 4 else 0) +
            (if (mods.command != ModMode.OFF) 8 else 0)

    fun functionKey(n: Int): String = when (n) {
        in 1..4 -> "${ESC}O${"PQRS"[n - 1]}"
        in 5..12 -> "$ESC[${listOf(15, 17, 18, 19, 20, 21, 23, 24)[n - 5]}~"
        else -> ""
    }

    fun shortcutBytes(key: String, held: Set<ModKey>): String {
        val mods = held.fold(KeyDeckModifiers(), KeyDeckTransitions::tap)
        val raw = when (key) {
            "esc", "tab", "return" -> return encodeTerminalSpecial(key, mods)
            "delete" -> return encodeTerminalSpecial("backspace", mods)
            "Space" -> " "
            "←" -> "$ESC[D"
            "↑" -> "$ESC[A"
            "↓" -> "$ESC[B"
            "→" -> "$ESC[C"
            "Home" -> "$ESC[H"
            "End" -> "$ESC[F"
            "PgUp" -> "$ESC[5~"
            "PgDn" -> "$ESC[6~"
            else -> if (key.startsWith("F") && key.length > 1) {
                functionKey(key.drop(1).toInt())
            } else key.lowercase()
        }
        val index = "1234567890-=".indexOf(raw)
        val shifted = if (index >= 0) "!@#$%^&*()_+"[index].toString() else null
        return encodeTerminalChar(raw, shifted, mods)
    }

    fun hardwareInput(event: KeyEvent): String? {
        fun mode(active: Boolean) = if (active) ModMode.ONE_SHOT else ModMode.OFF
        val mods = KeyDeckModifiers(
            shift = mode(event.isShiftPressed), control = mode(event.isCtrlPressed),
            option = mode(event.isAltPressed), command = mode(event.isMetaPressed),
            fn = mode(event.isFunctionPressed),
        )
        val raw = when (event.keyCode) {
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> return encodeTerminalSpecial("return", mods)
            KeyEvent.KEYCODE_TAB -> return encodeTerminalSpecial("tab", mods)
            KeyEvent.KEYCODE_ESCAPE -> return ESC
            KeyEvent.KEYCODE_DEL -> return encodeTerminalSpecial("backspace", mods)
            KeyEvent.KEYCODE_DPAD_UP -> "$ESC[A"
            KeyEvent.KEYCODE_DPAD_DOWN -> "$ESC[B"
            KeyEvent.KEYCODE_DPAD_RIGHT -> "$ESC[C"
            KeyEvent.KEYCODE_DPAD_LEFT -> "$ESC[D"
            KeyEvent.KEYCODE_MOVE_HOME -> "$ESC[H"
            KeyEvent.KEYCODE_MOVE_END -> "$ESC[F"
            KeyEvent.KEYCODE_PAGE_UP -> "$ESC[5~"
            KeyEvent.KEYCODE_PAGE_DOWN -> "$ESC[6~"
            KeyEvent.KEYCODE_INSERT -> "$ESC[2~"
            KeyEvent.KEYCODE_FORWARD_DEL -> "$ESC[3~"
            in KeyEvent.KEYCODE_F1..KeyEvent.KEYCODE_F12 -> functionKey(event.keyCode - KeyEvent.KEYCODE_F1 + 1)
            else -> {
                val code = event.getUnicodeChar(event.metaState and
                    (KeyEvent.META_SHIFT_ON or KeyEvent.META_CAPS_LOCK_ON or KeyEvent.META_NUM_LOCK_ON))
                if (code < 32 || !Character.isValidCodePoint(code)) return null
                return encodeTerminalChar(String(Character.toChars(code)), null, mods.copy(shift = ModMode.OFF))
            }
        }
        return encodeTerminalChar(raw, null, mods)
    }

    fun encodeTerminalChar(raw: String, shiftedAlternate: String?, mods: KeyDeckModifiers): String {
        val key = if (mods.fn == ModMode.OFF) raw else when (raw) {
            "$ESC[A" -> "$ESC[5~"
            "$ESC[B" -> "$ESC[6~"
            "$ESC[C" -> "$ESC[F"
            "$ESC[D" -> "$ESC[H"
            else -> raw
        }
        if (key == TAB) return if (mods.shift != ModMode.OFF) "$ESC[Z" else TAB
        if (key.startsWith(ESC) && key.length >= 3) {
            // Preserve the existing single-modifier shell editing shortcuts.
            val m = modifierParameter(mods)
            if (m == 1) return key
            if (m == 9 && (key == "$ESC[D" || key == "$ESC[A")) return "\u0001"
            if (m == 9 && (key == "$ESC[C" || key == "$ESC[B")) return "\u0005"
            if (m == 3 || m == 5) {
                if (key == "$ESC[D") return "${ESC}b"
                if (key == "$ESC[C") return "${ESC}f"
            }
            return when {
                key.last() == '~' -> "${key.dropLast(1)};${m}~"
                key.last() in "ABCDFHPQRS" -> "$ESC[1;$m${key.last()}"
                else -> key
            }
        }

        val activeCtrl = mods.control != ModMode.OFF
        val activeMeta = mods.option != ModMode.OFF || mods.command != ModMode.OFF
        val activeShift = (mods.shift != ModMode.OFF) xor (mods.caps != ModMode.OFF && raw.singleOrNull()?.isLetter() == true)

        var base = if (activeShift && shiftedAlternate != null && !activeCtrl) shiftedAlternate else raw
        if (activeCtrl && base.length == 1) {
            val c = base[0]
            base = when {
                c in 'a'..'z' || c in 'A'..'Z' -> (c.code and 0x1f).toChar().toString()
                c == '[' || c == '3' -> ESC
                c == '\\' || c == '4' -> "\u001c"
                c == ']' || c == '5' -> "\u001d"
                c == '^' || c == '6' -> "\u001e"
                c == '_' || c == '/' || c == '7' -> "\u001f"
                c == ' ' -> "\u0000"
                else -> base
            }
        } else if (activeShift && base.length == 1 && base[0] in 'a'..'z') {
            base = base.uppercase()
        }
        return if (activeMeta) ESC + base else base
    }

    fun encodeTerminalSpecial(action: String, mods: KeyDeckModifiers, kittyFlags: Int = 1): String = when (action) {
        "backspace" -> when {
            mods.fn != ModMode.OFF -> encodeTerminalChar("$ESC[3~", null, mods)
            mods.command != ModMode.OFF -> "\u0015"
            mods.option != ModMode.OFF -> ESC + BACKSPACE
            else -> BACKSPACE
        }
        "return" -> {
            val hasMod = mods.shift != ModMode.OFF || mods.option != ModMode.OFF || mods.control != ModMode.OFF || mods.command != ModMode.OFF
            if (hasMod && (kittyFlags and 1) != 0) {
                "$ESC[13;${modifierParameter(mods)}u"
            } else if (hasMod) {
                ESC + CR
            } else {
                CR
            }
        }
        "esc" -> ESC
        "tab" -> encodeTerminalChar(TAB, null, mods)
        else -> ""
    }

    fun formatDesktopChord(label: String, mods: KeyDeckModifiers): String {
        val prefix = buildString {
            if (mods.fn != ModMode.OFF) append("fn ")
            if (mods.control != ModMode.OFF) append("⌃")
            if (mods.option != ModMode.OFF) append("⌥")
            if (mods.shift != ModMode.OFF) append("⇧")
            if (mods.command != ModMode.OFF) append("⌘")
        }
        return prefix + label
    }
}

// ---------------------------------------------------------------------------
// Declarative KeyDeck Layout Schema (Compact 5-Row, Symbol Layer 2, Full 6-Row)
// ---------------------------------------------------------------------------

enum class KeyKind { ALPHA, DUAL, MOD, UTILITY, SPACE, MEDIA, RETURN }

@Immutable
data class KeySpec(
    val id: String,
    val primary: String,
    val secondary: String? = null,
    val fnLabel: String? = null,
    val cornerHint: String? = null,
    val cornerOutput: String? = null,
    val weight: Float = 1f,
    val kind: KeyKind = KeyKind.ALPHA,
    val modKey: ModKey? = null,
    val action: String? = null,
    val output: String = primary,
)

object KeyDeckLayouts {
    // Compact Portrait Layer 1 — Exact 5-row spec (§3.2)
    val portraitRow1 = listOf(
        KeySpec("p-grave", "`", "~", kind = KeyKind.DUAL),
        KeySpec("p-1", "1", "!", kind = KeyKind.DUAL),
        KeySpec("p-2", "2", "@", kind = KeyKind.DUAL),
        KeySpec("p-3", "3", "#", kind = KeyKind.DUAL),
        KeySpec("p-4", "4", "$", kind = KeyKind.DUAL),
        KeySpec("p-5", "5", "%", kind = KeyKind.DUAL),
        KeySpec("p-6", "6", "^", kind = KeyKind.DUAL),
        KeySpec("p-7", "7", "&", kind = KeyKind.DUAL),
        KeySpec("p-8", "8", "*", kind = KeyKind.DUAL),
        KeySpec("p-9", "9", "(", cornerHint = "-", cornerOutput = "-", kind = KeyKind.DUAL),
        KeySpec("p-0", "0", ")", cornerHint = "=", cornerOutput = "=", kind = KeyKind.DUAL),
    )

    val portraitRow2 = listOf(
        KeySpec("p-tab", "⇥", action = "tab", output = "\t", kind = KeyKind.UTILITY),
        KeySpec("p-q", "q"),
        KeySpec("p-w", "w"),
        KeySpec("p-e", "e"),
        KeySpec("p-r", "r"),
        KeySpec("p-t", "t"),
        KeySpec("p-y", "y"),
        KeySpec("p-u", "u"),
        KeySpec("p-i", "i"),
        KeySpec("p-o", "o", cornerHint = "[]", cornerOutput = "["),
        KeySpec("p-p", "p", cornerHint = "\\", cornerOutput = "\\"),
    )

    val portraitRow3 = listOf(
        KeySpec("p-caps", "⇪", weight = 1.35f, kind = KeyKind.MOD, modKey = ModKey.CAPS),
        KeySpec("p-a", "a"),
        KeySpec("p-s", "s"),
        KeySpec("p-d", "d"),
        KeySpec("p-f", "f"),
        KeySpec("p-g", "g"),
        KeySpec("p-h", "h"),
        KeySpec("p-j", "j"),
        KeySpec("p-k", "k", cornerHint = ";", cornerOutput = ";"),
        KeySpec("p-l", "l", weight = 1.15f, cornerHint = "'", cornerOutput = "'"),
    )

    val portraitRow4 = listOf(
        KeySpec("p-shift", "⇧", weight = 1.35f, kind = KeyKind.MOD, modKey = ModKey.SHIFT),
        KeySpec("p-z", "z"),
        KeySpec("p-x", "x"),
        KeySpec("p-c", "c"),
        KeySpec("p-v", "v"),
        KeySpec("p-b", "b"),
        KeySpec("p-n", "n", cornerHint = ",", cornerOutput = ","),
        KeySpec("p-m", "m", cornerHint = "./", cornerOutput = "."),
        KeySpec("p-del", "⌫", weight = 1.75f, kind = KeyKind.UTILITY, action = "backspace", output = "\u007f"),
    )

    val portraitRow5 = listOf(
        KeySpec("p-esc", "esc", cornerHint = "#+", weight = 1.05f, kind = KeyKind.UTILITY, action = "esc", output = "\u001b"),
        KeySpec("p-ctrl", "^", cornerHint = "fn", weight = 1.0f, kind = KeyKind.MOD, modKey = ModKey.CONTROL),
        KeySpec("p-opt", "⌥", cornerHint = "123", weight = 1.0f, kind = KeyKind.MOD, modKey = ModKey.OPTION),
        KeySpec("p-cmd", "⌘", weight = 1.1f, kind = KeyKind.MOD, modKey = ModKey.COMMAND),
        KeySpec("p-space", "space", weight = 3.45f, kind = KeyKind.SPACE, output = " "),
        KeySpec("p-ret", "return", weight = 1.8f, kind = KeyKind.RETURN, action = "return", output = "\r"),
    )

    val portraitLayer1 = listOf(portraitRow1, portraitRow2, portraitRow3, portraitRow4, portraitRow5)

    // Compact Portrait Layer 2 — Symbols, F-keys & Arrows (§3.2 Path 2)
    val portraitLayer2 = listOf(
        listOf("`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/").mapIndexed { i, ch ->
            KeySpec("s1-$i", ch, kind = KeyKind.ALPHA, output = ch)
        },
        listOf("~", "_", "+", "{", "}", "|", ":", "\"", "<", ">", "?").mapIndexed { i, ch ->
            KeySpec("s2-$i", ch, kind = KeyKind.ALPHA, output = ch)
        },
        (1..10).map { n -> KeySpec("sf-$n", "F$n", kind = KeyKind.UTILITY, output = KeyDeckEncoder.functionKey(n)) },
        listOf(
            KeySpec("sf-11", "F11", kind = KeyKind.UTILITY, output = "\u001b[23~"),
            KeySpec("sf-12", "F12", kind = KeyKind.UTILITY, output = "\u001b[24~"),
            KeySpec("sn-hm", "Home", kind = KeyKind.UTILITY, output = "\u001b[H"),
            KeySpec("sn-pu", "PgUp", kind = KeyKind.UTILITY, output = "\u001b[5~"),
            KeySpec("sn-pd", "PgDn", kind = KeyKind.UTILITY, output = "\u001b[6~"),
            KeySpec("sn-en", "End", kind = KeyKind.UTILITY, output = "\u001b[F"),
            KeySpec("sn-lt", "←", kind = KeyKind.UTILITY, output = "\u001b[D"),
            KeySpec("sn-up", "↑", kind = KeyKind.UTILITY, output = "\u001b[A"),
            KeySpec("sn-dn", "↓", kind = KeyKind.UTILITY, output = "\u001b[B"),
            KeySpec("sn-rt", "→", kind = KeyKind.UTILITY, output = "\u001b[C"),
            KeySpec("sn-fd", "⌦", kind = KeyKind.UTILITY, output = "\u001b[3~"),
        ),
        listOf(
            KeySpec("s-abc", "ABC", weight = 1.3f, kind = KeyKind.UTILITY, action = "toggle_layer"),
            KeySpec("s-ctrl", "^", weight = 1.0f, kind = KeyKind.MOD, modKey = ModKey.CONTROL),
            KeySpec("s-opt", "⌥", weight = 1.0f, kind = KeyKind.MOD, modKey = ModKey.OPTION),
            KeySpec("s-cmd", "⌘", weight = 1.1f, kind = KeyKind.MOD, modKey = ModKey.COMMAND),
            KeySpec("s-shift", "⇧", kind = KeyKind.MOD, modKey = ModKey.SHIFT),
            KeySpec("s-space", "space", weight = 2.2f, kind = KeyKind.SPACE, output = " "),
            KeySpec("s-ret", "return", weight = 1.8f, kind = KeyKind.RETURN, action = "return", output = "\r"),
        ),
    )

    // Full 6-Row Clamshell / Foldable / Landscape Layout (§3.3)
    val clamshellRow0 = listOf(
        KeySpec("c-esc", "esc", fnLabel = "esc", weight = 1.15f, kind = KeyKind.MEDIA, action = "esc", output = "\u001b"),
        KeySpec("c-f1", "🔅", fnLabel = "F1", kind = KeyKind.MEDIA, action = "media_bright_down"),
        KeySpec("c-f2", "🔆", fnLabel = "F2", kind = KeyKind.MEDIA, action = "media_bright_up"),
        KeySpec("c-f3", "◫", fnLabel = "F3", kind = KeyKind.MEDIA, action = "mission_control"),
        KeySpec("c-f4", "🔍", fnLabel = "F4", kind = KeyKind.MEDIA, action = "spotlight"),
        KeySpec("c-f5", "🎙", fnLabel = "F5", kind = KeyKind.MEDIA, action = "dictation"),
        KeySpec("c-f6", "🌙", fnLabel = "F6", kind = KeyKind.MEDIA, action = "focus_dnd"),
        KeySpec("c-f7", "⏪", fnLabel = "F7", kind = KeyKind.MEDIA, action = "media_prev"),
        KeySpec("c-f8", "⏯", fnLabel = "F8", kind = KeyKind.MEDIA, action = "media_play"),
        KeySpec("c-f9", "⏩", fnLabel = "F9", kind = KeyKind.MEDIA, action = "media_next"),
        KeySpec("c-f10", "🔇", fnLabel = "F10", kind = KeyKind.MEDIA, action = "media_mute"),
        KeySpec("c-f11", "🔉", fnLabel = "F11", kind = KeyKind.MEDIA, action = "media_vol_down"),
        KeySpec("c-f12", "🔊", fnLabel = "F12", kind = KeyKind.MEDIA, action = "media_vol_up"),
    )

    // A terminal cannot act on desktop media actions. Give it real function keys.
    val terminalRow0 = clamshellRow0.mapIndexed { index, spec ->
        spec.copy(
            primary = requireNotNull(spec.fnLabel),
            kind = KeyKind.UTILITY,
            action = null,
            output = if (index == 0) spec.output else KeyDeckEncoder.functionKey(index),
        )
    }

    val clamshellRow1 = listOf(
        KeySpec("c-grv", "`", "~", kind = KeyKind.DUAL),
        KeySpec("c-1", "1", "!", kind = KeyKind.DUAL),
        KeySpec("c-2", "2", "@", kind = KeyKind.DUAL),
        KeySpec("c-3", "3", "#", kind = KeyKind.DUAL),
        KeySpec("c-4", "4", "$", kind = KeyKind.DUAL),
        KeySpec("c-5", "5", "%", kind = KeyKind.DUAL),
        KeySpec("c-6", "6", "^", kind = KeyKind.DUAL),
        KeySpec("c-7", "7", "&", kind = KeyKind.DUAL),
        KeySpec("c-8", "8", "*", kind = KeyKind.DUAL),
        KeySpec("c-9", "9", "(", kind = KeyKind.DUAL),
        KeySpec("c-0", "0", ")", kind = KeyKind.DUAL),
        KeySpec("c-min", "-", "_", kind = KeyKind.DUAL),
        KeySpec("c-eq", "=", "+", kind = KeyKind.DUAL),
        KeySpec("c-del", "delete", weight = 1.65f, kind = KeyKind.UTILITY, action = "backspace", output = "\u007f"),
    )

    val clamshellRow2 = listOf(
        KeySpec("c-tab", "tab", weight = 1.45f, kind = KeyKind.UTILITY, action = "tab", output = "\t"),
        KeySpec("c-q", "Q", output = "q"),
        KeySpec("c-w", "W", output = "w"),
        KeySpec("c-e", "E", output = "e"),
        KeySpec("c-r", "R", output = "r"),
        KeySpec("c-t", "T", output = "t"),
        KeySpec("c-y", "Y", output = "y"),
        KeySpec("c-u", "U", output = "u"),
        KeySpec("c-i", "I", output = "i"),
        KeySpec("c-o", "O", output = "o"),
        KeySpec("c-p", "P", output = "p"),
        KeySpec("c-lb", "[", "{", kind = KeyKind.DUAL),
        KeySpec("c-rb", "]", "}", kind = KeyKind.DUAL),
        KeySpec("c-bs", "\\", "|", weight = 1.15f, kind = KeyKind.DUAL),
    )

    val clamshellRow3 = listOf(
        KeySpec("c-caps", "caps lock", weight = 1.70f, kind = KeyKind.MOD, modKey = ModKey.CAPS),
        KeySpec("c-a", "A", output = "a"),
        KeySpec("c-s", "S", output = "s"),
        KeySpec("c-d", "D", output = "d"),
        KeySpec("c-f", "F", output = "f"),
        KeySpec("c-g", "G", output = "g"),
        KeySpec("c-h", "H", output = "h"),
        KeySpec("c-j", "J", output = "j"),
        KeySpec("c-k", "K", output = "k"),
        KeySpec("c-l", "L", output = "l"),
        KeySpec("c-sc", ";", ":", kind = KeyKind.DUAL),
        KeySpec("c-qt", "'", "\"", kind = KeyKind.DUAL),
        KeySpec("c-ret", "return", weight = 1.80f, kind = KeyKind.RETURN, action = "return", output = "\r"),
    )

    val clamshellRow4 = listOf(
        KeySpec("c-shl", "⇧", weight = 2.15f, kind = KeyKind.MOD, modKey = ModKey.SHIFT),
        KeySpec("c-z", "Z", output = "z"),
        KeySpec("c-x", "X", output = "x"),
        KeySpec("c-c", "C", output = "c"),
        KeySpec("c-v", "V", output = "v"),
        KeySpec("c-b", "B", output = "b"),
        KeySpec("c-n", "N", output = "n"),
        KeySpec("c-m", "M", output = "m"),
        KeySpec("c-cm", ",", "<", kind = KeyKind.DUAL),
        KeySpec("c-dt", ".", ">", kind = KeyKind.DUAL),
        KeySpec("c-sl", "/", "?", kind = KeyKind.DUAL),
        KeySpec("c-shr", "⇧", weight = 2.15f, kind = KeyKind.MOD, modKey = ModKey.SHIFT),
    )

    val clamshellRow5Leading = listOf(
        KeySpec("c-fn", "🌐", weight = 1.0f, kind = KeyKind.MOD, modKey = ModKey.FN),
        KeySpec("c-ctrl", "^", weight = 1.0f, kind = KeyKind.MOD, modKey = ModKey.CONTROL),
        KeySpec("c-optl", "⌥", weight = 1.0f, kind = KeyKind.MOD, modKey = ModKey.OPTION),
        KeySpec("c-cmdl", "⌘", weight = 1.25f, kind = KeyKind.MOD, modKey = ModKey.COMMAND),
        KeySpec("c-spc", "", weight = 5.0f, kind = KeyKind.SPACE, output = " "),
        KeySpec("c-cmdr", "⌘", weight = 1.25f, kind = KeyKind.MOD, modKey = ModKey.COMMAND),
        KeySpec("c-optr", "⌥", weight = 1.0f, kind = KeyKind.MOD, modKey = ModKey.OPTION),
    )
}

// ---------------------------------------------------------------------------
// Dictation State & KeyDeck Composable
// ---------------------------------------------------------------------------

@Immutable
data class DictationState(
    val active: Boolean = false,
    val transcript: String = "",
    val language: String = "English",
    val history: List<String> = emptyList(),
)

enum class KeyDeckMode { TERMINAL, DESKTOP }

@Composable
fun ReflexKeyDeck(
    mode: KeyDeckMode,
    fullClamshell: Boolean,
    focusedApp: MacAppContext,
    customShortcuts: List<ShortcutSpec>,
    dictation: DictationState,
    micPassthroughLive: Boolean,
    keyboardScale: String = "normal",
    keyCalloutPopup: Boolean = true,
    hapticsEnabled: Boolean = true,
    keyRepeatEnabled: Boolean = true,
    showCornerFlicks: Boolean = false,
    hardwareUppercaseClamshell: Boolean = true,
    onEmitOutput: (label: String, encoded: String, isDesktopAction: Boolean) -> Unit,
    onShortcutTap: (ShortcutSpec) -> Unit,
    onPasteClipboard: () -> Unit = {},
    onAddShortcut: (ShortcutSpec) -> Unit,
    onStartDictation: () -> Unit,
    onCancelDictation: () -> Unit,
    onCommitDictation: (sendReturn: Boolean) -> Unit,
    onCycleDictationLanguage: () -> Unit,
    onToggleMacMic: () -> Unit,
    onSelectApp: (String) -> Unit = {},
    onToggleTrackpadOrDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    initialModifiers: KeyDeckModifiers = KeyDeckModifiers(),
    demoHighlightKeyId: String? = null,
) {
    val p = LocalMeniscus.current
    val view = LocalView.current
    val reduce = LocalReduceMotion.current

    var mods by remember { mutableStateOf(initialModifiers) }
    var symbolLayer by remember { mutableStateOf(false) }
    var showShortcutBuilder by remember { mutableStateOf(false) }
    var showMicMenu by remember { mutableStateOf(false) }
    var showOverflowMenu by remember { mutableStateOf(false) }

    val portraitRowHeight = when (keyboardScale) {
        "compact" -> 37.dp
        "tall" -> 50.dp
        else -> 43.dp
    }
    val clamshellRowHeight = when (keyboardScale) {
        "compact" -> 33.dp
        "tall" -> 44.dp
        else -> 38.dp
    }

    fun haptic(constant: Int) {
        if (hapticsEnabled) {
            view.performHapticFeedback(constant)
        }
    }

    fun triggerKey(spec: KeySpec, useCorner: Boolean = false) {
        if (spec.action == "toggle_layer") {
            symbolLayer = !symbolLayer
            haptic(HapticFeedbackConstants.VIRTUAL_KEY)
            return
        }
        if (spec.modKey != null) {
            mods = KeyDeckTransitions.tap(mods, spec.modKey)
            haptic(HapticFeedbackConstants.VIRTUAL_KEY)
            return
        }
        haptic(HapticFeedbackConstants.KEYBOARD_TAP)
        if (spec.kind == KeyKind.MEDIA && !mods.isFnActive) {
            if (spec.action == "dictation") {
                onStartDictation()
            } else {
                onEmitOutput(spec.primary, spec.action ?: spec.primary, true)
            }
            return
        }
        if (useCorner && spec.cornerOutput != null) {
            val encoded = KeyDeckEncoder.encodeTerminalChar(spec.cornerOutput, null, mods)
            onEmitOutput(spec.cornerOutput, encoded, false)
            mods = KeyDeckTransitions.consume(mods)
            return
        }
        val encoded = if (spec.action != null && spec.kind != KeyKind.MEDIA) {
            KeyDeckEncoder.encodeTerminalSpecial(spec.action, mods)
        } else {
            val raw = if (spec.kind == KeyKind.MEDIA && mods.isFnActive) (spec.fnLabel ?: spec.primary) else spec.output
            KeyDeckEncoder.encodeTerminalChar(raw, spec.secondary, mods)
        }
        val display = if (mode == KeyDeckMode.DESKTOP && mods.hasNonShiftModifier) {
            KeyDeckEncoder.formatDesktopChord(spec.primary, mods)
        } else {
            if (mods.isShiftEffective && spec.secondary != null) spec.secondary else spec.primary
        }
        onEmitOutput(display, encoded, mode == KeyDeckMode.DESKTOP && mods.hasNonShiftModifier)
        mods = KeyDeckTransitions.consume(mods)
    }

    Column(
        modifier = modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // Floating Live Dictation Glass Pill — 8dp directly above deck top edge
        AnimatedVisibility(
            visible = dictation.active,
            enter = fadeIn(MeniscusMotion.swap(reduce)) + slideInVertically(MeniscusMotion.swap(reduce)) { 18 },
            exit = fadeOut(MeniscusMotion.exit(reduce)) + slideOutVertically(MeniscusMotion.exit(reduce)) { 12 },
        ) {
            LiveDictationGlassPill(
                transcript = dictation.transcript,
                language = dictation.language,
                onCycleLanguage = onCycleDictationLanguage,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp)
                    .padding(bottom = 8.dp),
            )
        }

        // Layer 1: Outer Frosted Deck Shell
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .deckShellSurface(topRadius = if (fullClamshell) 22.dp else 26.dp)
                .padding(horizontal = 8.dp)
                .padding(top = 6.dp, bottom = if (fullClamshell) 8.dp else 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Centered Drag / Collapse Grabber (36×3.5dp)
            Box(
                modifier = Modifier
                    .width(36.dp)
                    .height(3.5.dp)
                    .clip(CircleShape)
                    .background(p.ink.copy(alpha = 0.24f))
                    .clickable { onToggleTrackpadOrDismiss() },
            )

            Spacer(Modifier.height(5.dp))

            // Top Accessory Strip — 100% real functional controls + dynamic horizontalFadeEdges
            if (fullClamshell) {
                ClamshellAccessoryStrip(
                    shortcuts = focusedApp.shortcuts + customShortcuts,
                    symbolLayer = symbolLayer,
                    micPassthroughLive = micPassthroughLive,
                    dictationActive = dictation.active,
                    onShortcutTap = { sc ->
                        haptic(HapticFeedbackConstants.KEYBOARD_TAP)
                        onShortcutTap(sc)
                    },
                    onPasteTap = {
                        haptic(HapticFeedbackConstants.KEYBOARD_TAP)
                        onPasteClipboard()
                    },
                    onToggleSymbols = {
                        haptic(HapticFeedbackConstants.VIRTUAL_KEY)
                        symbolLayer = !symbolLayer
                    },
                    onOpenShortcutBuilder = { showShortcutBuilder = true },
                    onMicTap = { if (dictation.active) onCommitDictation(false) else onStartDictation() },
                    onMicLongPress = { showMicMenu = true },
                    onReturnTap = {
                        haptic(HapticFeedbackConstants.KEYBOARD_TAP)
                        onEmitOutput("return", "\r", false)
                    },
                    onToggleTrackpad = onToggleTrackpadOrDismiss,
                    onOverflow = { showOverflowMenu = true },
                )
            } else {
                PortraitAccessoryStrip(
                    focusedApp = focusedApp,
                    customShortcuts = customShortcuts,
                    dictationActive = dictation.active,
                    micPassthroughLive = micPassthroughLive,
                    symbolLayer = symbolLayer,
                    onToggleSymbols = {
                        haptic(HapticFeedbackConstants.VIRTUAL_KEY)
                        symbolLayer = !symbolLayer
                    },
                    onOpenShortcutBuilder = { showShortcutBuilder = true },
                    onShortcutTap = { sc ->
                        haptic(HapticFeedbackConstants.KEYBOARD_TAP)
                        onShortcutTap(sc)
                    },
                    onPasteTap = {
                        haptic(HapticFeedbackConstants.KEYBOARD_TAP)
                        onPasteClipboard()
                    },
                    onMicTap = {
                        if (micPassthroughLive) onToggleMacMic() else onStartDictation()
                    },
                    onMicLongPress = { showMicMenu = true },
                    onCancelDictation = onCancelDictation,
                    onCommitDictation = onCommitDictation,
                    onToggleTrackpad = onToggleTrackpadOrDismiss,
                )
            }

            // Context menus anchored neatly
            Box {
                DropdownMenu(expanded = showMicMenu, onDismissRequest = { showMicMenu = false }) {
                    DropdownMenuItem(
                        text = { Text("Start voice dictation") },
                        onClick = { showMicMenu = false; onStartDictation() },
                    )
                    if (dictation.history.isNotEmpty()) {
                        DropdownMenuItem(
                            text = { Text("Type last dictation again") },
                            onClick = {
                                showMicMenu = false
                                onEmitOutput("Dictation", dictation.history.first(), false)
                            },
                        )
                    }
                }
                DropdownMenu(expanded = showOverflowMenu, onDismissRequest = { showOverflowMenu = false }) {
                    DropdownMenuItem(
                        text = { Text(if (symbolLayer) "Switch to QWERTY" else "Symbols & Function Keys") },
                        onClick = { showOverflowMenu = false; symbolLayer = !symbolLayer },
                    )
                    DropdownMenuItem(
                        text = { Text("New custom shortcut…") },
                        onClick = { showOverflowMenu = false; showShortcutBuilder = true },
                    )
                    DropdownMenuItem(
                        text = { Text("Paste from clipboard") },
                        onClick = { showOverflowMenu = false; onPasteClipboard() },
                    )
                }
            }

            Spacer(Modifier.height(5.dp))

            // Layer 2: Continuous Etched-Glass Inner Keywell (tight 1.5dp flush hairline grid)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .recessedKeywell(radius = if (fullClamshell) 13.dp else 14.dp)
                    .padding(2.dp),
                verticalArrangement = Arrangement.spacedBy(1.5.dp),
            ) {
                if (fullClamshell) {
                    ClamshellKeyRows(
                        mode = mode,
                        mods = mods,
                        rowHeight = clamshellRowHeight,
                        hardwareUppercase = hardwareUppercaseClamshell,
                        keyRepeatEnabled = keyRepeatEnabled,
                        demoHighlightKeyId = demoHighlightKeyId,
                        onPressKey = { spec -> triggerKey(spec, false) },
                        onHoldShift = {
                            mods = KeyDeckTransitions.holdShift(mods)
                            haptic(HapticFeedbackConstants.LONG_PRESS)
                        },
                    )
                } else {
                    val rows = if (symbolLayer) KeyDeckLayouts.portraitLayer2 else KeyDeckLayouts.portraitLayer1
                    rows.forEachIndexed { rowIdx, row ->
                        val rowHeight = if (rowIdx == rows.lastIndex) portraitRowHeight + 1.dp else portraitRowHeight
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(1.5.dp),
                        ) {
                            row.forEach { spec ->
                                val isRepeatable = keyRepeatEnabled &&
                                    (spec.action == "backspace" || spec.id in setOf("sn-lt", "sn-rt", "sn-up", "sn-dn", "sn-fd"))
                                KeyDeckKeycap(
                                    spec = spec,
                                    mods = mods,
                                    clamshellStyle = false,
                                    hardwareUppercase = false,
                                    showCornerFlicks = showCornerFlicks && !symbolLayer,
                                    keyCalloutPopup = keyCalloutPopup,
                                    repeatable = isRepeatable,
                                    height = rowHeight,
                                    forceLedGlow = demoHighlightKeyId == spec.id,
                                    modifier = Modifier.weight(spec.weight),
                                    onTap = { triggerKey(spec, false) },
                                    onCornerFlick = {
                                        if (spec.id == "p-esc" || spec.id == "p-opt") {
                                            haptic(HapticFeedbackConstants.VIRTUAL_KEY)
                                            symbolLayer = !symbolLayer
                                        } else if (spec.id == "p-ctrl") {
                                            haptic(HapticFeedbackConstants.VIRTUAL_KEY)
                                            mods = KeyDeckTransitions.tap(mods, ModKey.FN)
                                        } else {
                                            triggerKey(spec, true)
                                        }
                                    },
                                    onLongPress = {
                                        when (spec.modKey) {
                                            ModKey.SHIFT -> {
                                                mods = KeyDeckTransitions.holdShift(mods)
                                                haptic(HapticFeedbackConstants.LONG_PRESS)
                                            }
                                            else -> if (spec.id == "p-esc") {
                                                showShortcutBuilder = true
                                            }
                                        }
                                    },
                                    onSpaceSwipe = { dir ->
                                        val arrow = when (dir) {
                                            "left" -> "\u001b[D"
                                            "right" -> "\u001b[C"
                                            "up" -> "\u001b[A"
                                            else -> "\u001b[B"
                                        }
                                        onEmitOutput(dir, KeyDeckEncoder.encodeTerminalChar(arrow, null, mods), false)
                                        mods = KeyDeckTransitions.consume(mods)
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showShortcutBuilder) {
        CustomShortcutBuilderSheet(
            onDismiss = { showShortcutBuilder = false },
            onTryIt = onShortcutTap,
            onAdd = { shortcut ->
                onAddShortcut(shortcut)
                showShortcutBuilder = false
            },
        )
    }
}

@Composable
private fun ClamshellKeyRows(
    mode: KeyDeckMode,
    mods: KeyDeckModifiers,
    rowHeight: Dp,
    hardwareUppercase: Boolean,
    keyRepeatEnabled: Boolean,
    demoHighlightKeyId: String?,
    onPressKey: (KeySpec) -> Unit,
    onHoldShift: () -> Unit,
) {
    // Row 0 — 0.68x Mac Media / Function Strip (13 keys, flush 1.5dp grid)
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(1.5.dp),
    ) {
        val keys = if (mode == KeyDeckMode.TERMINAL) KeyDeckLayouts.terminalRow0 else KeyDeckLayouts.clamshellRow0
        keys.forEach { spec ->
            KeyDeckKeycap(
                spec = spec,
                mods = mods,
                clamshellStyle = true,
                hardwareUppercase = hardwareUppercase,
                showCornerFlicks = false,
                keyCalloutPopup = false,
                repeatable = false,
                height = 26.dp,
                forceLedGlow = demoHighlightKeyId == spec.id,
                modifier = Modifier.weight(spec.weight),
                onTap = { onPressKey(spec) },
            )
        }
    }

    // Rows 1..4 (flush 1.5dp hairline grid)
    val mainRows = listOf(
        KeyDeckLayouts.clamshellRow1,
        KeyDeckLayouts.clamshellRow2,
        KeyDeckLayouts.clamshellRow3,
        KeyDeckLayouts.clamshellRow4,
    )
    mainRows.forEach { row ->
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(1.5.dp),
        ) {
            row.forEach { spec ->
                KeyDeckKeycap(
                    spec = spec,
                    mods = mods,
                    clamshellStyle = true,
                    hardwareUppercase = hardwareUppercase,
                    showCornerFlicks = false,
                    keyCalloutPopup = false,
                    repeatable = keyRepeatEnabled && spec.action == "backspace",
                    height = rowHeight,
                    forceLedGlow = demoHighlightKeyId == spec.id,
                    modifier = Modifier.weight(spec.weight),
                    onTap = { onPressKey(spec) },
                    onLongPress = { if (spec.modKey == ModKey.SHIFT) onHoldShift() },
                )
            }
        }
    }

    // Row 5 — Modifiers, 5u Space, + True Half-Height Inverted-T Arrow Cluster
    val halfArrowH = ((rowHeight - 1.5.dp) / 2f).coerceAtLeast(16.dp)
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(1.5.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        KeyDeckLayouts.clamshellRow5Leading.forEach { spec ->
            KeyDeckKeycap(
                spec = spec,
                mods = mods,
                clamshellStyle = true,
                hardwareUppercase = hardwareUppercase,
                showCornerFlicks = false,
                keyCalloutPopup = false,
                repeatable = false,
                height = rowHeight,
                forceLedGlow = demoHighlightKeyId == spec.id,
                modifier = Modifier.weight(spec.weight),
                onTap = { onPressKey(spec) },
            )
        }

        // Inverted-T Arrow Cluster: ← (half-height bottom), stacked ↑/↓ (1.5dp gap), → (half-height bottom)
        val leftSpec = KeySpec("c-left", "←", kind = KeyKind.UTILITY, output = "\u001b[D")
        val upSpec = KeySpec("c-up", "↑", kind = KeyKind.UTILITY, output = "\u001b[A")
        val downSpec = KeySpec("c-down", "↓", kind = KeyKind.UTILITY, output = "\u001b[B")
        val rightSpec = KeySpec("c-right", "→", kind = KeyKind.UTILITY, output = "\u001b[C")
        KeyDeckKeycap(
            spec = leftSpec,
            mods = mods,
            clamshellStyle = true,
            hardwareUppercase = true,
            showCornerFlicks = false,
            keyCalloutPopup = false,
            repeatable = keyRepeatEnabled,
            height = halfArrowH,
            forceLedGlow = demoHighlightKeyId == "c-left",
            modifier = Modifier.weight(1.0f),
            onTap = { onPressKey(leftSpec) },
        )
        Column(
            modifier = Modifier.weight(1.0f).height(rowHeight),
            verticalArrangement = Arrangement.spacedBy(1.5.dp),
        ) {
            KeyDeckKeycap(
                spec = upSpec,
                mods = mods,
                clamshellStyle = true,
                hardwareUppercase = true,
                showCornerFlicks = false,
                keyCalloutPopup = false,
                repeatable = keyRepeatEnabled,
                height = halfArrowH,
                forceLedGlow = demoHighlightKeyId == "c-up",
                modifier = Modifier.fillMaxWidth(),
                onTap = { onPressKey(upSpec) },
            )
            KeyDeckKeycap(
                spec = downSpec,
                mods = mods,
                clamshellStyle = true,
                hardwareUppercase = true,
                showCornerFlicks = false,
                keyCalloutPopup = false,
                repeatable = keyRepeatEnabled,
                height = halfArrowH,
                forceLedGlow = demoHighlightKeyId == "c-down",
                modifier = Modifier.fillMaxWidth(),
                onTap = { onPressKey(downSpec) },
            )
        }
        KeyDeckKeycap(
            spec = rightSpec,
            mods = mods,
            clamshellStyle = true,
            hardwareUppercase = true,
            showCornerFlicks = false,
            keyCalloutPopup = false,
            repeatable = keyRepeatEnabled,
            height = halfArrowH,
            forceLedGlow = demoHighlightKeyId == "c-right",
            modifier = Modifier.weight(1.0f),
            onTap = { onPressKey(rightSpec) },
        )
    }
}

@Composable
private fun KeyDeckKeycap(
    spec: KeySpec,
    mods: KeyDeckModifiers,
    clamshellStyle: Boolean,
    hardwareUppercase: Boolean,
    showCornerFlicks: Boolean,
    keyCalloutPopup: Boolean,
    repeatable: Boolean,
    height: Dp,
    forceLedGlow: Boolean,
    modifier: Modifier = Modifier,
    onTap: () -> Unit,
    onCornerFlick: (() -> Unit)? = null,
    onLongPress: (() -> Unit)? = null,
    onSpaceSwipe: ((String) -> Unit)? = null,
) {
    val p = LocalMeniscus.current
    val reduce = LocalReduceMotion.current
    val scope = rememberCoroutineScope()

    var pressed by remember { mutableStateOf(false) }
    var showHoldCallout by remember { mutableStateOf(false) }
    var activeFlickPreview by remember { mutableStateOf<String?>(null) }

    val modState = spec.modKey?.let { mods.modeOf(it) } ?: ModMode.OFF
    val isLit = pressed || forceLedGlow

    val targetFill = when {
        isLit && clamshellStyle -> p.keyPressedGlow
        isLit -> p.keyPressedGlow.copy(alpha = 0.86f)
        modState == ModMode.LOCKED -> p.keyLocked
        modState == ModMode.ONE_SHOT -> p.keyLatched
        spec.kind == KeyKind.MOD || spec.kind == KeyKind.UTILITY || spec.kind == KeyKind.MEDIA -> p.keyModFill
        else -> p.keyFill
    }

    val fill by animateColorAsState(
        targetValue = targetFill,
        animationSpec = if (isLit) tween(0) else tween(110, easing = MeniscusMotion.EaseOutQuint),
        label = "keyFill",
    )
    val pressScale by animateFloatAsState(
        targetValue = if (isLit && !reduce) 0.96f else 1f,
        animationSpec = if (isLit) tween(0) else tween(110),
        label = "keyScale",
    )

    val cornerRadius = when {
        spec.kind == KeyKind.MEDIA -> 4.5.dp
        clamshellStyle -> 5.5.dp
        else -> 6.dp
    }
    val shape = RoundedCornerShape(cornerRadius)
    val onLitInk = Color.White

    Box(
        modifier = modifier
            .height(height)
            .graphicsLayer {
                scaleX = pressScale
                scaleY = pressScale
            }
            .drawBehind {
                if (isLit) {
                    val radius = size.maxDimension * if (clamshellStyle) 0.95f else 0.7f
                    drawCircle(
                        brush = Brush.radialGradient(
                            colors = listOf(p.keyPressedHalo, Color.Transparent),
                            center = Offset(size.width / 2f, size.height / 2f),
                            radius = radius,
                        ),
                        radius = radius,
                        center = Offset(size.width / 2f, size.height / 2f),
                    )
                }
            }
            .shadow(if (isLit) 8.dp else 0.dp, shape, ambientColor = if (isLit) p.keyPressedGlow else Color.Transparent, spotColor = if (isLit) p.keyPressedGlow else Color.Transparent)
            .clip(shape)
            .background(fill, shape)
            .border(
                width = 0.5.dp,
                color = if (isLit) Color.White.copy(alpha = 0.42f) else p.keyRim,
                shape = shape,
            )
            .pointerInput(spec.id, mods, keyCalloutPopup, repeatable) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    pressed = true
                    activeFlickPreview = null
                    val startPos = down.position
                    var triggeredLongPress = false
                    var repeated = false
                    var flicked = false

                    val holdJob = scope.launch {
                        delay(90)
                        if (pressed && keyCalloutPopup && !clamshellStyle && spec.kind in setOf(KeyKind.ALPHA, KeyKind.DUAL)) {
                            showHoldCallout = true
                        }
                        if (repeatable) {
                            delay(270)
                            while (pressed) {
                                repeated = true
                                showHoldCallout = false
                                onTap()
                                delay(55)
                            }
                        } else {
                            delay(310)
                            if (pressed && !flicked && onLongPress != null) {
                                triggeredLongPress = true
                                showHoldCallout = false
                                onLongPress()
                            }
                        }
                    }

                    var lastPos = startPos
                    while (true) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                        lastPos = change.position
                        if (!change.pressed) break
                        val dx = lastPos.x - startPos.x
                        val dy = lastPos.y - startPos.y
                        if (hypot(dx.toDouble(), dy.toDouble()) > 26.0) {
                            if (spec.kind == KeyKind.SPACE && onSpaceSwipe != null) {
                                activeFlickPreview = if (abs(dx) > abs(dy)) {
                                    if (dx > 0) "→" else "←"
                                } else {
                                    if (dy > 0) "↓" else "↑"
                                }
                                if (keyCalloutPopup) showHoldCallout = true
                            } else if (spec.cornerHint != null && onCornerFlick != null) {
                                activeFlickPreview = spec.cornerOutput ?: spec.cornerHint
                                if (keyCalloutPopup) showHoldCallout = true
                            }
                        }
                    }

                    holdJob.cancel()
                    val dx = lastPos.x - startPos.x
                    val dy = lastPos.y - startPos.y
                    val dist = hypot(dx.toDouble(), dy.toDouble())
                    if (!triggeredLongPress && !repeated) {
                        if (spec.kind == KeyKind.SPACE && dist > 30.0 && onSpaceSwipe != null) {
                            flicked = true
                            val dir = if (abs(dx) > abs(dy)) {
                                if (dx > 0) "right" else "left"
                            } else {
                                if (dy > 0) "down" else "up"
                            }
                            onSpaceSwipe(dir)
                        } else if (dist > 28.0 && spec.cornerHint != null && onCornerFlick != null) {
                            flicked = true
                            onCornerFlick()
                        } else {
                            onTap()
                        }
                    }
                    pressed = false
                    showHoldCallout = false
                    activeFlickPreview = null
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        // Calm Nimvo typography hierarchy:
        // Primary alphas/digits 88% white, control/mod/utility/space/return muted 50% white, secondary shifted 35% white
        val isControlKey = spec.kind in setOf(KeyKind.MOD, KeyKind.UTILITY, KeyKind.MEDIA, KeyKind.SPACE, KeyKind.RETURN)
        val textColor = when {
            isLit || modState != ModMode.OFF -> onLitInk
            isControlKey -> if (p.isDark) Color.White.copy(alpha = 0.50f) else Color(0xFF141418).copy(alpha = 0.54f)
            else -> p.keyLegendPrimary
        }
        val subColor = if (isLit || modState != ModMode.OFF) onLitInk.copy(alpha = 0.72f) else p.keyLegendSecondary

        when (spec.kind) {
            KeyKind.DUAL -> {
                // Dual-legend: primary top 58%, shifted symbol bottom 42%, contrast INVERTS when Shift active!
                val shifted = mods.isShiftEffective
                Column(
                    modifier = Modifier.fillMaxHeight().padding(vertical = 2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text(
                        text = spec.primary,
                        color = if (shifted) subColor else textColor,
                        fontSize = if (clamshellStyle) 12.sp else 14.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        lineHeight = 14.sp,
                    )
                    spec.secondary?.let { sec ->
                        Text(
                            text = sec,
                            color = if (shifted) textColor else subColor,
                            fontSize = if (clamshellStyle) 9.sp else 9.5.sp,
                            fontWeight = if (shifted) FontWeight.Bold else FontWeight.Medium,
                            lineHeight = 10.sp,
                        )
                    }
                }
            }
            KeyKind.MEDIA -> {
                if (mods.isFnActive && spec.fnLabel != null) {
                    Text(
                        text = spec.fnLabel,
                        color = textColor,
                        fontSize = 9.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                    )
                } else {
                    val mediaIcon = when (spec.action) {
                        "media_bright_down" -> Icons.Rounded.BrightnessLow
                        "media_bright_up" -> Icons.Rounded.BrightnessHigh
                        "mission_control" -> Icons.Rounded.Dashboard
                        "spotlight" -> Icons.Rounded.Search
                        "dictation" -> Icons.Rounded.GraphicEq
                        "focus_dnd" -> Icons.Rounded.DarkMode
                        "media_prev" -> Icons.Rounded.FastRewind
                        "media_play" -> Icons.Rounded.PlayArrow
                        "media_next" -> Icons.Rounded.FastForward
                        "media_mute" -> Icons.AutoMirrored.Rounded.VolumeOff
                        "media_vol_down" -> Icons.AutoMirrored.Rounded.VolumeDown
                        "media_vol_up" -> Icons.AutoMirrored.Rounded.VolumeUp
                        else -> null
                    }
                    if (mediaIcon != null) {
                        Icon(mediaIcon, contentDescription = spec.fnLabel ?: spec.primary, tint = textColor, modifier = Modifier.size(13.dp))
                    } else {
                        Text(
                            text = spec.primary,
                            color = textColor,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                        )
                    }
                }
            }
            else -> {
                if (spec.modKey == ModKey.FN) {
                    Icon(Icons.Rounded.Language, contentDescription = "fn", tint = textColor, modifier = Modifier.size(14.dp))
                } else {
                    val displayText = when {
                        spec.kind == KeyKind.ALPHA && spec.primary.length == 1 && spec.primary[0].isLetter() -> {
                            if (clamshellStyle && hardwareUppercase) spec.primary.uppercase()
                            else if (mods.isShiftEffective) spec.primary.uppercase()
                            else spec.primary.lowercase()
                        }
                        else -> spec.primary
                    }
                    val isWord = displayText.length > 2
                    val isHalfArrow = spec.id in setOf("c-left", "c-right", "c-up", "c-down")
                    Text(
                        text = displayText,
                        color = textColor,
                        fontSize = when {
                            isHalfArrow -> 10.sp
                            isWord -> if (clamshellStyle) 9.5.sp else 11.5.sp
                            clamshellStyle -> 13.5.sp
                            else -> 17.sp
                        },
                        fontWeight = if (spec.kind == KeyKind.ALPHA) FontWeight.Medium else FontWeight.SemiBold,
                        maxLines = 1,
                    )
                }
            }
        }

        // Corner-flick alternate hint (9pt, 36% opacity)
        if (showCornerFlicks && spec.cornerHint != null) {
            Text(
                text = spec.cornerHint,
                color = subColor.copy(alpha = 0.65f),
                fontSize = 8.sp,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(end = 2.5.dp, top = 1.dp),
            )
        }

        // Caps / Modifier Locked bottom glowing white 2.5dp LED bar (§2.1 key.locked)
        if (modState == ModMode.LOCKED) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 2.5.dp)
                    .width(if (clamshellStyle) 14.dp else 16.dp)
                    .height(2.5.dp)
                    .clip(CircleShape)
                    .background(Color.White),
            )
        } else if (spec.modKey == ModKey.CAPS && clamshellStyle) {
            // Subtle macOS hardware LED dot in upper-left corner of Caps Lock
            Box(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(start = 5.dp, top = 4.dp)
                    .size(4.dp)
                    .clip(CircleShape)
                    .background(if (mods.caps == ModMode.LOCKED) p.toneDone else p.ink.copy(alpha = 0.22f)),
            )
        }

        // 90ms Hold / Corner-Flick Callout Preview Popup (never fires on fast typing bursts!)
        if (showHoldCallout) {
            val previewLabel = activeFlickPreview ?: if (mods.isShiftEffective && spec.secondary != null) spec.secondary else spec.primary
            Popup(
                alignment = Alignment.TopCenter,
                offset = IntOffset(0, -110),
            ) {
                Box(
                    modifier = Modifier
                        .size(width = 44.dp, height = 46.dp)
                        .meniscusGlass(RoundedCornerShape(12.dp), fill = p.keyPressedGlow, elevation = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = previewLabel,
                        color = Color.White,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Top Accessory Strips & Live Dictation Glass Pill (§3.5)
// ---------------------------------------------------------------------------

@Composable
private fun PortraitAccessoryStrip(
    focusedApp: MacAppContext,
    customShortcuts: List<ShortcutSpec>,
    dictationActive: Boolean,
    micPassthroughLive: Boolean,
    symbolLayer: Boolean,
    onToggleSymbols: () -> Unit,
    onOpenShortcutBuilder: () -> Unit,
    onShortcutTap: (ShortcutSpec) -> Unit,
    onPasteTap: () -> Unit,
    onMicTap: () -> Unit,
    onMicLongPress: () -> Unit,
    onCancelDictation: () -> Unit,
    onCommitDictation: (Boolean) -> Unit,
    onToggleTrackpad: () -> Unit,
) {
    val p = LocalMeniscus.current
    val reduce = LocalReduceMotion.current
    val scrollState = rememberScrollState()
    val allShortcuts = remember(focusedApp.shortcuts, customShortcuts) {
        focusedApp.shortcuts + customShortcuts
    }
    val chipBg = if (p.isDark) Color(0xFF1F222C) else Color(0xFFE7E9F0)
    val chipRim = if (p.isDark) Color.White.copy(alpha = 0.14f) else Color(0x22101016)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(44.dp)
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // Left: clean scrollable shortcut chips with dynamic edge fade before Mic button
        Row(
            modifier = Modifier
                .weight(1f)
                .horizontalFadeEdges(scrollState, edgeWidth = 26.dp)
                .horizontalScroll(scrollState)
                .padding(end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            allShortcuts.forEach { sc ->
                Box(
                    modifier = Modifier
                        .height(34.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(chipBg)
                        .border(0.75.dp, chipRim, RoundedCornerShape(10.dp))
                        .clickable { onShortcutTap(sc) }
                        .padding(horizontal = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = sc.label,
                        color = p.ink.copy(alpha = 0.92f),
                        fontSize = 12.5.sp,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }
            // Real Paste chip wired to Android clipboard
            Box(
                modifier = Modifier
                    .height(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(chipBg)
                    .border(0.75.dp, chipRim, RoundedCornerShape(10.dp))
                    .clickable { onPasteTap() }
                    .padding(horizontal = 11.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "Paste",
                    color = p.ink.copy(alpha = 0.92f),
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                )
            }
            // Quick F1–12 / ABC symbol layer toggle chip
            Box(
                modifier = Modifier
                    .height(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (symbolLayer) p.toneWorking.copy(alpha = 0.22f) else chipBg)
                    .border(
                        0.75.dp,
                        if (symbolLayer) p.toneWorking.copy(alpha = 0.55f) else chipRim,
                        RoundedCornerShape(10.dp),
                    )
                    .clickable { onToggleSymbols() }
                    .padding(horizontal = 11.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = if (symbolLayer) "ABC" else "F1–12",
                    color = if (symbolLayer) p.toneWorking else p.inkMuted,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                )
            }
            // Add custom shortcut chip
            Box(
                modifier = Modifier
                    .height(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(chipBg)
                    .border(0.75.dp, chipRim, RoundedCornerShape(10.dp))
                    .clickable { onOpenShortcutBuilder() }
                    .padding(horizontal = 11.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "+",
                    color = p.inkMuted,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        // Right cluster: crisp circular Mic orb (or active Dictation controls) + subtle collapse
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            AnimatedContent(
                targetState = dictationActive,
                transitionSpec = {
                    fadeIn(MeniscusMotion.swap(reduce)) togetherWith fadeOut(MeniscusMotion.exit(reduce))
                },
                label = "dictationActions",
            ) { active ->
                if (active) {
                    Row(
                        modifier = Modifier
                            .height(36.dp)
                            .nimvoFlatCapsule(RoundedCornerShape(999.dp))
                            .padding(horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(CircleShape)
                                .clickable { onCancelDictation() },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Close, contentDescription = "Cancel dictation", tint = p.inkMuted, modifier = Modifier.size(16.dp))
                        }
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(CircleShape)
                                .clickable { onCommitDictation(true) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.KeyboardReturn, contentDescription = "Send and return", tint = p.ink, modifier = Modifier.size(16.dp))
                        }
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(CircleShape)
                                .background(p.commitPrimaryBg)
                                .clickable { onCommitDictation(false) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Check, contentDescription = "Insert text", tint = p.commitPrimaryInk, modifier = Modifier.size(16.5.dp))
                        }
                    }
                } else {
                    val micFill = if (micPassthroughLive) p.toneMicLive else p.commitPrimaryBg
                    val micTint = if (micPassthroughLive) Color.White else p.commitPrimaryInk
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .shadow(4.dp, CircleShape, ambientColor = Color.Black.copy(alpha = 0.35f))
                            .clip(CircleShape)
                            .background(micFill)
                            .pointerInput(Unit) {
                                awaitEachGesture {
                                    awaitFirstDown()
                                    val up = withTimeoutOrNull(360) { waitForUpOrCancellation() }
                                    if (up != null) onMicTap() else onMicLongPress()
                                }
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.GraphicEq,
                            contentDescription = "Voice dictation",
                            tint = micTint,
                            modifier = Modifier.size(19.dp),
                        )
                    }
                }
            }

            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .clickable { onToggleTrackpad() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.KeyboardArrowDown,
                    contentDescription = "Hide keyboard",
                    tint = p.inkMuted,
                    modifier = Modifier.size(19.dp),
                )
            }
        }
    }
}

@Composable
private fun ClamshellAccessoryStrip(
    shortcuts: List<ShortcutSpec>,
    symbolLayer: Boolean,
    micPassthroughLive: Boolean,
    dictationActive: Boolean,
    onShortcutTap: (ShortcutSpec) -> Unit,
    onPasteTap: () -> Unit,
    onToggleSymbols: () -> Unit,
    onOpenShortcutBuilder: () -> Unit,
    onMicTap: () -> Unit,
    onMicLongPress: () -> Unit,
    onReturnTap: () -> Unit,
    onToggleTrackpad: () -> Unit,
    onOverflow: () -> Unit,
) {
    val p = LocalMeniscus.current
    val scrollState = rememberScrollState()
    val chipBg = if (p.isDark) Color(0xFF1F222C) else Color(0xFFE7E9F0)
    val chipRim = if (p.isDark) Color.White.copy(alpha = 0.14f) else Color(0x22101016)

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(38.dp)
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // Left: 100% real terminal shortcuts with fade edges (ZERO fake pinned app icons!)
        Row(
            modifier = Modifier
                .weight(1f)
                .horizontalFadeEdges(scrollState, edgeWidth = 24.dp)
                .horizontalScroll(scrollState)
                .padding(end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            shortcuts.forEach { sc ->
                Box(
                    modifier = Modifier
                        .height(30.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(chipBg)
                        .border(0.75.dp, chipRim, RoundedCornerShape(8.dp))
                        .clickable { onShortcutTap(sc) }
                        .padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = sc.label,
                        color = p.ink.copy(alpha = 0.92f),
                        fontSize = 11.5.sp,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }
            Box(
                modifier = Modifier
                    .height(30.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(chipBg)
                    .border(0.75.dp, chipRim, RoundedCornerShape(8.dp))
                    .clickable { onPasteTap() }
                    .padding(horizontal = 10.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text("Paste", color = p.ink.copy(alpha = 0.92f), fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
            }
            Box(
                modifier = Modifier
                    .height(30.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (symbolLayer) p.toneWorking.copy(alpha = 0.22f) else chipBg)
                    .border(0.75.dp, if (symbolLayer) p.toneWorking.copy(alpha = 0.55f) else chipRim, RoundedCornerShape(8.dp))
                    .clickable { onToggleSymbols() }
                    .padding(horizontal = 9.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = if (symbolLayer) "ABC" else "F1–12",
                    color = if (symbolLayer) p.toneWorking else p.inkMuted,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            Box(
                modifier = Modifier
                    .height(30.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(chipBg)
                    .border(0.75.dp, chipRim, RoundedCornerShape(8.dp))
                    .clickable { onOpenShortcutBuilder() }
                    .padding(horizontal = 9.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text("+", color = p.inkMuted, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        // Right: Mic + Return + Hide + More
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            val micBg = when {
                micPassthroughLive -> p.toneMicLive
                dictationActive -> p.toneWorking
                else -> p.commitPrimaryBg
            }
            val micTint = if (micPassthroughLive || dictationActive) Color.White else p.commitPrimaryInk
            Box(
                modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .background(micBg)
                    .pointerInput(Unit) {
                        awaitEachGesture {
                            awaitFirstDown()
                            val up = withTimeoutOrNull(360) { waitForUpOrCancellation() }
                            if (up != null) onMicTap() else onMicLongPress()
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.GraphicEq, contentDescription = "Voice dictation", tint = micTint, modifier = Modifier.size(16.dp))
            }

            ClamshellStripButton(Icons.AutoMirrored.Rounded.KeyboardReturn, "Return", onReturnTap)
            ClamshellStripButton(Icons.Rounded.KeyboardArrowDown, "Hide keyboard", onToggleTrackpad)
            ClamshellStripButton(Icons.Rounded.MoreHoriz, "More", onOverflow)
        }
    }
}

@Composable
private fun ClamshellStripButton(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
) {
    val p = LocalMeniscus.current
    Box(
        modifier = Modifier
            .size(28.dp)
            .clip(CircleShape)
            .clickable { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = contentDescription, tint = p.ink.copy(alpha = 0.88f), modifier = Modifier.size(16.dp))
    }
}

@Composable
fun LiveDictationGlassPill(
    transcript: String,
    language: String,
    onCycleLanguage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalMeniscus.current
    val reduce = LocalReduceMotion.current

    val phase = if (reduce) {
        0.5f
    } else {
        val transition = rememberInfiniteTransition(label = "dictationWave")
        val v by transition.animateFloat(
            initialValue = 0f,
            targetValue = 6.283f,
            animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Restart),
            label = "wavePhase",
        )
        v
    }

    Row(
        modifier = modifier
            .height(38.dp)
            .nimvoFlatCapsule(RoundedCornerShape(999.dp))
            .padding(horizontal = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // 4-bar live audio waveform
        Row(
            horizontalArrangement = Arrangement.spacedBy(2.5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            listOf(0f, 1.3f, 2.4f, 3.7f).forEachIndexed { idx, offset ->
                val h = if (reduce) 10f else 5f + 11f * ((sin(phase + offset) + 1f) / 2f)
                Box(
                    modifier = Modifier
                        .width(2.5.dp)
                        .height(h.dp)
                        .clip(CircleShape)
                        .background(if (idx == 1 || idx == 2) p.toneWorking else p.ink),
                )
            }
        }

        // Head-truncated live transcript so most recent spoken words end cleanly
        val display = if (transcript.length > 34) "…${transcript.takeLast(33)}" else transcript.ifEmpty { "Listening…" }
        Text(
            text = display,
            color = if (transcript.isEmpty()) p.inkMuted else p.ink,
            fontSize = 13.sp,
            maxLines = 1,
            overflow = TextOverflow.Clip,
            modifier = Modifier.weight(1f),
        )

        // Tappable language chip
        Box(
            modifier = Modifier
                .height(26.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(p.ink.copy(alpha = 0.12f))
                .clickable { onCycleLanguage() }
                .padding(horizontal = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(language, color = p.ink, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
        }
    }
}

@Composable
private fun ShortcutChip(spec: ShortcutSpec, onClick: () -> Unit) {
    val p = LocalMeniscus.current
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(p.keyFill)
            .border(0.75.dp, p.glassRim, RoundedCornerShape(999.dp))
            .clickable { onClick() }
            .padding(horizontal = 10.dp, vertical = 5.dp),
    ) {
        Text(spec.label, color = p.ink, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}

// ---------------------------------------------------------------------------
// Custom Shortcut Builder Sheet (§3.6)
// ---------------------------------------------------------------------------

@Composable
fun CustomShortcutBuilderSheet(
    onDismiss: () -> Unit,
    onTryIt: (ShortcutSpec) -> Unit,
    onAdd: (ShortcutSpec) -> Unit,
) {
    val p = LocalMeniscus.current
    var heldMods by remember { mutableStateOf(emptySet<ModKey>()) }
    var selectedTab by remember { mutableStateOf("ABC") }
    var selectedKey by remember { mutableStateOf("L") }
    var labelOverride by remember { mutableStateOf("") }
    val steps = remember { mutableStateListOf<Pair<String, String>>() }

    fun currentChord(): String = buildString {
        if (ModKey.FN in heldMods) append("fn ")
        if (ModKey.CONTROL in heldMods) append("⌃")
        if (ModKey.OPTION in heldMods) append("⌥")
        if (ModKey.SHIFT in heldMods) append("⇧")
        if (ModKey.COMMAND in heldMods) append("⌘")
        append(selectedKey)
    }

    val current = currentChord() to KeyDeckEncoder.shortcutBytes(selectedKey, heldMods)
    val sequence = steps + current
    val fullSequence = sequence.joinToString(" → ") { it.first }
    fun shortcut() = ShortcutSpec(
        "usr-${System.currentTimeMillis()}", labelOverride.trim().ifEmpty { fullSequence },
        fullSequence, sequence.map { it.second },
    )

    Dialog(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .meniscusGlass(RoundedCornerShape(24.dp), fill = p.deckShell, elevation = 18.dp)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Header: Cancel · New shortcut · Add
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "Cancel",
                    color = p.inkMuted,
                    fontSize = 14.sp,
                    modifier = Modifier.clickable { onDismiss() }.padding(6.dp),
                )
                Text("New shortcut", color = p.ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.toneWorking)
                        .clickable {
                            onAdd(shortcut())
                        }
                        .padding(horizontal = 14.dp, vertical = 6.dp),
                ) {
                    Text("Add", color = Color.White, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                }
            }

            // Live Preview Pill + Try it
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .recessedKeywell(14.dp)
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(fullSequence, color = p.ink, fontSize = 18.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(p.keyFill)
                        .border(1.dp, p.glassRim, RoundedCornerShape(999.dp))
                        .clickable { onTryIt(shortcut()) }
                        .padding(horizontal = 12.dp, vertical = 5.dp),
                ) {
                    Text("Try it", color = p.toneWorking, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                }
            }

            // Hold Modifier Row (5 tactile keycaps illuminating #3B82F6)
            Text("Hold", color = p.inkMuted, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            Row(
                modifier = Modifier.fillMaxWidth().recessedKeywell(12.dp).padding(5.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                listOf(ModKey.FN, ModKey.CONTROL, ModKey.OPTION, ModKey.SHIFT, ModKey.COMMAND).forEach { m ->
                    val on = m in heldMods
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .height(40.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (on) p.keyPressedGlow else p.keyModFill)
                            .clickable { heldMods = if (on) heldMods - m else heldMods + m },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Text(m.symbol, color = if (on) Color.White else p.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                        Text(m.label, color = if (on) Color.White.copy(alpha = 0.85f) else p.inkMuted, fontSize = 8.5.sp)
                    }
                }
            }

            // Then press segmented tabs
            val tabs = listOf("ABC", "123", "Keys", "F1–F12")
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                tabs.forEach { t ->
                    val active = selectedTab == t
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(999.dp))
                            .background(if (active) p.ink.copy(alpha = 0.18f) else p.keyModFill.copy(alpha = 0.55f))
                            .clickable { selectedTab = t }
                            .padding(vertical = 6.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(t, color = if (active) p.ink else p.inkMuted, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            // Miniature key picker
            val keyChoices = when (selectedTab) {
                "123" -> listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=")
                "Keys" -> listOf("esc", "tab", "Space", "return", "delete", "←", "↑", "↓", "→", "Home", "End", "PgUp", "PgDn")
                "F1–F12" -> (1..12).map { "F$it" }
                else -> ('A'..'Z').map { it.toString() }
            }
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                keyChoices.forEach { k ->
                    val sel = selectedKey == k
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (sel) p.keyPressedGlow else p.keyFill)
                            .clickable { selectedKey = k }
                            .padding(horizontal = 11.dp, vertical = 8.dp),
                    ) {
                        Text(k, color = if (sel) Color.White else p.ink, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            // Multi-step chord + optional button label
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "+ Add a step",
                    color = p.toneWorking,
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.clickable { steps.add(current); heldMods = emptySet() }.padding(vertical = 4.dp),
                )
                if (steps.isNotEmpty()) {
                    Text(
                        "Clear steps",
                        color = p.inkMuted,
                        fontSize = 11.5.sp,
                        modifier = Modifier.clickable { steps.clear() },
                    )
                }
            }

            OutlinedTextField(
                value = labelOverride,
                onValueChange = { labelOverride = it },
                placeholder = { Text("Button label (optional, e.g. Homerow)", fontSize = 12.5.sp) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedTextColor = p.ink,
                    unfocusedTextColor = p.ink,
                    focusedBorderColor = p.toneWorking,
                    unfocusedBorderColor = p.glassRim,
                ),
            )
        }
    }
}
