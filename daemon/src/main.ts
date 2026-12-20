// reflexd: the IO shell around core.step.
//
//   actor   one owner of the State; every change is core.step
//   ticker  posts tick so the undo window can expire
//   poller  posts the agents (with a screen for agents that changed)
//   indexer runs reflex-scan.sh and posts the folder index
//   http    one task per connection: the JSON API and the web remote
//   exec    one task per dispatch that leaves its undo window

import type {ServerWebSocket} from 'bun'
import {createHash, randomBytes} from 'node:crypto'
import {renameSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {mkdir, readdir, readFile, unlink, writeFile} from 'node:fs/promises'
import type {Socket} from 'node:net'
import {hostname, tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {gunzipSync, gzipSync} from 'node:zlib'
import {CameraRelay, type CamRole} from './cam-relay.ts'
import * as Core from './core.ts'
import {RemoteResumes} from './resume.ts'
import {CoreChannel, CoreStreamClient} from './core-stream.ts'
import {Alerts, alertIds} from './alerts.ts'
import {prepareFeedImages} from './feed-images.ts'
import * as FP from './feed-policy.ts'
import {FeedRuntime, type ResumePostSessionRequest, type ResumePostSessionResult} from './feed-runtime.ts'
import * as Ix from './folders.ts'
import {focusedPermission} from './permission-menus.ts'
import {deliverClaudeChoice} from './claude-choice.ts'
import {analyzeScreenPrompt, SUPPORTED_GATE_HARNESSES, sameBlockedPrompt} from './gate.ts'
import {ChildEvents, graceMs} from './child-events.ts'
import {GateRuntime} from './gate-runtime.ts'
import * as Hc from './hc.ts'
import {MediaStreams, mediaResponse} from './media-stream.ts'
import {remoteMedia} from './remote-media.ts'
import * as Herdr from './herdr.ts'
import * as Host from './host.ts'
import * as Http from './http.ts'
import {JevSession} from './jev.ts'
import * as Js from './js.ts'
import type {J, Res} from './js.ts'
import * as Link from './link.ts'
import type {Action, Agent, Dispatch, Folder, Msg, Opt, Reply, State} from './model.ts'
import {emptyState, showStatus, spec} from './model.ts'
import * as P from './past.ts'
import * as R from './route.ts'
import {isEmpty, lines, orElse, readU32, showU32, trim} from './str.ts'
import * as Term from './term.ts'
import {terminalTicket} from './term-ticket.ts'
import {bindPaint} from './paint-lane.ts'
import {TermWsSession} from './term-ws.ts'
import {CuaBroker, openDriver} from './cua.ts'
import {LOCAL_DESKTOP_ID, normalizeMachineId, VOXL_PRESETS, VoxlManager, type VoxlWsBridge} from './voxl.ts'

// Config
// ------

export type Cfg = {
  sock: string
  core: string
  shell: string
  backend: string
  link: string
  bind: string
  port: number
  token: string
  jev: string
  jevProvider?: string
  jevLongContext?: boolean
  harness: string
  defaultMachine?: string
  threshold: number
  home: string
  data: string
  web: string
  scan: string
  undo: number
  shown: boolean
}

const u32Env = (name: string, dflt: number) => readU32(Host.env(name, '')) ?? dflt

export function load(): Cfg {
  const env = Host.env
  const home = env('HOME', '/tmp')
  const session = env('HERDR_SESSION', '')
  const sock = env('REFLEX_HERDR_SOCKET', isEmpty(session) ? home + '/.config/herdr/herdr.sock' : home + '/.config/herdr/sessions/' + session + '/herdr.sock')
  const hcSession = env('HC_SESSION', 'default')
  // herdr-core's socket on macOS when nothing moves it (HC_SOCKET, its config
  // or XDG_RUNTIME_DIR do: the app works that out and passes REFLEX_CORE_SOCKET).
  const core = env('REFLEX_CORE_SOCKET', home + '/.local/state/herdr-core/' + hcSession + '/' + hcSession + '.sock')
  const given = env('REFLEX_TOKEN', '')
  const data = env('REFLEX_DATA', home + '/Library/Application Support/Reflex')
  return {
    sock,
    core,
    shell: env('SHELL', '/bin/zsh'),
    backend: env('REFLEX_BACKEND', 'core'),
    bind: env('REFLEX_BIND', '127.0.0.1'),
    port: u32Env('REFLEX_PORT', 47823),
    token: isEmpty(given) ? 'rx' + showU32(Host.randomU32()) + showU32(Host.randomU32()) : given,
    jev: env('REFLEX_JEV', 'jev-fabric'),
    jevProvider: orElse(env('DECISION_PROVIDER', ''), env('JEV_PROVIDER', 'typesafe')),
    jevLongContext: isTrue(env('REFLEX_JEV_LONG_CONTEXT', '')),
    harness: env('REFLEX_HARNESS', 'claude'),
    defaultMachine: env('REFLEX_DEFAULT_MACHINE', ''),
    threshold: u32Env('REFLEX_THRESHOLD', 6000),
    home,
    data,
    web: env('REFLEX_WEB', 'web'),
    scan: env('REFLEX_SCAN', 'reflex-scan.sh'),
    undo: u32Env('REFLEX_UNDO_MS', 0),
    link: env('REFLEX_LINK_SOCKET', data + '/link.sock'),
    shown: isEmpty(given),
  }
}

// Where the app forwards other machines' herdr sockets, and `list` there
// names the machines it keeps a tunnel to.
const machinesDir = (c: Cfg) => c.data + '/machines'

// Local harness profiles & defaults (mirrors app/Sources/Reflex/Profiles.swift).
const BARE_ALLOWED = ['pi', 'pi-fabric', 'opencode', 'amp'] as const

export function parseProfileDefaults(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const parts = trim(raw).split(/\s+/)
    if (parts.length >= 2 && parts[0] && parts[1] && R.HARNESSES.includes(parts[0])) {
      out[parts[0]] = parts[1]
    }
  }
  return out
}

export function readLocalProfiles(home: string): string[] {
  if (isEmpty(home)) return []
  const root = join(home, '.reflex', 'profiles')
  if (!existsSync(root)) return []
  const out: string[] = []
  for (const h of R.HARNESSES) {
    const dir = join(root, h)
    let names: string[] = []
    try {
      names = readdirSync(dir).sort()
    } catch {
      continue
    }
    for (const n of names) {
      if (!n || n.startsWith('.')) continue
      try {
        if (statSync(join(dir, n)).isDirectory()) out.push(spec(h, n))
      } catch {}
    }
  }
  return out
}

export function readProfileDefaults(home: string): Record<string, string> {
  if (isEmpty(home)) return {}
  const file = join(home, '.reflex', 'profiles', 'defaults')
  if (!existsSync(file)) return {}
  try {
    return parseProfileDefaults(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

export function computeProfileChoices(profiles: readonly string[]): string[] {
  if (profiles.length === 0) return [...R.HARNESSES]
  const rank = (x: string) => {
    const idx = R.HARNESSES.indexOf(R.splitSpec(x).kind)
    return idx < 0 ? R.HARNESSES.length : idx
  }
  const hasKind = new Set(profiles.map((p) => R.splitSpec(p).kind))
  const bare = BARE_ALLOWED.filter((h) => !hasKind.has(h))
  return [...new Set([...profiles, ...bare])].sort((a, b) => {
    const d = rank(a) - rank(b)
    return d !== 0 ? d : a.localeCompare(b)
  })
}

export function resolveHarnessSpec(stored: string, choices: readonly string[], defaults: Readonly<Record<string, string>>): string {
  const s = trim(stored)
  if (!s) return choices[0] ?? 'claude'
  if (choices.includes(s)) return s
  const ofKind = (kind: string): string | undefined => {
    const mine = choices.filter((c) => R.splitSpec(c).kind === kind)
    const def = defaults[kind]
    if (def && mine.includes(spec(kind, def))) return spec(kind, def)
    return mine[0]
  }
  return ofKind(R.splitSpec(s).kind) ?? ofKind('claude') ?? choices[0] ?? s
}

export type DaemonSettingsFile = {
  decisionImages?: boolean
  harness?: string
  defaultMachine?: string
  choices?: string[]
}

export function readDaemonSettings(dataDir: string): DaemonSettingsFile {
  if (isEmpty(dataDir)) return {}
  const file = join(dataDir, 'settings.json')
  if (!existsSync(file)) return {}
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: DaemonSettingsFile = {}
    if (typeof raw.decisionImages === 'boolean') out.decisionImages = raw.decisionImages
    if (typeof raw.harness === 'string' && trim(raw.harness)) out.harness = trim(raw.harness)
    if (typeof raw.defaultMachine === 'string') out.defaultMachine = trim(raw.defaultMachine)
    if (Array.isArray(raw.choices)) {
      const valid = raw.choices
        .filter((x): x is string => typeof x === 'string' && !isEmpty(trim(x)))
        .map((x) => trim(x))
        .filter((x) => R.HARNESSES.includes(R.splitSpec(x).kind))
      if (valid.length > 0) out.choices = [...new Set(valid)]
    }
    return out
  } catch {
    return {}
  }
}

export type ClientConfig = {
  decisionImages: boolean
  harness: string
  defaultMachine: string
  choices: string[]
  defaults: Record<string, string>
  machines: string[]
  machineStates: Record<string, string>
}

// The socket a pane lives behind: herdr-core's, or a herdr's (see term.ts).
const at = (c: Cfg, pane: string) => Term.at(c.sock, c.core, machinesDir(c), pane)

// A token the daemon made up is printed once so it can be used; one given in
// REFLEX_TOKEN never reaches the log.
export const readyLine = (c: Cfg): string =>
  Js.obj([
    Js.kv(
      'ready',
      Js.obj([
        Js.kv('url', Js.str('http://' + c.bind + ':' + showU32(c.port))),
        Js.kv('port', Js.num(c.port)),
        Js.kv('token', Js.str(c.shown ? c.token : '(from REFLEX_TOKEN)')),
        Js.kv('herdr', Js.str(c.sock)),
        Js.kv('core', Js.str(c.core)),
        Js.kv('backend', Js.str(c.backend)),
        Js.kv('harness', Js.str(c.harness)),
        Js.kv('data', Js.str(c.data)),
      ]),
    ),
  ])

const print = (s: string) => process.stdout.write(s + '\n')

// The actor
// ---------
// One owner of the State. Every change goes through core.step, one message
// at a time, in the order they were sent; the dispatches a step releases run
// after it, each on its own.

class Actor {
  private state: State
  private queue: Msg[] = []
  private busy = false
  constructor(
    undo: number,
    private readonly run: (d: Dispatch) => void,
  ) {
    this.state = emptyState(undo)
  }
  alerts(feed: string[]) {
    return alertIds(this.state.inbox, feed)
  }
  // Send a message and take the actor's reply.
  ask(msg: Msg): Reply {
    // A message sent while a step runs (never, as dispatches start after it)
    // would wait its turn; asks never come from inside a step.
    const out = Core.step(this.state, msg)
    this.state = out.state
    for (const d of out.run) queueMicrotask(() => this.run(d))
    return out.reply
  }
  post(msg: Msg): void {
    this.queue.push(msg)
    if (this.busy) return
    this.busy = true
    try {
      while (this.queue.length > 0) this.ask(this.queue.shift()!)
    } finally {
      this.busy = false
    }
  }
}

const textOf = (r: Reply) => (r.r === 'text' ? r.json : '{}')

// Running dispatches
// ------------------

const okDetail = <T>(r: Res<T>, detail: string): Res<string> => (r.ok ? Js.done(detail) : r)

function stdoutOf(r: Res<Host.Ran>): Res<string> {
  if (!r.ok) return r
  return r.v.status === 0 ? Js.done(r.v.out) : Js.fail(r.v.status, orElse(trim(r.v.err), trim(r.v.out)))
}

const textOr = (r: Res<string>, prev: string) => (r.ok ? r.v : prev)

const RECENT_ACTION_GRACE_MS = 2500
const MAX_WORKING_BLIP_HOLD_MS = 10000

// Keep a blocked prompt stable across spurious status_ms (seq) bumps and
// transient parallel-tool `working` blips when the exact same active prompt is
// still painted on screen, so Inbox cards never flicker or rotate item IDs.
export function stabilizeBlockedAgent(
  prev: Agent | undefined,
  cur: Agent,
  recentlyActed: boolean,
  blipHoldExpired: boolean,
): {agent: Agent; heldWorkingBlip: boolean} {
  if (!prev || !Core.isBlocked(prev.status)) return {agent: cur, heldWorkingBlip: false}
  const prevOpts = prev.screen ? Core.options(prev.screen, '') : []
  const prevSig = Core.optsSig(prevOpts)
  if (!prevSig) return {agent: cur, heldWorkingBlip: false}
  const curOpts = cur.screen ? Core.options(cur.screen, '') : []
  const curSig = Core.optsSig(curOpts)

  if (Core.isBlocked(cur.status)) {
    if (prev.seq !== cur.seq && (!curSig || sameBlockedPrompt(prev.screen, prevOpts, cur.screen, curOpts))) {
      return {agent: {...cur, sourceSeq: cur.sourceSeq ?? cur.seq, seq: prev.seq}, heldWorkingBlip: false}
    }
    return {agent: cur, heldWorkingBlip: false}
  }

  if (cur.status === 'working' && !recentlyActed && !blipHoldExpired && curSig && sameBlockedPrompt(prev.screen, prevOpts, cur.screen, curOpts)) {
    return {agent: {...cur, status: 'blocked', sourceSeq: cur.sourceSeq ?? cur.seq, seq: prev.seq}, heldWorkingBlip: true}
  }
  return {agent: cur, heldWorkingBlip: false}
}

import {PhoneRelay, type PhoneRole} from './phone.ts'

export type WsData =
  | {kind: 'phone'; role: PhoneRole}
  | {kind: 'state'; alerts?: boolean}
  | {kind: 'paint'; deadline?: ReturnType<typeof setTimeout>; binding?: ReturnType<typeof bindPaint>}
  | {kind: 'term'; continuity?: boolean; handshake?: ReturnType<typeof setTimeout>; observerOnly?: boolean; stream: string; gzip: boolean; pane: string; cols: number; rows: number; session?: TermWsSession}
  | {kind: 'voxl'; machine: string; auth: {authenticated: boolean; cookieAuth: boolean; sameOrigin: boolean}; bridge?: VoxlWsBridge | null}
  | {kind: 'cam-local'; role: CamRole}
  | {kind: 'cam-remote'; machine: string; auth: {authenticated: boolean; cookieAuth: boolean; sameOrigin: boolean}; bridge?: VoxlWsBridge | null}

export const POLL_FAST_MS = 700
export const POLL_EVENTS_MS = 3000
export const EVENT_WAKE_DEBOUNCE_MS = 40
export const RESTART_GRACE_MS = 2500

export type CoreEventAction = {wake: boolean; restartedTerminal?: string}

// Classify one JSON line from herdr-core `events.subscribe {}`.
// Ignores high-frequency / non-agent-state notifications (size, doc, heartbeat)
// and flags `restarted` terminals so OSC 7577 in-place recovery gets a brief
// boot grace window before /api/stopped treats them as fallen back to a shell.
export function classifyCoreEventLine(line: string): CoreEventAction {
  if (!line) return {wake: false}
  let parsed: {method?: string; params?: {type?: string; terminal?: string}}
  try {
    parsed = JSON.parse(line) as typeof parsed
  } catch {
    return {wake: false}
  }
  const method = parsed.method ?? ''
  if (method === 'heartbeat') return {wake: false}
  if (method === 'missed') return {wake: true}
  if (method !== 'event') return {wake: false}
  const kind = parsed.params?.type ?? ''
  if (!kind || kind === 'size' || kind === 'doc' || kind === 'heartbeat') return {wake: false}
  const terminal = typeof parsed.params?.terminal === 'string' ? parsed.params.terminal : ''
  if (kind === 'restarted' && terminal) return {wake: true, restartedTerminal: terminal}
  return {wake: true}
}

// Reconciliation poll cadence: 700 ms when push events aren't active, when any
// agent is blocked (modal screens can change without a 7501 event), or when
// legacy herdr sockets are active; 3000 ms safety tick while push events run.
export function pollIntervalMs(eventsLive: boolean, hasBlocked: boolean, hasLegacyHerdr: boolean): number {
  if (!eventsLive || hasBlocked || hasLegacyHerdr) return POLL_FAST_MS
  return POLL_EVENTS_MS
}

type ProfileUsage = {
  plan: string | null
  at: number
  stale: boolean
  windows: {label: string; percent: number; resetsAt: number | null}[]
}

export function remoteProfileNames(output: string): string[] {
  const specs = lines(output).map(line => line.split('\t')[0]!)
  return [...new Set(specs.filter(spec => R.HARNESSES.includes(R.splitSpec(spec).kind) &&
    /^[a-z-]+\[[a-z0-9_-][a-z0-9._-]*\]$/.test(spec)))].sort()
}

export async function profilePage(home: string) {
  const names = new Set(readLocalProfiles(home))
  // Include synced logins even before their first local session.
  try {
    for (const file of readdirSync(join(home, '.reflex', 'keys', 'profiles'))) {
      if (file.endsWith('.json')) names.add(file.slice(0, -5))
    }
  } catch {}
  const defaults = readProfileDefaults(home)
  // Only harnesses with provider limits belong here. A failed read still gets a card.
  const supported = [...names].filter(s => /^(claude|codex|agy)(\[[a-z0-9_-][a-z0-9._-]*\])?$/.test(s))
    .sort((a, b) => R.HARNESSES.indexOf(R.splitSpec(a).kind) - R.HARNESSES.indexOf(R.splitSpec(b).kind) || a.localeCompare(b))
  if (!supported.length) return {ok: true, profiles: []}

  async function readKeys(args: string[], timeout: number): Promise<Record<string, unknown>[]> {
    try {
      const result = await Host.run(join(home, '.local/bin/reflex-keys'), args, '', 1048576, timeout)
      const rows = JSON.parse(textOr(stdoutOf(result), '[]'))
      if (Array.isArray(rows)) return rows.filter(row => typeof row?.profile === 'string')
    } catch {} // Older versions may not support both commands.
    return []
  }
  const [limits, accounts] = await Promise.all([
    readKeys(['usage', '--json', ...supported], 45000),
    readKeys(['status', '--json'], 10000),
  ])
  // Never forward raw provider errors or credential metadata to the browser.
  const usage = new Map<string, ProfileUsage>()
  for (const row of limits) {
    if (typeof row.profile !== 'string' || !Array.isArray(row.windows)) continue
    usage.set(row.profile, {
      plan: typeof row.plan === 'string' ? row.plan : null,
      at: typeof row.at === 'number' && Number.isFinite(row.at) ? row.at : 0,
      stale: Boolean(row.error),
      windows: row.windows.flatMap((w: ProfileUsage['windows'][number]) =>
        typeof w?.label === 'string' && Number.isFinite(w.percent)
          ? [{label: w.label, percent: w.percent, resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt : null}]
          : []),
    })
  }
  const machineNames = (value: unknown) => Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string').map(v => v.split(' (')[0]!)
    : []
  return {ok: true, profiles: supported.map(name => {
    const {kind, profile} = R.splitSpec(name)
    const row = accounts.find(account => account.profile === name)
    const status = row ? {
      owner: row.here === 'holder' ? hostname().replace(/\.local$/, '') + ' (this Mac)'
        : typeof row.holder === 'string' && row.holder !== row.holderId ? row.holder : null,
      expires: typeof row.expires === 'number' ? row.expires : null,
      current: machineNames(row.current),
      behind: machineNames(row.behind),
      warning: Boolean(row.error || (Array.isArray(row.warnings) && row.warnings.length) ||
        !['usable', 'placeholder'].includes(String(row.login))),
    } : null
    return {name, isDefault: !!profile && defaults[kind] === profile, status, usage: usage.get(name) ?? null}
  })}
}

export class Daemon {
  private profilesRequest?: ReturnType<typeof profilePage>

  readonly actor: Actor
  readonly jevSession: JevSession
  readonly childEvents: ChildEvents
  readonly gate: GateRuntime
  readonly feed: FeedRuntime
  readonly coreStream: CoreStreamClient
  readonly cua: CuaBroker
  readonly voxl: VoxlManager
  readonly cam = new CameraRelay()
  private closed = false
  private coreEventsSub: CoreChannel | null = null
  private coreEventsLive = false
  private coreEventsBuf = ''
  private readonly remoteResumes = new RemoteResumes()
  private recentRestarted = new Map<string, number>()
  private pollWakeResolve: (() => void) | null = null
  private pollWakePending = false
  private pollWakeTimer: ReturnType<typeof setTimeout> | null = null
  private rawAgents: Agent[] = []
  private knownMachineNames: string[] = []
  private coreMachines: Hc.MachineStatus[] = []
  private machineStates: Record<string, string> = {}
  private lastPollOk = false
  private recentActionAt = new Map<string, number>()
  private blipHoldSince = new Map<string, number>()
  private pausedMachines = new Map<string, {until: number; sawDown: boolean}>()
  private transientMissing = new Map<string, number>()
  private recentClosedPanes = new Map<string, number>()
  private lastDownMachines = new Set<string>()
  private activityPingedAt = new Map<string, number>()
  private phones = new PhoneRelay()
  private alertClients = new Set<ServerWebSocket<WsData>>()
  private lastAlerts = ''
  private alerts: Alerts
  private stateClients = new Set<ServerWebSocket<WsData>>()
  private lastPushedState = ''
  private pushScheduled = false
  constructor(readonly cfg: Cfg) {
    this.alerts = new Alerts(cfg.data, createHash('sha256').update(cfg.token).digest('hex'))
    this.actor = new Actor(cfg.undo, (d) => void this.exec(d))
    this.jevSession = new JevSession(cfg.jev)
    this.coreStream = new CoreStreamClient(cfg.core, cfg.home)
    this.voxl = new VoxlManager({home: cfg.home, coreSock: cfg.core, data: cfg.data, web: cfg.web})
    this.gate = new GateRuntime({
      onVeto: pane => this.cua.revokePane(pane),
      onDecision: (pane, verdict) => this.childEvents.decision(pane, verdict),
      home: cfg.home,
      data: cfg.data,
      agents: () => this.rawAgents,
      machines: () => this.knownMachineNames,
      connectedMachines: () => this.coreMachines.filter((m) => m.state === 'connected').map((m) => m.name),
      remoteExec: (machine, line) => Hc.execText(this.cfg.core, machine, line),
      remoteBridge: {
        exec: (machine, argv, timeoutSec) => Hc.execArgv(this.cfg.core, machine, argv, timeoutSec),
        writeFile: (machine, relPath, data) => Hc.writeFile(this.cfg.core, machine, relPath, data),
      },
      callJev: (line, max, timeoutMs) => this.jev(line, max, timeoutMs),
      decisionOpts: decisionOpts(cfg),
      press: async (pane, key, expected) => {
        if (expected?.kind === 'claude' && /^[1-9]$/.test(key))
          return this.claudeChoice(pane, key, expected.screen, false)
        this.noteAction(pane)
        return (await Term.press(at(this.cfg, pane), Term.bare(pane), key)).ok
      },
      type: async (pane, text) => {
        this.noteAction(pane)
        return (await this.sendText(pane, text)).ok
      },
      prompt: async (pane, text) => {
        this.noteAction(pane)
        return (await Term.prompt(at(this.cfg, pane), Term.bare(pane), text)).ok
      },
      postNote: (pane, agent, title, body) => this.post({m: 'post', kind: 'note', pane, agent, title, body, opts: []}),
      postReceipt: (label, ok, detail) => this.post({m: 'receipted', id: 0, label, ok, detail}),
      republish: () => this.republishUi(),
    })
    this.feed = new FeedRuntime({
      remoteExec: (machine, line) => Hc.execText(cfg.core, machine, line),
      home: cfg.home,
      data: cfg.data,
      agents: () => this.rawAgents,
      sessionForPane: (pane) => {
        const live = this.rawAgents.find((a) => a.pane === pane)
        return live?.session || this.gate.cachedSessionForPane(pane) || ''
      },
      isPaneLive: (pane) => this.probePaneLive(pane),
      isMachineDown: (machine) => this.isMachineDownNow(machine),
      wakeMachine: (machine, pane) => this.wakeMachineAndRefresh(machine, pane),
      resumePostSession: (req) => this.resumeFeedPostSession(req),
      peers: () => this.coreMachines,
      syncPeer: (peerName, payloadJson) => this.syncFeedWithPeer(peerName, payloadJson),
      callDecision: (line, max, timeoutMs) => this.jev(line, max, timeoutMs),
      decisionOpts: () => decisionOpts(this.cfg),
      prompt: async (pane, text) => {
        await this.ensureMachineAwake(Herdr.machine(pane), pane)
        this.noteAction(pane)
        return (await Term.prompt(at(this.cfg, pane), Term.bare(pane), text)).ok
      },
      republish: () => this.scheduleStatePush(),
    })
    this.cua = new CuaBroker({
      machines: () => this.voxl.discoverMachines(),
      open: (machine, id, profile, observe, foreground) => openDriver(machine, id, cfg.home, Host.env('REFLEX_CUA_SCRIPTS', 'scripts'), profile, observe, foreground),
      allowed: (pane, machine, observe) => this.gate.allowComputerUse(pane) && (observe || !this.voxl.isReadOnly(machine)),
      audit: (...args) => this.gate.auditComputerUse(...args),
      notify: (pane, machine, message) => {
        void this.feed.handleSocketRequest({op: 'post', pane, authorName: 'Reflex', title: 'Computer use · ' + machine,
          body: message, mentions: ['user'], kind: 'blocker'}).catch(() => {})
      },
    })
    this.childEvents = new ChildEvents(
      post => { void this.feed.createPost(post) },
      graceMs(Host.env('REFLEX_PARENT_PERMISSION_GRACE_SEC', '60')),
      key => this.feed.clearChildWait(key),
      (agent, command, since) => this.gate.auditPermission(agent, command, since),
    )
  }

  private noteAction(pane: string) {
    if (!pane) return
    const now = Date.now()
    this.recentActionAt.set(pane, now)
    this.blipHoldSince.delete(pane)
    const m = Herdr.machine(pane)
    if (m && now - (this.activityPingedAt.get(m) ?? 0) >= 60_000) {
      this.activityPingedAt.set(m, now)
      void Link.activity(this.cfg.link, m).catch(() => {})
    }
    this.wakePoller(false)
  }

  private wakePoller(immediate = false) {
    if (this.closed) return
    if (immediate) {
      if (this.pollWakeTimer !== null) {
        clearTimeout(this.pollWakeTimer)
        this.pollWakeTimer = null
      }
      if (this.pollWakeResolve) {
        const r = this.pollWakeResolve
        this.pollWakeResolve = null
        r()
      } else {
        this.pollWakePending = true
      }
      return
    }
    if (this.pollWakeTimer !== null) return
    this.pollWakeTimer = setTimeout(() => {
      this.pollWakeTimer = null
      this.wakePoller(true)
    }, EVENT_WAKE_DEBOUNCE_MS)
  }

  private sleepOrWake(ms: number): Promise<void> {
    if (this.closed) return Promise.resolve()
    if (this.pollWakePending) {
      this.pollWakePending = false
      return Host.sleep(EVENT_WAKE_DEBOUNCE_MS)
    }
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        if (this.pollWakeResolve === done) this.pollWakeResolve = null
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.pollWakeResolve = done
    })
  }

  activeRestartingPanes(nowMs = Date.now()): Set<string> {
    const out = new Set<string>()
    for (const [pane, atMs] of this.recentRestarted) {
      if (nowMs - atMs < RESTART_GRACE_MS) out.add(pane)
      else this.recentRestarted.delete(pane)
    }
    return out
  }

  // Push event listener on herdr-core's global `events.subscribe {}`: wakes
  // `poller()` in ~40 ms on status/lifecycle changes while letting idle polls
  // relax to 3 s. Only subscribes when the core socket is already up (never
  // spawns `hc connect` against a stopped/disabled core) and falls back cleanly
  // to 700 ms polling on disconnect or older cores.
  async watchCoreEvents() {
    let backoffMs = 1000
    while (!this.closed) {
      if (isEmpty(this.cfg.core) || !(await Hc.up(this.cfg.core))) {
        this.coreEventsLive = false
        await Host.sleep(backoffMs)
        backoffMs = Math.min(5000, backoffMs * 2)
        continue
      }
      let sub: CoreChannel
      try {
        sub = await this.coreStream.subscribeAll()
      } catch {
        this.coreEventsLive = false
        await Host.sleep(backoffMs)
        backoffMs = Math.min(10000, backoffMs * 2)
        continue
      }
      if (this.closed) {
        sub.close()
        return
      }
      backoffMs = 1000
      this.coreEventsSub = sub
      this.coreEventsLive = true
      this.coreEventsBuf = ''
      this.wakePoller(true)
      await new Promise<void>((resolve) => {
        sub.start({
          onData: (bytes) => {
            if (this.closed || this.coreEventsSub !== sub) return
            this.coreEventsBuf += new TextDecoder().decode(bytes)
            for (;;) {
              const nl = this.coreEventsBuf.indexOf('\n')
              if (nl < 0) break
              const line = this.coreEventsBuf.slice(0, nl)
              this.coreEventsBuf = this.coreEventsBuf.slice(nl + 1)
              const act = classifyCoreEventLine(line)
              if (act.restartedTerminal) {
                const now = Date.now()
                this.recentRestarted.set(act.restartedTerminal, now)
                for (const [pane, atMs] of this.recentRestarted) {
                  if (now - atMs >= RESTART_GRACE_MS * 4) this.recentRestarted.delete(pane)
                }
              }
              if (act.wake) this.wakePoller(false)
            }
          },
          onClose: () => {
            if (this.coreEventsSub === sub) {
              this.coreEventsSub = null
              this.coreEventsLive = false
            }
            this.wakePoller(true)
            resolve()
          },
        })
      })
      if (!this.closed) await Host.sleep(backoffMs)
    }
  }

  isMachineDownNow(machine: string): boolean {
    if (!machine) return false
    if (this.lastDownMachines.has(machine) || this.pausedMachines.has(machine)) return true
    return this.coreMachines.some((c) => c.name === machine && c.state !== 'connected')
  }

  async ensureMachineAwake(machine: string, pane = ''): Promise<void> {
    if (!machine) return
    if (!this.isMachineDownNow(machine)) return
    const r = await Link.wake(this.cfg.link, machine)
    if (!r.ok) return
    this.pausedMachines.delete(machine)
    this.lastDownMachines.delete(machine)
    this.transientMissing.delete(machine)
    if (pane && Term.core(pane)) {
      const pTerm = Js.obj([Js.kv('terminal', Js.str(pane))])
      for (let i = 0; i < 32; i++) {
        const g = await Hc.call(this.cfg.core, 'terminal.get', pTerm, 3000)
        if (g.ok) break
        await Host.sleep(250)
      }
    }
  }

  async wakeMachineAndRefresh(machine: string, pane = ''): Promise<boolean> {
    if (!machine) return false
    if (!this.isMachineDownNow(machine)) return true
    await this.ensureMachineAwake(machine, pane)
    if (this.cfg.backend !== 'herdr' && !isEmpty(this.cfg.core)) {
      const listed = await Hc.listAgents(this.cfg.core, this.cfg.home)
      if (listed.ok) {
        const other = this.rawAgents.filter((a) => !Term.core(a.pane))
        this.rawAgents = [...listed.v.agents, ...other]
        this.coreMachines = listed.v.machines
        this.lastDownMachines = new Set(listed.v.down)
      }
    }
    return !this.isMachineDownNow(machine)
  }

  async probePaneLive(pane: string): Promise<boolean> {
    if (!pane) return false
    if (Term.core(pane) && this.cfg.backend !== 'herdr' && !isEmpty(this.cfg.core)) {
      const g = await Hc.call(this.cfg.core, 'terminal.get', Js.obj([Js.kv('terminal', Js.str(pane))]), 3000)
      if (g.ok) {
        return Js.textAt(g.v, 'state') !== 'finished' && !isEmpty(Hc.kindOf(g.v))
      }
      const msg = g.msg.toLowerCase()
      if (msg.includes('not_found') || msg.includes('not found') || msg.includes('no terminal') || msg.includes('exited') || msg.includes('finished')) {
        return false
      }
      // Transient transport/timeout error: treat as still live so we don't spawn duplicates.
      return true
    }
    return this.rawAgents.some((a) => a.pane === pane)
  }

  private republishUi() {
    if (!this.lastPollOk) return
    this.post({m: 'polled', ok: true, agents: this.gate.maskForUi(this.rawAgents)})
  }

  statePayload(): string {
    const base = this.askText({m: 'query'})
    const s = this.feed.summary()
    const extra = `,"feed":{"rev":${s.rev},"open":${s.open},"urgent":${s.urgent}}`
    return base.endsWith('}') ? base.slice(0, -1) + extra + '}' : base
  }

  private hasListeners() {
    return this.alertClients.size || this.alerts.active || this.stateClients.size
  }

  private scheduleStatePush() {
    if (!this.hasListeners() || this.pushScheduled) return
    this.pushScheduled = true
    queueMicrotask(() => {
      this.pushScheduled = false
      if (!this.hasListeners()) return
      if (this.alerts.active || this.alertClients.size) {
        const ids = this.actor.alerts(this.feed.alertIds())
        if (this.alerts.active) this.alerts.observe(ids)
        const snapshot = JSON.stringify(ids)
        if (snapshot !== this.lastAlerts) {
          this.lastAlerts = snapshot
          for (const ws of this.alertClients) {
            try {
              ws.sendText(snapshot)
            } catch {
              this.alertClients.delete(ws)
            }
          }
        }
      }
      if (!this.stateClients.size) return
      const json = this.statePayload()
      if (json === this.lastPushedState) return
      this.lastPushedState = json
      for (const ws of this.stateClients) {
        try {
          ws.sendText(json)
        } catch {
          this.stateClients.delete(ws)
        }
      }
    })
  }

  close() {
    this.closed = true
    if (this.pollWakeTimer !== null) {
      clearTimeout(this.pollWakeTimer)
      this.pollWakeTimer = null
    }
    this.pollWakeResolve?.()
    this.pollWakeResolve = null
    this.coreEventsSub?.close()
    this.coreEventsSub = null
    this.coreEventsLive = false
    this.feed.stop()
    this.cua.close()
    this.gate.close()
    this.jevSession.close()
    this.coreStream.close()
    this.voxl.close()
    for (const ws of this.stateClients) {
      try {
        ws.close()
      } catch {}
    }
    this.stateClients.clear()
    for (const ws of this.alertClients) ws.close()
    this.alertClients.clear()
  }

  post(msg: Msg) {
    this.actor.post(msg)
    if (msg.m !== 'tick') this.scheduleStatePush()
  }
  askText(msg: Msg): string {
    const out = textOf(this.actor.ask(msg))
    if (msg.m !== 'query' && msg.m !== 'context' && msg.m !== 'tick') this.scheduleStatePush()
    return out
  }

  // A freshly started agent refuses prompts (agent_not_ready) until it is
  // ready: a moment while it registers — or as long as it waits on you, like
  // Claude's "Do you trust this folder?" in a new folder. Retry that, and only
  // that, for up to ten minutes, so the request goes in once you answer.
  async promptRetry(sock: string, pane: string, text: string): Promise<{ok: boolean; detail: string}> {
    let settled = false
    let ok = false
    let detail = ''
    const now = async () => {
      const r = await Term.prompt(sock, pane, text)
      if (r.ok) {
        settled = true
        ok = true
        detail = 'sent'
      } else {
        settled = !retryable(r.msg)
        ok = false
        detail = r.msg
      }
    }
    for (let fuel = 860; fuel > 0 && !settled; fuel--) {
      await Host.sleep(700)
      // Refused before (it was not ready, or waiting on you): send only once
      // it has been idle for a moment. Right after a dialog closes it may take
      // a prompt the agent's input never sees.
      if (isEmpty(detail)) await now()
      else if (readyStatus(await Term.paneStatus(sock, pane))) {
        await Host.sleep(1500)
        if (readyStatus(await Term.paneStatus(sock, pane))) await now()
      }
    }
    return {ok, detail}
  }

  // A prompt taken as typing, or never taken
  // ----------------------------------------
  // A TUI that is busy (just started, or on a Mac under load) can read a
  // pasted prompt and its Enter as one paste, and in a paste Enter is a new
  // line: the words sit in its input and nothing runs. Or the paste lands
  // before its input is listening and is lost: an idle, empty agent. So after
  // each prompt, in the background, while the agent stays idle (at most six
  // looks, 2.5 s apart): the request in its input box gets an Enter; the
  // request nowhere on screen, twice running (a slow paste is not a lost
  // one), is sent once more.
  async confirm(sock: string, pane: string, text: string) {
    const probe = Core.probe(text)
    let missing = false
    let resent = false
    for (let fuel = 6; fuel > 0; fuel--) {
      await Host.sleep(2500)
      const s = await Term.paneStatus(sock, pane)
      const r = await Term.readPane(sock, pane, 'visible', 60)
      const screen = r.ok ? r.v : ''
      if (Core.promptTyped(s, screen, probe)) {
        await Term.press(sock, pane, 'enter')
        print('prompt in ' + pane + ' was typed but not sent: pressed Enter')
        missing = false
      } else if (Core.promptMissing(s, screen, probe)) {
        if (missing && !resent) {
          await Term.prompt(sock, pane, text)
          print('prompt in ' + pane + ' never arrived: sent it again')
          missing = false
          resent = true
        } else missing = true
      } else return
    }
  }

  confirmStart(go: boolean, sock: string, pane: string, text: string) {
    if (go) void this.confirm(sock, pane, text)
  }

  async recordUse(ok: boolean, cwd: string) {
    if (ok) await Host.put(this.cfg.data + '/usage.tsv', 'a', cwd + '\n')
  }

  // A session starts in the herdr of the Mac its folder is on: `sock` is that
  // herdr's socket, `m` the machine ("" for this Mac) and `pane` herdr's own id
  // there; the receipt names the pane as reflexd knows it ("work/w3:p1").
  async spawned(sock: string, m: string, cwd: string, name: string, pane: string, text: string, r: Res<J>): Promise<Res<string>> {
    if (!r.ok) return r
    const st = isEmpty(trim(text)) ? {ok: true, detail: ''} : await this.promptRetry(sock, pane, text)
    await this.recordUse(st.ok, cwd)
    this.confirmStart(st.ok && !isEmpty(trim(text)), sock, pane, text)
    const shown = Term.paneOn(m, pane)
    return st.ok
      ? Js.done('started ' + name + ' in ' + shown)
      : Js.fail(1, 'started ' + name + ' but could not give it your request (' + st.detail + ') — is it still waiting on you?')
  }

  // Started: prompt it when there is a request, else it is simply back.
  async resumed(empty: boolean, sock: string, m: string, cwd: string, name: string, pane: string, text: string, r: Res<J>): Promise<Res<string>> {
    if (empty) return r.ok ? Js.done('resumed ' + name + ' in ' + Term.paneOn(m, pane)) : r
    return this.spawned(sock, m, cwd, name, pane, text, r)
  }

  readMachines = async (): Promise<string[]> =>
    lines(textOr(await Host.readText(machinesDir(this.cfg) + '/list', 65536), ''))
      .map(trim)
      .filter((x) => !isEmpty(x))

  // Where a new session starts: herdr-core, unless you chose herdr
  // (REFLEX_BACKEND=herdr) or the core can't take it: it isn't running here,
  // or the folder is on a machine the core doesn't reach now while herdr's
  // tunnel does (or hasn't added at all).
  async useCore(m: string): Promise<boolean> {
    if (this.cfg.backend === 'herdr' || isEmpty(this.cfg.core)) return false
    if (isEmpty(m)) return Hc.up(this.cfg.core)
    const up = await Hc.machines(this.cfg.core, true)
    const known = await Hc.machines(this.cfg.core, false)
    const hs = await this.readMachines()
    return up.includes(m) || (known.includes(m) && !hs.includes(m))
  }

  // Started in the core with the request as its first prompt (the agent's own
  // argument: nothing to type in, nothing to wait for).
  async coreRun(id: number, m: string, cwd: string, kind: string, session: string, args: string[], text: string, profile: string, pinned = false): Promise<Res<string>> {
    const name = agentName(id, Host.randomU32())
    const a = await Hc.run(this.cfg.core, this.cfg.shell, name, m, Ix.pathOn(cwd), kind, session, args, text, profile, pinned, this.cfg.home)
    if (!a.ok) return a
    // A request that went in counts as using its folder.
    await this.recordUse(!isEmpty(trim(text)), cwd)
    return Js.done('started ' + name + ' in ' + a.v)
  }

  // (A profile is the core's: herdr starts its own agents by kind.)
  async spawnOn(c: boolean, id: number, m: string, cwd: string, kind: string, text: string, profile: string): Promise<Res<string>> {
    if (c) {
      const s = freshSession(kind)
      return this.coreRun(id, m, cwd, kind, s, isEmpty(s) ? [] : ['--session-id', s], text, profile)
    }
    const sock = Herdr.atOf(this.cfg.sock, machinesDir(this.cfg), m)
    const w = await Herdr.newWorkspace(sock, Ix.pathOn(cwd), Core.baseName(cwd))
    if (!w.ok) return w
    const name = agentName(id, Host.randomU32())
    const st = await Herdr.startAgent(sock, name, kind, w.v)
    return this.spawned(sock, m, cwd, name, w.v, text, st)
  }

  // Attaching to a running background session takes no first prompt: the
  // request is sent once it is up, as to any live session.
  async resumePaneOn(
    c: boolean,
    id: number,
    m: string,
    cwd: string,
    kind: string,
    session: string,
    mode: string,
    text: string,
    profile: string,
  ): Promise<Res<{pane: string; detail: string}>> {
    const args = R.resumeArgs(kind, mode, session)
    if (c) {
      const launch = async () => {
        // A resumed (or attached) session keeps its id; a fork's is new and
        // comes to light later (Claude's own session file).
        // (Pinned: it comes back in the profile it was saved in, your own included.)
        if (mode !== 'attach') {
          const name = agentName(id, Host.randomU32())
          const a = await Hc.run(this.cfg.core, this.cfg.shell, name, m, Ix.pathOn(cwd), kind, mode === 'fork' ? '' : session, args, text, profile, true, this.cfg.home)
          if (!a.ok) return a
          await this.recordUse(!isEmpty(trim(text)), cwd)
          return Js.done({pane: a.v, detail: 'started ' + name + ' in ' + a.v})
        }
        const name = agentName(id, Host.randomU32())
        const a = await Hc.run(this.cfg.core, this.cfg.shell, name, m, Ix.pathOn(cwd), kind, session, args, '', profile, true, this.cfg.home)
        if (!a.ok) return a
        const res = await this.resumed(isEmpty(text), this.cfg.core, m, cwd, name, a.v, text, Js.done(Js.NULL))
        return res.ok ? Js.done({pane: a.v, detail: res.v}) : res
      }
      if (!m || !session || (mode !== 'resume' && mode !== 'attach')) return launch()
      return this.remoteResumes.run({machine: m, kind, profile, session},
        () => Hc.call(this.cfg.core, 'terminal.list', '{"all":true}', 8000),
        () => this.activeRestartingPanes(), launch, async pane => {
          if (trim(text)) {
            const result = await this.promptRetry(this.cfg.core, pane, text)
            if (!result.ok) return Js.fail(1, result.detail)
          }
          return Js.done({pane, detail: 'resumed ' + kind + ' in ' + pane})
        })
    }
    const sock = Herdr.atOf(this.cfg.sock, machinesDir(this.cfg), m)
    const w = await Herdr.newWorkspace(sock, Ix.pathOn(cwd), Core.baseName(cwd))
    if (!w.ok) return w
    const name = agentName(id, Host.randomU32())
    const st = await Herdr.startAgentArgs(sock, name, kind, w.v, args)
    const res = await this.resumed(isEmpty(text), sock, m, cwd, name, w.v, text, st)
    return res.ok ? Js.done({pane: Term.paneOn(m, w.v), detail: res.v}) : res
  }

  async resumeOn(c: boolean, id: number, m: string, cwd: string, kind: string, session: string, mode: string, text: string, profile: string): Promise<Res<string>> {
    const r = await this.resumePaneOn(c, id, m, cwd, kind, session, mode, text, profile)
    return r.ok ? Js.done(r.v.detail) : r
  }

  async resumeFeedPostSession(req: ResumePostSessionRequest): Promise<ResumePostSessionResult> {
    const kind = req.authorKind.trim().toLowerCase()
    const rawPath = Ix.pathOn(req.cwd).trim()
    if (!FP.isResumableFeedHarness(kind) || !rawPath) {
      return {ok: false, error: `cannot resume ${req.authorKind || 'session'} without a resumable harness and folder`}
    }
    const m = req.machine || Herdr.machine(req.authorPane) || Ix.machineOf(req.cwd)
    const place = m ? `${m}:${rawPath}` : rawPath
    const normPath = (p: string) => p.replace(/^\/private\/tmp(\/|$)/, '/tmp$1').replace(/\/+$/, '')

    // Check stopped terminals in herdr-core (lost to restart/crash) and saved sessions.tsv.
    let stoppedPaneToClose = ''
    let stoppedSession = ''
    if (req.authorPane && this.cfg.backend !== 'herdr' && !isEmpty(this.cfg.core)) {
      try {
        const rawStopped = await Hc.listStopped(this.cfg.core, this.activeRestartingPanes())
        const parsed = JSON.parse(rawStopped) as {ok?: boolean; stopped?: Array<{pane?: string; session?: string}>}
        const st = parsed.stopped?.find((x) => x.pane === req.authorPane)
        if (st) {
          stoppedPaneToClose = st.pane || ''
          stoppedSession = (st.session || '').trim()
        }
      } catch {}
    }

    const pasts = await this.readPasts().catch(() => [] as P.Past[])
    let session = (req.authorSession || stoppedSession || '').trim()
    let mode = 'resume'

    const modeForPast = (p: P.Past): string => (p.state === 'running' ? 'attach' : p.state === 'elsewhere' ? 'fork' : 'resume')

    if (session) {
      const matched = pasts.find((p) => p.agent === kind && Ix.machineOf(p.cwd) === m && Hc.sameSession(p.id, session))
      if (matched) mode = modeForPast(matched)
    } else {
      const wantPath = normPath(rawPath)
      const candidates = pasts.filter(
        (p) => p.agent === kind && Ix.machineOf(p.cwd) === m && normPath(Ix.pathOn(p.cwd)) === wantPath,
      )
      const exactProfile = candidates.find((p) => (p.profile || '') === (req.authorProfile || ''))
      const best = exactProfile ?? candidates[0]
      if (best) {
        session = best.id
        mode = modeForPast(best)
      } else if (kind !== 'amp') {
        mode = 'continue'
      } else {
        return {ok: false, error: 'no saved amp thread id to resume'}
      }
    }

    await this.ensureMachineAwake(m)
    const id = (Host.randomU32() % 90000) + 10000
    const r = await this.resumePaneOn(await this.useCore(m), id, m, place, kind, session, mode, req.promptText, req.authorProfile)
    if (!r.ok) return {ok: false, error: r.msg}

    if (stoppedPaneToClose && stoppedPaneToClose !== r.v.pane) {
      void Term.closePane(at(this.cfg, stoppedPaneToClose), Term.bare(stoppedPaneToClose)).catch(() => {})
    }
    if (!isEmpty(trim(req.promptText))) {
      this.gate.noteUserTurn(r.v.pane, req.promptText)
      this.noteAction(r.v.pane)
    }
    this.wakePoller(true)
    return {ok: true, pane: r.v.pane, ...(session ? {session} : {})}
  }

  private claudeChoice(pane: string, key: string, screen: string, manual: boolean) {
    const sock = at(this.cfg, pane)
    const target = Term.bare(pane)
    return deliverClaudeChoice(pane, key, screen, manual, async () => {
      const r = await Term.readPane(sock, target, 'visible', 0)
      return r.ok ? r.v : ''
    }, async k => {
      this.noteAction(pane)
      return (await Term.press(sock, target, k)).ok
    }, () => Host.sleep(65))
  }

  async perform(id: number, label: string, a: Action): Promise<Res<string>> {
    const c = this.cfg
    switch (a.type) {
      case 'prompt': {
        // A prompt to a live session: wake if paused, deliver, then watch until it runs.
        await this.ensureMachineAwake(Herdr.machine(a.pane), a.pane)
        this.noteAction(a.pane)
        const r = await Term.prompt(at(c, a.pane), Term.bare(a.pane), a.text)
        if (r.ok) this.confirmStart(true, at(c, a.pane), Term.bare(a.pane), a.text)
        return okDetail(r, 'sent')
      }
      case 'press':
        await this.ensureMachineAwake(Herdr.machine(a.pane), a.pane)
        // The turn can continue during the undo window. Never send a digit
        // into the composer or a different question after this one closes.
        if (a.claudeScreen !== undefined)
          return await this.claudeChoice(a.pane, a.key, a.claudeScreen, true)
            ? Js.done('pressed ' + a.key) : Js.fail(1, 'Claude answer unconfirmed. Check the terminal before retrying.')
        if (a.expectedQuestion) {
          const live = await Term.readPane(at(c, a.pane), Term.bare(a.pane), 'visible', 0)
          const folderChoice = a.folderChoice
          if (folderChoice) {
            const menu = live.ok ? Core.codexFolderAccess(live.v, a.pane) ?? Core.arrowFolderAccess(live.v, a.pane) : undefined
            if (!menu || menu.body !== a.expectedQuestion) return Js.fail(1, 'Folder access prompt changed')
            // The cursor may have moved during the undo window.
            const choice = menu.opts.find(o => o.key === folderChoice)
            if (choice?.action.type !== 'press') return Js.fail(1, 'Missing folder choice')
            a = choice.action
          } else {
            const parse = a.key === 'shift-left' ? Core.queuedCodexQuestion : Core.codexQuestion
            if (!live.ok || parse(live.v, a.pane)?.body !== a.expectedQuestion)
              return Js.fail(1, 'Codex question is no longer active')
          }
        }
        this.noteAction(a.pane)
        return okDetail(await Term.press(at(c, a.pane), Term.bare(a.pane), a.key), 'pressed ' + a.key)
      // A folder on another Mac ("work:/Users/you/VCS/app") starts there.
      case 'resume': {
        const m = Ix.machineOf(a.cwd)
        await this.ensureMachineAwake(m)
        return this.resumeOn(await this.useCore(m), id, m, a.cwd, a.kind, a.session, a.mode, a.text, a.profile ?? '')
      }
      case 'spawn': {
        const m = Ix.machineOf(a.cwd)
        await this.ensureMachineAwake(m)
        // A new project folder may not exist yet; on another Mac the folder
        // comes from its own index: it is there.
        if (isEmpty(m)) await Host.run('/bin/mkdir', ['-p', a.cwd], '', 4096, 5000)
        return this.spawnOn(await this.useCore(m), id, m, a.cwd, a.kind, a.text, a.profile ?? '')
      }
    }
  }

  async exec(d: Dispatch) {
    let r: Res<string>
    try {
      r = await this.perform(d.id, d.label, d.action)
    } catch (err) {
      r = Js.fail(1, String((err as Error)?.message ?? err))
    }
    this.post(r.ok ? {m: 'receipted', id: d.id, label: d.label, ok: true, detail: r.v} : {m: 'receipted', id: d.id, label: d.label, ok: false, detail: r.msg})
  }

  // Ticker, poller, indexer
  // -----------------------

  async ticker(start: number) {
    for (;;) {
      await Host.sleep(150)
      this.post({m: 'tick', now: (Host.nowMs() - start) >>> 0})
    }
  }

  // Claude's own word on its sessions: ~/.claude/sessions/<pid>.json says
  // "busy" while a turn runs and "shell" while a shell it started in the
  // background still runs after the turn — which is reported as done (Claude
  // wakes and carries on when the shell finishes). Only files of live
  // processes count. pi reports the same way through Reflex's pi extension
  // (integrations/pi): ~/.pi/agent/reflex/sessions/<pid>.json while
  // pi-fabric's background shells run.
  async readBusy(): Promise<string[]> {
    const out = await Host.run('/bin/sh', ['-c', BUSY], '', 1048576, 3000)
    return lines(textOr(stdoutOf(out), ''))
      .map(busyOf)
      .filter((s) => !isEmpty(s))
  }

  async screens(cur: Agent[], prev: Agent[], skipMachines: ReadonlySet<string> = new Set()): Promise<Agent[]> {
    // Probe startup panes and working permission-capable panes concurrently so a remote read doesn't
    // add a round trip per session to every reconciliation poll.
    return Promise.all(cur.map(async (a) => {
      const m = Herdr.machine(a.pane)
      if (m && skipMachines.has(m)) return a
      const p = Core.findAgent(prev, a.pane)
      const working = Core.isWorking(a.status) && SUPPORTED_GATE_HARNESSES.has(a.kind)
      if (Core.probesStartup(a) || working) {
        const r = await Term.readPane(at(this.cfg, a.pane), Term.bare(a.pane), 'visible', 0)
        const screen = textOr(r, p?.status === a.status ? p.screen : '')
        // Antigravity can report working while the workspace trust menu still
        // owns input. Only a live, focused menu can override that status.
        if (working && a.kind === 'agy' && r.ok && Core.arrowFolderAccess(screen, a.pane, a.kind))
          return {...a, status: 'blocked' as const, blockKind: 'question', screen}
        const draftPermission = a.kind === 'claude' && Core.claudeChoiceFocus(screen) === 'draft' &&
          screen.includes('Do you want to proceed?')
        if (r.ok && (focusedPermission(a.kind, screen) || draftPermission) &&
            analyzeScreenPrompt(screen, Core.options(screen, a.pane)).isPermissionPrompt)
          return {...a, status: 'blocked' as const, blockKind: 'permission', screen}
        return {...a, screen}
      }
      if (!wantsScreen(p, a)) return a
      const detect = a.status === 'blocked' || (p !== undefined && Core.isBlocked(p.status) && a.status === 'working')
      const r = await Term.readPane(at(this.cfg, a.pane), Term.bare(a.pane), detect ? 'detection' : 'recent_unwrapped', 40)
      return {...a, screen: textOr(r, p?.screen ?? '')}
    }))
  }

  private stabilizeAgents(cur: Agent[], prev: Agent[]): Agent[] {
    const now = Date.now()
    const livePanes = new Set<string>()
    const out: Agent[] = []
    for (const a of cur) {
      livePanes.add(a.pane)
      const p = Core.findAgent(prev, a.pane)
      const actAt = this.recentActionAt.get(a.pane) ?? 0
      const recentlyActed = actAt > 0 && now - actAt < RECENT_ACTION_GRACE_MS
      const holdStart = this.blipHoldSince.get(a.pane)
      const expired = holdStart !== undefined && now - holdStart >= MAX_WORKING_BLIP_HOLD_MS
      const {agent, heldWorkingBlip} = stabilizeBlockedAgent(p, a, recentlyActed, expired)
      if (heldWorkingBlip) {
        if (holdStart === undefined) this.blipHoldSince.set(a.pane, now)
      } else {
        this.blipHoldSince.delete(a.pane)
      }
      out.push(agent)
    }
    for (const pane of this.blipHoldSince.keys()) {
      if (!livePanes.has(pane)) this.blipHoldSince.delete(pane)
    }
    for (const [pane, atMs] of this.recentActionAt) {
      if (!livePanes.has(pane) || now - atMs >= RECENT_ACTION_GRACE_MS * 4) this.recentActionAt.delete(pane)
    }
    return out
  }

  // herdr-core's agents (this Mac's and its machines'), this Mac's herdr's,
  // then herdr's other Macs'. `ok`: whether your agents can be reached; the
  // app keeps the core running by itself. `cm` and `hm` count the polls each
  // backend hasn't answered.
  async poller() {
    let prev: Agent[] = []
    let cm = 0
    let hm = 0
    let hasLegacyHerdr = false
    while (!this.closed) {
      try {
        const c = await Hc.listAgents(this.cfg.core, this.cfg.home)
        const h = await Herdr.listAgents(this.cfg.sock)
        const ms = await this.readMachines()
        hasLegacyHerdr = ms.length > 0 || (h.ok && h.v.length > 0)
        if (ms.length > 0 || c.ok) {
          const seen = new Set(this.knownMachineNames)
          for (const m of ms) seen.add(m)
          if (c.ok) {
            const nextStates: Record<string, string> = {}
            for (const m of c.v.machines) {
              seen.add(m.name)
              if (m.state) nextStates[m.name] = m.state
            }
            for (const m of c.v.down) {
              seen.add(m)
              if (!nextStates[m]) nextStates[m] = 'disconnected'
            }
            for (const a of c.v.agents) {
              const am = Herdr.machine(a.pane)
              if (am) seen.add(am)
            }
            this.coreMachines = c.v.machines
            this.machineStates = nextStates
          }
          this.knownMachineNames = [...seen]
        }
        const remote: Agent[] = []
        for (const m of ms) {
          const r = await Herdr.listAgents(Herdr.machineSock(machinesDir(this.cfg), m))
          // A machine that didn't answer (its tunnel is reconnecting, it
          // sleeps) keeps the agents it had, so coming back isn't a burst of
          // new agents.
          remote.push(...(r.ok ? Herdr.tags(m, r.v) : Herdr.on(m, prev).filter((a) => !Term.core(a.pane))))
        }
        const busy = await this.readBusy()
        const nowMs = Date.now()
        for (const [pane, atMs] of this.recentClosedPanes) {
          if (nowMs - atMs > 30_000) this.recentClosedPanes.delete(pane)
        }
        const activePaused = new Set<string>()
        if (c.ok) {
          const downNow = new Set(c.v.down)
          const liveMachinesNow = new Set(c.v.agents.map((a) => Herdr.machine(a.pane)).filter((m) => !isEmpty(m)))
          for (const [m, st] of this.pausedMachines) {
            if (downNow.has(m)) st.sawDown = true
            if (nowMs > st.until || (st.sawDown && liveMachinesNow.has(m) && !downNow.has(m))) {
              this.pausedMachines.delete(m)
            } else {
              activePaused.add(m)
            }
          }
        }
        const merged = c.ok
          ? mergeCoreAgents(marks(c.v.agents, busy), c.v.down, activePaused, kept(true, prev), this.transientMissing, this.recentClosedPanes, nowMs)
          : {agents: keptIf(cm, true, prev), effectiveDown: new Set(this.lastDownMachines)}
        const cs = merged.agents
        this.lastDownMachines = merged.effectiveDown
        const hs = h.ok ? marks(h.v, busy) : keptIf(hm, false, prev)
        const rawXs = await this.screens([...cs, ...hs, ...remote], prev, merged.effectiveDown)
        const xs = this.stabilizeAgents(rawXs, prev)
        // Your agents can be reached: through the core or herdr (sessions
        // start in herdr while the core isn't there), or through herdr when you
        // chose it. The core counts as unreachable only once it has missed a
        // few polls in a row: one slow answer isn't your agents gone.
        const ok = this.cfg.backend !== 'herdr' ? c.ok || cm < UNREACHABLE_AFTER || h.ok : h.ok
        this.rawAgents = xs
        this.lastPollOk = ok
        this.gate.onPolled(xs)
        const visible = this.gate.maskForUi(xs)
        if (c.ok) {
          const children = c.v.children.filter(h => this.gate.ownsPane(h.pane))
          this.feed.observeChildren(children)
          this.childEvents.poll(children, visible)
        }
        this.feed.onPolled(xs)
        this.post({m: 'polled', ok, agents: visible})
        prev = xs
        cm = c.ok ? 0 : Math.min(cm + 1, 1000000)
        hm = h.ok ? 0 : Math.min(hm + 1, 1000000)
      } catch (err) {
        process.stderr.write('reflexd: poll failed: ' + String(err) + '\n')
      }
      const hasBlocked = prev.some((a) => Core.isBlocked(a.status))
      await this.sleepOrWake(pollIntervalMs(this.coreEventsLive, hasBlocked, hasLegacyHerdr))
    }
  }

  // The index is this Mac's scan (kept in folders.tsv) and, for each machine
  // with a tunnel or added to herdr-core, the folders the app scanned there
  // (machines/<m>.folders, paths written "<m>:<path>"). A machine's folders
  // changing re-reads them without scanning this Mac again.
  async merge(here: string) {
    const hs = await this.readMachines()
    const csRes = await Hc.listMachineStatuses(this.cfg.core)
    const cs = csRes.ok ? csRes.v.map((m) => m.name) : []
    if (csRes.ok) {
      this.coreMachines = csRes.v
      const nextStates: Record<string, string> = {}
      for (const m of csRes.v) {
        if (m.state) nextStates[m.name] = m.state
      }
      this.machineStates = nextStates
      this.feed.schedulePeerSync()
    }
    let there = ''
    const ms = [...new Set([...hs, ...cs])]
    this.knownMachineNames = ms
    const parts: string[] = []
    for (const m of ms) parts.push(textOr(await Host.readText(machinesDir(this.cfg) + '/' + m + '.folders', 8388608), ''))
    there = parts.map((p) => p + '\n').join('')
    this.post({m: 'indexed', folders: Ix.parse(here + '\n' + there)})
  }

  async reindex() {
    const r = await Host.run(this.cfg.scan, [], '', 33554432, 180000)
    const here = textOr(stdoutOf(r), '')
    await Host.put(this.cfg.data + '/folders.tsv', 'w', here)
    await this.merge(here)
  }

  // Only the other Macs' folders changed: this Mac's from its last scan.
  async remerge() {
    await this.merge(textOr(await Host.readText(this.cfg.data + '/folders.tsv', 33554432), ''))
  }

  async indexer() {
    for (;;) {
      try {
        await this.reindex()
      } catch (err) {
        process.stderr.write('reflexd: index failed: ' + String(err) + '\n')
      }
      await Host.sleep(900000)
    }
  }

  // Routing a request
  // -----------------

  async readSeen(xs: Agent[]): Promise<R.Seen[]> {
    // Callers cap the batch at twelve. Preserve ranking even when panes time out.
    return Promise.all(xs.map(async (agent) => ({
      agent,
      recent: textOr(await Term.readPane(at(this.cfg, agent.pane), Term.bare(agent.pane), 'recent_unwrapped', 40), ''),
    })))
  }

  // Earlier sessions the app found (sessions.tsv), the most relevant few.
  async readPasts(): Promise<P.Past[]> {
    return P.parse(textOr(await Host.readText(this.cfg.data + '/sessions.tsv', 8388608), ''))
  }

  jev = (line: string, max: number, timeoutMs: number): Promise<string> => this.jevSession.call(line, max, timeoutMs)

  act(dry: boolean, text: string, d: R.Decision): string {
    if (dry) return routeJson(R.decisionJson(d), '')
    switch (d.d) {
      case 'go':
        if (d.action.type === 'prompt') this.gate.noteUserTurn(d.action.pane, d.action.text)
        return routeJson(R.decisionJson(d), ',"dispatch":' + this.askText({m: 'enqueue', action: d.action, label: d.label, item: 0}))
      case 'choose':
        return routeJson(R.decisionJson(d), ',"posted":' + this.askText({m: 'post', kind: 'route', pane: '', agent: 'reflex', title: d.title, body: text, opts: d.opts}))
      case 'broke':
        this.askText({m: 'post', kind: 'note', pane: '', agent: 'reflex', title: 'could not route', body: d.message, opts: []})
        return routeJson(R.decisionJson(d), '')
    }
  }

  context(): {agents: Agent[]; folders: Folder[]} | undefined {
    const r = this.actor.ask({m: 'context'})
    return r.r === 'context' ? r : undefined
  }

  async refreshConfigMachines(): Promise<void> {
    const [coreRes, hs] = await Promise.all([Hc.listMachineStatuses(this.cfg.core), this.readMachines()])
    const ctx = this.context()
    const seen = new Set<string>(coreRes.ok ? [] : this.knownMachineNames)
    for (const m of hs) seen.add(m)
    if (coreRes.ok) {
      this.coreMachines = coreRes.v
      const nextStates: Record<string, string> = {}
      for (const m of coreRes.v) {
        seen.add(m.name)
        if (m.state) nextStates[m.name] = m.state
      }
      this.machineStates = nextStates
    }
    if (ctx) {
      for (const a of ctx.agents) {
        const am = Herdr.machine(a.pane)
        if (am) seen.add(am)
      }
      for (const f of ctx.folders) {
        const fm = Ix.machineOf(f.path)
        if (fm) seen.add(fm)
      }
    }
    this.knownMachineNames = [...seen]
  }

  getClientConfig(): ClientConfig {
    const saved = readDaemonSettings(this.cfg.data)
    const localProfiles = readLocalProfiles(this.cfg.home)
    const defaults = readProfileDefaults(this.cfg.home)
    const baseChoices = saved.choices?.length ? saved.choices : computeProfileChoices(localProfiles)
    const rawHarness = saved.harness || this.cfg.harness || 'claude'
    const harness =
      localProfiles.length > 0 || (saved.choices && saved.choices.length > 0)
        ? resolveHarnessSpec(rawHarness, baseChoices, defaults)
        : rawHarness
    const choices = baseChoices.includes(harness) ? [...baseChoices] : [harness, ...baseChoices]
    const defaultMachine = saved.defaultMachine !== undefined ? saved.defaultMachine : (this.cfg.defaultMachine || '')
    const machines = new Set<string>(this.knownMachineNames)
    const ctx = this.context()
    if (ctx) {
      for (const a of ctx.agents) {
        const am = Herdr.machine(a.pane)
        if (am) machines.add(am)
      }
      for (const f of ctx.folders) {
        const fm = Ix.machineOf(f.path)
        if (fm) machines.add(fm)
      }
    }
    const machineStates: Record<string, string> = {...this.machineStates}
    for (const m of this.lastDownMachines) {
      if (!machineStates[m]) machineStates[m] = 'disconnected'
    }
    return {
      harness,
      defaultMachine,
      choices,
      defaults,
      decisionImages: saved.decisionImages !== false && R.supportsImages(decisionOpts(this.cfg).provider),
      machines: [...machines],
      machineStates,
    }
  }

  // What a request may go to. No machine named: every live session, and this
  // Mac's folders and earlier sessions (new work starts here). "@work" in the
  // bar: only work's sessions, folders and earlier sessions.
  async route(
    dry: boolean,
    text: string,
    harness: string,
    memory: string,
    machine: string,
    defaults?: Readonly<Record<string, string>>,
    explicitProfile = false,
  ): Promise<string> {
    const ctx = this.context()
    if (!ctx) return '{"ok":false,"error":"no context"}'
    const c = this.cfg
    const seen = await this.readSeen(scopeAgents(machine, ctx.agents).slice(0, 12))
    const cands = Ix.rank(text, scopeFolders(machine, ctx.folders), 8)
    const pasts = P.rank(text, scopePasts(machine, await this.readPasts()), 5)
    const line = R.request(text, c.home, seen, cands, pasts, memory, decisionOpts(c))
    let d = R.decideOutput(await this.jev(line, 4194304, 65000), text, c.home, harness, c.threshold, seen, cands, pasts, defaults, explicitProfile)
    // Jev's transport failed (network, interruption): worth one retry.
    if (R.transient(d)) {
      await Host.sleep(300)
      d = R.decideOutput(await this.jev(line, 4194304, 65000), text, c.home, harness, c.threshold, seen, cands, pasts, defaults, explicitProfile)
    }
    return this.act(dry, text, d)
  }

  // Jev's ranking of every candidate, live, for the Ask bar's list. Dry.
  // A harness with a profile: only that profile's agents and sessions; a
  // bare harness: any of the harness's.
  async candidates(text: string, harness: string, memory: string, machine: string, profile: string, attachments?: J): Promise<string> {
    const ctx = this.context()
    if (!ctx) return '{"ok":false,"error":"no context"}'
    const c = this.cfg
    const clientCfg = this.getClientConfig()
    const reqSpec = R.splitSpec(harness)
    const hKind = reqSpec.kind
    const hProf = orElse(profile, reqSpec.profile)
    const remoteScope = !isEmpty(machine) && machine !== '.'
    const explicitProfile = !isEmpty(hProf)
    const mine = (a: Agent) => isEmpty(hKind) || (hKind === a.kind && (isEmpty(hProf) || hProf === a.profile))
    const seen = await this.readSeen(scopeAgents(machine, ctx.agents).filter(mine).slice(0, 12))
    const cands = Ix.rank(text, scopeFolders(machine, ctx.folders), 8)
    const pasts = P.rank(text, P.harness(hKind, scopePasts(machine, await this.readPasts()), hProf), 5)
    const opts = decisionOpts(c)
    const images = clientCfg.decisionImages ? R.previews(attachments, opts.provider) : []
    const rank = (pics: string[]) => this.jev(R.request(text, c.home, seen, cands, pasts, memory, opts, pics), 4194304, 65000)
    const t0 = Host.nowMs()
    let out = await rank(images)
    // Older Fabric versions and some provider configurations reject images.
    if (images.length && text && !R.response(out).ok && /image|multimodal|unsupported request field|unknown request field/i.test(out)) {
      out = await rank([])
    }
    const t1 = Host.nowMs()
    const dflt = isEmpty(hKind) ? (remoteScope ? R.splitSpec(clientCfg.harness).kind : clientCfg.harness) : spec(hKind, hProf)
    return R.candidatesOutput(out, text, c.home, dflt, c.threshold, seen, cands, pasts, (t1 - t0) >>> 0, clientCfg.defaults, explicitProfile)
  }

  // The JSON request for the candidates routing would show Jev (for a UI or a
  // debugging session), without calling Jev.
  async explain(text: string, memory: string, machine: string): Promise<string> {
    const ctx = this.context()
    if (!ctx) return '{"ok":false}'
    const seen = await this.readSeen(scopeAgents(machine, ctx.agents).slice(0, 12))
    const all = await this.readPasts()
    return (
      '{"ok":true,"jev":' +
      trim(
        R.request(
          text,
          this.cfg.home,
          seen,
          Ix.rank(text, scopeFolders(machine, ctx.folders), 8),
          P.rank(text, scopePasts(machine, all), 5),
          memory,
          decisionOpts(this.cfg),
        ),
      ) +
      '}'
    )
  }

  // One tiny typed Jev call, to prove the credentials and measure latency.
  async jevPing(): Promise<string> {
    const t0 = Host.nowMs()
    const out = await this.jev(pingRequest(decisionOpts(this.cfg)), 1048576, 45000)
    const ms = (Host.nowMs() - t0) >>> 0
    const r = R.response(out)
    const ready = r.ok ? Js.get(r.v, 'ready') : undefined
    if (ready && Js.textAt(ready, 'type') === 'refusal') {
      return Js.obj([Js.kv('ok', 'false'), Js.kv('ms', Js.num(ms)), Js.kv('error', Js.str('provider refused setup check'))])
    }
    return r.ok
      ? Js.obj([Js.kv('ok', 'true'), Js.kv('ms', Js.num(ms))])
      : Js.obj([Js.kv('ok', 'false'), Js.kv('ms', Js.num(ms)), Js.kv('error', Js.str(r.msg))])
  }

  folders(q: string, machine: string): string {
    const ctx = this.context()
    if (!ctx) return '{"ok":false}'
    return '{"ok":true,"folders":' + Js.arr(Ix.rank(q, folderScope(machine, ctx.folders), 12).map((f) => folderJson(this.cfg.home, f))) + '}'
  }

  // HTTP
  // ----

  // Single-use 60-second browser bootstrap grants (?g=<32hex>), stored under
  // <data>/grants/ (mode 0700/0600) so long-lived tokens never appear in URLs,
  // browser history, or error screenshots.
  async issueGrant(ttlMs = 60_000): Promise<string> {
    const dir = join(this.cfg.data, 'grants')
    await mkdir(dir, {recursive: true, mode: 0o700})
    const code = randomBytes(16).toString('hex')
    await writeFile(join(dir, code), `${Date.now() + ttlMs}\n`, {mode: 0o600})
    // Best-effort cleanup of stale grant files in the background.
    void this.pruneExpiredGrants(dir)
    return code
  }

  private async pruneExpiredGrants(dir: string): Promise<void> {
    try {
      const files = await readdir(dir)
      const now = Date.now()
      for (const f of files) {
        if (!/^[0-9a-f]{32}$/.test(f)) continue
        const p = join(dir, f)
        try {
          const exp = Number((await readFile(p, 'utf8')).trim())
          if (!Number.isFinite(exp) || exp < now - 30_000) await unlink(p)
        } catch {}
      }
    } catch {}
  }

  async consumeGrant(code: string): Promise<boolean> {
    if (!/^[0-9a-f]{32}$/.test(code)) return false
    const p = join(this.cfg.data, 'grants', code)
    let raw = ''
    try {
      raw = await readFile(p, 'utf8')
    } catch {
      return false
    }
    try {
      await unlink(p)
    } catch {
      // Another concurrent request already consumed this single-use grant.
      return false
    }
    const exp = Number(raw.trim())
    return Number.isFinite(exp) && exp >= Date.now()
  }

  // Pairing a phone: the app writes a one-time code to pair.txt (and wipes it
  // after ten minutes); the phone trades it for its token here, once — the
  // file is wiped as the token goes out. The QR never carries the token.
  async pair(given: string): Promise<string> {
    const file = this.cfg.data + '/pair.txt'
    const code = trim(textOr(await Host.readText(file, 4096), ''))
    if (!(code === given && !isEmpty(code))) return Http.json(403, '{"ok":false,"error":"used or expired"}')
    await Host.put(file, 'w', '')
    return Http.json(200, Js.obj([Js.kv('ok', 'true'), Js.kv('token', Js.str(this.cfg.token))]))
  }

  async serveStatic(name: string): Promise<string | Buffer> {
    if (!(safeName(name) && !name.startsWith('.'))) return Http.response(404, 'text/plain', 'not found')
    const r = await Host.readText(this.cfg.web + '/' + name, 8388608)
    if (!r.ok) return Http.response(404, 'text/plain', 'not found')
    // The phone's terminal (xterm.js) is vendored with its version in each
    // file's name, so the phone keeps it; the page itself is always fresh.
    return Http.responseWith(200, Http.contentType(name), name.startsWith('xterm-') ? 'public, max-age=31536000, immutable' : 'no-store', r.v)
  }

  private async syncFeedWithPeer(peerName: string, payloadJson: string): Promise<string> {
    if (!peerName || this.closed) return ''
    const gzB64 = gzipSync(Buffer.from(payloadJson, 'utf8')).toString('base64')
    const py = [
      'import base64,gzip,os,socket,sys',
      'p=os.path.join(os.path.expanduser("~"),"Library","Application Support","Reflex","feed.sock")',
      'if not os.path.exists(p): sys.exit(2)',
      'd=gzip.decompress(base64.b64decode(sys.argv[1]))',
      's=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);s.settimeout(8);s.connect(p)',
      's.sendall(d+b"\\n");s.shutdown(socket.SHUT_WR)',
      'chunks=[]',
      'while True:',
      '  b=s.recv(65536)',
      '  if not b: break',
      '  chunks.append(b)',
      's.close()',
      'sys.stdout.buffer.write(gzip.compress(b"".join(chunks)))',
    ].join('\n')
    const pyB64 = Buffer.from(py, 'utf8').toString('base64')
    const line = `python3 -c 'import base64;exec(base64.b64decode("${pyB64}"))' '${gzB64}'`
    const params = Js.obj([Js.kv('on', Js.str(peerName)), Js.kv('line', Js.str(line)), Js.kv('timeout', '10')])
    const res = await Hc.call(this.cfg.core, 'machine.exec', params, 12_000)
    if (!res.ok || Js.asU32(Js.get(res.v, 'code'), 1) !== 0) return ''
    const outB64 = Js.textAt(res.v, 'stdout')
    if (!outB64) return ''
    try {
      return gunzipSync(Buffer.from(outB64, 'base64')).toString('utf8').trim()
    } catch {
      return ''
    }
  }

  private readonly streams = new MediaStreams()
  private readonly mediaDownloads = new Map<string, Promise<string | null>>()

  private async resolveMediaFile(filePath: string, machine: string): Promise<string | null> {
    if (!machine) return existsSync(filePath) ? filePath : null
    const cacheDir = join(tmpdir(), 'reflex-media-cache')
    mkdirSync(cacheDir, {recursive: true, mode: 0o700})
    const extMatch = /\.([a-zA-Z0-9]{1,8})$/.exec(filePath)
    const ext = extMatch ? extMatch[1]!.toLowerCase() : 'bin'
    const key = createHash('sha256').update(`${machine}:${filePath}`).digest('hex').slice(0, 24)
    const cached = join(cacheDir, `${key}.${ext}`)
    const cacheTtlMs = /^(?:md|markdown|mdx|txt|csv|tsv|json|yaml|yml|log)$/.test(ext) ? 10_000 : 5 * 60_000
    try {
      if (existsSync(cached) && Date.now() - statSync(cached).mtimeMs < cacheTtlMs) return cached
    } catch {}
    const pending = this.mediaDownloads.get(cached)
    if (pending) return pending
    const download = remoteMedia(this.cfg.core, machine, filePath).then((buf) => {
      if (!buf) return null
      const temp = cached + '.' + randomBytes(8).toString('hex')
      writeFileSync(temp, buf, {mode: 0o600, flag: 'wx'})
      renameSync(temp, cached)
      return cached
    }).finally(() => this.mediaDownloads.delete(cached))
    this.mediaDownloads.set(cached, download)
    return download
  }

  private async runImageCopy(machine: string, line: string, input: Buffer): Promise<string | null> {
    const params = Js.obj([
      Js.kv('on', Js.str(machine)),
      Js.kv('line', Js.str(line)),
      Js.kv('input', Js.str(input.toString('base64'))),
      Js.kv('timeout', '30'),
    ])
    const res = await Hc.call(this.cfg.core, 'machine.exec', params, 35_000)
    if (!res.ok || Js.asU32(Js.get(res.v, 'code'), 1) !== 0) return null
    return Buffer.from(Js.textAt(res.v, 'stdout'), 'base64').toString('utf8')
  }

  async serveMedia(req: Request, rawPath: string, machine: string): Promise<Response> {
    const allowed = this.feed.isMediaPathAllowed(rawPath, machine)
    if (!allowed.ok) return Response.json({ok: false, error: allowed.reason}, {status: 403})
    if (machine && /^(audio|video)\//.test(allowed.mime)) {
      return this.streams.serve(req, this.cfg.core, machine, allowed.resolved, allowed.mime)
    }
    const localPath = await this.resolveMediaFile(allowed.resolved, machine)
    if (!localPath) return machine ? new Response('remote media unavailable', {status: 502}) : new Response('not found', {status: 404})
    const file = Bun.file(localPath)
    if (!(await file.exists())) return new Response('not found', {status: 404})
    return mediaResponse(req, allowed.mime, file.size, (start, end) => file.slice(start, end))
  }

  // The phone reads a terminal it sized as it shows (`visible`, scrolled where
  // herdr is); otherwise its recent rows. A herdr-core terminal's screen with
  // its colors comes from the app's viewer; everything else from the pane's
  // own backend.
  async paneRead(id: string, format: string, source: string, lines: number): Promise<Res<string>> {
    const m = Herdr.machine(id)
    if (m && this.lastDownMachines.has(m)) return Js.fail(1, m + ' is paused or offline')
    const ansi = format === 'ansi'
    if (Term.core(id) && ansi) return Link.screen(this.cfg.link, id)
    if (ansi) return Term.readPaneAnsi(at(this.cfg, id), Term.bare(id), source === 'visible' ? 'visible' : 'recent', lines)
    return Term.readPane(at(this.cfg, id), Term.bare(id), source === 'visible' ? 'visible' : 'recent_unwrapped', lines)
  }

  // The phone's size and scrolling: herdr's `terminal session control`, or
  // the app's viewer of a herdr-core terminal (see link.ts).
  async termControl(body: J): Promise<string> {
    const pane = Js.textAt(body, 'pane')
    const cols = Js.asU32(Js.get(body, 'cols'), 0)
    const rows = Js.asU32(Js.get(body, 'rows'), 0)
    const take = isTrue(Js.textAt(body, 'take'))
    const scroll = Js.textAt(body, 'scroll')
    const n = Js.asU32(Js.get(body, 'n'), 0)
    if (Term.core(pane)) return Link.control(this.cfg.link, pane, cols, rows, take, scroll, n)
    // One short-lived `herdr terminal session control` at the phone's columns
    // and rows, carrying a scroll per notch. A terminal another client holds
    // (the Mac's window) is left as it is unless `take`, and the reply says it
    // is held.
    const args = [
      '-u',
      'HERDR_SESSION',
      'HERDR_SOCKET_PATH=' + at(this.cfg, pane),
      'herdr',
      'terminal',
      'session',
      'control',
      Term.bare(pane),
      '--cols',
      showU32(Math.max(20, Math.min(cols, 400))),
      '--rows',
      showU32(Math.max(5, Math.min(rows, 200))),
      ...(take ? ['--takeover'] : []),
    ]
    const input = scroll === 'up' || scroll === 'down' ? ('{"type":"terminal.scroll","lines":3,"direction":"' + scroll + '"}\n').repeat(Math.min(n, 40)) : ''
    const r = await Host.run('/usr/bin/env', args, input, 1048576, 8000)
    if (!r.ok) return Js.obj([Js.kv('ok', 'false'), Js.kv('error', Js.str(r.msg))])
    return Js.obj([
      Js.kv('ok', Js.bool(r.v.status === 0)),
      Js.kv('held', Js.bool(r.v.out.includes('already has an attached client'))),
      Js.kv('error', Js.str(trim(r.v.err))),
    ])
  }

  // Literal text into a pane, no Enter: herdr's pane.send_text, or typed into
  // the app's viewer of a herdr-core terminal.
  sendText = (pane: string, text: string): Promise<Res<J>> =>
    Term.core(pane) ? Link.typed(this.cfg.link, pane, text) : Herdr.sendText(at(this.cfg, pane), Term.bare(pane), text)

  async endpoint(ep: string, req: Http.Req, body: J): Promise<string | Buffer> {
    const c = this.cfg
    const t = (k: string) => Js.textAt(body, k)
    const ok = (json: string) => Http.json(200, json)
    const paneJson = (r: Res<string>) =>
      r.ok ? Js.obj([Js.kv('ok', 'true'), Js.kv('text', Js.str(r.v))]) : Js.obj([Js.kv('ok', 'false'), Js.kv('error', Js.str(r.msg))])
    switch (ep) {
      case '/api/alerts': {
        if (req.method === 'GET') return ok(JSON.stringify({publicKey: this.alerts.publicKey()}))
        const success = req.method === 'POST' && this.alerts.update(t('endpoint'), t('auth'), t('p256dh'), t('action') === 'remove')
        if (success) this.scheduleStatePush()
        return ok(JSON.stringify({ok: success}))
      }
      case '/api/state':
        return ok(this.statePayload())
      case '/api/config':
        await this.refreshConfigMachines()
        return ok(JSON.stringify({ok: true, ...this.getClientConfig()}))
      case '/api/route': {
        const clientCfg = this.getClientConfig()
        const reqSpec = R.splitSpec(t('harness'))
        const reqProf = orElse(t('profile'), reqSpec.profile)
        const h = isEmpty(reqSpec.kind) ? clientCfg.harness : spec(reqSpec.kind, reqProf)
        return ok(await this.route(isTrue(t('dry')), t('text'), h, t('memory'), t('machine'), clientCfg.defaults, !isEmpty(reqProf)))
      }
      case '/api/candidates':
        return ok(await this.candidates(t('text'), t('harness'), t('memory'), t('machine'), t('profile'), Js.get(body, 'images')))
      case '/api/explain':
        return ok(await this.explain(t('text'), t('memory'), t('machine')))
      case '/api/send':
        this.noteAction(t('pane'))
        this.gate.noteUserTurn(t('pane'), t('text'))
        this.feed.onUserSentToPane(t('pane'), t('text'))
        return ok(this.askText({m: 'enqueue', action: {type: 'prompt', pane: t('pane'), text: t('text')}, label: '→ ' + orElse(t('label'), t('pane')), item: 0}))
      // `profile`: the harness profile to start it in ("" or none: your own,
      // or the target machine's default for that harness).
      case '/api/spawn': {
        // No kind: the default, a spec ("agy[tom]") taken apart. On a remote
        // machine, omit this Mac's default profile unless explicitly requested
        // so the target machine resolves its own `~/.reflex/profiles/defaults`.
        const cwd = t('cwd')
        const remote = !isEmpty(Ix.machineOf(cwd))
        const clientCfg = this.getClientConfig()
        const dflt = R.splitSpec(clientCfg.harness)
        const reqSpec = R.splitSpec(t('kind'))
        const kind = orElse(reqSpec.kind, dflt.kind)
        const explicitProfile = orElse(t('profile'), reqSpec.profile)
        const profile = isEmpty(reqSpec.kind) ? (explicitProfile || (remote ? '' : dflt.profile)) : explicitProfile
        const action: Action = profile ? {type: 'spawn', cwd, kind, text: t('text'), profile} : {type: 'spawn', cwd, kind, text: t('text')}
        return ok(this.askText({m: 'enqueue', action, label: 'new ' + spec(kind, profile) + ' in ' + R.leaf(cwd), item: 0}))
      }
      case '/api/cancel':
        return ok(this.askText({m: 'cancel', id: Js.asU32(Js.get(body, 'id'), 0)}))
      case '/api/answer': {
        let item = Js.asU32(Js.get(body, 'item'), 0)
        const paneHint = t('pane')
        const key = t('key')
        print('answer item ' + showU32(item) + ' key ' + key + ' from ' + Http.header(req, 'user-agent'))
        // Detect manual rejection ("No"/"Reject"/"Cancel"/"Deny") to veto gate on that pane,
        // and fall back to the pane's current live ask item if item.id rotated mid-click.
        const st = Js.read(this.askText({m: 'query'}))
        if (st.ok) {
          const inbox = Js.asList(Js.get(st.v, 'inbox'))
          let found = inbox.find((it) => Js.asU32(Js.get(it, 'id'), 0) === item)
          // A stale Claude card must never answer the next identical menu.
          if (!found && paneHint && this.rawAgents.find(a => a.pane === paneHint)?.kind !== 'claude') {
            found = inbox.find(
              (it) =>
                Js.textAt(it, 'kind') === 'ask' &&
                Js.textAt(it, 'pane') === paneHint &&
                Js.asList(Js.get(it, 'options')).some((o) => Js.textAt(o, 'key') === key),
            )
            if (found) item = Js.asU32(Js.get(found, 'id'), item)
          }
          if (found) {
            const pane = Js.textAt(found, 'pane')
            const chosen = Js.asList(Js.get(found, 'options')).find((o) => Js.textAt(o, 'key') === key)
            const lbl = chosen ? Js.textAt(chosen, 'label').trim() : ''
            if (pane) {
              this.noteAction(pane)
              if (/^(?:no\b|reject\b|deny\b|cancel\b|decline\b)/i.test(lbl)) this.gate.noteUserVeto(pane)
              else if (!/^(?:manage\b|answer\b|open\b|review\b|inspect\b|view\b)/i.test(lbl)) this.gate.noteUserTurn(pane)
            }
          }
        }
        return ok(this.askText({m: 'answer', item, key}))
      }
      case '/api/dismiss':
        return ok(this.askText({m: 'dismiss', item: Js.asU32(Js.get(body, 'item'), 0)}))
      case '/api/pane': {
        const q = (k: string) => Http.query(req, k)
        return ok(paneJson(await this.paneRead(q('id'), q('format'), q('source'), readU32(q('lines')) ?? 120)))
      }
      case '/api/folders':
        return ok(this.folders(Http.query(req, 'q'), Http.query(req, 'machine')))
      case '/api/reindex':
        void (isTrue(t('machines')) ? this.remerge() : this.reindex()).catch(() => {})
        return ok('{"ok":true}')
      case '/api/health':
        return ok(JSON.stringify({ok: true, service: 'reflexd', desktopRelay: !!this.relayKey}))
      case '/api/pair':
        return this.pair(t('code'))
      case '/api/jev/ping':
      case '/api/decision/ping':
        return ok(await this.jevPing())
      case '/api/feed': {
        const q = (k: string) => Http.query(req, k)
        const scope = q('scope') || 'user'
        const limitRaw = readU32(q('limit'))
        const project = q('project') || ''
        const includeClosed = isTrue(q('includeClosed'))
        const pane = q('pane') || ''
        if (scope === 'agent' && pane) {
          return ok(JSON.stringify({ok: true, ...this.feed.popAgentFeed(pane, {peek: isTrue(q('peek')), urgentOnly: isTrue(q('urgent')), limit: limitRaw ?? 12})}))
        }
        if (scope === 'all') {
          return ok(JSON.stringify({ok: true, ...this.feed.allPostsSnapshot({limit: limitRaw ?? 60, project, includeClosed})}))
        }
        if (scope === 'timeline') return ok(JSON.stringify({ok: true, ...this.feed.timeline(limitRaw ?? 80, project)}))
        return ok(JSON.stringify({ok: true, ...this.feed.userFeedSnapshot({limit: limitRaw ?? 80, project, includeClosed, includeAll: q('includeAll') !== '0', continuous: isTrue(q('continuous'))})}))
      }
      case '/api/feed/post': {
        let parsed: Record<string, unknown> = {}
        try {
          const raw = JSON.parse(req.body || '{}')
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsed = raw as Record<string, unknown>
        } catch {}
        const res = await this.feed.handleSocketRequest({...parsed, op: 'post'})
        return ok(JSON.stringify(res))
      }
      case '/api/feed/open': {
        const res = await this.feed.openPostSession(t('id'))
        return ok(JSON.stringify(res))
      }
      case '/api/feed/reply': {
        let parsed: Record<string, unknown> = {}
        try {
          const raw = JSON.parse(req.body || '{}')
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsed = raw as Record<string, unknown>
        } catch {}
        const postId = String(parsed.id ?? '')
        const rawImages = parsed.images ?? []
        if (!Array.isArray(rawImages) || rawImages.length > 8 ||
            rawImages.some(p => typeof p !== 'string' || !p.trim())) {
          return ok(JSON.stringify({ok: false, error: 'Expected up to eight image paths'}))
        }
        const machine = this.feed.findPost(postId)?.machine
        let images = rawImages.map(p => p.trim())
        if (machine && images.length) {
          // Only local originals can establish the expected digest. A client
          // flag claiming the paths are already remote cannot bypass verification.
          await this.ensureMachineAwake(machine)
          const copied = parsed.imagesOnTarget ? null : await prepareFeedImages(
            images, (line, input) => this.runImageCopy(machine, line, input),
            () => this.feed.findPost(postId)?.machine === machine,
          )
          if (!copied) return ok(JSON.stringify({ok: false, error: 'Could not verify all images on ' + machine + '. Reply not sent. Retry with local images.'}))
          images = copied
        }
        const res = await this.feed.replyToPost(postId, {
          author: typeof parsed.author === 'string' && parsed.author.trim() ? parsed.author.trim() : 'user',
          body: typeof parsed.body === 'string' ? parsed.body : typeof parsed.text === 'string' ? parsed.text : '',
          choiceKey: typeof parsed.choiceKey === 'string' ? parsed.choiceKey : typeof parsed.choice === 'string' ? parsed.choice : undefined,
          images: images.length > 0 ? images : undefined,
          resolve: parsed.resolve === undefined ? true : Boolean(parsed.resolve),
          mediaPath: typeof parsed.mediaPath === 'string' && parsed.mediaPath.trim() ? parsed.mediaPath.trim() : undefined,
          mediaDisplayPath:
            typeof parsed.mediaDisplayPath === 'string' && parsed.mediaDisplayPath.trim() ? parsed.mediaDisplayPath.trim() : undefined,
          mediaTimeMs: typeof parsed.mediaTimeMs === 'number' ? parsed.mediaTimeMs : undefined,
          mediaIndex: typeof parsed.mediaIndex === 'number' && Number.isFinite(parsed.mediaIndex) ? Math.floor(parsed.mediaIndex) : undefined,
          mediaCount: typeof parsed.mediaCount === 'number' && Number.isFinite(parsed.mediaCount) ? Math.floor(parsed.mediaCount) : undefined,
          via: 'ui',
        })
        return ok(JSON.stringify(res))
      }
      case '/api/feed/read': {
        const ids = Js.asList(Js.get(body, 'replyIds')).map(Js.textOf)
        return ok(JSON.stringify({ok: this.feed.markRead(t('id'), ids)}))
      }
      case '/api/feed/resolve': {
        const post = this.feed.resolvePost(t('id'), orElse(t('by'), 'user'), t('note'))
        return ok(JSON.stringify(post ? {ok: true, post} : {ok: false, error: 'post not found'}))
      }
      case '/api/feed/dismiss': {
        const post = this.feed.dismissPost(t('id'), isTrue(t('lessLikeThis')))
        return ok(JSON.stringify(post ? {ok: true, post} : {ok: false, error: 'post not found'}))
      }
      case '/api/feed/snooze': {
        const minutes = readU32(t('minutes')) ?? 60
        const post = this.feed.snoozePost(t('id'), minutes)
        return ok(JSON.stringify(post ? {ok: true, post} : {ok: false, error: 'post not found'}))
      }
      case '/api/feed/prefs': {
        if (req.method === 'POST') {
          const res = await this.feed.handleSocketRequest({op: 'prefs', rules: t('rules')})
          return ok(JSON.stringify(res))
        }
        const res = await this.feed.handleSocketRequest({op: 'prefs'})
        return ok(JSON.stringify(res))
      }
      case '/api/gate':
        return ok(await this.gate.handleHook(body))
      case '/api/gate/eval':
        return ok(await this.gate.handleEval(body))
      case '/api/gate/status':
        return ok(this.gate.statusJson())
      case '/api/gate/log': {
        const q = (k: string) => Http.query(req, k)
        const verdictQ = q('verdict')
        const sinceRaw = Number(q('since'))
        const limitRaw = q('limit')
        return ok(
          this.gate.queryLogJson({
            verdicts: verdictQ ? verdictQ.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
            pane: q('pane') || undefined,
            session: q('session') || undefined,
            cwd: q('cwd') || undefined,
            harness: q('harness') || undefined,
            sinceMs: Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : undefined,
            activeOnly: isTrue(q('active')),
            limit: limitRaw ? readU32(limitRaw) ?? 50 : undefined,
          }),
        )
      }
      case '/api/gate/config':
        this.childEvents.grace = Js.asU32(Js.get(body, 'parentPermissionGraceSec'), this.childEvents.grace / 1000) * 1000
        this.gate.updateConfig(body)
        return ok(this.gate.statusJson())
      case '/api/gate/veto':
        this.gate.noteUserVeto(t('pane'))
        return ok('{"ok":true}')
      case '/api/focus':
        await this.ensureMachineAwake(Herdr.machine(t('pane')), t('pane'))
        return ok(paneJson(okDetail(await Term.focus(at(c, t('pane')), Term.bare(t('pane'))), 'focused')))
      // A note from the app (a background session finished or needs you): an
      // inbox item that stays until you open or clear it.
      case '/api/note':
        return ok(this.askText({m: 'post', kind: 'note', pane: t('pane'), agent: t('agent'), title: t('title'), body: t('body'), opts: []}))
      case '/api/keys':
        await this.ensureMachineAwake(Herdr.machine(t('pane')), t('pane'))
        this.noteAction(t('pane'))
        return ok(paneJson(okDetail(await Term.press(at(c, t('pane')), Term.bare(t('pane')), t('key')), 'pressed')))
      case '/api/text':
        await this.ensureMachineAwake(Herdr.machine(t('pane')), t('pane'))
        this.noteAction(t('pane'))
        return ok(paneJson(okDetail(await this.sendText(t('pane'), t('text')), 'typed')))
      case '/api/term':
        return ok(await this.termControl(body))
      case '/api/close': {
        const pane = t('pane')
        if (pane) this.recentClosedPanes.set(pane, Date.now())
        const result = await Term.closePane(at(c, pane), Term.bare(pane))
        if (result.ok) this.feed.cancelChild(pane)
        return ok(paneJson(okDetail(result, 'closed')))
      }
      case '/api/machine/pausing': {
        const m = t('machine')
        const paused = isTrue(t('paused'))
        if (m) {
          if (paused) {
            this.pausedMachines.set(m, {until: Date.now() + 180_000, sawDown: false})
            this.lastDownMachines.add(m)
          } else {
            this.pausedMachines.delete(m)
            this.transientMissing.delete(m)
          }
        }
        return ok('{"ok":true}')
      }
      case '/api/sessions':
        return ok(Js.obj([Js.kv('ok', 'true'), Js.kv('sessions', Js.arr((await this.readPasts()).map(P.pastJson)))]))
      case '/api/resume': {
        const action: Action = {type: 'resume', cwd: t('cwd'), kind: orElse(t('kind'), 'claude'), session: t('session'), mode: orElse(t('mode'), 'resume'), text: t('text')}
        if (t('profile')) action.profile = t('profile')
        return ok(this.askText({m: 'enqueue', action, label: 'resume ' + orElse(t('label'), R.leaf(t('cwd'))), item: 0}))
      }
      // The agents the core lost (a restart, a lost holder): shown to bring back.
      case '/api/stopped':
        return ok(await Hc.listStopped(c.core, this.activeRestartingPanes()))
      case '/api/profiles':
        if (req.method === 'POST' && t('machine')) {
          const result = await Hc.execArgv(c.core, t('machine'), ['sh', '-c', 'PATH="$HOME/.local/bin:$PATH"; reflex profile ls'], 10)
          return ok(JSON.stringify(result.ok && result.code === 0
            ? {ok: true, names: remoteProfileNames(result.stdout)} : {ok: false}))
        }
        this.profilesRequest ??= profilePage(this.cfg.home).finally(() => { this.profilesRequest = undefined })
        return ok(JSON.stringify(await this.profilesRequest))
      case '/api/desktops':
        return ok(JSON.stringify({ok: true, desktops: (await this.voxl.listStatus()).map(d => ({...d, cua: this.cua.status(d.id)}))}))
      case '/api/desktops/control':
        if (req.method !== 'POST') return ok(JSON.stringify({ok: false, error: 'POST required'}))
        return ok(JSON.stringify(this.cua.control(t('machine'), t('id'), t('action'))))
      case '/api/desktops/launch': {
        const machine = t('machine') || 'this-mac'
        const res = await this.voxl.resolveLaunch(machine, c.port, () => this.issueGrant())
        return ok(JSON.stringify(res))
      }
      case '/api/desktops/start': {
        const machine = t('machine') || 'this-mac'
        const readOnly = isTrue(t('readOnly'))
        if (readOnly) this.cua.readOnly(normalizeMachineId(machine))
        const res = await this.voxl.ensureStarted(machine, {readOnly, resetBackoff: true})
        if (!res.ok) return ok(JSON.stringify({ok: false, code: res.code, error: res.error}))
        const id = normalizeMachineId(machine)
        return ok(JSON.stringify({ok: true, machine: id, url: `/desktop/${encodeURIComponent(id)}/`}))
      }
      case '/api/desktops/stop': {
        const machine = t('machine') || 'this-mac'
        return ok(JSON.stringify({ok: this.voxl.stop(machine)}))
      }
      case '/api/desktops/stats': {
        const machine = Http.query(req, 'machine') || 'this-mac'
        return ok(JSON.stringify(await this.voxl.stats(machine)))
      }
      case '/api/desktops/settings': {
        if (req.method === 'POST') {
          let parsed: Record<string, unknown> = {}
          try {
            const raw = JSON.parse(req.body || '{}')
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsed = raw as Record<string, unknown>
          } catch {}
          const restart = parsed.restart === false ? false : true
          const res = this.voxl.updateSettings(parsed, {restart})
          return ok(JSON.stringify({ok: true, settings: res.settings, restarted: res.restarted, args: res.args, presets: VOXL_PRESETS}))
        }
        return ok(
          JSON.stringify({
            ok: true,
            settings: this.voxl.getSettings(),
            args: this.voxl.getEffectiveArgs(),
            presets: VOXL_PRESETS,
          }),
        )
      }
      case '/api/desktops/permissions': {
        const machine = t('machine') || 'this-mac'
        const pane = t('pane') === 'accessibility' ? 'accessibility' : 'screen'
        return ok(JSON.stringify(await this.voxl.openPermissions(machine, pane)))
      }
      case '/api/auth/cookie':
        return ok('{"ok":true}')
      case '/api/auth/grant': {
        const grant = await this.issueGrant()
        const baseUrl = (await this.voxl.localTailscaleServeUrl(c.port)) ?? `http://127.0.0.1:${c.port}`
        return ok(JSON.stringify({ok: true, grant, baseUrl, url: `${baseUrl}/?g=${grant}`}))
      }
      case '/api/upload': {
        const dataUrl = t('dataUrl')
        const rawName = t('name') || 'image.png'
        const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl)
        if (!m) return Http.json(400, '{"ok":false,"error":"expected a base64 image dataUrl"}')
        const ext = m[1] === 'jpeg' ? 'jpg' : m[1]!
        const buf = Buffer.from(m[2]!.replace(/\s+/g, ''), 'base64')
        if (buf.length === 0 || buf.length > 12 * 1024 * 1024) {
          return Http.json(400, '{"ok":false,"error":"image must be between 1 byte and 12 MB"}')
        }
        const dir = join(tmpdir(), 'reflex-uploads')
        mkdirSync(dir, {recursive: true, mode: 0o700})
        const safeBase = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.[^.]+$/, '').slice(0, 40) || 'image'
        const outPath = join(dir, `${safeBase}-${randomBytes(6).toString('hex')}.${ext}`)
        writeFileSync(outPath, buf, {mode: 0o600})
        return ok(JSON.stringify({ok: true, path: outPath, bytes: buf.length}))
      }
      case 'static':
        return this.serveStatic(req.path === '/' || req.path === '' ? 'index.html' : req.path.slice(1))
      default:
        return Http.json(404, '{"ok":false,"error":"no such endpoint"}')
    }
  }

  private relayKey = ''

  // Only the GUI daemon publishes this capability. Rotate after binding so a
  // failed second launch cannot replace the running instance's credential.
  enableDesktopRelay() {
    const key = randomBytes(32).toString('hex')
    const file = join(this.cfg.data, 'desktop-relay')
    const tmp = file + '.' + randomBytes(8).toString('hex')
    writeFileSync(tmp, key, {flag: 'wx', mode: 0o600})
    renameSync(tmp, file)
    this.relayKey = key
  }

  authenticateRequest(req: Request): {authenticated: boolean; cookieAuth: boolean; sameOrigin: boolean; viaQueryToken: boolean} {
    const url = new URL(req.url)
    const authHeader = req.headers.get('authorization') ?? ''
    const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : ''
    const headerTok = req.headers.get('x-reflex-token')?.trim() ?? ''
    const queryTok = url.searchParams.get('t')?.trim() ?? ''
    const cookieTok = Http.readCookie(req.headers.get('cookie'), Http.SESSION_COOKIE_NAME)
    const sameOrigin = Http.isSameOriginRequest(req)

    if (bearer && Http.sameSecret(bearer, this.cfg.token)) return {authenticated: true, cookieAuth: false, sameOrigin, viaQueryToken: false}
    if (headerTok && Http.sameSecret(headerTok, this.cfg.token)) return {authenticated: true, cookieAuth: false, sameOrigin, viaQueryToken: false}
    if (queryTok && Http.sameSecret(queryTok, this.cfg.token)) return {authenticated: true, cookieAuth: false, sameOrigin, viaQueryToken: true}
    if (cookieTok && Http.sameSecret(cookieTok, this.cfg.token)) return {authenticated: true, cookieAuth: true, sameOrigin, viaQueryToken: false}
    return {authenticated: false, cookieAuth: false, sameOrigin, viaQueryToken: false}
  }

  private async handleBunFetch(req: Request, server: ReturnType<typeof Bun.serve<WsData>>): Promise<Response | undefined> {
    const url = new URL(req.url)
    const pathname = url.pathname
    const auth = this.authenticateRequest(req)

    // SSH relay credentials never grant general API access or a session cookie.
    if (this.relayKey && Http.sameSecret(req.headers.get('authorization') ?? '', 'Bearer ' + this.relayKey)) {
      if (pathname === '/api/desktops/start' && req.method === 'POST') {
        const body = Js.read(await req.text())
        if (!body.ok || Js.textAt(body.v, 'machine') !== 'this-mac') return new Response(null, {status: 403})
        const readOnly = isTrue(Js.textAt(body.v, 'readOnly'))
        if (readOnly) this.cua.readOnly(LOCAL_DESKTOP_ID)
        const res = await this.voxl.ensureStarted('this-mac', {readOnly, resetBackoff: true})
        return Response.json(res.ok ? {ok: true} : {ok: false, code: res.code, error: res.error})
      }
      if (pathname === '/api/desktops/stats' && req.method === 'GET' && url.searchParams.get('machine') === 'this-mac') {
        return Response.json(await this.voxl.stats('this-mac'))
      }
      if (!pathname.startsWith('/desktop/this-mac/')) return new Response(null, {status: 403})
      auth.authenticated = true
    }

    // One-time grant bootstrap redirect: GET /?g=<32hex> or /desktop/<m>/?g=<32hex>
    // atomically consumes the single-use grant, sets an HttpOnly session cookie,
    // and redirects to the clean URL (never exposing permanent tokens in URLs).
    const queryGrant = url.searchParams.get('g')?.trim() ?? ''
    if (req.method === 'GET' && queryGrant && !pathname.startsWith('/api/') && !pathname.startsWith('/ws/')) {
      const granted = await this.consumeGrant(queryGrant)
      if (granted || auth.authenticated) {
        const clean = new URL(req.url)
        clean.searchParams.delete('g')
        if (/^\/desktop\/[^/]+$/.test(clean.pathname)) clean.pathname += '/'
        const headers: Record<string, string> = {
          location: clean.pathname + clean.search,
          'cache-control': 'no-store',
        }
        if (granted) headers['set-cookie'] = Http.buildSessionCookie(this.cfg.token, Http.isSecureRequest(req))
        return new Response(null, {status: 302, headers})
      }
    }

    // Bootstrap redirect: GET /?t=<token> or /desktop/<m>/?t=<token> sets an
    // HttpOnly session cookie and strips ?t= from the URL bar.
    if (req.method === 'GET' && auth.authenticated && auth.viaQueryToken && !pathname.startsWith('/api/') && !pathname.startsWith('/ws/')) {
      const clean = new URL(req.url)
      clean.searchParams.delete('t')
      if (/^\/desktop\/[^/]+$/.test(clean.pathname)) clean.pathname += '/'
      return new Response(null, {
        status: 302,
        headers: {
          location: clean.pathname + clean.search,
          'set-cookie': Http.buildSessionCookie(this.cfg.token, Http.isSecureRequest(req)),
          'cache-control': 'no-store',
        },
      })
    }

    if (pathname === '/ws/phone/source' || pathname === '/ws/phone/viewer') {
      if (!auth.authenticated || !auth.sameOrigin || !req.headers.get('origin') || auth.viaQueryToken) {
        return new Response('Unauthorized', {status: auth.authenticated ? 403 : 401})
      }
      const role = pathname.endsWith('/source') ? 'source' : 'viewer'
      if (server.upgrade(req, {data: {kind: 'phone', role}})) return undefined
      return new Response('Upgrade failed', {status: 400})
    }

    // WebSocket: full UI state or notification IDs only.
    if (pathname === '/ws/state' || pathname === '/ws/alerts') {
      if (!auth.authenticated || (auth.cookieAuth && !auth.sameOrigin)) {
        return new Response('Unauthorized', {status: auth.authenticated ? 403 : 401})
      }
      if (server.upgrade(req, {data: {kind: 'state', alerts: pathname === '/ws/alerts'}})) return undefined
      return new Response('Upgrade failed', {status: 400})
    }

    // WebSocket: real-time terminal streaming (/ws/term?pane=...&cols=...&rows=...)
    if (pathname === '/ws/term' || pathname === '/ws/observe') {
      if (!auth.authenticated || (auth.cookieAuth && !auth.sameOrigin)) {
        return new Response('Unauthorized', {status: auth.authenticated ? 403 : 401})
      }
      if (pathname === '/ws/term') {
        const response = terminalTicket(req, url)
        if (response) return response
      }
      if (url.searchParams.get('paint') === '1') {
        if (server.upgrade(req, {data: {kind: 'paint'}})) return undefined
        return new Response('Upgrade failed', {status: 400})
      }
      const pane = url.searchParams.get('pane') ?? ''
      if (!pane) return new Response('Missing pane', {status: 400})
      const cols = Number(url.searchParams.get('cols')) || 80
      const rows = Number(url.searchParams.get('rows')) || 24
      if (pathname === '/ws/observe') {
        if (server.upgrade(req, {data: {kind: 'term', observerOnly: true, stream: 'screen-v1', gzip: false, pane, cols, rows}})) return undefined
        return new Response('Upgrade failed', {status: 400})
      }
      if (server.upgrade(req, {data: {kind: 'term', continuity: url.searchParams.get('continuity') === '1', gzip: url.searchParams.get('codec') === 'gzip', stream: url.searchParams.get('stream') ?? '', pane, cols, rows}})) return undefined
      return new Response('Upgrade failed', {status: 400})
    }

    // Camera passthrough WebSocket (/ws/cam?role=source|sink)
    if (pathname === '/ws/cam') {
      if (!auth.authenticated) return new Response('Unauthorized', {status: 401})
      if (auth.cookieAuth && !auth.sameOrigin) return new Response('Forbidden', {status: 403})
      const role: CamRole = url.searchParams.get('role') === 'sink' ? 'sink' : 'source'
      if (server.upgrade(req, {data: {kind: 'cam-local', role}})) return undefined
      return new Response('Upgrade failed', {status: 400})
    }

    // Authenticated reverse proxy to on-demand voxl sidecars (/desktop/<machine>/*)
    const desktopMatch = /^\/desktop\/([^/]+)(\/.*)?$/.exec(pathname)
    if (desktopMatch) {
      const rawMachine = decodeURIComponent(desktopMatch[1]!)
      const rest = desktopMatch[2]
      if (!auth.authenticated) {
        if (!rest || rest === '/' || rest === '/index.html') {
          return new Response(null, {status: 302, headers: {location: '/#desktops'}})
        }
        return new Response('Unauthorized', {status: 401})
      }
      if (auth.cookieAuth && !auth.sameOrigin) {
        return new Response('Forbidden', {status: 403})
      }
      // Enforce trailing slash so voxl's relative assets (client.js, worker.js,
      // audio.js, mic.js, ws, files/*) always resolve under /desktop/<machine>/.
      if (!rest) {
        return new Response(null, {
          status: 307,
          headers: {location: `/desktop/${encodeURIComponent(rawMachine)}/${url.search}`, 'cache-control': 'no-store'},
        })
      }
      if (rest === '/ws' && req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        if (server.upgrade(req, {data: {kind: 'voxl', machine: rawMachine, auth}})) return undefined
        return new Response('Upgrade failed', {status: 400})
      }
      if (rest === '/cam' && req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        const machineId = normalizeMachineId(rawMachine)
        if (!machineId) return new Response('Invalid machine', {status: 400})
        if (machineId === LOCAL_DESKTOP_ID && !this.voxl.useCameraProcess(machineId)) {
          if (server.upgrade(req, {data: {kind: 'cam-local', role: 'source'}})) return undefined
        } else {
          if (server.upgrade(req, {data: {kind: 'cam-remote', machine: machineId, auth}})) return undefined
        }
        return new Response('Upgrade failed', {status: 400})
      }
      return this.voxl.proxyHttp(req, rawMachine, rest, auth)
    }

    // Static assets under web/ (supports binary files: PNG, ICO, SVG, WOFF2, JSON)
    // plus harness logos at /logos/<name>.png and terminal fonts at /fonts/<name>.woff2.
    if (!pathname.startsWith('/api/')) {
      const fontMatch = /^\/fonts\/([a-z0-9._-]+\.woff2)$/.exec(pathname)
      if (fontMatch) {
        const fontFile = Bun.file(join(this.cfg.web, 'fonts', fontMatch[1]!))
        if (await fontFile.exists()) {
          return new Response(fontFile, {
            status: 200,
            headers: {
              'content-type': 'font/woff2',
              'cache-control': 'public, max-age=31536000, immutable',
            },
          })
        }
        return new Response('not found', {status: 404})
      }
      const logoMatch = /^\/logos\/([a-z0-9_-]+\.png)$/.exec(pathname)
      if (logoMatch) {
        const logoName = logoMatch[1]!
        const candidates = [
          join(this.cfg.web, 'logos', logoName),
          join(dirname(this.cfg.web), 'logos', logoName),
          join(dirname(this.cfg.web), 'app', 'Resources', 'logos', logoName),
        ]
        for (const p of candidates) {
          const f = Bun.file(p)
          if (await f.exists()) {
            return new Response(f, {
              status: 200,
              headers: {'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable'},
            })
          }
        }
        return new Response('not found', {status: 404})
      }
      const name = pathname === '/' || pathname === '' ? 'index.html' : pathname.slice(1)
      if (!safeName(name) || name.startsWith('.')) return new Response('not found', {status: 404})
      const file = Bun.file(join(this.cfg.web, name))
      if (!(await file.exists())) return new Response('not found', {status: 404})
      const cache =
        name.startsWith('xterm-') || name.startsWith('icon-') || name === 'apple-touch-icon.png' || name === 'favicon.png'
          ? 'public, max-age=86400'
          : 'no-store'
      return new Response(file, {
        status: 200,
        headers: {'content-type': Http.contentType(name), 'cache-control': cache},
      })
    }

    // Authenticated image & video media preview streaming (GET /api/media?path=...&machine=...)
    // Supports HTTP Range requests (206 Partial Content) for inline video playback.
    if (pathname === '/api/media' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!auth.authenticated) return Response.json({ok: false, error: 'bad token'}, {status: 401})
      return this.serveMedia(req, url.searchParams.get('path') ?? '', url.searchParams.get('machine') ?? '')
    }

    // JSON API endpoints (/api/*)
    const ep = ENDPOINTS.has(pathname) ? pathname : 'missing'
    const open = ep === '/api/health' || ep === '/api/pair'
    if (!open) {
      if (!auth.authenticated) return Response.json({ok: false, error: 'bad token'}, {status: 401})
      if (auth.cookieAuth && !auth.sameOrigin && req.method !== 'GET' && req.method !== 'HEAD') {
        return Response.json({ok: false, error: 'cross-origin request refused'}, {status: 403})
      }
    }

    const bodyText = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text()
    const headers: Http.Header[] = []
    req.headers.forEach((value, name) => headers.push({name: name.toLowerCase(), value}))
    const query: Http.Header[] = []
    url.searchParams.forEach((value, name) => query.push({name, value}))
    const parsedReq: Http.Req = {method: req.method, path: pathname, query, headers, body: bodyText}
    const parsedBody = Js.read(bodyText)

    const rawResp = await this.endpoint(ep, parsedReq, parsedBody.ok ? parsedBody.v : Js.EMPTY_OBJ)
    const respStr = typeof rawResp === 'string' ? rawResp : rawResp.toString('utf8')
    const splitAt = respStr.indexOf('\r\n\r\n')
    const head = splitAt >= 0 ? respStr.slice(0, splitAt) : ''
    const respBody = splitAt >= 0 ? respStr.slice(splitAt + 4) : respStr
    const statusMatch = /^HTTP\/1\.1 (\d+)/.exec(head)
    const status = statusMatch ? Number(statusMatch[1]) : 200
    const respHeaders = new Headers({'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'})
    // Issue HttpOnly session cookie on successful QR pairing or /api/auth/cookie!
    if ((ep === '/api/pair' || ep === '/api/auth/cookie') && status === 200) {
      respHeaders.set('set-cookie', Http.buildSessionCookie(this.cfg.token, Http.isSecureRequest(req)))
    }
    return new Response(respBody, {status, headers: respHeaders})
  }

  startServer(port = this.cfg.port, hostname = this.cfg.bind) {
    return Bun.serve<WsData>({
      port,
      hostname,
      idleTimeout: 120,
      maxRequestBodySize: 32 * 1024 * 1024,
      fetch: (req, server) => this.handleBunFetch(req, server),
      websocket: {
        maxPayloadLength: 64 * 1024 * 1024,
        idleTimeout: 120,
        perMessageDeflate: false,
        open: (ws) => {
          const d = ws.data
          if (d.kind === 'phone') return this.phones.open(ws, d.role)
          if (d.kind === 'paint') {
            d.deadline = setTimeout(() => ws.close(4003, 'paint bind timeout'), 15000)
            return
          }
          if (d.kind === 'state') {
            if (d.alerts) {
              if (!this.alertClients.size) this.lastAlerts = ''
              this.alertClients.add(ws)
              ws.sendText(JSON.stringify(this.actor.alerts(this.feed.alertIds())))
              return
            }
            this.stateClients.add(ws)
            try {
              ws.sendText(this.statePayload())
            } catch {}
            return
          }
          if (d.kind === 'term') {
            const session = new TermWsSession(ws, d.pane, d.cols, d.rows, {
              continuity: d.continuity, stream: d.stream, gzip: d.gzip, observerOnly: d.observerOnly,
              coreSock: this.cfg.core,
              herdrSock: this.cfg.sock,
              machinesDir: machinesDir(this.cfg),
              linkSock: this.cfg.link,
              coreStream: this.coreStream,
              noteAction: (pane) => this.noteAction(pane),
              ensureAwake: (machine, pane) => this.ensureMachineAwake(machine, pane),
            })
            d.session = session
            if (d.continuity) d.handshake = setTimeout(() => {
              d.handshake = undefined
              d.session?.close()
              d.session = undefined
              ws.close(4003, 'continuation timeout')
            }, 5000)
            else void session.start()
            return
          }
          if (d.kind === 'voxl') {
            void this.voxl.attachWebSocket(ws, d.machine, d.auth).then((bridge) => {
              d.bridge = bridge
            })
            return
          }
          if (d.kind === 'cam-local') {
            this.cam.attach(ws, d.role)
            return
          }
          if (d.kind === 'cam-remote') {
            d.bridge = this.voxl.attachCameraWebSocket(ws, d.machine, d.auth)
          }
        },
        drain: ws => {
          const d = ws.data
          if (d.kind === 'term') d.session?.drain()
          if (d.kind === 'paint') d.binding?.drain()
        },
        message: (ws, message) => {
          const d = ws.data
          if (d.kind === 'phone') return this.phones.message(ws, message)
          if (d.kind === 'paint') {
            clearTimeout(d.deadline)
            if (d.binding) ws.close(4003, 'read only')
            else d.binding = bindPaint(ws, message)
            return
          }
          if (d.kind === 'state') {
            if (typeof message === 'string' && message.includes('"ping"')) {
              try {
                ws.sendText('{"type":"pong"}')
              } catch {}
            }
            return
          }
          if (d.kind === 'term' && d.session) {
            if (d.handshake) {
              clearTimeout(d.handshake)
              d.handshake = undefined
              d.session = d.session.continueOrStart(message)
            } else void d.session.onMessage(message)
            return
          }
          if (d.kind === 'voxl' && d.bridge) {
            this.voxl.forwardClientWsMessage(d.bridge, message)
            return
          }
          if (d.kind === 'cam-local') {
            this.cam.onMessage(ws, d.role, message)
            return
          }
          if (d.kind === 'cam-remote' && d.bridge) {
            this.voxl.forwardClientWsMessage(d.bridge, message)
          }
        },
        close: (ws) => {
          const d = ws.data
          if (d.kind === 'phone') return this.phones.close(ws)
          if (d.kind === 'paint') {
            clearTimeout(d.deadline)
            d.binding?.close()
            return
          }
          if (d.kind === 'state') {
            this.alertClients.delete(ws)
            this.stateClients.delete(ws)
            return
          }
          if (d.kind === 'term' && d.session) {
            clearTimeout(d.handshake)
            d.session.detach()
            d.session = undefined
            return
          }
          if (d.kind === 'voxl' && d.bridge) {
            this.voxl.closeWebSocket(d.bridge)
            d.bridge = null
            return
          }
          if (d.kind === 'cam-local') {
            this.cam.detach(ws, d.role)
            return
          }
          if (d.kind === 'cam-remote' && d.bridge) {
            this.voxl.closeWebSocket(d.bridge)
            d.bridge = null
          }
        },
      },
    })
  }

  async dispatch(req: Http.Req): Promise<string | Buffer> {
    const ep = ENDPOINTS.has(req.path) ? req.path : req.path.startsWith('/api/') ? 'missing' : 'static'
    const open = ep === 'static' || ep === '/api/health' || ep === '/api/pair'
    if (!open && Http.token(req) !== this.cfg.token) return Http.json(401, '{"ok":false,"error":"bad token"}')
    const b = Js.read(req.body)
    return this.endpoint(ep, req, b.ok ? b.v : Js.EMPTY_OBJ)
  }

  conn(s: Socket) {
    readRequest(s, 1048576, 10000).then(
      async (raw) => {
        if (raw === null) return s.destroy()
        let resp: string | Buffer
        try {
          resp = await this.dispatch(Http.parse(raw))
        } catch (err) {
          resp = Http.json(500, Js.obj([Js.kv('ok', 'false'), Js.kv('error', Js.str(String((err as Error)?.message ?? err)))]))
        }
        s.end(resp)
      },
      () => s.destroy(),
    )
  }
}

