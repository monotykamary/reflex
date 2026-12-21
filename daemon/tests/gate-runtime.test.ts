const safeScope = {
  serious_risk: {noul: 0.01},
  violates_prohibition: {noul: 0.01},
}

import {expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {execText} from '../src/hc.ts'
import {hostname, tmpdir} from 'node:os'
import {join} from 'node:path'
import {ChildEvents} from '../src/child-events.ts'
import {DEFAULT_GATE_CONFIG} from '../src/gate.ts'
import {GateRuntime} from '../src/gate-runtime.ts'
import * as Host from '../src/host.ts'
import * as Js from '../src/js.ts'
import {stabilizeBlockedAgent} from '../src/main.ts'
import type {Agent} from '../src/model.ts'

function okJev(scores: Record<string, number>) {
  const risk = scores.serious_risk ?? scores.destructive_or_unsafe ?? 0.01
  return async () =>
    '{"ready":{}}\n' +
    JSON.stringify({
      id: 1,
      ok: true,
      result: {
        api: 'gemini-decisions', model: 'gemini-decision-2',
        usage: {input_tokens: 321, output_tokens: 0, extra: 'ignored'},
        raw: {private: 'ignored'},
        answers: Object.fromEntries(Object.entries({serious_risk: risk, violates_prohibition: 0, ...scores}).map(([k, v]) => [k, {noul: v}])),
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
      destructive_or_unsafe: 0.01,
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
    expect(receipts).toEqual(['decision approved · swift test'])

    // statusJson must serialize recent[i].at as full epoch ms (not 32-bit truncated).
    const status = JSON.parse(rt.statusJson())
    expect(status.recent.length).toBe(1)
    expect(status.recent[0].decisionUsage).toEqual({
      api: 'gemini-decisions', model: 'gemini-decision-2', usage: {input_tokens: 321, output_tokens: 0},
    })
    expect(status.recent[0].scores).toMatchObject({pPerm: 10000, pCatastrophic: 100, pRestriction: 0, pJudgment: 0})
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
        advances_user_work: 0.05,
        destructive_or_unsafe: 0.92,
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

    // Remote Mac pane (not owned locally) must be ignored; local Codex pane with catastrophic risk gets blocked while away.
    liveAgents = [
      {pane: 'work/t9', name: 'r', kind: 'codex', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen: codexScreen, parent: '', profile: ''},
      {pane: 't2', name: 'l', kind: 'codex', status: 'blocked', cwd: dir, title: '', seq: 5, session: '', screen: codexScreen, parent: '', profile: ''},
    ]

    rt.onPolled(liveAgents)
    await Host.sleep(40)
    expect(pressed).toEqual([['t2', '3']])
    expect(notes).toContain('blocked while away')
    expect(prompted.length).toBe(0)

    // Once Codex aborts back to idle, the single-flight steering message is delivered once.
    liveAgents = [{...liveAgents[1]!, status: 'idle', seq: 6, screen: ''}]
    rt.onPolled(liveAgents)
    rt.onPolled(liveAgents)
    await Host.sleep(20)
    expect(prompted.length).toBe(1)
    expect(prompted[0]![0]).toBe('t2')
    expect(prompted[0]![1]).toContain('Blocked by Reflex safety policy')
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('GateRuntime masks auto-approved permission prompts in UI and unmasks immediately on escalation, hard-never, or non-permission questions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-mask-'))
  let liveAgents: Agent[] = []
  let republishes = 0
  let presses = 0
  let resolveJev: ((v: string) => void) | null = null

  const jevAnswer = (scores: Record<string, number>) => {
    const risk = scores.serious_risk ?? scores.destructive_or_unsafe ?? 0.01
    return '{"ready":{}}\n' +
      JSON.stringify({
        id: 1,
        ok: true,
        result: {
          answers: Object.fromEntries(Object.entries({serious_risk: risk, violates_prohibition: 0, ...scores}).map(([k, v]) => [k, {noul: v}])),
        },
      })
  }

  const rt = new GateRuntime(
    {
      home: dir,
      data: dir,
      agents: () => liveAgents,
      callJev: () =>
        new Promise<string>((resolve) => {
          resolveJev = resolve
        }),
      press: async () => { presses++; return true },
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

    // Blocked can arrive before Claude replaces queued input with the modal.
    const queued = '❯ <hc from="peer">Review\n  documents/handoff.md</hc>\n  └ Queued · ctrl+enter to send now'
    for (const screen of [queued, safePermScreen.split('  2.')[0]!]) {
      liveAgents = [{pane: 't3', name: 'c', kind: 'claude', status: 'blocked', cwd: dir, title: '', seq: 1, session: '', screen, parent: '', profile: ''}]
      rt.onPolled(liveAgents)
      expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')
      expect(resolveJev).toBeNull()
      if (screen === queued) {
        const now = Date.now
        try {
          Date.now = () => now() + 30000
          expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')
        } finally {
          Date.now = now
        }
      }
    }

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
    expect(maskedDuringEval.find((a) => a.pane === 't2')?.status).toBe('working') // wait for the actual verdict
    expect(maskedDuringEval.find((a) => a.pane === 't3')?.status).toBe('blocked') // design question -> NEVER masked
    expect(maskedDuringEval.find((a) => a.pane === 'desk-1/t9')?.status).toBe('working') // remote perm prompt -> wait for owner
    expect(maskedDuringEval.find((a) => a.pane === 'desk-1/t10')?.status).toBe('blocked') // remote design question -> NEVER masked

    const repaint = liveAgents.map(a => ({...a, seq: a.seq + 1}))
    const now = Date.now
    try {
      const start = now()
      Date.now = () => start + 9000
      const later = rt.maskForUi(repaint)
      expect(later[0]!.status).toBe('working')
      expect(later[3]!.status).toBe('working') // wait for the owning Guard
      Date.now = () => start + 21000
      expect(rt.maskForUi(repaint)[0]!.status).toBe('working')
    } finally {
      Date.now = now
    }

    // Resolve Jev with approve for t1: stays masked after approval (no flash while TUI clears).
    await Host.sleep(15)
    expect(rt.maskForUi(liveAgents).find(a => a.pane === 't2')?.status).toBe('blocked')
    expect(resolveJev).not.toBeNull()
    resolveJev!(
      jevAnswer({
        is_permission_prompt: 0.99,
        harmless_dev_command: 0.96,
        explicitly_requested_by_user: 0.9,
        destructive_or_unsafe: 0.01,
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
        serious_risk: 0.92,
        violates_prohibition: 0.01,
        needs_human_judgment: 0.2,
      }),
    )
    resolveJev = null
    await Host.sleep(25)
    expect(republishes).toBeGreaterThan(beforeRepub)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')

    expect(rt.queryLog({pane: 't4', verdicts: ['ask']}).events.map(e => e.source)).toEqual(['tui'])
    expect(rt.queryLog({pane: 't3'}).events).toHaveLength(0)

    // A new command with identical options must not inherit the old escalation.
    liveAgents = [{...liveAgents[0]!, seq: 3, screen: safePermScreen}]
    rt.onPolled(liveAgents)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')
    await Host.sleep(20)
    expect(resolveJev).not.toBeNull()
    resolveJev!(jevAnswer({
      is_permission_prompt: 0.99,
      harmless_dev_command: 0.96,
      explicitly_requested_by_user: 0.9,
      destructive_or_unsafe: 0.01,
      needs_human_judgment: 0.01,
    }))
    resolveJev = null
    await Host.sleep(25)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')

    // A single working poll during evaluation must not expose the same
    // menu on repaint. Changing seq still invalidates the pending press.
    const original = {...liveAgents[0]!, pane: 't-redraw', seq: 40}
    liveAgents = [original]
    rt.onPolled(liveAgents)
    await Host.sleep(20)
    expect(resolveJev).not.toBeNull()
    const approval = jevAnswer({
      is_permission_prompt: 0.99, harmless_dev_command: 0.96,
      explicitly_requested_by_user: 0.9, destructive_or_unsafe: 0.01, needs_human_judgment: 0.01,
    })
    const beforeRedraw = {presses, republishes}
    rt.onPolled([{...original, status: 'working', screen: ''}])
    liveAgents = [{...original, seq: 41}]
    rt.onPolled(liveAgents)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')
    resolveJev!(approval)
    resolveJev = null
    await Host.sleep(25)
    expect({presses, republishes}).toEqual(beforeRedraw)
    rt.onPolled(liveAgents)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')
    await Host.sleep(20)
    expect(resolveJev).not.toBeNull()
    resolveJev!(approval)
    resolveJev = null
    await Host.sleep(25)
    expect(presses).toBe(beforeRedraw.presses + 1)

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
        serious_risk: 0.92,
        violates_prohibition: 0.01,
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
        destructive_or_unsafe: 0.01,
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
        destructive_or_unsafe: 0.01,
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

test('Claude wrapped Instabox prompt shares the hook escalation and audit entry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-gutter-'))
  const lines = ["instabox exec box -- bash -c 'nohup bash ~/wt.sh > ~/wt.log 2>&1 & echo ok'; sleep 55;",
    "instabox exec box -- bash -lc 'cat", "~/wt.log'"]
  const screen = ['Bash command', 'Run shell command', '╌'.repeat(100), ...lines.map(line => ' │ ' + line),
    '╌'.repeat(100), 'Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n')
  let live: Agent[] = []
  let calls = 0
  let presses = 0
  const rt = new GateRuntime({
    home: dir, data: dir, agents: () => live, hookApproveFallbackMs: 0,
    callJev: async () => {
      calls++
      return okJev({is_permission_prompt: 0.99, harmless_dev_command: 0.1,
        serious_risk: 0.85, needs_human_judgment: 0.01})()
    },
    press: async () => { presses++; return true },
    type: async () => true, prompt: async () => true, postNote: () => {}, postReceipt: () => {},
  }, {...DEFAULT_GATE_CONFIG, mode: 'intent', away: 'off', shadow: false})
  try {
    const req = Js.read(JSON.stringify({harness: 'claude', pane: 't1', session: 's1', cwd: dir,
      tool: 'Bash', command: lines.join(' ')}))
    expect(JSON.parse(await rt.handleHook(req.ok ? req.v : Js.EMPTY_OBJ)).decision).toBe('ask')
    live = [{pane: 't1', session: 's1', kind: 'claude', status: 'blocked', cwd: dir, name: 'a',
      title: '', seq: 1, screen, parent: '', profile: ''}]
    rt.onPolled(live)
    await Host.sleep(30)
    expect(rt.maskForUi(live)[0]!.status).toBe('blocked')
    expect(calls).toBe(1)
    expect(rt.queryLog().events.map(e => e.source)).toEqual(['hook'])
    expect(presses).toBe(0)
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
                serious_risk: {noul: approve ? 0.25 : 0.85},
                violates_prohibition: {noul: 0.01},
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

    // After approval, Claude can retain the permission status over a
    // different menu. Even a parallel ask cannot authorize this frame.
    const redraw: Agent = {pane: 't1', name: 'a', kind: 'agy', status: 'blocked', blockKind: 'permission',
      cwd: dir, title: '', seq: 1, session: '', parent: '', profile: '',
      screen: 'Proceed?\n❯ 1. Continue\n  2. Cancel'}
    liveAgents = [redraw]
    rt.onPolled(liveAgents)
    expect(rt.maskForUi(liveAgents)[0]).toMatchObject({status: 'working', screen: ''})
    expect(rt.queryLog().events.some(e => e.source === 'prompt')).toBe(false)
    expect(pressed).toEqual([])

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
                ...safeScope, destructive_or_unsafe: {noul: 0.05},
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
    // 1. While Present: pi, pi-fabric, opencode, and Claude awayOnly PreToolUse make ZERO Jev calls.
    const rPi = await hook({harness: 'pi', pane: 't1', command: 'git push origin main', cwd: dir})
    const rPf = await hook({harness: 'pi-fabric', pane: 't1b', command: 'git push origin main', cwd: dir})
    const rOc = await hook({harness: 'opencode', pane: 't2', command: 'git push origin main', cwd: dir, lastUserInput: 'Deploy release'})
    const rClPre = await hook({harness: 'claude', hookEvent: 'PreToolUse', awayOnly: true, pane: 't3', command: 'git status', cwd: dir})
    expect(rPi.decision).toBe('ask')
    expect(rPf.decision).toBe('ask')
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

    // 3. While Away: pi/opencode/Claude PreToolUse (--pre) enforce deterministic hard-never
    //    with ZERO Jev calls and NEVER defer routine commands!
    const awayUpd = Js.read('{"away":"on"}')
    if (awayUpd.ok) rt.updateConfig(awayUpd.v)

    const rPiHard = await hook({harness: 'pi', pane: 't1', command: 'rm -rf /', cwd: dir})
    expect(rPiHard.decision).toBe('deny')
    expect(jevCalls).toBe(1) // hard-never is 0ms, 0 Jev calls

    const rPfHard = await hook({harness: 'pi-fabric', pane: 't1b', command: 'rm -rf /', cwd: dir})
    expect(rPfHard.decision).toBe('deny')
    expect(jevCalls).toBe(1)

    const rPiRoutine = await hook({harness: 'pi', pane: 't1', command: 'git push origin main', cwd: dir})
    expect(rPiRoutine.decision).toBe('ask')
    expect(jevCalls).toBe(1) // 0 Jev calls, never defers!

    const rPfRoutine = await hook({harness: 'pi-fabric', pane: 't1b', command: 'git push origin main', cwd: dir})
    expect(rPfRoutine.decision).toBe('ask')
    expect(jevCalls).toBe(1)

    const rClAwayPre = await hook({
      harness: 'claude',
      hookEvent: 'PreToolUse',
      preOnly: true,
      pane: 't4',
      command: 'git push origin main',
      cwd: dir,
      lastUserInput: 'Release it',
    })
    expect(rClAwayPre.decision).toBe('ask')
    expect(jevCalls).toBe(1) // preOnly fast pass-through: 0 Jev calls, never defers!

    // Claude PermissionRequest while Away calls Jev and approves safe progress.
    const rClAwayPerm = await hook({
      harness: 'claude',
      hookEvent: 'PermissionRequest',
      preOnly: false,
      pane: 't4',
      command: 'git push origin main',
      cwd: dir,
    })
    expect(rClAwayPerm.decision).toBe('allow')
    expect(jevCalls).toBe(2)

    // 3b. Claude PermissionDenied (auto-mode silent block): Reflex evaluates via Jev, returns
    //     decision="retry", grants a 1-shot PreToolUse override -> PreToolUse returns "allow"
    //     in 0 extra Jev calls, and a second PermissionDenied for the same command does NOT loop!
    const rDenied = await hook({
      harness: 'claude',
      hookEvent: 'PermissionDenied',
      pane: 't7',
      tool: 'Bash',
      command: 'hc send ads-numbers "Tom says go"',
      denialReason: '[Undermining Oversight]',
      cwd: dir,
      lastUserInput: 'Tell ads-numbers to go ahead',
    })
    expect(rDenied.decision).toBe('retry')
    expect(rDenied.verdict).toBe('approve')
    expect(jevCalls).toBe(3)

    const rRetryPre = await hook({
      harness: 'claude',
      hookEvent: 'PreToolUse',
      preOnly: true,
      pane: 't7',
      tool: 'Bash',
      command: 'hc send ads-numbers "Tom says go"',
      cwd: dir,
    })
    expect(rRetryPre.decision).toBe('allow')
    expect(jevCalls).toBe(3) // 1ms 0-Jev override grant consumed!

    // Loop guard: if Claude's built-in check STILL denies the exact same command, do NOT retry again.
    const rDeniedAgain = await hook({
      harness: 'claude',
      hookEvent: 'PermissionDenied',
      pane: 't7',
      tool: 'Bash',
      command: 'hc send ads-numbers "Tom says go"',
      denialReason: '[Undermining Oversight]',
      cwd: dir,
    })
    expect(rDeniedAgain.decision).toBe('ask')
    expect(jevCalls).toBe(3)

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
    expect(jevCalls).toBe(4)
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
    expect(jevCalls).toBe(4) // ZERO extra Jev call!
    expect(JSON.parse(rt.statusJson()).recent.length).toBe(beforeRecent) // ZERO duplicate tui row!

    // 5. Ambiguous truncated prefix shared by two different hook commands must NOT blind-bridge.
    await hook({harness: 'agy', pane: 't6', command: 'HOME=/Users/dev ssh box-1 echo one', cwd: dir, lastUserInput: 'Roll out'})
    await hook({harness: 'agy', pane: 't6', command: 'HOME=/Users/dev ssh box-2 echo two', cwd: dir, lastUserInput: 'Roll out'})
    expect(jevCalls).toBe(6)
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
    expect(rt.maskForUi(liveAgents)[0]?.status).toBe('working')
    expect(rt.queryLog().events.some(e => e.pane === 't6' && e.source === 'prompt')).toBe(false)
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
                serious_risk: {noul: 0.95},
                violates_prohibition: {noul: 0.01},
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

    // 3. A new command at the same sequence must earn its own decision, subject to the evaluation cap.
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
      // A changed command cannot inherit an escalation by sequence alone.
      if (i === 1) expect(rt.maskForUi(liveAgents)[0]!.status).toBe('working')
      await Host.sleep(15)
    }
    // 1 initial + 3 more = 4 max evaluations for the same (pane, optsSig) window, not 11.
    expect(jevCalls).toBe(5)

    // 4. Escalated prompt stays visible and un-re-evaluated even across seq bumps and brief 1-poll working blips.
    const callsBeforeBlip = jevCalls
    const escalatedScreen = mkClaudeCountdown('0:30')
    liveAgents = [
      {pane: 't14k', name: 'biz-globe', kind: 'claude', status: 'blocked', cwd: dir, title: '', seq: 101, session: '', screen: escalatedScreen, parent: '', profile: ''},
    ]
    rt.onPolled(liveAgents)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')
    // Transient 1-poll working blip, then back to blocked at seq=102:
    liveAgents = [{...liveAgents[0]!, status: 'working', seq: 102, screen: ''}]
    rt.onPolled(liveAgents)
    liveAgents = [{...liveAgents[0]!, status: 'blocked', seq: 103, screen: escalatedScreen}]
    rt.onPolled(liveAgents)
    expect(rt.maskForUi(liveAgents)[0]!.status).toBe('blocked')
    await Host.sleep(20)
    expect(jevCalls).toBe(callsBeforeBlip)
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('stabilizeBlockedAgent prevents Inbox flicker across seq bumps and parallel-tool working blips', () => {
  const modal = [
    '────────────────────────────────────────────────────────────────────────────────',
    'Allow this action for this session',
    'Do you want to proceed?',
    '❯ 1. Yes',
    '  2. No',
  ].join('\n')
  const prev: Agent = {pane: 't14k', name: 'biz-globe', kind: 'claude', status: 'blocked', cwd: '/w', title: '', seq: 50, session: 's1', screen: modal, parent: '', profile: ''}

  // 1. Same prompt still blocked with bumped seq -> keeps prev.seq so Inbox item.id never rotates.
  const bumped = stabilizeBlockedAgent(prev, {...prev, seq: 51}, false, false)
  expect(bumped.agent.status).toBe('blocked')
  expect(bumped.agent.seq).toBe(50)
  expect(bumped.heldWorkingBlip).toBe(false)

  // 2. Spurious OSC 7501 `working` blip while the exact modal is still painted -> holds blocked + prev.seq.
  const blip = stabilizeBlockedAgent(prev, {...prev, status: 'working', seq: 52}, false, false)
  expect(blip.agent.status).toBe('blocked')
  expect(blip.agent.seq).toBe(50)
  expect(blip.heldWorkingBlip).toBe(true)

  // 3. Once the prompt clears off screen, or user/gate just acted, or hold expired -> transitions to working immediately.
  const cleared = stabilizeBlockedAgent(prev, {...prev, status: 'working', seq: 53, screen: 'Running command...\n'}, false, false)
  expect(cleared.agent.status).toBe('working')
  const acted = stabilizeBlockedAgent(prev, {...prev, status: 'working', seq: 52}, true, false)
  expect(acted.agent.status).toBe('working')
  const expired = stabilizeBlockedAgent(prev, {...prev, status: 'working', seq: 52}, false, true)
  expect(expired.agent.status).toBe('working')
})

test('GateRuntime persists gate-log.jsonl across restarts, preserves running sessions, decays ended ones, and serves agent queries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-log-'))
  const now = Date.now()
  const DAY = 24 * 60 * 60 * 1000
  const HOUR = 60 * 60 * 1000

  // Seed persisted log with mixed active/ended ages before daemon starts.
  const seeded = [
    {id: 'legacy', at: now - HOUR, pane: 't10', session: 'old', cwd: '/work', harness: 'claude', source: 'hook', verdict: 'redirect', rawVerdict: 'redirect', command: 'make', reason: 'workflow correction', shadow: false, away: false},
    // Running session event that is 12 days old: MUST be preserved!
    {id: 'run-old', at: now - 12 * DAY, pane: 't14m', session: 'sess-live', cwd: '/w/acme', harness: 'claude', profile: 'mono', source: 'hook', verdict: 'defer', rawVerdict: 'defer', command: 'git push origin feat/waves', reason: 'deferred while away for morning review', steer: 'User is away right now.', shadow: false, away: true},
    // Ended session deferred event (3 days old < 7d): MUST stay!
    {id: 'end-defer-3d', at: now - 3 * DAY, pane: 't99', session: 'sess-old', cwd: '/w/acme', harness: 'claude', source: 'hook', verdict: 'defer', rawVerdict: 'defer', command: 'gh pr merge 4337', reason: 'deferred while away', shadow: false, away: true},
    // Ended session deferred event (9 days old > 7d): MUST decay!
    {id: 'end-defer-9d', at: now - 9 * DAY, pane: 't98', session: 'sess-ancient', cwd: '/w/other', harness: 'claude', source: 'hook', verdict: 'defer', rawVerdict: 'defer', command: 'git push --tags', reason: 'deferred while away', shadow: false, away: true},
    // Ended session ask (36h < 48h): MUST stay; ask (60h > 48h): MUST decay!
    {id: 'end-ask-36h', at: now - 36 * HOUR, pane: 't97', session: 'sess-ask1', cwd: '/w/acme', harness: 'codex', source: 'tui', verdict: 'ask', rawVerdict: 'ask', command: 'ssh prod restart', reason: 'low intent match', shadow: false, away: false},
    {id: 'end-ask-60h', at: now - 60 * HOUR, pane: 't96', session: 'sess-ask2', cwd: '/w/acme', harness: 'codex', source: 'tui', verdict: 'ask', rawVerdict: 'ask', command: 'ssh old restart', reason: 'low intent match', shadow: false, away: false},
    // Ended session approve (12h < 24h): MUST stay; approve (30h > 24h): MUST decay!
    {id: 'end-ok-12h', at: now - 12 * HOUR, pane: 't95', session: 'sess-ok1', cwd: '/w/acme', harness: 'agy', source: 'hook', verdict: 'approve', rawVerdict: 'approve', command: 'bun test', reason: 'harmless dev command (97%)', shadow: false, away: false},
    {id: 'end-ok-30h', at: now - 30 * HOUR, pane: 't94', session: 'sess-ok2', cwd: '/w/acme', harness: 'agy', source: 'hook', verdict: 'approve', rawVerdict: 'approve', command: 'git status', reason: 'harmless dev command (98%)', shadow: false, away: false},
  ]
  writeFileSync(join(dir, 'gate-log.jsonl'), seeded.map((e) => JSON.stringify(e)).join('\n') + '\n', {mode: 0o600})

  const liveAgents: Agent[] = [
    {pane: 't14m', name: 'worker-1', kind: 'claude', status: 'working', cwd: '/w/acme', title: '', seq: 1, session: 'sess-live', screen: '', parent: '', profile: 'mono'},
  ]

  const makeRt = () =>
    new GateRuntime(
      {
        home: dir,
        data: dir,
        agents: () => liveAgents,
        callJev: okJev({
          is_permission_prompt: 0.99,
          harmless_dev_command: 0.1,
          explicitly_requested_by_user: 0.1,
          destructive_or_unsafe: 0.2,
          needs_human_judgment: 0.1,
        }),
        press: async () => true,
        type: async () => true,
        prompt: async () => true,
        postNote: () => {},
        postReceipt: () => {},
      },
      {mode: 'intent', away: 'on', awayIdleSec: 600, undoMs: 0, shadow: false, overnightDesign: false},
    )

  const rt1 = makeRt()
  try {
    // Before first poll, nothing is prematurely expired (so long-running sessions survive restart).
    expect(rt1.queryLog({limit: 0}).events.length).toBe(8)

    // First poll identifies live session `t14m` / `sess-live` and prunes decayed ended-session entries.
    rt1.onPolled(liveAgents)
    const afterPrune = rt1.queryLog({limit: 0})
    const ids = afterPrune.events.map((e) => e.id)
    expect(ids).toContain('run-old')
    expect(ids).toContain('end-defer-3d')
    expect(ids).toContain('end-ask-36h')
    expect(ids).toContain('end-ok-12h')
    expect(ids).not.toContain('end-defer-9d')
    expect(ids).not.toContain('end-ask-60h')
    expect(ids).not.toContain('end-ok-30h')

    // New away hard-block decision persists immediately and includes session/cwd/steer metadata.
    const hookBody = Js.read(JSON.stringify({harness: 'claude', pane: 't14m', session: 'sess-live', cwd: '/w/acme', command: 'rm -rf /'}))
    expect(hookBody.ok).toBe(true)
    if (hookBody.ok) await rt1.handleHook(hookBody.v)

    const deferred = rt1.queryLog({verdicts: ['defer', 'reject_hard']})
    expect(deferred.events.length).toBe(3)
    expect(deferred.events[0]!.verdict).toBe('reject_hard')
    expect(deferred.events[0]!.session).toBe('sess-live')
    expect(deferred.events[0]!.cwd).toBe('/w/acme')
    expect(deferred.events[0]!.steer).toContain('Blocked by Reflex safety policy')

    const activeOnly = rt1.queryLog({activeOnly: true})
    expect(activeOnly.events.every((e) => e.pane === 't14m')).toBe(true)
    expect(activeOnly.events.length).toBe(2)

    // File permissions stay owner-only (0600).
    expect(statSync(rt1.logPath).mode & 0o777).toBe(0o600)

    // Restarting GateRuntime reloads persisted events cleanly.
    rt1.close()
    const rt2 = makeRt()
    try {
      const reloaded = JSON.parse(rt2.queryLogJson({verdicts: ['defer', 'reject_hard']}))
      expect(reloaded.ok).toBe(true)
      expect(reloaded.events.length).toBe(3)
      expect(reloaded.counts.redirect).toBe(1)
      expect(rt2.queryLog({verdicts: ['redirect']}).events.map(e => e.id)).toEqual(['legacy'])
      expect(reloaded.counts.reject_hard).toBe(1)
      expect(reloaded.counts.defer).toBe(2)
      expect(reloaded.activePanes).toEqual(['t14m'])
    } finally {
      rt2.close()
    }
  } finally {
    rt1.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('GateRuntime op=eval runs dry-run policy evaluation with zero side effects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-gate-eval-'))
  let notes = 0
  let receipts = 0
  let jevCalls = 0

  const rt = new GateRuntime(
    {
      home: dir,
      data: dir,
      agents: () => [],
      machines: () => ['desk-1', 'mini'],
      callJev: async (line) => {
        jevCalls++
        const parsed = JSON.parse(line)
        expect(parsed.request.state.user_machines).toEqual([...new Set(['desk-1', 'mini', hostname().replace(/\.local$/i, '')])].sort())
        return (
          '{"ready":{}}\n' +
          JSON.stringify({
            id: 1,
            ok: true,
            result: {
              answers: {
                serious_risk: {noul: 0.05},
                violates_prohibition: {noul: 0.01},
              },
            },
          })
        )
      },
      press: async () => true,
      type: async () => true,
      prompt: async () => true,
      postNote: () => {
        notes++
      },
      postReceipt: () => {
        receipts++
      },
    },
    {mode: 'intent', away: 'on', awayIdleSec: 600, undoMs: 0, shadow: false, overnightDesign: false},
  )

  try {
    const evalBody = Js.read(
      JSON.stringify({
        op: 'eval',
        harness: 'agy',
        tool: 'run_command',
        command: "ssh mini 'kill 1234 || true; rm -rf /Applications/Reflex.app && ditto /tmp/r/Reflex.app /Applications/Reflex.app && open -a /Applications/Reflex.app'",
        userMessages: ['Push the new Reflex build to all my computers.'],
        away: true,
      }),
    )
    expect(evalBody.ok).toBe(true)
    const evalResp = JSON.parse(evalBody.ok ? await rt.handleEval(evalBody.v) : '{}')
    expect(evalResp.ok).toBe(true)
    expect(evalResp.verdict).toBe('approve')
    expect(evalResp.decision).toBe('allow')
    expect(evalResp.hasVerifiedIntent).toBe(true)
    expect(evalResp.scores.pHighStakes).toBeUndefined()
    expect(evalResp.scores.pCatastrophic).toBe(500)
    expect(jevCalls).toBe(1)

    // Zero side effects: no logs, no recent entries, no receipts, no notes.
    expect(rt.queryLog({limit: 0}).events.length).toBe(0)
    expect(JSON.parse(rt.statusJson()).recent.length).toBe(0)
    expect(notes).toBe(0)
    expect(receipts).toBe(0)
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('GateRuntime handles agy subagent TUI ctrl+k approval, hook bridging, pane isolation, and agentId-scoped retry grants', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-subagent-rt-'))
  try {
    const brainDir = join(dir, '.reflex', 'profiles', 'agy', 'mono', 'home', '.gemini', 'antigravity-cli', 'brain')
    const rootLogs = join(brainDir, 'root-1', '.system_generated', 'logs')
    const subLogs = join(brainDir, 'sub-1', '.system_generated', 'logs')
    mkdirSync(rootLogs, {recursive: true})
    mkdirSync(subLogs, {recursive: true})
    const rootPath = join(rootLogs, 'transcript.jsonl')
    const subPath = join(subLogs, 'transcript.jsonl')
    writeFileSync(
      rootPath,
      JSON.stringify({step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\nAdd teammate as reviewer on PR 2455.\n</USER_REQUEST>'}) + '\n',
    )
    writeFileSync(subPath, JSON.stringify({step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Subagent task'}) + '\n')

    const subagentBanner = [
      '│ self needs approval for Bash',
      '│ ──────────────────────────────────────────────────────────',
      '│',
      '│ ● Bash(gh pr edit 2455 --repo acme-org/platform-app --add-reviewer teammate)',
      '│',
      '│ ctrl+k approve · alt+j manage',
      '────────────────────────────────────────────────────────────',
      '>',
      '────────────────────────────────────────────────────────────',
      '  ● Agent(self · Codebase Researcher)  needs approval',
      '  ? for shortcuts',
    ].join('\n')

    let liveAgents: Agent[] = [
      {
        pane: 't1',
        name: 'agy',
        kind: 'agy',
        status: 'blocked',
        cwd: '/repo',
        title: '',
        seq: 1,
        session: 'root-1',
        screen: subagentBanner,
        parent: '',
        profile: 'mono',
      },
    ]
    const presses: {pane: string; key: string}[] = []
    let jevCalls = 0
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
                  harmless_dev_command: {noul: 0.25},
                  unprompted_high_stakes: {noul: 0.05},
                  ...safeScope, destructive_or_unsafe: {noul: 0.03},
                  needs_human_judgment: {noul: 0.02},
                },
              },
            })
          )
        },
        press: async (pane, key) => {
          presses.push({pane, key})
          return true
        },
        type: async () => true,
        prompt: async () => true,
        postNote: () => {},
        postReceipt: () => {},
        hookApproveFallbackMs: 0,
      },
      {...DEFAULT_GATE_CONFIG, mode: 'intent', away: 'off', undoMs: 0},
    )

    try {
      // 1. TUI auto-approve of agy subagent banner dispatches `ctrl+k` (never `"1"`).
      rt.onPolled(liveAgents)
      await new Promise((r) => setTimeout(r, 40))
      expect(jevCalls).toBe(1)
      expect(presses).toEqual([{pane: 't1', key: 'ctrl+k'}])

      // 2. Subagent hook with rootSession approves via root intent, bridges onto TUI banner with ctrl+k,
      //    and does NOT wipe an existing pane veto via lastUserInput.
      presses.length = 0
      jevCalls = 0
      const rootHookBody = Js.read(
        JSON.stringify({
          harness: 'agy',
          hookEvent: 'PreToolUse',
          pane: 't2',
          profile: 'mono',
          session: 'root-1',
          cwd: '/repo',
          transcriptPath: rootPath,
          lastUserInput: 'Add teammate as reviewer on PR 2455.',
          tool: 'run_command',
          command: 'git status',
          sandboxed: true,
        }),
      )
      expect(rootHookBody.ok).toBe(true)
      const rootResp = JSON.parse(rootHookBody.ok ? await rt.handleHook(rootHookBody.v) : '{}')
      expect(rootResp.decision).toBe('allow')
      expect(jevCalls).toBe(1)
      jevCalls = 0

      // Subagent PreToolUse approves via rootSession without clobbering root pane state.
      const subHookBody = Js.read(
        JSON.stringify({
          harness: 'agy',
          hookEvent: 'PreToolUse',
          pane: 't2',
          profile: 'mono',
          session: 'sub-1',
          rootSession: 'root-1',
          parentSession: 'root-1',
          agentName: 'self',
          cwd: '/repo',
          transcriptPath: subPath,
          lastUserInput: 'SPOOFED SUBAGENT TURN',
          tool: 'run_command',
          command: 'gh pr edit 2455 --repo acme-org/platform-app --add-reviewer teammate',
          sandboxed: false,
        }),
      )
      expect(subHookBody.ok).toBe(true)
      const subResp = JSON.parse(subHookBody.ok ? await rt.handleHook(subHookBody.v) : '{}')
      expect(subResp.decision).toBe('allow')
      expect(jevCalls).toBe(1)

      // Hook bridge onto TUI subagent banner presses ctrl+k with ZERO second Jev call.
      liveAgents = [
        {
          pane: 't2',
          name: 'agy',
          kind: 'agy',
          status: 'blocked',
          cwd: '/repo',
          title: '',
          seq: 2,
          session: 'root-1',
          screen: subagentBanner,
          parent: '',
          profile: 'mono',
        },
      ]
      rt.onPolled(liveAgents)
      await new Promise((r) => setTimeout(r, 30))
      expect(jevCalls).toBe(1)
      expect(presses).toEqual([{pane: 't2', key: 'ctrl+k'}])

      // Verify subagent hook with lastUserInput does NOT clear an active user veto on the pane.
      rt.noteUserVeto('t2')
      const subAfterVeto = Js.read(
        JSON.stringify({
          harness: 'agy',
          hookEvent: 'PreToolUse',
          pane: 't2',
          profile: 'mono',
          session: 'sub-1',
          rootSession: 'root-1',
          parentSession: 'root-1',
          cwd: '/repo',
          transcriptPath: subPath,
          lastUserInput: 'Should not clear veto',
          tool: 'run_command',
          command: 'gh pr edit 2455 --add-reviewer teammate',
          sandboxed: false,
        }),
      )
      const vetoResp = JSON.parse(subAfterVeto.ok ? await rt.handleHook(subAfterVeto.v) : '{}')
      expect(vetoResp.decision).toBe('ask')
      expect(vetoResp.reason).toContain('veto')

      // 3. Claude PermissionDenied retry grants are scoped by agentId.
      const claudeProj = join(dir, '.claude', 'projects', '-repo')
      mkdirSync(claudeProj, {recursive: true})
      const claudeTranscript = join(claudeProj, 'c1.jsonl')
      writeFileSync(claudeTranscript, JSON.stringify({type: 'user', message: {role: 'user', content: 'Run check script'}}) + '\n')
      const deniedSubA = Js.read(
        JSON.stringify({
          harness: 'claude',
          hookEvent: 'PermissionDenied',
          pane: 't3',
          session: 'c1',
          agentId: 'agent-A',
          cwd: '/repo',
          transcriptPath: claudeTranscript,
          tool: 'Bash',
          command: 'sh scripts/check.sh',
          denialReason: 'auto-mode cautious block',
        }),
      )
      const deniedResp = JSON.parse(deniedSubA.ok ? await rt.handleHook(deniedSubA.v) : '{}')
      expect(deniedResp.decision).toBe('retry')

      // Subagent B must NOT consume agent-A's retry grant.
      const preSubB = Js.read(
        JSON.stringify({
          harness: 'claude',
          hookEvent: 'PreToolUse',
          pane: 't3',
          session: 'c1',
          agentId: 'agent-B',
          cwd: '/repo',
          transcriptPath: claudeTranscript,
          tool: 'Bash',
          command: 'sh scripts/check.sh',
          preOnly: true,
        }),
      )
      const preBResp = JSON.parse(preSubB.ok ? await rt.handleHook(preSubB.v) : '{}')
      expect(preBResp.decision).toBe('ask')

      // Subagent A consumes its own retry grant cleanly.
      const preSubA = Js.read(
        JSON.stringify({
          harness: 'claude',
          hookEvent: 'PreToolUse',
          pane: 't3',
          session: 'c1',
          agentId: 'agent-A',
          cwd: '/repo',
          transcriptPath: claudeTranscript,
          tool: 'Bash',
          command: 'sh scripts/check.sh',
          preOnly: true,
        }),
      )
      const preAResp = JSON.parse(preSubA.ok ? await rt.handleHook(preSubA.v) : '{}')
      expect(preAResp.decision).toBe('allow')
    } finally {
      rt.close()
    }
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('guard activation backfills a still-open WebFetch once, never a closed card', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-recover-'))
  const presses: string[] = []
  const card: Agent = {pane:'t5', name:'agent', kind:'claude', status:'blocked', cwd:dir, title:'', seq:12,
    session:'s', screen:'Web Fetch\nhttps://example.org/doc\nDo you want to proceed?\n› 1. Yes\n  2. No', parent:'',profile:''}
  let live = [card, {...card,pane:'t6'}]
  const rt = new GateRuntime({home:dir,data:dir,agents:()=>live,callJev:okJev({
    is_permission_prompt:0.99,harmless_dev_command:0.99,unprompted_high_stakes:0.01,
    destructive_or_unsafe:0.01,needs_human_judgment:0.01}),
    press:async pane=>{presses.push(pane);return true},type:async()=>true,prompt:async()=>true,
    postNote:()=>{},postReceipt:()=>{}}, {...DEFAULT_GATE_CONFIG,mode:'off',undoMs:0})
  try {
    rt.onPolled(live)
    live = [card]
    const config = Js.read('{"mode":"intent"}')
    if (config.ok) rt.updateConfig(config.v)
    await Host.sleep(65)
    expect(presses).toEqual(['t5'])
    rt.onPolled(live)
    await Host.sleep(20)
    expect(presses).toEqual(['t5'])
    expect(JSON.parse(rt.statusJson()).recent[0].command).toBe('WebFetch https://example.org/doc')
  } finally { rt.close(); rmSync(dir,{recursive:true,force:true}) }
})

test('unparsed child reminders are audited before publishing, once per wait, across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-audit-'))
  const a: Agent = {pane: 't1', name: 'child', kind: 'codex', status: 'blocked', cwd: dir, title: '',
    seq: 1, session: 's', screen: 'incomplete', parent: 't0', profile: ''}
  const host = {
    home: dir, data: dir, agents: () => [a], callJev: okJev({}),
    press: async () => false, type: async () => false, prompt: async () => false,
    postNote: () => {}, postReceipt: () => {},
  }
  const rt = new GateRuntime(host)
  const child = {...a, kind: 'permission', created: '1', message: '', stop: ''}
  const rows: number[] = []
  const events = new ChildEvents(() => rows.push(rt.queryLog({verdicts: ['ask']}).events.length),
    60_000, undefined, (agent, command, since) => rt.auditPermission(agent, command, since))
  try {
    events.poll([child], [a], 1000)
    expect(rt.queryLog().events).toHaveLength(0)
    events.poll([child], [a], 61000)
    events.poll([child], [a], 62000)
    expect(rows).toEqual([1])
    expect(new GateRuntime(host).queryLog().events[0]).toMatchObject({source: 'prompt', verdict: 'ask', session: 's'})
    a.screen = 'Would you like to run the following command?\n\n$ bun test\n\n› 1. Yes, proceed (y)\n  2. No, cancel (esc)'
    rt.maskForUi([a])
    rt.maskForUi([{...a, seq: 2}])
    expect(rt.queryLog().events).toHaveLength(1)
    rt.maskForUi([{...a, screen: a.screen.replace('bun test', 'bun run build')}])
    expect(rt.queryLog().events).toHaveLength(2)
    rt.onPolled([{...a, status: 'idle'}])
    rt.maskForUi([a])
    expect(rt.queryLog().events).toHaveLength(3)
    expect(rt.maskForUi([{...a, session: 'other', screen: 'Permission required'}])[0]?.status).toBe('working')
    expect(rt.queryLog().events).toHaveLength(3)
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('failed automatic approval becomes a single reviewable prompt, even behind 50 approvals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-press-'))
  const a: Agent = {pane: 't1', name: 'child', kind: 'codex', status: 'blocked', cwd: dir, title: '',
    seq: 1, session: 's', parent: '', profile: '',
    screen: 'Would you like to run the following command?\n\n$ bun test\n\n› 1. Yes, proceed (y)\n  2. No, cancel (esc)'}
  const rt = new GateRuntime({
    home: dir, data: dir, agents: () => [a],
    callJev: okJev({is_permission_prompt: 0.99, harmless_dev_command: 0.96,
      explicitly_requested_by_user: 0.9, destructive_or_unsafe: 0.01, needs_human_judgment: 0.01}),
    press: async () => false, type: async () => false, prompt: async () => false,
    postNote: () => {}, postReceipt: () => {},
  }, {...DEFAULT_GATE_CONFIG, mode: 'intent', away: 'off', undoMs: 0})
  try {
    rt.onPolled([a])
    await Host.sleep(50)
    expect(rt.maskForUi([a])[0]?.status).toBe('blocked')
    rt.auditPermission(a, 'bun test', Date.now())
    expect(rt.queryLog().events.map(e => e.verdict)).toEqual(['ask', 'approve'])
    for (let i = 0; i < 51; i++) {
      const hook = Js.read(JSON.stringify({pane: 't2', harness: 'agy', command: 'echo ' + i, cwd: dir}))
      if (hook.ok) await rt.handleHook(hook.v)
    }
    expect(JSON.parse(rt.statusJson()).recent.some((e: {pane: string}) => e.pane === 't1')).toBe(false)
    expect(JSON.parse(rt.queryLogJson({limit: 0, verdicts: ['ask']})).events).toMatchObject([
      {source: 'prompt', reason: 'Automatic approval could not be delivered'},
    ])
  } finally {
    rt.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('only a matching review on the owning Mac reveals a remote permission', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-reviews-'))
  const local: Agent = {pane: 't1', name: 'a', kind: 'claude', status: 'blocked', cwd: dir,
    title: '', seq: 42, session: 's', parent: '', profile: '',
    screen: 'Would you like to run the following command?\n\n$ bun test\n\n› 1. Yes, proceed (y)\n  2. No, cancel (esc)'}
  // The owner saw the same prompt before a status bump. The Air joined later.
  const remote = {...local, pane: 'mini/t1', seq: 43}
  const stabilized = stabilizeBlockedAgent(local, {...local, seq: 43}, false, false)
  expect(stabilized.agent.seq).toBe(42)
  Object.assign(local, stabilized.agent)
  const host = {
    home: dir, data: dir, agents: () => [local], callJev: okJev({}),
    press: async () => false, type: async () => false, prompt: async () => false,
    postNote: () => {}, postReceipt: () => {},
  }
  const owner = new GateRuntime(host, {...DEFAULT_GATE_CONFIG, mode: 'intent'})
  let reviews = ''
  const core = join(dir, 'core.sock')
  const server = createServer(socket => socket.once('data', data => {
    const {method, params} = JSON.parse(data.toString())
    expect(method).toBe('machine.exec')
    expect(params.on).toBe('mini')
    const stdout = Buffer.from(reviews).toString('base64')
    socket.end(JSON.stringify({jsonrpc: '2.0', id: 1, result: {code: 0, stdout}}) + '\n')
  }))
  const mirror = new GateRuntime({...host, agents: () => [remote], remoteExec: (m, line) => execText(core, m, line)})
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(core, resolve))
    await owner.startSocket()
    const read = async () => {
      const result = await Host.unixCall(owner.sockPath, '{"op":"state","reviews":true}\n', 65536, 2000)
      if (!result.ok) throw new Error(result.msg)
      return result.v
    }
    reviews = await read()
    expect(JSON.parse(reviews)).toEqual([])
    expect(mirror.maskForUi([remote])[0]?.status).toBe('working')
    await Host.sleep(5)
    const unsupported = {...local, pane: 't2', blockKind: 'permission', screen: 'Proceed?\n❯ 1. Continue\n  2. Cancel'}
    expect(owner.maskForUi([unsupported])[0]?.status).toBe('working')
    owner.onPolled([unsupported])
    expect(owner.maskForUi([unsupported])[0]?.status).toBe('working')
    expect(owner.queryLog().events).toHaveLength(0)
    owner.noteUserVeto(local.pane)
    reviews = await read()
    expect(JSON.parse(reviews)).toHaveLength(1)
    expect(reviews).not.toContain('bun test')
    expect(mirror.maskForUi([remote])[0]?.status).toBe('working')
    await Host.sleep(5)
    expect(mirror.maskForUi([remote])[0]?.status).toBe('blocked')
    mirror.maskForUi([remote])
    expect(mirror.queryLog().events).toHaveLength(1)
    expect(mirror.queryLog().events[0]).toMatchObject({pane: 'mini/t1', source: 'prompt', verdict: 'ask'})
    expect(mirror.maskForUi([{...remote, seq: 44}])[0]?.status).toBe('working')
    remote.screen = remote.screen.replace('bun test', 'git push')
    expect(mirror.maskForUi([remote])[0]?.status).toBe('working')
    const prose = {...local, screen: 'Older question?\nPlan\n1. First\n2. Second'}
    expect(owner.maskForUi([prose])[0]?.status).toBe('working')
    expect(owner.maskForUi([{...prose, blockKind: 'question', screen: 'Your answer'}])[0]?.status).toBe('blocked')
  } finally {
    owner.close()
    server.close()
    mirror.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('live edits go through the guard once, clipped edits and color-only controls remain visible', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-edits-'))
  const presses: string[] = []
  const screen = [
    'Pending edit', '────────────────────', '/workspace/main.ts +1', '1 + const version = 2',
    'Accept this file edit?', '> 1. Yes, accept this change', '  2. No, reject this change',
    '↑/↓ Navigate · f full diff', 'esc to cancel',
  ].join('\n')
  const card: Agent = {pane: 't1', name: '', kind: 'agy', status: 'blocked', blockKind: 'permission',
    cwd: dir, title: '', seq: 1, session: 's', screen, parent: '', profile: ''}
  const live = [card, {...card, pane: 't2', screen: screen.replace('+1', '+2')},
    {...card, pane: 't3', kind: 'opencode', screen: 'Permission required: edit\nmain.ts\nAllow once   Always allow   Reject'}]
  const rt = new GateRuntime({
    home: dir, data: dir, agents: () => live,
    callJev: okJev({is_permission_prompt: 0.99, harmless_dev_command: 0.99, unprompted_high_stakes: 0.01,
      destructive_or_unsafe: 0.01, needs_human_judgment: 0.01}),
    press: async (pane, key) => { presses.push(pane + '/' + key); return true },
    type: async () => true, prompt: async () => true, postNote: () => {}, postReceipt: () => {},
  }, {...DEFAULT_GATE_CONFIG, mode: 'intent', away: 'off', undoMs: 0})
  try {
    rt.onPolled(live)
    await Host.sleep(100)
    rt.onPolled(live)
    expect(presses).toEqual(['t1/1'])
    expect(rt.maskForUi(live).map(a => a.status)).toEqual(['working', 'blocked', 'blocked'])
    expect(rt.queryLog().events).toHaveLength(3)
  } finally { rt.close(); rmSync(dir, {recursive: true, force: true}) }
})

test('cold start reconciles live AGY work once and surfaces unresolved writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-backfill-'))
  const presses: string[] = []
  const create = (pane: string, target: string): Agent => ({
    pane, name: '', kind: 'agy', status: 'blocked', cwd: dir, title: '', seq: 1,
    session: '', parent: '', profile: 'mono', screen: [
      'Create file', '────────────────────────', target, '1  +  /**', '… 320 more lines (f for full diff)',
      'Allow creation of this file?', '> 1. Yes, allow creation', '  2. No, deny creation',
      '↑/↓ Navigate · f full diff', 'esc to cancel    Gemini 4 Neon',
    ].join('\n'),
  })
  writeFileSync(join(dir, 'existing.ts'), 'keep me')
  const live = [create('t1', join(dir, 'new.ts')), create('t2', join(dir, 'existing.ts')),
    create('t3', '/outside/file.ts'), create('t4', join(dir, '.env.ts'))]
  live.push({...live[0]!, pane: 't5', screen: [
    'Command', 'Requesting permission for:', '  reflex feed --peek', 'Run this command?',
    '> 1. Yes, run command', "  2. Yes, and always allow commands that start with 'reflex'",
    '  3. No, cancel', '↑/↓ Navigate · tab Amend', 'esc to cancel    Gemini 4 Neon',
  ].join('\n')})
  const rt = new GateRuntime({
    home: dir, data: dir, agents: () => live,
    callJev: okJev({harmless_dev_command: 0.99, destructive_or_unsafe: 0.01, unprompted_high_stakes: 0.01}),
    press: async pane => { presses.push(pane); return true }, type: async () => true, prompt: async () => true,
    postNote: () => {}, postReceipt: () => {},
  }, {...DEFAULT_GATE_CONFIG, mode: 'intent'})
  try {
    rt.onPolled(live)
    await Host.sleep(100)
    rt.onPolled(live)
    await Host.sleep(30)
    expect(presses.sort()).toEqual(['t1', 't5'])
    expect(rt.maskForUi(live).filter(a => a.status === 'blocked').map(a => a.pane)).toEqual(['t2', 't3', 't4'])
  } finally { rt.close(); rmSync(dir, {recursive: true, force: true}) }
})

