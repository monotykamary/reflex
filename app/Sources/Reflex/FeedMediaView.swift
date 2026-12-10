import AppKit
import AVFoundation
import AVKit
import SwiftUI

// TikTok / Instagram Reels full-bleed media previews for Reflex's Desktop For You feed.
// Supports local and remote images, videos (auto-play + loop + passthrough scroll),
// audio tracks (animated equalizer + scrubber + timecode), and dedicated native
// fullscreen playback that hides the floating Inbox and edge rail cleanly.

@MainActor
final class MediaCache {
    static let shared = MediaCache()
    private var images: [String: NSImage] = [:]
    private var localFiles: [String: URL] = [:]

    func cachedImage(for key: String) -> NSImage? { images[key] }

    func loadImage(_ media: FeedMediaInfo) async -> NSImage? {
        if let hit = images[media.id] { return hit }
        let img: NSImage?
        if media.machine.isEmpty {
            let path = media.path
            img = await Blocking.run { NSImage(contentsOfFile: path) }
        } else if let data = await Client.local.fetchMedia(path: media.path, machine: media.machine) {
            img = NSImage(data: data)
        } else {
            img = nil
        }
        if let img {
            if images.count > 48 { images.removeAll() }
            images[media.id] = img
        }
        return img
    }

    func resolvePlayableURL(_ media: FeedMediaInfo) async -> URL? {
        if media.machine.isEmpty {
            guard FileManager.default.fileExists(atPath: media.path) else { return nil }
            return URL(fileURLWithPath: media.path)
        }
        if let cached = localFiles[media.id], FileManager.default.fileExists(atPath: cached.path) {
            return cached
        }
        guard let data = await Client.local.fetchMedia(path: media.path, machine: media.machine) else { return nil }
        let ext = (media.path as NSString).pathExtension
        let safeExt = ext.isEmpty ? (media.kind == "audio" ? "mp3" : "mp4") : ext
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("reflex-feed-media", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let hash = media.id.utf8.reduce(UInt64(1469598103934665603)) { ($0 ^ UInt64($1)) &* 1099511628211 }
        let out = dir.appendingPathComponent(String(format: "%016llx.%@", hash, safeExt))
        do {
            try data.write(to: out, options: .atomic)
            localFiles[media.id] = out
            return out
        } catch {
            return nil
        }
    }
}

// MARK: - Dedicated Fullscreen Video Window (instant, Esc-dismissible, hides Inbox & rail)

@MainActor
final class FullscreenVideoPresenter: NSObject, NSWindowDelegate {
    static let shared = FullscreenVideoPresenter()

    private var window: FullscreenMediaWindow?
    private var player: AVPlayer?
    private var onClose: ((Double) -> Void)?

    func present(url: URL, title: String, startSeconds: Double, muted: Bool, onClose: @escaping (Double) -> Void) {
        dismiss()
        self.onClose = onClose
        let p = AVPlayer(url: url)
        p.isMuted = muted
        if startSeconds > 0.1 {
            p.seek(to: CMTime(seconds: startSeconds, preferredTimescale: 600))
        }
        self.player = p

        let screen = NSScreen.main ?? NSScreen.screens.first
        let frame = screen?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let w = FullscreenMediaWindow(
            contentRect: frame,
            styleMask: [.borderless, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        w.backgroundColor = .black
        w.isOpaque = true
        w.hasShadow = false
        w.level = .floating
        w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        w.delegate = self
        w.onEscape = { [weak self] in self?.dismiss() }

        let root = FullscreenVideoSheet(player: p, title: title) { [weak self] in
            self?.dismiss()
        }
        w.contentView = NSHostingView(rootView: root)
        self.window = w

        InboxModel.shared.videoFullScreen = true
        w.makeKeyAndOrderFront(nil)
        p.play()
    }

    func dismiss() {
        let resumeAt = player?.currentTime().seconds ?? 0
        let cb = onClose
        onClose = nil
        player?.pause()
        player = nil
        if let w = window {
            window = nil
            w.delegate = nil
            w.orderOut(nil)
        }
        if InboxModel.shared.videoFullScreen {
            InboxModel.shared.videoFullScreen = false
        }
        if let cb, resumeAt.isFinite {
            cb(resumeAt)
        }
    }

    func windowWillClose(_ notification: Notification) {
        dismiss()
    }
}

private final class FullscreenMediaWindow: NSWindow {
    var onEscape: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { // Escape
            onEscape?()
            return
        }
        super.keyDown(with: event)
    }
}

private struct FullscreenVideoSheet: View {
    let player: AVPlayer
    let title: String
    let close: () -> Void

