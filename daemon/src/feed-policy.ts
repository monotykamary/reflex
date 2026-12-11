// Pure For You feed policy, non-duplicative passive extraction rules,
// per-agent bounded delivery state machine, and media-path extractor.
// Zero IO: every policy decision and state-machine invariant here is proven
// with gdp-wired in daemon/laws/feed.ts.

export type FeedKind = 'decision' | 'review' | 'blocker' | 'discovery' | 'update' | 'question'
export type FeedUrgency = 'ignore' | 'queue' | 'urgent'
export type FeedPostStatus = 'open' | 'resolved' | 'superseded' | 'dismissed'
export type ExplicitTarget = 'none' | 'direct' | 'broadcast'
export type MediaKind = 'image' | 'video' | 'audio' | 'file'

export type FeedMedia = {
  path: string
  displayPath: string
  kind: MediaKind
  machine: string
  mime: string
}

// Calibrated thresholds on expected score in basis points (0..20000):
//   0 = ignore, 10000 = queue, 20000 = urgent
export const FEED_QUEUE_THRESHOLD_BP = 6500
export const FEED_URGENT_THRESHOLD_BP = 14500
export const PASSIVE_DECISION_MIN_BP = 7000
export const PASSIVE_REVIEW_MIN_BP = 7000
export const PASSIVE_SIGNAL_MIN_BP = 7500
export const PASSIVE_COVERED_MIN_BP = 6500
export const AUTO_RESOLVE_MIN_BP = 7500

export const MAX_FEED_POSTS = 500
export const MAX_FEED_REPLIES = 40
export const MAX_AGENT_QUEUE = 40
export const MAX_NUDGES_PER_TURN = 4
export const MAX_AGENT_AUTO_RESUMES_PER_POST = 4

export function scoreTierOf(scoreBp: number): FeedUrgency {
  if (scoreBp >= FEED_URGENT_THRESHOLD_BP) return 'urgent'
  if (scoreBp >= FEED_QUEUE_THRESHOLD_BP) return 'queue'
  return 'ignore'
}

export type FeedRouteInput = {
  isAuthor: boolean
  status: FeedPostStatus
  isDuplicate: boolean
  explicitTarget: ExplicitTarget
  isUserSubscriber: boolean
  postKind: FeedKind
  modelTier: FeedUrgency
}

export type FeedRouteDecision = {
  enqueue: boolean
  urgency: FeedUrgency
  interrupt: boolean
}

// Pure truth table: the decision model supplies `modelTier`, while deterministic
// code owns author exclusion, lifecycle status, deduplication, explicit
// mentions, and interrupt safety.
export function decideFeedRoute(i: FeedRouteInput): FeedRouteDecision {
  if (i.isAuthor || i.status !== 'open' || i.isDuplicate) {
    return {enqueue: false, urgency: 'ignore', interrupt: false}
  }
  if (i.explicitTarget === 'direct') {
    return {enqueue: true, urgency: 'urgent', interrupt: true}
  }
  if (i.explicitTarget === 'broadcast') {
    const urgent = i.modelTier === 'urgent'
    return {enqueue: true, urgency: urgent ? 'urgent' : 'queue', interrupt: urgent}
  }
  if (i.modelTier === 'ignore') {
    return {enqueue: false, urgency: 'ignore', interrupt: false}
  }
  if (i.isUserSubscriber && i.postKind === 'decision') {
    return {enqueue: true, urgency: 'urgent', interrupt: true}
  }
  if (i.modelTier === 'urgent') {
    return {enqueue: true, urgency: 'urgent', interrupt: true}
  }
  return {enqueue: true, urgency: 'queue', interrupt: false}
}

export type PassiveExtractInput = {
  hasRecentExplicitPost: boolean
  sameTurnSig: boolean
  alreadyCoveredByOpenPost: boolean
  hasDecisionForUser: boolean
  hasArtifactReview: boolean
  hasCrossAgentSignal: boolean
}

export type PassiveExtractDecision = {
  create: boolean
  kind: FeedKind
  forUser: boolean
}

// Non-duplicative passive extraction gate: never synthesizes a duplicate post
// when the agent already posted explicitly, when the turn signature was seen,
// or when an existing open post covers the same point.
export function decidePassivePost(i: PassiveExtractInput): PassiveExtractDecision {
  if (i.hasRecentExplicitPost || i.sameTurnSig || i.alreadyCoveredByOpenPost) {
    return {create: false, kind: 'update', forUser: false}
  }
  if (i.hasDecisionForUser) {
    return {create: true, kind: 'decision', forUser: true}
  }
  if (i.hasArtifactReview) {
    return {create: true, kind: 'review', forUser: true}
  }
  if (i.hasCrossAgentSignal) {
    return {create: true, kind: 'discovery', forUser: false}
  }
  return {create: false, kind: 'update', forUser: false}
}

