import AppKit
import Testing
@testable import SwiftTerm

/// Regressions for inline TUI emulation mismatches between libghostty-vt
/// (herdr-core) and SwiftTerm 1.20.0 (Reflex): pending-wrap cursor/edit
/// commands, missing ECH/REP dirty ranges, split wide glyphs, end-of-line
/// VS16 widening, DECST8C tab stops and resize tab-stop bounds, IL/DL cursor
/// column reset and viewport-relative dirty ranges, and OSC 8 closure.
@Suite(.serialized)
final class InlineEmulationTests: TerminalDelegate {
    func send(source: Terminal, data: ArraySlice<UInt8>) {}

    private func terminal(cols: Int = 10, rows: Int = 5) -> Terminal {
        Terminal(delegate: self, options: TerminalOptions(cols: cols, rows: rows))
    }

    private func rowText(_ t: Terminal, _ row: Int) -> String {
        guard let line = t.getLine(row: row) else { return "" }
        var out = ""
        var col = 0
        while col < t.cols {
            let cd = line[col]
            let ch = t.getCharacter(for: cd)
            if ch == "\u{0}" {
                out.append(" ")
                col += 1
            } else {
                out.append(ch)
                col += max(1, Int(cd.width))
            }
        }
        while out.last == " " { out.removeLast() }
        return out
    }

    @Test func predictiveCursorTracksVisibleInputAfterScroll() {
        let t = terminal(cols: 16, rows: 5)
        t.feed(text: "old\r\nheader\r\n────────────\r\n> chec\r\n────────────\r\n\u{1b}[3;7H")
        #expect(t.viewportCursorRow == 2)
        t.buffer.yDisp -= 1
        #expect(t.getCursorLocation().y == 2)
        #expect(rowText(t, 2) == "────────────")
        #expect(t.viewportCursorRow == 3)
        #expect(rowText(t, t.viewportCursorRow) == "> chec")
        t.feed(text: "333")
        #expect(rowText(t, t.viewportCursorRow) == "> chec333")
    }

    @Test func blankResetWithShowCursorKeepsDelegateCursorVisibilityInLockstep() {
        final class CursorSpy: TerminalDelegate {
            var hidden = false
            func send(source: Terminal, data: ArraySlice<UInt8>) {}
            func showCursor(source: Terminal) { hidden = false }
            func hideCursor(source: Terminal) { hidden = true }
        }
        let spy = CursorSpy()
        let t = Terminal(delegate: spy, options: TerminalOptions(cols: 20, rows: 5))
        t.feed(text: "\u{1b}[?25l")
        #expect(spy.hidden == true)

        // CorePaint.blank appends CSI ?25h after ESC c so both terminal and delegate
        // return to visible before the next paint emits CSI ?25l.
        t.feed(text: "\u{1b}[?1049h\u{1b}[2J\u{1b}[?1049l\u{1b}c\u{1b}[?25h")
        #expect(spy.hidden == false)

        t.feed(text: "\u{1b}[?25l")
        #expect(spy.hidden == true)
    }

    @Test func pendingWrapCursorUpAndVPAClearPendingWrap() {
        let t1 = terminal()
        t1.feed(text: "0123456789\r\n" + String(repeating: "─", count: 10) + "\u{1b}[1AZ")
        #expect(rowText(t1, 0) == "012345678Z")
        #expect(rowText(t1, 1) == String(repeating: "─", count: 10))

        let t2 = terminal()
        t2.feed(text: "0123456789\r\nABCDEFGHIJ\u{1b}[1dZ")
        #expect(rowText(t2, 0) == "012345678Z")
        #expect(rowText(t2, 1) == "ABCDEFGHIJ")
    }

