// Active viewers keep their real PTY, scrollback, query responder and input
// modes. Only project complete, explicit, non-wrapping rows. All other bytes
// reach xterm unchanged. No parser state or query replies are synthesized.
const begin = '\x1b[?2026h\x1b[m'
const end = '\x1b[m\x1b[?2026l'
const enter = '\x1b[?1049h'
const leave = '\x1b[?1049l'
const cup = (y:number,x:number) => '\x1b['+y+';'+x+'H'

export class ActiveGrid {
  private previous = new Map<number,string>()
  private alternate = false
  private disabled = false
  constructor(private cols:number,private rows:number) {}

  invalidate() {
    this.disabled = true
    this.previous.clear()
  }

  update(bytes:Uint8Array) {
    if (this.disabled || !bytes.length) return bytes
    const text = Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength).toString('latin1')
    if (text === enter || text === leave) {
      this.previous.clear()
      this.alternate = text === enter
      return bytes
    }
    if (!this.alternate || !text.startsWith(begin) || !text.endsWith(end) || bytes.length > 65536) {
      this.previous.clear()
      // Exclude mode changes and partial escapes, including string controls
      // which could contain a false alternate-screen entry.
      if (/[^ -~\r\n]/.test(text.replace(/\x1b\[[0-9;]*[mHJK]/g,''))) this.invalidate()
      return bytes
    }

    const next = new Map<number,string>()
    const record = /\x1b\[([1-9]\d{0,3});([1-9]\d{0,3})H([ -~]*)/y
    let pos = begin.length, patch = begin, cursor = ''
    while (pos < text.length-end.length) {
      record.lastIndex = pos
      const match = record.exec(text)
      if (!match) { this.invalidate(); return bytes }
      pos = record.lastIndex
      const y = Number(match[1]), x = Number(match[2]), line = match[3]!
      if (y > this.rows || x+line.length > this.cols || (line && (x !== 1 || next.has(y)))) {
        this.invalidate()
        return bytes
      }
      cursor = cup(y,x+line.length)
      if (!line) continue
      next.set(y,line)
      const old = this.previous.get(y) ?? ''
      let lo = 0, hi = line.length
      while (lo < hi && line[lo] === old[lo]) lo++
      while (hi > lo && line[hi-1] === old[hi-1]) hi--
      if (hi > lo) patch += cup(y,lo+1)+line.slice(lo,hi)
    }
    if (!cursor || pos !== text.length-end.length) { this.invalidate(); return bytes }
    this.previous = next
    patch += cursor+end
    return patch.length < bytes.length ? Buffer.from(patch) : bytes
  }
}
