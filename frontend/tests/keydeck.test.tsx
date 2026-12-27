import {expect, test} from 'bun:test'
import {Window} from 'happy-dom'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {create} from '../src/keyboard/controller'
import {
  COMPACT_PORTRAIT_LAYOUT,
  COMPACT_SYMBOL_LAYOUT,
  CLAMSHELL_FULL_LAYOUT,
  buildCharOutput,
  buildSpecialOutput,
  buildHardwareKeyForChar,
  buildHardwareKeyForSpecial,
} from '../src/keyboard/layout'
import {transitions} from '../src/keyboard/transitions'
import {createTapZoneModel} from '../src/keyboard/prediction'

const asEl = (node: unknown) => node as HTMLElement

function withDom<T>(width: number, fn: (win: Window) => T): T {
  const win = new Window({url: 'https://reflex.test/', width, height: 844})
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevLS = globalThis.localStorage
  const prevPE = globalThis.PointerEvent
  const prevKE = globalThis.KeyboardEvent
  const prevME = globalThis.MouseEvent
  const prevWE = globalThis.WheelEvent
  const prevCE = globalThis.CustomEvent
  const prevNav = globalThis.navigator
  Object.assign(globalThis, {
    document: win.document,
    window: win,
    localStorage: win.localStorage,
    PointerEvent: win.PointerEvent,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    WheelEvent: win.WheelEvent,
    CustomEvent: win.CustomEvent,
    navigator: win.navigator,
  })
  try {
    return fn(win)
  } finally {
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      localStorage: prevLS,
      PointerEvent: prevPE,
      KeyboardEvent: prevKE,
      MouseEvent: prevME,
      WheelEvent: prevWE,
      CustomEvent: prevCE,
      navigator: prevNav,
    })
    win.close()
  }
}

test('Compact Portrait 5-row KeyDeck renders nested 3-layer shell, dual legends, and Symbol/Fn layer', () => {
  withDom(393, (win) => {
    const rawHost = win.document.createElement('div')
    win.document.body.appendChild(rawHost)
    const host = asEl(rawHost)
    const sent: string[] = []
    const ctrl = create(host, {
      variant: 'compact',
      frontmostApp: 'terminal',
      onData: (s) => sent.push(s),
    })

    // 3-layer nested shell: deck -> grabber + 44px accessory + recessed well -> 47 keycaps
    expect(host.classList.contains('rkbd-deck')).toBe(true)
    expect(host.dataset.variant).toBe('compact')
    expect(host.querySelector('.rkbd-grabber')).toBeTruthy()
    expect(host.querySelector('.rkbd-accessory')).toBeTruthy()
    expect(host.querySelector('.rkbd-app-capsule')).toBeTruthy()
    expect(host.querySelector('.rkbd-well')).toBeTruthy()
    expect(host.querySelectorAll('.rkbd-key').length).toBe(47)
    expect(host.querySelectorAll('.rkbd-key.dual').length).toBe(11)

    // Bottom row is esc ^ ⌥ ⌘ [U.S.] return
    const bottomLabels = Array.from(host.querySelectorAll('.rkbd-row.bottom .rkbd-key'), (el) =>
      el.querySelector('.main')?.textContent?.trim(),
    )
    expect(bottomLabels).toEqual(['esc', '⌃', '⌥', '⌘', 'U.S.', 'return'])

    // Dual-legend shift output: 1 -> !, ` -> ~
    const oneCell = COMPACT_PORTRAIT_LAYOUT.rows[0].cells[1]
    if (oneCell.type !== 'char') throw new Error('expected char')
    expect(buildCharOutput(oneCell.center, {shift: 'off'})).toBe('1')
    expect(buildCharOutput(oneCell.center, {shift: 'oneShot'})).toBe('!')

    // Switch to Symbol/Fn Layer 2 and verify F1-F12 + ABC return key
    ctrl.setLayer('symbols')
    expect(host.dataset.layer).toBe('symbols')
    const texts = Array.from(host.querySelectorAll('.rkbd-key .main'), (el) => el.textContent)
    expect(texts).toContain('F1')
    expect(texts).toContain('F12')
    expect(texts).toContain('ABC')
    expect(COMPACT_SYMBOL_LAYOUT.rows.length).toBe(5)

    // Frontmost app shortcut fires cleanly
    const scBtn = asEl(host.querySelector('.rkbd-sc-btn'))
    expect(scBtn.textContent).toBe('⌘T')
    scBtn.click()
    expect(sent).toEqual(['\x1bt'])

    ctrl.destroy()
  })
})

