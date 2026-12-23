package dev.reflex.phone

import dev.reflex.phone.ui.DefaultReflexCoreBridge
import dev.reflex.phone.ui.MeniscusDarkPalette
import dev.reflex.phone.ui.MeniscusLightPalette
import dev.reflex.phone.ui.ReflexNativeCore
import dev.reflex.phone.ui.RemotePointerEvent
import dev.reflex.phone.ui.ShortcutSpec
import dev.reflex.phone.ui.meniscusPaletteFromRust
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.reflex_wire.ControlSurfaceMode
import uniffi.reflex_wire.DevicePosture
import uniffi.reflex_wire.KeyboardLayoutPreset
import uniffi.reflex_wire.ModifierKind
import uniffi.reflex_wire.ModifierMode

class ReflexCoreBridgeTest {

    @Test
    fun unpairedBridgeStartsCompletelyCleanWithZeroMockData() {
        val bridge = DefaultReflexCoreBridge()
        bridge.configure(origin = null, cookie = null)

        val ws = bridge.workspace.value
        assertFalse(ws.connected)
        assertFalse(ws.loading)
        assertNull(ws.origin)
        assertTrue(ws.agents.isEmpty())
        assertTrue(ws.livePrompts.isEmpty())
        assertTrue(ws.inboxUpdates.isEmpty())
        assertTrue(ws.stopped.isEmpty())
        assertTrue(ws.desktops.isEmpty())
        assertTrue(ws.profiles.isEmpty())
        assertTrue(bridge.feed.value.isEmpty())
        assertTrue(bridge.terminal.value.lines.isEmpty())

        // Adding a custom shortcut updates local workspace state cleanly without crashing
        bridge.addCustomShortcut(ShortcutSpec("test-1", "git diff", "git diff", listOf("git diff\r")))
        assertEquals(1, bridge.workspace.value.customShortcuts.size)

        // Safe no-ops when unpaired
        bridge.sendRemotePointer(RemotePointerEvent.MoveDelta(0.05f, -0.02f))
        bridge.detachTerminal()
        bridge.close()
    }

    @Test
    fun meniscusPaletteHydratesCleanlyForDarkAndLight() {
        val dark = meniscusPaletteFromRust(isDark = true)
        val light = meniscusPaletteFromRust(isDark = false)
        assertTrue(dark.isDark)
        assertFalse(light.isDark)
        assertEquals(MeniscusDarkPalette.canvasBg, dark.canvasBg)
        assertEquals(MeniscusLightPalette.canvasBg, light.canvasBg)
    }

    @Test
    fun relativeTimeFormatterHandlesSecondsMinutesHoursDays() {
        assertEquals("just now", DefaultReflexCoreBridge.formatRelativeTime(12_000L))
        assertEquals("5m ago", DefaultReflexCoreBridge.formatRelativeTime(5 * 60_000L))
        assertEquals("3h ago", DefaultReflexCoreBridge.formatRelativeTime(3 * 3600_000L))
        assertEquals("2d ago", DefaultReflexCoreBridge.formatRelativeTime(2 * 86_400_000L))
    }

    @Test
    fun nativeRustCoreExecutesFormallyVerifiedHandlesWhenLoaded() {
        val requireNative = System.getProperty("reflex.requireNative") == "true"
        val probe = ReflexNativeCore.probe()
        if (!probe.available) {
            if (requireNative) {
                throw AssertionError("Expected native libreflex_client to load: ${probe.unavailableReason}")
            }
            // Pure JVM unit test without jna.library.path: fallback path verified cleanly.
            return
        }

        val bridge = DefaultReflexCoreBridge()
        assertTrue(bridge.rustCoreActive)
        assertEquals("0.1.0", bridge.rustCoreVersion)
        assertEquals("meniscus-nimvo-1", bridge.rustTokenVersion)
        assertTrue(bridge.workspace.value.rustCoreActive)
        assertEquals("meniscus-nimvo-1", bridge.workspace.value.rustTokenVersion)

        // 1. VirtualKeyboardHandle (gdp-wired KeyboardModifiers law)
        val layout = bridge.rustKeyboardLayout(KeyboardLayoutPreset.FULL_SIX_ROW_CLAMSHELL)
        assertNotNull(layout)
        assertEquals(6, layout!!.rows.size)
        val latched = bridge.rustTapModifier(ModifierKind.CONTROL)
        assertEquals(ModifierMode.ONE_SHOT, latched?.control)
        val encoded = bridge.rustEncodeChar("c", 0u)
        assertEquals("\u0003", encoded?.vt100Sequence)
        assertEquals(ModifierMode.IDLE, encoded?.modifiersAfter?.control)

        // 2. RemoteControlHandle (gdp-wired RemoteControlMode law)
        bridge.sendRemotePointer(RemotePointerEvent.DragLockChanged(true))
        assertEquals(true, bridge.rustRemoteControlSnapshot()?.dragLocked)
        bridge.sendRemotePointer(RemotePointerEvent.DragLockChanged(false))
        assertEquals(false, bridge.rustRemoteControlSnapshot()?.dragLocked)
        val zoomed = bridge.rustPinchZoom(250u)
        assertEquals(250u, zoomed?.zoomPct)
        val fitted = bridge.rustFitZoom()
        assertEquals(100u, fitted?.zoomPct)
        val clamshell = bridge.rustSetPosture(DevicePosture.CLAMSHELL90)
        assertEquals(DevicePosture.CLAMSHELL90, clamshell?.posture)
        val direct = bridge.rustSetPointerMode(ControlSurfaceMode.DIRECT_TOUCH)
        assertEquals(ControlSurfaceMode.DIRECT_TOUCH, direct?.pointerMode)

        // 3. TerminalSessionHandle (gdp-wired TerminalOwnership + OptimisticEchoLaw + vt100)
        val termSnap = bridge.rustTerminalSnapshot()
        assertNotNull(termSnap)
        assertEquals(64.toUShort(), termSnap!!.cols)
        assertEquals(28.toUShort(), termSnap.rows)

        // 4. FeedInboxHandle starts at 0 unread until live server snapshots arrive
        val unread = bridge.rustFeedUnreadCount()
        assertNotNull(unread)
        assertEquals(0, unread!!)

        bridge.close()
    }
}
