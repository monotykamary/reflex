import AppKit
import SwiftUI

// macOS-specific AppKit blur and surface modifiers for Reflex's Meniscus design system.
// Cross-platform tokens (Motion, Tone, Type, Bead, KeyCap, CountdownRing, ThinkingLine,
// SurfaceVeil, Segmented, MeniscusPalette) live in ReflexShared/Design.swift.

/// A native blur behind the window, held "active" so it never changes with
/// focus. Follows the app's light or dark appearance.
struct BlurMaterial: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .popover
    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = material
        v.blendingMode = .behindWindow
        v.state = .active
        return v
    }
    func updateNSView(_ v: NSVisualEffectView, context: Context) { v.material = material }
}

/// Raycast's surface: the blur, the theme background over it at 40% (black
/// in dark, white in light), and an even hairline in the text colour at 10%
/// on every side. Every panel, card, bar and rail button uses it, so all of
/// Reflex reads as one material in either appearance.
struct SurfaceStyle<S: InsettableShape>: ViewModifier {
    var shape: S
    var border = true
    @Environment(\.colorScheme) private var scheme
    func body(content: Content) -> some View {
        content
            .background {
                ZStack {
                    BlurMaterial()
                    (scheme == .dark ? Color.black : Color.white).opacity(0.4)
                }
                .clipShape(shape)
            }
            .overlay {
                if border { shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 1) }
            }
    }
}

extension View {
    /// A Reflex surface (see SurfaceStyle).
    func raySurface<S: InsettableShape>(_ shape: S, border: Bool = true) -> some View {
        modifier(SurfaceStyle(shape: shape, border: border))
    }

    /// Something that sits on a surface — a chip, a key, a field: the text
    /// colour at 10% (20% when selected), as Raycast draws selection.
    func rayPill<S: InsettableShape>(_ shape: S, selected: Bool = false) -> some View {
        background(Color.primary.opacity(selected ? 0.2 : 0.1), in: shape)
    }
}
