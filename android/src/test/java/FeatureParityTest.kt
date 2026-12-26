package dev.reflex.phone

import dev.reflex.phone.ui.terminalThemeNames
import dev.reflex.phone.ui.WebRoute
import dev.reflex.phone.ui.MeniscusThemeMode
import dev.reflex.phone.ui.ReflexNativeCore
import dev.reflex.phone.ui.profileSpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.reflex_client.TerminalSessionHandle

class FeatureParityTest {

    @Test
    fun profileSpecKeepsOnlyOneProfileTag() {
        assertEquals("agy[tom]", profileSpec("agy", "tom"))
        assertEquals("agy[tom]", profileSpec("agy[tom]", "tom"))
    }

    @Test
    fun mobileTerminalThemeChoicesStartWithAuto() {
        assertEquals(9, terminalThemeNames.distinct().size)
        assertEquals("Auto", terminalThemeNames.first())
    }

    @Test
    fun selectsEmbeddedHostRoutes() {
        assertEquals("&reflexHost=feed#feed", WebRoute("feed").location())
        assertEquals("&reflexHost=desktops#desktops", WebRoute("desktops").location())
        assertEquals("&reflexHost=new", WebRoute("new").location())
    }

    @Test
    fun themeModePrefRoundTrips() {
        assertEquals(MeniscusThemeMode.SYSTEM, MeniscusThemeMode.fromPref("system"))
        assertEquals(MeniscusThemeMode.LIGHT, MeniscusThemeMode.fromPref("light"))
        assertEquals(MeniscusThemeMode.DARK, MeniscusThemeMode.fromPref("dark"))
        assertEquals(MeniscusThemeMode.SYSTEM, MeniscusThemeMode.fromPref(null))
    }

    @Test
    fun rustTerminalSessionStepHandlesStreamV1EchoOverlayAndOwnershipWhenNativeLoaded() {
        if (!ReflexNativeCore.isAvailable) return

        val handle = TerminalSessionHandle.newOffline(
            pane = "t1",
            cols = 80u,
            rows = 24u,
            isRemote = true,
        )
        try {
            // 1. Stream v1 negotiation emits visibility frame
            val streamStep = handle.handleTextFrame("""{"type":"stream","version":1}""", 1000uL)
            assertTrue(streamStep.outboundJson.any { it.contains("visibility") })

            // 2. Server state grants ownership to phone
            val stateStep = handle.handleTextFrame(
                """{"type":"state","gen":1,"owner":"phone","macOpen":true,"ptyCols":80,"ptyRows":24}""",
                1010uL,
            )
            assertTrue(stateStep.snapshot.ownership.owns)
            assertTrue(stateStep.snapshot.ownership.macOpen)

            // 3. Feed prompt bytes with special glyphs (⏺ ⏵⏵ ⎿ ✻ ❯)
            val promptBytes = "⏺ Bash(ok)\r\n⎿ ready\r\n❯ ".toByteArray(Charsets.UTF_8)
            val header = ByteArray(9)
            header[0] = 0 // raw uncompressed
            header[8] = 1 // serial = 1
            val binStep = handle.handleBinaryFrame(header + promptBytes, 1020uL)
            assertTrue(binStep.outboundJson.any { it.contains("\"applied\"") })

            // 4. Prepare input triggers real Rust OptimisticEcho overlay immediately!
            val echoStep = handle.prepareInput("hello", 1030uL)
            assertTrue(echoStep.outboundJson.any { it.contains("\"input\"") && it.contains("hello") })
            val overlay = echoStep.snapshot.echoOverlay
            assertNotNull("Expected live Rust echoOverlay on remote typing", overlay)
            assertEquals("hello", overlay!!.text)
            assertFalse(overlay.suppressed)

            // 5. Backspace updates echoOverlay cleanly
            val bsStep = handle.prepareInput("\u007f", 1040uL)
            assertEquals("hell", bsStep.snapshot.echoOverlay?.text)

            // 6. Scrollback offset & release ownership
            handle.setScrollOffset(5u)
            assertEquals(5u, handle.snapshot().scrollOffset)
            handle.setScrollOffset(0u)
            val releaseJson = handle.requestReleaseJson()
            assertNotNull(releaseJson)
            assertTrue(releaseJson!!.contains("release"))
        } finally {
            handle.close()
        }
    }
}
