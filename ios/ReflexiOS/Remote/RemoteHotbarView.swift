import ReflexShared
import SwiftUI
import UIKit

// Floating 3-Capsule Liquid Glass Bottom Hotbar, Floating Zoom Scrubber Bar,
// Top-Right Minimal Status HUD, and Top Floating Notification Banners
// (docs/mobile-nimvo-ux-spec.md Section 4).

// MARK: - 3-Capsule Liquid Glass Bottom Hotbar

public struct RemoteHotbarView: View {
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var keyDeck: KeyDeckState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var agentStatus: String
    public var blockedAgentCount: Int
    public var isCompactWidth: Bool
    public var onOpenSettings: () -> Void
    public var onOpenAskOverlay: () -> Void
    public var onOpenPeekAgent: () -> Void

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Namespace private var glassNS

    public init(
        remote: RemoteDesktopState,
        keyDeck: KeyDeckState,
        speech: KeyDeckSpeechEngine,
        agentStatus: String,
        blockedAgentCount: Int,
        isCompactWidth: Bool = false,
        onOpenSettings: @escaping () -> Void,
        onOpenAskOverlay: @escaping () -> Void,
        onOpenPeekAgent: @escaping () -> Void
    ) {
        self.remote = remote
        self.keyDeck = keyDeck
        self.speech = speech
        self.agentStatus = agentStatus
        self.blockedAgentCount = blockedAgentCount
        self.isCompactWidth = isCompactWidth
        self.onOpenSettings = onOpenSettings
        self.onOpenAskOverlay = onOpenAskOverlay
        self.onOpenPeekAgent = onOpenPeekAgent
    }

    private var barHeight: CGFloat {
        isCompactWidth ? MeniscusMetrics.hotbarHeightCompact : MeniscusMetrics.hotbarHeightExpanded
    }

