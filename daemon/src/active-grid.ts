// Bounded alternate-screen model for active sessions. Only interpret paints
// whose effects we can reproduce completely. Shell history, terminal queries,
// private modes and unsupported text always stay on the ordered byte path.
const begin = '\x1b[?2026h\x1b[m'
const end = '\x1b[m\x1b[?2026l'
const enter = '\x1b[?1049h'
const leave = '\x1b[?1049l'
const cup = (y:number,x:number) => '\x1b['+y+';'+x+'H'
const reset = '\x1b[m'
const plainShell = (text:string) => !/[^ -~\r\n]/.test(text.replace(/\x1b\[[0-9;]*[mHJK]/g,''))
type Row = string[] // SGR prefix followed by one ASCII glyph. Empty = erased.
type Grid = Map<number,Row>

export class ActiveGrid {
  private cells: Grid = new Map()
  private cursor = ''
  private alternate = false
  private disabled = false
  private baseline = false
  constructor(private cols:number, private rows:number) {
    this.disabled = cols < 2 || rows < 1 || cols * rows > 65536
  }

  invalidate() {
    this.disabled = true
    this.cells = new Map()
    this.cursor = ''
  }

  // Erase only the live alternate buffer. RIS or another 1049h would
  // destroy saved primary state. Never repair across an uncertain boundary.
  // Updates copy touched rows. Keep a lazy immutable checkpoint so a stalled
  // renderer can skip any number of paints with one bounded repair.
  get ready() { return !!this.cursor && !this.disabled && this.baseline }

  checkpoint() {
    if (!this.ready) return
    const cells = this.cells, cursor = this.cursor
    return () => Buffer.from(this.render(new Map(), true, cells, cursor))
  }

  snapshot() {
    return this.checkpoint()?.()
  }

  private render(old:Grid, full:boolean, cells=this.cells, cursor=this.cursor) {
    let out = begin + (full ? '\x1b[2J' : '')
    let style = ''
    for (const [y,row] of cells) {
      const before = old.get(y)
      if (row === before) continue
      for (let x=0; x<row.length;) {
        if (row[x] === (before?.[x] ?? '')) { x++; continue }
        out += cup(y,x+1)
        if (!row[x]) {
          const start = x
          while (x < row.length && !row[x]) x++
          out += reset + '\x1b[' + (x-start) + 'X'
          style = ''
          continue
        }
        while (x < row.length && row[x]) {
          const cell = row[x++]!
          const next = cell.slice(0,-1)
          if (next !== style) { out += reset + next; style = next }
          out += cell.slice(-1)
          if (row[x] === before?.[x]) break
        }
      }
    }
    return out + cursor + end
  }

  update(bytes:Uint8Array):Uint8Array {
    if (this.disabled || !bytes.length) return bytes
    const bypass = () => { this.invalidate(); return bytes }
    if (bytes.length > 65536) return bypass()
    let text = Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength).toString('latin1')
    let prefix = ''
    if (!this.alternate) {
      const start = text.indexOf(enter)
      if (start < 0) return plainShell(text) ? bytes : bypass()
      if (!plainShell(text.slice(0,start))) return bypass()
      this.alternate = true
      prefix = text.slice(0,start+enter.length)
      text = text.slice(prefix.length)
      if (!text) return bytes
    }
    const exit = text.indexOf(leave)
    if (exit >= 0) {
      // Preserve a final paint and shell prompt verbatim. Validate both
      // sides before allowing another TUI to start on this attachment.
      if (!plainShell(text.slice(exit+leave.length))) return bypass()
      if (exit) this.update(bytes.subarray(prefix.length,prefix.length+exit))
      this.alternate = false
      this.baseline = false
      this.cells = new Map()
      this.cursor = ''
      return bytes
    }
    if (!text.startsWith(begin) || !text.endsWith(end)) return bypass()

    const known = this.baseline
    const old = this.cells
    this.cells = new Map(old)
    const token = /([ -~]+)|\x1b\[([0-9;]{0,32})([HmJK])/y
    let work = 0, erased = false
    for (const frame of text.slice(begin.length,-end.length).split(end+begin)) {
      let x = 0, y = 0, style = ''
      for (let pos=0; pos<frame.length;) {
        token.lastIndex = pos
        const m = token.exec(frame)
        if (!m) return bypass()
        pos = token.lastIndex
        const arg = m[2] ?? ''
        if (m[3] === 'H') {
          if (!/^\d{0,4}(;\d{0,4})?$/.test(arg)) return bypass()
          const parts = arg.split(';')
          y = Number(parts[0]) || 1
          x = Number(parts[1]) || 1
          if (y > this.rows || x > this.cols) return bypass()
        } else if (m[3] === 'm') {
          if (!arg || arg === '0') style = ''
          else {
            if (!/^(?:[0-9]{1,3};)*[0-9]{1,3}$/.test(arg)) return bypass()
            if (arg.startsWith('0;')) style = ''
            style += m[0]
            if (style.length > 48) return bypass()
          }
        } else if (m[3] === 'J') {
          if (arg !== '2' || style || (work += this.rows*this.cols) > 262144) return bypass()
          this.baseline = true
          this.cells = new Map()
          for (const row of old.keys()) this.cells.set(row, Array(this.cols).fill(''))
        } else {
          if (!y || (work += this.cols) > 262144) return bypass()
          let row = this.cells.get(y)
          if (!row || row === old.get(y)) {
            row = row ? row.slice() : Array<string>(this.cols).fill('')
            this.cells.set(y,row)
          }
          if (m[3] === 'K') {
            erased = true
            if (style || !['','0','2'].includes(arg)) return bypass()
            row.fill('',arg === '2' ? 0 : x-1)
          } else {
            if (x + m[0].length > this.cols) return bypass()
            for (const ch of m[0]) row[x++ - 1] = style + ch
          }
        }
      }
      if (!y) return bypass()
      this.cursor = cup(y,x)
    }
    // The first ED establishes the entire buffer, including previously
    // unknown rows. It must reach the viewer intact.
    if (!known && (this.baseline || erased)) return bytes
    const patch = prefix + this.render(old,false)
    return patch.length < bytes.length ? Buffer.from(patch) : bytes
  }
}
