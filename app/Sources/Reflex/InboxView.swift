import SwiftUI

// Upgraded Instagram-like Inbox & personalized "For You" feed:
//   - Live blocking prompts ("Needs you") pinned at top with instant 1–9 keys.
//   - Durable "For You" cards scored by your active decision model across all
//     sessions, projects, and machines — with inline image/video carousels,
//     quick-reply options, freeform replies, snooze, resolve, and taste training.
//   - "All" board stream and "Resolved" history tabs so you never lose track of
//     decisions or have to scroll up through chat spam.

enum InboxTab: String, CaseIterable, Identifiable {
    case forYou = "For You"
    case all = "All"
    case resolved = "Resolved"
    var id: String { rawValue }
}

@MainActor
final class InboxModel: ObservableObject {
    static let shared = InboxModel()
    @Published var shown = false
    @Published var selected: Int?
    @Published var tab: InboxTab = .forYou
    @Published var projectFilter: String = ""
    /// The inbox's measured size (the window is larger and clear; this is
    /// the part that takes the mouse).
    @Published var size: CGSize = .zero
    /// The tallest the list may grow before it scrolls.
    @Published var maxList: CGFloat = 680
}

/// The end of an agent's screen, as prose: no rules, prompts, status lines
/// or hard wraps.
enum InboxText {
    private static let rule = CharacterSet(charactersIn: "─━═—-_│┃╭╮╰╯┌┐└┘├┤┬┴┼ ")
    private static let status = try! NSRegularExpression(pattern: #"^[*✻✽✶✳✢·⏵⎿]\s*\S+ for \d|esc to interrupt|\? for shortcuts|^⏵⏵|bypass permissions|accept edits"#,
                                                         options: [.caseInsensitive])

    static func gist(_ body: String) -> String {
        var paragraphs: [String] = []
        var current = ""
        func flush() {
            let t = current.trimmingCharacters(in: .whitespaces)
            if !t.isEmpty { paragraphs.append(t) }
            current = ""
        }
        for raw in body.components(separatedBy: .newlines) {
            let line = raw.replacingOccurrences(of: "\t", with: " ")
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.isEmpty || t.unicodeScalars.allSatisfy({ rule.contains($0) }) { flush(); continue }
            if ["❯", ">", "›", "$"].contains(t) || t.hasPrefix("❯ ") && t.count < 3 { flush(); continue }
            if status.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil { flush(); continue }
            var text = t
            for mark in ["⏺ ", "● ", "• "] where text.hasPrefix(mark) { text.removeFirst(mark.count) }
            if !current.isEmpty && (line.hasPrefix(" ") || !current.hasSuffix(".")) {
                current += " " + text
            } else {
                flush()
                current = text
            }
        }
        flush()
        return paragraphs.suffix(3).joined(separator: "\n")
    }
}

struct InboxView: View {
    static let width: CGFloat = 540

    @ObservedObject var store = Store.shared
    @ObservedObject var model = InboxModel.shared
    @ObservedObject var replies = Replies.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    @FocusState private var replyFocusedPostId: String?
    @State private var rowsHeight: CGFloat = 0
    @State private var showActivity = false
    var openPane: (String) -> Void
    var close: () -> Void

    private var liveAsks: [ItemInfo] {
        store.state.inbox.filter(asks).sorted { $0.at > $1.at }
    }
    private var liveUpdates: [ItemInfo] {
        store.state.inbox.filter { !asks($0) }.sorted { $0.at > $1.at }
    }
    private var items: [ItemInfo] { liveAsks + liveUpdates }
    private func asks(_ i: ItemInfo) -> Bool { !i.options.isEmpty }
    private var current: ItemInfo? { items.first(where: { $0.id == model.selected }) ?? liveAsks.first ?? items.first }

    private var visibleFeedPosts: [FeedPostInfo] {
        let base: [FeedPostInfo]
        switch model.tab {
        case .forYou: base = store.feed.forYou
        case .all: base = store.feed.all
        case .resolved: base = store.feed.resolved
        }
        guard !model.projectFilter.isEmpty else { return base }
        return base.filter { $0.project.caseInsensitiveCompare(model.projectFilter) == .orderedSame }
    }

