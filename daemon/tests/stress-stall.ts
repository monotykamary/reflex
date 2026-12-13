// Use real timers to exercise a stalled screen renderer without a live pane.
import {strict as assert} from 'node:assert'
import type {ServerWebSocket} from 'bun'
import {CoreChannel, type CoreStreamClient} from '../src/core-stream.ts'
import {TermWsSession} from '../src/term-ws.ts'

async function run(resume: boolean) {
  const channel = new CoreChannel({_send() {}, _forget() {}} as unknown as CoreStreamClient)
  channel.channel = 1
  const kinds: number[] = []
  let closeCode = 0
  const session = new TermWsSession({
    sendText() {}, sendBinary(data: Uint8Array) {return kinds.push(data[0]!)},
    close(code: number) {closeCode = code}
  } as unknown as ServerWebSocket<unknown>, 't1',40,6,{
    coreSock:'',herdrSock:'',machinesDir:'',linkSock:'',noteAction(){},
    coreStream:{attach:async () => channel} as unknown as CoreStreamClient,stream:'screen-v1'
  })
  const enc = new TextEncoder()
  try {
    await session['attachCore'](false,40,6)
    channel._got(0,enc.encode('\x1b[?1049h'))
    for (let n=0;n<30;n++) {
      channel._got(0,enc.encode('\x1b[H'+n))
      await Bun.sleep(25)
    }
    assert.equal(kinds.length,6)
    await Bun.sleep(5000)
    assert.deepEqual(kinds,[1,2,2,2,2,2,1])
    channel._got(0,enc.encode('\x1b[Hlatest'))
    if (resume) {
      await session.onMessage('{"type":"applied","id":6}')
      await Bun.sleep(350)
      assert.equal(kinds.length,7)
      await session.onMessage('{"type":"applied","id":7}')
      await Bun.sleep(350)
      assert.equal(kinds.length,8)
      assert.equal(closeCode,0)
    } else {
      await Bun.sleep(25500)
      assert.equal(kinds.length,7)
      assert.equal(closeCode,4002)
    }
    console.log({resume,kinds,closeCode})
  } finally {session.close()}
}
await Promise.all([run(true),run(false)])
