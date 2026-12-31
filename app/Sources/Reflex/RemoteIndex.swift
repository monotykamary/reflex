import Foundation

// Other Macs' folders and earlier sessions, for the Ask bar's search, /resume
// and "@machine" requests. For each machine with a tunnel up (Machines), over
// ssh, with your own config, keys and agent, and nothing installed there:
//
// - folders: reflex-helper scan runs there, under the same roots as here
//   relative to its home (~/VCS here is ~/VCS there). Written, as
//   "<machine>:<path>", to machines/<machine>.folders, which reflexd merges
//   into its index. Every 15 minutes, and when a machine comes up.
// - sessions: reflex-helper remote lists the session files there; the
//   ones not yet read at that mtime come back as their start and end, read
//   with SessionArchive's own code. Every minute; a session open in a
//   terminal there forks (never two writers), and `claude --bg` sessions stay
//   on their own Mac.
final class RemoteIndex: @unchecked Sendable {
    static let shared = RemoteIndex()

    // Everything below runs on `q`.
    private let q = DispatchQueue(label: "reflex.remote-index", qos: .utility)
    private var timer: DispatchSourceTimer?
    /// Per machine: each session file read, at its mtime ("" for one that
    /// isn't a session worth offering).
    private var read: [String: [String: (mtime: String, session: PastSession?)]] = [:]
    private var sessionsAt: [String: Date] = [:]
    private var foldersAt: [String: Date] = [:]
    private var busy = Set<String>()
    private var known = Set<String>()

    @MainActor func start() {
        let t = DispatchSource.makeTimerSource(queue: q)
        t.schedule(deadline: .now() + 8, repeating: 20)
        t.setEventHandler { [weak self] in self?.tick() }
        t.resume()
        timer = t
    }

    /// A machine's folders and sessions, again now (Settings, a reconnect).
    func refresh() {
        q.async {
            self.sessionsAt = [:]
            self.foldersAt = [:]
            self.tick()
            // A forgotten machine may have no scan left to trigger this:
            // drop its cached folders from routing without rescanning this Mac.
            Task { await Client.local.reindexMachines() }
        }
    }

    /// On-demand session refresh for a single remote machine (e.g. when the
    /// user tags `@anh-1` or opens `/resume` scoped to it), throttled to 10s.
    func refreshSessions(for machine: String) {
        guard !machine.isEmpty else { return }
        q.async {
            guard !self.busy.contains(machine) else { return }
            let now = Date()
            guard now.timeIntervalSince(self.sessionsAt[machine] ?? .distantPast) >= 10 else { return }
            let (machines, env) = Machines.shared.reachable()
            guard let m = machines.first(where: { $0.key == machine }) else { return }
            self.busy.insert(m.key)
            self.sessionsAt[m.key] = now
            let cached = self.read[m.key] ?? [:]
            DispatchQueue.global(qos: .utility).async {
                let s = Self.sessions(m, env: env, cached: cached)
                self.q.async {
                    self.busy.remove(m.key)
                    guard let s else { return }
                    self.read[m.key] = s.read
                    let found = s.found
                    DispatchQueue.main.async { SessionArchive.shared.setRemote(m.key, found) }
                }
            }
        }
    }

    private func tick() {
        _ = Self.waitCoreMachines()
        let (machines, env) = Machines.shared.reachable()
        let keys = Set(machines.map(\.key))
        // One out of reach now (paused, asleep, its tunnel down) keeps its
        // sessions as last read, and is read again as soon as it is back.
        for away in known.subtracting(keys) {
            sessionsAt[away] = nil
            foldersAt[away] = nil
        }
        known = keys
        // One forgotten (no longer in herdr or herdr-core): its sessions go.
        if let saved = Machines.shared.saved(), CoreMachines.listed {
            let all = saved.union(CoreMachines.known.map(\.name))
            for m in read.keys where !all.contains(m) { read[m] = nil }
            DispatchQueue.main.async { SessionArchive.shared.keepRemote(all) }
        }
        let now = Date()
        for m in machines where !busy.contains(m.key) {
            let sessions = now.timeIntervalSince(sessionsAt[m.key] ?? .distantPast) >= 60
            let folders = now.timeIntervalSince(foldersAt[m.key] ?? .distantPast) >= 900
            guard sessions || folders else { continue }
            busy.insert(m.key)
            if sessions { sessionsAt[m.key] = now }
            if folders { foldersAt[m.key] = now }
            let cached = read[m.key] ?? [:]
            DispatchQueue.global(qos: .utility).async {
                let s = sessions ? Self.sessions(m, env: env, cached: cached) : nil
                if folders { Self.folders(m, env: env) }
                self.q.async {
                    self.busy.remove(m.key)
                    guard let s, self.known.contains(m.key) else { return }
                    self.read[m.key] = s.read
                    let found = s.found
                    DispatchQueue.main.async { SessionArchive.shared.setRemote(m.key, found) }
                }
            }
        }
    }

