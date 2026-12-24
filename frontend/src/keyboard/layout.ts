import {
  type Action,
  type Alternates,
  type AppPreset,
  type Cell,
  type CharCell,
  type Direction,
  type Glyph,
  type KeyDeckLayer,
  type KeyDeckLayout,
  type KeyDeckOutputMode,
  type KeyDeckVariant,
  type Mode,
  type Modifier,
  type Mods,
  type Primary,
  type ShortcutPreset,
  type ShortcutStep,
  type SpecialCell,
  type StackedArrowCell,
  ALL_DIRECTIONS,
  APP_ICONS,
  APP_SHORTCUT_PRESETS,
  BACKSPACE,
  CLAMSHELL_DESKTOP_ACTIONS,
  CLAMSHELL_FULL_LAYOUT,
  CLAMSHELL_TERMINAL_ACTIONS,
  COMPACT_PORTRAIT_LAYOUT,
  COMPACT_SYMBOL_LAYOUT,
  CR,
  DICTATION_LANGUAGES,
  DIR_CLASS,
  ESC,
  ICONS,
  MOD_GLYPH,
  SHORTCUT_BUILDER_TABS,
  TAB,
} from './keydeck-layouts'

export type {
  Action,
  Alternates,
  AppPreset,
  Cell,
  CharCell,
  Direction,
  Glyph,
  KeyDeckLayer,
  KeyDeckLayout,
  KeyDeckOutputMode,
  KeyDeckVariant,
  Mode,
  Modifier,
  Mods,
  Primary,
  ShortcutPreset,
  ShortcutStep,
  SpecialCell,
  StackedArrowCell,
}

export type HardwareKeyEvent = {
  key: string
  code: string
  shiftKey: boolean
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
}

const SLIDE_TOLERANCE_RAD = Math.PI / 6

// Screen-space angles clockwise from +x (east), matching LocalTerm.
const DIRECTION_ANGLES: Record<Direction, number> = {
  east: 0,
  southEast: Math.PI / 4,
  south: Math.PI / 2,
  southWest: (3 * Math.PI) / 4,
  west: Math.PI,
  northWest: -(3 * Math.PI) / 4,
  north: -Math.PI / 2,
  northEast: -Math.PI / 4,
}

const LAYOUT = COMPACT_PORTRAIT_LAYOUT

const FUNCTION_ARROW_REMAP: Record<string, string> = {
  [ESC + '[A']: ESC + '[5~', // PgUp
  [ESC + '[B']: ESC + '[6~', // PgDn
  [ESC + '[C']: ESC + '[F', // End
  [ESC + '[D']: ESC + '[H', // Home
}

const ARROW_NAME_BY_OUTPUT: Record<string, string> = {
  [ESC + '[A']: 'ArrowUp',
  [ESC + '[B']: 'ArrowDown',
  [ESC + '[C']: 'ArrowRight',
  [ESC + '[D']: 'ArrowLeft',
}

const MODIFIER_POPUP_LABEL: Partial<Record<Action, string>> = {
  command: 'command',
  function: 'fn',
  symbols: '123',
}

const isOn = (mode?: Mode | boolean) => mode != null && mode !== 'off' && mode !== false
const isAsciiLetter = (ch: string) => /^[a-zA-Z]$/.test(ch)

