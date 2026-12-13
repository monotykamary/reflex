"""Replay stress-stream.ts traces with the vendored DOM and WebGL renderers."""
import io
import json
import os
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

web = Path(__file__).resolve().parent.parent / 'web'
out = Path(os.environ.get('SUPERCOMPUTER_OUTPUT_DIR', '.'))
traces = json.loads((out / 'render.json').read_text())
failures = 0
with sync_playwright() as p:
    engine = os.getenv('BROWSER', 'chromium')
    browser = getattr(p, engine).launch(args=['--enable-unsafe-swiftshader'] if engine == 'chromium' else [])
    for gl in ([False, True] if engine == 'chromium' else [False]):
        page = browser.new_page(viewport={'width': 2240, 'height': 920})
        page.set_content('<style>body{margin:0;background:black} .view{position:absolute;top:0}</style>')
        page.add_style_tag(path=str(web / 'xterm-6.0.0.css'))
        for name in ['xterm-6.0.0.js', 'xterm-addon-unicode11-0.9.0.js', 'xterm-addon-webgl-0.19.0.js']:
            page.add_script_tag(path=str(web / name))
        for trace in traces:
            width, height = page.evaluate("""([cols,rows,gl])=>{
              window.pair?.forEach(t=>t.dispose())
              document.body.innerHTML=''
              window.pair = [0,1120].map(left=>{
                const el = document.createElement('div')
                el.className='view'
                el.style.left=left+'px'
                document.body.appendChild(el)
                const term=new Terminal({cols,rows,fontFamily:'monospace',fontSize:12,lineHeight:1.24,
                  cursorBlink:false,cursorStyle:'bar',allowProposedApi:true,customGlyphs:true,rescaleOverlappingGlyphs:true})
                term.loadAddon(new Unicode11Addon.Unicode11Addon())
                term.unicode.activeVersion='11'
                term.open(el)
                if(gl)term.loadAddon(new WebglAddon.WebglAddon())
                return term
              })
              const r = document.querySelector('.xterm-screen').getBoundingClientRect()
              return [Math.floor(r.width),Math.floor(r.height)]
            }""", [trace['cols'],trace['rows'],gl])
            assert 0 < width < 1120 and 0 < height <= 920
            checked = 0
            mismatch = 0
            for i,frame in enumerate(trace['frames']):
                capture = i in [0,1,4,9,15,20,26,36,37,39]
                page.evaluate("""async ([frame,capture])=>{
                  await Promise.all(pair.map((term,i)=>new Promise(resolve=>
                    term.write(new TextEncoder().encode(frame[i]), resolve))))
                  if(capture) await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
                }""",[frame,capture])
                if i == 15:
                    url = 'https://example.com/' + 'x' * trace['cols'] + '?end'
                    copies = page.evaluate('''length => pair.map(t => {
                        t.select(0, 0, length)
                        const text = t.getSelection()
                        t.clearSelection()
                        return text
                    })''', len(url))
                    assert copies == [url, url], copies
                    page.evaluate('() => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
                if not capture:
                    continue
                shot = Image.open(io.BytesIO(page.screenshot())).convert('RGB')
                direct = shot.crop((0,0,width,height))
                projected = shot.crop((1120,0,1120+width,height))
                diff = ImageChops.difference(direct, projected)
                checked += 1
                if diff.getbbox():
                    mismatch += 1
                    if mismatch <= 2:
                        print('pixel mismatch',gl,trace['cols'],i,diff.getbbox(),flush=True)
                        shot.save(out / f"render-{gl}-{trace['cols']}-{i}.png")
            print('WebGL' if gl else 'DOM', trace['cols'], checked, 'samples', mismatch, 'mismatches',flush=True)
            failures += mismatch
        page.close()
    browser.close()
assert failures == 0, failures
