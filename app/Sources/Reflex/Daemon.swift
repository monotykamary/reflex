import AppKit
import ApplicationServices
import Darwin
import Foundation

// Runs reflexd (bundled in Resources, or from the repo in development) and
// keeps it running. The daemon prints one {"ready":...} line, then serves.

@MainActor
final class Daemon: ObservableObject {
    static let shared = Daemon()

    @Published private(set) var running = false
    @Published private(set) var lastError: String?
    @Published private(set) var portInUse = false
    private var process: Process?
    private let computerUse = ComputerUseHost()
    private var stopping = false
    private var restarts = 0
    private var portSwitches = 0
    private var needsKeyRetry = false
    private var retryingKey = false
    /// REFLEX_PATH (testing a profile): exactly this PATH, e.g. one without herdr.
    private lazy var loginPath: String = ProcessInfo.processInfo.environment["REFLEX_PATH"] ?? Daemon.readLoginPath()

    var baseURL: URL { URL(string: "http://127.0.0.1:\(Settings.shared.port)")! }
    var token: String { Settings.daemonToken }

    /// Concise reason shown when a local request to reflexd fails.
    var unreachableReason: String {
        portInUse ? "port \(Settings.shared.port) is already in use (change in Settings → General)" : "reflexd is not answering yet"
    }

