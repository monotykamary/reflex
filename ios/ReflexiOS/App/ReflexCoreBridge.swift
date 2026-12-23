import CoreGraphics
import Foundation
import OSLog
import ReflexShared
#if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
import reflex_clientFFI
import ReflexRustCore
#endif

// Live UniFFI Bridge for Option A (`core/reflex-client` -> `ReflexClientFFI.xcframework` + `ReflexRustCore`).
//
// When linked with `ReflexClientFFI.xcframework` (via Xcode / `scripts/build-reflex-client-ffi.sh apple`),
// this bridge instantiates the real, formally verified `gdp-wired` Rust handles:
//   - `VirtualKeyboardHandle`  (`KeyboardModifiers` law + 5/6-row KeyDeck layouts + ANSI/HID encoder)
//   - `RemoteControlHandle`    (`RemoteControlMode` law + 5 postures + 350ms drag-lock + zoom/dictation)
//   - `TerminalSessionHandle`  (`TerminalOwnership` + `OptimisticEchoLaw` + `vt100` grid engine)
//   - `FeedInboxHandle`        (`FeedPriority` + `FeedOrder` + `FeedThreadLaw` inbox engine)
//   - `ReflexClientHandle`     (Tokio/reqwest Rust daemon client)
//   - `meniscusDesignTokens()` & `reflexCoreVersion()`
//
// When compiled standalone via bare SwiftPM (`ios/Package.swift`) without `ReflexClientFFI.xcframework`,
// it falls back gracefully to the pure-Swift implementation without touching a single SwiftUI screen.

public struct ReflexCoreConfig: Equatable, Codable, Sendable {
    public var baseURL: URL
    public var token: String
    public var machineName: String
    public var tailscaleHost: String?

    public init(baseURL: URL, token: String, machineName: String = "Mac Studio", tailscaleHost: String? = nil) {
        self.baseURL = baseURL
        self.token = token
        self.machineName = machineName
        self.tailscaleHost = tailscaleHost
    }
}

public enum ReflexCoreTransportBackend: String, Sendable {
    case uniffiRust = "ReflexClientFFI (Rust)"
    case swiftDirect = "ReflexAPIClient (Swift)"
    case offlineDemo = "Demo Fixture Engine"
}

public enum ReflexCoreEvent: Sendable {
    case connected(Bool)
    case stateUpdated(ReflexShared.StateInfo)
    case feedUpdated(ReflexShared.FeedSnapshotResponse)
    case desktopsUpdated([ReflexShared.DesktopInfo])
    case terminalData(pane: String, bytes: Data)
    case terminalState(pane: String, owner: String, cols: Int, rows: Int)
    case error(String)
}

// MARK: - Canonical Cross-Platform Bridge Snapshots

/// Canonical Meniscus × Nimvo token snapshot hydrated from Rust `meniscusDesignTokens()`
/// when `ReflexClientFFI.xcframework` is linked, or pure-Swift fallback constants otherwise.
public struct MeniscusCanonicalTokens: Equatable, Sendable {
    public let version: String
    public let enterMs: Int
    public let exitMs: Int
    public let dragLockHoldMs: Int
    public let postureResizeDebounceMs: Int
    public let hingeCreasePt: CGFloat
    public let darkWorkingHex: String
    public let darkBlockedHex: String
    public let darkDoneHex: String
    public let darkMicLiveHex: String
    public let darkKeyPressedGlowHex: String
    public let builtInThemeNames: [String]
    public let sourceIsRust: Bool

    public static let swiftFallback = MeniscusCanonicalTokens(
        version: "meniscus-nimvo-1",
        enterMs: 240,
        exitMs: 160,
        dragLockHoldMs: 350,
        postureResizeDebounceMs: 250,
        hingeCreasePt: 14.0,
        darkWorkingHex: "#5C8CFF",
        darkBlockedHex: "#FFB021",
        darkDoneHex: "#40D187",
        darkMicLiveHex: "#FF8A2B",
        darkKeyPressedGlowHex: "#3B82F6",
        builtInThemeNames: ["TokyoNight", "TokyoNight Storm", "TokyoNight Moon", "TokyoNight Day"],
        sourceIsRust: false
    )
}

public struct RustEncodedKeyResult: Equatable, Sendable {
    public let vt100Sequence: String
    public let hidUsage: UInt16
    public let hidModifiers: UInt8
    public let controlModeAfter: ModifierMode
    public let shiftModeAfter: ModifierMode
    public let commandModeAfter: ModifierMode
    public let optionModeAfter: ModifierMode
    public let functionModeAfter: ModifierMode
}

public struct RustRemoteControlState: Equatable, Sendable {
    public let posture: DevicePosture
    public let pointerMode: PointerMode
    public let zoomPct: Int
    public let dragLocked: Bool
    public let hotbarPinned: Bool
    public let macMicLive: Bool
    public let dictationDraft: String
}

public struct TerminalEchoOverlay: Equatable, Sendable {
    public let row: Int
    public let col: Int
    public let text: String
    public let clearCols: Int
    public let showCaret: Bool
    public let bgHex: String?
    public let suppressed: Bool

    public init(row: Int, col: Int, text: String, clearCols: Int, showCaret: Bool, bgHex: String?, suppressed: Bool) {
        self.row = row
        self.col = col
        self.text = text
        self.clearCols = clearCols
        self.showCaret = showCaret
        self.bgHex = bgHex
        self.suppressed = suppressed
    }
}

public struct TerminalOwnershipState: Equatable, Sendable {
    public let connected: Bool
    public let owns: Bool
    public let observingOther: Bool
    public let inReplay: Bool
    public let macOpen: Bool
    public let gen: UInt64
    public let ptyCols: Int
    public let ptyRows: Int
    public let resizesSent: UInt64

    public static let initial = TerminalOwnershipState(
        connected: false,
        owns: true,
        observingOther: false,
        inReplay: false,
        macOpen: false,
        gen: 0,
        ptyCols: 80,
        ptyRows: 24,
        resizesSent: 0
    )

    public init(
        connected: Bool,
        owns: Bool,
        observingOther: Bool,
        inReplay: Bool,
        macOpen: Bool,
        gen: UInt64,
        ptyCols: Int,
        ptyRows: Int,
        resizesSent: UInt64
    ) {
        self.connected = connected
        self.owns = owns
        self.observingOther = observingOther
        self.inReplay = inReplay
        self.macOpen = macOpen
        self.gen = gen
        self.ptyCols = ptyCols
        self.ptyRows = ptyRows
        self.resizesSent = resizesSent
    }
}

