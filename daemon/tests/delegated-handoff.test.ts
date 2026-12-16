import {expect, test} from 'bun:test'
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parentAssignment, recentParentUpdates, type FeedPost} from '../src/feed-runtime.ts'
import {draftReceipt} from '../src/context.ts'
import {handoffFacts} from '../src/gate-scope.ts'

const child = {pane: 't2', parent: 't1', name: 'child', created: '10', kind: 'claude', profile: 'work',
  cwd: '/w', session: 'child', finished: false, cancelled: false}
const post = {at: 12, source: 'explicit', authorPane: 't1', authorSession: 'root', cwd: '/w',
  childPane: 't2', machine: '', kind: 'update', status: 'open', title: 'Next batch', replies: [],
  body: 'Research is done. Next, a different task: read documents/handoff/next.md and do it.'} as unknown as FeedPost

test('current parent assignment survives proof addenda but not holds or pane reuse', () => {
  const resolve = (...posts: FeedPost[]) => parentAssignment(posts, child, 'root')
  expect(resolve(post)?.path).toBe('documents/handoff/next.md')
  const extra = {...post, title: 'Proof policy', body: 'Read the guide and apply it to every PR.'}
  expect(resolve(extra, post)?.constraints).toHaveLength(1)
  expect(resolve({...extra, body: 'Wait for approval.'}, post)).toBeUndefined()
  for (const patch of [{authorSession: 'other'}, {at: 9}, {cwd: '/other'}, {authorPane: 'peer'},
    {childPane: 'other'}, {body: 'Read documents/handoff/../other.md and do it.'}, {title: 'Do not publish'}])
    expect(resolve({...post, ...patch})).toBeUndefined()
  expect(parentAssignment([post], {...child, cancelled: true}, 'root')).toBeUndefined()
})

test('queued assignment waits for reports from this child session to its own parent', () => {
  const queued = {...post, body: 'When JOB-11 and 12 are reported, continue with documents/handoff/next.md.'}
  const report = {...post, authorPane: 't2', authorSession: 'child', parentPane: 't1', at: 13, title: 'JOB-11 done'}
  const second = {...report, title: 'JOB-12 done'}
  for (const patch of [{authorSession: 'other'}, {at: 11}, {parentPane: 'peer'}, {title: 'JOB-120 done'}])
    expect(parentAssignment([{...second, ...patch}, report, queued], child, 'root')).toBeUndefined()
  expect(parentAssignment([second, report, queued], child, 'root')?.path).toBe('documents/handoff/next.md')
})

test('proof evidence requires matching draft query, ticket, repo, body and PR number', async () => {
  const query = 'cd /tmp && nice -n 19 gh pr list -R org/site --head feat/job-24-card --json number,isDraft,url'
  const result = '[{"number":82,"isDraft":true,"url":"https://github.com/org/site/pull/82"}]'
  expect(draftReceipt(query, result.replace('true', 'false'))).toBeUndefined()
  expect(draftReceipt(query + '; echo other', result)).toBeUndefined()
  expect(draftReceipt(query, result.replace('/82', '/83'))).toBeUndefined()
  const receipt = draftReceipt(query, result)!
  expect(receipt.ticket).toBe('JOB-24')
  const root = mkdtempSync(join(tmpdir(), 'rx-proof-'))
  try {
    mkdirSync(join(root, 'handoff'))
    const file = join(root, 'handoff/frames.md')
    const body = '## Frames\nBefore | After\n' + '<img width="42" alt="example" src="https://github.com/user-attachments/assets/abc-def">'.repeat(2)
    const brief = '- JOB-24 change card\n- JOB-25 stop for approval\n- One draft PR per ticket in org/site\n- Proofs on every PR: frames'
    writeFileSync(join(root, 'handoff/task.md'), brief)
    writeFileSync(file, body)
    const cmd = 'gh pr comment 82 -R org/site --body-file ' + file
    const facts = async (command = cmd, r = receipt) => (await handoffFacts(root, ['Read handoff/task.md and do it.'], command, [r])).join(' ')
    expect(await facts()).toContain('draft org/site#82 for JOB-24')
    expect(await facts()).toContain('Hold implementation pending approval: JOB-25')
    for (const altered of [cmd.replace('82 ', '83 '), cmd.replace('org/site', 'other/site'), cmd + '; git push'])
      expect(await facts(altered)).not.toContain('draft org/site#')
    expect(await facts(cmd, {...receipt, ticket: 'JOB-25'})).not.toContain('draft org/site#')
    writeFileSync(file, body + '@someone')
    expect(await facts()).not.toContain('draft org/site#')
  } finally { rmSync(root, {recursive: true, force: true}) }
})

