import Foundation
import ReflexShared
import SwiftUI

// Reflex KeyDeck Models, Formal Modifier State Machine, Layouts (5-Row Compact Portrait
// + 6-Row Full Clamshell / iPhone Duo), ANSI/Kitty Terminal Encoder, and App Shortcuts.
// Mirrors docs/mobile-nimvo-ux-spec.md Section 3 & frontend/src/keyboard/transitions.ts.

// MARK: - Modifier State Machine

public enum ModifierMode: String, Codable, Equatable, Sendable {
    case off
    case oneShot
    case locked

    public var isActive: Bool { self != .off }
}

public enum ModifierKind: String, CaseIterable, Codable, Hashable, Sendable {
    case shift
    case control
    case option
    case command
    case function
    case capsLock

    public var symbol: String {
        switch self {
        case .shift: return "⇧"
        case .control: return "^"
        case .option: return "⌥"
        case .command: return "⌘"
        case .function: return "fn"
        case .capsLock: return "⇪"
        }
    }

    public var wordLabel: String {
        switch self {
        case .shift: return "shift"
        case .control: return "control"
        case .option: return "option"
        case .command: return "command"
        case .function: return "fn"
        case .capsLock: return "caps lock"
        }
    }

    public var domCode: String {
        switch self {
        case .shift: return "ShiftLeft"
        case .control: return "ControlLeft"
        case .option: return "AltLeft"
        case .command: return "MetaLeft"
        case .function: return "Fn"
        case .capsLock: return "CapsLock"
        }
    }
}

/// Formal transition law matching `frontend/src/keyboard/transitions.ts`.
public struct ModifierState: Equatable, Sendable {
    public var modes: [ModifierKind: ModifierMode] = [:]

    public init(modes: [ModifierKind: ModifierMode] = [:]) {
        self.modes = modes
    }

    public func mode(for kind: ModifierKind) -> ModifierMode {
        modes[kind] ?? .off
    }

    public func isActive(_ kind: ModifierKind) -> Bool {
        mode(for: kind).isActive
    }

    public var isShifted: Bool {
        isActive(.shift) || isActive(.capsLock)
    }

    public var hasCommandOrControlOrOption: Bool {
        isActive(.command) || isActive(.control) || isActive(.option)
    }

    public mutating func tap(_ kind: ModifierKind) {
        let cur = mode(for: kind)
        switch kind {
        case .shift:
            // shiftTap: off -> oneShot -> off, locked -> off
            switch cur {
            case .off: modes[.shift] = .oneShot
            case .oneShot, .locked: modes[.shift] = .off
            }
        case .capsLock:
            modes[.capsLock] = cur == .locked ? .off : .locked
        case .control, .option, .command, .function:
            // tap: off -> oneShot -> locked -> off
            switch cur {
            case .off: modes[kind] = .oneShot
            case .oneShot: modes[kind] = .locked
            case .locked: modes[kind] = .off
            }
        }
    }

    public mutating func holdShift() {
        modes[.shift] = .locked
    }

    public mutating func consumeOneShots() {
        for kind in ModifierKind.allCases where kind != .capsLock {
            if modes[kind] == .oneShot {
                modes[kind] = .off
            }
        }
    }

    public mutating func resetAll() {
        modes.removeAll()
    }
}

// MARK: - KeyDeck Modes & Events

public enum KeyDeckMode: String, Codable, Equatable, Sendable {
    /// Emits discrete hardware keydown/keyup events for remote macOS / voxl streams.
    case desktop
    /// Emits ANSI / xterm / Kitty CSI-u byte sequences for SwiftTerm terminal panes.
    case terminal
}

public enum KeyDeckLayoutStyle: String, Codable, Equatable, Sendable {
    case compactPortrait
    case fullClamshell
}

public enum KeyDeckLayer: Equatable, Sendable {
    case primary
    case symbolsAndFn
}

public struct DesktopKeyModifiers: Equatable, Sendable {
    public var meta: Bool
    public var ctrl: Bool
    public var alt: Bool
    public var shift: Bool
    public var fn: Bool
    public var isRepeat: Bool

    public init(meta: Bool = false, ctrl: Bool = false, alt: Bool = false, shift: Bool = false, fn: Bool = false, isRepeat: Bool = false) {
        self.meta = meta
        self.ctrl = ctrl
        self.alt = alt
        self.shift = shift
        self.fn = fn
        self.isRepeat = isRepeat
    }
}

public enum KeyDeckOutputEvent: Equatable, Sendable {
    case desktopKey(type: String, key: String, code: String, mods: DesktopKeyModifiers)
    case desktopMedia(action: String)
    case terminalBytes(String)
    case commitDictationText(String, pressReturn: Bool)
    case dismissKeyboard
    case switchToTrackpad
}

