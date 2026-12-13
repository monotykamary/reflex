import type {ServerWebSocket} from 'bun'
import {TermWsSession} from '../src/term-ws.ts'
import {expect, test} from 'bun:test'
import {ScreenStream} from '../src/screen-stream.ts'
import {CoreChannel, type CoreStreamClient} from '../src/core-stream.ts'
import {Terminal} from '@xterm/headless'

function fixture() {
  const frames: {ansi: string, full: boolean}[] = []
  const raw: string[] = []
  let fallback = false
  const screen = new ScreenStream(40, 6, (bytes, full) =>
    frames.push({ansi: new TextDecoder().decode(bytes), full}),
    (bytes, done) => { raw.push(new TextDecoder().decode(bytes)); done() },
    () => { fallback = true })
  const write = (text: string) => new Promise<void>(resolve => screen.write(new TextEncoder().encode(text), resolve))
  return {frames, raw, screen, write, fallback: () => fallback}
}

test('headless observer preserves normal bytes, coalesces and restores an alternate screen', async () => {
  const {frames, raw, screen, write, fallback} = fixture()
  const viewer = new Terminal({cols: 40, rows: 6, allowProposedApi: true})
  try {
    await write('shell\r\n')
    expect(raw).toEqual(['shell\r\n'])
    await write('\x1b[?1049h\x1b[?2026h\x1b[Hstable\x1b[2;1Hpartial')
    await Bun.sleep(60)
    expect(frames.length).toBe(0)
    await write('\x1b[2;1Hcomplete\x1b[?2026l')
    await Bun.sleep(60)
    expect(frames[0]?.full).toBe(true)
    await write('\x1b[?2026h\x1b[2;1Hobsolete')
    await write('\x1b[2;1H\x1b[K\x1b[38;2;255;32;1m界\x1b[?25l\x1b[?2026l')
    await Bun.sleep(60)
    expect(frames.length).toBe(2)
    screen.ack(123)
    screen.ack(1)
    await Bun.sleep(80)
    expect(frames.length).toBe(2)
    expect(frames[1]!.full).toBe(false)
    expect(frames[1]!.ansi).not.toContain('stable')
    expect(frames[1]!.ansi).toContain('\x1b[?25l')
    for (const f of frames) await new Promise<void>(resolve => viewer.write(f.ansi, resolve))
    const buf = viewer.buffer.active
    expect(buf.getLine(0)?.translateToString(true)).toBe('stable')
    expect(buf.getLine(1)?.translateToString(true)).toBe('界')
    expect(buf.getLine(1)?.getCell(0)?.getFgColor()).toBe(0xff2001)
    screen.visibility('hidden')
    screen.ack(2)
    await write('\x1b[3;1Hlatest')
    await Bun.sleep(100)
    expect(frames.length).toBe(2)
    screen.visibility('visible')
    screen.resync()
    await Bun.sleep(80)
    expect(frames[2]?.full).toBe(true)
    expect(frames[2]?.ansi).toContain('latest')
    screen.write(new TextEncoder().encode('\x1b[?1049l'), () => {})
    await Bun.sleep(30)
    expect(fallback()).toBe(true)
  } finally {
    screen.dispose()
    viewer.dispose()
  }
})

test('credit waits for parser completion and cannot be returned twice or after close', async () => {
  const sends: number[] = []
  const channel = new CoreChannel({_send: (_: number, k: number) => sends.push(k), _forget() {}} as unknown as CoreStreamClient)
  channel.channel = 1
  let credit = () => {}
  channel.start({consume: (_, done) => {credit = done}, onData() {throw Error()}, onClose() {}})
  channel._got(0, new Uint8Array([42]))
  expect(sends).toEqual([])
  credit()
  credit()
  await Promise.resolve()
  channel._got(0, new Uint8Array([43]))
  channel.close()
  credit()
  expect(sends).toEqual([1, 2])
})


