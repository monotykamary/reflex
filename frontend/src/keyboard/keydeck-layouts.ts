export type Mode = 'off' | 'oneShot' | 'locked'
export type Primary = 'shift' | 'control' | 'alternate'
export type Modifier = Primary | 'command' | 'function'
export type Mods = Partial<Record<Modifier, Mode>>
export type Action =
  | Modifier
  | 'capslock'
  | 'enter'
  | 'backspace'
  | 'forward-delete'
  | 'escape'
  | 'tab'
  | 'symbols'
  | 'attach-image'
  | 'keyboard-settings'
  | 'dismiss'
  | 'media-bright-down'
  | 'media-bright-up'
  | 'media-mission-control'
  | 'media-spotlight'
  | 'media-dictation'
  | 'media-dnd'
  | 'media-prev'
  | 'media-play'
  | 'media-next'
  | 'media-mute'
  | 'media-vol-down'
  | 'media-vol-up'

export type KeyDeckVariant = 'compact' | 'clamshell'
export type KeyDeckLayer = 'primary' | 'symbols'
export type KeyDeckOutputMode = 'terminal' | 'desktop'

export type Direction =
  | 'north'
  | 'northEast'
  | 'east'
  | 'southEast'
  | 'south'
  | 'southWest'
  | 'west'
  | 'northWest'

export type Glyph = {
  label: string
  output: string
  shiftedLabel?: string
  shiftedOutput?: string
  fnLabel?: string
  fnName?: string
  fnOutput?: string
  shiftLabel?: string
  shiftName?: string
  icon?: keyof typeof ICONS
  name?: string
  action?: Action
  code?: string
  hwKey?: string
}

export type Alternates = Partial<Record<Direction, Glyph>>
export type Keys = Partial<Record<Direction, Glyph | string>>

type BaseCell = {
  grow: number
  icon?: keyof typeof ICONS
  alternates?: Alternates
  dual?: {primary: string; shifted: string}
  hwCode?: string
  hwKey?: string
  align?: 'left' | 'right' | 'center'
  halfHeight?: boolean
  mediaIcon?: keyof typeof ICONS
  fnText?: string
  fnOutput?: string
  fnCode?: string
  modSide?: 'left' | 'right'
}

export type CharCell = BaseCell & {
  type: 'char'
  center: Glyph
}

export type SpecialCell = BaseCell & {
  type: 'special'
  action: Action
  label: string
  symbol?: string
}

export type StackedArrowCell = {
  type: 'arrow-stack'
  grow: number
  up: CharCell
  down: CharCell
}

export type Cell = CharCell | SpecialCell | StackedArrowCell

export type LayoutRow = {
  cells: Cell[]
  mediaRow?: boolean
  bottomRow?: boolean
}

export type KeyDeckLayout = {
  id: 'compact-primary' | 'compact-symbols' | 'clamshell-full'
  variant: KeyDeckVariant
  hardwareUppercase?: boolean
  rows: LayoutRow[]
}

export type ShortcutStep = {
  key: string
  code: string
  output: string
  mods: Modifier[]
}

export type ShortcutPreset = {
  id: string
  label: string
  title?: string
  steps: ShortcutStep[]
  destructive?: boolean
  category?: 'nav' | 'edit' | 'view' | 'system'
}

export type AppPreset = {
  id: string
  name: string
  badge: string
  accent: string
  icon: keyof typeof APP_ICONS
  shortcuts: ShortcutPreset[]
}

export const ESC = '\x1b'
export const TAB = '\t'
export const BACKSPACE = '\x7f'
export const CR = '\r'

export const ALL_DIRECTIONS: Direction[] = [
  'north',
  'northEast',
  'east',
  'southEast',
  'south',
  'southWest',
  'west',
  'northWest',
]

export const DIR_CLASS: Record<Direction, string> = {
  north: 'n',
  northEast: 'ne',
  east: 'e',
  southEast: 'se',
  south: 's',
  southWest: 'sw',
  west: 'w',
  northWest: 'nw',
}

export const ICONS = {
  delete:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z"/><path d="m12 9 6 6"/><path d="m18 9-6 6"/></svg>',
  forwardDelete:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 5a2 2 0 0 1 1.344.519l6.328 5.74a1 1 0 0 1 0 1.481l-6.328 5.741A2 2 0 0 1 14 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="m6 9 6 6"/><path d="m12 9-6 6"/></svg>',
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
  globe:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a13 13 0 0 0 0 18M12 3a13 13 0 0 1 0 18"/></svg>',
  mic:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/></svg>',
  trackpad:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 15h18M12 15v5"/></svg>',
  ellipsis:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="6" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="18" cy="12" r="1.8"/></svg>',
  grid:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  layout:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>',
  brightDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 5v1.5M12 17.5V19M5 12h1.5M17.5 12H19M7.2 7.2l1 1M15.8 15.8l1 1M16.8 7.2l-1 1M8.2 15.8l-1 1"/></svg>',
  brightUp:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3 7 7M17 17l1.7 1.7M18.7 5.3 17 7M7 17l-1.7 1.7"/></svg>',
  missionControl:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="14" y="4" width="7" height="5" rx="1.2"/><rect x="8" y="14" width="9" height="6" rx="1.5"/></svg>',
  spotlight:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="m20 20-4.5-4.5"/></svg>',
  moon:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>',
  prevTrack:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11.5 12 19 7v10l-7.5-5ZM4.5 12 12 7v10l-7.5-5Z"/></svg>',
  playPause:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4.5 7.5 12 12l-7.5 4.5v-9ZM14.5 7.5h2.2v9h-2.2v-9ZM18.3 7.5h2.2v9h-2.2v-9Z"/></svg>',
  nextTrack:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.5 12 5 7v10l7.5-5ZM19.5 12 12 7v10l7.5-5Z"/></svg>',
  volMute:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 6 6.5 9.5H3v5h3.5L11 18V6Z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/></svg>',
  volDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 6 6.5 9.5H3v5h3.5L11 18V6Z"/><path d="M15.5 9.5a3.5 3.5 0 0 1 0 5"/></svg>',
  volUp:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 6 6.5 9.5H3v5h3.5L11 18V6Z"/><path d="M15.5 9.5a3.5 3.5 0 0 1 0 5M18.5 7a7 7 0 0 1 0 10"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4.5 4.5L19 7.5"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  chevronDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  arrowLeft:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 7-5 5 5 5"/></svg>',
  arrowRight:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 7 5 5-5 5"/></svg>',
  arrowUp:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 14 5-5 5 5"/></svg>',
  arrowDown:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>',
  paste:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>',
  plus:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
}

