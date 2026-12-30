import assert from 'node:assert/strict'
import {bool, no, oneOf, proveSteps, rule, same, when, yes} from 'gdp-wired'

// Formal proof of InputModePolicy (Meniscus x Nimvo 1.14):
// Models independent toolbar dock edge vs input mode, hardware keyboard auto-open gating,
// and Mac modifier injection / held KeyDeck modifier release in ABC mode.

const EDGES = ['right', 'left', 'seam'] as const
const Edge = oneOf(...EDGES)

const INPUT_MODES = ['none', 'abc', 'mac', 'macPad', 'trackpad', 'directTouch'] as const
const InputMode = oneOf(...INPUT_MODES)

const EVENTS = [
  'dockRight',
  'dockLeft',
  'dockSeam',
  'autoOpenAbc',
  'autoOpenMac',
  'manualNone',
  'manualAbc',
  'manualMac',
  'manualMacPad',
  'manualTrackpad',
  'manualDirectTouch',
  'connectHwKeyboard',
  'disconnectHwKeyboard',
  'holdKeyDeckMod',
  'releaseKeyDeckMod',
] as const

type Fault = 'dockResetsInput' | 'abcKeepsHeldMod' | 'abcNoMacMods' | 'autoOpenWithHwKbd'

const inputModePolicy = (fault?: Fault) =>
  rule('InputModePolicy')
    .inputs({event: oneOf(...EVENTS)})
    .state({
      edge: Edge.from('right'),
      inputMode: InputMode.from('none'),
      hardwareKeyboard: bool.from(false),
      heldKeyDeckMod: bool.from(false),
      injectMacMods: bool.from(false),
    })
    .step(({event, edge, inputMode, hardwareKeyboard, heldKeyDeckMod}) => {
      const dockEvent = event.is('dockRight').or(event.is('dockLeft')).or(event.is('dockSeam'))
      const nextEdge = when(
        event.is('dockRight'),
        'right',
        when(event.is('dockLeft'), 'left', when(event.is('dockSeam'), 'seam', edge)),
      )

      const nextHardwareKeyboard = event
        .is('connectHwKeyboard')
        .or(hardwareKeyboard.and(event.is('disconnectHwKeyboard').not()))

      const allowAuto = fault === 'autoOpenWithHwKbd' ? yes : hardwareKeyboard.not()
      const autoAbc = event.is('autoOpenAbc').and(allowAuto).and(inputMode.is('none'))
      const autoMac = event.is('autoOpenMac').and(allowAuto).and(inputMode.is('none'))

      const nextInputMode = when(
        fault === 'dockResetsInput' ? dockEvent : no,
        'none',
        when(
          event.is('manualNone'),
          'none',
          when(
            event.is('manualAbc').or(autoAbc),
            'abc',
            when(
              event.is('manualMac').or(autoMac),
              'mac',
              when(
                event.is('manualMacPad'),
                'macPad',
                when(
                  event.is('manualTrackpad'),
                  'trackpad',
                  when(event.is('manualDirectTouch'), 'directTouch', inputMode),
                ),
              ),
            ),
          ),
        ),
      )

      const inAbc = nextInputMode.is('abc')
      const inKeyDeck = nextInputMode.is('mac').or(nextInputMode.is('macPad'))

      const nextInjectMacMods = fault === 'abcNoMacMods' ? no : inAbc

      const rawHeldMod = inKeyDeck
        .and(event.is('holdKeyDeckMod'))
        .or(heldKeyDeckMod.and(event.is('releaseKeyDeckMod').not()))
      const nextHeldKeyDeckMod =
        fault === 'abcKeepsHeldMod' ? rawHeldMod : inKeyDeck.and(rawHeldMod)

      return {
        edge: nextEdge,
        inputMode: nextInputMode,
        hardwareKeyboard: nextHardwareKeyboard,
        heldKeyDeckMod: nextHeldKeyDeckMod,
        injectMacMods: nextInjectMacMods,
      }
    })

const model = inputModePolicy()

const dockPreservesInputLaw = (m: typeof model) =>
  m.stepLaw(
    'changing dock edge preserves inputMode',
    (b, a) => same(a.inputMode, b.inputMode),
    (b) => b.event.is('dockRight').or(b.event.is('dockLeft')).or(b.event.is('dockSeam')),
  )

const abcInvariantLaw = (m: typeof model) =>
  m.law('abc mode implies injectMacMods == true and heldKeyDeckMod == false', (s) =>
    s.inputMode.is('abc').implies(s.injectMacMods.and(s.heldKeyDeckMod.not())),
  )

const hwBlocksAutoOpenLaw = (m: typeof model) =>
  m.stepLaw(
    'hardwareKeyboard blocks auto-open',
    (_, a) => a.inputMode.is('none'),
    (b) => b.hardwareKeyboard.and(b.inputMode.is('none')).and(b.event.is('autoOpenAbc').or(b.event.is('autoOpenMac'))),
  )

const result = proveSteps(
  model,
  [abcInvariantLaw(model)],
  [
    dockPreservesInputLaw(model),
    model.stepLaw(
      'entering abc mode releases held KeyDeck modifiers and enables injectMacMods',
      (_, a) => a.inputMode.is('abc').and(a.injectMacMods).and(a.heldKeyDeckMod.not()),
      (b) => b.heldKeyDeckMod.and(b.event.is('manualAbc')),
    ),
    hwBlocksAutoOpenLaw(model),
    model.stepLaw(
      'hardwareKeyboard allows explicit manual abc open',
      (_, a) => a.inputMode.is('abc'),
      (b) => b.hardwareKeyboard.and(b.event.is('manualAbc')),
    ),
    model.stepLaw(
      'hardwareKeyboard allows explicit manual mac KeyDeck open',
      (_, a) => a.inputMode.is('mac'),
      (b) => b.hardwareKeyboard.and(b.event.is('manualMac')),
    ),
  ],
)
assert(result.proven && result.checked && !result.assumes, 'InputModePolicy laws must prove cleanly')

const dockBug = inputModePolicy('dockResetsInput')
assert(!proveSteps(dockBug, [], [dockPreservesInputLaw(dockBug)]).proven, 'dock-resets-input variant must be refuted')

const heldModBug = inputModePolicy('abcKeepsHeldMod')
assert(!proveSteps(heldModBug, [abcInvariantLaw(heldModBug)], []).proven, 'abc-keeps-held-mod variant must be refuted')

const noMacModsBug = inputModePolicy('abcNoMacMods')
assert(!proveSteps(noMacModsBug, [abcInvariantLaw(noMacModsBug)], []).proven, 'abc-no-mac-mods variant must be refuted')

const autoOpenBug = inputModePolicy('autoOpenWithHwKbd')
assert(!proveSteps(autoOpenBug, [], [hwBlocksAutoOpenLaw(autoOpenBug)]).proven, 'hw-kbd-auto-open variant must be refuted')

console.log('InputModePolicy formal laws checked, 4 buggy variants refuted')
