// Actual adapters and shared socket transport, no model or live pane.
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import pi from '../integrations/pi/reflex-gate'
import amp from '../integrations/amp/reflex'
import opencode from '../integrations/opencode/reflex-gate'

const home = mkdtempSync(join(tmpdir(), 'rx-turn-'))
const socket = join(home, 'feed.sock')
const lib = join(home, '.local/lib/reflex')
const labelLog = join(home, 'hc-labels.log')
mkdirSync(lib, {recursive:true})
copyFileSync('integrations/turn.mjs',join(lib,'turn.mjs'))
writeFileSync(join(home,'hc'),`#!/bin/sh\nprintf '%s\\n' "$*" >> "${labelLog}"\n`)
chmodSync(join(home,'hc'),0o755)
Object.assign(process.env,{HOME:home,HC_TERMINAL_ID:'t9',REFLEX_FEED_SOCKET:socket,
  PATH:home,XDG_DATA_HOME:home})
const calls = [], acks = []
const server = createServer(s => {
  s.once('data', raw => {
    const q = JSON.parse(raw.toString())
    calls.push(q)
    s.once('data', b => acks.push(b.toString()))
    s.write('{"reason":"read ')
    s.write('the thread"}\n')
  })
})
await new Promise<void>(resolve=>server.listen(socket,resolve))
try {
  for (const h of ['pi','pi-fabric']) {
    process.env.REFLEX_HARNESS_PROFILE=h+'[work]'
    const handlers={}
    pi({on:(k,fn)=>handlers[k]=fn})
    const ctx={sessionManager:{getSessionId:()=>h}}
    handlers.session_start?.({},ctx)
    const settle=handlers.agent_before_settle
    assert.equal(await settle({aborted:true},ctx),undefined)
    const result=await settle(h==='pi'?{entries:[{type:'custom'}]}:{},ctx)
    assert.equal(result.continue,true)
    assert.equal(result.message,'read the thread')
    assert.equal(result.entries.at(-1).content,result.message)
    if(h==='pi')assert.equal(result.entries.length,2)
  }
  process.env.REFLEX_HARNESS_PROFILE='amp[]'
  const events={}
  amp({on:(k,fn)=>events[k]=fn,logger:{log(){}},system:{workspaceRoot:'/tmp'}})
  const event={thread:{id:'T-abc'},message:'test',messages:[{role:'assistant',stopReason:'end_turn',content:[]}]}
  events['session.start'](event)
  assert.equal(await events['agent.end']({...event,status:'cancelled'}),undefined)
  assert.deepEqual(await events['agent.end']({...event,status:'done'}),{action:'continue',userMessage:'read the thread'})
  let admitted=false
  const plugin=await opencode({directory:'/tmp',client:{session:{
    get:async ({path})=>({data:{id:path.id,parentID:path.id==='child'?'parent':undefined}}),
    promptAsync:async ({path,body})=>{
      assert.equal(path.id,'root')
      assert.equal(body.parts[0].text,'read the thread')
      return {response:{ok:admitted}}
    },
  }}})
  const finish=async(sessionID)=>{
    await plugin['chat.message']({sessionID},{parts:[{type:'text',text:'ok'}]})
    await plugin.event({event:{type:'session.idle',properties:{sessionID}}})
  }
  await finish('child')
  await finish('root')
  admitted=true
  await finish('root')
  await new Promise(r=>setTimeout(r,150))
  assert.deepEqual(calls.map(q=>q.harness),['pi','pi-fabric','amp','opencode','opencode'])
  assert.ok(calls.every(q=>q.op==='turn_end' && q.pane==='t9' && q.session))
  assert.deepEqual(acks,['+','+','+','+'])
  const labels=readFileSync(labelLog,'utf8').trim().split('\n')
  assert.ok(labels.includes('label t9 reflex.session=pi'),labels.join('\n'))
  assert.ok(labels.includes('label t9 reflex.session=pi-fabric'),labels.join('\n'))
  assert.ok(labels.includes('label t9 reflex.session=T-abc'),labels.join('\n'))
  assert.ok(labels.includes('label t9 reflex.session=root'),labels.join('\n'))
  assert.ok(!labels.includes('label t9 reflex.session=child'),labels.join('\n'))
  console.log('Pi, Pi Fabric, Amp and OpenCode handoffs passed')
} finally {
  server.close()
  rmSync(home,{recursive:true,force:true})
}
