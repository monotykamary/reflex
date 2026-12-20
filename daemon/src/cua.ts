// Computer use is a local CLI service. The authenticated Desktops API can
// approve, pause or end a lease, but cannot submit any driver operations.
import {admit} from './cua-policy.ts'
import {randomUUID} from 'node:crypto'
import {chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs'
import {createConnection, createServer, type Server, type Socket} from 'node:net'
import {join} from 'node:path'
import {run} from './host.ts'
import {buildRemoteSshSpec, LOCAL_DESKTOP_ID, parseInstaboxTarget, type DesktopMachine} from './voxl.ts'

type Args = Record<string, unknown>
type Reply = {ok: boolean; result?: unknown; error?: string; detail?: unknown}
const fail = (error: string): Reply => ({ok: false, error})
const success = (result: unknown): Reply => ({ok: true, result})
const maxResponse = 16 * 1024 * 1024
const safeName = /^[a-zA-Z0-9_.@:/-]{1,128}$/
const reads = new Set(['list_windows', 'list_apps', 'get_window_state', 'get_desktop_state', 'check_permissions'])
const liveTools = new Set(['apps', 'computer'])
const tools = new Set((
  'apps computer list_apps list_windows get_window_state get_accessibility_tree get_desktop_state check_permissions get_guide ' +
  'get_screen_size get_cursor_position get_browser_state get_agent_cursor_state verify_state zoom ' +
  'click double_click right_click drag scroll move_cursor type_text set_value hotkey press_key invoke_menu ' +
  'launch_app bring_to_front set_window_frame browser_click browser_type browser_select browser_navigate ' +
  'browser_dialog browser_pointer run_steps run_script'
).split(' '))

function isReadOnlyCall(name: string, args: Args): boolean {
  if (name === 'apps') return Object.keys(args).every(key => key === 'select')
  if (name === 'computer') return Object.keys(args).every(key =>
    ['stop', 'window', 'query', 'image_only', 'replay', 'wait_for', 'wait_ms'].includes(key))
  return reads.has(name) && Object.keys(args).every(key =>
    ['app', 'pid', 'window_id', 'query', 'include_screenshot', 'include_accessibility_tree',
      'max_elements', 'max_depth', 'max_image_dimension', 'prompt'].includes(key))
}

// Do not let an untrusted client supply driver options, local output files,
// permission changes or a session belonging to a different controller.
function checkTree(value: unknown, depth = 0): boolean {
  if (depth > 24) return false
  if (!value || typeof value !== 'object') return true
  return Object.entries(value).every(([key, child]) =>
    !['__proto__', 'constructor', 'prototype', 'session', 'screenshot_out_file', 'debug_image_out'].includes(key) &&
    (key !== 'tool' || tools.has(String(child))) && checkTree(child, depth + 1))
}

export interface Driver {
  call(tool: string, args: Args): Promise<Reply>
  close(): void
}

// One process per lease. Values (including scripts and text) only travel
// through stdin. No shell interpolation and no retry of ambiguous actions.
export class DriverPipe implements Driver {
  private proc
  private pending?: (response: Reply) => void
  private closed = false

  constructor(command: string[]) {
    this.proc = Bun.spawn(command, {stdin: 'pipe', stdout: 'pipe', stderr: 'ignore'})
    void this.receive()
  }

  private async receive() {
    let parts: Buffer[] = []
    let size = 0
    try {
      for await (const chunk of this.proc.stdout) {
        size += chunk.length
        if (size > maxResponse) break
        parts.push(Buffer.from(chunk))
        if (chunk[chunk.length - 1] !== 10) continue
        const response = JSON.parse(Buffer.concat(parts).toString('utf8'))
        parts = []
        size = 0
        if (!this.pending || typeof response?.ok !== 'boolean') break
        this.pending(response)
      }
    } catch {} finally {
      this.close()
    }
  }

  call(tool: string, args: Args): Promise<Reply> {
    if (this.closed || this.pending) return Promise.resolve(fail('Computer use worker unavailable. Release and request again.'))
    return new Promise(resolve => {
      const deadline = setTimeout(() => this.close(), 225_000)
      this.pending = response => {
        clearTimeout(deadline)
        this.pending = undefined
        resolve(response)
      }
      try {
        this.proc.stdin.write(JSON.stringify({tool, args}) + '\n')
        void Promise.resolve(this.proc.stdin.flush()).catch(() => this.close())
      } catch { this.close() }
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.pending?.(fail('Worker stopped or connection lost. Check the desktop before retrying.'))
    try { void Promise.resolve(this.proc.stdin.end()).catch(() => {}) } catch {}
    const proc = this.proc
    // EOF tells the worker to stop the daemon, including an in-flight script.
    const timer = setTimeout(() => { if (proc.exitCode === null) proc.kill() }, 3000)
    timer.unref()
    void proc.exited.then(() => clearTimeout(timer))
  }
}

// Persistent packed_mcp_stream channel over the signed Mac daemon socket so
// ScreenCaptureKit watches the selected app live across turns until lease end.
export class PackedLiveChannel {
  private sock?: Socket
  private ready?: Promise<void>
  private buf = Buffer.alloc(0)
  private waiter?: (msg: Args) => void
  private failWaiter?: (err: Error) => void
  private nextId = 1
  private closed = false

  constructor(private socketPath: string, private foreground: boolean) {}

  private connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('Live driver closed'))
    if (this.ready) return this.ready
    this.ready = (async () => {
      const sock = await new Promise<Socket>((resolve, reject) => {
        const s = createConnection(this.socketPath)
        s.once('connect', () => resolve(s))
        s.once('error', reject)
      })
      if (this.closed) { sock.destroy(); throw new Error('Live driver closed') }
      this.sock = sock
      sock.on('data', chunk => {
        this.buf = Buffer.concat([this.buf, Buffer.from(chunk)])
        if (this.buf.length > maxResponse) { this.close(); return }
        while (true) {
          const nl = this.buf.indexOf(10)
          if (nl < 0) break
          const line = this.buf.subarray(0, nl).toString('utf8')
          this.buf = this.buf.subarray(nl + 1)
          if (!line.trim()) continue
          try {
            const msg = JSON.parse(line) as Args
            // An event and its request's reply can arrive in the same read.
            // Leave the waiter installed until its matching response arrives.
            this.waiter?.(msg)
          } catch { this.close(); return }
        }
      })
      sock.on('close', () => this.sock === sock && this.reset('Live driver disconnected. Check the desktop before retrying.'))
      sock.on('error', () => this.sock === sock && this.reset('Live driver connection error.'))
      this.write({method: 'packed_mcp_stream', args: {foreground: this.foreground}})
      const ack = await this.nextMessage(15_000)
      if (ack.ok !== true) throw new Error(String(ack.error || 'packed_mcp_stream unavailable'))
      const initId = this.nextId++
      this.write({
        jsonrpc: '2.0', id: initId, method: 'initialize',
        params: {protocolVersion: '2024-11-05', capabilities: {}, clientInfo: {name: 'reflex', version: '0.81.1'}},
      })
      const init = await this.nextMessage(15_000, initId)
      if (init.error) throw new Error(String((init.error as Args).message || 'Live MCP initialize failed'))
      this.write({jsonrpc: '2.0', method: 'notifications/initialized'})
    })().catch(err => {
      this.reset(err instanceof Error ? err.message : 'Live driver unavailable')
      throw err
    })
    return this.ready
  }

  private write(obj: Args) {
    if (!this.sock || this.sock.destroyed) throw new Error('Live driver disconnected')
    this.sock.write(JSON.stringify(obj) + '\n')
  }

  private nextMessage(timeoutMs: number, id?: number): Promise<Args> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined
        this.failWaiter = undefined
        this.reset('Live driver call timed out')
        reject(new Error('Live driver call timed out'))
      }, timeoutMs)
      this.waiter = msg => {
        if (id !== undefined && msg.id !== id) return
        this.waiter = undefined
        this.failWaiter = undefined
        clearTimeout(timer)
        resolve(msg)
      }
      this.failWaiter = err => { clearTimeout(timer); reject(err) }
    })
  }

  async call(tool: string, args: Args): Promise<Reply> {
    try {
      await this.connect()
      const id = this.nextId++
      this.write({jsonrpc: '2.0', id, method: 'tools/call', params: {name: tool, arguments: args}})
      const msg = await this.nextMessage(130_000, id)
      if (msg.error) return {ok: false, error: 'Driver refused the call', detail: msg.error}
      const result = msg.result as Args | undefined
      return result && !result.isError ? success(result) : {ok: false, error: 'Driver refused the call', detail: result}
    } catch (err) {
      return fail(err instanceof Error ? err.message : 'Live driver disconnected. Check the desktop before retrying.')
    }
  }

  private reset(reason: string) {
    const failCb = this.failWaiter
    this.waiter = undefined
    this.failWaiter = undefined
    this.ready = undefined
    this.buf = Buffer.alloc(0)
    try { this.sock?.destroy() } catch {}
    this.sock = undefined
    failCb?.(new Error(reason))
  }

  close() {
    this.closed = true
    this.reset('Live driver closed')
  }
}

