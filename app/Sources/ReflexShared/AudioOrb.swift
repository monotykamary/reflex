import AVFoundation
import MediaToolbox
import SwiftUI
import Synchronization

public struct AudioOrbVisualization: View {
    let moving: Bool
    let level: Double

    public init(moving: Bool, level: Double) {
        self.moving = moving
        self.level = level
    }

    public var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moving)) { frame in
            let t = moving ? frame.date.timeIntervalSinceReferenceDate : 0
            Canvas { context, size in
                let unit = min(size.width, size.height) / 220
                let energy = moving ? level : 0
                var layers = Array(repeating: Path(), count: 8)
                for row in 1..<40 {
                    let latitude = Double(row) * .pi / 40
                    let y = cos(latitude), ring = sin(latitude)
                    let count = max(4, Int(76 * ring))
                    let ripple = sin(y * 7 - t * 2.4)
                    for col in 0..<count {
                        let angle = Double(col) * 2 * .pi / Double(count) + t * 0.32 + y * 0.6
                        let x = ring * cos(angle), z = ring * sin(angle)
                        let r = unit * (88 + energy * 9 + (3 + energy * 9) * ripple * sin(2 * angle + t))
                        let light = max(0, min(1, 0.48 + z * 0.44 - x * 0.24 - y * 0.18))
                        let d = unit * (0.85 + light * 2.25)
                        let px = size.width / 2 + r * (0.94 * x - 0.34 * y)
                        let py = size.height / 2 + r * (0.34 * x + 0.94 * y)
                        layers[Int(light * 7)].addEllipse(in: CGRect(x: px - d/2, y: py - d/2, width: d, height: d))
                    }
                }
                for (i, path) in layers.enumerated() {
                    context.fill(path, with: .color(.primary.opacity(0.09 + Double(i) * 0.13)))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

// Read the samples already decoded by AVPlayer. Opening a second AVAudioFile
// for a remote URL would require downloading the complete track.

public final class StreamMeter {
    public init() {}

    private let amplitude = Atomic<UInt32>(0)
    private var floats = false
    public var level: Double { Double(Float(bitPattern: amplitude.load(ordering: .relaxed))) }

    public func attach(to item: AVPlayerItem, track: AVAssetTrack) {
        let info = Unmanaged.passRetained(self)
        var callbacks = MTAudioProcessingTapCallbacks(
            version: kMTAudioProcessingTapCallbacksVersion_0,
            clientInfo: info.toOpaque(),
            init: { _, client, storage in storage.pointee = client },
            finalize: { tap in
                Unmanaged<StreamMeter>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).release()
            },
            prepare: { tap, _, format in
                let meter = Unmanaged<StreamMeter>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
                meter.floats = format.pointee.mBitsPerChannel == 32 && format.pointee.mFormatFlags & kAudioFormatFlagIsFloat != 0
            },
            unprepare: nil,
            process: { tap, count, _, buffers, frames, flags in
                guard MTAudioProcessingTapGetSourceAudio(tap, count, buffers, flags, nil, frames) == noErr else { return }
                let meter = Unmanaged<StreamMeter>.fromOpaque(MTAudioProcessingTapGetStorage(tap)).takeUnretainedValue()
                guard meter.floats, buffers.pointee.mNumberBuffers > 0 else { return }
                let buffer = buffers.pointee.mBuffers
                let n = min(Int(frames.pointee), Int(buffer.mDataByteSize) / 4)
                guard n > 0, let samples = buffer.mData?.assumingMemoryBound(to: Float.self) else { return }
                var sum: Float = 0
                for i in 0..<n { sum += samples[i] * samples[i] }
                meter.amplitude.store(min(1, 3 * sqrt(sum / Float(n))).bitPattern, ordering: .relaxed)
            })
        var tap: MTAudioProcessingTap?
        guard MTAudioProcessingTapCreate(nil, &callbacks, kMTAudioProcessingTapCreationFlag_PreEffects, &tap) == noErr else {
            info.release()
            return
        }
        let input = AVMutableAudioMixInputParameters(track: track)
        input.audioTapProcessor = tap
        let mix = AVMutableAudioMix()
        mix.inputParameters = [input]
        item.audioMix = mix
    }
}
