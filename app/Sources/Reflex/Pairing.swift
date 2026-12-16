import SwiftUI
import WebKit

// "Take Reflex with you": a QR the phone's camera opens. It holds a one-time
// code, never the phone token: reflexd trades the code for the token once
// (see /api/pair) and the code is wiped after ten minutes either way.

@MainActor
final class Pairing: ObservableObject {
    static let shared = Pairing()

    enum Mode { case pair, mirror }
    @Published private(set) var mode: Mode = .pair
    @Published var enteringPIN = false

    func select(_ mode: Mode) {
        guard mode != self.mode else { return }
        if mode == .pair {
            start()
        } else {
            reset()
            enteringPIN = false
            self.mode = .mirror
        }
    }

    enum Phase: Equatable { case preparing, ready(url: String), paired, expired, failed(String) }
    @Published private(set) var phase: Phase = .preparing
    @Published var shown = false
    @Published var cardSize: CGSize = .zero

    static let lifetime: TimeInterval = 600
    private var file: URL { Settings.supportDir.appendingPathComponent("pair.txt") }
    private var code = ""
    private var watch: Timer?
    private var expires = Date.distantPast

    /// A fresh code; the phone remote comes on if it was off (scanning is
    /// the ask).
    func start() {
        stop()
        mode = .pair
        phase = .preparing
        let s = Settings.shared
        if !s.remote {
            s.remote = true
            Daemon.shared.restart()
        }
        code = (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
        try? code.write(to: file, atomically: true, encoding: .utf8)
        expires = Date().addingTimeInterval(Pairing.lifetime)
        let code = self.code
        Task {
            // Wait for reflexd (it restarts when the remote just came on) and
            // for the tailnet's name, so the code points somewhere real.
            for _ in 0..<40 {
                if await Client.local.healthy() { break }
                try? await Task.sleep(for: .milliseconds(250))
            }
            let tailnet = await Blocking.run { Tailnet.detect() }
            guard self.code == code else { return }
            if tailnet == nil && !s.remoteLAN {
                phase = .failed("Your phone can't reach this Mac yet. Install Tailscale on both — private, and it works anywhere — or allow this Wi-Fi in Settings → Phone.")
                return
            }
            if tailnet != nil {
                let https = await Blocking.run { Tailnet.ensureHTTPS(localPort: s.port) }
                guard self.code == code else { return }
                TailnetState.shared.recordHTTPS(url: https.url, port: https.port, error: https.error)
                if let httpsURL = https.url {
                    phase = .ready(url: "\(httpsURL)/?p=\(code)")
                    return
                }
            }
            let host = tailnet?.host ?? Remote.addresses.first ?? "127.0.0.1"
            phase = .ready(url: "http://\(host):\(s.port)/?p=\(code)")
        }
        watch = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.check() }
        }
    }

    private func check() {
        guard !code.isEmpty else { return }
        if Date() > expires { stop(); phase = .expired; return }
        // reflexd wiped the file: the phone has it.
        if case .ready = phase, (try? String(contentsOf: file, encoding: .utf8))?.isEmpty == true {
            code = ""
            watch?.invalidate()
            phase = .paired
        }
    }

    /// Forget the code (Done, expiry, or a new one).
    func stop() {
        watch?.invalidate()
        watch = nil
        code = ""
        try? FileManager.default.removeItem(at: file)
    }

    /// Clear any previously displayed QR so reopening the card never flashes
    /// an expired code from the previous session.
    func reset() {
        stop()
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t) { mode = .pair; phase = .preparing }
    }

    var remaining: Int { max(0, Int(expires.timeIntervalSinceNow / 60.0.rounded(.up))) }
}

/// Both tabs own a single-use code. Only the selected tab stays active.
struct PairingCard: View {
    @ObservedObject var pairing = Pairing.shared
    @ObservedObject var tailnet = TailnetState.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    var done: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Picker("Phone action", selection: Binding(get: { pairing.mode }, set: pairing.select)) {
                Text("Pair Phone").tag(Pairing.Mode.pair)
                Text("Mirror Android").tag(Pairing.Mode.mirror)
            }
            .labelsHidden()
            .pickerStyle(.segmented)

            VStack(spacing: 6) {
                Text(pairing.mode == .pair ? "Take Reflex with you" : "Mirror your Android")
                    .font(.system(size: 18, weight: .semibold))
                Text(instructions)
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(height: 64)

            // Both tabs use a 252 pt well, a 14 pt gap and a 58 pt footer.
            ZStack(alignment: .top) {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(Color.primary.opacity(0.06))
                    .frame(width: 252, height: 252)
                if pairing.mode == .pair {
                    VStack(spacing: 14) {
                        pairingCode
                        Text(footnote)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .frame(height: 58)
                    }
                } else {
                    AndroidMirror(done: done)
                        .frame(width: 252, height: 324)
                }
            }

            if pairing.mode == .pair {
                doneButton.keyboardShortcut(.defaultAction)
            } else {
                doneButton
            }
        }
        .padding(20)
        .frame(width: 300)
        .raySurface(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { pairing.cardSize = $0 }
        .onAppear { tailnet.refresh() }
    }

