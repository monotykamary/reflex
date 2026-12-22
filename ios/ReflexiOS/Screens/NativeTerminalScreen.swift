import ReflexShared
import SwiftTerm
import SwiftUI
import UIKit

// Native SwiftTerm Terminal Screen wired to /ws/term + Reflex KeyDeck (Terminal Mode)
// + lightweight optimistic echo + automatic 90° Clamshell split across the 14pt hinge dead zone!

@MainActor
public final class MobileTerminalController: ObservableObject {
    @Published public var connected = false
    @Published public var ownerLabel: String = "owning"
    @Published public var optimisticLine: String = ""
    @Published public var cols: Int = 80
    @Published public var rows: Int = 24

    public weak var terminalView: ReflexTerminalUIView?
    private var socket: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var inputSeq: Int = 0
    private var isDemoMode: Bool = true
    private var demoInputBuffer: String = ""

    public init() {}

    public func attach(pane: String, store: ReflexMobileStore) {
        detach()
        isDemoMode = store.isDemoMode
        if store.isDemoMode {
            connected = true
            ownerLabel = "demo"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
                self?.terminalView?.feed(text: DemoFixtures.demoTerminalTranscript)
            }
            return
        }

        guard let ws = store.makeTerminalSocket(pane: pane, cols: cols, rows: rows) else { return }
        socket = ws
        ws.resume()
        connected = true

        receiveTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let ws = self.socket else { return }
                do {
                    let message = try await ws.receive()
                    switch message {
                    case .data(let bytes):
                        self.optimisticLine = ""
                        let arr = Array(bytes)
                        self.terminalView?.feed(byteArray: arr[...])
                    case .string(let text):
                        self.handleJSONMessage(text)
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
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        connected = false
    }

    public func sendBytes(_ text: String, optimisticEcho: Bool) {
        if isDemoMode {
            handleDemoTerminalInput(text)
            return
        }

        if optimisticEcho && !text.hasPrefix("\u{1B}") {
            if text == "\r" || text == "\n" {
                optimisticLine = ""
            } else if text == "\u{7F}" {
                if !optimisticLine.isEmpty { optimisticLine.removeLast() }
            } else {
                optimisticLine.append(text)
            }
        }

        inputSeq += 1
        let payload: [String: Any] = ["type": "input", "seq": inputSeq, "data": text]
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let str = String(data: data, encoding: .utf8) {
            socket?.send(.string(str)) { _ in }
        }
    }

    public func sendResize(cols: Int, rows: Int) {
        self.cols = max(20, cols)
        self.rows = max(8, rows)
        guard !isDemoMode else { return }
        let payload: [String: Any] = ["type": "resize", "cols": self.cols, "rows": self.rows]
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let str = String(data: data, encoding: .utf8) {
            socket?.send(.string(str)) { _ in }
        }
    }

    private func handleJSONMessage(_ raw: String) {
        guard let data = raw.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String else { return }
        if type == "state", let mode = json["mode"] as? String {
            ownerLabel = mode
        }
    }

    private func handleDemoTerminalInput(_ text: String) {
        guard let tv = terminalView else { return }
        if text == "\r" || text == "\n" {
            tv.feed(text: "\r\n")
            let cmd = demoInputBuffer.trimmingCharacters(in: .whitespacesAndNewlines)
            demoInputBuffer = ""
            if cmd == "/clear" {
                tv.feed(text: "\u{1B}[2J\u{1B}[H\u{1B}[38;2;122;162;247m❯\u{1B}[0m ")
            } else if !cmd.isEmpty {
                tv.feed(text: "\u{1B}[38;2;158;206;106m✓\u{1B}[0m Running \u{1B}[1m\(cmd)\u{1B}[0m on Mac Studio…\r\n\u{1B}[38;2;122;162;247m❯\u{1B}[0m ")
            } else {
                tv.feed(text: "\u{1B}[38;2;122;162;247m❯\u{1B}[0m ")
            }
        } else if text == "\u{7F}" {
            if !demoInputBuffer.isEmpty {
                demoInputBuffer.removeLast()
                tv.feed(text: "\u{08} \u{08}")
            }
        } else if text == "\u{03}" {
            demoInputBuffer = ""
            tv.feed(text: "^C\r\n\u{1B}[38;2;122;162;247m❯\u{1B}[0m ")
        } else if !text.hasPrefix("\u{1B}") {
            demoInputBuffer.append(text)
            tv.feed(text: text)
        }
    }
}

public struct NativeTerminalScreen: View {
    public let agent: AgentInfo
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var onBack: (() -> Void)?

