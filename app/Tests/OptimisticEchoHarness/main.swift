import Foundation

// Deterministic unit tests for OptimisticEchoEngine (app/Sources/Reflex/OptimisticEcho.swift).

final class FakeScreen: EchoScreen {
    let cols: Int
    let rows: Int
    var isAlternate = false
    var isScrolledUp = false
    var isSyncing = false
    var cursorHidden = false
    var cursorX = 0
    var cursorY = 0
    private var grid: [[EchoCell]]

    init(cols: Int = 80, rows: Int = 24) {
        self.cols = cols
        self.rows = rows
        self.grid = Array(repeating: Array(repeating: .blank, count: cols), count: rows)
    }

    func cell(row: Int, col: Int) -> EchoCell {
        guard row >= 0, row < rows, col >= 0, col < cols else { return .blank }
        return grid[row][col]
    }

    func rowText(_ row: Int) -> String {
        guard row >= 0, row < rows else { return "" }
        return String(grid[row].map(\.ch))
    }

    func put(_ row: Int, _ col: Int, _ text: String, isInverse: Bool = false, isDim: Bool = false, isMuted: Bool = false, bgRGB: UInt32? = nil) {
        for (i, ch) in text.enumerated() where col + i < cols {
            grid[row][col + i] = EchoCell(ch: ch, isInverse: isInverse, isDim: isDim, isMuted: isMuted, bgRGB: bgRGB)
        }
    }

    func clearRow(_ row: Int) {
        guard row >= 0, row < rows else { return }
        for c in 0..<cols { grid[row][c] = .blank }
    }
}

final class FakeTimer: AnyObject {
    let fireAt: Double
    let block: () -> Void
    var cancelled = false
    init(fireAt: Double, block: @escaping () -> Void) {
        self.fireAt = fireAt
        self.block = block
    }
}

final class Harness {
    var now: Double = 1000
    let screen: FakeScreen
    var renders: [EchoOverlayState?] = []
    private var timers: [FakeTimer] = []
    lazy var engine: OptimisticEchoEngine = {
        OptimisticEchoEngine(
            enabled: initialEnabled,
            isRemote: initialRemote,
            readScreen: { [weak self] in self?.screen },
            onRender: { [weak self] s in self?.renders.append(s) },
            nowMs: { [weak self] in self?.now ?? 0 },
            scheduleTimer: { [weak self] ms, block in
                guard let self else { return nil }
                let t = FakeTimer(fireAt: self.now + ms, block: block)
                self.timers.append(t)
                return t
            },
            cancelTimer: { token in
                (token as? FakeTimer)?.cancelled = true
            }
        )
    }()

    private let initialEnabled: Bool
    private let initialRemote: Bool

    init(isRemote: Bool = true, enabled: Bool = true, cols: Int = 80, rows: Int = 24) {
        self.screen = FakeScreen(cols: cols, rows: rows)
        self.initialRemote = isRemote
        self.initialEnabled = enabled
        _ = engine
    }

    func advance(_ ms: Double) {
        now += ms
        var fired = true
        while fired {
            fired = false
            for i in timers.indices {
                let t = timers[i]
                if !t.cancelled && t.fireAt <= now {
                    t.cancelled = true
                    t.block()
                    fired = true
                    break
                }
            }
            timers.removeAll { $0.cancelled }
        }
    }
}

var fails = 0
func check(_ ok: Bool, _ what: String) {
    print((ok ? "PASS " : "FAIL ") + what)
    if !ok { fails += 1 }
}

// 1. Printable classifier
check(OptimisticEchoEngine.isSingleCellPrintable("a") == "a", "accepts ASCII char")
check(OptimisticEchoEngine.isSingleCellPrintable(" ") == " ", "accepts space")
check(OptimisticEchoEngine.isSingleCellPrintable("é") == "é", "accepts Latin-1 char")
check(OptimisticEchoEngine.isSingleCellPrintable("ab") == nil, "rejects multi-char paste")
check(OptimisticEchoEngine.isSingleCellPrintable("\r") == nil, "rejects control byte")
check(OptimisticEchoEngine.isSingleCellPrintable("🔥") == nil, "rejects emoji")
check(OptimisticEchoEngine.isSingleCellPrintable("中") == nil, "rejects CJK wide char")

// 2. Remote shell progressive confirmation & RTT EMA
do {
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorY = 5
    h.screen.cursorX = 2

    h.engine.handleInput(ArraySlice("h".utf8))
    h.engine.handleInput("e")
    h.engine.handleInput("l")
    h.engine.handleInput("l")
    h.engine.handleInput("o")
    check(h.engine.overlayState == EchoOverlayState(row: 5, col: 2, text: "hello", clearCols: 6, showCaret: true),
          "remote shell predicts immediately on keystroke 1")

    h.advance(110)
    h.screen.put(5, 2, "he")
    h.screen.cursorX = 4
    h.engine.onOutputApplied()
    check(h.engine.overlayState == EchoOverlayState(row: 5, col: 4, text: "llo", clearCols: 4, showCaret: true),
          "partial confirmation trims confirmed prefix smoothly")
    check(h.engine.emaRttMs == 110, "records EMA RTT sample on confirmation")

    h.advance(25)
    h.screen.put(5, 4, "llo")
    h.screen.cursorX = 7
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil && !h.engine.hasPending, "full confirmation clears overlay")
}

