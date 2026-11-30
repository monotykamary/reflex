// Runtime coordinator for reflexd's permission gate:
//   - Holds live opt-in GateConfig (updated via /api/gate/config without restart)
//   - Serves local hooks over a mode-0600 Unix socket (<data>/gate.sock)
//   - Watches blocked TUI panes (Codex, unhooked panes, owned cloud boxes)
//   - Enforces gdp-wired per-pane anti-thrash, veto, and stale-prompt invariants

import {chmodSync, existsSync, unlinkSync} from 'node:fs'
import {createServer, type Server, type Socket} from 'node:net'
import {join} from 'node:path'
import * as Core from './core.ts'
import {normalizeProfile} from './context.ts'
import {paneMachine} from './folders.ts'
import {
  analyzeScreenPrompt,
  checkHardNever,
  DEFAULT_GATE_CONFIG,
  evaluateGate,
  type GateConfig,
  type GateEvaluation,
  type GateRequest,
  type ScreenPromptAnalysis,
} from './gate.ts'
import {
  type AwayMode,
  canFireGatePress,
  cmdHash32,
  EMPTY_PANE_GATE,
  type GateMode,
  type GateVerdict,
  type PaneGateState,
  shouldMaskBlockedForUi,
  stepPaneGate,
} from './gate-policy.ts'
import * as Host from './host.ts'
import * as Js from './js.ts'
import type {J} from './js.ts'
import type {Agent} from './model.ts'

export type GateEvent = {
  at: number
  pane: string
  harness: string
  source: 'hook' | 'tui'
  verdict: string
  rawVerdict: string
  command: string
  reason: string
  shadow: boolean
  jevMs?: number
}

export type GateHost = {
  home: string
  data: string
  agents: () => Agent[]
  callJev: (line: string, max: number, timeoutMs: number) => Promise<string>
  press: (pane: string, key: string) => Promise<boolean>
  type: (pane: string, text: string) => Promise<boolean>
  prompt: (pane: string, text: string) => Promise<boolean>
  postNote: (pane: string, agent: string, title: string, body: string) => void
  postReceipt: (label: string, ok: boolean, detail: string) => void
  republish?: () => void
  hookApproveFallbackMs?: number
}

type HookDecision = {
  at: number
  verdict: GateVerdict
  hookDecision: 'allow' | 'deny' | 'ask'
  hookEvent: string
  compactHash: number
  command: string
  reason: string
}

type PaneHookContext = {
  transcriptPath: string
  profile: string
  session: string
  cwd: string
}

const MAX_RECENT = 30
const MAX_SENT_HISTORY = 8
const MAX_HOOK_DECISIONS = 16
const HOOK_DEDUPE_MS = 4000
const HOOK_APPROVE_FALLBACK_MS = 800
const HOOK_DECISION_TTL_MS = 90000
const HOOK_EVENT_DEDUPE_MS = 10000
const EVAL_MASK_MAX_MS = 8000
const SETTLED_GRACE_MS = 2500
const REMOTE_GRACE_MS = 3000
const PAINT_GRACE_MS = 1200
const MAX_TUI_EVALS_PER_SEQ = 6

function compactCmd(cmd: string): string {
  return cmd.replace(/\s+/g, '')
}

function compactCmdHash(cmd: string): number {
  const t = compactCmd(cmd)
  return t ? cmdHash32(t) : 0
}

