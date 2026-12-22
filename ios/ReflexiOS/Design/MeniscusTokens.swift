import ReflexShared
import SwiftUI
import UIKit

// Native iOS 26 / iOS 27 Meniscus × Nimvo Liquid Glass tokens, elevation ladder,
// and calibrated tactile haptics (docs/mobile-nimvo-ux-spec.md Section 2).

// MARK: - Spacing & Radii

public enum MeniscusMetrics {
    /// Canonical Meniscus × Nimvo token table hydrated from live Rust `meniscusDesignTokens()`
    /// when `ReflexClientFFI.xcframework` is linked, with automatic SwiftPM fallback.
    public static var canonicalTokens: MeniscusCanonicalTokens { ReflexCoreBridge.meniscusTokens }
    public static var canonicalTokenVersion: String { canonicalTokens.version }
    public static var dragLockHoldMs: Int { canonicalTokens.dragLockHoldMs }
    public static var postureResizeDebounceMs: Int { canonicalTokens.postureResizeDebounceMs }

    public static let deckTopRadiusPortrait: CGFloat = 24
    public static let deckTopRadiusClamshell: CGFloat = 22
    public static let keywellRadiusPortrait: CGFloat = 14
    public static let keywellRadiusClamshell: CGFloat = 14
    public static let keycapRadiusPortrait: CGFloat = 6.5
    public static let keycapRadiusClamshell: CGFloat = 6
    public static let keycapFnRadius: CGFloat = 5
    public static let keyGapPortraitH: CGFloat = 2.0
    public static let keyGapPortraitV: CGFloat = 2.0
    public static let keyGapClamshellH: CGFloat = 1.75
    public static let keyGapClamshellV: CGFloat = 1.75
    public static let capsuleGapPhone: CGFloat = 7
    public static let capsuleGapDuo: CGFloat = 8
    public static let hotbarHeightCompact: CGFloat = 36
    public static let hotbarHeightExpanded: CGFloat = 38
    public static let accessoryBarHeight: CGFloat = 40
    public static var hingeCreaseDeadZone: CGFloat { canonicalTokens.hingeCreasePt }
}

// MARK: - Native Liquid Glass Surface Modifiers (iOS 26+)

public struct MeniscusGlassModifier<S: InsettableShape>: ViewModifier {
    public var shape: S
    public var tint: Color?
    public var interactive: Bool
    @Environment(\.colorScheme) private var scheme

    public init(shape: S, tint: Color? = nil, interactive: Bool = false) {
        self.shape = shape
        self.tint = tint
        self.interactive = interactive
    }

    public func body(content: Content) -> some View {
        let baseGlass: Glass = {
            var g: Glass = .regular
            if let tint { g = g.tint(tint) }
            if interactive { g = g.interactive() }
            return g
        }()

        content
            .glassEffect(baseGlass, in: shape)
            .overlay {
                shape
                    .strokeBorder(
                        scheme == .dark ? Color.white.opacity(0.18) : Color.black.opacity(0.09),
                        lineWidth: 0.5
                    )
                    .allowsHitTesting(false)
            }
            .shadow(color: Color.black.opacity(scheme == .dark ? 0.18 : 0.07), radius: 8, y: 3)
    }
}

/// Tier 1 — True Liquid Glass translucent Deck Shell (lets remote Mac wallpaper softly glow through).
public struct MeniscusDeckShellModifier: ViewModifier {
    public var topRadius: CGFloat
    @Environment(\.colorScheme) private var scheme

    public init(topRadius: CGFloat = MeniscusMetrics.deckTopRadiusPortrait) {
        self.topRadius = topRadius
    }

    public func body(content: Content) -> some View {
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: topRadius,
            bottomLeadingRadius: 0,
            bottomTrailingRadius: 0,
            topTrailingRadius: topRadius,
            style: .continuous
        )
        content
            .background {
                ZStack {
                    Rectangle().fill(.ultraThinMaterial)
                    MeniscusPalette.deckShell(scheme)
                }
                .clipShape(shape)
                .ignoresSafeArea(edges: .bottom)
            }
            .glassEffect(.regular.tint(MeniscusPalette.deckShell(scheme)), in: shape)
            .overlay(alignment: .top) {
                shape
                    .strokeBorder(
                        scheme == .dark ? Color.white.opacity(0.16) : Color.black.opacity(0.08),
                        lineWidth: 0.5
                    )
                    .allowsHitTesting(false)
            }
            .shadow(color: Color.black.opacity(scheme == .dark ? 0.16 : 0.06), radius: 10, y: -2)
    }
}

