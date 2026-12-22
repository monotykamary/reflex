import SwiftUI

// Reflex's canonical design system: "Meniscus" (macOS + iOS + iPhone Duo).
// Unifies docs/design.md with docs/mobile-nimvo-ux-spec.md.

// MARK: - Hex Color Utilities (Cross-Platform)

public enum MeniscusHex {
    public static func components(_ hex: String) -> (r: Double, g: Double, b: Double) {
        var s = hex.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
        if s.count == 3 { s = s.map { "\($0)\($0)" }.joined() }
        let v = UInt64(s.prefix(6), radix: 16) ?? 0
        let r = Double((v >> 16) & 0xff) / 255.0
        let g = Double((v >> 8) & 0xff) / 255.0
        let b = Double(v & 0xff) / 255.0
        return (r, g, b)
    }

    public static func luminance(_ hex: String) -> Double {
        let (r, g, b) = components(hex)
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
}

public extension Color {
    init(hex: String) {
        let (r, g, b) = MeniscusHex.components(hex)
        self.init(.sRGB, red: r, green: g, blue: b, opacity: 1)
    }

    init(hex: UInt32, alpha: Double = 1.0) {
        let r = Double((hex >> 16) & 0xff) / 255.0
        let g = Double((hex >> 8) & 0xff) / 255.0
        let b = Double(hex & 0xff) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: alpha)
    }
}

// MARK: - Motion

/// Motion follows Emil Kowalski's rules: ease-out for anything the user
/// triggers, nothing longer than ~300 ms, no bounce in UI chrome, exits faster
/// than entrances, and nothing at all for keyboard actions repeated all day.
public enum Motion {
    /// Ease-out quint — entrances and state changes the user caused.
    public static let enter = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.24)
    /// Exits are quicker and quieter than entrances.
    public static let exit = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.16)
    /// Interruptible spring for layout that moves under the pointer or hinge.
    public static let spring = Animation.spring(duration: 0.3, bounce: 0)
    /// Content swapping in place under a frequent key: brief continuity.
    public static let swap = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.2)
    /// Tiny feedback (press, select, modifier latch).
    public static let micro = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.12)
    /// Something arrived: one soft bump, the only place a little bounce is earned.
    public static let arrive = Animation.spring(duration: 0.35, bounce: 0.35)
    /// Hover intent before the rail opens (avoids flicker when passing by).
    public static let hoverIntent: Duration = .milliseconds(220)
    /// Stagger between list items revealed together (only on first reveal).
    public static let stagger: Double = 0.028

    /// The animation to use, or a quiet linear crossfade when reduced motion is on.
    public static func pick(_ a: Animation, reduce: Bool) -> Animation? {
        reduce ? .linear(duration: 0.12) : a
    }
}

public extension AnyTransition {
    /// Rise into place with a breath of blur — never from nothing (scale 0.96).
    static func surface(reduce: Bool = false) -> AnyTransition {
        if reduce { return .opacity }
        return .asymmetric(
            insertion: .modifier(active: SurfaceFX(opacity: 0, scale: 0.96, y: 6, blur: 4),
                                 identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0)),
            removal: .modifier(active: SurfaceFX(opacity: 0, scale: 0.98, y: 0, blur: 2),
                               identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0)))
    }

    /// Text that changes in place swaps through a short blur instead of a cut.
    static var blurSwap: AnyTransition {
        .asymmetric(insertion: .modifier(active: SurfaceFX(opacity: 0, scale: 1, y: 3, blur: 3),
                                         identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0)),
                    removal: .modifier(active: SurfaceFX(opacity: 0, scale: 1, y: -3, blur: 3),
                                       identity: SurfaceFX(opacity: 1, scale: 1, y: 0, blur: 0)))
    }
}

public struct SurfaceFX: ViewModifier {
    public var opacity: Double
    public var scale: CGFloat
    public var y: CGFloat
    public var blur: CGFloat

    public init(opacity: Double, scale: CGFloat, y: CGFloat, blur: CGFloat) {
        self.opacity = opacity
        self.scale = scale
        self.y = y
        self.blur = blur
    }

    public func body(content: Content) -> some View {
        content.opacity(opacity).scaleEffect(scale).offset(y: y).blur(radius: blur)
    }
}

/// A short horizontal shake for "that did not work".
public struct Shake: GeometryEffect {
    public var travel: CGFloat = 5
    public var shakes: CGFloat = 3
    public var animatableData: CGFloat

