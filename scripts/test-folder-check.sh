#!/bin/sh
# Use a disposable HOME. Never inspect the developer's protected folders.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cat >"$work/main.swift" <<'SWIFT'
import Foundation
let bundled = URL(fileURLWithPath: "/tmp/Herdr Core.app/Contents/MacOS/herdr-core")
precondition(FolderCheck.target(bundled).path == "/tmp/Herdr Core.app")
let standalone = URL(fileURLWithPath: "/tmp/bin/herdr-core")
precondition(FolderCheck.target(standalone) == standalone)
precondition(FolderCheck.pane.hasSuffix("?Privacy_FilesAndFolders"))
let root = URL(fileURLWithPath: CommandLine.arguments[1])
func check() throws -> FolderCheck {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/bin/sh")
    task.arguments = ["-c", FolderCheck.probe]
    task.environment = ["HOME":root.path]
    let pipe = Pipe()
    task.standardOutput = pipe
    try task.run()
    task.waitUntilExit()
    let out = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    precondition(!out.contains("private-test-filename"))
    precondition(FolderCheck(code: 1, output: out) == nil)
    precondition(FolderCheck(code: 0, output: out + out) == nil)
    precondition(FolderCheck(code: 0, output: "reflex-folder Desktop readable") == nil)
    return FolderCheck(code: task.terminationStatus, output: out)!
}
let fm = FileManager.default
let empty = try check()
precondition(!empty.complete && empty.results.values.allSatisfy { $0 == .missing })
for name in FolderCheck.folders {
    let url = root.appendingPathComponent(name)
    try fm.createDirectory(at: url, withIntermediateDirectories: true)
    try Data().write(to: url.appendingPathComponent("private-test-filename"))
}
let full = try check()
precondition(full.complete)
if getuid() != 0 {
    let restricted = root.appendingPathComponent("Documents").path
    try fm.setAttributes([.posixPermissions: 0], ofItemAtPath: restricted)
    defer { try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: restricted) }
    let partial = try check()
    precondition(!partial.complete && partial.results["Documents"] == .unavailable)
    precondition(partial.results["Downloads"] == .readable && partial.results["Desktop"] == .readable)
}
print("Folder probe, privacy route and helper identity checks passed")
SWIFT
swiftc "$root/app/Sources/Reflex/FolderCheck.swift" "$work/main.swift" -o "$work/test"
"$work/test" "$work/home with spaces"
