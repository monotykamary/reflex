import ReflexShared
import SwiftUI

// Master 5-Posture Remote Desktop Stage (docs/mobile-nimvo-ux-spec.md Sections 3–6).
// Morphs cleanly across Folded Cover, 90° Clamshell (14pt crease dead zone),
// Unfolded Flat 7.6" Landscape, Regular Portrait Phone, and Landscape Slab
// WITHOUT dropping the stream, modifiers, or active dictation.

public struct RemoteDesktopStageView: View {
    @ObservedObject public var store: ReflexMobileStore
    @ObservedObject public var postureEngine: DuoPostureEngine
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var onExit: () -> Void
    public var onOpenSettings: () -> Void

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var showAskSheet = false
    @State private var showPeekSheet = false
    @State private var pinchStartScale: CGFloat = 1.0

    public init(
        store: ReflexMobileStore,
        postureEngine: DuoPostureEngine,
        remote: RemoteDesktopState,
        keyDeck: KeyDeckState,
        speech: KeyDeckSpeechEngine,
        onExit: @escaping () -> Void,
        onOpenSettings: @escaping () -> Void
    ) {
        self.store = store
        self.postureEngine = postureEngine
        self.remote = remote
        self.keyDeck = keyDeck
        self.speech = speech
        self.onExit = onExit
        self.onOpenSettings = onOpenSettings
    }

    @State private var portraitFullscreen = false

    private var geo: PostureGeometry { postureEngine.geometry }
    private var posture: DevicePosture { geo.posture }

    private var activeAgentStatus: String {
        if store.blockedCount > 0 { return "blocked" }
        if store.state.agents.contains(where: { $0.status == "working" }) { return "working" }
        return "done"
    }

