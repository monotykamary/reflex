import CoreText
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

// MARK: - Bundled Terminal Fonts (GeistMono -> JuliaMono-Symbols -> Nerd-Symbols Cascade)

public enum ReflexTerminalFonts {
    public static let primaryPostScriptName = "GeistMono-Regular"
    public static let symbolsPostScriptName = "JuliaMono-Regular"
    public static let nerdPostScriptName = "BlexMonoNFM"
    public static let bundledFontFilenames = [
        "geist_mono.ttf",
        "juliamono_symbols.ttf",
        "nerd_symbols.ttf",
    ]

    private static var didAttemptRegistration = false
    private static let regLock = NSLock()

    public static func registerBundledFontsIfNeeded() {
        regLock.lock()
        defer { regLock.unlock() }
        if didAttemptRegistration { return }
        didAttemptRegistration = true

        let candidates: [Bundle] = [Bundle.main, Bundle(for: BundleLocator.self)]
        for filename in bundledFontFilenames {
            let base = (filename as NSString).deletingPathExtension
            let ext = (filename as NSString).pathExtension
            var foundURL: URL?
            for bundle in candidates {
                if let url = bundle.url(forResource: base, withExtension: ext)
                    ?? bundle.url(forResource: base, withExtension: ext, subdirectory: "Fonts")
                    ?? bundle.url(forResource: base, withExtension: ext, subdirectory: "Resources/Fonts") {
                    foundURL = url
                    break
                }
            }
            if let url = foundURL {
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
    }

    public static func loadedBundledPostScriptNames() -> [String] {
        registerBundledFontsIfNeeded()
        return [primaryPostScriptName, symbolsPostScriptName, nerdPostScriptName].filter {
            UIFont(name: $0, size: 12) != nil
        }
    }

    /// Returns GeistMono with CoreText `kCTFontCascadeListAttribute` chaining
    /// JuliaMono-Regular (`⏺`, `⏵`, `⎿`, `✻`, `❯`, `✓`, `↳`, box drawing, spinners)
    /// and BlexMonoNFM (Nerd Font PUA icons) so zero `▯` tofu glyphs appear.
    public static func monoFont(size: CGFloat, weight: UIFont.Weight = .regular) -> UIFont {
        registerBundledFontsIfNeeded()
        let baseFont: UIFont
        if let geist = UIFont(name: primaryPostScriptName, size: size) {
            if weight == .bold || weight == .semibold || weight == .heavy {
                if let boldDesc = geist.fontDescriptor.withSymbolicTraits(.traitBold) {
                    baseFont = UIFont(descriptor: boldDesc, size: size)
                } else {
                    baseFont = geist
                }
            } else {
                baseFont = geist
            }
        } else {
            baseFont = UIFont.monospacedSystemFont(ofSize: size, weight: weight)
        }

        var cascadeDescriptors: [CTFontDescriptor] = []
        for name in [symbolsPostScriptName, nerdPostScriptName, "AppleSymbols", "Menlo-Regular"] {
            if UIFont(name: name, size: size) != nil {
                let desc = CTFontDescriptorCreateWithAttributes([
                    kCTFontNameAttribute: name as CFString,
                ] as CFDictionary)
                cascadeDescriptors.append(desc)
            }
        }
        guard !cascadeDescriptors.isEmpty else { return baseFont }

        let cascaded = CTFontDescriptorCreateCopyWithAttributes(
            baseFont.fontDescriptor as CTFontDescriptor,
            [kCTFontCascadeListAttribute: cascadeDescriptors as CFArray] as CFDictionary
        )
        return UIFont(descriptor: cascaded as UIFontDescriptor, size: size)
    }

    /// Checks whether a Unicode scalar resolves to a non-zero glyph via the font or its cascade list.
    public static func hasGlyph(for scalar: UnicodeScalar, in font: UIFont) -> Bool {
        let str = String(scalar)
        let cfStr = str as CFString
        let ctFont = font as CTFont
        let resolved = CTFontCreateForString(ctFont, cfStr, CFRange(location: 0, length: CFStringGetLength(cfStr)))
        var utf16 = Array(str.utf16)
        var glyphs = Array(repeating: CGGlyph(0), count: utf16.count)
        let ok = CTFontGetGlyphsForCharacters(resolved, &utf16, &glyphs, utf16.count)
        return ok && glyphs.allSatisfy { $0 != 0 }
    }

    private final class BundleLocator {}
}

// MARK: - Canonical 8 Web Terminal Themes + Auto (web/app.js parity)

public enum ReflexTerminalThemes {
    public static let autoName = "Auto"

    public static let tokyoNight = TermTheme(
        name: "Tokyo Night",
        background: "#1a1b26",
        foreground: "#c0caf5",
        cursor: "#c0caf5",
        selection: "#33467c",
        palette: [
            "#15161e", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#a9b1d6",
            "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#c0caf5",
        ]
    )

    public static let tokyoNightStorm = TermTheme(
        name: "Tokyo Night Storm",
        background: "#24283b",
        foreground: "#c0caf5",
        cursor: "#c0caf5",
        selection: "#364a82",
        palette: [
            "#1d202f", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#a9b1d6",
            "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#c0caf5",
        ]
    )

    public static let tokyoNightDay = TermTheme(
        name: "Tokyo Night Day",
        background: "#e1e2e7",
        foreground: "#3760bf",
        cursor: "#3760bf",
        selection: "#99a7df",
        palette: [
            "#e9e9ed", "#f52a65", "#587539", "#8c6c3e", "#2e7de9", "#9854f1", "#007197", "#6172b0",
            "#a1a6c5", "#f52a65", "#587539", "#8c6c3e", "#2e7de9", "#9854f1", "#007197", "#3760bf",
        ]
    )

    public static let catppuccinMocha = TermTheme(
        name: "Catppuccin Mocha",
        background: "#1e1e2e",
        foreground: "#cdd6f4",
        cursor: "#f5e0dc",
        selection: "#585b70",
        palette: [
            "#45475a", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#bac2de",
            "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8",
        ]
    )

    public static let catppuccinLatte = TermTheme(
        name: "Catppuccin Latte",
        background: "#eff1f5",
        foreground: "#4c4f69",
        cursor: "#dc8a78",
        selection: "#acb0be",
        palette: [
            "#5c5f77", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#acb0be",
            "#6c6f85", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#bcc0cc",
        ]
    )

    public static let dracula = TermTheme(
        name: "Dracula",
        background: "#282a36",
        foreground: "#f8f8f2",
        cursor: "#f8f8f2",
        selection: "#44475a",
        palette: [
            "#21222c", "#ff5555", "#50fa7b", "#f1fa8c", "#bd93f9", "#ff79c6", "#8be9fd", "#f8f8f2",
            "#6272a4", "#ff6e6e", "#69ff94", "#ffffa5", "#d6acff", "#ff92df", "#a4ffff", "#ffffff",
        ]
    )

    public static let gruvboxDark = TermTheme(
        name: "Gruvbox Dark",
        background: "#1d2021",
        foreground: "#ebdbb2",
        cursor: "#ebdbb2",
        selection: "#504945",
        palette: [
            "#282828", "#cc241d", "#98971a", "#d79921", "#458588", "#b16286", "#689d6a", "#a89984",
            "#928374", "#fb4934", "#b8bb26", "#fabd2f", "#83a598", "#d3869b", "#8ec07c", "#ebdbb2",
        ]
    )

    public static let githubLight = TermTheme(
        name: "GitHub Light",
        background: "#ffffff",
        foreground: "#1f2328",
        cursor: "#0969da",
        selection: "#ddf4ff",
        palette: [
            "#24292f", "#cf222e", "#116329", "#4d2d00", "#0969da", "#8250df", "#1b7c83", "#6e7781",
            "#57606a", "#a40e26", "#1a7f37", "#633c01", "#218bff", "#a475f9", "#3192aa", "#8c959f",
        ]
    )

    public static let allThemes: [TermTheme] = [
        tokyoNight,
        tokyoNightStorm,
        tokyoNightDay,
        catppuccinMocha,
        catppuccinLatte,
        dracula,
        gruvboxDark,
        githubLight,
    ]

    public static func theme(named name: String, colorScheme: ColorScheme) -> TermTheme {
        if name == autoName || name.isEmpty {
            return colorScheme == .light ? tokyoNightDay : tokyoNight
        }
        if let exact = allThemes.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
            return exact
        }
        // Map legacy TermTheme names (e.g. "TokyoNight")
        let normalized = name.replacingOccurrences(of: " ", with: "").lowercased()
        if let match = allThemes.first(where: { $0.name.replacingOccurrences(of: " ", with: "").lowercased() == normalized }) {
            return match
        }
        return colorScheme == .light ? tokyoNightDay : tokyoNight
    }
}

// MARK: - Dynamic Horizontal Edge Fade Mask (web/styles.css lines 513–590 parity)

private struct HorizontalEdgeFadeState: Equatable {
    var left: Bool
    var right: Bool
}

public struct HorizontalEdgeFadeModifier: ViewModifier {
    public var fadeWidth: CGFloat
    @State private var fade = HorizontalEdgeFadeState(left: false, right: false)

