import SwiftUI

// TikTok / Instagram Reels-style fullscreen doomscroll "For You" feed for Desktop:
//   - Full-bleed vertical snap-paging stage with images, auto-playing videos,
//     audio previews (waveform + scrubber), and rich editorial text cards.
//   - Floating translucent top tabs (For You · All · Resolved) and position badge.
//   - Right-side overlaid action rail (Open terminal, Sound/Mute, Fullscreen,
//     Reply/Thread, Resolve, Snooze, Less like this, Dismiss) with labels +
//     instant hover tooltips.
//   - Bottom-overlaid Markdown title/description (uniform font size), quick-reply
//     choice pills, and vertically centered auto-growing reply composer.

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
    /// True while a feed video is presented in fullscreen (hides Inbox + edge rail).
    @Published var videoFullScreen = false
    /// Session-wide mute preference for inline video reels (audio reels auto-unmute on play).
    @Published var muted = true
    /// Keyboard trigger: increments when Space is pressed outside the reply box.
    @Published var playToggleTick = 0
    /// Keyboard trigger: steps horizontal carousel slides on the active reel.
    @Published var slideStepTick = 0
    @Published var slideStepDelta = 0
    /// Measured card size so the transparent floating window only takes mouse over it.
    @Published var size: CGSize = .zero
    /// Tallest height for the vertical Reels stage.
    @Published var maxList: CGFloat = 740
}

/// Lightweight Markdown renderer for Reels overlays: preserves bold, italic,
/// strikethrough, inline code, links, lists, and blockquotes while keeping
/// headings (`#`, `##`, `###`) at the exact body font size (never enlarged).
enum FeedMarkdown {
    private static let inlineOpts = AttributedString.MarkdownParsingOptions(
        allowsExtendedAttributes: false,
        interpretedSyntax: .inlineOnlyPreservingWhitespace,
        failurePolicy: .returnPartiallyParsedIfPossible
    )

    static func inline(_ text: String, fontSize: CGFloat = 12.5) -> AttributedString {
        var parsed = (try? AttributedString(markdown: text, options: inlineOpts)) ?? AttributedString(text)
        styleInlineCode(&parsed, fontSize: fontSize)
        return parsed
    }

    static func body(_ raw: String, fontSize: CGFloat = 12.5) -> AttributedString {
        let lines = raw.components(separatedBy: .newlines)
        var out = AttributedString()
        var first = true
        var inFence = false

        func appendLine(_ attr: AttributedString) {
            if !first { out.append(AttributedString("\n")) }
            first = false
            out.append(attr)
        }

        for rawLine in lines {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                inFence.toggle()
                continue
            }
            if inFence {
                var codeLine = AttributedString(rawLine)
                codeLine.font = .system(size: max(10, fontSize - 0.5), design: .monospaced)
                codeLine.foregroundColor = Color.white.opacity(0.92)
                codeLine.backgroundColor = Color.white.opacity(0.11)
                appendLine(codeLine)
                continue
            }
            if let heading = stripHeading(trimmed) {
                var h = inline(heading, fontSize: fontSize)
                h.font = .system(size: fontSize, weight: .semibold)
                h.foregroundColor = .white
                appendLine(h)
                continue
            }
            if trimmed.hasPrefix("> ") {
                var line = AttributedString("│ ")
                line.foregroundColor = Color.white.opacity(0.45)
                var q = inline(String(trimmed.dropFirst(2)), fontSize: fontSize)
                q.foregroundColor = Color.white.opacity(0.76)
                line.append(q)
                appendLine(line)
                continue
            }
            appendLine(inline(replaceLeadingBullet(rawLine), fontSize: fontSize))
        }
        return out
    }

    private static func styleInlineCode(_ attr: inout AttributedString, fontSize: CGFloat) {
        for run in attr.runs {
            if let intent = run.inlinePresentationIntent, intent.contains(.code) {
                attr[run.range].font = .system(size: max(10, fontSize - 0.5), design: .monospaced)
                attr[run.range].foregroundColor = .white
                attr[run.range].backgroundColor = Color.white.opacity(0.14)
            }
        }
    }

    private static func stripHeading(_ trimmed: String) -> String? {
        var hashes = 0
        for ch in trimmed {
            if ch == "#" { hashes += 1 } else { break }
        }
        guard (1...6).contains(hashes) else { return nil }
        let idx = trimmed.index(trimmed.startIndex, offsetBy: hashes)
        guard idx < trimmed.endIndex, trimmed[idx] == " " else { return nil }
        let rest = trimmed[trimmed.index(after: idx)...].trimmingCharacters(in: .whitespaces)
        return rest.isEmpty ? nil : rest
    }

    private static func replaceLeadingBullet(_ line: String) -> String {
        let indent = line.prefix(while: { $0 == " " || $0 == "\t" })
        let rest = line.dropFirst(indent.count)
        if rest.hasPrefix("- ") || rest.hasPrefix("* ") {
            return String(indent) + "• " + String(rest.dropFirst(2))
        }
        return line
    }
}

