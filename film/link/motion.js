const $ = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const tl = gsap.timeline({paused:true,defaults:{ease:'expo.out',duration:.65}})
const beat = 60/92
window.hits=[]
const hit = (time,name='opt_tap',gain=.68)=>hits.push([time,name,gain])
const reveal = (target,time,props={})=>tl.from(target,{opacity:0,y:42,...props},time)
// Match the masked, staggered word lifts from Doomscroll.
function line(target,time){
  const title=$(target)
  const walker=document.createTreeWalker(title,NodeFilter.SHOW_TEXT)
  const nodes=[]
  while(walker.nextNode())nodes.push(walker.currentNode)
  for(const node of nodes){
    node.replaceWith(...node.textContent.split(/(\s+)/).map(text=>{
      if(!text.trim())return text
      const mask=document.createElement('span'), word=document.createElement('span')
      mask.className='mask'
      word.className='word'
      word.textContent=text
      mask.append(word)
      return mask
    }))
  }
  tl.fromTo(title.querySelectorAll('.word'),{yPercent:118},{yPercent:0,duration:.56,stagger:.07,ease:'expo.out'},time)
}
$('#sTitle').textContent='pi-fabric · terrain'
$('#sStatus').textContent='Idle · mini'
$('#sConnDot').classList.add('live')

const scenes = [0,8,16,28,36,48,56,64,68].map(x=>x*beat)
all('section').forEach((section,i)=>{
  if(i) tl.set(section,{autoAlpha:1},scenes[i])
  if(i<8) tl.to(section,{scale:.965,autoAlpha:0,y:-22,duration:.29,ease:'power2.in'},scenes[i+1]-.29)
})
gsap.set('section:not(#open)',{autoAlpha:0})
reveal('#open label',0,{y:15,scale:.96})
line('#open h1',.08)
tl.from('u i',{scaleX:0},.91)
reveal('#mobile label',10.52,{y:18})
reveal('#phone .bar',10.74,{y:-15})
reveal('#compact .tm-hd',18.56,{y:-18})
reveal('#recover .tm-hd',31.55,{y:-18})
reveal('#feed .ib-head',36.78,{y:-15})
reveal('#queue .r-author',36.8,{y:14})
reveal('#queue .r-title',36.9,{y:14})
reveal('#queue .p-opt',37.03,{y:14})
tl.set('#sStatus',{textContent:'Working · mini'},submitAt)
reveal('#open p',2.4)
hit(.78,'jev_lock')
line('#link h1',5.22)
reveal('#link p',5.55)
reveal('.machine',6.1,{stagger:.18})
for(let i=0;i<8;i++){
  const track=document.createElement('div')
  track.className='track'
  track.innerHTML='<div class="packet"></div>'
  $('#lanes').append(track)
  tl.from(track,{scaleX:0},6.4+i*.055)
  tl.fromTo(track.firstChild,{x:848,opacity:0},{x:0,opacity:1,duration:.8+i%3*.15,ease:'power1.inOut',repeat:2},7.04+i*.083)
}
reveal('#link small',7.53)
hit(5.22,'jev_lock');hit(7.05,'card_glide')
for(const i of [2,3,4,5,6]){
  const id=['','','mobile','compact','graphics','recover','answer'][i]
  const t=scenes[i]
  line('#'+id+' h2:first-of-type',t)
  if(i!==5) reveal('#'+id+' p:first-of-type',t+.47)
  reveal('#'+id+' '+(i===2?'#phone':'.right'),t+.07,{scale:.93,x:80,duration:.85})
  hit(t,'card_glide')
}
ReflexKeyboard.create($('#keys'))
// Push in on the input row while provisional letters become confirmed.
tl.to('#phone',{scale:1.82,x:68,y:-100,duration:.86,ease:'power3.inOut'},11.44)
tl.to('#phone',{scale:1,x:0,y:0,duration:.78,ease:'power3.inOut'},16.12)
for(const [i,c] of [...promptText].entries()){
  const t=keyTimes[i]
  const key=c===' '?$('.rkbd-key.space .main'):all('.rkbd-key .main').find(el=>el.textContent.toLowerCase()===c.toLowerCase())
  if(key)tl.to(key.parentNode,{scale:.92,backgroundColor:'#4073fa',duration:.075,yoyo:true,repeat:1},t)
  hit(t,'opt_tap',.25)
}
tl.to('.rkbd-key.primary',{scale:.9,backgroundColor:'#91b5ff',duration:.09,yoyo:true,repeat:1},submitAt-.09)
hit(submitAt,'ui_approve')
tl.to('#sGlyph i',{rotation:540,duration:1.35,ease:'none'},submitAt)