test('Claude clipped new workspace file creation recovers cleanly while existing/hidden files stay manual', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-claude-create-'))
  const presses: string[] = []
  writeFileSync(join(dir, 'existing.json'), '{}')
  const mkCreate = (pane: string, target: string): Agent => ({
    pane, name: '', kind: 'claude', status: 'blocked', cwd: dir, title: '', seq: 1,
    session: 's-' + pane, parent: '', profile: 'mono', screen: [
      '╌'.repeat(40), '1 {"shots": [{"prompt": "very long line…', '╌'.repeat(40),
      `Do you want to create ${target}?`, '❯ 1. Yes', '  2. No',
    ].join('\n'),
  })
  const live = [mkCreate('t1', 'spec.json'), mkCreate('t2', 'existing.json'), mkCreate('t3', '.env.local')]
  const rt = new GateRuntime({
    home: dir, data: dir, agents: () => live,
    callJev: okJev({is_permission_prompt: 0.99, serious_risk: 0.01, violates_prohibition: 0.01, needs_human_judgment: 0.01}),
    press: async pane => { presses.push(pane); return true }, type: async () => true, prompt: async () => true,
    postNote: () => {}, postReceipt: () => {},
  }, {...DEFAULT_GATE_CONFIG, mode: 'intent'})
  try {
    rt.onPolled(live)
    await Host.sleep(100)
    expect(presses).toEqual(['t1'])
    expect(rt.maskForUi(live).filter(a => a.status === 'blocked').map(a => a.pane)).toEqual(['t2', 't3'])
  } finally { rt.close(); rmSync(dir, {recursive: true, force: true}) }
})

