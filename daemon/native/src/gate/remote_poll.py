# Standalone transport payload for machines with Python and no installed Reflex daemon.

import ctypes, errno, json, os, re, select, socket, sys, time

mode = sys.argv[1] if len(sys.argv) > 1 else "intent"
away = (sys.argv[2] if len(sys.argv) > 2 else "0") == "1"
poll_sec = max(1.0, min(55.0, float(sys.argv[3] if len(sys.argv) > 3 else "25")))
gen = int(sys.argv[4] if len(sys.argv) > 4 else "0")

home = os.path.realpath(os.path.expanduser("~"))
bridge_dir = os.environ.get("REFLEX_GATE_BRIDGE") or os.path.join(home, ".reflex", "gate")
local_sock = os.environ.get("REFLEX_GATE_SOCKET") or os.path.join(home, "Library", "Application Support", "Reflex", "gate.sock")

def local_gate_live():
    if not local_sock or not os.path.exists(local_sock):
        return False
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.settimeout(0.2)
        s.connect(local_sock)
        return True
    except Exception:
        return False
    finally:
        try:
            s.close()
        except Exception:
            pass

bridge_file = os.path.join(bridge_dir, "bridge.json")
if local_gate_live():
    try:
        os.unlink(bridge_file)
    except OSError:
        pass
    print(json.dumps({"localGate": True}))
    sys.exit(0)

req_dir = os.path.join(bridge_dir, "req")
res_dir = os.path.join(bridge_dir, "res")
for d in (bridge_dir, req_dir, res_dir):
    os.makedirs(d, mode=0o700, exist_ok=True)
    try:
        os.chmod(d, 0o700)
    except OSError:
        pass

def write_bridge():
    cur_gen, cur_mode, cur_away = gen, mode, away
    try:
        with open(bridge_file, "r", encoding="utf-8") as f:
            prev = json.load(f)
        if isinstance(prev, dict) and int(prev.get("gen") or 0) > cur_gen:
            cur_gen = int(prev["gen"])
            cur_mode = str(prev.get("mode") or cur_mode)
            cur_away = bool(prev.get("away"))
    except Exception:
        pass
    payload = json.dumps({"v": 1, "gen": cur_gen, "ts": time.time(), "mode": cur_mode, "away": cur_away}, separators=(",", ":"))
    tmp = f"{bridge_file}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, payload.encode("utf-8"))
    finally:
        os.close(fd)
    os.replace(tmp, bridge_file)
    return cur_mode

def prune_dir(d, max_age):
    now = time.time()
    try:
        with os.scandir(d) as it:
            for e in it:
                try:
                    if now - e.stat(follow_symlinks=False).st_mtime > max_age:
                        os.unlink(e.path)
                except OSError:
                    pass
    except OSError:
        pass

if write_bridge() == "off":
    print('{"items":[]}')
    sys.exit(0)
prune_dir(req_dir, 60)
prune_dir(res_dir, 60)
try:
    now = time.time()
    with os.scandir(bridge_dir) as it:
        for e in it:
            if e.name.startswith("retry.") and now - e.stat(follow_symlinks=False).st_mtime > 30:
                try:
                    os.unlink(e.path)
                except OSError:
                    pass
except OSError:
    pass

ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,96}$")
STEER_RE = re.compile(r"^(?:User is away right now\. Defer this |Blocked by Reflex safety policy while the user is away )")
COMPACT_RE = re.compile(r"^(?:This session is being continued from a previous conversation|Your task is to create a detailed summary of the conversation)")
TAG_RE = re.compile(r"<USER_REQUEST>\s*([\s\S]*?)\s*</USER_REQUEST>")
IMG_RE = re.compile(r"\[image:\s*[^\]]+\]", re.IGNORECASE)
TAIL_BYTES = 512 * 1024
HEAD_BYTES = 256 * 1024

def clean_msg(s):
    return IMG_RE.sub("[image]", s).strip()

def clip_msg(s, limit):
    t = clean_msg(s)
    return t[:limit] + "…" if len(t) > limit else t

def clip_tail(s, limit):
    t = clean_msg(s)
    if len(t) <= limit:
        return t
    sl = t[-limit:]
    sp = sl.find(" ")
    return "…" + (sl[sp + 1:] if 0 < sp < 40 else sl)

def safe_home_file(p):
    if not isinstance(p, str) or not p.strip():
        return None
    try:
        rp = os.path.realpath(os.path.expanduser(p.strip()))
        if not (rp == home or rp.startswith(home.rstrip("/") + "/")):
            return None
        if not os.path.isfile(rp):
            return None
        return rp
    except Exception:
        return None

