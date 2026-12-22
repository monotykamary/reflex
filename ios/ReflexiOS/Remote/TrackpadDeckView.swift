import ReflexShared
import SwiftUI
import UIKit

// Precision Multi-Touch Trackpad Deck, 350ms Long-Press Drag Lock,
// Translucent Blue 44pt Finger Halo, 3-Finger Mission Control/Spaces (suppressing iOS undo bar),
// and Folded Cover Machined Right-Edge Scroll Wheel (docs/mobile-nimvo-ux-spec.md Sections 5 & 6.1).

public struct TrackpadDeckView: View {
    @ObservedObject public var remote: RemoteDesktopState
    @ObservedObject public var speech: KeyDeckSpeechEngine
    public var posture: DevicePosture
    public var canvasSize: CGSize
    public var onShowKeyboard: () -> Void
    public var onOpenSettings: () -> Void
    public var onOpenPeekAgent: () -> Void
    public var blockedAgentCount: Int

    @Environment(\.colorScheme) private var scheme
    @State private var touchPoint: CGPoint? = nil
    @State private var scrollWheelActive = false

    public init(
        remote: RemoteDesktopState,
        speech: KeyDeckSpeechEngine,
        posture: DevicePosture,
        canvasSize: CGSize,
        blockedAgentCount: Int = 0,
        onShowKeyboard: @escaping () -> Void,
        onOpenSettings: @escaping () -> Void,
        onOpenPeekAgent: @escaping () -> Void
    ) {
        self.remote = remote
        self.speech = speech
        self.posture = posture
        self.canvasSize = canvasSize
        self.blockedAgentCount = blockedAgentCount
        self.onShowKeyboard = onShowKeyboard
        self.onOpenSettings = onOpenSettings
        self.onOpenPeekAgent = onOpenPeekAgent
    }

    public var body: some View {
        VStack(spacing: 8) {
            if posture == .foldedCover {
                foldedCoverDeck
            } else if posture == .clamshell {
                clamshellTrackpadDeck
            } else {
                portraitTrackpadDeck
            }
        }
    }

    // MARK: - 1. Folded Cover Deck (Trackpad 85% + Machined Right-Edge Scroll Wheel 15% + 3-Part Dock)

