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

/// Only the end of an uninterrupted user gesture can publish a selection.
/// Reopening, jumping or changing the target slot cancels the old gesture.
struct ReelGesture {
    private var interacting = false

    mutating func cancel() { interacting = false }

    mutating func finished(_ phase: ScrollPhase) -> Bool {
        switch phase {
        case .interacting:
            interacting = true
        case .animating:
            cancel()
        case .idle:
            defer { cancel() }
            return interacting
        default:
            break
        }
        return false
    }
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
    @State private var gesture = ReelGesture()

    // Include the slot so a prepend realigns a surviving ID. Hidden panels
    // have no target, even though the cards (and reply drafts) stay alive.
    private struct Target: Equatable {
        let id: Item.ID
        let index: Int
    }

    private var target: Target? {
        guard shown, !items.isEmpty else { return nil }
        let index = items.firstIndex { $0.id == position } ?? 0
        return Target(id: items[index].id, index: index)
    }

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
        // One path from selection to offset. A two-way scrollPosition
        // binding can echo the old offset into the selection during restore
        // and fight scrollTo repeatedly within the same SwiftUI frame.
        .scrollPosition(id: .constant(target?.id), anchor: .top)
        .onChange(of: target, initial: true) { old, next in
            gesture.cancel()
            guard let next else {
                scrolling = false
                return
            }
            if position != next.id { position = next.id }
            // SwiftUI follows a new ID (including keyboard animations).
            // Only realign explicitly when the same ID changes slots.
            if old?.id == next.id {
                proxy?.scrollTo(next.id, anchor: .top)
            }
        }
        .frame(width: width, height: height)
        .onScrollPhaseChange { _, phase, context in
            guard shown else { return }
            scrolling = phase != .idle
            let finished = gesture.finished(phase)
            guard phase == .idle else { return }
            let index = max(0, Int(context.geometry.visibleRect.midY / height))
            settledPage = index
            if finished, items.indices.contains(index), position != items[index].id {
                position = items[index].id
            }
        }
        .onScrollGeometryChange(for: ClosedRange<Int>.self) { geometry in
            let rect = geometry.visibleRect
            let first = max(0, Int(floor(rect.minY / height)))
            return first...max(first, Int(ceil(rect.maxY / height)) - 1)
        } action: { _, range in
            // Fast flings can cross the preloaded window. Always mount the
            // visible pages, including both sides of a fractional offset.
            guard shown else { return }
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
