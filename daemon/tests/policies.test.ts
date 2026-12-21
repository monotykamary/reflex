import {expect, test} from 'bun:test'
import * as rust from '../src/policies.ts'
import {sourceHash} from '../policies/embed.ts'
import {sourceHash as embedded} from '../src/policies.generated.ts'
import {gate, MODES} from '../laws/gate-decision.ts'
import * as models from '../laws/gate-models.ts'
import {timelineTier, timelineOrder, imageBatch} from '../laws/feed-models.ts'
import {ownership} from '../laws/resume.ts'
import {admission} from '../src/cua-policy.ts'

test('embedded policy module corresponds to current Rust sources', () => {
  expect(embedded).toBe(sourceHash())
})

test('all permission outcomes agree across every mode and predicate combination', () => {
  const reference = gate.compiled()
  const flags = ['away', 'shadow', 'vetoed', 'hardNever', 'truncated', 'isPermPrompt', 'hasOneTimeYes',
    'unrestricted', 'jevOk', 'permOk', 'harmlessOk', 'catastrophicSafe', 'catastrophicHard',
    'judgmentSafe', 'judgmentDeferOk', 'underCap', 'sameCmd'] as const
  for (const mode of MODES) {
    const i = {mode} as Parameters<typeof rust.runGate>[0]
    for (let bits = 0; bits < 2 ** flags.length; bits++) {
      for (let bit = 0; bit < flags.length; bit++) i[flags[bit]!] = !!(bits & (1 << bit))
      const a = reference(i), b = rust.runGate(i)
      if (a.approve !== b.approve || a.rejectHard !== b.rejectHard || a.ask !== b.ask || a.defer !== b.defer)
        throw Error(JSON.stringify({i, a, b}))
    }
  }
})

test('all menu, hook and timeline predicates agree exhaustively', () => {
  for (const comparison of [
    models.promptVisibility.compare(rust.showPrompt),
    models.agyDiff.compare(rust.inspectAgyDiff),
    models.agyReview.compare(rust.reviewAgy),
    models.claudeAnswer.compare(rust.decideClaudeAnswer),
    models.remoteBridgePolicy.compare(rust.canBridgeRemoteMachine),
    models.remoteHookPolicy.compare(rust.canAcceptRemoteHook),
    timelineTier.compare(rust.classifyPost),
  ]) {
    expect(comparison.failure).toBeUndefined()
    expect(comparison.exhaustive).toBeTrue()
  }
})

test('numeric comparisons preserve ties, limits and full-width timestamps', () => {
  const order = timelineOrder.compiled(), batch = imageBatch.compiled(), admit = admission.compiled()
  for (const at of [0, 1, 2 ** 32, 1797869207763]) for (const bt of [at, at + 1, Math.max(0, at - 1)]) {
    for (const a of [false, true]) for (const b of [false, true]) {
      const ref = order({a,b,at,bt})
      expect(rust.comparePosts({priority: a, updatedAt: at}, {priority: b, updatedAt: bt})).toBe(Number(ref.after) - Number(ref.before))
      const input = {requested: at, verified: bt, sameTarget: a}
      expect(rust.decideBatch(input)).toEqual(batch(input))
      for (const read of [false, true]) {
        const i = {approved: a, observing: b, read, used: at, limit: bt}
        expect(rust.admit(i)).toEqual(admit(i))
      }
    }
  }
})

test('resume state agrees on all four-step traces', () => {
  const machine = ownership.compiled(), params = ownership.encodeParams({})
  for (let trace = 0; trace < 4096; trace++) {
    const step = rust.newClaim()
    let state = machine.init(params)
    for (let n = 0; n < 4; n++) {
      const x = trace >> (3 * n)
      const request = !!(x & 1), connected = !!(x & 2), live = !!(x & 4)
      state = machine.step(params, state, ownership.encodeInput({request, connected, live}))
      const {claim, launch} = ownership.decode(state)
      expect(step(request, connected, live)).toEqual({claim: Number(claim), launch: Number(launch)})
    }
  }
})
