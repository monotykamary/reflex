// Read-only session context readers (Tier 2) and local script sniffer.
//
// Strictly extracts ONLY user-authored turns (never untrusted tool stdout or
// scrollback) plus untruncated pending tool calls when available, so Jev can
// check intent alignment without opening a scrollback prompt-injection path.

import {open, readdir, stat} from 'node:fs/promises'
import {basename, isAbsolute, join, resolve} from 'node:path'

export type SessionContext = {
  userMessages: string[]
  pendingCommand?: string
  pendingReason?: string
  verified: boolean
}

export type ContextQuery = {
  home: string
  kind: string
  profile: string
  session: string
  cwd: string
  transcriptPath?: string
  lastUserInput?: string
  reflexSent?: string[]
}

const TAIL_BYTES = 512 * 1024
const MAX_USER_MESSAGES = 4
const MAX_MSG_CHARS = 500
const MAX_SCRIPT_BYTES = 4096

function clip(s: string, n: number): string {
  const t = s.trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

const REFLEX_STEER_RE = /^(?:User is away right now\. Defer this |Blocked by Reflex safety policy while the user is away )/

function dedupeRecent(xs: string[]): string[] {
  const out: string[] = []
  for (const x of xs) {
    const t = clip(x, MAX_MSG_CHARS)
    if (!t || REFLEX_STEER_RE.test(t)) continue
    if (out.length > 0 && out[out.length - 1] === t) continue
    out.push(t)
  }
  return out.slice(-MAX_USER_MESSAGES)
}

async function readTail(path: string, maxBytes = TAIL_BYTES): Promise<string | null> {
  try {
    const st = await stat(path)
    if (!st.isFile() || st.size === 0) return null
    const fh = await open(path, 'r')
    try {
      const start = st.size > maxBytes ? st.size - maxBytes : 0
      const len = st.size - start
      const buf = Buffer.allocUnsafe(len)
      const {bytesRead} = await fh.read(buf, 0, len, start)
      const text = buf.subarray(0, bytesRead).toString('utf8')
      if (start > 0) {
        const nl = text.indexOf('\n')
        return nl >= 0 ? text.slice(nl + 1) : text
      }
      return text
    } finally {
      await fh.close()
    }
  } catch {
    return null
  }
}

function extractTag(s: string, tag: string): string | null {
  const openTag = `<${tag}>`
  const closeTag = `</${tag}>`
  const a = s.indexOf(openTag)
  if (a < 0) return null
  const b = s.indexOf(closeTag, a + openTag.length)
  return (b < 0 ? s.slice(a + openTag.length) : s.slice(a + openTag.length, b)).trim()
}

function parseJsonLines(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line[0] !== '{') continue
    try {
      const v = JSON.parse(line)
      if (v && typeof v === 'object') out.push(v as Record<string, unknown>)
    } catch {
      // skip partial or malformed line
    }
  }
  return out
}

function unquoteArg(v: unknown): string {
  if (typeof v !== 'string') return ''
  const s = v.trim()
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try {
      const p = JSON.parse(s)
      if (typeof p === 'string') return p
    } catch {}
  }
  return s
}

// Antigravity CLI (agy): brain/<session>/.system_generated/logs/transcript.jsonl
function agyRoot(home: string, profile: string): string {
  return profile ? join(home, '.reflex', 'profiles', 'agy', profile, 'home', '.gemini', 'antigravity-cli') : join(home, '.gemini', 'antigravity-cli')
}

async function findRecentAgyTranscript(home: string, profile: string, cwd: string): Promise<string | null> {
  const brainDir = join(agyRoot(home, profile), 'brain')
  const candidates: {path: string; mtime: number}[] = []
  const cutoff = Date.now() - 10 * 60 * 1000
  try {
    const entries = await readdir(brainDir, {withFileTypes: true})
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const p = join(brainDir, e.name, '.system_generated', 'logs', 'transcript.jsonl')
      try {
        const st = await stat(p)
        if (st.isFile() && st.mtimeMs >= cutoff) candidates.push({path: p, mtime: st.mtimeMs})
      } catch {}
    }
  } catch {
    return null
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  const top = candidates.slice(0, 6)
  if (top.length === 0) return null
  if (!cwd) return top.length === 1 ? top[0]!.path : null
  for (const c of top) {
    const tail = await readTail(c.path, 65536)
    if (tail && tail.includes(cwd)) return c.path
  }
  // If only one conversation in this profile was active in the last 30s, use it.
  if (top.length === 1 && Date.now() - top[0]!.mtime <= 30_000) return top[0]!.path
  return null
}

