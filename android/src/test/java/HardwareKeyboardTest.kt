package dev.reflex.phone

import android.view.InputDevice
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HardwareKeyboardTest {
    private fun matches(
        external: Boolean = true,
        enabled: Boolean = true,
        virtual: Boolean = false,
        sources: Int = InputDevice.SOURCE_KEYBOARD,
        type: Int = InputDevice.KEYBOARD_TYPE_ALPHABETIC,
    ) = isExternalKeyboard(external, enabled, virtual, sources, type)

    @Test
    fun acceptsFullExternalKeyboardsIncludingCombinedKeyboardAndMouse() {
        assertTrue(matches())
        assertTrue(matches(sources = InputDevice.SOURCE_KEYBOARD or InputDevice.SOURCE_MOUSE))
    }

    @Test
    fun ignoresNonTypingDevicesAndInactiveKeyboards() {
        assertFalse(matches(type = InputDevice.KEYBOARD_TYPE_NON_ALPHABETIC))
        assertFalse(matches(sources = InputDevice.SOURCE_GAMEPAD))
        assertFalse(matches(virtual = true))
        assertFalse(matches(external = false))
        assertFalse(matches(enabled = false))
    }
}
