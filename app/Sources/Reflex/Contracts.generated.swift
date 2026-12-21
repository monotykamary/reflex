// Generated from daemon/native/src/wire.rs by scripts/contracts.sh. Do not edit.

struct AgentInfo: Codable, Hashable {
    var pane: String
    var name: String
    var kind: String
    var status: String
    var cwd: String
    var title: String
    var seq: Int
    var session: String
    var parent: String?
    var profile: String?
    var blockKind: String?
}

struct StoppedInfo: Codable, Hashable {
    var pane: String
    var name: String
    var kind: String
    var cwd: String
    var title: String
    var session: String
    var why: String
    var at: String
    var profile: String?
}

struct StoppedResponse: Codable, Hashable {
    var ok: Bool
    var stopped: [StoppedInfo]
}

struct ActionInfo: Codable, Hashable {
    var type: String
    var pane: String?
    var cwd: String?
    var kind: String?
    var text: String?
    var key: String?
    var session: String?
    var mode: String?
}

struct OptionInfo: Codable, Hashable {
    var key: String
    var label: String
    var action: ActionInfo
}

struct ItemInfo: Codable, Hashable {
    var id: Int
    var kind: String
    var pane: String
    var agent: String
    var title: String
    var body: String
    var options: [OptionInfo]
    var at: Int
}

struct PendingInfo: Codable, Hashable {
    var id: Int
    var label: String
    var action: ActionInfo
    var due: Int
    var left: Int
    var item: Int
}

struct ReceiptInfo: Codable, Hashable {
    var id: Int
    var label: String
    var ok: Bool
    var detail: String
    var at: Int
}

struct FeedSummaryInfo: Codable, Hashable {
    var rev: Int
    var open: Int
    var urgent: Int
}

struct FeedMediaInfo: Codable, Hashable {
    var path: String
    var displayPath: String
    var kind: String
    var machine: String
    var mime: String
}

struct FeedOptionInfo: Codable, Hashable {
    var key: String
    var label: String
    var detail: String?
}

struct FeedReplyInfo: Codable, Hashable {
    var id: String
    var at: Int
    var author: String
    var authorLabel: String
    var body: String
    var choiceKey: String?
    var images: [String]?
    var mediaPath: String?
    var mediaDisplayPath: String?
    var mediaIndex: Int?
    var mediaCount: Int?
    var mediaTimeMs: Int?
    var via: String
}

struct FeedPostInfo: Codable, Hashable {
    var id: String
    var seq: Int
    var at: Int
    var updatedAt: Int
    var source: String
    var kind: String
    var status: String
    var authorPane: String
    var authorName: String
    var authorKind: String
    var authorProfile: String?
    var authorSession: String?
    var cwd: String
    var project: String
    var machine: String
    var title: String
    var body: String
    var media: [FeedMediaInfo]
    var options: [FeedOptionInfo]
    var mentions: [String]
    var tags: [String]
    var threadId: String?
    var supersedes: String?
    var supersededBy: String?
    var replies: [FeedReplyInfo]
    var userScore: Int
    var userUrgency: String
    var userReason: String
    var read: Bool?
    var priority: Bool?
    var needsAnswer: Bool?
}

struct FeedPrefsInfo: Codable, Hashable {
    var rules: String
    var likedExamples: [String]
    var dismissedExamples: [String]
}

struct FeedOpenResponse: Codable, Hashable {
    var ok: Bool
    var pane: String?
    var resumed: Bool?
    var error: String?
}

struct FeedReplyResponse: Codable, Hashable {
    var post: FeedPostInfo?
    var ok: Bool
    var delivered: Bool?
    var queued: Bool?
    var resumed: Bool?
    var pane: String?
    var error: String?
}

struct FeedSnapshotResponse: Codable, Hashable {
    var ok: Bool
    var rev: Int
    var open: Int
    var urgent: Int
    var projects: [String]
    var prefs: FeedPrefsInfo?
    var posts: [FeedPostInfo]
    var overflow: [String]?
}

