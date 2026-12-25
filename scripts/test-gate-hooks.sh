#!/bin/sh
# Regression test for Reflex-terminal-only permission gate hooks and installer.
set -eu
cd "$(dirname "$0")/.."

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

export HOME="$d/home"
export XDG_CONFIG_HOME="$HOME/.config"
mkdir -p "$HOME/.gemini/config" "$HOME/.gemini/antigravity-cli" "$HOME/.claude" "$HOME/.codex" "$HOME/.pi/agent/extensions" "$HOME/.config/opencode/plugins"
mkdir -p "$HOME/.reflex/profiles/agy/work/home/.gemini/antigravity-cli"
mkdir -p "$HOME/.reflex/profiles/agy/custom/home/.gemini/config"
mkdir -p "$HOME/.reflex/profiles/claude/work/claude"
mkdir -p "$HOME/.reflex/profiles/codex/work/codex"
mkdir -p "$HOME/.reflex/profiles/opencode/work/home/.config/opencode/plugins"
mkdir -p "$HOME/.reflex/profiles/pi-fabric/work/pi-fabric/extensions"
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
cat > "$HOME/.codex/hooks.json" <<'EOF'
{
  "hooks": {
    "SessionStart": [{"hooks": [{"type": "command", "command": "echo codex-start"}]}]
  }
}
EOF
ln -s "$HOME/.codex/hooks.json" "$HOME/.reflex/profiles/codex/work/codex/hooks.json"

# 1. Outside Reflex terminal: agy, claude, and codex hooks are strict no-ops (empty stdout, exit 0).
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

