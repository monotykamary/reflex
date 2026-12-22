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

    public init() {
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
        if args.contains("--demo-shortcuts") {
            keyDeck.showShortcutBuilder = true
        }
        if let zoomArg = args.first(where: { $0.hasPrefix("--demo-zoom=") }),
           let z = Double(zoomArg.dropFirst("--demo-zoom=".count)) {
            if store.activeDesktop == nil { store.launchDesktop(desktop) }
            remote.zoomScale = CGFloat(max(1.0, min(4.0, z)))
        }

        _store = StateObject(wrappedValue: store)
        _postureEngine = StateObject(wrappedValue: postureEngine)
        _remote = StateObject(wrappedValue: remote)
        _keyDeck = StateObject(wrappedValue: keyDeck)
        _speech = StateObject(wrappedValue: speech)
        showDebugPill = args.contains("--demo-debug-pill")
        initialOpenTerminal = openTerminal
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
            .preferredColorScheme(.dark)
        }
    }
}
