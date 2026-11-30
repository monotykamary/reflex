// Managed on-demand voxl sidecar supervisor, multi-Mac discovery, and
// authenticated HTTP + WebSocket reverse proxy (/desktop/<machine>/*).
//
// Design:
// - voxl runs strictly as an on-demand managed sidecar process (never linked
//   in-process: it takes over macOS's main dispatch queue, exits on display
//   sleep, and links GPL x264).
// - Local Mac sidecar binds strictly to 127.0.0.1:<ephemeral> with a fresh
//   128-bit VOXL_PASSWORD passed via env only (never CLI args).
// - Remote Mac sidecar runs over a single managed SSH tunnel forwarding
//   127.0.0.1:<localPort> -> remote 127.0.0.1:<remotePort>, passing
//   VOXL_PASSWORD on stdin line 1 and keeping stdin open so EOF/drop
//   immediately terminates remote voxl (zero leaked processes).
// - Every lifecycle transition and proxy access decision is governed by the
//   gdp-wired proven rules in daemon/src/voxl-policy.ts.

import type {ServerWebSocket} from 'bun'
import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {createServer as createNetServer} from 'node:net'
import {hostname} from 'node:os'
import {join} from 'node:path'
import * as Hc from './hc.ts'
import * as Host from './host.ts'
import * as Js from './js.ts'
import {
  canProxyDesktopRequest,
  EMPTY_VOXL_LIFECYCLE,
  stepVoxlLifecycle,
  type VoxlLifecycleState,
} from './voxl-policy.ts'

export const LOCAL_DESKTOP_ID = 'this-mac'
const MACHINE_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/

export type DesktopMachine = {
  id: string
  name: string
  local: boolean
  target: string
  host: string
  online: boolean
  os: 'macos' | 'linux' | 'unknown'
  model: string
}

export type DesktopErrorCode =
  | ''
  | 'not_installed'
  | 'screen_recording_denied'
  | 'accessibility_denied'
  | 'display_asleep'
  | 'ssh_failed'
  | 'start_failed'
  | 'backoff'

type SidecarEntry = {
  machineId: string
  local: boolean
  target: string
  title: string
  state: VoxlLifecycleState
  port: number
  secret: string
  readOnly: boolean
  proc: ReturnType<typeof Bun.spawn> | null
  stdin: import('bun').FileSink | null
  startingPromise: Promise<StartResult> | null
  stderrTail: string
  errorCode: DesktopErrorCode
  errorMessage: string
  accessibilityWarning: boolean
  startedAt: number
  lastActivityAt: number
}

export type StartResult =
  | {ok: true; port: number; secret: string}
  | {ok: false; code: DesktopErrorCode; error: string}

export type DesktopStatus = {
  id: string
  name: string
  local: boolean
  online: boolean
  host: string
  model: string
  phase: VoxlLifecycleState['phase']
  viewers: number
  readOnly: boolean
  voxlInstalled: boolean | null
  voxlVersion: string
  errorCode: DesktopErrorCode
  error: string
  accessibilityWarning: boolean
  url: string
}

export type VoxlWsBridge = {
  machineId: string
  upstream: WebSocket | null
  queued: Array<string | Uint8Array>
  closed: boolean
}

export function normalizeMachineId(raw: string): string {
  const s = raw.trim()
  if (!s || s === '.' || s === 'local' || s === 'here' || s === LOCAL_DESKTOP_ID) return LOCAL_DESKTOP_ID
  return MACHINE_ID_RE.test(s) ? s : ''
}

export function findVoxlBinary(home: string): string | null {
  const override = process.env.REFLEX_VOXL?.trim()
  if (override && existsSync(override)) return override
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  const candidates = [
    ...pathDirs,
    join(home, '.cargo/bin'),
    join(home, '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  for (const dir of candidates) {
    const p = join(dir, 'voxl')
    if (existsSync(p)) return p
  }
  return null
}

function pickFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer()
    s.unref()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      s.close(() => (port > 0 ? resolve(port) : reject(new Error('failed to pick free port'))))
    })
  })
}

function pickRemotePort(): number {
  return 39100 + Math.floor(Math.random() * 9800)
}

function randomSecret(): string {
  return randomBytes(16).toString('hex')
}

