import Foundation

// Cross-platform HTTP + WebSocket client for reflexd's JSON API.
// Supports both localhost (macOS) and remote Tailscale HTTPS / LAN Macs (iOS).

public struct ReflexAPIClient: Sendable {
    public typealias VoxlStreamSettings = ReflexShared.VoxlStreamSettings
    public typealias VoxlSettingsResponse = ReflexShared.VoxlSettingsResponse

    public var base: URL
    public var token: String
    public var session: URLSession

    public init(base: URL, token: String, session: URLSession = .shared) {
        self.base = base
        self.token = token
        self.session = session
    }

    public func request(_ path: String, body: [String: Any]? = nil, timeout: TimeInterval = 90) -> URLRequest {
        var r = URLRequest(url: URL(string: path, relativeTo: base)!)
        if !token.isEmpty {
            r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        r.timeoutInterval = timeout
        if let body {
            r.httpMethod = "POST"
            r.httpBody = try? JSONSerialization.data(withJSONObject: body)
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return r
    }

    public func get<T: Decodable>(_ path: String, as: T.Type) async throws -> T {
        let (data, _) = try await session.data(for: request(path))
        return try JSONDecoder().decode(T.self, from: data)
    }

    public func post<T: Decodable>(_ path: String, _ body: [String: Any], as: T.Type) async throws -> T {
        let (data, _) = try await session.data(for: request(path, body: body))
        return try JSONDecoder().decode(T.self, from: data)
    }

    @discardableResult
    public func post(_ path: String, _ body: [String: Any]) async -> Bool {
        (try? await session.data(for: request(path, body: body))) != nil
    }

    public func stateSocket() -> URLSessionWebSocketTask {
        var r = request("/ws/state")
        var parts = URLComponents(url: r.url!, resolvingAgainstBaseURL: true)!
        parts.scheme = base.scheme == "https" ? "wss" : "ws"
        r.url = parts.url!
        let socket = session.webSocketTask(with: r)
        socket.maximumMessageSize = 8 << 20
        return socket
    }

    public func termSocket(
        pane: String,
        cols: Int,
        rows: Int,
        observer: Bool = false,
        stream: String = "screen-v1",
        gzip: Bool = true
    ) -> URLSessionWebSocketTask {
        var comps = URLComponents(url: base.appendingPathComponent("ws/term"), resolvingAgainstBaseURL: true)!
        comps.scheme = base.scheme == "https" ? "wss" : "ws"
        var items = [
            URLQueryItem(name: "pane", value: pane),
            URLQueryItem(name: "cols", value: String(cols)),
            URLQueryItem(name: "rows", value: String(rows)),
            URLQueryItem(name: "stream", value: stream),
            URLQueryItem(name: "gzip", value: gzip ? "1" : "0"),
        ]
        if observer {
            items.append(URLQueryItem(name: "observer", value: "1"))
        }
        comps.queryItems = items
        var r = URLRequest(url: comps.url!)
        if !token.isEmpty {
            r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let socket = session.webSocketTask(with: r)
        socket.maximumMessageSize = 8 << 20
        return socket
    }

    public func state() async throws -> StateInfo {
        try await get("/api/state", as: StateInfo.self)
    }

    /// Whether reflexd hands over its state within `seconds`.
    public func answers(within seconds: TimeInterval) async -> Bool {
        let r = request("/api/state", timeout: seconds)
        guard let (data, _) = try? await session.data(for: r) else { return false }
        return (try? JSONDecoder().decode(StateInfo.self, from: data)) != nil
    }

    /// The agents herdr-core lost (a restart): shown to bring back.
    public func stopped() async throws -> [StoppedInfo] {
        try await get("/api/stopped", as: StoppedResponse.self).stopped
    }

    private struct Health: Decodable { var ok: Bool }
    private struct OkReply: Decodable { var ok: Bool }
    private struct AnswerWireReply: Decodable {
        var ok: Bool?
        var id: Int?
        var queued: Bool?
        var error: String?
    }
    private struct ControlWireReply: Decodable {
        var ok: Bool?
        var error: String?
    }

    public func encodedRequest<T: Encodable>(_ path: String, payload: T, timeout: TimeInterval = 90) -> URLRequest {
        var r = URLRequest(url: URL(string: path, relativeTo: base)!)
        if !token.isEmpty {
            r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        r.timeoutInterval = timeout
        r.httpMethod = "POST"
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        r.httpBody = try? encoder.encode(payload)
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return r
    }

    /// reflexd is up and answering.
    public func healthy() async -> Bool {
        (try? await get("/api/health", as: Health.self))?.ok ?? false
    }

    /// Exchange a one-time QR pairing code for a bearer token.
    public func pair(code: String) async throws -> PairingResponse {
        try await post("/api/pair", ["code": code], as: PairingResponse.self)
    }

    /// Route a request with explicit memory context.
    public func routeWithMemory(_ text: String, memory: String, dry: Bool = false) async throws -> RouteResponse {
        var body: [String: Any] = ["text": text, "memory": memory]
        if dry { body["dry"] = true }
        return try await post("/api/route", body, as: RouteResponse.self)
    }

    /// Jev's live ranking with explicit memory context.
    public func candidatesWithMemory(
        _ text: String,
        harness: String?,
        machine: String? = nil,
        images: [String] = [],
        memory: String
    ) async throws -> CandidatesResponse {
        var body: [String: Any] = ["text": text, "memory": memory]
        if let harness {
            let (k, profile) = ProfileSpec.split(harness)
            body["harness"] = k
            body["profile"] = profile
        }
        if let machine { body["machine"] = machine }
        if !images.isEmpty { body["images"] = images }
        return try await post("/api/candidates", body, as: CandidatesResponse.self)
    }

    public func send(pane: String, text: String, label: String) async throws -> PendingInfo {
        try await post("/api/send", ["pane": pane, "text": text, "label": label], as: PendingInfo.self)
    }

    /// `kind` may name a profile: "claude[tom]".
    public func spawn(cwd: String, kind: String, text: String) async throws -> PendingInfo {
        let (k, profile) = ProfileSpec.split(kind)
        return try await post("/api/spawn", ["cwd": cwd, "kind": k, "profile": profile, "text": text], as: PendingInfo.self)
    }

    public func answerRequest(
        id: Int,
        key: String,
        approvalNonce: String? = nil,
        pane: String = "",
        intent: String? = nil,
        source: String? = nil,
        authenticated: Bool? = nil,
        expiresAtMs: Int? = nil
    ) -> URLRequest {
        let normalizedIntent = intent?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let approveIntent: Bool? = normalizedIntent.map { $0 == "approve" }
        let denyIntent: Bool? = normalizedIntent.map { $0 == "deny" }
        let trimmedNonce = approvalNonce?.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedSource = source?.trimmingCharacters(in: .whitespacesAndNewlines)
        let payload = AnswerRequestPayload(
            item: id,
            key: key,
            pane: pane.isEmpty ? nil : pane,
            approvalNonce: (trimmedNonce?.isEmpty == false) ? trimmedNonce : nil,
            intent: (normalizedIntent?.isEmpty == false) ? normalizedIntent : nil,
            approveIntent: approveIntent,
            denyIntent: denyIntent,
            source: (trimmedSource?.isEmpty == false) ? trimmedSource : nil,
            authenticated: authenticated,
            expiresAtMs: expiresAtMs
        )
        return encodedRequest("/api/answer", payload: payload)
    }

    @discardableResult
    public func answer(
        id: Int,
        key: String,
        approvalNonce: String? = nil,
        pane: String = "",
        intent: String? = nil,
        source: String? = nil,
        authenticated: Bool? = nil,
        expiresAtMs: Int? = nil
    ) async -> AnswerActionResult {
        let req = answerRequest(
            id: id,
            key: key,
            approvalNonce: approvalNonce,
            pane: pane,
            intent: intent,
            source: source,
            authenticated: authenticated,
            expiresAtMs: expiresAtMs
        )
        do {
            let (data, resp) = try await session.data(for: req)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let reply = try? JSONDecoder().decode(AnswerWireReply.self, from: data)
            if (200..<300).contains(status), (reply?.ok ?? false) {
                return AnswerActionResult(
                    ok: true,
                    dispatchId: reply?.id,
                    queued: reply?.queued ?? true,
                    statusCode: status,
                    error: nil
                )
            }
            let rawError = reply?.error?.trimmingCharacters(in: .whitespacesAndNewlines)
            let message: String
            if let rawError, !rawError.isEmpty {
                message = rawError
            } else {
                switch status {
                case 409: message = "Approval request is stale or already resolved (409)."
                case 423: message = "Approval is locked or requires authentication (423)."
                case 401, 403: message = "Mac rejected authentication (\(status))."
                default: message = status > 0 ? "Mac rejected request (HTTP \(status))." : "Mac did not confirm request."
                }
            }
            return AnswerActionResult(ok: false, dispatchId: nil, queued: false, statusCode: status, error: message)
        } catch {
            return AnswerActionResult(ok: false, dispatchId: nil, queued: false, statusCode: 0, error: error.localizedDescription)
        }
    }

    @discardableResult
    public func answer(item: Int, pane: String = "", key: String) async -> Bool {
        await answer(id: item, key: key, pane: pane).ok
    }

    @discardableResult
    public func dismiss(_ item: Int) async -> Bool {
        (try? await post("/api/dismiss", ["item": item], as: OkReply.self))?.ok ?? false
    }

    public func note(pane: String, agent: String, title: String, body: String) async {
        await post("/api/note", ["pane": pane, "agent": agent, "title": title, "body": body])
    }

    // MARK: - Feed

    public func feed(project: String? = nil) async -> FeedSnapshotResponse? {
        let q = project.flatMap { $0.isEmpty ? nil : "&project=" + ($0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? $0) } ?? ""
        return try? await get("/api/feed?scope=timeline&limit=160\(q)", as: FeedSnapshotResponse.self)
    }

    @discardableResult
    public func feedOpen(id: String) async -> FeedOpenResponse? {
        try? await post("/api/feed/open", ["id": id], as: FeedOpenResponse.self)
    }

    @discardableResult
    public func feedReply(
        id: String,
        body: String,
        choiceKey: String? = nil,
        images: [String] = [],
        resolve: Bool,
        mediaPath: String? = nil,
        mediaDisplayPath: String? = nil,
        mediaTimeMs: Int? = nil,
        mediaIndex: Int? = nil,
        mediaCount: Int? = nil,
        localTransport: (@Sendable ([String: Any]) async -> FeedReplyResponse?)? = nil
    ) async -> FeedReplyResponse? {
        var payload: [String: Any] = ["id": id, "body": body, "resolve": resolve]
        if let choiceKey, !choiceKey.isEmpty { payload["choiceKey"] = choiceKey }
        if !images.isEmpty { payload["images"] = images }
        if let mediaPath, !mediaPath.isEmpty { payload["mediaPath"] = mediaPath }
        if let mediaDisplayPath, !mediaDisplayPath.isEmpty { payload["mediaDisplayPath"] = mediaDisplayPath }
        if let mediaTimeMs { payload["mediaTimeMs"] = mediaTimeMs }
        if let mediaIndex, mediaIndex > 0 { payload["mediaIndex"] = mediaIndex }
        if let mediaCount, mediaCount > 0 { payload["mediaCount"] = mediaCount }
        if let localTransport { return await localTransport(payload) }
        return try? await post("/api/feed/reply", payload, as: FeedReplyResponse.self)
    }

    @discardableResult
    public func feedRead(id: String, replyIds: [String]) async -> Bool {
        (try? await post("/api/feed/read", ["id": id, "replyIds": replyIds], as: OkReply.self))?.ok ?? false
    }

    public func mediaRequest(path: String, machine: String) -> URLRequest? {
        var comps = URLComponents(url: base.appendingPathComponent("api/media"), resolvingAgainstBaseURL: false)
        comps?.queryItems = [
            URLQueryItem(name: "path", value: path),
            URLQueryItem(name: "machine", value: machine),
        ]
        guard let url = comps?.url else { return nil }
        var r = URLRequest(url: url)
        if !token.isEmpty {
            r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        r.timeoutInterval = 120
        return r
    }

    public func fetchMedia(path: String, machine: String) async -> Data? {
        guard let r = mediaRequest(path: path, machine: machine) else { return nil }
        guard let (data, resp) = try? await session.data(for: r),
              let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return nil }
        return data
    }

    public func focus(_ pane: String) async {
        await post("/api/focus", ["pane": pane])
    }

    /// Bytes into a pane as typed (herdr pane.send_text).
    @discardableResult
    public func type(_ pane: String, _ text: String) async -> Bool {
        await post("/api/text", ["pane": pane, "text": text])
    }

    /// Resume a session by id/folder.
    public func resume(
        cwd: String,
        kind: String,
        profile: String? = nil,
        session: String,
        mode: String = "resume",
        text: String = "",
        label: String
    ) async throws -> PendingInfo {
        try await post(
            "/api/resume",
            [
                "cwd": cwd,
                "kind": kind,
                "profile": profile ?? "",
                "session": session,
                "mode": mode,
                "text": text,
                "label": label,
            ],
            as: PendingInfo.self
        )
    }

    @discardableResult
    public func close(_ pane: String) async -> Bool {
        guard let r = try? await post("/api/close", ["pane": pane], as: PaneResponse.self) else { return false }
        if r.ok { return true }
        let err = (r.error ?? "").lowercased()
        return err.contains("not_found") || err.contains("no terminal") || err.contains("not found")
    }

    public func reindex() async {
        await post("/api/reindex", [:])
    }

    public func reindexMachines() async {
        await post("/api/reindex", ["machines": true])
    }

    public func setMachinePausing(_ machine: String, paused: Bool) async {
        await post("/api/machine/pausing", ["machine": machine, "paused": paused])
    }

    public func pane(_ id: String, lines: Int = 160) async -> String {
        let q = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
        let r = try? await get("/api/pane?id=\(q)&lines=\(lines)", as: PaneResponse.self)
        return r?.ok == true ? (r?.text ?? "") : ""
    }

    public func folders(_ q: String, machine: String? = nil) async -> [FolderInfo] {
        let e = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? q
        let m = machine.map { "&machine=" + ($0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? $0) } ?? ""
        return (try? await get("/api/folders?q=\(e)\(m)", as: FoldersResponse.self))?.folders ?? []
    }

    public func gateStatus() async -> GateStatusInfo? {
        try? await get("/api/gate/status", as: GateStatusInfo.self)
    }

    public func updateGateConfig(
        mode: String,
        away: String,
        undoMs: Int,
        parentPermissionGraceSec: Int,
        shadow: Bool,
        idleSec: Int? = nil,
        autoDefer: String? = nil,
        autoDeferSec: Int? = nil,
        autoDeferAwaySec: Int? = nil
    ) async -> GateStatusInfo? {
        var body: [String: Any] = ["mode": mode, "away": away, "undoMs": undoMs, "shadow": shadow]
        body["parentPermissionGraceSec"] = parentPermissionGraceSec
        if let idleSec { body["idleSec"] = max(0, idleSec) }
        if let autoDefer { body["autoDefer"] = autoDefer }
        if let autoDeferSec { body["autoDeferSec"] = max(1, autoDeferSec) }
        if let autoDeferAwaySec { body["autoDeferAwaySec"] = max(1, autoDeferAwaySec) }
        return try? await post("/api/gate/config", body, as: GateStatusInfo.self)
    }

    public func holdGate(pane: String, holdSec: Int = 20, permanent: Bool = false) async {
        guard !pane.isEmpty else { return }
        await post("/api/gate/hold", ["pane": pane, "holdSec": holdSec, "permanent": permanent])
    }

    public func gateVeto(_ pane: String) async {
        await post("/api/gate/veto", ["pane": pane])
    }

    /// Push a refreshed decision-provider API key to reflexd without restarting
    /// the daemon (e.g. after a background launch could not read Keychain).
    @discardableResult
    public func pushDecisionKey(variable: String, key: String) async -> Bool {
        guard !variable.isEmpty, !key.isEmpty else { return false }
        struct Ack: Decodable { let ok: Bool }
        return (try? await post("/api/gate/key", ["variable": variable, "key": key], as: Ack.self))?.ok == true
    }

    public func desktopControlRequest(
        machine: String,
        action: String,
        requestId: String,
        source: String? = nil,
        authenticated: Bool? = nil,
        expiresAtMs: Int? = nil
    ) -> URLRequest {
        let normalizedAction = action.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let intent: String?
        let approveIntent: Bool?
        let denyIntent: Bool?
        switch normalizedAction {
        case "approve":
            intent = "approve"
            approveIntent = true
            denyIntent = false
        case "deny":
            intent = "deny"
            approveIntent = false
            denyIntent = true
        default:
            intent = nil
            approveIntent = nil
            denyIntent = nil
        }
        let trimmedSource = source?.trimmingCharacters(in: .whitespacesAndNewlines)
        let payload = DesktopControlRequestPayload(
            machine: machine,
            id: requestId,
            action: normalizedAction,
            requestId: requestId.isEmpty ? nil : requestId,
            source: (trimmedSource?.isEmpty == false) ? trimmedSource : nil,
            authenticated: authenticated,
            intent: intent,
            approveIntent: approveIntent,
            denyIntent: denyIntent,
            expiresAtMs: expiresAtMs
        )
        return encodedRequest("/api/desktops/control", payload: payload)
    }

    @discardableResult
    public func desktopControl(
        machine: String,
        action: String,
        requestId: String,
        source: String? = nil,
        authenticated: Bool? = nil,
        expiresAtMs: Int? = nil
    ) async -> DesktopControlActionResult {
        let req = desktopControlRequest(
            machine: machine,
            action: action,
            requestId: requestId,
            source: source,
            authenticated: authenticated,
            expiresAtMs: expiresAtMs
        )
        do {
            let (data, resp) = try await session.data(for: req)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let reply = try? JSONDecoder().decode(ControlWireReply.self, from: data)
            if (200..<300).contains(status), (reply?.ok ?? false) {
                return DesktopControlActionResult(ok: true, statusCode: status, error: nil)
            }
            let rawError = reply?.error?.trimmingCharacters(in: .whitespacesAndNewlines)
            let message: String
            if let rawError, !rawError.isEmpty {
                message = rawError
            } else {
                switch status {
                case 409: message = "Desktop control request is stale or already resolved (409)."
                case 423: message = "Desktop control is locked or requires authentication (423)."
                case 401, 403: message = "Mac rejected authentication (\(status))."
                default: message = status > 0 ? "Mac rejected desktop control (HTTP \(status))." : "Mac did not confirm desktop control."
                }
            }
            return DesktopControlActionResult(ok: false, statusCode: status, error: message)
        } catch {
            return DesktopControlActionResult(ok: false, statusCode: 0, error: error.localizedDescription)
        }
    }

    public func desktopControl(_ machine: String, id: String, action: String) async -> Bool {
        await desktopControl(machine: machine, action: action, requestId: id).ok
    }

    public func desktopSettings() async -> VoxlSettingsResponse? {
        let r = request("/api/desktops/settings", timeout: 5)
        guard let (data, _) = try? await session.data(for: r) else { return nil }
        return try? JSONDecoder().decode(VoxlSettingsResponse.self, from: data)
    }

    public func updateDesktopSettings(_ patch: [String: Any]) async -> VoxlSettingsResponse? {
        let r = request("/api/desktops/settings", body: patch, timeout: 8)
        guard let (data, _) = try? await session.data(for: r) else { return nil }
        return try? JSONDecoder().decode(VoxlSettingsResponse.self, from: data)
    }

    public func desktops() async -> [DesktopInfo]? {
        let r = request("/api/desktops", timeout: 8)
        guard let (data, _) = try? await session.data(for: r),
              let res = try? JSONDecoder().decode(DesktopsListResponse.self, from: data),
              res.ok else { return nil }
        return res.desktops ?? []
    }

    public func desktopStop(_ machine: String) async -> Bool {
        let r = request("/api/desktops/stop", body: ["machine": machine], timeout: 8)
        guard let (_, resp) = try? await session.data(for: r),
              let http = resp as? HTTPURLResponse else { return false }
        return http.statusCode == 200
    }

    public func desktopLaunch(_ machine: String) async -> DesktopLaunchResponse? {
        let r = request("/api/desktops/launch", body: ["machine": machine], timeout: 10)
        guard let (data, _) = try? await session.data(for: r) else { return nil }
        return try? JSONDecoder().decode(DesktopLaunchResponse.self, from: data)
    }

    public func authGrant() async -> AuthGrantResponse? {
        let r = request("/api/auth/grant", body: [:], timeout: 5)
        guard let (data, _) = try? await session.data(for: r) else { return nil }
        return try? JSONDecoder().decode(AuthGrantResponse.self, from: data)
    }
}
