// Shared by the installed Pi, Amp and OpenCode adapters. Acknowledge only
// after the adapter has constructed a continuation or admitted a prompt.
import {createConnection} from 'node:net'
import {join} from 'node:path'

export function handoff(pane, harness, session, accept) {
  if (!pane || !session || typeof session !== 'string') return
  const home = process.env.HOME.split('/.reflex/profiles/')[0]
  const data = process.env.REFLEX_DATA || join(home, 'Library/Application Support/Reflex')
  return new Promise(resolve => {
    const socket = createConnection(process.env.REFLEX_FEED_SOCKET || join(data, 'feed.sock'))
    let line = '', receiving = true
    const finish = () => { socket.destroy(); resolve() }
    socket.setTimeout(750, finish)
    socket.once('error', finish)
    socket.once('end', finish)
    socket.once('connect', () => {
      socket.write(JSON.stringify({op: 'turn_end', pane, harness, session}) + '\n')
    })
    socket.setEncoding('utf8')
    socket.on('data', async chunk => {
      if (!receiving) return
      line += chunk
      if (line.length > 512 * 1024) return finish()
      if (!line.includes('\n')) return
      receiving = false
      try {
        const {reason} = JSON.parse(line)
        if (!reason) return finish()
        const result = await accept(reason)
        if (!result || socket.destroyed) return finish()
        socket.end('+')
        resolve(result)
      } catch { finish() }
    })
  })
}