    @StateObject private var controller = MobileTerminalController()
    @State private var showKeyDeck = true
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce

    public init(
        agent: AgentInfo,
        store: ReflexMobileStore,
        postureEngine: DuoPostureEngine,
        keyDeck: KeyDeckState,
        speech: KeyDeckSpeechEngine,
        onBack: (() -> Void)? = nil
    ) {
        self.agent = agent
        self.store = store
        self.postureEngine = postureEngine
        self.keyDeck = keyDeck
        self.speech = speech
        self.onBack = onBack
    }

    private var geo: PostureGeometry { postureEngine.geometry }
    private var isClamshell: Bool { geo.posture == .clamshell }
    private var activeTheme: TermTheme { store.resolvedTerminalTheme(for: scheme) }
    private var isLightTheme: Bool { !activeTheme.isDark }

    public var body: some View {
        GeometryReader { proxy in
            let size = proxy.size
            VStack(spacing: 0) {
                // Compact Terminal Top Header
                terminalHeader

                if isClamshell {
                    // 90° Clamshell Terminal Laptop: Top SwiftTerm + 14pt Hinge Dead Zone + Bottom 6-Row KeyDeck
                    let dead = max(MeniscusMetrics.hingeCreaseDeadZone, geo.hingeCreaseHeight)
                    let topH = max(120, geo.clamshellTopHeight - 44)
                    let bottomH = max(180, size.height - topH - 44 - dead)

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
                        onOutput: handleTerminalKeyDeck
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
                    } else {
                        HStack {
                            Spacer()
                            Button {
                                withAnimation(Motion.pick(Motion.enter, reduce: reduce)) { showKeyDeck = true }
                            } label: {
                                Label("KeyDeck", systemImage: "keyboard")
                                    .font(.system(size: 13, weight: .semibold))
                                    .padding(.horizontal, 14)
                                    .frame(height: 36)
                                    .meniscusGlassCapsule(interactive: true)
                            }
                            .buttonStyle(Pressable())
                            .padding(.trailing, 14)
                            .padding(.bottom, 10)
                        }
                    }
                }
            }
            .background(Color(hex: activeTheme.background).ignoresSafeArea())
        }
        .onAppear {
            keyDeck.frontmostApp = .claudeTerminal
            controller.attach(pane: agent.pane, store: store)
        }
        .onChange(of: agent.pane) { _, newPane in
            controller.attach(pane: newPane, store: store)
        }
        .onDisappear {
            controller.detach()
        }
    }

    private var terminalHeader: some View {
        let fg: SwiftUI.Color = isLightTheme ? SwiftUI.Color(hex: 0x1E2333) : .white
        let fgMuted: SwiftUI.Color = isLightTheme ? SwiftUI.Color(hex: 0x1E2333).opacity(0.62) : .white.opacity(0.62)
        let headerBg: SwiftUI.Color = isLightTheme ? SwiftUI.Color.black.opacity(0.05) : SwiftUI.Color.black.opacity(0.32)
        return HStack(spacing: 10) {
            if let onBack {
                Button(action: onBack) {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 14, weight: .semibold))
                        .frame(width: 30, height: 30)
                        .background(fg.opacity(0.08), in: Circle())
                }
                .foregroundStyle(fg)
            }