// Per-agent bounded delivery state machine (anti-spam / interrupt safety).
export type AgentDeliveryState = {
  unread: number
  urgent: number
  nudgesThisTurn: number
  pendingHint: boolean
}

export const EMPTY_AGENT_DELIVERY: AgentDeliveryState = {
  unread: 0,
  urgent: 0,
  nudgesThisTurn: 0,
  pendingHint: false,
}

export type AgentDeliveryOp = 'arrive_queue' | 'arrive_urgent' | 'pop_feed' | 'new_turn' | 'hook_piggyback' | 'idle_nudge'

export function stepAgentDelivery(s: AgentDeliveryState, op: AgentDeliveryOp): AgentDeliveryState {
  switch (op) {
    case 'arrive_queue': {
      const nextUnread = Math.min(MAX_AGENT_QUEUE, s.unread + 1)
      return {
        unread: nextUnread,
        urgent: Math.min(s.urgent, nextUnread),
        nudgesThisTurn: s.nudgesThisTurn,
        pendingHint: true,
      }
    }
    case 'arrive_urgent': {
      const nextUnread = Math.min(MAX_AGENT_QUEUE, s.unread + 1)
      const nextUrgent = Math.min(nextUnread, s.urgent + 1)
      return {
        unread: nextUnread,
        urgent: nextUrgent,
        nudgesThisTurn: s.nudgesThisTurn,
        pendingHint: true,
      }
    }
    case 'pop_feed':
      return {
        unread: 0,
        urgent: 0,
        nudgesThisTurn: s.nudgesThisTurn,
        pendingHint: false,
      }
    case 'new_turn':
      return {
        unread: s.unread,
        urgent: Math.min(s.urgent, s.unread),
        nudgesThisTurn: 0,
        pendingHint: s.unread > 0 ? s.pendingHint : false,
      }
    case 'hook_piggyback':
      if (s.unread === 0 || s.nudgesThisTurn >= MAX_NUDGES_PER_TURN) {
        return {
          unread: s.unread,
          urgent: Math.min(s.urgent, s.unread),
          nudgesThisTurn: Math.min(s.nudgesThisTurn, MAX_NUDGES_PER_TURN),
          pendingHint: s.unread > 0 ? s.pendingHint : false,
        }
      }
      return {
        unread: s.unread,
        urgent: Math.min(s.urgent, s.unread),
        nudgesThisTurn: s.nudgesThisTurn + 1,
        pendingHint: false,
      }
    case 'idle_nudge':
      if (s.unread === 0 || s.nudgesThisTurn >= MAX_NUDGES_PER_TURN) {
        return {
          unread: s.unread,
          urgent: Math.min(s.urgent, s.unread),
          nudgesThisTurn: Math.min(s.nudgesThisTurn, MAX_NUDGES_PER_TURN),
          pendingHint: s.unread > 0 ? s.pendingHint : false,
        }
      }
      return {
        unread: s.unread,
        urgent: Math.min(s.urgent, s.unread),
        nudgesThisTurn: s.nudgesThisTurn + 1,
        pendingHint: false,
      }
  }
}

export function canDeliverNudge(s: AgentDeliveryState): boolean {
  return s.unread > 0 && s.nudgesThisTurn < MAX_NUDGES_PER_TURN
}

// Cross-Mac CRDT feed sync merge & distributed nudge ownership policy
// -------------------------------------------------------------------

export type SyncTimeOrder = 'older' | 'equal' | 'newer'

export type SyncMergeInput = {
  localStatus: FeedPostStatus
  remoteStatus: FeedPostStatus
  timeOrder: SyncTimeOrder
}

export type SyncMergeDecision = {
  status: FeedPostStatus
  takeRemote: boolean
}

const STATUS_RANK: Record<FeedPostStatus, number> = {
  open: 0,
  dismissed: 1,
  resolved: 2,
  superseded: 3,
}

export function isTerminalFeedStatus(s: FeedPostStatus): boolean {
  return s === 'dismissed' || s === 'resolved' || s === 'superseded'
}

