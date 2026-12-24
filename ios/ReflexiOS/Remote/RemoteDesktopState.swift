import Foundation
import LocalAuthentication
import ReflexShared
import SwiftUI

// Remote Desktop state, velocity-sensitive S-curve trackpad math, Virtual Display presets,
// and live interactive Demo Mac Desktop canvas state (docs/mobile-nimvo-ux-spec.md Sections 4–6).

public enum PointerMode: String, CaseIterable, Identifiable, Sendable {
    case dedicatedTrackpad = "Trackpad"
    case screenAsTrackpad = "Screen as Trackpad"
    case directTouch = "Direct Touch"
    public var id: String { rawValue }
}

public enum VirtualDisplayPreset: String, CaseIterable, Identifiable, Sendable {
    case largerText = "960×600"
    case largeText = "1120×700"
    case balanced = "1280×800"
    case moreSpace = "1440×900"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .largerText: return "Larger text"
        case .largeText: return "Large text"
        case .balanced: return "Balanced"
        case .moreSpace: return "More space"
        }
    }
}

public struct VoxlTelemetry: Equatable, Sendable {
    public var fps: Int = 60
    public var mbps: Double = 14.8
    public var rttMs: Int = 9
    public var decodeMs: Double = 2.1
    public var routeLabel: String = "Same Wi-Fi"
    public var isTailscale: Bool = false

    public init(fps: Int = 60, mbps: Double = 14.8, rttMs: Int = 9, decodeMs: Double = 2.1, routeLabel: String = "Same Wi-Fi", isTailscale: Bool = false) {
        self.fps = fps
        self.mbps = mbps
        self.rttMs = rttMs
        self.decodeMs = decodeMs
        self.routeLabel = routeLabel
        self.isTailscale = isTailscale
    }

    public var linkQualityDots: Int {
        if rttMs < 15 { return 5 }
        if rttMs < 35 { return 4 }
        if rttMs < 70 { return 3 }
        if rttMs < 130 { return 2 }
        return 1
    }
}

/// Velocity-sensitive macOS-style S-curve acceleration (Section 5.3).
/// Sub-120 pt/s movement applies 0.65x precision damping; fast flicks >600 pt/s scale up to 2.4x.
public enum RemotePointerCurve {
    public static func scale(delta: CGSize, velocityPtsPerSec: CGFloat, speedMultiplier: CGFloat = 1.0) -> CGSize {
        let clampedMul = max(0.5, min(2.0, speedMultiplier))
        let gain: CGFloat
        if velocityPtsPerSec <= 120 {
            gain = 0.65
        } else if velocityPtsPerSec >= 600 {
            gain = 2.4
        } else {
            let t = (velocityPtsPerSec - 120) / (600 - 120)
            // Smooth cubic S-curve interpolation
            let smooth = t * t * (3 - 2 * t)
            gain = 0.65 + (2.4 - 0.65) * smooth
        }
        return CGSize(width: delta.width * gain * clampedMul, height: delta.height * gain * clampedMul)
    }
}

@MainActor
public final class RemoteDesktopState: ObservableObject {
    @Published public var desktop: DesktopInfo
    @Published public var streamURL: URL?
    @Published public var pointerMode: PointerMode = .dedicatedTrackpad
    @Published public var trackingSpeed: Double = 1.0
    @Published public var naturalScroll: Bool = true
    @Published public var autoShowKeyboard: Bool = true
    @Published public var leftHandedControls: Bool = false
    @Published public var overlayControls: Bool = false

    @Published public var showKeyboard: Bool = false
    @Published public var isHotbarCollapsed: Bool = false
    @Published public var isDragLocked: Bool = false
    @Published public var zoomScale: CGFloat = 1.0
    @Published public var panOffset: CGSize = .zero

    @Published public var selectedPreset: VirtualDisplayPreset = .balanced
    @Published public var matchDeviceShape: Bool = true
    @Published public var soloVirtualDisplay: Bool = true
    @Published public var activeDisplayName: String = "Reflex Virtual Display"

    @Published public var macAudioEnabled: Bool = true
    @Published public var microphoneLive = false
    @Published public var lastInput = Date.distantPast
    @Published public var reflexCameraLive: Bool = false
    @Published public var frontCameraLens: Bool = true
    @Published public var macSleeping: Bool = false
    @Published public var macScreenLocked: Bool = false
    @Published public var showStatsPopover: Bool = false
    @Published public var showDisplayMenu: Bool = false
    @Published public var showControlsMenu: Bool = false
    @Published public var showSendPicker: Bool = false
    @Published public var toastMessage: String? = nil

    @Published public var telemetry = VoxlTelemetry()

