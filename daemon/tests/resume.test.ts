import {expect, test} from 'bun:test'
import * as Js from '../src/js.ts'
import {RemoteResumes} from '../src/resume.ts'

const t = {machine: 'box', kind: 'codex', session: 's1', profile: 'tom'}
const pane = 'box/t7'
const receipt = Js.done({pane, detail: 'started'})
const row = {address: pane, labels: {'reflex.kind': 'codex', 'reflex.profile': 'tom', 'reflex.session': 's1'}}
const list = (terminals: unknown[] = [], state = 'connected') => async () =>
  Js.read(JSON.stringify({terminals, machines: [{name: 'box', state}]}))
const recent = () => new Set<string>()
const impossible = async (): Promise<never> => { throw Error('unexpected path') }

test('auto restore, user resume and feed replies share a launch before a pane exists', async () => {
  const gate = new RemoteResumes()
  let launches = 0, reused = 0
  const run = () => gate.run(t, list(), recent, async () => {
    launches++
    await Bun.sleep(5)
    return receipt
  }, async p => {
    expect(p).toBe(pane)
    reused++
    return receipt
  })
  expect(await Promise.all(Array.from({length: 32}, run))).toEqual(Array(32).fill(receipt))
  expect(launches).toBe(1)
  expect(reused).toBe(31)
  // A stale snapshot cannot reopen the launch window or receive a prompt.
  expect((await gate.run(t, list(), recent, impossible, impossible)).ok).toBe(false)
  // Dispatch two reaches the daemon after dispatch one returned, but before
  // the agent took over its new terminal.
  await gate.run(t, list([{...row, foreground: {argv: ['bash']}}]), recent, impossible, async () => receipt)
  await gate.run(t, list([{...row, state: 'finished'}]), recent, async () => receipt, impossible)
})

test('reuses a live or OSC-restarting pane, retries after failure, refuses an uncertain snapshot', async () => {
  const gate = new RemoteResumes()
  const reuse = async (p: string) => { expect(p).toBe(pane); return receipt }
  await gate.run(t, list([row]), recent, impossible, reuse)
  await gate.run(t, list([{...row, foreground: {argv: ['bash']}}]), () => new Set([pane]), impossible, reuse)
  expect((await gate.run(t, list([], 'offline'), recent, impossible, impossible)).ok).toBe(false)
  expect((await gate.run(t, list(), recent, async () => Js.fail(1, 'failed'), impossible)).ok).toBe(false)
  const others = [{...row, address: 'other/t7'}, {...row, labels: {...row.labels, 'reflex.profile': 'someone'}}]
  expect(await gate.run(t, list(others), recent, async () => receipt, impossible)).toEqual(receipt)
})

test('pi file and id join, independent profiles can resume concurrently', async () => {
  const gate = new RemoteResumes()
  const pi = {...t, kind: 'pi'}
  const first = gate.run(pi, list(), recent, async () => receipt, impossible)
  const same = gate.run({...pi, session: '/tmp/date_s1.jsonl'}, impossible, recent, impossible, async () => receipt)
  const other = gate.run({...pi, profile: 'other'}, list(), recent, async () => receipt, impossible)
  await Promise.all([first, same, other])
})

test('daemon resume dispatch uses one terminal.run across simultaneous and queued calls', async () => {
  const {Daemon} = await import('../src/main.ts')
  const unix = '/tmp/resume-' + crypto.randomUUID() + '.sock'
  let runs = 0
  const server = Bun.listen({
    unix, socket: {
      data(socket, bytes) {
        const {method, params} = JSON.parse(bytes.toString())
        const result = method === 'terminal.list'
          ? {machines: [{name: 'box', state: 'connected'}], terminals: runs ? [row] : []}
          : {address: pane}
        if (method === 'terminal.run') {
          expect(params.labels['reflex.session']).toBe('s1')
          runs++
        }
        socket.end(JSON.stringify({jsonrpc: '2.0', id: 1, result}) + '\n')
      },
    },
  })
  try {
    const daemon: InstanceType<typeof Daemon> = Object.assign(Object.create(Daemon.prototype), {
      cfg: {core: unix, shell: '/bin/sh', home: '/home/test'},
      remoteResumes: new RemoteResumes(), recentRestarted: new Map(), recordUse: async () => {},
    })
    const dispatch = (i: number) => daemon.resumePaneOn(true, i, 'box', 'box:/app', 'codex', 's1', 'resume', '', 'tom')
    const calls = await Promise.all([dispatch(1), dispatch(2)])
    calls.push(await dispatch(3))
    expect(calls.map(r => r.ok && r.v.pane)).toEqual([pane, pane, pane])
    expect(runs).toBe(1)
  } finally { server.stop(true) }
})

test('failed lookups release ownership, startup grace expires for a shell left behind', async () => {
  let now = 0
  const gate = new RemoteResumes(() => now)
  await expect(gate.run(t, impossible, recent, impossible, impossible)).rejects.toThrow('unexpected path')
  expect((await gate.run(t, async () => Js.read('{}'), recent, impossible, impossible)).ok).toBe(false)
  await gate.run(t, list(), recent, async () => receipt, impossible)
  now = 16_000
  const shell = [{...row, foreground: {argv: ['bash']}}]
  expect(await gate.run(t, list(shell), recent, async () => receipt, impossible)).toEqual(receipt)
})
