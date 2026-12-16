import SwiftUI
import WebKit

// Pairing and viewing have independent one-use secrets. Only the Mac joins
// them in a QR, and only the Android scanner needs the viewer half.
@MainActor
final class Pairing: ObservableObject {
    static let shared = Pairing()

    enum Phase: Equatable { case preparing, ready(String), paired, pin, failed(String) }
    @Published private(set) var phase: Phase = .preparing
    @Published private(set) var viewerID: UUID?
    @Published private(set) var ticket: String?
    @Published var shown = false
    @Published var cardSize: CGSize = .zero

    private var file: URL { Settings.supportDir.appendingPathComponent("pair.txt") }
    private var code = ""
    private var watch: Timer?
    private var expires = Date.distantPast
    private var viewerDeadline = Date.distantPast

    func enterPIN() {
        stop()
        phase = .pin
        viewerID = UUID()
    }

    func start() {
        stop()
        phase = .preparing
        let s = Settings.shared
        if !s.remote {
            s.remote = true
            Daemon.shared.restart()
        }
        code = (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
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
                    issue(httpsURL)
                    return
                }
            }
            let host = tailnet?.host ?? Remote.addresses.first ?? "127.0.0.1"
            issue("http://\(host):\(s.port)")
        }
    }

    private func issue(_ base: String) {
        do {
            try code.write(to: file, atomically: true, encoding: .utf8)
        } catch {
            phase = .failed("Couldn’t create a pairing code. Close this panel and try again.")
            return
        }
        phase = .ready("\(base)/connect.html#\(code)")
        expires = Date().addingTimeInterval(120)
        // The Android app only accepts Tailscale HTTPS. LAN pairing still
        // works in a browser even if WebKit or the viewer is unavailable.
        if base.hasPrefix("https://") {
            viewerDeadline = Date().addingTimeInterval(10)
            viewerID = UUID()
        }
        watch = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.check() }
        }
    }

    func viewerEvent(_ event: String) {
        if event == "unavailable" {
            viewerID = nil
            ticket = nil
        } else if event.range(of: #"^reflex-mirror:[0-9a-f]{32}\z"#, options: .regularExpression) != nil {
            ticket = String(event.suffix(32))
        }
    }

    private func check() {
        guard shown, watch != nil else { return }
        if case .ready = phase, (try? String(contentsOf: file, encoding: .utf8))?.isEmpty == true {
            // Pairing is complete. A later sharing request gets a fresh viewer.
            phase = .paired
            stop()
            return
        }
        if ticket == nil && viewerID != nil && Date() > viewerDeadline { viewerID = nil }
        if Date() >= expires {
            start()
        }
    }

    func stop() {
        watch?.invalidate()
        watch = nil
        viewerID = nil
        ticket = nil
        code = ""
        try? FileManager.default.removeItem(at: file)
    }

    func reset() {
        stop()
        phase = .preparing
    }
}

