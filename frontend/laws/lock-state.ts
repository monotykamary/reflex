import assert from 'node:assert/strict'
import {bool, no, oneOf, proveSteps, rule} from 'gdp-wired'

// Formal proof of HostLockPolicy (Meniscus x Nimvo 1.14):
// Proves unlockSuccessReported ONLY occurs when hostConfirmedUnlock transitions hostLocked true -> false,
// refuting local optimistic unlock bugs.

const EVENTS = ['hostLockedEvent', 'requestUnlock', 'hostConfirmedUnlock', 'unlockRejected', 'tick'] as const

const hostLockPolicy = (optimisticUnlockBug = false) =>
  rule('HostLockPolicy')
    .inputs({event: oneOf(...EVENTS)})
    .state({
      hostLocked: bool.from(true),
      unlockRequested: bool.from(false),
      hostConfirmedUnlock: bool.from(false),
      unlockSuccessReported: bool.from(false),
    })
    .step(({event, hostLocked, unlockRequested}) => {
      const confirmedTransition = hostLocked.and(event.is('hostConfirmedUnlock'))
      const optimisticTransition = optimisticUnlockBug ? hostLocked.and(event.is('requestUnlock')) : no
      const unlockedNow = confirmedTransition.or(optimisticTransition)

      const nextHostLocked = event.is('hostLockedEvent').or(hostLocked.and(unlockedNow.not()))

      const clearRequest = event
        .is('hostConfirmedUnlock')
        .or(event.is('unlockRejected'))
        .or(event.is('hostLockedEvent'))
      const nextUnlockRequested = hostLocked
        .and(event.is('requestUnlock'))
        .and(optimisticTransition.not())
        .or(unlockRequested.and(clearRequest.not()))

      const nextHostConfirmedUnlock = confirmedTransition
      const nextUnlockSuccessReported = optimisticUnlockBug ? unlockedNow : confirmedTransition

      return {
        hostLocked: nextHostLocked,
        unlockRequested: nextUnlockRequested,
        hostConfirmedUnlock: nextHostConfirmedUnlock,
        unlockSuccessReported: nextUnlockSuccessReported,
      }
    })

const model = hostLockPolicy(false)

const unlockConfirmedInvariant = (m: typeof model) =>
  m.law('unlockSuccessReported implies hostConfirmedUnlock and !hostLocked', (s) =>
    s.unlockSuccessReported.implies(s.hostConfirmedUnlock.and(s.hostLocked.not())),
  )

const unlockOnlyOnConfirmedTransition = (m: typeof model) =>
  m.stepLaw(
    'unlockSuccessReported ONLY occurs when hostConfirmedUnlock transitions hostLocked true -> false',
    (b, a) =>
      a.unlockSuccessReported.implies(
        b.hostLocked.and(a.hostLocked.not()).and(a.hostConfirmedUnlock).and(b.event.is('hostConfirmedUnlock')),
      ),
  )

const result = proveSteps(
  model,
  [unlockConfirmedInvariant(model)],
  [
    unlockOnlyOnConfirmedTransition(model),
    model.stepLaw(
      'requestUnlock never optimistically clears hostLocked or reports unlock success',
      (_, a) => a.hostLocked.and(a.unlockSuccessReported.not()).and(a.hostConfirmedUnlock.not()),
      (b) => b.hostLocked.and(b.event.is('requestUnlock')),
    ),
    model.stepLaw(
      'hostConfirmedUnlock while locked transitions hostLocked true -> false and reports success',
      (_, a) => a.hostLocked.not().and(a.hostConfirmedUnlock).and(a.unlockSuccessReported),
      (b) => b.hostLocked.and(b.event.is('hostConfirmedUnlock')),
    ),
    model.stepLaw(
      'hostConfirmedUnlock while already unlocked does not falsely report unlockSuccessReported',
      (_, a) => a.unlockSuccessReported.not(),
      (b) => b.hostLocked.not().and(b.event.is('hostConfirmedUnlock')),
    ),
  ],
)
assert(result.proven && result.checked && !result.assumes, 'HostLockPolicy laws must prove cleanly')

const optimisticBug = hostLockPolicy(true)
assert(
  !proveSteps(optimisticBug, [unlockConfirmedInvariant(optimisticBug)], [unlockOnlyOnConfirmedTransition(optimisticBug)])
    .proven,
  'local optimistic unlock bug must be refuted',
)

console.log('HostLockPolicy formal laws checked, local optimistic unlock bug refuted')
