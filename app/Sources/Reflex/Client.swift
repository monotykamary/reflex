import CoreGraphics
import Foundation

// A thin client for reflexd's JSON API, plus the polled state the UI renders.

struct Client {
    var base: URL
    var token: String

    static var local: Client { Client(base: URL(string: "http://127.0.0.1:\(Settings.shared.port)")!, token: Settings.daemonToken) }

    private func request(_ path: String, body: [String: Any]? = nil) -> URLRequest {
        var r = URLRequest(url: URL(string: path, relativeTo: base)!)
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.timeoutInterval = 90
        if let body {
            r.httpMethod = "POST"
            r.httpBody = try? JSONSerialization.data(withJSONObject: body)
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return r
    }

    func get<T: Decodable>(_ path: String, as: T.Type) async throws -> T {
        let (data, _) = try await URLSession.shared.data(for: request(path))
        return try JSONDecoder().decode(T.self, from: data)
    }

    func post<T: Decodable>(_ path: String, _ body: [String: Any], as: T.Type) async throws -> T {
        let (data, _) = try await URLSession.shared.data(for: request(path, body: body))
        return try JSONDecoder().decode(T.self, from: data)
    }

    @discardableResult
    func post(_ path: String, _ body: [String: Any]) async -> Bool {
        (try? await URLSession.shared.data(for: request(path, body: body))) != nil
    }

    func state() async throws -> StateInfo { try await get("/api/state", as: StateInfo.self) }
    /// Whether reflexd hands over its state within `seconds` (its actor
    /// answers, not just its socket).
    func answers(within seconds: TimeInterval) async -> Bool {
        var r = request("/api/state")
        r.timeoutInterval = seconds
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return false }
        return (try? JSONDecoder().decode(StateInfo.self, from: data)) != nil
    }
    /// The agents herdr-core lost (a restart): shown to bring back.
    func stopped() async throws -> [StoppedInfo] { try await get("/api/stopped", as: StoppedResponse.self).stopped }

    private struct Health: Decodable { var ok: Bool }
    /// reflexd is up and answering.
    func healthy() async -> Bool { (try? await get("/api/health", as: Health.self))?.ok ?? false }

    /// Route a request. `dry`: decide only — nothing is sent or started.
    func route(_ text: String, dry: Bool = false) async throws -> RouteResponse {
        var body: [String: Any] = ["text": text, "memory": await Memory.shared.context(for: text)]
        if dry { body["dry"] = true }
        return try await post("/api/route", body, as: RouteResponse.self)
    }

    /// Jev's live ranking for the Ask bar's list. Dry: nothing is sent.
    /// Jev's ranking; `machine` ("@work") keeps it to that Mac's sessions,
    /// folders and earlier sessions.
    func candidates(_ text: String, harness: String?, machine: String? = nil, images: [String] = []) async throws -> CandidatesResponse {
        var body: [String: Any] = ["text": text, "memory": await Memory.shared.context(for: text)]
        if let harness { let (k, profile) = Profiles.split(harness); body["harness"] = k; body["profile"] = profile }
        if let machine { body["machine"] = machine }
        if !images.isEmpty { body["images"] = images }
        return try await post("/api/candidates", body, as: CandidatesResponse.self)
    }

    func send(pane: String, text: String, label: String) async throws -> PendingInfo {
        try await post("/api/send", ["pane": pane, "text": text, "label": label], as: PendingInfo.self)
    }

    /// `kind` may name a profile: "claude[tom]" (see Profiles).
    func spawn(cwd: String, kind: String, text: String) async throws -> PendingInfo {
        let (k, profile) = Profiles.split(kind)
        return try await post("/api/spawn", ["cwd": cwd, "kind": k, "profile": profile, "text": text], as: PendingInfo.self)
    }

    private struct OkReply: Decodable { var ok: Bool }