    public init(fadeWidth: CGFloat = 24) {
        self.fadeWidth = fadeWidth
    }

    public func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: HorizontalEdgeFadeState.self) { geo in
                let maxScroll = geo.contentSize.width - geo.containerSize.width
                guard maxScroll > 2 else {
                    return HorizontalEdgeFadeState(left: false, right: false)
                }
                let offsetX = geo.contentOffset.x + geo.contentInsets.leading
                return HorizontalEdgeFadeState(
                    left: offsetX > 2,
                    right: offsetX < maxScroll - 2
                )
            } action: { _, next in
                if fade != next {
                    fade = next
                }
            }
            .mask {
                HStack(spacing: 0) {
                    if fade.left {
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: 0.0),
                                .init(color: .black.opacity(0.62), location: 0.48),
                                .init(color: .black, location: 1.0),
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        .frame(width: fadeWidth)
                    }
                    Rectangle().fill(Color.black)
                    if fade.right {
                        LinearGradient(
                            stops: [
                                .init(color: .black, location: 0.0),
                                .init(color: .black.opacity(0.62), location: 0.52),
                                .init(color: .clear, location: 1.0),
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        .frame(width: fadeWidth)
                    }
                }
            }
            .animation(.easeOut(duration: 0.16), value: fade)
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

    /// Applies a dynamic 24–28pt left/right alpha edge fade mask matching `web/styles.css`
    /// whenever a horizontal `ScrollView` overflows in either direction.
    func horizontalEdgeFade(width: CGFloat = 24) -> some View {
        modifier(HorizontalEdgeFadeModifier(fadeWidth: width))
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
    public var isEnabled: Bool = UserDefaults.standard.object(forKey: "reflex.haptics") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(isEnabled, forKey: "reflex.haptics")
        }
    }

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
        guard isEnabled else { return }
        keyLight.impactOccurred(intensity: 0.65)
        keyLight.prepare()
    }

    public func modifierToggle() {
        guard isEnabled else { return }
        modMedium.impactOccurred(intensity: 0.85)
        modMedium.prepare()
    }

    public func dictationStart() {
        guard isEnabled else { return }
        softImpact.impactOccurred(intensity: 0.8)
    }

    public func dictationCommit() {
        guard isEnabled else { return }
        notification.notificationOccurred(.success)
    }

    public func dictationCancel() {
        guard isEnabled else { return }
        keyLight.impactOccurred(intensity: 0.55)
    }

    public func dragLockEngage() {
        guard isEnabled else { return }
        dragRigid.impactOccurred(intensity: 1.0)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.055) { [weak self] in
            guard let self, self.isEnabled else { return }
            self.dragRigid.impactOccurred(intensity: 0.72)
        }
    }

    public func zoomTick(major: Bool) {
        guard isEnabled else { return }
        if major {
            keyLight.impactOccurred(intensity: 0.75)
        } else {
            selection.selectionChanged()
            selection.prepare()
        }
    }

    public func scrollWheelTick() {
        guard isEnabled else { return }
        selection.selectionChanged()
        selection.prepare()
    }
}
