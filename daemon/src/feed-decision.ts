// Multi-provider System 1 decision-model prompts, response parsers, and
// deterministic heuristic fallbacks for the For You feed.
// Works across TypeSafe Jev, Gemini Decision, OpenAI Decisions, SubQ Snap,
// OpenRouter, and Vercel via jev-fabric (`op: 'decide'` / `'jev'`).
// Pure: no IO.

import * as FP from './feed-policy.ts'
import type {FeedKind, FeedMedia, FeedUrgency} from './feed-policy.ts'
import * as Js from './js.ts'
import type {J} from './js.ts'
import type {Agent} from './model.ts'
import * as R from './route.ts'
import {trim} from './str.ts'

export type FeedPostView = {
  id: string
  kind: FeedKind
  authorPane: string
  authorName: string
  authorKind: string
  project: string
  machine: string
  cwd: string
  title: string
  body: string
  mentions: readonly string[]
  tags: readonly string[]
  media: readonly FeedMedia[]
}

export type FeedSubscriberProfile = {
  id: string // 'user' or agent pane ('t145', 'mini/t7', ...)
  isUser: boolean
  name: string
  kind: string
  project: string
  machine: string
  cwd: string
  parent: string
  title: string
  brief: string
  recent: string
  preferences?: string
}

export type SubscriberScore = {
  tier: FeedUrgency
  scoreBp: number // 0..20000
  reason: string
  source: 'model' | 'heuristic'
}

function clip(s: string, max: number): string {
  const clean = s.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}

function jsonField(k: string, v: string): string {
  return Js.kv(k, v)
}

function choiceSpec(instructions: string, options: Array<[string, string]>): string {
  return Js.obj([
    jsonField('type', Js.str('choice')),
    jsonField('instructions', Js.str(instructions)),
    jsonField('criteria', Js.obj(options.map(([k, d]) => jsonField(k, Js.str(d))))),
  ])
}

function noulSpec(instructions: string, yesCriterion: string, noCriterion: string): string {
  return Js.obj([
    jsonField('type', Js.str('noul')),
    jsonField('instructions', Js.str(instructions)),
    jsonField('criteria', Js.obj([jsonField('true', Js.str(yesCriterion)), jsonField('false', Js.str(noCriterion))])),
  ])
}

function wrapDecisionRequest(stateJson: string, questionsJson: string, opts?: R.DecisionOpts): string {
  const useDecide = Boolean(opts?.useDecide)
  const reqFields: string[] = [
    ...(useDecide && opts?.provider ? [jsonField('provider', Js.str(opts.provider))] : []),
    jsonField('state', stateJson),
    jsonField('questions', questionsJson),
    ...(useDecide && opts?.provider === 'typesafe' && opts?.longContext
      ? [jsonField('providerOptions', Js.obj([jsonField('longContext', 'true')]))]
      : []),
  ]
  return Js.obj([jsonField('id', '1'), jsonField('op', Js.str(useDecide ? 'decide' : 'jev')), jsonField('request', Js.obj(reqFields))]) + '\n'
}

// ---------------------------------------------------------------------------
// 1. Relevance scoring across subscribers (user + agents across all projects/machines)
// ---------------------------------------------------------------------------

const SUB_KEY_PREFIX = 'sub_'