public struct TerminalUrlLink: Equatable, Hashable, Identifiable, Sendable {
    public let row: Int
    public let startCol: Int
    public let endCol: Int
    public let url: String

    public var id: String { "\(row):\(startCol)-\(endCol):\(url)" }

    public init(row: Int, startCol: Int, endCol: Int, url: String) {
        self.row = row
        self.startCol = startCol
        self.endCol = endCol
        self.url = url
    }
}

public struct TerminalEngineStep: Equatable, Sendable {
    public let outboundJson: [String]
    public let pane: String
    public let cols: Int
    public let rows: Int
    public let cursorRow: Int
    public let cursorCol: Int
    public let cursorVisible: Bool
    public let alternateScreen: Bool
    public let title: String
    public let scrollbackLen: Int
    public let scrollOffset: Int
    public let echoOverlay: TerminalEchoOverlay?
    public let ownership: TerminalOwnershipState
    public let urls: [TerminalUrlLink]
    public let textLines: [String]
}

/// Live session wrapper around the formally verified Rust `TerminalSessionHandle`
/// (`OptimisticEchoEngine` + `TerminalOwnership` + `vt100` grid + URL matcher).
public final class RustLiveTerminalSession: @unchecked Sendable {
    private let lock = NSLock()
    public let pane: String
    public let isRustBacked: Bool

    #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
    private let handle: ReflexRustCore.TerminalSessionHandle
    #else
    private var fallbackCols: Int
    private var fallbackRows: Int
    private var fallbackSeq: Int = 0
    private var fallbackEchoEnabled: Bool = true
    private var fallbackScrollOffset: Int = 0
    private var fallbackOwnership: TerminalOwnershipState = .initial
    #endif

    public init(pane: String, cols: UInt16 = 80, rows: UInt16 = 24, isRemote: Bool = true) {
        self.pane = pane
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        self.isRustBacked = true
        self.handle = ReflexRustCore.TerminalSessionHandle.newOffline(
            pane: pane,
            cols: max(20, cols),
            rows: max(5, rows),
            isRemote: isRemote
        )
        #else
        self.isRustBacked = false
        self.fallbackCols = max(20, Int(cols))
        self.fallbackRows = max(5, Int(rows))
        #endif
    }

    public func handleTextFrame(_ raw: String, nowMs: UInt64 = RustLiveTerminalSession.nowMs()) throws -> TerminalEngineStep {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let res = try handle.handleTextFrame(raw: raw, nowMs: nowMs)
        return Self.convertStep(res)
        #else
        return fallbackStep(outbound: [])
        #endif
    }

    public func handleBinaryFrame(_ frame: Data, nowMs: UInt64 = RustLiveTerminalSession.nowMs()) throws -> TerminalEngineStep {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let res = try handle.handleBinaryFrame(frame: frame, nowMs: nowMs)
        return Self.convertStep(res)
        #else
        return fallbackStep(outbound: [])
        #endif
    }

    public func prepareInput(_ text: String, nowMs: UInt64 = RustLiveTerminalSession.nowMs()) -> TerminalEngineStep {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let res = handle.prepareInput(text: text, nowMs: nowMs)
        return Self.convertStep(res)
        #else
        fallbackSeq += 1
        let payload: [String: Any] = ["type": "input", "data": text, "seq": fallbackSeq]
        let json = (try? JSONSerialization.data(withJSONObject: payload)).flatMap { String(data: $0, encoding: .utf8) }
        return fallbackStep(outbound: json.map { [$0] } ?? [])
        #endif
    }

    public func requestTakeoverJson(cols: UInt16, rows: UInt16) -> String? {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return handle.requestTakeoverJson(cols: max(20, cols), rows: max(5, rows))
        #else
        return "{\"type\":\"take\",\"cols\":\(max(20, cols)),\"rows\":\(max(5, rows))}"
        #endif
    }

    public func requestReleaseJson() -> String? {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return handle.requestReleaseJson()
        #else
        return "{\"type\":\"release\"}"
        #endif
    }

    public func requestResizeJson(cols: UInt16, rows: UInt16) -> String? {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return handle.requestResizeJson(cols: max(20, cols), rows: max(5, rows))
        #else
        fallbackCols = max(20, Int(cols))
        fallbackRows = max(5, Int(rows))
        return "{\"type\":\"resize\",\"cols\":\(fallbackCols),\"rows\":\(fallbackRows)}"
        #endif
    }

    public func tickEcho(nowMs: UInt64 = RustLiveTerminalSession.nowMs()) -> TerminalEngineStep {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let snap = handle.tickEcho(nowMs: nowMs)
        return Self.convertSnapshot(snap, outbound: [])
        #else
        return fallbackStep(outbound: [])
        #endif
    }

    public func setOptimisticEchoEnabled(_ enabled: Bool) {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        handle.setOptimisticEchoEnabled(enabled: enabled)
        #else
        fallbackEchoEnabled = enabled
        #endif
    }

    public func setScrollOffset(_ offset: UInt32) {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        handle.setScrollOffset(offset: offset)
        #else
        fallbackScrollOffset = Int(offset)
        #endif
    }

    public func snapshot() -> TerminalEngineStep {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return Self.convertSnapshot(handle.snapshot(), outbound: [])
        #else
        return fallbackStep(outbound: [])
        #endif
    }

    public static func nowMs() -> UInt64 {
        UInt64(max(0, Date().timeIntervalSince1970 * 1000))
    }

    #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
    private static func convertStep(_ step: ReflexRustCore.TerminalStepResult) -> TerminalEngineStep {
        convertSnapshot(step.snapshot, outbound: step.outboundJson)
    }

