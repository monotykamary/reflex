#if DEBUG
import AVFoundation
import Observation
import PhotosUI
import ReflexShared
import SwiftUI
import UIKit

/// Helper to safely shorten media paths to a clean filename basename (never leaking raw `/Users/...` paths).
public enum FeedMediaSanitizer {
    public static func safeBasename(_ displayPath: String?, fallback path: String = "") -> String {
        let candidate = (displayPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? path.trimmingCharacters(in: .whitespacesAndNewlines)
            : (displayPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !candidate.isEmpty else { return "" }
        let normalized = candidate.replacingOccurrences(of: "\\", with: "/")
        return (normalized as NSString).lastPathComponent
    }
}

// Native iOS & iPhone Duo Instagram/TikTok Reels Feed — faithfully adapted from macOS `InboxView.swift`
// & `FeedMediaView.swift`:
//   - Full-bleed edge-to-edge vertical snapping Reels via `ReflexShared.ReelPager`
//   - Cinema bottom gradient scrim strictly over photo/video frames; native Light/Dark Meniscus glass
//     & ambient `ReelBackdrop` for text/decision/audio reels
//   - Instagram Stories segmented top progress bar across multi-slide media carousels (left/right edge
//     tap to step slides, segment tap to jump, blue note indicator for slides with comments)
//   - Right-side overlaid vertical Instagram/TikTok action rail (Comments, Open Terminal, Clean View
//     HUD toggle, Mute/Sound, Resolve/Done) with zero boxed container
//   - Expandable 2-line `FeedMarkdown` cinema caption, inline decision option pills, sleek translucent
//     inline reply capsule with `CommentTime` timestamp anchoring, and 2pt bottom-edge hairline scrubber
//   - Native Instagram-style Comments `.sheet` (content-sized and large detents) on Cover 5.4" & iPhone 18 Pro;
//     centered 9:16 cinema canvas + optional side-by-side live Comments drawer on Unfolded 7.6" Duo.

// MARK: - Shared Layout & Header Handoff

private enum MobileReelLayout {
    static let inset: CGFloat = 16
    static let barHeight: CGFloat = 2.5
    static let barTapPadding: CGFloat = 6
    static let rightRailInset: CGFloat = 62
    static let imageStorySeconds: Double = 5.5
}

private struct MobileHeaderPlayer: Equatable {
    let postID: String
    let controller: MobileReelMediaController
    let imageStory: Bool

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.postID == rhs.postID && lhs.controller === rhs.controller && lhs.imageStory == rhs.imageStory
    }
}

private struct MobileHeaderPlayerKey: PreferenceKey {
    static let defaultValue: MobileHeaderPlayer? = nil
    static func reduce(value: inout MobileHeaderPlayer?, nextValue: () -> MobileHeaderPlayer?) {
        if let next = nextValue() { value = next }
    }
}

private struct CommentJumpRequest: Equatable {
    let id = UUID()
    let postID: String
    let slideIndex: Int
    let timeMs: Int?
}

// MARK: - FeedReelsScreen

// Keep the current reel, carousel selection and unsent text across tab and terminal visits.
@MainActor @Observable
final class FeedSession {
    var currentID: String?
    var slideDrafts: [String: String] = [:]
    var slideIndices: [String: Int] = [:]
    fileprivate let draftTimes = MobileDraftTimes()
}

public struct FeedReelsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    public var onOpenAgentPane: (String) -> Void

    @Environment(\.colorScheme) private var scheme
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduce

    @Environment(\.scenePhase) private var scenePhase
    @Bindable private var session: FeedSession
    @State private var muted: Bool = true
    @State private var hudHidden: Bool = false
    @State private var commentsExpanded = false
    @State private var commentsOpenPostId: String? = nil
    @State private var headerPlayer: MobileHeaderPlayer? = nil
    @State private var commentJump: CommentJumpRequest? = nil
    @FocusState private var inlineReplyFocusedPostId: String?

    private let returnTab: MobileTab

    public init(store: ReflexMobileStore, returnTab: MobileTab = .agents, onOpenAgentPane: @escaping (String) -> Void) {
        self.session = store.feedSession
        self.returnTab = returnTab
        self.store = store
        self.onOpenAgentPane = onOpenAgentPane
    }

    @State private var posts: [FeedPostInfo] = []
    @State private var arrivals = ReelArrivals()
    @State private var overflow = Set<String>()
    @State private var showPrompts = false
    @State private var openingAuthor = false
    @State private var resumeFailed = false

    private func openAuthor(_ post: FeedPostInfo) {
        MeniscusHaptics.shared.keyTap()
        if let agent = store.liveAuthor(of: post) {
            onOpenAgentPane(agent.pane)
            return
        }
        guard !openingAuthor else { return }
        openingAuthor = true
        Task {
            defer { openingAuthor = false }
            let pane = await store.resumeAuthor(of: post)
            guard store.selectedTab == .feed, session.currentID == post.id else { return }
            if let pane { onOpenAgentPane(pane) } else { resumeFailed = true }
        }
    }

    private func refreshPosts() {
        let previous = posts.map(\.id)
        let snapshot = store.feed
        let fresh = snapshot.posts.filter { $0.priority == true && !overflow.contains($0.id) }
        let history = snapshot.posts.filter { $0.priority != true || overflow.contains($0.id) }
        let next = stableReels(fresh, history: history, order: previous)
        arrivals.refresh(previous: previous, current: next.map(\.id), active: session.currentID,
                         unseen: Set(fresh.map(\.id)), overflow: overflow)
        overflow = Set(snapshot.overflow ?? [])
        posts = next
        if !next.contains(where: { $0.id == session.currentID }) {
            let index = session.currentID.flatMap { previous.firstIndex(of: $0) } ?? 0
            session.currentID = next.isEmpty ? nil : next[min(index, next.count - 1)].id
        }
    }

    private var promptSheet: some View {
        ScrollView {
            LazyVStack(spacing: 12) {
                ForEach(store.livePrompts) { item in
                    let agent = store.state.agents.first { $0.pane == item.pane }
                    PeekQuestionCard(item: item, harnessKind: agent?.kind ?? item.agent,
                        undoMs: store.state.undo,
                        onOpen: agent.map { target in
                            { showPrompts = false; onOpenAgentPane(target.pane) }
                        },
                        onAnswer: { store.answer(item: item, key: $0) },
                        onDismiss: { store.dismiss(item: item.id) })
                }
            }.padding()
        }
        .safeAreaInset(edge: .top) {
            HStack {
                Text("Needs you").font(.headline)
                Spacer()
                Button("Done") { showPrompts = false }
                    .accessibilityLabel("Back to feed")
            }
            .padding()
            .background(.regularMaterial)
        }
        .presentationDragIndicator(.visible)
    }

    private var currentIndex: Int {
        guard let currentID = session.currentID, let idx = posts.firstIndex(where: { $0.id == currentID }) else { return 0 }
        return idx
    }

    private var activePost: FeedPostInfo? {
        if let currentID = session.currentID, let found = posts.first(where: { $0.id == currentID }) { return found }
        return posts.first
    }

    private var activePostHasStoryBar: Bool {
        (activePost?.visualMedia.count ?? 0) > 1
    }

    private var activeSlideIsCinema: Bool {
        guard let post = activePost, !post.visualMedia.isEmpty else { return false }
        let idx = session.slideIndices[post.id] ?? 0
        let media = post.visualMedia[max(0, min(idx, post.visualMedia.count - 1))]
        return media.kind == "image" || media.kind == "video"
    }

    private var nowMs: Int {
        store.state.now > 0 ? store.state.now : Int(Date().timeIntervalSince1970 * 1000)
    }

    private var commentsPost: FeedPostInfo? {
        guard let id = commentsOpenPostId else { return nil }
        return posts.first { $0.id == id }
    }

    public var body: some View {
        GeometryReader { outer in
            let safeTop = outer.safeAreaInsets.top
            let safeBottom = outer.safeAreaInsets.bottom
            let isWideDuo = horizontalSizeClass == .regular && outer.size.height >= 500 && outer.size.width >= 760
            let showSideComments = isWideDuo && outer.size.width >= 500 && commentsPost != nil

            let fullW = max(1, outer.size.width)
            let fullH = max(460, (outer.size.height + safeTop + safeBottom).rounded())

            // On Unfolded 7.6" Duo / iPad, keep the reel in a sleek 9:16 cinema canvas instead of
            // stretching into an awkward 4:3 letterbox, and dock Comments side-by-side (~62% / ~38%).
            let duoAvailableW = max(1, outer.size.width - 28)
            let duoStageH = max(480, (outer.size.height - 20).rounded())
            let duoReelW: CGFloat = {
                if showSideComments {
                    let fraction: CGFloat = duoAvailableW >= 660 ? 0.62 : 0.56
                    return min(460, max(260, ((duoAvailableW - 14) * fraction).rounded()))
                }
                return min(duoAvailableW, max(320, min(460, (duoStageH * 0.58).rounded())))
            }()

            let stageW = isWideDuo ? duoReelW : fullW
            let stageH = isWideDuo ? duoStageH : fullH
            let topInset: CGFloat = isWideDuo ? 0 : safeTop
            let bottomClearance: CGFloat = isWideDuo ? 0 : safeBottom

            ZStack {
                if isWideDuo {
                    duoAmbientBackdrop
                } else {
                    (activeSlideIsCinema ? Color(red: 0.025, green: 0.025, blue: 0.038) : MeniscusPalette.canvasBg(scheme))
                        .ignoresSafeArea()
                }

                if isWideDuo {
                    HStack(alignment: .center, spacing: 14) {
                        reelStageContainer(
                            width: stageW,
                            height: stageH,
                            topInset: topInset,
                            bottomClearance: bottomClearance,
                            cornerRadius: 24,
                            disableScrollInsets: false
                        )

                        if showSideComments, let post = commentsPost {
                            duoSideCommentsDrawer(post: post)
                                .frame(maxWidth: .infinity)
                                .frame(height: stageH)
                                .transition(.move(edge: .trailing).combined(with: .opacity))
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .animation(Motion.pick(Motion.spring, reduce: reduce), value: showSideComments)
                } else {
                    reelStageContainer(
                        width: stageW,
                        height: stageH,
                        topInset: topInset,
                        bottomClearance: bottomClearance,
                        cornerRadius: 0,
                        disableScrollInsets: true
                    )
                    .ignoresSafeArea()
                }
            }
            .onPreferenceChange(MobileHeaderPlayerKey.self) { headerPlayer = $0 }
            .onChange(of: store.feed, initial: true) { _, _ in refreshPosts() }
            .sheet(isPresented: $showPrompts) { promptSheet }
            .alert("Couldn’t resume session", isPresented: $resumeFailed) { Button("OK") {} }
            .onChange(of: store.livePrompts.isEmpty) { _, empty in
                if empty { showPrompts = false }
            }
            .onChange(of: session.currentID) { _, id in
                arrivals.visit(id, first: posts.first?.id)
                if commentsOpenPostId != nil {
                    withAnimation(Motion.micro) { commentsOpenPostId = nil }
                }
                inlineReplyFocusedPostId = nil
            }
            .onReceive(NotificationCenter.default.publisher(for: Notification.Name("reflex.e2e.feedSlide"))) { note in
                if let idx = note.userInfo?["index"] as? Int, let pid = session.currentID ?? posts.first?.id {
                    withAnimation(Motion.micro) { session.slideIndices[pid] = idx }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: Notification.Name("reflex.e2e.feedPost"))) { note in
                if let idx = note.userInfo?["index"] as? Int, posts.indices.contains(idx) {
                    withAnimation(Motion.micro) { session.currentID = posts[idx].id }
                }
            }
            .accessibilityHidden(!showSideComments && commentsPost != nil)
            .onChange(of: commentsOpenPostId) { _, _ in commentsExpanded = false }

            // The reel extends beneath both safe areas. Anchor the drawer to
            // the reader's usable bounds so its composer stays above the keyboard.
            if !showSideComments, let post = commentsPost {
                let fraction: CGFloat = post.visualMedia.isEmpty ? 0.74 : 0.63
                let normalHeight = (outer.size.height + safeTop + safeBottom) * fraction - safeBottom
                ZStack(alignment: .bottom) {
                    Color.black.opacity(post.visualMedia.isEmpty ? 0.12 : 0.001)
                        .contentShape(Rectangle())
                        .ignoresSafeArea()
                        .onTapGesture { dismissComments() }
                        .accessibilityHidden(true)
                    MobileInstagramCommentsSheet(
                        store: store,
                        post: post,
                        nowMs: nowMs,
                        activeSlideIndex: session.slideIndices[post.id] ?? 0,
                        draft: draftBinding(for: post),
                        draftTimes: session.draftTimes,
                        activeSlideKey: slideKey(for: post),
                        onJumpToReply: { rep in
                            commentsOpenPostId = nil
                            requestJump(for: post, reply: rep)
                        },
                        onSend: { text, images in
                            submitReply(post: post, text: text, choiceKey: nil, resolve: false, attachActiveMedia: true, images: images)
                        },
                        onClose: dismissComments,
                        expanded: $commentsExpanded
                    )
                    .frame(height: commentsExpanded ? outer.size.height : min(outer.size.height, max(240, normalHeight)))
                    .background {
                        UnevenRoundedRectangle(topLeadingRadius: 22, topTrailingRadius: 22)
                            .fill(scheme == .dark ? Color(red: 0.082, green: 0.082, blue: 0.094) : Color.white)
                            .ignoresSafeArea(edges: .bottom)
                            .shadow(color: .black.opacity(0.28), radius: 20, y: -10)
                    }
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape, dismissComments)
                    .transition(reduce ? .opacity : .move(edge: .bottom))
                }
                .frame(width: outer.size.width, height: outer.size.height, alignment: .bottom)
            }
        }
    }

    private func dismissComments() {
        withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
            commentsOpenPostId = nil
        }
    }

    // MARK: - Main Vertical Paging Reels Stage