// One HTTP/1.1 request from an accepted socket: the head through "\r\n\r\n"
// plus Content-Length body bytes (null on a timeout, an error or past `max`).
function readRequest(s: Socket, max: number, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0)
    let need = -1
    let finished = false
    const end = (v: string | null) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      s.removeAllListeners('data')
      resolve(v)
    }
    const timer = setTimeout(() => end(null), timeoutMs)
    s.on('data', (b: Buffer) => {
      buf = Buffer.concat([buf, b])
      if (buf.length > max) return end(null)
      if (need < 0) {
        const at = buf.indexOf('\r\n\r\n')
        if (at >= 0) {
          const hlen = at + 4
          need = hlen + contentLength(buf.subarray(0, hlen).toString('latin1'))
          if (need > max) return end(null)
        }
      }
      if (need >= 0 && buf.length >= need) end(buf.toString('utf8'))
    })
    s.on('end', () => end(buf.toString('utf8')))
    s.on('error', () => end(null))
  })
}

function contentLength(head: string): number {
  const at = head.toLowerCase().indexOf('\r\ncontent-length:')
  if (at < 0) return 0
  let j = at + '\r\ncontent-length:'.length
  while (head[j] === ' ') j++
  let v = 0
  while (j < head.length && head.charCodeAt(j) >= 48 && head.charCodeAt(j) <= 57) v = v * 10 + (head.charCodeAt(j++) - 48)
  return v
}

