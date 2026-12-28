import {expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

test('input is sent once and only a paint of the confirmed row releases the latest edit', () => {
  let now = 1000
  const context = {performance: {now: () => now}, window: {} as any, WebSocket: {OPEN: 1}, setTimeout, clearTimeout}
  for (const file of ['optimistic-echo', 'term']) {
    runInNewContext(readFileSync(new URL('../../web/' + file + '.js', import.meta.url), 'utf8'), context)
  }
  const view = Object.create(context.window.ReflexTerminal.prototype)
  const sent: string[] = []
  const paints = new Set<(range: {start: number; end: number}) => void>()
  const paint = (row: number) => paints.forEach(fn => fn({start: row, end: row}))
  let line = '$ '
  Object.assign(view, {
    connected: true, _hasOutput: true, isRemoteHost: true, optimisticEchoEnabled: true,
    _echoEl: {hidden: true, style: {}}, mountEl: {}, getCellSize: () => ({w: 8, h: 16}),
    ws: {readyState: 1, send: (message: string) => sent.push(JSON.parse(message).data)},
    term: {
      options: {}, refresh() {},
      onRender(fn: (range: {start: number; end: number}) => void) {
        paints.add(fn)
        return {dispose: () => paints.delete(fn)}
      },
    },
    _readEchoScreen: () => ({
      rows: 24, cols: 80, cursorY: 5, cursorX: line.length,
      getRowText: (r: number) => (r === 5 ? line : '').padEnd(80),
      getCell: (r: number, c: number) => ({ch: r === 5 ? line[c] ?? ' ' : ' '}),
    }),
  })
  view._installOptimisticEcho()
  for (const ch of 'ab\x7fc') view.sendInput(ch)
  now += 100
  line = '$ ac'
  view._echo.onOutputApplied()
  expect(paints.size).toBe(1)
  paint(4)
  expect(view._echoEl.hidden).toBe(false)
  view.sendInput('d')
  paint(5)
  expect(view._echoEl.hidden).toBe(false)
  expect(paints.size).toBe(0)
  line += 'd'
  view._echo.onOutputApplied()
  paint(5)
  expect(view._echoEl.hidden).toBe(true)
  expect(paints.size).toBe(0)
  expect(sent).toEqual(['a', 'b', '\x7f', 'c', 'd'])

  // A failed screen read during reflow cannot swallow or replay input.
  let resets = 0
  view._echo = {
    onInput() { throw new Error('screen unavailable') },
    reset() { resets++ },
  }
  view.sendInput('e')
  expect(resets).toBe(1)
  expect(sent.join('')).toBe('ab\x7fcde')
})
