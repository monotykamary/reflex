"""Exercise browser WebTransport and the real relay against a disposable PTY fixture."""
import asyncio
import runpy
import base64
import hashlib
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
adapter = subprocess.check_output(['sh','scripts/terminal-adapter.sh'],cwd=root,text=True).strip()
async def check_input():
    cls = runpy.run_path(str(root/'scripts/reflex-quic.py'))['Paint']
    lane = object.__new__(cls)
    lane.available, lane.credit = asyncio.Event(), asyncio.Event()
    lane.outstanding = 2
    lane.pending = bytearray(bytes([255])*8 + (3).to_bytes(4,'big') + b'key')
    lane.available.set()
    seen = asyncio.Event()
    class Socket:
        async def send(self, message):
            assert message == 'key'
            seen.set()
    task = asyncio.create_task(lane.input_loop(Socket()))
    try:
        await asyncio.wait_for(seen.wait(), 1)
        assert not lane.pending and not lane.outstanding
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

asyncio.run(check_input())
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as p:
    key, cert = tmp + '/key', tmp + '/cert'
    subprocess.run(['openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
                    '-nodes','-days','3','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1',
                    '-out',cert,'-keyout',key], check=True)
    pin = base64.b64encode(hashlib.sha256(ssl.PEM_cert_to_DER_cert(Path(cert).read_text())).digest()).decode()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(('127.0.0.1',0))
        port = s.getsockname()[1]
    env = dict(os.environ, REFLEX_TOKEN='local-fixture', SPIN_TEST='quic',
               REFLEX_QUIC_URL=f'https://127.0.0.1:{port}/paint')
    fixture = subprocess.Popen([adapter, 'mobile'],cwd=root/'daemon',env=env,
                               stdout=subprocess.PIPE,text=True)
    relay = None
    try:
        url = fixture.stdout.readline().strip()
        assert url.startswith('http://127.0.0.1:'), url
        relay = subprocess.Popen([sys.executable, str(root/'scripts/reflex-quic.py'),
            '--cert',cert,'--key',key,'--port',str(port),'--origin',url,
            '--local-port',url.rstrip('/').split(':')[-1]],env=env,stdout=subprocess.PIPE,text=True)
        assert 'ready' in relay.stdout.readline()
        browser = p.chromium.launch()
        page = browser.new_page()
        page.on('pageerror', lambda e: print(e,flush=True))
        page.on('console', lambda m: print(m.text[:180],flush=True))
        page.goto(url)
        for script in ['xterm-6.0.0.js','xterm-addon-unicode11-0.9.0.js','term.js']:
            page.add_script_tag(url=url+script)
        page.evaluate("""pin => {
          window.stats = {primary:0,ws:0,udp:0,large:0,side:0,repair:0,ready:false}
          window.WebTransport = class extends WebTransport {
            constructor(url,opts) {
              super(url,{...opts,serverCertificateHashes:[{algorithm:'sha-256',
                value:Uint8Array.from(atob(pin),c=>c.charCodeAt(0))}]})
              if (url.endsWith('/term')) { stats.primary++; window.primary = this }
              this.ready.then(()=>stats.ready=true,e=>console.log(String(e)))
            }
            get datagrams() {
              const stream = super.datagrams.readable.pipeThrough(new TransformStream({
                transform(chunk,c) {
                  stats.udp++
                  if (stats.drop) { stats.drop=false; return }
                  c.enqueue(chunk)
                }
              }))
              return {readable:stream}
            }
            get incomingUnidirectionalStreams() {
              return super.incomingUnidirectionalStreams.pipeThrough(new TransformStream({
                transform(chunk,c) { stats.large++; c.enqueue(chunk) }
              }))
            }
          }
          window.WebSocket = class extends WebSocket {
            constructor(url) {
              super(url)
              if (url.includes('paint=1')) stats.side++
              else stats.ws++
              this.addEventListener('message',e=>{
                if (e.data instanceof ArrayBuffer && (new Uint8Array(e.data)[0]&127)===3) stats.repair++
              })
            }
          }
          const term = window.term = new Terminal({cols:40,rows:12,allowProposedApi:true})
          term.loadAddon(new Unicode11Addon.Unicode11Addon())
          term.unicode.activeVersion = '11'
          term.open(document.getElementById('terminal'))
          const ctrl = window.ctrl = Object.assign(Object.create(ReflexTerminal.prototype), {
            term,pane:'t1',getToken:()=>'',getStreamMode:()=> 'auto',_unicode11:true,
            computeFittedGrid:()=>({cols:40,rows:12}),onConnectionChange(){},onStateChange(){},
            getThemeTuple:()=>['#000000','#ffffff'],_applyLayout(){},_emitScrollState(){},
            onToast(){stats.warned=true},_nerdFontRequested:true,replaySeq:0
          })
          ctrl._connect()
          ctrl.ws.addEventListener('message',e=>{
            if (e.data instanceof ArrayBuffer && (new Uint8Array(e.data)[0]&127)===3) stats.repair++
          })
        }""",pin)
        page.wait_for_timeout(2000)
        print('initial',page.evaluate('stats'),flush=True)
        # Keep every new HTTP request to the UI origin pending during paint
        # loss, snapshot recovery and typing. Fail on a browser WS fallback.
        page.evaluate("void fetch('/stall').finally(()=>stats.httpFinished=true)")
        page.wait_for_timeout(100)
        page.evaluate("ctrl._send({type:'fixture',burst:true,early:true})")
        page.wait_for_timeout(500)
        print('patch',page.evaluate('stats'),flush=True)
        assert page.evaluate('stats.udp > 0 && stats.side === 0 && stats.primary === 1 && stats.ws === 0')
        page.evaluate("ctrl._send({type:'fixture',large:true})")
        page.wait_for_function('stats.large > 0',timeout=3000)
        page.wait_for_timeout(250)
        page.evaluate("()=>{stats.drop=true;ctrl._send({type:'fixture',burst:true,early:true,dense:true})}")
        page.wait_for_function('stats.repair === 1',timeout=3500)
        page.wait_for_timeout(150)
        assert page.evaluate("term.buffer.active.getLine(1).translateToString(true)") == 'A'*36
        page.evaluate("ctrl.sendInput('wait')")
        page.wait_for_function("term.buffer.active.getLine(3).translateToString(true)==='$ wait'",timeout=3000)
        assert page.evaluate('stats.ws === 0')
        page.wait_for_function('!!ctrl._resume',timeout=1500)
        assert page.evaluate('ctrl._input.sent === 1 && ctrl._input.ack === 0')
        page.evaluate('primary.close()')
        page.wait_for_function('stats.primary === 2 && ctrl.connected && !!ctrl._resume',timeout=4500)
        page.evaluate("ctrl.sendInput('wait')")
        page.wait_for_function("term.buffer.active.getLine(3).translateToString(true)==='$ wait'",timeout=3000)
        page.wait_for_function('!ctrl._inputCheck && ctrl._input.ack === 1',timeout=2000)
        assert page.evaluate('!stats.warned && !stats.httpFinished && stats.ws === 0')
        print('resumed while HTTP stalled',page.evaluate('stats'),flush=True)
        page.evaluate("fetch('/resume').then(r=>r.text())")
        relay.terminate()
        relay.wait(timeout=5)
        page.wait_for_function("stats.ws === 1 && ctrl.connected",timeout=15000)
        page.wait_for_timeout(500)
        page.evaluate("ctrl._send({type:'fixture',burst:true})")
        page.wait_for_function("term.buffer.active.getLine(0).translateToString(true)==='frame 11'",timeout=5000)
        page.evaluate("ctrl.sendInput('wait')")
        page.wait_for_function("term.buffer.active.getLine(3).translateToString(true)==='$ wait'",timeout=3000)
        print('relay loss',page.evaluate('stats'),flush=True)
        # New connection while UDP is unavailable: primary works throughout
        # the attempt, then the same single-use ticket binds over WebSocket.
        page.evaluate('ctrl._connect()')
        page.wait_for_function('stats.side >= 1',timeout=6000)
        page.wait_for_timeout(200)
        page.evaluate("ctrl._send({type:'fixture',burst:true,early:true})")
        page.wait_for_function("term.buffer.active.getLine(0).translateToString(true)==='frame 00'",timeout=3000)
        print('UDP unavailable',page.evaluate('stats'),flush=True)
        browser.close()
    finally:
        for child in (relay,fixture):
            if child and child.poll() is None:
                child.terminate()
                child.wait(timeout=5)
