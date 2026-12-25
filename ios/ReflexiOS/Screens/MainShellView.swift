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
    @State private var returnTab: MobileTab = .agents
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

            if store.needsPairing {
                // Real unpaired users ALWAYS see the native "Pair your Mac" onboarding flow (zero fake demo data).
                PairingOnboardingView(store: store)
                    .transition(.opacity)
            } else if store.activeDesktop != nil {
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
            } else if posture.usesDuoEdgeRail {
                // Authentic iPhone Duo Right-Edge Reserved Rail Workspace (5.4" Folded Cover & 7.6" Unfolded Flat)
                duoEdgeRailWorkspace
            } else if let agent = openTerminalAgent {
                // Fullscreen Native SwiftTerm Terminal + Reflex KeyDeck (Regular iPhone / 90° Clamshell 14pt hinge split)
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
                    },
                    onSelectAgent: { next in
                        store.selectedAgentPane = next.pane
                        openTerminalAgent = next
                    }
                )
                .transition(.move(edge: .trailing).combined(with: .opacity))
            } else {
                // Regular Portrait / Landscape Slab 5-Tab Workspace + Bottom Liquid Glass Capsule Tabbar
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
        .animation(Motion.pick(Motion.enter, reduce: reduce), value: store.needsPairing)
        .onChange(of: store.selectedTab) { previous, next in
            if next == .feed { returnTab = previous }
        }
        .onChange(of: store.state.railAgents) { _, agents in
            if initialOpenTerminal && openTerminalAgent == nil, let first = store.selectedAgent ?? agents.first {
                openTerminalAgent = first
            }
        }
        .onChange(of: store.activeDesktopURL, initial: true) { _, url in
            remote.streamURL = url
        }
        .onChange(of: store.activeDesktop, initial: true) { _, desktop in
            if let desktop {
                remote.desktop = desktop
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("reflex.e2e.openTerminal"))) { note in
            let open = (note.userInfo?["open"] as? Bool) ?? true
            if open {
                let pane = note.userInfo?["pane"] as? String
                let target = pane.flatMap { id in store.state.railAgents.first(where: { $0.pane == id }) }
                    ?? store.selectedAgent
                    ?? store.state.railAgents.first
                if let target {
                    store.selectedAgentPane = target.pane
                    openTerminalAgent = target
                }
            } else {
                openTerminalAgent = nil
            }
        }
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

    // MARK: - Authentic iPhone Duo Persistent Right-Edge Vertical Rail Workspace (5.4" Cover & 7.6" Unfolded)

    private var duoEdgeRailWorkspace: some View {
        let isLeading = postureEngine.geometry.resolvedVerticalBarEdge == .leading
        return HStack(spacing: 0) {
            if isLeading {
                duoEdgeRailColumn
                Divider()
            }

            if posture.usesDualPaneWorkspace {
                // 7.6" Unfolded Flat: Left Meniscus Agent Sidebar + Center Detail Stage (Claude Duo pattern)
                HStack(spacing: 0) {
                    AgentsScreen(store: store) { agent in
                        store.selectedAgentPane = agent.pane
                        store.selectedTab = .agents
                    }
                    .frame(width: 288)
                    .background(MeniscusPalette.canvasBg(scheme))

                    Divider()

                    duoDetailPane
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else if let agent = openTerminalAgent {
                // 5.4" Folded Cover drilled into Terminal (right-edge Duo rail stays persistent!)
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
                    },
                    onSelectAgent: { next in
                        store.selectedAgentPane = next.pane
                        openTerminalAgent = next
                    }
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                // 5.4" Folded Cover single-pane content extending edge-to-edge top-to-bottom (Apple News Duo pattern)
                duoCompactContentPane
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            if !isLeading {
                Divider()
                duoEdgeRailColumn
            }
        }
        .background(MeniscusPalette.canvasBg(scheme))
    }

    @ViewBuilder
    private var duoDetailPane: some View {
        switch store.selectedTab {
        case .agents:
            if let active = store.selectedAgent {
                NativeTerminalScreen(
                    agent: active,
                    store: store,
                    postureEngine: postureEngine,
                    keyDeck: keyDeck,
                    speech: speech,
                    onSelectAgent: { next in
                        store.selectedAgentPane = next.pane
                    }
                )
            } else {
                ContentUnavailableView("Select an Agent", systemImage: "terminal")
            }
        case .feed:
            FeedReelsScreen(store: store, returnTab: returnTab) { pane in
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

    @ViewBuilder
    private var duoCompactContentPane: some View {
        switch store.selectedTab {
        case .agents:
            AgentsScreen(store: store) { agent in
                withAnimation(Motion.pick(Motion.enter, reduce: reduce)) {
                    openTerminalAgent = agent
                }
            }
        case .feed:
            FeedReelsScreen(store: store, returnTab: returnTab) { pane in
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

    /// Persistent vertical Liquid Glass edge rail for iPhone Duo (reserves top space for Duo's
    /// native system time & status ring, houses contextual back/ask/pair pills + vertical 5-tab capsule).
    private var duoEdgeRailColumn: some View {
        VStack(spacing: 12) {
            // Reserve top zone for iOS 27 iPhone Duo's system time & circular status ring
            Spacer()
                .frame(height: 82)

            // Contextual vertical Liquid Glass action pill (Back when pushed, Ask, Pair QR)
            VStack(spacing: 4) {
                if openTerminalAgent != nil && !posture.usesDualPaneWorkspace {
                    Button {
                        MeniscusHaptics.shared.keyTap()
                        withAnimation(Motion.pick(Motion.exit, reduce: reduce)) {
                            openTerminalAgent = nil
                        }
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 14, weight: .semibold))
                            .frame(width: 40, height: 36)
                    }
                    .buttonStyle(Pressable())
                }

                Button {
                    MeniscusHaptics.shared.keyTap()
                    store.showAskSheet = true
                } label: {
                    Image(systemName: "sparkles")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Tone.route)
                        .frame(width: 40, height: 36)
                }
                .buttonStyle(Pressable())

                Button {
                    MeniscusHaptics.shared.keyTap()
                    store.showPairingSheet = true
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 40, height: 34)
                }
                .buttonStyle(Pressable())
            }
            .padding(4)
            .meniscusGlassCapsule()

            Spacer(minLength: 8)

            // Vertical Liquid Glass 5-Tab Navigation Capsule (matches Apple News / iOS 27 Duo bar)
            GlassEffectContainer(spacing: 6) {
                VStack(spacing: 4) {
                    ForEach(MobileTab.allCases) { tab in
                        let on = store.selectedTab == tab && openTerminalAgent == nil
                        Button {
                            MeniscusHaptics.shared.keyTap()
                            withAnimation(Motion.pick(Motion.swap, reduce: reduce)) {
                                openTerminalAgent = nil
                                store.selectedTab = tab
                            }
                        } label: {
                            ZStack(alignment: .topTrailing) {
                                Image(systemName: tab.symbol)
                                    .font(.system(size: 16, weight: on ? .semibold : .regular))
                                    .foregroundStyle(on ? .white : Color.primary.opacity(0.68))
                                    .frame(width: 40, height: 40)
                                    .background {
                                        if on {
                                            Circle()
                                                .fill(Tone.working)
                                                .matchedGeometryEffect(id: "duo-rail-tab", in: tabGlassNS)
                                        }
                                    }

                                if tab == .agents && store.blockedCount > 0 {
                                    Text("\(store.blockedCount)")
                                        .font(.system(size: 9, weight: .heavy, design: .rounded))
                                        .foregroundStyle(.black)
                                        .padding(.horizontal, 4)
                                        .frame(minWidth: 15, minHeight: 15)
                                        .background(Tone.blocked, in: Capsule())
                                        .offset(x: 2, y: -1)
                                } else if tab == .feed && store.feed.open > 0 {
                                    Text("\(store.feed.open)")
                                        .font(.system(size: 9, weight: .heavy, design: .rounded))
                                        .foregroundStyle(.white)
                                        .padding(.horizontal, 4)
                                        .frame(minWidth: 15, minHeight: 15)
                                        .background(Tone.working, in: Capsule())
                                        .offset(x: 2, y: -1)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(4)
                .meniscusGlassCapsule()
            }
            .padding(.bottom, 12)
        }
        .frame(width: 62)
        .background(MeniscusPalette.canvasBg(scheme).opacity(0.92))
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
                    FeedReelsScreen(store: store, returnTab: returnTab) { pane in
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

            if store.selectedTab != .feed {
                HStack(spacing: 4) {
                    ForEach(MobileTab.allCases) { tab in
                        let on = store.selectedTab == tab
                        let count = tab == .agents ? store.livePrompts.count
                            : (tab == .feed ? store.livePrompts.count + store.feed.open : 0)
                        Button {
                            MeniscusHaptics.shared.keyTap()
                            withAnimation(Motion.pick(Motion.swap, reduce: reduce)) {
                                store.selectedTab = tab
                            }
                        } label: {
                            VStack(spacing: 3) {
                                Image("nav_" + tab.rawValue.lowercased())
                                    .resizable()
                                    .frame(width: 21, height: 21)
                                    .accessibilityHidden(true)
                                    .overlay(alignment: .topTrailing) {
                                        if count > 0 {
                                            Text(count > 99 ? "99+" : String(count))
                                                .font(.system(size: 10, weight: .bold))
                                                .foregroundStyle(Color.black)
                                                .padding(.horizontal, 4)
                                                .frame(minWidth: 16, minHeight: 16)
                                                .background(Tone.blocked, in: Capsule())
                                                .fixedSize()
                                                .offset(x: 11, y: -3)
                                                .accessibilityHidden(true)
                                        }
                                    }
                                Text(tab.rawValue)
                                    .font(.system(size: 11, weight: .semibold))
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.85)
                            }
                            .foregroundStyle(on ? Tone.working : Color.primary.opacity(0.62))
                            .frame(maxWidth: .infinity)
                            .frame(height: 46)
                            .contentShape(Rectangle())
                            .background {
                                if on {
                                    RoundedRectangle(cornerRadius: 14)
                                        .fill(Tone.working.opacity(0.12))
                                        .matchedGeometryEffect(id: "tab-active", in: tabGlassNS)
                                }
                            }
                        }
                        .accessibilityValue(count > 0 ? String(count) : "")
                        .accessibilityAddTraits(on ? .isSelected : [])
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(.ultraThinMaterial)
                .overlay(alignment: .top) { Divider() }
            }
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