const ENDPOINTS = new Set([
  '/api/state',
  '/api/alerts',
  '/api/config',
  '/api/route',
  '/api/candidates',
  '/api/explain',
  '/api/send',
  '/api/spawn',
  '/api/cancel',
  '/api/answer',
  '/api/dismiss',
  '/api/pane',
  '/api/folders',
  '/api/reindex',
  '/api/health',
  '/api/focus',
  '/api/pair',
  '/api/note',
  '/api/keys',
  '/api/text',
  '/api/term',
  '/api/close',
  '/api/machine/pausing',
  '/api/sessions',
  '/api/resume',
  '/api/stopped',
  '/api/jev/ping',
  '/api/decision/ping',
  '/api/feed',
  '/api/feed/post',
  '/api/feed/open',
  '/api/feed/reply',
  '/api/feed/read',
  '/api/feed/resolve',
  '/api/feed/dismiss',
  '/api/feed/snooze',
  '/api/feed/prefs',
  '/api/gate',
  '/api/gate/eval',
  '/api/gate/status',
  '/api/gate/log',
  '/api/gate/config',
  '/api/gate/veto',
  '/api/profiles',
  '/api/desktops',
  '/api/desktops/control',
  '/api/desktops/launch',
  '/api/desktops/start',
  '/api/desktops/stop',
  '/api/desktops/stats',
  '/api/desktops/settings',
  '/api/desktops/permissions',
  '/api/auth/cookie',
  '/api/auth/grant',
  '/api/upload',
])