// MARK: - Keycap Schema

public enum FlickDirection: String, CaseIterable, Hashable, Sendable {
    case nw, ne, sw, se, up, down, left, right
}

public struct KeyCapSpec: Identifiable, Equatable, Sendable {
    public enum Role: Equatable, Sendable {
        case alpha(lower: String, upper: String, code: String)
        case dual(primary: String, shifted: String, code: String)
        case modifier(ModifierKind, compactLabel: String? = nil)
        case space(label: String)
        case special(key: String, code: String, label: String, symbol: String? = nil)
        case media(symbol: String, fnLabel: String, mediaAction: String, fnKey: String)
        case layerToggle(label: String)
        case arrowCluster
    }

    public let id: String
    public let role: Role
    public let weight: CGFloat
    public let isModifierStyle: Bool
    public let flicks: [FlickDirection: String]

    public init(
        id: String,
        role: Role,
        weight: CGFloat = 1.0,
        isModifierStyle: Bool = false,
        flicks: [FlickDirection: String] = [:]
    ) {
        self.id = id
        self.role = role
        self.weight = weight
        self.isModifierStyle = isModifierStyle
        self.flicks = flicks
    }
}

public struct KeyRowSpec: Identifiable, Equatable, Sendable {
    public let id: String
    public let heightFactor: CGFloat
    public let keys: [KeyCapSpec]

    public init(id: String, heightFactor: CGFloat = 1.0, keys: [KeyCapSpec]) {
        self.id = id
        self.heightFactor = heightFactor
        self.keys = keys
    }
}

// MARK: - Declarative Layouts (Section 3.2 & 3.3)

public enum KeyDeckLayouts {
    /// Layout A — Compact Portrait 5-Row Mac Layout (Primary Layer)
    public static let compactPortraitPrimary: [KeyRowSpec] = [
        KeyRowSpec(id: "p-row1", keys: [
            KeyCapSpec(id: "p-grave", role: .dual(primary: "`", shifted: "~", code: "Backquote")),
            KeyCapSpec(id: "p-1", role: .dual(primary: "1", shifted: "!", code: "Digit1")),
            KeyCapSpec(id: "p-2", role: .dual(primary: "2", shifted: "@", code: "Digit2")),
            KeyCapSpec(id: "p-3", role: .dual(primary: "3", shifted: "#", code: "Digit3")),
            KeyCapSpec(id: "p-4", role: .dual(primary: "4", shifted: "$", code: "Digit4")),
            KeyCapSpec(id: "p-5", role: .dual(primary: "5", shifted: "%", code: "Digit5")),
            KeyCapSpec(id: "p-6", role: .dual(primary: "6", shifted: "^", code: "Digit6")),
            KeyCapSpec(id: "p-7", role: .dual(primary: "7", shifted: "&", code: "Digit7")),
            KeyCapSpec(id: "p-8", role: .dual(primary: "8", shifted: "*", code: "Digit8")),
            KeyCapSpec(id: "p-9", role: .dual(primary: "9", shifted: "(", code: "Digit9"), flicks: [.se: "-", .nw: "_"]),
            KeyCapSpec(id: "p-0", role: .dual(primary: "0", shifted: ")", code: "Digit0"), flicks: [.se: "=", .nw: "+"]),
        ]),
        KeyRowSpec(id: "p-row2", keys: [
            KeyCapSpec(id: "p-tab", role: .special(key: "Tab", code: "Tab", label: "⇥"), isModifierStyle: true),
            alpha("p-q", "q", flicks: [.nw: "⎋"]),
            alpha("p-w", "w"),
            alpha("p-e", "e"),
            alpha("p-r", "r"),
            alpha("p-t", "t"),
            alpha("p-y", "y"),
            alpha("p-u", "u"),
            alpha("p-i", "i"),
            alpha("p-o", "o", flicks: [.sw: "[", .se: "]", .nw: "{", .ne: "}"]),
            alpha("p-p", "p", flicks: [.se: "\\", .ne: "|"]),
        ]),
        KeyRowSpec(id: "p-row3", keys: [
            KeyCapSpec(id: "p-caps", role: .modifier(.capsLock, compactLabel: "⇪"), weight: 1.35, isModifierStyle: true),
            alpha("p-a", "a"),
            alpha("p-s", "s"),
            alpha("p-d", "d"),
            alpha("p-f", "f"),
            alpha("p-g", "g"),
            alpha("p-h", "h"),
            alpha("p-j", "j"),
            alpha("p-k", "k", flicks: [.se: ";", .ne: ":"]),
            alpha("p-l", "l", weight: 1.15, flicks: [.se: "'", .ne: "\""]),
        ]),
        KeyRowSpec(id: "p-row4", keys: [
            KeyCapSpec(id: "p-shift", role: .modifier(.shift, compactLabel: "⇧"), weight: 1.35, isModifierStyle: true),
            alpha("p-z", "z"),
            alpha("p-x", "x"),
            alpha("p-c", "c"),
            alpha("p-v", "v"),
            alpha("p-b", "b"),
            alpha("p-n", "n", flicks: [.sw: ",", .nw: "<"]),
            alpha("p-m", "m", flicks: [.sw: ".", .nw: ">", .se: "/", .ne: "?"]),
            KeyCapSpec(id: "p-del", role: .special(key: "Backspace", code: "Backspace", label: "⌫", symbol: "delete.left"), weight: 1.75, isModifierStyle: true),
        ]),
        KeyRowSpec(id: "p-row5", heightFactor: 1.05, keys: [
            KeyCapSpec(id: "p-esc", role: .special(key: "Escape", code: "Escape", label: "esc"), weight: 1.05, isModifierStyle: true, flicks: [.ne: "123"]),
            KeyCapSpec(id: "p-ctrl", role: .modifier(.control, compactLabel: "^"), weight: 1.0, isModifierStyle: true, flicks: [.ne: "fn"]),
            KeyCapSpec(id: "p-opt", role: .modifier(.option, compactLabel: "⌥"), weight: 1.0, isModifierStyle: true, flicks: [.ne: "#+="]),
            KeyCapSpec(id: "p-cmd", role: .modifier(.command, compactLabel: "⌘"), weight: 1.1, isModifierStyle: true),
            KeyCapSpec(id: "p-space", role: .space(label: "space"), weight: 3.45),
            KeyCapSpec(id: "p-ret", role: .special(key: "Enter", code: "Enter", label: "return"), weight: 1.80, isModifierStyle: true, flicks: [.se: "⌄"]),
        ]),
    ]