    // MARK: Sessions

    private static func sessions(_ m: Machines.Reach, env: [String: String],
                                 cached: [String: (mtime: String, session: PastSession?)]) -> (read: [String: (mtime: String, session: PastSession?)], found: [PastSession])? {
        let knownLines = cached.map { "\($0.value.mtime)\t\($0.key)" }.joined(separator: "\n")
        guard let out = index(m, action: "remote", input: knownLines + "\n", env: env, timeout: 90) else { return nil }
        var next: [String: (mtime: String, session: PastSession?)] = [:]
        var open = Set<String>()
        var background = Set<String>()
        for line in out.split(separator: "\n", omittingEmptySubsequences: true) {
            let f = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            if f.first == "A", f.count >= 2 {
                // Claude's own word on its sessions there.
                let list = (try? JSONSerialization.jsonObject(with: Data(f[1].utf8)) as? [[String: Any]]) ?? []
                for a in list {
                    guard let sid = a["sessionId"] as? String else { continue }
                    if a["kind"] as? String == "background" { background.insert(sid) } else if a["pid"] != nil { open.insert(sid) }
                }
                continue
            }
            if f.first == "S", f.count >= 8 {
                // agy's, opencode's or amp's: read there, from a database or a thread file.
                guard !f[2].isEmpty else { continue }
                let path = f[4].hasPrefix("file:") ? (URL(string: f[4])?.path ?? "") : f[4]
                guard !path.isEmpty else { continue }
                var s = PastSession(agent: f[1], id: f[2], cwd: Place.on(m.key, path), title: String(f[5].prefix(120)),
                                    last: String(f[6].prefix(300)), modified: Date(timeIntervalSince1970: TimeInterval(f[3]) ?? 0),
                                    state: .past, profile: f[7].isEmpty ? nil : f[7])
                if s.title.isEmpty { s.title = s.last }
                guard !s.title.isEmpty else { continue }
                next["S:" + f[1] + ":" + f[2]] = (f[3], s)
                continue
            }
            guard f.first == "F", f.count >= 6 else { continue }
            let (agent, mtime, path) = (f[1], f[2], f[3])
            if f[4].isEmpty, let c = cached[path], c.mtime == mtime {
                next[path] = c
                continue
            }
            let head = Data(base64Encoded: f[4]) ?? Data()
            let tail = Data(base64Encoded: f[5]) ?? Data()
            let modified = Date(timeIntervalSince1970: TimeInterval(mtime) ?? 0)
            var s = SessionArchive.read(agent: agent, url: URL(fileURLWithPath: path), head: head, tail: tail, modified: modified)
            if let cwd = s?.cwd { s?.cwd = Place.on(m.key, cwd) }
            next[path] = (mtime, s)
        }
        let found = next.values.compactMap(\.session).filter { !background.contains($0.id) }.map { s -> PastSession in
            var s = s
            s.state = open.contains(s.id) ? .elsewhere : .past
            return s
        }
        return (next, found)
    }

    // MARK: Folders

    private static func folders(_ m: Machines.Reach, env: [String: String]) {
        // This Mac's roots, as the same places under that Mac's home.
        let home = NSHomeDirectory()
        let roots = (env["REFLEX_ROOTS"] ?? home + "/VCS").split(separator: ":").compactMap { r -> String? in
            let r = String(r)
            guard r == home || r.hasPrefix(home + "/") else { return nil }
            return #""$HOME""# + sshArgument(String(r.dropFirst(home.count)))
        }
        let list = roots.isEmpty ? #""$HOME/VCS""# : roots.joined(separator: ":")
        guard let out = index(m, action: "scan", roots: list, env: env, timeout: 240) else { return }
        // How often sessions started in each of its folders, from here.
        let usage = (try? String(contentsOf: Settings.supportDir.appendingPathComponent("usage.tsv"), encoding: .utf8)) ?? ""
        var uses: [String: Int] = [:]
        for l in usage.split(separator: "\n") where Place.machine(String(l)) == m.key { uses[String(l), default: 0] += 1 }
        let lines = out.split(separator: "\n").compactMap { l -> String? in
            var f = l.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard f.count >= 7, f[0].hasPrefix("/") else { return nil }
            f[0] = Place.on(m.key, f[0])
            if let n = uses[f[0]] { f[4] = String(n) }
            return f.joined(separator: "\t")
        }
        let file = Machines.dir.appendingPathComponent("\(m.key).folders")
        let text = lines.joined(separator: "\n") + "\n"
        guard (try? String(contentsOf: file, encoding: .utf8)) != text else { return }
        try? text.write(to: file, atomically: true, encoding: .utf8)
        Task { await Client.local.reindexMachines() }
    }