    @Test func pendingWrapCursorBackwardMovesFromLastColumn() {
        let t1 = terminal()
        t1.feed(text: "ABCDEFGHIJ\u{1b}[1DZ")
        #expect(rowText(t1, 0) == "ABCDEFGHZJ")
        #expect(t1.getCursorLocation() == (9, 0))

        let t2 = terminal()
        t2.feed(text: "ABCDEFGHIJ\u{1b}[3DZ")
        #expect(rowText(t2, 0) == "ABCDEFZHIJ")
        #expect(t2.getCursorLocation() == (7, 0))
    }

    @Test func pendingWrapEraseInsertAndDeleteTargetLastColumn() {
        let el = terminal()
        el.feed(text: "ABCDEFGHIJ\u{1b}[K")
        #expect(rowText(el, 0) == "ABCDEFGHI")

        let ed = terminal()
        ed.feed(text: "ABCDEFGHIJ\u{1b}[J")
        #expect(rowText(ed, 0) == "ABCDEFGHI")

        let ech = terminal()
        ech.feed(text: "ABCDEFGHIJ\u{1b}[1X")
        #expect(rowText(ech, 0) == "ABCDEFGHI")

        let dch = terminal()
        dch.feed(text: "ABCDEFGHIJ\u{1b}[1P")
        #expect(rowText(dch, 0) == "ABCDEFGHI")

        let ich = terminal()
        ich.feed(text: "ABCDEFGHIJ\u{1b}[1@")
        #expect(rowText(ich, 0) == "ABCDEFGHI")
    }

    @Test func echAndRepMarkDirtyRowsForRedraw() {
        let ech = terminal()
        ech.feed(text: "hello")
        ech.clearUpdateRange()
        ech.feed(text: "\r\u{1b}[3X")
        #expect(ech.getUpdateRange() != nil)
        #expect(rowText(ech, 0) == "   lo")

        let rep = terminal()
        rep.feed(text: "─")
        rep.clearUpdateRange()
        rep.feed(text: "\u{1b}[4b")
        #expect(rep.getUpdateRange() != nil)
        #expect(rowText(rep, 0) == "─────")
    }

    @Test func overwritingOrErasingWideGlyphHalvesClearsCompanionCell() {
        // Right half overwrite via ASCII fast path
        let rightAscii = terminal()
        rightAscii.feed(text: "🔥X\r\u{1b}[1CA")
        #expect(rowText(rightAscii, 0) == " AX")

        // Right half overwrite via non-ASCII path
        let rightUnicode = terminal()
        rightUnicode.feed(text: "🔥X\r\u{1b}[1C─")
        #expect(rowText(rightUnicode, 0) == " ─X")

        // Left half overwrite leaves a clean width-1 blank at col 1
        let left = terminal()
        left.feed(text: "🔥X\rA")
        #expect(rowText(left, 0) == "A X")
        #expect(left.getLine(row: 0)?[1].width == 1)

        // ECH on right half clears the leading wide cell too
        let echRight = terminal()
        echRight.feed(text: "🔥X\r\u{1b}[1C\u{1b}[1X")
        #expect(rowText(echRight, 0) == "  X")

        // ECH on left half clears the trailing placeholder too
        let echLeft = terminal()
        echLeft.feed(text: "🔥X\r\u{1b}[1X")
        #expect(rowText(echLeft, 0) == "  X")
        #expect(echLeft.getLine(row: 0)?[1].width == 1)

        // Wide glyph at right edge + pending-wrap CUU / CUB
        let wideCuu = terminal()
        wideCuu.feed(text: "line0\r\n01234567🔥\u{1b}[1AZ")
        #expect(rowText(wideCuu, 0) == "line0    Z")
        #expect(rowText(wideCuu, 1) == "01234567🔥")

        let wideCub = terminal()
        wideCub.feed(text: "01234567🔥\u{1b}[1DZ")
        #expect(rowText(wideCub, 0) == "01234567Z")
    }

    @Test func repRepeatsWideGlyphNotTrailingPlaceholder() {
        let t = terminal()
        t.feed(text: "🔥\u{1b}[2bX")
        #expect(rowText(t, 0) == "🔥🔥🔥X")
        #expect(t.getCursorLocation() == (7, 0))
    }

