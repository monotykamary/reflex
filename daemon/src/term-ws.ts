// Real-time WebSocket terminal streaming (/ws/term) governed by the proven
// gdp-wired SizeOwnership state machine (daemon/src/size-policy.ts).
//
// - For herdr-core terminals: streams raw PTY bytes directly from CoreStreamClient
//   to xterm.js with query-suppressed initial replay and authoritative `size` events
//   from `events.subscribe` (zero polling, zero ANSI character-counting heuristics,
//   zero bounce-back flicker).
// - For legacy herdr panes: streams `herdr terminal session observe` frames and
//   forwards input/keys/control cleanly over the same WebSocket protocol.

import type {ServerWebSocket} from 'bun'
import {InputReceipts} from './input-receipts.ts'
import {TerminalContinuity} from './terminal-continuity.ts'
import {ActiveGrid} from './active-grid.ts'
import {mintTicket,revokeTicket} from './term-ticket.ts'
import {PaintLane} from './paint-lane.ts'
import {spinnerEnvelope} from './spinner.ts'
import {gzipSync} from 'node:zlib'
import {CoreChannel, CoreStreamClient} from './core-stream.ts'
import * as Hc from './hc.ts'
import * as Herdr from './herdr.ts'
import * as Host from './host.ts'
import * as Js from './js.ts'
import * as Link from './link.ts'
import {
  canForwardTerminalQuery,
  EMPTY_SIZE_OWNERSHIP,
  stepSizeOwnership,
  type SizeOwnershipState,
} from './size-policy.ts'
import {deferSpinner, preferBytes} from './stream-policy.ts'
import {Utf8Boundary} from './utf8-boundary.ts'
import {ScreenSource, ScreenStream, type View} from './screen-stream.ts'
import * as Term from './term.ts'

// Only share complete alternate screens, scoped to one authenticated core.
const observations = new WeakMap<CoreStreamClient, Map<string, ScreenSource>>()

export type TermWsEnv = {
  continuity?: boolean
  observerOnly?: boolean
  gzip?: boolean
  stream?: string
  coreSock: string
  herdrSock: string
  machinesDir: string
  linkSock: string
  coreStream: CoreStreamClient
  noteAction: (pane: string) => void
  ensureAwake?: (machine: string, pane?: string) => Promise<void>
}

type ClientMsg =
  | {type: 'take'; cols?: number; rows?: number}
  | {type: 'release'}
  | {type: 'resize'; cols: number; rows: number}
  | {type: 'input'; data: string; seq?: number}
  | {type: 'input-check'; token: string}
  | {type: 'query-reply'; data: string}
  | {type: 'keys'; key: string; seq?:number}
  | {type: 'scroll'; direction: 'up' | 'down'; lines?: number}
  | {type: 'display'; bg?: string; fg?: string; cursor?: string}
  | {type: 'ping' | 'interact' | 'renew' | 'finish'}
  | {type: 'applied'; id: number}
  | {type: 'resync'}
  | {type: 'visibility'; view: View; grid?:boolean; motion?: boolean; split?: boolean; repair?: boolean}

const clampCols = (n: number | undefined, fallback = 80) => Math.max(20, Math.min(400, Math.floor(n || fallback)))
const clampRows = (n: number | undefined, fallback = 24) => Math.max(5, Math.min(200, Math.floor(n || fallback)))

export class TermWsSession {
  private ownership: SizeOwnershipState = {...EMPTY_SIZE_OWNERSHIP}
  private phoneCols: number
  private phoneRows: number
  private ptyCols = 80
  private ptyRows = 24
  private display: Record<string, unknown> = {}
  private closed = false

  // herdr-core channels
  private stream: CoreChannel | null = null
  private facts: CoreChannel | null = null
  private factsBuf = ''
  private askedSizes: Array<{cols: number; rows: number; at: number}> = []
  private inReplay = false
  private awaitingSnapshot = false
  private replayTimer: ReturnType<typeof setTimeout> | null = null
  private seq = 0
  private screenGeneration = 0
  private bytesPreferred = false
  private resetSample?: () => void

  // legacy herdr process
  private herdrObs: ReturnType<typeof Bun.spawn> | null = null

  constructor(
    private ws: ServerWebSocket<unknown>,
    readonly pane: string,
    cols: number,
    rows: number,
    private readonly env: TermWsEnv,
  ) {
    this.phoneCols = clampCols(cols)
    this.phoneRows = clampRows(rows)
  }

  private continuity?: TerminalContinuity
  private detached?: ReturnType<typeof setTimeout>
  private expiry = 0
  private static parked = new Map<string, TermWsSession>()

  private forgetContinuity() {
    clearTimeout(this.detached)
    this.detached = undefined
    if (this.continuity) TermWsSession.parked.delete(this.continuity.token)
    this.continuity = undefined
  }

  // Invoked only by the authenticated /ws/term handler. Retain the exact
  // core attachment, including its parser and flow control, for a short loss.
  detach() {
    if (this.closed || !this.continuity || !this.stream || this.inReplay ||
        this.ownership.owner !== 'phone' || TermWsSession.parked.size >= 16) return this.close()
    this.receipts?.stop()
    clearTimeout(this.watchdog)
    this.expiry = Date.now() + 60000
    this.continuity.detach()
    TermWsSession.parked.set(this.continuity.token, this)
    this.detached = setTimeout(() => this.close(), 60000)
    this.detached.unref()
  }

