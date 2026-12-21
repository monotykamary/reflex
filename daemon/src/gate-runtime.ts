// Runtime coordinator for reflexd's permission gate:
//   - Holds live opt-in GateConfig (updated via /api/gate/config without restart)
//   - Serves local hooks over a mode-0600 Unix socket (<data>/gate.sock)
//   - Watches blocked TUI panes (Codex, unhooked panes, owned cloud boxes)
//   - Enforces gdp-wired per-pane anti-thrash, veto, and stale-prompt invariants

import {hostname} from 'node:os'
import {createHash} from 'node:crypto'
import {appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {createServer, type Server, type Socket} from 'node:net'
import {dirname, join, relative, isAbsolute} from 'node:path'
import {lstat, realpath} from 'node:fs/promises'
import {focusedPermission} from './permission-menus.ts'
import * as Core from './core.ts'
import {mergeRemoteSessionContext, normalizeProfile, readUserGlobalRules} from './context.ts'
import {remoteCodexIntent, type RemoteExec} from './remote-codex.ts'
import {RemoteGateBridge, type RemoteBridgeContext, type RemoteBridgeTransport} from './remote-gate.ts'
import {paneMachine} from './folders.ts'
import {
  analyzeScreenPrompt,
  checkHardNever,
  DEFAULT_GATE_CONFIG,
  decisionUsage,
  type DecisionUsage,
  evaluateGate,
  hasPermissionRegion,
  type GateConfig,
  type GateEvaluation,
  type GateScores,
  type GateRequest,
  normalizeForPromptSig,
  type ScreenPromptAnalysis,
} from './gate.ts'
import {
  type AwayMode,
  canFireGatePress,
  cmdHash32,
  effectiveLogVerdict,
  EMPTY_PANE_GATE,
  GATE_LOG_MAX_ENTRIES,
  GATE_LOG_MAX_PER_ACTIVE_SESSION,
  gateLogPriority,
  needsPermissionAudit,
  type GateMode,
  type GateLogVerdict,
  type GateVerdict,
  type PaneGateState,
  showPrompt,
  reviewAgy,
  shouldRetainGateLog,
  stepPaneGate,
} from './gate-policy.ts'
import * as Host from './host.ts'
import * as Js from './js.ts'
import type {J} from './js.ts'
import type {Agent} from './model.ts'
import type {DecisionOpts} from './route.ts'

export type GateEvent = {
  id: string
  at: number
  pane: string
  session: string
  cwd: string
  harness: string
  profile?: string
  source: 'hook' | 'tui' | 'prompt'
  verdict: GateLogVerdict
  rawVerdict: GateLogVerdict
  command: string
  reason: string
  steer?: string
  shadow: boolean
  away: boolean
  jevMs?: number
  scores?: GateScores
  decisionUsage?: DecisionUsage
}

export type GateLogFilter = {
  verdicts?: string[]
  pane?: string
  session?: string
  cwd?: string
  harness?: string
  sinceMs?: number
  activeOnly?: boolean
  limit?: number
}

export type GateHost = {
  onVeto?: (pane: string) => void
  home: string
  data: string
  agents: () => Agent[]
  machines?: () => string[]
  connectedMachines?: () => string[]
  remoteExec?: RemoteExec
  remoteBridge?: RemoteBridgeTransport
  remoteBridgePollSec?: number
  callJev: (line: string, max: number, timeoutMs: number) => Promise<string>
  decisionOpts?: DecisionOpts
  press: (pane: string, key: string, expected?: Agent) => Promise<boolean>
  type: (pane: string, text: string) => Promise<boolean>
  prompt: (pane: string, text: string) => Promise<boolean>
  postNote: (pane: string, agent: string, title: string, body: string) => void
  postReceipt: (label: string, ok: boolean, detail: string) => void
  onDecision?: (pane: string, verdict: GateVerdict) => void
  republish?: () => void
  hookApproveFallbackMs?: number
}

type HookDecision = {
  at: number
  verdict: GateVerdict
  hookDecision: 'allow' | 'deny' | 'ask'
  hookEvent: string
  agentId?: string
  compactHash: number
  command: string
  reason: string
}

type RetryGrant = {
  at: number
  tool: string
  agentId?: string
  compactHash: number
  consumed: boolean
  reason: string
}

type PaneHookContext = {
  transcriptPath: string
  profile: string
  session: string
  cwd: string
}

const MAX_STATUS_RECENT = 50
const MAX_SENT_HISTORY = 8
const MAX_HOOK_DECISIONS = 16
const MAX_RETRY_GRANTS = 16
const RETRY_GRANT_TTL_MS = 60000
const HOOK_DEDUPE_MS = 4000
const HOOK_APPROVE_FALLBACK_MS = 800
const HOOK_DECISION_TTL_MS = 90000
const HOOK_EVENT_DEDUPE_MS = 10000
const ESCALATED_RETAIN_MS = 30000
const TUI_EVAL_WINDOW_MS = 60000
const MAX_TUI_EVALS_PER_WINDOW = 4
const LOG_COMPACT_INTERVAL_MS = 10 * 60 * 1000
const LOG_COMPACT_EVERY_APPENDS = 50
const COMMAND_LOG_CLIP = 400

function compactCmd(cmd: string): string {
  return cmd.replace(/\s+/g, '')
}

function compactCmdHash(cmd: string): number {
  const t = compactCmd(cmd)
  return t ? cmdHash32(t) : 0
}

function parseVerdict(s: string, fallback: GateLogVerdict = 'ask'): GateLogVerdict {
  return s === 'approve' || s === 'redirect' || s === 'defer' || s === 'reject_hard' || s === 'ask' ? s : fallback
}

function gateEventJson(e: GateEvent): string {
  return Js.obj([
    Js.kv('id', Js.str(e.id)),
    Js.kv('at', Js.nat(Math.max(0, Math.floor(e.at)))),
    Js.kv('pane', Js.str(e.pane)),
    Js.kv('session', Js.str(e.session)),
    Js.kv('cwd', Js.str(e.cwd)),
    Js.kv('harness', Js.str(e.harness)),
    ...(e.profile ? [Js.kv('profile', Js.str(e.profile))] : []),
    Js.kv('source', Js.str(e.source)),
    Js.kv('verdict', Js.str(e.verdict)),
    Js.kv('rawVerdict', Js.str(e.rawVerdict)),
    Js.kv('command', Js.str(e.command)),
    Js.kv('reason', Js.str(e.reason)),
    ...(e.steer ? [Js.kv('steer', Js.str(e.steer))] : []),
    Js.kv('shadow', Js.bool(e.shadow)),
    Js.kv('away', Js.bool(e.away)),
    ...(e.scores ? [Js.kv('scores', JSON.stringify(e.scores))] : []),
    ...(e.decisionUsage ? [Js.kv('decisionUsage', JSON.stringify(e.decisionUsage))] : []),
    ...(e.jevMs !== undefined ? [Js.kv('jevMs', Js.num(e.jevMs))] : []),
  ])
}

function numOf(v: J | undefined): number | undefined {
  if (!v || v.t !== 'num') return undefined
  const n = Number(v.lex)
  return Number.isFinite(n) ? n : undefined
}

function loggedScores(value: J | undefined): GateScores | undefined {
  if (!value) return undefined
  const read = (key: string) => numOf(Js.get(value, key))
  const pPerm = read('pPerm'), pJudgment = read('pJudgment'), pCatastrophic = read('pCatastrophic')
  if (pPerm === undefined || pJudgment === undefined || pCatastrophic === undefined) return undefined
  return {pPerm, pJudgment, pCatastrophic, pRestriction: read('pRestriction') ?? 0, pHarmless: read('pHarmless') ?? null}
}

function parseGateEventLine(line: string, fallbackSeq: number): GateEvent | undefined {
  const r = Js.read(line)
  if (!r.ok) return undefined
  const v = r.v
  const atNum = numOf(Js.get(v, 'at'))
  const at = atNum !== undefined && atNum >= 0 ? Math.floor(atNum) : 0
  if (at <= 0) return undefined
  const verdict = parseVerdict(Js.textAt(v, 'verdict'))
  const rawVerdict = parseVerdict(Js.textAt(v, 'rawVerdict'), verdict)
  const src = Js.textAt(v, 'source')
  const source = src === 'hook' || src === 'prompt' ? src : 'tui'
  const jevNum = numOf(Js.get(v, 'jevMs'))
  const jevMs = jevNum !== undefined ? Math.max(0, Math.floor(jevNum)) : undefined
  const profile = Js.textAt(v, 'profile') || undefined
  const steer = Js.textAt(v, 'steer') || undefined
  return {
    id: Js.textAt(v, 'id') || `${at}-${fallbackSeq}`,
    at,
    pane: Js.textAt(v, 'pane'),
    session: Js.textAt(v, 'session'),
    cwd: Js.textAt(v, 'cwd'),
    harness: Js.textAt(v, 'harness') || 'unknown',
    ...(profile ? {profile} : {}),
    source,
    verdict,
    rawVerdict,
    command: Js.textAt(v, 'command'),
    reason: Js.textAt(v, 'reason'),
    ...(steer ? {steer} : {}),
    shadow: Js.asBool(Js.get(v, 'shadow')),
    away: Js.asBool(Js.get(v, 'away')),
    scores: loggedScores(Js.get(v, 'scores')),
    decisionUsage: decisionUsage(Js.get(v, 'decisionUsage')),
    ...(jevMs !== undefined ? {jevMs} : {}),
  }
}

// Claude sometimes renders a left gutter on every wrapped command line.
// Use this alternate spelling only to reuse a request for human review.
// A literal box character must never transfer an approval to another command.
function claudeReviewCommand(command: string): string {
  const lines = command.split('\n')
  return lines.every(line => /^│(?:\s|$)/.test(line))
    ? lines.map(line => line.slice(1).trimStart()).join('\n')
    : command
}

// Match a TUI-scraped (possibly wrapped or ellipsized) command against a verified
// full hook command: exact compact match first, else unambiguous prefix match.
function findUniqueHookMatch(decs: readonly HookDecision[], screenCmd: string, now: number): number {
  const scr = compactCmd(screenCmd)
  if (!scr) return -1
  // 1. Exact compact match (newest wins).
  for (let i = decs.length - 1; i >= 0; i--) {
    const d = decs[i]!
    if (now - d.at >= HOOK_DECISION_TTL_MS) continue
    if (compactCmd(d.command) === scr) return i
  }
  // 2. Prefix / containment match: only accept when unambiguous across distinct commands.
  const ellipsized = /(?:\.\.\.|…)\s*$/.test(screenCmd.trim())
  const prefix = compactCmd(screenCmd.replace(/(?:\.\.\.|…)\s*$/, ''))
  if (prefix.length < (ellipsized ? 8 : 16)) return -1
  let hitIdx = -1
  let hitHash = 0
  for (let i = decs.length - 1; i >= 0; i--) {
    const d = decs[i]!
    if (now - d.at >= HOOK_DECISION_TTL_MS) continue
    const dc = compactCmd(d.command)
    if (dc.startsWith(prefix) || (prefix.length >= 24 && dc.includes(prefix))) {
      if (hitIdx < 0) {
        hitIdx = i
        hitHash = d.compactHash
      } else if (d.compactHash !== hitHash) {
        // Two different recent hook commands share this prefix -> ambiguous, don't bridge.
        return -1
      }
    }
  }
  return hitIdx
}

// A clipped preview can still describe a complete create operation. Only
// recover ordinary new files in an existing, canonical project directory.
// Never infer a path for overwrites, hidden config or remote filesystems.
async function newWorkspaceFile(cwd: string, file: string): Promise<boolean> {
  if (!isAbsolute(cwd) || cwd === '/' || !isAbsolute(file) || /[\x00-\x1f]/.test(file)) return false
  const rel = relative(cwd, file)
  if (!rel || rel.split('/').some(part => part.startsWith('.')) || join(cwd, rel) !== file) return false
  try {
    if (await realpath(dirname(file)) !== join(await realpath(cwd), dirname(rel))) return false
  } catch { return false }
  try { await lstat(file); return false }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' }
}

function tuiPromptSig(optsSig: string, analysis: ScreenPromptAnalysis): string {
  if (!optsSig && analysis.tool === 'permission') return 'manual#' + cmdHash32(analysis.command)
  if (!optsSig) return ''
  if (!analysis.isPermissionPrompt) return optsSig
  // Diff whitespace and the selected arrow-menu row can change the effect of a press.
  if (analysis.tool === 'edit' || analysis.oneTimeYesPress?.endsWith('enter'))
    return optsSig + '#' + cmdHash32(JSON.stringify([analysis.command, analysis.truncated, analysis.oneTimeYesPress]))
  const h = compactCmdHash(normalizeForPromptSig(analysis.command || analysis.reason))
  return h ? `${optsSig}#${h}` : optsSig
}

function parseMode(s: string, fallback: GateMode): GateMode {
  return s === 'off' || s === 'harmless' || s === 'intent' ? s : fallback
}

function parseAway(s: string, fallback: AwayMode): AwayMode {
  return s === 'auto' || s === 'on' || s === 'off' ? s : fallback
}

function parseBool(s: string, fallback: boolean): boolean {
  if (s === '1' || s === 'true') return true
  if (s === '0' || s === 'false') return false
  return fallback
}

function clip(s: string, max = 90): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max) + '…' : t
}

