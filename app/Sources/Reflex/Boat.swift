import AppKit
import Combine
import Foundation

/// A service Reflex makes machines on, in canonical priority order:
/// 1) Google Cloud (`gcp`), 2) boat.dev (`boat`), 3) instabox (`instabox`).
/// The Rust CLI tells a machine's provider by its id (`gcp_...`, `bx_...`, `m_...`).
enum Sandbox: String, CaseIterable, Identifiable {
    case gcp, boat, instabox
    var id: String { rawValue }
    /// "@gcp", "@boat", "@instabox", and the move menu's section.
    var key: String { rawValue }
    var title: String {
        switch self {
        case .gcp: return "Google Cloud"
        case .boat: return "boat.dev"
        case .instabox: return "instabox"
        }
    }
    /// What one machine of it is called: "a new Google Cloud VM".
    var noun: String {
        switch self {
        case .gcp: return "Google Cloud VM"
        case .boat: return "boat machine"
        case .instabox: return "instabox box"
        }
    }
    var nouns: String {
        switch self {
        case .gcp: return "Google Cloud VMs"
        case .boat: return "boat machines"
        case .instabox: return "instabox boxes"
        }
    }
    var symbol: String {
        switch self {
        case .gcp: return "cloud"
        case .boat: return "sailboat"
        case .instabox: return "cube"
        }
    }
    /// The CLI binary on PATH that backs this provider.
    var cliBinary: String {
        switch self {
        case .gcp: return "gcloud"
        case .boat: return "boat"
        case .instabox: return "instabox"
        }
    }

    @MainActor var size: String {
        switch self {
        case .gcp: return Settings.shared.gcpMachineType
        case .boat: return Settings.shared.boatType
        case .instabox: return Settings.shared.instaboxSize
        }
    }
    /// The size Settings asks for ([] for the service's default).
    @MainActor var sizeArgs: [String] { size.isEmpty ? [] : ["--type", size] }

    private nonisolated(unsafe) static var found: [Sandbox: (at: Date, yes: Bool)] = [:]
    /// Its CLI is on the login PATH (looked for at most every 30 s).
    @MainActor var installed: Bool {
        if let f = Self.found[self], Date().timeIntervalSince(f.at) < 30 { return f.yes }
        let path = Daemon.shared.childEnvironment()["PATH"] ?? ""
        let yes = path.split(separator: ":").contains { FileManager.default.isExecutableFile(atPath: "\($0)/\(cliBinary)") }
        Self.found[self] = (Date(), yes)
        return yes
    }
    @MainActor static var available: [Sandbox] { allCases.filter(\.installed) }
    @MainActor static func resetCache() { Self.found.removeAll() }

