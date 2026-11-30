#!/bin/sh
# Reflex permission gate hook adapter & installer.
#
# Hook runtime (called by agy / claude PreToolUse):
#   reflex-gate.sh agy
#   reflex-gate.sh claude
#   Strictly inert outside Reflex-managed terminals (HC_TERMINAL_ID / HERDR_PANE_ID)
#   and always fails open (exit 0, empty stdout) on any error or when reflexd is off.
#
# Management & inspection (called by `reflex gate ...`, `reflex permissions ...`, and Reflex Settings):
#   reflex-gate.sh install [agy|claude|pi|opencode...]
#   reflex-gate.sh uninstall [agy|claude|pi|opencode...]
#   reflex-gate.sh status [--json]
#   reflex-gate.sh log [--deferred] [--verdict V,...] [--pane P|--mine] [--session S] [--cwd DIR] [--harness H] [--since DUR] [--active] [--limit N|--all] [--json]
#   reflex-gate.sh deferred [same filters as log]
#   reflex-gate.sh state [--json]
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
  log|list|deferred|state)
    DATA_DIR="${REFLEX_DATA:-$REAL_HOME/Library/Application Support/Reflex}"
    SOCK="${REFLEX_GATE_SOCKET:-$DATA_DIR/gate.sock}"
    LOG_PATH="${REFLEX_GATE_LOG:-$DATA_DIR/gate-log.jsonl}"
    exec python3 - "$SUB" "$SOCK" "$LOG_PATH" "$@" <<'PY'
import datetime, json, os, re, socket, sys, time

sub, sock_path, log_path = sys.argv[1:4]
args = sys.argv[4:]

def usage():
    print(
        "Usage:\n"
        "  reflex gate log [options]       View permission gate decision log\n"
        "  reflex gate deferred [options]  View deferred and blocked actions\n"
        "  reflex gate state [--json]      View live Permission Guard state & counts\n\n"
        "Options:\n"
        "  --deferred           Filter to defer and reject_hard decisions\n"
        "  --verdict LIST       Comma-separated verdicts: defer,reject_hard,ask,approve\n"
        "  --pane PANE          Filter by pane id (e.g. t14m or workbench/t3)\n"
        "  --mine               Filter to current Reflex terminal ($HC_TERMINAL_ID)\n"
        "  --session ID         Filter by agent session id\n"
        "  --cwd PATH           Filter by working directory prefix/substring\n"
        "  --harness NAME       Filter by harness (claude, agy, codex, pi, opencode)\n"
        "  --since DUR|MS       Only entries since duration (30m, 2h, 7d) or epoch ms\n"
        "  --active             Only entries belonging to currently running sessions\n"
        "  --limit N | --all    Max entries to return (default 50; --all returns all)\n"
        "  --json               Output structured JSON"
    )

if any(a in ("-h", "--help") for a in args):
    usage()
    sys.exit(0)

def parse_since(raw):
    s = raw.strip()
    m = re.fullmatch(r"(\d+)\s*([smhdw])", s, re.IGNORECASE)
    if m:
        n = int(m.group(1))
        unit = m.group(2).lower()
        mult = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}[unit]
        return int((time.time() - n * mult) * 1000)
    if s.isdigit():
        v = int(s)
        return v if v >= 1_000_000_000_000 else v * 1000
    raise SystemExit(f"reflex gate: invalid --since value: {raw!r} (use e.g. 30m, 2h, 7d, or epoch ms)")

as_json = False
verdicts = ["defer", "reject_hard"] if sub == "deferred" else []
pane = ""
session = ""
cwd = ""
harness = ""
since_ms = 0
active_only = False
limit = 50

i = 0
while i < len(args):
    a = args[i]
    if a == "--json":
        as_json = True
    elif a == "--deferred":
        verdicts = ["defer", "reject_hard"]
    elif a == "--active":
        active_only = True
    elif a == "--all":
        limit = 0
    elif a == "--mine":
        pane = os.environ.get("HC_TERMINAL_ID") or os.environ.get("HERDR_PANE_ID") or ""
        if not pane:
            raise SystemExit("reflex gate: --mine requires HC_TERMINAL_ID or HERDR_PANE_ID")
    elif a in ("--verdict", "--pane", "--session", "--cwd", "--harness", "--since", "--limit"):
        if i + 1 >= len(args):
            raise SystemExit(f"reflex gate: {a} requires a value")
        val = args[i + 1]
        i += 1
        if a == "--verdict":
            verdicts = [x.strip() for x in val.split(",") if x.strip()]
        elif a == "--pane":
            pane = val.strip()
        elif a == "--session":
            session = val.strip()
        elif a == "--cwd":
            cwd = val.strip()
        elif a == "--harness":
            harness = val.strip()
        elif a == "--since":
            since_ms = parse_since(val)
        elif a == "--limit":
            limit = max(0, int(val))
    else:
        raise SystemExit(f"reflex gate {sub}: unknown option {a!r} (try --help)")
    i += 1

def query_socket(payload):
    if not os.path.exists(sock_path):
        return None
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(5.0)
        s.connect(sock_path)
        s.sendall((json.dumps(payload) + "\n").encode("utf-8"))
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
        return json.loads(line) if line else None
    except Exception:
        return None

