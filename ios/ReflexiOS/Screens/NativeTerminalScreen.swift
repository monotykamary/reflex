import ReflexShared
import SwiftTerm
import SwiftUI
import UIKit
import zlib

// Native SwiftTerm Terminal Screen wired directly to the formally verified Rust
// `TerminalSessionHandle` (`OptimisticEchoEngine` + `TerminalOwnership` + `vt100` mirror
// + URL detection), bundled `GeistMono` → `JuliaMono` → `Nerd` font cascade,
// cell-grid `echoOverlay` rendering, Mac-observer scaling (`scaleObserver`) +
// `[Fit to phone]` takeover pill, all 8 web terminal themes + Auto, and KeyDeck.

// MARK: - V1 Binary Frame Decoder (matches core/reflex-wire/src/protocol.rs TermPacketHeader)

private enum TermV1FrameDecoder {
    static let headerSize = 9

    static func extractPayload(from frame: Data, streamV1: Bool) -> Data {
        guard streamV1, frame.count >= headerSize else { return frame }
        let flags = frame[frame.startIndex]
        let compressed = (flags & 0x80) != 0
        let payload = frame.subdata(in: (frame.startIndex + headerSize)..<frame.endIndex)
        guard compressed else { return payload }
        return gunzip(payload) ?? payload
    }

    static func gunzip(_ data: Data) -> Data? {
        guard !data.isEmpty else { return Data() }
        var stream = z_stream()
        var status = inflateInit2_(&stream, 16 + MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { return nil }
        defer { inflateEnd(&stream) }

        var output = Data()
        let chunkSize = 16_384
        var buffer = [UInt8](repeating: 0, count: chunkSize)

        let ok: Bool = data.withUnsafeBytes { rawPtr in
            guard let base = rawPtr.bindMemory(to: Bytef.self).baseAddress else { return false }
            stream.next_in = UnsafeMutablePointer(mutating: base)
            stream.avail_in = uInt(data.count)

            while true {
                let written: Int = buffer.withUnsafeMutableBytes { outRaw in
                    guard let outBase = outRaw.bindMemory(to: Bytef.self).baseAddress else { return 0 }
                    stream.next_out = outBase
                    stream.avail_out = uInt(chunkSize)
                    status = inflate(&stream, Z_NO_FLUSH)
                    return chunkSize - Int(stream.avail_out)
                }
                if written > 0 {
                    output.append(contentsOf: buffer[0..<written])
                }
                if status == Z_STREAM_END {
                    return true
                }
                if status != Z_OK {
                    return false
                }
                if output.count > 16 * 1024 * 1024 {
                    return false
                }
            }
        }
        return ok ? output : nil
    }
}

// MARK: - MobileTerminalController (Backed by Rust TerminalSessionHandle)

@MainActor
public final class MobileTerminalController: ObservableObject {
    @Published public var connected = false
    @Published public var echoOverlay: TerminalEchoOverlay? = nil
    @Published public var ownership: TerminalOwnershipState = .initial
    @Published public var urls: [TerminalUrlLink] = []
    @Published public var scrollbackLen: Int = 0
    @Published public var scrollOffset: Int = 0
    @Published public var viewportCols: Int = 80
    @Published public var viewportRows: Int = 24
    @Published public var cellSize: CGSize = CGSize(width: 7.4, height: 15.5)

    public weak var terminalView: ReflexTerminalUIView?

    private var rustSession: RustLiveTerminalSession?
    private var socket: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var echoTickTask: Task<Void, Never>?
    private var streamV1Active = false
    private var isDemoMode = true
    private var demoInputBuffer = ""
    private var activePane = ""

    public init() {}

    public func attach(pane: String, store: ReflexMobileStore) {
        detach()
        activePane = pane
        isDemoMode = store.isDemoMode
        streamV1Active = false

        let session = RustLiveTerminalSession(
            pane: pane,
            cols: UInt16(max(20, viewportCols)),
            rows: UInt16(max(5, viewportRows)),
            isRemote: true
        )
        session.setOptimisticEchoEnabled(store.optimisticEchoEnabled)
        rustSession = session
        startEchoWatchdogLoop()

        if store.isDemoMode {
            connected = true
            let demoBytes = Data(DemoFixtures.demoTerminalTranscript.utf8)
            if let step = try? session.handleBinaryFrame(demoBytes, nowMs: RustLiveTerminalSession.nowMs()) {
                applyStep(step)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { [weak self] in
                self?.terminalView?.feed(text: DemoFixtures.demoTerminalTranscript)
                self?.refreshMeasuredCellSize()
            }
            return
        }

        guard let ws = store.makeTerminalSocket(pane: pane, cols: viewportCols, rows: viewportRows) else { return }
        socket = ws
        ws.resume()
        connected = true

        receiveTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let ws = self.socket else { return }
                do {
                    let message = try await ws.receive()
                    let now = RustLiveTerminalSession.nowMs()
                    switch message {
                    case .data(let bytes):
                        self.handleIncomingBinary(bytes, nowMs: now)
                    case .string(let text):
                        self.handleIncomingText(text, nowMs: now)
                    @unknown default:
                        break
                    }
                } catch {
                    self.connected = false
                    break
                }
            }
        }
    }

