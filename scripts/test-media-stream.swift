import AVFoundation

@main struct StreamTest {
    @MainActor static func main() async throws {
        for ext in CommandLine.arguments.dropFirst(2) {
            var request = URLRequest(url: URL(string: CommandLine.arguments[1] + ext)!)
            request.setValue("Bearer fixture", forHTTPHeaderField: "Authorization")
            let stream = MediaStream(request: request, extension: ext)
            let item = AVPlayerItem(asset: stream.asset)
            item.preferredForwardBufferDuration = 5
            let player = AVPlayer(playerItem: item)
            player.isMuted = true
            let duration = try await stream.asset.load(.duration).seconds
            guard duration > 2 else { fatalError("Missing duration") }
            let meter = StreamMeter()
            if ext == "wav", let track = try await stream.asset.loadTracks(withMediaType: .audio).first {
                meter.attach(to: item, track: track)
            }
            player.play()
            for _ in 0..<300 {
                if player.currentTime().seconds > 0.2 || item.status == .failed { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            guard player.currentTime().seconds > 0.2 else { fatalError("No playback: \(String(describing: item.error))") }
            player.pause()
            let target = duration * 0.85
            let ok = await player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
            guard ok && abs(player.currentTime().seconds - target) < 0.5 else { fatalError("Seek failed at \(player.currentTime().seconds), expected \(target)") }
            player.play()
            for _ in 0..<300 {
                if player.currentTime().seconds > target + 0.2 && (ext != "wav" || meter.level > 0) { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            guard player.currentTime().seconds > target + 0.2 && (ext != "wav" || meter.level > 0) else { fatalError("No playback after seeking") }
            print("PASS", ext, "duration", duration, "seek", player.currentTime().seconds)
            player.pause()
            stream.cancel()
        }
    }
}