test('Clamshell 6-row KeyDeck renders 13-key media/Fn strip, 14-col QWERTY, inverted-T arrows, and real aligned desktop/terminal action chips (zero fake app dock)', () => {
  withDom(740, (win) => {
    // 1. Desktop mode: real Mac shortcut chips (⌘Space, ⌘Tab, ⌘C, ⌘V, ⌘Z, ⌃↑, +)
    const rawHost = win.document.createElement('div')
    win.document.body.appendChild(rawHost)
    const host = asEl(rawHost)
    const hwEvents: {type: string; key: string; code: string; metaKey: boolean; ctrlKey: boolean}[] = []
    const ctrl = create(host, {
      variant: 'clamshell',
      outputMode: 'desktop',
      onHardwareKey: (type, ev) =>
        hwEvents.push({type, key: ev.key, code: ev.code, metaKey: ev.metaKey, ctrlKey: ev.ctrlKey}),
    })

    expect(host.dataset.variant).toBe('clamshell')
    expect(CLAMSHELL_FULL_LAYOUT.rows.length).toBe(6)
    expect(host.querySelectorAll('.rkbd-row.media-row .rkbd-key').length).toBe(13)
    expect(host.querySelector('.rkbd-arrow-stack')).toBeTruthy()
    expect(host.querySelectorAll('.rkbd-arrow-stack .rkbd-key.half').length).toBe(2)
    // ZERO fake pinned app buttons & ZERO idle language chip clutter
    expect(host.querySelectorAll('.rkbd-pinned-app').length).toBe(0)
    expect(host.querySelector('.rkbd-pinned-apps')).toBeNull()
    expect(host.querySelector('.rkbd-lang-chip')).toBeNull()
    expect(host.querySelector('.rkbd-acc-btn.clamshell-mic')).toBeTruthy()

    // Desktop quick-action chips render and dispatch real chords to voxl
    const deskChips = Array.from(host.querySelectorAll('.rkbd-action-scroll .rkbd-action-chip'), (el) =>
      el.textContent?.trim(),
    )
    expect(deskChips).toEqual(['⌘Space', '⌘Tab', '⌘C', '⌘V', '⌘Z', '⌃↑'])
    expect(host.querySelector('.rkbd-action-chip.add')).toBeTruthy()

    asEl(host.querySelector('[data-action-id="desk-spotlight"]')).click()
    expect(hwEvents.map((e) => `${e.type}:${e.code}`)).toEqual([
      'keydown:MetaLeft',
      'keydown:Space',
      'keyup:Space',
      'keyup:MetaLeft',
    ])
    hwEvents.length = 0

    asEl(host.querySelector('[data-action-id="desk-mission"]')).click()
    expect(hwEvents.map((e) => `${e.type}:${e.code}`)).toEqual([
      'keydown:ControlLeft',
      'keydown:ArrowUp',
      'keyup:ArrowUp',
      'keyup:ControlLeft',
    ])
    hwEvents.length = 0

    // Hardware uppercase letters in clamshell mode
    const qMain = host.querySelector('[data-key-id="2-1"] .main')?.textContent
    expect(qMain).toBe('Q')

    // Hardware key mapping for Spotlight media key and Fn+F4
    const spotCell = CLAMSHELL_FULL_LAYOUT.rows[0].cells[4]
    if (spotCell.type !== 'special') throw new Error('expected special')
    const spotHw = buildHardwareKeyForSpecial(spotCell, {function: 'off'})
    expect(spotHw).toMatchObject({key: ' ', code: 'Space', metaKey: true})
    const f4Hw = buildHardwareKeyForSpecial(spotCell, {function: 'oneShot'})
    expect(f4Hw).toMatchObject({key: 'F4', code: 'F4'})

    // Hardware char event for Shift + a -> A / KeyA
    const aCell = CLAMSHELL_FULL_LAYOUT.rows[3].cells[1]
    if (aCell.type !== 'char') throw new Error('expected char')
    expect(buildHardwareKeyForChar(aCell, aCell.center, {shift: 'oneShot'})).toMatchObject({
      key: 'A',
      code: 'KeyA',
      shiftKey: true,
    })

    // Language selector ONLY appears while dictation is active
    ctrl.startDictation('hello')
    expect(host.querySelector('.rkbd-lang-chip')).toBeTruthy()
    ctrl.cancelDictation()
    expect(host.querySelector('.rkbd-lang-chip')).toBeNull()

    // Pressing Enter quick button in clamshell strip dispatches hardware keydown/keyup
    const retBtn = asEl(host.querySelector('[aria-label="Return"]'))
    retBtn.click()
    expect(hwEvents.map((e) => `${e.type}:${e.code}`)).toEqual(['keydown:Enter', 'keyup:Enter'])

    // Clicking '+' opens real custom shortcut builder
    asEl(host.querySelector('[data-action-id="new-shortcut"]')).click()
    expect(asEl(host.querySelector('.rkbd-shortcut-builder')).hidden).toBe(false)
    ctrl.destroy()

    // 2. Terminal mode: real terminal quick-action chips + Paste + custom shortcut builder
    const rawTermHost = win.document.createElement('div')
    win.document.body.appendChild(rawTermHost)
    const termHost = asEl(rawTermHost)
    const termSent: string[] = []
    let pastedCount = 0
    const termCtrl = create(termHost, {
      variant: 'clamshell',
      outputMode: 'terminal',
      onData: (data) => termSent.push(data),
      onPaste: () => {
        pastedCount++
      },
    })

    expect(termHost.querySelectorAll('.rkbd-pinned-app').length).toBe(0)
    expect(termHost.querySelector('.rkbd-lang-chip')).toBeNull()
    const termChips = Array.from(termHost.querySelectorAll('.rkbd-action-scroll .rkbd-action-chip'), (el) =>
      el.textContent?.trim(),
    )
    expect(termChips).toEqual(['Esc', '⇧Tab', '⌃C', '⌃D', '/clear', 'git status', 'Paste'])

    asEl(termHost.querySelector('[data-action-id="term-esc"]')).click()
    asEl(termHost.querySelector('[data-action-id="term-shift-tab"]')).click()
    asEl(termHost.querySelector('[data-action-id="term-ctrl-c"]')).click()
    asEl(termHost.querySelector('[data-action-id="term-ctrl-d"]')).click()
    asEl(termHost.querySelector('[data-action-id="term-clear-cmd"]')).click()
    asEl(termHost.querySelector('[data-action-id="term-git-status"]')).click()
    asEl(termHost.querySelector('[data-action-id="term-paste"]')).click()

    expect(termSent).toEqual(['\x1b', '\x1b[Z', '\x03', '\x04', '/clear\r', 'git status\r'])
    expect(pastedCount).toBe(1)

    termCtrl.destroy()
  })
})

