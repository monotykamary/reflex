import Foundation
import ReflexShared

// Clean UniFFI Bridge Seam for Option A (`core/reflex-client` -> `ReflexClientFFI`).
//
// Today, `ReflexCoreBridge` runs natively over `ReflexShared.ReflexAPIClient` (URLSession HTTP/WS).
// Once the Rust Architect publishes `ReflexClientFFI.xcframework` from `core/reflex-client`,
// flip `#if canImport(ReflexClientFFI)` cleanly without touching a single SwiftUI screen.

public struct ReflexCoreConfig: Equatable, Codable, Sendable {
    public var baseURL: URL
    public var token: String
    public var machineName: String
    public var tailscaleHost: String?

    public init(baseURL: URL, token: String, machineName: String = "Mac Studio", tailscaleHost: String? = nil) {
        self.baseURL = baseURL
        self.token = token
        self.machineName = machineName
        self.tailscaleHost = tailscaleHost
    }
}

public enum ReflexCoreTransportBackend: String, Sendable {
    case uniffiRust = "ReflexClientFFI (Rust)"
    case swiftDirect = "ReflexAPIClient (Swift)"
    case offlineDemo = "Demo Fixture Engine"
}

public enum ReflexCoreEvent: Sendable {
    case connected(Bool)
    case stateUpdated(StateInfo)
    case feedUpdated(FeedSnapshotResponse)
    case desktopsUpdated([DesktopInfo])
    case terminalData(pane: String, bytes: Data)
    case terminalState(pane: String, owner: String, cols: Int, rows: Int)
    case error(String)
}

public protocol ReflexCoreTransport: Sendable {
    var backend: ReflexCoreTransportBackend { get }
    func fetchState() async throws -> StateInfo
    func fetchFeed(project: String?) async -> FeedSnapshotResponse?
    func fetchDesktops() async -> [DesktopInfo]?
    func fetchStopped() async throws -> [StoppedInfo]
    func answer(item: Int, pane: String, key: String) async -> Bool
    func dismiss(item: Int) async -> Bool
    func replyFeed(postId: String, body: String, choiceKey: String?, resolve: Bool) async -> FeedReplyResponse?
    func candidates(text: String, harness: String?, machine: String?) async throws -> CandidatesResponse
    func route(text: String, dry: Bool) async throws -> RouteResponse
    func send(pane: String, text: String, label: String) async throws -> PendingInfo
    func spawn(cwd: String, kind: String, text: String) async throws -> PendingInfo
    func desktopLaunch(machine: String) async -> DesktopLaunchResponse?
    func desktopStop(machine: String) async -> Bool
    func typeText(pane: String, text: String) async -> Bool
    func closePane(_ pane: String) async -> Bool
    func openStateSocket() -> URLSessionWebSocketTask
    func openTerminalSocket(pane: String, cols: Int, rows: Int) -> URLSessionWebSocketTask
}

/// Default SwiftPM transport backed by `ReflexShared.ReflexAPIClient`.
public struct SwiftAPICoreTransport: ReflexCoreTransport {
    public let backend: ReflexCoreTransportBackend = .swiftDirect
    public let client: ReflexAPIClient

    public init(config: ReflexCoreConfig, session: URLSession = .shared) {
        self.client = ReflexAPIClient(base: config.baseURL, token: config.token, session: session)
    }

    public func fetchState() async throws -> StateInfo { try await client.state() }
    public func fetchFeed(project: String?) async -> FeedSnapshotResponse? { await client.feed(project: project) }
    public func fetchDesktops() async -> [DesktopInfo]? { await client.desktops() }
    public func fetchStopped() async throws -> [StoppedInfo] { try await client.stopped() }
    public func answer(item: Int, pane: String, key: String) async -> Bool { await client.answer(item: item, pane: pane, key: key) }
    public func dismiss(item: Int) async -> Bool { await client.dismiss(item) }
    public func replyFeed(postId: String, body: String, choiceKey: String?, resolve: Bool) async -> FeedReplyResponse? {
        await client.feedReply(id: postId, body: body, choiceKey: choiceKey, resolve: resolve)
    }
    public func candidates(text: String, harness: String?, machine: String?) async throws -> CandidatesResponse {
        try await client.candidatesWithMemory(text, harness: harness, machine: machine, memory: "")
    }
    public func route(text: String, dry: Bool) async throws -> RouteResponse {
        try await client.routeWithMemory(text, memory: "", dry: dry)
    }
    public func send(pane: String, text: String, label: String) async throws -> PendingInfo {
        try await client.send(pane: pane, text: text, label: label)
    }
    public func spawn(cwd: String, kind: String, text: String) async throws -> PendingInfo {
        try await client.spawn(cwd: cwd, kind: kind, text: text)
    }
    public func desktopLaunch(machine: String) async -> DesktopLaunchResponse? { await client.desktopLaunch(machine) }
    public func desktopStop(machine: String) async -> Bool { await client.desktopStop(machine) }
    public func typeText(pane: String, text: String) async -> Bool { await client.type(pane, text) }
    public func closePane(_ pane: String) async -> Bool { await client.close(pane) }
    public func openStateSocket() -> URLSessionWebSocketTask { client.stateSocket() }
    public func openTerminalSocket(pane: String, cols: Int, rows: Int) -> URLSessionWebSocketTask {
        client.termSocket(pane: pane, cols: cols, rows: rows)
    }
}

/// Factory that prefers UniFFI `ReflexClientFFI` whenever linked, falling back seamlessly to `SwiftAPICoreTransport`.
public enum ReflexCoreBridge {
    public static func makeTransport(config: ReflexCoreConfig) -> any ReflexCoreTransport {
        #if canImport(ReflexClientFFI)
        // Plug-in point for Rust `core/reflex-client` UniFFI bindings (`ReflexClientFFI`).
        // Return UniFFIReflexCoreTransport(config: config) once XCFramework is added to project.yml.
        return SwiftAPICoreTransport(config: config)
        #else
        return SwiftAPICoreTransport(config: config)
        #endif
    }

    /// Parses Reflex QR codes emitted by `Pairing.swift`:
    /// `https://<tailnet>/connect.html#<32-hex-code>[.<32-hex-ticket>]`
    public static func parsePairingQR(_ raw: String) -> (baseURL: URL, code: String)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(), (scheme == "https" || scheme == "http"),
              let host = url.host, !host.isEmpty,
              let fragment = url.fragment, !fragment.isEmpty else {
            return nil
        }
        let code = String(fragment.split(separator: ".", maxSplits: 1).first ?? Substring(fragment))
        guard code.count >= 8 else { return nil }
        var comps = URLComponents()
        comps.scheme = scheme
        comps.host = host
        comps.port = url.port
        guard let base = comps.url else { return nil }
        return (base, code)
    }
}