    private func reelStageContainer(
        width: CGFloat,
        height: CGFloat,
        topInset: CGFloat,
        bottomClearance: CGFloat,
        cornerRadius: CGFloat,
        disableScrollInsets: Bool
    ) -> some View {
        ZStack(alignment: .top) {
            if posts.isEmpty {
                emptyStage(width: width, height: height)
            } else {
                ScrollViewReader { proxy in
                    ReelPager(
                        items: posts,
                        width: width,
                        height: height,
                        position: $session.currentID,
                        shown: true,
                        proxy: proxy
                    ) { post, nearby in
                        let resolvedActiveID = session.currentID ?? posts.first?.id ?? ""
                        let isActive = post.id == resolvedActiveID && scenePhase == .active
                        let slideBinding = Binding<Int>(
                            get: { session.slideIndices[post.id] ?? 0 },
                            set: { session.slideIndices[post.id] = $0 }
                        )
                        MobileFeedReelCard(
                            post: post,
                            store: store,
                            nowMs: nowMs,
                            nearby: nearby,
                            isActive: isActive,
                            topInset: topInset,
                            previewHeight: commentsOpenPostId == post.id && disableScrollInsets ? height * 0.37 : nil,
                            bottomClearance: bottomClearance,
                            disableScrollInsets: disableScrollInsets,
                            muted: $muted,
                            hudHidden: $hudHidden,
                            commentsOpenPostId: $commentsOpenPostId,
                            slideIndex: slideBinding,
                            slideDrafts: $session.slideDrafts,
                            draftTimes: session.draftTimes,
                            replyFocus: $inlineReplyFocusedPostId,
                            commentJump: $commentJump,
                            onOpenAuthor: { openAuthor(post) },
                            onReply: { text, choiceKey, resolve, attachMedia, images in
                                submitReply(
                                    post: post,
                                    text: text,
                                    choiceKey: choiceKey,
                                    resolve: resolve,
                                    attachActiveMedia: attachMedia,
                                    images: images
                                )
                            }
                        )
                        .frame(width: width, height: height)
                    }
                }
            }

            // Floating Minimal Top Chrome (sits below top safe area + Stories progress bar)
            floatingTopChrome(topInset: topInset)
                .opacity(disableScrollInsets && commentsPost != nil ? 0 : 1)
        }
        .frame(width: width, height: height)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .overlay {
            if cornerRadius > 0 {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(
                        scheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.09),
                        lineWidth: 0.75
                    )
                    .allowsHitTesting(false)
            }
        }
        .shadow(color: cornerRadius > 0 ? Color.black.opacity(scheme == .dark ? 0.42 : 0.12) : .clear, radius: 20, y: 8)
    }

    // MARK: - Floating Minimal Top Chrome

    private func floatingTopChrome(topInset: CGFloat) -> some View {
        let onDark = activeSlideIsCinema
        let storyOffset: CGFloat = activePostHasStoryBar ? 20 : 8
        return HStack(spacing: 8) {
            if !hudHidden {
                Button {
                    store.selectedTab = returnTab
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(onDark ? Color.white : Color.primary)
                        .frame(width: 36, height: 36)
                        .background(.regularMaterial, in: Circle())
                }
                .accessibilityLabel("Back from feed")
            }

            if !hudHidden && (!store.livePrompts.isEmpty || !arrivals.posts.isEmpty) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        if !store.livePrompts.isEmpty {
                            ReelNotice("Needs you · \(store.livePrompts.count)") { showPrompts = true }
                        }
                        if !arrivals.posts.isEmpty {
                            let count = arrivals.posts.count
                            ReelNotice(count == 1 ? "↑ New post" : "↑ \(count) new posts") {
                                session.currentID = posts.first?.id
                            }
                        }
                    }
                }
                .frame(height: 36)
            } else {
                Spacer(minLength: 6)
            }

            if !hudHidden {
                if let player = headerPlayer, player.postID == (session.currentID ?? posts.first?.id) {
                    MobilePlaybackHeaderButton(
                        controller: player.controller,
                        muted: $muted,
                        imageStory: player.imageStory,
                        onDark: onDark
                    )
                    .transition(.scale.combined(with: .opacity))
                }

                if posts.count > 1 {
                    ReelNavigation(
                        index: currentIndex,
                        count: posts.count,
                        scrollToTop: {
                            MeniscusHaptics.shared.keyTap()
                            withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
                                session.currentID = posts.first?.id
                            }
                        },
                        step: { delta in
                            let target = max(0, min(posts.count - 1, currentIndex + delta))
                            guard posts.indices.contains(target) else { return }
                            MeniscusHaptics.shared.keyTap()
                            withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
                                session.currentID = posts[target].id
                            }
                        }
                    )
                    .transition(.opacity)
                }

                // Hide HUD button right alongside counter & pause (matches Web/Mac Reels top bar)
                Button {
                    MeniscusHaptics.shared.keyTap()
                    inlineReplyFocusedPostId = nil
                    withAnimation(Motion.micro) { hudHidden = true }
                } label: {
                    Image(systemName: "eye.slash")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(onDark ? Color.white : Color.primary)
                        .frame(width: 30, height: 30)
                        .background {
                            if onDark {
                                Circle().fill(Color.black.opacity(0.42))
                            } else {
                                Circle().fill(ReelHeaderStyle.background)
                            }
                        }
                        .overlay(
                            Circle().strokeBorder(
                                onDark ? Color.white.opacity(0.20) : Color.primary.opacity(0.12),
                                lineWidth: 0.65
                            )
                        )
                        .shadow(color: .black.opacity(onDark ? 0.28 : 0.10), radius: 8, y: 2)
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Hide HUD")
                .transition(.opacity)
            } else {
                // Discreet corner restore button while in Clean Viewing mode
                Button {
                    MeniscusHaptics.shared.keyTap()
                    withAnimation(Motion.micro) { hudHidden = false }
                } label: {
                    Image(systemName: "eye")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 32, height: 32)
                        .background(Color.black.opacity(0.50), in: Circle())
                        .overlay(Circle().strokeBorder(Color.white.opacity(0.26), lineWidth: 0.7))
                        .shadow(color: .black.opacity(0.32), radius: 8, y: 2)
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Show HUD")
                .transition(.opacity)
            }
        }
        .padding(.horizontal, MobileReelLayout.inset)
        .padding(.top, topInset + storyOffset)
        .animation(Motion.micro, value: hudHidden)
        .animation(Motion.swap, value: activePostHasStoryBar)
        .animation(Motion.swap, value: headerPlayer != nil)
    }

    // MARK: - Unfolded 7.6" Duo Side-by-Side Comments Drawer & Ambient Backdrop

    private var duoAmbientBackdrop: some View {
        ZStack {
            MeniscusPalette.canvasBg(scheme).ignoresSafeArea()
            RadialGradient(
                colors: [Tone.working.opacity(scheme == .dark ? 0.14 : 0.06), .clear],
                center: UnitPoint(x: 0.22, y: 0.20),
                startRadius: 20,
                endRadius: 360
            )
            .ignoresSafeArea()
        }
    }

    private func duoSideCommentsDrawer(post: FeedPostInfo) -> some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
        return MobileInstagramCommentsSheet(
            store: store,
            post: post,
            nowMs: nowMs,
            activeSlideIndex: session.slideIndices[post.id] ?? 0,
            draft: draftBinding(for: post),
            draftTimes: session.draftTimes,
            activeSlideKey: slideKey(for: post),
            onJumpToReply: { rep in
                requestJump(for: post, reply: rep)
            },
            onSend: { text, images in
                submitReply(post: post, text: text, choiceKey: nil, resolve: false, attachActiveMedia: true, images: images)
            },
            onClose: {
                withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
                    commentsOpenPostId = nil
                }
            }
        )
        .background {
            shape.fill(.regularMaterial)
                .overlay(
                    shape.fill(
                        scheme == .dark
                            ? Color(red: 0.08, green: 0.085, blue: 0.105).opacity(0.76)
                            : Color.white.opacity(0.74)
                    )
                )
        }
        .clipShape(shape)
        .overlay(
            shape.strokeBorder(
                scheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.09),
                lineWidth: 0.75
            )
        )
        .shadow(color: Color.black.opacity(scheme == .dark ? 0.34 : 0.10), radius: 18, y: 6)
    }

    private func emptyStage(width: CGFloat, height: CGFloat) -> some View {
        ZStack {
            MobileReelBackdrop(kind: "update")
            VStack(spacing: 10) {
                Image(systemName: "play.rectangle.on.rectangle")
                    .font(.system(size: 32, weight: .light))
                    .foregroundStyle(.secondary)
                Text("No posts yet")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.primary)
                Text("Agent updates, recordings, and decisions will appear here.")
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 36)
            }
        }
        .frame(width: width, height: height)
    }

    // MARK: - Helpers (Drafts, Replies & Slide Jumps)

    private func activeMedia(for post: FeedPostInfo) -> FeedMediaInfo? {
        guard !post.visualMedia.isEmpty else { return nil }
        let idx = session.slideIndices[post.id] ?? 0
        return post.visualMedia[max(0, min(idx, post.visualMedia.count - 1))]
    }

    private func slideKey(for post: FeedPostInfo) -> String {
        "\(post.id)::\(activeMedia(for: post)?.id ?? "__post__")"
    }

    private func draftBinding(for post: FeedPostInfo) -> Binding<String> {
        let key = slideKey(for: post)
        return Binding(
            get: { session.slideDrafts[key] ?? "" },
            set: { session.slideDrafts[key] = $0 }
        )
    }

    private func requestJump(for post: FeedPostInfo, reply: FeedReplyInfo) {
        let slides = post.visualMedia
        let idx = reply.mediaPath.flatMap { path in
            slides.firstIndex { $0.path == path || $0.displayPath == path }
        } ?? reply.mediaIndex.map { $0 - 1 }
        guard let idx, slides.indices.contains(idx) else { return }
        MeniscusHaptics.shared.keyTap()
        session.slideIndices[post.id] = idx
        commentJump = CommentJumpRequest(postID: post.id, slideIndex: idx, timeMs: reply.mediaTimeMs)
    }

    private func submitReply(
        post: FeedPostInfo,
        text: String,
        choiceKey: String?,
        resolve: Bool,
        attachActiveMedia: Bool,
        images: [String] = []
    ) {
        let key = slideKey(for: post)
        let media = attachActiveMedia ? activeMedia(for: post) : nil
        let mediaIdx = media != nil ? ((session.slideIndices[post.id] ?? 0) + 1) : nil
        let mediaTotal = media != nil ? post.visualMedia.count : nil
        let pinnedTime = session.draftTimes.slides[key]
        let timeMs = (attachActiveMedia && pinnedTime?.pinned == true) ? pinnedTime?.ms : nil

        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || choiceKey != nil || resolve || !images.isEmpty else { return }

        // Clear draft & release CommentTime anchor on submit
        session.slideDrafts[key] = nil
        session.draftTimes.slides[key]?.complete(true)

        // When no media slide/timestamp/image metadata is attached, delegate directly to store.replyToFeed.
        guard media != nil || timeMs != nil || !images.isEmpty else {
            store.replyToFeed(post: post, body: trimmed, choiceKey: choiceKey, resolve: resolve)
            return
        }

        MeniscusHaptics.shared.dictationCommit()
        let optimistic = FeedReplyInfo(
            id: "local-\(UUID().uuidString.prefix(8))",
            at: Int(Date().timeIntervalSince1970 * 1000),
            author: "user",
            authorLabel: "You",
            body: trimmed,
            choiceKey: choiceKey,
            images: images.isEmpty ? nil : images,
            mediaPath: media?.path,
            mediaDisplayPath: media?.displayPath,
            mediaIndex: mediaIdx,
            mediaCount: mediaTotal,
            mediaTimeMs: timeMs,
            via: "ios"
        )
        if let idx = store.feed.posts.firstIndex(where: { $0.id == post.id }) {
            store.feed.posts[idx].replies.append(optimistic)
            store.feed.posts[idx].updatedAt = optimistic.at
            if resolve || choiceKey != nil {
                store.feed.posts[idx].status = "resolved"
                store.feed.posts[idx].needsAnswer = false
            }
        }
        guard !store.isDemoMode, let baseURL = URL(string: store.serverURLString), !store.serverURLString.isEmpty else {
            return
        }
        let client = ReflexAPIClient(base: baseURL, token: store.serverToken)
        Task {
            if let res = await client.feedReply(
                id: post.id,
                body: trimmed,
                choiceKey: choiceKey,
                images: images,
                resolve: resolve,
                mediaPath: media?.path,
                mediaDisplayPath: media?.displayPath,
                mediaTimeMs: timeMs,
                mediaIndex: mediaIdx,
                mediaCount: mediaTotal
            ) {
                store.feed.confirm(res, for: post.id)
            }
            await store.refreshAll()
        }
    }
}

// MARK: - Playback Header Button (Isolated Observation)

private struct MobilePlaybackHeaderButton: View {
    @ObservedObject var controller: MobileReelMediaController
    @Binding var muted: Bool
    let imageStory: Bool
    let onDark: Bool

    var body: some View {
        let playing = imageStory ? !controller.userPaused : controller.isPlaying
        Button {
            MeniscusHaptics.shared.keyTap()
            controller.togglePlay(imageStory: imageStory, muted: $muted)
        } label: {
            Image(systemName: playing ? "pause.fill" : "play.fill")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(onDark ? Color.white : Color.primary)
                .frame(width: 30, height: 30)
                .background {
                    if onDark {
                        Circle().fill(Color.black.opacity(0.42))
                    } else {
                        Circle().fill(ReelHeaderStyle.background)
                    }
                }
                .overlay(
                    Circle().strokeBorder(
                        onDark ? Color.white.opacity(0.20) : Color.primary.opacity(0.12),
                        lineWidth: 0.65
                    )
                )
                .shadow(color: .black.opacity(onDark ? 0.28 : 0.10), radius: 8, y: 2)
        }
        .buttonStyle(Pressable())
        .accessibilityLabel(playing ? "Pause" : "Play")
    }
}

// MARK: - Observable Draft Timestamp Holder (keeps scrub ticks off the whole card)

@MainActor @Observable
fileprivate final class MobileDraftTimes {
    var slides: [String: CommentTime] = [:]
}

private struct MobileDraftStamp: View {
    let times: MobileDraftTimes
    let key: String
    let onDark: Bool

    var body: some View {
        if let time = times.slides[key], time.pinned {
            HStack(spacing: 3) {
                Image(systemName: "clock.fill")
                    .font(.system(size: 8.5))
                Text(MobileReelMediaController.format(Double(time.ms) / 1000))
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    .monospacedDigit()
            }
            .foregroundStyle(onDark ? Color.white : Tone.working)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(
                (onDark ? Tone.working.opacity(0.45) : Tone.working.opacity(0.14)),
                in: Capsule()
            )
            .fixedSize()
        }
    }
}

// MARK: - Single Full-Bleed Instagram Reels Card

private struct MobileFeedReelCard: View {
    let post: FeedPostInfo
    @ObservedObject var store: ReflexMobileStore
    let nowMs: Int
    let nearby: Bool
    let isActive: Bool
    let topInset: CGFloat
    let previewHeight: CGFloat?
    let bottomClearance: CGFloat
    let disableScrollInsets: Bool