// 3. Space confirmation guard against pre-existing blank cells
do {
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorY = 5
    h.screen.cursorX = 2

    h.engine.handleInput(" ")
    h.engine.handleInput("x")
    h.advance(40)
    h.screen.put(0, 0, "status")
    h.engine.onOutputApplied()
    check(h.engine.overlayState == EchoOverlayState(row: 5, col: 2, text: " x", clearCols: 3, showCaret: true),
          "blank cell does not falsely confirm space before cursor advances")

    h.advance(60)
    h.screen.cursorX = 3
    h.engine.onOutputApplied()
    check(h.engine.overlayState == EchoOverlayState(row: 5, col: 3, text: "x", clearCols: 2, showCaret: true),
          "space confirms once live cursor moves past it")

    h.screen.put(5, 3, "x")
    h.screen.cursorX = 4
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "char after space confirms cleanly")
}

// 4. Claude Code hidden cursor + isolated inverse cell + dim placeholder + spinner + row shift
do {
    let h = Harness(isRemote: true)
    h.screen.cursorHidden = true
    h.screen.put(10, 0, "❯ ")
    h.screen.put(10, 2, "T", isInverse: true, isDim: true)
    h.screen.put(10, 3, "ry \"fix tests\"", isDim: true)
    h.screen.put(10, 50, "shift+tab", isDim: true)

    let anchor = OptimisticEchoEngine.findTypingAnchor(h.screen)
    check(anchor?.row == 10 && anchor?.col == 2, "detects Claude Code isolated inverse cursor on prompt row")
    check(anchor?.placeholderClearCols == "Try \"fix tests\"".count,
          "masks contiguous dim placeholder without covering right-aligned hints")

    h.engine.handleInput("T")
    h.engine.handleInput("h")
    check(h.engine.overlayState == EchoOverlayState(row: 10, col: 2, text: "Th", clearCols: "Try \"fix tests\"".count, showCaret: true),
          "predicts over Claude Code placeholder cleanly")

    // Spinner tick on another row
    h.advance(50)
    h.screen.put(8, 0, "✻ Thinking…")
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.text == "Th", "spinner ticks on other rows keep overlay steady")

    // Prompt shifts down 1 row and 'T' echoes non-dim with inverse cursor at col 3
    h.advance(70)
    h.screen.clearRow(10)
    h.screen.put(11, 0, "❯ T")
    h.screen.put(11, 3, " ", isInverse: true)
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.row == 11 && h.engine.overlayState?.col == 3 && h.engine.overlayState?.text == "h",
          "tracks prompt row shift and confirms 'T' only when real non-dim text echoes")

    h.screen.put(11, 3, "h")
    h.screen.put(11, 4, " ", isInverse: true)
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "Claude Code prediction clears when fully confirmed")
}

// 5. Optimistic Backspace + recentlyPopped suppression (abc⌫d)
do {
    let h = Harness(isRemote: true)
    h.screen.put(4, 0, "$ ")
    h.screen.cursorY = 4
    h.screen.cursorX = 2

    h.engine.handleInput("a")
    h.engine.handleInput("b")
    h.engine.handleInput("c")
    h.engine.handleInput("\u{7f}")
    check(h.engine.overlayState?.text == "ab", "optimistic backspace pops immediately")
    h.engine.handleInput("d")
    check(h.engine.overlayState?.text == "abd", "typing after optimistic backspace continues smoothly")

    h.advance(80)
    h.screen.put(4, 2, "ab")
    h.screen.cursorX = 4
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.col == 4 && h.engine.overlayState?.text == "d", "ab confirms leaving d")

    // Transient pre-backspace 'c' echoes briefly
    h.advance(20)
    h.screen.put(4, 4, "c")
    h.screen.cursorX = 5
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.text == "d", "recentlyPopped absorbs transient pre-backspace echo")

    h.advance(20)
    h.screen.put(4, 4, "d")
    h.screen.cursorX = 5
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "retyped char after backspace confirms cleanly")
}

// 6. Enter freeze & unfreeze
do {
    let h = Harness(isRemote: true)
    h.screen.put(3, 0, "$ ")
    h.screen.cursorY = 3
    h.screen.cursorX = 2

    h.engine.handleInput("l")
    h.engine.handleInput("s")
    h.engine.handleInput("\r")
    check(h.engine.overlayState == EchoOverlayState(row: 3, col: 2, text: "ls", clearCols: 3, showCaret: false),
          "Enter freezes overlay without caret")
    h.advance(OptimisticEchoEngine.freezeMaxMs + 10)
    check(h.engine.overlayState == nil, "frozen overlay expires at freezeMaxMs")

    h.advance(500)
    h.engine.handleInput("p")
    h.engine.handleInput("\r")
    check(h.engine.overlayState?.showCaret == false, "Enter freezes again")
    // Unrelated spinner/status tick on another row must not flash/clear the frozen overlay.
    h.screen.put(0, 0, "⠋ thinking…")
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.showCaret == false, "frozen overlay survives unrelated spinner tick")
    // Once the prompt row actually updates (cursor moves / submits), it clears immediately.
    h.screen.put(3, 2, "p")
    h.screen.cursorY = 4
    h.screen.cursorX = 0
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "frozen overlay clears immediately once prompt row updates")
}