    var body: some View {
        ZStack(alignment: .top) {
            Color.black.ignoresSafeArea()
            FullscreenAVPlayerRepresentable(player: player)
                .ignoresSafeArea()
            HStack(spacing: 10) {
                Text(title)
                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                    .foregroundStyle(.white.opacity(0.85))
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(.black.opacity(0.55), in: Capsule())
                Spacer()
                Button(action: close) {
                    HStack(spacing: 5) {
                        Image(systemName: "xmark")
                            .font(.system(size: 11, weight: .bold))
                        Text("Esc")
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(.white.opacity(0.16), in: Capsule())
                    .overlay(Capsule().strokeBorder(.white.opacity(0.24), lineWidth: 0.75))
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 20)
            .padding(.top, 18)
        }
    }
}

private struct FullscreenAVPlayerRepresentable: NSViewRepresentable {
    let player: AVPlayer

    func makeNSView(context: Context) -> AVPlayerView {
        let v = AVPlayerView()
        v.controlsStyle = .floating
        v.showsFullScreenToggleButton = false
        v.videoGravity = .resizeAspect
        v.player = player
        return v
    }

    func updateNSView(_ v: AVPlayerView, context: Context) {
        if v.player !== player { v.player = player }
    }
}

// MARK: - Per-Reel Playable Media Controller (Video + Audio)

@MainActor
final class ReelMediaController: ObservableObject {
    @Published var player: AVPlayer?
    @Published var isPlaying = false
    @Published var currentTime: Double = 0
    @Published var duration: Double = 0
    @Published var isPortraitVideo = false
    @Published var failed = false
    @Published var isLoading = false

    private(set) var loadedMediaId: String?
    private(set) var loadedURL: URL?
    private(set) var loadedKind: String = ""
    var onEnded: (() -> Void)?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var loadTask: Task<Void, Never>?

    var progress: Double {
        guard duration.isFinite, duration > 0.05 else { return 0 }
        return max(0, min(1, currentTime / duration))
    }

    var timeLabel: String {
        "\(Self.format(currentTime)) / \(Self.format(duration))"
    }

    static func format(_ sec: Double) -> String {
        guard sec.isFinite, sec >= 0 else { return "--:--" }
        let s = Int(sec.rounded(.down))
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    func prepare(media: FeedMediaInfo, autoPlay: Bool, muted: Bool, loopOnEnd: Bool = true) {
        if loadedMediaId == media.id, let p = player {
            p.isMuted = muted
            if autoPlay && media.kind == "video" {
                play()
            } else if !autoPlay {
                pause()
            }
            return
        }
        teardown()
        loadedMediaId = media.id
        loadedKind = media.kind
        isLoading = true
        failed = false

        loadTask = Task { [weak self] in
            guard let self else { return }
            let url = await MediaCache.shared.resolvePlayableURL(media)
            guard !Task.isCancelled, self.loadedMediaId == media.id else { return }
            self.isLoading = false
            guard let url else {
                self.failed = true
                return
            }
            self.loadedURL = url
            let item = AVPlayerItem(url: url)
            let p = AVPlayer(playerItem: item)
            p.isMuted = muted
            p.actionAtItemEnd = .none
            self.player = p

            if let dur = try? await item.asset.load(.duration) {
                let s = dur.seconds
                if s.isFinite && s > 0 { self.duration = s }
            }
            if media.kind == "video",
               let track = try? await item.asset.loadTracks(withMediaType: .video).first,
               let natural = try? await track.load(.naturalSize),
               let tx = try? await track.load(.preferredTransform) {
                let transformed = natural.applying(tx)
                let w = abs(transformed.width)
                let h = abs(transformed.height)
                if w > 0 && h > 0 {
                    self.isPortraitVideo = h > w * 1.05
                }
            }
            guard !Task.isCancelled, self.player === p else { return }

            self.timeObserver = p.addPeriodicTimeObserver(
                forInterval: CMTime(seconds: 0.08, preferredTimescale: 600),
                queue: .main
            ) { [weak self] t in
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let secs = t.seconds
                    if secs.isFinite && secs >= 0 { self.currentTime = secs }
                    if let d = p.currentItem?.duration.seconds, d.isFinite && d > 0 {
                        self.duration = d
                    }
                    self.isPlaying = p.rate > 0.01
                }
            }

            let shouldLoop = media.kind == "video" && loopOnEnd
            self.endObserver = NotificationCenter.default.addObserver(
                forName: .AVPlayerItemDidPlayToEndTime,
                object: item,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, let pl = self.player else { return }
                    pl.seek(to: .zero)
                    if shouldLoop {
                        pl.play()
                        self.isPlaying = true
                    } else {
                        pl.pause()
                        self.isPlaying = false
                        self.currentTime = 0
                        self.onEnded?()
                    }
                }
            }

            if autoPlay && media.kind == "video" {
                p.play()
                self.isPlaying = true
            }
        }
    }

    func play() {
        guard let p = player else { return }
        p.play()
        isPlaying = true
    }

    func pause() {
        player?.pause()
        isPlaying = false
    }

    func togglePlay() {
        if isPlaying {
            pause()
        } else {
            if loadedKind == "audio" {
                InboxModel.shared.muted = false
                player?.isMuted = false
            }
            play()
        }
    }

    func setMuted(_ muted: Bool) {
        player?.isMuted = muted
    }

    func seek(toFraction f: Double) {
        guard let p = player, duration.isFinite, duration > 0 else { return }
        let clamped = max(0, min(1, f))
        let secs = clamped * duration
        currentTime = secs
        p.seek(to: CMTime(seconds: secs, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func seek(toSeconds secs: Double) {
        guard let p = player, secs.isFinite, secs >= 0 else { return }
        currentTime = secs
        p.seek(to: CMTime(seconds: secs, preferredTimescale: 600))
    }

    func teardown() {
        loadTask?.cancel()
        loadTask = nil
        if let obs = timeObserver, let p = player {
            p.removeTimeObserver(obs)
        }
        timeObserver = nil
        if let obs = endObserver {
            NotificationCenter.default.removeObserver(obs)
        }
        endObserver = nil
        player?.pause()
        player = nil
        isPlaying = false
        currentTime = 0
        duration = 0
        isPortraitVideo = false
        loadedMediaId = nil
        loadedURL = nil
        loadedKind = ""
        isLoading = false
        failed = false
    }

    deinit {
        loadTask?.cancel()
        if let obs = endObserver {
            NotificationCenter.default.removeObserver(obs)
        }
    }
}

// MARK: - Full-Bleed Reels Media Stage (Images + Videos + Audio)

struct FeedReelMediaStage: View {
    let media: [FeedMediaInfo]
    @Binding var slideIndex: Int
    let isActive: Bool
    let paused: Bool
    @ObservedObject var controller: ReelMediaController
    @ObservedObject var inbox = InboxModel.shared
    var onExpand: (() -> Void)? = nil

    @State private var imageProgress: Double = 0
    private static let imageStorySeconds: Double = 5.5

    private var current: FeedMediaInfo? {
        guard !media.isEmpty else { return nil }
        return media[max(0, min(slideIndex, media.count - 1))]
    }

    private var activeSegmentProgress: Double {
        guard let item = current else { return 0 }
        return item.kind == "image" ? imageProgress : controller.progress
    }

    private var storyTaskKey: String {
        "\(slideIndex)-\(media.count)-\(isActive)-\(paused)-\(inbox.shown)-\(inbox.videoFullScreen)"
    }

    private var isCinemaSlide: Bool {
        guard let item = current else { return false }
        return item.kind == "image" || item.kind == "video"
    }

    var body: some View {
        ZStack {
            if isCinemaSlide {
                Color(red: 0.025, green: 0.025, blue: 0.038)
            } else {
                Color.clear
            }

            if let item = current {
                Group {
                    switch item.kind {
                    case "video":
                        ReelVideoCanvas(media: item, controller: controller, isActive: isActive)
                    case "audio":
                        ReelAudioCanvas(media: item, controller: controller)
                    default:
                        ReelImageCanvas(media: item)
                    }
                }
                .id(item.id)

                // Instagram Stories segmented progress bar along the very top edge
                if media.count > 1 {
                    VStack {
                        StoryProgressBar(
                            count: media.count,
                            activeIndex: slideIndex,
                            activeProgress: activeSegmentProgress,
                            onDark: isCinemaSlide
                        ) { tapped in
                            imageProgress = 0
                            withAnimation(Motion.micro) { slideIndex = tapped }
                        }
                        .padding(.top, 7)
                        .padding(.horizontal, 14)
                        Spacer()
                    }
                    .zIndex(8)
                }

                // Top media HUD row (sits cleanly below floating top tabs):
                // left = filename + slide counter, right = Mute/Sound + Fullscreen pills.
                VStack {
                    HStack(spacing: 6) {
                        HStack(spacing: 6) {
                            Image(systemName: item.kind == "video" ? "film" : item.kind == "audio" ? "waveform" : "photo")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(isCinemaSlide ? Color.white.opacity(0.85) : Color.secondary)
                            Text(item.displayPath)
                                .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                                .foregroundStyle(isCinemaSlide ? Color.white.opacity(0.92) : Color.primary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            if media.count > 1 {
                                Text("\(slideIndex + 1)/\(media.count)")
                                    .font(.system(size: 10.5, weight: .bold, design: .rounded))
                                    .monospacedDigit()
                                    .foregroundStyle(isCinemaSlide ? Color.white : Color.primary)
                                    .padding(.leading, 5)
                                    .overlay(alignment: .leading) {
                                        Rectangle()
                                            .fill(isCinemaSlide ? Color.white.opacity(0.28) : Color.primary.opacity(0.18))
                                            .frame(width: 1, height: 10)
                                    }
                            }
                        }
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background {
                            if isCinemaSlide {
                                Capsule().fill(Color.black.opacity(0.64))
                            } else {
                                Capsule().fill(.regularMaterial)
                            }
                        }
                        .overlay(
                            Capsule().strokeBorder(
                                isCinemaSlide ? Color.white.opacity(0.18) : Color.primary.opacity(0.12),
                                lineWidth: 0.6
                            )
                        )
                        .shadow(color: .black.opacity(isCinemaSlide ? 0.32 : 0.08), radius: 6, y: 2)
                        .onTapGesture { openExternal(item) }

                        Spacer(minLength: 8)

                        if item.kind == "video" || item.kind == "audio" {
                            Button {
                                inbox.muted.toggle()
                                controller.setMuted(inbox.muted)
                            } label: {
                                Image(systemName: inbox.muted ? "speaker.slash.fill" : "speaker.wave.2.fill")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(inbox.muted ? (isCinemaSlide ? Color.white : Color.primary) : Color.white)
                                    .frame(width: 28, height: 28)
                                    .background {
                                        if !inbox.muted {
                                            Circle().fill(Color(red: 0.25, green: 0.45, blue: 0.98).opacity(0.9))
                                        } else if isCinemaSlide {
                                            Circle().fill(Color.black.opacity(0.64))
                                        } else {
                                            Circle().fill(.regularMaterial)
                                        }
                                    }
                                    .overlay(
                                        Circle().strokeBorder(
                                            isCinemaSlide ? Color.white.opacity(0.22) : Color.primary.opacity(0.12),
                                            lineWidth: 0.7
                                        )
                                    )
                                    .shadow(color: .black.opacity(isCinemaSlide ? 0.32 : 0.08), radius: 6, y: 2)
                            }
                            .buttonStyle(.plain)
                            .help(inbox.muted ? "Unmute (M)" : "Mute (M)")
                        }

                        if item.kind == "image" || item.kind == "video" {
                            Button {
                                if let onExpand { onExpand() } else { openExternal(item) }
                            } label: {
                                Image(systemName: "arrow.up.left.and.arrow.down.right")
                                    .font(.system(size: 10.5, weight: .bold))
                                    .foregroundStyle(.white)
                                    .frame(width: 28, height: 28)
                                    .background(.black.opacity(0.64), in: Circle())
                                    .overlay(Circle().strokeBorder(.white.opacity(0.22), lineWidth: 0.7))
                                    .shadow(color: .black.opacity(0.32), radius: 6, y: 2)
                            }
                            .buttonStyle(.plain)
                            .help(item.kind == "video" ? "Fullscreen video" : "Open in Preview")
                        }
                    }
                    .padding(.top, media.count > 1 ? 58 : 54)
                    .padding(.horizontal, 16)
                    Spacer()
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onChange(of: slideIndex, initial: true) { _, _ in
            imageProgress = 0
            syncPlayback()
        }
        .onChange(of: isActive) { _, _ in syncPlayback() }
        .onChange(of: inbox.shown) { _, _ in syncPlayback() }
        .onChange(of: inbox.videoFullScreen) { _, _ in syncPlayback() }
        .onChange(of: inbox.muted) { _, m in controller.setMuted(m) }
        .onChange(of: media.count) { _, count in
            if slideIndex >= count { slideIndex = max(0, count - 1) }
        }
        .task(id: storyTaskKey) {
            guard media.count > 1,
                  isActive,
                  !paused,
                  inbox.shown,
                  !inbox.videoFullScreen,
                  current?.kind == "image"
            else { return }
            let tickMs: UInt64 = 50
            let step = (Double(tickMs) / 1000.0) / Self.imageStorySeconds
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(Int(tickMs)))
                guard !Task.isCancelled else { return }
                let next = imageProgress + step
                if next >= 1.0 {
                    imageProgress = 0
                    advanceStory()
                    return
                }
                imageProgress = next
            }
        }
        .onDisappear { controller.teardown() }
    }

    private func advanceStory() {
        guard media.count > 1 else { return }
        withAnimation(Motion.micro) {
            slideIndex = (slideIndex + 1) % media.count
        }
    }

    private func syncPlayback() {
        guard let item = current else {
            controller.teardown()
            return
        }
        controller.onEnded = media.count > 1 ? { advanceStory() } : nil
        if item.kind == "video" || item.kind == "audio" {
            let shouldAutoPlay = isActive && inbox.shown && !inbox.videoFullScreen && item.kind == "video"
            controller.prepare(
                media: item,
                autoPlay: shouldAutoPlay,
                muted: inbox.muted,
                loopOnEnd: media.count <= 1
            )
            if !isActive || !inbox.shown || inbox.videoFullScreen {
                controller.pause()
            }
        } else {
            controller.teardown()
        }
    }

    private func openExternal(_ media: FeedMediaInfo) {
        Task {
            guard let url = await MediaCache.shared.resolvePlayableURL(media) else { return }
            NSWorkspace.shared.open(url)
        }
    }
}

private struct StoryProgressBar: View {
    let count: Int
    let activeIndex: Int
    let activeProgress: Double
    let onDark: Bool
    let onSelect: (Int) -> Void

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<count, id: \.self) { i in
                let fill: Double = i < activeIndex ? 1.0 : (i == activeIndex ? max(0, min(1, activeProgress)) : 0.0)
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule()
                            .fill(onDark ? Color.white.opacity(0.28) : Color.primary.opacity(0.16))
                        Capsule()
                            .fill(onDark ? Color.white : Color.primary)
                            .frame(width: geo.size.width * CGFloat(fill))
                    }
                    .shadow(color: .black.opacity(onDark ? 0.45 : 0), radius: 2, y: 1)
                }
                .frame(height: 2.5)
                .padding(.vertical, 4)
                .contentShape(Rectangle())
                .onTapGesture { onSelect(i) }
            }
        }
    }
}

private struct ReelImageCanvas: View {
    let media: FeedMediaInfo
    @State private var image: NSImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                let isPortrait = image.size.width > 0 && image.size.height > image.size.width * 1.15
                Group {
                    if isPortrait {
                        Image(nsImage: image)
                            .resizable()
                            .scaledToFill()
                    } else {
                        Image(nsImage: image)
                            .resizable()
                            .scaledToFit()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                .contentShape(Rectangle())
                .onTapGesture(count: 2) {
                    Task {
                        if let url = await MediaCache.shared.resolvePlayableURL(media) {
                            NSWorkspace.shared.open(url)
                        }
                    }
                }
            } else if failed {
                VStack(spacing: 8) {
                    Image(systemName: "photo.badge.exclamationmark")
                        .font(.system(size: 26))
                        .foregroundStyle(.white.opacity(0.55))
                    Text("Preview unavailable")
                        .font(Type.meta)
                        .foregroundStyle(.white.opacity(0.68))
                }
            } else {
                ProgressView()
                    .controlSize(.small)
                    .tint(.white)
            }
        }
        .task(id: media.id) {
            if let cached = MediaCache.shared.cachedImage(for: media.id) {
                image = cached
                return
            }
            let loaded = await MediaCache.shared.loadImage(media)
            image = loaded
            failed = loaded == nil
        }
    }
}

private struct ReelVideoCanvas: View {
    let media: FeedMediaInfo
    @ObservedObject var controller: ReelMediaController
    let isActive: Bool

