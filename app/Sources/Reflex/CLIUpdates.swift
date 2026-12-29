import Foundation

/// Pure helpers for inspecting, checking, and updating external CLIs
/// (`herdr-core`, `herdr`, `jev-fabric`, `gcloud`, `boat`, `instabox`, `voxl`).
enum CLIUpdates {
    static var boatArch: String {
        #if arch(arm64)
        return "arm64"
        #else
        return "x64"
        #endif
    }

    static func parseSemver(_ text: String) -> String? {
        text.firstMatch(of: #/\d+\.\d+\.\d+/#).map { String($0.output) }
    }

    static func isOlder(_ a: String, than b: String) -> Bool {
        a.compare(b, options: .numeric) == .orderedAscending
    }

    /// Parses a release metadata document containing `"version": "x.y.z"`.
    static func parseReleaseJSON(_ data: Data) -> String? {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let v = json["version"] as? String,
              v.wholeMatch(of: #/\d+\.\d+\.\d+/#) != nil else { return nil }
        return v
    }

    /// Cargo's sparse index contains one JSON record per release, including withdrawn builds.
    static func voxlRelease(_ data: Data) -> String? {
        struct Record: Decodable { let vers: String; let yanked: Bool }
        let decoder = JSONDecoder()
        return data.split(separator: 10).compactMap { line -> String? in
            guard let entry = try? decoder.decode(Record.self, from: Data(line)),
                  !entry.yanked, entry.vers.wholeMatch(of: #/\d+\.\d+\.\d+/#) != nil else { return nil }
            return entry.vers
        }.max { isOlder($0, than: $1) }
    }

    static func instaboxReleaseURL(env: [String: String] = ProcessInfo.processInfo.environment) -> URL? {
        let raw = (env["INSTABOX_NPM_REGISTRY"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let base = (raw.isEmpty ? "https://registry.npmjs.org" : raw).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: "\(base)/instabox/latest")
    }

    /// Resolves `boat`'s release-check URL from `BOAT_API_URL`,
    /// `${XDG_CONFIG_HOME:-~/.config}/ascii/boat/config.json`, or the prod default.
    static func boatReleaseURL(
        env: [String: String] = ProcessInfo.processInfo.environment,
        home: String = NSHomeDirectory(),
        arch: String = boatArch
    ) -> URL? {
        var apiURL = "https://boat.dev"
        var channel = "prod"

        let xdg = (env["XDG_CONFIG_HOME"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let configBase = xdg.isEmpty ? home + "/.config" : xdg
        let configPath = configBase + "/ascii/boat/config.json"
        if let data = try? Data(contentsOf: URL(fileURLWithPath: configPath)),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let configured = json["api_url"] as? String {
                let trimmed = configured.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { apiURL = trimmed }
            }
            if let configured = json["channel"] as? String {
                let trimmed = configured.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { channel = trimmed }
            }
        }

        if let envAPI = env["BOAT_API_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines), !envAPI.isEmpty {
            apiURL = envAPI
        }

        let base = apiURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        var comps = URLComponents(string: "\(base)/api/boat/cli/version")
        comps?.queryItems = [
            URLQueryItem(name: "platform", value: "darwin-\(arch)"),
            URLQueryItem(name: "channel", value: channel),
        ]
        return comps?.url
    }

    /// Extracts a concise, human-readable error line from a failed CLI invocation.
    /// Prefers stderr; falls back to stdout (e.g. `boat self-update` emits JSONL
    /// error objects on stdout when non-interactive) and unwraps JSON error payloads.
    static func extractFailureMessage(stderr: String, stdout: String, status: Int32) -> String {
        if let msg = lastMeaningfulLine(stderr) { return msg }
        if let msg = lastMeaningfulLine(stdout) { return msg }
        return "it stopped with status \(status)."
    }

    private static func lastMeaningfulLine(_ text: String) -> String? {
        let plain = text.replacingOccurrences(of: "\u{1B}\\[[0-9;]*[A-Za-z]", with: "", options: .regularExpression)
        let marks = CharacterSet.whitespaces.union(CharacterSet(charactersIn: "✗!>"))
        guard let raw = plain.split(separator: "\n")
            .map({ $0.trimmingCharacters(in: marks) })
            .last(where: { !$0.isEmpty }) else { return nil }
        let unwrapped = unwrapJSONError(raw) ?? raw
        return String(unwrapped.prefix(160))
    }

    private static func unwrapJSONError(_ line: String) -> String? {
        guard line.first == "{", line.last == "}",
              let data = line.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if let err = json["error"] as? String, !err.isEmpty { return err }
        if let errObj = json["error"] as? [String: Any],
           let msg = errObj["message"] as? String, !msg.isEmpty { return msg }
        if let msg = json["message"] as? String, !msg.isEmpty { return msg }
        return nil
    }

    static func readVersion(of path: String, args: [String] = ["--", "--version"], env: [String: String]? = nil) -> String? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        let out = Pipe()
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        if let env { p.environment = env }
        guard (try? p.run()) != nil else { return nil }
        let said = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        p.waitUntilExit()
        return parseSemver(said)
    }

    /// Runs a shell command with concurrent stdout/stderr draining to avoid pipe
    /// deadlocks, returning a concise error string on non-zero exit or `nil` on success.
    static func runCommand(_ command: String, env: [String: String], timeout: TimeInterval = 180) -> String? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", command]
        p.environment = env
        p.standardInput = FileHandle.nullDevice
        let out = Pipe()
        let err = Pipe()
        p.standardOutput = out
        p.standardError = err
        do {
            try p.run()
            // An installer or updater that hangs (no network) is stopped, not waited on forever.
            let deadline = DispatchWorkItem { if p.isRunning { p.terminate() } }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: deadline)
            var outData = Data()
            var errData = Data()
            let group = DispatchGroup()
            group.enter()
            DispatchQueue.global().async {
                outData = out.fileHandleForReading.readDataToEndOfFile()
                group.leave()
            }
            group.enter()
            DispatchQueue.global().async {
                errData = err.fileHandleForReading.readDataToEndOfFile()
                group.leave()
            }
            p.waitUntilExit()
            deadline.cancel()
            group.wait()
            if p.terminationStatus != 0 {
                let errStr = String(data: errData, encoding: .utf8) ?? ""
                let outStr = String(data: outData, encoding: .utf8) ?? ""
                return extractFailureMessage(stderr: errStr, stdout: outStr, status: p.terminationStatus)
            }
            return nil
        } catch {
            return error.localizedDescription
        }
    }
}