    /// The service a machine Reflex made, one shared with this Mac, or any
    /// managed sandbox added to herdr-core is on: its record's id (`gcp_...`, `bx_...`, `m_...`),
    /// else how herdr-core reaches it.
    @MainActor static func of(_ machine: String) -> Sandbox? {
        let record = Settings.supportDir.appendingPathComponent("boat/machines/\(machine)")
        if let id = (try? String(contentsOf: record, encoding: .utf8))?.split(separator: "\n").first {
            if id.hasPrefix("gcp_") { return .gcp }
            if id.hasPrefix("m_") { return .instabox }
            return .boat
        }
        let target = CoreMachines.known.first { $0.name == machine }?.target ?? ""
        if target.range(of: #"(?:^|\s)\S*gcloud\s+compute\s+ssh\s+[a-z][a-z0-9-]+"#, options: .regularExpression) != nil { return .gcp }
        if target.contains("boat ssh bx_") { return .boat }
        if target.range(of: #"(?:^|\s)\S*instabox\s+ssh\s+[A-Za-z0-9._-]+"#, options: .regularExpression) != nil { return .instabox }
        return nil
    }

    @MainActor var template: BoatTemplate {
        switch self {
        case .gcp: return .gcp
        case .boat: return .shared
        case .instabox: return .instabox
        }
    }
}

/// Other machines for a session: boat.dev sandboxes Reflex makes, or any
/// machine herdr-core has added. The steps are the Rust CLI's, the
/// `reflex` command the reflex skill uses too: make a machine, copy the
/// project, the logins and the session there. HerdrMove closes the agent here
/// and resumes it there.
@MainActor
enum Boat {
    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// "@boat", and the move menu's new boat machine.
    static let key = "boat"

    static var helper: String { Daemon.helper.path }
    static var skill: URL { Daemon.resources.appendingPathComponent("integrations/skills/reflex") }

    /// What the button says to an agent when there's no template yet.
    static func buildPrompt(_ p: Sandbox) -> String {
        "Use the reflex skill to build my \(p.rawValue) template\(flag(p)), then move this session to \(p.rawValue), with everything this work needs."
    }
    static func rebuildPrompt(_ p: Sandbox, _ changed: [String]) -> String {
        "Use the reflex skill to rebuild my \(p.rawValue) template\(flag(p)) (changed here: \(changed.joined(separator: ", "))), then move this session to \(p.rawValue), with everything this work needs."
    }
    /// (gcp is the skill's default; boat and instabox are named.)
    private static func flag(_ p: Sandbox) -> String { p == .gcp ? "" : " (--provider \(p.rawValue) on reflex setup template and reflex machine new)" }
    /// The window's button: only the agent knows what its work needs (other
    /// repositories, worktrees, files from Downloads), so it says, and Reflex
    /// copies them from wherever the agent is. The button was the OK.
    static func movePrompt(_ machine: String, made: Bool) -> String {
        let what = machine == here ? "this Mac, where Reflex runs" : made ? "a new \((Sandbox.of(machine) ?? .gcp).noun) made from my template" : "my machine \(machine)"
        return "Move this session to \(machine == here ? "here" : machine) (\(what)) with the reflex skill: work out everything this work needs besides this project, then reflex move --to \(machine == here ? "here" : machine) PATH..."
    }

    /// This Mac, as a place to move to (reflex's ".").
    nonisolated static let here = "."
    /// A machine as reflex names it: "." for this Mac ("" in AgentInfo).
    static func name(_ machine: String) -> String { machine.isEmpty ? here : machine }

    /// The boat CLI is on the login PATH.
    static var hasBoat: Bool { Sandbox.boat.installed }
    /// Some service's CLI is: Reflex can make a machine.
    static var hasSandbox: Bool { !Sandbox.available.isEmpty }

    /// hc's environment (this core's session, the login PATH), and where
    /// Reflex keeps its machines.
    fileprivate static func environment() -> [String: String] {
        var env = HerdrCore.environment()
        env["REFLEX_DATA"] = Settings.supportDir.path
        if let path = Daemon.shared.childEnvironment()["PATH"] { env["PATH"] = path }
        let s = Settings.shared
        if !s.gcpProject.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            env["REFLEX_GCP_PROJECT"] = s.gcpProject.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if !s.gcpZone.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            env["REFLEX_GCP_ZONE"] = s.gcpZone.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if !s.gcpMachineType.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            env["REFLEX_GCP_MACHINE_TYPE"] = s.gcpMachineType.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return env
    }

    /// `reflex <args>`: what it printed, or its last complaint.
    static func reflex(_ args: [String], timeout: TimeInterval = 600) async throws -> String {
        let env = environment(), exe = helper
        let r = await Blocking.run { MachineSetup.run(env, exe, ["cli"] + args, timeout: timeout) }
        guard r.status == 0 else {
            let why = r.err.split(separator: "\n").last { !$0.isEmpty }.map(String.init) ?? "reflex \(args.first ?? "") failed (\(r.status))"
            throw Failure(message: why.replacingOccurrences(of: "reflex: ", with: ""))
        }
        return r.out.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The sandboxes Reflex made (and may delete).
    static func made(_ machine: String) -> Bool { CoreMachines.madeByReflex(machine) }

    /// The size Settings asks for a machine resumed ([] keeps its own; an
    /// instabox box keeps its own size).
    static func resumeArgs(_ machine: String) -> [String] { Sandbox.of(machine) == .boat ? Sandbox.boat.sizeArgs : [] }

    static func newMachine(template: Bool, on p: Sandbox = .gcp) async throws -> String {
        try await reflex(["machine", "new", "--provider", p.rawValue] + (template ? ["--template"] : []) + p.sizeArgs, timeout: 300)
    }

    /// The project around `dir` (on `from`), at the same ~ path there: that path.
    static func sync(_ machine: String, _ dir: String, from: String = here) async throws -> String {
        try await reflex(["sync", machine, dir, "--from", from], timeout: 3600)
    }

    /// What an agent said its work needs, from where it is.
    static func bring(_ machine: String, _ paths: [String], from: String) async throws {
        guard !paths.isEmpty else { return }
        _ = try await reflex(["bring", machine] + paths + ["--from", from], timeout: 3600)
    }

    static func copy(_ machine: String, _ paths: [String], from: String) async throws -> String {
        try await reflex(["copy", machine] + paths + ["--from", from], timeout: 3600)
    }

    /// A shell line on `from`: its output (stdout and stderr) and exit code.
    static func runAt(_ command: String, from: String, dir: String, timeout: Int) async -> (code: Int32, output: String) {
        let env = environment(), exe = helper
        let args = ["cli", "run-at", "--from", from, "--cwd", dir, "--timeout", String(timeout), "--", command]
        let r = await Blocking.run { MachineSetup.run(env, exe, args, timeout: TimeInterval(timeout + 30)) }
        return (r.status, r.out + r.err)
    }

    static func list(_ path: String, from: String) async throws -> String {
        try await reflex(["list", path, "--from", from], timeout: 60)
    }

    /// The answer to a request asked on `machine` (reflex files).
    /// Whether the session that asked still waits for the answer.
    static func asking(_ machine: String, _ id: String) async -> Bool {
        (try? await reflex(["bus", "alive", machine, id], timeout: 20)) != nil
    }

    static func reply(_ machine: String, _ id: String, ok: Bool, message: String, output: String = "") async {
        await reply(machine, id, ["ok": ok ? 1 : 0, "message": message, "output": output])
    }

    static func reply(_ machine: String, _ id: String, _ body: [String: Any]) async {
        guard let data = try? JSONSerialization.data(withJSONObject: body), let json = String(data: data, encoding: .utf8) else { return }
        _ = try? await reflex(["bus", "reply", machine, id, json], timeout: 60)
    }

    static func creds(_ machine: String) async throws { _ = try await reflex(["creds", machine]) }

    /// The session file there, its cwd fields mapped: the folder and the
    /// session to resume there. Again later: only what it wrote since (a
    /// long session is copied while the agent is still here; after its
    /// close, the last lines).
    static func session(_ machine: String, kind: String, session: String, cwd: String, profile: String? = nil, from: String = here) async throws -> (cwd: String, session: String) {
        let p = profile.map { $0.isEmpty ? [] : ["--profile", $0] } ?? []
        let out = try await reflex(["session", machine, kind, session, cwd, "--from", from] + p, timeout: 3600)
        let parts = out.split(separator: "\t", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { throw Failure(message: "reflex session said \(out)") }
        return (parts[0], parts[1])
    }

    /// The machine and its sandbox, gone.
    static func remove(_ machine: String) async throws {
        _ = try await reflex(["machine", "rm", machine], timeout: 60)
        _ = await CoreMachines.list(fresh: 0)
    }

    // MARK: The skill and the command

    private static let harnesses = [".claude", ".codex", ".pi/agent", ".gemini/config"]

    /// Where the skill goes for each harness this Mac has.
    static var skillTargets: [URL] {
        let home = URL(fileURLWithPath: NSHomeDirectory())
        return harnesses.map { home.appendingPathComponent($0) }
            .filter { FileManager.default.fileExists(atPath: $0.path) }
            .map { $0.appendingPathComponent("skills/reflex") }
    }

    // Install guides first so an updated entrypoint never points at missing files.
    private static var skillFiles: [String]? {
        let directory = skill.appendingPathComponent("references")
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path) else { return nil }
        let guides = names.filter { $0.hasSuffix(".md") }.map { "references/" + $0 }
        return guides.isEmpty ? nil : guides + ["SKILL.md"]
    }

    /// Every harness here has this version, including guide-only updates.
    static var skillInstalled: Bool {
        let targets = skillTargets
        guard let files = skillFiles, !targets.isEmpty else { return false }
        return files.allSatisfy { file in
            guard let want = try? Data(contentsOf: skill.appendingPathComponent(file)) else { return false }
            return targets.allSatisfy { (try? Data(contentsOf: $0.appendingPathComponent(file))) == want }
        }
    }

    /// At launch: the skill in each harness here, and the link (`reflex` on
    /// PATH always: other machines' sessions reach it).
    static func updateInstalled() {
        // A separate Reflex (REFLEX_PROFILE, a test copy) leaves the machine's
        // `reflex`, its skill and the login holder to the installed one.
        guard Settings.profile == nil else { return }
        linkCommand()
        installKeys()
        // Every harness here (claude, codex, pi) has this version: a session
        // here may move, or be asked to.
        guard !skillTargets.isEmpty, !skillInstalled else { return }
        install()
    }

    /// The skill in each harness, and `reflex` on PATH (~/.local/bin).
    @discardableResult
    static func install() -> Bool {
        let fm = FileManager.default
        guard let files = skillFiles else { return false }
        var ok = true
        for target in skillTargets {
            do {
                try fm.createDirectory(at: target.appendingPathComponent("references"), withIntermediateDirectories: true)
                for file in files {
                    let data = try Data(contentsOf: skill.appendingPathComponent(file))
                    try data.write(to: target.appendingPathComponent(file), options: .atomic)
                }
            } catch { ok = false }
        }
        return linkCommand() && ok
    }

    /// reflex-keys, the login holder (keys/): this version's on PATH, and its
    /// service (`reflex-keys watch`, a LaunchAgent) running. Once per launch, off
    /// the main thread; a build without it (none bundled) is left alone.
    static func installKeys() {
        guard FileManager.default.isExecutableFile(atPath: Daemon.resources.appendingPathComponent("reflex-keys").path) else { return }
        let exe = helper
        Task.detached(priority: .utility) {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: exe)
            p.arguments = ["cli", "keys", "install"]
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            p.standardInput = FileHandle.nullDevice
            guard (try? p.run()) != nil else { return }
            p.waitUntilExit()
        }
    }

    /// ~/.local/bin/reflex, this version's.
    @discardableResult
    static func linkCommand() -> Bool {
        let fm = FileManager.default
        let bin = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".local/bin")
        try? fm.createDirectory(at: bin, withIntermediateDirectories: true)
        let link = bin.appendingPathComponent("reflex")
        guard (try? fm.destinationOfSymbolicLink(atPath: link.path)) != helper else { return true }
        try? fm.removeItem(at: link)
        return (try? fm.createSymbolicLink(atPath: link.path, withDestinationPath: helper)) != nil
    }
}

/// The user's boat template: a saved snapshot in their own boat account, built
/// by an agent with the reflex skill, and the files here it was built from
/// (stale once one of them changes).
@MainActor
final class BoatTemplate: ObservableObject {
    static let gcp = BoatTemplate(.gcp)
    static let shared = BoatTemplate(.boat)
    static let instabox = BoatTemplate(.instabox)
    /// The service its snapshot is in (each has its own template).
    let provider: Sandbox
    private init(_ p: Sandbox) { provider = p }

