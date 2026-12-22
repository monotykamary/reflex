import dev.reflex.phone.ui.KeyDeckEncoder
import dev.reflex.phone.ui.KeyDeckLayouts
import dev.reflex.phone.ui.KeyDeckModifiers
import dev.reflex.phone.ui.KeyDeckTransitions
import dev.reflex.phone.ui.ModKey
import dev.reflex.phone.ui.ModMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeyDeckTest {
    @Test
    fun modifierTransitionLawMatchesSpec() {
        var mods = KeyDeckModifiers()
        // Standard modifiers: OFF -> ONE_SHOT -> LOCKED -> OFF
        for (key in listOf(ModKey.CONTROL, ModKey.OPTION, ModKey.COMMAND, ModKey.FN)) {
            mods = KeyDeckTransitions.tap(mods, key)
            assertEquals(ModMode.ONE_SHOT, mods.modeOf(key))
            mods = KeyDeckTransitions.tap(mods, key)
            assertEquals(ModMode.LOCKED, mods.modeOf(key))
            mods = KeyDeckTransitions.tap(mods, key)
            assertEquals(ModMode.OFF, mods.modeOf(key))
        }

        // Shift tap: OFF -> ONE_SHOT -> OFF; holdShift -> LOCKED
        mods = KeyDeckTransitions.tap(mods, ModKey.SHIFT)
        assertEquals(ModMode.ONE_SHOT, mods.shift)
        mods = KeyDeckTransitions.tap(mods, ModKey.SHIFT)
        assertEquals(ModMode.OFF, mods.shift)
        mods = KeyDeckTransitions.holdShift(mods)
        assertEquals(ModMode.LOCKED, mods.shift)
        assertTrue(mods.isShiftEffective)

        // Consume clears ONE_SHOT but preserves LOCKED and CAPS
        mods = KeyDeckTransitions.tap(mods, ModKey.CONTROL) // ONE_SHOT
        mods = KeyDeckTransitions.tap(mods, ModKey.COMMAND) // ONE_SHOT
        mods = KeyDeckTransitions.tap(mods, ModKey.COMMAND) // LOCKED
        mods = KeyDeckTransitions.tap(mods, ModKey.CAPS)    // LOCKED
        val after = KeyDeckTransitions.consume(mods)
        assertEquals(ModMode.OFF, after.control)
        assertEquals(ModMode.LOCKED, after.command)
        assertEquals(ModMode.LOCKED, after.shift)
        assertEquals(ModMode.LOCKED, after.caps)
        assertFalse(after.control != ModMode.OFF)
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

    @Test
    fun compactAndClamshellLayoutGeometryMatchesUxSpec() {
        // Compact Portrait 5-row layout
        assertEquals(5, KeyDeckLayouts.portraitLayer1.size)
        assertEquals(11, KeyDeckLayouts.portraitRow1.size)
        assertEquals(11, KeyDeckLayouts.portraitRow2.size)
        assertEquals(10, KeyDeckLayouts.portraitRow3.size)
        assertEquals(9, KeyDeckLayouts.portraitRow4.size) // shift + 7 letters (z..m) + delete = 10.1u
        assertEquals(6, KeyDeckLayouts.portraitRow5.size)
        // Symbol / Fn Layer 2
        assertEquals(5, KeyDeckLayouts.portraitLayer2.size)

        // Full 6-Row Clamshell layout
        assertEquals(13, KeyDeckLayouts.clamshellRow0.size) // esc + 12 media/Fn keys
        assertEquals(14, KeyDeckLayouts.clamshellRow1.size) // dual-legend numbers + delete
        assertEquals(14, KeyDeckLayouts.clamshellRow2.size)
        assertEquals(13, KeyDeckLayouts.clamshellRow3.size)
        assertEquals(12, KeyDeckLayouts.clamshellRow4.size)
        assertEquals(7, KeyDeckLayouts.clamshellRow5Leading.size) // + 3-col inverted-T arrows
        assertEquals("F12", KeyDeckLayouts.clamshellRow0.last().fnLabel)
    }
}
