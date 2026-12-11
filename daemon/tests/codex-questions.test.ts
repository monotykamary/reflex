import {expect, test} from 'bun:test'
import {mkdtempSync, rmSync} from 'node:fs'
import {createServer} from 'node:net'
import {Daemon, load} from '../src/main.ts'
import * as Core from '../src/core.ts'
import {emptyState, type Agent, type State} from '../src/model.ts'

const screen = `• Working (14m 12s · esc to interrupt)

• Queued follow-up inputs

  May I run those new validation cycles
  before publishing?

  › 1. Run new cycles with complete logs
    2. Keep these drafts unpublished
    3. Other

  enter submit   ^] skip   ⇧⇥ main prompt
`
const agent: Agent = {pane: 't1', name: '', kind: 'codex', status: 'working', cwd: '/w', title: '', seq: 3, session: '', screen, parent: '', profile: ''}
const poll = (s: State, a: Agent) => Core.step(s, {m: 'polled', agents: [a], ok: true}).state

test('working Codex asks once, replaces identical choices for a new question and still reports completion', () => {
  const first = poll(poll(emptyState(0), {...agent, screen: ''}), agent)
  expect(first.agents[0]?.status).toBe('working')
  expect(first.inbox).toHaveLength(1)
  const card = first.inbox[0]!
  expect(card.kind).toBe('ask')
  expect(card.body.startsWith('May I run those new validation cycles before publishing?')).toBe(true)
  expect(card.opts.map(o => o.label)).toEqual(['Run new cycles with complete logs', 'Keep these drafts unpublished', 'Other'])
  const answer = Core.step(first, {m: 'answer', item: card.id, key: '2'})
  expect(answer.state.pending[0]?.action).toEqual({type: 'press', pane: 't1', key: '2', expectedQuestion: card.body})
  const moved = screen.replace('14m', '15m').replace('› 1.', '  1.').replace('  2.', '› 2.')
  const same = poll(first, {...agent, seq: 4, screen: moved})
  expect(same.inbox).toEqual(first.inbox)
  const next = poll(same, {...agent, screen: screen.replace('May I', 'Should I').replace('⇧⇥ main prompt', '\n⇧⇥ prev question')})
  expect(next.inbox).toHaveLength(1)
  expect(next.inbox[0]?.id).not.toBe(card.id)
  const cleared = poll(next, {...agent, screen: 'Working'})
  expect(cleared.inbox).toEqual([])
  expect(poll(first, {...agent, status: 'idle', screen: ''}).inbox.map(i => i.kind)).toEqual(['ready'])
})

test('ignore other harnesses, ordinary lists, unfocused or historical prompts', () => {
  expect(poll(emptyState(0), {...agent, kind: 'claude'}).inbox).toEqual([])
  for (const text of [screen.replace('›', ' '), screen.split('enter submit')[0]!, screen + '› Main composer', screen.replace('main prompt', 'cancel')]) {
    expect(Core.codexQuestion(text, 't1')).toBeUndefined()
  }
})

test('read only the visible Codex pane and recheck the question before sending a digit', async () => {
  const dir = mkdtempSync('/tmp/rx-ask-')
  const core = dir + '/core.sock'
  const daemon = new Daemon({...load(), home: dir, data: dir, core})
  let visible = screen
  const reads: unknown[] = []
  const presses: unknown[] = []
  const server = createServer(socket => {
    socket.once('data', data => {
      const {method, params} = JSON.parse(data.toString())
      if (method === 'terminal.read') reads.push(params)
      if (method === 'terminal.keys') presses.push(params)
      socket.end(JSON.stringify({jsonrpc: '2.0', id: 1, result: {text: visible}}) + '\n')
    })
  })
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(core, resolve))
    const working = {...agent, screen: ''}
    const agents = await daemon.screens([working, {...working, kind: 'pi', pane: 't2'}], [working])
    expect(reads).toEqual([{terminal: 't1', lines: 0}])
    const card = Core.step(emptyState(0), {m: 'polled', ok: true, agents}).state.inbox[0]!
    const action = card.opts[1]!.action
    visible = screen.replace('May I', 'Should I')
    expect((await daemon.perform(1, '', action)).ok).toBe(false)
    expect(presses).toEqual([])
    visible = screen
    expect((await daemon.perform(2, '', action)).ok).toBe(true)
    expect(presses).toEqual([{terminal: 't1', keys: ['2']}])
  } finally {
    daemon.close()
    server.close()
    rmSync(dir, {recursive: true, force: true})
  }
})
