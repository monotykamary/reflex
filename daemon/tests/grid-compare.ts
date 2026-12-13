import {Terminal, type IBufferCell} from '@xterm/headless'
import {Unicode11Addon} from '@xterm/addon-unicode11'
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

export {terminal, compare, write}
