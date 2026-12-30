import Combine
import ReflexShared
import SwiftUI
import WebKit

enum PairedRoute: Equatable {
    case feed, desktops, terminal(String), new(String?), palette

    var surface: String {
        switch self {
        case .feed: return "feed"
        case .desktops: return "desktops"
        case .terminal: return "terminal"
        case .new: return "new"
        case .palette: return "palette"
        }
    }

    func url(base: String, preferences: [String: Any], classic: Bool = false) -> URL? {
        guard var parts = URLComponents(string: base), parts.host != nil,
              parts.scheme == "http" || parts.scheme == "https", parts.user == nil, parts.password == nil,
              let data = try? JSONSerialization.data(withJSONObject: preferences, options: .sortedKeys) else { return nil }
        parts.path = "/"
        parts.fragment = self == .feed || self == .desktops || self == .palette ? surface : nil
        parts.query = nil
        guard !classic else { return parts.url }
        var query = [URLQueryItem(name: "terminalPrefs", value: String(decoding: data, as: UTF8.self))]
        if case .terminal(let pane) = self {
            guard let encoded = pane.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { return nil }
            parts.percentEncodedFragment = "terminal/" + encoded
        } else {
            query.append(URLQueryItem(name: "reflexHost", value: surface))
            if case .new(let profile?) = self { query.append(URLQueryItem(name: "profile", value: profile)) }
        }
        parts.queryItems = query
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return parts.url
    }
}

enum DesktopPresentation: Equatable {
    case closed, inline, fullscreen

    mutating func setStreaming(_ streaming: Bool) {
        if !streaming { self = .closed }
        else if self == .closed { self = .fullscreen }
    }

    mutating func toggleFullscreen() {
        guard self != .closed else { return }
        self = self == .fullscreen ? .inline : .fullscreen
    }

    @MainActor
    func updateIndicators(on scrollView: UIScrollView) {
        // Hide only the host indicators. WebKit still needs its scroll gesture
        // recognizers to deliver trackpad wheel events to the remote desktop.
        scrollView.showsHorizontalScrollIndicator = self == .closed
        scrollView.showsVerticalScrollIndicator = self == .closed
    }
}

/// Formats the `reflex:native-posture` bridge script dispatched into live WKWebViews
/// without triggering any reload. Normalizes `.unfoldedFlat` to `"landscape"` so the
/// voxl overlay's `PostureName` contract matches, and uses a SINGLE posture delivery path
/// (`window.__reflexNativePosture(d)` when present, otherwise `reflex:native-posture` event)
/// so posture is never delivered twice.
public struct NativePostureBridgePayload: Equatable, Sendable {
    public let posture: String
    public let aspect: Double
    public let hingeAngle: Double?
    public let transition: String

    public init(posture: DevicePosture, aspect: CGFloat, hingeAngle: Double?, transition: String) {
        self.posture = Self.normalizedPostureName(posture)
        self.aspect = (Double(aspect) * 1000.0).rounded() / 1000.0
        self.hingeAngle = hingeAngle
        self.transition = transition
    }

    public static func normalizedPostureName(_ posture: DevicePosture) -> String {
        switch posture {
        case .unfoldedFlat:
            return "landscape"
        case .foldedCover, .clamshell, .regularPortrait, .landscapeSlab:
            return posture.rawValue
        }
    }

    public func javascript() -> String {
        let postureJSON = Self.jsonString(posture)
        let transitionJSON = Self.jsonString(transition)
        let angleLiteral: String = hingeAngle.map { String(format: "%.2f", $0) } ?? "null"
        let detail = "{posture:\(postureJSON),aspect:\(aspect),hingeAngle:\(angleLiteral),transition:\(transitionJSON)}"
        return "(function(d){window.__reflexLastNativePosture=d;if(typeof window.__reflexNativePosture==='function')window.__reflexNativePosture(d);else window.dispatchEvent(new CustomEvent('reflex:native-posture',{detail:d}));})(\(detail));"
    }

    static func jsonString(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let raw = String(data: data, encoding: .utf8),
              raw.count >= 2 else { return "\"\"" }
        return String(raw.dropFirst().dropLast())
    }
}

/// Pure, testable parsers for desktop WebKit bridge responses and lock/unlock events.
public enum DesktopBridgeEventParser {
    /// Returns true ONLY when JS explicitly confirmed `{ ok: true }` (or boolean `true`) with no error.
    public static func didConfirmDesktopOpen(result: Any?, error: Error?) -> Bool {
        guard error == nil else { return false }
        if let dict = result as? [String: Any] {
            return (dict["ok"] as? Bool) == true
        }
        return false
    }