/// Tier 2 — Continuous etched-glass keywell (`14pt` corner radius, single crisp `0.5pt` outer hairline).
public struct MeniscusKeywellModifier: ViewModifier {
    public var radius: CGFloat
    @Environment(\.colorScheme) private var scheme

    public init(radius: CGFloat = MeniscusMetrics.keywellRadiusPortrait) {
        self.radius = radius
    }

    public func body(content: Content) -> some View {
        let outerShape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background {
                outerShape.fill(MeniscusPalette.deckKeywell(scheme))
            }
            .clipShape(outerShape)
            .overlay {
                outerShape
                    .strokeBorder(MeniscusPalette.deckKeywellRim(scheme), lineWidth: 0.5)
                    .allowsHitTesting(false)
            }
    }
}

/// Solid content card surface (Meniscus Rule #1: Glass is for controls, solid material for dense content).
public struct MeniscusContentCardModifier: ViewModifier {
    public var radius: CGFloat
    @Environment(\.colorScheme) private var scheme

    public init(radius: CGFloat = 18) {
        self.radius = radius
    }

    public func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(MeniscusPalette.cardBg(scheme), in: shape)
            .overlay {
                shape
                    .strokeBorder(Color.primary.opacity(scheme == .dark ? 0.09 : 0.07), lineWidth: 0.8)
                    .allowsHitTesting(false)
            }
            .shadow(color: Color.black.opacity(scheme == .dark ? 0.28 : 0.06), radius: 12, y: 4)
    }
}

public extension View {
    func meniscusGlass<S: InsettableShape>(_ shape: S, tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(MeniscusGlassModifier(shape: shape, tint: tint, interactive: interactive))
    }

    func meniscusGlassCapsule(tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(MeniscusGlassModifier(shape: Capsule(), tint: tint, interactive: interactive))
    }

    func meniscusDeckShell(topRadius: CGFloat = MeniscusMetrics.deckTopRadiusPortrait) -> some View {
        modifier(MeniscusDeckShellModifier(topRadius: topRadius))
    }

    func meniscusKeywell(radius: CGFloat = MeniscusMetrics.keywellRadiusPortrait) -> some View {
        modifier(MeniscusKeywellModifier(radius: radius))
    }

    func meniscusContentCard(radius: CGFloat = 18) -> some View {
        modifier(MeniscusContentCardModifier(radius: radius))
    }
}

// MARK: - Centered Grabber Handle

public struct MeniscusGrabber: View {
    public var width: CGFloat = 36
    public var height: CGFloat = 3.5

    public init(width: CGFloat = 36, height: CGFloat = 3.5) {
        self.width = width
        self.height = height
    }

    public var body: some View {
        Capsule()
            .fill(Color.primary.opacity(0.22))
            .frame(width: width, height: height)
    }
}

// MARK: - Meniscus Calibrated Haptics (Section 2.5)

@MainActor
public final class MeniscusHaptics {
    public static let shared = MeniscusHaptics()

    private let keyLight = UIImpactFeedbackGenerator(style: .light)
    private let modMedium = UIImpactFeedbackGenerator(style: .medium)
    private let dragRigid = UIImpactFeedbackGenerator(style: .rigid)
    private let softImpact = UIImpactFeedbackGenerator(style: .soft)
    private let selection = UISelectionFeedbackGenerator()
    private let notification = UINotificationFeedbackGenerator()

    private init() {
        prepare()
    }

    public func prepare() {
        keyLight.prepare()
        modMedium.prepare()
        dragRigid.prepare()
        selection.prepare()
    }

    public func keyTap() {
        keyLight.impactOccurred(intensity: 0.65)
        keyLight.prepare()
    }

    public func modifierToggle() {
        modMedium.impactOccurred(intensity: 0.85)
        modMedium.prepare()
    }

    public func dictationStart() {
        softImpact.impactOccurred(intensity: 0.8)
    }

    public func dictationCommit() {
        notification.notificationOccurred(.success)
    }

    public func dictationCancel() {
        keyLight.impactOccurred(intensity: 0.55)
    }

    public func dragLockEngage() {
        dragRigid.impactOccurred(intensity: 1.0)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.055) { [weak self] in
            self?.dragRigid.impactOccurred(intensity: 0.72)
        }
    }

    public func zoomTick(major: Bool) {
        if major {
            keyLight.impactOccurred(intensity: 0.75)
        } else {
            selection.selectionChanged()
            selection.prepare()
        }
    }

    public func scrollWheelTick() {
        selection.selectionChanged()
        selection.prepare()
    }
}
