// Read-only session context readers (Tier 2) and local script sniffer.
//
// Strictly extracts ONLY user-authored turns (never untrusted tool stdout or
// scrollback) plus untruncated pending tool calls when available, so Jev can
// check intent alignment without opening a scrollback prompt-injection path.

import {open, readdir, stat} from 'node:fs/promises'
import {basename, isAbsolute, join, resolve} from 'node:path'

export type PendingToolCommand = {
  command: string
  reason?: string
}

export type SessionContext = {
  userMessages: string[]
  pendingCommand?: string
  pendingReason?: string
  pendingCommands?: PendingToolCommand[]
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
const MAX_INTENT_SCAN_BYTES = 8 * 1024 * 1024
const MAX_USER_MESSAGES = 4
const MAX_MSG_CHARS = 800
const MAX_SCRIPT_BYTES = 4096
const MAX_SUBCMD_EXCERPT_BYTES = 2048
const MAX_PENDING_COMMANDS = 8

// Normalize profile strings: "agy[tom]" -> "tom", "claude[]" -> "", "tom" -> "tom".
export function normalizeProfile(raw: string): string {
  const t = raw.trim()
  if (!t) return ''
  const m = /^[^[\]]+\[([^\]]*)\]$/.exec(t)
  return m ? m[1]!.trim() : t
}

function cleanMessage(s: string): string {
  // Compact verbose pasted image attachment paths (`[image: /very/long/path.png]`)
  // so they don't consume the user-message character budget ahead of real intent.
  return s.replace(/\[image:\s*[^\]]+\]/gi, '[image]').trim()
}

function clip(s: string, n: number): string {
  const t = cleanMessage(s)
  return t.length > n ? t.slice(0, n) + '…' : t
}

// When a pane has no recorded profile label (e.g. started manually or via a
// machine default profile), search both the default harness directory and all
// local Reflex profile directories for that harness.
async function harnessRoots(home: string, kind: string, profile: string, ownDir: string, profileSubpath: string[]): Promise<string[]> {
  const p = normalizeProfile(profile)
  if (p) return [join(home, '.reflex', 'profiles', kind, p, ...profileSubpath)]
  const roots = [ownDir]
  const base = join(home, '.reflex', 'profiles', kind)
  try {
    const entries = await readdir(base, {withFileTypes: true})
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      roots.push(join(base, e.name, ...profileSubpath))
    }
  } catch {}
  return roots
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

async function readHead(path: string, maxBytes = 16384): Promise<string | null> {
  try {
    const st = await stat(path)
    if (!st.isFile() || st.size === 0) return null
    const fh = await open(path, 'r')
    try {
      const len = Math.min(st.size, maxBytes)
      const buf = Buffer.allocUnsafe(len)
      const {bytesRead} = await fh.read(buf, 0, len, 0)
      return buf.subarray(0, bytesRead).toString('utf8')
    } finally {
      await fh.close()
    }
  } catch {
    return null
  }
}

