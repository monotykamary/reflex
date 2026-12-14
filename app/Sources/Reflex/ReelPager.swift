import SwiftUI

/// Keep the current reading order across live rank changes. A re-open or
/// explicit jump to the top adopts the server ranking again.
func stableReels<Item: Identifiable>(_ latest: [Item], order: [Item.ID]) -> [Item] {
    var pending = Dictionary(latest.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
    var result = order.compactMap { pending.removeValue(forKey: $0) }
    for item in latest {
        if let fresh = pending.removeValue(forKey: item.id) { result.append(fresh) }
    }
    return result
}

/// Keep every scroll target in a permanent slot. A lazy stack can animate a
/// reused page through other pages when a fast swipe reverses during settling.
struct ReelPager<Item: Identifiable, Page: View>: View {
    let items: [Item]
    let width: CGFloat
    let height: CGFloat
    @Binding var position: Item.ID?
    @ViewBuilder let page: (Item, Bool) -> Page
    @State private var viewportPage = 0

    var body: some View {
        ScrollView(.vertical) {
            VStack(spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    Color.clear
                        .frame(width: width, height: height)
                        .overlay {
                            page(item, abs(index - viewportPage) <= 2 || item.id == position)
                        }
                        .clipped()
                        .contentShape(Rectangle())
                        .transition(.identity)
                        .id(item.id)
                }
            }
            .scrollTargetLayout()
            // Only suppress layout animations for changes in membership/order.
            // Paging, comments and media controls keep their own animations.
            .transaction(value: items.map(\.id)) { $0.animation = nil }
        }
        .scrollIndicators(.hidden)
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: $position)
        .frame(width: width, height: height)
        .onScrollGeometryChange(for: Int.self) { geometry in
            max(0, Int(geometry.visibleRect.midY / height))
        } action: { _, index in
            viewportPage = index
        }
    }
}

/// Let short posts pass wheel events to the pager. Only overflowing posts
/// need their own scroll view, bounded by the header and reply composer.
struct ReelPostContent<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        ViewThatFits(in: .vertical) {
            content().fixedSize(horizontal: false, vertical: true)
            ScrollView {
                content()
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.trailing, 8)
            }
            .scrollIndicators(.visible)
            .scrollIndicatorsFlash(onAppear: true)
            .contentShape(Rectangle())
        }
    }
}
