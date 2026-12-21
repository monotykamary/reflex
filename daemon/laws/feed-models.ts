import {bool, fun, nat} from 'gdp-wired'

// A thread can outlive its terminal. Whether it needs a reply is independent
// of its position in the reader's timeline.
export const timelineTier = fun('timeline priority')
  .inputs({open: bool, read: bool, snoozed: bool, actionable: bool})
  .returns(({open, read, snoozed, actionable}) => ({
    needsAnswer: open.and(actionable),
    priority: open.and(read.not()).and(snoozed.not()),
  }))

export const timelineOrder = fun('timeline order')
  .inputs({a: bool, b: bool, at: nat, bt: nat})
  .returns(({a, b, at, bt}) => {
    const same = a.iff(b)
    return {
      before: a.and(b.not()).or(same.and(bt.lt(at))),
      after: b.and(a.not()).or(same.and(at.lt(bt))),
    }
  })

export const imageBatch = fun('feed image delivery')
  .inputs({requested: nat, verified: nat, sameTarget: bool})
  .returns(({requested, verified, sameTarget}) => ({send: sameTarget.and(requested.eq(verified))}))
