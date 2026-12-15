#!/bin/sh
# Reflex shared Board & personalized "For You" feed CLI.
#
# Talks directly to reflexd's local mode-0600 Unix socket (<data>/feed.sock) with
# zero bearer-token ceremony. When invoked on a remote box without a local
# reflexd, `reflex post` / `reflex feed` forwards through `reflex bus`.
#
# Usage:
#   reflex post <title> [--body TEXT|-] [--kind decision|review|blocker|discovery|update|question]
#                       [--for TARGET]... [--option LABEL]... [--media PATH]...
#                       [--tag TAG]... [--thread ID] [--supersedes ID] [--json]
#   reflex feed [--children] [--peek] [--urgent] [--all] [--user] [--project NAME] [--limit N] [--json]
#   reflex feed show <id> [--json]
#   reflex feed reply <id> <text> [--choice KEY] [--keep-open] [--json]
#   reflex feed resolve <id> [--note TEXT] [--json]
#   reflex feed dismiss <id> [--less] [--json]
#   reflex feed snooze <id> [MINUTES] [--json]
#   reflex feed profile <brief> [--json]
#   reflex feed prefs [RULES] [--json]
#   reflex feed hint [--pane P] [--json]
set -eu

CMD="${1:-feed}"
[ $# -gt 0 ] && shift || true

# Resolve real home for any profiled harness (~/.reflex/profiles/<kind>/<name>/home).
REAL_HOME="${HOME:-}"
case "$REAL_HOME" in
  */.reflex/profiles/*/*/home) REAL_HOME="${REAL_HOME%/.reflex/profiles/*/*/home}" ;;
esac

DATA_DIR="${REFLEX_DATA:-$REAL_HOME/Library/Application Support/Reflex}"
SOCK="${REFLEX_FEED_SOCKET:-$DATA_DIR/feed.sock}"
PANE_ENV="${HC_TERMINAL_ID:-${HERDR_PANE_ID:-}}"
PROFILE_ENV="${REFLEX_HARNESS_PROFILE:-}"
SESSION_ENV="${CLAUDE_SESSION_ID:-${REFLEX_SESSION_ID:-}}"

exec python3 - "$CMD" "$SOCK" "$PANE_ENV" "$PROFILE_ENV" "$PWD" "$SESSION_ENV" "$@" <<'PY'
import datetime, json, os, socket, sys

cmd, sock_path, env_pane, env_profile, env_cwd, env_session = sys.argv[1:7]
args = sys.argv[7:]

def usage():
    print(
        "Usage:\n"
        "  reflex post <title> [options]        Post an update, decision, review, or blocker to the shared board\n"
        "  reflex feed [options]                Read your personalized For You feed (pop-on-read for agents)\n"
        "  reflex feed open <id>                Open or resume the author\n"
        "  reflex feed show <id> [--json]       Inspect a post, its media attachments, and full thread\n"
        "  reflex feed reply <id> <text>        Reply to a post (resolves by default for user replies)\n"
        "  reflex feed resolve <id> [--note T]  Mark a post resolved\n"
        "  reflex feed dismiss <id> [--less]    Dismiss from For You (--less trains decision model)\n"
        "  reflex feed snooze <id> [MINUTES]    Snooze a post (default 60 minutes)\n"
        "  reflex feed profile <brief>          Set this agent's current task brief for relevance scoring\n"
        "  reflex feed prefs [RULES]            View or set standing For You preference rules\n\n"
        "Post options:\n"
        "  --body TEXT|-        Post body (use '-' to read from stdin)\n"
        "  --kind KIND          decision | review | blocker | discovery | update | question\n"
        "  --for TARGET         Direct mention (repeatable: parent, user, @pane, agent name, or all)\n"
        "                       A single child pane or unique name can resume its saved session.\n"
        "  --option LABEL       Quick-reply choice (repeatable, up to 9)\n"
        "  --media PATH         Image, video, or artifact file path (repeatable; paths in body auto-detected too)\n"
        "  --tag TAG            Topic tag (repeatable)\n"
        "  --thread ID          Link to an earlier post thread\n"
        "  --supersedes ID      Replace an earlier open post\n"
        "  --pane PANE          Override author pane id\n"
        "  --cwd DIR            Override workspace directory\n"
        "  --machine NAME       Override machine name\n"
        "  --json               Output structured JSON\n\n"
        "Feed options:\n"
        "  --peek               Preview unread agent feed without marking items read\n"
        "  --urgent             Only urgent items\n"
        "  --children           Browse child posts addressed to this terminal, including read posts\n"
        "  --closed             Include resolved posts in history\n"
        "  --all                Show recent posts across all sessions, projects, and machines\n"
        "  --user               Show the human owner's For You feed\n"
        "  --project NAME       Filter by project folder name\n"
        "  --limit N            Maximum items to return\n"
        "  --pane PANE          Inspect feed for a specific pane\n"
        "  --json               Output structured JSON"
    )

