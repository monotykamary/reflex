import assert from 'node:assert/strict'
import {bool, no, oneOf, proveSteps, rule, when} from 'gdp-wired'

// Formal proof of ToolbarDockPolicy (Meniscus x Nimvo 1.14):
// Models toolbar drag, resize, tuck, popover, dictation draft, and blockedAgent alert indicator.

const EDGES = ['right', 'left', 'seam'] as const
const Edge = oneOf(...EDGES)

const EVENTS = [
  'startDrag',
  'moveDrag',
  'endDrag',
  'startResize',
  'moveResize',
  'endResize',
  'pointerDownSurface',
  'tuck',
  'untuck',
  'openPopover',
  'closePopover',
  'startDictation',
  'stopDictation',
  'setBlockedAgent',
  'clearBlockedAgent',
  'dockRight',
  'dockLeft',
  'dockSeam',
] as const

type Fault = 'leakPointer' | 'popoverWhileTucked' | 'hideAlertOnTuck' | 'dropDraftOnDock'

const toolbarDockPolicy = (fault?: Fault) =>
  rule('ToolbarDockPolicy')
    .inputs({event: oneOf(...EVENTS)})
    .state({
      edge: Edge.from('right'),
      dragging: bool.from(false),
      resizing: bool.from(false),
      tucked: bool.from(false),
      popoverOpen: bool.from(false),
      dictationDraft: bool.from(false),
      blockedAgent: bool.from(false),
      pointerForwardedToSurface: bool.from(false),
      alertOnRail: bool.from(false),
      alertOnTuckedDot: bool.from(false),
    })
    .step(({event, edge, dragging, resizing, tucked, popoverOpen, dictationDraft, blockedAgent}) => {
      const stopDrag = event.is('endDrag').or(event.is('startResize')).or(event.is('tuck'))
      const nextDragging = event.is('startDrag').and(resizing.not()).or(dragging.and(stopDrag.not()))

      const stopResize = event.is('endResize').or(event.is('startDrag')).or(event.is('tuck'))
      const nextResizing = event.is('startResize').and(dragging.not()).or(resizing.and(stopResize.not()))

      const toolbarActive = dragging
        .or(resizing)
        .or(nextDragging)
        .or(nextResizing)
        .or(event.is('startDrag'))
        .or(event.is('moveDrag'))
        .or(event.is('startResize'))
        .or(event.is('moveResize'))

      const nextPointerForwarded =
        fault === 'leakPointer'
          ? event.is('pointerDownSurface').or(event.is('moveDrag')).or(event.is('moveResize'))
          : event.is('pointerDownSurface').and(toolbarActive.not())

      const nextEdge = when(
        event.is('dockRight'),
        'right',
        when(event.is('dockLeft'), 'left', when(event.is('dockSeam'), 'seam', edge)),
      )

      const nextTucked = event.is('tuck').or(tucked.and(event.is('untuck').not()))

      const wantPopover = event.is('openPopover').or(popoverOpen.and(event.is('closePopover').not()))
      const nextPopoverOpen = fault === 'popoverWhileTucked' ? wantPopover : nextTucked.not().and(wantPopover)

      const dockChange = event.is('dockRight').or(event.is('dockLeft')).or(event.is('dockSeam'))
      const stopDraft = fault === 'dropDraftOnDock' ? event.is('stopDictation').or(dockChange) : event.is('stopDictation')
      const nextDictationDraft = event.is('startDictation').or(dictationDraft.and(stopDraft.not()))

      const nextBlockedAgent = event.is('setBlockedAgent').or(blockedAgent.and(event.is('clearBlockedAgent').not()))
      const nextAlertOnRail = nextBlockedAgent.and(nextTucked.not())
      const nextAlertOnTuckedDot = fault === 'hideAlertOnTuck' ? no : nextBlockedAgent.and(nextTucked)

      return {
        edge: nextEdge,
        dragging: nextDragging,
        resizing: nextResizing,
        tucked: nextTucked,
        popoverOpen: nextPopoverOpen,
        dictationDraft: nextDictationDraft,
        blockedAgent: nextBlockedAgent,
        pointerForwardedToSurface: nextPointerForwarded,
        alertOnRail: nextAlertOnRail,
        alertOnTuckedDot: nextAlertOnTuckedDot,
      }
    })

const model = toolbarDockPolicy()

const noPointerLeakLaw = (m: typeof model) =>
  m.law('dragging or resizing toolbar never forwards pointer events to remote surface', (s) =>
    s.dragging.or(s.resizing).implies(s.pointerForwardedToSurface.not()),
  )
const tuckedClosesPopoverLaw = (m: typeof model) =>
  m.law('tucked implies no open popover', (s) => s.tucked.implies(s.popoverOpen.not()))
const blockedAlertVisibleLaw = (m: typeof model) =>
  m.law('blockedAgent implies alert indicator remains visible on rail or tucked edge dot', (s) =>
    s.blockedAgent.implies(s.alertOnRail.or(s.alertOnTuckedDot)),
  )
const dockPreservesDraftLaw = (m: typeof model) =>
  m.stepLaw(
    'changing dock edge preserves active dictation draft',
    (_, a) => a.dictationDraft,
    (b) => b.dictationDraft.and(b.event.is('dockRight').or(b.event.is('dockLeft')).or(b.event.is('dockSeam'))),
  )

const result = proveSteps(
  model,
  [
    noPointerLeakLaw(model),
    tuckedClosesPopoverLaw(model),
    blockedAlertVisibleLaw(model),
    model.law('dragging and resizing are mutually exclusive', (s) => s.dragging.and(s.resizing).not()),
  ],
  [
    model.stepLaw(
      'drag and resize pointer gestures never forward to remote surface',
      (_, a) => a.pointerForwardedToSurface.not(),
      (b) =>
        b.dragging
          .or(b.resizing)
          .or(b.event.is('startDrag'))
          .or(b.event.is('moveDrag'))
          .or(b.event.is('startResize'))
          .or(b.event.is('moveResize')),
    ),
    model.stepLaw(
      'tucking toolbar immediately closes any open popover',
      (_, a) => a.tucked.and(a.popoverOpen.not()),
      (b) => b.event.is('tuck'),
    ),
    dockPreservesDraftLaw(model),
  ],
)
assert(result.proven && result.checked && !result.assumes, 'ToolbarDockPolicy laws must prove cleanly')

const leakBug = toolbarDockPolicy('leakPointer')
assert(!proveSteps(leakBug, [noPointerLeakLaw(leakBug)], []).proven, 'pointer-leak variant must be refuted')

const popoverBug = toolbarDockPolicy('popoverWhileTucked')
assert(!proveSteps(popoverBug, [tuckedClosesPopoverLaw(popoverBug)], []).proven, 'tucked-popover variant must be refuted')

const alertBug = toolbarDockPolicy('hideAlertOnTuck')
assert(!proveSteps(alertBug, [blockedAlertVisibleLaw(alertBug)], []).proven, 'hidden-alert-on-tuck variant must be refuted')

const draftBug = toolbarDockPolicy('dropDraftOnDock')
assert(!proveSteps(draftBug, [], [dockPreservesDraftLaw(draftBug)]).proven, 'drop-draft-on-dock variant must be refuted')

console.log('ToolbarDockPolicy formal laws checked, 4 buggy variants refuted')