    public func detach() {
        receiveTask?.cancel()
        receiveTask = nil
        echoTickTask?.cancel()
        echoTickTask = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        rustSession = nil
        streamV1Active = false
        connected = false
        echoOverlay = nil
        urls = []
        scrollbackLen = 0
        scrollOffset = 0
        ownership = .initial
    }

    public func setOptimisticEchoEnabled(_ enabled: Bool) {
        guard let rustSession else { return }
        rustSession.setOptimisticEchoEnabled(enabled)
        applyStep(rustSession.snapshot())
    }

    public func setScrollOffset(_ offset: UInt32) {
        guard let rustSession else { return }
        rustSession.setScrollOffset(offset)
        let snap = rustSession.snapshot()
        scrollOffset = snap.scrollOffset
        urls = snap.urls
        echoOverlay = snap.echoOverlay
    }

    public func sendBytes(_ text: String) {
        guard !text.isEmpty else { return }
        if scrollOffset > 0 { terminalView?.scrollDown(lines: scrollOffset) }
        let now = RustLiveTerminalSession.nowMs()

        if isDemoMode {
            handleDemoTerminalInput(text, nowMs: now)
            return
        }

        guard let rustSession else { return }
        let step = rustSession.prepareInput(text, nowMs: now)
        applyStep(step)
        sendOutbound(step.outboundJson)
    }

    public func sendResize(cols: Int, rows: Int) {
        let clampedCols = max(20, min(400, cols))
        let clampedRows = max(5, min(200, rows))
        viewportCols = clampedCols
        viewportRows = clampedRows
        refreshMeasuredCellSize()

        guard !isDemoMode, let rustSession else { return }
        if let json = rustSession.requestResizeJson(cols: UInt16(clampedCols), rows: UInt16(clampedRows)) {
            sendOutbound([json])
            applyStep(rustSession.snapshot())
        }
    }

    public func requestTakeover() {
        guard !isDemoMode, let rustSession else { return }
        if let json = rustSession.requestTakeoverJson(cols: UInt16(max(20, viewportCols)), rows: UInt16(max(5, viewportRows))) {
            sendOutbound([json])
            applyStep(rustSession.snapshot())
        }
    }

    public func requestRelease() {
        guard !isDemoMode, let rustSession else { return }
        if let json = rustSession.requestReleaseJson() {
            sendOutbound([json])
            applyStep(rustSession.snapshot())
        }
    }

    public func refreshMeasuredCellSize() {
        if let tv = terminalView {
            let measured = tv.measuredCellSize()
            if measured.width > 1 && measured.height > 1 && measured != cellSize {
                cellSize = measured
            }
        }
    }