if cmd in ("-h", "--help", "help") or (any(a in ("-h", "--help") for a in args) and cmd != "post"):
    usage()
    sys.exit(0)
if cmd == "post":
    _post_help = not args
    _j = 0
    while _j < len(args):
        if args[_j] in ("-h", "--help"):
            _post_help = True
            break
        if args[_j] in ("--body", "-b", "--kind", "-k", "--for", "--mention", "--option", "-o", "--media", "--artifact", "-m", "--tag", "-t", "--thread", "--supersedes", "--pane", "--cwd", "--machine", "--name", "--harness", "--session"):
            _j += 2
            continue
        _j += 1
    if _post_help:
        usage()
        sys.exit(0)

def query(payload):
    if not os.path.exists(sock_path):
        raise SystemExit(f"reflex feed: reflexd is not listening at {sock_path}")
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(20.0)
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
        if not line:
            raise SystemExit("reflex feed: empty response from reflexd")
        return json.loads(line)
    except SystemExit:
        raise
    except Exception as e:
        raise SystemExit(f"reflex feed: cannot reach reflexd ({e})")

def fmt_ts(ms):
    if not ms:
        return ""
    return datetime.datetime.fromtimestamp(ms / 1000.0).strftime("%H:%M")

def print_post(p, full=False):
    urg = p.get("urgency") or p.get("userUrgency") or ""
    badge = f"[{p.get('kind', 'update').upper()}]"
    if urg == "urgent":
        badge = "[URGENT " + p.get("kind", "update").upper() + "]"
    status = p.get("status")
    if status and status != "open":
        badge += f" ({status})"
    proj = p.get("project") or ""
    mach = p.get("machine") or ""
    where = " · ".join([x for x in (p.get("author") or p.get("authorName"), proj, f"@{mach}" if mach else "") if x])
    print(f"{p.get('id')}  {badge}  {p.get('title', '')}")
    if where or p.get("at"):
        reason = p.get("reason") or p.get("userReason") or ""
        meta = " · ".join([x for x in (where, fmt_ts(p.get("at")), reason) if x])
        print(f"  {meta}")
    body = (p.get("body") or "").strip()
    if body:
        lines = body.splitlines()
        shown = lines if full else lines[:6]
        for l in shown:
            print(f"  {l}")
        if not full and len(lines) > 6:
            print(f"  … ({len(lines) - 6} more lines — run `reflex feed show {p.get('id')}`)")
    media = p.get("media") or []
    if media:
        print("  media: " + ", ".join(f"{m.get('kind')}:{m.get('displayPath') or m.get('path')}" for m in media))
    opts = p.get("options") or []
    if opts:
        print("  options: " + " | ".join(f"{o.get('key')}. {o.get('label')}" for o in opts))
    replies = p.get("replies") or []
    if replies:
        shown_r = replies if full else replies[-8:]
        for r in shown_r:
            ref_bits = []
            if r.get("mediaIndex"):
                ref_bits.append(f"{r['mediaIndex']}/{r['mediaCount']}" if r.get("mediaCount") else f"slide {r['mediaIndex']}")
            if r.get("mediaDisplayPath"):
                ref_bits.append(r["mediaDisplayPath"])
            ref_tag = f" [{' · '.join(ref_bits)}]" if ref_bits else ""
            imgs = r.get("images") or []
            img_suffix = (" " + " ".join(f"[image: {x}]" for x in imgs)) if imgs else ""
            print(f"  ↳ {r.get('authorLabel', r.get('author', ''))}{ref_tag}: {r.get('body', '')}{img_suffix}")

def parse_profile_kind(raw):
    if "[" in raw and raw.endswith("]"):
        return raw.split("[", 1)[0], raw.split("[", 1)[1][:-1]
    return raw, ""