// The signed GUI app must parent the macOS server for TCC. Its private
// directory is also a lifetime signal. Each approval gets a fresh socket.
class MacDriver implements Driver {
  private readonly key = randomUUID()
  private readonly request: string
  private live?: PackedLiveChannel
  private closed = false

  constructor(private dir: string, private binary: string, profile: boolean, private foreground = false) {
    if (!dir) throw new Error('Start Reflex.app')
    this.request = join(dir, this.key + (profile ? '.profile.request' : '.request'))
    writeFileSync(this.request, '', {mode: 0o600, flag: 'wx'})
  }

  async call(tool: string, args: Args): Promise<Reply> {
    const sock = join(this.dir, this.key + '.sock')
    for (let n = 0; n < 200 && !this.closed && !existsSync(sock); n++) {
      if (existsSync(this.request + '.error')) return fail('Check Reflex Accessibility and Screen Recording in System Settings. Release and request again.')
      await Bun.sleep(50)
    }
    if (this.closed || !existsSync(sock)) return fail('Desktop driver unavailable. Release and request again.')
    if (liveTools.has(tool)) {
      this.live ??= new PackedLiveChannel(sock, this.foreground)
      return this.live.call(tool, args)
    }
    const p = Bun.spawn([this.binary, 'call', '--socket', sock, tool], {
      env: {HOME: process.env.HOME, CUA_DRIVER_EMBEDDED: '1', CUA_DRIVER_RS_HOME: this.dir, DO_NOT_TRACK: '1'},
      stdin: new Blob([JSON.stringify(args)]), stdout: 'pipe', stderr: 'ignore',
    })
    const timer = setTimeout(() => p.kill(), 130000)
    try {
      const out = await new Response(p.stdout).text()
      if (out.length > maxResponse) return fail('Driver response too large')
      const data = JSON.parse(out)
      return (await p.exited) === 0 && !data?.isError ? success(data) : {ok: false, error: 'Driver refused the call', detail: data}
    } catch {
      return fail('Driver disconnected. Check the desktop before retrying.')
    } finally { clearTimeout(timer) }
  }

