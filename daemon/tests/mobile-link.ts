// Loopback fixture for scripts/test-mobile-link.py. No live panes or credentials.
import {CoreChannel, type CoreStreamClient} from '../src/core-stream.ts'
import {TermWsSession} from '../src/term-ws.ts'

type Peer = {session?: TermWsSession, attempt: number, done?: boolean}
let attempts = 0
const files = new Set(['/term.js','/xterm-6.0.0.js','/xterm-6.0.0.css','/xterm-addon-unicode11-0.9.0.js'])
const server = Bun.serve<Peer>({
  hostname: '127.0.0.1', port: 0,
  fetch(req, server) {
    const url = new URL(req.url)
    if (url.pathname === '/ws/term' && url.searchParams.get('stream') === 'screen-v1' &&
        server.upgrade(req, {data:{attempt:++attempts}})) return
    if (files.has(url.pathname)) return new Response(Bun.file(import.meta.dir + '/../../web' + url.pathname))
    if (url.pathname === '/') return new Response('<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/xterm-6.0.0.css"><div id="terminal"></div>', {headers:{'Content-Type':'text/html'}})
    return new Response('missing',{status:404})
  },
  websocket: {
    async open(ws) {
      const {attempt} = ws.data
      const channel = new CoreChannel({_send() {}, _forget() {}} as unknown as CoreStreamClient)
      channel.channel = 1
      const session = ws.data.session = new TermWsSession(ws, 't1',40,12,{
        coreSock:'',herdrSock:'',machinesDir:'',linkSock:'',noteAction(){},
        coreStream:{attach:async () => channel} as unknown as CoreStreamClient,
        gzip:true, stream:'screen-v1'
      })
      // Bypass live pane discovery. Mirror the greeting from TermWsSession.start().
      ws.sendText(JSON.stringify({type:'stream',version:1,codec:'gzip'}))
      await session['attachCore'](false,40,12)
      const send = (s: string) => channel._got(0,new TextEncoder().encode(s))
      const rows = Array.from({length:11},(_,i) => '\x1b['+(i+2)+';1H\x1b[38;5;'+(33+i)+'m'+
        ('session '+attempt+' line '+i).padEnd(37,'-')+'\x1b[m').join('')
      send('\x1b[?1049h\x1b[?2026h' + rows + '\x1b[Hsession '+attempt+'\x1b[?2026l')
      for (let i=0;i<60 && !ws.data.done;i++) {
        await Bun.sleep(i === 15 ? 800 : 16)
        if (ws.data.done) return
        send('\x1b[?2026h\x1b[1;13H\x1b[1;31m界 '+String(i).padStart(2,'0')+'\x1b[m\x1b[?2026l')
        if (attempt < 3 && i === 23) {
          ws.terminate()
          return
        }
      }
    },
    async message(ws, raw) {
      // Delay client feedback to exercise backpressure during the outage.
      await Bun.sleep(180)
      if (!ws.data.done) await ws.data.session?.onMessage(raw)
    },
    close(ws) { ws.data.done = true; ws.data.session?.close() }
  }
})
console.log(server.url.href)
