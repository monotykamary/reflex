import {expect, test} from 'bun:test'
import type {ServerWebSocket} from 'bun'
import {TerminalContinuity} from '../src/terminal-continuity.ts'
import {TermWsSession, type TermWsEnv} from '../src/term-ws.ts'
import {InputReceipts} from '../src/input-receipts.ts'
import {CoreChannel, type CoreStreamClient} from '../src/core-stream.ts'
import {terminal, compare, write} from './grid-compare.ts'

test('resume at every parsed boundary including fragmented CSI, OSC and UTF-8', async () => {
  const bytes = Buffer.from('primary\x1b[?1049h\x1b[31m界🚀\x1b]0;title\x07\x1b[3;5Htext')
  const reference = terminal(40,6)
  await write(reference, bytes)
  for (let i=0; i<=bytes.length; i++) {
    const viewer = terminal(40,6), journal = new TerminalContinuity()
    for (const chunk of [bytes.subarray(0,i), bytes.subarray(i)]) journal.append(chunk)
    await write(viewer,bytes.subarray(0,i))
    await write(viewer,journal.suffix(i)!)
    expect(compare(reference,viewer)).toBeUndefined()
    expect(journal.checkpoint()).toEqual(bytes)
    viewer.dispose()
  }
  reference.dispose()
})

test('reject offsets inside writes, out of range and evicted history', () => {
  const journal = new TerminalContinuity()
  journal.append(Buffer.from('abc'))
  for (const n of [-1,1,2,4,NaN,0.5]) expect(journal.suffix(n)).toBeUndefined()
  journal.append(Buffer.alloc(1<<20))
  expect(journal.checkpoint()).toBeUndefined()
  expect(journal.suffix(0)).toBeUndefined()
  expect(journal.suffix(3)?.length).toBe(1<<20)
})

test('cold checkpoint preserves primary, alternate grid and cursor after compaction', async () => {
  const journal = new TerminalContinuity()
  const prefix = Buffer.from('primary\x1b[?1049h')
  journal.append(prefix)
  const grid = Buffer.from('\x1b[2J\x1b[2;2Hcurrent')
  for (let i=0; i<1200; i++) journal.append(grid, () => grid)
  const viewer = terminal(40,6), reference = terminal(40,6)
  await write(reference,Buffer.concat([prefix,grid]))
  expect(journal.checkpoint()!.length).toBeLessThan(5000)
  await write(viewer,journal.checkpoint()!)
  expect(compare(reference, viewer)).toBeUndefined()
  for (const t of [reference, viewer]) await write(t,Buffer.from('\x1b[?1049l'))
  expect(compare(reference, viewer)).toBeUndefined()
  viewer.dispose()
  reference.dispose()
})

test('active attachment rotates its token and refunds pending credit once on warm and cold replacement', async () => {
  const channel = new CoreChannel({_send(){}, _forget(){}} as unknown as CoreStreamClient)
  channel.channel=1
  const env:TermWsEnv = {coreSock:'', herdrSock:'', machinesDir:'', linkSock:'', noteAction(){},
    coreStream:{attach:async()=>channel} as unknown as CoreStreamClient, stream:'screen-v1', continuity:true}
  const packets:Buffer[] = [], controls:any[] = []
  const create = () => new TermWsSession({
    sendText(text:string){controls.push(JSON.parse(text))},
    sendBinary(packet:Uint8Array){return packets.push(Buffer.from(packet.subarray(9)))},
    close(){}
  } as unknown as ServerWebSocket<unknown>,'t1',40,6,env)
  const session=create()
  try {
    session['ownership'].owner='phone'
    session['receipts']=new InputReceipts('t1')
    await session['attachCore'](true,40,6)
    session['endReplay']()
    const first=session['continuity']!.token
    let released=0
    session['packet'](Buffer.from('ab\x1b['),0,()=>released++)
    session['view']='hidden'
    session['renewed']=Date.now()
    session.detach()
    session['packet'](Buffer.from('31mred'),0,()=>released++)
    session['chunks']=[Buffer.from('tail')]
    session['queued']=4
    session['credits']=[()=>released++]
    expect(packets.length).toBe(1)
    expect(create().continueOrStart(JSON.stringify({type:'continue',token:first,offset:4}))).toBe(session)
    expect(String(session['view'])).toBe('visible')
    expect(session['renewed']).toBe(0)
    expect(packets.at(-1)?.toString()).toBe('31mredtail')
    expect(released).toBe(0)
    await session.onMessage(JSON.stringify({type:'applied',id:session['serial']}))
    expect(released).toBe(3)
    const second=session['continuity']!.token
    expect(second).not.toBe(first)
    expect(TermWsSession['parked'].has(first)).toBe(false)
    session.detach()
    expect(create().continueOrStart(JSON.stringify({type:'continue',token:second}))).toBe(session)
    expect(packets.at(-1)?.toString()).toBe('ab\x1b[31mredtail')
    expect(controls.at(-2).warm).toBe(false)
    expect(released).toBe(3)
  } finally {session.close()}
})