// 7. Safety gates: alt-screen, scrolled-up, passwords, choice menus, mid-line text, box borders
do {
    let s = FakeScreen()
    s.put(5, 0, "$ ")
    s.cursorY = 5
    s.cursorX = 2

    s.isAlternate = true
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks alternate screen")
    s.isAlternate = false

    s.isScrolledUp = true
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks scrolled-up view")
    s.isScrolledUp = false

    s.clearRow(5)
    s.put(5, 0, "Password: ")
    s.cursorX = 10
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks inline password prompt")

    s.clearRow(5)
    s.put(4, 0, "[sudo] password for tom:")
    s.cursorY = 5
    s.cursorX = 0
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks previous-line password prompt")

    s.clearRow(4)
    s.put(5, 0, "Enter passphrase for key '/Users/dev/.ssh/id_ed25519': ")
    s.cursorX = 55
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks SSH key passphrase prompt")

    s.clearRow(5)
    s.put(5, 0, "Password for 'https://tom@github.com': ")
    s.cursorX = 39
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks git HTTPS password prompt")

    s.clearRow(4)
    s.clearRow(5)
    s.put(5, 0, "❯ 1. Yes ")
    s.cursorY = 5
    s.cursorX = 9
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks numbered choice menu")

    s.clearRow(5)
    s.put(5, 0, "Continue? [y/N] ")
    s.cursorX = 16
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks [y/N] confirmation prompt")

    s.clearRow(5)
    s.put(5, 0, "$ hello")
    s.cursorX = 3
    check(OptimisticEchoEngine.findTypingAnchor(s) == nil, "blocks mid-line non-dim real text")

    s.clearRow(5)
    s.put(5, 0, "│ >       │")
    s.cursorX = 4
    let bordered = OptimisticEchoEngine.findTypingAnchor(s)
    check(bordered?.maxLen == 5, "caps maxLen before right box border")
}

// 8. Watchdog + cooldown + 2 consecutive true mismatches
do {
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorY = 5
    h.screen.cursorX = 2

    h.engine.handleInput("x")
    check(h.engine.overlayState?.text == "x", "predicts before watchdog")
    h.advance(OptimisticEchoEngine.watchdogMs + 10)
    check(h.engine.overlayState == nil, "watchdog clears unconfirmed prediction")

    h.advance(500)
    h.engine.handleInput("y")
    check(h.engine.overlayState == nil, "cooldown suppresses predictions after watchdog")

    h.advance(OptimisticEchoEngine.cooldownMs)
    h.engine.handleInput("z")
    check(h.engine.overlayState?.text == "z", "predictions resume after cooldown")

    // Two consecutive mismatches -> cooldown
    h.screen.put(5, 2, "Q")
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "first true mismatch clears prediction")

    h.screen.clearRow(5)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorX = 2
    h.engine.handleInput("a")
    h.screen.put(5, 2, "W")
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "second true mismatch triggers cooldown")

    h.screen.clearRow(5)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorX = 2
    h.engine.handleInput("b")
    check(h.engine.overlayState == nil, "predictions suppressed during post-mismatch cooldown")
}

// 9. Local silent RTT probe & disable toggle
do {
    let fast = Harness(isRemote: false)
    fast.screen.put(5, 0, "$ ")
    fast.screen.cursorY = 5
    fast.screen.cursorX = 2
    fast.engine.handleInput("a")
    check(fast.engine.overlayState == nil && fast.renders.isEmpty, "local link probe renders nothing")
    fast.advance(9)
    fast.screen.put(5, 2, "a")
    fast.screen.cursorX = 3
    fast.engine.onOutputApplied()
    check(fast.engine.emaRttMs == 9, "local silent probe measures fast RTT")
    fast.engine.handleInput("b")
    check(fast.engine.overlayState == nil, "fast local link stays completely silent")

    let slow = Harness(isRemote: false)
    slow.screen.put(5, 0, "$ ")
    slow.screen.cursorY = 5
    slow.screen.cursorX = 2
    slow.engine.handleInput("a")
    check(slow.engine.overlayState == nil, "slow local probe stays silent on first keystroke")
    slow.advance(90)
    slow.screen.put(5, 2, "a")
    slow.screen.cursorX = 3
    slow.engine.onOutputApplied()
    check(slow.engine.emaRttMs == 90, "slow local probe measures high RTT")
    slow.engine.handleInput("b")
    check(slow.engine.overlayState?.text == "b", "slow local link activates optimistic echo automatically")

    slow.engine.enabled = false
    check(slow.engine.overlayState == nil, "disabling optimistic echo clears active overlay immediately")
    slow.engine.handleInput("c")
    check(slow.engine.overlayState == nil, "disabled engine ignores input")
}

