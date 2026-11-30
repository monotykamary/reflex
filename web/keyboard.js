// Reflex Unexpected-Keyboard-style programmer On-Screen Keyboard for mobile terminals.
//
// Features:
//   - 4-row ergonomic QWERTY layout with 4 diagonal corner-swipe symbols per key
//     (digits 1-0 on top row, full ASCII symbol set accessible in a single flick)
//   - Spacebar 4-way continuous trackpad swipe for arrow cursor movement
//   - Multi-touch chord + one-shot + double-tap lock for Shift, Ctrl, Alt
//   - Key repeat on hold for Backspace, Enter, Space, and Backspace swipe-left (word delete)
//   - Floating magnified callout preview above the active finger
//   - Zero native virtual-keyboard thrashing (`touch-action: none`)

(() => {
  const ROWS = [
    [
      {k: 'q', nw: '1', ne: '!', sw: '`', se: '~'},
      {k: 'w', nw: '2', ne: '@', sw: '\\', se: '|'},
      {k: 'e', nw: '3', ne: '#', sw: '[', se: '{'},
      {k: 'r', nw: '4', ne: '$', sw: ']', se: '}'},
      {k: 't', nw: '5', ne: '%', sw: '(', se: '<'},
      {k: 'y', nw: '6', ne: '^', sw: ')', se: '>'},
      {k: 'u', nw: '7', ne: '&', sw: '-', se: '_'},
      {k: 'i', nw: '8', ne: '*', sw: '=', se: '+'},
      {k: 'o', nw: '9', ne: ';', sw: ':', se: "'"},
      {k: 'p', nw: '0', ne: '"', sw: '/', se: '?'},
    ],
    [
      {k: 'a', nw: '~', ne: '!', sw: '@', se: '`'},
      {k: 's', nw: '#', ne: '$', sw: '%', se: '^'},
      {k: 'd', nw: '&', ne: '*', sw: '(', se: ')'},
      {k: 'f', nw: '-', ne: '_', sw: '=', se: '+'},
      {k: 'g', nw: '[', ne: '{', sw: ']', se: '}'},
      {k: 'h', nw: '\\', ne: '|', sw: ';', se: ':'},
      {k: 'j', nw: "'", ne: '"', sw: ',', se: '<'},
      {k: 'k', nw: '.', ne: '>', sw: '/', se: '?'},
      {k: 'l', nw: 'Home', ne: 'End', sw: 'PgUp', se: 'PgDn'},
    ],
    [
      {mod: 'shift', label: '⇧', w: 1.38},
      {k: 'z', nw: '^Z', ne: '`', sw: '~', se: '\\'},
      {k: 'x', nw: '^X', ne: '!', sw: '|', se: '_'},
      {k: 'c', nw: '^C', ne: '{', sw: '[', se: ':'},
      {k: 'v', nw: '^V', ne: '}', sw: ']', se: ';'},
      {k: 'b', nw: '(', ne: ')', sw: '<', se: '>'},
      {k: 'n', nw: '-', ne: '+', sw: '=', se: "'"},
      {k: 'm', nw: ',', ne: '?', sw: '.', se: '"'},
      {act: 'bs', label: '⌫', sw: '^W', nw: 'Del', w: 1.38, repeat: true},
    ],
    [
      {mod: 'ctrl', label: 'Ctrl', w: 1.22},
      {mod: 'alt', label: 'Alt', w: 1.05},
      {act: 'esc', label: 'Esc', nw: 'Tab', ne: '⇧Tab', w: 1.08},
      {act: 'space', label: 'space · ⇄⇅', w: 3.35, repeat: true},
      {k: '/', nw: '?', ne: '|', sw: '-', se: '_', w: 0.92},
      {k: '.', nw: ',', ne: ':', sw: ';', se: '~', w: 0.92},
      {act: 'enter', label: '⏎', nw: '⇧⏎', w: 1.46, repeat: true},
    ],
  ]

  const SWIPE_DEADZONE = 16
  const TRACKPAD_STEP = 20

  const SPECIAL_SEQ = {
    Tab: '\t',
    '⇧Tab': '\x1b[Z',
    Esc: '\x1b',
    Home: '\x1b[H',
    End: '\x1b[F',
    PgUp: '\x1b[5~',
    PgDn: '\x1b[6~',
    Del: '\x1b[3~',
    '⇧⏎': '\x1b\r',
    '^C': '\x03',
    '^D': '\x04',
    '^V': '\x16',
    '^W': '\x17',
    '^X': '\x18',
    '^Z': '\x1a',
  }

  function arrowSeq(dir, mods) {
    const code = {up: 'A', down: 'B', right: 'C', left: 'D'}[dir]
    const m = 1 + (mods.shift ? 1 : 0) + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0)
    return m > 1 ? `\x1b[1;${m}${code}` : `\x1b[${code}`
  }

  function encodeChar(ch, mods) {
    if (SPECIAL_SEQ[ch]) return SPECIAL_SEQ[ch]
    let out = ch
    if (mods.shift && out.length === 1 && out >= 'a' && out <= 'z') {
      out = out.toUpperCase()
    }
    if (mods.ctrl && out.length === 1) {
      const lc = out.toLowerCase()
      if (lc >= 'a' && lc <= 'z') {
        out = String.fromCharCode(lc.charCodeAt(0) - 96)
      } else if (lc === '[' || lc === '3') {
        out = '\x1b'
      } else if (lc === '\\' || lc === '4') {
        out = '\x1c'
      } else if (lc === ']' || lc === '5') {
        out = '\x1d'
      } else if (lc === '^' || lc === '6') {
        out = '\x1e'
      } else if (lc === '_' || lc === '/' || lc === '7') {
        out = '\x1f'
      } else if (lc === ' ') {
        out = '\x00'
      }
    }
    if (mods.alt) {
      out = '\x1b' + out
    }
    return out
  }

  function create(container, opts) {
    const emit = opts.onData || (() => {})
    const getHaptics = opts.getHaptics || (() => true)
    const getPreview = opts.getPreview || (() => true)

    // Modifier states: 0 = off, 1 = one-shot, 2 = locked
    const mods = {shift: 0, ctrl: 0, alt: 0}
    const heldMods = {shift: 0, ctrl: 0, alt: 0}
    const lastModTap = {shift: 0, ctrl: 0, alt: 0}
    const modEls = {}
    const letterEls = []
    const activePointers = new Map()

    container.innerHTML = ''
    container.classList.add('rkbd')

    const callout = document.createElement('div')
    callout.className = 'rkbd-callout'
    callout.hidden = true
    container.appendChild(callout)

    const buzz = (ms = 6) => {
      if (getHaptics() && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(ms)
        } catch {}
      }
    }

    const activeModFlags = () => ({
      shift: mods.shift > 0 || heldMods.shift > 0,
      ctrl: mods.ctrl > 0 || heldMods.ctrl > 0,
      alt: mods.alt > 0 || heldMods.alt > 0,
    })

    const syncModUI = () => {
      const m = activeModFlags()
      for (const name of ['shift', 'ctrl', 'alt']) {
        const el = modEls[name]
        if (!el) continue
        el.dataset.state = mods[name] === 2 ? 'locked' : m[name] ? 'on' : 'off'
      }
      for (const {el, key} of letterEls) {
        el.textContent = m.shift ? key.toUpperCase() : key
      }
    }

    const consumeOneShotMods = () => {
      let changed = false
      for (const name of ['shift', 'ctrl', 'alt']) {
        if (mods[name] === 1) {
          mods[name] = 0
          changed = true
        }
      }
      if (changed) syncModUI()
    }

    const showCallout = (el, text) => {
      if (!getPreview() || !text) {
        callout.hidden = true
        return
      }
      const cr = container.getBoundingClientRect()
      const kr = el.getBoundingClientRect()
      callout.textContent = text
      callout.hidden = false
      const x = kr.left - cr.left + kr.width / 2
      const y = kr.top - cr.top - 8
      callout.style.left = `${Math.max(26, Math.min(cr.width - 26, x))}px`
      callout.style.top = `${y}px`
    }

    const hideCallout = () => {
      callout.hidden = true
    }

    const pickCorner = (spec, dx, dy) => {
      const dist = Math.hypot(dx, dy)
      if (dist < SWIPE_DEADZONE) return null
      if (dx <= 0 && dy <= 0 && spec.nw) return {dir: 'nw', val: spec.nw}
      if (dx > 0 && dy <= 0 && spec.ne) return {dir: 'ne', val: spec.ne}
      if (dx <= 0 && dy > 0 && spec.sw) return {dir: 'sw', val: spec.sw}
      if (dx > 0 && dy > 0 && spec.se) return {dir: 'se', val: spec.se}
      // Fallback to nearest defined corner on keys with 1-2 corners
      if (dy < 0) return spec.nw ? {dir: 'nw', val: spec.nw} : spec.ne ? {dir: 'ne', val: spec.ne} : null
      return spec.sw ? {dir: 'sw', val: spec.sw} : spec.se ? {dir: 'se', val: spec.se} : null
    }

    const fireSpec = (spec, corner) => {
      const m = activeModFlags()
      if (corner) {
        emit(encodeChar(corner.val, {shift: false, ctrl: m.ctrl, alt: m.alt}))
        consumeOneShotMods()
        return
      }
      if (spec.act === 'bs') {
        emit(m.alt ? '\x1b\x7f' : '\x7f')
        consumeOneShotMods()
        return
      }
      if (spec.act === 'enter') {
        emit(m.shift ? '\x1b\r' : '\r')
        consumeOneShotMods()
        return
      }
      if (spec.act === 'esc') {
        emit('\x1b')
        consumeOneShotMods()
        return
      }
      if (spec.act === 'space') {
        emit(encodeChar(' ', m))
        consumeOneShotMods()
        return
      }
      if (spec.k) {
        emit(encodeChar(spec.k, m))
        consumeOneShotMods()
      }
    }

    const displayFor = (spec, corner) => {
      if (corner) return corner.val
      if (spec.k) return activeModFlags().shift && spec.k >= 'a' && spec.k <= 'z' ? spec.k.toUpperCase() : spec.k
      if (spec.act === 'space') return '␣'
      return spec.label || ''
    }

    const clearRepeat = (st) => {
      if (st.repDelay) clearTimeout(st.repDelay)
      if (st.repInt) clearInterval(st.repInt)
      st.repDelay = null
      st.repInt = null
    }

    for (let rIdx = 0; rIdx < ROWS.length; rIdx++) {
      const rowEl = document.createElement('div')
      rowEl.className = 'rkbd-row' + (rIdx === 1 ? ' inset' : '')
      for (const spec of ROWS[rIdx]) {
        const keyEl = document.createElement('div')
        keyEl.className =
          'rkbd-key' +
          (spec.mod ? ' mod' : '') +
          (spec.act === 'enter' ? ' primary' : spec.act ? ' fn' : '') +
          (spec.act === 'space' ? ' space' : '')
        keyEl.style.flex = String(spec.w || 1)
        keyEl.setAttribute('role', 'button')
        keyEl.setAttribute('aria-label', spec.label || spec.k || '')

        if (spec.nw) {
          const s = document.createElement('i')
          s.className = 'sub nw'
          s.textContent = spec.nw
          keyEl.appendChild(s)
        }
        if (spec.ne) {
          const s = document.createElement('i')
          s.className = 'sub ne'
          s.textContent = spec.ne
          keyEl.appendChild(s)
        }
        if (spec.sw) {
          const s = document.createElement('i')
          s.className = 'sub sw'
          s.textContent = spec.sw
          keyEl.appendChild(s)
        }
        if (spec.se) {
          const s = document.createElement('i')
          s.className = 'sub se'
          s.textContent = spec.se
          keyEl.appendChild(s)
        }
        const main = document.createElement('span')
        main.className = 'main'
        main.textContent = spec.label || spec.k
        keyEl.appendChild(main)

        if (spec.mod) {
          modEls[spec.mod] = keyEl
          keyEl.dataset.state = 'off'
        } else if (spec.k && spec.k >= 'a' && spec.k <= 'z') {
          letterEls.push({el: main, key: spec.k})
        }

        keyEl.addEventListener('pointerdown', (e) => {
          e.preventDefault()
          try {
            keyEl.setPointerCapture(e.pointerId)
          } catch {}
          buzz(6)
          keyEl.classList.add('down')

          if (spec.mod) {
            heldMods[spec.mod]++
            const now = Date.now()
            const isDouble = now - lastModTap[spec.mod] < 320
            lastModTap[spec.mod] = now
            activePointers.set(e.pointerId, {spec, el: keyEl, modUsed: false, isDouble, x0: e.clientX, y0: e.clientY})
            syncModUI()
            return
          }

          // Mark any currently held chord modifiers as used so releasing them doesn't also toggle one-shot.
          for (const [, p] of activePointers) {
            if (p.spec.mod) p.modUsed = true
          }

          const st = {
            spec,
            el: keyEl,
            x0: e.clientX,
            y0: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            corner: null,
            trackpadMoved: false,
            repeated: false,
            repDelay: null,
            repInt: null,
          }
          activePointers.set(e.pointerId, st)
          showCallout(keyEl, displayFor(spec, null))

          if (spec.repeat) {
            st.repDelay = setTimeout(() => {
              if (!activePointers.has(e.pointerId) || st.trackpadMoved || st.corner) return
              st.repeated = true
              fireSpec(spec, null)
              st.repInt = setInterval(() => {
                if (!activePointers.has(e.pointerId) || st.trackpadMoved || st.corner) {
                  clearRepeat(st)
                  return
                }
                fireSpec(spec, null)
              }, 54)
            }, 390)
          }
        })

        keyEl.addEventListener('pointermove', (e) => {
          const st = activePointers.get(e.pointerId)
          if (!st || st.spec.mod) return
          e.preventDefault()
          const dx = e.clientX - st.x0
          const dy = e.clientY - st.y0

          if (st.spec.act === 'space') {
            if (!st.trackpadMoved && Math.hypot(dx, dy) >= SWIPE_DEADZONE) {
              st.trackpadMoved = true
              clearRepeat(st)
              st.lastX = e.clientX
              st.lastY = e.clientY
            }
            if (st.trackpadMoved) {
              const sdx = e.clientX - st.lastX
              const sdy = e.clientY - st.lastY
              if (Math.abs(sdx) >= TRACKPAD_STEP || Math.abs(sdy) >= TRACKPAD_STEP) {
                const m = activeModFlags()
                if (Math.abs(sdx) >= Math.abs(sdy)) {
                  const dir = sdx > 0 ? 'right' : 'left'
                  emit(arrowSeq(dir, m))
                  showCallout(st.el, dir === 'right' ? '→' : '←')
                  st.lastX = e.clientX
                  st.lastY = e.clientY
                  buzz(4)
                } else {
                  const dir = sdy > 0 ? 'down' : 'up'
                  emit(arrowSeq(dir, m))
                  showCallout(st.el, dir === 'down' ? '↓' : '↑')
                  st.lastX = e.clientX
                  st.lastY = e.clientY
                  buzz(4)
                }
              }
            }
            return
          }

          const corner = pickCorner(st.spec, dx, dy)
          if ((corner?.val || null) !== (st.corner?.val || null)) {
            st.corner = corner
            if (corner) clearRepeat(st)
            st.el.dataset.corner = corner ? corner.dir : ''
            showCallout(st.el, displayFor(st.spec, corner))
          }
        })

        const finishPointer = (e, cancelled) => {
          const st = activePointers.get(e.pointerId)
          if (!st) return
          activePointers.delete(e.pointerId)
          clearRepeat(st)
          st.el.classList.remove('down')
          delete st.el.dataset.corner
          hideCallout()

          if (st.spec.mod) {
            heldMods[st.spec.mod] = Math.max(0, heldMods[st.spec.mod] - 1)
            if (!cancelled && !st.modUsed) {
              if (mods[st.spec.mod] === 2) {
                mods[st.spec.mod] = 0
              } else if (st.isDouble && mods[st.spec.mod] === 1) {
                mods[st.spec.mod] = 2
              } else if (mods[st.spec.mod] === 1) {
                mods[st.spec.mod] = 0
              } else {
                mods[st.spec.mod] = 1
              }
            }
            syncModUI()
            return
          }

          if (!cancelled && !st.trackpadMoved && !st.repeated) {
            fireSpec(st.spec, st.corner)
          }
        }

        keyEl.addEventListener('pointerup', (e) => finishPointer(e, false))
        keyEl.addEventListener('pointercancel', (e) => finishPointer(e, true))

        rowEl.appendChild(keyEl)
      }
      container.appendChild(rowEl)
    }

    syncModUI()

    return {
      setScale(scale) {
        container.dataset.scale = scale || 'normal'
      },
      resetModifiers() {
        mods.shift = 0
        mods.ctrl = 0
        mods.alt = 0
        syncModUI()
      },
      destroy() {
        for (const [, st] of activePointers) clearRepeat(st)
        activePointers.clear()
        container.innerHTML = ''
      },
    }
  }

  window.ReflexKeyboard = {create, encodeChar, arrowSeq}
})()
