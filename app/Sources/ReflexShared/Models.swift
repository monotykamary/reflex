import Foundation

// Presentation helpers for Contracts.generated.swift, shared across macOS and iOS.

/// Pure harness profile spec parser ("claude[tom]" <-> ("claude", "tom")).
public enum ProfileSpec {
    /// "claude" with nil or "" -> "claude"; with "tom" -> "claude[tom]".
    public static func spec(_ kind: String, _ profile: String?) -> String {
        guard let p = profile, !p.isEmpty else { return kind }
        return "\(kind)[\(p)]"
    }

    /// "claude[tom]" -> ("claude", "tom"); "claude" -> ("claude", "").
    public static func split(_ spec: String) -> (kind: String, profile: String) {
        guard spec.hasSuffix("]"), let open = spec.firstIndex(of: "[") else { return (spec, "") }
        return (String(spec[..<open]), String(spec[spec.index(after: open)..<spec.index(before: spec.endIndex)]))
    }

    /// Whether a session or agent matches "/claude" or "/claude[tom]".
    public static func matches(_ wanted: String, kind: String, profile: String?) -> Bool {
        let (k, p) = split(wanted)
        guard k == kind else { return false }
        return p.isEmpty || p == (profile ?? "")
    }
}

/// Pure pane machine-prefix helper ("work/pane-1" -> "work", "pane-1" -> "").
public enum PaneAddress {
    public static func machine(of pane: String) -> String {
        let parts = pane.split(separator: "/", maxSplits: 1)
        return parts.count == 2 ? String(parts[0]) : ""
    }
}

extension DesktopInfo: Identifiable {}

extension AgentInfo: Identifiable {
    public var id: String { pane }
    public var spec: String { ProfileSpec.spec(kind, profile) }

    public var machine: String { PaneAddress.machine(of: pane) }
    public var remote: Bool { !machine.isEmpty }
    public var label: String { "\(spec) · \(folder)" + (remote ? " on \(machine)" : "") }
    public var place: String {
        guard !machine.isEmpty else { return cwd.abbreviatingHome }
        return "\(machine): \(Place.tilde(cwd))"
    }
    public var folder: String { (cwd as NSString).lastPathComponent }
}

/// An agent herdr-core lost, not one you ended: a restart, a lost holder
/// or a signal took it (`/api/stopped`; daemon/native/src/terminal.rs). Shown until you
/// resume or dismiss it.
extension StoppedInfo: Identifiable {
    public var id: String { pane }

    public var machine: String { PaneAddress.machine(of: pane) }
    public var folder: String { (cwd as NSString).lastPathComponent }
    public var place: String { Place.on(machine, cwd) }
    public var title_: String { title.isEmpty ? "\(kind) · \(folder)" : title }

    public var line: String {
        let how: String
        switch why {
        case "signaled": how = "crashed"
        case "holder_lost": how = "lost with herdr-core"
        case "host_shutdown": how = "lost at shutdown"
        default: how = "lost in a restart"
        }
        guard let ms = Double(at), ms > 0 else { return how }
        let s = Date().timeIntervalSince1970 - ms / 1000
        let ago = s < 3600 ? "\(max(1, Int(s / 60))) min ago" : s < 86400 ? "\(Int(s / 3600)) h ago" : "\(Int(s / 86400)) d ago"
        return "\(how) · \(ago)"
    }
}

/// A session Reflex is waking a sandbox for or starting right now, shown
/// optimistically in the menu bar and edge rail until the real agent appears.
public struct StartingSession: Identifiable, Equatable, Sendable {
    public var id = UUID()
    public var kind: String
    public var profile: String?
    public var cwd: String
    public var title: String
    public var stage: String
    public var dispatchId: Int? = nil
    public var existingPanes: Set<String> = []
    public var startedAt = Date()
    public var settledAt: Date? = nil

    public init(
        id: UUID = UUID(),
        kind: String,
        profile: String? = nil,
        cwd: String,
        title: String,
        stage: String,
        dispatchId: Int? = nil,
        existingPanes: Set<String> = [],
        startedAt: Date = Date(),
        settledAt: Date? = nil
    ) {
        self.id = id
        self.kind = kind
        self.profile = profile
        self.cwd = cwd
        self.title = title
        self.stage = stage
        self.dispatchId = dispatchId
        self.existingPanes = existingPanes
        self.startedAt = startedAt
        self.settledAt = settledAt
    }