// 10. Harness TUIs: pi, OpenCode, Codex, agy (alt-screen + shaded cards + muted placeholders + bg cursors)
//     while vim / less / htop remain hard-blocked
do {
    // pi: hidden cursor, inverse block at col 0 between horizontal rules, NO prompt glyph, row shift
    let pi = Harness(isRemote: true)
    pi.screen.isAlternate = true
    pi.screen.cursorHidden = true
    pi.screen.put(19, 0, String(repeating: "─", count: 60))
    pi.screen.put(20, 0, " ", isInverse: true)
    pi.screen.put(21, 0, String(repeating: "─", count: 60))
    pi.screen.put(22, 0, "~/VCS/reflex (main)")

    pi.engine.handleInput("h")
    pi.engine.handleInput("i")
    check(pi.engine.overlayState == EchoOverlayState(row: 20, col: 0, text: "hi", clearCols: 3, showCaret: true),
          "pi alt-screen rule-sandwiched input box predicts at col 0 without prompt glyph")

    pi.screen.clearRow(19)
    pi.screen.clearRow(20)
    pi.screen.clearRow(21)
    pi.screen.put(20, 0, String(repeating: "─", count: 60))
    pi.screen.put(21, 0, "h")
    pi.screen.put(21, 1, " ", isInverse: true)
    pi.screen.put(22, 0, String(repeating: "─", count: 60))
    pi.engine.onOutputApplied()
    check(pi.engine.overlayState == EchoOverlayState(row: 21, col: 1, text: "i", clearCols: 2, showCaret: true),
          "pi tracks row shift via horizontal rule above when col == 0")

    // OpenCode: alt-screen, ┃ left border, shaded card bg (#24283b), non-dim muted placeholder, bg block cursor
    let oc = Harness(isRemote: true)
    oc.screen.isAlternate = true
    oc.screen.cursorHidden = true
    oc.screen.put(19, 0, String(repeating: " ", count: 42), bgRGB: 0x24283b)
    oc.screen.put(19, 0, "┃ ", bgRGB: 0x24283b)
    oc.screen.put(19, 2, "A", isMuted: true, bgRGB: 0xc0caf5)
    oc.screen.put(19, 3, "sk anything...", isMuted: true, bgRGB: 0x24283b)
    oc.screen.put(20, 0, "╹" + String(repeating: "▀", count: 41))

    let ocAnchor = OptimisticEchoEngine.findTypingAnchor(oc.screen)
    check(ocAnchor?.row == 19 && ocAnchor?.col == 2 && ocAnchor?.surfaceBg == 0x24283b,
          "OpenCode alt-screen shaded card + bg block cursor detected with matching surface bg")
    check(ocAnchor?.maxLen == 39 && ocAnchor?.placeholderClearCols == "Ask anything...".count,
          "OpenCode card edge caps maxLen and masks non-dim muted placeholder")

    oc.engine.handleInput("A")
    oc.engine.handleInput("d")
    check(oc.engine.overlayState == EchoOverlayState(row: 19, col: 2, text: "Ad", clearCols: "Ask anything...".count, showCaret: true, bgRGB: 0x24283b),
          "OpenCode overlay carries shaded card bg and masks placeholder")
    oc.screen.put(2, 0, "streaming")
    oc.engine.onOutputApplied()
    check(oc.engine.overlayState?.text == "Ad", "OpenCode typing 'A' over muted 'A' waits for real non-muted echo")

    oc.screen.put(19, 2, "A", isMuted: false, bgRGB: 0x24283b)
    oc.screen.put(19, 3, " ", bgRGB: 0xc0caf5)
    oc.engine.onOutputApplied()
    check(oc.engine.overlayState?.col == 3 && oc.engine.overlayState?.text == "d",
          "OpenCode confirms 'A' once real non-muted char echoes")

    // Codex & agy alt-screen inputs
    let cx = FakeScreen()
    cx.isAlternate = true
    cx.put(20, 0, "› ")
    cx.put(20, 2, "Ask Codex to do anything", isMuted: true)
    cx.cursorY = 20
    cx.cursorX = 2
    check(OptimisticEchoEngine.findTypingAnchor(cx)?.placeholderClearCols == "Ask Codex to do anything".count,
          "Codex alt-screen prompt + muted placeholder supported")

    let agy = FakeScreen()
    agy.isAlternate = true
    agy.put(19, 0, "╭" + String(repeating: "─", count: 40) + "╮")
    agy.put(20, 0, "│ > ")
    agy.put(20, 4, "Type a message...", isMuted: true)
    agy.put(20, 41, "│")
    agy.put(21, 0, "╰" + String(repeating: "─", count: 40) + "╯")
    agy.cursorY = 20
    agy.cursorX = 4
    let agyAnchor = OptimisticEchoEngine.findTypingAnchor(agy)
    check(agyAnchor?.maxLen == 36 && agyAnchor?.placeholderClearCols == "Type a message...".count,
          "agy boxed alt-screen input + muted placeholder supported")

    // vim, less, htop remain hard-blocked in alt-screen
    let vim = FakeScreen()
    vim.isAlternate = true
    vim.put(18, 0, "> markdown quote")
    vim.put(23, 0, "-- NORMAL --                                            18,2          Bot")
    vim.cursorY = 18
    vim.cursorX = 2
    check(OptimisticEchoEngine.findTypingAnchor(vim) == nil, "vim alt-screen stays blocked")

    let less = FakeScreen()
    less.isAlternate = true
    less.put(20, 0, "> line in pager")
    less.put(23, 0, "(END)")
    less.cursorY = 20
    less.cursorX = 2
    check(OptimisticEchoEngine.findTypingAnchor(less) == nil, "less pager stays blocked")

    let htop = FakeScreen()
    htop.isAlternate = true
    htop.put(3, 0, "  PID USER      PRI  NI  VIRT   RES   SHR S CPU% MEM%")
    htop.put(23, 0, "F1Help  F2Setup F3Search F4Filter F5Tree F10Quit")
    htop.cursorY = 20
    htop.cursorX = 2
    check(OptimisticEchoEngine.findTypingAnchor(htop) == nil, "htop stays blocked")
}