/// The end of an agent's screen, as prose: no rules, prompts, status lines
/// or hard wraps.
enum InboxText {
    private static let rule = CharacterSet(charactersIn: "─━═—-_│┃╭╮╰╯┌┐└┘├┤┬┴┼ ")
    private static let status = try! NSRegularExpression(
        pattern: #"^[*✻✽✶✳✢·⏵⎿]\s*\S+ for \d|esc to interrupt|\? for shortcuts|^⏵⏵|bypass permissions|accept edits"#,
        options: [.caseInsensitive]
    )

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
            if ["❯", ">", "›", "$"].contains(t) || (t.hasPrefix("❯ ") && t.count < 3) { flush(); continue }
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

private enum InboxReelItem: Identifiable, Hashable {
    case live(ItemInfo)
    case post(FeedPostInfo)

    var id: String {
        switch self {
        case .live(let i): return "live_\(i.id)"
        case .post(let p): return p.id
        }
    }

    var pane: String {
        switch self {
        case .live(let i): return i.pane
        case .post(let p): return p.authorPane
        }
    }
}

struct InboxView: View {
    static let width: CGFloat = 460

    @ObservedObject var store = Store.shared
    @ObservedObject var model = InboxModel.shared
    @ObservedObject var replies = Replies.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    @FocusState private var replyFocusedPostId: String?
    @State private var activeReelId: String?
    var openPane: (String) -> Void
    var close: () -> Void

    private var liveAsks: [ItemInfo] {
        store.state.inbox.filter(asks).sorted { $0.at > $1.at }
    }
    private func asks(_ i: ItemInfo) -> Bool { !i.options.isEmpty }

    private var visibleFeedPosts: [FeedPostInfo] {
        switch model.tab {
        case .forYou: return store.feed.forYou
        case .all: return store.feed.all
        case .resolved: return store.feed.resolved
        }
    }

    private var reels: [InboxReelItem] {
        var list: [InboxReelItem] = []
        if model.tab == .forYou {
            list.append(contentsOf: liveAsks.map { .live($0) })
        }
        list.append(contentsOf: visibleFeedPosts.map { .post($0) })
        return list
    }

    private var currentIndex: Int {
        guard let activeReelId, let idx = reels.firstIndex(where: { $0.id == activeReelId }) else { return 0 }
        return idx
    }

    private var currentReel: InboxReelItem? {
        guard !reels.isEmpty else { return nil }
        return reels[max(0, min(currentIndex, reels.count - 1))]
    }

    private var stageHeight: CGFloat {
        max(560, min(800, model.maxList))
    }

    private var nowMs: Int {
        store.serverNow > 0 ? store.serverNow : Int(Date().timeIntervalSince1970 * 1000)
    }