if cmd == "post":
    as_json = False
    title_parts = []
    body = ""
    kind = "update"
    mentions = []
    options = []
    media = []
    tags = []
    thread_id = ""
    supersedes = ""
    pane = env_pane
    cwd = env_cwd
    machine = ""
    author_name = ""
    author_kind, author_profile = parse_profile_kind(env_profile)
    author_session = env_session

    i = 0
    while i < len(args):
        a = args[i]
        if a == "--json":
            as_json = True
        elif a in ("--body", "-b", "--kind", "-k", "--for", "--mention", "--option", "-o", "--media", "--artifact", "-m", "--tag", "-t", "--thread", "--supersedes", "--pane", "--cwd", "--machine", "--name", "--harness", "--session"):
            if i + 1 >= len(args):
                raise SystemExit(f"reflex post: {a} requires a value")
            val = args[i + 1]
            i += 1
            if a in ("--body", "-b"):
                body = sys.stdin.read() if val == "-" else val
            elif a in ("--kind", "-k"):
                kind = val
            elif a in ("--for", "--mention"):
                for part in val.split(","):
                    if part.strip():
                        mentions.append(part.strip())
            elif a in ("--option", "-o"):
                options.append(val)
            elif a in ("--media", "--artifact", "-m"):
                media.append(val)
            elif a in ("--tag", "-t"):
                for part in val.split(","):
                    if part.strip():
                        tags.append(part.strip())
            elif a == "--thread":
                thread_id = val.strip()
            elif a == "--supersedes":
                supersedes = val.strip()
            elif a == "--pane":
                pane = val.strip()
            elif a == "--cwd":
                cwd = val.strip()
            elif a == "--machine":
                machine = val.strip()
            elif a == "--name":
                author_name = val.strip()
            elif a == "--harness":
                author_kind = val.strip()
            elif a == "--session":
                author_session = val.strip()
        elif a.startswith("-"):
            raise SystemExit(f"reflex post: unknown option {a!r}")
        else:
            title_parts.append(a)
        i += 1

    title = " ".join(title_parts).strip()
    if not title and not body:
        raise SystemExit("reflex post: provide a title or --body")

    req = {
        "op": "post",
        "title": title,
        "body": body,
        "kind": kind,
        "pane": pane,
        "cwd": cwd,
        "mentions": mentions,
        "options": options,
        "media": media,
        "tags": tags,
    }
    if machine:
        req["machine"] = machine
    if author_name:
        req["authorName"] = author_name
    if author_kind:
        req["authorKind"] = author_kind
    if author_profile:
        req["authorProfile"] = author_profile
    if author_session:
        req["authorSession"] = author_session
    if thread_id:
        req["threadId"] = thread_id
    if supersedes:
        req["supersedes"] = supersedes

    resp = query(req)
    if not resp.get("ok"):
        raise SystemExit(f"reflex post: {resp.get('error', 'failed')}")
    if as_json:
        print(json.dumps(resp, indent=2))
    else:
        p = resp["post"]
        mc = len(p.get("media") or [])
        m_str = f" · {mc} media preview{'s' if mc != 1 else ''}" if mc else ""
        print(f"posted {p['id']} [{p['kind']}]{m_str}: {p['title']}")
    sys.exit(0)

# `reflex feed ...` subcommands
sub = args[0] if args and not args[0].startswith("-") else ""
rest = args[1:] if sub else args

if sub == "show":
    as_json = "--json" in rest
    ids = [a for a in rest if not a.startswith("-")]
    if not ids:
        raise SystemExit("reflex feed show <id>")
    resp = query({"op": "show", "id": ids[0]})
    if not resp.get("ok"):
        raise SystemExit(f"reflex feed: {resp.get('error', 'not found')}")
    if as_json:
        print(json.dumps(resp, indent=2))
    else:
        print_post(resp["post"], full=True)
    sys.exit(0)

if sub == "open":
    as_json = "--json" in rest
    ids = [a for a in rest if not a.startswith("-")]
    if not ids:
        raise SystemExit("reflex feed open <id>")
    resp = query({"op": "open", "id": ids[0]})
    if not resp.get("ok"):
        raise SystemExit(f"reflex feed open: {resp.get('error', 'failed')}")
    if as_json:
        print(json.dumps(resp, indent=2))
    else:
        verb = "resumed" if resp.get("resumed") else "live"
        print(f"{verb}: {resp.get('pane', '')}")
    sys.exit(0)