function classifyStderr(text: string): {code: DesktopErrorCode; message: string; accessibilityWarning: boolean} {
  const accessibilityWarning = /Accessibility permission is missing/i.test(text)
  if (/VOXL_ERR:not_installed/i.test(text)) {
    return {
      code: 'not_installed',
      message: 'voxl is not installed on this Mac (brew install x264 opus pkgconf esbuild && cargo install voxl-server).',
      accessibilityWarning,
    }
  }
  if (/Screen Recording permission is missing|is Screen Recording allowed/i.test(text)) {
    return {
      code: 'screen_recording_denied',
      message: 'Screen Recording permission is missing. Allow voxl in System Settings → Privacy & Security → Screen Recording, then retry.',
      accessibilityWarning,
    }
  }
  if (/display is asleep|display asleep|waking the display/i.test(text)) {
    return {
      code: 'display_asleep',
      message: 'The display is asleep or disconnected. Retry to wake the display.',
      accessibilityWarning,
    }
  }
  if (/Permission denied|Connection refused|Could not resolve hostname|Operation timed out|Connection closed by remote/i.test(text)) {
    return {
      code: 'ssh_failed',
      message: 'Could not reach this Mac over SSH (asleep, offline, or SSH tunnel refused).',
      accessibilityWarning,
    }
  }
  return {code: '', message: '', accessibilityWarning}
}

// POSIX remote launcher: reads VOXL_PASSWORD on stdin line 1 (never in ps aux),
// starts voxl strictly on remote 127.0.0.1:<port>, and terminates voxl the moment
// SSH stdin closes (EOF) so remote Macs never leak orphaned voxl processes.
const REMOTE_VOXL_LAUNCHER = [
  'IFS= read -r VOXL_PASSWORD || exit 1',
  'export VOXL_PASSWORD',
  'PATH="$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
  'bin=$(command -v voxl 2>/dev/null || true)',
  '[ -n "$bin" ] || { echo "VOXL_ERR:not_installed" >&2; exit 127; }',
  'port=$1; title=$2; ro=$3',
  'if [ "$ro" = "1" ]; then',
  '  "$bin" --addr=127.0.0.1 --port="$port" --allowed-hosts=127.0.0.1,localhost --title="$title" --read-only </dev/null &',
  'else',
  '  "$bin" --addr=127.0.0.1 --port="$port" --allowed-hosts=127.0.0.1,localhost --title="$title" </dev/null &',
  'fi',
  'vpid=$!',
  'trap \'kill "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null\' INT TERM HUP',
  '(cat >/dev/null 2>&1; kill "$vpid" 2>/dev/null) &',
  'wpid=$!',
  'wait "$vpid"',
  'rc=$?',
  'kill "$wpid" 2>/dev/null || true',
  'exit "$rc"',
].join('\n')

function shSingleQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'"
}

export class VoxlManager {
  private entries = new Map<string, SidecarEntry>()
  private idleTimer: ReturnType<typeof setInterval> | null = null
  private localNameCache: string | null = null
  private localVersionCache: {checkedAt: number; installed: boolean; version: string} | null = null
  private remoteProbeCache = new Map<string, {checkedAt: number; installed: boolean; version: string; os: 'macos' | 'linux' | 'unknown'; model: string}>()

  constructor(
    private readonly cfg: {
      home: string
      coreSock: string
      data: string
      idleTickMs?: number
    },
  ) {
    const tickMs = cfg.idleTickMs ?? 60_000
    this.idleTimer = setInterval(() => this.onIdleTick(), tickMs)
    this.idleTimer.unref?.()
  }

  close() {
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
    for (const id of [...this.entries.keys()]) {
      this.stop(id)
    }
  }

  private async localMachineName(): Promise<string> {
    if (this.localNameCache) return this.localNameCache
    if (process.platform === 'darwin') {
      const r = await Host.run('/usr/sbin/scutil', ['--get', 'ComputerName'], '', 4096, 1500)
      if (r.ok && r.v.status === 0 && r.v.out.trim()) {
        this.localNameCache = r.v.out.trim()
        return this.localNameCache
      }
    }
    this.localNameCache = hostname().replace(/\.local$/, '') || 'This Mac'
    return this.localNameCache
  }