struct StateInfo: Codable, Hashable {
    var now: Int
    var undo: Int
    var herdr: Bool
    var folders: Int
    var agents: [AgentInfo]
    var inbox: [ItemInfo]
    var pending: [PendingInfo]
    var receipts: [ReceiptInfo]
    var feed: FeedSummaryInfo?
    var version: Int?
}

struct RouteInfo: Codable, Hashable {
    var decision: String
    var label: String?
    var why: String?
    var title: String?
    var error: String?
    var options: [OptionInfo]?
    var action: ActionInfo?
}

struct PostedInfo: Codable, Hashable {
    var ok: Bool?
    var item: Int?
}

struct RankedInfo: Codable, Hashable {
    var bp: Int
    var label: String
    var action: ActionInfo
}

struct CandidatesResponse: Codable, Hashable {
    var ok: Bool
    var ms: Int?
    var threshold: Int?
    var harness: String?
    var decision: RouteInfo?
    var ranked: [RankedInfo]?
    var error: String?
}

struct RouteResponse: Codable, Hashable {
    var ok: Bool
    var route: RouteInfo?
    var dispatch: PendingInfo?
    var posted: PostedInfo?
    var error: String?
}

struct PaneResponse: Codable, Hashable {
    var ok: Bool
    var text: String?
    var error: String?
}

struct FolderInfo: Codable, Hashable {
    var path: String
    var short: String
    var name: String
    var desc: String
    var branch: String
    var ageHours: Int
}

struct FoldersResponse: Codable, Hashable {
    var ok: Bool
    var folders: [FolderInfo]?
}

struct GateEventInfo: Codable, Hashable {
    var eventId: String?
    var at: Int
    var pane: String
    var session: String?
    var cwd: String?
    var harness: String
    var profile: String?
    var source: String
    var verdict: String
    var rawVerdict: String
    var command: String
    var reason: String
    var steer: String?
    var shadow: Bool
    var away: Bool?
    var jevMs: Int?
    enum CodingKeys: String, CodingKey {
        case eventId = "id", at, pane, session, cwd, harness, profile, source, verdict, rawVerdict, command, reason, steer, shadow, away, jevMs
    }
}

struct GateLogCounts: Codable, Hashable {
    var total: Int
    var activeSession: Int
    var approve: Int
    var deferCount: Int
    var rejectHard: Int
    var ask: Int
    enum CodingKeys: String, CodingKey {
        case total, activeSession, approve, deferCount = "defer", rejectHard = "reject_hard", ask
    }
}

struct GateStatusInfo: Codable, Hashable {
    var ok: Bool
    var mode: String
    var away: String
    var isAway: Bool
    var idleSec: Int
    var awayIdleSec: Int
    var undoMs: Int
    var shadow: Bool
    var sock: String
    var logPath: String?
    var counts: GateLogCounts?
    var recent: [GateEventInfo]
}

struct GateHookStatus: Codable, Hashable {
    var agy: Bool
    var claude: Bool
    var pi: Bool
    var opencode: Bool
    var amp: Bool?
    var codex: String
}

struct ComputerUse: Codable, Hashable {
    var id: String
    var controller: String
    var existingProfile: Bool
    var observe: Bool
    var state: String
    var tool: String
    var busy: Bool
}

struct DesktopInfo: Codable, Hashable {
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

struct DesktopsListResponse: Codable, Hashable {
    var ok: Bool
    var desktops: [DesktopInfo]?
}

struct DesktopLaunchResponse: Codable, Hashable {
    var ok: Bool
    var mode: String?
    var machine: String?
    var baseUrl: String?
    var cleanUrl: String?
    var url: String?
    var error: String?
}

struct AuthGrantResponse: Codable, Hashable {
    var ok: Bool
    var grant: String?
    var baseUrl: String?
    var url: String?
}