    public var body: some View {
        VStack(spacing: 5) {
            if remote.isHotbarCollapsed {
                // Collapsed state: single low-profile floating grabber pill (Section 4.1)
                Button {
                    MeniscusHaptics.shared.keyTap()
                    withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
                        remote.isHotbarCollapsed = false
                    }
                } label: {
                    Capsule()
                        .fill(Color.primary.opacity(0.45))
                        .frame(width: 44, height: 5)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .meniscusGlassCapsule(interactive: true)
                }
                .buttonStyle(Pressable())
                .glassEffectID("hotbar-collapsed", in: glassNS)
                .accessibilityLabel("Expand desktop hotbar")
            } else {
                // Slim collapse handle centered above Capsule 3
                HStack {
                    Spacer()
                    Button {
                        MeniscusHaptics.shared.keyTap()
                        withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
                            remote.isHotbarCollapsed = true
                        }
                    } label: {
                        Capsule()
                            .fill(Color.white.opacity(0.32))
                            .frame(width: 32, height: 4)
                            .padding(.horizontal, 20)
                            .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, 34)
                    .accessibilityLabel("Collapse hotbar")
                }

                // 3 Separated Floating Liquid Glass Capsules in iOS 26 GlassEffectContainer
                GlassEffectContainer(spacing: isCompactWidth ? MeniscusMetrics.capsuleGapPhone : MeniscusMetrics.capsuleGapDuo) {
                    HStack(spacing: isCompactWidth ? MeniscusMetrics.capsuleGapPhone : MeniscusMetrics.capsuleGapDuo) {
                        capsuleOneSystemDisplay
                        capsuleTwoScrollableActions
                        capsuleThreeInputReflex
                    }
                }
                .gesture(
                    DragGesture(minimumDistance: 16)
                        .onEnded { value in
                            if value.translation.height > 20 {
                                MeniscusHaptics.shared.keyTap()
                                withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
                                    remote.isHotbarCollapsed = true
                                }
                            }
                        }
                )
            }
        }
        .animation(Motion.pick(Motion.spring, reduce: reduce), value: remote.isHotbarCollapsed)
    }

    // MARK: Capsule 1 — System, Display, Controls & Meniscus Agent Bead

    private var capsuleOneSystemDisplay: some View {
        HStack(spacing: 2) {
            hotbarIconButton("gearshape", label: "Reflex Settings", action: onOpenSettings)

            // Display / Virtual Display Solo Switcher (lit blue when solo virtual display active)
            Menu {
                Section("Display") {
                    ForEach(VirtualDisplayPreset.allCases) { preset in
                        Button {
                            remote.selectedPreset = preset
                            remote.showToast("Virtual Display: \(preset.title) (\(preset.rawValue))")
                        } label: {
                            Label(
                                "\(preset.title) (\(preset.rawValue))",
                                systemImage: remote.selectedPreset == preset ? "checkmark" : "display"
                            )
                        }
                    }
                }
                Section {
                    Toggle("Match device shape", isOn: $remote.matchDeviceShape)
                    Button {
                        remote.soloVirtualDisplay.toggle()
                        remote.showToast(remote.soloVirtualDisplay ? "Solo Virtual Display (Mac screens darkened)" : "All Mac screens restored")
                    } label: {
                        Label(
                            remote.soloVirtualDisplay ? "Bring back Mac screens" : "Use only Virtual Display",
                            systemImage: remote.soloVirtualDisplay ? "display.2" : "display"
                        )
                    }
                }
            } label: {
                Image(systemName: remote.soloVirtualDisplay ? "display" : "display.2")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(remote.soloVirtualDisplay ? Tone.working : Color.primary.opacity(0.9))
                    .frame(width: 38, height: barHeight - 6)
            }
            .accessibilityLabel("Displays and virtual display presets")

            // Controls layout popover
            Menu {
                Section("Pointer Mode") {
                    ForEach(PointerMode.allCases) { m in
                        Button {
                            remote.pointerMode = m
                            remote.showToast(m.rawValue)
                        } label: {
                            Label(m.rawValue, systemImage: remote.pointerMode == m ? "checkmark" : "hand.point.up.left")
                        }
                    }
                }
                Section("Keyboard Layout") {
                    Toggle("Overlay controls", isOn: $remote.overlayControls)
                    Toggle("Left-handed controls", isOn: $remote.leftHandedControls)
                }
            } label: {
                Image(systemName: "rectangle.split.2x1")
                    .font(.system(size: 15.5, weight: .medium))
                    .foregroundStyle(Color.primary.opacity(0.9))
                    .frame(width: 38, height: barHeight - 6)
            }
            .accessibilityLabel("Controls layout")

            // Slot 4: Meniscus Agent Bead / Active Input Mode indicator
            Button {
                MeniscusHaptics.shared.keyTap()
                onOpenPeekAgent()
            } label: {
                ZStack {
                    if blockedAgentCount > 0 {
                        HStack(spacing: 4) {
                            AgentBead(status: "blocked", size: 8)
                            Text("\(blockedAgentCount)")
                                .font(.system(size: 11.5, weight: .bold, design: .rounded))
                                .foregroundStyle(Tone.blocked)
                        }
                        .padding(.horizontal, 8)
                        .frame(height: 28)
                        .background(Tone.blocked.opacity(0.18), in: Capsule())
                    } else {
                        ZStack {
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .fill(Tone.working.opacity(0.22))
                                .frame(width: 30, height: 28)
                            AgentBead(status: agentStatus, size: 9)
                        }
                    }
                }
                .frame(minWidth: 36, height: barHeight - 6)
            }
            .buttonStyle(Pressable())
            .accessibilityLabel(blockedAgentCount > 0 ? "\(blockedAgentCount) agents need input" : "Reflex Agents status")
        }
        .padding(.horizontal, 6)
        .frame(height: barHeight)
        .meniscusGlassCapsule()
        .glassEffectID("hotbar-cap1", in: glassNS)
    }

    // MARK: Capsule 2 — Scrollable App-Context & Mac Utility Strip

    private var capsuleTwoScrollableActions: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                // Frontmost Mac App badge
                Button {
                    MeniscusHaptics.shared.keyTap()
                    keyDeck.showShortcutDrawer.toggle()
                } label: {
                    HStack(spacing: 4) {
                        Text(keyDeck.frontmostApp.badgeText)
                            .font(.system(size: 11, weight: .bold, design: .monospaced))
                            .foregroundStyle(Color(hex: keyDeck.frontmostApp.accentHex))
                            .frame(width: 24, height: 24)
                            .background(Color(hex: keyDeck.frontmostApp.accentHex).opacity(0.22), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                    }
                }
                .buttonStyle(Pressable())

                // Mac Audio
                hotbarIconButton(
                    remote.macAudioEnabled ? "speaker.wave.2.fill" : "speaker.slash.fill",
                    label: "Mac Audio",
                    tint: remote.macAudioEnabled ? .primary : .secondary
                ) {
                    remote.macAudioEnabled.toggle()
                    remote.showToast(remote.macAudioEnabled ? "Mac Audio On" : "Mac Audio Muted")
                }

                // Send to Mac
                Menu {
                    Button { remote.showToast("Camera capture sent to ~/Downloads/Reflex/") } label: {
                        Label("Camera (Direct)", systemImage: "camera")
                    }
                    Button { remote.showToast("Photo sent to Mac & pasted") } label: {
                        Label("Photos & Videos", systemImage: "photo.on.rectangle")
                    }
                    Button { remote.showToast("File sent to ~/Downloads/Reflex/") } label: {
                        Label("Files", systemImage: "folder")
                    }
                } label: {
                    Image(systemName: "paperclip")
                        .font(.system(size: 15.5, weight: .medium))
                        .foregroundStyle(Color.primary.opacity(0.9))
                        .frame(width: 36, height: barHeight - 6)
                }

                // Sleep / Wake Mac
                hotbarIconButton(
                    remote.macSleeping ? "sun.max.fill" : "moon.fill",
                    label: remote.macSleeping ? "Wake Mac" : "Sleep Mac",
                    tint: remote.macSleeping ? Tone.blocked : .primary
                ) {
                    remote.macSleeping.toggle()
                    remote.showToast(remote.macSleeping ? "Mac Sleeping" : "Waking Mac…")
                }

                // Direct Touch mode (lights solid blue when engaged)
                let directOn = remote.pointerMode == .directTouch
                Button {
                    MeniscusHaptics.shared.modifierToggle()
                    remote.pointerMode = directOn ? .screenAsTrackpad : .directTouch
                    remote.showToast(remote.pointerMode.rawValue)
                } label: {
                    Image(systemName: "hand.point.up.left.fill")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(directOn ? .white : Color.primary.opacity(0.9))
                        .frame(width: 34, height: 32)
                        .background(directOn ? Tone.keyPressedGlow : .clear, in: Circle())
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Direct Touch mode")

                // Return, Delete, Esc
                hotbarIconButton("return", label: "Return") {
                    keyDeck.emitKey(key: "Enter", code: "Enter", mode: .desktop, handler: remote.handleKeyDeckOutput)
                }
                hotbarIconButton("delete.left", label: "Delete") {
                    keyDeck.emitKey(key: "Backspace", code: "Backspace", mode: .desktop, handler: remote.handleKeyDeckOutput)
                }
                Button {
                    MeniscusHaptics.shared.keyTap()
                    keyDeck.emitKey(key: "Escape", code: "Escape", mode: .desktop, handler: remote.handleKeyDeckOutput)
                } label: {
                    Text("esc")
                        .font(.system(size: 12, weight: .semibold, design: .rounded))
                        .foregroundStyle(Color.primary.opacity(0.9))
                        .padding(.horizontal, 7)
                        .frame(height: 30)
                        .background(Color.primary.opacity(0.08), in: Capsule())
                }
                .buttonStyle(Pressable())
                .contextMenu {
                    Button { keyDeck.showShortcutBuilder = true } label: {
                        Label("New Shortcut…", systemImage: "plus")
                    }
                }

                // Mission Control & Spotlight
                hotbarIconButton("rectangle.3.group", label: "Mission Control") {
                    remote.triggerMissionControl()
                }
                hotbarIconButton("magnifyingglass", label: "Spotlight") {
                    remote.triggerSpotlight()
                }

                // Arrange Window
                Menu {
                    Button("Left Half") { remote.showToast("Window → Left Half") }
                    Button("Right Half") { remote.showToast("Window → Right Half") }
                    Button("Maximize") { remote.showToast("Window Maximized") }
                    Button("Send to Next Display") { remote.showToast("Moved to Studio Display · Show") }
                } label: {
                    Image(systemName: "uiwindow.split.2x1")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Color.primary.opacity(0.9))
                        .frame(width: 36, height: barHeight - 6)
                }

                // Reflex Camera Passthrough (green glow when live)
                Button {
                    MeniscusHaptics.shared.modifierToggle()
                    remote.reflexCameraLive.toggle()
                    remote.showToast(remote.reflexCameraLive ? "Reflex Camera Live" : "Reflex Camera Off")
                } label: {
                    Image(systemName: remote.reflexCameraLive ? "video.fill" : "video")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(remote.reflexCameraLive ? Tone.done : Color.primary.opacity(0.9))
                        .frame(width: 34, height: 32)
                        .background(remote.reflexCameraLive ? Tone.done.opacity(0.20) : .clear, in: Circle())
                }
                .buttonStyle(Pressable())
                .contextMenu {
                    Button {
                        remote.frontCameraLens.toggle()
                        remote.showToast(remote.frontCameraLens ? "Front Camera" : "Rear Camera")
                    } label: {
                        Label("Flip Camera Lens", systemImage: "arrow.triangle.2.circlepath.camera")
                    }
                }
                .accessibilityLabel("Reflex Camera")

                // Paste from Phone
                hotbarIconButton("doc.on.clipboard", label: "Paste from Phone") {
                    if let text = UIPasteboard.general.string, !text.isEmpty {
                        remote.handleKeyDeckOutput(.commitDictationText(text, pressReturn: false))
                        remote.showToast("Pasted to Mac")
                    } else {
                        remote.showToast("Clipboard empty")
                    }
                }

                // User custom shortcuts
                ForEach(keyDeck.userShortcuts) { sc in
                    Button {
                        keyDeck.runShortcut(sc, mode: .desktop, handler: remote.handleKeyDeckOutput)
                    } label: {
                        Text(sc.displayLabel)
                            .font(Type.shortcutChip)
                            .foregroundStyle(Color.primary.opacity(0.92))
                            .padding(.horizontal, 9)
                            .frame(height: 28)
                            .background(Color.primary.opacity(0.09), in: Capsule())
                    }
                    .buttonStyle(Pressable())
                }
            }
            .padding(.horizontal, 12)
        }
        .frame(maxWidth: 420, minHeight: barHeight, maxHeight: barHeight)
        .mask(
            HStack(spacing: 0) {
                LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing).frame(width: 14)
                Rectangle().fill(.black)
                LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 14)
            }
        )
        .meniscusGlassCapsule()
        .glassEffectID("hotbar-cap2", in: glassNS)
    }

    // MARK: Capsule 3 — Reflex Ask Switcher, Mic & Keyboard

    private var capsuleThreeInputReflex: some View {
        let macMicLive = speech.macMicState.isLive
        return HStack(spacing: 3) {
            // Reflex Ask / Agent Switcher
            Button {
                MeniscusHaptics.shared.keyTap()
                onOpenAskOverlay()
            } label: {
                Image(systemName: "sparkles")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Tone.route)
                    .frame(width: 36, height: barHeight - 6)
            }
            .buttonStyle(Pressable())
            .accessibilityLabel("Reflex Ask and Agent Switcher")

            // Mic (Blue/White for Dictation, Solid Orange #FF8A2B for Live Mac Mic)
            Button {
                if macMicLive {
                    speech.toggleMacMic()
                } else if speech.isDictating {
                    let t = speech.commitDictation()
                    if !t.isEmpty { remote.handleKeyDeckOutput(.commitDictationText(t, pressReturn: false)) }
                } else {
                    speech.startDictation()
                }
            } label: {
                Image(systemName: macMicLive || speech.isDictating ? "mic.fill" : "mic")
                    .font(.system(size: 15.5, weight: .semibold))
                    .foregroundStyle(
                        macMicLive ? Color.white : (speech.isDictating ? Color.white : Color.primary.opacity(0.92))
                    )
                    .frame(width: 34, height: 34)
                    .background {
                        if macMicLive {
                            Circle().fill(MeniscusPalette.micLiveAccent(scheme))
                                .shadow(color: Tone.micLive.opacity(0.65), radius: 8)
                        } else if speech.isDictating {
                            Circle().fill(Tone.working)
                        }
                    }
            }
            .buttonStyle(Pressable())
            .contextMenu {
                Button { speech.showDictationHistory = true } label: {
                    Label("Dictation History", systemImage: "clock.arrow.circlepath")
                }
                Button { speech.toggleMacMic() } label: {
                    Label(macMicLive ? "Stop Reflex Microphone" : "Use as Mac Mic", systemImage: "waveform.badge.mic")
                }
                Button { speech.triggerMacListeningPrompt(appName: "Zoom") } label: {
                    Label("Simulate 'Mac is Listening'", systemImage: "bell.badge")
                }
                Button { speech.startDictation() } label: {
                    Label("Start On-Device Dictation", systemImage: "mic")
                }
            }
            .accessibilityLabel(macMicLive ? "Reflex Microphone active" : "Dictation microphone")

            // Keyboard Toggle
            Button {
                MeniscusHaptics.shared.keyTap()
                withAnimation(Motion.pick(Motion.enter, reduce: reduce)) {
                    remote.showKeyboard.toggle()
                }
            } label: {
                Image(systemName: "keyboard")
                    .font(.system(size: 15.5, weight: .medium))
                    .foregroundStyle(remote.showKeyboard ? MeniscusPalette.commitPrimaryInk(scheme) : Color.primary.opacity(0.92))
                    .frame(width: 34, height: 34)
                    .background(remote.showKeyboard ? MeniscusPalette.commitPrimaryBg(scheme) : .clear, in: Circle())
            }
            .buttonStyle(Pressable())
            .accessibilityLabel("Toggle Reflex KeyDeck")
        }
        .padding(.horizontal, 6)
        .frame(height: barHeight)
        .meniscusGlassCapsule()
        .glassEffectID("hotbar-cap3", in: glassNS)
    }

    private func hotbarIconButton(
        _ symbol: String,
        label: String,
        tint: Color = .primary,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            MeniscusHaptics.shared.keyTap()
            action()
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 15.5, weight: .medium))
                .foregroundStyle(tint.opacity(0.9))
                .frame(width: 36, height: barHeight - 6)
                .contentShape(Circle())
        }
        .buttonStyle(Pressable())
        .accessibilityLabel(label)
    }
}

