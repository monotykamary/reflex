import {expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs'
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

    const beforeApproveAt = Date.now()
    const r2 = await call({harness: 'agy', pane: 't1', command: 'swift test', cwd: dir})
    const afterApproveAt = Date.now()
    expect(r2.decision).toBe('allow')
    expect(r2.verdict).toBe('approve')
    expect(receipts.length).toBe(1)

    // statusJson must serialize recent[i].at as full epoch ms (not 32-bit truncated).
    const status = JSON.parse(rt.statusJson())
    expect(status.recent.length).toBe(1)
    expect(status.recent[0].at).toBeGreaterThanOrEqual(beforeApproveAt)
    expect(status.recent[0].at).toBeLessThanOrEqual(afterApproveAt)
    expect(status.recent[0].at).toBeGreaterThan(1_000_000_000_000)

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

test('GateRuntime masks auto-approved permission prompts in UI and unmasks immediately on escalation, hard-never, or non-permission questions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-mask-'))
  let liveAgents: Agent[] = []
  let republishes = 0
  let resolveJev: ((v: string) => void) | null = null

  const jevAnswer = (scores: Record<string, number>) =>
    '{"ready":{}}\n' +
    JSON.stringify({
      id: 1,
      ok: true,
      result: {
        answers: Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, {noul: v}])),
      },
    })

  const rt = new GateRuntime(
    {
      home: dir,
      data: dir,
      agents: () => liveAgents,
      callJev: () =>
        new Promise<string>((resolve) => {
          resolveJev = resolve
        }),
      press: async () => true,
      type: async () => true,
      prompt: async () => true,
      postNote: () => {},
      postReceipt: () => {},
      republish: () => {
        republishes++
      },
    },
    {mode: 'intent', away: 'off', awayIdleSec: 600, undoMs: 0, shadow: false, overnightDesign: false},
  )

  try {
    const safePermScreen = [
      'Would you like to run the following command?',
      '',
      '$ bun test',
      '',
      '› 1. Yes, proceed (y)',
      '  2. No, cancel (esc)',
    ].join('\n')

    const hardNeverScreen = [
      'Would you like to run the following command?',
      '',
      '$ rm -rf /',
      '',
      '› 1. Yes, proceed (y)',
      '  2. No, cancel (esc)',
    ].join('\n')

    const designQuestionScreen = [
      'Which database adapter should we use?',
      '',
      '› 1. SQLite',
      '  2. Postgres',
    ].join('\n')

    // 1. Owned harmless permission prompt: masked while Jev evaluates, stays masked right after approve press.
    liveAgents = [
      {pane: 't1', name: 'a', kind: 'codex', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: safePermScreen, parent: '', profile: ''},
      {pane: 't2', name: 'b', kind: 'claude', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: hardNeverScreen, parent: '', profile: ''},
      {pane: 't3', name: 'c', kind: 'claude', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: designQuestionScreen, parent: '', profile: ''},
      {pane: 'desk-1/t9', name: 'r', kind: 'codex', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: safePermScreen, parent: '', profile: ''},
      {pane: 'desk-1/t10', name: 'r2', kind: 'claude', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: designQuestionScreen, parent: '', profile: ''},
    ]

    rt.onPolled(liveAgents)
    const maskedDuringEval = rt.maskForUi(liveAgents)
    expect(maskedDuringEval.find((a) => a.pane === 't1')?.status).toBe('working') // owned perm eval -> masked
    expect(maskedDuringEval.find((a) => a.pane === 't2')?.status).toBe('blocked') // active hard-never -> NEVER masked
    expect(maskedDuringEval.find((a) => a.pane === 't3')?.status).toBe('blocked') // design question -> NEVER masked
    expect(maskedDuringEval.find((a) => a.pane === 'desk-1/t9')?.status).toBe('working') // remote perm prompt -> brief grace mask
    expect(maskedDuringEval.find((a) => a.pane === 'desk-1/t10')?.status).toBe('blocked') // remote design question -> NEVER masked

    // Resolve Jev with approve for t1: stays masked during settled grace (no flash while TUI clears).
    await Host.sleep(15)
    expect(resolveJev).not.toBeNull()
    resolveJev!(
      jevAnswer({
        is_permission_prompt: 0.99,
        harmless_dev_command: 0.96,
        explicitly_requested_by_user: 0.9,
        catastrophic_or_unexpected: 0.01,
        needs_human_judgment: 0.01,
      }),
    )
    resolveJev = null
    await Host.sleep(25)
    expect(rt.maskForUi(liveAgents).find((a) => a.pane === 't1')?.status).toBe('working')

    // 2. Escalated prompt (verdict === 'ask'): masked while evaluating, then immediately unmasked + republished!
    const escalateScreen = [
      'Would you like to run the following command?',
      '',
      '$ git push origin main',
      '',
      '› 1. Yes, proceed (y)',
      '  2. No, cancel (esc)',
    ].join('\n')
    liveAgents = [
      {pane: 't4', name: 'd', kind: 'codex', status: 'blocked', cwd: dir, title: '', seq: 2, session: '', screen: escalateScreen, parent: '', profile: ''},
    ]
    const beforeRepub = republishes
    rt.onPolled(liveAgents)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')

    await Host.sleep(15)
    expect(resolveJev).not.toBeNull()
    resolveJev!(
      jevAnswer({
        is_permission_prompt: 0.99,
        harmless_dev_command: 0.1,
        explicitly_requested_by_user: 0.1,
        catastrophic_or_unexpected: 0.2,
        needs_human_judgment: 0.2,
      }),
    )
    resolveJev = null
    await Host.sleep(25)
    expect(republishes).toBeGreaterThan(beforeRepub)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')

    // 3. Hook in-flight masks pane, and hook returning 'ask' immediately unmasks & republishes.
    const hookPane: Agent = {
      pane: 't5',
      name: 'e',
      kind: 'agy',
      status: 'blocked',
      cwd: dir,
      title: '',
      seq: 3,
      session: '',
      screen: escalateScreen,
      parent: '',
      profile: '',
    }
    liveAgents = [hookPane]
    const parsed = Js.read(JSON.stringify({harness: 'agy', pane: 't5', command: 'git push origin main', cwd: dir}))
    expect(parsed.ok).toBe(true)
    const hookPromise = rt.handleHook(parsed.ok ? parsed.v : Js.EMPTY_OBJ)
    await Host.sleep(10)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')

    const beforeHookRepub = republishes
    expect(resolveJev).not.toBeNull()
    resolveJev!(
      jevAnswer({
        is_permission_prompt: 0.99,
        harmless_dev_command: 0.05,
        explicitly_requested_by_user: 0.05,
        catastrophic_or_unexpected: 0.2,
        needs_human_judgment: 0.2,
      }),
    )
    resolveJev = null
    const hookResp = JSON.parse(await hookPromise)
    expect(hookResp.decision).toBe('ask')
    expect(republishes).toBeGreaterThan(beforeHookRepub)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')

    // 4. After hook escalates to 'ask', TUI watcher must mark that prompt seen + escalated
    //    and NEVER re-call Jev or re-mask it while the prompt remains on screen.
    let extraJevCalls = 0
    rt.onPolled(liveAgents)
    await Host.sleep(20)
    expect(resolveJev).toBeNull()
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')
    expect(extraJevCalls).toBe(0)

    // 5. Two consecutive TUI prompts with identical wrapped optsSig and same seq must
    //    both be evaluated (command hash differentiates them in promptKey).
    const mkWrappedAgy = (script: string) =>
      [
        'Command',
        '──────────────────────────────────────────────────────────────',
        'Requesting permission for:',
        `  sh /tmp/${script}`,
        '',
        'Run this command?',
        '> 1. Yes, run command',
        "  2. Yes, and always allow in this conversation for commands that start with 'sh",
        `/tmp/${script}'`,
        '  4. No, cancel',
      ].join('\n')

    liveAgents = [
      {pane: 't6', name: 'f', kind: 'agy', status: 'blocked', cwd: dir, title: '', seq: 10, session: '', screen: mkWrappedAgy('one.sh'), parent: '', profile: 'agy[tom]'},
    ]
    rt.onPolled(liveAgents)
    await Host.sleep(15)
    expect(resolveJev).not.toBeNull()
    resolveJev!(
      jevAnswer({
        is_permission_prompt: 0.99,
        harmless_dev_command: 0.96,
        explicitly_requested_by_user: 0.9,
        catastrophic_or_unexpected: 0.01,
        needs_human_judgment: 0.01,
      }),
    )
    resolveJev = null
    await Host.sleep(20)

    // Same seq=10 and identical first-line option labels, but different command -> must evaluate!
    liveAgents = [
      {pane: 't6', name: 'f', kind: 'agy', status: 'blocked', cwd: dir, title: '', seq: 10, session: '', screen: mkWrappedAgy('two.sh'), parent: '', profile: 'agy[tom]'},
    ]
    rt.onPolled(liveAgents)
    await Host.sleep(15)
    expect(resolveJev).not.toBeNull()
    resolveJev!(
      jevAnswer({
        is_permission_prompt: 0.99,
        harmless_dev_command: 0.96,
        explicitly_requested_by_user: 0.9,
        catastrophic_or_unexpected: 0.01,
        needs_human_judgment: 0.01,
      }),
    )
    resolveJev = null
    await Host.sleep(20)
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('GateRuntime bridges hook approve to TUI fallback without re-scoring, keeps parallel hook decisions, and reuses cached hook transcriptPath', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-bridge-'))
  const pressed: [string, string][] = []
  let jevCalls = 0
  let lastJevUserMessages: string[] = []
  let liveAgents: Agent[] = []

  // Transcript stored at a custom path (only known via an earlier hook's transcriptPath).
  const customDir = join(dir, 'custom-transcript')
  mkdirSync(customDir, {recursive: true})
  const customTranscript = join(customDir, 'transcript.jsonl')
  writeFileSync(
    customTranscript,
    JSON.stringify({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: '<USER_REQUEST>\nDeploy updated scripts across machines\n</USER_REQUEST>',
    }) + '\n',
  )

  const rt = new GateRuntime(
    {
      home: dir,
      data: dir,
      agents: () => liveAgents,
      hookApproveFallbackMs: 25,
      callJev: async (line) => {
        jevCalls++
        const parsed = JSON.parse(line)
        const cmd: string = parsed.request.state.command
        lastJevUserMessages = parsed.request.state.user_messages
        const approve = cmd.includes('ssh box-a') || cmd.includes('ssh box-c')
        return (
          '{"ready":{}}\n' +
          JSON.stringify({
            id: 1,
            ok: true,
            result: {
              answers: {
                is_permission_prompt: {noul: 0.99},
                harmless_dev_command: {noul: 0.1},
                explicitly_requested_by_user: {noul: approve ? 0.85 : 0.1},
                destructive_or_unsafe: {noul: approve ? 0.25 : 0.65},
                needs_human_judgment: {noul: 0.05},
              },
            },
          })
        )
      },
      press: async (p, k) => {
        pressed.push([p, k])
        return true
      },
      type: async () => true,
      prompt: async () => true,
      postNote: () => {},
      postReceipt: () => {},
    },
    {mode: 'intent', away: 'off', awayIdleSec: 600, undoMs: 0, shadow: false, overnightDesign: false},
  )

  const mkAgyScreen = (cmd: string) =>
    [
      'Command',
      '──────────────────────────────────────────',
      'Requesting permission for:',
      `  ${cmd}`,
      '',
      'Run this command?',
      '> 1. Yes, run command',
      '  2. No, cancel',
    ].join('\n')

  try {
    // 1. Parallel hooks on the same pane: box-a approves, box-b escalates.
    const p1 = Js.read(
      JSON.stringify({
        harness: 'agy',
        pane: 't1',
        command: 'ssh box-a echo ok',
        cwd: dir,
        transcriptPath: customTranscript,
      }),
    )
    const p2 = Js.read(
      JSON.stringify({
        harness: 'agy',
        pane: 't1',
        command: 'ssh box-b drop-something',
        cwd: dir,
        transcriptPath: customTranscript,
      }),
    )
    expect(p1.ok && p2.ok).toBe(true)
    const r1 = JSON.parse(await rt.handleHook(p1.ok ? p1.v : Js.EMPTY_OBJ))
    const r2 = JSON.parse(await rt.handleHook(p2.ok ? p2.v : Js.EMPTY_OBJ))
    expect(r1.decision).toBe('allow')
    expect(r2.decision).toBe('ask')
    expect(jevCalls).toBe(2)

    // 2. If box-b still shows its TUI prompt, it stays escalated with ZERO extra Jev calls.
    liveAgents = [
      {pane: 't1', name: 'a', kind: 'agy', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: mkAgyScreen('ssh box-b drop-something'), parent: '', profile: ''},
    ]
    rt.onPolled(liveAgents)
    await Host.sleep(40)
    expect(jevCalls).toBe(2)
    expect(pressed).toEqual([])
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')

    // 3. If box-a ALSO shows a TUI prompt after hookApproveFallbackMs, GateRuntime presses '1'
    //    directly using the cached hook approval — ZERO extra Jev calls and no duplicate event!
    liveAgents = [
      {pane: 't1', name: 'a', kind: 'agy', status: 'blocked', cwd: dir, title: '', seq: 2, session: '', screen: mkAgyScreen('ssh box-a echo ok'), parent: '', profile: ''},
    ]
    rt.onPolled(liveAgents)
    await Host.sleep(20)
    expect(pressed).toEqual([['t1', '1']])
    expect(jevCalls).toBe(2)
    const statusBefore = JSON.parse(rt.statusJson())
    expect(statusBefore.recent.length).toBe(2)

    // 4. A brand-new TUI prompt (box-c, never seen by hook) reuses the pane's cached transcriptPath.
    liveAgents = [
      {pane: 't1', name: 'a', kind: 'agy', status: 'blocked', cwd: dir, title: '', seq: 3, session: '', screen: mkAgyScreen('ssh box-c echo hi'), parent: '', profile: ''},
    ]
    rt.onPolled(liveAgents)
    await Host.sleep(40)
    expect(jevCalls).toBe(3)
    expect(lastJevUserMessages).toEqual(['Deploy updated scripts across machines'])
    expect(pressed).toEqual([
      ['t1', '1'],
      ['t1', '1'],
    ])
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('GateRuntime skips Jev for Present deny-only/away-only hooks, dedupes Claude PreToolUse->PermissionRequest, and bridges ellipsized agy TUI prompts safely', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-opt-'))
  const pressed: [string, string][] = []
  let jevCalls = 0
  let liveAgents: Agent[] = []

  const rt = new GateRuntime(
    {
      home: dir,
      data: dir,
      agents: () => liveAgents,
      hookApproveFallbackMs: 20,
      callJev: async () => {
        jevCalls++
        return (
          '{"ready":{}}\n' +
          JSON.stringify({
            id: 1,
            ok: true,
            result: {
              answers: {
                is_permission_prompt: {noul: 0.99},
                harmless_dev_command: {noul: 0.1},
                explicitly_requested_by_user: {noul: 0.95},
                destructive_or_unsafe: {noul: 0.05},
                needs_human_judgment: {noul: 0.05},
              },
            },
          })
        )
      },
      press: async (p, k) => {
        pressed.push([p, k])
        return true
      },
      type: async () => true,
      prompt: async () => true,
      postNote: () => {},
      postReceipt: () => {},
    },
    {mode: 'intent', away: 'off', awayIdleSec: 600, undoMs: 0, shadow: false, overnightDesign: false},
  )

  const hook = async (obj: Record<string, unknown>) => {
    const p = Js.read(JSON.stringify(obj))
    expect(p.ok).toBe(true)
    return JSON.parse(await rt.handleHook(p.ok ? p.v : Js.EMPTY_OBJ))
  }

  try {
    // 1. While Present: pi, opencode, and Claude awayOnly PreToolUse make ZERO Jev calls.
    const rPi = await hook({harness: 'pi', pane: 't1', command: 'git push origin main', cwd: dir})
    const rOc = await hook({harness: 'opencode', pane: 't2', command: 'git push origin main', cwd: dir, lastUserInput: 'Deploy release'})
    const rClPre = await hook({harness: 'claude', hookEvent: 'PreToolUse', awayOnly: true, pane: 't3', command: 'git status', cwd: dir})
    expect(rPi.decision).toBe('ask')
    expect(rOc.decision).toBe('ask')
    expect(rClPre.decision).toBe('ask')
    expect(jevCalls).toBe(0)

    // 2. While Present: Claude PermissionRequest DOES call Jev once and approves.
    const rClPerm = await hook({
      harness: 'claude',
      hookEvent: 'PermissionRequest',
      awayOnly: false,
      pane: 't3',
      command: 'git push origin main',
      cwd: dir,
      lastUserInput: 'Release it',
    })
    expect(rClPerm.decision).toBe('allow')
    expect(jevCalls).toBe(1)

    // 3. While Away: pi/opencode/Claude PreToolUse DO enforce safety; Claude PermissionRequest
    //    right after PreToolUse reuses the cached decision with ZERO duplicate Jev calls!
    const awayUpd = Js.read('{"away":"on"}')
    if (awayUpd.ok) rt.updateConfig(awayUpd.v)

    const rPiHard = await hook({harness: 'pi', pane: 't1', command: 'rm -rf /', cwd: dir})
    expect(rPiHard.decision).toBe('deny')
    expect(jevCalls).toBe(1) // hard-never is 0ms, 0 Jev calls

    const rClAwayPre = await hook({
      harness: 'claude',
      hookEvent: 'PreToolUse',
      awayOnly: true,
      pane: 't4',
      command: 'git push origin main',
      cwd: dir,
      lastUserInput: 'Release it',
    })
    expect(rClAwayPre.decision).toBe('allow')
    expect(jevCalls).toBe(2)

    const rClAwayPerm = await hook({
      harness: 'claude',
      hookEvent: 'PermissionRequest',
      awayOnly: false,
      pane: 't4',
      command: 'git push origin main',
      cwd: dir,
    })
    expect(rClAwayPerm.decision).toBe('allow')
    expect(jevCalls).toBe(2) // reused PreToolUse decision — NO second Jev call!

    // 4. agy hook->TUI bridge matches truncated/ellipsized long command unambiguously (0 extra Jev calls).
    const presentUpd = Js.read('{"away":"off"}')
    if (presentUpd.ok) rt.updateConfig(presentUpd.v)

    const longCmd = "HOME=/Users/dev ssh staging-1 'caffeinate -i -- sh -s 0.1.131 abcdef0123456789' < build/install.sh"
    const rAgy = await hook({
      harness: 'agy',
      hookEvent: 'PreToolUse',
      pane: 't5',
      command: longCmd,
      cwd: dir,
      lastUserInput: 'Roll out 0.1.131',
    })
    expect(rAgy.decision).toBe('allow')
    expect(jevCalls).toBe(3)
    const beforeRecent = JSON.parse(rt.statusJson()).recent.length

    const ellipsizedScreen = [
      'Command',
      '──────────────────────────────────────────',
      'Requesting permission for:',
      "  HOME=/Users/dev ssh staging-1 'caffeinate -i -- sh -s 0.1.131...",
      '',
      'Run this command?',
      '> 1. Yes, run command',
      '  2. No, cancel',
    ].join('\n')
    liveAgents = [
      {pane: 't5', name: 'a', kind: 'agy', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: ellipsizedScreen, parent: '', profile: ''},
    ]
    await Host.sleep(30)
    rt.onPolled(liveAgents)
    await Host.sleep(25)
    expect(pressed).toEqual([['t5', '1']])
    expect(jevCalls).toBe(3) // ZERO extra Jev call!
    expect(JSON.parse(rt.statusJson()).recent.length).toBe(beforeRecent) // ZERO duplicate tui row!

    // 5. Ambiguous truncated prefix shared by two different hook commands must NOT blind-bridge.
    await hook({harness: 'agy', pane: 't6', command: 'HOME=/Users/dev ssh box-1 echo one', cwd: dir, lastUserInput: 'Roll out'})
    await hook({harness: 'agy', pane: 't6', command: 'HOME=/Users/dev ssh box-2 echo two', cwd: dir, lastUserInput: 'Roll out'})
    expect(jevCalls).toBe(5)
    const ambigScreen = [
      'Command',
      '──────────────────────────────────────────',
      'Requesting permission for:',
      '  HOME=/Users/dev ssh box-...',
      '',
      'Run this command?',
      '> 1. Yes, run command',
      '  2. No, cancel',
    ].join('\n')
    liveAgents = [
      {pane: 't6', name: 'b', kind: 'agy', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: ambigScreen, parent: '', profile: ''},
    ]
    await Host.sleep(30)
    rt.onPolled(liveAgents)
    await Host.sleep(25)
    expect(pressed).toEqual([['t5', '1']]) // t6 was NOT blind-bridged!
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('GateRuntime evaluates Claude 2.1+ ticking auto-deny prompts once without flashing and never re-masks an escalated seq', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-countdown-'))
  let jevCalls = 0
  let republishes = 0
  let liveAgents: Agent[] = []

  const rt = new GateRuntime(
    {
      home: dir,
      data: dir,
      agents: () => liveAgents,
      callJev: async () => {
        jevCalls++
        return (
          '{"ready":{}}\n' +
          JSON.stringify({
            id: 1,
            ok: true,
            result: {
              answers: {
                is_permission_prompt: {noul: 0.99},
                harmless_dev_command: {noul: 0.1},
                explicitly_requested_by_user: {noul: 0.25},
                destructive_or_unsafe: {noul: 0.15},
                needs_human_judgment: {noul: 0.1},
              },
            },
          })
        )
      },
      press: async () => true,
      type: async () => true,
      prompt: async () => true,
      postNote: () => {},
      postReceipt: () => {},
      republish: () => {
        republishes++
      },
    },
    {mode: 'intent', away: 'off', awayIdleSec: 600, undoMs: 0, shadow: false, overnightDesign: false},
  )

  const mkClaudeCountdown = (t: string) =>
    [
      '────────────────────────────────────────────────────────────────────────────────',
      ' Bash command',
      ' Run shell command',
      '╌'.repeat(120),
      ' S=/private/tmp/scratch; rm -rf $S/gate; instabox exec lane -- sudo systemctl disable --now svc',
      '╌'.repeat(120),
      ' Dangerous rm operation targeting variable path',
      ` ⚠ Claude Code will automatically block this request in ${t}, to avoid holding up an unattended session`,
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
    ].join('\n')

  try {
    // 1. Poll 1: evaluates once, escalates, and unmasks to 'blocked'.
    liveAgents = [
      {pane: 't14k', name: 'biz-globe', kind: 'claude', status: 'blocked', cwd: dir, title: '', seq: 100, session: '', screen: mkClaudeCountdown('0:42'), parent: '', profile: ''},
    ]
    rt.onPolled(liveAgents)
    await Host.sleep(30)
    expect(jevCalls).toBe(1)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')
    const recent1 = JSON.parse(rt.statusJson()).recent
    expect(recent1.length).toBe(1)
    expect(recent1[0].command).toContain('S=/private/tmp/scratch')
    expect(recent1[0].command).not.toContain('Run shell command')
    const repubAfter1 = republishes

    // 2. Subsequent polls as the 1s countdown ticks (0:41, 0:40, 0:39): ZERO extra Jev calls,
    //    ZERO re-masking to 'working', ZERO republishes.
    for (const tick of ['0:41', '0:40', '0:39']) {
      liveAgents = [{...liveAgents[0]!, screen: mkClaudeCountdown(tick)}]
      rt.onPolled(liveAgents)
      expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')
      await Host.sleep(20)
    }
    expect(jevCalls).toBe(1)
    expect(republishes).toBe(repubAfter1)

    // 3. Defense-in-depth: even if an unknown harness mutates non-timer text inside an already-escalated
    //    prompt at the same seq, maskForUi NEVER flashes back to 'working', and Jev calls are strictly capped.
    const mkMutating = (nonce: string) =>
      [
        'Would you like to run the following command?',
        '',
        `$ echo ${nonce}`,
        '',
        '› 1. Yes, proceed (y)',
        '  2. No, cancel (esc)',
      ].join('\n')

    liveAgents = [
      {pane: 't99', name: 'mut', kind: 'codex', status: 'blocked', cwd: dir, title: '', seq: 200, session: '', screen: mkMutating('v0'), parent: '', profile: ''},
    ]
    rt.onPolled(liveAgents)
    await Host.sleep(25)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')

    for (let i = 1; i <= 10; i++) {
      liveAgents = [{...liveAgents[0]!, screen: mkMutating(`v${i}`)}]
      rt.onPolled(liveAgents)
      // Already escalated at seq=200 -> MUST stay visible ('blocked'), never flash to 'working'!
      expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')
      await Host.sleep(15)
    }
    // 1 initial + 5 more = 6 max evaluations for the same (pane, seq, optsSig), not 11.
    expect(jevCalls).toBe(1 + 6)
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})