    @Binding var muted: Bool
    @Binding var hudHidden: Bool
    @Binding var commentsOpenPostId: String?
    @Binding var slideIndex: Int
    @Binding var slideDrafts: [String: String]
    let draftTimes: MobileDraftTimes
    var replyFocus: FocusState<String?>.Binding
    @Binding var commentJump: CommentJumpRequest?

    let onOpenAuthor: () -> Void
    let onReply: (String, String?, Bool, Bool, [String]) -> Void

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce
    @StateObject private var mediaCtrl = MobileReelMediaController()
    @State private var expandedCaption = false
    @State private var sentBanner: String? = nil
    @State private var sentBannerTask: Task<Void, Never>? = nil
    @State private var pickedReplyPhoto: PhotosPickerItem? = nil
    @State private var attachedReplyImage: ReplyPhoto?
    @State private var photoFailed = false

    private var hasMedia: Bool { !post.visualMedia.isEmpty }

    private var activeMedia: FeedMediaInfo? {
        guard !post.visualMedia.isEmpty else { return nil }
        return post.visualMedia[max(0, min(slideIndex, post.visualMedia.count - 1))]
    }

    private var activeSlideKey: String {
        "\(post.id)::\(activeMedia?.id ?? "__post__")"
    }

    private var isCinema: Bool {
        activeMedia?.kind == "image" || activeMedia?.kind == "video"
    }

    private var activeIsPlayable: Bool {
        activeMedia?.kind == "video" || activeMedia?.kind == "audio"
    }

    private var activeIsImageStory: Bool {
        activeMedia?.kind == "image" && post.visualMedia.count > 1
    }

    private var showComments: Bool {
        commentsOpenPostId == post.id
    }

    private var isReplyFocused: Bool {
        replyFocus.wrappedValue == post.id
    }

    private var currentDraft: String {
        slideDrafts[activeSlideKey] ?? ""
    }

    private var draftBinding: Binding<String> {
        Binding(
            get: { slideDrafts[activeSlideKey] ?? "" },
            set: { slideDrafts[activeSlideKey] = $0 }
        )
    }

    private var repliedSlides: Set<Int> {
        guard !post.visualMedia.isEmpty else { return [] }
        var set = Set<Int>()
        for r in post.replies {
            if let idx = r.mediaIndex, idx >= 1, idx <= post.visualMedia.count {
                set.insert(idx - 1)
            } else if let mp = r.mediaPath,
                      let i = post.visualMedia.firstIndex(where: { $0.path == mp || $0.displayPath == mp }) {
                set.insert(i)
            } else if let md = r.mediaDisplayPath,
                      let i = post.visualMedia.firstIndex(where: { $0.displayPath == md }) {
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

    private var kindLabel: String {
        switch post.kind {
        case "decision": return "Decision"
        case "review": return "Review"
        case "blocker": return "Blocker"
        case "discovery": return "Discovery"
        case "question": return "Question"
        case "ready": return "Ready"
        default: return "Update"
        }
    }

    private var kindColor: Color {
        if isCinema {
            switch post.kind {
            case "decision", "question": return Color(red: 1.0, green: 0.79, blue: 0.34)
            case "review": return Color(red: 0.80, green: 0.74, blue: 1.0)
            case "blocker": return Color(red: 1.0, green: 0.56, blue: 0.58)
            case "discovery", "ready": return Color(red: 0.49, green: 0.91, blue: 0.70)
            default: return Color.white.opacity(0.92)
            }
        }
        switch post.kind {
        case "decision", "question": return Tone.blocked
        case "review": return Tone.route
        case "blocker": return Color.red
        case "discovery", "ready": return Tone.done
        default: return Color.secondary
        }
    }

    private var composerPlaceholder: String {
        if let item = activeMedia {
            let name = (item.displayPath as NSString).lastPathComponent
            if post.visualMedia.count > 1 {
                return "Reply on \(slideIndex + 1)/\(post.visualMedia.count) · \(name)…"
            }
            return "Reply to \(post.authorName)…"
        }
        return "Reply to \(post.authorName)…"
    }

    var body: some View {
        if nearby {
            stage
                .transition(.identity)
                .background {
                    if disableScrollInsets {
                        PagingScrollInsetDisabler()
                    }
                }
        }
    }

    private var stage: some View {
        ZStack {
            // Layer 1: Full-Bleed Media Stage (or Adaptive Light/Dark Meniscus Backdrop)
            if hasMedia {
                MobileFeedMediaStage(
                    media: post.visualMedia,
                    store: store,
                    slideIndex: $slideIndex,
                    isActive: isActive,
                    paused: isReplyFocused || expandedCaption || showComments,
                    dimmed: expandedCaption && !isCinema,
                    muted: muted,
                    topInset: topInset,
                    hudHidden: hudHidden || previewHeight != nil,
                    preview: previewHeight != nil,
                    repliedSlides: repliedSlides,
                    controller: mediaCtrl,
                    onTapCenter: {
                        if hudHidden {
                            withAnimation(Motion.micro) { hudHidden = false }
                        } else if isReplyFocused {
                            replyFocus.wrappedValue = nil
                        } else if activeIsPlayable || activeIsImageStory {
                            MeniscusHaptics.shared.keyTap()
                            mediaCtrl.togglePlay(imageStory: activeIsImageStory, muted: $muted)
                        }
                    },
                    onStepSlide: { delta in
                        guard post.visualMedia.count > 1 else { return }
                        let count = post.visualMedia.count
                        let next = (slideIndex + delta + count) % count
                        MeniscusHaptics.shared.keyTap()
                        mediaCtrl.clock.imageProgress = 0
                        withAnimation(Motion.micro) { slideIndex = next }
                    }
                )
                .frame(height: previewHeight)
                .frame(maxHeight: .infinity, alignment: .top)
                .animation(Motion.pick(Motion.spring, reduce: reduce), value: previewHeight)
            } else {
                ZStack {
                    MeniscusPalette.canvasBg(scheme)
                    MobileReelBackdrop(kind: post.kind)
                }
                .contentShape(Rectangle())
                .onTapGesture {
                    if hudHidden {
                        withAnimation(Motion.micro) { hudHidden = false }
                    } else if isReplyFocused {
                        replyFocus.wrappedValue = nil
                    }
                }
            }

            // Layer 2: Bottom Cinema Gradient Scrim + Author / Caption / Options / Action Rail / Inline Composer
            VStack(spacing: 0) {
                Spacer(minLength: hasMedia ? (topInset + 74) : (topInset + 56))
                bottomOverlay
            }
            .opacity(hudHidden || previewHeight != nil ? 0 : 1)
            .allowsHitTesting(!hudHidden && previewHeight == nil)

            // Layer 3: Bottom-Edge Hairline Playback Scrubber (2pt -> 5pt on drag)
            if activeIsPlayable && !hudHidden && previewHeight == nil {
                VStack(spacing: 0) {
                    Spacer()
                    MobileReelScrubBar(controller: mediaCtrl, onDark: isCinema) { milliseconds in
                        let key = activeSlideKey
                        guard draftTimes.slides[key]?.pinned == true else { return }
                        mediaCtrl.scrubComment(&draftTimes.slides[key, default: CommentTime()], to: milliseconds)
                    }
                    .padding(.horizontal, MobileReelLayout.inset)
                    .padding(.bottom, max(2, bottomClearance))
                }
            }
        }
        .clipped()
        .animation(Motion.micro, value: hudHidden)
        .preference(
            key: MobileHeaderPlayerKey.self,
            value: isActive && (activeIsPlayable || activeIsImageStory)
                ? MobileHeaderPlayer(postID: post.id, controller: mediaCtrl, imageStory: activeIsImageStory)
                : nil
        )
        .onChange(of: isReplyFocused && isActive ? activeSlideKey : nil) { oldKey, newKey in
            if let oldKey {
                let keep = !(slideDrafts[oldKey] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                draftTimes.slides[oldKey]?.blur(keep)
            }
            if newKey != nil {
                beginCommentAnchor()
            }
        }
        .onChange(of: commentJump) { _, req in
            guard let req, req.postID == post.id else { return }
            if post.visualMedia.indices.contains(req.slideIndex) {
                withAnimation(Motion.micro) { slideIndex = req.slideIndex }
                let item = post.visualMedia[req.slideIndex]
                if let ms = req.timeMs, item.kind == "video" || item.kind == "audio" {
                    mediaCtrl.requestCommentSeek(mediaID: item.id, milliseconds: ms)
                }
            }
            commentJump = nil
        }
        .onDisappear {
            sentBannerTask?.cancel()
        }
    }

    // MARK: - Bottom Cinema Scrim & Content Overlay

    private var bottomOverlay: some View {
        let copy = FeedMarkdown.reelCopy(title: post.title, body: post.body, source: post.source)
        let composerBottomPad: CGFloat = bottomClearance + (activeIsPlayable ? 20 : 12)

        return VStack(alignment: .leading, spacing: 10) {
            ReelPostContent {
                VStack(alignment: .leading, spacing: 9) {
                    authorAndCaptionBlock(displayTitle: copy.title, bodyText: copy.body)
                        .contextMenu {
                            if post.status != "resolved" {
                                Button("Resolve", systemImage: "checkmark.circle") {
                                    onReply("Resolved", nil, true, false, [])
                                    showSentBanner("Marked resolved")
                                }
                            }
                        }
                    inlineDecisionOptions
                }
            }
            .padding(.trailing, MobileReelLayout.rightRailInset)

            if let banner = sentBanner {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(Tone.done)
                    Text(banner)
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(isCinema ? Color.white : Color.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 5)
                .background(
                    isCinema ? Color.black.opacity(0.72) : Color.primary.opacity(0.08),
                    in: Capsule()
                )
                .overlay(
                    Capsule().strokeBorder(
                        isCinema ? Color.white.opacity(0.22) : Color.primary.opacity(0.12),
                        lineWidth: 0.6
                    )
                )
                .padding(.trailing, MobileReelLayout.rightRailInset)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }

            inlineReplyCapsule
                .overlay(alignment: .topTrailing) {
                    // Anchor vertical Instagram/TikTok action rail directly above the bottom-right of composer
                    rightVerticalActionRail
                        .fixedSize()
                        .alignmentGuide(.top) { $0[.bottom] + 14 }
                }
        }
        .padding(.horizontal, MobileReelLayout.inset)
        .padding(.top, isCinema ? 64 : 20)
        .padding(.bottom, composerBottomPad)
        .background {
            if isCinema {
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0.0),
                        .init(color: .black.opacity(0.45), location: 0.28),
                        .init(color: .black.opacity(0.76), location: 0.58),
                        .init(color: .black.opacity(0.88), location: 0.84),
                        .init(color: .black.opacity(0.94), location: 1.0),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .allowsHitTesting(false)
            } else if hasMedia {
                let bg = MeniscusPalette.canvasBg(scheme)
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0.0),
                        .init(color: bg.opacity(0.76), location: 0.24),
                        .init(color: bg.opacity(0.95), location: 0.55),
                        .init(color: bg, location: 1.0),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .allowsHitTesting(false)
            }
        }
    }

    private var resolvedAuthorHarness: String {
        if HarnessIdentity.assetName(for: post.authorKind) != nil {
            return post.authorKind
        }
        return post.authorName
    }

    // MARK: - Author + Expandable 2-Line Caption

    @ViewBuilder
    private func authorAndCaptionBlock(displayTitle: String, bodyText: String) -> some View {
        let block = VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text("@\(post.authorName)")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(isCinema ? Color.white : Color.primary)
                    .shadow(color: isCinema ? .black.opacity(0.85) : .clear, radius: 3, y: 1)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Text(kindLabel)
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(kindColor)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(isCinema ? Color.black.opacity(0.54) : kindColor.opacity(0.14), in: Capsule())
                    .overlay(
                        Capsule()
                            .strokeBorder(kindColor.opacity(isCinema ? 0.42 : 0.28), lineWidth: 0.65)
                    )
                    .fixedSize()

                Text(relativeAgo(post.updatedAt, nowMs: nowMs))
                    .font(.system(size: 11, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(isCinema ? Color.white.opacity(0.72) : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.8) : .clear, radius: 2, y: 1)
                    .fixedSize()
            }

            // Repo / Machine / Reason sub-metadata
            let metaBits = [post.project, post.machine, post.userReason].filter { !$0.isEmpty }
            if !metaBits.isEmpty {
                Text(metaBits.joined(separator: " · "))
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(isCinema ? Color.white.opacity(0.72) : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.75) : .clear, radius: 2, y: 1)
                    .lineLimit(1)
            }

            // Concise 2-line expandable FeedMarkdown caption on visual media reels; full markdown on text reels
            if hasMedia && !expandedCaption {
                VStack(alignment: .leading, spacing: 3) {
                    Text(FeedMarkdown.compactPreview(bodyText, title: displayTitle, fontSize: FeedMarkdown.bodyFontSize, onDark: isCinema))
                        .font(.system(size: FeedMarkdown.bodyFontSize, weight: .regular))
                        .lineSpacing(2)
                        .lineLimit(2)
                        .shadow(color: isCinema ? .black.opacity(0.78) : .clear, radius: 2.5, y: 1)
                        .frame(maxWidth: .infinity, alignment: .leading)

                    if !bodyText.isEmpty {
                        Text("more")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(isCinema ? Color.white.opacity(0.78) : Tone.working)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture {
                    guard !bodyText.isEmpty else { return }
                    MeniscusHaptics.shared.keyTap()
                    withAnimation(Motion.micro) { expandedCaption = true }
                }
            } else {
                if !displayTitle.isEmpty {
                    Text(FeedMarkdown.inline(displayTitle, fontSize: FeedMarkdown.bodyFontSize, baseBold: true, onDark: isCinema))
                        .font(.system(size: FeedMarkdown.bodyFontSize, weight: .semibold))
                        .lineSpacing(2)
                        .shadow(color: isCinema ? .black.opacity(0.75) : .clear, radius: 2, y: 1)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 2)
                }
                if !bodyText.isEmpty {
                    FeedMarkdownView(text: bodyText, fontSize: FeedMarkdown.bodyFontSize, onDark: isCinema)
                        .equatable()
                }
                if hasMedia {
                    Button("Show less") {
                        MeniscusHaptics.shared.keyTap()
                        withAnimation(Motion.micro) { expandedCaption = false }
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(isCinema ? Color.white.opacity(0.84) : Tone.working)
                    .padding(.top, 2)
                }
            }

            mediaFileChipStrip
        }

        if expandedCaption && hasMedia {
            if isCinema {
                block
                    .padding(12)
                    .background(Color.black.opacity(0.82), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.75)
                    )
            } else {
                block
                    .padding(12)
                    .background(MeniscusPalette.cardBg(scheme).opacity(0.96), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.75)
                    )
                    .shadow(color: .black.opacity(scheme == .dark ? 0.34 : 0.08), radius: 10, y: 4)
            }
        } else {
            block
        }
    }