// MARK: - Floating Zoom Scrubber Bar (Section 4.2)

public struct FloatingZoomScrubberBar: View {
    @Binding public var zoomScale: CGFloat
    public var onResetFit: () -> Void

    @State private var lastHapticStep: Int = 10

    public init(zoomScale: Binding<CGFloat>, onResetFit: @escaping () -> Void) {
        self._zoomScale = zoomScale
        self.onResetFit = onResetFit
    }

    public var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 10) {
                Text(String(format: "%.1f×", zoomScale))
                    .font(.system(size: 12.5, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(.primary)
                    .frame(width: 38, alignment: .leading)

                // Precision camera-style vertical tick ruler (1.0x – 4.0x)
                GeometryReader { geo in
                    let tickCount = 31
                    let progress = max(0, min(1, (zoomScale - 1.0) / 3.0))
                    ZStack(alignment: .leading) {
                        HStack(spacing: 0) {
                            ForEach(0..<tickCount, id: \.self) { i in
                                let major = i % 5 == 0
                                Rectangle()
                                    .fill(Color.primary.opacity(major ? 0.62 : 0.25))
                                    .frame(width: major ? 1.5 : 1, height: major ? 14 : 8)
                                if i < tickCount - 1 { Spacer(minLength: 0) }
                            }
                        }
                        // Active indicator needle
                        Capsule()
                            .fill(Tone.working)
                            .frame(width: 3.5, height: 18)
                            .offset(x: max(0, min(geo.size.width - 3.5, progress * (geo.size.width - 3.5))))
                    }
                    .frame(maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { value in
                                let frac = max(0, min(1, value.location.x / max(1, geo.size.width)))
                                let raw = 1.0 + frac * 3.0
                                // Soft magnetic detents at 1.0, 1.5, 2.0, 3.0, 4.0
                                let detents: [CGFloat] = [1.0, 1.5, 2.0, 3.0, 4.0]
                                let snapped = detents.first(where: { abs($0 - raw) < 0.05 }) ?? raw
                                zoomScale = snapped
                                let step = Int((snapped * 10).rounded())
                                if step != lastHapticStep {
                                    lastHapticStep = step
                                    MeniscusHaptics.shared.zoomTick(major: step % 5 == 0)
                                }
                            }
                    )
                }
                .frame(width: 152, height: 24)

                Button(action: onResetFit) {
                    Text("100% Fit")
                        .font(Type.hudPill)
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(Color.primary.opacity(0.12), in: Capsule())
                }
                .buttonStyle(Pressable())
            }
            .padding(.horizontal, 12)
            .frame(height: 40)
            .meniscusGlassCapsule()

            Button(action: onResetFit) {
                Image(systemName: "arrow.down.right.and.arrow.up.left")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.primary)
                    .frame(width: 40, height: 40)
                    .meniscusGlass(Circle(), interactive: true)
            }
            .buttonStyle(Pressable())
            .accessibilityLabel("Fit display to viewport")
        }
    }
}