export const APP_ICONS = {
  terminal:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 8 4 4-4 4M12 16h6"/></svg>',
  claude:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/></svg>',
  xcode:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 4.5 5 5-9.5 9.5-5-5 9.5-9.5ZM6 18l-2 2M15 9l-6 6"/></svg>',
  vscode:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 4 4 2v12l-4 2-9-8 9-8ZM4 9l5 3-5 3"/></svg>',
  safari:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5"/></svg>',
  finder:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 4v9h2M9 10v1M15 10v1M8.5 15.5c1.2 1.2 5.8 1.2 7 0"/></svg>',
  desktop:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2.5"/><path d="M8 20h8M12 16v4"/></svg>',
}

function buildAlternates(entries?: Keys): Alternates | undefined {
  if (!entries) return undefined
  const out: Alternates = {}
  for (const dir of ALL_DIRECTIONS) {
    const entry = entries[dir]
    if (entry == null) continue
    out[dir] = typeof entry === 'string' ? {label: entry, output: entry} : entry
  }
  return out
}

function charKey(
  label: string,
  opts: {
    output?: string
    shifted?: string
    alternates?: Keys
    grow?: number
    hwCode?: string
    hwKey?: string
    name?: string
    halfHeight?: boolean
    icon?: keyof typeof ICONS
  } = {},
): CharCell {
  const dual = opts.shifted != null ? {primary: label, shifted: opts.shifted} : undefined
  const alternates: Keys | undefined =
    opts.shifted != null
      ? {south: opts.shifted, ...(opts.alternates || {})}
      : opts.alternates
  return {
    type: 'char',
    center: {
      label,
      output: opts.output ?? label,
      shiftedLabel: opts.shifted,
      shiftedOutput: opts.shifted,
      name: opts.name,
      code: opts.hwCode,
      hwKey: opts.hwKey,
    },
    dual,
    alternates: buildAlternates(alternates),
    grow: opts.grow ?? 1,
    hwCode: opts.hwCode,
    hwKey: opts.hwKey,
    halfHeight: opts.halfHeight,
    icon: opts.icon,
  }
}

function specialKey(
  action: Action,
  label: string,
  grow: number,
  opts: {
    symbol?: string
    icon?: keyof typeof ICONS
    alternates?: Keys
    hwCode?: string
    hwKey?: string
    align?: 'left' | 'right' | 'center'
    mediaIcon?: keyof typeof ICONS
    fnText?: string
    fnOutput?: string
    fnCode?: string
    modSide?: 'left' | 'right'
  } = {},
): SpecialCell {
  return {
    type: 'special',
    action,
    label,
    symbol: opts.symbol,
    icon: opts.icon,
    alternates: buildAlternates(opts.alternates),
    grow,
    hwCode: opts.hwCode,
    hwKey: opts.hwKey,
    align: opts.align,
    mediaIcon: opts.mediaIcon,
    fnText: opts.fnText,
    fnOutput: opts.fnOutput,
    fnCode: opts.fnCode,
    modSide: opts.modSide,
  }
}

const COMPACT_SPACE_KEY: CharCell = {
  type: 'char',
  center: {label: 'U.S.', output: ' ', name: 'space', code: 'Space', hwKey: ' '},
  alternates: buildAlternates({
    west: {label: '←', fnLabel: '↖', fnName: 'home', output: ESC + '[D', code: 'ArrowLeft', hwKey: 'ArrowLeft'},
    north: {label: '↑', fnLabel: '⇞', fnName: 'pgup', output: ESC + '[A', code: 'ArrowUp', hwKey: 'ArrowUp'},
    east: {label: '→', fnLabel: '↘', fnName: 'end', output: ESC + '[C', code: 'ArrowRight', hwKey: 'ArrowRight'},
    south: {label: '↓', fnLabel: '⇟', fnName: 'pgdn', output: ESC + '[B', code: 'ArrowDown', hwKey: 'ArrowDown'},
  }),
  grow: 3.45,
  hwCode: 'Space',
  hwKey: ' ',
}

const CLAMSHELL_SPACE_KEY: CharCell = {
  type: 'char',
  center: {label: '', output: ' ', name: 'space', code: 'Space', hwKey: ' '},
  alternates: buildAlternates({
    west: {label: '←', fnLabel: '↖', fnName: 'home', output: ESC + '[D', code: 'ArrowLeft', hwKey: 'ArrowLeft'},
    north: {label: '↑', fnLabel: '⇞', fnName: 'pgup', output: ESC + '[A', code: 'ArrowUp', hwKey: 'ArrowUp'},
    east: {label: '→', fnLabel: '↘', fnName: 'end', output: ESC + '[C', code: 'ArrowRight', hwKey: 'ArrowRight'},
    south: {label: '↓', fnLabel: '⇟', fnName: 'pgdn', output: ESC + '[B', code: 'ArrowDown', hwKey: 'ArrowDown'},
  }),
  grow: 5.0,
  hwCode: 'Space',
  hwKey: ' ',
}

/**
 * Layout A — Compact Portrait 5-Row Mac Layout (47 keys)
 * Spec: docs/mobile-nimvo-ux-spec.md Section 3.2
 */