test('Dictation flow surfaces glass pill, compresses app capsule, enforces Mac Mic mutual exclusion, and commits [x|ret|ok]', () => {
  withDom(393, (win) => {
    const rawHost = win.document.createElement('div')
    win.document.body.appendChild(rawHost)
    const host = asEl(rawHost)
    const sent: string[] = []
    const macMicCalls: boolean[] = []
    const ctrl = create(host, {
      variant: 'compact',
      onData: (s) => sent.push(s),
      onMacMicToggle: (active) => macMicCalls.push(active),
    })

    // Turn on Mac mic first, then start dictation -> dictation MUST preempt Mac mic
    ctrl.setMacMicActive(true)
    expect(ctrl.getState().macMicActive).toBe(true)

    ctrl.startDictation('change the background')
    expect(ctrl.getState().dictating).toBe(true)
    expect(ctrl.getState().macMicActive).toBe(false)
    expect(macMicCalls).toEqual([false])

    const pill = asEl(host.querySelector('.rkbd-dictation-pill'))
    expect(pill.hidden).toBe(false)
    expect(pill.querySelector('.rkbd-dictation-text')?.textContent).toBe('change the background')
    expect(host.querySelector('.rkbd-app-capsule')?.classList.contains('compressed')).toBe(true)
    expect(host.querySelectorAll('.rkbd-app-capsule .rkbd-sc-btn').length).toBe(1)
    expect(host.querySelector('.rkbd-commit-capsule')).toBeTruthy()

    // Commit ✓ sends text without Return
    asEl(host.querySelector('.rkbd-commit-btn.ok')).click()
    expect(sent).toEqual(['change the background'])
    expect(ctrl.getState().dictating).toBe(false)
    expect(pill.hidden).toBe(true)

    // Commit ↵ sends text + CR
    ctrl.startDictation('ship option a')
    asEl(host.querySelector('.rkbd-commit-btn.return')).click()
    expect(sent).toEqual(['change the background', 'ship option a', '\r'])

    // Cancel × preserves history without emitting
    ctrl.startDictation('draft cancelled')
    asEl(host.querySelector('.rkbd-commit-btn.cancel')).click()
    expect(sent.length).toBe(3)
    expect(ctrl.getState().dictationHistory[0]).toBe('draft cancelled')

    // Shortcut Builder creates and persists custom shortcut
    ctrl.openShortcutBuilder()
    expect(asEl(host.querySelector('.rkbd-shortcut-builder')).hidden).toBe(false)
    asEl(host.querySelector('.rkbd-sb-pill.primary')).click()
    expect(ctrl.getState().customShortcuts.length).toBe(1)

    ctrl.destroy()
  })
})

