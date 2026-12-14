export type Mode = 'off' | 'oneShot' | 'locked'
export type Primary = 'shift' | 'control' | 'alternate'
export type Modifier = Primary | 'command' | 'function'
export type Mods = Partial<Record<Modifier, Mode>>
export type Action = Modifier | 'enter' | 'backspace' | 'attach-image' | 'keyboard-settings' | 'dismiss'
export type Glyph = {
  label: string
  output: string
  fnLabel?: string
  fnName?: string
  shiftLabel?: string
  shiftName?: string
  icon?: keyof typeof ICONS
  name?: string
  action?: Action
}
type Direction = keyof typeof DIR_CLASS
type Alternates = Partial<Record<Direction, Glyph>>
type Keys = Partial<Record<Direction, Glyph | string>>
type Base = {grow: number; icon?: keyof typeof ICONS; alternates?: Alternates}
export type Cell = Base &
  ({type: 'char'; center: Glyph} | {type: 'special'; action: Action; label: string; symbol?: string})

const SLIDE_TOLERANCE_RAD = Math.PI / 6
const ESC = '\x1b'
const TAB = '\t'
const BACKSPACE = '\x7f'
const CR = '\r'

const ALL_DIRECTIONS: Direction[] = [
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

function buildAlternates(entries?: Keys) {
  if (!entries) return undefined
  const out: Alternates = {}
  for (const dir of ALL_DIRECTIONS) {
    const entry = entries[dir]
    if (entry == null) continue
    out[dir] = typeof entry === 'string' ? {label: entry, output: entry} : entry
  }
  return out
}

function charKey(label: string, alternates?: Keys, grow?: number): Cell {
  return {
    type: 'char',
    center: {label, output: label},
    alternates: buildAlternates(alternates),
    grow: grow ?? 1,
  }
}

function specialKey(
  action: Action,
  label: string,
  grow: number,
  opts: {symbol?: string; icon?: keyof typeof ICONS; alternates?: Keys} = {},
): Cell {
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

const SPACE_KEY: Cell = {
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

const MODIFIER_POPUP_LABEL: Partial<Record<Action, string>> = {
  command: 'command',
  function: 'fn',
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

function buildKittyEnterSequence(mods: Mods) {
  let modifier = 1
  if (isOn(mods.shift)) modifier += 1
  if (isOn(mods.alternate)) modifier += 2
  if (isOn(mods.control)) modifier += 4
  if (isOn(mods.command)) modifier += 8
  return `${ESC}[13;${modifier}u`
}

function buildSpecialOutput(
  action: Action,
  mods: Mods = {},
  opts: {kittyKeyboardFlags?: number; backspaceSequence?: string} = {},
) {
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

const isPrimaryModKey = (cell: Cell): cell is Cell & {action: Primary} =>
  cell.type === 'special' && (cell.action === 'shift' || cell.action === 'control' || cell.action === 'alternate')

export {
  ALL_DIRECTIONS,
  DIR_CLASS,
  ICONS,
  MODIFIER_POPUP_LABEL,
  LAYOUT,
  TAB,
  CR,
  isOn,
  isPrimaryModKey,
  buildCharOutput,
  buildSpecialOutput,
  computeSlideTarget,
}
