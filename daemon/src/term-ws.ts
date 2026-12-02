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
import * as Term from './term.ts'

export type TermWsEnv = {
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
  | {type: 'input'; data: string}
  | {type: 'query-reply'; data: string}
  | {type: 'keys'; key: string}
  | {type: 'scroll'; direction: 'up' | 'down'; lines?: number}
  | {type: 'display'; bg?: string; fg?: string; cursor?: string}
  | {type: 'ping'}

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
  private replayTimer: ReturnType<typeof setTimeout> | null = null
  private seq = 0

  // legacy herdr process
  private herdrObs: ReturnType<typeof Bun.spawn> | null = null

  constructor(
    private readonly ws: ServerWebSocket<unknown>,
    readonly pane: string,
    cols: number,
    rows: number,
    private readonly env: TermWsEnv,
  ) {
    this.phoneCols = clampCols(cols)
    this.phoneRows = clampRows(rows)
  }

  private sendJson(obj: Record<string, unknown>) {
    if (this.closed) return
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
    this.sendJson({type: 'replay-start', gen: this.ownership.gen, cols, rows})
    // Safety cap: always close the replay window even if the terminal is silent.
    this.replayTimer = setTimeout(() => this.endReplay(), 220)
  }

  private bumpReplayFlush() {
    if (!this.inReplay) return
    this.clearReplayTimer()
    this.replayTimer = setTimeout(() => this.endReplay(), 55)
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
    if (Term.core(this.pane)) {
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
      this.pushState()
      // Switch to a clean read-only observer at the other viewer's size so we
      // never fight over size and the browser gets a crisp repaint.
      void this.attachCore(false, cols, rows)
    }
  }

  private async attachCore(active: boolean, cols: number, rows: number) {
    const mySeq = ++this.seq
    const c = clampCols(cols)
    const r = clampRows(rows)
    if (active) {
      this.rememberAsked(c, r)
      this.ptyCols = c
      this.ptyRows = r
    }
    this.pushState()
    let next: CoreChannel
    try {
      next = await this.env.coreStream.attach(this.pane, c, r, {
        history: 2000,
        observe: !active,
        display: this.display,
      })
    } catch (err) {
      if (this.seq === mySeq && !this.closed) {
        this.sendJson({type: 'error', message: String((err as Error)?.message ?? err)})
      }
      return
    }
    if (this.closed || this.seq !== mySeq) {
      next.close()
      return
    }
    const prev = this.stream
    this.stream = next
    prev?.close()

    this.beginReplay(c, r)
    next.start({
      onData: (bytes) => {
        if (this.stream !== next || this.closed) return
        this.sendBinary(bytes)
        this.bumpReplayFlush()
      },
      onClose: (reason) => {
        if (this.stream !== next) return
        this.stream = null
        if (!this.closed) {
          this.endReplay()
          this.sendJson({type: 'closed', reason})
        }
      },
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
    if (this.closed) return
    // Binary frames from client are raw user terminal input.
    if (typeof raw !== 'string') {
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
    switch (msg.type) {
      case 'ping':
        this.sendJson({type: 'pong'})
        return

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
        if (typeof msg.key === 'string' && msg.key.length > 0) {
          this.env.noteAction(this.pane)
          const sock = Term.at(this.env.herdrSock, this.env.coreSock, this.env.machinesDir, this.pane)
          await Term.press(sock, Term.bare(this.pane), msg.key)
        }
        return

      case 'scroll': {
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

  private async handleUserInput(bytes: Uint8Array) {
    this.env.noteAction(this.pane)
    if (Term.core(this.pane)) {
      // If we're already the active stream owner, write straight down the stream.
      // If observing/following a Mac window, keep Mac's size unless user explicitly
      // clicks "Fit to phone" — send keystrokes directly via a clean write!
      if (this.stream && this.ownership.owner === 'phone') {
        this.stream.write(bytes)
      } else {
        // Send literal text through Link/herdr-core without resizing the Mac window!
        const text = new TextDecoder().decode(bytes)
        const r = await Link.typed(this.env.linkSock, this.pane, text)
        if (!r.ok) {
          // Standalone daemon fallback (no Reflex.app link.sock): claim cleanly and write.
          this.ownership = stepSizeOwnership(this.ownership, 'phone_user_input')
          await this.attachCore(true, this.phoneCols, this.phoneRows)
          this.stream?.write(bytes)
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
    this.clearReplayTimer()
    this.ownership = stepSizeOwnership(this.ownership, 'phone_close')
    this.stream?.close()
    this.stream = null
    this.facts?.close()
    this.facts = null
    this.stopHerdrObserve()
  }
}
