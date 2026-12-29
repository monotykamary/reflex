import AppKit
import AVFoundation
import SwiftUI
import WebKit

// Native macOS Desktops panel (beside the edge rail) + native WKWebView
// desktop viewer window with WebCodecs H.264, Opus mic passthrough, clean
// fullscreen HUD, and click-to-capture desktop input (Homerow, etc.).

@MainActor
final class DesktopsModel: ObservableObject {
    static let shared = DesktopsModel()

    @Published var shown = false
    @Published var cardSize: CGSize = .zero
    @Published private(set) var items: [DesktopInfo] = []
    @Published private(set) var loading = false
    @Published var launching: Set<String> = []
    @Published var stopping: Set<String> = []
    @Published var errorMessage: String?

    private var poll: Timer?

    func startPolling() {
        refresh()
        poll?.invalidate()
        poll = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh(silent: true) }
        }
    }

    func stopPolling() {
        poll?.invalidate()
        poll = nil
    }

    func refresh(silent: Bool = false) {
        if !silent && items.isEmpty { loading = true }
        Onboarding.shared.refresh()
        TailnetState.shared.refresh()
        Task {
            let list = await Client.local.desktops()
            loading = false
            if let list {
                items = list
                errorMessage = nil
            } else if items.isEmpty {
                errorMessage = "reflexd is not answering yet."
            }
        }
    }

    func stop(_ machine: String) {
        guard !stopping.contains(machine) else { return }
        stopping.insert(machine)
        Task {
            _ = await Client.local.desktopStop(machine)
            stopping.remove(machine)
            refresh(silent: true)
        }
    }
}

// MARK: - Native Floating Desktops Card

struct DesktopsCard: View {
    @ObservedObject var model = DesktopsModel.shared
    @ObservedObject var o = Onboarding.shared
    @ObservedObject var camExt = CameraExtensionManager.shared
    @ObservedObject var tailnet = TailnetState.shared
    @State private var listContentHeight: CGFloat = 0
    var openQR: () -> Void
    var openSetup: () -> Void
    var done: () -> Void

    private var missingAny: Bool {
        !o.voxlInstalled || !o.screenRecording || !o.trusted || !o.loopbackReady || !o.cameraExtensionReady || !o.micAllowed || (tailnet.current != nil && tailnet.httpsURL == nil)
    }

