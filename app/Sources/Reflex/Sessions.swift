import AppKit
import SwiftUI

// Sessions across Reflex: which were switched to most recently (for ⌘Tab-like
// ordering), and closing one — always on purpose, never by a stray click.

/// Panes most recently switched to, first. Touched when a terminal opens or
/// takes focus, and when a request is sent to a session.
@MainActor
final class Recents: ObservableObject {
    static let shared = Recents()
    @Published private(set) var order: [String]
    private let key = "recentPanes"

    private init() {
        order = UserDefaults.standard.stringArray(forKey: key) ?? []
    }

    func touch(_ pane: String) {
        guard order.first != pane else { return }
        order.removeAll { $0 == pane }
        order.insert(pane, at: 0)
        if order.count > 60 { order.removeLast(order.count - 60) }
        UserDefaults.standard.set(order, forKey: key)
    }

    /// Lower is more recent; never-switched sessions come after all others.
    func rank(_ pane: String) -> Int { order.firstIndex(of: pane) ?? Int.max }

    /// Most recently switched first; the rest waiting, working, done, idle.
    func sorted(_ agents: [AgentInfo]) -> [AgentInfo] {
        let status = ["blocked": 0, "working": 1, "done": 2]
        return agents.sorted {
            let a = rank($0.pane), b = rank($1.pane)
            if a != b { return a < b }
            return (status[$0.status] ?? 3) < (status[$1.status] ?? 3)
        }
    }
}

enum Sessions {
    /// Bring an earlier session back; open its terminal once it has started
    /// when `open` is set. Returns the dispatch, or throws.
    @MainActor @discardableResult
    static func resume(_ p: PastSession, mode: String? = nil, text: String = "", open: Bool, startingId: UUID? = nil) async throws -> PendingInfo? {
        var how = mode ?? p.mode
        let verb = how == "fork" ? "forking…" : (how == "attach" ? "attaching…" : "resuming…")
        // One from a machine that is paused or stopped: up first. Coming back
        // may start it again by itself (what that machine ran is brought
        // back): then it is that terminal, never a second writer.
        if !p.machine.isEmpty, Sandbox.of(p.machine) != nil {
            if let sid = startingId, BoatLifetime.shared.needsWake(p.machine) {
                Store.shared.updateStarting(sid, stage: "resuming \(p.machine)…")
            }
            try await BoatLifetime.shared.wake(p.machine, waitForSessions: true)
            await Store.shared.refresh()
            if how != "fork", let a = Store.shared.state.agents.first(where: {
                $0.machine == p.machine && $0.kind == p.agent && ($0.profile ?? "") == (p.profile ?? "") && Store.sameSession($0.session, p.id)
            }) {
                if let sid = startingId { Store.shared.endStarting(sid) }
                if open { AppDelegate.current?.showPane(a.pane) }
                guard !text.isEmpty else { return nil }
                return try await Client.local.send(pane: a.pane, text: text, label: "\(p.agent) · \(p.title.prefix(40))")
            }
        }
        // A stopped `claude --bg` session won't take --resume (Claude prints
        // "Resume this session with…" and exits): restart it, then attach.
        if p.agent == "claude", p.state == .background, how == "resume" {
            await respawn(p.id)
            how = "attach"
        }
        if let sid = startingId {
            Store.shared.updateStarting(sid, stage: verb, refreshExistingPanes: true)
        }
        let d = try await Client.local.resume(p, mode: how, text: text)
        if let sid = startingId {
            Store.shared.updateStarting(sid, dispatchId: d.id)
        }
        watchStart(d.id, cwd: p.cwd, open: open, startingId: startingId, session: how == "fork" ? "" : p.id)
        return d
    }