// agy: repeated input between muted rules, with partial remote echoes.
do {
    let h = Harness()
    let rule = String(repeating: "─", count: 80)
    h.screen.put(19, 0, rule, isMuted: true)
    h.screen.put(20, 0, "> chec")
    h.screen.put(21, 0, rule, isMuted: true)
    h.screen.cursorX = 6
    h.screen.cursorY = 19
    h.engine.handleInput("3")
    check(h.engine.overlayState == nil, "a muted divider cannot become a placeholder")
    h.screen.cursorY = 20
    for _ in 0..<8 { h.engine.handleInput("3") }
    h.screen.put(20, 6, "333")
    h.screen.cursorX = 9
    h.engine.onOutputApplied()
    let span = h.engine.overlayState
    check(span?.row == 20 && span?.col == 9 && span?.text == "33333",
          "agy keeps only the unconfirmed suffix on the input row")
    h.screen.put(20, 9, "33333")
    h.screen.cursorX = 14
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "the final echo releases the caret immediately")
}

// A redraw can shift the whole editor before a single predicted key echoes.
for hidden in [true, false] {
    let h = Harness()
    h.screen.cursorHidden = hidden
    h.screen.cursorX = 2
    h.screen.cursorY = 20
    h.screen.put(20, 0, "❯ ")
    h.screen.put(20, 2, " ", isInverse: hidden)
    h.engine.handleInput("x")
    h.screen.clearRow(20)
    h.screen.cursorY = 19
    h.screen.put(19, 0, "❯ ")
    h.screen.put(19, 2, " ", isInverse: hidden)
    h.engine.onOutputApplied()
    check(h.renders.last??.row == 19 && h.renders.last??.text == "x", "layout-only redraw repaints the pending span")
}

do {
    let h = Harness()
    h.screen.isAlternate = true
    h.screen.cursorHidden = true
    let rule = String(repeating: "─", count: 80)
    h.screen.put(19, 0, rule)
    h.screen.put(20, 0, " ", isInverse: true)
    h.screen.put(21, 0, rule)
    h.engine.handleInput("h")
    h.engine.handleInput("i")
    h.screen.put(18, 0, rule)
    h.screen.clearRow(19)
    h.screen.put(19, 0, "previous line")
    h.screen.put(20, 0, "h")
    h.screen.put(20, 1, " ", isInverse: true)
    h.engine.onOutputApplied()
    check(h.renders.last??.row == 20 && h.renders.last??.text == "hi", "pi editor grows up around the pinned cursor")
}

for hidden in [false, true] {
    for combined in [false, true] {
        let h = Harness()
        h.screen.cursorHidden = hidden
        h.screen.cursorY = 20
        h.screen.cursorX = 5
        h.screen.put(20, 0, "❯ abc")
        h.engine.handleInput("\n")
        h.screen.put(19, 0, "❯ abc")
        func redraw(_ text: String, _ col: Int) {
            h.screen.clearRow(20)
            h.screen.put(20, 0, text)
            h.screen.cursorX = col
            h.screen.put(20, col, " ", isInverse: hidden)
            h.engine.onOutputApplied()
        }
        redraw("", 0)
        h.engine.handleInput("x")
        h.engine.handleInput("y")
        check(h.engine.overlayState?.col == 0, "prediction precedes editor indent")
        if !combined {
            redraw("  ", 2)
            check(h.renders.last??.col == 2 && h.renders.last??.text == "xy", "indent repaints without consuming input")
        }
        redraw("  x", 3)
        check(h.renders.last??.text == (combined ? "y" : "xy"), "indent plus partial echo")
        redraw("  xy", 4)
        check(h.engine.overlayState == nil, "indented echo drains")
    }
}

do {
    let h = Harness()
    h.screen.cursorY = 20
    h.screen.cursorX = 72
    let line = "› " + String(repeating: "a", count: 70)
    h.screen.put(20, 0, line)
    h.engine.handleInput("x")
    h.engine.handleInput("y")
    h.screen.put(19, 0, line + "x")
    h.screen.clearRow(20)
    h.screen.put(20, 2, "x")
    h.screen.cursorX = 3
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "wrap clears the old span instead of following its prefix")
    h.engine.handleInput("z")
    check(h.engine.overlayState?.row == 20 && h.engine.overlayState?.col == 3, "prediction resumes on the continuation")
}

// 11. Continuous typing past 64 characters keeps predicting without cutoff
do {
    let h = Harness(isRemote: true, cols: 120, rows: 24)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorY = 5
    h.screen.cursorX = 2
    let chars = Array(String(repeating: "abcdefghijklmnopqrstuvwxyz", count: 4).prefix(90))
    var allOk = true
    for i in 0..<chars.count {
        h.advance(40)
        h.engine.handleInput(String(chars[i]))
        if i >= 2 {
            let echoedIdx = i - 2
            h.screen.put(5, 2 + echoedIdx, String(chars[echoedIdx]))
            h.screen.cursorX = 2 + echoedIdx + 1
            h.engine.onOutputApplied()
        }
        guard let st = h.engine.overlayState else { allOk = false; break }
        if i >= 2 && (st.col != 2 + i - 1 || st.text != String(chars[(i - 1)...i])) {
            allOk = false
            break
        }
    }
    check(allOk, "continuous typing past 64 chars keeps predicting smoothly without dropping chars")
}