    private var hasAnythingInActiveTab: Bool {
        if model.tab == .forYou {
            return !liveAsks.isEmpty || !visibleFeedPosts.isEmpty || !liveUpdates.isEmpty
        }
        return !visibleFeedPosts.isEmpty
    }

    private var nowMs: Int {
        store.serverNow > 0 ? store.serverNow : Int(Date().timeIntervalSince1970 * 1000)
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            tabAndFilterBar
            Divider().opacity(0.5)
            list
            if hasAnythingInActiveTab {
                Divider().opacity(0.5)
                footer
            }
        }
        .raySurface(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.vertical, 14)
        .frame(width: InboxView.width)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { model.size = $0 }
        .frame(maxHeight: .infinity, alignment: .top)
        .opacity(model.shown ? 1 : 0)
        .scaleEffect(model.shown || reduce ? 1 : 0.97, anchor: .trailing)
        .offset(x: model.shown || reduce ? 0 : 14)
        .blur(radius: model.shown || reduce ? 0 : 3)
        .animation(model.shown ? Motion.enter : Motion.exit, value: model.shown)
        .focusable()
        .focusEffectDisabled()
        .onKeyPress(phases: .down) { handle($0) }
        .onChange(of: model.shown, initial: true) { _, shown in
            if shown {
                replies.refresh(items, agents: store.state.agents)
                Task { await store.refreshFeed() }
            } else {
                replyFocusedPostId = nil
            }
        }
        .onChange(of: items.map(\.id)) { _, _ in replies.refresh(items, agents: store.state.agents) }
        .task(id: model.shown) {
            while model.shown && !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1.5))
                replies.refresh(items, agents: store.state.agents)
            }
        }
    }

    private func reply(_ item: ItemInfo) -> String? {
        Replies.session(of: item, in: store.state.agents) == nil ? nil : replies.text[item.id]
    }

    // MARK: Header & Tabs

    private var header: some View {
        HStack(spacing: 8) {
            Text("Inbox").font(.system(size: 14, weight: .semibold))
            if store.inboxBadgeCount > 0 {
                Text("\(store.inboxBadgeCount)").font(Type.count).foregroundStyle(.secondary)
                    .contentTransition(.numericText(value: Double(store.inboxBadgeCount)))
            }
            Spacer()
            if !store.state.herdr {
                Label(Settings.shared.usesCore ? "herdr-core unreachable" : "herdr unreachable", systemImage: "exclamationmark.triangle.fill")
                    .font(Type.meta).foregroundStyle(Tone.blocked)
            }
            if model.tab == .forYou && !liveUpdates.isEmpty {
                Button("Clear updates", action: clearUpdates)
                    .buttonStyle(.plain)
                    .font(Type.meta)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .rayPill(Capsule())
                    .help("Clear transient finished-turn updates")
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 42)
    }

    private var tabAndFilterBar: some View {
        VStack(spacing: 6) {
            HStack(spacing: 6) {
                ForEach(InboxTab.allCases) { t in
                    let active = model.tab == t
                    let count: Int = {
                        switch t {
                        case .forYou: return liveAsks.count + store.feed.forYou.count
                        case .all: return store.feed.all.count
                        case .resolved: return store.feed.resolved.count
                        }
                    }()
                    Button {
                        withAnimation(Motion.micro) { model.tab = t }
                    } label: {
                        HStack(spacing: 5) {
                            Text(t.rawValue)
                                .font(.system(size: 12, weight: active ? .semibold : .medium))
                            if count > 0 {
                                Text("\(count)")
                                    .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                                    .monospacedDigit()
                                    .foregroundStyle(active ? .primary : .secondary)
                            }
                        }
                        .foregroundStyle(active ? .primary : .secondary)
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(Color.primary.opacity(active ? 0.12 : 0.04), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
                Spacer()
            }
            .padding(.horizontal, 14)

            if store.feed.projects.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 5) {
                        projectPill("All projects", value: "")
                        ForEach(store.feed.projects, id: \.self) { proj in
                            projectPill(proj, value: proj)
                        }
                    }
                    .padding(.horizontal, 14)
                }
            }
        }
        .padding(.bottom, 8)
    }

    private func projectPill(_ label: String, value: String) -> some View {
        let on = model.projectFilter == value
        return Button {
            withAnimation(Motion.micro) { model.projectFilter = value }
        } label: {
            Text(label)
                .font(.system(size: 11, weight: on ? .semibold : .regular))
                .foregroundStyle(on ? .primary : .secondary)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Color.primary.opacity(on ? 0.12 : 0.04), in: Capsule())
        }
        .buttonStyle(.plain)
    }

    // MARK: List

    @ViewBuilder private var list: some View {
        if !hasAnythingInActiveTab {
            VStack(spacing: 6) {
                Image(systemName: model.tab == .resolved ? "tray" : "checkmark.circle")
                    .font(.system(size: 26, weight: .light))
                    .foregroundStyle(Tone.done)
                Text(model.tab == .forYou ? "All clear" : model.tab == .all ? "No board posts yet" : "Nothing resolved yet")
                    .font(Type.title)
                Text(model.tab == .forYou
                     ? "Nothing needs you right now. Agents can post decisions & media via `reflex post`."
                     : "Posts across your sessions, projects, and machines appear here.")
                    .font(Type.meta)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 28)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 30)
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        if model.tab == .forYou && !liveAsks.isEmpty {
                            section("Needs you now", count: liveAsks.count)
                            ForEach(liveAsks) { item in
                                AskRow(item: item,
                                       harness: HarnessLogo.harness(for: item, agent: store.state.agents.first { $0.pane == item.pane }),
                                       reply: reply(item),
                                       selected: item.id == current?.id,
                                       now: nowMs,
                                       pending: store.state.pending.first { $0.item == item.id },
                                       answer: { answer(item, $0) },
                                       dismiss: { dismiss(item) },
                                       open: { if !item.pane.isEmpty { openPane(item.pane) } })
                                    .id(item.id)
                                    .onTapGesture { instantly { model.selected = item.id } }
                                    .simultaneousGesture(TapGesture(count: 2).onEnded {
                                        if !item.pane.isEmpty { openPane(item.pane) }
                                    })
                            }
                        }

                        if !visibleFeedPosts.isEmpty {
                            if model.tab == .forYou {
                                section("For you", count: visibleFeedPosts.count)
                            }
                            ForEach(visibleFeedPosts) { post in
                                FeedCard(
                                    post: post,
                                    now: nowMs,
                                    replyFocus: $replyFocusedPostId,
                                    onReply: { text, key, resolve in
                                        store.replyFeed(post: post, text: text, choiceKey: key, resolve: resolve)
                                    },
                                    onResolve: { store.resolveFeed(post) },
                                    onSnooze: { store.snoozeFeed(post, minutes: 60) },
                                    onDismiss: { less in store.dismissFeed(post, lessLikeThis: less) },
                                    onOpen: { if !post.authorPane.isEmpty { openPane(post.authorPane) } }
                                )
                                .id(post.id)
                            }
                        }

                        if model.tab == .forYou && !liveUpdates.isEmpty {
                            Button {
                                withAnimation(Motion.micro) { showActivity.toggle() }
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: showActivity ? "chevron.down" : "chevron.right")
                                        .font(.system(size: 10, weight: .semibold))
                                    Text("Recent turns (\(liveUpdates.count))")
                                        .font(.system(size: 11, weight: .medium))
                                    Spacer()
                                }
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 10)
                                .padding(.top, 4)
                            }
                            .buttonStyle(.plain)

                            if showActivity {
                                ForEach(liveUpdates) { item in
                                    AskRow(item: item,
                                           harness: HarnessLogo.harness(for: item, agent: store.state.agents.first { $0.pane == item.pane }),
                                           reply: reply(item),
                                           selected: item.id == current?.id,
                                           now: nowMs,
                                           pending: store.state.pending.first { $0.item == item.id },
                                           answer: { answer(item, $0) },
                                           dismiss: { dismiss(item) },
                                           open: { if !item.pane.isEmpty { openPane(item.pane) } })
                                        .id(item.id)
                                        .onTapGesture { instantly { model.selected = item.id } }
                                        .simultaneousGesture(TapGesture(count: 2).onEnded {
                                            if !item.pane.isEmpty { openPane(item.pane) }
                                        })
                                }
                            }
                        }
                    }
                    .padding(10)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowsHeight = $0 }
                }
                .scrollIndicators(.hidden)
                .frame(height: min(max(rowsHeight, 60), model.maxList))
                .onChange(of: model.selected) { _, id in
                    if let id { instantly { proxy.scrollTo(id) } }
                }
            }
            .animation(Motion.pick(Motion.spring, reduce: reduce), value: visibleFeedPosts.map(\.id))
        }
    }

    private func section(_ title: String, count: Int) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.secondary)
            Text("\(count)")
                .font(.system(size: 10.5, weight: .medium, design: .rounded))
                .foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 6)
        .padding(.top, 2)
    }

    private var footer: some View {
        HStack(spacing: 14) {
            ForEach(hints, id: \.0) { k, v in
                HStack(spacing: 4) {
                    Text(k).font(Type.count).foregroundStyle(.secondary)
                    Text(v).font(Type.meta).foregroundStyle(.tertiary)
                }
            }
            Spacer()
            Text("reflex post · reflex feed")
                .font(.system(size: 10, design: .monospaced))
                .foregroundStyle(.quaternary)
        }
        .padding(.horizontal, 14)
        .frame(height: 34)
    }

    private var hints: [(String, String)] {
        var h = [("⏎", "open"), ("esc", "close")]
        if let c = current, asks(c) { h.insert(("1–\(c.options.count)", "answer"), at: 0) }
        return h
    }

    // MARK: Actions

    private func instantly(_ f: () -> Void) {
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t, f)
    }

    private func answer(_ item: ItemInfo, _ key: String) { store.answer(item: item, key: key) }
    private func dismiss(_ item: ItemInfo) { store.dismiss([item.id]) }
    private func clearUpdates() { store.dismiss(liveUpdates.map(\.id)) }

    private func move(_ delta: Int) {
        guard !items.isEmpty else { return }
        let i = items.firstIndex(where: { $0.id == current?.id }) ?? 0
        instantly { model.selected = items[max(0, min(items.count - 1, i + delta))].id }
    }

    private func handle(_ press: KeyPress) -> KeyPress.Result {
        if press.key == .escape {
            if replyFocusedPostId != nil {
                replyFocusedPostId = nil
                return .handled
            }
            close()
            return .handled
        }
        // Don't hijack typing while the user is composing a reply in a card.
        if replyFocusedPostId != nil { return .ignored }

        switch press.key {
        case .return:
            if let c = current, !c.pane.isEmpty { openPane(c.pane) }
            return .handled
        case .downArrow: move(1); return .handled
        case .upArrow: move(-1); return .handled
        default: break
        }
        switch press.characters.lowercased() {
        case "j": move(1)
        case "k": move(-1)
        case "e":
            if let c = current { move(1); dismiss(c) }
        case let d where d.count == 1 && "123456789".contains(d):
            if let c = current, c.options.contains(where: { $0.key == d }) { answer(c, d) }
        default:
            return .ignored
        }
        return .handled
    }
}

