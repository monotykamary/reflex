import {expect, test} from 'bun:test'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {childOf} from '../src/hc.ts'
import * as Js from '../src/js.ts'
import type {Agent} from '../src/model.ts'
import {ChildEvents, graceMs, type Child} from '../src/child-events.ts'

const child: Child = {pane: 'box/t2', name: 'helper', created: '20', parent: 't1', kind: 'permission'}
const agent: Agent = {...child, status: 'blocked', kind: 'claude', cwd: '', profile: '', seq: 1, screen: '', title: '', session: ''}
function setup() {
  const sent: string[] = []
  const notes = new ChildEvents(post => sent.push(post.parentPane + ' ' + post.title), graceMs('30'))
  const poll = (time: number, h = child, a = agent) => notes.poll([h], [a], time)
  return {sent, notes, poll}
}

test('approved within grace and cleared produces no note', () => {
  const {notes, sent, poll} = setup()
  poll(0)
  notes.decision(child.pane, 'approve', 2000)
  poll(3000, child, {...agent, status: 'working'})
  poll(35_000, child, {...agent, status: 'idle'})
  expect(sent).toEqual([])
})

test('unresolved through grace sends once despite repaints or a later escalation', () => {
  const {notes, sent, poll} = setup()
  poll(0)
  poll(29999)
  expect(sent).toEqual([])
  poll(30000, child, {...agent, seq: 2})
  poll(45000)
  notes.decision(child.pane, 'ask', 46000)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('t1 box/t2 helper is still waiting')
})

test('deferrals notify immediately but review requests wait for a persistent block', () => {
  const {notes, sent, poll} = setup()
  poll(0)
  notes.decision(child.pane, 'defer', 20)
  expect(sent[0]).toContain('deferred')
  poll(40000)
  poll(41000, child, {...agent, status: 'working'})
  notes.decision(child.pane, 'ask', 42000)
  expect(sent).toHaveLength(1)
  poll(43000)
  poll(72999)
  expect(sent).toHaveLength(1)
  poll(73000)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toContain('still waiting')
})

test('finished children never post, including failures, signals and late deferrals', () => {
  const terminal = {address: 't2', parent: 't1', state: 'finished', notify: false, labels: {'reflex.feed': '1'}, exit_code: 0}
  function parse(fields: object) {
    const result = Js.read(JSON.stringify({...terminal, ...fields}))
    if (!result.ok) throw Error(result.msg)
    return childOf(result.v)
  }
  expect(parse({notify: true})).toEqual([])
  expect(parse({labels: {}})).toEqual([])
  const {notes, sent} = setup()
  notes.poll([], [])
  notes.poll(parse({}), [])
  notes.poll(parse({}), [])
  notes.decision('t2', 'defer')
  notes.poll(parse({exit_code: 2}), [])
  notes.poll(parse({signal: 9, exit_code: null, reason: 'killed'}), [])
  expect(parse({reason: 'killed'})[0]?.cancelled).toBe(true)
  expect(sent).toEqual([])
})

test('usage stop, idle question and ordinary completion', () => {
  const {poll, sent} = setup()
  const idle = {...agent, status: 'idle' as const}
  for (const kind of ['limit', '', 'question']) poll(0, {...child, kind}, idle)
  expect(sent).toEqual([])
})

test('run --bg silences only its own hc run and preserves profile and argv', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-launch-'))
  try {
    writeFileSync(join(dir, 'hc'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', {mode: 0o700})
    const result = Bun.spawnSync(['sh', join(import.meta.dir, '../../scripts/reflex.sh'), 'run', '--bg',
      '--on', 'box', '--cwd', '/a b', '--name', 'review', 'claude[work]', 'two words', '--extra'], {
      env: {...process.env, HOME: dir, PATH: dir + ':/usr/bin:/bin'},
    })
    expect(result.exitCode).toBe(0)
    expect(result.stdout.toString().trim().split('\n')).toEqual([
      'run', '--no-notify', '--bg', '--on', 'box', '--cwd', '/a b', '--name', 'review',
      '--label', 'reflex.feed=1', '--label', 'reflex.kind=claude', '--', 'reflex', 'profile', 'run',
      'claude[work]', 'two words', '--extra',
    ])
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('startup deferral precedes discovery and a prompt repaint does not duplicate it', () => {
  const {notes, sent, poll} = setup()
  notes.decision(child.pane, 'defer', 0)
  poll(500)
  expect(sent).toHaveLength(1)
  poll(40000)
  expect(sent).toHaveLength(1)
})

test('punctuation in terminal output never sends a direct question', () => {
  const {poll, sent} = setup()
  const idle = {...agent, status: 'idle' as const}
  const h = {...child, kind: ''}
  for (const screen of ['Which option?\n────\n❯\n────\n? for shortcuts', '', 'Which option?']) {
    poll(100, h, {...idle, screen})
  }
  expect(sent).toEqual([])
})

test('short help focuses on public commands and the advanced reference retains compatibility', () => {
  const cli = (...args: string[]) => Bun.spawnSync(['sh', join(import.meta.dir, '../../scripts/reflex.sh'), ...args])
  const help = cli('--help').stdout.toString()
  expect(help).toContain('run [--bg]')
  expect(help).toContain('--children')
  expect(help).not.toContain('bus listen')
  expect(cli('--help-all').stdout.toString()).toContain('bus listen')
  expect(cli('helper').exitCode).toBe(1)
  expect(cli('feed', '--help').stdout.toString()).toContain('--children')
})

test('exec preserves literal argv and exit status', () => {
  const cli = (...args: string[]) => Bun.spawnSync(['sh', join(import.meta.dir, '../../scripts/reflex.sh'), 'exec', '.', '--', ...args], {
    env: {...process.env, HOME: '/tmp'},
  })
  const run = cli('printf', '%s|%s', 'a b', "it's $HOME")
  expect(run.stdout.toString()).toBe("a b|it's $HOME")
  expect(cli('exit 7').exitCode).toBe(7)
})

test('short-lived asks and automatic denials leave no child blocker, including before discovery', () => {
  expect(graceMs('')).toBe(60_000)
  expect(graceMs('0')).toBe(0)
  for (const verdict of ['ask', 'reject_hard'] as const) {
    const {sent, notes, poll} = setup()
    notes.decision(child.pane, verdict, 0)
    poll(100)
    notes.decision(child.pane, verdict, 200)
    poll(300, child, {...agent, status: 'working'})
    poll(61_000, child, {...agent, status: 'idle'})
    expect(sent).toEqual([])
  }
})