test('wire generation, snapshot recovery, resize, takeover and stale ACK isolation', async () => {
  const packets: Uint8Array[] = []
  const credits: number[] = []
  const channels: CoreChannel[] = []
  const core = {
    _send(ch: number, kind: number) { if (kind === 1) credits.push(ch) },
    _forget() {},
    async attach() {
      const channel = new CoreChannel(core as unknown as CoreStreamClient)
      channel.channel = channels.push(channel)
      return channel
    }
  }
  const ws = {
    sendText() {},
    sendBinary(packet: Uint8Array) { return packets.push(packet) }
  }
  const session = new TermWsSession(ws as unknown as ServerWebSocket<unknown>, 't1', 40, 6, {
    coreSock: '', herdrSock: '', machinesDir: '', linkSock: '', noteAction() {},
    stream: 'screen-v1', coreStream: core as unknown as CoreStreamClient
  })
  const emit = (value: string) => channels.at(-1)!._got(0, new TextEncoder().encode(value))
  const message = (type: string, id?: number) => session.onMessage(JSON.stringify({type, id}))
  try {
    await session['attachCore'](false, 40, 6)
    emit('\x1b[?1049hhello')
    await Bun.sleep(70)
    expect(Array.from(packets[0]!.slice(0, 9))).toEqual([1,1,0,0,0,0,0,0,0])
    expect(session['inReplay']).toBe(true)
    await message('applied', 1)
    expect(session['inReplay']).toBe(false)
    emit('!')
    await Bun.sleep(80)
    expect(Array.from(packets[1]!.slice(0, 9))).toEqual([2,2,0,0,0,1,0,0,0])
    await message('resync')
    await Bun.sleep(80)
    expect(packets[2]![0]).toBe(1)
    await session['attachCore'](false, 50, 8)
    emit('\x1b[?1049hnew size')
    await Bun.sleep(70)
    expect(packets[3]![0]).toBe(1)
    await message('take')
    emit('raw')
    await Bun.sleep(15)
    expect(new TextDecoder().decode(packets[4]!.slice(9))).toBe('raw')
    expect(packets[4]![0]).toBe(0)
    await message('applied', 4)
    expect(credits).toEqual([1,1,2])
    await message('applied', 5)
    expect(credits).toEqual([1,1,2,3])
  } finally { session.close() }
})

test('browser accepts legacy bytes, acknowledges parsed frames and requests recovery on base mismatch', async () => {
  const vm = await import('node:vm')
  const sent: unknown[] = []
  const writes: number[][] = []
  let applied: (() => void) | undefined
  let message!: (ev: {data: unknown}) => void
  let close!: () => Promise<void>
  class Socket {
    static OPEN = 1
    readyState = 1
    addEventListener(name: string, fn: typeof message) { if (name === 'message') message = fn
      if (name === 'close') close = fn as unknown as typeof close
    }
    send(text: string) { sent.push(JSON.parse(text)) }
  }
  const ctx = {window: {} as any, location: {protocol: 'https:', host: 'example.org'},
    document: {hasFocus: () => true}, setTimeout, clearTimeout, URLSearchParams, WebSocket: Socket, Blob, Response, DecompressionStream, clearInterval, ArrayBuffer, Uint8Array, DataView}
  vm.runInNewContext(await Bun.file(import.meta.dir + '/../../web/term.js').text(), ctx)
  const ctrl = Object.assign(Object.create(ctx.window.ReflexTerminal.prototype), {
    pane: 't1', getToken: () => '', getStreamMode: () => 'screen', onConnectionChange() {},
    computeFittedGrid: () => ({cols: 40, rows: 6}), _nerdFontRequested: true,
    term: {write(bytes: Uint8Array, cb?: () => void) { writes.push([...bytes]); applied = cb }}
  })
  ctrl._connect()
  message({data: Uint8Array.of(42).buffer})
  message({data: '{"type":"stream","version":1}'})
  message({data: Uint8Array.of(1,1,0,0,0,0,0,0,0,43).buffer})
  expect(sent).toEqual([{type: 'visibility', view: 'visible'}])
  applied!()
  await Bun.sleep(15)
  message({data: Uint8Array.of(2,3,0,0,0,2,0,0,0,44).buffer})
  message({data: Uint8Array.of(2,4,0,0,0,3,0,0,0,44).buffer})
  expect(writes).toEqual([[42],[43]])
  expect(sent.slice(1)).toEqual([{type: 'applied', id: 1}, {type: 'resync'}])
  // Close immediately behind a compressed snapshot and its plain delta.
  const data = Bun.gzipSync(Uint8Array.of(45))
  message({data: Uint8Array.of(129,4,0,0,0,0,0,0,0,...data).buffer})
  message({data: Uint8Array.of(2,5,0,0,0,4,0,0,0,46).buffer})
  ctrl.ws.readyState = 3
  Object.assign(ctx.document, {hidden: true})
  await close()
  expect(writes).toEqual([[42],[43],[45],[46]])
  expect(ctrl.ws).toBeNull()
})

