import ReflexShared
import SwiftUI
import UserNotifications

public struct SettingsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var onLaunchRemoteDemo: () -> Void

    @Environment(\.colorScheme) private var scheme
    @AppStorage(PaletteShortcut.preference) private var shortcut = PaletteShortcut.doubleOption
    @State private var notificationStatus: UNAuthorizationStatus = .notDetermined

    public init(
        store: ReflexMobileStore,
        postureEngine: DuoPostureEngine,
        remote: RemoteDesktopState,
        keyDeck: KeyDeckState,
        speech: KeyDeckSpeechEngine,
        onLaunchRemoteDemo: @escaping () -> Void
    ) {
        self.store = store
        self.postureEngine = postureEngine
        self.remote = remote
        self.keyDeck = keyDeck
        self.speech = speech
        self.onLaunchRemoteDemo = onLaunchRemoteDemo
    }

    private var notificationButtonTitle: String {
        switch notificationStatus {
        case .authorized, .provisional, .ephemeral: return "Enabled"
        case .denied: return "Blocked"
        case .notDetermined: return "Enable"
        @unknown default: return "Enable"
        }
    }

    @State private var editingShortcuts = false
    @State private var savingResize = false
    @State private var resizeStatus: String?

    public var body: some View {
        MobileSurface(snapshot: [
            "screen": "settings", "dark": scheme == .dark, "connected": store.connected,
            "sections": sections.map { ["title": $0.title, "rows": $0.rows.map(\.payload)] },
        ]) { action in
            if action["type"] == "pair" { store.showPairingSheet = true }
            guard action["type"] == "setting", let id = action["id"],
                  let row = sections.flatMap(\.rows).first(where: { $0.payload["id"] as? String == id }),
                  row.payload["disabled"] as? Bool != true else { return }
            row.apply(action["value"] ?? "")
        }
        .task { await refreshNotificationStatus() }
        .onChange(of: store.selectedTab) { _, tab in
            if tab == .settings { Task { await refreshNotificationStatus() } }
        }
        .sheet(isPresented: $editingShortcuts) {
            ShortcutBuilderSheet(state: keyDeck, mode: .desktop) { shortcut in
                if store.activeDesktop != nil {
                    keyDeck.runShortcut(shortcut, mode: .desktop, handler: remote.handleKeyDeckOutput)
                }
            }
        }
    }

    // Bind each row to the same native preference that supplies its current value.
    private struct Row {
        let payload: [String: Any]
        let apply: (String) -> Void
    }

    private func toggle(_ id: String, _ title: String, _ binding: Binding<Bool>,
                        _ detail: String = "", disabled: Bool = false) -> Row {
        Row(payload: ["id": id, "kind": "toggle", "title": title, "detail": detail,
                      "value": String(binding.wrappedValue), "disabled": disabled]) {
            if let enabled = Bool($0) { binding.wrappedValue = enabled }
        }
    }

    private func select(_ id: String, _ title: String, _ value: String,
                        _ options: [(String, String)], apply: @escaping (String) -> Void) -> Row {
        Row(payload: ["id": id, "kind": "select", "title": title, "value": value,
                      "options": options.map { ["key": $0.0, "label": $0.1] }]) { key in
            if options.contains(where: { $0.0 == key }) { apply(key) }
        }
    }

    private func stepper(_ id: String, _ title: String, _ binding: Binding<Double>,
                         _ range: ClosedRange<Double>, _ step: Double, _ format: String) -> Row {
        Row(payload: ["id": id, "kind": "stepper", "title": title,
                      "value": String(format: format, binding.wrappedValue)]) { value in
            guard value == "+1" || value == "-1" else { return }
            let next = binding.wrappedValue + (value == "+1" ? step : -step)
            binding.wrappedValue = min(range.upperBound, max(range.lowerBound, next))
        }
    }

    private func button(_ id: String, _ title: String, _ detail: String = "", action: @escaping () -> Void) -> Row {
        Row(payload: ["id": id, "kind": "button", "title": title, "detail": detail]) { _ in action() }
    }

    private var resizeSetting: Row {
        let binding = Binding(
            get: { store.desktopSettings?.enableResize ?? false },
            set: { enabled in
                guard !savingResize, let settings = store.desktopSettings, settings.enableResize != enabled else { return }
                savingResize = true
                Task {
                    await store.updateDesktopSettings(["enableResize": enabled])
                    resizeStatus = store.statusMessage
                    savingResize = false
                }
            }
        )
        let note = store.desktopSettings == nil ? "Connect to your Mac to change resolution." :
            [ReflexMobileStore.resizeHint, savingResize ? "Saving…" : resizeStatus].compactMap { $0 }.joined(separator: " ")
        return toggle("shape", "Match Viewer Resolution", binding, note,
                      disabled: store.desktopSettings == nil || savingResize)
    }

    private typealias Section = (title: String, rows: [Row])

    private var sections: [Section] {
        let themes = [ReflexTerminalThemes.autoName] + ReflexTerminalThemes.allThemes.map(\.name)
        var connection = [
            select("stream", "Terminal stream", store.terminalStreamMode.rawValue,
                   TerminalStreamMode.allCases.map { ($0.rawValue, $0.title) }) {
                if let mode = TerminalStreamMode(rawValue: $0) { store.terminalStreamMode = mode }
            },
            button("pair", "Pair QR", store.connectionOriginSummary) { store.showPairingSheet = true },
            button("notifications", "Notifications", notificationButtonTitle, action: requestNotifications),
        ]
        if store.rustCoreReport.isActive {
            connection.append(Row(payload: ["id": "core", "title": "Rust UniFFI", "kind": "info",
                "detail": "\(store.rustCoreReport.coreVersion) · \(store.rustCoreReport.tokenVersion)"]) { _ in })
        }
        if !store.widgetStorageStatus.isAvailable {
            connection.append(Row(payload: ["id": "widget-group", "title": "Widget Sync", "kind": "info",
                "detail": store.widgetStorageStatus.diagnosticMessage]) { _ in })
        }
        if store.isDemoMode {
            connection.append(button("exit", "Exit Offline Demo Mode") { store.connectConfiguredServer() })
        } else if !store.serverURLString.isEmpty {
            connection.append(button("unpair", "Unpair / Sign Out") { store.unpair() })
        }
        var result: [Section] = [
            ("Hardware Keyboard", [
                select(PaletteShortcut.preference, "Command bar shortcut", shortcut.rawValue,
                       PaletteShortcut.allCases.map { ($0.rawValue, $0.title) }) {
                    if let value = PaletteShortcut(rawValue: $0) { shortcut = value }
                },
            ]),
            ("Ask", [
                toggle("images", "Use images for routing", $store.useAskImages,
                       store.decisionImagesAvailable ? "Send up to four previews to the decision model." : "Text only. Check routing settings on your Mac.",
                       disabled: !store.decisionImagesAvailable),
            ]),
            ("Appearance", [
                select("appearance", "Appearance", store.appearanceMode.rawValue,
                       AppAppearanceMode.allCases.map { ($0.rawValue, $0.title) }) {
                    if let mode = AppAppearanceMode(rawValue: $0) { store.appearanceMode = mode }
                },
                select("theme", "Terminal theme", store.terminalThemeName,
                       themes.map { ($0, $0) }, apply: store.selectTerminalTheme),
            ]),
            ("Mobile Terminal & Code Keyboard", [
                stepper("font", "Terminal font size", $store.terminalFontSize, 9...22, 1, "%.0fpt"),
                toggle("scale", "Scale Mac-sized terminal", $store.scaleObserver),
                select("height", "Keyboard height", keyDeck.heightScale.rawValue,
                       KeyDeckHeightScale.allCases.map { ($0.rawValue, $0.shortLabel) }) {
                    if let scale = KeyDeckHeightScale(rawValue: $0) { keyDeck.heightScale = scale }
                },
                toggle("callout", "Key callout popup", $keyDeck.showKeyCallout),
                toggle("haptics", "Haptic feedback", $keyDeck.hapticsEnabled),
                toggle("repeat", "Key repeat", $keyDeck.keyRepeatEnabled),
                toggle("flick", "Corner flick hints", $keyDeck.showCornerFlicks),
                toggle("echo", "Optimistic typing", $store.optimisticEchoEnabled),
            ]),
            ("Connection", connection),
            ("Remote Desktop & Virtual Display", [resizeSetting] + (store.isDemoMode ? [
                toggle("overlay", "Overlay controls", $remote.overlayControls),
                toggle("natural", "Natural scroll direction", $remote.naturalScroll),
                toggle("left", "Left-handed corner controls", $remote.leftHandedControls),
                stepper("speed", "Trackpad speed", $remote.trackingSpeed, 0.5...2, 0.1, "%.1f×"),
                button("shortcuts", "Manage custom shortcuts") { editingShortcuts = true },
            ] : [])),
        ]
        if store.isDemoMode {
            let options = [("auto", "Automatic")] + DevicePosture.allCases.map { ($0.rawValue, $0.title) }
            result.append(("iPhone Duo Posture Simulator", [
                select("posture", "Simulated posture", postureEngine.simulatedPosture?.rawValue ?? "auto", options) {
                    postureEngine.simulatedPosture = DevicePosture(rawValue: $0)
                },
                button("demo", "Open Remote Mac Demo Stage", action: onLaunchRemoteDemo),
            ]))
        }
        return result
    }

    private func refreshNotificationStatus() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        notificationStatus = settings.authorizationStatus
    }

    private func requestNotifications() {
        MeniscusHaptics.shared.keyTap()
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
            Task { @MainActor in
                await refreshNotificationStatus()
            }
        }
    }
}
