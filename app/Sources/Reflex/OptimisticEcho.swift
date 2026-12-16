import Foundation

// Reflex Optimistic Typing — non-destructive cell-grid predictive echo for
// high-latency terminals (remote Macs and Instabox/Boat cloud sandboxes).
//
// Pure Foundation state machine with zero VT100 stream mutation: SwiftTerm's
// buffer stays byte-for-byte faithful to the remote PTY while predicted
// keystrokes render in a cell-aligned overlay and reconcile against the actual
// rendered buffer cells after each incoming frame.

struct EchoCell: Equatable {
    let ch: Character
    let isInverse: Bool
    let isDim: Bool
    let isMuted: Bool
    let bgRGB: UInt32?

    init(ch: Character, isInverse: Bool = false, isDim: Bool = false, isMuted: Bool = false, bgRGB: UInt32? = nil) {
        self.ch = ch
        self.isInverse = isInverse
        self.isDim = isDim
        self.isMuted = isDim || isMuted
        self.bgRGB = bgRGB
    }

    static let blank = EchoCell(ch: " ")

    var isBlank: Bool { ch == " " || ch == "\u{0}" }
}

protocol EchoScreen {
    var cols: Int { get }
    var rows: Int { get }
    var themeBgRGB: UInt32 { get }
    var isAlternate: Bool { get }
    var isScrolledUp: Bool { get }
    var cursorHidden: Bool { get }
    var cursorX: Int { get }
    var cursorY: Int { get }
    func cell(row: Int, col: Int) -> EchoCell
    func rowText(_ row: Int) -> String
}

extension EchoScreen {
    var themeBgRGB: UInt32 { 0x1a1b26 }
}

struct EchoOverlayState: Equatable {
    let row: Int
    let col: Int
    let text: String
    let clearCols: Int
    let showCaret: Bool
    let bgRGB: UInt32?

    init(row: Int, col: Int, text: String, clearCols: Int, showCaret: Bool, bgRGB: UInt32? = nil) {
        self.row = row
        self.col = col
        self.text = text
        self.clearCols = clearCols
        self.showCaret = showCaret
        self.bgRGB = bgRGB
    }
}

struct EchoAnchor {
    var row: Int
    var col: Int
    var maxLen: Int
    var placeholderClearCols: Int
    let surfaceBg: UInt32?
    var origCells: [EchoCell]
    var prefixStart: Int
    var prefixBeforeCol: String
    let hadRuleAbove: Bool
    let wasFakeCursor: Bool
}

final class OptimisticEchoEngine {
    static let rttThresholdMs: Double = 45
    static let rttFastSkipMs: Double = 25
    static let rttStaleMs: Double = 10_000
    static let burstIdleMs: Double = 400
    static let emaAlpha: Double = 0.3
    static let watchdogMs: Double = 1_200
    static let freezeMaxMs: Double = 400
    static let cooldownMs: Double = 5_000
    static let poppedTtlMs: Double = 600
    static let maxPending = 64

