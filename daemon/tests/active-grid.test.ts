import {expect,test} from 'bun:test'
import {Terminal} from '@xterm/headless'
import {ActiveGrid} from '../src/active-grid.ts'

test('active paints converge with unchanged cursor and following relative output',async()=>{
  const grid = new ActiveGrid(80,24)
  const source = new Terminal({cols:80,rows:24,allowProposedApi:true})
  const viewer = new Terminal({cols:80,rows:24,allowProposedApi:true})
  const write = (t:Terminal,b:Uint8Array)=>new Promise<void>(resolve=>t.write(b,resolve))
  async function step(text:string,shorter:boolean|"cursor"=false) {
    const bytes=Buffer.from(text),delta=grid.update(bytes)
    if (shorter === "cursor") expect(delta.length).toBeLessThan(bytes.length)
    else if (shorter) expect(delta.length).toBeLessThan(bytes.length/2)
    else expect(delta).toEqual(bytes)
    await Promise.all([write(source,bytes),write(viewer,delta)])
    const dump=(t:Terminal)=>{
      const b=t.buffer.active
      return [b.cursorX,b.cursorY,...Array.from({length:24},(_,i)=>b.getLine(i)?.translateToString())]
    }
    expect(dump(viewer)).toEqual(dump(source))
  }
  await step('\x1b[?1049h')
  for(let i=0;i<120;i++) {
    await step('\x1b[?2026h\x1b[m\x1b[1;1H'+('x'.repeat(60))+i+'\x1b[4;1H'+('r'.repeat(60))+'\x1b[m\x1b[?2026l',i>0)
  }
  // A shorter run without EL must retain the old trailing cells.
  await step('\x1b[?2026h\x1b[m\x1b[1;1Hx\x1b[m\x1b[?2026l','cursor')
  await step('!')
  await step('\x1b[6n\x1b[?1049l')
  await step('shell')
  source.dispose()
  viewer.dispose()
})

test('styled partial paints, overwrites, erases and repair converge without losing primary history',async()=>{
  const grid = new ActiveGrid(40,6)
  const src = new Terminal({cols:40,rows:6,allowProposedApi:true})
  const dst = new Terminal({cols:40,rows:6,allowProposedApi:true})
  const write = (t:Terminal,b:Uint8Array|string)=>new Promise<void>(resolve=>t.write(b,resolve))
  const dump = (t:Terminal)=>{
    const b=t.buffer.active
    return [b.cursorX,b.cursorY,...Array.from({length:240},(_,i)=>{
      const cell=b.getLine(Math.floor(i/40))!.getCell(i%40)!
      return [cell.getChars(),cell.getFgColor(),cell.getBgColor(),cell.isBold()]
    })]
  }
  const paint = (s:string)=>'\x1b[?2026h\x1b[m'+s+'\x1b[m\x1b[?2026l'
  try {
    for(const text of ['shell', '\x1b[?1049h'+paint('\x1b[2J\x1b[H\x1b[1;31m'+'a'.repeat(36)),
      paint('\x1b[3;4Hkeep')+paint('\x1b[1;5Hchange\x1b[1;6Hx'),
      paint('\x1b[1;8H\x1b[K\x1b[1;15H\x1b[48;5;55mred'),
      paint('\x1b[2J\x1b[5;2Hlast\x1b[H')]) {
      const data=Buffer.from(text)
      await Promise.all([write(src,data),write(dst,grid.update(data))])
      expect(dump(dst)).toEqual(dump(src))
      if(text==='shell') continue
      await write(dst,'\x1b[Hcorrupt\x1b[6;20Hjunk')
      await write(dst,grid.snapshot()!)
      expect(dump(dst)).toEqual(dump(src))
    }
    const query=Buffer.from(paint('\x1b[H\x1b[6n'))
    expect(grid.update(query)).toEqual(query)
    expect(grid.snapshot()).toBeUndefined()
    await write(dst,'\x1b[?1049l')
    expect(dst.buffer.active.getLine(0)?.translateToString(true)).toBe('shell')
  } finally { src.dispose(); dst.dispose() }
})

test('a partial alternate screen cannot authorize a destructive repair',()=>{
  const grid = new ActiveGrid(40,6)
  grid.update(Buffer.from('\x1b[32m$ \x1b[m'))
  grid.update(Buffer.from('\x1b[?1049h\x1b[?2026h\x1b[m\x1b[Hpartial\x1b[m\x1b[?2026l'))
  expect(grid.snapshot()).toBeUndefined()
  const clear=Buffer.from('\x1b[?2026h\x1b[m\x1b[2J\x1b[Hcomplete\x1b[m\x1b[?2026l')
  expect(grid.update(clear)).toEqual(clear)
  expect(grid.snapshot()?.toString()).toContain('complete')
})

test('batched shell boundaries preserve projection and reject hidden mode changes',()=>{
  const frame='\x1b[?2026h\x1b[m\x1b[2J\x1b[Hactive\x1b[m\x1b[?2026l'
  const grid = new ActiveGrid(40,6)
  const start=Buffer.from('prompt\r\n\x1b[?1049h'+frame)
  expect(grid.update(start)).toEqual(start)
  expect(grid.ready).toBe(true)
  const end=Buffer.from(frame+'\x1b[?1049l$ ')
  expect(grid.update(end)).toEqual(end)
  expect(grid.ready).toBe(false)
  grid.update(start)
  expect(grid.ready).toBe(true)
  grid.update(Buffer.from('\x1b[4h\x1b[?1049l'))
  grid.update(start)
  expect(grid.ready).toBe(false)
})