// 12. Suspend barrier blocks spinner ticks and typing behind in-flight chars after control edit
do {
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "$ hello ")
    h.screen.cursorY = 5
    h.screen.cursorX = 8

    h.engine.handleInput("\u{17}")
    h.advance(30)
    h.screen.put(2, 0, "✻ Working")
    h.engine.onOutputApplied()

    h.engine.handleInput("w")
    h.advance(30)
    h.engine.handleInput("o")
    check(h.engine.overlayState == nil, "spinner tick does not release suspend after control edit")

    h.advance(60)
    h.screen.put(5, 2, "      ")
    h.screen.cursorX = 2
    h.engine.onOutputApplied()

    h.engine.handleInput("r")
    check(h.engine.overlayState == nil, "partial control echo does not allow anchoring behind in-flight chars")

    h.advance(40)
    h.screen.put(5, 2, "wor")
    h.screen.cursorX = 5
    h.engine.onOutputApplied()

    h.engine.handleInput("l")
    check(h.engine.overlayState?.col == 5 && h.engine.overlayState?.text == "l",
          "prediction resumes cleanly once in-flight untracked tail lands before cursor")
}

// 13. Muted inline autosuggestions neither falsely confirm nor cause false mismatches
do {
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorY = 5
    h.screen.cursorX = 2

    for ch in "git s" { h.engine.handleInput(String(ch)) }
    h.advance(160)
    h.screen.put(5, 2, "g")
    h.screen.put(5, 3, "it status", isMuted: true)
    h.screen.cursorX = 3
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.col == 3 && h.engine.overlayState?.text == "it s" && h.engine.emaRttMs == 160,
          "muted autosuggestion does not falsely confirm un-echoed input or poison RTT")

    h.engine.reset()
    h.screen.clearRow(5)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorX = 2
    for ch in "grep" { h.engine.handleInput(String(ch)) }
    h.advance(150)
    h.screen.put(5, 2, "g")
    h.screen.put(5, 3, "it status", isMuted: true)
    h.screen.cursorX = 3
    h.engine.onOutputApplied()
    h.advance(50)
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.text == "rep", "non-matching muted autosuggestion does not mismatch")
}

// 14. Progress-aware watchdog, rapid backspace-to-empty, fast-to-slow burst re-probe, and fake-cursor last-char safety
do {
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "$ ")
    h.screen.cursorY = 5
    h.screen.cursorX = 2
    let word = Array("abcdefghij")
    for ch in word {
        h.engine.handleInput(String(ch))
        h.advance(20)
    }
    h.advance(700)
    for i in 0..<6 {
        h.screen.put(5, 2 + i, String(word[i]))
        h.screen.cursorX = 3 + i
        h.engine.onOutputApplied()
        h.advance(300)
    }
    check(h.engine.overlayState?.text == "ghij", "adaptive watchdog drains cleanly past 1200ms while progress continues")
    h.advance(2450)
    check(h.engine.overlayState == nil, "adaptive watchdog still expires boundedly on stall")

    // Rapid backspace-to-empty (a⌫b) suppresses delayed 'a' echo
    let b = Harness(isRemote: true)
    b.screen.put(5, 0, "$ ")
    b.screen.cursorY = 5
    b.screen.cursorX = 2
    b.engine.handleInput("a")
    b.engine.handleInput("\u{7f}")
    b.engine.handleInput("b")
    b.advance(120)
    b.screen.put(5, 2, "a")
    b.screen.cursorX = 3
    b.engine.onOutputApplied()
    check(b.engine.overlayState?.text == "b", "backspace-to-empty preserves recentlyPopped across rapid retype")

    // Fast-to-slow remote link re-probes on next burst (even with leading space) without 10s lockout
    let p = Harness(isRemote: true)
    p.screen.put(5, 0, "$ ")
    p.screen.cursorY = 5
    p.screen.cursorX = 2
    p.engine.handleInput("x")
    p.advance(10)
    p.screen.put(5, 2, "x")
    p.screen.cursorX = 3
    p.engine.onOutputApplied()
    check(p.engine.emaRttMs == 10, "fast remote echo measured")

    p.advance(500) // new burst, well within 10s rttStaleMs
    p.engine.handleInput(" ")
    p.screen.cursorX = 4
    p.engine.handleInput("y")
    check(p.engine.overlayState == nil, "fast remote link arms silent probe on next burst after leading space")
    p.advance(140)
    p.screen.put(5, 4, "y")
    p.screen.cursorX = 5
    p.engine.onOutputApplied()
    p.engine.handleInput("z")
    check(p.engine.overlayState?.text == "z", "remote link re-enables prediction immediately when latency rises")

    // Fake cursor on last real char before blank cell is NOT overwritten
    let fc = FakeScreen()
    fc.isAlternate = true
    fc.cursorHidden = true
    fc.put(19, 0, String(repeating: "─", count: 60))
    fc.put(20, 0, "❯ hell")
    fc.put(20, 6, "o", isInverse: true)
    fc.put(21, 0, String(repeating: "─", count: 60))
    check(OptimisticEchoEngine.findTypingAnchor(fc) == nil, "fake cursor on last real char does not overwrite it")

    // DEC 2026 synchronized update skips mid-frame reconcile and avoids anchoring mid-frame
    let sy = Harness(isRemote: true)
    sy.screen.put(5, 0, "$ ")
    sy.screen.cursorY = 5
    sy.screen.cursorX = 2
    sy.engine.handleInput("a")
    sy.screen.isSyncing = true
    sy.screen.clearRow(5)
    sy.engine.onOutputApplied()
    check(sy.engine.overlayState?.text == "a", "mid-sync DEC 2026 frame does not wipe active prediction")
}