/// Slim 4x44pt vertical edge magnifier pill parked on the right edge of the desktop canvas.
public struct EdgeMagnifierPill: View {
    @Binding public var zoomScale: CGFloat
    public var onReset: () -> Void
    @State private var startScale: CGFloat = 1.0

    public init(zoomScale: Binding<CGFloat>, onReset: @escaping () -> Void) {
        self._zoomScale = zoomScale
        self.onReset = onReset
    }

    public var body: some View {
        Capsule()
            .fill(Color.white.opacity(0.36))
            .frame(width: 4, height: 44)
            .padding(.horizontal, 10)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 2)
                    .onChanged { value in
                        let next = max(1.0, min(4.0, startScale - value.translation.height / 140))
                        zoomScale = next
                    }
                    .onEnded { _ in
                        startScale = zoomScale
                    }
            )
            .onTapGesture(count: 2) {
                startScale = 1.0
                onReset()
            }
            .onChange(of: zoomScale) { _, newValue in
                if abs(newValue - 1.0) < 0.01 { startScale = 1.0 }
            }
            .accessibilityLabel("Zoom magnifier")
    }
}

// MARK: - Top-Right Minimal Status HUD (Section 4.3)

public struct TopRightStatusHUD: View {
    @ObservedObject public var remote: RemoteDesktopState
    @State private var batteryLevel: Double = 0.86
    @State private var isCharging: Bool = false