    /// Probe whether `port` can be bound on `host` (`127.0.0.1` or `0.0.0.0`).
    nonisolated static func canBind(_ port: Int, host: String) -> Bool {
        guard (1024...65535).contains(port) else { return false }
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }
        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(port).bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr(host))
        let rc = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return rc == 0
    }

    /// True when neither loopback (`127.0.0.1`) nor wildcard (`0.0.0.0`) holds `port`.
    nonisolated static func isPortAvailable(_ port: Int) -> Bool {
        canBind(port, host: "127.0.0.1") && canBind(port, host: "0.0.0.0")
    }

    /// Returns `preferred` if available, else the first free port in `preferred+1...preferred+maxOffset`.
    nonisolated static func pickFreePort(preferred: Int, maxOffset: Int = 100) -> Int? {
        let start = max(1024, min(65535, preferred))
        let end = min(65535, start + max(0, maxOffset))
        for p in start...end where isPortAvailable(p) {
            return p
        }
        return nil
    }

    private func ensureFreePort() {
        let current = Settings.shared.port
        guard !Daemon.isPortAvailable(current) else { return }
        if let next = Daemon.pickFreePort(preferred: current + 1) {
            Settings.shared.port = next
            NSLog("Reflex: port %d is in use; switching reflexd to %d", current, next)
            Diag.log("port \(current) in use; switched reflexd to \(next)")
        }
    }

    /// Classify a non-zero reflexd exit from the tail of reflexd.log so bind
    /// conflicts surface directly instead of hiding behind generic offline text.
    nonisolated static func diagnoseExit(status: Int32, logTail: String, logPath: String, port: Int) -> (message: String, portInUse: Bool) {
        let last = logTail.split(whereSeparator: \.isNewline).last.map(String.init) ?? ""
        let lower = last.lowercased()
        if lower.contains("cannot listen on") && (lower.contains("in use") || lower.contains("eaddrinuse")) {
            return ("Port \(port) is already in use — change the port in Settings → General or stop the other app.", true)
        }
        return ("reflexd exited (\(status)); see \(logPath)", false)
    }

    private static func readLogTail(_ url: URL, maxBytes: UInt64 = 2048) -> String {
        guard let h = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? h.close() }
        let size = (try? h.seekToEnd()) ?? 0
        let start = size > maxBytes ? size - maxBytes : 0
        try? h.seek(toOffset: start)
        return String(decoding: h.readDataToEndOfFile(), as: UTF8.self)
    }

    /// Where bundled resources live: the app's Resources, or REFLEX_DEV_ROOT.
    static var resources: URL {
        if let dev = ProcessInfo.processInfo.environment["REFLEX_DEV_ROOT"] {
            return URL(fileURLWithPath: dev)
        }
        return Bundle.main.resourceURL ?? URL(fileURLWithPath: ".")
    }

    static var helper: URL {
        let bundled = resources.appendingPathComponent("scripts/reflex-helper")
        return FileManager.default.isExecutableFile(atPath: bundled.path)
            ? bundled : resources.appendingPathComponent("build/reflex-helper")
    }

    static var binary: URL {
        let r = resources
        let bundled = r.appendingPathComponent("reflexd")
        return FileManager.default.isExecutableFile(atPath: bundled.path)
            ? bundled : r.appendingPathComponent("build/reflexd")
    }

    static var logURL: URL {
        let dir = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Logs/Reflex", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("reflexd.log")
    }

    /// Real user home directory, unaffected when Reflex.app is launched from a
    /// profiled harness shell whose HOME points under `~/.reflex/profiles/...`.
    private static var realHome: String {
        if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
            let s = String(cString: dir)
            if !s.isEmpty { return s }
        }
        let h = NSHomeDirectory()
        if let r = h.range(of: "/.reflex/profiles/") {
            return String(h[..<r.lowerBound])
        }
        return h
    }

    /// GUI apps start with a minimal PATH; agents, herdr and jev-fabric live in
    /// the user's login-shell PATH.
    private static func readLoginPath() -> String {
        let home = realHome
        let p = Process()
        p.executableURL = URL(fileURLWithPath: ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh")
        p.arguments = ["-lc", "printf %s \"$PATH\""]
        var env = ProcessInfo.processInfo.environment
        env["HOME"] = home
        p.environment = env
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        try? p.run()
        p.waitUntilExit()
        let found = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        let extra = ["/opt/homebrew/bin", "/usr/local/bin", home + "/.local/bin",
                     home + "/.ascii/bin",
                     home + "/.cargo/bin", home + "/.bun/bin",
                     "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        return ([found] + extra).filter { !$0.isEmpty }.joined(separator: ":")
    }

    /// The environment for processes Reflex runs for the user (terminal attach):
    /// the login PATH and the configured Herdr session.
    func childEnvironment() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        if env["HOME"]?.contains("/.reflex/profiles/") == true || env["HOME"]?.isEmpty != false {
            env["HOME"] = Self.realHome
            env["REFLEX_HARNESS_PROFILE"] = nil
        }
        env["PATH"] = loginPath
        if !Settings.shared.herdrSession.isEmpty { env["HERDR_SESSION"] = Settings.shared.herdrSession }
        return env
    }

    /// Where reflexd listens. Off: this Mac only. Tailscale in userspace
    /// mode delivers tailnet traffic to localhost, so localhost still; with a
    /// Tailscale interface, the network (the phone comes in on it). Without
    /// Tailscale: the network only when you allowed this Wi-Fi.
    static func bind(remote: Bool, lan: Bool, tailnet: Tailnet?) -> String {
        guard remote else { return "127.0.0.1" }
        if let t = tailnet { return t.userspace ? "127.0.0.1" : "0.0.0.0" }
        return lan ? "0.0.0.0" : "127.0.0.1"
    }

    private func environment() -> [String: String] {
        let s = Settings.shared
        let r = Daemon.resources
        var env = ProcessInfo.processInfo.environment
        if env["HOME"]?.contains("/.reflex/profiles/") == true || env["HOME"]?.isEmpty != false {
            env["HOME"] = Self.realHome
            env["REFLEX_HARNESS_PROFILE"] = nil
        }
        env["PATH"] = loginPath
        env["REFLEX_TOKEN"] = token
        env["REFLEX_EXIT_WITH_PARENT"] = "1"
        env["REFLEX_PORT"] = String(s.port)
        // The phone remote: with Tailscale in userspace mode, tailnet traffic
        // already arrives on localhost — stay there, reachable from your
        // tailnet only. Otherwise listen on the network.
        env["REFLEX_BIND"] = Daemon.bind(remote: s.remote, lan: s.remoteLAN, tailnet: s.remote ? Tailnet.detect() : nil)
        env["REFLEX_HARNESS"] = s.harness
        env["REFLEX_DEFAULT_MACHINE"] = s.defaultMachine
        // How sure Jev must be to act alone: Reflex's own calibration, not a
        // dial — below it, the bar shows its best guess for you to confirm.
        env["REFLEX_THRESHOLD"] = "6000"
        env["REFLEX_UNDO_MS"] = "0"
        env["REFLEX_FOLDERS_FILE"] = Settings.foldersFile.path
        env["REFLEX_ROOTS"] = s.roots
        env["REFLEX_DATA"] = Settings.supportDir.path
        env["REFLEX_USAGE"] = Settings.supportDir.appendingPathComponent("usage.tsv").path
        env["REFLEX_WEB"] = r.appendingPathComponent("web").path
        env["REFLEX_HELPER"] = Self.helper.path
        if !s.herdrSession.isEmpty { env["HERDR_SESSION"] = s.herdrSession }
        // herdr-core: its socket worked out here as the core does (HC_SOCKET,
        // its config, the runtime dir), and where new sessions start.
        HerdrCore.prime()
        env["HC_SESSION"] = HerdrCore.session
        env["HC_TERMINAL_ID"] = nil
        env["REFLEX_CORE_SOCKET"] = HerdrCore.socketPath(env)
        env["REFLEX_BACKEND"] = s.backend
        env["REFLEX_LINK_SOCKET"] = AppLink.path
        let legacyProviders: Set<String> = ["typesafe", "openrouter", "vercel", "subq"]
        env["DECISION_PROVIDER"] = s.jevProvider
        if legacyProviders.contains(s.jevProvider) {
            env["JEV_PROVIDER"] = s.jevProvider
        } else {
            env["JEV_PROVIDER"] = nil
        }
        if s.jevProvider == "typesafe" && s.jevLongContext {
            env["REFLEX_JEV_LONG_CONTEXT"] = "1"
        }
        if !s.jevCredentialCommand.isEmpty {
            env["JEV_CREDENTIAL_COMMAND"] = s.jevCredentialCommand
            env["DECISION_CREDENTIAL_COMMAND"] = s.jevCredentialCommand
        }
        env["REFLEX_GATE_MODE"] = s.gateMode
        env["REFLEX_GATE_AWAY"] = s.gateAway
        env["REFLEX_PARENT_PERMISSION_GRACE_SEC"] = String(s.parentPermissionGraceSec)
        env["REFLEX_GATE_UNDO_MS"] = String(s.gateUndoMs)
        env["REFLEX_GATE_SHADOW"] = s.gateShadow ? "1" : "0"
        return env
    }

    private static var pidURL: URL { Settings.supportDir.appendingPathComponent("reflexd.pid") }

    /// A reflexd left behind by an earlier app instance (crash, kill -9) would
    /// hold the port; stop it if it is still ours.
    private func clearStale() {
        guard let text = try? String(contentsOf: Daemon.pidURL, encoding: .utf8),
              let pid = Int32(text.trimmingCharacters(in: .whitespacesAndNewlines)), pid > 0 else { return }
        var buf = [CChar](repeating: 0, count: 4096)
        if proc_pidpath(pid, &buf, UInt32(buf.count)) > 0, String(cString: buf).hasSuffix("/reflexd") {
            kill(pid, SIGTERM)
            usleep(300_000)
        }
        try? FileManager.default.removeItem(at: Daemon.pidURL)
    }

    func start() {
        guard process == nil else { return }
        stopping = false
        clearStale()
        ensureFreePort()
        let p = Process()
        p.executableURL = Daemon.binary
        var env = environment()
        env["REFLEX_CUA_DIR"] = computerUse.start()
        env["REFLEX_CUA_SCRIPTS"] = Daemon.resources.appendingPathComponent("scripts").path
        // Each launch owns a separate pipe. A Keychain prompt may stay open
        // indefinitely, even across a daemon restart or a provider change.
        let provider = Settings.shared.jevProvider
        let keyPipe = Settings.shared.jevCredentialCommand.isEmpty ? Pipe() : nil
        env["REFLEX_DECISION_KEY_STDIN"] = nil
        if let keyPipe {
            env["REFLEX_DECISION_KEY_STDIN"] = Settings.jevKeyVariable(provider)
            p.standardInput = keyPipe
        }
        p.environment = env
        p.currentDirectoryURL = Settings.supportDir
        let log = Daemon.logURL
        if !FileManager.default.fileExists(atPath: log.path) {
            FileManager.default.createFile(atPath: log.path, contents: nil)
        }
        if let h = try? FileHandle(forWritingTo: log) {
            h.seekToEndOfFile()
            p.standardOutput = h
            p.standardError = h
        }
        p.terminationHandler = { [weak self] proc in
            Task { @MainActor in
                guard let self, self.process === proc else { return }
                self.exited(proc.terminationStatus)
            }
        }
        do {
            try p.run()
            if let writer = keyPipe?.fileHandleForWriting {
                DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                    defer { try? writer.close() }
                    // The child may have exited while the user was answering.
                    guard fcntl(writer.fileDescriptor, F_SETNOSIGPIPE, 1) != -1 else { return }
                    let result = Settings.readJevKeyStatus(for: provider)
                    guard let key = result.key else {
                        if result.status != errSecItemNotFound {
                            NSLog("Reflex: Keychain read failed for %@ decision key (OSStatus %d)", provider, result.status)
                        }
                        Task { @MainActor in
                            if result.status != errSecItemNotFound {
                                Diag.log("Decision key Keychain read failed for \(provider): OSStatus \(result.status)")
                            }
                            self?.needsKeyRetry = true
                        }
                        return
                    }
                    try? writer.write(contentsOf: Data(key.utf8))
                    Task { @MainActor in
                        self?.needsKeyRetry = false
                    }
                }
            }
            try? String(p.processIdentifier).write(to: Daemon.pidURL, atomically: true, encoding: .utf8)
            process = p
            // Read-only startup diagnostic uses the same connection check as comments.
            let socket = Settings.supportDir.appendingPathComponent("feed.sock").path
            Task { @MainActor [weak self] in
                for _ in 0..<12 {
                    try? await Task.sleep(nanoseconds: 500_000_000)
                    guard self?.process === p, p.isRunning else { return }
                    if let data = try? await Blocking.run({
                        try UnixLine.exchange(socket, Data("{\"op\":\"inboxOrigin\"}\n".utf8), timeout: 5)
                    }), let response = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                        Diag.log("Inbox origin \(response["source"] as? String ?? "unknown")")
                        return
                    }
                }
                Diag.log("Inbox origin unavailable")
            }
            running = true
            portInUse = false
            lastError = nil
        } catch {
            computerUse.stop()
            lastError = "could not start reflexd: \(error.localizedDescription)"
        }
    }

    /// Re-read the saved Keychain decision key and push it to reflexd if an
    /// earlier background launch could not unlock Keychain or reflexd reported
    /// a missing key.
    func retryDecisionKeyIfNeeded(force: Bool = false) {
        guard running, Settings.shared.jevCredentialCommand.isEmpty, !retryingKey else { return }
        let providerError = Store.shared.gateStatus?.providerError ?? ""
        guard force || needsKeyRetry || providerError.contains("key") else { return }
        let provider = Settings.shared.jevProvider
        let variable = Settings.jevKeyVariable(provider)
        retryingKey = true
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result = Settings.readJevKeyStatus(for: provider)
            Task { @MainActor in
                guard let self else { return }
                defer { self.retryingKey = false }
                guard let key = result.key else {
                    if result.status != errSecItemNotFound {
                        NSLog("Reflex: Keychain retry failed for %@ decision key (OSStatus %d)", provider, result.status)
                        Diag.log("Decision key Keychain retry failed for \(provider): OSStatus \(result.status)")
                    }
                    return
                }
                if await Client.local.pushDecisionKey(variable: variable, key: key) {
                    self.needsKeyRetry = false
                    Diag.log("Pushed refreshed \(provider) decision key to reflexd")
                    await Store.shared.syncGateConfig()
                }
            }
        }
    }

    private func exited(_ status: Int32) {
        computerUse.stop()
        process = nil
        running = false
        guard !stopping else { return }
        let diag = Daemon.diagnoseExit(status: status, logTail: Daemon.readLogTail(Daemon.logURL),
                                       logPath: Daemon.logURL.path, port: Settings.shared.port)
        if diag.portInUse, portSwitches < 10, let next = Daemon.pickFreePort(preferred: Settings.shared.port + 1) {
            let prev = Settings.shared.port
            portSwitches += 1
            Settings.shared.port = next
            NSLog("Reflex: port %d was taken on bind; switching reflexd to %d", prev, next)
            Diag.log("port \(prev) in use on bind; switched reflexd to \(next)")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.start() }
            return
        }
        lastError = diag.message
        portInUse = diag.portInUse
        restarts += 1
        let delay = diag.portInUse ? 30.0 : min(Double(restarts) * 1.5, 15)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in self?.start() }
    }

    func stop() {
        stopping = true
        computerUse.stop()
        process?.terminate()
        process = nil
        running = false
    }

    /// The running reflexd's process id.
    var pid: Int32? { process?.processIdentifier }

    func restart() {
        let old = process
        stop()
        restarts = 0
        portSwitches = 0
        // (One that's stuck may not heed SIGTERM: it would keep the port.)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
            if let old, old.isRunning { kill(old.processIdentifier, SIGKILL) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self?.start() }
        }
    }
}

