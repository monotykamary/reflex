import ReflexShared
import SwiftUI
import UserNotifications

// Settings Screen — 100% parity with `frontend/src/Settings.tsx`:
// - Ask (`Use images for routing`)
// - Appearance (`System` / `Light` / `Dark`)
// - Terminal Theme (visual swatch grid: Auto + all 8 web themes)
// - Mobile Terminal & Code Keyboard (font size −/+, Scale Mac-sized terminal,
//   Keyboard height S/M/L, Key callout popup, Haptic feedback, Key repeat,
//   Corner flick hints, Optimistic typing)
// - Connection (Terminal stream mode, Origin/HTTPS status, Notifications,
//   Pair QR, Unpair / Sign Out)
// - Remote Desktop & iPhone Duo Posture Engine (Demo triggers strictly in Demo Mode).

public struct SettingsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var onLaunchRemoteDemo: () -> Void

    @Environment(\.colorScheme) private var scheme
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

    public var body: some View {
        NavigationStack {
            Form {
                // 1. Ask
                Section {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Use images for routing")
                                .font(.system(size: 14.5, weight: .semibold))
                            Text(store.decisionImagesAvailable
                                 ? "Send up to four previews to the decision model while typing on this device."
                                 : "Text only. Check the decision model and routing settings on your Mac.")
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Toggle("", isOn: $store.useAskImages)
                            .labelsHidden()
                            .disabled(!store.decisionImagesAvailable)
                    }
                } header: {
                    Text("Ask")
                }

                // 2. Appearance
                Section("Appearance") {
                    Picker("Appearance", selection: $store.appearanceMode) {
                        ForEach(AppAppearanceMode.allCases) { mode in
                            Text(mode.title).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                }

                // 3. Terminal Theme (Auto + all 8 Web Swatches)
                Section("Terminal Theme") {
                    terminalThemeSwatchGrid
                        .listRowInsets(EdgeInsets(top: 10, leading: 12, bottom: 10, trailing: 12))
                }

                // 4. Mobile Terminal & Code Keyboard
                Section("Mobile Terminal & Code Keyboard") {
                    // Terminal font size (- / 12pt / +)
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Terminal font size")
                                .font(.system(size: 14.5, weight: .semibold))
                            Text("Pinch or tap − / + inside any terminal.")
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        HStack(spacing: 8) {
                            Button {
                                MeniscusHaptics.shared.keyTap()
                                store.terminalFontSize = max(9.0, store.terminalFontSize - 1.0)
                            } label: {
                                Text("−")
                                    .font(.system(size: 15, weight: .bold))
                                    .frame(width: 30, height: 30)
                                    .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                            }
                            .buttonStyle(.plain)

                            Text("\(Int(store.terminalFontSize.rounded()))pt")
                                .font(.system(size: 13, weight: .semibold, design: .monospaced))
                                .monospacedDigit()
                                .frame(minWidth: 34)

                            Button {
                                MeniscusHaptics.shared.keyTap()
                                store.terminalFontSize = min(22.0, store.terminalFontSize + 1.0)
                            } label: {
                                Text("+")
                                    .font(.system(size: 15, weight: .bold))
                                    .frame(width: 30, height: 30)
                                    .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    // Scale Mac-sized terminal
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Scale Mac-sized terminal")
                                .font(.system(size: 14.5, weight: .semibold))
                            Text("Fit a wider Mac window cleanly without taking its size.")
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button {
                            MeniscusHaptics.shared.keyTap()
                            store.scaleObserver.toggle()
                        } label: {
                            Text(store.scaleObserver ? "On" : "Pan 1:1")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(store.scaleObserver ? .white : .primary)
                                .padding(.horizontal, 12)
                                .frame(height: 30)
                                .background(store.scaleObserver ? Tone.keyPressedGlow : Color.primary.opacity(0.08), in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }

                    // Keyboard height (S / M / L)
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Keyboard height")
                                .font(.system(size: 14.5, weight: .semibold))
                            Text("Size of keys in KeyDeck.")
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Picker("Keyboard height", selection: $keyDeck.heightScale) {
                            ForEach(KeyDeckHeightScale.allCases) { scale in
                                Text(scale.shortLabel).tag(scale)
                            }
                        }
                        .pickerStyle(.segmented)
                        .frame(width: 132)
                    }

                    prefToggle(
                        title: "Key callout popup",
                        subtitle: "Show a magnified key on holds and swipes.",
                        isOn: $keyDeck.showKeyCallout
                    )
                    prefToggle(
                        title: "Haptic feedback",
                        subtitle: "Subtle vibration on key taps.",
                        isOn: $keyDeck.hapticsEnabled
                    )
                    prefToggle(
                        title: "Key repeat",
                        subtitle: "Hold a key or arrow to repeat.",
                        isOn: $keyDeck.keyRepeatEnabled
                    )
                    prefToggle(
                        title: "Corner flick hints",
                        subtitle: "Display quick symbol flicks on portrait keys.",
                        isOn: $keyDeck.showCornerFlicks
                    )
                    prefToggle(
                        title: "Optimistic typing",
                        subtitle: "Instant local cell-grid echo on remote/mobile links.",
                        isOn: $store.optimisticEchoEnabled
                    )
                }

                // 5. Connection
                Section("Connection") {
                    Picker("Terminal stream", selection: $store.terminalStreamMode) {
                        ForEach(TerminalStreamMode.allCases) { mode in
                            Text(mode.title).tag(mode)
                        }
                    }

                    HStack(alignment: .top, spacing: 10) {
                        AgentBead(status: store.connected ? "done" : "blocked", size: 9)
                            .padding(.top, 5)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Origin")
                                .font(.system(size: 14.5, weight: .semibold))
                            Text(store.connectionOriginSummary)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                            if store.rustCoreReport.isActive {
                                Text("Rust UniFFI v\(store.rustCoreReport.coreVersion) · \(store.rustCoreReport.tokenVersion)")
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .foregroundStyle(Tone.done)
                            }
                        }
                        Spacer()
                        Button("Pair QR") {
                            store.showPairingSheet = true
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                    }

                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Notifications")
                                .font(.system(size: 14.5, weight: .semibold))
                            Text("Agent prompts, new feed posts and replies on this device.")
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(notificationButtonTitle) {
                            requestNotifications()
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }

                    if !store.isDemoMode && !store.serverURLString.isEmpty {
                        Button(role: .destructive) {
                            store.unpair()
                        } label: {
                            Label("Unpair / Sign Out", systemImage: "rectangle.portrait.and.arrow.right")
                        }
                    }

                    if store.isDemoMode {
                        Button {
                            store.connectConfiguredServer()
                        } label: {
                            Label("Exit Offline Demo Mode", systemImage: "rectangle.portrait.and.arrow.right")
                                .foregroundStyle(Tone.working)
                        }
                    }
                }

                // 6. Remote Desktop Controls & Virtual Display
                Section("Remote Desktop & Virtual Display") {
                    Picker("Default Preset", selection: $remote.selectedPreset) {
                        ForEach(VirtualDisplayPreset.allCases) { preset in
                            Text("\(preset.title) (\(preset.rawValue))").tag(preset)
                        }
                    }
                    Toggle("Match Device Shape (250ms Debounce)", isOn: $remote.matchDeviceShape)
                    Toggle("Solo Virtual Display (Darken Mac Screens)", isOn: $remote.soloVirtualDisplay)
                    Toggle("Overlay Controls (Zero Window Reflow)", isOn: $remote.overlayControls)
                    Toggle("Natural Scroll Direction", isOn: $remote.naturalScroll)
                    Toggle("Left-Handed Corner Controls", isOn: $remote.leftHandedControls)
                    VStack(alignment: .leading) {
                        HStack {
                            Text("Trackpad Speed")
                            Spacer()
                            Text(String(format: "%.1f×", remote.trackingSpeed))
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                        Slider(value: $remote.trackingSpeed, in: 0.5...2.0, step: 0.1)
                    }
                    Button {
                        keyDeck.showShortcutBuilder = true
                    } label: {
                        Label("Manage Custom Shortcuts", systemImage: "command")
                    }
                }

                // 7. iPhone Duo Posture Engine (Demo triggers strictly visible in Demo Mode)
                if store.isDemoMode {
                    Section("iPhone Duo Posture Simulator (Demo)") {
                        Picker("Simulated Posture", selection: $postureEngine.simulatedPosture) {
                            Text("Automatic (Live Hardware / Window)").tag(DevicePosture?.none)
                            ForEach(DevicePosture.allCases) { p in
                                Label(p.title, systemImage: p.symbol).tag(DevicePosture?.some(p))
                            }
                        }
                        Button("Open Remote Mac Demo Stage", action: onLaunchRemoteDemo)
                    }
                }
            }
            .navigationTitle("Settings")
            .contentMargins(.bottom, 80, for: .scrollContent)
            .task {
                await refreshNotificationStatus()
            }
        }
    }

    // MARK: - Terminal Theme Swatch Grid (Auto + all 8 Web Themes)

    private var terminalThemeSwatchGrid: some View {
        let cols = [
            GridItem(.flexible(), spacing: 8),
            GridItem(.flexible(), spacing: 8),
            GridItem(.flexible(), spacing: 8),
        ]
        let autoResolved = ReflexTerminalThemes.theme(named: ReflexTerminalThemes.autoName, colorScheme: scheme)

        return LazyVGrid(columns: cols, spacing: 8) {
            themeSwatchTile(
                name: ReflexTerminalThemes.autoName,
                bgHex: autoResolved.background,
                accentHex: autoResolved.palette.count > 4 ? autoResolved.palette[4] : autoResolved.foreground,
                selected: store.terminalThemeName == ReflexTerminalThemes.autoName
            )

            ForEach(ReflexTerminalThemes.allThemes) { theme in
                themeSwatchTile(
                    name: theme.name,
                    bgHex: theme.background,
                    accentHex: theme.palette.count > 4 ? theme.palette[4] : theme.foreground,
                    selected: store.terminalThemeName == theme.name
                )
            }
        }
    }

    private func themeSwatchTile(name: String, bgHex: String, accentHex: String, selected: Bool) -> some View {
        Button {
            MeniscusHaptics.shared.keyTap()
            store.selectTerminalTheme(named: name)
        } label: {
            VStack(spacing: 5) {
                Text("Aa")
                    .font(.system(size: 14, weight: .bold, design: .monospaced))
                    .foregroundStyle(Color(hex: accentHex))
                    .frame(maxWidth: .infinity)
                    .frame(height: 36)
                    .background(Color(hex: bgHex), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(
                                selected ? Tone.working : Color.primary.opacity(0.14),
                                lineWidth: selected ? 2.0 : 0.7
                            )
                    )

                Text(name)
                    .font(.system(size: 10.5, weight: selected ? .bold : .medium))
                    .foregroundStyle(selected ? Tone.working : .primary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .padding(4)
            .background(
                selected ? Tone.working.opacity(0.10) : Color.clear,
                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
            )
        }
        .buttonStyle(.plain)
    }

    private func prefToggle(title: String, subtitle: String, isOn: Binding<Bool>) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 14.5, weight: .semibold))
                Text(subtitle).font(.system(size: 12)).foregroundStyle(.secondary)
            }
            Spacer()
            Toggle("", isOn: isOn).labelsHidden()
        }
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