async function isExistingFile(path: string): Promise<boolean> {
  if (!path) return false
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

type TailRead = {
  text: string
  // Exact byte offset in the file where `text` starts on a complete line boundary.
  startOffset: number
}

async function readTailWithOffset(path: string, maxBytes = TAIL_BYTES): Promise<TailRead | null> {
  try {
    const st = await stat(path)
    if (!st.isFile() || st.size === 0) return null
    const fh = await open(path, 'r')
    try {
      const start = st.size > maxBytes ? st.size - maxBytes : 0
      const len = st.size - start
      const buf = Buffer.allocUnsafe(len)
      const {bytesRead} = await fh.read(buf, 0, len, start)
      const slice = buf.subarray(0, bytesRead)
      if (start > 0) {
        const nl = slice.indexOf(10)
        if (nl >= 0) {
          return {text: slice.subarray(nl + 1).toString('utf8'), startOffset: start + nl + 1}
        }
        return {text: slice.toString('utf8'), startOffset: start}
      }
      return {text: slice.toString('utf8'), startOffset: 0}
    } finally {
      await fh.close()
    }
  } catch {
    return null
  }
}

async function readTail(path: string, maxBytes = TAIL_BYTES): Promise<string | null> {
  const r = await readTailWithOffset(path, maxBytes)
  return r ? r.text : null
}

// When a long session's 512 KB tail has fewer than MAX_USER_MESSAGES user prompts,
// scan earlier chunks backward (up to MAX_INTENT_SCAN_BYTES) using fast substring
// hints so earlier user intent is never lost to verbose tool output.
async function scanEarlierUserMessages(
  path: string,
  stopOffset: number,
  hints: readonly string[],
  extract: (row: Record<string, unknown>) => string | null,
  need: number,
): Promise<string[]> {
  if (stopOffset <= 0 || need <= 0) return []
  let fh
  try {
    fh = await open(path, 'r')
  } catch {
    return []
  }
  const earlier: string[] = []
  try {
    let pos = stopOffset
    let scanned = 0
    let carry: Buffer = Buffer.alloc(0)
    while (pos > 0 && scanned < MAX_INTENT_SCAN_BYTES && earlier.length < need) {
      const chunkLen = Math.min(pos, TAIL_BYTES)
      pos -= chunkLen
      scanned += chunkLen
      const buf = Buffer.allocUnsafe(chunkLen)
      const {bytesRead} = await fh.read(buf, 0, chunkLen, pos)
      const slice = buf.subarray(0, bytesRead)
      const combined = carry.length > 0 ? Buffer.concat([slice, carry]) : slice
      let completeText = ''
      if (pos > 0) {
        const nl = combined.indexOf(10)
        if (nl < 0) {
          carry = combined.length <= 2 * 1024 * 1024 ? combined : Buffer.alloc(0)
          continue
        }
        carry = combined.subarray(0, nl)
        completeText = combined.subarray(nl + 1).toString('utf8')
      } else {
        completeText = combined.toString('utf8')
        carry = Buffer.alloc(0)
      }
      const chunkUsers: string[] = []
      for (const raw of completeText.split('\n')) {
        const line = raw.trim()
        if (!line || line[0] !== '{') continue
        if (hints.length > 0 && !hints.some((h) => line.includes(h))) continue
        try {
          const v = JSON.parse(line)
          if (v && typeof v === 'object') {
            const msg = extract(v as Record<string, unknown>)
            if (msg) chunkUsers.push(msg)
          }
        } catch {}
      }
      if (chunkUsers.length > 0) earlier.unshift(...chunkUsers)
    }
  } finally {
    await fh.close()
  }
  return earlier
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

async function fileMentionsCwd(path: string, cwd: string): Promise<boolean> {
  const tail = await readTail(path, 65536)
  if (tail && tail.includes(cwd)) return true
  const head = await readHead(path, 16384)
  return Boolean(head && head.includes(cwd))
}

// Antigravity CLI (agy): brain/<session>/.system_generated/logs/transcript.jsonl
async function findAgyTranscript(home: string, profile: string, session: string, cwd: string): Promise<string | null> {
  const roots = await harnessRoots(home, 'agy', profile, join(home, '.gemini', 'antigravity-cli'), ['home', '.gemini', 'antigravity-cli'])
  if (session) {
    for (const root of roots) {
      const candidate = join(root, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl')
      if (await isExistingFile(candidate)) return candidate
    }
  }
  const candidates: {path: string; mtime: number}[] = []
  const cutoff = Date.now() - 10 * 60 * 1000
  for (const root of roots) {
    const brainDir = join(root, 'brain')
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
    } catch {}
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  const top = candidates.slice(0, 8)
  if (top.length === 0) return null
  if (!cwd) return top.length === 1 ? top[0]!.path : null
  for (const c of top) {
    if (await fileMentionsCwd(c.path, cwd)) return c.path
  }
  // If only one conversation was active in the last 30s, use it.
  if (top.length === 1 && Date.now() - top[0]!.mtime <= 30_000) return top[0]!.path
  return null
}

function agyUserText(row: Record<string, unknown>): string | null {
  if (row.source === 'USER_EXPLICIT' && row.type === 'USER_INPUT' && typeof row.content === 'string') {
    const inner = extractTag(row.content, 'USER_REQUEST') ?? row.content
    return inner.trim() || null
  }
  return null
}

async function readAgyContext(q: ContextQuery): Promise<SessionContext> {
  const path =
    (q.transcriptPath && (await isExistingFile(q.transcriptPath)) ? q.transcriptPath : '') ||
    (await findAgyTranscript(q.home, q.profile, q.session, q.cwd)) ||
    ''
  if (!path) return {userMessages: [], verified: false}
  const tailRead = await readTailWithOffset(path)
  if (!tailRead) return {userMessages: [], verified: false}
  const users: string[] = []
  const pendingCommands: PendingToolCommand[] = []
  for (const row of parseJsonLines(tailRead.text)) {
    const u = agyUserText(row)
    if (u) users.push(u)
    if (Array.isArray(row.tool_calls)) {
      for (const tc of row.tool_calls as Record<string, unknown>[]) {
        const tcName = typeof tc?.name === 'string' ? tc.name.toLowerCase().replace(/^cortex_step_type_/, '') : ''
        if (tcName === 'run_command' && tc.args && typeof tc.args === 'object') {
          const args = tc.args as Record<string, unknown>
          const cmd = unquoteArg(args.CommandLine ?? args.commandLine)
          const sum = unquoteArg(args.toolSummary ?? args.tool_summary)
          if (cmd) pendingCommands.push({command: cmd, reason: sum || undefined})
        }
      }
    }
  }
  const tailDeduped = dedupeRecent(users)
  const earlier =
    tailRead.startOffset > 0 && tailDeduped.length < MAX_USER_MESSAGES
      ? await scanEarlierUserMessages(path, tailRead.startOffset, ['"USER_EXPLICIT"'], agyUserText, MAX_USER_MESSAGES - tailDeduped.length)
      : []
  const allUsers = dedupeRecent([...earlier, ...users])
  const recentPending = pendingCommands.slice(-MAX_PENDING_COMMANDS)
  const last = recentPending.at(-1)
  return {
    userMessages: allUsers,
    pendingCommand: last?.command,
    pendingReason: last?.reason,
    pendingCommands: recentPending,
    verified: allUsers.length > 0,
  }
}

// Claude Code: ~/.claude/projects/*/<session>.jsonl (or profile's claude dir)
function claudeProjectFolder(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9-]/g, '-')
}

async function findClaudeTranscript(home: string, profile: string, session: string, cwd: string): Promise<string | null> {
  const dirs = await harnessRoots(home, 'claude', profile, join(home, '.claude', 'projects'), ['claude', 'projects'])
  if (session) {
    for (const dir of dirs) {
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
    }
    return null
  }
  if (!cwd) return null
  // Fallback for unhooked Claude TUI panes without a known session ID: newest recent .jsonl in the matching project folder.
  const folder = claudeProjectFolder(cwd)
  const cutoff = Date.now() - 10 * 60 * 1000
  const candidates: {path: string; mtime: number}[] = []
  for (const dir of dirs) {
    const projDir = join(dir, folder)
    try {
      const entries = await readdir(projDir, {withFileTypes: true})
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.jsonl')) continue
        const p = join(projDir, e.name)
        try {
          const st = await stat(p)
          if (st.isFile() && st.mtimeMs >= cutoff) candidates.push({path: p, mtime: st.mtimeMs})
        } catch {}
      }
    } catch {}
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  return candidates[0]?.path ?? null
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

function claudeUserText(row: Record<string, unknown>): string | null {
  if (row.isSidechain === true || row.isMeta === true || row.type !== 'user') return null
  const msg = row.message as Record<string, unknown> | undefined
  if (!msg || typeof msg !== 'object' || msg.role !== 'user') return null
  const content = msg.content
  const isToolResult = Array.isArray(content) && (content as Record<string, unknown>[]).some((p) => p?.type === 'tool_result')
  if (isToolResult) return null
  const txt = claudeMessageText(content)
  return txt || null
}

async function readClaudeContext(q: ContextQuery): Promise<SessionContext> {
  const path =
    (q.transcriptPath && (await isExistingFile(q.transcriptPath)) ? q.transcriptPath : '') ||
    (await findClaudeTranscript(q.home, q.profile, q.session, q.cwd)) ||
    ''
  if (!path) return {userMessages: [], verified: false}
  const tailRead = await readTailWithOffset(path)
  if (!tailRead) return {userMessages: [], verified: false}
  const users: string[] = []
  const calls: {id: string; name: string; input: Record<string, unknown>}[] = []
  const answered = new Set<string>()
  for (const row of parseJsonLines(tailRead.text)) {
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
  const tailDeduped = dedupeRecent(users)
  const earlier =
    tailRead.startOffset > 0 && tailDeduped.length < MAX_USER_MESSAGES
      ? await scanEarlierUserMessages(path, tailRead.startOffset, ['"user"'], claudeUserText, MAX_USER_MESSAGES - tailDeduped.length)
      : []
  const allUsers = dedupeRecent([...earlier, ...users])
  const pendingCommands: PendingToolCommand[] = []
  for (const c of calls) {
    if (answered.has(c.id)) continue
    if (typeof c.input.command === 'string' && c.input.command.trim()) {
      pendingCommands.push({
        command: c.input.command,
        reason: typeof c.input.description === 'string' && c.input.description.trim() ? c.input.description : undefined,
      })
    }
  }
  const recentPending = pendingCommands.slice(-MAX_PENDING_COMMANDS)
  const last = recentPending.at(-1)
  return {
    userMessages: allUsers,
    pendingCommand: last?.command,
    pendingReason: last?.reason,
    pendingCommands: recentPending,
    verified: allUsers.length > 0,
  }
}

// Codex CLI: ~/.codex/sessions/YYYY/MM/DD/*<session>*.jsonl
async function findCodexTranscript(home: string, profile: string, session: string, cwd: string): Promise<string | null> {
  const roots = await harnessRoots(home, 'codex', profile, join(home, '.codex', 'sessions'), ['codex', 'sessions'])
  if (session) {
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
    for (const root of roots) {
      const hit = await walk(root, 0)
      if (hit) return hit
    }
    return null
  }

  // Fallback for Codex TUI panes without a recorded session ID: scan recent sessions
  // in newest YYYY/MM/DD directories and match session_meta cwd.
  const cutoff = Date.now() - 10 * 60 * 1000
  const candidates: {path: string; mtime: number}[] = []
  const collect = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4 || candidates.length >= 24) return
    try {
      const entries = await readdir(dir, {withFileTypes: true})
      entries.sort((a, b) => (a.name < b.name ? 1 : -1))
      const limit = depth < 3 ? 3 : entries.length
      for (const e of entries.slice(0, limit)) {
        const full = join(dir, e.name)
        if (e.isFile() && e.name.endsWith('.jsonl')) {
          try {
            const st = await stat(full)
            if (st.isFile() && st.mtimeMs >= cutoff) candidates.push({path: full, mtime: st.mtimeMs})
          } catch {}
        } else if (e.isDirectory()) {
          await collect(full, depth + 1)
        }
      }
    } catch {}
  }
  for (const root of roots) await collect(root, 0)
  candidates.sort((a, b) => b.mtime - a.mtime)
  const top = candidates.slice(0, 8)
  if (top.length === 0) return null
  if (!cwd) return top.length === 1 ? top[0]!.path : null
  for (const c of top) {
    const head = await readHead(c.path, 8192)
    if (head && head.includes(cwd)) return c.path
    const tail = await readTail(c.path, 32768)
    if (tail && tail.includes(cwd)) return c.path
  }
  if (top.length === 1 && Date.now() - top[0]!.mtime <= 30_000) return top[0]!.path
  return null
}

function codexCommandFromArg(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (Array.isArray(v)) {
    const parts = v.filter((x): x is string => typeof x === 'string')
    // Unwrap ["bash", "-lc", "..."] / ["sh", "-c", "..."] shell wrappers.
    if (parts.length >= 3 && /^(?:\/[\w./-]+\/)?(?:bash|sh|zsh|dash)$/.test(parts[0]!) && /^-[a-z]*c$/.test(parts[1]!)) {
      return parts.slice(2).join(' ').trim()
    }
    return parts.join(' ').trim()
  }
  return ''
}

function codexUserText(row: Record<string, unknown>): string | null {
  const payload = row.payload as Record<string, unknown> | undefined
  if (row.type === 'event_msg' && payload?.type === 'user_message' && typeof payload.message === 'string') {
    return payload.message.trim() || null
  }
  if (row.type === 'response_item' && payload?.type === 'message' && payload.role === 'user' && Array.isArray(payload.content)) {
    const txt = (payload.content as Record<string, unknown>[])
      .filter((c) => c?.type === 'input_text' && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('\n')
      .trim()
    if (txt && !txt.startsWith('<environment_context>')) return txt
  }
  return null
}

async function readCodexContext(q: ContextQuery): Promise<SessionContext> {
  const path =
    (q.transcriptPath && (await isExistingFile(q.transcriptPath)) ? q.transcriptPath : '') ||
    (await findCodexTranscript(q.home, q.profile, q.session, q.cwd)) ||
    ''
  if (!path) return {userMessages: [], verified: false}
  const tailRead = await readTailWithOffset(path)
  if (!tailRead) return {userMessages: [], verified: false}
  const users: string[] = []
  const calls: {id: string; command: string; reason?: string}[] = []
  const answered = new Set<string>()
  for (const row of parseJsonLines(tailRead.text)) {
    const u = codexUserText(row)
    if (u) users.push(u)
    const payload = row.payload as Record<string, unknown> | undefined
    if (row.type === 'response_item' && payload?.type === 'function_call') {
      const name = typeof payload.name === 'string' ? payload.name : ''
      const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
      if (/^(?:shell|shell_command|exec_command|local_shell|container\.exec)$/.test(name)) {
        let parsed: Record<string, unknown> | null = null
        if (typeof payload.arguments === 'string') {
          try {
            const v = JSON.parse(payload.arguments)
            if (v && typeof v === 'object') parsed = v as Record<string, unknown>
          } catch {}
        } else if (payload.arguments && typeof payload.arguments === 'object') {
          parsed = payload.arguments as Record<string, unknown>
        }
        if (parsed) {
          const cmd = codexCommandFromArg(parsed.command ?? parsed.cmd)
          const reason = typeof parsed.justification === 'string' ? parsed.justification.trim() : undefined
          if (cmd) calls.push({id: callId, command: cmd, reason: reason || undefined})
        }
      }
    } else if (row.type === 'response_item' && payload?.type === 'local_shell_call') {
      const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
      const action = payload.action as Record<string, unknown> | undefined
      const cmd = codexCommandFromArg(action?.command)
      if (cmd) calls.push({id: callId, command: cmd})
    } else if (row.type === 'response_item' && (payload?.type === 'function_call_output' || payload?.type === 'local_shell_call_output')) {
      if (typeof payload.call_id === 'string') answered.add(payload.call_id)
    }
  }
  const tailDeduped = dedupeRecent(users)
  const earlier =
    tailRead.startOffset > 0 && tailDeduped.length < MAX_USER_MESSAGES
      ? await scanEarlierUserMessages(path, tailRead.startOffset, ['"user_message"', '"user"'], codexUserText, MAX_USER_MESSAGES - tailDeduped.length)
      : []
  const allUsers = dedupeRecent([...earlier, ...users])
  const openCalls = calls.filter((c) => !c.id || !answered.has(c.id))
  const chosen = (openCalls.length > 0 ? openCalls : calls).slice(-MAX_PENDING_COMMANDS)
  const pendingCommands: PendingToolCommand[] = chosen.map((c) => ({command: c.command, reason: c.reason}))
  const last = pendingCommands.at(-1)
  return {
    userMessages: allUsers,
    pendingCommand: last?.command,
    pendingReason: last?.reason,
    pendingCommands,
    verified: allUsers.length > 0,
  }
}

// pi: ~/.pi/agent/sessions/--<cwd>--/*_<session>.jsonl (or direct path)
function piFolder(cwd: string): string {
  const trimmed = cwd.replace(/^[/\\]/, '')
  return '--' + trimmed.replace(/[/\\:]/g, '-') + '--'
}

async function findPiTranscript(home: string, profile: string, session: string, cwd: string): Promise<string | null> {
  if (session && isAbsolute(session)) return session
  if (!cwd) return null
  const roots = await harnessRoots(home, 'pi', profile, join(home, '.pi', 'agent', 'sessions'), ['pi', 'sessions'])
  const folder = piFolder(cwd)
  const cutoff = Date.now() - 10 * 60 * 1000
  const candidates: {path: string; mtime: number}[] = []
  for (const root of roots) {
    const dir = join(root, folder)
    try {
      const entries = await readdir(dir)
      const files = entries.filter((f) => f.endsWith('.jsonl'))
      if (session) {
        const hit = files.find((f) => f.includes(session))
        if (hit) return join(dir, hit)
      }
      for (const f of files) {
        const full = join(dir, f)
        try {
          const st = await stat(full)
          if (st.isFile() && st.mtimeMs >= cutoff) candidates.push({path: full, mtime: st.mtimeMs})
        } catch {}
      }
    } catch {}
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  return candidates[0]?.path ?? null
}

function piUserText(row: Record<string, unknown>): string | null {
  const msg = row.message as Record<string, unknown> | undefined
  if (row.type === 'message' && msg?.role === 'user') {
    const txt = claudeMessageText(msg.content)
    return txt || null
  }
  return null
}

async function readPiContext(q: ContextQuery): Promise<SessionContext> {
  const path =
    (q.transcriptPath && (await isExistingFile(q.transcriptPath)) ? q.transcriptPath : '') ||
    (await findPiTranscript(q.home, q.profile, q.session, q.cwd)) ||
    ''
  if (!path) return {userMessages: [], verified: false}
  const tailRead = await readTailWithOffset(path)
  if (!tailRead) return {userMessages: [], verified: false}
  const users: string[] = []
  const pendingCommands: PendingToolCommand[] = []
  for (const row of parseJsonLines(tailRead.text)) {
    const u = piUserText(row)
    if (u) users.push(u)
    const msg = row.message as Record<string, unknown> | undefined
    if (row.type === 'message' && msg?.role === 'assistant' && Array.isArray(msg.content)) {
      for (const p of msg.content as Record<string, unknown>[]) {
        if ((p?.type === 'toolCall' || p?.type === 'tool_use') && p.name === 'bash') {
          const args = (p.arguments ?? p.input) as Record<string, unknown> | undefined
          if (typeof args?.command === 'string' && args.command.trim()) {
            pendingCommands.push({command: args.command})
          }
        }
      }
    }
  }
  const tailDeduped = dedupeRecent(users)
  const earlier =
    tailRead.startOffset > 0 && tailDeduped.length < MAX_USER_MESSAGES
      ? await scanEarlierUserMessages(path, tailRead.startOffset, ['"user"'], piUserText, MAX_USER_MESSAGES - tailDeduped.length)
      : []
  const allUsers = dedupeRecent([...earlier, ...users])
  const recentPending = pendingCommands.slice(-MAX_PENDING_COMMANDS)
  const last = recentPending.at(-1)
  return {
    userMessages: allUsers,
    pendingCommand: last?.command,
    pendingReason: last?.reason,
    pendingCommands: recentPending,
    verified: allUsers.length > 0,
  }
}

export async function readSessionContext(q: ContextQuery): Promise<SessionContext> {
  const normQ: ContextQuery = {...q, profile: normalizeProfile(q.profile)}
  let ctx: SessionContext = {userMessages: [], verified: false}
  switch (normQ.kind) {
    case 'agy':
      ctx = await readAgyContext(normQ)
      break
    case 'claude':
      ctx = await readClaudeContext(normQ)
      break
    case 'codex':
      ctx = await readCodexContext(normQ)
      break
    case 'pi':
      ctx = await readPiContext(normQ)
      break
    default:
      break
  }

  // Merge trusted user prompts from hook payload (`lastUserInput`) and Reflex's
  // own sent-prompt log for this pane.
  const extra: string[] = []
  if (normQ.reflexSent && normQ.reflexSent.length > 0) extra.push(...normQ.reflexSent)
  if (normQ.lastUserInput && normQ.lastUserInput.trim()) {
    const unwrapped = extractTag(normQ.lastUserInput, 'USER_REQUEST') ?? normQ.lastUserInput
    if (unwrapped.trim()) extra.push(unwrapped.trim())
  }

  const merged = dedupeRecent([...ctx.userMessages, ...extra])
  return {
    userMessages: merged,
    pendingCommand: ctx.pendingCommand,
    pendingReason: ctx.pendingReason,
    pendingCommands: ctx.pendingCommands,
    verified: ctx.verified || extra.length > 0,
  }
}

// Local script sniffer: when a command runs a local script file (e.g.
// `sh scripts/test.sh`, `python3 /path/probe.py`, `./build/install.sh`),
// read a bounded snippet so Jev judges the actual script body, not a filename.
const INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'dash', 'python', 'python3', 'bun', 'node', 'ruby', 'perl'])
const SCRIPT_EXTS = ['.sh', '.bash', '.zsh', '.py', '.ts', '.mts', '.js', '.mjs', '.rb', '.pl']

// Split a shell command into top-level sub-commands on `;`, `&&`, `||`, `|`, or `\n` outside quotes.
function splitSubcommands(cmd: string): string[][] {
  const cmds: string[][] = []
  let toks: string[] = []
  let cur = ''
  let quote: '' | "'" | '"' = ''
  const flushTok = () => {
    if (cur) {
      toks.push(cur)
      cur = ''
    }
  }
  const flushCmd = () => {
    flushTok()
    if (toks.length > 0) {
      cmds.push(toks)
      toks = []
    }
  }
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[++i]!
      } else if (ch === quote) {
        quote = ''
      } else {
        cur += ch
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (ch === '\n' || ch === ';' || ch === '|' || ch === '&') {
      flushCmd()
      if ((ch === '|' || ch === '&') && cmd[i + 1] === ch) i++
    } else if (/\s/.test(ch)) {
      flushTok()
    } else {
      cur += ch
    }
  }
  flushCmd()
  return cmds
}

