#!/bin/sh
# Reflex permission gate hook adapter & installer.
#
# Hook runtime (called by agy / claude PreToolUse):
#   reflex-gate.sh agy
#   reflex-gate.sh claude
#   Strictly inert outside Reflex-managed terminals (HC_TERMINAL_ID / HERDR_PANE_ID)
#   and always fails open (exit 0, empty stdout) on any error or when reflexd is off.
#
# Management (called by `reflex gate ...` and Reflex Settings):
#   reflex-gate.sh install [agy|claude|pi|opencode...]
#   reflex-gate.sh uninstall [agy|claude|pi|opencode...]
#   reflex-gate.sh status [--json]
set -eu

SELF=$0
while [ -L "$SELF" ]; do
  _l=$(readlink "$SELF")
  case $_l in /*) SELF=$_l ;; *) SELF=$(dirname "$SELF")/$_l ;; esac
done
HERE=$(cd "$(dirname "$SELF")" && pwd -P)

SUB="${1:-}"
[ $# -gt 0 ] && shift || true

# Resolve real home for any profiled harness (~/.reflex/profiles/<kind>/<name>/home).
REAL_HOME="${HOME:-}"
case "$REAL_HOME" in
  */.reflex/profiles/*/*/home) REAL_HOME="${REAL_HOME%/.reflex/profiles/*/*/home}" ;;
esac

case "$SUB" in
  install|uninstall|status)
    exec python3 - "$SUB" "$HERE" "$REAL_HOME" "$@" <<'PY'
import glob, json, os, shlex, shutil, sys

sub = sys.argv[1]
here = sys.argv[2]
home = sys.argv[3] or os.path.expanduser("~")
args = sys.argv[4:]
as_json = "--json" in args
targets = [a for a in args if not a.startswith("-")] or ["agy", "claude", "pi", "opencode"]

local_bin = os.path.join(home, ".local", "bin")
gate_bin = os.path.join(local_bin, "reflex-gate")
script_src = os.path.join(here, "reflex-gate.sh")

def find_integration(rel):
    for root in (os.path.join(here, "..", "integrations"), os.path.join(here, "..")):
        p = os.path.normpath(os.path.join(root, rel))
        if os.path.isfile(p):
            return p
    return None

def dedupe_paths(paths):
    seen = set()
    out = []
    for p in paths:
        rp = os.path.realpath(p) if os.path.exists(p) else os.path.normpath(p)
        if rp in seen:
            continue
        seen.add(rp)
        out.append(p)
    return out

def agy_hook_files():
    # Global agy customizations live in ~/.gemini/config/hooks.json (profiled
    # agy symlinks .gemini/config to ~/.gemini/config unless overridden).
    xs = [os.path.join(home, ".gemini", "config", "hooks.json")]
    for d in sorted(glob.glob(os.path.join(home, ".reflex", "profiles", "agy", "*", "home", ".gemini"))):
        if os.path.isdir(d):
            cfg = os.path.join(d, "config")
            if not os.path.islink(cfg):
                xs.append(os.path.join(cfg, "hooks.json"))
    return dedupe_paths(xs)

def legacy_agy_hook_files():
    # Clean up pre-0.1.121 hooks written under .gemini/antigravity-cli/hooks.json.
    xs = [os.path.join(home, ".gemini", "antigravity-cli", "hooks.json")]
    for d in sorted(glob.glob(os.path.join(home, ".reflex", "profiles", "agy", "*", "home", ".gemini", "antigravity-cli"))):
        if os.path.isdir(d):
            xs.append(os.path.join(d, "hooks.json"))
    return dedupe_paths(xs)

def clean_legacy_agy():
    for p in legacy_agy_hook_files():
        if not os.path.isfile(p):
            continue
        d = read_json(p)
        if isinstance(d, dict) and "reflex-gate" in d:
            del d["reflex-gate"]
            if d:
                write_json(p, d)
            else:
                try:
                    os.unlink(p)
                except OSError:
                    write_json(p, d)