    var body: some View {
        ZStack {
            if let player = controller.player {
                PassthroughPlayerLayerView(player: player, fill: controller.isPortraitVideo)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .onTapGesture { controller.togglePlay() }

                if !controller.isPlaying {
                    Image(systemName: "play.fill")
                        .font(.system(size: 26))
                        .foregroundStyle(.white)
                        .padding(.leading, 3)
                        .frame(width: 60, height: 60)
                        .background(.black.opacity(0.54), in: Circle())
                        .overlay(Circle().strokeBorder(.white.opacity(0.24), lineWidth: 1))
                        .allowsHitTesting(false)
                        .transition(.scale(scale: 0.9).combined(with: .opacity))
                }
            } else if controller.failed {
                VStack(spacing: 8) {
                    Image(systemName: "film.stack")
                        .font(.system(size: 26))
                        .foregroundStyle(.white.opacity(0.55))
                    Text("Video unavailable")
                        .font(Type.meta)
                        .foregroundStyle(.white.opacity(0.68))
                }
            } else {
                ProgressView()
                    .controlSize(.small)
                    .tint(.white)
            }
        }
        .animation(Motion.micro, value: controller.isPlaying)
    }
}

private struct ReelAudioCanvas: View {
    let media: FeedMediaInfo
    @ObservedObject var controller: ReelMediaController
    @Environment(\.colorScheme) private var scheme