    func isEditor(at point: CGPoint) -> Bool {
        guard connected, scrollOffset == 0, let view = terminalView else { return false }
        let term = view.getTerminal()
        let row = Int(floor(point.y / cellSize.height))
        guard (0..<term.rows).contains(row) else { return false }
        func text(_ i: Int) -> String {
            (term.getLine(row: i)?.translateToString(trimRight: true) ?? "")
                .trimmingCharacters(in: .whitespaces)
        }
        func menu(_ i: Int) -> Bool {
            text(i).range(of: #"^[│┃║▎▌]?\s*[❯>▸•›]\s*\d+[.)]\s|press (any key|enter)"#,
                          options: [.regularExpression, .caseInsensitive]) != nil
        }
        func rule(_ i: Int) -> Bool { text(i).filter { "─━═".contains($0) }.count >= 4 }
        func near(_ i: Int) -> Bool { row == i || (row == i + 1 && text(row).isEmpty) }
        let start = max(0, term.rows - 18)
        let cursor = term.getCursorLocation().y
        for i in (start..<term.rows).reversed() {
            guard text(i).range(of: #"^[│┃║▎▌]?\s*[❯›>](\s|$)"#, options: .regularExpression) != nil,
                  !menu(i) else { continue }
            if let top = (start..<i).last(where: rule),
               let bottom = ((i + 1)..<term.rows).first(where: rule),
               bottom - top <= 12, !(top...bottom).contains(where: menu) {
                return (top...bottom).contains(row)
            }
            return near(i) || (cursor >= i && cursor <= i + 4 && row >= i && row <= cursor)
        }
        return !term.isCurrentBufferAlternate && !menu(cursor) && near(cursor)
    }

    public func urlAt(point: CGPoint) -> URL? {
        guard cellSize.width > 0, cellSize.height > 0, !urls.isEmpty else { return nil }
        let row = Int(floor(point.y / cellSize.height))
        let col = Int(floor(point.x / cellSize.width))
        if let match = urls.first(where: { $0.row == row && col >= $0.startCol && col < $0.endCol }),
           let parsed = URL(string: match.url) {
            return parsed
        }
        return nil
    }

    // MARK: - Incoming Frame Routing via Rust TerminalSessionHandle

    private func handleIncomingText(_ raw: String, nowMs: UInt64) {
        guard let rustSession else { return }

        if let data = raw.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let type = json["type"] as? String {
            switch type {
            case "stream":
                if (json["version"] as? Int) == 1 {
                    streamV1Active = true
                }
            case "replay-start":
                terminalView?.feed(text: "\u{1B}c")
            case "data":
                if let text = json["data"] as? String, !text.isEmpty {
                    terminalView?.feed(text: text)
                }
            case "closed":
                connected = false
            default:
                break
            }
        }

        if let step = try? rustSession.handleTextFrame(raw, nowMs: nowMs) {
            sendOutbound(step.outboundJson)
            applyStep(step)
            // Keep Rust vt100 & server PTY dimensions aligned with SwiftTerm's measured viewport
            if step.ownership.owns && !step.ownership.inReplay,
               viewportCols >= 20, viewportRows >= 5,
               (step.ownership.ptyCols != viewportCols || step.ownership.ptyRows != viewportRows) {
                if let resizeJson = rustSession.requestResizeJson(cols: UInt16(viewportCols), rows: UInt16(viewportRows)) {
                    sendOutbound([resizeJson])
                    applyStep(rustSession.snapshot())
                }
            }
        }
    }

    private func handleIncomingBinary(_ bytes: Data, nowMs: UInt64) {
        guard let rustSession else { return }

        let decodedPayload = TermV1FrameDecoder.extractPayload(from: bytes, streamV1: streamV1Active)
        if !decodedPayload.isEmpty {
            let arr = Array(decodedPayload)
            terminalView?.feed(byteArray: arr[...])
            refreshMeasuredCellSize()
        }

        if let step = try? rustSession.handleBinaryFrame(bytes, nowMs: nowMs) {
            sendOutbound(step.outboundJson)
            applyStep(step)
        }
    }

    private func sendOutbound(_ messages: [String]) {
        guard let socket else { return }
        for msg in messages where !msg.isEmpty {
            socket.send(.string(msg)) { _ in }
        }
    }

    private func applyStep(_ step: TerminalEngineStep) {
        echoOverlay = step.echoOverlay
        ownership = step.ownership
        urls = step.urls
        scrollbackLen = step.scrollbackLen
        scrollOffset = step.scrollOffset
    }

    private func startEchoWatchdogLoop() {
        echoTickTask?.cancel()
        echoTickTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled, let self, let rustSession = self.rustSession else { return }
                let step = rustSession.tickEcho(nowMs: RustLiveTerminalSession.nowMs())
                if self.echoOverlay != step.echoOverlay {
                    self.echoOverlay = step.echoOverlay
                }
            }
        }
    }

    // MARK: - Demo Mode Input (still exercises live Rust OptimisticEchoEngine!)

    private func handleDemoTerminalInput(_ text: String, nowMs: UInt64) {
        guard let rustSession else { return }
        let prepared = rustSession.prepareInput(text, nowMs: nowMs)
        applyStep(prepared)

        let echoBytes: Data
        if text == "\r" || text == "\n" {
            let cmd = demoInputBuffer.trimmingCharacters(in: .whitespacesAndNewlines)
            demoInputBuffer = ""
            if cmd == "/clear" {
                echoBytes = Data("\u{1B}[2J\u{1B}[H\u{1B}[38;2;122;162;247m❯\u{1B}[0m ".utf8)
            } else if !cmd.isEmpty {
                echoBytes = Data("\r\n\u{1B}[38;2;158;206;106m✓\u{1B}[0m Running \u{1B}[1m\(cmd)\u{1B}[0m on mini…\r\n\u{1B}[38;2;122;162;247m❯\u{1B}[0m ".utf8)
            } else {
                echoBytes = Data("\r\n\u{1B}[38;2;122;162;247m❯\u{1B}[0m ".utf8)
            }
        } else if text == "\u{7F}" {
            if !demoInputBuffer.isEmpty {
                demoInputBuffer.removeLast()
                echoBytes = Data("\u{08} \u{08}".utf8)
            } else {
                echoBytes = Data()
            }
        } else if text == "\u{03}" {
            demoInputBuffer = ""
            echoBytes = Data("^C\r\n\u{1B}[38;2;122;162;247m❯\u{1B}[0m ".utf8)
        } else if !text.hasPrefix("\u{1B}") {
            demoInputBuffer.append(text)
            echoBytes = Data(text.utf8)
        } else {
            echoBytes = Data()
        }

        // Brief realistic delay so the Rust cell-grid echo overlay is visible and reconciles cleanly
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.085) { [weak self] in
            guard let self, let rustSession = self.rustSession else { return }
            if !echoBytes.isEmpty {
                let arr = Array(echoBytes)
                self.terminalView?.feed(byteArray: arr[...])
                if let step = try? rustSession.handleBinaryFrame(echoBytes, nowMs: RustLiveTerminalSession.nowMs()) {
                    self.applyStep(step)
                }
            }
        }
    }
}

// MARK: - NativeTerminalScreen