    var body: some View {
        ZStack(alignment: .top) {
            // Vertical snap-paging TikTok / Reels stage
            if reels.isEmpty {
                emptyStage
            } else {
                ScrollView(.vertical) {
                    LazyVStack(spacing: 0) {
                        ForEach(reels) { entry in
                            reelRow(entry)
                                .frame(width: InboxView.width, height: stageHeight)
                                .id(entry.id)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollIndicators(.hidden)
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: $activeReelId)
                .frame(width: InboxView.width, height: stageHeight)
            }

            // Floating translucent TikTok-style top tab bar & navigation
            floatingHeader
        }
        .frame(width: InboxView.width, height: stageHeight)
        .background(Color(red: 0.025, green: 0.025, blue: 0.038))
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(Color.white.opacity(0.12), lineWidth: 0.85)
        )
        .shadow(color: .black.opacity(0.45), radius: 28, y: 12)
        .padding(.vertical, 14)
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
                replies.refresh(liveAsks, agents: store.state.agents)
                Task { await store.refreshFeed() }
                syncActiveReel()
            } else {
                replyFocusedPostId = nil
            }
        }
        .onChange(of: model.tab) { _, _ in
            replyFocusedPostId = nil
            activeReelId = reels.first?.id
        }
        .onChange(of: reels.map(\.id)) { _, _ in
            syncActiveReel()
        }
        .onChange(of: liveAsks.map(\.id)) { _, _ in
            replies.refresh(liveAsks, agents: store.state.agents)
        }
        .task(id: model.shown) {
            while model.shown && !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1.5))
                replies.refresh(liveAsks, agents: store.state.agents)
            }
        }
    }

    private func syncActiveReel() {
        if let id = activeReelId, reels.contains(where: { $0.id == id }) { return }
        activeReelId = reels.first?.id
    }

    private func reply(_ item: ItemInfo) -> String? {
        Replies.session(of: item, in: store.state.agents) == nil ? nil : replies.text[item.id]
    }

    @ViewBuilder
    private func reelRow(_ entry: InboxReelItem) -> some View {
        let resolvedActiveId: String = activeReelId ?? reels.first?.id ?? ""
        let isActive = entry.id == resolvedActiveId
        switch entry {
        case .live(let item):
            LivePromptReelCard(
                item: item,
                harness: HarnessLogo.harness(for: item, agent: store.state.agents.first { $0.pane == item.pane }) ?? "",
                reply: reply(item),
                now: nowMs,
                pending: store.state.pending.first { $0.item == item.id },
                answer: { store.answer(item: item, key: $0) },
                dismiss: { store.dismiss([item.id]) },
                open: { if !item.pane.isEmpty { openPane(item.pane) } }
            )
        case .post(let post):
            FeedReelCard(
                post: post,
                now: nowMs,
                isActive: isActive,
                replyFocus: $replyFocusedPostId,
                onReply: { text, key, resolve in
                    store.replyFeed(post: post, text: text, choiceKey: key, resolve: resolve)
                },
                onResolve: { store.resolveFeed(post) },
                onSnooze: { store.snoozeFeed(post, minutes: 60) },
                onDismiss: { less in store.dismissFeed(post, lessLikeThis: less) },
                onOpen: { if !post.authorPane.isEmpty { openPane(post.authorPane) } }
            )
        }
    }

    // MARK: Floating Header & Empty Stage

    private var floatingHeader: some View {
        HStack(spacing: 6) {
            HStack(spacing: 2) {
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
                        HStack(spacing: 4) {
                            Text(t.rawValue)
                                .font(.system(size: 11.5, weight: active ? .semibold : .medium))
                            if count > 0 {
                                Text("\(count)")
                                    .font(.system(size: 10, weight: .bold, design: .rounded))
                                    .monospacedDigit()
                                    .opacity(active ? 0.95 : 0.7)
                            }
                        }
                        .foregroundStyle(active ? Color.white : Color.white.opacity(0.68))
                        .padding(.horizontal, 9).padding(.vertical, 5)
                        .background(Color.white.opacity(active ? 0.2 : 0), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(3)
            .background(.black.opacity(0.52), in: Capsule())
            .overlay(Capsule().strokeBorder(.white.opacity(0.14), lineWidth: 0.6))

            Spacer(minLength: 4)

            if !store.state.herdr {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(Tone.blocked)
                    .padding(6)
                    .background(.black.opacity(0.52), in: Circle())
                    .help(Settings.shared.usesCore ? "herdr-core unreachable" : "herdr unreachable")
            }

            if reels.count > 1 {
                HStack(spacing: 3) {
                    Text("\(currentIndex + 1)/\(reels.count)")
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .monospacedDigit()
                        .foregroundStyle(.white.opacity(0.88))
                        .padding(.horizontal, 6)
                    headerMiniBtn("chevron.up", enabled: currentIndex > 0) { stepReel(-1) }
                    headerMiniBtn("chevron.down", enabled: currentIndex < reels.count - 1) { stepReel(1) }
                }
                .padding(.horizontal, 4).padding(.vertical, 3)
                .background(.black.opacity(0.52), in: Capsule())
                .overlay(Capsule().strokeBorder(.white.opacity(0.14), lineWidth: 0.6))
            }

            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(.white.opacity(0.86))
                    .frame(width: 26, height: 26)
                    .background(.black.opacity(0.52), in: Circle())
                    .overlay(Circle().strokeBorder(.white.opacity(0.14), lineWidth: 0.6))
            }
            .buttonStyle(.plain)
            .help("Close (Esc)")
        }
        .padding(.horizontal, 12)
        .padding(.top, 11)
        .padding(.bottom, 16)
        .background(
            LinearGradient(
                colors: [.black.opacity(0.72), .black.opacity(0.28), .clear],
                startPoint: .top,
                endPoint: .bottom
            )
            .allowsHitTesting(false)
        )
    }

    private func headerMiniBtn(_ symbol: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 9.5, weight: .bold))
                .foregroundStyle(.white.opacity(enabled ? 0.9 : 0.3))
                .frame(width: 20, height: 20)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
    }

    private var emptyStage: some View {
        ZStack {
            ReelBackdrop(kind: "update")
            VStack(spacing: 8) {
                Image(systemName: model.tab == .resolved ? "tray" : "checkmark.circle")
                    .font(.system(size: 32, weight: .light))
                    .foregroundStyle(Tone.done)
                Text(model.tab == .forYou ? "All clear" : model.tab == .all ? "No board posts yet" : "Nothing resolved yet")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
                Text(model.tab == .forYou
                     ? "Nothing needs you right now. Agents can post decisions, images, video, or audio via `reflex post`."
                     : "Posts across your sessions, projects, and machines appear here.")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.white.opacity(0.66))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 36)
            }
        }
        .frame(width: InboxView.width, height: stageHeight)
    }

    // MARK: Keyboard Navigation

    private func stepReel(_ delta: Int) {
        guard !reels.isEmpty else { return }
        let next = max(0, min(reels.count - 1, currentIndex + delta))
        withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
            activeReelId = reels[next].id
        }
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
        if replyFocusedPostId != nil { return .ignored }

        switch press.key {
        case .downArrow: stepReel(1); return .handled
        case .upArrow: stepReel(-1); return .handled
        case .leftArrow:
            model.slideStepDelta = -1
            model.slideStepTick += 1
            return .handled
        case .rightArrow:
            model.slideStepDelta = 1
            model.slideStepTick += 1
            return .handled
        case .space:
            model.playToggleTick += 1
            return .handled
        case .return:
            if let pane = currentReel?.pane, !pane.isEmpty { openPane(pane) }
            return .handled
        default: break
        }

        switch press.characters.lowercased() {
        case "j": stepReel(1)
        case "k": stepReel(-1)
        case "m": model.muted.toggle()
        case "r":
            if case .post(let p) = currentReel, p.status == "open" {
                replyFocusedPostId = p.id
            }
        case "e":
            if case .live(let item) = currentReel {
                store.dismiss([item.id])
            } else if case .post(let post) = currentReel, post.status == "open" {
                store.dismissFeed(post, lessLikeThis: false)
            }
        case let d where d.count == 1 && "123456789".contains(d):
            if case .live(let item) = currentReel, item.options.contains(where: { $0.key == d }) {
                store.answer(item: item, key: d)
            } else if case .post(let post) = currentReel, post.status == "open",
                      let opt = post.options.first(where: { $0.key == d }) {
                store.replyFeed(post: post, text: opt.label, choiceKey: opt.key, resolve: true)
            }
        default:
            return .ignored
        }
        return .handled
    }
}