    enum State: Equatable {
        case unknown
        case none
        case current(built: String)
        case stale(built: String, changed: [String])
    }

    @Published private(set) var state: State = .unknown
    private var at = Date.distantPast

    var exists: Bool {
        switch state {
        case .current, .stale: return true
        case .none, .unknown: return false
        }
    }

    private struct Reply: Decodable {
        let state: String
        let at: String?
        let changed: [String]?
    }

    /// Read again when older than `fresh` seconds.
    func refresh(fresh: TimeInterval = 20) async {
        guard Date().timeIntervalSince(at) > fresh else { return }
        at = Date()
        let env = ["REFLEX_DATA": Settings.supportDir.path, "HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin"]
        let exe = Boat.helper
        let args = ["cli", "template", "--provider", provider.rawValue, "--json"]
        let r = await Blocking.run { MachineSetup.run(env, exe, args, timeout: 10) }
        guard let reply = try? JSONDecoder().decode(Reply.self, from: Data(r.out.utf8)) else { return }
        apply(reply)
    }

    private func apply(_ reply: Reply) {
        let built = reply.at ?? ""
        switch reply.state {
        case "current": state = .current(built: built)
        case "stale": state = .stale(built: built, changed: reply.changed ?? [])
        default: state = .none
        }
    }

    /// What changed here doesn't matter to the template: it's current.
    func keep() {
        let env = ["REFLEX_DATA": Settings.supportDir.path, "HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin"]
        let exe = Boat.helper
        let args = ["cli", "template", "--provider", provider.rawValue, "--keep"]
        Task {
            _ = await Blocking.run { MachineSetup.run(env, exe, args, timeout: 10) }
            at = .distantPast
            await refresh(fresh: 0)
        }
    }

