// Runtime engine for Reflex's shared Board & personalized "For You" feeds.
//
// - Persists posts, replies, media references, and user taste preferences in
//   <data>/feed.json (atomic write, mode 0600).
// - Serves local agents & CLI tools over <data>/feed.sock (mode 0600) with zero
//   bearer-token ceremony.
// - Scores every new/edited post asynchronously across the human owner AND all
//   live agents across sessions, projects, and machines using Reflex's active
//   System 1 decision model (TypeSafe Jev, Gemini Decision, OpenAI Decisions,
//   SubQ Snap, OpenRouter, or Vercel) with automatic deterministic fallback.
// - Performs non-duplicative passive extraction from finished agent turns and
//   auto-resolves open items when answered directly in a terminal.
// - Enforces all gdp-wired invariants from daemon/src/feed-policy.ts.

import {chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {createServer, type Server, type Socket} from 'node:net'
import {hostname} from 'node:os'
import {basename, dirname, join, posix} from 'node:path'
import {createHash} from 'node:crypto'
import {agyCompletions, codexCompletions, readAmpFinalAnswer, readCodexFinalAnswer, readPiFinalAnswer} from './context.ts'
import * as Core from './core.ts'
import {
  buildFeedScoreRequest,
  buildPassiveExtractRequest,
  buildResolutionCheckRequest,
  type FeedPostView,
  type FeedSubscriberProfile,
  isTerminalNoiseLine,
  parseFeedScoreResponse,
  parsePassiveExtractResponse,
  parseResolutionCheckResponse,
  passiveHeuristicJudgments,
  scorePostHeuristic,
  type SubscriberScore,
  summarizeTurnTitle,
} from './feed-decision.ts'
import {classifyPost, comparePosts} from './feed-order.ts'
import * as FP from './feed-policy.ts'
import type {AgentDeliveryState, ExplicitTarget, FeedKind, FeedMedia, FeedPostStatus, FeedUrgency} from './feed-policy.ts'
import {paneMachine} from './folders.ts'
import type {Child} from './child-events.ts'
import {sameSession} from './hc.ts'
import type {Agent} from './model.ts'
import type {DecisionOpts} from './route.ts'
import {trim} from './str.ts'

export type FeedOption = {
  key: string
  label: string
  detail?: string
}

export type FeedReply = {
  id: string
  at: number
  author: string // 'user' or pane id
  authorLabel: string
  authorKind?: string
  authorProfile?: string
  authorSession?: string
  authorCwd?: string
  authorMachine?: string
  originHost?: string
  body: string
  choiceKey?: string
  images?: string[]
  mediaPath?: string
  mediaDisplayPath?: string
  mediaIndex?: number
  mediaCount?: number
  mediaTimeMs?: number
  via: 'ui' | 'cli' | 'terminal' | 'agent'
  delivered?: boolean
  deliveredTo?: string[]
}

export type FeedPost = {
  id: string
  seq: number
  at: number
  updatedAt: number
  source: 'explicit' | 'passive' | 'gate'
  kind: FeedKind
  status: FeedPostStatus
  authorPane: string
  // The address at post time survives child exit and is translated on peers.
  childPane?: string
  parentPane?: string
  parentNotified?: boolean
  parentRead?: boolean
  authorName: string
  authorKind: string
  authorProfile?: string
  authorSession?: string
  resumedAt?: number
  cwd: string
  project: string
  machine: string
  originHost?: string
  title: string
  body: string
  media: FeedMedia[]
  options: FeedOption[]
  mentions: string[]
  tags: string[]
  threadId?: string
  supersedes?: string
  supersededBy?: string
  replies: FeedReply[]
  userScore: number
  userUrgency: FeedUrgency
  userReason: string
  userSeenAt?: number
  userSeenReplies?: string[]
  snoozedUntil?: number
  resolvedAt?: number
  resolvedBy?: string
  codexFallbackAt?: number
  codexMarkdown?: boolean
  agyMarkdown?: boolean
  childWait?: string
  turnSig?: string
}

export type FeedPrefs = {
  rules: string
  likedExamples: string[]
  dismissedExamples: string[]
}

export type AgentQueueEntry = {
  postId: string
  seq: number
  scoreBp: number
  urgency: FeedUrgency
  reason: string
  enqueuedAt: number
  /** Only true for directly actionable explicit items (direct @mention or reply). */
  nudgeable: boolean
  /** True when queued for a user follow-up reply added after the post was already closed/resolved. */
  followUpReply?: boolean
}

type PendingDirectReply = {
  postId: string
  replyId: string
  msg: string
  enqueuedAt: number
  isPrimary: boolean
  inFlight?: boolean
  nextAttemptAt?: number
}

type ReplyRecipientTarget = {
  isPostAuthor: boolean
  isPrimary: boolean
  pane: string
  name: string
  kind: string
  profile: string
  session: string
  cwd: string
  machine: string
}

type AgentFeedRecord = {
  pane: string
  queue: Map<string, AgentQueueEntry>
  pendingReplies: Map<string, PendingDirectReply>
  seen: Set<string>
  nudged: Set<string>
  delivery: AgentDeliveryState
  brief: string
  seeded: boolean
  nudgeSending?: boolean
  nudgeRetryAt?: number
  lastNudgeAt: number
  lastSeenAliveAt: number
  lastExplicitPostAt: number
  lastPassiveDecideAt: number
  lastTurnSig: string
}

type ChildContact = {
  pane: string
  created: string
  parent: string
  name: string
  kind: string
  profile: string
  cwd: string
  session: string
  finished: boolean
  cancelled: boolean
  resumedPane?: string
}

// Reading is personal. A concurrently arriving reply must survive a stale click
// or a sync from a peer with a faster clock.
function isRead(p: FeedPost) {
  if (p.userSeenAt === undefined) return false
  const seen = new Set(p.userSeenReplies)
  return p.replies.every(r => r.author === 'user' || seen.has(r.id))
}

// Retire only untouched machine-generated notices from older daemons.
// Keep conversations, including ones that started on a status card.
function obsoleteChildNotice(p: FeedPost): boolean {
  if (!p.parentPane || p.body || p.replies?.length || p.tags?.length !== 2 ||
      p.tags[0] !== 'child' || p.mentions?.length !== 1 || p.mentions[0] !== 'parent') return false
  const pane = p.authorPane?.split('/').pop()
  if (!pane || !p.title) return false
  const who = p.authorName && p.authorName !== pane && p.authorName !== p.authorPane ? pane + ' ' + p.authorName : pane
  const title = p.title.slice(p.title.lastIndexOf('/') + 1)
  if (!title.startsWith(who + ' ')) return false
  const detail = title.slice(who.length + 1)
  return (p.tags[1] === 'exit' && /^exited (with code -?\d+|on signal \S+|\(code unavailable\))$/.test(detail)) ||
    (p.tags[1] === 'limit' && detail === 'stopped at a usage limit') ||
    (p.tags[1] === 'question' && detail === 'is waiting on a question')
}

type PersistedFeed = {
  version: 1
  contacts?: ChildContact[]
  nextSeq: number
  posts: FeedPost[]
  prefs: FeedPrefs
}

export type FeedPeerInfo = {
  name: string
  host?: string
  state: string
  temporary?: boolean
}

export type ResumePostSessionRequest = {
  postId: string
  authorPane: string
  authorName: string
  authorKind: string
  authorProfile: string
  authorSession: string
  cwd: string
  machine: string
  promptText: string
}

export type ResumePostSessionResult =
  | {ok: true; pane: string; session?: string}
  | {ok: false; error: string}

export type FeedHost = {
  home: string
  data: string
  selfHost?: string
  agents: () => Agent[]
  remoteExec?: (machine: string, line: string) => Promise<string>
  sessionForPane?: (pane: string) => string
  isPaneLive?: (pane: string) => Promise<boolean>
  isMachineDown?: (machine: string) => boolean
  wakeMachine?: (machine: string, pane?: string) => Promise<boolean>
  resumePostSession?: (req: ResumePostSessionRequest) => Promise<ResumePostSessionResult>
  peers?: () => FeedPeerInfo[]
  syncPeer?: (peerName: string, payloadJson: string) => Promise<string>
  callDecision: (line: string, max: number, timeoutMs: number) => Promise<string>
  decisionOpts?: () => DecisionOpts
  prompt: (pane: string, text: string) => Promise<boolean>
  republish?: () => void
  enableDecisionModel?: boolean
  now?: () => number
}

export type CreatePostInput = {
  title: string
  body?: string
  kind?: string
  source?: 'explicit' | 'passive' | 'gate'
  childPane?: string
  parentPane?: string
  authorPane?: string
  authorName?: string
  authorKind?: string
  authorProfile?: string
  authorSession?: string
  cwd?: string
  machine?: string
  mentions?: string[]
  tags?: string[]
  media?: string[]
  options?: Array<string | {key?: string; label: string; detail?: string}>
  threadId?: string
  supersedes?: string
  codexFallbackAt?: number
  childWait?: string
  turnSig?: string
}

const VALID_KINDS = new Set<FeedKind>(['decision', 'review', 'blocker', 'discovery', 'update', 'question'])
const EXPLICIT_PASSIVE_SUPPRESS_MS = 120_000
const PASSIVE_DECIDE_COOLDOWN_MS = 45_000
const IDLE_NUDGE_COOLDOWN_MS = 45_000
const URGENT_NUDGE_COOLDOWN_MS = 15_000
const AGENT_GC_MS = 10 * 60_000
const MAX_DECISION_BATCH = 9
const MAX_AGENT_DECIDE_CANDIDATES = 8
const SYNC_SCORE_FRESH_MS = 15 * 60_000
const MAX_SEED_POSTS = 20
const MAX_PREF_EXAMPLES = 12
const MAX_SYNC_POSTS = 60
const PEER_SYNC_DEBOUNCE_MS = 350
const PEER_SYNC_INTERVAL_MS = 20_000
const DECISION_TIMEOUT_MS = 12_000
const RECENT_RESUME_BOOT_MS = 25_000
const AGENT_AUTO_RESUME_WINDOW_MS = 10 * 60_000

const BROADCAST_MENTIONS = new Set(['all', '*', 'everyone', 'team', 'agents', 'swarm'])

function hasDirectExplicitTargets(post: Pick<FeedPost, 'mentions'>): boolean {
  if (post.mentions.length === 0) return false
  return !post.mentions.some((m) => BROADCAST_MENTIONS.has(m))
}

function normalizeHost(raw: string | undefined): string {
  return (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.local$/, '')
}

function normalizeKind(raw: string | undefined): FeedKind {
  const k = (raw ?? '').trim().toLowerCase() as FeedKind
  return VALID_KINDS.has(k) ? k : 'update'
}

function hashSig(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function normalizeMentions(raw: readonly string[] | undefined, text: string): string[] {
  const out = new Set<string>()
  for (const m of raw ?? []) {
    const clean = m.trim().replace(/^@+/, '')
    if (clean) out.add(clean.toLowerCase())
  }
  const re = /(?:^|[\s(])@([a-zA-Z0-9._/-]{2,48})\b/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const tok = match[1]!.toLowerCase()
    if (tok !== 'types' && tok !== 'ts' && !tok.includes('.')) out.add(tok)
  }
  return [...out]
}

function normalizeOptions(raw: CreatePostInput['options']): FeedOption[] {
  if (!raw || raw.length === 0) return []
  const out: FeedOption[] = []
  for (let i = 0; i < raw.length && out.length < 9; i++) {
    const item = raw[i]!
    if (typeof item === 'string') {
      const lbl = item.trim()
      if (lbl) out.push({key: String(out.length + 1), label: lbl})
    } else if (item && typeof item.label === 'string' && item.label.trim()) {
      out.push({
        key: (item.key ?? '').trim() || String(out.length + 1),
        label: item.label.trim(),
        ...(item.detail?.trim() ? {detail: item.detail.trim()} : {}),
      })
    }
  }
  return out
}

const BLOCK_START_RE = /^(?:#{1,6}\s+|(?:[-*•●⏺])\s+|\d+[.)]\s+|>\s*|\||```|(?:[-*_]\s*){3,}$)/

function normalizeBulletLine(line: string): string {
  const m = /^([ \t]*)[•●⏺]\s+(.*)$/.exec(line)
  if (m) return `${m[1]}- ${m[2]}`
  return line
}

function looksLikeTuiHeading(
  trimmed: string,
  prevTrimmed: string,
  nextTrimmed: string,
): boolean {
  if (trimmed.length < 3 || trimmed.length > 68) return false
  if (!/^[A-Z0-9]/.test(trimmed)) return false
  if (BLOCK_START_RE.test(trimmed)) return false
  if (/[.,;!?:\]]$/.test(trimmed)) return false
  if (/https?:\/\/|file:\/\/|[={};<>]/.test(trimmed)) return false
  if (prevTrimmed && !/[.!?)\]`]$/.test(prevTrimmed)) return false
  if (!nextTrimmed) return false
  return /^(?:[-*•●⏺]\s+|\d+[.)]\s+|\||>\s*|```)/.test(nextTrimmed)
}

// Codex renders tool calls, the answer and the composer in one scrollback.
// Keep the answer's continuation lines, including indented lists and code.
export function codexScreenAnswer(screen: string): string {
  const rows = screen.replace(/\r\n?/g, '\n').split('\n')
  const composer = rows.findLastIndex(line => /^\s*›(?:\s|$)/.test(line))
  if (composer >= 0) rows.splice(composer)
  const worked = rows.findLastIndex(line => /^\s*(?:[─━]+\s*)?Worked for \d/.test(line))
  if (worked >= 0) rows.splice(worked)
  const tool = rows.findLastIndex(line => /^• (?:Ran |Explored\b|Called |Edited |Searched |Updated Plan\b)/.test(line))
  const start = rows.findIndex((line, i) => i > tool && /^• /.test(line))
  if (tool >= 0 && start < 0) return ''
  if (start >= 0) {
    rows.splice(0, start)
    rows[0] = '  ' + rows[0]!.slice(2)
  }
  return cleanTurnBody(rows.join('\n'))
}

function needsMarkdownRepair(p: FeedPost): boolean {
  if (p.authorKind === 'agy') return p.source === 'passive' && !p.agyMarkdown && /│.*│/.test(p.body)
  return p.source === 'passive' && p.authorKind === 'codex' && !p.codexMarkdown &&
    (p.codexFallbackAt !== undefined || /(?:^|\n)\s*› Ask Codex to do anything/m.test(p.body))
}

export function cleanTurnBody(screen: string): string {
  const rawLines = screen.replace(/\r\n?/g, '\n').split('\n')
  const filtered: string[] = []
  let inFence = false
  for (const raw of rawLines) {
    const t = raw.trim()
    if (!inFence && isTerminalNoiseLine(t)) {
      if (filtered.length > 0 && filtered[filtered.length - 1] !== '') filtered.push('')
      continue
    }
    if (!t) {
      if (filtered.length > 0 && filtered[filtered.length - 1] !== '') filtered.push('')
      continue
    }
    if (t.startsWith('```')) inFence = !inFence
    filtered.push(raw.trimEnd())
  }
  while (filtered.length > 0 && filtered[filtered.length - 1] === '') filtered.pop()
  const recent = filtered.slice(-48)
  while (recent.length > 0 && recent[0] === '') recent.shift()

  // Strip common outer TUI margin (e.g. 2 spaces on every line in Antigravity / Claude Code)
  let commonIndent = Infinity
  for (const line of recent) {
    if (!line.trim()) continue
    const indent = line.match(/^[ ]*/)?.[0].length ?? 0
    if (indent < commonIndent) commonIndent = indent
    if (commonIndent === 0) break
  }
  const dedented =
    Number.isFinite(commonIndent) && commonIndent > 0
      ? recent.map((l) => (l.trim() ? l.slice(commonIndent) : ''))
      : recent

  const out: string[] = []
  let fence = false
  for (let i = 0; i < dedented.length; i++) {
    const raw = dedented[i]!
    const trimmed = raw.trim()
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('')
      continue
    }
    if (trimmed.startsWith('```')) {
      fence = !fence
      out.push(raw)
      continue
    }
    if (fence) {
      out.push(raw)
      continue
    }

    const normalized = normalizeBulletLine(raw)
    const normTrimmed = normalized.trim()
    const prev = out.length > 0 ? out[out.length - 1]! : ''
    const prevTrimmed = prev.trim()

    // Find next non-blank line for standalone TUI section heading detection
    let nextTrimmed = ''
    for (let j = i + 1; j < dedented.length; j++) {
      const nt = dedented[j]!.trim()
      if (nt) {
        nextTrimmed = nt
        break
      }
    }

    if (looksLikeTuiHeading(normTrimmed, prevTrimmed, nextTrimmed)) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('')
      out.push(`### ${normTrimmed}`)
      continue
    }

    const isBlockStart = BLOCK_START_RE.test(normTrimmed)
    const prevIsAtomic =
      !prevTrimmed ||
      /^#{1,6}\s+/.test(prevTrimmed) ||
      /^\|/.test(prevTrimmed) ||
      /^>\s*/.test(prevTrimmed) ||
      /^```/.test(prevTrimmed) ||
      /^(?:[-*_]\s*){3,}$/.test(prevTrimmed)

    if (
      !isBlockStart &&
      !prevIsAtomic &&
      (!/[.!?]$/.test(prevTrimmed) || (prevTrimmed.length >= 70 && /^[a-z(\[`'"]/.test(normTrimmed)))
    ) {
      out[out.length - 1] = `${prev} ${normTrimmed}`
      continue
    }

    out.push(normalized)
  }

  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n').trim()
}

export function clipTurnBodyTail(text: string, maxChars = 1600): string {
  let body = text.trim()
  if (body.length > maxChars) {
    const start = body.length - maxChars
    const paraBreak = body.indexOf('\n\n', start)
    const lineBreak = body.indexOf('\n', start)
    if (paraBreak !== -1 && paraBreak - start <= 280) {
      body = body.slice(paraBreak + 2).trimStart()
    } else if (lineBreak !== -1 && lineBreak < body.length - 20) {
      body = body.slice(lineBreak + 1).trimStart()
    } else {
      const space = body.indexOf(' ', start)
      body = (space !== -1 ? body.slice(space + 1) : body.slice(start)).trimStart()
    }
  }
  const lines = body.split('\n')
  if (lines.length > 1) {
    const first = lines[0]!.trim()
    const hasRest = lines.slice(1).some((l) => l.trim().length > 0)
    if (hasRest && first && !BLOCK_START_RE.test(first) && (/^[a-z]/.test(first) || first.length < 18)) {
      let drop = 1
      while (drop < lines.length && lines[drop]!.trim() === '') drop++
      body = lines.slice(drop).join('\n').trim()
    }
  }
  return body
}