    @ViewBuilder
    private var mediaFileChipStrip: some View {
        if activeMedia != nil || !post.fileAttachments.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if let item = activeMedia {
                        let shortName = FeedMediaSanitizer.safeBasename(item.displayPath, fallback: item.path)
                        HStack(spacing: 5) {
                            Image(systemName: item.kind == "video" ? "film" : item.kind == "audio" ? "waveform" : "photo")
                                .font(.system(size: 9.5, weight: .semibold))
                            Text(shortName)
                                .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                                .lineLimit(1)
                                .truncationMode(.middle)
                            if post.visualMedia.count > 1 {
                                Text("\(slideIndex + 1)/\(post.visualMedia.count)")
                                    .font(.system(size: 10, weight: .bold, design: .rounded))
                                    .monospacedDigit()
                                    .opacity(0.85)
                            }
                        }
                        .foregroundStyle(isCinema ? Color.white.opacity(0.92) : Color.primary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3.5)
                        .background(
                            isCinema ? Color.white.opacity(0.15) : Color.primary.opacity(0.065),
                            in: Capsule()
                        )
                        .overlay(
                            Capsule().strokeBorder(
                                isCinema ? Color.white.opacity(0.22) : Color.primary.opacity(0.11),
                                lineWidth: 0.6
                            )
                        )

                        if currentSlideRepliesCount > 0 {
                            Button {
                                MeniscusHaptics.shared.keyTap()
                                withAnimation(Motion.spring) { commentsOpenPostId = post.id }
                            } label: {
                                HStack(spacing: 3) {
                                    Image(systemName: "bubble.right.fill")
                                        .font(.system(size: 8.5))
                                    Text("\(currentSlideRepliesCount)")
                                        .font(.system(size: 10, weight: .bold, design: .rounded))
                                        .monospacedDigit()
                                }
                                .foregroundStyle(.white)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3.5)
                                .background(Tone.working.opacity(0.88), in: Capsule())
                            }
                            .buttonStyle(Pressable())
                        }
                    }

                    ForEach(post.fileAttachments) { file in
                        HStack(spacing: 4) {
                            Image(systemName: "doc.text")
                                .font(.system(size: 9.5))
                            Text(FeedMediaSanitizer.safeBasename(file.displayPath, fallback: file.path))
                                .font(.system(size: 10.5, design: .monospaced))
                                .lineLimit(1)
                        }
                        .foregroundStyle(isCinema ? Color.white.opacity(0.86) : Color.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3.5)
                        .background(
                            isCinema ? Color.white.opacity(0.12) : Color.primary.opacity(0.06),
                            in: Capsule()
                        )
                        .overlay(
                            Capsule().strokeBorder(
                                isCinema ? Color.white.opacity(0.16) : Color.primary.opacity(0.10),
                                lineWidth: 0.6
                            )
                        )
                    }
                }
            }
            .horizontalEdgeFade(width: 24)
            .padding(.top, 2)
        }
    }

    // MARK: - Inline Decision Option Pills

    @ViewBuilder
    private var inlineDecisionOptions: some View {
        if post.status == "open" && !post.options.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(post.options) { opt in
                    Button {
                        onReply(opt.label, opt.key, true, false, [])
                        showSentBanner("Chose \(opt.label)")
                    } label: {
                        HStack(spacing: 9) {
                            Text(opt.key)
                                .font(.system(size: 11, weight: .bold, design: .monospaced))
                                .foregroundStyle(isCinema ? Color.white : kindColor)
                                .frame(minWidth: 22, minHeight: 22)
                                .padding(.horizontal, 3)
                                .background(
                                    isCinema ? Color.white.opacity(0.16) : kindColor.opacity(0.14),
                                    in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .strokeBorder(
                                            isCinema ? Color.white.opacity(0.26) : kindColor.opacity(0.28),
                                            lineWidth: 0.65
                                        )
                                )
                            VStack(alignment: .leading, spacing: 1) {
                                Text(opt.label)
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(isCinema ? Color.white : Color.primary)
                                    .multilineTextAlignment(.leading)
                                if let detail = opt.detail, !detail.isEmpty {
                                    Text(detail)
                                        .font(.system(size: 11))
                                        .foregroundStyle(isCinema ? Color.white.opacity(0.76) : Color.secondary)
                                        .lineLimit(1)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 11)
                        .padding(.vertical, 8)
                        .background {
                            if isCinema {
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .fill(Color.black.opacity(0.58))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                                            .fill(Color.white.opacity(0.08))
                                    )
                            } else {
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .fill(Color.primary.opacity(0.06))
                            }
                        }
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(
                                    isCinema ? Color.white.opacity(0.22) : Color.primary.opacity(0.11),
                                    lineWidth: 0.8
                                )
                        )
                    }
                    .buttonStyle(Pressable())
                }
            }
        } else if let option = post.selectedOption {
            Label("You chose \(option.label)", systemImage: "checkmark.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(isCinema ? Color.white : Tone.done)
                .padding(.horizontal, 11)
                .padding(.vertical, 7)
                .background(
                    isCinema ? Color.black.opacity(0.58) : Tone.done.opacity(0.13),
                    in: Capsule()
                )
                .overlay(
                    Capsule().strokeBorder(Tone.done.opacity(0.35), lineWidth: 0.7)
                )
        }
    }

    // MARK: - Right-Side Overlaid Vertical Instagram/TikTok Action Rail (Matches Mac/Web Reels)

    private var rightVerticalActionRail: some View {
        VStack(spacing: 10) {
            // 1. Harness Logo Avatar + Open / Resume pip (matches reference screenshot!)
            let isLiveAgent = store.liveAuthor(of: post) != nil
            if isLiveAgent || store.canResumeAuthor(of: post) {
                Button(action: onOpenAuthor) {
                    VStack(spacing: 3) {
                        ZStack {
                            Circle()
                                .fill(isCinema ? Color.black.opacity(0.54) : MeniscusPalette.cardBg(scheme))
                                .frame(width: 35, height: 35)
                                .overlay(
                                    Circle().strokeBorder(
                                        isCinema ? Color.white.opacity(0.32) : Color.primary.opacity(0.14),
                                        lineWidth: 1.0
                                    )
                                )
                                .shadow(color: .black.opacity(isCinema ? 0.38 : 0.10), radius: 8, y: 3)

                            HarnessLogoBadge(
                                kind: resolvedAuthorHarness,
                                size: 21,
                                showTile: false,
                                monochromeTint: isCinema ? .white : nil
                            )
                        }
                        .overlay(alignment: .bottomTrailing) {
                            Image(systemName: isLiveAgent ? "arrow.up.right" : "arrow.uturn.forward")
                                .font(.system(size: 8.5, weight: .heavy))
                                .foregroundStyle(.white)
                                .frame(width: 15, height: 15)
                                .background(Tone.working, in: Circle())
                                .overlay(
                                    Circle().strokeBorder(isCinema ? Color.black : MeniscusPalette.canvasBg(scheme), lineWidth: 1.5)
                                )
                                .offset(x: 2, y: 2)
                        }

                        Text(isLiveAgent ? "Open" : "Resume")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(isCinema ? Color.white.opacity(0.94) : Color.secondary)
                            .shadow(color: isCinema ? .black.opacity(0.92) : .clear, radius: 3, y: 1)
                    }
                }
                .buttonStyle(Pressable())
                .accessibilityLabel(isLiveAgent ? "Open agent terminal" : "Resume agent session")
            }

            // 2. Comments (opens Instagram-style Comments bottom sheet or Unfolded side drawer)
            railActionButton(
                symbol: "bubble.right",
                label: post.replies.isEmpty ? "Reply" : "\(post.replies.count)",
                badge: post.replies.isEmpty ? nil : post.replies.count,
                tint: showComments ? Tone.working : nil
            ) {
                MeniscusHaptics.shared.keyTap()
                replyFocus.wrappedValue = nil
                withAnimation(Motion.pick(Motion.spring, reduce: reduce)) {
                    commentsOpenPostId = showComments ? nil : post.id
                }
            }
            .accessibilityLabel("Comments")

            // 3. Sound / Mute for video & audio reels
            if activeIsPlayable {
                railActionButton(
                    symbol: muted ? "speaker.slash.fill" : "speaker.wave.2.fill",
                    label: muted ? "Muted" : "Sound",
                    tint: muted ? nil : Tone.working
                ) {
                    MeniscusHaptics.shared.keyTap()
                    muted.toggle()
                    mediaCtrl.setMuted(muted)
                }
            }
        }
    }

    private func railActionButton(
        symbol: String,
        label: String,
        badge: Int? = nil,
        statusDot: String? = nil,
        tint: Color? = nil,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 3) {
                ZStack {
                    Image(systemName: symbol)
                        .font(.system(size: 16.5, weight: .semibold))
                        .foregroundStyle(tint != nil || isCinema ? Color.white : Color.primary)
                        .frame(width: 35, height: 35)
                        .background {
                            if let tint {
                                Circle().fill(tint.opacity(0.92))
                            } else if isCinema {
                                Circle().fill(Color.black.opacity(0.46))
                            } else {
                                Circle().fill(MeniscusPalette.cardBg(scheme))
                            }
                        }
                        .overlay(
                            Circle().strokeBorder(
                                isCinema ? Color.white.opacity(0.24) : Color.primary.opacity(0.13),
                                lineWidth: 0.75
                            )
                        )
                        .shadow(color: .black.opacity(isCinema ? 0.36 : 0.08), radius: 8, y: 3)
                }
                .overlay(alignment: .topTrailing) {
                    if let badge, badge > 0 {
                        Text("\(badge)")
                            .font(.system(size: 9.5, weight: .bold, design: .rounded))
                            .monospacedDigit()
                            .foregroundStyle(.white)
                            .padding(.horizontal, 4.5)
                            .padding(.vertical, 1)
                            .background(Tone.working, in: Capsule())
                            .offset(x: 4, y: -3)
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if let statusDot {
                        Circle()
                            .fill(Tone.of(statusDot))
                            .frame(width: 10, height: 10)
                            .overlay(
                                Circle().strokeBorder(isCinema ? Color.black : Color.white, lineWidth: 1.5)
                            )
                            .offset(x: 1, y: 1)
                    }
                }

                Text(label)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(isCinema ? Color.white.opacity(0.94) : Color.secondary)
                    .shadow(color: isCinema ? .black.opacity(0.92) : .clear, radius: 3, y: 1)
                    .lineLimit(1)
            }
        }
        .buttonStyle(Pressable())
        .accessibilityLabel(label)
    }

    // MARK: - Inline Glass Reply Capsule with Image Attachment & CommentTime Focus Anchoring

    private var inlineReplyCapsule: some View {
        let trimmed = currentDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let canSend = pickedReplyPhoto == nil && (!trimmed.isEmpty || attachedReplyImage != nil)

        return VStack(alignment: .leading, spacing: 6) {
            if let attached = attachedReplyImage {
                HStack(spacing: 6) {
                    Image(uiImage: attached.thumb)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: 34, height: 34)
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    Text("Image attached")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(isCinema ? Color.white : Color.primary)
                    Button {
                        attachedReplyImage = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 15))
                            .foregroundStyle(isCinema ? Color.white.opacity(0.75) : Color.secondary)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    isCinema ? Color.black.opacity(0.65) : Color.primary.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                )
            }

            HStack(spacing: 8) {
                PhotosPicker(selection: $pickedReplyPhoto, matching: .images, photoLibrary: .shared()) {
                    Image(systemName: attachedReplyImage != nil ? "photo.fill" : "photo")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(
                            attachedReplyImage != nil
                                ? Tone.working
                                : (isCinema ? Color.white.opacity(0.76) : Color.secondary)
                        )
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Attach image to reply")

                MobileDraftStamp(times: draftTimes, key: activeSlideKey, onDark: isCinema)

                TextField(
                    "",
                    text: draftBinding,
                    prompt: Text(composerPlaceholder)
                        .foregroundStyle(isCinema ? Color.white.opacity(0.60) : Color.secondary.opacity(0.75))
                )
                .font(.system(size: 13.5))
                .foregroundStyle(isCinema ? Color.white : Color.primary)
                .textFieldStyle(.plain)
                .submitLabel(.send)
                .focused(replyFocus, equals: post.id)
                .onSubmit { sendInlineDraft() }

                Button(action: sendInlineDraft) {
                    ReelSendIcon()
                }
                .buttonStyle(Pressable())
                .disabled(!canSend)
                .accessibilityLabel("Send reply")
            }
            .padding(.leading, 10)
            .padding(.trailing, 6)
            .frame(minHeight: 42)
            .background {
                if isCinema {
                    Capsule().fill(Color.black.opacity(0.56))
                } else {
                    Capsule().fill(Color.primary.opacity(0.07))
                }
            }
            .overlay(
                Capsule().strokeBorder(
                    isCinema
                        ? Color.white.opacity(isReplyFocused ? 0.50 : 0.24)
                        : Color.primary.opacity(isReplyFocused ? 0.30 : 0.12),
                    lineWidth: 0.85
                )
            )
        }
        .task(id: pickedReplyPhoto) {
            guard let item = pickedReplyPhoto else { return }
            let photo = await ReplyPhoto.load(item, store: store)
            guard !Task.isCancelled else { return }
            if let photo { attachedReplyImage = photo } else { photoFailed = true }
            pickedReplyPhoto = nil
        }
        .alert("Couldn’t attach image", isPresented: $photoFailed) { Button("OK") {} }
    }

    private func beginCommentAnchor() {
        guard isActive, activeIsPlayable, let media = activeMedia, mediaCtrl.loadedMediaId == media.id else { return }
        mediaCtrl.focusComment(&draftTimes.slides[activeSlideKey, default: CommentTime()])
    }

    private func sendInlineDraft() {
        let trimmed = currentDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let imgs = attachedReplyImage.map { [$0.path] } ?? []
        guard pickedReplyPhoto == nil, !trimmed.isEmpty || !imgs.isEmpty else { return }
        if draftTimes.slides[activeSlideKey]?.pinned != true {
            beginCommentAnchor()
        }
        let media = activeMedia
        let idx1 = slideIndex + 1
        let total = post.visualMedia.count
        let multi = total > 1
        let shortName = media.map { FeedMediaSanitizer.safeBasename($0.displayPath, fallback: $0.path) } ?? ""

        replyFocus.wrappedValue = nil
        attachedReplyImage = nil
        onReply(trimmed, nil, false, media != nil, imgs)
        let label = media != nil
            ? "Sent on \(multi ? "\(idx1)/\(total) · " : "")\(shortName)"
            : "Reply sent"
        showSentBanner(label)
    }

    private func showSentBanner(_ text: String) {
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
}