test('six ordered updates can be in flight, then only the latest grid is sent', async () => {
  const {frames, screen, write} = fixture()
  try {
    await write('\x1b[?1049h')
    for (let i = 0; i < 9; i++) {
      await write('\x1b[Htick-' + i)
      await Bun.sleep(35)
    }
    expect(frames.length).toBe(6)
    screen.ack(1234)
    await Bun.sleep(30)
    expect(frames.length).toBe(6)
    screen.ack(6)
    await Bun.sleep(60)
    expect(frames.length).toBe(7)
    const viewer = new Terminal({cols: 40, rows: 6, allowProposedApi: true})
    try {
      for (const frame of frames) await new Promise<void>(resolve => viewer.write(frame.ansi, resolve))
      expect(viewer.buffer.active.getLine(0)?.translateToString(true)).toBe('tick-8')
      expect(frames[6]?.ansi).not.toContain('tick-')
    } finally { viewer.dispose() }
  } finally { screen.dispose() }
})

test('unsupported controls trigger fallback, ANSI palette and input modes survive projection', async () => {
  const {frames, screen, write, fallback} = fixture()
  try {
    await write('\x1b[?1049h\x1b[?2004h\x1b[?1h\x1b[1;31mred')
    await Bun.sleep(50)
    expect(frames[0]?.ansi).toContain('\x1b[0;1;31mred')
    expect(frames[0]?.ansi).toContain('\x1b[?2004h')
    expect(frames[0]?.ansi).toContain('\x1b[?1h')
    screen.write(new TextEncoder().encode('\x1b[?1000h'), () => {})
    await Bun.sleep(30)
    expect(fallback()).toBe(true)
  } finally { screen.dispose() }
})

test('shared observer survives first viewer departure and isolates broken sockets', async () => {
  const channels: CoreChannel[] = []
  const closed: number[] = []
  const core = {
    _send(ch: number, kind: number) { if (kind === 2) closed.push(ch) },
    _forget() {},
    async attach() {
      const channel = new CoreChannel(core as unknown as CoreStreamClient)
      channel.channel = channels.push(channel)
      return channel
    }
  }
  const make = (sendBinary: (b: Uint8Array) => number) => new TermWsSession(
    {sendText() {}, sendBinary, close() {}} as unknown as ServerWebSocket<unknown>, 't2', 60, 8, {
      coreSock: '', herdrSock: '', machinesDir: '', linkSock: '', noteAction() {},
      stream: 'screen-v1', coreStream: core as unknown as CoreStreamClient
    })
  const packets: Uint8Array[] = []
  const a = make(() => 1)
  const b = make(bytes => packets.push(bytes))
  const broken = make(() => { throw Error('socket closed') })
  try {
    await a['attachCore'](false, 60, 8)
    channels[0]!._got(0, new TextEncoder().encode('\x1b[?1049hshared'))
    await Bun.sleep(60)
    await b['attachCore'](false, 60, 8)
    await broken['attachCore'](false, 60, 8)
    await Bun.sleep(60)
    expect(channels.length).toBe(1)
    a.close()
    expect(closed.length).toBe(0)
    channels[0]!._got(0, new TextEncoder().encode('healthy'))
    await Bun.sleep(60)
    expect(packets.length).toBe(2)
    expect(new TextDecoder().decode(packets[1])).toContain('healthy')
    b.close()
    expect(closed).toEqual([1])
  } finally { a.close(); b.close(); broken.close() }
})