// MARK: - Instagram-like For You Feed Card

private struct FeedCard: View {
    let post: FeedPostInfo
    let now: Int
    var replyFocus: FocusState<String?>.Binding
    let onReply: (String, String?, Bool) -> Void
    let onResolve: () -> Void
    let onSnooze: () -> Void
    let onDismiss: (Bool) -> Void
    let onOpen: () -> Void

    @State private var expanded = false
    @State private var draft = ""
    @State private var hover = false

    private var kindColor: Color {
        switch post.kind {
        case "decision", "question": return Tone.blocked
        case "review": return Tone.route
        case "blocker": return Color.red
        case "discovery": return Tone.done
        default: return Tone.working
        }
    }

    private var kindLabel: String {
        switch post.kind {
        case "decision": return "Decision"
        case "review": return "Review"
        case "blocker": return "Blocker"
        case "discovery": return "Discovery"
        case "question": return "Question"
        default: return "Update"
        }
    }

    private var ago: String {
        let s = max(0, (now - post.updatedAt) / 1000)
        if s < 5 { return "now" }
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m" }
        if s < 86400 { return "\(s / 3600)h" }
        return "\(s / 86400)d"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // IG-style author header
            HStack(spacing: 8) {
                HarnessLogo(harness: post.authorKind, size: 22, tile: true)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text(post.authorName)
                            .font(.system(size: 12.5, weight: .semibold))
                            .lineLimit(1)
                        if !post.project.isEmpty {
                            Text("· \(post.project)")
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        if !post.machine.isEmpty {
                            MachineChip(machine: post.machine)
                        }
                    }
                    HStack(spacing: 5) {
                        Text(kindLabel)
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(kindColor)
                            .padding(.horizontal, 6).padding(.vertical, 1.5)
                            .background(kindColor.opacity(0.14), in: Capsule())
                        if post.userUrgency == "urgent" && post.status == "open" {
                            Circle().fill(Tone.blocked).frame(width: 5, height: 5)
                        }
                        if !post.userReason.isEmpty {
                            Text(post.userReason)
                                .font(.system(size: 10.5))
                                .foregroundStyle(.tertiary)
                                .lineLimit(1)
                        }
                        Text("· \(ago)")
                            .font(.system(size: 10.5))
                            .foregroundStyle(.tertiary)
                            .monospacedDigit()
                    }
                }
                Spacer(minLength: 4)
                HStack(spacing: 3) {
                    if !post.authorPane.isEmpty {
                        cardIcon("arrow.up.forward", help: "Open terminal", action: onOpen)
                    }
                    if post.status == "open" {
                        cardIcon("clock", help: "Snooze 1 hour", action: onSnooze)
                        cardIcon("checkmark", help: "Mark resolved", action: onResolve)
                        cardIcon("hand.thumbsdown", help: "Less like this (trains decision model)", action: { onDismiss(true) })
                        cardIcon("xmark", help: "Dismiss", action: { onDismiss(false) })
                    }
                }
            }

