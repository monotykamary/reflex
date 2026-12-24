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
    public var onOpenPeekAgent: () -> Void
    public var onExit: (() -> Void)?

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Namespace private var glassNS
    private let exitsFullscreen: Bool
    @State private var lastInteraction = Date()
    @State private var busy = false
    @State private var dimmed = false

    public init(
        remote: RemoteDesktopState,
        keyDeck: KeyDeckState,
        speech: KeyDeckSpeechEngine,
        agentStatus: String,
        blockedAgentCount: Int,
        isCompactWidth: Bool = false,
        onOpenSettings: @escaping () -> Void,
        onOpenPeekAgent: @escaping () -> Void,
        onExit: (() -> Void)? = nil,
        exitsFullscreen: Bool = false
    ) {
        self.remote = remote
        self.keyDeck = keyDeck
        self.speech = speech
        self.agentStatus = agentStatus
        self.blockedAgentCount = blockedAgentCount
        self.isCompactWidth = isCompactWidth
        self.onOpenSettings = onOpenSettings
        self.onOpenPeekAgent = onOpenPeekAgent
        self.onExit = onExit
        self.exitsFullscreen = exitsFullscreen
    }

    private var barHeight: CGFloat {
        44
    }

    public var body: some View {
        VStack(spacing: 3) {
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
                        .frame(width: 40, height: 4)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .meniscusGlassCapsule(interactive: true)
                }
                .buttonStyle(Pressable())
                .glassEffectID("hotbar-collapsed", in: glassNS)
                .accessibilityLabel("Expand desktop hotbar")
            } else {
                Capsule()
                    .fill(Color.white.opacity(0.65))
                    .frame(width: 38, height: 4)
                    .padding(.horizontal, 36)
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Collapse hotbar")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { remote.isHotbarCollapsed = true }

                GlassEffectContainer(spacing: 6) {
                    if isCompactWidth {
                        VStack(spacing: 6) {
                            HStack(spacing: 6) {
                                capsuleOneSystemDisplay
                                capsuleThreeInputReflex
                            }
                            capsuleTwoScrollableActions
                        }
                    } else {
                        HStack(spacing: MeniscusMetrics.capsuleGapDuo) {
                            capsuleOneSystemDisplay
                            capsuleTwoScrollableActions
                            capsuleThreeInputReflex
                        }
                    }
                }
            }
        }
        .simultaneousGesture(DragGesture(minimumDistance: 0)
            .onChanged { _ in lastInteraction = Date() }
            .onEnded { value in
                let delta = value.translation
                guard abs(delta.height) > max(18, abs(delta.width)) else { return }
                remote.isHotbarCollapsed = delta.height > 0
            })
        .task(id: lastInteraction) {
            dimmed = false
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { dimmed = true }
        }
        .task(id: remote.lastInput) {
            guard remote.lastInput.timeIntervalSinceNow > -1 else { return }
            busy = true
            try? await Task.sleep(for: .milliseconds(950))
            if !Task.isCancelled { busy = false }
        }
        .opacity(remote.isHotbarCollapsed ? (busy ? 0.18 : 1) : (dimmed ? 0.82 : 1))
        .animation(reduce ? nil : .easeOut(duration: 0.2), value: busy)
        .animation(reduce ? nil : .easeOut(duration: 0.25), value: dimmed)
        .animation(Motion.pick(Motion.spring, reduce: reduce), value: remote.isHotbarCollapsed)
    }

    // MARK: Capsule 1 — System, Display, Controls & Meniscus Agent Bead

    private var capsuleOneSystemDisplay: some View {
        HStack(spacing: 2) {
            if let onExit {
                hotbarIconButton(exitsFullscreen ? "arrow.down.right.and.arrow.up.left" : "chevron.left", label: exitsFullscreen ? "Exit fullscreen" : "Disconnect Remote Mac", action: onExit)
            }
            hotbarIconButton("gearshape", label: "Reflex Settings", action: onOpenSettings)

            hotbarIconButton("arrow.counterclockwise", label: "Reset zoom", action: remote.resetZoom)

            // Controls layout popover
            Menu {
                Section("Touch controls") {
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
                    .font(.system(size: 16, weight: .regular))
                    .foregroundStyle(Color.primary.opacity(0.92))
                    .frame(width: 38, height: barHeight)
            }
            .accessibilityLabel("Controls layout")

            // Slot 4: Compact, flat Meniscus Agent Bead inside Capsule 1 (no nested pill box)
            Button {
                MeniscusHaptics.shared.keyTap()
                onOpenPeekAgent()
            } label: {
                HStack(spacing: 4) {
                    AgentBead(status: blockedAgentCount > 0 ? "blocked" : agentStatus, size: 8.5)
                    if blockedAgentCount > 0 {
                        Text("\(blockedAgentCount)")
                            .font(.system(size: 11.5, weight: .semibold, design: .rounded))
                            .foregroundStyle(Tone.blocked)
                    }
                }
                .padding(.horizontal, 5)
                .frame(minWidth: 30, minHeight: barHeight, maxHeight: barHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(Pressable())
            .accessibilityLabel(blockedAgentCount > 0 ? "\(blockedAgentCount) agents need input" : "Reflex Agents status")
        }
        .padding(.horizontal, 5)
        .frame(height: barHeight)
        .meniscusGlassCapsule()
        .glassEffectID("hotbar-cap1", in: glassNS)
    }

    private var capsuleTwoScrollableActions: some View {
        HStack(spacing: 2) {
            hotbarIconButton("magnifyingglass", label: "Spotlight", action: remote.triggerSpotlight)
            hotbarIconButton(remote.reflexCameraLive ? "video.fill" : "video", label: "Camera passthrough",
                tint: remote.reflexCameraLive ? Tone.done : .primary, action: remote.toggleCamera)
            hotbarIconButton(remote.microphoneLive ? "mic.fill" : "mic", label: "Microphone passthrough",
                tint: remote.microphoneLive ? Tone.micLive : .primary) {
                if speech.isDictating { speech.cancelDictation() }
                remote.setMicrophone(!remote.microphoneLive)
            }
            .accessibilityValue(remote.microphoneLive ? "On" : "Off")
        }
        .padding(.horizontal, 4)
        .frame(height: barHeight)
        .meniscusGlassCapsule()
        .glassEffectID("hotbar-cap2", in: glassNS)
    }

    private var capsuleThreeInputReflex: some View {
        HStack(spacing: 2) {
            hotbarIconButton("waveform", label: "Voice typing") {
                remote.showKeyboard = true
                speech.startDictation()
            }
            // Keyboard Toggle
            Button {
                MeniscusHaptics.shared.keyTap()
                withAnimation(Motion.pick(Motion.enter, reduce: reduce)) {
                    remote.showKeyboard.toggle()
                }
            } label: {
                Image(systemName: "keyboard")
                    .font(.system(size: 16, weight: .regular))
                    .foregroundStyle(remote.showKeyboard ? MeniscusPalette.commitPrimaryInk(scheme) : Color.primary.opacity(0.92))
                    .frame(width: 30, height: 30)
                    .background(remote.showKeyboard ? MeniscusPalette.commitPrimaryBg(scheme) : .clear, in: Circle())
            }
            .buttonStyle(Pressable())
            .accessibilityLabel("Toggle Reflex KeyDeck")
        }
        .padding(.horizontal, 5)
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
                .font(.system(size: 16, weight: .regular))
                .foregroundStyle(tint.opacity(0.92))
                .frame(width: 38, height: barHeight)
                .contentShape(Rectangle())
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

                // 28x28pt Borderless Circular Battery (270° arc) + 5 Radial Link Quality Dots
                ZStack {
                    Circle()
                        .trim(from: 0.125, to: 0.875)
                        .stroke(Color.white.opacity(0.22), style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
                        .rotationEffect(.degrees(90))

                    Circle()
                        .trim(from: 0.125, to: 0.125 + 0.75 * max(0.05, min(1.0, batteryLevel)))
                        .stroke(batteryColor, style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
                        .rotationEffect(.degrees(90))

                    Image(systemName: remote.telemetry.isTailscale ? "antenna.radiowaves.left.and.right" : "wifi")
                        .font(.system(size: 9, weight: .medium))
                        .foregroundStyle(.white)
                        .offset(y: -1)

                    ForEach(0..<5, id: \.self) { i in
                        let angleDeg = 54.0 + Double(i) * 18.0
                        let rad = angleDeg * .pi / 180.0
                        let active = i < remote.telemetry.linkQualityDots
                        let dotColor: Color = active ? (remote.telemetry.linkQualityDots <= 2 ? Tone.blocked : Tone.done) : Color.white.opacity(0.25)
                        Circle()
                            .fill(dotColor)
                            .frame(width: 2.3, height: 2.3)
                            .offset(x: cos(rad) * 12.6, y: sin(rad) * 12.6)
                    }
                }
                .frame(width: 28, height: 28)
            }
            .background(Color.clear)
            .shadow(color: .black.opacity(0.45), radius: 3, y: 0.5)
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
                            Text("Use this device as Reflex Microphone for \(appName)?")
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
                    remote.setMicrophone(false)
                } label: {
                    HStack(spacing: 7) {
                        Circle().fill(Tone.micLive).frame(width: 8, height: 8)
                        Text("Microphone shared with Mac · Turn off")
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
