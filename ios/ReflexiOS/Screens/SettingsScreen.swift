import ReflexShared
import SwiftUI

// Settings Screen — Connection, KeyDeck & Trackpad Controls, Terminal Theme,
// Permission Guard, UniFFI Bridge Status, AND iPhone Duo 5-Posture Simulator Switcher.

public struct SettingsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var onLaunchRemoteDemo: () -> Void

    @Environment(\.colorScheme) private var scheme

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

    public var body: some View {
        NavigationStack {
            Form {
                // Connection & UniFFI Transport
                Section("Connection & Core Transport") {
                    HStack {
                        AgentBead(status: store.connected ? "done" : "blocked", size: 9)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(store.isDemoMode ? "Offline Demo Mode" : store.serverName)
                                .font(.system(size: 14.5, weight: .semibold))
                            Text(store.transportBackend.rawValue)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                            if store.rustCoreReport.isActive {
                                Text("UniFFI Rust v\(store.rustCoreReport.coreVersion) · \(store.rustCoreReport.tokenVersion)")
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

                    if !store.isDemoMode && !store.serverURLString.isEmpty {
                        Button(role: .destructive) {
                            store.unpair()
                        } label: {
                            Label("Unpair Mac", systemImage: "link.badge.minus")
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

                // iPhone Duo 5-Posture Simulator & Verification Switcher
                Section {
                    Picker("Simulated Posture", selection: $postureEngine.simulatedPosture) {
                        Text("Automatic (Live Hardware / Window)").tag(DevicePosture?.none)
                        ForEach(DevicePosture.allCases) { p in
                            Label(p.title, systemImage: p.symbol).tag(DevicePosture?.some(p))
                        }
                    }

                    HStack {
                        Text("Active Posture")
                        Spacer()
                        Text(postureEngine.geometry.posture.title)
                            .foregroundStyle(Tone.working)
                            .fontWeight(.semibold)
                    }

                    if let angle = postureEngine.geometry.hingeAngleDegrees {
                        HStack {
                            Text("Hinge Angle / Crease")
                            Spacer()
                            Text("\(Int(angle))° · \(Int(postureEngine.geometry.hingeCreaseHeight))pt dead-zone")
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                    }

                    Button {
                        onLaunchRemoteDemo()
                    } label: {
                        Label("Open Remote Mac Stage", systemImage: "play.rectangle.fill")
                            .foregroundStyle(Tone.working)
                    }
                } header: {
                    Text("iPhone Duo Posture Engine")
                } footer: {
                    Text("Runtime iOS 27.1+ UIHingeInteraction + reservedRegions(kind: .division) activates automatically on iPhone Duo; use this switcher to preview every posture in Simulator.")
                }

                // Interactive Demo Scenarios (for instant verification & recording)
                Section("Remote Desktop Demo Triggers") {
                    Button("Toggle KeyDeck Overlay") {
                        remote.showKeyboard.toggle()
                        onLaunchRemoteDemo()
                    }
                    Button("Simulate Live Dictation Pill") {
                        remote.showKeyboard = true
                        speech.startDictation()
                        onLaunchRemoteDemo()
                    }
                    Button("Simulate 'Your Mac Is Listening' Mic Banner") {
                        speech.triggerMacListeningPrompt(appName: "Zoom")
                        onLaunchRemoteDemo()
                    }
                    Button("Simulate 350ms Drag Lock") {
                        remote.engageDragLock()
                        onLaunchRemoteDemo()
                    }
                    Button("Simulate Face ID Mac Lockscreen") {
                        remote.macScreenLocked = true
                        onLaunchRemoteDemo()
                    }
                    Button("Open Shortcut Builder") {
                        keyDeck.showShortcutBuilder = true
                    }
                }

                // KeyDeck & Controls Ergonomics
                Section("Reflex KeyDeck & Pointer") {
                    Toggle("Code Keys Corner Flicks", isOn: $keyDeck.showCornerFlicks)
                    Toggle("Clamshell Hardware Uppercase", isOn: $keyDeck.hardwareUppercaseClamshell)
                    Toggle("Overlay Controls (Zero Window Reflow)", isOn: $remote.overlayControls)
                    Toggle("Natural Scroll Direction", isOn: $remote.naturalScroll)
                    Toggle("Left-Handed Corner Controls", isOn: $remote.leftHandedControls)
                    Toggle("Auto-Show Keyboard on Text Fields", isOn: $remote.autoShowKeyboard)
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
                }

                // Virtual Display
                Section("Virtual Display") {
                    Picker("Default Preset", selection: $remote.selectedPreset) {
                        ForEach(VirtualDisplayPreset.allCases) { preset in
                            Text("\(preset.title) (\(preset.rawValue))").tag(preset)
                        }
                    }
                    Toggle("Match Device Shape (250ms Debounce)", isOn: $remote.matchDeviceShape)
                    Toggle("Solo Virtual Display (Darken Mac Screens)", isOn: $remote.soloVirtualDisplay)
                }

                // Appearance, Terminal & Permission Guard
                Section("Appearance, Terminal & Permission Guard") {
                    Picker("App Theme", selection: $store.appearanceMode) {
                        ForEach(AppAppearanceMode.allCases) { mode in
                            Text(mode.title).tag(mode)
                        }
                    }
                    Picker("Terminal Theme", selection: $store.selectedTheme) {
                        ForEach(TermTheme.builtIn) { theme in
                            Text(theme.name).tag(theme)
                        }
                    }
                    Toggle("Optimistic Local Echo", isOn: $store.optimisticEchoEnabled)
                    Picker("Permission Guard", selection: $store.gateMode) {
                        Text("Off (Ask All)").tag("off")
                        Text("Harmless").tag("harmless")
                        Text("Intent-Aligned").tag("intent")
                    }
                }
            }
            .navigationTitle("Settings")
            .contentMargins(.bottom, 80, for: .scrollContent)
        }
    }
}