    public var machine: String { Place.machine(cwd) }
    public var folder: String {
        let p = Place.path(cwd)
        return p.isEmpty ? machine : (p as NSString).lastPathComponent
    }
    public var subtitle: String {
        [kind, folder.isEmpty ? nil : folder, stage].compactMap { $0 }.joined(separator: " · ")
    }
}

/// A folder or an earlier session on another Mac has the path
/// "<machine>:<path>" ("work:/Users/you/VCS/app"); one on this Mac has its
/// plain absolute path. reflexd reads it the same way (daemon/native/src/routing.rs):
/// a session started there starts in that Mac's herdr.
public enum Place {
    /// The machine a path is on, "" for this Mac.
    public static func machine(_ p: String) -> String {
        p.isEmpty || p.hasPrefix("/") ? "" : String(p.prefix { $0 != ":" })
    }

    /// The path on its own machine.
    public static func path(_ p: String) -> String {
        let m = machine(p)
        return m.isEmpty ? p : String(p.dropFirst(m.count + 1))
    }

    public static func on(_ machine: String, _ path: String) -> String { machine.isEmpty ? path : machine + ":" + path }

    /// Under its own Mac's home, not this one's: /Users/<anyone>/x reads ~/x.
    public static func tilde(_ path: String) -> String {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        return parts.count >= 3 && parts[1] == "Users" ? "~" + parts.dropFirst(3).map { "/" + $0 }.joined() : path
    }

    /// ~/VCS/app here; ~/VCS/app on another Mac too (its chip says which).
    public static func short(_ p: String) -> String {
        machine(p).isEmpty ? p.abbreviatingHome : tilde(path(p))
    }
}

extension OptionInfo: Identifiable {
    public var id: String { key }
}

extension ItemInfo: Identifiable {
    public var isActionableAsk: Bool { kind == "ask" }
    public var isLivePrompt: Bool { isActionableAsk || !options.isEmpty }

    public var isQueuedCodexQuestion: Bool {
        isActionableAsk && options.count == 1 && options.first?.action.key == "shift-left"
    }

    public var isCodexFolderAccess: Bool {
        isActionableAsk && body.hasPrefix("Trust this folder?\n/") &&
            options.map(\.label) == ["Trust and continue", "Back to Agent Command Center"]
    }

    public var isArrowFolderAccess: Bool {
        let lines = body.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        let hasTrustQuestion = lines.contains("Do you trust the contents of this project?")
            || lines.contains { $0.hasPrefix("Quick safety check:") && $0.lowercased().contains("trust") }
        return isActionableAsk && options.count == 2 &&
            Set(options.map(\.label)) == ["No, exit", "Yes, I trust this folder"] &&
            (body.lowercased().hasSuffix("esc to cancel") || hasTrustQuestion)
    }

    public var isCodexHooksReview: Bool {
        let low = body.lowercased()
        return isActionableAsk
            && (low.contains("hooks need review") || low.contains("hooks can run outside the sandbox"))
    }

    /// Focusing a terminal acknowledges passive notices, never a pending choice.
    public func clearsOnFocus(of focusedPane: String) -> Bool {
        !focusedPane.isEmpty && pane == focusedPane && kind != "route" && !isActionableAsk
    }

    /// Redraws and edits can generate new item IDs for the same prompt.
    public func shouldSurface(seen: Set<Int>?, lastAsked: Date?, now: Date) -> Bool {
        guard isActionableAsk else { return false }
        let immediate = seen == nil || isQueuedCodexQuestion || isCodexFolderAccess || isArrowFolderAccess || isCodexHooksReview
        guard let seen else { return immediate }
        return !seen.contains(id) && (immediate || now.timeIntervalSince(lastAsked ?? .distantPast) > 10)
    }

    /// True ONLY when the daemon explicitly provided distinct approve/deny option keys
    /// matching real options on this item AND a non-empty approvalNonce.
    public var hasExplicitBinaryApproval: Bool {
        guard let nonce = approvalNonce?.trimmingCharacters(in: .whitespacesAndNewlines), !nonce.isEmpty,
              let approve = approveKey?.trimmingCharacters(in: .whitespacesAndNewlines), !approve.isEmpty,
              let deny = denyKey?.trimmingCharacters(in: .whitespacesAndNewlines), !deny.isEmpty,
              approve != deny else {
            return false
        }
        let optionKeys = Set(options.map(\.key))
        return optionKeys.contains(approve) && optionKeys.contains(deny)
    }
}