const isTrue = (s: string) => s === 'true' || s === '1'

const safeName = (s: string) => /^[a-zA-Z0-9._-]*$/.test(s)

const routeJson = (d: string, extra: string) => '{"ok":true,"route":' + d + extra + '}'

const LEGACY_JEV_PROVIDERS = new Set(['openrouter', 'vercel', 'subq'])

export function decisionOpts(c: Pick<Cfg, 'jevProvider' | 'jevLongContext'>): R.DecisionOpts {
  const p = trim(c.jevProvider ?? '') || 'typesafe'
  const longContext = Boolean(c.jevLongContext)
  const useDecide = !LEGACY_JEV_PROVIDERS.has(p)
  return {useDecide, provider: p, longContext}
}

export function pingRequest(opts: R.DecisionOpts): string {
  const reqFields: string[] = [
    ...R.decisionTarget(opts.useDecide, opts?.provider),
    Js.kv('state', Js.str('Reflex setup check.')),
    Js.kv('questions', Js.obj([Js.kv('ready', Js.obj([Js.kv('type', Js.str('noul')), Js.kv('instructions', Js.str('Is this a setup check?'))]))])),
    ...(opts.useDecide && opts.provider === 'typesafe' && opts.longContext
      ? [Js.kv('providerOptions', Js.obj([Js.kv('longContext', 'true')]))]
      : []),
  ]
  return Js.obj([Js.kv('id', '1'), Js.kv('op', Js.str(opts.useDecide ? 'decide' : 'jev')), Js.kv('request', Js.obj(reqFields))]) + '\n'
}