            // Full-bleed inline visual preview carousel (images + videos)
            if !post.visualMedia.isEmpty {
                FeedMediaCarousel(media: post.visualMedia)
            }

            // Title & caption
            VStack(alignment: .leading, spacing: 4) {
                Text(post.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)

                if !post.body.isEmpty {
                    Text(post.body)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .lineLimit(expanded ? nil : 4)
                        .fixedSize(horizontal: false, vertical: true)
                        .onTapGesture {
                            withAnimation(Motion.micro) { expanded.toggle() }
                        }
                    if post.body.count > 220 {
                        Button(expanded ? "Show less" : "More") {
                            withAnimation(Motion.micro) { expanded.toggle() }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.tertiary)
                    }
                }
            }

            // Attached non-media files (e.g. CHECKLIST.md)
            FeedFileChips(files: post.fileAttachments)

            // Quick-reply options (a non-blocking level above AskUserQuestion)
            if post.status == "open" && !post.options.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(post.options) { opt in
                        Button {
                            onReply(opt.label, opt.key, true)
                        } label: {
                            HStack(spacing: 8) {
                                KeyCap(key: opt.key, tint: kindColor)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(opt.label)
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(.primary)
                                        .multilineTextAlignment(.leading)
                                    if let detail = opt.detail, !detail.isEmpty {
                                        Text(detail)
                                            .font(.system(size: 11))
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 8).padding(.vertical, 6)
                            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(Pressable())
                    }
                }
            }