    private static let baseHeights: [CGFloat] = [18, 30, 44, 24, 50, 36, 22, 52, 40, 28, 46, 32, 22, 42, 28, 18]

    private var extLabel: String {
        let ext = (media.path as NSString).pathExtension.uppercased()
        return ext.isEmpty ? "AUDIO" : "\(ext) · AUDIO"
    }

    private var fileName: String {
        (media.displayPath as NSString).lastPathComponent
    }

    var body: some View {
        ZStack {
            RadialGradient(
                colors: [Color(red: 0.36, green: 0.54, blue: 1.0).opacity(scheme == .dark ? 0.22 : 0.12), .clear],
                center: UnitPoint(x: 0.45, y: 0.36),
                startRadius: 10,
                endRadius: 240
            )

            VStack(spacing: 16) {
                Text(extLabel)
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(Color.primary.opacity(0.06), in: Capsule())
                    .overlay(Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.75))

                TimelineView(.animation(minimumInterval: 0.08, paused: !controller.isPlaying)) { ctx in
                    let t = ctx.date.timeIntervalSinceReferenceDate
                    HStack(spacing: 5) {
                        ForEach(0..<Self.baseHeights.count, id: \.self) { i in
                            let base = Self.baseHeights[i]
                            let wave = controller.isPlaying
                                ? CGFloat(0.55 + 0.55 * sin(t * 6.2 + Double(i) * 0.65))
                                : 0.75
                            Capsule()
                                .fill(
                                    LinearGradient(
                                        colors: [Color(red: 0.25, green: 0.45, blue: 0.98), Color(red: 0.56, green: 0.42, blue: 0.96)],
                                        startPoint: .bottom,
                                        endPoint: .top
                                    )
                                )
                                .frame(width: 4, height: max(8, base * wave))
                                .opacity(controller.isPlaying ? 1 : 0.6)
                        }
                    }
                    .frame(height: 56)
                }

                Button(action: { controller.togglePlay() }) {
                    ZStack {
                        Circle()
                            .fill(.regularMaterial)
                            .frame(width: 66, height: 66)
                            .overlay(Circle().strokeBorder(Color.primary.opacity(0.16), lineWidth: 1))
                        if controller.isLoading {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: controller.isPlaying ? "pause.fill" : "play.fill")
                                .font(.system(size: 24))
                                .foregroundStyle(.primary)
                                .padding(.leading, controller.isPlaying ? 0 : 3)
                        }
                    }
                    .shadow(color: .black.opacity(scheme == .dark ? 0.35 : 0.12), radius: 12, y: 5)
                }
                .buttonStyle(.plain)
                .disabled(controller.failed)

                VStack(spacing: 4) {
                    Text(fileName)
                        .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(controller.failed ? "Audio unavailable" : controller.timeLabel)
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.leading, 24)
            .padding(.trailing, 72)
            .padding(.bottom, 150)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Pure AVPlayerLayer NSView that forwards scrollWheel events straight to the
/// enclosing SwiftUI vertical paging ScrollView so doomscrolling never stalls on video.
private struct PassthroughPlayerLayerView: NSViewRepresentable {
    let player: AVPlayer
    let fill: Bool

    func makeNSView(context: Context) -> PlayerLayerHostView {
        let v = PlayerLayerHostView()
        v.playerLayer.videoGravity = fill ? .resizeAspectFill : .resizeAspect
        v.playerLayer.player = player
        return v
    }

    func updateNSView(_ v: PlayerLayerHostView, context: Context) {
        let want: AVLayerVideoGravity = fill ? .resizeAspectFill : .resizeAspect
        if v.playerLayer.videoGravity != want {
            v.playerLayer.videoGravity = want
        }
        if v.playerLayer.player !== player {
            v.playerLayer.player = player
        }
    }

    final class PlayerLayerHostView: NSView {
        let playerLayer = AVPlayerLayer()

        override init(frame frameRect: NSRect) {
            super.init(frame: frameRect)
            wantsLayer = true
            layer?.masksToBounds = true
            layer?.backgroundColor = NSColor(red: 0.025, green: 0.025, blue: 0.038, alpha: 1).cgColor
            playerLayer.videoGravity = .resizeAspect
            layer?.addSublayer(playerLayer)
        }

        required init?(coder: NSCoder) { fatalError() }

        override func layout() {
            super.layout()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            playerLayer.frame = bounds
            CATransaction.commit()
        }

        override func scrollWheel(with event: NSEvent) {
            nextResponder?.scrollWheel(with: event)
        }
    }
}

/// TikTok / Instagram / Facebook Reels-style bottom-edge hairline scrubber:
/// unobtrusive 2.5pt progress line flush along the bottom edge while playing;
/// expands smoothly with a glowing thumb + timecode pill on hover or drag.
struct ReelScrubBar: View {
    @ObservedObject var controller: ReelMediaController
    var onDark: Bool = true
    @State private var hovering = false
    @State private var dragging = false

    private var active: Bool { hovering || dragging }

    var body: some View {
        GeometryReader { geo in
            let w = max(1, geo.size.width)
            let fill = w * CGFloat(controller.progress)
            let barH: CGFloat = active ? 5 : 2.5

            ZStack(alignment: .bottomLeading) {
                Capsule()
                    .fill(onDark ? Color.white.opacity(active ? 0.30 : 0.20) : Color.primary.opacity(active ? 0.22 : 0.14))
                    .frame(height: barH)
                Capsule()
                    .fill(onDark ? Color.white.opacity(active ? 1.0 : 0.88) : Color.primary.opacity(active ? 0.95 : 0.78))
                    .frame(width: max(0, fill), height: barH)
                if active {
                    Circle()
                        .fill(onDark ? Color.white : Color.primary)
                        .frame(width: 11, height: 11)
                        .shadow(color: .black.opacity(onDark ? 0.6 : 0.18), radius: 3, y: 1)
                        .offset(x: max(0, min(w - 11, fill - 5.5)), y: 3)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            .overlay(alignment: .top) {
                if active {
                    Text(controller.timeLabel)
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .monospacedDigit()
                        .foregroundStyle(onDark ? Color.white : Color.primary)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background {
                            if onDark { Capsule().fill(Color.black.opacity(0.82)) }
                            else { Capsule().fill(.regularMaterial) }
                        }
                        .overlay(Capsule().strokeBorder(onDark ? Color.white.opacity(0.2) : Color.primary.opacity(0.14), lineWidth: 0.6))
                        .shadow(color: .black.opacity(onDark ? 0.4 : 0.12), radius: 6, y: 2)
                        .offset(y: -24)
                        .allowsHitTesting(false)
                        .transition(.opacity)
                }
            }
            .contentShape(Rectangle())
            .onHover { h in withAnimation(Motion.micro) { hovering = h } }
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        if !dragging { withAnimation(Motion.micro) { dragging = true } }
                        controller.seek(toFraction: Double(value.location.x / w))
                    }
                    .onEnded { _ in
                        withAnimation(Motion.micro) { dragging = false }
                    }
            )
        }
        .frame(height: 16)
        .animation(Motion.micro, value: active)
    }
}

struct FeedFileChips: View {
    let files: [FeedMediaInfo]
    var onDark: Bool = true

    var body: some View {
        if !files.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(files) { file in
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
                            .foregroundStyle(onDark ? Color.white.opacity(0.88) : Color.secondary)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(onDark ? Color.white.opacity(0.12) : Color.primary.opacity(0.06), in: Capsule())
                            .overlay(Capsule().strokeBorder(onDark ? Color.white.opacity(0.15) : Color.primary.opacity(0.1), lineWidth: 0.6))
                        }
                        .buttonStyle(.plain)
                        .help("Open \(file.displayPath)")
                    }
                }
            }
        }
    }
}