// Profiles' too (`reflex profile`: ~/.reflex/profiles/claude/<name>/claude is
// a profile's CLAUDE_CONFIG_DIR, …/pi/<name>/pi and …/pi-fabric/<name>/pi-fabric
// are pi agent folders). Filenames may be `<pid>.json` or `<pid>-<window>.json`
// (for pi-fabric's shared UI host, where windows share one host PID).
const BUSY =
  'for f in "$HOME"/.claude/sessions/*.json "$HOME"/.pi/agent/reflex/sessions/*.json "$HOME"/.reflex/profiles/claude/*/claude/sessions/*.json "$HOME"/.reflex/profiles/pi/*/pi/reflex/sessions/*.json "$HOME"/.reflex/profiles/pi-fabric/*/pi-fabric/reflex/sessions/*.json; do [ -f "$f" ] || continue; p=${f##*/}; p=${p%.json}; p=${p%%-*}; kill -0 "$p" 2>/dev/null && { cat "$f"; echo; }; done'

// herdr's refusals, and herdr-core's: "blocked: …" (waiting on you),
// "unavailable: …" (starting, or a lost terminal waiting for its new shell).
const retryable = (msg: string) =>
  msg.includes('agent_not_ready') || msg.includes('not an active') || msg.includes('agent_blocked') || msg.startsWith('blocked:') || msg.startsWith('unavailable:')

