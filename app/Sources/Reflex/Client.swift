import CoreGraphics
import Foundation

// macOS bindings for ReflexShared.ReflexAPIClient (`Client`), plus the macOS Store.

typealias Client = ReflexAPIClient

extension ReflexAPIClient {
    static var local: Client {
        Client(base: URL(string: "http://127.0.0.1:\(Settings.shared.port)")!, token: Settings.daemonToken)
    }

    /// Route a request with local macOS routing memory.
    func route(_ text: String, dry: Bool = false) async throws -> RouteResponse {
        try await routeWithMemory(text, memory: await Memory.shared.context(for: text), dry: dry)
    }

    /// Jev's live ranking for the Ask bar's list with local macOS routing memory.
    func candidates(_ text: String, harness: String?, machine: String? = nil, images: [String] = []) async throws -> CandidatesResponse {
        try await candidatesWithMemory(text, harness: harness, machine: machine, images: images, memory: await Memory.shared.context(for: text))
    }

    /// Bring an earlier session back in a new herdr workspace (resume, fork
    /// or attach), then submit `text` there if it is not empty.
    func resume(_ p: PastSession, mode: String, text: String) async throws -> PendingInfo {
        try await resume(
            cwd: p.cwd,
            kind: p.agent,
            profile: p.profile,
            session: p.id,
            mode: mode,
            text: text,
            label: "\(p.spec) · \(p.title.prefix(40))"
        )
    }
}

@MainActor
final class Store: ObservableObject {
    static let shared = Store()

    @Published private(set) var state = StateInfo.empty
    /// Latest server timestamp (ms) from reflexd, kept off `@Published` so
    /// unchanged snapshots don't trigger SwiftUI view rebuilds.
    private(set) var serverNow: Int = 0
    @Published private(set) var connected = false
    /// When reflexd last answered (DaemonWatch restarts one that stops).
    private(set) var lastOK = Date()
    /// Agents herdr-core lost (a restart), asked for every few seconds.
    @Published private(set) var stopped: [StoppedInfo] = []
    /// Sessions currently waking a sandbox or starting up, shown optimistically
    /// until their real agent pane appears (or their dispatch settles/fails).
    @Published private(set) var starting: [StartingSession] = []
    private var lastAppliedPoll = ContinuousClock.now
    private var stoppedAt = Date.distantPast
    /// Resumed or dismissed: gone at once, not back while the core still lists it.
    private var leaving: Set<String> = []
    /// Panes being closed (or confirmed ended by herdr-core): gone at once from
    /// lists, windows and MissingHold through stale daemon snapshots.
    private final class ClosingEntry {
        var phase = SessionClose.pending
        var confirmedAt: ContinuousClock.Instant?

        func advance(_ event: SessionClose.Event) -> Bool {
            guard let next = phase.next(event) else { return false }
            if next == .confirmed && confirmedAt == nil { confirmedAt = .now }
            phase = next
            return true
        }
    }
    private var closing: [String: ClosingEntry] = [:]
    /// Published for SteadyRows so intentionally closed rows leave immediately
    /// instead of sitting dimmed for the unexpected-blip grace period.
    @Published private(set) var closingPanes: Set<String> = []
    /// Optimistic pending answers until reflexd reports the real pending/clear.
    private var answering: [Int: (pending: PendingInfo, at: Date, waking: Bool)] = [:]
    /// Bumped per pane when a dispatch to it ran — the receiving bead pulses.
    @Published private(set) var pulses: [String: Int] = [:]
    /// A question that just arrived, surfaced at the edge for a few seconds.
    @Published var peek: ItemInfo?
    /// Latest live permission gate status reported by reflexd.
    @Published private(set) var gateStatus: GateStatusInfo?
    /// Continuous feed snapshot.
    @Published private(set) var feed = FeedSnapshotResponse.empty

