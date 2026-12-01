import AppKit
import Foundation

// This Mac on your tailnet, asked of tailscaled itself rather than guessed
// from network interfaces — a headless tailscaled in userspace mode
// (`--tun=userspace-networking`) has no 100.x interface at all:
//
//   1. tailscaled's local API socket (open-source / Homebrew / headless)
//   2. the tailscale CLI (the Mac app bundles one; Homebrew, go install)
//   3. an interface in 100.64.0.0/10 (any TUN setup without either)
//
// In userspace mode tailscaled hands tailnet connections to localhost, so
// reflexd can stay on 127.0.0.1 and still be reachable — from your tailnet
// only, never your Wi-Fi.
//
// Tailscale Serve wraps reflexd in trusted TLS (`https://<mac>.ts.net:<port>`)
// without ever disturbing ports owned by other apps (e.g. port 443). HTTPS
// gives mobile and desktop browsers a secure context for WebCodecs (voxl),
// Clipboard, Wake Lock, and Fullscreen Keyboard Lock.

struct Tailnet: Equatable {
    /// MagicDNS name, without the trailing dot ("mac.tail1234.ts.net").
    var dns: String?
    var ip: String?
    /// No TUN interface: tailnet traffic arrives on localhost.
    var userspace: Bool

    /// The address the phone link uses: the stable name when there is one.
    var host: String? { dns ?? ip }