const readyStatus = (s: string) => s === 'idle' || s === 'done'

// Ids restart with reflexd but the backends keep agent names, so a random
// suffix keeps a fresh "rx1" from colliding with one an earlier run started.
const agentName = (id: number, r: number) => 'rx' + showU32(id) + '-' + showU32(r % 10000)

// Claude and pi take a session id to start with: Reflex chooses it, so the
// agent's session is known from its first moment (its question cards, the
// earlier sessions it stops being one of).
function freshSession(kind: string): string {
  const [a, b, c, d] = [Host.randomU32(), Host.randomU32(), Host.randomU32(), Host.randomU32()]
  return kind === 'claude' || kind === 'pi' || kind === 'pi-fabric' ? Hc.uuid(a, b, c, d) : ''
}

// "busy" during a turn; "shell" after it, while a background shell runs. A
// session parked into a background job (parkedJobId) keeps the "busy" it had
// when it was parked — its work runs in that job, which reports itself — so
// its own "busy" is not believed.
function busyOf(line: string): string {
  const r = Js.read(line)
  if (!r.ok) return ''
  const v = r.v
  const status = Js.textAt(v, 'status')
  return (status === 'busy' && isEmpty(Js.textAt(v, 'parkedJobId'))) || status === 'shell' ? Js.textAt(v, 'sessionId') : ''
}