    /// Layout A — Layer 2 (Symbols, F1-F12 & Navigation Arrows)
    public static let compactPortraitSymbols: [KeyRowSpec] = [
        KeyRowSpec(id: "s-row1", keys: [
            sym("s-bt", "`", "Backquote"),
            sym("s-min", "-", "Minus"),
            sym("s-eq", "=", "Equal"),
            sym("s-lb", "[", "BracketLeft"),
            sym("s-rb", "]", "BracketRight"),
            sym("s-bs", "\\", "Backslash"),
            sym("s-sc", ";", "Semicolon"),
            sym("s-sq", "'", "Quote"),
            sym("s-cm", ",", "Comma"),
            sym("s-pd", ".", "Period"),
            sym("s-sl", "/", "Slash"),
        ]),
        KeyRowSpec(id: "s-row2", keys: [
            sym("s-til", "~", "Backquote"),
            sym("s-und", "_", "Minus"),
            sym("s-pls", "+", "Equal"),
            sym("s-lcb", "{", "BracketLeft"),
            sym("s-rcb", "}", "BracketRight"),
            sym("s-pip", "|", "Backslash"),
            sym("s-col", ":", "Semicolon"),
            sym("s-dq", "\"", "Quote"),
            sym("s-lt", "<", "Comma"),
            sym("s-gt", ">", "Period"),
            sym("s-q", "?", "Slash"),
        ]),
        KeyRowSpec(id: "s-row3", keys: (1...10).map { n in
            KeyCapSpec(id: "s-f\(n)", role: .special(key: "F\(n)", code: "F\(n)", label: "F\(n)"), isModifierStyle: true)
        }),
        KeyRowSpec(id: "s-row4", keys: [
            KeyCapSpec(id: "s-f11", role: .special(key: "F11", code: "F11", label: "F11"), isModifierStyle: true),
            KeyCapSpec(id: "s-f12", role: .special(key: "F12", code: "F12", label: "F12"), isModifierStyle: true),
            KeyCapSpec(id: "s-home", role: .special(key: "Home", code: "Home", label: "↖"), isModifierStyle: true),
            KeyCapSpec(id: "s-pgup", role: .special(key: "PageUp", code: "PageUp", label: "⇞"), isModifierStyle: true),
            KeyCapSpec(id: "s-pgdn", role: .special(key: "PageDown", code: "PageDown", label: "⇟"), isModifierStyle: true),
            KeyCapSpec(id: "s-end", role: .special(key: "End", code: "End", label: "↘"), isModifierStyle: true),
            KeyCapSpec(id: "s-left", role: .special(key: "ArrowLeft", code: "ArrowLeft", label: "←"), isModifierStyle: true),
            KeyCapSpec(id: "s-up", role: .special(key: "ArrowUp", code: "ArrowUp", label: "↑"), isModifierStyle: true),
            KeyCapSpec(id: "s-down", role: .special(key: "ArrowDown", code: "ArrowDown", label: "↓"), isModifierStyle: true),
            KeyCapSpec(id: "s-right", role: .special(key: "ArrowRight", code: "ArrowRight", label: "→"), isModifierStyle: true),
            KeyCapSpec(id: "s-fdel", role: .special(key: "Delete", code: "Delete", label: "⌦"), isModifierStyle: true),
        ]),
        KeyRowSpec(id: "s-row5", heightFactor: 1.05, keys: [
            KeyCapSpec(id: "s-abc", role: .layerToggle(label: "ABC"), weight: 1.3, isModifierStyle: true),
            KeyCapSpec(id: "s-ctrl", role: .modifier(.control, compactLabel: "^"), weight: 1.0, isModifierStyle: true),
            KeyCapSpec(id: "s-opt", role: .modifier(.option, compactLabel: "⌥"), weight: 1.0, isModifierStyle: true),
            KeyCapSpec(id: "s-cmd", role: .modifier(.command, compactLabel: "⌘"), weight: 1.05, isModifierStyle: true),
            KeyCapSpec(id: "s-space", role: .space(label: "space"), weight: 3.2),
            KeyCapSpec(id: "s-ret", role: .special(key: "Enter", code: "Enter", label: "return"), weight: 1.8, isModifierStyle: true),
        ]),
    ]