test('raw replay waits for cumulative renderer credit and compresses just terminal packets', async () => {
  const packets: Uint8Array[] = []
  const controls: string[] = []
  const credit: number[] = []
  const channel = new CoreChannel({
    _send(_: number, kind: number, b: Uint8Array) { if (kind === 1) credit.push(new DataView(b.buffer).getUint32(0, true)) }, _forget() {}
  } as unknown as CoreStreamClient)
  channel.channel = 1
  const ws = {sendText(text: string) { controls.push(JSON.parse(text).type) },
    sendBinary(packet: Uint8Array) {return packets.push(packet)}}
  const session = new TermWsSession(ws as unknown as ServerWebSocket<unknown>, 't1', 40, 6, {
    coreSock: '', herdrSock: '', machinesDir: '', linkSock: '', noteAction() {},
    stream: 'screen-v1', gzip: true, coreStream: {attach: async () => channel} as unknown as CoreStreamClient
  })
  try {
    await session['attachCore'](true, 40, 6)
    for (let i = 0; i < 16; i++) channel._got(0, new Uint8Array(1024).fill(65))
    await Bun.sleep(20)
    channel._got(0, new Uint8Array([97]))
    await Bun.sleep(90)
    expect(packets.length).toBe(2)
    expect(packets[0]![0]).toBe(128)
    expect(Bun.gunzipSync(new Uint8Array(packets[0]!.subarray(9))).length).toBe(16384)
    expect(packets[1]![0]).toBe(0)
    expect(controls).not.toContain('replay-end')
    expect(credit).toEqual([])
    await session.onMessage('{"type":"applied","id":2}')
    expect(credit).toEqual([16385])
    await Bun.sleep(90)
    expect(controls).toContain('replay-end')
  } finally { session.close() }
})

test('a failed channel callback leaves other channels running', async () => {
  const sent: number[] = []
  const core = {_send: (id: number) => sent.push(id), _forget() {}} as unknown as CoreStreamClient
  const failing = new CoreChannel(core), healthy = new CoreChannel(core)
  failing.channel = 1
  healthy.channel = 2
  let received = 0
  failing.start({consume() { throw Error('socket gone') }, onData() {}, onClose() {throw Error()}})
  healthy.start({onData(bytes) { received += bytes.length }, onClose() {}})
  failing._got(0, Uint8Array.of(1))
  healthy._got(0, Uint8Array.of(2))
  await Promise.resolve()
  expect(received).toBe(1)
  expect(sent).toEqual([1,2])
})

test('leaving alternate screen opens replacement before detaching original', async () => {
  const closed: number[] = []
  let replace!: (channel: CoreChannel) => void
  const core = {
    _send(id: number, kind: number) { if (kind === 2) closed.push(id) }, _forget() {},
    attach: async () => first
  }
  const first = new CoreChannel(core as unknown as CoreStreamClient)
  const second = new CoreChannel(core as unknown as CoreStreamClient)
  first.channel = 1
  second.channel = 2
  const packets: number[] = []
  const ws = {sendText() {}, sendBinary(bytes: Uint8Array) {return packets.push(bytes[0]!)}}
  const session = new TermWsSession(ws as unknown as ServerWebSocket<unknown>, 't2', 60, 8, {
    coreSock: '', herdrSock: '', machinesDir: '', linkSock: '', noteAction() {},
    stream: 'screen-v1', coreStream: core as unknown as CoreStreamClient
  })
  try {
    await session['attachCore'](false, 60, 8)
    first._got(0, new TextEncoder().encode('\x1b[?1049hhello'))
    await Bun.sleep(50)
    core.attach = () => new Promise<CoreChannel>(resolve => { replace = resolve })
    first._got(0, new TextEncoder().encode('\x1b[?1049l'))
    await Bun.sleep(40)
    expect(closed).toEqual([])
    replace(second)
    await Bun.sleep(10)
    expect(closed).toEqual([1])
    second._got(0, new TextEncoder().encode('back to shell'))
    await Bun.sleep(20)
    expect(packets).toEqual([1, 0])
  } finally { session.close() }
})

