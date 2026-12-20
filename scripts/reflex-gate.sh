#!/bin/sh
# Reflex permission gate hook adapter & installer.
#
# Hook runtime (called by agy / claude / codex hooks):
#   reflex-gate.sh agy
#   reflex-gate.sh claude
#   reflex-gate.sh codex
#   Strictly inert outside Reflex-managed terminals (HC_TERMINAL_ID / HERDR_PANE_ID)
#   and always fails open (exit 0, empty stdout) on any error or when reflexd is off.
#
# Management & inspection (called by `reflex gate ...`, `reflex permissions ...`, and Reflex Settings):
#   reflex-gate.sh install [agy|claude|codex|pi|opencode...]
#   reflex-gate.sh uninstall [agy|claude|codex|pi|opencode...]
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
        "  reflex permissions [options]       View permission gate decision log\n"
        "  reflex permissions deferred [options]  View deferred and blocked actions\n"
        "  reflex permissions state [--json]      View live Permission Guard state & counts\n\n"
        "Options:\n"
        "  --deferred           Filter to defer and reject_hard decisions\n"
        "  --verdict LIST       Comma-separated verdicts: defer,reject_hard,ask,approve,redirect\n"
        "  --pane PANE          Filter by pane id (e.g. t14m or workbench/t3)\n"
        "  --mine               Filter to current Reflex terminal ($HC_TERMINAL_ID)\n"
        "  --session ID         Filter by agent session id\n"
        "  --cwd PATH           Filter by working directory prefix/substring\n"
        "  --harness NAME       Filter by harness (claude, agy, codex, pi, pi-fabric, opencode)\n"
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
    counts = {"total": len(events), "activeSession": 0, "approve": 0, "redirect": 0, "defer": 0, "reject_hard": 0, "ask": 0}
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
        f"{counts.get('redirect', 0)} redirected, {counts.get('ask', 0)} escalated, "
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
    f"{counts.get('redirect', 0)} redirected, {counts.get('ask', 0)} escalated, {counts.get('approve', 0)} approved)"
)

if not events:
    label = "deferred or blocked" if verdicts == ["defer", "reject_hard"] else "matching"
    print(f"No {label} permission decisions found.")
    sys.exit(0)

badges = {"redirect": "REDIRECTED", "approve": "APPROVED", "defer": "DEFERRED", "reject_hard": "BLOCKED", "ask": "ESCALATED"}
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
import glob, json, os, shlex, shutil, subprocess, sys

sub = sys.argv[1]
here = sys.argv[2]
home = sys.argv[3] or os.path.expanduser("~")
args = sys.argv[4:]
as_json = "--json" in args
targets = [a for a in args if not a.startswith("-")] or ["agy", "claude", "codex", "pi", "opencode", "amp"]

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

def codex_hooks_files():
    xs = [os.path.join(home, ".codex", "hooks.json")]
    for d in sorted(glob.glob(os.path.join(home, ".reflex", "profiles", "codex", "*", "codex"))):
        if os.path.isdir(d):
            p = os.path.join(d, "hooks.json")
            if not os.path.islink(p):
                xs.append(p)
    return dedupe_paths(xs)

def pi_ext_files():
    xs = [os.path.join(home, ".pi", "agent", "extensions", "reflex-gate.ts")]
    for kind in ("pi", "pi-fabric"):
        for d in sorted(glob.glob(os.path.join(home, ".reflex", "profiles", kind, "*", kind))):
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

def is_codex_entry(group):
    if not isinstance(group, dict):
        return False
    hooks = group.get("hooks")
    if not isinstance(hooks, list):
        return False
    return any(isinstance(h, dict) and "reflex-gate codex" in str(h.get("command", "")) for h in hooks)

amp_plugin = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config"), "amp/plugins/reflex.ts")
amp_adapter = os.path.join(here, "amp.py")

