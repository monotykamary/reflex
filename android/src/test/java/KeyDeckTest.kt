import dev.reflex.phone.ui.KeyDeckEncoder
import dev.reflex.phone.ui.KeyDeckModifiers
import dev.reflex.phone.ui.ModMode
import org.junit.Assert.assertEquals
import org.junit.Test

class KeyDeckTest {
    @Test
    fun navigationPreservesShiftAndCombinedModifiers() {
        val shift = KeyDeckModifiers(shift = ModMode.ONE_SHOT)
        val ctrlShift = shift.copy(control = ModMode.LOCKED)
        fun encode(key: String, mods: KeyDeckModifiers) =
            KeyDeckEncoder.encodeTerminalChar("\u001b[$key", null, mods)
        for (key in "ABCDHF") {
            assertEquals("\u001b[1;2$key", encode("$key", shift))
            assertEquals("\u001b[1;6$key", encode("$key", ctrlShift))
        }
        for (n in listOf(2, 3, 5, 6)) assertEquals("\u001b[$n;2~", encode("$n~", shift))
        assertEquals("\u001b[1;2F", encode("C", shift.copy(fn = ModMode.ONE_SHOT)))
        assertEquals("\u001b[1;4D", encode("D", shift.copy(option = ModMode.ONE_SHOT)))
        assertEquals("\u001b[C", encode("C", KeyDeckModifiers(caps = ModMode.LOCKED)))
        assertEquals("\u001bf", encode("C", KeyDeckModifiers(control = ModMode.ONE_SHOT)))
        assertEquals("\u001bOP", KeyDeckEncoder.functionKey(1))
        assertEquals("\u001b[17~", KeyDeckEncoder.functionKey(6))
        assertEquals("\u001b[21~", KeyDeckEncoder.functionKey(10))
    }

    @Test
    fun terminalAnsiAndKittyEncodingMatchesLayoutTs() {
        val ctrl = KeyDeckModifiers(control = ModMode.ONE_SHOT)
        assertEquals("\u0003", KeyDeckEncoder.encodeTerminalChar("c", null, ctrl))
        assertEquals("\u001b", KeyDeckEncoder.encodeTerminalChar("[", null, ctrl))

        val shift = KeyDeckModifiers(shift = ModMode.ONE_SHOT)
        assertEquals("A", KeyDeckEncoder.encodeTerminalChar("a", null, shift))
        assertEquals("!", KeyDeckEncoder.encodeTerminalChar("1", "!", shift))
        assertEquals("\u001b[Z", KeyDeckEncoder.encodeTerminalChar("\t", null, shift))

        val fn = KeyDeckModifiers(fn = ModMode.ONE_SHOT)
        assertEquals("\u001b[5~", KeyDeckEncoder.encodeTerminalChar("\u001b[A", null, fn))
        assertEquals("\u001b[H", KeyDeckEncoder.encodeTerminalChar("\u001b[D", null, fn))
        assertEquals("\u001b[3~", KeyDeckEncoder.encodeTerminalSpecial("backspace", fn))

        // Kitty CSI-u Enter with Shift + Cmd (1 + 1 + 8 = 10)
        val shiftCmd = KeyDeckModifiers(shift = ModMode.ONE_SHOT, command = ModMode.ONE_SHOT)
        assertEquals("\u001b[13;10u", KeyDeckEncoder.encodeTerminalSpecial("return", shiftCmd, kittyFlags = 1))
        assertEquals("\u001b\r", KeyDeckEncoder.encodeTerminalSpecial("return", shiftCmd, kittyFlags = 0))
        assertEquals("\r", KeyDeckEncoder.encodeTerminalSpecial("return", KeyDeckModifiers(), kittyFlags = 1))
    }
}
