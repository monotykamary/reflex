import {bool, fun, nat, rule, when} from 'gdp-wired'
import {keepQuic, echoReserve, repairAllowed, sideRoute, sidePressure, paintBlocked, deferSpinner, bypassParser, preferBytes, schedulePaint, syncStart} from '../src/stream-policy.ts'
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

const motionRule = (stall = false) => fun('spinner delivery')
  .inputs({cosmetic: bool, outstanding: bool, replay: bool, final: bool})
  .returns(({cosmetic,outstanding,replay,final}) => ({
    hold: stall ? outstanding : cosmetic.and(outstanding).and(replay.or(final).not())
  }))
const motion = motionRule()
const urgent = (r: typeof motion) => r.law('input, replay and final output bypass animation waits',
  ({cosmetic,replay,final}) => [cosmetic.not().or(replay).or(final)], ({hold}) => hold.not())

const pressureRule = (ignoreDrain = false) => fun('observer pressure')
  .inputs({outstanding: bool, full: bool, slow: bool, buffered: bool, overBudget: bool})
  .returns(({outstanding,full,slow,buffered,overBudget}) => ({
    blocked: outstanding.and(full.or(slow).or(overBudget).or(ignoreDrain ? full : buffered))
  }))
const pressure = pressureRule()
const drain = (p: typeof pressure) => p.law('wait for drain behind buffered paints',
  ({outstanding,buffered}) => [outstanding,buffered], ({blocked}) => blocked)

const routing = (cross = false) => fun('side delivery')
  .inputs({bound: bool, primaryPending: bool, sidePending: bool, priority: bool})
  .returns(({bound, primaryPending, sidePending, priority}) => ({
    side: bound.and(cross ? bound : primaryPending.not()).and(sidePending.or(priority.not()))
  }))
const lane = routing()
const ordered = (r: typeof lane) => r.law('primary dependencies cannot cross sockets',
  ({primaryPending}) => [primaryPending], ({side}) => side.not())

const budgetRule = (ignore = false) => fun('side window')
  .inputs({outstanding: bool, fast: bool, aged: bool, large: bool, full: bool, priority: bool, buffered: bool})
  .returns(({outstanding,fast,aged,large,full,priority,buffered}) => ({
    pause: outstanding.and(fast.not().or(aged).or(ignore ? full : large).or(full).or(priority).or(buffered))
  }))
const budget = budgetRule()
const capped = (r: typeof budget) => r.law('stop at the shared byte limit',
  ({outstanding,large}) => [outstanding,large], ({pause}) => pause)

const repairRule = (unsafe = false) => fun('row repair')
  .inputs({negotiated: bool, pending: bool, covered: bool, wrapped: bool})
  .returns(({negotiated,pending,covered,wrapped}) => ({
    repair: negotiated.and(pending).and(unsafe ? pending : covered).and(wrapped.not())
  }))
const repair = repairRule()
const complete = (r: typeof repair) => r.law('unknown intermediate rows require a full snapshot',
  ({covered}) => [covered.not()], ({repair}) => repair.not())

const reserveRule = (stale = false) => fun('interactive reserve')
  .inputs({fresh: bool, interactive: bool, one: bool, side: bool})
  .returns(({fresh,interactive,one,side}) => ({
    reserve: interactive.and(stale ? interactive : fresh).and(one).and(side.not())
  }))
const slot = reserveRule()
const freshOnly = (r: typeof slot) => r.law('pre-input grid cannot consume echo reserve',
  ({fresh}) => [fresh.not()], ({reserve}) => reserve.not())

const retryRule = (forever = false) => fun('QUIC recovery')
  .inputs({datagrams: bool, connected: bool, buffered: bool, exhausted: bool})
  .returns(({datagrams,connected,buffered,exhausted}) => ({
    keep: datagrams.and(connected).and(buffered.not()).and(forever ? connected : exhausted.not())
  }))
const retry = retryRule()
const finite = (r: typeof retry) => r.law('repeated losses retire the side lane',
  ({exhausted}) => [exhausted], ({keep}) => keep.not())