    private var foldedCoverDeck: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                trackpadSurface(hint: "Tap to click · Hold to drag")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                // Machined Right-Edge Vertical Scroll Wheel (34pt wide, engraved ticks + ↕ cue)
                MachinedScrollWheelView(active: $scrollWheelActive) { dy in
                    remote.sendScroll(dx: 0, dy: dy)
                }
                .frame(width: 34)
            }
            .padding(6)
            .meniscusKeywell(radius: 16)
            .padding(.horizontal, 8)

            // 3-part bottom dock: true ZStack centering keeps the 44pt Mic dead-center over the home indicator
            ZStack {
                HStack(spacing: 8) {
                    HStack(spacing: 4) {
                        dockCircle("keyboard", action: onShowKeyboard)
                        dockCircle("gearshape", action: onOpenSettings)
                        Button(action: onOpenPeekAgent) {
                            AgentBead(status: blockedAgentCount > 0 ? "blocked" : "working", size: 9)
                                .frame(width: 32, height: 32)
                        }
                    }
                    .padding(.horizontal, 6)
                    .frame(height: 42)
                    .meniscusGlassCapsule()

                    Spacer()

                    HStack(spacing: 4) {
                        dockCircle("return") {
                            remote.handleKeyDeckOutput(.desktopKey(type: "keydown", key: "Enter", code: "Enter", mods: DesktopKeyModifiers()))
                        }
                        dockCircle("command") {
                            remote.triggerSpotlight()
                        }
                    }
                    .padding(.horizontal, 6)
                    .frame(height: 42)
                    .meniscusGlassCapsule()
                }

                // Big 44pt Blue Circular Mic CTA — geometrically dead-center
                Button {
                    if speech.isDictating {
                        let t = speech.commitDictation()
                        if !t.isEmpty { remote.handleKeyDeckOutput(.commitDictationText(t, pressReturn: false)) }
                    } else {
                        speech.startDictation()
                    }
                } label: {
                    Image(systemName: speech.macMicState.isLive ? "mic.fill" : "mic.fill")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 44, height: 44)
                        .background(
                            (speech.macMicState.isLive ? Tone.micLive : Tone.keyPressedGlow),
                            in: Circle()
                        )
                        .shadow(color: (speech.macMicState.isLive ? Tone.micLive : Tone.keyPressedGlow).opacity(0.55), radius: 10)
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Dictate to Mac")
            }
            .padding(.horizontal, 10)
            .padding(.bottom, 6)
        }
        .padding(.top, 8)
        .meniscusDeckShell(topRadius: 22)
    }

    // MARK: - 2. Clamshell Full-Width Trackpad Deck

    private var clamshellTrackpadDeck: some View {
        VStack(spacing: 8) {
            trackpadSurface(hint: "↖ Trackpad · Tap to click · Hold 350ms to drag")
                .padding(6)
                .meniscusKeywell(radius: 16)
                .padding(.horizontal, 10)
                .padding(.top, 8)

            ZStack {
                HStack {
                    HStack(spacing: 6) {
                        dockCircle("keyboard", action: onShowKeyboard)
                        dockCircle("terminal", action: onOpenPeekAgent)
                        dockCircle("sparkles", action: onOpenSettings)
                    }
                    .padding(.horizontal, 8)
                    .frame(height: 40)
                    .meniscusGlassCapsule()

                    Spacer()

                    HStack(spacing: 6) {
                        Button("return") {
                            remote.handleKeyDeckOutput(.desktopKey(type: "keydown", key: "Enter", code: "Enter", mods: DesktopKeyModifiers()))
                        }
                        .font(Type.keyWordClamshell)
                        .padding(.horizontal, 10)
                        .frame(height: 30)
                        .background(Color.primary.opacity(0.08), in: Capsule())

                        dockCircle("command") { remote.triggerSpotlight() }
                    }
                    .padding(.horizontal, 8)
                    .frame(height: 40)
                    .meniscusGlassCapsule()
                }

                // Geometrically dead-center circular Mic button over home indicator
                Button {
                    if speech.isDictating {
                        let t = speech.commitDictation()
                        if !t.isEmpty { remote.handleKeyDeckOutput(.commitDictationText(t, pressReturn: false)) }
                    } else {
                        speech.startDictation()
                    }
                } label: {
                    Image(systemName: "mic.fill")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 42, height: 42)
                        .background(speech.macMicState.isLive ? Tone.micLive : Tone.keyPressedGlow, in: Circle())
                        .shadow(color: Tone.keyPressedGlow.opacity(0.45), radius: 8)
                }
                .buttonStyle(Pressable())
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
        }
        .meniscusDeckShell(topRadius: 22)
    }

    // MARK: - 3. Portrait Phone Trackpad Deck (Corner Floating [⌨️] & [🎙️] Glass Circles)

    private var portraitTrackpadDeck: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 6) {
                MeniscusGrabber()
                    .padding(.top, 7)

                trackpadSurface(hint: "Trackpad · Tap click · 2-finger scroll · Hold to drag")
                    .padding(6)
                    .meniscusKeywell(radius: 15)
                    .padding(.horizontal, 8)
                    .padding(.bottom, 8)
            }
            .meniscusDeckShell(topRadius: 24)

            // Bottom corner thumb buttons (swappable for left-handed controls, Section 6.1)
            HStack {
                if remote.leftHandedControls {
                    portraitMicCornerButton
                    Spacer()
                    portraitKeyboardCornerButton
                } else {
                    portraitKeyboardCornerButton
                    Spacer()
                    portraitMicCornerButton
                }
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 16)
        }
    }

    private var portraitKeyboardCornerButton: some View {
        Button {
            MeniscusHaptics.shared.keyTap()
            onShowKeyboard()
        } label: {
            Image(systemName: "keyboard")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(.primary)
                .frame(width: 44, height: 44)
                .meniscusGlass(Circle(), interactive: true)
        }
        .buttonStyle(Pressable())
        .accessibilityLabel("Show Reflex KeyDeck")
    }

    private var portraitMicCornerButton: some View {
        let isMacMic = speech.macMicState.isLive
        return Button {
            if isMacMic {
                speech.toggleMacMic()
            } else if speech.isDictating {
                let t = speech.commitDictation()
                if !t.isEmpty { remote.handleKeyDeckOutput(.commitDictationText(t, pressReturn: false)) }
            } else {
                speech.startDictation()
                onShowKeyboard()
            }
        } label: {
            Image(systemName: isMacMic || speech.isDictating ? "mic.fill" : "mic")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(isMacMic ? .white : .primary)
                .frame(width: 44, height: 44)
                .background {
                    if isMacMic { Circle().fill(Tone.micLive) }
                }
                .meniscusGlass(Circle(), tint: isMacMic ? Tone.micLive.opacity(0.45) : nil, interactive: true)
        }
        .buttonStyle(Pressable())
        .accessibilityLabel("Dictation microphone")
    }

    // MARK: - Trackpad Interactive Matte Surface

    private func trackpadSurface(hint: String) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        return ZStack {
            shape.fill(MeniscusPalette.padSurface(scheme))

            // Quiet centered hint
            Text(hint)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(Color.primary.opacity(0.32))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
                .allowsHitTesting(false)

            // Native UIKit Multi-Touch Trackpad Surface (with editingInteractionConfiguration = .none)
            MultiTouchTrackpadRepresentable(
                onMove: { delta, velocity in
                    remote.moveCursorRelative(delta: delta, velocity: velocity, canvasSize: canvasSize)
                },
                onTap: { rightClick in
                    remote.sendClick(rightClick: rightClick)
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
                onTouchLocation: { pt in
                    touchPoint = pt
                }
            )

            // Translucent 44pt Blue Finger Contact Halo (`pad.touchHalo`)
            if let pt = touchPoint {
                Circle()
                    .fill(MeniscusPalette.padTouchHalo(scheme))
                    .overlay(Circle().strokeBorder(Tone.keyPressedGlow.opacity(0.65), lineWidth: 1.2))
                    .frame(width: 44, height: 44)
                    .position(pt)
                    .allowsHitTesting(false)
            }
        }
        .overlay {
            if remote.isDragLocked {
                shape
                    .strokeBorder(MeniscusPalette.padDragLockOutline(scheme), lineWidth: 1.8)
                    .shadow(color: Tone.working.opacity(0.55), radius: 8)
                    .allowsHitTesting(false)
            }
        }
        .clipShape(shape)
    }

    private func dockCircle(_ symbol: String, action: @escaping () -> Void) -> some View {
        Button {
            MeniscusHaptics.shared.keyTap()
            action()
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 14.5, weight: .medium))
                .foregroundStyle(Color.primary.opacity(0.9))
                .frame(width: 32, height: 32)
        }
        .buttonStyle(Pressable())
    }
}