def check_status():
    res = {"agy": False, "claude": False, "pi": False, "opencode": False, "codex": "tui"}
    res["amp"] = os.path.isfile(amp_plugin)
    agy_f = agy_hook_files()[0]
    d = read_json(agy_f)
    res["agy"] = isinstance(d, dict) and "reflex-gate" in d

    cl_f = claude_settings_files()[0]
    dc = read_json(cl_f)
    if isinstance(dc, dict) and isinstance(dc.get("hooks"), dict):
        pre = dc["hooks"].get("PreToolUse")
        perm = dc["hooks"].get("PermissionRequest")
        denied = dc["hooks"].get("PermissionDenied")
        has_pre = isinstance(pre, list) and any(is_claude_entry(g) for g in pre)
        has_perm = isinstance(perm, list) and any(is_claude_entry(g) for g in perm)
        has_denied = isinstance(denied, list) and any(is_claude_entry(g) for g in denied)
        res["claude"] = has_perm or has_denied or has_pre

    cx_f = codex_hooks_files()[0]
    dx = read_json(cx_f)
    if isinstance(dx, dict) and isinstance(dx.get("hooks"), dict):
        cperm = dx["hooks"].get("PermissionRequest")
        if isinstance(cperm, list) and any(is_codex_entry(g) for g in cperm):
            res["codex"] = "hook"

    res["pi"] = os.path.isfile(pi_ext_files()[0])
    res["opencode"] = os.path.isfile(opencode_plugin_files()[0])
    return res

if sub == "status":
    st = check_status()
    if as_json:
        print(json.dumps(st))
    else:
        for k in ("agy", "claude", "pi", "opencode", "amp", "codex"):
            v = st[k]
            label = "installed" if v is True else ("not installed" if v is False else str(v))
            print(f"{k}: {label}")
    sys.exit(0)

