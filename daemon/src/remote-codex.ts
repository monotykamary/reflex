// Resolve a Codex permission prompt where the rollout actually lives. Never
// forward transcript bodies, tool output or the command itself over the RPC.
import {createHash} from 'node:crypto'
import type {GateRequest} from './gate.ts'

export type RemoteIntent = {session: string; messages: string[]}
export type RemoteExec = (machine: string, line: string) => Promise<string>

const reader = String.raw`
import base64, hashlib, json, os, re, sys, time
from pathlib import Path
profile, cwd, session, digest = json.loads(base64.b64decode(sys.argv[1]))
home = Path.home()
root = (home/'.reflex/profiles/codex'/profile/'codex' if profile else home/'.codex')/'sessions'
now = time.time()

def matches(cmd):
    return isinstance(cmd, str) and hashlib.sha256(cmd.strip().encode()).hexdigest() == digest

def command(p):
    if p.get('type') == 'function_call' and p.get('name') in ('exec_command','shell_command','shell'):
        args = json.loads(p['arguments'])
        return args.get('cmd', args.get('command'))
    if p.get('type') == 'custom_tool_call' and p.get('name') == 'exec':
        # Only a literal first cmd property. Never evaluate JavaScript or
        # interpolate variables, and never match a substring of a larger command.
        m = re.match(r'^\s*(?:text\(\s*)?(?:await\s+)?tools\.exec_command\(\s*\{\s*cmd\s*:\s*("([^"\\]|\\.)*"|\x60[^\x60\\]*\x60|\x27[^\x27\\]*\x27)\s*[,}]', p['input'])
        if m:
            raw = m.group(1)
            if raw.startswith('"'): return json.loads(raw)
            if '$'+'{' not in raw: return raw[1:-1]

def inspect(path):
    with path.open('rb') as f:
        meta = json.loads(f.readline(524288))
        if meta.get('type') != 'session_meta': return
        info = meta['payload']
        sid = info.get('id')
        if not sid or (session and sid != session) or info.get('cwd') != cwd or info.get('source') != 'cli': return
        if not path.name.endswith('-'+sid+'.jsonl'): return
        f.seek(max(0, os.fstat(f.fileno()).st_size - 8388608))
        if f.tell(): f.readline()
        messages, pending = [], set()
        active = current_user = False
        for line in f:
            row = json.loads(line)
            p = row.get('payload')
            if not isinstance(p, dict): continue
            kind = p.get('type')
            if row.get('type') == 'event_msg':
                if kind in ('task_started','task_complete','turn_aborted'):
                    pending.clear()
                    active = kind == 'task_started'
                    current_user = False
                item = p.get('item') or {}
                if kind == 'item_completed' and item.get('type') == 'UserMessage':
                    msg = '\n'.join(c['text'] for c in item['content'] if c.get('type') == 'text')
                elif kind == 'user_message':
                    msg = p.get('message')
                else: continue
                pending.clear()
                current_user = bool(msg and msg.strip()) and not msg.startswith(('Blocked by Reflex safety policy while the user is away ', 'User is away right now. Defer this '))
                if current_user and (not messages or messages[-1] != msg): messages.append(msg)
            elif active and current_user and row.get('type') == 'response_item' and p.get('call_id'):
                if kind in ('function_call_output','custom_tool_call_output'):
                    pending.discard(p['call_id'])
                elif matches(command(p)):
                    pending.add(p['call_id'])
        if len(pending) == 1 and messages:
            return dict(session=sid, messages=messages if len(messages)<=10 else messages[:1]+messages[-9:])

hits = []
paths = []
for path in root.glob('????/??/??/rollout-*.jsonl'):
    if session and not path.name.endswith('-'+session+'.jsonl'): continue
    if path.is_file() and not path.is_symlink() and abs(now-path.stat().st_mtime) <= 600:
        paths.append(path)
        if len(paths) > 16: sys.exit(1)
for path in paths:
    hit = inspect(path)
    if hit: hits.append(hit)
if len(hits) == 1:
    out = json.dumps(hits[0], ensure_ascii=False)
    if len(out.encode()) <= 32768: print(out)
`

export async function remoteCodexIntent(req: GateRequest, run: RemoteExec): Promise<RemoteIntent | undefined> {
  const cmd = req.command.trim().replace(/^Environment:\s+local\s+/, '')
  if (!req.machine || !req.cwd || !cmd || req.truncated || !req.isPermPrompt || req.harness !== 'codex' ||
      req.agentId || (req.profile && !/^[\w-][\w.-]*$/.test(req.profile))) return
  const digest = createHash('sha256').update(cmd).digest('hex')
  const args = Buffer.from(JSON.stringify([req.profile, req.cwd, req.session, digest])).toString('base64')
  const script = Buffer.from(reader).toString('base64')
  try {
    const result = await run(req.machine, `python3 -I -c 'import base64;exec(base64.b64decode("${script}"))' '${args}'`)
    if (!result || result.length > 32768) return
    const {session, messages} = JSON.parse(result)
    if (typeof session !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(session) || (req.session && req.session !== session)) return
    if (!Array.isArray(messages) || !messages.length || messages.length > 10 ||
        !messages.every(m => typeof m === 'string' && m.trim())) return
    return {session, messages}
  } catch {
    return
  }
}
