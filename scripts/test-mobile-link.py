"""Drive production terminal sockets through forced disconnects on loopback."""
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
adapter = subprocess.check_output(['sh','scripts/terminal-adapter.sh'],cwd=root,text=True).strip()
with sync_playwright() as p:
    for engine in [p.chromium, p.webkit]:
        server = subprocess.Popen([adapter, 'mobile'], cwd=root / 'daemon',
                                  stdout=subprocess.PIPE, text=True)
        try:
            url = server.stdout.readline().strip()
            assert url.startswith('http://127.0.0.1:'), url
            browser = engine.launch()
            page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(url)
            for script in ['xterm-6.0.0.js', 'xterm-addon-unicode11-0.9.0.js', 'term.js']:
                page.add_script_tag(url=url + script)
            page.evaluate("""() => {
                const term = window.term = new Terminal({cols:40,rows:12,allowProposedApi:true})
                term.loadAddon(new Unicode11Addon.Unicode11Addon())
                term.unicode.activeVersion = '11'
                term.open(document.getElementById('terminal'))
                window.events = []
                const ctrl = window.ctrl = Object.assign(Object.create(ReflexTerminal.prototype), {
                    term, pane:'t1', getToken:()=>'', getStreamMode:()=> 'auto', _unicode11:true,
                    computeFittedGrid:()=>({cols:40,rows:12}), onConnectionChange:(_,s)=>events.push(s),
                    getThemeTuple:()=>['#000000','#ffffff'], onStateChange(){}, _applyLayout(){},
                    _emitScrollState(){}, _nerdFontRequested:true, replaySeq:0
                })
                ctrl._connect()
            }""")
            try:
                page.wait_for_function("""() => !ctrl.inReplay &&
                    term.buffer.active.getLine(0).translateToString(true) === 'session 3   界 59'""", timeout=16000)
            finally:
                result = page.evaluate("""() => {
                    const b = term.buffer.active
                    return [events, Array.from({length:12},(_,y)=>b.getLine(y).translateToString(true)),
                        b.getLine(0).getCell(15).getFgColor()]
                }""")
                print(engine.name, result[0], result[1][0], errors, flush=True)
            assert not errors and result[0].count('live') == 3 and result[0].count('reconnecting') == 2
            assert result[1][1:] == [f'session 3 line {i}'.ljust(37,'-') for i in range(11)]
            assert result[2] == 1
            browser.close()
        finally:
            server.terminate()
            server.wait(timeout=5)