  private async localVoxlInfo(): Promise<{installed: boolean; version: string}> {
    const now = Date.now()
    if (this.localVersionCache && now - this.localVersionCache.checkedAt < 15_000) {
      return {installed: this.localVersionCache.installed, version: this.localVersionCache.version}
    }
    const bin = findVoxlBinary(this.cfg.home)
    if (!bin) {
      this.localVersionCache = {checkedAt: now, installed: false, version: ''}
      return {installed: false, version: ''}
    }
    const r = await Host.run(bin, ['--version'], '', 4096, 2500)
    const ver = r.ok ? (r.v.out + ' ' + r.v.err).match(/\d+\.\d+\.\d+/)?.[0] ?? '' : ''
    this.localVersionCache = {checkedAt: now, installed: true, version: ver}
    return {installed: true, version: ver}
  }

  async discoverMachines(): Promise<DesktopMachine[]> {
    const localName = await this.localMachineName()
    const out: DesktopMachine[] = [
      {
        id: LOCAL_DESKTOP_ID,
        name: localName,
        local: true,
        target: '',
        host: hostname().replace(/\.local$/, ''),
        online: true,
        os: process.platform === 'darwin' ? 'macos' : 'linux',
        model: process.platform === 'darwin' ? 'This Mac' : 'This Machine',
      },
    ]
    const seen = new Set<string>([LOCAL_DESKTOP_ID])

    // Discover saved non-sandbox machines from herdr-core (e.g. Mac Mini, MacBook Air).
    if (this.cfg.coreSock) {
      const r = await Hc.call(this.cfg.coreSock, 'machine.list', '{}', 3000)
      if (r.ok) {
        for (const m of Js.asList(Js.get(r.v, 'machines'))) {
          const name = Js.textAt(m, 'name')
          const target = Js.textAt(m, 'target') || Js.textAt(m, 'host')
          const state = Js.textAt(m, 'state')
          const host = Js.textAt(m, 'host') || target
          const temp = Js.asBool(Js.get(m, 'temporary'))
          if (!name || seen.has(name) || !MACHINE_ID_RE.test(name)) continue
          // Skip transient sandboxes (boat/instabox) which have no macOS desktop.
          if (temp || target.includes('instabox ssh') || target.includes('boat ssh') || name.startsWith('lane-')) continue
          seen.add(name)
          const cached = this.remoteProbeCache.get(name)
          out.push({
            id: name,
            name,
            local: false,
            target,
            host,
            online: state === 'connected',
            os: cached?.os ?? 'unknown',
            model: cached?.model ?? '',
          })
        }
      }
    }

    return out
  }

  async listStatus(): Promise<DesktopStatus[]> {
    const machines = await this.discoverMachines()
    const localInfo = await this.localVoxlInfo()
    return machines.map((m) => {
      const e = this.entries.get(m.id)
      const remoteCache = !m.local ? this.remoteProbeCache.get(m.id) : undefined
      return {
        id: m.id,
        name: m.name,
        local: m.local,
        online: m.online,
        host: m.host,
        model: m.model,
        phase: e?.state.phase ?? 'stopped',
        viewers: e?.state.viewers ?? 0,
        readOnly: e?.readOnly ?? false,
        voxlInstalled: m.local ? localInfo.installed : (remoteCache ? remoteCache.installed : null),
        voxlVersion: m.local ? localInfo.version : (remoteCache?.version ?? ''),
        errorCode: e?.errorCode ?? '',
        error: e?.errorMessage ?? '',
        accessibilityWarning: e?.accessibilityWarning ?? false,
        url: `/desktop/${encodeURIComponent(m.id)}/`,
      }
    })
  }

  private getOrCreateEntry(m: DesktopMachine, readOnly: boolean): SidecarEntry {
    const existing = this.entries.get(m.id)
    if (existing) {
      existing.target = m.target
      existing.title = `${m.name} — Reflex`
      return existing
    }
    const entry: SidecarEntry = {
      machineId: m.id,
      local: m.local,
      target: m.target,
      title: `${m.name} — Reflex`,
      state: {...EMPTY_VOXL_LIFECYCLE},
      port: 0,
      secret: '',
      readOnly,
      proc: null,
      stdin: null,
      startingPromise: null,
      stderrTail: '',
      errorCode: '',
      errorMessage: '',
      accessibilityWarning: false,
      startedAt: 0,
      lastActivityAt: Date.now(),
    }
    this.entries.set(m.id, entry)
    return entry
  }

