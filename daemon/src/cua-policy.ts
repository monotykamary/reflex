import {bool, fun, nat} from 'gdp-wired'

// Workflow CLI and reference model for the daemon's Rust decision. A call in a batch
// consumes the driver's own budget. Host calls consume the CLI's counter.
export function makeAdmission(unsafe = false) {
  return fun('Reflex desktop admission')
    .inputs({approved: bool, observing: bool, read: bool, used: nat, limit: nat})
    .returns(({approved, observing, read, used, limit}) => ({
      allow: unsafe ? approved : approved.and(observing.not().or(read)).and(used.lt(limit)),
    }))
}

export const admission = makeAdmission()
export const admit = admission.compiled()
export function admissionLaws(rule = admission) {
  return [
    rule.law('approval is required', ({approved}) => [approved.not()], ({allow}) => allow.not()),
    rule.law('viewers cannot act', ({observing, read}) => [observing, read.not()], ({allow}) => allow.not()),
    rule.law('exhausted budgets block dispatch', ({used, limit}) => [used.atLeast(limit)], ({allow}) => allow.not()),
  ]
}