export function buildFeedScoreRequest(
  post: FeedPostView,
  subscribers: readonly FeedSubscriberProfile[],
  opts?: R.DecisionOpts,
): {line: string; keyToId: Map<string, string>} {
  const keyToId = new Map<string, string>()

  const postObj = Js.obj([
    jsonField('id', Js.str(post.id)),
    jsonField('kind', Js.str(post.kind)),
    jsonField('author', Js.str(`${post.authorKind} · ${post.authorName} (${post.authorPane || 'user'})`)),
    jsonField('project', Js.str(post.project || 'general')),
    jsonField('machine', Js.str(post.machine || 'local')),
    jsonField('title', Js.str(clip(post.title, 180))),
    jsonField('body', Js.str(clip(post.body, 1400))),
    ...(post.mentions.length > 0 ? [jsonField('mentions', Js.arr(post.mentions.map(Js.str)))] : []),
    ...(post.tags.length > 0 ? [jsonField('tags', Js.arr(post.tags.map(Js.str)))] : []),
    ...(post.media.length > 0
      ? [jsonField('media', Js.arr(post.media.map((m) => Js.str(`${m.kind}: ${m.displayPath}`))))]
      : []),
  ])

  const subEntries: string[] = []
  const questionEntries: string[] = []

  for (let i = 0; i < subscribers.length; i++) {
    const s = subscribers[i]!
    const qKey = `${SUB_KEY_PREFIX}${i}`
    keyToId.set(qKey, s.id)

    if (s.isUser) {
      subEntries.push(
        jsonField(
          qKey,
          Js.obj([
            jsonField('role', Js.str('human_owner')),
            jsonField('focus', Js.str('Decisions, approvals, visual reviews (images/videos), blockers, and high-signal cross-project updates.')),
            ...(s.preferences ? [jsonField('learned_preferences', Js.str(clip(s.preferences, 800)))] : []),
          ]),
        ),
      )
      questionEntries.push(
        jsonField(
          qKey,
          choiceSpec(
            `How should \`post\` appear in the human owner's personal For You feed (\`subscribers.${qKey}\`)?`,
            [
              ['ignore', 'Routine internal agent chatter, low-level telemetry, or noise the human does not need to see.'],
              ['queue', 'Useful progress highlight, completed artifact/media to browse, or secondary context worth keeping in For You without interrupting.'],
              ['urgent', 'Needs the human to decide, approve, review an image/video/result, unblock a workflow, or act on an important cross-project risk.'],
            ],
          ),
        ),
      )
    } else {
      subEntries.push(
        jsonField(
          qKey,
          Js.obj([
            jsonField('role', Js.str(`${s.kind} agent (${s.name})`)),
            jsonField('pane', Js.str(s.id)),
            jsonField('project', Js.str(s.project || 'unknown')),
            jsonField('machine', Js.str(s.machine || 'local')),
            ...(s.parent ? [jsonField('parent_pane', Js.str(s.parent))] : []),
            ...(s.title ? [jsonField('title', Js.str(clip(s.title, 120)))] : []),
            ...(s.brief ? [jsonField('task_brief', Js.str(clip(s.brief, 300)))] : []),
            ...(s.recent ? [jsonField('recent_output', Js.str(clip(s.recent, 400)))] : []),
          ]),
        ),
      )
      questionEntries.push(
        jsonField(
          qKey,
          choiceSpec(
            `How relevant is \`post\` to agent \`subscribers.${qKey}\`'s active task, files, or cross-project collaboration?`,
            [
              ['ignore', 'Unrelated to this agent\'s task, files, parent/child workflow, or dependencies; do not add to its feed.'],
              ['queue', 'Relevant context, sibling/cross-project discovery, or shared artifact this agent can read quietly between steps.'],
              ['urgent', 'Urgent blocker, breaking API/contract change, duplicate-work warning, or direct handoff this agent needs promptly.'],
            ],
          ),
        ),
      )
    }
  }

  const stateJson = Js.obj([jsonField('post', postObj), jsonField('subscribers', Js.obj(subEntries))])
  const line = wrapDecisionRequest(stateJson, Js.obj(questionEntries), opts)
  return {line, keyToId}
}

function readChoiceProbs(ans: J | undefined): {present: boolean; refused: boolean; pIgnore: number; pQueue: number; pUrgent: number} {
  if (!ans) return {present: false, refused: false, pIgnore: 0, pQueue: 0, pUrgent: 0}
  if (Js.textAt(ans, 'type') === 'refusal') return {present: true, refused: true, pIgnore: 0, pQueue: 0, pUrgent: 0}
  const map = Js.get(ans, 'probabilities') ?? Js.get(ans, 'probs')
  if (map && map.t === 'obj') {
    const getP = (k: string) => {
      const f = Js.get(map, k)
      return f ? R.bpOf(Js.textOf(f)) : 0
    }
    const pIgnore = getP('ignore')
    const pQueue = getP('queue')
    const pUrgent = getP('urgent')
    if (pIgnore + pQueue + pUrgent > 0) {
      return {present: true, refused: false, pIgnore, pQueue, pUrgent}
    }
  }
  const chosen = Js.textAt(ans, 'choice') || Js.textAt(ans, 'answer')
  if (chosen === 'ignore' || chosen === 'queue' || chosen === 'urgent') {
    return {
      present: true,
      refused: false,
      pIgnore: chosen === 'ignore' ? 10000 : 0,
      pQueue: chosen === 'queue' ? 10000 : 0,
      pUrgent: chosen === 'urgent' ? 10000 : 0,
    }
  }
  return {present: false, refused: false, pIgnore: 0, pQueue: 0, pUrgent: 0}
}

