import Foundation

// Wire types of reflexd's JSON API (see daemon/src/model.ts for the source of truth).

struct AgentInfo: Codable, Identifiable, Hashable {
    var pane: String
    var name: String
    var kind: String
    var status: String
    var cwd: String
    var title: String
    var seq: Int
    var session: String
    /// The terminal that started it (an agent's `hc run`), when one did; its
    /// row goes under that agent's. (Optional: an older reflexd sends none.)
    var parent: String?
    /// The harness profile it runs in (`reflex profile`), nil for your own.
    /// (Optional: an older reflexd sends none.)
    var profile: String?
    var id: String { pane }
    /// "claude", or "claude[tom]" in a profile.
    var spec: String { Profiles.spec(kind, profile) }

    /// The machine it runs on ("" for this Mac; see Machines).
    var machine: String { Machines.machine(of: pane) }
    var remote: Bool { !machine.isEmpty }
    /// "claude · reflex", or "claude · reflex on work" for another Mac's.
    var label: String { "\(spec) · \(folder)" + (remote ? " on \(machine)" : "") }
    var place: String {
        guard !machine.isEmpty else { return cwd.abbreviatingHome }
        return "\(machine): \(Place.tilde(cwd))"
    }
    var folder: String { (cwd as NSString).lastPathComponent }
}

/// An agent herdr-core lost, not one you ended: a restart, a lost holder
/// or a signal took it (`/api/stopped`; daemon/src/hc.ts). Shown until you
/// resume or dismiss it.
struct StoppedInfo: Codable, Identifiable, Hashable {
    var pane: String
    var name: String
    var kind: String
    var cwd: String
    var title: String
    /// "" when Reflex never had its id: it resumes the folder's latest.
    var session: String
    /// The core's reason ("stopped_by_restart", "signaled"…), or "restart"
    /// for a kept terminal the core gave a new shell.
    var why: String
    /// When it ended (ms since the epoch), "" when the core doesn't say.
    var at: String
    /// The harness profile it ran in, nil for your own (an older reflexd sends none).
    var profile: String?
    var id: String { pane }

    var machine: String { Machines.machine(of: pane) }
    var folder: String { (cwd as NSString).lastPathComponent }
    /// Its folder on its own Mac, as a resume takes it ("work:/Users/…").
    var place: String { Place.on(machine, cwd) }
    var title_: String { title.isEmpty ? "\(kind) · \(folder)" : title }

