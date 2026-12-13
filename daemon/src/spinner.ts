// A candidate is a *generated grid patch*, never raw PTY data. Only one
// addressed glyph with stable styling, cursor and modes can be disposable.
const cell = /^(\x1b\[[0-9;]*H(?:\x1b\[[0-9;:]*m)?)([✻✽✶✳✢✣⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏])(\x1b\[m)?$/
export function isSpinnerCell(patch: string) {
  return patch.length <= 96 && cell.test(patch)
}

export type Motion = {glyphs: string; ms: number}

export class Spinner {
  private key = ''
  private sequence = ''
  private last = 0
  private step = 0
  private cycle = ''
  until = 0

  reset() {
    this.key = this.sequence = this.cycle = ''
    this.until = this.step = this.last = 0
  }

  sample(patch: string, now: number) {
    const match = patch.length <= 96 && cell.exec(patch)
    if (!match) { this.reset(); return false }
    const key = match[1] + (match[3] ?? '')
    const glyph = match[2]!
    const gap = now - this.last
    if (key !== this.key || gap < 45 || gap > 250 ||
        (this.step && Math.abs(this.step - gap) > this.step * 0.45)) this.reset()
    if (this.cycle && this.cycle[0] !== glyph) this.reset()
    if (this.cycle) this.cycle = this.cycle.slice(1) + glyph
    this.key = key
    if (this.sequence) this.step = this.step ? this.step * 0.75 + gap * 0.25 : gap
    this.last = now
    this.sequence = (this.sequence + glyph).slice(-20)
    return true
  }

  // Learn only after seeing the same sequence twice. Each lease ends
  // with a real server paint or a return to its authoritative base.
  learn(now: number): Motion | undefined {
    if (now - this.last > 1.5 * this.step) return
    for (let n = 3; n <= this.sequence.length / 2; n++) {
      const glyphs = this.sequence.slice(-n)
      if (glyphs !== this.sequence.slice(-2*n,-n) || new Set(glyphs).size < 3) continue
      this.cycle = glyphs
      this.until = now + 1200
      return {glyphs, ms: Math.round(this.step)}
    }
  }

  matches(patch: string) {
    const match = patch.length <= 96 && cell.exec(patch)
    return !!match && this.key === match[1] + (match[3] ?? '') && this.sequence.endsWith(match[2]!)
  }
}

// A batching hint only. Raw bytes are never synthesized or discarded.
// A query, another glyph, a split control or changed text breaks the run.
export function spinnerEnvelope(bytes: Uint8Array) {
  if (bytes.length < 8 || bytes.length > 512 || !bytes.includes(27)) return
  const text = new TextDecoder().decode(bytes)
  if (!/^(?:\x1b\[[0-9;:?]*[HmhlK]|[ -~])*[✻✽✶✳✢✣⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?:\x1b\[[0-9;:?]*[HmhlK]|[ -~])*$/.test(text)) return
  return text.replace(/[^\x00-\x7f]/, '\u0000')
}
