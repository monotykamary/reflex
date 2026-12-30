import assert from 'node:assert/strict'
import {bool, oneOf, proveSteps, rule} from 'gdp-wired'

// Formal proof of ContextGridPolicy (Meniscus x Nimvo 1.14):
// Models frontmost-app context visibility, command grid lifecycle, focus generation validation,
// and host lock / disconnect / read-only gating.

const EVENTS = [
  'hostLock',
  'hostUnlock',
  'disconnect',
  'reconnect',
  'setReadOnly',
  'clearReadOnly',
  'focusAppValid',
  'focusAppCleared',
  'focusGenMismatch',
  'openGrid',
  'closeGrid',
  'dispatchCommand',
] as const

type Fault = 'visibleWhenLocked' | 'gridOpenWhenBlocked' | 'dispatchWithoutFocusGen'

const contextGridPolicy = (fault?: Fault) =>
  rule('ContextGridPolicy')
    .inputs({event: oneOf(...EVENTS)})
    .state({
      hostLocked: bool.from(false),
      disconnected: bool.from(false),
      readOnly: bool.from(false),
      focusGenMatch: bool.from(false),
      contextAppVisible: bool.from(false),
      commandGridOpen: bool.from(false),
      dispatched: bool.from(false),
    })
    .step(({event, hostLocked, disconnected, readOnly, focusGenMatch, contextAppVisible, commandGridOpen}) => {
      const nextHostLocked = event.is('hostLock').or(hostLocked.and(event.is('hostUnlock').not()))
      const nextDisconnected = event.is('disconnect').or(disconnected.and(event.is('reconnect').not()))
      const nextReadOnly = event.is('setReadOnly').or(readOnly.and(event.is('clearReadOnly').not()))
      const blocked = nextHostLocked.or(nextDisconnected).or(nextReadOnly)

      const nextFocusGenMatch = blocked
        .not()
        .and(
          event
            .is('focusAppValid')
            .or(focusGenMatch.and(event.is('focusAppCleared').not()).and(event.is('focusGenMismatch').not())),
        )

      const wantVisible = event.is('focusAppValid').or(contextAppVisible.and(event.is('focusAppCleared').not()))
      const nextContextAppVisible = fault === 'visibleWhenLocked' ? wantVisible : blocked.not().and(wantVisible)

      const wantGrid = event.is('openGrid').or(commandGridOpen.and(event.is('closeGrid').not()))
      const nextCommandGridOpen =
        fault === 'gridOpenWhenBlocked' ? wantGrid : blocked.not().and(nextContextAppVisible).and(wantGrid)

      const nextDispatched =
        fault === 'dispatchWithoutFocusGen'
          ? event.is('dispatchCommand').and(commandGridOpen).and(nextContextAppVisible)
          : event
              .is('dispatchCommand')
              .and(commandGridOpen)
              .and(nextFocusGenMatch)
              .and(nextHostLocked.not())
              .and(nextReadOnly.not())
              .and(nextContextAppVisible)

      return {
        hostLocked: nextHostLocked,
        disconnected: nextDisconnected,
        readOnly: nextReadOnly,
        focusGenMatch: nextFocusGenMatch,
        contextAppVisible: nextContextAppVisible,
        commandGridOpen: nextCommandGridOpen,
        dispatched: nextDispatched,
      }
    })

const model = contextGridPolicy()

const blockedHidesGridLaw = (m: typeof model) =>
  m.law('hostLocked || disconnected || readOnly forces !contextAppVisible && !commandGridOpen', (s) =>
    s.hostLocked.or(s.disconnected).or(s.readOnly).implies(s.contextAppVisible.not().and(s.commandGridOpen.not())),
  )

const dispatchRequiresValidFocusLaw = (m: typeof model) =>
  m.law('dispatched implies focusGenMatch && !hostLocked && !readOnly && contextAppVisible', (s) =>
    s.dispatched.implies(s.focusGenMatch.and(s.hostLocked.not()).and(s.readOnly.not()).and(s.contextAppVisible)),
  )

const result = proveSteps(
  model,
  [blockedHidesGridLaw(model), dispatchRequiresValidFocusLaw(model)],
  [
    model.stepLaw(
      'locking host closes command grid and hides context app immediately',
      (_, a) => a.hostLocked.and(a.contextAppVisible.not()).and(a.commandGridOpen.not()).and(a.dispatched.not()),
      (b) => b.event.is('hostLock'),
    ),
    model.stepLaw(
      'stale focus generation blocks command dispatch',
      (_, a) => a.dispatched.not(),
      (b) => b.focusGenMatch.not().and(b.event.is('dispatchCommand')),
    ),
  ],
)
assert(result.proven && result.checked && !result.assumes, 'ContextGridPolicy laws must prove cleanly')

const visBug = contextGridPolicy('visibleWhenLocked')
assert(!proveSteps(visBug, [blockedHidesGridLaw(visBug)], []).proven, 'visible-when-locked variant must be refuted')

const gridBug = contextGridPolicy('gridOpenWhenBlocked')
assert(!proveSteps(gridBug, [blockedHidesGridLaw(gridBug)], []).proven, 'grid-open-when-blocked variant must be refuted')

const focusBug = contextGridPolicy('dispatchWithoutFocusGen')
assert(
  !proveSteps(focusBug, [dispatchRequiresValidFocusLaw(focusBug)], []).proven,
  'dispatch-without-focusGen variant must be refuted',
)

console.log('ContextGridPolicy formal laws checked, 3 buggy variants refuted')
