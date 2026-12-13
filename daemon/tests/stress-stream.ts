// bun run tests/stress-stream.ts (from daemon). No live panes or user text.
// Compare the bytes produced by the observer to a second, directly-fed xterm.
import {gzipSync} from 'node:zlib'
import {Terminal, type IBufferCell} from '@xterm/headless'
import {Unicode11Addon} from '@xterm/addon-unicode11'
import {ScreenStream} from '../src/screen-stream.ts'

const enc = new TextEncoder()
const CSI = '\x1b['
const at = (y: number, x: number) => CSI + y + ';' + x + 'H'
const write = (term: Terminal, data: Uint8Array) => new Promise<void>(resolve => term.write(data, resolve))
function terminal(cols: number, rows: number) {
  const term = new Terminal({cols, rows, allowProposedApi: true, logLevel: 'off'})
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  return term
}

function attrs(c: IBufferCell) {
  return [c.getChars() || ' ', c.getWidth(), c.getFgColorMode(), c.getFgColor(), c.getBgColorMode(),
    c.getBgColor(), c.isBold(), c.isItalic(), c.isDim(), c.isUnderline(), c.isBlink(), c.isInverse(),
    c.isInvisible(), c.isStrikethrough(), c.isOverline()]
}

function compare(a: Terminal, b: Terminal) {
  const left = a.buffer.active, right = b.buffer.active
  if (left.type !== right.type || left.cursorY !== right.cursorY ||
    Math.min(a.cols - 1, left.cursorX) !== Math.min(b.cols - 1, right.cursorX))
    return {cursor: [left.cursorX, left.cursorY, right.cursorX, right.cursorY]}
  const l = left.getNullCell(), r = right.getNullCell()
  for (let y = 0; y < a.rows; y++) {
    const line = left.getLine(y)!, other = right.getLine(y)!
    if (line.isWrapped !== other.isWrapped) return {y, wrap: line.isWrapped}
    for (let x = 0; x < a.cols; x++) {
      line.getCell(x, l)
      other.getCell(x, r)
      if ((l.getChars() || ' ') === (r.getChars() || ' ') && l.getWidth() === r.getWidth() &&
          l.isAttributeDefault() && r.isAttributeDefault()) continue
      const expected = attrs(l), actual = attrs(r)
      if (expected.some((v, i) => v !== actual[i])) return {x, y, expected, actual}
    }
  }
}

const sizes = [[20,5],[37,13],[80,24],[132,48]] as const
const count = Number(process.env.STRESS_FRAMES || 300)
const seedBase = Number(process.env.STRESS_SEED ?? 0x51821)
const traces: {cols: number, rows: number, frames: [string,string][]}[] = []
const packetSize = (data: Uint8Array) => 9 + (data.length < 512 ? data.length :
  Math.min(data.length, gzipSync(data, {level:2}).length))
let inputWire = 0, patchWire = 0
let failures = 0, bytes = 0, patches = 0, cells = 0, chunks = 0
for (const [cols, rows] of sizes) {
  let seed = seedBase + cols
  const rand = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  const pick = (options: string[]) => options[rand(options.length)]!
  const reference = terminal(cols, rows), viewer = terminal(cols, rows)
  const frames: [string,string][] = []
  let delta = '', id = 0, errors = 0
  let failWrite: (error: Error) => void = () => {}
  const stream = new ScreenStream(cols, rows, data => {
    delta += new TextDecoder().decode(data)
    return ++id
  }, (data, done) => {
    // The initial alternate-screen CSI can straddle reads. Its prefix
    // goes to the viewer before the first snapshot cancels the parser.
    if (id) failWrite(Error('unexpected raw after projection'))
    delta += new TextDecoder().decode(data)
    done()
  }, () => failWrite(Error('unexpected fallback')))
  // Deterministic virtual display tick. Separate live tests exercise pacing.
  stream.visibility('hidden')
  for (let i = 0; i < count; i++) {
    let input = (i ? '' : CSI + '?1049h') + CSI + '?2026h'
    if (i % 20 === 0) input += CSI + 'm' + CSI + '2J' + CSI + 'H'
    for (let j = 0; j < 6; j++) {
      const x = rand(cols) + 1, y = rand(rows) + 1
      input += at(y,x) + pick([
        CSI+'1;31mred'+CSI+'m', CSI+'K', CSI+'1K', CSI+'2K', CSI+'2P', CSI+'2@',
        CSI+'38;2;58;128;255;48;5;19m色彩'+CSI+'m', 'e\u0301', '🇻🇳', '✈️', '界',
        '🙂', '┌──┐', '👩‍💻', 'running '+i, CSI+'97;104m   '+CSI+'m', CSI+'3X',
        CSI+'7;4;9mtest'+CSI+'m', CSI+'1L', CSI+'1M', CSI+'S', CSI+'T', '█'.repeat(rand(cols)+1),
        at(rows,cols)+'Z', at(rows,cols-1)+'界', '\r\n', CSI+'48;2;40;50;60m'+CSI+'K'+CSI+'m'
      ])
    }
    if (i === 15) input += CSI+'2J'+CSI+'Hhttps://example.com/'+'x'.repeat(cols)+'?end'
    if (i === 4) input += at(1,1)+CSI+'2K\u200bABCD'+at(1,10)+'|'+at(2,1)+CSI+'2KA'+CSI+'31m\u0301B'+CSI+'m'
    if (i === 9) input += at(2,1)+CSI+'2K🦀X'+at(2,7)+CSI+'41m\u200b'+CSI+'mX'
    if (i === 1) input += at(2,1) + CSI+'2K'+CSI+'44m界'+CSI+'mXYZ'+at(2,2)+CSI+'2@'
    input += CSI + (i % 2 ? '?25l' : '?25h') + CSI + '?2026l'
    const payload = enc.encode(input)
    bytes += payload.length
    inputWire += packetSize(payload)
    const direct = write(reference,payload)
    // Arbitrary UTF-8 and CSI boundaries, including one-byte fragments.
    delta = ''
    await new Promise<void>((resolve, reject) => {
      failWrite = reject
      for (let offset=0;offset<payload.length;) {
        const end = Math.min(payload.length, offset+1+rand(29))
        stream.write(payload.subarray(offset,end), end === payload.length ? resolve : () => {})
        chunks++
        offset = end
      }
    })
    await direct
    if (i % 37 === 0) stream.resync()
    stream['paint']()
    if (delta) {
      patches += enc.encode(delta).length
      patchWire += packetSize(enc.encode(delta))
      await write(viewer,enc.encode(delta))
      stream.ack(id)
    }
    if (i < 40) frames.push([input, delta])
    cells += cols * rows
    const mismatch = compare(reference, viewer)
    if (mismatch) {
      errors++
      if (errors <= 3) console.error(JSON.stringify({seedBase,cols,rows,i,mismatch,input}))
    }
  }
  traces.push({cols, rows, frames})
  console.log({cols,rows,frames:count,errors})
  failures += errors
  reference.dispose()
  viewer.dispose()
  stream.dispose()
}
if (process.env.STRESS_TRACE) await Bun.write(process.env.STRESS_TRACE,JSON.stringify(traces))
console.log({chunks,cells,bytes,patches,inputWire,patchWire,failures})
if (failures) process.exitCode = 1