extension PendingInfo: Identifiable {}

extension ReceiptInfo: Identifiable {}

extension FeedMediaInfo: Identifiable {
    public var id: String { "\(machine):\(path)" }
}

extension FeedOptionInfo: Identifiable {
    public var id: String { key }
}

extension FeedReplyInfo: Identifiable {}

extension FeedPostInfo: Identifiable {
    public var selectedOption: FeedOptionInfo? {
        guard status == "resolved",
              let key = replies.last(where: { $0.author == "user" && $0.choiceKey != nil })?.choiceKey else { return nil }
        return options.first { $0.key == key }
    }

    public var visualMedia: [FeedMediaInfo] { media.filter { $0.kind == "image" || $0.kind == "video" || $0.kind == "audio" } }
    public var fileAttachments: [FeedMediaInfo] { media.filter { $0.kind == "file" } }
}

extension FeedSnapshotResponse {
    public mutating func retainLoaded(from previous: Self) {
        guard let overflow else { return }
        let loaded = Dictionary(previous.posts.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
        posts += overflow.compactMap { loaded[$0] }
    }

    /// Only snapshots own feed membership. Update the existing card while
    /// waiting for the next snapshot, even when it was answered from history.
    public mutating func confirm(_ result: FeedReplyResponse?, for id: String) {
        guard let result, result.ok, let post = result.post, post.id == id else { return }
        if let i = posts.firstIndex(where: { $0.id == id }), posts[i].updatedAt <= post.updatedAt {
            posts[i] = post
        }
    }

    public static let empty = FeedSnapshotResponse(ok: true, rev: 0, open: 0, urgent: 0, projects: [], prefs: nil, posts: [])
}

extension StateInfo {
    public static let empty = StateInfo(now: 0, undo: 2000, herdr: false, folders: 0, agents: [], inbox: [], pending: [], receipts: [], feed: nil)

    public func sameContent(as other: StateInfo) -> Bool {
        undo == other.undo
            && herdr == other.herdr
            && folders == other.folders
            && agents == other.agents
            && inbox == other.inbox
            && pending == other.pending
            && receipts == other.receipts
            && feed == other.feed
    }

    /// An async question needs attention even while its turn keeps running.
    /// Only project this onto the UI. Session management needs the real status.
    public var railAgents: [AgentInfo] {
        let waiting = Set(inbox.filter(\.isActionableAsk).map(\.pane))
        guard !waiting.isEmpty else { return agents }
        return agents.map { agent in
            guard waiting.contains(agent.pane) else { return agent }
            var row = agent
            row.status = "blocked"
            return row
        }
    }
}

extension FolderInfo: Identifiable {
    public var id: String { path }
}

extension GateEventInfo: Identifiable {
    public var id: String { eventId ?? "\(at)-\(pane)-\(command.prefix(24))" }
}

extension GateHookStatus {
    public static let empty = GateHookStatus(agy: false, claude: false, pi: false, opencode: false, codex: "tui")
    public var anyInstalled: Bool { agy || claude || pi || opencode || amp == true || codex == "hook" }
}

extension String {
    public var abbreviatingHome: String {
        let home = NSHomeDirectory()
        return hasPrefix(home) ? "~" + dropFirst(home.count) : self
    }