test('Prediction tap-zone model and formal modifier transitions stay intact with KeyDeck', () => {
  const model = createTapZoneModel()
  model.recordOutput('g')
  model.recordOutput('i')
  model.recordOutput('t')
  model.recordOutput(' ')
  const bonuses = model.predict(14)
  expect((bonuses.get('s') ?? 0) > 0).toBe(true)
  expect(buildSpecialOutput('enter', {shift: 'oneShot'}, {kittyKeyboardFlags: 1})).toBe('\x1b[13;2u')
  expect(transitions.consume.oneShot).toBe('off')
  expect(transitions.consume.locked).toBe('locked')
})

test('Desktop Remote Overlay mounts 3-capsule hotbar without fake phone chrome (#rx-status-hud / #rx-edge-mag), with viewport zoom and 350ms Drag-Lock', () => {
  withDom(1132, (win) => {
    const doc = win.document
    doc.body.innerHTML = `
      <div id="surface" tabindex="0"><canvas id="screen"></canvas></div>
      <input id="kbd" />
      <div id="tools" class="mic"><button id="audio-btn"></button><button id="files-btn"></button><button id="mic-btn"></button><button id="tp-btn"></button><button id="fs-btn"></button></div>
    `
    const overlaySrc = readFileSync(new URL('../../web/voxl-overlay.js', import.meta.url), 'utf8')
    runInNewContext(overlaySrc, {
      window: win,
      document: doc,
      navigator: win.navigator,
      location: win.location,
      localStorage: win.localStorage,
      performance: globalThis.performance,
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      clearInterval: () => {},
      KeyboardEvent: win.KeyboardEvent,
      MouseEvent: win.MouseEvent,
      WheelEvent: win.WheelEvent,
      CustomEvent: win.CustomEvent,
      URL,
      URLSearchParams,
      MutationObserver: win.MutationObserver,
    })

    const api = (win as unknown as {__reflexOverlayApi: Record<string, (...a: unknown[]) => unknown>})
      .__reflexOverlayApi
    expect(api).toBeTruthy()
    expect(doc.getElementById('rx-hotbar')).toBeTruthy()
    expect(doc.getElementById('rx-cap-1')).toBeTruthy()
    expect(doc.getElementById('rx-cap-2')).toBeTruthy()
    expect(doc.getElementById('rx-cap-3')).toBeTruthy()
    // Fake phone chrome MUST NOT exist
    expect(doc.getElementById('rx-status-hud')).toBeNull()
    expect(doc.getElementById('rx-edge-mag')).toBeNull()
    // No dead/fake sleep or app dock buttons on hotbar
    expect(doc.querySelector('[data-hb="sleep"]')).toBeNull()
    expect(doc.querySelector('[data-hb="app"]')).toBeNull()

    for (const name of ['ask', 'audio', 'paste', 'return', 'backspace', 'esc', 'mission', 'fit', 'cmd-tab']) {
      expect(doc.querySelector(`[data-hb="${name}"]`)).toBeNull()
    }
    expect(doc.querySelector('[data-hb="camera"] + [data-hb="mic"]')).toBeTruthy()
    expect(doc.querySelector('[data-hb="dictate"]')).toBeTruthy()
    const source = asEl(doc.getElementById('mic-btn'))
    source.onclick = () => { source.classList.toggle('on') }
    const mic = asEl(doc.querySelector('[data-hb="mic"]'))
    mic.click()
    expect(mic.getAttribute('aria-pressed')).toBe('true')
    mic.click()
    expect(mic.getAttribute('aria-pressed')).toBe('false')

    // Ignore taps and sideways motion. Drag down to hide, up to restore.
    const grabber = asEl(doc.getElementById('rx-hotbar-collapse'))
    const pill = asEl(doc.getElementById('rx-hotbar-pill'))
    function drag(el: HTMLElement, dx: number, dy: number) {
      el.setPointerCapture = () => {}
      for (const type of ['pointerdown', 'pointerup']) {
        const event = new win.PointerEvent(type, {
          isPrimary: true, pointerId: 1, button: 0,
          clientX: type === 'pointerup' ? dx : 0,
          clientY: type === 'pointerup' ? dy : 0,
        })
        el.dispatchEvent(event as unknown as Event)
      }
    }
    grabber.dispatchEvent(new win.MouseEvent('click', {detail: 1}) as unknown as Event)
    drag(grabber, 45, 24)
    expect(doc.body.classList.contains('reflex-hotbar-collapsed')).toBe(false)
    drag(grabber, 2, 32)
    expect(doc.body.classList.contains('reflex-hotbar-collapsed')).toBe(true)
    drag(pill, 0, -32)
    expect(doc.body.classList.contains('reflex-hotbar-collapsed')).toBe(false)

    // Zoom the same surface that maps pointer coordinates, including the canvas.
    function chooseDisplayPreset(label: string) {
      api.openPopover('displays')
      const preset = Array.from(doc.querySelectorAll('#rx-popover button')).find(
        (button) => button.firstElementChild?.textContent === label,
      )
      asEl(preset ?? null).click()
    }
    const screen = asEl(doc.getElementById('screen'))
    const surface = asEl(doc.getElementById('surface'))
    chooseDisplayPreset('Zoom 2.5×')
    expect(surface.style.scale).toBe('2.5')
    expect(screen.style.transform).toBe('')
    expect(doc.querySelector('#rx-zoom-bar, [role="slider"][aria-label="Zoom level"]')).toBeNull()
    chooseDisplayPreset('Zoom 100% Fit')
    expect(surface.style.scale).toBe('')
    expect(surface.style.translate).toBe('')

    // 350ms Long-Press Drag-Lock pill & luminous perimeter outline
    const mouseEvents: string[] = []
    doc.getElementById('surface')?.addEventListener('pointerdown', () => mouseEvents.push('down'))
    doc.getElementById('surface')?.addEventListener('pointerup', () => mouseEvents.push('up'))
    api.engageDragLock()
    expect(doc.getElementById('rx-drag-pill')?.classList.contains('show')).toBe(true)
    expect(doc.getElementById('rx-drag-frame')?.classList.contains('active')).toBe(true)
    expect(mouseEvents).toEqual(['down'])
    asEl(doc.getElementById('rx-drag-pill')).click()
    expect(doc.getElementById('rx-drag-pill')?.classList.contains('show')).toBe(false)
    expect(mouseEvents).toEqual(['down', 'up'])

    // Pointer modes: screen-trackpad, trackpad deck, direct-touch
    api.setPointerMode('direct-touch')
    expect(doc.querySelector('[data-hb="touch"]')?.classList.contains('on')).toBe(true)
    api.setPointerMode('trackpad')
    expect(doc.body.classList.contains('reflex-trackpad-deck-open')).toBe(true)

    expect(doc.getElementById('rx-scroll-wheel')).toBeNull()
    const pad = asEl(doc.getElementById('rx-tp-well'))
    drag(pad, 0, 0)
    expect(mouseEvents).toEqual(['down', 'up', 'down', 'up'])
    doc.getElementById('surface')?.addEventListener('pointermove', () => mouseEvents.push('move'))
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
      pad.dispatchEvent(new win.PointerEvent(type, {pointerId: 4, clientX: type === 'pointerdown' ? 10 : 100}) as unknown as Event)
    }
    expect(mouseEvents.at(-1)).toBe('move')

    // Meniscus Agent Bead Peek sheet
    api.setAgentState({status: 'blocked', blockedCount: 1})
    expect(doc.getElementById('rx-hotbar-bead')?.classList.contains('blocked')).toBe(true)
    expect(doc.getElementById('rx-hotbar-bead-count')?.textContent).toBe('1')
    api.openPeek(false)
    expect(doc.getElementById('rx-peek-sheet')?.classList.contains('open')).toBe(true)
  })
})

test('modified navigation keeps shift and combines it with other modifiers', () => {
  for (const end of 'ABCDHF') {
    expect(buildCharOutput('\x1b[' + end, {shift: 'oneShot'})).toBe('\x1b[1;2' + end)
  }
  expect(buildCharOutput('\x1b[C', {shift: 'oneShot', control: 'oneShot'})).toBe('\x1b[1;6C')
  expect(buildCharOutput('\x1b[A', {shift: 'oneShot', function: 'oneShot'})).toBe('\x1b[5;2~')
  expect(buildCharOutput('\x1b[C', {alternate: 'oneShot'})).toBe('\x1bf')
})