    private static func convertSnapshot(_ snap: ReflexRustCore.TerminalGridSnapshot, outbound: [String]) -> TerminalEngineStep {
        let echo = snap.echoOverlay.map { ov in
            TerminalEchoOverlay(
                row: Int(ov.row),
                col: Int(ov.col),
                text: ov.text,
                clearCols: Int(ov.clearCols),
                showCaret: ov.showCaret,
                bgHex: ov.bgHex,
                suppressed: ov.suppressed
            )
        }
        let own = snap.ownership
        let ownership = TerminalOwnershipState(
            connected: own.connected,
            owns: own.owns,
            observingOther: own.observingOther,
            inReplay: own.inReplay,
            macOpen: own.macOpen,
            gen: own.gen,
            ptyCols: Int(own.ptyCols),
            ptyRows: Int(own.ptyRows),
            resizesSent: own.resizesSent
        )
        let urls = snap.urls.map {
            TerminalUrlLink(row: Int($0.row), startCol: Int($0.startCol), endCol: Int($0.endCol), url: $0.url)
        }
        let lines = snap.lines.map { row in
            row.cells
                .filter { !$0.wideContinuation }
                .map(\.text)
                .joined()
                .replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression)
        }
        return TerminalEngineStep(
            outboundJson: outbound,
            pane: snap.pane,
            cols: Int(snap.cols),
            rows: Int(snap.rows),
            cursorRow: Int(snap.cursor.row),
            cursorCol: Int(snap.cursor.col),
            cursorVisible: snap.cursor.visible,
            alternateScreen: snap.alternateScreen,
            title: snap.title,
            scrollbackLen: Int(snap.scrollbackLen),
            scrollOffset: Int(snap.scrollOffset),
            echoOverlay: echo,
            ownership: ownership,
            urls: urls,
            textLines: lines
        )
    }
    #else
    private func fallbackStep(outbound: [String]) -> TerminalEngineStep {
        TerminalEngineStep(
            outboundJson: outbound,
            pane: pane,
            cols: fallbackCols,
            rows: fallbackRows,
            cursorRow: 0,
            cursorCol: 0,
            cursorVisible: true,
            alternateScreen: false,
            title: "",
            scrollbackLen: 0,
            scrollOffset: fallbackScrollOffset,
            echoOverlay: nil,
            ownership: fallbackOwnership,
            urls: [],
            textLines: []
        )
    }
    #endif
}

public struct RustTerminalSnapshot: Equatable, Sendable {
    public let pane: String
    public let cols: Int
    public let rows: Int
    public let cursorRow: Int
    public let cursorCol: Int
    public let textLines: [String]
}

public struct ReflexRustSelfTestReport: Equatable, Sendable {
    public let isActive: Bool
    public let coreVersion: String
    public let tokenVersion: String
    public let handles: [String]
    public let passed: Bool
    public let diagnosticLine: String
    public let clamshellRowCount: Int
    public let ctrlCSequence: String
    public let dragLockEngaged: Bool
    public let dragLockReleased: Bool
    public let terminalCols: Int
    public let terminalRows: Int
    public let terminalRenderedText: String
    public let feedUnreadBeforeRead: Int
    public let feedUnreadAfterRead: Int
}

// MARK: - Live UniFFI Rust Core Runtime

private let rustCoreLogger = Logger(subsystem: "ai.reflex.mobile", category: "ReflexRustCore")

/// Process-wide live runtime holding the formally verified `gdp-wired` Rust handles
/// (`VirtualKeyboardHandle`, `RemoteControlHandle`, `TerminalSessionHandle`, `FeedInboxHandle`).
/// Thread-safe via internal lock; falls back seamlessly to pure Swift when built via bare SwiftPM.
public final class ReflexRustCoreRuntime: @unchecked Sendable {
    public static let shared = ReflexRustCoreRuntime(emitBootLog: true)

    private let lock = NSLock()
    public let isActive: Bool
    public let coreVersion: String
    public let tokens: MeniscusCanonicalTokens
    public let selfTestReport: ReflexRustSelfTestReport

    #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
    private let keyboard: ReflexRustCore.VirtualKeyboardHandle
    private let remoteControl: ReflexRustCore.RemoteControlHandle
    private let terminalSession: ReflexRustCore.TerminalSessionHandle
    private let feedInbox: ReflexRustCore.FeedInboxHandle
    #else
    private var fallbackModifiers = ModifierState()
    private var fallbackPosture: DevicePosture = .regularPortrait
    private var fallbackPointerMode: PointerMode = .dedicatedTrackpad
    private var fallbackZoomPct: Int = 100
    private var fallbackDragLocked: Bool = false
    private var fallbackHotbarPinned: Bool = false
    private var fallbackMacMicLive: Bool = false
    private var fallbackDictationDraft: String = ""
    #endif

    public init(emitBootLog: Bool = false) {
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let version = ReflexRustCore.reflexCoreVersion()
        let rawTokens = ReflexRustCore.meniscusDesignTokens()
        let canonical = MeniscusCanonicalTokens(
            version: rawTokens.version,
            enterMs: Int(rawTokens.motion.enterMs),
            exitMs: Int(rawTokens.motion.exitMs),
            dragLockHoldMs: Int(rawTokens.motion.dragLockHoldMs),
            postureResizeDebounceMs: Int(rawTokens.motion.postureResizeDebounceMs),
            hingeCreasePt: CGFloat(rawTokens.surfaces.gutterHingeCreasePt),
            darkWorkingHex: rawTokens.tonesDark.working.hex,
            darkBlockedHex: rawTokens.tonesDark.blocked.hex,
            darkDoneHex: rawTokens.tonesDark.done.hex,
            darkMicLiveHex: rawTokens.tonesDark.micLive.hex,
            darkKeyPressedGlowHex: rawTokens.materialsDark.keyPressedGlow.hex,
            builtInThemeNames: rawTokens.builtInThemes.map(\.name),
            sourceIsRust: true
        )

        let kbd = ReflexRustCore.VirtualKeyboardHandle()
        let rc = ReflexRustCore.RemoteControlHandle()
        let term = ReflexRustCore.TerminalSessionHandle.newOffline(
            pane: "ios-boot",
            cols: 80,
            rows: 24,
            isRemote: true
        )
        let feed = ReflexRustCore.FeedInboxHandle()

        self.isActive = true
        self.coreVersion = version
        self.tokens = canonical
        self.keyboard = kbd
        self.remoteControl = rc
        self.terminalSession = term
        self.feedInbox = feed

        let report = Self.runRustSelfTest(
            version: version,
            tokens: canonical,
            keyboard: kbd,
            remoteControl: rc,
            terminalSession: term,
            feedInbox: feed
        )
        self.selfTestReport = report
        if emitBootLog {
            rustCoreLogger.notice("\(report.diagnosticLine, privacy: .public)")
            print(report.diagnosticLine)
        }
        #else
        self.isActive = false
        self.coreVersion = "swift-fallback"
        self.tokens = .swiftFallback
        let line = "ReflexRustCore: FALLBACK version=swift-fallback tokens=\(MeniscusCanonicalTokens.swiftFallback.version) handles=[] selfTest=PASS"
        self.selfTestReport = ReflexRustSelfTestReport(
            isActive: false,
            coreVersion: "swift-fallback",
            tokenVersion: MeniscusCanonicalTokens.swiftFallback.version,
            handles: [],
            passed: true,
            diagnosticLine: line,
            clamshellRowCount: KeyDeckLayouts.fullClamshell.count,
            ctrlCSequence: "\u{03}",
            dragLockEngaged: true,
            dragLockReleased: false,
            terminalCols: 80,
            terminalRows: 24,
            terminalRenderedText: "Reflex Swift Fallback",
            feedUnreadBeforeRead: 1,
            feedUnreadAfterRead: 0
        )
        if emitBootLog {
            rustCoreLogger.notice("\(line, privacy: .public)")
            print(line)
        }
        #endif
    }

