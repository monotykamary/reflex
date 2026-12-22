import AVFoundation
import ReflexShared
import SwiftUI

// Inbox / Feed / Reels Screen — powered by ReflexShared's ReelPager, ReelNavigation,
// FeedMarkdownView, FeedCaption, CommentTime, plus native AVPlayerLayer HDR video playback.

public struct FeedReelsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    public var onOpenAgentPane: (String) -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var currentID: String? = nil
    @State private var replyDrafts: [String: String] = [:]
    @State private var commentTimers: [String: CommentTime] = [:]

    public init(store: ReflexMobileStore, onOpenAgentPane: @escaping (String) -> Void) {
        self.store = store
        self.onOpenAgentPane = onOpenAgentPane
    }

    private var posts: [FeedPostInfo] { store.feed.posts }

    private var currentIndex: Int {
        guard let currentID, let idx = posts.firstIndex(where: { $0.id == currentID }) else { return 0 }
        return idx
    }

    public var body: some View {
        GeometryReader { geo in
            let w = max(300, geo.size.width)
            let h = max(460, (geo.size.height - 74).rounded())

            ZStack(alignment: .top) {
                MeniscusPalette.canvasBg(scheme).ignoresSafeArea()

                if posts.isEmpty {
                    ReelPlaceholder()
                        .padding(20)
                        .padding(.top, 56)
                } else {
                    ScrollViewReader { proxy in
                        ReelPager(
                            items: posts,
                            width: w,
                            height: h,
                            position: $currentID,
                            shown: true,
                            proxy: proxy
                        ) { post, nearby in
                            if nearby {
                                FeedReelCardView(
                                    post: post,
                                    store: store,
                                    draft: Binding(
                                        get: { replyDrafts[post.id] ?? "" },
                                        set: { replyDrafts[post.id] = $0 }
                                    ),
                                    onOpenAuthor: {
                                        if !post.authorPane.isEmpty {
                                            onOpenAgentPane(post.authorPane)
                                        }
                                    },
                                    onSendReply: { text, choice in
                                        store.replyToFeed(post: post, body: text, choiceKey: choice, resolve: choice != nil)
                                        replyDrafts[post.id] = ""
                                    }
                                )
                                .frame(width: w, height: h)
                            }
                        }
                    }
                }

                // Floating Reel Header with ReflexShared.ReelNavigation
                HStack {
                    Text("For You")
                        .font(.system(size: 16, weight: .bold, design: .rounded))
                        .padding(.horizontal, 12)
                        .frame(height: 30)
                        .background(ReelHeaderStyle.background, in: Capsule())

                    Spacer()

                    ReelNavigation(
                        index: currentIndex,
                        count: posts.count,
                        scrollToTop: {
                            currentID = posts.first?.id
                        },
                        step: { delta in
                            let target = max(0, min(posts.count - 1, currentIndex + delta))
                            if posts.indices.contains(target) {
                                currentID = posts[target].id
                            }
                        }
                    )
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
            }
            .onAppear {
                if currentID == nil { currentID = posts.first?.id }
            }
        }
    }
}

// MARK: - Single Reel Card

private struct FeedReelCardView: View {
    let post: FeedPostInfo
    @ObservedObject var store: ReflexMobileStore
    @Binding var draft: String
    let onOpenAuthor: () -> Void
    let onSendReply: (String, String?) -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var expandedCaption = false

    private var hasVideo: Bool {
        post.visualMedia.contains { $0.kind == "video" }
    }

    var body: some View {
        let copy = FeedMarkdown.reelCopy(title: post.title, body: post.body, source: post.source)

        VStack(alignment: .leading, spacing: 12) {
            Spacer().frame(height: 40)

            // Optional Native AVPlayerLayer HDR Video Cinema Card
            if let media = post.visualMedia.first, media.kind == "video" {
                ReelMediaCinemaCard(media: media, store: store)
                    .frame(height: 205)
            }

            // Author header + Open Terminal action
            HStack(spacing: 10) {
                AgentBead(status: post.needsAnswer == true ? "blocked" : (post.status == "resolved" ? "done" : "working"), size: 9)
                VStack(alignment: .leading, spacing: 1) {
                    Text(post.authorName)
                        .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                    Text("\(post.project) · \(post.machine)")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button(action: onOpenAuthor) {
                    Label("Terminal", systemImage: "terminal")
                        .font(.system(size: 11.5, weight: .semibold))
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(Color.primary.opacity(0.08), in: Capsule())
                }
                .buttonStyle(Pressable())
            }

            // Markdown Body inside ReflexShared.ReelPostContent
            ReelPostContent {
                VStack(alignment: .leading, spacing: 8) {
                    if !copy.title.isEmpty {
                        Text(FeedMarkdown.inline(copy.title, fontSize: 15, baseBold: true, onDark: scheme == .dark))
                            .font(.system(size: 15, weight: .semibold))
                    }
                    if !copy.body.isEmpty {
                        FeedMarkdownView(text: copy.body, fontSize: FeedMarkdown.bodyFontSize, onDark: scheme == .dark)
                    }

                    // Interactive Decision Options
                    if !post.options.isEmpty {
                        VStack(spacing: 7) {
                            ForEach(post.options) { opt in
                                let picked = post.selectedOption?.key == opt.key
                                Button {
                                    onSendReply(opt.label, opt.key)
                                } label: {
                                    HStack(spacing: 10) {
                                        KeyCap(key: opt.key, tint: picked ? Tone.done : Tone.working)
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text(opt.label)
                                                .font(.system(size: 13.5, weight: .semibold))
                                                .foregroundStyle(.primary)
                                            if let detail = opt.detail, !detail.isEmpty {
                                                Text(detail)
                                                    .font(.system(size: 11.5))
                                                    .foregroundStyle(.secondary)
                                            }
                                        }
                                        Spacer()
                                        if picked {
                                            Image(systemName: "checkmark.circle.fill")
                                                .foregroundStyle(Tone.done)
                                        }
                                    }
                                    .padding(11)
                                    .background(
                                        (picked ? Tone.done.opacity(0.16) : Color.primary.opacity(0.06)),
                                        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    )
                                }
                                .buttonStyle(Pressable())
                            }
                        }
                        .padding(.top, 4)
                    }

                    // Existing Replies
                    if !post.replies.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(post.replies) { rep in
                                HStack(alignment: .top, spacing: 8) {
                                    Text(rep.authorLabel)
                                        .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                                        .foregroundStyle(rep.author == "user" ? Tone.done : Tone.working)
                                    Text(rep.body)
                                        .font(.system(size: 12.5))
                                        .foregroundStyle(.secondary)
                                }
                                .padding(9)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            }
                        }
                        .padding(.top, 4)
                    }
                }
            }
            .frame(maxHeight: .infinity, alignment: .top)

