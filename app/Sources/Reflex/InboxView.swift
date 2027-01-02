import AppKit
import SwiftUI
import UniformTypeIdentifiers

// TikTok / Instagram Reels-style fullscreen feed for Desktop:
//   - Follows native macOS Light / Dark appearance (.raySurface glass) for empty
//     states, text cards, live prompts, audio previews, and floating chrome; uses
//     high-contrast cinema scrims strictly over photo/video frames.
//   - Instagram Stories segmented top progress bar that auto-advances across
//     multi-slide carousels (←/→ arrows or segment tap to jump).
//   - TikTok / Instagram / Facebook-style bottom-edge hairline scrubber on
//     video and audio reels, plus instant Esc-dismissible fullscreen video.
//   - Right-side overlaid action rail with crisp labels and hover tooltips.

@MainActor
final class InboxModel: ObservableObject {
    static let shared = InboxModel()
    @Published var shown = false
    /// When Reflex pops up the Feed for a newly arrived prompt, jump directly to it.
    @Published var requestedPromptId: Int?
    /// True while a feed video is presented in fullscreen (hides Inbox + edge rail).
    @Published var videoFullScreen = false
    /// Session-wide mute preference for inline video reels (audio reels auto-unmute on play).
    @Published var muted = true
    /// Clean viewing mode: hides top chrome, caption/scrim, composer, and action rail.
    @Published var hudHidden = false
    /// Post ID whose Instagram-style Comments bottom sheet is currently open (nil = closed).
    @Published var commentsOpenPostId: String? = nil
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

// Only the active slide offers a player to the floating header. Observe
// playback changes inside the button so they don't invalidate the pager.
private struct HeaderPlayer: Equatable {
    let post: String
    let controller: ReelMediaController
    let imageStory: Bool
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.post == rhs.post && lhs.controller === rhs.controller && lhs.imageStory == rhs.imageStory
    }
}

private struct HeaderPlayerKey: PreferenceKey {
    static let defaultValue: HeaderPlayer? = nil
    static func reduce(value: inout HeaderPlayer?, nextValue: () -> HeaderPlayer?) {
        if let next = nextValue() { value = next }
    }
}

private struct PlaybackButton: View {
    @ObservedObject var controller: ReelMediaController
    let imageStory: Bool
    var body: some View {
        let playing = imageStory ? !controller.userPaused : controller.isPlaying
        Button { controller.togglePlay(imageStory: imageStory) } label: {
            Image(systemName: playing ? "pause.fill" : "play.fill")
                .font(.system(size: 10.5, weight: .semibold))
                .frame(width: 26, height: 26)
                .background(ReelHeaderStyle.background, in: Circle())
                .overlay(Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.6))
                .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
        }
        .buttonStyle(.plain)
        .disabled(!imageStory && controller.player == nil)
        .accessibilityLabel(playing ? "Pause" : "Play")
        .help(playing ? "Pause (Space)" : "Play (Space)")
    }
}

private enum FeedEntry: Identifiable, Equatable {
    case prompt(ItemInfo)
    case post(FeedPostInfo)

    var id: String {
        switch self {
        case .prompt(let item): return "prompt:\(item.id)"
        case .post(let post): return "post:\(post.id)"
        }
    }

    var prompt: ItemInfo? {
        if case .prompt(let item) = self { return item }
        return nil
    }

    var post: FeedPostInfo? {
        if case .post(let post) = self { return post }
        return nil
    }
}

struct InboxView: View {
    static let width: CGFloat = 460

    @ObservedObject var store = Store.shared
    @ObservedObject var model = InboxModel.shared
    @Environment(\.accessibilityReduceMotion) private var reduce
    @FocusState private var replyFocusedPostId: String?
    @State private var activeReelId: String?
    @State private var entries: [FeedEntry] = []
    @State private var backlog = Set<String>()
    @State private var arrivals = ReelArrivals()
    @State private var refreshed = false
    private var ready: Bool { model.shown && (refreshed || !entries.isEmpty) }
    @State private var headerPlayer: HeaderPlayer?
    @State private var hudBtnHovered = false
    var openPane: (String) -> Void
    var close: () -> Void

    private var liveAsks: [ItemInfo] {
        store.state.inbox.filter(\.isLivePrompt).sorted { $0.at > $1.at }
    }

    private var isCommenting: Bool {
        replyFocusedPostId != nil || model.commentsOpenPostId != nil
    }

    private func updateEntries(opening: Bool = false, forceReconcile: Bool = false) {
        guard model.shown else { return }
        let old = opening ? [] : entries.map(\.id)
        let oldPostIds = opening ? [] : entries.compactMap(\.post).map(\.id)
        let fresh = store.feed.posts.filter { $0.priority == true }
        let older = opening ? [] : fresh.filter { backlog.contains($0.id) }
        let orderedPosts = stableReels(
            opening ? fresh : fresh.filter { !backlog.contains($0.id) },
            history: older + store.feed.posts.filter { $0.priority != true },
            order: oldPostIds
        )
        backlog = Set(store.feed.overflow ?? [])
        let promptEntries = liveAsks.map(FeedEntry.prompt)
        let postEntries = orderedPosts.map(FeedEntry.post)
        let combined = promptEntries + postEntries

        if opening {
            entries = combined
            if let req = model.requestedPromptId,
               combined.contains(where: { $0.id == "prompt:\(req)" }) {
                activeReelId = "prompt:\(req)"
            } else {
                activeReelId = combined.first?.id
            }
            model.requestedPromptId = nil
            return
        }

        // While actively commenting (focused reply box or open comments sheet),
        // update existing cards in place without prepending/removing items above
        // the active reel so NSScrollView and the text editor never jump.
        if isCommenting && !forceReconcile && !entries.isEmpty {
            let latestPrompts = Dictionary(liveAsks.map { ("prompt:\($0.id)", $0) }, uniquingKeysWith: { _, new in new })
            let latestPosts = Dictionary(orderedPosts.map { ("post:\($0.id)", $0) }, uniquingKeysWith: { _, new in new })
            entries = entries.map { entry in
                switch entry {
                case .prompt(let item):
                    return .prompt(latestPrompts[entry.id] ?? item)
                case .post(let post):
                    return .post(latestPosts[entry.id] ?? post)
                }
            }
            let unseenIds = Set(fresh.map { "post:\($0.id)" })
            let overflowIds = Set(older.map { "post:\($0.id)" })
            arrivals.refresh(previous: old, current: combined.map(\.id), active: activeReelId,
                             unseen: unseenIds, overflow: overflowIds)
            model.requestedPromptId = nil
            return
        }

        entries = combined
        if combined.isEmpty { model.hudHidden = false }

        // Only auto-focus a newly arrived prompt when the user is not already
        // reading or commenting on a post. Otherwise the header's "↑ Needs you"
        // pill alerts them without yanking them away from their current post.
        if let req = model.requestedPromptId {
            let target = "prompt:\(req)"
            if combined.contains(where: { $0.id == target }) {
                if currentReel == nil && !isCommenting && !model.videoFullScreen {
                    activeReelId = target
                }
                model.requestedPromptId = nil
            }
        }

        let unseenIds = Set(fresh.map { "post:\($0.id)" })
        let overflowIds = Set(older.map { "post:\($0.id)" })
        arrivals.refresh(previous: old, current: combined.map(\.id), active: activeReelId,
                         unseen: unseenIds, overflow: overflowIds)
        if !combined.contains(where: { $0.id == activeReelId }) {
            let index = activeReelId.flatMap { old.firstIndex(of: $0) } ?? 0
            activeReelId = combined.isEmpty ? nil : combined[min(index, combined.count - 1)].id
        }
    }

    private var currentIndex: Int {
        guard let activeReelId, let idx = entries.firstIndex(where: { $0.id == activeReelId }) else { return 0 }
        return idx
    }

    private var canStartAtTop: Bool {
        !refreshed && entries.isEmpty
    }

    private var currentEntry: FeedEntry? {
        entries.first { $0.id == activeReelId } ?? entries.first
    }

    private var currentPrompt: ItemInfo? {
        currentEntry?.prompt
    }

    private var currentReel: FeedPostInfo? {
        currentEntry?.post
    }

    private var readingPost: FeedPostInfo? {
        guard ready, let post = currentReel,
              post.status == "open", post.read == false else { return nil }
        return post
    }