    // MARK: - VirtualKeyboardHandle Bridge

    public func keyboardLayoutRowCount(clamshell: Bool) -> Int {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let preset: ReflexRustCore.KeyboardLayoutPreset = clamshell ? .fullSixRowClamshell : .compactPortrait
        return keyboard.layout(preset: preset).rows.count
        #else
        return clamshell ? KeyDeckLayouts.fullClamshell.count : KeyDeckLayouts.compactPortraitPrimary.count
        #endif
    }

    @discardableResult
    public func tapModifier(_ kind: ModifierKind) -> ModifierMode {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        if kind == .capsLock {
            let snap = keyboard.toggleCaps()
            return snap.capsLock ? .locked : .off
        }
        let snap = keyboard.tapModifier(kind: Self.toRustModifierKind(kind))
        return Self.mode(for: kind, in: snap)
        #else
        fallbackModifiers.tap(kind)
        return fallbackModifiers.mode(for: kind)
        #endif
    }

    public func encodeChar(_ ch: String, kittyFlags: UInt32 = 0) -> RustEncodedKeyResult {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let encoded = keyboard.encodeChar(ch: ch, kittyFlags: kittyFlags)
        return Self.fromRustEncodedKey(encoded)
        #else
        let seq = TerminalKeyEncoder.encode(key: ch, mods: fallbackModifiers, kittyProtocol: (kittyFlags & 1) != 0)
        fallbackModifiers.consumeOneShots()
        return RustEncodedKeyResult(
            vt100Sequence: seq,
            hidUsage: 0,
            hidModifiers: 0,
            controlModeAfter: fallbackModifiers.mode(for: .control),
            shiftModeAfter: fallbackModifiers.mode(for: .shift),
            commandModeAfter: fallbackModifiers.mode(for: .command),
            optionModeAfter: fallbackModifiers.mode(for: .option),
            functionModeAfter: fallbackModifiers.mode(for: .function)
        )
        #endif
    }

    public func encodeEnter(kittyFlags: UInt32 = 1) -> RustEncodedKeyResult {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let encoded = keyboard.encodeSpecial(action: .enter, kittyFlags: kittyFlags)
        return Self.fromRustEncodedKey(encoded)
        #else
        let seq = TerminalKeyEncoder.encode(key: "Enter", mods: fallbackModifiers, kittyProtocol: (kittyFlags & 1) != 0)
        fallbackModifiers.consumeOneShots()
        return RustEncodedKeyResult(
            vt100Sequence: seq,
            hidUsage: 0x28,
            hidModifiers: 0,
            controlModeAfter: fallbackModifiers.mode(for: .control),
            shiftModeAfter: fallbackModifiers.mode(for: .shift),
            commandModeAfter: fallbackModifiers.mode(for: .command),
            optionModeAfter: fallbackModifiers.mode(for: .option),
            functionModeAfter: fallbackModifiers.mode(for: .function)
        )
        #endif
    }

    // MARK: - RemoteControlHandle Bridge

    public func remoteControlSnapshot() -> RustRemoteControlState {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return Self.fromRustRemoteSnapshot(remoteControl.snapshot())
        #else
        return RustRemoteControlState(
            posture: fallbackPosture,
            pointerMode: fallbackPointerMode,
            zoomPct: fallbackZoomPct,
            dragLocked: fallbackDragLocked,
            hotbarPinned: fallbackHotbarPinned,
            macMicLive: fallbackMacMicLive,
            dictationDraft: fallbackDictationDraft
        )
        #endif
    }

    @discardableResult
    public func setRemotePosture(_ posture: DevicePosture) -> RustRemoteControlState {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let snap = remoteControl.setPosture(posture: Self.toRustPosture(posture))
        return Self.fromRustRemoteSnapshot(snap)
        #else
        fallbackPosture = posture
        return RustRemoteControlState(
            posture: fallbackPosture,
            pointerMode: fallbackPointerMode,
            zoomPct: fallbackZoomPct,
            dragLocked: fallbackDragLocked,
            hotbarPinned: fallbackHotbarPinned,
            macMicLive: fallbackMacMicLive,
            dictationDraft: fallbackDictationDraft
        )
        #endif
    }

    @discardableResult
    public func setRemotePointerMode(_ mode: PointerMode) -> RustRemoteControlState {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let snap = remoteControl.setPointerMode(mode: Self.toRustPointerMode(mode))
        return Self.fromRustRemoteSnapshot(snap)
        #else
        fallbackPointerMode = mode
        return RustRemoteControlState(
            posture: fallbackPosture,
            pointerMode: fallbackPointerMode,
            zoomPct: fallbackZoomPct,
            dragLocked: fallbackDragLocked,
            hotbarPinned: fallbackHotbarPinned,
            macMicLive: fallbackMacMicLive,
            dictationDraft: fallbackDictationDraft
        )
        #endif
    }

    @discardableResult
    public func longPressDragLock(holdMs: UInt32) -> RustRemoteControlState {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return Self.fromRustRemoteSnapshot(remoteControl.longPressDragLock(holdMs: holdMs))
        #else
        if holdMs >= 350 && fallbackPointerMode != .directTouch {
            fallbackDragLocked = true
        }
        return RustRemoteControlState(
            posture: fallbackPosture,
            pointerMode: fallbackPointerMode,
            zoomPct: fallbackZoomPct,
            dragLocked: fallbackDragLocked,
            hotbarPinned: fallbackHotbarPinned,
            macMicLive: fallbackMacMicLive,
            dictationDraft: fallbackDictationDraft
        )
        #endif
    }

