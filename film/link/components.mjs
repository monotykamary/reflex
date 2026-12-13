// Keep the phone chrome and the Inbox primitives aligned with their sources.
import {readFileSync, writeFileSync, copyFileSync} from 'node:fs'
const read = path => readFileSync(path,'utf8')
const extract = (source,left,right) => {
  const start=source.indexOf(left), end=source.indexOf(right,start)
  if(start<0||end<0) throw Error('Missing component '+left)
  return source.slice(start,end)
}
const doom=read('../doomscroll/index.html')
const prompt=read('../doomscroll/compositions/audio-prompt.html')
const chrome=extract(read('../../web/index.html'),'<div class="bar">','<div class="switcher"')
  .replace('aria-pressed="false"','aria-pressed="true"')
const icons=extract(doom,'<svg width="0"','</svg>')+'</svg>'
const header=extract(prompt,'<div class="ib-head">','<!-- Vertical Track')
const rail=extract(prompt,'<div class="r-rail" style="bottom:22px','<div class="r-overlay adaptive"')
  .replace('assets/logos/claude.png','assets/codex.png').replace('alt="Claude"','alt="Codex"')
const css=extract(read('../../web/styles.css'),'.bar {','/* Terminal stage')+
  extract(doom,'.inbox-shell {','</style>')
writeFileSync('assets/components.css',css)
writeFileSync('assets/components.js',Object.entries({chrome,icons,header,rail}).map(([id,html])=>
  'document.getElementById('+JSON.stringify('slot-'+id)+').outerHTML='+JSON.stringify(html)+';').join('\n'))
copyFileSync('../../../pi-fabric/media/opencollective/fabric-runtime/fa-avatar.png','assets/fabric.png')
const move=read('../relaunch/compositions/term-move.html')
const launch=read('../relaunch/index.html')
const mac=extract(move,'<div class="tm-hd"','<!-- Real MoveBanner')
  .replace(/ id="tm-[^"]+"/g,'')
  .replace(/<span class="pchip.*?span>/,'')
  .replace(/<div class="tm-ib"><svg class="ic"><use href="#i-pause-circle".*?div>/,'')
  .replace('assets/logos/claude.png','assets/pi.png').replace('claude · mobile','pi-fabric · terrain')
  .replace('box-mobile','mini').replace('class="badge" style="opacity:0"','class="badge"')
  .replace(/<span>working.*?span>\s*<span style="opacity:0">.*?span>/,'<span>working</span>')
const symbols=['desk','box','open-in'].map(id=>extract(launch,'<symbol id="i-'+id+'"','</symbol>')+'</symbol>').join('')
const macCss=extract(move,'.tm-hd {','#tm-chip {').replace('zoom: 2;','').replace('min-width: 140px','min-width: 0')
writeFileSync('assets/mac.js','document.querySelector("svg[aria-hidden]").insertAdjacentHTML("beforeend",'+JSON.stringify(symbols)+');document.querySelectorAll(".popout").forEach(el=>el.insertAdjacentHTML("afterbegin",'+JSON.stringify(mac)+'));')
writeFileSync('assets/mac.css',macCss)
for(const file of ['xterm-6.0.0.js','xterm-6.0.0.css','xterm-LICENSE.txt','logos/pi.png','fonts/geist-mono-1.7.0.woff2','fonts/juliamono-symbols-0.63.2.woff2'])
  copyFileSync('../../web/'+file,'assets/'+file.split('/').at(-1))
// Use the shipping web client's pending-text underline, opacity and caret.
writeFileSync('assets/echo.css',extract(read('../../web/styles.css'),'.term-echo-overlay {','.term-stage.is-scaled'))