    /// Bring back an agent the core lost: its session (or, its id never known,
    /// the folder's latest) in a new terminal on its own Mac, opened once it
    /// is up; the lost one is forgotten (a kept shell closed, a finished
    /// record removed).
    @MainActor static func resume(_ s: StoppedInfo) async throws {
        Store.shared.leave(s.pane)
        let waking = !s.machine.isEmpty && BoatLifetime.shared.needsWake(s.machine)
        let startId = Store.shared.beginStarting(
            kind: s.kind,
            profile: s.profile,
            cwd: s.place,
            title: s.title_,
            stage: waking ? "resuming \(s.machine)…" : "resuming…"
        )
        // In the profile it ran in: a resume comes back where it was saved.
        do {
            if !s.machine.isEmpty, Sandbox.of(s.machine) != nil {
                if BoatLifetime.shared.needsWake(s.machine) {
                    Store.shared.updateStarting(startId, stage: "resuming \(s.machine)…")
                }
                try await BoatLifetime.shared.wake(s.machine, waitForSessions: true)
                await Store.shared.refresh()
                if let live = Store.shared.state.agents.first(where: {
                    $0.machine == s.machine && $0.kind == s.kind && ($0.profile ?? "") == (s.profile ?? "") && Store.sameSession($0.session, s.session)
                }) {
                    Store.shared.endStarting(startId)
                    if live.pane == s.pane { Store.shared.unleave(s.pane) }
                    else { await Client.local.close(s.pane) }
                    AppDelegate.current?.showPane(live.pane)
                    return
                }
                Store.shared.updateStarting(startId, stage: "resuming…", refreshExistingPanes: true)
            }
            let d = try await Client.local.resume(cwd: s.place, kind: s.kind, profile: s.profile, session: s.session,
                                                  mode: s.session.isEmpty ? "continue" : "resume",
                                                  label: "\(s.kind) · \(s.title_.prefix(40))")
            Store.shared.updateStarting(startId, dispatchId: d.id)
            // Recovery may reuse this exact pane. Only retire a different
            // stopped terminal after dispatch has actually succeeded.
            watchStart(d.id, cwd: s.place, open: true, startingId: startId, replacing: s.pane, session: s.session)
        } catch {
            Store.shared.endStarting(startId)
            Store.shared.unleave(s.pane)
            throw error
        }
    }

    /// Forget an agent the core lost; its conversation stays (search, /resume).
    @MainActor static func dismiss(_ s: StoppedInfo) {
        Store.shared.leave(s.pane)
        Task {
            await Client.local.close(s.pane)
            await Store.shared.refreshStopped()
        }
    }

    /// `claude respawn <id>`: restart a stopped background session.
    @MainActor static func respawn(_ id: String) async { await claude(["respawn", id]) }

    /// Delete a Claude background session (`claude rm`; its worktree too
    /// when that is safe). A running one is stopped first — rm only takes
    /// sessions that have exited. Gone from the list at once.
    @MainActor static func removeBackground(_ p: PastSession) {
        SessionArchive.shared.forget(p.id)
        Task {
            if p.state == .running { await claude(["stop", p.id]) }
            await claude(["rm", p.id])
            SessionArchive.shared.refresh()
        }
    }

    @MainActor private static func claude(_ args: [String]) async {
        let env = Daemon.shared.childEnvironment()
        await Blocking.run {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
            p.arguments = ["claude"] + args
            p.environment = env
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            p.standardInput = FileHandle.nullDevice
            guard (try? p.run()) != nil else { return }
            p.waitUntilExit()
        }
    }

    /// Native reflexd returns the pane directly. Older receipts named it
    /// at the end of a sentence, e.g. "resumed … in w7:p1".
    static func launchedPane(_ receipt: ReceiptInfo) -> String? {
        guard receipt.ok else { return nil }
        let detail = receipt.detail
        let start = detail.range(of: " in ", options: .backwards)?.upperBound ?? detail.startIndex
        let pane = detail[start...].trimmingCharacters(in: .whitespacesAndNewlines)
        guard !pane.isEmpty, !pane.contains(where: \.isWhitespace) else { return nil }
        return pane
    }

