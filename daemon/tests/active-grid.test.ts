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
