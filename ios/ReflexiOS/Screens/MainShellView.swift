import ReflexShared
import SwiftUI

public struct MainShellView: View {
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var showPostureDebugPill: Bool
    public var initialOpenTerminal: Bool

    @Environment(\.colorScheme) private var scheme
    @Environment(\.appearsActive) private var appearsActive
    @ObservedObject private var keyboard = HardwareKeyboardPresence.shared
    @AppStorage(PaletteShortcut.preference) private var shortcut = PaletteShortcut.doubleOption
    @State private var showingPalette = false
    @State private var paletteGeneration = 0
    @State private var returnTab: MobileTab = .agents
    @State private var openTerminalAgent: AgentInfo?
    @State private var terminalSelection = 0
    @State private var previewClosed = false
    @State private var showRemoteSettingsSheet = false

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

    private var usesSplit: Bool {
        let geometry = postureEngine.geometry
        return posture.usesDualPaneWorkspace && (geometry.isSimulatedOverride ||
            UIDevice.current.userInterfaceIdiom != .pad || geometry.containerSize.width >= 760)
    }

    @State private var desktopPresentation = DesktopPresentation.closed
    @State private var showingNew = false
    @State private var newProfile: String?
    @State private var awaitingInitialTerminal = true

    public var body: some View {
        ZStack {
            DuoHardwareProbeView(engine: postureEngine).ignoresSafeArea()
            if store.needsPairing {
                PairingScreen(store: store)
            } else if store.isDemoMode && store.activeDesktop != nil {
                #if DEBUG
                RemoteDesktopStageView(store: store, postureEngine: postureEngine, remote: remote,
                                       keyDeck: keyDeck, speech: speech,
                                       onExit: { store.exitDesktop() },
                                       onOpenSettings: { showRemoteSettingsSheet = true })
                #endif
            } else {
                workspace
                    .disabled(showingPalette)
                    .accessibilityHidden(showingPalette)
            }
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
            // Prepare one paired document while the hardware keyboard is attached.
            // Rebuild after dismissal so drafts and pending actions never leak.
            if paletteAvailable && (keyboard.attached || showingPalette) {
                PairedWebScreen(route: .palette, store: store, keyDeck: keyDeck,
                                onExit: { showingPalette = false }, onPane: created)
                    .id(paletteGeneration)
                    .disabled(!showingPalette)
                    .allowsHitTesting(showingPalette)
                    .accessibilityHidden(!showingPalette)
                    .opacity(showingPalette ? 1 : 0)
                    .accessibilityAddTraits(.isModal)
            }
        }
        .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
        .background {
            if paletteAvailable && !showingPalette && shortcut != .doubleOption {
                Button("Command Bar", action: openPalette)
                    .keyboardShortcut(shortcut == .commandK ? "k" : "p",
                                      modifiers: shortcut == .commandK ? .command : [.command, .shift])
                    .hidden()
            }
        }
        .onReceive(keyboard.doubleOption) {
            if !showingPalette && shortcut == .doubleOption { openPalette() }
        }
        .onChange(of: showingPalette) { _, visible in
            if !visible { paletteGeneration += 1 }
        }
        .onChange(of: paletteAvailable) { _, available in
            if !available { showingPalette = false }
        }
        #if DEBUG && targetEnvironment(simulator)
        .task {
            if ProcessInfo.processInfo.arguments.contains("--e2e-palette") {
                try? await Task.sleep(for: .milliseconds(750))
                keyboard.simulateDoubleOption()
            }
        }
        #endif
        // Use the bottom edge on every tab and terminal. Only fullscreen streaming
        // also extends under the status bar and cutouts. Keep keyboard avoidance.
        .ignoresSafeArea(.container, edges: desktopPresentation == .fullscreen ? .all : .bottom)
        .statusBarHidden(desktopPresentation == .fullscreen)
        .persistentSystemOverlays(.hidden)
        .onChange(of: store.selectedTab) { previous, next in
            if next == .feed { returnTab = previous }
            desktopPresentation = .closed
            if next != .agents { openTerminalAgent = nil }
        }
        .onChange(of: store.state.railAgents, initial: true) { _, agents in
            if initialOpenTerminal && awaitingInitialTerminal, let first = store.selectedAgent ?? agents.first {
                awaitingInitialTerminal = false
                openTerminalAgent = first
            }
        }
        .onChange(of: store.needsPairing) { _, needsPairing in
            if needsPairing {
                openTerminalAgent = nil
                desktopPresentation = .closed
                store.selectedTab = .agents
            }
        }
        .onChange(of: store.activeDesktop, initial: true) { _, desktop in
            if let desktop { remote.desktop = desktop }
        }
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("reflex.e2e.openTerminal"))) { note in
            guard (note.userInfo?["open"] as? Bool) != false else { openTerminalAgent = nil; return }
            let pane = note.userInfo?["pane"] as? String
            if let agent = store.state.railAgents.first(where: { $0.pane == pane }) ?? store.selectedAgent {
                selectAgent(agent)
            }
        }
        .sheet(isPresented: $store.showPairingSheet) {
            PairingScreen(store: store, canCancel: true)
        }
        .sheet(isPresented: $showRemoteSettingsSheet) { settings }
        .sheet(isPresented: $showingNew) {
            if store.isDemoMode {
                #if DEBUG
                NewOrResumeSessionSheet(store: store) { pane in
                    if let pane { created(pane) }
                }
                #endif
            } else {
                PairedWebScreen(route: .new(newProfile), store: store, keyDeck: keyDeck,
                                onExit: { showingNew = false }, onPane: created)
                    .ignoresSafeArea(.container, edges: .bottom)
            }
        }
    }

    private var paletteAvailable: Bool {
        !store.needsPairing && !store.isDemoMode && !store.showPairingSheet && !showingNew &&
            !showRemoteSettingsSheet && desktopPresentation == .closed
    }

    private func openPalette() {
        guard paletteAvailable, appearsActive else { return }
        showingPalette = true
    }

    private func selectAgent(_ agent: AgentInfo) {
        terminalSelection += 1
        previewClosed = false
        store.selectedAgentPane = agent.pane
        openTerminalAgent = agent
        if usesSplit && store.selectedTab != .feed { store.selectedTab = .agents }
    }

    private func created(_ pane: String) {
        showingNew = false
        showingPalette = false
        if let agent = store.state.railAgents.first(where: { $0.pane == pane }) {
            store.selectedTab = .agents
            selectAgent(agent)
            return
        }
        Task {
            await store.refreshAll()
            guard let agent = store.state.railAgents.first(where: { $0.pane == pane }) else { return }
            store.selectedTab = .agents
            selectAgent(agent)
        }
    }

    @ViewBuilder
    private func terminal(_ agent: AgentInfo, split: Bool) -> some View {
        let back = {
            openTerminalAgent = nil
            if split { previewClosed = true }
        }
        if store.isDemoMode {
            #if DEBUG
            NativeTerminalScreen(agent: agent, store: store, postureEngine: postureEngine,
                                 keyDeck: keyDeck, speech: speech, onBack: back, onSelectAgent: selectAgent)
            #endif
        } else {
            PairedWebScreen(route: .terminal(agent.pane), store: store, keyDeck: keyDeck,
                            terminalSelection: openTerminalAgent?.pane == agent.pane ? terminalSelection : nil,
                            split: split,
                            onExit: back, onPane: { pane in
                if pane != agent.pane, let next = store.state.agents.first(where: { $0.pane == pane }) {
                    selectAgent(next)
                }
            })
        }
    }

    private var isTabletWorkspace: Bool {
        UIDevice.current.userInterfaceIdiom == .pad && !postureEngine.geometry.isSimulatedOverride
    }

    private var useBottomLeftNavigation: Bool {
        let geometry = postureEngine.geometry
        return usesSplit && isTabletWorkspace &&
            geometry.containerSize.width > geometry.containerSize.height
    }

    private var agentsWidth: CGFloat {
        min(352, max(useBottomLeftNavigation ? 320 : 280, postureEngine.geometry.containerSize.width * 0.32))
    }

    private var barHeight: CGFloat { isTabletWorkspace ? 57 : 66 }

    private var workspace: some View {
        let fullTerminal = !usesSplit || store.selectedTab == .feed ? openTerminalAgent : nil
        let showNavigation = fullTerminal == nil && store.selectedTab != .feed && desktopPresentation == .closed
        let vertical = (usesSplit && !useBottomLeftNavigation) || posture == .foldedCover
        let leading = postureEngine.geometry.resolvedVerticalBarEdge == .leading
        let active = store.selectedTab == .feed ? returnTab : store.selectedTab
        let docked = useBottomLeftNavigation && active == .agents
        return ZStack(alignment: vertical ? (leading ? .leading : .trailing) : .bottomLeading) {
            if let fullTerminal {
                terminal(fullTerminal, split: false)
            } else {
                tabContent.frame(maxWidth: .infinity, maxHeight: .infinity)
                    .padding(leading ? .leading : .trailing, showNavigation && vertical ? 64 : 0)
                    .padding(.bottom, showNavigation && !vertical && !docked ? barHeight : 0)
            }
            // Keep the React root independent of the changing tab hierarchy.
            // Feed and streams use the whole window without unloading the menu.
            navigation(vertical: vertical, active: active, hidden: !showNavigation)
                .frame(width: docked ? agentsWidth : nil)
                .clipped()
                .allowsHitTesting(showNavigation)
                .accessibilityHidden(!showNavigation)
                .transaction { $0.animation = nil }
        }
        .id(ObjectIdentifier(store.webDataStore))
    }

    private func navigation(vertical: Bool, active: MobileTab, hidden: Bool) -> some View {
        MobileSurface(snapshot: [
            "screen": "navigation", "active": active.rawValue.lowercased(),
            "dark": scheme == .dark, "connected": store.connected, "vertical": vertical,
            "questions": store.livePrompts.count, "feed": store.feed.open + store.livePrompts.count,
        ], hidden: hidden) { action in
            guard !hidden, action["type"] == "tab",
                  let tab = MobileTab.allCases.first(where: { $0.rawValue.lowercased() == action["id"] }) else { return }
            MeniscusHaptics.shared.keyTap()
            store.selectedTab = tab
        }
        // The shared bar uses 6pt padding on each side plus a hairline above 44pt targets.
        .frame(width: vertical ? 64 : nil, height: vertical ? nil : barHeight)
    }

    @ViewBuilder
    private var tabContent: some View {
        switch store.selectedTab {
        case .agents:
            HStack(spacing: 0) {
                VStack(spacing: 0) {
                    AgentsScreen(store: store, onSelectAgent: selectAgent,
                                 hideSearch: postureEngine.geometry.hidesAgentSearch(
                                    keyboard: keyboard.attached && !store.isDemoMode,
                                    isPad: UIDevice.current.userInterfaceIdiom == .pad
                                 ), hideComposer: postureEngine.geometry.hidesAgentComposer(
                                    keyboard: keyboard.attached, isPad: UIDevice.current.userInterfaceIdiom == .pad,
                                    paletteAvailable: paletteAvailable
                                 ), onNew: {
                        newProfile = nil
                        showingNew = true
                    })
                }
                .padding(.bottom, useBottomLeftNavigation ? barHeight : 0)
                .frame(width: usesSplit ? agentsWidth : nil)
                if usesSplit {
                    if !previewClosed, let active = store.selectedAgent {
                        let panel = RoundedRectangle(cornerRadius: 15, style: .continuous)
                        terminal(active, split: true)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .clipShape(panel)
                            .overlay { panel.strokeBorder(.primary.opacity(0.09), lineWidth: 1).allowsHitTesting(false) }
                            .padding(EdgeInsets(top: 6, leading: 0, bottom: 8, trailing: 8))
                    } else {
                        ContentUnavailableView("Select an Agent", systemImage: "terminal")
                    }
                }
            }
        case .feed:
            if store.isDemoMode {
                #if DEBUG
                FeedReelsScreen(store: store, returnTab: returnTab) { pane in
                    if let agent = store.state.agents.first(where: { $0.pane == pane }) { selectAgent(agent) }
                }
                #endif
            } else {
                PairedWebScreen(route: .feed, store: store, keyDeck: keyDeck,
                                onExit: { store.selectedTab = returnTab })
                    // Feed sizes its editor against WebKit's visual viewport.
                    // Don't shrink the outer view for the iPad shortcut bar too.
                    .ignoresSafeArea(.keyboard, edges: isTabletWorkspace ? .bottom : [])
            }
        case .desktops:
            if store.isDemoMode {
                #if DEBUG
                DesktopsScreen(store: store)
                #endif
            } else {
                PairedWebScreen(route: .desktops, store: store, keyDeck: keyDeck,
                                onExit: { store.selectedTab = .agents },
                                onPresentation: { desktopPresentation = $0 })
            }
        case .profiles:
            ProfilesScreen(store: store) { profile in
                newProfile = profile
                showingNew = true
            }
        case .settings:
            settings
        }
    }

    private var settings: some View {
        SettingsScreen(store: store, postureEngine: postureEngine, remote: remote,
                       keyDeck: keyDeck, speech: speech, onLaunchRemoteDemo: {
            if showRemoteSettingsSheet { showRemoteSettingsSheet = false }
            else { launchFirstDesktop() }
        })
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