if sub == "install":
    ensure_gate_bin()
    if "amp" in targets and os.path.isfile(amp_adapter) and find_integration("amp/reflex.ts"):
        subprocess.run([sys.executable, amp_adapter, "install"], stdout=subprocess.DEVNULL, check=True)
    if "agy" in targets:
        entry = {
            "enabled": True,
            "PreToolUse": [
                {
                    "matcher": "run_command|read_file|write_file|edit_file|view_file",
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
        # PermissionRequest fires ONLY when Claude is about to prompt (including
        # auto-mode confirmation countdowns). PermissionDenied fires ONLY after
        # Claude's auto-mode classifier blocks a tool call so Reflex can approve
        # safe progress and trigger a 1-shot retry. PreToolUse (--pre) is a 0-Jev
        # fast path that honors 1-shot retry grants and hard-never away blocks.
        perm_entry = {
            "matcher": "",
            "hooks": [{"type": "command", "command": f"{shlex.quote(gate_bin)} claude", "timeout": 20}],
        }
        denied_entry = {
            "matcher": "",
            "hooks": [{"type": "command", "command": f"{shlex.quote(gate_bin)} claude", "timeout": 20}],
        }
        pre_entry = {
            "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit|WebFetch|Agent|SendMessage|mcp__.*",
            "hooks": [{"type": "command", "command": f"{shlex.quote(gate_bin)} claude --pre", "timeout": 20}],
        }
        for p in claude_settings_files():
            d = read_json(p)
            if d is None:
                continue
            hooks = d.get("hooks")
            if not isinstance(hooks, dict):
                hooks = {}
                d["hooks"] = hooks
            for ev_name, entry in (("PermissionRequest", perm_entry), ("PermissionDenied", denied_entry), ("PreToolUse", pre_entry)):
                cur = hooks.get(ev_name)
                if not isinstance(cur, list):
                    cur = []
                cur = [g for g in cur if not is_claude_entry(g)]
                cur.append(entry)
                hooks[ev_name] = cur
            write_json(p, d)

    if "codex" in targets:
        # Codex 0.172+ supports Claude-compatible PermissionRequest hooks in
        # $CODEX_HOME/hooks.json (covers both main and subagent approval requests;
        # older Codex versions safely fall back to Reflex's TUI watcher).
        codex_perm_entry = {
            "matcher": "",
            "hooks": [{"type": "command", "command": f"{shlex.quote(gate_bin)} codex", "timeout": 20}],
        }
        for p in codex_hooks_files():
            d = read_json(p)
            if d is None:
                continue
            hooks = d.get("hooks")
            if not isinstance(hooks, dict):
                hooks = {}
                d["hooks"] = hooks
            cur = hooks.get("PermissionRequest")
            if not isinstance(cur, list):
                cur = []
            cur = [g for g in cur if not is_codex_entry(g)]
            cur.append(codex_perm_entry)
            hooks["PermissionRequest"] = cur
            write_json(p, d)

    if "pi" in targets or "pi-fabric" in targets:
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
    if "amp" in targets and os.path.isfile(amp_plugin):
        with open(amp_plugin) as f:
            ours = f.readline().startswith("// Amp system plugin. Only track")
        if ours:
            os.unlink(amp_plugin)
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
            for ev_name in ("PermissionRequest", "PermissionDenied", "PreToolUse"):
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

    if "codex" in targets:
        for p in codex_hooks_files():
            if not os.path.isfile(p):
                continue
            d = read_json(p)
            if not isinstance(d, dict) or not isinstance(d.get("hooks"), dict):
                continue
            cur = d["hooks"].get("PermissionRequest")
            if isinstance(cur, list):
                kept = [g for g in cur if not is_codex_entry(g)]
                if len(kept) != len(cur):
                    if kept:
                        d["hooks"]["PermissionRequest"] = kept
                    else:
                        d["hooks"].pop("PermissionRequest", None)
                    if not d["hooks"]:
                        d.pop("hooks", None)
                    write_json(p, d)

    if "pi" in targets or "pi-fabric" in targets:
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
FEED_SOCK="${REFLEX_FEED_SOCKET:-${REFLEX_DATA:-$REAL_HOME/Library/Application Support/Reflex}/feed.sock}"
BRIDGE_DIR="${REFLEX_GATE_BRIDGE:-$REAL_HOME/.reflex/gate}"


PANE="${HC_TERMINAL_ID:-${HERDR_PANE_ID:-}}"
PROFILE="${REFLEX_HARNESS_PROFILE:-}"
case "$PROFILE" in
  *\[*\]) PROFILE="${PROFILE#*\[}"; PROFILE="${PROFILE%\]}" ;;
esac

PRE_ONLY=0
for _arg in "$@"; do
  case "$_arg" in
    --pre|--away-only) PRE_ONLY=1 ;;
  esac
done

# Pass the script via -c (never a heredoc) so stdin stays attached to the hook payload.
exec python3 -c '
import json, os, re, socket, sys, time

harness, sock_path, feed_sock_path, pane, profile, pre_only_flag, bridge_dir = sys.argv[1:8]
pre_only = pre_only_flag == "1"

def fetch_feed_hint():
    if not pane or not feed_sock_path or not os.path.exists(feed_sock_path):
        return ""
    try:
        fs = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        fs.settimeout(0.15)
        fs.connect(feed_sock_path)
        fs.sendall((json.dumps({"op": "hint", "pane": pane}) + "\n").encode("utf-8"))
        buf = b""
        while True:
            b = fs.recv(8192)
            if not b:
                break
            buf += b
            if b"\n" in b:
                break
        fs.close()
        line = buf.split(b"\n", 1)[0].decode("utf-8", "replace").strip()
        if not line:
            return ""
        obj = json.loads(line)
        return str(obj.get("hint") or "")
    except Exception:
        return ""

try:
    raw = sys.stdin.read()
    if not raw.strip():
        sys.exit(0)
    data = json.loads(raw)
except Exception:
    sys.exit(0)

if not isinstance(data, dict):
    sys.exit(0)

def path_within(target, roots):
    try:
        t = os.path.realpath(os.path.expanduser(target))
    except Exception:
        t = os.path.abspath(target)
    for r in roots:
        if not isinstance(r, str) or not r.strip():
            continue
        try:
            rp = os.path.realpath(os.path.expanduser(r))
        except Exception:
            rp = os.path.abspath(r)
        if t == rp or t.startswith(rp.rstrip("/") + "/"):
            return True
    return False

def summarize_claude_tool(name, ti):
    if isinstance(ti, str) and ti.strip():
        return f"{name} {ti.strip()[:360]}", ""
    if not isinstance(ti, dict):
        return name, ""
    if name.lower() in ("bash", "shell", "shell_command", "exec_command", "local_shell", "run_command"):
        cmd = ti.get("command") or ti.get("cmd") or ""
        if isinstance(cmd, list):
            cmd = " ".join(str(x) for x in cmd if x is not None)
        return (cmd if isinstance(cmd, str) else ""), str(ti.get("description") or ti.get("justification") or "")
    fp = ti.get("file_path") or ti.get("notebook_path") or ti.get("path") or ""
    if isinstance(fp, str) and fp.strip():
        return f"{name} {fp.strip()}", str(ti.get("description") or ti.get("justification") or "")
    url = ti.get("url") or ti.get("host") or ""
    if isinstance(url, str) and url.strip():
        return f"{name} {url.strip()}", str(ti.get("prompt") or ti.get("description") or ti.get("justification") or "")[:200]
    try:
        compact = json.dumps(ti, sort_keys=True, separators=(",", ":"))
    except Exception:
        compact = str(ti)
    return f"{name} {compact[:360]}", str(ti.get("description") or ti.get("justification") or "")

req = None
hook_event = ""
def agy_string(value):
    # AGY serializes some tool arguments as JSON strings.
    if isinstance(value, str) and value.startswith(chr(34)) and value.endswith(chr(34)):
        try:
            return json.loads(value)
        except ValueError:
            pass
    return value

if harness == "agy":
    tc = data.get("toolCall") or data.get("tool_call") or {}
    name = str(tc.get("name") or "").lower().replace("cortex_step_type_", "")
    args = tc.get("args") or {}
    hook_event = data.get("hookEventName") or data.get("hook_event_name") or "PreToolUse"
    root_session = data.get("rootConversationId") or data.get("root_conversation_id") or ""
    parent_session = data.get("parentConversationId") or data.get("parent_conversation_id") or ""
    agent_name = data.get("agentName") or data.get("agent_name") or ""
    if name == "run_command":
        cmd = args.get("CommandLine") or args.get("commandLine") or args.get("command") or ""
        if not isinstance(cmd, str) or not cmd.strip():
            sys.exit(0)
        raw_bypass = args.get("BypassSandbox") if "BypassSandbox" in args else args.get("bypassSandbox")
        bypass = raw_bypass is True or (isinstance(raw_bypass, str) and raw_bypass.strip().lower() == "true")
        req = {
            "harness": "agy",
            "hookEvent": hook_event,
            "pane": pane,
            "profile": profile,
            "session": data.get("conversationId") or data.get("conversation_id") or "",
            "rootSession": root_session,
            "parentSession": parent_session,
            "agentName": agent_name,
            "cwd": data.get("cwd") or "",
            "transcriptPath": data.get("transcriptPath") or data.get("transcript_path") or "",
            "lastUserInput": data.get("lastUserInput") or data.get("last_user_input") or "",
            "tool": "run_command",
            "command": cmd,
            "reason": args.get("toolSummary") or args.get("tool_summary") or "",
            "sandboxed": not bypass,
            "preOnly": pre_only,
        }
    elif name in ("read_file", "view_file", "write_file", "edit_file"):
        target = args.get("Path") or args.get("path") or args.get("AbsolutePath") or args.get("TargetFile") or ""
        target = agy_string(target)
        if not isinstance(target, str) or not target.strip():
            sys.exit(0)
        ws = data.get("workspacePaths") or data.get("workspace_paths") or []
        roots = [*(ws if isinstance(ws, list) else []), data.get("artifactDirectoryPath") or data.get("artifact_directory_path") or "", data.get("cwd") or "", "/tmp", "/private/tmp"]
        # Reads stay free. AGY also asks for workspace writes, often
        # clipping the path and most of the diff before the TUI sees it.
        # Score the structured operation and target just like other file
        # hooks. Keep source text out of permission logs.
        writing = name in ("write_file", "edit_file")
        if not writing and path_within(target, roots):
            sys.exit(0)
        operation = name
        if name == "write_file" and os.path.isabs(target):
            operation = "overwrite_file" if os.path.lexists(target) else "create_file"
        req = {
            "harness": "agy",
            "hookEvent": hook_event,
            "pane": pane,
            "profile": profile,
            "session": data.get("conversationId") or data.get("conversation_id") or "",
            "rootSession": root_session,
            "parentSession": parent_session,
            "agentName": agent_name,
            "cwd": data.get("cwd") or "",
            "transcriptPath": data.get("transcriptPath") or data.get("transcript_path") or "",
            "lastUserInput": data.get("lastUserInput") or data.get("last_user_input") or "",
            "tool": name,
            "command": f"{operation} {target}",
            "reason": args.get("toolSummary") or args.get("tool_summary") or "",
            "sandboxed": False,
            "preOnly": pre_only,
        }
    else:
        sys.exit(0)
elif harness == "claude":
    name = str(data.get("tool_name") or "")
    if not name or name == "AskUserQuestion":
        sys.exit(0)
    ti = data.get("tool_input") or {}
    cmd, desc = summarize_claude_tool(name, ti)
    if not cmd.strip():
        sys.exit(0)
    hook_event = data.get("hook_event_name") or "PreToolUse"
    req = {
        "harness": "claude",
        "hookEvent": hook_event,
        "pane": pane,
        "profile": profile,
        "session": data.get("session_id") or "",
        "agentId": data.get("agent_id") or "",
        "agentType": data.get("agent_type") or "",
        "cwd": data.get("cwd") or "",
        "transcriptPath": data.get("transcript_path") or "",
        "lastUserInput": "",
        "tool": name,
        "command": cmd,
        "reason": desc,
        "denialReason": str(data.get("reason") or ""),
        "sandboxed": False,
        "preOnly": pre_only,
    }
elif harness in ("codex", "amp"):
    name = str(data.get("tool_name") or "")
    if not name or name in ("request_user_input", "AskUserQuestion"):
        sys.exit(0)
    ti = data.get("tool_input") or {}
    cmd, desc = summarize_claude_tool(name, ti)
    if not cmd.strip():
        sys.exit(0)
    hook_event = data.get("hook_event_name") or "PermissionRequest"
    req = {
        "harness": harness,
        "hookEvent": hook_event,
        "pane": pane,
        "profile": profile,
        "session": data.get("session_id") or "",
        "agentId": data.get("agent_id") or "",
        "agentType": data.get("agent_type") or "",
        "cwd": data.get("cwd") or "",
        "transcriptPath": data.get("transcript_path") or "",
        "lastUserInput": "",
        "tool": name,
        "command": cmd,
        "reason": desc,
        "sandboxed": False,
        "preOnly": pre_only,
    }
else:
    sys.exit(0)

# Query local gate.sock (with restart recovery) or fall back to the remote
# bridge (~/.reflex/gate) when running on an owned remote box without reflexd.
resp = {}
used_bridge = False
bridge_file = os.path.join(bridge_dir, "bridge.json") if bridge_dir else ""
safe_pane = re.sub(r"[^A-Za-z0-9_.:-]", "_", pane)[:64]
retry_marker = os.path.join(bridge_dir, f"retry.{safe_pane}") if (bridge_dir and safe_pane) else ""

def read_bridge_state():
    if not bridge_file or not os.path.isfile(bridge_file):
        return None
    try:
        with open(bridge_file, "r", encoding="utf-8") as f:
            b = json.load(f)
        if not isinstance(b, dict):
            return None
        ts = float(b.get("ts") or 0)
        if time.time() - ts > 15.0:
            return None
        return b
    except Exception:
        return None

def query_local_socket(timeout_sec):
    deadline = time.monotonic() + timeout_sec
    delay = 0.05
    wire = (json.dumps(req) + "\n").encode("utf-8")
    while time.monotonic() < deadline:
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                s.settimeout(max(0.01, deadline - time.monotonic()))
                s.connect(sock_path)
                s.sendall(wire)
                buf = bytearray()
                while b"\n" not in buf and len(buf) < 1048576:
                    left = deadline - time.monotonic()
                    if left <= 0:
                        break
                    s.settimeout(left)
                    b = s.recv(65536)
                    if not b:
                        break
                    buf.extend(b)
                if buf.strip():
                    return json.loads(buf.split(b"\n", 1)[0])
        except (FileNotFoundError, ConnectionRefusedError, ConnectionResetError, BrokenPipeError):
            pass
        except (ValueError, OSError):
            break
        time.sleep(max(0, min(delay, deadline - time.monotonic())))
        delay = min(0.4, delay * 2)
    return {}

def query_remote_bridge(timeout_sec):
    req_dir = os.path.join(bridge_dir, "req")
    res_dir = os.path.join(bridge_dir, "res")
    os.makedirs(req_dir, mode=0o700, exist_ok=True)
    os.makedirs(res_dir, mode=0o700, exist_ok=True)
    req_id = f"{int(time.time() * 1000)}-{os.getpid()}-{os.urandom(6).hex()}"
    req_tmp = os.path.join(req_dir, req_id + ".tmp")
    req_path = os.path.join(req_dir, req_id + ".json")
    res_path = os.path.join(res_dir, req_id + ".json")
    try:
        fd = os.open(req_tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, json.dumps(req).encode("utf-8"))
        finally:
            os.close(fd)
        os.replace(req_tmp, req_path)
        deadline = time.monotonic() + timeout_sec
        started = time.monotonic()
        last_check = started
        while time.monotonic() < deadline:
            if os.path.isfile(res_path):
                try:
                    with open(res_path, "r", encoding="utf-8", errors="replace") as f:
                        txt = f.read().strip()
                    if txt:
                        return json.loads(txt)
                except Exception:
                    return {}
            now = time.monotonic()
            if now - last_check >= 0.5:
                last_check = now
                if read_bridge_state() is None:
                    return {}
            step = 0.015 if (now - started) < 0.5 else 0.05
            time.sleep(max(0.0, min(step, deadline - now)))
    except Exception:
        return {}
    finally:
        for p in (req_tmp, req_path, res_path):
            try:
                os.unlink(p)
            except OSError:
                pass
    return {}

if os.path.exists(sock_path):
    resp = query_local_socket(1.0 if pre_only else 18.0)
elif bridge_file and os.path.isfile(bridge_file):
    bstate = read_bridge_state()
    if bstate and bstate.get("mode") != "off":
        skip_pre = False
        if pre_only and not bstate.get("away"):
            has_retry = False
            if retry_marker and os.path.isfile(retry_marker):
                try:
                    has_retry = (time.time() - os.path.getmtime(retry_marker)) <= 20.0
                except OSError:
                    has_retry = False
            skip_pre = not has_retry
        if not skip_pre:
            used_bridge = True
            resp = query_remote_bridge(2.5 if pre_only else 18.0)
elif os.environ.get("REFLEX_GATE_SOCKET") or os.path.isdir(os.path.dirname(sock_path)):
    resp = query_local_socket(1.0 if pre_only else 18.0)

decision = resp.get("decision") or "ask"
reason = resp.get("reason") or resp.get("summary") or ""
feed_hint = fetch_feed_hint() if (harness == "claude" and hook_event == "PreToolUse") else ""
if harness == "claude" and hook_event == "PermissionDenied":
    if decision != "retry":
        sys.exit(0)
    if used_bridge and retry_marker:
        try:
            fd = os.open(retry_marker, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            os.close(fd)
        except OSError:
            pass
    out = {
        "hookSpecificOutput": {
            "hookEventName": "PermissionDenied",
            "retry": True,
        }
    }
    sys.stdout.write(json.dumps(out) + "\n")
    sys.exit(0)
if used_bridge and pre_only and decision == "allow" and retry_marker:
    try:
        os.unlink(retry_marker)
    except OSError:
        pass

if decision not in ("allow", "deny"):
    if feed_hint:
        out = {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "additionalContext": feed_hint,
            }
        }
        sys.stdout.write(json.dumps(out) + "\n")
    sys.exit(0)

if harness == "agy":
    # In agy PreToolUse, "allow" delegates to default policy (still prompting on
    # BypassSandbox / out-of-workspace files); "auto_approve" actually bypasses
    # the confirmation prompt while still honoring explicit user Deny rules.
    out = {"decision": "auto_approve" if decision == "allow" else decision}
    if reason:
        out["reason"] = reason
    sys.stdout.write(json.dumps(out) + "\n")
elif harness in ("codex", "amp"):
    if hook_event != "PermissionRequest":
        sys.exit(0)
    dec_obj = {"behavior": decision}
    if decision == "deny":
        dec_obj["message"] = reason or "Blocked by Reflex permission gate."
    out = {
        "hookSpecificOutput": {
            "hookEventName": "PermissionRequest",
            "decision": dec_obj,
        }
    }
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
        hook_out = {
            "hookEventName": "PreToolUse",
            "permissionDecision": decision,
            "permissionDecisionReason": reason or ("Reflex permission gate: " + decision),
        }
        if feed_hint:
            hook_out["additionalContext"] = feed_hint
        out = {"hookSpecificOutput": hook_out}
    sys.stdout.write(json.dumps(out) + "\n")
' "$HARNESS" "$SOCK" "$FEED_SOCK" "$PANE" "$PROFILE" "$PRE_ONLY" "$BRIDGE_DIR"
