import SwiftUI

// AppKit rounds the panel height. Use the same whole-point step for the
// viewport and every card so fractional offsets never accumulate down the feed.
func reelStageHeight(_ available: CGFloat) -> CGFloat {
    max(560, min(800, available.rounded()))
}

/// Prepend fresh posts and append older history without reshuffling surviving cards.
func stableReels<Item: Identifiable>(_ unseen: [Item], history: [Item] = [], order: [Item.ID]) -> [Item] {
    var pending = Dictionary((history + unseen).map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
    let retained = order.compactMap { pending.removeValue(forKey: $0) }
    return unseen.compactMap { pending.removeValue(forKey: $0.id) } + retained
        + history.compactMap { pending.removeValue(forKey: $0.id) }
}

/// Keep every scroll target in a permanent slot. A lazy stack can animate a
/// reused page through other pages when a fast swipe reverses during settling.
struct ReelPager<Item: Identifiable, Page: View>: View {
    let items: [Item]
    let width: CGFloat
    let height: CGFloat
    @Binding var position: Item.ID?
    var shown = true
    var proxy: ScrollViewProxy?
    @ViewBuilder let page: (Item, Bool) -> Page
    // Keep the preloaded window fixed through a swipe. Moving it halfway
    // through a page mounted the next Markdown tree during the animation.
    @State private var settledPage = 0
    @State private var visiblePages = 0...0
    @State private var scrolling = false

    var body: some View {
        ScrollView(.vertical) {
            VStack(spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    Color.clear
                        .frame(width: width, height: height)
                        .overlay {
                            page(item, abs(index - settledPage) <= 2
                                 || visiblePages.contains(index) || item.id == position)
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
        // The panel stays mounted while ordered out. Ignore scroll callbacks
        // from hidden layout changes and release the old physical offset.
        .scrollPosition(id: Binding(
            get: { shown ? position : nil },
            set: { if shown { position = $0 } }
        ))
        .onChange(of: items.map(\.id)) { old, ids in
            guard shown, let position, ids.contains(position),
                  old.firstIndex(of: position) != ids.firstIndex(of: position) else { return }
            proxy?.scrollTo(position, anchor: .top)
        }
        .onChange(of: shown, initial: true) { _, visible in
            guard visible else { return }
            let target = position.flatMap { id in items.contains { $0.id == id } ? id : nil } ?? items.first?.id
            position = target
            // A surviving ID can move without changing the binding's value.
            if let target { proxy?.scrollTo(target, anchor: .top) }
        }
        .frame(width: width, height: height)
        .onScrollPhaseChange { _, phase, context in
            scrolling = phase != .idle
            if phase == .idle {
                settledPage = max(0, Int(context.geometry.visibleRect.midY / height))
            }
        }
        .onScrollGeometryChange(for: ClosedRange<Int>.self) { geometry in
            let rect = geometry.visibleRect
            let first = max(0, Int(floor(rect.minY / height)))
            return first...max(first, Int(ceil(rect.maxY / height)) - 1)
        } action: { _, range in
            // Fast flings can cross the preloaded window. Always mount the
            // visible pages, including both sides of a fractional offset.
            visiblePages = range
            if !scrolling && range.lowerBound == range.upperBound {
                settledPage = range.lowerBound
            }
        }
    }
}

/// Let short posts pass wheel events to the pager. Only overflowing posts
/// need their own scroll view, bounded by the header and reply composer.
struct ReelPostContent<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        let post = content().fixedSize(horizontal: false, vertical: true)
        ViewThatFits(in: .vertical) {
            post
            ScrollView {
                post
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.trailing, 8)
            }
            .scrollIndicators(.visible)
            .scrollIndicatorsFlash(onAppear: true)
            .contentShape(Rectangle())
        }
    }
}
