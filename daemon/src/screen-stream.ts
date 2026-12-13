// Read-only alternate screens. The PTY still has exactly one query responder.
// Only the latest parsed grid is sampled. Never skip bytes on the parser side.
import {Terminal, type IBufferCell} from '@xterm/headless'
import {isSpinnerCell, Spinner, type Motion} from './spinner.ts'
import {echoReserve, repairAllowed, paintBlocked, deferSpinner, syncStart, bypassParser, schedulePaint} from './stream-policy.ts'
import {Utf8Boundary} from './utf8-boundary.ts'
import {Unicode11Addon} from '@xterm/addon-unicode11'

function style(cell: IBufferCell) {
  if (cell.isAttributeDefault()) return ''
  const codes = [0]
  if (cell.isBold()) codes.push(1)
  if (cell.isDim()) codes.push(2)
  if (cell.isItalic()) codes.push(3)
  if (cell.isUnderline()) codes.push(4)
  if (cell.isBlink()) codes.push(5)
  if (cell.isInverse()) codes.push(7)
  if (cell.isInvisible()) codes.push(8)
  if (cell.isStrikethrough()) codes.push(9)
  if (cell.isOverline()) codes.push(53)
  function color(mode: number, rgb: boolean, palette: boolean, value: number) {
    if (rgb) codes.push(mode, 2, value >> 16, (value >> 8) & 255, value & 255)
    else if (palette) {
      const encoding = mode === 38 ? cell.getFgColorMode() : cell.getBgColorMode()
      // xterm 6 CM_P16. ANSI bold-as-bright differs from indexed color.
      if (encoding === 0x1000000) codes.push(mode - 8 + (value < 8 ? value : value + 52))
      else codes.push(mode, 5, value)
    }
  }
  color(38, cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor())
  color(48, cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor())
  return codes.join(';')
}

export type View = 'visible' | 'background' | 'thumbnail' | 'hidden'

// Plain rows use the string itself as a column index. Complex rows keep
// the glyph and rendition at each column. null requires full-row encoding.
type Columns = {glyphs: string[], styles: string[]} | null | undefined
type Grid = {rows: string[], columns: Columns[], wrapped: boolean[], cursor: string, modes: string}

const cup = (y: number, x = 0) => '\x1b[' + (y ? y + 1 : '') + (x ? ';' + (x + 1) : '') + 'H'

// Compare printable ASCII in column coordinates. Bridge short unchanged
// runs only when sending their text costs less than another cursor move.
function asciiPatch(y: number, old: string, row: string) {
  if (/[^ -~]/.test(old) || /[^ -~]/.test(row)) return
  let patch = '', end = 0
  for (let x = 0; x < row.length; x++) {
    if (row[x] === (old[x] ?? ' ')) continue
    const jump = cup(y, x)
    patch += (patch && x - end <= jump.length ? row.slice(end, x) : jump) + row[x]
    end = x + 1
  }
  if (old.length > row.length) {
    if (!patch || end !== row.length) patch += cup(y, row.length)
    // EL at column zero clears isWrapped. ECH keeps the existing flag.
    patch += row.length ? '\x1b[K' : '\x1b[' + old.length + 'X'
  }
  return patch
}

function spanPatch(y: number, last: Grid, grid: Grid, cols: number) {
  const prev = last.columns[y], next = grid.columns[y]
  if (prev === null || next === null) return
  const old = prev?.glyphs ?? last.rows[y]!
  const row = next?.glyphs ?? grid.rows[y]!
  if (!prev && !next) return asciiPatch(y, last.rows[y]!, grid.rows[y]!)
  let result = '', style = '', end = -1
  let limit = cols
  while (limit && (row[limit - 1] ?? ' ') === ' ' && !next?.styles[limit - 1]) limit--
  let erase = false
  for (let x = limit; x < cols; x++) {
    if ((old[x] ?? ' ') !== ' ' || prev?.styles[x]) { erase = true; break }
  }
  for (let x = 0; x < limit; x++) {
    const glyph = row[x] ?? ' '
    const attr = next?.styles[x] ?? ''
    // Empty glyphs are continuations. A width change also dirties the
    // leading cell, so a patch never starts on half a wide character.
    if (!glyph || (glyph === (old[x] ?? ' ') && attr === (prev?.styles[x] ?? '') &&
        (row[x + 1] === '') === (old[x + 1] === ''))) continue
    if (x !== end) {
      const jump = cup(y, x)
      // Bridge a short separator when its original style is still active.
      let gap = ''
      if (end >= 0 && x - end < jump.length) {
        for (let i = end; i < x; i++) {
          if ((next?.styles[i] ?? '') !== style) { gap = ''; break }
          gap += row[i] ?? ' '
        }
      }
      result += gap && Buffer.byteLength(gap) < jump.length ? gap : jump
    }
    if (attr !== style) result += '\x1b[' + attr + 'm'
    result += glyph
    style = attr
    end = x + (row[x + 1] === '' ? 2 : 1)
  }
  if (style) result += '\x1b[m'
  if (erase) {
    if (end !== limit) result += cup(y, limit)
    result += limit ? '\x1b[K' : '\x1b[' + cols + 'X'
  }
  return result
}