  close() {
    this.closed = true
    this.live?.close()
    this.live = undefined
    try { unlinkSync(this.request) } catch {}
    try { unlinkSync(this.request + '.error') } catch {}
  }
}

export function openDriver(machine: DesktopMachine, id: string, home: string, scripts: string, profile = false, observe = false, foreground = false): Driver {
  const worker = join(scripts, 'cua-worker.py')
  if (machine.local && process.platform === 'darwin') {
    return new MacDriver(process.env.REFLEX_CUA_DIR || '', join(scripts, '..', 'cua-driver'), profile, foreground)
  }
  const workerFlags = [...(profile ? ['profile'] : []), ...(foreground ? ['foreground'] : [])]
  if (machine.local) return new DriverPipe(['python3', '-I', '-u', worker, ...workerFlags])
  if (parseInstaboxTarget(machine.target)) {
    // The provisioner runs on the destination, including old snapshots.
    // Send only our bundled code in the fixed launcher, never user data.
    const source = readFileSync(worker).toString('base64')
    const suffix = workerFlags.length ? ' ' + workerFlags.join(' ') : ''
    const cmd = `python3 -I -u -c 'import base64;exec(base64.b64decode("${source}"))'${suffix}`
    const spec = buildRemoteSshSpec(home, machine.target, ['-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2'], cmd)
    if (!spec) throw new Error('Instabox is unavailable')
    return new DriverPipe([spec.bin, ...spec.args])
  }
  // The other Mac must grant its own lease. Its GUI daemon owns the TCC
  // chain. Never launch a Mac driver in an SSH login or grant from here.
  const send = async (op: string, tool?: string, args?: Args): Promise<Reply> => {
    const body = JSON.stringify({op, tool, args, owner: id, pane: '', existingProfile: profile, observe, foreground}) + '\n'
    const result = await run('hc', ['exec', '--on', machine.id, '-i', '--timeout', '245', '--', 'python3', '-I',
      '/Applications/Reflex.app/Contents/Resources/scripts/reflex-cua.py', '_peer'], body, maxResponse, 250_000)
    if (!result.ok || result.v.status !== 0) return fail('Peer unavailable. Check Reflex on the target Mac before retrying.')
    try { return JSON.parse(result.v.out) } catch { return fail('Invalid response from target Mac') }
  }
  let closed = false
  return {
    call: async (tool, args) => {
      if (profile || observe || foreground) {
        const approval = await send('request')
        if (!approval.ok || (approval.result as Args)?.state !== 'active') return fail('Desktop access is unavailable or paused on the target Mac.')
      }
      if (closed) return fail('Controller revoked')
      return send('call', tool, args)
    },
    close: () => { closed = true; void send('release') },
  }
}