    private func headerButton(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: icon).font(.system(size: 12, weight: .medium))
                Text(title).font(.system(size: 12, weight: .semibold)).lineLimit(1)
            }
            .fixedSize(horizontal: true, vertical: false)
            .foregroundStyle(Ink.text)
            .padding(.horizontal, 10)
            .frame(height: 24)
            .rayPill(Capsule())
        }
        .buttonStyle(Pressable())
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Header
            HStack(spacing: 8) {
                Text("Desktops")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Ink.text)
                Spacer()
                Button { model.refresh() } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Ink.dim)
                        .frame(width: 26, height: 26)
                        .contentShape(Rectangle())
                }
                .buttonStyle(Pressable())
                .help("Refresh Macs")

                headerButton("Connect Phone", icon: "qrcode", action: openQR)
                    .help("Pair a phone or mirror Android")
            }

            // Macs list
            if model.loading && model.items.isEmpty {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Discovering your Macs…")
                        .font(.system(size: 12.5))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.vertical, 18)
            } else if model.items.isEmpty {
                Text(model.errorMessage ?? "No streamable Macs found.")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, 16)
            } else {
                let maxListHeight: CGFloat = missingAny ? 220 : 300
                let estHeight = CGFloat(model.items.count) * 56 + CGFloat(max(0, model.items.count - 1)) * 7
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 7) {
                        ForEach(model.items) { d in
                            DesktopMachineRow(
                                desktop: d,
                                isLaunching: model.launching.contains(d.id),
                                isStopping: model.stopping.contains(d.id),
                                onStream: {
                                    done()
                                    DesktopStream.open(d.id, title: d.name)
                                },
                                onStop: { model.stop(d.id) }
                            )
                            if let control = d.cua {
                                ComputerUseControls(control: control) { action in
                                    Task { @MainActor in
                                        let ok = await Client.local.desktopControl(d.id, id: control.id, action: action)
                                        model.refresh(silent: true)
                                        if !ok { NSSound.beep() }
                                        if ok && action == "pause" {
                                            done()
                                            DesktopStream.open(d.id, title: d.name)
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listContentHeight = $0 }
                }
                .frame(height: min(listContentHeight > 0 ? listContentHeight : estHeight, maxListHeight))
            }

            Divider().opacity(0.35)

            if model.items.contains(where: { !$0.local && $0.os != "linux" }) {
                Text("On each remote Mac, run Reflex and install voxl in Setup. Allow Screen Recording for video and review \(MacControlAccess.pane) for control. Phone Remote can stay off.")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // Setup & Permissions
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Text("This Mac · Setup & Permissions")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer()
                    Button("All Settings…", action: openSetup)
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(Tone.working)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }

                if !missingAny {
                    HStack(spacing: 7) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 12.5))
                            .foregroundStyle(Tone.done)
                        Text(readySummary)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    .padding(.vertical, 2)
                } else {
                    if !o.voxlInstalled {
                        setupRow(
                            ok: false,
                            title: "voxl engine",
                            detail: o.working == Onboarding.Tool.voxl.rawValue ? "Installing voxl-server…" : "Required for low-latency streaming",
                            actionTitle: o.installLabel(.voxl),
                            disabled: o.working != nil
                        ) { o.install(.voxl) }
                    }
                    if !o.screenRecording {
                        setupRow(
                            ok: false,
                            title: "Screen Recording",
                            detail: "If missing, use + to add /Applications/Reflex.app",
                            actionTitle: "Allow…"
                        ) { o.openScreenRecordingSettings() }
                    }
                    if !o.trusted {
                        setupRow(
                            ok: false,
                            title: MacControlAccess.pane,
                            detail: "Remote keyboard, mouse & Homerow",
                            actionTitle: o.controlAccess.action
                        ) { AccessGuide.shared.start() }
                    }
                    if !o.loopbackReady {
                        let reload = o.microphoneOnDisk && o.failures["reflex-mic"] == nil
                        setupRow(
                            ok: false,
                            title: "Reflex Microphone",
                            detail: o.microphoneDetail,
                            actionTitle: reload ? "Reload" : "Install",
                            disabled: o.working != nil
                        ) {
                            if reload { o.reloadCoreAudio() } else { o.installMicrophone() }
                        }
                    }
                    if !o.cameraExtensionReady {
                        if camExt.needsRelaunch {
                            setupRow(
                                ok: false,
                                title: "Reflex Camera",
                                detail: "Enabled — relaunch Reflex to connect",
                                actionTitle: "Relaunch"
                            ) { camExt.relaunchApp() }
                        } else if camExt.pendingApproval {
                            setupRow(
                                ok: false,
                                title: "Reflex Camera",
                                detail: "Approve in System Settings → Camera Extensions",
                                actionTitle: "Approve…"
                            ) { o.openCameraExtensionSettings() }
                        } else {
                            setupRow(
                                ok: false,
                                title: "Reflex Camera",
                                detail: camExt.lastError ?? (camExt.activating ? "Activating virtual webcam…" : "Phone & remote camera passthrough"),
                                actionTitle: camExt.activating ? "Enabling…" : "Enable",
                                disabled: camExt.activating
                            ) { o.enableCameraExtension() }
                        }
                    }
                    if !o.micAllowed {
                        setupRow(
                            ok: false,
                            title: "Microphone",
                            detail: "Send this Mac's mic to remote Macs",
                            actionTitle: "Allow…"
                        ) { o.requestMicrophone() }
                    }
                    if tailnet.current != nil && tailnet.httpsURL == nil {
                        setupRow(
                            ok: false,
                            title: "Tailscale HTTPS",
                            detail: "Required for phone WebCodecs & mic",
                            actionTitle: tailnet.configuringHTTPS ? "Enabling…" : "Enable",
                            disabled: tailnet.configuringHTTPS
                        ) { tailnet.enableHTTPS() }
                    }
                }
            }

            // Footer
            HStack(spacing: 8) {
                Button {
                    done()
                    DesktopStream.openWebApp()
                } label: {
                    Text("Open Web App")
                        .font(.system(size: 13, weight: .semibold))
                        .lineLimit(1)
                        .foregroundStyle(Ink.text)
                        .frame(maxWidth: .infinity, minHeight: 34)
                        .rayPill(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .contentShape(Rectangle())
                }
                .buttonStyle(Pressable())

                Button(action: done) {
                    Text("Done")
                        .font(.system(size: 13, weight: .semibold))
                        .lineLimit(1)
                        .foregroundStyle(Ink.text)
                        .frame(width: 78, height: 34)
                        .rayPill(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .contentShape(Rectangle())
                }
                .buttonStyle(Pressable())
                .keyboardShortcut(.defaultAction)
            }
            .padding(.top, 2)
        }
        .padding(16)
        .frame(width: 376)
        .raySurface(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .onGeometryChange(for: CGSize.self) { $0.size } action: { model.cardSize = $0 }
        .onDisappear { model.stopPolling() }
    }

    private var readySummary: String {
        var parts: [String] = []
        if let v = o.voxlVersion { parts.append("voxl \(v)") } else { parts.append("voxl") }
        if let bh = o.loopbackDeviceName { parts.append(bh) }
        if o.cameraExtensionReady { parts.append("Reflex Camera") }
        if tailnet.httpsURL != nil { parts.append("HTTPS") }
        return "Ready · " + parts.joined(separator: " · ")
    }

    @ViewBuilder
    private func setupRow(
        ok: Bool,
        title: String,
        detail: String,
        actionTitle: String,
        disabled: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        HStack(spacing: 8) {
            Image(systemName: ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                .font(.system(size: 13))
                .foregroundStyle(ok ? Tone.done : Tone.blocked)
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Ink.text)
                    .lineLimit(1)
                Text(detail)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            Spacer(minLength: 6)
            Button(action: action) {
                Text(actionTitle)
                    .font(.system(size: 12, weight: .semibold))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .foregroundStyle(Ink.text)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .rayPill(Capsule())
            }
            .buttonStyle(Pressable())
            .layoutPriority(1)
            .disabled(disabled)
            .opacity(disabled ? 0.55 : 1)
        }
        .padding(.vertical, 2)
    }
}

