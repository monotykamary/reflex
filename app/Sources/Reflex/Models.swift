import Foundation

// Presentation helpers for Contracts.generated.swift.

extension DesktopInfo: Identifiable {}

extension AgentInfo: Identifiable {
    var id: String { pane }
    var spec: String { Profiles.spec(kind, profile) }

    var machine: String { Machines.machine(of: pane) }
    var remote: Bool { !machine.isEmpty }
    var label: String { "\(spec) · \(folder)" + (remote ? " on \(machine)" : "") }
    var place: String {
        guard !machine.isEmpty else { return cwd.abbreviatingHome }
        return "\(machine): \(Place.tilde(cwd))"
    }
    var folder: String { (cwd as NSString).lastPathComponent }
}

/// An agent herdr-core lost, not one you ended: a restart, a lost holder
/// or a signal took it (`/api/stopped`; daemon/native/src/terminal.rs). Shown until you
/// resume or dismiss it.
extension StoppedInfo: Identifiable {
    var id: String { pane }

    var machine: String { Machines.machine(of: pane) }
    var folder: String { (cwd as NSString).lastPathComponent }
    var place: String { Place.on(machine, cwd) }
    var title_: String { title.isEmpty ? "\(kind) · \(folder)" : title }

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
/// plain absolute path. reflexd reads it the same way (daemon/native/src/routing.rs):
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

extension OptionInfo: Identifiable {
    var id: String { key }
}

extension ItemInfo: Identifiable {}

extension PendingInfo: Identifiable {}

extension ReceiptInfo: Identifiable {}

extension FeedMediaInfo: Identifiable {
    var id: String { "\(machine):\(path)" }
}

extension FeedOptionInfo: Identifiable {
    var id: String { key }
}

extension FeedReplyInfo: Identifiable {}

extension FeedPostInfo: Identifiable {
    var selectedOption: FeedOptionInfo? {
        guard status == "resolved",
              let key = replies.last(where: { $0.author == "user" && $0.choiceKey != nil })?.choiceKey else { return nil }
        return options.first { $0.key == key }
    }

    var visualMedia: [FeedMediaInfo] { media.filter { $0.kind == "image" || $0.kind == "video" || $0.kind == "audio" } }
    var fileAttachments: [FeedMediaInfo] { media.filter { $0.kind == "file" } }
}

extension FeedSnapshotResponse {
    mutating func retainLoaded(from previous: Self) {
        guard let overflow else { return }
        let loaded = Dictionary(previous.posts.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
        posts += overflow.compactMap { loaded[$0] }
    }

    // Only snapshots own feed membership. Update the existing card while
    // waiting for the next snapshot, even when it was answered from history.
    mutating func confirm(_ result: FeedReplyResponse?, for id: String) {
        guard let result, result.ok, let post = result.post, post.id == id else { return }
        if let i = posts.firstIndex(where: { $0.id == id }), posts[i].updatedAt <= post.updatedAt {
            posts[i] = post
        }
    }

    static let empty = FeedSnapshotResponse(ok: true, rev: 0, open: 0, urgent: 0, projects: [], prefs: nil, posts: [])
}

extension StateInfo {
    static let empty = StateInfo(now: 0, undo: 2000, herdr: false, folders: 0, agents: [], inbox: [], pending: [], receipts: [], feed: nil)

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

extension FolderInfo: Identifiable {
    var id: String { path }
}

extension GateEventInfo: Identifiable {
    var id: String { eventId ?? "\(at)-\(pane)-\(command.prefix(24))" }
}

extension GateHookStatus {
    static let empty = GateHookStatus(agy: false, claude: false, pi: false, opencode: false, codex: "tui")
    var anyInstalled: Bool { agy || claude || pi || opencode || amp == true || codex == "hook" }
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
