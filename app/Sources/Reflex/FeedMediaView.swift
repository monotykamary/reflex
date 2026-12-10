import AppKit
import AVFoundation
import AVKit
import SwiftUI

// Instagram-style visual media previews for Reflex's upgraded Inbox.
// Converts local and remote image/video paths in agent posts into inline
// carousels with native NSImage rendering, AVPlayer video playback, and
// one-click Preview / Finder reveal.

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
        let safeExt = ext.isEmpty ? "mp4" : ext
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

struct FeedMediaCarousel: View {
    let media: [FeedMediaInfo]
    @State private var index = 0

    private var current: FeedMediaInfo? {
        guard !media.isEmpty else { return nil }
        return media[max(0, min(index, media.count - 1))]
    }

    var body: some View {
        if let item = current {
            VStack(alignment: .leading, spacing: 6) {
                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color.black.opacity(0.88))

                    if item.kind == "video" {
                        FeedVideoStage(media: item)
                            .id(item.id)
                    } else {
                        FeedImageStage(media: item)
                            .id(item.id)
                    }

                    if media.count > 1 {
                        HStack {
                            navButton("chevron.left", enabled: index > 0) {
                                withAnimation(Motion.micro) { index = max(0, index - 1) }
                            }
                            Spacer()
                            navButton("chevron.right", enabled: index < media.count - 1) {
                                withAnimation(Motion.micro) { index = min(media.count - 1, index + 1) }
                            }
                        }
                        .padding(.horizontal, 8)
                    }

                    VStack {
                        HStack {
                            if item.kind == "video" {
                                Label("Video", systemImage: "film")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 7).padding(.vertical, 3)
                                    .background(.black.opacity(0.62), in: Capsule())
                            }
                            Spacer()
                            if media.count > 1 {
                                Text("\(index + 1) / \(media.count)")
                                    .font(.system(size: 10, weight: .semibold, design: .rounded))
                                    .monospacedDigit()
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 7).padding(.vertical, 3)
                                    .background(.black.opacity(0.62), in: Capsule())
                            }
                        }
                        .padding(8)
                        Spacer()
                        if media.count > 1 {
                            HStack(spacing: 5) {
                                ForEach(0..<media.count, id: \.self) { i in
                                    Circle()
                                        .fill(i == index ? Color.white : Color.white.opacity(0.38))
                                        .frame(width: i == index ? 6 : 5, height: i == index ? 6 : 5)
                                        .onTapGesture {
                                            withAnimation(Motion.micro) { index = i }
                                        }
                                }
                            }
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.black.opacity(0.45), in: Capsule())
                            .padding(.bottom, 8)
                        }
                    }
                }
                .frame(maxWidth: .infinity)
                .frame(height: 256)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.75)
                )

                HStack(spacing: 6) {
                    Image(systemName: item.kind == "video" ? "play.rectangle" : "photo")
                        .font(.system(size: 10))
                        .foregroundStyle(.tertiary)
                    Text(item.displayPath)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer()
                    Button {
                        openExternal(item)
                    } label: {
                        Label("Open", systemImage: "arrow.up.forward.square")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help("Open \(item.displayPath) in Preview / QuickTime")
                }
                .padding(.horizontal, 2)
            }
            .onChange(of: media.count) { _, count in
                if index >= count { index = max(0, count - 1) }
            }
        }
    }

    private func navButton(_ symbol: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 26, height: 26)
                .background(.black.opacity(0.55), in: Circle())
        }
        .buttonStyle(.plain)
        .opacity(enabled ? 1 : 0)
        .disabled(!enabled)
    }

    private func openExternal(_ media: FeedMediaInfo) {
        Task {
            guard let url = await MediaCache.shared.resolvePlayableURL(media) else { return }
            NSWorkspace.shared.open(url)
        }
    }
}

private struct FeedImageStage: View {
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
                    .onTapGesture {
                        Task {
                            if let url = await MediaCache.shared.resolvePlayableURL(media) {
                                NSWorkspace.shared.open(url)
                            }
                        }
                    }
            } else if failed {
                VStack(spacing: 6) {
                    Image(systemName: "photo.badge.exclamationmark")
                        .font(.system(size: 22))
                        .foregroundStyle(.white.opacity(0.6))
                    Text("Preview unavailable")
                        .font(Type.meta)
                        .foregroundStyle(.white.opacity(0.7))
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

private struct FeedVideoStage: View {
    let media: FeedMediaInfo
    @State private var player: AVPlayer?
    @State private var failed = false

    var body: some View {
        Group {
            if let player {
                InlinePlayerView(player: player)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if failed {
                VStack(spacing: 6) {
                    Image(systemName: "film.stack")
                        .font(.system(size: 22))
                        .foregroundStyle(.white.opacity(0.6))
                    Text("Video unavailable")
                        .font(Type.meta)
                        .foregroundStyle(.white.opacity(0.7))
                }
            } else {
                ProgressView()
                    .controlSize(.small)
                    .tint(.white)
            }
        }
        .task(id: media.id) {
            guard let url = await MediaCache.shared.resolvePlayableURL(media) else {
                failed = true
                return
            }
            let p = AVPlayer(url: url)
            p.actionAtItemEnd = .pause
            player = p
        }
        .onDisappear {
            player?.pause()
            player = nil
        }
    }
}

/// Native macOS AVPlayerView with inline transport controls, scrubbing, and
/// mute/fullscreen toggles inside the feed card.
private struct InlinePlayerView: NSViewRepresentable {
    let player: AVPlayer

    func makeNSView(context: Context) -> AVPlayerView {
        let v = AVPlayerView()
        v.controlsStyle = .inline
        v.showsFullScreenToggleButton = true
        v.videoGravity = .resizeAspect
        v.player = player
        return v
    }

    func updateNSView(_ v: AVPlayerView, context: Context) {
        if v.player !== player {
            v.player = player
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
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .rayPill(Capsule())
                        }
                        .buttonStyle(.plain)
                        .help("Open \(file.displayPath)")
                    }
                }
            }
        }
    }
}
