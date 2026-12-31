import AppKit
import AVFoundation
import AVKit
import ImageIO
#if canImport(ReflexShared)
import ReflexShared
#endif
import SwiftUI

// TikTok / Instagram Reels full-bleed media previews for Reflex's Desktop For You feed.
// Supports local and remote images, videos (auto-play + loop + passthrough scroll),
// audio tracks (dotted orb + scrubber + timecode), and dedicated native
// fullscreen playback that hides the floating Inbox and edge rail cleanly.

@MainActor
final class MediaCache {
    static let shared = MediaCache()
    private let images = NSCache<NSString, CGImage>()
    private var decoding: [String: Task<CGImage?, Never>] = [:]
    private var downloads: [String: Task<URL?, Never>] = [:]

    private init() {
        images.countLimit = 48
        images.totalCostLimit = 128 * 1024 * 1024
    }

    func cachedImage(for key: String) -> CGImage? { images.object(forKey: key as NSString) }

    func loadImage(_ media: FeedMediaInfo) async -> CGImage? {
        if let hit = cachedImage(for: media.id) { return hit }
        if let pending = decoding[media.id] {
            guard let cg = await pending.value else { return nil }
            return cache(cg, for: media.id)
        }
        let task = Task<CGImage?, Never> {
            let data: Data?
            if media.machine.isEmpty {
                data = nil
            } else {
                guard let bytes = await Client.local.fetchMedia(path: media.path, machine: media.machine) else { return nil }
                data = bytes
            }
            return await Blocking.run {
                let source: CGImageSource?
                if let data {
                    source = CGImageSourceCreateWithData(data as CFData, nil)
                } else {
                    source = CGImageSourceCreateWithURL(URL(fileURLWithPath: media.path) as CFURL, nil)
                }
                guard let source else { return nil }
                // Force decompression here, before SwiftUI draws the preview.
                var options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                               kCGImageSourceCreateThumbnailWithTransform: true,
                               kCGImageSourceShouldCacheImmediately: true,
                               // The 460pt reel needs ~920px at Retina scale.
                               // Original files remain available when opened.
                               kCGImageSourceThumbnailMaxPixelSize: 1024]
                // Request gain-map expansion at thumbnail size. Keep the original
                // decode path available for codecs that reject the HDR request.
                options[kCGImageSourceDecodeRequest] = kCGImageSourceDecodeToHDR
                if let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) {
                    return image
                }
                options.removeValue(forKey: kCGImageSourceDecodeRequest)
                return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
            }
        }
        decoding[media.id] = task
        let cg = await task.value
        decoding[media.id] = nil
        guard let cg else { return nil }
        return cache(cg, for: media.id)
    }

    private func cache(_ cg: CGImage, for id: String) -> CGImage {
        if let hit = cachedImage(for: id) { return hit }
        images.setObject(cg, forKey: id as NSString, cost: cg.bytesPerRow * cg.height)
        return cg
    }

    func resolvePlayableURL(_ media: FeedMediaInfo) async -> URL? {
        if media.machine.isEmpty {
            return await Blocking.run {
                FileManager.default.fileExists(atPath: media.path) ? URL(fileURLWithPath: media.path) : nil
            }
        }
        if let pending = downloads[media.id] { return await pending.value }
        // External applications need an actual file. Download straight to
        // disk on explicit open, without holding the complete media in memory.
        let task = Task<URL?, Never> {
            guard var request = Client.local.mediaRequest(path: media.path, machine: media.machine) else { return nil }
            request.cachePolicy = .reloadIgnoringLocalCacheData
            do {
                let (file, response) = try await URLSession.shared.download(for: request)
                defer { try? FileManager.default.removeItem(at: file) }
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
                let ext = (media.path as NSString).pathExtension
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent("reflex-feed-media", isDirectory: true)
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let out = dir.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
                try FileManager.default.moveItem(at: file, to: out)
                return out
            } catch { return nil }
        }
        downloads[media.id] = task
        let url = await task.value
        downloads[media.id] = nil
        return url
    }
}

// MARK: - Dedicated Fullscreen Video Window (instant, Esc-dismissible, hides Inbox & rail)

@MainActor
final class FullscreenVideoPresenter: NSObject, NSWindowDelegate {
    static let shared = FullscreenVideoPresenter()

    private var window: FullscreenMediaWindow?
    private weak var playerView: AVPlayerView?
    private weak var controller: ReelMediaController?
    private var muteObservation: NSKeyValueObservation?
    private var userToggledMute = false
    private var savedPresentationOptions: NSApplication.PresentationOptions?

    var isPresenting: Bool { window != nil }

