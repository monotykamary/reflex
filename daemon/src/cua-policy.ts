import {bool, fun, nat} from 'gdp-wired'

// The broker and the workflow CLI share this decision. A call in a batch
// consumes the driver's own budget. Host calls consume the CLI's counter.
export function makeAdmission(unsafe = false) {
  return fun('Reflex desktop admission')
    .inputs({approved: bool, observing: bool, read: bool, profile: bool, needsProfile: bool, used: nat, limit: nat})
    .returns(({approved, observing, read, profile, needsProfile, used, limit}) => ({
      allow: unsafe ? approved : approved.and(observing.not().or(read)).and(needsProfile.not().or(profile)).and(used.lt(limit)),
    }))
}

export const admission = makeAdmission()
export const admit = admission.compiled()
export function admissionLaws(rule = admission) {
  return [
    rule.law('approval is required', ({approved}) => [approved.not()], ({allow}) => allow.not()),
    rule.law('viewers cannot act', ({observing, read}) => [observing, read.not()], ({allow}) => allow.not()),
    rule.law('existing profile requires grant', ({profile, needsProfile}) => [needsProfile, profile.not()], ({allow}) => allow.not()),
    rule.law('exhausted budgets block dispatch', ({used, limit}) => [used.atLeast(limit)], ({allow}) => allow.not()),
  ]
}