// MARK: - Instagram-Style Comments Sheet & Unfolded Drawer Content

private struct ReplyPhoto {
    let thumb: UIImage
    let path: String

    private struct Upload: Decodable { let ok: Bool; let path: String }

    @MainActor
    static func load(_ item: PhotosPickerItem, store: ReflexMobileStore) async -> ReplyPhoto? {
        guard let data = try? await item.loadTransferable(type: Data.self),
              let image = UIImage(data: data),
              let jpeg = image.jpegData(compressionQuality: 0.72) else { return nil }
        if store.isDemoMode { return ReplyPhoto(thumb: image, path: "demo://photo.jpg") }
        guard let url = URL(string: store.serverURLString), !Task.isCancelled else { return nil }
        let client = ReflexAPIClient(base: url, token: store.serverToken)
        let payload = ["name": "comment.jpg", "dataUrl": "data:image/jpeg;base64,\(jpeg.base64EncodedString())"]
        guard let upload = try? await client.post("/api/upload", payload, as: Upload.self),
              upload.ok, !upload.path.isEmpty else { return nil }
        return ReplyPhoto(thumb: image, path: upload.path)
    }
}

private struct ReelSendIcon: View {
    var body: some View {
        Image(systemName: "arrow.up")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(Color.white)
            .frame(width: 30, height: 30)
            .background(Tone.working, in: Circle())
    }
}

private struct MobileInstagramCommentsSheet: View {
    let store: ReflexMobileStore
    let post: FeedPostInfo
    let nowMs: Int
    let activeSlideIndex: Int
    @Binding var draft: String
    let draftTimes: MobileDraftTimes
    let activeSlideKey: String
    let onJumpToReply: (FeedReplyInfo) -> Void
    let onSend: (String, [String]) -> Void
    @State private var pickedPhoto: PhotosPickerItem?
    @State private var attachment: ReplyPhoto?
    @State private var photoFailed = false
    let onClose: () -> Void
    var expanded: Binding<Bool>? = nil

    @Environment(\.colorScheme) private var scheme
    @FocusState private var composerFocused: Bool

    private var activeMedia: FeedMediaInfo? {
        guard !post.visualMedia.isEmpty else { return nil }
        return post.visualMedia[max(0, min(activeSlideIndex, post.visualMedia.count - 1))]
    }

    private var placeholder: String {
        if let item = activeMedia {
            let name = (item.displayPath as NSString).lastPathComponent
            return post.visualMedia.count > 1
                ? "Add a comment on \(activeSlideIndex + 1)/\(post.visualMedia.count) · \(name)…"
                : "Add a comment on \(name)…"
        }
        return "Add a comment for \(post.authorName)…"
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 28)
                        .background(Color.primary.opacity(0.08), in: Circle())
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Close comments")
            }
            .padding(.horizontal, 14)
            .padding(.top, expanded == nil ? 14 : 21)
            .padding(.bottom, 10)
            .overlay(alignment: .top) {
                if let expanded {
                    Button {
                        withAnimation { expanded.wrappedValue.toggle() }
                    } label: {
                        Capsule().fill(Color.secondary.opacity(0.25))
                            .frame(width: 36, height: 4)
                            .padding(.top, 9)
                            .frame(width: 140, height: 44, alignment: .top)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(expanded.wrappedValue ? "Collapse comments" : "Expand comments")
                    .simultaneousGesture(DragGesture(minimumDistance: 12).onEnded { drag in
                        if drag.translation.height > 40 {
                            if expanded.wrappedValue {
                                withAnimation { expanded.wrappedValue = false }
                            } else {
                                onClose()
                            }
                        } else if drag.translation.height < -40 {
                            withAnimation { expanded.wrappedValue = true }
                        }
                    })
                }
            }

            Divider().opacity(0.4)

            // Full Reply Thread
            ScrollViewReader { proxy in
                ScrollView {
                    if post.replies.isEmpty {
                        VStack(spacing: 8) {
                            Text("No comments yet")
                                .font(.system(size: 14.5, weight: .semibold))
                                .foregroundStyle(.primary)
                            Text("Add a follow-up note or attach an image below.")
                                .font(.system(size: 12.5))
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 28)
                        }
                        .frame(maxWidth: .infinity)
                        .containerRelativeFrame(.vertical)
                    } else {
                        LazyVStack(alignment: .leading, spacing: 16) {
                            ForEach(post.replies) { reply in
                                commentRow(reply)
                                    .id(reply.id)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                    }
                }
                .onChange(of: post.replies.count) { _, _ in
                    if let last = post.replies.last?.id {
                        withAnimation(Motion.micro) {
                            proxy.scrollTo(last, anchor: .bottom)
                        }
                    }
                }
            }

            Divider().opacity(0.4)

            // Pinned Bottom Reply Bar
            HStack(spacing: 10) {
                ZStack {
                    Circle().fill(Tone.working.opacity(0.18))
                    Text("Y")
                        .font(.system(size: 12, weight: .bold, design: .rounded))
                        .foregroundStyle(Tone.working)
                }
                .frame(width: 32, height: 32)

                HStack(spacing: 7) {
                    MobileDraftStamp(times: draftTimes, key: activeSlideKey, onDark: false)

                    TextField("", text: $draft, prompt: Text(placeholder).foregroundStyle(.secondary))
                        .font(.system(size: 14))
                        .textFieldStyle(.plain)
                        .submitLabel(.send)
                        .focused($composerFocused)
                        .onSubmit { sendIfReady() }

                    if let photo = attachment {
                        Button { attachment = nil } label: {
                            Image(uiImage: photo.thumb).resizable().scaledToFill()
                                .frame(width: 26, height: 26).clipShape(Circle())
                            Image(systemName: "xmark.circle.fill")
                        }
                        .accessibilityLabel("Remove attached image")
                    } else {
                        PhotosPicker(selection: $pickedPhoto, matching: .images) {
                            Image(systemName: "photo.fill").foregroundStyle(.secondary)
                        }
                        .accessibilityLabel("Attach image")
                    }
                    let canSend = pickedPhoto == nil && (attachment != nil || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Button(action: sendIfReady) {
                        ReelSendIcon()
                    }
                    .buttonStyle(Pressable())
                    .disabled(!canSend)
                    .accessibilityLabel("Send comment")
                }
                .padding(.leading, 13)
                .padding(.trailing, 6)
                .frame(minHeight: 40)
                .background(Color.primary.opacity(0.07), in: Capsule())
                .overlay(
                    Capsule().strokeBorder(
                        Color.primary.opacity(composerFocused ? 0.28 : 0.12),
                        lineWidth: 0.8
                    )
                )
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
        }
        .task(id: pickedPhoto) {
            guard let item = pickedPhoto else { return }
            let photo = await ReplyPhoto.load(item, store: store)
            guard !Task.isCancelled else { return }
            attachment = photo
            photoFailed = photo == nil
            pickedPhoto = nil
        }
        .alert("Couldn’t attach image", isPresented: $photoFailed) { Button("OK") {} }
    }

    private func commentRow(_ reply: FeedReplyInfo) -> some View {
        let isUser = reply.author == "user"
        let isPostAuthor = !isUser && !post.authorPane.isEmpty && reply.author == post.authorPane
        let replyHarnessKind: String? = {
            guard !isUser else { return nil }
            if HarnessIdentity.assetName(for: reply.authorLabel) != nil { return reply.authorLabel }
            if isPostAuthor && HarnessIdentity.assetName(for: post.authorKind) != nil { return post.authorKind }
            if isPostAuthor && HarnessIdentity.assetName(for: post.authorName) != nil { return post.authorName }
            return nil
        }()

        return HStack(alignment: .top, spacing: 11) {
            if let replyHarnessKind {
                HarnessLogoBadge(kind: replyHarnessKind, size: 32)
            } else {
                ZStack {
                    Circle()
                        .fill(isUser ? Tone.working.opacity(0.18) : Color.primary.opacity(0.08))
                    Text(isUser ? "Y" : String(reply.authorLabel.prefix(1)).uppercased())
                        .font(.system(size: 12.5, weight: .bold, design: .rounded))
                        .foregroundStyle(isUser ? Tone.working : Color.primary)
                }
                .frame(width: 32, height: 32)
                .overlay(
                    Circle().strokeBorder(Color.primary.opacity(0.10), lineWidth: 0.7)
                )
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(reply.authorLabel)
                        .font(.system(size: 13, weight: .semibold, design: isUser ? .default : .monospaced))
                        .foregroundStyle(.primary)
                        .lineLimit(1)

                    Text(relativeAgo(reply.at, nowMs: nowMs))
                        .font(.system(size: 11, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)

                    if isPostAuthor {
                        Text("Author")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1.5)
                            .background(Color.primary.opacity(0.08), in: Capsule())
                    }

                    if let refLabel = replyStoryReferenceLabel(reply) {
                        Button {
                            onJumpToReply(reply)
                        } label: {
                            Text(refLabel)
                                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                .foregroundStyle(Tone.working)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(Tone.working.opacity(0.14), in: Capsule())
                        }
                        .buttonStyle(Pressable())
                    }
                }

                if !reply.body.isEmpty {
                    Text(FeedMarkdown.inline(reply.body, fontSize: FeedMarkdown.bodyFontSize, onDark: scheme == .dark))
                        .font(.system(size: FeedMarkdown.bodyFontSize))
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }

                ForEach(reply.images ?? [], id: \.self) { path in
                    MobileImageCanvas(media: FeedMediaInfo(path: path, displayPath: "", kind: "image",
                        machine: post.machine, mime: "image/jpeg"), store: store, preview: true)
                        .frame(height: 150)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                }

                Button("Reply") {
                    composerFocused = true
                }
                .buttonStyle(.plain)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.secondary)
                .padding(.top, 1)
            }
            Spacer(minLength: 0)
        }
    }

    private func sendIfReady() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard pickedPhoto == nil, !trimmed.isEmpty || attachment != nil else { return }
        onSend(trimmed, attachment.map { [$0.path] } ?? [])
        attachment = nil
        draft = ""
    }
}

// MARK: - Ambient Backdrop for Non-Cinema Text & Audio Reels

private struct MobileReelBackdrop: View {
    let kind: String

    private var colors: (Color, Color) {
        switch kind {
        case "decision", "question": return (Tone.blocked.opacity(0.16), Tone.working.opacity(0.10))
        case "review", "artifact": return (Tone.route.opacity(0.16), Tone.working.opacity(0.10))
        case "blocker": return (Color.red.opacity(0.17), Tone.blocked.opacity(0.10))
        case "handoff": return (Tone.done.opacity(0.15), Tone.working.opacity(0.10))
        default: return (Tone.working.opacity(0.14), Tone.route.opacity(0.11))
        }
    }

    var body: some View {
        GeometryReader { bounds in
            // CSS radial gradients use the distance to the farthest corner.
            let radius = hypot(bounds.size.width * 0.82, bounds.size.height * 0.82)
            RadialGradient(colors: [colors.1, .clear], center: UnitPoint(x: 0.86, y: 0.78),
                           startRadius: 0, endRadius: radius * 0.52)
            RadialGradient(colors: [colors.0, .clear], center: UnitPoint(x: 0.18, y: 0.18),
                           startRadius: 0, endRadius: radius * 0.54)
        }
    }
}

// MARK: - Per-Reel Playable Media Controller (Live AVPlayer + Smooth Demo Playback)

@MainActor @Observable
private final class MobileReelClock {
    var currentTime: Double = 0
    var duration: Double = 0
    var imageProgress: Double = 0
}

@MainActor
private final class MobileReelMediaController: ObservableObject {
    @Published var player: AVPlayer? = nil
    @Published var isPlaying: Bool = false
    @Published var isPortraitVideo: Bool = true
    @Published var failed: Bool = false
    @Published var isLoading: Bool = false
    @Published private(set) var userPaused: Bool = false

    let clock = MobileReelClock()
    var currentTime: Double {
        get { clock.currentTime }
        set { clock.currentTime = newValue }
    }
    var duration: Double {
        get { clock.duration }
        set { clock.duration = newValue }
    }

    private(set) var loadedMediaId: String? = nil
    private(set) var loadedKind: String = ""
    private var isDemoMedia: Bool = false
    private(set) var streamMeter: StreamMeter?
    private var desiredAutoPlay: Bool = false
    private var desiredMuted: Bool = true
    private var loopOnEnd: Bool = true
    var holdCurrentStory: Bool = false
    var onEnded: (() -> Void)? = nil

    private var timeObserver: Any? = nil
    private var endObserver: NSObjectProtocol? = nil
    private var demoTimerTask: Task<Void, Never>? = nil
    private var pendingCommentSeek: (id: String, ms: Int)? = nil

    private static weak var owner: MobileReelMediaController?
    var isCardActive: Bool = false {
        didSet {
            if isCardActive && !oldValue {
                Self.owner?.pause()
                Self.owner = self
            } else if !isCardActive && oldValue {
                if Self.owner === self { Self.owner = nil }
                pause()
            }
        }
    }

    var ownsPlayback: Bool {
        Self.owner === self && isCardActive
    }

    var progress: Double {
        guard duration.isFinite, duration > 0.05 else { return 0 }
        return max(0, min(1, currentTime / duration))
    }

    var timeLabel: String {
        "\(Self.format(currentTime)) / \(Self.format(duration))"
    }