  // Called synchronously on the first message, before input is enabled.
  continueOrStart(raw: string | Uint8Array) {
    let req
    try { if (typeof raw === 'string' && raw.length <= 512) req = JSON.parse(raw) } catch {}
    if (req?.type !== 'continue') {
      this.disconnect(4003, 'expected terminal continuation')
      return this
    }
    const old = TermWsSession.parked.get(req.token)
    if (old && old.pane === this.pane && old.env.coreStream === this.env.coreStream &&
        old.env.stream === this.env.stream && old.env.gzip === this.env.gzip &&
        !this.env.observerOnly && old.continuity && old.expiry > Date.now()) {
      // A deferred spinner can be waiting on an ACK that was lost with
      // the old socket. Include it before taking the frozen suffix.
      old.flushRaw()
      old.flushGrid()
      const journal = old.continuity
      if (!journal || old.closed) {
        void this.start()
        return this
      }
      const warm = journal.suffix(req.offset)
      const payload = warm ?? journal.checkpoint()
      const compatible = old.ptyCols === this.phoneCols && old.ptyRows === this.phoneRows
      if (payload && compatible && old.stream && old.ownership.owner === 'phone') {
        old.forgetContinuity()
        old.ws = this.ws
        old.view = 'visible'
        old.renewed = 0
        old.receipts = new InputReceipts(this.pane)
        old.announceStream()
        if (!warm) old.beginReplay(old.ptyCols, old.ptyRows)
        old.continuity = journal.rotate(payload)
        old.announceContinuity(!!warm)
        old.pushState()
        // Credit is returned exactly once, after the replacement parser
        // finishes the whole suffix (or immediately for an empty suffix).
        const credits = [...old.pending.values()]
        old.pending.clear()
        const release = () => { for (const done of credits) done?.() }
        if (payload.length) old.packet(payload, 0, release, true)
        else release()
        if (!warm && !payload.length) old.endReplay()
        return old
      }
      old.close()
    }
    void this.start()
    return this
  }

  private announceStream() {
    this.sendJson({type:'stream', version:1, codec:this.env.gzip ? 'gzip' : 'identity', grid:true, input:this.receipts?.token})
  }

  private announceContinuity(warm: boolean) {
    this.sendJson({type:'continuity', token:this.continuity!.token, warm})
  }

  private sendJson(obj: Record<string, unknown>) {
    if (this.closed || this.detached) return
    try {
      this.ws.sendText(JSON.stringify(obj))
    } catch {
      // socket closed
    }
  }

  private sendBinary(bytes: Uint8Array) {
    if (this.closed || bytes.byteLength === 0) return
    try {
      this.ws.sendBinary(bytes)
    } catch {
      // socket closed
    }
  }

  private gridCapable = false
  private activeGrid?: ActiveGrid
  private activeRepair = 0
  private heldGrid?: () => Uint8Array
  private receipts?: InputReceipts
  private renewals: string[] = []
  private renewed = 0
  private screen?: ScreenStream
  private split = false
  private repair = false
  private lane?: PaintLane
  private cutover?: ReturnType<typeof setTimeout>
  drain() { this.screen?.drain() }

  private offerPaint() {
    if (!this.split || !this.screen?.source.ready || this.screen.slowLink || this.inReplay || this.view !== 'visible') return
    const lane: PaintLane = this.lane ??= new PaintLane(() => {
      if (this.lane === lane && lane.outstanding) this.screen?.resync(this.repair)
    }, () => this.drain())
    const ticket = lane.offer()
    if (ticket) {
      const endpoint = process.env.REFLEX_QUIC_URL
      this.sendJson({type: 'paint', ticket, quic: endpoint?.startsWith('https://') ? endpoint : undefined})
    }
  }

  private interact() {
    const delay = this.lane?.interact()
    this.screen?.interact()
    if (delay !== undefined) {
      // Allow the PTY a frame to echo. A stalled chain may be abandoned
      // only by replacing it with a self-contained primary snapshot.
      this.cutover ??= setTimeout(() => {
        this.cutover = undefined
        if (this.lane?.outstanding) this.screen?.resync(this.repair)
      }, delay)
    }
  }

  private motion = false
  private enableMotion() {
    if (this.screen) this.screen.motion = this.motion
      ? (base, hint) => {
          const msg = {type: 'motion', base, ...hint}
          if (!this.lane?.motion(base, JSON.stringify(msg))) this.sendJson(msg)
        } : undefined
  }
  private view: View = 'visible'
  private serial = 0
  private base = 0
  private pending = new Map<number, (() => void) | undefined>()
  private watchdog?: ReturnType<typeof setTimeout>

  private watchCredit() {
    clearTimeout(this.watchdog)
    if (!this.detached && this.pending.size && this.view !== 'hidden') {
      // A lost client write callback must not stall this channel forever.
      // Reconnect for a fresh paint instead of discarding unconsumed bytes.
      this.watchdog = setTimeout(() => this.disconnect(4002, 'terminal renderer stalled'), 30000)
    }
  }