    func present(controller: ReelMediaController) {
        guard controller.ownsPlayback else { return }
        if self.controller === controller, let w = window {
            w.makeKeyAndOrderFront(nil)
            return
        }
        dismiss()
        guard let p = controller.player else { return }

        let wasPlaying = controller.isCurrentlyPlaying
        self.controller = controller
        self.userToggledMute = false

        // Hand the existing AVPlayer directly to the fullscreen AVPlayerView so
        // frame position, buffer, loop observer, and playback state stay 100% synced.
        controller.beginFullscreen()
        p.isMuted = false
        muteObservation = p.observe(\.isMuted, options: [.old, .new]) { [weak self] _, change in
            guard change.oldValue != change.newValue else { return }
            Task { @MainActor [weak self] in
                self?.userToggledMute = true
            }
        }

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
        // Sit cleanly above the macOS menu bar, dock, and Reflex edge rail/tab.
        w.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.statusWindow)) + 2)
        w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        w.delegate = self
        w.onEscape = { [weak self] in self?.dismiss() }
        w.onSpace = { [weak p, weak controller] in
            guard let p else { return }
            if p.timeControlStatus != .paused || p.rate > 0.01 {
                p.pause()
            } else {
                p.play()
            }
            controller?.syncFromPlayer()
        }
        w.onMuteToggle = { [weak p] in
            guard let p else { return }
            p.isMuted.toggle()
        }

        let view = AVPlayerView(frame: NSRect(origin: .zero, size: frame.size))
        view.controlsStyle = .floating
        view.showsFullScreenToggleButton = false
        view.videoGravity = .resizeAspect
        view.player = p
        w.contentView = view
        playerView = view
        w.setFrame(frame, display: true)
        self.window = w

        savedPresentationOptions = NSApp.presentationOptions
        NSApp.presentationOptions = [.autoHideMenuBar, .autoHideDock]
        InboxModel.shared.videoFullScreen = true
        NSApp.activate(ignoringOtherApps: true)
        w.makeKeyAndOrderFront(nil)

        // Preserve exact play/pause state from the feed (playing stays playing;
        // paused stays paused on the exact same frame).
        if wasPlaying {
            if p.timeControlStatus == .paused { p.play() }
        } else {
            if p.timeControlStatus != .paused { p.pause() }
        }
        controller.syncFromPlayer()
    }

    func dismissIfPresenting(_ ctrl: ReelMediaController) {
        if controller === ctrl {
            dismiss()
        }
    }

    func dismiss() {
        let ctrl = controller
        let p = ctrl?.player
        let wasPlaying = p.map { $0.timeControlStatus != .paused || $0.rate > 0.01 } ?? false
        let endMuted = p?.isMuted ?? false
        let toggledMute = userToggledMute
        muteObservation?.invalidate()
        muteObservation = nil
        userToggledMute = false
        controller = nil

        // Detach AVPlayerView before tearing down the window so AVKit cannot pause
        // or contend with the inline feed AVPlayerLayer when handing the player back.
        playerView?.player = nil
        playerView = nil
        if let w = window {
            window = nil
            w.delegate = nil
            w.contentView = nil
            w.orderOut(nil)
        }
        if let saved = savedPresentationOptions {
            savedPresentationOptions = nil
            NSApp.presentationOptions = saved
        }

        if let p {
            if toggledMute {
                InboxModel.shared.muted = endMuted
                p.isMuted = endMuted
            } else {
                p.isMuted = InboxModel.shared.muted
            }
        }

        InboxModel.shared.videoFullScreen = false
        if let ctrl {
            let shouldResume = wasPlaying && ctrl.isCardActive && InboxModel.shared.shown
            ctrl.finishFullscreen(wasPlaying: wasPlaying, resumePlayback: shouldResume)
        }


    }

    func windowWillClose(_ notification: Notification) {
        dismiss()
    }
}

final class FullscreenMediaWindow: NSWindow {
    var onEscape: (() -> Void)?
    var onSpace: (() -> Void)?
    var onMuteToggle: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        frameRect
    }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }

    // AVKit's focused playback controls may consume Escape before keyDown
    // reaches the window. Handle it here, scoped to this fullscreen window.
    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, event.keyCode == 53,
           event.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty,
           let onEscape {
            if !event.isARepeat { onEscape() }
            return
        }
        super.sendEvent(event)
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 49 { // Space
            onSpace?()
            return
        }
        if event.modifierFlags.intersection([.command, .control, .option]).isEmpty {
            switch event.charactersIgnoringModifiers?.lowercased() {
            case "f":
                onEscape?()
                return
            case "m":
                onMuteToggle?()
                return
            default:
                break
            }
        }
        super.keyDown(with: event)
    }
}