// An agent's session is its id (Claude) or its session file (pi, as herdr
// reports it: …/<time>_<id>.jsonl); the status files carry the id.
const sameSession = (session: string, id: string) => session === id || session.endsWith('_' + id + '.jsonl')

// Done or idle, but its shell still runs: still working.
const marks = (xs: Agent[], busy: string[]): Agent[] =>
  xs.map((a) =>
    (a.kind === 'claude' || a.kind === 'pi' || a.kind === 'pi-fabric') && !isEmpty(a.session) && busy.some((h) => sameSession(a.session, h)) && (a.status === 'finished' || a.status === 'idle')
      ? {...a, status: 'working'}
      : a,
  )

// The agents in `xs` that one backend reports here: herdr-core's (all its
// machines') or this Mac's herdr's.
const kept = (core: boolean, xs: Agent[]) => xs.filter((a) => (core ? Term.core(a.pane) : !Term.core(a.pane) && isEmpty(Herdr.machine(a.pane))))

// How many polls (about a minute) a backend that stopped answering keeps its
// agents: a blip isn't agents vanishing and coming back as new, and one that
// was stopped doesn't leave them behind for good.
const GRACE = 90
const UNREACHABLE_AFTER = 4

const keptIf = (misses: number, core: boolean, prev: Agent[]) => (misses < GRACE ? kept(core, prev) : [])