    public init(travel: CGFloat = 5, shakes: CGFloat = 3, animatableData: CGFloat) {
        self.travel = travel
        self.shakes = shakes
        self.animatableData = animatableData
    }

    public func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: travel * sin(animatableData * .pi * shakes * 2), y: 0))
    }
}

/// Pressing anything gives immediate, physical feedback (scale 0.97).
public struct Pressable: ButtonStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(Motion.micro, value: configuration.isPressed)
    }
}

// MARK: - Color & Semantic Tones

public enum Tone {
    public static let working = Color(red: 0.36, green: 0.55, blue: 1.0)
    public static let blocked = Color(red: 1.0, green: 0.69, blue: 0.13)
    public static let done = Color(red: 0.25, green: 0.82, blue: 0.53)
    public static let idle = Color.secondary.opacity(0.55)
    public static let route = Color(red: 0.62, green: 0.48, blue: 1.0)
    /// Another Mac (its agents' badge and name).
    public static let remote = Color(red: 0.16, green: 0.70, blue: 0.78)
    /// Mac Mic active (live audio streaming to Reflex Microphone, distinct from dictation).
    public static let micLive = Color(hex: 0xFF8A2B)
    /// Electric-blue backlit LED keycap press bloom.
    public static let keyPressedGlow = Color(hex: 0x3B82F6)
    /// One-shot latched modifier tint.
    public static let keyLatched = Color(hex: 0x5C8CFF, alpha: 0.82)
    /// Locked modifier tint.
    public static let keyLocked = Color(hex: 0x3B82F6)

    public static func of(_ status: String) -> Color {
        switch status {
        case "working": return working
        case "blocked": return blocked
        case "done": return done
        default: return idle
        }
    }

    public static func ofItem(_ kind: String) -> Color {
        switch kind {
        case "ask": return blocked
        case "ready", "reply": return done
        case "route": return route
        default: return idle
        }
    }
}

/// Complete Meniscus Mobile × Nimvo color tokens (Section 2.1 of docs/mobile-nimvo-ux-spec.md).
public enum MeniscusPalette {
    public static func canvasBg(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(hex: 0x0B0B0D) : Color(hex: 0xF4F4F6)
    }

    public static func cardBg(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(hex: 0x15171D) : Color(hex: 0xFFFFFF)
    }

    public static func glassVeil(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 22/255, green: 24/255, blue: 30/255, opacity: 0.72)
                        : Color(red: 246/255, green: 247/255, blue: 250/255, opacity: 0.76)
    }

    public static func glassCapsule(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 28/255, green: 30/255, blue: 38/255, opacity: 0.66)
                        : Color(red: 1, green: 1, blue: 1, opacity: 0.74)
    }

    public static func glassRim(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.16)
                        : Color(red: 16/255, green: 16/255, blue: 22/255, opacity: 0.11)
    }

    public static func glassRimTop(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.24) : Color.white.opacity(0.85)
    }

    public static func deckShell(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 18/255, green: 20/255, blue: 26/255, opacity: 0.42)
                        : Color(red: 244/255, green: 246/255, blue: 250/255, opacity: 0.56)
    }

    public static func deckKeywell(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.black.opacity(0.14)
                        : Color.black.opacity(0.05)
    }

    public static func deckKeywellRim(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.14)
                        : Color.black.opacity(0.10)
    }

    public static func keyFill(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.055)
                        : Color.white.opacity(0.68)
    }

    public static func keyModFill(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.038)
                        : Color.black.opacity(0.045)
    }

    public static func keyRim(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.07)
                        : Color.black.opacity(0.065)
    }

    public static func keyPressedGlow(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(hex: 0x3B82F6) : Color(hex: 0x2563EB)
    }

    /// Primary alpha & digit legends (88% calm ink).
    public static func keyLegendPrimary(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.88)
                        : Color(red: 20/255, green: 20/255, blue: 24/255, opacity: 0.88)
    }

    /// Modifier & control legends (`esc`, `^`, `⌥`, `⌘`, `U.S.`, `return`, `tab` — muted 50% ink).
    public static func keyLegendModifier(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.50)
                        : Color(red: 20/255, green: 20/255, blue: 24/255, opacity: 0.50)
    }

    /// Secondary shifted symbols (`! @ #` — quiet 35% ink).
    public static func keyLegendSecondary(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.35)
                        : Color(red: 20/255, green: 20/255, blue: 24/255, opacity: 0.35)
    }

    public static func padSurface(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 38/255, green: 41/255, blue: 50/255, opacity: 0.72)
                        : Color(red: 1, green: 1, blue: 1, opacity: 0.84)
    }

    public static func padTouchHalo(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 59/255, green: 130/255, blue: 246/255, opacity: 0.36)
                        : Color(red: 59/255, green: 108/255, blue: 246/255, opacity: 0.24)
    }

    public static func padDragLockOutline(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(red: 92/255, green: 160/255, blue: 255/255, opacity: 0.78)
                        : Color(red: 59/255, green: 108/255, blue: 246/255, opacity: 0.72)
    }

    public static func commitPrimaryBg(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? .white : Color(hex: 0x141418)
    }

    public static func commitPrimaryInk(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(hex: 0x121318) : .white
    }

    public static func workingAccent(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(hex: 0x5C8CFF) : Color(hex: 0x3B6CF6)
    }

    public static func micLiveAccent(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color(hex: 0xFF8A2B) : Color(hex: 0xE66A00)
    }
}

