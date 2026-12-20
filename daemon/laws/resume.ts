import {ownership, resumePolicy} from '../src/resume.ts'
import type {Entry} from './kit.ts'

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