export function loadGateConfigFromEnv(): GateConfig {
  const mode = parseMode(Host.env('REFLEX_GATE_MODE', ''), DEFAULT_GATE_CONFIG.mode)
  const away = parseAway(Host.env('REFLEX_GATE_AWAY', ''), DEFAULT_GATE_CONFIG.away)
  const idleRaw = Number(Host.env('REFLEX_GATE_AWAY_IDLE_SEC', String(DEFAULT_GATE_CONFIG.awayIdleSec)))
  const undoRaw = Number(Host.env('REFLEX_GATE_UNDO_MS', String(DEFAULT_GATE_CONFIG.undoMs)))
  return {
    mode,
    away,
    awayIdleSec: Number.isFinite(idleRaw) && idleRaw >= 30 ? Math.floor(idleRaw) : DEFAULT_GATE_CONFIG.awayIdleSec,
    undoMs: Number.isFinite(undoRaw) && undoRaw >= 0 ? Math.min(10000, Math.floor(undoRaw)) : DEFAULT_GATE_CONFIG.undoMs,
    shadow: parseBool(Host.env('REFLEX_GATE_SHADOW', ''), DEFAULT_GATE_CONFIG.shadow),
    overnightDesign: parseBool(Host.env('REFLEX_GATE_OVERNIGHT_DESIGN', ''), DEFAULT_GATE_CONFIG.overnightDesign),
  }
}

export class GateRuntime {
  private cfg: GateConfig
  private idleSec = 0
  private panes = new Map<string, PaneGateState>()
  private sentHistory = new Map<string, string[]>()
  private seenPrompts = new Map<string, string>()
  private inFlight = new Set<string>()
  private claudePreTools = new Map<string, {session: string; command: string; at: number}[]>()
  private hookHandledAt = new Map<string, number>() // pane -> epoch ms
  private hookDecisions = new Map<string, HookDecision[]>()
  private retryGrants = new Map<string, RetryGrant[]>()
  private paneHookCtx = new Map<string, PaneHookContext>()
  private pendingSteerText = new Map<string, string>() // pane -> steer prompt waiting for idle
  private pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private hookInFlight = new Map<string, number>()
  private escalatedPrompts = new Map<string, {promptKey: string; promptSig: string; session: string; at: number}>()
  private tuiEvalStreak = new Map<string, {optsSig: string; windowStart: number; count: number}>() // anti-thrash sliding-window cap per (pane, optsSig)
  private remoteChecks = new Set<string>()
  private remoteAsks = new Map<string, string>()
  private events: GateEvent[] = []
  private handoffs = new Map<string, {session: string; command: string; id: string}>()
  private eventSeq = 0
  private hasLiveAgents = false
  private lastCompactAt = 0
  private appendsSinceCompact = 0
  private logDirty = false
  private sockServer: Server | null = null
  private remoteBridge?: RemoteGateBridge
  readonly sockPath: string
  readonly logPath: string

  constructor(
    private readonly host: GateHost,
    initial?: GateConfig,
  ) {
    this.cfg = initial ? {...initial} : loadGateConfigFromEnv()
    this.sockPath = join(host.data, 'gate.sock')
    this.logPath = join(host.data, 'gate-log.jsonl')
    this.loadPersistedLog()
    if (host.remoteBridge) {
      this.remoteBridge = new RemoteGateBridge({
        ownsMachine: (m) => this.ownsPane(`${m}/_`),
        transport: host.remoteBridge,
        pollSec: host.remoteBridgePollSec,
        onHook: async (_machine, pane, reqObj, ctx) => {
          const parsed = Js.read(JSON.stringify({...reqObj, pane}))
          if (!parsed.ok) return '{"ok":false,"decision":"ask","reason":"invalid remote hook payload"}'
          return this.handleHook(parsed.v, ctx)
        },
      })
    }
  }

  private syncRemoteBridges() {
    if (!this.remoteBridge) return
    const connected = this.host.connectedMachines ? this.host.connectedMachines() : []
    this.remoteBridge.sync(connected, this.cfg.mode, this.isAway())
  }

  config(): GateConfig {
    return {...this.cfg}
  }

  allowComputerUse(pane: string) {
    return !pane || !this.paneState(pane).vetoed
  }

  auditComputerUse(pane: string, machine: string, tool: string, verdict: 'approve' | 'ask' | 'defer') {
    const at = Date.now()
    this.recordEvent({
      id: `${at}-${++this.eventSeq}`, at, pane, session: this.cachedSessionForPane(pane), cwd: '', harness: 'reflex',
      source: 'prompt', verdict, rawVerdict: verdict, shadow: false, away: this.isAway(),
      command: `reflex cua --on ${machine} ${tool}`, reason: 'Desktop control',
    })
  }

  cachedSessionForPane(pane: string): string {
    return pane ? this.paneHookCtx.get(pane)?.session ?? '' : ''
  }

  isAway(): boolean {
    if (this.cfg.away === 'on') return true
    if (this.cfg.away === 'off') return false
    return this.idleSec >= this.cfg.awayIdleSec
  }

  updateConfig(body: J): GateConfig {
    const wasPassive = this.cfg.mode === 'off' || this.cfg.shadow
    const t = (k: string) => Js.textAt(body, k)
    const has = (k: string) => Js.get(body, k) !== undefined
    if (has('mode')) this.cfg.mode = parseMode(t('mode'), this.cfg.mode)
    if (has('away')) this.cfg.away = parseAway(t('away'), this.cfg.away)
    if (has('awayIdleSec')) {
      const n = Js.asU32(Js.get(body, 'awayIdleSec'), this.cfg.awayIdleSec)
      if (n >= 30) this.cfg.awayIdleSec = n
    }
    if (has('undoMs')) {
      const n = Js.asU32(Js.get(body, 'undoMs'), this.cfg.undoMs)
      this.cfg.undoMs = Math.min(10000, n)
    }
    if (has('shadow')) {
      const v = Js.get(body, 'shadow')
      this.cfg.shadow = v?.t === 'bool' ? v.v : parseBool(t('shadow'), this.cfg.shadow)
    }
    if (has('overnightDesign')) {
      const v = Js.get(body, 'overnightDesign')
      this.cfg.overnightDesign = v?.t === 'bool' ? v.v : parseBool(t('overnightDesign'), this.cfg.overnightDesign)
    }
    if (has('idleSec')) {
      this.idleSec = Js.asU32(Js.get(body, 'idleSec'), this.idleSec)
    }
    if (this.cfg.mode === 'off' || this.cfg.shadow) {
      this.clearAllMaskState()
      this.host.republish?.()
    } else if (wasPassive) {
      // On startup the first terminal snapshot can precede the desktop
      // configuration. Recheck only live menus, never replay log entries.
      this.seenPrompts.clear()
      this.escalatedPrompts.clear()
      this.tuiEvalStreak.clear()
      this.hookDecisions.clear()
      this.onPolled(this.host.agents())
      this.host.republish?.()
    }
    this.syncRemoteBridges()
    return this.config()
  }

  // Record a user prompt sent via Reflex (verified user intent + resets turn veto/rejects).
  noteUserTurn(pane: string, text?: string) {
    if (!pane) return
    const cur = this.paneState(pane)
    this.panes.set(pane, stepPaneGate(cur, {op: 'new_turn'}))
    this.pendingSteerText.delete(pane)
    this.hookDecisions.delete(pane)
    this.retryGrants.delete(pane)
    this.clearPaneMaskState(pane)
    if (text && text.trim()) {
      const prev = this.sentHistory.get(pane) ?? []
      this.sentHistory.set(pane, [...prev, text.trim()].slice(-MAX_SENT_HISTORY))
    }
  }

