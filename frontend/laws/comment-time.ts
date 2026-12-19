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
      const focus = event.is('focus')
      const scrub = event.is('scrub').and(pinned)
      const reset = event.is('empty').or(fault === 'stale' ? event.is('empty') : event.is('sent'))
      const clear = fault === 'loseDraft' ? reset.or(event.is('leave')) : reset
      const restore = focus.and(fault === 'zero' ? pinned.and(ms.gt(0)) : pinned)
      const capture = fault === 'recapture' ? focus : focus.and(restore.not())
      const write = fault === 'ignoreScrub' ? capture : capture.or(scrub)
      return {
        pinned: clear.not().and(focus.or(pinned)),
        ms: when(clear, 0, when(fault === 'drift' ? write.or(event.is('playback')) : write, cursor, ms)),
        pause: focus.or(fault === 'pauseOrdinary' ? event.is('scrub') : scrub),
        seek: fault === 'noSeek' ? focus.and(focus.not()) : restore,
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