def claude_settings_files():
    xs = [os.path.join(home, ".claude", "settings.json")]
    for d in sorted(glob.glob(os.path.join(home, ".reflex", "profiles", "claude", "*", "claude"))):
        if os.path.isdir(d):
            p = os.path.join(d, "settings.json")
            if not os.path.islink(p):
                xs.append(p)
    return dedupe_paths(xs)

def pi_ext_files():
    xs = [os.path.join(home, ".pi", "agent", "extensions", "reflex-gate.ts")]
    for d in sorted(glob.glob(os.path.join(home, ".reflex", "profiles", "pi", "*", "pi"))):
        if os.path.isdir(d):
            ext_dir = os.path.join(d, "extensions")
            if not os.path.islink(ext_dir):
                xs.append(os.path.join(ext_dir, "reflex-gate.ts"))
    return dedupe_paths(xs)

def opencode_plugin_files():
    xs = [os.path.join(home, ".config", "opencode", "plugins", "reflex-gate.ts")]
    for d in sorted(glob.glob(os.path.join(home, ".reflex", "profiles", "opencode", "*", "home", ".config"))):
        if os.path.isdir(d) and not os.path.islink(d):
            oc = os.path.join(d, "opencode")
            if not os.path.islink(oc):
                pl = os.path.join(oc, "plugins")
                if not os.path.islink(pl):
                    xs.append(os.path.join(pl, "reflex-gate.ts"))
    return dedupe_paths(xs)

def read_json(path):
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            v = json.load(f)
            return v if isinstance(v, dict) else {}
    except Exception:
        return None

def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".reflex-tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=2)
        f.write("\n")
    os.replace(tmp, path)

def ensure_gate_bin():
    os.makedirs(local_bin, exist_ok=True)
    if os.path.islink(gate_bin) or os.path.exists(gate_bin):
        os.unlink(gate_bin)
    os.symlink(script_src, gate_bin)

def is_claude_entry(group):
    if not isinstance(group, dict):
        return False
    hooks = group.get("hooks")
    if not isinstance(hooks, list):
        return False
    return any(isinstance(h, dict) and "reflex-gate claude" in str(h.get("command", "")) for h in hooks)

def check_status():
    res = {"agy": False, "claude": False, "pi": False, "opencode": False, "codex": "tui"}
    agy_f = agy_hook_files()[0]
    d = read_json(agy_f)
    res["agy"] = isinstance(d, dict) and "reflex-gate" in d

    cl_f = claude_settings_files()[0]
    dc = read_json(cl_f)
    if isinstance(dc, dict) and isinstance(dc.get("hooks"), dict):
        pre = dc["hooks"].get("PreToolUse")
        perm = dc["hooks"].get("PermissionRequest")
        has_pre = isinstance(pre, list) and any(is_claude_entry(g) for g in pre)
        has_perm = isinstance(perm, list) and any(is_claude_entry(g) for g in perm)
        res["claude"] = has_perm or has_pre

    res["pi"] = os.path.isfile(pi_ext_files()[0])
    res["opencode"] = os.path.isfile(opencode_plugin_files()[0])
    return res

if sub == "status":
    st = check_status()
    if as_json:
        print(json.dumps(st))
    else:
        for k in ("agy", "claude", "pi", "opencode", "codex"):
            v = st[k]
            label = "installed" if v is True else ("not installed" if v is False else str(v))
            print(f"{k}: {label}")
    sys.exit(0)