    /// An agent rebuilds it, in a new session of its own (no session moves),
    /// its window open to watch.
    func rebuild() {
        let changed: [String]
        if case .stale(_, let c) = state { changed = c } else { changed = [] }
        let home = NSHomeDirectory()
        let named = provider == .gcp ? "" : " (--provider \(provider.rawValue) on reflex setup template and reflex machine new)"
        let prompt = "Use the reflex skill to rebuild my \(provider.rawValue) template\(named)" + (changed.isEmpty ? "" : " (changed here since it was built: \(changed.joined(separator: ", ")))")
            + ". Don't move this session afterwards; tell me when the new template is saved."
        Boat.install()
        Task {
            guard let p = try? await Client.local.spawn(cwd: home, kind: Settings.shared.harness, text: prompt) else { return }
            Sessions.watchStart(p.id, cwd: home, open: true)
        }
    }
}

/// `reflex move --to M`: an agent asking to be moved. Each waits for
/// your OK here, unless Settings → Machines approves it for you.
@MainActor
final class MoveRequests: ObservableObject {
    static let shared = MoveRequests()

    struct Request: Identifiable, Equatable {
        let id: String
        let pane: String
        /// Where to, as this Reflex names it ("." for this Mac).
        let to: String
        /// To a machine Reflex made (a boat sandbox).
        let made: Bool
        /// What the agent said its work needs besides its project.
        var paths: [String] = []
        /// When the asking session stops waiting (0: never said).
        var until: Int = 0
    }

