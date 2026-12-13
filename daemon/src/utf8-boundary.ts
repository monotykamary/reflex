// xterm 6 can lose a split code point when its saved continuation byte is
// 0x80 (e.g. E2 80 | 8D, the joiner in 👩‍💻). Buffer only an incomplete
// UTF-8 suffix. Never decode/re-encode terminal bytes or change invalid data.
export class Utf8Boundary {
  private tail: Uint8Array = new Uint8Array()

  push(bytes: Uint8Array): Uint8Array {
    if (this.tail.length) {
      const joined = new Uint8Array(this.tail.length + bytes.length)
      joined.set(this.tail)
      joined.set(bytes, this.tail.length)
      bytes = joined
      this.tail = new Uint8Array()
    }
    let pos = bytes.length - 1
    const limit = Math.max(0, bytes.length - 3)
    while (pos >= limit && (bytes[pos]! & 0xc0) === 0x80) pos--
    if (pos < limit) return bytes
    const lead = bytes[pos]!
    if (lead < 0xc2 || lead > 0xf4) return bytes
    const length = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
    if (bytes.length - pos >= length) return bytes
    this.tail = new Uint8Array(bytes.subarray(pos))
    return bytes.subarray(0, pos)
  }

  finish() {
    const rest = this.tail
    this.tail = new Uint8Array()
    return rest
  }
}