    /// "lost in a restart · 2 h ago".
    var line: String {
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

struct StoppedResponse: Codable {
    var ok: Bool
    var stopped: [StoppedInfo]
}

/// A session Reflex is waking a sandbox for or starting right now, shown
/// optimistically in the menu bar and edge rail until the real agent appears.
struct StartingSession: Identifiable, Equatable {
    var id = UUID()
    var kind: String
    var profile: String?
    var cwd: String
    var title: String
    var stage: String
    var dispatchId: Int? = nil
    var existingPanes: Set<String> = []
    var startedAt = Date()
    var settledAt: Date? = nil

    var machine: String { Place.machine(cwd) }
    var folder: String {
        let p = Place.path(cwd)
        return p.isEmpty ? machine : (p as NSString).lastPathComponent
    }
    var subtitle: String {
        [kind, folder.isEmpty ? nil : folder, stage].compactMap { $0 }.joined(separator: " · ")
    }
}

/// A folder or an earlier session on another Mac has the path
/// "<machine>:<path>" ("work:/Users/you/VCS/app"); one on this Mac has its
/// plain absolute path. reflexd reads it the same way (daemon/src/folders.ts):
/// a session started there starts in that Mac's herdr.
enum Place {
    /// The machine a path is on, "" for this Mac.
    static func machine(_ p: String) -> String {
        p.isEmpty || p.hasPrefix("/") ? "" : String(p.prefix { $0 != ":" })
    }

    /// The path on its own machine.
    static func path(_ p: String) -> String {
        let m = machine(p)
        return m.isEmpty ? p : String(p.dropFirst(m.count + 1))
    }

    static func on(_ machine: String, _ path: String) -> String { machine.isEmpty ? path : machine + ":" + path }

    /// Under its own Mac's home, not this one's: /Users/<anyone>/x reads ~/x.
    static func tilde(_ path: String) -> String {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        return parts.count >= 3 && parts[1] == "Users" ? "~" + parts.dropFirst(3).map { "/" + $0 }.joined() : path
    }

    /// ~/VCS/app here; ~/VCS/app on another Mac too (its chip says which).
    static func short(_ p: String) -> String {
        machine(p).isEmpty ? p.abbreviatingHome : tilde(path(p))
    }
}

struct ActionInfo: Codable, Hashable {
    var type: String
    var pane: String?
    var cwd: String?
    var kind: String?
    var text: String?
    var key: String?
    /// For "resume": the earlier session's id, and resume / fork / attach.
    var session: String?
    var mode: String?
}

struct OptionInfo: Codable, Hashable, Identifiable {
    var key: String
    var label: String
    var action: ActionInfo
    var id: String { key }
}

struct ItemInfo: Codable, Identifiable, Hashable {
    var id: Int
    var kind: String
    var pane: String
    var agent: String
    var title: String
    var body: String
    var options: [OptionInfo]
    var at: Int
}

struct PendingInfo: Codable, Identifiable, Hashable {
    var id: Int
    var label: String
    var action: ActionInfo
    var due: Int
    var left: Int
    var item: Int
}

struct ReceiptInfo: Codable, Identifiable, Hashable {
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

struct FeedMediaInfo: Codable, Hashable, Identifiable {
    var path: String
    var displayPath: String
    var kind: String // "image" | "video" | "file"
    var machine: String
    var mime: String
    var id: String { "\(machine):\(path)" }
}

struct FeedOptionInfo: Codable, Hashable, Identifiable {
    var key: String
    var label: String
    var detail: String?
    var id: String { key }
}

struct FeedReplyInfo: Codable, Hashable, Identifiable {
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

struct FeedPostInfo: Codable, Hashable, Identifiable {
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

    var needsAnswer: Bool {
        status == "open" && (!options.isEmpty || ["decision", "question", "blocker"].contains(kind))
    }

    var selectedOption: FeedOptionInfo? {
        guard status == "resolved",
              let key = replies.last(where: { $0.author == "user" && $0.choiceKey != nil })?.choiceKey else { return nil }
        return options.first { $0.key == key }
    }

    var visualMedia: [FeedMediaInfo] { media.filter { $0.kind == "image" || $0.kind == "video" || $0.kind == "audio" } }
    var fileAttachments: [FeedMediaInfo] { media.filter { $0.kind == "file" } }
}

struct FeedPrefsInfo: Codable, Equatable {
    var rules: String
    var likedExamples: [String]
    var dismissedExamples: [String]
}

struct FeedOpenResponse: Codable {
    var ok: Bool
    var pane: String?
    var resumed: Bool?
    var error: String?
}

struct FeedReplyResponse: Codable {
    var post: FeedPostInfo?
    var ok: Bool
    var delivered: Bool?
    var resumed: Bool?
    var pane: String?
    var error: String?
}

struct FeedSnapshotResponse: Codable, Equatable {
    var ok: Bool
    var rev: Int
    var open: Int
    var urgent: Int
    var projects: [String]
    var prefs: FeedPrefsInfo?
    var forYou: [FeedPostInfo]
    var history: [FeedPostInfo]

    struct Overflow: Codable, Equatable {
        var forYou: [String]
        var history: [String]
    }
    var overflow: Overflow?

    mutating func retainLoaded(from previous: Self) {
        guard let overflow else { return }
        let loaded = Dictionary((previous.forYou + previous.history).map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
        forYou += overflow.forYou.compactMap { loaded[$0] }
        history += overflow.history.compactMap { loaded[$0] }
    }

    // Only snapshots own feed membership. Update the existing card while
    // waiting for the next snapshot, even when it was answered from history.
    mutating func confirm(_ result: FeedReplyResponse?, for id: String) {
        guard let result, result.ok, let post = result.post, post.id == id else { return }
        if let i = forYou.firstIndex(where: { $0.id == id }), forYou[i].updatedAt <= post.updatedAt {
            forYou[i] = post
        } else if let i = history.firstIndex(where: { $0.id == id }), history[i].updatedAt <= post.updatedAt {
            history[i] = post
        }
    }

    static let empty = FeedSnapshotResponse(ok: true, rev: 0, open: 0, urgent: 0, projects: [], prefs: nil, forYou: [], history: [])
}

struct StateInfo: Codable {
    var now: Int
    var undo: Int
    var herdr: Bool
    var folders: Int
    var agents: [AgentInfo]
    var inbox: [ItemInfo]
    var pending: [PendingInfo]
    var receipts: [ReceiptInfo]
    var feed: FeedSummaryInfo?

    static let empty = StateInfo(now: 0, undo: 2000, herdr: false, folders: 0, agents: [], inbox: [], pending: [], receipts: [], feed: nil)

    /// Content equality ignoring the server timestamp `now`, so 600 ms polls
    /// with unchanged state don't broadcast `Store.objectWillChange` and
    /// rebuild open SwiftUI menus or animations.
    func sameContent(as other: StateInfo) -> Bool {
        undo == other.undo
            && herdr == other.herdr
            && folders == other.folders
            && agents == other.agents
            && inbox == other.inbox
            && pending == other.pending
            && receipts == other.receipts
            && feed == other.feed
    }
}

struct RouteInfo: Codable {
    var decision: String
    var label: String?
    var why: String?
    var title: String?
    var error: String?
    var options: [OptionInfo]?
    var action: ActionInfo?
}

struct PostedInfo: Codable {
    var ok: Bool?
    var item: Int?
}

/// One candidate Jev weighed for a request: a session (prompt) or a folder (spawn).
struct RankedInfo: Codable, Hashable {
    var bp: Int
    var label: String
    var action: ActionInfo
}

/// `/api/candidates`: Jev's ranking of every candidate, live and dry.
struct CandidatesResponse: Codable {
    var ok: Bool
    var ms: Int?
    var threshold: Int?
    var harness: String?
    var decision: RouteInfo?
    var ranked: [RankedInfo]?
    var error: String?
}

struct RouteResponse: Codable {
    var ok: Bool
    var route: RouteInfo?
    var dispatch: PendingInfo?
    var posted: PostedInfo?
    var error: String?
}

struct PaneResponse: Codable {
    var ok: Bool
    var text: String?
    var error: String?
}

struct FolderInfo: Codable, Identifiable, Hashable {
    var path: String
    var short: String
    var name: String
    var desc: String
    var branch: String
    var ageHours: Int
    var id: String { path }
}

struct FoldersResponse: Codable {
    var ok: Bool
    var folders: [FolderInfo]?
}

struct GateEventInfo: Codable, Identifiable, Hashable {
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
    var id: String { eventId ?? "\(at)-\(pane)-\(command.prefix(24))" }

    enum CodingKeys: String, CodingKey {
        case eventId = "id"
        case at, pane, session, cwd, harness, profile, source, verdict, rawVerdict, command, reason, steer, shadow, away, jevMs
    }
}

struct GateLogCounts: Codable, Equatable {
    var total: Int
    var activeSession: Int
    var approve: Int
    var deferCount: Int
    var rejectHard: Int
    var ask: Int

    enum CodingKeys: String, CodingKey {
        case total, activeSession, approve
        case deferCount = "defer"
        case rejectHard = "reject_hard"
        case ask
    }
}

struct GateStatusInfo: Codable, Equatable {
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

struct GateHookStatus: Codable, Equatable {
    var agy: Bool
    var claude: Bool
    var pi: Bool
    var opencode: Bool
    var codex: String

    static let empty = GateHookStatus(agy: false, claude: false, pi: false, opencode: false, codex: "tui")
    var anyInstalled: Bool { agy || claude || pi || opencode || codex == "hook" }
}

extension String {
    var abbreviatingHome: String {
        let home = NSHomeDirectory()
        return hasPrefix(home) ? "~" + dropFirst(home.count) : self
    }
}

enum AgentStatus {
    static func symbolColorName(_ status: String) -> String {
        switch status {
        case "working": return "blue"
        case "blocked": return "amber"
        case "done": return "green"
        default: return "grey"
        }
    }
}

extension String {
    /// Daemon labels start with "→ " for plain-text surfaces; glass UI shows an icon instead.
    var bare: String { hasPrefix("→ ") ? String(dropFirst(2)) : self }
}