    @Published private(set) var pending: [Request] = []
    /// Agents asked to move by the window's button: their request is
    /// already approved. To that machine, or (nil) to the boat machine it
    /// makes while building the template.
    private var expected: [String: (to: String?, at: Date)] = [:]

    func expect(_ pane: String, to machine: String?) { expected[pane] = (machine, Date()) }
    func forget(_ pane: String) { expected[pane] = nil }

    /// A move an agent asked for (through the bus): this Reflex's to serve
    /// when it knows the machine. "here" / "home" is this Mac.
    func add(pane: String, id: String, to raw: String, paths: [String], until: Int = 0) -> Bool {
        let to = ["here", "home", ".", "this mac"].contains(raw.lowercased()) ? Boat.here : raw
        guard to == Boat.here || CoreMachines.known.contains(where: { $0.name == to && $0.state == "connected" }) else { return false }
        guard Store.shared.state.agents.contains(where: { $0.pane == pane }) else {
            NSLog("Reflex: move request from %@ to %@: no such agent here", pane, to)
            return true
        }
        let r = Request(id: id, pane: pane, to: to, made: Boat.made(to), paths: paths, until: until)
        NSLog("Reflex: %@ asks to move to %@ (%d paths)", pane, to, paths.count)
        if autoApproved(r) {
            approve(r)
        } else {
            pending.removeAll { $0.pane == pane }
            pending.append(r)
            // Seen in its window when that's open, the inbox and the rail;
            // never by taking you away from what you're in.
            NSApp.requestUserAttention(.informationalRequest)
            MachineNotes.post(r.pane, title: "asks to move to \(to == Boat.here ? "this Mac" : to)",
                              body: paths.isEmpty ? "Move or Not Now in its window." : "With " + paths.map { ($0 as NSString).lastPathComponent }.joined(separator: ", ") + ". Move or Not Now in its window.",
                              needsYou: true)
        }
        return true
    }