private struct DesktopMachineRow: View {
    var desktop: DesktopInfo
    var isLaunching: Bool
    var isStopping: Bool
    var onStream: () -> Void
    var onStop: () -> Void

    private var iconName: String {
        let hay = "\(desktop.name) \(desktop.host ?? "") \(desktop.model ?? "") \(desktop.os ?? "")".lowercased()
        if hay.contains("google cloud") || hay.contains("gcp") || hay.contains("instabox") || desktop.os == "linux" { return "server.rack" }
        if hay.contains("mini") { return "macmini" }
        if hay.contains("studio") { return "macstudio" }
        return "laptopcomputer"
    }

    private var isLive: Bool { desktop.phase == "running" }

    private var subtitle: String {
        if !desktop.online { return "Offline" }
        if let err = desktop.error, !err.isEmpty { return err }
        var bits: [String] = []
        if isLive {
            bits.append(desktop.viewers > 0 ? "Live · \(desktop.viewers) viewing" : "Running")
        } else if desktop.directUrl?.isEmpty == false {
            bits.append("Direct HTTPS")
        } else if let model = desktop.model, !model.isEmpty, !desktop.local {
            bits.append(model)
        } else {
            bits.append(desktop.local ? "This Mac" : "Connected")
        }
        if !desktop.local && desktop.os != "linux" {
            if let relay = desktop.relayAvailable {
                bits.append(relay ? "Reflex relay" : "SSH fallback")
            } else {
                bits.append("Relay unchecked")
            }
            if let installed = desktop.voxlInstalled {
                bits.append(installed ? "voxl installed" : "Install voxl")
            } else {
                bits.append("voxl unchecked")
            }
        }
        if let mic = desktop.micDevice, !mic.isEmpty {
            bits.append(mic)
        } else if desktop.micMissingLoopback == true {
            bits.append("No mic loopback")
        }
        return bits.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 10) {
            ZStack(alignment: .bottomTrailing) {
                Image(systemName: iconName)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(desktop.online ? Ink.text : Ink.dim)
                    .frame(width: 32, height: 32)
                    .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                if isLive {
                    Circle()
                        .fill(Tone.done)
                        .frame(width: 8, height: 8)
                        .overlay(Circle().stroke(Color.black.opacity(0.6), lineWidth: 1.2))
                        .offset(x: 2, y: 2)
                }
            }

            VStack(alignment: .leading, spacing: 2) {
                Text(desktop.name)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(desktop.online ? Ink.text : Ink.dim)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Text(subtitle)
                    .font(.system(size: 11.5))
                    .foregroundStyle(desktop.error?.isEmpty == false ? Tone.blocked : Color.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)

            if desktop.online {
                HStack(spacing: 6) {
                    if isLive {
                        Button(action: onStop) {
                            Image(systemName: isStopping ? "ellipsis" : "stop.fill")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 26, height: 26)
                                .rayPill(Circle())
                        }
                        .buttonStyle(Pressable())
                        .disabled(isStopping)
                        .help("Stop stream")
                    }
                    Button(action: onStream) {
                        Text(isLaunching ? "Opening…" : isLive ? "Connect" : "Stream")
                            .font(.system(size: 12, weight: .semibold))
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .foregroundStyle(Ink.text)
                            .padding(.horizontal, 12).padding(.vertical, 5)
                            .rayPill(Capsule())
                    }
                    .buttonStyle(Pressable())
                    .disabled(isLaunching)
                }
                .layoutPriority(1)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 9)
        .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

struct DesktopsHost: View {
    @ObservedObject var model = DesktopsModel.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    var openQR: () -> Void
    var openSetup: () -> Void
    var done: () -> Void

    var body: some View {
        DesktopsCard(openQR: openQR, openSetup: openSetup, done: done)
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
            .opacity(model.shown ? 1 : 0)
            .scaleEffect(model.shown || reduce ? 1 : 0.97, anchor: .trailing)
            .offset(x: model.shown || reduce ? 0 : 14)
            .blur(radius: model.shown || reduce ? 0 : 3)
            .animation(model.shown ? Motion.enter : Motion.exit, value: model.shown)
    }
}

// MARK: - Native macOS Desktop Viewer

// Only a real click delivered to this window can start capture. A page
// message, a reload or a focus change cannot acquire the system event tap.
private final class StreamWindow: NSWindow {
    var onClick: ((NSPoint) -> Void)?

    override func sendEvent(_ event: NSEvent) {
        super.sendEvent(event)
        if event.type == .leftMouseDown { onClick?(event.locationInWindow) }
    }
}

@MainActor
final class DesktopStreamWindowController: NSWindowController, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private static var openWindows: [String: DesktopStreamWindowController] = [:]

    /// Screen frames currently occupied by an active/visible fullscreen Reflex
    /// desktop-stream window so `EdgeReveal` hides the rail on those screens.
    static func fullScreenScreens() -> [CGRect] {
        var out: [CGRect] = []
        for ctrl in openWindows.values {
            guard let win = ctrl.window,
                  win.isVisible,
                  win.isOnActiveSpace,
                  ctrl.isFullScreen || win.styleMask.contains(.fullScreen),
                  let frame = win.screen?.frame else { continue }
            if !out.contains(frame) { out.append(frame) }
        }
        return out
    }

    let machine: String
    let displayTitle: String
    private let webView: WKWebView
    private var lastURL: URL?
    private var isFullScreen = false
    private let capture = StreamInputCapture()
    private var clickGeneration = 0
    private var appResignObserver: NSObjectProtocol?

    static func open(machine: String, title: String?, url: URL) {
        if let existing = openWindows[machine] {
            existing.load(url: url)
            AppDelegate.activateSelf()
            existing.window?.makeKeyAndOrderFront(nil)
            return
        }
        let ctrl = DesktopStreamWindowController(machine: machine, title: title ?? machine, url: url)
        openWindows[machine] = ctrl
        AppDelegate.activateSelf()
        ctrl.showWindow(nil)
        ctrl.window?.makeKeyAndOrderFront(nil)
    }

    private init(machine: String, title: String, url: URL) {
        self.machine = machine
        self.displayTitle = title
        self.lastURL = url

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.isElementFullscreenEnabled = true

        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
        wv.setValue(false, forKey: "drawsBackground")
        wv.allowsBackForwardNavigationGestures = false
        self.webView = wv

        let win = StreamWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = "\(title) — Reflex Desktop"
        win.isReleasedWhenClosed = false
        win.tabbingMode = .disallowed
        win.backgroundColor = NSColor(srgbRed: 0.043, green: 0.043, blue: 0.051, alpha: 1)
        win.collectionBehavior = [.fullScreenPrimary, .managed]
        win.contentMinSize = NSSize(width: 640, height: 420)
        win.contentView = wv
        win.center()

        super.init(window: win)
        win.delegate = self
        wv.uiDelegate = self
        wv.navigationDelegate = self
        config.userContentController.add(WeakScriptMessageHandler(self), name: "reflexNative")

        win.onClick = { [weak self] point in self?.clicked(point) }
        capture.onRelease = { [weak self] in self?.releaseCapture() }
        capture.bounds = { [weak self] in
            guard let self, let window, window.isKeyWindow, NSApp.isActive,
                  let screen = NSScreen.screens.first else { return nil }
            // Quartz uses a top-left origin on the primary display, even
            // when the viewer is on a different screen.
            let rect = window.convertToScreen(webView.convert(webView.visibleRect, to: nil))
            return CGRect(x: rect.minX, y: screen.frame.maxY - rect.maxY,
                          width: rect.width, height: rect.height)
        }
        capture.onKeyEvent = { [weak self] type, key, code, mods in
            self?.forwardKeyToWebView(type: type, key: key, code: code, mods: mods)
        }
        capture.onExitFullscreenShortcut = { [weak self] in
            guard let self else { return }
            releaseCapture()
            if isFullScreen { window?.toggleFullScreen(nil) }
        }

        appResignObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didResignActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.releaseCapture() }
        }