    nonisolated static func format(_ sec: Double) -> String {
        guard sec.isFinite, sec >= 0 else { return "--:--" }
        let s = Int(sec.rounded(.down))
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    private var isScrubbing = false
    private var wasPlayingBeforeScrub = false
    private var seekInFlight = false
    private var pendingSeek: (secs: Double, exact: Bool)?
    private var resumeAfterScrubSeek = false

    func prepare(media: FeedMediaInfo, store: ReflexMobileStore, autoPlay: Bool, muted: Bool, loopOnEnd: Bool) {
        self.desiredAutoPlay = autoPlay
        self.desiredMuted = muted
        self.loopOnEnd = loopOnEnd

        if loadedMediaId == media.id {
            player?.isMuted = muted
            if autoPlay && !userPaused {
                play()
            } else if !autoPlay {
                pause()
            }
            return
        }

        let pending = pendingCommentSeek
        teardown()
        if pending?.id == media.id { pendingCommentSeek = pending }

        loadedMediaId = media.id
        loadedKind = media.kind
        desiredAutoPlay = autoPlay
        desiredMuted = muted
        self.loopOnEnd = loopOnEnd
        failed = false

        if media.path.hasPrefix("demo://") {
            isDemoMedia = true
            isLoading = false
            isPortraitVideo = true
            duration = media.kind == "audio" ? 14.0 : 18.0
            currentTime = 0
            applyCommentSeek()
            if autoPlay && !userPaused {
                play()
            } else {
                isPlaying = false
            }
            return
        }

        isDemoMedia = false
        guard let baseURL = URL(string: store.serverURLString), !store.serverURLString.isEmpty else {
            failed = true
            return
        }
        let client = ReflexAPIClient(base: baseURL, token: store.serverToken)
        guard let req = client.mediaRequest(path: media.path, machine: media.machine), let url = req.url else {
            failed = true
            return
        }

        isLoading = true
        let headers = store.serverToken.isEmpty ? [:] : ["Authorization": "Bearer \(store.serverToken)"]
        let asset = AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": headers])
        let item = AVPlayerItem(asset: asset)
        item.preferredForwardBufferDuration = 1.5
        let avPlayer = AVPlayer(playerItem: item)
        avPlayer.isMuted = muted
        avPlayer.actionAtItemEnd = .none
        self.player = avPlayer
        applyCommentSeek()
        if autoPlay && !userPaused { play() }

        Task { [weak self, weak avPlayer] in
            guard let self, let avPlayer, self.player === avPlayer else { return }
            if media.kind == "audio",
               let track = try? await asset.loadTracks(withMediaType: .audio).first,
               self.player === avPlayer {
                let meter = StreamMeter()
                meter.attach(to: item, track: track)
                self.streamMeter = meter
            }
            if let dur = try? await asset.load(.duration), self.player === avPlayer,
               dur.seconds.isFinite, dur.seconds > 0 {
                self.duration = dur.seconds
            }
            if media.kind == "video",
               let track = try? await asset.loadTracks(withMediaType: .video).first,
               let natural = try? await track.load(.naturalSize),
               let tx = try? await track.load(.preferredTransform), self.player === avPlayer {
                let rect = natural.applying(tx)
                let w = abs(rect.width)
                let h = abs(rect.height)
                if w > 0 && h > 0 {
                    self.isPortraitVideo = h > w * 1.05
                }
            }
            guard self.player === avPlayer else { return }
            self.isLoading = false
        }

        timeObserver = avPlayer.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: 0.08, preferredTimescale: 600),
            queue: .main
        ) { [weak self, weak avPlayer] time in
            Task { @MainActor [weak self, weak avPlayer] in
                guard let self, let avPlayer, self.player === avPlayer else { return }
                let secs = time.seconds
                if !self.isScrubbing, secs.isFinite && secs >= 0 { self.currentTime = secs }
                if let d = avPlayer.currentItem?.duration.seconds, d.isFinite && d > 0 {
                    self.duration = d
                }
                let active = avPlayer.timeControlStatus != .paused || avPlayer.rate > 0.01
                if self.isPlaying != active { self.isPlaying = active }
            }
        }

        endObserver = NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification,
            object: item,
            queue: .main
        ) { [weak self, weak avPlayer] _ in
            Task { @MainActor [weak self, weak avPlayer] in
                guard let self, let avPlayer, self.player === avPlayer else { return }
                guard self.ownsPlayback, self.desiredAutoPlay && !self.userPaused else {
                    avPlayer.pause()
                    return
                }
                avPlayer.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero)
                self.currentTime = 0
                if self.loadedKind == "video" && (self.loopOnEnd || self.holdCurrentStory) {
                    self.play()
                } else if self.holdCurrentStory {
                    avPlayer.pause()
                    self.isPlaying = false
                } else {
                    avPlayer.pause()
                    self.isPlaying = false
                    self.onEnded?()
                }
            }
        }
    }

    func play() {
        guard ownsPlayback else { return }
        desiredAutoPlay = true
        if isDemoMedia {
            isPlaying = true
            startDemoClockIfNeeded()
            return
        }
        guard let player else { return }
        player.play()
        isPlaying = true
    }

    func pause() {
        desiredAutoPlay = false
        demoTimerTask?.cancel()
        demoTimerTask = nil
        player?.pause()
        if isPlaying { isPlaying = false }
    }

    func clearUserPause() {
        userPaused = false
    }

    func togglePlay(imageStory: Bool, muted: Binding<Bool>) {
        if imageStory {
            userPaused.toggle()
            return
        }
        if isPlaying {
            userPaused = true
            pause()
        } else {
            userPaused = false
            if loadedKind == "audio" {
                muted.wrappedValue = false
                setMuted(false)
            }
            play()
        }
    }

    func setMuted(_ muted: Bool) {
        desiredMuted = muted
        player?.isMuted = muted
    }

    func beginScrub() {
        guard !isScrubbing else { return }
        isScrubbing = true
        wasPlayingBeforeScrub = isPlaying
        resumeAfterScrubSeek = false
        player?.pause()
        if isPlaying { isPlaying = false }
    }

    func scrub(toFraction f: Double) {
        guard duration.isFinite, duration > 0 else { return }
        let clamped = max(0, min(1, f))
        let secs = clamped * duration
        currentTime = secs
        if isDemoMedia { return }
        enqueueSeek(toSeconds: secs, exact: false)
    }

    func endScrub(atFraction f: Double?) {
        guard isScrubbing else { return }
        isScrubbing = false
        let shouldResume = wasPlayingBeforeScrub && !userPaused
        wasPlayingBeforeScrub = false
        if let f, duration.isFinite, duration > 0 {
            let secs = max(0, min(1, f)) * duration
            currentTime = secs
            if isDemoMedia {
                if shouldResume { play() }
                return
            }
            resumeAfterScrubSeek = shouldResume
            enqueueSeek(toSeconds: secs, exact: true)
        } else if shouldResume {
            play()
        }
    }

    func seek(toFraction f: Double) {
        guard duration.isFinite, duration > 0 else { return }
        let clamped = max(0, min(1, f))
        seek(toSeconds: clamped * duration)
    }

    func seek(toSeconds secs: Double) {
        guard secs.isFinite, secs >= 0 else { return }
        let clamped = duration > 0 ? min(duration, secs) : secs
        currentTime = clamped
        resumeAfterScrubSeek = false
        enqueueSeek(toSeconds: clamped, exact: true)
    }

    private func enqueueSeek(toSeconds secs: Double, exact: Bool) {
        guard let player, secs.isFinite, secs >= 0 else { return }
        if seekInFlight {
            pendingSeek = (secs, exact || (pendingSeek?.exact ?? false))
            return
        }
        performSeek(on: player, toSeconds: secs, exact: exact)
    }

    private func performSeek(on player: AVPlayer, toSeconds secs: Double, exact: Bool) {
        seekInFlight = true
        let target = CMTime(seconds: secs, preferredTimescale: 600)
        let tolerance: CMTime = exact ? .zero : .positiveInfinity
        player.seek(to: target, toleranceBefore: tolerance, toleranceAfter: tolerance) { [weak self, weak player] _ in
            Task { @MainActor [weak self, weak player] in
                guard let self, let player, self.player === player else { return }
                if let next = self.pendingSeek {
                    self.pendingSeek = nil
                    self.performSeek(on: player, toSeconds: next.secs, exact: next.exact)
                    return
                }
                self.seekInFlight = false
                if self.resumeAfterScrubSeek {
                    self.resumeAfterScrubSeek = false
                    if !self.isScrubbing && !self.userPaused {
                        self.play()
                    }
                }
            }
        }
    }

    // MARK: CommentTime Integration (gdp-wired ReflexShared.CommentTime laws)

    @discardableResult
    func pauseForComment() -> Int {
        userPaused = true
        pause()
        return Int((currentTime * 1000).rounded())
    }

    func focusComment(_ time: inout CommentTime) {
        guard let id = loadedMediaId else { return }
        let cursor = pauseForComment()
        let target = time.focus(cursor)
        if target != cursor {
            requestCommentSeek(mediaID: id, milliseconds: target)
        }
    }

    func scrubComment(_ time: inout CommentTime, to milliseconds: Int) {
        time.scrub(milliseconds)
        if time.pinned && !userPaused {
            pauseForComment()
        }
    }

    func requestCommentSeek(mediaID: String, milliseconds: Int) {
        pendingCommentSeek = (mediaID, milliseconds)
        if mediaID == loadedMediaId { applyCommentSeek() }
    }

    private func applyCommentSeek() {
        guard let target = pendingCommentSeek, target.id == loadedMediaId else { return }
        userPaused = true
        pause()
        pendingCommentSeek = nil
        seek(toSeconds: Double(target.ms) / 1000)
    }

    private func startDemoClockIfNeeded() {
        demoTimerTask?.cancel()
        demoTimerTask = Task { [weak self] in
            let tickMs = 50
            let step = Double(tickMs) / 1000.0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(tickMs))
                guard !Task.isCancelled, let self, self.isPlaying, self.isDemoMedia else { return }
                let next = self.currentTime + step
                if next >= self.duration {
                    self.currentTime = 0
                    if self.loadedKind == "video" && (self.loopOnEnd || self.holdCurrentStory) {
                        continue
                    } else if self.holdCurrentStory {
                        self.isPlaying = false
                        return
                    } else {
                        self.isPlaying = false
                        self.onEnded?()
                        return
                    }
                } else {
                    self.currentTime = next
                }
            }
        }
    }

    func teardown() {
        demoTimerTask?.cancel()
        demoTimerTask = nil
        if let obs = timeObserver, let player {
            player.removeTimeObserver(obs)
        }
        timeObserver = nil
        if let obs = endObserver {
            NotificationCenter.default.removeObserver(obs)
        }
        endObserver = nil
        player?.pause()
        player = nil
        streamMeter = nil
        isPlaying = false
        userPaused = false
        desiredAutoPlay = false
        isScrubbing = false
        wasPlayingBeforeScrub = false
        seekInFlight = false
        pendingSeek = nil
        resumeAfterScrubSeek = false
        isDemoMedia = false
        currentTime = 0
        duration = 0
        loadedMediaId = nil
        loadedKind = ""
        isLoading = false
        failed = false
        pendingCommentSeek = nil
    }

    deinit {
        demoTimerTask?.cancel()
        if let obs = endObserver {
            NotificationCenter.default.removeObserver(obs)
        }
    }
}

// MARK: - Full-Bleed Reels Media Stage (Carousel + Stories Segmented Bar + Tap Zones)

private struct MobileFeedMediaStage: View {
    let media: [FeedMediaInfo]
    @ObservedObject var store: ReflexMobileStore
    @Binding var slideIndex: Int
    let isActive: Bool
    let paused: Bool
    var dimmed: Bool = false
    let muted: Bool
    let topInset: CGFloat
    let hudHidden: Bool
    let preview: Bool
    let repliedSlides: Set<Int>
    @ObservedObject var controller: MobileReelMediaController
    let onTapCenter: () -> Void
    let onStepSlide: (Int) -> Void

    private var current: FeedMediaInfo? {
        guard !media.isEmpty else { return nil }
        return media[max(0, min(slideIndex, media.count - 1))]
    }

    private var isCinemaSlide: Bool {
        current?.kind == "image" || current?.kind == "video"
    }

    private var storyTaskKey: String {
        "\(slideIndex)-\(media.count)-\(isActive)-\(paused)-\(controller.userPaused)"
    }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                if isCinemaSlide {
                    Color(red: 0.025, green: 0.025, blue: 0.038)
                } else {
                    Color.clear
                }

                if let item = current {
                    let scaleArtwork = preview && (item.path.hasPrefix("demo://") || item.kind == "audio")
                    Group {
                        switch item.kind {
                        case "video":
                            MobileVideoCanvas(media: item, controller: controller, preview: preview)
                        case "audio":
                            MobileAudioCanvas(media: item, controller: controller, dimmed: dimmed)
                        default:
                            MobileImageCanvas(media: item, store: store, preview: preview)
                        }
                    }
                    .id(item.id)
                    // Demo scenes and audio have fixed-size artwork and caption clearance.
                    .frame(height: scaleArtwork ? 740 : nil)
                    .scaleEffect(scaleArtwork ? min(1, geo.size.height / 740) : 1)
                    .frame(width: geo.size.width, height: geo.size.height)
                    .clipped()

                    // Subtle top cinema scrim so Stories bar & floating header stay razor-sharp
                    if isCinemaSlide && !hudHidden {
                        VStack {
                            LinearGradient(
                                colors: [Color.black.opacity(0.46), Color.black.opacity(0.14), .clear],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                            .frame(height: topInset + 96)
                            Spacer()
                        }
                        .allowsHitTesting(false)
                    }

                    // Instagram Stories edge-tap navigation zones (left 26% prev, center play/pause, right 26% next)
                    HStack(spacing: 0) {
                        if media.count > 1 {
                            Color.clear
                                .frame(width: geo.size.width * 0.26)
                                .contentShape(Rectangle())
                                .onTapGesture { onStepSlide(-1) }
                        }
                        Color.clear
                            .frame(maxWidth: .infinity)
                            .contentShape(Rectangle())
                            .onTapGesture { onTapCenter() }
                        if media.count > 1 {
                            Color.clear
                                .frame(width: geo.size.width * 0.26)
                                .contentShape(Rectangle())
                                .onTapGesture { onStepSlide(1) }
                        }
                    }
                    .zIndex(4)

                    // Instagram Stories Segmented Top Progress Bar
                    if media.count > 1 && !hudHidden {
                        VStack(spacing: 0) {
                            MobileStoryProgressBar(
                                count: media.count,
                                activeIndex: slideIndex,
                                controller: controller,
                                isImage: item.kind == "image",
                                repliedSlides: repliedSlides,
                                onDark: isCinemaSlide
                            ) { tapped in
                                MeniscusHaptics.shared.keyTap()
                                controller.clock.imageProgress = 0
                                withAnimation(Motion.micro) { slideIndex = tapped }
                            }
                            .padding(.top, topInset + 6)
                            .padding(.horizontal, MobileReelLayout.inset)
                            Spacer()
                        }
                        .zIndex(8)
                        .transition(.opacity)
                    }
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .onChange(of: slideIndex, initial: true) { _, _ in
            controller.clock.imageProgress = 0
            controller.clearUserPause()
            syncPlayback()
        }
        .onChange(of: isActive) { _, active in
            if !active { controller.clearUserPause() }
            syncPlayback()
        }
        .onChange(of: paused, initial: true) { _, p in
            controller.holdCurrentStory = p
        }
        .onChange(of: muted) { _, m in
            controller.setMuted(m)
        }
        .onChange(of: current?.id) { _, _ in
            syncPlayback()
        }
        .task(id: storyTaskKey) {
            guard media.count > 1,
                  isActive,
                  !paused,
                  !controller.userPaused,
                  current?.kind == "image"
            else { return }
            let tickMs = 50
            let step = (Double(tickMs) / 1000.0) / MobileReelLayout.imageStorySeconds
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(tickMs))
                guard !Task.isCancelled, !controller.userPaused else { return }
                let next = controller.clock.imageProgress + step
                if next >= 1.0 {
                    controller.clock.imageProgress = 0
                    advanceStory()
                    return
                }
                controller.clock.imageProgress = next
            }
        }
        .onDisappear {
            controller.isCardActive = false
            controller.onEnded = nil
            controller.teardown()
        }
    }

    private func advanceStory() {
        guard controller.ownsPlayback, media.count > 1, !paused else { return }
        withAnimation(Motion.micro) {
            slideIndex = (slideIndex + 1) % media.count
        }
    }

    private func syncPlayback() {
        controller.isCardActive = isActive
        guard let item = current else {
            controller.teardown()
            return
        }
        controller.holdCurrentStory = paused
        controller.onEnded = media.count > 1 ? { advanceStory() } : nil

        if item.kind == "video" || item.kind == "audio" {
            guard isActive else {
                if controller.loadedMediaId != nil && controller.loadedMediaId != item.id {
                    controller.teardown()
                } else {
                    controller.pause()
                }
                return
            }
            let shouldAutoPlay = (item.kind == "video" || item.kind == "audio") && (item.id != controller.loadedMediaId || !controller.userPaused)
            controller.prepare(
                media: item,
                store: store,
                autoPlay: shouldAutoPlay,
                muted: muted,
                loopOnEnd: media.count <= 1
            )
        } else if controller.loadedMediaId != nil {
            controller.teardown()
        }
    }
}

