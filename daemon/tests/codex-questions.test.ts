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
const queue = `• Working (25s • esc to interrupt)

• Queued follow-up inputs
  ? 2 questions · 12s
    ⇧← to answer

› Ask Codex to do anything

  GPT-6.3-Astra default · ~/project
  ← for agents · ? for shortcuts`

const folder = `  Folder access
  /Users/test/pi-fabric

  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.
  Your trust decision will be saved.

› 1. Trust and continue
  2. Back to Agent Command Center

  enter continue · esc back · ^c quit
`
const claudeFolder = `/Users/test/project
Quick safety check: Is this a project you created or one you trust?

Claude Code'll be able to read, edit, and execute files here.
Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel`
const currentClaudeFolder = `──────────────
 Trust this folder?

 /private/tmp/project

 Files here can run code without asking. Learn more

 ❯ No, exit
   Yes, I trust this folder

 enter to confirm · esc to cancel`
const agyFolder = `Accessing workspace:

/private/tmp/project

Do you trust the contents of this project?

Antigravity CLI requires permission to read, edit, and execute files here.

> Yes, I trust this folder
  No, exit

  ↑/↓ Navigate · enter Confirm                            Gemini 4 Neon · xhigh`
const movedFolder = folder.replace('› 1.', '  1.').replace('  2.', '› 2.')

const agent: Agent = {pane: 't1', name: '', kind: 'codex', status: 'working', cwd: '/w', title: '', seq: 3, session: '', screen, parent: '', profile: ''}
const poll = (s: State, a: Agent) => Core.step(s, {m: 'polled', agents: [a], ok: true}).state

test('Codex folder access before the first status surfaces once and clears when resolved', () => {
  const starting = {...agent, status: 'unknown' as const, screen: folder}
  const first = poll(emptyState(0), starting)
  expect(first.inbox[0]?.body).toContain('/Users/test/pi-fabric')
  expect(first.inbox[0]?.opts.map(o => o.label)).toEqual(['Trust and continue', 'Back to Agent Command Center'])
  expect(poll(first, {...starting, screen: movedFolder}).inbox).toEqual(first.inbox)
  expect(poll(first, {...starting, screen: ''}).inbox).toEqual([])
  expect(poll(first, agent).inbox).toHaveLength(1)
  expect(poll(first, {...starting, status: 'working'}).inbox).toEqual([])
  expect(poll(emptyState(0), {...starting, kind: 'pi'}).inbox).toEqual([])
  for (const text of [folder.replace('›', ' '), folder + '› Composer', folder.replace('Folder access', ''), screen, queue]) {
    expect(poll(emptyState(0), {...starting, screen: text}).inbox).toEqual([])
  }
})

test('Claude folder access keeps the full path across wraps and requires the warning', () => {
  const parse = (text: string) => Core.arrowFolderAccess(text, 't1', 'claude')
  const wrapped = currentClaudeFolder.replace('/tmp/', '/tmp/\n').replace('asking. Learn', 'asking.\nLearn')
  expect(parse(wrapped)?.body).toContain('Trust this folder?\n/private/tmp/project\n')
  expect(parse(wrapped)).toEqual(parse(currentClaudeFolder))
  expect(parse(currentClaudeFolder.replace('project', '…'))).toBeUndefined()
  expect(parse(currentClaudeFolder.replace('Files here', 'Other text'))).toBeUndefined()
})

