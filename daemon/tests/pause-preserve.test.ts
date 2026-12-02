import {expect, test} from 'bun:test'
import * as Core from '../src/core.ts'
import {mergeCoreAgents, TRANSIENT_MISSING_MS} from '../src/main.ts'
import {emptyState, type Agent} from '../src/model.ts'

const ASK_SCREEN = 'Run git status?\n❯ 1. Yes\n  2. No'

const mkAgent = (overrides: Partial<Agent> = {}): Agent => ({
  pane: 'box/t1',
  name: 'claude',
  kind: 'claude',
  status: 'blocked',
  cwd: '/data/home/app',
  title: 'Run command',
  seq: 7,
  session: 'sess-1',
  screen: ASK_SCREEN,
  parent: '',
  profile: '',
  ...overrides,
})

test('paused machine preserves blocked agent and inbox ask card before herdr-core marks machine down', () => {
  const blocked = mkAgent()
  let st = Core.step(emptyState(0), {m: 'polled', ok: true, agents: [blocked]}).state
  expect(st.inbox.length).toBe(1)
  expect(st.inbox[0]!.kind).toBe('ask')
  expect(st.inbox[0]!.opts.map((o) => o.key)).toEqual(['1', '2'])

  // Box is suspending: herdr-core stops listing box/t1 while still calling box "connected".
  const transient = new Map<string, number>()
  const closed = new Map<string, number>()
  const paused = new Set<string>(['box'])
  const merged = mergeCoreAgents([], [], paused, [blocked], transient, closed, 1000)

  expect(merged.effectiveDown.has('box')).toBe(true)
  expect(merged.agents).toEqual([blocked])

  // Feeding merged agents into Core.step keeps the ask card and screen intact.
  st = Core.step(st, {m: 'polled', ok: true, agents: merged.agents}).state
  expect(st.inbox.length).toBe(1)
  expect(st.inbox[0]!.pane).toBe('box/t1')
  expect(st.agents[0]!.screen).toBe(ASK_SCREEN)

  // Once herdr-core moves box into `down`, paused set can empty and card still stays.
  const mergedDown = mergeCoreAgents([], ['box'], new Set(), merged.agents, transient, closed, 5000)
  expect(mergedDown.effectiveDown.has('box')).toBe(true)
  expect(mergedDown.agents).toEqual([blocked])
  st = Core.step(st, {m: 'polled', ok: true, agents: mergedDown.agents}).state
  expect(st.inbox.length).toBe(1)

  // After resume and answering, agent moves to working and ask card clears.
  const working = mkAgent({status: 'working', seq: 8, screen: ''})
  const mergedUp = mergeCoreAgents([working], [], new Set(), mergedDown.agents, transient, closed, 10000)
  expect(mergedUp.effectiveDown.has('box')).toBe(false)
  expect(mergedUp.agents).toEqual([working])
  st = Core.step(st, {m: 'polled', ok: true, agents: mergedUp.agents}).state
  expect(st.inbox.length).toBe(0)
})

test('external pause (no /api/machine/pausing) holds blocked agent across transient SSH drop until down', () => {
  const blocked = mkAgent({pane: 'workbench/t3'})
  const transient = new Map<string, number>()
  const closed = new Map<string, number>()

  // Poll 1: suddenly missing while still connected -> held in transient.
  const m1 = mergeCoreAgents([], [], new Set(), [blocked], transient, closed, 1000)
  expect(m1.effectiveDown.has('workbench')).toBe(true)
  expect(m1.agents).toEqual([blocked])

  // Poll 2 (10s later): still held.
  const m2 = mergeCoreAgents([], [], new Set(), m1.agents, transient, closed, 11000)
  expect(m2.effectiveDown.has('workbench')).toBe(true)
  expect(m2.agents).toEqual([blocked])

  // Poll 3 (past TRANSIENT_MISSING_MS without going down): expires cleanly.
  const m3 = mergeCoreAgents([], [], new Set(), m2.agents, transient, closed, 1000 + TRANSIENT_MISSING_MS + 1)
  expect(m3.effectiveDown.has('workbench')).toBe(false)
  expect(m3.agents).toEqual([])
})

test('explicitly closed remote pane is NOT held in transient missing', () => {
  const idle = mkAgent({pane: 'box/t2', status: 'idle'})
  const transient = new Map<string, number>()
  const closed = new Map<string, number>([['box/t2', 950]])

  const merged = mergeCoreAgents([], [], new Set(), [idle], transient, closed, 1000)
  expect(merged.effectiveDown.has('box')).toBe(false)
  expect(merged.agents).toEqual([])
})

test('live agents on a pausing machine are never duplicated before freeze', () => {
  const blocked = mkAgent()
  const transient = new Map<string, number>()
  const closed = new Map<string, number>()

  const merged = mergeCoreAgents([blocked], [], new Set(['box']), [blocked], transient, closed, 1000)
  expect(merged.agents.length).toBe(1)
  expect(merged.effectiveDown.has('box')).toBe(false)
})