// MARK: - Editorial Backdrop for Text-Only Reels & Live Prompts

private struct ReelBackdrop: View {
    let kind: String

    private var accent: Color {
        switch kind {
        case "decision", "question": return Tone.blocked
        case "review": return Color(red: 0.65, green: 0.55, blue: 0.98)
        case "blocker": return Color(red: 0.95, green: 0.37, blue: 0.40)
        case "discovery": return Tone.done
        default: return Color(red: 0.43, green: 0.58, blue: 1.0)
        }
    }

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [
                    Color(red: 0.08, green: 0.085, blue: 0.12),
                    Color(red: 0.035, green: 0.035, blue: 0.05),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            RadialGradient(
                colors: [accent.opacity(0.26), .clear],
                center: UnitPoint(x: 0.18, y: 0.18),
                startRadius: 12,
                endRadius: 280
            )
            RadialGradient(
                colors: [Color(red: 0.43, green: 0.58, blue: 1.0).opacity(0.14), .clear],
                center: UnitPoint(x: 0.85, y: 0.78),
                startRadius: 12,
                endRadius: 240
            )
        }
    }
}

// MARK: - TikTok / Instagram Reels Feed Card (Media + Right Rail + Bottom Overlay)

private struct FeedReelCard: View {
    let post: FeedPostInfo
    let now: Int
    let isActive: Bool
    var replyFocus: FocusState<String?>.Binding
    let onReply: (String, String?, Bool) -> Void
    let onResolve: () -> Void
    let onSnooze: () -> Void
    let onDismiss: (Bool) -> Void
    let onOpen: () -> Void

    @ObservedObject private var inbox = InboxModel.shared
    @StateObject private var mediaCtrl = ReelMediaController()
    @State private var slideIndex = 0
    @State private var expanded = false
    @State private var showReplies = false
    @State private var draft = ""
    @State private var hoveredTip: String?

    private var hasMedia: Bool { !post.visualMedia.isEmpty }

    private var activeMedia: FeedMediaInfo? {
        guard !post.visualMedia.isEmpty else { return nil }
        return post.visualMedia[max(0, min(slideIndex, post.visualMedia.count - 1))]
    }

    private var activeIsPlayable: Bool {
        activeMedia?.kind == "video" || activeMedia?.kind == "audio"
    }

    private var activeIsExpandable: Bool {
        activeMedia?.kind == "image" || activeMedia?.kind == "video"
    }

