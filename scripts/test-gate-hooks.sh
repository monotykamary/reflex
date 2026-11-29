#!/bin/sh
# Regression test for Reflex-terminal-only permission gate hooks and installer.
set -eu
cd "$(dirname "$0")/.."

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

export HOME="$d/home"
mkdir -p "$HOME/.gemini/config" "$HOME/.gemini/antigravity-cli" "$HOME/.claude" "$HOME/.pi/agent/extensions" "$HOME/.config/opencode/plugins"
mkdir -p "$HOME/.reflex/profiles/agy/work/home/.gemini/antigravity-cli"
mkdir -p "$HOME/.reflex/profiles/agy/custom/home/.gemini/config"
mkdir -p "$HOME/.reflex/profiles/claude/work/claude"
mkdir -p "$HOME/.reflex/profiles/opencode/work/home/.config/opencode/plugins"
ln -s "$HOME/.gemini/config" "$HOME/.reflex/profiles/agy/work/home/.gemini/config"

# Pre-existing user configs that must be preserved verbatim across install & uninstall.
cat > "$HOME/.gemini/config/hooks.json" <<'EOF'
{
  "user-linter": {
    "PostToolUse": [{"matcher": "run_command", "hooks": [{"command": "echo lint"}]}]
  }
}
EOF
# Legacy pre-0.1.121 entry that should be cleaned up automatically on install.
cat > "$HOME/.gemini/antigravity-cli/hooks.json" <<'EOF'
{
  "reflex-gate": {"enabled": true}
}
EOF
cat > "$HOME/.claude/settings.json" <<'EOF'
{
  "theme": "dark",
  "hooks": {
    "PreToolUse": [{"matcher": "Write", "hooks": [{"type": "command", "command": "echo write"}]}]
  }
}
EOF
ln -s "$HOME/.claude/settings.json" "$HOME/.reflex/profiles/claude/work/claude/settings.json"

# 1. Outside Reflex terminal: agy and claude hooks are strict no-ops (empty stdout, exit 0).
out_agy=$(env -u HC_TERMINAL_ID -u HERDR_PANE_ID sh scripts/reflex-gate.sh agy <<'EOF'
{"toolCall":{"name":"run_command","args":{"CommandLine":"rm -rf /","BypassSandbox":true}}}
EOF
)
[ -z "$out_agy" ] || { echo "FAIL: agy hook produced output outside Reflex: $out_agy" >&2; exit 1; }

out_cl=$(env -u HC_TERMINAL_ID -u HERDR_PANE_ID sh scripts/reflex-gate.sh claude <<'EOF'
{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}
EOF
)
[ -z "$out_cl" ] || { echo "FAIL: claude hook produced output outside Reflex: $out_cl" >&2; exit 1; }

# 2. Install hooks, check status, verify idempotency and preservation of user configs & symlinks.
st0=$(sh scripts/reflex-gate.sh status --json)
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d=={"agy":False,"claude":False,"pi":False,"opencode":False,"codex":"tui"}, d' "$st0"

sh scripts/reflex-gate.sh install >/dev/null
sh scripts/reflex-gate.sh install >/dev/null # idempotent

st1=$(sh scripts/reflex-gate.sh status --json)
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d=={"agy":True,"claude":True,"pi":True,"opencode":True,"codex":"tui"}, d' "$st1"

# Running status from inside a profiled agy HOME resolves real home.
st1_prof=$(HOME="$HOME/.reflex/profiles/agy/work/home" sh scripts/reflex-gate.sh status --json)
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d=={"agy":True,"claude":True,"pi":True,"opencode":True,"codex":"tui"}, d' "$st1_prof"

