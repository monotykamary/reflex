import ReflexShared
import SwiftUI

// Root Posture-Adaptive Meniscus Workspace Shell.
// - Fullscreen RemoteDesktopStageView when streaming a Mac
// - 7.6" Unfolded Flat: Dual-Pane Workspace (Left 300pt Meniscus Agent Rail + Right Terminal / Feed / Desktops)
// - Portrait / Folded Cover / Clamshell: 5-Tab Meniscus Liquid Glass Capsule Bottom Bar + Native Terminal Drill-In

public struct MainShellView: View {
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var showPostureDebugPill: Bool
    public var initialOpenTerminal: Bool

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var openTerminalAgent: AgentInfo?
    @State private var showRemoteSettingsSheet = false
    @Namespace private var tabGlassNS

    public init(
        store: ReflexMobileStore,
        postureEngine: DuoPostureEngine,
        remote: RemoteDesktopState,
        keyDeck: KeyDeckState,
        speech: KeyDeckSpeechEngine,
        showPostureDebugPill: Bool = false,
        initialOpenTerminal: Bool = false
    ) {
        self.store = store
        self.postureEngine = postureEngine
        self.remote = remote
        self.keyDeck = keyDeck
        self.speech = speech
        self.showPostureDebugPill = showPostureDebugPill
        self.initialOpenTerminal = initialOpenTerminal
        _openTerminalAgent = State(initialValue: initialOpenTerminal ? store.selectedAgent : nil)
    }

    private var posture: DevicePosture { postureEngine.geometry.posture }

    public var body: some View {
        ZStack {
            // Root hardware hinge & size observer (compiles on Xcode 26+, native UIHingeInteraction on iOS 27.1+)
            DuoHardwareProbeView(engine: postureEngine)
                .ignoresSafeArea()

            if store.activeDesktop != nil {
                // Fullscreen Nimvo-Grade Remote Mac Stage (hides 5-tab bar completely)
                RemoteDesktopStageView(
                    store: store,
                    postureEngine: postureEngine,
                    remote: remote,
                    keyDeck: keyDeck,
                    speech: speech,
                    onExit: {
                        withAnimation(Motion.pick(Motion.exit, reduce: reduce)) {
                            store.exitDesktop()
                        }
                    },
                    onOpenSettings: {
                        showRemoteSettingsSheet = true
                    }
                )
                .transition(.opacity)
            } else if let agent = openTerminalAgent, !posture.usesDualPaneWorkspace {
                // Fullscreen Native SwiftTerm Terminal + Reflex KeyDeck (with 90° Clamshell 14pt hinge split!)
                NativeTerminalScreen(
                    agent: agent,
                    store: store,
                    postureEngine: postureEngine,
                    keyDeck: keyDeck,
                    speech: speech,
                    onBack: {
                        withAnimation(Motion.pick(Motion.exit, reduce: reduce)) {
                            openTerminalAgent = nil
                        }
                    }
                )
                .transition(.move(edge: .trailing).combined(with: .opacity))
            } else if posture.usesDualPaneWorkspace {
                // 7.6" Unfolded Flat / iPad Dual-Pane Workspace (Left Meniscus Agent Rail + Right Detail Stage)
                unfoldedDualPaneWorkspace
            } else {
                // Compact / Portrait / Cover 5-Tab Workspace + Meniscus Liquid Glass Capsule Bottom Tabbar
                compactTabbedWorkspace
            }

            // Optional floating Simulator Posture Switcher Pill in Demo Mode
            if showPostureDebugPill {
                VStack {
                    HStack {
                        Spacer()
                        postureSwitcherDebugMenu
                    }
                    .padding(.horizontal, 12)
                    .padding(.top, 52)
                    Spacer()
                }
            }
        }
        .animation(Motion.pick(Motion.spring, reduce: reduce), value: posture)
        .animation(Motion.pick(Motion.enter, reduce: reduce), value: store.activeDesktop?.id)
        .sheet(isPresented: $store.showAskSheet) {
            AskRouteSheet(store: store)
        }
        .sheet(isPresented: $store.showPairingSheet) {
            QRPairingSheet(store: store)
        }
        .sheet(isPresented: $showRemoteSettingsSheet) {
            SettingsScreen(
                store: store,
                postureEngine: postureEngine,
                remote: remote,
                keyDeck: keyDeck,
                speech: speech,
                onLaunchRemoteDemo: {
                    showRemoteSettingsSheet = false
                }
            )
        }
    }

    // MARK: - 7.6" Unfolded Dual-Pane Workspace