test('browser fences parser callbacks before advertising a warm offset, reload sends token alone', async () => {
  const vm = await import('node:vm')
  const storage = new Map<string,string>()
  const sent: unknown[] = []
  const writes: (()=>void)[] = []
  class Socket {
    static OPEN = 1
    readyState = 1
    listeners = new Map<string,Function>()
    addEventListener(name:string,fn:Function){this.listeners.set(name,fn)}
    send(text:string){sent.push(JSON.parse(text))}
    event(name:string,data?:unknown){return this.listeners.get(name)!({data})}
  }
  const ctx = {window:{} as any, location:{protocol:'https:', host:'local'},
    document:{hasFocus:()=>true,hidden:false}, setTimeout, clearTimeout, setInterval:()=>0, clearInterval,
    URLSearchParams, WebSocket:Socket, ArrayBuffer, Uint8Array, DataView,
    sessionStorage:{setItem:storage.set.bind(storage),getItem:storage.get.bind(storage),removeItem:storage.delete.bind(storage)}}
  vm.runInNewContext(await Bun.file(import.meta.dir+'/../../web/term.js').text(),ctx)
  const open = () => {
    const ctrl = Object.assign(Object.create(ctx.window.ReflexTerminal.prototype),{
      pane:'t1', getToken:()=>'', getStreamMode:()=> 'auto', onConnectionChange(){},
      computeFittedGrid:()=>({cols:40,rows:6}), getThemeTuple:()=>['black','white'], _nerdFontRequested:true,
      term:{write(_:unknown, done:()=>void){writes.push(done)}}
    })
    ctrl._connect()
    ctrl.ws.event('open')
    return ctrl
  }
  const ctrl = open()
  ctrl._metrics={started:Date.now(),packets:0,payloadBytes:0,parsed:0,parseQueueMs:0,reconnects:0}
  ctrl.ws.event('message','{"type":"stream","version":1,"input":"abc"}')
  ctrl._send({type:'input',data:'private'})
  ctrl.ws.event('message','{"type":"input-ack","seq":1}')
  ctrl.ws.event('message','{"type":"pong","cpuMs":100,"uptimeMs":500}')
  ctrl.ws.event('message','{"type":"pong","cpuMs":125,"uptimeMs":1000}')
  expect(ctrl.streamStats().daemonCpuPercent).toBe(5)
  expect(ctrl.streamStats().inputAckMs).toBeGreaterThanOrEqual(0)
  expect(JSON.stringify(ctrl.streamStats())).not.toContain('private')
  ctrl.ws.event('message','{"type":"continuity","token":"test"}')
  ctrl.ws.event('message',Uint8Array.of(0,1,0,0,0,0,0,0,0,27,91).buffer)
  expect(ctrl._continuity.offset).toBe(0)
  ctx.document.hidden=true
  const close=ctrl.ws.event('close')
  writes.shift()!()
  writes.shift()!()
  await close
  expect(ctrl.streamStats()).toMatchObject({payloadBytes:11,packets:1,parsed:1})
  ctx.document.hidden=false
  sent.length=0
  ctrl._connect()
  ctrl.ws.event('open')
  expect(ctrl.streamStats().reconnects).toBe(1)
  expect(sent[0]).toEqual({type:'continue',token:'test',offset:2})
  sent.length=0
  const cold = open()
  expect(sent[0]).toEqual({type:'continue',token:'test'})
  // A replacement socket can overtake a parser callback on visibility.
  // An uncertain position must force the cold path.
  cold.ws.event('message','{"type":"stream","version":1}')
  cold.ws.event('message','{"type":"continuity","token":"next"}')
  cold.ws.event('message',Uint8Array.of(0,1,0,0,0,0,0,0,0,27).buffer)
  sent.length=0
  cold._connect()
  cold.ws.event('open')
  expect(sent[0]).toEqual({type:'continue',token:'next'})
  writes.shift()!()
})

test('cold replay suppresses old effects and preserves string terminators and pending output', () => {
  const kept = 'a\x1b]0;title\x07\x1bPqfoo\x07\x1b\\\x1b]8;;url\x07b\x1b]8;;\x07'
  const partial = '\x1b]52;c;YW'
  const old = Buffer.from('\x07' + kept + '\x1b]52;c;QQ==\x07\x1b]52;c;?\x1b\\' + partial)
  const fresh = Buffer.from('Jj\x07\x07')
  for (let split = 0; split <= old.length; split++) {
    const journal = new TerminalContinuity()
    journal.append(old.subarray(0, split))
    journal.append(old.subarray(split))
    journal.detach()
    journal.append(fresh)
    expect(journal.checkpoint()).toEqual(Buffer.concat([Buffer.from(kept + partial), fresh]))
    expect(journal.suffix(0)).toEqual(Buffer.concat([old, fresh]))
    const next = journal.rotate(journal.checkpoint()!)
    next.detach()
    expect(next.checkpoint()).toEqual(Buffer.from(kept))
  }
})

test('hidden terminal stops heartbeats and low battery suspends animation and wake lock', async () => {
  const vm = await import('node:vm')
  const callbacks = new Map<string,Function>()
  const battery = {charging:false, level:0.1, addEventListener(name:string,fn:Function){callbacks.set(name,fn)}}
  const document = {hidden:false, hasFocus:()=>true}
  let active=0, released=0
  const ctx = {window:{navigator:{getBattery:async()=>battery}} as any, document,
    setInterval(){return ++active}, clearInterval(id:number){if(id)active--}}
  vm.runInNewContext(await Bun.file(import.meta.dir+'/../../web/term.js').text(),ctx)
  const ctrl = Object.assign(Object.create(ctx.window.ReflexTerminal.prototype),{
    term:{options:{cursorBlink:true}},connected:true, pane:'test',_send(){},
    _acquireWakeLock(){}, wakeLock:{release(){released++}}
  })
  ctrl._watchPower()
  await new Promise(resolve=>setTimeout(resolve,0))
  expect(released).toBe(1)
  expect(ctrl.term.options.cursorBlink).toBe(false)
  battery.charging=true
  callbacks.get('chargingchange')!()
  expect(ctrl.term.options.cursorBlink).toBe(true)
  ctrl._heartbeat()
  ctrl._heartbeat()
  expect(active).toBe(1)
  document.hidden=true
  ctrl._heartbeat()
  expect(active).toBe(0)
})