    // Interactive Demo Mac Canvas State (drives realistic live feedback in Simulator without daemon)
    @Published public var demoCursorNormalized: CGPoint = CGPoint(x: 0.44, y: 0.56)
    @Published public var demoTerminalLines: [String] = [
        "reflex@Mac-Studio ~/VCS/reflex (main) $ claude --profile tom",
        "✳ Claude Code v1.2 · Connected to Reflex Meniscus Bridge",
        "  • Extracted ReflexShared cross-platform SwiftPM library",
        "  • KeyDeck 5-row portrait + 6-row Duo clamshell active",
        "  • 3-Capsule Liquid Glass hotbar & 350ms drag-lock ready",
        "",
        "❯ ",
    ]
    @Published public var demoSpotlightOpen: Bool = false
    @Published public var demoMissionControlOpen: Bool = false
    @Published public var demoWindowOffset: CGSize = .zero
    @Published public var demoScrollOffsetY: CGFloat = 0

    /// Hook called by UI to forward JS into live WKWebView when connected to a real voxl stream.
    public var jsEvaluator: ((String) -> Void)?

    private var toastTask: Task<Void, Never>?

    public init(desktop: DesktopInfo, streamURL: URL? = nil) {
        self.desktop = desktop
        self.streamURL = streamURL
    }