// Clock-skew-safe CRDT merge for post lifecycle status across peer Macs:
// terminal statuses (dismissed / resolved / superseded) always dominate
// non-terminal ones (open / snoozed) so a lagging or slightly fast clock on a
// peer Mac never resurrects a post you already resolved or dismissed.
export function decideFeedSyncMerge(input: SyncMergeInput): SyncMergeDecision {
  const {localStatus, remoteStatus, timeOrder} = input
  if (localStatus === remoteStatus) {
    return {status: localStatus, takeRemote: timeOrder === 'newer'}
  }
  const localTerm = isTerminalFeedStatus(localStatus)
  const remoteTerm = isTerminalFeedStatus(remoteStatus)
  if (remoteTerm && !localTerm) {
    return {status: remoteStatus, takeRemote: true}
  }
  if (localTerm && !remoteTerm) {
    return {status: localStatus, takeRemote: false}
  }
  // Both terminal or both non-terminal: newer timestamp wins; rank breaks ties deterministically.
  if (timeOrder === 'newer') return {status: remoteStatus, takeRemote: true}
  if (timeOrder === 'older') return {status: localStatus, takeRemote: false}
  return STATUS_RANK[remoteStatus] > STATUS_RANK[localStatus]
    ? {status: remoteStatus, takeRemote: true}
    : {status: localStatus, takeRemote: false}
}

export type DistributedNudgeInput = {
  ownsPane: boolean
  isOpen: boolean
  isExplicitPost: boolean
  isAlreadyNudged: boolean
  isActionableUrgent: boolean
}

// Pure multi-Mac nudge gate: only the owning Mac may send an active idle PTY
// nudge, only for an open explicit actionable urgent post, and at most once.
export function decideDistributedNudge(input: DistributedNudgeInput): boolean {
  return input.ownsPane && input.isOpen && input.isExplicitPost && !input.isAlreadyNudged && input.isActionableUrgent
}

// Feed author session open & reply resume policy
// ----------------------------------------------

export type FeedSessionIntent = 'open' | 'reply'
export type FeedSessionLiveState = 'ready' | 'busy' | 'offline'
export type FeedSessionAction = 'attach' | 'prompt' | 'enqueue' | 'resume' | 'none'

export type FeedSessionActionInput = {
  intent: FeedSessionIntent
  liveState: FeedSessionLiveState
  hasResumableTarget: boolean
}

export const RESUMABLE_FEED_HARNESSES = new Set([
  'claude',
  'agy',
  'pi',
  'pi-fabric',
  'codex',
  'opencode',
  'amp',
  'grok',
])

export function isResumableFeedHarness(kind: string): boolean {
  return RESUMABLE_FEED_HARNESSES.has(kind.trim().toLowerCase())
}

// Pure session-resume & delivery policy for opening or replying to a feed post's
// author session. Guarantees: live sessions never spawn duplicates, busy live
// sessions always queue replies instead of interrupting, and offline resumable
// sessions always resume and continue.
export function decideFeedSessionAction(input: FeedSessionActionInput): FeedSessionAction {
  if (input.intent === 'open') {
    if (input.liveState !== 'offline') return 'attach'
    return input.hasResumableTarget ? 'resume' : 'none'
  }
  if (input.liveState === 'ready') return 'prompt'
  if (input.liveState === 'busy') return 'enqueue'
  return input.hasResumableTarget ? 'resume' : 'none'
}

export type DirectReplyDeliveryInput = {
  isSelf: boolean
  alreadyDelivered: boolean
  liveState: FeedSessionLiveState
  hasResumableTarget: boolean
  isUserSender: boolean
  agentAutoResumesInPost: number
}

export type DirectReplyDeliveryAction = 'prompt' | 'queue_direct' | 'resume' | 'skip'

// Pure delivery policy for direct user->agent and agent->agent feed replies.
// Guarantees:
// - Never self-delivers or double-delivers.
// - Ready live recipients receive the reply payload immediately.
// - Busy live recipients queue the direct reply payload for immediate flush on idle
//   (never interrupting mid-turn and never dropping on passive/closed posts).
// - Offline resumable recipients auto-resume for both user and agent replies, with
//   a bounded per-post cap on agent-triggered auto-resumes to prevent ping-pong loops.
export function decideDirectReplyDelivery(input: DirectReplyDeliveryInput): DirectReplyDeliveryAction {
  if (input.isSelf || input.alreadyDelivered) return 'skip'
  if (input.liveState === 'ready') return 'prompt'
  if (input.liveState === 'busy') return 'queue_direct'
  if (!input.hasResumableTarget) return 'skip'
  if (input.isUserSender) return 'resume'
  return input.agentAutoResumesInPost < MAX_AGENT_AUTO_RESUMES_PER_POST ? 'resume' : 'skip'
}

