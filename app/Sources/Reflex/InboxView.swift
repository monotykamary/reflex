import AppKit
import SwiftUI
import UniformTypeIdentifiers

// TikTok / Instagram Reels-style fullscreen doomscroll "For You" feed for Desktop:
//   - Follows native macOS Light / Dark appearance (.raySurface glass) for empty
//     states, text cards, live prompts, audio previews, and floating chrome; uses
//     high-contrast cinema scrims strictly over photo/video frames.
//   - Instagram Stories segmented top progress bar that auto-advances across
//     multi-slide carousels (←/→ arrows or segment tap to jump).
//   - TikTok / Instagram / Facebook-style bottom-edge hairline scrubber on
//     video and audio reels, plus instant Esc-dismissible fullscreen video.
//   - Right-side overlaid action rail with crisp labels and hover tooltips.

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
    /// Clean viewing mode: hides top chrome, caption/scrim, composer, and action rail.
    @Published var hudHidden = false
    /// Keyboard trigger: increments when Space is pressed outside the reply box.
    @Published var playToggleTick = 0
    /// Keyboard trigger: increments when F is pressed to open fullscreen video / image Preview.
    @Published var expandMediaTick = 0
    /// Keyboard trigger: steps horizontal carousel slides on the active reel.
    @Published var slideStepTick = 0
    @Published var slideStepDelta = 0
    /// Paste trigger: images pasted via ⌘V while Inbox is key.
    @Published var pasteImagesTick = 0
    var pendingPasteImages: [Attachment] = []
    /// Measured card size so the transparent floating window only takes mouse over it.
    @Published var size: CGSize = .zero
    /// Tallest height for the vertical Reels stage.
    @Published var maxList: CGFloat = 740
}

/// Lightweight Markdown renderer for Reels cards: preserves bold, italic,
/// strikethrough, inline code, links, lists, and blockquotes while keeping
/// headings (`#`, `##`, `###`) at the exact body font size (never enlarged).
enum FeedMarkdown {
    private static let inlineOpts = AttributedString.MarkdownParsingOptions(
        allowsExtendedAttributes: false,
        interpretedSyntax: .inlineOnlyPreservingWhitespace,
        failurePolicy: .returnPartiallyParsedIfPossible
    )

    static func inline(_ text: String, fontSize: CGFloat = 12.5, onDark: Bool = false) -> AttributedString {
        var parsed = (try? AttributedString(markdown: text, options: inlineOpts)) ?? AttributedString(text)
        styleInlineCode(&parsed, fontSize: fontSize, onDark: onDark)
        return parsed
    }

