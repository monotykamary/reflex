import {transitions} from './transitions'
import {bundleIdToAppPreset} from './keydeck-layouts'
import {
  type Action,
  type Cell,
  type CharCell,
  type Glyph,
  type HardwareKeyEvent,
  type KeyDeckLayer,
  type KeyDeckLayout,
  type KeyDeckOutputMode,
  type KeyDeckVariant,
  type Mode,
  type Modifier,
  type Primary,
  type ShortcutPreset,
  type ShortcutStep,
  type SpecialCell,
  ALL_DIRECTIONS,
  APP_ICONS,
  APP_SHORTCUT_PRESETS,
  CLAMSHELL_DESKTOP_ACTIONS,
  CLAMSHELL_FULL_LAYOUT,
  CLAMSHELL_TERMINAL_ACTIONS,
  COMPACT_PORTRAIT_LAYOUT,
  COMPACT_SYMBOL_LAYOUT,
  DICTATION_LANGUAGES,
  DIR_CLASS,
  ICONS,
  MOD_GLYPH,
  MODIFIER_POPUP_LABEL,
  SHORTCUT_BUILDER_TABS,
  isOn,
  isAnyModKey,
  buildCharOutput,
  buildSpecialOutput,
  buildHardwareKeyForChar,
  buildHardwareKeyForSpecial,
  computeSlideTarget,
} from './layout'
import {
  type Rect,
  type Hit,
  clampNum,
  createTapZoneModel,
  rectSignedDistance,
  resolveKeyHit,
  DYNAMIC_MAX_BONUS_PX,
  DYNAMIC_BONUS_RATIO,
  TOUCH_OFFSET_ALPHA,
  TOUCH_OFFSET_CORRECT_ALPHA,
  TOUCH_OFFSET_MAX_X,
  TOUCH_OFFSET_MAX_Y,
} from './prediction'

export type Scale = 'compact' | 'normal' | 'tall'

export interface Options {
  onData?: (data: string) => void
  onDesktopText?: (text: string) => void
  onHardwareKey?: (type: 'keydown' | 'keyup', ev: HardwareKeyEvent) => void
  onMediaAction?: (action: string) => void
  onHaptic?: () => boolean
  getHaptics?: () => boolean
  getPreview?: () => boolean
  getRepeat?: () => boolean
  getDynamicZones?: () => boolean
  getKittyKeyboardFlags?: () => number
  onAttachImage?: () => void
  onPaste?: () => void
  onSettings?: () => void
  onDismiss?: () => void
  onToggleTrackpad?: () => void
  onMacMicToggle?: (active: boolean) => void
  onSelectApp?: (appId: string) => void
  onVariantChange?: (variant: KeyDeckVariant) => void
  variant?: 'auto' | KeyDeckVariant
  outputMode?: KeyDeckOutputMode
  frontmostApp?: string
  showCornerFlicks?: boolean
  hardwareUppercase?: boolean
  showAccessoryBar?: boolean
  externalToolbar?: boolean
  miniPad?: boolean
  liveMirror?: boolean
  targetLabel?: string
  dictationLang?: string
  onCommandGridChange?: (open: boolean) => void
  onDictationStateChange?: (state: {active: boolean; text: string; language: string}) => void
  onValidateFocus?: (expected: {
    bundleId: string | null
    focusGen: number
    preset: string
  }) => boolean | Promise<boolean>
}

type Timer = ReturnType<typeof setTimeout>
type Repeat = {timeout: Timer | null; interval: ReturnType<typeof setInterval> | null; fired: boolean}
type ActiveCell = CharCell | SpecialCell
type Gesture = Hit & {
  pointerId: number
  startX: number
  startY: number
  selected: Glyph | null
  selectedDir: string
  activeKeyId: string
  activeCell: ActiveCell
  activeRect: Rect
  heldMod: Modifier | null
  chordUsed: boolean
  hwPressed: HardwareKeyEvent | null
}