    private var hasStoryBar: Bool {
        guard let post = currentReel else { return false }
        return post.visualMedia.count > 1
    }

    private var stageHeight: CGFloat {
        reelStageHeight(model.maxList)
    }

    private var nowMs: Int {
        store.serverNow > 0 ? store.serverNow : Int(Date().timeIntervalSince1970 * 1000)
    }

    var body: some View {
        ScrollViewReader { scrollProxy in
            ZStack(alignment: .top) {
                // Prompts and posts live together as first-class pages in the Feed.
                ReelPager(items: entries, width: InboxView.width, height: stageHeight,
                          position: $activeReelId, shown: model.shown && ready, proxy: scrollProxy) {
                    entry, nearby in
                    entryRow(entry, nearby: ready && nearby)
                }
                .opacity(ready ? 1 : 0)
                .allowsHitTesting(ready)
                if !ready {
                    ReelPlaceholder()
                        .padding(.horizontal, ReelLayout.inset)
                        .padding(.top, ReelLayout.controls + 38)
                        .padding(.bottom, ReelLayout.inset)
                }

                if ready && entries.isEmpty { emptyStage }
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
            .animation(model.shown ? Motion.enter : Motion.exit, value: model.shown)
            .focusable()
            .focusEffectDisabled()
            .onKeyPress(phases: .down) { handle($0) }
            .onPreferenceChange(HeaderPlayerKey.self) { headerPlayer = $0 }
            .onChange(of: model.shown, initial: true) { _, shown in
                if shown {
                    // Seed the pager before starting I/O. Subsequent snapshots
                    // reconcile against the page the reader has reached.
                    updateEntries(opening: true)
                } else {
                    model.requestedPromptId = nil
                    refreshed = false
                    activeReelId = nil
                    arrivals = ReelArrivals()
                    replyFocusedPostId = nil
                    model.hudHidden = false
                    model.commentsOpenPostId = nil
                }
            }
            .task(id: model.shown) {
                guard model.shown else { return }
                await store.refreshFeed()
                guard !Task.isCancelled, model.shown else { return }
                updateEntries(opening: canStartAtTop)
                refreshed = true
            }
            .onChange(of: activeReelId) { _, new in
                if model.commentsOpenPostId != nil { model.commentsOpenPostId = nil }
                arrivals.visit(new, first: entries.first?.id)
            }
            .onChange(of: readingPost, initial: true) { _, post in
                if let post { store.markFeedRead(post) }
            }
            .onChange(of: store.feed) { _, _ in
                updateEntries(opening: canStartAtTop)
            }
            .onChange(of: liveAsks) { _, _ in
                updateEntries(opening: canStartAtTop)
            }
            .onChange(of: model.requestedPromptId) { _, req in
                guard req != nil, model.shown else { return }
                updateEntries(opening: false)
            }
            .onChange(of: replyFocusedPostId) { old, new in
                if old != nil && new == nil && model.commentsOpenPostId == nil && model.shown {
                    updateEntries(opening: false)
                }
            }
            .onChange(of: model.commentsOpenPostId) { old, new in
                if old != nil && new == nil && replyFocusedPostId == nil && model.shown {
                    updateEntries(opening: false)
                }
            }
        }
    }

    @ViewBuilder
    private func entryRow(_ entry: FeedEntry, nearby: Bool) -> some View {
        switch entry {
        case .prompt(let item):
            LivePromptReelCard(
                item: item,
                agent: store.state.agents.first { $0.pane == item.pane },
                harness: HarnessLogo.harness(for: item, agent: store.state.agents.first { $0.pane == item.pane }) ?? "",
                now: nowMs,
                pending: store.state.pending.first { $0.item == item.id },
                answer: { store.answer(item: item, key: $0) },
                dismiss: { store.dismiss([item.id]) },
                open: { if !item.pane.isEmpty { openPane(item.pane) } }
            )
            .id(entry.id)
        case .post(let post):
            reelRow(post, nearby: nearby)
        }
    }

    @ViewBuilder
    private func reelRow(_ post: FeedPostInfo, nearby: Bool) -> some View {
        let isActive = ready && model.shown && ("post:\(post.id)") == (activeReelId ?? entries.first?.id)
        let live = nearby && store.liveAgent(for: post) != nil
            && (post.machine.isEmpty || !BoatLifetime.shared.needsWake(post.machine))
        FeedReelCard(
            isAuthorLive: live,
            canResumeAuthor: nearby && !live && store.canResumeAuthor(post),
            isSending: nearby && store.sendingFeedPostIds.contains(post.id),
            isOpeningAuthor: nearby && store.openingFeedPostIds.contains(post.id),
            nearby: nearby,
            post: post,
            now: nowMs,
            isActive: isActive,
            isReplyFocused: replyFocusedPostId == post.id,
            replyFocus: $replyFocusedPostId,
            onReply: { text, key, images, resolve, media, mediaIndex, mediaCount, mediaTimeMs, onResult in
                store.replyFeed(
                    post: post,
                    text: text,
                    choiceKey: key,
                    images: images,
                    resolve: resolve,
                    mediaPath: media?.path,
                    mediaDisplayPath: media?.displayPath,
                    mediaTimeMs: mediaTimeMs,
                    mediaIndex: mediaIndex,
                    mediaCount: mediaCount,
                    onResult: onResult
                )
            },
            onOpen: { onError in
                Task {
                    if let err = await store.openFeedAuthor(post, openPane: openPane) {
                        onError(err)
                    }
                }
            }
        )
        .equatable()
    }

    // MARK: Floating Adaptive Header & Empty Stage

    private func scrollToTop() {
        arrivals = ReelArrivals()
        if isCommenting {
            replyFocusedPostId = nil
            model.commentsOpenPostId = nil
        }
        updateEntries(opening: false, forceReconcile: true)
        activeReelId = entries.first?.id
    }

    private var floatingHeader: some View {
        let commentsOpen = model.commentsOpenPostId != nil
        let hideChrome = model.hudHidden || commentsOpen
        return HStack(spacing: 6) {
            if !hideChrome, currentPrompt == nil, let prompt = liveAsks.first {
                ReelNotice("↑ Needs you · \(liveAsks.count)") {
                    replyFocusedPostId = nil
                    model.commentsOpenPostId = nil
                    updateEntries(opening: false, forceReconcile: true)
                    withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
                        activeReelId = "prompt:\(prompt.id)"
                    }
                }
            }
            if !hideChrome, currentIndex > 0 || !arrivals.posts.isEmpty, currentPrompt == nil {
                if let entryId = arrivals.posts.first {
                    let count = arrivals.posts.count
                    ReelNotice(count == 1 ? "↑ New post" : "↑ \(count) new posts") {
                        replyFocusedPostId = nil
                        model.commentsOpenPostId = nil
                        updateEntries(opening: false, forceReconcile: true)
                        activeReelId = entries.first(where: { arrivals.posts.contains($0.id) })?.id ?? entryId
                    }
                }
            }
            Spacer(minLength: 4)

            if !store.state.herdr {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(Tone.blocked)
                    .padding(6)
                    .background(ReelHeaderStyle.background, in: Circle())
                    .overlay(Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.6))
                    .help(Settings.shared.usesCore ? "herdr-core unreachable" : "herdr unreachable")
                    .opacity(hideChrome ? 0 : 1)
                    .allowsHitTesting(!hideChrome)
            }

            if !ready || entries.count > 1 {
                ReelNavigation(index: currentIndex, count: ready ? entries.count : 0,
                               scrollToTop: scrollToTop, step: stepReel)
                    .opacity(hideChrome ? 0 : 1)
                    .allowsHitTesting(!hideChrome)
            }

            // The preference arrives a layout pass after the active ID. Keep
            // the slot during handoff, but never dispatch to the previous post.
            if ready && !hideChrome, currentPrompt == nil, let headerPlayer {
                PlaybackButton(controller: headerPlayer.controller, imageStory: headerPlayer.imageStory)
                    .disabled("post:\(headerPlayer.post)" != activeReelId)
                    .transition(.scale.combined(with: .opacity))
            }

            if ready && !entries.isEmpty && currentPrompt == nil && !commentsOpen {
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
                                Circle().fill(ReelHeaderStyle.background)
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
                        .background(ReelHeaderStyle.background, in: Circle())
                        .overlay(Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.6))
                        .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
                }
                .buttonStyle(.plain)
                .help("Close (Esc)")
                .transition(.opacity)
            }
        }
        .padding(.horizontal, ReelLayout.inset)
        .padding(.top, hasStoryBar ? ReelLayout.controlsWithProgress : ReelLayout.controls)
        .padding(.bottom, 10)
        .animation(reduce ? nil : Motion.swap, value: currentIndex > 0)
        .animation(reduce ? nil : Motion.swap, value: headerPlayer != nil)
        .animation(reduce ? nil : Motion.swap, value: hasStoryBar)
        .animation(reduce ? nil : Motion.swap, value: model.hudHidden)
        .animation(Motion.micro, value: model.commentsOpenPostId)
    }

    private var emptyStage: some View {
        ZStack {
            ReelBackdrop(kind: "update")
            VStack(spacing: 8) {
                Text("No posts yet")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.primary)
                Text("New updates will appear here.")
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
        guard !entries.isEmpty else { return }
        let next = max(0, min(entries.count - 1, currentIndex + delta))
        withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
            activeReelId = entries[next].id
        }
    }

    private func handle(_ press: KeyPress) -> KeyPress.Result {
        if let item = currentPrompt {
            switch press.key {
            case .escape: close()
            case .downArrow: stepReel(1)
            case .upArrow: stepReel(-1)
            case .return: if !item.pane.isEmpty { openPane(item.pane) }
            default:
                let key = press.characters.lowercased()
                if key == "j" { stepReel(1) }
                else if key == "k" { stepReel(-1) }
                else if (key == "r" && item.isQueuedCodexQuestion) ||
                            (key.count == 1 && "123456789".contains(key) && item.options.contains { $0.key == key }) {
                    store.answer(item: item, key: key)
                } else { return .ignored }
            }
            return .handled
        }
        if press.key == .escape {
            if FullscreenVideoPresenter.shared.isPresenting {
                FullscreenVideoPresenter.shared.dismiss()
                return .handled
            }
            if replyFocusedPostId != nil {
                replyFocusedPostId = nil
                return .handled
            }
            if model.commentsOpenPostId != nil {
                withAnimation(Motion.spring) { model.commentsOpenPostId = nil }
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
            if let post = currentReel {
                Task { _ = await store.openFeedAuthor(post, openPane: openPane) }
            }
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
        case "c":
            if let p = currentReel {
                withAnimation(Motion.spring) {
                    model.commentsOpenPostId = model.commentsOpenPostId == p.id ? nil : p.id
                }
            }
        case "r":
            if let p = currentReel {
                if model.hudHidden {
                    withAnimation(Motion.micro) { model.hudHidden = false }
                }
                replyFocusedPostId = p.id
            }
        case let d where d.count == 1 && "123456789".contains(d):
            if let post = currentReel, post.status == "open",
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

// Keep scrub events local to the small timestamp label.
@Observable private final class DraftTimes {
    var slides: [String: CommentTime] = [:]
}

private struct DraftStamp: View {
    let times: DraftTimes
    let key: String
    let onDark: Bool

    var body: some View {
        if let time = times.slides[key], time.pinned {
            Text(ReelMediaController.format(Double(time.ms) / 1000))
                .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                .foregroundStyle(onDark ? Color.white.opacity(0.8) : Color.secondary)
                .fixedSize()
        }
    }
}

private struct FeedReelCard: View, Equatable {
    // The callbacks act on this post through the same store and panel.
    // Unrelated store events should not rebuild card content or its player.
    static func == (lhs: Self, rhs: Self) -> Bool {
        if !lhs.nearby && !rhs.nearby { return lhs.post.id == rhs.post.id }
        return lhs.nearby == rhs.nearby && lhs.isActive == rhs.isActive
            && lhs.isAuthorLive == rhs.isAuthorLive && lhs.canResumeAuthor == rhs.canResumeAuthor
            && lhs.isSending == rhs.isSending
            && lhs.isOpeningAuthor == rhs.isOpeningAuthor && lhs.isReplyFocused == rhs.isReplyFocused
            && lhs.now / 1000 == rhs.now / 1000 && lhs.post == rhs.post
    }

    let isAuthorLive: Bool
    let canResumeAuthor: Bool
    let isSending: Bool
    let isOpeningAuthor: Bool
    let nearby: Bool
    let post: FeedPostInfo
    let now: Int
    let isActive: Bool
    let isReplyFocused: Bool
    var replyFocus: FocusState<String?>.Binding
    let onReply: (String, String?, [String], Bool, FeedMediaInfo?, Int?, Int?, Int?, @escaping (FeedReplyResponse?) -> Void) -> Void
    let onOpen: (@escaping (String) -> Void) -> Void

    @ObservedObject private var inbox = InboxModel.shared
    @StateObject private var mediaCtrl = ReelMediaController()
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.colorScheme) private var scheme
    @State private var slideIndex = 0
    @State private var expanded = false
    @State private var captionTruncated = false
    @State private var draftTimes = DraftTimes()
    @State private var slideDrafts: [String: String] = [:]
    @State private var slideAttachments: [String: [Attachment]] = [:]
    @State private var previewAttachment: Attachment?
    @State private var dropTargeted = false
    @State private var copyingImages = false
    @State private var sentBanner: String?
    @State private var sentBannerTask: Task<Void, Never>?
    @State private var hoveredTip: String?

    private var showComments: Bool { inbox.commentsOpenPostId == post.id }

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

    private var activeIsImageStory: Bool {
        activeMedia?.kind == "image" && post.visualMedia.count > 1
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

    private var sentAtMs: Int { FeedTimestamp.sentMs(for: post) }

    private var timestampLabel: String { FeedTimestamp.postLabel(sentAtMs, nowMs: now) }

    private var timestampTooltip: String {
        guard sentAtMs > 0 else { return timestampLabel }
        return "Sent \(FeedTimestamp.fullDateTime(sentAtMs))"
    }

    // Keep drafts and per-slide state on the card while unloading distant
    // media, Markdown and native controls.
    var body: some View {
        if nearby {
            stage.transition(.identity)
        }
    }

    private var stage: some View {
        GeometryReader { geo in
            let stageH = max(480, geo.size.height)
            let sheetH = round(stageH * (hasMedia ? 0.62 : 0.72))
            let previewAreaH = stageH - sheetH

            ZStack {
                // Dark stage backdrop when Instagram Comments split-view shrinks the media preview
                if showComments {
                    (isCinema ? Color(red: 0.04, green: 0.04, blue: 0.055) : Color.black.opacity(scheme == .dark ? 0.42 : 0.16))
                        .ignoresSafeArea()
                        .onTapGesture {
                            withAnimation(Motion.spring) {
                                replyFocus.wrappedValue = nil
                                inbox.commentsOpenPostId = nil
                            }
                        }
                }

                // Layer 1: Live media stage — smoothly shrinks into a centered rounded preview
                // card above the Instagram Comments sheet while keeping playback uninterrupted.
                VStack(spacing: 0) {
                    Color.clear
                        .overlay {
                            if hasMedia {
                                FeedReelMediaStage(
                                    media: post.visualMedia,
                                    slideIndex: $slideIndex,
                                    isActive: isActive,
                                    paused: isReplyFocused || copyingImages || isOpeningAuthor || expanded || showComments,
                                    dimmed: expanded && !isCinema,
                                    onDismissFocus: isReplyFocused ? { replyFocus.wrappedValue = nil } : nil,
                                    repliedSlides: repliedSlides,
                                    onPlayback: { [postID = post.id] media, result in
                                        Task {
                                            _ = await Client.local.post("/api/feed/playback", [
                                                "id": postID, "mediaPath": media.path, "result": result
                                            ])
                                        }
                                    },
                                    controller: mediaCtrl
                                )
                            } else {
                                ReelBackdrop(kind: post.kind)
                            }
                        }
                        .frame(
                            width: showComments && hasMedia ? min(geo.size.width - 110, round((previewAreaH - 22) * 0.78)) : geo.size.width,
                            height: showComments ? max(120, previewAreaH - 22) : stageH
                        )
                        .clipShape(RoundedRectangle(cornerRadius: showComments ? 16 : 0, style: .continuous))
                        .overlay {
                            if showComments && hasMedia {
                                RoundedRectangle(cornerRadius: 16, style: .continuous)
                                    .strokeBorder(Color.white.opacity(0.14), lineWidth: 0.8)
                                    .allowsHitTesting(false)
                            }
                        }
                        .shadow(color: .black.opacity(showComments ? 0.45 : 0), radius: 14, y: 6)
                        .padding(.top, showComments ? 12 : 0)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            if showComments {
                                withAnimation(Motion.spring) {
                                    replyFocus.wrappedValue = nil
                                    inbox.commentsOpenPostId = nil
                                }
                            } else if isReplyFocused {
                                replyFocus.wrappedValue = nil
                            } else if isActive && activeIsImageStory {
                                mediaCtrl.togglePlay(imageStory: true)
                            }
                        }
                    if showComments {
                        Spacer(minLength: 0)
                    }
                }
                .frame(width: geo.size.width, height: stageH, alignment: .top)
                .overlay(alignment: .topTrailing) {
                    if showComments && activeIsPlayable {
                        Button {
                            inbox.muted.toggle()
                            mediaCtrl.setMuted(inbox.muted)
                        } label: {
                            Image(systemName: inbox.muted ? "speaker.slash.fill" : "speaker.wave.2.fill")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(width: 28, height: 28)
                                .background(
                                    inbox.muted ? Color.black.opacity(0.66) : Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.9),
                                    in: Circle()
                                )
                                .overlay(Circle().strokeBorder(.white.opacity(0.22), lineWidth: 0.7))
                        }
                        .buttonStyle(.plain)
                        .padding(.trailing, 14)
                        .padding(.top, max(16, previewAreaH - 40))
                        .help(inbox.muted ? "Unmute (M)" : "Mute (M)")
                        .transition(.opacity)
                    }
                }

                // Layer 2: Post content, reply composer and action rail
                VStack(spacing: 0) {
                    Spacer(minLength: hasMedia ? 80 : 56)
                    bottomOverlay
                }
                .opacity(inbox.hudHidden || showComments ? 0 : 1)
                .allowsHitTesting(!inbox.hudHidden && !showComments)

                // Layer 3: TikTok / Instagram / Facebook bottom-edge hairline scrubber
                if activeIsPlayable && !showComments {
                    VStack {
                        Spacer()
                        ReelScrubBar(controller: mediaCtrl, onDark: isCinema) { milliseconds in
                            let key = activeSlideKey
                            guard !isSending, draftTimes.slides[key]?.pinned == true else { return }
                            mediaCtrl.scrubComment(&draftTimes.slides[key, default: CommentTime()], to: milliseconds)
                        }
                        .padding(.horizontal, ReelLayout.inset)
                    }
                }

                // Layer 4: Instagram-style Comments Bottom Sheet
                if showComments {
                    VStack(spacing: 0) {
                        Spacer(minLength: 0)
                        instagramCommentsSheet
                            .frame(width: geo.size.width, height: sheetH)
                    }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .zIndex(20)
                }
            }
            .frame(width: geo.size.width, height: stageH)
            .clipped()
            .animation(Motion.micro, value: inbox.hudHidden)
            .animation(Motion.spring, value: showComments)
        }
        .preference(key: HeaderPlayerKey.self, value: isActive && (activeIsPlayable || activeIsImageStory)
                    ? HeaderPlayer(post: post.id, controller: mediaCtrl, imageStory: activeIsImageStory) : nil)
        .onChange(of: isReplyFocused && isActive ? activeSlideKey : nil) { old, key in
            if let old {
                let keep = !(slideDrafts[old] ?? "").isEmpty || !(slideAttachments[old] ?? []).isEmpty
                draftTimes.slides[old]?.blur(keep)
            }
            if key != nil { beginComment() }
        }
        .onChange(of: inbox.playToggleTick) { _, _ in
            guard isActive, activeIsPlayable || activeIsImageStory else { return }
            mediaCtrl.togglePlay(imageStory: activeIsImageStory)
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
            guard isActive, !inbox.pendingPasteImages.isEmpty else { return }
            let imgs = inbox.pendingPasteImages
            inbox.pendingPasteImages = []
            appendAttachments(imgs)
        }
        .onDrop(of: [.fileURL, .image], isTargeted: $dropTargeted) { providers in
            Attachments.readProviders(providers, stageFiles: true) { imgs in
                guard !imgs.isEmpty else { return }
                appendAttachments(imgs)
            }
            return true
        }
        .overlay {
            if dropTargeted {
                ZStack {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(Color(red: 0.25, green: 0.45, blue: 0.98), style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
                        .background(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.10), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .padding(6)
                    Label("Drop to attach image", systemImage: "photo.badge.plus")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(Color(red: 0.16, green: 0.34, blue: 0.88).opacity(0.92), in: Capsule())
                        .shadow(color: .black.opacity(0.24), radius: 12, y: 4)
                }
                .allowsHitTesting(false)
                .transition(.opacity)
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
            if isAuthorLive || canResumeAuthor || !post.authorPane.isEmpty {
                railAvatarButton
            }
            railButton(
                symbol: "bubble.right.fill",
                label: post.replies.isEmpty ? "Reply" : "\(post.replies.count)",
                tip: post.replies.isEmpty ? "Comments (C)" : "Comments (\(post.replies.count)) · C",
                badge: post.replies.isEmpty ? nil : post.replies.count,
                active: showComments
            ) {
                withAnimation(Motion.spring) {
                    inbox.commentsOpenPostId = showComments ? nil : post.id
                }
            }
        }
    }

    @ViewBuilder
    private func railTooltipPill(_ tip: String) -> some View {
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
            .allowsHitTesting(false)
            .transition(.opacity)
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
                .overlay(alignment: .trailing) {
                    if hoveredTip == muteTip {
                        railTooltipPill(muteTip)
                            .offset(x: -40)
                    }
                }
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
                .overlay(alignment: .trailing) {
                    if hoveredTip == expTip {
                        railTooltipPill(expTip)
                            .offset(x: -40)
                    }
                }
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
        let tip = isOpeningAuthor
            ? "Resuming session…"
            : (canResumeAuthor ? "Resume session (⏎)" : "Open terminal (⏎)")
        let label = isOpeningAuthor ? "Resuming" : (canResumeAuthor ? "Resume" : "Open")
        let badgeColor = canResumeAuthor
            ? Color(red: 0.94, green: 0.58, blue: 0.14)
            : Color(red: 0.25, green: 0.45, blue: 0.98)
        return Button {
            onOpen { err in
                showBanner(err)
            }
        } label: {
            VStack(spacing: 2) {
                ZStack(alignment: .bottomTrailing) {
                    HarnessLogo(harness: post.authorKind, size: 20, tile: true)
                        .frame(width: 34, height: 34)
                        .opacity(isOpeningAuthor ? 0.65 : 1)
                        .background {
                            if isCinema { Circle().fill(Color.black.opacity(0.68)) }
                            else { Circle().fill(.regularMaterial) }
                        }
                        .overlay(Circle().strokeBorder(isCinema ? Color.white.opacity(0.86) : Color.primary.opacity(0.18), lineWidth: 1.5))
                        .shadow(color: .black.opacity(isCinema ? 0.42 : 0.1), radius: 8, y: 3)
                    Group {
                        if isOpeningAuthor {
                            ProgressView()
                                .controlSize(.mini)
                                .scaleEffect(0.55)
                        } else {
                            Image(systemName: canResumeAuthor ? "arrow.clockwise" : "arrow.up.right")
                                .font(.system(size: 8, weight: .bold))
                                .foregroundStyle(.white)
                        }
                    }
                    .frame(width: 14, height: 14)
                    .background(badgeColor, in: Circle())
                    .overlay(Circle().strokeBorder(isCinema ? Color(red: 0.03, green: 0.03, blue: 0.05) : Color.white, lineWidth: 1.5))
                    .offset(x: 2, y: 2)
                }
                .overlay(alignment: .trailing) {
                    if hoveredTip == tip {
                        railTooltipPill(tip)
                            .offset(x: -44)
                    }
                }
                Text(label)
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(isCinema ? Color.white : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.95) : .clear, radius: 3, y: 1)
            }
        }
        .buttonStyle(.plain)
        .disabled(isOpeningAuthor)
        .onHover { h in
            withAnimation(Motion.micro) { hoveredTip = h ? tip : (hoveredTip == tip ? nil : hoveredTip) }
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
                .overlay(alignment: .trailing) {
                    if isHovered {
                        railTooltipPill(tip)
                            .offset(x: -44)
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

    @ViewBuilder
    private var postOptions: some View {
        if post.status == "open" && !post.options.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(post.options) { opt in
                    Button {
                        onReply(opt.label, opt.key, [], true, nil, nil, nil, nil) { res in
                            if res?.ok != true { showBanner(res?.error ?? "Could not confirm answer") }
                        }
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
            .disabled(isSending)
        } else if let option = post.selectedOption {
            Label("You chose \(option.label)", systemImage: "checkmark.circle.fill")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(isCinema ? Color.white : Color.primary)
                .padding(.horizontal, 11).padding(.vertical, 8)
                .background(isCinema ? Color.black.opacity(0.64) : Color.primary.opacity(0.055),
                            in: RoundedRectangle(cornerRadius: 11))
        }
    }

    private var bottomOverlay: some View {
        let copy = FeedMarkdown.reelCopy(title: post.title, body: post.body, source: post.source)
        let railInset: CGFloat = 54
        return VStack(alignment: .leading, spacing: 9) {
            ReelPostContent {
                VStack(alignment: .leading, spacing: 9) {
                    copyBlock(displayTitle: copy.title, bodyText: copy.body)
                    postOptions
                }
            }
            .padding(.trailing, railInset)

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
                .padding(.trailing, railInset)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }

            attachmentPreviewStrip(onDark: isCinema)
                .padding(.trailing, railInset)
            replyComposer(inSheet: false)
                .overlay(alignment: .topTrailing) {
                    // Keep the last label above the field as the draft wraps.
                    rightActionRail
                        .fixedSize()
                        .alignmentGuide(.top) { $0[.bottom] + 12 }
                }
        }
        .padding(.horizontal, ReelLayout.inset)
        .padding(.top, isCinema ? 56 : 24)
        .padding(.bottom, activeIsPlayable ? ReelLayout.controlsWithProgress : ReelLayout.controls)
        .animation(reduce ? nil : Motion.swap, value: activeIsPlayable)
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
            } else if hasMedia {
                let surface = scheme == .dark
                    ? Color(red: 0.11, green: 0.115, blue: 0.13)
                    : Color(nsColor: .windowBackgroundColor)
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0.0),
                        .init(color: surface.opacity(0.72), location: 0.22),
                        .init(color: surface.opacity(0.94), location: 0.52),
                        .init(color: surface.opacity(0.98), location: 1.0),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .allowsHitTesting(false)
            }
        }
    }

    @ViewBuilder
    private func copyBlock(displayTitle: String, bodyText: String) -> some View {
        let content = VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text("@\(post.authorName)")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(isCinema ? Color.white : Color.primary)
                    .shadow(color: isCinema ? .black.opacity(0.75) : .clear, radius: 2, y: 1)
                    .lineLimit(1)
                    .truncationMode(.tail)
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
                    .fixedSize()
                if post.userUrgency == "urgent" && post.status == "open" {
                    Circle()
                        .fill(Tone.blocked)
                        .frame(width: 6, height: 6)
                }
                Text(timestampLabel)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(isCinema ? Color.white.opacity(0.74) : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.75) : .clear, radius: 2, y: 1)
                    .monospacedDigit()
                    .lineLimit(1)
                    .fixedSize()
                    .help(timestampTooltip)
            }

            let subBits = [post.project, post.machine, post.userReason].filter { !$0.isEmpty }
            if !subBits.isEmpty {
                Text(subBits.joined(separator: " · "))
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(isCinema ? Color.white.opacity(0.72) : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.75) : .clear, radius: 2, y: 1)
                    .lineLimit(1)
            }

            if hasMedia && !expanded {
                FeedCaption(title: displayTitle, text: bodyText, onDark: isCinema)
                    .equatable()
                    .onPreferenceChange(Text.LayoutKey.self) { layouts in
                        captionTruncated = FeedCaption.overflows(layouts)
                    }
                    .onTapGesture {
                        guard captionTruncated else { return }
                        withAnimation(Motion.micro) { expanded = true }
                    }
            } else {
                if !displayTitle.isEmpty {
                    Text(FeedMarkdown.inline(displayTitle, fontSize: FeedMarkdown.bodyFontSize, baseBold: true, onDark: isCinema))
                        .font(.system(size: FeedMarkdown.bodyFontSize, weight: .semibold))
                        .lineSpacing(2)
                        .shadow(color: isCinema ? .black.opacity(0.78) : .clear, radius: 3, y: 1)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 2)
                        .padding(.bottom, bodyText.isEmpty ? 0 : 4)
                }
                if !bodyText.isEmpty {
                    FeedMarkdownView(text: bodyText, fontSize: FeedMarkdown.bodyFontSize, onDark: isCinema)
                        .equatable()
                        .textSelection(.enabled)
                }
            }

            if hasMedia && (expanded || captionTruncated) {
                Button(expanded ? "Show less" : "Read more") {
                    withAnimation(Motion.micro) { expanded.toggle() }
                }
                .buttonStyle(.plain)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(isCinema ? Color.white : Color.accentColor)
            }

            mediaAndFileStrip
        }

        if expanded && hasMedia {
            if isCinema {
                content
                    .padding(11)
                    .background(.black.opacity(0.86), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.white.opacity(0.18), lineWidth: 0.7))
            } else {
                let cardFill = scheme == .dark
                    ? Color(red: 0.11, green: 0.115, blue: 0.135).opacity(0.95)
                    : Color(nsColor: .windowBackgroundColor).opacity(0.96)
                content
                    .padding(12)
                    .background {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(.regularMaterial)
                            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(cardFill))
                    }
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.75))
                    .shadow(color: .black.opacity(scheme == .dark ? 0.32 : 0.08), radius: 10, y: 4)
            }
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
                                withAnimation(Motion.spring) { inbox.commentsOpenPostId = post.id }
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

    // MARK: Instagram-Style Comments Bottom Sheet

    private var instagramCommentsSheet: some View {
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: 22,
            bottomLeadingRadius: 0,
            bottomTrailingRadius: 0,
            topTrailingRadius: 22,
            style: .continuous
        )
        return VStack(spacing: 0) {
            // Grabber & centered title header
            VStack(spacing: 8) {
                Capsule()
                    .fill(Color.primary.opacity(0.24))
                    .frame(width: 36, height: 4)
                    .padding(.top, 9)

                ZStack {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text("Comments")
                            .font(.system(size: 13.5, weight: .bold))
                            .foregroundStyle(.primary)
                        if !post.replies.isEmpty {
                            Text("\(post.replies.count)")
                                .font(.system(size: 11.5, weight: .semibold, design: .rounded))
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                    }
                    HStack {
                        Spacer()
                        Button {
                            withAnimation(Motion.spring) {
                                replyFocus.wrappedValue = nil
                                inbox.commentsOpenPostId = nil
                            }
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10.5, weight: .bold))
                                .foregroundStyle(.secondary)
                                .frame(width: 24, height: 24)
                                .background(Color.primary.opacity(0.07), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .help("Close comments (Esc)")
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
                .padding(.bottom, 10)
            }
            .frame(maxWidth: .infinity)

            Divider().opacity(0.45)

            // Scrollable comment rows
            ScrollViewReader { proxy in
                ScrollView {
                    if post.replies.isEmpty {
                        VStack(spacing: 6) {
                            Image(systemName: "bubble.left.and.bubble.right")
                                .font(.system(size: 24, weight: .light))
                                .foregroundStyle(.secondary.opacity(0.7))
                            Text("No comments yet")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(.primary)
                            Text("Add a note, follow-up, or reference image below.")
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 46)
                    } else {
                        LazyVStack(alignment: .leading, spacing: 14) {
                            ForEach(post.replies) { r in
                                instagramCommentRow(r)
                                    .id(r.id)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                    }
                }
                .onChange(of: post.replies.count) { _, _ in
                    if let lastId = post.replies.last?.id {
                        withAnimation(Motion.micro) { proxy.scrollTo(lastId, anchor: .bottom) }
                    }
                }
            }

            Divider().opacity(0.45)

            // Docked Instagram-style bottom comment bar
            VStack(alignment: .leading, spacing: 7) {
                if let banner = sentBanner {
                    HStack(spacing: 5) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 10.5))
                            .foregroundStyle(Tone.done)
                        Text(banner)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(Color.primary.opacity(0.07), in: Capsule())
                    .transition(.opacity)
                }
                attachmentPreviewStrip(onDark: false)
                HStack(alignment: .bottom, spacing: 8) {
                    ZStack {
                        Circle()
                            .fill(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.18))
                        Text("Y")
                            .font(.system(size: 12, weight: .bold, design: .rounded))
                            .foregroundStyle(Color(red: 0.25, green: 0.45, blue: 0.98))
                    }
                    .frame(width: 30, height: 30)
                    .padding(.bottom, 2)

                    replyComposer(inSheet: true)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .background {
            shape.fill(.regularMaterial)
                .overlay(shape.fill(scheme == .dark ? Color(red: 0.09, green: 0.09, blue: 0.11).opacity(0.84) : Color.white.opacity(0.74)))
        }
        .clipShape(shape)
        .overlay(shape.strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.7))
        .shadow(color: .black.opacity(0.32), radius: 22, y: -4)
    }

    private func instagramCommentRow(_ r: FeedReplyInfo) -> some View {
        let isUser = r.author == "user"
        let isPostAuthor = !isUser && !post.authorPane.isEmpty && r.author == post.authorPane
        return HStack(alignment: .top, spacing: 10) {
            if isUser {
                ZStack {
                    Circle()
                        .fill(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.18))
                    Text("Y")
                        .font(.system(size: 12, weight: .bold, design: .rounded))
                        .foregroundStyle(Color(red: 0.25, green: 0.45, blue: 0.98))
                }
                .frame(width: 30, height: 30)
            } else {
                HarnessLogo(harness: post.authorKind, size: 18, tile: true)
                    .frame(width: 30, height: 30)
                    .background(Color.primary.opacity(0.08), in: Circle())
                    .overlay(Circle().strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.8))
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(isUser && r.via == "macInbox" ? "You · Mac Inbox" : r.authorLabel)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(FeedTimestamp.postLabel(r.at, nowMs: now))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                        .lineLimit(1)
                        .help(r.at > 0 ? "Sent \(FeedTimestamp.fullDateTime(r.at))" : "")
                    if isPostAuthor {
                        Text("Author")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Color.primary.opacity(0.07), in: Capsule())
                    }
                    if let refLabel = replyStoryLabel(r) {
                        Button {
                            jumpToReplyStory(r)
                        } label: {
                            Text(refLabel)
                                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                .foregroundStyle(Color(red: 0.25, green: 0.45, blue: 0.98))
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .padding(.horizontal, 6).padding(.vertical, 1.5)
                                .background(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.13), in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .help("Jump to \(refLabel)")
                    }
                }

                if !r.body.isEmpty {
                    Text(FeedMarkdown.inline(r.body, fontSize: FeedMarkdown.bodyFontSize, onDark: scheme == .dark))
                        .font(.system(size: FeedMarkdown.bodyFontSize, weight: .regular))
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if let imgs = r.images, !imgs.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(imgs, id: \.self) { imgPath in
                                FeedReplyImageThumb(path: imgPath, machine: post.machine)
                            }
                        }
                    }
                    .padding(.top, 2)
                }

                Button("Reply") {
                    replyFocus.wrappedValue = post.id
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.secondary)
                .padding(.top, 1)
            }
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private func attachmentPreviewStrip(onDark: Bool) -> some View {
        if !currentAttachments.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(currentAttachments) { att in
                        ZStack(alignment: .topTrailing) {
                            Button {
                                previewAttachment = att
                            } label: {
                                Image(nsImage: att.thumb)
                                    .resizable()
                                    .scaledToFill()
                                    .frame(width: 44, height: 44)
                                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                                            .strokeBorder(onDark ? Color.white.opacity(0.32) : Color.primary.opacity(0.18), lineWidth: 0.85)
                                    )
                                    .shadow(color: .black.opacity(onDark ? 0.28 : 0.10), radius: 4, y: 1.5)
                            }
                            .buttonStyle(.plain)
                            .help("Preview image")
                            .popover(
                                isPresented: Binding(
                                    get: { previewAttachment?.id == att.id },
                                    set: { if !$0 { previewAttachment = nil } }
                                ),
                                arrowEdge: .top
                            ) {
                                VStack(spacing: 8) {
                                    Image(nsImage: att.thumb)
                                        .resizable()
                                        .scaledToFit()
                                        .frame(maxWidth: 320, maxHeight: 280)
                                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                    HStack(spacing: 8) {
                                        Text("\(Int(att.thumb.size.width))×\(Int(att.thumb.size.height))")
                                            .font(.system(size: 11, weight: .medium).monospacedDigit())
                                            .foregroundStyle(.secondary)
                                        Spacer(minLength: 0)
                                        Button("Remove", role: .destructive) {
                                            previewAttachment = nil
                                            removeAttachment(att.id)
                                        }
                                        .controlSize(.small)
                                    }
                                }
                                .padding(10)
                            }
                            Button {
                                if previewAttachment?.id == att.id { previewAttachment = nil }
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
    }

    private func replyComposer(inSheet: Bool) -> some View {
        let onDark = !inSheet && isCinema
        let trimmed = currentDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let canSend = (!trimmed.isEmpty || !currentAttachments.isEmpty) && !copyingImages && !isSending
        let answering = !inSheet && post.needsAnswer == true && post.options.isEmpty && !hasMedia
        let placeholderText: String = {
            if inSheet {
                if let item = activeMedia {
                    let name = (item.displayPath as NSString).lastPathComponent
                    return post.visualMedia.count > 1
                        ? "Add a comment on \(slideIndex + 1)/\(post.visualMedia.count) · \(name)…"
                        : "Add a comment on \(name)…"
                }
                return "Add a comment for \(post.authorName)…"
            }
            return storyPromptLabel
        }()
        return HStack(alignment: .center, spacing: 7) {
            if !inSheet {
                Button(action: pickImages) {
                    Image(systemName: "photo.badge.plus")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(onDark ? Color.white.opacity(0.76) : Color.secondary)
                        .frame(width: 24, height: 24)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .fixedSize()
                .disabled(copyingImages)
                .help("Attach image (or ⌘V / drag & drop)")
            }

            DraftStamp(times: draftTimes, key: activeSlideKey, onDark: onDark)

            // A vertical TextField can request an extra row before the editor wraps.
            // Measure the draft at the available width, counting a trailing newline.
            Text(verbatim: currentDraft + "\u{200B}")
                .lineLimit(4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .hidden()
                .overlay {
                    TextField("", text: draftBinding, axis: .vertical)
                        .disabled(isSending)
                        .textFieldStyle(.plain)
                        .foregroundStyle(onDark ? Color.white : Color.primary)
                        .lineLimit(1...4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityLabel(Text(placeholderText))
                        .clipped()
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
                            sendDraft(resolveNow: answering)
                            return .handled
                        }
                        .onSubmit { sendDraft(resolveNow: answering) }
                }
                // Center the measured editor as a unit. Giving the field the 24pt
                // minimum lets AppKit top-align a single line just before it wraps.
                .frame(minHeight: 24)
                // Long filenames in the prompt must not affect the row count.
                .overlay(alignment: .leading) {
                    if currentDraft.isEmpty {
                        Text(placeholderText)
                            .foregroundStyle(onDark ? Color.white.opacity(0.55) : Color.secondary.opacity(0.72))
                            .lineLimit(1)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                }
                .font(.system(size: 12.5))
                // Center the visible text with the photo symbol and timestamp.
                // Move the prompt and editor together without changing wrap height.
                .offset(y: -0.5)
                .layoutPriority(1)

            if inSheet {
                Button(action: pickImages) {
                    Image(systemName: "photo")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 24, height: 24)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .fixedSize()
                .disabled(copyingImages)
                .help("Attach image (or ⌘V / drag & drop)")
            }

            Button { sendDraft(resolveNow: answering) } label: {
                Group {
                    if copyingImages {
                        ProgressView().controlSize(.mini).tint(onDark ? .white : .primary)
                    } else {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 20))
                            .foregroundStyle(
                                !canSend
                                    ? (onDark ? Color.white.opacity(0.32) : Color.secondary.opacity(0.35))
                                    : Color(red: 0.25, green: 0.45, blue: 0.98)
                            )
                    }
                }
                .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .fixedSize()
            .disabled(!canSend)
            .help(answering ? "Send answer to \(post.authorName)" : "Send comment to \(post.authorName)")
        }
        .padding(.leading, inSheet ? 13 : 9).padding(.trailing, 7).padding(.vertical, 5.5)
        .background(
            onDark ? Color.black.opacity(0.76) : Color.primary.opacity(0.06),
            in: RoundedRectangle(cornerRadius: 18, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(
                    onDark
                        ? Color.white.opacity(isReplyFocused ? 0.45 : 0.22)
                        : Color.primary.opacity(isReplyFocused ? 0.28 : 0.12),
                    lineWidth: 0.85
                )
        )
    }

    private func beginComment() {
        guard isActive, activeIsPlayable, mediaCtrl.loadedMediaId == activeSlideKey else { return }
        mediaCtrl.focusComment(&draftTimes.slides[activeSlideKey, default: CommentTime()])
    }

    private func appendAttachments(_ imgs: [Attachment]) {
        guard !imgs.isEmpty else { return }
        if inbox.hudHidden {
            withAnimation(Motion.micro) { inbox.hudHidden = false }
        }
        beginComment()
        var list = slideAttachments[activeSlideKey] ?? []
        let before = list.count
        list.append(contentsOf: imgs)
        let capped = list.count > 8
        if capped { list = Array(list.prefix(8)) }
        withAnimation(Motion.micro) {
            slideAttachments[activeSlideKey] = list
        }
        if capped {
            showBanner("Up to 8 images per comment")
        } else if list.count > before {
            let added = list.count - before
            showBanner(added == 1 ? "Attached image" : "Attached \(added) images")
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
            let found = panel.urls.compactMap(Attachments.stage)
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
        guard (!t.isEmpty || !attached.isEmpty), !copyingImages, !isSending else { return }
        let key = activeSlideKey
        if draftTimes.slides[key]?.pinned != true { beginComment() }
        let stamp = draftTimes.slides[key]
        let media = activeMedia
        let idx1 = media != nil ? slideIndex + 1 : nil
        let total = media != nil ? post.visualMedia.count : nil
        let shortName = activeShortName
        let multi = post.visualMedia.count > 1

        let paths = attached.map { Attachments.stage($0.url)?.url.path ?? $0.url.path }
        let imgNote = paths.isEmpty ? "" : (paths.count == 1 ? " (+1 image)" : " (+\(paths.count) images)")
        if !paths.isEmpty { copyingImages = true }
        if resolveNow || !showComments { replyFocus.wrappedValue = nil }
        if !isAuthorLive && canResumeAuthor {
            showBanner("Resuming \(post.authorName) & sending…")
        }

        onReply(t, nil, paths, resolveNow, media, idx1, total, stamp?.pinned == true ? stamp?.ms : nil) { res in
            copyingImages = false
            draftTimes.slides[key]?.complete(res?.ok == true)
            guard let res, res.ok else {
                showBanner(res?.error ?? "Could not confirm reply. Check the thread before retrying.")
                return
            }
            slideDrafts[key] = nil
            slideAttachments[key] = nil
            guard !resolveNow else { return }
            let action = res.resumed == true ? "Resumed & sent" : "Sent"
            let label = media != nil
                ? "\(action) on \(multi ? "\(idx1 ?? 1)/\(total ?? 1) · " : "")\(shortName)\(imgNote)"
                : "\(res.resumed == true ? "Resumed \(post.authorName) & sent" : "Reply sent")\(imgNote)"
            showBanner(label)
        }
    }

    private func replyStoryLabel(_ r: FeedReplyInfo) -> String? {
        var bits: [String] = []
        if let ms = r.mediaTimeMs { bits.append(ReelMediaController.format(Double(ms) / 1000)) }
        if let idx = r.mediaIndex {
            bits.append(r.mediaCount.map { "\(idx)/\($0)" } ?? "#\(idx)")
        }
        if let disp = r.mediaDisplayPath, !disp.isEmpty {
            bits.append((disp as NSString).lastPathComponent)
        }
        return bits.isEmpty ? nil : bits.joined(separator: " · ")
    }

    private func jumpToReplyStory(_ r: FeedReplyInfo) {
        let slides = post.visualMedia
        let index = r.mediaPath.flatMap { path in slides.firstIndex { $0.path == path || $0.displayPath == path } }
            ?? r.mediaIndex.map { $0 - 1 }
        guard let index, slides.indices.contains(index) else { return }
        let item = slides[index]
        if let ms = r.mediaTimeMs, item.kind == "audio" || item.kind == "video" {
            mediaCtrl.requestCommentSeek(mediaID: item.id, milliseconds: ms)
        }
        withAnimation(Motion.micro) { slideIndex = index }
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
            if FullscreenVideoPresenter.shared.isPresenting {
                FullscreenVideoPresenter.shared.dismiss()
                return
            }
            if mediaCtrl.loadedMediaId == item.id, mediaCtrl.player != nil {
                FullscreenVideoPresenter.shared.present(controller: mediaCtrl)
            } else {
                Task {
                    let loaded = await mediaCtrl.ensureLoaded(
                        media: item,
                        autoPlay: isActive && inbox.shown && !mediaCtrl.userPaused,
                        muted: inbox.muted,
                        loopOnEnd: post.visualMedia.count <= 1
                    )
                    guard loaded != nil, mediaCtrl.ownsPlayback, activeMedia?.id == item.id, inbox.shown else { return }
                    FullscreenVideoPresenter.shared.present(controller: mediaCtrl)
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
    @State private var image: CGImage?
    @State private var showPreview = false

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
            if image != nil {
                showPreview = true
            } else {
                Task {
                    if let url = await MediaCache.shared.resolvePlayableURL(mediaInfo) {
                        NSWorkspace.shared.open(url)
                    }
                }
            }
        } label: {
            Group {
                if let image {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .allowedDynamicRange(.constrainedHigh)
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
        .popover(isPresented: $showPreview, arrowEdge: .top) {
            if let image {
                VStack(spacing: 8) {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .allowedDynamicRange(.constrainedHigh)
                        .scaledToFit()
                        .frame(maxWidth: 360, maxHeight: 300)
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    HStack {
                        Text("\(image.width)×\(image.height)")
                            .font(.system(size: 11, weight: .medium).monospacedDigit())
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 0)
                        Button("Open in Preview") {
                            showPreview = false
                            Task {
                                if let url = await MediaCache.shared.resolvePlayableURL(mediaInfo) {
                                    NSWorkspace.shared.open(url)
                                }
                            }
                        }
                        .controlSize(.small)
                    }
                }
                .padding(10)
            }
        }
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
    let agent: AgentInfo?
    let harness: String
    let now: Int
    let pending: PendingInfo?
    let answer: (String) -> Void
    let dismiss: () -> Void
    let open: () -> Void

    @ObservedObject private var asks = Asks.shared
    @ObservedObject private var lifetime = BoatLifetime.shared
    @Environment(\.colorScheme) private var scheme
    @State private var hoveredTip: String?
    @State private var screenPrompt: ScreenPrompt?
    @State private var expanded = false
    @State private var codeHeight: CGFloat = 0
    @State private var hoveringCard = false
    @State private var heldLocally = false

    private var ask: AskDetail? {
        guard item.kind != "route", !item.options.isEmpty else { return nil }
        return asks.ask(for: item) ?? screenPrompt?.detail(for: item)
    }

    private var headerTitle: String {
        if item.kind == "route" { return "Where should this go?" }
        if let t = agent?.title, !t.isEmpty { return t }
        return item.agent
    }

    private var questionText: String {
        if item.kind == "route" { return item.body }
        if let q = ask?.question, !q.isEmpty { return q }
        if let q = questionLine(item.body), !q.isEmpty { return q }
        return "Waiting for your answer in terminal"
    }

    private var subtitleText: String {
        if item.kind == "route" { return "Pick where your request goes" }
        let m = Machines.machine(of: item.pane)
        if !m.isEmpty, lifetime.resuming.contains(m) { return "Resuming \(m)…" }
        if !m.isEmpty, lifetime.isDown(m) { return "\(m) paused · answering or opening resumes it" }
        if item.body.hasSuffix("Draft focused · answering will stash it") {
            return "Draft focused · answering will stash it"
        }
        if let agent {
            let place = agent.remote ? "\(agent.folder) on \(agent.machine)" : agent.folder
            return place.isEmpty ? item.agent : "\(item.agent) · \(place)"
        }
        return item.agent
    }

    private func choice(_ o: OptionInfo) -> AskChoice {
        ask?.choices[o.key] ?? AskChoice(label: o.label.bare)
    }

    private var kind: String { item.kind == "route" ? "discovery" : "decision" }

    var body: some View {
        ZStack {
            ReelBackdrop(kind: kind)

            VStack(spacing: 0) {
                Spacer(minLength: 56)
                VStack(alignment: .leading, spacing: 11) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Text(ask?.header ?? "Needs you")
                                .font(.system(size: 10.5, weight: .bold))
                                .foregroundStyle(Tone.blocked)
                                .padding(.horizontal, 8).padding(.vertical, 2.5)
                                .background(Tone.blocked.opacity(0.16), in: Capsule())
                            if let step = ask?.step {
                                Text("Question \(step.n) of \(step.of)")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(.secondary)
                            }
                            Circle().fill(Tone.blocked).frame(width: 6, height: 6)
                            if pending == nil, (agent?.deferAt != nil || agent?.deferPaused == true || heldLocally) {
                                deferCountdownPill
                            }
                        }

                        Text(headerTitle)
                            .font(.system(size: 15, weight: .bold))
                            .foregroundStyle(.primary)
                            .lineLimit(2)

                        Text(subtitleText)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)

                        Text(questionText)
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.primary)
                            .lineSpacing(2)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 4)

                        if ask?.code == nil, let note = ask?.note, !note.isEmpty {
                            Text(note)
                                .font(.system(size: 12.5))
                                .foregroundStyle(.secondary)
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        if let code = ask?.code, !code.isEmpty {
                            codeBlock(code, note: ask?.note)
                                .padding(.top, 2)
                        }
                    }
                    .padding(.trailing, 54)

                    if let pending {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(pending.label.bare)
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                    } else if !item.options.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(item.options) { opt in
                                let c = choice(opt)
                                let hasSubtext = (c.detail?.isEmpty == false) || c.preview
                                Button { answer(opt.key) } label: {
                                    HStack(alignment: hasSubtext ? .top : .center, spacing: 9) {
                                        Text(opt.key)
                                            .font(.system(size: 11, weight: .bold, design: .monospaced))
                                            .foregroundStyle(Tone.blocked)
                                            .frame(minWidth: 22, minHeight: 22)
                                            .padding(.horizontal, 4)
                                            .background(Tone.blocked.opacity(0.14), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(c.label)
                                                .font(.system(size: 12.5, weight: .semibold))
                                                .foregroundStyle(.primary)
                                                .multilineTextAlignment(.leading)
                                                .frame(minHeight: hasSubtext ? 22 : nil, alignment: .leading)
                                                .fixedSize(horizontal: false, vertical: true)
                                            if let detail = c.detail, !detail.isEmpty {
                                                Text(detail)
                                                    .font(.system(size: 11.5))
                                                    .foregroundStyle(.secondary)
                                                    .lineLimit(3)
                                                    .multilineTextAlignment(.leading)
                                                    .fixedSize(horizontal: false, vertical: true)
                                            }
                                            if c.preview {
                                                Label("Preview in terminal", systemImage: "rectangle.on.rectangle")
                                                    .font(.system(size: 10.5, weight: .medium))
                                                    .foregroundStyle(.secondary)
                                                    .padding(.top, 1)
                                            }
                                        }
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
                    } else if !item.pane.isEmpty {
                        Button(action: open) {
                            Label("Answer in terminal", systemImage: "terminal")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(.primary)
                                .padding(.horizontal, 12).padding(.vertical, 9)
                                .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.8))
                        }
                        .buttonStyle(Pressable())
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.bottom, 18)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)

            // Right-side action rail: Open terminal & Dismiss
            VStack {
                Spacer()
                VStack(spacing: 12) {
                    if !item.pane.isEmpty {
                        Button(action: open) {
                            VStack(spacing: 3) {
                                HarnessLogo(harness: harness, size: 21, tile: true)
                                    .frame(width: 36, height: 36)
                                    .background(.regularMaterial, in: Circle())
                                    .overlay(Circle().strokeBorder(Color.primary.opacity(0.16), lineWidth: 1.2))
                                    .overlay(alignment: .trailing) {
                                        if hoveredTip == "Open terminal (⏎)" {
                                            askTooltipPill("Open terminal (⏎)")
                                                .offset(x: -46)
                                        }
                                    }
                                Text("Open")
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                        .onHover { h in
                            withAnimation(Motion.micro) {
                                if h { hoveredTip = "Open terminal (⏎)" }
                                else if hoveredTip == "Open terminal (⏎)" { hoveredTip = nil }
                            }
                        }
                    }
                    Button(action: dismiss) {
                        VStack(spacing: 3) {
                            Image(systemName: "xmark")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 32, height: 32)
                                .background(.regularMaterial, in: Circle())
                                .overlay(Circle().strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.8))
                            Text("Clear")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                }
                .padding(.trailing, 14)
                .padding(.bottom, 22)
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .clipped()
        .onHover { hoveringCard = $0 }
        .task(id: hoveringCard) {
            guard hoveringCard, !heldLocally, agent?.deferAt != nil else { return }
            while hoveringCard && !heldLocally && !Task.isCancelled {
                await Client.local.holdGate(pane: item.pane, holdSec: 15, permanent: false)
                try? await Task.sleep(for: .seconds(8))
            }
        }
        .animation(Motion.swap, value: ask)
        .task(id: item) {
            heldLocally = false
            guard asks.ask(for: item) == nil else { return }
            let parsed = await Blocking.run { [item] in ScreenPrompt(item) }
            guard !Task.isCancelled else { return }
            screenPrompt = parsed
        }
        .task(id: item) {
            await asks.load(item, agent: agent)
        }
        .onChange(of: item.pane) { expanded = false }
    }

    @ViewBuilder
    private var deferCountdownPill: some View {
        let permanentlyHeld = heldLocally || (agent?.deferPaused == true && agent?.deferAt == nil)
        if permanentlyHeld {
            Text("Holding")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Color.primary.opacity(0.06), in: Capsule())
        } else if let deferAt = agent?.deferAt {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                let remaining = max(0, Int((Double(deferAt) / 1000.0 - ctx.date.timeIntervalSince1970).rounded(.up)))
                let mins = remaining / 60
                let secs = remaining % 60
                let stamp = String(format: "%d:%02d", mins, secs)
                let paused = agent?.deferPaused == true || hoveringCard
                HStack(spacing: 5) {
                    Text(paused ? "Paused · \(stamp)" : "Auto-defer \(stamp)")
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                    Button("Keep waiting") {
                        heldLocally = true
                        Task { await Client.local.holdGate(pane: item.pane, permanent: true) }
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(Color.accentColor)
                }
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Color.primary.opacity(0.06), in: Capsule())
            }
        }
    }

    private func codeBlock(_ code: String, note: String?) -> some View {
        let long = code.count > 160 || code.filter { $0 == "\n" }.count > 2
        let text = Text(code)
            .font(.system(size: 11, design: .monospaced))
            .foregroundStyle(.primary)
            .frame(maxWidth: .infinity, alignment: .leading)
        return VStack(alignment: .leading, spacing: 6) {
            if expanded {
                ScrollView {
                    text.textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { codeHeight = $0 }
                }
                .scrollIndicators(.automatic)
                .frame(height: min(max(codeHeight, 14), 220))
            } else {
                text.lineLimit(4).truncationMode(.tail)
            }
            if long || (note != nil && !(note ?? "").isEmpty) {
                HStack(spacing: 6) {
                    if let note, !note.isEmpty {
                        Text(note).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    if long {
                        Button(expanded ? "Less" : "Show all") {
                            withAnimation(Motion.swap) { expanded.toggle() }
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(.secondary)
                    }
                }
                .font(.system(size: 10.5, weight: .medium))
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(Color.primary.opacity(scheme == .dark ? 0.08 : 0.055), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.primary.opacity(0.09), lineWidth: 0.7))
    }

    private func askTooltipPill(_ tip: String) -> some View {
        Text(tip)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(.primary)
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(.regularMaterial, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.6))
            .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
            .allowsHitTesting(false)
            .transition(.opacity)
    }
}
