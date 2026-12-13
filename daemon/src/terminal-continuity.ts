// Positions count uncompressed bytes handed to xterm. A token names one
// attachment and one origin. Never infer a position from socket read-ahead.
const limit = 1 << 20
const enter = Buffer.from('\x1b[?1049h')
const leave = Buffer.from('\x1b[?1049l')

export class TerminalContinuity {
  readonly token = crypto.randomUUID()
  private offset = 0
  private floor = 0
  private tail: Buffer[] = []
  private head = 0
  private history: Buffer[] | undefined = []
  private size = 0
  private sent = 0
  private prefix?: Buffer

  append(bytes: Uint8Array, snapshot?: () => Uint8Array) {
    const copy = Buffer.from(bytes)
    this.offset += copy.length
    this.tail.push(copy)
    while (this.offset - this.floor > limit || this.tail.length - this.head > 4096) {
      this.floor += this.tail[this.head]!.length
      this.tail[this.head++] = Buffer.alloc(0)
    }
    if (this.head >= 256) {
      this.tail = this.tail.slice(this.head)
      this.head = 0
    }
    if (!this.history) return
    if (copy.length > limit) { this.history = this.prefix = undefined; return }
    // Capture the primary buffer and the switch itself. Only a validated
    // alternate grid may replace what follows it. Keep all other bytes,
    // including partial control strings, mode changes and saved cursors.
    if (copy.includes(leave)) this.prefix = undefined
    const start = copy.lastIndexOf(enter)
    if (start >= 0 && start > copy.lastIndexOf(leave) && this.size + start + enter.length <= limit) {
      this.prefix = Buffer.concat([...this.history, copy.subarray(0, start + enter.length)])
    }
    this.history.push(copy)
    this.size += copy.length
    if (!this.sent && this.prefix && snapshot && (this.size > 256 * 1024 || this.history.length > 1024)) {
      const grid = snapshot()
      if (grid.length + this.prefix.length < this.size) {
        this.history = [this.prefix, Buffer.from(grid)]
        this.size = grid.length + this.prefix.length
      }
    }
    if (this.size > limit || this.history.length > 4096) this.prefix = this.history = undefined
  }

  // Only complete parser writes can have been acknowledged by this client.
  suffix(position: number) {
    if (!Number.isSafeInteger(position) || position < this.floor || position > this.offset) return
    let at = this.floor
    for (let i = this.head; i < this.tail.length; i++) {
      if (position === at) return Buffer.concat(this.tail.slice(i))
      at += this.tail[i]!.length
    }
    if (position === at) return Buffer.alloc(0)
  }

  detach() { this.sent = this.size }

  checkpoint() {
    return this.history && coldHistory(Buffer.concat(this.history), this.sent)
  }

  // Preserve the cold checkpoint across a successful warm handoff. The
  // replacement stream counts its suffix from zero under a new capability.
  rotate(payload: Buffer) {
    const next = new TerminalContinuity()
    next.history = this.history
    next.size = this.size
    next.prefix = this.prefix
    if (payload.length) {
      next.tail.push(payload)
      next.offset = payload.length
    }
    return next
  }
}

// Cold restoration reconstructs a screen. Avoid repeating completed effects
// already offered to the previous socket. Leave unfinished controls and all
// newly queued output intact. Warm restoration always uses exact byte offsets.
function coldHistory(bytes: Buffer, sent: number) {
  let start = 0, out = 0
  const omit = (from: number, end: number) => {
    out += bytes.copy(bytes, out, start, from)
    start = end
  }
  for (let i = 0; i < sent; i++) {
    if (bytes[i] === 7) {
      omit(i, i + 1)
      continue
    }
    if (bytes[i] !== 27 || i + 1 >= sent) continue
    const kind = bytes[i + 1]!
    // OSC, DCS, APC, PM and SOS can contain data that looks like a bell.
    if (kind !== 93 && kind !== 80 && kind !== 95 && kind !== 94 && kind !== 88) continue
    const osc = kind === 93, from = i
    const clipboard = osc && bytes[i+2] === 53 && bytes[i+3] === 50 && bytes[i+4] === 59
    for (i += 2; i < sent; i++) {
      const c = bytes[i]
      if (c === 24 || c === 26) break
      if (c === 27) {
        if (i + 1 >= sent || bytes[i+1] !== 92) { i--; break }
        i++
      } else if (!osc || c !== 7) continue
      if (clipboard) omit(from, i + 1)
      break
    }
  }
  if (!start) return bytes
  out += bytes.copy(bytes, out, start)
  return bytes.subarray(0, out)
}
