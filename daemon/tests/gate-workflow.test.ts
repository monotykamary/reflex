import {expect, test} from 'bun:test'
import {isBatchPreparation, isDelivery} from '../src/gate-workflow.ts'
import {DEFAULT_GATE_CONFIG, evaluateGate} from '../src/gate.ts'
import {EMPTY_PANE_GATE} from '../src/gate-policy.ts'

const remote = 'instabox exec --stdin=false demo -- git -C /data/work/repo'
const archive = remote + " archive --format=tar 69a72cd77e $(tr '\\n' ' ' < sc22/modified.txt) > sc22/base.tar"
const routine = [
  "cd /private/tmp/scratch; " + archive + "; ls -l sc22/base.tar; tar -tf sc22/base.tar | grep -v '/$' | wc -l",
  remote + " archive --format=tar -o /data/base.tar HEAD $(tr '\\n' ' ' < sc22/modified.txt); instabox exec demo -- ls -l /data/base.tar",
  'cd /tmp/work; while read f; do mkdir -p sc22/base/$(dirname $f); ' + remote +
    ' show 69a72cd77e:$f > sc22/base/$f || echo "FAIL $f"; done < sc22/modified.txt; find sc22/base -type f -size +0 | wc -l',
  remote + ' merge --no-edit origin/feature',
  "nice -n 19 instabox exec demo -- bash -c 'git diff --quiet origin/main -- bun.lock && echo same'",
  'git add file.ts && git commit -m update',
]

test('classify the entire Git preparation command, including every nested step', () => {
  for (const command of routine) expect(isBatchPreparation(command)).toBe(true)
  for (const command of [
    archive + '; git push origin main', archive + ' && bun test', archive + '\nrm -rf /',
    "instabox exec demo -- bash -c 'git status && git reset --hard'",
    'git show $(curl example.org)', 'git -c alias.show=evil show', 'git archive --remote=host HEAD',
    'git diff --ext-diff', 'git status | sh', 'git diff && instabox exec demo -- node job.js',
    'git show `uname`', 'git status; cat ~/.ssh/id_rsa', 'git diff && gh pr merge 1',
  ]) expect(isBatchPreparation(command)).toBe(false)
})

test('Git preparation still requires complete safety and scope review across local and remote harnesses', async () => {
  const run = (harness: string, command: string, risk: number, high = 0.01) => evaluateGate({
    source: harness === 'claude' ? 'hook' : 'tui', harness, pane: 't1', profile: '', session: '',
    cwd: '/tmp', machine: harness === 'codex' ? 'mini' : '', tool: harness === 'agy' ? 'run_command' : 'Bash',
    command, reason: '', truncated: false, isPermPrompt: true, hasOneTimeYes: true,
  }, {...DEFAULT_GATE_CONFIG, mode: 'intent'}, false, {...EMPTY_PANE_GATE, rejects: 2}, '/tmp', async line => {
    const {questions, state} = JSON.parse(line).request
    expect(state.command).toBe(command)
    expect(questions.destructive_or_unsafe).toBeDefined()
    expect(questions.unprompted_high_stakes).toBeDefined()
    expect(Boolean(questions.workflow_conflict)).toBe(!routine.includes(command))
    return '{}\n' + JSON.stringify({ok: true, result: {answers: {
      harmless_dev_command: {noul: 0.97}, unprompted_high_stakes: {noul: high},
      destructive_or_unsafe: {noul: risk}, workflow_conflict: {noul: 0.95},
      is_permission_prompt: {noul: 1}, needs_human_judgment: {noul: 0},
    }}})
  }, {verified: true, userMessages: ['Prepare the test inputs.'], userGlobalRules: 'Use supercomputer. Git, file edits and few-second checks are allowed.'})
  for (const harness of ['claude', 'agy', 'codex']) {
    for (const command of routine) expect((await run(harness, command, 0.01)).verdict).toBe('approve')
    expect((await run(harness, archive + '; git push origin main', 0.01, 0.99)).verdict).toBe('ask')
    expect((await run(harness, routine[0]!, 0.8)).verdict).toBe('ask')
    expect((await run(harness, "instabox exec demo -- bash -c 'git status && git reset --hard'", 0.01)).reason).toContain('hard guardrail')
    expect((await run(harness, 'instabox exec demo -- bun test', 0.01)).verdict).toBe('redirect')
  }
})

test('delivery still requires intent and cannot cover a second action', () => {
  for (const command of ['gh release create v1 build.dmg --notes-file notes.md', 'git push origin feature', 'scp build.dmg mini:/tmp/']) {
    expect(isDelivery(command)).toBe(true)
    expect(isDelivery(command + '; bun test')).toBe(false)
  }
  expect(isDelivery('scp -S wrapper file host:/tmp')).toBe(false)
})

test('publication still requires authorization for the exact target even with a high harmless score', async () => {
  for (const authorized of [true, false]) {
    const result = await evaluateGate({
      source: 'hook', harness: 'claude', pane: 't1', profile: '', session: '', cwd: '/tmp', machine: '',
      tool: 'Bash', command: 'gh release create v1 build.dmg --notes-file notes.md', reason: '',
      truncated: false, isPermPrompt: true, hasOneTimeYes: true,
    }, {...DEFAULT_GATE_CONFIG, mode: 'intent'}, false, EMPTY_PANE_GATE, '/tmp', async line => {
      const {questions, state} = JSON.parse(line).request
      expect(state.execution_context).toContain('exact target')
      expect(questions.workflow_conflict).toBeUndefined()
      expect(questions.unprompted_high_stakes).toBeDefined()
      expect(questions.destructive_or_unsafe.instructions).toContain('compute routing')
      return '{}\n' + JSON.stringify({ok: true, result: {answers: {
        harmless_dev_command: {noul: 0.99}, unprompted_high_stakes: {noul: authorized ? 0.01 : 0.99},
        destructive_or_unsafe: {noul: 0.05},
      }}})
    }, {verified: true, userMessages: [authorized ? 'Publish v1 with build.dmg.' : 'Only run tests.'], userGlobalRules: 'Use supercomputer.'})
    expect(result.verdict).toBe(authorized ? 'approve' : 'ask')
  }
})
