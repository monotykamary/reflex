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
import {basename, dirname, join, posix} from 'node:path'
import {createHash} from 'node:crypto'
import * as Core from './core.ts'
import {
  buildFeedScoreRequest,
  buildPassiveExtractRequest,
  buildResolutionCheckRequest,
  type FeedPostView,
  type FeedSubscriberProfile,
  parseFeedScoreResponse,
  parsePassiveExtractResponse,
  parseResolutionCheckResponse,
  passiveHeuristicJudgments,
  scorePostHeuristic,
  type SubscriberScore,
  summarizeTurnTitle,
} from './feed-decision.ts'
import * as FP from './feed-policy.ts'
import type {AgentDeliveryState, ExplicitTarget, FeedKind, FeedMedia, FeedPostStatus, FeedUrgency} from './feed-policy.ts'
import {paneMachine} from './folders.ts'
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
  body: string
  choiceKey?: string
  via: 'ui' | 'cli' | 'terminal' | 'agent'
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
  authorName: string
  authorKind: string
  authorProfile?: string
  cwd: string
  project: string
  machine: string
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
  snoozedUntil?: number
  resolvedAt?: number
  resolvedBy?: string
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
}

type AgentFeedRecord = {
  pane: string
  queue: Map<string, AgentQueueEntry>
  seen: Set<string>
  delivery: AgentDeliveryState
  brief: string
  seeded: boolean
  lastNudgeAt: number
  lastSeenAliveAt: number
  lastExplicitPostAt: number
  lastTurnSig: string
}

type PersistedFeed = {
  version: 1
  nextSeq: number
  posts: FeedPost[]
  prefs: FeedPrefs
}

export type FeedHost = {
  home: string
  data: string
  agents: () => Agent[]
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
  authorPane?: string
  authorName?: string
  authorKind?: string
  authorProfile?: string
  cwd?: string
  machine?: string
  mentions?: string[]
  tags?: string[]
  media?: string[]
  options?: Array<string | {key?: string; label: string; detail?: string}>
  threadId?: string
  supersedes?: string
  turnSig?: string
}

const VALID_KINDS = new Set<FeedKind>(['decision', 'review', 'blocker', 'discovery', 'update', 'question'])
const EXPLICIT_PASSIVE_SUPPRESS_MS = 120_000
const IDLE_NUDGE_COOLDOWN_MS = 45_000
const URGENT_NUDGE_COOLDOWN_MS = 15_000
const AGENT_GC_MS = 10 * 60_000
const MAX_DECISION_BATCH = 18
const MAX_SEED_POSTS = 20
const MAX_PREF_EXAMPLES = 12
const DECISION_TIMEOUT_MS = 12_000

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

