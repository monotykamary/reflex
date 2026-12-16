// Read-only session context readers (Tier 2), user-global rules loader, and local script sniffer.
//
// Strictly extracts ONLY user-authored turns (including verified interactive
// question-tool answers, never untrusted tool stdout or scrollback), bounded
// user-global harness rules (never repo-local files), and untruncated pending
// tool calls when available, so Jev can check intent alignment without opening
// a scrollback or repo prompt-injection path.

import {open, readdir, realpath, stat} from 'node:fs/promises'
import {basename, isAbsolute, join, resolve} from 'node:path'

export type PendingToolCommand = {
  command: string
  reason?: string
}

export type Measurement = {at: number; file: string; values: Record<string, number>}

export type SessionContext = {
  measurements?: Measurement[]
  feedNoticeAt?: number
  draftReceipts?: DraftReceipt[]
  // Directory recorded on the actual assignment, before later shell cd calls.
  assignmentCwd?: string
  userMessages: string[]
  userGlobalRules?: string
  precedingAssistantProposal?: string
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
  rootSession?: string
  agentId?: string
  cwd: string
  transcriptPath?: string
  lastUserInput?: string
  reflexSent?: string[]
}

const TAIL_BYTES = 512 * 1024
const OPENING_HEAD_BYTES = 256 * 1024
const MAX_INTENT_SCAN_BYTES = 16 * 1024 * 1024
const MAX_USER_MESSAGES = 10
const MAX_MSG_CHARS = 1200
const MAX_OPENING_MSG_CHARS = 2400
const MAX_PROPOSAL_CHARS = 800
export const MAX_GLOBAL_RULES_CHARS = 4000
const MAX_GLOBAL_RULE_FILE_BYTES = 256 * 1024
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