export function parseFeedScoreResponse(
  out: string,
  keyToId: ReadonlyMap<string, string>,
): {ok: true; scores: Map<string, SubscriberScore>} | {ok: false; error: string} {
  const r = R.response(out)
  if (!r.ok) return {ok: false, error: r.msg}
  const scores = new Map<string, SubscriberScore>()
  for (const [qKey, subId] of keyToId) {
    const parsed = readChoiceProbs(Js.get(r.v, qKey))
    if (!parsed.present || parsed.refused) continue
    // Expected value on [0, 20000]: ignore=0, queue=10000, urgent=20000
    const scoreBp = Math.min(20000, Math.max(0, Math.round(parsed.pQueue + parsed.pUrgent * 2)))
    const tier = FP.scoreTierOf(scoreBp)
    const reason =
      tier === 'urgent'
        ? `decision model: urgent (${Math.round(parsed.pUrgent / 100)}%)`
        : tier === 'queue'
          ? `decision model: relevant (${Math.round((parsed.pQueue + parsed.pUrgent) / 100)}%)`
          : 'decision model: ignore'
    scores.set(subId, {tier, scoreBp, reason, source: 'model'})
  }
  return {ok: true, scores}
}

// ---------------------------------------------------------------------------
// 2. Non-duplicative passive extraction from finished agent turns
// ---------------------------------------------------------------------------

export type PassiveOpenSummary = {
  id: string
  kind: FeedKind
  title: string
  body: string
}

export type PassiveModelJudgments = {
  pDecision: number
  pReview: number
  pSignal: number
  pCovered: number
}

export function buildPassiveExtractRequest(
  agent: Pick<Agent, 'pane' | 'name' | 'kind' | 'cwd' | 'title'>,
  project: string,
  machine: string,
  turnText: string,
  media: readonly FeedMedia[],
  existingOpen: readonly PassiveOpenSummary[],
  opts?: R.DecisionOpts,
): string {
  const stateFields: string[] = [
    jsonField('agent', Js.str(`${agent.kind} · ${agent.name} (${agent.pane})`)),
    jsonField('project', Js.str(project || 'unknown')),
    jsonField('machine', Js.str(machine || 'local')),
    ...(agent.title ? [jsonField('session_title', Js.str(clip(agent.title, 120)))] : []),
    jsonField('latest_turn', Js.str(clip(turnText, 2400))),
    ...(media.length > 0 ? [jsonField('detected_media', Js.arr(media.map((m) => Js.str(`${m.kind}: ${m.displayPath}`))))] : []),
    ...(existingOpen.length > 0
      ? [
          jsonField(
            'already_open_posts',
            Js.arr(
              existingOpen.slice(0, 8).map((p) =>
                Js.obj([
                  jsonField('id', Js.str(p.id)),
                  jsonField('kind', Js.str(p.kind)),
                  jsonField('title', Js.str(clip(p.title, 140))),
                  jsonField('summary', Js.str(clip(p.body, 220))),
                ]),
              ),
            ),
          ),
        ]
      : []),
  ]

  const questionEntries: string[] = [
    jsonField(
      'has_decision_for_user',
      noulSpec(
        'Does `latest_turn` leave an unresolved decision, approval, trade-off, or question waiting on the human user?',
        'The agent explicitly asks the user to choose between options, approve a policy/direction, clarify a requirement, or make a call before continuing.',
        'The agent simply reports completed work, routine status, or next autonomous steps without asking the user to decide anything.',
      ),
    ),
    jsonField(
      'has_artifact_for_user_review',
      noulSpec(
        'Does `latest_turn` present a concrete visual artifact, media file, preview, or output for the user to inspect or judge?',
        'The agent points the user at a specific image, video, side-by-side comparison, report, or build output to inspect or judge.',
        'The turn only mentions internal paths, logs, or test artifacts without asking the user to inspect or review an output.',
      ),
    ),
    jsonField(
      'has_cross_agent_signal',
      noulSpec(
        'Does `latest_turn` announce a blocker, breaking change, key discovery, or completed handoff that other active agents would need to know?',
        'Contains a concrete blocker, interface/schema/file contract change, key audit finding, or finished handoff deliverable relevant to collaborator agents.',
        'Routine local progress, trivial acknowledgment, or private work-in-progress with no broader coordination impact.',
      ),
    ),
  ]

  if (existingOpen.length > 0) {
    questionEntries.push(
      jsonField(
        'already_covered_by_open_post',
        noulSpec(
          'Is the unresolved ask or finding in `latest_turn` already covered by one of `already_open_posts`?',
          'One of `already_open_posts` already asks the same question, points to the same artifact, or reports the same finding without a substantially new ask.',
          '`latest_turn` introduces a new unresolved decision, a newly generated artifact to review, or a materially different finding not yet in `already_open_posts`.',
        ),
      ),
    )
  }

  return wrapDecisionRequest(Js.obj(stateFields), Js.obj(questionEntries), opts)
}