interface Lease {
  id: string
  owner: string
  origin: string
  pane: string
  state: 'pending' | 'active' | 'paused'
  target: string
  existingProfile: boolean
  observe: boolean
  foreground: boolean
  last: number
  tool: string
  busy: boolean
  window?: {pid: number; window_id: number}
  driver?: Driver
}
interface Host {
  machines: () => Promise<DesktopMachine[]>
  open: (machine: DesktopMachine, id: string, profile: boolean, observe: boolean, foreground?: boolean) => Driver
  allowed: (pane: string, machine: string, observe: boolean) => boolean
  audit: (pane: string, machine: string, tool: string, verdict: 'approve' | 'ask' | 'defer') => void
  notify: (pane: string, machine: string, message: string) => void
}

export class CuaBroker {
  // Stop must also stop a peer whose supervisor keeps sending calls.
  private stopped = new Map<string, string>()
  private expired = new Map<string, string>()
  private diagnostics = new Map<string, Driver>()
  private leases = new Map<string, Lease>()
  private server?: Server
  private timer?: ReturnType<typeof setInterval>
  private socket = ''
  private closed = false
  constructor(private host: Host) {}

  status(machine: string) {
    const lease = this.leases.get(machine)
    if (!lease) return undefined
    const {id, state, pane, origin, tool, busy} = lease
    return {id, state, observe: lease.observe, existingProfile: lease.existingProfile, foreground: lease.foreground, controller: [pane || origin, lease.owner].join(' · '), tool, busy}
  }

  readOnly(machine: string) {
    if (!this.leases.get(machine)?.observe) this.revoke(machine)
  }

  revokePane(pane: string) {
    for (const [machine, lease] of this.leases) if (lease.pane === pane) this.revoke(machine)
  }

