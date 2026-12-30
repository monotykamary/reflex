#if DEBUG
import AVFoundation
import ReflexShared
import SwiftUI
import WebKit

// Live voxl WKWebView desktop stream + Interactive Offline Demo Mac Desktop Canvas.
// Allows ReflexiOS to stream real Macs over LAN/Tailscale AND demonstrate every
// Nimvo gesture/keyboard/dictation interaction interactively on Simulator with --demo.

public struct VoxlDesktopWebView: UIViewRepresentable {
    public let url: URL
    public let bearerToken: String
    public let pairedOriginHost: String?
    @ObservedObject public var remote: RemoteDesktopState

    public init(url: URL, bearerToken: String, pairedOriginHost: String? = nil, remote: RemoteDesktopState) {
        self.url = url
        self.bearerToken = bearerToken
        self.pairedOriginHost = pairedOriginHost ?? url.host
        self.remote = remote
    }

    public func makeCoordinator() -> Coordinator {
        Coordinator(remote: remote, pairedOriginHost: pairedOriginHost)
    }

    static let pointerScript = """
          function targetEl() {
            return document.getElementById('surface') || document.getElementById('screen') || document.querySelector('canvas') || document.body;
          }
          window.__reflexNativeKey = function(type, key, code, mods) {
            const m = mods || {};
            const ev = new KeyboardEvent(type || 'keydown', {
              key: key, code: code, metaKey: !!m.meta, ctrlKey: !!m.ctrl, altKey: !!m.alt, shiftKey: !!m.shift, repeat: !!m.repeat, bubbles: true, cancelable: true
            });
            targetEl().dispatchEvent(ev);
          };
          let x = 0.5, y = 0.5, held = null;
          function point() {
            const r = targetEl().getBoundingClientRect();
            return { clientX: r.left + x*r.width, clientY: r.top + y*r.height };
          }
          function pointer(type, button = 0) {
            targetEl().dispatchEvent(new PointerEvent(type, {
              ...point(), pointerType: 'mouse', pointerId: -2, button,
              buttons: held === null ? 0 : [1,4,2][held], bubbles: true, cancelable: true
            }));
          }
          const clamp = v => Math.max(0, Math.min(1, v));
          window.__reflexPointerMove = (dx,dy) => {
            const r = targetEl().getBoundingClientRect();
            x = clamp(x + dx/Math.max(1,r.width));
            y = clamp(y + dy/Math.max(1,r.height));
            pointer('pointermove', -1);
          };
          window.__reflexPointerDown = (button = 0) => {
            if (held !== null) return;
            held = button;
            pointer('pointerdown', button);
          };
          window.__reflexPointerUp = (button = 0) => {
            if (held !== button) return;
            held = null;
            pointer('pointerup', button);
          };
          window.__reflexCancelPointer = () => {
            if (held !== null) window.__reflexPointerUp(held);
          };
          window.addEventListener('blur', window.__reflexCancelPointer);
          window.addEventListener('pagehide', window.__reflexCancelPointer);
          document.addEventListener('visibilitychange', () => {
            if (document.hidden) window.__reflexCancelPointer();
          });
          window.__reflexHardware = (action, nx, ny, button, dx, dy) => {
            if (action === 'up' && held !== button) return;
            if (nx !== null) {
              const r = targetEl().getBoundingClientRect();
              if (!r.width || !r.height) return window.__reflexCancelPointer();
              const u = (nx * innerWidth - r.left) / r.width;
              const v = (ny * innerHeight - r.top) / r.height;
              // Ignore presses on the black bars. Drags still release at the edge.
              if (held === null && (u < 0 || u > 1 || v < 0 || v > 1)) return;
              x = clamp(u); y = clamp(v);
            }
            if (action === 'down') window.__reflexPointerDown(button);
            else if (action === 'up') window.__reflexPointerUp(button);
            else if (action === 'wheel') window.__reflexWheel(dx, dy);
            else pointer('pointermove', -1);
          };
          window.__reflexClick = button => { window.__reflexPointerDown(button); window.__reflexPointerUp(button); };
          window.__reflexWheel = (dx,dy) => targetEl().dispatchEvent(new WheelEvent('wheel', {
            ...point(), deltaX: dx, deltaY: dy, bubbles: true, cancelable: true
          }));
        """

    public func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.websiteDataStore = .default()