// MARK: - Per-Reel Playable Media Controller (Video + Audio)

// SwiftUI tracks these reads only in the progress bars and time label.
// Publishing ticks on the controller would invalidate the entire post.
@MainActor @Observable
final class ReelClock {
    var currentTime: Double = 0
    var duration: Double = 0
    var imageProgress: Double = 0
}

@MainActor
final class ReelMediaController: ObservableObject {
    @Published var player: AVPlayer?
    @Published var isPlaying = false
    let clock = ReelClock()
    var currentTime: Double {
        get { clock.currentTime }
        set { clock.currentTime = newValue }
    }
    var duration: Double {
        get { clock.duration }
        set { clock.duration = newValue }
    }
    @Published var isPortraitVideo = false
    @Published var failed = false
    @Published var isLoading = false
    @Published var isBuffering = false
    @Published var isPresentedFullscreen = false

    private(set) var loadedMediaId: String?
    private(set) var loadedURL: URL?
    private var stream: MediaStream?
    private(set) var streamMeter: StreamMeter?
    private(set) var loadedKind: String = ""
    @Published private(set) var userPaused = false
    // SwiftUI may activate the next card before deactivating the previous
    // one. Transfer ownership synchronously, before starting the new player.
    private static weak var owner: ReelMediaController?
    var isCardActive = false {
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
        Self.owner === self && isCardActive &&
            (isPresentedFullscreen || (InboxModel.shared.shown && !InboxModel.shared.videoFullScreen))
    }
    var onEnded: (() -> Void)?
    var holdCurrentStory: Bool = false
    private var desiredAutoPlay = false
    private var desiredMuted = true
    private var loopOnEnd = true
    private var timeObserver: Any?
    private var itemStatus: NSKeyValueObservation?
    private var bufferStatus: NSKeyValueObservation?
    var onPlayback: ((FeedMediaInfo, String) -> Void)?
    private var endObserver: NSObjectProtocol?
    private var loadTask: Task<Void, Never>?
    private var isScrubbing = false
    private var wasPlayingBeforeScrub = false
    private var seekInFlight = false
    private var pendingSeek: (secs: Double, exact: Bool)?
    private var resumeAfterScrubSeek = false

    var isCurrentlyPlaying: Bool {
        if let p = player {
            return p.timeControlStatus != .paused || p.rate > 0.01
        }
        return isPlaying
    }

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
        self.desiredAutoPlay = autoPlay
        self.desiredMuted = muted
        self.loopOnEnd = loopOnEnd
        if loadedMediaId == media.id, let p = player {
            if !isPresentedFullscreen {
                p.isMuted = muted
                if autoPlay && !userPaused {
                    play()
                } else if !autoPlay {
                    pause()
                }
            }
            return
        }
        if loadedMediaId == media.id, loadTask != nil {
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
        isLoading = true
        failed = false

        loadTask = Task { [weak self] in
            guard let self, !Task.isCancelled, self.loadedMediaId == media.id else { return }
            defer {
                if !Task.isCancelled, self.loadedMediaId == media.id {
                    self.loadTask = nil
                }
            }
            let item: AVPlayerItem
            if !media.machine.isEmpty, let request = Client.local.mediaRequest(path: media.path, machine: media.machine) {
                let stream = MediaStream(request: request, extension: (media.path as NSString).pathExtension)
                self.stream = stream
                self.loadedURL = stream.asset.url
                item = AVPlayerItem(asset: stream.asset)
                item.preferredForwardBufferDuration = 1.5
            } else {
                let url = await MediaCache.shared.resolvePlayableURL(media)
                guard !Task.isCancelled, self.loadedMediaId == media.id else { return }
                guard let url else {
                    self.isLoading = false
                    self.failed = true
                    self.onPlayback?(media, "failed")
                    return
                }
                self.loadedURL = url
                item = AVPlayerItem(url: url)
            }
            let p = AVPlayer(playerItem: item)
            p.isMuted = self.isPresentedFullscreen ? false : self.desiredMuted
            p.actionAtItemEnd = .none
            self.player = p
            self.itemStatus = item.observe(\.status, options: [.initial, .new]) { [weak self, weak p] item, _ in
                let status = item.status
                guard status == .readyToPlay || status == .failed else { return }
                Task { @MainActor in
                    guard let self, let p, self.player === p else { return }
                    self.onPlayback?(media, status == .readyToPlay ? "opened" : "failed")
                    if status == .failed && self.stream != nil {
                        self.isLoading = false
                        self.isBuffering = false
                        self.failed = true
                        self.player = nil
                        self.stream?.cancel()
                        self.stream = nil
                    }
                }
            }
            self.bufferStatus = p.observe(\.timeControlStatus, options: [.initial, .new]) { [weak self, weak p] player, _ in
                let waiting = player.timeControlStatus == .waitingToPlayAtSpecifiedRate
                let playing = player.timeControlStatus != .paused || player.rate > 0.01
                Task { @MainActor in
                    guard let self, let p, self.player === p else { return }
                    if self.isBuffering != waiting { self.isBuffering = waiting }
                    if self.isPlaying != playing { self.isPlaying = playing }
                }
            }
            self.timeObserver = p.addPeriodicTimeObserver(
                forInterval: CMTime(seconds: 0.08, preferredTimescale: 600),
                queue: .main
            ) { [weak self, weak p] t in
                Task { @MainActor [weak self, weak p] in
                    guard let self, let p, self.player === p else { return }
                    let secs = t.seconds
                    if !self.isScrubbing, secs.isFinite && secs >= 0 { self.currentTime = secs }
                    if let d = p.currentItem?.duration.seconds, d.isFinite && d > 0 {
                        self.duration = d
                    }
                    let playing = p.timeControlStatus != .paused || p.rate > 0.01
                    if self.isPlaying != playing { self.isPlaying = playing }
                    let waiting = p.timeControlStatus == .waitingToPlayAtSpecifiedRate
                    if self.isBuffering != waiting { self.isBuffering = waiting }
                }
            }

            self.endObserver = NotificationCenter.default.addObserver(
                forName: AVPlayerItem.didPlayToEndTimeNotification,
                object: item,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, let pl = self.player, pl === p else { return }
                    guard self.ownsPlayback, self.isPresentedFullscreen || (self.desiredAutoPlay && !self.userPaused) else {
                        pl.pause()
                        return
                    }
                    pl.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero)
                    self.currentTime = 0
                    let shouldLoop = self.loadedKind == "video" && (self.loopOnEnd || self.isPresentedFullscreen || self.holdCurrentStory)
                    if shouldLoop {
                        self.play()
                    } else if self.holdCurrentStory {
                        pl.pause()
                        self.isPlaying = false
                    } else {
                        pl.pause()
                        self.isPlaying = false
                        self.onEnded?()
                    }
                }
            }

