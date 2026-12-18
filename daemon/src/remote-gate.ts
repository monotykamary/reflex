// Remote Permission Guard hook bridge.
//
// Bridges Reflex Permission Guard hooks on owned remote machines (instabox,
// boat, Linux VMs without a local reflexd) back to this Mac's GateRuntime over
// herdr-core's existing authenticated channel (machine.exec long-poll + atomic
// file.write replies). Zero extra ports, tokens, or SSH configs; works behind
// NAT and fails open in <1ms when disconnected.
//
// All five harnesses (agy, claude, codex, pi/pi-fabric, opencode) share the
// same ~/.reflex/gate/{bridge.json,req/,res/} protocol when no local gate.sock
// is present. Remote transcript reading extracts strictly user-authored turns
// on the remote box in the same long-poll RTT (zero extra roundtrips) and never
// touches the controller Mac's local transcripts.

import {canAcceptRemoteHook, canBridgeRemoteMachine, type GateMode} from './gate-policy.ts'
import {SUPPORTED_GATE_HARNESSES} from './gate.ts'

export type RemoteBridgeContext = {
  machine: string
  userMessages: string[]
  proposalBeforeLastUser?: string
  lastAssistantText?: string
  lastExplicitUserMessage?: string
}

export type RemoteBridgeTransport = {
  exec: (machine: string, argv: string[], timeoutSec: number) => Promise<{ok: boolean; code: number; stdout: string}>
  writeFile: (machine: string, relPath: string, data: string) => Promise<boolean>
}

export type RemoteGateBridgeHost = {
  ownsMachine: (machine: string) => boolean
  transport: RemoteBridgeTransport
  onHook: (machine: string, pane: string, req: Record<string, unknown>, context: RemoteBridgeContext) => Promise<string>
  pollSec?: number
}

const REQ_ID_RE = /^[A-Za-z0-9_-]{8,96}$/
const BARE_PANE_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const MACHINE_RE = /^[A-Za-z0-9_.-]{1,64}$/
const LOCAL_GATE_RECHECK_MS = 5 * 60 * 1000
const DEFAULT_POLL_SEC = 25
const MAX_BACKOFF_MS = 10_000

export function isValidRemoteReqId(id: string): boolean {
  return REQ_ID_RE.test(id)
}

export function isValidBarePane(pane: string): boolean {
  return BARE_PANE_RE.test(pane) && !pane.includes('/') && !pane.includes('..')
}

export function isValidMachineName(machine: string): boolean {
  return MACHINE_RE.test(machine) && machine !== '.' && machine !== '..'
}

// Prefix a remote hook's pane with the authenticated machine name from our own
// bridge loop. Never allow a remote hook to claim a local pane or another box.
export function normalizeRemoteHookPane(machine: string, rawPane: string): string | null {
  if (!isValidMachineName(machine) || !isValidBarePane(rawPane)) return null
  return `${machine}/${rawPane}`
}

function sanitizeContext(machine: string, raw: unknown): RemoteBridgeContext {
  const ctx: RemoteBridgeContext = {machine, userMessages: []}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ctx
  const rec = raw as Record<string, unknown>
  if (Array.isArray(rec.userMessages)) {
    for (const m of rec.userMessages) {
      if (typeof m === 'string' && m.trim()) {
        ctx.userMessages.push(m.slice(0, 2400))
        if (ctx.userMessages.length >= 10) break
      }
    }
  }
  if (typeof rec.proposalBeforeLastUser === 'string' && rec.proposalBeforeLastUser.trim()) {
    ctx.proposalBeforeLastUser = rec.proposalBeforeLastUser.slice(0, 800)
  }
  if (typeof rec.lastAssistantText === 'string' && rec.lastAssistantText.trim()) {
    ctx.lastAssistantText = rec.lastAssistantText.slice(0, 800)
  }
  if (typeof rec.lastExplicitUserMessage === 'string' && rec.lastExplicitUserMessage.trim()) {
    ctx.lastExplicitUserMessage = rec.lastExplicitUserMessage.slice(0, 1200)
  }
  return ctx
}

// Executed on each owned remote machine via `hc machine.exec` (argv, no shell).
// Uses Linux inotify when available (0% idle CPU, <1ms wakeup) and falls back
// cleanly to 20ms scandir polling elsewhere.
export const REMOTE_POLL_SCRIPT = String.raw`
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
`

type MachineLoop = {
  stopped: boolean
  mode: GateMode
  away: boolean
  running: Promise<void>
}

export class RemoteGateBridge {
  private readonly loops = new Map<string, MachineLoop>()
  private readonly localGateUntil = new Map<string, number>()
  private mode: GateMode = 'off'
  private away = false
  private gen = 0
  private stopped = false

  constructor(private readonly host: RemoteGateBridgeHost) {}

  activeMachines(): string[] {
    return [...this.loops.keys()].sort()
  }