  async ensureStarted(rawMachine: string, opts: {readOnly?: boolean; resetBackoff?: boolean} = {}): Promise<StartResult> {
    const id = normalizeMachineId(rawMachine)
    if (!id) return {ok: false, code: 'start_failed', error: 'Invalid machine name'}
    const machines = await this.discoverMachines()
    const machine = machines.find((m) => m.id === id)
    if (!machine) return {ok: false, code: 'start_failed', error: `Unknown machine: ${id}`}
    if (!machine.local && !machine.online) {
      return {ok: false, code: 'ssh_failed', error: `${machine.name} is currently offline or disconnected.`}
    }

    const wantReadOnly = Boolean(opts.readOnly)
    const entry = this.getOrCreateEntry(machine, wantReadOnly)

    // If mode changed (read-only <-> interactive) while running, restart cleanly.
    if (entry.state.phase === 'running' && entry.readOnly !== wantReadOnly && opts.readOnly !== undefined) {
      this.stop(id)
    }

    if (entry.state.phase === 'running' && entry.port > 0 && entry.secret) {
      entry.state = stepVoxlLifecycle(entry.state, 'request_start')
      entry.lastActivityAt = Date.now()
      return {ok: true, port: entry.port, secret: entry.secret}
    }

    if (entry.startingPromise) return entry.startingPromise

    if (entry.state.phase === 'backoff') {
      if (opts.resetBackoff) {
        entry.state = stepVoxlLifecycle(entry.state, 'reset_backoff')
      } else {
        return {
          ok: false,
          code: entry.errorCode || 'backoff',
          error: entry.errorMessage || 'voxl exited repeatedly; check Screen Recording permission or wake the display and retry.',
        }
      }
    }

    entry.readOnly = wantReadOnly
    entry.startingPromise = this.launchSidecar(entry).finally(() => {
      entry.startingPromise = null
    })
    return entry.startingPromise
  }

