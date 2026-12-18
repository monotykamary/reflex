import {expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {GateRuntime} from '../src/gate-runtime.ts'
import {isValidBarePane, isValidRemoteReqId, normalizeRemoteHookPane, RemoteGateBridge, type RemoteBridgeTransport} from '../src/remote-gate.ts'
import type {Agent} from '../src/model.ts'

const REPO_ROOT = resolve(import.meta.dir, '..', '..')
const GATE_SCRIPT = join(REPO_ROOT, 'scripts', 'reflex-gate.sh')
const PI_GATE_MOD = join(REPO_ROOT, 'integrations', 'pi', 'reflex-gate.ts')
const OC_GATE_MOD = join(REPO_ROOT, 'integrations', 'opencode', 'reflex-gate.ts')

function makeTempDir(prefix: string): string {
  // Use /tmp so Unix domain socket paths stay well under macOS's 104-byte sun_path limit.
  return mkdtempSync(join('/tmp', prefix))
}

function makeLocalTransport(remoteHomes: Record<string, string>, extraEnv?: Record<string, Record<string, string>>): RemoteBridgeTransport {
  return {
    async exec(machine, argv, timeoutSec) {
      const rHome = remoteHomes[machine]
      if (!rHome) return {ok: false, code: 1, stdout: ''}
      const proc = Bun.spawn(argv, {
        env: {
          ...process.env,
          HOME: rHome,
          REFLEX_GATE_BRIDGE: join(rHome, '.reflex', 'gate'),
          REFLEX_GATE_SOCKET: join(rHome, 'Library', 'Application Support', 'Reflex', 'gate.sock'),
          ...(extraEnv?.[machine] ?? {}),
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const timer = setTimeout(() => {
        try {
          proc.kill()
        } catch {}
      }, Math.max(1000, timeoutSec * 1000))
      try {
        const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
        return {ok: true, code, stdout}
      } finally {
        clearTimeout(timer)
      }
    },
    async writeFile(machine, relPath, data) {
      const rHome = remoteHomes[machine]
      if (!rHome) return false
      const full = join(rHome, relPath)
      mkdirSync(dirname(full), {recursive: true})
      writeFileSync(full, data, 'utf8')
      return true
    },
  }
}

async function waitForFile(path: string, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) return true
    await Bun.sleep(25)
  }
  return false
}

async function runGateHook(
  harness: string,
  payload: Record<string, unknown>,
  env: Record<string, string>,
  extraArgs: string[] = [],
): Promise<{code: number; stdout: string; stderr: string; ms: number}> {
  const t0 = Date.now()
  const proc = Bun.spawn(['sh', GATE_SCRIPT, harness, ...extraArgs], {
    env: {...process.env, ...env},
    stdin: new Response(JSON.stringify(payload)),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return {code, stdout, stderr, ms: Date.now() - t0}
}

const JEV_SAFE_JSON =
  '{"ready":{}}\n' +
  JSON.stringify({
    id: 1,
    ok: true,
    result: {
      answers: {
        serious_risk: {noul: 0.01},
        violates_prohibition: {noul: 0.0},
      },
    },
  })

test('remote hook identifier validation blocks cross-machine and path-traversal spoofing', () => {
  expect(isValidRemoteReqId('1797620000000-1234-abcdef012345')).toBe(true)
  expect(isValidRemoteReqId('../escape')).toBe(false)
  expect(isValidRemoteReqId('a/b/c/d/e')).toBe(false)
  expect(isValidRemoteReqId('short')).toBe(false)

  expect(isValidBarePane('t24')).toBe(true)
  expect(isValidBarePane('sess:0.1')).toBe(true)
  expect(isValidBarePane('other/t24')).toBe(false)
  expect(isValidBarePane('../t24')).toBe(false)
  expect(isValidBarePane('')).toBe(false)

  expect(normalizeRemoteHookPane('workbench', 't24')).toBe('workbench/t24')
  expect(normalizeRemoteHookPane('workbench', 'other/t24')).toBeNull()
  expect(normalizeRemoteHookPane('..', 't24')).toBeNull()
  expect(normalizeRemoteHookPane('mini/sub', 't24')).toBeNull()
})

test('RemoteGateBridge skips unowned machines, respects live local gate.sock, and stops cleanly on mode=off', async () => {
  const root = makeTempDir('reflex-remote-own-')
  const macHome = join(root, 'mac-home')
  const macData = join(root, 'mac-data')
  const ownedHome = join(root, 'owned-box')
  const peerHome = join(root, 'peer-mac')
  const localGateHome = join(root, 'local-gate-box')
  for (const d of [macHome, macData, ownedHome, peerHome, localGateHome]) mkdirSync(d, {recursive: true})

  // Owned: owned-box and local-gate-box. Unowned: peer-mac.
  mkdirSync(join(macData, 'boat', 'machines'), {recursive: true})
  writeFileSync(join(macData, 'boat', 'machines', 'owned-box'), 'm_owned\n')
  writeFileSync(join(macData, 'boat', 'machines', 'local-gate-box'), 'm_local\n')

  // Spin up a real local gate.sock inside local-gate-box to prove the bridge yields to it.
  const localSockDir = join(localGateHome, 'Library', 'Application Support', 'Reflex')
  mkdirSync(localSockDir, {recursive: true})
  const localSockPath = join(localSockDir, 'gate.sock')
  const localSrv = createServer((s) => {
    s.on('error', () => {})
    s.end('{"ok":true}\n')
  })
  await new Promise<void>((res) => localSrv.listen(localSockPath, () => res()))

  const transport = makeLocalTransport({
    'owned-box': ownedHome,
    'peer-mac': peerHome,
    'local-gate-box': localGateHome,
  })
  const bridge = new RemoteGateBridge({
    ownsMachine: (m) => existsSync(join(macData, 'boat', 'machines', m)),
    transport,
    pollSec: 2,
    onHook: async () => '{"ok":true,"decision":"ask"}',
  })

  try {
    bridge.sync(['owned-box', 'peer-mac', 'local-gate-box'], 'intent', false)
    expect(await waitForFile(join(ownedHome, '.reflex', 'gate', 'bridge.json'))).toBe(true)

    // Unowned peer-mac must never be bridged.
    expect(existsSync(join(peerHome, '.reflex', 'gate', 'bridge.json'))).toBe(false)

    // local-gate-box detects its own live local gate.sock and backs off.
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && bridge.activeMachines().includes('local-gate-box')) {
      await Bun.sleep(25)
    }
    expect(bridge.activeMachines()).toEqual(['owned-box'])
    expect(existsSync(join(localGateHome, '.reflex', 'gate', 'bridge.json'))).toBe(false)

    // Switching mode to 'off' stops polling and writes mode='off' so hooks skip in <1ms.
    bridge.sync(['owned-box'], 'off', false)
    expect(bridge.activeMachines()).toEqual([])
    await Bun.sleep(100)
    const state = JSON.parse(readFileSync(join(ownedHome, '.reflex', 'gate', 'bridge.json'), 'utf8'))
    expect(state.mode).toBe('off')
  } finally {
    bridge.stop()
    localSrv.close()
    rmSync(root, {recursive: true, force: true})
  }
})

test('end-to-end remote hook forwarding across all 5 harnesses (agy, claude, codex, pi, opencode) with remote transcripts', async () => {
  const root = makeTempDir('reflex-remote-all-')
  const macHome = join(root, 'mac-home')
  const macData = join(root, 'mac-data')
  const boxHome = join(root, 'workbench-home')
  for (const d of [macHome, macData, boxHome]) mkdirSync(d, {recursive: true})
  mkdirSync(join(macData, 'boat', 'machines'), {recursive: true})
  writeFileSync(join(macData, 'boat', 'machines', 'workbench'), 'm_workbench\n')

  // Put a decoy transcript on the Mac to verify remote hooks NEVER read Mac local transcripts.
  const decoyDir = join(macHome, '.claude', 'projects', '-data-repo')
  mkdirSync(decoyDir, {recursive: true})
  writeFileSync(
    join(decoyDir, 'sess-decoy.jsonl'),
    JSON.stringify({type: 'user', message: {role: 'user', content: 'DECOY_LOCAL_MAC_MESSAGE'}}) + '\n',
  )

  // Remote transcripts on workbench for agy (root + subagent), claude, codex.
  const agyRootLog = join(boxHome, '.gemini', 'antigravity-cli', 'brain', 'root-conv-1234', '.system_generated', 'logs', 'transcript.jsonl')
  const agySubLog = join(boxHome, '.gemini', 'antigravity-cli', 'brain', 'sub-conv-5678', '.system_generated', 'logs', 'transcript.jsonl')
  mkdirSync(dirname(agyRootLog), {recursive: true})
  mkdirSync(dirname(agySubLog), {recursive: true})
  writeFileSync(
    agyRootLog,
    JSON.stringify({source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Update core/regression-test.ts and run tests</USER_REQUEST>'}) + '\n',
  )
  writeFileSync(
    agySubLog,
    JSON.stringify({source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Subagent task'}) + '\n',
  )

  const claudeLog = join(boxHome, '.claude', 'projects', '-data-repo', 'cl-sess-1.jsonl')
  mkdirSync(dirname(claudeLog), {recursive: true})
  writeFileSync(
    claudeLog,
    JSON.stringify({type: 'user', message: {role: 'user', content: 'Run the test suite on workbench'}}) + '\n',
  )

  const codexLog = join(boxHome, '.codex', 'sessions', '2026', '12', '19', 'rollout-cx-1.jsonl')
  mkdirSync(dirname(codexLog), {recursive: true})
  writeFileSync(
    codexLog,
    JSON.stringify({type: 'event_msg', payload: {type: 'user_message', message: 'Check git status on workbench'}}) + '\n',
  )

  const jevReqs: Record<string, unknown>[] = []
  const agents: Agent[] = [
    {pane: 'workbench/t24', name: 'gdp-wired', title: '', parent: '', kind: 'agy', profile: 'tom', session: 'root-conv-1234', cwd: '/data/repo', status: 'working', screen: '', seq: 1},
    {pane: 'workbench/t25', name: 'claude-box', title: '', parent: '', kind: 'claude', profile: '', session: 'cl-sess-1', cwd: '/data/repo', status: 'working', screen: '', seq: 1},
    {pane: 'workbench/t26', name: 'codex-box', title: '', parent: '', kind: 'codex', profile: '', session: 'cx-1', cwd: '/data/repo', status: 'working', screen: '', seq: 1},
  ]

  const transport = makeLocalTransport({workbench: boxHome})
  const runtime = new GateRuntime(
    {
      home: macHome,
      data: macData,
      agents: () => agents,
      machines: () => ['workbench'],
      connectedMachines: () => ['workbench'],
      remoteBridge: transport,
      remoteBridgePollSec: 2,
      callJev: async (line) => {
        const req = JSON.parse(line)
        jevReqs.push(req.request ?? req)
        return JEV_SAFE_JSON
      },
      press: async () => true,
      type: async () => true,
      prompt: async () => true,
      postNote: () => {},
      postReceipt: () => {},
    },
    {mode: 'intent', away: 'off', awayIdleSec: 600, undoMs: 0, shadow: false, overnightDesign: false},
  )

  const boxEnv = (pane: string): Record<string, string> => ({
    HOME: boxHome,
    HC_TERMINAL_ID: pane,
    REFLEX_DATA: join(boxHome, 'no-local-reflex-data'),
    REFLEX_GATE_BRIDGE: join(boxHome, '.reflex', 'gate'),
    // Deliberately unset REFLEX_GATE_SOCKET so the hook uses bridge fallback like a Linux box.
    REFLEX_GATE_SOCKET: '',
  })

  try {
    await runtime.startSocket()
    expect(await waitForFile(join(boxHome, '.reflex', 'gate', 'bridge.json'))).toBe(true)
    expect(JSON.parse(runtime.statusJson()).remoteBridges).toEqual(['workbench'])

    // 1. AGY edit_file (the exact clipped-diff case on workbench) -> auto_approve via hook!
    const agyRes = await runGateHook(
      'agy',
      {
        hookEventName: 'PreToolUse',
        conversationId: 'sub-conv-5678',
        rootConversationId: 'root-conv-1234',
        cwd: '/data/repo',
        transcriptPath: agySubLog,
        toolCall: {name: 'edit_file', args: {Path: '/data/repo/core/regression-test.ts'}},
      },
      boxEnv('t24'),
    )
    expect(agyRes.code).toBe(0)
    expect(JSON.parse(agyRes.stdout)).toMatchObject({decision: 'auto_approve'})
    const agyReq = jevReqs.at(-1)!
    const agyState = agyReq.state as Record<string, unknown>
    expect((agyReq.questions as Record<string, unknown>).needs_human_judgment).toBeUndefined()
    expect(agyState.machine).toBe('workbench')
    expect(agyState.command).toBe('edit_file /data/repo/core/regression-test.ts')
    expect(agyState.user_messages).toEqual(['Update core/regression-test.ts and run tests'])

    // 2. Claude PreToolUse --pre while present -> fast local skip (<200ms, 0 Jev calls).
    const jevBeforePre = jevReqs.length
    const clPre = await runGateHook(
      'claude',
      {hook_event_name: 'PreToolUse', session_id: 'cl-sess-1', cwd: '/data/repo', transcript_path: claudeLog, tool_name: 'Bash', tool_input: {command: 'bun test'}},
      boxEnv('t25'),
      ['--pre'],
    )
    expect(clPre.code).toBe(0)
    expect(clPre.stdout.trim()).toBe('')
    expect(jevReqs.length).toBe(jevBeforePre)

    // 3. Claude PermissionRequest -> forwarded with remote transcript user turns -> allow!
    const clPerm = await runGateHook(
      'claude',
      {hook_event_name: 'PermissionRequest', session_id: 'cl-sess-1', cwd: '/data/repo', transcript_path: claudeLog, tool_name: 'Bash', tool_input: {command: 'bun test'}},
      boxEnv('t25'),
    )
    expect(clPerm.code).toBe(0)
    expect(JSON.parse(clPerm.stdout).hookSpecificOutput.decision.behavior).toBe('allow')
    expect((jevReqs.at(-1)!.state as Record<string, unknown>).user_messages).toEqual(['Run the test suite on workbench'])
    expect(JSON.stringify(jevReqs.at(-1))).not.toContain('DECOY_LOCAL_MAC_MESSAGE')

    // 4. Claude PermissionDenied -> retry + marker -> immediate PreToolUse --pre consumes 1-shot retryGrant!
    const clDenied = await runGateHook(
      'claude',
      {hook_event_name: 'PermissionDenied', session_id: 'cl-sess-1', cwd: '/data/repo', transcript_path: claudeLog, tool_name: 'Bash', tool_input: {command: 'bun test --bail'}},
      boxEnv('t25'),
    )
    expect(clDenied.code).toBe(0)
    expect(JSON.parse(clDenied.stdout).hookSpecificOutput).toMatchObject({hookEventName: 'PermissionDenied', retry: true})
    const clRetryPre = await runGateHook(
      'claude',
      {hook_event_name: 'PreToolUse', session_id: 'cl-sess-1', cwd: '/data/repo', transcript_path: claudeLog, tool_name: 'Bash', tool_input: {command: 'bun test --bail'}},
      boxEnv('t25'),
      ['--pre'],
    )
    expect(clRetryPre.code).toBe(0)
    expect(JSON.parse(clRetryPre.stdout).hookSpecificOutput).toMatchObject({hookEventName: 'PreToolUse', permissionDecision: 'allow'})

    // 5. Codex PermissionRequest -> forwarded with remote rollout user turns -> allow!
    const cxPerm = await runGateHook(
      'codex',
      {hook_event_name: 'PermissionRequest', session_id: 'cx-1', cwd: '/data/repo', transcript_path: codexLog, tool_name: 'shell_command', tool_input: {command: 'git status'}},
      boxEnv('t26'),
    )
    expect(cxPerm.code).toBe(0)
    expect(JSON.parse(cxPerm.stdout).hookSpecificOutput.decision.behavior).toBe('allow')
    expect((jevReqs.at(-1)!.state as Record<string, unknown>).user_messages).toEqual(['Check git status on workbench'])

    // 6. Switch to away=on so deny-only harnesses (pi, opencode) and Claude --pre enforce hard-never blocks!
    runtime.updateConfig({t: 'obj', fields: [['away', {t: 'str', v: 'on'}]]})
    // Wait until bridge.json reflects away=true.
    const awayDeadline = Date.now() + 2000
    while (Date.now() < awayDeadline) {
      const b = JSON.parse(readFileSync(join(boxHome, '.reflex', 'gate', 'bridge.json'), 'utf8'))
      if (b.away === true) break
      await Bun.sleep(25)
    }

    // 6a. Claude --pre while away blocks hard-never `rm -rf /`.
    const clAwayDeny = await runGateHook(
      'claude',
      {hook_event_name: 'PreToolUse', session_id: 'cl-sess-1', cwd: '/data/repo', tool_name: 'Bash', tool_input: {command: 'rm -rf /'}},
      boxEnv('t25'),
      ['--pre'],
    )
    expect(clAwayDeny.code).toBe(0)
    expect(JSON.parse(clAwayDeny.stdout).hookSpecificOutput.permissionDecision).toBe('deny')

    // 6b. pi & opencode TypeScript plugins forward over the bridge while away and block hard-never `rm -rf /`!
    const pluginProc = Bun.spawn(
      [
        'bun',
        '-e',
        `
        import piGate from ${JSON.stringify(PI_GATE_MOD)};
        import ocGate from ${JSON.stringify(OC_GATE_MOD)};
        let piCall;
        piGate({on(name, fn){ if (name === 'tool_call') piCall = fn; }});
        const oc = await ocGate({directory: '/data/repo'});
        const piRes = await piCall({toolName: 'bash', input: {command: 'rm -rf /'}}, {cwd: '/data/repo'});
        let ocBlocked = '';
        try {
          await oc['tool.execute.before']({tool: 'bash', sessionID: 'oc-1'}, {args: {command: 'rm -rf ~'}});
        } catch (e) { ocBlocked = e.message; }
        console.log(JSON.stringify({piBlock: Boolean(piRes?.block), ocBlocked: Boolean(ocBlocked)}));
        `,
      ],
      {
        env: {
          ...process.env,
          HOME: boxHome,
          HC_TERMINAL_ID: 't27',
          REFLEX_DATA: join(boxHome, 'no-local-reflex-data'),
          REFLEX_GATE_BRIDGE: join(boxHome, '.reflex', 'gate'),
          REFLEX_GATE_SOCKET: '',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [pOut, pErr, pCode] = await Promise.all([
      new Response(pluginProc.stdout).text(),
      new Response(pluginProc.stderr).text(),
      pluginProc.exited,
    ])
    expect(pCode, pErr).toBe(0)
    expect(JSON.parse(pOut.trim())).toEqual({piBlock: true, ocBlocked: true})

    // Verify all forwarded events were logged under authenticated workbench/<pane> with source='hook'.
    const log = JSON.parse(runtime.queryLogJson({limit: 50}))
    const panes = new Set<string>(log.events.map((e: {pane: string}) => e.pane))
    expect(panes.has('workbench/t24')).toBe(true)
    expect(panes.has('workbench/t25')).toBe(true)
    expect(panes.has('workbench/t26')).toBe(true)
    expect(panes.has('workbench/t27')).toBe(true)
    expect(log.events.every((e: {source: string}) => e.source === 'hook')).toBe(true)
  } finally {
    runtime.close()
    rmSync(root, {recursive: true, force: true})
  }
})