            // Thread replies
            if !post.replies.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(post.replies.suffix(3)) { r in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(r.authorLabel)
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.primary)
                            Text(r.body)
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                                .lineLimit(3)
                        }
                    }
                }
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            // Inline freeform reply composer (resolves & delivers straight back to agent)
            if post.status == "open" {
                HStack(spacing: 6) {
                    TextField("Reply to \(post.authorName)…", text: $draft)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                        .focused(replyFocus, equals: post.id)
                        .onSubmit(sendDraft)
                    Button(action: sendDraft) {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 17))
                            .foregroundStyle(draft.trimmingCharacters(in: .whitespaces).isEmpty ? Color.secondary.opacity(0.35) : kindColor)
                    }
                    .buttonStyle(.plain)
                    .disabled(draft.trimmingCharacters(in: .whitespaces).isEmpty)
                    .help("Send reply to \(post.authorName) and resolve")
                }
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(Color.primary.opacity(0.055), in: Capsule())
            } else if let by = post.resolvedBy {
                HStack(spacing: 5) {
                    Image(systemName: post.status == "resolved" ? "checkmark.circle.fill" : "minus.circle")
                        .font(.system(size: 11))
                        .foregroundStyle(post.status == "resolved" ? Tone.done : .secondary)
                    Text("\(post.status.capitalized) by \(by)")
                        .font(.system(size: 11))
                        .foregroundStyle(.tertiary)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(hover ? 0.065 : 0.045), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(
                    post.status == "open" && post.userUrgency == "urgent" ? kindColor.opacity(0.28) : Color.primary.opacity(0.07),
                    lineWidth: 1
                )
        )
        .onHover { h in withAnimation(Motion.micro) { hover = h } }
    }

    private func sendDraft() {
        let t = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        draft = ""
        replyFocus.wrappedValue = nil
        onReply(t, nil, true)
    }

    private func cardIcon(_ name: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name)
                .font(.system(size: 10, weight: .semibold))
                .frame(width: 22, height: 22)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .help(help)
    }
}