    /// Layout B — Full 6-Row Clamshell / iPhone Duo Mac Layout (Section 3.3)
    public static let fullClamshell: [KeyRowSpec] = [
        // Row 0 — 0.68x height Mac Media / Function Strip (13 keys)
        KeyRowSpec(id: "c-row0", heightFactor: 0.68, keys: [
            KeyCapSpec(id: "c-esc", role: .special(key: "Escape", code: "Escape", label: "esc"), weight: 1.15, isModifierStyle: true),
            media("c-f1", "sun.min", "F1", "brightness-down"),
            media("c-f2", "sun.max", "F2", "brightness-up"),
            media("c-f3", "rectangle.3.group", "F3", "mission-control"),
            media("c-f4", "magnifyingglass", "F4", "spotlight"),
            media("c-f5", "mic", "F5", "dictation"),
            media("c-f6", "moon", "F6", "dnd"),
            media("c-f7", "backward.fill", "F7", "media-prev"),
            media("c-f8", "playpause.fill", "F8", "media-play"),
            media("c-f9", "forward.fill", "F9", "media-next"),
            media("c-f10", "speaker.slash.fill", "F10", "volume-mute"),
            media("c-f11", "speaker.wave.1.fill", "F11", "volume-down"),
            media("c-f12", "speaker.wave.3.fill", "F12", "volume-up"),
        ]),
        // Row 1 — Dual-Legend Number Row (14 keys)
        KeyRowSpec(id: "c-row1", keys: [
            KeyCapSpec(id: "c-grave", role: .dual(primary: "`", shifted: "~", code: "Backquote")),
            KeyCapSpec(id: "c-1", role: .dual(primary: "1", shifted: "!", code: "Digit1")),
            KeyCapSpec(id: "c-2", role: .dual(primary: "2", shifted: "@", code: "Digit2")),
            KeyCapSpec(id: "c-3", role: .dual(primary: "3", shifted: "#", code: "Digit3")),
            KeyCapSpec(id: "c-4", role: .dual(primary: "4", shifted: "$", code: "Digit4")),
            KeyCapSpec(id: "c-5", role: .dual(primary: "5", shifted: "%", code: "Digit5")),
            KeyCapSpec(id: "c-6", role: .dual(primary: "6", shifted: "^", code: "Digit6")),
            KeyCapSpec(id: "c-7", role: .dual(primary: "7", shifted: "&", code: "Digit7")),
            KeyCapSpec(id: "c-8", role: .dual(primary: "8", shifted: "*", code: "Digit8")),
            KeyCapSpec(id: "c-9", role: .dual(primary: "9", shifted: "(", code: "Digit9")),
            KeyCapSpec(id: "c-0", role: .dual(primary: "0", shifted: ")", code: "Digit0")),
            KeyCapSpec(id: "c-min", role: .dual(primary: "-", shifted: "_", code: "Minus")),
            KeyCapSpec(id: "c-eq", role: .dual(primary: "=", shifted: "+", code: "Equal")),
            KeyCapSpec(id: "c-del", role: .special(key: "Backspace", code: "Backspace", label: "delete"), weight: 1.65, isModifierStyle: true),
        ]),
        // Row 2 — QWERTY Row (14 keys)
        KeyRowSpec(id: "c-row2", keys: [
            KeyCapSpec(id: "c-tab", role: .special(key: "Tab", code: "Tab", label: "tab"), weight: 1.45, isModifierStyle: true),
            alpha("c-q", "q"), alpha("c-w", "w"), alpha("c-e", "e"), alpha("c-r", "r"), alpha("c-t", "t"),
            alpha("c-y", "y"), alpha("c-u", "u"), alpha("c-i", "i"), alpha("c-o", "o"), alpha("c-p", "p"),
            KeyCapSpec(id: "c-lb", role: .dual(primary: "[", shifted: "{", code: "BracketLeft")),
            KeyCapSpec(id: "c-rb", role: .dual(primary: "]", shifted: "}", code: "BracketRight")),
            KeyCapSpec(id: "c-bs", role: .dual(primary: "\\", shifted: "|", code: "Backslash"), weight: 1.15),
        ]),
        // Row 3 — Home Row (13 keys)
        KeyRowSpec(id: "c-row3", keys: [
            KeyCapSpec(id: "c-caps", role: .modifier(.capsLock, compactLabel: "caps lock"), weight: 1.70, isModifierStyle: true),
            alpha("c-a", "a"), alpha("c-s", "s"), alpha("c-d", "d"), alpha("c-f", "f"), alpha("c-g", "g"),
            alpha("c-h", "h"), alpha("c-j", "j"), alpha("c-k", "k"), alpha("c-l", "l"),
            KeyCapSpec(id: "c-sc", role: .dual(primary: ";", shifted: ":", code: "Semicolon")),
            KeyCapSpec(id: "c-sq", role: .dual(primary: "'", shifted: "\"", code: "Quote")),
            KeyCapSpec(id: "c-ret", role: .special(key: "Enter", code: "Enter", label: "return"), weight: 1.80, isModifierStyle: true),
        ]),
        // Row 4 — Bottom Alpha Row (12 keys)
        KeyRowSpec(id: "c-row4", keys: [
            KeyCapSpec(id: "c-lshift", role: .modifier(.shift, compactLabel: "⇧"), weight: 2.15, isModifierStyle: true),
            alpha("c-z", "z"), alpha("c-x", "x"), alpha("c-c", "c"), alpha("c-v", "v"),
            alpha("c-b", "b"), alpha("c-n", "n"), alpha("c-m", "m"),
            KeyCapSpec(id: "c-cm", role: .dual(primary: ",", shifted: "<", code: "Comma")),
            KeyCapSpec(id: "c-pd", role: .dual(primary: ".", shifted: ">", code: "Period")),
            KeyCapSpec(id: "c-sl", role: .dual(primary: "/", shifted: "?", code: "Slash")),
            KeyCapSpec(id: "c-rshift", role: .modifier(.shift, compactLabel: "⇧"), weight: 2.15, isModifierStyle: true),
        ]),
        // Row 5 — Modifiers, Space & Inverted-T Arrow Cluster
        KeyRowSpec(id: "c-row5", heightFactor: 1.05, keys: [
            KeyCapSpec(id: "c-fn", role: .modifier(.function, compactLabel: "🌐"), weight: 1.0, isModifierStyle: true),
            KeyCapSpec(id: "c-ctrl", role: .modifier(.control, compactLabel: "^"), weight: 1.0, isModifierStyle: true),
            KeyCapSpec(id: "c-lopt", role: .modifier(.option, compactLabel: "⌥"), weight: 1.0, isModifierStyle: true),
            KeyCapSpec(id: "c-lcmd", role: .modifier(.command, compactLabel: "⌘"), weight: 1.25, isModifierStyle: true),
            KeyCapSpec(id: "c-space", role: .space(label: ""), weight: 5.0),
            KeyCapSpec(id: "c-rcmd", role: .modifier(.command, compactLabel: "⌘"), weight: 1.25, isModifierStyle: true),
            KeyCapSpec(id: "c-ropt", role: .modifier(.option, compactLabel: "⌥"), weight: 1.0, isModifierStyle: true),
            KeyCapSpec(id: "c-arrows", role: .arrowCluster, weight: 3.0, isModifierStyle: true),
        ]),
    ]