out_cx=$(env -u HC_TERMINAL_ID -u HERDR_PANE_ID sh scripts/reflex-gate.sh codex <<'EOF'
{"hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"rm -rf /"}}
EOF
)
[ -z "$out_cx" ] || { echo "FAIL: codex hook produced output outside Reflex: $out_cx" >&2; exit 1; }

# 2. Install hooks, check status, verify idempotency and preservation of user configs & symlinks.
st0=$(sh scripts/reflex-gate.sh status --json)
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d=={"agy":False,"claude":False,"pi":False,"opencode":False,"amp":False,"codex":"tui"}, d' "$st0"

sh scripts/reflex-gate.sh install >/dev/null
# Simulate the old broken Stop group and missing PreInvocation while keeping a valid PreToolUse.
python3 - "$HOME/.gemini/config/hooks.json" <<'PYTHON'
import json, sys
path = sys.argv[1]
config = json.load(open(path))
gate = config["reflex-gate"]
gate["Stop"] = [{"matcher": "", "hooks": gate["PreToolUse"][0]["hooks"]}]
gate.pop("PreInvocation", None)
with open(path, "w") as f:
    json.dump(config, f)
PYTHON
sh scripts/reflex-gate.sh status --json | python3 -c 'import json,sys; assert json.load(sys.stdin)["agy"] is False'
sh scripts/reflex-gate.sh install agy >/dev/null
# Also verify a config with valid Stop but missing PreInvocation is flagged and repaired.
python3 - "$HOME/.gemini/config/hooks.json" <<'PYTHON'
import json, sys
path = sys.argv[1]
config = json.load(open(path))
config["reflex-gate"].pop("PreInvocation", None)
with open(path, "w") as f:
    json.dump(config, f)
PYTHON
sh scripts/reflex-gate.sh status --json | python3 -c 'import json,sys; assert json.load(sys.stdin)["agy"] is False'
sh scripts/reflex-gate.sh install agy >/dev/null
sh scripts/reflex-gate.sh install >/dev/null # idempotent
sh scripts/reflex-gate.sh install amp >/dev/null
[ -x "$HOME/.local/lib/reflex/amp/reflex-gate.sh" ]
"$HOME/.local/lib/reflex/amp/reflex-gate.sh" status --json >/dev/null

st1=$(sh scripts/reflex-gate.sh status --json)
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d=={"agy":True,"claude":True,"pi":True,"opencode":True,"amp":True,"codex":"hook"}, d' "$st1"

# Running status from inside a profiled agy HOME resolves real home.
st1_prof=$(HOME="$HOME/.reflex/profiles/agy/work/home" sh scripts/reflex-gate.sh status --json)
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d=={"agy":True,"claude":True,"pi":True,"opencode":True,"amp":True,"codex":"hook"}, d' "$st1_prof"

python3 - "$HOME" <<'PY'
import json, os, sys
home = sys.argv[1]
agy = json.load(open(os.path.join(home, ".gemini/config/hooks.json")))
assert "user-linter" in agy and "reflex-gate" in agy, agy
assert os.path.islink(os.path.join(home, ".reflex/profiles/agy/work/home/.gemini/config")), "agy profile config symlink should stay intact"
agy_custom = json.load(open(os.path.join(home, ".reflex/profiles/agy/custom/home/.gemini/config/hooks.json")))
for config in (agy, agy_custom):
    gate = config["reflex-gate"]
    assert gate["PreInvocation"] == gate["PreToolUse"][0]["hooks"], gate
    assert gate["Stop"] == gate["PreToolUse"][0]["hooks"], gate
    assert gate["PreInvocation"][0]["command"].endswith("reflex-gate agy"), gate
    assert gate["Stop"][0]["command"].endswith("reflex-gate agy"), gate
cmd_p = agy_custom["reflex-gate"]["PreToolUse"][0]["hooks"][0]["command"]
assert os.path.join(home, ".local/bin/reflex-gate") in cmd_p and "~" not in cmd_p, cmd_p
assert not os.path.exists(os.path.join(home, ".gemini/antigravity-cli/hooks.json")), "legacy empty antigravity-cli/hooks.json should be cleaned up"

cl_link = os.path.join(home, ".reflex/profiles/claude/work/claude/settings.json")
assert os.path.islink(cl_link), "claude profile symlink should stay intact"
cl = json.load(open(os.path.join(home, ".claude/settings.json")))
assert cl["theme"] == "dark"
assert len(cl["hooks"]["Stop"]) == 1 and "reflex-gate claude" in cl["hooks"]["Stop"][0]["hooks"][0]["command"]
pre = cl["hooks"]["PreToolUse"]
perm = cl["hooks"]["PermissionRequest"]
denied = cl["hooks"]["PermissionDenied"]
assert len(pre) == 2, f"expected user Write hook + 1 deduped reflex-gate PreToolUse hook, got {pre}"
assert "--pre" in pre[1]["hooks"][0]["command"], pre[1]
assert len(perm) == 1 and "reflex-gate claude" in perm[0]["hooks"][0]["command"] and "--pre" not in perm[0]["hooks"][0]["command"], perm
assert len(denied) == 1 and "reflex-gate claude" in denied[0]["hooks"][0]["command"] and "--pre" not in denied[0]["hooks"][0]["command"], denied

cx_link = os.path.join(home, ".reflex/profiles/codex/work/codex/hooks.json")
assert os.path.islink(cx_link), "codex profile symlink should stay intact"
cx = json.load(open(os.path.join(home, ".codex/hooks.json")))
assert len(cx["hooks"]["SessionStart"]) == 1, cx
assert len(cx["hooks"]["Stop"]) == 1
assert len(cx["hooks"]["PostToolUse"]) == 1
assert cx["hooks"]["PostToolUse"][0]["hooks"][0]["command"].endswith("reflex-gate codex")
assert len(agy["reflex-gate"]["Stop"]) == 1
assert os.path.isfile(os.path.join(home, ".local/lib/reflex/turn.mjs"))
cx_perm = cx["hooks"]["PermissionRequest"]
assert len(cx_perm) == 1 and "reflex-gate codex" in cx_perm[0]["hooks"][0]["command"], cx_perm

assert os.path.isfile(os.path.join(home, ".pi/agent/extensions/reflex-gate.ts"))
assert os.path.isfile(os.path.join(home, ".reflex/profiles/pi-fabric/work/pi-fabric/extensions/reflex-gate.ts"))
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
srv.listen(16)

def serve():
    for idx in range(17):
        conn, _ = srv.accept()
        raw = conn.recv(65536).decode("utf-8").strip()
        seen.append(json.loads(raw))
        if idx in (4, 6, 12):
            conn.sendall(b'{"ok":true,"decision":"deny","reason":"blocked"}\n')
        elif idx in (7, 8):
            conn.sendall(b'{"ok":true,"decision":"retry","reason":"overrode cautious auto-block"}\n')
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

# In-workspace agy read_file must pass through with 0 socket calls.
r_ws = subprocess.run(
    ["sh", "scripts/reflex-gate.sh", "agy"],
    input=json.dumps({"toolCall": {"name": "read_file", "args": {"Path": os.path.join(d, "notes.txt")}}, "workspacePaths": [d], "cwd": d}),
    text=True,
    capture_output=True,
    env=env,
    check=True,
)
assert r_ws.stdout == "", f"expected in-workspace read_file pass-through, got {r_ws.stdout!r}"

payloads = [
    ("agy", [], {"toolCall": {"name": "run_command", "args": {"CommandLine": "git status", "BypassSandbox": "false"}}}),
    ("agy", [], {"toolCall": {"name": "run_command", "args": {"commandLine": "git push", "bypassSandbox": True}}}),
    ("agy", [], {"toolCall": {"name": "CORTEX_STEP_TYPE_RUN_COMMAND", "args": {"CommandLine": "echo hi", "BypassSandbox": "true"}}}),
    ("claude", ["--pre"], {"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": "swift test", "description": "Run tests"}, "session_id": "s1", "cwd": d}),
    ("agy", [], {"toolCall": {"name": "run_command", "args": {"CommandLine": "rm -rf /", "BypassSandbox": True}}}),
    ("claude", [], {"hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": {"command": "git push origin main", "description": "Push"}, "session_id": "s1", "agent_id": "cl-sub-1", "agent_type": "Explore", "cwd": d}),
    ("claude", [], {"hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": {"command": "rm -rf /"}, "session_id": "s1", "cwd": d}),
    ("claude", [], {"hook_event_name": "PermissionDenied", "tool_name": "Bash", "tool_input": {"command": "hc send ads-numbers go"}, "reason": "[Undermining Oversight]", "session_id": "s1", "cwd": d}),
    ("claude", [], {"hook_event_name": "PermissionDenied", "tool_name": "SendMessage", "tool_input": {"recipient": "worker", "content": "proceed"}, "reason": "[Destructive or Unwanted Actions]", "session_id": "s1", "cwd": d}),
    ("agy", [], {"toolCall": {"name": "read_file", "args": {"Path": "/etc/hosts"}}, "workspacePaths": [d], "cwd": d}),
    ("agy", [], {"toolCall": {"name": "run_command", "args": {"CommandLine": "gh pr edit 2455", "BypassSandbox": True}}, "conversationId": "sub-1", "rootConversationId": "root-1", "parentConversationId": "root-1", "agentName": "self", "cwd": d}),
    ("codex", [], {"hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": {"command": "git push origin main", "justification": "Push fix"}, "session_id": "cx-1", "agent_id": "cx-sub-1", "agent_type": "worker", "cwd": d}),
    ("codex", [], {"hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": {"command": "rm -rf /"}, "session_id": "cx-1", "cwd": d}),
    ("agy", [], {"toolCall": {"name": "write_file", "args": {"Path": json.dumps(d + "/new.ts"), "Content": "x" * 50000}}, "workspacePaths": [d], "cwd": d}),
    ("agy", [], {"toolCall": {"name": "edit_file", "args": {"Path": d + "/existing.ts", "Edits": []}}, "cwd": d}),
    ("agy", [], {"toolCall": {"name": "write_file", "args": {"Path": sock_path, "Overwrite": True}}, "cwd": d}),
    ("amp", [], {"tool_name": "Bash", "tool_input": {"command": "pwd"}, "session_id": "T-abc", "cwd": d}),
]
for idx, (h, extra_args, p) in enumerate(payloads):
    penv = env.copy()
    if h == "claude":
        penv["REFLEX_HARNESS_PROFILE"] = "claude[work]"
    elif h in ("codex","amp"):
        penv["REFLEX_HARNESS_PROFILE"] = h+"[work]"
    r = subprocess.run(["sh", "scripts/reflex-gate.sh", h, *extra_args], input=json.dumps(p), text=True, capture_output=True, env=penv, check=True)
    out = json.loads(r.stdout)
    if h == "agy":
        want = "deny" if idx == 4 else "auto_approve"
        assert out["decision"] == want, (idx, out)
    elif h in ("codex","amp"):
        hso = out["hookSpecificOutput"]
        assert hso["hookEventName"] == "PermissionRequest", out
        if idx == 12:
            assert hso["decision"]["behavior"] == "deny" and hso["decision"]["message"] == "blocked", out
        else:
            assert hso["decision"]["behavior"] == "allow", out
    elif p.get("hook_event_name") == "PermissionDenied":
        hso = out["hookSpecificOutput"]
        assert hso == {"hookEventName": "PermissionDenied", "retry": True}, out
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
assert len(seen) == 17, seen
assert (seen[16]["harness"], seen[16]["session"], seen[16]["profile"], seen[16]["command"]) == ("amp","T-abc","work","pwd")
assert seen[0]["profile"] == "work" and seen[0]["sandboxed"] is True, seen[0]
assert seen[1]["profile"] == "work" and seen[1]["sandboxed"] is False and seen[1]["command"] == "git push", seen[1]
assert seen[2]["profile"] == "work" and seen[2]["sandboxed"] is False and seen[2]["command"] == "echo hi", seen[2]
assert seen[3]["harness"] == "claude" and seen[3]["hookEvent"] == "PreToolUse" and seen[3]["preOnly"] is True and seen[3]["command"] == "swift test", seen[3]
assert seen[5]["harness"] == "claude" and seen[5]["hookEvent"] == "PermissionRequest" and seen[5]["preOnly"] is False and seen[5]["agentId"] == "cl-sub-1" and seen[5]["agentType"] == "Explore", seen[5]
assert seen[7]["hookEvent"] == "PermissionDenied" and seen[7]["denialReason"] == "[Undermining Oversight]", seen[7]
assert seen[8]["hookEvent"] == "PermissionDenied" and seen[8]["tool"] == "SendMessage", seen[8]
assert seen[9]["harness"] == "agy" and seen[9]["tool"] == "read_file" and seen[9]["command"] == "read_file /etc/hosts", seen[9]
assert seen[10]["harness"] == "agy" and seen[10]["rootSession"] == "root-1" and seen[10]["parentSession"] == "root-1" and seen[10]["agentName"] == "self", seen[10]
assert seen[11]["harness"] == "codex" and seen[11]["hookEvent"] == "PermissionRequest" and seen[11]["agentId"] == "cx-sub-1" and seen[11]["reason"] == "Push fix", seen[11]
assert seen[13]["command"] == "create_file " + d + "/new.ts", seen[-3:]
assert seen[14]["command"] == "edit_file " + d + "/existing.ts", seen[-3:]
assert seen[15]["command"] == "overwrite_file " + sock_path, seen[-3:]
assert seen[12]["harness"] == "codex" and seen[12]["command"] == "rm -rf /", seen[12]
PY