// Media path detection & resolution (images + videos + explicit file artifacts)
// -----------------------------------------------------------------------------

const IMAGE_MIMES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
}

const VIDEO_MIMES: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
}

const AUDIO_MIMES: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  caf: 'audio/x-caf',
}

const FILE_MIMES: Record<string, string> = {
  pdf: 'application/pdf',
  md: 'text/markdown',
  markdown: 'text/markdown',
  mdx: 'text/markdown',
  txt: 'text/plain',
  html: 'text/html',
  json: 'application/json',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  yaml: 'text/plain',
  yml: 'text/plain',
  log: 'text/plain',
}

const READABLE_TEXT_EXTS = new Set(['md', 'markdown', 'mdx', 'txt', 'csv', 'tsv', 'json', 'yaml', 'yml', 'log'])

export function isReadableTextExt(filePath: string): boolean {
  const clean = filePath.split('?')[0]!.split('#')[0]!
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return false
  return READABLE_TEXT_EXTS.has(clean.slice(dot + 1).toLowerCase())
}

export function classifyMediaExt(filePath: string): {kind: MediaKind; mime: string} | undefined {
  const clean = filePath.split('?')[0]!.split('#')[0]!
  const dot = clean.lastIndexOf('.')
  if (dot < 0) return undefined
  const ext = clean.slice(dot + 1).toLowerCase()
  if (IMAGE_MIMES[ext]) return {kind: 'image', mime: IMAGE_MIMES[ext]!}
  if (VIDEO_MIMES[ext]) return {kind: 'video', mime: VIDEO_MIMES[ext]!}
  if (AUDIO_MIMES[ext]) return {kind: 'audio', mime: AUDIO_MIMES[ext]!}
  if (FILE_MIMES[ext]) return {kind: 'file', mime: FILE_MIMES[ext]!}
  return undefined
}

export function isPreviewableMediaPath(filePath: string): boolean {
  const c = classifyMediaExt(filePath)
  return c !== undefined && (c.kind === 'image' || c.kind === 'video' || c.kind === 'audio')
}

function normalizePosix(p: string): string {
  const abs = p.startsWith('/')
  const parts = p.split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop()
      else if (!abs) stack.push('..')
    } else {
      stack.push(part)
    }
  }
  return (abs ? '/' : '') + stack.join('/')
}