reveal('#compact label',18.26)
for(let i=0;i<8;i++){
  const el=document.createElement('span')
  el.textContent=i+1
  $('#receipt').append(el)
  reveal(el,18.99+i*.26,{y:16,duration:.24})
  tl.to(el,{x:-i*68,opacity:0,duration:.35,ease:'power2.in'},21.39)
}
reveal('#explain',20.2)
reveal('#group',21.68,{y:8,scale:.8})
hit(21.68,'jev_lock')
const images=all('#photos img')
tl.from(images[0],{width:804,height:540,duration:.74,ease:'power3.inOut'},25.64)
tl.from(images.slice(1),{scale:.65,x:-180,opacity:0,stagger:.65},26.02)
all('#cache span').forEach((el,i)=>{
  const t=[24.3,26.08,26.73][i]
  reveal(el,t,{y:18})
  hit(t,'cam_toggle',.55)
})
reveal('#ref',27.5)
tl.to(images,{y:-18,stagger:.14,yoyo:true,repeat:1,duration:.72,ease:'sine.inOut'},28.49)
hit(32.3,'cam_toggle')
line('#resume',33.3)
reveal('#positions',33.58)
hit(35.1,'ui_approve')
function selectOption(selector,t){
  tl.to(selector,{scale:.97,duration:.1,yoyo:true,repeat:1},t)
  tl.to(selector,{backgroundColor:'#ffb02124',borderColor:'#ffb02173',duration:.16},t)
  hit(t,'opt_tap')
}
// Move toward the prompt while retaining the original Inbox proportions.
tl.to('#feed',{scale:1.30,x:-10,y:-102,duration:1.12,ease:'power3.inOut'},37.36)
selectOption('#queue .p-opt',38.15)
tl.to('#queue',{opacity:0,y:-18,duration:.2},38.38)
reveal('#choices .r-copy',38.58,{y:18})
reveal('#choices .p-opt',38.69,{y:18,stagger:.08})
selectOption('#choices .p-opt:first-child',40.74)
hit(40.96,'ui_approve')
line('#claim h1:first-child',41.74)
line('#claim h1:last-child',42.39)
hit(41.74,'jev_lock')
reveal('#end img',44.35,{scale:.73,rotation:-8})
line('#end h1',44.58)
reveal('#end p, #end small',45.08,{stagger:.24,y:15})
hit(44.35,'jev_lock')
tl.to('#end',{opacity:0,duration:.5,ease:'power1.in'},48.1)
tl.eventCallback('onUpdate',()=>paintSessions(tl.time()))
window.__timelines={link:tl}
if(window.parent!==window){
  let lastTime=-1
  const sounds={}
  for(const [,name] of hits)sounds[name]??=new Audio('assets/'+name+'.wav')
  addEventListener('message',e=>{
    if(e.source!==parent||!Number.isFinite(e.data?.time))return
    const t=e.data.time
    tl.seek(t,false)
    if(t-lastTime<.14)for(const [at,name,gain] of hits){
      if(lastTime<at&&at<=t){
        const a=sounds[name]
        a.volume=gain
        a.currentTime=0
        a.play().catch(()=>{})
      }
    }
    lastTime=t
  })
  sessionsReady.then(()=>parent.postMessage('ready','*'))
}