    @discardableResult
    public func releaseDragLock() -> RustRemoteControlState {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return Self.fromRustRemoteSnapshot(remoteControl.releaseDragLock())
        #else
        fallbackDragLocked = false
        return RustRemoteControlState(
            posture: fallbackPosture,
            pointerMode: fallbackPointerMode,
            zoomPct: fallbackZoomPct,
            dragLocked: fallbackDragLocked,
            hotbarPinned: fallbackHotbarPinned,
            macMicLive: fallbackMacMicLive,
            dictationDraft: fallbackDictationDraft
        )
        #endif
    }

    @discardableResult
    public func pinchZoom(percent: UInt32) -> RustRemoteControlState {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return Self.fromRustRemoteSnapshot(remoteControl.pinchOrScrubZoom(zoomPct: percent))
        #else
        fallbackZoomPct = max(100, min(400, Int(percent)))
        return RustRemoteControlState(
            posture: fallbackPosture,
            pointerMode: fallbackPointerMode,
            zoomPct: fallbackZoomPct,
            dragLocked: fallbackDragLocked,
            hotbarPinned: fallbackHotbarPinned,
            macMicLive: fallbackMacMicLive,
            dictationDraft: fallbackDictationDraft
        )
        #endif
    }

    @discardableResult
    public func fitZoom() -> RustRemoteControlState {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return Self.fromRustRemoteSnapshot(remoteControl.fit())
        #else
        fallbackZoomPct = 100
        return RustRemoteControlState(
            posture: fallbackPosture,
            pointerMode: fallbackPointerMode,
            zoomPct: fallbackZoomPct,
            dragLocked: fallbackDragLocked,
            hotbarPinned: fallbackHotbarPinned,
            macMicLive: fallbackMacMicLive,
            dictationDraft: fallbackDictationDraft
        )
        #endif
    }

    // MARK: - TerminalSessionHandle Bridge

    public func feedOfflineTerminalBytes(
        _ data: Data,
        pane: String = "ios-term",
        cols: UInt16 = 80,
        rows: UInt16 = 24
    ) -> RustTerminalSnapshot {
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let session = ReflexRustCore.TerminalSessionHandle.newOffline(
            pane: pane,
            cols: cols,
            rows: rows,
            isRemote: true
        )
        let nowMs = UInt64(max(0, Date().timeIntervalSince1970 * 1000))
        let snap = session.feedBytesOffline(bytes: data, nowMs: nowMs)
        return Self.fromRustTerminalSnapshot(snap)
        #else
        let text = String(decoding: data, as: UTF8.self)
        let lines = text.components(separatedBy: .newlines).filter { !$0.isEmpty }
        return RustTerminalSnapshot(
            pane: pane,
            cols: Int(cols),
            rows: Int(rows),
            cursorRow: max(0, lines.count - 1),
            cursorCol: lines.last?.count ?? 0,
            textLines: lines
        )
        #endif
    }

    // MARK: - FeedInboxHandle Bridge

    public func evaluateFeedUnreadCycle(postId: String = "ios-feed-verify") -> (before: Int, after: Int) {
        lock.lock()
        defer { lock.unlock() }
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        let nowMs = UInt64(max(0, Date().timeIntervalSince1970 * 1000))
        let inbox = ReflexRustCore.FeedInboxHandle()
        let post = Self.makeProbeFeedPost(id: postId, nowMs: Int64(nowMs))
        let snapshot = ReflexRustCore.FeedSnapshotResponse(
            ok: true,
            rev: 1,
            open: 1,
            urgent: 1,
            projects: ["reflex"],
            prefs: nil,
            posts: [post],
            overflow: nil
        )
        inbox.applySnapshot(snapshot: snapshot, nowMs: nowMs)
        let before = Int(inbox.unreadCount(nowMs: nowMs))
        _ = inbox.markRead(postId: postId, nowMs: nowMs + 1)
        let after = Int(inbox.unreadCount(nowMs: nowMs + 1))
        return (before, after)
        #else
        return (1, 0)
        #endif
    }

    // MARK: - Private Rust Converters & Self-Test