function readNoulBp(ans: J | undefined): {present: boolean; refused: boolean; bp: number} {
  if (!ans) return {present: false, refused: false, bp: 0}
  if (Js.textAt(ans, 'type') === 'refusal') return {present: true, refused: true, bp: 0}
  const v = Js.get(ans, 'noul') ?? Js.get(ans, 'probability')
  if (!v) return {present: false, refused: false, bp: 0}
  return {present: true, refused: false, bp: R.bpOf(Js.textOf(v))}
}

export function parsePassiveExtractResponse(out: string): {ok: true; judgments: PassiveModelJudgments} | {ok: false; error: string} {
  const r = R.response(out)
  if (!r.ok) return {ok: false, error: r.msg}
  const d = readNoulBp(Js.get(r.v, 'has_decision_for_user'))
  const rev = readNoulBp(Js.get(r.v, 'has_artifact_for_user_review'))
  const sig = readNoulBp(Js.get(r.v, 'has_cross_agent_signal'))
  const cov = readNoulBp(Js.get(r.v, 'already_covered_by_open_post'))
  if (d.refused || rev.refused || sig.refused || cov.refused) {
    return {ok: false, error: 'decision model refused passive extraction'}
  }
  if (!d.present && !rev.present && !sig.present) {
    return {ok: false, error: 'missing passive extraction answers'}
  }
  return {
    ok: true,
    judgments: {
      pDecision: d.bp,
      pReview: rev.bp,
      pSignal: sig.bp,
      pCovered: cov.present ? cov.bp : 0,
    },
  }
}

// ---------------------------------------------------------------------------
// 3. Auto-resolution when user answers directly in an agent's terminal
// ---------------------------------------------------------------------------

export function buildResolutionCheckRequest(
  userMessage: string,
  openPosts: readonly PassiveOpenSummary[],
  opts?: R.DecisionOpts,
): {line: string; keyToPostId: Map<string, string>} {
  const keyToPostId = new Map<string, string>()
  const postEntries: string[] = []
  const questionEntries: string[] = []

  for (let i = 0; i < openPosts.length; i++) {
    const p = openPosts[i]!
    const key = `post_${i}`
    keyToPostId.set(key, p.id)
    postEntries.push(
      jsonField(
        key,
        Js.obj([
          jsonField('id', Js.str(p.id)),
          jsonField('kind', Js.str(p.kind)),
          jsonField('title', Js.str(clip(p.title, 140))),
          jsonField('body', Js.str(clip(p.body, 360))),
        ]),
      ),
    )
    questionEntries.push(
      jsonField(
        key,
        noulSpec(
          `Does \`user_message\` directly answer, approve, reject, or resolve open item \`open_items.${key}\`?`,
          'The user message directly addresses the question, decision, or review in this item (e.g. choosing an option, approving, rejecting, or giving concrete feedback on it).',
          'The user message is about a different task, asks a follow-up without deciding, or does not settle this item.',
        ),
      ),
    )
  }

  const stateJson = Js.obj([
    jsonField('user_message', Js.str(clip(userMessage, 1200))),
    jsonField('open_items', Js.obj(postEntries)),
  ])
  return {line: wrapDecisionRequest(stateJson, Js.obj(questionEntries), opts), keyToPostId}
}

export function parseResolutionCheckResponse(out: string, keyToPostId: ReadonlyMap<string, string>): string[] {
  const r = R.response(out)
  if (!r.ok) return []
  const resolved: string[] = []
  for (const [k, postId] of keyToPostId) {
    const n = readNoulBp(Js.get(r.v, k))
    if (n.present && !n.refused && n.bp >= FP.AUTO_RESOLVE_MIN_BP) {
      resolved.push(postId)
    }
  }
  return resolved
}