    /// Daemon labels start with "-> " for plain-text surfaces; glass UI shows an icon instead.
    public var bare: String { hasPrefix("→ ") ? String(dropFirst(2)) : self }
}

public enum AgentStatus {
    public static func symbolColorName(_ status: String) -> String {
        switch status {
        case "working": return "blue"
        case "blocked": return "amber"
        case "done": return "green"
        default: return "grey"
        }
    }
}

public struct VoxlStreamSettings: Codable, Equatable, Sendable {
    public var profile: String = "sharp"
    public var preset: String = "superfast"
    public var crf: Int = 18
    public var minKbps: Int = 2000
    public var maxKbps: Int = 45000
    public var framerate: Int = 60
    public var encoderThreads: Int = 4
    public var adaptiveThreads: Bool = false
    public var paintoverCrf: Int = 12
    public var paintoverBurst: Int = 3
    public var paintoverDelayMs: Int = 120
    public var captureScale: Double = 0
    public var maxCapturePixels: Int = 4096000
    public var audioEnabled: Bool = true
    public var audioBitrate: Int = 128000
    public var audioBuffer: String = "adaptive"
    public var enableClipboard: String = "true"
    public var enableResize: Bool = false
    public var resizeScale: Double = 0
    public var showCursor: Bool = false
    public var scrollPxPerNotch: Int = 180
    public var stripes: Int = 1
    public var convertThreads: Int = 4
    public var coalesceUs: Int = 0
    public var showStats: Bool = false

    public init() {}

    public init(from decoder: Decoder) throws {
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

public struct VoxlSettingsResponse: Decodable, Sendable {
    public var ok: Bool
    public var settings: VoxlStreamSettings?
    public var restarted: Bool?
    public var args: [String]?

    public init(ok: Bool, settings: VoxlStreamSettings? = nil, restarted: Bool? = nil, args: [String]? = nil) {
        self.ok = ok
        self.settings = settings
        self.restarted = restarted
        self.args = args
    }
}

public struct PairingResponse: Decodable, Sendable {
    public var ok: Bool
    public var token: String?
    public var error: String?

    public init(ok: Bool, token: String? = nil, error: String? = nil) {
        self.ok = ok
        self.token = token
        self.error = error
    }
}

public struct AnswerRequestPayload: Codable, Equatable, Sendable {
    public var item: Int
    public var key: String
    public var pane: String?
    public var approvalNonce: String?
    public var intent: String?
    public var approveIntent: Bool?
    public var denyIntent: Bool?
    public var source: String?
    public var authenticated: Bool?
    public var expiresAtMs: Int?

    public init(
        item: Int,
        key: String,
        pane: String? = nil,
        approvalNonce: String? = nil,
        intent: String? = nil,
        approveIntent: Bool? = nil,
        denyIntent: Bool? = nil,
        source: String? = nil,
        authenticated: Bool? = nil,
        expiresAtMs: Int? = nil
    ) {
        self.item = item
        self.key = key
        self.pane = pane
        self.approvalNonce = approvalNonce
        self.intent = intent
        self.approveIntent = approveIntent
        self.denyIntent = denyIntent
        self.source = source
        self.authenticated = authenticated
        self.expiresAtMs = expiresAtMs
    }
}

public struct AnswerActionResult: Equatable, Sendable {
    public var ok: Bool
    public var dispatchId: Int?
    public var queued: Bool
    public var statusCode: Int
    public var error: String?

    public init(
        ok: Bool,
        dispatchId: Int? = nil,
        queued: Bool = false,
        statusCode: Int = 200,
        error: String? = nil
    ) {
        self.ok = ok
        self.dispatchId = dispatchId
        self.queued = queued
        self.statusCode = statusCode
        self.error = error
    }
}

public struct DesktopControlRequestPayload: Codable, Equatable, Sendable {
    public var machine: String
    public var id: String
    public var action: String
    public var requestId: String?
    public var source: String?
    public var authenticated: Bool?
    public var intent: String?
    public var approveIntent: Bool?
    public var denyIntent: Bool?
    public var expiresAtMs: Int?

    public init(
        machine: String,
        id: String,
        action: String,
        requestId: String? = nil,
        source: String? = nil,
        authenticated: Bool? = nil,
        intent: String? = nil,
        approveIntent: Bool? = nil,
        denyIntent: Bool? = nil,
        expiresAtMs: Int? = nil
    ) {
        self.machine = machine
        self.id = id
        self.action = action
        self.requestId = requestId
        self.source = source
        self.authenticated = authenticated
        self.intent = intent
        self.approveIntent = approveIntent
        self.denyIntent = denyIntent
        self.expiresAtMs = expiresAtMs
    }
}

public struct DesktopControlActionResult: Equatable, Sendable {
    public var ok: Bool
    public var statusCode: Int
    public var error: String?

    public init(ok: Bool, statusCode: Int = 200, error: String? = nil) {
        self.ok = ok
        self.statusCode = statusCode
        self.error = error
    }
}