test('bounded retries carry the current parent conditions and matching session metrics only', async () => {
  const {parentLimits} = await import('../src/feed-runtime.ts')
  const {evaluateGate, DEFAULT_GATE_CONFIG} = await import('../src/gate.ts')
  const {EMPTY_PANE_GATE} = await import('../src/gate-policy.ts')
  const update = {...post, title: 'One probe', body: 'Pass below 2. If drift fails, one more seed. Cap: 2. No upscale.'}
  for (const patch of [{authorSession:'different'}, {status:'resolved' as const}, {at:5}, {supersededBy:'new'},
    {cwd:'/wrong'}, {body:'Stop work.'}, {body:'retry' + 'x'.repeat(2500)}]) {
    expect(parentLimits([{...update,...patch},update],child,'root')).toBeUndefined()
  }
  const home = mkdtempSync(join(tmpdir(), 'gate-retry-'))
  try {
    const transcriptPath = join(home,'child.jsonl')
    const row = (content:unknown, at=15) => JSON.stringify({type:'user', timestamp:new Date(at).toISOString(),message:{role:'user',content}})
    const report = (file:string) => [{type:'tool_result',content:'resolution\n' + JSON.stringify({video:file, drift_pct:33.92, secret_score:123, note:'PRIVATE'})}]
    const history = [row('Read documents/handoff/task.md and do it. Report with reflex post --for parent'),
      row('<hc from="t1 parent">New post in the feed: one probe only.</hc>'),
      row(report('old.mp4'),11),row(report('probe.mp4')),row([{type:'tool_result',content:'z'.repeat(530000)}])]
    for (const newer of [false,true]) {
      writeFileSync(transcriptPath,[...history, ...(newer ? [row('Stop here.')] : [])].join('\n'))
      let checked = false
      await evaluateGate({source:'hook', harness:'claude', pane:'t2',profile:'work',session:'child',cwd:home,machine:'',
        transcriptPath,tool:'Bash',command:'runner render probe2',reason:'Second seed',truncated:false,isPermPrompt:true,hasOneTimeYes:true},
        {...DEFAULT_GATE_CONFIG,mode:'intent'},false,EMPTY_PANE_GATE,home,async line=>{
          const {state,questions} = JSON.parse(line).request
          if (questions.external_commitment) { expect(state.parent_limits).toBeUndefined(); return '{}' }
          expect(state.parent_limits?.body).toBe(newer ? undefined : update.body)
          expect(state.reported_metrics).toEqual(newer ? undefined : [{at:15,file:'probe.mp4',values:{drift_pct:33.92}}])
          expect(line).not.toContain('PRIVATE')
          if (!newer) expect(questions.violates_restriction.instructions).toContain('missing evidence')
          checked = true
          return '{}'
        },undefined,undefined,()=>parentLimits([update],child,'root'))
      expect(checked).toBe(true)
    }
  } finally { rmSync(home,{recursive:true,force:true}) }
})

test('only direct current parent updates carry bounded processing conditions', () => {
  const cap = {...post, body: 'Stop above $0.25 per job.'}
  const next = {...post, at: 13, body: 'Use the selected frames.'}
  expect(recentParentUpdates([next, cap], child, 'root')?.updates.map(u => u.body)).toEqual([cap.body, next.body])
  for (const patch of [{authorSession:'reused'}, {machine:'elsewhere'}, {cwd:'/other'}, {status:'closed' as const},
    {body:'a'.repeat(2401)}]) {
    expect(recentParentUpdates([{...next, ...patch} as FeedPost, cap], child, 'root')).toBeUndefined()
  }
})