public struct NativeTerminalScreen: View {
    public let agent: AgentInfo
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var onBack: (() -> Void)?
    public var onSelectAgent: ((AgentInfo) -> Void)?

    @StateObject private var controller = MobileTerminalController()
    @FocusState private var terminalFocused: Bool
    @State private var showKeyDeck = false
    @State private var showSwitcher = false
    @State private var toastText: String? = nil
    @State private var toastTask: Task<Void, Never>? = nil
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce

    public init(
        agent: AgentInfo,
        store: ReflexMobileStore,
        postureEngine: DuoPostureEngine,
        keyDeck: KeyDeckState,
        speech: KeyDeckSpeechEngine,
        onBack: (() -> Void)? = nil,
        onSelectAgent: ((AgentInfo) -> Void)? = nil
    ) {
        self.agent = agent
        self.store = store
        self.postureEngine = postureEngine
        self.keyDeck = keyDeck
        self.speech = speech
        self.onBack = onBack
        self.onSelectAgent = onSelectAgent
    }

    private var geo: PostureGeometry { postureEngine.geometry }
    private var isClamshell: Bool { geo.posture == .clamshell }
    private var activeTheme: TermTheme { store.resolvedTerminalTheme(for: scheme) }
    private var isLightTheme: Bool { !activeTheme.isDark }

    private var liveAgent: AgentInfo {
        store.state.railAgents.first(where: { $0.pane == agent.pane }) ?? agent
    }

    private var isObservingMac: Bool {
        controller.ownership.macOpen && !controller.ownership.owns
    }