    @discardableResult
    func answer(item: Int, pane: String = "", key: String) async -> Bool {
        var body: [String: Any] = ["item": item, "key": key]
        if !pane.isEmpty { body["pane"] = pane }
        return (try? await post("/api/answer", body, as: OkReply.self))?.ok ?? false
    }
    @discardableResult
    func dismiss(_ item: Int) async -> Bool {
        (try? await post("/api/dismiss", ["item": item], as: OkReply.self))?.ok ?? false
    }
    func note(pane: String, agent: String, title: String, body: String) async {
        await post("/api/note", ["pane": pane, "agent": agent, "title": title, "body": body])
    }

    // MARK: For You Feed

    func feed(project: String? = nil) async -> FeedSnapshotResponse? {
        let q = project.flatMap { $0.isEmpty ? nil : "&project=" + ($0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? $0) } ?? ""
        return try? await get("/api/feed?scope=user\(q)", as: FeedSnapshotResponse.self)
    }

    @discardableResult
    func feedOpen(id: String) async -> FeedOpenResponse? {
        try? await post("/api/feed/open", ["id": id], as: FeedOpenResponse.self)
    }

    @discardableResult
    func feedReply(
        id: String,
        body: String,
        choiceKey: String? = nil,
        images: [String] = [],
        imagesOnTarget: Bool = false,
        resolve: Bool = true,
        mediaPath: String? = nil,
        mediaDisplayPath: String? = nil,
        mediaIndex: Int? = nil,
        mediaCount: Int? = nil
    ) async -> FeedReplyResponse? {
        var payload: [String: Any] = ["id": id, "body": body, "resolve": resolve]
        if let choiceKey, !choiceKey.isEmpty { payload["choiceKey"] = choiceKey }
        if !images.isEmpty {
            payload["images"] = images
            if imagesOnTarget { payload["imagesOnTarget"] = true }
        }
        if let mediaPath, !mediaPath.isEmpty { payload["mediaPath"] = mediaPath }
        if let mediaDisplayPath, !mediaDisplayPath.isEmpty { payload["mediaDisplayPath"] = mediaDisplayPath }
        if let mediaIndex, mediaIndex > 0 { payload["mediaIndex"] = mediaIndex }
        if let mediaCount, mediaCount > 0 { payload["mediaCount"] = mediaCount }
        return try? await post("/api/feed/reply", payload, as: FeedReplyResponse.self)
    }

    @discardableResult
    func feedResolve(id: String, note: String = "") async -> Bool {
        var payload: [String: Any] = ["id": id]
        if !note.isEmpty { payload["note"] = note }
        return (try? await post("/api/feed/resolve", payload, as: OkReply.self))?.ok ?? false
    }

    @discardableResult
    func feedDismiss(id: String, lessLikeThis: Bool = false) async -> Bool {
        (try? await post("/api/feed/dismiss", ["id": id, "lessLikeThis": lessLikeThis], as: OkReply.self))?.ok ?? false
    }

    @discardableResult
    func feedSnooze(id: String, minutes: Int = 60) async -> Bool {
        (try? await post("/api/feed/snooze", ["id": id, "minutes": minutes], as: OkReply.self))?.ok ?? false
    }