python3 - "$HOME" <<'PY'
import json, os, sys
home = sys.argv[1]
agy = json.load(open(os.path.join(home, ".gemini/config/hooks.json")))
assert "user-linter" in agy and "reflex-gate" in agy, agy
assert os.path.islink(os.path.join(home, ".reflex/profiles/agy/work/home/.gemini/config")), "agy profile config symlink should stay intact"
agy_custom = json.load(open(os.path.join(home, ".reflex/profiles/agy/custom/home/.gemini/config/hooks.json")))
assert "reflex-gate" in agy_custom, agy_custom
cmd_p = agy_custom["reflex-gate"]["PreToolUse"][0]["hooks"][0]["command"]
assert os.path.join(home, ".local/bin/reflex-gate") in cmd_p and "~" not in cmd_p, cmd_p
assert not os.path.exists(os.path.join(home, ".gemini/antigravity-cli/hooks.json")), "legacy empty antigravity-cli/hooks.json should be cleaned up"

cl_link = os.path.join(home, ".reflex/profiles/claude/work/claude/settings.json")
assert os.path.islink(cl_link), "claude profile symlink should stay intact"
cl = json.load(open(os.path.join(home, ".claude/settings.json")))
assert cl["theme"] == "dark"
pre = cl["hooks"]["PreToolUse"]
perm = cl["hooks"]["PermissionRequest"]
assert len(pre) == 2, f"expected user Write hook + 1 deduped reflex-gate PreToolUse hook, got {pre}"
assert "--away-only" in pre[1]["hooks"][0]["command"], pre[1]
assert len(perm) == 1 and "reflex-gate claude" in perm[0]["hooks"][0]["command"] and "--away-only" not in perm[0]["hooks"][0]["command"], perm

assert os.path.isfile(os.path.join(home, ".pi/agent/extensions/reflex-gate.ts"))
assert os.path.isfile(os.path.join(home, ".config/opencode/plugins/reflex-gate.ts"))
assert os.path.isfile(os.path.join(home, ".reflex/profiles/opencode/work/home/.config/opencode/plugins/reflex-gate.ts"))
assert os.path.islink(os.path.join(home, ".local/bin/reflex-gate"))
PY

# 2b. Verify agy hook normalizes REFLEX_HARNESS_PROFILE, parses BypassSandbox ("false" vs true, camelCase), and resolves profiled HOME.
python3 - "$d" <<'PY'
import json, os, socket, subprocess, threading

d = __import__("sys").argv[1]
sock_path = os.path.join(d, "gate.sock")
seen = []

srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(sock_path)
srv.listen(7)

def serve():
    for idx in range(7):
        conn, _ = srv.accept()
        raw = conn.recv(65536).decode("utf-8").strip()
        seen.append(json.loads(raw))
        if idx in (4, 6):
            conn.sendall(b'{"ok":true,"decision":"deny","reason":"blocked"}\n')
        else:
            conn.sendall(b'{"ok":true,"decision":"allow","reason":"ok"}\n')
        conn.close()

t = threading.Thread(target=serve, daemon=True)
t.start()

env = os.environ.copy()
env["HC_TERMINAL_ID"] = "t9"
env["REFLEX_GATE_SOCKET"] = sock_path
env["REFLEX_HARNESS_PROFILE"] = "agy[work]"
env["HOME"] = os.path.join(d, "home/.reflex/profiles/agy/work/home")