  private async launchSidecar(entry: SidecarEntry): Promise<StartResult> {
    entry.stderrTail = ''
    entry.errorCode = ''
    entry.errorMessage = ''
    entry.accessibilityWarning = false

    let localPort: number
    try {
      localPort = await pickFreeLoopbackPort()
    } catch (err) {
      return {ok: false, code: 'start_failed', error: String((err as Error)?.message ?? err)}
    }

    const secret = randomSecret()
    entry.state = stepVoxlLifecycle(entry.state, 'request_start')
    entry.port = localPort
    entry.secret = secret
    entry.startedAt = Date.now()
    entry.lastActivityAt = Date.now()

    let proc: ReturnType<typeof Bun.spawn>
    if (entry.local) {
      const bin = findVoxlBinary(this.cfg.home)
      if (!bin) {
        this.cleanupEntryProcess(entry, 'not_installed', 'voxl is not installed on this Mac (brew install x264 opus pkgconf esbuild && cargo install voxl-server).')
        return {ok: false, code: 'not_installed', error: entry.errorMessage}
      }
      const args = [
        bin,
        '--addr=127.0.0.1',
        `--port=${localPort}`,
        '--allowed-hosts=127.0.0.1,localhost',
        `--title=${entry.title}`,
        ...(entry.readOnly ? ['--read-only'] : []),
      ]
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined) env[k] = v
      }
      env.VOXL_PASSWORD = secret
      try {
        proc = Bun.spawn(args, {stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env})
      } catch (err) {
        this.cleanupEntryProcess(entry, 'start_failed', `Failed to start voxl: ${String((err as Error)?.message ?? err)}`)
        return {ok: false, code: 'start_failed', error: entry.errorMessage}
      }
      entry.stdin = null
    } else {
      const remotePort = pickRemotePort()
      const remoteCmd = `sh -c ${shSingleQuote(REMOTE_VOXL_LAUNCHER)} reflex-voxl ${remotePort} ${shSingleQuote(entry.title)} ${entry.readOnly ? '1' : '0'}`
      const args = [
        '/usr/bin/ssh',
        '-o',
        'BatchMode=yes',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=3',
        '-o',
        'ConnectTimeout=12',
        '-o',
        'ControlMaster=no',
        '-o',
        'ControlPath=none',
        '-L',
        `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
        entry.target,
        '--',
        remoteCmd,
      ]
      try {
        proc = Bun.spawn(args, {stdin: 'pipe', stdout: 'pipe', stderr: 'pipe'})
      } catch (err) {
        this.cleanupEntryProcess(entry, 'ssh_failed', `Failed to launch SSH tunnel: ${String((err as Error)?.message ?? err)}`)
        return {ok: false, code: 'ssh_failed', error: entry.errorMessage}
      }
      const sink = proc.stdin as import('bun').FileSink
      entry.stdin = sink
      try {
        // Send VOXL_PASSWORD on line 1, keeping stdin open so EOF stops remote voxl.
        sink.write(secret + '\n')
        await sink.flush()
      } catch (err) {
        this.cleanupEntryProcess(entry, 'ssh_failed', `SSH tunnel closed before auth: ${String((err as Error)?.message ?? err)}`)
        return {ok: false, code: 'ssh_failed', error: entry.errorMessage}
      }
    }

    entry.proc = proc
    this.drainLogs(entry, proc, proc.stderr as ReadableStream<Uint8Array>)
    this.drainLogs(entry, proc, proc.stdout as ReadableStream<Uint8Array>)

    void proc.exited.then((code) => {
      if (entry.proc !== proc) return
      entry.proc = null
      entry.stdin = null
      const diag = classifyStderr(entry.stderrTail)
      entry.accessibilityWarning = diag.accessibilityWarning
      if (entry.state.phase === 'starting' || entry.state.phase === 'running') {
        entry.state = stepVoxlLifecycle(entry.state, 'process_exit')
        entry.port = 0
        entry.secret = ''
        if (diag.code) {
          entry.errorCode = diag.code
          entry.errorMessage = diag.message
        } else if (entry.state.phase === 'backoff') {
          entry.errorCode = 'backoff'
          entry.errorMessage = `voxl exited repeatedly (last exit ${code}).`
        } else {
          entry.errorCode = 'display_asleep'
          entry.errorMessage = `voxl exited (status ${code}; display may have gone to sleep).`
        }
        if (!entry.local && diag.code === 'not_installed') {
          this.remoteProbeCache.set(entry.machineId, {checkedAt: Date.now(), installed: false, version: '', os: 'macos', model: ''})
        }
      }
    })

    // Poll /healthz on 127.0.0.1:<localPort> until ready (allows display wake up to 15s).
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (entry.proc !== proc) {
        const diag = classifyStderr(entry.stderrTail)
        const code = diag.code || entry.errorCode || 'start_failed'
        const msg = diag.message || entry.errorMessage || 'voxl exited during startup.'
        return {ok: false, code, error: msg}
      }
      try {
        const res = await fetch(`http://127.0.0.1:${localPort}/healthz`, {signal: AbortSignal.timeout(700)})
        if (res.ok) {
          if (entry.proc !== proc) break
          entry.state = stepVoxlLifecycle(entry.state, 'healthy')
          const diag = classifyStderr(entry.stderrTail)
          entry.accessibilityWarning = diag.accessibilityWarning
          if (!entry.local) {
            this.remoteProbeCache.set(entry.machineId, {checkedAt: Date.now(), installed: true, version: '', os: 'macos', model: ''})
          }
          return {ok: true, port: localPort, secret}
        }
      } catch {
        // still starting / waking display / establishing SSH forward
      }
      await Host.sleep(150)
    }

    const diag = classifyStderr(entry.stderrTail)
    const code = diag.code || 'start_failed'
    const msg = diag.message || 'Timed out waiting for voxl to become ready on loopback.'
    this.stop(entry.machineId)
    entry.errorCode = code
    entry.errorMessage = msg
    return {ok: false, code, error: msg}
  }

  private drainLogs(entry: SidecarEntry, proc: ReturnType<typeof Bun.spawn>, stream: ReadableStream<Uint8Array>) {
    const reader = stream.getReader()
    void (async () => {
      try {
        for (;;) {
          const {value, done} = await reader.read()
          if (done || !value) break
          if (entry.proc !== proc) continue
          const text = new TextDecoder().decode(value)
          entry.stderrTail = (entry.stderrTail + text).slice(-6144)
          if (/Accessibility permission is missing/i.test(text)) {
            entry.accessibilityWarning = true
          }
        }
      } catch {
        // stream closed
      }
    })()
  }

  private cleanupEntryProcess(entry: SidecarEntry, code: DesktopErrorCode, message: string) {
    this.killProcess(entry)
    entry.state = stepVoxlLifecycle(entry.state, 'stop')
    entry.port = 0
    entry.secret = ''
    entry.errorCode = code
    entry.errorMessage = message
  }

  private killProcess(entry: SidecarEntry) {
    const proc = entry.proc
    const stdin = entry.stdin
    entry.proc = null
    entry.stdin = null
    if (stdin) {
      try {
        void stdin.end()
      } catch {}
    }
    if (proc) {
      try {
        proc.kill('SIGTERM')
      } catch {}
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL')
        } catch {}
      }, 2000)
      timer.unref?.()
    }
  }

  stop(rawMachine: string): boolean {
    const id = normalizeMachineId(rawMachine)
    if (!id) return false
    const entry = this.entries.get(id)
    if (!entry) return false
    this.killProcess(entry)
    entry.state = stepVoxlLifecycle(entry.state, 'stop')
    entry.port = 0
    entry.secret = ''
    return true
  }

  private onIdleTick() {
    for (const entry of this.entries.values()) {
      const prev = entry.state.phase
      entry.state = stepVoxlLifecycle(entry.state, 'idle_tick')
      if (prev === 'running' && entry.state.phase === 'stopped') {
        this.killProcess(entry)
        entry.port = 0
        entry.secret = ''
      }
    }
  }

  getRunningUpstream(rawMachine: string): {machineId: string; port: number; secret: string} | null {
    const id = normalizeMachineId(rawMachine)
    if (!id) return null
    const entry = this.entries.get(id)
    if (!entry || entry.state.phase !== 'running' || entry.port <= 0 || !entry.secret) return null
    return {machineId: id, port: entry.port, secret: entry.secret}
  }

  // Authenticated HTTP reverse proxy for /desktop/<machine>/<subpath>.
  async proxyHttp(
    req: Request,
    rawMachine: string,
    subpath: string,
    auth: {authenticated: boolean; cookieAuth: boolean; sameOrigin: boolean},
  ): Promise<Response> {
    const id = normalizeMachineId(rawMachine)
    if (!id) return new Response('Invalid desktop machine', {status: 400})

    // Ensure voxl is running on demand when loading the page or an endpoint.
    const started = await this.ensureStarted(id, {resetBackoff: subpath === '/' || subpath === '/index.html'})
    if (!started.ok) {
      if (subpath === '/' || subpath === '/index.html') {
        return new Response(errorHtml(id, started.code, started.error), {
          status: 503,
          headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'},
        })
      }
      return Response.json({ok: false, code: started.code, error: started.error}, {status: 503})
    }

    const allowed = canProxyDesktopRequest({
      authenticated: auth.authenticated,
      cookieAuth: auth.cookieAuth,
      sameOrigin: auth.sameOrigin,
      machineValid: Boolean(id),
      hasPerLaunchSecret: started.secret.length > 0,
      loopbackUpstream: started.port > 0,
    })
    if (!allowed) return new Response('Forbidden', {status: 403})

    const entry = this.entries.get(id)
    if (entry) entry.lastActivityAt = Date.now()

    const url = new URL(req.url)
    // Strip Reflex's own ?t= if present, never leaking Reflex's token to voxl.
    url.searchParams.delete('t')
    const qs = url.searchParams.toString()
    const upstreamUrl = `http://127.0.0.1:${started.port}${subpath}${qs ? '?' + qs : ''}`

    const headers = new Headers()
    for (const [k, v] of req.headers.entries()) {
      const lk = k.toLowerCase()
      if (
        lk === 'host' ||
        lk === 'authorization' ||
        lk === 'cookie' ||
        lk === 'origin' ||
        lk === 'referer' ||
        lk === 'x-reflex-token' ||
        lk === 'connection' ||
        lk === 'keep-alive' ||
        lk === 'transfer-encoding' ||
        lk === 'upgrade'
      ) {
        continue
      }
      headers.set(k, v)
    }
    headers.set('host', `127.0.0.1:${started.port}`)
    headers.set('authorization', `Bearer ${started.secret}`)

    try {
      const upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
        redirect: 'manual',
      })
      const respHeaders = new Headers()
      for (const [k, v] of upstream.headers.entries()) {
        const lk = k.toLowerCase()
        // Never leak upstream Basic Auth challenge or mismatched hop-by-hop headers.
        if (lk === 'www-authenticate' || lk === 'transfer-encoding' || lk === 'connection') continue
        respHeaders.set(k, v)
      }
      if (!respHeaders.has('cache-control')) respHeaders.set('cache-control', 'no-store')
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      })
    } catch (err) {
      return new Response(
        subpath === '/' ? errorHtml(id, 'start_failed', `Upstream voxl unreachable: ${String((err as Error)?.message ?? err)}`) : 'Bad Gateway',
        {status: 502, headers: {'content-type': subpath === '/' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8'}},
      )
    }
  }

  // Open upstream WebSocket to 127.0.0.1:<port>/ws with Authorization: Bearer <VOXL_PASSWORD>.
  async attachWebSocket(
    clientWs: ServerWebSocket<unknown>,
    rawMachine: string,
    auth: {authenticated: boolean; cookieAuth: boolean; sameOrigin: boolean},
  ): Promise<VoxlWsBridge | null> {
    const id = normalizeMachineId(rawMachine)
    if (!id) {
      clientWs.close(1008, 'invalid machine')
      return null
    }
    const started = await this.ensureStarted(id)
    if (!started.ok) {
      clientWs.close(1011, started.error.slice(0, 120))
      return null
    }
    const allowed = canProxyDesktopRequest({
      authenticated: auth.authenticated,
      cookieAuth: auth.cookieAuth,
      sameOrigin: auth.sameOrigin,
      machineValid: Boolean(id),
      hasPerLaunchSecret: started.secret.length > 0,
      loopbackUpstream: started.port > 0,
    })
    if (!allowed) {
      clientWs.close(1008, 'forbidden')
      return null
    }

    const entry = this.entries.get(id)
    if (entry) {
      entry.state = stepVoxlLifecycle(entry.state, 'viewer_join')
      entry.lastActivityAt = Date.now()
    }

    const bridge: VoxlWsBridge = {
      machineId: id,
      upstream: null,
      queued: [],
      closed: false,
    }

    // Bun's WebSocket constructor accepts custom headers on server side.
    const WsCtor = WebSocket as unknown as new (url: string, opts: {headers: Record<string, string>}) => WebSocket
    const upstream = new WsCtor(`ws://127.0.0.1:${started.port}/ws`, {
      headers: {
        Authorization: `Bearer ${started.secret}`,
        Host: `127.0.0.1:${started.port}`,
      },
    })
    upstream.binaryType = 'arraybuffer'
    bridge.upstream = upstream

    upstream.addEventListener('open', () => {
      if (bridge.closed) {
        try {
          upstream.close()
        } catch {}
        return
      }
      const pending = bridge.queued
      bridge.queued = []
      for (const msg of pending) {
        try {
          upstream.send(msg)
        } catch {}
      }
    })

    upstream.addEventListener('message', (ev) => {
      if (bridge.closed) return
      if (entry) entry.lastActivityAt = Date.now()
      try {
        if (typeof ev.data === 'string') clientWs.sendText(ev.data)
        else if (ev.data instanceof ArrayBuffer) clientWs.sendBinary(new Uint8Array(ev.data))
        else if (ArrayBuffer.isView(ev.data)) clientWs.sendBinary(new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength))
      } catch {
        this.closeWebSocket(bridge)
      }
    })

    upstream.addEventListener('close', (ev) => {
      if (!bridge.closed) {
        this.closeWebSocket(bridge)
        try {
          clientWs.close(ev.code >= 1000 && ev.code < 5000 ? ev.code : 1000, ev.reason || '')
        } catch {}
      }
    })

    upstream.addEventListener('error', () => {
      if (!bridge.closed) {
        this.closeWebSocket(bridge)
        try {
          clientWs.close(1011, 'upstream error')
        } catch {}
      }
    })

    return bridge
  }

  forwardClientWsMessage(bridge: VoxlWsBridge, msg: string | Buffer | Uint8Array) {
    if (bridge.closed || !bridge.upstream) return
    const entry = this.entries.get(bridge.machineId)
    if (entry) entry.lastActivityAt = Date.now()
    const payload = typeof msg === 'string' ? msg : msg instanceof Uint8Array ? msg : new Uint8Array(msg)
    if (bridge.upstream.readyState === WebSocket.OPEN) {
      try {
        bridge.upstream.send(payload)
      } catch {
        this.closeWebSocket(bridge)
      }
    } else if (bridge.upstream.readyState === WebSocket.CONNECTING && bridge.queued.length < 256) {
      bridge.queued.push(payload)
    }
  }

  closeWebSocket(bridge: VoxlWsBridge) {
    if (bridge.closed) return
    bridge.closed = true
    bridge.queued = []
    if (bridge.upstream) {
      try {
        bridge.upstream.close()
      } catch {}
      bridge.upstream = null
    }
    const entry = this.entries.get(bridge.machineId)
    if (entry) {
      entry.state = stepVoxlLifecycle(entry.state, 'viewer_leave')
      entry.lastActivityAt = Date.now()
    }
  }

  async stats(rawMachine: string): Promise<Record<string, unknown>> {
    const up = this.getRunningUpstream(rawMachine)
    if (!up) return {ok: false, error: 'not running'}
    try {
      const res = await fetch(`http://127.0.0.1:${up.port}/stats`, {
        headers: {Authorization: `Bearer ${up.secret}`, Host: `127.0.0.1:${up.port}`},
        signal: AbortSignal.timeout(2000),
      })
      if (!res.ok) return {ok: false, error: `HTTP ${res.status}`}
      const data = (await res.json()) as Record<string, unknown>
      return {ok: true, stats: data}
    } catch (err) {
      return {ok: false, error: String((err as Error)?.message ?? err)}
    }
  }

  async openPermissions(rawMachine: string, pane: 'screen' | 'accessibility'): Promise<{ok: boolean; message: string}> {
    const id = normalizeMachineId(rawMachine)
    if (!id) return {ok: false, message: 'Invalid machine'}
    const prefUrl =
      pane === 'accessibility'
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    if (id === LOCAL_DESKTOP_ID) {
      const r = await Host.run('/usr/bin/open', [prefUrl], '', 4096, 5000)
      return {ok: r.ok && r.v.status === 0, message: r.ok && r.v.status === 0 ? 'Opened System Settings on this Mac.' : 'Could not open System Settings.'}
    }
    const machines = await this.discoverMachines()
    const m = machines.find((x) => x.id === id)
    if (!m || !m.target) return {ok: false, message: `Unknown machine: ${id}`}
    const r = await Host.run(
      '/usr/bin/ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', m.target, '--', `open ${shSingleQuote(prefUrl)}`],
      '',
      4096,
      12_000,
    )
    return {ok: r.ok && r.v.status === 0, message: r.ok && r.v.status === 0 ? `Opened System Settings on ${m.name}.` : `Could not reach ${m.name} over SSH.`}
  }
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]!))
}