    /// Fetch media bytes for a remote machine's image/video via reflexd's authenticated `/api/media`.
    func fetchMedia(path: String, machine: String) async -> Data? {
        var comps = URLComponents(url: base.appendingPathComponent("api/media"), resolvingAgainstBaseURL: false)
        comps?.queryItems = [
            URLQueryItem(name: "path", value: path),
            URLQueryItem(name: "machine", value: machine),
        ]
        guard let url = comps?.url else { return nil }
        var r = URLRequest(url: url)
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.timeoutInterval = 30
        guard let (data, resp) = try? await URLSession.shared.data(for: r),
              let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return nil }
        return data
    }
    func focus(_ pane: String) async { await post("/api/focus", ["pane": pane]) }
    /// Bytes into a pane as typed (herdr pane.send_text): a shared terminal's keys.
    @discardableResult
    func type(_ pane: String, _ text: String) async -> Bool { await post("/api/text", ["pane": pane, "text": text]) }
    /// Bring an earlier session back in a new herdr workspace (resume, fork
    /// or attach), then submit `text` there if it is not empty.
    func resume(_ p: PastSession, mode: String, text: String) async throws -> PendingInfo {
        try await post("/api/resume", ["cwd": p.cwd, "kind": p.agent, "profile": p.profile ?? "", "session": p.id, "mode": mode, "text": text,
                                       "label": "\(p.spec) · \(p.title.prefix(40))"], as: PendingInfo.self)
    }

    /// A live agent's own session, brought back where new sessions start
    /// (mode "continue": the folder's latest, its id never known).
    func resume(cwd: String, kind: String, profile: String? = nil, session: String, mode: String = "resume", label: String) async throws -> PendingInfo {
        try await post("/api/resume", ["cwd": cwd, "kind": kind, "profile": profile ?? "", "session": session, "mode": mode, "text": "", "label": label],
                       as: PendingInfo.self)
    }

    /// Ends the session: herdr closes the pane and the agent in it.
    /// Returns true if closed (or already gone), false if closing failed.
    @discardableResult
    func close(_ pane: String) async -> Bool {
        guard let r = try? await post("/api/close", ["pane": pane], as: PaneResponse.self) else { return false }
        if r.ok { return true }
        let err = (r.error ?? "").lowercased()
        return err.contains("not_found") || err.contains("no terminal") || err.contains("not found")
    }
    func reindex() async { await post("/api/reindex", [:]) }
    /// Another Mac's folders changed (RemoteIndex): merged in, this Mac not scanned again.
    func reindexMachines() async { await post("/api/reindex", ["machines": true]) }
    /// Tell reflexd a sandbox is pausing/resumed so blocked agents and ask cards survive the SSH drop.
    func setMachinePausing(_ machine: String, paused: Bool) async {
        await post("/api/machine/pausing", ["machine": machine, "paused": paused])
    }

    func pane(_ id: String, lines: Int = 160) async -> String {
        let q = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
        let r = try? await get("/api/pane?id=\(q)&lines=\(lines)", as: PaneResponse.self)
        return r?.ok == true ? (r?.text ?? "") : ""
    }

    /// Folders for the words: every Mac's (nil), this Mac's ("."), or one machine's.
    func folders(_ q: String, machine: String? = nil) async -> [FolderInfo] {
        let e = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? q
        let m = machine.map { "&machine=" + ($0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? $0) } ?? ""
        return (try? await get("/api/folders?q=\(e)\(m)", as: FoldersResponse.self))?.folders ?? []
    }

    func gateStatus() async -> GateStatusInfo? {
        try? await get("/api/gate/status", as: GateStatusInfo.self)
    }

    func updateGateConfig(mode: String, away: String, undoMs: Int, parentPermissionGraceSec: Int, shadow: Bool, idleSec: Int? = nil) async -> GateStatusInfo? {
        var body: [String: Any] = ["mode": mode, "away": away, "undoMs": undoMs, "shadow": shadow]
        body["parentPermissionGraceSec"] = parentPermissionGraceSec
        if let idleSec { body["idleSec"] = max(0, idleSec) }
        return try? await post("/api/gate/config", body, as: GateStatusInfo.self)
    }

    func gateVeto(_ pane: String) async {
        await post("/api/gate/veto", ["pane": pane])
    }

    struct ComputerUse: Decodable, Equatable {
        var id: String
        var controller: String
        var existingProfile: Bool
        var observe: Bool
        var state: String
        var tool: String
        var busy: Bool
    }

    func desktopControl(_ machine: String, id: String, action: String) async -> Bool {
        let body = ["machine": machine, "id": id, "action": action]
        return (try? await post("/api/desktops/control", body, as: OkReply.self))?.ok ?? false
    }

    struct DesktopInfo: Decodable, Identifiable, Equatable {
        var cua: ComputerUse?
        var id: String
        var name: String
        var local: Bool
        var online: Bool
        var host: String?
        var os: String?
        var model: String?
        var phase: String
        var viewers: Int
        var readOnly: Bool?
        var relayAvailable: Bool?
        var voxlInstalled: Bool?
        var voxlVersion: String?
        var errorCode: String?
        var error: String?
        var accessibilityWarning: Bool?
        var micDevice: String?
        var micMissingLoopback: Bool?
        var url: String?
        var directUrl: String?
    }

    struct DesktopsListResponse: Decodable {
        var ok: Bool
        var desktops: [DesktopInfo]?
    }

    struct DesktopLaunchResponse: Decodable {
        var ok: Bool
        var mode: String?
        var machine: String?
        var baseUrl: String?
        var cleanUrl: String?
        var url: String?
        var error: String?
    }

    struct AuthGrantResponse: Decodable {
        var ok: Bool
        var grant: String?
        var baseUrl: String?
        var url: String?
    }

    struct VoxlStreamSettings: Codable, Equatable {
        var profile: String = "sharp"
        var preset: String = "superfast"
        var crf: Int = 18
        var minKbps: Int = 2000
        var maxKbps: Int = 45000
        var framerate: Int = 60
        var encoderThreads: Int = 4
        var adaptiveThreads: Bool = false
        var paintoverCrf: Int = 12
        var paintoverBurst: Int = 3
        var paintoverDelayMs: Int = 120
        var captureScale: Double = 0
        var maxCapturePixels: Int = 4096000
        var audioEnabled: Bool = true
        var audioBitrate: Int = 128000
        var audioBuffer: String = "adaptive"
        var enableClipboard: String = "true"
        var enableResize: Bool = false
        var resizeScale: Double = 0
        var showCursor: Bool = false
        var scrollPxPerNotch: Int = 180
        var stripes: Int = 1
        var convertThreads: Int = 4
        var coalesceUs: Int = 0
        var showStats: Bool = false

        init() {}

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let d = VoxlStreamSettings()
            profile = try c.decodeIfPresent(String.self, forKey: .profile) ?? d.profile
            preset = try c.decodeIfPresent(String.self, forKey: .preset) ?? d.preset
            crf = try c.decodeIfPresent(Int.self, forKey: .crf) ?? d.crf
            minKbps = try c.decodeIfPresent(Int.self, forKey: .minKbps) ?? d.minKbps
            maxKbps = try c.decodeIfPresent(Int.self, forKey: .maxKbps) ?? d.maxKbps
            framerate = try c.decodeIfPresent(Int.self, forKey: .framerate) ?? d.framerate
            encoderThreads = try c.decodeIfPresent(Int.self, forKey: .encoderThreads) ?? d.encoderThreads
            adaptiveThreads = try c.decodeIfPresent(Bool.self, forKey: .adaptiveThreads) ?? d.adaptiveThreads
            paintoverCrf = try c.decodeIfPresent(Int.self, forKey: .paintoverCrf) ?? d.paintoverCrf
            paintoverBurst = try c.decodeIfPresent(Int.self, forKey: .paintoverBurst) ?? d.paintoverBurst
            paintoverDelayMs = try c.decodeIfPresent(Int.self, forKey: .paintoverDelayMs) ?? d.paintoverDelayMs
            captureScale = try c.decodeIfPresent(Double.self, forKey: .captureScale) ?? d.captureScale
            maxCapturePixels = try c.decodeIfPresent(Int.self, forKey: .maxCapturePixels) ?? d.maxCapturePixels
            audioEnabled = try c.decodeIfPresent(Bool.self, forKey: .audioEnabled) ?? d.audioEnabled
            audioBitrate = try c.decodeIfPresent(Int.self, forKey: .audioBitrate) ?? d.audioBitrate
            audioBuffer = try c.decodeIfPresent(String.self, forKey: .audioBuffer) ?? d.audioBuffer
            enableClipboard = try c.decodeIfPresent(String.self, forKey: .enableClipboard) ?? d.enableClipboard
            enableResize = try c.decodeIfPresent(Bool.self, forKey: .enableResize) ?? d.enableResize
            resizeScale = try c.decodeIfPresent(Double.self, forKey: .resizeScale) ?? d.resizeScale
            showCursor = try c.decodeIfPresent(Bool.self, forKey: .showCursor) ?? d.showCursor
            scrollPxPerNotch = try c.decodeIfPresent(Int.self, forKey: .scrollPxPerNotch) ?? d.scrollPxPerNotch
            stripes = try c.decodeIfPresent(Int.self, forKey: .stripes) ?? d.stripes
            convertThreads = try c.decodeIfPresent(Int.self, forKey: .convertThreads) ?? d.convertThreads
            coalesceUs = try c.decodeIfPresent(Int.self, forKey: .coalesceUs) ?? d.coalesceUs
            showStats = try c.decodeIfPresent(Bool.self, forKey: .showStats) ?? d.showStats
        }
    }

    struct VoxlSettingsResponse: Decodable {
        var ok: Bool
        var settings: VoxlStreamSettings?
        var restarted: Bool?
        var args: [String]?
    }

    func desktopSettings() async -> VoxlSettingsResponse? {
        var r = request("/api/desktops/settings")
        r.timeoutInterval = 5
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return try? JSONDecoder().decode(VoxlSettingsResponse.self, from: data)
    }

    func updateDesktopSettings(_ patch: [String: Any]) async -> VoxlSettingsResponse? {
        var r = request("/api/desktops/settings", body: patch)
        r.timeoutInterval = 8
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return try? JSONDecoder().decode(VoxlSettingsResponse.self, from: data)
    }

    func desktops() async -> [DesktopInfo]? {
        var r = request("/api/desktops")
        r.timeoutInterval = 8
        guard let (data, _) = try? await URLSession.shared.data(for: r),
              let res = try? JSONDecoder().decode(DesktopsListResponse.self, from: data),
              res.ok else { return nil }
        return res.desktops ?? []
    }

    func desktopStop(_ machine: String) async -> Bool {
        var r = request("/api/desktops/stop", body: ["machine": machine])
        r.timeoutInterval = 8
        guard let (_, resp) = try? await URLSession.shared.data(for: r),
              let http = resp as? HTTPURLResponse else { return false }
        return http.statusCode == 200
    }

    /// Resolve the best URL to stream a Mac: direct to the remote Mac's own
    /// Tailscale HTTPS Reflex endpoint with a single-use grant when available,
    /// falling back to this Mac's SSH-tunneled `/desktop/<machine>/` proxy.
    func desktopLaunch(_ machine: String) async -> DesktopLaunchResponse? {
        var r = request("/api/desktops/launch", body: ["machine": machine])
        r.timeoutInterval = 10
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return try? JSONDecoder().decode(DesktopLaunchResponse.self, from: data)
    }

    /// Mint a 60-second single-use browser bootstrap grant (`?g=`) so opening
    /// the web app never places the permanent daemon token in the URL bar.
    func authGrant() async -> AuthGrantResponse? {
        var r = request("/api/auth/grant", body: [:])
        r.timeoutInterval = 5
        guard let (data, _) = try? await URLSession.shared.data(for: r) else { return nil }
        return try? JSONDecoder().decode(AuthGrantResponse.self, from: data)
    }
}