// MARK: - Folded Cover Machined Right-Edge Scroll Wheel (Section 6.1)

public struct MachinedScrollWheelView: View {
    @Binding public var active: Bool
    public var onScroll: (CGFloat) -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var lastY: CGFloat? = nil
    @State private var tickAccum: CGFloat = 0

    public init(active: Binding<Bool>, onScroll: @escaping (CGFloat) -> Void) {
        self._active = active
        self.onScroll = onScroll
    }

    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        ZStack {
            shape.fill(MeniscusPalette.deckKeywell(scheme))
                .overlay(shape.strokeBorder(active ? Tone.keyPressedGlow.opacity(0.75) : MeniscusPalette.deckKeywellRim(scheme), lineWidth: 1))

            // Engraved machined horizontal grooves
            VStack(spacing: 7) {
                ForEach(0..<16, id: \.self) { _ in
                    Capsule()
                        .fill(Color.primary.opacity(active ? 0.28 : 0.14))
                        .frame(width: 16, height: 1.5)
                }
            }
            .allowsHitTesting(false)

            // Centered ↕ thumb cue with electric-blue press ripple
            Image(systemName: "arrow.up.and.down")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(active ? Color.white : Color.primary.opacity(0.55))
                .frame(width: 24, height: 24)
                .background(active ? Tone.keyPressedGlow : Color.primary.opacity(0.10), in: Circle())
                .shadow(color: active ? Tone.keyPressedGlow.opacity(0.65) : .clear, radius: 8)
                .allowsHitTesting(false)
        }
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { value in
                    active = true
                    if let prev = lastY {
                        let dy = value.location.y - prev
                        tickAccum += abs(dy)
                        if tickAccum >= 10 {
                            tickAccum = 0
                            MeniscusHaptics.shared.scrollWheelTick()
                        }
                        onScroll(dy * 1.8)
                    }
                    lastY = value.location.y
                }
                .onEnded { _ in
                    active = false
                    lastY = nil
                    tickAccum = 0
                }
        )
        .accessibilityLabel("Vertical scroll wheel")
    }
}

// MARK: - UIKit Multi-Touch Trackpad Surface (350ms Long-Press Drag Lock + 3-Finger Gestures)

public struct MultiTouchTrackpadRepresentable: UIViewRepresentable {
    public var onMove: (CGSize, CGFloat) -> Void
    public var onTap: (Bool) -> Void
    public var onScroll: (CGFloat, CGFloat) -> Void
    public var onDragLockEngage: () -> Void
    public var onThreeFingerSwipe: (String) -> Void
    public var onTouchLocation: (CGPoint?) -> Void

    public init(
        onMove: @escaping (CGSize, CGFloat) -> Void,
        onTap: @escaping (Bool) -> Void,
        onScroll: @escaping (CGFloat, CGFloat) -> Void,
        onDragLockEngage: @escaping () -> Void,
        onThreeFingerSwipe: @escaping (String) -> Void,
        onTouchLocation: @escaping (CGPoint?) -> Void
    ) {
        self.onMove = onMove
        self.onTap = onTap
        self.onScroll = onScroll
        self.onDragLockEngage = onDragLockEngage
        self.onThreeFingerSwipe = onThreeFingerSwipe
        self.onTouchLocation = onTouchLocation
    }

