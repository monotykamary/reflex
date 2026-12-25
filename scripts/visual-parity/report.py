"""Build an offline comparison from the original PNGs in the current directory."""
import base64
from pathlib import Path

html = ['''<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reflex visual review</title>
<style>
body{font:16px system-ui;color:#eee;background:#16171b;margin:24px auto;padding:0 18px;max-width:1024px}
nav{display:flex;flex-wrap:wrap;gap:14px;position:sticky;top:0;background:#16171b;padding:12px 0;z-index:1}
a{color:#9dc6ff}section{scroll-margin-top:60px}figure{margin:0}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:14px}
img{display:block;width:100%;cursor:zoom-in}figcaption{padding:8px 0}
p{line-height:1.5;color:#ccd0d8}dialog{max-width:95%;max-height:95%;padding:0;border:none}
.overlay .compare{display:grid;grid-template-columns:1fr;max-width:560px}
.overlay .compare figure{grid-area:1/1}
.overlay .compare figure+figure{opacity:var(--mix,.5)}
.overlay .compare figcaption{visibility:hidden}
.overlay #android .compare figure:first-child img{margin-top:-17.777778%}
.overlay #android .compare{overflow:hidden}
.overlay #android .compare figure:first-child{overflow:hidden}
dialog img{width:auto;cursor:zoom-out}dialog::backdrop{background:#000c}
</style>
<h1>Reflex visual review</h1>
<p>Portrait captures from mini using one agent, a text post, an empty thread and a 90-line terminal.
Compare content, wrapping and control placement. Tap any screenshot for full resolution.
The Android web view has 192 extra pixels for browser controls. Its original capture is preserved.</p>
<nav><a href="#android">Android</a><a href="#phone">iPhone</a><a href="#tablet">iPad mini</a><label><input type="checkbox" id="overlay"> Overlay</label>
<label>Web <input type="range" id="mix" min="0" max="100" value="50"> Native</label></nav>''']


def figure(file, label):
    encoded = base64.b64encode(file.read_bytes()).decode()
    return f'<figure><figcaption>{label}</figcaption><img alt="{label}" src="data:image/png;base64,{encoded}"></figure>'


for device, title in [('android', 'Android API 35'), ('phone', 'iPhone 18 Pro'), ('tablet', 'iPad mini')]:
    folder = Path(device)
    android = device == 'android'
    native, web = ('android', 'androidweb') if android else ('ios', 'web')
    html.append(f'<section id="{device}"><h2>{title}</h2>')
    for view in ['agents', 'feed', 'comments', 'terminal'] + (['scroll'] if android else []):
        comparison = '' if view == 'scroll' else ' compare'
        html.append(f'<h3>{view.title()}</h3><div class="pair{comparison}">')
        if view == 'scroll':
            html.append(figure(folder / 'android-terminal.png', 'Before swipe'))
            html.append(figure(folder / 'android-scroll.png', 'After swipe'))
        else:
            html.append(figure(folder / f'{web}-{view}.png', 'Web'))
            html.append(figure(folder / f'{native}-{view}.png', 'Native'))
        html.append('</div>')
    if android:
        html.append('<h3>Explicit keyboard toggle</h3><div class="pair">')
        html.append(figure(folder / 'android-terminal.png', 'After tapping the transcript'))
        html.append(figure(folder / 'android-keyboard.png', 'After tapping the keyboard button'))
        html.append('</div>')
    html.append('</section>')
html.append('''<dialog><img alt="Full resolution"></dialog><script>
document.querySelector('#overlay').onchange = e => document.body.classList.toggle('overlay', e.target.checked)
document.querySelector('#mix').oninput = e => document.body.style.setProperty('--mix', e.target.value / 100)
const dialog = document.querySelector('dialog')
document.querySelectorAll('figure img').forEach(img => img.onclick = () => {
  dialog.querySelector('img').src = img.src
  dialog.showModal()
})
dialog.onclick = () => dialog.close()
</script>''')
Path('review.html').write_text('\n'.join(html))
