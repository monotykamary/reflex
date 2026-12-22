import SwiftUI

/// Cross-platform formatting and reusable move action button for session transfer.
public enum MoveSummary {
    /// What changed, short enough for a menu line: each file's name once,
    /// the first few, then how many more.
    public static func brief(_ changed: [String], shown: Int = 3) -> String {
        var seen = Set<String>()
        let names = changed.map { ($0 as NSString).lastPathComponent }.filter { seen.insert($0).inserted }
        let head = names.prefix(shown).joined(separator: ", ")
        let rest = changed.count - names.prefix(shown).reduce(0) { n, name in
            n + changed.filter { ($0 as NSString).lastPathComponent == name }.count
        }
        return rest > 0 ? "\(head) and \(rest) more" : head
    }
}

/// Cross-platform Meniscus move menu trigger used on both macOS and iOS.
public struct SharedMoveButton<MenuContent: View>: View {
    public var tint: Color
    public var disabled: Bool
    @ViewBuilder public var menuContent: () -> MenuContent

    public init(tint: Color = .primary, disabled: Bool = false, @ViewBuilder menuContent: @escaping () -> MenuContent) {
        self.tint = tint
        self.disabled = disabled
        self.menuContent = menuContent
    }

    public var body: some View {
        Menu {
            menuContent()
        } label: {
            Image(systemName: "shippingbox")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(tint)
        }
        .tint(tint)
        .disabled(disabled)
        .accessibilityLabel("Move session to another machine")
    }
}