if sub == "reply":
    as_json = False
    choice_key = ""
    resolve = None
    media_path = ""
    media_index = None
    media_count = None
    images = []
    pane = env_pane
    pos = []
    i = 0
    while i < len(rest):
        a = rest[i]
        if a == "--json":
            as_json = True
        elif a == "--keep-open":
            resolve = False
        elif a == "--resolve":
            resolve = True
        elif a in ("--choice", "-c", "--pane", "--media", "-m", "--slide", "--image", "-i"):
            if i + 1 >= len(rest):
                raise SystemExit(f"reflex feed reply: {a} requires a value")
            val = rest[i + 1]
            i += 1
            if a in ("--choice", "-c"):
                choice_key = val.strip()
            elif a in ("--media", "-m"):
                media_path = val.strip()
            elif a in ("--image", "-i"):
                images.append(os.path.abspath(os.path.expanduser(val.strip())))
            elif a == "--slide":
                parts = val.strip().split("/", 1)
                if parts[0].isdigit():
                    media_index = int(parts[0])
                if len(parts) > 1 and parts[1].isdigit():
                    media_count = int(parts[1])
            else:
                pane = val.strip()
        elif a.startswith("-"):
            raise SystemExit(f"reflex feed reply: unknown option {a!r}")
        else:
            pos.append(a)
        i += 1
    if not pos:
        raise SystemExit("reflex feed reply <id> <text> [--choice KEY] [--image PATH] [--media PATH] [--slide N/M] [--keep-open]")
    post_id = pos[0]
    text = " ".join(pos[1:]).strip()
    reply_kind, reply_profile = parse_profile_kind(env_profile)
    req = {"op": "reply", "id": post_id, "body": text, "pane": pane}
    if pane:
        if env_cwd:
            req["cwd"] = env_cwd
        if reply_kind:
            req["authorKind"] = reply_kind
        if reply_profile:
            req["authorProfile"] = reply_profile
        if env_session:
            req["authorSession"] = env_session
    if choice_key:
        req["choiceKey"] = choice_key
    if images:
        req["images"] = images
    if media_path:
        req["mediaPath"] = media_path
    if media_index is not None:
        req["mediaIndex"] = media_index
    if media_count is not None:
        req["mediaCount"] = media_count
    if resolve is not None:
        req["resolve"] = resolve
    resp = query(req)
    if not resp.get("ok"):
        raise SystemExit(f"reflex feed reply: {resp.get('error', 'failed')}")
    if as_json:
        print(json.dumps(resp, indent=2))
    else:
        if resp.get("resumed"):
            pane_note = f" in {resp['pane']}" if resp.get("pane") else ""
            delivered = f" (resumed session{pane_note} & delivered)"
        elif resp.get("delivered"):
            delivered = " (delivered to agent)"
        elif resp.get("queued"):
            delivered = " (queued — will deliver when agent is idle)"
        else:
            delivered = ""
        print(f"replied to {post_id}{delivered}")
    sys.exit(0)

if sub == "resolve":
    as_json = False
    note = ""
    pane = env_pane
    pos = []
    i = 0
    while i < len(rest):
        a = rest[i]
        if a == "--json":
            as_json = True
        elif a in ("--note", "--pane"):
            val = rest[i + 1] if i + 1 < len(rest) else ""
            i += 1
            if a == "--note":
                note = val
            else:
                pane = val
        elif not a.startswith("-"):
            pos.append(a)
        i += 1
    if not pos:
        raise SystemExit("reflex feed resolve <id> [--note TEXT]")
    resp = query({"op": "resolve", "id": pos[0], "note": note, "pane": pane})
    if not resp.get("ok"):
        raise SystemExit(f"reflex feed resolve: {resp.get('error', 'failed')}")
    print(json.dumps(resp, indent=2) if as_json else f"resolved {pos[0]}")
    sys.exit(0)

if sub == "dismiss":
    as_json = "--json" in rest
    less = "--less" in rest
    pos = [a for a in rest if not a.startswith("-")]
    if not pos:
        raise SystemExit("reflex feed dismiss <id> [--less]")
    resp = query({"op": "dismiss", "id": pos[0], "lessLikeThis": less})
    if not resp.get("ok"):
        raise SystemExit(f"reflex feed dismiss: {resp.get('error', 'failed')}")
    print(json.dumps(resp, indent=2) if as_json else f"dismissed {pos[0]}")
    sys.exit(0)