function buildTerminalEditingOutput(key: string, mods: Mods) {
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

function buildCharOutput(glyph: Glyph | string, mods: Mods = {}) {
  const out = typeof glyph === 'string' ? glyph : glyph.output
  const shiftedOut = typeof glyph === 'string' ? undefined : glyph.shiftedOutput
  const nav = isOn(mods.function) ? FUNCTION_ARROW_REMAP[out] ?? out : out
  if (/^\x1b(?:\[[ABCDHF]|O[PQRS]|\[\d+~)$/.test(nav)) {
    const modifier = modifierParameter(mods)
    if (modifier === 1) return nav
    const arrow = ARROW_NAME_BY_OUTPUT[nav]
    if (arrow && [3, 5, 9].includes(modifier)) {
      const editing = buildTerminalEditingOutput(arrow, mods)
      if (editing) return editing
    }
    return nav.endsWith('~')
      ? nav.slice(0, -1) + ';' + modifier + '~'
      : ESC + '[1;' + modifier + nav.slice(-1)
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
  } else if (activeShift && shiftedOut) {
    base = shiftedOut
  } else if (activeShift && isAsciiLetter(base) && base === base.toLowerCase()) {
    base = base.toUpperCase()
  }
  return activeMeta ? ESC + base : base
}

function modifierParameter(mods: Mods) {
  let modifier = 1
  if (isOn(mods.shift)) modifier += 1
  if (isOn(mods.alternate)) modifier += 2
  if (isOn(mods.control)) modifier += 4
  if (isOn(mods.command)) modifier += 8
  return modifier
}

function buildSpecialOutput(
  action: Action,
  mods: Mods = {},
  opts: {kittyKeyboardFlags?: number; backspaceSequence?: string; fnOutput?: string} = {},
) {
  if (action === 'backspace') {
    if (isOn(mods.function)) return buildCharOutput(ESC + '[3~', mods)
    const editing = buildTerminalEditingOutput('Backspace', mods)
    if (editing !== null) return editing
    if (isOn(mods.alternate)) return ESC + BACKSPACE
    return opts.backspaceSequence ?? BACKSPACE
  }
  if (action === 'forward-delete') {
    return buildCharOutput(ESC + '[3~', mods)
  }
  if (action === 'escape') {
    return ESC
  }
  if (action === 'tab') {
    return isOn(mods.shift) ? ESC + '[Z' : TAB
  }
  if (action === 'enter') {
    const hasMod = isOn(mods.shift) || isOn(mods.alternate) || isOn(mods.control) || isOn(mods.command)
    if (hasMod && ((opts.kittyKeyboardFlags ?? 0) & 1) !== 0) {
      return `${ESC}[13;${modifierParameter(mods)}u`
    }
    if (isOn(mods.shift) || isOn(mods.alternate) || isOn(mods.command)) {
      return ESC + CR
    }
    return CR
  }
  if (action.startsWith('media-') && isOn(mods.function) && opts.fnOutput) {
    return buildCharOutput(opts.fnOutput, mods)
  }
  return ''
}

function buildHardwareKeyForChar(cell: CharCell, glyph: Glyph, mods: Mods): HardwareKeyEvent {
  const shiftKey = isOn(mods.shift)
  const ctrlKey = isOn(mods.control)
  const altKey = isOn(mods.alternate)
  const metaKey = isOn(mods.command)
  let key = glyph.hwKey ?? glyph.output
  if (shiftKey && glyph.shiftedOutput) key = glyph.shiftedOutput
  else if (shiftKey && isAsciiLetter(key) && key === key.toLowerCase()) key = key.toUpperCase()
  const code = glyph.code ?? cell.hwCode ?? (isAsciiLetter(glyph.output) ? `Key${glyph.output.toUpperCase()}` : 'Unidentified')
  return {key, code, shiftKey, ctrlKey, altKey, metaKey}
}

function buildHardwareKeyForSpecial(cell: SpecialCell, mods: Mods): HardwareKeyEvent | null {
  const shiftKey = isOn(mods.shift)
  const ctrlKey = isOn(mods.control)
  const altKey = isOn(mods.alternate)
  const metaKey = isOn(mods.command)
  if (cell.action.startsWith('media-')) {
    if (isOn(mods.function) && cell.fnCode) {
      return {key: cell.fnCode, code: cell.fnCode, shiftKey, ctrlKey, altKey, metaKey}
    }
    if (cell.action === 'media-spotlight') {
      return {key: ' ', code: 'Space', shiftKey: false, ctrlKey: false, altKey: false, metaKey: true}
    }
    if (cell.action === 'media-mission-control') {
      return {key: 'ArrowUp', code: 'ArrowUp', shiftKey: false, ctrlKey: true, altKey: false, metaKey: false}
    }
    return null
  }
  if (cell.action === 'backspace' && isOn(mods.function)) {
    return {key: 'Delete', code: 'Delete', shiftKey, ctrlKey, altKey, metaKey}
  }
  if (!cell.hwKey || !cell.hwCode) return null
  return {key: cell.hwKey, code: cell.hwCode, shiftKey, ctrlKey, altKey, metaKey}
}

function computeSlideTarget(dx: number, dy: number, threshold: number, alternates?: Alternates) {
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

const isPrimaryModKey = (cell: Cell): cell is SpecialCell & {action: Primary} =>
  cell.type === 'special' && (cell.action === 'shift' || cell.action === 'control' || cell.action === 'alternate')

const isAnyModKey = (cell: Cell): cell is SpecialCell & {action: Modifier} =>
  cell.type === 'special' &&
  (cell.action === 'shift' ||
    cell.action === 'control' ||
    cell.action === 'alternate' ||
    cell.action === 'command' ||
    cell.action === 'function')

export {
  ALL_DIRECTIONS,
  APP_ICONS,
  APP_SHORTCUT_PRESETS,
  BACKSPACE,
  CLAMSHELL_DESKTOP_ACTIONS,
  CLAMSHELL_FULL_LAYOUT,
  CLAMSHELL_TERMINAL_ACTIONS,
  COMPACT_PORTRAIT_LAYOUT,
  COMPACT_SYMBOL_LAYOUT,
  CR,
  DICTATION_LANGUAGES,
  DIR_CLASS,
  ESC,
  ICONS,
  LAYOUT,
  MOD_GLYPH,
  MODIFIER_POPUP_LABEL,
  SHORTCUT_BUILDER_TABS,
  TAB,
  isOn,
  isPrimaryModKey,
  isAnyModKey,
  buildCharOutput,
  buildSpecialOutput,
  buildHardwareKeyForChar,
  buildHardwareKeyForSpecial,
  computeSlideTarget,
}