        load(url: url)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func load(url: URL) {
        releaseCapture()
        lastURL = url
        webView.load(URLRequest(url: url))
    }

    private func syncOverlayFullscreen() {
        let captured = capture.active
        let js = "window.__reflexNativeFullscreen && window.__reflexNativeFullscreen(\(isFullScreen ? "true" : "false"), \(captured ? "true" : "false"));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func clicked(_ point: NSPoint) {
        clickGeneration += 1
        let generation = clickGeneration
        let clickedAt = ProcessInfo.processInfo.systemUptime
        let p = webView.convert(point, from: nil)
        let bounds = webView.bounds
        guard !webView.isLoading, bounds.contains(p), let url = webView.url, let lastURL,
              url.scheme == lastURL.scheme, url.host == lastURL.host, url.port == lastURL.port,
              url.path == lastURL.path else { releaseCapture(); return }
        let x = (p.x - bounds.minX) / bounds.width
        let y = (p.y - bounds.minY) / bounds.height
        webView.callAsyncJavaScript(
            "return window.__reflexNativeCanCapture?.(x,y) === true",
            arguments: ["x": x, "y": webView.isFlipped ? y : 1 - y], in: nil, in: .page
        ) { [weak self] result in
            guard let self, generation == self.clickGeneration,
                  let window = self.window, window.isKeyWindow, NSApp.isActive else { return }
            guard case .success(let allowed) = result, allowed as? Bool == true else {
                self.releaseCapture()
                return
            }
            // A stalled web process must not capture input long after the click.
            guard !self.capture.active, ProcessInfo.processInfo.systemUptime - clickedAt < 0.75 else { return }
            self.capture.start()
            self.webView.evaluateJavaScript(self.capture.active
                ? "window.__reflexNativeCapture?.('captured')"
                : "window.__reflexNativeCapture?.('unavailable')")
        }
    }