// REP is safe for these single-column runs, including styled backgrounds.
// Never repeat a combining character, an escape parameter or a wide cell.
function compressRuns(text: string) {
  return text.replace(/ {8,}|█{8,}/g, run => run[0] + '\x1b[' + (run.length - 1) + 'b')
}

function encodeRows(grid: Grid, last: Grid | undefined, cols: number) {
  let changes = ''
  // When scrolling brings a continuation to the top, synthesize that
  // scroll once. The alternate buffer has no scrollback to displace.
  if (grid.wrapped[0] && !last?.wrapped[0]) {
    last = undefined
    changes = '\x1b[2J' + cup(0, cols - 1) + '  \x1b[S'
  }
  const topWrap = !!changes
  let restoreMargin = false
  for (let y = grid.rows.length - 1; y >= 0; y--) {
    const row = grid.rows[y]!
    const wrapped = grid.wrapped[y]!
    const wasWrapped = last?.wrapped[y] ?? (y === 0 && topWrap)
    const old = last?.rows[y] ?? ''
    if (!restoreMargin && !(topWrap && y === 0) && old === row && wasWrapped === wrapped) continue
    const createWrap = wrapped && !wasWrapped && y > 0
    // A real autowrap sets xterm's isWrapped flag. Work bottom-up so
    // the temporary margin space is restored by the following iteration.
    if (createWrap) changes += cup(y - 1, cols - 1) + '  '
    const sparse = !restoreMargin && wrapped === wasWrapped && last && spanPatch(y, last, grid, cols)
    const clear = !!last || restoreMargin
    restoreMargin = createWrap
    // ECH preserves isWrapped, EL clears it. Reset rendition between rows.
    const erase = wrapped ? '\x1b[' + cols + 'X' : clear ? '\x1b[K' : ''
    const repaint = compressRuns(cup(y) + erase + row + (row.includes('\x1b') ? '\x1b[m' : ''))
    const patch = sparse && compressRuns(sparse)
    changes += patch && Buffer.byteLength(patch) < Buffer.byteLength(repaint) ? patch : repaint
  }
  return changes
}
type Subscriber = {
  update: () => void
  raw: (bytes: Uint8Array, done: () => void) => void
  fallback: () => void
  close: (why: string) => void
}

// One ordered parser per live observation. Join only after a complete
// alternate screen is available. A shell needs its own replay and credit.
export class ScreenSource {
  readonly term: Terminal
  readonly viewers = new Set<Subscriber>()
  private readonly utf8 = new Utf8Boundary()
  private cursor = true
  private grid?: Grid
  parsedBytes = 0
  private projecting = false
  private unsupported = false
  private queued = 0
  private passthrough = false
  private stopped = false
  private tail = ''
  private syncingSince = 0

