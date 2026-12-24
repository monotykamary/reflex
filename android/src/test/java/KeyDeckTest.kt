import dev.reflex.phone.ui.AnsiSpan
import dev.reflex.phone.ui.TerminalGridSnapshot
import dev.reflex.phone.ui.TerminalLine
import dev.reflex.phone.ui.isEditorRow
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
    fun onlyLiveEditorTapsOpenKeys() {
        val lines = listOf("transcript", "──────", "› Ask", "", "──────", "status")
            .mapIndexed { i, text -> TerminalLine(i, listOf(AnsiSpan(text))) }
        val grid = TerminalGridSnapshot(lines = lines, cursorRow = 2)
        assertTrue(grid.isEditorRow(3))
        assertFalse(grid.isEditorRow(0))
        assertFalse(grid.isEditorRow(5))
        assertFalse(grid.copy(scrollOffset = 1).isEditorRow(2))
        assertFalse(grid.copy(inReplay = true).isEditorRow(2))
    }

    @Test
    fun savedStepsEmitTerminalInput() {
        fun step(key: String, vararg mods: ModKey) = KeyDeckEncoder.shortcutBytes(key, mods.toSet())
        assertEquals("\u001b[1;2D", step("←", ModKey.SHIFT))
        assertEquals("\u0003ls\r", step("C", ModKey.CONTROL) + step("L") + step("S") + step("return"))
        assertEquals("\u001b[Z", step("tab", ModKey.SHIFT))
        assertEquals("\u001b[24~", step("F12"))
        assertEquals("!", step("1", ModKey.SHIFT))
    }

    @Test
    fun terminalTopRowSendsKeysInsteadOfDesktopActionNames() {
        val keys = KeyDeckLayouts.terminalRow0
        assertEquals(13, keys.size)
        assertEquals("\u001b", keys.first().output)
        for (n in 1..12) {
            assertEquals("F$n", keys[n].primary)
            assertEquals(KeyDeckEncoder.functionKey(n), keys[n].output)
            assertTrue(keys[n].action == null)
        }
    }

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
        assertTrue(KeyDeckLayouts.portraitLayer2.flatten().any { it.modKey == ModKey.SHIFT })
    }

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