    private var unfoldedDualPaneWorkspace: some View {
        HStack(spacing: 0) {
            // Left 300pt Meniscus Agent Rail + Compact Tab Switcher
            VStack(spacing: 0) {
                HStack(spacing: 6) {
                    ForEach(MobileTab.allCases) { tab in
                        let on = store.selectedTab == tab
                        Button {
                            MeniscusHaptics.shared.keyTap()
                            store.selectedTab = tab
                        } label: {
                            Image(systemName: tab.symbol)
                                .font(.system(size: 14, weight: on ? .semibold : .medium))
                                .foregroundStyle(on ? .white : .secondary)
                                .frame(maxWidth: .infinity)
                                .frame(height: 34)
                                .background(on ? Tone.working : .clear, in: Capsule())
                        }
                        .buttonStyle(Pressable())
                    }
                }
                .padding(4)
                .meniscusGlassCapsule()
                .padding(.horizontal, 12)
                .padding(.top, 10)
                .padding(.bottom, 6)

                AgentsScreen(store: store) { agent in
                    store.selectedAgentPane = agent.pane
                    store.selectedTab = .agents
                }
            }
            .frame(width: 312)
            .background(MeniscusPalette.canvasBg(scheme))

            Divider()

            // Right Detail Pane: Live Terminal / Reels Feed / Desktops / Profiles / Settings
            Group {
                switch store.selectedTab {
                case .agents:
                    if let active = store.selectedAgent {
                        NativeTerminalScreen(
                            agent: active,
                            store: store,
                            postureEngine: postureEngine,
                            keyDeck: keyDeck,
                            speech: speech
                        )
                    } else {
                        ContentUnavailableView("Select an Agent", systemImage: "terminal")
                    }
                case .feed:
                    FeedReelsScreen(store: store) { pane in
                        store.selectedAgentPane = pane
                        store.selectedTab = .agents
                    }
                case .desktops:
                    DesktopsScreen(store: store)
                case .profiles:
                    ProfilesScreen(store: store)
                case .settings:
                    SettingsScreen(
                        store: store,
                        postureEngine: postureEngine,
                        remote: remote,
                        keyDeck: keyDeck,
                        speech: speech,
                        onLaunchRemoteDemo: launchFirstDesktop
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    // MARK: - Compact / Portrait / Cover 5-Tab Workspace

    private var compactTabbedWorkspace: some View {
        ZStack(alignment: .bottom) {
            Group {
                switch store.selectedTab {
                case .agents:
                    AgentsScreen(store: store) { agent in
                        withAnimation(Motion.pick(Motion.enter, reduce: reduce)) {
                            openTerminalAgent = agent
                        }
                    }
                case .feed:
                    FeedReelsScreen(store: store) { pane in
                        if let found = store.state.railAgents.first(where: { $0.pane == pane }) {
                            openTerminalAgent = found
                        }
                    }
                case .desktops:
                    DesktopsScreen(store: store)
                case .profiles:
                    ProfilesScreen(store: store)
                case .settings:
                    SettingsScreen(
                        store: store,
                        postureEngine: postureEngine,
                        remote: remote,
                        keyDeck: keyDeck,
                        speech: speech,
                        onLaunchRemoteDemo: launchFirstDesktop
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            // Meniscus Liquid Glass 5-Tab Bottom Capsule Bar
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 4) {
                    ForEach(MobileTab.allCases) { tab in
                        let on = store.selectedTab == tab
                        Button {
                            MeniscusHaptics.shared.keyTap()
                            withAnimation(Motion.pick(Motion.swap, reduce: reduce)) {
                                store.selectedTab = tab
                            }
                        } label: {
                            VStack(spacing: 2.5) {
                                ZStack(alignment: .topTrailing) {
                                    Image(systemName: tab.symbol)
                                        .font(.system(size: 17, weight: on ? .semibold : .regular))
                                    if tab == .agents && store.blockedCount > 0 {
                                        Circle()
                                            .fill(Tone.blocked)
                                            .frame(width: 7, height: 7)
                                            .offset(x: 4, y: -2)
                                    } else if tab == .feed && store.feed.open > 0 {
                                        Circle()
                                            .fill(Tone.working)
                                            .frame(width: 7, height: 7)
                                            .offset(x: 4, y: -2)
                                    }
                                }
                                Text(tab.rawValue)
                                    .font(.system(size: 9.5, weight: on ? .semibold : .medium))
                            }
                            .foregroundStyle(on ? Tone.working : Color.primary.opacity(0.62))
                            .frame(maxWidth: .infinity)
                            .frame(height: 50)
                            .background {
                                if on {
                                    Capsule()
                                        .fill(Tone.working.opacity(0.14))
                                        .matchedGeometryEffect(id: "tab-active", in: tabGlassNS)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 4)
                .meniscusGlassCapsule()
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 6)
        }
    }

    private var postureSwitcherDebugMenu: some View {
        Menu {
            Button("Auto Posture") { postureEngine.simulatedPosture = nil }
            Divider()
            ForEach(DevicePosture.allCases) { p in
                Button {
                    postureEngine.simulatedPosture = p
                } label: {
                    Label(p.title, systemImage: p.symbol)
                }
            }
            Divider()
            Button(store.activeDesktop == nil ? "Open Remote Mac" : "Exit Remote Mac") {
                if store.activeDesktop == nil { launchFirstDesktop() } else { store.exitDesktop() }
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: posture.symbol)
                Text(posture.shortLabel)
            }
            .font(.system(size: 11, weight: .bold, design: .rounded))
            .foregroundStyle(.white)
            .padding(.horizontal, 10)
            .frame(height: 26)
            .meniscusGlassCapsule(tint: Tone.route.opacity(0.35), interactive: true)
        }
    }

    private func launchFirstDesktop() {
        if let first = store.desktops.first ?? DemoFixtures.desktops.first {
            remote.desktop = first
            store.launchDesktop(first)
        }
    }
}