    public static func lockedValue(from payload: [String: Any]) -> Bool? {
        if let locked = payload["locked"] as? Bool { return locked }
        if let hostLocked = payload["hostLocked"] as? Bool { return hostLocked }
        return nil
    }

    public static func isUnlockRequest(_ payload: [String: Any]) -> Bool {
        for key in ["event", "action", "type"] {
            if (payload[key] as? String) == "unlock-request" {
                return true
            }
        }
        return false
    }
}

/// Live surfaces share the paired Mac’s website data and a session-only cookie.
struct PairedWebScreen: View {
    let route: PairedRoute
    @ObservedObject var store: ReflexMobileStore
    @ObservedObject var keyDeck: KeyDeckState
    var postureEngine: DuoPostureEngine? = nil
    var pendingDesktopOpenID: String? = nil
    var unlockFocusToken: Int = 0
    var terminalSelection: Int? = nil
    var split = false
    var onExit: () -> Void
    var onPane: (String) -> Void = { _ in }
    var onPresentation: (DesktopPresentation) -> Void = { _ in }
    var onConsumeDesktopOpen: (String) -> Void = { _ in }
    var onActiveDesktopChange: (String?) -> Void = { _ in }
    var onDesktopLockState: (String, Bool) -> Void = { _, _ in }
    var onDesktopUnlockRequest: (String) -> Void = { _ in }

    @Environment(\.colorScheme) private var scheme
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.scenePhase) private var phase
    @State private var failed = false
    @State private var classic = false

    var body: some View {
        VStack(spacing: 0) {
            if classic {
                HStack {
                    Button("Back", systemImage: "chevron.left", action: onExit)
                    Spacer()
                    Text("Classic web").foregroundStyle(.secondary)
                }.padding()
            }
            if failed || url == nil {
                ContentUnavailableView {
                    Label("Couldn’t open \(route.surface)", systemImage: "wifi.exclamationmark")
                } description: {
                    Text("Check your connection or update Reflex on your Mac.")
                } actions: {
                    Button("Retry") { failed = false; classic = false }
                    if !classic, url != nil, route != .palette {
                        Button("Open classic web") { failed = false; classic = true }
                    }
                    if !classic { Button("Back", action: onExit) }
                }
                .background(.regularMaterial)
            } else if let url {
                PairedWebView(url: url, route: route, dataStore: store.webDataStore,
                              token: store.serverToken, classic: classic, scheme: scheme,
                              foreground: isEnabled && phase == .active,
                              postureEngine: postureEngine,
                              pendingDesktopOpenID: pendingDesktopOpenID,
                              unlockFocusToken: unlockFocusToken,
                              terminalSelection: terminalSelection,
                              onExit: onExit, onPane: onPane, onPresentation: onPresentation,
                              onDeepLink: { store.handleDeepLink($0) },
                              onConsumeDesktopOpen: onConsumeDesktopOpen,
                              onActiveDesktopChange: onActiveDesktopChange,
                              onDesktopLockState: onDesktopLockState,
                              onDesktopUnlockRequest: onDesktopUnlockRequest) {
                    failed = true
                    onPresentation(.closed)
                    onActiveDesktopChange(nil)
                }
                .id(url)
            }
        }
    }

    private var url: URL? {
        route.url(base: store.serverURLString, preferences: [
            "appearance": store.appearanceMode.rawValue, "theme": store.terminalThemeName,
            "split": split,
            "stream": store.terminalStreamMode.rawValue, "font": store.terminalFontSize,
            "observer": store.scaleObserver, "echo": store.optimisticEchoEnabled,
            "scale": keyDeck.heightScale.rawValue, "haptics": keyDeck.hapticsEnabled,
            "flicks": keyDeck.showCornerFlicks, "uppercase": keyDeck.hardwareUppercaseClamshell,
            "preview": keyDeck.showKeyCallout, "repeat": keyDeck.keyRepeatEnabled,
        ], classic: classic)
    }
}

private extension UIView {
    var focusedTextInput: UIView? {
        if isFirstResponder && self is UITextInput { return self }
        for child in subviews {
            if let input = child.focusedTextInput { return input }
        }
        return nil
    }
}

/// iPadOS may swallow Shift+Return before WebKit dispatches keydown.
/// A matching key command consumes the chord instead of duplicating it in JS.
private class TerminalWebView: WKWebView {
    var showingTerminal = false {
        didSet { if showingTerminal != oldValue { UIMenuSystem.main.setNeedsRebuild() } }
    }