test('live folder trust survives a permission status and only asks the user once', () => {
  const dir = mkdtempSync('/tmp/rx-trust-')
  const daemon = new Daemon({...load(), home: dir, data: dir})
  try {
    for (const [kind, text] of [['codex', folder], ['claude', claudeFolder], ['claude', currentClaudeFolder], ['agy', agyFolder]] as const) {
      const a = {...agent, kind, blockKind: 'permission', status: 'blocked' as const, screen: text}
      daemon.gate.onPolled([a])
      const visible = daemon.gate.maskForUi([a])[0]!
      expect(visible.status).toBe('blocked')
      const first = poll(emptyState(0), {...a, status: 'unknown'})
      expect(first.inbox).toHaveLength(1)
      expect(poll(first, visible).inbox).toEqual(first.inbox)
      expect(poll(emptyState(0), visible).inbox[0]?.opts[0]?.action).toHaveProperty('folderChoice')
      expect(poll(first, agent).inbox[0]?.body).not.toEqual(first.inbox[0]?.body)
      for (const stale of [text + '\n› Composer', text.replace(/[›❯>]/g, ' '), text.replace(/enter (continue|to confirm|confirm).*/i, '')]) {
        expect(Core.folderAccess({...a, screen: stale})).toBeUndefined()
        expect(daemon.gate.maskForUi([{...a, screen: stale}])[0]?.status).toBe('working')
      }
    }
    expect(daemon.gate.queryLog().events).toHaveLength(0)
  } finally {
    daemon.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('queued questions offer review once, then become answerable without a duplicate card', () => {
  const queued = poll(emptyState(0), {...agent, screen: queue})
  const review = queued.inbox[0]!
  expect(review.body).toBe('Codex has 2 questions for you.')
  expect(review.opts.map(o => o.key)).toEqual(['r'])
  expect(poll(queued, {...agent, screen: queue.replace('12s', '1m 3s')}).inbox).toEqual(queued.inbox)
  const single = poll(queued, {...agent, screen: queue.replace('2 questions · 12s', '1 question')})
  expect(single.inbox.map(i => i.body)).toEqual(['Codex has a question for you.'])
  const expanded = poll(single, agent)
  expect(expanded.inbox).toHaveLength(1)
  expect(expanded.inbox[0]!.opts.map(o => o.key)).toEqual(['1', '2', '3'])
  expect(poll(queued, {...agent, screen: 'Working'}).inbox).toEqual([])
  expect(poll(emptyState(0), {...agent, kind: 'pi', screen: queue}).inbox).toEqual([])
  for (const text of [queue.replace('⇧←', '⇧→'), queue.replace('›', ' '), queue.replace('• Queued', 'Queued'), queue + '\n' + screen]) {
    expect(Core.queuedCodexQuestion(text, 't1')).toBeUndefined()
  }
})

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

test('read visible working panes and recheck the question before sending a digit', async () => {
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
    expect(reads).toContainEqual({terminal: 't1', lines: 0})
    expect(reads).toContainEqual({terminal: 't2', lines: 0})
    const card = Core.step(emptyState(0), {m: 'polled', ok: true, agents}).state.inbox[0]!
    const action = card.opts[1]!.action
    visible = screen.replace('May I', 'Should I')
    expect((await daemon.perform(1, '', action)).ok).toBe(false)
    expect(presses).toEqual([])
    visible = screen
    expect((await daemon.perform(2, '', action)).ok).toBe(true)
    expect(presses).toEqual([{terminal: 't1', keys: ['2']}])
    const review = poll(emptyState(0), {...agent, screen: queue}).inbox[0]!.opts[0]!.action
    expect((await daemon.perform(3, '', review)).ok).toBe(false)
    visible = queue
    expect((await daemon.perform(4, '', action)).ok).toBe(false)
    expect((await daemon.perform(5, '', review)).ok).toBe(true)
    expect(presses).toEqual([{terminal: 't1', keys: ['2']}, {terminal: 't1', keys: ['shift+left']}])
    visible = folder
    const starting = {...working, status: 'unknown' as const}
    const [startup] = await daemon.screens([starting], [starting])
    const [trust, back] = poll(emptyState(0), startup!).inbox[0]!.opts
    visible = folder.replace('pi-fabric', 'another-folder')
    expect((await daemon.perform(6, '', trust!.action)).ok).toBe(false)
    expect(presses).toHaveLength(2)
    visible = movedFolder.replace('^c quit', '⌃c quit')
    expect(poll(emptyState(0), {...starting, screen: visible}).inbox[0]?.opts).toEqual(Core.codexFolderAccess(movedFolder, 't1')?.opts)
    expect((await daemon.perform(7, '', trust!.action)).ok).toBe(true)
    expect(presses.at(-1)).toEqual({terminal: 't1', keys: ['up', 'enter']})
    expect((await daemon.perform(8, '', back!.action)).ok).toBe(true)
    expect(presses.at(-1)).toEqual({terminal: 't1', keys: ['esc']})
    const proceed = `  echo final line
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 A quote after an opening brace in this command can't be checked before it runs

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and switch to auto mode · auto mode handles these prompts for you
   3. No
 ↑ 508 more lines
 tab to amend · ctrl+x to report unwanted prompt · esc to cancel`
    visible = proceed
    const liveClaude = {...working, kind: 'claude' as const}
    const [prompt] = await daemon.screens([liveClaude], [liveClaude])
    expect(prompt).toMatchObject({status: 'blocked', blockKind: 'permission'})
    const ask = poll(emptyState(0), prompt!).inbox[0]!
    expect(ask.opts).toEqual([])
    expect(ask.body).toContain('508 lines hidden')
    visible = proceed.replace('❯ 1.', '  1.').replace(/ tab to amend.*/, ' Send or clear your message to answer · ctrl+s to stash\n❯ 1')
    const [draft] = await daemon.screens([liveClaude], [prompt!])
    expect(draft?.status).toBe('blocked')
    expect(poll(emptyState(0), draft!).inbox[0]?.body).toContain('Draft focused')
    for (const stale of [proceed + '\n❯ draft', proceed.replace('❯ 1.', '  1.'), proceed.replace('esc to cancel', '')]) {
      visible = stale
      expect((await daemon.screens([liveClaude], [prompt!]))[0]?.status).toBe('working')
    }
    visible = claudeFolder
    const [claude] = await daemon.screens([{...starting, kind: 'claude'}], [])
    const yes = poll(emptyState(0), claude!).inbox[0]!.opts[1]!.action
    visible = claudeFolder.replace('/Users/test/project', '/Users/test/other')
    expect((await daemon.perform(9, '', yes)).ok).toBe(false)
    visible = claudeFolder.replace('❯ No', '  No').replace('  Yes', '❯ Yes')
    expect((await daemon.perform(10, '', yes)).ok).toBe(true)
    expect(presses.at(-1)).toEqual({terminal: 't1', keys: ['enter']})
    visible = agyFolder
    const [agy] = await daemon.screens([{...starting, kind: 'agy'}], [])
    const startupState = poll(emptyState(0), agy!)
    const item = startupState.inbox[0]!
    const running = {...working, kind: 'agy' as const}
    visible = agyFolder.replace(/Confirm +Gemini/, 'Confirm\n                                  Gemini')
    const [split] = await daemon.screens([running], [])
    expect(split).toMatchObject({status: 'blocked', blockKind: 'question'})
    expect(poll(emptyState(0), split!).inbox).toEqual([item])
    const remote = {...split!, pane: 'desk-1/t42', profile: 'mono'}
    const [shown] = daemon.gate.maskForUi([remote])
    expect(shown?.status).toBe('blocked')
    expect(poll(emptyState(0), shown!).inbox[0]?.opts[0]?.action).toMatchObject({pane: remote.pane, folderChoice: '1'})
    expect(Core.arrowFolderAccess(visible + '\n› Composer', 't1')).toBeUndefined()
    expect(Core.arrowFolderAccess(visible.replace('Gemini 4 Neon', 'Other output'), 't1')).toBeUndefined()
    visible = agyFolder
    const [waiting] = await daemon.screens([running], [agy!])
    expect(waiting?.status).toBe('blocked')
    expect(poll(startupState, waiting!).inbox).toEqual([item])
    expect(poll(emptyState(0), waiting!).inbox[0]?.body).toEqual(item.body)
    visible = 'Accept this file edit?\n> 1. Yes, accept this change\n  2. No, reject this change\n↑/↓ Navigate · f full diff\nesc to cancel'
    expect((await daemon.screens([running], []))[0]).toMatchObject({status: 'blocked', blockKind: 'permission'})
    visible = agyFolder + '\n› Composer'
    const [resolved] = await daemon.screens([running], [waiting!])
    expect(resolved?.status).toBe('working')
    expect(poll(startupState, resolved!).inbox).toEqual([])
    expect(presses).toHaveLength(5)
    visible = agyFolder
    expect(item.opts.map(o => o.label)).toEqual(['Yes, I trust this folder', 'No, exit'])
    expect(item.body).toContain('/private/tmp/project')
    expect((await daemon.perform(11, '', item.opts[1]!.action)).ok).toBe(true)
    expect(presses.at(-1)).toEqual({terminal: 't1', keys: ['down', 'enter']})
    visible = agyFolder.replace('/private/tmp/project', '/private/tmp/other')
    expect((await daemon.perform(12, '', item.opts[0]!.action)).ok).toBe(false)
    visible = agyFolder.replace('> Yes', '  Yes').replace('  No', '> No').replace('Gemini 4 Neon · xhigh', '')
    expect((await daemon.perform(13, '', item.opts[0]!.action)).ok).toBe(true)
    expect(presses.at(-1)).toEqual({terminal: 't1', keys: ['up', 'enter']})
  } finally {
    daemon.close()
    server.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

const written = `• Queued follow-up inputs

  Which screen was open when you
  lost the alert?

  Type your answer

  enter submit   ⌃] skip   ⇧→ main prompt`

test('reviewing a written Codex question keeps it live without exposing drafts or offering keys', () => {
  const queued = poll(emptyState(0), {...agent, screen: queue})
  const open = poll(queued, {...agent, screen: written})
  expect(open.inbox.map(i => [i.kind, i.body, i.opts])).toEqual([['ask', 'Which screen was open when you lost the alert?', []]])
  expect(open.agents[0]?.status).toBe('working')
  const typing = written.replace('Type your answer', 'private draft').replace('⇧→ main prompt', '\n⇧← prev question  ⇧→ next question')
  expect(poll(open, {...agent, screen: typing}).inbox).toEqual(open.inbox)
  expect(poll(open, {...agent, screen: written.replace('Which screen', 'Which window')}).inbox[0]?.id).not.toBe(open.inbox[0]?.id)
  expect(poll(open, agent).inbox[0]?.opts).toHaveLength(3)
  expect(poll(open, {...agent, screen: 'Working'}).inbox).toEqual([])
  for (const text of [written + '\n› Main composer', written.replace('• Queued', 'Queued'), written.replace('submit', 'edit')]) {
    expect(poll(emptyState(0), {...agent, screen: text}).inbox).toEqual([])
  }
})

test('blocked text prompts stay live until the harness resumes', () => {
  for (const kind of ['claude', 'pi', 'pi-fabric', 'agy', 'opencode', 'amp', 'grok']) {
    const blocked = {...agent, kind, status: 'blocked' as const, screen: 'Which folder?'}
    const open = poll(emptyState(0), blocked)
    expect(open.inbox.map(i => [i.kind, i.opts])).toEqual([['ask', []]])
    expect(poll(open, blocked).inbox).toEqual(open.inbox)
    expect(poll(open, {...blocked, status: 'working', screen: written}).inbox).toEqual([])
  }
})