    private static func alpha(_ id: String, _ ch: String, weight: CGFloat = 1.0, flicks: [FlickDirection: String] = [:]) -> KeyCapSpec {
        KeyCapSpec(
            id: id,
            role: .alpha(lower: ch.lowercased(), upper: ch.uppercased(), code: "Key\(ch.uppercased())"),
            weight: weight,
            flicks: flicks
        )
    }

    private static func sym(_ id: String, _ ch: String, _ code: String) -> KeyCapSpec {
        KeyCapSpec(id: id, role: .dual(primary: ch, shifted: ch, code: code))
    }

    private static func media(_ id: String, _ symbol: String, _ fnLabel: String, _ action: String) -> KeyCapSpec {
        KeyCapSpec(id: id, role: .media(symbol: symbol, fnLabel: fnLabel, mediaAction: action, fnKey: fnLabel), weight: 1.0, isModifierStyle: true)
    }
}

// MARK: - ANSI / Kitty Terminal Encoder

public enum TerminalKeyEncoder {
    /// Converts a key press + modifier state into UTF-8/ANSI/Kitty bytes for SwiftTerm.
    public static func encode(key: String, mods: ModifierState, kittyProtocol: Bool = false) -> String {
        let ctrl = mods.isActive(.control)
        let alt = mods.isActive(.option)
        let shift = mods.isShifted
        let cmd = mods.isActive(.command)
        let fn = mods.isActive(.function)

        let m = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0) + (cmd ? 8 : 0)
        func navigation(_ letter: String) -> String {
            m == 1 ? "\u{1B}[\(letter)" : "\u{1B}[1;\(m)\(letter)"
        }
        func numbered(_ n: Int) -> String {
            m == 1 ? "\u{1B}[\(n)~" : "\u{1B}[\(n);\(m)~"
        }
        if cmd && key == "Backspace" { return "\u{15}" }
        if !fn && m == 9 {
            if key == "ArrowLeft" || key == "ArrowUp" { return "\u{01}" }
            if key == "ArrowRight" || key == "ArrowDown" { return "\u{05}" }
        }
        if !fn && (m == 3 || m == 5) {
            if key == "ArrowLeft" { return "\u{1B}b" }
            if key == "ArrowRight" { return "\u{1B}f" }
        }
        if key.first == "F", let n = Int(key.dropFirst()), (1...19).contains(n) {
            if n <= 4 {
                let letter = ["P", "Q", "R", "S"][n - 1]
                return m == 1 ? "\u{1B}O\(letter)" : navigation(letter)
            }
            return numbered([15,17,18,19,20,21,23,24,25,26,28,29,31,32,33][n - 5])
        }