// MARK: - Instagram Stories Segmented Progress Bar (2.5pt)

private struct MobileStoryProgressBar: View {
    let count: Int
    let activeIndex: Int
    let controller: MobileReelMediaController
    let isImage: Bool
    let repliedSlides: Set<Int>
    let onDark: Bool
    let onSelect: (Int) -> Void

    var body: some View {
        let activeProgress = isImage ? controller.clock.imageProgress : controller.progress
        HStack(spacing: 4) {
            ForEach(0..<count, id: \.self) { i in
                let fill: Double = i < activeIndex ? 1.0 : (i == activeIndex ? max(0, min(1, activeProgress)) : 0.0)
                let hasNote = repliedSlides.contains(i)
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule()
                            .fill(onDark ? Color.white.opacity(0.30) : Color.primary.opacity(0.16))
                        Capsule()
                            .fill(
                                hasNote
                                    ? Color(red: 0.38, green: 0.62, blue: 1.0)
                                    : (onDark ? Color.white : Color.primary)
                            )
                            .frame(width: geo.size.width * CGFloat(fill))
                    }
                    .overlay(alignment: .leading) {
                        if hasNote && fill < 0.08 {
                            Circle()
                                .fill(Color(red: 0.38, green: 0.62, blue: 1.0))
                                .frame(width: 4.5, height: 4.5)
                        }
                    }
                    .shadow(color: .black.opacity(onDark ? 0.45 : 0), radius: 2, y: 1)
                }
                .frame(height: MobileReelLayout.barHeight)
                .padding(.vertical, MobileReelLayout.barTapPadding)
                .contentShape(Rectangle())
                .onTapGesture { onSelect(i) }
            }
        }
    }
}

// MARK: - Bottom-Edge Hairline Playback Scrubber (2pt -> 5pt on Drag)

private struct MobileReelScrubBar: View {
    @ObservedObject var controller: MobileReelMediaController
    var onDark: Bool = true
    var onScrub: (Int) -> Void
    @State private var dragging = false

    var body: some View {
        GeometryReader { geo in
            let w = max(1, geo.size.width)
            let fill = w * CGFloat(controller.progress)
            let barH: CGFloat = dragging ? 5 : 2

            ZStack(alignment: .bottomLeading) {
                Capsule()
                    .fill(onDark ? Color.white.opacity(dragging ? 0.34 : 0.22) : Color.primary.opacity(dragging ? 0.24 : 0.14))
                    .frame(height: barH)
                Capsule()
                    .fill(onDark ? Color.white.opacity(dragging ? 1.0 : 0.90) : Color.primary.opacity(dragging ? 0.96 : 0.78))
                    .frame(width: max(0, fill), height: barH)
                if dragging {
                    Circle()
                        .fill(onDark ? Color.white : Color.primary)
                        .frame(width: 12, height: 12)
                        .shadow(color: .black.opacity(onDark ? 0.65 : 0.20), radius: 4, y: 1)
                        .offset(x: max(0, min(w - 12, fill - 6)), y: 3.5)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            .padding(.bottom, 3)
            .overlay(alignment: .top) {
                if dragging {
                    Text(controller.timeLabel)
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .monospacedDigit()
                        .foregroundStyle(onDark ? Color.white : Color.primary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 3.5)
                        .background {
                            if onDark { Capsule().fill(Color.black.opacity(0.84)) }
                            else { Capsule().fill(.regularMaterial) }
                        }
                        .overlay(
                            Capsule().strokeBorder(
                                onDark ? Color.white.opacity(0.22) : Color.primary.opacity(0.14),
                                lineWidth: 0.65
                            )
                        )
                        .shadow(color: .black.opacity(onDark ? 0.42 : 0.12), radius: 6, y: 2)
                        .offset(y: -26)
                        .allowsHitTesting(false)
                        .transition(.opacity)
                }
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        if !dragging {
                            MeniscusHaptics.shared.keyTap()
                            withAnimation(Motion.micro) { dragging = true }
                            controller.beginScrub()
                        }
                        guard controller.duration.isFinite, controller.duration > 0 else { return }
                        let fraction = max(0, min(1, Double(value.location.x / w)))
                        onScrub(Int((fraction * controller.duration * 1000).rounded()))
                        controller.scrub(toFraction: fraction)
                    }
                    .onEnded { value in
                        withAnimation(Motion.micro) { dragging = false }
                        let fraction: Double? = (controller.duration.isFinite && controller.duration > 0)
                            ? max(0, min(1, Double(value.location.x / w)))
                            : nil
                        controller.endScrub(atFraction: fraction)
                    }
            )
        }
        .frame(height: 18)
        .animation(Motion.micro, value: dragging)
    }
}

// MARK: - Clean Meniscus Missing-Media Placeholder (Matches frontend/src/ReelMedia.tsx)

private struct MobileMissingMediaPlaceholder: View {
    let kind: String
    let displayPath: String
    let rawPath: String

    private var isVideo: Bool { kind == "video" }
    private var title: String { isVideo ? "Video unavailable" : "Preview unavailable" }
    private var shortName: String { FeedMediaSanitizer.safeBasename(displayPath, fallback: rawPath) }

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [Color(hex: 0x0A0C12), Color(hex: 0x111521), Color(hex: 0x090A0F)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )

            VStack(spacing: 10) {
                ZStack {
                    Circle()
                        .fill(Color.white.opacity(0.08))
                        .frame(width: 54, height: 54)
                        .overlay(
                            Circle().strokeBorder(Color.white.opacity(0.14), lineWidth: 0.75)
                        )
                    Image(systemName: isVideo ? "video.slash" : "photo.badge.exclamationmark")
                        .font(.system(size: 22, weight: .medium))
                        .foregroundStyle(.white.opacity(0.78))
                }

                Text(title)
                    .font(.system(size: 15, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white.opacity(0.92))

                if !shortName.isEmpty {
                    Text(shortName)
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(.white.opacity(0.68))
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color.white.opacity(0.08), in: Capsule())
                }

                Text("The file may have been moved or removed")
                    .font(.system(size: 12))
                    .foregroundStyle(.white.opacity(0.48))
                    .multilineTextAlignment(.center)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 22)
            .frame(maxWidth: 280)
            .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.12), lineWidth: 0.75)
            )
            .padding(.bottom, 190)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(title)\(shortName.isEmpty ? "" : ", \(shortName)")")
    }
}

// MARK: - Media Canvases (Live HDR Video/Image + Dotted AudioOrb + Rich Demo Cinema Canvases)

private struct MobileVideoCanvas: View {
    let media: FeedMediaInfo
    @ObservedObject var controller: MobileReelMediaController
    let preview: Bool

    var body: some View {
        ZStack {
            if media.path.hasPrefix("demo://") {
                DemoCinemaCanvas(path: media.path, controller: controller)
            } else if let player = controller.player, !controller.failed {
                MobileAVPlayerLayerView(player: player, fill: !preview && controller.isPortraitVideo)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if controller.failed {
                MobileMissingMediaPlaceholder(kind: "video", displayPath: media.displayPath, rawPath: media.path)
            } else {
                ProgressView()
                    .tint(.white)
            }
        }
    }
}

private struct MobileImageCanvas: View {
    let media: FeedMediaInfo
    @ObservedObject var store: ReflexMobileStore
    let preview: Bool
    @State private var image: UIImage? = nil
    @State private var failed = false

    private static let cache: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 48
        return c
    }()

    var body: some View {
        GeometryReader { geo in
            if media.path.hasPrefix("demo://") {
                DemoStillVisualCanvas(path: media.path)
                    .frame(width: geo.size.width, height: geo.size.height)
            } else if let image {
                let ratio = image.size.height / max(1, image.size.width)
                let isPortrait = ratio > 1.1
                Image(uiImage: image)
                    .resizable()
                    .allowedDynamicRange(.high)
                    .aspectRatio(contentMode: isPortrait && !preview ? .fill : .fit)
                    .frame(width: geo.size.width, height: geo.size.height)
                    .clipped()
            } else if failed {
                MobileMissingMediaPlaceholder(kind: "image", displayPath: media.displayPath, rawPath: media.path)
                    .frame(width: geo.size.width, height: geo.size.height)
            } else {
                ProgressView()
                    .tint(.white)
                    .frame(width: geo.size.width, height: geo.size.height)
            }
        }
        .task(id: media.id) {
            guard !media.path.hasPrefix("demo://") else { return }
            failed = false
            if let hit = Self.cache.object(forKey: media.id as NSString) {
                image = hit
                return
            }
            guard let baseURL = URL(string: store.serverURLString), !store.serverURLString.isEmpty else {
                failed = true
                return
            }
            let client = ReflexAPIClient(base: baseURL, token: store.serverToken)
            if let data = await client.fetchMedia(path: media.path, machine: media.machine),
               let decoded = UIImage(data: data) {
                Self.cache.setObject(decoded, forKey: media.id as NSString)
                image = decoded
            } else {
                failed = true
            }
        }
    }
}

private struct MobileAudioCanvas: View {
    @State private var level = 0.0
    let media: FeedMediaInfo
    @ObservedObject var controller: MobileReelMediaController
    var dimmed: Bool = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce

    private var extLabel: String {
        let ext = (media.path as NSString).pathExtension.uppercased()
        return ext.isEmpty ? "AUDIO" : "\(ext) · AUDIO"
    }

    private var fileName: String {
        (media.displayPath as NSString).lastPathComponent
    }

    var body: some View {
        GeometryReader { geo in
            let diameter = min(geo.size.width * 0.62, min(230, max(120, geo.size.height * 0.30)))
            ZStack {
                MeniscusPalette.canvasBg(scheme)
                RadialGradient(
                    colors: [Tone.working.opacity(scheme == .dark ? 0.24 : 0.12), .clear],
                    center: UnitPoint(x: 0.5, y: 0.36),
                    startRadius: 12,
                    endRadius: 260
                )

                VStack(spacing: 14) {
                    Text(extLabel)
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .tracking(0.8)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4.5)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                        .overlay(Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.75))

                    let moving = controller.isPlaying && !reduce
                    AudioOrbVisualization(moving: moving, level: level)
                        .task(id: moving) {
                            level = 0
                            guard moving else { return }
                            while !Task.isCancelled {
                                let next = controller.streamMeter?.level ?? 0
                                level += (next - level) * (next > level ? 0.8 : 0.32)
                                try? await Task.sleep(for: .milliseconds(85))
                            }
                        }
                        .frame(width: diameter, height: diameter)

                    VStack(spacing: 4) {
                        Text(fileName)
                            .font(.system(size: 13, weight: .semibold, design: .monospaced))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Text(controller.timeLabel)
                            .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 220)
                .opacity(dimmed ? 0.10 : 1)
                .blur(radius: dimmed ? 6 : 0)
                .animation(Motion.micro, value: dimmed)
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
    }
}

// MARK: - Rich Full-Bleed Demo Cinema Canvases (Video & Still Slides)

private struct DemoCinemaCanvas: View {
    let path: String
    @ObservedObject var controller: MobileReelMediaController
    @Environment(\.accessibilityReduceMotion) private var reduce

