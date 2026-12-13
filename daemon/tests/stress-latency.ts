// Exercise TermWsSession and the real renderer parser with a delayed,
// ordered link. Synthetic traffic only. Run with bun run tests/stress-latency.ts.
import {strict as assert} from 'node:assert'
import {gunzipSync} from 'node:zlib'
import {Terminal} from '@xterm/headless'
import type {ServerWebSocket} from 'bun'
import {CoreChannel, type CoreStreamClient} from '../src/core-stream.ts'
import {TermWsSession} from '../src/term-ws.ts'

async function simulate(rtt: number, sparse: boolean, project: boolean) {
  const channel = new CoreChannel({_send() {}, _forget() {}} as unknown as CoreStreamClient)
  channel.channel = 1
  const term = new Terminal({cols: 120, rows: 24, allowProposedApi: true})
  const enc = new TextEncoder()
  const sent = new Set<number>()
  let bytes = 0, packets = 0, peak = 0, base = 0, last = -1, finish = 0
  // Equal timer deadlines may fire out of order. Drain due packets in
  // enqueue order, as a WebSocket over TCP would after a stall.
  function link() {
    let queue = Promise.resolve()
    return (delay: number, deliver: () => void) => {
      const deadline = performance.now() + delay
      queue = queue.then(async () => {
        const wait = Math.ceil(deadline - performance.now())
        if (wait > 0) await Bun.sleep(wait)
        deliver()
      })
    }
  }
  const forward = link(), reverse = link()
  const ws = {
    sendText() {},
    sendBinary(packet: Uint8Array) {
      const header = new DataView(packet.buffer, packet.byteOffset)
      const id = header.getUint32(1,true)
      const kind = packet[0]! & 127
      bytes += packet.length
      packets++
      sent.add(id)
      peak = Math.max(peak, sent.size)
      // Both directions preserve FIFO under variable delay and a 400 ms pause.
      forward(rtt/2 + (id*17)%29 + (id === 8 ? 400 : 0), () => {
        if (kind === 2) assert.equal(header.getUint32(5,true), base)
        base = id
        const body = packet.subarray(9)
        term.write(packet[0]! & 128 ? gunzipSync(body) : body, () => {
          const line = term.buffer.active.getLine(0)!.translateToString(true)
          const n = Number(line.slice(60,64))
          assert.ok(Number.isInteger(n) && n >= last, line)
          last = n
          if (n === 119) finish = performance.now()
          reverse(rtt/2 + (id*7)%17, () => {
            sent.delete(id)
            void session.onMessage(JSON.stringify({type:'applied',id}))
          })
        })
      })
      return packet.length
    }
  }
  const session = new TermWsSession(ws as unknown as ServerWebSocket<unknown>, 't1',120,24,{
    coreSock:'',herdrSock:'',machinesDir:'',linkSock:'',noteAction(){},
    coreStream:{attach:async () => channel} as unknown as CoreStreamClient,
    gzip:true, stream: project ? 'screen-v1' : 'v1'
  })
  try {
    await session['attachCore'](false,120,24)
    let end = 0
    for (let i=0;i<120;i++) {
      const counter = String(i).padStart(4,'0')
      const full = 'A'.repeat(60) + counter + 'B'.repeat(56) +
        Array.from({length:23},(_,y) => '\x1b['+(y+2)+';1H'+String(y).padEnd(120,'-')).join('')
      const data = (i ? '' : '\x1b[?1049h') + '\x1b[?2026h' +
        (sparse && i ? '\x1b[1;61H'+counter : '\x1b[H'+full) + '\x1b[?2026l'
      end = performance.now()
      channel._got(0, enc.encode(data))
      await Bun.sleep(16)
    }
    while ((last !== 119 || sent.size) && performance.now() - end < 5000) await Bun.sleep(10)
    assert.equal(last,119)
    assert.equal(sent.size,0)
    assert.equal(term.buffer.active.getLine(0)!.translateToString(true), 'A'.repeat(60)+'0119'+'B'.repeat(56))
    if (project) assert.ok(peak <= 6)
    console.log(JSON.stringify({rtt,sparse,project,packets,bytes,peak,finalDelay:Math.round(finish-end)}))
  } finally { session.close(); term.dispose() }
}
await Promise.all([80,250,500].flatMap(rtt => [true,false].flatMap(sparse =>
  [true,false].map(project => simulate(rtt,sparse,project)))))