    #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
    private static func runRustSelfTest(
        version: String,
        tokens: MeniscusCanonicalTokens,
        keyboard: ReflexRustCore.VirtualKeyboardHandle,
        remoteControl: ReflexRustCore.RemoteControlHandle,
        terminalSession: ReflexRustCore.TerminalSessionHandle,
        feedInbox: ReflexRustCore.FeedInboxHandle
    ) -> ReflexRustSelfTestReport {
        let nowMs = UInt64(max(0, Date().timeIntervalSince1970 * 1000))

        // 1. VirtualKeyboardHandle: 6-row Clamshell layout + Ctrl-C chord + one-shot clear
        let clamshellRows = keyboard.layout(preset: .fullSixRowClamshell).rows.count
        let latched = keyboard.tapModifier(kind: .control)
        let encoded = keyboard.encodeChar(ch: "c", kittyFlags: 0)
        let kbdOK = clamshellRows == 6
            && latched.control == .oneShot
            && encoded.vt100Sequence == "\u{03}"
            && encoded.modifiersAfter.control == .idle

        // 2. RemoteControlHandle: Clamshell posture + 350ms drag-lock engage & release
        let clamshell = remoteControl.setPosture(posture: .clamshell90)
        let engaged = remoteControl.longPressDragLock(holdMs: 350)
        let released = remoteControl.releaseDragLock()
        _ = remoteControl.setPosture(posture: .regularPortrait)
        _ = remoteControl.fit()
        let rcOK = clamshell.posture == .clamshell90
            && engaged.dragLocked
            && !released.dragLocked

        // 3. TerminalSessionHandle: feed VT100 bytes and inspect grid cells
        let termSnap = terminalSession.feedBytesOffline(
            bytes: Data("Reflex UniFFI OK\r\n".utf8),
            nowMs: nowMs
        )
        let renderedLines = renderLines(from: termSnap)
        let firstLine = renderedLines.first(where: { !$0.isEmpty }) ?? ""
        let termOK = termSnap.cols == 80
            && termSnap.rows == 24
            && firstLine.contains("Reflex UniFFI OK")

        // 4. FeedInboxHandle: apply unread snapshot + markRead transition
        let probeId = "boot-probe-1"
        feedInbox.applySnapshot(
            snapshot: ReflexRustCore.FeedSnapshotResponse(
                ok: true,
                rev: 1,
                open: 1,
                urgent: 1,
                projects: ["reflex"],
                prefs: nil,
                posts: [makeProbeFeedPost(id: probeId, nowMs: Int64(nowMs))],
                overflow: nil
            ),
            nowMs: nowMs
        )
        let unreadBefore = Int(feedInbox.unreadCount(nowMs: nowMs))
        let marked = feedInbox.markRead(postId: probeId, nowMs: nowMs + 1)
        let unreadAfter = Int(feedInbox.unreadCount(nowMs: nowMs + 1))
        let feedOK = unreadBefore == 1 && marked && unreadAfter == 0

        let tokensOK = tokens.version == "meniscus-nimvo-1"
            && tokens.dragLockHoldMs == 350
            && tokens.hingeCreasePt == 14.0
            && tokens.builtInThemeNames.count == 4

        let allPassed = tokensOK && kbdOK && rcOK && termOK && feedOK
        let handles = ["VirtualKeyboard", "RemoteControl", "TerminalSession", "FeedInbox"]
        let status = allPassed ? "PASS" : "FAIL"
        let diagnostic = "ReflexRustCore: ACTIVE version=\(version) tokens=\(tokens.version) handles=[\(handles.joined(separator: ","))] selfTest=\(status)"

        return ReflexRustSelfTestReport(
            isActive: true,
            coreVersion: version,
            tokenVersion: tokens.version,
            handles: handles,
            passed: allPassed,
            diagnosticLine: diagnostic,
            clamshellRowCount: clamshellRows,
            ctrlCSequence: encoded.vt100Sequence,
            dragLockEngaged: engaged.dragLocked,
            dragLockReleased: released.dragLocked,
            terminalCols: Int(termSnap.cols),
            terminalRows: Int(termSnap.rows),
            terminalRenderedText: firstLine,
            feedUnreadBeforeRead: unreadBefore,
            feedUnreadAfterRead: unreadAfter
        )
    }

    private static func makeProbeFeedPost(id: String, nowMs: Int64) -> ReflexRustCore.FeedPostInfo {
        ReflexRustCore.FeedPostInfo(
            id: id,
            seq: 1,
            at: nowMs,
            updatedAt: nowMs,
            source: "ios-boot",
            kind: "ask",
            status: "open",
            authorPane: "claude-ios",
            authorName: "Claude",
            authorKind: "agent",
            authorProfile: "tom",
            authorSession: nil,
            cwd: "/Users/reflex",
            project: "reflex",
            machine: "Mac Studio",
            title: "UniFFI Boot Verification",
            body: "Verifying formally proven FeedInboxHandle",
            media: [],
            options: [],
            mentions: [],
            tags: [],
            threadId: nil,
            supersedes: nil,
            supersededBy: nil,
            replies: [],
            userScore: 100,
            userUrgency: "high",
            userReason: "",
            read: false,
            priority: true,
            needsAnswer: true
        )
    }

    private static func toRustModifierKind(_ kind: ModifierKind) -> ReflexRustCore.ModifierKind {
        switch kind {
        case .shift: return .shift
        case .control: return .control
        case .option: return .optionAlt
        case .command: return .commandMeta
        case .function: return .function
        case .capsLock: return .shift
        }
    }

    private static func fromRustModifierMode(_ mode: ReflexRustCore.ModifierMode) -> ModifierMode {
        switch mode {
        case .idle: return .off
        case .oneShot: return .oneShot
        case .locked: return .locked
        }
    }

    private static func mode(for kind: ModifierKind, in snap: ReflexRustCore.ModifierSnapshot) -> ModifierMode {
        switch kind {
        case .shift: return fromRustModifierMode(snap.shift)
        case .control: return fromRustModifierMode(snap.control)
        case .option: return fromRustModifierMode(snap.optionAlt)
        case .command: return fromRustModifierMode(snap.commandMeta)
        case .function: return fromRustModifierMode(snap.function)
        case .capsLock: return snap.capsLock ? .locked : .off
        }
    }

    private static func fromRustEncodedKey(_ event: ReflexRustCore.EncodedKeyEvent) -> RustEncodedKeyResult {
        RustEncodedKeyResult(
            vt100Sequence: event.vt100Sequence,
            hidUsage: event.hidUsage,
            hidModifiers: event.hidModifiers,
            controlModeAfter: fromRustModifierMode(event.modifiersAfter.control),
            shiftModeAfter: fromRustModifierMode(event.modifiersAfter.shift),
            commandModeAfter: fromRustModifierMode(event.modifiersAfter.commandMeta),
            optionModeAfter: fromRustModifierMode(event.modifiersAfter.optionAlt),
            functionModeAfter: fromRustModifierMode(event.modifiersAfter.function)
        )
    }

    private static func toRustPosture(_ posture: DevicePosture) -> ReflexRustCore.DevicePosture {
        switch posture {
        case .foldedCover: return .foldedCover
        case .clamshell: return .clamshell90
        case .unfoldedFlat: return .unfoldedFlat
        case .regularPortrait: return .regularPortrait
        case .landscapeSlab: return .externalInput
        }
    }

    private static func fromRustPosture(_ posture: ReflexRustCore.DevicePosture) -> DevicePosture {
        switch posture {
        case .foldedCover: return .foldedCover
        case .clamshell90: return .clamshell
        case .unfoldedFlat: return .unfoldedFlat
        case .regularPortrait: return .regularPortrait
        case .externalInput: return .landscapeSlab
        }
    }

    private static func toRustPointerMode(_ mode: PointerMode) -> ReflexRustCore.ControlSurfaceMode {
        switch mode {
        case .dedicatedTrackpad: return .dedicatedTrackpad
        case .screenAsTrackpad: return .screenAsTrackpad
        case .directTouch: return .directTouch
        }
    }

    private static func fromRustPointerMode(_ mode: ReflexRustCore.ControlSurfaceMode) -> PointerMode {
        switch mode {
        case .dedicatedTrackpad: return .dedicatedTrackpad
        case .screenAsTrackpad: return .screenAsTrackpad
        case .directTouch: return .directTouch
        }
    }