export const COMPACT_PORTRAIT_LAYOUT: KeyDeckLayout = {
  id: 'compact-primary',
  variant: 'compact',
  rows: [
    {
      cells: [
        charKey('`', {shifted: '~', hwCode: 'Backquote'}),
        charKey('1', {shifted: '!', hwCode: 'Digit1'}),
        charKey('2', {shifted: '@', hwCode: 'Digit2'}),
        charKey('3', {shifted: '#', hwCode: 'Digit3'}),
        charKey('4', {shifted: '$', hwCode: 'Digit4'}),
        charKey('5', {shifted: '%', hwCode: 'Digit5'}),
        charKey('6', {shifted: '^', hwCode: 'Digit6'}),
        charKey('7', {shifted: '&', hwCode: 'Digit7'}),
        charKey('8', {shifted: '*', hwCode: 'Digit8'}),
        charKey('9', {shifted: '(', alternates: {southEast: '-', northWest: '_'}, hwCode: 'Digit9'}),
        charKey('0', {shifted: ')', alternates: {southEast: '=', northWest: '+'}, hwCode: 'Digit0'}),
      ],
    },
    {
      cells: [
        specialKey('tab', 'tab', 1, {symbol: '⇥', hwCode: 'Tab', hwKey: 'Tab'}),
        charKey('q', {hwCode: 'KeyQ'}),
        charKey('w', {hwCode: 'KeyW'}),
        charKey('e', {hwCode: 'KeyE'}),
        charKey('r', {hwCode: 'KeyR'}),
        charKey('t', {hwCode: 'KeyT'}),
        charKey('y', {hwCode: 'KeyY'}),
        charKey('u', {hwCode: 'KeyU'}),
        charKey('i', {hwCode: 'KeyI'}),
        charKey('o', {alternates: {southWest: '[', southEast: ']', northWest: '{', northEast: '}'}, hwCode: 'KeyO'}),
        charKey('p', {alternates: {southEast: '\\', northEast: '|'}, hwCode: 'KeyP'}),
      ],
    },
    {
      cells: [
        specialKey('capslock', 'caps lock', 1.35, {symbol: '⇪', hwCode: 'CapsLock', hwKey: 'CapsLock'}),
        charKey('a', {hwCode: 'KeyA'}),
        charKey('s', {hwCode: 'KeyS'}),
        charKey('d', {hwCode: 'KeyD'}),
        charKey('f', {hwCode: 'KeyF'}),
        charKey('g', {hwCode: 'KeyG'}),
        charKey('h', {hwCode: 'KeyH'}),
        charKey('j', {hwCode: 'KeyJ'}),
        charKey('k', {alternates: {southEast: ';', northEast: ':'}, hwCode: 'KeyK'}),
        charKey('l', {grow: 1.15, alternates: {southEast: "'", northEast: '"'}, hwCode: 'KeyL'}),
      ],
    },
    {
      cells: [
        specialKey('shift', 'shift', 1.35, {symbol: '⇧', hwCode: 'ShiftLeft', hwKey: 'Shift', modSide: 'left'}),
        charKey('z', {hwCode: 'KeyZ'}),
        charKey('x', {hwCode: 'KeyX'}),
        charKey('c', {hwCode: 'KeyC'}),
        charKey('v', {hwCode: 'KeyV'}),
        charKey('b', {hwCode: 'KeyB'}),
        charKey('n', {alternates: {southWest: ',', northWest: '<'}, hwCode: 'KeyN'}),
        charKey('m', {alternates: {southWest: '.', northWest: '>', southEast: '/', northEast: '?'}, hwCode: 'KeyM'}),
        specialKey('backspace', 'delete', 1.75, {icon: 'delete', hwCode: 'Backspace', hwKey: 'Backspace'}),
      ],
    },
    {
      bottomRow: true,
      cells: [
        specialKey('escape', 'esc', 1.05, {
          symbol: 'esc',
          hwCode: 'Escape',
          hwKey: 'Escape',
          alternates: {
            northEast: {label: '123', output: '', action: 'symbols', name: 'symbols'},
          },
        }),
        specialKey('control', 'ctrl', 1.0, {
          symbol: '⌃',
          hwCode: 'ControlLeft',
          hwKey: 'Control',
          alternates: {
            northEast: {label: 'fn', output: '', action: 'function', name: 'fn'},
            southWest: {label: 'image', output: '', action: 'attach-image', icon: 'image'},
          },
        }),
        specialKey('alternate', 'option', 1.0, {
          symbol: '⌥',
          hwCode: 'AltLeft',
          hwKey: 'Alt',
          alternates: {
            northEast: {label: '123', output: '', action: 'symbols', name: 'symbols'},
            southWest: {label: 'settings', output: '', action: 'keyboard-settings', icon: 'settings'},
          },
        }),
        specialKey('command', 'command', 1.1, {
          symbol: '⌘',
          hwCode: 'MetaLeft',
          hwKey: 'Meta',
        }),
        COMPACT_SPACE_KEY,
        specialKey('enter', 'return', 1.8, {
          symbol: 'return',
          hwCode: 'Enter',
          hwKey: 'Enter',
          alternates: {
            southEast: {label: 'hide', output: '', action: 'dismiss', icon: 'dismiss'},
          },
        }),
      ],
    },
  ],
}

/**
 * Layer 2 — Dedicated Symbol & Fn Layer for Compact Portrait
 * Spec: docs/mobile-nimvo-ux-spec.md Section 3.2 (Path 2)
 */