    var body: some View {
        GeometryReader { geo in
            let compactHeight = geo.size.height < 740
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !controller.isPlaying || reduce)) { _ in
                let progress = controller.progress
                let angle = progress * 2 * .pi
                if path == "demo://voxl-hdr-stream" {
                    voxlStreamScene(angle: angle, progress: progress, compactHeight: compactHeight)
                } else {
                    keydeckClamshellScene(angle: angle, progress: progress, compactHeight: compactHeight)
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
    }

    private func keydeckClamshellScene(angle: Double, progress: Double, compactHeight: Bool) -> some View {
        let keys = ["⌘", "Q", "W", "E", "R", "T", "Y", "U", "I", "O"]
        let activeIdx = Int(progress * 24) % keys.count

        return ZStack {
            LinearGradient(
                colors: [Color(hex: 0x070B16), Color(hex: 0x101C36), Color(hex: 0x0D1026), Color(hex: 0x05060B)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )

            Circle()
                .fill(Tone.working.opacity(0.36))
                .frame(width: 280, height: 280)
                .blur(radius: 68)
                .offset(x: cos(angle) * 70, y: -120 + sin(angle) * 40)

            Circle()
                .fill(Tone.route.opacity(0.24))
                .frame(width: 240, height: 240)
                .blur(radius: 64)
                .offset(x: -cos(angle) * 65, y: 20 + sin(angle * 1.5) * 35)

            VStack(spacing: 16) {
                HStack(spacing: 6) {
                    Circle().fill(Tone.done).frame(width: 7, height: 7)
                    Text("REC · HDR 60 FPS · iPHONE DUO 90°")
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .tracking(0.8)
                        .foregroundStyle(.white.opacity(0.88))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .background(Color.black.opacity(0.45), in: Capsule())
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.18), lineWidth: 0.7))

                // Stylized 90° Clamshell Mac Terminal + 14pt Hinge + LED Backlit KeyDeck
                VStack(spacing: 0) {
                    // Top display half: live terminal frame
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 5) {
                            Circle().fill(Color(hex: 0xFF5F57)).frame(width: 7, height: 7)
                            Circle().fill(Color(hex: 0xFEBC2E)).frame(width: 7, height: 7)
                            Circle().fill(Color(hex: 0x28C840)).frame(width: 7, height: 7)
                            Spacer()
                            Text("claude[tom] · reflex")
                                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                .foregroundStyle(.white.opacity(0.7))
                        }
                        Text("$ reflex duo --posture clamshell")
                            .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                            .foregroundStyle(Color(hex: 0x7DCFFF))
                        Text("✓ 6-row Meniscus LED KeyDeck armed")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(Color(hex: 0x9ECE6A))
                        Text("✓ 14pt crease dead-zone locked (95°)")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(Color(hex: 0x9ECE6A))
                        Text("❯ streaming Mac Studio @ 1120×700 HiDPI")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(.white.opacity(0.85))
                    }
                    .padding(14)
                    .frame(maxWidth: 288, alignment: .leading)
                    .background(Color(hex: 0x0B0E18).opacity(0.92), in: UnevenRoundedRectangle(topLeadingRadius: 16, topTrailingRadius: 16))
                    .overlay(
                        UnevenRoundedRectangle(topLeadingRadius: 16, topTrailingRadius: 16)
                            .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.8)
                    )

                    // 14pt Hardware Hinge Crease Dead-Zone
                    HStack(spacing: 6) {
                        Capsule().fill(Tone.working.opacity(0.65)).frame(width: 28, height: 2.5)
                        Text("14pt HINGE CREASE")
                            .font(.system(size: 8.5, weight: .bold, design: .monospaced))
                            .foregroundStyle(.white.opacity(0.55))
                        Capsule().fill(Tone.working.opacity(0.65)).frame(width: 28, height: 2.5)
                    }
                    .frame(maxWidth: 288)
                    .frame(height: 18)
                    .background(Color.black.opacity(0.72))

                    // Bottom half: Etched-glass LED KeyDeck
                    VStack(spacing: 5) {
                        HStack(spacing: 4) {
                            ForEach(Array(keys.enumerated()), id: \.offset) { idx, ch in
                                let lit = idx == activeIdx
                                Text(ch)
                                    .font(.system(size: 11, weight: .bold, design: .rounded))
                                    .foregroundStyle(.white)
                                    .frame(width: 23, height: 26)
                                    .background(
                                        lit ? Tone.keyPressedGlow : Color.white.opacity(0.11),
                                        in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                                            .strokeBorder(lit ? Color.white.opacity(0.6) : Color.white.opacity(0.12), lineWidth: 0.6)
                                    )
                                    .shadow(color: lit ? Tone.keyPressedGlow.opacity(0.9) : .clear, radius: 10)
                            }
                        }
                        HStack(spacing: 4) {
                            RoundedRectangle(cornerRadius: 6).fill(Color.white.opacity(0.09)).frame(width: 44, height: 22)
                            RoundedRectangle(cornerRadius: 6).fill(Color.white.opacity(0.12)).frame(height: 22)
                            RoundedRectangle(cornerRadius: 6).fill(Tone.working.opacity(0.45)).frame(width: 54, height: 22)
                        }
                    }
                    .padding(11)
                    .frame(maxWidth: 288)
                    .background(Color(hex: 0x141824).opacity(0.88), in: UnevenRoundedRectangle(bottomLeadingRadius: 16, bottomTrailingRadius: 16))
                    .overlay(
                        UnevenRoundedRectangle(bottomLeadingRadius: 16, bottomTrailingRadius: 16)
                            .strokeBorder(Color.white.opacity(0.16), lineWidth: 0.8)
                    )
                }
                .shadow(color: .black.opacity(0.55), radius: 24, y: 12)
            }
            .scaleEffect(compactHeight ? 0.80 : 1.0, anchor: .center)
            .padding(.horizontal, 20)
            .padding(.bottom, compactHeight ? 275 : 255)
        }
    }

    private func voxlStreamScene(angle: Double, progress: Double, compactHeight: Bool) -> some View {
        ZStack {
            LinearGradient(
                colors: [Color(hex: 0x061019), Color(hex: 0x0E1F34), Color(hex: 0x161433), Color(hex: 0x06070B)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )

            Circle()
                .fill(Tone.remote.opacity(0.32))
                .frame(width: 280, height: 280)
                .blur(radius: 66)
                .offset(x: sin(angle) * 65, y: -110 + cos(angle) * 35)

            VStack(spacing: 14) {
                HStack(spacing: 8) {
                    Text("VOXL P3 HDR")
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .foregroundStyle(Tone.done)
                    Text("·")
                        .foregroundStyle(.white.opacity(0.4))
                    Text("60 FPS")
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .foregroundStyle(.white)
                    Text("·")
                        .foregroundStyle(.white.opacity(0.4))
                    Text("11.4 ms")
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(Color(hex: 0x7DCFFF))
                }
                .padding(.horizontal, 13)
                .padding(.vertical, 6)
                .background(Color.black.opacity(0.52), in: Capsule())
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.20), lineWidth: 0.7))

                // Stylized Remote Mac Studio HDR Display Frame
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Label("Mac Studio · M4 Ultra", systemImage: "desktopcomputer")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.white)
                        Spacer()
                        Text("1280×800 @2×")
                            .font(.system(size: 10, weight: .medium, design: .monospaced))
                            .foregroundStyle(.white.opacity(0.65))
                    }

                    // Live frame-time waveform bars
                    HStack(alignment: .bottom, spacing: 4) {
                        ForEach(0..<22, id: \.self) { idx in
                            let h = 16 + 26 * abs(sin(angle * 2 + Double(idx) * 0.45))
                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                .fill(idx % 5 == 0 ? Tone.done : Tone.working.opacity(0.82))
                                .frame(maxWidth: .infinity)
                                .frame(height: h)
                        }
                    }
                    .frame(height: 46, alignment: .bottom)

                    HStack(spacing: 8) {
                        Capsule().fill(Color.white.opacity(0.14)).frame(height: 6)
                            .overlay(alignment: .leading) {
                                GeometryReader { g in
                                    Capsule().fill(Tone.done).frame(width: g.size.width * CGFloat(progress))
                                }
                            }
                        Text("250ms DEBOUNCE")
                            .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                            .foregroundStyle(.white.opacity(0.75))
                    }
                }
                .padding(16)
                .frame(maxWidth: 288)
                .background(Color.black.opacity(0.58), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.8)
                )
                .shadow(color: .black.opacity(0.45), radius: 22, y: 10)
            }
            .scaleEffect(compactHeight ? 0.84 : 1.0, anchor: .center)
            .padding(.horizontal, 20)
            .padding(.bottom, compactHeight ? 260 : 235)
        }
    }
}

private struct DemoStillVisualCanvas: View {
    let path: String

    var body: some View {
        switch path {
        case "demo://duo-unfolded-shot":
            duoUnfoldedStill
        case "demo://meniscus-tokens-shot":
            meniscusTokensStill
        default:
            hingeTelemetryStill
        }
    }

    private var duoUnfoldedStill: some View {
        ZStack {
            LinearGradient(
                colors: [Color(hex: 0x0B1020), Color(hex: 0x172544), Color(hex: 0x0A0D18)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            VStack(spacing: 16) {
                Text("UNFOLDED 7.6\" · 3-CAPSULE LIQUID GLASS HUD")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundStyle(.white.opacity(0.8))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 5)
                    .background(Color.black.opacity(0.45), in: Capsule())

                HStack(spacing: 10) {
                    // Left Agent Rail mockup
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(["claude[tom]", "codex[work]", "agy[mono]"], id: \.self) { name in
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(name.hasPrefix("codex") ? Tone.blocked : Tone.working)
                                    .frame(width: 6, height: 6)
                                Text(name)
                                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                    .foregroundStyle(.white.opacity(0.9))
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 6)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                        }
                    }
                    .padding(10)
                    .frame(width: 112)
                    .background(Color.black.opacity(0.42), in: RoundedRectangle(cornerRadius: 14))

                    // Right Remote Desktop mockup
                    VStack(spacing: 12) {
                        Spacer()
                        Image(systemName: "macwindow.on.rectangle")
                            .font(.system(size: 32, weight: .light))
                            .foregroundStyle(Color(hex: 0x7DCFFF))
                        Text("Mac Studio Live")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.white)
                        Spacer()
                        HStack(spacing: 6) {
                            ForEach(["Trackpad", "Keys", "100%"], id: \.self) { chip in
                                Text(chip)
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .background(Color.white.opacity(0.16), in: Capsule())
                            }
                        }
                    }
                    .padding(12)
                    .frame(width: 172, height: 156)
                    .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14))
                }
                .overlay(
                    RoundedRectangle(cornerRadius: 18)
                        .strokeBorder(Color.white.opacity(0.16), lineWidth: 0.8)
                        .padding(-8)
                )
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 235)
        }
    }

    private var meniscusTokensStill: some View {
        let swatches: [(String, String, Color)] = [
            ("Working", "#5C8CFF", Tone.working),
            ("Blocked", "#FFB021", Tone.blocked),
            ("Done", "#40D187", Tone.done),
            ("Mic Live", "#FF8A2B", Tone.micLive),
            ("LED Glow", "#3B82F6", Tone.keyPressedGlow),
        ]
        return ZStack {
            LinearGradient(
                colors: [Color(hex: 0x0A0B10), Color(hex: 0x131624), Color(hex: 0x08090E)],
                startPoint: .top,
                endPoint: .bottom
            )
            VStack(spacing: 14) {
                Text("MENISCUS × NIMVO · RUST CANONICAL TOKENS")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundStyle(.white.opacity(0.78))

                VStack(spacing: 8) {
                    ForEach(swatches, id: \.0) { name, hex, color in
                        HStack(spacing: 12) {
                            Circle()
                                .fill(color)
                                .frame(width: 18, height: 18)
                                .shadow(color: color.opacity(0.7), radius: 6)
                            Text(name)
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(.white)
                            Spacer()
                            Text(hex)
                                .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                .foregroundStyle(.white.opacity(0.72))
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(color.opacity(0.28), lineWidth: 0.7)
                        )
                    }
                }
                .frame(maxWidth: 276)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 235)
        }
    }

    private var hingeTelemetryStill: some View {
        ZStack {
            LinearGradient(
                colors: [Color(hex: 0x07101B), Color(hex: 0x111932), Color(hex: 0x080A12)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            VStack(spacing: 14) {
                Text("HINGE TELEMETRY · 5-POSTURE HYSTERESIS")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundStyle(.white.opacity(0.82))

                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("0° Cover")
                        Spacer()
                        Text("65°–135° Clamshell")
                            .foregroundStyle(Tone.working)
                        Spacer()
                        Text("180° Flat")
                    }
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.white.opacity(0.75))

                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Color.white.opacity(0.12)).frame(height: 10)
                            Capsule()
                                .fill(Tone.working)
                                .frame(width: g.size.width * 0.42, height: 10)
                                .offset(x: g.size.width * 0.32)
                        }
                    }
                    .frame(height: 12)

                    Text("250ms debounce · 14pt crease guard · ±5° anti-flicker")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(Tone.done)
                }
                .padding(16)
                .frame(maxWidth: 290)
                .background(Color.black.opacity(0.46), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.75)
                )
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 235)
        }
    }
}

// MARK: - Native UIKit AVPlayerLayer Host

private struct MobileAVPlayerLayerView: UIViewRepresentable {
    let player: AVPlayer
    let fill: Bool

    func makeUIView(context: Context) -> PlayerContainerView {
        let v = PlayerContainerView()
        v.playerLayer.player = player
        v.playerLayer.videoGravity = fill ? .resizeAspectFill : .resizeAspect
        return v
    }

    func updateUIView(_ uiView: PlayerContainerView, context: Context) {
        let want: AVLayerVideoGravity = fill ? .resizeAspectFill : .resizeAspect
        if uiView.playerLayer.videoGravity != want {
            uiView.playerLayer.videoGravity = want
        }
        if uiView.playerLayer.player !== player {
            uiView.playerLayer.player = player
        }
    }

    final class PlayerContainerView: UIView {
        override static var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}

// MARK: - Full-Bleed Paging ScrollView Safe-Area Inset Disabler

/// Disables UIKit's automatic safe-area contentInset adjustment on the enclosing vertical
/// `ReelPager` UIScrollView so edge-to-edge full-bleed reels start cleanly at y = 0 behind the
/// Dynamic Island and snap with exact full-screen page height.
private struct PagingScrollInsetDisabler: UIViewRepresentable {
    func makeUIView(context: Context) -> ProbeView { ProbeView() }
    func updateUIView(_ uiView: ProbeView, context: Context) { uiView.configureParentScrollView() }

    final class ProbeView: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            configureParentScrollView()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            configureParentScrollView()
        }

        func configureParentScrollView() {
            var cursor = superview
            while let view = cursor {
                if let scroll = view as? UIScrollView {
                    if scroll.contentInsetAdjustmentBehavior != .never {
                        scroll.contentInsetAdjustmentBehavior = .never
                        scroll.contentInset = .zero
                        scroll.scrollIndicatorInsets = .zero
                    }
                    return
                }
                cursor = view.superview
            }
        }
    }
}

// MARK: - Formatting Helpers

private func relativeAgo(_ tsMs: Int, nowMs: Int) -> String {
    let s = max(0, (nowMs - tsMs) / 1000)
    if s < 5 { return "now" }
    if s < 60 { return "\(s)s" }
    if s < 3600 { return "\(s / 60)m" }
    if s < 86400 { return "\(s / 3600)h" }
    return "\(s / 86400)d"
}

private func replyStoryReferenceLabel(_ reply: FeedReplyInfo) -> String? {
    var bits: [String] = []
    if let ms = reply.mediaTimeMs {
        bits.append(MobileReelMediaController.format(Double(ms) / 1000))
    }
    if let idx = reply.mediaIndex {
        bits.append(reply.mediaCount.map { "\(idx)/\($0)" } ?? "#\(idx)")
    }
    if let disp = reply.mediaDisplayPath, !disp.isEmpty {
        bits.append((disp as NSString).lastPathComponent)
    }
    return bits.isEmpty ? nil : bits.joined(separator: " · ")
}
#endif