            self.applyCommentSeek()

            // Start playback immediately without waiting for sequential remote metadata awaits.
            if !self.isPresentedFullscreen {
                p.isMuted = self.desiredMuted
                if self.desiredAutoPlay && !self.userPaused {
                    self.play()
                } else {
                    p.pause()
                    self.isPlaying = false
                }
            }

            if let dur = try? await item.asset.load(.duration) {
                guard !Task.isCancelled, self.player === p else { return }
                let s = dur.seconds
                if s.isFinite && s > 0 { self.duration = s }
            }
            guard !Task.isCancelled, self.player === p else { return }
            self.isLoading = false
            if self.stream != nil && (item.status == .failed || self.duration <= 0) {
                self.failed = true
                self.isBuffering = false
                self.onPlayback?(media, "failed")
                self.player = nil
                self.stream?.cancel()
                self.stream = nil
                return
            }
            if media.kind == "audio", self.stream != nil,
               let track = try? await item.asset.loadTracks(withMediaType: .audio).first {
                guard !Task.isCancelled, self.player === p else { return }
                let meter = StreamMeter()
                meter.attach(to: item, track: track)
                self.streamMeter = meter
            }
            if media.kind == "video",
               let track = try? await item.asset.loadTracks(withMediaType: .video).first,
               let natural = try? await track.load(.naturalSize),
               let tx = try? await track.load(.preferredTransform) {
                guard !Task.isCancelled, self.player === p else { return }
                let transformed = natural.applying(tx)
                let w = abs(transformed.width)
                let h = abs(transformed.height)
                if w > 0 && h > 0 {
                    self.isPortraitVideo = h > w * 1.05
                }
            }
            guard !Task.isCancelled, self.player === p else { return }

