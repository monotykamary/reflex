import ReflexShared
import SwiftUI

// ReflexiOS App Entry Point — supports Simulator & Preview verification launch arguments:
//   --demo
//   --demo-posture=cover|clamshell|unfolded|portrait|landscape
//   --demo-screen=desktop|agents|feed|terminal|profiles|settings
//   --demo-keydeck
//   --demo-dictation
//   --demo-draglock
//   --demo-unlock
//   --demo-macmic
//   --demo-shortcuts
//   --demo-zoom=2.5
//   --demo-debug-pill

@main
public struct ReflexiOSApp: App {
    @StateObject private var store: ReflexMobileStore
    @StateObject private var postureEngine: DuoPostureEngine
    @StateObject private var remote: RemoteDesktopState
    @StateObject private var keyDeck: KeyDeckState
    @StateObject private var speech: KeyDeckSpeechEngine
    private let showDebugPill: Bool
    private let initialOpenTerminal: Bool
    private let demoTour: String?
    private let e2eTypeText: String?
    private let e2eFeedSlide: Int?
    private let e2eLiveTourURL: URL?
    private let e2eLiveTourToken: String
    private let preferLandscape: Bool

    public init() {
        _ = ReflexCoreBridge.bootstrap()
        ReflexTerminalFonts.registerBundledFontsIfNeeded()
        let args = ProcessInfo.processInfo.arguments
        #if DEBUG
        let demo = args.contains("--demo") || args.contains { $0.hasPrefix("--demo-") }

        #else
        let demo = false
        #endif

        // Parse --demo-posture=... or --posture=...
        let initialPosture: DevicePosture? = (args.first(where: { $0.hasPrefix("--demo-posture=") })
            .map { String($0.dropFirst("--demo-posture=".count)) }
            ?? args.first(where: { $0.hasPrefix("--posture=") })
            .map { String($0.dropFirst("--posture=".count)) })
            .flatMap { DevicePosture(rawValue: $0) }

        if args.contains("--unpair") {
            UserDefaults.standard.removeObject(forKey: "reflex.serverURL")
            UserDefaults.standard.removeObject(forKey: "reflex.serverName")
            DeviceKeychain.delete(account: "daemon-token")
        }

        let store = ReflexMobileStore(demoMode: demo)

        // Optional live E2E server configuration via launch arguments
        if let urlArg = args.first(where: { $0.hasPrefix("--server-url=") }) {
            let raw = String(urlArg.dropFirst("--server-url=".count))
            let token = args.first(where: { $0.hasPrefix("--server-token=") })
                .map { String($0.dropFirst("--server-token=".count)) } ?? ""
            let name = args.first(where: { $0.hasPrefix("--server-name=") })
                .map { String($0.dropFirst("--server-name=".count)) }
            if let url = URL(string: raw) {
                store.configureServer(url: url, token: token, name: name)
            }
        }

        let postureEngine = DuoPostureEngine(initialOverride: initialPosture)
        let desktop = store.desktops.first ?? DemoFixtures.desktops[0]
        let remote = RemoteDesktopState(desktop: desktop, isDemoMode: demo)
        let keyDeck = KeyDeckState()
        let speech = KeyDeckSpeechEngine(demoMode: demo)
        ReflexNotificationManager.shared.configure(store: store)

        var openTerminal = args.contains("--open-terminal")
        // Parse --demo-screen=... or --screen=...
        let screenName: String? = args.first(where: { $0.hasPrefix("--demo-screen=") })
            .map { String($0.dropFirst("--demo-screen=".count)) }
            ?? args.first(where: { $0.hasPrefix("--screen=") })
            .map { String($0.dropFirst("--screen=".count)) }

        if let screen = screenName {
            switch screen {
            case "desktop":
                if let first = store.desktops.first {
                    store.launchDesktop(first)
                } else if demo {
                    store.launchDesktop(desktop)
                } else {
                    store.selectedTab = .desktops
                }
            case "terminal":
                store.selectedTab = .agents
                openTerminal = true
            case "feed":
                store.selectedTab = .feed
            case "desktops":
                store.selectedTab = .desktops
            case "profiles":
                store.selectedTab = .profiles
            case "settings":
                store.selectedTab = .settings
            default:
                store.selectedTab = .agents
            }
        }

        if let openDesktopId = args.first(where: { $0.hasPrefix("--open-desktop=") })
            .map({ String($0.dropFirst("--open-desktop=".count)) }), !openDesktopId.isEmpty {
            let target = store.desktops.first(where: { $0.id == openDesktopId }) ?? DesktopInfo(
                cua: nil,
                id: openDesktopId,
                name: openDesktopId == "this-mac" ? store.serverName : openDesktopId,
                local: openDesktopId == "this-mac",
                online: true,
                host: URL(string: store.serverURLString)?.host,
                os: "macos",
                model: "Mac",
                phase: "live",
                viewers: 1,
                readOnly: false,
                relayAvailable: true,
                voxlInstalled: true,
                voxlVersion: nil,
                errorCode: nil,
                error: nil,
                accessibilityWarning: false,
                micDevice: nil,
                micMissingLoopback: false,
                url: "/desktop/\(openDesktopId)/",
                directUrl: nil
            )
            remote.desktop = target
            store.launchDesktop(target)
        }

        if args.contains("--demo-keydeck") {
            if store.activeDesktop == nil { store.launchDesktop(desktop) }
            remote.showKeyboard = true
        }
        if args.contains("--demo-dictation") {
            if store.activeDesktop == nil { store.launchDesktop(desktop) }
            remote.showKeyboard = true
            speech.startDictation(initialText: "Hey Claude, change the background in the home screen.")
        }
        if args.contains("--demo-draglock") {
            if store.activeDesktop == nil { store.launchDesktop(desktop) }
            remote.isDragLocked = true
        }
        if args.contains("--demo-unlock") {
            if store.activeDesktop == nil { store.launchDesktop(desktop) }
            remote.macScreenLocked = true
        }
        if args.contains("--demo-macmic") {
            if store.activeDesktop == nil { store.launchDesktop(desktop) }
            speech.triggerMacListeningPrompt(appName: "Zoom")
        }
        if args.contains("--demo-macmic-live") {
            if store.activeDesktop == nil { store.launchDesktop(desktop) }
            speech.approveMacMic(always: false)
        }
        if args.contains("--demo-lit-key") {
            keyDeck.activeKeyID = "c-r"
        }
        if args.contains("--demo-shortcuts") {
            keyDeck.showShortcutBuilder = true
        }
        if let zoomArg = args.first(where: { $0.hasPrefix("--demo-zoom=") }),
           let z = Double(zoomArg.dropFirst("--demo-zoom=".count)) {
            if store.activeDesktop == nil { store.launchDesktop(desktop) }
            remote.zoomScale = CGFloat(max(1.0, min(4.0, z)))
        }
        let tourArg = args.first(where: { $0.hasPrefix("--demo-tour=") })
            .map { String($0.dropFirst("--demo-tour=".count)) }
        let typeArg = args.first(where: { $0.hasPrefix("--e2e-type=") })
            .map { String($0.dropFirst("--e2e-type=".count)) }
        let slideArg = args.first(where: { $0.hasPrefix("--e2e-feed-slide=") })
            .flatMap { Int($0.dropFirst("--e2e-feed-slide=".count)) }
        let e2eTourURL = args.first(where: { $0.hasPrefix("--e2e-tour-url=") })
            .flatMap { URL(string: String($0.dropFirst("--e2e-tour-url=".count))) }
        let e2eTourTok = args.first(where: { $0.hasPrefix("--server-token=") })
            .map { String($0.dropFirst("--server-token=".count)) } ?? ""

        _store = StateObject(wrappedValue: store)
        _postureEngine = StateObject(wrappedValue: postureEngine)
        _remote = StateObject(wrappedValue: remote)
        _keyDeck = StateObject(wrappedValue: keyDeck)
        _speech = StateObject(wrappedValue: speech)
        showDebugPill = args.contains("--demo-debug-pill")
        initialOpenTerminal = openTerminal
        demoTour = tourArg
        e2eTypeText = typeArg
        e2eFeedSlide = slideArg
        e2eLiveTourURL = e2eTourURL
        e2eLiveTourToken = e2eTourTok
        preferLandscape = args.contains("--demo-landscape")
    }