  constructor(cols: number, rows: number,
    private readonly publish: (source?: ScreenSource) => void = () => {},
    private readonly release: () => void = () => {}) {
    this.term = new Terminal({cols, rows, scrollback: 0, allowProposedApi: true, logLevel: 'off'})
    this.term.loadAddon(new Unicode11Addon())
    this.term.unicode.activeVersion = '11'
    const unsupported = () => { this.unsupported = true; return false }
    for (const final of ['h', 'l']) {
      this.term.parser.registerCsiHandler({prefix: '?', final}, params => {
        if (params.includes(2026)) this.syncingSince = syncStart(this.syncingSince, final === 'h', performance.now())
        if (params.includes(12)) unsupported()
        if (params.includes(25)) this.cursor = final === 'h'
        if (final === 'h' && params.some(n => [9, 1000, 1002, 1003, 1004].includes(Number(n)))) unsupported()
        return false
      })
    }
    this.term.parser.registerCsiHandler({intermediates: ' ', final: 'q'}, unsupported)
    this.term.parser.registerCsiHandler({final: 'm'}, params => {
      for (let i = 0; i < params.length; i++) {
        const p = params[i]
        if (p === 58 || p === 21 || (p === 4 && Array.isArray(params[i + 1]))) unsupported()
        if (p === 38 || p === 48) i += Array.isArray(params[i + 1]) ? 1 : params[i + 1] === 2 ? 4 : 2
      }
      return false
    })
    this.term.parser.registerEscHandler({final: 'c'}, () => { this.cursor = true; return false })
    this.term.parser.registerCsiHandler({intermediates: '!', final: 'p'}, () => { this.cursor = true; return false })
    // A color query has no visual side effect. Mutations require byte delivery.
    for (const id of [4, 10, 11, 12, 104, 110, 111, 112]) {
      this.term.parser.registerOscHandler(id, data => {
        const parts = data.split(';')
        const query = id === 4 ? parts.length % 2 === 0 && parts.every((p,i) => i % 2 === 0 || p === '?')
          : id < 100 && parts.every(p => p === '?')
        return query ? false : unsupported()
      })
    }
    for (const id of [8, 52, 1337]) this.term.parser.registerOscHandler(id, unsupported)
    this.term.parser.registerDcsHandler({final: 'q'}, unsupported)
  }

  get syncDelay() { return this.syncingSince ? Math.max(0, this.syncingSince + 1000 - performance.now()) : 0 }

  get ready() { return this.projecting && !this.stopped }

  remove(viewer: Subscriber) {
    this.viewers.delete(viewer)
    if (this.viewers.size) return
    this.stopped = true
    this.publish()
    this.term.dispose()
    this.release()
  }

  close(reason: string) {
    this.publish()
    // HC can close in the same read as the last DATA. Let queued parser
    // callbacks deliver that output before disposing its subscribers.
    this.term.write('', () => {
      if (this.stopped) return
      this.publish()
      for (const viewer of [...this.viewers]) viewer.close(reason)
      this.stopped = true
    })
  }

  write(bytes: Uint8Array, done: () => void) {
    if (this.stopped) return
    const raw = () => this.viewers.values().next().value?.raw(bytes, done)
    if (bypassParser(this.passthrough, this.queued > 0)) return raw()
    this.queued++
    // APC graphics can span PTY writes and have no xterm parser hook.
    const text = this.tail + Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
    this.tail = text.slice(-2)
    const graphics = text.includes('\x1b_G')
    this.term.write(this.passthrough ? '' : this.utf8.push(bytes), () => {
      this.queued--
      if (this.stopped) return
      if (this.passthrough) return raw()
      if (graphics || this.unsupported || this.term.buffer.active.type !== 'alternate') {
        if (!this.projecting) {
          this.passthrough = graphics || this.unsupported
          return raw()
        }
        // Hold the channel until a replacement is attached. Do not send
        // incremental shell bytes to a viewer with a synthetic screen.
        this.stopped = true
        this.publish()
        for (const viewer of [...this.viewers]) viewer.fallback()
        return
      }
      this.parsedBytes += bytes.length
      this.grid = undefined
      if (!this.projecting) {
        this.projecting = true
        this.publish(this)
      }
      if (!this.term.modes.synchronizedOutputMode) this.syncingSince = 0
      else this.syncingSince ||= performance.now()
      done()
      for (const viewer of this.viewers) viewer.update()
    })
  }