    public var body: some View {
        GeometryReader { proxy in
            let size = proxy.size
            ZStack {
                // Soft ambient wallpaper backdrop so frosted Liquid Glass decks gently refract color even in split postures
                LinearGradient(
                    colors: [Color(hex: 0x0B0E17), Color(hex: 0x131A2D), Color(hex: 0x18162E), Color(hex: 0x0B0B0D)],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                .ignoresSafeArea()

                // Posture-specific stage layout
                switch posture {
                case .foldedCover:
                    foldedCoverLayout(size: size)
                case .clamshell:
                    clamshellLaptopLayout(size: size)
                case .unfoldedFlat, .landscapeSlab:
                    unfoldedFullBleedLayout(size: size)
                case .regularPortrait:
                    regularPortraitLayout(size: size)
                }

                // Top-Right Borderless Status HUD ONLY in fullscreen landscape/unfolded/clamshell postures
                // where the native iPhone status bar is hidden (prevents duplicate clock/battery overlap in portrait!).
                if geo.verticalBarEdge == nil && posture != .regularPortrait && posture != .foldedCover {
                    VStack {
                        HStack {
                            Spacer()
                            TopRightStatusHUD(remote: remote)
                        }
                        Spacer()
                    }
                    .padding(.top, 28)
                    .padding(.trailing, 10)
                }

                // Top-Center Floating Notification Banners (Drag-Lock / Mac Mic / Toast)
                VStack {
                    RemoteTopBannerOverlay(remote: remote, speech: speech)
                        .padding(.top, 30)
                    Spacer()
                }

                // Biometric Unlock Card over lower third when remote Mac is locked
                if remote.macScreenLocked {
                    VStack {
                        Spacer()
                        BiometricUnlockCard(remote: remote) {
                            remote.showKeyboard = true
                        }
                        .padding(.bottom, posture.showsThreeCapsuleHotbar ? 84 : 28)
                    }
                    .transition(.surface(reduce: reduce))
                }
            }
            .statusBarHidden(portraitFullscreen)
            .persistentSystemOverlays(portraitFullscreen ? .hidden : .automatic)
            .onChange(of: posture) { _, _ in portraitFullscreen = false }
            .onChange(of: store.activeDesktopURL, initial: true) { _, nextURL in
                remote.streamURL = nextURL
            }
            .onChange(of: store.activeDesktop, initial: true) { _, nextDesktop in
                if let nextDesktop {
                    remote.desktop = nextDesktop
                }
            }
            .onChange(of: posture, initial: true) { _, next in
                // Apply default posture ergonomics without dropping active stream/dictation
                if next == .clamshell {
                    remote.showKeyboard = true
                    remote.pointerMode = .dedicatedTrackpad
                } else if next == .unfoldedFlat || next == .landscapeSlab {
                    remote.pointerMode = .screenAsTrackpad
                } else if next == .foldedCover {
                    remote.pointerMode = .dedicatedTrackpad
                }
            }
        }
        .sheet(isPresented: $showAskSheet) {
            AskRouteSheet(store: store)
        }
        .sheet(isPresented: $showPeekSheet) {
            FloatingAgentPeekSheet(store: store)
        }
    }

    // MARK: - Posture 1: Folded Cover (5.4" — Top 48% Mac + Bottom 52% Trackpad/ScrollWheel or KeyDeck)

    private func foldedCoverLayout(size: CGSize) -> some View {
        let topH = remote.showKeyboard ? max(196, size.height * 0.50) : max(180, size.height * 0.46)
        let bottomH = max(210, size.height - topH)
        return VStack(spacing: 0) {
            desktopCanvasSurface(canvasSize: CGSize(width: size.width, height: topH), screenAsTrackpad: false)
                .frame(height: topH)

            if remote.showKeyboard {
                KeyDeckView(
                    layoutStyle: .compactPortrait,
                    mode: .desktop,
                    state: keyDeck,
                    speech: speech,
                    availableHeight: bottomH,
                    onOutput: remote.handleKeyDeckOutput,
                    onOpenMenu: onOpenSettings,
                    onToggleTrackpad: { remote.showKeyboard = false },
                    onExitRemote: onExit,
                    blockedAgentCount: store.blockedCount,
                    onOpenPeekAgent: { showPeekSheet = true }
                )
                .frame(height: bottomH, alignment: .bottom)
            } else {
                TrackpadDeckView(
                    remote: remote,
                    speech: speech,
                    posture: .foldedCover,
                    canvasSize: CGSize(width: size.width, height: topH),
                    blockedAgentCount: store.blockedCount,
                    onShowKeyboard: { remote.showKeyboard = true },
                    onOpenSettings: onOpenSettings,
                    onOpenPeekAgent: { showPeekSheet = true }
                )
                .frame(height: bottomH)
            }
        }
    }

    // MARK: - Posture 2: 90° Clamshell Laptop (Top Half Display + 14pt Hinge Dead Zone + Bottom Full 6-Row KeyDeck)

    private func clamshellLaptopLayout(size: CGSize) -> some View {
        let deadZone = max(MeniscusMetrics.hingeCreaseDeadZone, geo.hingeCreaseHeight)
        let topH = geo.clamshellTopHeight
        let bottomH = max(180, size.height - topH - deadZone)
        return VStack(spacing: 0) {
            // Top Half: 100% unobstructed Remote Mac display
            desktopCanvasSurface(canvasSize: CGSize(width: size.width, height: topH), screenAsTrackpad: true)
                .frame(height: topH)

            // 14pt Hinge Crease Dead Zone (ZERO interactive hit targets straddle physical fold!)
            ZStack {
                Color.black
                Capsule()
                    .fill(Color.white.opacity(0.08))
                    .frame(width: 64, height: 2)
            }
            .frame(height: deadZone)
            .allowsHitTesting(false)

            // Bottom Half: Full 6-Row Backlit Mac KeyDeck OR Full-Width Trackpad
            if remote.showKeyboard {
                KeyDeckView(
                    layoutStyle: .fullClamshell,
                    mode: .desktop,
                    state: keyDeck,
                    speech: speech,
                    availableHeight: bottomH,
                    onOutput: remote.handleKeyDeckOutput,
                    onOpenMenu: onOpenSettings,
                    onToggleTrackpad: { remote.showKeyboard = false },
                    onSwitchApp: { app in
                        remote.showToast("Switched to \(app.name)")
                    }
                )
                .frame(height: bottomH, alignment: .bottom)
            } else {
                TrackpadDeckView(
                    remote: remote,
                    speech: speech,
                    posture: .clamshell,
                    canvasSize: CGSize(width: size.width, height: topH),
                    blockedAgentCount: store.blockedCount,
                    onShowKeyboard: { remote.showKeyboard = true },
                    onOpenSettings: onOpenSettings,
                    onOpenPeekAgent: { showPeekSheet = true }
                )
                .frame(height: bottomH)
            }
        }
    }

    // MARK: - Posture 3 & 5: Unfolded Flat (7.6") & Landscape Slab (100% Full-Bleed + 3-Capsule Liquid Glass Hotbar)

    private func unfoldedFullBleedLayout(size: CGSize) -> some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                let displayH = (remote.showKeyboard && !remote.overlayControls) ? size.height * 0.54 : size.height
                desktopCanvasSurface(canvasSize: CGSize(width: size.width, height: displayH), screenAsTrackpad: remote.pointerMode != .directTouch)
                    .frame(height: displayH)

                if remote.showKeyboard && !remote.overlayControls {
                    KeyDeckView(
                        layoutStyle: .fullClamshell,
                        mode: .desktop,
                        state: keyDeck,
                        speech: speech,
                        availableHeight: size.height * 0.46,
                        onOutput: remote.handleKeyDeckOutput,
                        onOpenMenu: onOpenSettings,
                        onToggleTrackpad: { remote.showKeyboard = false }
                    )
                    .frame(height: size.height * 0.46)
                }
            }