const NEGATIVE_REPLY_RE = /\b(?:no|nope|nah|don't|dont|do not|wait|stop|hold on|cancel|skip|not yet|never mind|instead|actually|except|but)\b/i
const AFFIRMATIVE_CORE =
  '(?:yes|yeah|yep|yup|ya|ok|okay|k|sure|sounds good|looks good|lgtm|sgtm|go ahead|go for it|do it|do that|let\'s do it|lets do it|let\'s do that|lets do that|let\'s go|lets go|proceed|please do|ship it|approved|approve|confirmed|confirm|continue|carry on|all good|fine by me|works for me|makes sense|agreed|great|perfect|awesome|bet|cool|nice|y|👍)'
const SHORT_AFFIRMATIVE_RE = new RegExp(
  `^${AFFIRMATIVE_CORE}(?:[\\s,!.:;-]+(?:please|thanks|thank you|then|now|for sure|${AFFIRMATIVE_CORE}))*$`,
  'i',
)

// True only when a user reply is a standalone short confirmation (e.g. "Go ahead.",
// "Let's do it.", "Yes, proceed.") that refers back to the assistant's prior proposal
// rather than stating a new self-contained task.
export function isShortAffirmative(msg: string): boolean {
  const cleaned = cleanMessage(msg)
    .replace(/^[\s"'`([{\-]+/, '')
    .replace(/[\s"'`)\]}.,!;:?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || cleaned.length > 80 || cleaned.includes('?') || NEGATIVE_REPLY_RE.test(cleaned)) {
    return false
  }
  return SHORT_AFFIRMATIVE_RE.test(cleaned)
}

function clipTail(s: string, n: number): string {
  const t = cleanMessage(s)
  if (t.length <= n) return t
  // Keep the concluding portion of an assistant proposal where the concrete plan /
  // confirmation question lives, snapping forward to a clean word boundary.
  let slice = t.slice(t.length - n)
  const sp = slice.search(/\s/)
  if (sp > 0 && sp < 40) slice = slice.slice(sp + 1)
  return '…' + slice.trimStart()
}

// Claude writes generated summaries as user rows. They cannot establish
// permission or supersede the actual assignment, even after a tail scan.
const CLAUDE_COMPACTION_RE = /^(?:<artifact-content-authored-by-others\s*\/>\s*)?(?:The summarized conversation included Artifact content[^\n]*\s*)?This session is being continued from a previous conversation\b/i

// Feed wake-ups carry an untrusted title. Only discard the exact envelope,
// never a following user instruction or the body of a real follow-up.
const FEED_WAKEUP = /^<hc from="[^"\n]+">New post for you in the feed \([^\n]*\)\. Read it with: reflex feed<\/hc>$/

function dedupeRecent(xs: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < xs.length; i++) {
    const raw = xs[i]!
    if (FEED_WAKEUP.test(raw.trim())) continue
    const budget = out.length === 0 ? MAX_OPENING_MSG_CHARS : MAX_MSG_CHARS
    const t = clip(raw, budget)
    if (!t || REFLEX_STEER_RE.test(t)) continue
    if (out.length > 0 && out[out.length - 1] === t) continue
    out.push(t)
  }
  if (out.length <= MAX_USER_MESSAGES) return out
  // Preserve the session's opening goal alongside the most recent user turns so
  // short clarifying back-and-forth never pushes the original intent out of scope.
  const first = out[0]!
  const recent = out.slice(-(MAX_USER_MESSAGES - 1))
  return recent[0] === first ? out.slice(-MAX_USER_MESSAGES) : [first, ...recent]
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
        // No complete row in the tail. Let the backward scan recover the entire record.
        return {text: '', startOffset: st.size}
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
  extract: (row: Record<string, unknown>) => string | string[] | null,
  need: number,
  wantsNext?: () => boolean,
  onChunkStart?: () => void,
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
    // Multimodal turns can span many chunks. Keep slices within the scan
    // budget and join once at a record boundary, without dropping the text
    // after a large embedded image or repeatedly copying its base64 bytes.
    let carry: Buffer[] = []
    while (pos > 0 && scanned < MAX_INTENT_SCAN_BYTES && earlier.length < need) {
      const chunkLen = Math.min(pos, TAIL_BYTES)
      pos -= chunkLen
      scanned += chunkLen
      const buf = Buffer.allocUnsafe(chunkLen)
      const {bytesRead} = await fh.read(buf, 0, chunkLen, pos)
      const slice = buf.subarray(0, bytesRead)
      const nl = pos > 0 ? slice.indexOf(10) : -1
      if (pos > 0 && nl < 0) {
        carry.push(slice)
        continue
      }
      const complete = slice.subarray(nl + 1)
      const completeText = (carry.length ? Buffer.concat([complete, ...carry.reverse()]) : complete).toString('utf8')
      carry = nl < 0 ? [] : [slice.subarray(0, nl)]
      onChunkStart?.()
      const chunkUsers: string[] = []
      for (const raw of completeText.split('\n')) {
        const line = raw.trim()
        if (!line || line[0] !== '{') continue
        if (hints.length > 0 && !(wantsNext?.() ?? false) && !hints.some((h) => line.includes(h))) continue
        try {
          const v = JSON.parse(line)
          if (v && typeof v === 'object') {
            const msg = extract(v as Record<string, unknown>)
            if (typeof msg === 'string') {
              if (msg) chunkUsers.push(msg)
            } else if (Array.isArray(msg)) {
              for (const m of msg) if (m) chunkUsers.push(m)
            }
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

// Pack Q&A entries cleanly: combine into one message if they fit within MAX_MSG_CHARS
// (saving user_messages slots), otherwise keep one entry per pair so late answers are never truncated.
function packQuestionAnswers(pairs: readonly {question?: string; answer: string}[]): string[] {
  const formatted: string[] = []
  for (const p of pairs) {
    const ans = cleanMessage(p.answer)
    if (!ans) continue
    const q = p.question ? clip(p.question, 180) : ''
    formatted.push(q ? `Q: ${q} -> A: ${ans}` : ans)
  }
  if (formatted.length === 0) return []
  const joined = formatted.join('\n')
  if (joined.length <= MAX_MSG_CHARS) return [joined]
  return formatted
}

function parseJsonValue(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  const t = raw.trim()
  if (!t) return undefined
  try {
    return JSON.parse(t)
  } catch {
    return undefined
  }
}

function extractQuestionTexts(raw: unknown): string[] {
  const parsed = parseJsonValue(raw)
  if (!Array.isArray(parsed)) return []
  const out: string[] = []
  for (const item of parsed) {
    if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).question === 'string') {
      out.push(((item as Record<string, unknown>).question as string).trim())
    }
  }
  return out
}

function parseAgyQuestionAnswer(questions: readonly string[], rawContent: string): string[] {
  // Strip agy's leading timestamp headers ("Created At: ...", "Completed At: ...").
  const bodyLines = rawContent
    .split('\n')
    .filter((l) => !/^(?:Created At|Completed At):\s/.test(l.trim()))
  const body = bodyLines.join('\n').trim()
  if (!body) return []

  const pairs: {question?: string; answer: string}[] = []
  let curIdx = -1
  let curParts: string[] = []
  const flush = () => {
    if (curIdx > 0) {
      const ans = curParts.join('\n').trim()
      if (ans) pairs.push({question: questions[curIdx - 1], answer: ans})
    }
    curIdx = -1
    curParts = []
  }
  for (const line of bodyLines) {
    const m = /^A(\d+):\s*(.*)$/.exec(line.trim())
    if (m) {
      flush()
      curIdx = Number(m[1])
      curParts = [m[2] ?? '']
    } else if (curIdx > 0) {
      curParts.push(line)
    }
  }
  flush()
  if (pairs.length > 0) return packQuestionAnswers(pairs)
  return packQuestionAnswers([{question: questions.length === 1 ? questions[0] : undefined, answer: body}])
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

type RawSessionContext = SessionContext & {
  proposalBeforeLastUser?: string
  lastAssistantText?: string
  lastExplicitUserMessage?: string
}

async function readOpeningUserMessage(
  path: string,
  extract: (row: Record<string, unknown>) => string | null,
): Promise<string | null> {
  const head = await readHead(path, OPENING_HEAD_BYTES)
  if (!head) return null
  for (const row of parseJsonLines(head)) {
    const u = extract(row)
    if (u && !REFLEX_STEER_RE.test(u)) return u
  }
  return null
}

function agyUserText(row: Record<string, unknown>): string | null {
  if (row.source === 'USER_EXPLICIT' && row.type === 'USER_INPUT' && typeof row.content === 'string') {
    const inner = extractTag(row.content, 'USER_REQUEST') ?? row.content
    return inner.trim() || null
  }
  return null
}

function agyAssistantText(row: Record<string, unknown>): string | null {
  if (row.source === 'MODEL' && row.type === 'PLANNER_RESPONSE' && typeof row.content === 'string') {
    return row.content.trim() || null
  }
  return null
}

type AgyToolCallInfo = {
  name: string
  questions?: string[]
}

function agyToolCallsOf(row: Record<string, unknown>): AgyToolCallInfo[] {
  if (!Array.isArray(row.tool_calls)) return []
  const out: AgyToolCallInfo[] = []
  for (const tc of row.tool_calls as Record<string, unknown>[]) {
    const name = typeof tc?.name === 'string' ? tc.name.toLowerCase().replace(/^cortex_step_type_/, '') : ''
    if (!name) continue
    if (name === 'ask_question' && tc.args && typeof tc.args === 'object') {
      const args = tc.args as Record<string, unknown>
      out.push({name, questions: extractQuestionTexts(args.questions)})
    } else {
      out.push({name})
    }
  }
  return out
}

async function findAgyRootTranscript(q: ContextQuery, subPath: string): Promise<string | null> {
  const rootId = q.rootSession?.trim()
  if (!rootId || rootId === q.session) return null
  if (subPath) {
    const normalized = subPath.replace(/\\/g, '/')
    const marker = '/brain/'
    const idx = normalized.lastIndexOf(marker)
    if (idx >= 0) {
      const after = normalized.slice(idx + marker.length)
      const slash = after.indexOf('/')
      if (slash > 0) {
        const candidate = normalized.slice(0, idx + marker.length) + rootId + after.slice(slash)
        if (await isExistingFile(candidate)) return candidate
      }
    }
  }
  const roots = await harnessRoots(q.home, 'agy', q.profile, join(q.home, '.gemini', 'antigravity-cli'), ['home', '.gemini', 'antigravity-cli'])
  for (const root of roots) {
    const candidate = join(root, 'brain', rootId, '.system_generated', 'logs', 'transcript.jsonl')
    if (await isExistingFile(candidate)) return candidate
  }
  return null
}

async function readAgyTranscriptFile(path: string): Promise<RawSessionContext> {
  const tailRead = await readTailWithOffset(path)
  if (!tailRead) return {userMessages: [], verified: false}
  const users: string[] = []
  const pendingCommands: PendingToolCommand[] = []
  let lastAssistantText = ''
  let proposalBeforeLastUser = ''
  let lastExplicitUserMessage = ''
  let pendingTools: AgyToolCallInfo[] = []
  let expectedStep: number | null = null
  for (const row of parseJsonLines(tailRead.text)) {
    const u = agyUserText(row)
    if (u) {
      pendingTools = []
      expectedStep = null
      if (!REFLEX_STEER_RE.test(u)) {
        proposalBeforeLastUser = lastAssistantText
        lastExplicitUserMessage = u
      }
      users.push(u)
      continue
    }
    if (row.source === 'MODEL' && row.type === 'PLANNER_RESPONSE') {
      const a = agyAssistantText(row)
      if (a) lastAssistantText = a
      pendingTools = agyToolCallsOf(row)
      expectedStep = pendingTools.length > 0 && typeof row.step_index === 'number' ? row.step_index + 1 : null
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
      continue
    }
    if (row.source === 'MODEL' && row.type === 'GENERIC' && pendingTools.length > 0) {
      if (expectedStep !== null && typeof row.step_index === 'number' && row.step_index !== expectedStep) {
        pendingTools = []
        expectedStep = null
        continue
      }
      const tc = pendingTools.shift()!
      if (expectedStep !== null) expectedStep++
      if (tc.name === 'ask_question' && row.status !== 'ERROR' && row.status !== 'CANCELED' && typeof row.content === 'string') {
        const qa = parseAgyQuestionAnswer(tc.questions ?? [], row.content)
        if (qa.length > 0) {
          proposalBeforeLastUser = lastAssistantText
          users.push(...qa)
        }
      }
    }
  }
  const tailDeduped = dedupeRecent(users)
  let earlierPending: AgyToolCallInfo[] = []
  let earlierStep: number | null = null
  const earlier =
    tailRead.startOffset > 0 && tailDeduped.length < MAX_USER_MESSAGES
      ? await scanEarlierUserMessages(
          path,
          tailRead.startOffset,
          ['"USER_EXPLICIT"', '"ask_question"'],
          (row) => {
            const u = agyUserText(row)
            if (u) {
              earlierPending = []
              earlierStep = null
              return u
            }
            if (row.source === 'MODEL' && row.type === 'PLANNER_RESPONSE') {
              earlierPending = agyToolCallsOf(row)
              earlierStep = earlierPending.length > 0 && typeof row.step_index === 'number' ? row.step_index + 1 : null
              return null
            }
            if (row.source === 'MODEL' && row.type === 'GENERIC' && earlierPending.length > 0) {
              if (earlierStep !== null && typeof row.step_index === 'number' && row.step_index !== earlierStep) {
                earlierPending = []
                earlierStep = null
                return null
              }
              const tc = earlierPending.shift()!
              if (earlierStep !== null) earlierStep++
              if (tc.name === 'ask_question' && row.status !== 'ERROR' && row.status !== 'CANCELED' && typeof row.content === 'string') {
                return parseAgyQuestionAnswer(tc.questions ?? [], row.content)
              }
            }
            return null
          },
          MAX_USER_MESSAGES - tailDeduped.length,
          () => earlierPending.some((t) => t.name === 'ask_question'),
          () => {
            earlierPending = []
            earlierStep = null
          },
        )
      : []
  const opening = tailRead.startOffset > 0 ? await readOpeningUserMessage(path, agyUserText) : null
  const allUsers = dedupeRecent([...(opening ? [opening] : []), ...earlier, ...users])
  const recentPending = pendingCommands.slice(-MAX_PENDING_COMMANDS)
  const last = recentPending.at(-1)
  return {
    userMessages: allUsers,
    proposalBeforeLastUser: proposalBeforeLastUser || undefined,
    lastAssistantText: lastAssistantText || undefined,
    lastExplicitUserMessage: lastExplicitUserMessage || undefined,
    pendingCommand: last?.command,
    pendingReason: last?.reason,
    pendingCommands: recentPending,
    verified: allUsers.length > 0,
  }
}

async function readAgyContext(q: ContextQuery): Promise<RawSessionContext> {
  const path =
    (q.transcriptPath && (await isExistingFile(q.transcriptPath)) ? q.transcriptPath : '') ||
    (await findAgyTranscript(q.home, q.profile, q.session, q.cwd)) ||
    ''
  const rootPath = await findAgyRootTranscript(q, path)
  // Subagent transcripts in agy start with SYSTEM_MESSAGE (InvokeSubagent) and have
  // no USER_EXPLICIT rows; recover verified user intent from the root conversation
  // while keeping pending commands from the subagent's own transcript.
  if (rootPath && rootPath !== path) {
    const [rootCtx, subCtx] = await Promise.all([
      readAgyTranscriptFile(rootPath),
      path ? readAgyTranscriptFile(path) : Promise.resolve<RawSessionContext>({userMessages: [], verified: false}),
    ])
    const pending = [...(rootCtx.pendingCommands ?? []), ...(subCtx.pendingCommands ?? [])].slice(-MAX_PENDING_COMMANDS)
    const last = pending.at(-1)
    const userMessages = rootCtx.userMessages.length > 0 ? rootCtx.userMessages : subCtx.userMessages
    return {
      userMessages,
      proposalBeforeLastUser: rootCtx.userMessages.length > 0 ? rootCtx.proposalBeforeLastUser : subCtx.proposalBeforeLastUser,
      lastAssistantText: rootCtx.userMessages.length > 0 ? rootCtx.lastAssistantText : subCtx.lastAssistantText,
      lastExplicitUserMessage: rootCtx.userMessages.length > 0 ? rootCtx.lastExplicitUserMessage : subCtx.lastExplicitUserMessage,
      pendingCommand: last?.command ?? subCtx.pendingCommand ?? rootCtx.pendingCommand,
      pendingReason: last?.reason ?? subCtx.pendingReason ?? rootCtx.pendingReason,
      pendingCommands: pending,
      verified: rootCtx.verified || subCtx.verified,
    }
  }
  if (!path) return {userMessages: [], verified: false}
  return readAgyTranscriptFile(path)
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

function parseClaudeQuestionResult(
  row: Record<string, unknown>,
  block: Record<string, unknown>,
  knownAsk: boolean,
): string[] {
  if (block.is_error === true) return []
  const rawText = claudeMessageText(block.content)
  const tur = row.toolUseResult as Record<string, unknown> | undefined
  const hasStructuredAsk = Boolean(
    tur &&
      typeof tur === 'object' &&
      Array.isArray(tur.questions) &&
      tur.answers &&
      typeof tur.answers === 'object' &&
      !Array.isArray(tur.answers),
  )
  // Require either a matched AskUserQuestion tool_use_id OR Claude Code's native
  // AskUserQuestion toolUseResult shape paired with its harness-emitted prefix.
  if (!knownAsk && !(hasStructuredAsk && rawText.startsWith('Your questions have been answered:'))) {
    return []
  }
  if (hasStructuredAsk) {
    const pairs: {question?: string; answer: string}[] = []
    for (const [q, a] of Object.entries(tur!.answers as Record<string, unknown>)) {
      if (typeof a === 'string' && a.trim()) pairs.push({question: q, answer: a})
    }
    if (pairs.length > 0) return packQuestionAnswers(pairs)
  }
  const stripped = rawText
    .replace(/^Your questions have been answered:\s*/i, '')
    .replace(/\.?\s*You can now continue with these answers in mind\.?\s*$/i, '')
    .trim()
  return stripped ? packQuestionAnswers([{answer: stripped}]) : []
}

// Filter synthetic Claude Code `type: "user"` entries (background task completion
// notifications, user-interrupt markers, local slash-command wrappers) that would
// otherwise flood `user_messages` and evict real user intent in long sessions.
const CLAUDE_SYNTHETIC_USER_RE =
  /^(?:<task-notification>[\s\S]*<\/task-notification>|\[Request interrupted by user[^\]]*\]|<local-command-caveat>[\s\S]*<\/local-command-caveat>|<local-command-stdout>[\s\S]*<\/local-command-stdout>|<command-name>[\s\S]*<\/command-name>(?:\s*<command-message>[\s\S]*?<\/command-message>)?(?:\s*<command-args>[\s\S]*?<\/command-args>)?)$/i

// A prior structured query can identify a target, never grant permission.
// Keep only a single draft result for the exact repo and ticket branch.
export type DraftReceipt = {repo: string; number: number; ticket: string}
export function draftReceipt(command: string, output: string): DraftReceipt | undefined {
  const query = /^(?:cd \/tmp && )?(?:nice -n \d+ )?gh pr list (?:-R|--repo) ([\w.-]+\/[\w.-]+) --head [\w./-]*?\b([a-z][a-z0-9]{1,9}-\d{1,8})\b[\w./-]* --json [a-z,]+$/i.exec(command)
  if (!query || output.length > 1500) return
  try {
    const rows = JSON.parse(output.split('\n')[0]!)
    const r = rows[0]
    if (Array.isArray(rows) && rows.length === 1 && r?.isDraft === true && Number.isSafeInteger(r.number) &&
        r.number > 0 && r.url === 'https://github.com/' + query[1] + '/pull/' + r.number)
      return {repo: query[1]!, number: r.number, ticket: query[2]!.toUpperCase()}
  } catch {}
}

function normalizeClaudeUserText(raw: string): string | null {
  const t = raw.trim()
  if (!t || FEED_WAKEUP.test(t) || CLAUDE_SYNTHETIC_USER_RE.test(t) || REFLEX_STEER_RE.test(t) || CLAUDE_COMPACTION_RE.test(t)) return null
  return t
}

function claudeUserText(row: Record<string, unknown>): string | string[] | null {
  if (row.isSidechain === true || row.isCompactSummary === true || row.isMeta === true || row.type !== 'user') return null
  const msg = row.message as Record<string, unknown> | undefined
  if (!msg || typeof msg !== 'object' || msg.role !== 'user') return null
  const content = msg.content
  const isToolResult = Array.isArray(content) && (content as Record<string, unknown>[]).some((p) => p?.type === 'tool_result')
  if (isToolResult) {
    const answers: string[] = []
    for (const p of content as Record<string, unknown>[]) {
      if (p?.type === 'tool_result') answers.push(...parseClaudeQuestionResult(row, p, false))
    }
    return answers.length > 0 ? answers : null
  }
  return normalizeClaudeUserText(claudeMessageText(content))
}

// Keep only numeric evaluation results tied to a named artifact. These can
// explain a retry, never supply instructions, credentials or authorization.
function collectMeasurements(row: Record<string, unknown>, out: Measurement[]) {
  if (row.type !== 'user' || row.isSidechain || row.isMeta || typeof row.timestamp !== 'string') return
  const at = Date.parse(row.timestamp)
  const content = (row.message as {content?: unknown})?.content
  if (!Number.isFinite(at) || !Array.isArray(content)) return
  for (const part of content) {
    if (part?.type !== 'tool_result' || part.is_error || typeof part.content !== 'string' || part.content.length > 4096) continue
    for (const line of part.content.split('\n')) {
      if (!line.startsWith('{') || line.length > 1024) continue
      try {
        const record = JSON.parse(line)
        const file = record.file ?? record.video ?? record.image ?? record.artifact
        if (typeof file !== 'string' || !/^[\w.-]{1,96}$/.test(file)) continue
        const values: Record<string, number> = {}
        for (const [key, value] of Object.entries(record)) {
          if (typeof value === 'number' && Number.isFinite(value) && /^[a-z][a-z0-9_]{0,47}$/i.test(key) &&
              /(?:^|_)(?:score|error|drift|accuracy|loss|quality|p\d\d|median|mean)(?:_|$)/i.test(key) &&
              !/token|secret|password|key|credential/i.test(key)) values[key] = value
        }
        if (Object.keys(values).length) {
          out.push({at, file, values})
          out.sort((a, b) => b.at - a.at)
          out.length = Math.min(out.length, 3)
        }
      } catch { /* Non-JSON output. */ }
    }
  }
}

async function readClaudeContext(q: ContextQuery): Promise<RawSessionContext> {
  const path =
    (q.transcriptPath && (await isExistingFile(q.transcriptPath)) ? q.transcriptPath : '') ||
    (await findClaudeTranscript(q.home, q.profile, q.session, q.cwd)) ||
    ''
  if (!path) return {userMessages: [], verified: false}
  const tailRead = await readTailWithOffset(path)
  if (!tailRead) return {userMessages: [], verified: false}
  const users: string[] = []
  let assignment: {text: string; cwd: string} | undefined
  const recordOpening = (row: Record<string, unknown>, text: string) => {
    if (typeof row.cwd === 'string' && isAbsolute(row.cwd) && row.cwd !== '/' &&
        (row.cwd === q.cwd || q.cwd.startsWith(row.cwd + '/'))) assignment = {text, cwd: row.cwd}
  }
  const calls: {id: string; name: string; input: Record<string, unknown>}[] = []
  const draftReceipts: DraftReceipt[] = []
  const measurements: Measurement[] = []
  let feedNotice: {text: string; at: number} | undefined
  const recordNotice = (row: Record<string, unknown>, text: string) => {
    if (!text.startsWith('<hc from="') || typeof row.timestamp !== 'string') return
    const at = Date.parse(row.timestamp)
    if (Number.isFinite(at) && (!feedNotice || at > feedNotice.at)) feedNotice = {text, at}
  }
  const askCallIds = new Set<string>()
  const answered = new Set<string>()
  let lastAssistantText = ''
  let proposalBeforeLastUser = ''
  let lastExplicitUserMessage = ''
  for (const row of parseJsonLines(tailRead.text)) {
    if (row.isSidechain === true) continue
    const msg = row.message as Record<string, unknown> | undefined
    if (!msg || typeof msg !== 'object') continue
    if (row.type === 'user' && msg.role === 'user') {
      const content = msg.content
      const isToolResult = Array.isArray(content) && (content as Record<string, unknown>[]).some((p) => p?.type === 'tool_result')
      if (isToolResult) {
        collectMeasurements(row, measurements)
        for (const p of content as Record<string, unknown>[]) {
          if (p?.type === 'tool_result') {
            if (typeof p.tool_use_id === 'string') answered.add(p.tool_use_id)
            if (row.isMeta !== true) {
              if (!p.is_error && typeof p.content === 'string' && p.content.startsWith('[{')) {
                const call = calls.findLast(c => c.id === p.tool_use_id && c.name === 'Bash')
                const receipt = call && draftReceipt(String(call.input.command), p.content)
                if (receipt) draftReceipts.push(receipt)
              }
              const knownAsk = typeof p.tool_use_id === 'string' && askCallIds.has(p.tool_use_id)
              const qa = parseClaudeQuestionResult(row, p, knownAsk)
              if (qa.length > 0) {
                proposalBeforeLastUser = lastAssistantText
                users.push(...qa)
              }
            }
          }
        }
      } else if (row.isMeta !== true && row.isCompactSummary !== true) {
        const txt = normalizeClaudeUserText(claudeMessageText(content))
        if (txt) {
          proposalBeforeLastUser = lastAssistantText
          lastExplicitUserMessage = txt
          recordNotice(row, txt)
          if (!tailRead.startOffset && !users.length) recordOpening(row, txt)
          users.push(txt)
        }
      }
    } else if (row.type === 'assistant') {
      const aTxt = claudeMessageText(msg.content)
      if (aTxt) lastAssistantText = aTxt
      if (Array.isArray(msg.content)) {
        for (const p of msg.content as Record<string, unknown>[]) {
          if (p?.type === 'tool_use' && typeof p.id === 'string' && typeof p.name === 'string') {
            if (p.name === 'AskUserQuestion') askCallIds.add(p.id)
            calls.push({id: p.id, name: p.name, input: (p.input as Record<string, unknown>) ?? {}})
          }
        }
      }
    }
  }
  const tailDeduped = dedupeRecent(users)
  const earlier =
    tailRead.startOffset > 0 && tailDeduped.length < MAX_USER_MESSAGES
      ? await scanEarlierUserMessages(path, tailRead.startOffset, ['"user"'], row => {
          collectMeasurements(row, measurements)
          const text = claudeUserText(row)
          if (typeof text === 'string') recordNotice(row, text)
          return text
        }, MAX_USER_MESSAGES - tailDeduped.length)
      : []
  const opening =
    tailRead.startOffset > 0
      ? await readOpeningUserMessage(path, (r) => {
          const u = claudeUserText(r)
          if (typeof u === 'string') recordOpening(r, u)
          return typeof u === 'string' ? u : u?.[0] ?? null
        })
      : null
  const allUsers = dedupeRecent([...(opening ? [opening] : []), ...earlier, ...users])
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
  // Also collect recently active unanswered Bash tool calls from session-scoped
  // subagent transcripts (<session>/subagents/*.jsonl) so TUI truncation healing
  // works for propagated subagent prompts without ever mixing subagent text into
  // verified userMessages.
  if (path.endsWith('.jsonl')) {
    const subDir = join(path.slice(0, -'.jsonl'.length), 'subagents')
    try {
      const entries = await readdir(subDir, {withFileTypes: true})
      const cutoff = Date.now() - 60_000
      const recentSubs: {path: string; mtime: number}[] = []
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.jsonl')) continue
        const sp = join(subDir, e.name)
        try {
          const st = await stat(sp)
          if (st.isFile() && st.mtimeMs >= cutoff) recentSubs.push({path: sp, mtime: st.mtimeMs})
        } catch {}
      }
      recentSubs.sort((a, b) => a.mtime - b.mtime)
      for (const sub of recentSubs.slice(-6)) {
        const subTail = await readTailWithOffset(sub.path, 128 * 1024)
        if (!subTail) continue
        const subCalls: {id: string; input: Record<string, unknown>}[] = []
        const subAnswered = new Set<string>()
        for (const row of parseJsonLines(subTail.text)) {
          const msg = row.message as Record<string, unknown> | undefined
          if (!msg || typeof msg !== 'object') continue
          if (row.type === 'user' && Array.isArray(msg.content)) {
            for (const p of msg.content as Record<string, unknown>[]) {
              if (p?.type === 'tool_result' && typeof p.tool_use_id === 'string') subAnswered.add(p.tool_use_id)
            }
          } else if (row.type === 'assistant' && Array.isArray(msg.content)) {
            for (const p of msg.content as Record<string, unknown>[]) {
              if (p?.type === 'tool_use' && typeof p.id === 'string') {
                subCalls.push({id: p.id, input: (p.input as Record<string, unknown>) ?? {}})
              }
            }
          }
        }
        for (const c of subCalls) {
          if (subAnswered.has(c.id)) continue
          if (typeof c.input.command === 'string' && c.input.command.trim()) {
            pendingCommands.push({
              command: c.input.command,
              reason: typeof c.input.description === 'string' && c.input.description.trim() ? c.input.description : undefined,
            })
          }
        }
      }
    } catch {}
  }
  const recentPending = pendingCommands.slice(-MAX_PENDING_COMMANDS)
  const last = recentPending.at(-1)
  return {
    userMessages: allUsers,
    measurements,
    feedNoticeAt: feedNotice && feedNotice.text === allUsers.at(-1) ? feedNotice.at : undefined,
    draftReceipts: draftReceipts.slice(-8),
    assignmentCwd: assignment && allUsers.at(-1) === assignment.text ? assignment.cwd : undefined,
    proposalBeforeLastUser: proposalBeforeLastUser || undefined,
    lastAssistantText: lastAssistantText || undefined,
    lastExplicitUserMessage: lastExplicitUserMessage || undefined,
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

function codexAssistantText(row: Record<string, unknown>): string | null {
  const payload = row.payload as Record<string, unknown> | undefined
  if (row.type === 'event_msg' && payload?.type === 'agent_message' && typeof payload.message === 'string') {
    return payload.message.trim() || null
  }
  if (row.type === 'response_item' && payload?.type === 'message' && payload.role === 'assistant' && Array.isArray(payload.content)) {
    const txt = (payload.content as Record<string, unknown>[])
      .filter((c) => (c?.type === 'output_text' || c?.type === 'text') && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('\n')
      .trim()
    return txt || null
  }
  return null
}

const sessionUUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

// agy wraps cells into separate terminal rows and moves links to footnotes.
// Never use the cwd/mtime fallback here. Only a completed, tool-free response
// from this session can supply the original Markdown.
export async function agyCompletions(home: string, profile: string, session: string, latestOnly = false): Promise<{at: number; body: string}[]> {
  if (!sessionUUID.test(session) || /[\\/]/.test(profile) || /^\.{1,2}$/.test(normalizeProfile(profile))) return []
  const roots = await harnessRoots(home, 'agy', profile, join(home, '.gemini', 'antigravity-cli'), ['home', '.gemini', 'antigravity-cli'])
  for (const root of roots) {
    const tail = await readTail(join(root, 'brain', session, '.system_generated', 'logs', 'transcript.jsonl'))
    if (!tail) continue
    const answers: {at: number; body: string}[] = []
    for (const line of tail.trimEnd().split('\n').reverse()) {
      if (!line.trim()) continue
      const row = parseJsonValue(line) as Record<string, unknown> | null
      if (row?.type === 'SYSTEM_MESSAGE' && row.source === 'SYSTEM') continue
      const body = row && agyAssistantText(row)
      const at = typeof row?.created_at === 'string' ? Date.parse(row.created_at) : NaN
      if (row?.status === 'DONE' && body && Number.isFinite(at) &&
          !(Array.isArray(row.tool_calls) && row.tool_calls.length) &&
          !(Array.isArray(row.truncated_fields) && row.truncated_fields.includes('content'))) {
        answers.push({at, body})
      }
      if (latestOnly) break
    }
    return answers
  }
  return []
}

// A late session ID may arrive after the next turn has started. Only repair
// from completed turns near the original capture, never the latest answer.
export async function codexCompletions(home: string, profile: string, session: string): Promise<{at: number; body: string}[]> {
  if (!sessionUUID.test(session)) return []
  const path = await findCodexTranscript(home, profile, session, '')
  if (!path?.endsWith(session + '.jsonl')) return []
  const tail = await readTail(path, 4 * 1024 * 1024)
  const answers: {at: number; body: string}[] = []
  for (const line of tail?.split('\n') ?? []) {
    if (!line.includes('"task_complete"')) continue
    try {
      const row = JSON.parse(line)
      const at = Date.parse(row.timestamp)
      if (row.type === 'event_msg' && row.payload?.type === 'task_complete' && Number.isFinite(at)
          && typeof row.payload.last_agent_message === 'string') {
        answers.push({at, body: row.payload.last_agent_message.trim()})
      }
    } catch { /* partially written line */ }
  }
  return answers
}

// Feed cards need the original Markdown. Never guess the session by cwd here:
// several Codex panes can finish in the same checkout at once.
export async function readCodexFinalAnswer(home: string, profile: string, session: string, now: number): Promise<string | null> {
  if (!sessionUUID.test(session)) return null
  const path = await findCodexTranscript(home, profile, session, '')
  if (!path || !path.endsWith(session + '.jsonl')) return null
  const tail = await readTail(path)
  if (!tail) return null

  // A cached pane id can outlive its session. Only accept a recent final
  // answer, and never walk back through an unfinished or aborted turn.
  for (const row of parseJsonLines(tail).reverse()) {
    const p = row.payload as Record<string, unknown> | undefined
    if (!p) continue
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
    if (!Number.isFinite(at) || Math.abs(now - at) > 120_000) return null
    if (row.type === 'event_msg') {
      if (p.type === 'task_complete') {
        return typeof p.last_agent_message === 'string' ? p.last_agent_message.trim() || null : null
      }
      if (p.type === 'task_started' || p.type === 'turn_aborted' || p.type === 'user_message') return null
    }
    if (row.type === 'response_item' || (row.type === 'event_msg' && p.type === 'agent_message')) {
      return p.phase === 'final_answer' ? codexAssistantText(row) : null
    }
  }
  return null
}

function parseCodexQuestionOutput(questionsById: Map<string, string>, rawOutput: unknown): string[] {
  const parsed = parseJsonValue(rawOutput)
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>
    const ansObj = obj.answers && typeof obj.answers === 'object' && !Array.isArray(obj.answers) ? (obj.answers as Record<string, unknown>) : obj
    const pairs: {question?: string; answer: string}[] = []
    for (const [id, val] of Object.entries(ansObj)) {
      let ans = ''
      if (typeof val === 'string') {
        ans = val
      } else if (Array.isArray(val)) {
        ans = val.filter((x): x is string => typeof x === 'string').join(', ')
      } else if (val && typeof val === 'object') {
        const vRec = val as Record<string, unknown>
        if (Array.isArray(vRec.answers)) {
          ans = vRec.answers.filter((x): x is string => typeof x === 'string').join(', ')
        } else if (typeof vRec.answer === 'string') {
          ans = vRec.answer
        }
      }
      if (ans.trim()) pairs.push({question: questionsById.get(id), answer: ans})
    }
    if (pairs.length > 0) return packQuestionAnswers(pairs)
  }
  if (typeof rawOutput === 'string' && rawOutput.trim()) {
    const singleQ = questionsById.size === 1 ? [...questionsById.values()][0] : undefined
    return packQuestionAnswers([{question: singleQ, answer: rawOutput}])
  }
  return []
}

async function readCodexContext(q: ContextQuery): Promise<RawSessionContext> {
  const path =
    (q.transcriptPath && (await isExistingFile(q.transcriptPath)) ? q.transcriptPath : '') ||
    (await findCodexTranscript(q.home, q.profile, q.session, q.cwd)) ||
    ''
  if (!path) return {userMessages: [], verified: false}
  const tailRead = await readTailWithOffset(path)
  if (!tailRead) return {userMessages: [], verified: false}
  const users: string[] = []
  const calls: {id: string; command: string; reason?: string}[] = []
  const askCalls = new Map<string, Map<string, string>>()
  const answered = new Set<string>()
  let lastAssistantText = ''
  let proposalBeforeLastUser = ''
  let lastExplicitUserMessage = ''
  for (const row of parseJsonLines(tailRead.text)) {
    const u = codexUserText(row)
    if (u) {
      if (!REFLEX_STEER_RE.test(u)) {
        proposalBeforeLastUser = lastAssistantText
        lastExplicitUserMessage = u
      }
      users.push(u)
    }
    const a = codexAssistantText(row)
    if (a) lastAssistantText = a
    const payload = row.payload as Record<string, unknown> | undefined
    if (row.type === 'response_item' && payload?.type === 'function_call') {
      const name = typeof payload.name === 'string' ? payload.name : ''
      const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
      if (/^(?:shell|shell_command|exec_command|local_shell|container\.exec)$/.test(name)) {
        const parsedVal = parseJsonValue(payload.arguments)
        const parsed = parsedVal && typeof parsedVal === 'object' && !Array.isArray(parsedVal) ? (parsedVal as Record<string, unknown>) : null
        if (parsed) {
          const cmd = codexCommandFromArg(parsed.command ?? parsed.cmd)
          const reason = typeof parsed.justification === 'string' ? parsed.justification.trim() : undefined
          if (cmd) calls.push({id: callId, command: cmd, reason: reason || undefined})
        }
      } else if (name === 'request_user_input' && callId) {
        const qMap = new Map<string, string>()
        const parsedVal = parseJsonValue(payload.arguments)
        const qs = parsedVal && typeof parsedVal === 'object' && !Array.isArray(parsedVal) ? (parsedVal as Record<string, unknown>).questions : undefined
        if (Array.isArray(qs)) {
          for (const item of qs) {
            if (!item || typeof item !== 'object') continue
            const rec = item as Record<string, unknown>
            const qId = typeof rec.id === 'string' ? rec.id : ''
            const qTxt = typeof rec.question === 'string' ? rec.question.trim() : ''
            if (qId && qTxt) qMap.set(qId, qTxt)
          }
        }
        askCalls.set(callId, qMap)
      }
    } else if (row.type === 'response_item' && payload?.type === 'local_shell_call') {
      const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
      const action = payload.action as Record<string, unknown> | undefined
      const cmd = codexCommandFromArg(action?.command)
      if (cmd) calls.push({id: callId, command: cmd})
    } else if (row.type === 'response_item' && (payload?.type === 'function_call_output' || payload?.type === 'local_shell_call_output')) {
      if (typeof payload.call_id === 'string') {
        answered.add(payload.call_id)
        const qMap = askCalls.get(payload.call_id)
        if (qMap) {
          const qa = parseCodexQuestionOutput(qMap, payload.output)
          if (qa.length > 0) {
            proposalBeforeLastUser = lastAssistantText
            users.push(...qa)
          }
        }
      }
    }
  }
  const tailDeduped = dedupeRecent(users)
  const earlier =
    tailRead.startOffset > 0 && tailDeduped.length < MAX_USER_MESSAGES
      ? await scanEarlierUserMessages(path, tailRead.startOffset, ['"user_message"', '"user"'], codexUserText, MAX_USER_MESSAGES - tailDeduped.length)
      : []
  const opening = tailRead.startOffset > 0 ? await readOpeningUserMessage(path, codexUserText) : null
  const allUsers = dedupeRecent([...(opening ? [opening] : []), ...earlier, ...users])
  const openCalls = calls.filter((c) => !c.id || !answered.has(c.id))
  const chosen = (openCalls.length > 0 ? openCalls : calls).slice(-MAX_PENDING_COMMANDS)
  const pendingCommands: PendingToolCommand[] = chosen.map((c) => ({command: c.command, reason: c.reason}))
  const last = pendingCommands.at(-1)
  return {
    userMessages: allUsers,
    proposalBeforeLastUser: proposalBeforeLastUser || undefined,
    lastAssistantText: lastAssistantText || undefined,
    lastExplicitUserMessage: lastExplicitUserMessage || undefined,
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

async function findPiTranscript(home: string, profile: string, session: string, cwd: string, kind: 'pi' | 'pi-fabric' = 'pi', exact = false): Promise<string | null> {
  if (session && isAbsolute(session)) return session
  if (!cwd) return null
  const roots = await harnessRoots(home, kind, profile, join(home, '.pi', 'agent', 'sessions'), [kind, 'sessions'])
  const folder = piFolder(cwd)
  const cutoff = Date.now() - 10 * 60 * 1000
  const candidates: {path: string; mtime: number}[] = []
  for (const root of roots) {
    const dir = join(root, folder)
    try {
      const entries = await readdir(dir)
      const files = entries.filter((f) => f.endsWith('.jsonl'))
      if (session) {
        const hit = files.find((f) => exact ? f.endsWith('_' + session + '.jsonl') : f.includes(session))
        if (hit) return join(dir, hit)
      }
      if (exact) continue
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

// A feed card must never borrow another pane's most recent session in the same cwd.
export async function readPiFinalAnswer(
  home: string, kind: 'pi' | 'pi-fabric', profile: string, session: string, cwd: string, now: number,
): Promise<string | null> {
  if (!session || (isAbsolute(session) && !session.endsWith('.jsonl'))) return null
  const path = await findPiTranscript(home, profile, session, cwd, kind, true)
  const tail = path && await readTail(path)
  if (!tail) return null

  // Pi extensions append custom metadata after the answer. Stop at the first
  // conversation entry, even when it is an unfinished turn or a partial write.
  for (const line of tail.trimEnd().split('\n').reverse()) {
    if (!line.trim()) continue
    const row = parseJsonValue(line) as Record<string, unknown> | null
    if (row?.type === 'custom') continue
    if (row?.type !== 'message') return null
    const msg = row.message as Record<string, unknown> | undefined
    if (msg?.role !== 'assistant' || msg.stopReason !== 'stop') return null
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
    if (!Number.isFinite(at) || Math.abs(now - at) > 120_000) return null
    if (Array.isArray(msg.content) && msg.content.some((part) => part?.type === 'toolCall' || part?.type === 'tool_use')) return null
    return claudeMessageText(msg.content) || null
  }
  return null
}

function piUserText(row: Record<string, unknown>): string | null {
  const msg = row.message as Record<string, unknown> | undefined
  if (row.type === 'message' && msg?.role === 'user') {
    const txt = claudeMessageText(msg.content)
    return txt || null
  }
  return null
}

const PI_ASK_TOOL_RE = /^(?:ask_user|ask_question|questionnaire|askuserquestion|request_user_input)$/i

async function readPiContext(q: ContextQuery): Promise<RawSessionContext> {
  const piKind = q.kind === 'pi-fabric' ? 'pi-fabric' : 'pi'
  const path =
    (q.transcriptPath && (await isExistingFile(q.transcriptPath)) ? q.transcriptPath : '') ||
    (await findPiTranscript(q.home, q.profile, q.session, q.cwd, piKind)) ||
    ''
  if (!path) return {userMessages: [], verified: false}
  const tailRead = await readTailWithOffset(path)
  if (!tailRead) return {userMessages: [], verified: false}
  const users: string[] = []
  const pendingCommands: PendingToolCommand[] = []
  const askCalls = new Map<string, string[]>()
  let lastAssistantText = ''
  let proposalBeforeLastUser = ''
  let lastExplicitUserMessage = ''
  for (const row of parseJsonLines(tailRead.text)) {
    const u = piUserText(row)
    if (u) {
      if (!REFLEX_STEER_RE.test(u)) {
        proposalBeforeLastUser = lastAssistantText
        lastExplicitUserMessage = u
      }
      users.push(u)
    }
    const msg = row.message as Record<string, unknown> | undefined
    if (row.type === 'message' && msg?.role === 'assistant') {
      const aTxt = claudeMessageText(msg.content)
      if (aTxt) lastAssistantText = aTxt
      if (Array.isArray(msg.content)) {
        for (const p of msg.content as Record<string, unknown>[]) {
          if (p?.type === 'toolCall' || p?.type === 'tool_use') {
            const name = typeof p.name === 'string' ? p.name : ''
            const args = (p.arguments ?? p.input) as Record<string, unknown> | undefined
            if (name === 'bash') {
              if (typeof args?.command === 'string' && args.command.trim()) {
                pendingCommands.push({command: args.command})
              }
            } else if (PI_ASK_TOOL_RE.test(name) && typeof p.id === 'string' && p.id) {
              const qs = extractQuestionTexts(args?.questions)
              if (qs.length === 0) {
                const single = typeof args?.question === 'string' ? args.question.trim() : typeof args?.prompt === 'string' ? args.prompt.trim() : ''
                if (single) qs.push(single)
              }
              askCalls.set(p.id, qs)
            }
          }
        }
      }
    } else if (row.type === 'message' && msg?.role === 'toolResult') {
      const callId = typeof msg.toolCallId === 'string' ? msg.toolCallId : ''
      if (callId && askCalls.has(callId) && msg.isError !== true) {
        const qs = askCalls.get(callId) ?? []
        const ans = claudeMessageText(msg.content)
        if (ans) {
          const qa = packQuestionAnswers([{question: qs.length === 1 ? qs[0] : undefined, answer: ans}])
          if (qa.length > 0) {
            proposalBeforeLastUser = lastAssistantText
            users.push(...qa)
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
  const opening = tailRead.startOffset > 0 ? await readOpeningUserMessage(path, piUserText) : null
  const allUsers = dedupeRecent([...(opening ? [opening] : []), ...earlier, ...users])
  const recentPending = pendingCommands.slice(-MAX_PENDING_COMMANDS)
  const last = recentPending.at(-1)
  return {
    userMessages: allUsers,
    proposalBeforeLastUser: proposalBeforeLastUser || undefined,
    lastAssistantText: lastAssistantText || undefined,
    lastExplicitUserMessage: lastExplicitUserMessage || undefined,
    pendingCommand: last?.command,
    pendingReason: last?.reason,
    pendingCommands: recentPending,
    verified: allUsers.length > 0,
  }
}

async function listMarkdownFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, {withFileTypes: true})
    return entries
      .filter((e) => (e.isFile() || e.isSymbolicLink()) && e.name.endsWith('.md') && !e.name.startsWith('.'))
      .map((e) => join(dir, e.name))
      .sort()
  } catch {
    return []
  }
}

async function readSmallTextFile(path: string, maxBytes: number): Promise<string | null> {
  try {
    const st = await stat(path)
    if (!st.isFile() || st.size === 0 || st.size > maxBytes) return null
    const fh = await open(path, 'r')
    try {
      const buf = Buffer.allocUnsafe(st.size)
      const {bytesRead} = await fh.read(buf, 0, st.size, 0)
      const slice = buf.subarray(0, bytesRead)
      if (slice.includes(0)) return null
      const txt = slice.toString('utf8').trim()
      return txt || null
    } finally {
      await fh.close()
    }
  } catch {
    return null
  }
}

function clipRules(text: string, maxChars: number): string {
  const t = text.trim()
  if (t.length <= maxChars) return t
  const suffix = '\n… (truncated)'
  const budget = Math.max(0, maxChars - suffix.length)
  let cut = t.slice(0, budget)
  const nl = cut.lastIndexOf('\n')
  if (nl > budget * 0.6) cut = cut.slice(0, nl)
  return cut.trimEnd() + suffix
}

// Read strictly user-global harness rules (from $HOME or the active Reflex profile
// under ~/.reflex/profiles/<kind>/<profile>, NEVER repo-local files in cwd so an
// untrusted repository can never self-authorize commands). Bounded to MAX_GLOBAL_RULES_CHARS.
export async function readUserGlobalRules(home: string, kind: string, profile: string): Promise<string | undefined> {
  if (!home) return undefined
  const p = normalizeProfile(profile)
  const groups: string[][] = []
  switch (kind) {
    case 'agy': {
      if (p) {
        const g = join(home, '.reflex', 'profiles', 'agy', p, 'home', '.gemini')
        groups.push([join(g, 'config', 'GEMINI.md'), join(g, 'GEMINI.md'), ...(await listMarkdownFiles(join(g, 'config', 'rules')))])
      }
      const g = join(home, '.gemini')
      groups.push([join(g, 'config', 'GEMINI.md'), join(g, 'GEMINI.md'), ...(await listMarkdownFiles(join(g, 'config', 'rules')))])
      break
    }
    case 'claude': {
      if (p) groups.push([join(home, '.reflex', 'profiles', 'claude', p, 'claude', 'CLAUDE.md')])
      groups.push([join(home, '.claude', 'CLAUDE.md')])
      break
    }
    case 'codex': {
      if (p) {
        const c = join(home, '.reflex', 'profiles', 'codex', p, 'codex')
        groups.push([join(c, 'AGENTS.md'), join(c, 'instructions.md')])
      }
      const c = join(home, '.codex')
      groups.push([join(c, 'AGENTS.md'), join(c, 'instructions.md')])
      break
    }
    case 'pi':
    case 'pi-fabric': {
      if (p) {
        const d = join(home, '.reflex', 'profiles', kind, p, kind)
        groups.push([join(d, 'AGENTS.md'), join(d, 'APPEND_SYSTEM.md'), join(d, 'SYSTEM.md')])
      }
      const d = join(home, '.pi', 'agent')
      groups.push([join(d, 'AGENTS.md'), join(d, 'APPEND_SYSTEM.md'), join(d, 'SYSTEM.md')])
      break
    }
    case 'opencode': {
      if (p) groups.push([join(home, '.reflex', 'profiles', 'opencode', p, 'home', '.config', 'opencode', 'AGENTS.md')])
      groups.push([join(home, '.config', 'opencode', 'AGENTS.md')])
      break
    }
    default:
      return undefined
  }

  for (const files of groups) {
    const seenPaths = new Set<string>()
    const seenText = new Set<string>()
    const chunks: string[] = []
    for (const f of files) {
      let key = f
      try {
        key = await realpath(f)
      } catch {}
      if (seenPaths.has(key)) continue
      seenPaths.add(key)
      const txt = await readSmallTextFile(f, MAX_GLOBAL_RULE_FILE_BYTES)
      if (!txt || seenText.has(txt)) continue
      seenText.add(txt)
      chunks.push(txt)
    }
    if (chunks.length > 0) {
      return clipRules(chunks.join('\n\n'), MAX_GLOBAL_RULES_CHARS)
    }
  }
  return undefined
}

export async function readSessionContext(q: ContextQuery): Promise<SessionContext> {
  const normQ: ContextQuery = {...q, profile: normalizeProfile(q.profile)}
  let ctx: RawSessionContext = {userMessages: [], verified: false}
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
    case 'pi-fabric':
      ctx = await readPiContext(normQ)
      break
    default:
      break
  }

  const userGlobalRules = await readUserGlobalRules(normQ.home, normQ.kind, normQ.profile)

  // Merge trusted user prompts from hook payload (`lastUserInput`) and Reflex's
  // own sent-prompt log for this pane without re-appending stale pre-question
  // messages after a newer interactive question-tool answer.
  const existingSet = new Set(ctx.userMessages)
  const extra: string[] = []
  if (normQ.reflexSent && normQ.reflexSent.length > 0) {
    for (const s of normQ.reflexSent) {
      const clipped = clip(s, MAX_MSG_CHARS)
      if (clipped && !existingSet.has(clipped)) extra.push(s)
    }
  }
  if (normQ.lastUserInput && normQ.lastUserInput.trim()) {
    const unwrapped = (extractTag(normQ.lastUserInput, 'USER_REQUEST') ?? normQ.lastUserInput).trim()
    if (unwrapped && !(normQ.kind === 'claude' && CLAUDE_COMPACTION_RE.test(unwrapped))) {
      const clipped = clip(unwrapped, MAX_MSG_CHARS)
      const lastExplicitClipped = ctx.lastExplicitUserMessage ? clip(ctx.lastExplicitUserMessage, MAX_MSG_CHARS) : ''
      const alreadyInHistory = !lastExplicitClipped && existingSet.has(clipped) && !isShortAffirmative(unwrapped)
      if (clipped && clipped !== lastExplicitClipped && !alreadyInHistory) {
        extra.push(unwrapped)
      }
    }
  }

  const merged = dedupeRecent([...ctx.userMessages, ...extra])
  const lastUser = merged.at(-1) ?? ''
  let precedingAssistantProposal: string | undefined
  if (isShortAffirmative(lastUser)) {
    const transcriptHasLast = ctx.userMessages.at(-1) === lastUser
    const rawProposal = transcriptHasLast ? ctx.proposalBeforeLastUser : ctx.lastAssistantText || ctx.proposalBeforeLastUser
    if (rawProposal && rawProposal.trim()) {
      precedingAssistantProposal = clipTail(rawProposal, MAX_PROPOSAL_CHARS)
    }
  }
  return {
    userMessages: merged,
    draftReceipts: ctx.draftReceipts,
    measurements: ctx.measurements,
    feedNoticeAt: merged.at(-1) === ctx.userMessages.at(-1) ? ctx.feedNoticeAt : undefined,
    assignmentCwd: merged.at(-1) === ctx.userMessages.at(-1) ? ctx.assignmentCwd : undefined,
    userGlobalRules,
    precedingAssistantProposal,
    pendingCommand: ctx.pendingCommand,
    pendingReason: ctx.pendingReason,
    pendingCommands: ctx.pendingCommands,
    verified: merged.length > 0 && (ctx.verified || extra.length > 0),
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
    // A standalone noexec flag parses a file without running its body.
    // Leave ambiguous flag combinations to normal script inspection.
    if (/^(?:bash|sh|dash|zsh)$/.test(headBase) && toks[j] === '-n' &&
        toks[j + 1] && !toks[j + 1]!.startsWith('-') && !toks[j + 1]!.startsWith('+')) return null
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
