import assert from 'node:assert/strict'
import {proveSteps} from 'gdp-wired'
import {continuation, policy} from './echo-continuation.ts'

const options = {from: 'any', search: false} as const
const {rule, stepLaws} = continuation
const result = proveSteps(rule, [], stepLaws, options)
assert(result.proven && result.checked && !result.assumes, JSON.stringify(result))
const replay = rule.crossCheck([], stepLaws)
assert(replay.checked > 0)
console.log(stepLaws.length, 'echo continuation laws checked,', replay.checked, 'cross-checks')
for (const fault of ['drop', 'unsafe', 'overrun'] as const) {
  const broken = policy(fault)
  const rejected = proveSteps(broken.rule, [], broken.stepLaws, options)
  assert(!rejected.proven && rejected.stuck === 'sat', fault + ': ' + JSON.stringify(rejected))
}