            // Bottom floating stack: Zoom Scrubber (when zoomed > 1.02x) + KeyDeck Overlay OR 3-Capsule Hotbar
            VStack(spacing: 10) {
                if remote.zoomScale > 1.02 {
                    FloatingZoomScrubberBar(zoomScale: $remote.zoomScale, onResetFit: remote.resetZoom)
                        .transition(.surface(reduce: reduce))
                }

                if remote.showKeyboard && remote.overlayControls {
                    KeyDeckView(
                        layoutStyle: .fullClamshell,
                        mode: .desktop,
                        state: keyDeck,
                        speech: speech,
                        availableHeight: min(330, size.height * 0.47),
                        onOutput: remote.handleKeyDeckOutput,
                        onOpenMenu: onOpenSettings,
                        onToggleTrackpad: { remote.showKeyboard = false }
                    )
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                } else {
                    RemoteHotbarView(
                        remote: remote,
                        keyDeck: keyDeck,
                        speech: speech,
                        agentStatus: activeAgentStatus,
                        blockedAgentCount: store.blockedCount,
                        isCompactWidth: size.width < 660,
                        onOpenSettings: onOpenSettings,
                        onOpenAskOverlay: { showAskSheet = true },
                        onOpenPeekAgent: { showPeekSheet = true },
                        onExit: onExit
                    )
                    .padding(.horizontal, 10)
                    .padding(.bottom, 4)
                }
            }
        }
    }

    // MARK: - Posture 4: Regular Portrait Phone (Top 56% Mac + Compact Pill + Bottom 44% Trackpad/5-Row KeyDeck)

    private func regularPortraitLayout(size: CGSize) -> some View {
        let bottomH = remote.showKeyboard ? max(288, size.height * 0.41) : max(280, size.height * 0.43)
        let topH = portraitFullscreen && !remote.showKeyboard ? size.height : max(220, size.height - bottomH)
        return VStack(spacing: 0) {
            ZStack(alignment: .bottom) {
                desktopCanvasSurface(canvasSize: CGSize(width: size.width, height: topH), screenAsTrackpad: portraitFullscreen && remote.pointerMode != .directTouch)
                    .frame(height: topH)

                if portraitFullscreen && !remote.showKeyboard {
                    RemoteHotbarView(
                        remote: remote, keyDeck: keyDeck, speech: speech,
                        agentStatus: activeAgentStatus, blockedAgentCount: store.blockedCount,
                        isCompactWidth: true, onOpenSettings: onOpenSettings,
                        onOpenAskOverlay: { showAskSheet = true },
                        onOpenPeekAgent: { showPeekSheet = true },
                        onExit: { portraitFullscreen = false },
                        exitsFullscreen: true
                    )
                    .padding(8)
                } else if remote.zoomScale > 1.02 {
                    FloatingZoomScrubberBar(zoomScale: $remote.zoomScale, onResetFit: remote.resetZoom)
                        .padding(.bottom, 12)
                        .transition(.surface(reduce: reduce))
                } else if !remote.showKeyboard {
                    // Compact middle pill above trackpad (includes Back/Disconnect so user can always exit cleanly!)
                    HStack(spacing: 10) {
                        Button(action: onExit) {
                            Image(systemName: "chevron.left")
                                .font(.system(size: 12, weight: .bold))
                        }
                        .accessibilityLabel("Disconnect Remote Mac")
                        Button {
                            remote.isHotbarCollapsed = false
                            portraitFullscreen = true
                        } label: {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .frame(width: 32, height: 32)
                        }
                        .accessibilityLabel("Fullscreen")
                        Divider().frame(height: 14)
                        Button {
                            showPeekSheet = true
                        } label: {
                            HStack(spacing: 5) {
                                AgentBead(status: activeAgentStatus, size: 7)
                                Text(store.blockedCount > 0 ? "\(store.blockedCount) asking" : "Agents")
                                    .font(.system(size: 11.5, weight: .semibold))
                            }
                        }
                        Divider().frame(height: 14)
                        Button {
                            remote.triggerSpotlight()
                        } label: {
                            Image(systemName: "magnifyingglass")
                                .font(.system(size: 12, weight: .semibold))
                        }
                        Button {
                            remote.triggerMissionControl()
                        } label: {
                            Image(systemName: "rectangle.3.group")
                                .font(.system(size: 12, weight: .semibold))
                        }
                        Button {
                            showAskSheet = true
                        } label: {
                            Image(systemName: "sparkles")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(Tone.route)
                        }
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .frame(height: 32)
                    .meniscusGlassCapsule()
                    .padding(.bottom, 10)
                }
            }

            if remote.showKeyboard {
                KeyDeckView(
                    layoutStyle: .compactPortrait,
                    mode: .desktop,
                    state: keyDeck,
                    speech: speech,
                    availableHeight: bottomH,
                    onOutput: remote.handleKeyDeckOutput,
                    onOpenMenu: onOpenSettings,
                    onToggleTrackpad: { remote.showKeyboard = false },
                    onExitRemote: onExit,
                    blockedAgentCount: store.blockedCount,
                    onOpenPeekAgent: { showPeekSheet = true }
                )
                .frame(height: bottomH, alignment: .bottom)
            } else if !portraitFullscreen {
                TrackpadDeckView(
                    remote: remote,
                    speech: speech,
                    posture: .regularPortrait,
                    canvasSize: CGSize(width: size.width, height: topH),
                    blockedAgentCount: store.blockedCount,
                    onShowKeyboard: { remote.showKeyboard = true },
                    onOpenSettings: onOpenSettings,
                    onOpenPeekAgent: { showPeekSheet = true }
                )
                .frame(height: bottomH)
            }
        }
    }

    // MARK: - Interactive Remote Desktop Canvas (Live WKWebView OR Demo Mac Canvas strictly when store.isDemoMode)

    private func desktopCanvasSurface(canvasSize: CGSize, screenAsTrackpad: Bool) -> some View {
        let liveURL = store.activeDesktopURL ?? remote.streamURL
        let pairedHost = URL(string: store.serverURLString)?.host ?? liveURL?.host
        return ZStack {
            Group {
                if store.isDemoMode {
                    DemoMacDesktopCanvas(remote: remote, keyDeck: keyDeck)
                } else if let url = liveURL {
                    VoxlDesktopWebView(
                        url: url,
                        bearerToken: store.serverToken,
                        pairedOriginHost: pairedHost,
                        remote: remote
                    )
                } else {
                    liveConnectingPlaceholder
                }
            }
            .scaleEffect(remote.zoomScale)
            .offset(remote.panOffset)

            // Pointer overlay when Screen-as-Trackpad or Direct Touch is active
            if remote.pointerMode == .directTouch {
                Color.clear
                    .contentShape(Rectangle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { value in
                                let norm = CGPoint(
                                    x: value.location.x / max(1, canvasSize.width),
                                    y: value.location.y / max(1, canvasSize.height)
                                )
                                remote.moveCursorDirect(normalizedPoint: norm, dragging: true)
                            }
                            .onEnded { value in
                                let norm = CGPoint(
                                    x: value.location.x / max(1, canvasSize.width),
                                    y: value.location.y / max(1, canvasSize.height)
                                )
                                remote.moveCursorDirect(normalizedPoint: norm, dragging: false)
                                remote.sendClick(rightClick: false)
                            }
                    )
            } else if screenAsTrackpad {
                MultiTouchTrackpadRepresentable(
                    onMove: { delta, velocity in
                        remote.moveCursorRelative(delta: delta, velocity: velocity, canvasSize: canvasSize)
                    },
                    onTap: { right in
                        remote.sendClick(rightClick: right)
                    },
                    onScroll: { dx, dy in
                        remote.sendScroll(dx: dx, dy: dy)
                    },
                    onDragLockEngage: {
                        remote.engageDragLock()
                    },
                    onThreeFingerSwipe: { dir in
                        remote.sendThreeFingerGesture(dir)
                    },
                    onTouchLocation: { _ in }
                )
            }
        }
        .simultaneousGesture(
            MagnificationGesture()
                .onChanged { scale in
                    remote.zoomScale = max(1.0, min(4.0, pinchStartScale * scale))
                }
                .onEnded { _ in
                    if remote.zoomScale < 1.05 { remote.resetZoom() }
                    pinchStartScale = remote.zoomScale
                }
        )
        .overlay {
            if remote.isDragLocked && screenAsTrackpad {
                RoundedRectangle(cornerRadius: 4)
                    .strokeBorder(MeniscusPalette.padDragLockOutline(scheme), lineWidth: 2)
                    .allowsHitTesting(false)
            }
        }
        .clipped()
    }

    private var liveConnectingPlaceholder: some View {
        ZStack {
            Color(hex: 0x0B0B0D)
            VStack(spacing: 12) {
                if let err = store.desktopLaunchError {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 26))
                        .foregroundStyle(Tone.blocked)
                    Text(err)
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(.white.opacity(0.88))
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 28)
                    HStack(spacing: 10) {
                        Button("Retry") {
                            store.launchDesktop(remote.desktop, readOnly: store.activeDesktopReadOnly)
                        }
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .frame(height: 36)
                        .background(Tone.keyPressedGlow, in: Capsule())

                        Button("Back", action: onExit)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.85))
                            .padding(.horizontal, 16)
                            .frame(height: 36)
                            .background(Color.white.opacity(0.12), in: Capsule())
                    }
                } else {
                    ProgressView()
                        .tint(.white)
                    Text("Starting live stream on \(remote.desktop.name)…")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(.white.opacity(0.82))
                }
            }
        }
    }
}

// MARK: - Floating Meniscus Agent Peek Overlay (Non-Disconnecting Stream Sheet)

public struct FloatingAgentPeekSheet: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.dismiss) private var dismiss

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    if !store.livePrompts.isEmpty {
                        ForEach(store.livePrompts) { item in
                            PeekQuestionCard(item: item, undoMs: store.state.undo) { key in
                                store.answer(item: item, key: key)
                            } onDismiss: {
                                store.dismiss(item: item.id)
                            }
                        }
                    }

                    ForEach(store.state.railAgents) { agent in
                        HStack(spacing: 12) {
                            AgentBead(status: agent.status, size: 10)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(agent.title.isEmpty ? agent.name : agent.title)
                                    .font(.system(size: 14, weight: .semibold))
                                Text("\(agent.spec) · \(agent.place)")
                                    .font(.system(size: 12))
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text(agent.status.capitalized)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Tone.of(agent.status))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(Tone.of(agent.status).opacity(0.14), in: Capsule())
                        }
                        .padding(12)
                        .meniscusContentCard(radius: 14)
                    }
                }
                .padding(16)
            }
            .navigationTitle("Live Agents")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Back to Mac") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
