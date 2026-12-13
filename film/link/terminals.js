// Feed the same ANSI produced by Pi into the terminal distributed with Reflex.
const displays=[]
const promptText='Render three previews'
const keyTimes=[...promptText].map((_,i)=>11.72+i*.167+(i>=7?.16:0)+(i>=13?.19:0))
const echoDelay=.86, submitAt=16.86, toolsAt=28*60/92
function paintEcho(term,confirmed,typed){
  const screen=term.element.querySelector('.xterm-screen')
  let overlay=screen.querySelector('.term-echo-overlay')
  if(overlay)overlay.remove()
  if(typed<=confirmed)return
  overlay=document.createElement('div')
  overlay.className='term-echo-overlay'
  const {width:w,height:h}=term._core._renderService.dimensions.css.cell
  const pending=promptText.slice(confirmed,typed)
  const theme=term.options.theme
  Object.assign(overlay.style,{left:confirmed*w+'px',top:(term.rows-4)*h+'px',
    width:(pending.length+1)*w+'px',height:h+'px',lineHeight:h+'px',
    fontFamily:term.options.fontFamily,fontSize:term.options.fontSize+'px',fontWeight:400,
    color:theme.foreground,background:theme.background})
  for(const ch of pending){
    const span=document.createElement('span')
    span.className='term-echo-ch'
    span.style.width=w+'px'
    span.textContent=ch
    overlay.append(span)
  }
  const caret=document.createElement('span')
  caret.className='term-echo-caret'
  Object.assign(caret.style,{width:w+'px',background:theme.foreground})
  overlay.append(caret)
  screen.append(overlay)
}
function attachScreen(selector,cols,rows,fontSize){
  const mount=document.querySelector(selector+' .screen')
  const term=new Terminal({cols,rows,disableStdin:true,scrollback:0,allowTransparency:false,
    fontFamily:'"Reflex Mono","Reflex Symbols",monospace',fontSize,lineHeight:cols===52?1.24:1.06,
    theme:{background:'#1a1b26',foreground:'#c0caf5'},minimumContrastRatio:1})
  term.open(mount)
  displays.push({term,cols,rows,selector,previous:''})
}
function paintSessions(t){
  for(const d of displays){
    const {selector,cols,rows,term}=d
    const mobile=cols===52, recovery=selector==='#recover'
    if(mobile?(t<10.4||t>18.3):recovery?(t<31.29||t>36.54):(t<18.25||t>23.49))continue
    const clock=recovery&&t>=32.3&&t<33.88?32.3:t
    const tick=Math.floor(clock*4)
    const typed=keyTimes.filter(at=>at<=t).length
    const confirmed=keyTimes.filter(at=>at+echoDelay<=t).length
    const index=t<submitAt?confirmed:t<toolsAt?26:t<20.2?22:t<23.5?23:t<35.1?24:25
    const key=index+':'+typed+':'+tick
    if(!mobile){
      const ring=document.querySelector(selector+' .ring')
      ring.style.transform='rotate('+clock*400+'deg)'
    }
    if(d.previous===key)continue
    d.previous=key
    const elapsed=Math.min(19,Math.max(1,Math.floor(clock-toolsAt)))
    let ansi=sessionFrames[cols][index].replace(/1s(?=\x1b\[39m)/,elapsed+'s').replace(/[◐◓◑◒]/g,'◐◓◑◒'[tick%4]).replace(/⠋/g,'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[tick%10])
    // Hide Pi's reverse-video caret while Reflex paints the pending input.
    if(typed>confirmed)ansi=ansi.replace('\x1b[7m \x1b[27m',' ')
    const y=Math.max(1,rows-ansi.split('\n').length+1)
    term._core.writeSync('\x1b[?25l\x1b[0m\x1b[2J\x1b['+y+';1H'+ansi)
    if(mobile){
      paintEcho(term,confirmed,typed)
      document.querySelector('#sGlyph').className='g '+(t<submitAt?'idle':'working')
    }
    else{
      const mac=document.querySelector(selector+' .popout')
      const ring=mac.querySelector('.ring')
      ring.style.opacity=index===25?0:1
      mac.querySelector('.gl').style.background=index===25?'radial-gradient(circle,#89cda1 40%,transparent 46%)':'none'
      mac.querySelector('.tm-st span').textContent=index===25?'done':'working'
    }
  }
}
const sessionsReady=Promise.all([document.fonts.load('12px "Reflex Mono"'),document.fonts.load('12px "Reflex Symbols"','◐'),document.fonts.ready]).then(()=>{
  attachScreen('#mobileTerm',52,23,12)
  attachScreen('#compact',65,20,12.5)
  attachScreen('#recover',65,20,12.5)
})