    private var kindColor: Color {
        switch post.kind {
        case "decision", "question": return Color(red: 1.0, green: 0.79, blue: 0.34)
        case "review": return Color(red: 0.77, green: 0.71, blue: 0.99)
        case "blocker": return Color(red: 1.0, green: 0.55, blue: 0.57)
        case "discovery": return Color(red: 0.49, green: 0.91, blue: 0.70)
        default: return Color.white.opacity(0.86)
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
        ZStack {
            // Layer 1: Full-bleed media carousel or editorial gradient backdrop
            if hasMedia {
                FeedReelMediaStage(
                    media: post.visualMedia,
                    slideIndex: $slideIndex,
                    isActive: isActive,
                    controller: mediaCtrl
                )
            } else {
                ReelBackdrop(kind: post.kind)
            }

            // Layer 2: Bottom gradient scrim with title, description, options, thread & reply composer
            VStack(spacing: 0) {
                Spacer(minLength: hasMedia ? 110 : 60)
                bottomOverlay
            }

            // Layer 3: Right-side overlaid TikTok / Reels action rail
            VStack {
                Spacer()
                rightActionRail
                    .padding(.trailing, 10)
                    .padding(.bottom, post.status == "open" ? 64 : 52)
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .clipped()
        .onChange(of: inbox.playToggleTick) { _, _ in
            guard isActive, activeIsPlayable else { return }
            mediaCtrl.togglePlay()
        }
        .onChange(of: inbox.slideStepTick) { _, _ in
            guard isActive, post.visualMedia.count > 1 else { return }
            let next = max(0, min(post.visualMedia.count - 1, slideIndex + inbox.slideStepDelta))
            withAnimation(Motion.micro) { slideIndex = next }
        }
    }

    // MARK: Right-Side Action Rail

    private var rightActionRail: some View {
        VStack(spacing: 11) {
            if !post.authorPane.isEmpty {
                railAvatarButton
            }
            if activeIsPlayable {
                railButton(
                    symbol: inbox.muted ? "speaker.slash.fill" : "speaker.wave.2.fill",
                    label: inbox.muted ? "Muted" : "Sound",
                    tip: inbox.muted ? "Unmute (M)" : "Mute (M)",
                    active: !inbox.muted
                ) {
                    inbox.muted.toggle()
                    mediaCtrl.setMuted(inbox.muted)
                }
            }
            if activeIsExpandable {
                railButton(
                    symbol: "arrow.up.left.and.arrow.down.right",
                    label: "Full",
                    tip: activeMedia?.kind == "video" ? "Fullscreen video" : "Open in Preview"
                ) {
                    openExpandedMedia()
                }
            }
            if post.status == "open" || !post.replies.isEmpty {
                railButton(
                    symbol: "bubble.right.fill",
                    label: post.replies.isEmpty ? "Reply" : "\(post.replies.count)",
                    tip: post.replies.isEmpty ? "Focus reply (R)" : "Toggle replies",
                    badge: post.replies.isEmpty ? nil : post.replies.count,
                    active: showReplies
                ) {
                    if post.replies.isEmpty {
                        replyFocus.wrappedValue = post.id
                    } else {
                        withAnimation(Motion.micro) { showReplies.toggle() }
                    }
                }
            }
            if post.status == "open" {
                railButton(symbol: "checkmark", label: "Done", tip: "Mark resolved", action: onResolve)
                railButton(symbol: "clock", label: "Snooze", tip: "Snooze 1 hour", action: onSnooze)
                railButton(symbol: "hand.thumbsdown", label: "Less", tip: "Less like this") { onDismiss(true) }
                railButton(symbol: "xmark", label: "Skip", tip: "Dismiss") { onDismiss(false) }
            }
        }
        .overlay(alignment: .trailing) {
            if let tip = hoveredTip {
                Text(tip)
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .fixedSize()
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .background(.black.opacity(0.78), in: Capsule())
                    .overlay(Capsule().strokeBorder(.white.opacity(0.18), lineWidth: 0.6))
                    .shadow(color: .black.opacity(0.3), radius: 6, y: 2)
                    .offset(x: -52)
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }
        }
    }

    private var railAvatarButton: some View {
        Button(action: onOpen) {
            VStack(spacing: 3) {
                ZStack(alignment: .bottomTrailing) {
                    HarnessLogo(harness: post.authorKind, size: 22, tile: true)
                        .frame(width: 38, height: 38)
                        .background(.black.opacity(0.56), in: Circle())
                        .overlay(Circle().strokeBorder(.white.opacity(0.82), lineWidth: 1.5))
                        .shadow(color: .black.opacity(0.35), radius: 8, y: 3)
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 15, height: 15)
                        .background(Color(red: 0.25, green: 0.45, blue: 0.98), in: Circle())
                        .overlay(Circle().strokeBorder(Color(red: 0.03, green: 0.03, blue: 0.05), lineWidth: 1.5))
                        .offset(x: 2, y: 2)
                }
                Text("Open")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.92))
                    .shadow(color: .black.opacity(0.9), radius: 3, y: 1)
            }
        }
        .buttonStyle(.plain)
        .onHover { h in
            withAnimation(Motion.micro) { hoveredTip = h ? "Open terminal (⏎)" : (hoveredTip == "Open terminal (⏎)" ? nil : hoveredTip) }
        }
    }