export const COMPACT_SYMBOL_LAYOUT: KeyDeckLayout = {
  id: 'compact-symbols',
  variant: 'compact',
  rows: [
    {
      cells: [
        charKey('`', {hwCode: 'Backquote'}),
        charKey('-', {hwCode: 'Minus'}),
        charKey('=', {hwCode: 'Equal'}),
        charKey('[', {hwCode: 'BracketLeft'}),
        charKey(']', {hwCode: 'BracketRight'}),
        charKey('\\', {hwCode: 'Backslash'}),
        charKey(';', {hwCode: 'Semicolon'}),
        charKey("'", {hwCode: 'Quote'}),
        charKey(',', {hwCode: 'Comma'}),
        charKey('.', {hwCode: 'Period'}),
        charKey('/', {hwCode: 'Slash'}),
      ],
    },
    {
      cells: [
        charKey('~', {hwCode: 'Backquote'}),
        charKey('_', {hwCode: 'Minus'}),
        charKey('+', {hwCode: 'Equal'}),
        charKey('{', {hwCode: 'BracketLeft'}),
        charKey('}', {hwCode: 'BracketRight'}),
        charKey('|', {hwCode: 'Backslash'}),
        charKey(':', {hwCode: 'Semicolon'}),
        charKey('"', {hwCode: 'Quote'}),
        charKey('<', {hwCode: 'Comma'}),
        charKey('>', {hwCode: 'Period'}),
        charKey('?', {hwCode: 'Slash'}),
      ],
    },
    {
      cells: [
        charKey('F1', {output: ESC + 'OP', hwCode: 'F1', hwKey: 'F1'}),
        charKey('F2', {output: ESC + 'OQ', hwCode: 'F2', hwKey: 'F2'}),
        charKey('F3', {output: ESC + 'OR', hwCode: 'F3', hwKey: 'F3'}),
        charKey('F4', {output: ESC + 'OS', hwCode: 'F4', hwKey: 'F4'}),
        charKey('F5', {output: ESC + '[15~', hwCode: 'F5', hwKey: 'F5'}),
        charKey('F6', {output: ESC + '[17~', hwCode: 'F6', hwKey: 'F6'}),
        charKey('F7', {output: ESC + '[18~', hwCode: 'F7', hwKey: 'F7'}),
        charKey('F8', {output: ESC + '[19~', hwCode: 'F8', hwKey: 'F8'}),
        charKey('F9', {output: ESC + '[20~', hwCode: 'F9', hwKey: 'F9'}),
        charKey('F10', {output: ESC + '[21~', hwCode: 'F10', hwKey: 'F10'}),
      ],
    },
    {
      cells: [
        charKey('F11', {output: ESC + '[23~', hwCode: 'F11', hwKey: 'F11'}),
        charKey('F12', {output: ESC + '[24~', hwCode: 'F12', hwKey: 'F12'}),
        charKey('Home', {output: ESC + '[H', hwCode: 'Home', hwKey: 'Home'}),
        charKey('PgUp', {output: ESC + '[5~', hwCode: 'PageUp', hwKey: 'PageUp'}),
        charKey('PgDn', {output: ESC + '[6~', hwCode: 'PageDown', hwKey: 'PageDown'}),
        charKey('End', {output: ESC + '[F', hwCode: 'End', hwKey: 'End'}),
        charKey('←', {output: ESC + '[D', hwCode: 'ArrowLeft', hwKey: 'ArrowLeft'}),
        charKey('↑', {output: ESC + '[A', hwCode: 'ArrowUp', hwKey: 'ArrowUp'}),
        charKey('↓', {output: ESC + '[B', hwCode: 'ArrowDown', hwKey: 'ArrowDown'}),
        charKey('→', {output: ESC + '[C', hwCode: 'ArrowRight', hwKey: 'ArrowRight'}),
        specialKey('forward-delete', 'forward delete', 1, {icon: 'forwardDelete', hwCode: 'Delete', hwKey: 'Delete'}),
      ],
    },
    {
      bottomRow: true,
      cells: [
        specialKey('symbols', 'ABC', 1.3, {symbol: 'ABC'}),
        specialKey('control', 'ctrl', 1.0, {symbol: '⌃', hwCode: 'ControlLeft', hwKey: 'Control'}),
        specialKey('alternate', 'option', 1.0, {symbol: '⌥', hwCode: 'AltLeft', hwKey: 'Alt'}),
        specialKey('command', 'command', 1.1, {symbol: '⌘', hwCode: 'MetaLeft', hwKey: 'Meta'}),
        specialKey('shift', 'shift', 1, {symbol: '⇧', hwCode: 'ShiftLeft', hwKey: 'Shift', modSide: 'left'}),
        {...COMPACT_SPACE_KEY, grow: 2.2},
        specialKey('enter', 'return', 1.8, {symbol: 'return', hwCode: 'Enter', hwKey: 'Enter'}),
      ],
    },
  ],
}

/**
 * Layout B — Full 6-Row Clamshell / Landscape / iPhone Duo / iPad Mac Layout
 * Spec: docs/mobile-nimvo-ux-spec.md Section 3.3
 */
