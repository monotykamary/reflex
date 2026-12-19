import assert from 'node:assert/strict'
import {proveSteps} from 'gdp-wired'
import {claims, commentTime, faults, policy} from './comment-time.ts'

const {rule, stepLaws} = commentTime
const options = {from: 'any', search: false} as const
const result = proveSteps(rule, [], stepLaws, options)
assert(result.proven && result.checked && !result.assumes, JSON.stringify(result))
const replay = rule.crossCheck([], stepLaws)
assert(replay.checked > 0)
console.log(stepLaws.length, 'comment time laws checked from arbitrary states,', replay.checked, 'cross-checks')
for (const fault of faults) {
  const broken = policy(fault)
  const rejected = proveSteps(broken, [], claims(broken), options)
  assert(!rejected.proven && rejected.stuck === 'sat', fault + ': ' + JSON.stringify(rejected))
  console.log('Refuted', fault, 'by', rejected.goal)
}