// ---------------------------------------------------------------------------
// 4. Deterministic heuristic fallback (when no decision model is configured/available)
// ---------------------------------------------------------------------------

const USER_ASK_RE =
  /\b(?:decide|decision|approve|approval|confirm|for you to judge|for tom|which option|would you like|should we|do you want|let me know|your call|needs your|review this|take a look|side-by-side)\b/i

const CROSS_AGENT_RE =
  /\b(?:blocker|blocked on|breaking change|contract|interface|schema|handoff|ready:|flawless|fault|milestone|completed|finished|merged|deployed|api changed)\b/i

export function scorePostHeuristic(post: FeedPostView, sub: FeedSubscriberProfile): SubscriberScore {
  const postText = `${post.title}\n${post.body}\n${post.tags.join(' ')}`
  if (sub.isUser) {
    if (post.kind === 'decision' || post.kind === 'question') {
      return {tier: 'urgent', scoreBp: 17500, reason: post.kind, source: 'heuristic'}
    }
    if (post.kind === 'review' || post.kind === 'blocker') {
      const hasVisual = post.media.some((m) => m.kind === 'image' || m.kind === 'video' || m.kind === 'audio')
      return {
        tier: post.kind === 'blocker' || hasVisual ? 'urgent' : 'queue',
        scoreBp: post.kind === 'blocker' ? 16500 : hasVisual ? 15000 : 11500,
        reason: hasVisual ? `${post.kind} with media` : post.kind,
        source: 'heuristic',
      }
    }
    if (post.media.some((m) => m.kind === 'image' || m.kind === 'video' || m.kind === 'audio')) {
      return {tier: 'queue', scoreBp: 10500, reason: 'media preview', source: 'heuristic'}
    }
    if (USER_ASK_RE.test(postText)) {
      return {tier: 'urgent', scoreBp: 15000, reason: 'needs user judgment', source: 'heuristic'}
    }
    if (post.kind === 'discovery') {
      return {tier: 'queue', scoreBp: 8500, reason: 'discovery', source: 'heuristic'}
    }
    return {tier: 'ignore', scoreBp: 2500, reason: 'routine update', source: 'heuristic'}
  }

  // Agent subscriber (cross-session, cross-project, cross-machine aware)
  let score = 0
  const reasons: string[] = []
  const subText = `${sub.name} ${sub.project} ${sub.title} ${sub.brief} ${sub.recent}`

  const relatedTree = (sub.parent && sub.parent === post.authorPane) || (post.authorPane && sub.id === post.authorPane)
  if (relatedTree) {
    score += 7500
    reasons.push('parent/child')
  }
  if (sub.project && post.project && sub.project.toLowerCase() === post.project.toLowerCase()) {
    score += 4500
    reasons.push('same project')
  }
  const overlap = FP.tokenOverlapRatio(postText, subText)
  if (overlap >= 0.4) {
    score += 8000
    reasons.push('strong topic match')
  } else if (overlap >= 0.2) {
    score += 5000
    reasons.push('topic match')
  }
  if (post.kind === 'blocker' || post.kind === 'decision') {
    score += 3500
    reasons.push(post.kind)
  } else if (post.kind === 'discovery') {
    score += 2000
  }
  if (post.tags.some((t) => t && subText.toLowerCase().includes(t.toLowerCase()))) {
    score += 5000
    reasons.push('tag match')
  }

  const clamped = Math.min(20000, score)
  const tier = FP.scoreTierOf(clamped)
  return {
    tier,
    scoreBp: clamped,
    reason: reasons.length > 0 ? reasons.join(', ') : 'heuristic',
    source: 'heuristic',
  }
}