        // Mark native host so voxl hides redundant web overlays and expose clean native input bridges.
        let bridgeJS = """
        window.__reflexNativeHost = true;
        (function() {
          const style = document.createElement('style');
          style.textContent = '#tools, #rx-hotbar, #rx-hotbar-pill, #rx-mic-banner { display: none !important; opacity: 0 !important; pointer-events: none !important; } html, body { margin: 0; padding: 0; overflow: hidden; background: #0b0b0d; }';
          document.addEventListener('DOMContentLoaded', () => {
            document.head.appendChild(style);
            const mic = document.getElementById('mic-btn');
            const camera = document.querySelector('[data-hb="camera"]');
            const report = () => window.webkit.messageHandlers.streamCapture.postMessage({
              mic: !!mic?.classList.contains('on'), camera: camera?.getAttribute('aria-pressed') === 'true'
            });
            const observer = new MutationObserver(report);
            for (const el of [mic, camera]) if (el) observer.observe(el, {attributes:true, attributeFilter:['class','aria-pressed']});
            report();
          });
          \(Self.pointerScript)
        })();
        """
        config.userContentController.add(context.coordinator, name: "streamCapture")
        config.userContentController.addUserScript(
            WKUserScript(source: bridgeJS, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.isOpaque = false
        wv.backgroundColor = UIColor(red: 0.043, green: 0.043, blue: 0.051, alpha: 1)
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.uiDelegate = context.coordinator
        wv.navigationDelegate = context.coordinator

        context.coordinator.load(url: url, bearerToken: bearerToken, into: wv)

        Task { @MainActor [weak wv] in
            remote.jsEvaluator = { [weak wv] js in
                wv?.evaluateJavaScript(js, completionHandler: nil)
            }
        }
        return wv
    }

    public func updateUIView(_ uiView: WKWebView, context: Context) {
        // Strictly avoid reloading WKWebView on SwiftUI state re-renders unless URL actually changed.
        if context.coordinator.loadedURL != url {
            context.coordinator.load(url: url, bearerToken: bearerToken, into: uiView)
        }
    }

    public final class Coordinator: NSObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
        public func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host.lowercased() == loadedURL?.host?.lowercased(),
                  let state = message.body as? [String: Bool] else { return }
            remote.reflexCameraLive = state["camera"] == true
            remote.microphoneLive = state["mic"] == true
            if let locked = state["locked"] {
                remote.reportHostLockState(locked)
            }
        }

        let remote: RemoteDesktopState
        let pairedOriginHost: String?
        var loadedURL: URL?
        private var triedCanvasFallback = false

        init(remote: RemoteDesktopState, pairedOriginHost: String?) {
            self.remote = remote
            self.pairedOriginHost = pairedOriginHost
        }

        func load(url: URL, bearerToken: String, into webView: WKWebView) {
            loadedURL = url
            triedCanvasFallback = url.query?.contains("present=canvas") == true

            let startRequest = {
                var req = URLRequest(url: url)
                if !bearerToken.isEmpty {
                    req.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
                }
                webView.load(req)
            }

            if !bearerToken.isEmpty, let host = url.host, !host.isEmpty {
                var props: [HTTPCookiePropertyKey: Any] = [
                    .domain: host,
                    .path: "/",
                    .name: "reflex_session",
                    .value: bearerToken,
                    .version: 0,
                ]
                if url.scheme?.lowercased() == "https" {
                    props[.secure] = true
                }
                if let cookie = HTTPCookie(properties: props) {
                    webView.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) {
                        DispatchQueue.main.async { startRequest() }
                    }
                    return
                }
            }
            startRequest()
        }

        public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            attemptCanvasFallback(in: webView)
        }

        public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            attemptCanvasFallback(in: webView)
        }

        private func attemptCanvasFallback(in webView: WKWebView) {
            guard !triedCanvasFallback, let current = loadedURL,
                  var comps = URLComponents(url: current, resolvingAgainstBaseURL: true) else { return }
            triedCanvasFallback = true
            var items = comps.queryItems ?? []
            if !items.contains(where: { $0.name == "present" }) {
                items.append(URLQueryItem(name: "present", value: "canvas"))
                comps.queryItems = items
                if let fallback = comps.url {
                    loadedURL = fallback
                    webView.load(URLRequest(url: fallback))
                }
            }
        }

        public func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void
        ) {
            if let paired = pairedOriginHost?.lowercased(), !paired.isEmpty, origin.host.lowercased() == paired {
                decisionHandler(.grant)
            } else {
                decisionHandler(.prompt)
            }
        }
    }
}

// MARK: - Interactive Demo Mac Desktop Canvas (Looks & Behaves Like a Live macOS Tahoe Workstation)

