// Standalone loopback fixture for the macOS SwiftTerm consumer.
import {CoreChannel, type CoreStreamClient} from '../src/core-stream.ts'
import {bindPaint} from '../src/paint-lane.ts'
import {TermWsSession} from '../src/term-ws.ts'
type Peer = {side: boolean, binding?: ReturnType<typeof bindPaint>}
const channel = new CoreChannel({_send() {}, _forget() {}} as unknown as CoreStreamClient)
channel.channel = 1
const emit = (s: string) => channel._got(0,new TextEncoder().encode(s))
let session: TermWsSession
let stage = 0
const server = Bun.serve<Peer>({
  hostname:'127.0.0.1',port:0,
  fetch(req, server) {
    if (req.headers.get('authorization') !== 'Bearer fixture') return new Response('Unauthorized',{status:401})
    const url = new URL(req.url)
    const side = url.searchParams.get('paint') === '1'
    if (url.pathname === (side ? '/ws/term' : '/ws/observe') && server.upgrade(req,{data:{side}})) return
    return new Response('missing',{status:404})
  },
  websocket:{
    async open(ws) {
      if (ws.data.side) return
      session = new TermWsSession(ws,'t1',40,12,{
        observerOnly:true,stream:'screen-v1',coreSock:'',herdrSock:'',machinesDir:'',linkSock:'',noteAction(){},
        coreStream:{attach:async () => channel} as unknown as CoreStreamClient
      })
      await session.start()
      emit('\x1b[?1049h\x1b[Hstart\x1b[9;1Hstale\x1b[4;1H$ ')
    },
    async message(ws,raw) {
      if (ws.data.side) {
        ws.data.binding = bindPaint(ws,raw)
        if (ws.data.binding) emit('\x1b[Hpatch\x1b[4;3H')
        return
      }
      const m = JSON.parse(String(raw))
      if (m.type !== 'applied') return session.onMessage(raw)
      stage++
      if (stage === 2) {
        // Keep the side delta outstanding and exercise a partial recovery.
        session['screen']?.resync(true)
        return
      }
      await session.onMessage(raw)
      if (stage === 3) {
        emit('\x1b[Hfinal\x1b[9;1H\x1b[K\x1b[4;3Hwait')
        session['screen']?.resync()
      } else if (stage === 4) {
        emit('\x1b[2;1H✻\x1b[4;7H')
      } else if (stage === 5) {
        ws.sendText(JSON.stringify({type:'motion',base:m.id,glyphs:'✽✶✻',ms:90}))
        await Bun.sleep(370)
        emit('\x1b[3;1Hconfirmed\x1b[4;7H')
      }
    },
    close(ws) {
      if (ws.data.side) ws.data.binding?.close()
      else session?.close()
    }
  }
})
console.log(server.url.href)