test('all UTF-8 split points preserve joiners, combining marks and following columns', async () => {
  const {screen, frames} = fixture()
  const data = new TextEncoder().encode('👩‍💻é 界⠼ ⠀✓')
  try {
    screen.visibility('hidden')
    const push = (bytes: Uint8Array) => new Promise<void>(resolve => screen.write(bytes, resolve))
    await push(new TextEncoder().encode('\x1b[?1049h'))
    for (let split = 1; split < data.length; split++) {
      await push(new TextEncoder().encode('\x1b[H\x1b[2K'))
      await push(data.subarray(0, split))
      await push(data.subarray(split))
      screen.resync()
      screen['paint']()
      expect(frames.at(-1)!.ansi).toContain('👩‍💻é 界⠼ ⠀✓')
      screen.ack(frames.length)
    }
  } finally { screen.dispose() }
})

test('a final paint is not dropped when the core closes immediately after DATA', async () => {
  const events: string[] = []
  const stream = new ScreenStream(40, 6, data => {
    events.push(new TextDecoder().decode(data).includes('finished') ? 'finished' : 'stale')
    return 1
  }, () => {}, () => {}, undefined, () => { events.push('closed'); stream.dispose() })
  stream.write(new TextEncoder().encode('\x1b[?1049hfinished'), () => {})
  stream.source.close('exited')
  await Bun.sleep(60)
  expect(events).toEqual(['finished','closed'])
})

test('out-of-order resize completions never repaint an obsolete geometry', async () => {
  const opens: ((channel: CoreChannel) => void)[] = []
  const detached = new Set<number>()
  const core = {
    _send(id: number, kind: number) { if (kind === 2) detached.add(id) }, _forget() {},
    attach: () => new Promise<CoreChannel>(resolve => opens.push(resolve))
  }
  const seen: number[] = []
  const packets: string[] = []
  const ws = {
    sendText(text: string) {
      const m = JSON.parse(text)
      if (m.type === 'replay-start') seen.push(m.cols)
    },
    sendBinary(packet: Uint8Array) { return packets.push(new TextDecoder().decode(packet.subarray(9))) }
  }
  const session = new TermWsSession(ws as unknown as ServerWebSocket<unknown>, 't1', 40, 6, {
    coreSock: '', herdrSock: '', machinesDir: '', linkSock: '', noteAction() {},
    stream: 'screen-v1', coreStream: core as unknown as CoreStreamClient
  })
  const count = 128
  try {
    const waits = Array.from({length: count}, (_, i) => session['attachCore'](false, 40+i, 6))
    for (let i = 0; i < count; i++) {
      const index = (i * 53 + 41) % count
      const channel = new CoreChannel(core as unknown as CoreStreamClient)
      channel.channel = index + 1
      channel._got(0, new TextEncoder().encode('\x1b[?1049hgeometry-' + (40+index)))
      opens[index]!(channel)
    }
    await Promise.all(waits)
    await Bun.sleep(65)
    expect(seen).toEqual([167])
    expect(packets.length).toBe(1)
    expect(packets[0]).toContain('geometry-167')
    expect(detached.size).toBe(count-1)
    expect(detached.has(count)).toBe(false)
  } finally { session.close() }
  expect(detached.size).toBe(count)
})

test('fallback preserves FIFO when a third chunk arrives inside the first callback', async () => {
  const log: string[] = []
  const enc = new TextEncoder()
  const stream = new ScreenStream(40,6, () => 1, (bytes, done) => {
    log.push(new TextDecoder().decode(bytes))
    done()
  }, () => {})
  try {
    await new Promise<void>(resolve => {
      stream.write(enc.encode('\x1b[2 qFIRST'), () => stream.write(enc.encode('THIRD'), resolve))
      stream.write(enc.encode('SECOND'), () => {})
    })
    expect(log).toEqual(['\x1b[2 qFIRST','SECOND','THIRD'])
  } finally { stream.dispose() }
})