function errorHtml(machineId: string, code: DesktopErrorCode, message: string): string {
  const title =
    code === 'not_installed'
      ? `Install voxl on ${machineId}`
      : code === 'screen_recording_denied'
        ? 'Screen Recording Permission Needed'
        : code === 'display_asleep'
          ? 'Display Asleep'
          : 'Desktop Stream Unavailable'
  const cmd = code === 'not_installed' ? '<pre>brew install x264 opus pkgconf esbuild\ncargo install voxl-server</pre>' : ''
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)} — Reflex</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: #0c0c0d; color: #ededef; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; }
  .card { max-width: 460px; width: 100%; background: #171719; border: 1px solid rgba(255,255,255,.09); border-radius: 20px; padding: 24px; }
  h1 { margin: 0 0 8px; font-size: 19px; letter-spacing: -.015em; }
  p { margin: 0 0 16px; color: rgba(237,237,239,.68); font-size: 14px; }
  pre { margin: 0 0 16px; padding: 12px 14px; border-radius: 12px; background: #0c0c0d; border: 1px solid rgba(255,255,255,.08); font: 12.5px/1.5 ui-monospace, "SF Mono", Menlo, monospace; overflow-x: auto; color: #c0caf5; }
  .row { display: flex; gap: 10px; }
  a, button { flex: 1; height: 42px; border-radius: 12px; border: 0; font: 600 14px/1 inherit; cursor: pointer; display: grid; place-items: center; text-decoration: none; }
  .primary { background: #ededef; color: #0c0c0d; }
  .ghost { background: rgba(255,255,255,.08); color: #ededef; }
</style></head><body>
  <div class="card">
    <h1>${escHtml(title)}</h1>
    <p>${escHtml(message)}</p>
    ${cmd}
    <div class="row">
      <button class="primary" onclick="location.reload()">Retry</button>
      <a class="ghost" href="/">Back to Reflex</a>
    </div>
  </div>
</body></html>`
}
