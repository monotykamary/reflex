package dev.reflex.phone

import dev.reflex.phone.ui.DefaultReflexCoreBridge
import dev.reflex.phone.ui.MeniscusDarkPalette
import dev.reflex.phone.ui.MeniscusLightPalette
import dev.reflex.phone.ui.ReflexNativeCore
import dev.reflex.phone.ui.RemotePointerEvent
import dev.reflex.phone.ui.meniscusPaletteFromRust
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.reflex_wire.ControlSurfaceMode
import uniffi.reflex_wire.DevicePosture
import uniffi.reflex_wire.KeyboardLayoutPreset
import uniffi.reflex_wire.ModifierKind
import uniffi.reflex_wire.ModifierMode

class ReflexCoreBridgeTest {

    @Test
    fun bridgeHandlesTerminalRemoteAndFeedWithoutCrashingInFallbackOrNativeMode() {
        val bridge = DefaultReflexCoreBridge()
        bridge.configure(origin = null, cookie = null, demoMode = true)

        // Terminal optimistic echo + command execution
        bridge.sendTerminalInput("help", "help")
        bridge.sendTerminalInput("\r")
        assertTrue(bridge.terminal.value.lines.isNotEmpty())

        // Remote desktop pointer + 350ms drag-lock + key + dictation
        bridge.sendRemotePointer(RemotePointerEvent.MoveDelta(0.05f, -0.02f))
        bridge.sendRemotePointer(RemotePointerEvent.DragLockChanged(true))
        assertEquals("Drag Locked", bridge.workspace.value.desktop.lastKeyPulse)
        bridge.sendRemotePointer(RemotePointerEvent.DragLockChanged(false))
        assertEquals("Dropped", bridge.workspace.value.desktop.lastKeyPulse)

        bridge.sendRemoteKey("a", "a")
        bridge.commitDictationToDesktop("ship option a", sendReturn = true)
        assertTrue(bridge.workspace.value.desktop.typedBuffer.contains("ship option a"))

        bridge.setMicPassthrough(true)
        assertTrue(bridge.workspace.value.desktop.micPassthroughLive)
        bridge.setMicPassthrough(false)
        assertFalse(bridge.workspace.value.desktop.micPassthroughLive)

        // Feed read / snooze / reply
        val firstId = bridge.feed.value.first().id
        bridge.markFeedRead(firstId)
        assertFalse(bridge.feed.value.first { it.id == firstId }.unread)
        bridge.replyFeed(firstId, "Looks great")
        assertTrue(bridge.feed.value.first { it.id == firstId }.replies.any { it.text == "Looks great" })
        bridge.snoozeFeed(firstId)
        assertTrue(bridge.feed.value.first { it.id == firstId }.snoozed)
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
        // Emitting a chord clears ONE_SHOT Control per proven gdp-wired law.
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
        bridge.sendTerminalInput("echo ok", "echo ok")
        val termSnap = bridge.rustTerminalSnapshot()
        assertNotNull(termSnap)
        assertEquals(64.toUShort(), termSnap!!.cols)
        assertEquals(24.toUShort(), termSnap.rows)

        // 4. FeedInboxHandle (gdp-wired FeedThreadLaw + FeedPriority)
        val unreadBefore = bridge.rustFeedUnreadCount()
        assertNotNull(unreadBefore)
        assertTrue(unreadBefore!! >= 1)
        bridge.markFeedRead("feed-1")
        val unreadAfter = bridge.rustFeedUnreadCount()!!
        assertEquals(unreadBefore - 1, unreadAfter)
    }
}
