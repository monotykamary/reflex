#!/bin/sh
# Regression tests for CLI update detection and execution helpers (instabox, boat, etc.).
# Compiles the real CLIUpdates.swift against disposable stand-in binaries; touches no user state.
set -eu
cd "$(dirname "$0")/.."

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cat > "$tmp/main.swift" <<'EOF'
import Foundation

func check(_ cond: Bool, _ msg: String) {
    if cond {
        print("PASS \(msg)")
    } else {
        fputs("FAIL \(msg)\n", stderr)
        exit(1)
    }
}

func writeExecutable(_ path: String, _ content: String) throws {
    try content.write(toFile: path, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: path)
}

@main
struct CLIUpdatesTests {
    static func main() throws {
        // 1. Semver parsing & numeric comparison
        check(CLIUpdates.parseSemver("instabox 0.8.520+0f5f035c9\n") == "0.8.520", "parse instabox build-metadata version")
        let index = Data("""
        {"vers":"0.4.1","yanked":false}
        {"vers":"0.4.0","yanked":false}
        {"vers":"0.4.2","yanked":true}
        {"vers":"0.5.0-beta","yanked":false}
        """.utf8)
        check(CLIUpdates.voxlRelease(index) == "0.4.1", "latest stable available voxl")
        check(CLIUpdates.voxlRelease(Data("bad".utf8)) == nil, "invalid crate response")
        check(CLIUpdates.parseSemver("boat 1.0.112\n") == "1.0.112", "parse boat version")
        check(CLIUpdates.parseSemver("dev build") == nil, "ignore non-semver output")

        check(CLIUpdates.isOlder("0.8.520", than: "0.8.521"), "0.8.520 < 0.8.521")
        check(CLIUpdates.isOlder("0.8.9", than: "0.8.10"), "numeric comparison: 0.8.9 < 0.8.10")
        check(CLIUpdates.isOlder("1.0.112", than: "1.0.113"), "1.0.112 < 1.0.113")
        check(!CLIUpdates.isOlder("1.0.113", than: "1.0.113"), "equal versions are not older")
        check(!CLIUpdates.isOlder("1.0.114", than: "1.0.113"), "newer version is not older")

        // 2. Release JSON parsing
        let boatPayload = Data(#"{"requestedChannel":"prod","channel":"prod","platform":"darwin-arm64","current":"","version":"1.0.113","tag":"boat-cli-v1.0.113"}"#.utf8)
        check(CLIUpdates.parseReleaseJSON(boatPayload) == "1.0.113", "parse boat /api/boat/cli/version response")
        let instaboxPayload = Data(#"{"name":"instabox","version":"0.8.521"}"#.utf8)
        check(CLIUpdates.parseReleaseJSON(instaboxPayload) == "0.8.521", "parse npm instabox/latest response")
        check(CLIUpdates.parseReleaseJSON(Data(#"{"version":"1.0.113-rc.1"}"#.utf8)) == nil, "ignore prerelease tag")
        check(CLIUpdates.parseReleaseJSON(Data(#"{"error":"unauthorized"}"#.utf8)) == nil, "ignore missing version")

        // 3. Release URL resolution
        check(CLIUpdates.instaboxReleaseURL(env: [:])?.absoluteString == "https://registry.npmjs.org/instabox/latest",
              "default instabox npm registry URL")
        check(CLIUpdates.instaboxReleaseURL(env: ["INSTABOX_NPM_REGISTRY": "https://mirror.example.com/"])?.absoluteString == "https://mirror.example.com/instabox/latest",
              "custom INSTABOX_NPM_REGISTRY URL")

        let fakeHome = FileManager.default.temporaryDirectory.appendingPathComponent("boat-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: fakeHome, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: fakeHome) }

        check(
            CLIUpdates.boatReleaseURL(env: [:], home: fakeHome.path, arch: "arm64")?.absoluteString
                == "https://boat.dev/api/boat/cli/version?platform=darwin-arm64&channel=prod",
            "default boat arm64 prod URL"
        )
        check(
            CLIUpdates.boatReleaseURL(env: [:], home: fakeHome.path, arch: "x64")?.absoluteString
                == "https://boat.dev/api/boat/cli/version?platform=darwin-x64&channel=prod",
            "default boat x64 prod URL"
        )

        let cfgDir = fakeHome.appendingPathComponent("xdg/ascii/boat", isDirectory: true)
        try FileManager.default.createDirectory(at: cfgDir, withIntermediateDirectories: true)
        try #"{"api_url":"https://staging.boat.dev/","channel":"staging"}"#
            .write(to: cfgDir.appendingPathComponent("config.json"), atomically: true, encoding: .utf8)
        check(
            CLIUpdates.boatReleaseURL(env: ["XDG_CONFIG_HOME": fakeHome.appendingPathComponent("xdg").path], home: fakeHome.path, arch: "arm64")?.absoluteString
                == "https://staging.boat.dev/api/boat/cli/version?platform=darwin-arm64&channel=staging",
            "boat config.json overrides api_url and channel"
        )
        check(
            CLIUpdates.boatReleaseURL(env: ["XDG_CONFIG_HOME": fakeHome.appendingPathComponent("xdg").path, "BOAT_API_URL": "https://custom.boat.dev"], home: fakeHome.path, arch: "arm64")?.absoluteString
                == "https://custom.boat.dev/api/boat/cli/version?platform=darwin-arm64&channel=staging",
            "BOAT_API_URL overrides api_url while preserving configured channel"
        )

        // 4. Failure message extraction (stderr, ANSI stripping, stdout JSONL fallback)
        check(
            CLIUpdates.extractFailureMessage(stderr: "\u{1B}[31m✗ permission denied\u{1B}[0m\n", stdout: "", status: 1) == "permission denied",
            "strip ANSI and error markers from stderr"
        )
        check(
            CLIUpdates.extractFailureMessage(
                stderr: "",
                stdout: #"{"error":"tcp connect error: Connection refused","event":"error"}"# + "\n",
                status: 1
            ) == "tcp connect error: Connection refused",
            "unwrap boat self-update JSON error from stdout when stderr is empty"
        )
        check(
            CLIUpdates.extractFailureMessage(
                stderr: "",
                stdout: #"{"error":{"code":"network","message":"registry unreachable"}}"# + "\n",
                status: 1
            ) == "registry unreachable",
            "unwrap nested JSON error message from stdout"
        )
        check(
            CLIUpdates.extractFailureMessage(stderr: "   \n", stdout: "", status: 42) == "it stopped with status 42.",
            "fallback to exit status when output is empty"
        )

        // 5. Subprocess stand-in instabox & boat update flows
        let binDir = fakeHome.appendingPathComponent("bin", isDirectory: true)
        try FileManager.default.createDirectory(at: binDir, withIntermediateDirectories: true)

        let instaboxVerFile = fakeHome.appendingPathComponent("instabox.ver").path
        try "0.8.520+0f5f035c9\n".write(toFile: instaboxVerFile, atomically: true, encoding: .utf8)
        let instaboxBin = binDir.appendingPathComponent("instabox").path
        try writeExecutable(instaboxBin, """
        #!/bin/sh
        if [ "$1" = "version" ]; then
          [ "${INSTABOX_NO_UPDATE_CHECK:-}" = "1" ] || { echo "missing INSTABOX_NO_UPDATE_CHECK" >&2; exit 9; }
          printf 'instabox %s\\n' "$(cat '\(instaboxVerFile)')"
          exit 0
        fi
        if [ "$1" = "update" ]; then
          printf '0.8.521+abcdef012\\n' > '\(instaboxVerFile)'
          exit 0
        fi
        exit 2
        """)

        let ibBefore = CLIUpdates.readVersion(of: instaboxBin, args: ["version"], env: ["INSTABOX_NO_UPDATE_CHECK": "1", "INSTABOX_NO_TELEMETRY": "1"])
        check(ibBefore == "0.8.520", "readVersion reads stand-in instabox 0.8.520")
        let ibErr = CLIUpdates.runCommand("'\(instaboxBin)' update", env: ["PATH": "/usr/bin:/bin"])
        check(ibErr == nil, "runCommand succeeds for stand-in instabox update")
        let ibAfter = CLIUpdates.readVersion(of: instaboxBin, args: ["version"], env: ["INSTABOX_NO_UPDATE_CHECK": "1", "INSTABOX_NO_TELEMETRY": "1"])
        check(ibAfter == "0.8.521", "stand-in instabox updated to 0.8.521")

        let boatVerFile = fakeHome.appendingPathComponent("boat.ver").path
        try "1.0.112\n".write(toFile: boatVerFile, atomically: true, encoding: .utf8)
        let boatBin = binDir.appendingPathComponent("boat").path
        try writeExecutable(boatBin, """
        #!/bin/sh
        if [ "$1" = "--no-update" ] && [ "$2" = "--version" ]; then
          [ "${BOAT_NO_UPDATE:-}" = "1" ] || { echo "missing BOAT_NO_UPDATE" >&2; exit 9; }
          printf 'boat %s\\n' "$(cat '\(boatVerFile)')"
          exit 0
        fi
        if [ "$1" = "self-update" ]; then
          if [ -n "${BOAT_NO_UPDATE:-}" ]; then
            printf '{"error":"BOAT_NO_UPDATE was still set","event":"error"}\\n'
            exit 1
          fi
          if [ "${FAIL_BOAT:-}" = "1" ]; then
            printf '{"error":"download checksum mismatch","event":"error"}\\n'
            exit 1
          fi
          printf '1.0.113\\n' > '\(boatVerFile)'
          exit 0
        fi
        exit 2
        """)

        let btBefore = CLIUpdates.readVersion(of: boatBin, args: ["--no-update", "--version"], env: ["BOAT_NO_UPDATE": "1"])
        check(btBefore == "1.0.112", "readVersion reads stand-in boat 1.0.112")

        let btFail = CLIUpdates.runCommand("unset BOAT_NO_UPDATE; '\(boatBin)' self-update", env: ["PATH": "/usr/bin:/bin", "BOAT_NO_UPDATE": "1", "FAIL_BOAT": "1"])
        check(btFail == "download checksum mismatch", "runCommand extracts boat self-update JSON error from stdout")

        let btErr = CLIUpdates.runCommand("unset BOAT_NO_UPDATE; '\(boatBin)' self-update", env: ["PATH": "/usr/bin:/bin", "BOAT_NO_UPDATE": "1"])
        check(btErr == nil, "runCommand unsets BOAT_NO_UPDATE and succeeds for stand-in boat self-update")
        let btAfter = CLIUpdates.readVersion(of: boatBin, args: ["--no-update", "--version"], env: ["BOAT_NO_UPDATE": "1"])
        check(btAfter == "1.0.113", "stand-in boat updated to 1.0.113")

        // 6. Concurrent stdout + stderr draining (>128KB on both pipes never deadlocks)
        let bigErr = CLIUpdates.runCommand(
            "python3 -c 'import sys; sys.stdout.write(\"a\"*131072); sys.stderr.write(\"b\"*131072 + \"\\nfinal err\\n\"); sys.exit(1)'",
            env: ["PATH": "/usr/bin:/bin"],
            timeout: 15
        )
        check(bigErr == "final err", "concurrent stdout/stderr drain handles >128KB without deadlock")

        print("CLI updates: all checks passed")
    }
}
EOF

swiftc -swift-version 5 -parse-as-library \
  app/Sources/Reflex/CLIUpdates.swift \
  "$tmp/main.swift" \
  -o "$tmp/cli-updates"

"$tmp/cli-updates"