test('non-projectable styles and palette mutations use the byte path', async () => {
  for (const control of ['\x1b[4:3m','\x1b[21m','\x1b[38:5:196;58:5:21;4m','\x1b[?12l',
    '\x1b]4;1;rgb:00/ff/00\x07','\x1b]110\x07']) {
    const {screen, raw, write} = fixture()
    try {
      const text = '\x1b[?1049h' + control + 'text'
      await write(text)
      expect(raw).toEqual([text])
    } finally { screen.dispose() }
  }
})

test('nested redraws keep the original deadline and soft reset shows the cursor', async () => {
  const {screen, frames, write} = fixture()
  try {
    await write('\x1b[?1049h\x1b[?25l\x1b[!p\x1b=\x1b[?2026h')
    const start = screen.source['syncingSince']
    await write('\x1b[?2026hframe')
    expect(screen.source['syncingSince']).toBe(start)
    expect(screen.source.snapshot()).toBeUndefined()
    await write('\x1b[?2026l')
    await Bun.sleep(60)
    expect(frames[0]?.ansi).toContain('\x1b[?25h')
    expect(frames[0]?.ansi).toContain('\x1b[?66h')
  } finally { screen.dispose() }
})

test('an overdue paint captures the complete grid between consecutive redraws', async () => {
  const {write, frames, screen} = fixture()
  try {
    await write('\x1b[?1049h\x1b[?2026hpartial')
    await Bun.sleep(60)
    expect(frames).toHaveLength(0)
    const completed = write('\x1b[Hfinished\x1b[?2026l')
    const following = write('\x1b[?2026h\x1b[2J')
    await Promise.all([completed,following])
    expect(frames).toHaveLength(1)
    expect(frames[0]?.ansi).toContain('finished')
  } finally { screen.dispose() }
})

test('wrap-only changes, erased continuations and early wide wraps survive resync', async () => {
  const {frames, screen, write} = fixture()
  const term = new Terminal({cols:40,rows:6,allowProposedApi:true})
  screen.visibility('hidden')
  const step = async (input: string, wrapped: boolean) => {
    const first = frames.length
    await write(input)
    screen['paint']()
    expect(frames.length).toBe(first + 1)
    await new Promise<void>(resolve => term.write(frames[first]!.ansi, resolve))
    screen.ack(frames.length)
    const buf = term.buffer.active
    expect(buf.getLine(1)?.isWrapped).toBe(wrapped)
    for (const y of [0,1])
      expect(buf.getLine(y)?.translateToString(true)).toEqual(screen.source.term.buffer.active.getLine(y)?.translateToString(true))
  }
  try {
    await step('\x1b[?1049h' + 'a'.repeat(40) + 'tail', true)
    await step('\x1b[2;1H\x1b[2Ktail', false)
    await step('\x1b[1;40Hatail', true)
    await step('\x1b[1K', true)
    await step('\x1b[H\x1b[2J' + 'b'.repeat(39) + '界', true)
    screen.resync()
    await step('\x1b[m', true)
  } finally { screen.dispose(); term.dispose() }
})

test('sparse edits on a styled wide row retain neighboring cells', async () => {
  const {screen, frames, write} = fixture()
  const viewer = new Terminal({cols:40, rows:6, allowProposedApi:true})
  screen.visibility('hidden')
  try {
    for (const edit of ['\x1b[?1049h\x1b[1;31m界'+'a'.repeat(32)+'\x1b[m', '\x1b[1;10H\x1b[44m色\x1b[m']) {
      await write(edit)
      screen['paint']()
      await new Promise<void>(resolve => viewer.write(frames.at(-1)!.ansi, resolve))
    }
    expect(frames[1]?.ansi).not.toContain('aaaa')
    const line = viewer.buffer.active.getLine(0)!
    expect(line.getCell(9)?.getChars()).toBe('色')
    expect(line.getCell(9)?.getBgColor()).toBe(4)
    expect(line.getCell(11)?.getFgColor()).toBe(1)
    expect(line.getCell(0)?.getWidth()).toBe(2)
  } finally {screen.dispose(); viewer.dispose()}
})

