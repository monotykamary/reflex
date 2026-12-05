// Reflex Code Keys — Unexpected-Keyboard-style programmer On-Screen Keyboard
// for mobile terminals, aligned with LocalTerm's 5-row QWERTY + number layout.
//
// Features:
//   - 5-row layout matching LocalTerm: number row + QWERTY + bottom modifiers/space/return
//   - Single-glyph Unicode & SVG corner/edge symbols (zero word overlaps like Home/End/PgUp/PgDn)
//   - Angle-gated 8-direction corner/edge slides with drag-to-correct onto neighboring keys
//   - Spacebar 4-edge arrow navigation (← ↑ → ↓), remapped by fn to ↖ Home / ⇞ PgUp / ↘ End / ⇟ PgDn
//   - Readline-safe editing chords (⌥/⌃+←/→ word nav, ⌘+arrows line boundaries, ⌘+⌫ kill line, fn+⌫ forward delete)
//   - Multi-touch chords, one-shot, locked modifiers, and shift long-press Caps Lock
//   - Key repeat on hold (350ms delay / 60ms interval) and floating magnified callout previews
//   - Corner actions on bottom row: Ctrl↙ attach image, Alt↙ settings, Return↘ dismiss

(() => {
  const ESC = '\x1b'
  const TAB = '\t'
  const BACKSPACE = '\x7f'
  const CR = '\r'

  const ALL_DIRECTIONS = [
    'north',
    'northEast',
    'east',
    'southEast',
    'south',
    'southWest',
    'west',
    'northWest',
  ]

  const DIR_CLASS = {
    north: 'n',
    northEast: 'ne',
    east: 'e',
    southEast: 'se',
    south: 's',
    southWest: 'sw',
    west: 'w',
    northWest: 'nw',
  }

  // Screen-space angles clockwise from +x (east), matching LocalTerm.
  const DIRECTION_ANGLES = {
    east: 0,
    southEast: Math.PI / 4,
    south: Math.PI / 2,
    southWest: (3 * Math.PI) / 4,
    west: Math.PI,
    northWest: -(3 * Math.PI) / 4,
    north: -Math.PI / 2,
    northEast: -Math.PI / 4,
  }

  const SLIDE_THRESHOLD_PX = 18
  const SLIDE_TOLERANCE_RAD = Math.PI / 6
  const REPEAT_INITIAL_DELAY_MS = 350
  const REPEAT_INTERVAL_MS = 60
  const SHIFT_LONG_PRESS_MS = 400

  // Crisp Lucide-style inline SVGs (never fall back to platform emoji fonts).
  const ICONS = {
    delete:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z"/><path d="m12 9 6 6"/><path d="m18 9-6 6"/></svg>',
    forwardDelete:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 5a2 2 0 0 1 1.344.519l6.328 5.74a1 1 0 0 1 0 1.481l-6.328 5.741A2 2 0 0 1 14 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="m6 9 6 6"/><path d="m12 9-6 6"/></svg>',
    enter:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>',
    control:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>',
    space:
      '<svg viewBox="0 0 24 10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 3v2.5c0 .8-.7 1.5-1.5 1.5h-15C3.7 7 3 6.3 3 5.5V3"/></svg>',
    image:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
    settings:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
    dismiss:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  }

  function buildAlternates(entries) {
    if (!entries) return undefined
    const out = {}
    for (const dir of ALL_DIRECTIONS) {
      const entry = entries[dir]
      if (entry == null) continue
      out[dir] = typeof entry === 'string' ? {label: entry, output: entry} : entry
    }
    return out
  }

  function charKey(label, alternates, grow) {
    return {
      type: 'char',
      center: {label, output: label},
      alternates: buildAlternates(alternates),
      grow: grow ?? 1,
    }
  }

  function specialKey(action, label, grow, opts = {}) {
    return {
      type: 'special',
      action,
      label,
      symbol: opts.symbol,
      icon: opts.icon,
      alternates: buildAlternates(opts.alternates),
      grow: grow ?? 1,
    }
  }

  const SPACE_KEY = {
    type: 'char',
    icon: 'space',
    center: {label: 'space', output: ' '},
    alternates: buildAlternates({
      west: {label: '←', fnLabel: '↖', fnName: 'home', output: ESC + '[D'},
      north: {label: '↑', fnLabel: '⇞', fnName: 'pgup', output: ESC + '[A'},
      east: {label: '→', fnLabel: '↘', fnName: 'end', output: ESC + '[C'},
      south: {label: '↓', fnLabel: '⇟', fnName: 'pgdn', output: ESC + '[B'},
    }),
    grow: 4,
  }

  // 5-row QWERTY + number row matching LocalTerm's qwertyLayout:
  //   Row 0: 1..0 with ` ~ on 1; !..* on 1..8; _ ( - on 9; + ) = on 0
  //   Row 1: q..p with ⎋ esc on q NW; { } [ ] on o; | \ on p
  //   Row 2: a..l with ⇥ tab on a NW; : ; on k; " ' on l
  //   Row 3: ⇧ shift(1.5), z..m with < , on n and > ? . / on m, ⌫ delete(1.5)
  //   Row 4: ⌃ ctrl(1) [NE fn, SW image], ⌥ alt(1) [NE ⌘, SW settings],
  //          space(4) [← ↑ → ↓; under fn: ↖ ⇞ ↘ ⇟], ⏎ return(2) [SE hide]
  const LAYOUT = {
    rows: [
      {
        cells: [
          charKey('1', {northEast: '!', northWest: '`', southWest: '~'}),
          charKey('2', {northEast: '@'}),
          charKey('3', {northEast: '#'}),
          charKey('4', {northEast: '$'}),
          charKey('5', {northEast: '%'}),
          charKey('6', {northEast: '^'}),
          charKey('7', {northEast: '&'}),
          charKey('8', {northEast: '*'}),
          charKey('9', {northEast: '(', southEast: '-', northWest: '_'}),
          charKey('0', {northEast: ')', southEast: '=', northWest: '+'}),
        ],
      },
      {
        cells: [
          charKey('q', {northWest: {label: '⎋', output: ESC, name: 'esc'}}),
          charKey('w'),
          charKey('e'),
          charKey('r'),
          charKey('t'),
          charKey('y'),
          charKey('u'),
          charKey('i'),
          charKey('o', {southWest: '[', southEast: ']', northWest: '{', northEast: '}'}),
          charKey('p', {southEast: '\\', northEast: '|'}),
        ],
      },
      {
        cells: [
          charKey('a', {northWest: {label: '⇥', shiftLabel: '⇤', output: TAB, name: 'tab', shiftName: '⇧tab'}}),
          charKey('s'),
          charKey('d'),
          charKey('f'),
          charKey('g'),
          charKey('h'),
          charKey('j'),
          charKey('k', {southEast: ';', northEast: ':'}),
          charKey('l', {southEast: "'", northEast: '"'}),
        ],
      },
      {
        cells: [
          specialKey('shift', 'shift', 1.5, {symbol: '⇧'}),
          charKey('z'),
          charKey('x'),
          charKey('c'),
          charKey('v'),
          charKey('b'),
          charKey('n', {southWest: ',', northWest: '<'}),
          charKey('m', {southWest: '.', northWest: '>', southEast: '/', northEast: '?'}),
          specialKey('backspace', 'delete', 1.5, {icon: 'delete'}),
        ],
      },
      {
        cells: [
          specialKey('control', 'ctrl', 1, {
            icon: 'control',
            alternates: {
              northEast: {label: 'fn', output: '', action: 'function', name: 'fn'},
              southWest: {label: 'image', output: '', action: 'attach-image', icon: 'image'},
            },
          }),
          specialKey('alternate', 'alt', 1, {
            symbol: '⌥',
            alternates: {
              northEast: {label: '⌘', output: '', action: 'command', name: 'command'},
              southWest: {label: 'settings', output: '', action: 'keyboard-settings', icon: 'settings'},
            },
          }),
          SPACE_KEY,
          specialKey('enter', 'return', 2, {
            icon: 'enter',
            alternates: {
              southEast: {label: 'hide', output: '', action: 'dismiss', icon: 'dismiss'},
            },
          }),
        ],
      },
    ],
  }

  const FUNCTION_ARROW_REMAP = {
    [ESC + '[A']: ESC + '[5~', // PgUp
    [ESC + '[B']: ESC + '[6~', // PgDn
    [ESC + '[C']: ESC + '[F', // End
    [ESC + '[D']: ESC + '[H', // Home
  }

  const ARROW_NAME_BY_OUTPUT = {
    [ESC + '[A']: 'ArrowUp',
    [ESC + '[B']: 'ArrowDown',
    [ESC + '[C']: 'ArrowRight',
    [ESC + '[D']: 'ArrowLeft',
  }

  const MODIFIER_POPUP_LABEL = {
    command: 'command',
    function: 'fn',
  }

  const isOn = (mode) => mode != null && mode !== 'off' && mode !== false
  const isAsciiLetter = (ch) => /^[a-zA-Z]$/.test(ch)

  function buildTerminalEditingOutput(key, mods) {
    if (isOn(mods.command)) {
      if (key === 'ArrowLeft' || key === 'ArrowUp') return '\x01'
      if (key === 'ArrowRight' || key === 'ArrowDown') return '\x05'
      if (key === 'Backspace') return '\x15'
    }
    if (isOn(mods.alternate) || isOn(mods.control)) {
      if (key === 'ArrowLeft') return ESC + 'b'
      if (key === 'ArrowRight') return ESC + 'f'
    }
    return null
  }

  function buildCharOutput(glyph, mods = {}) {
    const out = typeof glyph === 'string' ? glyph : glyph.output
    if (isOn(mods.function) && FUNCTION_ARROW_REMAP[out]) {
      return FUNCTION_ARROW_REMAP[out]
    }
    const arrowKey = ARROW_NAME_BY_OUTPUT[out]
    if (arrowKey) {
      return buildTerminalEditingOutput(arrowKey, mods) ?? out
    }
    if (out === TAB && isOn(mods.shift)) {
      return ESC + '[Z'
    }

    const activeControl = isOn(mods.control)
    const activeMeta = isOn(mods.alternate) || isOn(mods.command)
    const activeShift = isOn(mods.shift)

    let base = out
    if (activeControl && base.length === 1) {
      if (isAsciiLetter(base)) {
        base = String.fromCharCode(base.charCodeAt(0) & 0x1f)
      } else if (base === '[' || base === '3') {
        base = ESC
      } else if (base === '\\' || base === '4') {
        base = '\x1c'
      } else if (base === ']' || base === '5') {
        base = '\x1d'
      } else if (base === '^' || base === '6') {
        base = '\x1e'
      } else if (base === '_' || base === '/' || base === '7') {
        base = '\x1f'
      } else if (base === ' ') {
        base = '\x00'
      }
    } else if (activeShift && isAsciiLetter(base) && base === base.toLowerCase()) {
      base = base.toUpperCase()
    }
    return activeMeta ? ESC + base : base
  }

  function buildKittyEnterSequence(mods) {
    let modifier = 1
    if (isOn(mods.shift)) modifier += 1
    if (isOn(mods.alternate)) modifier += 2
    if (isOn(mods.control)) modifier += 4
    if (isOn(mods.command)) modifier += 8
    return `${ESC}[13;${modifier}u`
  }

  function buildSpecialOutput(action, mods = {}, opts = {}) {
    if (action === 'backspace') {
      if (isOn(mods.function)) return ESC + '[3~'
      const editing = buildTerminalEditingOutput('Backspace', mods)
      if (editing !== null) return editing
      if (isOn(mods.alternate)) return ESC + BACKSPACE
      return opts.backspaceSequence ?? BACKSPACE
    }
    if (action === 'enter') {
      const hasMod = isOn(mods.shift) || isOn(mods.alternate) || isOn(mods.control) || isOn(mods.command)
      if (hasMod && ((opts.kittyKeyboardFlags ?? 0) & 1) !== 0) {
        return buildKittyEnterSequence(mods)
      }
      if (isOn(mods.shift) || isOn(mods.alternate) || isOn(mods.command)) {
        return ESC + CR
      }
      return CR
    }
    return ''
  }

  function computeSlideTarget(dx, dy, threshold, alternates) {
    if (!alternates) return null
    const defined = ALL_DIRECTIONS.filter((d) => alternates[d] != null)
    if (defined.length === 0) return null
    if (Math.hypot(dx, dy) < threshold) return null
    const angle = Math.atan2(dy, dx)
    let nearestDir = defined[0]
    let nearestDelta = Number.POSITIVE_INFINITY
    for (const dir of defined) {
      let delta = Math.abs(angle - DIRECTION_ANGLES[dir])
      if (delta > Math.PI) delta = 2 * Math.PI - delta
      if (delta < nearestDelta) {
        nearestDelta = delta
        nearestDir = dir
      }
    }
    if (nearestDelta > SLIDE_TOLERANCE_RAD) return null
    const glyph = alternates[nearestDir]
    return glyph == null ? null : {direction: nearestDir, glyph}
  }

  const cycleModifier = (mode) => (mode === 'off' ? 'oneShot' : mode === 'oneShot' ? 'locked' : 'off')

  const isPrimaryModKey = (cell) =>
    cell.type === 'special' && (cell.action === 'shift' || cell.action === 'control' || cell.action === 'alternate')

  function create(container, opts = {}) {
    const emit = opts.onData || (() => {})
    const getHaptics = opts.getHaptics || (() => true)
    const getPreview = opts.getPreview || (() => true)
    const getRepeat = opts.getRepeat || (() => true)
    const getKittyFlags = opts.getKittyKeyboardFlags || (() => 0)
    const onAttachImage = opts.onAttachImage || (() => {})
    const onSettings = opts.onSettings || (() => {})
    const onDismiss = opts.onDismiss || (() => {})

    const modifiers = {
      shift: 'off',
      control: 'off',
      alternate: 'off',
      command: 'off',
      function: 'off',
    }
    const heldMods = {shift: 0, control: 0, alternate: 0}
    const gestures = new Map()
    const repeatTimers = new Map()
    const callouts = new Map()
    const keyEls = new Map()
    const keyCells = new Map()
    const keyHits = new Map()
    const letterRefs = []
    const fnAltRefs = []
    const shiftAltRefs = []
    let shiftFaceEl = null
    let backspaceFaceEl = null
    let controlSubEl = null
    let commandSubEl = null
    let shiftHold = {timeout: null, fired: false, pointerId: null}

    container.innerHTML = ''
    container.classList.add('rkbd')

    const calloutLayer = document.createElement('div')
    calloutLayer.className = 'rkbd-callouts'
    container.appendChild(calloutLayer)

    const buzz = (ms = 8) => {
      if (getHaptics() && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(ms)
        } catch {}
      }
    }

    const effectiveMods = () => ({
      shift: heldMods.shift > 0 ? (modifiers.shift === 'locked' ? 'locked' : 'oneShot') : modifiers.shift,
      control: heldMods.control > 0 ? (modifiers.control === 'locked' ? 'locked' : 'oneShot') : modifiers.control,
      alternate: heldMods.alternate > 0 ? (modifiers.alternate === 'locked' ? 'locked' : 'oneShot') : modifiers.alternate,
      command: modifiers.command,
      function: modifiers.function,
    })

    const consumeOneShot = () => {
      let changed = false
      for (const name of ['shift', 'control', 'alternate', 'command', 'function']) {
        if (modifiers[name] === 'oneShot') {
          modifiers[name] = 'off'
          changed = true
        }
      }
      if (changed) syncUI()
    }

    const clearShiftHold = () => {
      if (shiftHold.timeout) clearTimeout(shiftHold.timeout)
      shiftHold = {timeout: null, fired: false, pointerId: null}
    }

    const clearRepeat = (pointerId) => {
      const st = repeatTimers.get(pointerId)
      if (!st) return
      if (st.timeout) clearTimeout(st.timeout)
      if (st.interval) clearInterval(st.interval)
      repeatTimers.delete(pointerId)
    }

    const syncUI = () => {
      const eff = effectiveMods()
      const shiftActive = isOn(eff.shift)
      const fnActive = isOn(eff.function)
      const cmdActive = isOn(eff.command)

      for (const {el, key} of letterRefs) {
        el.textContent = shiftActive ? key.toUpperCase() : key
      }
      for (const {el, glyph} of fnAltRefs) {
        el.textContent = fnActive && glyph.fnLabel ? glyph.fnLabel : glyph.label
      }
      for (const {el, glyph} of shiftAltRefs) {
        el.textContent = shiftActive && glyph.shiftLabel ? glyph.shiftLabel : glyph.label
      }
      if (shiftFaceEl) {
        shiftFaceEl.textContent = eff.shift === 'locked' ? '⇪' : '⇧'
      }
      if (backspaceFaceEl) {
        backspaceFaceEl.innerHTML = fnActive ? ICONS.forwardDelete : ICONS.delete
      }

      const modState = (primary, secondary) => {
        if (primary === 'locked' || secondary === 'locked') return 'locked'
        if (isOn(primary) || isOn(secondary)) return 'on'
        return 'off'
      }

      const shiftEl = keyEls.get('3-0')
      if (shiftEl) shiftEl.dataset.state = modState(eff.shift, 'off')

      const ctrlEl = keyEls.get('4-0')
      if (ctrlEl) ctrlEl.dataset.state = modState(eff.control, eff.function)
      if (controlSubEl) controlSubEl.dataset.active = fnActive ? '1' : '0'

      const altEl = keyEls.get('4-1')
      if (altEl) altEl.dataset.state = modState(eff.alternate, eff.command)
      if (commandSubEl) commandSubEl.dataset.active = cmdActive ? '1' : '0'
    }

    const calloutLabelFor = (gesture) => {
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
        if (shiftActive && glyph === cell.center && /^[a-z]$/.test(glyph.label)) {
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
      if (!getPreview()) {
        for (const [, el] of callouts) el.remove()
        callouts.clear()
        return
      }
      const cr = container.getBoundingClientRect()
      const liveIds = new Set(gestures.keys())
      for (const [pid, el] of callouts) {
        if (!liveIds.has(pid)) {
          el.remove()
          callouts.delete(pid)
        }
      }
      for (const [pid, g] of gestures) {
        const text = calloutLabelFor(g)
        if (!text) continue
        let el = callouts.get(pid)
        if (!el) {
          el = document.createElement('div')
          el.className = 'rkbd-callout'
          calloutLayer.appendChild(el)
          callouts.set(pid, el)
        }
        el.textContent = text
        const rect = g.activeRect
        const estW = Math.max(rect.width + 16, Math.ceil(text.length * 13) + 22)
        const half = estW / 2
        const cx = rect.left - cr.left + rect.width / 2
        const clampedX = cr.width > estW ? Math.max(half, Math.min(cr.width - half, cx)) : cr.width / 2
        const top = rect.top - cr.top - 8
        el.style.left = `${clampedX}px`
        el.style.top = `${top}px`
      }
    }

    const setKeyVisual = (keyId, down, cornerDir) => {
      const el = keyEls.get(keyId)
      if (!el) return
      el.classList.toggle('down', down)
      if (cornerDir) el.dataset.corner = cornerDir
      else delete el.dataset.corner
    }

    const refreshActiveVisuals = () => {
      const activeByKey = new Map()
      for (const g of gestures.values()) {
        activeByKey.set(g.activeKeyId, g.selectedDir || '')
      }
      for (const [keyId] of keyEls) {
        if (activeByKey.has(keyId)) {
          setKeyVisual(keyId, true, activeByKey.get(keyId))
        } else {
          setKeyVisual(keyId, false, '')
        }
      }
      syncCallouts()
    }

    const buildKeyHits = () => {
      keyHits.clear()
      for (const [keyId, el] of keyEls) {
        const cell = keyCells.get(keyId)
        if (!cell) continue
        const r = el.getBoundingClientRect()
        keyHits.set(keyId, {
          keyId,
          cell,
          rect: {left: r.left, top: r.top, width: r.width, height: r.height},
        })
      }
    }

    const findNearestKey = (clientX, clientY) => {
      let best = null
      let bestDist = Number.POSITIVE_INFINITY
      const pad = 4
      for (const entry of keyHits.values()) {
        const {left, top, width, height} = entry.rect
        if (clientX < left - pad || clientX > left + width + pad || clientY < top - pad || clientY > top + height + pad) {
          continue
        }
        const cx = left + width / 2
        const cy = top + height / 2
        const dist = (clientX - cx) ** 2 + (clientY - cy) ** 2
        if (dist < bestDist) {
          bestDist = dist
          best = entry
        }
      }
      if (best) return best
      let fallback = null
      let fallbackDist = Number.POSITIVE_INFINITY
      for (const entry of keyHits.values()) {
        const {left, top, width, height} = entry.rect
        const cx = left + width / 2
        const cy = top + height / 2
        const dist = (clientX - cx) ** 2 + (clientY - cy) ** 2
        if (dist < fallbackDist) {
          fallbackDist = dist
          fallback = entry
        }
      }
      return fallback
    }

    const fireRepeat = (pointerId) => {
      const g = gestures.get(pointerId)
      if (!g) return
      const eff = effectiveMods()
      if (g.activeCell.type === 'char') {
        emit(buildCharOutput(g.selected ?? g.activeCell.center, eff))
      } else if (g.activeCell.type === 'special' && !g.selected?.action) {
        const seq = buildSpecialOutput(g.activeCell.action, eff, {kittyKeyboardFlags: getKittyFlags()})
        if (seq) emit(seq)
      }
    }

    const startRepeat = (pointerId) => {
      if (!getRepeat()) return
      const st = {timeout: null, interval: null, fired: false}
      st.timeout = setTimeout(() => {
        if (!gestures.has(pointerId)) return
        st.fired = true
        buzz(4)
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

    const handleSpecialAction = (action) => {
      buzz(8)
      switch (action) {
        case 'shift':
          modifiers.shift = modifiers.shift === 'off' ? 'oneShot' : 'off'
          syncUI()
          return
        case 'control':
          modifiers.control = cycleModifier(modifiers.control)
          syncUI()
          return
        case 'alternate':
          modifiers.alternate = cycleModifier(modifiers.alternate)
          syncUI()
          return
        case 'command':
          modifiers.command = cycleModifier(modifiers.command)
          syncUI()
          return
        case 'function':
          modifiers.function = cycleModifier(modifiers.function)
          syncUI()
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
        default: {
          const eff = effectiveMods()
          const seq = buildSpecialOutput(action, eff, {kittyKeyboardFlags: getKittyFlags()})
          if (seq) emit(seq)
          consumeOneShot()
        }
      }
    }

    // Render 5-row keyboard DOM
    for (let rIdx = 0; rIdx < LAYOUT.rows.length; rIdx++) {
      const row = LAYOUT.rows[rIdx]
      const isBottom = rIdx === LAYOUT.rows.length - 1
      const rowEl = document.createElement('div')
      rowEl.className = 'rkbd-row' + (isBottom ? ' bottom' : '')

      for (let cIdx = 0; cIdx < row.cells.length; cIdx++) {
        const cell = row.cells[cIdx]
        const keyId = `${rIdx}-${cIdx}`
        const keyEl = document.createElement('div')
        const isMod = isPrimaryModKey(cell)
        const isSpace = cell.type === 'char' && cell.icon === 'space'

        keyEl.className =
          'rkbd-key' +
          (isMod ? ' mod' : '') +
          (cell.type === 'special' && cell.action === 'enter' ? ' primary' : cell.type === 'special' && !isMod ? ' fn' : '') +
          (isSpace ? ' space' : '')
        keyEl.style.flexGrow = String(cell.grow ?? 1)
        keyEl.style.flexBasis = '0'
        keyEl.dataset.keyId = keyId
        keyEl.setAttribute('role', 'button')
        keyEl.setAttribute('aria-label', cell.type === 'char' ? cell.center.label : cell.label)
        if (isMod) keyEl.dataset.state = 'off'

        if (cell.alternates) {
          for (const dir of ALL_DIRECTIONS) {
            const glyph = cell.alternates[dir]
            if (!glyph) continue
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

        const main = document.createElement('span')
        main.className = 'main' + (cell.icon ? ' has-icon' : '')
        if (cell.icon && ICONS[cell.icon]) {
          main.innerHTML = ICONS[cell.icon]
          if (cell.type === 'special' && cell.action === 'backspace') backspaceFaceEl = main
        } else if (cell.type === 'special' && cell.symbol) {
          main.textContent = cell.symbol
          if (cell.action === 'shift') shiftFaceEl = main
        } else {
          const text = cell.type === 'char' ? cell.center.label : cell.label
          main.textContent = text
          if (cell.type === 'char' && /^[a-z]$/.test(text)) {
            letterRefs.push({el: main, key: text})
          }
        }
        keyEl.appendChild(main)

        keyEls.set(keyId, keyEl)
        keyCells.set(keyId, cell)
        rowEl.appendChild(keyEl)
      }
      container.appendChild(rowEl)
    }

    const releaseHeldFor = (gesture) => {
      if (gesture.heldMod) {
        heldMods[gesture.heldMod] = Math.max(0, heldMods[gesture.heldMod] - 1)
        gesture.heldMod = null
      }
    }

    const onPointerDown = (e) => {
      e.preventDefault()
      try {
        container.setPointerCapture(e.pointerId)
      } catch {}
      buildKeyHits()
      const hit = findNearestKey(e.clientX, e.clientY)
      if (!hit) return

      const isMod = isPrimaryModKey(hit.cell)
      if (!isMod) {
        // Any currently-held primary modifier becomes a multi-touch chord.
        for (const g of gestures.values()) {
          if (g.heldMod) g.chordUsed = true
        }
        clearShiftHold()
      }

      const gesture = {
        pointerId: e.pointerId,
        keyId: hit.keyId,
        cell: hit.cell,
        rect: hit.rect,
        startX: e.clientX,
        startY: e.clientY,
        selected: hit.cell.type === 'char' ? hit.cell.center : null,
        selectedDir: '',
        activeKeyId: hit.keyId,
        activeCell: hit.cell,
        activeRect: hit.rect,
        heldMod: isMod ? hit.cell.action : null,
        chordUsed: false,
      }

      if (gesture.heldMod) {
        heldMods[gesture.heldMod]++
      }
      gestures.set(e.pointerId, gesture)

      if (!isMod) {
        startRepeat(e.pointerId)
      }
      if (hit.cell.type === 'special' && hit.cell.action === 'shift') {
        clearShiftHold()
        shiftHold.pointerId = e.pointerId
        shiftHold.timeout = setTimeout(() => {
          const cur = gestures.get(e.pointerId)
          if (!cur || cur.chordUsed || cur.activeKeyId !== cur.keyId) return
          shiftHold.fired = true
          modifiers.shift = 'locked'
          buzz(12)
          syncUI()
          syncCallouts()
        }, SHIFT_LONG_PRESS_MS)
      }

      syncUI()
      refreshActiveVisuals()
    }

    const onPointerMove = (e) => {
      const g = gestures.get(e.pointerId)
      if (!g) return
      e.preventDefault()
      const dx = e.clientX - g.startX
      const dy = e.clientY - g.startY
      const dist = Math.hypot(dx, dy)

      if (dist < SLIDE_THRESHOLD_PX) {
        const defaultSelected = g.cell.type === 'char' ? g.cell.center : null
        if (g.selected !== defaultSelected || g.activeKeyId !== g.keyId || g.selectedDir !== '') {
          g.selected = defaultSelected
          g.selectedDir = ''
          g.activeKeyId = g.keyId
          g.activeCell = g.cell
          g.activeRect = g.rect
          clearRepeat(e.pointerId)
          if (!isPrimaryModKey(g.activeCell)) startRepeat(e.pointerId)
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

      if (g.cell.alternates) {
        const target = computeSlideTarget(dx, dy, SLIDE_THRESHOLD_PX, g.cell.alternates)
        if (target) {
          nextSelected = target.glyph
          nextDir = DIR_CLASS[target.direction]
          nextKeyId = g.keyId
          nextCell = g.cell
          nextRect = g.rect
          resolved = true
          // Sliding a modifier key to an alternate (fn / ⌘ / image / settings) ends held chord.
          if (g.heldMod) {
            releaseHeldFor(g)
            syncUI()
          }
        }
      }

      if (!resolved) {
        const hit = findNearestKey(e.clientX, e.clientY)
        if (hit && hit.keyId !== g.keyId) {
          nextSelected = hit.cell.type === 'char' ? hit.cell.center : null
          nextDir = ''
          nextKeyId = hit.keyId
          nextCell = hit.cell
          nextRect = hit.rect
          if (g.heldMod) {
            releaseHeldFor(g)
            syncUI()
          }
        } else {
          nextSelected = g.cell.type === 'char' ? g.cell.center : null
          nextDir = ''
          nextKeyId = g.keyId
          nextCell = g.cell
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
      if (!isPrimaryModKey(nextCell) && !nextSelected?.action) {
        startRepeat(e.pointerId)
      }
      refreshActiveVisuals()
    }

    const finishPointer = (e, cancelled) => {
      const g = gestures.get(e.pointerId)
      const didRepeat = repeatTimers.get(e.pointerId)?.fired ?? false
      clearRepeat(e.pointerId)
      const wasShiftHold = shiftHold.pointerId === e.pointerId && shiftHold.fired
      if (shiftHold.pointerId === e.pointerId) clearShiftHold()
      if (!g) return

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
            handleSpecialAction('shift')
          }
        } else if (g.selected?.action) {
          handleSpecialAction(g.selected.action)
        } else if (!g.chordUsed && (isDragCorrect || isTap)) {
          handleSpecialAction(active.action)
        }
        syncUI()
        refreshActiveVisuals()
        return
      }

      const eff = effectiveMods()
      buzz(6)
      emit(buildCharOutput(g.selected ?? active.center, eff))
      releaseHeldFor(g)
      consumeOneShot()
      syncUI()
      refreshActiveVisuals()
    }

    const onPointerUp = (e) => finishPointer(e, false)
    const onPointerCancel = (e) => finishPointer(e, true)

    container.addEventListener('pointerdown', onPointerDown)
    container.addEventListener('pointermove', onPointerMove)
    container.addEventListener('pointerup', onPointerUp)
    container.addEventListener('pointercancel', onPointerCancel)

    syncUI()

    return {
      setScale(scale) {
        container.dataset.scale = scale || 'normal'
      },
      resetModifiers() {
        for (const name of Object.keys(modifiers)) modifiers[name] = 'off'
        for (const name of Object.keys(heldMods)) heldMods[name] = 0
        syncUI()
      },
      destroy() {
        clearShiftHold()
        for (const pid of [...repeatTimers.keys()]) clearRepeat(pid)
        gestures.clear()
        for (const [, el] of callouts) el.remove()
        callouts.clear()
        container.removeEventListener('pointerdown', onPointerDown)
        container.removeEventListener('pointermove', onPointerMove)
        container.removeEventListener('pointerup', onPointerUp)
        container.removeEventListener('pointercancel', onPointerCancel)
        container.innerHTML = ''
      },
    }
  }

  window.ReflexKeyboard = {
    create,
    LAYOUT,
    buildCharOutput,
    buildSpecialOutput,
    computeSlideTarget,
  }
})()