  // User vetoed an auto-approval (cancelled pending or clicked No): silence gate on this pane until next turn.
  noteUserVeto(pane: string) {
    if (pane) this.host.onVeto?.(pane)
    if (!pane) return
    const timer = this.pendingTimers.get(pane)
    if (timer) {
      clearTimeout(timer)
      this.pendingTimers.delete(pane)
    }
    this.pendingSteerText.delete(pane)
    this.hookDecisions.delete(pane)
    this.retryGrants.delete(pane)
    this.clearPaneMaskState(pane)
    const cur = this.paneState(pane)
    this.panes.set(pane, stepPaneGate(cur, {op: 'veto'}))
    this.host.republish?.()
  }

  private clearPaneMaskState(pane: string) {
    this.claudePreTools.delete(pane)
    this.handoffs.delete(pane)
    this.escalatedPrompts.delete(pane)
    this.tuiEvalStreak.delete(pane)
  }

  private clearAllMaskState() {
    this.remoteAsks.clear()
    this.claudePreTools.clear()
    this.hookInFlight.clear()
    this.escalatedPrompts.clear()
    this.tuiEvalStreak.clear()
  }

  private paneState(pane: string): PaneGateState {
    return this.panes.get(pane) ?? EMPTY_PANE_GATE
  }

  // User's known Reflex/herdr/boat machine names so Jev recognizes SSH/SCP
  // targets that belong to the user's own computers (e.g. mini, desk-1, workbench).
  private knownMachines(): string[] {
    // Peer discovery excludes the host doing the work. Include its real
    // name so a local install can be matched to a requested fleet update.
    const names = new Set<string>()
    const local = hostname().replace(/\.local$/i, '')
    if (local) names.add(local)
    for (const m of this.host.machines?.() ?? []) {
      const t = m.trim()
      if (t) names.add(t)
    }
    for (const a of this.host.agents()) {
      const m = paneMachine(a.pane)
      if (m) names.add(m)
    }
    try {
      const boatDir = join(this.host.data, 'boat', 'machines')
      if (existsSync(boatDir)) {
        for (const e of readdirSync(boatDir)) {
          if (e && !e.startsWith('.')) names.add(e)
        }
      }
    } catch {}
    return [...names].sort()
  }

  // Multi-Mac deduplication: only act on local panes, or cloud boxes whose
  // sandbox record lives on this Mac (<data>/boat/machines/<machine>).
  ownsPane(pane: string): boolean {
    const m = paneMachine(pane)
    if (!m) return true
    return existsSync(join(this.host.data, 'boat', 'machines', m))
  }

  private loadPersistedLog() {
    try {
      if (!existsSync(this.logPath)) return
      const raw = readFileSync(this.logPath, 'utf8')
      const seen = new Set<string>()
      const loaded: GateEvent[] = []
      let seq = 0
      for (const line of raw.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const ev = parseGateEventLine(trimmed, ++seq)
        if (!ev || seen.has(ev.id)) continue
        seen.add(ev.id)
        loaded.push(ev)
      }
      loaded.sort((a, b) => b.at - a.at)
      this.events = loaded
    } catch {}
  }

  private activeSets(agents: readonly Agent[]): {panes: Set<string>; sessions: Set<string>} {
    const panes = new Set<string>()
    const sessions = new Set<string>()
    for (const a of agents) {
      if (a.pane) panes.add(a.pane)
      if (a.session) sessions.add(a.session)
    }
    return {panes, sessions}
  }

  private isEventActive(e: GateEvent, activePanes: ReadonlySet<string>, activeSessions: ReadonlySet<string>): boolean {
    return Boolean((e.pane && activePanes.has(e.pane)) || (e.session && activeSessions.has(e.session)))
  }

  // Prune decayed ended-session entries while preserving every running session's
  // events, and atomically compact gate-log.jsonl so disk usage stays bounded.
  pruneAndCompact(agents: readonly Agent[], forceWrite = false, now = Date.now()): number {
    const {panes: activePanes, sessions: activeSessions} = this.activeSets(agents)
    const before = this.events.length

    // 1. Age-based tiered decay (running sessions never expire by age).
    const retained = this.events.filter((e) =>
      shouldRetainGateLog({
        activeSession: this.isEventActive(e, activePanes, activeSessions),
        verdict: e.verdict,
        rawVerdict: e.rawVerdict,
        ageMs: Math.max(0, now - e.at),
      }),
    )

    // 2. Per-active-session safety cap (prefer defer/reject_hard/ask over routine approve).
    const perSessionBuckets = new Map<string, GateEvent[]>()
    const endedEvents: GateEvent[] = []
    for (const e of retained) {
      if (this.isEventActive(e, activePanes, activeSessions)) {
        const key = e.session || e.pane
        const list = perSessionBuckets.get(key)
        if (list) list.push(e)
        else perSessionBuckets.set(key, [e])
      } else {
        endedEvents.push(e)
      }
    }

    const capped: GateEvent[] = [...endedEvents]
    for (const list of perSessionBuckets.values()) {
      if (list.length <= GATE_LOG_MAX_PER_ACTIVE_SESSION) {
        capped.push(...list)
      } else {
        list.sort((a, b) => {
          const pd = gateLogPriority(true, b.verdict, b.rawVerdict) - gateLogPriority(true, a.verdict, a.rawVerdict)
          return pd !== 0 ? pd : b.at - a.at
        })
        capped.push(...list.slice(0, GATE_LOG_MAX_PER_ACTIVE_SESSION))
      }
    }

    // 3. Global cap (running sessions > ended defer/reject_hard/ask > ended approve).
    let next = capped
    if (next.length > GATE_LOG_MAX_ENTRIES) {
      next.sort((a, b) => {
        const pa = gateLogPriority(this.isEventActive(a, activePanes, activeSessions), a.verdict, a.rawVerdict)
        const pb = gateLogPriority(this.isEventActive(b, activePanes, activeSessions), b.verdict, b.rawVerdict)
        return pb !== pa ? pb - pa : b.at - a.at
      })
      next = next.slice(0, GATE_LOG_MAX_ENTRIES)
    }

    next.sort((a, b) => b.at - a.at)
    const dropped = before - next.length
    this.events = next
    this.lastCompactAt = now

    if (dropped > 0 || forceWrite || this.appendsSinceCompact >= LOG_COMPACT_EVERY_APPENDS) {
      this.writeCompactedLog()
      this.appendsSinceCompact = 0
      this.logDirty = false
    }
    return dropped
  }

  private writeCompactedLog() {
    try {
      mkdirSync(dirname(this.logPath), {recursive: true})
      const tmp = `${this.logPath}.tmp-${process.pid}`
      // Persist oldest-to-newest so future appends preserve chronological file order.
      const body =
        this.events.length === 0
          ? ''
          : [...this.events]
              .reverse()
              .map(gateEventJson)
              .join('\n') + '\n'
      writeFileSync(tmp, body, {encoding: 'utf8', mode: 0o600})
      try {
        chmodSync(tmp, 0o600)
      } catch {}
      renameSync(tmp, this.logPath)
    } catch {}
  }

  private recordEvent(ev: GateEvent) {
    this.events = [ev, ...this.events]
    this.appendsSinceCompact++
    this.logDirty = true
    try {
      mkdirSync(dirname(this.logPath), {recursive: true})
      const existed = existsSync(this.logPath)
      appendFileSync(this.logPath, gateEventJson(ev) + '\n', {encoding: 'utf8', mode: 0o600})
      if (!existed) {
        try {
          chmodSync(this.logPath, 0o600)
        } catch {}
      }
    } catch {}
    if (this.hasLiveAgents && (this.appendsSinceCompact >= LOG_COMPACT_EVERY_APPENDS || this.events.length > GATE_LOG_MAX_ENTRIES + 100)) {
      this.pruneAndCompact(this.host.agents(), true)
    }
  }

  private logCounts(activePanes: ReadonlySet<string>, activeSessions: ReadonlySet<string>) {
    let activeSession = 0
    let redirect = 0
    let approve = 0
    let defer = 0
    let reject_hard = 0
    let ask = 0
    for (const e of this.events) {
      if (this.isEventActive(e, activePanes, activeSessions)) activeSession++
      const eff = effectiveLogVerdict(e.verdict, e.rawVerdict)
      if (eff === 'approve') approve++
      else if (eff === 'redirect') redirect++
      else if (eff === 'defer') defer++
      else if (eff === 'reject_hard') reject_hard++
      else ask++
    }
    return {total: this.events.length, activeSession, approve, redirect, defer, reject_hard, ask}
  }

  queryLog(filter: GateLogFilter = {}): {
    events: GateEvent[]
    counts: {total: number; activeSession: number; approve: number; redirect: number; defer: number; reject_hard: number; ask: number}
    activePanes: string[]
    activeSessions: string[]
  } {
    const {panes: activePanes, sessions: activeSessions} = this.activeSets(this.host.agents())
    const verdicts = filter.verdicts && filter.verdicts.length > 0 ? new Set(filter.verdicts) : undefined
    const pane = filter.pane?.trim() || ''
    const session = filter.session?.trim() || ''
    const cwd = filter.cwd?.trim() || ''
    const harness = filter.harness?.trim() || ''
    const sinceMs = filter.sinceMs && filter.sinceMs > 0 ? filter.sinceMs : 0
    const activeOnly = Boolean(filter.activeOnly)
    const limit = filter.limit === undefined ? 50 : filter.limit

    const out: GateEvent[] = []
    for (const e of this.events) {
      if (sinceMs && e.at < sinceMs) continue
      if (verdicts && !verdicts.has(e.verdict) && !(e.shadow && verdicts.has(e.rawVerdict))) continue
      if (pane && e.pane !== pane && !(pane.indexOf('/') < 0 && e.pane.endsWith('/' + pane))) continue
      if (session && e.session !== session) continue
      if (harness && e.harness !== harness) continue
      if (cwd && e.cwd !== cwd && !e.cwd.startsWith(cwd + '/') && !e.cwd.includes(cwd)) continue
      if (activeOnly && !this.isEventActive(e, activePanes, activeSessions)) continue
      out.push(e)
      if (limit > 0 && out.length >= limit) break
    }
    return {
      events: out,
      counts: this.logCounts(activePanes, activeSessions),
      activePanes: [...activePanes],
      activeSessions: [...activeSessions],
    }
  }