test('expensive scrolling switches only the affected observer to ordered bytes', async () => {
  const channels: CoreChannel[] = []
  const core = {
    _send() {}, _forget() {},
    async attach() {
      const ch = new CoreChannel(core as unknown as CoreStreamClient)
      ch.channel = channels.push(ch)
      return ch
    }
  }
  const packets: number[] = []
  const make = () => new TermWsSession({
    sendText() {}, sendBinary(b: Uint8Array) {return packets.push(b[0]!)}
  } as unknown as ServerWebSocket<unknown>, 't1',40,18,{
    coreSock:'',herdrSock:'',machinesDir:'',linkSock:'',noteAction(){},
    stream:'screen-v1',gzip:true,coreStream:core as unknown as CoreStreamClient
  })
  const a = make(), b = make()
  try {
    await a['attachCore'](false,40,18)
    const screen = a['screen']!
    screen.visibility('hidden') // Manual ticks, while the session reports visible.
    const tick = async (text: string) => {
      await new Promise<void>(resolve => screen.write(new TextEncoder().encode(text),resolve))
      screen['paint']()
      await a.onMessage(JSON.stringify({type:'applied',id:a['serial']}))
    }
    await tick('\x1b[?1049h')
    await a.onMessage('{"type":"visibility","view":"hidden"}')
    await new Promise<void>(resolve => screen.write(new TextEncoder().encode('x'.repeat(200000)), resolve))
    await a.onMessage('{"type":"visibility","view":"visible"}')
    screen.visibility('hidden')
    await b['attachCore'](false,40,18)
    b['screen']!.visibility('hidden')
    for (let i=0;i<120;i++) {
      expect(channels.length).toBe(1)
      await tick('\x1b[S\x1b[18;1H'+(i%2?'a':'b').repeat(36))
    }
    await Bun.sleep(15)
    expect(channels.length).toBe(2)
    expect(packets).toContain(130)
    expect(a['screen']).toBeUndefined()
    expect(b['screen']?.source).toBe(screen.source)
    channels[1]!._got(0,new TextEncoder().encode('fresh replay'))
    await Bun.sleep(15)
    expect(packets.at(-1)).toBe(0)
    await a['attachCore'](false,41,6)
    expect(a['screen']).toBeUndefined()
  } finally {a.close(); b.close()}
})

test('an ACK for a replaced snapshot releases earlier raw credit without unlocking recovery', async () => {
  const channel = new CoreChannel({_send() {}, _forget() {}} as unknown as CoreStreamClient)
  channel.channel = 1
  const kinds: number[] = []
  const session = new TermWsSession({
    sendText() {}, sendBinary(data: Uint8Array) {return kinds.push(data[0]!)}
  } as unknown as ServerWebSocket<unknown>, 't1',40,6,{
    coreSock:'',herdrSock:'',machinesDir:'',linkSock:'',noteAction(){},
    coreStream:{attach:async () => channel} as unknown as CoreStreamClient,stream:'screen-v1'
  })
  const emit = (s:string) => channel._got(0,new TextEncoder().encode(s))
  try {
    await session['attachCore'](false,40,6)
    emit('shell')
    emit('\x1b[?1049hscreen')
    await Bun.sleep(60)
    expect(kinds).toEqual([0,1])
    await session.onMessage('{"type":"resync"}')
    await Bun.sleep(60)
    await session.onMessage('{"type":"applied","id":2}')
    expect([...session['pending'].keys()]).toEqual([3])
    emit('next')
    await session.onMessage('{"type":"resync"}')
    await Bun.sleep(60)
    expect(kinds).toEqual([0,1,1])
    await session.onMessage('{"type":"applied","id":3}')
    await Bun.sleep(60)
    expect(kinds).toEqual([0,1,1,2])
  } finally {session.close()}
})