public struct DemoMacDesktopCanvas: View {
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState

    public init(remote: RemoteDesktopState, keyDeck: KeyDeckState) {
        self.remote = remote
        self.keyDeck = keyDeck
    }

    public var body: some View {
        GeometryReader { geo in
            ZStack {
                // Rich macOS Sequoia/Tahoe deep twilight gradient wallpaper
                LinearGradient(
                    colors: [
                        Color(hex: 0x0C1326),
                        Color(hex: 0x162447),
                        Color(hex: 0x26214D),
                        Color(hex: 0x101829),
                    ],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                .overlay {
                    RadialGradient(
                        colors: [Color(hex: 0x3B82F6, alpha: 0.28), .clear],
                        center: UnitPoint(x: 0.28, y: 0.25),
                        startRadius: 20,
                        endRadius: max(geo.size.width, geo.size.height) * 0.65
                    )
                }
                .overlay {
                    RadialGradient(
                        colors: [Color(hex: 0x9E7AFF, alpha: 0.22), .clear],
                        center: UnitPoint(x: 0.78, y: 0.72),
                        startRadius: 20,
                        endRadius: max(geo.size.width, geo.size.height) * 0.55
                    )
                }

                VStack(spacing: 0) {
                    // macOS Top Menu Bar
                    macMenuBar(compact: geo.size.width < 560)
                        .padding(.horizontal, 10)
                        .frame(height: 24)
                        .background(Color.black.opacity(0.38))

                    // macOS Workspace Windows
                    ZStack {
                        if remote.demoMissionControlOpen {
                            missionControlSpread(size: geo.size)
                        } else {
                            // Background Xcode Window
                            xcodePreviewWindow
                                .frame(width: min(geo.size.width * 0.54, 420), height: min(geo.size.height * 0.64, 280))
                                .offset(x: geo.size.width * 0.17, y: -6)
                                .opacity(geo.size.width > 420 ? 0.96 : 0.45)

                            // Foreground Interactive Ghostty Terminal running Claude Code
                            ghosttyClaudeWindow
                                .frame(
                                    width: min(geo.size.width * (geo.size.width > 500 ? 0.58 : 0.88), 480),
                                    height: min(geo.size.height * 0.72, 300)
                                )
                                .offset(
                                    x: (geo.size.width > 500 ? -geo.size.width * 0.14 : 0) + remote.demoWindowOffset.width,
                                    y: 8 + remote.demoWindowOffset.height
                                )
                        }

                        // macOS Spotlight Overlay
                        if remote.demoSpotlightOpen {
                            spotlightOverlay
                                .transition(.scale(scale: 0.94).combined(with: .opacity))
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                .blur(radius: remote.macScreenLocked ? 18 : 0)

                // macOS Lock Screen veil when locked
                if remote.macScreenLocked {
                    Color.black.opacity(0.35)
                    VStack(spacing: 4) {
                        Text("Tuesday, December 22")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.82))
                        Text("12:09")
                            .font(.system(size: 56, weight: .bold, design: .rounded))
                            .foregroundStyle(.white)
                    }
                    .frame(maxHeight: .infinity, alignment: .top)
                    .padding(.top, 36)
                }

                // Live macOS Cursor Arrow following Trackpad / Screen-as-Trackpad / Direct Touch
                if !remote.macScreenLocked {
                    Image(systemName: "cursorarrow")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.85), radius: 2, y: 1)
                        .position(
                            x: remote.demoCursorNormalized.x * geo.size.width,
                            y: remote.demoCursorNormalized.y * geo.size.height
                        )
                        .allowsHitTesting(false)
                }
            }
            .clipped()
        }
    }

