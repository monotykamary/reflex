// Framed streaming client for herdr-core (`hc connect`), mirroring CoreLink.swift.
//
// Protocol after `hello {framed: true}\n`:
//   [channel u32 LE][kind u8][len u32 LE][payload]
//   kind: 0=data, 1=credit, 2=close, 3=resize, 4=focus, 5=facts
// Channel 0 carries JSON-RPC 2.0 calls; each `terminal.attach` or
// `events.subscribe` opens a multiplexed channel on the same connection.

import {existsSync} from 'node:fs'
import {join} from 'node:path'

export const FRAME_DATA = 0
export const FRAME_CREDIT = 1
export const FRAME_CLOSE = 2
export const FRAME_RESIZE = 3
export const FRAME_FOCUS = 4
export const FRAME_FACTS = 5

type PendingCall = {
  resolve: (v: Record<string, unknown>) => void
  reject: (err: Error) => void
  opened?: (v: Record<string, unknown>) => void
  timer: ReturnType<typeof setTimeout>
  finished: boolean
}

export type CoreStreamHandlers = {
  onData: (bytes: Uint8Array) => void
  consume?: (bytes: Uint8Array, credit: () => void) => void
  onClose: (reason: string) => void
}

export class CoreChannel {
  channel = 0
  private buffered: Array<{kind: number; payload: Uint8Array}> = []
  private started = false
  private ended = false
  private creditBytes = 0
  private consume?: CoreStreamHandlers['consume']
  private onData?: (bytes: Uint8Array) => void
  private onClose?: (reason: string) => void

  constructor(private readonly client: CoreStreamClient) {}

  start(handlers: CoreStreamHandlers) {
    this.consume = handlers.consume
    this.onData = handlers.onData
    this.onClose = handlers.onClose
    this.started = true
    const queued = this.buffered
    this.buffered = []
    for (const f of queued) this.deliver(f.kind, f.payload)
  }

  /** @internal */
  _got(kind: number, payload: Uint8Array) {
    if (this.started) this.deliver(kind, payload)
    else this.buffered.push({kind, payload})
  }

  private deliver(kind: number, payload: Uint8Array) {
    try {
      this.deliverFrame(kind, payload)
    } catch {
      // A consumer belongs to one channel. Never unwind the shared reader.
      if (this.ended) return
      this.close()
      try { this.onClose?.('consumer failed') } catch {}
    }
  }

  private deliverFrame(kind: number, payload: Uint8Array) {
    if (this.ended) return
    if (kind === FRAME_DATA) {
      let credited = false
      const credit = () => {
        if (credited || this.ended || !payload.byteLength) return
        credited = true
        // One cumulative browser ACK can release hundreds of PTY reads.
        // Flush once per turn, without waiting for a minimum byte count.
        if (!this.creditBytes) queueMicrotask(() => {
          if (this.ended) return
          const buf = new Uint8Array(4)
          new DataView(buf.buffer).setUint32(0, this.creditBytes, true)
          this.creditBytes = 0
          this.send(FRAME_CREDIT, buf)
        })
        this.creditBytes += payload.byteLength
      }
      if (this.consume) this.consume(payload, credit)
      else {
        try { this.onData?.(payload) } finally { credit() }
      }
      return
    }
    if (kind === FRAME_CLOSE) {
      this.ended = true
      let reason = 'detached'
      try {
        const parsed = JSON.parse(new TextDecoder().decode(payload)) as {reason?: string}
        if (typeof parsed.reason === 'string' && parsed.reason) reason = parsed.reason
      } catch {
        // ignore
      }
      this.onClose?.(reason)
    }
  }

  private send(kind: number, payload: Uint8Array) {
    if (this.channel === 0 || this.ended) return false
    return this.client._send(this.channel, kind, payload)
  }

  write(data: Uint8Array | string) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
    return this.send(FRAME_DATA, bytes)
  }

  resize(cols: number, rows: number) {
    const buf = new Uint8Array(4)
    const dv = new DataView(buf.buffer)
    dv.setUint16(0, Math.max(1, Math.min(65535, Math.floor(cols))), true)
    dv.setUint16(2, Math.max(1, Math.min(65535, Math.floor(rows))), true)
    this.send(FRAME_RESIZE, buf)
  }

  focus(on: boolean) {
    this.send(FRAME_FOCUS, new Uint8Array([on ? 1 : 0]))
  }

  facts(display: Record<string, unknown>) {
    this.send(FRAME_FACTS, new TextEncoder().encode(JSON.stringify(display)))
  }

  close() {
    if (this.channel === 0 || this.ended) return
    const ch = this.channel
    this.ended = true
    this.client._send(ch, FRAME_CLOSE, new Uint8Array(0))
    this.client._forget(ch)
  }
}