    static let sockets = ["/var/run/tailscaled.socket", "/var/run/tailscale/tailscaled.sock"]
    static var clis: [String] {
        let home = NSHomeDirectory()
        return ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale",
                "/usr/local/bin/tailscale", home + "/go/bin/tailscale", home + "/.local/bin/tailscale"]
    }
    /// Candidate HTTPS ports for `tailscale serve`. Port 443 is only selected
    /// when completely unused; otherwise Reflex takes its own free port.
    static let preferredHTTPSPorts = [443, 8443, 10000]

    static func cliPath() -> String? {
        clis.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    /// Ask Tailscale (preferring the Desktop Tailscale.app CLI before any
    /// leftover userspace `/var/run/tailscaled.socket`), returning both the
    /// detected tailnet info and the active CLI path.
    static func detectWithCLI() -> (tailnet: Tailnet, cli: String?)? {
        var seen: Set<String> = []
        for cli in clis where FileManager.default.isExecutableFile(atPath: cli) && seen.insert(cli).inserted {
            if let t = parse(run(cli, ["status", "--json"]).data) {
                return (t, cli)
            }
        }
        for sock in sockets where FileManager.default.fileExists(atPath: sock) {
            if let t = parse(run("/usr/bin/curl", ["-s", "-m", "2", "--unix-socket", sock, "-H", "Host: local-tailscaled.sock",
                                                   "http://local-tailscaled.sock/localapi/v0/status"]).data) {
                return (t, cliPath())
            }
        }
        if let ip = Remote.addresses.first(where: Remote.isTailscale) {
            return (Tailnet(dns: nil, ip: ip, userspace: false), cliPath())
        }
        return nil
    }

    /// Ask tailscaled; nil when Tailscale is not running here.
    static func detect() -> Tailnet? {
        detectWithCLI()?.tailnet
    }

    static func parse(_ data: Data?) -> Tailnet? {
        guard let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (j["BackendState"] as? String) == "Running", let me = j["Self"] as? [String: Any] else { return nil }
        let ips = me["TailscaleIPs"] as? [String] ?? []
        var dns = (me["DNSName"] as? String).map { $0.hasSuffix(".") ? String($0.dropLast()) : $0 }
        if dns?.isEmpty == true { dns = nil }
        let tun = j["TUN"] as? Bool ?? true
        return Tailnet(dns: dns, ip: ips.first { !$0.contains(":") } ?? ips.first, userspace: !tun)
    }

    struct ServeInfo: Equatable {
        var reflexURL: String?
        var reflexPort: Int?
        var occupiedPorts: Set<Int>
    }

    /// Inspect `tailscale serve status --json` without modifying anything.
    static func serveStatus(localPort: Int, dns: String?, cli: String? = nil) -> ServeInfo? {
        guard let cli = cli ?? cliPath() else { return nil }
        let res = run(cli, ["serve", "status", "--json"])
        guard res.code == 0, let data = res.data else { return nil }
        let root = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        var occupied: Set<Int> = []
        var reflexPort: Int?
        var reflexHost: String?

        if let tcp = root["TCP"] as? [String: Any] {
            for k in tcp.keys {
                if let p = Int(k) { occupied.insert(p) }
            }
        }
        if let web = root["Web"] as? [String: Any] {
            for (hostPort, value) in web {
                let parts = hostPort.split(separator: ":")
                guard let portStr = parts.last, let port = Int(portStr) else { continue }
                occupied.insert(port)
                let host = parts.dropLast().joined(separator: ":")
                guard let entry = value as? [String: Any],
                      let handlers = entry["Handlers"] as? [String: Any] else { continue }
                for (_, hVal) in handlers {
                    guard let h = hVal as? [String: Any], let proxy = h["Proxy"] as? String else { continue }
                    if matchesLocalPort(proxy, port: localPort) {
                        reflexPort = port
                        reflexHost = host
                    }
                }
            }
        }
        let resolvedHost = reflexHost ?? dns
        let url: String? = reflexPort.flatMap { p in
            guard let h = resolvedHost, !h.isEmpty else { return nil }
            return p == 443 ? "https://\(h)" : "https://\(h):\(p)"
        }
        return ServeInfo(reflexURL: url, reflexPort: reflexPort, occupiedPorts: occupied)
    }

    private static func matchesLocalPort(_ proxy: String, port: Int) -> Bool {
        let trimmed = proxy.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return trimmed == "http://127.0.0.1:\(port)"
            || trimmed == "http://localhost:\(port)"
            || trimmed == "http://[::1]:\(port)"
    }

    /// Ensure Reflex has an HTTPS Tailscale Serve endpoint without touching any
    /// port already used by another service (such as port 443).
    static func ensureHTTPS(localPort: Int) -> (url: String?, port: Int?, error: String?) {
        guard let detected = detectWithCLI() else {
            return (nil, nil, "Tailscale isn't running on this Mac.")
        }
        let t = detected.tailnet
        guard let dns = t.dns, !dns.isEmpty else {
            return (nil, nil, "MagicDNS isn't enabled on your tailnet. Enable MagicDNS and HTTPS in Tailscale admin to use HTTPS.")
        }
        guard let cli = detected.cli ?? cliPath() else {
            return (nil, nil, "The tailscale CLI wasn't found.")
        }
        guard let info = serveStatus(localPort: localPort, dns: dns, cli: cli) else {
            return (nil, nil, "Couldn't read `tailscale serve status`.")
        }
        if let existing = info.reflexURL, let port = info.reflexPort {
            return (existing, port, nil)
        }
        guard let port = preferredHTTPSPorts.first(where: { !info.occupiedPorts.contains($0) }) else {
            return (nil, nil, "All Tailscale Serve HTTPS ports (443, 8443, 10000) are already in use.")
        }
        let res = run(cli, ["serve", "--bg", "--yes", "--https=\(port)", "http://127.0.0.1:\(localPort)"])
        if res.code == 0 {
            let url = port == 443 ? "https://\(dns)" : "https://\(dns):\(port)"
            return (url, port, nil)
        }
        let msg = res.combined.trimmingCharacters(in: .whitespacesAndNewlines)
        if msg.lowercased().contains("https") && msg.lowercased().contains("not enabled") {
            return (nil, nil, "HTTPS certificates aren't enabled on your tailnet yet. Enable HTTPS in Tailscale Admin → DNS.")
        }
        return (nil, nil, msg.isEmpty ? "tailscale serve exited with status \(res.code)." : String(msg.prefix(240)))
    }

    /// Remove ONLY the Tailscale Serve port that forwards to Reflex's localPort.
    static func disableHTTPS(localPort: Int) {
        let cli = detectWithCLI()?.cli ?? cliPath()
        guard let cli,
              let info = serveStatus(localPort: localPort, dns: nil, cli: cli),
              let port = info.reflexPort else { return }
        _ = run(cli, ["serve", "--https=\(port)", "off"])
    }

    private struct RunResult {
        var code: Int32
        var data: Data?
        var combined: String
    }

    private static func run(_ exe: String, _ args: [String]) -> RunResult {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        p.arguments = args
        let out = Pipe()
        let err = Pipe()
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = out
        p.standardError = err
        do { try p.run() } catch { return RunResult(code: -1, data: nil, combined: error.localizedDescription) }
        let outData = out.fileHandleForReading.readDataToEndOfFile()
        let errData = err.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        let outStr = String(data: outData, encoding: .utf8) ?? ""
        let errStr = String(data: errData, encoding: .utf8) ?? ""
        let combined = [errStr, outStr].filter { !$0.isEmpty }.joined(separator: "\n")
        return RunResult(code: p.terminationStatus, data: p.terminationStatus == 0 ? outData : nil, combined: combined)
    }
}

/// The tailnet, looked up off the main thread and kept for the UI.
@MainActor
final class TailnetState: ObservableObject {
    static let shared = TailnetState()
    @Published private(set) var current: Tailnet?
    @Published private(set) var checked = false
    @Published private(set) var httpsURL: String?
    @Published private(set) var httpsPort: Int?
    @Published private(set) var httpsError: String?
    @Published private(set) var configuringHTTPS = false

    func refresh(autoEnsureHTTPS: Bool = false) {
        let localPort = Settings.shared.port
        Task {
            let result = await Blocking.run { () -> (Tailnet?, String?, Int?, String?) in
                guard let detected = Tailnet.detectWithCLI() else { return (nil, nil, nil, nil) }
                let t = detected.tailnet
                let s = Tailnet.serveStatus(localPort: localPort, dns: t.dns, cli: detected.cli)
                if let url = s?.reflexURL {
                    return (t, url, s?.reflexPort, nil)
                }
                if autoEnsureHTTPS, t.dns != nil {
                    let ensured = Tailnet.ensureHTTPS(localPort: localPort)
                    return (t, ensured.url, ensured.port, ensured.error)
                }
                return (t, nil, nil, nil)
            }
            await MainActor.run {
                if self.current != result.0 { self.current = result.0 }
                if self.httpsURL != result.1 { self.httpsURL = result.1 }
                if self.httpsPort != result.2 { self.httpsPort = result.2 }
                if result.1 != nil {
                    if self.httpsError != nil { self.httpsError = nil }
                } else if let err = result.3, self.httpsError != err {
                    self.httpsError = err
                }
                if !self.checked { self.checked = true }
            }
        }
    }