// MARK: - Typography

public enum Type {
    public static let title = Font.system(size: 13, weight: .semibold)
    public static let body = Font.system(size: 13)
    public static let meta = Font.system(size: 11.5)
    public static let mono = Font.system(size: 11.5, design: .monospaced)
    public static let count = Font.system(size: 11, weight: .bold, design: .rounded)
    public static let field = Font.system(size: 19, weight: .regular)

    // Meniscus Mobile × Nimvo KeyDeck & HUD Typography (Section 2.3)
    public static let keyAlphaPortrait = Font.system(size: 18, weight: .medium, design: .rounded)
    public static let keyAlphaClamshell = Font.system(size: 15.5, weight: .medium, design: .rounded)
    public static let keyNumPrimaryPortrait = Font.system(size: 15.5, weight: .semibold, design: .rounded)
    public static let keyNumPrimaryClamshell = Font.system(size: 14, weight: .semibold, design: .rounded)
    public static let keyNumSubPortrait = Font.system(size: 10, weight: .medium, design: .rounded)
    public static let keyNumSubClamshell = Font.system(size: 9.5, weight: .medium, design: .rounded)
    public static let keyWordPortrait = Font.system(size: 11.5, weight: .medium, design: .rounded)
    public static let keyWordClamshell = Font.system(size: 10.5, weight: .medium, design: .rounded)
    public static let keyFlick = Font.system(size: 9, weight: .semibold, design: .monospaced)
    public static let shortcutChip = Font.system(size: 13, weight: .semibold)
    public static let dictationLive = Font.system(size: 14, weight: .regular)
    public static let hudClock = Font.system(size: 12, weight: .semibold, design: .rounded)
    public static let hudPill = Font.system(size: 12, weight: .semibold)
}

// MARK: - Shared Pieces

/// Where a looping motion is right now, 0...1, read from the clock — so it
/// can't stall the way a once-started "repeat forever" animation does when
/// a view changes state after it appeared.
public enum Loop {
    public static func phase(_ date: Date, period: Double) -> Double {
        date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: period) / period
    }
}

/// An agent as a bead of light. Working beads breathe; a blocked bead wears a
/// ring; a bead that just received something bumps once.
public struct Bead: View {
    public var status: String
    public var size: CGFloat
    public var pulse: Int
    @Environment(\.accessibilityReduceMotion) private var reduce

    public init(status: String, size: CGFloat = 8, pulse: Int = 0) {
        self.status = status
        self.size = size
        self.pulse = pulse
    }

    public var body: some View {
        let tone = Tone.of(status)
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: status != "working" || reduce)) { ctx in
            ZStack {
                Circle().fill(tone)
                    .shadow(color: tone.opacity(status == "idle" || status == "unknown" ? 0 : 0.7), radius: 4)
                if status == "blocked" {
                    Circle().strokeBorder(tone.opacity(0.55), lineWidth: 1.2).scaleEffect(1.9)
                }
            }
            .frame(width: size, height: size)
            // Working: breathes between full and 55% every 2.8 s.
            .opacity(status == "working" && !reduce ? 0.775 + 0.225 * cos(2 * .pi * Loop.phase(ctx.date, period: 2.8)) : 1)
        }
        .keyframeAnimator(initialValue: CGFloat(1), trigger: pulse) { v, scale in
            v.scaleEffect(scale)
        } keyframes: { _ in
            if reduce {
                LinearKeyframe(1, duration: 0.01)
            } else {
                SpringKeyframe(1.6, duration: 0.14, spring: .snappy)
                SpringKeyframe(1, duration: 0.32, spring: .bouncy)
            }
        }
    }
}

