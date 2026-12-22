import Combine
import ReflexShared
import SwiftUI
import UIKit

// iPhone Duo & Foldable 5-Posture Engine (docs/mobile-nimvo-ux-spec.md Section 6).
//
// Supports runtime iOS 27.1+ UIHingeInteraction + view.reservedRegions(kind: .division)
// + verticalBarEdge detection (loaded dynamically so Xcode 26 SDK builds cleanly AND
// iOS 27.1 Duo hardware/simulators engage native hinge telemetry automatically),
// PLUS a Simulator/Preview Posture Switcher (--demo-posture=cover|clamshell|unfolded|portrait|landscape)
// and 250ms debounced virtual-display aspect-ratio negotiation.

public enum DevicePosture: String, CaseIterable, Identifiable, Codable, Sendable {
    /// 1. Folded Cover Screen (iPhone Duo 5.4" cover, narrow width < 380pt)
    case foldedCover = "cover"
    /// 2. 90° Clamshell / Tabletop Laptop (hinge 65°–135°, horizontal crease dead-zone)
    case clamshell = "clamshell"
    /// 3. Unfolded Flat Landscape / Tablet (7.6" open Duo / iPad)
    case unfoldedFlat = "unfolded"
    /// 4. Regular Portrait Phone (iPhone 15–17 Pro slab)
    case regularPortrait = "portrait"
    /// 5. Landscape Slab / Stand + External Keyboard & Mouse
    case landscapeSlab = "landscape"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .foldedCover: return "Folded Cover (5.4\")"
        case .clamshell: return "90° Clamshell Laptop"
        case .unfoldedFlat: return "Unfolded Flat (7.6\")"
        case .regularPortrait: return "Regular Portrait"
        case .landscapeSlab: return "Landscape Slab"
        }
    }

    public var shortLabel: String {
        switch self {
        case .foldedCover: return "Cover"
        case .clamshell: return "Clamshell"
        case .unfoldedFlat: return "Unfolded"
        case .regularPortrait: return "Portrait"
        case .landscapeSlab: return "Landscape"
        }
    }

    public var symbol: String {
        switch self {
        case .foldedCover: return "iphone"
        case .clamshell: return "laptopcomputer"
        case .unfoldedFlat: return "ipad.landscape"
        case .regularPortrait: return "iphone.gen3"
        case .landscapeSlab: return "iphone.landscape"
        }
    }

    public var preferredVirtualDisplayPreset: String {
        switch self {
        case .foldedCover: return "960x600"
        case .regularPortrait: return "1120x700"
        case .clamshell: return "1120x700"
        case .unfoldedFlat: return "1280x800"
        case .landscapeSlab: return "1280x800"
        }
    }

    public var usesFullSixRowKeyDeck: Bool {
        switch self {
        case .clamshell, .unfoldedFlat, .landscapeSlab: return true
        case .foldedCover, .regularPortrait: return false
        }
    }

    public var showsThreeCapsuleHotbar: Bool {
        switch self {
        case .unfoldedFlat, .landscapeSlab: return true
        case .foldedCover, .clamshell, .regularPortrait: return false
        }
    }

    public var usesDualPaneWorkspace: Bool {
        self == .unfoldedFlat
    }

    /// True on iPhone Duo folded (5.4" Cover) and unfolded (7.6" Flat) where iOS 27 reserves
    /// the persistent trailing/leading edge vertical Duo rail (hidden during fullscreen Remote Mac).
    public var usesDuoEdgeRail: Bool {
        self == .foldedCover || self == .unfoldedFlat
    }
}

public enum DuoVerticalBarEdge: String, Equatable, Sendable {
    case leading, trailing
}

public struct PostureGeometry: Equatable, Sendable {
    public var posture: DevicePosture
    public var containerSize: CGSize
    public var hingeAngleDegrees: Double?
    /// Exact crease bounds in container coordinates (empty when flat / non-foldable).
    public var divisionRect: CGRect
    /// Enforced >= 14pt dead-zone height centered on the hinge axis in Clamshell mode.
    public var hingeCreaseHeight: CGFloat
    public var verticalBarEdge: DuoVerticalBarEdge?
    public var isSimulatedOverride: Bool