struct PairingCard: View {
    @ObservedObject var pairing = Pairing.shared
    var done: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Text("Connect Phone")
                .font(.system(size: 18, weight: .semibold))
            Text(instructions)
                .font(.system(size: 13))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            ZStack {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(Color.primary.opacity(0.06))
                // Keep this view in the same position across ready → paired.
                if let id = pairing.viewerID {
                    AndroidMirror(id: id, pin: pairing.phase == .pin, done: done)
                        .id(id)
                        .allowsHitTesting(pairing.phase == .pin)
                }
                pairingCode
            }
            .frame(width: 252, height: 252)
            Text(footnote)
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button(pairing.phase == .pin ? "Scan QR instead" : "Enter PIN instead") {
                if pairing.phase == .pin { pairing.start() } else { pairing.enterPIN() }
            }
            .buttonStyle(.plain)
            .font(.system(size: 13, weight: .semibold))
            doneButton
        }
        .padding(20)
        .frame(width: 300)
        .raySurface(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { pairing.cardSize = $0 }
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
        switch pairing.phase {
        case .pin: return "Tap Share with PIN on your phone, then enter the eight digits here."
        case .paired: return "You can now open your Reflex sessions on this phone."
        default: return "Scan to pair your phone. To mirror a paired Android, choose Scan to share in the app."
        }
    }

    @ViewBuilder private var pairingCode: some View {
        switch pairing.phase {
        case .preparing:
            ProgressView()
        case .ready(let link):
            if pairing.viewerID != nil && pairing.ticket == nil {
                ProgressView()
            } else if let img = Remote.qr(link + (pairing.ticket.map { "." + $0 } ?? "")) {
                Image(nsImage: img).interpolation(.none).resizable()
                    .frame(width: 202, height: 202)
                    .padding(16)
                    .background(.white, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .accessibilityLabel("One-time phone connection code")
            }
        case .paired:
            VStack(spacing: 10) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 44)).foregroundStyle(Tone.done)
                Text("Phone connected").font(.system(size: 14, weight: .semibold))
            }
        case .failed(let why):
            Text(why).font(.system(size: 13)).foregroundStyle(.secondary).multilineTextAlignment(.center).padding()
        case .pin: EmptyView()
        }
    }

    private var footnote: String {
        switch pairing.phase {
        case .paired: return "You’re ready to use Reflex."
        case .pin: return "Only enter a PIN from your own phone."
        case .ready where pairing.viewerID == nil: return "Browser pairing only. Use Tailscale HTTPS for Android sharing or enter a PIN."
        default: return "Grants access to your sessions. The code refreshes every two minutes."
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
            .onChange(of: pairing.phase == .paired && pairing.viewerID == nil) { _, finished in
                guard finished else { return }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
                    if pairing.shown && pairing.phase == .paired && pairing.viewerID == nil { done() }
                }
            }
    }
}

/// The QR belongs to the viewer socket. Move the same web view into a
/// resizable window on connection so the phone never needs a second scan.
private struct AndroidMirror: NSViewRepresentable {
    let id: UUID
    let pin: Bool
    var done: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(id: id, done: done) }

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
        context.coordinator.load(viewer, pin: pin)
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
        let id: UUID
        let done: () -> Void
        let browser = DesktopStream.prefersBrowser
        var request: Task<Void, Never>?

        init(id: UUID, done: @escaping () -> Void) { self.id = id; self.done = done }

        func load(_ viewer: WKWebView, pin: Bool, handoff: String? = nil) {
            request = Task { [weak viewer] in
                let response = await Client.local.authGrant()
                guard !Task.isCancelled, Pairing.shared.viewerID == id, let viewer else { return }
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
                if let handoff {
                    parts.fragment = handoff
                    guard Pairing.shared.shown, let url = parts.url, NSWorkspace.shared.open(url) else {
                        failed(viewer)
                        return
                    }
                    done()
                    return
                }
                parts.queryItems?.append(URLQueryItem(name: "method", value: pin ? "pin" : "qr"))
                if browser { parts.queryItems?.append(URLQueryItem(name: "browser", value: "1")) }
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
            guard Pairing.shared.viewerID == id else { return }
            if Pairing.shared.phase != .pin {
                Pairing.shared.viewerEvent("unavailable")
                return
            }
            viewer.loadHTMLString("""
                <style>body{color-scheme:light dark;font:14px system-ui;text-align:center;padding-top:120px}</style>
                Couldn’t reach Reflex. Reopen Connect Phone to try again.
                """, baseURL: nil)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let event = message.body as? String,
                  let viewer = message.webView, viewer.window != nil,
                  Pairing.shared.shown, Pairing.shared.viewerID == id else { return }
            if browser, event.range(of: #"^reflex-view:[0-9a-f]{32}\z"#, options: .regularExpression) != nil {
                detach(viewer)
                load(viewer, pin: false, handoff: event)
                return
            }
            guard event == "connected" else {
                if Pairing.shared.phase != .pin { Pairing.shared.viewerEvent(event) }
                return
            }
            detach(viewer)
            viewer.removeFromSuperview()
            done()
            MirrorWindowController.open(viewer)
        }
    }
}
