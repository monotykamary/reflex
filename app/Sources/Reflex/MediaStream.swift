import AVFoundation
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
