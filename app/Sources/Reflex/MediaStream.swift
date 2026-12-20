import AVFoundation
import MediaToolbox
import Synchronization
import UniformTypeIdentifiers

/// AVFoundation owns buffering and seeking. Only authenticated, bounded requests
/// go to reflexd. The asset URL contains neither a token nor a filesystem path.
@MainActor
final class MediaStream: NSObject, @preconcurrency AVAssetResourceLoaderDelegate {
    let asset: AVURLAsset
    private let request: URLRequest
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]
    private var version: String?

    init(request: URLRequest, extension ext: String) {
        self.request = request
        self.asset = AVURLAsset(url: URL(string: "reflex-stream://media/\(UUID().uuidString)")!.appendingPathExtension(ext))
        super.init()
        asset.resourceLoader.setDelegate(self, queue: .main)
    }

    func cancel() {
        tasks.values.forEach { $0.cancel() }
        tasks.removeAll()
    }

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader, didCancel loading: AVAssetResourceLoadingRequest) {
        tasks.removeValue(forKey: ObjectIdentifier(loading))?.cancel()
    }

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource loading: AVAssetResourceLoadingRequest) -> Bool {
        let key = ObjectIdentifier(loading)
        tasks[key] = Task { [weak self] in
            guard let self else { return }
            defer { tasks[key] = nil }
            do {
                try await fill(loading)
                if !Task.isCancelled { loading.finishLoading() }
            } catch {
                if !Task.isCancelled { loading.finishLoading(with: error) }
            }
        }
        return true
    }

    private func fill(_ loading: AVAssetResourceLoadingRequest) async throws {
        let data = loading.dataRequest
        let block: Int64 = 512 * 1024
        var start = data?.currentOffset ?? 0
        var end = Int64.max
        if let data, !data.requestsAllDataToEndOfResource {
            end = data.requestedOffset + Int64(data.requestedLength)
        }
        while start < end {
            try Task.checkCancellation()
            var part = request
            part.cachePolicy = .reloadIgnoringLocalCacheData
            if let version { part.setValue(version, forHTTPHeaderField: "If-Match") }
            let last = min(end, start - start % block + block) - 1
            if data == nil { part.httpMethod = "HEAD" }
            else { part.setValue("bytes=\(start)-\(last)", forHTTPHeaderField: "Range") }
            let (bytes, response) = try await URLSession.shared.data(for: part)
            try Task.checkCancellation()
            guard let http = response as? HTTPURLResponse, http.statusCode == (data == nil ? 200 : 206),
                  let size = data == nil ? Int64(http.expectedContentLength) :
                    http.value(forHTTPHeaderField: "Content-Range")?.split(separator: "/").last.flatMap({ Int64($0) }),
                  size > 0 else { throw URLError(.badServerResponse) }
            let tag = http.value(forHTTPHeaderField: "ETag")
            guard version == nil || tag == version else { throw URLError(.resourceUnavailable) }
            version = tag
            if let info = loading.contentInformationRequest {
                info.contentLength = size
                info.isByteRangeAccessSupported = true
                info.contentType = UTType(filenameExtension: asset.url.pathExtension)?.identifier
            }
            guard let data else { return }
            end = min(end, size)
            let next = min(last + 1, size)
            guard next > start, bytes.count == next - start,
                  http.value(forHTTPHeaderField: "Content-Range") == "bytes \(start)-\(next - 1)/\(size)"
            else { throw URLError(.cannotDecodeContentData) }
            data.respond(with: bytes)
            start = next
        }
    }
}

// Read the samples already decoded by AVPlayer. Opening a second AVAudioFile
// for a remote URL would require downloading the complete track.

final class StreamMeter {
    private let amplitude = Atomic<UInt32>(0)
    private var floats = false
    var level: Double { Double(Float(bitPattern: amplitude.load(ordering: .relaxed))) }

    func attach(to item: AVPlayerItem, track: AVAssetTrack) {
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