public typealias AgentBead = Bead

/// A keycap showing which key answers an option.
public struct KeyCap: View {
    public var key: String
    public var tint: Color

    public init(key: String, tint: Color = .accentColor) {
        self.key = key
        self.tint = tint
    }

    public var body: some View {
        Text(key)
            .font(Type.count)
            .frame(width: 18, height: 18)
            .background(tint.opacity(0.16), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(tint.opacity(0.28), lineWidth: 0.5))
    }
}

/// A ring that drains over `duration` — the visible undo window.
public struct CountdownRing: View {
    public var duration: Double
    public var tint: Color
    @State private var left: CGFloat = 1

    public init(duration: Double, tint: Color = .accentColor) {
        self.duration = duration
        self.tint = tint
    }

    public var body: some View {
        ZStack {
            Circle().stroke(tint.opacity(0.18), lineWidth: 2)
            Circle().trim(from: 0, to: left)
                .stroke(tint, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 16, height: 16)
        .onAppear { withAnimation(.linear(duration: max(duration, 0.01))) { left = 0 } }
    }
}

/// A hairline that drains left to right over `duration`.
public struct CountdownLine: View {
    public var duration: Double
    public var tint: Color
    @State private var left: CGFloat = 1

    public init(duration: Double, tint: Color = .accentColor) {
        self.duration = duration
        self.tint = tint
    }

    public var body: some View {
        GeometryReader { g in
            Capsule().fill(tint.opacity(0.85)).frame(width: g.size.width * left)
        }
        .frame(height: 2)
        .onAppear { withAnimation(.linear(duration: max(duration, 0.01))) { left = 0 } }
    }
}

/// An indeterminate shimmer along an edge while Jev thinks.
public struct ThinkingLine: View {
    @Environment(\.accessibilityReduceMotion) private var reduce

    public init() {}

    public var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60, paused: reduce)) { ctx in
            GeometryReader { g in
                let t = Loop.phase(ctx.date, period: 0.9)
                let eased = t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2
                LinearGradient(colors: [.clear, Tone.route.opacity(0.9), .clear], startPoint: .leading, endPoint: .trailing)
                    .frame(width: g.size.width * 0.4)
                    .offset(x: g.size.width * (reduce ? 0.3 : -0.4 + 1.4 * eased))
            }
        }
        .frame(height: 2)
        .clipped()
    }
}

/// The 40% veil alone, for a surface whose blur the system already draws.
public struct SurfaceVeil: View {
    @Environment(\.colorScheme) private var scheme

    public init() {}

    public var body: some View {
        (scheme == .dark ? Color.black : Color.white).opacity(0.4)
    }
}

// MARK: - Segmented

/// Raycast/Meniscus segmented choice: a quiet track with a highlight that slides
/// to the chosen option. Fixed to its content's width.
public struct Segmented<T: Hashable>: View {
    @Binding public var selection: T
    public var options: [(label: String, value: T)]
    @Namespace private var ns
    @Environment(\.accessibilityReduceMotion) private var reduce

    public init(selection: Binding<T>, options: [(label: String, value: T)]) {
        self._selection = selection
        self.options = options
    }

    public var body: some View {
        HStack(spacing: 2) {
            ForEach(options.indices, id: \.self) { i in
                let on = options[i].value == selection
                Text(options[i].label)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(on ? Color.primary : Color.primary.opacity(0.55))
                    .padding(.horizontal, 12).padding(.vertical, 5)
                    .background {
                        if on {
                            Capsule().fill(Color.primary.opacity(0.14))
                                .matchedGeometryEffect(id: "on", in: ns)
                        }
                    }
                    .contentShape(Capsule())
                    .onTapGesture {
                        withAnimation(Motion.pick(Motion.swap, reduce: reduce)) { selection = options[i].value }
                    }
                    .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
            }
        }
        .padding(2)
        .background(Color.primary.opacity(0.06), in: Capsule())
        .fixedSize()
    }
}