# 3. Uninstall removes ONLY Reflex hooks and leaves existing user entries intact.
sh scripts/reflex-gate.sh uninstall >/dev/null
st2=$(sh scripts/reflex-gate.sh status --json)
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d=={"agy":False,"claude":False,"pi":False,"opencode":False,"amp":False,"codex":"tui"}, d' "$st2"

python3 - "$HOME" <<'PY'
import json, os, sys
home = sys.argv[1]
agy = json.load(open(os.path.join(home, ".gemini/config/hooks.json")))
assert "user-linter" in agy and "reflex-gate" not in agy, agy
cl = json.load(open(os.path.join(home, ".claude/settings.json")))
assert cl["theme"] == "dark" and len(cl["hooks"]["PreToolUse"]) == 1 and cl["hooks"]["PreToolUse"][0]["matcher"] == "Write", cl
assert "PermissionRequest" not in cl["hooks"], cl
assert "Stop" not in cl["hooks"]
assert "PermissionDenied" not in cl["hooks"], cl
cx = json.load(open(os.path.join(home, ".codex/hooks.json")))
assert len(cx["hooks"]["SessionStart"]) == 1, cx
assert "PermissionRequest" not in cx["hooks"], cx
assert "PostToolUse" not in cx["hooks"], cx
PY

