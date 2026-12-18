import {transitions} from './transitions'
import {
  type Action,
  type Cell,
  type Glyph,
  type Mode,
  type Modifier,
  type Primary,
  ALL_DIRECTIONS,
  DIR_CLASS,
  ICONS,
  MODIFIER_POPUP_LABEL,
  LAYOUT,
  isOn,
  isPrimaryModKey,
  buildCharOutput,
  buildSpecialOutput,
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
  onHaptic?: () => boolean
  getHaptics?: () => boolean
  getPreview?: () => boolean
  getRepeat?: () => boolean
  getDynamicZones?: () => boolean
  getKittyKeyboardFlags?: () => number
  onAttachImage?: () => void
  onSettings?: () => void
  onDismiss?: () => void
}
type Timer = ReturnType<typeof setTimeout>
type Repeat = {timeout: Timer | null; interval: ReturnType<typeof setInterval> | null; fired: boolean}
type Gesture = Hit & {
  pointerId: number
  startX: number
  startY: number
  selected: Glyph | null
  selectedDir: string
  activeKeyId: string
  activeCell: Cell
  activeRect: Rect
  heldMod: Primary | null
  chordUsed: boolean
}
const SLIDE_THRESHOLD_PX = 18
const REPEAT_INITIAL_DELAY_MS = 350
const REPEAT_INTERVAL_MS = 60
const SHIFT_LONG_PRESS_MS = 400

