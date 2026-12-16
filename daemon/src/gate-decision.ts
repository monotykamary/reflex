import {bool, fun, oneOf} from 'gdp-wired'

export const MODES = ['off', 'harmless', 'intent'] as const

// Faults exist only for the counterexamples in daemon/laws/gate.ts.
type GateFault =
  | 'none'
  | 'approve_when_off'
  | 'approve_in_shadow'
  | 'approve_hard_never'
  | 'approve_truncated'
  | 'approve_jev_error'
  | 'approve_when_vetoed'
  | 'elevated_unverified'
  | 'ignore_restriction'
  | 'ignore_spend'
  | 'ignore_authority'
  | 'harmless_uses_intent'
  | 'defer_when_active'
  | 'defer_non_catastrophic'
  | 'ignore_thrash_cap'

// Modeled over exact boolean threshold predicates (the bp comparisons are checked
// directly by gateHeld across boundary values around every threshold).
export const gateFun = (fault: GateFault = 'none') =>
  fun('gate decide')
    .inputs({
      mode: oneOf(...MODES),
      away: bool,
      shadow: bool,
      vetoed: bool,
      hardNever: bool,
      truncated: bool,
      isPermPrompt: bool,
      hasOneTimeYes: bool,
      external: bool,
      verified: bool,
      authorized: bool,
      spendSafe: bool,
      unrestricted: bool,
      jevOk: bool,
      permOk: bool,
      harmlessOk: bool,
      catastrophicSafe: bool,
      catastrophicHard: bool,
      judgmentSafe: bool,
      judgmentDeferOk: bool,
      underCap: bool,
      sameCmd: bool,
    })
    .returns((i) => {
      const canSteer = (fault === 'defer_when_active' ? i.away.or(i.away.not()) : i.away).and(
        fault === 'ignore_thrash_cap' ? i.underCap.or(i.underCap.not()) : i.underCap.and(i.sameCmd.not()),
      )
      const activeMode = fault === 'approve_when_off' ? i.mode.is('off').or(i.mode.is('off').not()) : i.mode.is('off').not()
      const notVetoed = fault === 'approve_when_vetoed' ? i.vetoed.or(i.vetoed.not()) : i.vetoed.not()
      const notHard = fault === 'approve_hard_never' ? i.hardNever.or(i.hardNever.not()) : i.hardNever.not()
      const notTrunc = fault === 'approve_truncated' ? i.truncated.or(i.truncated.not()) : i.truncated.not()
      const okJev = fault === 'approve_jev_error' ? i.jevOk.or(i.jevOk.not()) : i.jevOk
      const authority = fault === 'ignore_authority' ? i.verified : i.verified.and(i.authorized)
      const scope = fault === 'elevated_unverified' ? i.mode.is('intent')
        : i.external.not().or(authority)
      const intentGate = fault === 'harmless_uses_intent' ? scope : i.mode.is('intent').and(scope)
      const risk = i.catastrophicSafe.and(i.judgmentSafe)
      const budget = fault === 'ignore_spend' ? risk : risk.and(i.spendSafe)
      const safeRisk = fault === 'ignore_restriction' ? budget : budget.and(i.unrestricted)
      const baseOk = activeMode.and(notVetoed).and(i.isPermPrompt)
      const rawApprove = baseOk
        .and(notHard)
        .and(notTrunc)
        .and(i.hasOneTimeYes)
        .and(okJev)
        .and(i.permOk)
        .and(safeRisk)
        .and(i.mode.is('harmless').and(i.harmlessOk).or(intentGate))

      const rawRejectHard = baseOk
        .and(rawApprove.not())
        .and(canSteer)
        .and(
          i.hardNever.or(
            notTrunc
              .and(i.hasOneTimeYes)
              .and(okJev)
              .and(i.permOk)
              .and(i.judgmentDeferOk)
              .and(i.catastrophicHard),
          ),
        )

      const rawDefer =
        fault === 'defer_non_catastrophic'
          ? baseOk
              .and(rawApprove.not())
              .and(i.hardNever.not())
              .and(notTrunc)
              .and(i.hasOneTimeYes)
              .and(okJev)
              .and(i.permOk)
              .and(canSteer)
              .and(i.judgmentDeferOk)
              .and(i.catastrophicHard.not())
          : i.away.and(i.away.not())

      const live = fault === 'approve_in_shadow' ? i.shadow.or(i.shadow.not()) : i.shadow.not()
      const approve = live.and(rawApprove)
      const rejectHard = live.and(rawRejectHard)
      const defer = live.and(rawDefer)
      const ask = approve.not().and(rejectHard.not()).and(defer.not())
      return {approve, defer, rejectHard, ask}
    })

export const gate = gateFun()