        // Special keys
        switch key {
        case "Enter":
            if kittyProtocol && (shift || ctrl || alt) {
                let bitmask = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0)
                return "\u{1B}[13;\(bitmask)u"
            }
            if shift { return "\u{1B}[13;2u" } // Shift+Enter newline in Claude/Codex
            return "\r"
        case "Tab":
            return shift ? "\u{1B}[Z" : "\t"
        case "Backspace":
            return alt ? "\u{1B}\u{7F}" : "\u{7F}"
        case "Delete":
            return numbered(3)
        case "Escape":
            return "\u{1B}"
        case "ArrowUp": return fn ? numbered(5) : navigation("A")
        case "ArrowDown": return fn ? numbered(6) : navigation("B")
        case "ArrowRight": return fn ? navigation("F") : navigation("C")
        case "ArrowLeft": return fn ? navigation("H") : navigation("D")
        case "Home": return navigation("H")
        case "End": return navigation("F")
        case "PageUp": return numbered(5)
        case "PageDown": return numbered(6)
        default:
            break
        }

        // Single ASCII character
        guard let scalar = key.unicodeScalars.first, key.count == 1 else {
            return key
        }
        var out = key
        if ctrl {
            let upper = key.uppercased()
            if let u = upper.unicodeScalars.first, u.value >= 64 && u.value <= 95 {
                out = String(UnicodeScalar(u.value - 64)!)
            }
        } else if shift && scalar.properties.isAlphabetic {
            out = key.uppercased()
        }
        if alt {
            out = "\u{1B}" + out
        }
        return out
    }


}

// MARK: - App-Context & Custom Multi-Step Shortcuts

public struct ShortcutStep: Codable, Equatable, Hashable, Identifiable, Sendable {
    public var id = UUID()
    public var modifiers: [ModifierKind]
    public var key: String
    public var code: String
    public var displayKey: String

    public init(id: UUID = UUID(), modifiers: [ModifierKind] = [], key: String, code: String, displayKey: String? = nil) {
        self.id = id
        self.modifiers = modifiers
        self.key = key
        self.code = code
        self.displayKey = displayKey ?? key
    }

    public var formattedChord: String {
        let modOrder: [ModifierKind] = [.function, .control, .option, .shift, .command]
        let prefix = modOrder.filter { modifiers.contains($0) }.map(\.symbol).joined()
        return prefix + displayKey
    }
}

public struct CustomShortcut: Codable, Equatable, Hashable, Identifiable, Sendable {
    public var id: String
    public var label: String
    public var steps: [ShortcutStep]
    /// Optional raw terminal text to send instead of keystrokes (e.g. "/clear\r").
    public var terminalText: String?

    public init(id: String = UUID().uuidString, label: String = "", steps: [ShortcutStep], terminalText: String? = nil) {
        self.id = id
        self.label = label
        self.steps = steps
        self.terminalText = terminalText
    }

    public var displayLabel: String {
        if !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return label
        }
        return steps.map(\.formattedChord).joined(separator: " ")
    }
}

