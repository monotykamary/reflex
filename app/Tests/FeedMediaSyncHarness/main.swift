import AppKit
import CoreImage
import AVFoundation
import Foundation
import Combine
import SwiftUI

// Minimal stubs matching Reflex app types so the real FeedMediaView.swift
// (ReelMediaController + FullscreenVideoPresenter) compiles and executes verbatim.
struct FeedMediaInfo: Codable, Hashable, Identifiable {
    var path: String
    var displayPath: String
    var kind: String
    var machine: String
    var mime: String
    var id: String { "\(machine):\(path)" }
}

final class Client {
    static let local = Client()
    func mediaRequest(path: String, machine: String) -> URLRequest? { nil }
    func fetchMedia(path: String, machine: String) async -> Data? { nil }
}

@MainActor
final class InboxModel: ObservableObject {
    static let shared = InboxModel()
    @Published var shown = true
    @Published var videoFullScreen = false
    @Published var muted = true
}

enum Motion {
    static let micro: Animation = .easeOut(duration: 0.12)
}

enum `Type` {
    static let meta: Font = .system(size: 11)
}

nonisolated(unsafe) var fails = 0
func check(_ ok: Bool, _ what: String) {
    print((ok ? "PASS " : "FAIL ") + what)
    if !ok { fails += 1 }
}

let videoPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "site/assets/doomscroll.mp4"
let media = FeedMediaInfo(
    path: videoPath,
    displayPath: (videoPath as NSString).lastPathComponent,
    kind: "video",
    machine: "",
    mime: "video/mp4"
)

@MainActor
func checkScreenshotRange() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let ctx = CIContext()
    let pq = CGColorSpace(name: CGColorSpace.itur_2100_PQ)!
    let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
    let extent = CGRect(x: 0, y: 0, width: 3000, height: 256)
    let hdr = CIImage(color: CIColor(red: 0.75, green: 0.75, blue: 0.75, alpha: 1, colorSpace: pq)!)
        .cropped(to: extent)
    let base = CIImage(color: CIColor(red: 0.9, green: 0.9, blue: 0.9)).cropped(to: extent)
    for name in ["pq.png", "pq.heic", "gain.jpg", "sdr.jpg"] {
        let url = folder.appendingPathComponent(name)
        switch name {
        case "pq.png": try ctx.writePNGRepresentation(of: hdr, to: url, format: .RGBA16, colorSpace: pq)
        case "pq.heic": try ctx.writeHEIF10Representation(of: hdr, to: url, colorSpace: pq)
        default:
            try ctx.writeJPEGRepresentation(of: base, to: url, colorSpace: srgb,
                                            options: name == "gain.jpg" ? [.hdrImage: hdr] : [:])
        }
        let item = FeedMediaInfo(path: url.path, displayPath: name, kind: "image", machine: "", mime: "")
        guard let preview = await MediaCache.shared.loadImage(item) else {
            check(false, "decode \(name)")
            continue
        }
        var rgba = [Float](repeating: 0, count: 4)
        ctx.render(CIImage(cgImage: preview), toBitmap: &rgba, rowBytes: 16,
                   bounds: CGRect(x: 0, y: 0, width: 1, height: 1), format: .RGBAf,
                   colorSpace: CGColorSpace(name: CGColorSpace.extendedLinearSRGB)!)
        let expected: ClosedRange<Float> = name == "sdr.jpg" ? 0.75...0.82 : 4.5...5.2
        check(preview.width == 1024 && expected.contains(rgba[0]),
              "screenshot \(name) preserves range at thumbnail size (linear red \(rgba[0]))")
    }
}