function projectNameForCwd(cwd: string, machine: string): string {
  const clean = cwd.replace(/\/+$/, '')
  if (!clean) return ''
  if (!machine && existsSync(clean)) {
    let cur = clean
    for (let i = 0; i < 8; i++) {
      if (existsSync(join(cur, '.git'))) return basename(cur)
      const parent = dirname(cur)
      if (!parent || parent === cur) break
      cur = parent
    }
  }
  return basename(clean)
}

function filterExtractedMedia(
  media: FeedMedia[],
  explicitRaw: readonly string[],
  cwd: string,
  machine: string,
  home: string,
): FeedMedia[] {
  const explicitResolved = new Set(
    explicitRaw.map((raw) => FP.resolveArtifactPath(raw, cwd, home)?.resolved ?? '').filter(Boolean),
  )
  const localCwdExists = !machine && Boolean(cwd) && existsSync(cwd)
  const scopedBasenames = new Set(
    media
      .filter((m) => m.displayPath.includes('/'))
      .map((m) => basename(m.path).toLowerCase()),
  )
  return media.filter((m) => {
    if (explicitResolved.has(m.path)) return true
    // Drop shorthand bare filename duplicates when a scoped path for the same file is already attached
    // (e.g. "set = board/pvA_all.mp4 + pvA_all.mp4").
    if (!m.displayPath.includes('/') && scopedBasenames.has(basename(m.path).toLowerCase())) {
      if (!localCwdExists || !existsSync(m.path)) return false
    }
    // For real local workspaces, drop nonexistent inline-guessed paths so carousels never show dead previews.
    if (localCwdExists && !m.machine && !existsSync(m.path)) return false
    return true
  })
}

function formatUserPrefsText(p: FeedPrefs): string {
  const parts: string[] = []
  if (p.rules.trim()) parts.push(`User rules: ${p.rules.trim()}`)
  if (p.likedExamples.length > 0) parts.push(`Previously engaged with: ${p.likedExamples.slice(-5).join('; ')}`)
  if (p.dismissedExamples.length > 0) parts.push(`Previously dismissed as noise: ${p.dismissedExamples.slice(-6).join('; ')}`)
  return parts.join('\n')
}