  private envelope?: string
  private chunks: Uint8Array[] = []
  private credits: (() => void)[] = []
  private queued = 0
  private flushTimer?: ReturnType<typeof setTimeout>

  private disconnect(code: number, reason: string) {
    this.close()
    try { this.ws.close(code, reason) } catch {}
  }

  private queueRaw(bytes: Uint8Array, done: () => void) {
    if (this.closed) return
    if (!bytes.length) return done()
    // Raw/active sessions keep every byte. During a renderer stall, pack
    // repeated spinner updates together. The first different write (e.g.
    // an echo) flushes the batch without waiting for the old ACK.
    const envelope = this.env.gzip && !this.inReplay ? spinnerEnvelope(bytes) : undefined
    const repeat = !!envelope && this.envelope === envelope
    this.envelope = envelope
    if (this.queued && this.queued + bytes.length > 65536) this.flushRaw()
    this.chunks.push(bytes)
    this.credits.push(done)
    this.queued += bytes.length
    if (this.queued >= 32768) this.flushRaw()
    else if ((this.gridCapable && !this.inReplay && this.activeGrid?.ready) ||
      !deferSpinner(repeat, this.pending.size > 0, this.inReplay, false).hold) {
      this.flushTimer ??= setTimeout(() => this.flushRaw(), 4)
    }
  }

  private flushGrid() {
    const repair = this.heldGrid
    this.heldGrid = undefined
    if (repair) this.activeRepair = this.packet(repair(), 1)
  }