    public var body: some View {
        GeometryReader { proxy in
            let size = proxy.size
            VStack(spacing: 0) {
                terminalHeader

                if isClamshell && showKeyDeck {
                    let dead = max(MeniscusMetrics.hingeCreaseDeadZone, geo.hingeCreaseHeight)
                    let topH = max(120, geo.clamshellTopHeight - 48)
                    let bottomH = max(180, size.height - topH - 48 - dead)

                    terminalCanvas
                        .frame(height: topH)

                    Color.black
                        .frame(height: dead)
                        .allowsHitTesting(false)

                    KeyDeckView(
                        layoutStyle: .fullClamshell,
                        mode: .terminal,
                        state: keyDeck,
                        speech: speech,
                        availableHeight: bottomH,
                        onOutput: handleTerminalKeyDeck,
                        onToggleTrackpad: { showKeyDeck = false }
                    )
                    .frame(height: bottomH, alignment: .bottom)
                } else {
                    terminalCanvas
                        .frame(maxWidth: .infinity, maxHeight: .infinity)

                    if showKeyDeck {
                        KeyDeckView(
                            layoutStyle: geo.posture.usesFullSixRowKeyDeck ? .fullClamshell : .compactPortrait,
                            mode: .terminal,
                            state: keyDeck,
                            speech: speech,
                            onOutput: handleTerminalKeyDeck,
                            onToggleTrackpad: {
                                withAnimation(Motion.pick(Motion.exit, reduce: reduce)) { showKeyDeck = false }
                            }
                        )
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
            }
            .background(Color(hex: activeTheme.background).ignoresSafeArea())
        }
        .focusable()
        .focused($terminalFocused)
        .focusEffectDisabled()
        .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow]) { press in
            let key: String
            switch press.key {
            case .leftArrow: key = "ArrowLeft"
            case .rightArrow: key = "ArrowRight"
            case .upArrow: key = "ArrowUp"
            default: key = "ArrowDown"
            }
            var mods = ModifierState()
            if press.modifiers.contains(.shift) { mods.tap(.shift) }
            if press.modifiers.contains(.control) { mods.tap(.control) }
            if press.modifiers.contains(.option) { mods.tap(.option) }
            if press.modifiers.contains(.command) { mods.tap(.command) }
            controller.sendBytes(TerminalKeyEncoder.encode(key: key, mods: mods))
            return .handled
        }
        .sheet(isPresented: $showSwitcher, onDismiss: { terminalFocused = true }) {
            sessionSwitcherSheet
        }
        .onAppear {
            ReflexTerminalFonts.registerBundledFontsIfNeeded()
            terminalFocused = true
            keyDeck.frontmostApp = .claudeTerminal
            controller.attach(pane: agent.pane, store: store)
        }
        .onChange(of: agent.pane) { _, newPane in
            showKeyDeck = false
            controller.attach(pane: newPane, store: store)
        }
        .onChange(of: store.optimisticEchoEnabled) { _, enabled in
            controller.setOptimisticEchoEnabled(enabled)
        }
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("reflex.e2e.termType"))) { note in
            if let text = note.userInfo?["text"] as? String {
                controller.sendBytes(text)
            }
        }
        .onDisappear {
            toastTask?.cancel()
            controller.detach()
        }
    }

    // MARK: - Header

    private var terminalHeader: some View {
        let fg: SwiftUI.Color = isLightTheme ? SwiftUI.Color(hex: 0x1E2333) : .white
        let fgMuted: SwiftUI.Color = isLightTheme ? SwiftUI.Color(hex: 0x1E2333).opacity(0.62) : .white.opacity(0.62)
        let headerBg: SwiftUI.Color = isLightTheme ? SwiftUI.Color.black.opacity(0.05) : SwiftUI.Color.black.opacity(0.32)
        let cur = liveAgent
        let baseKind = HarnessIdentity.baseKind(cur.kind)
        let statusWord = HarnessIdentity.statusWord(cur.status)

        return HStack(spacing: 8) {
            if let onBack {
                Button(action: onBack) {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 14.5, weight: .semibold))
                        .frame(width: 30, height: 30)
                        .background(fg.opacity(0.08), in: Circle())
                }
                .foregroundStyle(fg)
                .buttonStyle(Pressable())
                .accessibilityLabel("Back to Agents")
            }

            Button {
                MeniscusHaptics.shared.keyTap()
                showSwitcher = true
            } label: {
                HStack(spacing: 8) {
                    HarnessLogoBadge(
                        kind: cur.kind,
                        size: 26,
                        monochromeTint: isLightTheme ? SwiftUI.Color(hex: 0x1E2333) : .white
                    )

                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 4) {
                            Text(cur.title.isEmpty ? cur.name : cur.title)
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(fg)
                                .lineLimit(1)
                            if store.state.railAgents.count > 1 {
                                Image(systemName: "chevron.up.chevron.down")
                                    .font(.system(size: 9, weight: .semibold))
                                    .foregroundStyle(fgMuted)
                            }
                        }

                        HStack(spacing: 5) {
                            AgentBead(status: cur.status, size: 6.5)
                            Text("\(baseKind.isEmpty ? cur.kind : baseKind) · \(cur.folder) · \(statusWord)\(cur.remote ? " · \(cur.machine)" : "")")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(fgMuted)
                                .lineLimit(1)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Button {
                MeniscusHaptics.shared.keyTap()
                withAnimation(Motion.pick(Motion.swap, reduce: reduce)) {
                    showKeyDeck.toggle()
                }
            } label: {
                Image(systemName: showKeyDeck ? "keyboard.chevron.compact.down" : "keyboard")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(showKeyDeck ? Tone.working : fg.opacity(0.84))
                    .frame(width: 30, height: 30)
                    .background(
                        (showKeyDeck ? Tone.working.opacity(0.16) : fg.opacity(0.06)),
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                    )
            }
            .buttonStyle(Pressable())
            .accessibilityLabel(showKeyDeck ? "Hide KeyDeck" : "Show KeyDeck")

            Menu {
                Menu("Theme") {
                    Button {
                        store.selectTerminalTheme(named: ReflexTerminalThemes.autoName)
                    } label: {
                        Label("Auto", systemImage: store.terminalThemeName == ReflexTerminalThemes.autoName ? "checkmark" : "circle.lefthalf.filled")
                    }
                    Divider()
                    ForEach(ReflexTerminalThemes.allThemes) { theme in
                        Button {
                            store.selectTerminalTheme(named: theme.name)
                        } label: {
                            Label(
                                theme.name,
                                systemImage: store.terminalThemeName == theme.name ? "checkmark" : "paintpalette"
                            )
                        }
                    }
                }

                Menu("Font Size (\(Int(store.terminalFontSize.rounded()))pt)") {
                    Button {
                        store.terminalFontSize = max(9.0, store.terminalFontSize - 1.0)
                    } label: {
                        Label("Smaller (−)", systemImage: "textformat.size.smaller")
                    }
                    Button {
                        store.terminalFontSize = min(22.0, store.terminalFontSize + 1.0)
                    } label: {
                        Label("Larger (+)", systemImage: "textformat.size.larger")
                    }
                }

                Toggle(isOn: $store.scaleObserver) {
                    Label("Scale Mac-sized Terminal", systemImage: "arrow.up.left.and.arrow.down.right")
                }

                if controller.ownership.macOpen && controller.ownership.owns {
                    Button {
                        controller.requestRelease()
                        showToast("Released size to Mac")
                    } label: {
                        Label("Release Size to Mac", systemImage: "macwindow.on.rectangle")
                    }
                }

                if !controller.urls.isEmpty {
                    Menu("Open Link (\(controller.urls.count))") {
                        ForEach(controller.urls) { link in
                            Button(link.url) {
                                if let parsed = URL(string: link.url) {
                                    UIApplication.shared.open(parsed)
                                }
                            }
                        }
                    }
                }

                Divider()

                Button {
                    copyScreen()
                } label: {
                    Label("Copy Screen", systemImage: "doc.on.doc")
                }

                Button {
                    pasteClipboard()
                } label: {
                    Label("Paste Clipboard", systemImage: "doc.on.clipboard")
                }

                Button {
                    store.focusAgentOnMac(pane: cur.pane)
                    showToast("Focused on \(cur.remote ? cur.machine : store.serverName)")
                } label: {
                    Label("Show on Mac", systemImage: "macwindow")
                }

                Divider()

                Button(role: .destructive) {
                    store.closeAgent(pane: cur.pane)
                    onBack?()
                } label: {
                    Label("Close Session", systemImage: "xmark.circle")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(fg.opacity(0.88))
                    .frame(width: 30, height: 30)
                    .background(fg.opacity(0.07), in: Circle())
            }
            .accessibilityLabel("Terminal options")
        }
        .padding(.horizontal, 12)
        .frame(height: 48)
        .background(headerBg)
    }

    // MARK: - Terminal Canvas + Exact Cell-Grid Echo Overlay + Mac Observer Scaling

    private var terminalCanvas: some View {
        GeometryReader { geo in
            let ptyCols = max(20, controller.ownership.ptyCols)
            let ptyRows = max(5, controller.ownership.ptyRows)
            let baseCellW = max(5.0, controller.cellSize.width)
            let baseCellH = max(10.0, controller.cellSize.height)
            let macContentWidth = CGFloat(ptyCols) * baseCellW
            let macContentHeight = CGFloat(ptyRows) * baseCellH
            let needsMacFit = isObservingMac && macContentWidth > geo.size.width

            ZStack(alignment: .topLeading) {
                if needsMacFit && store.scaleObserver {
                    // Scale wider Mac-sized PTY cleanly into phone viewport without taking its size
                    let scale = min(1.0, geo.size.width / max(1, macContentWidth))
                    let scaledH = max(geo.size.height, macContentHeight * scale)
                    terminalGridWithOverlay(width: macContentWidth, height: max(geo.size.height / scale, macContentHeight))
                        .scaleEffect(scale, anchor: .topLeading)
                        .frame(width: geo.size.width, height: min(geo.size.height, scaledH), alignment: .topLeading)
                        .clipped()
                } else if needsMacFit && !store.scaleObserver {
                    // Pan 1:1 horizontally across the Mac-sized terminal
                    ScrollView(.horizontal, showsIndicators: true) {
                        terminalGridWithOverlay(width: macContentWidth, height: geo.size.height)
                    }
                    .horizontalEdgeFade(width: 20)
                } else {
                    terminalGridWithOverlay(width: geo.size.width, height: geo.size.height)
                }

                // Floating "Mac · C×R [Fit to phone]" observer pill when viewing a Mac-owned PTY
                if isObservingMac {
                    VStack {
                        HStack(spacing: 8) {
                            Image(systemName: "desktopcomputer")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Tone.remote)
                            Text("Mac · \(ptyCols)×\(ptyRows)")
                                .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                .foregroundStyle(.white)
                            Button {
                                MeniscusHaptics.shared.modifierToggle()
                                controller.requestTakeover()
                                showToast("Fitted terminal to phone")
                            } label: {
                                Text("Fit to phone")
                                    .font(.system(size: 11, weight: .bold))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 9)
                                    .frame(height: 24)
                                    .background(Tone.keyPressedGlow, in: Capsule())
                            }
                            .buttonStyle(Pressable())
                        }
                        .padding(.leading, 11)
                        .padding(.trailing, 5)
                        .frame(height: 32)
                        .meniscusGlassCapsule(tint: Color.black.opacity(0.55))
                        .padding(.top, 8)
                        Spacer()
                    }
                    .frame(maxWidth: .infinity)
                    .transition(.opacity.combined(with: .move(edge: .top)))
                }

                // Subtle top toast feedback (Copy screen, Paste, Show on Mac, Fit to phone)
                if let toastText {
                    VStack {
                        Text(toastText)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .meniscusGlassCapsule(tint: Color.black.opacity(0.55))
                            .padding(.top, isObservingMac ? 46 : 8)
                        Spacer()
                    }
                    .frame(maxWidth: .infinity)
                    .transition(.opacity.combined(with: .move(edge: .top)))
                    .allowsHitTesting(false)
                }
            }
            .animation(Motion.micro, value: toastText)
            .animation(Motion.micro, value: isObservingMac)
        }
    }

    private func terminalGridWithOverlay(width: CGFloat, height: CGFloat) -> some View {
        ZStack(alignment: .topLeading) {
            SwiftTermUIViewRepresentable(
                theme: activeTheme,
                fontSize: store.terminalFontSize,
                controller: controller
            )
            .frame(width: width, height: height)

            // Exact cell-grid Rust OptimisticEchoEngine overlay (ZERO floating bottom pill!)
            if store.optimisticEchoEnabled,
               let overlay = controller.echoOverlay,
               !overlay.suppressed {
                EchoOverlayCellView(
                    overlay: overlay,
                    cellSize: controller.cellSize,
                    fontSize: store.terminalFontSize,
                    theme: activeTheme
                )
                .allowsHitTesting(false)
            }
        }
        .frame(width: width, height: height, alignment: .topLeading)
        .contentShape(Rectangle())
        .onTapGesture { location in
            if let url = controller.urlAt(point: location) {
                MeniscusHaptics.shared.keyTap()
                UIApplication.shared.open(url)
            } else if !showKeyDeck && controller.isEditor(at: location) {
                withAnimation(Motion.pick(Motion.enter, reduce: reduce)) { showKeyDeck = true }
            }
        }
    }

    // MARK: - Session Switcher

    private var sessionSwitcherSheet: some View {
        let nodes = AgentTreeBuilder.build(from: store.state.railAgents)
        return NavigationStack {
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(Array(nodes.enumerated()), id: \.element.id) { idx, node in
                        let ag = node.agent
                        let active = ag.pane == agent.pane
                        let prof = HarnessIdentity.profileName(for: ag)
                        Button {
                            MeniscusHaptics.shared.keyTap()
                            showSwitcher = false
                            store.selectedAgentPane = ag.pane
                            onSelectAgent?(ag)
                        } label: {
                            HStack(spacing: 10) {
                                if node.depth > 0 {
                                    Text("↳")
                                        .font(.system(size: 12.5, weight: .medium))
                                        .foregroundStyle(.secondary.opacity(0.65))
                                        .padding(.leading, CGFloat(node.depth - 1) * 12)
                                }
                                AgentBead(status: ag.status, size: 8)
                                HarnessLogoBadge(kind: ag.kind, size: 26)
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 5) {
                                        Text(ag.title.isEmpty ? ag.name : ag.title)
                                            .font(.system(size: 14, weight: .semibold))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                        if !prof.isEmpty {
                                            ProfileBadgePill(kind: ag.kind, profile: prof)
                                        }
                                        if ag.remote {
                                            MachineBadgePill(machine: ag.machine)
                                        }
                                    }
                                    Text("\(HarnessIdentity.baseKind(ag.kind)) · \(ag.folder) · \(HarnessIdentity.statusWord(ag.status))")
                                        .font(.system(size: 12))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Spacer()
                                if active {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 13, weight: .bold))
                                        .foregroundStyle(Tone.working)
                                }
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 11)
                            .background(active ? Tone.working.opacity(0.10) : Color.clear)
                        }
                        .buttonStyle(.plain)

                        if idx < nodes.count - 1 {
                            Divider().opacity(0.35).padding(.leading, 14)
                        }
                    }
                }
                .meniscusContentCard(radius: 16)
                .padding(16)
            }
            .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
            .navigationTitle("Switch Agent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { showSwitcher = false }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    // MARK: - Actions

    private func copyScreen() {
        MeniscusHaptics.shared.keyTap()
        Task {
            let text = await store.fetchTerminalSnapshotText(pane: agent.pane)
            if !text.isEmpty {
                UIPasteboard.general.string = text
                showToast("Copied terminal screen")
            } else {
                showToast("Nothing to copy yet")
            }
        }
    }

    private func pasteClipboard() {
        guard let text = UIPasteboard.general.string, !text.isEmpty else {
            showToast("Clipboard is empty")
            return
        }
        MeniscusHaptics.shared.keyTap()
        controller.sendBytes(text)
        showToast("Pasted from clipboard")
    }

    private func showToast(_ message: String) {
        toastTask?.cancel()
        toastText = message
        toastTask = Task {
            try? await Task.sleep(for: .seconds(1.8))
            if !Task.isCancelled {
                toastText = nil
            }
        }
    }

    private func handleTerminalKeyDeck(_ event: KeyDeckOutputEvent) {
        switch event {
        case .terminalBytes(let bytes):
            controller.sendBytes(bytes)
        case .commitDictationText(let text, let pressReturn):
            controller.sendBytes(text + (pressReturn ? "\r" : ""))
        case .dismissKeyboard, .switchToTrackpad:
            withAnimation(Motion.pick(Motion.exit, reduce: reduce)) { showKeyDeck = false }
        case .desktopKey, .desktopMedia:
            break
        }
    }
}