export function findHcBinary(home: string): string | null {
  const override = process.env.REFLEX_TEST_HC
  if (override && existsSync(override)) return override
  const pathEnv = process.env.PATH ?? ''
  const dirs = [...pathEnv.split(':').filter(Boolean), join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
  for (const d of dirs) {
    for (const name of ['herdr-core', 'hc']) {
      const p = join(d, name)
      if (existsSync(p)) return p
    }
  }
  return null
}

export class CoreStreamClient {
  private proc: ReturnType<typeof Bun.spawn> | null = null
  private stdin: import('bun').FileSink | null = null
  private connecting: Promise<boolean> | null = null
  private nextId = 1
  private pending = new Map<number, PendingCall>()
  private channels = new Map<number, CoreChannel>()
  private early = new Map<number, Array<{kind: number; payload: Uint8Array}>>()
  private closedChannels = new Set<number>()

  constructor(
    private readonly socketPath: string,
    private readonly home: string,
  ) {}

  close() {
    const p = this.proc
    this.proc = null
    this.stdin = null
    if (p) {
      try {
        p.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
    this.failAll('closed')
  }

  private async ensureConnected(): Promise<boolean> {
    if (this.proc && this.stdin) return true
    if (this.connecting) return this.connecting
    this.connecting = this.connect().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async connect(): Promise<boolean> {
    const bin = findHcBinary(this.home)
    if (!bin) return false
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && k !== 'HC_TERMINAL_ID') env[k] = v
    }
    if (this.socketPath) env.HC_SOCKET = this.socketPath
    let proc: ReturnType<typeof Bun.spawn>
    try {
      proc = Bun.spawn([bin, 'connect'], {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'ignore',
        env,
      })
    } catch {
      return false
    }

    const stdin = proc.stdin as import('bun').FileSink
    const stdout = proc.stdout as ReadableStream<Uint8Array>
    const reader = stdout.getReader()

    // Send hello and wait for the single newline-delimited JSON response.
    try {
      stdin.write('{"jsonrpc":"2.0","id":0,"method":"hello","params":{"framed":true}}\n')
      await stdin.flush()
    } catch {
      try {
        proc.kill('SIGTERM')
      } catch {}
      return false
    }

    let leftover: Uint8Array = new Uint8Array(0)
    const helloOk = await new Promise<boolean>((resolve) => {
      let buf: Uint8Array = new Uint8Array(0)
      let done = false
      const finish = (ok: boolean) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(ok)
      }
      const timer = setTimeout(() => finish(false), 8000)
      const pump = async () => {
        try {
          for (;;) {
            const {value, done: eof} = await reader.read()
            if (eof || !value) return finish(false)
            buf = concatBytes(buf, value)
            const nl = buf.indexOf(0x0a)
            if (nl >= 0) {
              const line = new TextDecoder().decode(buf.subarray(0, nl))
              leftover = buf.subarray(nl + 1)
              try {
                const j = JSON.parse(line) as {result?: {framed?: boolean}}
                return finish(j?.result?.framed === true)
              } catch {
                return finish(false)
              }
            }
          }
        } catch {
          finish(false)
        }
      }
      void pump()
    })

    if (!helloOk) {
      try {
        reader.cancel()
        proc.kill('SIGTERM')
      } catch {}
      return false
    }

    this.proc = proc
    this.stdin = stdin
    void this.readLoop(proc, reader, leftover)
    return true
  }

  private async readLoop(
    proc: ReturnType<typeof Bun.spawn>,
    reader: {read(): Promise<{value?: Uint8Array; done: boolean}>},
    initial: Uint8Array,
  ) {
    // Accumulate split frames with amortized linear copying. Copy out
    // payloads before reusing the backing store for the next read.
    let buffer = new Uint8Array(Math.max(65536, initial.length))
    buffer.set(initial)
    let start = 0, end = initial.length
    try {
      for (;;) {
        while (end - start >= 9) {
          const dv = new DataView(buffer.buffer, start, 9)
          const channel = dv.getUint32(0, true)
          const kind = buffer[start + 4]!
          const len = dv.getUint32(5, true)
          if (end - start < 9 + len) break
          const payload = buffer.slice(start + 9, start + 9 + len)
          start += 9 + len
          if (channel === 0) {
            if (kind === FRAME_DATA) this.handleReply(payload)
          } else {
            this.handleChannelFrame(channel, kind, payload)
          }
        }
        const {value, done} = await reader.read()
        if (done || !value) break
        if (start === end) start = end = 0
        if (end + value.length > buffer.length) {
          const needed = end - start + value.length
          const next = needed <= buffer.length ? buffer : new Uint8Array(Math.max(needed, buffer.length * 2))
          next.set(buffer.subarray(start, end))
          buffer = next
          end -= start
          start = 0
        }
        buffer.set(value, end)
        end += value.length
      }
    } catch {
      // connection dropped
    } finally {
      if (this.proc === proc) {
        this.proc = null
        this.stdin = null
        try { proc.kill('SIGTERM') } catch {}
        this.failAll('lost')
      }
    }
  }

  private failAll(reason: string) {
    const calls = [...this.pending.values()]
    const chans = [...this.channels.values()]
    this.pending.clear()
    this.channels.clear()
    this.early.clear()
    this.closedChannels.clear()
    for (const c of calls) {
      if (c.finished) continue
      c.finished = true
      clearTimeout(c.timer)
      c.reject(new Error('herdr-core connection ' + reason))
    }
    const closePayload = new TextEncoder().encode(JSON.stringify({reason}))
    for (const ch of chans) ch._got(FRAME_CLOSE, closePayload)
  }

  private handleReply(payload: Uint8Array) {
    let msg: {id?: number; result?: Record<string, unknown>; error?: {message?: string; data?: {kind?: string}}}
    try {
      msg = JSON.parse(new TextDecoder().decode(payload)) as typeof msg
    } catch {
      return
    }
    if (typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (p.finished) {
      // Late reply opened a channel nobody listens to: close it cleanly.
      const ch = typeof msg.result?.channel === 'number' ? msg.result.channel : 0
      if (ch !== 0) {
        this._send(ch, FRAME_CLOSE, new Uint8Array(0))
        this._forget(ch)
      }
      return
    }
    p.finished = true
    if (msg.error) {
      const kind = msg.error.data?.kind ? msg.error.data.kind + ': ' : ''
      p.reject(new Error(kind + (msg.error.message ?? 'herdr-core error')))
    } else {
      const res = msg.result ?? {}
      p.opened?.(res)
      p.resolve(res)
    }
  }

  private handleChannelFrame(channel: number, kind: number, payload: Uint8Array) {
    const ch = this.channels.get(channel)
    if (!ch) {
      if (this.closedChannels.has(channel)) {
        if (kind === FRAME_CLOSE) this.closedChannels.delete(channel)
      } else {
        const list = this.early.get(channel) ?? []
        list.push({kind, payload})
        this.early.set(channel, list)
      }
      return
    }
    if (kind === FRAME_CLOSE) this.channels.delete(channel)
    ch._got(kind, payload)
  }

  /** @internal */
  _send(channel: number, kind: number, payload: Uint8Array) {
    if (!this.stdin) return false
    const frame = new Uint8Array(9 + payload.byteLength)
    const dv = new DataView(frame.buffer)
    dv.setUint32(0, channel >>> 0, true)
    frame[4] = kind & 0xff
    dv.setUint32(5, payload.byteLength >>> 0, true)
    frame.set(payload, 9)
    try {
      this.stdin.write(frame)
      void this.stdin.flush()
      return true
    } catch {
      return false // reader loop handles disconnect
    }
  }

  /** @internal */
  _forget(channel: number) {
    this.channels.delete(channel)
    this.early.delete(channel)
    this.closedChannels.add(channel)
  }

  async call(method: string, params: Record<string, unknown>, timeoutMs = 10000, opened?: (v: Record<string, unknown>) => void): Promise<Record<string, unknown>> {
    const ok = await this.ensureConnected()
    if (!ok) throw new Error('herdr-core is not running or not installed')
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const entry: PendingCall = {
        resolve,
        reject,
        opened,
        finished: false,
        timer: setTimeout(() => {
          if (entry.finished) return
          entry.finished = true
          reject(new Error('herdr-core timed out on ' + method))
        }, timeoutMs),
      }
      this.pending.set(id, entry)
      const body = new TextEncoder().encode(JSON.stringify({jsonrpc: '2.0', id, method, params}))
      this._send(0, FRAME_DATA, body)
    })
  }

  private async openChannel(method: string, params: Record<string, unknown>): Promise<CoreChannel> {
    const ch = new CoreChannel(this)
    await this.call(method, params, 12000, (res) => {
      const id = typeof res.channel === 'number' ? res.channel : 0
      if (id === 0) return
      ch.channel = id
      this.channels.set(id, ch)
      const early = this.early.get(id)
      if (early) {
        this.early.delete(id)
        for (const f of early) ch._got(f.kind, f.payload)
      }
    })
    if (ch.channel === 0) throw new Error(method + ' opened no stream')
    return ch
  }

  attach(
    terminal: string,
    cols: number,
    rows: number,
    opts: {history?: number; observe?: boolean; display?: Record<string, unknown>} = {},
  ): Promise<CoreChannel> {
    const params: Record<string, unknown> = {
      terminal,
      cols: Math.max(1, Math.floor(cols)),
      rows: Math.max(1, Math.floor(rows)),
      history: opts.history ?? 2000,
      observe: opts.observe ?? false,
    }
    if (opts.display && Object.keys(opts.display).length > 0) params.display = opts.display
    return this.openChannel('terminal.attach', params)
  }

  subscribe(terminal: string): Promise<CoreChannel> {
    return this.openChannel('events.subscribe', {terminal})
  }

  // Global fact stream for every terminal here and on connected machines.
  subscribeAll(): Promise<CoreChannel> {
    return this.openChannel('events.subscribe', {})
  }
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.byteLength === 0) return b
  if (b.byteLength === 0) return a
  const out = new Uint8Array(a.byteLength + b.byteLength)
  out.set(a, 0)
  out.set(b, a.byteLength)
  return out
}