    static func body(_ raw: String, fontSize: CGFloat = 12.5, onDark: Bool = false) -> AttributedString {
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
                codeLine.foregroundColor = onDark ? Color.white.opacity(0.92) : .primary
                codeLine.backgroundColor = onDark ? Color.white.opacity(0.11) : Color.primary.opacity(0.06)
                appendLine(codeLine)
                continue
            }
            if let heading = stripHeading(trimmed) {
                var h = inline(heading, fontSize: fontSize, onDark: onDark)
                h.font = .system(size: fontSize, weight: .semibold)
                h.foregroundColor = onDark ? .white : .primary
                appendLine(h)
                continue
            }
            if trimmed.hasPrefix("> ") {
                var line = AttributedString("│ ")
                line.foregroundColor = onDark ? Color.white.opacity(0.45) : Color.secondary.opacity(0.55)
                var q = inline(String(trimmed.dropFirst(2)), fontSize: fontSize, onDark: onDark)
                q.foregroundColor = onDark ? Color.white.opacity(0.76) : .secondary
                line.append(q)
                appendLine(line)
                continue
            }
            appendLine(inline(replaceLeadingBullet(rawLine), fontSize: fontSize, onDark: onDark))
        }
        return out
    }

    private static func styleInlineCode(_ attr: inout AttributedString, fontSize: CGFloat, onDark: Bool) {
        for run in attr.runs {
            if let intent = run.inlinePresentationIntent, intent.contains(.code) {
                attr[run.range].font = .system(size: max(10, fontSize - 0.5), design: .monospaced)
                attr[run.range].foregroundColor = onDark ? .white : .primary
                attr[run.range].backgroundColor = onDark ? Color.white.opacity(0.14) : Color.primary.opacity(0.07)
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
    @State private var hudBtnHovered = false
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

            floatingHeader
        }
        .frame(width: InboxView.width, height: stageHeight)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .raySurface(RoundedRectangle(cornerRadius: 20, style: .continuous))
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
                model.hudHidden = false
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
                onReply: { text, key, images, imagesOnTarget, resolve, media, mediaIndex, mediaCount in
                    store.replyFeed(
                        post: post,
                        text: text,
                        choiceKey: key,
                        images: images,
                        imagesOnTarget: imagesOnTarget,
                        resolve: resolve,
                        mediaPath: media?.path,
                        mediaDisplayPath: media?.displayPath,
                        mediaIndex: mediaIndex,
                        mediaCount: mediaCount
                    )
                },
                onResolve: { store.resolveFeed(post) },
                onSnooze: { store.snoozeFeed(post, minutes: 60) },
                onDismiss: { less in store.dismissFeed(post, lessLikeThis: less) },
                onOpen: { if !post.authorPane.isEmpty { openPane(post.authorPane) } }
            )
        }
    }

    // MARK: Floating Adaptive Header & Empty Stage

    private var floatingHeader: some View {
        let hideChrome = model.hudHidden && !reels.isEmpty
        return HStack(spacing: 6) {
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
                                    .opacity(active ? 0.9 : 0.68)
                            }
                        }
                        .foregroundStyle(active ? Color.primary : Color.secondary)
                        .padding(.horizontal, 9).padding(.vertical, 5)
                        .background(Color.primary.opacity(active ? 0.13 : 0), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(3)
            .background(.regularMaterial, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.6))
            .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
            .opacity(hideChrome ? 0 : 1)
            .allowsHitTesting(!hideChrome)

            Spacer(minLength: 4)

            if !store.state.herdr {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(Tone.blocked)
                    .padding(6)
                    .background(.regularMaterial, in: Circle())
                    .overlay(Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.6))
                    .help(Settings.shared.usesCore ? "herdr-core unreachable" : "herdr unreachable")
                    .opacity(hideChrome ? 0 : 1)
                    .allowsHitTesting(!hideChrome)
            }

            if reels.count > 1 {
                HStack(spacing: 3) {
                    Text("\(currentIndex + 1)/\(reels.count)")
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .monospacedDigit()
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 6)
                    headerMiniBtn("chevron.up", enabled: currentIndex > 0) { stepReel(-1) }
                    headerMiniBtn("chevron.down", enabled: currentIndex < reels.count - 1) { stepReel(1) }
                }
                .padding(.horizontal, 4).padding(.vertical, 3)
                .background(.regularMaterial, in: Capsule())
                .overlay(Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.6))
                .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
                .opacity(hideChrome ? 0 : 1)
                .allowsHitTesting(!hideChrome)
            }

            if !reels.isEmpty {
                Button {
                    withAnimation(Motion.micro) {
                        replyFocusedPostId = nil
                        model.hudHidden.toggle()
                    }
                } label: {
                    Image(systemName: model.hudHidden ? "eye" : "eye.slash")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(model.hudHidden ? Color.white : Color.primary)
                        .frame(width: 26, height: 26)
                        .background {
                            if model.hudHidden {
                                Circle().fill(Color.black.opacity(hudBtnHovered ? 0.72 : 0.42))
                            } else {
                                Circle().fill(.regularMaterial)
                            }
                        }
                        .overlay(
                            Circle().strokeBorder(
                                model.hudHidden ? Color.white.opacity(0.24) : Color.primary.opacity(0.12),
                                lineWidth: 0.6
                            )
                        )
                        .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
                }
                .buttonStyle(.plain)
                .opacity(model.hudHidden ? (hudBtnHovered ? 0.96 : 0.5) : 1)
                .onHover { h in withAnimation(Motion.micro) { hudBtnHovered = h } }
                .help(model.hudHidden ? "Show HUD (H)" : "Hide HUD (H)")
            }

            if !hideChrome {
                Button(action: close) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.primary)
                        .frame(width: 26, height: 26)
                        .background(.regularMaterial, in: Circle())
                        .overlay(Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.6))
                        .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
                }
                .buttonStyle(.plain)
                .help("Close (Esc)")
                .transition(.opacity)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 15)
        .padding(.bottom, 10)
        .animation(Motion.micro, value: model.hudHidden)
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

    private var emptyStage: some View {
        ZStack {
            ReelBackdrop(kind: "update")
            VStack(spacing: 8) {
                Image(systemName: model.tab == .resolved ? "tray" : "checkmark.circle")
                    .font(.system(size: 32, weight: .light))
                    .foregroundStyle(Tone.done)
                Text(model.tab == .forYou ? "All clear" : model.tab == .all ? "No board posts yet" : "Nothing resolved yet")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.primary)
                Text(model.tab == .forYou
                     ? "Nothing needs you right now. Agents can post decisions, images, video, or audio via `reflex post`."
                     : "Posts across your sessions, projects, and machines appear here.")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.secondary)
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
            if model.hudHidden {
                withAnimation(Motion.micro) { model.hudHidden = false }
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
        case "h":
            withAnimation(Motion.micro) { model.hudHidden.toggle() }
        case "f":
            model.expandMediaTick += 1
        case "r":
            if case .post(let p) = currentReel, p.status == "open" {
                if model.hudHidden {
                    withAnimation(Motion.micro) { model.hudHidden = false }
                }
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

// MARK: - Adaptive Light/Dark Ambient Backdrop for Text Reels & Empty State

private struct ReelBackdrop: View {
    let kind: String
    @Environment(\.colorScheme) private var scheme

    private var accent: Color {
        switch kind {
        case "decision", "question": return Tone.blocked
        case "review": return Tone.route
        case "blocker": return Color.red
        case "discovery": return Tone.done
        default: return Tone.working
        }
    }

    var body: some View {
        ZStack {
            RadialGradient(
                colors: [accent.opacity(scheme == .dark ? 0.22 : 0.11), .clear],
                center: UnitPoint(x: 0.18, y: 0.18),
                startRadius: 12,
                endRadius: 280
            )
            RadialGradient(
                colors: [Tone.working.opacity(scheme == .dark ? 0.12 : 0.06), .clear],
                center: UnitPoint(x: 0.85, y: 0.78),
                startRadius: 12,
                endRadius: 240
            )
        }
    }
}

// MARK: - TikTok / Instagram Reels Feed Card (Adaptive Light/Dark + Cinema Media)

private struct FeedReelCard: View {
    let post: FeedPostInfo
    let now: Int
    let isActive: Bool
    var replyFocus: FocusState<String?>.Binding
    let onReply: (String, String?, [String], Bool, Bool, FeedMediaInfo?, Int?, Int?) -> Void
    let onResolve: () -> Void
    let onSnooze: () -> Void
    let onDismiss: (Bool) -> Void
    let onOpen: () -> Void

    @ObservedObject private var inbox = InboxModel.shared
    @StateObject private var mediaCtrl = ReelMediaController()
    @State private var slideIndex = 0
    @State private var expanded = false
    @State private var showReplies = false
    @State private var slideDrafts: [String: String] = [:]
    @State private var slideAttachments: [String: [Attachment]] = [:]
    @State private var dropTargeted = false
    @State private var copyingImages = false
    @State private var sentBanner: String?
    @State private var sentBannerTask: Task<Void, Never>?
    @State private var hoveredTip: String?

    private var hasMedia: Bool { !post.visualMedia.isEmpty }

    private var activeMedia: FeedMediaInfo? {
        guard !post.visualMedia.isEmpty else { return nil }
        return post.visualMedia[max(0, min(slideIndex, post.visualMedia.count - 1))]
    }

    private var activeSlideKey: String {
        activeMedia?.id ?? "__post__"
    }

    private var currentDraft: String {
        slideDrafts[activeSlideKey] ?? ""
    }

    private var currentAttachments: [Attachment] {
        slideAttachments[activeSlideKey] ?? []
    }

    private var draftBinding: Binding<String> {
        Binding(
            get: { slideDrafts[activeSlideKey] ?? "" },
            set: { slideDrafts[activeSlideKey] = $0 }
        )
    }

    /// 0-based visual slide indices that already have at least one reply.
    private var repliedSlides: Set<Int> {
        guard !post.visualMedia.isEmpty else { return [] }
        var set = Set<Int>()
        for r in post.replies {
            if let idx = r.mediaIndex, idx >= 1, idx <= post.visualMedia.count {
                set.insert(idx - 1)
            } else if let mp = r.mediaPath, let i = post.visualMedia.firstIndex(where: { $0.path == mp || $0.displayPath == mp }) {
                set.insert(i)
            } else if let md = r.mediaDisplayPath, let i = post.visualMedia.firstIndex(where: { $0.displayPath == md }) {
                set.insert(i)
            }
        }
        return set
    }

    private var currentSlideRepliesCount: Int {
        guard let item = activeMedia else { return 0 }
        let idx1 = slideIndex + 1
        return post.replies.filter { r in
            if let ri = r.mediaIndex, ri == idx1 { return true }
            if let rp = r.mediaPath, rp == item.path { return true }
            if let rd = r.mediaDisplayPath, rd == item.displayPath { return true }
            return false
        }.count
    }

    /// True only when displaying a photo or video frame (uses white-on-dark cinema scrim).
    /// Text-only posts and audio previews adapt natively to macOS Light / Dark appearance.
    private var isCinema: Bool {
        activeMedia?.kind == "image" || activeMedia?.kind == "video"
    }

    private var activeIsPlayable: Bool {
        activeMedia?.kind == "video" || activeMedia?.kind == "audio"
    }

    private var activeIsExpandable: Bool {
        activeMedia?.kind == "image" || activeMedia?.kind == "video"
    }

    private var activeShortName: String {
        guard let item = activeMedia else { return "" }
        return (item.displayPath as NSString).lastPathComponent
    }

    private var storyPromptLabel: String {
        guard let item = activeMedia else { return "Reply to \(post.authorName)…" }
        let name = (item.displayPath as NSString).lastPathComponent
        if post.visualMedia.count > 1 {
            return "Reply on \(slideIndex + 1)/\(post.visualMedia.count) · \(name)…"
        }
        return "Reply on \(name)…"
    }

    private var kindColor: Color {
        if isCinema {
            switch post.kind {
            case "decision", "question": return Color(red: 1.0, green: 0.79, blue: 0.34)
            case "review": return Color(red: 0.80, green: 0.74, blue: 1.0)
            case "blocker": return Color(red: 1.0, green: 0.56, blue: 0.58)
            case "discovery": return Color(red: 0.49, green: 0.91, blue: 0.70)
            default: return Color.white.opacity(0.9)
            }
        }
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
        ZStack {
            // Layer 1: Full-bleed media carousel or adaptive ambient backdrop
            // Hosted inside Color.clear.overlay so scaledToFill media can never expand
            // the ZStack past the reel frame and shift HUD edge padding.
            Color.clear
                .overlay {
                    if hasMedia {
                        FeedReelMediaStage(
                            media: post.visualMedia,
                            slideIndex: $slideIndex,
                            isActive: isActive,
                            paused: replyFocus.wrappedValue == post.id || expanded || showReplies,
                            repliedSlides: repliedSlides,
                            controller: mediaCtrl
                        )
                    } else {
                        ReelBackdrop(kind: post.kind)
                    }
                }
                .clipped()

            // Layer 2: Bottom overlay with title, description, options, thread & reply composer
            VStack(spacing: 0) {
                Spacer(minLength: hasMedia ? 80 : 56)
                bottomOverlay
            }
            .opacity(inbox.hudHidden ? 0 : 1)
            .allowsHitTesting(!inbox.hudHidden)

            // Layer 3: Right-side overlaid TikTok / Reels action rail (+ compact Sound/Fullscreen controls)
            VStack {
                Spacer()
                rightActionRail
                    .padding(.trailing, 14)
                    .padding(.bottom, post.status == "open" ? 66 : 52)
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .opacity(inbox.hudHidden ? 0 : 1)
            .allowsHitTesting(!inbox.hudHidden)

            // Layer 4: TikTok / Instagram / Facebook bottom-edge hairline scrubber
            if activeIsPlayable {
                VStack {
                    Spacer()
                    ReelScrubBar(controller: mediaCtrl, onDark: isCinema)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 3)
                }
            }
        }
        .clipped()
        .animation(Motion.micro, value: inbox.hudHidden)
        .onChange(of: inbox.playToggleTick) { _, _ in
            guard isActive, activeIsPlayable else { return }
            mediaCtrl.togglePlay()
        }
        .onChange(of: inbox.expandMediaTick) { _, _ in
            guard isActive, activeIsExpandable else { return }
            openExpandedMedia()
        }
        .onChange(of: inbox.slideStepTick) { _, _ in
            guard isActive, post.visualMedia.count > 1 else { return }
            let next = (slideIndex + inbox.slideStepDelta + post.visualMedia.count) % post.visualMedia.count
            withAnimation(Motion.micro) { slideIndex = next }
        }
        .onChange(of: inbox.pasteImagesTick) { _, _ in
            guard isActive, post.status == "open", !inbox.pendingPasteImages.isEmpty else { return }
            let imgs = inbox.pendingPasteImages
            inbox.pendingPasteImages = []
            appendAttachments(imgs)
        }
        .onDrop(of: [.fileURL, .image], isTargeted: $dropTargeted) { _ in
            guard post.status == "open" else { return false }
            let imgs = Attachments.read(NSPasteboard(name: .drag))
            guard !imgs.isEmpty else { return false }
            appendAttachments(imgs)
            return true
        }
        .overlay {
            if dropTargeted && post.status == "open" {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(Color(red: 0.25, green: 0.45, blue: 0.98), style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
                    .background(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.08), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .padding(6)
                    .allowsHitTesting(false)
            }
        }
        .onDisappear { sentBannerTask?.cancel() }
    }

    // MARK: Right-Side Action Rail

    private var rightActionRail: some View {
        VStack(spacing: 7) {
            if activeIsPlayable || activeIsExpandable {
                mediaControlCapsule
                    .padding(.bottom, 2)
            }
            if !post.authorPane.isEmpty {
                railAvatarButton
            }
            if post.status == "open" || !post.replies.isEmpty {
                railButton(
                    symbol: "bubble.right.fill",
                    label: post.replies.isEmpty ? "Reply" : "\(post.replies.count)",
                    tip: post.replies.isEmpty ? "Focus reply (R)" : "Toggle replies (\(post.replies.count))",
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
                    .foregroundStyle(isCinema ? Color.white : Color.primary)
                    .lineLimit(1)
                    .fixedSize()
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .background {
                        if isCinema { Capsule().fill(Color.black.opacity(0.84)) }
                        else { Capsule().fill(.regularMaterial) }
                    }
                    .overlay(Capsule().strokeBorder(isCinema ? Color.white.opacity(0.22) : Color.primary.opacity(0.14), lineWidth: 0.6))
                    .shadow(color: .black.opacity(isCinema ? 0.36 : 0.12), radius: 6, y: 2)
                    .offset(x: -48)
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }
        }
    }

    private var mediaControlCapsule: some View {
        VStack(spacing: 4) {
            if activeIsPlayable {
                let muteTip = inbox.muted ? "Unmute (M)" : "Mute (M)"
                Button {
                    inbox.muted.toggle()
                    mediaCtrl.setMuted(inbox.muted)
                } label: {
                    Image(systemName: inbox.muted ? "speaker.slash.fill" : "speaker.wave.2.fill")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(!inbox.muted || isCinema ? Color.white : Color.primary)
                        .frame(width: 30, height: 30)
                        .background {
                            if !inbox.muted {
                                Circle().fill(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.92))
                            } else {
                                Circle().fill(Color.clear)
                            }
                        }
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .onHover { h in
                    withAnimation(Motion.micro) {
                        if h { hoveredTip = muteTip }
                        else if hoveredTip == muteTip { hoveredTip = nil }
                    }
                }
            }
            if activeIsExpandable {
                let expTip = activeMedia?.kind == "video" ? "Fullscreen video (F)" : "Open in Preview (F)"
                Button(action: openExpandedMedia) {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(isCinema ? Color.white : Color.primary)
                        .frame(width: 30, height: 30)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .onHover { h in
                    withAnimation(Motion.micro) {
                        if h { hoveredTip = expTip }
                        else if hoveredTip == expTip { hoveredTip = nil }
                    }
                }
            }
        }
        .padding(3)
        .background {
            if isCinema {
                Capsule().fill(Color.black.opacity(0.66))
            } else {
                Capsule().fill(.regularMaterial)
            }
        }
        .overlay(
            Capsule().strokeBorder(
                isCinema ? Color.white.opacity(0.22) : Color.primary.opacity(0.12),
                lineWidth: 0.8
            )
        )
        .shadow(color: .black.opacity(isCinema ? 0.4 : 0.08), radius: 8, y: 3)
    }

    private var railAvatarButton: some View {
        Button(action: onOpen) {
            VStack(spacing: 2) {
                ZStack(alignment: .bottomTrailing) {
                    HarnessLogo(harness: post.authorKind, size: 20, tile: true)
                        .frame(width: 34, height: 34)
                        .background {
                            if isCinema { Circle().fill(Color.black.opacity(0.68)) }
                            else { Circle().fill(.regularMaterial) }
                        }
                        .overlay(Circle().strokeBorder(isCinema ? Color.white.opacity(0.86) : Color.primary.opacity(0.18), lineWidth: 1.5))
                        .shadow(color: .black.opacity(isCinema ? 0.42 : 0.1), radius: 8, y: 3)
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 14, height: 14)
                        .background(Color(red: 0.25, green: 0.45, blue: 0.98), in: Circle())
                        .overlay(Circle().strokeBorder(isCinema ? Color(red: 0.03, green: 0.03, blue: 0.05) : Color.white, lineWidth: 1.5))
                        .offset(x: 2, y: 2)
                }
                Text("Open")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(isCinema ? Color.white : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.95) : .clear, radius: 3, y: 1)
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
            VStack(spacing: 2) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: symbol)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(active || isCinema ? Color.white : Color.primary)
                        .frame(width: 34, height: 34)
                        .background {
                            if active {
                                Circle().fill(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.92))
                            } else if isCinema {
                                Circle().fill(Color.black.opacity(isHovered ? 0.8 : 0.64))
                            } else {
                                Circle().fill(.regularMaterial)
                                    .overlay(Circle().fill(Color.primary.opacity(isHovered ? 0.1 : 0.03)))
                            }
                        }
                        .overlay(
                            Circle().strokeBorder(
                                isCinema
                                    ? Color.white.opacity(isHovered || active ? 0.38 : 0.22)
                                    : Color.primary.opacity(isHovered ? 0.22 : 0.12),
                                lineWidth: 0.85
                            )
                        )
                        .shadow(color: .black.opacity(isCinema ? 0.4 : 0.08), radius: 8, y: 3)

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
                    .foregroundStyle(isCinema ? Color.white : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.95) : .clear, radius: 3, y: 1)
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

    // MARK: Bottom Overlay (Title/Description · Options · Replies · Composer)

    private var bottomOverlay: some View {
        VStack(alignment: .leading, spacing: 9) {
            copyBlock
                .padding(.trailing, 54)

            if post.status == "open" && !post.options.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(post.options) { opt in
                        Button {
                            onReply(opt.label, opt.key, [], false, true, nil, nil, nil)
                        } label: {
                            HStack(spacing: 9) {
                                Text(opt.key)
                                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                                    .foregroundStyle(isCinema ? Color.white : kindColor)
                                    .frame(minWidth: 22, minHeight: 22)
                                    .padding(.horizontal, 4)
                                    .background(
                                        isCinema ? Color.white.opacity(0.14) : kindColor.opacity(0.14),
                                        in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                                            .strokeBorder(isCinema ? Color.white.opacity(0.24) : kindColor.opacity(0.26), lineWidth: 0.6)
                                    )
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(opt.label)
                                        .font(.system(size: 12.5, weight: .semibold))
                                        .foregroundStyle(isCinema ? Color.white : Color.primary)
                                        .multilineTextAlignment(.leading)
                                    if let detail = opt.detail, !detail.isEmpty {
                                        Text(detail)
                                            .font(.system(size: 11))
                                            .foregroundStyle(isCinema ? Color.white.opacity(0.75) : Color.secondary)
                                    }
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 11).padding(.vertical, 8)
                            .background {
                                if isCinema {
                                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                                        .fill(Color.black.opacity(0.64))
                                        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(.white.opacity(0.08)))
                                } else {
                                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                                        .fill(Color.primary.opacity(0.055))
                                }
                            }
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .strokeBorder(isCinema ? Color.white.opacity(0.22) : Color.primary.opacity(0.11), lineWidth: 0.8)
                            )
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(Pressable())
                    }
                }
                .padding(.trailing, 54)
            }

            if showReplies && !post.replies.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Replies (\(post.replies.count))")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(isCinema ? Color.white.opacity(0.82) : Color.secondary)
                        Spacer()
                        Button {
                            withAnimation(Motion.micro) { showReplies = false }
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(isCinema ? Color.white.opacity(0.7) : Color.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                    ScrollView {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(post.replies) { r in
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 5) {
                                        Text(r.authorLabel)
                                            .font(.system(size: 11, weight: .semibold))
                                            .foregroundStyle(isCinema ? Color.white : Color.primary)
                                        if let refLabel = replyStoryLabel(r) {
                                            Button {
                                                jumpToReplyStory(r)
                                            } label: {
                                                Text(refLabel)
                                                    .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                                    .foregroundStyle(isCinema ? Color(red: 0.62, green: 0.78, blue: 1.0) : Color(red: 0.22, green: 0.44, blue: 0.96))
                                                    .lineLimit(1)
                                                    .truncationMode(.middle)
                                                    .padding(.horizontal, 5).padding(.vertical, 1.5)
                                                    .background(
                                                        Color(red: 0.25, green: 0.45, blue: 0.98).opacity(isCinema ? 0.22 : 0.12),
                                                        in: Capsule()
                                                    )
                                            }
                                            .buttonStyle(.plain)
                                            .help("Jump to \(refLabel)")
                                        }
                                    }
                                    if !r.body.isEmpty {
                                        Text(FeedMarkdown.inline(r.body, fontSize: 11.5, onDark: isCinema))
                                            .font(.system(size: 11.5))
                                            .foregroundStyle(isCinema ? Color.white.opacity(0.86) : Color.secondary)
                                    }
                                    if let imgs = r.images, !imgs.isEmpty {
                                        ScrollView(.horizontal, showsIndicators: false) {
                                            HStack(spacing: 5) {
                                                ForEach(imgs, id: \.self) { imgPath in
                                                    FeedReplyImageThumb(path: imgPath, machine: post.machine)
                                                }
                                            }
                                        }
                                        .padding(.top, 2)
                                    }
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxHeight: 130)
                }
                .padding(10)
                .background {
                    if isCinema {
                        RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.black.opacity(0.84))
                    } else {
                        RoundedRectangle(cornerRadius: 12, style: .continuous).fill(.regularMaterial)
                    }
                }
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(isCinema ? Color.white.opacity(0.18) : Color.primary.opacity(0.12), lineWidth: 0.7)
                )
                .padding(.trailing, 54)
            }

            if let banner = sentBanner {
                HStack(spacing: 5) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 10.5))
                        .foregroundStyle(Tone.done)
                    Text(banner)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(isCinema ? Color.white.opacity(0.92) : Color.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .padding(.horizontal, 10).padding(.vertical, 4)
                .background(isCinema ? Color.black.opacity(0.76) : Color.primary.opacity(0.07), in: Capsule())
                .overlay(Capsule().strokeBorder(isCinema ? Color.white.opacity(0.2) : Color.primary.opacity(0.12), lineWidth: 0.6))
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }

            if post.status == "open" {
                if !currentAttachments.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(currentAttachments) { att in
                                ZStack(alignment: .topTrailing) {
                                    Image(nsImage: att.thumb)
                                        .resizable()
                                        .scaledToFill()
                                        .frame(width: 42, height: 42)
                                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                                .strokeBorder(isCinema ? Color.white.opacity(0.28) : Color.primary.opacity(0.16), lineWidth: 0.8)
                                        )
                                    Button {
                                        removeAttachment(att.id)
                                    } label: {
                                        Image(systemName: "xmark")
                                            .font(.system(size: 7.5, weight: .bold))
                                            .foregroundStyle(.white)
                                            .frame(width: 15, height: 15)
                                            .background(Color.black.opacity(0.82), in: Circle())
                                            .overlay(Circle().strokeBorder(.white.opacity(0.35), lineWidth: 0.6))
                                    }
                                    .buttonStyle(.plain)
                                    .offset(x: 4, y: -4)
                                    .help("Remove image")
                                }
                                .padding(.top, 4).padding(.trailing, 4)
                            }
                        }
                    }
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                }
                replyComposer
            } else if let by = post.resolvedBy {
                HStack(spacing: 5) {
                    Image(systemName: post.status == "resolved" ? "checkmark.circle.fill" : "minus.circle")
                        .font(.system(size: 11))
                        .foregroundStyle(post.status == "resolved" ? Tone.done : (isCinema ? Color.white.opacity(0.6) : Color.secondary))
                    Text("\(post.status.capitalized) by \(by)")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(isCinema ? Color.white.opacity(0.82) : Color.secondary)
                }
                .padding(.horizontal, 11).padding(.vertical, 6)
                .background(isCinema ? Color.black.opacity(0.62) : Color.primary.opacity(0.06), in: Capsule())
                .overlay(Capsule().strokeBorder(isCinema ? Color.white.opacity(0.16) : Color.primary.opacity(0.1), lineWidth: 0.6))
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, isCinema ? 56 : 24)
        .padding(.bottom, activeIsPlayable ? 18 : 14)
        .background {
            if isCinema {
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0.0),
                        .init(color: .black.opacity(0.56), location: 0.22),
                        .init(color: .black.opacity(0.86), location: 0.50),
                        .init(color: .black.opacity(0.95), location: 0.78),
                        .init(color: .black.opacity(0.98), location: 1.0),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .allowsHitTesting(false)
            }
        }
    }

    @ViewBuilder
    private var copyBlock: some View {
        let content = VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text("@\(post.authorName)")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(isCinema ? Color.white : Color.primary)
                    .shadow(color: isCinema ? .black.opacity(0.75) : .clear, radius: 2, y: 1)
                    .lineLimit(1)
                Text(kindLabel)
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(kindColor)
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(isCinema ? Color.black.opacity(0.56) : kindColor.opacity(0.14), in: Capsule())
                    .overlay(
                        Capsule()
                            .fill(isCinema ? kindColor.opacity(0.22) : Color.clear)
                            .allowsHitTesting(false)
                    )
                    .overlay(Capsule().strokeBorder(kindColor.opacity(isCinema ? 0.38 : 0.25), lineWidth: 0.6))
                if post.userUrgency == "urgent" && post.status == "open" {
                    Circle()
                        .fill(Tone.blocked)
                        .frame(width: 6, height: 6)
                }
                Text(ago)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(isCinema ? Color.white.opacity(0.74) : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.75) : .clear, radius: 2, y: 1)
                    .monospacedDigit()
            }

            let subBits = [post.project, post.machine, post.userReason].filter { !$0.isEmpty }
            if !subBits.isEmpty {
                Text(subBits.joined(separator: " · "))
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(isCinema ? Color.white.opacity(0.72) : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.75) : .clear, radius: 2, y: 1)
                    .lineLimit(1)
            }

            Text(FeedMarkdown.inline(post.title, fontSize: 14, onDark: isCinema))
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(isCinema ? Color.white : Color.primary)
                .shadow(color: isCinema ? .black.opacity(0.78) : .clear, radius: 3, y: 1)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 1)

            if !post.body.isEmpty {
                if expanded || !hasMedia {
                    ViewThatFits(in: .vertical) {
                        Text(FeedMarkdown.body(post.body, fontSize: 12.5, onDark: isCinema))
                            .font(.system(size: 12.5))
                            .foregroundStyle(isCinema ? Color.white.opacity(0.9) : Color.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)

                        ScrollView {
                            Text(FeedMarkdown.body(post.body, fontSize: 12.5, onDark: isCinema))
                                .font(.system(size: 12.5))
                                .foregroundStyle(isCinema ? Color.white.opacity(0.9) : Color.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .frame(maxHeight: hasMedia ? 220 : 280)
                    }
                    .onTapGesture {
                        if hasMedia { withAnimation(Motion.micro) { expanded = false } }
                    }
                } else {
                    Text(FeedMarkdown.body(post.body, fontSize: 12.5, onDark: isCinema))
                        .font(.system(size: 12.5))
                        .foregroundStyle(isCinema ? Color.white.opacity(0.9) : Color.secondary)
                        .shadow(color: isCinema ? .black.opacity(0.72) : .clear, radius: 2, y: 1)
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
                    .foregroundStyle(isCinema ? Color.white.opacity(0.8) : Color.secondary)
                }
            }

            mediaAndFileStrip
        }

        if expanded && isCinema {
            content
                .padding(11)
                .background(.black.opacity(0.86), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.white.opacity(0.18), lineWidth: 0.7))
        } else {
            content
        }
    }

    @ViewBuilder
    private var mediaAndFileStrip: some View {
        if activeMedia != nil || !post.fileAttachments.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if let item = activeMedia {
                        Button {
                            openExternalMedia(item)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: item.kind == "video" ? "film" : item.kind == "audio" ? "waveform" : "photo")
                                    .font(.system(size: 9.5, weight: .semibold))
                                Text(item.displayPath)
                                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                    .frame(maxWidth: 210, alignment: .leading)
                                if post.visualMedia.count > 1 {
                                    Text("\(slideIndex + 1)/\(post.visualMedia.count)")
                                        .font(.system(size: 10, weight: .bold, design: .rounded))
                                        .monospacedDigit()
                                        .padding(.leading, 4)
                                        .overlay(alignment: .leading) {
                                            Rectangle()
                                                .fill(isCinema ? Color.white.opacity(0.28) : Color.primary.opacity(0.18))
                                                .frame(width: 1, height: 9)
                                        }
                                }
                            }
                            .foregroundStyle(isCinema ? Color.white.opacity(0.92) : Color.primary)
                            .padding(.horizontal, 8).padding(.vertical, 3.5)
                            .background(isCinema ? Color.white.opacity(0.14) : Color.primary.opacity(0.065), in: Capsule())
                            .overlay(Capsule().strokeBorder(isCinema ? Color.white.opacity(0.2) : Color.primary.opacity(0.11), lineWidth: 0.6))
                        }
                        .buttonStyle(.plain)
                        .help("Open \(item.displayPath)")

                        if currentSlideRepliesCount > 0 {
                            Button {
                                withAnimation(Motion.micro) { showReplies.toggle() }
                            } label: {
                                HStack(spacing: 3) {
                                    Image(systemName: "bubble.right.fill")
                                        .font(.system(size: 8.5))
                                    Text("\(currentSlideRepliesCount)")
                                        .font(.system(size: 10, weight: .bold, design: .rounded))
                                        .monospacedDigit()
                                }
                                .foregroundStyle(.white)
                                .padding(.horizontal, 7).padding(.vertical, 3.5)
                                .background(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.85), in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .help("Show notes on this slide")
                        }
                    }

                    ForEach(post.fileAttachments) { file in
                        Button {
                            if file.machine.isEmpty && FileManager.default.fileExists(atPath: file.path) {
                                NSWorkspace.shared.open(URL(fileURLWithPath: file.path))
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "doc.text")
                                    .font(.system(size: 10))
                                Text(file.displayPath)
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(isCinema ? Color.white.opacity(0.88) : Color.secondary)
                            .padding(.horizontal, 8).padding(.vertical, 3.5)
                            .background(isCinema ? Color.white.opacity(0.12) : Color.primary.opacity(0.06), in: Capsule())
                            .overlay(Capsule().strokeBorder(isCinema ? Color.white.opacity(0.15) : Color.primary.opacity(0.1), lineWidth: 0.6))
                        }
                        .buttonStyle(.plain)
                        .help("Open \(file.displayPath)")
                    }
                }
            }
            .padding(.top, 2)
        }
    }

    private var replyComposer: some View {
        let trimmed = currentDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let canSend = (!trimmed.isEmpty || !currentAttachments.isEmpty) && !copyingImages
        return HStack(alignment: .bottom, spacing: 7) {
            Button(action: pickImages) {
                Image(systemName: "photo.badge.plus")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(isCinema ? Color.white.opacity(0.76) : Color.secondary)
                    .frame(width: 24, height: 24)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .fixedSize()
            .disabled(copyingImages)
            .help("Attach image (or ⌘V / drag & drop)")

            TextField(
                "",
                text: draftBinding,
                prompt: Text(storyPromptLabel)
                    .foregroundColor(isCinema ? .white.opacity(0.55) : .secondary.opacity(0.72)),
                axis: .vertical
            )
            .textFieldStyle(.plain)
            .font(.system(size: 12.5))
            .foregroundStyle(isCinema ? Color.white : Color.primary)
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
                sendDraft(resolveNow: !hasMedia || press.modifiers.contains(.command))
                return .handled
            }
            .onSubmit { sendDraft(resolveNow: !hasMedia) }

            Button { sendDraft(resolveNow: !hasMedia) } label: {
                Group {
                    if copyingImages {
                        ProgressView().controlSize(.mini).tint(isCinema ? .white : .primary)
                    } else {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 20))
                            .foregroundStyle(
                                !canSend
                                    ? (isCinema ? Color.white.opacity(0.32) : Color.secondary.opacity(0.35))
                                    : Color(red: 0.25, green: 0.45, blue: 0.98)
                            )
                    }
                }
                .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .fixedSize()
            .disabled(!canSend)
            .help(
                hasMedia
                    ? "Send note on \(post.visualMedia.count > 1 ? "\(slideIndex + 1)/\(post.visualMedia.count) · " : "")\(activeShortName) (keeps open; ⌘⏎ to resolve)"
                    : "Send reply to \(post.authorName) and resolve"
            )
        }
        .padding(.leading, 9).padding(.trailing, 7).padding(.vertical, 5.5)
        .background(
            isCinema ? Color.black.opacity(0.76) : Color.primary.opacity(0.06),
            in: RoundedRectangle(cornerRadius: 18, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(
                    isCinema
                        ? Color.white.opacity(replyFocus.wrappedValue == post.id ? 0.45 : 0.22)
                        : Color.primary.opacity(replyFocus.wrappedValue == post.id ? 0.28 : 0.12),
                    lineWidth: 0.85
                )
        )
    }

    private func appendAttachments(_ imgs: [Attachment]) {
        guard !imgs.isEmpty else { return }
        if inbox.hudHidden {
            withAnimation(Motion.micro) { inbox.hudHidden = false }
        }
        var list = slideAttachments[activeSlideKey] ?? []
        list.append(contentsOf: imgs)
        if list.count > 8 { list = Array(list.prefix(8)) }
        withAnimation(Motion.micro) {
            slideAttachments[activeSlideKey] = list
        }
        replyFocus.wrappedValue = post.id
    }

    private func removeAttachment(_ id: UUID) {
        var list = slideAttachments[activeSlideKey] ?? []
        list.removeAll { $0.id == id }
        withAnimation(Motion.micro) {
            slideAttachments[activeSlideKey] = list.isEmpty ? nil : list
        }
    }

    private func pickImages() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.prompt = "Attach"
        if panel.runModal() == .OK {
            let found = panel.urls.compactMap(Attachments.file)
            appendAttachments(found)
        }
    }

    private func showBanner(_ text: String) {
        sentBannerTask?.cancel()
        withAnimation(Motion.micro) { sentBanner = text }
        sentBannerTask = Task {
            try? await Task.sleep(for: .seconds(2.2))
            guard !Task.isCancelled else { return }
            await MainActor.run {
                withAnimation(Motion.micro) { sentBanner = nil }
            }
        }
    }

    private func sendDraft(resolveNow: Bool) {
        let t = currentDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let attached = currentAttachments
        guard (!t.isEmpty || !attached.isEmpty), !copyingImages else { return }
        let key = activeSlideKey
        let media = activeMedia
        let idx1 = media != nil ? slideIndex + 1 : nil
        let total = media != nil ? post.visualMedia.count : nil
        let shortName = activeShortName
        let multi = post.visualMedia.count > 1

        slideDrafts[key] = ""
        slideAttachments[key] = nil
        if resolveNow {
            replyFocus.wrappedValue = nil
        }

        let finish: ([String], Bool) -> Void = { paths, onTarget in
            onReply(t, nil, paths, onTarget, resolveNow, media, idx1, total)
            if !resolveNow {
                let imgNote = paths.isEmpty ? "" : (paths.count == 1 ? " (+1 image)" : " (+\(paths.count) images)")
                let label = media != nil
                    ? "Sent on \(multi ? "\(idx1 ?? 1)/\(total ?? 1) · " : "")\(shortName)\(imgNote)"
                    : "Reply sent\(imgNote)"
                showBanner(label)
            }
        }

        if !attached.isEmpty && !post.machine.isEmpty {
            let urls = attached.map(\.url)
            let machine = post.machine
            copyingImages = true
            sentBannerTask?.cancel()
            withAnimation(Motion.micro) {
                sentBanner = "Sending \(urls.count == 1 ? "image" : "\(urls.count) images") to \(machine)…"
            }
            Task {
                let copied = (try? await Attachments.copy(urls, to: machine))
                await MainActor.run {
                    copyingImages = false
                    if let copied, !copied.isEmpty {
                        finish(copied, true)
                    } else {
                        // Fall back to local paths (daemon will also retry copy over hc).
                        finish(urls.map(\.path), false)
                    }
                }
            }
            return
        }

        finish(attached.map(\.url.path), true)
    }

    private func replyStoryLabel(_ r: FeedReplyInfo) -> String? {
        var bits: [String] = []
        if let idx = r.mediaIndex {
            bits.append(r.mediaCount.map { "\(idx)/\($0)" } ?? "#\(idx)")
        }
        if let disp = r.mediaDisplayPath, !disp.isEmpty {
            bits.append((disp as NSString).lastPathComponent)
        }
        return bits.isEmpty ? nil : bits.joined(separator: " · ")
    }

    private func jumpToReplyStory(_ r: FeedReplyInfo) {
        guard !post.visualMedia.isEmpty else { return }
        if let idx = r.mediaIndex, idx >= 1, idx <= post.visualMedia.count {
            withAnimation(Motion.micro) { slideIndex = idx - 1 }
            return
        }
        if let mp = r.mediaPath, let i = post.visualMedia.firstIndex(where: { $0.path == mp || $0.displayPath == mp }) {
            withAnimation(Motion.micro) { slideIndex = i }
        }
    }

    private func openExternalMedia(_ media: FeedMediaInfo) {
        Task {
            guard let url = await MediaCache.shared.resolvePlayableURL(media) else { return }
            NSWorkspace.shared.open(url)
        }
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

private struct FeedReplyImageThumb: View {
    let path: String
    let machine: String
    @State private var image: NSImage?

    private var mediaInfo: FeedMediaInfo {
        FeedMediaInfo(
            path: path,
            displayPath: (path as NSString).lastPathComponent,
            kind: "image",
            machine: machine,
            mime: "image/png"
        )
    }

    var body: some View {
        Button {
            Task {
                if let url = await MediaCache.shared.resolvePlayableURL(mediaInfo) {
                    NSWorkspace.shared.open(url)
                }
            }
        } label: {
            Group {
                if let image {
                    Image(nsImage: image)
                        .resizable()
                        .scaledToFill()
                } else {
                    ZStack {
                        Color.primary.opacity(0.1)
                        Image(systemName: "photo")
                            .font(.system(size: 13))
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .frame(width: 44, height: 44)
            .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.22), lineWidth: 0.7)
            )
        }
        .buttonStyle(.plain)
        .help("Open \((path as NSString).lastPathComponent)")
        .task(id: "\(machine):\(path)") {
            if let hit = MediaCache.shared.cachedImage(for: mediaInfo.id) {
                image = hit
                return
            }
            image = await MediaCache.shared.loadImage(mediaInfo)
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

    @ObservedObject private var inbox = InboxModel.shared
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
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            Text("Needs you")
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(Tone.blocked)
                                .padding(.horizontal, 7).padding(.vertical, 2)
                                .background(Tone.blocked.opacity(0.16), in: Capsule())
                            Circle().fill(Tone.blocked).frame(width: 6, height: 6)
                        }

                        if !item.title.isEmpty {
                            Text(item.title)
                                .font(.system(size: 15, weight: .bold))
                                .foregroundStyle(.primary)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        if let text = reply ?? (gist.isEmpty ? nil : gist) {
                            ViewThatFits(in: .vertical) {
                                Text(text)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(.secondary)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .fixedSize(horizontal: false, vertical: true)

                                ScrollView {
                                    Text(text)
                                        .font(.system(size: 12.5))
                                        .foregroundStyle(.secondary)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                .frame(maxHeight: 240)
                            }
                        }
                    }
                    .padding(.trailing, 54)

                    if let pending {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(pending.label)
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                    } else {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(item.options) { opt in
                                Button { answer(opt.key) } label: {
                                    HStack(spacing: 9) {
                                        Text(opt.key)
                                            .font(.system(size: 11, weight: .bold, design: .monospaced))
                                            .foregroundStyle(Tone.blocked)
                                            .frame(minWidth: 22, minHeight: 22)
                                            .padding(.horizontal, 4)
                                            .background(Tone.blocked.opacity(0.14), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                        Text(opt.label)
                                            .font(.system(size: 12.5, weight: .semibold))
                                            .foregroundStyle(.primary)
                                            .multilineTextAlignment(.leading)
                                        Spacer(minLength: 0)
                                    }
                                    .padding(.horizontal, 11).padding(.vertical, 8)
                                    .background(Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.primary.opacity(0.11), lineWidth: 0.8))
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(Pressable())
                            }
                        }
                        .padding(.trailing, 54)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
            }
            .opacity(inbox.hudHidden ? 0 : 1)
            .allowsHitTesting(!inbox.hudHidden)

            // Right rail: Open terminal + Dismiss
            VStack {
                Spacer()
                VStack(spacing: 10) {
                    if !item.pane.isEmpty {
                        Button(action: open) {
                            VStack(spacing: 3) {
                                HarnessLogo(harness: harness, size: 21, tile: true)
                                    .frame(width: 36, height: 36)
                                    .background(.regularMaterial, in: Circle())
                                    .overlay(Circle().strokeBorder(Color.primary.opacity(0.16), lineWidth: 1.2))
                                Text("Open")
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                        .onHover { h in hoveredTip = h ? "Open terminal (⏎)" : nil }
                    }
                    Button(action: dismiss) {
                        VStack(spacing: 3) {
                            Image(systemName: "xmark")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(.primary)
                                .frame(width: 36, height: 36)
                                .background(.regularMaterial, in: Circle())
                                .overlay(Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.85))
                            Text("Skip")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                    .onHover { h in hoveredTip = h ? "Dismiss prompt" : nil }
                }
                .overlay(alignment: .trailing) {
                    if let tip = hoveredTip {
                        Text(tip)
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.primary)
                            .fixedSize()
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.regularMaterial, in: Capsule())
                            .overlay(Capsule().strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.6))
                            .offset(x: -50)
                            .allowsHitTesting(false)
                    }
                }
                .padding(.trailing, 14)
                .padding(.bottom, 22)
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .opacity(inbox.hudHidden ? 0 : 1)
            .allowsHitTesting(!inbox.hudHidden)
        }
        .clipped()
        .animation(Motion.micro, value: inbox.hudHidden)
    }
}