// 15. Deleting many words and immediately typing promotes remaining suffix on first echoed char
do {
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "❯ what old words to delete here")
    h.screen.cursorY = 5
    h.screen.cursorX = 31

    h.engine.handleInput("\u{17}")
    h.engine.handleInput("\u{17}")
    for _ in 0..<15 { h.engine.handleInput("\u{7f}") }
    h.advance(30)

    for ch in "that works fast" {
        h.engine.handleInput(String(ch))
        h.advance(30)
    }
    check(h.engine.overlayState == nil, "stays suspended while deletes drain before typed chars echo")

    // Surviving '❯ what' ends with 't' (unchanged from before delete): must NOT falsely promote!
    h.screen.clearRow(5)
    h.screen.put(5, 0, "❯ what")
    h.screen.cursorX = 6
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "surviving pre-delete char does not falsely trigger promotion")

    // Coalesced final delete + first typed char 't' at col 2 immediately promotes 'hat works fast'!
    h.screen.clearRow(5)
    h.screen.put(5, 0, "❯ t")
    h.screen.cursorX = 3
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.col == 3 && h.engine.overlayState?.text == "hat works fast",
          "first echoed char after deleting words immediately promotes remaining in-flight suffix")

    h.engine.handleInput("!")
    check(h.engine.overlayState?.col == 3 && h.engine.overlayState?.text == "hat works fast!",
          "continued typing appends smoothly to promoted prediction without pausing")
}

// 16. Optimistic backspace deletes confirmed chars at 0ms and lets retyping start immediately
do {
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "$ alpha beta")
    h.screen.cursorY = 5
    h.screen.cursorX = 12

    for _ in 0..<5 { h.engine.handleInput("\u{7f}") }
    check(h.engine.overlayState?.col == 7 && h.engine.overlayState?.text == "" && h.engine.overlayState?.clearCols == 6,
          "optimistic backspace immediately erases confirmed chars and masks stale remote caret")

    h.advance(20)
    h.screen.put(2, 0, "✻ Working")
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.col == 7 && h.engine.overlayState?.clearCols == 6,
          "spinner tick keeps optimistic delete steady")

    h.advance(50)
    h.screen.put(5, 10, "  ")
    h.screen.cursorX = 10
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.col == 7 && h.engine.overlayState?.clearCols == 4,
          "partial delete echo shrinks clearCols while keeping editCol stationary")

    h.engine.handleInput("x")
    h.engine.handleInput("y")
    check(h.engine.overlayState?.col == 7 && h.engine.overlayState?.text == "xy" && h.engine.overlayState?.clearCols == 4,
          "typing while deletes are in flight renders immediately at 0ms")

    h.advance(50)
    h.screen.put(5, 7, "   ")
    h.screen.cursorX = 7
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.col == 7 && h.engine.overlayState?.text == "xy",
          "finishing deletes transitions smoothly to forward mode")

    h.advance(40)
    h.screen.put(5, 7, "x")
    h.screen.cursorX = 8
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.col == 8 && h.engine.overlayState?.text == "y",
          "confirmed replacement char trims pending cleanly")

    h.advance(40)
    h.screen.put(5, 8, "y")
    h.screen.cursorX = 9
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "full replacement drains cleanly")
}