    public func makeUIView(context: Context) -> TrackpadUIView {
        let v = TrackpadUIView()
        v.onMove = onMove
        v.onTap = onTap
        v.onScroll = onScroll
        v.onDragLockEngage = onDragLockEngage
        v.onThreeFingerSwipe = onThreeFingerSwipe
        v.onTouchLocation = onTouchLocation
        return v
    }

    public func updateUIView(_ uiView: TrackpadUIView, context: Context) {
        uiView.onMove = onMove
        uiView.onTap = onTap
        uiView.onScroll = onScroll
        uiView.onDragLockEngage = onDragLockEngage
        uiView.onThreeFingerSwipe = onThreeFingerSwipe
        uiView.onTouchLocation = onTouchLocation
    }

    public final class TrackpadUIView: UIView {
        var onMove: ((CGSize, CGFloat) -> Void)?
        var onTap: ((Bool) -> Void)?
        var onScroll: ((CGFloat, CGFloat) -> Void)?
        var onDragLockEngage: (() -> Void)?
        var onThreeFingerSwipe: ((String) -> Void)?
        var onTouchLocation: ((CGPoint?) -> Void)?

        /// Suppresses iOS system 3-finger undo/redo HUD bar (Section 7.2).
        public override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }

        private var longPressWork: DispatchWorkItem?
        private var touchStartPoint: CGPoint = .zero
        private var lastPoint: CGPoint = .zero
        private var lastTimestamp: TimeInterval = 0
        private var didMove = false

        override init(frame: CGRect) {
            super.init(frame: frame)
            isMultipleTouchEnabled = true
            backgroundColor = .clear

            let twoFingerTap = UITapGestureRecognizer(target: self, action: #selector(handleTwoFingerTap))
            twoFingerTap.numberOfTouchesRequired = 2
            addGestureRecognizer(twoFingerTap)

            let twoFingerPan = UIPanGestureRecognizer(target: self, action: #selector(handleTwoFingerPan(_:)))
            twoFingerPan.minimumNumberOfTouches = 2
            twoFingerPan.maximumNumberOfTouches = 2
            addGestureRecognizer(twoFingerPan)

            let threeFingerPan = UIPanGestureRecognizer(target: self, action: #selector(handleThreeFingerPan(_:)))
            threeFingerPan.minimumNumberOfTouches = 3
            threeFingerPan.maximumNumberOfTouches = 3
            addGestureRecognizer(threeFingerPan)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        @objc private func handleTwoFingerTap() {
            cancelLongPress()
            onTap?(true)
        }

        @objc private func handleTwoFingerPan(_ gr: UIPanGestureRecognizer) {
            cancelLongPress()
            let t = gr.translation(in: self)
            gr.setTranslation(.zero, in: self)
            onScroll?(t.x, t.y)
        }

        @objc private func handleThreeFingerPan(_ gr: UIPanGestureRecognizer) {
            cancelLongPress()
            guard gr.state == .ended else { return }
            let t = gr.translation(in: self)
            if abs(t.y) > abs(t.x) {
                onThreeFingerSwipe?(t.y < -25 ? "up" : "down")
            } else if abs(t.x) > 25 {
                onThreeFingerSwipe?(t.x < 0 ? "left" : "right")
            }
        }

        public override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard event?.allTouches?.count == 1, let first = touches.first else {
                cancelLongPress()
                onTouchLocation?(nil)
                return
            }
            let pt = first.location(in: self)
            touchStartPoint = pt
            lastPoint = pt
            lastTimestamp = first.timestamp
            didMove = false
            onTouchLocation?(pt)

            // 350ms stationary Long-Press Drag Lock (Section 5.2)
            cancelLongPress()
            let work = DispatchWorkItem { [weak self] in
                guard let self, !self.didMove else { return }
                self.onDragLockEngage?()
            }
            longPressWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
        }

        public override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard event?.allTouches?.count == 1, let first = touches.first else {
                cancelLongPress()
                return
            }
            let pt = first.location(in: self)
            onTouchLocation?(pt)
            let dx = pt.x - lastPoint.x
            let dy = pt.y - lastPoint.y
            let totalDist = hypot(pt.x - touchStartPoint.x, pt.y - touchStartPoint.y)
            if totalDist > 6 {
                didMove = true
                cancelLongPress()
            }
            let dt = max(0.004, first.timestamp - lastTimestamp)
            let velocity = hypot(dx, dy) / CGFloat(dt)
            onMove?(CGSize(width: dx, height: dy), velocity)
            lastPoint = pt
            lastTimestamp = first.timestamp
        }

        public override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
            cancelLongPress()
            onTouchLocation?(nil)
            if !didMove && (event?.allTouches?.count ?? 1) == 1 {
                onTap?(false)
            }
        }

        public override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
            cancelLongPress()
            onTouchLocation?(nil)
        }

        private func cancelLongPress() {
            longPressWork?.cancel()
            longPressWork = nil
        }
    }
}