            if !self.isPresentedFullscreen {
                p.isMuted = self.desiredMuted
                if self.desiredAutoPlay && !self.userPaused {
                    if !self.isCurrentlyPlaying { self.play() }
                } else {
                    p.pause()
                    self.isPlaying = false
                }
            }
        }
    }

    func ensureLoaded(media: FeedMediaInfo, autoPlay: Bool, muted: Bool, loopOnEnd: Bool = true) async -> AVPlayer? {
        if loadedMediaId != media.id || (player == nil && loadTask == nil) {
            prepare(media: media, autoPlay: autoPlay, muted: muted, loopOnEnd: loopOnEnd)
        }
        if let task = loadTask {
            await task.value
        }
        guard loadedMediaId == media.id else { return nil }
        return player
    }

    func beginFullscreen() {
        isPresentedFullscreen = true
        holdCurrentStory = true
    }

    func finishFullscreen(wasPlaying: Bool, resumePlayback: Bool) {
        isPresentedFullscreen = false
        userPaused = !wasPlaying
        desiredAutoPlay = resumePlayback
        if resumePlayback { play() } else { pause() }
        syncFromPlayer()
    }

    func syncFromPlayer() {
        guard let p = player else { return }
        let secs = p.currentTime().seconds
        if secs.isFinite && secs >= 0 { currentTime = secs }
        if let d = p.currentItem?.duration.seconds, d.isFinite && d > 0 {
            duration = d
        }
        isPlaying = p.timeControlStatus != .paused || p.rate > 0.01
    }

    private var pendingCommentSeek: (id: String, ms: Int)?

    @discardableResult
    func pauseForComment() -> Int {
        userPaused = true
        pause()
        syncFromPlayer()
        return Int((currentTime * 1000).rounded())
    }

    func focusComment(_ time: inout CommentTime) {
        guard let id = loadedMediaId else { return }
        let cursor = pauseForComment()
        let target = time.focus(cursor)
        if target != cursor { requestCommentSeek(mediaID: id, milliseconds: target) }
    }

    func scrubComment(_ time: inout CommentTime, to milliseconds: Int) {
        time.scrub(milliseconds)
        if time.pinned && !userPaused { pauseForComment() }
    }

    func requestCommentSeek(mediaID: String, milliseconds: Int) {
        pendingCommentSeek = (mediaID, milliseconds)
        if mediaID == loadedMediaId { applyCommentSeek() }
    }

    private func applyCommentSeek() {
        guard let target = pendingCommentSeek, target.id == loadedMediaId else { return }
        userPaused = true
        pause()
        guard player != nil else { return }
        pendingCommentSeek = nil
        seek(toSeconds: Double(target.ms) / 1000)
    }

    func clearUserPause() {
        userPaused = false
    }

    func play() {
        guard ownsPlayback else { return }
        desiredAutoPlay = true
        guard let p = player else { return }
        p.play()
        isPlaying = true
    }

    func pause() {
        desiredAutoPlay = false
        player?.pause()
        if isPlaying { isPlaying = false }
    }

    func togglePlay(imageStory: Bool = false) {
        if imageStory {
            userPaused.toggle()
            return
        }
        if isCurrentlyPlaying {
            userPaused = true
            pause()
        } else {
            userPaused = false
            if loadedKind == "audio" {
                InboxModel.shared.muted = false
                desiredMuted = false
                player?.isMuted = false
            }
            play()
        }
    }

    func setMuted(_ muted: Bool) {
        desiredMuted = muted
        if !isPresentedFullscreen {
            player?.isMuted = muted
        }
    }

    func beginScrub() {
        guard !isScrubbing else { return }
        isScrubbing = true
        wasPlayingBeforeScrub = isCurrentlyPlaying
        resumeAfterScrubSeek = false
        player?.pause()
        if isPlaying { isPlaying = false }
    }

    func scrub(toFraction f: Double) {
        guard duration.isFinite, duration > 0 else { return }
        let clamped = max(0, min(1, f))
        let secs = clamped * duration
        currentTime = secs
        enqueueSeek(toSeconds: secs, exact: stream == nil)
    }

    func endScrub(atFraction f: Double?) {
        guard isScrubbing else { return }
        isScrubbing = false
        let shouldResume = wasPlayingBeforeScrub && !userPaused
        wasPlayingBeforeScrub = false
        if let f, duration.isFinite, duration > 0 {
            let secs = max(0, min(1, f)) * duration
            currentTime = secs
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
        currentTime = secs
        resumeAfterScrubSeek = false
        enqueueSeek(toSeconds: secs, exact: true)
    }

    private func enqueueSeek(toSeconds secs: Double, exact: Bool) {
        guard let p = player, secs.isFinite, secs >= 0 else { return }
        if seekInFlight {
            pendingSeek = (secs, exact || (pendingSeek?.exact ?? false))
            return
        }
        performSeek(on: p, toSeconds: secs, exact: exact)
    }

    private func performSeek(on p: AVPlayer, toSeconds secs: Double, exact: Bool) {
        seekInFlight = true
        let target = CMTime(seconds: secs, preferredTimescale: 600)
        let tolerance: CMTime = exact ? .zero : .positiveInfinity
        p.seek(to: target, toleranceBefore: tolerance, toleranceAfter: tolerance) { [weak self, weak p] _ in
            Task { @MainActor [weak self, weak p] in
                guard let self, let p, self.player === p else { return }
                if let next = self.pendingSeek {
                    self.pendingSeek = nil
                    self.performSeek(on: p, toSeconds: next.secs, exact: next.exact)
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

    func teardown() {
        if isPresentedFullscreen {
            FullscreenVideoPresenter.shared.dismissIfPresenting(self)
        }
        loadTask?.cancel()
        loadTask = nil
        itemStatus = nil
        bufferStatus = nil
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
        isPresentedFullscreen = false
        userPaused = false
        desiredAutoPlay = false
        isScrubbing = false
        wasPlayingBeforeScrub = false
        seekInFlight = false
        pendingSeek = nil
        resumeAfterScrubSeek = false
        currentTime = 0
        duration = 0
        isPortraitVideo = false
        loadedMediaId = nil
        pendingCommentSeek = nil
        stream?.cancel()
        stream = nil
        streamMeter = nil
        loadedURL = nil
        loadedKind = ""
        isLoading = false
        isBuffering = false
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

enum ReelLayout {
    static let inset: CGFloat = 16
    static let controls: CGFloat = 14
    static let controlsWithProgress: CGFloat = 18.5
    static let storyGap: CGFloat = 8
    static let barHeight: CGFloat = 2.5
    static let tapPadding: CGFloat = 4
}

struct FeedReelMediaStage: View {
    let media: [FeedMediaInfo]
    @Binding var slideIndex: Int
    let isActive: Bool
    let paused: Bool
    var dimmed: Bool = false
    var onDismissFocus: (() -> Void)? = nil
    var repliedSlides: Set<Int> = []
    var onPlayback: ((FeedMediaInfo, String) -> Void)? = nil
    @ObservedObject var controller: ReelMediaController
    @ObservedObject var inbox = InboxModel.shared

    private static let imageStorySeconds: Double = 5.5

    private var current: FeedMediaInfo? {
        guard !media.isEmpty else { return nil }
        return media[max(0, min(slideIndex, media.count - 1))]
    }

    private var storyTaskKey: String {
        "\(slideIndex)-\(media.count)-\(isActive)-\(paused)-\(controller.userPaused)-\(inbox.shown)-\(inbox.videoFullScreen)"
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
                        ReelVideoCanvas(media: item, controller: controller, isActive: isActive, onDismissFocus: onDismissFocus)
                    case "audio":
                        ReelAudioCanvas(media: item, controller: controller, dimmed: dimmed)
                    default:
                        ReelImageCanvas(media: item)
                    }
                }
                .id(item.id)

                // Instagram Stories segmented progress bar along the very top edge
                if media.count > 1 {
                    VStack(spacing: 0) {
                        StoryProgressBar(
                            count: media.count,
                            activeIndex: slideIndex,
                            controller: controller,
                            isImage: item.kind == "image",
                            repliedSlides: repliedSlides,
                            onDark: isCinemaSlide
                        ) { tapped in
                            controller.clock.imageProgress = 0
                            withAnimation(Motion.micro) { slideIndex = tapped }
                        }
                        .padding(.top, ReelLayout.storyGap - ReelLayout.tapPadding)
                        .padding(.horizontal, ReelLayout.inset)
                        .padding(.bottom, 10)
                        .background {
                            if isCinemaSlide {
                                LinearGradient(
                                    colors: [.black.opacity(0.32), .clear],
                                    startPoint: .top,
                                    endPoint: .bottom
                                )
                                .allowsHitTesting(false)
                            }
                        }
                        Spacer()
                    }
                    .zIndex(8)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onChange(of: slideIndex, initial: true) { _, _ in
            controller.clock.imageProgress = 0
            controller.clearUserPause()
            syncPlayback()
        }
        .onChange(of: isActive) { _, active in
            if !active { controller.clearUserPause() }
            syncPlayback()
        }
        .onChange(of: paused, initial: true) { _, p in controller.holdCurrentStory = p || controller.isPresentedFullscreen }
        .onChange(of: inbox.shown) { _, shown in
            if !shown { controller.clearUserPause() }
            syncPlayback()
        }
        .onChange(of: inbox.videoFullScreen) { _, _ in syncPlayback() }
        .onChange(of: inbox.muted) { _, m in controller.setMuted(m) }
        .onChange(of: media.count) { _, count in
            if slideIndex >= count { slideIndex = max(0, count - 1) }
        }
        .task(id: storyTaskKey) {
            guard media.count > 1,
                  isActive,
                  !paused,
                  !controller.userPaused,
                  inbox.shown,
                  !inbox.videoFullScreen,
                  current?.kind == "image"
            else { return }
            let tickMs: UInt64 = 50
            let step = (Double(tickMs) / 1000.0) / Self.imageStorySeconds
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(Int(tickMs)))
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
        .onChange(of: current?.id) { _, _ in syncPlayback() }
        .onDisappear {
            controller.isCardActive = false
            controller.onEnded = nil
            controller.teardown()
        }
    }

    private func advanceStory() {
        guard controller.ownsPlayback, media.count > 1, !paused, !controller.isPresentedFullscreen else { return }
        withAnimation(Motion.micro) {
            slideIndex = (slideIndex + 1) % media.count
        }
    }

    private func syncPlayback() {
        controller.onPlayback = onPlayback
        controller.isCardActive = isActive
        guard let item = current else {
            controller.teardown()
            return
        }
        controller.holdCurrentStory = paused || controller.isPresentedFullscreen
        controller.onEnded = media.count > 1 ? { advanceStory() } : nil
        if item.kind == "video" || item.kind == "audio" {
            if controller.isPresentedFullscreen && controller.loadedMediaId == item.id {
                return
            }
            guard isActive, inbox.shown, !inbox.videoFullScreen else {
                if controller.loadedMediaId != nil && (controller.loadedMediaId != item.id || controller.player == nil) {
                    controller.teardown()
                } else {
                    controller.pause()
                }
                return
            }
            let shouldAutoPlay = !controller.userPaused
            controller.prepare(
                media: item,
                autoPlay: shouldAutoPlay,
                muted: inbox.muted,
                loopOnEnd: media.count <= 1
            )
        } else if controller.loadedMediaId != nil {
            controller.teardown()
        }
    }
}

private struct StoryProgressBar: View {
    let count: Int
    let activeIndex: Int
    let controller: ReelMediaController
    let isImage: Bool
    var repliedSlides: Set<Int> = []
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
                            .fill(onDark ? Color.white.opacity(0.28) : Color.primary.opacity(0.16))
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
                .frame(height: ReelLayout.barHeight)
                .padding(.vertical, ReelLayout.tapPadding)
                .contentShape(Rectangle())
                .onTapGesture { onSelect(i) }
            }
        }
    }
}

private struct ReelImageCanvas: View {
    let media: FeedMediaInfo
    @State private var image: CGImage?
    @State private var failed = false

    var body: some View {
        GeometryReader { geo in
            Group {
                if let image {
                    let ratio = CGFloat(image.height) / CGFloat(image.width)
                    let isPortrait = ratio > 1.15
                    let isUltraTall = ratio > 2.35
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .allowedDynamicRange(.high)
                        .aspectRatio(contentMode: isPortrait ? .fill : .fit)
                    .frame(
                        width: geo.size.width,
                        height: geo.size.height,
                        alignment: isUltraTall ? .top : .center
                    )
                    .clipped()
                    .contentShape(Rectangle())
                } else if failed {
                    VStack(spacing: 8) {
                        Image(systemName: "photo.badge.exclamationmark")
                            .font(.system(size: 26))
                            .foregroundStyle(.white.opacity(0.55))
                        Text("Preview unavailable")
                            .font(Type.meta)
                            .foregroundStyle(.white.opacity(0.68))
                    }
                    .frame(width: geo.size.width, height: geo.size.height)
                } else {
                    ProgressView()
                        .controlSize(.small)
                        .tint(.white)
                        .frame(width: geo.size.width, height: geo.size.height)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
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
    var onDismissFocus: (() -> Void)? = nil

    var body: some View {
        ZStack {
            if let player = controller.player {
                PassthroughPlayerLayerView(
                    player: controller.isPresentedFullscreen ? nil : player,
                    fill: controller.isPortraitVideo
                )
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if let dismiss = onDismissFocus {
                            dismiss()
                        } else {
                            controller.togglePlay()
                        }
                    }
                if controller.isBuffering && !controller.isPresentedFullscreen {
                    ProgressView()
                        .controlSize(.small)
                        .tint(.white)
                        .padding(10)
                        .background(Color.black.opacity(0.45), in: Circle())
                        .allowsHitTesting(false)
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

private struct ReelAudioTime: View {
    @ObservedObject var controller: ReelMediaController

    var body: some View {
        Text(controller.failed ? "Audio unavailable" : controller.timeLabel)
    }
}

// Read short windows of local audio only during playback. No extra player,
// microphone access, or full-track waveform allocation is needed.
actor OrbLevels {
    private var file: AVAudioFile?
    private var buffer: AVAudioPCMBuffer?
    private var opened = false

    func sample(_ url: URL, at seconds: Double) -> Double {
        if !opened {
            opened = true
            if url.isFileURL, let source = try? AVAudioFile(forReading: url) {
                file = source
                buffer = AVAudioPCMBuffer(pcmFormat: source.processingFormat, frameCapacity: 2048)
            }
        }
        guard let file, let buffer, seconds.isFinite else { return 0 }
        let position = AVAudioFramePosition(seconds * file.processingFormat.sampleRate)
        guard position >= 0, position < file.length else { return 0 }
        file.framePosition = position
        do { try file.read(into: buffer) } catch { return 0 }
        guard let data = buffer.floatChannelData, buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<Int(buffer.frameLength) { sum += data[0][i] * data[0][i] }
        return min(1, 3 * sqrt(Double(sum) / Double(buffer.frameLength)))
    }
}

private struct AudioOrb: View {
    @ObservedObject var controller: ReelMediaController
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var level = 0.0

    var body: some View {
        let moving = controller.isPlaying && !reduce
        AudioOrbVisualization(moving: moving, level: level)
        .task(id: moving) {
            guard moving, let url = controller.loadedURL else { return }
            let levels = OrbLevels()
            while !Task.isCancelled {
                let next: Double
                if let meter = controller.streamMeter { next = meter.level }
                else { next = await levels.sample(url, at: controller.currentTime) }
                guard !Task.isCancelled else { return }
                level += (next - level) * (next > level ? 0.8 : 0.32)
                try? await Task.sleep(for: .milliseconds(85))
            }
        }
    }
}

private struct ReelAudioCanvas: View {
    let media: FeedMediaInfo
    @ObservedObject var controller: ReelMediaController
    var dimmed: Bool = false
    @Environment(\.colorScheme) private var scheme

    private var extLabel: String {
        let ext = (media.path as NSString).pathExtension.uppercased()
        return ext.isEmpty ? "AUDIO" : "\(ext) · AUDIO"
    }

    private var fileName: String {
        (media.displayPath as NSString).lastPathComponent
    }

    var body: some View {
        GeometryReader { geo in
            let compact = geo.size.height < 360
            let diameter = min(geo.size.width * 0.62, min(215, max(48, geo.size.height - (compact ? 100 : 340))))

            ZStack {
                RadialGradient(
                    colors: [Color(red: 0.36, green: 0.54, blue: 1.0).opacity(scheme == .dark ? 0.22 : 0.12), .clear],
                    center: UnitPoint(x: 0.5, y: compact ? 0.5 : 0.34),
                    startRadius: 10,
                    endRadius: compact ? 160 : 240
                )

                VStack(spacing: compact ? 10 : 14) {
                    if !compact || geo.size.height >= 240 {
                        Text(extLabel)
                            .font(.system(size: compact ? 9.5 : 10.5, weight: .bold, design: .monospaced))
                            .tracking(0.8)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, compact ? 8 : 10).padding(.vertical, compact ? 3.5 : 5)
                            .background(Color.primary.opacity(0.06), in: Capsule())
                            .overlay(Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.75))
                    }

                    AudioOrb(controller: controller)
                        .frame(width: diameter, height: diameter)
                        .overlay { if controller.isLoading || controller.isBuffering { ProgressView().controlSize(.small) } }

                    VStack(spacing: compact ? 2 : 4) {
                        Text(fileName)
                            .font(.system(size: compact ? 11.5 : 12.5, weight: .semibold, design: .monospaced))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        ReelAudioTime(controller: controller)
                            .font(.system(size: compact ? 10.5 : 11.5, weight: .medium, design: .monospaced))
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, compact ? 14 : 24)
                .padding(.bottom, compact ? 0 : 210)
                .opacity(dimmed ? 0.10 : 1)
                .blur(radius: dimmed ? 6 : 0)
                .animation(Motion.micro, value: dimmed)
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
    }
}

/// Pure AVPlayerLayer NSView that forwards scrollWheel events straight to the
/// enclosing SwiftUI vertical paging ScrollView so doomscrolling never stalls on video.
private struct PassthroughPlayerLayerView: NSViewRepresentable {
    let player: AVPlayer?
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
    var onScrub: (Int) -> Void
    @State private var hovering = false
    @State private var dragging = false

    private var active: Bool { hovering || dragging }

    var body: some View {
        GeometryReader { geo in
            let w = max(1, geo.size.width)
            let fill = w * CGFloat(controller.progress)
            let barH: CGFloat = active ? 5 : ReelLayout.barHeight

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
            .padding(.bottom, 3)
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
                        if !dragging {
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
        .frame(height: ReelLayout.controlsWithProgress)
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