  // Compute at most once per parsed revision, even for multiple viewers.
  snapshot(): Grid | undefined {
    if (!this.ready || this.syncDelay) return
    if (this.grid) return this.grid
    const buf = this.term.buffer.active
    // xterm 6 exposes packed attributes on the reusable cell. Only reuse
    // the previous SGR when both words match and no extended style applies.
    // Fall back to public accessors if the optional fast path is unavailable.
    const cell = buf.getNullCell() as IBufferCell & {
      fg?: number, bg?: number, hasExtendedAttrs?: () => number | boolean
    }
    const packed = typeof cell.fg === 'number' && typeof cell.bg === 'number' &&
      typeof cell.hasExtendedAttrs === 'function'
    let fg: number | undefined, bg: number | undefined, cached = ''
    const next = buf.getNullCell(), tail = buf.getNullCell()
    const rows: string[] = []
    const wrapped: boolean[] = []
    const columns: Columns[] = []
    for (let y = 0; y < this.term.rows; y++) {
      const line = buf.getLine(y)!
      wrapped.push(line.isWrapped)
      let row = '', prev = ''
      let index: Columns
      for (let x = 0; x < this.term.cols; x++) {
        line.getCell(x, cell)
        // ICH inside a wide glyph leaves two erased cells followed by a
        // detached width-zero cell. DOM skips it, WebGL keeps its column.
        // Reproduce the insertion so each renderer sees its native layout.
        const chars = cell.getChars()
        if (!chars && x + 2 < this.term.cols &&
            line.getCell(x + 2, tail)!.getWidth() === 0 && !tail.getChars() && !line.getCell(x + 1, next)!.getChars() &&
            cell.getWidth() === 1 && next.getWidth() === 1 && style(cell) === style(next)) {
          index = null
          const fill = style(cell)
          row += '\x1b[' + style(tail) + 'm界\x1b[D\x1b[' + fill + 'm\x1b[@\x1b[2C'
          prev = fill
          x += 2
          continue
        }
        // A later edit can replace all but the final blank before the
        // orphan. Recreate the insertion one column right, then delete
        // its first blank. Reset before DCH so the right edge stays clean.
        if (!chars && x + 2 < this.term.cols && cell.getWidth() === 1 &&
            line.getCell(x + 1, next)!.getWidth() === 0 && !next.getChars()) {
          index = null
          row += '\x1b[' + style(next) + 'm界\x1b[D\x1b[' + style(cell) + 'm\x1b[@\x1b[D\x1b[m\x1b[P\x1b[2C'
          prev = ''
          x++
          continue
        }
        // Only skip continuations still attached to their leading cell.
        const cacheable = packed && !cell.hasExtendedAttrs!()
        let attr = cached
        if (!cacheable || cell.fg !== fg || cell.bg !== bg) {
          attr = style(cell)
          if (cacheable) {
            fg = cell.fg
            bg = cell.bg
            cached = attr
          }
        }
        const glyph = chars || ' '
        const width = cell.getWidth()
        if (!width) index = null
        if (index === undefined && (attr || width !== 1 || glyph.length !== 1 || glyph.charCodeAt(0) > 126)) {
          index = {glyphs: row.split(''), styles: Array(x).fill('')}
        }
        if (index) {
          index.glyphs.push(glyph)
          index.styles.push(attr)
          if (width === 2) {
            index.glyphs.push('')
            index.styles.push(attr)
          }
        }
        if (width === 2) x++
        if (attr !== prev || (!width && chars)) row += '\x1b[' + attr + 'm'
        prev = attr
        row += glyph
      }
      if (!prev && row.endsWith(' ')) row = row.replace(/ +$/, '')
      columns.push(index)
      rows.push(row)
    }
    const modes = this.term.modes
    const cursor = cup(buf.cursorY, Math.min(this.term.cols - 1, buf.cursorX))
    const flags = `\x1b[?25${this.cursor ? 'h' : 'l'}\x1b[?1${modes.applicationCursorKeysMode ? 'h' : 'l'}` +
      `\x1b[?66${modes.applicationKeypadMode ? 'h' : 'l'}` +
      `\x1b[?2004${modes.bracketedPasteMode ? 'h' : 'l'}`
    return this.grid = {rows, columns, wrapped, cursor, modes: flags}
  }
}

export class ScreenStream {
  private last?: Grid
  private readonly spinner = new Spinner()
  private observed?: Grid
  private updatedAt = 0
  private checkpoint?: ReturnType<typeof setTimeout>
  motion?: (id: number, hint: Motion) => void

  buffered?: () => boolean
  splitPending?: () => boolean
  private readonly sizes = new Map<number, number>()
  // Remember only which rows could differ at each unacknowledged
  // side base. A missed A → B → A change still requires repainting A.
  private readonly touched = new Map<number, number[]>()
  private repairRows?: Set<number>
  private slow = false

  get slowLink() { return this.slow }
  drain() { this.rearm() }

  private interactiveUntil = 0
  private awaitingInputUpdate = false

  interact() {
    this.resetMotion()
    this.interactiveUntil = performance.now() + 300
    this.awaitingInputUpdate = true
    this.rearm()
  }