    /// herdr-core's machines, read again for this round.
    private static func waitCoreMachines() -> [CoreMachines.Machine] {
        let done = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var got: [CoreMachines.Machine] = []
        Task.detached { got = await CoreMachines.list(); done.signal() }
        _ = done.wait(timeout: .now() + 5)
        return got
    }

    // MARK: ssh

    // Provisioned peers already have a helper. On a bare Mac or Linux box,
    // stream a temporary executable and remove it when this request ends.
    private static func index(_ m: Machines.Reach, action: String, roots: String? = nil,
                              input: String = "", env: [String: String], timeout: TimeInterval) -> String? {
        let probe = #"""
        for f in "$HOME/.local/bin/reflex-helper" "$HOME/.local/lib/reflex/scripts/reflex-helper" /Applications/Reflex.app/Contents/Resources/scripts/reflex-helper; do
          if [ -x "$f" ] && [ "$("$f" index-version 2>/dev/null)" = 1 ]; then printf 'helper:%s' "$f"; exit 0; fi
        done
        printf '%s-%s' "$(uname -s)" "$(uname -m)"
        """#
        guard let platform = run(m, probe, input: "", env: env, timeout: 20) else { return nil }
        let prefix = roots.map { "export REFLEX_ROOTS=" + $0 + "; " } ?? ""
        if platform.hasPrefix("helper:") {
            let file = sshArgument(String(platform.dropFirst(7)))
            return run(m, prefix + "exec " + file + " " + action, input: input, env: env, timeout: timeout)
        }
        let file: String, decode: String
        switch platform {
        case "Darwin-arm64": file = "reflex-helper.gz"; decode = "base64 -D"
        case "Linux-x86_64": file = "reflex-helper-linux-amd64.gz"; decode = "base64 -d"
        case "Linux-aarch64", "Linux-arm64": file = "reflex-helper-linux-arm64.gz"; decode = "base64 -d"
        default: return nil
        }
        guard let url = Bundle.main.resourceURL?.appendingPathComponent("scripts/" + file),
              let bytes = try? Data(contentsOf: url) else { return nil }
        let encoded = bytes.base64EncodedString(options: [.lineLength76Characters, .endLineWithLineFeed])
        let script = #"""
        set -eu
        umask 077
        f=$(mktemp "${TMPDIR:-/tmp}/reflex-index.XXXXXXXX")
        trap 'rm -f "$f"' EXIT
        \#(decode) <<'END_BINARY' | gzip -dc > "$f"
        \#(encoded)
        END_BINARY
        chmod 700 "$f"
        \#(prefix)\#(decode) <<'END_INPUT' | "$f" \#(action)
        \#(Data(input.utf8).base64EncodedString())
        END_INPUT
        """#
        return run(m, "sh -s", input: script + "\n", env: env, timeout: timeout)
    }

    /// `command` on the machine: through herdr-core for one it added, else
    /// over your ssh.
    private static func run(_ m: Machines.Reach, _ command: String, input: String, env: [String: String], timeout: TimeInterval) -> String? {
        guard m.core else { return ssh(m.target, command, input: input, env: env, timeout: timeout) }
        let out = CoreMachines.exec(m.key, command, input: input, timeout: timeout)
        if out == nil { NSLog("Reflex: machine %@: remote index through herdr-core failed", m.key) }
        return out
    }

    /// Wrap a POSIX command in `sh -c` so non-POSIX remote login shells (fish, csh) parse it.
    static func sshCommand(_ command: String) -> String {
        "sh -c " + sshArgument(command)
    }

    static func sshArgument(_ command: String) -> String {
        var out = ""
        for ch in command {
            switch ch {
            case "'": out += #"'"'"'"#
            case "\\": out += #"'"\\"'"#
            default: out.append(ch)
            }
        }
        return "'\(out)'"
    }

    /// stdout of `command` run on `target` with `input` on its stdin, if it
    /// succeeded within `timeout` seconds.
    private static func ssh(_ target: String, _ command: String, input: String, env: [String: String], timeout: TimeInterval) -> String? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
        p.arguments = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "Compression=yes",
                       "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2", target, sshCommand(command)]
        p.environment = env
        let stdin = Pipe(), out = Pipe()
        p.standardInput = stdin
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let killer = DispatchWorkItem { if p.isRunning { p.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: killer)
        DispatchQueue.global().async {
            try? stdin.fileHandleForWriting.write(contentsOf: Data(input.utf8))
            try? stdin.fileHandleForWriting.close()
        }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        killer.cancel()
        guard p.terminationStatus == 0 else {
            NSLog("Reflex: machine %@: remote index failed (%d)", target, p.terminationStatus)
            return nil
        }
        return String(data: data, encoding: .utf8)
    }
}