function expandPath(raw: string, cwd: string, home: string): string | null {
  const expanded = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw === '~' ? home : raw
  return isAbsolute(expanded) ? expanded : cwd ? resolve(cwd, expanded) : null
}

function extractScriptRefFromTokens(toks: readonly string[], cwd: string, home: string): {path: string; subcommand?: string} | null {
  let i = 0
  // Skip leading VAR=val assignments and common command wrappers.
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
    if (t === 'env') {
      i++
      while (i < toks.length) {
        const f = toks[i]!
        if (f === '-u' || f === '-C' || f === '-S') {
          i += 2
          continue
        }
        if (f.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(f)) {
          i++
          continue
        }
        break
      }
      continue
    }
    if (t === 'nohup' || t === 'command' || t === 'time' || t === 'exec') {
      i++
      continue
    }
    if (t === 'nice') {
      i++
      if (i < toks.length && toks[i] === '-n') i += 2
      else if (i < toks.length && /^-\d+$/.test(toks[i]!)) i++
      continue
    }
    if (t === 'timeout') {
      i++
      while (i < toks.length && toks[i]!.startsWith('-')) {
        const f = toks[i]!
        i++
        if (f === '-k' || f === '-s') i++
      }
      if (i < toks.length) i++ // duration
      continue
    }
    break
  }
  if (i >= toks.length) return null
  const head = toks[i]!
  const headBase = basename(head)
  let candidate: string | null = null
  let argIdx = i + 1
  if (INTERPRETERS.has(headBase)) {
    let j = i + 1
    let readsStdin = false
    while (j < toks.length && toks[j]!.startsWith('-')) {
      // Inline code (`-c`, `-e`) is not a script file; `-s` may take `< script.sh`.
      if (toks[j] === '-c' || toks[j] === '-e') return null
      if (toks[j] === '-s') readsStdin = true
      j++
    }
    if (!readsStdin && j < toks.length && toks[j] !== '<') {
      candidate = toks[j]!
      argIdx = j + 1
    }
  } else if (head.includes('/') || SCRIPT_EXTS.some((ext) => head.endsWith(ext))) {
    candidate = head
    argIdx = i + 1
  }
  // Also sniff stdin-redirected local scripts, e.g. `ssh host 'sh -s' < /path/to/script.sh`.
  if (!candidate) {
    for (let k = i + 1; k < toks.length; k++) {
      const tk = toks[k]!
      if (tk === '<' && k + 1 < toks.length) {
        const next = toks[k + 1]!
        if (SCRIPT_EXTS.some((ext) => next.endsWith(ext))) {
          candidate = next
          argIdx = toks.length
          break
        }
      } else if (tk.startsWith('<') && tk.length > 1) {
        const next = tk.slice(1)
        if (SCRIPT_EXTS.some((ext) => next.endsWith(ext))) {
          candidate = next
          argIdx = toks.length
          break
        }
      }
    }
  }
  if (!candidate || candidate.startsWith('-')) return null
  if (!SCRIPT_EXTS.some((ext) => candidate!.endsWith(ext)) && !candidate.startsWith('./') && !candidate.startsWith('/')) {
    return null
  }
  const fullPath = expandPath(candidate, cwd, home)
  if (!fullPath) return null
  // Capture an optional leading subcommand identifier (e.g. `skill` in `sh reflex.sh skill install --on workbench`).
  let subcommand: string | undefined
  for (let k = argIdx; k < toks.length; k++) {
    const tk = toks[k]!
    if (tk.startsWith('-')) continue
    if (/^[A-Za-z_][A-Za-z0-9_-]{1,31}$/.test(tk)) subcommand = tk
    break
  }
  return {path: fullPath, subcommand}
}

