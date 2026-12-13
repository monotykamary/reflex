#!/bin/sh
# Regression: remote SSH commands execute under POSIX sh even when the remote
# login shell is fish (non-POSIX). Extracts the real command builders from
# Machines.swift, MachineSetup.swift, Attachments.swift, and RemoteIndex.swift
# and runs them through /bin/sh and (when installed) fish.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

python3 - "$root" "$work" <<'PY'
from pathlib import Path
import re, sys

root, work = map(Path, sys.argv[1:])

def extract_func(path: Path, signature: str) -> str:
    text = path.read_text()
    idx = text.find(signature)
    assert idx != -1, f"Missing {signature} in {path}"
    brace = text.find("{", idx)
    assert brace != -1
    depth = 0
    end = brace
    for i in range(brace, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    return text[idx:end]

src = root / "app/Sources/Reflex"
parts = [
    "import Foundation\n",
    "enum Machines {\n    " + extract_func(src / "Machines.swift", "static func remoteSocketsCommand(session: String) -> String") + "\n}\n",
    "enum MachineSetup {\n    " + extract_func(src / "MachineSetup.swift", "nonisolated static func probeCommand(core: Bool) -> String") + "\n}\n",
    "enum Attachments {\n    " + extract_func(src / "Attachments.swift", "static func uploadCommand(_ name: String) -> String") + "\n}\n",
    "enum RemoteIndex {\n    " + extract_func(src / "RemoteIndex.swift", "static func sshArgument(") + "\n    " + extract_func(src / "RemoteIndex.swift", "static func sshCommand(_ command: String) -> String") + "\n}\n",
    r'''
let outDir = URL(fileURLWithPath: ProcessInfo.processInfo.environment["SSH_TEST_OUT"]!)
let cmds: [String: String] = [
    "remote_default": Machines.remoteSocketsCommand(session: "default"),
    "remote_named": Machines.remoteSocketsCommand(session: "work"),
    "remote_special": Machines.remoteSocketsCommand(session: #"a'b\c"#),
    "probe_core": MachineSetup.probeCommand(core: true),
    "probe_herdr": MachineSetup.probeCommand(core: false),
    "upload": Attachments.uploadCommand("image-1234abcd.png"),
    "ssh_sessions": RemoteIndex.sshCommand(#"f=$(mktemp "${TMPDIR:-/tmp}/reflex.XXXXXX"); cat > "$f"; sh "$f" "$f"; rm -f "$f""#),
    "ssh_special": RemoteIndex.sshCommand(#"printf '%s\n' "a'b\c""#),
]
let data = try JSONSerialization.data(withJSONObject: cmds, options: [.sortedKeys])
try data.write(to: outDir.appendingPathComponent("cmds.json"))
''',
]
(work / "main.swift").write_text("\n".join(parts))
PY

swiftc -swift-version 5 "$work/main.swift" -o "$work/gen"
SSH_TEST_OUT="$work" "$work/gen"

python3 - "$work" <<'PY'
import json, os, pathlib, shutil, subprocess, sys

work = pathlib.Path(sys.argv[1])
cmds = json.loads((work / "cmds.json").read_text())

# Fake bin with herdr and herdr-core in ~/.local/bin and /opt/homebrew/bin-style dir
fake_home = work / "home"
fake_bin = fake_home / ".local/bin"
fake_bin.mkdir(parents=True)
(fake_bin / "herdr").write_text('#!/bin/sh\necho \'{"socket":"/tmp/herdr.sock"}\'\n')
(fake_bin / "herdr").chmod(0o755)
(fake_bin / "herdr-core").write_text('#!/bin/sh\nexit 0\n')
(fake_bin / "herdr-core").chmod(0o755)

shells = ["/bin/sh"]
for candidate in [shutil.which("fish"), "/opt/homebrew/bin/fish", "/usr/local/bin/fish"]:
    if candidate and os.path.exists(candidate) and candidate not in shells:
        shells.append(candidate)

env = {
    "HOME": str(fake_home),
    "PATH": "/usr/bin:/bin",
    "TMPDIR": str(work / "tmp"),
}
(work / "tmp").mkdir()

for sh in shells:
    def run_cmd(cmd, stdin=b""):
        r = subprocess.run([sh, "-c", cmd], input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        assert r.returncode == 0, f"{sh} failed on {cmd!r}: rc={r.returncode} stderr={r.stderr.decode()!r}"
        return r.stdout.decode()

    assert '"socket"' in run_cmd(cmds["remote_default"]), sh
    assert '"socket"' in run_cmd(cmds["remote_named"]), sh
    assert '"socket"' in run_cmd(cmds["remote_special"]), sh
    assert run_cmd(cmds["probe_core"]).strip() == "herdr-yes", sh
    assert run_cmd(cmds["probe_herdr"]).strip() == "herdr-yes", sh
    uploaded = run_cmd(cmds["upload"], stdin=b"hello-img").strip()
    assert pathlib.Path(uploaded).read_bytes() == b"hello-img", sh
    assert run_cmd(cmds["ssh_sessions"], stdin=b"echo ok-session\n").strip() == "ok-session", sh
    assert run_cmd(cmds["ssh_special"]).strip() == "a'b\\c", sh
    print(f"PASS ({sh})")
PY