    private var doneButton: some View {
        Button(action: done) {
            Text("Done")
                .font(.system(size: 14, weight: .semibold))
                .frame(maxWidth: .infinity, minHeight: 36)
                .rayPill(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var instructions: String {
        if pairing.mode == .pair {
            return "Scan with your phone’s camera. It signs you in, and your agents come along."
        }
        return pairing.enteringPIN
            ? "Tap Share with PIN on your phone, then enter the eight digits here."
            : "In Reflex, open Settings → Android → Manage and tap Scan to share."
    }

    private var pairingCode: some View {
        ZStack {
            switch pairing.phase {
            case .preparing:
                ProgressView().controlSize(.regular)
            case .ready(let url):
                if let img = Remote.qr(url) {
                    Image(nsImage: img).interpolation(.none).resizable()
                        .frame(width: 196, height: 196)
                        .padding(12)
                        .background(.white, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .id(url)
                        .transition(.opacity.combined(with: .scale(scale: reduce ? 1 : 0.97)))
                }
            case .paired:
                VStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 44, weight: .regular))
                        .foregroundStyle(Tone.done)
                        .symbolEffect(.bounce, value: pairing.phase == .paired)
                    Text("Your phone is in").font(.system(size: 14, weight: .semibold))
                }
                .transition(.opacity)
            case .expired:
                VStack(spacing: 10) {
                    Text("This code expired").font(.system(size: 14, weight: .semibold))
                    Button("New Code") { pairing.start() }.buttonStyle(.plain)
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .rayPill(Capsule())
                }
            case .failed(let why):
                Text(why).font(.system(size: 13)).foregroundStyle(.secondary).multilineTextAlignment(.center).padding()
            }
        }
        .frame(width: 252, height: 252)
        .animation(pairing.phase == .preparing ? nil : Motion.enter, value: pairing.phase)
    }

    private var footnote: String {
        switch pairing.phase {
        case .paired: return "Add the page to your Home Screen to keep it one tap away."
        case .ready(let url) where url.hasPrefix("https://"):
            return "Encrypted over Tailscale HTTPS — unlocks live Mac desktop streaming, clipboard & keyboard lock. Works once, expires in 10 min."
        default:
            return tailnet.current == nil
                ? "The link works once and expires in 10 minutes. Your phone must be on the same Wi-Fi."
                : "The link works once and expires in 10 minutes. Enable HTTPS in Tailscale DNS to unlock desktop streaming."
        }
    }
}

/// The card in its window, with the same entrance and exit as the inbox.
struct PairingHost: View {
    @ObservedObject var pairing = Pairing.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    var done: () -> Void

    var body: some View {
        PairingCard(done: done)
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
            .opacity(pairing.shown ? 1 : 0)
            .scaleEffect(pairing.shown || reduce ? 1 : 0.97, anchor: .trailing)
            .offset(x: pairing.shown || reduce ? 0 : 14)
            .blur(radius: pairing.shown || reduce ? 0 : 3)
            .animation(pairing.shown ? Motion.enter : Motion.exit, value: pairing.shown)
            // It stays while you pick up your phone (no click-away); once the
            // phone is in, it goes on its own.
            .onChange(of: pairing.phase) { _, phase in
                guard phase == .paired else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
                    if pairing.phase == .paired && pairing.shown { done() }
                }
            }
    }
}

/// The QR belongs to the viewer socket. Move the same web view into a
/// resizable window on connection so the phone never needs a second scan.
private struct AndroidMirror: NSViewRepresentable {
    var done: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    func makeNSView(context: Context) -> NSView {
        let host = NSView()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator, name: "reflexMirror")
        let viewer = WKWebView(frame: host.bounds, configuration: config)
        viewer.autoresizingMask = [.width, .height]
        viewer.setValue(false, forKey: "drawsBackground")
        viewer.navigationDelegate = context.coordinator
        host.addSubview(viewer)
        context.coordinator.load(viewer)
        return host
    }

    func updateNSView(_ view: NSView, context: Context) {}

    static func dismantleNSView(_ view: NSView, coordinator: Coordinator) {
        coordinator.request?.cancel()
        if let viewer = view.subviews.first as? WKWebView {
            coordinator.detach(viewer)
            viewer.stopLoading()
            viewer.loadHTMLString("", baseURL: nil)
        }
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        let done: () -> Void
        var request: Task<Void, Never>?

        init(done: @escaping () -> Void) { self.done = done }

        func load(_ viewer: WKWebView) {
            request = Task { [weak viewer] in
                let response = await Client.local.authGrant()
                guard !Task.isCancelled, let viewer else { return }
                guard let response, response.ok, let grant = response.grant else {
                    failed(viewer)
                    return
                }
                var parts = URLComponents()
                parts.scheme = "http"
                parts.host = "127.0.0.1"
                parts.port = Int(Settings.shared.port)
                parts.path = "/phone.html"
                parts.queryItems = [URLQueryItem(name: "g", value: grant)]
                guard let url = parts.url else { failed(viewer); return }
                viewer.load(URLRequest(url: url))
            }
        }

        func detach(_ viewer: WKWebView) {
            viewer.configuration.userContentController.removeScriptMessageHandler(forName: "reflexMirror")
            viewer.navigationDelegate = nil
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed(webView)
        }

        private func failed(_ viewer: WKWebView) {
            detach(viewer)
            viewer.loadHTMLString("""
                <style>body{color-scheme:light dark;font:14px system-ui;text-align:center;padding-top:120px}</style>
                Couldn’t reach Reflex. Switch tabs to try again.
                """, baseURL: nil)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let event = message.body as? String,
                  let viewer = message.webView, viewer.window != nil,
                  Pairing.shared.shown, Pairing.shared.mode == .mirror else { return }
            if event == "pin" || event == "qr" {
                Pairing.shared.enteringPIN = event == "pin"
                return
            }
            guard event == "connected" else { return }
            detach(viewer)
            viewer.removeFromSuperview()
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 720),
                                  styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                  backing: .buffered, defer: false)
            window.title = "Mirror Android"
            window.contentMinSize = NSSize(width: 300, height: 360)
            window.contentView = viewer
            window.center()
            done()
            window.makeKeyAndOrderFront(nil)
            window.makeFirstResponder(viewer)
        }
    }
}