    private static let passwordRe = try! NSRegularExpression(
        pattern: #"\b(?:password|passphrase|passcode|pin|secret|token|otp|verification\s+code|enter\s+(?:key|pass))(?:\s*[:?>]?\s*$|\s+(?:for|of)\s+[^\r\n]{1,80}[:?>]\s*$)"#,
        options: [.caseInsensitive]
    )
    private static let menuRowRe = try! NSRegularExpression(
        pattern: #"(?:^\s*(?:[│┃║▎▌]\s*)?[❯>▸•›]\s*\d+[.)]\s|\[[yYnN]\/[yYnN]\]\s*$|\([yYnN]\/[yYnN]\)\s*$)"#
    )
    private static let promptRowRe = try! NSRegularExpression(pattern: #"^\s*(?:[│┃║▎▌]\s*)?(?:[❯>$%#]|›)\s"#)
    private static let altPromptRowRe = try! NSRegularExpression(pattern: #"^\s*(?:[│┃║▎▌]\s*)?(?:[❯>$%]|›)\s"#)
    private static let accentRowRe = try! NSRegularExpression(pattern: #"^\s*[┃▎▌]\s"#)
    private static let ruleRowRe = try! NSRegularExpression(pattern: #"^[\s─━═╌┄▀▄╭╮╰╯┌┐└┘├┤┬┴┼╹╻\-=_]+$"#)
    private static let asciiRuleRe = try! NSRegularExpression(pattern: #"^[-=_]{8,}$"#)
    private static let vimStatusRe = try! NSRegularExpression(
        pattern: #"(?:--\s*(?:NORMAL|VISUAL|REPLACE|SELECT)\b|\b\d+,\d+(?:-\d+)?\s+(?:Top|Bot|All|\d+%)\s*$)"#
    )
    private static let pagerStatusRe = try! NSRegularExpression(
        pattern: #"^(?::|lines\s+\d+|Manual page|\(END\)|byte\s+\d+)"#
    )
    private static let htopRe = try! NSRegularExpression(pattern: #"F1Help.*F10Quit|^\s*PID\s+USER\s+"#)
    private static let ruleGlyphs: Set<Character> = ["─", "━", "═", "╌", "┄", "▀", "▄"]
    private static let borderChars: Set<Character> = ["│", "┃", "║", "▏", "▕", "┤", "╡", "╢", "╣", "┐", "┘", "╮", "╯"]

    private struct PendingChar {
        let ch: Character
        let sentAt: Double
    }

    private struct PoppedChar {
        let col: Int
        let ch: Character
        let at: Double
    }

    private struct SilentProbe {
        let row: Int
        let col: Int
        let ch: Character
        let origCh: Character
        let sentAt: Double
    }

    private let readScreen: () -> EchoScreen?
    private let onRender: (EchoOverlayState?) -> Void
    private let nowMs: () -> Double
    private let scheduleTimer: (Double, @escaping () -> Void) -> AnyObject?
    private let cancelTimer: (AnyObject) -> Void

    var enabled: Bool {
        didSet {
            if !enabled { reset() }
        }
    }
    var isRemote: Bool

    private var anchor: EchoAnchor?
    private var pending: [PendingChar] = []
    private var recentlyPopped: [PoppedChar] = []
    private var silentProbe: SilentProbe?
    private var frozen = false
    private var suspended = false
    private(set) var emaRttMs: Double?
    private var lastRttSampleMs: Double = 0
    private var lastInputMs: Double = -1_000_000
    private var cooldownUntilMs: Double = 0
    private var consecutiveMismatches = 0
    private var watchdogToken: AnyObject?
    private var freezeToken: AnyObject?

    init(
        enabled: Bool = true,
        isRemote: Bool = false,
        readScreen: @escaping () -> EchoScreen?,
        onRender: @escaping (EchoOverlayState?) -> Void,
        nowMs: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime * 1000.0 },
        scheduleTimer: @escaping (Double, @escaping () -> Void) -> AnyObject? = { ms, block in
            let item = DispatchWorkItem(block: block)
            DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000.0, execute: item)
            return item
        },
        cancelTimer: @escaping (AnyObject) -> Void = { token in
            (token as? DispatchWorkItem)?.cancel()
        }
    ) {
        self.enabled = enabled
        self.isRemote = isRemote
        self.readScreen = readScreen
        self.onRender = onRender
        self.nowMs = nowMs
        self.scheduleTimer = scheduleTimer
        self.cancelTimer = cancelTimer
    }

    var hasPending: Bool { !pending.isEmpty }
    var needsReconcile: Bool { !pending.isEmpty || frozen || suspended || silentProbe != nil }

    var overlayState: EchoOverlayState? {
        guard let a = anchor, !pending.isEmpty else { return nil }
        let text = String(pending.map(\.ch))
        return EchoOverlayState(
            row: a.row,
            col: a.col,
            text: text,
            clearCols: max(pending.count + 1, a.placeholderClearCols),
            showCaret: !frozen,
            bgRGB: a.surfaceBg
        )
    }

    static func isSingleCellPrintable(_ text: String) -> Character? {
        guard text.count == 1, let ch = text.first, ch.unicodeScalars.count == 1, let scalar = ch.unicodeScalars.first else {
            return nil
        }
        let v = scalar.value
        return ((v >= 0x20 && v <= 0x7e) || (v >= 0xa0 && v <= 0xff)) ? ch : nil
    }

    private static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        let ns = s as NSString
        return re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) != nil
    }

    private static func slicePrefix(_ s: String, start: Int, end: Int) -> String {
        let chars = Array(s)
        let lo = max(0, min(start, chars.count))
        let hi = max(lo, min(end, chars.count))
        return String(chars[lo..<hi])
    }

    private static func rgbLum(_ rgb: UInt32) -> Double {
        let r = Double((rgb >> 16) & 0xff)
        let g = Double((rgb >> 8) & 0xff)
        let b = Double(rgb & 0xff)
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0
    }

    private static func isRuleLine(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard trimmed.count >= 6, matches(ruleRowRe, text) else { return false }
        var glyphs = 0
        for ch in text where ruleGlyphs.contains(ch) { glyphs += 1 }
        return glyphs >= 6 || matches(asciiRuleRe, trimmed)
    }

    private static func findIsolatedInverseCol(_ screen: EchoScreen, row: Int) -> Int? {
        let cols = screen.cols
        var found: Int?
        for c in 0..<cols {
            let cell = screen.cell(row: row, col: c)
            guard cell.isInverse else { continue }
            let leftInv = c > 0 && screen.cell(row: row, col: c - 1).isInverse
            let rightInv = c + 1 < cols && screen.cell(row: row, col: c + 1).isInverse
            if leftInv || rightInv { continue }
            if found != nil { return nil }
            found = c
        }
        return found
    }

    private static func findIsolatedCursorBgCol(_ screen: EchoScreen, row: Int) -> Int? {
        let cols = screen.cols
        let themeBg = screen.themeBgRGB
        var found: Int?
        for c in 0..<cols {
            let cell = screen.cell(row: row, col: c)
            guard let bg = cell.bgRGB else { continue }
            let leftBg = c > 0 ? screen.cell(row: row, col: c - 1).bgRGB : nil
            let rightBg = c + 1 < cols ? screen.cell(row: row, col: c + 1).bgRGB : nil
            if leftBg == bg || rightBg == bg { continue }
            if c > 0 && c + 1 < cols && leftBg != rightBg { continue }
            let surround = (c > 0 ? leftBg : rightBg) ?? themeBg
            if abs(rgbLum(bg) - rgbLum(surround)) < 0.25 { continue }
            if found != nil { return nil }
            found = c
        }
        return found
    }

    private static func findIsolatedCursorCol(_ screen: EchoScreen, row: Int) -> (col: Int, isBg: Bool)? {
        if let inv = findIsolatedInverseCol(screen, row: row) {
            return (inv, false)
        }
        if let bgCol = findIsolatedCursorBgCol(screen, row: row) {
            return (bgCol, true)
        }
        return nil
    }

    private static func looksLikePagerOrEditor(_ screen: EchoScreen) -> Bool {
        let bottomStart = max(0, screen.rows - 2)
        for r in bottomStart..<screen.rows {
            let t = screen.rowText(r).trimmingCharacters(in: .whitespaces)
            if t.isEmpty { continue }
            if matches(vimStatusRe, t) || matches(pagerStatusRe, t) || matches(htopRe, t) {
                return true
            }
        }
        let topEnd = min(screen.rows, 6)
        for r in 0..<topEnd {
            if matches(htopRe, screen.rowText(r)) { return true }
        }
        return false
    }

    private static func isInsideInputBox(_ screen: EchoScreen, row: Int) -> Bool {
        let text = screen.rowText(row)
        if matches(menuRowRe, text) { return false }
        if row < max(0, screen.rows - 16) { return false }

        var ruleAbove = false
        for up in 1...6 where row - up >= 0 {
            let prev = screen.rowText(row - up)
            if matches(menuRowRe, prev) { break }
            if isRuleLine(prev) {
                ruleAbove = true
                break
            }
        }
        var ruleBelow = false
        for dn in 1...6 where row + dn < screen.rows {
            let next = screen.rowText(row + dn)
            if matches(menuRowRe, next) { break }
            if isRuleLine(next) {
                ruleBelow = true
                break
            }
        }
        if ruleAbove && ruleBelow { return true }

        if matches(accentRowRe, text) {
            if ruleBelow || ruleAbove { return true }
            let lim = min(screen.cols, 12)
            if lim > 1 {
                for c in 1..<lim {
                    if screen.cell(row: row, col: c).bgRGB != nil { return true }
                }
            }
        }
        return false
    }

    private static func rowHasPromptContext(_ screen: EchoScreen, row: Int, allowShellHash: Bool = true) -> Bool {
        let text = screen.rowText(row)
        if matches(menuRowRe, text) { return false }
        if isInsideInputBox(screen, row: row) { return true }
        let re = allowShellHash ? promptRowRe : altPromptRowRe
        if matches(re, text) { return true }
        for up in 1...3 where row - up >= 0 {
            let prev = screen.rowText(row - up)
            if isRuleLine(prev) { return false }
            if matches(menuRowRe, prev) { return false }
            if matches(re, prev) { return true }
        }
        return false
    }

    private static func isSensitivePrompt(_ screen: EchoScreen, row: Int, col: Int) -> Bool {
        let line = screen.rowText(row)
        let before = slicePrefix(line, start: 0, end: col)
        if matches(passwordRe, before) { return true }
        if matches(menuRowRe, line) { return true }
        if before.trimmingCharacters(in: .whitespaces).isEmpty && row > 0 {
            if matches(passwordRe, screen.rowText(row - 1)) { return true }
        }
        return false
    }

    private static func sampleSurfaceBg(_ screen: EchoScreen, row: Int, col: Int, isCursorBgCell: Bool) -> UInt32? {
        let at = screen.cell(row: row, col: col)
        if !at.isInverse && !isCursorBgCell, let b = at.bgRGB { return b }
        if col + 1 < screen.cols {
            let next = screen.cell(row: row, col: col + 1)
            if !next.isInverse, let b = next.bgRGB { return b }
        }
        if col > 0 {
            let prev = screen.cell(row: row, col: col - 1)
            if !prev.isInverse && prev.isBlank, let b = prev.bgRGB { return b }
        }
        return nil
    }

    private static func buildAnchor(
        _ screen: EchoScreen,
        row: Int,
        col: Int,
        wasFakeCursor: Bool,
        isCursorBgCell: Bool
    ) -> EchoAnchor? {
        guard row >= 0, row < screen.rows, col >= 0, col < screen.cols - 1 else { return nil }
        // A muted divider can otherwise look like a long placeholder while
        // a remote editor is repainting its input box.
        guard !isRuleLine(screen.rowText(row)),
              !isSensitivePrompt(screen, row: row, col: col) else { return nil }

        if screen.isAlternate {
            if looksLikePagerOrEditor(screen) { return nil }
            let inBox = isInsideInputBox(screen, row: row)
            let nearBottomPrompt = row >= max(0, screen.rows - 12) && rowHasPromptContext(screen, row: row, allowShellHash: false)
            if !inBox && !nearBottomPrompt { return nil }
        }

        let atCell = screen.cell(row: row, col: col)
        let nextCell = col + 1 < screen.cols ? screen.cell(row: row, col: col + 1) : .blank
        let atIsPlaceholder =
            !atCell.isBlank &&
            (atCell.isMuted || (wasFakeCursor && (nextCell.isBlank || nextCell.isMuted)))

        // Never hide non-muted real text during mid-line insertion.
        if !atCell.isBlank && !atIsPlaceholder { return nil }

        let surfaceBg = sampleSurfaceBg(screen, row: row, col: col, isCursorBgCell: isCursorBgCell)

        var stopCol = screen.cols
        if col + 1 < screen.cols {
            for c in (col + 1)..<screen.cols {
                let cell = screen.cell(row: row, col: c)
                if borderChars.contains(cell.ch) {
                    stopCol = c
                    break
                }
                if let sbg = surfaceBg, cell.bgRGB != sbg {
                    stopCol = c
                    break
                }
                if !cell.isBlank && !cell.isMuted {
                    stopCol = c
                    break
                }
            }
        }

        let maxLen = max(0, min(maxPending, stopCol - col - 1))
        guard maxLen >= 1 else { return nil }

        var placeholderClearCols = 0
        if atIsPlaceholder || (!nextCell.isBlank && nextCell.isMuted) {
            var gapSpaces = 0
            var lastPlaceholderCol = col
            for c in col..<stopCol {
                let cell = screen.cell(row: row, col: c)
                let isFirstFake = c == col && atIsPlaceholder
                if !cell.isBlank && (isFirstFake || cell.isMuted) {
                    lastPlaceholderCol = c
                    gapSpaces = 0
                } else if cell.isBlank {
                    gapSpaces += 1
                    if gapSpaces >= 2 { break }
                } else {
                    break
                }
            }
            placeholderClearCols = max(0, lastPlaceholderCol - col + 1)
        }

        var origCells: [EchoCell] = []
        origCells.reserveCapacity(maxLen)
        for i in 0..<maxLen {
            origCells.append(screen.cell(row: row, col: col + i))
        }

        let rowText = screen.rowText(row)
        let prefixStart = max(0, col - 8)
        let prefixBeforeCol = slicePrefix(rowText, start: prefixStart, end: col)
        let hadRuleAbove = row > 0 && isRuleLine(screen.rowText(row - 1))

        return EchoAnchor(
            row: row,
            col: col,
            maxLen: maxLen,
            placeholderClearCols: placeholderClearCols,
            surfaceBg: surfaceBg,
            origCells: origCells,
            prefixStart: prefixStart,
            prefixBeforeCol: prefixBeforeCol,
            hadRuleAbove: hadRuleAbove,
            wasFakeCursor: wasFakeCursor
        )
    }

    static func findTypingAnchor(_ screen: EchoScreen) -> EchoAnchor? {
        guard !screen.isScrolledUp, screen.cols >= 4, screen.rows >= 2 else { return nil }

        if !screen.cursorHidden {
            if let direct = buildAnchor(screen, row: screen.cursorY, col: screen.cursorX, wasFakeCursor: false, isCursorBgCell: false) {
                return direct
            }
        }

        let minRow = max(0, screen.rows - 16)
        for r in stride(from: screen.rows - 1, through: minRow, by: -1) {
            if !screen.cursorHidden && r == screen.cursorY { continue }
            guard let found = findIsolatedCursorCol(screen, row: r) else { continue }
            guard rowHasPromptContext(screen, row: r, allowShellHash: !screen.isAlternate) else { continue }
            if let anchor = buildAnchor(screen, row: r, col: found.col, wasFakeCursor: true, isCursorBgCell: found.isBg) {
                return anchor
            }
        }
        return nil
    }

    private static func locateLiveCursor(_ screen: EchoScreen, preferredRow: Int, preferFake: Bool = false) -> (row: Int, col: Int)? {
        if !screen.cursorHidden && !preferFake {
            return (screen.cursorY, screen.cursorX)
        }
        for dr in [0, -1, 1, -2, 2, -3, 3, -4, 4] {
            let r = preferredRow + dr
            guard r >= 0, r < screen.rows else { continue }
            if let found = findIsolatedCursorCol(screen, row: r) {
                return (r, found.col)
            }
        }
        return !screen.cursorHidden ? (screen.cursorY, screen.cursorX) : nil
    }

    private static func cursorPast(_ live: (row: Int, col: Int)?, row: Int, col: Int) -> Bool {
        guard let live else { return false }
        if live.row > row { return true }
        return live.row == row && live.col > col
    }

    private func nextEma(_ sample: Double) -> Double {
        guard let prev = emaRttMs else { return sample }
        return prev * (1.0 - Self.emaAlpha) + sample * Self.emaAlpha
    }

    private func cancelTimers() {
        if let t = watchdogToken {
            cancelTimer(t)
            watchdogToken = nil
        }
        if let t = freezeToken {
            cancelTimer(t)
            freezeToken = nil
        }
    }

    private func clearPrediction() {
        cancelTimers()
        let had = anchor != nil || !pending.isEmpty
        anchor = nil
        pending.removeAll()
        recentlyPopped.removeAll()
        frozen = false
        if had { onRender(nil) }
    }

    func reset() {
        clearPrediction()
        silentProbe = nil
        suspended = false
    }

    private func rearmWatchdog() {
        if let t = watchdogToken {
            cancelTimer(t)
            watchdogToken = nil
        }
        guard let oldest = pending.first?.sentAt else { return }
        let delay = max(40.0, Self.watchdogMs - (nowMs() - oldest))
        watchdogToken = scheduleTimer(delay) { [weak self] in
            guard let self else { return }
            self.watchdogToken = nil
            if !self.pending.isEmpty {
                self.clearPrediction()
                self.cooldownUntilMs = self.nowMs() + Self.cooldownMs
            }
        }
    }

    private func shouldPredictImmediately(_ now: Double) -> Bool {
        let rttStale = emaRttMs == nil || (now - lastRttSampleMs) > Self.rttStaleMs
        if isRemote {
            if let rtt = emaRttMs, !rttStale, rtt < Self.rttFastSkipMs {
                return false
            }
            return true
        }
        if let rtt = emaRttMs, rtt > Self.rttThresholdMs {
            return true
        }
        return false
    }

    func handleInput(_ bytes: ArraySlice<UInt8>) {
        guard enabled, !bytes.isEmpty else { return }
        let text = String(decoding: bytes, as: UTF8.self)
        handleInput(text)
    }

    func handleInput(_ text: String) {
        guard enabled, !text.isEmpty else { return }
        let now = nowMs()
        let burstStart = (now - lastInputMs) > Self.burstIdleMs
        if burstStart && pending.isEmpty && !frozen {
            suspended = false
        }
        lastInputMs = now

        if frozen {
            clearPrediction()
        }

        // Optimistic Backspace while unconfirmed predictions are pending.
        if text == "\u{7f}" || text == "\u{08}" {
            if !pending.isEmpty, let a = anchor {
                let popped = pending.removeLast()
                recentlyPopped.append(PoppedChar(col: a.col + pending.count, ch: popped.ch, at: now))
                if pending.isEmpty {
                    clearPrediction()
                } else {
                    rearmWatchdog()
                    onRender(overlayState)
                }
                return
            }
            silentProbe = nil
            suspended = true
            return
        }

        // Enter freezes the pending span until the next PTY frame (capped at 400 ms).
        if text == "\r" || text == "\n" {
            silentProbe = nil
            if !pending.isEmpty && anchor != nil {
                frozen = true
                suspended = true
                if let t = watchdogToken {
                    cancelTimer(t)
                    watchdogToken = nil
                }
                freezeToken = scheduleTimer(Self.freezeMaxMs) { [weak self] in
                    guard let self else { return }
                    self.freezeToken = nil
                    if self.frozen { self.clearPrediction() }
                }
                onRender(overlayState)
            } else {
                suspended = true
            }
            return
        }

        guard let ch = Self.isSingleCellPrintable(text) else {
            silentProbe = nil
            clearPrediction()
            suspended = true
            return
        }

        if suspended || now < cooldownUntilMs { return }

        if let a = anchor, !pending.isEmpty {
            guard pending.count < a.maxLen else { return }
            pending.append(PendingChar(ch: ch, sentAt: now))
            rearmWatchdog()
            onRender(overlayState)
            return
        }

        guard let screen = readScreen(), let newAnchor = Self.findTypingAnchor(screen) else { return }

        if !shouldPredictImmediately(now) {
            let rttStale = emaRttMs == nil || (now - lastRttSampleMs) > Self.rttStaleMs
            if burstStart && rttStale && ch != " " {
                silentProbe = SilentProbe(
                    row: newAnchor.row,
                    col: newAnchor.col,
                    ch: ch,
                    origCh: newAnchor.origCells.first?.ch ?? " ",
                    sentAt: now
                )
            }
            return
        }

        silentProbe = nil
        anchor = newAnchor
        pending = [PendingChar(ch: ch, sentAt: now)]
        recentlyPopped.removeAll()
        rearmWatchdog()
        onRender(overlayState)
    }

    private func reconcileSilentProbe(_ screen: EchoScreen, now: Double) {
        guard let p = silentProbe else { return }
        if (now - p.sentAt) > 1500 {
            silentProbe = nil
            return
        }
        let cell = screen.cell(row: p.row, col: p.col)
        if cell.ch == p.ch && (p.origCh != p.ch || !cell.isMuted) {
            let rtt = max(0, now - p.sentAt)
            emaRttMs = nextEma(rtt)
            lastRttSampleMs = now
            silentProbe = nil
        } else if cell.ch != p.origCh {
            silentProbe = nil
        }
    }

    private func trackPromptRowShift(_ screen: EchoScreen, live: (row: Int, col: Int)?) -> Bool {
        guard var a = anchor else { return false }
        // Bottom-pinned editors grow upward. The old prefix or top rule can
        // move independently of the insertion point, even at column zero.
        if let live, abs(live.row - a.row) <= 4, live.row >= 0, live.row < screen.rows,
           Self.rowHasPromptContext(screen, row: live.row, allowShellHash: !screen.isAlternate) {
            guard live.col >= a.col else { return false } // wrapped, wait for a fresh anchor
            let prefix = Self.slicePrefix(screen.rowText(live.row), start: a.prefixStart, end: a.col)
            guard prefix == a.prefixBeforeCol else { return false }
            a.row = live.row
            anchor = a
            return true
        }
        if !a.prefixBeforeCol.isEmpty {
            let cur = Self.slicePrefix(screen.rowText(a.row), start: a.prefixStart, end: a.col)
            if cur == a.prefixBeforeCol { return true }
            for dr in [-1, 1, -2, 2] {
                let r = a.row + dr
                guard r >= 0, r < screen.rows else { continue }
                if Self.slicePrefix(screen.rowText(r), start: a.prefixStart, end: a.col) == a.prefixBeforeCol {
                    a.row = r
                    anchor = a
                    return true
                }
            }
            return false
        }
        if a.hadRuleAbove {
            if a.row > 0 && Self.isRuleLine(screen.rowText(a.row - 1)) { return true }
            for dr in [-1, 1, -2, 2] {
                let r = a.row + dr
                guard r > 0, r < screen.rows else { continue }
                if Self.isRuleLine(screen.rowText(r - 1)) {
                    a.row = r
                    anchor = a
                    return true
                }
            }
            return false
        }
        return true
    }

    // A continuation can briefly expose column zero before the editor paints
    // its margin. Count typed spaces first, then verify every echoed cell.
    private func editorIndent(_ screen: EchoScreen, at a: EchoAnchor, live: (row: Int, col: Int)?) -> Int {
        guard a.col == 0, let live, live.row == a.row, live.col > 0, live.col < screen.cols,
              Self.rowHasPromptContext(screen, row: a.row, allowShellHash: !screen.isAlternate) else { return 0 }
        var blanks = 0
        while blanks < live.col && screen.cell(row: a.row, col: blanks).isBlank { blanks += 1 }
        let indent = blanks - pending.prefix { $0.ch == " " }.count
        guard indent > 0, live.col - indent <= pending.count else { return 0 }
        for col in blanks..<live.col {
            let cell = screen.cell(row: a.row, col: col)
            guard !cell.isMuted, cell.ch == pending[col - indent].ch else { return 0 }
        }
        return indent
    }

    func onOutputApplied() {
        let now = nowMs()
        let screen = readScreen()

        if let screen {
            reconcileSilentProbe(screen, now: now)
        }

        if frozen {
            clearPrediction()
            suspended = false
            return
        }

        guard !pending.isEmpty, anchor != nil else {
            suspended = false
            return
        }

        guard let screen, !screen.isScrolledUp, !(screen.isAlternate && Self.looksLikePagerOrEditor(screen)) else {
            clearPrediction()
            suspended = false
            return
        }

        guard let old = anchor else { return }
        let liveCursor = Self.locateLiveCursor(screen, preferredRow: old.row, preferFake: old.wasFakeCursor)
        guard trackPromptRowShift(screen, live: liveCursor), var a = anchor,
              !Self.isRuleLine(screen.rowText(a.row)),
              !Self.isSensitivePrompt(screen, row: a.row, col: a.col) else {
            clearPrediction()
            suspended = false
            return
        }

        // A layout-only frame can move the editor before any input echoes.
        // Repaint surviving predictions even when zero characters confirmed.
        defer {
            if old.row != a.row, let current = anchor, current.col == old.col {
                onRender(overlayState)
            }
        }
        recentlyPopped.removeAll { (now - $0.at) > Self.poppedTtlMs }

        func charConfirmedAt(_ idx: Int) -> Bool {
            let c = a.col + idx
            guard c < screen.cols else { return false }
            let cell = screen.cell(row: a.row, col: c)
            let expected = pending[idx].ch
            guard cell.ch == expected else { return false }
            let orig = idx < a.origCells.count ? a.origCells[idx] : nil
            let sameAsOrig = orig.map { $0.ch == expected } ?? false
            if expected == " " {
                return Self.cursorPast(liveCursor, row: a.row, col: c)
            }
            if sameAsOrig {
                return Self.cursorPast(liveCursor, row: a.row, col: c) || (!cell.isMuted && (orig?.isMuted ?? false))
            }
            return true
        }

        var confirmed = 0
        for i in 0..<pending.count {
            let c = a.col + i
            guard c < screen.cols else { break }
            let cell = screen.cell(row: a.row, col: c)
            guard cell.ch == pending[i].ch else { break }
            if charConfirmedAt(i) {
                confirmed = i + 1
            }
        }

        let indent = editorIndent(screen, at: a, live: liveCursor)
        if indent > 0, let liveCursor {
            confirmed = liveCursor.col - indent
            // Resample bounds, placeholder and background at the real caret.
            guard let fresh = Self.findTypingAnchor(screen), fresh.row == a.row, fresh.col == liveCursor.col,
                  pending.count - confirmed <= fresh.maxLen else {
                clearPrediction()
                return
            }
            recentlyPopped.removeAll()
            a = fresh
            anchor = fresh
            if confirmed == 0 {
                onRender(overlayState)
                return
            }
        }

        if confirmed > 0 {
            let sampleSentAt = pending[confirmed - 1].sentAt
            emaRttMs = nextEma(max(0, now - sampleSentAt))
            lastRttSampleMs = now
            consecutiveMismatches = 0

            if indent == 0 {
                a.col += confirmed
                a.maxLen = max(0, a.maxLen - confirmed)
                a.placeholderClearCols = max(0, a.placeholderClearCols - confirmed)
                if confirmed <= a.origCells.count {
                    a.origCells.removeFirst(confirmed)
                } else {
                    a.origCells.removeAll()
                }
                let rowText = screen.rowText(a.row)
                a.prefixStart = max(0, a.col - 8)
                a.prefixBeforeCol = Self.slicePrefix(rowText, start: a.prefixStart, end: a.col)
            }
            anchor = a
            pending.removeFirst(confirmed)

            if pending.isEmpty {
                clearPrediction()
                suspended = false
            } else {
                rearmWatchdog()
                onRender(overlayState)
            }
            return
        }

        let headCell = screen.cell(row: a.row, col: a.col)
        let headOrig = a.origCells.first
        let headUnchanged = headOrig.map {
            headCell.ch == $0.ch && headCell.isMuted == $0.isMuted && headCell.isInverse == $0.isInverse
        } ?? false

        if headUnchanged {
            // Unrelated redraw (e.g. spinner/timer on another row) — keep overlay steady.
            return
        }

        if recentlyPopped.contains(where: { $0.col == a.col && $0.ch == headCell.ch }) {
            return
        }

        if headCell.ch == " ", let orig = headOrig, (orig.ch == " " || orig.isMuted),
           liveCursor.map({ $0.row == a.row && $0.col >= a.col }) ?? true {
            return
        }

        // True mismatch: clear cleanly and enter cooldown after consecutive mismatches.
        clearPrediction()
        suspended = false
        consecutiveMismatches += 1
        if consecutiveMismatches >= 2 {
            cooldownUntilMs = now + Self.cooldownMs
            consecutiveMismatches = 0
        }
    }
}