// 17. Coalesced delete+retype, anti-aliasing, prompt wall, cross-pending backspace, and mid-line safety
do {
    // Coalesced delete + different replacement
    let h = Harness(isRemote: true)
    h.screen.put(5, 0, "❯ hello world")
    h.screen.cursorY = 5
    h.screen.cursorX = 13
    for _ in 0..<5 { h.engine.handleInput("\u{7f}") }
    for ch in "reflex" { h.engine.handleInput(String(ch)) }
    check(h.engine.overlayState?.col == 8 && h.engine.overlayState?.text == "reflex" && h.engine.overlayState?.clearCols == 7,
          "delete+retype renders immediately before any remote frame")

    h.advance(120)
    h.screen.put(5, 8, "re   ")
    h.screen.cursorX = 10
    h.engine.onOutputApplied()
    check(h.engine.overlayState?.col == 10 && h.engine.overlayState?.text == "flex",
          "coalesced delete+retype confirms proven prefix immediately")

    // Anti-aliasing: identical prefix ("world" -> "wo") + clean watchdog without cooldown
    let a = Harness(isRemote: true)
    a.screen.put(5, 0, "❯ hello world")
    a.screen.cursorY = 5
    a.screen.cursorX = 13
    for _ in 0..<5 { a.engine.handleInput("\u{7f}") }
    a.engine.handleInput("w")
    a.engine.handleInput("o")
    a.advance(80)
    a.screen.put(5, 10, "   ")
    a.screen.cursorX = 10
    a.engine.onOutputApplied()
    check(a.engine.overlayState?.col == 8 && a.engine.overlayState?.text == "wo",
          "anti-aliasing keeps overlay steady on ambiguous partial-delete prefix")
    a.advance(2500)
    check(a.engine.overlayState == nil, "matched aliased overlay clears on watchdog")
    a.engine.handleInput("!")
    check(a.engine.overlayState?.col == 10 && a.engine.overlayState?.text == "!",
          "clean-matched aliased watchdog does not enter cooldown")

    // Prompt wall protection + 0ms retype
    let p = Harness(isRemote: true)
    p.screen.put(5, 0, "❯ hi")
    p.screen.cursorY = 5
    p.screen.cursorX = 4
    for _ in 0..<15 { p.engine.handleInput("\u{7f}") }
    check(p.engine.overlayState?.col == 2 && p.engine.overlayState?.text == "" && p.engine.overlayState?.clearCols == 3,
          "prompt wall prevents erasing prompt glyph")
    p.engine.handleInput("o")
    p.engine.handleInput("k")
    check(p.engine.overlayState?.col == 2 && p.engine.overlayState?.text == "ok",
          "retyping right after hitting prompt wall is 0ms instant")

    // Backspace across pending into confirmed absorbs late popped echoes
    let b = Harness(isRemote: true)
    b.screen.put(5, 0, "$ hello ")
    b.screen.cursorY = 5
    b.screen.cursorX = 8
    for ch in "wor" { b.engine.handleInput(String(ch)) }
    for _ in 0..<5 { b.engine.handleInput("\u{7f}") }
    check(b.engine.overlayState?.col == 6 && (b.engine.overlayState?.clearCols ?? 0) >= 6,
          "cross-pending backspace covers both deleted and popped columns")
    b.advance(80)
    b.screen.put(5, 8, "wor")
    b.screen.cursorX = 11
    b.engine.onOutputApplied()
    check(b.engine.overlayState?.col == 6 && b.engine.overlayState?.text == "",
          "late popped echoes do not mismatch active optimistic delete")

    // Mid-line cursor before real right-hand text does not optimistically delete
    let m = Harness(isRemote: true)
    m.screen.put(5, 0, "$ hello   world")
    m.screen.cursorY = 5
    m.screen.cursorX = 7
    m.engine.handleInput("\u{7f}")
    check(m.engine.overlayState == nil, "mid-line text to right blocks optimistic delete")
}

// Keep the local edit visible across intermediate harness redraws, including
// a prefix that looks final before the terminal has processed Backspace.
for (input, frames) in [
    ("hello\u{7f}\u{7f}p", ["h", "hel", "hello", "hell", "hel", "help"]),
    ("hello\u{7f}\u{7f}", ["h", "hel", "hello", "hell", "hel"]),
    ("a\u{7f}", ["", "a", ""]),
    ("a\u{7f}a", ["a", "", "a"])
] {
    let h = Harness()
    h.screen.isAlternate = true
    h.screen.cursorHidden = true
    h.screen.put(15, 0, String(repeating: "─", count: 60))
    h.screen.put(17, 0, String(repeating: "─", count: 60))
    func paint(_ text: String) {
        h.screen.clearRow(16)
        h.screen.put(16, 0, "❯ " + text)
        h.screen.put(16, text.count + 2, " ", isInverse: true)
    }
    paint("")
    for ch in input { h.engine.handleInput(String(ch)) }
    let count = h.renders.count
    check(h.renders.last??.col == 2 && h.renders.last??.text == frames.last && h.renders.last??.showCaret == true,
          "last local edit owns the editor")
    h.advance(650)
    for frame in frames.dropLast() {
        paint(frame)
        h.engine.onOutputApplied()
        check(h.renders.count == count, "no intermediate paint for \(input.debugDescription) at \(frame)")
    }
    paint(frames.last!)
    h.engine.onOutputApplied()
    check(h.renders.last! == nil && !h.engine.needsReconcile, "release when editor catches up")
}

// The terminal may update the cursor separately from the cells it erases.
do {
    let h = Harness()
    h.screen.put(5, 0, "❯ ab")
    h.screen.cursorY = 5
    h.screen.cursorX = 4
    h.engine.handleInput("\u{7f}")
    h.engine.handleInput("\u{7f}")
    let count = h.renders.count
    h.advance(100)
    h.screen.cursorX = 3
    h.engine.onOutputApplied()
    h.screen.put(5, 2, "  ")
    h.engine.onOutputApplied()
    check(h.renders.count == count, "split erases stay covered")
    h.screen.cursorX = 2
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "cursor and erase settle together")

    h.engine.handleInput("x")
    h.screen.put(5, 2, "x")
    h.engine.onOutputApplied()
    check(h.renders.last??.text == "x", "text without cursor still covered")
    h.screen.cursorX = 3
    h.engine.onOutputApplied()
    check(h.engine.overlayState == nil, "caret catches up")

    h.engine.handleInput("y")
    h.engine.handleInput("\u{7f}")
    h.advance(2500)
    check(!h.engine.needsReconcile, "coalesced empty edit expires")
    h.engine.handleInput("z")
    check(h.renders.last??.text == "z", "matching empty edit avoids cooldown")
}

print(fails == 0 ? "OptimisticEcho: all checks passed" : "OptimisticEcho: \(fails) check(s) failed")
exit(fails == 0 ? 0 : 1)