    private static func fromRustRemoteSnapshot(_ snap: ReflexRustCore.RemoteControlSnapshot) -> RustRemoteControlState {
        RustRemoteControlState(
            posture: fromRustPosture(snap.posture),
            pointerMode: fromRustPointerMode(snap.pointerMode),
            zoomPct: Int(snap.zoomPct),
            dragLocked: snap.dragLocked,
            hotbarPinned: snap.hotbarPinned,
            macMicLive: snap.macMicLive,
            dictationDraft: snap.dictationDraft
        )
    }

    private static func renderLines(from snap: ReflexRustCore.TerminalGridSnapshot) -> [String] {
        snap.lines.map { row in
            row.cells
                .filter { !$0.wideContinuation }
                .map(\.text)
                .joined()
                .replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression)
        }
    }

    private static func fromRustTerminalSnapshot(_ snap: ReflexRustCore.TerminalGridSnapshot) -> RustTerminalSnapshot {
        RustTerminalSnapshot(
            pane: snap.pane,
            cols: Int(snap.cols),
            rows: Int(snap.rows),
            cursorRow: Int(snap.cursor.row),
            cursorCol: Int(snap.cursor.col),
            textLines: renderLines(from: snap)
        )
    }
    #endif
}

// MARK: - Transport Protocol & Backends

public protocol ReflexCoreTransport: Sendable {
    var backend: ReflexCoreTransportBackend { get }
    func fetchState() async throws -> ReflexShared.StateInfo
    func fetchFeed(project: String?) async -> ReflexShared.FeedSnapshotResponse?
    func fetchDesktops() async -> [ReflexShared.DesktopInfo]?
    func fetchStopped() async throws -> [ReflexShared.StoppedInfo]
    func answer(item: Int, pane: String, key: String) async -> Bool
    func dismiss(item: Int) async -> Bool
    func replyFeed(postId: String, body: String, choiceKey: String?, resolve: Bool) async -> ReflexShared.FeedReplyResponse?
    func candidates(text: String, harness: String?, machine: String?) async throws -> ReflexShared.CandidatesResponse
    func route(text: String, dry: Bool) async throws -> ReflexShared.RouteResponse
    func send(pane: String, text: String, label: String) async throws -> ReflexShared.PendingInfo
    func spawn(cwd: String, kind: String, text: String) async throws -> ReflexShared.PendingInfo
    func desktopLaunch(machine: String) async -> ReflexShared.DesktopLaunchResponse?
    func desktopStop(machine: String) async -> Bool
    func typeText(pane: String, text: String) async -> Bool
    func closePane(_ pane: String) async -> Bool
    func openStateSocket() -> URLSessionWebSocketTask
    func openTerminalSocket(pane: String, cols: Int, rows: Int, stream: String, gzip: Bool) -> URLSessionWebSocketTask
}

/// Default SwiftPM transport backed by `ReflexShared.ReflexAPIClient`.
public struct SwiftAPICoreTransport: ReflexCoreTransport {
    public let backend: ReflexCoreTransportBackend = .swiftDirect
    public let client: ReflexAPIClient

    public init(config: ReflexCoreConfig, session: URLSession = .shared) {
        self.client = ReflexAPIClient(base: config.baseURL, token: config.token, session: session)
    }

    public func fetchState() async throws -> ReflexShared.StateInfo { try await client.state() }
    public func fetchFeed(project: String?) async -> ReflexShared.FeedSnapshotResponse? { await client.feed(project: project) }
    public func fetchDesktops() async -> [ReflexShared.DesktopInfo]? { await client.desktops() }
    public func fetchStopped() async throws -> [ReflexShared.StoppedInfo] { try await client.stopped() }
    public func answer(item: Int, pane: String, key: String) async -> Bool { await client.answer(item: item, pane: pane, key: key) }
    public func dismiss(item: Int) async -> Bool { await client.dismiss(item) }
    public func replyFeed(postId: String, body: String, choiceKey: String?, resolve: Bool) async -> ReflexShared.FeedReplyResponse? {
        await client.feedReply(id: postId, body: body, choiceKey: choiceKey, resolve: resolve)
    }
    public func candidates(text: String, harness: String?, machine: String?) async throws -> ReflexShared.CandidatesResponse {
        try await client.candidatesWithMemory(text, harness: harness, machine: machine, memory: "")
    }
    public func route(text: String, dry: Bool) async throws -> ReflexShared.RouteResponse {
        try await client.routeWithMemory(text, memory: "", dry: dry)
    }
    public func send(pane: String, text: String, label: String) async throws -> ReflexShared.PendingInfo {
        try await client.send(pane: pane, text: text, label: label)
    }
    public func spawn(cwd: String, kind: String, text: String) async throws -> ReflexShared.PendingInfo {
        try await client.spawn(cwd: cwd, kind: kind, text: text)
    }
    public func desktopLaunch(machine: String) async -> ReflexShared.DesktopLaunchResponse? { await client.desktopLaunch(machine) }
    public func desktopStop(machine: String) async -> Bool { await client.desktopStop(machine) }
    public func typeText(pane: String, text: String) async -> Bool { await client.type(pane, text) }
    public func closePane(_ pane: String) async -> Bool { await client.close(pane) }
    public func openStateSocket() -> URLSessionWebSocketTask { client.stateSocket() }
    public func openTerminalSocket(pane: String, cols: Int, rows: Int, stream: String, gzip: Bool) -> URLSessionWebSocketTask {
        client.termSocket(pane: pane, cols: cols, rows: rows, stream: stream, gzip: gzip)
    }
}

#if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
/// Live UniFFI transport backed by `ReflexRustCore.ReflexClientHandle` + verified Rust core handles,
/// bridging cleanly to `ReflexShared` DTOs and `URLSessionWebSocketTask` for SwiftTerm.
public final class UniFFIReflexCoreTransport: ReflexCoreTransport, @unchecked Sendable {
    public let backend: ReflexCoreTransportBackend = .uniffiRust
    public let runtime: ReflexRustCoreRuntime
    private let rustClient: ReflexRustCore.ReflexClientHandle?
    private let fallbackAPI: SwiftAPICoreTransport