  private resetMotion() {
    clearTimeout(this.checkpoint)
    this.checkpoint = undefined
    this.observed = undefined
    this.spinner.reset()
  }
  private dirty = false
  private waitingForSync = false
  private timer?: ReturnType<typeof setTimeout>
  private readonly pending = new Map<number, number>()
  private recovering = false
  private repairing = false
  private sentAt = 0
  private interval = 1000 / 60
  private view: View = 'visible'
  private disposed = false
  private readonly subscriber: Subscriber

  constructor(cols: number, rows: number,
    private readonly send: (bytes: Uint8Array, full: boolean, final: boolean, repair: boolean) => number,
    raw: Subscriber['raw'], fallback: Subscriber['fallback'],
    readonly source = new ScreenSource(cols, rows),
    close: Subscriber['close'] = () => {}) {
    this.subscriber = {raw, fallback, close: reason => {
      // DATA and CLOSE can arrive together before the display timer fires.
      // Flush a complete final grid, never a partial synchronized redraw.
      clearTimeout(this.timer)
      // A close on the primary socket can overtake the final side paint.
      if (this.splitPending?.()) {
        this.last = undefined
        this.repairRows = undefined
        this.dirty = true
      }
      if (!this.disposed && this.dirty && this.source.snapshot()) this.paint(true)
      close(reason)
    }, update: () => {
      const afterInput = this.awaitingInputUpdate
      this.awaitingInputUpdate = false
      this.updatedAt = performance.now()
      this.dirty = true
      // If a scheduled paint met an open synchronized update, capture
      // its completion before the next redraw can erase the grid.
      if (this.waitingForSync && !source.syncDelay) {
        clearTimeout(this.timer)
        this.paint()
      } else if (afterInput) this.rearm()
      else this.schedule()
    }}
    source.viewers.add(this.subscriber)
    if (source.ready) this.subscriber.update()
  }

  write(bytes: Uint8Array, done: () => void) { this.source.write(bytes, done) }

  visibility(view: View) {
    this.resetMotion()
    this.view = view
    this.rearm()
  }

  ack(id: number) {
    const sent = this.pending.get(id)
    if (sent === undefined) return false
    this.recovering = false
    this.repairing = false
    for (const current of this.pending.keys()) {
      this.pending.delete(current)
      this.sizes.delete(current)
      this.touched.delete(current)
      if (current === id) break
    }
    // Ordered WebSocket writes allow a chain of up to six deltas. Pace
    // against measured parser RTT without waiting a full RTT per frame.
    const rtt = performance.now() - sent
    this.slow = rtt >= 200 || (this.slow && rtt > 120)
    const target = Math.min(250, Math.max(1000 / 60, rtt / 5))
    this.interval += (target - this.interval) * 0.25
    this.rearm()
    return true
  }

  resync(allowRepair = false) {
    // A client reporting a missing base needs a full snapshot even if
    // an optional repair is already in flight. Allow one upgrade only.
    if (!this.source.ready || (this.recovering && (allowRepair || !this.repairing))) return
    this.resetMotion()
    this.recovering = true
    const eligible = repairAllowed(allowRepair, this.pending.size > 0 && !!this.splitPending?.(),
      this.touched.size === this.pending.size, !this.last || this.last.wrapped.some(Boolean))
    this.repairing = eligible.repair
    this.repairRows = eligible.repair ? new Set([...this.touched.values()].flat()) : undefined
    this.pending.clear()
    this.sizes.clear()
    this.touched.clear()
    if (!this.repairRows) this.last = undefined
    this.dirty = true
    this.rearm()
  }

  private rearm() {
    this.waitingForSync = false
    clearTimeout(this.timer)
    this.timer = undefined
    this.schedule()
  }

  private schedule() {
    // After resync only the replacement snapshot may be in flight. The
    // session watchdog disconnects a visible client if it never answers.
    let bytes = 0
    for (const size of this.sizes.values()) bytes += size
    // Keep one extra slot for an echo on a slow but writable primary.
    const {reserve} = echoReserve(!this.awaitingInputUpdate, performance.now() < this.interactiveUntil,
      this.pending.size === 1, !!this.splitPending?.())
    const blocked = paintBlocked(this.pending.size > 0, this.pending.size >= 6,
      this.slow && !reserve, !!this.buffered?.(), bytes >= 8192).blocked
    const plan = schedulePaint(!this.disposed && this.source.ready, this.dirty, !!this.timer,
      this.view === 'hidden', blocked, this.recovering, this.pending.size > 0)
    if (plan.watchdog) {
      const oldest = this.pending.values().next().value!
      this.timer = setTimeout(() => {
        this.interval = 250
        this.resync()
      }, Math.max(0, oldest + 5000 - performance.now()))
      return
    }
    if (!plan.paint) return
    const delay = this.view === 'thumbnail' ? 333 : this.view === 'background' ? 67 : 0
    const now = performance.now()
    const pace = this.recovering || now < this.interactiveUntil ? 0 : Math.max(delay, this.interval)
    this.timer = setTimeout(() => this.paint(), Math.max(0, this.sentAt + pace - now))
  }