@MainActor
final class Store: ObservableObject {
    static let shared = Store()

    @Published private(set) var state = StateInfo.empty
    /// Latest server timestamp (ms) from reflexd, kept off `@Published` so
    /// unchanged 600 ms polls don't trigger SwiftUI view rebuilds.
    private(set) var serverNow: Int = 0
    @Published private(set) var connected = false
    /// When reflexd last answered (DaemonWatch restarts one that stops).
    private(set) var lastOK = Date()
    /// Agents herdr-core lost (a restart), asked for every few seconds.
    @Published private(set) var stopped: [StoppedInfo] = []
    /// Sessions currently waking a sandbox or starting up, shown optimistically
    /// until their real agent pane appears (or their dispatch settles/fails).
    @Published private(set) var starting: [StartingSession] = []
    private var stoppedAt = Date.distantPast
    /// Resumed or dismissed: gone at once, not back while the core still lists it.
    private var leaving: Set<String> = []
    /// Panes being closed (or confirmed ended by herdr-core): gone at once from
    /// lists, windows and MissingHold until the daemon poll drops them.
    private struct ClosingEntry {
        var at: Date
        var confirmed: Bool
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
    /// Shared Board & personalized For You feed snapshot.
    @Published private(set) var feed = FeedSnapshotResponse.empty