    public init(
        posture: DevicePosture,
        containerSize: CGSize,
        hingeAngleDegrees: Double? = nil,
        divisionRect: CGRect = .zero,
        hingeCreaseHeight: CGFloat = 0,
        verticalBarEdge: DuoVerticalBarEdge? = nil,
        isSimulatedOverride: Bool = false
    ) {
        self.posture = posture
        self.containerSize = containerSize
        self.hingeAngleDegrees = hingeAngleDegrees
        self.divisionRect = divisionRect
        self.hingeCreaseHeight = hingeCreaseHeight
        self.verticalBarEdge = verticalBarEdge
        self.isSimulatedOverride = isSimulatedOverride
    }

    /// Resolved vertical edge for iPhone Duo's persistent right-edge (or flipped leading-edge) rail.
    public var resolvedVerticalBarEdge: DuoVerticalBarEdge? {
        guard posture.usesDuoEdgeRail else { return nil }
        return verticalBarEdge ?? .trailing
    }

    /// Top half display height in Clamshell mode (above hinge minus half dead-zone).
    public var clamshellTopHeight: CGFloat {
        guard posture == .clamshell else { return containerSize.height }
        let dead = max(MeniscusMetrics.hingeCreaseDeadZone, hingeCreaseHeight)
        if divisionRect.height > 0 && divisionRect.midY > 40 {
            return max(120, divisionRect.midY - dead / 2)
        }
        return max(120, containerSize.height * 0.485 - dead / 2)
    }

    /// Bottom half deck height in Clamshell mode (below hinge minus half dead-zone).
    public var clamshellBottomHeight: CGFloat {
        guard posture == .clamshell else { return 0 }
        let dead = max(MeniscusMetrics.hingeCreaseDeadZone, hingeCreaseHeight)
        return max(180, containerSize.height - clamshellTopHeight - dead)
    }

    /// Target virtual-display aspect ratio for `Match device shape`.
    public var targetDisplayAspectRatio: CGFloat {
        switch posture {
        case .foldedCover:
            let topH = max(180, containerSize.height * 0.48)
            return max(1.0, containerSize.width / topH)
        case .clamshell:
            return max(1.2, containerSize.width / max(120, clamshellTopHeight))
        case .regularPortrait:
            let topH = max(220, containerSize.height * 0.56)
            return max(0.8, containerSize.width / topH)
        case .unfoldedFlat, .landscapeSlab:
            return max(1.0, containerSize.width / max(1, containerSize.height))
        }
    }
}