# 4. pi and opencode TS plugins stay completely inert outside Reflex terminals.
bun -e '
import piGate from "./integrations/pi/reflex-gate.ts";
import ocGate from "./integrations/opencode/reflex-gate.ts";
delete process.env.HC_TERMINAL_ID;
delete process.env.HERDR_PANE_ID;
let reg = [];
piGate({ on: (ev) => { reg.push(ev); } });
if (reg.length !== 0) throw new Error("pi hook registered outside Reflex");
const oc = await ocGate({ directory: "/tmp" });
if (Object.keys(oc).length !== 0) throw new Error("opencode hook registered outside Reflex");

process.env.HC_TERMINAL_ID = "t42";
piGate({ on: (ev) => { reg.push(ev); } });
if (!reg.includes("tool_call")) throw new Error("pi hook did not register tool_call inside Reflex");
const oc2 = await ocGate({ directory: "/tmp" });
if (typeof oc2["tool.execute.before"] !== "function") throw new Error("opencode hook did not register inside Reflex");
if (typeof oc2["chat.message"] !== "function") throw new Error("opencode chat.message hook missing");
'

# 5. Agent-accessible permission log CLI (`log`, `deferred`, `state`) works both live over gate.sock and offline via gate-log.jsonl.
python3 - "$d" <<'PY'
import json, os, socket, subprocess, threading, time

