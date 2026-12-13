import AppKit
import Foundation

// Control client for a running `herdr-app` desktop window over its local Unix
// socket (`$HERDR_APP_HOME/herdr-app.sock`, or `~/.config/herdr-app/herdr-app.sock`).
// Lets Reflex focus or adopt `herdr-core` terminals inside `herdr-app` instead
// of opening Reflex's own terminal popout window.

enum HerdrApp {
    static let bundleID = "dev.herdr.app"

    /// Socket path matching herdr-app's `mods::app_dir().join("herdr-app.sock")`.
    static func socketPath(_ env: [String: String] = ProcessInfo.processInfo.environment) -> String {
        if let home = env["HERDR_APP_HOME"], !home.isEmpty {
            return (home as NSString).appendingPathComponent("herdr-app.sock")
        }
        let userHome = env["HOME"] ?? NSHomeDirectory()
        let xdg = env["XDG_CONFIG_HOME"].flatMap { $0.isEmpty ? nil : $0 } ?? (userHome + "/.config")
        return xdg + "/herdr-app/herdr-app.sock"
    }

    static func appURL() -> URL? {
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID)
    }

    static func binary(_ env: [String: String] = HerdrCore.environment()) -> String? {
        let dirs = (env["PATH"] ?? "").split(separator: ":").map(String.init)
            + [NSHomeDirectory() + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin"]
        for d in dirs {
            let p = d + "/herdr-app"
            if FileManager.default.isExecutableFile(atPath: p) { return p }
        }
        return nil
    }

    static func isAvailable(_ env: [String: String] = HerdrCore.environment()) -> Bool {
        FileManager.default.fileExists(atPath: socketPath(env)) || appURL() != nil || binary(env) != nil
    }

    /// Sends one JSON command line to `herdr-app.sock` and decodes the JSON reply.
    @discardableResult
    static func send(_ payload: [String: Any], socket: String? = nil, timeout: TimeInterval = 3) throws -> [String: Any] {
        var line = try JSONSerialization.data(withJSONObject: payload)
        line.append(0x0a)
        let reply = try UnixLine.exchange(socket ?? socketPath(HerdrCore.environment()), line, timeout: timeout)
        guard let response = try JSONSerialization.jsonObject(with: reply) as? [String: Any] else {
            throw CocoaError(.coderReadCorrupt)
        }
        return response
    }

    /// Machine name prefix of a `herdr-core` address (`"box/t7"` -> `"box"`, `"t7"` -> nil).
    static func machineOf(_ address: String) -> String? {
        let parts = address.split(separator: "/", maxSplits: 1)
        return parts.count == 2 ? String(parts[0]) : nil
    }

    /// Inspects a `herdr-app ls` payload: whether `address` already has a pane,
    /// and the best existing space id for its machine (if any, plus whether it is active).
    static func planFromWorld(_ world: [String: Any], address: String, folder: String?) -> (hasPane: Bool, spaceId: String?, spaceActive: Bool) {
        let targetMachine = machineOf(address)
        let spaces = world["spaces"] as? [[String: Any]] ?? []
        var hasPane = false
        var activeMatch: String?
        var folderMatch: String?
        var firstMatch: String?

        for space in spaces {
            let id = space["id"] as? String
            let machine = (space["machine"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            let active = space["active"] as? Bool == true
            if machine == targetMachine, let id {
                if active { activeMatch = id }
                if let f = folder, !f.isEmpty, (space["folder"] as? String) == f, folderMatch == nil {
                    folderMatch = id
                }
                if firstMatch == nil { firstMatch = id }
            }
            for tab in space["tabs"] as? [[String: Any]] ?? [] {
                for term in tab["terminals"] as? [[String: Any]] ?? [] {
                    if (term["terminal"] as? String) == address {
                        hasPane = true
                    }
                }
            }
        }

        if let id = activeMatch { return (hasPane, id, true) }
        if let id = folderMatch { return (hasPane, id, false) }
        return (hasPane, firstMatch, false)
    }

    /// Focuses or adopts `address` in a running `herdr-app` window and raises it.
    /// Returns false if `herdr-app` is not running or cannot display the terminal.
    static func open(terminal address: String, folder: String? = nil, socket: String? = nil) -> Bool {
        let sock = socket ?? socketPath(HerdrCore.environment())
        guard let world = try? send(["ls": true], socket: sock, timeout: 2) else { return false }
        let plan = planFromWorld(world, address: address, folder: folder)

        var shown = false
        if plan.hasPane {
            if let r = try? send(["do": "pane.focus", "args": ["terminal": address]], socket: sock, timeout: 3),
               r["error"] == nil {
                shown = true
            }
        }
        if !shown, let spaceId = plan.spaceId {
            var spaceReady = plan.spaceActive
            if !spaceReady {
                if let r = try? send(["do": "space.select", "args": ["id": spaceId]], socket: sock, timeout: 3),
                   r["error"] == nil {
                    spaceReady = true
                }
            }
            if spaceReady,
               let r = try? send(["do": "terminal.keep", "args": ["terminal": address, "place": "tab"]], socket: sock, timeout: 4),
               r["error"] == nil {
                shown = true
            }
        }
        if !shown {
            if let r = try? send(["do": "terminal.peek", "args": ["terminal": address]], socket: sock, timeout: 3),
               r["error"] == nil {
                shown = true
            } else if let r = try? send(["do": "agent.focus", "args": ["terminal": address]], socket: sock, timeout: 3),
                      r["error"] == nil {
                shown = true
            }
        }
        guard shown else { return false }
        _ = try? send(["raise": true], socket: sock, timeout: 2)
        return true
    }

    /// Launches `herdr-app` if it is installed but not yet serving its socket,
    /// then waits briefly for the socket to answer.
    private static func launchAndWait(socket sock: String) -> Bool {
        if (try? send(["status": true], socket: sock, timeout: 1)) != nil { return true }
        if let app = appURL() {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-a", app.path]
            try? p.run()
        } else if let bin = binary() {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: bin)
            p.environment = HerdrCore.environment()
            p.standardInput = FileHandle.nullDevice
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            try? p.run()
        } else {
            return false
        }
        for _ in 0..<20 {
            usleep(150_000)
            if (try? send(["status": true], socket: sock, timeout: 1)) != nil { return true }
        }
        return false
    }

    /// Async wrapper for opening a `herdr-core` terminal in `herdr-app`.
    /// When `launch` is true (explicit "Open in herdr-app"), starts `herdr-app` if needed.
    static func openAsync(terminal address: String, folder: String? = nil, launch: Bool = false) async -> Bool {
        let sock = socketPath(HerdrCore.environment())
        return await Blocking.run {
            if launch && !launchAndWait(socket: sock) { return false }
            return open(terminal: address, folder: folder, socket: sock)
        }
    }
}