public enum KeyDeckHeightScale: String, CaseIterable, Identifiable, Codable, Sendable {
    case compact = "compact"
    case normal = "normal"
    case tall = "tall"

    public var id: String { rawValue }

    public var shortLabel: String {
        switch self {
        case .compact: return "S"
        case .normal: return "M"
        case .tall: return "L"
        }
    }

    public var heightMultiplier: CGFloat {
        switch self {
        case .compact: return 0.88
        case .normal: return 1.0
        case .tall: return 1.14
        }
    }
}

/// Canonical top-strip working shortcuts matching `frontend/src/keyboard/keydeck-layouts.ts`
/// (`CLAMSHELL_TERMINAL_ACTIONS` and `CLAMSHELL_DESKTOP_ACTIONS`). Zero fake app dock icons.
public enum KeyDeckShortcutPresets {
    public static let terminal: [CustomShortcut] = [
        CustomShortcut(id: "term-esc", label: "Esc", steps: [ShortcutStep(modifiers: [], key: "Escape", code: "Escape", displayKey: "Esc")]),
        CustomShortcut(id: "term-shift-left", label: "⇧←", steps: [ShortcutStep(modifiers: [.shift], key: "ArrowLeft", code: "ArrowLeft", displayKey: "←")]),
        CustomShortcut(id: "term-shift-tab", label: "⇧Tab", steps: [ShortcutStep(modifiers: [.shift], key: "Tab", code: "Tab", displayKey: "Tab")]),
        CustomShortcut(id: "term-ctrl-c", label: "⌃C", steps: [ShortcutStep(modifiers: [.control], key: "c", code: "KeyC", displayKey: "C")]),
        CustomShortcut(id: "term-ctrl-d", label: "⌃D", steps: [ShortcutStep(modifiers: [.control], key: "d", code: "KeyD", displayKey: "D")]),
        CustomShortcut(id: "term-clear", label: "/clear", steps: [], terminalText: "/clear\r"),
        CustomShortcut(id: "term-git-status", label: "git status", steps: [], terminalText: "git status\r"),
    ]

    public static let desktop: [CustomShortcut] = [
        CustomShortcut(id: "desk-spotlight", label: "⌘Space", steps: [ShortcutStep(modifiers: [.command], key: " ", code: "Space", displayKey: "␣")]),
        CustomShortcut(id: "desk-switch-app", label: "⌘Tab", steps: [ShortcutStep(modifiers: [.command], key: "Tab", code: "Tab", displayKey: "Tab")]),
        CustomShortcut(id: "desk-copy", label: "⌘C", steps: [ShortcutStep(modifiers: [.command], key: "c", code: "KeyC", displayKey: "C")]),
        CustomShortcut(id: "desk-paste", label: "⌘V", steps: [ShortcutStep(modifiers: [.command], key: "v", code: "KeyV", displayKey: "V")]),
        CustomShortcut(id: "desk-undo", label: "⌘Z", steps: [ShortcutStep(modifiers: [.command], key: "z", code: "KeyZ", displayKey: "Z")]),
        CustomShortcut(id: "desk-mission", label: "⌃↑", steps: [ShortcutStep(modifiers: [.control], key: "ArrowUp", code: "ArrowUp", displayKey: "↑")]),
    ]

    public static func actions(for mode: KeyDeckMode) -> [CustomShortcut] {
        mode == .terminal ? terminal : desktop
    }
}

public struct FrontmostAppContext: Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var badgeText: String
    public var symbol: String
    public var accentHex: UInt32
    public var shortcuts: [CustomShortcut]

    public init(id: String, name: String, badgeText: String, symbol: String, accentHex: UInt32, shortcuts: [CustomShortcut]) {
        self.id = id
        self.name = name
        self.badgeText = badgeText
        self.symbol = symbol
        self.accentHex = accentHex
        self.shortcuts = shortcuts
    }

    public static let ghostty = FrontmostAppContext(
        id: "com.mitchellh.ghostty",
        name: "macOS",
        badgeText: ">_",
        symbol: "terminal.fill",
        accentHex: 0x3B82F6,
        shortcuts: KeyDeckShortcutPresets.desktop
    )

    public static let claudeTerminal = FrontmostAppContext(
        id: "reflex.terminal",
        name: "Terminal",
        badgeText: ">_",
        symbol: "terminal.fill",
        accentHex: 0x3B82F6,
        shortcuts: KeyDeckShortcutPresets.terminal
    )
}

// MARK: - KeyDeck Observable State