async function readAgyContext(q: ContextQuery): Promise<SessionContext> {
  const path =
    q.transcriptPath ||
    (q.session ? join(agyRoot(q.home, q.profile), 'brain', q.session, '.system_generated', 'logs', 'transcript.jsonl') : '') ||
    (await findRecentAgyTranscript(q.home, q.profile, q.cwd)) ||
    ''
  if (!path) return {userMessages: [], verified: false}
  const tail = await readTail(path)
  if (!tail) return {userMessages: [], verified: false}
  const users: string[] = []
  let pendingCommand: string | undefined
  let pendingReason: string | undefined
  for (const row of parseJsonLines(tail)) {
    if (row.source === 'USER_EXPLICIT' && row.type === 'USER_INPUT' && typeof row.content === 'string') {
      const inner = extractTag(row.content, 'USER_REQUEST') ?? row.content
      if (inner.trim()) users.push(inner.trim())
    }
    if (Array.isArray(row.tool_calls)) {
      for (const tc of row.tool_calls as Record<string, unknown>[]) {
        if (tc?.name === 'run_command' && tc.args && typeof tc.args === 'object') {
          const args = tc.args as Record<string, unknown>
          const cmd = unquoteArg(args.CommandLine)
          if (cmd) pendingCommand = cmd
          const sum = unquoteArg(args.toolSummary)
          if (sum) pendingReason = sum
        }
      }
    }
  }
  return {userMessages: dedupeRecent(users), pendingCommand, pendingReason, verified: users.length > 0}
}

// Claude Code: ~/.claude/projects/*/<session>.jsonl (or profile's claude dir)
function claudeProjectsDir(home: string, profile: string): string {
  return profile ? join(home, '.reflex', 'profiles', 'claude', profile, 'claude', 'projects') : join(home, '.claude', 'projects')
}

async function findClaudeTranscript(home: string, profile: string, session: string): Promise<string | null> {
  if (!session) return null
  const dir = claudeProjectsDir(home, profile)
  try {
    const entries = await readdir(dir, {withFileTypes: true})
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const candidate = join(dir, e.name, session + '.jsonl')
      try {
        const st = await stat(candidate)
        if (st.isFile()) return candidate
      } catch {}
    }
  } catch {}
  return null
}

function claudeMessageText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content as Record<string, unknown>[]) {
    if (item && item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
  }
  return parts.join('\n').trim()
}

async function readClaudeContext(q: ContextQuery): Promise<SessionContext> {
  const path = q.transcriptPath || (await findClaudeTranscript(q.home, q.profile, q.session))
  if (!path) return {userMessages: [], verified: false}
  const tail = await readTail(path)
  if (!tail) return {userMessages: [], verified: false}
  const users: string[] = []
  const calls: {id: string; name: string; input: Record<string, unknown>}[] = []
  const answered = new Set<string>()
  for (const row of parseJsonLines(tail)) {
    if (row.isSidechain === true) continue
    const msg = row.message as Record<string, unknown> | undefined
    if (!msg || typeof msg !== 'object') continue
    if (row.type === 'user' && msg.role === 'user') {
      const content = msg.content
      const isToolResult = Array.isArray(content) && (content as Record<string, unknown>[]).some((p) => p?.type === 'tool_result')
      if (isToolResult) {
        for (const p of content as Record<string, unknown>[]) {
          if (p?.type === 'tool_result' && typeof p.tool_use_id === 'string') answered.add(p.tool_use_id)
        }
      } else if (row.isMeta !== true) {
        const txt = claudeMessageText(content)
        if (txt) users.push(txt)
      }
    } else if (row.type === 'assistant' && Array.isArray(msg.content)) {
      for (const p of msg.content as Record<string, unknown>[]) {
        if (p?.type === 'tool_use' && typeof p.id === 'string' && typeof p.name === 'string') {
          calls.push({id: p.id, name: p.name, input: (p.input as Record<string, unknown>) ?? {}})
        }
      }
    }
  }
  const pending = calls.filter((c) => !answered.has(c.id)).at(-1)
  let pendingCommand: string | undefined
  let pendingReason: string | undefined
  if (pending) {
    if (typeof pending.input.command === 'string') pendingCommand = pending.input.command
    if (typeof pending.input.description === 'string') pendingReason = pending.input.description
  }
  return {userMessages: dedupeRecent(users), pendingCommand, pendingReason, verified: users.length > 0}
}

// Codex CLI: ~/.codex/sessions/YYYY/MM/DD/*<session>*.jsonl
function codexSessionsDir(home: string, profile: string): string {
  return profile ? join(home, '.reflex', 'profiles', 'codex', profile, 'codex', 'sessions') : join(home, '.codex', 'sessions')
}

