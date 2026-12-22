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
    private let preferLandscape: Bool

    public init() {
        _ = ReflexCoreBridge.bootstrap()
        let args = ProcessInfo.processInfo.arguments
        let demo = args.contains("--demo") || args.contains { $0.hasPrefix("--demo-") }

        // Parse --demo-posture=...
        let initialPosture: DevicePosture? = args
            .first(where: { $0.hasPrefix("--demo-posture=") })
            .flatMap { DevicePosture(rawValue: String($0.dropFirst("--demo-posture=".count))) }

        let store = ReflexMobileStore(demoMode: demo)
        let postureEngine = DuoPostureEngine(initialOverride: initialPosture)
        let desktop = store.desktops.first ?? DemoFixtures.desktops[0]
        let remote = RemoteDesktopState(desktop: desktop)
        let keyDeck = KeyDeckState()
        let speech = KeyDeckSpeechEngine(demoMode: demo)

        var openTerminal = false
        // Parse --demo-screen=...
        if let screenArg = args.first(where: { $0.hasPrefix("--demo-screen=") }) {
            let screen = String(screenArg.dropFirst("--demo-screen=".count))
            switch screen {
            case "desktop":
                store.launchDesktop(desktop)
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

        _store = StateObject(wrappedValue: store)
        _postureEngine = StateObject(wrappedValue: postureEngine)
        _remote = StateObject(wrappedValue: remote)
        _keyDeck = StateObject(wrappedValue: keyDeck)
        _speech = StateObject(wrappedValue: speech)
        showDebugPill = args.contains("--demo-debug-pill")
        initialOpenTerminal = openTerminal
        demoTour = tourArg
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
            .task {
                if preferLandscape {
                    for scene in UIApplication.shared.connectedScenes {
                        if let windowScene = scene as? UIWindowScene {
                            windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight)) { _ in }
                        }
                    }
                }
                if let demoTour {
                    await runDemoTour(demoTour)
                }
            }
        }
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
