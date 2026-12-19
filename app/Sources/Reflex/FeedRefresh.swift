import Foundation

/// Writes go out immediately with the reply IDs the reader actually saw.
/// Share a trailing snapshot fetch across a burst, including revision polls.
@MainActor
final class FeedRefresh {
    private let delay: Duration
    private let fetch: @MainActor () async -> Void
    private var scheduled: Task<Void, Never>?
    private var latest: Task<Void, Never>?
    private var queued = false
    private var pendingReads = Set<Read>()

    private struct Read: Hashable {
        let post: String
        let replies: [String]
    }

    init(delay: Duration = .milliseconds(450), fetch: @escaping @MainActor () async -> Void) {
        self.delay = delay
        self.fetch = fetch
    }

    func read(post: String, replies: [String], send: @escaping @MainActor (String, [String]) async -> Bool) {
        let read = Read(post: post, replies: replies)
        guard pendingReads.insert(read).inserted else { return }
        Task {
            let success = await send(post, replies)
            pendingReads.remove(read)
            if success { schedule() }
        }
    }

    func schedule() {
        // A fixed window also bounds the delay during continuous scrolling.
        guard scheduled == nil else { return }
        scheduled = Task {
            do { try await Task.sleep(for: delay) } catch { return }
            scheduled = nil
            await refresh()
        }
    }

    func refresh() async {
        scheduled?.cancel()
        scheduled = nil
        // An explicit refresh (including reopening) must include any writes
        // completed after an older request started. Never apply out of order.
        if queued, let latest {
            await latest.value
            return
        }
        // At most one fetch can wait behind an in-flight request. New polls
        // cannot extend the wait for callers already opening the feed.
        let previous = latest
        queued = true
        let task = Task {
            await previous?.value
            queued = false
            await fetch()
        }
        latest = task
        await task.value
    }
}