/// Pure posture classifier (unit-tested with hinge hysteresis and crease bounds).
public enum DuoPostureClassifier {
    public static func classify(
        size: CGSize,
        hingeAngle: Double?,
        divisionRect: CGRect,
        previous: DevicePosture,
        override: DevicePosture?,
        verticalBarEdge: DuoVerticalBarEdge? = nil
    ) -> PostureGeometry {
        if let forced = override {
            let deadZone: CGFloat = forced == .clamshell ? MeniscusMetrics.hingeCreaseDeadZone : 0
            let simulatedDivision: CGRect = forced == .clamshell
                ? CGRect(x: 0, y: size.height * 0.485 - deadZone / 2, width: size.width, height: deadZone)
                : .zero
            let angle: Double? = {
                switch forced {
                case .clamshell: return 95
                case .unfoldedFlat: return 180
                case .foldedCover: return 0
                default: return nil
                }
            }()
            return PostureGeometry(
                posture: forced,
                containerSize: size,
                hingeAngleDegrees: angle,
                divisionRect: simulatedDivision,
                hingeCreaseHeight: deadZone,
                verticalBarEdge: forced.usesDuoEdgeRail ? (verticalBarEdge ?? .trailing) : verticalBarEdge,
                isSimulatedOverride: true
            )
        }

        // Native iPhone Duo hinge telemetry (iOS 27.1+ UIHingeInteraction + reservedRegions)
        if let angle = hingeAngle {
            // Apply 5° hysteresis band around 65° and 135° to prevent rapid flicker.
            let enterLow = previous == .clamshell ? 60.0 : 65.0
            let enterHigh = previous == .clamshell ? 140.0 : 135.0
            if angle >= enterLow && angle <= enterHigh {
                let dead = max(MeniscusMetrics.hingeCreaseDeadZone, divisionRect.height)
                return PostureGeometry(
                    posture: .clamshell,
                    containerSize: size,
                    hingeAngleDegrees: angle,
                    divisionRect: divisionRect,
                    hingeCreaseHeight: dead,
                    verticalBarEdge: verticalBarEdge,
                    isSimulatedOverride: false
                )
            }
            if angle > 155.0 {
                return PostureGeometry(
                    posture: .unfoldedFlat,
                    containerSize: size,
                    hingeAngleDegrees: angle,
                    divisionRect: divisionRect,
                    hingeCreaseHeight: 0,
                    verticalBarEdge: verticalBarEdge,
                    isSimulatedOverride: false
                )
            }
            if angle < 25.0 && size.width < 385 {
                return PostureGeometry(
                    posture: .foldedCover,
                    containerSize: size,
                    hingeAngleDegrees: angle,
                    divisionRect: .zero,
                    hingeCreaseHeight: 0,
                    verticalBarEdge: verticalBarEdge ?? .trailing,
                    isSimulatedOverride: false
                )
            }
        }

        // Geometric classification for standard iPhones, iPads, and unfolded Duo without angle
        let isLandscape = size.width > size.height
        let minDim = min(size.width, size.height)
        let maxDim = max(size.width, size.height)

        let detected: DevicePosture
        if !isLandscape && size.width > 0 && size.width < 380 {
            detected = .foldedCover
        } else if (isLandscape && size.width >= 680 && minDim >= 520) || (minDim >= 640 && maxDim >= 720) {
            detected = .unfoldedFlat
        } else if isLandscape {
            detected = .landscapeSlab
        } else {
            detected = .regularPortrait
        }

        return PostureGeometry(
            posture: detected,
            containerSize: size,
            hingeAngleDegrees: hingeAngle,
            divisionRect: divisionRect,
            hingeCreaseHeight: detected == .clamshell ? max(MeniscusMetrics.hingeCreaseDeadZone, divisionRect.height) : 0,
            verticalBarEdge: detected.usesDuoEdgeRail ? (verticalBarEdge ?? .trailing) : verticalBarEdge,
            isSimulatedOverride: false
        )
    }
}

/// Observable posture engine mounted at the root of ReflexiOS.
@MainActor
public final class DuoPostureEngine: ObservableObject {
    @Published public private(set) var geometry = PostureGeometry(
        posture: .regularPortrait,
        containerSize: CGSize(width: 393, height: 852)
    )

    /// Manual Simulator / Preview override (`nil` = Automatic live detection).
    @Published public var simulatedPosture: DevicePosture? {
        didSet {
            recompute()
        }
    }

    /// Emits debounced (250ms) target virtual-display resize requests after posture settles.
    @Published public private(set) var settledDisplayTarget: (posture: DevicePosture, aspect: CGFloat)?

    private var latestSize: CGSize = CGSize(width: 393, height: 852)
    private var latestHingeAngle: Double?
    private var latestDivisionRect: CGRect = .zero
    private var latestVerticalBarEdge: DuoVerticalBarEdge?
    private var resizeDebounceTask: Task<Void, Never>?

    public init(initialOverride: DevicePosture? = nil) {
        self.simulatedPosture = initialOverride
        recompute()
    }

    public var posture: DevicePosture { geometry.posture }

    public func updateContainerSize(_ size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        if abs(size.width - latestSize.width) < 0.5 && abs(size.height - latestSize.height) < 0.5 {
            return
        }
        latestSize = size
        recompute()
    }

    public func updateHardwareHinge(angle: Double?, divisionRect: CGRect, verticalBarEdge: DuoVerticalBarEdge?) {
        latestHingeAngle = angle
        latestDivisionRect = divisionRect
        latestVerticalBarEdge = verticalBarEdge
        recompute()
    }

    public func cycleSimulatedPosture() {
        let all: [DevicePosture?] = [nil, .foldedCover, .clamshell, .unfoldedFlat, .regularPortrait, .landscapeSlab]
        if let idx = all.firstIndex(of: simulatedPosture) {
            simulatedPosture = all[(idx + 1) % all.count]
        } else {
            simulatedPosture = .clamshell
        }
    }

