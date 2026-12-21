// Run by test-core-daemon.py against a disposable daemon. Exercise the real
// plugin handlers with synthetic harness events and the daemon's feed socket.
import pi from '../integrations/pi/reflex-gate'
import amp from '../integrations/amp/reflex'
import opencode from '../integrations/opencode/reflex-gate'
import assert from 'node:assert/strict'

const [kind, id] = process.argv.slice(2)
const handlers = {}
const api = { on: (name, fn) => { handlers[name] = fn }, logger: { log() {} }, system: {} }
let handoff
if (kind === 'amp') {
  amp(api)
  const thread = { id }
  handlers['session.start']({ thread })
  handoff = async () => (await handlers['agent.end']({
    thread, status: 'done', message: 'test',
    messages: [{role:'assistant',stopReason:'end_turn',content:[]}],
  }))?.userMessage
} else if (kind === 'opencode') {
  let prompt
  const plugin = await opencode({ directory:'/tmp',client:{session:{
    get: async () => ({data:{id}}),
    promptAsync: async ({body}) => {
      prompt = body.parts[0].text
      return {response:{ok:true}}
    },
  }}})
  await plugin['chat.message']({sessionID:id},{parts:[{type:'text',text:'test'}]})
  handoff = async () => {
    prompt = undefined
    await plugin.event({event:{type:'session.idle',properties:{sessionID:id}}})
    return prompt
  }
} else {
  pi(api)
  handoff = async () => {
    const result = await handlers.agent_before_settle({}, {sessionManager:{getSessionId:()=>id}})
    return kind==='pi' ? result?.entries.at(-1).content : result?.message
  }
}
const text = await handoff()
assert.ok(text?.includes('Retake') && text.includes('Parallel recording'), kind)
assert.equal(await handoff(), undefined)
