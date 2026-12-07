#!/bin/sh
# Regression: Onboarding.blackHoleInstallCommand generates valid sh and valid
# AppleScript that executes cleanly via /usr/bin/osascript (catching -2741
# quoting bugs where Swift """ unescaped \" before /bin/sh ran).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

python3 - "$root" "$work" <<'PY'
from pathlib import Path
import sys

root, work = map(Path, sys.argv[1:])
src = (root / "app/Sources/Reflex/Onboarding.swift").read_text()
sig = "nonisolated static func blackHoleInstallCommand("
idx = src.find(sig)
assert idx != -1
brace = src.find("{", idx)
depth = 0
end = brace
for i in range(brace, len(src)):
    if src[i] == "{":
        depth += 1
    elif src[i] == "}":
        depth -= 1
        if depth == 0:
            end = i + 1
            break
fn = src[idx:end]

(work / "main.swift").write_text(f"""
import Foundation

enum Onboarding {{
    {fn}
}}

let cmd = Onboarding.blackHoleInstallCommand(pkgURL: "https://example.invalid/BlackHole.pkg", expectedSHA: "deadbeef")
try cmd.write(toFile: ProcessInfo.processInfo.environment["BH_CMD"]!, atomically: true, encoding: .utf8)
""")
PY

swiftc -swift-version 5 "$work/main.swift" -o "$work/gen"
BH_CMD="$work/install.sh" "$work/gen"

# 1. Generated shell script must parse cleanly under /bin/sh -n
/bin/sh -n "$work/install.sh"

# 2. Run the exact osascript line via /bin/sh with a stubbed TMP/run.sh and
#    non-privileged do shell script so /usr/bin/osascript parses and executes it.
python3 - "$work" <<'PY'
import pathlib, subprocess, sys

work = pathlib.Path(sys.argv[1])
cmd = (work / "install.sh").read_text()

tmp_dir = work / "dir with spaces"
tmp_dir.mkdir()
run_sh = tmp_dir / "run.sh"
run_sh.write_text('#!/bin/sh\nprintf "RAN:%s\\n" "$1"\n')
run_sh.chmod(0o755)
pkg = tmp_dir / "BlackHole2ch-0.7.1.pkg"
pkg.write_text("pkg")

lines = cmd.splitlines()
idx = next(i for i, l in enumerate(lines) if "/usr/bin/osascript" in l)
osa_lines = "\n".join(lines[idx:-1]).replace(" with administrator privileges", "")
snippet = f'TMP="{tmp_dir}"\nPKG="{pkg}"\n' + osa_lines
r = subprocess.run(["/bin/sh", "-eu", "-c", snippet], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
assert r.returncode == 0, f"osascript failed (rc={r.returncode}): {r.stderr.decode()}"
assert r.stdout.decode().strip() == f"RAN:{pkg}", f"unexpected output: {r.stdout.decode()!r}"
print("PASS blackhole osascript quoting")
PY
