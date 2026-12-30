import Foundation

// Reflex Optimistic Typing — non-destructive cell-grid predictive echo for
// high-latency terminals (remote Macs and Google Cloud/Boat/Instabox cloud sandboxes).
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
    var isSyncing: Bool { get }
    var cursorHidden: Bool { get }
    var cursorX: Int { get }
    var cursorY: Int { get }
    func cell(row: Int, col: Int) -> EchoCell
    func rowText(_ row: Int) -> String
}

extension EchoScreen {
    var themeBgRGB: UInt32 { 0x1a1b26 }
    var isSyncing: Bool { false }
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
    let stopCol: Int
    let minDeleteCol: Int
    let rowHasOwnPrompt: Bool
    var maxLen: Int
    var placeholderClearCols: Int
    let surfaceBg: UInt32?
    var origCells: [EchoCell]
    var prefixStart: Int
    var prefixBeforeCol: String
    let promptPrefixStart: Int
    let promptPrefix: String
    let hadRuleAbove: Bool
    let wasFakeCursor: Bool
}

final class OptimisticEchoEngine {
    static let rttThresholdMs: Double = 45
    static let rttFastSkipMs: Double = 25
    static let rttStaleMs: Double = 10_000
    static let maxRttSampleMs: Double = 5_000
    static let burstIdleMs: Double = 400
    static let emaAlpha: Double = 0.3
    static let watchdogMs: Double = 1_200
    static let watchdogMaxMs: Double = 2_400
    static let maxSpanAgeMs: Double = 6_000
    static let freezeMaxMs: Double = 400
    static let freezeCapMs: Double = 1_200
    static let cooldownMs: Double = 5_000
    static let poppedTtlMs: Double = 600
    static let poppedMaxTtlMs: Double = 2_000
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
    private static let leadingBorderPromptRe = try! NSRegularExpression(pattern: #"^\s*[│┃║▎▌]\s*(?:>>>|\.\.\.|[❯›>$%#])\s"#)
    private static let leadingBorderOnlyRe = try! NSRegularExpression(pattern: #"^\s*[│┃║▎▌]\s?"#)
    private static let leadingPromptOnlyRe = try! NSRegularExpression(pattern: #"^\s*(?:>>>|\.\.\.|[❯›>$%#])\s"#)
    private static let shellPromptEndRe = try! NSRegularExpression(pattern: #"^.{1,120}?[~)\]\w/-]\s?[$%#❯›➜λ✗]\s"#)
    private static let tuiGlyphPromptRe = try! NSRegularExpression(pattern: #"^\s*(?:[│┃║▎▌]\s*)?[❯›](?:\s|$)"#)
    private static let accentRowRe = try! NSRegularExpression(pattern: #"^\s*[┃▎▌]\s"#)
    private static let ruleRowRe = try! NSRegularExpression(pattern: #"^[\s─━═╌┄▀▄╭╮╰╯┌┐└┘├┤┬┴┼╹╻\-=_]+$"#)
    private static let asciiRuleRe = try! NSRegularExpression(pattern: #"^[-=_]{8,}$"#)
    private static let vimStatusRe = try! NSRegularExpression(
        pattern: #"(?:--\s*(?:NORMAL|VISUAL|REPLACE|SELECT)\b|\b\d+,\d+(?:-\d+)?\s+(?:Top|Bot|All|\d+%)\s*$)"#
    )
    private static let pagerStatusRe = try! NSRegularExpression(
        pattern: #"^(?::|lines\s+\d+|Manual page|\(END\)|byte\s+\d+)"#
    )
    private static let nanoStatusRe = try! NSRegularExpression(pattern: #"\^G\s+(?:Get\s+)?Help\b|\^X\s+Exit\b"#)
    private static let emacsModelineRe = try! NSRegularExpression(pattern: #"^-[A-Z?:*-]{3,}[:-]"#)
    private static let htopRe = try! NSRegularExpression(pattern: #"F1Help.*F10Quit|^\s*PID\s+USER\s+"#)
    private static let ruleGlyphs: Set<Character> = ["─", "━", "═", "╌", "┄", "▀", "▄"]
    private static let borderChars: Set<Character> = ["│", "┃", "║", "▏", "▕", "┤", "╡", "╢", "╣", "┐", "┘", "╮", "╯"]
    private static let maskChars: Set<Character> = ["*", "•", "●"]
    private static let rowShiftOffsets = [-1, 1, -2, 2, -3, 3, -4, 4]

    private struct PendingChar {
        let ch: Character
        let sentAt: Double
    }

    private struct PoppedChar {
        var row: Int
        let col: Int
        let ch: Character
        let at: Double
        var seen = false
        let prefix: String
    }

    private struct SuspendSnap {
        let row: Int
        let col: Int
        let rowText: String
    }

    private struct SilentProbe {
        var row: Int
        let col: Int
        let ch: Character
        let origCh: Character
        let sentAt: Double
        let prefixStart: Int
        let prefixBeforeCol: String
        let hadRuleAbove: Bool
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
    private var deletedCells: [PendingChar] = []
    private var recentlyPopped: [PoppedChar] = []
    private var silentProbe: SilentProbe?
    private var probePending = false
    private var frozen = false
    private var suspended = false
    private var suspendSnap: SuspendSnap?
    private var untrackedChars: [PendingChar] = []
    private var pendingDeletes = 0
    private var overflowChars: [PendingChar] = []
    private(set) var emaRttMs: Double?
    private var jitterMs: Double = 0
    private var lastRttSampleMs: Double = 0
    private var lastProgressMs: Double = 0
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

    private var hasActiveSpan: Bool { anchor != nil }
    var hasPending: Bool { hasActiveSpan }
    var needsReconcile: Bool { hasActiveSpan || frozen || suspended || silentProbe != nil }

    var overlayState: EchoOverlayState? {
        guard hasActiveSpan, let a = anchor else { return nil }
        let d = deletedCells.count
        let editCol = a.col - d
        var poppedClearCols = 0
        for p in recentlyPopped where p.row == a.row && p.col >= editCol {
            poppedClearCols = max(poppedClearCols, p.col + 2 - editCol)
        }
        let rawClear = max(max(pending.count + 1, d + 1), max(d + a.placeholderClearCols, poppedClearCols))
        let clearCols = min(max(1, a.stopCol - editCol), rawClear)
        let text = String(pending.map(\.ch))
        return EchoOverlayState(
            row: a.row,
            col: editCol,
            text: text,
            clearCols: clearCols,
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
        let bottomStart = max(0, screen.rows - 3)
        for r in bottomStart..<screen.rows {
            let t = screen.rowText(r).trimmingCharacters(in: .whitespaces)
            if t.isEmpty { continue }
            if matches(vimStatusRe, t) || matches(pagerStatusRe, t) || matches(htopRe, t) ||
               matches(nanoStatusRe, t) || matches(emacsModelineRe, t) {
                return true
            }
        }
        let topEnd = min(screen.rows, 6)
        for r in 0..<topEnd {
            if matches(htopRe, screen.rowText(r)) { return true }
        }
        return false
    }

    private static func editorStart(_ screen: EchoScreen, row: Int) -> Int {
        let minRow = max(0, row - 12)
        for r in stride(from: row, through: minRow, by: -1) {
            let line = screen.rowText(r)
            if matches(menuRowRe, line) || isRuleLine(line) || matches(passwordRe, line.trimmingCharacters(in: .whitespaces)) {
                return -1
            }
            if matches(tuiGlyphPromptRe, line) { return r }
            if r != row && line.trimmingCharacters(in: .whitespaces).isEmpty { break }
        }
        return -1
    }

    private static func isInsideInputBox(_ screen: EchoScreen, row: Int) -> Bool {
        let text = screen.rowText(row)
        if matches(menuRowRe, text) { return false }
        if row < max(0, screen.rows - 16) { return editorStart(screen, row: row) >= 0 }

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

    private static func matchLength(_ re: NSRegularExpression, _ s: String) -> Int? {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)),
              let range = Range(m.range, in: s) else { return nil }
        return s[range].count
    }

    private static func computeMinDeleteCol(
        _ screen: EchoScreen,
        row: Int,
        col: Int,
        surfaceBg: UInt32?,
        hasRightRealText: Bool,
        hadRuleAbove: Bool
    ) -> (minDeleteCol: Int, rowHasOwnPrompt: Bool) {
        guard !hasRightRealText, col > 0 else { return (col, false) }
        let before = slicePrefix(screen.rowText(row), start: 0, end: col)
        var minCol = col
        var rowHasOwnPrompt = false

        if let len = matchLength(leadingBorderPromptRe, before) {
            minCol = len
            rowHasOwnPrompt = true
        } else if let len = matchLength(leadingPromptOnlyRe, before) {
            minCol = len
            rowHasOwnPrompt = true
        } else if let len = matchLength(leadingBorderOnlyRe, before) {
            minCol = len
            rowHasOwnPrompt = hadRuleAbove
        } else if isInsideInputBox(screen, row: row) {
            if let sbg = surfaceBg {
                var c = col
                while c > 0 {
                    let prev = screen.cell(row: row, col: c - 1)
                    if prev.bgRGB != sbg || borderChars.contains(prev.ch) { break }
                    c -= 1
                }
                minCol = c
            } else {
                minCol = 0
            }
            rowHasOwnPrompt = hadRuleAbove
        } else if let len = matchLength(shellPromptEndRe, before) {
            minCol = len
            rowHasOwnPrompt = true
        } else if rowHasPromptContext(screen, row: row, allowShellHash: true) {
            minCol = 0
            rowHasOwnPrompt = false
        } else {
            return (col, false)
        }

        minCol = min(col, max(0, minCol))
        if col > minCol {
            for c in stride(from: col - 1, through: minCol, by: -1) {
                let cell = screen.cell(row: row, col: c)
                if borderChars.contains(cell.ch) || (surfaceBg != nil && cell.bgRGB != surfaceBg) {
                    minCol = c + 1
                    break
                }
            }
        }
        return (min(col, max(0, minCol)), rowHasOwnPrompt)
    }

    private static func buildAnchor(
        _ screen: EchoScreen,
        row: Int,
        col: Int,
        wasFakeCursor: Bool,
        isCursorBgCell: Bool,
        forDelete: Bool = false
    ) -> EchoAnchor? {
        guard row >= 0, row < screen.rows, col >= 0, col < (forDelete ? screen.cols : screen.cols - 1) else { return nil }
        // A muted divider can otherwise look like a long placeholder while
        // a remote editor is repainting its input box.
        guard !isRuleLine(screen.rowText(row)),
              !isSensitivePrompt(screen, row: row, col: col) else { return nil }

        if screen.isAlternate {
            if looksLikePagerOrEditor(screen) { return nil }
            let inBox = isInsideInputBox(screen, row: row)
            let nearBottomPrompt = row >= max(0, screen.rows - 12) && rowHasPromptContext(screen, row: row, allowShellHash: false)
            if !inBox && !nearBottomPrompt && editorStart(screen, row: row) < 0 { return nil }
        }

        let atCell = screen.cell(row: row, col: col)
        let nextCell = col + 1 < screen.cols ? screen.cell(row: row, col: col + 1) : .blank
        let atIsPlaceholder =
            !atCell.isBlank &&
            (atCell.isMuted || (wasFakeCursor && !nextCell.isBlank && nextCell.isMuted))

        // Never hide non-muted real text during mid-line insertion.
        if !atCell.isBlank && !atIsPlaceholder { return nil }

        let surfaceBg = sampleSurfaceBg(screen, row: row, col: col, isCursorBgCell: isCursorBgCell)

        var stopCol = screen.cols
        var hasRightRealText = false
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
                    hasRightRealText = true
                    break
                }
            }
        }

        let rowText = screen.rowText(row)
        let hadRuleAbove = row > 0 && isRuleLine(screen.rowText(row - 1))
        let delBounds = computeMinDeleteCol(
            screen,
            row: row,
            col: col,
            surfaceBg: surfaceBg,
            hasRightRealText: hasRightRealText,
            hadRuleAbove: hadRuleAbove
        )

        let maxLen = max(0, min(maxPending, stopCol - col - 1))
        guard maxLen >= 1 || (forDelete && delBounds.minDeleteCol < col) else { return nil }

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

        let prefixStart = max(0, col - 8)
        let prefixBeforeCol = slicePrefix(rowText, start: prefixStart, end: col)
        let promptPrefixStart = max(0, delBounds.minDeleteCol - 8)
        let promptPrefix = slicePrefix(rowText, start: promptPrefixStart, end: delBounds.minDeleteCol)

        return EchoAnchor(
            row: row,
            col: col,
            stopCol: stopCol,
            minDeleteCol: delBounds.minDeleteCol,
            rowHasOwnPrompt: delBounds.rowHasOwnPrompt,
            maxLen: maxLen,
            placeholderClearCols: placeholderClearCols,
            surfaceBg: surfaceBg,
            origCells: origCells,
            prefixStart: prefixStart,
            prefixBeforeCol: prefixBeforeCol,
            promptPrefixStart: promptPrefixStart,
            promptPrefix: promptPrefix,
            hadRuleAbove: hadRuleAbove,
            wasFakeCursor: wasFakeCursor
        )
    }

    static func findTypingAnchor(_ screen: EchoScreen, forDelete: Bool = false) -> EchoAnchor? {
        guard !screen.isScrolledUp, screen.cols >= 4, screen.rows >= 2 else { return nil }

        if !screen.cursorHidden {
            if let direct = buildAnchor(screen, row: screen.cursorY, col: screen.cursorX, wasFakeCursor: false, isCursorBgCell: false, forDelete: forDelete) {
                return direct
            }
        }

        for r in stride(from: screen.rows - 1, through: 0, by: -1) {
            if !screen.cursorHidden && r == screen.cursorY { continue }
            if r < screen.rows - 16 && editorStart(screen, row: r) < 0 { continue }
            guard let found = findIsolatedCursorCol(screen, row: r) else { continue }
            guard rowHasPromptContext(screen, row: r, allowShellHash: !screen.isAlternate) else { continue }
            if let anchor = buildAnchor(screen, row: r, col: found.col, wasFakeCursor: true, isCursorBgCell: found.isBg, forDelete: forDelete) {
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
        if !screen.cursorHidden { return (screen.cursorY, screen.cursorX) }
        if let a = findTypingAnchor(screen) { return (a.row, a.col) }
        return nil
    }

    private static func cursorPast(_ live: (row: Int, col: Int)?, row: Int, col: Int) -> Bool {
        guard let live else { return false }
        if live.row > row { return true }
        return live.row == row && live.col > col
    }

    private func recordEcho(_ rtt: Double, now: Double) {
        let clamped = min(Self.maxRttSampleMs, max(0.0, rtt.isFinite ? rtt : 0.0))
        let prev: Double? = (now - lastRttSampleMs) > Self.rttStaleMs ? nil : emaRttMs
        if let prev {
            jitterMs = 0.75 * jitterMs + 0.25 * abs(clamped - prev)
            emaRttMs = prev * (1.0 - Self.emaAlpha) + clamped * Self.emaAlpha
        } else {
            jitterMs = 0
            emaRttMs = clamped
        }
        lastRttSampleMs = now
    }

    private func echoBudget() -> Double {
        (emaRttMs ?? 0.0) + 2.0 * jitterMs
    }

    private func poppedTtlMs() -> Double {
        min(Self.poppedMaxTtlMs, max(Self.poppedTtlMs, (2.0 * echoBudget()).rounded()))
    }

    private func prunePopped(_ now: Double) {
        guard !recentlyPopped.isEmpty else { return }
        let ttl = poppedTtlMs()
        recentlyPopped.removeAll { (now - $0.at) > ttl }
        if recentlyPopped.count > Self.maxPending {
            recentlyPopped.removeFirst(recentlyPopped.count - Self.maxPending)
        }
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
        let had = anchor != nil || !pending.isEmpty || !deletedCells.isEmpty
        anchor = nil
        pending.removeAll()
        deletedCells.removeAll()
        overflowChars.removeAll()
        recentlyPopped.removeAll()
        frozen = false
        lastProgressMs = 0
        if had { onRender(nil) }
    }

    func reset() {
        clearPrediction()
        silentProbe = nil
        probePending = false
        suspended = false
        suspendSnap = nil
        untrackedChars.removeAll()
        pendingDeletes = 0
    }

    private func captureSuspendSnap(_ screen: EchoScreen?) -> SuspendSnap? {
        guard let screen, !screen.isSyncing,
              let live = Self.locateLiveCursor(screen, preferredRow: screen.cursorY, preferFake: screen.cursorHidden) else {
            return nil
        }
        return SuspendSnap(row: live.row, col: live.col, rowText: screen.rowText(live.row))
    }

    private func enterSuspended(_ screen: EchoScreen? = nil) {
        suspended = true
        untrackedChars.removeAll()
        pendingDeletes = 0
        suspendSnap = captureSuspendSnap(screen ?? readScreen())
    }

    private func matchedUntrackedPrefix(_ screen: EchoScreen, live: (row: Int, col: Int)?) -> Int {
        let n = untrackedChars.count
        guard n > 0, let live, live.col >= 1 else { return 0 }
        let snap = suspendSnap
        let sameRow = snap.map { live.row == $0.row } ?? false

        func cellsMatchPrefix(_ k: Int) -> Bool {
            guard k > 0, k <= n, live.col >= k else { return false }
            for i in 0..<k {
                let cell = screen.cell(row: live.row, col: live.col - k + i)
                if cell.isMuted || cell.ch != untrackedChars[i].ch { return false }
            }
            return true
        }

        // Fast path: cursor advanced rightward on the same row.
        if sameRow, let snap, live.col > snap.col {
            let delta = live.col - snap.col
            if delta <= n && cellsMatchPrefix(delta) { return delta }
            let maxK = min(n, live.col)
            if maxK > delta {
                for k in stride(from: maxK, through: delta + 1, by: -1) {
                    if cellsMatchPrefix(k) { return k }
                }
            }
        }

        // Coalesced path (delete + first typed char in one frame, or row changed after Enter/wrap).
        let rowText = screen.rowText(live.row)
        if sameRow, let snap, live.col == snap.col, rowText == snap.rowText { return 0 }

        let prevChars: [Character]? = sameRow ? snap.map { Array($0.rowText) } : nil
        let maxK = min(n, live.col)
        if maxK >= 1 {
            for k in stride(from: maxK, through: 1, by: -1) {
                guard cellsMatchPrefix(k) else { continue }
                var hasProof = false
                for i in 0..<k {
                    let ch = untrackedChars[i].ch
                    if ch == " " { continue }
                    guard let prevChars else {
                        hasProof = true
                        break
                    }
                    let c = live.col - k + i
                    if c >= prevChars.count || prevChars[c] != ch {
                        hasProof = true
                        break
                    }
                }
                if hasProof { return k }
            }
        }
        return 0
    }

    private func tryReleaseSuspend(_ screen: EchoScreen?, now: Double) {
        guard suspended, let screen else { return }
        let preferredRow = suspendSnap?.row ?? screen.cursorY
        let live = Self.locateLiveCursor(screen, preferredRow: preferredRow, preferFake: screen.cursorHidden)

        if !untrackedChars.isEmpty {
            let matched = matchedUntrackedPrefix(screen, live: live)
            if matched > 0 {
                let matchedSentAt = untrackedChars[matched - 1].sentAt
                recordEcho(max(0, now - matchedSentAt), now: now)
                let remaining = Array(untrackedChars.dropFirst(matched))
                pendingDeletes = 0
                if remaining.isEmpty {
                    suspended = false
                    untrackedChars.removeAll()
                    suspendSnap = nil
                    return
                }
                // Promote the remaining in-flight suffix straight into a live prediction span
                // so rapid delete-then-type catches up on the very first echoed character.
                if now >= cooldownUntilMs && shouldPredictImmediately(now),
                   let fresh = Self.findTypingAnchor(screen) {
                    suspended = false
                    untrackedChars.removeAll()
                    suspendSnap = nil
                    silentProbe = nil
                    probePending = false
                    anchor = fresh
                    let fit = min(Self.maxPending, fresh.maxLen)
                    pending = Array(remaining.prefix(fit))
                    overflowChars = Array(remaining.dropFirst(fit).prefix(Self.maxPending))
                    prunePopped(now)
                    recentlyPopped.removeAll { $0.row != fresh.row }
                    lastProgressMs = now
                    rearmWatchdog()
                    onRender(overlayState)
                    return
                }
                untrackedChars = remaining
                if let live {
                    suspendSnap = SuspendSnap(row: live.row, col: live.col, rowText: screen.rowText(live.row))
                }
                return
            }
            if let live {
                if let snap = suspendSnap, live.row == snap.row, live.col < snap.col {
                    pendingDeletes = max(0, pendingDeletes - (snap.col - live.col))
                }
                suspendSnap = SuspendSnap(row: live.row, col: live.col, rowText: screen.rowText(live.row))
            }
            return
        }

        guard let snap = suspendSnap, let live else {
            suspended = false
            pendingDeletes = 0
            suspendSnap = nil
            return
        }
        let sameRow = live.row == snap.row
        let rowText = screen.rowText(live.row)
        let changed = !sameRow || live.col != snap.col || rowText != snap.rowText
        guard changed else { return }
        if sameRow && live.col < snap.col {
            pendingDeletes = max(0, pendingDeletes - (snap.col - live.col))
        } else if !sameRow {
            pendingDeletes = max(0, pendingDeletes - 1)
        } else {
            pendingDeletes = 0
        }
        if pendingDeletes == 0 {
            suspended = false
            suspendSnap = nil
        } else {
            suspendSnap = SuspendSnap(row: live.row, col: live.col, rowText: rowText)
        }
    }

    private func screenMatchesPredicted(_ screen: EchoScreen?) -> Bool {
        guard let screen, hasActiveSpan, let a = anchor else { return false }
        let d = deletedCells.count
        let editCol = a.col - d
        guard let live = Self.locateLiveCursor(screen, preferredRow: a.row, preferFake: a.wasFakeCursor),
              live.row == a.row, live.col == editCol + pending.count else {
            return false
        }
        for i in 0..<pending.count {
            let cell = screen.cell(row: a.row, col: editCol + i)
            if cell.isMuted || cell.ch != pending[i].ch { return false }
        }
        if editCol + pending.count < a.col {
            for c in (editCol + pending.count)..<a.col {
                let cell = screen.cell(row: a.row, col: c)
                if !cell.isBlank && !cell.isMuted { return false }
            }
        }
        return true
    }

    private func rearmWatchdog() {
        cancelTimers()
        guard enabled, hasActiveSpan,
              let oldest = deletedCells.first?.sentAt ?? pending.first?.sentAt ?? recentlyPopped.first?.at else { return }
        let now = nowMs()
        let progressBudget = min(Self.watchdogMaxMs, max(Self.watchdogMs, (3.0 * echoBudget()).rounded()))
        let progressBase = max(oldest, lastProgressMs > 0 ? lastProgressMs : oldest)
        let deadline = min(progressBase + progressBudget, oldest + Self.maxSpanAgeMs)
        let delay = min(Self.watchdogMaxMs, max(40.0, deadline - now))
        watchdogToken = scheduleTimer(delay) { [weak self] in
            guard let self else { return }
            self.watchdogToken = nil
            if self.hasActiveSpan {
                let alreadyMatched = self.screenMatchesPredicted(self.readScreen())
                self.clearPrediction()
                if !alreadyMatched {
                    self.cooldownUntilMs = self.nowMs() + Self.cooldownMs
                }
            }
        }
    }

    private func shouldPredictImmediately(_ now: Double) -> Bool {
        let rttStale = emaRttMs == nil || (now - lastRttSampleMs) > Self.rttStaleMs
        if isRemote {
            if emaRttMs != nil && !rttStale && echoBudget() < Self.rttFastSkipMs {
                return false
            }
            return true
        }
        return !rttStale && echoBudget() > Self.rttThresholdMs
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
        let oldestWaiting = untrackedChars.first
        if burstStart && !hasActiveSpan && !frozen &&
            (oldestWaiting == nil || (now - oldestWaiting!.sentAt) >= Self.cooldownMs) {
            suspended = false
            suspendSnap = nil
            untrackedChars.removeAll()
            pendingDeletes = 0
            probePending = false
        }
        lastInputMs = now

        if frozen {
            clearPrediction()
        }

        // Optimistic Backspace: pops unconfirmed pending chars first, then
        // optimistically erases confirmed chars left to anchor.minDeleteCol at 0ms.
        if text == "\u{7f}" || text == "\u{08}" {
            if !overflowChars.isEmpty {
                overflowChars.removeLast()
                return
            }
            if !pending.isEmpty, let a = anchor {
                let popped = pending.removeLast()
                let editCol = a.col - deletedCells.count
                // Even an empty edit owns the cells until the remote erase lands.
                recentlyPopped.append(PoppedChar(row: a.row, col: editCol + pending.count, ch: popped.ch,
                                                 at: now, prefix: String(pending.map(\.ch))))
                prunePopped(now)
                rearmWatchdog()
                onRender(overlayState)
                return
            }

            // Continuing an active optimistic-delete span backward toward minDeleteCol.
            if let a = anchor {
                let editCol = a.col - deletedCells.count
                if editCol > a.minDeleteCol && deletedCells.count < Self.maxPending {
                    let screen = readScreen()
                    let ch = screen?.cell(row: a.row, col: editCol - 1).ch ?? " "
                    deletedCells.append(PendingChar(ch: ch, sentAt: now))
                    rearmWatchdog()
                    onRender(overlayState)
                    return
                }
                if editCol == a.minDeleteCol && a.rowHasOwnPrompt {
                    return
                }
                let prevDeletes = deletedCells.count
                clearPrediction()
                enterSuspended()
                pendingDeletes = min(Self.maxPending, prevDeletes + 1)
                return
            }

            // Starting a fresh optimistic-delete span on confirmed text.
            if !suspended && now >= cooldownUntilMs && shouldPredictImmediately(now),
               let screen = readScreen(), !screen.isSyncing,
               let newAnchor = Self.findTypingAnchor(screen, forDelete: true) {
                if newAnchor.minDeleteCol < newAnchor.col {
                    silentProbe = nil
                    probePending = false
                    anchor = newAnchor
                    pending.removeAll()
                    let ch = screen.cell(row: newAnchor.row, col: newAnchor.col - 1).ch
                    deletedCells = [PendingChar(ch: ch, sentAt: now)]
                    prunePopped(now)
                    recentlyPopped.removeAll { $0.row != newAnchor.row }
                    lastProgressMs = now
                    rearmWatchdog()
                    onRender(overlayState)
                    return
                }
                if newAnchor.minDeleteCol == newAnchor.col && newAnchor.rowHasOwnPrompt {
                    return
                }
            }

            silentProbe = nil
            probePending = false
            recentlyPopped.removeAll()
            if suspended && !untrackedChars.isEmpty {
                untrackedChars.removeLast()
            } else if suspended {
                pendingDeletes = min(Self.maxPending, pendingDeletes + 1)
            } else {
                enterSuspended()
                pendingDeletes = 1
            }
            return
        }

        // Enter freezes the pending span until the next PTY frame (adaptive cap).
        if text == "\r" || text == "\n" {
            silentProbe = nil
            probePending = false
            recentlyPopped.removeAll()
            if hasActiveSpan {
                frozen = true
                enterSuspended()
                cancelTimers()
                let freezeDelay = min(Self.freezeCapMs, max(Self.freezeMaxMs, (echoBudget() + 80.0).rounded()))
                freezeToken = scheduleTimer(freezeDelay) { [weak self] in
                    guard let self else { return }
                    self.freezeToken = nil
                    if self.frozen { self.clearPrediction() }
                }
                onRender(overlayState)
            } else {
                enterSuspended()
            }
            return
        }

        guard let ch = Self.isSingleCellPrintable(text) else {
            silentProbe = nil
            probePending = false
            clearPrediction()
            enterSuspended()
            return
        }

        if suspended {
            if untrackedChars.count < Self.maxPending { untrackedChars.append(PendingChar(ch: ch, sentAt: now)) }
            return
        }

        if now < cooldownUntilMs {
            suspended = true
            pendingDeletes = 0
            suspendSnap = captureSuspendSnap(readScreen())
            if untrackedChars.count < Self.maxPending { untrackedChars.append(PendingChar(ch: ch, sentAt: now)) }
            return
        }

        if hasActiveSpan, let a = anchor {
            let editCol = a.col - deletedCells.count
            let limit = min(Self.maxPending, max(0, a.stopCol - editCol - 1))
            if !overflowChars.isEmpty || pending.count >= limit {
                if overflowChars.count < Self.maxPending { overflowChars.append(PendingChar(ch: ch, sentAt: now)) }
                return
            }
            pending.append(PendingChar(ch: ch, sentAt: now))
            rearmWatchdog()
            onRender(overlayState)
            return
        }

        guard let screen = readScreen() else { return }
        if screen.isSyncing {
            suspended = true
            pendingDeletes = 0
            suspendSnap = nil
            if untrackedChars.count < Self.maxPending { untrackedChars.append(PendingChar(ch: ch, sentAt: now)) }
            return
        }
        guard let newAnchor = Self.findTypingAnchor(screen) else { return }

        if !shouldPredictImmediately(now) {
            if burstStart && ch == " " {
                probePending = true
            } else if (burstStart || probePending) && silentProbe == nil && ch != " " {
                probePending = false
                silentProbe = SilentProbe(
                    row: newAnchor.row,
                    col: newAnchor.col,
                    ch: ch,
                    origCh: newAnchor.origCells.first?.ch ?? " ",
                    sentAt: now,
                    prefixStart: newAnchor.prefixStart,
                    prefixBeforeCol: newAnchor.prefixBeforeCol,
                    hadRuleAbove: newAnchor.hadRuleAbove
                )
            }
            return
        }

        silentProbe = nil
        probePending = false
        anchor = newAnchor
        pending = [PendingChar(ch: ch, sentAt: now)]
        prunePopped(now)
        recentlyPopped.removeAll { $0.row != newAnchor.row }
        lastProgressMs = now
        rearmWatchdog()
        onRender(overlayState)
    }

    private func trackRowShift(
        _ screen: EchoScreen,
        row: inout Int,
        minLiveCol: Int,
        prefixStart: Int,
        prefixEnd: Int,
        prefixBeforeCol: String,
        hadRuleAbove: Bool,
        live: (row: Int, col: Int)? = nil
    ) -> Bool {
        // Bottom-pinned editors grow upward. The old prefix or top rule can
        // move independently of the insertion point, even at column zero.
        if let live, abs(live.row - row) <= 4, live.row >= 0, live.row < screen.rows,
           Self.rowHasPromptContext(screen, row: live.row, allowShellHash: !screen.isAlternate) {
            guard live.col >= minLiveCol else { return false } // wrapped, wait for a fresh anchor
            let prefix = Self.slicePrefix(screen.rowText(live.row), start: prefixStart, end: prefixEnd)
            guard prefix == prefixBeforeCol else { return false }
            row = live.row
            return true
        }
        if !prefixBeforeCol.isEmpty {
            let cur = Self.slicePrefix(screen.rowText(row), start: prefixStart, end: prefixEnd)
            if cur == prefixBeforeCol { return true }
            for dr in Self.rowShiftOffsets {
                let r = row + dr
                guard r >= 0, r < screen.rows else { continue }
                if Self.slicePrefix(screen.rowText(r), start: prefixStart, end: prefixEnd) == prefixBeforeCol {
                    row = r
                    return true
                }
            }
            return false
        }
        if hadRuleAbove {
            if row > 0 && Self.isRuleLine(screen.rowText(row - 1)) { return true }
            for dr in Self.rowShiftOffsets {
                let r = row + dr
                guard r > 0, r < screen.rows else { continue }
                if Self.isRuleLine(screen.rowText(r - 1)) {
                    row = r
                    return true
                }
            }
            return false
        }
        return true
    }

    private func reconcileSilentProbe(_ screen: EchoScreen, now: Double) {
        guard var p = silentProbe else { return }
        if (now - p.sentAt) > 1500 {
            silentProbe = nil
            return
        }
        guard trackRowShift(
            screen,
            row: &p.row,
            minLiveCol: p.col,
            prefixStart: p.prefixStart,
            prefixEnd: p.col,
            prefixBeforeCol: p.prefixBeforeCol,
            hadRuleAbove: p.hadRuleAbove
        ), !Self.isSensitivePrompt(screen, row: p.row, col: p.col) else {
            silentProbe = nil
            return
        }
        silentProbe = p
        let cell = screen.cell(row: p.row, col: p.col)
        if cell.ch == p.ch && !cell.isMuted {
            recordEcho(max(0, now - p.sentAt), now: now)
            silentProbe = nil
        } else if cell.ch != p.origCh && !cell.isMuted {
            silentProbe = nil
        }
    }

    private func trackPromptRowShift(_ screen: EchoScreen, live: (row: Int, col: Int)?) -> Bool {
        guard var a = anchor else { return false }
        let oldRow = a.row
        let hasDeletes = !deletedCells.isEmpty
        guard trackRowShift(
            screen,
            row: &a.row,
            minLiveCol: hasDeletes ? max(0, a.col - deletedCells.count) : a.col,
            prefixStart: hasDeletes ? a.promptPrefixStart : a.prefixStart,
            prefixEnd: hasDeletes ? a.minDeleteCol : a.col,
            prefixBeforeCol: hasDeletes ? a.promptPrefix : a.prefixBeforeCol,
            hadRuleAbove: a.hadRuleAbove,
            live: live
        ) else { return false }
        anchor = a
        if a.row != oldRow && !recentlyPopped.isEmpty {
            for i in recentlyPopped.indices where recentlyPopped[i].row == oldRow {
                recentlyPopped[i].row = a.row
            }
        }
        return true
    }

    private func resampleForwardAnchor(_ screen: EchoScreen, _ a: inout EchoAnchor) {
        a.maxLen = min(Self.maxPending, max(0, a.stopCol - a.col - 1))
        a.origCells.removeAll(keepingCapacity: true)
        for i in 0..<a.maxLen {
            a.origCells.append(screen.cell(row: a.row, col: a.col + i))
        }
        a.placeholderClearCols = 0
        let rowText = screen.rowText(a.row)
        a.prefixStart = max(0, a.col - 8)
        a.prefixBeforeCol = Self.slicePrefix(rowText, start: a.prefixStart, end: a.col)
    }

    // A final-looking prefix can precede a longer echo and its backspaces.
    // Retire an observed character only once the cursor retreats over it.
    // Coalesced, indistinguishable edits settle via the matching watchdog.
    private func waitingForErase(_ screen: EchoScreen, _ a: EchoAnchor, _ live: (row: Int, col: Int)?) -> Bool {
        guard let live, live.row == a.row else { return true }
        let start = a.col - deletedCells.count
        let end = start + pending.count
        // The cursor can retreat before the erase sequence clears the cells.
        if recentlyPopped.contains(where: { p in
            guard p.col >= live.col else { return false }
            let cell = screen.cell(row: a.row, col: p.col)
            return !cell.isBlank && !cell.isMuted && cell.ch == p.ch
        }) { return true }
        recentlyPopped.removeAll { $0.seen && live.col <= $0.col }
        let desired = String(pending.map(\.ch))
        var waiting = false
        for i in recentlyPopped.indices {
            let p = recentlyPopped[i]
            if live.col > p.col && screen.cell(row: a.row, col: p.col).ch == p.ch {
                recentlyPopped[i].seen = true
                if live.col == p.col + 1 { waiting = true }
            }
            if p.col == end && live.col == end && p.prefix.hasSuffix(desired) && screenMatchesPredicted(screen) {
                waiting = true
            }
        }
        return waiting
    }

    private func reconcileWithDeletes(
        _ screen: EchoScreen,
        liveCursor: (row: Int, col: Int)?,
        now: Double,
        oldRow: Int
    ) {
        guard var a = anchor else { return }
        let d = deletedCells.count
        let editCol = a.col - d
        func origDeletedCh(_ col: Int) -> Character? {
            let idx = a.col - 1 - col
            return (idx >= 0 && idx < d) ? deletedCells[idx].ch : nil
        }

        guard let liveCursor else {
            if a.row != oldRow { onRender(overlayState) }
            return
        }

        if liveCursor.row != a.row {
            let remaining = Array(pending.prefix(Self.maxPending))
            clearPrediction()
            if !remaining.isEmpty {
                suspended = true
                pendingDeletes = 0
                untrackedChars = remaining
                suspendSnap = captureSuspendSnap(screen)
                tryReleaseSuspend(screen, now: now)
            } else {
                suspended = false
            }
            return
        }

        // 1. Coalesced full-delete + k >= 1 pending chars confirmed in one frame.
        if !pending.isEmpty {
            let k = liveCursor.col - editCol
            if k >= 1 && k <= pending.count && editCol + k <= screen.cols {
                var allMatch = true
                var hasProof = liveCursor.col > a.col
                for i in 0..<k {
                    let c = editCol + i
                    let cell = screen.cell(row: a.row, col: c)
                    let expected = pending[i].ch
                    if cell.isMuted || cell.ch != expected {
                        allMatch = false
                        break
                    }
                    if c < a.col, let orig = origDeletedCh(c), expected != orig {
                        hasProof = true
                    }
                }
                if allMatch && hasProof {
                    var tailCleared = true
                    if liveCursor.col < a.col {
                        for c in liveCursor.col..<a.col {
                            let cell = screen.cell(row: a.row, col: c)
                            if !cell.isBlank && !cell.isMuted {
                                tailCleared = false
                                break
                            }
                        }
                    }
                    if tailCleared {
                        let sampleSentAt = pending[k - 1].sentAt
                        recordEcho(max(0, now - sampleSentAt), now: now)
                        lastProgressMs = now
                        consecutiveMismatches = 0
                        deletedCells.removeAll()
                        a.col = liveCursor.col
                        pending.removeFirst(k)
                        resampleForwardAnchor(screen, &a)
                        anchor = a
                        if pending.isEmpty {
                            let overflow = overflowChars
                            clearPrediction()
                            if !overflow.isEmpty {
                                suspended = true
                                pendingDeletes = 0
                                untrackedChars = overflow
                                suspendSnap = captureSuspendSnap(screen)
                                tryReleaseSuspend(screen, now: now)
                            } else {
                                suspended = false
                                pendingDeletes = 0
                                untrackedChars.removeAll()
                                suspendSnap = nil
                            }
                        } else {
                            rearmWatchdog()
                            if a.row != oldRow { onRender(overlayState) }
                        }
                        return
                    }
                }
            }
        }

        // 2. Pure delete progress: cursor retreated left into [editCol, a.col).
        if liveCursor.col >= editCol && liveCursor.col < a.col {
            let delta = a.col - liveCursor.col
            var erasedClean = true
            for c in liveCursor.col..<a.col {
                let cell = screen.cell(row: a.row, col: c)
                if !cell.isBlank && !cell.isMuted {
                    erasedClean = false
                    break
                }
            }
            if erasedClean {
                let sampleSentAt = deletedCells[delta - 1].sentAt
                recordEcho(max(0, now - sampleSentAt), now: now)
                lastProgressMs = now
                consecutiveMismatches = 0
                deletedCells.removeFirst(delta)
                a.col = liveCursor.col
                if deletedCells.isEmpty {
                    if pending.isEmpty {
                        clearPrediction()
                        suspended = false
                        pendingDeletes = 0
                        untrackedChars.removeAll()
                        suspendSnap = nil
                        return
                    }
                    resampleForwardAnchor(screen, &a)
                }
                anchor = a
                rearmWatchdog()
                if a.row != oldRow { onRender(overlayState) }
                return
            }
        }

        // 3. A redraw may split cursor motion and erasure across frames.
        if liveCursor.col >= editCol && liveCursor.col <= a.col {
            var steady = true
            for c in editCol..<a.col {
                let cell = screen.cell(row: a.row, col: c)
                let ch = cell.ch
                if cell.isBlank || cell.isMuted || ch == origDeletedCh(c) { continue }
                if recentlyPopped.contains(where: { $0.row == a.row && $0.col == c && $0.ch == ch }) { continue }
                steady = false
                break
            }
            if steady {
                if a.row != oldRow { onRender(overlayState) }
                return
            }
        }

        // 4. Transient cursor bump rightward from characters we optimistically backspaced.
        if liveCursor.col > a.col && !recentlyPopped.isEmpty {
            var allPopped = true
            for c in a.col..<liveCursor.col {
                let cell = screen.cell(row: a.row, col: c)
                if cell.isBlank { continue }
                if !recentlyPopped.contains(where: { $0.row == a.row && $0.col == c && $0.ch == cell.ch }) {
                    allPopped = false
                    break
                }
            }
            if allPopped {
                if a.row != oldRow { onRender(overlayState) }
                return
            }
        }

        // 5. Unexpected divergence: clear cleanly, preserving pending tail in suspend barrier.
        let remainingTail = Array(pending.prefix(Self.maxPending))
        clearPrediction()
        if !remainingTail.isEmpty {
            suspended = true
            pendingDeletes = 0
            untrackedChars = remainingTail
            suspendSnap = captureSuspendSnap(screen)
        } else {
            suspended = false
            pendingDeletes = 0
            untrackedChars.removeAll()
            suspendSnap = nil
        }
        consecutiveMismatches += 1
        if consecutiveMismatches >= 2 {
            cooldownUntilMs = now + Self.cooldownMs
            consecutiveMismatches = 0
        }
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

    // Carry an in-flight suffix smoothly onto a wrapped continuation line
    // (or upward-scrolled bottom-pinned editor) without flashing or dropping chars.
    private func followWrap(_ screen: EchoScreen, live: (row: Int, col: Int)?, now: Double) -> Bool {
        guard let a = anchor, let live, !pending.isEmpty, deletedCells.isEmpty, recentlyPopped.isEmpty,
              live.row >= 1, live.col < a.col, abs(live.row - a.row) <= 4,
              !a.prefixBeforeCol.trimmingCharacters(in: .whitespaces).isEmpty,
              Self.editorStart(screen, row: live.row - 1) >= 0 else { return false }
        let previous = screen.rowText(live.row - 1)
        guard Self.slicePrefix(previous, start: a.prefixStart, end: a.col) == a.prefixBeforeCol else { return false }
        let queue = pending + overflowChars
        var trimmed = previous
        while let last = trimmed.last, last == " " || last == "│" || last == "┃" || last == "║" {
            trimmed.removeLast()
        }
        let end = trimmed.count
        guard end >= a.col, end - a.col <= queue.count else { return false }
        var matched = 0
        for c in a.col..<end {
            let cell = screen.cell(row: live.row - 1, col: c)
            if cell.isMuted || cell.ch != queue[matched].ch { return false }
            matched += 1
        }
        let lineChars = Array(Self.slicePrefix(screen.rowText(live.row), start: 0, end: live.col))
        var indent = 0
        while indent < lineChars.count && lineChars[indent] == " " { indent += 1 }
        guard indent <= 8, indent < live.col else { return false }
        for c in indent..<live.col {
            guard matched < queue.count else { return false }
            let cell = screen.cell(row: live.row, col: c)
            if cell.isMuted || cell.ch != queue[matched].ch { return false }
            matched += 1
        }
        guard matched > 0, let fresh = Self.findTypingAnchor(screen),
              fresh.row == live.row, fresh.col == live.col else { return false }
        recordEcho(max(0, now - queue[matched - 1].sentAt), now: now)
        if matched == queue.count {
            clearPrediction()
            suspended = false
            pendingDeletes = 0
            untrackedChars.removeAll()
            suspendSnap = nil
        } else {
            let rest = Array(queue.dropFirst(matched))
            let fit = min(Self.maxPending, fresh.maxLen)
            guard fit > 0 else { return false }
            suspended = false
            untrackedChars.removeAll()
            suspendSnap = nil
            silentProbe = nil
            probePending = false
            anchor = fresh
            pending = Array(rest.prefix(fit))
            overflowChars = Array(rest.dropFirst(fit).prefix(Self.maxPending))
            recentlyPopped.removeAll()
            lastProgressMs = now
            rearmWatchdog()
            onRender(overlayState)
        }
        return true
    }

    private func frozenInputChanged(_ screen: EchoScreen) -> Bool {
        guard let a = anchor else { return true }
        if screen.isScrolledUp || (screen.isAlternate && Self.looksLikePagerOrEditor(screen)) { return true }
        let oldRow = a.row
        let live = Self.locateLiveCursor(screen, preferredRow: oldRow, preferFake: a.wasFakeCursor)
        if !trackPromptRowShift(screen, live: live) { return true }
        guard let cur = anchor else { return true }
        if let live, live.row != cur.row || live.col != cur.col { return true }
        if let orig = cur.origCells.first {
            let cell = screen.cell(row: cur.row, col: cur.col)
            if cell.ch != orig.ch || cell.isMuted != orig.isMuted || cell.isInverse != orig.isInverse {
                return true
            }
        }
        if cur.row != oldRow { onRender(overlayState) }
        return false
    }

    func onOutputApplied() {
        let now = nowMs()
        let screen = readScreen()
        if let screen, screen.isSyncing { return }

        if let screen {
            reconcileSilentProbe(screen, now: now)
        }

        if frozen {
            if let screen, !frozenInputChanged(screen) {
                // Keep the frozen prediction steady across unrelated spinner/clock frames.
                return
            }
            clearPrediction()
            tryReleaseSuspend(screen, now: now)
            return
        }

        guard hasActiveSpan else {
            tryReleaseSuspend(screen, now: now)
            return
        }

        guard let screen, !screen.isScrolledUp, !(screen.isAlternate && Self.looksLikePagerOrEditor(screen)) else {
            clearPrediction()
            suspended = false
            pendingDeletes = 0
            untrackedChars.removeAll()
            suspendSnap = nil
            return
        }

        guard let old = anchor else { return }
        let liveCursor = Self.locateLiveCursor(screen, preferredRow: old.row, preferFake: old.wasFakeCursor)
        if followWrap(screen, live: liveCursor, now: now) { return }
        guard trackPromptRowShift(screen, live: liveCursor), var a = anchor,
              !Self.isRuleLine(screen.rowText(a.row)),
              !Self.isSensitivePrompt(screen, row: a.row, col: a.col) else {
            let hadDeletes = !deletedCells.isEmpty
            let remaining = hadDeletes ? Array(pending.prefix(Self.maxPending)) : []
            clearPrediction()
            if !remaining.isEmpty {
                suspended = true
                pendingDeletes = 0
                untrackedChars = remaining
                suspendSnap = nil
                tryReleaseSuspend(screen, now: now)
            } else {
                suspended = false
                pendingDeletes = 0
                untrackedChars.removeAll()
                suspendSnap = nil
            }
            return
        }

        if !recentlyPopped.isEmpty && waitingForErase(screen, a, liveCursor) {
            if a.row != old.row { onRender(overlayState) }
            return
        }
        if pending.isEmpty && deletedCells.isEmpty {
            clearPrediction()
            return
        }

        if !deletedCells.isEmpty {
            reconcileWithDeletes(screen, liveCursor: liveCursor, now: now, oldRow: old.row)
            return
        }

        // A layout-only frame can move the editor before any input echoes.
        // Repaint surviving predictions even when zero characters confirmed.
        defer {
            if old.row != a.row, let current = anchor, current.col == old.col {
                onRender(overlayState)
            }
        }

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
            if cell.isMuted {
                return Self.cursorPast(liveCursor, row: a.row, col: c)
            }
            if sameAsOrig {
                return Self.cursorPast(liveCursor, row: a.row, col: c) || (orig?.isMuted ?? false)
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

        // Text and the editor's simulated caret can arrive in separate frames.
        if confirmed == pending.count && indent == 0 &&
            (liveCursor?.row != a.row || liveCursor?.col != a.col + confirmed) {
            return
        }
        if confirmed > 0 {
            let sampleSentAt = pending[confirmed - 1].sentAt
            recordEcho(max(0, now - sampleSentAt), now: now)
            lastProgressMs = now
            consecutiveMismatches = 0

            if indent == 0 {
                a.col += confirmed
                a.maxLen = min(Self.maxPending, max(0, a.stopCol - a.col - 1))
                a.placeholderClearCols = max(0, a.placeholderClearCols - confirmed)
                if confirmed <= a.origCells.count {
                    a.origCells.removeFirst(confirmed)
                } else {
                    a.origCells.removeAll()
                }
                if a.placeholderClearCols > 0 {
                    var hasPlaceholder = false
                    let limit = min(screen.cols, a.col + a.placeholderClearCols)
                    if a.col < limit {
                        for c in a.col..<limit {
                            let cell = screen.cell(row: a.row, col: c)
                            if !cell.isBlank && cell.isMuted {
                                hasPlaceholder = true
                                break
                            }
                        }
                    }
                    if !hasPlaceholder { a.placeholderClearCols = 0 }
                }
                let rowText = screen.rowText(a.row)
                a.prefixStart = max(0, a.col - 8)
                a.prefixBeforeCol = Self.slicePrefix(rowText, start: a.prefixStart, end: a.col)
            }
            anchor = a
            pending.removeFirst(confirmed)

            // Refill slots freed by partial acknowledgments so overflow chars stay in order.
            var refilled = false
            if !overflowChars.isEmpty && a.maxLen > pending.count {
                let take = min(overflowChars.count, min(Self.maxPending, a.maxLen) - pending.count)
                if take > 0 {
                    pending.append(contentsOf: overflowChars.prefix(take))
                    overflowChars.removeFirst(take)
                    refilled = true
                }
            }

            if pending.isEmpty {
                let overflow = overflowChars
                clearPrediction()
                if !overflow.isEmpty {
                    suspended = true
                    pendingDeletes = 0
                    untrackedChars = overflow
                    suspendSnap = captureSuspendSnap(screen)
                    tryReleaseSuspend(screen, now: now)
                } else {
                    suspended = false
                    pendingDeletes = 0
                    untrackedChars.removeAll()
                    suspendSnap = nil
                }
            } else {
                rearmWatchdog()
                // Advance the acknowledgment boundary without repainting the local edit.
                if indent > 0 || refilled || a.row != old.row { onRender(overlayState) }
            }
            return
        }

        let headCell = screen.cell(row: a.row, col: a.col)
        let headOrig = a.origCells.first
        let headExpected = pending[0].ch

        if Self.maskChars.contains(headCell.ch) && !Self.maskChars.contains(headExpected) && !headCell.isMuted {
            clearPrediction()
            suspended = false
            untrackedChars.removeAll()
            suspendSnap = nil
            cooldownUntilMs = now + Self.cooldownMs
            consecutiveMismatches = 0
            return
        }

        let headUnchanged = headOrig.map {
            headCell.ch == $0.ch && headCell.isMuted == $0.isMuted && headCell.isInverse == $0.isInverse
        } ?? false

        if headUnchanged {
            // Unrelated redraw (e.g. spinner/timer on another row) — keep overlay steady.
            return
        }

        if recentlyPopped.contains(where: { $0.row == a.row && $0.col == a.col && $0.ch == headCell.ch }) {
            return
        }

        if headCell.ch == " ", let orig = headOrig, (orig.ch == " " || orig.isMuted),
           liveCursor.map({ $0.row == a.row && $0.col >= a.col }) ?? true {
            return
        }

        // Dim/muted inline autosuggestion ahead of cursor: never treat as a mismatch.
        if headCell.isMuted && !Self.cursorPast(liveCursor, row: a.row, col: a.col) {
            return
        }

        // True mismatch: clear cleanly, preserving any trailing in-flight chars
        // in the suspend barrier so subsequent input won't anchor behind them.
        let remainingTail = Array(pending.dropFirst().prefix(Self.maxPending))
        clearPrediction()
        if !remainingTail.isEmpty {
            suspended = true
            pendingDeletes = 0
            untrackedChars = remainingTail
            suspendSnap = captureSuspendSnap(screen)
        } else {
            suspended = false
            pendingDeletes = 0
            untrackedChars.removeAll()
            suspendSnap = nil
        }
        consecutiveMismatches += 1
        if consecutiveMismatches >= 2 {
            cooldownUntilMs = now + Self.cooldownMs
            consecutiveMismatches = 0
        }
    }
}