    public func showToast(_ message: String) {
        toastMessage = message
        toastTask?.cancel()
        toastTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2.6))
            guard !Task.isCancelled else { return }
            self?.toastMessage = nil
        }
    }

    public func engageDragLock() {
        guard !isDragLocked else { return }
        MeniscusHaptics.shared.dragLockEngage()
        isDragLocked = true
        evalJS("window.__reflexPointerDown && window.__reflexPointerDown();")
    }

    public func releaseDragLock() {
        guard isDragLocked else { return }
        MeniscusHaptics.shared.keyTap()
        isDragLocked = false
        evalJS("window.__reflexPointerUp && window.__reflexPointerUp();")
    }

    public func moveCursorRelative(delta: CGSize, velocity: CGFloat, canvasSize: CGSize) {
        let scaled = RemotePointerCurve.scale(delta: delta, velocityPtsPerSec: velocity, speedMultiplier: trackingSpeed)
        let nx = max(0.01, min(0.99, demoCursorNormalized.x + scaled.width / max(320, canvasSize.width)))
        let ny = max(0.02, min(0.98, demoCursorNormalized.y + scaled.height / max(240, canvasSize.height)))
        demoCursorNormalized = CGPoint(x: nx, y: ny)
        if isDragLocked {
            demoWindowOffset = CGSize(
                width: max(-140, min(140, demoWindowOffset.width + scaled.width * 0.45)),
                height: max(-90, min(90, demoWindowOffset.height + scaled.height * 0.45))
            )
        }
        evalJS("window.__reflexPointerMove && window.__reflexPointerMove(\(scaled.width), \(scaled.height));")
    }

    func cancelPointer() {
        if isDragLocked { isDragLocked = false }
        jsEvaluator?("window.__reflexCancelPointer?.()")
    }

    // Pointer coordinates arrive in the unscaled UIKit canvas. Undo local zoom
    // here, then let the viewer account for its actual letterbox in CSS pixels.
    func pointer(_ action: String, at point: CGPoint?, button: Int = 0, scroll: CGPoint = .zero) {
        let position: String
        if let point {
            if jsEvaluator == nil { demoCursorNormalized = point }
            position = "\(point.x),\(point.y)"
        } else {
            position = "null,null"
        }
        evalJS("window.__reflexHardware?.('\(action)',\(position),\(button),\(scroll.x),\(scroll.y))")
    }

    public func sendClick(rightClick: Bool = false) {
        MeniscusHaptics.shared.keyTap()
        if isDragLocked {
            releaseDragLock()
            return
        }
        evalJS("window.__reflexClick && window.__reflexClick(\(rightClick ? "2" : "0"));")
    }

    public func sendScroll(dx: CGFloat, dy: CGFloat) {
        let sign: CGFloat = naturalScroll ? 1 : -1
        demoScrollOffsetY = max(-260, min(260, demoScrollOffsetY + dy * sign * 0.6))
        evalJS("window.__reflexWheel && window.__reflexWheel(\(dx * sign), \(dy * sign));")
    }

    public func sendThreeFingerGesture(_ direction: String) {
        MeniscusHaptics.shared.modifierToggle()
        switch direction {
        case "up":
            demoMissionControlOpen.toggle()
            showToast(demoMissionControlOpen ? "Mission Control" : "Desktop")
        case "down":
            showToast("App Exposé")
        case "left":
            showToast("Space →")
        case "right":
            showToast("← Space")
        default: break
        }
    }

    public func handleKeyDeckOutput(_ event: KeyDeckOutputEvent) {
        switch event {
        case .desktopKey(let type, let key, let code, let mods):
            let jsKey = Self.jsonEscape(key)
            let jsCode = Self.jsonEscape(code)
            evalJS("window.__reflexNativeKey && window.__reflexNativeKey('\(type)', \(jsKey), \(jsCode), {meta:\(mods.meta),ctrl:\(mods.ctrl),alt:\(mods.alt),shift:\(mods.shift),repeat:\(mods.isRepeat)});")
            if type == "keydown" && jsEvaluator == nil {
                applyDemoKey(key: key, mods: mods)
            }
        case .desktopMedia(let action):
            switch action {
            case "mission-control":
                demoMissionControlOpen.toggle()
                showToast("Mission Control")
            case "spotlight":
                demoSpotlightOpen.toggle()
            case "volume-mute":
                macAudioEnabled.toggle()
                showToast(macAudioEnabled ? "Mac Audio On" : "Mac Muted")
            default:
                showToast(action.replacingOccurrences(of: "-", with: " ").capitalized)
            }
        case .commitDictationText(let text, let pressReturn):
            if jsEvaluator == nil {
                for ch in text { applyDemoKey(key: String(ch), mods: DesktopKeyModifiers()) }
            }
            evalJS("document.getElementById('kbd')?.dispatchEvent(new CompositionEvent('compositionend', {data: \(Self.jsonEscape(text)), bubbles:true}));")
            if pressReturn {
                if jsEvaluator == nil { applyDemoKey(key: "Enter", mods: DesktopKeyModifiers()) }
                evalJS("window.__reflexNativeKey && window.__reflexNativeKey('keydown', 'Enter', 'Enter', {});")
                evalJS("window.__reflexNativeKey && window.__reflexNativeKey('keyup', 'Enter', 'Enter', {});")
            }
        case .dismissKeyboard:
            showKeyboard = false
        case .switchToTrackpad:
            showKeyboard = false
            pointerMode = .dedicatedTrackpad
        case .terminalBytes:
            break
        }
    }

    public func toggleCamera() {
        evalJS("window.__reflexOverlayApi?.toggleCamera()")
    }

    public func setMicrophone(_ active: Bool) {
        evalJS("window.__reflexOverlayApi?.setMacMicLive(\(active))")
    }

    public func triggerSpotlight() {
        MeniscusHaptics.shared.keyTap()
        demoSpotlightOpen.toggle()
        evalJS("window.__reflexOverlayApi?.spotlight?.()")
    }

    public func triggerMissionControl() {
        MeniscusHaptics.shared.keyTap()
        demoMissionControlOpen.toggle()
        evalJS("window.__reflexNativeKey && window.__reflexNativeKey('keydown', 'ArrowUp', 'ArrowUp', {ctrl:true});")
    }

    public func resetZoom() {
        MeniscusHaptics.shared.zoomTick(major: true)
        zoomScale = 1.0
        panOffset = .zero
    }

    public func authenticateBiometricUnlock(completion: @escaping (Bool) -> Void) {
        let ctx = LAContext()
        var error: NSError?
        if ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
            ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock \(desktop.name) with Face ID") { success, _ in
                Task { @MainActor in
                    if success {
                        MeniscusHaptics.shared.dictationCommit()
                        self.macScreenLocked = false
                        self.showToast("Unlocked \(self.desktop.name)")
                    }
                    completion(success)
                }
            }
        } else {
            // Simulator without enrolled Face ID still demonstrates smooth unlock transition
            MeniscusHaptics.shared.dictationCommit()
            macScreenLocked = false
            showToast("Unlocked \(desktop.name)")
            completion(true)
        }
    }

    private func applyDemoKey(key: String, mods: DesktopKeyModifiers) {
        if macScreenLocked {
            if key == "Enter" {
                macScreenLocked = false
                showToast("Unlocked \(desktop.name)")
            }
            return
        }
        if mods.meta && key == " " {
            demoSpotlightOpen.toggle()
            return
        }
        if key == "Escape" {
            demoSpotlightOpen = false
            demoMissionControlOpen = false
            return
        }
        if demoTerminalLines.isEmpty { demoTerminalLines = ["❯ "] }
        let lastIdx = demoTerminalLines.count - 1
        switch key {
        case "Backspace":
            if demoTerminalLines[lastIdx].count > 2 {
                demoTerminalLines[lastIdx].removeLast()
            }
        case "Enter":
            let prompt = String(demoTerminalLines[lastIdx].dropFirst(2))
            if !prompt.trimmingCharacters(in: .whitespaces).isEmpty {
                demoTerminalLines.append("  ✓ Sent to Claude Code: \"\(prompt)\"")
            }
            demoTerminalLines.append("❯ ")
            if demoTerminalLines.count > 16 {
                demoTerminalLines.removeFirst(demoTerminalLines.count - 16)
            }
        case "Tab":
            demoTerminalLines[lastIdx].append("  ")
        default:
            if key.count == 1 && !mods.meta && !mods.ctrl {
                demoTerminalLines[lastIdx].append(key)
            }
        }
    }

    private func evalJS(_ script: String) {
        if isHotbarCollapsed && lastInput.timeIntervalSinceNow < -0.15 { lastInput = Date() }
        jsEvaluator?(script)
    }

    private static func jsonEscape(_ s: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [s]),
              let raw = String(data: data, encoding: .utf8),
              raw.count >= 2 else { return "\"\"" }
        return String(raw.dropFirst().dropLast())
    }
}