// Strip ticking countdown/timer fragments so dynamic clocks inside prompt chrome
// never churn tuiPromptSig across polls.
function normalizeForPromptSig(s: string): string {
  return s
    .replace(/\bin\s+(?:about\s+)?(?:\d+:\d{2}|\d+\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes))\b/gi, 'in <timer>')
    .trim()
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
  // 2. Prefix / ellipsized match: only accept when unambiguous across distinct commands.
  const ellipsized = /(?:\.\.\.|…)\s*$/.test(screenCmd.trim())
  const prefix = compactCmd(screenCmd.replace(/(?:\.\.\.|…)\s*$/, ''))
  if (prefix.length < (ellipsized ? 8 : 20)) return -1
  let hitIdx = -1
  let hitHash = 0
  for (let i = decs.length - 1; i >= 0; i--) {
    const d = decs[i]!
    if (now - d.at >= HOOK_DECISION_TTL_MS) continue
    if (compactCmd(d.command).startsWith(prefix)) {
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

function tuiPromptSig(optsSig: string, analysis: ScreenPromptAnalysis): string {
  if (!optsSig) return ''
  if (!analysis.isPermissionPrompt) return optsSig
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
  private seenPrompts = new Map<string, string>() // pane -> `${seq}|${promptSig}`
  private inFlight = new Set<string>()
  private hookHandledAt = new Map<string, number>() // pane -> epoch ms
  private hookDecisions = new Map<string, HookDecision[]>()
  private paneHookCtx = new Map<string, PaneHookContext>()
  private pendingSteerText = new Map<string, string>() // pane -> steer prompt waiting for idle
  private pendingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private hookInFlight = new Map<string, {count: number; until: number}>()
  private hookSettledUntil = new Map<string, number>()
  private tuiBusyUntil = new Map<string, {promptKey: string; until: number}>()
  private tuiSettled = new Map<string, {promptKey: string; until: number}>()
  private escalatedPrompts = new Map<string, {promptKey: string; seq: number}>() // pane -> escalated prompt + seq
  private tuiEvalStreak = new Map<string, {seq: number; optsSig: string; count: number}>() // anti-thrash cap per (pane, seq, optsSig)
  private remoteGrace = new Map<string, {promptKey: string; until: number}>()
  private paintGrace = new Map<string, number>()
  private unmaskTimers = new Map<string, {until: number; timer: ReturnType<typeof setTimeout>}>()
  private recent: GateEvent[] = []
  private sockServer: Server | null = null
  readonly sockPath: string

  constructor(
    private readonly host: GateHost,
    initial?: GateConfig,
  ) {
    this.cfg = initial ? {...initial} : loadGateConfigFromEnv()
    this.sockPath = join(host.data, 'gate.sock')
  }

  config(): GateConfig {
    return {...this.cfg}
  }

  isAway(): boolean {
    if (this.cfg.away === 'on') return true
    if (this.cfg.away === 'off') return false
    return this.idleSec >= this.cfg.awayIdleSec
  }

  updateConfig(body: J): GateConfig {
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
    }
    return this.config()
  }

  // Record a user prompt sent via Reflex (verified user intent + resets turn veto/rejects).
  noteUserTurn(pane: string, text?: string) {
    if (!pane) return
    const cur = this.paneState(pane)
    this.panes.set(pane, stepPaneGate(cur, {op: 'new_turn'}))
    this.pendingSteerText.delete(pane)
    this.hookDecisions.delete(pane)
    this.clearPaneMaskState(pane)
    if (text && text.trim()) {
      const prev = this.sentHistory.get(pane) ?? []
      this.sentHistory.set(pane, [...prev, text.trim()].slice(-MAX_SENT_HISTORY))
    }
  }

  // User vetoed an auto-approval (cancelled pending or clicked No): silence gate on this pane until next turn.
  noteUserVeto(pane: string) {
    if (!pane) return
    const timer = this.pendingTimers.get(pane)
    if (timer) {
      clearTimeout(timer)
      this.pendingTimers.delete(pane)
    }
    this.pendingSteerText.delete(pane)
    this.hookDecisions.delete(pane)
    this.clearPaneMaskState(pane)
    const cur = this.paneState(pane)
    this.panes.set(pane, stepPaneGate(cur, {op: 'veto'}))
    this.host.republish?.()
  }

  private scheduleUnmask(pane: string, until: number) {
    const existing = this.unmaskTimers.get(pane)
    if (existing) clearTimeout(existing.timer)
    const delay = Math.max(20, until - Date.now() + 15)
    const timer = setTimeout(() => {
      if (this.unmaskTimers.get(pane)?.timer === timer) {
        this.unmaskTimers.delete(pane)
      }
      this.host.republish?.()
    }, delay)
    this.unmaskTimers.set(pane, {until, timer})
  }

  private clearUnmaskTimer(pane: string) {
    const existing = this.unmaskTimers.get(pane)
    if (existing) {
      clearTimeout(existing.timer)
      this.unmaskTimers.delete(pane)
    }
  }

  private clearPaneMaskState(pane: string) {
    this.hookSettledUntil.delete(pane)
    this.tuiBusyUntil.delete(pane)
    this.tuiSettled.delete(pane)
    this.escalatedPrompts.delete(pane)
    this.tuiEvalStreak.delete(pane)
    this.remoteGrace.delete(pane)
    this.paintGrace.delete(pane)
    this.clearUnmaskTimer(pane)
  }

  private clearAllMaskState() {
    this.hookInFlight.clear()
    this.hookSettledUntil.clear()
    this.tuiBusyUntil.clear()
    this.tuiSettled.clear()
    this.escalatedPrompts.clear()
    this.tuiEvalStreak.clear()
    this.remoteGrace.clear()
    this.paintGrace.clear()
    for (const u of this.unmaskTimers.values()) clearTimeout(u.timer)
    this.unmaskTimers.clear()
  }

  private paneState(pane: string): PaneGateState {
    return this.panes.get(pane) ?? EMPTY_PANE_GATE
  }

  // Multi-Mac deduplication: only act on local panes, or cloud boxes whose
  // sandbox record lives on this Mac (<data>/boat/machines/<machine>).
  ownsPane(pane: string): boolean {
    const m = paneMachine(pane)
    if (!m) return true
    return existsSync(join(this.host.data, 'boat', 'machines', m))
  }

  private recordEvent(ev: GateEvent) {
    this.recent = [ev, ...this.recent].slice(0, MAX_RECENT)
  }

  statusJson(): string {
    const c = this.cfg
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
      Js.kv(
        'recent',
        Js.arr(
          this.recent.map((e) =>
            Js.obj([
              Js.kv('at', Js.nat(Math.max(0, Math.floor(e.at)))),
              Js.kv('pane', Js.str(e.pane)),
              Js.kv('harness', Js.str(e.harness)),
              Js.kv('source', Js.str(e.source)),
              Js.kv('verdict', Js.str(e.verdict)),
              Js.kv('rawVerdict', Js.str(e.rawVerdict)),
              Js.kv('command', Js.str(e.command)),
              Js.kv('reason', Js.str(e.reason)),
              Js.kv('shadow', Js.bool(e.shadow)),
              ...(e.jevMs !== undefined ? [Js.kv('jevMs', Js.num(e.jevMs))] : []),
            ]),
          ),
        ),
      ),
    ])
  }

  // Local Unix socket (<data>/gate.sock, mode 0600) for fast same-user hooks.
  startSocket(): Promise<void> {
    if (this.sockServer) return Promise.resolve()
    try {
      if (existsSync(this.sockPath)) unlinkSync(this.sockPath)
    } catch {}
    return new Promise((resolve) => {
      const srv = createServer((s) => this.handleSockConn(s))
      srv.once('error', (err) => {
        process.stderr.write('reflexd: gate.sock failed: ' + String((err as Error).message) + '\n')
        resolve()
      })
      srv.listen(this.sockPath, () => {
        try {
          chmodSync(this.sockPath, 0o600)
        } catch {}
        this.sockServer = srv
        resolve()
      })
    })
  }

  close() {
    for (const timer of this.pendingTimers.values()) clearTimeout(timer)
    this.pendingTimers.clear()
    this.clearAllMaskState()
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

  private async handleHookLine(line: string): Promise<string> {
    const parsed = Js.read(line)
    if (!parsed.ok) return '{"ok":false,"decision":"ask","reason":"invalid json"}'
    return this.handleHook(parsed.v)
  }

  // Evaluate a hook request (via gate.sock or HTTP POST /api/gate).
  async handleHook(body: J): Promise<string> {
    const t = (k: string) => Js.textAt(body, k)
    const pane = t('pane')
    const agents = this.host.agents()
    const live = pane ? Core.findAgent(agents, pane) : undefined

    const harness = t('harness') || live?.kind || 'unknown'
    const hookEvent = t('hookEvent')
    const profile = normalizeProfile(t('profile')) || normalizeProfile(live?.profile || '')
    const session = t('session') || live?.session || ''
    const cwd = t('cwd') || live?.cwd || ''
    const machine = pane ? paneMachine(pane) : ''
    const tool = t('tool') || 'command'
    const command = t('command')
    const reason = t('reason')
    const transcriptPath = t('transcriptPath')
    const lastUserInput = t('lastUserInput')
    const sandboxed = Js.asBool(Js.get(body, 'sandboxed'))
    const awayOnly = Js.asBool(Js.get(body, 'awayOnly'))

    // Cache verified hook metadata (transcriptPath/profile/session/cwd) for this pane
    // so any later TUI fallback on the same pane gets full Tier 2 context too.
    if (pane && (transcriptPath || profile || session || cwd)) {
      const prev = this.paneHookCtx.get(pane)
      const sameCwd = !prev || !cwd || !prev.cwd || prev.cwd === cwd
      this.paneHookCtx.set(pane, {
        transcriptPath: transcriptPath || (sameCwd ? prev?.transcriptPath || '' : ''),
        profile: profile || prev?.profile || '',
        session: session || (sameCwd ? prev?.session || '' : ''),
        cwd: cwd || prev?.cwd || '',
      })
    }

    // Keep user-turn intent fresh even on fast pass-through hooks (e.g. opencode/pi while Present).
    if (pane && lastUserInput) {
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

    // Zero-Jev pass-throughs:
    // 1. Commands already inside the harness's OS sandbox (agy BypassSandbox=false) unless hard-never.
    if (sandboxed && !checkHardNever(command).blocked) {
      return Js.obj([Js.kv('ok', 'true'), Js.kv('decision', Js.str('ask')), Js.kv('verdict', Js.str('ask')), Js.kv('reason', Js.str('sandboxed pass-through'))])
    }

    // 2. Deny-only harnesses (pi, opencode) and away-only pre-hooks (claude PreToolUse when
    //    PermissionRequest handles interactive prompts): while Present, Reflex never denies,
    //    so skip Jev completely (0 calls, 0 latency).
    if (!away && (awayOnly || harness === 'pi' || harness === 'opencode')) {
      return Js.obj([
        Js.kv('ok', 'true'),
        Js.kv('decision', Js.str('ask')),
        Js.kv('verdict', Js.str('ask')),
        Js.kv('reason', Js.str(awayOnly ? 'present pass-through (away-only pre-hook)' : 'present pass-through (deny-only harness)')),
      ])
    }

    // 3. Deduplicate Claude PermissionRequest if PreToolUse already evaluated the exact same
    //    command moments ago (e.g. while Away and PreToolUse returned 'ask').
    if (pane && hookEvent === 'PermissionRequest') {
      const now = Date.now()
      const h = compactCmdHash(command)
      const prevDecs = this.hookDecisions.get(pane)
      if (h !== 0 && prevDecs) {
        for (let i = prevDecs.length - 1; i >= 0; i--) {
          const d = prevDecs[i]!
          if (now - d.at < HOOK_EVENT_DEDUPE_MS && d.hookEvent === 'PreToolUse' && d.compactHash === h) {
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

    if (pane) this.hookHandledAt.set(pane, Date.now())

    const req: GateRequest = {
      source: 'hook',
      harness,
      pane,
      profile,
      session,
      cwd,
      machine,
      tool,
      command,
      reason,
      truncated: false,
      isPermPrompt: true,
      hasOneTimeYes: true,
      transcriptPath: transcriptPath || undefined,
      lastUserInput: lastUserInput || undefined,
      reflexSent: pane ? this.sentHistory.get(pane) : undefined,
    }

    const paneState = pane ? this.paneState(pane) : EMPTY_PANE_GATE
    const hardNever = checkHardNever(command).blocked
    const maskHook = Boolean(pane && !this.cfg.shadow && !paneState.vetoed && !(hardNever && !away))
    if (maskHook && pane) {
      const until = Date.now() + EVAL_MASK_MAX_MS
      const prev = this.hookInFlight.get(pane)
      this.hookInFlight.set(pane, {count: (prev?.count ?? 0) + 1, until})
      this.scheduleUnmask(pane, until)
    }

    let ev: GateEvaluation
    try {
      ev = await evaluateGate(req, this.cfg, away, paneState, this.host.home, this.host.callJev)
    } finally {
      if (maskHook && pane) {
        const cur = this.hookInFlight.get(pane)
        if (!cur || cur.count <= 1) this.hookInFlight.delete(pane)
        else this.hookInFlight.set(pane, {count: cur.count - 1, until: cur.until})
      }
    }

    if (pane) {
      const doneAt = Date.now()
      this.hookHandledAt.set(pane, doneAt)
      const prevDecs = (this.hookDecisions.get(pane) ?? []).filter((d) => doneAt - d.at < HOOK_DECISION_TTL_MS)
      prevDecs.push({
        at: doneAt,
        verdict: ev.verdict,
        hookDecision: ev.hookDecision,
        hookEvent,
        compactHash: compactCmdHash(ev.command || command),
        command: ev.command || command,
        reason: ev.steer ?? ev.reason,
      })
      this.hookDecisions.set(pane, prevDecs.slice(-MAX_HOOK_DECISIONS))
      if (ev.verdict === 'defer' || ev.verdict === 'reject_hard') {
        this.panes.set(pane, stepPaneGate(paneState, {op: 'guided_reject', cmdHash: ev.cmdHash, needsAsyncSteer: false}))
      }
      if (!this.cfg.shadow) {
        if (ev.verdict === 'approve' || ev.verdict === 'defer' || ev.verdict === 'reject_hard') {
          const until = doneAt + SETTLED_GRACE_MS
          this.hookSettledUntil.set(pane, until)
          this.scheduleUnmask(pane, until)
        } else {
          this.hookSettledUntil.delete(pane)
          this.host.republish?.()
        }
      }
    }

    this.afterDecision('hook', pane, harness, cwd, ev)

    return Js.obj([
      Js.kv('ok', 'true'),
      Js.kv('decision', Js.str(ev.hookDecision)),
      Js.kv('verdict', Js.str(ev.verdict)),
      Js.kv('rawVerdict', Js.str(ev.rawVerdict)),
      Js.kv('reason', Js.str(ev.steer ?? ev.reason)),
      Js.kv('summary', Js.str(ev.reason)),
    ])
  }

  // Called by reflexd's poller after every poll snapshot.
  onPolled(agents: readonly Agent[]) {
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

    // 2. Clear pending timers / seen prompts for panes that unblocked.
    const blockedPanes = new Set<string>()
    for (const a of agents) {
      if (Core.isBlocked(a.status)) blockedPanes.add(a.pane)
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
    for (const pane of this.tuiBusyUntil.keys()) {
      if (!blockedPanes.has(pane)) this.tuiBusyUntil.delete(pane)
    }
    for (const pane of this.tuiSettled.keys()) {
      if (!blockedPanes.has(pane)) this.tuiSettled.delete(pane)
    }
    for (const pane of this.escalatedPrompts.keys()) {
      if (!blockedPanes.has(pane)) this.escalatedPrompts.delete(pane)
    }
    for (const pane of this.tuiEvalStreak.keys()) {
      if (!blockedPanes.has(pane)) this.tuiEvalStreak.delete(pane)
    }
    for (const pane of this.remoteGrace.keys()) {
      if (!blockedPanes.has(pane)) this.remoteGrace.delete(pane)
    }
    for (const pane of this.paintGrace.keys()) {
      if (!blockedPanes.has(pane)) this.paintGrace.delete(pane)
    }
    for (const pane of this.unmaskTimers.keys()) {
      if (!blockedPanes.has(pane) && !this.hookInFlight.has(pane)) this.clearUnmaskTimer(pane)
    }

    if (this.cfg.mode === 'off') return

    // 3. Evaluate newly blocked panes owned by this Mac (Codex, unhooked panes, owned cloud boxes).
    const now = Date.now()
    const approveFallbackMs = this.host.hookApproveFallbackMs ?? HOOK_APPROVE_FALLBACK_MS
    for (const [pane, decs] of this.hookDecisions) {
      const fresh = decs.filter((d) => now - d.at < HOOK_DECISION_TTL_MS)
      if (fresh.length === 0) this.hookDecisions.delete(pane)
      else if (fresh.length !== decs.length) this.hookDecisions.set(pane, fresh)
    }
    for (const a of agents) {
      if (!Core.isBlocked(a.status) || !a.screen) continue
      if (!this.ownsPane(a.pane)) continue
      if (this.inFlight.has(a.pane)) continue

      const opts = Core.options(a.screen, a.pane)
      const optsSig = Core.optsSig(opts)
      if (!optsSig) continue

      const analysis = analyzeScreenPrompt(a.screen, opts)
      const promptSig = tuiPromptSig(optsSig, analysis)
      const promptKey = `${a.seq}|${promptSig}`
      if (this.seenPrompts.get(a.pane) === promptKey) continue

      if (!analysis.isPermissionPrompt) {
        this.seenPrompts.set(a.pane, promptKey)
        continue
      }

      // Bridge recent hook decisions onto TUI prompts on the same pane (supporting
      // parallel multi-tool batches and wrapped/ellipsized long commands):
      // - Hook 'ask' -> mark seen + escalated immediately (no re-eval, no flash).
      // - Hook 'approve' -> if the harness still shows a TUI prompt for the same
      //   command after a short grace (e.g. agy BypassSandbox), press one-time Yes
      //   directly without calling Jev a second time or logging a duplicate tui row.
      const scrHash = compactCmdHash(analysis.command)
      const decs = this.hookDecisions.get(a.pane)
      if (decs && decs.length > 0) {
        let matchIdx = findUniqueHookMatch(decs, analysis.command, now)
        if (matchIdx < 0) {
          // Fallback for recent hook escalations when screen command couldn't be scraped.
          for (let i = decs.length - 1; i >= 0; i--) {
            const d = decs[i]!
            if (d.verdict === 'ask' && now - d.at < HOOK_DEDUPE_MS) {
              matchIdx = i
              break
            }
          }
        }
        if (matchIdx >= 0) {
          const dec = decs[matchIdx]!
          if (dec.verdict === 'ask') {
            this.seenPrompts.set(a.pane, promptKey)
            this.escalatedPrompts.set(a.pane, {promptKey, seq: a.seq})
            decs.splice(matchIdx, 1)
            if (decs.length === 0) this.hookDecisions.delete(a.pane)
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
              this.dispatchTuiApprove(a, promptSig, promptKey, analysis.oneTimeYesKey!, dec.command, dec.reason, false)
              continue
            }
          }
        }
      }

      if ((this.hookInFlight.get(a.pane)?.until ?? 0) > now) continue
      const recentHook = this.hookHandledAt.get(a.pane)
      if (recentHook && now - recentHook < (scrHash ? approveFallbackMs : HOOK_DEDUPE_MS)) continue

      // Hard cap per (pane, seq, optsSig) so unforeseen dynamic screen chrome can
      // never cause an unbounded Jev re-evaluation loop.
      const prevStreak = this.tuiEvalStreak.get(a.pane)
      if (prevStreak && prevStreak.seq === a.seq && prevStreak.optsSig === optsSig) {
        if (prevStreak.count >= MAX_TUI_EVALS_PER_SEQ) {
          this.seenPrompts.set(a.pane, promptKey)
          this.escalatedPrompts.set(a.pane, {promptKey, seq: a.seq})
          continue
        }
        this.tuiEvalStreak.set(a.pane, {seq: a.seq, optsSig, count: prevStreak.count + 1})
      } else {
        this.tuiEvalStreak.set(a.pane, {seq: a.seq, optsSig, count: 1})
      }

      this.seenPrompts.set(a.pane, promptKey)

      const hardNever = checkHardNever(analysis.command).blocked
      const alreadyEscalatedThisSeq = this.escalatedPrompts.get(a.pane)?.seq === a.seq
      const canMaskEval =
        !this.cfg.shadow &&
        !analysis.truncated &&
        Boolean(analysis.oneTimeYesKey) &&
        !this.paneState(a.pane).vetoed &&
        !alreadyEscalatedThisSeq &&
        !(hardNever && !this.isAway())
      if (canMaskEval) {
        const until = Date.now() + EVAL_MASK_MAX_MS
        this.tuiBusyUntil.set(a.pane, {promptKey, until})
        this.scheduleUnmask(a.pane, until)
      } else {
        this.escalatedPrompts.set(a.pane, {promptKey, seq: a.seq})
      }

      this.inFlight.add(a.pane)
      void this.evaluateTuiPane(a, opts, promptSig, promptKey, analysis).finally(() => {
        this.inFlight.delete(a.pane)
        if (this.tuiBusyUntil.get(a.pane)?.promptKey === promptKey) {
          this.tuiBusyUntil.delete(a.pane)
        }
      })
    }
  }

  // Returns the agent list to publish to the UI (core.step / /api/state),
  // temporarily masking blocked permission prompts as `working` while the
  // Permission Guard evaluates or settles them so auto-approved prompts never
  // flash in the rail, inbox, dock, or remote views.
  maskForUi(agents: readonly Agent[]): Agent[] {
    if (this.cfg.mode === 'off' || this.cfg.shadow) return [...agents]
    const now = Date.now()
    const away = this.isAway()
    return agents.map((a) => {
      if (!Core.isBlocked(a.status)) return a
      const opts = a.screen ? Core.options(a.screen, a.pane) : []
      const optsSig = Core.optsSig(opts)
      let promptKey = ''
      let nonPermPrompt = false
      let hardNever = false
      let remoteEligible = false
      if (optsSig) {
        this.paintGrace.delete(a.pane)
        const analysis = analyzeScreenPrompt(a.screen, opts)
        promptKey = `${a.seq}|${tuiPromptSig(optsSig, analysis)}`
        nonPermPrompt = !analysis.isPermissionPrompt
        hardNever = analysis.isPermissionPrompt && checkHardNever(analysis.command).blocked
        remoteEligible = analysis.isPermissionPrompt && !analysis.truncated && Boolean(analysis.oneTimeYesKey)
      }
      const esc = this.escalatedPrompts.get(a.pane)
      const escalated = Boolean(esc && ((promptKey && esc.promptKey === promptKey) || esc.seq === a.seq))
      const hookBusy = (this.hookInFlight.get(a.pane)?.until ?? 0) > now
      const hookSettled = (this.hookSettledUntil.get(a.pane) ?? 0) > now
      const tb = this.tuiBusyUntil.get(a.pane)
      const tuiBusy = Boolean(tb && tb.until > now && (!promptKey || tb.promptKey === promptKey))
      const ts = this.tuiSettled.get(a.pane)
      const tuiSettled = Boolean(ts && ts.until > now && (!promptKey || ts.promptKey === promptKey))

      let remotePending = false
      if (!this.ownsPane(a.pane) && promptKey && remoteEligible && !hardNever && !escalated) {
        let rg = this.remoteGrace.get(a.pane)
        if (!rg || rg.promptKey !== promptKey) {
          rg = {promptKey, until: now + REMOTE_GRACE_MS}
          this.remoteGrace.set(a.pane, rg)
          this.scheduleUnmask(a.pane, rg.until)
        }
        remotePending = rg.until > now
      }

      let paintSettling = false
      if (!optsSig && !escalated) {
        let pg = this.paintGrace.get(a.pane)
        if (pg === undefined) {
          pg = now + PAINT_GRACE_MS
          this.paintGrace.set(a.pane, pg)
          this.scheduleUnmask(a.pane, pg)
        }
        paintSettling = pg > now
      }

      const pending = hookBusy || hookSettled || tuiBusy || tuiSettled || remotePending || paintSettling
      const mask = shouldMaskBlockedForUi({
        mode: this.cfg.mode,
        shadow: this.cfg.shadow,
        away,
        status: a.status,
        vetoed: this.paneState(a.pane).vetoed,
        hardNever,
        nonPermPrompt,
        escalated,
        pending,
      })
      return mask ? {...a, status: 'working'} : a
    })
  }

  private matchesPrompt(a: Agent, promptSig: string): boolean {
    const cur = Core.findAgent(this.host.agents(), a.pane)
    if (!cur) return false
    const curOptsList = Core.options(cur.screen, cur.pane)
    const curOptsSig = Core.optsSig(curOptsList)
    const curPromptSig = curOptsSig ? tuiPromptSig(curOptsSig, analyzeScreenPrompt(cur.screen, curOptsList)) : ''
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
      const until = Date.now() + SETTLED_GRACE_MS
      this.tuiSettled.set(a.pane, {promptKey, until})
      this.scheduleUnmask(a.pane, until)
      void this.host.press(a.pane, key).then((ok) => {
        if (emitReceipt) {
          this.host.postReceipt(`jev approved · ${clip(command || a.kind, 48)}`, ok, reason)
        }
      })
    }
    if (this.cfg.undoMs <= 0) {
      firePress()
      this.tuiBusyUntil.delete(a.pane)
    } else {
      // Non-zero undo delay: surface the prompt so the user can veto before the press fires.
      this.tuiBusyUntil.delete(a.pane)
      this.host.republish?.()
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
      tool: 'command',
      command: analysis.command,
      reason: analysis.reason,
      truncated: analysis.truncated,
      isPermPrompt: analysis.isPermissionPrompt,
      hasOneTimeYes: Boolean(analysis.oneTimeYesKey),
      options: opts.map((o) => `${o.key}. ${o.label}`),
      transcriptPath: cached?.transcriptPath || undefined,
      reflexSent: this.sentHistory.get(a.pane),
    }

    const st0 = this.paneState(a.pane)
    const ev = await evaluateGate(req, this.cfg, this.isAway(), st0, this.host.home, this.host.callJev)
    this.afterDecision('tui', a.pane, a.kind || 'agent', a.cwd, ev)

    if (!this.matchesPrompt(a, promptSig)) {
      this.tuiBusyUntil.delete(a.pane)
      this.host.republish?.()
      return
    }

    if (ev.verdict === 'approve' && analysis.oneTimeYesKey) {
      this.dispatchTuiApprove(a, promptSig, promptKey, analysis.oneTimeYesKey, ev.command, ev.reason, true)
      return
    }

    if ((ev.verdict === 'defer' || ev.verdict === 'reject_hard') && analysis.rejectKey && ev.steer) {
      const until = Date.now() + SETTLED_GRACE_MS
      this.tuiSettled.set(a.pane, {promptKey, until})
      this.scheduleUnmask(a.pane, until)
      this.tuiBusyUntil.delete(a.pane)

      const needsAsyncSteer = analysis.isCodexAbort || !analysis.inlineReject
      const nextSt = stepPaneGate(this.paneState(a.pane), {
        op: 'guided_reject',
        cmdHash: ev.cmdHash,
        needsAsyncSteer,
      })
      this.panes.set(a.pane, nextSt)
      if (needsAsyncSteer) this.pendingSteerText.set(a.pane, ev.steer)
      const pressed = await this.host.press(a.pane, analysis.rejectKey)
      if (pressed && analysis.inlineReject && !analysis.isCodexAbort) {
        // Inline modal reject (e.g. Claude Code "No, and tell Claude...").
        await Host.sleep(200)
        await this.host.type(a.pane, ev.steer)
        await Host.sleep(80)
        await this.host.press(a.pane, 'enter')
      }
      return
    }

    // Escalated to user (`ask`, shadow mode, or missing keys): unmask immediately.
    this.tuiBusyUntil.delete(a.pane)
    this.escalatedPrompts.set(a.pane, {promptKey, seq: a.seq})
    this.host.republish?.()
  }

  private afterDecision(source: 'hook' | 'tui', pane: string, harness: string, cwd: string, ev: GateEvaluation) {
    this.recordEvent({
      at: Date.now(),
      pane,
      harness,
      source,
      verdict: ev.verdict,
      rawVerdict: ev.rawVerdict,
      command: clip(ev.command, 140),
      reason: ev.reason,
      shadow: this.cfg.shadow,
      jevMs: ev.jevMs,
    })

    const label = `${harness} · ${Core.baseName(cwd) || pane || 'session'}`
    if (this.cfg.shadow && ev.rawVerdict !== 'ask') {
      this.host.postReceipt(`jev shadow (${ev.rawVerdict}) · ${clip(ev.command, 44)}`, true, ev.reason)
      return
    }
    if (ev.verdict === 'approve' && source === 'hook') {
      this.host.postReceipt(`jev approved · ${clip(ev.command, 48)}`, true, ev.reason)
    } else if (ev.verdict === 'defer' || ev.verdict === 'reject_hard') {
      const title = ev.verdict === 'defer' ? 'deferred while away' : 'blocked while away'
      this.host.postNote(pane, label, title, `${clip(ev.command, 200)}\n\n${ev.reason}`)
    }
  }
}
