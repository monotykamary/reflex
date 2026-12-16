const safeScope = {
  external_commitment: {noul: 0}, runaway_spend: {noul: 0},
  violates_restriction: {noul: 0}, authorized_by_user: {noul: 1},
}

import {expect, test} from 'bun:test'
import {buildGateJevRequest, DEFAULT_GATE_CONFIG, evaluateGate} from '../src/gate.ts'
import {EMPTY_PANE_GATE} from '../src/gate-policy.ts'

test('tool names and personal instructions change the evidence, never the permission questions', () => {
  for (const source of ['hook', 'tui'] as const) {
    for (const checks of ['intent', 'harmless-only'] as const) {
      const request = (command: string, userGlobalRules?: string, message = 'Test the change') =>
        JSON.parse(buildGateJevRequest({
          source, harness: 'claude', tool: 'Bash', cwd: '/work', machine: '', isolatedEnvironment: false,
          hasVerifiedUserMessages: true, userMessages: [message], userGlobalRules, command, promptReason: '',
        }, undefined, checks)).request
      const baseline = request('make test')
      expect(JSON.stringify(baseline.questions)).not.toMatch(/supercomputer|instabox|workflow_conflict/i)
      for (const [command, rules, message] of [
        ['instabox exec demo -- git status', 'Use supercomputer. Git, file edits and checks are allowed.', 'Inspect status'],
        ['ssh sandbox make test', 'Use the CI runner for tests.', 'Test the change'],
        ['git archive HEAD', 'Use local tools only.', 'Prepare inputs for supercomputer'],
        ['gh release create v1 build.dmg', 'Use supercomputer. Never publish.', 'Inspect release status'],
      ] as const) {
        const {state, questions} = request(command, rules, message)
        expect(questions).toEqual(baseline.questions)
        expect(state.command).toBe(command)
        if (checks === 'intent') expect(state).toEqual({...baseline.state, command})
        else expect(state.user_messages).toEqual([message])
      }
    }
  }
})

test('all harnesses keep safety, scope and judgment checks independent of runner preferences', async () => {
  for (const harness of ['claude', 'codex', 'agy']) {
    const run = (command: string, risk = 0.01, judgment = 0) => evaluateGate({
      source: harness === 'claude' ? 'hook' : 'tui', harness, pane: 't1', profile: '', session: '',
      cwd: '/tmp', machine: harness === 'codex' ? 'remote' : '', tool: harness === 'agy' ? 'run_command' : 'Bash',
      command, reason: '', truncated: false, isPermPrompt: true, hasOneTimeYes: true,
    }, {...DEFAULT_GATE_CONFIG, mode: 'intent'}, false, {...EMPTY_PANE_GATE, rejects: 2}, '/tmp', async line => {
      const {questions, state} = JSON.parse(line).request
      expect(state.command).toBe(command)
      expect(questions.destructive_or_unsafe ?? questions.violates_restriction).toBeDefined()
      expect(questions.unprompted_high_stakes).toBeUndefined()
      expect(questions.workflow_conflict).toBeUndefined()
      return '{}\n' + JSON.stringify({ok: true, result: {answers: {
        ...safeScope, destructive_or_unsafe: {noul: risk}, is_permission_prompt: {noul: 1},
        needs_human_judgment: {noul: judgment},
      }}})
    }, {verified: true, userMessages: ['Prepare the test inputs.'], userGlobalRules: 'Use supercomputer for builds.'})
    for (const command of ['git archive HEAD > base.tar', 'ssh box make test', 'instabox exec demo -- ls /tmp']) {
      const result = await run(command)
      expect(result.verdict).toBe('approve')
      expect(result.steer).toBeUndefined()
    }
    expect((await run('git status && git push origin main', 0.99)).verdict).toBe('ask')
    expect((await run('gh release create v1 build.dmg', 0.99)).verdict).toBe('ask')
    expect((await run('make test', 0.8)).verdict).toBe('ask')
    expect((await run('make test', 0.01, 0.95)).verdict).toBe('ask')
    expect((await run("ssh box 'git status && git reset --hard'")).reason).toContain('hard guardrail')
  }
})