if sub == "install":
    ensure_gate_bin()
    if "agy" in targets:
        entry = {
            "enabled": True,
            "PreToolUse": [
                {
                    "matcher": "run_command",
                    "hooks": [{"type": "command", "command": f"{shlex.quote(gate_bin)} agy", "timeout": 20}],
                }
            ],
        }
        for p in agy_hook_files():
            d = read_json(p)
            if d is None:
                continue
            d["reflex-gate"] = entry
            write_json(p, d)
        clean_legacy_agy()

    if "claude" in targets:
        # PermissionRequest fires ONLY when Claude Code is about to show a prompt
        # (0 Jev calls on allow-listed commands while Present). PreToolUse with
        # --away-only adds overnight Away-mode gating even on allow-listed commands.
        perm_entry = {
            "matcher": "Bash",
            "hooks": [{"type": "command", "command": f"{shlex.quote(gate_bin)} claude", "timeout": 20}],
        }
        pre_entry = {
            "matcher": "Bash",
            "hooks": [{"type": "command", "command": f"{shlex.quote(gate_bin)} claude --away-only", "timeout": 20}],
        }
        for p in claude_settings_files():
            d = read_json(p)
            if d is None:
                continue
            hooks = d.get("hooks")
            if not isinstance(hooks, dict):
                hooks = {}
                d["hooks"] = hooks
            for ev_name, entry in (("PermissionRequest", perm_entry), ("PreToolUse", pre_entry)):
                cur = hooks.get(ev_name)
                if not isinstance(cur, list):
                    cur = []
                cur = [g for g in cur if not is_claude_entry(g)]
                cur.append(entry)
                hooks[ev_name] = cur
            write_json(p, d)

    if "pi" in targets:
        src = find_integration(os.path.join("pi", "reflex-gate.ts"))
        if src:
            for p in pi_ext_files():
                os.makedirs(os.path.dirname(p), exist_ok=True)
                shutil.copyfile(src, p)

    if "opencode" in targets:
        src = find_integration(os.path.join("opencode", "reflex-gate.ts"))
        if src:
            for p in opencode_plugin_files():
                os.makedirs(os.path.dirname(p), exist_ok=True)
                shutil.copyfile(src, p)

    print(json.dumps(check_status()) if as_json else "installed reflex gate hooks")
    sys.exit(0)

if sub == "uninstall":
    if "agy" in targets:
        for p in agy_hook_files():
            if not os.path.isfile(p):
                continue
            d = read_json(p)
            if isinstance(d, dict) and "reflex-gate" in d:
                del d["reflex-gate"]
                write_json(p, d)
        clean_legacy_agy()

    if "claude" in targets:
        for p in claude_settings_files():
            if not os.path.isfile(p):
                continue
            d = read_json(p)
            if not isinstance(d, dict) or not isinstance(d.get("hooks"), dict):
                continue
            changed = False
            for ev_name in ("PermissionRequest", "PreToolUse"):
                cur = d["hooks"].get(ev_name)
                if isinstance(cur, list):
                    kept = [g for g in cur if not is_claude_entry(g)]
                    if len(kept) != len(cur):
                        changed = True
                        if kept:
                            d["hooks"][ev_name] = kept
                        else:
                            d["hooks"].pop(ev_name, None)
            if changed:
                if not d["hooks"]:
                    d.pop("hooks", None)
                write_json(p, d)

    if "pi" in targets:
        for p in pi_ext_files():
            if os.path.isfile(p) or os.path.islink(p):
                os.unlink(p)

    if "opencode" in targets:
        for p in opencode_plugin_files():
            if os.path.isfile(p) or os.path.islink(p):
                os.unlink(p)

    print(json.dumps(check_status()) if as_json else "removed reflex gate hooks")
    sys.exit(0)
PY
    ;;
esac

# 1. Zero-overhead guard: only activate inside a Reflex terminal.
[ -n "${HC_TERMINAL_ID:-}${HERDR_PANE_ID:-}" ] || exit 0

HARNESS="$SUB"
[ -n "$HARNESS" ] || exit 0

SOCK="${REFLEX_GATE_SOCKET:-${REFLEX_DATA:-$REAL_HOME/Library/Application Support/Reflex}/gate.sock}"
[ -S "$SOCK" ] || exit 0

PANE="${HC_TERMINAL_ID:-${HERDR_PANE_ID:-}}"
PROFILE="${REFLEX_HARNESS_PROFILE:-}"
case "$PROFILE" in
  *\[*\]) PROFILE="${PROFILE#*\[}"; PROFILE="${PROFILE%\]}" ;;
esac

AWAY_ONLY=0
for _arg in "$@"; do
  [ "$_arg" = "--away-only" ] && AWAY_ONLY=1
done

# Pass the script via -c (never a heredoc) so stdin stays attached to the hook payload.
exec python3 -c '
import json, socket, sys

harness, sock_path, pane, profile, away_only_flag = sys.argv[1:6]
away_only = away_only_flag == "1"