  private paint(final = false) {
    this.timer = undefined
    if (this.disposed || !this.source.ready) return
    const grid = this.source.snapshot()
    this.waitingForSync = !grid
    if (!grid) {
      this.timer = setTimeout(() => this.paint(), Math.ceil(this.source.syncDelay))
      return
    }
    this.dirty = false
    const previous = this.last
    let repair = this.repairRows
    this.repairRows = undefined
    if (repair && grid.wrapped.some(Boolean)) {
      repair = undefined
      this.repairing = false
      this.last = undefined
    }
    let changes = ''
    if (repair && previous) {
      changes = '\x1b[m'
      // Every changed row is cleared and written from column zero.
      // No sparse patch may assume which prefix reached the browser.
      for (let y = 0; y < grid.rows.length; y++) {
        const row = grid.rows[y]!
        if (repair.has(y) || previous.rows[y] !== row) {
          changes += cup(y) + '\x1b[K' + compressRuns(row) + (row.includes('\x1b') ? '\x1b[m' : '')
        }
      }
    } else changes = encodeRows(grid, this.last, this.source.term.cols)
    const modes = !repair && this.last?.modes === grid.modes ? '' : grid.modes
    const now = performance.now()
    const priority = now < this.interactiveUntil
    // Learn from source revisions even when an ACK stalls or the spinner
    // wraps to the last transmitted glyph. ACKs and checkpoints are not ticks.
    const prev = this.observed ?? this.last
    if (grid !== prev) {
      const tick = prev === this.last ? changes : encodeRows(grid, prev, this.source.term.cols)
      if (tick || prev?.modes !== grid.modes || prev?.cursor !== grid.cursor) {
        this.spinner.sample(!priority && prev?.cursor === grid.cursor && prev.modes === grid.modes ? tick : '', this.updatedAt)
      }
      this.observed = grid
    }
    if (!changes && !modes && grid.cursor === this.last?.cursor) return
    const cosmetic = !modes && this.last?.cursor === grid.cursor &&
      (priority ? isSpinnerCell(changes) : this.spinner.matches(changes))
    if (cosmetic && !priority && !final && now < this.spinner.until) {
      // This timer is separate from the display timer. Other changes must
      // always be allowed to interrupt local playback immediately.
      this.dirty = true
      this.checkpoint ??= setTimeout(() => {
        this.checkpoint = undefined
        this.rearm()
      }, Math.ceil(this.spinner.until - now))
      return
    }
    clearTimeout(this.checkpoint)
    this.checkpoint = undefined
    if (deferSpinner(cosmetic, this.pending.size > 0, this.recovering, final).hold) {
      // A single outstanding paint is enough. Retain the newest grid and
      // re-evaluate on ACK or the next write (including input echoes).
      this.dirty = true
      return
    }
    const full = !this.last
    const ansi = (full ? '\x18\x1bc\x1b[?1049h' : '') + '\x1b[?2026h' + changes + grid.cursor + modes + '\x1b[?2026l'
    this.last = grid
    this.sentAt = performance.now()
    const payload = new TextEncoder().encode(ansi)
    const id = this.send(payload, full, final, !!repair)
    if (!id || this.disposed) return
    this.sizes.set(id, payload.length + 9)
    this.pending.set(id, this.sentAt)
    if (this.splitPending?.() && previous && !previous.wrapped.some(Boolean) && !grid.wrapped.some(Boolean)) {
      const rows: number[] = []
      for (let y = 0; y < grid.rows.length; y++) if (previous.rows[y] !== grid.rows[y]) rows.push(y)
      this.touched.set(id, rows)
    }
    if (!final && !priority && cosmetic && this.motion && this.view === 'visible' && id) {
      const hint = this.spinner.learn(now)
      if (hint) this.motion(id, hint)
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.resetMotion()
    clearTimeout(this.timer)
    this.source.remove(this.subscriber)
  }
}