    private func recompute() {
        let next = DuoPostureClassifier.classify(
            size: latestSize,
            hingeAngle: latestHingeAngle,
            divisionRect: latestDivisionRect,
            previous: geometry.posture,
            override: simulatedPosture,
            verticalBarEdge: latestVerticalBarEdge
        )
        let postureChanged = next.posture != geometry.posture
        if next != geometry {
            geometry = next
        }
        if postureChanged || settledDisplayTarget == nil {
            scheduleDebouncedDisplayResize(for: next)
        }
    }

    /// Section 6.2: Remote virtual-display resolution resize is debounced 250ms after hinge settles.
    private func scheduleDebouncedDisplayResize(for geo: PostureGeometry) {
        resizeDebounceTask?.cancel()
        resizeDebounceTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, let self else { return }
            self.settledDisplayTarget = (geo.posture, geo.targetDisplayAspectRatio)
        }
    }
}

// MARK: - Native iOS 27.1+ iPhone Duo UIHingeInteraction & Reserved-Region Probe

/// Transparent UIView probe that observes native iPhone Duo hinge state, division
/// reserved regions, and vertical bar edge on iOS 27.1+ using UIKit's first-party
/// `UIHingeInteraction`, `view.reservedRegions(kind: .division)`, and
/// `traitCollection.verticalBarEdge`.
public struct DuoHardwareProbeView: UIViewRepresentable {
    @ObservedObject public var engine: DuoPostureEngine

    public init(engine: DuoPostureEngine) {
        self.engine = engine
    }

    public func makeUIView(context: Context) -> ProbeUIView {
        let v = ProbeUIView()
        v.isUserInteractionEnabled = false
        v.backgroundColor = .clear
        v.onUpdate = { [weak engine] size, angle, division, barEdge in
            Task { @MainActor in
                engine?.updateContainerSize(size)
                if angle != nil || division != .zero || barEdge != nil {
                    engine?.updateHardwareHinge(angle: angle, divisionRect: division, verticalBarEdge: barEdge)
                }
            }
        }
        return v
    }

    public func updateUIView(_ uiView: ProbeUIView, context: Context) {
        uiView.probeNow()
    }

    public final class ProbeUIView: UIView {
        var onUpdate: ((CGSize, Double?, CGRect, DuoVerticalBarEdge?) -> Void)?
        private var installedHinge = false
        private var latestAngleDegrees: Double?

        public override func didMoveToWindow() {
            super.didMoveToWindow()
            installDuoHingeIfAvailable()
            probeNow()
        }

        public override func layoutSubviews() {
            super.layoutSubviews()
            probeNow()
        }

        private func installDuoHingeIfAvailable() {
            guard !installedHinge else { return }
            installedHinge = true
            if #available(iOS 27.1, *) {
                let interaction = UIHingeInteraction { [weak self] _, update in
                    guard let self else { return }
                    if let hinge = update.hinge {
                        // UIHinge.angle is reported in radians; convert to degrees for classifier.
                        let deg = Double(hinge.angle) * 180.0 / .pi
                        switch hinge.status {
                        case .closed:
                            self.latestAngleDegrees = min(deg, 15.0)
                        case .partiallyOpen:
                            self.latestAngleDegrees = deg > 0 ? deg : 95.0
                        case .fullyOpen:
                            self.latestAngleDegrees = max(deg, 175.0)
                        case .unknown:
                            self.latestAngleDegrees = deg > 0 ? deg : nil
                        @unknown default:
                            self.latestAngleDegrees = deg > 0 ? deg : nil
                        }
                    } else {
                        self.latestAngleDegrees = nil
                    }
                    self.probeNow()
                }
                addInteraction(interaction)
                registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) { (self: ProbeUIView, _) in
                    self.probeNow()
                }
            }
        }

        func probeNow() {
            let size = bounds.size
            guard size.width > 0, size.height > 0 else { return }
            var division: CGRect = .zero
            var barEdge: DuoVerticalBarEdge? = nil

            if #available(iOS 27.1, *) {
                let regions = reservedRegions(kind: .division)
                if let active = regions.first(where: { $0.isActive }) ?? regions.first {
                    division = active.frame
                }
                switch traitCollection.verticalBarEdge {
                case .leading: barEdge = .leading
                case .trailing: barEdge = .trailing
                case .unspecified: barEdge = nil
                @unknown default: barEdge = nil
                }
            }

            onUpdate?(size, latestAngleDegrees, division, barEdge)
        }
    }
}