// MARK: - Live Blocking Prompt Row (preserved for instant 1-9 terminal prompts)

private struct AskRow: View {
    var item: ItemInfo
    var harness: String?
    var reply: String?
    var selected: Bool
    var now: Int
    var pending: PendingInfo?
    var answer: (String) -> Void
    var dismiss: () -> Void
    var open: () -> Void
    @ObservedObject private var lifetime = BoatLifetime.shared
    @State private var hover = false

    private var tone: Color {
        if item.pane.hasPrefix("bg:") { return item.title.hasPrefix("needs") ? Tone.blocked : Tone.done }
        return Tone.ofItem(item.kind)
    }
    private var gist: String { InboxText.gist(item.body) }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Circle().fill(tone).frame(width: 7, height: 7)
                HStack(spacing: 5) {
                    if let harness {
                        HarnessLogo(harness: harness, size: 14, tile: false)
                    }
                    Text(item.agent).font(Type.title).lineLimit(1)
                }
                let m = Machines.machine(of: item.pane)
                MachineChip(machine: m)
                let noteTitle: String = {
                    if !m.isEmpty, lifetime.resuming.contains(m) { return "resuming \(m)…" }
                    if !m.isEmpty, lifetime.isDown(m), !item.options.isEmpty { return "\(item.title) · paused (resumes on answer)" }
                    return item.title
                }()
                Text(noteTitle).font(Type.meta).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength: 6)
                ZStack(alignment: .trailing) {
                    Text(ago).font(Type.meta).foregroundStyle(.tertiary).monospacedDigit()
                        .opacity(hover ? 0 : 1)
                    HStack(spacing: 2) {
                        if !item.pane.isEmpty { icon("arrow.up.forward", help: "Open (⏎)", action: open) }
                        icon("xmark", help: "Clear (E)", action: dismiss)
                    }
                    .opacity(hover ? 1 : 0)
                }
            }
            if let reply {
                Text(reply)
                    .font(Type.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(selected ? 8 : 2)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 15)
            } else if !gist.isEmpty {
                Text(gist)
                    .font(Type.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(selected ? 6 : 2)
                    .truncationMode(.head)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 15)
            }
            if let p = pending {
                Label(p.label.bare, systemImage: "arrow.turn.down.right").font(Type.meta).foregroundStyle(.secondary).lineLimit(1)
                    .padding(.leading, 15)
            } else if !item.options.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(item.options) { o in
                        Button { answer(o.key) } label: {
                            HStack(spacing: 8) {
                                KeyCap(key: o.key, tint: tone)
                                Text(o.label).font(Type.body).lineLimit(2)
                                Spacer(minLength: 0)
                            }
                            .padding(.vertical, 3)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(Pressable())
                    }
                }
                .padding(.leading, 15)
                .padding(.top, 2)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .modifier(Selected(on: selected))
        .onHover { h in withAnimation(Motion.micro) { hover = h } }
        .animation(Motion.enter, value: pending?.id)
    }

    private func icon(_ name: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: name).font(.system(size: 10, weight: .semibold))
                .frame(width: 22, height: 20)
                .rayPill(RoundedRectangle(cornerRadius: 6, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .help(help)
    }

    private var ago: String {
        let s = max(0, (now - item.at) / 1000)
        if s < 5 { return "now" }
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m" }
        if s < 86400 { return "\(s / 3600)h" }
        return "\(s / 86400)d"
    }
}

private struct Selected: ViewModifier {
    var on: Bool
    func body(content: Content) -> some View {
        content.background(Color.primary.opacity(on ? 0.1 : 0), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}
