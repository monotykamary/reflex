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

// MARK: - Real Harness Identity, Logos & Cohesive Meniscus Badges

/// Canonical harness identity mapping matching macOS `ProfilesPane.HarnessLogo` and Web `app.js`.
public enum HarnessIdentity {
    public static func baseKind(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let head = trimmed.components(separatedBy: " · ").first ?? trimmed
        return ProfileSpec.split(head).kind.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func profileName(from kind: String, explicitProfile: String?) -> String {
        if let explicit = explicitProfile?.trimmingCharacters(in: .whitespacesAndNewlines), !explicit.isEmpty {
            return explicit
        }
        let head = kind.components(separatedBy: " · ").first ?? kind
        return ProfileSpec.split(head).profile
    }

    public static func profileName(for agent: AgentInfo) -> String {
        profileName(from: agent.kind, explicitProfile: agent.profile)
    }

    public static func assetName(for raw: String) -> String? {
        switch baseKind(raw) {
        case "agy": return "logo-agy"
        case "amp": return "logo-amp"
        case "claude": return "logo-claude"
        case "codex": return "logo-codex"
        case "opencode": return "logo-opencode"
        case "pi", "pi-fabric": return "logo-pi"
        default: return nil
        }
    }

    public static func isMonochrome(_ raw: String) -> Bool {
        baseKind(raw) == "opencode"
    }

    public static func tint(for raw: String) -> Color {
        switch baseKind(raw) {
        case "claude": return Color(red: 0.85, green: 0.47, blue: 0.34)
        case "codex": return Color(red: 0.42, green: 0.45, blue: 0.98)
        case "agy": return Color(red: 0.26, green: 0.52, blue: 0.96)
        case "pi": return Color(red: 0.55, green: 0.36, blue: 0.96)
        case "pi-fabric": return Color(red: 0.24, green: 0.56, blue: 0.73)
        case "opencode": return Color(red: 0.93, green: 0.62, blue: 0.16)
        case "amp": return Color(red: 0.95, green: 0.33, blue: 0.24)
        default: return Color.secondary
        }
    }

    public static func fallbackSymbol(for raw: String) -> String {
        switch baseKind(raw) {
        case "claude": return "sparkle"
        case "codex": return "chevron.left.forwardslash.chevron.right"
        case "agy": return "atom"
        case "pi": return "p.circle.fill"
        case "pi-fabric": return "square.grid.2x2.fill"
        case "opencode": return "curlybraces"
        case "amp": return "bolt.fill"
        default: return "terminal.fill"
        }
    }

    public static func statusWord(_ status: String) -> String {
        switch status {
        case "working": return "Working"
        case "blocked": return "Needs you"
        case "done": return "Done"
        case "idle": return "Idle"
        default: return status.isEmpty ? "Idle" : status.capitalized
        }
    }
}

/// Real harness PNG badge rendered inside a crisp rounded-8pt adaptive tile (matching macOS & Web).
public struct HarnessLogoBadge: View {
    public var kind: String
    public var size: CGFloat
    public var showTile: Bool
    public var monochromeTint: Color?
    @Environment(\.colorScheme) private var scheme

    public init(
        kind: String,
        size: CGFloat = 26,
        showTile: Bool = true,
        monochromeTint: Color? = nil
    ) {
        self.kind = kind
        self.size = size
        self.showTile = showTile
        self.monochromeTint = monochromeTint
    }

    @ViewBuilder
    private var mark: some View {
        if let asset = HarnessIdentity.assetName(for: kind), UIImage(named: asset) != nil {
            if HarnessIdentity.isMonochrome(kind) {
                Image(asset)
                    .renderingMode(.template)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
                    .foregroundStyle(monochromeTint ?? Color.primary)
            } else {
                Image(asset)
                    .renderingMode(.original)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
            }
        } else {
            Image(systemName: HarnessIdentity.fallbackSymbol(for: kind))
                .resizable()
                .aspectRatio(contentMode: .fit)
                .fontWeight(.semibold)
                .foregroundStyle(monochromeTint ?? HarnessIdentity.tint(for: kind))
        }
    }

    public var body: some View {
        if showTile {
            let cornerRadius: CGFloat = size >= 24 ? 8 : max(5, size * 0.27)
            let tileBg = scheme == .dark ? Color.white.opacity(0.08) : Color.black.opacity(0.048)
            let tileBorder = scheme == .dark ? Color.white.opacity(0.13) : Color.black.opacity(0.085)
            mark
                .padding(size * 0.16)
                .frame(width: size, height: size)
                .background(tileBg, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .strokeBorder(tileBorder, lineWidth: 0.5)
                )
        } else {
            mark
                .frame(width: size, height: size)
        }
    }
}

/// Official Reflex mark loaded from `Assets.xcassets/reflex-logo.imageset`.
public struct ReflexBrandMark: View {
    public var size: CGFloat
    @Environment(\.colorScheme) private var scheme

    public init(size: CGFloat = 26) {
        self.size = size
    }

    public var body: some View {
        let radius = size * 0.24
        Group {
            if UIImage(named: "reflex-logo") != nil {
                Image("reflex-logo")
                    .renderingMode(.original)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
            } else {
                ZStack {
                    RoundedRectangle(cornerRadius: radius, style: .continuous)
                        .fill(Color(hex: 0x16181F))
                    Image(systemName: "sparkles")
                        .font(.system(size: size * 0.48, weight: .bold))
                        .foregroundStyle(.white)
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .strokeBorder(
                    scheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.08),
                    lineWidth: 0.5
                )
        )
    }
}

/// Colored harness profile pill (`tom`, `mono`, `work`) matching macOS Meniscus & Web.
public struct ProfileBadgePill: View {
    public var kind: String
    public var profile: String
    @Environment(\.colorScheme) private var scheme

    public init(kind: String, profile: String) {
        self.kind = kind
        self.profile = profile
    }

    public var body: some View {
        let tint = HarnessIdentity.tint(for: kind)
        HStack(spacing: 3) {
            Image(systemName: "person.crop.circle")
                .font(.system(size: 8.5, weight: .semibold))
            Text(profile)
                .font(.system(size: 10.5, weight: .semibold))
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 6.5)
        .padding(.vertical, 2)
        .background(tint.opacity(scheme == .dark ? 0.18 : 0.13), in: Capsule())
        .fixedSize()
    }
}

/// Teal remote-machine badge (`workbench`) matching macOS `MachineChip`.
public struct MachineBadgePill: View {
    public var machine: String
    @Environment(\.colorScheme) private var scheme

    public init(machine: String) {
        self.machine = machine
    }

    public var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "desktopcomputer")
                .font(.system(size: 8.5, weight: .semibold))
            Text(machine)
                .font(.system(size: 10.5, weight: .semibold))
        }
        .foregroundStyle(Tone.remote)
        .padding(.horizontal, 6.5)
        .padding(.vertical, 2)
        .background(Tone.remote.opacity(scheme == .dark ? 0.18 : 0.13), in: Capsule())
        .fixedSize()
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
