// Loopback fixture for scripts/test-mobile-link.py. No live panes or credentials.
import {CoreChannel, type CoreStreamClient} from '../src/core-stream.ts'
import {terminalTicket} from '../src/term-ticket.ts'
import {bindPaint} from '../src/paint-lane.ts'
import {InputReceipts} from '../src/input-receipts.ts'
import {TermWsSession} from '../src/term-ws.ts'

type Peer = {side?: boolean, binding?: ReturnType<typeof bindPaint>, send?: (s:string) => void, session?: TermWsSession, attempt: number, done?: boolean}
let attempts = 0
let stalled = false
const files = new Set(['/optimistic-echo.js','/term.js','/xterm-6.0.0.js','/xterm-6.0.0.css','/xterm-addon-unicode11-0.9.0.js'])
const server = Bun.serve<Peer>({
  hostname: '127.0.0.1', port: 0,
  fetch(req, server) {
    const url = new URL(req.url)
    if (process.env.SPIN_TEST === 'quic') {
      if (url.pathname === '/resume') stalled = false
      if (url.pathname === '/stall') stalled = true
      if (stalled && !req.headers.has('upgrade')) {
        return Bun.sleep(10000).then(() => new Response('delayed'))
      }
      if (url.pathname === '/resume') return new Response('ready')
    }
    if (url.pathname === '/ws/term') {
      const response = terminalTicket(req, url)
      if (response) return response
    }
    if (url.pathname === '/ws/term' && url.searchParams.get('paint') === '1' &&
        server.upgrade(req, {data:{attempt:0,side:true}})) return
    if (url.pathname === '/ws/term' && url.searchParams.get('stream') === 'screen-v1' &&
        server.upgrade(req, {data:{attempt:++attempts}})) return
    if (files.has(url.pathname)) return new Response(Bun.file(import.meta.dir + '/../../web' + url.pathname))
    if (url.pathname === '/') return new Response('<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/xterm-6.0.0.css"><div id="terminal"></div>', {headers:{'Content-Type':'text/html'}})
    return new Response('missing',{status:404})
  },
  websocket: {
    async open(ws) {
      if (ws.data.side) return
      const {attempt} = ws.data
      const test = process.env.SPIN_TEST
      const channel = new CoreChannel({_send() {}, _forget() {}} as unknown as CoreStreamClient)
      channel.channel = 1
      const session = ws.data.session = new TermWsSession(ws, 't1',40,12,{
        coreSock:'',herdrSock:'',machinesDir:'',linkSock:'',noteAction(){},
        coreStream:{attach:async () => channel} as unknown as CoreStreamClient,
        gzip:test !== 'baseline' && test !== 'quic', stream:'screen-v1'
      })
      // Bypass live pane discovery. Mirror the greeting from TermWsSession.start().
      if (test === 'quic') {
        session['receipts'] = new InputReceipts('t1')
        session['handleUserInput'] = async bytes => {
          session['interact']()
          channel._got(0,bytes)
        }
        // Lose one application receipt. Reconnection must check the
        // dispatch counter without re-sending the keystrokes.
        const sendControl = session['sendJson'].bind(session)
        session['sendJson'] = msg => {
          if (attempt === 1 && msg.type === 'input-ack') return
          sendControl(msg)
        }
      }
      ws.sendText(JSON.stringify({type:'stream',version:1,codec:'gzip',input:session['receipts']?.token}))
      const active = test === 'active' || test === 'baseline' || test === 'idle'
      await session['attachCore'](active,40,12)
      const send = (s: string) => channel._got(0,new TextEncoder().encode(s))
      if (test) {
        ws.data.send = send
        if (test.startsWith('rate-')) {
          const stable = Array.from({length: 6}, (_, y) => '\x1b[' + (y + 7) + ';1Hstable' +
            Array.from({length: 30}, (_, x) => '\x1b[38;5;' + (1 + (x * 37 + y * 77) % 254) + 'mX').join('')).join('')
          send('\x1b[?1049h' + stable + '\x1b[m\x1b[Hstart\x1b[4;1H$ ')
          return
        }
        send((active ? '' : '\x1b[?1049h') + '\x1b[H✻ Puzzling...\x1b[4;1H$ ')
        return
      }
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
      if (ws.data.side) {
        ws.data.binding = bindPaint(ws,raw)
        if (ws.data.binding) ws.sendText('{"type":"bound"}')
        return
      }
      if (ws.data.send) {
        const msg = JSON.parse(String(raw))
        if (msg.type === 'fixture') {
          if (msg.large) {
            const rows = [1,2,3,5,6,7,8,9,10].map(y => '\x1b[' + y + ';1H' +
              Array.from({length: 36}, (_, x) => '\x1b[38;5;' + (x + 32) + 'mX').join('')).join('')
            ws.data.send(rows + '\x1b[m\x1b[4;3H')
            return
          }
          if (msg.burst) {
            for (let n = 0; n < (msg.early ? 1 : 12); n++) {
              const dense = msg.dense ? [2, 3, 5, 6].map(y =>
                '\x1b[' + y + ';1H' + String.fromCharCode(65 + n).repeat(36)).join('') : ''
              ws.data.send(dense + '\x1b[1;1Hframe ' + String(n).padStart(2,'0') + '\x1b[K\x1b[4;3H')
              await Bun.sleep(25)
            }
            return
          }
          const cycle = msg.motion ? '✽✶✻✽✶✻✽✶✻✽' : '✽✶✳✢✣✻✽✶✳'
          for (const glyph of cycle) {
            if (ws.data.done) return
            ws.data.send('\x1b[?2026h\x1b[1;1H\x1b[38;2;215;119;87m'+glyph+' Puzzling...\x1b[m\x1b[4;3H\x1b[?2026l')
            await Bun.sleep(msg.motion ? 110 : 166)
          }
          return
        }
        if (msg.type === 'input' && msg.seq === undefined) {
          ws.data.session?.['interact']()
          ws.data.send(msg.data)
          return
        }
        await ws.data.session?.onMessage(raw)
        return
      }
      // Delay client feedback to exercise backpressure during the outage.
      await Bun.sleep(180)
      if (!ws.data.done) await ws.data.session?.onMessage(raw)
    },
    close(ws) { ws.data.binding?.close(); ws.data.done = true; ws.data.session?.close() }
  }
})
console.log(server.url.href)
