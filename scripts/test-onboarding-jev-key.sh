#!/bin/sh
# Regression: Onboarding's Jev API key field distinguishes saved vs unsaved
# Keychain state instead of reverting to "Paste a TypeSafe API key".
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

python3 - "$root" "$work" <<'PY'
from pathlib import Path
import sys

root, work = map(Path, sys.argv[1:])
src = (root / "app/Sources/Reflex/Onboarding.swift").read_text()
sig = "nonisolated static func keyFieldPrompt(hasKey: Bool, provider: String) -> String {"
idx = src.find(sig)
assert idx != -1
end = src.find("}", idx) + 1
fn = src[idx:end]

(work / "main.swift").write_text(f"""
import Foundation

enum Onboarding {{
    {fn}
}}

func check(_ cond: Bool, _ msg: String) {{
    if !cond {{ fputs("FAIL: \\(msg)\\n", stderr); exit(1) }}
}}

check(Onboarding.keyFieldPrompt(hasKey: false, provider: "TypeSafe") == "Paste a TypeSafe API key", "unsaved prompt")
check(Onboarding.keyFieldPrompt(hasKey: true, provider: "Other").contains("Replace saved Other"), "saved prompt should indicate key is saved")
print("PASS onboarding Jev key feedback")
""")
PY

swiftc -swift-version 5 "$work/main.swift" -o "$work/test"
"$work/test"