export const CLAMSHELL_FULL_LAYOUT: KeyDeckLayout = {
  id: 'clamshell-full',
  variant: 'clamshell',
  hardwareUppercase: true,
  rows: [
    {
      mediaRow: true,
      cells: [
        specialKey('escape', 'esc', 1.15, {symbol: 'esc', align: 'left', hwCode: 'Escape', hwKey: 'Escape'}),
        specialKey('media-bright-down', 'Brightness Down', 1, {mediaIcon: 'brightDown', fnText: 'F1', fnOutput: ESC + 'OP', fnCode: 'F1'}),
        specialKey('media-bright-up', 'Brightness Up', 1, {mediaIcon: 'brightUp', fnText: 'F2', fnOutput: ESC + 'OQ', fnCode: 'F2'}),
        specialKey('media-mission-control', 'Mission Control', 1, {mediaIcon: 'missionControl', fnText: 'F3', fnOutput: ESC + 'OR', fnCode: 'F3'}),
        specialKey('media-spotlight', 'Spotlight', 1, {mediaIcon: 'spotlight', fnText: 'F4', fnOutput: ESC + 'OS', fnCode: 'F4'}),
        specialKey('media-dictation', 'Dictation', 1, {mediaIcon: 'mic', fnText: 'F5', fnOutput: ESC + '[15~', fnCode: 'F5'}),
        specialKey('media-dnd', 'Focus', 1, {mediaIcon: 'moon', fnText: 'F6', fnOutput: ESC + '[17~', fnCode: 'F6'}),
        specialKey('media-prev', 'Previous', 1, {mediaIcon: 'prevTrack', fnText: 'F7', fnOutput: ESC + '[18~', fnCode: 'F7'}),
        specialKey('media-play', 'Play / Pause', 1, {mediaIcon: 'playPause', fnText: 'F8', fnOutput: ESC + '[19~', fnCode: 'F8'}),
        specialKey('media-next', 'Next', 1, {mediaIcon: 'nextTrack', fnText: 'F9', fnOutput: ESC + '[20~', fnCode: 'F9'}),
        specialKey('media-mute', 'Mute', 1, {mediaIcon: 'volMute', fnText: 'F10', fnOutput: ESC + '[21~', fnCode: 'F10'}),
        specialKey('media-vol-down', 'Volume Down', 1, {mediaIcon: 'volDown', fnText: 'F11', fnOutput: ESC + '[23~', fnCode: 'F11'}),
        specialKey('media-vol-up', 'Volume Up', 1, {mediaIcon: 'volUp', fnText: 'F12', fnOutput: ESC + '[24~', fnCode: 'F12'}),
      ],
    },
    {
      cells: [
        charKey('`', {shifted: '~', hwCode: 'Backquote'}),
        charKey('1', {shifted: '!', hwCode: 'Digit1'}),
        charKey('2', {shifted: '@', hwCode: 'Digit2'}),
        charKey('3', {shifted: '#', hwCode: 'Digit3'}),
        charKey('4', {shifted: '$', hwCode: 'Digit4'}),
        charKey('5', {shifted: '%', hwCode: 'Digit5'}),
        charKey('6', {shifted: '^', hwCode: 'Digit6'}),
        charKey('7', {shifted: '&', hwCode: 'Digit7'}),
        charKey('8', {shifted: '*', hwCode: 'Digit8'}),
        charKey('9', {shifted: '(', hwCode: 'Digit9'}),
        charKey('0', {shifted: ')', hwCode: 'Digit0'}),
        charKey('-', {shifted: '_', hwCode: 'Minus'}),
        charKey('=', {shifted: '+', hwCode: 'Equal'}),
        specialKey('backspace', 'delete', 1.65, {symbol: 'delete', align: 'right', hwCode: 'Backspace', hwKey: 'Backspace'}),
      ],
    },
    {
      cells: [
        specialKey('tab', 'tab', 1.45, {symbol: 'tab', align: 'left', hwCode: 'Tab', hwKey: 'Tab'}),
        charKey('q', {hwCode: 'KeyQ'}),
        charKey('w', {hwCode: 'KeyW'}),
        charKey('e', {hwCode: 'KeyE'}),
        charKey('r', {hwCode: 'KeyR'}),
        charKey('t', {hwCode: 'KeyT'}),
        charKey('y', {hwCode: 'KeyY'}),
        charKey('u', {hwCode: 'KeyU'}),
        charKey('i', {hwCode: 'KeyI'}),
        charKey('o', {hwCode: 'KeyO'}),
        charKey('p', {hwCode: 'KeyP'}),
        charKey('[', {shifted: '{', hwCode: 'BracketLeft'}),
        charKey(']', {shifted: '}', hwCode: 'BracketRight'}),
        charKey('\\', {shifted: '|', grow: 1.15, hwCode: 'Backslash'}),
      ],
    },
    {
      cells: [
        specialKey('capslock', 'caps lock', 1.7, {symbol: 'caps lock', align: 'left', hwCode: 'CapsLock', hwKey: 'CapsLock'}),
        charKey('a', {hwCode: 'KeyA'}),
        charKey('s', {hwCode: 'KeyS'}),
        charKey('d', {hwCode: 'KeyD'}),
        charKey('f', {hwCode: 'KeyF'}),
        charKey('g', {hwCode: 'KeyG'}),
        charKey('h', {hwCode: 'KeyH'}),
        charKey('j', {hwCode: 'KeyJ'}),
        charKey('k', {hwCode: 'KeyK'}),
        charKey('l', {hwCode: 'KeyL'}),
        charKey(';', {shifted: ':', hwCode: 'Semicolon'}),
        charKey("'", {shifted: '"', hwCode: 'Quote'}),
        specialKey('enter', 'return', 1.8, {symbol: 'return', align: 'right', hwCode: 'Enter', hwKey: 'Enter'}),
      ],
    },
    {
      cells: [
        specialKey('shift', 'shift', 2.15, {symbol: '⇧', align: 'left', hwCode: 'ShiftLeft', hwKey: 'Shift', modSide: 'left'}),
        charKey('z', {hwCode: 'KeyZ'}),
        charKey('x', {hwCode: 'KeyX'}),
        charKey('c', {hwCode: 'KeyC'}),
        charKey('v', {hwCode: 'KeyV'}),
        charKey('b', {hwCode: 'KeyB'}),
        charKey('n', {hwCode: 'KeyN'}),
        charKey('m', {hwCode: 'KeyM'}),
        charKey(',', {shifted: '<', hwCode: 'Comma'}),
        charKey('.', {shifted: '>', hwCode: 'Period'}),
        charKey('/', {shifted: '?', hwCode: 'Slash'}),
        specialKey('shift', 'shift', 2.15, {symbol: '⇧', align: 'right', hwCode: 'ShiftRight', hwKey: 'Shift', modSide: 'right'}),
      ],
    },
    {
      bottomRow: true,
      cells: [
        specialKey('function', 'fn', 1.0, {icon: 'globe', hwCode: 'Fn', hwKey: 'Fn'}),
        specialKey('control', 'control', 1.0, {symbol: '⌃', hwCode: 'ControlLeft', hwKey: 'Control'}),
        specialKey('alternate', 'option', 1.0, {symbol: '⌥', hwCode: 'AltLeft', hwKey: 'Alt', modSide: 'left'}),
        specialKey('command', 'command', 1.25, {symbol: '⌘', hwCode: 'MetaLeft', hwKey: 'Meta', modSide: 'left'}),
        CLAMSHELL_SPACE_KEY,
        specialKey('command', 'command', 1.25, {symbol: '⌘', hwCode: 'MetaRight', hwKey: 'Meta', modSide: 'right'}),
        specialKey('alternate', 'option', 1.0, {symbol: '⌥', hwCode: 'AltRight', hwKey: 'Alt', modSide: 'right'}),
        charKey('←', {output: ESC + '[D', hwCode: 'ArrowLeft', hwKey: 'ArrowLeft', halfHeight: true, icon: 'arrowLeft'}),
        {
          type: 'arrow-stack',
          grow: 1.0,
          up: charKey('↑', {output: ESC + '[A', hwCode: 'ArrowUp', hwKey: 'ArrowUp', halfHeight: true, icon: 'arrowUp'}),
          down: charKey('↓', {output: ESC + '[B', hwCode: 'ArrowDown', hwKey: 'ArrowDown', halfHeight: true, icon: 'arrowDown'}),
        },
        charKey('→', {output: ESC + '[C', hwCode: 'ArrowRight', hwKey: 'ArrowRight', halfHeight: true, icon: 'arrowRight'}),
      ],
    },
  ],
}

function browserShortcuts(prefix: string): ShortcutPreset[] {
  return [
    {id: `${prefix}-url`, label: '⌘L', title: 'Address bar', category: 'nav', steps: [{key: 'l', code: 'KeyL', output: '\x1bl', mods: ['command']}]},
    {id: `${prefix}-tab`, label: '⌘T', title: 'New tab', category: 'nav', steps: [{key: 't', code: 'KeyT', output: '\x1bt', mods: ['command']}]},
    {id: `${prefix}-reopen`, label: '⇧⌘T', title: 'Reopen tab', category: 'nav', steps: [{key: 't', code: 'KeyT', output: '\x1bT', mods: ['shift', 'command']}]},
    {id: `${prefix}-back`, label: '⌘[', title: 'Back', category: 'nav', steps: [{key: '[', code: 'BracketLeft', output: '\x1b[', mods: ['command']}]},
    {id: `${prefix}-fwd`, label: '⌘]', title: 'Forward', category: 'nav', steps: [{key: ']', code: 'BracketRight', output: '\x1b]', mods: ['command']}]},
    {id: `${prefix}-reload`, label: '⌘R', title: 'Reload', category: 'view', steps: [{key: 'r', code: 'KeyR', output: '\x1br', mods: ['command']}]},
    {id: `${prefix}-find`, label: '⌘F', title: 'Find', category: 'edit', steps: [{key: 'f', code: 'KeyF', output: '\x1bf', mods: ['command']}]},
    {id: `${prefix}-close`, label: '⌘W', title: 'Close tab', category: 'system', steps: [{key: 'w', code: 'KeyW', output: '\x1bw', mods: ['command']}]},
    {id: `${prefix}-devtools`, label: '⌥⌘I', title: 'DevTools', category: 'view', steps: [{key: 'i', code: 'KeyI', output: '\x1bi', mods: ['alternate', 'command']}]},
  ]
}