    private func releaseCapture() {
        clickGeneration += 1
        guard capture.active else { return }
        capture.stop()
        webView.evaluateJavaScript("window.__reflexNativeCapture?.('released')")
    }

    private func forwardKeyToWebView(type: String, key: String, code: String, mods: StreamInputCapture.Mods) {
        guard let keyJSON = jsonString(key), let codeJSON = jsonString(code) else { return }
        let js = "window.__reflexNativeKey && window.__reflexNativeKey('\(type)', \(keyJSON), \(codeJSON), {meta:\(mods.meta),ctrl:\(mods.ctrl),alt:\(mods.alt),shift:\(mods.shift),repeat:\(mods.isRepeat)});"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func jsonString(_ s: String) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: [s]),
              let arr = String(data: data, encoding: .utf8),
              arr.count >= 2 else { return nil }
        return String(arr.dropFirst().dropLast())
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, matchesStream(message.frameInfo.securityOrigin),
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }
        switch action {
        case "releaseCapture":
            releaseCapture()
        case "toggleFullscreen":
            window?.toggleFullScreen(nil)
        case "close":
            window?.close()
        case "openBrowser":
            DesktopStream.openInBrowser(machine)
        default:
            break
        }
    }

    private func matchesStream(_ origin: WKSecurityOrigin) -> Bool {
        guard let url = lastURL, url.scheme == origin.protocol, url.host == origin.host else { return false }
        let standard = origin.protocol == "https" ? 443 : 80
        return (url.port ?? standard) == (origin.port == 0 ? standard : origin.port)
    }

    // MARK: WKUIDelegate & WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void
    ) {
        guard frame.isMainFrame, matchesStream(origin) else { return decisionHandler(.deny) }
        switch type {
        case .microphone:
            let st = AVCaptureDevice.authorizationStatus(for: .audio)
            if st == .authorized {
                decisionHandler(.grant)
            } else if st == .notDetermined {
                AVCaptureDevice.requestAccess(for: .audio) { granted in
                    Task { @MainActor in
                        Onboarding.shared.refresh()
                        decisionHandler(granted ? .grant : .deny)
                    }
                }
            } else {
                decisionHandler(.deny)
            }
        case .camera:
            let st = AVCaptureDevice.authorizationStatus(for: .video)
            if st == .authorized {
                decisionHandler(.grant)
            } else if st == .notDetermined {
                AVCaptureDevice.requestAccess(for: .video) { granted in
                    Task { @MainActor in
                        Onboarding.shared.refresh()
                        decisionHandler(granted ? .grant : .deny)
                    }
                }
            } else {
                decisionHandler(.deny)
            }
        case .cameraAndMicrophone:
            AVCaptureDevice.requestAccess(for: .audio) { micOK in
                AVCaptureDevice.requestAccess(for: .video) { camOK in
                    Task { @MainActor in
                        Onboarding.shared.refresh()
                        decisionHandler((micOK && camOK) ? .grant : .deny)
                    }
                }
            }
        @unknown default:
            decisionHandler(.prompt)
        }
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        releaseCapture()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        releaseCapture()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        syncOverlayFullscreen()
    }

    // MARK: NSWindowDelegate

    func windowWillEnterFullScreen(_ notification: Notification) {
        isFullScreen = true
        AppDelegate.current?.refreshFullScreenRail()
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        isFullScreen = true
        syncOverlayFullscreen()
        AppDelegate.current?.refreshFullScreenRail()
    }

    func windowWillExitFullScreen(_ notification: Notification) {
        isFullScreen = false
        releaseCapture()
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        isFullScreen = false
        syncOverlayFullscreen()
        AppDelegate.current?.refreshFullScreenRail()
    }

    func windowDidResignKey(_ notification: Notification) {
        releaseCapture()
    }

    func windowWillMiniaturize(_ notification: Notification) {
        releaseCapture()
    }

    func windowWillClose(_ notification: Notification) {
        isFullScreen = false
        releaseCapture()
        if let obs = appResignObserver {
            NotificationCenter.default.removeObserver(obs)
            appResignObserver = nil
        }
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "reflexNative")
        webView.loadHTMLString("", baseURL: nil)
        Self.openWindows.removeValue(forKey: machine)
        AppDelegate.current?.refreshFullScreenRail()
    }
}

/// Breaks the retain cycle between `WKUserContentController` and the window controller.
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

private struct ComputerUseControls: View {
    let control: ComputerUse
    let send: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("\(control.controller) · \(control.busy ? "running" : control.state) · \(control.tool)")
                .font(.caption.bold()).foregroundStyle(.orange)
            if control.existingProfile {
                Text("Includes signed-in Chromium profile").font(.caption.bold()).foregroundStyle(.red)
            }
            Text(control.observe ? "Screen reads only · expires after 5 min idle" : "Full desktop access · expires after 5 min idle").font(.caption)
            HStack {
                switch control.state {
                case "pending": Button(control.observe ? "Allow viewing" : control.existingProfile ? "Allow control + profile" : "Allow control") { send("approve") }
                case "active": Button("Take over") { send("pause") }
                case "paused": Button("Resume") { send("resume") }
                default: EmptyView()
                }
                Button(control.state == "pending" ? "Deny" : "Stop", role: .destructive) { send("stop") }
            }.controlSize(.small)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8)
    }
}