            AgentBead(status: agent.status, size: 8)
            VStack(alignment: .leading, spacing: 1) {
                Text(agent.title.isEmpty ? agent.name : agent.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(fg)
                    .lineLimit(1)
                Text("\(agent.spec) · \(agent.place)")
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(fgMuted)
                    .lineLimit(1)
            }

            Spacer()

            // Shared Move Button from ReflexShared
            SharedMoveButton(tint: fg.opacity(0.85)) {
                Button("Move to reflex-mac-build (Instabox)") {
                    store.statusMessage = "Queued move of \(agent.spec) to reflex-mac-build"
                }
                Button("Move to MacBook Pro 16\"") {
                    store.statusMessage = "Queued move of \(agent.spec) to MacBook Pro"
                }
            }

            Menu {
                Button {
                    store.followSystemTerminalTheme = true
                } label: {
                    Label("Follow System", systemImage: store.followSystemTerminalTheme ? "checkmark" : "circle.lefthalf.filled")
                }
                Divider()
                ForEach(TermTheme.builtIn) { theme in
                    Button {
                        store.followSystemTerminalTheme = false
                        store.selectedTheme = theme
                    } label: {
                        Label(theme.name, systemImage: (!store.followSystemTerminalTheme && store.selectedTheme.name == theme.name) ? "checkmark" : "paintpalette")
                    }
                }
            } label: {
                Image(systemName: "paintpalette")
                    .font(.system(size: 13.5))
                    .foregroundStyle(fg.opacity(0.85))
                    .frame(width: 30, height: 30)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 44)
        .background(headerBg)
    }

    private var terminalCanvas: some View {
        ZStack(alignment: .bottomLeading) {
            SwiftTermUIViewRepresentable(
                theme: activeTheme,
                fontSize: store.terminalFontSize,
                controller: controller,
                optimisticEcho: store.optimisticEchoEnabled
            )

            // Subtle optimistic echo pill when typing on high-latency remote links
            if store.optimisticEchoEnabled && !controller.optimisticLine.isEmpty {
                Text(controller.optimisticLine)
                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .meniscusGlassCapsule(tint: Tone.working.opacity(0.28))
                    .padding(10)
            }
        }
    }

    private func handleTerminalKeyDeck(_ event: KeyDeckOutputEvent) {
        switch event {
        case .terminalBytes(let bytes):
            controller.sendBytes(bytes, optimisticEcho: store.optimisticEchoEnabled)
        case .commitDictationText(let text, let pressReturn):
            controller.sendBytes(text + (pressReturn ? "\r" : ""), optimisticEcho: store.optimisticEchoEnabled)
        case .dismissKeyboard, .switchToTrackpad:
            withAnimation(Motion.pick(Motion.exit, reduce: reduce)) { showKeyDeck = false }
        case .desktopKey, .desktopMedia:
            break
        }
    }
}

// MARK: - SwiftTerm UIKit TerminalView Bridge

public final class ReflexTerminalUIView: SwiftTerm.TerminalView {
    /// Suppress system software keyboard so Reflex KeyDeck owns the bottom glass tray.
    public var allowSystemSoftKeyboard = false
    public override var canBecomeFirstResponder: Bool { allowSystemSoftKeyboard }
}

private struct SwiftTermUIViewRepresentable: UIViewRepresentable {
    let theme: TermTheme
    let fontSize: Double
    let controller: MobileTerminalController
    let optimisticEcho: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(controller: controller, optimisticEcho: optimisticEcho)
    }

    func makeUIView(context: Context) -> ReflexTerminalUIView {
        let tv = ReflexTerminalUIView(frame: .zero)
        tv.terminalDelegate = context.coordinator
        tv.inputAccessoryView = nil
        applyTheme(theme, fontSize: fontSize, to: tv)
        controller.terminalView = tv
        return tv
    }

    func updateUIView(_ uiView: ReflexTerminalUIView, context: Context) {
        context.coordinator.optimisticEcho = optimisticEcho
        applyTheme(theme, fontSize: fontSize, to: uiView)
    }

    private func applyTheme(_ t: TermTheme, fontSize: Double, to tv: ReflexTerminalUIView) {
        tv.font = UIFont.monospacedSystemFont(ofSize: CGFloat(fontSize), weight: .regular)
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
        var optimisticEcho: Bool

        init(controller: MobileTerminalController, optimisticEcho: Bool) {
            self.controller = controller
            self.optimisticEcho = optimisticEcho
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
                    controller.sendBytes(s, optimisticEcho: optimisticEcho)
                }
            }
        }

        func scrolled(source: TerminalView, position: Double) {}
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