// MARK: - Exact Cell-Grid Optimistic Echo Overlay View

private struct EchoOverlayCellView: View {
    let overlay: TerminalEchoOverlay
    let cellSize: CGSize
    let fontSize: Double
    let theme: TermTheme

    var body: some View {
        let cellW = max(5.0, cellSize.width)
        let cellH = max(10.0, cellSize.height)
        let originX = CGFloat(overlay.col) * cellW
        let originY = CGFloat(overlay.row) * cellH
        let spanCols = max(overlay.clearCols, overlay.text.count + (overlay.showCaret ? 1 : 0))
        let clearWidth = CGFloat(max(1, spanCols)) * cellW
        let bg = Color(hex: overlay.bgHex ?? theme.background)
        let fg = Color(hex: theme.foreground)
        let caretColor = Color(hex: theme.cursor)

        ZStack(alignment: .topLeading) {
            // Erase background for predicted & backspaced columns
            Rectangle()
                .fill(bg)
                .frame(width: clearWidth, height: cellH)

            // Predicted characters aligned directly to terminal cell columns
            if !overlay.text.isEmpty {
                HStack(spacing: 0) {
                    ForEach(Array(overlay.text.enumerated()), id: \.offset) { _, ch in
                        Text(String(ch))
                            .font(Font(ReflexTerminalFonts.monoFont(size: CGFloat(fontSize), weight: .regular)))
                            .foregroundStyle(fg.opacity(0.92))
                            .frame(width: cellW, height: cellH, alignment: .leading)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    Rectangle()
                        .fill(Tone.working.opacity(0.45))
                        .frame(width: CGFloat(overlay.text.count) * cellW, height: 1)
                }
            }

            // Caret at end of predicted span
            if overlay.showCaret {
                Rectangle()
                    .fill(caretColor.opacity(0.88))
                    .frame(width: max(2.0, min(cellW, 7.0)), height: cellH)
                    .offset(x: CGFloat(overlay.text.count) * cellW)
            }
        }
        .offset(x: originX, y: originY)
        .accessibilityIdentifier("terminal-echo-overlay")
    }
}

// MARK: - SwiftTerm UIKit TerminalView Bridge

public final class ReflexTerminalUIView: SwiftTerm.TerminalView {
    /// Suppress system software keyboard so Reflex KeyDeck owns the bottom glass tray.
    public var allowSystemSoftKeyboard = false
    public override var canBecomeFirstResponder: Bool { allowSystemSoftKeyboard }