  private flushRaw() {
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    if (!this.queued) return
    const data = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.queued)
    const credits = this.credits
    this.chunks = []
    this.credits = []
    this.queued = 0
    // Interpret the complete ordered batch. This joins split PTY writes and
    // collapses successive safe paints without dropping any credit callbacks.
    const canHold = this.gridCapable && !this.inReplay && this.activeGrid?.ready
    const projected = this.activeGrid?.update(data)
    const checkpoint = canHold && this.activeGrid?.checkpoint()
    if (checkpoint && (this.view === 'hidden' || this.pending.size >= 4)) {
      // The state owns these cells now. Return PTY credit immediately so
      // obsolete paints never block a query or a change of input mode.
      this.heldGrid = checkpoint
      for (const done of credits) done()
      return
    }
    this.flushGrid()
    this.packet(this.gridCapable && projected ? projected : data, 0, () => {
      for (const done of credits) done()
    })
  }

  // v1: kind (raw, snapshot, patch), generation and base in little endian.
  // The browser acknowledges only after xterm has parsed the entire write.
  private packet(bytes: Uint8Array, kind: 0 | 1 | 2 | 3, done?: () => void, restored = false) {
    if (this.closed) return 0
    try {
      return this.sendPacket(bytes, kind, done, restored)
    } catch {
      this.disconnect(4001, 'terminal send failed')
      return 0
    }
  }

  private sendPacket(bytes: Uint8Array, kind: 0 | 1 | 2 | 3, done?: () => void, restored = false) {
    this.serial = (this.serial + 1) >>> 0 || 1
    // Independent per-packet compression, only for negotiated terminal
    // output. No compression context shared with control, camera or files.
    const zip = !this.detached && this.env.gzip && bytes.length >= 512 ? gzipSync(bytes, {level: 2}) : null
    const body = zip && zip.length < bytes.length ? zip : bytes
    const packet = new Uint8Array(9 + body.length)
    const header = new DataView(packet.buffer)
    packet[0] = body === bytes ? kind : kind | 128
    header.setUint32(1, this.serial, true)
    header.setUint32(5, kind === 2 ? this.base : 0, true)
    packet.set(body, 9)
    if ((kind === 1 || kind === 3) && this.lane) {
      for (const id of this.lane.supersede()) this.pending.delete(id)
    }
    const side = kind === 2 && this.lane?.send(this.serial, packet, this.pending.size)
    if (!restored && this.continuity) {
      // A held repair can be one frame behind the live grid. Only compact
      // at the matching raw packet boundary.
      this.continuity.append(bytes, kind === 0 ? this.activeGrid?.checkpoint() : undefined)
    }
    if (!this.detached && !side && this.ws.sendBinary(packet) === 0) {
      this.disconnect(4001, 'terminal stream dropped')
      return 0
    }
    if (kind) this.base = this.serial
    if (kind === 1 && this.screen && this.inReplay) this.awaitingSnapshot = true
    // Keep the ordered delivery ledger across screen base changes. A late
    // snapshot ACK can still release raw credit from before projection.
    this.pending.set(this.serial, done)
    if (this.pending.size === 1) this.watchCredit()
    this.bumpReplayFlush()
    return this.serial
  }

  private resetDelivery() {
    this.forgetContinuity()
    clearTimeout(this.cutover)
    this.cutover = undefined
    this.activeGrid = undefined
    this.activeRepair = 0
    this.heldGrid = undefined
    this.lane?.close()
    this.lane = undefined
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    this.chunks = []
    this.credits = []
    this.queued = 0
    this.envelope = undefined
    this.screen?.dispose()
    this.screen = undefined
    this.resetSample = undefined
    this.pending.clear()
    clearTimeout(this.watchdog)
    this.base = 0
  }

  private pushState() {
    this.sendJson({
      type: 'state',
      pane: this.pane,
      owner: this.ownership.owner === 'phone' ? 'phone' : this.ownership.owner === 'mac' ? 'other' : 'none',
      mode: this.ownership.phoneView,
      ptyCols: this.ptyCols,
      ptyRows: this.ptyRows,
      gen: this.ownership.gen,
      macOpen: this.ownership.macOpen,
    })
  }

  private beginReplay(cols: number, rows: number) {
    this.clearReplayTimer()
    this.inReplay = true
    this.awaitingSnapshot = false
    this.sendJson({type: 'replay-start', gen: this.ownership.gen, cols, rows})
    // Safety cap: always close the replay window even if the terminal is silent.
    this.replayTimer = setTimeout(() => this.endReplay(), 220)
  }

  private bumpReplayFlush() {
    if (!this.inReplay) return
    this.clearReplayTimer()
    if (!this.pending.size && !this.awaitingSnapshot) this.replayTimer = setTimeout(() => this.endReplay(), 55)
  }

  private endReplay() {
    this.clearReplayTimer()
    if (!this.inReplay) return
    this.inReplay = false
    this.sendJson({type: 'replay-end', gen: this.ownership.gen})
  }

  private clearReplayTimer() {
    if (this.replayTimer !== null) {
      clearTimeout(this.replayTimer)
      this.replayTimer = null
    }
  }

  async start() {
    if (this.env.observerOnly) {
      // Native windows retain their interactive CoreLink and size subscription.
      // This separate endpoint can only open a passive channel.
      if (!Term.core(this.pane)) return this.disconnect(4003, 'core observer required')
      this.ptyCols = this.phoneCols
      this.ptyRows = this.phoneRows
      this.sendJson({type: 'stream', version: 1, codec: 'identity'})
      await this.attachCore(false, this.ptyCols, this.ptyRows)
      return
    }
    if (Term.core(this.pane)) {
      if (this.env.stream === 'v1' || this.env.stream === 'screen-v1') {
        this.receipts = new InputReceipts(this.pane)
        this.announceStream()
      }
      await this.startCore()
    } else {
      await this.startHerdr()
    }
  }

  private async startCore() {
    try {
      const m = Herdr.machine(this.pane)
      if (m && this.env.ensureAwake) {
        await this.env.ensureAwake(m, this.pane)
        if (this.closed) return
      }
      const [info, macWindowOpen] = await Promise.all([
        Hc.call(this.env.coreSock, 'terminal.get', Js.obj([Js.kv('terminal', Js.str(this.pane))]), 4000),
        Link.hasWindow(this.env.linkSock, this.pane),
      ])
      if (this.closed) return
      if (!info.ok) {
        this.sendJson({type: 'error', message: info.msg || 'terminal not found'})
        return
      }
      this.ptyCols = clampCols(Js.asU32(Js.get(info.v, 'cols'), 80))
      this.ptyRows = clampRows(Js.asU32(Js.get(info.v, 'rows'), 24))

      if (macWindowOpen) {
        this.ownership = stepSizeOwnership(this.ownership, 'mac_open')
      }
      this.ownership = stepSizeOwnership(this.ownership, 'phone_open')

      // Subscribe to authoritative size events before attaching so we never
      // miss another viewer taking ownership.
      await this.subscribeFacts()
      if (this.closed) return

      if (this.ownership.owner === 'phone') {
        await this.attachCore(true, this.phoneCols, this.phoneRows)
      } else {
        await this.attachCore(false, this.ptyCols, this.ptyRows)
      }
    } catch (err) {
      this.sendJson({type: 'error', message: String((err as Error)?.message ?? err)})
    }
  }

  private rememberAsked(cols: number, rows: number) {
    const now = Date.now()
    this.askedSizes = this.askedSizes.filter((x) => now - x.at < 5000)
    this.askedSizes.push({cols, rows, at: now})
  }

  private wasAskedByUs(cols: number, rows: number): boolean {
    const now = Date.now()
    this.askedSizes = this.askedSizes.filter((x) => now - x.at < 5000)
    return this.askedSizes.some((x) => x.cols === cols && x.rows === rows)
  }

  private async subscribeFacts() {
    if (this.facts || this.closed) return
    try {
      const sub = await this.env.coreStream.subscribe(this.pane)
      if (this.closed) {
        sub.close()
        return
      }
      this.facts = sub
      sub.start({
        onData: (bytes) => this.onFactsData(bytes),
        onClose: () => {
          if (this.facts === sub) this.facts = null
        },
      })
    } catch {
      // non-fatal; stream still works
    }
  }

  private onFactsData(bytes: Uint8Array) {
    if (this.closed) return
    this.factsBuf += new TextDecoder().decode(bytes)
    for (;;) {
      const nl = this.factsBuf.indexOf('\n')
      if (nl < 0) break
      const line = this.factsBuf.slice(0, nl)
      this.factsBuf = this.factsBuf.slice(nl + 1)
      let parsed: {params?: {type?: string; data?: {cols?: number; rows?: number}}}
      try {
        parsed = JSON.parse(line) as typeof parsed
      } catch {
        continue
      }
      if (parsed?.params?.type !== 'size') continue
      const cols = parsed.params.data?.cols
      const rows = parsed.params.data?.rows
      if (typeof cols !== 'number' || typeof rows !== 'number' || cols <= 0 || rows <= 0) continue

      if (cols !== this.ptyCols || rows !== this.ptyRows) {
        if (this.detached) return this.close()
        this.flushGrid()
        this.forgetContinuity()
        this.activeGrid?.invalidate()
        this.flushRaw()
      }
      // Our own resize echo: update pty dims cleanly without demoting phone.
      if (this.ownership.owner === 'phone' && ((cols === this.phoneCols && rows === this.phoneRows) || this.wasAskedByUs(cols, rows))) {
        this.ptyCols = cols
        this.ptyRows = rows
        this.pushState()
        continue
      }

      // Another viewer (e.g. Mac window) took ownership and resized the PTY!
      this.ptyCols = cols
      this.ptyRows = rows
      this.askedSizes = []
      if (!this.ownership.macOpen) {
        this.ownership = stepSizeOwnership(this.ownership, 'mac_open')
      } else {
        this.ownership = stepSizeOwnership(this.ownership, 'mac_focus')
      }
      // Switch to a clean read-only observer at the other viewer's size so we
      // never fight over size and the browser gets a crisp repaint.
      void this.attachCore(false, cols, rows)
    }
  }

  private async attachCore(active: boolean, cols: number, rows: number, allowScreen = true) {
    const c = clampCols(cols)
    const r = clampRows(rows)
    if (active) {
      this.rememberAsked(c, r)
      this.ptyCols = c
      this.ptyRows = r
    }
    const project = allowScreen && !this.bytesPreferred && !active && this.env.stream === 'screen-v1'
    const pool = observations.get(this.env.coreStream) ?? new Map<string, ScreenSource>()
    const key = JSON.stringify([this.pane, c, r, this.display])
    const shared = project ? pool.get(key) : undefined
    if (shared && shared === this.screen?.source) {
      this.screenGeneration = ++this.seq
      this.pushState()
      this.screen.resync()
      return
    }
    const mySeq = ++this.seq
    let next: CoreChannel | undefined
    if (!shared) {
      try {
        next = await this.env.coreStream.attach(this.pane, c, r, {
          history: 2000, observe: !active, display: this.display,
        })
      } catch (err) {
        if (this.seq === mySeq && !this.closed) {
          this.sendJson({type: 'error', message: String((err as Error)?.message ?? err)})
          // The old channel stays alive until the replacement opens. A
          // failed transition must never leave the user typing into it.
          this.disconnect(4003, 'terminal reattach failed')
        }
        return
      }
    }
    if (this.detached) this.close()
    if (this.closed || this.seq !== mySeq) {
      next?.close()
      return
    }

    const utf8 = new Utf8Boundary()
    const raw = (bytes: Uint8Array, done: () => void) => this.queueRaw(utf8.push(bytes), done)
    const ended = (reason: string) => {
      this.queueRaw(utf8.finish(), () => {})
      this.flushRaw()
      this.flushGrid()
      this.stream = null
      if (this.detached) return this.close()
      this.resetDelivery()
      if (!this.closed) {
        this.endReplay()
        this.sendJson({type: 'closed', reason})
      }
    }
    // A screen source owns its observer channel. Never put that channel
    // into the writable slot, even while a takeover is pending.
    const prev = this.stream
    this.stream = project ? null : next!
    prev?.close()
    this.resetDelivery()
    if (active && this.env.stream === 'screen-v1') this.activeGrid = new ActiveGrid(c,r)
    this.beginReplay(c, r)
    if (active && this.env.continuity && this.receipts) {
      this.continuity = new TerminalContinuity()
      this.announceContinuity(false)
    }
    this.pushState()
    if (project) {
      observations.set(this.env.coreStream, pool)
      const source: ScreenSource = shared ?? new ScreenSource(c, r, current => {
        if (current) pool.set(key, current)
        else if (pool.get(key) === source) pool.delete(key)
      }, () => next!.close())
      this.screenGeneration = mySeq
      let samples = 0, deltaBytes = 0, start = source.parsedBytes
      const resetSample = this.resetSample = () => {
        samples = deltaBytes = 0
        start = source.parsedBytes
      }
      this.screen = new ScreenStream(c, r, (bytes, full, final, repair) => {
        if (final && !full) this.lane?.interact()
        this.flushRaw()
        const id = this.packet(bytes, full ? 1 : repair ? 3 : 2)
        // Compare both representations before gzip. Never charge hidden
        // traffic or the initial snapshot to the visible delta sample.
        if (full || repair || this.view !== 'visible') resetSample()
        else {
          deltaBytes += bytes.length
          if (++samples < 120) return id
          if (preferBytes(samples, source.parsedBytes - start, deltaBytes) &&
              !this.closed && this.seq === this.screenGeneration && this.ownership.owner !== 'phone') {
            this.bytesPreferred = true
            void this.attachCore(false, c, r, false)
          }
          if (samples >= 480 || deltaBytes <= source.parsedBytes - start) resetSample()
        }
        return id
      }, raw,
        () => {
          if (!this.closed && this.seq === this.screenGeneration && this.screen?.source === source && this.ownership.owner !== 'phone') void this.attachCore(false, c, r, false)
        }, source, ended)
      this.screen.buffered = () => (this.ws.getBufferedAmount?.() ?? 0) > 0 || !!this.lane?.buffered
      this.screen.splitPending = () => !!this.lane?.outstanding
      this.enableMotion()
      this.screen.visibility(this.view)
      next?.start({
        consume: (bytes, done) => source.write(bytes, done),
        onData: () => {},
        onClose: reason => source.close(reason),
      })
      return
    }
    next!.start({
      consume: this.env.stream === 'v1' || this.env.stream === 'screen-v1' ? (bytes, done) => {
        if (this.stream === next && !this.closed) {
          raw(bytes, done)
        }
      } : undefined,
      onData: (bytes) => {
        if (this.stream !== next || this.closed) return
        this.sendBinary(bytes)
        this.bumpReplayFlush()
      },
      onClose: reason => { if (this.stream === next) ended(reason) },
    })
  }

  // Legacy herdr fallback over the same WebSocket protocol.
  private async startHerdr() {
    const sock = Term.at(this.env.herdrSock, this.env.coreSock, this.env.machinesDir, this.pane)
    const bare = Term.bare(this.pane)
    // Probe non-destructively via herdr control without --takeover first.
    const probe = await Host.run(
      '/usr/bin/env',
      [
        '-u',
        'HERDR_SESSION',
        'HERDR_SOCKET_PATH=' + sock,
        'herdr',
        'terminal',
        'session',
        'control',
        bare,
        '--cols',
        String(this.phoneCols),
        '--rows',
        String(this.phoneRows),
      ],
      '',
      262144,
      5000,
    )
    if (this.closed) return
    const held = probe.ok && probe.v.out.includes('already has an attached client')
    if (held) {
      this.ownership = stepSizeOwnership(this.ownership, 'mac_open')
    }
    this.ownership = stepSizeOwnership(this.ownership, 'phone_open')
    this.ptyCols = this.phoneCols
    this.ptyRows = this.phoneRows
    this.pushState()
    this.spawnHerdrObserve(sock, bare)
  }

  private spawnHerdrObserve(sock: string, bare: string) {
    this.stopHerdrObserve()
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && k !== 'HERDR_SESSION') env[k] = v
    }
    env.HERDR_SOCKET_PATH = sock
    let proc: ReturnType<typeof Bun.spawn>
    try {
      proc = Bun.spawn(
        ['herdr', 'terminal', 'session', 'observe', bare, '--cols', String(this.phoneCols), '--rows', String(this.phoneRows)],
        {stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env},
      )
    } catch (err) {
      this.sendJson({type: 'error', message: String((err as Error)?.message ?? err)})
      return
    }
    this.herdrObs = proc
    this.beginReplay(this.phoneCols, this.phoneRows)
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
    let lineBuf = ''
    void (async () => {
      try {
        for (;;) {
          const {value, done} = await reader.read()
          if (done || !value || this.herdrObs !== proc || this.closed) break
          lineBuf += new TextDecoder().decode(value)
          for (;;) {
            const nl = lineBuf.indexOf('\n')
            if (nl < 0) break
            const line = lineBuf.slice(0, nl)
            lineBuf = lineBuf.slice(nl + 1)
            try {
              const j = JSON.parse(line) as {type?: string; bytes?: string; cols?: number; rows?: number}
              if (j.type === 'terminal.frame' && typeof j.bytes === 'string') {
                this.sendBinary(Uint8Array.from(Buffer.from(j.bytes, 'base64')))
                this.bumpReplayFlush()
              } else if (j.type === 'terminal.closed') {
                this.sendJson({type: 'closed', reason: 'closed'})
              }
            } catch {
              // ignore malformed lines
            }
          }
        }
      } catch {
        // stream ended
      }
    })()
  }

  private stopHerdrObserve() {
    if (this.herdrObs) {
      try {
        this.herdrObs.kill('SIGTERM')
      } catch {}
      this.herdrObs = null
    }
  }

  async onMessage(raw: string | Buffer | Uint8Array) {
    if (this.closed || this.detached) return
    // Binary frames from client are raw user terminal input.
    if (typeof raw !== 'string') {
      if (this.env.observerOnly) return
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
      await this.handleUserInput(bytes)
      return
    }
    let msg: ClientMsg
    try {
      msg = JSON.parse(raw) as ClientMsg
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    if (this.env.observerOnly && !['applied', 'visibility', 'interact', 'resync', 'ping'].includes(msg.type)) return
    if (msg.type === 'input-check' && typeof msg.token === 'string' && this.receipts) {
      const seq = await InputReceipts.check(msg.token,this.pane)
      this.sendJson({type:'input-status',token:msg.token,seq})
      return
    }
    if ((msg.type === 'input' || msg.type === 'keys') && msg.seq !== undefined && this.receipts) {
      const value = msg.type === 'input' ? msg.data : msg.key
      if (typeof value !== 'string' || !value.length) return
      const owner = this.receipts
      const receipt = owner.submit(msg.seq,Buffer.byteLength(value),async()=>{
        if (this.closed) throw Error('disconnected')
        if (msg.type === 'input') await this.handleUserInput(new TextEncoder().encode(msg.data), true)
        else await this.press(msg.key,true)
      })
      const dispatched = await receipt
      if (this.receipts !== owner || this.detached) return
      if (!dispatched || dispatched < msg.seq) return this.disconnect(4004,'input sequence lost')
      this.sendJson({type:'input-ack',seq:msg.seq})
      return
    }
    switch (msg.type) {
      case 'finish':
        this.close()
        return
      case 'renew': {
        if (this.renewed && Date.now()-this.renewed < 4000) return
        this.renewed = Date.now()
        const next = mintTicket(new URLSearchParams({
          pane:this.pane, cols:String(this.phoneCols), rows:String(this.phoneRows),
          continuity:this.env.continuity ? '1' : '0', stream:this.env.stream ?? '', codec:this.env.gzip ? 'gzip' : 'identity',
        }),40000)
        if (next) {
          this.renewals.push(next.ticket)
          if (this.renewals.length > 2) revokeTicket(this.renewals.shift()!)
          this.sendJson({type:'resume', cols:this.phoneCols, rows:this.phoneRows, ...next})
        }
        return
      }
      case 'interact':
        if (this.env.observerOnly) this.interact()
        return
      case 'applied': {
        this.lane?.ack(msg.id)
        const screenAck = this.screen?.ack(msg.id)
        if (screenAck || this.pending.has(msg.id)) {
          if (screenAck && this.awaitingSnapshot) {
            this.awaitingSnapshot = false
            this.endReplay()
          }
          // The browser applies writes in order. Only accept a live id and
          // retire the FIFO prefix, including across a uint32 wrap.
          for (const [id, done] of this.pending) {
            this.pending.delete(id)
            done?.()
            if (id === msg.id) break
          }
          if (this.pending.size < 4 && this.view !== 'hidden') this.flushGrid()
          if (!this.pending.size && !this.flushTimer && this.queued) this.flushRaw()
          this.watchCredit()
          this.bumpReplayFlush()
          if (screenAck) this.offerPaint()
        }
        return
      }
      case 'resync':
        if (this.activeGrid && this.gridCapable && !this.inReplay) {
          this.flushRaw()
          this.flushGrid()
          if (!this.pending.has(this.activeRepair)) {
            const snapshot = this.activeGrid.snapshot()
            if (snapshot) this.activeRepair = this.packet(snapshot, 1)
          }
        }
        this.screen?.resync()
        return
      case 'visibility':
        if (msg.grid !== true || (msg.view !== 'hidden' && this.pending.size < 4)) this.flushGrid()
        this.gridCapable = msg.grid === true
        this.split = msg.split === true
        this.repair = this.split && msg.repair === true
        if (!this.split && this.lane) {
          const ids = this.lane.supersede()
          for (const id of ids) this.pending.delete(id)
          this.lane.close()
          this.lane = undefined
          if (ids.length) this.screen?.resync()
        }
        this.motion = msg.motion === true
        this.enableMotion()
        if (this.view !== msg.view && ['visible', 'background', 'thumbnail', 'hidden'].includes(msg.view)) {
          this.resetSample?.()
          this.view = msg.view
          this.watchCredit()
          this.screen?.visibility(msg.view)
        }
        this.offerPaint()
        return
      case 'ping': {
        const cpu = process.cpuUsage()
        this.sendJson({type:'pong', cpuMs: Math.round((cpu.user + cpu.system) / 1000), uptimeMs: Math.round(process.uptime() * 1000)})
        return
      }

      case 'display':
        this.display = {
          ...(msg.bg ? {bg: msg.bg} : {}),
          ...(msg.fg ? {fg: msg.fg} : {}),
          ...(msg.cursor ? {cursor: msg.cursor} : {}),
        }
        if (this.stream && this.ownership.owner === 'phone') {
          this.stream.facts(this.display)
        }
        return

      case 'take': {
        if (typeof msg.cols === 'number') this.phoneCols = clampCols(msg.cols, this.phoneCols)
        if (typeof msg.rows === 'number') this.phoneRows = clampRows(msg.rows, this.phoneRows)
        this.ownership = stepSizeOwnership(this.ownership, 'phone_take')
        if (Term.core(this.pane)) {
          await this.attachCore(true, this.phoneCols, this.phoneRows)
        } else {
          await this.herdrControl(true)
        }
        return
      }

      case 'release': {
        if (!this.ownership.macOpen) return
        this.ownership = stepSizeOwnership(this.ownership, 'mac_focus')
        this.pushState()
        if (Term.core(this.pane)) {
          await this.attachCore(false, this.ptyCols, this.ptyRows)
        }
        return
      }

      case 'resize': {
        const c = clampCols(msg.cols, this.phoneCols)
        const r = clampRows(msg.rows, this.phoneRows)
        const changed = c !== this.phoneCols || r !== this.phoneRows
        this.phoneCols = c
        this.phoneRows = r
        if (!changed) return
        if (this.ownership.owner !== 'phone') {
          // Proven law: passive resize while not owning NEVER steals from Mac!
          this.ownership = stepSizeOwnership(this.ownership, 'phone_passive_refit')
          return
        }
        this.flushGrid()
        this.forgetContinuity()
        this.activeGrid?.invalidate()
        this.flushRaw()
        this.ownership = stepSizeOwnership(this.ownership, 'phone_grid_resize')
        this.ptyCols = c
        this.ptyRows = r
        if (Term.core(this.pane)) {
          if (this.stream) {
            this.rememberAsked(c, r)
            if (Object.keys(this.display).length > 0) this.stream.facts(this.display)
            this.stream.resize(c, r)
          } else {
            await this.attachCore(true, c, r)
          }
        } else {
          await this.herdrControl(false)
        }
        this.pushState()
        return
      }

      case 'input':
        if (typeof msg.data === 'string' && msg.data.length > 0) {
          await this.handleUserInput(new TextEncoder().encode(msg.data))
        }
        return

      case 'query-reply':
        // Proven law: ONLY the active owner, outside replay, may forward terminal
        // emulator query responses to the PTY.
        if (typeof msg.data === 'string' && msg.data.length > 0 && canForwardTerminalQuery('phone', this.ownership.owner, this.inReplay)) {
          this.stream?.write(msg.data)
        }
        return

      case 'keys':
        if (typeof msg.key === 'string' && msg.key.length > 0) await this.press(msg.key)
        return

      case 'scroll': {
        this.interact()
        const dir = msg.direction === 'up' ? 'up' : 'down'
        const lines = Math.max(1, Math.min(20, Math.floor(msg.lines ?? 3)))
        if (Term.core(this.pane)) {
          // Send SGR wheel events at center of screen through stream if active,
          // else via terminal.keys arrows so scrolling never steals ownership.
          if (this.stream && this.ownership.owner === 'phone') {
            const btn = dir === 'up' ? 64 : 65
            const cx = Math.max(1, Math.floor(this.ptyCols / 2))
            const cy = Math.max(1, Math.floor(this.ptyRows / 2))
            this.stream.write(`\x1b[<${btn};${cx};${cy}M`.repeat(lines))
          } else {
            const sock = Term.at(this.env.herdrSock, this.env.coreSock, this.env.machinesDir, this.pane)
            await Term.press(sock, Term.bare(this.pane), (dir === 'up' ? 'up ' : 'down ').repeat(Math.min(lines, 6)).trim())
          }
        } else {
          await this.herdrControl(false, dir, lines)
        }
        return
      }
    }
  }

  private async press(key:string, checked = false) {
    this.interact()
    this.env.noteAction(this.pane)
    const sock = Term.at(this.env.herdrSock, this.env.coreSock, this.env.machinesDir, this.pane)
    const result = await Term.press(sock, Term.bare(this.pane), key)
    if (checked && !result.ok) throw Error("input rejected")
  }

  private async handleUserInput(bytes: Uint8Array, checked = false) {
    this.interact()
    this.env.noteAction(this.pane)
    if (Term.core(this.pane)) {
      // If we're already the active stream owner, write straight down the stream.
      // If observing/following a Mac window, keep Mac's size unless user explicitly
      // clicks "Fit to phone" — send keystrokes directly via a clean write!
      if (this.stream && this.ownership.owner === 'phone') {
        if (this.stream.write(bytes) === false && checked) throw Error("input disconnected")
      } else {
        // Send literal text through Link/herdr-core without resizing the Mac window!
        const text = new TextDecoder().decode(bytes)
        const r = await Link.typed(this.env.linkSock, this.pane, text)
        if (!r.ok) {
          // Standalone daemon fallback (no Reflex.app link.sock): claim cleanly and write.
          this.ownership = stepSizeOwnership(this.ownership, 'phone_user_input')
          await this.attachCore(true, this.phoneCols, this.phoneRows)
          const sent = this.stream?.write(bytes)
          if (checked && !sent) throw Error("input disconnected")
        }
      }
    } else {
      const sock = Term.at(this.env.herdrSock, this.env.coreSock, this.env.machinesDir, this.pane)
      await Herdr.sendText(sock, Term.bare(this.pane), new TextDecoder().decode(bytes))
    }
  }

  private async herdrControl(take: boolean, scroll?: 'up' | 'down', lines = 3) {
    const sock = Term.at(this.env.herdrSock, this.env.coreSock, this.env.machinesDir, this.pane)
    const bare = Term.bare(this.pane)
    const args = [
      '-u',
      'HERDR_SESSION',
      'HERDR_SOCKET_PATH=' + sock,
      'herdr',
      'terminal',
      'session',
      'control',
      bare,
      '--cols',
      String(this.phoneCols),
      '--rows',
      String(this.phoneRows),
      ...(take ? ['--takeover'] : []),
    ]
    const input = scroll ? `{"type":"terminal.scroll","lines":${lines},"direction":"${scroll}"}\n` : ''
    const r = await Host.run('/usr/bin/env', args, input, 262144, 6000)
    if (r.ok && r.v.status === 0) {
      this.ptyCols = this.phoneCols
      this.ptyRows = this.phoneRows
      this.pushState()
      this.spawnHerdrObserve(sock, bare)
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.receipts?.stop()
    this.resetDelivery()
    this.clearReplayTimer()
    this.ownership = stepSizeOwnership(this.ownership, 'phone_close')
    this.stream?.close()
    this.stream = null
    this.facts?.close()
    this.facts = null
    this.stopHerdrObserve()
  }
}