    private func railButton(
        symbol: String,
        label: String,
        tip: String,
        badge: Int? = nil,
        active: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        let isHovered = hoveredTip == tip
        return Button(action: action) {
            VStack(spacing: 3) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: symbol)
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 38, height: 38)
                        .background(
                            active
                                ? Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.9)
                                : Color.black.opacity(isHovered ? 0.74 : 0.52),
                            in: Circle()
                        )
                        .overlay(Circle().strokeBorder(.white.opacity(isHovered || active ? 0.34 : 0.18), lineWidth: 0.8))
                        .shadow(color: .black.opacity(0.32), radius: 8, y: 3)

                    if let badge, badge > 0 {
                        Text("\(badge)")
                            .font(.system(size: 9, weight: .bold, design: .rounded))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 4).padding(.vertical, 1)
                            .background(Color(red: 0.25, green: 0.45, blue: 0.98), in: Capsule())
                            .offset(x: 3, y: -3)
                    }
                }
                Text(label)
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.92))
                    .shadow(color: .black.opacity(0.9), radius: 3, y: 1)
            }
        }
        .buttonStyle(.plain)
        .onHover { h in
            withAnimation(Motion.micro) {
                if h { hoveredTip = tip }
                else if hoveredTip == tip { hoveredTip = nil }
            }
        }
    }

    // MARK: Bottom Overlay (Dots · Scrub Bar · Title/Description · Options · Replies · Composer)

    private var bottomOverlay: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Carousel pagination dots
            if post.visualMedia.count > 1 {
                HStack(spacing: 5) {
                    Spacer()
                    ForEach(0..<post.visualMedia.count, id: \.self) { i in
                        Circle()
                            .fill(i == slideIndex ? Color.white : Color.white.opacity(0.35))
                            .frame(width: i == slideIndex ? 6.5 : 5, height: i == slideIndex ? 6.5 : 5)
                            .onTapGesture {
                                withAnimation(Motion.micro) { slideIndex = i }
                            }
                    }
                    Spacer()
                }
            }

            // Video / Audio interactive scrub bar
            if activeIsPlayable {
                ReelScrubBar(controller: mediaCtrl)
                    .padding(.trailing, 58)
            }

            // Author + Title + Markdown Description
            copyBlock
                .padding(.trailing, 58)

            // Quick-reply choice options
            if post.status == "open" && !post.options.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(post.options) { opt in
                        Button {
                            onReply(opt.label, opt.key, true)
                        } label: {
                            HStack(spacing: 8) {
                                Text(opt.key)
                                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                                    .foregroundStyle(.white)
                                    .frame(minWidth: 22, minHeight: 22)
                                    .padding(.horizontal, 4)
                                    .background(.black.opacity(0.38), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(.white.opacity(0.24), lineWidth: 0.6))
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(opt.label)
                                        .font(.system(size: 12.5, weight: .semibold))
                                        .foregroundStyle(.white)
                                        .multilineTextAlignment(.leading)
                                    if let detail = opt.detail, !detail.isEmpty {
                                        Text(detail)
                                            .font(.system(size: 11))
                                            .foregroundStyle(.white.opacity(0.7))
                                    }
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 10).padding(.vertical, 7)
                            .background(.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(.white.opacity(0.18), lineWidth: 0.7))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(Pressable())
                    }
                }
                .padding(.trailing, 58)
            }

            // Collapsible replies thread drawer
            if showReplies && !post.replies.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Replies (\(post.replies.count))")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.white.opacity(0.78))
                        Spacer()
                        Button {
                            withAnimation(Motion.micro) { showReplies = false }
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(.white.opacity(0.7))
                        }
                        .buttonStyle(.plain)
                    }
                    ScrollView {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(post.replies) { r in
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(r.authorLabel)
                                        .font(.system(size: 11, weight: .semibold))
                                        .foregroundStyle(.white)
                                    Text(FeedMarkdown.inline(r.body, fontSize: 11.5))
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(.white.opacity(0.84))
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxHeight: 110)
                }
                .padding(10)
                .background(.black.opacity(0.78), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.white.opacity(0.16), lineWidth: 0.7))
                .padding(.trailing, 58)
            }

            // Full-width bottom reply composer pill
            if post.status == "open" {
                replyComposer
            } else if let by = post.resolvedBy {
                HStack(spacing: 5) {
                    Image(systemName: post.status == "resolved" ? "checkmark.circle.fill" : "minus.circle")
                        .font(.system(size: 11))
                        .foregroundStyle(post.status == "resolved" ? Tone.done : .white.opacity(0.6))
                    Text("\(post.status.capitalized) by \(by)")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.white.opacity(0.78))
                }
                .padding(.horizontal, 11).padding(.vertical, 6)
                .background(.white.opacity(0.14), in: Capsule())
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 42)
        .padding(.bottom, 12)
        .background(
            LinearGradient(
                colors: [
                    .black.opacity(0.92),
                    .black.opacity(0.74),
                    .black.opacity(0.28),
                    .clear,
                ],
                startPoint: .bottom,
                endPoint: .top
            )
            .allowsHitTesting(false)
        )
    }

    @ViewBuilder
    private var copyBlock: some View {
        let content = VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text("@\(post.authorName)")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                Text(kindLabel)
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(kindColor)
                    .padding(.horizontal, 6.5).padding(.vertical, 2)
                    .background(kindColor.opacity(0.2), in: Capsule())
                if post.userUrgency == "urgent" && post.status == "open" {
                    Circle()
                        .fill(Tone.blocked)
                        .frame(width: 6, height: 6)
                }
                Text(ago)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.white.opacity(0.65))
                    .monospacedDigit()
            }

            let subBits = [post.project, post.machine, post.userReason].filter { !$0.isEmpty }
            if !subBits.isEmpty {
                Text(subBits.joined(separator: " · "))
                    .font(.system(size: 11))
                    .foregroundStyle(.white.opacity(0.62))
                    .lineLimit(1)
            }

            Text(FeedMarkdown.inline(post.title, fontSize: 14))
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(.white)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 1)

            if !post.body.isEmpty {
                if expanded || !hasMedia {
                    ScrollView {
                        Text(FeedMarkdown.body(post.body, fontSize: 12.5))
                            .font(.system(size: 12.5))
                            .foregroundStyle(.white.opacity(0.88))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxHeight: hasMedia ? 230 : 280)
                    .onTapGesture {
                        if hasMedia { withAnimation(Motion.micro) { expanded = false } }
                    }
                } else {
                    Text(FeedMarkdown.body(post.body, fontSize: 12.5))
                        .font(.system(size: 12.5))
                        .foregroundStyle(.white.opacity(0.88))
                        .lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                        .onTapGesture {
                            withAnimation(Motion.micro) { expanded = true }
                        }
                }

                if hasMedia && (post.body.count > 130 || post.body.contains("\n")) {
                    Button(expanded ? "Less" : "More") {
                        withAnimation(Motion.micro) { expanded.toggle() }
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.72))
                }
            }

            FeedFileChips(files: post.fileAttachments)
        }

        if expanded && hasMedia {
            content
                .padding(10)
                .background(.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.white.opacity(0.16), lineWidth: 0.7))
        } else {
            content
        }
    }

    private var replyComposer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField(
                "",
                text: $draft,
                prompt: Text("Reply to \(post.authorName)…").foregroundColor(.white.opacity(0.5)),
                axis: .vertical
            )
            .textFieldStyle(.plain)
            .font(.system(size: 12.5))
            .foregroundStyle(.white)
            .lineLimit(1...4)
            .padding(.vertical, 3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .clipped()
            .layoutPriority(1)
            .focused(replyFocus, equals: post.id)
            .onKeyPress(phases: .down) { press in
                guard press.key == .return else { return .ignored }
                if press.modifiers.contains(.option) { return .ignored }
                if press.modifiers.contains(.shift) {
                    if let editor = NSApp.keyWindow?.firstResponder as? NSTextView {
                        editor.insertNewlineIgnoringFieldEditor(nil)
                    }
                    return .handled
                }
                sendDraft()
                return .handled
            }
            .onSubmit(sendDraft)

            Button(action: sendDraft) {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(
                        draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            ? Color.white.opacity(0.28)
                            : Color(red: 0.36, green: 0.56, blue: 1.0)
                    )
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .fixedSize()
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .help("Send reply to \(post.authorName) and resolve")
        }
        .padding(.leading, 13).padding(.trailing, 6).padding(.vertical, 5)
        .background(.black.opacity(0.68), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(.white.opacity(replyFocus.wrappedValue == post.id ? 0.42 : 0.18), lineWidth: 0.8)
        )
    }

    private func sendDraft() {
        let t = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        draft = ""
        replyFocus.wrappedValue = nil
        onReply(t, nil, true)
    }

    private func openExpandedMedia() {
        guard let item = activeMedia else { return }
        if item.kind == "video" {
            let resumeSeconds = mediaCtrl.currentTime
            mediaCtrl.pause()
            Task {
                guard let url = await MediaCache.shared.resolvePlayableURL(item) else { return }
                FullscreenVideoPresenter.shared.present(
                    url: url,
                    title: item.displayPath,
                    startSeconds: resumeSeconds,
                    muted: false
                ) { endSeconds in
                    mediaCtrl.seek(toSeconds: endSeconds)
                    if isActive && inbox.shown {
                        mediaCtrl.play()
                    }
                }
            }
        } else {
            Task {
                guard let url = await MediaCache.shared.resolvePlayableURL(item) else { return }
                NSWorkspace.shared.open(url)
            }
        }
    }
}