    /// An agent that went away, or stopped waiting, takes its question with it.
    func prune() {
        let live = Set(Store.shared.state.agents.map(\.pane))
        let now = Int(Date().timeIntervalSince1970)
        pending.removeAll { !live.contains($0.pane) || ($0.until > 0 && now > $0.until) }
    }

    private func autoApproved(_ r: Request) -> Bool {
        if let e = expected[r.pane], Date().timeIntervalSince(e.at) < 3 * 3600, e.to == r.to || (e.to == nil && r.made) {
            expected[r.pane] = nil
            return true
        }
        switch Settings.shared.moveApproval {
        case "always": return true
        case "made": return r.made
        default: return false
        }
    }

    func request(for pane: String) -> Request? { pending.first { $0.pane == pane } }

    func approve(_ r: Request) {
        pending.removeAll { $0.id == r.id }
        guard let a = Store.shared.state.agents.first(where: { $0.pane == r.pane }) else { return }
        HerdrMove.shared.move([a], to: r.to, with: r.paths)
    }

    func decline(_ r: Request) { pending.removeAll { $0.id == r.id } }
}

/// UI state and macOS observations for the native machine supervisor.
@MainActor
final class BoatLifetime: ObservableObject {
    static let shared = BoatLifetime()
    @Published private(set) var resuming: Set<String> = []
    @Published private(set) var problem: [String: String] = [:]
    @Published private(set) var back: [String: Date] = [:]
    @Published private(set) var downWhy: [String: String] = [:]
    @Published private(set) var sleeping: Set<String> = []
    @Published private(set) var putDown: [String: Date] = [:]
    @Published private(set) var turningOff: Set<String> = []
    static func idleSeconds(for m: String) -> Int {
        switch Sandbox.of(m) {
        case .gcp: return m.hasPrefix("lane-") ? MachineTiming.laneIdle : MachineTiming.gcpIdle
        case .instabox: return m.hasPrefix("lane-") ? MachineTiming.laneIdle : MachineTiming.instaboxIdle
        case .boat, .none: return MachineTiming.boatIdle
        }
    }

    static func idleLabel(for m: String) -> String {
        let s = idleSeconds(for: m)
        return s == 3600 ? "an hour" : "\(s / 60) minutes"
    }

    private var made: [String] {
        let dir = Settings.supportDir.appendingPathComponent("boat/machines")
        return ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).filter { !$0.hasPrefix(".") }
    }


    struct WakeFailed: LocalizedError {
        let machine: String, why: String
        var errorDescription: String? { "\(machine) didn't come back: \(why)" }
    }

