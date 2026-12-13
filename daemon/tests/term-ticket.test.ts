import {expect, test} from 'bun:test'
import {terminalTicket} from '../src/term-ticket.ts'

test('relay capabilities bind only the requested terminal and can be used once', async () => {
  const old = process.env.REFLEX_QUIC_URL
  try {
    process.env.REFLEX_QUIC_URL = 'https://relay.example:47824/paint'
    const url = new URL('https://local/ws/term?pane=p1&cols=93&t=secret&paint=1&continuity=1')
    const result = terminalTicket(new Request(url.href,{method:'POST'}),url)!
    const {ticket,endpoint} = await result.json() as {ticket:string,endpoint:string}
    expect(endpoint).toBe('https://relay.example:47824/term')
    const other = new URL('https://local/ws/term?pane=evil')
    const redeem = new Request(other.href,{headers:{'X-Reflex-Ticket':ticket, Upgrade:'websocket'}})
    expect(terminalTicket(redeem, other)).toBeUndefined()
    expect(other.search).toBe('?pane=p1&cols=93&continuity=1')
    expect(terminalTicket(redeem, other)?.status).toBe(403)
  } finally {
    if (old === undefined) delete process.env.REFLEX_QUIC_URL
    else process.env.REFLEX_QUIC_URL = old
  }
})