    public init(remote: RemoteDesktopState) {
        self.remote = remote
    }

    private var batteryColor: Color {
        if isCharging { return Tone.done }
        if batteryLevel < 0.20 { return Tone.blocked }
        return Color.white.opacity(0.90)
    }

    public var body: some View {
        Button {
            MeniscusHaptics.shared.keyTap()
            remote.showStatsPopover.toggle()
        } label: {
            VStack(spacing: 2) {
                Image(systemName: remote.telemetry.isTailscale ? "bolt.fill" : "lock.fill")
                    .font(.system(size: 8.5, weight: .bold))
                    .foregroundStyle(.white.opacity(0.88))

                TimelineView(.periodic(from: .now, by: 30)) { ctx in
                    Text(ctx.date, format: .dateTime.hour(.defaultDigits(amPM: .omitted)).minute())
                        .font(Type.hudClock)
                        .monospacedDigit()
                        .foregroundStyle(.white)
                }

                // 30x30pt Circular Battery (270° arc) + 5 Radial Link Quality Dots
                ZStack {
                    // Track ring
                    Circle()
                        .trim(from: 0.125, to: 0.875)
                        .stroke(Color.white.opacity(0.22), style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
                        .rotationEffect(.degrees(90))

                    // Battery level arc
                    Circle()
                        .trim(from: 0.125, to: 0.125 + 0.75 * max(0.05, min(1.0, batteryLevel)))
                        .stroke(batteryColor, style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
                        .rotationEffect(.degrees(90))

                    // Center route icon
                    Image(systemName: remote.telemetry.isTailscale ? "antenna.radiowaves.left.and.right" : "wifi")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .offset(y: -1)

                    // 5 radial link quality dots inside bottom 90° gap
                    ForEach(0..<5, id: \.self) { i in
                        let angleDeg = 54.0 + Double(i) * 18.0
                        let rad = angleDeg * .pi / 180.0
                        let active = i < remote.telemetry.linkQualityDots
                        let dotColor: Color = active ? (remote.telemetry.linkQualityDots <= 2 ? Tone.blocked : Tone.done) : Color.white.opacity(0.25)
                        Circle()
                            .fill(dotColor)
                            .frame(width: 2.6, height: 2.6)
                            .offset(x: cos(rad) * 13.5, y: sin(rad) * 13.5)
                    }
                }
                .frame(width: 30, height: 30)
            }
            .shadow(color: .black.opacity(0.55), radius: 4, y: 1)
        }
        .buttonStyle(.plain)
        .onAppear {
            UIDevice.current.isBatteryMonitoringEnabled = true
            let lvl = UIDevice.current.batteryLevel
            if lvl >= 0 { batteryLevel = Double(lvl) }
            let st = UIDevice.current.batteryState
            isCharging = (st == .charging || st == .full)
        }
        .popover(isPresented: $remote.showStatsPopover) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    AgentBead(status: "done", size: 8)
                    Text(remote.desktop.name)
                        .font(.system(size: 14, weight: .semibold))
                    Spacer()
                    Text(remote.telemetry.routeLabel)
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(Tone.remote)
                }
                Divider()
                HStack(spacing: 14) {
                    statCell("FPS", "\(remote.telemetry.fps)")
                    statCell("Bitrate", String(format: "%.1f Mb/s", remote.telemetry.mbps))
                    statCell("RTT", "\(remote.telemetry.rttMs) ms")
                    statCell("Decode", String(format: "%.1f ms", remote.telemetry.decodeMs))
                }
            }
            .padding(14)
            .frame(width: 268)
            .presentationCompactAdaptation(.popover)
        }
        .accessibilityLabel("Connection status and battery")
    }

    private func statCell(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.system(size: 10, weight: .medium)).foregroundStyle(.secondary)
            Text(value).font(.system(size: 12, weight: .semibold, design: .monospaced))
        }
    }
}

