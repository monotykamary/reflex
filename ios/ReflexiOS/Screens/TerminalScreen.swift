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

/// Live surfaces share the paired Mac’s website data and a session-only cookie.
struct PairedWebScreen: View {
    let route: PairedRoute
    @ObservedObject var store: ReflexMobileStore
    @ObservedObject var keyDeck: KeyDeckState
    var onExit: () -> Void
    var onPane: (String) -> Void = { _ in }
    var onPresentation: (DesktopPresentation) -> Void = { _ in }

    @Environment(\.colorScheme) private var scheme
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
                              onExit: onExit, onPane: onPane, onPresentation: onPresentation) {
                    failed = true
                    onPresentation(.closed)
                }
                .id(url)
            }
        }
    }

    private var url: URL? {
        route.url(base: store.serverURLString, preferences: [
            "appearance": store.appearanceMode.rawValue, "theme": store.terminalThemeName,
            "stream": store.terminalStreamMode.rawValue, "font": store.terminalFontSize,
            "observer": store.scaleObserver, "echo": store.optimisticEchoEnabled,
            "scale": keyDeck.heightScale.rawValue, "haptics": keyDeck.hapticsEnabled,
            "flicks": keyDeck.showCornerFlicks, "uppercase": keyDeck.hardwareUppercaseClamshell,
            "preview": keyDeck.showKeyCallout, "repeat": keyDeck.keyRepeatEnabled,
        ], classic: classic)
    }
}

private struct PairedWebView: UIViewRepresentable {
    let url: URL
    let route: PairedRoute
    let dataStore: WKWebsiteDataStore
    let token: String
    let classic: Bool
    let scheme: ColorScheme
    let onExit: () -> Void
    let onPane: (String) -> Void
    let onPresentation: (DesktopPresentation) -> Void
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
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
        let web = WKWebView(frame: .zero, configuration: config)
        applyAppearance(to: web)
        // The first document can paint before its theme is applied. Keep the
        // SwiftUI canvas visible until the paired host reports readiness.
        if !classic && route != .palette { web.alpha = 0 }
        web.navigationDelegate = coordinator
        web.uiDelegate = coordinator
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        coordinator.start(web)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.parent = self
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

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.stop()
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
        private var presentation = DesktopPresentation.closed
        init(_ parent: PairedWebView) { self.parent = parent }

        private func syncKeyboard(_ web: WKWebView, attached: Bool) {
            guard !stopped, paired(web.url) else { return }
            web.evaluateJavaScript("window.reflexHardwareKeyboard = \(attached); window.reflexSetHardwareKeyboard?.(\(attached))")
        }

        func start(_ web: WKWebView) {
            if parent.route == .palette {
                // iPadOS may consume Escape before the web editor sees keydown.
                // Use the palette's own back action so nested states unwind first.
                let keyboard = HardwareKeyboardPresence.shared
                paletteDismissal = keyboard.escape.merge(with: keyboard.doubleOption)
                    .sink { [weak web] in
                        guard let web, web.window?.isKeyWindow == true else { return }
                        web.evaluateJavaScript("document.querySelector('#paletteOverlay [data-exit]')?.click()")
                    }
            }
            // The initial value must be available before the page mounts its keyboard.
            // Keep it current for subsequent navigations as well as the loaded page.
            keyboardSubscription = HardwareKeyboardPresence.shared.$attached.sink { [weak self, weak web] attached in
                guard let self, let web else { return }
                let scripts = web.configuration.userContentController
                scripts.removeAllUserScripts()
                scripts.addUserScript(WKUserScript(
                    source: "window.reflexHardwareKeyboard = \(attached)",
                    injectionTime: .atDocumentStart, forMainFrameOnly: true))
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

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let url = navigationAction.request.url
            if paired(url), navigationAction.targetFrame != nil {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            guard paired(navigationAction.sourceFrame.request.url), let url,
                  url.scheme == "https" || url.scheme == "http" else { return }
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
                guard parent.route == .desktops, presentation != .closed,
                      !message.frameInfo.isMainFrame, url.path.hasPrefix("/desktop/"),
                      payload["action"] as? String == "toggleFullscreen" else { return }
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
            if case .terminal = parent.route, let pane = payload["pane"] as? String {
                timeout?.cancel()
                reveal(message.webView)
                if pane.isEmpty { parent.onExit() } else { parent.onPane(pane) }
                return
            }
            guard payload["surface"] as? String == parent.route.surface else { return }
            switch payload["event"] as? String {
            case "ready", "state":
                timeout?.cancel()
                reveal(message.webView)
                if parent.route == .palette, payload["event"] as? String == "ready",
                   let web = message.webView {
                    web.becomeFirstResponder()
                    web.evaluateJavaScript("document.getElementById('paletteQuery')?.focus({preventScroll:true})")
                }
                if parent.route == .desktops {
                    presentation.setStreaming(payload["streaming"] as? Bool == true)
                    if let web = message.webView {
                        presentation.updateIndicators(on: web.scrollView)
                    }
                    parent.onPresentation(presentation)
                }
            case "exit": parent.onExit()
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
