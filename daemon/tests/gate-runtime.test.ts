import {expect, test} from 'bun:test'
import {mkdtempSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {GateRuntime} from '../src/gate-runtime.ts'
import * as Host from '../src/host.ts'
import * as Js from '../src/js.ts'
import type {Agent} from '../src/model.ts'

function okJev(scores: Record<string, number>) {
  return async () =>
    '{"ready":{}}\n' +
    JSON.stringify({
      id: 1,
      ok: true,
      result: {
        answers: Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, {noul: v}])),
      },
    })
}

test('GateRuntime honors opt-in default, live config, away hard-reject, veto, and gate.sock mode 0600', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-rt-'))
  const receipts: string[] = []
  const notes: string[] = []
  const rt = new GateRuntime({
    home: dir,
    data: dir,
    agents: () => [],
    callJev: okJev({
      is_permission_prompt: 0.99,
      harmless_dev_command: 0.96,
      explicitly_requested_by_user: 0.9,
      catastrophic_or_unexpected: 0.01,
      needs_human_judgment: 0.02,
    }),
    press: async () => true,
    type: async () => true,
    prompt: async () => true,
    postNote: (_p, _a, title) => notes.push(title),
    postReceipt: (label) => receipts.push(label),
  })

  const call = async (obj: Record<string, unknown>) => {
    const line = JSON.stringify(obj)
    const r = await Host.unixCall(rt.sockPath, line + '\n', 65536, 2000)
    if (r.ok) return JSON.parse(r.v)
    // Inside macOS Seatbelt sandboxes AF_UNIX connect is blocked; exercise the same handler directly.
    const parsed = Js.read(line)
    expect(parsed.ok).toBe(true)
    return JSON.parse(await rt.handleHook(parsed.ok ? parsed.v : Js.EMPTY_OBJ))
  }

  try {
    await rt.startSocket()
    const st = statSync(rt.sockPath)
    expect(st.mode & 0o777).toBe(0o600)

    // 1. Default opt-in (off): returns "ask" immediately.
    const r1 = await call({harness: 'agy', pane: 't1', command: 'swift test', cwd: dir})
    expect(r1.decision).toBe('ask')

    // 2. Enable intent mode live via updateConfig: harmless command approves!
    const upd = Js.read('{"mode":"intent","undoMs":0,"away":"off"}')
    expect(upd.ok).toBe(true)
    if (upd.ok) rt.updateConfig(upd.v)

    const r2 = await call({harness: 'agy', pane: 't1', command: 'swift test', cwd: dir})
    expect(r2.decision).toBe('allow')
    expect(r2.verdict).toBe('approve')
    expect(receipts.length).toBe(1)

    // 3. Hard-never command while away -> denied with steering message + morning note.
    const updAway = Js.read('{"away":"on"}')
    if (updAway.ok) rt.updateConfig(updAway.v)
    const r3 = await call({harness: 'agy', pane: 't1', command: 'rm -rf /', cwd: dir})
    expect(r3.decision).toBe('deny')
    expect(r3.verdict).toBe('reject_hard')
    expect(r3.reason).toContain('Blocked by Reflex safety policy')
    expect(notes).toContain('blocked while away')

    // 4. User veto silences gate on that pane until next user turn.
    rt.noteUserVeto('t1')
    const r4 = await call({harness: 'agy', pane: 't1', command: 'swift test', cwd: dir})
    expect(r4.decision).toBe('ask')

    rt.noteUserTurn('t1', 'run tests again')
    const r5 = await call({harness: 'agy', pane: 't1', command: 'swift test', cwd: dir})
    expect(r5.decision).toBe('allow')
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('GateRuntime TUI watcher handles Codex abort-to-idle single-flight steer and respects multi-Mac ownership', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-tui-'))
  const pressed: [string, string][] = []
  const prompted: [string, string][] = []
  const notes: string[] = []
  let liveAgents: Agent[] = []

  const rt = new GateRuntime(
    {
      home: dir,
      data: dir,
      agents: () => liveAgents,
      callJev: okJev({
        is_permission_prompt: 0.99,
        harmless_dev_command: 0.1,
        explicitly_requested_by_user: 0.05,
        catastrophic_or_unexpected: 0.2,
        needs_human_judgment: 0.1,
      }),
      press: async (p, k) => {
        pressed.push([p, k])
        return true
      },
      type: async () => true,
      prompt: async (p, t) => {
        prompted.push([p, t])
        return true
      },
      postNote: (_p, _a, title) => notes.push(title),
      postReceipt: () => {},
    },
    {mode: 'intent', away: 'on', awayIdleSec: 600, undoMs: 0, shadow: false, overnightDesign: false},
  )

  try {
    const codexScreen = [
      'Would you like to run the following command?',
      '',
      '$ git push origin main',
      '',
      '› 1. Yes, proceed (y)',
      "  2. Yes, and don't ask again for commands that start with `git push` (p)",
      '  3. No, and tell Codex what to do differently (esc)',
    ].join('\n')

    // Remote Mac pane (not owned locally) must be ignored; local Codex pane gets deferred.
    liveAgents = [
      {pane: 'work/t9', name: 'r', kind: 'codex', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: codexScreen, parent: '', profile: ''},
      {pane: 't2', name: 'l', kind: 'codex', status: 'blocked', cwd: dir, title: '', seq: 5, session: '', screen: codexScreen, parent: '', profile: ''},
    ]

    rt.onPolled(liveAgents)
    await Host.sleep(40)
    expect(pressed).toEqual([['t2', '3']])
    expect(notes).toContain('deferred while away')
    expect(prompted.length).toBe(0)

    // Once Codex aborts back to idle, the single-flight steering message is delivered once.
    liveAgents = [{...liveAgents[1]!, status: 'idle', seq: 6, screen: ''}]
    rt.onPolled(liveAgents)
    rt.onPolled(liveAgents)
    await Host.sleep(20)
    expect(prompted.length).toBe(1)
    expect(prompted[0]![0]).toBe('t2')
    expect(prompted[0]![1]).toContain('User is away')
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})