d = __import__("sys").argv[1]
data_dir = os.path.join(d, "reflex-data")
os.makedirs(data_dir, exist_ok=True)
log_path = os.path.join(data_dir, "gate-log.jsonl")
now = int(time.time() * 1000)
rows = [
    {"id": "e1", "at": now - 60000, "pane": "t14m", "session": "s-waves", "cwd": "/Users/dev/acme", "harness": "claude", "source": "hook", "verdict": "defer", "rawVerdict": "defer", "command": "git push origin feat/waves", "reason": "deferred while away", "shadow": False, "away": True},
    {"id": "e2", "at": now - 30000, "pane": "t14j", "session": "s-hover", "cwd": "/Users/dev/acme", "harness": "claude", "source": "hook", "verdict": "reject_hard", "rawVerdict": "reject_hard", "command": "instabox rm worker-box-1", "reason": "hard guardrail: cloud VM deletion", "shadow": False, "away": True},
    {"id": "e3", "at": now - 10000, "pane": "t14n", "session": "s-reflex", "cwd": "/Users/dev/reflex", "harness": "agy", "source": "hook", "verdict": "approve", "rawVerdict": "approve", "command": "bun test", "reason": "harmless dev command (98%)", "shadow": False, "away": False},
]
with open(log_path, "w", encoding="utf-8") as f:
    for r in rows:
        f.write(json.dumps(r) + "\n")

env = os.environ.copy()
env["REFLEX_DATA"] = data_dir
env["REFLEX_GATE_SOCKET"] = os.path.join(data_dir, "missing.sock")
env["HC_TERMINAL_ID"] = "t14m"