    private var loop: Task<Void, Never>?
    private var lastFeedRev = -1
    private var gateSyncedAt = Date.distantPast
    private var lastPending: [PendingInfo] = []
    private var seenItems: Set<Int>?
    private var peekClear: Task<Void, Never>?
    /// When each pane last had a question in the inbox.
    private var askedAt: [String: (body: String, at: Date)] = [:]
    private var clearing: Set<Int> = []
    /// Another machine's agents a slow answer left out of the list, kept.
    private var missing = MissingHold()
    /// Panes currently being probed via `terminal.get` to tell a slow machine
    /// from a closed remote agent.
    private var probingMissing: Set<String> = []

    func start() {
        loop?.cancel()
        loop = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                // Poll faster while an undo window is open so "sent" lands on time.
                let busy = !(self?.state.pending.isEmpty ?? true)
                try? await Task.sleep(for: .milliseconds(busy ? 250 : 600))
            }
        }
    }

    func refresh() async {
        do {
            var next = try await Client.local.state()
            let now = Date()
            // Expire closing entries once confirmed and absent from the daemon's
            // list (or past the safety cap).
            let rawPanes = Set(next.agents.map(\.pane))
            for (pane, entry) in closing {
                let stale = now.timeIntervalSince(entry.at) > (entry.confirmed ? 15 : 30)
                if (entry.confirmed && !rawPanes.contains(pane)) || stale {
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
                Task { [weak self] in await self?.refreshFeed() }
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
            // Acknowledge passive notices for the focused session.
            if let pane = watching() { seen(pane) }
            if !connected { connected = true }
        } catch {
            if connected { connected = false }
        }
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
                    if let range = r.detail.range(of: " in ", options: .backwards) {
                        let pane = String(r.detail[range.upperBound...]).trimmingCharacters(in: .whitespaces)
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

    /// Mirrors daemon/src/hc.ts: finished, or back at a plain shell with no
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

    func refreshFeed() async {
        guard let snap = await Client.local.feed() else { return }
        lastFeedRev = snap.rev
        if snap != feed { feed = snap }
    }

    /// Exact count of items currently shown in the For You feed (live blocking asks + open For You posts).
    var inboxBadgeCount: Int {
        let liveAsks = state.inbox.filter(\.isLivePrompt).count
        let feedForYou: Int
        if let sf = state.feed {
            feedForYou = (feed.rev > 0 && feed.rev == sf.rev) ? feed.forYou.count : sf.open
        } else {
            feedForYou = feed.forYou.count
        }
        return liveAsks + feedForYou
    }

    private func syncLocalFeedCount() {
        feed.open = feed.forYou.count
        feed.urgent = feed.forYou.filter { $0.userUrgency == "urgent" }.count
        if var sf = state.feed {
            sf.open = feed.open
            sf.urgent = feed.urgent
            state.feed = sf
        }
    }

    @Published var openingFeedPostIds: Set<String> = []

    static let resumableFeedHarnesses: Set<String> = [
        "claude", "agy", "pi", "pi-fabric", "codex", "opencode", "amp", "grok",
    ]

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
        imagesOnTarget: Bool = false,
        resolve: Bool = true,
        mediaPath: String? = nil,
        mediaDisplayPath: String? = nil,
        mediaIndex: Int? = nil,
        mediaCount: Int? = nil,
        onResult: ((FeedReplyResponse?) -> Void)? = nil
    ) {
        if resolve {
            feed.forYou.removeAll { $0.id == post.id }
            syncLocalFeedCount()
        } else {
            let nowMs = Int(Date().timeIntervalSince1970 * 1000)
            let optimistic = FeedReplyInfo(
                id: "r_local_\(nowMs)_\(post.replies.count + 1)",
                at: nowMs,
                author: "user",
                authorLabel: "You",
                body: text,
                choiceKey: choiceKey,
                images: images.isEmpty ? nil : images,
                mediaPath: mediaPath,
                mediaDisplayPath: mediaDisplayPath,
                mediaIndex: mediaIndex,
                mediaCount: mediaCount,
                via: "ui"
            )
            if let idx = feed.forYou.firstIndex(where: { $0.id == post.id }) {
                feed.forYou[idx].replies.append(optimistic)
            }
            if let idx = feed.all.firstIndex(where: { $0.id == post.id }) {
                feed.all[idx].replies.append(optimistic)
            }
            if let idx = feed.resolved.firstIndex(where: { $0.id == post.id }) {
                feed.resolved[idx].replies.append(optimistic)
            }
        }
        Task {
            let res = await Client.local.feedReply(
                id: post.id,
                body: text,
                choiceKey: choiceKey,
                images: images,
                imagesOnTarget: imagesOnTarget,
                resolve: resolve,
                mediaPath: mediaPath,
                mediaDisplayPath: mediaDisplayPath,
                mediaIndex: mediaIndex,
                mediaCount: mediaCount
            )
            onResult?(res)
            if res?.resumed == true {
                await refresh()
            }
            await refreshFeed()
        }
    }

    func resolveFeed(_ post: FeedPostInfo, note: String = "") {
        feed.forYou.removeAll { $0.id == post.id }
        syncLocalFeedCount()
        Task {
            _ = await Client.local.feedResolve(id: post.id, note: note)
            await refreshFeed()
        }
    }

    func dismissFeed(_ post: FeedPostInfo, lessLikeThis: Bool = false) {
        feed.forYou.removeAll { $0.id == post.id }
        syncLocalFeedCount()
        Task {
            _ = await Client.local.feedDismiss(id: post.id, lessLikeThis: lessLikeThis)
            await refreshFeed()
        }
    }

    func snoozeFeed(_ post: FeedPostInfo, minutes: Int = 60) {
        feed.forYou.removeAll { $0.id == post.id }
        syncLocalFeedCount()
        Task {
            _ = await Client.local.feedSnooze(id: post.id, minutes: minutes)
            await refreshFeed()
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
        closing[pane] = ClosingEntry(at: Date(), confirmed: false)
        closingPanes.insert(pane)
        leaving.insert(pane)
        missing.forget(pane)
        BoatLifetime.shared.forget(pane)
        removePaneLocally(pane)
        AppDelegate.current?.closedSession(pane)
        Task {
            let ok = await Client.local.close(pane)
            if ok {
                if closing[pane] != nil { closing[pane]?.confirmed = true }
            } else {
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
        if closing[pane] == nil {
            closing[pane] = ClosingEntry(at: Date(), confirmed: true)
            closingPanes.insert(pane)
        } else {
            closing[pane]?.confirmed = true
        }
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
            peekClear?.cancel()
            peekClear = Task { [weak self] in
                try? await Task.sleep(for: .seconds(6))
                if !Task.isCancelled { self?.peek = nil }
            }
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
            idleSec: idleSec
        ) {
            if gateStatus != st { gateStatus = st }
        }
    }
}