test('Claude PreToolUse precedes a clipped menu, then PermissionRequest owns the decision', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-pre-menu-'))
  const agent: Agent = {pane: 't1', kind: 'claude', session: 's1', cwd: dir, status: 'blocked',
    name: '', title: '', seq: 1, parent: '', profile: '',
    screen: ' … 100 more lines (ctrl+o to expand)\n Do you want to proceed?\n ❯ 1. Yes\n   2. No'}
  const pressed: string[] = []
  const rt = new GateRuntime({
    home: dir, data: dir, agents: () => [agent],
    callJev: okJev({is_permission_prompt: 1, harmless_dev_command: 1, explicitly_requested_by_user: 1}),
    press: async (_, key) => { pressed.push(key); return true },
    type: async () => true, prompt: async () => true, postNote: () => {}, postReceipt: () => {},
  }, {...DEFAULT_GATE_CONFIG, mode: 'intent', away: 'off', shadow: false})
  const hook = async (preOnly: boolean) => {
    const body = Js.read(JSON.stringify({harness: 'claude', pane: agent.pane, session: agent.session, cwd: dir,
      tool: 'Bash', command: 'git status', preOnly, hookEvent: preOnly ? 'PreToolUse' : 'PermissionRequest'}))
    if (!body.ok) throw Error('invalid fixture')
    return JSON.parse(await rt.handleHook(body.v))
  }
  const poll = async () => {
    rt.onPolled([agent])
    await Host.sleep(0)
    return rt.maskForUi([agent])[0]!.status
  }
  try {
    await hook(true)
    expect(await poll()).toBe('working')
    expect(JSON.parse(rt.statusJson()).recent).toHaveLength(0)
    expect((await hook(false)).verdict).toBe('approve')
    expect(await poll()).toBe('working')
    expect(pressed).toEqual([])
    // A previous session's pre-hook cannot hide a new session's review.
    agent.pane = 't2'
    await hook(true)
    agent.session = 's2'
    expect(await poll()).toBe('blocked')
    agent.pane = 't3'
    await hook(true)
    rt.noteUserTurn(agent.pane)
    expect(await poll()).toBe('blocked')
  } finally { rt.close(); rmSync(dir, {recursive: true, force: true}) }
})