async function findCodexTranscript(home: string, profile: string, session: string): Promise<string | null> {
  if (!session) return null
  const root = codexSessionsDir(home, profile)
  const walk = async (dir: string, depth: number): Promise<string | null> => {
    if (depth > 4) return null
    try {
      const entries = await readdir(dir, {withFileTypes: true})
      // Search newest subdirectories first (YYYY/MM/DD).
      entries.sort((a, b) => (a.name < b.name ? 1 : -1))
      for (const e of entries) {
        const full = join(dir, e.name)
        if (e.isFile() && e.name.endsWith('.jsonl') && e.name.includes(session)) return full
        if (e.isDirectory()) {
          const hit = await walk(full, depth + 1)
          if (hit) return hit
        }
      }
    } catch {}
    return null
  }
  return walk(root, 0)
}

async function readCodexContext(q: ContextQuery): Promise<SessionContext> {
  const path = q.transcriptPath || (await findCodexTranscript(q.home, q.profile, q.session))
  if (!path) return {userMessages: [], verified: false}
  const tail = await readTail(path)
  if (!tail) return {userMessages: [], verified: false}
  const users: string[] = []
  for (const row of parseJsonLines(tail)) {
    const payload = row.payload as Record<string, unknown> | undefined
    if (row.type === 'event_msg' && payload?.type === 'user_message' && typeof payload.message === 'string') {
      if (payload.message.trim()) users.push(payload.message.trim())
    } else if (row.type === 'response_item' && payload?.type === 'message' && payload.role === 'user' && Array.isArray(payload.content)) {
      const txt = (payload.content as Record<string, unknown>[])
        .filter((c) => c?.type === 'input_text' && typeof c.text === 'string')
        .map((c) => c.text as string)
        .join('\n')
        .trim()
      if (txt && !txt.startsWith('<environment_context>')) users.push(txt)
    }
  }
  return {userMessages: dedupeRecent(users), verified: users.length > 0}
}

// pi: ~/.pi/agent/sessions/--<cwd>--/*_<session>.jsonl (or direct path)
function piFolder(cwd: string): string {
  const trimmed = cwd.replace(/^[/\\]/, '')
  return '--' + trimmed.replace(/[/\\:]/g, '-') + '--'
}

function piSessionsDir(home: string, profile: string): string {
  return profile ? join(home, '.reflex', 'profiles', 'pi', profile, 'pi', 'sessions') : join(home, '.pi', 'agent', 'sessions')
}

async function findPiTranscript(home: string, profile: string, session: string, cwd: string): Promise<string | null> {
  if (session && isAbsolute(session)) return session
  if (!cwd) return null
  const dir = join(piSessionsDir(home, profile), piFolder(cwd))
  try {
    const entries = await readdir(dir)
    const files = entries.filter((f) => f.endsWith('.jsonl'))
    if (session) {
      const hit = files.find((f) => f.includes(session))
      if (hit) return join(dir, hit)
    }
  } catch {}
  return null
}

async function readPiContext(q: ContextQuery): Promise<SessionContext> {
  const path = q.transcriptPath || (await findPiTranscript(q.home, q.profile, q.session, q.cwd))
  if (!path) return {userMessages: [], verified: false}
  const tail = await readTail(path)
  if (!tail) return {userMessages: [], verified: false}
  const users: string[] = []
  for (const row of parseJsonLines(tail)) {
    const msg = row.message as Record<string, unknown> | undefined
    if (row.type === 'message' && msg?.role === 'user') {
      const txt = claudeMessageText(msg.content)
      if (txt) users.push(txt)
    }
  }
  return {userMessages: dedupeRecent(users), verified: users.length > 0}
}

export async function readSessionContext(q: ContextQuery): Promise<SessionContext> {
  let ctx: SessionContext = {userMessages: [], verified: false}
  switch (q.kind) {
    case 'agy':
      ctx = await readAgyContext(q)
      break
    case 'claude':
      ctx = await readClaudeContext(q)
      break
    case 'codex':
      ctx = await readCodexContext(q)
      break
    case 'pi':
      ctx = await readPiContext(q)
      break
    default:
      break
  }

  // Merge trusted user prompts from hook payload (`lastUserInput`) and Reflex's
  // own sent-prompt log for this pane.
  const extra: string[] = []
  if (q.reflexSent && q.reflexSent.length > 0) extra.push(...q.reflexSent)
  if (q.lastUserInput && q.lastUserInput.trim()) extra.push(q.lastUserInput.trim())

  const merged = dedupeRecent([...ctx.userMessages, ...extra])
  return {
    userMessages: merged,
    pendingCommand: ctx.pendingCommand,
    pendingReason: ctx.pendingReason,
    verified: ctx.verified || extra.length > 0,
  }
}

