import {bool, fun, nat, rule, when} from 'gdp-wired'
import {bypassParser, preferBytes, schedulePaint, syncStart} from '../src/stream-policy.ts'
import type {Entry} from './kit.ts'

const area = 'Terminal streaming'
const clock = (renew = false) => rule('synchronized redraw')
  .inputs({begin: bool, now: nat})
  .state({start: 0})
  .step(({begin, now, start}) => ({
    start: when(begin, renew ? now : when(start.eq(0), now, start), 0)
  }))
const timer = clock()
const deadlines = (r: typeof timer) => [
  r.stepLaw('a repeated begin never moves an open redraw deadline', (b,a) => a.start.eq(b.start),
    b => b.begin.and(b.start.gt(0))),
  r.stepLaw('end always releases the redraw', (_,a) => a.start.eq(0), b => b.begin.not()),
  r.stepLaw('first begin records its timestamp', (b,a) => a.start.eq(b.now), b => b.begin.and(b.start.eq(0)))
]

const route = (skip = false) => fun('ordered PTY delivery')
  .inputs({passthrough: bool, queued: bool})
  .returns(({passthrough, queued}) => ({direct: skip ? passthrough : passthrough.and(queued.not())}))
const order = (r: ReturnType<typeof route>) => r.law('direct bytes cannot pass queued writes',
  ({queued}) => [queued], ({direct}) => direct.not())
const fifo = route()

const scheduler = (overflow = false, flood = false) => fun('screen pacing')
  .inputs({ready: bool, dirty: bool, armed: bool, hidden: bool, full: bool, recovering: bool, outstanding: bool})
  .returns(({ready, dirty, armed, hidden, full, recovering, outstanding}) => {
    const eligible = ready.and(dirty).and(armed.not()).and(hidden.not())
    const active = flood ? eligible : eligible.and(recovering.and(outstanding).not())
    return {paint: overflow ? active : active.and(full.not()), watchdog: active.and(full)}
  })
const pacing = scheduler()
const bounded = (r: typeof pacing) => r.law('full window never schedules another delta',
  ({full}) => [full], ({paint}) => paint.not())

const oneProbe = (r: typeof pacing) => r.law('wait for the outstanding recovery snapshot',
  ({recovering,outstanding}) => [recovering,outstanding], ({paint,watchdog}) => paint.or(watchdog).not())

const costRule = (early = false) => fun('observer byte fallback')
  .inputs({samples: nat, input: nat, output: nat})
  .returns(({samples,input,output}) => ({
    switchToBytes: samples.atLeast(early ? 1 : 120).and(output.atLeast(input.plus(8192)))
      .and(output.plus(output).plus(output).plus(output).atLeast(input.plus(input).plus(input).plus(input).plus(input)))
  }))
const cost = costRule()
const waitForSamples = (r: typeof cost) => r.law('short bursts cannot cause a reattach',
  ({samples}) => [samples.lt(120)], ({switchToBytes}) => switchToBytes.not())

export const entries: Entry[] = [
  {area, decisions: [waitForSamples(cost),
    cost.law('avoid reattach below the replay allowance',
      ({input,output}) => [output.lt(input.plus(8192))], ({switchToBytes}) => switchToBytes.not()),
    cost.law('small relative overhead cannot cause a reattach',
      ({input,output}) => [output.plus(output).plus(output).plus(output)
        .lt(input.plus(input).plus(input).plus(input).plus(input))], ({switchToBytes}) => switchToBytes.not())],
    broken: [{what:'single frame triggers reattach',decision:waitForSamples(costRule(true))}],
    held: [{against:'preferBytes',run:() => cost.compare(({samples,input,output}) =>
      ({switchToBytes:preferBytes(samples,input,output)}), {trials:1000,bound:100000})}]},

  {area, rule: timer, from: 'any', steps: deadlines(timer),
    broken: [{what: 'nested begin renews the deadline', rule: clock(true), steps: deadlines(clock(true))}],
    held: [{against: 'syncStart', run: () => timer.compare({
      init: () => ({start: 0}),
      step: (_, s, ev) => ({start: syncStart(s.start, ev.begin, ev.now)})
    }, {trials: 500, depth: 40, bound: 5000})}]},
  {area, decisions: [order(fifo)],
    broken: [{what: 'raw shortcut during queued parsing', decision: order(route(true))}],
    held: [{against: 'bypassParser', exhaustive: true, run: () =>
      fifo.compare(({passthrough,queued}) => ({direct: bypassParser(passthrough,queued)}))}]},
  {area, decisions: [bounded(pacing), oneProbe(pacing),
    pacing.law('inactive observers schedule nothing', ({ready,dirty,armed,hidden}) =>
      [ready.not().or(dirty.not()).or(armed).or(hidden)], ({paint,watchdog}) => paint.or(watchdog).not()),
    pacing.law('blocked active observers arm recovery', ({ready,dirty,armed,hidden,full,recovering,outstanding}) =>
      [ready,dirty,armed.not(),hidden.not(),recovering.and(outstanding).not(),full], ({watchdog}) => watchdog),
    pacing.law('active observers with space schedule a paint', ({ready,dirty,armed,hidden,full,recovering,outstanding}) =>
      [ready,dirty,armed.not(),hidden.not(),recovering.and(outstanding).not(),full.not()], ({paint}) => paint)],
    broken: [{what: 'ignore the outstanding frame limit', decision: bounded(scheduler(true))},
      {what: 'send more frames behind a recovery probe', decision: oneProbe(scheduler(false,true))}],
    held: [{against: 'schedulePaint', exhaustive: true, run: () =>
      pacing.compare(s => schedulePaint(s.ready,s.dirty,s.armed,s.hidden,s.full,s.recovering,s.outstanding))}]}
]