export class FeedRuntime {
  readonly sockPath: string
  readonly storePath: string
  readonly selfHost: string
  readonly nodeId: string
  private server: Server | null = null
  private nextSeq = 1
  private rev = 1
  private posts: FeedPost[] = []
  private prefs: FeedPrefs = {rules: '', likedExamples: [], dismissedExamples: []}
  private agentFeeds = new Map<string, AgentFeedRecord>()
  private prevAgentStatus = new Map<string, Agent['status']>()
  private repairAfter = new WeakMap<FeedPost, number>()
  private inFlightPassive = new Set<string>()
  private inFlightResolve = new Set<string>()
  private inFlightPeerSync = new Set<string>()
  private inFlightResumes = new Map<string, Promise<ResumePostSessionResult>>()
  private recentlyResumedPanes = new Map<string, {at: number; session: string; machine: string}>()
  private agentAutoResumesByPost = new Map<string, number[]>()
  private contacts = new Map<string, ChildContact>()
  private peerAliases = new Map<string, string>()
  private selfAliases = new Set<string>()
  private pendingPersist: ReturnType<typeof setTimeout> | null = null
  private pendingPeerSync: ReturnType<typeof setTimeout> | null = null
  private peerSyncTimer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly host: FeedHost) {
    this.sockPath = join(host.data, 'feed.sock')
    this.storePath = join(host.data, 'feed.json')
    this.selfHost = normalizeHost(host.selfHost || hostname())
    if (this.selfHost) this.selfAliases.add(this.selfHost)
    this.nodeId = createHash('sha256')
      .update(`${this.selfHost}|${host.home}|${host.data}`)
      .digest('hex')
      .slice(0, 6)
    this.load()
    if (host.syncPeer) {
      this.peerSyncTimer = setInterval(() => {
        void this.syncWithPeers().catch(() => {})
      }, PEER_SYNC_INTERVAL_MS)
      this.peerSyncTimer.unref?.()
    }
  }

  private now(): number {
    return this.host.now ? this.host.now() : Date.now()
  }

  private bumpRev(propagate = true) {
    this.rev++
    this.schedulePersist()
    this.host.republish?.()
    if (propagate) this.schedulePeerSync()
  }

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------

  private load() {
    if (!existsSync(this.storePath)) return
    try {
      const raw = JSON.parse(readFileSync(this.storePath, 'utf8')) as Partial<PersistedFeed>
      if (!raw || typeof raw !== 'object') return
      if (typeof raw.nextSeq === 'number' && Number.isFinite(raw.nextSeq) && raw.nextSeq >= 1) {
        this.nextSeq = Math.floor(raw.nextSeq)
      }
      if (Array.isArray(raw.contacts)) for (const child of raw.contacts) this.contacts.set(child.pane, child)
      if (Array.isArray(raw.posts)) {
        this.posts = raw.posts.filter(p => !obsoleteChildNotice(p)).slice(0, FP.MAX_FEED_POSTS)
        for (const p of this.posts) {
          if (typeof p.seq === 'number' && p.seq >= this.nextSeq) this.nextSeq = p.seq + 1
        }
      }
      if (raw.prefs && typeof raw.prefs === 'object') {
        this.prefs = {
          rules: typeof raw.prefs.rules === 'string' ? raw.prefs.rules : '',
          likedExamples: Array.isArray(raw.prefs.likedExamples) ? raw.prefs.likedExamples.slice(-MAX_PREF_EXAMPLES) : [],
          dismissedExamples: Array.isArray(raw.prefs.dismissedExamples) ? raw.prefs.dismissedExamples.slice(-MAX_PREF_EXAMPLES) : [],
        }
      }
    } catch {
      // Corrupt or unreadable file: start clean without crashing daemon.
    }
  }

  private schedulePersist() {
    if (this.pendingPersist) return
    this.pendingPersist = setTimeout(() => {
      this.pendingPersist = null
      this.persistNow()
    }, 150)
  }

  persistNow() {
    if (this.pendingPersist) {
      clearTimeout(this.pendingPersist)
      this.pendingPersist = null
    }
    try {
      mkdirSync(dirname(this.storePath), {recursive: true})
      const tmp = `${this.storePath}.tmp-${process.pid}`
      const payload: PersistedFeed = {
        version: 1,
        contacts: [...this.contacts.values()],
        nextSeq: this.nextSeq,
        posts: this.posts.slice(0, FP.MAX_FEED_POSTS),
        prefs: this.prefs,
      }
      writeFileSync(tmp, JSON.stringify(payload), {mode: 0o600})
      renameSync(tmp, this.storePath)
    } catch {
      // Ignore transient filesystem errors.
    }
  }

  // ---------------------------------------------------------------------------
  // Unix socket server (<data>/feed.sock, mode 0600) for local CLI & hooks
  // ---------------------------------------------------------------------------

  startSocket(): Promise<void> {
    if (this.server) return Promise.resolve()
    return new Promise((resolve) => {
      try {
        mkdirSync(dirname(this.sockPath), {recursive: true})
        try {
          unlinkSync(this.sockPath)
        } catch {}
        const srv = createServer({allowHalfOpen: true}, (sock: Socket) => {
          let buf = ''
          let handled = false
          sock.setEncoding('utf8')
          const handleLine = async (line: string) => {
            if (handled) return
            handled = true
            try {
              const req = JSON.parse(line) as Record<string, unknown>
              const resp = await this.handleSocketRequest(req)
              sock.end(JSON.stringify(resp) + '\n')
            } catch (err) {
              sock.end(JSON.stringify({ok: false, error: String((err as Error)?.message ?? err)}) + '\n')
            }
          }
          sock.on('data', (chunk: string) => {
            buf += chunk
            const nl = buf.indexOf('\n')
            if (nl >= 0) void handleLine(buf.slice(0, nl))
          })
          sock.on('end', () => {
            if (!handled && buf.trim()) void handleLine(buf.trim())
          })
          sock.on('error', () => {})
        })
        srv.on('error', (err) => {
          process.stderr.write('reflexd: feed.sock failed: ' + String((err as Error).message) + '\n')
          resolve()
        })
        srv.listen(this.sockPath, () => {
          try {
            chmodSync(this.sockPath, 0o600)
          } catch {}
          resolve()
        })
        this.server = srv
      } catch {
        resolve()
      }
    })
  }

  stop() {
    if (this.pendingPeerSync) {
      clearTimeout(this.pendingPeerSync)
      this.pendingPeerSync = null
    }
    if (this.peerSyncTimer) {
      clearInterval(this.peerSyncTimer)
      this.peerSyncTimer = null
    }
    this.persistNow()
    if (this.server) {
      try {
        this.server.close()
      } catch {}
      this.server = null
    }
    try {
      unlinkSync(this.sockPath)
    } catch {}
  }

  // Keep identity separate from posts. Missing panes may just be asleep.
  observeChildren(children: Child[]) {
    const live = new Map(this.host.agents().map(a => [a.pane, a]))
    for (const h of children) {
      const old = this.contacts.get(h.pane)
      const prev = old?.created === h.created && old.parent === h.parent ? old : undefined
      const a = h.finished ? undefined : live.get(h.pane)
      const child: ChildContact = {
        pane: h.pane, parent: h.parent, name: h.name, created: h.created,
        kind: a?.kind || h.harness || prev?.kind || '',
        profile: a?.profile || h.profile || prev?.profile || '',
        cwd: a?.cwd || prev?.cwd || h.cwd || '',
        session: a?.session || h.session || prev?.session || this.host.sessionForPane?.(h.pane) || '',
        finished: Boolean(h.finished), cancelled: Boolean(h.cancelled || prev?.cancelled),
        resumedPane: prev?.resumedPane,
      }
      if (prev && prev.finished === child.finished && prev.cancelled === child.cancelled &&
          prev.session === child.session && prev.profile === child.profile && prev.cwd === child.cwd &&
          prev.kind === child.kind && prev.name === child.name) continue
      this.contacts.set(h.pane, child)
      this.schedulePersist()
    }
  }

  private contactFor(pane: string) {
    return this.contacts.get(pane) || [...this.contacts.values()].find(c => c.resumedPane === pane)
  }

  cancelChild(pane: string) {
    const child = this.contactFor(pane)
    if (child) {
      child.cancelled = true
      this.schedulePersist()
    }
  }

  private parentOf(pane: string) {
    return this.host.agents().find(a => a.pane === pane)?.parent || this.contactFor(pane)?.parent
  }

  private async addressChild(c: ChildContact): Promise<ResumePostSessionResult> {
    if (c.cancelled) return {ok: false, error: 'Child was explicitly stopped'}
    if (!c.finished) return {ok: true, pane: c.pane}
    const target = {...c, machine: paneMachine(c.pane), isPostAuthor: false, isPrimary: true}
    if (c.resumedPane && this.isRecentlyResumed(c.resumedPane)) return {ok: true, pane: c.resumedPane}
    if (!c.session || !this.canResumeTarget(target)) return {ok: false, error: 'No resumable session for this child'}
    const live = this.findLiveAgentForTarget({...target, pane: ''})
    if (live) {
      if (c.resumedPane !== live.pane) {
        c.resumedPane = live.pane
        this.schedulePersist()
      }
      return {ok: true, pane: live.pane}
    }
    const budget = 'child:' + c.pane + '@' + c.created
    if (this.recentAgentAutoResumeCount(budget) >= FP.MAX_AGENT_AUTO_RESUMES_PER_POST) {
      return {ok: false, error: 'Child resume limit reached. Try again later.'}
    }
    if (target.machine && this.host.isMachineDown?.(target.machine)) return {ok: false, error: 'Child machine is offline'}
    // Resume without injecting the message. Normal direct delivery handles busy
    // sessions and coalesces simultaneous posts into a single idle notification.
    const {res, joinedExisting} = await this.runCoalescedResumeForTarget(undefined, target, '')
    if (res.ok && !joinedExisting) this.recordAgentAutoResume(budget)
    return res
  }

  async handleSocketRequest(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    const op = typeof req.op === 'string' ? req.op : ''
    const pane = typeof req.pane === 'string' ? req.pane.trim() : ''
    switch (op) {
      case 'post': {
        const mentions = Array.isArray(req.mentions) ? req.mentions.map(m => String(m).trim().replace(/^@+/, '')) : []
        if (mentions.some(m => m.trim().toLowerCase() === 'parent') && !this.parentOf(pane)) {
          return {ok: false, error: 'No parent terminal found for this agent'}
        }
        let childPane = ''
        if (pane && mentions.length === 1) {
          const id = mentions[0]!.trim().replace(/^@/, '')
          const named = [...this.contacts.values()].filter(c => c.parent === pane && c.name === id)
          const reserved = ['parent', 'user', 'human', 'me', 'owner'].includes(id) || BROADCAST_MENTIONS.has(id)
          if (!reserved && !this.contacts.has(id) && named.length > 1) {
            return {ok: false, error: 'Multiple children have that name. Use the exact pane.'}
          }
          const child = reserved ? undefined : this.contacts.get(id) ?? named[0]
          if (child && child.parent === pane) {
            const result = await this.addressChild(child)
            if (!result.ok) return result
            childPane = result.pane
          }
        }
        const post = await this.createPost({
          childPane,
          title: String(req.title ?? ''),
          body: typeof req.body === 'string' ? req.body : '',
          kind: typeof req.kind === 'string' ? req.kind : undefined,
          source: 'explicit',
          authorPane: pane,
          authorName: typeof req.authorName === 'string' ? req.authorName : undefined,
          authorKind: typeof req.authorKind === 'string' ? req.authorKind : undefined,
          authorProfile: typeof req.authorProfile === 'string' ? req.authorProfile : undefined,
          authorSession:
            typeof req.authorSession === 'string'
              ? req.authorSession
              : typeof req.session === 'string'
                ? req.session
                : undefined,
          cwd: typeof req.cwd === 'string' ? req.cwd : undefined,
          machine: typeof req.machine === 'string' ? req.machine : undefined,
          mentions,
          tags: Array.isArray(req.tags) ? req.tags.map(String) : undefined,
          media: Array.isArray(req.media) ? req.media.map(String) : undefined,
          options: Array.isArray(req.options) ? (req.options as CreatePostInput['options']) : undefined,
          threadId: typeof req.threadId === 'string' ? req.threadId : undefined,
          supersedes: typeof req.supersedes === 'string' ? req.supersedes : undefined,
        })
        return {ok: true, post}
      }
      case 'feed': {
        const scope = typeof req.scope === 'string' ? req.scope : ''
        const peek = Boolean(req.peek)
        const urgentOnly = Boolean(req.urgentOnly)
        const limit = typeof req.limit === 'number' && req.limit > 0 ? Math.min(50, Math.floor(req.limit)) : 12
        const project = typeof req.project === 'string' ? req.project.trim() : ''
        if (scope === 'children') {
          if (!pane) return {ok: false, error: '--children needs a parent terminal'}
          return {ok: true, ...this.allPostsSnapshot({limit, project, parentPane: pane, includeClosed: Boolean(req.includeClosed)})}
        }
        if (scope === 'all') {
          return {ok: true, ...this.allPostsSnapshot({limit, project, includeClosed: Boolean(req.includeClosed)})}
        }
        if (scope === 'user' || (!pane && scope !== 'agent')) {
          return {ok: true, ...this.userFeedSnapshot({limit, project, includeClosed: Boolean(req.includeClosed)})}
        }
        return {ok: true, ...this.popAgentFeed(pane, {peek, urgentOnly, limit})}
      }
      case 'show': {
        const id = typeof req.id === 'string' ? req.id.trim() : ''
        const post = this.findPost(id)
        if (!post) return {ok: false, error: `post ${id} not found`}
        return {ok: true, post}
      }
      case 'open': {
        const id = typeof req.id === 'string' ? req.id.trim() : ''
        const res = await this.openPostSession(id)
        return res.ok ? {ok: true, post: res.post, pane: res.pane, resumed: res.resumed} : {ok: false, error: res.error}
      }
      case 'reply': {
        const id = typeof req.id === 'string' ? req.id.trim() : ''
        const body = typeof req.body === 'string' ? req.body : ''
        const choiceKey = typeof req.choiceKey === 'string' ? req.choiceKey : undefined
        const author = typeof req.author === 'string' && req.author.trim() ? req.author.trim() : pane || 'user'
        const resolve = req.resolve === undefined ? author === 'user' : Boolean(req.resolve)
        const mediaPath = typeof req.mediaPath === 'string' && req.mediaPath.trim() ? req.mediaPath.trim() : undefined
        const mediaDisplayPath =
          typeof req.mediaDisplayPath === 'string' && req.mediaDisplayPath.trim() ? req.mediaDisplayPath.trim() : undefined
        const mediaIndex = typeof req.mediaIndex === 'number' && Number.isFinite(req.mediaIndex) ? Math.floor(req.mediaIndex) : undefined
        const mediaCount = typeof req.mediaCount === 'number' && Number.isFinite(req.mediaCount) ? Math.floor(req.mediaCount) : undefined
        const images = Array.isArray(req.images)
          ? req.images.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 8)
          : undefined
        const authorKind = typeof req.authorKind === 'string' && req.authorKind.trim() ? req.authorKind.trim() : undefined
        const authorProfile =
          typeof req.authorProfile === 'string' && req.authorProfile.trim() ? req.authorProfile.trim() : undefined
        const authorSession =
          typeof req.authorSession === 'string' && req.authorSession.trim() ? req.authorSession.trim() : undefined
        const authorCwd = typeof req.cwd === 'string' && req.cwd.trim() ? req.cwd.trim() : undefined
        const res = await this.replyToPost(id, {
          author,
          authorKind,
          authorProfile,
          authorSession,
          authorCwd,
          body,
          choiceKey,
          images,
          resolve,
          mediaPath,
          mediaDisplayPath,
          mediaIndex,
          mediaCount,
          mediaTimeMs: typeof req.mediaTimeMs === 'number' ? req.mediaTimeMs : undefined,
          via: author === 'user' ? 'cli' : 'agent',
        })
        return res.ok
          ? {
              ok: true,
              post: res.post,
              delivered: res.delivered,
              resumed: res.resumed,
              ...(res.queued ? {queued: true} : {}),
              ...(res.pane ? {pane: res.pane} : {}),
            }
          : {ok: false, error: res.error}
      }
      case 'resolve': {
        const id = typeof req.id === 'string' ? req.id.trim() : ''
        const by = typeof req.by === 'string' && req.by.trim() ? req.by.trim() : pane || 'user'
        const note = typeof req.note === 'string' ? req.note.trim() : ''
        const post = this.resolvePost(id, by, note)
        return post ? {ok: true, post} : {ok: false, error: `post ${id} not found`}
      }
      case 'dismiss': {
        const id = typeof req.id === 'string' ? req.id.trim() : ''
        const post = this.dismissPost(id, Boolean(req.lessLikeThis))
        return post ? {ok: true, post} : {ok: false, error: `post ${id} not found`}
      }
      case 'snooze': {
        const id = typeof req.id === 'string' ? req.id.trim() : ''
        const minutes = typeof req.minutes === 'number' && req.minutes > 0 ? req.minutes : 60
        const post = this.snoozePost(id, minutes)
        return post ? {ok: true, post} : {ok: false, error: `post ${id} not found`}
      }
      case 'profile': {
        if (!pane) return {ok: false, error: 'pane required'}
        const brief = typeof req.brief === 'string' ? req.brief.trim() : ''
        const rec = this.ensureAgentFeed(pane)
        rec.brief = brief.slice(0, 600)
        return {ok: true, pane, brief: rec.brief}
      }
      case 'hint': {
        if (!pane) return {ok: true, hint: ''}
        return {ok: true, ...this.consumeHookHint(pane)}
      }
      case 'prefs': {
        if (typeof req.rules === 'string') {
          this.prefs.rules = req.rules.trim().slice(0, 1200)
          this.bumpRev()
        }
        return {ok: true, prefs: this.prefs}
      }
      case 'sync': {
        return this.handlePeerSyncRequest(req)
      }
      default:
        return {ok: false, error: `unknown feed op: ${op}`}
    }
  }

  // ---------------------------------------------------------------------------
  // State summaries & UI snapshots
  // ---------------------------------------------------------------------------

  alertIds(): string[] {
    const now = this.now()
    return this.posts.flatMap(p => {
      if (p.status !== 'open' || p.userUrgency === 'ignore' || (p.snoozedUntil ?? 0) > now || isRead(p)) return []
      const replies = p.replies.filter(r => r.author !== 'user' && !p.userSeenReplies?.includes(r.id))
      return [p.id, ...replies.map(r => p.id + '/' + r.id)]
    })
  }

  summary(): {rev: number; open: number; urgent: number} {
    const now = this.now()
    let open = 0
    let urgent = 0
    for (const p of this.posts) {
      if (p.status !== 'open') continue
      if (p.snoozedUntil && p.snoozedUntil > now) continue
      if (p.userUrgency === 'ignore' || isRead(p)) continue
      open++
      if (p.userUrgency === 'urgent') urgent++
    }
    return {rev: this.rev, open, urgent}
  }

  timeline(limit = 80, project = '') {
    const now = this.now()
    const posts = this.posts.flatMap(p => {
      if (project && p.project.toLowerCase() !== project.toLowerCase()) return []
      if (p.status === 'open' && p.userUrgency === 'ignore') return []
      const read = isRead(p)
      const tier = classifyPost({
        open: p.status === 'open', read, snoozed: (p.snoozedUntil ?? 0) > now,
        actionable: p.options.length > 0 || ['decision', 'question', 'blocker'].includes(p.kind),
      })
      return [{...p, read, ...tier}]
    }).sort(comparePosts)
    return {
      ...this.summary(), projects: [...new Set(this.posts.map(p => p.project).filter(Boolean))].sort(),
      prefs: this.prefs, posts: posts.slice(0, limit), overflow: posts.slice(limit).map(p => p.id),
    }
  }

  // Compatibility for older installations and API consumers.
  userFeedSnapshot(opts: {limit?: number; project?: string; includeClosed?: boolean; includeAll?: boolean; continuous?: boolean} = {}) {
    const now = this.now()
    const limit = opts.limit ?? 80
    const proj = (opts.project ?? '').toLowerCase()
    const matchProj = (p: FeedPost) => !proj || p.project.toLowerCase() === proj

    const openForYou = this.posts
      .filter((p) => p.status === 'open' && !isRead(p) && p.userUrgency !== 'ignore' && (!p.snoozedUntil || p.snoozedUntil <= now) && matchProj(p))
      .sort((a, b) => {
        if (opts.continuous) return b.updatedAt - a.updatedAt
        const uDiff = (b.userUrgency === 'urgent' ? 1 : 0) - (a.userUrgency === 'urgent' ? 1 : 0)
        if (uDiff !== 0) return uDiff
        if (Math.abs(b.userScore - a.userScore) >= 1500) return b.userScore - a.userScore
        return b.updatedAt - a.updatedAt
      })

    // The feed UI skips the separate chronological list. Keep it for existing API clients.
    const all = opts.includeAll === false ? [] : opts.includeClosed
      ? this.posts.filter(matchProj)
      : this.posts.filter((p) => p.status === 'open' && matchProj(p)).sort((a, b) => b.updatedAt - a.updatedAt)

    const resolved = opts.continuous ? [] : this.posts
      .filter((p) => p.status !== 'open' && matchProj(p))
      .sort((a, b) => (b.resolvedAt ?? b.updatedAt) - (a.resolvedAt ?? a.updatedAt))

    // Keep snoozed posts accessible below unseen posts. Reading
    // an old post must not promote it above newer history on the next open.
    const history = this.posts.filter(p => matchProj(p) && (p.status !== 'open' || isRead(p) ||
      (opts.continuous && p.userUrgency !== 'ignore' && (p.snoozedUntil ?? 0) > now)))
      .sort((a, b) => opts.continuous ? b.updatedAt - a.updatedAt :
        (b.resolvedAt ?? b.userSeenAt ?? b.updatedAt) - (a.resolvedAt ?? a.userSeenAt ?? a.updatedAt))

    const projects = [...new Set(this.posts.map((p) => p.project).filter(Boolean))].sort()

    return {
      ...this.summary(),
      projects,
      prefs: this.prefs,
      forYou: openForYou.slice(0, limit),
      all: all.slice(0, limit),
      resolved: resolved.slice(0, Math.min(40, limit)),
      history: history.slice(0, limit),
      // Clients can retain loaded cards outside the window without holding
      // onto deleted posts or downloading hundreds of duplicate threads.
      ...(opts.continuous && (openForYou.length > limit || history.length > limit) ? {
        overflow: {forYou: openForYou.slice(limit).map(p => p.id), history: history.slice(limit).map(p => p.id)},
      } : {}),
    }
  }

  allPostsSnapshot(opts: {parentPane?: string; limit?: number; project?: string; includeClosed?: boolean} = {}) {
    const limit = opts.limit ?? 50
    const proj = (opts.project ?? '').toLowerCase()
    const list = this.posts
      .filter(p => !opts.parentPane || p.parentPane === opts.parentPane)
      .filter((p) => (opts.includeClosed || p.status === 'open') && (!proj || p.project.toLowerCase() === proj))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
    return {rev: this.rev, posts: list}
  }

  findPost(id: string): FeedPost | undefined {
    return this.posts.find((p) => p.id === id)
  }

  // ---------------------------------------------------------------------------
  // Creating, superseding, replying, resolving, dismissing, snoozing
  // ---------------------------------------------------------------------------

  // Only daemon-generated, temporary child waits carry this key. Deferred
  // actions and agent-authored blockers still need an explicit resolution.
  clearChildWait(key: string) {
    for (const p of this.posts) {
      if (p.status === 'open' && p.childWait === key && p.originHost === this.selfHost) {
        this.resolvePost(p.id, 'terminal')
      }
    }
  }

  async createPost(input: CreatePostInput): Promise<FeedPost> {
    const now = this.now()
    const agents = this.host.agents()
    if (input.childWait) {
      const pending = this.posts.find(p => p.status === 'open' && p.childWait === input.childWait && p.originHost === this.selfHost)
      if (pending) return pending
    }
    const authorAgent = input.authorPane ? agents.find((a) => a.pane === input.authorPane) : undefined
    const authorPane = input.authorPane ?? ''
    const cwd = input.cwd || authorAgent?.cwd || ''
    const machine = input.machine !== undefined ? input.machine : authorPane ? paneMachine(authorPane) : ''
    const project = projectNameForCwd(cwd, machine)
    const authorName = input.authorName || authorAgent?.name || (authorPane ? authorPane : 'user')
    const authorKind = input.authorKind || authorAgent?.kind || (authorPane ? 'agent' : 'user')
    const authorProfile = input.authorProfile || authorAgent?.profile || undefined
    const authorSession =
      (input.authorSession || authorAgent?.session || (authorPane ? this.host.sessionForPane?.(authorPane) : '') || '').trim() || undefined
    const kind = normalizeKind(input.kind)
    const rawTitle = trim(input.title)
    const body = (input.body ?? '').trim()
    const title = rawTitle || summarizeTurnTitle(body, project, kind, [])
    const combinedText = `${title}\n${body}`
    // Quoted handles in directed or passively extracted text are not recipients.
    const mentions = normalizeMentions(input.mentions, input.mentions?.length || input.source === 'passive' ? '' : combinedText)
    const parentPane = input.parentPane || (input.mentions?.some(m => m.trim().toLowerCase() === 'parent') ? this.parentOf(authorPane) : '')
    const tags = [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))]
    const rawMedia = FP.extractMediaPaths(combinedText, cwd, machine, input.media ?? [], this.host.home)
    const media = filterExtractedMedia(rawMedia, input.media ?? [], cwd, machine, this.host.home)
    const options = normalizeOptions(input.options)
    const source = input.source ?? 'explicit'

    const seq = this.nextSeq++
    const id = `f_${this.nodeId}_${String(seq).padStart(4, '0')}`

    // Non-duplicative rule (Req #2): when an agent posts explicitly, supersede
    // any recent overlapping passive post from the same pane automatically!
    if (source === 'explicit' && authorPane) {
      const rec = this.ensureAgentFeed(authorPane)
      rec.lastExplicitPostAt = now
      const mediaPaths = media.map((m) => m.path)
      for (const existing of this.posts) {
        if (existing.status !== 'open' || existing.source !== 'passive') continue
        if (existing.authorPane !== authorPane) continue
        if (now - existing.at > 15 * 60_000) continue
        if (FP.isContentDuplicate(`${existing.title}\n${existing.body}`, combinedText, existing.media.map((m) => m.path), mediaPaths)) {
          existing.status = 'superseded'
          existing.supersededBy = id
          existing.updatedAt = now
        }
      }
    }

    // Explicit --supersedes closes the earlier post cleanly.
    if (input.supersedes) {
      const old = this.findPost(input.supersedes)
      if (old && old.status === 'open') {
        old.status = 'superseded'
        old.supersededBy = id
        old.updatedAt = now
      }
    }

    const post: FeedPost = {
      id,
      seq,
      at: now,
      updatedAt: now,
      source,
      kind,
      status: 'open',
      authorPane,
      ...(parentPane ? {parentPane} : {}),
      ...(input.childPane ? {childPane: input.childPane} : {}),
      authorName,
      authorKind,
      ...(authorProfile ? {authorProfile} : {}),
      ...(authorSession ? {authorSession} : {}),
      cwd,
      project,
      machine,
      originHost: this.selfHost,
      title,
      body,
      media,
      options,
      mentions,
      tags,
      ...(input.threadId ? {threadId: input.threadId} : {}),
      ...(input.supersedes ? {supersedes: input.supersedes} : {}),
      replies: [],
      userScore: 0,
      userUrgency: 'ignore',
      userReason: '',
      ...(input.codexFallbackAt !== undefined ? {codexFallbackAt: input.codexFallbackAt} : {}),
      ...(input.childWait ? {childWait: input.childWait} : {}),
      ...(input.turnSig ? {turnSig: input.turnSig} : {}),
    }

    // Immediate deterministic pass so UI & explicit @mentions update with 0ms lag.
    this.applyDeterministicAndHeuristicRouting(post, agents)

    this.posts.unshift(post)
    if (this.posts.length > FP.MAX_FEED_POSTS) {
      this.posts.length = FP.MAX_FEED_POSTS
    }
    this.bumpRev()

    // Asynchronous System 1 decision-model scoring — skipped completely when the
    // author explicitly addressed direct targets (e.g. --to user or --to @pane),
    // since direct targets are already deterministically urgent (0 API calls).
    if (this.host.enableDecisionModel !== false && !hasDirectExplicitTargets(post)) {
      void this.scorePostWithDecisionModel(post).catch(() => {})
    }

    return post
  }

  // ---------------------------------------------------------------------------
  // Author & participant lookup, pane rebinding, open-or-resume, and direct reply delivery
  // ---------------------------------------------------------------------------

  private postAuthorTarget(post: FeedPost, isPrimary = true): ReplyRecipientTarget {
    return {
      isPostAuthor: true,
      isPrimary,
      pane: post.authorPane,
      name: post.authorName,
      kind: post.authorKind,
      profile: post.authorProfile ?? '',
      session: post.authorSession || this.contactFor(post.authorPane)?.session || '',
      cwd: post.cwd,
      machine: post.machine || (post.authorPane ? paneMachine(post.authorPane) : ''),
    }
  }

  private findLiveAgentForTarget(
    target: Pick<ReplyRecipientTarget, 'pane' | 'session' | 'machine'>,
    agents: readonly Agent[] = this.host.agents(),
  ): Agent | undefined {
    if (target.pane) {
      const byPane = agents.find((a) => a.pane === target.pane)
      if (byPane) return byPane
    }
    const sid = target.session.trim()
    if (!sid) return undefined
    const targetMachine = target.machine || (target.pane ? paneMachine(target.pane) : '')
    return agents.find((a) => {
      if (paneMachine(a.pane) !== targetMachine) return false
      const liveSid = a.session || this.host.sessionForPane?.(a.pane) || ''
      return Boolean(liveSid && sameSession(liveSid, sid))
    })
  }

  private findLiveAgentForPost(post: FeedPost, agents: readonly Agent[] = this.host.agents()): Agent | undefined {
    return this.findLiveAgentForTarget(this.postAuthorTarget(post), agents)
  }

  private isRecentlyResumed(pane: string): boolean {
    if (!pane) return false
    const entry = this.recentlyResumedPanes.get(pane)
    if (!entry) return false
    if (this.now() - entry.at > RECENT_RESUME_BOOT_MS) {
      this.recentlyResumedPanes.delete(pane)
      return false
    }
    return true
  }

  private canResumeTarget(target: Pick<ReplyRecipientTarget, 'cwd' | 'kind' | 'session'>): boolean {
    if (!this.host.resumePostSession) return false
    if (!target.cwd || !FP.isResumableFeedHarness(target.kind)) return false
    if (target.kind.trim().toLowerCase() === 'amp' && !target.session.trim()) return false
    return true
  }

  private canResumeReply(target: ReplyRecipientTarget, user: boolean) {
    const child = this.contactFor(target.pane)
    if (!user && child && (child.cancelled || !target.session)) return false
    return this.canResumeTarget(target)
  }

  private canResumePost(post: FeedPost): boolean {
    return this.canResumeTarget(this.postAuthorTarget(post))
  }

  private resumeKeyForTarget(post: FeedPost | undefined, target: Pick<ReplyRecipientTarget, 'pane' | 'session' | 'machine' | 'name' | 'isPostAuthor'>): string {
    const m = target.machine || (target.pane ? paneMachine(target.pane) : '')
    const sid = target.session.trim()
    if (sid) return `${m}|s:${sid}`
    if (target.pane) return `${m}|p:${target.pane}`
    return target.isPostAuthor ? `${m}|id:${post?.id}` : `${m}|id:${post?.id}:${target.name}`
  }

  private resumeKeyForPost(post: FeedPost): string {
    return this.resumeKeyForTarget(post, this.postAuthorTarget(post))
  }

  private ownsTarget(target: Pick<ReplyRecipientTarget, 'pane' | 'machine'>): boolean {
    if (target.pane) return this.ownsPane(target.pane)
    if (!target.machine) return true
    return existsSync(join(this.host.data, 'boat', 'machines', target.machine))
  }

  private recentAgentAutoResumeCount(postId: string): number {
    const cutoff = this.now() - AGENT_AUTO_RESUME_WINDOW_MS
    const list = this.agentAutoResumesByPost.get(postId)
    if (!list || list.length === 0) return 0
    const fresh = list.filter((t) => t > cutoff)
    if (fresh.length === 0) {
      this.agentAutoResumesByPost.delete(postId)
    } else if (fresh.length !== list.length) {
      this.agentAutoResumesByPost.set(postId, fresh)
    }
    return fresh.length
  }

  private recordAgentAutoResume(postId: string) {
    const now = this.now()
    const cutoff = now - AGENT_AUTO_RESUME_WINDOW_MS
    const list = (this.agentAutoResumesByPost.get(postId) ?? []).filter((t) => t > cutoff)
    list.push(now)
    this.agentAutoResumesByPost.set(postId, list)
    if (this.agentAutoResumesByPost.size > 200) {
      for (const [k, ts] of this.agentAutoResumesByPost) {
        if (!ts.some((t) => t > cutoff)) this.agentAutoResumesByPost.delete(k)
      }
    }
  }

  private isReplyDeliveredTo(reply: FeedReply, recipientPane: string, isPrimary: boolean): boolean {
    if (recipientPane && Array.isArray(reply.deliveredTo) && reply.deliveredTo.includes(recipientPane)) return true
    if (isPrimary && reply.delivered) return true
    return false
  }

  private markReplyDelivered(reply: FeedReply, recipientPane: string, isPrimary: boolean): boolean {
    let changed = false
    if (recipientPane) {
      if (!Array.isArray(reply.deliveredTo)) reply.deliveredTo = []
      if (!reply.deliveredTo.includes(recipientPane)) {
        reply.deliveredTo.push(recipientPane)
        changed = true
      }
    }
    if (isPrimary && !reply.delivered) {
      reply.delivered = true
      changed = true
    }
    return changed
  }

  private isSameRecipient(reply: FeedReply, target: Pick<ReplyRecipientTarget, 'pane' | 'session' | 'machine'>): boolean {
    if (reply.author === 'user') return false
    if (target.pane && reply.author === target.pane) return true
    const replySid = (reply.authorSession ?? '').trim()
    const targetSid = target.session.trim()
    if (replySid && targetSid && sameSession(replySid, targetSid)) {
      const replyMachine = reply.authorMachine !== undefined ? reply.authorMachine : paneMachine(reply.author)
      const targetMachine = target.machine || (target.pane ? paneMachine(target.pane) : '')
      if (replyMachine === targetMachine) return true
    }
    return false
  }

  private matchesMentionTokens(mentions: readonly string[], pane: string, name: string): boolean {
    if (mentions.length === 0) return false
    const lowId = pane.toLowerCase()
    const hasMachinePrefix = lowId.includes('/')
    const bareId = hasMachinePrefix ? lowId.slice(lowId.indexOf('/') + 1) : lowId
    const lowName = name.toLowerCase()
    for (const m of mentions) {
      if (lowId && m === lowId) return true
      if (lowName && m === lowName) return true
      if (m.includes('/')) {
        if (lowId && !hasMachinePrefix) {
          const slash = m.indexOf('/')
          const pref = normalizeHost(m.slice(0, slash))
          const bareMention = m.slice(slash + 1)
          if (bareMention === bareId && this.selfAliases.has(pref)) return true
        }
      } else if (bareId && m === bareId) {
        return true
      }
    }
    return false
  }

  private rebindParticipantReplies(oldPane: string, newPane: string, session: string, targetMachine: string): boolean {
    let touched = false
    const resolvedSession = session.trim()
    for (const p of this.posts) {
      for (const r of p.replies) {
        if (r.author === 'user') continue
        const rMachine = r.authorMachine !== undefined ? r.authorMachine : paneMachine(r.author)
        const samePane = Boolean(oldPane && r.author === oldPane)
        const sameSid = Boolean(resolvedSession && r.authorSession && sameSession(r.authorSession, resolvedSession) && rMachine === targetMachine)
        if (samePane || sameSid) {
          if (r.author !== newPane) {
            r.author = newPane
            touched = true
          }
          if (resolvedSession && !r.authorSession) {
            r.authorSession = resolvedSession
            touched = true
          }
        }
      }
    }
    return touched
  }

  private rebindAuthorPane(post: FeedPost, oldPane: string, newPane: string, session?: string, propagate = true) {
    if (!newPane) return
    const now = this.now()
    const targetMachine = post.machine || (oldPane ? paneMachine(oldPane) : paneMachine(newPane))
    const resolvedSession = (session || post.authorSession || '').trim()
    let touched = false
    for (const p of this.posts) {
      const samePane = Boolean(oldPane && p.authorPane === oldPane)
      const sameSid = Boolean(resolvedSession && p.authorSession && sameSession(p.authorSession, resolvedSession) && p.machine === targetMachine)
      if (p.id === post.id || samePane || sameSid) {
        if (p.authorPane !== newPane) {
          p.authorPane = newPane
          p.resumedAt = Math.max(now, (p.resumedAt ?? 0) + 1)
          p.updatedAt = Math.max(p.updatedAt, now)
          touched = true
        }
        if (resolvedSession && !p.authorSession) {
          p.authorSession = resolvedSession
          touched = true
        }
      }
    }
    if (this.rebindParticipantReplies(oldPane, newPane, resolvedSession, targetMachine)) {
      touched = true
    }
    if (oldPane && oldPane !== newPane) {
      const oldRec = this.agentFeeds.get(oldPane)
      if (oldRec) {
        oldRec.queue.delete(post.id)
        for (const [rid, pr] of oldRec.pendingReplies) {
          if (pr.postId === post.id) oldRec.pendingReplies.delete(rid)
        }
        if (oldRec.queue.size === 0 && oldRec.pendingReplies.size === 0) this.agentFeeds.delete(oldPane)
      }
    }
    if (touched) this.bumpRev(propagate)
  }

  private formatReplyPrompt(post: FeedPost, reply: FeedReply, choicePrefix = ''): string {
    const fromAttr =
      reply.author !== 'user'
        ? ` from="${reply.authorLabel.replace(/"/g, "'")}" pane="${reply.author.replace(/"/g, "'")}"`
        : ''
    const slideAttr = reply.mediaIndex
      ? ` slide="${reply.mediaIndex}${reply.mediaCount ? `/${reply.mediaCount}` : ''}"`
      : ''
    const mediaAttr = reply.mediaDisplayPath ? ` media="${reply.mediaDisplayPath.replace(/"/g, "'")}"` : ''
    const timeAttr = reply.mediaTimeMs == null ? '' : ` time_ms="${reply.mediaTimeMs}"`
    const pathAttr = reply.mediaPath ? ` path="${reply.mediaPath.replace(/"/g, "'")}"` : ''
    const imgs = Array.isArray(reply.images) ? reply.images : []
    const imgSuffix =
      imgs.length > 0
        ? (reply.body || choicePrefix ? ' ' : '') + imgs.map((p) => `[image: ${p}]`).join(' ')
        : ''
    return `<reflex-feed reply to="${post.id}" title="${post.title.replace(/"/g, "'")}"${fromAttr}${slideAttr}${mediaAttr}${pathAttr}${timeAttr}>${choicePrefix}${reply.body}${imgSuffix}</reflex-feed>`
  }

  private async runCoalescedResumeForTarget(
    post: FeedPost | undefined,
    target: ReplyRecipientTarget,
    promptText: string,
  ): Promise<{res: ResumePostSessionResult; joinedExisting: boolean}> {
    const key = this.resumeKeyForTarget(post, target)
    const existing = this.inFlightResumes.get(key)
    if (existing) {
      const res = await existing
      return {res, joinedExisting: true}
    }
    const resumeFn = this.host.resumePostSession
    if (!resumeFn) {
      return {res: {ok: false, error: 'session resume is not available'}, joinedExisting: false}
    }
    const oldPane = target.pane
    const targetMachine = target.machine || (oldPane ? paneMachine(oldPane) : '')
    let p!: Promise<ResumePostSessionResult>
    p = (async (): Promise<ResumePostSessionResult> => {
      try {
        const res = await resumeFn({
          postId: post?.id ?? '',
          authorPane: oldPane,
          authorName: target.name,
          authorKind: target.kind,
          authorProfile: target.profile,
          authorSession: target.session,
          cwd: target.cwd,
          machine: targetMachine,
          promptText,
        })
        if (res.ok && res.pane) {
          const resolvedSession = (res.session || target.session || '').trim()
          this.recentlyResumedPanes.set(res.pane, {
            at: this.now(),
            session: resolvedSession,
            machine: targetMachine,
          })
          const child = this.contactFor(oldPane)
          if (child) {
            child.resumedPane = res.pane
            this.schedulePersist()
          }
          if (!post) return res
          if (target.isPostAuthor) {
            this.rebindAuthorPane(post, oldPane, res.pane, resolvedSession)
          } else {
            const changed = this.rebindParticipantReplies(oldPane, res.pane, resolvedSession, targetMachine)
            if (oldPane && oldPane !== res.pane) {
              const oldRec = this.agentFeeds.get(oldPane)
              if (oldRec) {
                oldRec.queue.delete(post.id)
                for (const [rid, pr] of oldRec.pendingReplies) {
                  if (pr.postId === post.id) oldRec.pendingReplies.delete(rid)
                }
                if (oldRec.queue.size === 0 && oldRec.pendingReplies.size === 0) this.agentFeeds.delete(oldPane)
              }
            }
            if (changed) this.bumpRev()
          }
        }
        return res
      } catch (err) {
        return {ok: false, error: String((err as Error)?.message ?? err)}
      } finally {
        if (this.inFlightResumes.get(key) === p) this.inFlightResumes.delete(key)
      }
    })()
    this.inFlightResumes.set(key, p)
    const res = await p
    return {res, joinedExisting: false}
  }

  private runCoalescedResume(
    post: FeedPost,
    promptText: string,
  ): Promise<{res: ResumePostSessionResult; joinedExisting: boolean}> {
    return this.runCoalescedResumeForTarget(post, this.postAuthorTarget(post), promptText)
  }

  private resolveReplyRecipients(
    post: FeedPost,
    reply: FeedReply,
    agents: readonly Agent[] = this.host.agents(),
  ): ReplyRecipientTarget[] {
    const out: ReplyRecipientTarget[] = []
    const seenKeys = new Set<string>()
    const addTarget = (t: ReplyRecipientTarget) => {
      const key = t.pane || (t.session ? `s:${t.machine}:${t.session}` : `n:${t.machine}:${t.name}`)
      if (!key || seenKeys.has(key)) return
      if (this.isSameRecipient(reply, t)) return
      seenKeys.add(key)
      out.push(t)
    }

    const postAuthor = this.postAuthorTarget(post, true)
    const senderIsPostAuthor = reply.author !== 'user' && this.isSameRecipient(reply, postAuthor)
    const hasAgentPostAuthor = Boolean(post.authorPane || this.canResumePost(post))

    // 1. Post author is primary recipient whenever someone else replies on their post.
    if (hasAgentPostAuthor && !senderIsPostAuthor) {
      addTarget(postAuthor)
    }

    // 2. Collect prior agent participants from the thread (most recent last).
    const participantMap = new Map<string, ReplyRecipientTarget>()
    for (const prev of post.replies) {
      if (prev.id === reply.id || prev.author === 'user') continue
      const live = agents.find((a) => a.pane === prev.author)
      const labelName = prev.authorLabel.includes('·') ? prev.authorLabel.split('·').slice(1).join('·').trim() : prev.authorLabel
      const t: ReplyRecipientTarget = {
        isPostAuthor: false,
        isPrimary: false,
        pane: prev.author,
        name: live?.name || labelName || prev.author,
        kind: prev.authorKind || live?.kind || 'agent',
        profile: prev.authorProfile || live?.profile || '',
        session: prev.authorSession || live?.session || this.host.sessionForPane?.(prev.author) || '',
        cwd: prev.authorCwd || live?.cwd || '',
        machine: prev.authorMachine !== undefined ? prev.authorMachine : paneMachine(prev.author),
      }
      if (this.isSameRecipient(reply, t)) continue
      if (hasAgentPostAuthor && post.authorPane && t.pane === post.authorPane) continue
      // Re-insert so iteration order reflects most-recently-active participant last.
      participantMap.delete(t.pane)
      participantMap.set(t.pane, t)
    }
    const participants = [...participantMap.values()]
    const replyMentions = normalizeMentions([], reply.body)

    // 3. Explicitly @mentioned participants or live agents always receive direct delivery.
    let matchedExplicitMention = false
    if (replyMentions.length > 0) {
      for (const p of participants) {
        if (this.matchesMentionTokens(replyMentions, p.pane, p.name)) {
          addTarget({...p, isPrimary: out.length === 0})
          matchedExplicitMention = true
        }
      }
      for (const a of agents) {
        if (a.pane === reply.author) continue
        if (this.matchesMentionTokens(replyMentions, a.pane, a.name)) {
          addTarget({
            isPostAuthor: Boolean(post.authorPane && a.pane === post.authorPane),
            isPrimary: out.length === 0,
            pane: a.pane,
            name: a.name || a.pane,
            kind: a.kind,
            profile: a.profile || '',
            session: a.session || this.host.sessionForPane?.(a.pane) || '',
            cwd: a.cwd,
            machine: paneMachine(a.pane),
          })
          matchedExplicitMention = true
        }
      }
    }

    // 4. Two-way thread continuation when post author replies on own post (or user replies on a user-authored post):
    //    notify live participants and include the most recent other agent participant (so it auto-resumes if closed).
    if ((senderIsPostAuthor || (!hasAgentPostAuthor && reply.author === 'user')) && !matchedExplicitMention && participants.length > 0) {
      const latestParticipant = participants[participants.length - 1]!
      addTarget({...latestParticipant, isPrimary: out.length === 0})
      for (const p of participants) {
        if (p.pane === latestParticipant.pane) continue
        const isLive = Boolean(this.findLiveAgentForTarget(p, agents) || this.isRecentlyResumed(p.pane))
        if (isLive) addTarget({...p, isPrimary: false})
      }
    }

    return out
  }

  private queueDirectReply(
    pane: string,
    post: FeedPost,
    reply: FeedReply,
    msg: string,
    queueReason: string,
    isPrimary: boolean,
  ) {
    if (!pane) return
    const rec = this.ensureAgentFeed(pane)
    rec.seen.delete(post.id)
    rec.nudged.delete(post.id)
    rec.pendingReplies.set(reply.id, {
      postId: post.id,
      replyId: reply.id,
      msg,
      enqueuedAt: this.now(),
      isPrimary,
    })
    this.enqueueForAgent(pane, post, isPrimary ? 20000 : 19500, 'urgent', queueReason, true, true)
  }

  private flushPendingReplies(a: Agent, rec: AgentFeedRecord): boolean {
    if (rec.pendingReplies.size === 0) return false
    const now = this.now()
    const readyItems: PendingDirectReply[] = []
    for (const [replyId, item] of rec.pendingReplies) {
      const post = this.findPost(item.postId)
      const reply = post?.replies.find((r) => r.id === replyId)
      if (!post || !reply || this.isReplyDeliveredTo(reply, a.pane, item.isPrimary)) {
        rec.pendingReplies.delete(replyId)
        continue
      }
      if (item.inFlight) continue
      if (item.nextAttemptAt && now < item.nextAttemptAt) continue
      readyItems.push(item)
    }
    if (readyItems.length === 0) return false

    readyItems.sort((x, y) => x.enqueuedAt - y.enqueuedAt)
    for (const item of readyItems) item.inFlight = true
    const combined = readyItems.map((i) => i.msg).join('\n')

    // Invoke host.prompt synchronously (before any await) so callers observing immediate ready polls see it immediately.
    void this.host
      .prompt(a.pane, combined)
      .catch(() => false)
      .then((ok) => {
        if (ok) {
          let touched = false
          const affectedPosts = new Set<string>()
          for (const item of readyItems) {
            rec.pendingReplies.delete(item.replyId)
            affectedPosts.add(item.postId)
            const post = this.findPost(item.postId)
            const reply = post?.replies.find((r) => r.id === item.replyId)
            if (reply && this.markReplyDelivered(reply, a.pane, item.isPrimary)) {
              touched = true
            }
          }
          for (const postId of affectedPosts) {
            const stillHasPending = [...rec.pendingReplies.values()].some((p) => p.postId === postId)
            if (!stillHasPending) {
              rec.queue.delete(postId)
              rec.nudged.add(postId)
            }
          }
          const unread = rec.queue.size
          const urgent = [...rec.queue.values()].filter((e) => e.urgency === 'urgent').length
          rec.delivery = FP.stepAgentDelivery({...rec.delivery, unread, urgent}, 'new_turn')
          rec.lastNudgeAt = this.now()
          if (touched) this.bumpRev()
        } else {
          const retryAt = this.now() + 5_000
          for (const item of readyItems) {
            item.inFlight = false
            item.nextAttemptAt = retryAt
          }
        }
      })
    return true
  }

  async openPostSession(
    id: string,
  ): Promise<{ok: true; post: FeedPost; pane: string; resumed: boolean} | {ok: false; error: string}> {
    const post = this.findPost(id)
    if (!post) return {ok: false, error: `post ${id} not found`}

    const targetMachine = post.machine || (post.authorPane ? paneMachine(post.authorPane) : '')
    const key = this.resumeKeyForPost(post)
    const inFlight = this.inFlightResumes.get(key)
    if (inFlight) {
      const res = await inFlight
      if (res.ok) return {ok: true, post, pane: res.pane, resumed: true}
    }

    if (targetMachine && this.host.isMachineDown?.(targetMachine)) {
      await this.host.wakeMachine?.(targetMachine, post.authorPane).catch(() => false)
    }

    let target = this.findLiveAgentForPost(post)
    if (target && !this.isRecentlyResumed(target.pane) && this.host.isPaneLive) {
      const alive = await this.host.isPaneLive(target.pane).catch(() => true)
      if (!alive) target = undefined
    }

    const livePane = target?.pane || (post.authorPane && this.isRecentlyResumed(post.authorPane) ? post.authorPane : '')
    const liveState: FP.FeedSessionLiveState = target
      ? Core.isReady(target.status)
        ? 'ready'
        : 'busy'
      : livePane
        ? 'busy'
        : 'offline'

    const action = FP.decideFeedSessionAction({
      intent: 'open',
      liveState,
      hasResumableTarget: this.canResumePost(post),
    })

    if (action === 'attach' && livePane) {
      if (livePane !== post.authorPane) {
        this.rebindAuthorPane(post, post.authorPane, livePane, target?.session || post.authorSession)
      }
      return {ok: true, post, pane: livePane, resumed: false}
    }

    if (action === 'resume') {
      const {res} = await this.runCoalescedResume(post, '')
      if (res.ok) {
        return {ok: true, post, pane: res.pane, resumed: true}
      }
      return {ok: false, error: res.error || 'could not resume session'}
    }

    return {ok: false, error: 'session is closed and cannot be resumed'}
  }

  async replyToPost(
    id: string,
    params: {
      author: string
      authorKind?: string
      authorProfile?: string
      authorSession?: string
      authorCwd?: string
      body: string
      choiceKey?: string
      images?: string[]
      resolve?: boolean
      mediaPath?: string
      mediaDisplayPath?: string
      mediaIndex?: number
      mediaCount?: number
      mediaTimeMs?: number
      via: FeedReply['via']
    },
  ): Promise<{ok: true; post: FeedPost; delivered: boolean; resumed: boolean; queued?: boolean; pane?: string} | {ok: false; error: string}> {
    const post = this.findPost(id)
    if (!post) return {ok: false, error: `post ${id} not found`}

    const now = this.now()
    let replyBody = params.body.trim()
    const replyImages = Array.isArray(params.images)
      ? [...new Set(params.images.map((x) => String(x ?? '').trim()).filter(Boolean))].slice(0, 8)
      : []
    let chosenLabel = ''
    if (params.choiceKey) {
      const opt = post.options.find((o) => o.key === params.choiceKey)
      if (opt) {
        chosenLabel = opt.label
        if (!replyBody) replyBody = opt.label
      }
    }
    if (!replyBody && replyImages.length === 0) return {ok: false, error: 'reply text or image required'}

    // Resolve optional per-story / media reference against the post's visual slides
    // so both stored replies and agent terminal prompts carry exact path + slide number.
    const visuals = post.media.filter((m) => m.kind === 'image' || m.kind === 'video' || m.kind === 'audio')
    let mediaPath = params.mediaPath?.trim() || ''
    let mediaDisplayPath = params.mediaDisplayPath?.trim() || ''
    let mediaTimeMs: number | undefined
    let mediaIndex =
      typeof params.mediaIndex === 'number' && Number.isFinite(params.mediaIndex) && params.mediaIndex >= 1
        ? Math.floor(params.mediaIndex)
        : undefined
    let mediaCount =
      typeof params.mediaCount === 'number' && Number.isFinite(params.mediaCount) && params.mediaCount >= 1
        ? Math.floor(params.mediaCount)
        : visuals.length > 0 && (mediaPath || mediaDisplayPath || mediaIndex)
          ? visuals.length
          : undefined

    if (visuals.length > 0 && (mediaPath || mediaDisplayPath || mediaIndex)) {
      let matchedIdx = -1
      if (mediaPath) {
        matchedIdx = visuals.findIndex((m) => m.path === mediaPath || m.displayPath === mediaPath)
      }
      if (matchedIdx < 0 && mediaDisplayPath) {
        matchedIdx = visuals.findIndex((m) => m.displayPath === mediaDisplayPath || m.path === mediaDisplayPath)
      }
      if (matchedIdx < 0 && mediaIndex && mediaIndex >= 1 && mediaIndex <= visuals.length) {
        matchedIdx = mediaIndex - 1
      }
      if (matchedIdx >= 0) {
        const m = visuals[matchedIdx]!
        const ms = params.mediaTimeMs
        if ((m.kind === 'audio' || m.kind === 'video') && typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0) {
          mediaTimeMs = ms
        }
        if (!mediaPath) mediaPath = m.path
        if (!mediaDisplayPath) mediaDisplayPath = m.displayPath || basename(m.path)
        if (!mediaIndex) mediaIndex = matchedIdx + 1
        mediaCount = visuals.length
      }
    } else if (mediaPath && !mediaDisplayPath) {
      mediaDisplayPath = basename(mediaPath)
    }

    const agents = this.host.agents()
    const authorAgent = params.author !== 'user' ? agents.find((a) => a.pane === params.author) : undefined
    const replyAuthorKind = params.author !== 'user' ? (params.authorKind || authorAgent?.kind || '').trim() || undefined : undefined
    const replyAuthorProfile = params.author !== 'user' ? (params.authorProfile || authorAgent?.profile || '').trim() || undefined : undefined
    const replyAuthorSession =
      params.author !== 'user'
        ? (params.authorSession || authorAgent?.session || this.host.sessionForPane?.(params.author) || '').trim() || undefined
        : undefined
    const replyAuthorCwd = params.author !== 'user' ? (params.authorCwd || authorAgent?.cwd || '').trim() || undefined : undefined
    const replyAuthorMachine = params.author !== 'user' ? paneMachine(params.author) : undefined

    const reply: FeedReply = {
      id: `r_${now}_${post.replies.length + 1}`,
      at: now,
      author: params.author,
      authorLabel: params.author === 'user' ? 'You' : authorAgent ? `${authorAgent.kind} · ${authorAgent.name}` : params.author,
      ...(replyAuthorKind ? {authorKind: replyAuthorKind} : {}),
      ...(replyAuthorProfile ? {authorProfile: replyAuthorProfile} : {}),
      ...(replyAuthorSession ? {authorSession: replyAuthorSession} : {}),
      ...(replyAuthorCwd ? {authorCwd: replyAuthorCwd} : {}),
      ...(replyAuthorMachine !== undefined ? {authorMachine: replyAuthorMachine} : {}),
      ...(this.selfHost ? {originHost: this.selfHost} : {}),
      body: replyBody,
      ...(params.choiceKey ? {choiceKey: params.choiceKey} : {}),
      ...(replyImages.length > 0 ? {images: replyImages} : {}),
      ...(mediaPath ? {mediaPath} : {}),
      ...(mediaDisplayPath ? {mediaDisplayPath} : {}),
      ...(mediaIndex ? {mediaIndex} : {}),
      ...(mediaTimeMs !== undefined ? {mediaTimeMs} : {}),
      ...(mediaCount ? {mediaCount} : {}),
      via: params.via,
    }
    post.replies.push(reply)
    if (post.replies.length > FP.MAX_FEED_REPLIES) {
      post.replies = post.replies.slice(-FP.MAX_FEED_REPLIES)
    }
    post.updatedAt = now

    if (params.author === 'user') {
      this.recordPreference('liked', `${post.project || 'general'} ${post.kind}: ${post.title}`)
    }

    if (params.resolve) {
      post.status = 'resolved'
      post.resolvedAt = now
      post.resolvedBy = params.author
    }

    let delivered = false
    let resumed = false
    let queued = false
    let activePane: string | undefined

    const isUserSender = params.author === 'user'
    const choicePrefix = params.choiceKey && chosenLabel ? `[option ${params.choiceKey}: ${chosenLabel}] ` : ''
    const msg = this.formatReplyPrompt(post, reply, choicePrefix)
    const queueReason = isUserSender
      ? reply.mediaDisplayPath
        ? `user reply on ${reply.mediaIndex && reply.mediaCount ? `${reply.mediaIndex}/${reply.mediaCount} ` : ''}${reply.mediaDisplayPath}`
        : 'user reply'
      : `reply from ${reply.authorLabel}`

    const recipients = this.resolveReplyRecipients(post, reply, agents)
    for (const recipient of recipients) {
      const targetMachine = recipient.machine || (recipient.pane ? paneMachine(recipient.pane) : '')
      const inFlight = this.inFlightResumes.get(this.resumeKeyForTarget(post, recipient))
      if (inFlight) {
        await inFlight.catch(() => ({ok: false as const, error: 'resume failed'}))
      }

      if (targetMachine && this.host.isMachineDown?.(targetMachine)) {
        await this.host.wakeMachine?.(targetMachine, recipient.pane).catch(() => false)
      }

      // Refresh recipient pane if an in-flight resume rebound post.authorPane while we waited.
      if (recipient.isPostAuthor && post.authorPane && post.authorPane !== recipient.pane) {
        recipient.pane = post.authorPane
      }

      let liveTarget = this.findLiveAgentForTarget(recipient)
      const recentPane = !liveTarget && recipient.pane && this.isRecentlyResumed(recipient.pane) ? recipient.pane : ''
      let liveState: FP.FeedSessionLiveState = liveTarget
        ? Core.isReady(liveTarget.status)
          ? 'ready'
          : 'busy'
        : recentPane
          ? 'busy'
          : 'offline'

      const currentPane = liveTarget?.pane || recentPane || recipient.pane
      let action = FP.decideDirectReplyDelivery({
        isSelf: this.isSameRecipient(reply, recipient),
        alreadyDelivered: this.isReplyDeliveredTo(reply, currentPane, recipient.isPrimary),
        liveState,
        hasResumableTarget: this.canResumeReply(recipient, isUserSender),
        isUserSender,
        agentAutoResumesInPost: this.recentAgentAutoResumeCount(post.id),
      })

      let didDeliver = false
      let didResume = false
      let didQueue = false
      let paneUsed = currentPane

      if (action === 'prompt' && liveTarget) {
        paneUsed = liveTarget.pane
        if (recipient.isPostAuthor && liveTarget.pane !== post.authorPane) {
          this.rebindAuthorPane(post, post.authorPane, liveTarget.pane, liveTarget.session || post.authorSession)
        }
        const rec = this.ensureAgentFeed(liveTarget.pane)
        rec.seen.delete(post.id)
        rec.nudged.delete(post.id)
        didDeliver = await this.host.prompt(liveTarget.pane, msg).catch(() => false)
        if (didDeliver) {
          this.markReplyDelivered(reply, liveTarget.pane, recipient.isPrimary)
          rec.pendingReplies.delete(reply.id)
          rec.queue.delete(post.id)
          rec.nudged.add(post.id)
          rec.delivery = FP.stepAgentDelivery(rec.delivery, 'new_turn')
        } else if (this.host.isPaneLive && this.canResumeReply(recipient, isUserSender)) {
          // If the pane exited just before the next poll cycle, seamlessly fall back to resume & continue.
          const alive = await this.host.isPaneLive(liveTarget.pane).catch(() => true)
          if (!alive) {
            liveTarget = undefined
            liveState = 'offline'
            action = FP.decideDirectReplyDelivery({
              isSelf: false,
              alreadyDelivered: false,
              liveState,
              hasResumableTarget: true,
              isUserSender,
              agentAutoResumesInPost: this.recentAgentAutoResumeCount(post.id),
            })
          } else {
            this.queueDirectReply(liveTarget.pane, post, reply, msg, queueReason, recipient.isPrimary)
            didQueue = true
          }
        } else {
          this.queueDirectReply(liveTarget.pane, post, reply, msg, queueReason, recipient.isPrimary)
          didQueue = true
        }
      }

      if (action === 'queue_direct') {
        const targetPane = liveTarget?.pane || recentPane || recipient.pane
        if (targetPane) {
          paneUsed = targetPane
          if (recipient.isPostAuthor && liveTarget && liveTarget.pane !== post.authorPane) {
            this.rebindAuthorPane(post, post.authorPane, liveTarget.pane, liveTarget.session || post.authorSession)
          }
          this.queueDirectReply(targetPane, post, reply, msg, queueReason, recipient.isPrimary)
          didQueue = true
        }
      } else if (action === 'resume') {
        const {res, joinedExisting} = await this.runCoalescedResumeForTarget(post, recipient, msg)
        if (res.ok) {
          paneUsed = res.pane
          const rec = this.ensureAgentFeed(res.pane)
          if (!joinedExisting) {
            if (!isUserSender) this.recordAgentAutoResume(post.id)
            didDeliver = true
            didResume = true
            this.markReplyDelivered(reply, res.pane, recipient.isPrimary)
            rec.pendingReplies.delete(reply.id)
            rec.queue.delete(post.id)
            rec.nudged.add(post.id)
            rec.delivery = FP.stepAgentDelivery(rec.delivery, 'new_turn')
          } else {
            // Another concurrent resume was already launched without this reply's text;
            // queue the direct reply payload on the newly resumed pane so it flushes once idle.
            this.queueDirectReply(res.pane, post, reply, msg, queueReason, recipient.isPrimary)
            didQueue = true
          }
        } else if (recipient.pane) {
          this.queueDirectReply(recipient.pane, post, reply, msg, queueReason, recipient.isPrimary)
          didQueue = true
        }
      } else if (action === 'skip' && liveState === 'offline' && recipient.pane && !this.isSameRecipient(reply, recipient) && !this.isReplyDeliveredTo(reply, recipient.pane, recipient.isPrimary)) {
        // Non-resumable or over-budget closed agent: keep in its queue in case it reconnects/reads feed manually.
        this.queueDirectReply(recipient.pane, post, reply, msg, queueReason, recipient.isPrimary)
        didQueue = true
      }

      if (recipient.isPrimary) {
        delivered = didDeliver
        resumed = didResume
        queued = didQueue
        activePane = paneUsed || activePane
      } else {
        if (!activePane && paneUsed) activePane = paneUsed
        if (!delivered && didDeliver) delivered = true
        if (!resumed && didResume) resumed = true
        if (!delivered && didQueue) queued = true
      }
    }

    this.bumpRev()
    return {
      ok: true,
      post,
      delivered,
      resumed,
      ...(queued && !delivered ? {queued: true} : {}),
      ...(activePane ? {pane: activePane} : {}),
    }
  }

  markRead(id: string, replyIds: readonly string[]): boolean {
    const post = this.findPost(id)
    if (!post || post.status !== 'open') return false
    const visible = new Set(replyIds)
    if (post.replies.some(r => r.author !== 'user' && !visible.has(r.id))) return false
    if (!isRead(post)) {
      post.userSeenAt = this.now()
      post.userSeenReplies = post.replies.filter(r => r.author !== 'user').map(r => r.id)
      this.bumpRev()
    }
    return true
  }

  resolvePost(id: string, by: string, note = ''): FeedPost | undefined {
    const post = this.findPost(id)
    if (!post) return undefined
    const now = this.now()
    if (note) {
      post.replies.push({
        id: `r_${now}_${post.replies.length + 1}`,
        at: now,
        author: by,
        authorLabel: by === 'user' ? 'You' : by,
        body: note,
        via: by === 'user' ? 'ui' : 'agent',
      })
    }
    post.status = 'resolved'
    post.resolvedAt = now
    post.resolvedBy = by
    post.updatedAt = now
    if (by === 'user') {
      this.recordPreference('liked', `${post.project || 'general'} ${post.kind}: ${post.title}`)
    }
    this.bumpRev()
    return post
  }

  dismissPost(id: string, lessLikeThis = false): FeedPost | undefined {
    const post = this.findPost(id)
    if (!post) return undefined
    const now = this.now()
    post.status = 'dismissed'
    post.resolvedAt = now
    post.resolvedBy = 'user'
    post.updatedAt = now
    if (lessLikeThis) {
      this.recordPreference('dismissed', `${post.project || 'general'} ${post.kind} from ${post.authorName}: ${post.title}`)
    }
    this.bumpRev()
    return post
  }

  snoozePost(id: string, minutes: number): FeedPost | undefined {
    const post = this.findPost(id)
    if (!post) return undefined
    const now = this.now()
    post.snoozedUntil = now + Math.max(1, minutes) * 60_000
    post.updatedAt = now
    this.bumpRev()
    return post
  }

  private recordPreference(bucket: 'liked' | 'dismissed', summary: string) {
    const clean = summary.replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!clean) return
    const list = bucket === 'liked' ? this.prefs.likedExamples : this.prefs.dismissedExamples
    if (!list.includes(clean)) {
      list.push(clean)
      if (list.length > MAX_PREF_EXAMPLES) list.splice(0, list.length - MAX_PREF_EXAMPLES)
    }
  }

  // ---------------------------------------------------------------------------
  // Routing, scoring, and per-agent For You queues (cross-session/project/machine)
  // ---------------------------------------------------------------------------

  private explicitTargetFor(post: FeedPost, subscriberId: string, agent?: Agent): ExplicitTarget {
    if (post.childPane) return post.childPane === subscriberId ? 'direct' : 'none'
    if (post.mentions.some(m => BROADCAST_MENTIONS.has(m))) {
      return 'broadcast'
    }
    if (subscriberId === 'user') {
      if (post.mentions.includes('user') || post.mentions.includes('human') || post.mentions.includes('me') || post.mentions.includes('owner')) {
        return 'direct'
      }
      return 'none'
    }
    if (post.parentPane === subscriberId) return 'direct'
    const lowId = subscriberId.toLowerCase()
    const hasMachinePrefix = lowId.includes('/')
    const bareId = hasMachinePrefix ? lowId.slice(lowId.indexOf('/') + 1) : lowId
    const lowName = (agent?.name ?? '').toLowerCase()
    for (const m of post.mentions) {
      if (post.parentPane && m === 'parent') continue
      if (m === lowId) return 'direct'
      if (lowName && m === lowName) return 'direct'
      if (m.includes('/')) {
        // Qualified mention like "air/t145" only matches local "t145" when "air" is an alias for THIS Mac.
        if (!hasMachinePrefix) {
          const slash = m.indexOf('/')
          const pref = normalizeHost(m.slice(0, slash))
          const bareMention = m.slice(slash + 1)
          if (bareMention === bareId && this.selfAliases.has(pref)) return 'direct'
        }
      } else if (m === bareId) {
        return 'direct'
      }
    }
    if (post.threadId) {
      const parent = this.findPost(post.threadId)
      if (parent && (parent.authorPane === subscriberId || parent.replies.some((r) => r.author === subscriberId))) {
        return 'direct'
      }
    }
    return 'none'
  }

  private subscriberProfileForAgent(a: Agent): FeedSubscriberProfile {
    const rec = this.agentFeeds.get(a.pane)
    const machine = paneMachine(a.pane)
    return {
      id: a.pane,
      isUser: false,
      name: a.name || a.pane,
      kind: a.kind,
      project: projectNameForCwd(a.cwd, machine),
      machine,
      cwd: a.cwd,
      parent: a.parent,
      title: a.title,
      brief: rec?.brief ?? '',
      recent: cleanTurnBody(a.screen).slice(-400),
    }
  }

  private userProfile(): FeedSubscriberProfile {
    return {
      id: 'user',
      isUser: true,
      name: 'user',
      kind: 'human',
      project: '',
      machine: '',
      cwd: '',
      parent: '',
      title: '',
      brief: '',
      recent: '',
      preferences: formatUserPrefsText(this.prefs),
    }
  }

  private postView(p: FeedPost): FeedPostView {
    return {
      id: p.id,
      kind: p.kind,
      authorPane: p.authorPane,
      authorName: p.authorName,
      authorKind: p.authorKind,
      project: p.project,
      machine: p.machine,
      cwd: p.cwd,
      title: p.title,
      body: p.body,
      mentions: p.mentions,
      tags: p.tags,
      media: p.media,
    }
  }

  private applyScore(
    post: FeedPost,
    subId: string,
    agent: Agent | undefined,
    score: SubscriberScore,
    opts: {allowNudge?: boolean} = {},
  ) {
    const isAuthor = subId === 'user' ? post.authorPane === '' && post.authorKind === 'user' : post.authorPane === subId
    const explicit = this.explicitTargetFor(post, subId, agent)
    if ((post.parentPane || hasDirectExplicitTargets(post)) && explicit === 'none') return
    // Heuristic scores never promote non-direct agent subscriptions to urgent (prevents nudge spam).
    const effectiveTier: FeedUrgency =
      subId !== 'user' && explicit !== 'direct' && score.source === 'heuristic' && score.tier === 'urgent'
        ? 'queue'
        : score.tier
    const decision = FP.decideFeedRoute({
      isAuthor,
      status: post.status,
      isDuplicate: false,
      explicitTarget: explicit,
      isUserSubscriber: subId === 'user',
      postKind: post.kind,
      modelTier: effectiveTier,
    })

    if (subId === 'user') {
      post.userScore = explicit === 'direct' ? 20000 : score.scoreBp
      post.userUrgency = decision.enqueue ? decision.urgency : 'ignore'
      post.userReason = explicit === 'direct' ? 'directed to you' : score.reason
      return
    }

    if (decision.enqueue) {
      // Discovery stays in the ranked queue even if a model marks it urgent.
      const nudgeable = opts.allowNudge !== false && post.source === 'explicit' && explicit === 'direct'
      this.enqueueForAgent(
        subId,
        post,
        explicit === 'direct' ? 20000 : score.scoreBp,
        decision.urgency,
        explicit === 'direct' ? 'direct @mention' : score.reason,
        nudgeable,
      )
    } else {
      // If model revised an earlier heuristic queue down to ignore, remove if unseen.
      const rec = this.agentFeeds.get(subId)
      if (rec && score.source === 'model') {
        const prev = rec.queue.get(post.id)
        if (prev) {
          rec.queue.delete(post.id)
          rec.delivery = {
            ...rec.delivery,
            unread: rec.queue.size,
            urgent: [...rec.queue.values()].filter((e) => e.urgency === 'urgent').length,
          }
        }
      }
    }
  }

  private applyDeterministicAndHeuristicRouting(post: FeedPost, agents: readonly Agent[], preserveUserScore = false) {
    if (post.childPane && !agents.some(a => a.pane === post.childPane)) {
      this.enqueueForAgent(post.childPane, post, 20000, 'urgent', 'direct @mention', true)
    }
    // A short-lived child may finish before its parent enters the agent list.
    if (post.parentPane && !post.parentRead && !agents.some(a => a.pane === post.parentPane)) {
      this.enqueueForAgent(post.parentPane, post, 20000, 'urgent', 'child', !post.parentNotified)
    }
    const view = this.postView(post)
    if (!preserveUserScore || !post.userReason) {
      const userSub = this.userProfile()
      this.applyScore(post, 'user', undefined, scorePostHeuristic(view, userSub))
    }

    for (const a of agents) {
      if (a.pane === post.authorPane) continue
      const sub = this.subscriberProfileForAgent(a)
      const h = scorePostHeuristic(view, sub)
      const explicit = this.explicitTargetFor(post, a.pane, a)
      // On synchronous pass, enqueue direct mentions and strong heuristic matches;
      // the async decision-model pass refines across ALL live agents (even cross-project).
      if (explicit !== 'none' || h.tier !== 'ignore') {
        this.applyScore(post, a.pane, a, h)
      }
    }
  }

  private async scorePostWithDecisionModel(
    post: FeedPost,
    options: {includeUser?: boolean; candidateAgents?: readonly Agent[]; propagate?: boolean} = {},
  ): Promise<void> {
    if (post.status !== 'open') return
    if (hasDirectExplicitTargets(post)) return
    const agents = options.candidateAgents ?? this.host.agents()
    const view = this.postView(post)
    const subs: FeedSubscriberProfile[] = []

    // The author cannot receive their own post, so never ask the model to rank it for them.
    const userIsAuthor = !post.authorPane && post.authorKind === 'user'
    if (options.includeUser !== false && !userIsAuthor && this.explicitTargetFor(post, 'user') !== 'direct') {
      subs.push(this.userProfile())
    }

    // Rank plausible non-author agents and cap to a single compact batch (<= 8 agents)
    // so every post costs at most ONE single batched Decisions API call even with 20+ agents.
    const rankedAgents: Array<{sub: FeedSubscriberProfile; rank: number}> = []
    for (const a of agents) {
      if (a.pane === post.authorPane) continue
      if (this.explicitTargetFor(post, a.pane, a) === 'direct') continue
      const sub = this.subscriberProfileForAgent(a)
      const h = scorePostHeuristic(view, sub)
      const sameProj = sub.project && post.project && sub.project.toLowerCase() === post.project.toLowerCase() ? 3000 : 0
      const activeBoost = a.status === 'working' || a.status === 'blocked' ? 500 : 0
      rankedAgents.push({sub, rank: h.scoreBp + sameProj + activeBoost})
    }
    rankedAgents.sort((a, b) => b.rank - a.rank)
    for (const item of rankedAgents.slice(0, MAX_AGENT_DECIDE_CANDIDATES)) {
      subs.push(item.sub)
    }

    if (subs.length === 0) return

    const opts = this.host.decisionOpts?.()
    let changed = false

    for (let i = 0; i < subs.length; i += MAX_DECISION_BATCH) {
      const chunk = subs.slice(i, i + MAX_DECISION_BATCH)
      const {line, keyToId} = buildFeedScoreRequest(view, chunk, opts)
      const out = await this.host.callDecision(line, 1048576, DECISION_TIMEOUT_MS).catch(() => '')
      if (!out) continue
      const parsed = parseFeedScoreResponse(out, keyToId)
      if (!parsed.ok) continue

      for (const [subId, score] of parsed.scores) {
        const agent = subId === 'user' ? undefined : agents.find((a) => a.pane === subId)
        this.applyScore(post, subId, agent, score)
        changed = true
      }
    }

    if (changed) this.bumpRev(options.propagate !== false)
  }

  private ensureAgentFeed(pane: string): AgentFeedRecord {
    let rec = this.agentFeeds.get(pane)
    if (!rec) {
      rec = {
        pane,
        queue: new Map(),
        pendingReplies: new Map(),
        seen: new Set(),
        nudged: new Set(),
        delivery: {...FP.EMPTY_AGENT_DELIVERY},
        brief: '',
        seeded: false,
        lastNudgeAt: 0,
        lastSeenAliveAt: this.now(),
        lastExplicitPostAt: 0,
        lastPassiveDecideAt: 0,
        lastTurnSig: '',
      }
      this.agentFeeds.set(pane, rec)
    }
    return rec
  }

  private pruneClosedQueueEntries(rec: AgentFeedRecord) {
    let removed = false
    for (const [postId, entry] of rec.queue) {
      const p = this.findPost(postId)
      if (!p || (p.status !== 'open' && !entry.followUpReply)) {
        rec.queue.delete(postId)
        removed = true
      }
    }
    if (removed) {
      const unread = rec.queue.size
      const urgent = [...rec.queue.values()].filter((e) => e.urgency === 'urgent').length
      rec.delivery = {
        ...rec.delivery,
        unread,
        urgent,
        pendingHint: unread > 0 ? rec.delivery.pendingHint : false,
      }
    }
  }

  private enqueueForAgent(
    pane: string,
    post: FeedPost,
    scoreBp: number,
    urgency: FeedUrgency,
    reason: string,
    nudgeable = false,
    followUpReply = false,
  ) {
    if (!pane || urgency === 'ignore') return
    const rec = this.ensureAgentFeed(pane)
    if (rec.seen.has(post.id)) return
    const prev = rec.queue.get(post.id)
    const entry: AgentQueueEntry = {
      postId: post.id,
      seq: post.seq,
      scoreBp: prev ? Math.max(prev.scoreBp, scoreBp) : scoreBp,
      urgency: prev?.urgency === 'urgent' || urgency === 'urgent' ? 'urgent' : 'queue',
      reason,
      enqueuedAt: prev?.enqueuedAt ?? this.now(),
      nudgeable: Boolean(prev?.nudgeable || nudgeable),
      ...(prev?.followUpReply || followUpReply ? {followUpReply: true} : {}),
    }
    rec.queue.set(post.id, entry)
    if (rec.queue.size > FP.MAX_AGENT_QUEUE) {
      // Evict lowest-priority oldest entry.
      const sorted = [...rec.queue.values()].sort((a, b) => {
        const u = (b.urgency === 'urgent' ? 1 : 0) - (a.urgency === 'urgent' ? 1 : 0)
        if (u !== 0) return u
        if (b.scoreBp !== a.scoreBp) return b.scoreBp - a.scoreBp
        return b.seq - a.seq
      })
      rec.queue.clear()
      for (const keep of sorted.slice(0, FP.MAX_AGENT_QUEUE)) rec.queue.set(keep.postId, keep)
    }
    if (!prev) {
      rec.delivery = FP.stepAgentDelivery(rec.delivery, urgency === 'urgent' ? 'arrive_urgent' : 'arrive_queue')
    } else if (nudgeable || urgency === 'urgent') {
      rec.delivery = {
        ...rec.delivery,
        unread: rec.queue.size,
        urgent: [...rec.queue.values()].filter((e) => e.urgency === 'urgent').length,
        pendingHint: true,
      }
    }
  }

  popAgentFeed(pane: string, opts: {peek?: boolean; urgentOnly?: boolean; limit?: number} = {}) {
    const rec = this.ensureAgentFeed(pane)
    const limit = opts.limit ?? 8
    const entries = [...rec.queue.values()]
      .filter((e) => !opts.urgentOnly || e.urgency === 'urgent')
      .sort((a, b) => {
        const u = (b.urgency === 'urgent' ? 1 : 0) - (a.urgency === 'urgent' ? 1 : 0)
        if (u !== 0) return u
        if (b.scoreBp !== a.scoreBp) return b.scoreBp - a.scoreBp
        return b.seq - a.seq
      })

    const popped: Array<{entry: AgentQueueEntry; post: FeedPost}> = []
    for (const e of entries) {
      const p = this.findPost(e.postId)
      if (!p || (p.status !== 'open' && !e.followUpReply)) {
        rec.queue.delete(e.postId)
        continue
      }
      popped.push({entry: e, post: p})
      if (popped.length >= limit) break
    }

    if (!opts.peek && popped.length > 0) {
      let markedDelivered = false
      for (const {entry, post} of popped) {
        rec.queue.delete(entry.postId)
        rec.seen.add(entry.postId)
        if (post.parentPane === pane) {
          post.parentRead = true
          markedDelivered = true
        }
        for (const [replyId, pending] of rec.pendingReplies) {
          if (pending.postId !== entry.postId) continue
          rec.pendingReplies.delete(replyId)
          const r = post.replies.find((x) => x.id === replyId)
          if (r && this.markReplyDelivered(r, pane, pending.isPrimary)) {
            markedDelivered = true
          }
        }
      }
      if (rec.queue.size === 0) {
        rec.delivery = FP.stepAgentDelivery(rec.delivery, 'pop_feed')
      } else {
        rec.delivery = {
          ...rec.delivery,
          unread: rec.queue.size,
          urgent: [...rec.queue.values()].filter((e) => e.urgency === 'urgent').length,
          pendingHint: false,
        }
      }
      if (markedDelivered) this.bumpRev()
    }

    return {
      pane,
      items: popped.map(({entry, post}) => ({
        id: post.id,
        kind: post.kind,
        urgency: entry.urgency,
        reason: entry.reason,
        scoreBp: entry.scoreBp,
        author: `${post.authorKind} · ${post.authorName}`,
        authorPane: post.authorPane,
        project: post.project,
        machine: post.machine,
        title: post.title,
        body: post.body,
        media: post.media,
        options: post.options,
        replies: post.replies,
        at: post.at,
      })),
      remaining: rec.queue.size,
    }
  }

  // Zero-interruption hook piggyback: returns a 1-line hint when unread items
  // exist and delivery budget allows.
  consumeHookHint(pane: string): {hint: string; unread: number; urgent: number} {
    const rec = this.agentFeeds.get(pane)
    if (!rec || rec.queue.size === 0) return {hint: '', unread: 0, urgent: 0}
    // Prune any resolved/superseded entries from queue first (except pending user follow-up replies).
    for (const [postId, entry] of rec.queue) {
      const p = this.findPost(postId)
      if (!p || (p.status !== 'open' && !entry.followUpReply)) rec.queue.delete(postId)
    }
    const unread = rec.queue.size
    const urgent = [...rec.queue.values()].filter((e) => e.urgency === 'urgent').length
    rec.delivery = {...rec.delivery, unread, urgent}
    if (!rec.delivery.pendingHint || !FP.canDeliverNudge(rec.delivery)) {
      return {hint: '', unread, urgent}
    }
    rec.delivery = FP.stepAgentDelivery(rec.delivery, 'hook_piggyback')
    rec.lastNudgeAt = this.now()
    const top = [...rec.queue.values()].sort((a, b) => b.scoreBp - a.scoreBp)[0]
    const topPost = top ? this.findPost(top.postId) : undefined
    const preview = topPost ? ` (top: "${topPost.title.slice(0, 64)}")` : ''
    const parts = [urgent > 0 ? `${urgent} urgent` : '', `${unread} unread`].filter(Boolean).join(', ')
    return {
      hint: `[reflex feed: ${parts}${preview} — run \`reflex feed\` to read]`,
      unread,
      urgent,
    }
  }

  // ---------------------------------------------------------------------------
  // Poller & user-turn hooks (spawn seeding, passive extraction, idle nudge, auto-resolve)
  // ---------------------------------------------------------------------------

  ownsPane(pane: string): boolean {
    const m = paneMachine(pane)
    if (!m) return true
    return existsSync(join(this.host.data, 'boat', 'machines', m))
  }

  onPolled(agents: readonly Agent[]) {
    const now = this.now()
    const livePanes = new Set<string>()
    let sessionMetadataUpdated = false

    for (const a of agents) {
      livePanes.add(a.pane)
      this.recentlyResumedPanes.delete(a.pane)
      const rec = this.ensureAgentFeed(a.pane)
      rec.lastSeenAliveAt = now

      // Backfill authorSession on posts whose author pane didn't have a session id yet at post time.
      const sid = (a.session || this.host.sessionForPane?.(a.pane) || '').trim()
      if (sid) {
        const aMachine = paneMachine(a.pane)
        for (const p of this.posts) {
          if (!p.authorSession && p.authorPane === a.pane) {
            p.authorSession = sid
            sessionMetadataUpdated = true
          } else if (
            p.authorSession &&
            p.authorPane !== a.pane &&
            p.machine === aMachine &&
            sameSession(p.authorSession, sid) &&
            !agents.some((other) => other.pane === p.authorPane)
          ) {
            // Session was manually resumed in another pane: rebind post seamlessly.
            p.authorPane = a.pane
            p.resumedAt = Math.max(now, (p.resumedAt ?? 0) + 1)
            sessionMetadataUpdated = true
          }
          for (const r of p.replies) {
            if (r.author === 'user') continue
            if (!r.authorSession && r.author === a.pane) {
              r.authorSession = sid
              sessionMetadataUpdated = true
            } else if (
              r.authorSession &&
              r.author !== a.pane &&
              (r.authorMachine !== undefined ? r.authorMachine : paneMachine(r.author)) === aMachine &&
              sameSession(r.authorSession, sid) &&
              !agents.some((other) => other.pane === r.author)
            ) {
              r.author = a.pane
              sessionMetadataUpdated = true
            }
          }
        }
      }

      if (sid && (a.kind === 'codex' || a.kind === 'agy') && !paneMachine(a.pane)) this.repairMarkdown(a, sid)
      const prev = this.prevAgentStatus.get(a.pane)
      this.prevAgentStatus.set(a.pane, a.status)

      // 1. Spawn seeding: newly appeared agents inherit relevant recent open posts!
      if (!rec.seeded) {
        rec.seeded = true
        this.seedNewAgent(a)
      }

      // 2. Working -> Ready transition: non-duplicative passive extraction (owned panes only,
      //    so peer Macs in a multi-Mac mesh never duplicate passive posts for another Mac's panes).
      const justFinished = prev === 'working' && Core.isReady(a.status)
      if (justFinished) {
        rec.delivery = FP.stepAgentDelivery(rec.delivery, 'new_turn')
        if (this.ownsPane(a.pane)) {
          void this.maybePassiveExtract(a).catch(() => {})
        }
      }

      // 3. Direct reply delivery flush (owned panes only; pushes actual <reflex-feed reply> payload
      //    immediately when a busy agent becomes ready, with zero 15s cooldown and never dropped by
      //    passive posts, resolved posts, or consumed PreToolUse hints).
      const flushedDirectReply =
        Core.isReady(a.status) && rec.pendingReplies.size > 0 && this.ownsPane(a.pane)
          ? this.flushPendingReplies(a, rec)
          : false

      // The same idle wake-up carries child events and discovery posts.
      if (!flushedDirectReply && Core.isReady(a.status) && rec.queue.size > 0 && this.ownsPane(a.pane)) {
        this.deliverIdleNudge(a, rec)
      }
    }

    // GC expired recent-resume boot entries
    for (const [pane, entry] of this.recentlyResumedPanes) {
      if (now - entry.at > RECENT_RESUME_BOOT_MS) this.recentlyResumedPanes.delete(pane)
    }

    // GC long-gone agent queues
    for (const [pane, rec] of this.agentFeeds) {
      if (!livePanes.has(pane) && now - rec.lastSeenAliveAt > AGENT_GC_MS) {
        this.agentFeeds.delete(pane)
        this.prevAgentStatus.delete(pane)
      }
    }

    if (sessionMetadataUpdated) {
      this.schedulePersist()
    }
  }

  private seedNewAgent(a: Agent) {
    // Restore unread direct child events. Ordinary discovery seeds stay quiet.
    const openRecent = this.posts
      .filter((p) => p.status === 'open' && p.source === 'explicit' && p.authorPane !== a.pane)
      .filter((p, index) => index < MAX_SEED_POSTS || p.parentPane === a.pane)
    if (openRecent.length === 0) return
    const sub = this.subscriberProfileForAgent(a)
    for (const p of openRecent) {
      if (p.parentPane === a.pane) {
        if (!p.parentRead) this.enqueueForAgent(a.pane, p, 20000, 'urgent', 'child', !p.parentNotified)
        continue
      }
      const explicit = this.explicitTargetFor(p, a.pane, a)
      const score = scorePostHeuristic(this.postView(p), sub)
      if (explicit !== 'none' || score.tier !== 'ignore') {
        this.applyScore(p, a.pane, a, score, {allowNudge: false})
      }
    }
  }

  private deliverIdleNudge(a: Agent, rec: AgentFeedRecord) {
    if (rec.nudgeSending || (rec.nudgeRetryAt ?? 0) > this.now()) return
    this.pruneClosedQueueEntries(rec)
    const discoveryDue = rec.delivery.pendingHint && FP.canDeliverNudge(rec.delivery) &&
      this.now() - rec.lastNudgeAt >= URGENT_NUDGE_COOLDOWN_MS
    const posts: FeedPost[] = []
    for (const e of rec.queue.values()) {
      const post = this.findPost(e.postId)
      if (!post) continue
      // A hook hint or a recent discovery nudge must never swallow a child event.
      const child = post.parentPane === a.pane && !e.followUpReply
      if (child ? post.parentNotified || post.parentRead : !discoveryDue) continue
      if (FP.decideDistributedNudge({
        ownsPane: true, // checked once per agent in onPolled
        isOpen: post.status === 'open' || Boolean(e.followUpReply),
        isExplicitPost: post.source === 'explicit' || Boolean(e.followUpReply),
        isAlreadyNudged: rec.nudged.has(post.id),
        isActionableUrgent: e.urgency === 'urgent' && e.nudgeable,
      })) posts.push(post)
    }
    if (!posts.length) return
    const kind = posts.every(p => p.parentPane === a.pane) ? 'child' : 'urgent'
    const preview = posts.slice(0, 3).map(p => p.title.replace(/[\r\n]/g, ' ').slice(0, 100)).join(' · ')
    const line = `[reflex feed: ${posts.length} ${kind} update${posts.length === 1 ? '' : 's'} — ${preview}. Run \`reflex feed\` to read.]`
    rec.nudgeSending = true
    void this.host.prompt(a.pane, line).catch(() => false).then(ok => {
      rec.nudgeSending = false
      if (!ok) {
        rec.nudgeRetryAt = this.now() + 5000
        return
      }
      rec.delivery = FP.stepAgentDelivery(rec.delivery, 'idle_nudge')
      rec.lastNudgeAt = this.now()
      for (const post of posts) {
        rec.nudged.add(post.id)
        if (post.parentPane === a.pane) post.parentNotified = true
      }
      if (posts.some(p => p.parentPane === a.pane)) this.schedulePersist()
    })
  }

  // ---------------------------------------------------------------------------
  // Cross-Mac peer CRDT feed replication (via hc machine.exec -> feed.sock)
  // ---------------------------------------------------------------------------

  private resolveHostToLocalMachine(remoteHost: string, fallbackPeerName = ''): string {
    const h = normalizeHost(remoteHost)
    if (!h) return fallbackPeerName
    if (this.selfAliases.has(h)) return ''
    for (const p of this.host.peers?.() ?? []) {
      if (normalizeHost(p.host) === h || normalizeHost(p.name) === h) return p.name
    }
    return this.peerAliases.get(h) ?? fallbackPeerName
  }

  private translateMachineTag(machineTag: string, postOriginHost: string, peerName: string, peerHost: string): string {
    const clean = machineTag.trim()
    if (!clean) {
      return this.resolveHostToLocalMachine(postOriginHost || peerHost, peerName)
    }
    return this.resolveHostToLocalMachine(clean, clean)
  }

  private translatePaneTag(pane: string, postOriginHost: string, peerName: string, peerHost: string): string {
    const clean = pane.trim()
    if (!clean || clean === 'user') return clean
    const slash = clean.indexOf('/')
    if (slash < 0) {
      const m = this.resolveHostToLocalMachine(postOriginHost || peerHost, peerName)
      return m ? `${m}/${clean}` : clean
    }
    const pref = clean.slice(0, slash)
    const bare = clean.slice(slash + 1)
    const machine = this.resolveHostToLocalMachine(pref, pref)
    return machine ? machine + '/' + bare : bare
  }

  private translatePostFromPeer(raw: FeedPost, peerName: string, peerHost: string): FeedPost {
    const originHost = normalizeHost(raw.originHost || peerHost)
    const machine = this.translateMachineTag(raw.machine ?? '', originHost, peerName, peerHost)
    const authorPane = this.translatePaneTag(raw.authorPane ?? '', originHost, peerName, peerHost)
    const media: FeedMedia[] = Array.isArray(raw.media)
      ? raw.media.map((m) => ({
          ...m,
          machine: this.translateMachineTag(m.machine ?? '', originHost, peerName, peerHost),
        }))
      : []
    const replies: FeedReply[] = Array.isArray(raw.replies)
      ? raw.replies.map((r) => {
          const replyOriginHost = normalizeHost(r.originHost || peerHost)
          return {
            ...r,
            originHost: replyOriginHost || undefined,
            author: r.author === 'user' ? 'user' : this.translatePaneTag(r.author ?? '', replyOriginHost, peerName, peerHost),
            ...(r.author !== 'user' && (r.authorMachine !== undefined || r.authorCwd)
              ? {authorMachine: this.translateMachineTag(r.authorMachine ?? '', replyOriginHost, peerName, peerHost)}
              : {}),
            ...(Array.isArray(r.deliveredTo)
              ? {deliveredTo: r.deliveredTo.map((p) => this.translatePaneTag(p, peerHost, peerName, peerHost)).filter(Boolean)}
              : {}),
          }
        })
      : []
    return {
      ...raw,
      originHost: originHost || undefined,
      machine,
      authorPane,
      ...(raw.childPane ? {childPane: this.translatePaneTag(raw.childPane, originHost, peerName, peerHost)} : {}),
      ...(raw.parentPane ? {parentPane: this.translatePaneTag(raw.parentPane, originHost, peerName, peerHost)} : {}),
      media,
      replies,
      options: Array.isArray(raw.options) ? raw.options : [],
      mentions: Array.isArray(raw.mentions) ? raw.mentions : [],
      tags: Array.isArray(raw.tags) ? raw.tags : [],
    }
  }

  exportSyncPosts(limit = MAX_SYNC_POSTS): FeedPost[] {
    return [...this.posts]
      .sort((a, b) => Math.max(b.updatedAt, b.userSeenAt ?? 0) - Math.max(a.updatedAt, a.userSeenAt ?? 0))
      .slice(0, limit)
      .map((p) => ({...p, originHost: p.originHost || this.selfHost}))
  }

  private deliverSyncedReplies(post: FeedPost, replies: readonly FeedReply[]) {
    if (replies.length === 0) return
    const agents = this.host.agents()
    const readyFlushPanes = new Map<string, Agent>()
    const resumeBatches = new Map<
      string,
      {target: ReplyRecipientTarget; items: Array<{reply: FeedReply; msg: string; queueReason: string; isPrimary: boolean}>; hasUserSender: boolean}
    >()

    for (const r of replies) {
      const choiceOpt = r.choiceKey ? post.options.find((o) => o.key === r.choiceKey) : undefined
      const choicePrefix = r.choiceKey && choiceOpt ? `[option ${r.choiceKey}: ${choiceOpt.label}] ` : ''
      const msg = this.formatReplyPrompt(post, r, choicePrefix)
      const isUserSender = r.author === 'user'
      const queueReason = isUserSender
        ? r.mediaDisplayPath
          ? `user reply on ${r.mediaIndex && r.mediaCount ? `${r.mediaIndex}/${r.mediaCount} ` : ''}${r.mediaDisplayPath}`
          : 'user reply'
        : `reply from ${r.authorLabel}`

      const recipients = this.resolveReplyRecipients(post, r, agents)
      for (const recipient of recipients) {
        if (!this.ownsTarget(recipient)) continue
        const liveTarget = this.findLiveAgentForTarget(recipient, agents)
        const recentPane = !liveTarget && recipient.pane && this.isRecentlyResumed(recipient.pane) ? recipient.pane : ''
        const liveState: FP.FeedSessionLiveState = liveTarget
          ? Core.isReady(liveTarget.status)
            ? 'ready'
            : 'busy'
          : recentPane
            ? 'busy'
            : 'offline'
        const currentPane = liveTarget?.pane || recentPane || recipient.pane
        const action = FP.decideDirectReplyDelivery({
          isSelf: this.isSameRecipient(r, recipient),
          alreadyDelivered: this.isReplyDeliveredTo(r, currentPane, recipient.isPrimary),
          liveState,
          hasResumableTarget: this.canResumeReply(recipient, isUserSender),
          isUserSender,
          agentAutoResumesInPost: this.recentAgentAutoResumeCount(post.id),
        })

        if (action === 'prompt' && liveTarget) {
          if (recipient.isPostAuthor && liveTarget.pane !== post.authorPane) {
            this.rebindAuthorPane(post, post.authorPane, liveTarget.pane, liveTarget.session || post.authorSession, false)
          }
          this.queueDirectReply(liveTarget.pane, post, r, msg, queueReason, recipient.isPrimary)
          readyFlushPanes.set(liveTarget.pane, liveTarget)
        } else if (action === 'queue_direct') {
          const paneTarget = liveTarget?.pane || recentPane || recipient.pane
          if (paneTarget) {
            this.queueDirectReply(paneTarget, post, r, msg, queueReason, recipient.isPrimary)
          }
        } else if (action === 'resume') {
          const key = this.resumeKeyForTarget(post, recipient)
          const batch = resumeBatches.get(key)
          if (batch) {
            batch.items.push({reply: r, msg, queueReason, isPrimary: recipient.isPrimary})
            if (isUserSender) batch.hasUserSender = true
          } else {
            resumeBatches.set(key, {
              target: recipient,
              items: [{reply: r, msg, queueReason, isPrimary: recipient.isPrimary}],
              hasUserSender: isUserSender,
            })
          }
        }
      }
    }

    // Flush ready local recipients synchronously so they receive the direct reply payload immediately.
    for (const [pane, agent] of readyFlushPanes) {
      const rec = this.agentFeeds.get(pane)
      if (rec) this.flushPendingReplies(agent, rec)
    }

    // Auto-resume offline owned recipients with coalesced direct reply payloads.
    for (const batch of resumeBatches.values()) {
      const combinedMsg = batch.items.map((x) => x.msg).join('\n')
      void this.runCoalescedResumeForTarget(post, batch.target, combinedMsg).then(({res, joinedExisting}) => {
        if (!res.ok) return
        const rec = this.ensureAgentFeed(res.pane)
        if (!joinedExisting) {
          if (!batch.hasUserSender) this.recordAgentAutoResume(post.id)
          for (const item of batch.items) {
            this.markReplyDelivered(item.reply, res.pane, item.isPrimary)
            rec.pendingReplies.delete(item.reply.id)
          }
          rec.queue.delete(post.id)
          rec.nudged.add(post.id)
          rec.delivery = FP.stepAgentDelivery(rec.delivery, 'new_turn')
          this.bumpRev(true)
        } else {
          for (const item of batch.items) {
            this.queueDirectReply(res.pane, post, item.reply, item.msg, item.queueReason, item.isPrimary)
          }
        }
      })
    }
  }

  mergeRemoteSync(payload: {
    fromHost?: string
    fromName?: string
    toName?: string
    posts?: FeedPost[]
    prefs?: Partial<FeedPrefs>
  }): {changed: boolean; added: number; updated: number; closed: number} {
    const toName = normalizeHost(payload.toName)
    if (toName) this.selfAliases.add(toName)
    const peerHost = normalizeHost(payload.fromHost)
    const peerName =
      payload.fromName?.trim() ||
      this.resolveHostToLocalMachine(peerHost, '') ||
      peerHost

    let changed = false
    // An incoming push may arrive before our first pull identifies the peer
    // by its local hc name. Repair cached addresses even at equal revisions.
    if (peerHost && payload.fromName && this.peerAliases.get(peerHost) !== peerName) {
      this.peerAliases.set(peerHost, peerName)
      for (const post of this.posts) {
        if (post.childPane && normalizeHost(paneMachine(post.childPane)) === peerHost) {
          post.childPane = peerName + post.childPane.slice(post.childPane.indexOf('/'))
        }
        if (post.parentPane && normalizeHost(paneMachine(post.parentPane)) === peerHost) {
          post.parentPane = peerName + post.parentPane.slice(post.parentPane.indexOf('/'))
          changed = true
        }
        if (normalizeHost(post.machine) === peerHost && post.machine !== peerName) {
          post.machine = peerName
          changed = true
        }
        if (normalizeHost(paneMachine(post.authorPane)) === peerHost && !post.authorPane.startsWith(peerName + '/')) {
          post.authorPane = peerName + post.authorPane.slice(post.authorPane.indexOf('/'))
          changed = true
        }
      }
    }
    let added = 0
    let updated = 0
    let closed = 0
    const newOpenPosts: FeedPost[] = []
    const closedIds: string[] = []
    const now = this.now()

    const incoming = Array.isArray(payload.posts) ? payload.posts : []
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) continue
      const remote = this.translatePostFromPeer(raw, peerName, peerHost)
      if (obsoleteChildNotice(remote)) continue
      const local = this.findPost(remote.id)
      if (!local) {
        this.posts.push(remote)
        if (remote.status === 'open') newOpenPosts.push(remote)
        const freshReplies = remote.replies.filter((r) => now - r.at < 15 * 60_000)
        if (freshReplies.length > 0) this.deliverSyncedReplies(remote, freshReplies)
        added++
        changed = true
        continue
      }

      const timeOrder: FP.SyncTimeOrder =
        remote.updatedAt > local.updatedAt ? 'newer' : remote.updatedAt < local.updatedAt ? 'older' : 'equal'
      const mergeDec = FP.decideFeedSyncMerge({
        localStatus: local.status,
        remoteStatus: remote.status,
        timeOrder,
      })

      if (mergeDec.takeRemote && (mergeDec.status !== local.status || remote.updatedAt > local.updatedAt)) {
        const wasOpen = local.status === 'open'
        local.status = mergeDec.status
        local.updatedAt = Math.max(local.updatedAt, remote.updatedAt)
        if (remote.resolvedAt) local.resolvedAt = remote.resolvedAt
        if (remote.resolvedBy) local.resolvedBy = remote.resolvedBy
        if (remote.supersededBy) local.supersededBy = remote.supersededBy
        if (wasOpen && local.status !== 'open') {
          closedIds.push(local.id)
          closed++
        }
        updated++
        changed = true
      }

      // The originating Mac can recover a terminal fallback after it synced.
      if ((local.authorKind === 'agy' ? remote.agyMarkdown : remote.codexMarkdown) && needsMarkdownRepair(local) && local.turnSig && local.turnSig === remote.turnSig &&
          remote.originHost === local.originHost && (!local.authorSession || local.authorSession === remote.authorSession)) {
        local.title = remote.title
        local.body = remote.body
        if (local.authorKind === 'agy') local.agyMarkdown = true
        else local.codexMarkdown = true
        changed = true
      }

      // Adopt discovered authorSession and newer resumed authorPane across peer Macs
      if (!local.authorSession && remote.authorSession) {
        local.authorSession = remote.authorSession
        changed = true
      }
      if (remote.authorPane && remote.authorPane !== local.authorPane && (remote.resumedAt ?? 0) > (local.resumedAt ?? 0)) {
        local.authorPane = remote.authorPane
        local.resumedAt = remote.resumedAt
        local.updatedAt = Math.max(local.updatedAt, remote.updatedAt)
        changed = true
      }

      // Merge acknowledgments independently of the shared task lifecycle.
      if (remote.userSeenAt !== undefined) {
        const ids = new Set(local.userSeenReplies)
        for (const id of remote.userSeenReplies ?? []) ids.add(id)
        if (local.userSeenAt === undefined || remote.userSeenAt > local.userSeenAt || ids.size > (local.userSeenReplies?.length ?? 0)) {
          local.userSeenAt = Math.max(local.userSeenAt ?? 0, remote.userSeenAt)
          local.userSeenReplies = [...ids]
          changed = true
          updated++
        }
      }

      // Snooze LWW while open
      if (local.status === 'open' && (remote.snoozedUntil ?? 0) > (local.snoozedUntil ?? 0)) {
        local.snoozedUntil = remote.snoozedUntil
        local.updatedAt = Math.max(local.updatedAt, remote.updatedAt)
        changed = true
      }

      // Replies set-union by reply id (preserves every reply from any Mac and merges delivery receipts)
      if (remote.replies.length > 0) {
        const haveById = new Map(local.replies.map((r) => [r.id, r]))
        const newlyAddedFreshReplies: FeedReply[] = []
        let addedReply = false
        for (const r of remote.replies) {
          if (!r.id) continue
          const existing = haveById.get(r.id)
          if (existing) {
            if (r.delivered && !existing.delivered) {
              existing.delivered = true
              changed = true
            }
            if (Array.isArray(r.deliveredTo) && r.deliveredTo.length > 0) {
              const merged = new Set(existing.deliveredTo ?? [])
              let addedReceipt = false
              for (const p of r.deliveredTo) {
                if (p && !merged.has(p)) {
                  merged.add(p)
                  addedReceipt = true
                }
              }
              if (addedReceipt) {
                existing.deliveredTo = [...merged]
                changed = true
              }
            }
            // Drop any local pending direct reply that was already delivered on another peer.
            for (const [pane, rec] of this.agentFeeds) {
              const pending = rec.pendingReplies.get(existing.id)
              if (pending && this.isReplyDeliveredTo(existing, pane, pending.isPrimary)) {
                rec.pendingReplies.delete(existing.id)
              }
            }
            continue
          }
          local.replies.push(r)
          haveById.set(r.id, r)
          addedReply = true
          if (now - r.at < 15 * 60_000) {
            newlyAddedFreshReplies.push(r)
          }
        }
        if (addedReply) {
          local.replies.sort((a, b) => a.at - b.at)
          if (local.replies.length > FP.MAX_FEED_REPLIES) {
            local.replies = local.replies.slice(-FP.MAX_FEED_REPLIES)
          }
          local.updatedAt = Math.max(local.updatedAt, remote.updatedAt)
          changed = true

          // Deliver, queue direct, or auto-resume owned local recipients for BOTH user and agent replies!
          if (newlyAddedFreshReplies.length > 0) {
            newlyAddedFreshReplies.sort((a, b) => a.at - b.at)
            this.deliverSyncedReplies(local, newlyAddedFreshReplies)
          }
        }
      }
    }

    // Merge user taste preferences (set union of examples)
    if (payload.prefs && typeof payload.prefs === 'object') {
      if (!this.prefs.rules && typeof payload.prefs.rules === 'string' && payload.prefs.rules.trim()) {
        this.prefs.rules = payload.prefs.rules.trim().slice(0, 1200)
        changed = true
      }
      for (const ex of Array.isArray(payload.prefs.likedExamples) ? payload.prefs.likedExamples : []) {
        if (typeof ex === 'string' && ex && !this.prefs.likedExamples.includes(ex)) {
          this.recordPreference('liked', ex)
          changed = true
        }
      }
      for (const ex of Array.isArray(payload.prefs.dismissedExamples) ? payload.prefs.dismissedExamples : []) {
        if (typeof ex === 'string' && ex && !this.prefs.dismissedExamples.includes(ex)) {
          this.recordPreference('dismissed', ex)
          changed = true
        }
      }
    }

    if (closedIds.length > 0) {
      for (const rec of this.agentFeeds.values()) {
        this.pruneClosedQueueEntries(rec)
      }
    }

    if (changed) {
      this.posts.sort((a, b) => b.at - a.at)
      if (this.posts.length > FP.MAX_FEED_POSTS) {
        this.posts = this.posts.slice(0, FP.MAX_FEED_POSTS)
      }
      // propagate = false: never echo a received sync straight back in a loop!
      this.bumpRev(false)
    }

    // Route newly received open posts to THIS Mac's local owned agents & user
    // (so cross-Mac @mentions like mini -> @air/t145 notify t145 natively on air!).
    // Never re-score `user` on peer Macs (the originating Mac already scored it),
    // and only invoke the decision model for fresh non-direct posts when this Mac
    // actually has local owned non-author agents to evaluate (zero wasted calls!).
    if (newOpenPosts.length > 0) {
      const now = this.now()
      const ownedAgents = this.host.agents().filter((a) => this.ownsPane(a.pane))
      for (const p of newOpenPosts) {
        this.applyDeterministicAndHeuristicRouting(p, ownedAgents, true)
        if (
          this.host.enableDecisionModel !== false &&
          !hasDirectExplicitTargets(p) &&
          now - p.at < SYNC_SCORE_FRESH_MS &&
          ownedAgents.some((a) => a.pane !== p.authorPane && this.explicitTargetFor(p, a.pane, a) !== 'direct')
        ) {
          void this.scorePostWithDecisionModel(p, {
            includeUser: false,
            candidateAgents: ownedAgents,
            propagate: false,
          }).catch(() => {})
        }
      }
    }

    return {changed, added, updated, closed}
  }

  private handlePeerSyncRequest(req: Record<string, unknown>): Record<string, unknown> {
    const res = this.mergeRemoteSync({
      fromHost: typeof req.fromHost === 'string' ? req.fromHost : '',
      fromName: typeof req.fromName === 'string' ? req.fromName : '',
      toName: typeof req.toName === 'string' ? req.toName : '',
      posts: Array.isArray(req.posts) ? (req.posts as FeedPost[]) : [],
      prefs: req.prefs && typeof req.prefs === 'object' ? (req.prefs as Partial<FeedPrefs>) : undefined,
    })
    return {
      ok: true,
      host: this.selfHost,
      rev: this.rev,
      ...res,
      posts: this.exportSyncPosts(),
      prefs: this.prefs,
    }
  }

  schedulePeerSync() {
    if (!this.host.syncPeer) return
    if (this.pendingPeerSync) return
    this.pendingPeerSync = setTimeout(() => {
      this.pendingPeerSync = null
      void this.syncWithPeers().catch(() => {})
    }, PEER_SYNC_DEBOUNCE_MS)
  }

  async syncWithPeers(): Promise<void> {
    if (!this.host.syncPeer || !this.host.peers) return
    const peers = this.host.peers().filter((p) => p.state === 'connected' && !p.temporary && p.name)
    if (peers.length === 0) return

    const posts = this.exportSyncPosts()
    await Promise.all(
      peers.map(async (peer) => {
        if (this.inFlightPeerSync.has(peer.name)) return
        this.inFlightPeerSync.add(peer.name)
        try {
          const reqPayload = JSON.stringify({
            op: 'sync',
            fromHost: this.selfHost,
            toName: peer.name,
            posts,
            prefs: this.prefs,
          })
          const raw = await this.host.syncPeer!(peer.name, reqPayload)
          if (!raw) return
          const resp = JSON.parse(raw) as Record<string, unknown>
          if (!resp || resp.ok !== true) return
          this.mergeRemoteSync({
            fromHost: typeof resp.host === 'string' ? resp.host : peer.host,
            fromName: peer.name,
            posts: Array.isArray(resp.posts) ? (resp.posts as FeedPost[]) : [],
            prefs: resp.prefs && typeof resp.prefs === 'object' ? (resp.prefs as Partial<FeedPrefs>) : undefined,
          })
        } catch {
          // Peer offline, sleeping, or on an older reflexd without op=sync: silently ignore.
        } finally {
          this.inFlightPeerSync.delete(peer.name)
        }
      }),
    )
  }

  // Read once per session for all cards awaiting metadata. A terminal can
  // outlive its agent, so require both the same session and matching content.
  private repairMarkdown(a: Agent, sid: string) {
    const now = this.now()
    const pending = this.posts.filter(p => !p.machine && p.authorKind === a.kind && p.authorPane === a.pane && p.authorSession === sid &&
      (p.authorProfile ?? '') === a.profile && needsMarkdownRepair(p) && (this.repairAfter.get(p) ?? 0) <= now)
    if (!pending.length) return
    // One extra read if the writer is still flushing a just-finished turn.
    for (const p of pending) {
      const retry = !this.repairAfter.has(p) && now - p.at < 10_000
      this.repairAfter.set(p, retry ? now + 5000 : Infinity)
    }
    const completions = a.kind === 'agy' ? agyCompletions : codexCompletions
    void completions(this.host.home, a.profile, sid).then(answers => {
      for (const p of pending) {
        if (p.authorSession !== sid || !needsMarkdownRepair(p) || !this.posts.includes(p)) continue
        const at = p.codexFallbackAt ?? p.at
        // Break at hyphens where agy wraps long branch names across cells.
        const comparable = (text: string) => a.kind === 'agy' ? text.replace(/[-/]/g, ' ') : text
        const matches = answers.filter(r => r.at >= at - 30_000 && r.at <= at + 5000 &&
          FP.tokenizeFeedText(r.body).length >= 4 && FP.tokenOverlapRatio(comparable(p.body), comparable(r.body)) >= 0.8)
        if (matches.length !== 1) continue
        p.body = matches[0]!.body.slice(0, 16_000)
        p.title = summarizeTurnTitle(p.body, p.project, p.kind, p.media)
        if (a.kind === 'agy') p.agyMarkdown = true
        else p.codexMarkdown = true
        p.updatedAt = Math.max(p.updatedAt + 1, this.now())
        this.bumpRev()
      }
    }).catch(() => {})
  }

  private async maybePassiveExtract(a: Agent): Promise<void> {
    if (this.inFlightPassive.has(a.pane)) return
    const rec = this.ensureAgentFeed(a.pane)
    const now = this.now()
    const hasRecentExplicitPost = now - rec.lastExplicitPostAt < EXPLICIT_PASSIVE_SUPPRESS_MS

    // Skip turns that were purely reacting to a reflex feed nudge/check.
    if (/For You feed is clear\.|This alert still shows nothing for me to read/i.test(a.screen.slice(-900))) {
      return
    }
    if (hasRecentExplicitPost) return
    this.inFlightPassive.add(a.pane)
    try {
      const machine = paneMachine(a.pane)
      let session = a.session || this.host.sessionForPane?.(a.pane) || ''
      let markdown: string | null = null
      if ((!machine && a.kind === 'codex') || (a.kind === 'amp' && (!machine || this.host.remoteExec))) {
        // The idle notification can beat the hook or the JSONL flush.
        for (const delay of [0, 150, 450]) {
          if (delay) {
            await Bun.sleep(delay)
            const live = this.host.agents().find(x => x.pane === a.pane)
            if (!live || live.kind !== a.kind || live.profile !== a.profile || !Core.isReady(live.status)) break
            session ||= live.session || this.host.sessionForPane?.(a.pane) || ''
          }
          if (session) markdown = a.kind === 'amp'
            ? await readAmpFinalAnswer(this.host.home, a.profile, session, a.pane, now, this.host.remoteExec).catch(() => null)
            : await readCodexFinalAnswer(this.host.home, a.profile, session, now).catch(() => null)
          if (markdown) break
        }
      } else if (!machine && session && a.kind === 'agy') {
        const [answer] = await agyCompletions(this.host.home, a.profile, session, true).catch(() => [])
        if (answer && Math.abs(now - answer.at) <= 120_000) markdown = answer.body
      } else if (!machine && session && (a.kind === 'pi' || a.kind === 'pi-fabric')) {
        markdown = await readPiFinalAnswer(this.host.home, a.kind, a.profile, session, a.cwd, now).catch(() => null)
      }
      // An explicit post can arrive while waiting for the transcript to flush.
      if (this.now() - rec.lastExplicitPostAt < EXPLICIT_PASSIVE_SUPPRESS_MS) return
      // A terminal can include private tool output. Only publish Amp's final text.
      if (a.kind === 'amp') {
        const live = this.host.agents().find(x => x.pane === a.pane)
        if (!markdown || !live || live.kind !== 'amp' || live.profile !== a.profile ||
            (live.session || this.host.sessionForPane?.(a.pane)) !== session || !Core.isReady(live.status)) return
      }
      const turnText = markdown ?? (a.kind === 'codex' ? codexScreenAnswer(a.screen) : cleanTurnBody(a.screen))
      if (turnText.length < 28) return
      const sig = hashSig(`${a.pane}|${turnText.slice(-600)}`)
      if (sig === rec.lastTurnSig) return

      const project = projectNameForCwd(a.cwd, machine)
      const rawMedia = FP.extractMediaPaths(turnText, a.cwd, machine, [], this.host.home)
      const media = filterExtractedMedia(rawMedia, [], a.cwd, machine, this.host.home)

      const existingOpen = this.posts.filter(
        (p) => p.status === 'open' && (p.authorPane === a.pane || (project && p.project === project && now - p.at < 30 * 60_000)),
      )
      const mediaPaths = media.map((m) => m.path)
      const tokenDuplicate = existingOpen.some((p) =>
        FP.isContentDuplicate(`${p.title}\n${p.body}`, turnText, p.media.map((m) => m.path), mediaPaths),
      )

      let judgments = passiveHeuristicJudgments(turnText, media, tokenDuplicate)
      // Cheap local pre-filter + per-pane cooldown: never burn Decisions API calls
      // on routine finished turns ("Tests passed", "Watcher re-armed", etc.) that
      // have zero media, zero questions, and zero heuristic decision/review/signal cues.
      const hasVisualMedia = media.some((m) => m.kind !== 'file')
      const hasPlausibleSignal =
        hasVisualMedia ||
        judgments.pDecision >= 4000 ||
        judgments.pReview >= 4000 ||
        judgments.pSignal >= 4000 ||
        turnText.includes('?')
      const withinCooldown = !hasVisualMedia && now - rec.lastPassiveDecideAt < PASSIVE_DECIDE_COOLDOWN_MS

      if (!tokenDuplicate && hasPlausibleSignal && !withinCooldown && this.host.enableDecisionModel !== false) {
        rec.lastPassiveDecideAt = now
        const reqLine = buildPassiveExtractRequest(
          a,
          project,
          machine,
          turnText,
          media,
          existingOpen.map((p) => ({id: p.id, kind: p.kind, title: p.title, body: p.body})),
          this.host.decisionOpts?.(),
        )
        const out = await this.host.callDecision(reqLine, 1048576, DECISION_TIMEOUT_MS).catch(() => '')
        if (out) {
          const parsed = parsePassiveExtractResponse(out)
          if (parsed.ok) judgments = parsed.judgments
        }
      }

      rec.lastTurnSig = sig
      const decision = FP.decidePassivePost({
        hasRecentExplicitPost: this.now() - rec.lastExplicitPostAt < EXPLICIT_PASSIVE_SUPPRESS_MS,
        sameTurnSig: false,
        alreadyCoveredByOpenPost: tokenDuplicate || judgments.pCovered >= FP.PASSIVE_COVERED_MIN_BP,
        hasDecisionForUser: judgments.pDecision >= FP.PASSIVE_DECISION_MIN_BP,
        hasArtifactReview: judgments.pReview >= FP.PASSIVE_REVIEW_MIN_BP,
        hasCrossAgentSignal: judgments.pSignal >= FP.PASSIVE_SIGNAL_MIN_BP,
      })

      if (!decision.create) return

      // Terminal clipping removes short first lines and can orphan table rows.
      const cleanedBody = markdown ? markdown.slice(0, 16_000) : clipTurnBodyTail(turnText, 1600)
      await this.createPost({
        title: summarizeTurnTitle(cleanedBody || turnText, project, decision.kind, media),
        body: cleanedBody,
        kind: decision.kind,
        source: 'passive',
        authorPane: a.pane,
        authorName: a.name,
        authorKind: a.kind,
        authorProfile: a.profile || undefined,
        authorSession: session || undefined,
        cwd: a.cwd,
        machine,
        mentions: decision.forUser ? ['user'] : [],
        turnSig: sig,
        codexFallbackAt: !machine && a.kind === 'codex' && !markdown ? now : undefined,
      })
    } finally {
      this.inFlightPassive.delete(a.pane)
    }
  }

  // Requirement #5: Auto-resolve open For You items when user answers directly in terminal.
  onUserSentToPane(pane: string, userMessage: string) {
    if (!pane) return
    const rec = this.agentFeeds.get(pane)
    if (rec) rec.delivery = FP.stepAgentDelivery(rec.delivery, 'new_turn')
    const trimmed = userMessage.trim()
    // Ignore empty input, slash commands (/compact, /clear, /status), and single-char non-digits.
    if (!trimmed || trimmed.startsWith('/') || (trimmed.length < 2 && !/^[1-9]$/.test(trimmed))) return

    const agents = this.host.agents()
    const agent = agents.find((a) => a.pane === pane)
    const project = agent?.cwd ? projectNameForCwd(agent.cwd, paneMachine(pane)) : ''

    const openForPane = this.posts.filter(
      (p) =>
        p.status === 'open' &&
        p.userUrgency !== 'ignore' &&
        (p.authorPane === pane || (project && p.project === project && p.authorPane && p.authorPane === agent?.parent)),
    )
    if (openForPane.length === 0) return

    // Fast deterministic check: if user message explicitly references a post ID,
    // resolve it immediately with zero Decisions API calls.
    const directIds = openForPane.filter((p) => trimmed.includes(p.id)).map((p) => p.id)
    if (directIds.length > 0) {
      const now = this.now()
      for (const id of directIds) {
        const p = this.findPost(id)
        if (!p || p.status !== 'open') continue
        p.status = 'resolved'
        p.resolvedAt = now
        p.resolvedBy = 'terminal'
        p.updatedAt = now
        p.replies.push({
          id: `r_${now}_${p.replies.length + 1}`,
          at: now,
          author: 'user',
          authorLabel: 'You (terminal)',
          body: trimmed.slice(0, 600),
          via: 'terminal',
        })
      }
      this.bumpRev()
      return
    }

    if (this.inFlightResolve.has(pane)) return
    this.inFlightResolve.add(pane)
    void (async () => {
      try {
        let resolvedIds: string[] = []
        if (this.host.enableDecisionModel !== false) {
          const {line, keyToPostId} = buildResolutionCheckRequest(
            trimmed,
            openForPane.slice(0, 8).map((p) => ({id: p.id, kind: p.kind, title: p.title, body: p.body})),
            this.host.decisionOpts?.(),
          )
          const out = await this.host.callDecision(line, 1048576, DECISION_TIMEOUT_MS).catch(() => '')
          if (out) resolvedIds = parseResolutionCheckResponse(out, keyToPostId)
        } else {
          // Deterministic fallback when decision model is disabled in tests/offline mode:
          // resolve if user message explicitly references post id or has strong token overlap.
          for (const p of openForPane.slice(0, 8)) {
            if (trimmed.includes(p.id) || FP.tokenOverlapRatio(trimmed, `${p.title}\n${p.body}`) >= 0.45) {
              resolvedIds.push(p.id)
            }
          }
        }
        const now = this.now()
        let changed = false
        for (const id of resolvedIds) {
          const p = this.findPost(id)
          if (!p || p.status !== 'open') continue
          p.status = 'resolved'
          p.resolvedAt = now
          p.resolvedBy = 'terminal'
          p.updatedAt = now
          p.replies.push({
            id: `r_${now}_${p.replies.length + 1}`,
            at: now,
            author: 'user',
            authorLabel: 'You (terminal)',
            body: trimmed.slice(0, 600),
            via: 'terminal',
          })
          changed = true
        }
        if (changed) this.bumpRev()
      } finally {
        this.inFlightResolve.delete(pane)
      }
    })()
  }

  // ---------------------------------------------------------------------------
  // Media access gate for GET /api/media?path=...&machine=...
  // ---------------------------------------------------------------------------

  isMediaPathAllowed(rawPath: string, machine = ''): {ok: true; resolved: string; mime: string} | {ok: false; reason: string} {
    const p = rawPath.trim()
    if (!p || p.includes('\0')) return {ok: false, reason: 'invalid path'}
    const norm = posix.normalize(p)
    if (!norm.startsWith('/') || norm.includes('/../') || norm.endsWith('/..')) {
      return {ok: false, reason: 'absolute normalized path required'}
    }
    const lower = norm.toLowerCase()
    if (lower.includes('/.ssh/') || lower.includes('/keychains/') || lower.endsWith('/.env') || lower.includes('/.gnupg/')) {
      return {ok: false, reason: 'protected path denied'}
    }
    const cls = FP.classifyMediaExt(norm)
    const readableDoc = FP.isReadableTextExt(norm)
    if (!cls || (cls.kind !== 'image' && cls.kind !== 'video' && cls.kind !== 'audio' && !readableDoc)) {
      return {ok: false, reason: 'only image, video, audio, and markdown/text artifacts are served'}
    }
    const contentType = readableDoc ? `${cls.mime}; charset=utf-8` : cls.mime
    // Allowed if explicitly referenced by any feed post (or reply image) OR inside an active agent cwd / ~/VCS / /tmp.
    const referenced = this.posts.some(
      (post) =>
        post.media.some((m) => m.path === norm && m.machine === machine) ||
        (post.machine === machine && post.replies.some((r) => Array.isArray(r.images) && r.images.includes(norm))),
    )
    if (referenced) return {ok: true, resolved: norm, mime: contentType}
    const home = this.host.home.replace(/\/+$/, '')
    const underTmp = norm.startsWith('/tmp/') || norm.startsWith('/private/tmp/') || norm.startsWith('/var/folders/')
    const underVcs = Boolean(home) && norm.startsWith(`${home}/VCS/`)
    const underAgentCwd = this.host.agents().some((a) => {
      if (!a.cwd) return false
      const c = a.cwd.replace(/\/+$/, '')
      return paneMachine(a.pane) === machine && (norm === c || norm.startsWith(`${c}/`))
    })
    if (underTmp || underVcs || underAgentCwd) {
      return {ok: true, resolved: norm, mime: contentType}
    }
    return {ok: false, reason: 'media path outside active workspaces and feed'}
  }
}