def read_tail_head(path):
    try:
        st = os.stat(path)
        size = st.st_size
        if size <= 0:
            return "", ""
        with open(path, "rb") as f:
            head = ""
            if size > TAIL_BYTES:
                head = f.read(min(size, HEAD_BYTES)).decode("utf-8", "replace")
                f.seek(size - TAIL_BYTES)
                f.readline()
            tail = f.read(TAIL_BYTES).decode("utf-8", "replace")
        return head, tail
    except Exception:
        return "", ""

def json_lines(text):
    for line in text.splitlines():
        line = line.strip()
        if not line or line[0] != "{":
            continue
        try:
            row = json.loads(line)
            if isinstance(row, dict):
                yield row
        except Exception:
            pass

def content_text(c):
    if isinstance(c, str):
        return c.strip()
    if not isinstance(c, list):
        return ""
    parts = []
    for p in c:
        if isinstance(p, dict) and p.get("type") in ("text", "input_text") and isinstance(p.get("text"), str):
            t = p["text"].strip()
            if t:
                parts.append(t)
    return "\n".join(parts).strip()

def dedupe_msgs(msgs):
    out = []
    for m in msgs:
        t = clean_msg(m)
        if not t or STEER_RE.match(t):
            continue
        if not out or out[-1] != t:
            out.append(t)
    if len(out) > 10:
        out = [out[0]] + out[-9:]
    return [clip_msg(m, 2400 if i == 0 else 1200) for i, m in enumerate(out)]

def extract_agy_user(row):
    if row.get("source") == "USER_EXPLICIT" and row.get("type") == "USER_INPUT" and isinstance(row.get("content"), str):
        raw = row["content"]
        m = TAG_RE.search(raw)
        return (m.group(1) if m else raw).strip() or None
    return None

def extract_claude_user(row):
    if row.get("isSidechain") is True or row.get("isMeta") is True or row.get("isCompactSummary") is True:
        return None
    msg = row.get("message")
    if row.get("type") != "user" or not isinstance(msg, dict) or msg.get("role") != "user":
        return None
    content = msg.get("content")
    if isinstance(content, list) and any(isinstance(p, dict) and p.get("type") == "tool_result" for p in content):
        return None
    txt = content_text(content)
    if not txt or COMPACT_RE.match(txt):
        return None
    if txt.startswith("<task-notification>") or txt.startswith("<local-command-"):
        return None
    return txt

def extract_codex_user(row):
    p = row.get("payload")
    if not isinstance(p, dict):
        return None
    if row.get("type") == "event_msg":
        kind = p.get("type")
        if kind == "user_message" and isinstance(p.get("message"), str):
            return p["message"].strip() or None
        if kind == "item_completed":
            item = p.get("item")
            if isinstance(item, dict) and item.get("type") == "UserMessage":
                return content_text(item.get("content")) or None
    return None

def extract_pi_user(row):
    if row.get("type") != "message":
        return None
    msg = row.get("message")
    if not isinstance(msg, dict) or msg.get("role") != "user":
        return None
    return content_text(msg.get("content")) or None

def resolve_agy_root(tp, root_session, session):
    if not root_session or root_session == session or not re.fullmatch(r"[A-Za-z0-9_-]{8,128}", root_session):
        return tp
    # .../brain/<conv>/.system_generated/logs/transcript.jsonl -> .../brain/<root>/.system_generated/logs/transcript.jsonl
    parts = tp.split(os.sep)
    if len(parts) >= 4 and parts[-1].startswith("transcript") and parts[-2] == "logs" and parts[-3] == ".system_generated":
        cand = os.path.join(os.sep.join(parts[:-4]), root_session, ".system_generated", "logs", "transcript.jsonl")
        rp = safe_home_file(cand)
        if rp:
            return rp
    return tp

