#!/bin/sh
# Regression: HerdrApp Unix-socket client focuses existing panes, selects the
# matching machine space before terminal.keep for unplaced local/remote
# terminals, falls back to terminal.peek when no space exists for a machine,
# and returns false cleanly when herdr-app is not running.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

python3 - "$root" "$work" <<'PY'
from pathlib import Path
import sys

root, work = map(Path, sys.argv[1:])

# Extract UnixLine from HerdrCore.swift
hc = (root / "app/Sources/Reflex/HerdrCore.swift").read_text()
u_start = "enum UnixLine {"
idx = hc.find(u_start)
assert idx != -1
brace = hc.find("{", idx)
depth = 0
end = brace
for i in range(brace, len(hc)):
    if hc[i] == "{":
        depth += 1
    elif hc[i] == "}":
        depth -= 1
        if depth == 0:
            end = i + 1
            break
unix_line = hc[idx:end]
(work / "UnixLine.swift").write_text("import Darwin\nimport Foundation\n\n" + unix_line + "\n")

# Minimal stubs for HerdrCore + Blocking used by HerdrApp.swift
(work / "Stubs.swift").write_text("""
import Foundation

enum HerdrCore {
    static func environment() -> [String: String] { ProcessInfo.processInfo.environment }
}

enum Blocking {
    static func run<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T { work() }
}
""")

# Real HerdrApp.swift (compile-tested directly)
(work / "HerdrApp.swift").write_text((root / "app/Sources/Reflex/HerdrApp.swift").read_text())

(work / "main.swift").write_text(r'''
import Foundation

@main
struct TestRunner {
    static func check(_ cond: Bool, _ msg: String) {
        if !cond { fputs("FAIL: \(msg)\n", stderr); exit(1) }
    }

    static func main() {
        let env = ProcessInfo.processInfo.environment
        let sock = env["HERDR_APP_TEST_SOCK"]!

        // 0. socketPath resolution
        check(HerdrApp.socketPath(["HERDR_APP_HOME": "/tmp/custom"]) == "/tmp/custom/herdr-app.sock", "HERDR_APP_HOME path")
        check(HerdrApp.socketPath(["HOME": "/tmp/u", "XDG_CONFIG_HOME": "/tmp/xdg"]) == "/tmp/xdg/herdr-app/herdr-app.sock", "XDG path")
        check(HerdrApp.socketPath(["HOME": "/tmp/u"]) == "/tmp/u/.config/herdr-app/herdr-app.sock", "default path")

        // 1. Existing local pane -> pane.focus + raise
        check(HerdrApp.open(terminal: "t13p", folder: "/tmp/proj", socket: sock), "existing local pane should open")

        // 2. Unplaced local terminal while remote space is active -> space.select (folder match) + terminal.keep + raise
        check(HerdrApp.open(terminal: "t99", folder: "/tmp/proj-b", socket: sock), "unplaced local terminal should adopt")

        // 3. Unplaced remote terminal on studio-mac -> space.select (studio-mac) + terminal.keep + raise
        check(HerdrApp.open(terminal: "studio-mac/t42", folder: "/tmp/work", socket: sock), "unplaced remote terminal should adopt")

        // 4. Remote terminal on machine with no space -> terminal.peek + raise
        check(HerdrApp.open(terminal: "dev-box/t7", folder: "/tmp/other", socket: sock), "machine without space should peek")

        // 5. Missing socket -> false (fallback to Reflex window)
        check(!HerdrApp.open(terminal: "t13p", folder: nil, socket: sock + ".missing"), "missing socket must return false")

        print("SWIFT_OK")
    }
}
''')
PY

swiftc -swift-version 5 -parse-as-library \
  "$work/UnixLine.swift" "$work/Stubs.swift" "$work/HerdrApp.swift" "$work/main.swift" \
  -o "$work/test-herdr-app"

python3 - "$work" <<'PY'
import json, os, socket, subprocess, sys, threading

work = sys.argv[1]
sock_path = os.path.join(work, "herdr-app.sock")
log = []