  sync(connectedMachines: readonly string[], mode: GateMode, away: boolean) {
    if (this.stopped) return
    const prevMode = this.mode
    const prevAway = this.away
    const changed = prevMode !== mode || prevAway !== away
    if (changed) this.gen++
    this.mode = mode
    this.away = away

    const now = Date.now()
    const connectedSet = new Set(connectedMachines.filter(isValidMachineName))
    const want = new Set<string>()
    for (const m of connectedSet) {
      const localUntil = this.localGateUntil.get(m) ?? 0
      const localGate = localUntil > now
      if (!localGate && localUntil > 0) this.localGateUntil.delete(m)
      const owned = this.host.ownsMachine(m)
      if (canBridgeRemoteMachine({owned, connected: true, modeOff: mode === 'off', localGate}).bridge) {
        want.add(m)
      }
    }

    // Stop loops for machines no longer eligible.
    for (const [m, loop] of this.loops) {
      if (!want.has(m)) {
        loop.stopped = true
        this.loops.delete(m)
        // If Permission Guard was turned off while the machine is still connected,
        // update bridge.json so remote hooks immediately see mode="off" (<1ms skip).
        if (mode === 'off' && connectedSet.has(m) && this.host.ownsMachine(m) && !(this.localGateUntil.get(m) ?? 0 > now)) {
          void this.writeBridgeState(m, mode, away, this.gen)
        }
      }
    }

    // Start loops for newly eligible machines, or push live mode/away updates.
    for (const m of want) {
      const existing = this.loops.get(m)
      if (!existing) {
        const loop: MachineLoop = {stopped: false, mode, away, running: Promise.resolve()}
        loop.running = this.runLoop(m, loop)
        this.loops.set(m, loop)
      } else if (changed || existing.mode !== mode || existing.away !== away) {
        existing.mode = mode
        existing.away = away
        void this.writeBridgeState(m, mode, away, this.gen)
      }
    }
  }

  stop() {
    this.stopped = true
    for (const [, loop] of this.loops) {
      loop.stopped = true
    }
    this.loops.clear()
  }

  private async writeBridgeState(machine: string, mode: GateMode, away: boolean, gen: number) {
    const payload = JSON.stringify({v: 1, gen, ts: Date.now() / 1000, mode, away})
    try {
      await this.host.transport.writeFile(machine, '.reflex/gate/bridge.json', payload)
    } catch {}
  }

  private async runLoop(machine: string, loop: MachineLoop) {
    let backoffMs = 500
    const pollSec = this.host.pollSec ?? DEFAULT_POLL_SEC
    while (!this.stopped && !loop.stopped) {
      const mode = this.mode
      const away = this.away
      const gen = this.gen
      if (mode === 'off' || !this.host.ownsMachine(machine)) {
        loop.stopped = true
        if (this.loops.get(machine) === loop) this.loops.delete(machine)
        return
      }
      try {
        const res = await this.host.transport.exec(
          machine,
          ['python3', '-I', '-c', REMOTE_POLL_SCRIPT, mode, away ? '1' : '0', String(pollSec), String(gen)],
          pollSec + 5,
        )
        if (this.stopped || loop.stopped) return
        if (!res.ok || res.code !== 0) {
          await sleep(backoffMs)
          backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2)
          continue
        }
        backoffMs = 500
        const trimmed = res.stdout.trim()
        if (!trimmed) continue
        const parsed = JSON.parse(trimmed) as {localGate?: boolean; items?: unknown[]}
        if (parsed.localGate) {
          this.localGateUntil.set(machine, Date.now() + LOCAL_GATE_RECHECK_MS)
          loop.stopped = true
          if (this.loops.get(machine) === loop) this.loops.delete(machine)
          return
        }
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
          // Dispatch in parallel while immediately restarting the next long-poll
          // so concurrent or rapid-fire hooks never wait behind Jev scoring.
          void this.dispatchBatch(machine, parsed.items)
        }
      } catch {
        if (this.stopped || loop.stopped) return
        await sleep(backoffMs)
        backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2)
      }
    }
  }

  private async dispatchBatch(machine: string, items: readonly unknown[]) {
    await Promise.all(
      items.map(async (raw) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
        const rec = raw as Record<string, unknown>
        const id = typeof rec.id === 'string' ? rec.id : ''
        const req = rec.req && typeof rec.req === 'object' && !Array.isArray(rec.req) ? (rec.req as Record<string, unknown>) : null
        const rawPane = req && typeof req.pane === 'string' ? req.pane : ''
        const harness = req && typeof req.harness === 'string' ? req.harness : ''
        const pane = normalizeRemoteHookPane(machine, rawPane)
        const owned = this.host.ownsMachine(machine)
        const validId = isValidRemoteReqId(id)
        const validPane = pane !== null
        const validHarness = SUPPORTED_GATE_HARNESSES.has(harness)
        const {accept} = canAcceptRemoteHook({
          owned,
          modeOff: this.mode === 'off',
          validId,
          validPane,
          validHarness,
        })
        if (!accept || !req || !pane) {
          if (validId) {
            const fallback = JSON.stringify({ok: true, decision: 'ask', verdict: 'ask', reason: 'remote hook rejected'})
            await this.host.transport.writeFile(machine, `.reflex/gate/res/${id}.json`, fallback).catch(() => {})
          }
          return
        }
        try {
          const ctx = sanitizeContext(machine, rec.context)
          const reply = await this.host.onHook(machine, pane, req, ctx)
          await this.host.transport.writeFile(machine, `.reflex/gate/res/${id}.json`, reply)
        } catch {
          const fallback = JSON.stringify({ok: true, decision: 'ask', verdict: 'ask', reason: 'remote hook error'})
          await this.host.transport.writeFile(machine, `.reflex/gate/res/${id}.json`, fallback).catch(() => {})
        }
      }),
    )
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