    private var loop: Task<Void, Never>?
    private var lastFeedRev = -1
    private var gateSyncedAt = Date.distantPast
    private var lastPending: [PendingInfo] = []
    private var seenItems: Set<Int>?
    /// When each pane last had a question in the inbox.
    private var askedAt: [String: (body: String, at: Date)] = [:]
    private var clearing: Set<Int> = []
    /// Another machine's agents a slow answer left out of the list, kept.
    private var missing = MissingHold()
    /// Panes currently being probed via `terminal.get` to tell a slow machine
    /// from a closed remote agent.
    private var probingMissing: Set<String> = []

    private var streamTask: Task<Void, Never>?
    private var socket: URLSessionWebSocketTask?
    private var lastPush = Date.distantPast

    func start() {
        loop?.cancel()
        streamTask?.cancel()
        socket?.cancel(with: .goingAway, reason: nil)
        streamTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                let client = Client.local
                let ws = client.stateSocket()
                self.socket = ws
                ws.resume()
                do {
                    while !Task.isCancelled {
                        let message = try await ws.receive()
                        guard self.socket === ws, client.base == Client.local.base else { break }
                        let data: Data
                        switch message {
                        case .string(let raw): data = Data(raw.utf8)
                        case .data(let bytes): data = bytes
                        @unknown default: continue
                        }
                        let next = try JSONDecoder().decode(StateInfo.self, from: data)
                        guard (next.version ?? 1) == 1 else { break }
                        self.lastPush = Date()
                        await self.apply(next, started: .now)
                    }
                } catch { /* HTTP covers reconnects and older daemons. */ }
                ws.cancel(with: .goingAway, reason: nil)
                if self.socket === ws {
                    self.socket = nil
                    self.lastPush = .distantPast
                }
                try? await Task.sleep(for: .seconds(2))
            }
        }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if Date().timeIntervalSince(self.lastPush) > 9 {
                    if self.lastPush != .distantPast { self.socket?.cancel(with: .goingAway, reason: nil) }
                    await self.refresh()
                }
                try? await Task.sleep(for: .milliseconds(self.state.pending.isEmpty ? 600 : 250))
            }
        }
    }

    func refresh() async {
        let started = ContinuousClock.now
        do {
            let next = try await Client.local.state()
            await apply(next, started: started)
        } catch {
            if started >= lastAppliedPoll && connected { connected = false }
        }
    }

    private func apply(_ snapshot: StateInfo, started: ContinuousClock.Instant) async {
        guard started >= lastAppliedPoll else { return }
        lastAppliedPoll = started
        var next = snapshot
        let now = Date()
        // A missing row can precede a stale snapshot. Keep the full 15s
        // grace period, counting only polls started after confirmation.
        let rawPanes = Set(next.agents.map(\.pane))
        for (pane, entry) in closing {
            let expired = entry.confirmedAt.map { $0.duration(to: started) >= .seconds(15) } ?? false
            if !entry.advance(expired ? .expired : rawPanes.contains(pane) ? .present : .absent) {
                closing[pane] = nil
                closingPanes.remove(pane)
            }
        }
        if !closing.isEmpty {
            for pane in closing.keys { missing.forget(pane) }
            next.agents.removeAll { closing[$0.pane] != nil }
            next.inbox.removeAll { closing[$0.pane] != nil && $0.kind != "route" }
            next.pending.removeAll { p in p.action.pane.map { closing[$0] != nil } ?? false }
        }
        // Being cleared: gone at once, not back for a poll or two.
        clearing.formIntersection(next.inbox.map(\.id))
        next.inbox.removeAll { clearing.contains($0.id) }
        // Optimistic answers stay visible until reflexd's real pending or
        // cleared inbox reflects them.
        let inboxIDs = Set(next.inbox.map(\.id))
        let pendingItems = Set(next.pending.map(\.item))
        for (id, entry) in answering {
            let limit: TimeInterval = entry.waking ? 240 : 10
            if !inboxIDs.contains(id) || pendingItems.contains(id) || now.timeIntervalSince(entry.at) > limit {
                answering[id] = nil
            } else {
                next.pending.append(entry.pending)
            }
        }
        holdMissing(&next)
        observe(next)
        serverNow = next.now
        if !next.sameContent(as: state) {
            state = next
        }
        let feedRev = next.feed?.rev ?? 0
        if feedRev != lastFeedRev {
            lastFeedRev = feedRev
            feedRefresh.schedule()
        }
        reconcileStarting(with: next, now: now)
        Asks.shared.forget(keeping: Set(next.inbox.filter { $0.kind == "ask" }.map(\.pane)))
        lastOK = Date()
        if Date().timeIntervalSince(stoppedAt) > 3 { await refreshStopped() }
        if Settings.shared.gateMode != "off", Date().timeIntervalSince(gateSyncedAt) > 15 {
            await syncGateConfig()
        }
        // `herdr`: whether your agents can be reached (herdr-core, or herdr).
        // Without herdr-core installed, sessions start in herdr: keep it up.
        if Settings.shared.usesCore && CoreServer.installed { CoreServer.ensure() } else { HerdrServer.ensure(reachable: next.herdr) }
        // Acknowledge passive notices for the focused session, and keep an active
        // permission prompt's auto-defer timer paused while the user is focused there.
        if let pane = watching() {
            seen(pane)
            if next.agents.first(where: { $0.pane == pane })?.deferAt != nil,
               Store.hidIdleSeconds() < 30,
               Date().timeIntervalSince(lastDeferHold[pane] ?? .distantPast) >= 8 {
                lastDeferHold[pane] = Date()
                Task { await Client.local.holdGate(pane: pane, holdSec: 15, permanent: false) }
            }
        }
        if !connected { connected = true }
    }

    /// Register an optimistic starting session row until the real agent appears.
    @discardableResult
    func beginStarting(kind: String, profile: String? = nil, cwd: String, title: String, stage: String) -> UUID {
        let entry = StartingSession(
            kind: kind,
            profile: profile,
            cwd: cwd,
            title: title,
            stage: stage,
            existingPanes: Set(state.agents.map(\.pane))
        )
        starting.append(entry)
        return entry.id
    }

    func updateStarting(_ id: UUID, stage: String? = nil, cwd: String? = nil, title: String? = nil,
                        dispatchId: Int? = nil, refreshExistingPanes: Bool = false) {
        guard let i = starting.firstIndex(where: { $0.id == id }) else { return }
        if let stage { starting[i].stage = stage }
        if let cwd { starting[i].cwd = cwd }
        if let title { starting[i].title = title }
        if refreshExistingPanes { starting[i].existingPanes = Set(state.agents.map(\.pane)) }
        if let dispatchId { starting[i].dispatchId = dispatchId }
    }

    func endStarting(_ id: UUID) {
        starting.removeAll { $0.id == id }
    }

    /// Hand off each optimistic starting row once its real agent pane shows up
    /// or its dispatch receipt settles/fails.
    private func reconcileStarting(with next: StateInfo, now: Date) {
        guard !starting.isEmpty else { return }
        var keep: [StartingSession] = []
        for var s in starting {
            if now.timeIntervalSince(s.startedAt) > 600 { continue }
            if let did = s.dispatchId {
                // New matching agent pane already appeared.
                if next.agents.contains(where: { !s.existingPanes.contains($0.pane) && Sessions.matchesPlace($0, cwd: s.cwd) }) {
                    continue
                }
                if let r = next.receipts.first(where: { $0.id == did }) {
                    if !r.ok { continue }
                    if let pane = Sessions.launchedPane(r) {
                        if next.agents.contains(where: { $0.pane == pane }) { continue }
                    }
                    if let settled = s.settledAt {
                        if now.timeIntervalSince(settled) > 6 { continue }
                    } else {
                        s.settledAt = now
                    }
                }
            }
            keep.append(s)
        }
        if keep != starting { starting = keep }
    }

    /// A connected machine that listed agents and now lists none: its agents
    /// as last seen, up to `holdMissing` (then it really has none). Probes
    /// held herdr-core terminals in the background so one intentionally closed
    /// from another Mac or the CLI leaves right away instead of lingering 90 s.
    private func holdMissing(_ next: inout StateInfo) {
        let connected = Set(CoreMachines.known.filter { $0.state == "connected" }.map(\.name))
        let r = missing.apply(next.agents, connected: connected) { $0.machine }
        for (m, n) in r.started {
            NSLog("Reflex: herdr-core's list left out %@'s %d agents (it says connected); kept as they were", m, n)
            let heldPanes = missing.held(on: m).map(\.pane).filter(HerdrCore.isCore)
            if !heldPanes.isEmpty { verifyMissing(heldPanes) }
        }
        next.agents = r.agents
    }

    /// Ask herdr-core directly about held remote panes: if one really ended
    /// (not_found, finished, or back at a plain shell), drop it right away
    /// instead of waiting out MissingHold's 90 s window.
    private func verifyMissing(_ panes: [String]) {
        for pane in panes where probingMissing.insert(pane).inserted {
            Task { [weak self] in
                defer { self?.probingMissing.remove(pane) }
                let gone: Bool
                do {
                    let info = try await HerdrCore.call("terminal.get", ["terminal": pane], timeout: 3)
                    gone = Self.isEndedOrShell(info)
                } catch let err as HerdrCore.Failure where err.kind == "not_found" {
                    gone = true
                } catch {
                    // Timeout / unreachable: genuine slow machine, keep holding.
                    gone = false
                }
                if gone { self?.terminalEnded(pane) }
            }
        }
    }

    /// Mirrors daemon/native/src/terminal.rs: finished, or back at a plain shell with no
    /// OSC 7501 app reported.
    private static let shells: Set<String> = ["zsh", "bash", "sh", "fish", "dash", "ksh", "tcsh", "nu", "login"]
    private static func isEndedOrShell(_ t: [String: Any]) -> Bool {
        if (t["state"] as? String) == "finished" { return true }
        let app = (t["status"] as? [String: Any])?["app"] as? String ?? ""
        guard app.isEmpty else { return false }
        guard let fg = t["foreground"] as? [String: Any],
              let argv = fg["argv"] as? [String], let first = argv.first else { return false }
        var name = (first as NSString).lastPathComponent
        if name.hasPrefix("-") { name.removeFirst() }
        return shells.contains(name)
    }

    func refreshStopped() async {
        stoppedAt = Date()
        guard let s = try? await Client.local.stopped() else { return }
        leaving.formIntersection(s.map(\.pane))
        let next = s.filter { !leaving.contains($0.pane) && closing[$0.pane] == nil }
        if next != stopped { stopped = next }
    }

    private lazy var feedRefresh = FeedRefresh { [weak self] in
        guard let self else { return }
        guard var snap = await Client.local.feed() else {
            self.lastFeedRev = -1
            return
        }
        if InboxModel.shared.shown { snap.retainLoaded(from: self.feed) }
        self.lastFeedRev = snap.rev
        if snap != self.feed { self.feed = snap }
    }

    func refreshFeed() async {
        await feedRefresh.refresh()
    }

    var inboxBadgeCount: Int {
        let unseen = state.feed.flatMap { $0.rev != feed.rev ? $0.open : nil } ?? feed.open
        return state.inbox.filter(\.isLivePrompt).count + unseen
    }

    @Published private(set) var sendingFeedPostIds: Set<String> = []
    @Published var openingFeedPostIds: Set<String> = []

    static let resumableFeedHarnesses = Set(HarnessCapabilities.feedResume)

    static func sameSession(_ a: String, _ b: String) -> Bool {
        guard !a.isEmpty, !b.isEmpty else { return false }
        return a == b || a.hasSuffix("_" + b + ".jsonl") || b.hasSuffix("_" + a + ".jsonl")
    }

    func liveAgent(for post: FeedPostInfo) -> AgentInfo? {
        if !post.authorPane.isEmpty, let byPane = state.agents.first(where: { $0.pane == post.authorPane }) {
            return byPane
        }
        if let sid = post.authorSession, !sid.isEmpty {
            return state.agents.first(where: { $0.machine == post.machine && Self.sameSession($0.session, sid) })
        }
        return nil
    }

    func canResumeAuthor(_ post: FeedPostInfo) -> Bool {
        let kind = post.authorKind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !post.cwd.isEmpty, Self.resumableFeedHarnesses.contains(kind) else { return false }
        if kind == "amp", (post.authorSession ?? "").isEmpty { return false }
        return true
    }

    /// Open a feed post's author terminal, resuming its closed session (or waking its
    /// paused sandbox) automatically when the session is not currently live.
    @discardableResult
    func openFeedAuthor(_ post: FeedPostInfo, openPane: @escaping (String) -> Void) async -> String? {
        if let live = liveAgent(for: post), (post.machine.isEmpty || !BoatLifetime.shared.needsWake(post.machine)) {
            openPane(live.pane)
            return nil
        }
        guard !openingFeedPostIds.contains(post.id) else { return nil }
        openingFeedPostIds.insert(post.id)
        defer { openingFeedPostIds.remove(post.id) }

        let waking = !post.machine.isEmpty && BoatLifetime.shared.needsWake(post.machine)
        let startId = beginStarting(
            kind: post.authorKind.isEmpty ? "agent" : post.authorKind,
            profile: post.authorProfile,
            cwd: Place.on(post.machine, post.cwd),
            title: post.authorName.isEmpty ? post.title : post.authorName,
            stage: waking ? "resuming \(post.machine)…" : "resuming…"
        )
        let res = await Client.local.feedOpen(id: post.id)
        endStarting(startId)

        if let res, res.ok, let pane = res.pane, !pane.isEmpty {
            Task {
                await self.refresh()
                await self.refreshFeed()
            }
            openPane(pane)
            return nil
        }
        return res?.error ?? "Could not resume session"
    }

    func replyFeed(
        post: FeedPostInfo,
        text: String,
        choiceKey: String? = nil,
        images: [String] = [],
        resolve: Bool,
        mediaPath: String? = nil,
        mediaDisplayPath: String? = nil,
        mediaTimeMs: Int? = nil,
        mediaIndex: Int? = nil,
        mediaCount: Int? = nil,
        onResult: ((FeedReplyResponse?) -> Void)? = nil
    ) {
        guard !sendingFeedPostIds.contains(post.id),
              !resolve || feed.posts.contains(where: { $0.id == post.id && $0.status == "open" })
        else {
            onResult?(nil)
            return
        }
        sendingFeedPostIds.insert(post.id)
        Task {
            defer { sendingFeedPostIds.remove(post.id) }
            let socket = Settings.supportDir.appendingPathComponent("feed.sock").path
            let res = await Client.local.feedReply(
                id: post.id,
                body: text,
                choiceKey: choiceKey,
                images: images,
                resolve: resolve,
                mediaPath: mediaPath,
                mediaDisplayPath: mediaDisplayPath,
                mediaTimeMs: mediaTimeMs,
                mediaIndex: mediaIndex,
                mediaCount: mediaCount
            ) { payload in
                var request = payload
                request["op"] = "inboxReply"
                request["targetRevision"] = post.updatedAt
                guard let data = try? JSONSerialization.data(withJSONObject: request) else { return nil }
                // Never retry a timed-out send via HTTP. It may already be committed.
                return try? await Blocking.run {
                    let response = try UnixLine.exchange(socket, data + [10], timeout: 60)
                    return try JSONDecoder().decode(FeedReplyResponse.self, from: response)
                }
            }
            if res?.ok == true { feed.confirm(res, for: post.id) }
            onResult?(res)
            await refreshFeed()
            if res?.resumed == true { await refresh() }
        }
    }

    func markFeedRead(_ post: FeedPostInfo) {
        feedRefresh.read(post: post.id, replies: post.replies.map(\.id)) { id, replies in
            await Client.local.feedRead(id: id, replyIds: replies)
        }
    }

    /// Off the list now (resumed or dismissed); the core forgets it shortly.
    func leave(_ pane: String) {
        leaving.insert(pane)
        stopped.removeAll { $0.pane == pane }
    }

    /// Roll back an optimistic `leave` when resuming a stopped agent fails.
    func unleave(_ pane: String) {
        leaving.remove(pane)
        Task { await refreshStopped() }
    }

    func isClosing(_ pane: String) -> Bool { closing[pane] != nil }

    /// Forget a pane from MissingHold without changing the open window (e.g.
    /// HerdrMove closing the old pane while keeping the window for the move).
    func forgetMissing(_ pane: String) {
        missing.forget(pane)
    }

    /// Forget every held agent on a machine that was paused, stopped or removed.
    func forgetMachine(_ machine: String) {
        missing.forgetMachine(machine)
    }

    /// Close a session optimistically: drop it from the UI, MissingHold and its
    /// terminal window immediately, close it in the background, and roll back
    /// only if the close fails while the terminal still exists.
    func close(_ pane: String) {
        guard closing[pane] == nil else { return }
        let entry = ClosingEntry()
        closing[pane] = entry
        closingPanes.insert(pane)
        leaving.insert(pane)
        missing.forget(pane)
        BoatLifetime.shared.forget(pane)
        removePaneLocally(pane)
        AppDelegate.current?.closedSession(pane)
        Task {
            let ok = await Client.local.close(pane)
            guard closing[pane] === entry else { return }
            if !entry.advance(ok ? .success : .failure) {
                closing[pane] = nil
                closingPanes.remove(pane)
                leaving.remove(pane)
            }
            await refresh()
        }
    }

    /// herdr-core confirmed this terminal ended (killed, exited, not_found, or
    /// returned to a plain shell): drop it from MissingHold and the UI now.
    func terminalEnded(_ pane: String) {
        let entry = closing[pane] ?? ClosingEntry()
        _ = entry.advance(.success)
        closing[pane] = entry
        closingPanes.insert(pane)
        missing.forget(pane)
        BoatLifetime.shared.forget(pane)
        removePaneLocally(pane)
    }

    private func removePaneLocally(_ pane: String) {
        var s = state
        let beforeAgents = s.agents.count, beforeInbox = s.inbox.count, beforePending = s.pending.count
        s.agents.removeAll { $0.pane == pane }
        s.inbox.removeAll { $0.pane == pane && $0.kind != "route" }
        s.pending.removeAll { $0.action.pane == pane }
        if s.agents.count != beforeAgents || s.inbox.count != beforeInbox || s.pending.count != beforePending {
            state = s
        }
        if peek?.pane == pane { peek = nil }
        stopped.removeAll { $0.pane == pane }
    }

    /// Dismiss inbox items optimistically, sending all dismissals concurrently
    /// and rolling back any that fail.
    func dismiss(_ ids: [Int]) {
        guard !ids.isEmpty else { return }
        let set = Set(ids)
        clearing.formUnion(set)
        var s = state
        s.inbox.removeAll { set.contains($0.id) }
        state = s
        if let p = peek, set.contains(p.id) { peek = nil }
        Task {
            let failed: [Int] = await withTaskGroup(of: (Int, Bool).self) { group in
                for id in ids {
                    group.addTask { (id, await Client.local.dismiss(id)) }
                }
                var bad: [Int] = []
                for await (id, ok) in group where !ok { bad.append(id) }
                return bad
            }
            if !failed.isEmpty { clearing.subtract(failed) }
            await refresh()
        }
    }

    /// Answer a question optimistically: disable its buttons and show the
    /// chosen option immediately while the answer goes to reflexd. If the
    /// agent lives on a paused sandbox, resume the sandbox first and wait for
    /// its terminal to respond before pressing the answer key.
    func answer(item: ItemInfo, key: String) {
        guard answering[item.id] == nil, !state.pending.contains(where: { $0.item == item.id }) else { return }
        let opt = item.options.first { $0.key == key }
        let sendLabel = "→ " + (opt?.label ?? key)
        let action = opt?.action ?? ActionInfo(type: "press", pane: item.pane, key: key)
        let machine = Machines.machine(of: item.pane)
        let waking = !machine.isEmpty && Sandbox.of(machine) != nil && BoatLifetime.shared.needsWake(machine)
        let baseNow = serverNow > 0 ? serverNow : Int(Date().timeIntervalSince1970 * 1000)
        let optimistic = PendingInfo(id: -item.id, label: waking ? "resuming \(machine)…" : sendLabel, action: action,
                                     due: baseNow + state.undo, left: state.undo, item: item.id)
        answering[item.id] = (optimistic, Date(), waking)
        var s = state
        s.pending.append(optimistic)
        state = s
        Task {
            if waking {
                do {
                    try await BoatLifetime.shared.wake(machine)
                    // Wait briefly for the resumed terminal to answer herdr-core before pressing.
                    if HerdrCore.isCore(item.pane) {
                        for _ in 0..<40 {
                            if (try? await HerdrCore.call("terminal.get", ["terminal": item.pane], timeout: 3)) != nil { break }
                            try? await Task.sleep(for: .milliseconds(250))
                        }
                    }
                    let updated = PendingInfo(id: -item.id, label: sendLabel, action: action,
                                              due: baseNow + state.undo, left: state.undo, item: item.id)
                    answering[item.id] = (updated, Date(), false)
                } catch {
                    answering[item.id] = nil
                    await refresh()
                    return
                }
            }
            let ok = await Client.local.answer(item: item.id, pane: item.pane, key: key)
            if !ok { answering[item.id] = nil }
            await refresh()
        }
    }

    private func observe(_ next: StateInfo) {
        let ran = Set(next.receipts.filter(\.ok).map(\.id))
        for p in lastPending where !next.pending.contains(where: { $0.id == p.id }) && ran.contains(p.id) {
            if let pane = p.action.pane { pulses[pane, default: 0] += 1 }
        }
        lastPending = next.pending

        let ids = Set(next.inbox.map(\.id))
        let now = Date()
        // Suppress a redraw of the same request, never the next command on a busy pane.
        if let fresh = next.inbox.first(where: { item in
            let prior = askedAt[item.pane]
            let last = prior?.body == item.body ? prior?.at : nil
            return item.shouldSurface(seen: seenItems, lastAsked: last, now: now)
        }) {
            peek = fresh
        }
        seenItems = ids
        // Review opens the actual menu. Give that menu its own popup even
        // when the user clicked near the end of the queue card's six seconds.
        for i in next.inbox where i.isActionableAsk {
            askedAt[i.pane] = i.isQueuedCodexQuestion ? nil : (i.body, now)
        }
        askedAt = askedAt.filter { now.timeIntervalSince($0.value.at) < 60 }
        if let p = peek, !ids.contains(p.id) { peek = nil }
    }

    /// The session whose terminal has the keys, if any (set by the app).
    var watching: () -> String? = { nil }

    /// Keep questions available in the rail and Inbox, and leave a paused
    /// sandbox's notices alone until it is actually back.
    func seen(_ pane: String) {
        let m = Machines.machine(of: pane)
        if !m.isEmpty, BoatLifetime.shared.isDown(m) || BoatLifetime.shared.resuming.contains(m) { return }
        let ids = state.inbox.filter { $0.clearsOnFocus(of: pane) }.map(\.id)
        dismiss(ids)
    }

    /// Seconds since the last real keyboard/mouse/scroll HID event on this Mac.
    /// Note: CGEventType.null (0) never fires and returns uptime, so we query
    /// real input event types explicitly.
    static func hidIdleSeconds() -> Int {
        let types: [CGEventType] = [
            .keyDown, .keyUp, .flagsChanged,
            .mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel,
        ]
        var best = Double.infinity
        for t in types {
            let s = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: t)
            if s.isFinite, s >= 0, s < best { best = s }
        }
        return best.isFinite ? Int(best) : 0
    }

    /// Push live permission-gate settings + macOS HID idle seconds to reflexd
    /// without restarting the daemon.
    func syncGateConfig() async {
        gateSyncedAt = Date()
        let s = Settings.shared
        let idleSec = Store.hidIdleSeconds()
        if let st = await Client.local.updateGateConfig(
            mode: s.gateMode,
            away: s.gateAway,
            undoMs: s.gateUndoMs,
            parentPermissionGraceSec: s.parentPermissionGraceSec,
            shadow: s.gateShadow,
            idleSec: idleSec,
            autoDefer: s.gateAutoDefer,
            autoDeferSec: s.gateAutoDeferSec,
            autoDeferAwaySec: s.gateAutoDeferAwaySec
        ) {
            if gateStatus != st { gateStatus = st }
        }
    }

    private var lastDeferHold: [String: Date] = [:]
}