@MainActor
public final class KeyDeckState: ObservableObject {
    @Published public var modifiers = ModifierState()
    @Published public var layer: KeyDeckLayer = .primary
    @Published public var heightScale: KeyDeckHeightScale = {
        let raw = UserDefaults.standard.string(forKey: "reflex.kbdScale") ?? KeyDeckHeightScale.normal.rawValue
        return KeyDeckHeightScale(rawValue: raw) ?? .normal
    }() {
        didSet { UserDefaults.standard.set(heightScale.rawValue, forKey: "reflex.kbdScale") }
    }
    @Published public var showKeyCallout: Bool = {
        UserDefaults.standard.object(forKey: "reflex.preview") as? Bool ?? true
    }() {
        didSet { UserDefaults.standard.set(showKeyCallout, forKey: "reflex.preview") }
    }
    @Published public var hapticsEnabled: Bool = {
        UserDefaults.standard.object(forKey: "reflex.haptics") as? Bool ?? true
    }() {
        didSet {
            MeniscusHaptics.shared.isEnabled = hapticsEnabled
        }
    }
    @Published public var keyRepeatEnabled: Bool = {
        UserDefaults.standard.object(forKey: "reflex.repeat") as? Bool ?? true
    }() {
        didSet { UserDefaults.standard.set(keyRepeatEnabled, forKey: "reflex.repeat") }
    }
    @Published public var showCornerFlicks: Bool = {
        UserDefaults.standard.object(forKey: "reflex.flicks") as? Bool ?? true
    }() {
        didSet { UserDefaults.standard.set(showCornerFlicks, forKey: "reflex.flicks") }
    }
    @Published public var hardwareUppercaseClamshell: Bool = true
    @Published public var frontmostApp: FrontmostAppContext = .ghostty
    @Published public var userShortcuts: [CustomShortcut] = {
        if let data = UserDefaults.standard.data(forKey: "reflex.userShortcuts"),
           let decoded = try? JSONDecoder().decode([CustomShortcut].self, from: data) {
            return decoded
        }
        return []
    }() {
        didSet {
            if let data = try? JSONEncoder().encode(userShortcuts) {
                UserDefaults.standard.set(data, forKey: "reflex.userShortcuts")
            }
        }
    }
    @Published public var showShortcutDrawer = false
    @Published public var showShortcutBuilder = false
    @Published public var activeKeyID: String? = nil
    @Published public var heldCallout: (id: String, label: String)? = nil

    public init() {
        MeniscusHaptics.shared.isEnabled = hapticsEnabled
    }

    public func toggleLayer() {
        MeniscusHaptics.shared.modifierToggle()
        layer = layer == .primary ? .symbolsAndFn : .primary
    }

    public func addShortcut(_ shortcut: CustomShortcut) {
        userShortcuts.append(shortcut)
    }

    public func removeShortcut(id: String) {
        userShortcuts.removeAll { $0.id == id }
    }

    public func moveShortcut(from offsets: IndexSet, to destination: Int) {
        userShortcuts.move(fromOffsets: offsets, toOffset: destination)
    }

    public func emitKey(
        key: String,
        code: String,
        mode: KeyDeckMode,
        handler: (KeyDeckOutputEvent) -> Void
    ) {
        switch mode {
        case .desktop:
            let m = DesktopKeyModifiers(
                meta: modifiers.isActive(.command),
                ctrl: modifiers.isActive(.control),
                alt: modifiers.isActive(.option),
                shift: modifiers.isShifted,
                fn: modifiers.isActive(.function),
                isRepeat: false
            )
            handler(.desktopKey(type: "keydown", key: key, code: code, mods: m))
            handler(.desktopKey(type: "keyup", key: key, code: code, mods: m))
        case .terminal:
            let bytes = TerminalKeyEncoder.encode(key: key, mods: modifiers, kittyProtocol: true)
            handler(.terminalBytes(bytes))
        }
        modifiers.consumeOneShots()
    }

    public func runShortcut(_ shortcut: CustomShortcut, mode: KeyDeckMode, handler: (KeyDeckOutputEvent) -> Void) {
        MeniscusHaptics.shared.modifierToggle()
        if mode == .terminal, let text = shortcut.terminalText {
            handler(.terminalBytes(text))
            return
        }
        for step in shortcut.steps {
            switch mode {
            case .desktop:
                let m = DesktopKeyModifiers(
                    meta: step.modifiers.contains(.command),
                    ctrl: step.modifiers.contains(.control),
                    alt: step.modifiers.contains(.option),
                    shift: step.modifiers.contains(.shift),
                    fn: step.modifiers.contains(.function)
                )
                handler(.desktopKey(type: "keydown", key: step.key, code: step.code, mods: m))
                handler(.desktopKey(type: "keyup", key: step.key, code: step.code, mods: m))
            case .terminal:
                var temp = ModifierState()
                for mod in step.modifiers { temp.modes[mod] = .oneShot }
                let bytes = TerminalKeyEncoder.encode(key: step.key, mods: temp, kittyProtocol: true)
                handler(.terminalBytes(bytes))
            }
        }
    }
}
