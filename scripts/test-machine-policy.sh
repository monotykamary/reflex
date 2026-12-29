#!/bin/sh
# Speak the same Codable protocol as the app. No command may run before the
# pause barrier is acknowledged. Close the pipe at that point for isolation.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cat > "$work/main.swift" <<'SWIFT'
import Foundation
import Darwin
alarm(15)
let p = Process(), input = Pipe(), output = Pipe()
p.executableURL = URL(fileURLWithPath: CommandLine.arguments[1])
p.arguments = ["supervise"]
p.standardInput = input
p.standardOutput = output
try p.run()
func send(_ message: MachineInput) throws {
    try input.fileHandleForWriting.write(contentsOf: JSONEncoder().encode(message) + Data([10]))
}
func expect(_ kind: String) throws -> MachineEffect {
    var data = Data()
    while let byte = try output.fileHandleForReading.read(upToCount: 1)?.first, byte != 10 { data.append(byte) }
    let e = try JSONDecoder().decode(MachineEffect.self, from: data)
    precondition(e.kind == kind)
    return e
}
let m = "lane-test"
let sample = MachineSample(name: m, gcp: false, instabox: true, owner: true, ownerAround: false,
                           state: "connected", panes: [], agents: [], resumeArgs: [])
_ = try expect("sample")
try send(MachineInput(kind: "pause", name: m, samples: [sample]))
let pause = try expect("pause")
precondition(pause.name == m && pause.token != nil)
try send(MachineInput(kind: "ready", name: m, token: -1))
try send(MachineInput(kind: "resume", name: m))
_ = try expect("rejected")
try send(MachineInput(kind: "wake"))
_ = try expect("sample")
try input.fileHandleForWriting.close()
p.waitUntilExit()
precondition(p.terminationStatus == 0)
print("Supervisor bridge passed")
SWIFT
swiftc app/Sources/Reflex/MachineBridge.generated.swift "$work/main.swift" -o "$work/check"
HOME="$work" REFLEX_DATA="$work/data" "$work/check" "${REFLEX_HELPER:-$PWD/build/reflex-helper}"