function editorShortcuts(prefix: string): ShortcutPreset[] {
  return [
    {id: `${prefix}-file`, label: '⌘P', title: 'Quick Open', category: 'nav', steps: [{key: 'p', code: 'KeyP', output: '\x1bp', mods: ['command']}]},
    {id: `${prefix}-cmd`, label: '⇧⌘P', title: 'Command Palette', category: 'system', steps: [{key: 'p', code: 'KeyP', output: '\x1bP', mods: ['shift', 'command']}]},
    {id: `${prefix}-save`, label: '⌘S', title: 'Save', category: 'edit', steps: [{key: 's', code: 'KeyS', output: '\x1bs', mods: ['command']}]},
    {id: `${prefix}-side`, label: '⌘B', title: 'Toggle Sidebar', category: 'view', steps: [{key: 'b', code: 'KeyB', output: '\x1bb', mods: ['command']}]},
    {id: `${prefix}-find-files`, label: '⇧⌘F', title: 'Find in Files', category: 'nav', steps: [{key: 'f', code: 'KeyF', output: '\x1bF', mods: ['shift', 'command']}]},
    {id: `${prefix}-term`, label: '⌃`', title: 'Terminal', category: 'view', steps: [{key: '`', code: 'Backquote', output: '\x00', mods: ['control']}]},
    {id: `${prefix}-symbol`, label: '⇧⌘O', title: 'Go to Symbol', category: 'nav', steps: [{key: 'o', code: 'KeyO', output: '\x1bO', mods: ['shift', 'command']}]},
    {id: `${prefix}-format`, label: '⇧⌥F', title: 'Format', category: 'edit', steps: [{key: 'f', code: 'KeyF', output: '\x1bF', mods: ['shift', 'alternate']}]},
  ]
}

function agentTerminalShortcuts(prefix: string): ShortcutPreset[] {
  return [
    {id: `${prefix}-plan`, label: '⇧Tab', title: 'Plan mode', category: 'nav', steps: [{key: 'Tab', code: 'Tab', output: ESC + '[Z', mods: ['shift']}]},
    {id: `${prefix}-sigint`, label: '⌃C', title: 'Interrupt', category: 'system', steps: [{key: 'c', code: 'KeyC', output: '\x03', mods: ['control']}]},
    {id: `${prefix}-eof`, label: '⌃D', title: 'EOF', category: 'system', steps: [{key: 'd', code: 'KeyD', output: '\x04', mods: ['control']}]},
    {id: `${prefix}-compact`, label: '/compact', title: 'Compact', category: 'system', steps: [{key: 'Enter', code: 'Enter', output: '/compact\r', mods: []}]},
    {id: `${prefix}-clear`, label: '/clear', title: 'Clear', category: 'edit', steps: [{key: 'Enter', code: 'Enter', output: '/clear\r', mods: []}]},
    {id: `${prefix}-status`, label: 'git status', title: 'Git status', category: 'view', steps: [{key: 'Enter', code: 'Enter', output: 'git status\r', mods: []}]},
    {id: `${prefix}-diff`, label: 'git diff', title: 'Diff', category: 'view', steps: [{key: 'Enter', code: 'Enter', output: 'git diff\r', mods: []}]},
    {id: `${prefix}-paste`, label: '⌘V', title: 'Paste', category: 'edit', steps: [{key: 'v', code: 'KeyV', output: '\x1bv', mods: ['command']}]},
    {id: `${prefix}-esc`, label: 'Esc', title: 'Esc', category: 'nav', steps: [{key: 'Escape', code: 'Escape', output: ESC, mods: []}]},
  ]
}