let group = DispatchGroup()
group.enter()
Task { @MainActor in
    defer { group.leave() }

    // AVKit controls are first responders. Escape must arrive before a
    // focused view has an opportunity to swallow it.
    _ = NSApplication.shared
    final class Consumer: NSView {
        override var acceptsFirstResponder: Bool { true }
        var received: [UInt16] = []
        override func keyDown(with event: NSEvent) { received.append(event.keyCode) }
    }
    let window = FullscreenMediaWindow(contentRect: NSRect(x: 0, y: 0, width: 100, height: 80),
                                       styleMask: .borderless, backing: .buffered, defer: false)
    let view = Consumer()
    window.contentView = view
    check(window.makeFirstResponder(view), "focused playback control")
    var exits = 0
    window.onEscape = { exits += 1 }
    for (key, chars) in [(UInt16(53), "\u{1b}"), (0, "a")] {
        let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                                windowNumber: window.windowNumber, context: nil, characters: chars,
                                charactersIgnoringModifiers: chars, isARepeat: false, keyCode: key)!
        window.sendEvent(e)
    }
    check(exits == 1 && view.received == [0], "Escape dismisses fullscreen once and other keys reach the focused control")

    var fetches = 0
    var writes = [[String]]()
    let refresh = FeedRefresh(delay: .milliseconds(60)) { fetches += 1 }
    for replies in [["a"], ["a"], ["a", "b"]] {
        refresh.read(post: "p", replies: replies) { _, ids in
            writes.append(ids)
            return true
        }
    }
    refresh.schedule() // The revision poll can overlap the writes.
    for _ in 0..<100 where fetches == 0 {
        try? await Task.sleep(for: .milliseconds(10))
    }
    check(writes.count == 2 && writes.contains(["a"]) && writes.contains(["a", "b"]),
          "concurrent duplicate reads coalesce without dropping new reply IDs")
    check(fetches == 1, "read burst and revision poll share a snapshot (got \(fetches))")
    refresh.schedule()
    await refresh.refresh()
    check(fetches == 2, "reopening fetches immediately (got \(fetches))")
    try? await Task.sleep(for: .milliseconds(120))
    check(fetches == 2, "reopening cancels the redundant delayed fetch (got \(fetches))")

    var resumeFirst: CheckedContinuation<Void, Never>?
    var snapshots = 0
    let serial = FeedRefresh {
        snapshots += 1
        if snapshots == 1 { await withCheckedContinuation { resumeFirst = $0 } }
    }
    let first = Task { await serial.refresh() }
    while resumeFirst == nil { await Task.yield() }
    let followUps = (0..<4).map { _ in Task { await serial.refresh() } }
    try? await Task.sleep(for: .milliseconds(40))
    check(snapshots == 1, "a slow snapshot cannot race a new one")
    resumeFirst?.resume()
    await first.value
    for task in followUps { await task.value }
    check(snapshots == 2, "overlapping refreshes share one follow-up fetch")

    do { try await checkScreenshotRange() } catch { check(false, "HDR fixtures \(error)") }
    var image = media
    image.path = (videoPath as NSString).deletingLastPathComponent + "/doomscroll-poster.jpg"
    image.kind = "image"
    let preview = await MediaCache.shared.loadImage(image)
    check(preview != nil && preview === MediaCache.shared.cachedImage(for: image.id),
          "decoded poster is cached for reuse")

    let idle = ReelMediaController()
    let stage = NSHostingView(rootView: FeedReelMediaStage(
        media: [media], slideIndex: .constant(0), isActive: false, paused: false, controller: idle
    ))
    window.contentView = stage
    window.orderFrontRegardless()
    try? await Task.sleep(for: .milliseconds(100))
    check(idle.loadedMediaId == nil && idle.player == nil, "offscreen neighbor does not construct a player")
    func story(paused: Bool) -> FeedReelMediaStage {
        FeedReelMediaStage(media: [image, media], slideIndex: .constant(0),
                           isActive: true, paused: paused, controller: idle)
    }
    stage.rootView = story(paused: false)
    try? await Task.sleep(for: .milliseconds(300))
    stage.rootView = story(paused: true)
    try? await Task.sleep(for: .milliseconds(100))
    let progress = idle.clock.imageProgress
    try? await Task.sleep(for: .milliseconds(240))
    check(progress > 0 && idle.clock.imageProgress == progress, "composer freezes screenshot progress")
    stage.rootView = story(paused: false)
    try? await Task.sleep(for: .milliseconds(200))
    check(idle.clock.imageProgress > progress, "screenshot continues from held position on blur")
    idle.togglePlay(imageStory: true)
    let held = idle.clock.imageProgress
    try? await Task.sleep(for: .milliseconds(200))
    check(idle.clock.imageProgress == held, "manual pause freezes screenshot without a player")
    idle.togglePlay(imageStory: true)
    try? await Task.sleep(for: .milliseconds(200))
    check(idle.clock.imageProgress > held, "manual play resumes screenshot progress")
    window.orderOut(nil)
    window.contentView = nil

    // 1. Load the video via ReelMediaController (same path as FeedReelMediaStage)
    let ctrl = ReelMediaController()
    ctrl.isCardActive = true
    InboxModel.shared.shown = true
    InboxModel.shared.muted = true

    var openedPath: String?
    ctrl.onPlayback = { item, result in
        if result == "opened" { openedPath = item.path }
    }
    let p1 = await ctrl.ensureLoaded(media: media, autoPlay: true, muted: true, loopOnEnd: false)
    guard let player = p1 else {
        check(false, "ensureLoaded should return a live AVPlayer for \(videoPath)")
        return
    }
    check(ctrl.player === player, "controller holds the loaded AVPlayer")
    check(ctrl.isCurrentlyPlaying, "controller starts playing when autoPlay=true")
    check(player.isMuted == true, "inline player starts muted per InboxModel.shared.muted")

    for _ in 0..<100 where openedPath == nil {
        try? await Task.sleep(for: .milliseconds(20))
    }
    check(openedPath == media.path, "ready player reports the opened attachment")
    var broadcasts = 0
    let observer = ctrl.objectWillChange.sink { broadcasts += 1 }
    ctrl.currentTime = 1
    ctrl.clock.imageProgress = 0.5
    check(broadcasts == 0, "clock ticks do not publish card-wide changes")
    observer.cancel()

    // 2. Seek to an exact mid-GOP timestamp (4.0s, halfway between 0.0s and 8.17s keyframes)
    ctrl.seek(toSeconds: 4.0)
    try? await Task.sleep(for: .milliseconds(120))
    let tBeforeFs = player.currentTime().seconds
    check(abs(tBeforeFs - 4.0) < 0.5, "seek(toSeconds:) seeks accurately to ~4.0s (got \(tBeforeFs))")

    var draft = CommentTime()
    ctrl.focusComment(&draft)
    let captured = draft.ms
    try? await Task.sleep(for: .milliseconds(180))
    check(abs(Double(captured) / 1000 - player.currentTime().seconds) < 0.01 && ctrl.userPaused,
          "comment captures and freezes the playhead")
    draft.blur(true)
    ctrl.togglePlay()
    try? await Task.sleep(for: .milliseconds(350))
    ctrl.focusComment(&draft)
    try? await Task.sleep(for: .milliseconds(150))
    check(draft.ms == captured && abs(player.currentTime().seconds - Double(captured) / 1000) < 0.05,
          "refocusing a draft rewinds playback to the capture")
    draft.blur(true)
    ctrl.togglePlay()
    ctrl.scrubComment(&draft, to: 0)
    ctrl.seek(toSeconds: 0)
    check(draft.pinned && draft.ms == 0 && ctrl.userPaused, "scrubbing to zero keeps the draft pinned")
    ctrl.scrubComment(&draft, to: 2375)
    ctrl.seek(toSeconds: 2.375)
    draft.complete(false)
    ctrl.seek(toSeconds: 5)
    try? await Task.sleep(for: .milliseconds(100))
    ctrl.focusComment(&draft)
    check(draft.ms == 2375, "last scrub survives failed delivery and refocus")
    draft.complete(true)
    check(!draft.pinned, "sent comment releases the capture")
    try? await Task.sleep(for: .milliseconds(120))
    check(abs(player.currentTime().seconds - 2.375) < 0.05 && !ctrl.isPlaying, "comment seeks without autoplay")
    ctrl.seek(toSeconds: tBeforeFs)
    ctrl.togglePlay()
    // 3. Hand off to FullscreenVideoPresenter: must reuse the EXACT same AVPlayer,
    //    keep it playing without seeking/restarting, and mark fullscreen active.
    let idBefore = ObjectIdentifier(player)
    ctrl.beginFullscreen()
    check(ctrl.isPresentedFullscreen, "beginFullscreen marks controller as presented fullscreen")
    check(ctrl.holdCurrentStory, "beginFullscreen holds multi-slide story advancement")
    check(ctrl.player.map(ObjectIdentifier.init) == idBefore, "shared AVPlayer identity preserved entering fullscreen")

    // 4. Multi-slide video reaching end in fullscreen loops in place instead of advancing story
    var storyAdvanced = false
    ctrl.onEnded = { storyAdvanced = true }
    if let item = player.currentItem {
        NotificationCenter.default.post(name: AVPlayerItem.didPlayToEndTimeNotification, object: item)
        try? await Task.sleep(for: .milliseconds(80))
    }
    check(!storyAdvanced, "video ending in fullscreen does NOT advance hidden multi-slide story")
    check(ctrl.isPlaying, "video ending in fullscreen loops cleanly in place")

    // 5. Simulate scrubbing to 19.5s AND pausing inside fullscreen, then exiting fullscreen
    player.pause()
    await player.seek(to: CMTime(seconds: 19.5, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    ctrl.finishFullscreen(wasPlaying: false, resumePlayback: false)
    check(!ctrl.isPresentedFullscreen, "finishFullscreen clears isPresentedFullscreen")
    check(ctrl.userPaused, "pausing in fullscreen sets userPaused so syncPlayback won't force-resume")
    check(!ctrl.isPlaying && player.timeControlStatus == .paused, "feed stays paused after exiting paused fullscreen")
    check(abs(ctrl.currentTime - 19.5) < 0.05, "feed currentTime immediately syncs to exact fullscreen timestamp 19.5s (got \(ctrl.currentTime))")
    check(ctrl.player === player, "shared AVPlayer identity preserved exiting fullscreen")

    // 6. Calling prepare(autoPlay: true) after exiting paused fullscreen must respect userPaused
    ctrl.prepare(media: media, autoPlay: true, muted: true, loopOnEnd: false)
    check(!ctrl.isPlaying && player.timeControlStatus == .paused, "prepare respects userPaused and does not override paused fullscreen state")

    // 7. Re-entering fullscreen while paused and resuming in fullscreen, then exiting playing
    ctrl.beginFullscreen()
    player.play()
    await player.seek(to: CMTime(seconds: 12.25, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    ctrl.finishFullscreen(wasPlaying: true, resumePlayback: true)
    check(!ctrl.userPaused, "exiting playing fullscreen clears userPaused")
    check(ctrl.isPlaying && player.timeControlStatus != .paused, "feed continues playing seamlessly after exiting playing fullscreen")
    check(abs(ctrl.currentTime - 12.25) < 0.4, "feed currentTime stays synced at ~12.25s (got \(ctrl.currentTime))")

    // 8. In-flight prepare() race: if autoPlay flips to false while loadTask is loading,
    //    controller must NOT start playing in the background once load finishes.
    let ctrl2 = ReelMediaController()
    ctrl2.prepare(media: media, autoPlay: true, muted: true, loopOnEnd: true)
    ctrl2.prepare(media: media, autoPlay: false, muted: true, loopOnEnd: true)
    let p2 = await ctrl2.ensureLoaded(media: media, autoPlay: false, muted: true, loopOnEnd: true)
    check(p2 != nil, "second controller loads cleanly without canceling in-flight load")
    check(!ctrl2.isPlaying && (p2?.timeControlStatus == .paused), "in-flight loadTask honors updated autoPlay=false instead of stale true")

    // SwiftUI can deliver the new activation first and queue an end event
    // for the old player after it has been paused.
    ctrl2.isCardActive = true
    ctrl2.play()
    check(player.timeControlStatus == .paused && ctrl2.isCurrentlyPlaying, "activation stops the prior player first")
    ctrl.holdCurrentStory = true
    if let item = player.currentItem {
        NotificationCenter.default.post(name: AVPlayerItem.didPlayToEndTimeNotification, object: item)
        try? await Task.sleep(for: .milliseconds(80))
    }
    ctrl.play()
    check(!ctrl.isCurrentlyPlaying && !storyAdvanced, "stale end and play cannot reclaim playback")
    ctrl.isCardActive = false
    check(ctrl2.ownsPlayback, "late deactivation preserves the new owner")
    ctrl2.isCardActive = false
    ctrl2.play()
    check(!ctrl2.isCurrentlyPlaying, "an inactive card stays silent")

    ctrl.teardown()
    ctrl2.teardown()

    // The orb must respond to the actual track, including after seeking.
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
    defer { try? FileManager.default.removeItem(at: url) }
    let format = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 1)!
    let samples = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 44100)!
    samples.frameLength = samples.frameCapacity
    for i in 0..<44100 {
        samples.floatChannelData![0][i] = i < 22050 ? 0 : 0.4 * sin(Float(i) * 0.1)
    }
    do {
        let file = try AVAudioFile(forWriting: url, settings: format.settings)
        try file.write(from: samples)
    } catch { check(false, "write test signal") }
    let levels = OrbLevels()
    let loud = await levels.sample(url, at: 0.75)
    let quiet = await levels.sample(url, at: 0.1)
    check(loud > 0.7 && quiet == 0, "orb reads a tone and silence at the selected time")
    let audio = FeedMediaInfo(path: url.path, displayPath: "tone.wav", kind: "audio", machine: "", mime: "audio/wav")
    ctrl.isCardActive = true
    ctrl.requestCommentSeek(mediaID: audio.id, milliseconds: 625)
    let audioPlayer = await ctrl.ensureLoaded(media: audio, autoPlay: false, muted: true)
    try? await Task.sleep(for: .milliseconds(200))
    check(abs((audioPlayer?.currentTime().seconds ?? 0) - 0.625) < 0.02 && ctrl.userPaused,
          "timestamp jump survives switching to an unloaded audio slide")
    ctrl.teardown()
}

while group.wait(timeout: .now() + 0.02) == .timedOut {
    RunLoop.current.run(until: Date().addingTimeInterval(0.02))
}
exit(fails == 0 ? 0 : 1)
