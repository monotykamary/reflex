import test from 'node:test'
import assert from 'node:assert/strict'
import {agentModel, initialSelection} from '../../frontend/src/agentModel.ts'
import {groupLimits, tokenLife} from '../../frontend/src/profileModel.ts'

const agents = [
  {pane: 'parent', title: 'Reflex', harness: 'codex', machine: 'mini', status: 'working', label: 'dev'},
  {
    pane: 'child',
    title: 'Check',
    harness: 'claude',
    machine: '',
    status: 'blocked',
    parent: 'parent',
    label: 'repo',
  },
  {pane: 'other', title: 'Compile', harness: 'codex', machine: 'mini2', status: 'blocked', label: 'build'},
]
const rows = (list, filters = {}) =>
  agentModel(list, {...initialSelection, ...filters}).rows.map(({agent, depth}) => [agent.pane, depth])
test('show blocked roots first and keep children next to parents', () => {
  assert.deepEqual(rows(agents), [
    ['other', 0],
    ['parent', 0],
    ['child', 1],
  ])
  assert.deepEqual(rows(agents, {machine: 'local'}), [['child', 0]])
  assert.deepEqual(rows(agents, {status: 'blocked', harness: 'codex', query: ' @MINI2 '}), [['other', 0]])
  assert.deepEqual(rows(agents, {machine: 'removed', harness: 'removed'}), rows(agents))
})
test('cyclic and deep parent chains never hide or duplicate a session', () => {
  const chain = Array.from({length: 10000}, (_, i) => ({
    ...agents[0],
    pane: String(i),
    parent: String(i ? i - 1 : 9999),
  }))
  const result = rows(chain)
  assert.equal(result.length, chain.length)
  assert.equal(new Set(result.map(([pane]) => pane)).size, chain.length)
  assert.equal(result.at(-1)[1], 3)
})
test('web and native usage cards group periods by model and display token lifetimes', () => {
  const windows = ['5 hours', 'Week', 'Sonnet · 5h', 'Sonnet · Week', 'Opus · Week'].map((label) => ({
    label,
    percent: 34,
    resetsAt: null,
  }))
  assert.deepEqual(
    groupLimits(windows).map(([name, entries]) => [name, entries.map((e) => e.span)]),
    [
      ['All models', ['5h', 'Week']],
      ['Sonnet', ['5h', 'Week']],
      ['Opus', ['Week']],
    ],
  )
  const now = 1700000000000
  assert.equal(tokenLife(now - 60000, now), 'token expired')
  assert.equal(tokenLife(now + 180 * 60000, now), 'token 3h left')
})
