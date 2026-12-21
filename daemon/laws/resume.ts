import {bool, rule, when} from 'gdp-wired'
import type {Entry} from './kit.ts'

// One machine per key until the owner settles. The map entry is removed
// only after terminal.run answers (or the owner fails), allowing a retry.
export const resumePolicy = (broken = false) => rule('remote session ownership')
  .inputs({request: bool, live: bool, connected: bool})
  .state({busy: 0, claim: 0, launched: 0, launch: 0})
  .step(({request, live, connected, busy, launched}) => {
    const start = request.not().and(busy.gt(0)).and(connected).and(live.not()).and(launched.eq(0))
    return {
      busy: when(request, 1, busy),
      claim: when(broken ? request : request.and(busy.eq(0)), 1, 0),
      launched: when(start, 1, launched),
      launch: when(start, 1, 0),
    }
  })
export const ownership = resumePolicy()

const unique = (r: typeof ownership) => r.stepLaw('only the first overlapping request can claim a session',
  (b, a) => a.claim.eq(1).iff(b.request.and(b.busy.eq(0))))
const broken = resumePolicy(true)
const steps = [
  unique(ownership),
  ownership.stepLaw('a claim stays held through every await until the owner settles',
    (b, a) => b.busy.gt(0).or(b.request).implies(a.busy.gt(0))),
  ownership.stepLaw('a launch consumes the only launch right',
    (b, a) => b.launched.gt(0).or(a.launch.gt(0)).implies(a.launched.gt(0))),
  ownership.stepLaw('only a connected snapshot with no live owner may launch once',
    (b, a) => a.launch.eq(1).iff(b.request.not().and(b.busy.gt(0)).and(b.connected).and(b.live.not()).and(b.launched.eq(0)))),
]
export const entries: Entry[] = [{
  area: 'Machine resume', rule: ownership, steps, from: 'any',
  broken: [{what: 'two simultaneous callers each own the session', rule: broken, steps: [unique(broken)]}],
  held: [{against: 'compiled ownership and interpreter', run: () => ownership.crossCheck([], steps)}],
}]
