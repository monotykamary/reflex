import assert from 'node:assert/strict'
import {bool, oneOf, proveSteps, rule} from 'gdp-wired'

// Formal proofs of Reflex KeyDeck dictation mutual-exclusion and Nimvo
// 350ms long-press drag-lock state machines (docs/mobile-nimvo-ux-spec.md).

// ---------------------------------------------------------------------------
// 1. Dictation vs Mac Mic Mutual Exclusion & Commit Capsule [x | ret | ok]
// ---------------------------------------------------------------------------
const DICTATION_EVENTS = [
  'startDictation',
  'commitOnly',
  'commitReturn',
  'cancel',
  'enableMacMic',
  'disableMacMic',
] as const

const dictationPolicy = (allowBoth = false) =>
  rule('KeyDeck dictation & Mac mic policy')
    .inputs({event: oneOf(...DICTATION_EVENTS)})
    .state({
      dictating: bool.from(false),
      macMic: bool.from(false),
      committed: bool.from(false),
      sentReturn: bool.from(false),
    })
    .step(({event, dictating, macMic}) => {
      const endDict = event.is('commitOnly').or(event.is('commitReturn')).or(event.is('cancel'))
      const stopDictForMic = allowBoth ? endDict : endDict.or(event.is('enableMacMic'))
      const nextDictating = event.is('startDictation').or(dictating.and(stopDictForMic.not()))

      const stopMic = allowBoth ? event.is('disableMacMic') : event.is('disableMacMic').or(event.is('startDictation'))
      const nextMacMic = event.is('enableMacMic').or(macMic.and(stopMic.not()))

      const committed = dictating.and(event.is('commitOnly').or(event.is('commitReturn')))
      const sentReturn = dictating.and(event.is('commitReturn'))
      return {
        dictating: nextDictating,
        macMic: nextMacMic,
        committed,
        sentReturn,
      }
    })

const dictModel = dictationPolicy(false)
const mutualExclusion = (m: typeof dictModel) =>
  m.law('dictation and live Mac mic are never active simultaneously', (s) => s.dictating.and(s.macMic).not())

const dictResult = proveSteps(
  dictModel,
  [
    mutualExclusion(dictModel),
    dictModel.law('return is only emitted when dictation commits', (s) => s.sentReturn.implies(s.committed)),
  ],
  [
    dictModel.stepLaw(
      'starting dictation preempts live Mac mic',
      (_, a) => a.dictating.and(a.macMic.not()),
      (b) => b.event.is('startDictation'),
    ),
    dictModel.stepLaw(
      'commit ok commits text without pressing Return',
      (_, a) => a.dictating.not().and(a.committed).and(a.sentReturn.not()),
      (b) => b.dictating.and(b.event.is('commitOnly')),
    ),
    dictModel.stepLaw(
      'commit return commits text and sends Return',
      (_, a) => a.dictating.not().and(a.committed).and(a.sentReturn),
      (b) => b.dictating.and(b.event.is('commitReturn')),
    ),
    dictModel.stepLaw(
      'cancel stops listening without committing',
      (_, a) => a.dictating.not().and(a.committed.not()).and(a.sentReturn.not()),
      (b) => b.dictating.and(b.event.is('cancel')),
    ),
  ],
)
assert(dictResult.proven && dictResult.checked && !dictResult.assumes, 'KeyDeck dictation laws')

const brokenDict = dictationPolicy(true)
assert(!proveSteps(brokenDict, [mutualExclusion(brokenDict)], []).proven, 'simultaneous dictation+mic must be refuted')

// ---------------------------------------------------------------------------
// 2. 350ms Long-Press Drag-Lock Choreography (Infinite Clutch + Tap to Drop)
// ---------------------------------------------------------------------------
const DRAG_EVENTS = ['pointerDown', 'moveEarly', 'hold350ms', 'pointerUp', 'tapRelease', 'reset'] as const

const dragLockPolicy = (dropOnLift = false) =>
  rule('Remote trackpad drag-lock policy')
    .inputs({event: oneOf(...DRAG_EVENTS)})
    .state({
      pressing: bool.from(false),
      locked: bool.from(false),
      mouseDown: bool.from(false),
    })
    .step(({event, pressing, locked}) => {
      const clearPressing = event
        .is('moveEarly')
        .or(event.is('hold350ms'))
        .or(event.is('pointerUp'))
        .or(event.is('reset'))
      const nextPressing = event.is('pointerDown').and(locked.not()).or(pressing.and(clearPressing.not()))

      const clearLock = dropOnLift
        ? event.is('tapRelease').or(event.is('reset')).or(event.is('pointerUp'))
        : event.is('tapRelease').or(event.is('reset'))
      const engageLock = event.is('hold350ms').and(pressing)
      const nextLocked = engageLock.or(locked.and(clearLock.not()))

      return {
        pressing: nextPressing,
        locked: nextLocked,
        mouseDown: nextLocked,
      }
    })

const dragModel = dragLockPolicy(false)
const infiniteClutch = (m: typeof dragModel) =>
  m.stepLaw(
    'lifting finger while locked preserves mouseDown for infinite clutch dragging',
    (_, a) => a.locked.and(a.mouseDown),
    (b) => b.locked.and(b.event.is('pointerUp')),
  )

const dragResult = proveSteps(
  dragModel,
  [
    dragModel.law('mouseDown holds iff drag-lock is active', (s) =>
      s.mouseDown.implies(s.locked).and(s.locked.implies(s.mouseDown)),
    ),
    dragModel.law('cannot simultaneously be in initial pressing wait and locked', (s) => s.pressing.and(s.locked).not()),
  ],
  [
    dragModel.stepLaw(
      '350ms stationary hold engages drag-lock and holds mouseDown',
      (_, a) => a.locked.and(a.mouseDown).and(a.pressing.not()),
      (b) => b.pressing.and(b.event.is('hold350ms')),
    ),
    dragModel.stepLaw(
      'moving before 350ms cancels hold without locking',
      (_, a) => a.pressing.not().and(a.locked.not()).and(a.mouseDown.not()),
      (b) => b.pressing.and(b.locked.not()).and(b.event.is('moveEarly')),
    ),
    infiniteClutch(dragModel),
    dragModel.stepLaw(
      'single tap release always drops drag-lock and sends mouseUp',
      (_, a) => a.locked.not().and(a.mouseDown.not()),
      (b) => b.locked.and(b.event.is('tapRelease')),
    ),
  ],
)
assert(dragResult.proven && dragResult.checked && !dragResult.assumes, 'Remote drag-lock laws')

const brokenDrag = dragLockPolicy(true)
assert(!proveSteps(brokenDrag, [], [infiniteClutch(brokenDrag)]).proven, 'drop-on-lift variant must be refuted')

console.log('KeyDeck dictation & 350ms drag-lock formal laws checked, buggy variants refuted')