// MARK: - Top Floating Notification Banners & Biometric Unlock Card (Section 4.3)

public struct RemoteTopBannerOverlay: View {
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    @Environment(\.accessibilityReduceMotion) private var reduce

    public init(remote: RemoteDesktopState, speech: KeyDeckSpeechEngine) {
        self.remote = remote
        self.speech = speech
    }

    public var body: some View {
        VStack(spacing: 8) {
            if remote.isDragLocked {
                // Drag-Lock Pill: [ 🔒 Tap to let go ]
                Button {
                    remote.releaseDragLock()
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "lock.fill")
                            .font(.system(size: 11.5, weight: .bold))
                            .foregroundStyle(Tone.working)
                        Text("Tap to let go")
                            .font(Type.hudPill)
                            .foregroundStyle(.white)
                    }
                    .padding(.horizontal, 14)
                    .frame(height: 34)
                    .meniscusGlassCapsule(tint: Tone.working.opacity(0.32), interactive: true)
                }
                .buttonStyle(Pressable())
                .transition(.surface(reduce: reduce))
            } else if case .asking(let appName) = speech.macMicState {
                // Your Mac is Listening Approval Banner
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Image(systemName: "waveform.badge.mic")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Tone.micLive)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Your Mac is listening")
                                .font(.system(size: 13.5, weight: .semibold))
                            Text("Use this phone as Reflex Microphone for \(appName)?")
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button { speech.dismissMacMicBanner() } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundStyle(.secondary)
                                .frame(width: 24, height: 24)
                        }
                    }
                    HStack(spacing: 8) {
                        Button {
                            speech.approveMacMic(always: false)
                        } label: {
                            Text("Use phone mic")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .frame(height: 32)
                                .background(Tone.micLive, in: Capsule())
                        }
                        .buttonStyle(Pressable())

                        Button {
                            speech.approveMacMic(always: true)
                        } label: {
                            Text("Always")
                                .font(.system(size: 12.5, weight: .semibold))
                                .padding(.horizontal, 12)
                                .frame(height: 32)
                                .background(Color.primary.opacity(0.10), in: Capsule())
                        }
                        .buttonStyle(Pressable())
                    }
                }
                .padding(12)
                .frame(maxWidth: 330)
                .meniscusGlass(RoundedRectangle(cornerRadius: 20, style: .continuous), tint: Tone.working.opacity(0.18))
                .transition(.surface(reduce: reduce))
            } else if case .live = speech.macMicState {
                // Active Orange Mac Mic Slim Pill
                Button {
                    speech.toggleMacMic()
                } label: {
                    HStack(spacing: 7) {
                        Circle().fill(Tone.micLive).frame(width: 8, height: 8)
                        Text("Your Mac hears this phone · Turn off")
                            .font(Type.hudPill)
                            .foregroundStyle(.white)
                    }
                    .padding(.horizontal, 14)
                    .frame(height: 32)
                    .meniscusGlassCapsule(tint: Tone.micLive.opacity(0.28), interactive: true)
                }
                .buttonStyle(Pressable())
                .transition(.surface(reduce: reduce))
            } else if let toast = remote.toastMessage {
                Text(toast)
                    .font(Type.hudPill)
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 14)
                    .frame(height: 32)
                    .meniscusGlassCapsule()
                    .transition(.surface(reduce: reduce))
            }
        }
        .animation(Motion.pick(Motion.enter, reduce: reduce), value: remote.isDragLocked)
        .animation(Motion.pick(Motion.enter, reduce: reduce), value: speech.macMicState)
        .animation(Motion.pick(Motion.enter, reduce: reduce), value: remote.toastMessage)
    }
}

