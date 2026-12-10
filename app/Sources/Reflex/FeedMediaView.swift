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
    @Published var failed = false
    @Published var isLoading = false

    private(set) var loadedMediaId: String?
    private(set) var loadedURL: URL?
    private(set) var loadedKind: String = ""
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

    func prepare(media: FeedMediaInfo, autoPlay: Bool, muted: Bool) {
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
            guard !Task.isCancelled, self.player === p else { return }

            self.timeObserver = p.addPeriodicTimeObserver(
                forInterval: CMTime(seconds: 0.12, preferredTimescale: 600),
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

            let shouldLoop = media.kind == "video"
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
    @ObservedObject var controller: ReelMediaController
    @ObservedObject var inbox = InboxModel.shared

    private var current: FeedMediaInfo? {
        guard !media.isEmpty else { return nil }
        return media[max(0, min(slideIndex, media.count - 1))]
    }

    var body: some View {
        ZStack {
            Color(red: 0.025, green: 0.025, blue: 0.038)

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

                // Top-left filename + slide counter frosted pill (sits cleanly below floating top tabs)
                VStack {
                    HStack {
                        HStack(spacing: 6) {
                            Image(systemName: item.kind == "video" ? "film" : item.kind == "audio" ? "waveform" : "photo")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(.white.opacity(0.8))
                            Text(item.displayPath)
                                .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                                .foregroundStyle(.white.opacity(0.88))
                                .lineLimit(1)
                                .truncationMode(.middle)
                            if media.count > 1 {
                                Text("\(slideIndex + 1)/\(media.count)")
                                    .font(.system(size: 10.5, weight: .bold, design: .rounded))
                                    .monospacedDigit()
                                    .foregroundStyle(.white)
                                    .padding(.leading, 5)
                                    .overlay(alignment: .leading) {
                                        Rectangle().fill(.white.opacity(0.24)).frame(width: 1, height: 10)
                                    }
                            }
                        }
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(.black.opacity(0.54), in: Capsule())
                        .overlay(Capsule().strokeBorder(.white.opacity(0.14), lineWidth: 0.6))
                        .onTapGesture { openExternal(item) }
                        Spacer(minLength: 16)
                    }
                    .padding(.top, 52)
                    .padding(.horizontal, 12)
                    Spacer()
                }

                // Multi-slide left / right carousel chevrons
                if media.count > 1 {
                    HStack {
                        navButton("chevron.left", enabled: slideIndex > 0) {
                            withAnimation(Motion.micro) { slideIndex = max(0, slideIndex - 1) }
                        }
                        Spacer()
                        navButton("chevron.right", enabled: slideIndex < media.count - 1) {
                            withAnimation(Motion.micro) { slideIndex = min(media.count - 1, slideIndex + 1) }
                        }
                    }
                    .padding(.leading, 10)
                    .padding(.trailing, 62)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onChange(of: slideIndex, initial: true) { _, _ in syncPlayback() }
        .onChange(of: isActive) { _, _ in syncPlayback() }
        .onChange(of: inbox.shown) { _, _ in syncPlayback() }
        .onChange(of: inbox.videoFullScreen) { _, _ in syncPlayback() }
        .onChange(of: inbox.muted) { _, m in controller.setMuted(m) }
        .onChange(of: media.count) { _, count in
            if slideIndex >= count { slideIndex = max(0, count - 1) }
        }
        .onDisappear { controller.teardown() }
    }

    private func syncPlayback() {
        guard let item = current else {
            controller.teardown()
            return
        }
        if item.kind == "video" || item.kind == "audio" {
            let shouldAutoPlay = isActive && inbox.shown && !inbox.videoFullScreen && item.kind == "video"
            controller.prepare(media: item, autoPlay: shouldAutoPlay, muted: inbox.muted)
            if !isActive || !inbox.shown || inbox.videoFullScreen {
                controller.pause()
            }
        } else {
            controller.teardown()
        }
    }

    private func navButton(_ symbol: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 30, height: 30)
                .background(.black.opacity(0.55), in: Circle())
                .overlay(Circle().strokeBorder(.white.opacity(0.18), lineWidth: 0.75))
        }
        .buttonStyle(.plain)
        .opacity(enabled ? 0.9 : 0)
        .disabled(!enabled)
    }

    private func openExternal(_ media: FeedMediaInfo) {
        Task {
            guard let url = await MediaCache.shared.resolvePlayableURL(media) else { return }
            NSWorkspace.shared.open(url)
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
                Image(nsImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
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
                PassthroughPlayerLayerView(player: player)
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
            LinearGradient(
                colors: [
                    Color(red: 0.08, green: 0.10, blue: 0.17),
                    Color(red: 0.04, green: 0.04, blue: 0.07),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            RadialGradient(
                colors: [Color(red: 0.43, green: 0.58, blue: 1.0).opacity(0.26), .clear],
                center: UnitPoint(x: 0.45, y: 0.36),
                startRadius: 10,
                endRadius: 230
            )

            VStack(spacing: 16) {
                Text(extLabel)
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundStyle(.white.opacity(0.85))
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(.white.opacity(0.1), in: Capsule())
                    .overlay(Capsule().strokeBorder(.white.opacity(0.15), lineWidth: 0.75))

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
                                        colors: [Color(red: 0.43, green: 0.58, blue: 1.0), Color(red: 0.77, green: 0.71, blue: 0.99)],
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
                            .fill(.white.opacity(0.16))
                            .frame(width: 66, height: 66)
                            .overlay(Circle().strokeBorder(.white.opacity(0.35), lineWidth: 1.25))
                        if controller.isLoading {
                            ProgressView().controlSize(.small).tint(.white)
                        } else {
                            Image(systemName: controller.isPlaying ? "pause.fill" : "play.fill")
                                .font(.system(size: 24))
                                .foregroundStyle(.white)
                                .padding(.leading, controller.isPlaying ? 0 : 3)
                        }
                    }
                    .shadow(color: .black.opacity(0.35), radius: 14, y: 6)
                }
                .buttonStyle(.plain)
                .disabled(controller.failed)

                VStack(spacing: 4) {
                    Text(fileName)
                        .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(.white.opacity(0.92))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(controller.failed ? "Audio unavailable" : controller.timeLabel)
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                        .monospacedDigit()
                        .foregroundStyle(.white.opacity(0.62))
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

    func makeNSView(context: Context) -> PlayerLayerHostView {
        let v = PlayerLayerHostView()
        v.playerLayer.player = player
        return v
    }

    func updateNSView(_ v: PlayerLayerHostView, context: Context) {
        if v.playerLayer.player !== player {
            v.playerLayer.player = player
        }
    }

    final class PlayerLayerHostView: NSView {
        let playerLayer = AVPlayerLayer()

        override init(frame frameRect: NSRect) {
            super.init(frame: frameRect)
            wantsLayer = true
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

struct ReelScrubBar: View {
    @ObservedObject var controller: ReelMediaController

    var body: some View {
        HStack(spacing: 8) {
            GeometryReader { geo in
                let w = max(1, geo.size.width)
                let fill = w * CGFloat(controller.progress)
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(.white.opacity(0.24))
                        .frame(height: 3.5)
                    Capsule()
                        .fill(.white)
                        .frame(width: max(0, fill), height: 3.5)
                    Circle()
                        .fill(.white)
                        .frame(width: 10, height: 10)
                        .offset(x: max(0, min(w - 10, fill - 5)))
                }
                .frame(height: 16)
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            controller.seek(toFraction: Double(value.location.x / w))
                        }
                )
            }
            .frame(height: 16)

            Text(controller.timeLabel)
                .font(.system(size: 10, weight: .medium, design: .monospaced))
                .monospacedDigit()
                .foregroundStyle(.white.opacity(0.76))
                .fixedSize()
        }
    }
}

struct FeedFileChips: View {
    let files: [FeedMediaInfo]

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
                            .foregroundStyle(.white.opacity(0.86))
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.white.opacity(0.12), in: Capsule())
                            .overlay(Capsule().strokeBorder(.white.opacity(0.15), lineWidth: 0.6))
                        }
                        .buttonStyle(.plain)
                        .help("Open \(file.displayPath)")
                    }
                }
            }
        }
    }
}