function extractScriptRef(command: string, cwd: string, home: string): {path: string; subcommand?: string} | null {
  let effectiveCwd = cwd
  for (const toks of splitSubcommands(command.trim())) {
    if (toks[0] === 'cd' && toks[1] && !toks[1].startsWith('-')) {
      const next = expandPath(toks[1], effectiveCwd, home)
      if (next) effectiveCwd = next
      continue
    }
    const hit = extractScriptRefFromTokens(toks, effectiveCwd, home)
    if (hit) return hit
  }
  return null
}

export function extractScriptPath(command: string, cwd: string, home: string): string | null {
  return extractScriptRef(command, cwd, home)?.path ?? null
}

function findSubcommandExcerpt(fullText: string, subcommand: string): string | null {
  const esc = subcommand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const fnRe = new RegExp(`^[ \\t]*(?:(?:async[ \\t]+)?function[ \\t]+${esc}\\b|def[ \\t]+${esc}\\b|${esc}[ \\t]*\\([ \\t]*\\)[ \\t]*\\{)`, 'm')
  const caseRe = new RegExp(`^[ \\t]*(?:[A-Za-z0-9_|-]+\\|)?${esc}(?:\\|[A-Za-z0-9_|-]+)?\\)[ \\t]*(?:#.*)?$`, 'm')
  const m = fnRe.exec(fullText) ?? caseRe.exec(fullText)
  if (!m || m.index < MAX_SCRIPT_BYTES) return null
  const slice = fullText.slice(m.index, m.index + MAX_SUBCMD_EXCERPT_BYTES)
  return slice.trim() ? slice : null
}

