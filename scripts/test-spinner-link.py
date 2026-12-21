"""1.5 s disconnected, then a paced 1000 B/s downlink over loopback.
Only WebSocket application bytes are counted. A fixture stands in for the PTY.
"""
import os
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
adapter = subprocess.check_output(['sh','scripts/terminal-adapter.sh'],cwd=root,text=True).strip()
with sync_playwright() as p:
    for engine, mode in [(e,m) for e in (p.chromium,p.webkit) for m in ("rate-auto","rate-warm","rate-single","split","single","lost","early","shared","idle","baseline","active","observer","motion","reduced")]:
        server = subprocess.Popen([adapter, 'mobile'], cwd=root / 'daemon',
                                  env=dict(os.environ, SPIN_TEST=mode), stdout=subprocess.PIPE, text=True)
        try:
            url = server.stdout.readline().strip()
            assert url.startswith('http://127.0.0.1:'), url
            browser = engine.launch()
            page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
            errors = []
            page.on('pageerror', lambda e: (errors.append(str(e)), print(str(e),flush=True)))
            if mode == 'reduced':
                page.emulate_media(reduced_motion='reduce')
            page.goto(url)
            for script in ['xterm-6.0.0.js', 'xterm-addon-unicode11-0.9.0.js', 'optimistic-echo.js','term.js']:
                page.add_script_tag(url=url + script)
            page.evaluate("""mode => {
                window.trace = {until:0, drain:0, bytes:0, packets:0, leases:0, predictions:0}
                window.WebSocket = class extends WebSocket {
                    addEventListener(type, callback) {
                        if (type !== 'message') return super.addEventListener(type,callback)
                        super.addEventListener(type, e=>{
                            if (e.data === '{"type":"bound"}') {
                                window.side = this
                                trace.bound = true
                                return
                            }
                            if (trace.hold && e.data instanceof ArrayBuffer) {
                                const kind = new Uint8Array(e.data)[0] & 127
                                if (!trace.stalled && kind === 2) {
                                    this.blocked = trace.stalled = performance.now() + 1500
                                    trace.side = this === window.side
                                }
                                if (mode === 'shared') this.blocked = trace.stalled
                                if (this.held || this.blocked > performance.now()) {
                                    if (!this.held) {
                                        this.held = []
                                        setTimeout(()=>{
                                            const held = this.held
                                            this.held = null
                                            for (const event of held) callback(event)
                                        },Math.ceil(this.blocked-performance.now()))
                                    }
                                    trace.packets++
                                    this.held.push(e)
                                    return
                                }
                                if (kind === 1) trace.snapshots = (trace.snapshots || 0) + 1
                                if (kind === 3) trace.repairs = (trace.repairs || 0) + 1
                            }
                            if (typeof e.data === 'string' && JSON.parse(e.data).type === 'motion') trace.leases++
                            if (!trace.until) return callback(e)
                            const size = typeof e.data === 'string' ? new TextEncoder().encode(e.data).length : e.data.byteLength
                            trace.bytes += size
                            trace.packets++
                            if (typeof e.data === 'string') trace.control = e.data
                            else (trace.sizes ||= []).push([size, new Uint8Array(e.data)[0]])
                            trace.drain = Math.max(trace.drain,trace.until,performance.now()) + size
                            setTimeout(()=>callback(e),Math.ceil(trace.drain-performance.now()))
                        })
                    }
                    send(text) {
                        if (this.url.includes('paint=1') || JSON.parse(text).type === 'fixture' || performance.now() >= trace.until) super.send(text)
                        else {
                            if (!this.backlog) {
                                this.backlog = []
                                setTimeout(()=>{for (const m of this.backlog) super.send(m); this.backlog = null},
                                           Math.ceil(trace.until-performance.now()))
                            }
                            this.backlog.push(text)
                        }
                    }
                }
                const term = window.term = new Terminal({cols:40,rows:12,allowProposedApi:true})
                term.loadAddon(new Unicode11Addon.Unicode11Addon())
                term.unicode.activeVersion = '11'
                term.open(document.getElementById('terminal'))
                window.events = []
                const ctrl = window.ctrl = Object.assign(Object.create(ReflexTerminal.prototype), {
                    term, pane:'t1', getToken:()=>'', getStreamMode:()=> ['single','rate-single'].includes(mode) ? 'single' : 'auto', _unicode11:true,
                    computeFittedGrid:()=>({cols:40,rows:12}), onConnectionChange:(_,s)=>events.push(s),
                    getThemeTuple:()=>['#000000','#ffffff'], onStateChange(){}, _applyLayout(){},
                    _emitScrollState(){}, _nerdFontRequested:true, replaySeq:0
                })
                Object.assign(ctrl,{isRemoteHost:true, optimisticEchoEnabled:true, fontSize:14,
                    getCellSize:()=>({w:8,h:16}), mountEl:document.getElementById('terminal')})
                ctrl._installOptimisticEcho()
                const orig = term.write.bind(term)
                term.write = (bytes,cb) => {
                    if (typeof bytes === 'string' && bytes.includes('?2026h')) trace.predictions++
                    orig(bytes,cb)
                }
                ctrl._connect()
            }""", mode)
            page.wait_for_timeout(400)
            print(engine.name,mode,page.evaluate("()=>[events,ctrl.inReplay,term.buffer.active.getLine(3).translateToString(true)]"),errors,flush=True)
            page.wait_for_function("()=>!ctrl.inReplay && term.buffer.active.getLine(3).translateToString(true).trimEnd()==='$'", timeout=5000)
            page.wait_for_timeout(300)
            if mode.startswith('rate-'):
                if mode != 'rate-single':
                    page.wait_for_function('trace.bound',timeout=3000)
                if mode == 'rate-warm':
                    page.evaluate("ctrl._send({type:'fixture',burst:true,early:true})")
                    page.wait_for_function("()=>term.buffer.active.getLine(0).translateToString(true)==='frame 00'",timeout=1500)
                    page.wait_for_timeout(100)
                page.evaluate("""() => {
                    trace.until = performance.now() + 1500
                    ctrl._send({type:'fixture',burst:true,dense:true})
                    setTimeout(()=>ctrl.sendInput('wait'), 850)
                }""")
                page.wait_for_function("()=>term.buffer.active.getLine(3).translateToString(true)==='$ wait'", timeout=6000)
                stats = page.evaluate("({...trace,confirmedMs:performance.now()-trace.until})")
                print(engine.name,mode,stats,errors,flush=True)
                assert not errors
                if mode == 'rate-single':
                    assert stats['packets'] >= 6 and stats['confirmedMs'] > 750
                else:
                    if mode == 'rate-warm':
                        assert 2 <= stats['packets'] <= 5 and stats['bytes'] < 1150
                    else:
                        assert stats['packets'] == 2 and stats['confirmedMs'] < 700
                    assert stats['sizes'][-1][1] == 3
                assert page.evaluate("term.buffer.active.getLine(0).translateToString(true)") == 'frame 11'
                assert page.evaluate("term.buffer.active.getLine(11).translateToString(true)").startswith('stable')
            elif mode in ('split','single','lost','early','shared'):
                if mode != 'single':
                    page.wait_for_function("trace.bound",timeout=3000)
                page.evaluate("early=>{trace.hold=true; ctrl._send({type:'fixture',burst:true,early})}", mode == "early")
                page.wait_for_function("trace.stalled",timeout=2000)
                page.wait_for_timeout(10 if mode == 'early' else 400)
                page.evaluate("""lost => {
                    if (lost) window.side.close()
                    trace.input = performance.now()
                    ctrl.sendInput('wait')
                }""", mode == 'lost')
                page.wait_for_function("()=>term.buffer.active.getLine(3).translateToString(true)==='$ wait'",timeout=3000)
                stats = page.evaluate("({...trace,confirmedMs:performance.now()-trace.input})")
                print(engine.name,mode,stats,errors,flush=True)
                assert not errors and stats['side'] == (mode != 'single')
                if mode in ('single','shared'):
                    assert stats['confirmedMs'] > 800
                else:
                    assert stats['confirmedMs'] < 500 and stats['repairs'] == 1 and not stats.get('snapshots')
                    page.wait_for_timeout(1500)
                    assert page.evaluate('trace.repairs') == 1
                assert page.evaluate("term.buffer.active.getLine(0).translateToString(true)") == ('frame 00' if mode == 'early' else 'frame 11')
            elif mode in ('motion','reduced'):
                page.evaluate("ctrl._send({type:'fixture',motion:true})")
                page.wait_for_timeout(1150)
                stats = page.evaluate("trace")
                print(engine.name,mode,stats,errors,flush=True)
                if mode == 'motion':
                    assert stats['leases'] and stats['predictions']
                else:
                    assert not stats['leases'] and not stats['predictions']
                assert not errors
                count = page.evaluate("()=>{ctrl.sendInput('wait'); return trace.predictions}")
                page.wait_for_timeout(1400)
                assert page.evaluate('trace.predictions') == count
                assert page.evaluate("term.buffer.active.getLine(0).translateToString(true)") == '✽ Puzzling...'
            else:
                page.evaluate("""idle => {
                    trace.until = performance.now()+1500
                    if (!idle) ctrl._send({type:'fixture'})
                    setTimeout(()=>{
                        const start = performance.now()
                        for (const c of 'wait') ctrl.sendInput(c)
                        requestAnimationFrame(()=>{
                            if (ctrl._echoEl && !ctrl._echoEl.hidden && ctrl._echoEl.textContent.includes('wait'))
                                trace.localMs = performance.now()-start
                        })
                    }, 850)
                }""", mode == "idle")
                try:
                    page.wait_for_function("()=>term.buffer.active.getLine(3).translateToString(true)==='$ wait'", timeout=3500)
                finally:
                    print(page.evaluate("()=>[events,trace,...Array.from({length:5},(_,y)=>term.buffer.active.getLine(y).translateToString(true))]"),errors,flush=True)
                stats = page.evaluate("({...trace,confirmedMs:performance.now()-trace.until})")
                print(engine.name,mode,stats,errors,flush=True)
                assert not errors
                if mode == 'baseline':
                    assert stats['confirmedMs'] >= 600 and stats['packets'] >= 9
                else:
                    assert 0 <= stats['confirmedMs'] < 550 and stats['packets'] <= 4
                if mode in ('active','observer'):
                    assert stats['localMs'] < 150
                assert page.evaluate("term.buffer.active.getLine(0).translateToString(true)") == ('✻ Puzzling...' if mode == 'idle' else '✳ Puzzling...')
            assert page.evaluate("term.buffer.active.getLine(3).translateToString(true)") == '$ wait'
            browser.close()
        finally:
            server.terminate()
            server.wait(timeout=5)