            // Fixed Bottom Reply Composer
            HStack(spacing: 8) {
                TextField("Reply to \(post.authorName)…", text: $draft)
                    .font(.system(size: 14))
                    .textFieldStyle(.plain)
                    .padding(.horizontal, 14)
                    .frame(height: 40)
                    .background(Color.primary.opacity(0.07), in: Capsule())

                Button {
                    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !text.isEmpty else { return }
                    onSendReply(text, nil)
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 38, height: 38)
                        .background(Tone.working, in: Circle())
                }
                .buttonStyle(Pressable())
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(16)
        .meniscusContentCard(radius: 22)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }
}

// MARK: - Native AVPlayerLayer HDR Video Cinema Card

private struct ReelMediaCinemaCard: View {
    let media: FeedMediaInfo
    @ObservedObject var store: ReflexMobileStore
    @State private var playing = true

    var body: some View {
        ZStack {
            if media.path.hasPrefix("demo://") {
                // Procedural animated HDR cinema preview for Demo Mode
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { ctx in
                    let p = Loop.phase(ctx.date, period: 6.0)
                    ZStack {
                        LinearGradient(
                            colors: [Color(hex: 0x0E172A), Color(hex: 0x1E293B), Color(hex: 0x1E1B4B)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                        Circle()
                            .fill(Tone.working.opacity(0.32))
                            .frame(width: 180, height: 180)
                            .blur(radius: 36)
                            .offset(x: cos(p * 2 * .pi) * 60, y: sin(p * 2 * .pi) * 28)

                        VStack(spacing: 10) {
                            HStack(spacing: 8) {
                                Image(systemName: "laptopcomputer")
                                    .font(.system(size: 26, weight: .semibold))
                                    .foregroundStyle(.white)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("iPhone Duo 90° Clamshell Capture")
                                        .font(.system(size: 14, weight: .bold))
                                        .foregroundStyle(.white)
                                    Text("HDR · 60 fps · AVPlayerLayer")
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(.white.opacity(0.7))
                                }
                            }
                            // Animated mini-keycap LED shimmer
                            HStack(spacing: 4) {
                                ForEach(["⌘", "Q", "W", "E", "R", "T", "Y"], id: \.self) { ch in
                                    let active = Int(p * 7) % 7 == ["⌘", "Q", "W", "E", "R", "T", "Y"].firstIndex(of: ch)
                                    Text(ch)
                                        .font(.system(size: 11, weight: .bold, design: .rounded))
                                        .foregroundStyle(.white)
                                        .frame(width: 24, height: 24)
                                        .background(active ? Tone.keyPressedGlow : Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                        .shadow(color: active ? Tone.keyPressedGlow : .clear, radius: 8)
                                }
                            }
                        }
                    }
                }
            } else if let url = URL(string: store.serverURLString)?
                .appendingPathComponent("api/media") {
                AVPlayerLayerView(url: url, token: store.serverToken, playing: playing)
            }

            VStack {
                HStack {
                    Text(media.displayPath)
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(.black.opacity(0.55), in: Capsule())
                    Spacer()
                    Button {
                        playing.toggle()
                    } label: {
                        Image(systemName: playing ? "pause.fill" : "play.fill")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 28, height: 28)
                            .background(.black.opacity(0.55), in: Circle())
                    }
                }
                Spacer()
            }
            .padding(10)
        }
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}

/// Native UIKit AVPlayerLayer wrapper supporting HDR playback and Bearer auth headers.
private struct AVPlayerLayerView: UIViewRepresentable {
    let url: URL
    let token: String
    let playing: Bool

    func makeUIView(context: Context) -> PlayerContainerView {
        let v = PlayerContainerView()
        let headers = token.isEmpty ? [:] : ["Authorization": "Bearer \(token)"]
        let asset = AVURLAsset(url: url, options: ["AVURLAssetHTTPHeaderFieldsKey": headers])
        let item = AVPlayerItem(asset: asset)
        let player = AVPlayer(playerItem: item)
        player.isMuted = false
        v.playerLayer.player = player
        v.playerLayer.videoGravity = .resizeAspectFill
        if playing { player.play() }
        return v
    }

    func updateUIView(_ uiView: PlayerContainerView, context: Context) {
        if playing {
            uiView.playerLayer.player?.play()
        } else {
            uiView.playerLayer.player?.pause()
        }
    }

    final class PlayerContainerView: UIView {
        override static var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}
