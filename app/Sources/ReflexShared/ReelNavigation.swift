import SwiftUI

// Backdrop materials sample the moving AVPlayerLayer behind every control.
// Keep the whole header on one opaque, appearance-aware surface, including
// during buffering, pause and the handoff between adjacent reels.
public enum ReelHeaderStyle {
    public struct Surface: ShapeStyle {
        public init() {}
        public func resolve(in environment: EnvironmentValues) -> Color {
            Color(white: environment.colorScheme == .dark ? 0.19 : 0.94)
        }
    }
    public static let background = Surface()
}

/// The trailing controls stay mounted. Only the leading inset and the
/// scroll-to-top icon change when crossing the first page.
public struct ReelNavigation: View {
    public let index: Int
    public let count: Int
    public let scrollToTop: () -> Void
    public let step: (Int) -> Void

    public init(index: Int, count: Int, scrollToTop: @escaping () -> Void, step: @escaping (Int) -> Void) {
        self.index = index
        self.count = count
        self.scrollToTop = scrollToTop
        self.step = step
    }

    public var body: some View {
        let expanded = index > 0
        HStack(spacing: 3) {
            Text(count == 0 ? "Feed" : "Post \(index + 1)/\(count)")
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                .monospacedDigit()
                .foregroundStyle(.primary)
                .padding(.horizontal, 6)
                .contentTransition(.identity)
            headerMiniBtn("chevron.up", enabled: expanded) { step(-1) }
            headerMiniBtn("chevron.down", enabled: index < count - 1) { step(1) }
        }
        .padding(.leading, expanded ? 23 : 0)
        .overlay(alignment: .leading) {
            headerMiniBtn("arrow.up.to.line", enabled: expanded, action: scrollToTop)
                .accessibilityLabel("Scroll to top")
                .help("Scroll to top")
                .scaleEffect(expanded ? 1 : 0.01)
                .frame(width: expanded ? 20 : 0)
                .opacity(expanded ? 1 : 0)
                .allowsHitTesting(expanded)
                .accessibilityHidden(!expanded)
        }
        .padding(.horizontal, 4).padding(.vertical, 3)
        .background(ReelHeaderStyle.background, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.6))
        .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
    }

    private func headerMiniBtn(_ symbol: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 9.5, weight: .bold))
                .foregroundStyle(Color.primary.opacity(enabled ? 0.88 : 0.28))
                .frame(width: 20, height: 20)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
    }
}

/// Reserve the media, caption and reply areas without making fake controls.
public struct ReelPlaceholder: View {
    public init() {}

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .opacity(0.05)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            HStack(spacing: 8) {
                Circle().frame(width: 24, height: 24)
                Capsule().frame(width: 104, height: 10)
            }.opacity(0.13)
            Capsule().frame(height: 9).opacity(0.09)
            Capsule().frame(width: 174, height: 9).opacity(0.09)
            Capsule().strokeBorder(lineWidth: 1).frame(height: 38).opacity(0.14)
        }
        .foregroundStyle(.primary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading feed")
        .allowsHitTesting(false)
    }
}