def load_offline():
    events = []
    if os.path.isfile(log_path):
        with open(log_path, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                t = line.strip()
                if not t:
                    continue
                try:
                    ev = json.loads(t)
                    if isinstance(ev, dict) and isinstance(ev.get("at"), (int, float)):
                        events.append(ev)
                except Exception:
                    pass
    events.sort(key=lambda e: e.get("at", 0), reverse=True)
    counts = {"total": len(events), "activeSession": 0, "approve": 0, "defer": 0, "reject_hard": 0, "ask": 0}
    for e in events:
        v = e.get("verdict") or "ask"
        rv = e.get("rawVerdict") or v
        eff = rv if (v == "ask" and rv != "ask") else v
        if eff in counts:
            counts[eff] += 1
        else:
            counts["ask"] += 1

    vset = set(verdicts) if verdicts else None
    out = []
    for e in events:
        if since_ms and e.get("at", 0) < since_ms:
            continue
        if vset and e.get("verdict") not in vset and not (e.get("shadow") and e.get("rawVerdict") in vset):
            continue
        ep = str(e.get("pane") or "")
        if pane and ep != pane and not ("/" not in pane and ep.endswith("/" + pane)):
            continue
        if session and str(e.get("session") or "") != session:
            continue
        if harness and str(e.get("harness") or "") != harness:
            continue
        ecwd = str(e.get("cwd") or "")
        if cwd and ecwd != cwd and not ecwd.startswith(cwd + "/") and cwd not in ecwd:
            continue
        if active_only:
            continue
        out.append(e)
        if limit > 0 and len(out) >= limit:
            break
    return {
        "ok": True,
        "offline": True,
        "logPath": log_path,
        "counts": counts,
        "activePanes": [],
        "activeSessions": [],
        "events": out,
    }

if sub == "state":
    resp = query_socket({"op": "state"})
    if resp is None:
        resp = load_offline()
    if as_json:
        print(json.dumps(resp, indent=2))
        sys.exit(0)
    counts = resp.get("counts") or {}
    if resp.get("offline"):
        print(f"Permission Guard: offline (reading {resp.get('logPath', log_path)})")
    else:
        presence = "away" if resp.get("isAway") else "present"
        shadow = " · shadow" if resp.get("shadow") else ""
        print(f"Permission Guard: {resp.get('mode', '?')} · {presence} (idle {resp.get('idleSec', 0)}s){shadow}")
    print(
        f"Log: {counts.get('total', 0)} total "
        f"({counts.get('activeSession', 0)} active-session, "
        f"{counts.get('defer', 0)} deferred, "
        f"{counts.get('reject_hard', 0)} blocked, "
        f"{counts.get('ask', 0)} escalated, "
        f"{counts.get('approve', 0)} approved)"
    )
    print(f"File: {resp.get('logPath', log_path)}")
    sys.exit(0)

req = {"op": "log", "limit": limit}
if verdicts:
    req["verdicts"] = verdicts
if pane:
    req["pane"] = pane
if session:
    req["session"] = session
if cwd:
    req["cwd"] = cwd
if harness:
    req["harness"] = harness
if since_ms:
    req["sinceMs"] = since_ms
if active_only:
    req["activeOnly"] = True

resp = query_socket(req)
if resp is None:
    resp = load_offline()

if as_json:
    print(json.dumps(resp, indent=2))
    sys.exit(0)

counts = resp.get("counts") or {}
active_panes = set(resp.get("activePanes") or [])
active_sessions = set(resp.get("activeSessions") or [])
events = resp.get("events") or []

if resp.get("offline"):
    hdr = f"Permission log (offline: {resp.get('logPath', log_path)})"
else:
    presence = "away" if resp.get("isAway") else "present"
    hdr = f"Permission Guard: {resp.get('mode', '?')} · {presence}"
print(
    f"{hdr} · {counts.get('total', len(events))} logged "
    f"({counts.get('defer', 0)} deferred, {counts.get('reject_hard', 0)} blocked, "
    f"{counts.get('ask', 0)} escalated, {counts.get('approve', 0)} approved)"
)

if not events:
    label = "deferred or blocked" if verdicts == ["defer", "reject_hard"] else "matching"
    print(f"No {label} permission decisions found.")
    sys.exit(0)

badges = {"approve": "APPROVED", "defer": "DEFERRED", "reject_hard": "BLOCKED", "ask": "ESCALATED"}
for e in events:
    at_ms = int(e.get("at") or 0)
    ts = datetime.datetime.fromtimestamp(at_ms / 1000.0).strftime("%Y-%m-%d %H:%M:%S") if at_ms > 0 else "unknown"
    v = e.get("rawVerdict") or e.get("verdict") or "ask"
    badge = badges.get(v, v.upper())
    if e.get("shadow"):
        badge = "SHADOW:" + badge
    ep = str(e.get("pane") or "")
    es = str(e.get("session") or "")
    is_act = (ep and ep in active_panes) or (es and es in active_sessions)
    act_tag = " [active]" if is_act else ""
    harness_name = str(e.get("harness") or "unknown")
    if e.get("profile"):
        harness_name = f"{harness_name}[{e['profile']}]"
    ecwd = str(e.get("cwd") or "")
    folder = os.path.basename(ecwd.rstrip("/")) if ecwd else ""
    where = " · ".join([x for x in (harness_name, ep or None, folder or None) if x])
    print(f"\n{ts}  [{badge}]{act_tag}  {where}  ({e.get('source', 'tui')})")
    if e.get("command"):
        print(f"  cmd:    {e['command']}")
    if e.get("reason"):
        print(f"  reason: {e['reason']}")
    if es:
        print(f"  sess:   {es}")
PY
    ;;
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