    private var managed: [String] {
        let dir = Settings.supportDir.appendingPathComponent("boat/shared")
        let shared = Set((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
        return Set(made + CoreMachines.known.filter {
            let svc = Sandbox.of($0.name)
            return svc == .gcp || svc == .instabox || (shared.contains($0.name) && svc != nil)
        }.map(\.name)).sorted()
    }

    private func ownerAround(_ m: String) -> Bool {
        func base(_ s: String) -> String { s.lowercased().replacingOccurrences(of: ".local", with: "") }
        guard let owner = CoreMachines.sharedFrom(m), !owner.isEmpty else { return false }
        return CoreMachines.known.contains { $0.state == "connected" && !$0.host.isEmpty && base($0.host) == base(owner) }
    }

    private func sample(_ m: String) -> MachineSample {
        let agents = Store.shared.state.agents.filter { $0.machine == m }.map {
            MachineAgent(pane: $0.pane, status: $0.status,
                         run: MachineSession(kind: $0.kind, cwd: $0.cwd, session: $0.session, profile: $0.profile))
        }
        let panes = (AppDelegate.current?.openPanes ?? []).filter { Machines.machine(of: $0) == m }.sorted()
        let svc = Sandbox.of(m)
        return MachineSample(name: m, gcp: svc == .gcp, instabox: svc == .instabox, owner: made.contains(m),
                             ownerAround: ownerAround(m), state: CoreMachines.known.first { $0.name == m }?.state ?? "",
                             panes: panes, agents: agents, resumeArgs: Boat.resumeArgs(m))
    }

    private var process: Process?
    private var input: FileHandle?
    private let writer = DispatchQueue(label: "reflex.supervisor.input")
    private var wakeObserver: NSObjectProtocol?
    private var waiters: [String: [(Bool, CheckedContinuation<Void, Error>)]] = [:]
    private var restoring = Set<String>()
    private var preparing = Set<String>()
    private var lastInput: [String: Date] = [:]

    private func complete(_ m: String, connectedOnly: Bool = false, failure: String? = nil) {
        for (full, waiter) in waiters.removeValue(forKey: m) ?? [] {
            if connectedOnly && full { waiters[m, default: []].append((full, waiter)) }
            else if let failure { waiter.resume(throwing: WakeFailed(machine: m, why: failure)) }
            else { waiter.resume() }
        }
    }

    func start() {
        guard process == nil else { return }
        if wakeObserver == nil {
            wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
            ) { _ in Task { @MainActor in BoatLifetime.shared.send(MachineInput(kind: "wake")) } }
        }
        let p = Process(), incoming = Pipe(), outgoing = Pipe()
        p.executableURL = URL(fileURLWithPath: Boat.helper)
        p.environment = Boat.environment()
        p.arguments = ["supervise"]
        p.standardInput = incoming
        p.standardOutput = outgoing
        do { try p.run() } catch {
            NSLog("Reflex: supervisor launch failed %@", error.localizedDescription)
            return
        }
        process = p
        input = incoming.fileHandleForWriting
        Task {
            do {
                for try await line in outgoing.fileHandleForReading.bytes.lines {
                    let effect = try JSONDecoder().decode(MachineEffect.self, from: Data(line.utf8))
                    await apply(effect, source: p)
                }
            } catch { NSLog("Reflex: supervisor disconnected %@", error.localizedDescription) }
            if p.isRunning { p.terminate() }
            process = nil
            input = nil
            let interrupted = resuming.union(restoring).union(preparing).union(waiters.keys)
            for m in interrupted {
                problem[m] = "Machine supervisor disconnected"
                complete(m, failure: problem[m])
            }
            preparing.removeAll()
            resuming.removeAll()
            restoring.removeAll()
            sleeping.removeAll()
            turningOff.removeAll()
            for m in interrupted { await Client.local.setMachinePausing(m, paused: false) }
            try? await Task.sleep(for: .seconds(2))
            start()
        }
        for (m, why) in downWhy {
            send(MachineInput(kind: putDown[m] == nil ? "down" : "manual", name: m, samples: [sample(m)], value: why))
        }
    }

    private func send(_ message: MachineInput) {
        if process == nil { start() }
        guard let input, let p = process, let bytes = try? JSONEncoder().encode(message) else {
            if let m = message.name {
                problem[m] = "Machine supervisor unavailable"
                resuming.remove(m)
                complete(m, failure: problem[m])
            }
            return
        }
        writer.async {
            do { try input.write(contentsOf: bytes + Data([10])) }
            catch { if p.isRunning { p.terminate() } }
        }
    }

    private func apply(_ e: MachineEffect, source: Process) async {
        let m = e.name
        switch e.kind {
        case "sample":
            _ = await CoreMachines.list(fresh: 0)
            send(MachineInput(kind: "snapshot", samples: managed.map { sample($0) }))
        case "restore":
            Task {
                var reply = MachineInput(kind: "reply", name: m, token: e.token)
                for r in e.sessions ?? [] {
                    guard source === process else { return }
                    let folder = (r.cwd as NSString).lastPathComponent
                    do {
                        _ = try await Client.local.resume(cwd: Place.on(m, r.cwd), kind: r.kind,
                            profile: r.profile, session: r.session, label: "resume \(r.kind) · \(folder) on \(m)")
                    } catch { reply.error = error.localizedDescription }
                }
                if source === process { send(reply) }
            }
        case "rejected":
            resuming.remove(m)
            problem[m] = e.value
            complete(m, failure: e.value)
        case "pause", "off", "lapse":
            preparing.insert(m)
            if e.kind != "lapse" { sleeping.insert(m) }
            if e.kind == "off" { turningOff.insert(m) }
            if e.kind != "lapse" { problem[m] = nil }
            await Client.local.setMachinePausing(m, paused: true)
            send(MachineInput(kind: "ready", name: m, token: e.token))
        case "manual", "down":
            preparing.remove(m)
            sleeping.remove(m)
            turningOff.remove(m)
            downWhy[m] = e.value
            if e.kind == "manual" { putDown[m] = Date() }
            Store.shared.forgetMachine(m)
        case "notice":
            let lost = downWhy[m] == "error", paused = downWhy[m] == "suspended"
            let title = lost ? "\(m) stopped answering" : paused ? "\(m) paused" : "\(m) stopped"
            MachineNotes.post(e.value ?? "", title: title, body: paused
                ? "Its programs are kept. Resume in the terminal or Settings → Machines to continue."
                : "Resume in its window or Settings → Machines to bring it back with its sessions.")
            if !paused && e.value?.isEmpty == false { NSApp.requestUserAttention(.informationalRequest) }
        case "resuming":
            resuming.insert(m)
            problem[m] = nil
        case "connected", "removed":
            downWhy[m] = nil
            putDown[m] = nil
            resuming.remove(m)
            problem[m] = nil
            await Client.local.setMachinePausing(m, paused: false)
            if e.kind == "connected" {
                restoring.insert(m)
                _ = await CoreMachines.list(fresh: 0)
                complete(m, connectedOnly: true)
            }
        case "back": back[m] = Date()
        case "unpause":
            preparing.remove(m)
            await Client.local.setMachinePausing(m, paused: false)
        case "finished", "failed":
            if preparing.remove(m) != nil {
                sleeping.remove(m)
                turningOff.remove(m)
                await Client.local.setMachinePausing(m, paused: false)
            }
            resuming.remove(m)
            restoring.remove(m)
            problem[m] = e.value
            complete(m, failure: e.value)
        default: NSLog("Reflex: unknown supervisor event %@", e.kind)
        }
    }

    func noteActivity(on m: String) {
        let svc = Sandbox.of(m)
        guard !m.isEmpty, svc == .gcp || svc == .instabox,
              Date().timeIntervalSince(lastInput[m] ?? .distantPast) >= 1 else { return }
        lastInput[m] = Date()
        send(MachineInput(kind: "activity", name: m, samples: [sample(m)]))
    }

    func forget(_ pane: String) {
        let m = Machines.machine(of: pane)
        if !m.isEmpty { send(MachineInput(kind: "forget", name: m, value: pane)) }
    }

    func sleep(_ m: String, off: Bool) {
        send(MachineInput(kind: off ? "off" : "pause", name: m, samples: [sample(m)]))
    }

    func sleepAll() {
        for m in awake { sleep(m, off: Sandbox.of(m) != .instabox) }
    }

    var awake: [String] {
        let up = Set(CoreMachines.known.filter { $0.state == "connected" }.map(\.name))
        return managed.filter { up.contains($0) && !isDown($0) }
    }

    func isDown(_ m: String) -> Bool { downWhy[m] != nil }

    func needsWake(_ m: String) -> Bool {
        guard !m.isEmpty, Sandbox.of(m) != nil else { return false }
        return isDown(m) || resuming.contains(m) || CoreMachines.known.first { $0.name == m }?.state != "connected"
    }

    func resume(_ m: String) {
        guard !resuming.contains(m), !restoring.contains(m) else { return }
        resuming.insert(m)
        problem[m] = nil
        send(MachineInput(kind: "resume", name: m, samples: [sample(m)]))
    }

    func wake(_ m: String, waitForSessions: Bool = false) async throws {
        guard !m.isEmpty, Sandbox.of(m) != nil else { return }
        if !isDown(m) && !resuming.contains(m) && !restoring.contains(m) {
            _ = await CoreMachines.list(fresh: 0)
        }
        if !needsWake(m) && !(waitForSessions && restoring.contains(m)) { return }
        if restoring.contains(m) && !waitForSessions { return }
        try await withCheckedThrowingContinuation { waiter in
            waiters[m, default: []].append((waitForSessions, waiter))
            resume(m)
        }
    }
}