export function resolveArtifactPath(raw: string, cwd: string, home = ''): {resolved: string; display: string} {
  const trimmed = raw.trim().replace(/^[`'"(<[]+|[`'")>\],.;:!?]+$/g, '')
  if (!trimmed) return {resolved: '', display: ''}
  if (trimmed.startsWith('~/')) {
    const abs = home ? normalizePosix(home.replace(/\/+$/, '') + '/' + trimmed.slice(2)) : trimmed
    return {resolved: abs, display: trimmed}
  }
  if (trimmed.startsWith('/')) {
    const abs = normalizePosix(trimmed)
    const display = cwd && abs.startsWith(cwd.replace(/\/+$/, '') + '/') ? abs.slice(cwd.replace(/\/+$/, '').length + 1) : home && abs.startsWith(home.replace(/\/+$/, '') + '/') ? '~' + abs.slice(home.replace(/\/+$/, '').length) : abs
    return {resolved: abs, display}
  }
  if (cwd && cwd.startsWith('/')) {
    const abs = normalizePosix(cwd.replace(/\/+$/, '') + '/' + trimmed)
    return {resolved: abs, display: trimmed.replace(/^\.\//, '')}
  }
  return {resolved: trimmed, display: trimmed}
}

// Inline media path regex: matches machine-prefixed (mini:/...), absolute (/...),
// tilde (~/...), relative (./... or dir/file.ext), or standalone filenames with
// image/video/audio extensions. Allows trailing sentence punctuation like `.` or `)`.
const INLINE_MEDIA_RE =
  /(?<![A-Za-z0-9_/-])((?:[A-Za-z0-9._-]+:(?:\/|~\/)|~\/|\/|\.\.?\/|[A-Za-z0-9._-]+\/)[^\s`'"<>()[\],;]*?\.(?:png|jpe?g|webp|gif|heic|avif|bmp|mp4|mov|m4v|webm|mp3|wav|m4a|aac|ogg|oga|opus|flac|aiff?|caf)|[A-Za-z0-9._-]+\.(?:png|jpe?g|webp|gif|heic|avif|bmp|mp4|mov|m4v|webm|mp3|wav|m4a|aac|ogg|oga|opus|flac|aiff?|caf))(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/gi

// Scoped markdown doc paths in post text (require a path separator or machine/tilde prefix)
const INLINE_DOC_RE =
  /(?<![A-Za-z0-9_/-])((?:[A-Za-z0-9._-]+:(?:\/|~\/)|~\/|\/|\.\.?\/|[A-Za-z0-9._-]+\/)[^\s`'"<>()[\],;]*?\.(?:md|markdown))(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/gi

function cleanCandidateToken(raw: string): string {
  return raw.trim().replace(/^[`'"(<[]+|[`'")>\],.;:!?]+$/g, '')
}

export function extractMediaPaths(
  text: string,
  cwd: string,
  machine: string,
  explicitPaths: readonly string[] = [],
  home = '',
): FeedMedia[] {
  const seen = new Set<string>()
  const out: FeedMedia[] = []

  const add = (raw: string, allowFile: boolean) => {
    const clean = cleanCandidateToken(raw)
    if (!clean || /^https?:\/\//i.test(clean)) return
    let m = machine
    let pathPart = clean
    // Support explicit machine-prefixed paths like "mini:/Users/.../demo.mp4"
    const machMatch = /^([a-zA-Z0-9._-]+):(\/.*|~\/.*)$/.exec(clean)
    if (machMatch) {
      m = machMatch[1]!
      pathPart = machMatch[2]!
    }
    const cls = classifyMediaExt(pathPart)
    if (!cls) return
    if (!allowFile && cls.kind === 'file') return
    const {resolved, display} = resolveArtifactPath(pathPart, m === machine ? cwd : '', m === '' ? home : '')
    if (!resolved) return
    const key = `${m}:${resolved}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      path: resolved,
      displayPath: display || pathPart,
      kind: cls.kind,
      machine: m,
      mime: cls.mime,
    })
  }

  for (const p of explicitPaths) add(p, true)

  if (text) {
    // Strip URLs before scanning so https://.../image.png doesn't match its tail.
    const withoutUrls = text.replace(/https?:\/\/[^\s)>"'`]+/gi, ' ')
    INLINE_MEDIA_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = INLINE_MEDIA_RE.exec(withoutUrls)) !== null) {
      add(match[1] ?? '', false)
    }
    INLINE_DOC_RE.lastIndex = 0
    while ((match = INLINE_DOC_RE.exec(withoutUrls)) !== null) {
      add(match[1] ?? '', true)
    }
  }

  return out
}

// Text tokenization & deduplication helpers (pure, zero IO)
// ---------------------------------------------------------

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was',
  'were', 'not', 'but', 'you', 'your', 'can', 'will', 'just', 'now', 'all',
  'done', 'next', 'into', 'out', 'has', 'had', 'its', 'they', 'them', 'been',
])

export function tokenizeFeedText(s: string): string[] {
  const raw = s.toLowerCase().match(/[a-z0-9_./-]{3,}/g) ?? []
  const out: string[] = []
  for (const tok of raw) {
    const clean = tok.replace(/^[./-]+|[./-]+$/g, '')
    if (clean.length < 3 || STOP_WORDS.has(clean)) continue
    out.push(clean)
  }
  return out
}

export function tokenOverlapRatio(a: string, b: string): number {
  const ta = new Set(tokenizeFeedText(a))
  const tb = new Set(tokenizeFeedText(b))
  if (ta.size === 0 || tb.size === 0) return 0
  let hit = 0
  for (const t of ta) if (tb.has(t)) hit++
  const minSize = Math.min(ta.size, tb.size)
  return minSize > 0 ? hit / minSize : 0
}

export function isContentDuplicate(a: string, b: string, mediaA: readonly string[] = [], mediaB: readonly string[] = []): boolean {
  const na = a.replace(/\s+/g, ' ').trim().toLowerCase()
  const nb = b.replace(/\s+/g, ' ').trim().toLowerCase()
  if (!na || !nb) return false
  if (na === nb) return true
  if (mediaA.length > 0 && mediaB.length > 0) {
    const setB = new Set(mediaB)
    if (mediaA.some((p) => setB.has(p)) && tokenOverlapRatio(na, nb) >= 0.35) return true
  }
  return tokenOverlapRatio(na, nb) >= 0.72
}