public struct BiometricUnlockCard: View {
    @ObservedObject public var remote: RemoteDesktopState
    public var onTypePassword: () -> Void
    @State private var unlocking = false

    public init(remote: RemoteDesktopState, onTypePassword: @escaping () -> Void) {
        self.remote = remote
        self.onTypePassword = onTypePassword
    }

    public var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "lock.shield.fill")
                .font(.system(size: 28, weight: .semibold))
                .foregroundStyle(Tone.working)

            Text("Unlock your Mac")
                .font(.system(size: 18, weight: .semibold))

            HStack(spacing: 6) {
                Image(systemName: "desktopcomputer")
                Text("\(remote.desktop.name) · Locked · \(remote.telemetry.routeLabel)")
            }
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(Color.primary.opacity(0.08), in: Capsule())

            Button {
                unlocking = true
                remote.authenticateBiometricUnlock { _ in
                    unlocking = false
                }
            } label: {
                HStack(spacing: 8) {
                    if unlocking {
                        ProgressView().tint(.white)
                    } else {
                        Image(systemName: "faceid")
                    }
                    Text("Continue with Face ID")
                        .font(.system(size: 15, weight: .semibold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 46)
                .background(Tone.keyPressedGlow, in: Capsule())
            }
            .buttonStyle(Pressable())
            .disabled(unlocking)

            Button("Type password", action: onTypePassword)
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(.secondary)
        }
        .padding(22)
        .frame(maxWidth: 320)
        .meniscusGlass(RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}