  // One marker per lease keeps the menu bar live even when the Desktops
  // panel is closed. No identifiers for panes or commands are written here.
  private indicator(lease: Lease, remove = false) {
    const dir = process.env.REFLEX_CUA_DIR
    if (!dir) return
    for (const state of ['pending', 'active', 'paused']) {
      const path = join(dir, lease.id + '.' + state)
      try {
        if (!remove && state === lease.state) writeFileSync(path, '', {mode: 0o600})
        else if (existsSync(path)) unlinkSync(path)
      } catch {}
    }
  }

  private revoke(machine: string, pause = false) {
    const lease = this.leases.get(machine)
    if (!lease) return
    lease.driver?.close()
    lease.driver = undefined
    lease.window = undefined
    if (pause) {
      lease.state = 'paused'
      lease.last = Date.now()
    } else this.leases.delete(machine)
    this.indicator(lease, !pause)
  }

  control(machine: string, id: string, action: string): Reply {
    this.expire()
    const lease = this.leases.get(machine)
    if (!lease || lease.id !== id) return fail('Desktop request expired. Refresh Desktops.')
    if (action === 'stop') {
      this.stopped.set(machine, JSON.stringify([lease.origin, lease.pane, lease.owner]))
      this.revoke(machine)
    }
    else if (action === 'pause' && lease.state === 'active') this.revoke(machine, true)
    else if ((action === 'approve' && lease.state === 'pending') || (action === 'resume' && lease.state === 'paused')) {
      if (!this.host.allowed(lease.pane, machine, lease.observe)) return fail('Permission Guard or a read-only desktop blocks control')
      lease.state = 'active'
      this.indicator(lease)
      lease.last = Date.now()
    } else return fail('Desktop control state changed. Refresh Desktops.')
    this.host.audit(lease.pane, machine, action, action === 'stop' || action === 'pause' ? 'defer' : 'approve')
    return success(this.status(machine) ?? null)
  }

  expire(now = Date.now()) {
    for (const [machine, lease] of this.leases) {
      if (now - lease.last > (lease.state === 'pending' ? 120_000 : 300_000)) {
        this.expired.set(machine, JSON.stringify([lease.origin, lease.pane, lease.owner]))
        this.revoke(machine)
      }
    }
  }