function cleanTurnBody(screen: string): string {
  const rawLines = screen.split('\n')
  const out: string[] = []
  for (const raw of rawLines) {
    const t = raw.trim()
    if (!t) continue
    if (/^[─━═\-_│┃╭╮╰╯┌┐└┘├┤┬┴┼\s]+$/.test(t)) continue
    if (/^[❯>›$]\s*$/.test(t)) continue
    if (/^(?:[*✻✽✶✳✢·⏵⎿]\s*\S+\s+for\s+\d|esc to interrupt|\? for shortcuts|⏵⏵|bypass permissions|accept edits|auto mode on)/i.test(t)) {
      continue
    }
    out.push(raw.trimEnd())
  }
  return out.slice(-28).join('\n').trim()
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
  private server: Server | null = null
  private nextSeq = 1
  private rev = 1
  private posts: FeedPost[] = []
  private prefs: FeedPrefs = {rules: '', likedExamples: [], dismissedExamples: []}
  private agentFeeds = new Map<string, AgentFeedRecord>()
  private prevAgentStatus = new Map<string, Agent['status']>()
  private inFlightPassive = new Set<string>()
  private inFlightResolve = new Set<string>()
  private pendingPersist: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly host: FeedHost) {
    this.sockPath = join(host.data, 'feed.sock')
    this.storePath = join(host.data, 'feed.json')
    this.load()
  }

  private now(): number {
    return this.host.now ? this.host.now() : Date.now()
  }

  private bumpRev() {
    this.rev++
    this.schedulePersist()
    this.host.republish?.()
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
      if (Array.isArray(raw.posts)) {
        this.posts = raw.posts.slice(0, FP.MAX_FEED_POSTS)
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

  async handleSocketRequest(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    const op = typeof req.op === 'string' ? req.op : ''
    const pane = typeof req.pane === 'string' ? req.pane.trim() : ''
    switch (op) {
      case 'post': {
        const post = await this.createPost({
          title: String(req.title ?? ''),
          body: typeof req.body === 'string' ? req.body : '',
          kind: typeof req.kind === 'string' ? req.kind : undefined,
          source: 'explicit',
          authorPane: pane,
          authorName: typeof req.authorName === 'string' ? req.authorName : undefined,
          authorKind: typeof req.authorKind === 'string' ? req.authorKind : undefined,
          authorProfile: typeof req.authorProfile === 'string' ? req.authorProfile : undefined,
          cwd: typeof req.cwd === 'string' ? req.cwd : undefined,
          machine: typeof req.machine === 'string' ? req.machine : undefined,
          mentions: Array.isArray(req.mentions) ? req.mentions.map(String) : undefined,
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
      case 'reply': {
        const id = typeof req.id === 'string' ? req.id.trim() : ''
        const body = typeof req.body === 'string' ? req.body : ''
        const choiceKey = typeof req.choiceKey === 'string' ? req.choiceKey : undefined
        const author = typeof req.author === 'string' && req.author.trim() ? req.author.trim() : pane || 'user'
        const resolve = req.resolve === undefined ? author === 'user' : Boolean(req.resolve)
        const res = await this.replyToPost(id, {
          author,
          body,
          choiceKey,
          resolve,
          via: author === 'user' ? 'cli' : 'agent',
        })
        return res.ok ? {ok: true, post: res.post, delivered: res.delivered} : {ok: false, error: res.error}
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
      default:
        return {ok: false, error: `unknown feed op: ${op}`}
    }
  }

  // ---------------------------------------------------------------------------
  // State summaries & UI snapshots
  // ---------------------------------------------------------------------------

  summary(): {rev: number; open: number; urgent: number} {
    const now = this.now()
    let open = 0
    let urgent = 0
    for (const p of this.posts) {
      if (p.status !== 'open') continue
      if (p.snoozedUntil && p.snoozedUntil > now) continue
      if (p.userUrgency === 'ignore') continue
      open++
      if (p.userUrgency === 'urgent') urgent++
    }
    return {rev: this.rev, open, urgent}
  }

  userFeedSnapshot(opts: {limit?: number; project?: string; includeClosed?: boolean} = {}) {
    const now = this.now()
    const limit = opts.limit ?? 80
    const proj = (opts.project ?? '').toLowerCase()
    const matchProj = (p: FeedPost) => !proj || p.project.toLowerCase() === proj

    const openForYou = this.posts
      .filter((p) => p.status === 'open' && p.userUrgency !== 'ignore' && (!p.snoozedUntil || p.snoozedUntil <= now) && matchProj(p))
      .sort((a, b) => {
        const uDiff = (b.userUrgency === 'urgent' ? 1 : 0) - (a.userUrgency === 'urgent' ? 1 : 0)
        if (uDiff !== 0) return uDiff
        if (Math.abs(b.userScore - a.userScore) >= 1500) return b.userScore - a.userScore
        return b.updatedAt - a.updatedAt
      })

    const allOpen = this.posts
      .filter((p) => p.status === 'open' && matchProj(p))
      .sort((a, b) => b.updatedAt - a.updatedAt)

    const resolved = this.posts
      .filter((p) => p.status !== 'open' && matchProj(p))
      .sort((a, b) => (b.resolvedAt ?? b.updatedAt) - (a.resolvedAt ?? a.updatedAt))

    const projects = [...new Set(this.posts.map((p) => p.project).filter(Boolean))].sort()

    return {
      ...this.summary(),
      projects,
      prefs: this.prefs,
      forYou: openForYou.slice(0, limit),
      all: (opts.includeClosed ? this.posts.filter(matchProj) : allOpen).slice(0, limit),
      resolved: resolved.slice(0, Math.min(40, limit)),
    }
  }

  allPostsSnapshot(opts: {limit?: number; project?: string; includeClosed?: boolean} = {}) {
    const limit = opts.limit ?? 50
    const proj = (opts.project ?? '').toLowerCase()
    const list = this.posts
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

  async createPost(input: CreatePostInput): Promise<FeedPost> {
    const now = this.now()
    const agents = this.host.agents()
    const authorAgent = input.authorPane ? agents.find((a) => a.pane === input.authorPane) : undefined
    const authorPane = input.authorPane ?? ''
    const cwd = input.cwd || authorAgent?.cwd || ''
    const machine = input.machine !== undefined ? input.machine : authorPane ? paneMachine(authorPane) : ''
    const project = cwd ? basename(cwd.replace(/\/+$/, '')) : ''
    const authorName = input.authorName || authorAgent?.name || (authorPane ? authorPane : 'user')
    const authorKind = input.authorKind || authorAgent?.kind || (authorPane ? 'agent' : 'user')
    const authorProfile = input.authorProfile || authorAgent?.profile || undefined
    const kind = normalizeKind(input.kind)
    const rawTitle = trim(input.title)
    const body = (input.body ?? '').trim()
    const title = rawTitle || summarizeTurnTitle(body, project, kind, [])
    const combinedText = `${title}\n${body}`
    const mentions = normalizeMentions(input.mentions, combinedText)
    const tags = [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))]
    const media = FP.extractMediaPaths(combinedText, cwd, machine, input.media ?? [], this.host.home)
    const options = normalizeOptions(input.options)
    const source = input.source ?? 'explicit'

    const seq = this.nextSeq++
    const id = `f_${String(seq).padStart(4, '0')}`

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
      authorName,
      authorKind,
      ...(authorProfile ? {authorProfile} : {}),
      cwd,
      project,
      machine,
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
      ...(input.turnSig ? {turnSig: input.turnSig} : {}),
    }

    // Immediate deterministic pass so UI & explicit @mentions update with 0ms lag.
    this.applyDeterministicAndHeuristicRouting(post, agents)

    this.posts.unshift(post)
    if (this.posts.length > FP.MAX_FEED_POSTS) {
      this.posts.length = FP.MAX_FEED_POSTS
    }
    this.bumpRev()

    // Asynchronous System 1 decision-model scoring across user + ALL live agents
    // (cross-session, cross-project, cross-machine).
    if (this.host.enableDecisionModel !== false) {
      void this.scorePostWithDecisionModel(post).catch(() => {})
    }

    return post
  }

  async replyToPost(
    id: string,
    params: {author: string; body: string; choiceKey?: string; resolve?: boolean; via: FeedReply['via']},
  ): Promise<{ok: true; post: FeedPost; delivered: boolean} | {ok: false; error: string}> {
    const post = this.findPost(id)
    if (!post) return {ok: false, error: `post ${id} not found`}

    const now = this.now()
    let replyBody = params.body.trim()
    let chosenLabel = ''
    if (params.choiceKey) {
      const opt = post.options.find((o) => o.key === params.choiceKey)
      if (opt) {
        chosenLabel = opt.label
        if (!replyBody) replyBody = opt.label
      }
    }
    if (!replyBody) return {ok: false, error: 'reply text required'}

    const agents = this.host.agents()
    const authorAgent = params.author !== 'user' ? agents.find((a) => a.pane === params.author) : undefined
    const reply: FeedReply = {
      id: `r_${now}_${post.replies.length + 1}`,
      at: now,
      author: params.author,
      authorLabel: params.author === 'user' ? 'You' : authorAgent ? `${authorAgent.kind} · ${authorAgent.name}` : params.author,
      body: replyBody,
      ...(params.choiceKey ? {choiceKey: params.choiceKey} : {}),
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
    // Deliver reply back to the owning agent (or thread participants) cleanly!
    if (params.author === 'user' && post.authorPane) {
      const target = agents.find((a) => a.pane === post.authorPane)
      const choicePrefix = params.choiceKey && chosenLabel ? `[option ${params.choiceKey}: ${chosenLabel}] ` : ''
      const msg = `<reflex-feed reply to="${post.id}" title="${post.title.replace(/"/g, "'")}">${choicePrefix}${replyBody}</reflex-feed>`
      // Enqueue as urgent in the author's personal feed so even if busy/paused it is never lost.
      this.enqueueForAgent(post.authorPane, post, 20000, 'urgent', 'user reply')
      if (target && Core.isReady(target.status)) {
        delivered = await this.host.prompt(post.authorPane, msg).catch(() => false)
        if (delivered) {
          const rec = this.agentFeeds.get(post.authorPane)
          if (rec) rec.delivery = FP.stepAgentDelivery(rec.delivery, 'new_turn')
        }
      }
    } else if (params.author !== 'user') {
      // Agent replied on a thread: notify author (if different) and user if relevant.
      if (post.authorPane && post.authorPane !== params.author) {
        this.enqueueForAgent(post.authorPane, post, 19000, 'urgent', `reply from ${reply.authorLabel}`)
      }
    }

    this.bumpRev()
    return {ok: true, post, delivered}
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
    if (post.mentions.includes('all') || post.mentions.includes('everyone') || post.mentions.includes('swarm')) {
      return 'broadcast'
    }
    if (subscriberId === 'user') {
      if (post.mentions.includes('user') || post.mentions.includes('human') || post.mentions.includes('me') || post.mentions.includes('owner')) {
        return 'direct'
      }
      return 'none'
    }
    const lowId = subscriberId.toLowerCase()
    const bareId = lowId.includes('/') ? lowId.slice(lowId.indexOf('/') + 1) : lowId
    const lowName = (agent?.name ?? '').toLowerCase()
    if (post.mentions.includes(lowId) || post.mentions.includes(bareId) || (lowName && post.mentions.includes(lowName))) {
      return 'direct'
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
    return {
      id: a.pane,
      isUser: false,
      name: a.name || a.pane,
      kind: a.kind,
      project: a.cwd ? basename(a.cwd.replace(/\/+$/, '')) : '',
      machine: paneMachine(a.pane),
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

  private applyScore(post: FeedPost, subId: string, agent: Agent | undefined, score: SubscriberScore) {
    const isAuthor = subId === 'user' ? post.authorPane === '' && post.authorKind === 'user' : post.authorPane === subId
    const explicit = this.explicitTargetFor(post, subId, agent)
    const decision = FP.decideFeedRoute({
      isAuthor,
      status: post.status,
      isDuplicate: false,
      explicitTarget: explicit,
      isUserSubscriber: subId === 'user',
      postKind: post.kind,
      modelTier: score.tier,
    })

    if (subId === 'user') {
      post.userScore = explicit === 'direct' ? 20000 : score.scoreBp
      post.userUrgency = decision.enqueue ? decision.urgency : 'ignore'
      post.userReason = explicit === 'direct' ? 'directed to you' : score.reason
      return
    }

    if (decision.enqueue) {
      this.enqueueForAgent(
        subId,
        post,
        explicit === 'direct' ? 20000 : score.scoreBp,
        decision.urgency,
        explicit === 'direct' ? 'direct @mention' : score.reason,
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

  private applyDeterministicAndHeuristicRouting(post: FeedPost, agents: readonly Agent[]) {
    const view = this.postView(post)
    const userSub = this.userProfile()
    this.applyScore(post, 'user', undefined, scorePostHeuristic(view, userSub))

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

  private async scorePostWithDecisionModel(post: FeedPost): Promise<void> {
    if (post.status !== 'open') return
    const agents = this.host.agents()
    const subs: FeedSubscriberProfile[] = []

    // Include user unless already directly mentioned (deterministic direct wins).
    if (this.explicitTargetFor(post, 'user') !== 'direct') {
      subs.push(this.userProfile())
    }

    // Cross-session, cross-project, cross-machine: include ALL live non-author agents!
    for (const a of agents) {
      if (a.pane === post.authorPane) continue
      if (this.explicitTargetFor(post, a.pane, a) === 'direct') continue
      subs.push(this.subscriberProfileForAgent(a))
    }

    if (subs.length === 0) return

    const opts = this.host.decisionOpts?.()
    const view = this.postView(post)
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

    if (changed) this.bumpRev()
  }

  private ensureAgentFeed(pane: string): AgentFeedRecord {
    let rec = this.agentFeeds.get(pane)
    if (!rec) {
      rec = {
        pane,
        queue: new Map(),
        seen: new Set(),
        delivery: {...FP.EMPTY_AGENT_DELIVERY},
        brief: '',
        seeded: false,
        lastNudgeAt: 0,
        lastSeenAliveAt: this.now(),
        lastExplicitPostAt: 0,
        lastTurnSig: '',
      }
      this.agentFeeds.set(pane, rec)
    }
    return rec
  }

  private enqueueForAgent(pane: string, post: FeedPost, scoreBp: number, urgency: FeedUrgency, reason: string) {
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
      if (!p || p.status !== 'open') {
        rec.queue.delete(e.postId)
        continue
      }
      popped.push({entry: e, post: p})
      if (popped.length >= limit) break
    }

    if (!opts.peek && popped.length > 0) {
      for (const {entry} of popped) {
        rec.queue.delete(entry.postId)
        rec.seen.add(entry.postId)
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
    // Prune any resolved/superseded entries from queue first.
    for (const [postId] of rec.queue) {
      const p = this.findPost(postId)
      if (!p || p.status !== 'open') rec.queue.delete(postId)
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

  onPolled(agents: readonly Agent[]) {
    const now = this.now()
    const livePanes = new Set<string>()

    for (const a of agents) {
      livePanes.add(a.pane)
      const rec = this.ensureAgentFeed(a.pane)
      rec.lastSeenAliveAt = now

      const prev = this.prevAgentStatus.get(a.pane)
      this.prevAgentStatus.set(a.pane, a.status)

      // 1. Spawn seeding: newly appeared agents inherit relevant recent open posts!
      if (!rec.seeded) {
        rec.seeded = true
        this.seedNewAgent(a)
      }

      // 2. Working -> Ready transition: non-duplicative passive extraction + idle nudge
      const justFinished = prev === 'working' && Core.isReady(a.status)
      if (justFinished) {
        rec.delivery = FP.stepAgentDelivery(rec.delivery, 'new_turn')
        void this.maybePassiveExtract(a).catch(() => {})
      }

      // 3. Idle nudge delivery (never interrupts mid-turn; strictly rate-limited)
      if (Core.isReady(a.status) && rec.queue.size > 0 && rec.delivery.pendingHint && FP.canDeliverNudge(rec.delivery)) {
        const hasUrgent = [...rec.queue.values()].some((e) => e.urgency === 'urgent')
        const cooldown = hasUrgent ? URGENT_NUDGE_COOLDOWN_MS : IDLE_NUDGE_COOLDOWN_MS
        if (now - rec.lastNudgeAt >= cooldown) {
          this.deliverIdleNudge(a, rec, hasUrgent)
        }
      }
    }

    // GC long-gone agent queues
    for (const [pane, rec] of this.agentFeeds) {
      if (!livePanes.has(pane) && now - rec.lastSeenAliveAt > AGENT_GC_MS) {
        this.agentFeeds.delete(pane)
        this.prevAgentStatus.delete(pane)
      }
    }
  }

  private seedNewAgent(a: Agent) {
    const openRecent = this.posts.filter((p) => p.status === 'open' && p.authorPane !== a.pane).slice(0, MAX_SEED_POSTS)
    if (openRecent.length === 0) return
    const sub = this.subscriberProfileForAgent(a)
    for (const p of openRecent) {
      const explicit = this.explicitTargetFor(p, a.pane, a)
      const score = scorePostHeuristic(this.postView(p), sub)
      if (explicit !== 'none' || score.tier !== 'ignore') {
        this.applyScore(p, a.pane, a, score)
      }
    }
  }

  private deliverIdleNudge(a: Agent, rec: AgentFeedRecord, hasUrgent: boolean) {
    // Only send idle PTY nudges for urgent items (direct mentions, user replies,
    // urgent blockers); routine queue items wait cleanly for `reflex feed` or hook piggyback.
    if (!hasUrgent) return
    const urgentEntries = [...rec.queue.values()].filter((e) => e.urgency === 'urgent')
    if (urgentEntries.length === 0) return
    rec.delivery = FP.stepAgentDelivery(rec.delivery, 'idle_nudge')
    rec.lastNudgeAt = this.now()
    const topPost = this.findPost(urgentEntries[0]!.postId)
    const headline = topPost ? ` — "${topPost.title.slice(0, 72)}"` : ''
    const line = `[reflex feed: ${urgentEntries.length} urgent update${urgentEntries.length === 1 ? '' : 's'}${headline}. Run \`reflex feed\` to read.]`
    void this.host.prompt(a.pane, line).catch(() => {})
  }

  private async maybePassiveExtract(a: Agent): Promise<void> {
    if (this.inFlightPassive.has(a.pane)) return
    const rec = this.ensureAgentFeed(a.pane)
    const now = this.now()
    const hasRecentExplicitPost = now - rec.lastExplicitPostAt < EXPLICIT_PASSIVE_SUPPRESS_MS

    const turnText = cleanTurnBody(a.screen)
    if (turnText.length < 28) return
    const sig = hashSig(`${a.pane}|${turnText.slice(-600)}`)
    const sameTurnSig = sig === rec.lastTurnSig
    if (hasRecentExplicitPost || sameTurnSig) return

    const machine = paneMachine(a.pane)
    const project = a.cwd ? basename(a.cwd.replace(/\/+$/, '')) : ''
    const media = FP.extractMediaPaths(turnText, a.cwd, machine, [], this.host.home)

    const existingOpen = this.posts.filter(
      (p) => p.status === 'open' && (p.authorPane === a.pane || (project && p.project === project && now - p.at < 30 * 60_000)),
    )
    const mediaPaths = media.map((m) => m.path)
    const tokenDuplicate = existingOpen.some((p) =>
      FP.isContentDuplicate(`${p.title}\n${p.body}`, turnText, p.media.map((m) => m.path), mediaPaths),
    )

    this.inFlightPassive.add(a.pane)
    try {
      let judgments = passiveHeuristicJudgments(turnText, media, tokenDuplicate)
      if (!tokenDuplicate && this.host.enableDecisionModel !== false) {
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

      await this.createPost({
        title: summarizeTurnTitle(turnText, project, decision.kind, media),
        body: turnText.slice(-1600),
        kind: decision.kind,
        source: 'passive',
        authorPane: a.pane,
        authorName: a.name,
        authorKind: a.kind,
        authorProfile: a.profile || undefined,
        cwd: a.cwd,
        machine,
        mentions: decision.forUser ? ['user'] : [],
        turnSig: sig,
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
    if (!trimmed) return

    const agents = this.host.agents()
    const agent = agents.find((a) => a.pane === pane)
    const project = agent?.cwd ? basename(agent.cwd.replace(/\/+$/, '')) : ''

    const openForPane = this.posts.filter(
      (p) =>
        p.status === 'open' &&
        p.userUrgency !== 'ignore' &&
        (p.authorPane === pane || (project && p.project === project && p.authorPane && p.authorPane === agent?.parent)),
    )
    if (openForPane.length === 0) return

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
    if (!cls || (cls.kind !== 'image' && cls.kind !== 'video')) {
      return {ok: false, reason: 'only image and video previews are served'}
    }
    // Allowed if explicitly referenced by any feed post OR inside an active agent cwd / ~/VCS / /tmp.
    const referenced = this.posts.some((post) => post.media.some((m) => m.path === norm && m.machine === machine))
    if (referenced) return {ok: true, resolved: norm, mime: cls.mime}
    const home = this.host.home.replace(/\/+$/, '')
    const underTmp = norm.startsWith('/tmp/') || norm.startsWith('/private/tmp/') || norm.startsWith('/var/folders/')
    const underVcs = Boolean(home) && norm.startsWith(`${home}/VCS/`)
    const underAgentCwd = this.host.agents().some((a) => {
      if (!a.cwd) return false
      const c = a.cwd.replace(/\/+$/, '')
      return paneMachine(a.pane) === machine && (norm === c || norm.startsWith(`${c}/`))
    })
    if (underTmp || underVcs || underAgentCwd) {
      return {ok: true, resolved: norm, mime: cls.mime}
    }
    return {ok: false, reason: 'media path outside active workspaces and feed'}
  }
}