// MARK: - Live Blocking Prompt Reel ("Needs you")

private struct LivePromptReelCard: View {
    let item: ItemInfo
    let harness: String
    let reply: String?
    let now: Int
    let pending: PendingInfo?
    let answer: (String) -> Void
    let dismiss: () -> Void
    let open: () -> Void

    @State private var hoveredTip: String?

    private var gist: String { InboxText.gist(item.body) }
    private var kind: String { item.kind == "route" ? "discovery" : "decision" }

    var body: some View {
        ZStack {
            ReelBackdrop(kind: kind)

            VStack(spacing: 0) {
                Spacer(minLength: 64)
                VStack(alignment: .leading, spacing: 10) {
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(spacing: 6) {
                            Text(item.agent)
                                .font(.system(size: 13, weight: .bold))
                                .foregroundStyle(.white)
                                .lineLimit(1)
                            Text("Needs you")
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(Tone.blocked)
                                .padding(.horizontal, 6.5).padding(.vertical, 2)
                                .background(Tone.blocked.opacity(0.22), in: Capsule())
                            Circle().fill(Tone.blocked).frame(width: 6, height: 6)
                        }

                        if !item.title.isEmpty {
                            Text(item.title)
                                .font(.system(size: 15, weight: .bold))
                                .foregroundStyle(.white)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        if let text = reply ?? (gist.isEmpty ? nil : gist) {
                            ScrollView {
                                Text(text)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(.white.opacity(0.86))
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .frame(maxHeight: 240)
                        }
                    }
                    .padding(.trailing, 58)

                    if let pending {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small).tint(.white)
                            Text(pending.label)
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(.white.opacity(0.86))
                        }
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(.white.opacity(0.14), in: Capsule())
                    } else {
                        VStack(alignment: .leading, spacing: 5) {
                            ForEach(item.options) { opt in
                                Button { answer(opt.key) } label: {
                                    HStack(spacing: 8) {
                                        Text(opt.key)
                                            .font(.system(size: 11, weight: .bold, design: .monospaced))
                                            .foregroundStyle(.white)
                                            .frame(minWidth: 22, minHeight: 22)
                                            .padding(.horizontal, 4)
                                            .background(.black.opacity(0.38), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(.white.opacity(0.24), lineWidth: 0.6))
                                        Text(opt.label)
                                            .font(.system(size: 12.5, weight: .semibold))
                                            .foregroundStyle(.white)
                                            .multilineTextAlignment(.leading)
                                        Spacer(minLength: 0)
                                    }
                                    .padding(.horizontal, 10).padding(.vertical, 8)
                                    .background(.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(.white.opacity(0.18), lineWidth: 0.7))
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(Pressable())
                            }
                        }
                        .padding(.trailing, 58)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 16)
            }

            // Right rail: Open terminal + Dismiss
            VStack {
                Spacer()
                VStack(spacing: 12) {
                    if !item.pane.isEmpty {
                        Button(action: open) {
                            VStack(spacing: 3) {
                                HarnessLogo(harness: harness, size: 22, tile: true)
                                    .frame(width: 38, height: 38)
                                    .background(.black.opacity(0.56), in: Circle())
                                    .overlay(Circle().strokeBorder(.white.opacity(0.82), lineWidth: 1.5))
                                Text("Open")
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(.white.opacity(0.92))
                            }
                        }
                        .buttonStyle(.plain)
                        .onHover { h in hoveredTip = h ? "Open terminal (⏎)" : nil }
                    }
                    Button(action: dismiss) {
                        VStack(spacing: 3) {
                            Image(systemName: "xmark")
                                .font(.system(size: 14.5, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(width: 38, height: 38)
                                .background(.black.opacity(0.52), in: Circle())
                                .overlay(Circle().strokeBorder(.white.opacity(0.18), lineWidth: 0.8))
                            Text("Skip")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(.white.opacity(0.92))
                        }
                    }
                    .buttonStyle(.plain)
                    .onHover { h in hoveredTip = h ? "Dismiss prompt" : nil }
                }
                .overlay(alignment: .trailing) {
                    if let tip = hoveredTip {
                        Text(tip)
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.white)
                            .fixedSize()
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.black.opacity(0.78), in: Capsule())
                            .offset(x: -52)
                            .allowsHitTesting(false)
                    }
                }
                .padding(.trailing, 10)
                .padding(.bottom, 22)
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .clipped()
    }
}