type SpeechRecLike = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((ev: {results: ArrayLike<{isFinal: boolean; 0: {transcript: string}}>}) => void) | null
  onerror: ((ev: {error: string}) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

const SLIDE_THRESHOLD_PX = 18
const REPEAT_INITIAL_DELAY_MS = 350
const REPEAT_INTERVAL_MS = 60
const SHIFT_LONG_PRESS_MS = 400
const MIC_LONG_PRESS_MS = 380
const CLAMSHELL_MIN_WIDTH = 660
const CUSTOM_SHORTCUTS_KEY = 'reflex.keydeck.shortcuts.v1'

const MOD_HW_MAP: Record<Modifier, {key: string; code: string}> = {
  shift: {key: 'Shift', code: 'ShiftLeft'},
  control: {key: 'Control', code: 'ControlLeft'},
  alternate: {key: 'Alt', code: 'AltLeft'},
  command: {key: 'Meta', code: 'MetaLeft'},
  function: {key: 'Fn', code: 'Fn'},
}

type SegmentRectLike = {top: number; left: number; width: number; height: number}

function classifyViewportSegments(segs: unknown): 'vertical-stack' | 'horizontal-split' | null {
  if (!Array.isArray(segs) || segs.length < 2) return null
  const a = segs[0] as Partial<SegmentRectLike> | null | undefined
  const b = segs[1] as Partial<SegmentRectLike> | null | undefined
  if (
    !a ||
    !b ||
    typeof a.top !== 'number' ||
    typeof a.left !== 'number' ||
    typeof a.width !== 'number' ||
    typeof a.height !== 'number' ||
    typeof b.top !== 'number' ||
    typeof b.left !== 'number' ||
    typeof b.width !== 'number' ||
    typeof b.height !== 'number'
  ) {
    return null
  }
  const dy = Math.abs(a.top + a.height / 2 - (b.top + b.height / 2))
  const dx = Math.abs(a.left + a.width / 2 - (b.left + b.width / 2))
  if (dy > dx) return 'vertical-stack'
  if (dx > dy) return 'horizontal-split'
  return null
}

function detectAutoVariant(container: HTMLElement): KeyDeckVariant {
  if (typeof window !== 'undefined') {
    const vvSegs = (window.visualViewport as (VisualViewport & {segments?: unknown[]}) | null)?.segments
    const vpSegs = (window as Window & {viewport?: {segments?: unknown[]}}).viewport?.segments
    const segKind = classifyViewportSegments(vvSegs) ?? classifyViewportSegments(vpSegs)
    if (segKind === 'vertical-stack') return 'clamshell'
    if (segKind === 'horizontal-split') {
      const w = container.getBoundingClientRect?.().width || window.innerWidth || 390
      return w >= CLAMSHELL_MIN_WIDTH ? 'clamshell' : 'compact'
    }
    if (typeof window.matchMedia === 'function') {
      try {
        if (window.matchMedia('(vertical-viewport-segments: 2)').matches) return 'clamshell'
      } catch {}
    }
  }
  const w = container.getBoundingClientRect?.().width || (typeof window !== 'undefined' ? window.innerWidth : 390)
  return w >= CLAMSHELL_MIN_WIDTH ? 'clamshell' : 'compact'
}

function findDictationLangIndex(codeOrShort?: string): number {
  if (!codeOrShort || typeof codeOrShort !== 'string') return 0
  const needle = codeOrShort.trim().toLowerCase()
  if (!needle) return 0
  const exact = DICTATION_LANGUAGES.findIndex(
    (l) => l.code.toLowerCase() === needle || l.short.toLowerCase() === needle || l.label.toLowerCase() === needle,
  )
  if (exact >= 0) return exact
  const prefix = DICTATION_LANGUAGES.findIndex((l) => l.code.toLowerCase().startsWith(needle + '-'))
  return prefix >= 0 ? prefix : 0
}

function loadCustomShortcuts(): ShortcutPreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_SHORTCUTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveCustomShortcuts(list: ShortcutPreset[]) {
  try {
    localStorage.setItem(CUSTOM_SHORTCUTS_KEY, JSON.stringify(list))
  } catch {}
}

function formatStepGlyph(step: ShortcutStep): string {
  const modText = step.mods.map((m) => MOD_GLYPH[m] || '').join('')
  const keyText =
    step.key === ' '
      ? '␣'
      : step.key === 'Enter'
        ? '↵'
        : step.key === 'Backspace'
          ? '⌫'
          : step.key === 'Escape'
            ? 'esc'
            : step.key === 'Tab'
              ? '⇥'
              : step.key === 'ArrowLeft'
                ? '←'
                : step.key === 'ArrowRight'
                  ? '→'
                  : step.key === 'ArrowUp'
                    ? '↑'
                    : step.key === 'ArrowDown'
                      ? '↓'
                      : step.key.length === 1
                        ? step.key.toUpperCase()
                        : step.key
  return modText + keyText
}

export function create(container: HTMLElement, opts: Options = {}) {
  const emit = opts.onData || (() => {})
  const emitHw = opts.onHardwareKey || null
  const onMediaAction = opts.onMediaAction || (() => {})
  const getHaptics = opts.getHaptics || (() => true)
  const getPreview = opts.getPreview || (() => true)
  const getRepeat = opts.getRepeat || (() => true)
  const getDynamicZones = opts.getDynamicZones || (() => true)
  const getKittyFlags = opts.getKittyKeyboardFlags || (() => 0)
  const onAttachImage = opts.onAttachImage || (() => {})
  const onSettings = opts.onSettings || (() => {})
  const onDismiss = opts.onDismiss || (() => {})
  const onToggleTrackpad = opts.onToggleTrackpad || null
  const onMacMicToggle = opts.onMacMicToggle || null
  const onVariantChange = opts.onVariantChange || null

  const outputMode: KeyDeckOutputMode = opts.outputMode || 'terminal'
  const defaultFrontmostApp = outputMode === 'desktop' ? 'desktop' : 'terminal'
  const resolveAppPreset = (appIdOrBundle: string | null | undefined): string => {
    if (!appIdOrBundle) return defaultFrontmostApp
    if (APP_SHORTCUT_PRESETS[appIdOrBundle]) return appIdOrBundle
    return bundleIdToAppPreset(appIdOrBundle)
  }
  let variantPref: 'auto' | KeyDeckVariant = opts.variant || 'auto'
  let activeVariant: KeyDeckVariant = variantPref === 'auto' ? detectAutoVariant(container) : variantPref
  let activeLayer: KeyDeckLayer = 'primary'
  const normalizeBundle = (v: string | null | undefined): string | null => {
    if (typeof v !== 'string') return null
    const t = v.trim()
    return t ? t : null
  }
  let currentBundleId: string | null = normalizeBundle(opts.frontmostApp)
  let frontmostApp: string = currentBundleId ? resolveAppPreset(currentBundleId) : defaultFrontmostApp
  let showCornerFlicks = opts.showCornerFlicks ?? outputMode === 'terminal'
  const baseShowAccessoryBar = opts.showAccessoryBar ?? true
  let externalToolbar = Boolean(opts.externalToolbar)
  let showAccessoryBar = externalToolbar ? false : baseShowAccessoryBar
  let miniPadEnabled = Boolean(opts.miniPad)
  let miniPadEl: HTMLElement | null = null
  let liveMirrorEnabled = Boolean(opts.liveMirror)
  let mirroredText = ''
  let mirrorOrigin: {bundleId: string | null; focusGen: number; targetLabel: string} | null = null
  let targetLabel = (opts.targetLabel || '').trim()
  let hostLocked = false
  let currentFocusGen = 0
  let commandGridOpen = false
  let cmdSearchQuery = ''
  let capsLockOn = false
  let customShortcuts: ShortcutPreset[] = loadCustomShortcuts()

  // Dictation & Mac Mic state (mutually exclusive)
  let dictating = false
  let macMicActive = false
  let dictationTranscript = ''
  let speechStatus = 'Listening…'
  let dictationLangIdx = findDictationLangIndex(opts.dictationLang)
  let dictationHistory: string[] = []
  let recognition: SpeechRecLike | null = null
  let lastNotifiedDictation = {
    active: false,
    text: '',
    language: DICTATION_LANGUAGES[dictationLangIdx].label as string,
  }

  // Floating drawers / popovers
  let drawerOpen = false
  let moreMenuOpen = false
  let micMenuOpen = false
  let builderOpen = false

  // Shortcut Builder draft state
  let builderMods = new Set<Modifier>(['command'])
  let builderTab: keyof typeof SHORTCUT_BUILDER_TABS = 'ABC'
  let builderSteps: ShortcutStep[] = []
  let builderSelectedKey: {label: string; key: string; code: string; output: string} = SHORTCUT_BUILDER_TABS.ABC[11] // L
  let builderLabel = ''

  const modifiers: Record<Modifier, Mode> = {
    shift: 'off',
    control: 'off',
    alternate: 'off',
    command: 'off',
    function: 'off',
  }
  const heldMods: Record<Modifier, number> = {
    shift: 0,
    control: 0,
    alternate: 0,
    command: 0,
    function: 0,
  }
  const gestures = new Map<number, Gesture>()
  const repeatTimers = new Map<number, Repeat>()
  const previewTimers = new Map<number, Timer>()
  const callouts = new Map<number, HTMLElement>()
  const keyEls = new Map<string, HTMLElement>()
  const keyCells = new Map<string, ActiveCell>()
  const keyHits = new Map<string, Hit>()
  const tapModel = createTapZoneModel()
  const touchOffset = {x: 0, y: 0}
  let lastLayoutSig = ''
  let nominalUnitPx = 34

  let letterRefs: {el: HTMLElement; key: string}[] = []
  let fnAltRefs: {el: HTMLElement; glyph: Glyph}[] = []
  let shiftAltRefs: {el: HTMLElement; glyph: Glyph}[] = []
  let mediaRefs: {el: HTMLElement; cell: SpecialCell}[] = []
  let modElsByAction: Record<Modifier, HTMLElement[]> = {
    shift: [],
    control: [],
    alternate: [],
    command: [],
    function: [],
  }
  let capsEls: HTMLElement[] = []
  let shiftFaceEls: HTMLElement[] = []
  let backspaceFaceEl: HTMLElement | null = null
  let controlSubEl: HTMLElement | null = null
  let commandSubEl: HTMLElement | null = null
  let shiftHold: {timeout: Timer | null; fired: boolean; pointerId: number | null} = {
    timeout: null,
    fired: false,
    pointerId: null,
  }
  let micHoldTimer: Timer | null = null
  let micHoldFired = false

  container.innerHTML = ''
  container.classList.add('rkbd', 'rkbd-deck')
  container.dataset.mode = outputMode
  container.dataset.variant = activeVariant
  container.dataset.layer = activeLayer
  container.dataset.flicks = showCornerFlicks ? '1' : '0'
  container.dataset.dictating = '0'
  container.dataset.shifted = '0'
  container.dataset.caps = '0'
  container.dataset.externalToolbar = externalToolbar ? '1' : '0'
  container.dataset.cmdGridOpen = '0'
  container.dataset.locked = '0'
  container.dataset.minipad = miniPadEnabled ? '1' : '0'

  // Layer 0 (Floating above deck): Live Dictation Transcript Glass Pill
  const dictationPill = document.createElement('div')
  dictationPill.className = 'rkbd-dictation-pill'
  dictationPill.hidden = true
  dictationPill.setAttribute('role', 'status')
  dictationPill.setAttribute('aria-live', 'polite')
  dictationPill.innerHTML = `
    <span class="rkbd-wave" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
    <span class="rkbd-dictation-target" hidden></span>
    <span class="rkbd-dictation-text">Listening…</span>
    <button type="button" class="rkbd-dictation-lang" aria-label="Switch dictation language">English</button>
  `
  const dictationTargetEl = dictationPill.querySelector('.rkbd-dictation-target') as HTMLElement
  const dictationTextEl = dictationPill.querySelector('.rkbd-dictation-text') as HTMLElement
  const dictationLangBtn = dictationPill.querySelector('.rkbd-dictation-lang') as HTMLButtonElement
  container.appendChild(dictationPill)

  // Layer 1: Deck Outer Shell Grabber
  const grabberEl = document.createElement('div')
  grabberEl.className = 'rkbd-grabber'
  grabberEl.setAttribute('role', 'button')
  grabberEl.setAttribute('aria-label', 'Collapse keyboard')
  grabberEl.innerHTML = '<span></span>'
  container.appendChild(grabberEl)

  // Layer 1B: 44px Top Accessory Strip
  const accessoryEl = document.createElement('div')
  accessoryEl.className = 'rkbd-accessory'
  accessoryEl.hidden = !showAccessoryBar
  container.appendChild(accessoryEl)

  // Expandable App Shortcut Drawer
  const drawerEl = document.createElement('div')
  drawerEl.className = 'rkbd-shortcut-drawer'
  drawerEl.hidden = true
  container.appendChild(drawerEl)

  // Floating Menus & Shortcut Builder Sheet
  const moreMenuEl = document.createElement('div')
  moreMenuEl.className = 'rkbd-popover rkbd-more-menu'
  moreMenuEl.hidden = true
  container.appendChild(moreMenuEl)

  const micMenuEl = document.createElement('div')
  micMenuEl.className = 'rkbd-popover rkbd-mic-menu'
  micMenuEl.hidden = true
  container.appendChild(micMenuEl)

  const builderEl = document.createElement('div')
  builderEl.className = 'rkbd-shortcut-builder'
  builderEl.hidden = true
  container.appendChild(builderEl)

  // Layer 2: Recessed Double-Bordered Inner Keywell
  const keywellEl = document.createElement('div')
  keywellEl.className = 'rkbd-well'
  container.appendChild(keywellEl)

  // Layer 3: Keycap Grid + Callout Layer inside Keywell
  const gridEl = document.createElement('div')
  gridEl.className = 'rkbd-grid'
  keywellEl.appendChild(gridEl)

  const calloutLayer = document.createElement('div')
  calloutLayer.className = 'rkbd-callouts'
  keywellEl.appendChild(calloutLayer)

  // Layer 3B: In-Place 4-Column Searchable Command Grid (cross-dissolves inside keywell footprint)
  const cmdGridEl = document.createElement('div')
  cmdGridEl.className = 'rkbd-cmd-grid'
  cmdGridEl.setAttribute('role', 'region')
  cmdGridEl.setAttribute('aria-label', 'App commands')
  cmdGridEl.setAttribute('aria-hidden', 'true')
  cmdGridEl.dataset.cmdGridOpen = '0'
  cmdGridEl.hidden = true
  cmdGridEl.innerHTML = `
    <div class="rkbd-cmd-bar">
      <input type="search" class="rkbd-cmd-search" placeholder="Find a command…" aria-label="Find a command" />
      <button type="button" class="rkbd-cmd-more" aria-label="New shortcut" title="Shortcut Builder">···</button>
      <button type="button" class="rkbd-cmd-close" aria-label="Close app commands" title="Close commands">${ICONS.close}</button>
    </div>
    <div class="rkbd-cmd-tiles" role="grid"></div>
  `
  const cmdSearchInput = cmdGridEl.querySelector('.rkbd-cmd-search') as HTMLInputElement
  const cmdMoreBtn = cmdGridEl.querySelector('.rkbd-cmd-more') as HTMLButtonElement
  const cmdCloseBtn = cmdGridEl.querySelector('.rkbd-cmd-close') as HTMLButtonElement
  const cmdTilesEl = cmdGridEl.querySelector('.rkbd-cmd-tiles') as HTMLElement
  keywellEl.appendChild(cmdGridEl)

  const buzz = (ms = 8) => {
    if (!getHaptics() || opts.onHaptic?.()) return
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(ms)
      } catch {}
    }
  }

  const effectiveMods = (): Record<Modifier, Mode> => ({
    shift: heldMods.shift > 0 ? (modifiers.shift === 'locked' ? 'locked' : 'oneShot') : modifiers.shift,
    control: heldMods.control > 0 ? (modifiers.control === 'locked' ? 'locked' : 'oneShot') : modifiers.control,
    alternate: heldMods.alternate > 0 ? (modifiers.alternate === 'locked' ? 'locked' : 'oneShot') : modifiers.alternate,
    command: heldMods.command > 0 ? (modifiers.command === 'locked' ? 'locked' : 'oneShot') : modifiers.command,
    function: heldMods.function > 0 ? (modifiers.function === 'locked' ? 'locked' : 'oneShot') : modifiers.function,
  })

  const activeLayout = (): KeyDeckLayout => {
    if (activeVariant === 'clamshell') return CLAMSHELL_FULL_LAYOUT
    return activeLayer === 'symbols' ? COMPACT_SYMBOL_LAYOUT : COMPACT_PORTRAIT_LAYOUT
  }

  const closePopovers = () => {
    moreMenuOpen = false
    micMenuOpen = false
    moreMenuEl.hidden = true
    micMenuEl.hidden = true
  }

  const dispatchHardwareModEdge = (mod: Modifier, down: boolean) => {
    if (outputMode !== 'desktop' || !emitHw) return
    const hw = MOD_HW_MAP[mod]
    const eff = effectiveMods()
    emitHw(down ? 'keydown' : 'keyup', {
      key: hw.key,
      code: hw.code,
      shiftKey: isOn(eff.shift),
      ctrlKey: isOn(eff.control),
      altKey: isOn(eff.alternate),
      metaKey: isOn(eff.command),
    })
  }

  const fireShortcutPreset = (preset: ShortcutPreset) => {
    buzz(10)
    for (const step of preset.steps) {
      if (outputMode === 'desktop' && emitHw) {
        const modFlags = {
          shiftKey: step.mods.includes('shift'),
          ctrlKey: step.mods.includes('control'),
          altKey: step.mods.includes('alternate'),
          metaKey: step.mods.includes('command'),
        }
        for (const m of step.mods) {
          emitHw('keydown', {...MOD_HW_MAP[m], ...modFlags})
        }
        emitHw('keydown', {key: step.key, code: step.code, ...modFlags})
        emitHw('keyup', {key: step.key, code: step.code, ...modFlags})
        for (const m of [...step.mods].reverse()) {
          emitHw('keyup', {...MOD_HW_MAP[m], ...modFlags})
        }
      } else {
        emit(step.output)
      }
    }
  }

  const emitTextString = (text: string, sendReturn = false) => {
    if (!text && !sendReturn) return
    if (outputMode === 'desktop' && emitHw) {
      if (text && opts.onDesktopText) opts.onDesktopText(text)
      else for (const ch of text) {
        const isUpper = /^[A-Z]$/.test(ch)
        const code = /^[a-zA-Z]$/.test(ch)
          ? `Key${ch.toUpperCase()}`
          : ch === ' '
            ? 'Space'
            : /^[0-9]$/.test(ch)
              ? `Digit${ch}`
              : 'Unidentified'
        const ev: HardwareKeyEvent = {
          key: ch,
          code,
          shiftKey: isUpper,
          ctrlKey: false,
          altKey: false,
          metaKey: false,
        }
        emitHw('keydown', ev)
        emitHw('keyup', ev)
      }
      if (sendReturn) {
        const ret: HardwareKeyEvent = {
          key: 'Enter',
          code: 'Enter',
          shiftKey: false,
          ctrlKey: false,
          altKey: false,
          metaKey: false,
        }
        emitHw('keydown', ret)
        emitHw('keyup', ret)
      }
    } else {
      if (text) emit(text)
      if (sendReturn) emit('\r')
    }
  }

  const pasteFromClipboard = async () => {
    buzz(8)
    if (opts.onPaste) {
      opts.onPaste()
      return
    }
    try {
      const text = await navigator.clipboard?.readText?.()
      if (text) emitTextString(text, false)
    } catch {}
  }

  // ---------- Dictation Lifecycle ----------
  const sendDesktopBackspaces = (count: number) => {
    if (count <= 0) return
    for (let i = 0; i < count; i++) {
      if (emitHw) {
        const ev: HardwareKeyEvent = {
          key: 'Backspace',
          code: 'Backspace',
          shiftKey: false,
          ctrlKey: false,
          altKey: false,
          metaKey: false,
        }
        emitHw('keydown', ev)
        emitHw('keyup', ev)
      } else if (opts.onData) {
        emit('\x7f')
      }
    }
  }

  const isMirrorOriginValid = (): boolean => {
    if (!mirrorOrigin || hostLocked) return false
    return (
      mirrorOrigin.bundleId === currentBundleId &&
      mirrorOrigin.focusGen === currentFocusGen &&
      mirrorOrigin.targetLabel === targetLabel
    )
  }

  const discardMirrorAndStopDictation = () => {
    stopSpeechRecognizer()
    mirroredText = ''
    mirrorOrigin = null
    if (dictating) {
      dictating = false
      dictationTranscript = ''
      syncDictationUI()
    }
  }

  const syncLiveMirror = (nextText: string) => {
    if (!liveMirrorEnabled || outputMode !== 'desktop') return
    if (!isMirrorOriginValid()) {
      discardMirrorAndStopDictation()
      return
    }
    const prevChars = Array.from(mirroredText)
    const nextChars = Array.from(nextText)
    let common = 0
    while (common < prevChars.length && common < nextChars.length && prevChars[common] === nextChars[common]) {
      common++
    }
    const toDelete = prevChars.length - common
    const toAppend = nextChars.slice(common).join('')
    if (toDelete > 0) sendDesktopBackspaces(toDelete)
    if (toAppend) {
      if (opts.onDesktopText) opts.onDesktopText(toAppend)
      else emitTextString(toAppend, false)
    }
    mirroredText = nextText
  }

  const syncDictationTargetUI = () => {
    if (targetLabel) {
      dictationTargetEl.hidden = false
      dictationTargetEl.textContent = targetLabel.startsWith('→') ? targetLabel : `→ ${targetLabel}`
    } else {
      dictationTargetEl.hidden = true
      dictationTargetEl.textContent = ''
    }
  }

  const notifyDictationState = () => {
    const language = DICTATION_LANGUAGES[dictationLangIdx].label
    if (
      lastNotifiedDictation.active !== dictating ||
      lastNotifiedDictation.text !== dictationTranscript ||
      lastNotifiedDictation.language !== language
    ) {
      lastNotifiedDictation = {active: dictating, text: dictationTranscript, language}
      opts.onDictationStateChange?.({...lastNotifiedDictation})
    }
  }

  const stopSpeechRecognizer = () => {
    if (!recognition) return
    const rec = recognition
    recognition = null
    try {
      rec.onresult = null
      rec.onerror = null
      rec.onend = null
      rec.abort()
    } catch {}
  }

  const syncDictationUI = () => {
    container.dataset.dictating = dictating ? '1' : '0'
    dictationPill.hidden = !dictating
    syncDictationTargetUI()
    const trimmed = dictationTranscript.trim()
    dictationTextEl.textContent = trimmed || speechStatus
    dictationTextEl.classList.toggle('placeholder', !trimmed)
    dictationLangBtn.textContent = DICTATION_LANGUAGES[dictationLangIdx].label
    renderAccessoryBar()
    notifyDictationState()
  }

  const setDictationLanguage = (codeOrShort: string): string => {
    dictationLangIdx = findDictationLangIndex(codeOrShort)
    if (recognition) {
      try {
        recognition.lang = DICTATION_LANGUAGES[dictationLangIdx].code
      } catch {}
    }
    syncDictationUI()
    return DICTATION_LANGUAGES[dictationLangIdx].label
  }

  const cycleDictationLanguage = (): string => {
    dictationLangIdx = (dictationLangIdx + 1) % DICTATION_LANGUAGES.length
    if (recognition) {
      try {
        recognition.lang = DICTATION_LANGUAGES[dictationLangIdx].code
      } catch {}
    }
    syncDictationUI()
    return DICTATION_LANGUAGES[dictationLangIdx].label
  }

  const startDictation = (initialText = '') => {
    closePopovers()
    // Mutual exclusion law: dictation ALWAYS takes priority over live Mac Mic
    if (macMicActive) {
      macMicActive = false
      onMacMicToggle?.(false)
    }
    stopSpeechRecognizer()
    speechStatus = 'Listening…'
    dictating = true
    mirroredText = ''
    mirrorOrigin = {bundleId: currentBundleId, focusGen: currentFocusGen, targetLabel}
    dictationTranscript = initialText
    buzz(8)
    if (initialText) syncLiveMirror(initialText)
    syncDictationUI()

    if (initialText) return
    const stopped = (message: string) => {
      stopSpeechRecognizer()
      speechStatus = message
      syncDictationUI()
    }
    if (typeof window !== 'undefined') {
      if (/\bReflexAndroid\b/.test(window.navigator.userAgent)) {
        const text = window.prompt('reflex:voice-typing', DICTATION_LANGUAGES[dictationLangIdx].code)
        if (!text) return cancelDictation()
        setDictationTranscript(text)
        return
      }
      const SR =
        (window as Window & {SpeechRecognition?: new () => SpeechRecLike; webkitSpeechRecognition?: new () => SpeechRecLike})
          .SpeechRecognition ||
        (window as Window & {webkitSpeechRecognition?: new () => SpeechRecLike}).webkitSpeechRecognition
      if (SR) {
        try {
          const rec = new SR()
          rec.continuous = true
          rec.interimResults = true
          rec.lang = DICTATION_LANGUAGES[dictationLangIdx].code
          rec.onresult = (ev) => {
            let full = ''
            for (let i = 0; i < ev.results.length; i++) {
              full += ev.results[i][0]?.transcript || ''
            }
            if (dictating) {
              setDictationTranscript(full)
            }
          }
          rec.onerror = ({error}) => stopped(error === 'not-allowed' || error === 'service-not-allowed'
            ? 'Allow microphone access to dictate.'
            : error === 'no-speech' ? 'No speech detected. Try again.' : 'Voice typing failed. Try again.')
          rec.onend = () => {
            if (recognition === rec) stopped("No speech detected. Try again.")
          }
          recognition = rec
          rec.start()
        } catch {
          stopped('Could not start voice typing.')
        }
      } else {
        stopped('Voice typing unavailable in this browser.')
      }
    }
  }

  const setDictationTranscript = (text: string) => {
    dictationTranscript = text
    if (dictating) {
      syncLiveMirror(text)
      syncDictationUI()
    }
  }

  const commitDictation = (sendReturn: boolean) => {
    if (!dictating) return ''
    stopSpeechRecognizer()
    const committed = dictationTranscript.trim()
    if (liveMirrorEnabled && outputMode === 'desktop') {
      if (!isMirrorOriginValid()) {
        mirroredText = ''
        mirrorOrigin = null
        dictating = false
        dictationTranscript = ''
        syncDictationUI()
        return ''
      }
      syncLiveMirror(committed)
      mirroredText = ''
      if (committed && sendReturn) emitTextString('', true)
    } else if (committed) {
      emitTextString(committed, sendReturn)
    }
    mirrorOrigin = null
    dictating = false
    dictationTranscript = ''
    if (committed && !hostLocked) {
      dictationHistory = [committed, ...dictationHistory.filter((x) => x !== committed)].slice(0, 12)
    }
    buzz(12)
    syncDictationUI()
    return committed
  }

  const cancelDictation = () => {
    if (!dictating) return
    stopSpeechRecognizer()
    const partial = dictationTranscript.trim()
    if (mirroredText.length > 0 && liveMirrorEnabled && isMirrorOriginValid()) {
      sendDesktopBackspaces(Array.from(mirroredText).length)
    }
    mirroredText = ''
    mirrorOrigin = null
    if (partial && !hostLocked) {
      dictationHistory = [partial, ...dictationHistory.filter((x) => x !== partial)].slice(0, 12)
    }
    dictating = false
    dictationTranscript = ''
    buzz(6)
    syncDictationUI()
  }

  dictationLangBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    cycleDictationLanguage()
  })

  // ---------- Mini Trackpad Slot & In-Place Command Grid ----------
  const syncMiniPad = () => {
    container.classList.toggle('with-minipad', miniPadEnabled)
    container.dataset.minipad = miniPadEnabled ? '1' : '0'
    if (miniPadEnabled) {
      if (!miniPadEl) {
        miniPadEl = document.createElement('div')
        miniPadEl.className = 'rkbd-minipad-slot'
        miniPadEl.setAttribute('role', 'region')
        miniPadEl.setAttribute('aria-label', 'Mini trackpad')
        container.appendChild(miniPadEl)
      }
    } else if (miniPadEl) {
      miniPadEl.remove()
      miniPadEl = null
    }
  }

  const dispatchCommandGridShortcut = (
    sc: ShortcutPreset,
    expected: {bundleId: string | null; focusGen: number; preset: string},
  ) => {
    if (
      hostLocked ||
      expected.focusGen !== currentFocusGen ||
      expected.bundleId !== currentBundleId ||
      expected.preset !== frontmostApp
    ) {
      setCommandGridOpen(false)
      return
    }
    if (!opts.onValidateFocus) {
      fireShortcutPreset(sc)
      return
    }
    let check: boolean | Promise<boolean>
    try {
      check = opts.onValidateFocus(expected)
    } catch {
      setCommandGridOpen(false)
      return
    }
    if (check && typeof (check as Promise<boolean>).then === 'function') {
      void (check as Promise<boolean>)
        .then((ok) => {
          if (
            !ok ||
            hostLocked ||
            expected.focusGen !== currentFocusGen ||
            expected.bundleId !== currentBundleId ||
            expected.preset !== frontmostApp
          ) {
            setCommandGridOpen(false)
            return
          }
          fireShortcutPreset(sc)
        })
        .catch(() => {
          setCommandGridOpen(false)
        })
      return
    }
    if (!check) return
    fireShortcutPreset(sc)
  }

  const renderCommandGridTiles = () => {
    const query = cmdSearchQuery.trim().toLowerCase()
    const renderedContext = {
      bundleId: currentBundleId,
      focusGen: currentFocusGen,
      preset: frontmostApp,
    }
    const all = [...currentAppPreset().shortcuts, ...customShortcuts]
    const filtered = query
      ? all.filter(
          (sc) =>
            (sc.title || '').toLowerCase().includes(query) ||
            sc.label.toLowerCase().includes(query) ||
            (sc.category || '').toLowerCase().includes(query),
        )
      : all

    cmdTilesEl.innerHTML = ''
    for (const sc of filtered) {
      const tile = document.createElement('button')
      tile.type = 'button'
      tile.className = 'rkbd-cmd-tile' + (sc.destructive ? ' destructive' : '')
      tile.dataset.shortcutId = sc.id
      if (sc.category) tile.dataset.category = sc.category
      tile.title = sc.title ? `${sc.title} (${sc.label})` : sc.label
      const nameEl = document.createElement('span')
      nameEl.className = 'rkbd-cmd-name'
      nameEl.textContent = sc.title || sc.label
      const chordEl = document.createElement('kbd')
      chordEl.className = 'rkbd-cmd-chord'
      chordEl.textContent = sc.label
      tile.append(nameEl, chordEl)
      tile.addEventListener('click', (e) => {
        e.stopPropagation()
        dispatchCommandGridShortcut(sc, renderedContext)
      })
      cmdTilesEl.appendChild(tile)
    }

    const addTile = document.createElement('button')
    addTile.type = 'button'
    addTile.className = 'rkbd-cmd-tile add'
    addTile.dataset.action = 'new-shortcut'
    const addName = document.createElement('span')
    addName.className = 'rkbd-cmd-name'
    addName.textContent = '+ New shortcut'
    const addChord = document.createElement('kbd')
    addChord.className = 'rkbd-cmd-chord'
    addChord.textContent = '⌘+'
    addTile.append(addName, addChord)
    addTile.addEventListener('click', (e) => {
      e.stopPropagation()
      openShortcutBuilder()
    })
    cmdTilesEl.appendChild(addTile)
  }

  const measureCommandGridFootprint = () => {
    keywellEl.style.minHeight = ''
    const wasOpen = container.classList.contains('cmd-grid-open')
    if (wasOpen && miniPadEnabled && miniPadEl) {
      container.classList.remove('cmd-grid-open')
    }
    const wellRect = keywellEl.getBoundingClientRect()
    let measured = wellRect.height
    if (miniPadEnabled && miniPadEl) {
      const padRect = miniPadEl.getBoundingClientRect()
      if (padRect.height > 0 && wellRect.height > 0) {
        const padStyle = typeof getComputedStyle === 'function' ? getComputedStyle(miniPadEl) : null
        const padMarginBottom = padStyle ? parseFloat(padStyle.marginBottom) || 0 : 0
        measured = Math.max(measured, padRect.bottom + padMarginBottom - wellRect.top)
      }
    }
    if (wasOpen && miniPadEnabled && miniPadEl) {
      container.classList.add('cmd-grid-open')
    }
    if (measured > 0) {
      keywellEl.style.minHeight = `${Math.round(measured)}px`
    }
  }

  const setCommandGridOpen = (open: boolean) => {
    const next = Boolean(open) && !hostLocked
    const changed = next !== commandGridOpen
    if (next && !commandGridOpen) {
      measureCommandGridFootprint()
    } else if (!next) {
      keywellEl.style.minHeight = ''
    }
    commandGridOpen = next
    if (next) {
      closePopovers()
      if (drawerOpen) {
        drawerOpen = false
        renderDrawer()
      }
    } else {
      cmdSearchQuery = ''
      cmdSearchInput.value = ''
    }
    cmdGridEl.hidden = !commandGridOpen
    cmdGridEl.setAttribute('aria-hidden', commandGridOpen ? 'false' : 'true')
    cmdGridEl.dataset.cmdGridOpen = commandGridOpen ? '1' : '0'
    keywellEl.classList.toggle('cmd-grid-open', commandGridOpen)
    container.classList.toggle('cmd-grid-open', commandGridOpen)
    container.dataset.cmdGridOpen = commandGridOpen ? '1' : '0'
    if (commandGridOpen) renderCommandGridTiles()
    if (changed) {
      renderAccessoryBar()
      opts.onCommandGridChange?.(commandGridOpen)
    }
  }

  const toggleCommandGrid = (): boolean => {
    setCommandGridOpen(!commandGridOpen)
    return commandGridOpen
  }

  cmdSearchInput.addEventListener('input', () => {
    cmdSearchQuery = cmdSearchInput.value
    renderCommandGridTiles()
  })
  cmdMoreBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    openShortcutBuilder()
  })
  cmdCloseBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    setCommandGridOpen(false)
  })

  // ---------- Accessory Strip, Drawers & Shortcut Builder ----------
  const currentAppPreset = () => APP_SHORTCUT_PRESETS[frontmostApp] || APP_SHORTCUT_PRESETS.terminal

  const renderDrawer = () => {
    drawerEl.hidden = !drawerOpen
    if (!drawerOpen) return
    const baseShortcuts =
      activeVariant === 'clamshell'
        ? outputMode === 'desktop'
          ? CLAMSHELL_DESKTOP_ACTIONS
          : CLAMSHELL_TERMINAL_ACTIONS
        : currentAppPreset().shortcuts
    const all = [...baseShortcuts, ...customShortcuts]
    drawerEl.innerHTML = ''
    for (const sc of all) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'rkbd-drawer-chip'
      btn.textContent = sc.label
      btn.title = sc.title || sc.label
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        fireShortcutPreset(sc)
      })
      drawerEl.appendChild(btn)
    }
    const addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.className = 'rkbd-drawer-chip add'
    addBtn.textContent = '+ New shortcut'
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      drawerOpen = false
      renderDrawer()
      openShortcutBuilder()
    })
    drawerEl.appendChild(addBtn)
  }

  const renderMoreMenu = () => {
    moreMenuEl.hidden = !moreMenuOpen
    if (!moreMenuOpen) return
    moreMenuEl.innerHTML = ''
    const items: {label: string; meta?: string; active?: boolean; onClick: () => void}[] = [
      {
        label: activeVariant === 'clamshell' ? 'Switch to Compact 5-row' : 'Switch to Clamshell 6-row',
        meta: activeVariant === 'clamshell' ? 'Portrait' : 'Full Mac',
        onClick: () => setVariant(activeVariant === 'clamshell' ? 'compact' : 'clamshell'),
      },
      ...(activeVariant === 'compact'
        ? [
            {
              label: activeLayer === 'symbols' ? 'ABC Letters Layer' : 'Symbols & Fn Layer',
              meta: activeLayer === 'symbols' ? 'ABC' : '#+=',
              onClick: () => setLayer(activeLayer === 'symbols' ? 'primary' : 'symbols'),
            },
          ]
        : []),
      {
        label: 'Corner flick hints',
        meta: showCornerFlicks ? 'On' : 'Off',
        active: showCornerFlicks,
        onClick: () => {
          showCornerFlicks = !showCornerFlicks
          container.dataset.flicks = showCornerFlicks ? '1' : '0'
        },
      },
      {
        label: 'New shortcut…',
        meta: '⌘+',
        onClick: () => openShortcutBuilder(),
      },
      {
        label: 'Attach image / file',
        onClick: () => onAttachImage(),
      },
      {
        label: 'Keyboard settings',
        onClick: () => onSettings(),
      },
      {
        label: 'Hide keyboard',
        onClick: () => onDismiss(),
      },
    ]
    for (const item of items) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'rkbd-pop-item' + (item.active ? ' active' : '')
      const lbl = document.createElement('span')
      lbl.textContent = item.label
      btn.appendChild(lbl)
      if (item.meta) {
        const kbdEl = document.createElement('kbd')
        kbdEl.textContent = item.meta
        btn.appendChild(kbdEl)
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        closePopovers()
        item.onClick()
      })
      moreMenuEl.appendChild(btn)
    }
  }

  const renderMicMenu = () => {
    micMenuEl.hidden = !micMenuOpen
    if (!micMenuOpen) return
    micMenuEl.innerHTML = ''
    const lastPhrase = dictationHistory[0] || ''
    const items: {label: string; sub?: string; active?: boolean; disabled?: boolean; onClick: () => void}[] = [
      {
        label: 'Start dictation',
        sub: 'Voice typing',
        onClick: () => startDictation(),
      },
      {
        label: 'Type last dictation again',
        sub: lastPhrase ? `“${lastPhrase.slice(0, 28)}${lastPhrase.length > 28 ? '…' : ''}”` : 'No dictation yet',
        disabled: !lastPhrase,
        onClick: () => {
          if (lastPhrase) emitTextString(lastPhrase, false)
        },
      },
      {
        label: `Dictation history (${dictationHistory.length})`,
        disabled: dictationHistory.length === 0,
        onClick: () => {
          if (dictationHistory[0]) startDictation(dictationHistory[0])
        },
      },
    ]
    for (const item of items) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'rkbd-pop-item' + (item.active ? ' mic-live' : '')
      btn.disabled = Boolean(item.disabled)
      const col = document.createElement('div')
      col.className = 'rkbd-pop-col'
      const titleEl = document.createElement('b')
      titleEl.textContent = item.label
      col.appendChild(titleEl)
      if (item.sub) {
        const subEl = document.createElement('small')
        subEl.textContent = item.sub
        col.appendChild(subEl)
      }
      btn.appendChild(col)
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        closePopovers()
        item.onClick()
      })
      micMenuEl.appendChild(btn)
    }
  }

  const currentBuilderDraftStep = (): ShortcutStep => ({
    key: builderSelectedKey.key,
    code: builderSelectedKey.code,
    output: buildCharOutput(builderSelectedKey.output, {
      shift: builderMods.has('shift') ? 'oneShot' : 'off',
      control: builderMods.has('control') ? 'oneShot' : 'off',
      alternate: builderMods.has('alternate') ? 'oneShot' : 'off',
      command: builderMods.has('command') ? 'oneShot' : 'off',
      function: builderMods.has('function') ? 'oneShot' : 'off',
    }),
    mods: (['function', 'control', 'alternate', 'shift', 'command'] as Modifier[]).filter((m) => builderMods.has(m)),
  })

  const renderShortcutBuilder = () => {
    builderEl.hidden = !builderOpen
    if (!builderOpen) return
    const steps = [...builderSteps, currentBuilderDraftStep()]
    const previewGlyph = steps.map(formatStepGlyph).join(' → ')

    builderEl.innerHTML = ''
    const head = document.createElement('div')
    head.className = 'rkbd-sb-head'
    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'rkbd-sb-pill'
    cancelBtn.textContent = 'Cancel'
    cancelBtn.addEventListener('click', () => closeShortcutBuilder())

    const title = document.createElement('b')
    title.textContent = 'New shortcut'

    const addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.className = 'rkbd-sb-pill primary'
    addBtn.textContent = 'Add'
    addBtn.addEventListener('click', () => {
      const label = builderLabel.trim() || previewGlyph
      const preset: ShortcutPreset = {
        id: 'custom-' + Date.now(),
        label,
        title: previewGlyph,
        steps,
      }
      customShortcuts = [...customShortcuts, preset]
      saveCustomShortcuts(customShortcuts)
      closeShortcutBuilder()
      renderAccessoryBar()
      if (commandGridOpen) renderCommandGridTiles()
    })
    head.append(cancelBtn, title, addBtn)

    // Live Preview + Try It
    const previewRow = document.createElement('div')
    previewRow.className = 'rkbd-sb-preview'
    const previewBadge = document.createElement('span')
    previewBadge.className = 'rkbd-sb-chord'
    previewBadge.textContent = previewGlyph
    const tryBtn = document.createElement('button')
    tryBtn.type = 'button'
    tryBtn.className = 'rkbd-sb-try'
    tryBtn.textContent = 'Try it'
    tryBtn.addEventListener('click', () => {
      fireShortcutPreset({id: 'try', label: previewGlyph, steps})
    })
    previewRow.append(previewBadge, tryBtn)

    // Hold Modifiers Row (5 tactile keycaps)
    const modLabel = document.createElement('div')
    modLabel.className = 'rkbd-sb-label'
    modLabel.textContent = 'Hold'
    const modRow = document.createElement('div')
    modRow.className = 'rkbd-sb-mods'
    const modDefs: [Modifier, string, string][] = [
      ['function', '🌐', 'fn'],
      ['control', '⌃', 'ctrl'],
      ['alternate', '⌥', 'opt'],
      ['shift', '⇧', 'shift'],
      ['command', '⌘', 'cmd'],
    ]
    for (const [m, glyph, label] of modDefs) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'rkbd-sb-mod' + (builderMods.has(m) ? ' on' : '')
      btn.dataset.sbMod = m
      btn.innerHTML = `<span class="m-sym">${glyph}</span><span class="m-txt">${label}</span>`
      btn.addEventListener('click', () => {
        if (builderMods.has(m)) builderMods.delete(m)
        else builderMods.add(m)
        renderShortcutBuilder()
      })
      modRow.appendChild(btn)
    }

    // Then press segmented tabs + keycaps
    const pressLabel = document.createElement('div')
    pressLabel.className = 'rkbd-sb-label'
    pressLabel.textContent = 'Then press'
    const tabBar = document.createElement('div')
    tabBar.className = 'rkbd-sb-tabs'
    for (const tabName of Object.keys(SHORTCUT_BUILDER_TABS) as (keyof typeof SHORTCUT_BUILDER_TABS)[]) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'rkbd-sb-tab' + (builderTab === tabName ? ' on' : '')
      btn.textContent = tabName
      btn.addEventListener('click', () => {
        builderTab = tabName
        renderShortcutBuilder()
      })
      tabBar.appendChild(btn)
    }

    const keyGrid = document.createElement('div')
    keyGrid.className = 'rkbd-sb-keys'
    for (const k of SHORTCUT_BUILDER_TABS[builderTab]) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'rkbd-sb-key' + (builderSelectedKey.code === k.code ? ' on' : '')
      btn.textContent = k.label
      btn.addEventListener('click', () => {
        builderSelectedKey = k
        renderShortcutBuilder()
      })
      keyGrid.appendChild(btn)
    }

    // Multi-step + custom label footer
    const foot = document.createElement('div')
    foot.className = 'rkbd-sb-foot'
    const labelInput = document.createElement('input')
    labelInput.type = 'text'
    labelInput.className = 'rkbd-sb-input'
    labelInput.placeholder = `Button label (default: ${previewGlyph})`
    labelInput.value = builderLabel
    labelInput.addEventListener('input', () => {
      builderLabel = labelInput.value
    })
    const addStepBtn = document.createElement('button')
    addStepBtn.type = 'button'
    addStepBtn.className = 'rkbd-sb-pill'
    addStepBtn.textContent = '+ Add a step'
    addStepBtn.addEventListener('click', () => {
      builderSteps = [...builderSteps, currentBuilderDraftStep()]
      renderShortcutBuilder()
    })
    foot.append(labelInput, addStepBtn)

    builderEl.append(head, previewRow, modLabel, modRow, pressLabel, tabBar, keyGrid, foot)
  }

  const openShortcutBuilder = () => {
    closePopovers()
    builderOpen = true
    builderSteps = []
    builderLabel = ''
    renderShortcutBuilder()
  }

  const closeShortcutBuilder = () => {
    builderOpen = false
    builderEl.hidden = true
  }

  const bindMicButton = (btn: HTMLButtonElement) => {
    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
      micHoldFired = false
      if (micHoldTimer) clearTimeout(micHoldTimer)
      micHoldTimer = setTimeout(() => {
        micHoldFired = true
        buzz(12)
        moreMenuOpen = false
        moreMenuEl.hidden = true
        micMenuOpen = !micMenuOpen
        renderMicMenu()
      }, MIC_LONG_PRESS_MS)
    })
    const clearMicTimer = () => {
      if (micHoldTimer) {
        clearTimeout(micHoldTimer)
        micHoldTimer = null
      }
    }
    btn.addEventListener('pointerup', clearMicTimer)
    btn.addEventListener('pointercancel', clearMicTimer)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      clearMicTimer()
      if (micHoldFired) {
        micHoldFired = false
        return
      }
      if (dictating) commitDictation(false)
      else startDictation()
    })
  }

  const renderAccessoryBar = () => {
    accessoryEl.hidden = !showAccessoryBar
    if (!showAccessoryBar) return
    accessoryEl.innerHTML = ''
    const app = currentAppPreset()

    if (activeVariant === 'clamshell') {
      // Clamshell Top Accessory Strip:
      // [optional EN ⌄ while dictating] [Real working quick actions + custom shortcuts + (+)] ━━━ (🎙️) [⊞] [↩] [◫/⌄] [•••]
      const left = document.createElement('div')
      left.className = 'rkbd-acc-group left'

      if (dictating) {
        const langBtn = document.createElement('button')
        langBtn.type = 'button'
        langBtn.className = 'rkbd-lang-chip'
        langBtn.textContent = DICTATION_LANGUAGES[dictationLangIdx].code.slice(0, 2).toUpperCase() + ' ⌄'
        langBtn.title = 'Dictation language'
        langBtn.setAttribute('aria-label', 'Switch dictation language')
        langBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          cycleDictationLanguage()
        })
        left.appendChild(langBtn)
      }

      const actionStrip = document.createElement('div')
      actionStrip.className = 'rkbd-action-strip'

      const actionScroll = document.createElement('div')
      actionScroll.className = 'rkbd-action-scroll'
      actionScroll.setAttribute('role', 'toolbar')
      actionScroll.setAttribute(
        'aria-label',
        outputMode === 'desktop' ? 'Mac quick shortcuts' : 'Terminal quick actions',
      )

      const builtInActions = outputMode === 'desktop' ? CLAMSHELL_DESKTOP_ACTIONS : CLAMSHELL_TERMINAL_ACTIONS
      for (const sc of builtInActions) {
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.className = 'rkbd-action-chip'
        chip.dataset.actionId = sc.id
        chip.textContent = sc.label
        chip.title = sc.title || sc.label
        chip.setAttribute('aria-label', sc.title || sc.label)
        chip.addEventListener('click', (e) => {
          e.stopPropagation()
          fireShortcutPreset(sc)
        })
        actionScroll.appendChild(chip)
      }

      if (outputMode === 'terminal') {
        const pasteBtn = document.createElement('button')
        pasteBtn.type = 'button'
        pasteBtn.className = 'rkbd-action-chip paste'
        pasteBtn.dataset.actionId = 'term-paste'
        pasteBtn.title = 'Paste from clipboard'
        pasteBtn.setAttribute('aria-label', 'Paste from clipboard')
        pasteBtn.innerHTML = `${ICONS.paste}<span>Paste</span>`
        pasteBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          void pasteFromClipboard()
        })
        actionScroll.appendChild(pasteBtn)
      }

      for (const sc of customShortcuts) {
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.className = 'rkbd-action-chip custom'
        chip.dataset.shortcutId = sc.id
        chip.textContent = sc.label
        chip.title = sc.title || sc.label
        chip.setAttribute('aria-label', sc.title || sc.label)
        chip.addEventListener('click', (e) => {
          e.stopPropagation()
          fireShortcutPreset(sc)
        })
        actionScroll.appendChild(chip)
      }

      const syncFadeEdges = () => {
        const maxScroll = actionScroll.scrollWidth - actionScroll.clientWidth
        actionScroll.classList.toggle('fade-left', actionScroll.scrollLeft > 4)
        actionScroll.classList.toggle('fade-right', maxScroll - actionScroll.scrollLeft > 4)
      }
      actionScroll.addEventListener('scroll', syncFadeEdges, {passive: true})
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncFadeEdges)

      const addBtn = document.createElement('button')
      addBtn.type = 'button'
      addBtn.className = 'rkbd-action-chip add'
      addBtn.dataset.actionId = 'new-shortcut'
      addBtn.title = 'New custom shortcut'
      addBtn.setAttribute('aria-label', 'New shortcut')
      addBtn.innerHTML = ICONS.plus
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        openShortcutBuilder()
      })

      actionStrip.append(actionScroll, addBtn)
      left.appendChild(actionStrip)

      const right = document.createElement('div')
      right.className = 'rkbd-acc-group right'

      if (dictating) {
        const commitCap = document.createElement('div')
        commitCap.className = 'rkbd-commit-capsule'
        const cancelBtn = document.createElement('button')
        cancelBtn.type = 'button'
        cancelBtn.className = 'rkbd-commit-btn cancel'
        cancelBtn.setAttribute('aria-label', 'Cancel dictation')
        cancelBtn.innerHTML = ICONS.close
        cancelBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          cancelDictation()
        })
        const retBtn = document.createElement('button')
        retBtn.type = 'button'
        retBtn.className = 'rkbd-commit-btn return'
        retBtn.setAttribute('aria-label', 'Commit dictation and press Return')
        retBtn.innerHTML = ICONS.enter
        retBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          commitDictation(true)
        })
        const okBtn = document.createElement('button')
        okBtn.type = 'button'
        okBtn.className = 'rkbd-commit-btn ok'
        okBtn.setAttribute('aria-label', 'Commit dictation')
        okBtn.innerHTML = ICONS.check
        okBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          commitDictation(false)
        })
        commitCap.append(cancelBtn, retBtn, okBtn)
        right.appendChild(commitCap)
      } else {
        const micBtn = document.createElement('button')
        micBtn.type = 'button'
        micBtn.className = 'rkbd-acc-btn mic clamshell-mic'
        micBtn.setAttribute('aria-label', 'Start dictation')
        micBtn.title = 'Voice typing · Hold for history'
        micBtn.innerHTML = ICONS.mic
        bindMicButton(micBtn)
        right.appendChild(micBtn)
      }

      const gridBtn = document.createElement('button')
      gridBtn.type = 'button'
      gridBtn.className = 'rkbd-acc-btn' + (commandGridOpen ? ' active' : '')
      gridBtn.setAttribute('aria-label', 'App commands & Builder')
      gridBtn.setAttribute('aria-pressed', commandGridOpen ? 'true' : 'false')
      gridBtn.title = 'App commands & Shortcut Builder'
      gridBtn.innerHTML = ICONS.grid
      gridBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        toggleCommandGrid()
      })

      const retBtn = document.createElement('button')
      retBtn.type = 'button'
      retBtn.className = 'rkbd-acc-btn'
      retBtn.setAttribute('aria-label', 'Return')
      retBtn.title = 'Return'
      retBtn.innerHTML = ICONS.enter
      retBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        handleSpecialAction('enter')
      })

      const padBtn = document.createElement('button')
      padBtn.type = 'button'
      padBtn.className = 'rkbd-acc-btn'
      padBtn.setAttribute('aria-label', onToggleTrackpad ? 'Toggle trackpad' : 'Hide keyboard')
      padBtn.title = onToggleTrackpad ? 'Switch to Trackpad' : 'Hide keyboard'
      padBtn.innerHTML = onToggleTrackpad ? ICONS.trackpad : ICONS.dismiss
      padBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        if (onToggleTrackpad) onToggleTrackpad()
        else onDismiss()
      })

      const moreBtn = document.createElement('button')
      moreBtn.type = 'button'
      moreBtn.className = 'rkbd-acc-btn more'
      moreBtn.setAttribute('aria-label', 'Keyboard options')
      moreBtn.innerHTML = ICONS.ellipsis
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        micMenuOpen = false
        micMenuEl.hidden = true
        moreMenuOpen = !moreMenuOpen
        renderMoreMenu()
      })

      right.append(gridBtn, retBtn, padBtn, moreBtn)
      accessoryEl.append(left, right)
      return
    }

    // Compact Portrait Top Accessory Strip (Spec 3.5 States 1 & 2):
    // [ ••• ]   [ >_ | ⌘T | ⌘W | ⌘K | ⌄ ]   [ 🎙️ ] [ 👆▭ ]
    // Dictating: [ ••• ] [ >_ | ⌘T | ⌄ ] [ × | ↵ | (✓) ] [ 👆▭ ]
    const moreBtn = document.createElement('button')
    moreBtn.type = 'button'
    moreBtn.className = 'rkbd-acc-btn more'
    moreBtn.setAttribute('aria-label', 'Keyboard menu')
    moreBtn.innerHTML = ICONS.ellipsis
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      micMenuOpen = false
      micMenuEl.hidden = true
      moreMenuOpen = !moreMenuOpen
      renderMoreMenu()
    })

    const appCapsule = document.createElement('div')
    appCapsule.className = 'rkbd-app-capsule' + (dictating ? ' compressed' : '')

    const appIco = document.createElement('span')
    appIco.className = 'rkbd-app-ico' + (commandGridOpen ? ' active' : '')
    appIco.style.setProperty('--app-accent', app.accent)
    appIco.title = `${app.name} commands`
    appIco.setAttribute('role', 'button')
    appIco.setAttribute('tabindex', '0')
    appIco.setAttribute('aria-label', `${app.name} commands`)
    appIco.setAttribute('aria-pressed', commandGridOpen ? 'true' : 'false')
    appIco.innerHTML = APP_ICONS[app.icon]
    appIco.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleCommandGrid()
    })
    appIco.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        toggleCommandGrid()
      }
    })
    appCapsule.appendChild(appIco)

    const allShortcuts = [...app.shortcuts, ...customShortcuts]
    const visibleShortcuts = allShortcuts.slice(0, dictating ? 1 : 3)
    for (const sc of visibleShortcuts) {
      const scBtn = document.createElement('button')
      scBtn.type = 'button'
      scBtn.className = 'rkbd-sc-btn'
      scBtn.dataset.shortcutId = sc.id
      scBtn.textContent = sc.label
      scBtn.title = sc.title || sc.label
      scBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        fireShortcutPreset(sc)
      })
      appCapsule.appendChild(scBtn)
    }

    const chevBtn = document.createElement('button')
    chevBtn.type = 'button'
    chevBtn.className = 'rkbd-sc-chev' + (drawerOpen ? ' open' : '')
    chevBtn.setAttribute('aria-label', 'More app shortcuts')
    chevBtn.innerHTML = ICONS.chevronDown
    chevBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      drawerOpen = !drawerOpen
      renderDrawer()
      renderAccessoryBar()
    })
    appCapsule.appendChild(chevBtn)

    const right = document.createElement('div')
    right.className = 'rkbd-acc-group right'

    if (dictating) {
      const commitCap = document.createElement('div')
      commitCap.className = 'rkbd-commit-capsule'
      const cancelBtn = document.createElement('button')
      cancelBtn.type = 'button'
      cancelBtn.className = 'rkbd-commit-btn cancel'
      cancelBtn.setAttribute('aria-label', 'Cancel dictation')
      cancelBtn.innerHTML = ICONS.close
      cancelBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        cancelDictation()
      })
      const retBtn = document.createElement('button')
      retBtn.type = 'button'
      retBtn.className = 'rkbd-commit-btn return'
      retBtn.setAttribute('aria-label', 'Commit dictation and press Return')
      retBtn.innerHTML = ICONS.enter
      retBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        commitDictation(true)
      })
      const okBtn = document.createElement('button')
      okBtn.type = 'button'
      okBtn.className = 'rkbd-commit-btn ok'
      okBtn.setAttribute('aria-label', 'Commit dictation')
      okBtn.innerHTML = ICONS.check
      okBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        commitDictation(false)
      })
      commitCap.append(cancelBtn, retBtn, okBtn)
      right.appendChild(commitCap)
    } else {
      const micBtn = document.createElement('button')
      micBtn.type = 'button'
      micBtn.className = 'rkbd-acc-btn mic'
      micBtn.setAttribute('aria-label', 'Start dictation')
      micBtn.title = 'Voice typing · Hold for history'
      micBtn.innerHTML = ICONS.mic
      bindMicButton(micBtn)
      right.appendChild(micBtn)
    }

    const padBtn = document.createElement('button')
    padBtn.type = 'button'
    padBtn.className = 'rkbd-acc-btn pad-toggle'
    padBtn.setAttribute('aria-label', onToggleTrackpad ? 'Switch to trackpad' : 'Hide keyboard')
    padBtn.title = onToggleTrackpad ? 'Switch to Trackpad' : 'Hide keyboard'
    padBtn.innerHTML = onToggleTrackpad ? ICONS.trackpad : ICONS.dismiss
    padBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (onToggleTrackpad) onToggleTrackpad()
      else onDismiss()
    })
    right.appendChild(padBtn)

    accessoryEl.append(moreBtn, appCapsule, right)
  }

  // Grabber click / swipe-down to dismiss
  let grabStartY = 0
  grabberEl.addEventListener('pointerdown', (e) => {
    grabStartY = e.clientY
  })
  grabberEl.addEventListener('pointerup', (e) => {
    if (e.clientY - grabStartY > 24) onDismiss()
  })
  grabberEl.addEventListener('click', (e) => {
    e.stopPropagation()
    onDismiss()
  })

  // ---------- Modifier State & Keycap Synchronization ----------
  const consumeOneShot = () => {
    let changed = false
    for (const name of ['shift', 'control', 'alternate', 'command', 'function'] as const) {
      if (modifiers[name] === 'oneShot') {
        modifiers[name] = transitions.consume[modifiers[name]]
        changed = true
      }
    }
    if (changed) syncUI()
  }

  const clearShiftHold = () => {
    if (shiftHold.timeout) clearTimeout(shiftHold.timeout)
    shiftHold = {timeout: null, fired: false, pointerId: null}
  }

  const clearRepeat = (pointerId: number) => {
    const st = repeatTimers.get(pointerId)
    if (!st) return
    if (st.timeout) clearTimeout(st.timeout)
    if (st.interval) clearInterval(st.interval)
    repeatTimers.delete(pointerId)
  }

  let displayed = effectiveMods()
  let displayedCaps = capsLockOn
  let initialized = false

  const syncUI = () => {
    const eff = effectiveMods()
    const layout = activeLayout()
    if (
      initialized &&
      eff.shift === displayed.shift &&
      eff.function === displayed.function &&
      eff.command === displayed.command &&
      eff.control === displayed.control &&
      eff.alternate === displayed.alternate &&
      capsLockOn === displayedCaps
    ) {
      return
    }
    const uppercase = layout.hardwareUppercase && opts.hardwareUppercase !== false
    const prevUpper = uppercase || isOn(displayed.shift) || displayedCaps
    const nextUpper = uppercase || isOn(eff.shift) || capsLockOn
    const shiftActive = isOn(eff.shift)
    const fnActive = isOn(eff.function)
    const cmdActive = isOn(eff.command)

    if (!initialized || nextUpper !== prevUpper) {
      for (const {el, key} of letterRefs) {
        el.textContent = nextUpper ? key.toUpperCase() : key
      }
    }
    if (!initialized || shiftActive !== isOn(displayed.shift)) {
      container.dataset.shifted = shiftActive ? '1' : '0'
      for (const {el, glyph} of shiftAltRefs) {
        el.textContent = shiftActive && glyph.shiftLabel ? glyph.shiftLabel : glyph.label
      }
    }
    if (!initialized || capsLockOn !== displayedCaps) {
      container.dataset.caps = capsLockOn ? '1' : '0'
    }
    if (!initialized || (eff.shift === 'locked') !== (displayed.shift === 'locked')) {
      for (const el of shiftFaceEls) {
        el.textContent = eff.shift === 'locked' ? '⇪' : '⇧'
      }
    }
    if (!initialized || fnActive !== isOn(displayed.function)) {
      for (const {el, glyph} of fnAltRefs) {
        el.textContent = fnActive && glyph.fnLabel ? glyph.fnLabel : glyph.label
      }
      if (backspaceFaceEl && activeVariant === 'compact') {
        backspaceFaceEl.innerHTML = fnActive ? ICONS.forwardDelete : ICONS.delete
      }
      for (const {el, cell} of mediaRefs) {
        if (fnActive && cell.fnText) {
          el.classList.remove('has-icon')
          el.textContent = cell.fnText
        } else if (cell.mediaIcon && ICONS[cell.mediaIcon]) {
          el.classList.add('has-icon')
          el.innerHTML = ICONS[cell.mediaIcon]
        }
      }
    }

    initialized = true
    displayed = eff
    displayedCaps = capsLockOn

    const modState = (primary: Mode, secondary: Mode = 'off') => {
      if (primary === 'locked' || secondary === 'locked') return 'locked'
      if (isOn(primary) || isOn(secondary)) return 'on'
      return 'off'
    }

    for (const el of modElsByAction.shift) el.dataset.state = modState(eff.shift)
    for (const el of modElsByAction.control) {
      el.dataset.state = activeVariant === 'compact' ? modState(eff.control, eff.function) : modState(eff.control)
    }
    for (const el of modElsByAction.alternate) el.dataset.state = modState(eff.alternate)
    for (const el of modElsByAction.command) el.dataset.state = modState(eff.command)
    for (const el of modElsByAction.function) el.dataset.state = modState(eff.function)
    for (const el of capsEls) el.dataset.state = capsLockOn ? 'locked' : 'off'

    if (controlSubEl) controlSubEl.dataset.active = fnActive ? '1' : '0'
    if (commandSubEl) commandSubEl.dataset.active = cmdActive ? '1' : '0'
  }

  const calloutLabelFor = (gesture: Gesture) => {
    const eff = effectiveMods()
    const shiftActive = isOn(eff.shift)
    const fnActive = isOn(eff.function)
    const cell = gesture.activeCell
    if (cell.type === 'char') {
      const glyph = gesture.selected ?? cell.center
      if (fnActive && glyph.fnLabel && glyph.fnName) {
        return `${glyph.fnLabel} ${glyph.fnName}`
      }
      if (shiftActive && glyph.shiftName) {
        return glyph.shiftName
      }
      if (shiftActive && glyph === cell.center && glyph.shiftedLabel) {
        return glyph.shiftedLabel
      }
      if ((shiftActive || capsLockOn) && glyph === cell.center && /^[a-z]$/.test(glyph.label)) {
        return glyph.label.toUpperCase()
      }
      return glyph.name ?? glyph.label
    }
    if (cell.action === 'shift') {
      return shiftHold.fired && shiftHold.pointerId === gesture.pointerId
        ? 'caps lock'
        : modifiers.shift === 'off'
          ? 'shift'
          : 'off'
    }
    if (cell.action === 'backspace' && fnActive) {
      return '⌦ del'
    }
    if (gesture.selected != null) {
      const altAction = gesture.selected.action
      return altAction ? (MODIFIER_POPUP_LABEL[altAction] ?? gesture.selected.label) : gesture.selected.label
    }
    return cell.label
  }

  const syncCallouts = () => {
    // Clamshell uses electric-blue backlit LED glow rather than floating popups unless sliding a corner alternate
    if (!getPreview()) {
      for (const [, el] of callouts) el.remove()
      callouts.clear()
      return
    }
    let cr: DOMRect | undefined
    for (const [pid, el] of callouts) {
      if (!gestures.has(pid)) {
        el.remove()
        callouts.delete(pid)
      }
    }
    for (const [pid, g] of gestures) {
      if (activeVariant === 'clamshell' && !g.selectedDir) continue
      if (previewTimers.has(pid) && !g.selectedDir && g.keyId === g.activeKeyId) continue
      cr ??= keywellEl.getBoundingClientRect()
      const text = calloutLabelFor(g)
      if (!text) continue
      let el = callouts.get(pid)
      if (!el) {
        el = document.createElement('div')
        el.className = 'rkbd-callout'
        calloutLayer.appendChild(el)
        callouts.set(pid, el)
      }
      if (el.textContent !== text) el.textContent = text
      const rect = g.activeRect
      const estW = Math.max(rect.width + 16, Math.ceil(text.length * 13) + 22)
      const half = estW / 2
      const cx = rect.left - cr.left + rect.width / 2
      const clampedX = cr.width > estW ? Math.max(half, Math.min(cr.width - half, cx)) : cr.width / 2
      const top = rect.top - cr.top - 8
      el.style.cssText = `left:${clampedX}px;top:${top}px`
    }
  }

  const setKeyVisual = (keyId: string, down: boolean, cornerDir: string) => {
    const el = keyEls.get(keyId)
    if (!el) return
    el.classList.toggle('down', down)
    if (cornerDir) el.dataset.corner = cornerDir
    else delete el.dataset.corner
  }

  const refreshActiveVisuals = () => {
    const activeByKey = new Map<string, string>()
    for (const g of gestures.values()) {
      activeByKey.set(g.activeKeyId, g.selectedDir || '')
    }
    for (const [keyId] of keyEls) {
      if (activeByKey.has(keyId)) {
        setKeyVisual(keyId, true, activeByKey.get(keyId) ?? '')
      } else {
        setKeyVisual(keyId, false, '')
      }
    }
    syncCallouts()
  }

  const buildKeyHits = () => {
    keyHits.clear()
    let minUnit = Number.POSITIVE_INFINITY
    for (const [keyId, el] of keyEls) {
      const cell = keyCells.get(keyId)
      if (!cell) continue
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0 && (cell.grow ?? 1) <= 1 && !cell.halfHeight) {
        minUnit = Math.min(minUnit, r.width, r.height)
      }
      keyHits.set(keyId, {
        keyId,
        cell,
        rect: {left: r.left, top: r.top, width: r.width, height: r.height},
      })
    }
    if (Number.isFinite(minUnit) && minUnit > 0) nominalUnitPx = minUnit
    const cr = gridEl.getBoundingClientRect()
    const sig = `${Math.round(cr.width)}x${Math.round(cr.height)}:${activeVariant}:${activeLayer}`
    if (lastLayoutSig && lastLayoutSig !== sig) {
      touchOffset.x = 0
      touchOffset.y = 0
    }
    lastLayoutSig = sig
  }

  const hasCommandModifier = () => {
    const eff = effectiveMods()
    return isOn(eff.control) || isOn(eff.alternate) || isOn(eff.command) || isOn(eff.function)
  }

  const currentMaxBonus = () => Math.min(DYNAMIC_MAX_BONUS_PX, nominalUnitPx * DYNAMIC_BONUS_RATIO)

  const pendingTypedChars = () => {
    if (gestures.size === 0) return ''
    let out = ''
    for (const g of gestures.values()) {
      if (g.activeCell.type !== 'char') continue
      const glyph = g.selected ?? g.activeCell.center
      const seq = typeof glyph === 'string' ? glyph : glyph?.output
      if (typeof seq === 'string' && seq.length === 1) {
        const code = seq.charCodeAt(0)
        if (code >= 0x20 && code <= 0x7e) out += seq
      }
    }
    return out
  }

  const findNearestKey = (clientX: number, clientY: number, allowDynamic = false) => {
    const useDynamic = allowDynamic && getDynamicZones() && !hasCommandModifier()
    const bonuses = useDynamic ? tapModel.predict(currentMaxBonus(), pendingTypedChars()) : null
    return resolveKeyHit(clientX, clientY, keyHits.values(), {
      useDynamic,
      bonuses,
      offset: touchOffset,
    })
  }

  const updateTouchOffset = (rawX: number, rawY: number, targetRect: Rect, alpha: number, maxSample: number) => {
    const cx = targetRect.left + targetRect.width / 2
    const cy = targetRect.top + targetRect.height / 2
    const dx = maxSample ? clampNum(rawX - cx, -maxSample, maxSample) : rawX - cx
    const dy = maxSample ? clampNum(rawY - cy, -maxSample, maxSample) : rawY - cy
    touchOffset.x = clampNum(touchOffset.x * (1 - alpha) + dx * alpha, -TOUCH_OFFSET_MAX_X, TOUCH_OFFSET_MAX_X)
    touchOffset.y = clampNum(touchOffset.y * (1 - alpha) + dy * alpha, -TOUCH_OFFSET_MAX_Y, TOUCH_OFFSET_MAX_Y)
  }

  const emitCharGesture = (cell: CharCell, glyph: Glyph) => {
    const eff = effectiveMods()
    const modsForLetter =
      capsLockOn && !isOn(eff.shift) && /^[a-z]$/.test(glyph.output)
        ? {...eff, shift: 'oneShot' as Mode}
        : eff
    if (outputMode === 'desktop' && emitHw) {
      const hw = buildHardwareKeyForChar(cell, glyph, modsForLetter)
      emitHw('keydown', hw)
      emitHw('keyup', hw)
    } else {
      const out = buildCharOutput(glyph, modsForLetter)
      tapModel.recordOutput(out, eff)
      emit(out)
    }
  }

  const fireRepeat = (pointerId: number) => {
    const g = gestures.get(pointerId)
    if (!g) return
    const eff = effectiveMods()
    if (g.activeCell.type === 'char') {
      emitCharGesture(g.activeCell, g.selected ?? g.activeCell.center)
    } else if (g.activeCell.type === 'special' && !g.selected?.action) {
      if (outputMode === 'desktop' && emitHw) {
        const hw = buildHardwareKeyForSpecial(g.activeCell, eff)
        if (hw) {
          emitHw('keydown', hw)
          emitHw('keyup', hw)
        }
      } else {
        const seq = buildSpecialOutput(g.activeCell.action, eff, {
          kittyKeyboardFlags: getKittyFlags(),
          fnOutput: g.activeCell.fnOutput,
        })
        if (seq) {
          if (g.activeCell.action === 'backspace') tapModel.recordBackspace(eff)
          else tapModel.recordOutput(seq, eff)
          emit(seq)
        }
      }
    }
  }

  const startRepeat = (pointerId: number) => {
    if (!getRepeat()) return
    const st: Repeat = {timeout: null, interval: null, fired: false}
    st.timeout = setTimeout(() => {
      if (!gestures.has(pointerId)) return
      st.fired = true
      fireRepeat(pointerId)
      st.interval = setInterval(() => {
        if (!gestures.has(pointerId)) {
          clearRepeat(pointerId)
          return
        }
        fireRepeat(pointerId)
      }, REPEAT_INTERVAL_MS)
    }, REPEAT_INITIAL_DELAY_MS)
    repeatTimers.set(pointerId, st)
  }

  const handleSpecialAction = (action: Action, cell?: SpecialCell) => {
    switch (action) {
      case 'shift':
        modifiers.shift = transitions.shiftTap[modifiers.shift]
        syncUI()
        return
      case 'control':
        modifiers.control = transitions.tap[modifiers.control]
        syncUI()
        return
      case 'alternate':
        modifiers.alternate = transitions.tap[modifiers.alternate]
        syncUI()
        return
      case 'command':
        modifiers.command = transitions.tap[modifiers.command]
        syncUI()
        return
      case 'function':
        modifiers.function = transitions.tap[modifiers.function]
        syncUI()
        return
      case 'capslock':
        capsLockOn = !capsLockOn
        if (outputMode === 'desktop' && emitHw) {
          const ev: HardwareKeyEvent = {
            key: 'CapsLock',
            code: 'CapsLock',
            shiftKey: false,
            ctrlKey: false,
            altKey: false,
            metaKey: false,
          }
          emitHw('keydown', ev)
          emitHw('keyup', ev)
        }
        syncUI()
        return
      case 'symbols':
        setLayer(activeLayer === 'symbols' ? 'primary' : 'symbols')
        return
      case 'attach-image':
        onAttachImage()
        return
      case 'keyboard-settings':
        onSettings()
        return
      case 'dismiss':
        onDismiss()
        return
      case 'media-dictation': {
        const eff = effectiveMods()
        if (!isOn(eff.function)) {
          if (dictating) commitDictation(false)
          else startDictation()
          return
        }
        break
      }
      default:
        break
    }

    const eff = effectiveMods()
    if (action.startsWith('media-') && !isOn(eff.function)) {
      if (opts.onMediaAction) {
        onMediaAction(action)
        consumeOneShot()
        return
      }
      if (outputMode === 'desktop' && emitHw && cell) {
        const hw = buildHardwareKeyForSpecial(cell, eff)
        if (hw) {
          emitHw('keydown', hw)
          emitHw('keyup', hw)
        }
      }
      consumeOneShot()
      return
    }

    if (outputMode === 'desktop' && emitHw) {
      const hw = cell
        ? buildHardwareKeyForSpecial(cell, eff)
        : action === 'enter'
          ? {key: 'Enter', code: 'Enter', shiftKey: isOn(eff.shift), ctrlKey: isOn(eff.control), altKey: isOn(eff.alternate), metaKey: isOn(eff.command)}
          : action === 'backspace'
            ? {key: 'Backspace', code: 'Backspace', shiftKey: isOn(eff.shift), ctrlKey: isOn(eff.control), altKey: isOn(eff.alternate), metaKey: isOn(eff.command)}
            : action === 'escape'
              ? {key: 'Escape', code: 'Escape', shiftKey: isOn(eff.shift), ctrlKey: isOn(eff.control), altKey: isOn(eff.alternate), metaKey: isOn(eff.command)}
              : action === 'tab'
                ? {key: 'Tab', code: 'Tab', shiftKey: isOn(eff.shift), ctrlKey: isOn(eff.control), altKey: isOn(eff.alternate), metaKey: isOn(eff.command)}
                : null
      if (hw) {
        emitHw('keydown', hw)
        emitHw('keyup', hw)
      }
      consumeOneShot()
      return
    }

    const seq = buildSpecialOutput(action, eff, {
      kittyKeyboardFlags: getKittyFlags(),
      fnOutput: cell?.fnOutput,
    })
    if (seq) {
      if (action === 'backspace') tapModel.recordBackspace(eff)
      else tapModel.recordOutput(seq, eff)
      emit(seq)
    }
    consumeOneShot()
  }

  // ---------- Keycap DOM Builder ----------
  const buildKeyElement = (cell: ActiveCell, keyId: string, isMediaRow: boolean): HTMLElement => {
    const keyEl = document.createElement('div')
    const isMod = isAnyModKey(cell) || (cell.type === 'special' && cell.action === 'capslock')
    const isSpace = cell.type === 'char' && (cell.hwCode === 'Space' || cell.center.name === 'space')
    const isDual = cell.type === 'char' && Boolean(cell.dual)
    const isReturn = cell.type === 'special' && cell.action === 'enter'
    const isWordKey =
      cell.type === 'special' &&
      !cell.icon &&
      !cell.mediaIcon &&
      (cell.symbol?.length ?? cell.label.length) > 1

    keyEl.className =
      'rkbd-key' +
      (isMod ? ' mod' : '') +
      (isReturn ? ' primary' : cell.type === 'special' && !isMod ? ' fn' : '') +
      (isSpace ? ' space' : '') +
      (isDual ? ' dual' : '') +
      (isMediaRow ? ' media' : '') +
      (isWordKey ? ' word' : '') +
      (cell.halfHeight ? ' half' : '') +
      (cell.align ? ` align-${cell.align}` : '')
    keyEl.style.flexGrow = String(cell.grow ?? 1)
    keyEl.style.flexBasis = '0'
    keyEl.dataset.keyId = keyId
    keyEl.setAttribute('role', 'button')
    keyEl.setAttribute('aria-label', cell.type === 'char' ? cell.center.name || cell.center.label : cell.label)
    if (isMod) keyEl.dataset.state = 'off'

    if (cell.alternates) {
      for (const dir of ALL_DIRECTIONS) {
        const glyph = cell.alternates[dir]
        if (!glyph) continue
        // Dual keys already display their south shifted symbol inside .dual-sub
        if (isDual && dir === 'south') continue
        const sub = document.createElement('i')
        sub.className = 'sub ' + DIR_CLASS[dir] + (glyph.icon ? ' has-icon' : '')
        if (glyph.icon && ICONS[glyph.icon]) {
          sub.innerHTML = ICONS[glyph.icon]
        } else {
          sub.textContent = glyph.label
        }
        if (glyph.fnLabel) fnAltRefs.push({el: sub, glyph})
        if (glyph.shiftLabel) shiftAltRefs.push({el: sub, glyph})
        if (glyph.action === 'function') controlSubEl = sub
        if (glyph.action === 'command') commandSubEl = sub
        keyEl.appendChild(sub)
      }
    }

    if (cell.type === 'special' && cell.action === 'capslock') {
      const led = document.createElement('span')
      led.className = 'caps-led'
      led.setAttribute('aria-hidden', 'true')
      keyEl.appendChild(led)
      capsEls.push(keyEl)
    }

    const main = document.createElement('span')
    main.className = 'main' + (cell.icon || cell.mediaIcon ? ' has-icon' : '')
    if (cell.type === 'special' && cell.mediaIcon && ICONS[cell.mediaIcon]) {
      main.innerHTML = ICONS[cell.mediaIcon]
      mediaRefs.push({el: main, cell})
    } else if (cell.icon && ICONS[cell.icon]) {
      main.innerHTML = ICONS[cell.icon]
      if (cell.type === 'special' && cell.action === 'backspace') backspaceFaceEl = main
    } else if (cell.type === 'special' && cell.symbol) {
      main.textContent = cell.symbol
      if (cell.action === 'shift') shiftFaceEls.push(main)
    } else {
      const text = cell.type === 'char' ? cell.center.label : cell.label
      main.textContent = text
      if (cell.type === 'char' && /^[a-z]$/.test(text)) {
        letterRefs.push({el: main, key: text})
      }
    }
    keyEl.appendChild(main)

    if (isDual && cell.type === 'char' && cell.dual) {
      const dualSub = document.createElement('span')
      dualSub.className = 'dual-sub'
      dualSub.textContent = cell.dual.shifted
      keyEl.appendChild(dualSub)
    }

    if (isAnyModKey(cell)) {
      modElsByAction[cell.action].push(keyEl)
    }

    keyEls.set(keyId, keyEl)
    keyCells.set(keyId, cell)
    return keyEl
  }

  const renderGrid = () => {
    const layout = activeLayout()
    gridEl.innerHTML = ''
    keyEls.clear()
    keyCells.clear()
    keyHits.clear()
    letterRefs = []
    fnAltRefs = []
    shiftAltRefs = []
    mediaRefs = []
    modElsByAction = {shift: [], control: [], alternate: [], command: [], function: []}
    capsEls = []
    shiftFaceEls = []
    backspaceFaceEl = null
    controlSubEl = null
    commandSubEl = null
    initialized = false

    for (let rIdx = 0; rIdx < layout.rows.length; rIdx++) {
      const row = layout.rows[rIdx]
      const rowEl = document.createElement('div')
      rowEl.className =
        'rkbd-row' + (row.mediaRow ? ' media-row' : '') + (row.bottomRow ? ' bottom' : '')

      for (let cIdx = 0; cIdx < row.cells.length; cIdx++) {
        const cell = row.cells[cIdx]
        if (cell.type === 'arrow-stack') {
          const stack = document.createElement('div')
          stack.className = 'rkbd-arrow-stack'
          stack.style.flexGrow = String(cell.grow)
          stack.style.flexBasis = '0'
          const upEl = buildKeyElement(cell.up, `${rIdx}-${cIdx}-up`, false)
          const downEl = buildKeyElement(cell.down, `${rIdx}-${cIdx}-down`, false)
          upEl.style.flexGrow = '1'
          downEl.style.flexGrow = '1'
          stack.append(upEl, downEl)
          rowEl.appendChild(stack)
          continue
        }
        const keyEl = buildKeyElement(cell, `${rIdx}-${cIdx}`, Boolean(row.mediaRow))
        rowEl.appendChild(keyEl)
      }
      gridEl.appendChild(rowEl)
    }
    syncUI()
  }

  const releaseHeldFor = (gesture: Gesture) => {
    if (gesture.heldMod) {
      const mod = gesture.heldMod
      heldMods[mod] = Math.max(0, heldMods[mod] - 1)
      gesture.heldMod = null
      if (heldMods[mod] === 0) dispatchHardwareModEdge(mod, false)
    }
  }

  // ---------- Pointer Handling on Keycap Grid ----------
  const onPointerDown = (e: PointerEvent) => {
    closePopovers()
    e.preventDefault()
    try {
      gridEl.setPointerCapture(e.pointerId)
    } catch {}
    buildKeyHits()
    const hit = findNearestKey(e.clientX, e.clientY, true)
    if (!hit) return

    const hitCell = hit.cell as ActiveCell
    const isMod = isAnyModKey(hitCell)
    if (!isMod) {
      for (const g of gestures.values()) {
        if (g.heldMod) g.chordUsed = true
      }
      clearShiftHold()
    }

    const heldMod: Modifier | null = isAnyModKey(hitCell) ? hitCell.action : null
    const gesture: Gesture = {
      pointerId: e.pointerId,
      keyId: hit.keyId,
      cell: hitCell,
      rect: hit.rect,
      startX: e.clientX,
      startY: e.clientY,
      selected: hitCell.type === 'char' ? hitCell.center : null,
      selectedDir: '',
      activeKeyId: hit.keyId,
      activeCell: hitCell,
      activeRect: hit.rect,
      heldMod,
      chordUsed: false,
      hwPressed: null,
    }

    if (gesture.heldMod) {
      const wasZero = heldMods[gesture.heldMod] === 0
      heldMods[gesture.heldMod]++
      if (wasZero) dispatchHardwareModEdge(gesture.heldMod, true)
    }
    gestures.set(e.pointerId, gesture)
    buzz()

    if (getPreview()) {
      const id = e.pointerId
      previewTimers.set(
        id,
        setTimeout(() => {
          previewTimers.delete(id)
          syncCallouts()
        }, 90),
      )
    }

    if (!isMod && !(hitCell.type === 'special' && hitCell.action === 'capslock')) {
      startRepeat(e.pointerId)
    }
    if (hitCell.type === 'special' && hitCell.action === 'shift') {
      clearShiftHold()
      shiftHold.pointerId = e.pointerId
      shiftHold.timeout = setTimeout(() => {
        const cur = gestures.get(e.pointerId)
        if (!cur || cur.chordUsed || cur.activeKeyId !== cur.keyId) return
        shiftHold.fired = true
        modifiers.shift = transitions.holdShift[modifiers.shift]
        buzz(12)
        syncUI()
        syncCallouts()
      }, SHIFT_LONG_PRESS_MS)
    }

    syncUI()
    refreshActiveVisuals()
  }

  const onPointerMove = (e: PointerEvent) => {
    const g = gestures.get(e.pointerId)
    if (!g) return
    e.preventDefault()
    const dx = e.clientX - g.startX
    const dy = e.clientY - g.startY
    const dist = Math.hypot(dx, dy)
    const origCell = g.cell as ActiveCell

    if (dist < SLIDE_THRESHOLD_PX) {
      const defaultSelected = origCell.type === 'char' ? origCell.center : null
      if (g.selected !== defaultSelected || g.activeKeyId !== g.keyId || g.selectedDir !== '') {
        g.selected = defaultSelected
        g.selectedDir = ''
        g.activeKeyId = g.keyId
        g.activeCell = origCell
        g.activeRect = g.rect
        clearRepeat(e.pointerId)
        if (!isAnyModKey(g.activeCell)) startRepeat(e.pointerId)
        refreshActiveVisuals()
      }
      return
    }

    if (shiftHold.pointerId === e.pointerId) clearShiftHold()

    let nextSelected = g.selected
    let nextDir = ''
    let nextKeyId = g.activeKeyId
    let nextCell = g.activeCell
    let nextRect = g.activeRect
    let resolved = false

    if (origCell.alternates) {
      const target = computeSlideTarget(dx, dy, SLIDE_THRESHOLD_PX, origCell.alternates)
      if (target) {
        nextSelected = target.glyph
        nextDir = DIR_CLASS[target.direction]
        nextKeyId = g.keyId
        nextCell = origCell
        nextRect = g.rect
        resolved = true
        if (g.heldMod) {
          releaseHeldFor(g)
          syncUI()
        }
      }
    }

    if (!resolved) {
      const hit = findNearestKey(e.clientX, e.clientY, false)
      if (hit && hit.keyId !== g.keyId) {
        const hitCell = hit.cell as ActiveCell
        nextSelected = hitCell.type === 'char' ? hitCell.center : null
        nextDir = ''
        nextKeyId = hit.keyId
        nextCell = hitCell
        nextRect = hit.rect
        if (g.heldMod) {
          releaseHeldFor(g)
          syncUI()
        }
      } else {
        nextSelected = origCell.type === 'char' ? origCell.center : null
        nextDir = ''
        nextKeyId = g.keyId
        nextCell = origCell
        nextRect = g.rect
      }
    }

    if (nextSelected === g.selected && nextKeyId === g.activeKeyId && nextDir === g.selectedDir) return

    g.selected = nextSelected
    g.selectedDir = nextDir
    g.activeKeyId = nextKeyId
    g.activeCell = nextCell
    g.activeRect = nextRect

    clearRepeat(e.pointerId)
    if (!isAnyModKey(nextCell) && !nextSelected?.action) {
      startRepeat(e.pointerId)
    }
    refreshActiveVisuals()
  }

  const finishPointer = (e: PointerEvent, cancelled: boolean) => {
    const g = gestures.get(e.pointerId)
    const didRepeat = repeatTimers.get(e.pointerId)?.fired ?? false
    clearRepeat(e.pointerId)
    const wasShiftHold = shiftHold.pointerId === e.pointerId && shiftHold.fired
    if (shiftHold.pointerId === e.pointerId) clearShiftHold()
    if (!g) return

    clearTimeout(previewTimers.get(e.pointerId))
    previewTimers.delete(e.pointerId)
    gestures.delete(e.pointerId)

    if (cancelled) {
      releaseHeldFor(g)
      syncUI()
      refreshActiveVisuals()
      return
    }

    if (didRepeat) {
      releaseHeldFor(g)
      consumeOneShot()
      syncUI()
      refreshActiveVisuals()
      return
    }

    const moved = Math.hypot(e.clientX - g.startX, e.clientY - g.startY)
    const isTap = moved < SLIDE_THRESHOLD_PX
    const active = g.activeCell
    const isDragCorrect = g.activeKeyId !== g.keyId

    if (active.type === 'special') {
      releaseHeldFor(g)
      if (active.action === 'shift') {
        if (!g.chordUsed && (isDragCorrect || (isTap && !wasShiftHold))) {
          handleSpecialAction('shift', active)
        }
      } else if (g.selected?.action) {
        handleSpecialAction(g.selected.action)
      } else if (!g.chordUsed && (isDragCorrect || isTap)) {
        handleSpecialAction(active.action, active)
      }
      syncUI()
      refreshActiveVisuals()
      return
    }

    const chosenGlyph = g.selected ?? active.center
    emitCharGesture(active, chosenGlyph)

    if (getDynamicZones() && active.type === 'char' && (active.grow ?? 1) <= 1 && active.hwCode !== 'Space') {
      if (isTap && !isDragCorrect && g.selected === active.center) {
        if (rectSignedDistance(g.startX, g.startY, g.rect) < -2) {
          updateTouchOffset(g.startX, g.startY, g.rect, TOUCH_OFFSET_ALPHA, 0)
        }
      } else if (isDragCorrect && g.activeRect && g.rect) {
        const origCx = g.rect.left + g.rect.width / 2
        const origCy = g.rect.top + g.rect.height / 2
        const nextCx = g.activeRect.left + g.activeRect.width / 2
        const nextCy = g.activeRect.top + g.activeRect.height / 2
        const maxNeighborStep = Math.max(nominalUnitPx * 1.6, 56)
        if (Math.hypot(nextCx - origCx, nextCy - origCy) <= maxNeighborStep) {
          updateTouchOffset(g.startX, g.startY, g.activeRect, TOUCH_OFFSET_CORRECT_ALPHA, 8)
        }
      }
    }
    releaseHeldFor(g)
    consumeOneShot()
    syncUI()
    refreshActiveVisuals()
  }

  const onPointerUp = (e: PointerEvent) => finishPointer(e, false)
  const onPointerCancel = (e: PointerEvent) => finishPointer(e, true)

  gridEl.addEventListener('pointerdown', onPointerDown)
  gridEl.addEventListener('pointermove', onPointerMove)
  gridEl.addEventListener('pointerup', onPointerUp)
  gridEl.addEventListener('pointercancel', onPointerCancel)

  const setVariant = (next: 'auto' | KeyDeckVariant) => {
    variantPref = next
    const resolved = next === 'auto' ? detectAutoVariant(container) : next
    if (resolved !== activeVariant) {
      activeVariant = resolved
      if (activeVariant === 'clamshell') activeLayer = 'primary'
      container.dataset.variant = activeVariant
      container.dataset.layer = activeLayer
      touchOffset.x = 0
      touchOffset.y = 0
      lastLayoutSig = ''
      renderAccessoryBar()
      renderGrid()
      onVariantChange?.(activeVariant)
    }
  }

  const setLayer = (next: KeyDeckLayer) => {
    if (activeVariant === 'clamshell') return
    if (next === activeLayer) return
    activeLayer = next
    container.dataset.layer = activeLayer
    touchOffset.x = 0
    touchOffset.y = 0
    lastLayoutSig = ''
    renderGrid()
  }

  const onWindowResize = () => {
    if (variantPref === 'auto') {
      const detected = detectAutoVariant(container)
      if (detected !== activeVariant) setVariant('auto')
    }
    if (commandGridOpen) {
      measureCommandGridFootprint()
    } else {
      keywellEl.style.minHeight = ''
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onWindowResize)
  }

  const releaseAllModifiers = () => {
    clearShiftHold()
    for (const g of gestures.values()) {
      if (g.heldMod) g.heldMod = null
    }
    for (const name of Object.keys(heldMods) as Modifier[]) {
      const wasHeld = heldMods[name] > 0
      heldMods[name] = 0
      if (wasHeld) dispatchHardwareModEdge(name, false)
    }
    for (const name of Object.keys(modifiers) as Modifier[]) {
      modifiers[name] = transitions.reset[modifiers[name]]
    }
    capsLockOn = false
    syncUI()
  }

  syncDictationTargetUI()
  syncMiniPad()
  renderAccessoryBar()
  renderGrid()

  const applyContextUpdate = (ctx: {
    bundleId?: string | null
    focusGen?: number
    targetLabel?: string
    title?: string
  }) => {
    const hasBundle = 'bundleId' in ctx
    const nextBundle = hasBundle ? normalizeBundle(ctx.bundleId) : currentBundleId
    const nextPreset = hasBundle
      ? nextBundle
        ? resolveAppPreset(nextBundle)
        : defaultFrontmostApp
      : frontmostApp
    const nextFocusGen = typeof ctx.focusGen === 'number' ? ctx.focusGen : currentFocusGen
    const hasTarget = typeof ctx.targetLabel === 'string' || typeof ctx.title === 'string'
    const nextTarget = hasTarget ? ((ctx.targetLabel ?? ctx.title ?? '') as string).trim() : targetLabel

    const bundleChanged = nextBundle !== currentBundleId
    const presetChanged = nextPreset !== frontmostApp
    const focusGenChanged = nextFocusGen !== currentFocusGen
    const targetChanged = nextTarget !== targetLabel

    if ((liveMirrorEnabled || mirroredText.length > 0) && (bundleChanged || focusGenChanged || targetChanged)) {
      discardMirrorAndStopDictation()
    }

    currentBundleId = nextBundle
    frontmostApp = nextPreset
    currentFocusGen = nextFocusGen
    if (hasTarget) {
      targetLabel = nextTarget
      syncDictationTargetUI()
    }

    if (hasBundle && nextBundle == null) {
      setCommandGridOpen(false)
      if (bundleChanged || presetChanged) {
        renderAccessoryBar()
        if (drawerOpen) renderDrawer()
      }
      return
    }

    const tileMetaChanged = bundleChanged || presetChanged || targetChanged
    if (!tileMetaChanged) return
    renderAccessoryBar()
    if (drawerOpen) renderDrawer()
    if (commandGridOpen) renderCommandGridTiles()
  }

  return {
    setScale(scale: Scale) {
      container.dataset.scale = scale || 'normal'
      touchOffset.x = 0
      touchOffset.y = 0
      lastLayoutSig = ''
    },
    setVariant,
    setLayer,
    setFrontmostApp(appIdOrBundle: string | null, focusGen?: number) {
      applyContextUpdate({bundleId: appIdOrBundle, focusGen})
    },
    setContext(ctx: {bundleId?: string | null; focusGen?: number; targetLabel?: string; title?: string}) {
      applyContextUpdate(ctx)
    },
    setLocked(locked: boolean) {
      hostLocked = Boolean(locked)
      container.dataset.locked = hostLocked ? '1' : '0'
      if (hostLocked) {
        if (dictating || recognition || mirroredText.length > 0) {
          discardMirrorAndStopDictation()
        }
        setCommandGridOpen(false)
        closePopovers()
        if (drawerOpen) {
          drawerOpen = false
          renderDrawer()
        }
        releaseAllModifiers()
      }
    },
    setExternalToolbar(enabled: boolean) {
      externalToolbar = Boolean(enabled)
      showAccessoryBar = externalToolbar ? false : baseShowAccessoryBar
      container.dataset.externalToolbar = externalToolbar ? '1' : '0'
      accessoryEl.hidden = !showAccessoryBar
      if (showAccessoryBar) renderAccessoryBar()
    },
    setMiniPad(enabled: boolean) {
      miniPadEnabled = Boolean(enabled)
      syncMiniPad()
    },
    getMiniPadElement(): HTMLElement | null {
      return miniPadEl
    },
    toggleCommandGrid,
    setCommandGridOpen,
    isCommandGridOpen(): boolean {
      return commandGridOpen
    },
    setTargetLabel(label: string) {
      const next = (label || '').trim()
      if ((liveMirrorEnabled || mirroredText.length > 0) && next !== targetLabel) {
        discardMirrorAndStopDictation()
      }
      targetLabel = next
      syncDictationTargetUI()
    },
    setLiveMirror(enabled: boolean) {
      const next = Boolean(enabled)
      if (!next && (dictating || recognition || mirroredText.length > 0)) {
        liveMirrorEnabled = false
        discardMirrorAndStopDictation()
        return
      }
      liveMirrorEnabled = next
      if (liveMirrorEnabled && dictating && dictationTranscript) {
        if (!mirrorOrigin) {
          mirrorOrigin = {bundleId: currentBundleId, focusGen: currentFocusGen, targetLabel}
        }
        syncLiveMirror(dictationTranscript)
      }
    },
    setDictationLanguage,
    cycleDictationLanguage,
    setMacMicActive(active: boolean) {
      const next = Boolean(active)
      if (next && dictating) cancelDictation()
      macMicActive = next
      renderAccessoryBar()
    },
    startDictation,
    setDictationTranscript,
    commitDictation,
    cancelDictation,
    openShortcutBuilder,
    closeShortcutBuilder,
    getState() {
      return {
        variant: activeVariant,
        layer: activeLayer,
        outputMode,
        bundleId: currentBundleId,
        frontmostApp,
        focusGen: currentFocusGen,
        hostLocked,
        externalToolbar,
        commandGridOpen,
        miniPad: miniPadEnabled,
        liveMirror: liveMirrorEnabled,
        targetLabel,
        dictating,
        dictationTranscript,
        dictationLanguage: DICTATION_LANGUAGES[dictationLangIdx].label,
        dictationLanguageCode: DICTATION_LANGUAGES[dictationLangIdx].code,
        macMicActive,
        capsLockOn,
        modifiers: effectiveMods(),
        customShortcuts: [...customShortcuts],
        dictationHistory: [...dictationHistory],
      }
    },
    resetModifiers() {
      releaseAllModifiers()
    },
    releaseAllModifiers,
    resetContext() {
      tapModel.reset()
      touchOffset.x = 0
      touchOffset.y = 0
    },
    getTapZoneState() {
      return {
        history: tapModel.getHistory(),
        offset: {x: touchOffset.x, y: touchOffset.y},
        bonuses: tapModel.predict(currentMaxBonus()),
      }
    },
    destroy() {
      stopSpeechRecognizer()
      clearShiftHold()
      if (micHoldTimer) clearTimeout(micHoldTimer)
      for (const pid of [...repeatTimers.keys()]) clearRepeat(pid)
      for (const t of previewTimers.values()) clearTimeout(t)
      previewTimers.clear()
      gestures.clear()
      for (const el of callouts.values()) el.remove()
      callouts.clear()
      miniPadEl = null
      gridEl.removeEventListener('pointerdown', onPointerDown)
      gridEl.removeEventListener('pointermove', onPointerMove)
      gridEl.removeEventListener('pointerup', onPointerUp)
      gridEl.removeEventListener('pointercancel', onPointerCancel)
      if (typeof window !== 'undefined') window.removeEventListener('resize', onWindowResize)
      container.innerHTML = ''
      container.classList.remove('rkbd', 'rkbd-deck', 'with-minipad', 'cmd-grid-open')
    },
  }
}

export type KeyDeckController = ReturnType<typeof create>
export type {Primary}