# 5a. Offline fallback reads gate-log.jsonl directly and filters deferred + --mine cleanly.
r_def = subprocess.run(["sh", "scripts/reflex-gate.sh", "deferred", "--json"], text=True, capture_output=True, env=env, check=True)
d_def = json.loads(r_def.stdout)
assert d_def["offline"] is True and len(d_def["events"]) == 2, d_def
assert {e["id"] for e in d_def["events"]} == {"e1", "e2"}, d_def

r_mine = subprocess.run(["sh", "scripts/reflex-gate.sh", "deferred", "--mine", "--json"], text=True, capture_output=True, env=env, check=True)
d_mine = json.loads(r_mine.stdout)
assert [e["id"] for e in d_mine["events"]] == ["e1"], d_mine

r_human = subprocess.run(["sh", "scripts/reflex-gate.sh", "deferred"], text=True, capture_output=True, env=env, check=True)
assert "[DEFERRED]" in r_human.stdout and "[BLOCKED]" in r_human.stdout and "git push origin feat/waves" in r_human.stdout, r_human.stdout

# 5b. Live gate.sock query handles op=log and op=state.
sock_path = os.path.join(data_dir, "live-gate.sock")
seen_ops = []
srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(sock_path)
srv.listen(4)

def serve():
    for _ in range(2):
        conn, _ = srv.accept()
        req = json.loads(conn.recv(65536).decode("utf-8").strip())
        seen_ops.append(req)
        if req.get("op") == "state":
            conn.sendall((json.dumps({"ok": True, "mode": "intent", "away": "auto", "isAway": False, "idleSec": 15, "shadow": False, "logPath": log_path, "counts": {"total": 3, "activeSession": 2, "approve": 1, "defer": 1, "reject_hard": 1, "ask": 0}}) + "\n").encode())
        else:
            conn.sendall((json.dumps({"ok": True, "mode": "intent", "away": "auto", "isAway": False, "logPath": log_path, "counts": {"total": 3, "activeSession": 2, "approve": 1, "defer": 1, "reject_hard": 1, "ask": 0}, "activePanes": ["t14m"], "activeSessions": ["s-waves"], "events": [rows[0]]}) + "\n").encode())
        conn.close()

t = threading.Thread(target=serve, daemon=True)
t.start()
env["REFLEX_GATE_SOCKET"] = sock_path

r_st = subprocess.run(["sh", "scripts/reflex-gate.sh", "state"], text=True, capture_output=True, env=env, check=True)
assert "Permission Guard: intent · present" in r_st.stdout and "1 deferred" in r_st.stdout, r_st.stdout

r_live = subprocess.run(["sh", "scripts/reflex-gate.sh", "log", "--deferred", "--active", "--pane", "t14m"], text=True, capture_output=True, env=env, check=True)
assert "[DEFERRED] [active]" in r_live.stdout and "s-waves" in r_live.stdout, r_live.stdout

t.join(timeout=3)
srv.close()
assert seen_ops[0]["op"] == "state", seen_ops
assert seen_ops[1]["op"] == "log" and seen_ops[1]["verdicts"] == ["defer", "reject_hard"] and seen_ops[1]["activeOnly"] is True and seen_ops[1]["pane"] == "t14m", seen_ops
PY

echo "gate-hooks: ok"