world = {
    "spaces": [
        {
            "id": "sp-local-a",
            "name": "a",
            "folder": "/tmp/proj-a",
            "machine": None,
            "active": False,
            "tabs": [{"id": "tb1", "terminals": [{"terminal": "t13p", "pane": "p1"}]}],
        },
        {
            "id": "sp-local-b",
            "name": "b",
            "folder": "/tmp/proj-b",
            "machine": None,
            "active": False,
            "tabs": [{"id": "tb2", "terminals": []}],
        },
        {
            "id": "sp-studio",
            "name": "studio",
            "folder": "/tmp/work",
            "machine": "studio-mac",
            "active": True,
            "tabs": [{"id": "tb3", "terminals": []}],
        },
    ]
}

srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(sock_path)
srv.listen(8)
srv.settimeout(0.2)
stop = threading.Event()

def active_machine():
    for sp in world["spaces"]:
        if sp["active"]:
            return sp["machine"]
    return None

def handle(conn):
    try:
        data = b""
        while not data.endswith(b"\n"):
            chunk = conn.recv(4096)
            if not chunk:
                break
            data += chunk
        if not data:
            return
        cmd = json.loads(data.decode())
        log.append(cmd)
        if cmd.get("ls"):
            reply = world
        elif cmd.get("raise"):
            reply = {"ok": True}
        elif cmd.get("do") == "pane.focus":
            reply = {"ok": True}
        elif cmd.get("do") == "space.select":
            sid = cmd["args"]["id"]
            for sp in world["spaces"]:
                sp["active"] = (sp["id"] == sid)
            reply = {"ok": True}
        elif cmd.get("do") == "terminal.keep":
            term = cmd["args"]["terminal"]
            tm = term.split("/", 1)[0] if "/" in term else None
            if tm != active_machine():
                reply = {"error": "A terminal's pane must stay on its own machine."}
            else:
                reply = {"pending": True, "terminal": term}
        elif cmd.get("do") == "terminal.peek":
            reply = {"ok": True}
        else:
            reply = {"error": "unknown"}
        conn.sendall((json.dumps(reply) + "\n").encode())
    finally:
        conn.close()

def serve():
    while not stop.is_set():
        try:
            conn, _ = srv.accept()
            handle(conn)
        except socket.timeout:
            continue

t = threading.Thread(target=serve, daemon=True)
t.start()
try:
    env = dict(os.environ, HERDR_APP_TEST_SOCK=sock_path)
    r = subprocess.run([os.path.join(work, "test-herdr-app")], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert r.returncode == 0, f"test failed: {r.stderr}"
    assert "SWIFT_OK" in r.stdout
finally:
    stop.set()
    t.join(timeout=2)
    srv.close()

# Verify exact IPC call sequence
seq = [(c.get("do") or ("ls" if c.get("ls") else "raise"), c.get("args")) for c in log]
expected = [
    # Case 1: existing local pane t13p
    ("ls", None),
    ("pane.focus", {"terminal": "t13p"}),
    ("raise", None),
    # Case 2: unplaced local t99 in /tmp/proj-b while studio-mac active -> select sp-local-b, keep, raise
    ("ls", None),
    ("space.select", {"id": "sp-local-b"}),
    ("terminal.keep", {"terminal": "t99", "place": "tab"}),
    ("raise", None),
    # Case 3: unplaced remote studio-mac/t42 while sp-local-b active -> select sp-studio, keep, raise
    ("ls", None),
    ("space.select", {"id": "sp-studio"}),
    ("terminal.keep", {"terminal": "studio-mac/t42", "place": "tab"}),
    ("raise", None),
    # Case 4: dev-box/t7 has no space -> terminal.peek, raise
    ("ls", None),
    ("terminal.peek", {"terminal": "dev-box/t7"}),
    ("raise", None),
]
assert seq == expected, f"IPC sequence mismatch:\n got: {seq}\nwant: {expected}"
print("PASS herdr-app Unix-socket open/focus/adopt/peek/fallback")
PY
