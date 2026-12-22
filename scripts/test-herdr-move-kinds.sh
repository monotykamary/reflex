#!/bin/sh
# Regression: HerdrMove allows same-machine resume-by-id for agy (and opencode/amp)
# matching daemon/native/src/terminal.rs's resumeArgs, while keeping cross-machine moves
# restricted to kinds supported by the Rust session transfer command.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

python3 - "$root" "$work" <<'PY'
from pathlib import Path
import sys

root, work = map(Path, sys.argv[1:])
src = (root / "app/Sources/Reflex/HerdrMove.swift").read_text()

start = "    enum Readiness: Equatable {"
end = "\n    func refresh()"
assert start in src and end in src
snippet = src.split(start, 1)[1].split(end, 1)[0]

(work / "main.swift").write_text(f"""
import Foundation

enum Boat {{
    static func name(_ m: String) -> String {{ m.isEmpty ? "." : m }}
}}
enum HerdrCore {{
    static func isCore(_ pane: String) -> Bool {{ pane.hasPrefix("core:") }}
}}
struct AgentInfo {{
    let pane: String
    let kind: String
    let session: String
    let machine: String
    let status: String
    var remote: Bool {{ !machine.isEmpty }}
}}

final class HerdrMove {{
    var reachable: Set<String> = []
{start}{snippet}
}}

func check(_ cond: Bool, _ msg: String) {{
    if !cond {{ fputs("FAIL: \\(msg)\\n", stderr); exit(1) }}
}}

let m = HerdrMove()
let agyWithId = AgentInfo(pane: "p1", kind: "agy", session: "conv-123", machine: "", status: "idle")
let agyNoId = AgentInfo(pane: "p2", kind: "agy", session: "", machine: "", status: "idle")
let claudeWithId = AgentInfo(pane: "p3", kind: "claude", session: "s-1", machine: "", status: "idle")
let unknownWithId = AgentInfo(pane: "p4", kind: "unknown", session: "g-1", machine: "", status: "idle")

check(m.readiness(agyWithId) == .ready, "same-machine agy with session id must be ready")
check(m.readiness(agyNoId) == .noSession, "same-machine agy without session id must report noSession, not kind")
check(m.readiness(agyWithId, to: "studio-mac") == .kind, "cross-machine agy stays gated on crossMachineKinds")
check(m.readiness(claudeWithId, to: "studio-mac") == .ready, "cross-machine claude remains ready")
check(m.readiness(unknownWithId) == .kind, "unsupported kind still reports .kind")
print("PASS herdr-move agy resume")
""")
PY

swiftc -swift-version 5 "$root/app/Sources/ReflexShared/HarnessCapabilities.generated.swift" "$work/main.swift" -o "$work/test"
"$work/test"