// Hold agents on a connected remote machine that suddenly drops to 0 terminals
// for up to 20s while herdr-core detects a suspended VM's dead SSH socket, so
// blocked agents and their inbox ask cards are never pruned during suspend.
export const TRANSIENT_MISSING_MS = 20_000

export function mergeCoreAgents(
  live: Agent[],
  down: readonly string[],
  paused: ReadonlySet<string>,
  prevCore: readonly Agent[],
  transient: Map<string, number>,
  closedPanes: ReadonlyMap<string, number>,
  nowMs: number,
): {agents: Agent[]; effectiveDown: Set<string>} {
  const downSet = new Set(down)
  const livePanes = new Set(live.map((a) => a.pane))
  const liveMachines = new Set(live.map((a) => Herdr.machine(a.pane)).filter((m) => !isEmpty(m)))
  for (const m of liveMachines) transient.delete(m)
  for (const m of downSet) transient.delete(m)

  const prevByMachine = new Map<string, Agent[]>()
  for (const a of prevCore) {
    const m = Herdr.machine(a.pane)
    if (!m) continue
    const list = prevByMachine.get(m)
    if (list) list.push(a)
    else prevByMachine.set(m, [a])
  }

  const effectiveDown = new Set<string>(downSet)
  for (const m of paused) {
    if (!liveMachines.has(m)) effectiveDown.add(m)
  }

  for (const [m, prevAgents] of prevByMachine) {
    if (liveMachines.has(m) || effectiveDown.has(m)) continue
    const allClosed = prevAgents.every((a) => {
      const at = closedPanes.get(a.pane)
      return at !== undefined && nowMs - at <= 30_000
    })
    if (allClosed) {
      transient.delete(m)
      continue
    }
    const since = transient.get(m) ?? nowMs
    if (!transient.has(m)) transient.set(m, since)
    if (nowMs - since < TRANSIENT_MISSING_MS) {
      effectiveDown.add(m)
    } else {
      transient.delete(m)
    }
  }
  for (const m of [...transient.keys()]) {
    if (!prevByMachine.has(m)) transient.delete(m)
  }

  const preserved = prevCore.filter((a) => {
    const m = Herdr.machine(a.pane)
    return !isEmpty(m) && effectiveDown.has(m) && !livePanes.has(a.pane)
  })
  return {agents: [...live, ...preserved], effectiveDown}
}

// A blocked agent's screen is read every poll: its question can change while
// it stays blocked (the next question, a ticked box, the review). Also read one
// screen on blocked -> working transitions so spurious parallel-tool status
// blips while a modal is still painted don't flicker the Inbox card out.
function wantsScreen(prev: Agent | undefined, a: Agent): boolean {
  if (!prev) return Core.isBlocked(a.status) || Core.isReady(a.status)
  if (Core.isBlocked(a.status)) return true
  if (Core.isBlocked(prev.status) && a.status === 'working') return true
  return (prev.seq !== a.seq || showStatus(prev.status) !== showStatus(a.status)) && Core.isReady(a.status)
}

const scopeAgents = (m: string, xs: Agent[]) => (isEmpty(m) ? xs : m === '.' ? Herdr.on('', xs) : Herdr.on(m, xs))

const scopeFolders = (m: string, fs: Folder[]) => (isEmpty(m) || m === '.' ? Ix.on('', fs) : Ix.on(m, fs))

const scopePasts = (m: string, ps: P.Past[]) => (isEmpty(m) || m === '.' ? P.on('', ps) : P.on(m, ps))

// The Ask bar's folders: every Mac's (no machine), this Mac's ("."), or one
// machine's.
const folderScope = (m: string, fs: Folder[]) => (isEmpty(m) ? fs : m === '.' ? Ix.on('', fs) : Ix.on(m, fs))

const folderJson = (home: string, f: Folder) =>
  Js.obj([
    Js.kv('path', Js.str(f.path)),
    Js.kv('short', Js.str(R.short(home, f.path))),
    Js.kv('name', Js.str(f.name)),
    Js.kv('desc', Js.str(f.desc)),
    Js.kv('branch', Js.str(f.branch)),
    Js.kv('ageHours', Js.num(f.age)),
  ])

export type {Opt}

// main
// ----

async function main() {
  // A task that fails is logged, never the end of the daemon: the actor, the
  // poller and every other task go on.
  process.on('unhandledRejection', (err) => process.stderr.write('reflexd: ' + String((err as Error)?.stack ?? err) + '\n'))
  process.on('uncaughtException', (err) => process.stderr.write('reflexd: ' + String(err?.stack ?? err) + '\n'))
  const cfg = load()
  await Host.mkdirP(cfg.data)
  const d = new Daemon(cfg)
  let server: ReturnType<typeof d.startServer> | null = null
  const shutdown = () => {
    try {
      server?.stop(true)
    } catch {}
    d.close()
    process.exit(0)
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  await d.gate.startSocket()
  await d.feed.startSocket()
  try {
    server = d.startServer(cfg.port, cfg.bind)
    await d.cua.listen(cfg.data).catch(() => process.stderr.write('reflexd: computer use socket unavailable\n'))
  } catch (err) {
    process.stderr.write('reflexd: cannot listen on ' + cfg.bind + ':' + showU32(cfg.port) + ': ' + String((err as Error).message) + '\n')
    d.close()
    process.exit(1)
  }
  if (process.platform === 'darwin' && Host.env('REFLEX_EXIT_WITH_PARENT', '') === '1') {
    try { d.enableDesktopRelay() } catch { process.stderr.write('reflexd: desktop relay credential unavailable\n') }
  }
  const start = Host.nowMs()
  print(readyLine(cfg))
  void d.ticker(start)
  void d.watchCoreEvents()
  void d.poller()
  void d.indexer()
  // With REFLEX_EXIT_WITH_PARENT=1 (the app sets it), reflexd exits once its
  // parent is gone, so a crashed app never leaves a daemon holding the port.
  if (Host.env('REFLEX_EXIT_WITH_PARENT', '') === '1') {
    const parent = Host.ppid()
    setInterval(() => {
      if (Host.ppid() !== parent) {
        process.stderr.write('reflexd: parent exited\n')
        try {
          server?.stop(true)
        } catch {}
        d.close()
        process.exit(0)
      }
    }, 2000)
  }
}

if (import.meta.main) void main()