# Start a real permission hook before the socket exists, then interrupt its
# first connection. Only the new daemon's reply may reach the harness.
python3 - "$d" <<'PY'
import json, os, socket, subprocess, sys, time
path = os.path.join(sys.argv[1], "restart.sock")
env = dict(os.environ, HC_TERMINAL_ID="t-restart", REFLEX_GATE_SOCKET=path)
with subprocess.Popen(["sh", "scripts/reflex-gate.sh", "claude"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
    child.stdin.write(b'{"hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"git status"}}\n')
    child.stdin.close()
    time.sleep(0.3)
    assert child.poll() is None
    with socket.socket(socket.AF_UNIX) as srv:
        srv.bind(path)
        srv.listen()
        srv.settimeout(4)
        for attempt in range(2):
            with srv.accept()[0] as conn:
                req = json.loads(conn.recv(16384))
                assert req["pane"] == "t-restart" and req["command"] == "git status"
                if attempt:
                    conn.sendall(b'{"decision":"allow"}\n')
    assert child.wait(timeout=3) == 0
    assert json.load(child.stdout)["hookSpecificOutput"]["decision"]["behavior"] == "allow"
print("restart recovery: ok")
PY

REFLEX_GATE_SOCKET="$d/plugins.sock" HC_TERMINAL_ID=t-plugin bun -e '
import net from "node:net";
import piGate from "./integrations/pi/reflex-gate.ts";
import ocGate from "./integrations/opencode/reflex-gate.ts";
let gate;
piGate({on(name, fn){ if(name === "tool_call") gate = fn; }});
const oc = await ocGate({directory: "/tmp"});
const pending = Promise.all([
  gate({toolName:"bash", input:{command:"git status"}}, {}),
  oc["tool.execute.before"]({tool:"bash"}, {args:{command:"git status"}}).then(()=>false, e=>e.message === "test deny")
]);
await Bun.sleep(200);
const server = net.createServer(s => s.once("data", () => s.end(JSON.stringify({decision:"deny",reason:"test deny"})+"\n")));
server.listen(process.env.REFLEX_GATE_SOCKET);
try {
  const [pi, opencode] = await pending;
  if (!pi?.block || !opencode) throw Error("lost decision during socket restart");
} finally { server.close(); }
console.log("plugin restart recovery: ok");
'

# Foreground delivery uses the feed socket, never the permission gate.
python3 - "$d" <<'PYHOOK'
import json, os, socket, subprocess, sys
sock=socket.socket(socket.AF_UNIX)
sock.bind(sys.argv[1]+"/feed.sock")
sock.listen()
sock.settimeout(2)
env=dict(os.environ,HC_TERMINAL_ID="t9",REFLEX_FEED_SOCKET=sock.getsockname(),REFLEX_GATE_SOCKET=sys.argv[1]+"/absent.sock")
def hook(kind, *extra):
    return subprocess.Popen(["sh","scripts/reflex-gate.sh",kind,*extra],env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
for kind in ["claude","codex","agy"]:
    body=({"hookEventName":"Stop","conversationId":"abc","fullyIdle":False,"terminationReason":"NO_TOOL_CALL"}
           if kind=="agy" else {"hook_event_name":"Stop","session_id":"abc"})
    for skip in ([{"continuationActive":True},{"terminationReason":"USER_CANCELED"},{"rootConversationId":"other"},{"parentConversationId":"root"}] if kind=="agy" else [{"stop_hook_active":True},{"agent_id":"child"}]):
        assert hook(kind).communicate(json.dumps({**body,**skip}),timeout=2)[0]==""
    with hook(kind) as proc:
        proc.stdin.write(json.dumps(body))
        proc.stdin.close()
        with sock.accept()[0] as conn:
            conn.settimeout(2)
            want=dict(op="turn_end",pane="t9",session="abc",harness=kind)
            if kind=="agy":
                want.update(canPreInvoke=True,fullyIdle=False)
            assert json.loads(conn.makefile().readline())==want
            conn.sendall(b'{"reason":"new message"}\n')
            assert conn.recv(1)==b"+"
        assert json.loads(proc.stdout.read())==dict(decision="continue" if kind=="agy" else "block",reason="new message")

# Mid-turn push: AGY PreInvocation injects strict protojson systemMessage and filters subagents.
pre_body={"hookEventName":"PreInvocation","conversationId":"abc","invocationNum":2}
for skip in [{"rootConversationId":"other"},{"parentConversationId":"root"}]:
    assert hook("agy").communicate(json.dumps({**pre_body,**skip}),timeout=2)[0]==""
with hook("agy") as proc:
    proc.stdin.write(json.dumps(pre_body))
    proc.stdin.close()
    with sock.accept()[0] as conn:
        conn.settimeout(2)
        assert json.loads(conn.makefile().readline())==dict(op="mid_turn",pane="t9",session="abc",harness="agy")
        conn.sendall(b'{"reason":"<reflex-feed reply to=\\"f_1\\">Fix hero</reflex-feed>"}\n')
        assert conn.recv(1)==b"+"
    assert json.loads(proc.stdout.read())=={"injectSteps":[{"systemMessage":{"systemMessage":"<reflex-feed reply to=\"f_1\">Fix hero</reflex-feed>"}}]}

# Codex replies add context without a decision or tool output rewrite.
cx_post={"hook_event_name":"PostToolUse","tool_name":"Bash","session_id":"abc","tool_response":{"output":"ok"}}
for extra in [{"agent_id":"child"},{"session_id":""}]:
    assert hook("codex").communicate(json.dumps({**cx_post,**extra}),timeout=2)[0]==""
for reply in [False,True]:
    with hook("codex") as proc:
        proc.stdin.write(json.dumps(cx_post))
        proc.stdin.close()
        with sock.accept()[0] as conn:
            conn.settimeout(2)
            assert json.loads(conn.makefile().readline())==dict(op="mid_turn",pane="t9",session="abc",harness="codex")
            if reply:
                conn.sendall(b'{"reason":"Check revision"}\n')
                assert conn.recv(1)==b"+"
        out=proc.stdout.read()
        if reply:
            assert json.loads(out)=={"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"Check revision"}}
        else:
            assert out==""

# Mid-turn push: Claude PreToolUse delivers mid_turn via additionalContext and ignores subagents.
cl_pre={"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status"},"session_id":"abc","cwd":sys.argv[1]}
assert hook("claude","--pre").communicate(json.dumps({**cl_pre,"agent_id":"child"}),timeout=2)[0]==""
with hook("claude","--pre") as proc:
    proc.stdin.write(json.dumps(cl_pre))
    proc.stdin.close()
    with sock.accept()[0] as conn:
        conn.settimeout(2)
        assert json.loads(conn.makefile().readline())==dict(op="mid_turn",pane="t9",session="abc",harness="claude")
        conn.sendall(b'{"reason":"<reflex-feed reply to=\\"f_2\\">Go ahead</reflex-feed>"}\n')
        assert conn.recv(1)==b"+"
    out=json.loads(proc.stdout.read())
    assert out["hookSpecificOutput"]["hookEventName"]=="PreToolUse"
    assert "Go ahead" in out["hookSpecificOutput"]["additionalContext"]
PYHOOK
bun scripts/test-turn-plugins.ts
# Only a standalone literal feed write is eligible for permission-free execution.
python3 - "$d" <<'PY'
import json, os, subprocess, sys
env=dict(os.environ, HC_TERMINAL_ID="t9", REFLEX_GATE_SOCKET=sys.argv[1]+"/absent.sock")
cmd='reflex feed reply f_123 --body "On it, doing the whole list." 2>&1 | tail -1'
for harness in ['claude','codex','amp','agy']:
    data=({'hookEventName':'PreToolUse','toolCall':{'name':'run_command','args':{'CommandLine':cmd}}}
          if harness=='agy' else {'hook_event_name':'PermissionRequest','tool_name':'Bash','tool_input':{'command':cmd}})
    def check(b):
        return json.loads(subprocess.check_output(['sh','scripts/reflex-gate.sh',harness],text=True,input=json.dumps(b),env=env,timeout=3))
    if harness=='agy':
        assert check(data)['decision']=='auto_approve'
    else:
        assert check(data)['hookSpecificOutput']['decision']['behavior']=='allow'
    if harness=='claude':
        data['hook_event_name']='PreToolUse'
        assert check(data)['hookSpecificOutput']['permissionDecision']=='allow'
PY