    func enableHTTPS() {
        guard !configuringHTTPS else { return }
        configuringHTTPS = true
        httpsError = nil
        let localPort = Settings.shared.port
        Task {
            let res = await Blocking.run { Tailnet.ensureHTTPS(localPort: localPort) }
            await MainActor.run {
                self.configuringHTTPS = false
                self.httpsURL = res.url
                self.httpsPort = res.port
                self.httpsError = res.error
                self.refresh()
            }
        }
    }

    func disableHTTPS() {
        let localPort = Settings.shared.port
        httpsURL = nil
        httpsPort = nil
        httpsError = nil
        Task {
            await Blocking.run { Tailnet.disableHTTPS(localPort: localPort) }
            await MainActor.run { self.refresh() }
        }
    }

    func recordHTTPS(url: String?, port: Int?, error: String?) {
        httpsURL = url
        httpsPort = port
        httpsError = error
    }
}

/// Opens Reflex's web app or a Mac's desktop stream (voxl).
///
/// Native-First & Direct-First:
/// - `open(_:title:)` opens a native macOS `DesktopStreamWindowController`
///   (`NSWindow` + `WKWebView` with WebCodecs H.264, Opus mic passthrough,
///   clean fullscreen HUD, and fullscreen `CGEventTap` shortcut capture),
///   bypassing browser extensions completely.
/// - `openInBrowser(_:)` opens the same Direct-First URL in the user's browser.
/// - For remote Macs running Reflex + Tailscale Serve HTTPS, connects directly
///   to that Mac's own `https://<remote>.ts.net/desktop/this-mac/?g=<one-time>`
///   URL (zero SSH tunnel, zero hairpinning through this Mac).
@MainActor
enum DesktopStream {
    static func open(_ machine: String = "this-mac", title: String? = nil) {
        AppDelegate.current?.dismissOverlays()
        let encoded = machine.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? machine
        let port = Settings.shared.port
        let label = title ?? (machine == "this-mac" ? "This Mac" : machine)
        DesktopsModel.shared.launching.insert(machine)
        Task {
            defer { DesktopsModel.shared.launching.remove(machine) }
            if let res = await Client.local.desktopLaunch(machine),
               res.ok, let raw = res.url, let url = URL(string: raw) {
                DesktopStreamWindowController.open(machine: machine, title: label, url: url)
                return
            }
            if let fallback = await resolveLocalFallbackURL(path: "/desktop/\(encoded)/", port: port) {
                DesktopStreamWindowController.open(machine: machine, title: label, url: fallback)
            }
        }
    }

    static func openInBrowser(_ machine: String = "this-mac") {
        AppDelegate.current?.dismissOverlays()
        let encoded = machine.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? machine
        let port = Settings.shared.port
        Task {
            if let res = await Client.local.desktopLaunch(machine),
               res.ok, let raw = res.url, let url = URL(string: raw) {
                NSWorkspace.shared.open(url)
                return
            }
            if let fallback = await resolveLocalFallbackURL(path: "/desktop/\(encoded)/", port: port) {
                NSWorkspace.shared.open(fallback)
            }
        }
    }

    static func openWebApp() {
        AppDelegate.current?.dismissOverlays()
        let port = Settings.shared.port
        Task {
            if let res = await Client.local.authGrant(),
               res.ok, let raw = res.url, let url = URL(string: raw) {
                NSWorkspace.shared.open(url)
                return
            }
            if let fallback = await resolveLocalFallbackURL(path: "/", port: port) {
                NSWorkspace.shared.open(fallback)
            }
        }
    }

    private static func resolveLocalFallbackURL(path: String, port: Int) async -> URL? {
        let token = Settings.daemonToken.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? Settings.daemonToken
        let suffix = "\(path)?t=\(token)"
        if let base = TailnetState.shared.httpsURL, let url = URL(string: base + suffix) {
            return url
        }
        let res = await Blocking.run { Tailnet.ensureHTTPS(localPort: port) }
        if res.url != nil || res.error != nil {
            TailnetState.shared.recordHTTPS(url: res.url, port: res.port, error: res.error)
        }
        let resolved = res.url ?? "http://127.0.0.1:\(port)"
        return URL(string: resolved + suffix)
    }

    /// Connected remote Macs (excludes sandboxes and Linux machines).
    static func streamableMacs() -> [String] {
        CoreMachines.known
            .filter { m in
                m.state == "connected"
                    && !Boat.made(m.name)
                    && !CoreMachines.sharedByReflex(m.name)
                    && MachineKinds.shared.models[m.name] != "Linux"
            }
            .map(\.name)
    }
}