    override var keyCommands: [UIKeyCommand]? {
        guard showingTerminal, HardwareKeyboardPresence.shared.attached,
              (window?.focusedTextInput as? UITextInput)?.markedTextRange == nil else { return super.keyCommands }
        return ["\r", "\n"].map { input in
            let command = UIKeyCommand(input: input, modifierFlags: .shift, action: #selector(lineFeed))
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
    }

    @objc private func lineFeed() {
        guard showingTerminal, (window?.focusedTextInput as? UITextInput)?.markedTextRange == nil else { return }
        evaluateJavaScript("window.reflexTerminalInput?.('\\n')")
    }
}

/// iPadOS can consume arrow keys before a non-editable WKWebView gets keydown.
/// Return those keys to WebKit while a reply or an embedded terminal is active.
private final class FeedWebView: TerminalWebView {
    private static let arrows = [
        UIKeyCommand.inputUpArrow: "ArrowUp", UIKeyCommand.inputDownArrow: "ArrowDown",
        UIKeyCommand.inputLeftArrow: "ArrowLeft", UIKeyCommand.inputRightArrow: "ArrowRight",
    ]
    var editing = false { didSet { if editing != oldValue { UIMenuSystem.main.setNeedsRebuild() } } }

    override var keyCommands: [UIKeyCommand]? {
        guard !editing, !showingTerminal else { return super.keyCommands }
        return Self.arrows.keys.map { input in
            let command = UIKeyCommand(input: input, modifierFlags: [], action: #selector(navigate(_:)))
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
    }

    @objc private func navigate(_ command: UIKeyCommand) {
        guard !editing, !showingTerminal, let input = command.input, let key = Self.arrows[input] else { return }
        evaluateJavaScript("""
            if (!document.querySelector('dialog[open], #session.on')) {
                document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',
                    {key:'\(key)', bubbles:true, cancelable:true}));
            }
            """)
    }
}

private struct PairedWebView: UIViewRepresentable {
    @Environment(\.tabVisible) private var tabVisible
    @Environment(\.floatingMenuInset) private var menuInset
    let url: URL
    let route: PairedRoute
    let dataStore: WKWebsiteDataStore
    let token: String
    let classic: Bool
    let scheme: ColorScheme
    let foreground: Bool
    let postureEngine: DuoPostureEngine?
    let pendingDesktopOpenID: String?
    let unlockFocusToken: Int
    let terminalSelection: Int?
    let onExit: () -> Void
    let onPane: (String) -> Void
    let onPresentation: (DesktopPresentation) -> Void
    let onDeepLink: (ReflexDeepLink) -> Void
    let onConsumeDesktopOpen: (String) -> Void
    let onActiveDesktopChange: (String?) -> Void
    let onDesktopLockState: (String, Bool) -> Void
    let onDesktopUnlockRequest: (String) -> Void
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UIView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = dataStore
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        // HTML fullscreen adds a WebKit close button above the remote menu
        // bar. Only the embedded desktop uses the native fullscreen bridge.
        let desktop = route == .desktops && !classic
        config.preferences.isElementFullscreenEnabled = !desktop
        let coordinator = context.coordinator
        config.userContentController.add(coordinator, name: "reflexTerminal")
        if desktop { config.userContentController.add(coordinator, name: "reflexNative") }
        let web: WKWebView
        switch route {
        case .feed where !classic: web = FeedWebView(frame: .zero, configuration: config)
        case .terminal where !classic: web = TerminalWebView(frame: .zero, configuration: config)
        default: web = WKWebView(frame: .zero, configuration: config)
        }
        applyAppearance(to: web)
        // The first document can paint before its theme is applied. Keep the
        // SwiftUI canvas visible until the paired host reports readiness.
        if !classic && route != .palette { web.alpha = 0 }
        web.navigationDelegate = coordinator
        web.uiDelegate = coordinator
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        coordinator.start(web)
        if route == .palette || route == .feed || route == .desktops || route.surface == "terminal" {
            // WebKit can still expose a hidden page to VoiceOver. Preload
            // off-hierarchy and attach only while the tab is visible.
            coordinator.retainedWeb = web
            web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            return UIView()
        }
        return web
    }

    func updateUIView(_ view: UIView, context: Context) {
        guard let web = context.coordinator.webView(in: view) else { return }
        let changed = context.coordinator.parent.foreground != foreground
        let selected = terminalSelection != nil && context.coordinator.parent.terminalSelection != terminalSelection
        let unlockHandoff = context.coordinator.parent.unlockFocusToken != unlockFocusToken
        context.coordinator.parent = self
        if route == .desktops {
            // Let the list scroll behind the floating bar, including on older
            // paired Macs. Inline and fullscreen streams own the whole view.
            let inset = context.coordinator.presentation == .closed ? menuInset : 0
            if web.scrollView.contentInset.bottom != inset {
                web.scrollView.contentInset.bottom = inset
                web.scrollView.verticalScrollIndicatorInsets.bottom = inset
            }
        }
        if context.coordinator.retainedWeb != nil {
            let attached = route == .palette ? foreground : tabVisible
            if attached && web.superview == nil {
                web.frame = view.bounds
                view.addSubview(web)
            } else if !attached && web.superview != nil {
                web.endEditing(true)
                web.removeFromSuperview()
            }
        }
        if changed { context.coordinator.foregroundChanged(web) }
        if selected { context.coordinator.focusTerminal(web, userInitiated: true) }
        if route == .desktops {
            context.coordinator.flushPendingDesktopOpen(web)
            if unlockHandoff {
                context.coordinator.focusDesktopForManualUnlock(web)
            }
        }
        applyAppearance(to: web)
    }

    // Match the web canvas while WebKit is starting or replacing a page.
    private func applyAppearance(to web: WKWebView) {
        web.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        let canvas: UIColor = scheme == .dark
            ? UIColor(red: 11/255, green: 11/255, blue: 13/255, alpha: 1)
            : UIColor(red: 244/255, green: 244/255, blue: 246/255, alpha: 1)
        let background: UIColor = route.surface == "palette" && !classic ? .clear : canvas
        web.isOpaque = false
        web.backgroundColor = background
        web.scrollView.backgroundColor = background
        web.underPageBackgroundColor = background
    }

    static func dismantleUIView(_ view: UIView, coordinator: Coordinator) {
        coordinator.stop()
        guard let web = coordinator.webView(in: view) else { return }
        coordinator.retainedWeb = nil
        web.endEditing(true)
        web.navigationDelegate = nil
        web.uiDelegate = nil
        web.configuration.userContentController.removeScriptMessageHandler(forName: "reflexTerminal")
        web.configuration.userContentController.removeScriptMessageHandler(forName: "reflexNative")
        web.stopLoading()
        web.pauseAllMediaPlayback()
        web.closeAllMediaPresentations(completionHandler: nil)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var parent: PairedWebView
        private var timeout: Task<Void, Never>?
        private var stopped = false
        private var keyboardSubscription: AnyCancellable?
        private var paletteDismissal: AnyCancellable?
        private var postureGeometrySubscription: AnyCancellable?
        private var postureSettledSubscription: AnyCancellable?
        private var lastDispatchedPosture: NativePostureBridgePayload?
        var retainedWeb: WKWebView?

        func webView(in view: UIView) -> WKWebView? {
            retainedWeb ?? view as? WKWebView
        }
        private(set) var presentation = DesktopPresentation.closed
        private weak var previousEditor: UIView?
        private var terminalReady = false
        private var feedReady = false
        private var paletteReady = false
        private var desktopsReady = false
        private var lastDispatchedDesktopOpenID: String?
        private var activeDesktopID: String?
        init(_ parent: PairedWebView) { self.parent = parent }

        // A palette temporarily moves focus into another WKWebView. Restore a
        // sidebar editor first, otherwise reclaim the terminal on activation.
        func foregroundChanged(_ web: WKWebView) {
            if parent.route == .palette {
                guard paletteReady, parent.foreground, !stopped else { return }
                web.becomeFirstResponder()
                web.evaluateJavaScript("window.reflexOpenPalette?.() ?? document.getElementById('paletteQuery')?.focus({preventScroll:true})")
                return
            }
            if parent.route == .feed || parent.route == .desktops {
                syncPageVisibility(web)
                // A preloaded Feed can be attached before the previous tab
                // relinquishes its text input. Wait for the view update to end.
                if parent.route == .feed && parent.foreground {
                    DispatchQueue.main.async { [weak self, weak web] in
                        if let web { self?.focusFeed(web) }
                    }
                }
                return
            }
            guard case .terminal = parent.route, !parent.classic else { return }
            if !parent.foreground {
                if let editor = web.window?.focusedTextInput, !editor.isDescendant(of: web) {
                    previousEditor = editor
                }
                if terminalReady {
                    web.evaluateJavaScript("""
                        window.reflexTerminalFocusAllowed = false;
                        if (window.reflexHardwareKeyboard) document.querySelector('#termMount textarea')?.blur();
                        """)
                }
                return
            }
            DispatchQueue.main.async { [weak self, weak web] in
                guard let self, let web, !self.stopped, self.parent.foreground else { return }
                defer { self.previousEditor = nil }
                if let editor = self.previousEditor, editor.window != nil, editor.window === web.window {
                    editor.becomeFirstResponder()
                } else {
                    self.focusTerminal(web, restoring: true)
                }
            }
        }

        private func syncPageVisibility(_ web: WKWebView) {
            guard !stopped, paired(web.url) else { return }
            web.evaluateJavaScript("""
                if (window.reflexSetPageVisible) window.reflexSetPageVisible(\(parent.foreground));
                else window.reflexPageVisible = \(parent.foreground);
                """)
        }

        private func focusFeed(_ web: WKWebView) {
            guard feedReady, parent.foreground, !stopped, paired(web.url),
                  HardwareKeyboardPresence.shared.attached, let window = web.window,
                  window.isKeyWindow, window.focusedTextInput == nil else { return }
            web.becomeFirstResponder()
            // A non-editable anchor lets WebKit deliver navigation keys before
            // the first touch. Never replace an editor or a modal's focus.
            web.evaluateJavaScript("""
                if (document.activeElement === document.body && !document.querySelector('dialog[open], #session.on')) {
                    const stage = document.getElementById('feedStage') || document.getElementById('shell');
                    if (stage) { stage.tabIndex = -1; stage.focus({preventScroll: true}); }
                }
                """)
        }

        func focusTerminal(_ web: WKWebView, userInitiated: Bool = false, restoring: Bool = false) {
            guard terminalReady, !stopped, parent.foreground, paired(web.url),
                  HardwareKeyboardPresence.shared.attached, let window = web.window, window.isKeyWindow else { return }
            let focused = window.focusedTextInput
            if userInitiated { previousEditor = nil }
            if let focused, !focused.isDescendant(of: web), !userInitiated { return }
            let reclaim = restoring || focused?.isDescendant(of: web) != true
            if reclaim { web.becomeFirstResponder() }
            web.evaluateJavaScript("window.reflexTerminalFocusAllowed = true; window.reflexFocusHardwareTerminal?.(\(reclaim))")
        }

        private func syncKeyboard(_ web: WKWebView, attached: Bool) {
            guard !stopped, paired(web.url) else { return }
            // Defer automatic focus until the native first responder is known.
            let gate = parent.route.surface == "terminal" ? "window.reflexTerminalFocusAllowed = false;" : ""
            web.evaluateJavaScript("\(gate) window.reflexHardwareKeyboard = \(attached); window.reflexSetHardwareKeyboard?.(\(attached))")
            if attached && (terminalReady || feedReady) {
                DispatchQueue.main.async { [weak self, weak web] in
                    guard let self, let web else { return }
                    if self.feedReady { self.focusFeed(web) } else { self.focusTerminal(web) }
                }
            }
        }

        private func dispatchPosture(_ payload: NativePostureBridgePayload, into web: WKWebView, force: Bool = false) {
            guard !stopped, paired(web.url) else { return }
            if !force && lastDispatchedPosture == payload { return }
            lastDispatchedPosture = payload
            web.evaluateJavaScript(payload.javascript(), completionHandler: nil)
        }

        private func syncCurrentPosture(_ web: WKWebView, force: Bool = false) {
            guard let engine = parent.postureEngine else { return }
            let geo = engine.geometry
            let target = engine.settledDisplayTarget
            let payload = NativePostureBridgePayload(
                posture: target?.posture ?? geo.posture,
                aspect: target?.aspect ?? geo.targetDisplayAspectRatio,
                hingeAngle: geo.hingeAngleDegrees,
                transition: target != nil ? "settled" : "folding"
            )
            dispatchPosture(payload, into: web, force: force)
        }

        func start(_ web: WKWebView) {
            if let engine = parent.postureEngine {
                postureGeometrySubscription = engine.$geometry
                    .dropFirst()
                    .removeDuplicates { lhs, rhs in
                        lhs.posture == rhs.posture && lhs.hingeAngleDegrees == rhs.hingeAngleDegrees
                    }
                    .sink { [weak self, weak web] geo in
                        guard let self, let web else { return }
                        let payload = NativePostureBridgePayload(
                            posture: geo.posture,
                            aspect: geo.targetDisplayAspectRatio,
                            hingeAngle: geo.hingeAngleDegrees,
                            transition: "folding"
                        )
                        self.dispatchPosture(payload, into: web)
                    }
                postureSettledSubscription = engine.$settledDisplayTarget
                    .compactMap { $0 }
                    .sink { [weak self, weak web, weak engine] target in
                        guard let self, let web, let engine else { return }
                        let payload = NativePostureBridgePayload(
                            posture: target.posture,
                            aspect: target.aspect,
                            hingeAngle: engine.geometry.hingeAngleDegrees,
                            transition: "settled"
                        )
                        self.dispatchPosture(payload, into: web)
                    }
            }
            if parent.route == .palette {
                // iPadOS may consume Escape before the web editor sees keydown.
                // Use the palette's own back action so nested states unwind first.
                let keyboard = HardwareKeyboardPresence.shared
                paletteDismissal = keyboard.escape.merge(with: keyboard.doubleOption)
                    .sink { [weak self, weak web] in
                        guard let self, self.parent.foreground, !self.stopped,
                              let web, web.window?.isKeyWindow == true else { return }
                        web.evaluateJavaScript("document.querySelector('#paletteOverlay [data-exit]')?.click()")
                    }
            }
            // The initial value must be available before the page mounts its keyboard.
            // Keep it current for subsequent navigations as well as the loaded page.
            keyboardSubscription = HardwareKeyboardPresence.shared.$attached.sink { [weak self, weak web] attached in
                guard let self, let web else { return }
                let scripts = web.configuration.userContentController
                scripts.removeAllUserScripts()
                let gate = self.parent.route.surface == "terminal" ? "window.reflexTerminalFocusAllowed = false;" : ""
                if self.parent.route == .desktops || self.parent.route == .feed {
                    scripts.addUserScript(WKUserScript(source: "window.reflexPageVisible = \(self.parent.foreground)",
                        injectionTime: .atDocumentStart, forMainFrameOnly: true))
                }
                if self.parent.route == .palette {
                    scripts.addUserScript(WKUserScript(source: "window.reflexDeferPaletteFocus = true",
                        injectionTime: .atDocumentStart, forMainFrameOnly: true))
                }
                scripts.addUserScript(WKUserScript(
                    source: "\(gate) window.reflexHardwareKeyboard = \(attached)",
                    injectionTime: .atDocumentStart, forMainFrameOnly: true))
                if self.parent.route == .feed {
                    scripts.addUserScript(WKUserScript(source: """
                        for (const event of ['focusin','focusout']) {
                            document.addEventListener(event, e => {
                                if (e.target.closest('input,textarea,select,[contenteditable="true"]')) {
                                    window.webkit.messageHandlers.reflexTerminal.postMessage({
                                        surface:'feed', event:'editing', active:event === 'focusin'
                                    });
                                }
                            }, true);
                        }
                        """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
                }
                self.syncKeyboard(web, attached: attached)
            }
            timeout = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                self?.fail()
            }
            let url = parent.url
            let token = parent.token
            Task { [weak self, weak web] in
                if !token.isEmpty {
                    let secure = url.scheme == "https" ? "; Secure" : ""
                    let header = "reflex_session=\(token); Path=/; HttpOnly; SameSite=Strict\(secure)"
                    guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url).first,
                          cookie.value == token, cookie.isHTTPOnly else {
                        self?.fail()
                        return
                    }
                    await web?.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
                }
                if self?.stopped == false { web?.load(URLRequest(url: url)) }
            }
        }

        func stop() {
            stopped = true
            keyboardSubscription?.cancel()
            paletteDismissal?.cancel()
            postureGeometrySubscription?.cancel()
            postureSettledSubscription?.cancel()
            timeout?.cancel()
        }

        private func fail() {
            guard !stopped else { return }
            stop()
            parent.onFailure()
        }

        private func paired(_ url: URL?) -> Bool {
            guard let url else { return false }
            return url.scheme == parent.url.scheme && url.host == parent.url.host && url.port == parent.url.port
        }

        func flushPendingDesktopOpen(_ web: WKWebView) {
            guard parent.route == .desktops, desktopsReady, !stopped, !parent.classic,
                  paired(web.url), let rawID = parent.pendingDesktopOpenID, !rawID.isEmpty else { return }
            guard lastDispatchedDesktopOpenID != rawID else { return }
            lastDispatchedDesktopOpenID = rawID
            let escaped = NativePostureBridgePayload.jsonString(rawID)
            let script = """
                (function(id){
                  if (typeof window.__reflexOpenDesktop !== 'function') return { ok: false, reason: 'missing' };
                  try {
                    const res = window.__reflexOpenDesktop(id);
                    if (res && typeof res === 'object') return { ok: res.ok === true, reason: res.reason || null };
                    return { ok: false, reason: 'unconfirmed' };
                  } catch (err) {
                    return { ok: false, reason: String(err) };
                  }
                })(\(escaped))
                """
            web.evaluateJavaScript(script) { [weak self] result, error in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    if DesktopBridgeEventParser.didConfirmDesktopOpen(result: result, error: error) {
                        self.lastDispatchedDesktopOpenID = nil
                        self.parent.onConsumeDesktopOpen(rawID)
                    } else {
                        // Allow retry once the web view settles without tight-looping on the same frame.
                        try? await Task.sleep(for: .milliseconds(350))
                        if self.lastDispatchedDesktopOpenID == rawID {
                            self.lastDispatchedDesktopOpenID = nil
                        }
                    }
                }
            }
        }

        func focusDesktopForManualUnlock(_ web: WKWebView) {
            guard parent.route == .desktops, !stopped, !parent.classic, paired(web.url) else { return }
            web.becomeFirstResponder()
            web.evaluateJavaScript("""
                (function(){
                  const frame = document.getElementById('desktopViewer');
                  try {
                    frame?.focus?.();
                    frame?.contentWindow?.focus?.();
                    frame?.contentWindow?.__reflexOverlayApi?.setInputMode?.('mac');
                  } catch {}
                })();
                """, completionHandler: nil)
        }

        private static func desktopID(from url: URL?) -> String? {
            guard let path = url?.path, path.hasPrefix("/desktop/") else { return nil }
            let rest = path.dropFirst("/desktop/".count)
            guard let segment = rest.split(separator: "/", omittingEmptySubsequences: true).first else { return nil }
            let raw = String(segment)
            let decoded = raw.removingPercentEncoding ?? raw
            return decoded.isEmpty ? nil : decoded
        }

        private static func desktopID(fromPath path: String) -> String? {
            if let url = URL(string: path, relativeTo: URL(string: "https://localhost")) {
                return desktopID(from: url)
            }
            return nil
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let url = navigationAction.request.url
            if paired(url), navigationAction.targetFrame != nil {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            guard paired(navigationAction.sourceFrame.request.url), let url else { return }
            if url.scheme?.lowercased() == "reflex" {
                if let link = ReflexDeepLink.parse(url) {
                    parent.onDeepLink(link)
                }
                return
            }
            guard url.scheme == "https" || url.scheme == "http" else { return }
            if navigationAction.navigationType == .linkActivated {
                UIApplication.shared.open(url)
            } else if navigationAction.targetFrame == nil {
                // Web terminal links use window.open. Require confirmation for
                // script-created popups before handing the URL to the browser.
                self.webView(webView, runJavaScriptConfirmPanelWithMessage: "Open in browser?\n" + url.absoluteString,
                             initiatedByFrame: navigationAction.sourceFrame) { accepted in
                    if accepted { UIApplication.shared.open(url) }
                }
            }
        }

        // The web terminal asks before opening an external link. Only paired
        // content can present the confirmation and it cannot cover an OS picker.
        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            guard !stopped, paired(frame.request.url), var presenter = webView.window?.rootViewController else {
                completionHandler(false)
                return
            }
            while let presented = presenter.presentedViewController { presenter = presented }
            guard presenter.viewIfLoaded?.window != nil, !presenter.isBeingDismissed,
                  !(presenter is UIAlertController), !(presenter is UIImagePickerController) else {
                completionHandler(false)
                return
            }
            let alert = UIAlertController(title: parent.url.host, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            presenter.present(alert, animated: true)
        }

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
            let expected = parent.url
            let defaultPort = expected.scheme == "https" ? 443 : 80
            let sameOrigin = origin.protocol == expected.scheme && origin.host == expected.host &&
                (origin.port == 0 ? defaultPort : origin.port) == (expected.port ?? defaultPort)
            decisionHandler(sameOrigin && paired(frame.request.url) ? .prompt : .deny)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            syncKeyboard(webView, attached: HardwareKeyboardPresence.shared.attached)
            syncCurrentPosture(webView, force: true)
            if parent.classic { timeout?.cancel() }
        }

        private func reveal(_ web: WKWebView?) {
            guard let web, web.alpha == 0 else { return }
            UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.14,
                           delay: 0, options: [.allowUserInteraction, .curveEaseOut]) {
                web.alpha = 1
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { fail() }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail() }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail() }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard !stopped, !parent.classic, let url = message.frameInfo.request.url, paired(url),
                  let payload = message.body as? [String: Any] else { return }
            if message.name == "reflexNative" {
                guard parent.route == .desktops, !message.frameInfo.isMainFrame,
                      url.path.hasPrefix("/desktop/") else { return }
                let streamDesktopID = (payload["machine"] as? String)
                    ?? (payload["desktop"] as? String)
                    ?? (payload["desktopId"] as? String)
                    ?? Self.desktopID(from: url)
                if let streamDesktopID, !streamDesktopID.isEmpty, presentation != .closed,
                   activeDesktopID != streamDesktopID {
                    activeDesktopID = streamDesktopID
                    parent.onActiveDesktopChange(streamDesktopID)
                }
                if let locked = DesktopBridgeEventParser.lockedValue(from: payload),
                   let targetID = streamDesktopID ?? activeDesktopID, !targetID.isEmpty {
                    parent.onDesktopLockState(targetID, locked)
                }
                if DesktopBridgeEventParser.isUnlockRequest(payload),
                   let targetID = streamDesktopID ?? activeDesktopID, !targetID.isEmpty {
                    parent.onDesktopLockState(targetID, true)
                    parent.onDesktopUnlockRequest(targetID)
                    return
                }
                guard payload["action"] as? String == "toggleFullscreen",
                      presentation != .closed else { return }
                presentation.toggleFullscreen()
                parent.onPresentation(presentation)
                let enabled = presentation == .fullscreen
                message.webView?.evaluateJavaScript("window.__reflexNativeFullscreen?.(\(enabled), false)")
                return
            }
            guard message.frameInfo.isMainFrame else { return }
            if payload["event"] as? String == "haptic" {
                MeniscusHaptics.shared.keyTap()
                return
            }
            if case .terminal = parent.route, let web = message.webView {
                if payload["event"] as? String == "terminalFocus" {
                    focusTerminal(web, userInitiated: true)
                } else if let pane = payload["pane"] as? String {
                    timeout?.cancel()
                    reveal(web)
                    guard !pane.isEmpty else { parent.onExit(); return }
                    terminalReady = true
                    (web as? TerminalWebView)?.showingTerminal = true
                    focusTerminal(web, userInitiated: parent.terminalSelection != nil)
                    if parent.foreground { parent.onPane(pane) }
                }
                return
            }
            guard payload["surface"] as? String == parent.route.surface else { return }
            switch payload["event"] as? String {
            case "editing":
                (message.webView as? FeedWebView)?.editing = payload["active"] as? Bool == true
            case "ready", "state":
                timeout?.cancel()
                reveal(message.webView)
                (message.webView as? FeedWebView)?.showingTerminal = payload["terminal"] as? Bool == true
                if payload["event"] as? String == "ready", let web = message.webView,
                   parent.route == .feed || parent.route == .desktops {
                    syncPageVisibility(web)
                    syncCurrentPosture(web, force: true)
                }
                if parent.route == .feed, !feedReady, let web = message.webView {
                    feedReady = true
                    focusFeed(web)
                }
                if parent.route == .palette, payload["event"] as? String == "ready",
                   let web = message.webView {
                    paletteReady = true
                    foregroundChanged(web)
                }
                if parent.route == .desktops {
                    desktopsReady = true
                    let streaming = payload["streaming"] as? Bool == true
                    presentation.setStreaming(streaming)
                    if let web = message.webView {
                        presentation.updateIndicators(on: web.scrollView)
                        flushPendingDesktopOpen(web)
                    }
                    parent.onPresentation(presentation)
                    let reportedDesktopID = (payload["desktop"] as? String)
                        ?? (payload["machine"] as? String)
                        ?? (payload["desktopId"] as? String)
                    if !streaming {
                        if activeDesktopID != nil {
                            activeDesktopID = nil
                            parent.onActiveDesktopChange(nil)
                        }
                    } else if let reportedDesktopID, !reportedDesktopID.isEmpty {
                        if activeDesktopID != reportedDesktopID {
                            activeDesktopID = reportedDesktopID
                            parent.onActiveDesktopChange(reportedDesktopID)
                        }
                    } else if activeDesktopID == nil, let web = message.webView {
                        web.evaluateJavaScript("document.getElementById('desktopViewer')?.getAttribute('src') ?? ''") { [weak self] result, _ in
                            guard let src = result as? String, !src.isEmpty else { return }
                            Task { @MainActor [weak self] in
                                guard let self, self.presentation != .closed,
                                      let inferredID = Self.desktopID(fromPath: src) else { return }
                                if self.activeDesktopID != inferredID {
                                    self.activeDesktopID = inferredID
                                    self.parent.onActiveDesktopChange(inferredID)
                                }
                            }
                        }
                    }
                    if let locked = DesktopBridgeEventParser.lockedValue(from: payload),
                       let targetID = reportedDesktopID ?? activeDesktopID, !targetID.isEmpty {
                        parent.onDesktopLockState(targetID, locked)
                    }
                }
            case "unlock-request":
                if parent.route == .desktops {
                    let targetID = (payload["desktop"] as? String)
                        ?? (payload["machine"] as? String)
                        ?? (payload["desktopId"] as? String)
                        ?? activeDesktopID
                    if let targetID, !targetID.isEmpty {
                        parent.onDesktopLockState(targetID, true)
                        parent.onDesktopUnlockRequest(targetID)
                    }
                }
            case "lock-state":
                if parent.route == .desktops,
                   let locked = DesktopBridgeEventParser.lockedValue(from: payload) {
                    let targetID = (payload["desktop"] as? String)
                        ?? (payload["machine"] as? String)
                        ?? (payload["desktopId"] as? String)
                        ?? activeDesktopID
                    if let targetID, !targetID.isEmpty {
                        parent.onDesktopLockState(targetID, locked)
                    }
                }
            case "exit": if parent.foreground { parent.onExit() } else { fail() }
            case "created":
                switch parent.route {
                case .new, .palette: parent.onPane(payload["pane"] as? String ?? "")
                default: break
                }
            default: break
            }
        }
    }
}