  async request(raw: Args): Promise<Reply> {
    const {op, owner, tool, pane = '', origin = 'here'} = raw
    const machine = raw.machine === 'local' || raw.machine === 'here' ? LOCAL_DESKTOP_ID : raw.machine
    if (typeof machine !== 'string' || typeof owner !== 'string' || !safeName.test(owner) ||
        typeof origin !== 'string' || !safeName.test(origin) || typeof pane !== 'string' || (pane && !safeName.test(pane))) return fail('Invalid desktop identity')
    const source = origin === 'here' || !pane ? pane : origin + '/' + pane
    this.expire()
    if (op === 'release' || op === 'stop' || op === 'handoff') {
      const current = this.leases.get(machine)
      if (!current || current.owner !== owner || current.origin !== origin || current.pane !== source) return fail('No matching controller')
      if (op === 'handoff' && current.state !== 'active') return fail('Desktop is not active')
      this.revoke(machine, op === 'handoff')
      this.host.audit(source, machine, op, 'defer')
      if (op === 'handoff') this.host.notify(source, machine, 'Human takeover requested. Open Desktops, take control and resume when ready.')
      return success(op === 'handoff' ? 'paused' : 'released')
    }
    const machines = await this.host.machines()
    if (this.closed) return fail('Reflex is stopping')
    this.expire()
    if (op === 'ls') return success(machines.map(m => ({id: m.id, name: m.name, online: m.online, os: m.os, control: this.status(m.id)?.state ?? 'off'})))
    const destination = machines.find(m => m.id === machine)
    if (!destination || !destination.online) {
      this.revoke(machine)
      return fail('Unknown or offline desktop')
    }
    if (op === 'doctor') {
      if (this.leases.has(machine) || this.diagnostics.has(machine)) return fail('Desktop in use')
      if (!destination.local && !parseInstaboxTarget(destination.target)) return fail('Run doctor on the target Mac')
      // No caller-supplied driver inputs. No window enumeration, capture or input.
      const worker = this.host.open(destination, randomUUID(), false, true)
      this.diagnostics.set(machine, worker)
      try {
        const permissions = await worker.call('check_permissions', {prompt: false})
        if (!permissions.ok) return permissions
        const probe = await worker.call('run_script', {script: 'return 6 * 7', max_calls: 1, timeout_ms: 3000})
        if (!probe.ok) return probe
        return success({machine, permissions: permissions.result, probe: probe.result})
      } finally {
        worker.close()
        this.diagnostics.delete(machine)
      }
    }
    if (this.diagnostics.has(machine)) return fail('Desktop diagnostics in progress')
    if (op === 'status') {
      const current = this.leases.get(machine)
      if (!current) return success({machine, state: 'off'})
      if (current.owner !== owner || current.pane !== source || current.origin !== origin) return success({machine, state: 'occupied'})
      return success({machine, ...this.status(machine)})
    }
    const args = raw.args as Args
    if (op !== 'request' && (op !== 'call' || typeof tool !== 'string' || !tools.has(tool) || !args ||
      Array.isArray(args) || typeof args !== 'object' || !checkTree(args))) return fail('Unsupported computer use operation or arguments')
    const name = op === 'request' ? 'request' : String(tool)
    let lease = this.leases.get(machine)
    const observe = op === 'request' && raw.observe === true
    const foreground = op === 'request' && raw.foreground === true
    if (observe && raw.existingProfile) return fail('Profile access requires control')
    if (observe && foreground) return fail('Foreground delivery requires control')
    if (!this.host.allowed(source, machine, lease?.observe ?? observe)) {
      if (this.leases.get(machine)?.pane === source) this.revoke(machine)
      this.host.audit(source, machine, name, 'defer')
      return fail('Permission Guard or a read-only desktop blocks control')
    }
    if (lease && lease.target !== destination.target) {
      this.revoke(machine)
      return fail('Desktop changed. Request fresh access.')
    }
    if (!lease) {
      const controller = JSON.stringify([origin, source, owner])
      if (this.expired.get(machine) === controller && op !== 'request') return fail('Desktop session expired. Request fresh access.')
      if (this.stopped.get(machine) === controller) return fail('Desktop session stopped. Start a new session.')
      // Local and peer calls arrive over the user-only socket. The mailbox
      // relay sets origin itself. A sandbox may use its own desktop, but
      // moving from it to another machine still needs the supervisor.
      const trusted = origin === 'here' || origin === 'peer' || origin === '.' ||
        origin === machine || machines.some(m => m.id === origin && m.online && m.os === 'macos')
      lease = {
        id: randomUUID(), observe, existingProfile: op === 'request' && raw.existingProfile === true, foreground,
        origin, pane: source, owner, tool: name, target: destination.target, state: trusted ? 'active' : 'pending', last: Date.now(), busy: false,
      }
      if (this.expired.get(machine) === controller) this.expired.delete(machine)
      this.leases.set(machine, lease)
      this.indicator(lease)
      if (trusted) {
        this.host.audit(source, machine, lease.existingProfile ? 'request --existing-profile' : observe ? 'request --observe' : foreground ? 'request --foreground' : 'request', 'approve')
      } else {
        this.host.audit(source, machine, name, 'ask')
        const access = observe ? 'Screen observation' : lease.existingProfile ? 'Desktop control with signed-in Chromium profile' : foreground ? 'Foreground desktop control' : 'Desktop control'
        this.host.notify(source, machine, access + ' requested. Review the controller in Desktops.')
      }
    }
    if (lease.owner !== owner || lease.pane !== source || lease.origin !== origin) return fail('Another controller holds this desktop')
    if (op === 'request') {
      if (lease.observe !== observe || lease.existingProfile !== (raw.existingProfile === true) || lease.foreground !== foreground) return fail('Release first to request a different permission.')
      return success(this.status(machine))
    }
    const read = isReadOnlyCall(name, args)
    if (!admit({approved: lease.state === 'active', observing: lease.observe, read, used: Number(lease.busy), limit: 1}).allow) {
      if (lease.state !== 'active') return fail(`Desktop ${machine} is ${lease.state}. Review Desktops before retrying.`)
      return fail(lease.busy ? 'Another call is in progress' : 'This session has observation access only.')
    }
    if (name === 'check_permissions') {
      args.prompt = false
      if ('probe_direct_capture' in args) delete args.probe_direct_capture
    }
    if (['click', 'type_text', 'hotkey', 'press_key'].includes(name) && !args.target && !args.scope && !args.pid && !args.window_id) {
      if (!lease.window) return fail('Snapshot an exact window first or specify --pid and --window')
      Object.assign(args, lease.window)
    }
    lease.busy = true
    lease.tool = name
    lease.last = Date.now()
    this.host.audit(source, machine, name, 'approve')
    try {
      const driver = lease.driver ??= this.host.open(destination, lease.id, lease.existingProfile, lease.observe, lease.foreground)
      if (name === 'get_window_state') lease.window = undefined
      const answer = await driver.call(name, args)
      if (this.leases.get(machine) !== lease || driver !== lease.driver) return fail('Controller revoked')
      if (name === 'get_window_state' && answer.ok && Number.isInteger(args.pid) && Number.isInteger(args.window_id)) {
        lease.window = {pid: Number(args.pid), window_id: Number(args.window_id)}
      }
      return answer
    } catch {
      return fail('Could not start the driver. Check Reflex and the desktop session.')
    } finally {
      lease.busy = false
    }
  }

