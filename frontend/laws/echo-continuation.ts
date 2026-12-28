import {bool, min, nat, rule, when} from 'gdp-wired'

// Partition a FIFO of already-sent cells after a redraw. The terminal adapter
// must independently establish the echoed prefix and a safe cursor location.
export function policy(fault?: 'drop' | 'unsafe' | 'overrun') {
  const machine = rule('EchoContinuation')
    .inputs({depth: nat, matched: nat, capacity: nat, safe: bool})
    .state({confirmed: 0, paint: 0, wait: 0})
    .step(({depth, matched, capacity, safe}) => {
      const confirmed = when(matched.atMost(depth), matched, 0)
      const left = depth.minus(confirmed)
      const limit = fault === 'overrun' ? left : min(left, capacity)
      const paint = fault === 'unsafe' ? limit : when(safe, limit, 0)
      return {confirmed, paint, wait: fault === 'drop' ? 0 : left.minus(paint)}
    })
  const stepLaws = [
    machine.stepLaw('every sent cell belongs to exactly one segment', (b, a) =>
      a.confirmed.plus(a.paint).plus(a.wait).eq(b.depth)),
    machine.stepLaw('invalid prefix never advances the queue', (_, a) => a.confirmed.eq(0), b => b.matched.gt(b.depth)),
    machine.stepLaw('consume exactly the observed prefix', (b, a) => a.confirmed.eq(b.matched), b => b.matched.atMost(b.depth)),
    machine.stepLaw('no speculative paint at an unsafe cursor', (_, a) => a.paint.eq(0), b => b.safe.not()),
    machine.stepLaw('never paint through the right boundary', (b, a) => a.paint.atMost(b.capacity)),
    machine.stepLaw('waiting cells never strand usable space', (b, a) => a.wait.eq(0).or(a.paint.eq(b.capacity)), b => b.safe),
  ]
  return {rule: machine, laws: [], stepLaws}
}
export const continuation = policy()
