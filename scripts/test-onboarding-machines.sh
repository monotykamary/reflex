#!/bin/sh
# Regression: Onboarding's "Other Macs" step displays herdr-core machines when
# usesCore is enabled, deduplicates legacy herdr rows by name, and surfaces
# `.down(why)` errors instead of showing "connecting to ..." forever.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

python3 - "$root" "$work" <<'PY'
from pathlib import Path
import sys

root, work = map(Path, sys.argv[1:])
src = (root / "app/Sources/Reflex/Onboarding.swift").read_text()

start = "    struct MachineRowItem: Identifiable, Equatable {"
end = "\n    func next()"
assert start in src and end in src
snippet = src.split(start, 1)[1].split(end, 1)[0]

harness = f"""
import Foundation

enum MachinesModel {{
    enum Link: Equatable {{
        case connected, connecting, off
        case down(String)
    }}
    struct Row: Identifiable, Equatable {{
        let id: String
        let key: String
        let label: String
        let target: String
        let session: String
        let link: Link
    }}
}}

enum CoreMachines {{
    struct Machine: Hashable {{
        let name: String
        let target: String
        let state: String
        let why: String
        let version: String
    }}
}}

enum Onboarding {{
{start}{snippet}
}}

func check(_ cond: Bool, _ msg: String) {{
    if !cond {{
        fputs("FAIL: \\(msg)\\n", stderr)
        exit(1)
    }}
}}

// 1. Legacy .down(why) surfaces the actual error, never "connecting to ..."
let downRow = MachinesModel.Row(
    id: "1", key: "dev-box", label: "dev-box", target: "dev-box", session: "default",
    link: .down("Can't reach herdr on it over ssh (asleep, offline, or herdr isn't running).")
)
check(Onboarding.herdrMachineDetail(downRow).contains("Can't reach herdr"), "down detail should surface problem")
check(!Onboarding.herdrMachineDetail(downRow).contains("connecting"), "down detail must not say connecting")

// 2. When usesCore is true, CoreMachines are shown and deduplicate legacy rows with same key
let coreConnected = CoreMachines.Machine(name: "dev-box", target: "dev-box", state: "connected", why: "", version: "0.1.18")
let coreFailed = CoreMachines.Machine(name: "studio-mac", target: "studio-mac", state: "disconnected", why: "ssh refused", version: "0.1.19")
let legacyOnly = MachinesModel.Row(id: "3", key: "old-box", label: "old-box", target: "old-box", session: "default", link: .connecting)

let items = Onboarding.machineItems(usesCore: true, core: [coreConnected, coreFailed], herdr: [downRow, legacyOnly])
check(items.count == 3, "expected 3 deduplicated items, got \\(items.count)")
check(items[0].key == "dev-box" && items[0].ok && items[0].detail == "connected · ssh dev-box", "core connected row")
check(items[1].key == "studio-mac" && !items[1].ok && items[1].detail == "ssh refused", "core error row")
check(items[2].key == "old-box" && !items[2].ok && items[2].detail == "connecting to old-box…", "legacy connecting row")

// 3. When usesCore is false, only legacy rows are shown with real .down errors
let legacyItems = Onboarding.machineItems(usesCore: false, core: [coreConnected], herdr: [downRow])
check(legacyItems.count == 1 && !legacyItems[0].ok && legacyItems[0].detail.contains("Can't reach herdr"), "legacy-only mode")

print("PASS onboarding machines")
"""
(work / "main.swift").write_text(harness)
PY

swiftc -swift-version 5 "$work/main.swift" -o "$work/test"
"$work/test"