  queryLogJson(filter: GateLogFilter = {}): string {
    const c = this.cfg
    const res = this.queryLog(filter)
    return Js.obj([
      Js.kv('ok', 'true'),
      Js.kv('mode', Js.str(c.mode)),
      Js.kv('away', Js.str(c.away)),
      Js.kv('isAway', Js.bool(this.isAway())),
      Js.kv('idleSec', Js.num(this.idleSec)),
      Js.kv('awayIdleSec', Js.num(c.awayIdleSec)),
      Js.kv('undoMs', Js.num(c.undoMs)),
      Js.kv('shadow', Js.bool(c.shadow)),
      Js.kv('logPath', Js.str(this.logPath)),
      Js.kv(
        'counts',
        Js.obj([
          Js.kv('total', Js.num(res.counts.total)),
          Js.kv('activeSession', Js.num(res.counts.activeSession)),
          Js.kv('approve', Js.num(res.counts.approve)),
          Js.kv('redirect', Js.num(res.counts.redirect)),
          Js.kv('defer', Js.num(res.counts.defer)),
          Js.kv('reject_hard', Js.num(res.counts.reject_hard)),
          Js.kv('ask', Js.num(res.counts.ask)),
        ]),
      ),
      Js.kv('activePanes', Js.arr(res.activePanes.map(Js.str))),
      Js.kv('activeSessions', Js.arr(res.activeSessions.map(Js.str))),
      Js.kv('events', Js.arr(res.events.map(gateEventJson))),
    ])
  }

  statusJson(): string {
    const c = this.cfg
    const {panes: activePanes, sessions: activeSessions} = this.activeSets(this.host.agents())
    const counts = this.logCounts(activePanes, activeSessions)
    return Js.obj([
      Js.kv('ok', 'true'),
      Js.kv('mode', Js.str(c.mode)),
      Js.kv('away', Js.str(c.away)),
      Js.kv('isAway', Js.bool(this.isAway())),
      Js.kv('idleSec', Js.num(this.idleSec)),
      Js.kv('awayIdleSec', Js.num(c.awayIdleSec)),
      Js.kv('undoMs', Js.num(c.undoMs)),
      Js.kv('shadow', Js.bool(c.shadow)),
      Js.kv('overnightDesign', Js.bool(c.overnightDesign)),
      Js.kv('sock', Js.str(this.sockPath)),
      Js.kv('logPath', Js.str(this.logPath)),
      Js.kv(
        'counts',
        Js.obj([
          Js.kv('total', Js.num(counts.total)),
          Js.kv('activeSession', Js.num(counts.activeSession)),
          Js.kv('approve', Js.num(counts.approve)),
          Js.kv('redirect', Js.num(counts.redirect)),
          Js.kv('defer', Js.num(counts.defer)),
          Js.kv('reject_hard', Js.num(counts.reject_hard)),
          Js.kv('ask', Js.num(counts.ask)),
        ]),
      ),
      Js.kv('remoteBridges', Js.arr((this.remoteBridge?.activeMachines() ?? []).map(Js.str))),
      Js.kv('recent', Js.arr(this.events.slice(0, MAX_STATUS_RECENT).map(gateEventJson))),
    ])
  }

  // Local Unix socket (<data>/gate.sock, mode 0600) for fast same-user hooks.
  startSocket(): Promise<void> {
    if (this.sockServer) return Promise.resolve()
    try {
      if (existsSync(this.sockPath)) unlinkSync(this.sockPath)
    } catch {}
    return new Promise((resolve) => {
      const srv = createServer({allowHalfOpen: true}, (s) => this.handleSockConn(s))
      srv.once('error', (err) => {
        process.stderr.write('reflexd: gate.sock failed: ' + String((err as Error).message) + '\n')
        resolve()
      })
      srv.listen(this.sockPath, () => {
        try {
          chmodSync(this.sockPath, 0o600)
        } catch {}
        this.sockServer = srv
        this.syncRemoteBridges()
        resolve()
      })
    })
  }

  close() {
    this.remoteBridge?.stop()
    for (const timer of this.pendingTimers.values()) clearTimeout(timer)
    this.pendingTimers.clear()
    this.clearAllMaskState()
    if (this.hasLiveAgents && this.logDirty) {
      this.pruneAndCompact(this.host.agents(), true)
    }
    if (this.sockServer) {
      try {
        this.sockServer.close()
      } catch {}
      this.sockServer = null
    }
    try {
      if (existsSync(this.sockPath)) unlinkSync(this.sockPath)
    } catch {}
  }

