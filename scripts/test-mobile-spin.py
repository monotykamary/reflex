"""Run with Playwright Chromium. Exercise real CSS and the app's glyph renderer."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

web = Path(__file__).resolve().parent.parent / 'web'
app = (web / 'app.js').read_text()
snippet = app[app.index('  let spinQueued'):app.index('\n  }', app.index('  function glyph(')) + 4]
snippet += '\n' + app[app.index('  function setHtmlIfChanged'):app.index('  function renderAgentsParts')]
with sync_playwright() as p:
    engine = os.getenv('BROWSER', 'chromium')
    browser = getattr(p, engine).launch()
    page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True)
    page.set_content('<div id="agentsBody"></div>')
    page.add_style_tag(content=(web / 'styles.css').read_text())
    page.add_script_tag(content=snippet)
    phases = page.evaluate("""async () => {
      const times = []
      for (let i = 0; i < 14; i++) {
        const body = document.querySelector('#agentsBody')
        const previous = body.querySelector('.working i')
        setHtmlIfChanged(body, glyph('working') + '<span data-agent-title></span>' + Math.floor(i / 2))
        const title = 'Codex ' + i + ' <progress>'
        updateAgentTitles(body, [title])
        if (body.querySelector('span[data-agent-title]').textContent !== title) throw Error('stale title')
        if (i % 2 && body.querySelector('.working i') !== previous) throw Error('title replaced spinner')
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const spin = document.querySelector('.working i').getAnimations()[0]
        times.push([spin.startTime, spin.currentTime])
        await new Promise(resolve => setTimeout(resolve, 60))
      }
      return times
    }""")
    print(phases)
    assert all(start == 0 for start, _ in phases)
    assert all(a[1] < b[1] for a, b in zip(phases, phases[1:]))
    page.emulate_media(reduced_motion='reduce')
    page.wait_for_function("""() => matchMedia('(prefers-reduced-motion: reduce)').matches &&
        getComputedStyle(document.querySelector('.working i')).animationName === 'none'""", timeout=3000)

    # Browser-native gzip decoding must never let a patch overtake its
    # snapshot. Drive the bundled xterm with a deterministic WebSocket.
    page.add_script_tag(path=str(web / 'xterm-6.0.0.js'))
    page.add_script_tag(path=str(web / 'term.js'))
    result = page.evaluate(r"""async () => {
      const sent = []
      window.WebSocket = class extends EventTarget {
        static OPEN = 1
        readyState = 1
        constructor(url) { super(); this.url = url }
        send(data) { sent.push(JSON.parse(data)) }
        close(code) { throw Error('unexpected close ' + code) }
        emit(data) { this.dispatchEvent(new MessageEvent('message', {data})) }
      }
      const term = new Terminal({cols: 40, rows: 8, allowProposedApi: true})
      const ctrl = Object.assign(Object.create(ReflexTerminal.prototype), {
        term, pane: 't1', getToken: () => '', getStreamMode: () => 'auto',
        computeFittedGrid: () => ({cols: 40, rows: 8}), onConnectionChange() {},
        _applyLayout() {}, _emitScrollState() {}, _nerdFontRequested: true, replaySeq: 0
      })
      ctrl._connect()
      const ws = ctrl.ws
      const zipped = new Blob(['\x1b[?1049hfirst']).stream().pipeThrough(new CompressionStream('gzip'))
      const data = new Uint8Array(await new Response(zipped).arrayBuffer())
      ws.emit(JSON.stringify({type:'stream',version:1,codec:'gzip'}))
      term.write('old screen')
      ws.emit(JSON.stringify({type:'replay-start',cols:42,rows:8}))
      ws.emit(Uint8Array.of(129,1,0,0,0,0,0,0,0,...data).buffer)
      ws.emit(Uint8Array.of(2,2,0,0,0,1,0,0,0,33).buffer)
      ws.emit(JSON.stringify({type:'replay-end'}))
      for(let i=0;i<100 && !sent.some(m=>m.type==='applied' && m.id===2);i++)
        await new Promise(resolve=>setTimeout(resolve,10))
      const row = term.buffer.active.getLine(0).translateToString(true)
      const result = [row, term.cols, ctrl.inReplay, ws.url, sent]
      const final = new Blob(['final']).stream().pipeThrough(new CompressionStream('gzip'))
      const tail = new Uint8Array(await new Response(final).arrayBuffer())
      ctrl.reconnectDelay = 5000
      ws.emit(Uint8Array.of(130,3,0,0,0,2,0,0,0,...tail).buffer)
      ws.emit(Uint8Array.of(2,4,0,0,0,3,0,0,0,46).buffer)
      ws.readyState = 3
      ws.dispatchEvent(new Event('close'))
      for(let i=0;i<100 && ctrl.ws;i++) await new Promise(resolve=>setTimeout(resolve,10))
      if(ctrl.ws) throw Error('close did not drain')
      clearTimeout(ctrl.reconnectTimer)
      await new Promise(resolve=>term.write('',resolve))
      result.push(term.buffer.active.getLine(0).translateToString(true))
      term.dispose()
      return result
    }""")
    print(result)
    assert result[:3] == ['first!', 42, False]
    assert 'stream=screen-v1' in result[3] and 'codec=gzip' in result[3]
    assert {'type': 'applied', 'id': 2} in result[4]
    assert result[5] == 'first!final.'
    browser.close()
