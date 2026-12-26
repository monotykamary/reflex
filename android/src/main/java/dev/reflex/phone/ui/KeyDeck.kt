package dev.reflex.phone.ui

import android.view.KeyEvent
import androidx.compose.runtime.Immutable

// Encode physical keyboard events for the paired web terminal.
enum class ModMode { OFF, ONE_SHOT, LOCKED }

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
}
