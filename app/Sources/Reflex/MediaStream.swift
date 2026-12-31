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
    private var contentLength: Int64?

    private static let blockSize: Int64 = 512 * 1024
    private static let maxCachedBytes = 64 * 1024 * 1024

    private var cachedBlocks: [Int64: (data: Data, tick: UInt64)] = [:]
    private var cachedBytes = 0
    private var cacheTick: UInt64 = 0

    private final class InflightBlock {
        let task: Task<Data, Error>
        var waiters: Set<UUID> = []
        init(task: Task<Data, Error>) { self.task = task }
    }
    private var inflight: [Int64: InflightBlock] = [:]

    init(request: URLRequest, extension ext: String) {
        self.request = request
        self.asset = AVURLAsset(url: URL(string: "reflex-stream://media/\(UUID().uuidString)")!.appendingPathExtension(ext))
        super.init()
        asset.resourceLoader.setDelegate(self, queue: .main)
    }

    func cancel() {
        tasks.values.forEach { $0.cancel() }
        tasks.removeAll()
        inflight.values.forEach { $0.task.cancel() }
        inflight.removeAll()
        cachedBlocks.removeAll()
        cachedBytes = 0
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

    private func populateContentInfo(_ loading: AVAssetResourceLoadingRequest, size: Int64) {
        if let info = loading.contentInformationRequest {
            info.contentLength = size
            info.isByteRangeAccessSupported = true
            info.contentType = UTType(filenameExtension: asset.url.pathExtension)?.identifier
        }
    }

    private func cachedBlock(_ index: Int64) -> Data? {
        guard let entry = cachedBlocks[index] else { return nil }
        cacheTick &+= 1
        cachedBlocks[index] = (entry.data, cacheTick)
        return entry.data
    }

    private func storeBlock(_ data: Data, for index: Int64) {
        if let prev = cachedBlocks.removeValue(forKey: index) {
            cachedBytes -= prev.data.count
        }
        cacheTick &+= 1
        cachedBlocks[index] = (data, cacheTick)
        cachedBytes += data.count
        while cachedBytes > Self.maxCachedBytes && cachedBlocks.count > 1 {
            guard let oldest = cachedBlocks.min(by: { $0.value.tick < $1.value.tick })?.key else { break }
            if let evicted = cachedBlocks.removeValue(forKey: oldest) {
                cachedBytes -= evicted.data.count
            }
        }
    }

    private func clearCache() {
        cachedBlocks.removeAll()
        cachedBytes = 0
        contentLength = nil
    }

    private func ensureHead() async throws -> Int64 {
        if let size = contentLength { return size }
        try Task.checkCancellation()
        var part = request
        part.cachePolicy = .reloadIgnoringLocalCacheData
        part.httpMethod = "HEAD"
        if let version { part.setValue(version, forHTTPHeaderField: "If-Match") }
        let (_, response) = try await URLSession.shared.data(for: part)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw URLError(.badServerResponse)
        }
        let size = http.expectedContentLength
        guard size > 0 else { throw URLError(.badServerResponse) }
        let tag = http.value(forHTTPHeaderField: "ETag")
        guard version == nil || tag == version else {
            clearCache()
            throw URLError(.resourceUnavailable)
        }
        version = tag
        contentLength = size
        return size
    }

    private func fetchBlockFromServer(_ index: Int64) async throws -> Data {
        try Task.checkCancellation()
        let blockStart = index * Self.blockSize
        let blockLast: Int64
        if let knownSize = contentLength {
            guard blockStart < knownSize else { throw URLError(.cannotDecodeContentData) }
            blockLast = min(knownSize, blockStart + Self.blockSize) - 1
        } else {
            blockLast = blockStart + Self.blockSize - 1
        }
        var part = request
        part.cachePolicy = .reloadIgnoringLocalCacheData
        if let version { part.setValue(version, forHTTPHeaderField: "If-Match") }
        part.setValue("bytes=\(blockStart)-\(blockLast)", forHTTPHeaderField: "Range")
        let (bytes, response) = try await URLSession.shared.data(for: part)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.statusCode == 206,
              let size = http.value(forHTTPHeaderField: "Content-Range")?.split(separator: "/").last.flatMap({ Int64($0) }),
              size > 0 else {
            throw URLError(.badServerResponse)
        }
        let tag = http.value(forHTTPHeaderField: "ETag")
        guard version == nil || tag == version else {
            clearCache()
            throw URLError(.resourceUnavailable)
        }
        version = tag
        contentLength = size
        let expectedEnd = min(blockLast + 1, size)
        guard expectedEnd > blockStart, bytes.count == Int(expectedEnd - blockStart),
              http.value(forHTTPHeaderField: "Content-Range") == "bytes \(blockStart)-\(expectedEnd - 1)/\(size)"
        else { throw URLError(.cannotDecodeContentData) }
        storeBlock(bytes, for: index)
        return bytes
    }

    private func loadBlock(_ index: Int64) async throws -> Data {
        if let hit = cachedBlock(index) { return hit }
        let entry: InflightBlock
        if let existing = inflight[index] {
            entry = existing
        } else {
            let task = Task<Data, Error> { [weak self] in
                guard let self else { throw CancellationError() }
                defer { self.inflight[index] = nil }
                return try await self.fetchBlockFromServer(index)
            }
            entry = InflightBlock(task: task)
            inflight[index] = entry
        }
        let waiterID = UUID()
        entry.waiters.insert(waiterID)
        let leave: @MainActor () -> Void = { [weak self] in
            guard entry.waiters.remove(waiterID) != nil else { return }
            guard let self, self.inflight[index] === entry, entry.waiters.isEmpty else { return }
            entry.task.cancel()
            self.inflight[index] = nil
        }
        return try await withTaskCancellationHandler {
            defer { leave() }
            return try await entry.task.value
        } onCancel: {
            Task { @MainActor in leave() }
        }
    }

    private func fill(_ loading: AVAssetResourceLoadingRequest) async throws {
        let data = loading.dataRequest
        if data == nil {
            let size = try await ensureHead()
            populateContentInfo(loading, size: size)
            return
        }
        guard let data else { return }
        var start = data.currentOffset
        var end = Int64.max
        if !data.requestsAllDataToEndOfResource {
            end = data.requestedOffset + Int64(data.requestedLength)
        }
        if let knownSize = contentLength {
            populateContentInfo(loading, size: knownSize)
            end = min(end, knownSize)
        }
        var lookahead: [Int64: Task<Data, Error>] = [:]
        defer { lookahead.values.forEach { $0.cancel() } }
        let parallelWindow: Int64 = 3

        while start < end {
            try Task.checkCancellation()
            let index = start / Self.blockSize
            let blockStart = index * Self.blockSize

            // Kick off up to `parallelWindow` subsequent blocks within the requested
            // range concurrently so multi-block seeks and startup buffer fill in parallel.
            if let knownSize = contentLength {
                let effectiveEnd = min(end, knownSize)
                let lastIndex = max(index, (effectiveEnd - 1) / Self.blockSize)
                let upper = min(lastIndex, index + parallelWindow)
                if upper > index {
                    for ahead in (index + 1)...upper where lookahead[ahead] == nil && cachedBlocks[ahead] == nil {
                        lookahead[ahead] = Task { [weak self] in
                            guard let self else { throw CancellationError() }
                            return try await self.loadBlock(ahead)
                        }
                    }
                }
            }

            let blockData: Data
            if let pending = lookahead.removeValue(forKey: index) {
                blockData = try await pending.value
            } else {
                blockData = try await loadBlock(index)
            }
            try Task.checkCancellation()
            guard let size = contentLength else { throw URLError(.badServerResponse) }
            populateContentInfo(loading, size: size)
            end = min(end, size)
            let blockEnd = blockStart + Int64(blockData.count)
            let next = min(end, blockEnd)
            guard next > start else { throw URLError(.cannotDecodeContentData) }
            let sliceStart = Int(start - blockStart)
            let sliceEnd = Int(next - blockStart)
            if sliceStart == 0 && sliceEnd == blockData.count {
                data.respond(with: blockData)
            } else {
                data.respond(with: blockData.subdata(in: sliceStart..<sliceEnd))
            }
            start = next
        }
    }
}
