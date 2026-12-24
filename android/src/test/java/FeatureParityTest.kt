package dev.reflex.phone

import androidx.compose.ui.graphics.Color
import dev.reflex.phone.ui.AnsiCellColor
import dev.reflex.phone.ui.DefaultReflexCoreBridge
import dev.reflex.phone.ui.MarkdownBlock
import dev.reflex.phone.ui.MeniscusThemeMode
import dev.reflex.phone.ui.ProfileWindowModel
import dev.reflex.phone.ui.ReflexMarkdownParser
import dev.reflex.phone.ui.ReflexNativeCore
import dev.reflex.phone.ui.TerminalThemes
import dev.reflex.phone.ui.appendDesktopQueryParam
import dev.reflex.phone.ui.groupProfileLimits
import dev.reflex.phone.ui.profileText
import dev.reflex.phone.ui.profileSpec
import dev.reflex.phone.ui.profileTint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uniffi.reflex_client.TerminalSessionHandle

class FeatureParityTest {

    @Test
    fun onlyProfileBracketsAndNameGetHarnessTint() {
        for (dark in listOf(true, false)) {
            val text = profileText("Start agy[tom] session", dark)
            val span = text.spanStyles.single()
            assertEquals("[tom]", text.text.substring(span.start, span.end))
            assertEquals(profileTint("agy", dark), span.item.color)
            assertTrue(profileText("agy", dark).spanStyles.isEmpty())
            assertEquals("agy[tom]", profileSpec("agy", "tom"))
            assertEquals("agy[tom]", profileSpec("agy[tom]", "tom"))
        }
    }

    @Test
    fun allEightTerminalThemesAndAutoResolveCleanly() {
        assertEquals(8, TerminalThemes.namedThemes.size)
        assertEquals(9, TerminalThemes.allOptionNames.size)
        assertEquals("Auto", TerminalThemes.allOptionNames.first())

        assertEquals("Tokyo Night", TerminalThemes.resolve("Auto", isDark = true).name)
        assertEquals("Tokyo Night Day", TerminalThemes.resolve("Auto", isDark = false).name)

        TerminalThemes.namedThemes.forEach { theme ->
            assertEquals(16, theme.ansi16.size)
            assertEquals(theme.name, TerminalThemes.resolve(theme.name, isDark = true).name)
            // Indexed 0..15 maps to theme ANSI-16
            assertEquals(theme.ansi16[4], theme.resolveColor(AnsiCellColor.Indexed(4), isBg = false))
            // RGB passes through unchanged
            val rgb = Color(0xFF123456)
            assertEquals(rgb, theme.resolveColor(AnsiCellColor.Rgb(rgb), isBg = false))
            assertNull(theme.resolveColor(AnsiCellColor.Default, isBg = false))
        }
        assertTrue(TerminalThemes.githubLight.isLight)
        assertFalse(TerminalThemes.dracula.isLight)
    }

    @Test
    fun markdownParserHandlesHeadingsListsQuotesCodeBlocksAndInlineFormatting() {
        val sample = """
            # Release Summary
            Built **zero-tofu** terminal with *Geist Mono* and `echoOverlay`.
            - Verified [docs](https://reflex.local/docs) and https://example.com
            1. First check
            > Always verify live on Android 14.
            ```kotlin
            val ok = true
            ```
        """.trimIndent()

        val blocks = ReflexMarkdownParser.parseBlocks(sample)
        assertTrue(blocks[0] is MarkdownBlock.Heading)
        assertEquals(1, (blocks[0] as MarkdownBlock.Heading).level)
        assertEquals("Release Summary", (blocks[0] as MarkdownBlock.Heading).text)

        assertTrue(blocks[1] is MarkdownBlock.Paragraph)
        assertTrue(blocks[2] is MarkdownBlock.BulletItem)
        assertEquals("•", (blocks[2] as MarkdownBlock.BulletItem).marker)
        assertTrue(blocks[3] is MarkdownBlock.BulletItem)
        assertEquals("1.", (blocks[3] as MarkdownBlock.BulletItem).marker)
        assertTrue(blocks[4] is MarkdownBlock.BlockQuote)
        assertTrue(blocks[5] is MarkdownBlock.CodeBlock)
        assertEquals("kotlin", (blocks[5] as MarkdownBlock.CodeBlock).language)
        assertEquals("val ok = true", (blocks[5] as MarkdownBlock.CodeBlock).code)

        val inline = ReflexMarkdownParser.buildInlineAnnotated(
            text = "Run `git status` in **bold** and visit https://example.com.",
            codeBg = Color.DarkGray,
            codeFg = Color.White,
            linkColor = Color.Blue,
        )
        assertTrue(inline.text.contains("git status"))
        assertTrue(inline.text.contains("bold"))
        assertTrue(inline.text.contains("https://example.com"))
    }

    @Test
    fun profileLimitsGroupMatchesFrontendProfilesTsx() {
        val windows = listOf(
            ProfileWindowModel("5 hours", 32, 1_700_000_000_000L),
            ProfileWindowModel("Week", 61, 1_700_500_000_000L),
            ProfileWindowModel("Sonnet · 5h", 14, null),
            ProfileWindowModel("Sonnet · Week", 48, null),
            ProfileWindowModel("Opus · Week", 85, null),
        )
        val grouped = groupProfileLimits(windows)
        assertEquals(3, grouped.size)
        assertEquals("All models", grouped[0].group)
        assertEquals(listOf("5h", "Week"), grouped[0].entries.map { it.first })
        assertEquals("Sonnet", grouped[1].group)
        assertEquals(listOf("5h", "Week"), grouped[1].entries.map { it.first })
        assertEquals("Opus", grouped[2].group)
        assertEquals(listOf("Week"), grouped[2].entries.map { it.first })
    }

    @Test
    fun desktopCanvasQueryParamPreservesExistingQueryAndFragment() {
        assertEquals(
            "https://mac.ts.net/desktop/this-mac/?present=canvas",
            appendDesktopQueryParam("https://mac.ts.net/desktop/this-mac/", "present", "canvas"),
        )
        assertEquals(
            "https://mac.ts.net/desktop/mini/?g=abc123&present=canvas#top",
            appendDesktopQueryParam("https://mac.ts.net/desktop/mini/?g=abc123#top", "present", "canvas"),
        )
        assertEquals(
            "https://mac.ts.net/desktop/mini/?g=abc123&present=canvas",
            appendDesktopQueryParam("https://mac.ts.net/desktop/mini/?g=abc123&present=video", "present", "canvas"),
        )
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