export const entries: Entry[] = [
  {area, decisions: [finite(retry),
    retry.law('only a writable datagram lane can survive repair', ({datagrams,connected,buffered}) =>
      [datagrams.not().or(connected.not()).or(buffered)], ({keep}) => keep.not()),
    retry.law('isolated loss permits another attempt', ({datagrams,connected,buffered,exhausted}) =>
      [datagrams,connected,buffered.not(),exhausted.not()], ({keep}) => keep)],
    broken: [{what: 'retry forever on a dead link', decision: finite(retryRule(true))}],
    held: [{against: 'keepQuic', exhaustive: true, run: () =>
      retry.compare(s => keepQuic(s.datagrams,s.connected,s.buffered,s.exhausted))}]},
  {area, decisions: [ordered(lane),
    lane.law('only bound observers can use the side socket', ({bound}) => [bound.not()], ({side}) => side.not()),
    lane.law('a side chain stays together', ({bound,primaryPending,sidePending}) =>
      [bound,primaryPending.not(),sidePending], ({side}) => side),
    lane.law('new interactive chain starts on primary', ({priority,sidePending}) =>
      [priority,sidePending.not()], ({side}) => side.not())],
    broken: [{what: 'route across primary dependencies', decision: ordered(routing(true))}],
    held: [{against: 'sideRoute', exhaustive: true, run: () =>
      lane.compare(s => sideRoute(s.bound,s.primaryPending,s.sidePending,s.priority))}]},
  {area, decisions: [capped(budget),
    budget.law('first paint starts immediately', ({outstanding}) => [outstanding.not()], ({pause}) => pause.not()),
    budget.law('cold, aging, full, interactive and buffered chains must wait',
      ({outstanding,fast,aged,full,priority,buffered}) =>
        [outstanding,fast.not().or(aged).or(full).or(priority).or(buffered)], ({pause}) => pause)],
    broken: [{what: 'ignore shared byte budget', decision: capped(budgetRule(true))}],
    held: [{against: 'sidePressure', exhaustive: true, run: () =>
      budget.compare(s => sidePressure(s.outstanding,s.fast,s.aged,s.large,s.full,s.priority,s.buffered))}]},
  {area, decisions: [complete(repair),
    repair.law('unnegotiated or wrapped grids require a snapshot', ({negotiated,wrapped,pending}) =>
      [negotiated.not().or(wrapped).or(pending.not())], ({repair}) => repair.not()),
    repair.law('use complete unwrapped coverage', ({negotiated,pending,covered,wrapped}) =>
      [negotiated,pending,covered,wrapped.not()], ({repair}) => repair)],
    broken: [{what: 'repair incomplete row history', decision: complete(repairRule(true))}],
    held: [{against: 'repairAllowed', exhaustive: true, run: () =>
      repair.compare(s => repairAllowed(s.negotiated,s.pending,s.covered,s.wrapped))}]},
  {area, decisions: [freshOnly(slot),
    slot.law('only one outstanding primary paint qualifies', ({interactive,one,side}) =>
      [interactive.not().or(one.not()).or(side)], ({reserve}) => reserve.not())],
    broken: [{what: 'spend reserve on stale grid', decision: freshOnly(reserveRule(true))}],
    held: [{against: 'echoReserve', exhaustive: true, run: () =>
      slot.compare(s => echoReserve(s.fresh,s.interactive,s.one,s.side))}]},
  {area, decisions: [drain(pressure),
    pressure.law('first paint can start', ({outstanding}) => [outstanding.not()], ({blocked}) => blocked.not()),
    pressure.law('bound slow and oversized chains', ({outstanding,slow,full,overBudget}) =>
      [outstanding,slow.or(full).or(overBudget)], ({blocked}) => blocked)],
    broken: [{what: 'ignore socket pressure', decision: drain(pressureRule(true))}],
    held: [{against: 'paintBlocked', exhaustive: true, run: () =>
      pressure.compare(s => paintBlocked(s.outstanding,s.full,s.slow,s.buffered,s.overBudget))}]},
  {area, decisions: [urgent(motion),
    motion.law('never wait on ordinary updates or an empty window',
      ({cosmetic,outstanding}) => [cosmetic.and(outstanding).not()], ({hold}) => hold.not()),
    motion.law('do not pile up cosmetic frames',
      ({cosmetic,outstanding,replay,final}) =>
        [cosmetic,outstanding,replay.not(),final.not()], ({hold}) => hold)],
    broken: [{what: 'queue an input echo behind an outstanding animation', decision: urgent(motionRule(true))}],
    held: [{against: 'deferSpinner', exhaustive: true, run: () =>
      motion.compare(s => deferSpinner(s.cosmetic,s.outstanding,s.replay,s.final))}]},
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