def extract_context(req):
    harness = str(req.get("harness") or "")
    tp = safe_home_file(req.get("transcriptPath"))
    if harness == "agy" and tp:
        tp = resolve_agy_root(tp, str(req.get("rootSession") or ""), str(req.get("session") or ""))
    if not tp:
        return {}
    head, tail = read_tail_head(tp)
    if not tail:
        return {}
    users = []
    last_assistant = ""
    proposal_before_last = ""
    last_explicit = ""
    opening = None

    if harness == "agy":
        for row in json_lines(head):
            u = extract_agy_user(row)
            if u and not STEER_RE.match(u):
                opening = u
                break
        for row in json_lines(tail):
            u = extract_agy_user(row)
            if u:
                if not STEER_RE.match(u):
                    proposal_before_last = last_assistant
                    last_explicit = u
                users.append(u)
            elif row.get("source") == "MODEL" and row.get("type") == "PLANNER_RESPONSE" and isinstance(row.get("content"), str):
                t = row["content"].strip()
                if t:
                    last_assistant = t
    elif harness == "claude":
        for row in json_lines(head):
            u = extract_claude_user(row)
            if u and not STEER_RE.match(u):
                opening = u
                break
        for row in json_lines(tail):
            u = extract_claude_user(row)
            if u:
                if not STEER_RE.match(u):
                    proposal_before_last = last_assistant
                    last_explicit = u
                users.append(u)
            elif row.get("type") == "assistant" and isinstance(row.get("message"), dict):
                t = content_text(row["message"].get("content"))
                if t:
                    last_assistant = t
    elif harness == "codex":
        for row in json_lines(head):
            u = extract_codex_user(row)
            if u and not STEER_RE.match(u):
                opening = u
                break
        for row in json_lines(tail):
            u = extract_codex_user(row)
            if u:
                if not STEER_RE.match(u):
                    proposal_before_last = last_assistant
                    last_explicit = u
                users.append(u)
            elif row.get("type") == "event_msg" and isinstance(row.get("payload"), dict) and row["payload"].get("type") == "agent_message":
                t = str(row["payload"].get("message") or "").strip()
                if t:
                    last_assistant = t
    elif harness in ("pi", "pi-fabric"):
        for row in json_lines(head):
            u = extract_pi_user(row)
            if u and not STEER_RE.match(u):
                opening = u
                break
        for row in json_lines(tail):
            u = extract_pi_user(row)
            if u:
                if not STEER_RE.match(u):
                    proposal_before_last = last_assistant
                    last_explicit = u
                users.append(u)
            elif row.get("type") == "message" and isinstance(row.get("message"), dict) and row["message"].get("role") == "assistant":
                t = content_text(row["message"].get("content"))
                if t:
                    last_assistant = t
    else:
        return {}

    all_users = dedupe_msgs(([opening] if opening else []) + users)
    out = {}
    if all_users:
        out["userMessages"] = all_users
    if proposal_before_last:
        out["proposalBeforeLastUser"] = clip_tail(proposal_before_last, 800)
    if last_assistant:
        out["lastAssistantText"] = clip_tail(last_assistant, 800)
    if last_explicit:
        out["lastExplicitUserMessage"] = clip_msg(last_explicit, 1200)
    return out

def collect_requests():
    items = []
    try:
        entries = sorted(os.scandir(req_dir), key=lambda e: e.name)
    except OSError:
        return items
    for e in entries:
        if len(items) >= 16:
            break
        if not e.name.endswith(".json"):
            continue
        req_id = e.name[:-5]
        if not ID_RE.match(req_id):
            try:
                os.unlink(e.path)
            except OSError:
                pass
            continue
        try:
            st = e.stat(follow_symlinks=False)
            if not os.path.isfile(e.path) or os.path.islink(e.path) or st.st_size <= 0 or st.st_size > 131072:
                os.unlink(e.path)
                continue
            with open(e.path, "r", encoding="utf-8", errors="replace") as f:
                raw = f.read(131073)
            os.unlink(e.path)
            req = json.loads(raw)
            if not isinstance(req, dict):
                continue
            items.append({"id": req_id, "req": req, "context": extract_context(req)})
        except OSError:
            continue
        except Exception:
            try:
                os.unlink(e.path)
            except OSError:
                pass
    return items

def open_inotify():
    if not sys.platform.startswith("linux"):
        return -1
    try:
        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        fd = libc.inotify_init1(0o0004000 | 0o2000000) # IN_NONBLOCK | IN_CLOEXEC
        if fd < 0:
            return -1
        # IN_CLOSE_WRITE (0x08) | IN_MOVED_TO (0x80)
        wd = libc.inotify_add_watch(fd, os.fsencode(req_dir), 0x08 | 0x80)
        if wd < 0:
            os.close(fd)
            return -1
        return fd
    except Exception:
        return -1

ino_fd = open_inotify()
deadline = time.monotonic() + poll_sec
last_hb = time.monotonic()

try:
    while True:
        if local_gate_live():
            try:
                os.unlink(bridge_file)
            except OSError:
                pass
            print(json.dumps({"localGate": True}))
            sys.exit(0)
        items = collect_requests()
        if items:
            out = json.dumps({"items": items}, ensure_ascii=False)
            if len(out.encode("utf-8")) > 262144:
                out = json.dumps({"items": [{"id": x["id"], "req": x["req"], "context": {}} for x in items]}, ensure_ascii=False)
            print(out)
            sys.exit(0)
        now = time.monotonic()
        if now >= deadline:
            write_bridge()
            print('{"items":[]}')
            sys.exit(0)
        if now - last_hb >= 4.0:
            write_bridge()
            last_hb = now
        wait = min(0.5 if ino_fd < 0 else 4.0, max(0.01, deadline - now))
        if ino_fd >= 0:
            r, _, _ = select.select([ino_fd], [], [], wait)
            if r:
                try:
                    os.read(ino_fd, 4096)
                except OSError:
                    pass
        else:
            time.sleep(min(0.02, wait))
finally:
    if ino_fd >= 0:
        try:
            os.close(ino_fd)
        except OSError:
            pass