/// A request to reflexd that should be instant (it only queues the work) but
/// was not: one line in ~/Library/Logs/Reflex/app.log, so a send that sat on
/// "Sending" says where it waited.
@MainActor
enum Diag {
    /// A line in ~/Library/Logs/Reflex/app.log, timestamped.
    static func log(_ line: String) {
        let url = Daemon.logURL.deletingLastPathComponent().appendingPathComponent("app.log")
        if !FileManager.default.fileExists(atPath: url.path) { FileManager.default.createFile(atPath: url.path, contents: nil) }
        guard let h = try? FileHandle(forWritingTo: url) else { return }
        h.seekToEndOfFile()
        h.write(Data("\(ISO8601DateFormatter().string(from: Date())) \(line)\n".utf8))
        try? h.close()
    }

    static func slow(_ what: String, since started: Date, over limit: TimeInterval = 2) {
        let took = Date().timeIntervalSince(started)
        guard took >= limit else { return }
        let url = Daemon.logURL.deletingLastPathComponent().appendingPathComponent("app.log")
        let line = "\(ISO8601DateFormatter().string(from: Date())) reflexd took \(String(format: "%.1f", took)) s to accept a \(what)\n"
        if !FileManager.default.fileExists(atPath: url.path) { FileManager.default.createFile(atPath: url.path, contents: nil) }
        guard let h = try? FileHandle(forWritingTo: url) else { return }
        h.seekToEndOfFile()
        h.write(Data(line.utf8))
        try? h.close()
    }
}