if sub == "snooze":
    as_json = "--json" in rest
    pos = [a for a in rest if not a.startswith("-")]
    if not pos:
        raise SystemExit("reflex feed snooze <id> [MINUTES]")
    mins = int(pos[1]) if len(pos) > 1 and pos[1].isdigit() else 60
    resp = query({"op": "snooze", "id": pos[0], "minutes": mins})
    if not resp.get("ok"):
        raise SystemExit(f"reflex feed snooze: {resp.get('error', 'failed')}")
    print(json.dumps(resp, indent=2) if as_json else f"snoozed {pos[0]} for {mins}m")
    sys.exit(0)

if sub == "profile":
    as_json = "--json" in rest
    pane = env_pane
    parts = []
    i = 0
    while i < len(rest):
        if rest[i] == "--pane" and i + 1 < len(rest):
            pane = rest[i + 1]
            i += 2
            continue
        if rest[i] != "--json":
            parts.append(rest[i])
        i += 1
    resp = query({"op": "profile", "pane": pane, "brief": " ".join(parts).strip()})
    if not resp.get("ok"):
        raise SystemExit(f"reflex feed profile: {resp.get('error', 'failed')}")
    print(json.dumps(resp, indent=2) if as_json else f"updated feed brief for {pane}")
    sys.exit(0)

if sub == "prefs":
    as_json = "--json" in rest
    parts = [a for a in rest if not a.startswith("-")]
    req = {"op": "prefs"}
    if parts:
        req["rules"] = " ".join(parts)
    resp = query(req)
    if not resp.get("ok"):
        raise SystemExit(f"reflex feed prefs: {resp.get('error', 'failed')}")
    if as_json:
        print(json.dumps(resp, indent=2))
    else:
        pr = resp.get("prefs") or {}
        print("Rules:", pr.get("rules") or "(none)")
        if pr.get("dismissedExamples"):
            print("Less like this:", "; ".join(pr["dismissedExamples"]))
    sys.exit(0)

if sub == "hint":
    as_json = "--json" in rest
    pane = env_pane
    i = 0
    while i < len(rest):
        if rest[i] == "--pane" and i + 1 < len(rest):
            pane = rest[i + 1]
            i += 2
            continue
        i += 1
    resp = query({"op": "hint", "pane": pane})
    if as_json:
        print(json.dumps(resp))
    elif resp.get("hint"):
        print(resp["hint"])
    sys.exit(0)

# Default: read For You feed
as_json = False
peek = False
urgent = False
scope = ""
project = ""
limit = 12
pane = env_pane
include_closed = False

i = 0
while i < len(args):
    a = args[i]
    if a == "--json":
        as_json = True
    elif a == "--peek":
        peek = True
    elif a == "--urgent":
        urgent = True
    elif a == "--children":
        scope = "children"
    elif a == "--all":
        scope = "all"
    elif a == "--user":
        scope = "user"
    elif a == "--closed":
        include_closed = True
    elif a in ("--project", "--limit", "--pane"):
        if i + 1 >= len(args):
            raise SystemExit(f"reflex feed: {a} requires a value")
        val = args[i + 1]
        i += 1
        if a == "--project":
            project = val.strip()
        elif a == "--limit":
            limit = max(1, int(val))
        elif a == "--pane":
            pane = val.strip()
            if not scope:
                scope = "agent"
    else:
        raise SystemExit(f"reflex feed: unknown option {a!r} (try --help)")
    i += 1

req = {
    "op": "feed",
    "pane": pane,
    "scope": scope or ("agent" if pane else "user"),
    "peek": peek,
    "urgentOnly": urgent,
    "project": project,
    "limit": limit,
    "includeClosed": include_closed,
}
resp = query(req)
if not resp.get("ok"):
    raise SystemExit(f"reflex feed: {resp.get('error', 'failed')}")

if as_json:
    print(json.dumps(resp, indent=2))
    sys.exit(0)

items = resp.get("items") if "items" in resp else (resp.get("forYou") if "forYou" in resp else resp.get("posts", []))
if not items:
    print("For You feed is clear.")
    sys.exit(0)

for idx, p in enumerate(items):
    if idx > 0:
        print("")
    print_post(p)
if resp.get("remaining"):
    print(f"\n({resp['remaining']} more unread in feed — run `reflex feed` again)")
PY