    public func measuredCellSize() -> CGSize {
        // Exact match with SwiftTerm's AppleTerminalView.computeFontDimensions():
        // ceil((ascent + descent + leading) * lineSpacing) and single-cell "W" width.
        let f = font
        let ct = f as CTFont
        let h = ceil((CTFontGetAscent(ct) + CTFontGetDescent(ct) + CTFontGetLeading(ct)) * lineSpacing)
        let attr = NSAttributedString(string: "W", attributes: [.font: f])
        let line = CTLineCreateWithAttributedString(attr)
        let w = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        return CGSize(width: max(5, w), height: max(10, h))
    }
}

private struct SwiftTermUIViewRepresentable: UIViewRepresentable {
    let theme: TermTheme
    let fontSize: Double
    let controller: MobileTerminalController

    func makeCoordinator() -> Coordinator {
        Coordinator(controller: controller)
    }

    func makeUIView(context: Context) -> ReflexTerminalUIView {
        let tv = ReflexTerminalUIView(frame: .zero)
        tv.changeScrollback(5000)
        // Match the xterm.js default in frontend/runtime/term.ts.
        tv.lineSpacing = 1.24
        tv.terminalDelegate = context.coordinator
        tv.inputAccessoryView = nil
        applyTheme(theme, fontSize: fontSize, to: tv)
        controller.terminalView = tv
        Task { @MainActor in controller.refreshMeasuredCellSize() }
        return tv
    }