payloads = [
    ("agy", [], {"toolCall": {"name": "run_command", "args": {"CommandLine": "git status", "BypassSandbox": "false"}}}),
    ("agy", [], {"toolCall": {"name": "run_command", "args": {"commandLine": "git push", "bypassSandbox": True}}}),
    ("agy", [], {"toolCall": {"name": "CORTEX_STEP_TYPE_RUN_COMMAND", "args": {"CommandLine": "echo hi", "BypassSandbox": "true"}}}),
    ("claude", ["--away-only"], {"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": "swift test", "description": "Run tests"}, "session_id": "s1", "cwd": d}),
    ("agy", [], {"toolCall": {"name": "run_command", "args": {"CommandLine": "rm -rf /", "BypassSandbox": True}}}),
    ("claude", [], {"hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": {"command": "git push origin main", "description": "Push"}, "session_id": "s1", "cwd": d}),
    ("claude", [], {"hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": {"command": "rm -rf /"}, "session_id": "s1", "cwd": d}),
]
for idx, (h, extra_args, p) in enumerate(payloads):
    penv = env.copy()
    if h == "claude":
        penv["REFLEX_HARNESS_PROFILE"] = "claude[work]"
    r = subprocess.run(["sh", "scripts/reflex-gate.sh", h, *extra_args], input=json.dumps(p), text=True, capture_output=True, env=penv, check=True)
    out = json.loads(r.stdout)
    if h == "agy":
        want = "deny" if idx == 4 else "auto_approve"
        assert out["decision"] == want, (idx, out)
    elif p.get("hook_event_name") == "PermissionRequest":
        hso = out["hookSpecificOutput"]
        assert hso["hookEventName"] == "PermissionRequest", out
        if idx == 6:
            assert hso["decision"]["behavior"] == "deny" and hso["decision"]["message"] == "blocked", out
        else:
            assert hso["decision"]["behavior"] == "allow", out
    else:
        assert out["hookSpecificOutput"]["permissionDecision"] == "allow", out

t.join(timeout=3)
srv.close()
assert len(seen) == 7, seen
assert seen[0]["profile"] == "work" and seen[0]["sandboxed"] is True, seen[0]
assert seen[1]["profile"] == "work" and seen[1]["sandboxed"] is False and seen[1]["command"] == "git push", seen[1]
assert seen[2]["profile"] == "work" and seen[2]["sandboxed"] is False and seen[2]["command"] == "echo hi", seen[2]
assert seen[3]["harness"] == "claude" and seen[3]["hookEvent"] == "PreToolUse" and seen[3]["awayOnly"] is True and seen[3]["command"] == "swift test", seen[3]
assert seen[5]["harness"] == "claude" and seen[5]["hookEvent"] == "PermissionRequest" and seen[5]["awayOnly"] is False, seen[5]
PY

# 3. Uninstall removes ONLY Reflex hooks and leaves existing user entries intact.
sh scripts/reflex-gate.sh uninstall >/dev/null
st2=$(sh scripts/reflex-gate.sh status --json)
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d=={"agy":False,"claude":False,"pi":False,"opencode":False,"codex":"tui"}, d' "$st2"

python3 - "$HOME" <<'PY'
import json, os, sys
home = sys.argv[1]
agy = json.load(open(os.path.join(home, ".gemini/config/hooks.json")))
assert "user-linter" in agy and "reflex-gate" not in agy, agy
cl = json.load(open(os.path.join(home, ".claude/settings.json")))
assert cl["theme"] == "dark" and len(cl["hooks"]["PreToolUse"]) == 1 and cl["hooks"]["PreToolUse"][0]["matcher"] == "Write", cl
assert "PermissionRequest" not in cl["hooks"], cl
PY

# 4. pi and opencode TS plugins stay completely inert outside Reflex terminals.
bun -e '
import piGate from "./integrations/pi/reflex-gate.ts";
import ocGate from "./integrations/opencode/reflex-gate.ts";
delete process.env.HC_TERMINAL_ID;
delete process.env.HERDR_PANE_ID;
let reg = 0;
piGate({ on: () => { reg++; } });
if (reg !== 0) throw new Error("pi hook registered outside Reflex");
const oc = await ocGate({ directory: "/tmp" });
if (Object.keys(oc).length !== 0) throw new Error("opencode hook registered outside Reflex");

process.env.HC_TERMINAL_ID = "t42";
piGate({ on: () => { reg++; } });
if (reg !== 1) throw new Error("pi hook did not register inside Reflex");
const oc2 = await ocGate({ directory: "/tmp" });
if (typeof oc2["tool.execute.before"] !== "function") throw new Error("opencode hook did not register inside Reflex");
if (typeof oc2["chat.message"] !== "function") throw new Error("opencode chat.message hook missing");
'

echo "gate-hooks: ok"