    @Test func vs16AtLastColumnWrapsWideGlyphToNextRow() {
        let t = terminal()
        t.feed(text: "012345678\u{26A0}\u{FE0F}Z")
        #expect(rowText(t, 0) == "012345678")
        #expect(rowText(t, 1) == "\u{26A0}\u{FE0F}Z")
        #expect(t.getCursorLocation() == (3, 1))
    }

    @Test func combiningMarkWithScrollbackMarksScreenRow() {
        let t = terminal(cols: 10, rows: 3)
        t.feed(text: "L0\r\nL1\r\nL2\r\nL3\r\ne")
        t.clearUpdateRange()
        t.feed(text: "\u{0301}")
        let range = t.getUpdateRange()
        #expect(range?.startY == 2 && range?.endY == 2)
    }

    @MainActor
    @Test func predictionHidesOnlyTheAppKitCaretAcrossRedraws() {
        _ = NSApplication.shared
        let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 480, height: 160))
        let terminal = view.getTerminal()
        view.feed(text: "› ")
        view.setCaretCoveredByOverlay(true)
        #expect(view.caretView.isHidden)
        #expect(!terminal.cursorHidden)

        // Partial acknowledgements can hide and reattach the native caret.
        view.feed(text: "\u{1b}[?25lasd\u{1b}[?25h")
        #expect(view.caretView.superview === view)
        #expect(view.caretView.isHidden)
        #expect(!terminal.cursorHidden)
        view.prepareOverlayHandoff()
        #expect(terminal.getUpdateRange() == nil)
        #expect(view.caretView.frame.minX > 0)
        view.setCaretCoveredByOverlay(false)
        #expect(!view.caretView.isHidden)
        #expect(view.caretView.superview === view)

        // Clearing a prediction must also respect a TUI's hidden cursor.
        view.setCaretCoveredByOverlay(true)
        view.feed(text: "\u{1b}[?25l")
        view.setCaretCoveredByOverlay(false)
        #expect(terminal.cursorHidden)
        #expect(view.caretView.superview == nil)
        view.feed(text: "\u{1b}[?25h")
        #expect(view.caretView.superview === view)
        #expect(!view.caretView.isHidden)
    }

    @MainActor
    @Test func wideRightHalfOverwriteRendersNewGlyphInTerminalView() {
        _ = NSApplication.shared
        let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 400, height: 120))
        view.feed(text: "🔥X\r\u{1b}[1CA")
        let t = view.getTerminal()
        let info = view.buildAttributedString(row: 0, line: t.displayBuffer.lines[0], cols: t.cols)
        let rendered = info.segments.map(\.attributedString.string).joined()
        #expect(!rendered.contains("🔥"))
        #expect(rendered.hasPrefix(" AX"))
    }

    @Test func decst8cResetsTabStopsAcrossFullWidth() {
        // Simulate an attach-race terminal where tab stops past col 80 were
        // cleared on a 107-col grid, followed by CSI ?5W (DECST8C) before
        // forward/backward tab movement.
        let t = terminal(cols: 107, rows: 5)
        t.feed(text: "\u{1b}[3g\u{1b}[9G\u{1b}H\u{1b}[81G\u{1b}H")
        t.feed(text: "\u{1b}[?5W\u{1b}[91G\tX")
        #expect(rowText(t, 0) == String(repeating: " ", count: 96) + "X")
        #expect(rowText(t, 1) == "")
        #expect(t.getCursorLocation() == (97, 0))

        // Backward tab (CBT) from col 90 must hit 88, 80, 72, 64, 56, 48, 40.
        t.feed(text: "\r\n\u{1b}[91G\u{1b}[7ZY")
        #expect(rowText(t, 1) == String(repeating: " ", count: 40) + "Y")
        #expect(t.getCursorLocation() == (41, 1))
    }

    @Test func resizeMaintainsTabStopBoundsAndColumns() {
        let t = terminal(cols: 107, rows: 5)
        t.resize(cols: 80, rows: 5)
        #expect(t.buffer.tabStops.count == 80)
        t.resize(cols: 107, rows: 5)
        #expect(t.buffer.tabStops.count == 107)
        t.feed(text: "\u{1b}[91G\tZ")
        #expect(rowText(t, 0) == String(repeating: " ", count: 96) + "Z")
    }

    @Test func insertAndDeleteLinesResetCursorColumnAndKeepViewportDirtyRange() {
        let il = terminal(cols: 10, rows: 4)
        il.feed(text: "S0\r\nS1\r\nR0\r\n12345\r\ntail\u{1b}[3;6H")
        il.clearUpdateRange()
        il.feed(text: "\u{1b}[1LX")
        #expect(rowText(il, 1) == "R0")
        #expect(rowText(il, 2) == "X")
        #expect(rowText(il, 3) == "12345")
        if let range = il.getUpdateRange() {
            #expect(range.startY >= 0 && range.endY < il.rows)
        } else {
            Issue.record("IL should mark dirty rows")
        }

        let dl = terminal(cols: 10, rows: 4)
        dl.feed(text: "S0\r\nS1\r\nR0\r\n12345\r\ntail\u{1b}[3;6H")
        dl.clearUpdateRange()
        dl.feed(text: "\u{1b}[1MX")
        #expect(rowText(dl, 1) == "R0")
        #expect(rowText(dl, 2) == "Xail")
        if let range = dl.getUpdateRange() {
            #expect(range.startY >= 0 && range.endY < dl.rows)
        } else {
            Issue.record("DL should mark dirty rows")
        }
    }

    @Test func osc8WithParamsAndEmptyUriClosesHyperlink() {
        let t = terminal(cols: 20, rows: 3)
        t.feed(text: "\u{1b}]8;id=link1;https://example.com\u{07}hi\u{1b}]8;id=link1;\u{07}ok")
        let line = t.getLine(row: 0)!
        #expect(line[0].hasPayload)
        #expect(line[1].hasPayload)
        #expect(!line[2].hasPayload)
        #expect(!line[3].hasPayload)
    }

    @Test func decawmOffPartialAsciiRunDoesNotReprocessPrefix() {
        let t = terminal(cols: 10, rows: 3)
        t.feed(text: "\u{1b}[?7l0123456789AB\u{1b}[?7hX")
        #expect(rowText(t, 0) == "012345678B")
        #expect(rowText(t, 1) == "X")
    }

    @MainActor
    @Test func scrolledUpSelectionSurvivesStreamingOutputAndLinefeeds() {
        let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 480, height: 160),
                                options: TerminalOptions(cols: 40, rows: 6, scrollback: 20))
        // Reflex keeps allowMouseReporting enabled while an agent runs even in
        // non-alt-screen inline TUIs (mouseMode == .off).
        view.allowMouseReporting = true
        for i in 0..<18 {
            view.feed(text: "line-\(i) hello world\r\n")
        }
        view.scrollUp(lines: 8)
        let beforeDisp = view.getTerminal().displayBuffer.yDisp
        #expect(beforeDisp < view.getTerminal().displayBuffer.yBase)

        // Select "line-5 hello" inside scrollback.
        view.selection.setSelection(start: Position(col: 0, row: 5), end: Position(col: 12, row: 5))
        #expect(view.selectionActive)
        #expect(view.getSelection() == "line-5 hello")

        // Simulate inline TUI activity (spinner redraw + streaming lines).
        view.feed(text: "\r⠋ working...\r\nmore activity 1\r\nmore activity 2\r\n")
        #expect(view.selectionActive)
        #expect(view.getSelection() == "line-5 hello")

        // Entering the alternate screen clears the normal-buffer selection cleanly.
        view.feed(text: "\u{1b}[?1049h")
        #expect(!view.selectionActive)
    }
}