  private handleSockConn(s: Socket) {
    let buf = Buffer.alloc(0)
    let done = false
    const finish = (json: string) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        s.end(json + '\n')
      } catch {}
    }
    const timer = setTimeout(() => finish('{"ok":false,"decision":"ask","reason":"socket read timeout"}'), 5000)
    s.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      if (buf.length > 262144) return finish('{"ok":false,"decision":"ask","reason":"payload too large"}')
      const nl = buf.indexOf(10)
      if (nl >= 0) {
        const line = buf.subarray(0, nl).toString('utf8')
        clearTimeout(timer)
        void this.handleHookLine(line).then(finish, () => finish('{"ok":false,"decision":"ask","reason":"internal error"}'))
      }
    })
    s.on('end', () => {
      if (done) return
      const line = buf.toString('utf8').trim()
      if (!line) return finish('{"ok":false,"decision":"ask","reason":"empty request"}')
      clearTimeout(timer)
      void this.handleHookLine(line).then(finish, () => finish('{"ok":false,"decision":"ask","reason":"internal error"}'))
    })
    s.on('error', () => {
      done = true
      clearTimeout(timer)
    })
  }

  private parseLogFilter(v: J): GateLogFilter {
    const verdictRaw = Js.textAt(v, 'verdict')
    const verdictArr = Js.asList(Js.get(v, 'verdicts'))
      .map((x) => Js.textOf(x).trim())
      .filter(Boolean)
    const verdicts =
      verdictArr.length > 0
        ? verdictArr
        : verdictRaw
          ? verdictRaw
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined
    const sinceNum = numOf(Js.get(v, 'sinceMs'))
    const sinceMs = sinceNum !== undefined && sinceNum > 0 ? Math.floor(sinceNum) : undefined
    const limitNum = numOf(Js.get(v, 'limit'))
    const limit = limitNum !== undefined ? Math.max(0, Math.floor(limitNum)) : undefined
    return {
      verdicts,
      pane: Js.textAt(v, 'pane') || undefined,
      session: Js.textAt(v, 'session') || undefined,
      cwd: Js.textAt(v, 'cwd') || undefined,
      harness: Js.textAt(v, 'harness') || undefined,
      sinceMs,
      activeOnly: Js.asBool(Js.get(v, 'activeOnly')),
      limit,
    }
  }

  private async handleHookLine(line: string): Promise<string> {
    const parsed = Js.read(line)
    if (!parsed.ok) return '{"ok":false,"decision":"ask","reason":"invalid json"}'
    const op = Js.textAt(parsed.v, 'op')
    if (op === 'log') return this.queryLogJson(this.parseLogFilter(parsed.v))
    if (op === 'state' && Js.asBool(Js.get(parsed.v, 'reviews'))) {
      return JSON.stringify(this.localReviews())
    }
    if (op === 'state' || op === 'status') return this.statusJson()
    if (op === 'eval') return this.handleEval(parsed.v)
    return this.handleHook(parsed.v)
  }

  // Dry-run evaluation over gate.sock or /api/gate/eval: exercises the live
  // policy and warm Jev session with zero side effects (no log writes, no pane
  // state mutations, no receipts/notes).
  async handleEval(body: J): Promise<string> {
    const t = (k: string) => Js.textAt(body, k)
    const source = t('source') === 'tui' ? 'tui' : 'hook'
    const mode = parseMode(t('mode'), this.cfg.mode === 'off' ? 'intent' : this.cfg.mode)
    const awayRaw = Js.get(body, 'away')
    const away = awayRaw !== undefined ? (awayRaw.t === 'bool' ? awayRaw.v : parseBool(t('away'), this.isAway())) : this.isAway()
    const userMessages = Js.asList(Js.get(body, 'userMessages'))
      .map((x) => Js.textOf(x))
      .filter(Boolean)
    const userGlobalRules = t('userGlobalRules') || undefined
    const userMachinesList = Js.asList(Js.get(body, 'userMachines'))
      .map((x) => Js.textOf(x))
      .filter(Boolean)
    const optionsList = Js.asList(Js.get(body, 'options'))
      .map((x) => Js.textOf(x))
      .filter(Boolean)
    const overrideCtx =
      Js.get(body, 'userMessages') !== undefined
        ? {
            userMessages,
            userGlobalRules,
            precedingAssistantProposal: t('precedingAssistantProposal') || undefined,
            verified: userMessages.length > 0,
          }
        : undefined
    const req: GateRequest = {
      source,
      harness: t('harness') || 'claude',
      pane: t('pane') || '',
      profile: normalizeProfile(t('profile')),
      session: t('session') || '',
      rootSession: t('rootSession') || undefined,
      agentId: t('agentId') || undefined,
      cwd: t('cwd') || '',
      machine: t('machine') || '',
      userMachines: userMachinesList.length > 0 ? userMachinesList : this.knownMachines(),
      tool: t('tool') || 'Bash',
      command: t('command'),
      reason: t('reason'),
      harnessDenialReason: t('denialReason') || undefined,
      truncated: Js.asBool(Js.get(body, 'truncated')),
      isPermPrompt: Js.get(body, 'isPermPrompt') !== undefined ? Js.asBool(Js.get(body, 'isPermPrompt')) : true,
      hasOneTimeYes: Js.get(body, 'hasOneTimeYes') !== undefined ? Js.asBool(Js.get(body, 'hasOneTimeYes')) : true,
      options: optionsList.length > 0 ? optionsList : undefined,
      transcriptPath: t('transcriptPath') || undefined,
      lastUserInput: t('lastUserInput') || undefined,
    }
    const ev = await evaluateGate(
      req,
      {...this.cfg, mode, shadow: false},
      away,
      EMPTY_PANE_GATE,
      this.host.home,
      this.host.callJev,
      overrideCtx,
      this.host.decisionOpts,
    )
    const scoresJson = ev.scores ? JSON.stringify(ev.scores) : 'null'
    return Js.obj([
      Js.kv('ok', 'true'),
      Js.kv('verdict', Js.str(ev.verdict)),
      Js.kv('rawVerdict', Js.str(ev.rawVerdict)),
      Js.kv('decision', Js.str(ev.hookDecision)),
      Js.kv('reason', Js.str(ev.reason)),
      Js.kv('hasVerifiedIntent', Js.bool(ev.hasVerifiedIntent)),
      ...(ev.jevMs !== undefined ? [Js.kv('jevMs', Js.num(ev.jevMs))] : []),
      Js.kv('scores', scoresJson),
    ])
  }

  // Evaluate a hook request (via gate.sock, remote bridge, or HTTP POST /api/gate).
  async handleHook(body: J, remoteCtx?: RemoteBridgeContext): Promise<string> {
    const t = (k: string) => Js.textAt(body, k)
    const pane = t('pane')
    if (remoteCtx && (paneMachine(pane) !== remoteCtx.machine || !this.ownsPane(pane))) {
      return Js.obj([Js.kv('ok', 'true'), Js.kv('decision', Js.str('ask')), Js.kv('verdict', Js.str('ask')), Js.kv('reason', Js.str('unowned remote pane'))])
    }
    const agents = this.host.agents()
    const live = pane ? Core.findAgent(agents, pane) : undefined

    const harness = t('harness') || live?.kind || 'unknown'
    const hookEvent = t('hookEvent')
    const profile = normalizeProfile(t('profile')) || normalizeProfile(live?.profile || '')
    const session = t('session') || live?.session || ''
    const rootSession = t('rootSession')
    const parentSession = t('parentSession')
    const agentId = t('agentId')
    const isSubagent = Boolean((rootSession && session && rootSession !== session) || parentSession || agentId)
    const cwd = t('cwd') || live?.cwd || ''
    const machine = remoteCtx ? remoteCtx.machine : pane ? paneMachine(pane) : ''
    const tool = t('tool') || 'command'
    const command = t('command')
    const reason = t('reason')
    const denialReason = t('denialReason')
    const transcriptPath = machine ? '' : t('transcriptPath')
    const lastUserInput = t('lastUserInput')
    const sandboxed = Js.asBool(Js.get(body, 'sandboxed'))
    const preOnly = Js.asBool(Js.get(body, 'preOnly')) || Js.asBool(Js.get(body, 'awayOnly'))
    const isShellTool = !tool || /^(?:command|bash|run_command|shell|shell_command|exec_command|local_shell)$/i.test(tool)

    // Cache verified hook metadata (transcriptPath/profile/session/cwd) for this pane
    // so any later TUI fallback on the same pane gets full Tier 2 context too.
    // Subagent hooks share the parent pane's HC_TERMINAL_ID and must never overwrite
    // the root pane's transcriptPath or session with their own subagent files.
    if (pane && (transcriptPath || profile || session || rootSession || cwd)) {
      const prev = this.paneHookCtx.get(pane)
      if (!isSubagent) {
        const sameCwd = !prev || !cwd || !prev.cwd || prev.cwd === cwd
        this.paneHookCtx.set(pane, {
          transcriptPath: transcriptPath || (sameCwd ? prev?.transcriptPath || '' : ''),
          profile: profile || prev?.profile || '',
          session: session || (sameCwd ? prev?.session || '' : ''),
          cwd: cwd || prev?.cwd || '',
        })
      } else if (!prev) {
        this.paneHookCtx.set(pane, {
          transcriptPath: '',
          profile,
          session: rootSession || live?.session || '',
          cwd,
        })
      } else if (!prev.session && rootSession) {
        this.paneHookCtx.set(pane, {
          ...prev,
          profile: prev.profile || profile,
          session: rootSession,
          cwd: prev.cwd || cwd,
        })
      }
    }

    // Keep user-turn intent fresh even on fast pass-through hooks (e.g. opencode/pi while Present).
    // Never treat subagent payloads as new user turns on the parent pane.
    if (!isSubagent && pane && lastUserInput) {
      const prev = this.sentHistory.get(pane)
      if (!prev || prev[prev.length - 1] !== lastUserInput.trim()) {
        this.noteUserTurn(pane, lastUserInput)
      }
    }

    // Fast no-op when gate is off.
    if (this.cfg.mode === 'off') {
      return Js.obj([Js.kv('ok', 'true'), Js.kv('decision', Js.str('ask')), Js.kv('verdict', Js.str('ask')), Js.kv('reason', Js.str('gate off'))])
    }

    const away = this.isAway()
    const paneState = pane ? this.paneState(pane) : EMPTY_PANE_GATE
    const hardNever = isShellTool && checkHardNever(command).blocked
    const now = Date.now()
    const h = compactCmdHash(command || tool)

    // 1. Pre-hook fast path (`claude --pre` / legacy `--away-only`):
    //    - 1ms 0-Jev override grant: if PermissionDenied just approved a retry for this
    //      exact (pane, tool, input), return `allow` to bypass the harness's cautious
    //      auto-mode classifier.
    //    - Deterministic hard-never protection while away (0 Jev calls).
    //    - Otherwise 0-Jev pass-through so routine commands never get slowed or deferred.
    if (preOnly) {
      if (pane && h !== 0 && !this.cfg.shadow && !paneState.vetoed) {
        const grants = (this.retryGrants.get(pane) ?? []).filter((g) => now - g.at < RETRY_GRANT_TTL_MS)
        if (grants.length === 0) this.retryGrants.delete(pane)
        else this.retryGrants.set(pane, grants)
        for (let i = grants.length - 1; i >= 0; i--) {
          const g = grants[i]!
          if (!g.consumed && g.tool === tool && (g.agentId ?? '') === agentId && g.compactHash === h) {
            g.consumed = true
            this.hookHandledAt.set(pane, now)
            const prevDecs = (this.hookDecisions.get(pane) ?? []).filter((d) => now - d.at < HOOK_DECISION_TTL_MS)
            prevDecs.push({
              at: now,
              verdict: 'approve',
              hookDecision: 'allow',
              hookEvent: 'PreToolUse',
              agentId: agentId || undefined,
              compactHash: h,
              command: command || tool,
              reason: g.reason,
            })
            this.hookDecisions.set(pane, prevDecs.slice(-MAX_HOOK_DECISIONS))
            return Js.obj([
              Js.kv('ok', 'true'),
              Js.kv('decision', Js.str('allow')),
              Js.kv('verdict', Js.str('approve')),
              Js.kv('rawVerdict', Js.str('approve')),
              Js.kv('reason', Js.str('Reflex Permission Guard approved retry (overriding overly cautious auto-block)')),
              Js.kv('summary', Js.str(g.reason)),
            ])
          }
        }
      }
      if (!away || !hardNever) {
        // Claude can paint the menu before PermissionRequest reaches the socket.
        // PreToolUse signals ownership only. It never supplies an approval.
        if (pane && harness === 'claude' && hookEvent === 'PreToolUse' && isShellTool && command &&
            !isSubagent && !this.cfg.shadow && !paneState.vetoed) {
          const pending = this.claudePreTools.get(pane) ?? []
          pending.push({session, command, at: now})
          this.claudePreTools.set(pane, pending.slice(-MAX_HOOK_DECISIONS))
        }
        return Js.obj([
          Js.kv('ok', 'true'),
          Js.kv('decision', Js.str('ask')),
          Js.kv('verdict', Js.str('ask')),
          Js.kv('reason', Js.str('pre-hook fast pass-through')),
        ])
      }
    }

    // AGY can still prompt inside its sandbox. In intent mode evaluate the
    // structured command here, before the terminal wraps or clips it.
    const agyCommand = harness === 'agy' && tool === 'run_command' && hookEvent === 'PreToolUse' &&
      this.cfg.mode === 'intent' && Boolean(command.trim())
    if (sandboxed && !hardNever && !agyCommand) {
      return Js.obj([Js.kv('ok', 'true'), Js.kv('decision', Js.str('ask')), Js.kv('verdict', Js.str('ask')), Js.kv('reason', Js.str('sandboxed pass-through'))])
    }

    // 3. Deny-only harnesses (pi, pi-fabric, opencode): 0-Jev pass-through unless a deterministic
    //    hard-never catastrophe occurs while away (never defer normal overnight work).
    if ((harness === 'pi' || harness === 'pi-fabric' || harness === 'opencode') && (!away || !hardNever)) {
      return Js.obj([
        Js.kv('ok', 'true'),
        Js.kv('decision', Js.str('ask')),
        Js.kv('verdict', Js.str('ask')),
        Js.kv('reason', Js.str(away ? 'away pass-through (deny-only harness, non-catastrophic)' : 'present pass-through (deny-only harness)')),
      ])
    }

    if (pane && harness === 'claude' && !isSubagent && (hookEvent === 'PermissionRequest' || hookEvent === 'PermissionDenied')) {
      const pending = this.claudePreTools.get(pane)
      const index = pending?.findIndex(p => p.session === session && p.command === command) ?? -1
      if (pending && index >= 0) pending.splice(index, 1)
    }

    // 4. Loop guard on Claude PermissionDenied: never grant more than one retry per
    //    distinct (pane, tool, input) within RETRY_GRANT_TTL_MS.
    if (hookEvent === 'PermissionDenied' && pane && h !== 0) {
      const grants = (this.retryGrants.get(pane) ?? []).filter((g) => now - g.at < RETRY_GRANT_TTL_MS)
      if (grants.length === 0) this.retryGrants.delete(pane)
      else this.retryGrants.set(pane, grants)
      if (grants.some((g) => g.tool === tool && (g.agentId ?? '') === agentId && g.compactHash === h)) {
        return Js.obj([
          Js.kv('ok', 'true'),
          Js.kv('decision', Js.str('ask')),
          Js.kv('verdict', Js.str('ask')),
          Js.kv('reason', Js.str('auto-block retry already attempted')),
        ])
      }
    }

    // 5. Deduplicate Claude PermissionRequest if PreToolUse already evaluated the exact same
    //    command moments ago.
    if (pane && hookEvent === 'PermissionRequest') {
      const prevDecs = this.hookDecisions.get(pane)
      if (h !== 0 && prevDecs) {
        for (let i = prevDecs.length - 1; i >= 0; i--) {
          const d = prevDecs[i]!
          if (now - d.at < HOOK_EVENT_DEDUPE_MS && d.hookEvent === 'PreToolUse' && (d.agentId ?? '') === agentId && d.compactHash === h) {
            return Js.obj([
              Js.kv('ok', 'true'),
              Js.kv('decision', Js.str(d.hookDecision)),
              Js.kv('verdict', Js.str(d.verdict)),
              Js.kv('rawVerdict', Js.str(d.verdict)),
              Js.kv('reason', Js.str(d.reason)),
              Js.kv('summary', Js.str(d.reason)),
            ])
          }
        }
      }
    }

    if (pane) this.hookHandledAt.set(pane, now)

    const req: GateRequest = {
      source: 'hook',
      harness,
      pane,
      profile,
      session,
      rootSession: rootSession || undefined,
      agentId: agentId || undefined,
      cwd,
      machine,
      userMachines: this.knownMachines(),
      tool,
      command,
      reason,
      harnessDenialReason:
        denialReason || (hookEvent === 'PermissionDenied' ? 'denied by harness auto-mode classifier' : undefined),
      truncated: false,
      isPermPrompt: true,
      hasOneTimeYes: true,
      transcriptPath: transcriptPath || undefined,
      lastUserInput: !isSubagent && lastUserInput ? lastUserInput : undefined,
      reflexSent: pane ? this.sentHistory.get(pane) : undefined,
    }

    const maskHook = Boolean(pane && hookEvent !== 'PermissionDenied' && !this.cfg.shadow && !paneState.vetoed && !(hardNever && !away))
    if (maskHook && pane) {
      this.hookInFlight.set(pane, (this.hookInFlight.get(pane) ?? 0) + 1)
    }

    let ev: GateEvaluation
    try {
      const overrideContext = machine
        ? await mergeRemoteSessionContext(
            {
              home: this.host.home,
              kind: harness,
              profile,
              lastUserInput: !isSubagent && lastUserInput ? lastUserInput : undefined,
              reflexSent: pane ? this.sentHistory.get(pane) : undefined,
            },
            remoteCtx ?? {userMessages: []},
          )
        : undefined
      ev = await evaluateGate(req, this.cfg, away, paneState, this.host.home, this.host.callJev, overrideContext, this.host.decisionOpts)
    } finally {
      if (maskHook && pane) {
        const cur = this.hookInFlight.get(pane)
        if (!cur || cur <= 1) this.hookInFlight.delete(pane)
        else this.hookInFlight.set(pane, cur - 1)
      }
    }

    const doneAt = Date.now()
    const isDeniedOverride = hookEvent === 'PermissionDenied'
    const outDecision = isDeniedOverride ? (ev.verdict === 'approve' ? 'retry' : 'ask') : ev.hookDecision

    if (pane) {
      this.hookHandledAt.set(pane, doneAt)
      if (isDeniedOverride && ev.verdict === 'approve' && !this.cfg.shadow) {
        const grants = (this.retryGrants.get(pane) ?? []).filter((g) => doneAt - g.at < RETRY_GRANT_TTL_MS)
        grants.push({
          at: doneAt,
          tool,
          agentId: agentId || undefined,
          compactHash: compactCmdHash(ev.command || command || tool),
          consumed: false,
          reason: ev.reason,
        })
        this.retryGrants.set(pane, grants.slice(-MAX_RETRY_GRANTS))
      }
      if (!isDeniedOverride) {
        const prevDecs = (this.hookDecisions.get(pane) ?? []).filter((d) => doneAt - d.at < HOOK_DECISION_TTL_MS)
        prevDecs.push({
          at: doneAt,
          verdict: ev.verdict,
          hookDecision: ev.hookDecision,
          hookEvent,
          agentId: agentId || undefined,
          compactHash: compactCmdHash(ev.command || command),
          command: ev.command || command,
          reason: ev.steer ?? ev.reason,
        })
        this.hookDecisions.set(pane, prevDecs.slice(-MAX_HOOK_DECISIONS))
      }
      if (!isDeniedOverride && (ev.verdict === 'defer' || ev.verdict === 'reject_hard')) {
        this.panes.set(pane, stepPaneGate(paneState, {op: 'guided_reject', cmdHash: ev.cmdHash, needsAsyncSteer: false}))
      }
      if (!this.cfg.shadow && !isDeniedOverride && ev.verdict === 'ask') {
        // Bridge through the same command matching as a normal poll. Another
        // parallel hook's verdict must not expose whatever happens to be live.
        this.onPolled(this.host.agents())
      }
    }

    this.afterDecision('hook', pane, rootSession || session, harness, profile, cwd, away, ev, isDeniedOverride && ev.verdict === 'approve')
    if (pane && !this.cfg.shadow && !isDeniedOverride && ev.verdict === 'ask') this.host.republish?.()

    return Js.obj([
      Js.kv('ok', 'true'),
      Js.kv('decision', Js.str(outDecision)),
      Js.kv('verdict', Js.str(ev.verdict)),
      Js.kv('rawVerdict', Js.str(ev.rawVerdict)),
      Js.kv('reason', Js.str(ev.steer ?? ev.reason)),
      Js.kv('summary', Js.str(ev.reason)),
    ])
  }

  // Called by reflexd's poller after every poll snapshot.
  onPolled(agents: readonly Agent[]) {
    const now = Date.now()
    this.hasLiveAgents = true
    this.syncRemoteBridges()
    if (this.lastCompactAt === 0 || now - this.lastCompactAt >= LOG_COMPACT_INTERVAL_MS) {
      this.pruneAndCompact(agents, this.lastCompactAt === 0 && this.events.length > 0, now)
    }

    // 1. Deliver single-flight async steer once a deferred pane settles to idle/finished.
    for (const a of agents) {
      const steer = this.pendingSteerText.get(a.pane)
      if (!steer) continue
      const st = this.paneState(a.pane)
      if (st.pendingSteer && Core.isReady(a.status) && !st.vetoed) {
        this.pendingSteerText.delete(a.pane)
        this.panes.set(a.pane, stepPaneGate(st, {op: 'steer_sent'}))
        void this.host.prompt(a.pane, steer)
      }
    }

    // 2. Clear pending timers / transient masks for panes that unblocked.
    //    Retain escalatedPrompts and tuiEvalStreak across brief transient blips
    //    (cleared immediately on noteUserTurn / noteUserVeto) so parallel tool
    //    activity never wipes escalation state or re-flashes a visible ask card.
    const blockedPanes = new Set<string>()
    for (const a of agents) {
      if (Core.isBlocked(a.status)) blockedPanes.add(a.pane)
    }
    for (const pane of this.handoffs.keys()) {
      if (!blockedPanes.has(pane)) this.handoffs.delete(pane)
    }
    for (const [pane, timer] of this.pendingTimers) {
      if (!blockedPanes.has(pane)) {
        clearTimeout(timer)
        this.pendingTimers.delete(pane)
      }
    }
    for (const pane of this.seenPrompts.keys()) {
      if (!blockedPanes.has(pane)) this.seenPrompts.delete(pane)
    }
    for (const [pane, esc] of this.escalatedPrompts) {
      if (!blockedPanes.has(pane) && now - esc.at >= ESCALATED_RETAIN_MS) {
        this.escalatedPrompts.delete(pane)
      }
    }
    for (const [pane, streak] of this.tuiEvalStreak) {
      if (!blockedPanes.has(pane) && now - streak.windowStart >= TUI_EVAL_WINDOW_MS) {
        this.tuiEvalStreak.delete(pane)
      }
    }
    for (const pane of this.remoteAsks.keys()) {
      if (!blockedPanes.has(pane)) this.remoteAsks.delete(pane)
    }

    if (this.cfg.mode === 'off') return

    // 3. Evaluate newly blocked panes owned by this Mac (Codex, unhooked panes, owned cloud boxes).
    const approveFallbackMs = this.host.hookApproveFallbackMs ?? HOOK_APPROVE_FALLBACK_MS
    // Some tools run without ever needing permission. Expire those signals
    // using the existing hook fallback bound so a missing hook cannot strand a menu.
    for (const [pane, pending] of this.claudePreTools) {
      const fresh = pending.filter(p => now - p.at < HOOK_DEDUPE_MS)
      if (!fresh.length) this.claudePreTools.delete(pane)
      else if (fresh.length !== pending.length) this.claudePreTools.set(pane, fresh)
    }
    for (const [pane, decs] of this.hookDecisions) {
      const fresh = decs.filter((d) => now - d.at < HOOK_DECISION_TTL_MS)
      if (fresh.length === 0) this.hookDecisions.delete(pane)
      else if (fresh.length !== decs.length) this.hookDecisions.set(pane, fresh)
    }
    for (const a of agents) {
      if (!Core.isBlocked(a.status) || !a.screen) continue
      if (!this.ownsPane(a.pane)) continue
      if (this.inFlight.has(a.pane) || Core.folderAccess(a)) continue

      const opts = Core.options(a.screen, a.pane)
      const optsSig = Core.optsSig(opts)
      const analysis = analyzeScreenPrompt(a.screen, opts)
      const promptSig = tuiPromptSig(optsSig, analysis)
      if (!promptSig) continue
      const promptKey = JSON.stringify([a.session, a.seq, promptSig])
      if (this.seenPrompts.get(a.pane) === promptKey) continue

      // A harness can still report permission while the approved menu is
      // disappearing. Unrelated choices in that frame are not a handoff.
      if (!analysis.isPermissionPrompt) continue

      // If this exact prompt was already escalated on this pane (even across a seq
      // bump or a brief parallel-tool working blip), keep it pinned escalated with
      // zero re-evaluation and zero re-masking.
      const prevEsc = this.escalatedPrompts.get(a.pane)
      if (
        prevEsc && prevEsc.session === a.session &&
        ((prevEsc.promptKey && prevEsc.promptKey === promptKey) ||
          (promptSig && prevEsc.promptSig === promptSig && now - prevEsc.at < ESCALATED_RETAIN_MS))
      ) {
        this.seenPrompts.set(a.pane, promptKey)
        this.escalatedPrompts.set(a.pane, {promptKey, promptSig, session: a.session, at: now})
        continue
      }

      this.escalatedPrompts.delete(a.pane)
      // Bridge recent hook decisions onto TUI prompts on the same pane (supporting
      // parallel multi-tool batches and wrapped/ellipsized long commands):
      // - Hook 'ask' -> mark seen + escalated immediately (no re-eval, no flash);
      //   keep the hook 'ask' entry until TTL / next turn so a later seq bump stays bridged.
      // - Hook 'approve' -> if the harness still shows a TUI prompt for the same
      //   command after a short grace (e.g. agy BypassSandbox), press one-time Yes
      //   directly without calling Jev a second time or logging a duplicate tui row.
      const scrHash = compactCmdHash(analysis.command)
      const decs = this.hookDecisions.get(a.pane)
      if (decs && decs.length > 0 && analysis.tool !== 'edit' && analysis.tool !== 'permission') {
        let matchIdx = findUniqueHookMatch(decs, analysis.command, now)
        if (matchIdx < 0 && a.kind === 'claude') {
          const clean = claudeReviewCommand(analysis.command)
          if (clean !== analysis.command) {
            const candidate = findUniqueHookMatch(decs, clean, now)
            if (decs[candidate]?.verdict === 'ask') matchIdx = candidate
          }
        }
        if (matchIdx >= 0) {
          const dec = decs[matchIdx]!
          if (dec.verdict === 'ask') {
            this.seenPrompts.set(a.pane, promptKey)
            this.escalatedPrompts.set(a.pane, {promptKey, promptSig, session: a.session, at: now})
            continue
          }
          if (dec.verdict === 'approve') {
            const canBridge =
              !this.cfg.shadow &&
              Boolean(analysis.oneTimeYesKey) &&
              !this.paneState(a.pane).vetoed &&
              !checkHardNever(dec.command).blocked &&
              !checkHardNever(analysis.command).blocked
            if (canBridge) {
              if (now - dec.at < approveFallbackMs) continue
              this.seenPrompts.set(a.pane, promptKey)
              decs.splice(matchIdx, 1)
              if (decs.length === 0) this.hookDecisions.delete(a.pane)
              this.dispatchTuiApprove(a, promptSig, promptKey, analysis.oneTimeYesPress ?? analysis.oneTimeYesKey!, dec.command, dec.reason, false)
              continue
            }
          }
        }
      }

      if (this.hookInFlight.has(a.pane)) continue
      if (a.kind === 'claude' && analysis.truncated && !analysis.tool) {
        // An empty preview can only be scoped to the pane and session.
        // This check can suppress a duplicate evaluation, never send a key.
        const prefix = compactCmd(claudeReviewCommand(analysis.command).replace(/(?:\.\.\.|…)\s*$/, ''))
        if (this.claudePreTools.get(a.pane)?.some(p =>
          (!a.session || p.session === a.session) && compactCmd(p.command).startsWith(prefix))) continue
      }
      const recentHook = this.hookHandledAt.get(a.pane)
      if (recentHook && now - recentHook < (scrHash ? approveFallbackMs : HOOK_DEDUPE_MS)) continue

      // Sliding-window cap per (pane, optsSig) — survives seq bumps so unforeseen
      // dynamic screen chrome or parallel tool updates can never cause a loop.
      const prevStreak = this.tuiEvalStreak.get(a.pane)
      if (prevStreak && prevStreak.optsSig === optsSig && now - prevStreak.windowStart < TUI_EVAL_WINDOW_MS) {
        if (prevStreak.count >= MAX_TUI_EVALS_PER_WINDOW) {
          this.seenPrompts.set(a.pane, promptKey)
          this.escalatedPrompts.set(a.pane, {promptKey, promptSig, session: a.session, at: now})
          continue
        }
        this.tuiEvalStreak.set(a.pane, {optsSig, windowStart: prevStreak.windowStart, count: prevStreak.count + 1})
      } else {
        this.tuiEvalStreak.set(a.pane, {optsSig, windowStart: now, count: 1})
      }

      this.seenPrompts.set(a.pane, promptKey)

      // A clipped command can still be recovered from the transcript and
      // approved. Only the completed evaluation can request human review.
      this.inFlight.add(a.pane)
      void this.evaluateTuiPane(a, opts, promptSig, promptKey, analysis).catch(() => {
        if (this.matchesPrompt(a, promptSig)) {
          this.escalatedPrompts.set(a.pane, {promptKey, promptSig, session: a.session, at: Date.now()})
          this.auditPermission(a, analysis.command, undefined, 'Automatic handling failed')
        }
      }).finally(() => {
        this.inFlight.delete(a.pane)
        if (this.escalatedPrompts.get(a.pane)?.promptKey === promptKey) this.host.republish?.()
      })
    }
  }

  // Record the handoff before publishing either surface. Never route an
  // observation through afterDecision: it cannot grant a press or steer.
  auditPermission(a: Agent, command: string, reminderSince?: number, detail?: string) {
    const at = Date.now()
    const reminder = reminderSince !== undefined
    const key = normalizeForPromptSig(command)
    const prior = this.handoffs.get(a.pane)
    const same = prior?.session === a.session && (!key || !prior.command || key === prior.command)
    const retained = same && this.events.some(e => e.id === prior.id)
    // Only a matching human decision can cover this wait. Never borrow
    // an unrelated parallel hook, a shadow score, or a previous observation.
    const loggedKey = normalizeForPromptSig(clip(command, COMMAND_LOG_CLIP))
    const reviewKey = a.kind === 'claude' ? normalizeForPromptSig(clip(claudeReviewCommand(command), COMMAND_LOG_CLIP)) : loggedKey
    const match = !retained && key && this.events.find(e => e.at >= (reminderSince ?? at) - HOOK_DEDUPE_MS &&
      e.pane === a.pane && e.session === a.session && e.source !== 'prompt' && !e.shadow &&
      e.rawVerdict === 'ask' && e.verdict === 'ask' &&
      (normalizeForPromptSig(e.command) === loggedKey || (e.source === 'hook' && normalizeForPromptSig(e.command) === reviewKey)))
    if (retained && key) prior.command = key
    if (match) this.handoffs.set(a.pane, {session: a.session, command: key, id: match.id})
    if (!needsPermissionAudit(!reminder, reminder, retained || Boolean(match))) return
    const id = `${at}-${++this.eventSeq}`
    const reason = detail ?? (reminder ? 'Child still blocked after permission grace period'
      : this.cfg.mode === 'off' ? 'Permission Guard off'
      : this.cfg.shadow ? 'Shadow mode requires manual review'
      : this.paneState(a.pane).vetoed ? 'Automatic approval vetoed'
      : 'Permission Guard requested manual review')
    this.recordEvent({
      id, at, pane: a.pane, session: a.session, cwd: a.cwd, harness: a.kind, profile: a.profile,
      source: 'prompt', verdict: 'ask', rawVerdict: 'ask', shadow: false, away: this.isAway(),
      command: this.cfg.mode === 'off' ? '' : clip(command, COMMAND_LOG_CLIP),
      reason: command ? reason : reason + ' (command unavailable)',
    })
    this.handoffs.set(a.pane, {session: a.session, command: key, id})
  }

  // Other Macs can mirror a decision but must never evaluate or press for
  // the owner. Only exchange fingerprints of currently visible permissions.
  private reviewKey(a: Agent, sig: string) {
    // Each Mac may have pinned a different Inbox seq across redraws.
    const seq = a.sourceSeq ?? a.seq
    return createHash('sha256').update(JSON.stringify([a.pane.split('/').at(-1), seq, sig])).digest('hex')
  }

  private localReviews() {
    const reviews: string[] = []
    for (const a of this.host.agents()) {
      if (paneMachine(a.pane) || !Core.isBlocked(a.status)) continue
      const opts = Core.options(a.screen, a.pane)
      const analysis = analyzeScreenPrompt(a.screen, opts)
      if (analysis.isPermissionPrompt && this.maskForUi([a])[0]?.status === 'blocked') {
        reviews.push(this.reviewKey(a, tuiPromptSig(Core.optsSig(opts), analysis)))
      }
    }
    return reviews
  }

  private checkOwner(machine: string) {
    if (!this.host.remoteExec || this.remoteChecks.has(machine)) return
    this.remoteChecks.add(machine)
    const query = `printf '%s\\n' '{"op":"state","reviews":true}' | nc -w 1 -U "$HOME/Library/Application Support/Reflex/gate.sock"`
    void this.host.remoteExec(machine, query).then(raw => {
      const keys = JSON.parse(raw)
      if (!Array.isArray(keys)) return
      let changed = false
      for (const a of this.host.agents()) {
        if (paneMachine(a.pane) !== machine || !Core.isBlocked(a.status)) continue
        const opts = Core.options(a.screen, a.pane)
        const sig = tuiPromptSig(Core.optsSig(opts), analyzeScreenPrompt(a.screen, opts))
        const key = this.reviewKey(a, sig)
        if (keys.includes(key) && this.remoteAsks.get(a.pane) !== key) {
          this.remoteAsks.set(a.pane, key)
          changed = true
        }
      }
      if (changed) this.host.republish?.()
    }).catch(() => {}).finally(() => this.remoteChecks.delete(machine))
  }

  maskForUi(agents: readonly Agent[]): Agent[] {
    return agents.map(a => {
      if (!Core.isBlocked(a.status)) return a
      const opts = Core.options(a.screen, a.pane)
      const analysis = analyzeScreenPrompt(a.screen, opts)
      const queued = Core.endsInQueuedInput(a.screen)
      // Folder trust is a human onboarding choice, even when the harness
      // reports the same blocked kind as a command approval.
      const trust = Boolean(Core.folderAccess(a))
      const permission = !trust && (analysis.isPermissionPrompt || a.blockKind === 'permission' ||
        (opts.length < 2 && hasPermissionRegion(a.screen.split('\n').slice(-10))))
      const question = trust || a.blockKind === 'question' || Core.focusedQuestion(a.screen, opts)
      let escalated = false
      if (permission && analysis.isPermissionPrompt && !queued) {
        const sig = tuiPromptSig(Core.optsSig(opts), analysis)
        if (this.ownsPane(a.pane)) {
          const esc = this.escalatedPrompts.get(a.pane)
          // Passive configurations explicitly hand off permissions for manual review.
          escalated = this.cfg.mode === 'off' || this.cfg.shadow || this.paneState(a.pane).vetoed ||
            (esc?.session === a.session && esc.promptSig === sig)
        } else {
          escalated = this.remoteAsks.get(a.pane) === this.reviewKey(a, sig)
          if (!escalated) this.checkOwner(paneMachine(a.pane))
        }
      }
      // The core probes working Codex screens for asynchronous questions.
      // Never let a masked blocked screen re-enter through that path.
      const evaluating = this.inFlight.has(a.pane)
      const {visible} = showPrompt({permission, recognized: analysis.isPermissionPrompt, question, escalated, queued, evaluating})
      if (!visible) return {...a, status: 'working', screen: ''}
      // A verified owner handoff should appear in this Mac's history too.
      // Only the owner evaluates or sends a key.
      if (permission) this.auditPermission(a, analysis.command, undefined,
        this.ownsPane(a.pane) ? undefined : 'Manual review requested on ' + paneMachine(a.pane))
      return a
    })
  }

  private matchesPrompt(a: Agent, promptSig: string): boolean {
    if (this.cfg.mode === 'off' || this.cfg.shadow) return false
    const cur = Core.findAgent(this.host.agents(), a.pane)
    if (!cur || cur.kind !== a.kind || cur.profile !== a.profile || cur.session !== a.session || cur.cwd !== a.cwd) return false
    const curOptsList = Core.options(cur.screen, cur.pane)
    const curOptsSig = Core.optsSig(curOptsList)
    const curPromptSig = tuiPromptSig(curOptsSig, analyzeScreenPrompt(cur.screen, curOptsList))
    return canFireGatePress(cur.status, cur.seq, curPromptSig, a.seq, promptSig, this.paneState(a.pane).vetoed)
  }

  private dispatchTuiApprove(
    a: Agent,
    promptSig: string,
    promptKey: string,
    key: string,
    command: string,
    reason: string,
    emitReceipt = true,
  ) {
    const firePress = () => {
      this.pendingTimers.delete(a.pane)
      if (!this.matchesPrompt(a, promptSig)) return
      void this.host.press(a.pane, key, a).catch(() => false).then((ok) => {
        if (!ok && this.matchesPrompt(a, promptSig)) {
          this.escalatedPrompts.set(a.pane, {promptKey, promptSig, session: a.session, at: Date.now()})
          this.auditPermission(a, command, undefined, 'Automatic approval could not be delivered')
          this.host.republish?.()
        }
        if (emitReceipt) {
          this.host.postReceipt(`decision approved · ${clip(command || a.kind, 48)}`, ok, reason)
        }
      })
    }
    if (this.cfg.undoMs <= 0) {
      firePress()
    } else {
      // Delaying an approval is not a request for human review.
      const old = this.pendingTimers.get(a.pane)
      if (old) clearTimeout(old)
      this.pendingTimers.set(a.pane, setTimeout(firePress, this.cfg.undoMs))
    }
  }

  private async evaluateTuiPane(
    a: Agent,
    opts: ReturnType<typeof Core.options>,
    promptSig: string,
    promptKey: string,
    analysis: ReturnType<typeof analyzeScreenPrompt>,
  ) {
    const rawCached = this.paneHookCtx.get(a.pane)
    const cached =
      rawCached &&
      (!a.cwd || !rawCached.cwd || rawCached.cwd === a.cwd) &&
      (!a.session || !rawCached.session || rawCached.session === a.session)
        ? rawCached
        : undefined
    const req: GateRequest = {
      source: 'tui',
      harness: a.kind || 'unknown',
      pane: a.pane,
      profile: normalizeProfile(a.profile) || cached?.profile || '',
      session: a.session || cached?.session || '',
      cwd: a.cwd,
      machine: paneMachine(a.pane),
      userMachines: this.knownMachines(),
      tool: analysis.tool || 'command',
      command: analysis.command,
      reason: analysis.reason,
      harnessDenialReason: analysis.harnessCaution,
      truncated: analysis.truncated,
      isPermPrompt: analysis.isPermissionPrompt,
      hasOneTimeYes: Boolean(analysis.oneTimeYesKey),
      options: opts.map((o) => `${o.key}. ${o.label}`),
      transcriptPath: cached?.transcriptPath || undefined,
      reflexSent: this.sentHistory.get(a.pane),
    }

    if (a.kind === 'agy') {
      const run = opts[0]?.label === 'Yes, run command' && opts.at(-1)?.label === 'No, cancel' &&
        opts.slice(1, -1).every(o => o.label.startsWith('Yes, and always allow')) &&
        /^Requesting permission for:\s*$/m.test(a.screen) && /^Run this command\?\s*$/m.test(a.screen)
      const target = analysis.createTarget
      const dispatch = reviewAgy({
        focused: focusedPermission('agy', a.screen),
        choices: !!analysis.oneTimeYesKey && !!analysis.rejectKey,
        run, edit: analysis.tool === 'edit', intent: this.cfg.mode === 'intent',
        clipped: req.truncated, local: !req.machine,
        newFile: !!target && !req.machine && req.truncated && await newWorkspaceFile(a.cwd, target),
      })
      req.concreteMenu = dispatch.concrete
      if (dispatch.recover && target) {
        req.tool = 'write_file'
        req.command = 'create_file ' + target
        req.truncated = false
      }
    } else if (a.kind === 'claude' && analysis.tool === 'edit' && req.truncated && this.cfg.mode === 'intent' && !req.machine && analysis.createTarget) {
      const resolved = isAbsolute(analysis.createTarget) ? analysis.createTarget : (a.cwd ? join(a.cwd, analysis.createTarget) : '')
      if (resolved && await newWorkspaceFile(a.cwd, resolved)) {
        req.tool = 'write_file'
        req.command = 'create_file ' + resolved
        req.truncated = false
      }
    }

    const st0 = this.paneState(a.pane)
    const away = this.isAway()
    // A remote path or an empty session must never resolve to a recent
    // transcript on the controller Mac. Re-read on every prompt so a restart
    // or pane reuse cannot silently carry an earlier authorization forward.
    let context
    if (req.machine && req.harness === 'codex') {
      const run = this.host.remoteExec
      const uniquePane = !this.host.agents().some(other =>
        other.pane !== a.pane && paneMachine(other.pane) === req.machine &&
        other.kind === a.kind && other.cwd === req.cwd && normalizeProfile(other.profile) === req.profile)
      const intent = run && this.cfg.mode === 'intent' && !st0.vetoed && this.ownsPane(a.pane) &&
        (a.session || uniquePane) && !checkHardNever(req.command).blocked
        ? await remoteCodexIntent(req, run) : undefined
      if (intent) req.session = intent.session
      context = {
        userMessages: intent?.messages ?? [],
        verified: !!intent,
        userGlobalRules: await readUserGlobalRules(this.host.home, req.harness, req.profile),
      }
    } else if (req.machine) {
      context = await mergeRemoteSessionContext(
        {
          home: this.host.home,
          kind: req.harness,
          profile: req.profile,
          reflexSent: this.sentHistory.get(a.pane),
        },
        {userMessages: []},
      )
    }
    const ev = await evaluateGate(req, this.cfg, away, st0, this.host.home, this.host.callJev, context, this.host.decisionOpts)
    this.afterDecision('tui', a.pane, req.session, a.kind || 'agent', req.profile, a.cwd, away, ev)

    if (!this.matchesPrompt(a, promptSig)) {
      // Never act on a stale approval. Let the next poll evaluate the
      // current screen before publishing it, avoiding a one-frame ask.
      if (ev.verdict === 'approve' && !this.cfg.shadow) return
      if (ev.verdict === 'ask' || this.cfg.shadow) {
        const cur = Core.findAgent(this.host.agents(), a.pane)
        if (cur && cur.session === a.session && Core.isBlocked(cur.status)) {
          this.escalatedPrompts.set(a.pane, {promptKey, promptSig, session: a.session, at: Date.now()})
        }
      }
      return
    }

    if (ev.verdict === 'approve' && analysis.oneTimeYesKey) {
      this.dispatchTuiApprove(a, promptSig, promptKey, analysis.oneTimeYesPress ?? analysis.oneTimeYesKey, ev.command, ev.reason, true)
      return
    }

    if ((ev.verdict === 'defer' || ev.verdict === 'reject_hard') && analysis.rejectKey && ev.steer) {

      const needsAsyncSteer = analysis.isCodexAbort || !analysis.inlineReject
      const current = this.paneState(a.pane)
      const nextSt = stepPaneGate(current, {op: 'guided_reject', cmdHash: ev.cmdHash, needsAsyncSteer})
      const pressed = await this.host.press(a.pane, analysis.rejectPress ?? analysis.rejectKey, a)
      if (!pressed) throw new Error('Automatic rejection could not be delivered')
      if (this.paneState(a.pane) !== current) return
      this.panes.set(a.pane, nextSt)
      if (needsAsyncSteer) this.pendingSteerText.set(a.pane, ev.steer)
      if (analysis.inlineReject && !analysis.isCodexAbort) {
        // Inline modal reject (e.g. Claude Code "No, and tell Claude...").
        await Host.sleep(200)
        await this.host.type(a.pane, ev.steer)
        await Host.sleep(80)
        await this.host.press(a.pane, 'enter')
      }
      return
    }

    // Escalated to user (`ask`, shadow mode, or missing keys): publish once the evaluation finishes.
    this.escalatedPrompts.set(a.pane, {promptKey, promptSig, session: a.session, at: Date.now()})
  }

  private afterDecision(
    source: 'hook' | 'tui',
    pane: string,
    session: string,
    harness: string,
    profile: string,
    cwd: string,
    away: boolean,
    ev: GateEvaluation,
    overrodeAutoBlock = false,
  ) {
    const at = Date.now()
    this.recordEvent({
      id: `${at}-${++this.eventSeq}`,
      at,
      pane,
      session,
      cwd,
      harness,
      ...(profile ? {profile} : {}),
      source,
      verdict: ev.verdict,
      rawVerdict: ev.rawVerdict,
      command: clip(ev.command, COMMAND_LOG_CLIP),
      reason: ev.reason,
      ...(ev.steer ? {steer: ev.steer} : {}),
      shadow: this.cfg.shadow,
      away,
      jevMs: ev.jevMs,
      scores: ev.scores,
      decisionUsage: ev.decisionUsage,
    })

    if (!this.cfg.shadow) this.host.onDecision?.(pane, ev.verdict)
    const label = `${harness} · ${Core.baseName(cwd) || pane || 'session'}`
    if (this.cfg.shadow && ev.rawVerdict !== 'ask') {
      this.host.postReceipt(`jev shadow (${ev.rawVerdict}) · ${clip(ev.command, 44)}`, true, ev.reason)
      return
    }
    if (ev.verdict === 'approve' && source === 'hook') {
      const prefix = overrodeAutoBlock ? 'jev overrode auto-block' : 'decision approved'
      this.host.postReceipt(`${prefix} · ${clip(ev.command, 48)}`, true, ev.reason)
    } else if (ev.verdict === 'defer' || ev.verdict === 'reject_hard') {
      const title = ev.verdict === 'defer' ? 'deferred while away' : 'blocked while away'
      this.host.postNote(pane, label, title, `${clip(ev.command, 200)}\n\n${ev.reason}`)
    }
  }
}
