import SwiftUI

// AppKit rounds the panel height. Use the same whole-point step for the
// viewport and every card so fractional offsets never accumulate down the feed.
public func reelStageHeight(_ available: CGFloat) -> CGFloat {
    max(560, min(800, available.rounded()))
}

/// Prepend fresh posts and append older history without reshuffling surviving cards.
public func stableReels<Item: Identifiable>(_ unseen: [Item], history: [Item] = [], order: [Item.ID]) -> [Item] {
    var pending = Dictionary((history + unseen).map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
    let retained = order.compactMap { pending.removeValue(forKey: $0) }
    return unseen.compactMap { pending.removeValue(forKey: $0.id) } + retained
        + history.compactMap { pending.removeValue(forKey: $0.id) }
}

/// Only new posts above the reader count as arrivals.
public struct ReelArrivals {
    public private(set) var posts = Set<String>()

    public init() {}

    public mutating func refresh(previous: [String], current: [String], active: String?,
                                 unseen: Set<String>, overflow: Set<String> = []) {
        posts.formIntersection(unseen)
        guard let active, let index = previous.firstIndex(of: active), current.contains(active) else { return }
        if index > 0 {
            posts.formUnion(unseen.subtracting(previous).subtracting(overflow))
        }
        visit(active, first: current.first)
    }

    public mutating func visit(_ id: String?, first: String?) {
        guard let id else { return }
        if id == first { self = Self() }
        else {
            posts.remove(id)
        }
    }
}

public struct ReelNotice: View {
    private let title: String
    private let action: () -> Void

    public init(_ title: String, action: @escaping () -> Void) {
        self.title = title
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.white)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .frame(height: 28)
                .background(Color.blue, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// Only the end of an uninterrupted user gesture can publish a selection.
/// Reopening, jumping or changing the target slot cancels the old gesture.
public struct ReelGesture {
    private var interacting = false

    public init() {}

    public mutating func cancel() { interacting = false }

    public mutating func finished(_ phase: ScrollPhase) -> Bool {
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
public struct ReelPager<Item: Identifiable, Page: View>: View {
    public let items: [Item]
    public let width: CGFloat
    public let height: CGFloat
    @Binding public var position: Item.ID?
    public var shown: Bool
    public var proxy: ScrollViewProxy?
    @ViewBuilder public let page: (Item, Bool) -> Page

    @State private var settledPage = 0
    @State private var visiblePages = 0...0
    @State private var scrolling = false
    @State private var gesture = ReelGesture()

    public init(
        items: [Item],
        width: CGFloat,
        height: CGFloat,
        position: Binding<Item.ID?>,
        shown: Bool = true,
        proxy: ScrollViewProxy? = nil,
        @ViewBuilder page: @escaping (Item, Bool) -> Page
    ) {
        self.items = items
        self.width = width
        self.height = height
        self._position = position
        self.shown = shown
        self.proxy = proxy
        self.page = page
    }

    private struct Target: Equatable {
        let id: Item.ID
        let index: Int
    }

    private var target: Target? {
        guard shown, !items.isEmpty else { return nil }
        let index = items.firstIndex { $0.id == position } ?? 0
        return Target(id: items[index].id, index: index)
    }

    public var body: some View {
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
            .transaction(value: items.map(\.id)) { $0.animation = nil }
        }
        .scrollIndicators(.hidden)
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: .constant(target?.id), anchor: .top)
        .onChange(of: target, initial: true) { old, next in
            gesture.cancel()
            guard let next else {
                scrolling = false
                return
            }
            if position != next.id { position = next.id }
            if old?.id == next.id {
                proxy?.scrollTo(next.id, anchor: .top)
                if old?.index != next.index {
                    DispatchQueue.main.async {
                        if !scrolling, target == next, visiblePages != next.index...next.index {
                            proxy?.scrollTo(next.id, anchor: .top)
                        }
                    }
                }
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
public struct ReelPostContent<Content: View>: View {
    @ViewBuilder public let content: () -> Content

    public init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }

    public var body: some View {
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