    public var body: some Scene {
        WindowGroup {
            MainShellView(
                store: store,
                postureEngine: postureEngine,
                remote: remote,
                keyDeck: keyDeck,
                speech: speech,
                showPostureDebugPill: showDebugPill,
                initialOpenTerminal: initialOpenTerminal
            )
            .preferredColorScheme(store.appearanceMode.preferredColorScheme)
            .onOpenURL { url in
                _ = store.handleDeepLinkURL(url)
            }
            .alert("Voice typing", isPresented: Binding(
                get: { speech.speechError != nil },
                set: { if !$0 { speech.speechError = nil } }
            )) { Button("OK") { speech.speechError = nil } } message: {
                Text(speech.speechError ?? "")
            }
            .task {
                if preferLandscape {
                    for scene in UIApplication.shared.connectedScenes {
                        if let windowScene = scene as? UIWindowScene {
                            windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight)) { _ in }
                        }
                    }
                }
                if let slide = e2eFeedSlide {
                    try? await Task.sleep(for: .milliseconds(1400))
                    NotificationCenter.default.post(name: Notification.Name("reflex.e2e.feedSlide"), object: nil, userInfo: ["index": slide])
                }
                if let text = e2eTypeText, !text.isEmpty {
                    try? await Task.sleep(for: .milliseconds(2100))
                    for ch in text {
                        NotificationCenter.default.post(name: Notification.Name("reflex.e2e.termType"), object: nil, userInfo: ["text": String(ch)])
                        try? await Task.sleep(for: .milliseconds(45))
                    }
                }
                if let tourURL = e2eLiveTourURL {
                    await runLiveE2ETour(url: tourURL, token: e2eLiveTourToken)
                } else if let demoTour {
                    await runDemoTour(demoTour)
                }
            }
        }
    }

    @MainActor
    private func runLiveE2ETour(url: URL, token: String) async {
        // 1. Onboarding screen (unpaired)
        store.unpair()
        try? await Task.sleep(for: .milliseconds(2200))

        // 2. Pair to live local E2E Reflex server -> Agents screen
        store.configureServer(url: url, token: token, name: "Tom's Mac mini")
        store.selectedTab = .agents
        try? await Task.sleep(for: .milliseconds(2800))

        // 3. Feed Reels: Slide 1 (real live PNG) -> Slide 2 (404 clean missing-media placeholder) -> Post 2 (Markdown decision)
        store.selectedTab = .feed
        try? await Task.sleep(for: .milliseconds(2400))
        NotificationCenter.default.post(name: Notification.Name("reflex.e2e.feedSlide"), object: nil, userInfo: ["index": 1])
        try? await Task.sleep(for: .milliseconds(2400))
        NotificationCenter.default.post(name: Notification.Name("reflex.e2e.feedPost"), object: nil, userInfo: ["index": 1])
        try? await Task.sleep(for: .milliseconds(2000))

        // 4. Native Terminal: live /ws/term with GeistMono/JuliaMono/Nerd glyphs + real Rust OptimisticEchoEngine cell-grid prediction + KeyDeck
        store.selectedTab = .agents
        NotificationCenter.default.post(name: Notification.Name("reflex.e2e.openTerminal"), object: nil, userInfo: ["open": true, "pane": "core:pane-claude-live"])
        try? await Task.sleep(for: .milliseconds(1800))
        for ch in "echo ok" {
            NotificationCenter.default.post(name: Notification.Name("reflex.e2e.termType"), object: nil, userInfo: ["text": String(ch)])
            try? await Task.sleep(for: .milliseconds(65))
        }
        try? await Task.sleep(for: .milliseconds(1500))
        NotificationCenter.default.post(name: Notification.Name("reflex.e2e.termType"), object: nil, userInfo: ["text": "\r"])
        try? await Task.sleep(for: .milliseconds(1400))

        // 4b. Briefly showcase Mac Observer pill (120x34) + Clamshell KeyDeck (zero fake icons)
        NotificationCenter.default.post(name: Notification.Name("reflex.e2e.openTerminal"), object: nil, userInfo: ["open": true, "pane": "core:pane-pi-wide"])
        try? await Task.sleep(for: .milliseconds(2000))
        NotificationCenter.default.post(name: Notification.Name("reflex.e2e.openTerminal"), object: nil, userInfo: ["open": false])

        // 5. Desktops list -> Launch Live WKWebView Canvas Stream (zero DemoMacDesktopCanvas!)
        store.selectedTab = .desktops
        try? await Task.sleep(for: .milliseconds(2200))
        if let first = store.desktops.first {
            remote.desktop = first
            store.launchDesktop(first, readOnly: false)
        }
        try? await Task.sleep(for: .milliseconds(3200))
        store.exitDesktop()
        try? await Task.sleep(for: .milliseconds(900))

        // 6. Profiles tab (grouped 5h/Week/Opus windows, token expiry, refresh owner, stale warning, behind badge)
        store.selectedTab = .profiles
        try? await Task.sleep(for: .milliseconds(2500))

        // 7. Settings tab (Ask images, Appearance, 8 Terminal Theme swatches + Auto, KeyDeck S/M/L, Optimistic echo, Origin, Unpair)
        store.selectedTab = .settings
        try? await Task.sleep(for: .milliseconds(2600))
    }

    @MainActor
    private func runDemoTour(_ kind: String) async {
        switch kind {
        case "clamshell":
            let phrase: [(id: String, ch: String)] = [
                ("c-r", "r"), ("c-e", "e"), ("c-f", "f"), ("c-l", "l"), ("c-e", "e"), ("c-x", "x"),
                ("c-space", " "),
                ("c-d", "d"), ("c-u", "u"), ("c-o", "o"),
                ("c-space", " "),
                ("c-b", "b"), ("c-u", "u"), ("c-i", "i"), ("c-l", "l"), ("c-d", "d"),
            ]
            try? await Task.sleep(for: .milliseconds(600))
            for item in phrase {
                keyDeck.activeKeyID = item.id
                remote.handleKeyDeckOutput(.desktopKey(type: "keydown", key: item.ch, code: item.id, mods: DesktopKeyModifiers()))
                try? await Task.sleep(for: .milliseconds(150))
                keyDeck.activeKeyID = nil
                try? await Task.sleep(for: .milliseconds(70))
            }
            try? await Task.sleep(for: .milliseconds(350))
            keyDeck.activeKeyID = "c-ret"
            remote.handleKeyDeckOutput(.desktopKey(type: "keydown", key: "Enter", code: "Enter", mods: DesktopKeyModifiers()))
            try? await Task.sleep(for: .milliseconds(250))
            keyDeck.activeKeyID = nil
            try? await Task.sleep(for: .milliseconds(500))
            speech.startDictation(initialText: "Verify the 14pt hinge crease and etched-glass keywell.")
            try? await Task.sleep(for: .seconds(2))

        case "unfolded":
            try? await Task.sleep(for: .milliseconds(600))
            for step in 0..<10 {
                let frac = Double(step) / 9.0
                remote.demoCursorNormalized = CGPoint(x: 0.35 + 0.28 * frac, y: 0.45 + 0.12 * sin(frac * .pi))
                try? await Task.sleep(for: .milliseconds(100))
            }
            withAnimation(Motion.enter) { remote.zoomScale = 2.2 }
            try? await Task.sleep(for: .milliseconds(1100))
            withAnimation(Motion.spring) { remote.resetZoom() }
            try? await Task.sleep(for: .milliseconds(600))
            speech.approveMacMic(always: false)
            try? await Task.sleep(for: .milliseconds(900))
            withAnimation(Motion.enter) { remote.showKeyboard = true }
            try? await Task.sleep(for: .milliseconds(600))
            keyDeck.activeKeyID = "c-k"
            try? await Task.sleep(for: .milliseconds(450))
            keyDeck.activeKeyID = nil

        case "portrait":
            try? await Task.sleep(for: .milliseconds(900))
            speech.startDictation(initialText: "Switch to Tokyo Night theme and run simulator tests.")
            try? await Task.sleep(for: .milliseconds(1800))
            let text = speech.commitDictation()
            remote.handleKeyDeckOutput(.commitDictationText(text, pressReturn: true))
            try? await Task.sleep(for: .seconds(1))

        default:
            break
        }
    }
}