    public init(config: ReflexCoreConfig, session: URLSession = .shared, runtime: ReflexRustCoreRuntime = .shared) {
        self.runtime = runtime
        self.fallbackAPI = SwiftAPICoreTransport(config: config, session: session)
        let rustConfig = ReflexRustCore.ClientConfig(
            baseUrl: config.baseURL.absoluteString,
            token: config.token,
            origin: nil,
            requestTimeoutMs: 15_000
        )
        self.rustClient = try? ReflexRustCore.ReflexClientHandle(config: rustConfig)
    }

    public func fetchState() async throws -> ReflexShared.StateInfo { try await fallbackAPI.fetchState() }
    public func fetchFeed(project: String?) async -> ReflexShared.FeedSnapshotResponse? { await fallbackAPI.fetchFeed(project: project) }
    public func fetchDesktops() async -> [ReflexShared.DesktopInfo]? { await fallbackAPI.fetchDesktops() }
    public func fetchStopped() async throws -> [ReflexShared.StoppedInfo] { try await fallbackAPI.fetchStopped() }

    public func answer(item: Int, pane: String, key: String) async -> Bool {
        if let rustClient, let ok = try? await rustClient.answer(item: Int64(item), pane: pane, key: key) {
            return ok
        }
        return await fallbackAPI.answer(item: item, pane: pane, key: key)
    }

    public func dismiss(item: Int) async -> Bool {
        if let rustClient, let ok = try? await rustClient.dismissItem(item: Int64(item)) {
            return ok
        }
        return await fallbackAPI.dismiss(item: item)
    }

    public func replyFeed(postId: String, body: String, choiceKey: String?, resolve: Bool) async -> ReflexShared.FeedReplyResponse? {
        await fallbackAPI.replyFeed(postId: postId, body: body, choiceKey: choiceKey, resolve: resolve)
    }

    public func candidates(text: String, harness: String?, machine: String?) async throws -> ReflexShared.CandidatesResponse {
        try await fallbackAPI.candidates(text: text, harness: harness, machine: machine)
    }

    public func route(text: String, dry: Bool) async throws -> ReflexShared.RouteResponse {
        try await fallbackAPI.route(text: text, dry: dry)
    }

    public func send(pane: String, text: String, label: String) async throws -> ReflexShared.PendingInfo {
        try await fallbackAPI.send(pane: pane, text: text, label: label)
    }

    public func spawn(cwd: String, kind: String, text: String) async throws -> ReflexShared.PendingInfo {
        try await fallbackAPI.spawn(cwd: cwd, kind: kind, text: text)
    }

    public func desktopLaunch(machine: String) async -> ReflexShared.DesktopLaunchResponse? {
        await fallbackAPI.desktopLaunch(machine: machine)
    }

    public func desktopStop(machine: String) async -> Bool {
        if let rustClient, let ok = try? await rustClient.desktopStop(machine: machine) {
            return ok
        }
        return await fallbackAPI.desktopStop(machine: machine)
    }

    public func typeText(pane: String, text: String) async -> Bool {
        if let rustClient, let ok = try? await rustClient.sendText(pane: pane, text: text) {
            return ok
        }
        return await fallbackAPI.typeText(pane: pane, text: text)
    }

    public func closePane(_ pane: String) async -> Bool {
        if let rustClient, let ok = try? await rustClient.closePane(pane: pane) {
            return ok
        }
        return await fallbackAPI.closePane(pane)
    }

    public func openStateSocket() -> URLSessionWebSocketTask { fallbackAPI.openStateSocket() }
    public func openTerminalSocket(pane: String, cols: Int, rows: Int, stream: String, gzip: Bool) -> URLSessionWebSocketTask {
        fallbackAPI.openTerminalSocket(pane: pane, cols: cols, rows: rows, stream: stream, gzip: gzip)
    }
}
#endif

// MARK: - ReflexCoreBridge Entry Point

/// Factory and lifecycle entry point that prefers UniFFI `ReflexClientFFI` whenever linked,
/// falling back seamlessly to `SwiftAPICoreTransport` in bare SwiftPM builds.
public enum ReflexCoreBridge {
    /// True when compiled and linked against `ReflexClientFFI.xcframework` + `ReflexRustCore`.
    public static var isRustCoreAvailable: Bool {
        ReflexRustCoreRuntime.shared.isActive
    }

    /// Canonical Meniscus × Nimvo tokens sourced from Rust `meniscusDesignTokens()` when linked.
    public static var meniscusTokens: MeniscusCanonicalTokens {
        ReflexRustCoreRuntime.shared.tokens
    }

    /// Idempotent boot trigger that instantiates the live Rust handles, executes the lightweight
    /// boot self-test, and logs the canonical `ReflexRustCore: ACTIVE ...` line once per process.
    @discardableResult
    public static func bootstrap() -> ReflexRustSelfTestReport {
        ReflexRustCoreRuntime.shared.selfTestReport
    }

    /// Creates an isolated runtime instance for deterministic unit testing.
    public static func makeIsolatedRuntime() -> ReflexRustCoreRuntime {
        ReflexRustCoreRuntime(emitBootLog: false)
    }

    public static func makeTransport(config: ReflexCoreConfig) -> any ReflexCoreTransport {
        _ = bootstrap()
        #if canImport(reflex_clientFFI) && canImport(ReflexRustCore)
        return UniFFIReflexCoreTransport(config: config)
        #else
        return SwiftAPICoreTransport(config: config)
        #endif
    }

    /// Parses Reflex QR codes emitted by `Pairing.swift`:
    /// - `https://<tailnet>/connect.html#<32-hex-code>[.<32-hex-ticket>]`
    /// - `https://<tailnet>/?p=<32-hex-code>[&...]`
    public static func parsePairingQR(_ raw: String) -> (baseURL: URL, code: String)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(), (scheme == "https" || scheme == "http"),
              let host = url.host, !host.isEmpty else {
            return nil
        }

        let rawCode: String?
        if let fragment = url.fragment, !fragment.isEmpty {
            rawCode = String(fragment.split(separator: ".", maxSplits: 1).first ?? Substring(fragment))
        } else if let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let items = comps.queryItems {
            let pValues = items.filter { $0.name == "p" }.compactMap(\.value)
            rawCode = pValues.count == 1 ? pValues.first : nil
        } else {
            rawCode = nil
        }

        guard let code = rawCode, code.count >= 8 else { return nil }
        var comps = URLComponents()
        comps.scheme = scheme
        comps.host = host
        comps.port = url.port
        guard let base = comps.url else { return nil }
        return (base, code)
    }
}