  async listen(data: string) {
    mkdirSync(data, {recursive: true, mode: 0o700})
    const path = join(data, 'cua.sock')
    if (existsSync(path)) {
      // A second app instance on another port must not steal a live broker.
      const stale = await new Promise<boolean>(resolve => {
        const probe = createConnection(path)
        probe.once('connect', () => { probe.destroy(); resolve(false) })
        probe.once('error', err => resolve((err as NodeJS.ErrnoException).code === 'ECONNREFUSED'))
        probe.setTimeout(1000, () => { probe.destroy(); resolve(false) })
      })
      if (!stale) throw new Error('Computer use socket is already in use')
      unlinkSync(path)
    }
    const server = createServer({allowHalfOpen: true}, socket => {
      let input = Buffer.alloc(0)
      let done = false
      socket.on('error', () => {})
      socket.setTimeout(5000, () => socket.destroy())
      socket.on('data', chunk => {
        if (done) return
        input = Buffer.concat([input, Buffer.from(chunk)])
        if (input.length > 131072) return socket.destroy()
        if (!input.includes(10)) return
        done = true
        socket.setTimeout(0)
        const send = (reply: Reply) => {
          const output = JSON.stringify(reply)
          socket.end((Buffer.byteLength(output) >= maxResponse ? JSON.stringify(fail('Driver response too large')) : output) + '\n')
        }
        try {
          void this.request(JSON.parse(input.toString())).then(send, () => send(fail('Computer use request failed')))
        } catch { send(fail('Invalid request')) }
      })
      socket.on('end', () => { if (!done) socket.destroy() })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(path, () => {
        this.socket = path
        this.server = server
        chmodSync(path, 0o600)
        this.timer = setInterval(() => this.expire(), 5000)
        this.timer.unref()
        resolve()
      })
    })
  }

  close() {
    this.closed = true
    clearInterval(this.timer)
    for (const worker of this.diagnostics.values()) worker.close()
    for (const id of this.leases.keys()) this.revoke(id)
    this.server?.close()
    if (this.socket && existsSync(this.socket)) unlinkSync(this.socket)
  }
}