export const APP_SHORTCUT_PRESETS: Record<string, AppPreset> = {
  terminal: {
    id: 'terminal',
    name: 'Terminal',
    badge: '>_',
    accent: '#5c8cff',
    icon: 'terminal',
    shortcuts: [
      {id: 'term-new-tab', label: '⌘T', title: 'New tab', category: 'nav', steps: [{key: 't', code: 'KeyT', output: '\x1bt', mods: ['command']}]},
      {id: 'term-close', label: '⌘W', title: 'Close pane', category: 'system', steps: [{key: 'w', code: 'KeyW', output: '\x1bw', mods: ['command']}]},
      {id: 'term-clear-scroll', label: '⌘K', title: 'Clear scrollback', category: 'view', steps: [{key: 'k', code: 'KeyK', output: '\x0c', mods: ['command']}]},
      ...agentTerminalShortcuts('term'),
    ],
  },
  ghostty: {
    id: 'ghostty',
    name: 'Ghostty',
    badge: '>_',
    accent: '#5c8cff',
    icon: 'terminal',
    shortcuts: agentTerminalShortcuts('gh'),
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    badge: '✳',
    accent: '#d97857',
    icon: 'claude',
    shortcuts: agentTerminalShortcuts('cl'),
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    badge: '>_',
    accent: '#40d187',
    icon: 'terminal',
    shortcuts: agentTerminalShortcuts('cx'),
  },
  pi: {
    id: 'pi',
    name: 'Pi',
    badge: 'π',
    accent: '#9e7aff',
    icon: 'terminal',
    shortcuts: agentTerminalShortcuts('pi'),
  },
  agy: {
    id: 'agy',
    name: 'Antigravity',
    badge: '✦',
    accent: '#5c8cff',
    icon: 'terminal',
    shortcuts: agentTerminalShortcuts('agy'),
  },
  xcode: {
    id: 'xcode',
    name: 'Xcode',
    badge: '🔨',
    accent: '#3b82f6',
    icon: 'xcode',
    shortcuts: [
      {id: 'xc-open', label: '⇧⌘O', title: 'Open Quickly', category: 'nav', steps: [{key: 'o', code: 'KeyO', output: '\x1bO', mods: ['shift', 'command']}]},
      {id: 'xc-build', label: '⌘B', title: 'Build', category: 'system', steps: [{key: 'b', code: 'KeyB', output: '\x1bb', mods: ['command']}]},
      {id: 'xc-run', label: '⌘R', title: 'Run', category: 'system', steps: [{key: 'r', code: 'KeyR', output: '\x1br', mods: ['command']}]},
      {id: 'xc-test', label: '⌘U', title: 'Test', category: 'system', steps: [{key: 'u', code: 'KeyU', output: '\x1bu', mods: ['command']}]},
      {id: 'xc-stop', label: '⌘.', title: 'Stop', category: 'system', steps: [{key: '.', code: 'Period', output: '\x1b.', mods: ['command']}]},
      {id: 'xc-nav', label: '⌘0', title: 'Navigator', category: 'view', steps: [{key: '0', code: 'Digit0', output: '\x1b0', mods: ['command']}]},
      {id: 'xc-insp', label: '⌥⌘0', title: 'Inspector', category: 'view', steps: [{key: '0', code: 'Digit0', output: '\x1b0', mods: ['alternate', 'command']}]},
      {id: 'xc-clean', label: '⇧⌘K', title: 'Clean', category: 'system', steps: [{key: 'k', code: 'KeyK', output: '\x1bK', mods: ['shift', 'command']}]},
    ],
  },
  vscode: {
    id: 'vscode',
    name: 'VS Code',
    badge: '</>',
    accent: '#29b3c7',
    icon: 'vscode',
    shortcuts: editorShortcuts('vs'),
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    badge: '</>',
    accent: '#29b3c7',
    icon: 'vscode',
    shortcuts: editorShortcuts('cur'),
  },
  safari: {
    id: 'safari',
    name: 'Safari',
    badge: '🧭',
    accent: '#40d187',
    icon: 'safari',
    shortcuts: browserShortcuts('sf'),
  },
  chrome: {
    id: 'chrome',
    name: 'Chrome',
    badge: '◎',
    accent: '#4285f4',
    icon: 'safari',
    shortcuts: browserShortcuts('ch'),
  },
  arc: {
    id: 'arc',
    name: 'Arc',
    badge: '◠',
    accent: '#7c6cff',
    icon: 'safari',
    shortcuts: browserShortcuts('arc'),
  },
  finder: {
    id: 'finder',
    name: 'Finder',
    badge: '☺',
    accent: '#5c8cff',
    icon: 'finder',
    shortcuts: [
      {id: 'fn-back', label: '⌘[', title: 'Back', category: 'nav', steps: [{key: '[', code: 'BracketLeft', output: '\x1b[', mods: ['command']}]},
      {id: 'fn-fwd', label: '⌘]', title: 'Forward', category: 'nav', steps: [{key: ']', code: 'BracketRight', output: '\x1b]', mods: ['command']}]},
      {id: 'fn-new', label: '⌘N', title: 'New window', category: 'system', steps: [{key: 'n', code: 'KeyN', output: '\x1bn', mods: ['command']}]},
      {id: 'fn-folder', label: '⇧⌘N', title: 'New folder', category: 'edit', steps: [{key: 'n', code: 'KeyN', output: '\x1bN', mods: ['shift', 'command']}]},
      {id: 'fn-tab', label: '⌘T', title: 'New tab', category: 'nav', steps: [{key: 't', code: 'KeyT', output: '\x1bt', mods: ['command']}]},
      {id: 'fn-quick', label: 'Space', title: 'Quick Look', category: 'view', steps: [{key: ' ', code: 'Space', output: ' ', mods: []}]},
      {id: 'fn-info', label: '⌘I', title: 'Get Info', category: 'view', steps: [{key: 'i', code: 'KeyI', output: '\x1bi', mods: ['command']}]},
      {id: 'fn-go', label: '⇧⌘G', title: 'Go to folder', category: 'nav', steps: [{key: 'g', code: 'KeyG', output: '\x1bG', mods: ['shift', 'command']}]},
      {id: 'fn-copy-path', label: '⌥⌘C', title: 'Copy path', category: 'edit', steps: [{key: 'c', code: 'KeyC', output: '\x1bc', mods: ['alternate', 'command']}]},
      {id: 'fn-hidden', label: '⇧⌘.', title: 'Hidden files', category: 'view', steps: [{key: '.', code: 'Period', output: '\x1b.', mods: ['shift', 'command']}]},
      {id: 'fn-trash', label: '⌘⌫', title: 'Move to Trash', category: 'edit', destructive: true, steps: [{key: 'Backspace', code: 'Backspace', output: '\x15', mods: ['command']}]},
    ],
  },
  desktop: {
    id: 'desktop',
    name: 'macOS',
    badge: '⌘',
    accent: '#5c8cff',
    icon: 'desktop',
    shortcuts: [
      {id: 'mac-homerow', label: '⌘⇧␣', title: 'Homerow', category: 'nav', steps: [{key: ' ', code: 'Space', output: ' ', mods: ['command', 'shift']}]},
      {id: 'mac-spot', label: '⌘␣', title: 'Spotlight', category: 'nav', steps: [{key: ' ', code: 'Space', output: ' ', mods: ['command']}]},
      {id: 'mac-mc', label: '⌃↑', title: 'Mission Control', category: 'view', steps: [{key: 'ArrowUp', code: 'ArrowUp', output: ESC + '[A', mods: ['control']}]},
      {id: 'mac-tab', label: '⌘⇥', title: 'Switch App', category: 'nav', steps: [{key: 'Tab', code: 'Tab', output: TAB, mods: ['command']}]},
    ],
  },
}

const BUNDLE_ID_MAP: Record<string, string> = {
  'com.apple.finder': 'finder',
  'com.apple.safari': 'safari',
  'com.apple.safaritechnologypreview': 'safari',
  'com.google.chrome': 'chrome',
  'com.google.chrome.canary': 'chrome',
  'com.google.chrome.beta': 'chrome',
  'com.brave.browser': 'chrome',
  'com.microsoft.edgemac': 'chrome',
  'company.thebrowser.browser': 'arc',
  'com.microsoft.vscode': 'vscode',
  'com.microsoft.vscodeinsiders': 'vscode',
  'com.vscodium': 'vscode',
  'com.todesktop.230313mzl4w4u92': 'cursor',
  'com.apple.dt.xcode': 'xcode',
  'com.mitchellh.ghostty': 'terminal',
  'com.apple.terminal': 'terminal',
  'com.googlecode.iterm2': 'terminal',
  'dev.warp.warp-stable': 'terminal',
  'net.kovidgoyal.kitty': 'terminal',
  'io.alacritty': 'terminal',
  'com.github.wez.wezterm': 'terminal',
  'com.anthropic.claudefordesktop': 'claude',
}