// TCC attributes the driver to its signed GUI parent. reflexd owns approval
// and signals the lifetime of a single local session via a private directory.
@MainActor
private final class ComputerUseHost {
    private var directory: URL?
    private var indicator: NSStatusItem?
    private var watcher: DispatchSourceFileSystemObject?
    private var child: Process?
    private var current: String?

    func start() -> String? {
        stop()
        let root = URL(fileURLWithPath: "/tmp/rx-\(UUID().uuidString)")
        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false,
                                                     attributes: [.posixPermissions: 0o700])
        } catch { return nil }
        directory = root
        let fd = Darwin.open(root.path, O_EVTONLY)
        guard fd >= 0 else { stop(); return nil }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: .write, queue: .main)
        source.setCancelHandler { Darwin.close(fd) }
        source.setEventHandler { [weak self] in
            MainActor.assumeIsolated { self?.update() }
        }
        watcher = source
        source.resume()
        return root.path
    }

    private func update() {
        guard let dir = directory else { return }
        let files = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        let states = ["active", "pending", "paused"].filter { state in files.contains { $0.hasSuffix("." + state) } }
        if let state = states.first {
            if indicator == nil {
                indicator = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
                indicator?.button?.target = AppDelegate.current
                indicator?.button?.action = #selector(AppDelegate.showDesktops)
            }
            indicator?.button?.title = state == "active" ? "● Control" : state == "pending" ? "Review control" : "Control paused"
            indicator?.button?.toolTip = "Review computer use in Reflex Desktops"
        } else { clearIndicator() }
        let keys = files.filter { $0.hasSuffix(".request") }.map { String($0.dropLast(8)) }
        let key = keys.count == 1 ? keys.first : nil
        guard key != current else { return }
        terminate()
        guard let key else { return }
        let profile = key.hasSuffix(".profile")
        let uuid = profile ? String(key.dropLast(8)) : key
        guard UUID(uuidString: uuid) != nil else { return }
        current = key
        let base = dir.appendingPathComponent(uuid).path
        let p = Process()
        p.executableURL = Daemon.resources.appendingPathComponent("cua-driver")
        p.arguments = ["serve", "--embedded", "--socket", base + ".sock", "--pid-file", base + ".pid",
                       "--permission-mode", "standard", "--no-automation-prompts"]
        if profile { p.arguments = (p.arguments ?? []) + ["--grant", "existing-profile"] }
        var env = ProcessInfo.processInfo.environment.filter { ["HOME","USER","PATH","LANG","TMPDIR"].contains($0.key) }
        env["DO_NOT_TRACK"] = "1"
        env["CUA_DRIVER_EMBEDDED"] = "1"
        env["CUA_DRIVER_HOST_BUNDLE_ID"] = Bundle.main.bundleIdentifier
        env["CUA_DRIVER_RS_HOME"] = dir.path
        p.environment = env
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess(), (try? p.run()) != nil else {
            FileManager.default.createFile(atPath: dir.appendingPathComponent(key + ".request.error").path, contents: nil)
            return
        }
        child = p
    }

    private func terminate() {
        if let child, child.isRunning { child.terminate() }
        child = nil
        current = nil
    }

    private func clearIndicator() {
        if let indicator { NSStatusBar.system.removeStatusItem(indicator) }
        indicator = nil
    }

    func stop() {
        clearIndicator()
        watcher?.cancel()
        watcher = nil
        terminate()
        if let directory { try? FileManager.default.removeItem(at: directory) }
        directory = nil
    }
}
