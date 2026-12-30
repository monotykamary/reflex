import ReflexShared
import SwiftUI

extension EnvironmentValues {
    @Entry var tabVisible = true
    @Entry var floatingMenuInset: CGFloat = 0
}

public struct MainShellView: View {
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var showPostureDebugPill: Bool
    public var initialOpenTerminal: Bool

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.appearsActive) private var appearsActive
    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject private var keyboard = HardwareKeyboardPresence.shared
    @AppStorage(PaletteShortcut.preference) private var shortcut = PaletteShortcut.doubleOption
    @State private var showingPalette = false
    @State private var paletteGeneration = 0
    @State private var returnTab: MobileTab = .agents
    @State private var openTerminalAgent: AgentInfo?
    @State private var terminalSelection = 0
    @State private var retainedPane: String?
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
    @State private var liveFocusedDesktopID: String?
    @State private var showingNew = false
    @State private var newProfile: String?
    @State private var awaitingInitialTerminal = true

    private var focusedDesktopID: String? {
        if let active = store.activeDesktop { return active.id }
        if store.selectedTab == .desktops && desktopPresentation != .closed {
            return liveFocusedDesktopID
        }
        return nil
    }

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
                    // While xterm gives up hardware focus, iPadOS briefly
                    // reports the shortcuts strip as a keyboard. Keep the
                    // floating menu stationary on pages without text fields.
                    .ignoresSafeArea(.keyboard, edges: useBottomLeftNavigation &&
                        (store.selectedTab == .profiles || store.selectedTab == .settings) ? .bottom : [])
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
                                postureEngine: postureEngine,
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
            if next != .desktops { liveFocusedDesktopID = nil }
            if next != .agents { openTerminalAgent = nil }
            syncNotificationFocus()
        }
        .onChange(of: store.state.railAgents, initial: true) { _, agents in
            if initialOpenTerminal && awaitingInitialTerminal, let first = store.selectedAgent ?? agents.first {
                awaitingInitialTerminal = false
                openTerminalAgent = first
            }
            replayPendingDeepLink()
        }
        .onChange(of: store.desktops, initial: true) { _, _ in
            replayPendingDeepLink()
        }
        .onChange(of: store.pendingDeepLink, initial: true) { _, _ in
            replayPendingDeepLink()
        }
        .onChange(of: store.needsPairing) { _, needsPairing in
            if needsPairing {
                openTerminalAgent = nil
                retainedPane = nil
                desktopPresentation = .closed
                liveFocusedDesktopID = nil
                store.selectedTab = .agents
                syncNotificationFocus()
            } else {
                replayPendingDeepLink()
            }
        }
        .onChange(of: store.activeDesktop, initial: true) { _, desktop in
            if let desktop { remote.desktop = desktop }
            syncNotificationFocus()
        }
        .onChange(of: openTerminalAgent?.pane, initial: true) { _, _ in
            syncNotificationFocus()
        }
        .onChange(of: liveFocusedDesktopID, initial: true) { _, _ in
            syncNotificationFocus()
        }
        .onChange(of: desktopPresentation, initial: true) { _, presentation in
            if presentation == .closed { liveFocusedDesktopID = nil }
            syncNotificationFocus()
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            ReflexNotificationManager.shared.updateForeground(phase == .active)
        }
        .onChange(of: remote.macScreenLocked) { _, locked in
            store.updateDesktopLockState(desktopID: remote.desktop.id, locked: locked)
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
        .sheet(isPresented: Binding(
            get: { !store.isDemoMode && store.unlockRequestDesktopID != nil },
            set: { presented in
                if !presented { store.unlockRequestDesktopID = nil }
            }
        )) {
            if let desktopID = store.unlockRequestDesktopID {
                LiveDesktopUnlockSheet(
                    desktopID: desktopID,
                    desktopName: store.desktops.first(where: { $0.id == desktopID })?.name ?? desktopID,
                    remote: remote,
                    onManualPasswordEntry: {
                        store.handOffManualPasswordUnlock(desktopID: desktopID)
                    },
                    onCancel: {
                        store.unlockRequestDesktopID = nil
                    }
                )
                .presentationDetents([.height(340), .medium])
            }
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
                                postureEngine: postureEngine,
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

    private func syncNotificationFocus() {
        ReflexNotificationManager.shared.updateFocus(
            pane: openTerminalAgent?.pane,
            desktopID: focusedDesktopID
        )
    }

    private func replayPendingDeepLink() {
        guard !store.needsPairing else { return }
        if store.expirePendingDeepLinkIfNeeded() { return }
        guard let link = store.pendingDeepLink else { return }
        switch link {
        case .pair:
            store.clearPendingDeepLink()
            store.showPairingSheet = true
        case .desktops:
            store.clearPendingDeepLink()
            store.selectedTab = .desktops
        case .approval(_, let pane, let machine, _):
            if let pane, !pane.isEmpty {
                store.selectedTab = .agents
                store.selectedAgentPane = pane
                if let agent = store.state.railAgents.first(where: { $0.pane == pane })
                    ?? store.state.agents.first(where: { $0.pane == pane }) {
                    selectAgent(agent)
                    store.noteDeepLinkInventoryCheck(resolved: true)
                } else if store.hasLoadedStateInventory {
                    store.noteDeepLinkInventoryCheck(resolved: false)
                }
            } else if let machine, !machine.isEmpty {
                replayDesktopDeepLink(id: machine)
            } else {
                store.selectedTab = .agents
                store.clearPendingDeepLink()
            }
        case .desktop(let id):
            replayDesktopDeepLink(id: id)
        }
    }

    private func replayDesktopDeepLink(id: String) {
        if let matched = store.matchedDesktop(for: id) {
            store.selectedTab = .desktops
            if store.isDemoMode {
                remote.desktop = matched
                store.launchDesktop(matched, readOnly: false)
                store.clearPendingDeepLink()
                return
            }
            if store.pendingDesktopOpenID != matched.id {
                store.pendingDesktopOpenID = matched.id
            }
            return
        }
        guard store.isDemoMode || store.hasLoadedDesktopInventory else {
            // Inventory not loaded yet: wait for first inventory load (bounded by TTL).
            return
        }
        store.noteDeepLinkInventoryCheck(resolved: false)
        if store.pendingDeepLink == nil {
            store.statusMessage = "Desktop '\(id)' is not available on this paired Mac."
        }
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
                            postureEngine: postureEngine,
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
    private let menuMargin: CGFloat = 12

    private var workspace: some View {
        let fullTerminal = !usesSplit || store.selectedTab == .feed ? openTerminalAgent : nil
        let showNavigation = fullTerminal == nil && store.selectedTab != .feed && desktopPresentation == .closed
        let vertical = (usesSplit && !useBottomLeftNavigation) || posture == .foldedCover
        let leading = postureEngine.geometry.resolvedVerticalBarEdge == .leading
        let active = store.selectedTab == .feed ? returnTab : store.selectedTab
        let floating = useBottomLeftNavigation
        let left = floating && active == .agents
        let inset = floating ? barHeight + menuMargin : 0
        return ZStack(alignment: vertical ? (leading ? .leading : .trailing) : .bottom) {
            // Stable per-pairing identities preserve scroll, drafts and loaded
            // documents. Size each tab as it will appear, even during preload.
            ForEach(MobileTab.allCases) { tab in
                let visible = tab == store.selectedTab && fullTerminal == nil
                let hasMenu = tab != .feed && (tab != .desktops || desktopPresentation == .closed)
                if visible || !store.isDemoMode {
                    tabContent(tab)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .environment(\.tabVisible, visible)
                        .environment(\.floatingMenuInset, inset)
                        .padding(leading ? .leading : .trailing, hasMenu && vertical ? 64 : 0)
                        .padding(.bottom, hasMenu && !vertical && !floating ? barHeight : 0)
                        .disabled(!visible)
                        .allowsHitTesting(visible)
                        .accessibilityHidden(!visible)
                        .opacity(visible ? 1 : 0)
                }
            }
            if let fullTerminal {
                terminal(fullTerminal, split: false)
            }
            // Keep the React root independent of the changing tab hierarchy.
            // Feed and streams use the whole window without unloading the menu.
            navigation(vertical: vertical, active: active, hidden: !showNavigation)
                .frame(width: floating ? agentsWidth - 2 * menuMargin : nil)
                .background {
                    if floating && showNavigation { selection(for: active) }
                }
                .clipped()
                .glassEffect(floating && showNavigation ? .regular : .identity, in: .capsule)
                .padding(.horizontal, floating ? menuMargin : 0)
                .padding(.bottom, floating ? menuMargin : 0)
                .frame(maxWidth: floating ? .infinity : nil, alignment: left ? .leading : .center)
                .animation(floating && showNavigation && !reduceMotion ? .smooth(duration: 0.32) : nil, value: active)
                .allowsHitTesting(showNavigation)
                .accessibilityHidden(!showNavigation)
                .transaction { $0.animation = nil }
        }
        .id(ObjectIdentifier(store.webDataStore))
    }

    // The floating React tabs share the space inside a 6pt inset equally.
    // Move the highlight and the glass together in one native transaction.
    private func selection(for tab: MobileTab) -> some View {
        let tabs = MobileTab.allCases
        let index = CGFloat(tabs.firstIndex(of: tab) ?? 0)
        return GeometryReader { proxy in
            let width = proxy.size.width / CGFloat(tabs.count)
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Color.accentColor.opacity(scheme == .dark ? 0.21 : 0.12))
                .frame(width: width + 4)
                .offset(x: index * width - 2)
        }
        .padding(6)
        .allowsHitTesting(false)
    }

    private func navigation(vertical: Bool, active: MobileTab, hidden: Bool) -> some View {
        MobileSurface(snapshot: [
            "screen": "navigation", "active": active.rawValue.lowercased(),
            "floating": useBottomLeftNavigation,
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
    private func tabContent(_ tab: MobileTab) -> some View {
        switch tab {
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
                .frame(width: usesSplit ? agentsWidth : nil)
                if usesSplit {
                    if !previewClosed, let active = store.selectedAgent,
                       store.selectedTab == .agents || active.pane == retainedPane {
                        let panel = RoundedRectangle(cornerRadius: 15, style: .continuous)
                        terminal(active, split: true)
                            .onAppear { retainedPane = active.pane }
                            .onChange(of: active.pane) { _, pane in retainedPane = pane }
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
                                postureEngine: postureEngine,
                                onExit: { store.selectedTab = returnTab })
                    // Feed sizes its editor against WebKit's visual viewport.
                    // Don't shrink the outer view for the iPad shortcut bar too.
                    .ignoresSafeArea(.keyboard, edges: isTabletWorkspace ? .bottom : [])
            }
        case .desktops:
            if store.isDemoMode {
                #if DEBUG
                DesktopsScreen(store: store)
                    .padding(.bottom, useBottomLeftNavigation ? barHeight + menuMargin : 0)
                #endif
            } else {
                PairedWebScreen(route: .desktops, store: store, keyDeck: keyDeck,
                                postureEngine: postureEngine,
                                pendingDesktopOpenID: store.pendingDesktopOpenID,
                                unlockFocusToken: store.unlockFocusToken,
                                onExit: { store.selectedTab = .agents },
                                onPresentation: { if store.selectedTab == .desktops { desktopPresentation = $0 } },
                                onConsumeDesktopOpen: { store.consumePendingDesktopOpen(id: $0) },
                                onActiveDesktopChange: { id in liveFocusedDesktopID = id },
                                onDesktopLockState: { id, locked in
                                    store.updateDesktopLockState(desktopID: id, locked: locked)
                                    if remote.desktop.id == id { remote.reportHostLockState(locked) }
                                },
                                onDesktopUnlockRequest: { id in
                                    if let desktop = store.desktops.first(where: { $0.id == id }) {
                                        remote.desktop = desktop
                                    }
                                    remote.reportHostLockState(true)
                                    store.requestDesktopUnlock(desktopID: id)
                                })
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

/// Live-mode unlock confirmation sheet presented when a paired desktop stream emits `unlock-request`.
/// Runs local Face ID / Touch ID (`LAContext`) verification before handing focus back to the stream
/// for manual macOS password entry — never pretends Face ID unlocked macOS.
private struct LiveDesktopUnlockSheet: View {
    let desktopID: String
    let desktopName: String
    @ObservedObject var remote: RemoteDesktopState
    let onManualPasswordEntry: () -> Void
    let onCancel: () -> Void

    @State private var verifying = false
    @State private var statusText: String? = nil

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "lock.shield.fill")
                .font(.system(size: 28, weight: .semibold))
                .foregroundStyle(Tone.working)

            Text("\(desktopName) is locked")
                .font(.system(size: 18, weight: .semibold))

            Text("Verify with Face ID or Touch ID on this device, then enter your macOS password on the remote login screen. Face ID does not unlock macOS remotely.")
                .font(.system(size: 13))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 8)

            if let msg = statusText ?? remote.biometricUnlockError, !msg.isEmpty {
                Text(msg)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Tone.blocked)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 8)
            }

            Button {
                verifying = true
                statusText = nil
                remote.authenticateBiometricUnlockResult { outcome in
                    verifying = false
                    switch outcome {
                    case .requiresPasswordEntry, .awaitingHostConfirmation:
                        onManualPasswordEntry()
                    case .unavailable(let reason), .failed(let reason):
                        statusText = reason
                    case .unlockedDemo:
                        onCancel()
                    }
                }
            } label: {
                HStack(spacing: 8) {
                    if verifying {
                        ProgressView().tint(.white)
                    } else {
                        Image(systemName: "faceid")
                    }
                    Text("Verify with Face ID & Type Password")
                        .font(.system(size: 15, weight: .semibold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 46)
                .background(Tone.keyPressedGlow, in: Capsule())
            }
            .buttonStyle(Pressable())
            .disabled(verifying)

            Button {
                onManualPasswordEntry()
            } label: {
                Text("Type Password on Mac")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity)
                    .frame(height: 40)
                    .background(Color.primary.opacity(0.08), in: Capsule())
            }
            .buttonStyle(Pressable())

            Button("Cancel", role: .cancel, action: onCancel)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(.secondary)
        }
        .padding(22)
    }
}