export function create(container: HTMLElement, opts: Options = {}) {
  const emit = opts.onData || (() => {})
  const getHaptics = opts.getHaptics || (() => true)
  const getPreview = opts.getPreview || (() => true)
  const getRepeat = opts.getRepeat || (() => true)
  const getDynamicZones = opts.getDynamicZones || (() => true)
  const getKittyFlags = opts.getKittyKeyboardFlags || (() => 0)
  const onAttachImage = opts.onAttachImage || (() => {})
  const onSettings = opts.onSettings || (() => {})
  const onDismiss = opts.onDismiss || (() => {})

  const modifiers: Record<Modifier, Mode> = {
    shift: 'off',
    control: 'off',
    alternate: 'off',
    command: 'off',
    function: 'off',
  }
  const heldMods = {shift: 0, control: 0, alternate: 0}
  const gestures = new Map<number, Gesture>()
  const repeatTimers = new Map<number, Repeat>()
  const previewTimers = new Map<number, Timer>()
  const callouts = new Map<number, HTMLElement>()
  const keyEls = new Map<string, HTMLElement>()
  const keyCells = new Map<string, Cell>()
  const keyHits = new Map<string, Hit>()
  const tapModel = createTapZoneModel()
  const touchOffset = {x: 0, y: 0}
  let lastLayoutSig = ''
  let nominalUnitPx = 34
  const letterRefs: {el: HTMLElement; key: string}[] = []
  const fnAltRefs: {el: HTMLElement; glyph: Glyph}[] = []
  const shiftAltRefs: {el: HTMLElement; glyph: Glyph}[] = []
  let shiftFaceEl: HTMLElement | null = null
  let backspaceFaceEl: HTMLElement | null = null
  let controlSubEl: HTMLElement | null = null
  let commandSubEl: HTMLElement | null = null
  let shiftHold: {timeout: Timer | null; fired: boolean; pointerId: number | null} = {
    timeout: null,
    fired: false,
    pointerId: null,
  }

  container.innerHTML = ''
  container.classList.add('rkbd')

  const calloutLayer = document.createElement('div')
  calloutLayer.className = 'rkbd-callouts'
  container.appendChild(calloutLayer)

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
    command: modifiers.command,
    function: modifiers.function,
  })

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

  // The initial layout already shows the unmodified labels. Keep those nodes
  // mounted across ordinary taps, including both halves of a pointer gesture.
  let displayed = effectiveMods()
  let initialized = false
  const syncUI = () => {
    const eff = effectiveMods()
    if (
      initialized &&
      eff.shift === displayed.shift &&
      eff.function === displayed.function &&
      eff.command === displayed.command &&
      eff.control === displayed.control &&
      eff.alternate === displayed.alternate
    ) return
    initialized = true
    const shiftActive = isOn(eff.shift)
    const fnActive = isOn(eff.function)
    const cmdActive = isOn(eff.command)

    if (shiftActive !== isOn(displayed.shift)) {
      for (const {el, key} of letterRefs) {
        el.textContent = shiftActive ? key.toUpperCase() : key
      }
      for (const {el, glyph} of shiftAltRefs) {
        el.textContent = shiftActive && glyph.shiftLabel ? glyph.shiftLabel : glyph.label
      }
    }
    if (shiftFaceEl && (eff.shift === 'locked') !== (displayed.shift === 'locked')) {
      shiftFaceEl.textContent = eff.shift === 'locked' ? '⇪' : '⇧'
    }
    if (fnActive !== isOn(displayed.function)) {
      for (const {el, glyph} of fnAltRefs) {
        el.textContent = fnActive && glyph.fnLabel ? glyph.fnLabel : glyph.label
      }
      if (backspaceFaceEl) backspaceFaceEl.innerHTML = fnActive ? ICONS.forwardDelete : ICONS.delete
    }
    displayed = eff

    const modState = (primary: Mode, secondary: Mode) => {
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
    let cr: DOMRect | undefined
    for (const [pid, el] of callouts) {
      if (!gestures.has(pid)) {
        el.remove()
        callouts.delete(pid)
      }
    }
    for (const [pid, g] of gestures) {
      if (previewTimers.has(pid) && !g.selectedDir && g.keyId === g.activeKeyId) continue
      cr ??= container.getBoundingClientRect()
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
      el.style.left = `${clampedX}px`
      el.style.top = `${top}px`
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
      if (r.width > 0 && r.height > 0 && (cell.grow ?? 1) <= 1) {
        minUnit = Math.min(minUnit, r.width, r.height)
      }
      keyHits.set(keyId, {
        keyId,
        cell,
        rect: {left: r.left, top: r.top, width: r.width, height: r.height},
      })
    }
    if (Number.isFinite(minUnit) && minUnit > 0) nominalUnitPx = minUnit
    const cr = container.getBoundingClientRect()
    const sig = `${Math.round(cr.width)}x${Math.round(cr.height)}`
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

  const fireRepeat = (pointerId: number) => {
    const g = gestures.get(pointerId)
    if (!g) return
    const eff = effectiveMods()
    if (g.activeCell.type === 'char') {
      const out = buildCharOutput(g.selected ?? g.activeCell.center, eff)
      tapModel.recordOutput(out, eff)
      emit(out)
    } else if (g.activeCell.type === 'special' && !g.selected?.action) {
      const seq = buildSpecialOutput(g.activeCell.action, eff, {kittyKeyboardFlags: getKittyFlags()})
      if (seq) {
        if (g.activeCell.action === 'backspace') tapModel.recordBackspace(eff)
        else tapModel.recordOutput(seq, eff)
        emit(seq)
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

  const handleSpecialAction = (action: Action) => {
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
        if (seq) {
          if (action === 'backspace') tapModel.recordBackspace(eff)
          else tapModel.recordOutput(seq, eff)
          emit(seq)
        }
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
        (cell.type === 'special' && cell.action === 'enter'
          ? ' primary'
          : cell.type === 'special' && !isMod
            ? ' fn'
            : '') +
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

  const releaseHeldFor = (gesture: Gesture) => {
    if (gesture.heldMod) {
      heldMods[gesture.heldMod] = Math.max(0, heldMods[gesture.heldMod] - 1)
      gesture.heldMod = null
    }
  }

  const onPointerDown = (e: PointerEvent) => {
    e.preventDefault()
    try {
      container.setPointerCapture(e.pointerId)
    } catch {}
    buildKeyHits()
    const hit = findNearestKey(e.clientX, e.clientY, true)
    if (!hit) return

    const isMod = isPrimaryModKey(hit.cell)
    if (!isMod) {
      // Any currently-held primary modifier becomes a multi-touch chord.
      for (const g of gestures.values()) {
        if (g.heldMod) g.chordUsed = true
      }
      clearShiftHold()
    }

    const gesture: Gesture = {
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
      heldMod: isPrimaryModKey(hit.cell) ? hit.cell.action : null,
      chordUsed: false,
    }

    if (gesture.heldMod) {
      heldMods[gesture.heldMod]++
    }
    gestures.set(e.pointerId, gesture)
    buzz()
    // Quick taps get an immediate highlight. Show a popup for holds and swipes
    // without flashing a large overlay for every letter in a typing burst.
    if (getPreview()) {
      const id = e.pointerId
      previewTimers.set(id, setTimeout(() => {
        previewTimers.delete(id)
        syncCallouts()
      }, 90))
    }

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
      const hit = findNearestKey(e.clientX, e.clientY, false)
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
    const out = buildCharOutput(g.selected ?? active.center, eff)
    tapModel.recordOutput(out, eff)
    if (getDynamicZones() && active.type === 'char' && (active.grow ?? 1) <= 1 && active.icon !== 'space') {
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
    emit(out)
    releaseHeldFor(g)
    consumeOneShot()
    syncUI()
    refreshActiveVisuals()
  }

  const onPointerUp = (e: PointerEvent) => finishPointer(e, false)
  const onPointerCancel = (e: PointerEvent) => finishPointer(e, true)

  container.addEventListener('pointerdown', onPointerDown)
  container.addEventListener('pointermove', onPointerMove)
  container.addEventListener('pointerup', onPointerUp)
  container.addEventListener('pointercancel', onPointerCancel)

  syncUI()

  return {
    setScale(scale: Scale) {
      container.dataset.scale = scale || 'normal'
      touchOffset.x = 0
      touchOffset.y = 0
      lastLayoutSig = ''
    },
    resetModifiers() {
      for (const name of Object.keys(modifiers) as Modifier[]) modifiers[name] = transitions.reset[modifiers[name]]
      for (const name of Object.keys(heldMods) as Primary[]) heldMods[name] = 0
      syncUI()
    },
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
      clearShiftHold()
      for (const pid of [...repeatTimers.keys()]) clearRepeat(pid)
      for (const timer of previewTimers.values()) clearTimeout(timer)
      previewTimers.clear()
      gestures.clear()
      tapModel.reset()
      touchOffset.x = 0
      touchOffset.y = 0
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