// Local script sniffer: when a command runs a local script file (e.g.
// `sh scripts/test.sh`, `python3 /path/probe.py`, `./build/install.sh`),
// read a bounded snippet so Jev judges the actual script body, not a filename.
const INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'dash', 'python', 'python3', 'bun', 'node', 'ruby', 'perl', 'env'])
const SCRIPT_EXTS = ['.sh', '.bash', '.zsh', '.py', '.ts', '.mts', '.js', '.mjs', '.rb', '.pl']

function tokenizeSimple(cmd: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '' | "'" | '"' = ''
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!
    if (quote) {
      if (ch === quote) quote = ''
      else cur += ch
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur)
        cur = ''
      }
    } else if (ch === ';' || ch === '|' || ch === '&') {
      if (cur) out.push(cur)
      break
    } else {
      cur += ch
    }
  }
  if (cur) out.push(cur)
  return out
}

export function extractScriptPath(command: string, cwd: string, home: string): string | null {
  const toks = tokenizeSimple(command.trim())
  let i = 0
  // Skip leading VAR=val assignments and `caffeinate -i --` wrappers.
  while (i < toks.length) {
    const t = toks[i]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      i++
      continue
    }
    if (t === 'caffeinate') {
      i++
      while (i < toks.length && toks[i]!.startsWith('-')) {
        const f = toks[i]!
        i++
        if (f === '--') break
      }
      continue
    }
    break
  }
  if (i >= toks.length) return null
  const head = toks[i]!
  const headBase = basename(head)
  let candidate: string | null = null
  if (INTERPRETERS.has(headBase)) {
    let j = i + 1
    let readsStdin = false
    while (j < toks.length && toks[j]!.startsWith('-')) {
      // Inline code (`-c`, `-e`) is not a script file; `-s` may take `< script.sh`.
      if (toks[j] === '-c' || toks[j] === '-e') return null
      if (toks[j] === '-s') readsStdin = true
      j++
    }
    if (!readsStdin && j < toks.length && toks[j] !== '<') candidate = toks[j]!
  } else if (head.includes('/') || SCRIPT_EXTS.some((ext) => head.endsWith(ext))) {
    candidate = head
  }
  // Also sniff stdin-redirected local scripts, e.g. `ssh host 'sh -s' < /path/to/script.sh`.
  if (!candidate) {
    for (let k = i + 1; k < toks.length; k++) {
      const tk = toks[k]!
      if (tk === '<' && k + 1 < toks.length) {
        const next = toks[k + 1]!
        if (SCRIPT_EXTS.some((ext) => next.endsWith(ext))) {
          candidate = next
          break
        }
      } else if (tk.startsWith('<') && tk.length > 1) {
        const next = tk.slice(1)
        if (SCRIPT_EXTS.some((ext) => next.endsWith(ext))) {
          candidate = next
          break
        }
      }
    }
  }
  if (!candidate || candidate.startsWith('-')) return null
  if (!SCRIPT_EXTS.some((ext) => candidate!.endsWith(ext)) && !candidate.startsWith('./') && !candidate.startsWith('/')) {
    return null
  }
  const expanded = candidate.startsWith('~/') ? join(home, candidate.slice(2)) : candidate
  return isAbsolute(expanded) ? expanded : cwd ? resolve(cwd, expanded) : null
}

export async function readReferencedScript(
  command: string,
  cwd: string,
  home: string,
): Promise<{path: string; snippet: string} | undefined> {
  const p = extractScriptPath(command, cwd, home)
  if (!p) return undefined
  try {
    const st = await stat(p)
    if (!st.isFile() || st.size === 0 || st.size > 2 * 1024 * 1024) return undefined
    const fh = await open(p, 'r')
    try {
      const len = Math.min(st.size, MAX_SCRIPT_BYTES)
      const buf = Buffer.allocUnsafe(len)
      const {bytesRead} = await fh.read(buf, 0, len, 0)
      const slice = buf.subarray(0, bytesRead)
      // Reject binary files (NUL byte).
      if (slice.includes(0)) return undefined
      const text = slice.toString('utf8')
      return {
        path: p,
        snippet: st.size > MAX_SCRIPT_BYTES ? text + `\n... (truncated, ${st.size} bytes total)` : text,
      }
    } finally {
      await fh.close()
    }
  } catch {
    return undefined
  }
}