    /// A session being started (or brought back) for you. Its terminal opens
    /// as soon as its pane exists when you asked to watch (⌘⏎) — or, either
    /// way, the moment it stops to ask you something before it can take your
    /// request (Claude's "Do you trust this folder?"): your request waits on
    /// that answer. Watches as long as reflexd waits (about ten minutes).
    @MainActor static func watchStart(_ id: Int, cwd: String, open: Bool, startingId: UUID? = nil, replacing: String? = nil, session: String = "") {
        let before = Set(Store.shared.state.agents.map(\.pane))
        // A folder on another Mac starts there: its agent is that Mac's.
        let want = place(Place.machine(cwd), Place.path(cwd))
        Task {
            var retired = false
            defer {
                if let sid = startingId { Store.shared.endStarting(sid) }
                if let replacing, !retired { Store.shared.unleave(replacing) }
            }
            var shown = false
            for _ in 0..<1300 {
                try? await Task.sleep(for: .milliseconds(500))
                await Store.shared.refresh()
                let s = Store.shared.state
                if let a = s.agents.first(where: {
                    !before.contains($0.pane) && place($0.machine, $0.cwd) == want &&
                    (session.isEmpty || Store.sameSession($0.session, session))
                }) {
                    if let sid = startingId { Store.shared.endStarting(sid) }
                    if !shown, open || a.status == "blocked" {
                        AppDelegate.current?.showPane(a.pane)
                        shown = true
                    }
                }
                guard let r = s.receipts.first(where: { $0.id == id }) else { continue }
                // Started: if it was never seen as a new pane (another folder
                // spelling), the receipt still names it.
                if let pane = launchedPane(r) {
                    if let replacing, pane != replacing, !pane.isEmpty {
                        retired = await Client.local.close(replacing)
                    }
                    if !shown, open { AppDelegate.current?.showPane(pane) }
                }
                return
            }
        }
    }

    /// Whether `agent` is running in `cwd` (normalizing local symlinks and machine prefix).
    static func matchesPlace(_ agent: AgentInfo, cwd: String) -> Bool {
        place(agent.machine, agent.cwd) == place(Place.machine(cwd), Place.path(cwd))
    }

    /// One spelling per folder: symlinks resolved (/tmp is /private/tmp), no trailing slash.
    /// Where an agent runs: this Mac's paths resolved (symlinks, /tmp), another
    /// Mac's as it reports them.
    private static func place(_ machine: String, _ path: String) -> String {
        machine.isEmpty ? resolved(path) : Place.on(machine, path)
    }

    private static func resolved(_ path: String) -> String {
        var p = (path as NSString).resolvingSymlinksInPath
        if p.hasPrefix("/tmp/") || p == "/tmp" { p = "/private" + p }
        while p.count > 1 && p.hasSuffix("/") { p.removeLast() }
        return p
    }

    /// End a session: removed optimistically from lists and its window closed
    /// at once while herdr closes the pane and agent in the background.
    @MainActor static func close(_ pane: String) {
        Store.shared.close(pane)
    }
}

/// × that closes a session in two steps: the first click arms it (a red
/// "Close" for three seconds), the second closes. A busy agent is never one
/// slip away from being killed.
struct CloseSessionButton: View {
    var pane: String
    var size: CGFloat = 22
    var tint: Color = Ink.text
    /// The confirmed word and what it does (default: end a live session).
    var word = "Close"
    var help = "Close session…"
    var confirm: (() -> Void)?
    @State private var armed = false
    @State private var disarm: Task<Void, Never>?

    var body: some View {
        Button {
            if armed {
                disarm?.cancel()
                armed = false
                if let confirm { confirm() } else { Sessions.close(pane) }
            } else {
                withAnimation(Motion.micro) { armed = true }
                disarm?.cancel()
                disarm = Task {
                    try? await Task.sleep(for: .seconds(3))
                    guard !Task.isCancelled else { return }
                    withAnimation(Motion.exit) { armed = false }
                }
            }
        } label: {
            Group {
                if armed {
                    Text(word)
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 7)
                        .frame(height: size - 4)
                        .background(Color.red.opacity(0.85), in: Capsule())
                        .transition(.opacity.combined(with: .scale(scale: 0.9)))
                } else {
                    Image(systemName: "xmark")
                        .font(.system(size: size * 0.45, weight: .semibold))
                        .foregroundStyle(tint)
                        .frame(width: size, height: size)
                        .transition(.opacity)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(Pressable())
        .help(armed ? "Click again to \(word.lowercased()) it" : help)
    }
}