export async function readReferencedScript(
  command: string,
  cwd: string,
  home: string,
): Promise<{path: string; snippet: string} | undefined> {
  const ref = extractScriptRef(command, cwd, home)
  if (!ref) return undefined
  const p = ref.path
  try {
    const st = await stat(p)
    if (!st.isFile() || st.size === 0 || st.size > 2 * 1024 * 1024) return undefined
    const fh = await open(p, 'r')
    try {
      const readAll = Boolean(ref.subcommand && st.size > MAX_SCRIPT_BYTES && st.size <= 512 * 1024)
      const len = readAll ? st.size : Math.min(st.size, MAX_SCRIPT_BYTES)
      const buf = Buffer.allocUnsafe(len)
      const {bytesRead} = await fh.read(buf, 0, len, 0)
      const slice = buf.subarray(0, bytesRead)
      // Reject binary files (NUL byte).
      if (slice.includes(0)) return undefined
      const headText = slice.subarray(0, Math.min(bytesRead, MAX_SCRIPT_BYTES)).toString('utf8')
      let snippet = st.size > MAX_SCRIPT_BYTES ? headText + `\n... (truncated, ${st.size} bytes total)` : headText
      if (readAll && ref.subcommand) {
        const fullText = slice.toString('utf8')
        const excerpt = findSubcommandExcerpt(fullText, ref.subcommand)
        if (excerpt) {
          snippet += `\n\n--- matched subcommand "${ref.subcommand}" ---\n` + excerpt
        }
      }
      return {path: p, snippet}
    } finally {
      await fh.close()
    }
  } catch {
    return undefined
  }
}