    func updateUIView(_ uiView: ReflexTerminalUIView, context: Context) {
        applyTheme(theme, fontSize: fontSize, to: uiView)
        Task { @MainActor in
            controller.refreshMeasuredCellSize()
        }
    }

    private func applyTheme(_ t: TermTheme, fontSize: Double, to tv: ReflexTerminalUIView) {
        let cascaded = ReflexTerminalFonts.monoFont(size: CGFloat(fontSize), weight: .regular)
        if tv.font != cascaded {
            tv.font = cascaded
        }
        tv.nativeBackgroundColor = uiColor(hex: t.background)
        tv.nativeForegroundColor = uiColor(hex: t.foreground)
        tv.caretColor = uiColor(hex: t.cursor)
        tv.selectedTextBackgroundColor = uiColor(hex: t.selection)
        let ansiColors = t.palette.map { hex -> SwiftTerm.Color in
            let (r, g, b) = MeniscusHex.components(hex)
            return SwiftTerm.Color(red: UInt16(r * 65535), green: UInt16(g * 65535), blue: UInt16(b * 65535))
        }
        if ansiColors.count == 16 {
            tv.installColors(ansiColors)
        }
    }

    private func uiColor(hex: String) -> UIColor {
        let (r, g, b) = MeniscusHex.components(hex)
        return UIColor(red: CGFloat(r), green: CGFloat(g), blue: CGFloat(b), alpha: 1)
    }

    final class Coordinator: NSObject, TerminalViewDelegate {
        let controller: MobileTerminalController

        init(controller: MobileTerminalController) {
            self.controller = controller
        }

        func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
            Task { @MainActor in
                controller.sendResize(cols: newCols, rows: newRows)
            }
        }

        func setTerminalTitle(source: TerminalView, title: String) {}
        func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}

        func send(source: TerminalView, data: ArraySlice<UInt8>) {
            if let s = String(bytes: data, encoding: .utf8) {
                Task { @MainActor in
                    controller.sendBytes(s)
                }
            }
        }

        func scrolled(source: TerminalView, position: Double) {
            Task { @MainActor in
                guard let view = controller.terminalView, source === view else { return }
                let term = view.getTerminal()
                let total = Int((view.contentSize.height / view.measuredCellSize().height).rounded())
                let offset = max(0, total - term.rows - term.getTopVisibleRow())
                if offset != controller.scrollOffset { controller.setScrollOffset(UInt32(offset)) }
            }
        }

        func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
            if let url = URL(string: link) {
                Task { @MainActor in UIApplication.shared.open(url) }
            }
        }

        func clipboardCopy(source: TerminalView, content: Data) {
            if let s = String(data: content, encoding: .utf8) {
                UIPasteboard.general.string = s
            }
        }

        func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
    }
}