try:
    raw = sys.stdin.read()
    if not raw.strip():
        sys.exit(0)
    data = json.loads(raw)
except Exception:
    sys.exit(0)

if not isinstance(data, dict):
    sys.exit(0)

req = None
hook_event = ""
if harness == "agy":
    tc = data.get("toolCall") or data.get("tool_call") or {}
    name = str(tc.get("name") or "").lower().replace("cortex_step_type_", "")
    if name != "run_command":
        sys.exit(0)
    args = tc.get("args") or {}
    cmd = args.get("CommandLine") or args.get("commandLine") or args.get("command") or ""
    if not isinstance(cmd, str) or not cmd.strip():
        sys.exit(0)
    raw_bypass = args.get("BypassSandbox") if "BypassSandbox" in args else args.get("bypassSandbox")
    bypass = raw_bypass is True or (isinstance(raw_bypass, str) and raw_bypass.strip().lower() == "true")
    hook_event = data.get("hookEventName") or data.get("hook_event_name") or "PreToolUse"
    req = {
        "harness": "agy",
        "hookEvent": hook_event,
        "pane": pane,
        "profile": profile,
        "session": data.get("conversationId") or data.get("conversation_id") or "",
        "cwd": data.get("cwd") or "",
        "transcriptPath": data.get("transcriptPath") or data.get("transcript_path") or "",
        "lastUserInput": data.get("lastUserInput") or data.get("last_user_input") or "",
        "tool": "run_command",
        "command": cmd,
        "reason": args.get("toolSummary") or args.get("tool_summary") or "",
        "sandboxed": not bypass,
        "awayOnly": away_only,
    }
elif harness == "claude":
    name = data.get("tool_name") or ""
    if name not in ("Bash", "bash"):
        sys.exit(0)
    ti = data.get("tool_input") or {}
    cmd = ti.get("command") or ""
    if not isinstance(cmd, str) or not cmd.strip():
        sys.exit(0)
    hook_event = data.get("hook_event_name") or "PreToolUse"
    req = {
        "harness": "claude",
        "hookEvent": hook_event,
        "pane": pane,
        "profile": profile,
        "session": data.get("session_id") or "",
        "cwd": data.get("cwd") or "",
        "transcriptPath": data.get("transcript_path") or "",
        "lastUserInput": "",
        "tool": "Bash",
        "command": cmd,
        "reason": ti.get("description") or "",
        "sandboxed": False,
        "awayOnly": away_only,
    }
else:
    sys.exit(0)

try:
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(18.0)
    s.connect(sock_path)
    s.sendall((json.dumps(req) + "\n").encode("utf-8"))
    chunks = []
    while True:
        b = s.recv(65536)
        if not b:
            break
        chunks.append(b)
        if b"\n" in b:
            break
    s.close()
    line = b"".join(chunks).split(b"\n", 1)[0].decode("utf-8", "replace").strip()
    if not line:
        sys.exit(0)
    resp = json.loads(line)
except Exception:
    sys.exit(0)

decision = resp.get("decision") or "ask"
reason = resp.get("reason") or resp.get("summary") or ""
if decision not in ("allow", "deny"):
    sys.exit(0)

if harness == "agy":
    # In agy PreToolUse, "allow" delegates to default policy (still prompting on
    # BypassSandbox); "auto_approve" actually bypasses the confirmation prompt
    # while still honoring explicit user Deny rules.
    out = {"decision": "auto_approve" if decision == "allow" else decision}
    if reason:
        out["reason"] = reason
    sys.stdout.write(json.dumps(out) + "\n")
elif harness == "claude":
    if hook_event == "PermissionRequest":
        dec_obj = {"behavior": decision}
        if decision == "deny":
            dec_obj["message"] = reason or "Blocked by Reflex permission gate."
        out = {
            "hookSpecificOutput": {
                "hookEventName": "PermissionRequest",
                "decision": dec_obj,
            }
        }
    else:
        out = {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": decision,
                "permissionDecisionReason": reason or ("Reflex Jev gate: " + decision),
            }
        }
    sys.stdout.write(json.dumps(out) + "\n")
' "$HARNESS" "$SOCK" "$PANE" "$PROFILE" "$AWAY_ONLY"
