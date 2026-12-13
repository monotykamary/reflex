import chromium from '@sparticuz/chromium'
import puppeteer from 'puppeteer-core'
import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const browser = await puppeteer.launch({args:[...chromium.args.filter(x=>x!=='--single-process'),'--allow-file-access-from-files'],executablePath:await chromium.executablePath(),headless:'shell'})
try {
  const page = await browser.newPage()
  page.on('pageerror',e=>console.error(e))
  page.on('requestfailed',r=>console.error(r.url()))
  await page.setViewport({width:1920,height:1080})
  await page.goto(pathToFileURL(process.cwd()+'/index.html').href)
  await page.evaluate(()=>sessionsReady)
  const hits=await page.evaluate(()=>window.hits)
  writeFileSync('mix.txt',hits.map(([t,s])=>'-i assets/'+s+'.wav').join(' '))
  writeFileSync('mix.filter',hits.map(([t,s,v],i)=>`[${i+2}:a]adelay=${Math.round(t*1000)}:all=1,volume=${v}[f${i}];`).join('\n')+'[1:a]volume=0.81[m];[m]'+hits.map((_,i)=>`[f${i}]`).join('')+`amix=inputs=${hits.length+1}:normalize=0:duration=first,alimiter=limit=0.95:level=false[mix]`)
  const session=await page.createCDPSession()
  async function frame(i,path){
    await page.evaluate(async t=>{
      window.__timelines.link.seek(t,false)
      // xterm queues row updates until the next animation frame.
      if ((t>=10.4 && t<=23.5) || (t>=31.29 && t<=36.54))
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    },i/30)
    const {data}=await session.send('Page.captureScreenshot',{format:'jpeg',quality:97,optimizeForSpeed:true})
    writeFileSync(path,Buffer.from(data,'base64'))
  }
  if(process.env.STILLS) for(const i of [60,270,468,531,630,840,1020,1200,1290,1410]) await frame(i,process.env.OUT+'/'+i+'.jpg')
  if(!process.env.STILLS) for(let i=0;i<1458;i++){
    await frame(i,'frames/'+String(i).padStart(4,'0')+'.jpg')
    if(i%150===0)console.log(i)
  }
}finally{await browser.close()}