export function bundleIdToAppPreset(bundleId: string | null | undefined): string {
  if (!bundleId) return 'desktop'
  const normalized = bundleId.trim().toLowerCase()
  if (!normalized) return 'desktop'
  if (BUNDLE_ID_MAP[normalized]) return BUNDLE_ID_MAP[normalized]
  if (APP_SHORTCUT_PRESETS[normalized]) return normalized
  return 'desktop'
}

export const CLAMSHELL_TERMINAL_ACTIONS: ShortcutPreset[] = [
  {id: 'term-esc', label: 'Esc', title: 'Escape', steps: [{key: 'Escape', code: 'Escape', output: ESC, mods: []}]},
  {
    id: 'term-shift-tab',
    label: '⇧Tab',
    title: 'Shift+Tab',
    steps: [{key: 'Tab', code: 'Tab', output: ESC + '[Z', mods: ['shift']}],
  },
  {
    id: 'term-ctrl-c',
    label: '⌃C',
    title: 'Interrupt (Ctrl+C)',
    steps: [{key: 'c', code: 'KeyC', output: '\x03', mods: ['control']}],
  },
  {
    id: 'term-ctrl-d',
    label: '⌃D',
    title: 'End of input (Ctrl+D)',
    steps: [{key: 'd', code: 'KeyD', output: '\x04', mods: ['control']}],
  },
  {
    id: 'term-clear-cmd',
    label: '/clear',
    title: 'Send /clear',
    steps: [{key: 'Enter', code: 'Enter', output: '/clear\r', mods: []}],
  },
  {
    id: 'term-git-status',
    label: 'git status',
    title: 'Run git status',
    steps: [{key: 'Enter', code: 'Enter', output: 'git status\r', mods: []}],
  },
]

export const CLAMSHELL_DESKTOP_ACTIONS: ShortcutPreset[] = [
  {
    id: 'desk-spotlight',
    label: '⌘Space',
    title: 'Spotlight',
    steps: [{key: ' ', code: 'Space', output: ' ', mods: ['command']}],
  },
  {
    id: 'desk-switch-app',
    label: '⌘Tab',
    title: 'Switch App',
    steps: [{key: 'Tab', code: 'Tab', output: TAB, mods: ['command']}],
  },
  {
    id: 'desk-copy',
    label: '⌘C',
    title: 'Copy',
    steps: [{key: 'c', code: 'KeyC', output: '\x1bc', mods: ['command']}],
  },
  {
    id: 'desk-paste',
    label: '⌘V',
    title: 'Paste',
    steps: [{key: 'v', code: 'KeyV', output: '\x1bv', mods: ['command']}],
  },
  {
    id: 'desk-undo',
    label: '⌘Z',
    title: 'Undo',
    steps: [{key: 'z', code: 'KeyZ', output: '\x1bz', mods: ['command']}],
  },
  {
    id: 'desk-mission',
    label: '⌃↑',
    title: 'Mission Control',
    steps: [{key: 'ArrowUp', code: 'ArrowUp', output: ESC + '[A', mods: ['control']}],
  },
]

export const DICTATION_LANGUAGES = [
  {code: 'en-US', short: 'US', label: 'English'},
  {code: 'es-ES', short: 'ES', label: 'Español'},
  {code: 'en-GB', short: 'UK', label: 'English (UK)'},
  {code: 'fr-FR', short: 'FR', label: 'Français'},
  {code: 'de-DE', short: 'DE', label: 'Deutsch'},
  {code: 'ja-JP', short: 'JA', label: '日本語'},
  {code: 'zh-CN', short: 'ZH', label: '中文'},
] as const

export const SHORTCUT_BUILDER_TABS = {
  ABC: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((ch) => ({
    label: ch,
    key: ch.toLowerCase(),
    code: 'Key' + ch,
    output: ch.toLowerCase(),
  })),
  '123': [
    ...'1234567890'.split('').map((d) => ({label: d, key: d, code: 'Digit' + d, output: d})),
    {label: '-', key: '-', code: 'Minus', output: '-'},
    {label: '=', key: '=', code: 'Equal', output: '='},
    {label: '[', key: '[', code: 'BracketLeft', output: '['},
    {label: ']', key: ']', code: 'BracketRight', output: ']'},
    {label: '/', key: '/', code: 'Slash', output: '/'},
    {label: '.', key: '.', code: 'Period', output: '.'},
  ],
  Keys: [
    {label: 'esc', key: 'Escape', code: 'Escape', output: ESC},
    {label: 'tab', key: 'Tab', code: 'Tab', output: TAB},
    {label: 'space', key: ' ', code: 'Space', output: ' '},
    {label: 'return', key: 'Enter', code: 'Enter', output: CR},
    {label: 'delete', key: 'Backspace', code: 'Backspace', output: BACKSPACE},
    {label: '⌦', key: 'Delete', code: 'Delete', output: ESC + '[3~'},
    {label: '←', key: 'ArrowLeft', code: 'ArrowLeft', output: ESC + '[D'},
    {label: '↑', key: 'ArrowUp', code: 'ArrowUp', output: ESC + '[A'},
    {label: '↓', key: 'ArrowDown', code: 'ArrowDown', output: ESC + '[B'},
    {label: '→', key: 'ArrowRight', code: 'ArrowRight', output: ESC + '[C'},
    {label: '↖ home', key: 'Home', code: 'Home', output: ESC + '[H'},
    {label: '↘ end', key: 'End', code: 'End', output: ESC + '[F'},
  ],
  'F1–F12': Array.from({length: 12}, (_, i) => {
    const n = i + 1
    const seqs = [
      ESC + 'OP', ESC + 'OQ', ESC + 'OR', ESC + 'OS',
      ESC + '[15~', ESC + '[17~', ESC + '[18~', ESC + '[19~',
      ESC + '[20~', ESC + '[21~', ESC + '[23~', ESC + '[24~',
    ]
    return {label: `F${n}`, key: `F${n}`, code: `F${n}`, output: seqs[i]}
  }),
} as const

export const MOD_GLYPH: Record<Modifier, string> = {
  function: '🌐',
  control: '⌃',
  alternate: '⌥',
  shift: '⇧',
  command: '⌘',
}