    private func macMenuBar(compact: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "apple.logo")
                .font(.system(size: 11))
            Text(keyDeck.frontmostApp.name)
                .font(.system(size: 11, weight: .bold))
            Text("File").font(.system(size: 11)).opacity(0.78)
            Text("Edit").font(.system(size: 11)).opacity(0.78)
            Text("View").font(.system(size: 11)).opacity(0.78)
            if !compact {
                Text("Window").font(.system(size: 11)).opacity(0.78)
            }
            Spacer()
            if !compact {
                Text(remote.activeDisplayName)
                    .font(.system(size: 10, weight: .medium, design: .monospaced))
                    .foregroundStyle(Tone.working.opacity(0.9))
            }
        }
        .foregroundStyle(.white)
    }

    private var ghosttyClaudeWindow: some View {
        VStack(spacing: 0) {
            // macOS traffic lights + titlebar
            HStack(spacing: 6) {
                Circle().fill(Color(hex: 0xFF5F56)).frame(width: 9, height: 9)
                Circle().fill(Color(hex: 0xFFBD2E)).frame(width: 9, height: 9)
                Circle().fill(Color(hex: 0x27C93F)).frame(width: 9, height: 9)
                Spacer()
                Text("ghostty — claude[tom] · reflex")
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.white.opacity(0.75))
                Spacer()
                AgentBead(status: "working", size: 7)
            }
            .padding(.horizontal, 10)
            .frame(height: 26)
            .background(Color(hex: 0x161722))

            // Tokyo Night Terminal Output
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(remote.demoTerminalLines.enumerated()), id: \.offset) { idx, line in
                        HStack(spacing: 0) {
                            Text(line)
                                .font(.system(size: 11, weight: line.hasPrefix("❯") ? .semibold : .regular, design: .monospaced))
                                .foregroundStyle(lineColor(line))
                            if idx == remote.demoTerminalLines.count - 1 {
                                Rectangle()
                                    .fill(Tone.working)
                                    .frame(width: 6, height: 12)
                                    .padding(.leading, 1)
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
                .padding(10)
                .offset(y: remote.demoScrollOffsetY * 0.2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color(hex: 0x1A1B26))
        }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(remote.isDragLocked ? Tone.working : Color.white.opacity(0.16), lineWidth: remote.isDragLocked ? 1.8 : 1)
        )
        .shadow(color: .black.opacity(0.55), radius: 18, y: 10)
    }

    private var xcodePreviewWindow: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Circle().fill(Color.white.opacity(0.25)).frame(width: 8, height: 8)
                Circle().fill(Color.white.opacity(0.25)).frame(width: 8, height: 8)
                Circle().fill(Color.white.opacity(0.25)).frame(width: 8, height: 8)
                Spacer()
                Text("KeyDeckView.swift — ReflexiOS")
                    .font(.system(size: 10, weight: .medium, design: .monospaced))
                    .foregroundStyle(.white.opacity(0.65))
                Spacer()
            }
            .padding(.horizontal, 10)
            .frame(height: 24)
            .background(Color(hex: 0x1D1F2A))

            VStack(alignment: .leading, spacing: 4) {
                Text("struct KeyDeckView: View {").foregroundStyle(Color(hex: 0xBB9AF7))
                Text("    let layoutStyle: KeyDeckLayoutStyle").foregroundStyle(Color(hex: 0xC0CAF5))
                Text("    @ObservedObject var speech: KeyDeckSpeechEngine").foregroundStyle(Color(hex: 0x7AA2F7))
                Text("    var body: some View {").foregroundStyle(Color(hex: 0xC0CAF5))
                Text("        // Meniscus Liquid Glass + LED Keycaps").foregroundStyle(Color(hex: 0x565F89))
                Text("        keywellGrid.meniscusKeywell(radius: 14)").foregroundStyle(Color(hex: 0x9ECE6A))
                Text("    }").foregroundStyle(Color(hex: 0xC0CAF5))
                Text("}").foregroundStyle(Color(hex: 0xBB9AF7))
            }
            .font(.system(size: 10.5, design: .monospaced))
            .padding(10)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color(hex: 0x14161F))
        }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
        .shadow(color: .black.opacity(0.45), radius: 14, y: 8)
    }

    private func missionControlSpread(size: CGSize) -> some View {
        HStack(spacing: 14) {
            ghosttyClaudeWindow.frame(width: size.width * 0.42, height: size.height * 0.44)
            xcodePreviewWindow.frame(width: size.width * 0.42, height: size.height * 0.44)
        }
        .padding(12)
    }

    private var spotlightOverlay: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.white.opacity(0.8))
            Text("Spotlight Search — Mac Studio")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(.white.opacity(0.9))
            Spacer()
            Text("⌘Space")
                .font(.system(size: 11, weight: .semibold, design: .rounded))
                .foregroundStyle(.white.opacity(0.55))
        }
        .padding(.horizontal, 16)
        .frame(width: 310, height: 48)
        .meniscusGlass(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func lineColor(_ line: String) -> Color {
        if line.hasPrefix("❯") { return Color(hex: 0x7AA2F7) }
        if line.hasPrefix("✳") { return Color(hex: 0xE0AF68) }
        if line.contains("✓") { return Color(hex: 0x9ECE6A) }
        if line.hasPrefix("reflex@") { return Color(hex: 0x7DCFFF) }
        return Color(hex: 0xC0CAF5)
    }
}
#endif
