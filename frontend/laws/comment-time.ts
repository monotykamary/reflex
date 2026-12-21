import {comment} from './ui.generated.ts'
import {bool, nat, oneOf, rule, when} from 'gdp-wired'

// One instance per (post, slide). The clock is in whole milliseconds. Pausing
// and seeking are commands for this event, never inferred from clock ticks.
export const events = ['focus', 'scrub', 'leave', 'playback', 'failed', 'empty', 'sent'] as const
export const faults = ['recapture', 'drift', 'ignoreScrub', 'loseDraft', 'noSeek', 'zero', 'stale', 'pauseOrdinary'] as const
export function policy(fault?: typeof faults[number]) {
  return rule('CommentTime')
    .inputs({event: oneOf(...events), cursor: nat})
    .state({pinned: bool.from(false), ms: 0, pause: bool.from(false), seek: bool.from(false)})
    .step(({pinned, ms, event, cursor}) => {
      // Lift the native transition table into symbolic expressions. The
      // multi-step proofs below cover arbitrary timestamps and event sequences.
      type Row = typeof comment[keyof typeof comment][number]
      function matches(test: (row: Row) => boolean) {
        let result = pinned.and(pinned.not())
        for (const e of events) {
          const [off, on] = comment[e].map(test)
          if (off || on) result = result.or(off && on ? event.is(e) : event.is(e).and(on ? pinned : pinned.not()))
        }
        return result
      }
      const focus = event.is('focus')
      const scrub = event.is('scrub')
      const reset = matches(row => row.write === 'zero')
      const capture = matches(row => row.write === 'cursor')
      const seek = matches(row => row.seek)
      const pause = matches(row => row.pause)
      const pin = matches(row => row.pin)
      const clear = fault === 'stale' ? reset.and(event.is('sent').not()) : reset
      const write = fault === 'ignoreScrub' ? capture.and(scrub.not()) :
        fault === 'recapture' ? capture.or(focus) :
        fault === 'drift' ? capture.or(event.is('playback')) : capture
      return {
        pinned: fault === 'loseDraft' ? pin.and(event.is('leave').not()) : pin,
        ms: when(clear, 0, when(write, cursor, ms)),
        pause: fault === 'pauseOrdinary' ? pause.or(scrub) : pause,
        seek: fault === 'noSeek' ? seek.and(seek.not()) : fault === 'zero' ? seek.and(ms.gt(0)) : seek,
      }
    })
}

export function claims(m: ReturnType<typeof policy>) {
  return [
    m.stepLaw('focus always pauses and pins', (_, a) => a.pause.and(a.pinned), b => b.event.is('focus')),
    m.stepLaw('first focus captures even zero without a seek', (b, a) => a.ms.eq(b.cursor).and(a.seek.not()),
      b => b.event.is('focus').and(b.pinned.not())),
    m.stepLaw('refocusing seeks to the saved time', (b, a) => a.seek.and(a.ms.eq(b.ms)),
      b => b.event.is('focus').and(b.pinned)),
    m.stepLaw('a draft scrub pauses and replaces its time', (b, a) => a.pinned.and(a.pause).and(a.ms.eq(b.cursor)),
      b => b.event.is('scrub').and(b.pinned)),
    m.stepLaw('scrubbing without a draft leaves playback alone', (_, a) => a.pinned.not().and(a.pause.not()),
      b => b.event.is('scrub').and(b.pinned.not())),
    m.stepLaw('only returning to a draft issues a seek', (b, a) => a.seek.implies(b.pinned.and(b.event.is('focus')))),
    m.stepLaw('playback, blur and failed sends cannot change a draft', (b, a) =>
      a.ms.eq(b.ms).and(a.pinned.implies(b.pinned)).and(b.pinned.implies(a.pinned)).and(a.pause.not()),
      b => b.event.is('playback').or(b.event.is('leave')).or(b.event.is('failed'))),
    m.stepLaw('discard and success clear all state', (_, a) => a.ms.eq(0).and(a.pinned.not()).and(a.seek.not()).and(a.pause.not()),
      b => b.event.is('empty').or(b.event.is('sent'))),
    m.stepsLaw('leave, watch and return restores the initial capture', 4,
      (b, a) => a.seek.and(a.pause).and(a.ms.eq(b.cursor)),
      (b, j) => j === 0 ? b.event.is('focus').and(b.pinned.not()) :
        b.event.is((['focus','leave','playback','focus'] as const)[j])),
    m.stepsLaw('the last of two scrubs wins through playback and a failed send', 6,
      (_, a, inputs) => a.seek.and(a.pause).and(a.ms.eq(inputs[2].cursor)),
      (b, j) => b.event.is((['focus','scrub','scrub','playback','failed','focus'] as const)[j])),
    m.stepsLaw('a new draft never inherits the previous comment', 2, (_, a, [, next]) =>
      a.pinned.and(a.seek.not()).and(a.ms.eq(next.cursor)),
      (b, j) => j === 0 ? b.event.is('sent').or(b.event.is('empty')) : b.event.is('focus')),
  ]
}
const model = policy()
export const commentTime = {rule: model, laws: [], stepLaws: claims(model)}