export function passiveHeuristicJudgments(turnText: string, media: readonly FeedMedia[], alreadyCovered: boolean): PassiveModelJudgments {
  const trimmed = trim(turnText)
  if (trimmed.length < 24 && media.length === 0) {
    return {pDecision: 0, pReview: 0, pSignal: 0, pCovered: alreadyCovered ? 9000 : 0}
  }
  const hasVisual = media.some((m) => m.kind === 'image' || m.kind === 'video' || m.kind === 'audio')
  const asksUser = USER_ASK_RE.test(trimmed) || (trimmed.includes('?') && /\b(?:should|would|which|prefer|want|ok|okay|accept|fix|ship)\b/i.test(trimmed))
  const reviewCue = hasVisual && /\b(?:judge|review|look|check|compare|side-by-side|preview|watch|listen|hear|inspect|for you|for tom|v2|render|crop|audio|voice|track|mix)\b/i.test(trimmed)
  const signalCue = CROSS_AGENT_RE.test(trimmed)
  return {
    pDecision: asksUser ? 8200 : 1500,
    pReview: reviewCue || (hasVisual && trimmed.length >= 40) ? 7800 : 1000,
    pSignal: signalCue ? 7800 : 1500,
    pCovered: alreadyCovered ? 8500 : 500,
  }
}

export const TERMINAL_NOISE_LINE_RE =
  /^(?:[*✻✽✶✳✢·⏵⎿]\s*\S+\s+for\s+\d|esc to interrupt|\? for shortcuts|⏵⏵|bypass permissions|accept edits|auto mode on|⎿\s*Allowed by auto mode|⎿\s*For You feed is clear|Conversation compacted\b|Compacting conversation\b|Context compacted\b)/i

export function isTerminalNoiseLine(trimmed: string): boolean {
  if (!trimmed) return false
  if (/^[─━═\-_│┃╭╮╰╯┌┐└┘├┤┬┴┼\s]+$/.test(trimmed)) return true
  if (/[─━═]{4,}/.test(trimmed)) return true
  if (/^[❯>›$]\s*$/.test(trimmed)) return true
  if (/\[reflex feed:\s*\d+\s+urgent/i.test(trimmed)) return true
  if (TERMINAL_NOISE_LINE_RE.test(trimmed)) return true
  return false
}

const TITLE_NOISE_RE =
  /^(?:[⎿❯›⏵✻✽✶✳✢]|Allowed by auto mode|\[exited with code|\[reflex feed:|Bash\(|Read\(|Edit\(|Write\(|Running in the background|Worked for \d|Baked for \d|Conversation compacted|Compacting conversation|Context compacted)/i

const CODE_SNIPPET_TITLE_RE =
  /^(?:[a-zA-Z_][a-zA-Z0-9_]*\s*=\s*['"/({\[]|(?:python3?|bash|sh|zsh|node|bun|curl|git|cd|ls|cat|rg|sed|awk|echo|export|import|from|const|let|var|def|func|class)\s|```|\|)/

function stripTitleMarkdown(line: string): string {
  return line
    .replace(/\[([^\]]+)\]\((?:https?|file):\/\/[^)\s]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^[•⏺●*\-#>\s]+/, '')
    .trim()
}

export function summarizeTurnTitle(turnText: string, project: string, kind: FeedKind, media: readonly FeedMedia[]): string {
  const rawLines = turnText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isTerminalNoiseLine(l) && !TITLE_NOISE_RE.test(l) && !CODE_SNIPPET_TITLE_RE.test(l))
    .map((l) => ({
      isHeading: /^#{1,6}\s+/.test(l),
      text: stripTitleMarkdown(l),
    }))
    .filter((l) => l.text.length >= 6 && !isTerminalNoiseLine(l.text) && !TITLE_NOISE_RE.test(l.text) && !CODE_SNIPPET_TITLE_RE.test(l.text))
  // Skip a leading truncated mid-sentence tail fragment (e.g. "end-to-end.", "h.", or "eet with avatars...")
  const lines = rawLines.filter((l, idx) => !(idx === 0 && rawLines.length > 1 && (/^[a-z]/.test(l.text) || l.text.length < 18)))
  const candidates = lines.length > 0 ? lines : rawLines
  for (const l of candidates) {
    if (kind === 'decision' && (l.text.includes('?') || USER_ASK_RE.test(l.text))) return clip(l.text, 96)
    if (kind === 'review' && (l.text.includes('.') || /video|image|preview|shot|compare|crop/i.test(l.text))) return clip(l.text, 96)
  }
  const heading = candidates.find((l) => l.isHeading)
  if (heading) return clip(heading.text, 96)
  if (candidates[0]) return clip(candidates[0].text, 96)
  if (media[0]) return `${project ? project + ': ' : ''}Review ${media[0].displayPath}`
  return `${project || 'Agent'} ${kind}`
}
