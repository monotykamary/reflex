// Reflex overlay injected into /desktop/<machine>/ (voxl).
//
// Responsibilities:
// 1. Clean fullscreen mode: hides voxl's corner #tools bar completely so the phone's
//    natural Back gesture (or Esc on desktop) exits fullscreen cleanly with zero
//    floating chrome or OS gesture/titlebar collisions, enables trackpad mode on
//    touch, and locks shortcuts (Cmd+Shift+Space, Cmd+Tab, etc.) via Keyboard Lock.
// 2. Native #tools integration: embeds Reflex's Camera stream (+ camera picker / flip),
//    Mac keyboard mode (⌘=⌘), and Hold Keys buttons directly inside voxl's compact
//    corner toolbar (#tools) instead of rendering a separate floating overlay bar.
// 3. Mobile & Android Desktop Mode input bridge: keeps #kbd locked against unwanted
//    IME popups and text-selector cursors while routing physical Bluetooth/USB
//    keyboards directly to #surface (with Unidentified-key fallback and optional
//    ⌘↔⌃ Mac keyboard mode).
// 4. Hold-and-release key bar: dispatches real discrete keydown/keyup into voxl
//    for Homerow (⌘⇧Space), modifiers, and arrows when toggled from #tools.

(() => {
  if (window.__reflexVoxlOverlay) return
  window.__reflexVoxlOverlay = true

  const inIframe = window !== window.top
  const nativeHost = Boolean(window.webkit?.messageHandlers?.reflexNative)
  const ua = navigator.userAgent || ''
  const clientIsMac = /Mac|iPhone|iPad/.test(navigator.platform || ua)
  const isLinuxTouch = /Linux/i.test(navigator.platform || ua) && navigator.maxTouchPoints > 0 && !/CrOS/i.test(ua)
  const isAndroid = /Android|HarmonyOS/i.test(ua) || isLinuxTouch
  const isMobileOS = isAndroid || /iPhone|iPad|iPod/i.test(ua)
  const fineMq = window.matchMedia('(pointer: fine) and (hover: hover)')
  const anyFineMq = window.matchMedia('(any-pointer: fine)')
  const coarseMq = window.matchMedia('(pointer: coarse)')
  let lastPointerType = ''
  function isDesktopPosture(pointerType) {
    const pt = pointerType || lastPointerType
    return (fineMq.matches || anyFineMq.matches || pt === 'mouse') && window.innerWidth >= 760
  }
  function isTouchPosture() {
    return coarseMq.matches && !isDesktopPosture()
  }

  // Always prefer trackpad mode when entering fullscreen on touch screens.
  function ensureTrackpadOn() {
    try {
      localStorage.setItem('voxl-trackpad', '1')
    } catch {}
    const tp = document.getElementById('tp-btn')
    const tools = document.getElementById('tools')
    if (
      tp &&
      tools &&
      window.matchMedia('(pointer: coarse)').matches &&
      !tools.classList.contains('read-only') &&
      !tp.classList.contains('on')
    ) {
      tp.click()
    }
  }

  // Inject clean fullscreen & embedded #tools styles.
  const style = document.createElement('style')
  style.textContent = `
    /* Never leak browser text-selection cursor or text highlight on the remote desktop canvas */
    html, body, #surface, #pad, #screen {
      user-select: none !important;
      -webkit-user-select: none !important;
    }
    #kbd {
      cursor: default !important;
      caret-color: transparent !important;
    }
    /* Clean fullscreen: hide voxl #tools completely so natural Back / Esc exits without obstruction */
    body.reflex-fs-clean:not(.reflex-ui-open) #tools {
      opacity: 0 !important;
      pointer-events: none !important;
    }
    body.reflex-ui-open #tools {
      opacity: 1 !important;
      pointer-events: auto !important;
    }
    /* Keep #tools above safe-area insets on mobile touch, and fit cleanly in portrait */
    #tools.touch {
      bottom: max(12px, env(safe-area-inset-bottom, 0px));
      right: max(8px, env(safe-area-inset-right, 0px));
      box-sizing: border-box;
      max-width: calc(100vw - 16px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
    }
    @media (max-width: 520px) {
      #tools.touch {
        left: 50%;
        right: auto;
        transform: translateX(-50%);
        width: max-content;
        max-width: calc(100vw - 12px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
        flex-wrap: wrap;
        justify-content: center;
        align-items: center;
        gap: 2px;
        padding: 3px;
        border-radius: 14px;
      }
      #tools.touch .ib {
        width: 34px;
        height: 38px;
        border-radius: 9px;
      }
      #tools.touch .ib svg.i {
        width: 18px;
        height: 18px;
      }
      #tools.touch #display-btn {
        height: 38px;
        padding: 0 6px;
        max-width: 120px;
      }
    }
    @media (max-width: 390px) {
      #tools.touch {
        gap: 1px;
        padding: 2px;
      }
      #tools.touch .ib {
        width: 32px;
        height: 36px;
        border-radius: 8px;
      }
      #tools.touch .ib svg.i {
        width: 17px;
        height: 17px;
      }
      #tools.touch #display-btn {
        height: 36px;
        padding: 0 5px;
        max-width: 108px;
      }
    }
    /* Expose voxl's native Keyboard icon in Android Desktop Mode too (in case soft kbd is wanted) */
    body.reflex-android #tools:not(.read-only) #kb-btn {
      display: inline-grid !important;
    }
    #tools.read-only .rx-ib-swap,
    #tools.read-only .rx-ib-plock,
    #tools.read-only .rx-ib-hold {
      display: none !important;
    }
    /* Show voxl's live remote macOS cursor bitmap while Pointer Lock hides the OS cursor */
    #surface.reflex-pointer-lock #pointer {
      display: block;
    }
    #surface.reflex-pointer-lock #pointer.none {
      display: none;
    }
    #surface.reflex-pointer-lock #pointer:not([style*="background-image"]) {
      width: 12px;
      height: 12px;
      margin: -6px 0 0 -6px;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.92);
      border: 1.5px solid rgba(0, 0, 0, 0.85);
    }
    /* Keep corner toolbar out of the way while cursor is captured */
    body.reflex-pointer-locked #tools:not(.menu-open) {
      opacity: 0 !important;
      pointer-events: none !important;
    }
    #tools [hidden] {
      display: none !important;
    }
    #tools .rx-ib-cam.cam-on,
    #tools .rx-ib-cam.cam-on:hover {
      background: rgba(61, 214, 140, 0.2);
    }
    #tools .rx-ib-cam.cam-on svg.i {
      color: #5ee6a5;
    }
    #tools .rx-ib-cam.starting svg.i {
      color: #f2c94c;
    }
    #tools .rx-ib-swap {
      box-sizing: border-box;
      padding: 0;
      overflow: hidden;
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 1.5px;
      color: var(--icon-default, rgba(242, 242, 245, 0.78));
      line-height: 1;
    }
    #tools .rx-ib-swap:hover {
      color: var(--icon-title, #f2f2f5);
    }
    #tools .rx-ib-swap.on,
    #tools .rx-ib-swap.on:hover {
      background: rgba(255, 255, 255, 0.92);
      color: #0e0e10;
    }
    #tools .rx-swap-pair {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 1.5px;
      line-height: 1;
    }
    #tools .rx-swap-cmd {
      width: 10px;
      height: 10px;
      display: block;
      flex: none;
    }
    #tools .rx-swap-ctrl {
      width: 8.5px;
      height: 8.5px;
      display: block;
      flex: none;
    }
    #tools .rx-swap-state {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 7px;
      line-height: 1;
      opacity: 0.72;
    }
    #tools .rx-ib-swap.on .rx-swap-state {
      opacity: 1;
    }
    #tools .rx-swap-arrows {
      width: 14px;
      height: 7px;
      display: block;
    }
    #tools .rx-swap-tag {
      font: 700 6.5px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    #tools.touch .rx-swap-cmd {
      width: 11.5px;
      height: 11.5px;
    }
    #tools.touch .rx-swap-ctrl {
      width: 10px;
      height: 10px;
    }
    #tools.touch .rx-swap-state {
      height: 8px;
    }
    #tools.touch .rx-swap-arrows {
      width: 16px;
      height: 8px;
    }
    #tools.touch .rx-swap-tag {
      font-size: 7.5px;
    }
    @media (max-width: 520px) {
      #tools.touch .rx-swap-cmd {
        width: 10.5px;
        height: 10.5px;
      }
      #tools.touch .rx-swap-ctrl {
        width: 9px;
        height: 9px;
      }
      #tools.touch .rx-swap-arrows {
        width: 14px;
        height: 7px;
      }
      #tools.touch .rx-swap-tag {
        font-size: 7px;
      }
    }
    #tools .rx-ib-plock.on,
    #tools .rx-ib-plock.on:hover,
    #tools .rx-ib-hold.on,
    #tools .rx-ib-hold.on:hover,
    #tools .rx-ib-stats.on,
    #tools .rx-ib-stats.on:hover,
    #tools #kb-btn.on,
    #tools #kb-btn.on:hover {
      background: rgba(255, 255, 255, 0.18);
    }
    #tools .rx-tool-select {
      appearance: none;
      -webkit-appearance: none;
      height: 28px;
      max-width: 165px;
      padding: 0 26px 0 9px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 8px;
      background-color: rgba(255, 255, 255, 0.08);
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='13' height='13' viewBox='0 0 24 24' fill='none' stroke='%23b8b8c0' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: right 8px center;
      background-size: 13px 13px;
      color: rgba(242, 242, 245, 0.92);
      font: 500 12px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
      cursor: pointer;
      outline: none;
      text-overflow: ellipsis;
    }
    #tools .rx-tool-select:hover {
      background-color: rgba(255, 255, 255, 0.14);
    }
    #tools .rx-tool-select option {
      background: #161618;
      color: #f2f2f5;
    }
    .rx-ov, .rx-ov * {
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
    }
    #rx-cam-toast {
      position: fixed;
      top: max(52px, calc(env(safe-area-inset-top, 0px) + 12px));
      left: 50%;
      transform: translateX(-50%);
      z-index: 23;
      padding: 6px 12px;
      border-radius: 99px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(20, 20, 22, 0.94);
      color: rgba(242, 242, 245, 0.94);
      font-size: 12px;
      font-weight: 500;
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.16s ease;
      white-space: nowrap;
      max-width: calc(100vw - 24px);
      overflow: hidden;
      text-overflow: ellipsis;
    }
    body.reflex-touch #rx-cam-toast {
      top: auto;
      bottom: max(62px, calc(env(safe-area-inset-bottom, 0px) + var(--rx-tools-h, 46px) + 18px));
    }
    #rx-cam-toast.show { opacity: 1; }
    /* Hold-and-release keyboard bar (for Homerow, modifiers, arrows) */
    #rx-holdbar {
      position: fixed;
      left: 50%;
      bottom: max(12px, env(safe-area-inset-bottom, 0px));
      transform: translateX(-50%);
      z-index: 22;
      max-width: calc(100vw - 16px);
      display: none;
      align-items: center;
      gap: 4px;
      padding: 5px 6px;
      border-radius: 13px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(20, 20, 22, 0.92);
      backdrop-filter: blur(22px);
      -webkit-backdrop-filter: blur(22px);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
      overflow-x: auto;
      scrollbar-width: none;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
    }
    body.reflex-touch:not(.reflex-fs-clean) #rx-holdbar {
      bottom: max(62px, calc(env(safe-area-inset-bottom, 0px) + var(--rx-tools-h, 46px) + 18px));
    }
    #rx-holdbar::-webkit-scrollbar { display: none; }
    #rx-holdbar.open { display: flex; }
    .rx-hk {
      flex: none;
      min-width: 34px;
      height: 34px;
      padding: 0 9px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.07);
      color: rgba(242, 242, 245, 0.92);
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      touch-action: none;
      white-space: nowrap;
    }
    .rx-hk.held, .rx-hk.latched {
      background: rgba(255, 255, 255, 0.92);
      color: #0e0e10;
      border-color: transparent;
    }
    .rx-hk.latched {
      box-shadow: inset 0 -2px 0 #3b6cf6;
    }
    .rx-hk-sep {
      width: 1px;
      height: 20px;
      background: rgba(255, 255, 255, 0.1);
      flex: none;
      margin: 0 2px;
    }
  `
  document.head.appendChild(style)

  if (inIframe) document.body.classList.add('reflex-in-iframe')
  if (isAndroid) document.body.classList.add('reflex-android')

  function syncPostureClasses() {
    document.body.classList.toggle('reflex-touch', isTouchPosture())
  }

  let isFullscreen = false
  let uiOpen = false
  let holdBarOpen = false
  let keysLocked = false
  let softKbdWanted = false
  let manualSoftKbd = false
  let cursorIsText = false
  let lastPhysicalKeyAt = 0
  let swapCmdCtrl = false
  try {
    swapCmdCtrl = localStorage.getItem('reflex-swap-cmd-ctrl') === '1'
  } catch {}
  const cursorTextCache = new Map() // dataUrl -> boolean

  // Detect macOS I-beam text cursor from voxl's live cursor bitmap.
  // Only I-beam has a tall narrow bbox (aspect <= 0.62), thin center stem
  // (midW <= 0.55 * bw), and wider top & bottom serifs (>= 1.4 * midW).
  function analyzeCursorUrl(dataUrl) {
    if (!dataUrl || !dataUrl.startsWith('data:image/')) {
      cursorIsText = false
      return
    }
    if (cursorTextCache.has(dataUrl)) {
      cursorIsText = cursorTextCache.get(dataUrl)
      return
    }
    if (typeof Image === 'undefined') return
    const img = new Image()
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width
        const h = img.naturalHeight || img.height
        if (!w || !h || w > 256 || h > 256) {
          cursorTextCache.set(dataUrl, false)
          cursorIsText = false
          return
        }
        const cv = document.createElement('canvas')
        cv.width = w
        cv.height = h
        const ctx = cv.getContext('2d', {willReadFrequently: true})
        if (!ctx) return
        ctx.drawImage(img, 0, 0)
        const d = ctx.getImageData(0, 0, w, h).data
        let minX = w, maxX = -1, minY = h, maxY = -1
        const rowW = new Uint16Array(h)
        for (let y = 0; y < h; y++) {
          let cnt = 0
          for (let x = 0; x < w; x++) {
            if (d[(y * w + x) * 4 + 3] > 64) {
              cnt++
              if (x < minX) minX = x
              if (x > maxX) maxX = x
              if (y < minY) minY = y
              if (y > maxY) maxY = y
            }
          }
          rowW[y] = cnt
        }
        const bw = maxX >= minX ? maxX - minX + 1 : 0
        const bh = maxY >= minY ? maxY - minY + 1 : 0
        if (bw === 0 || bh < 10) {
          cursorTextCache.set(dataUrl, false)
          cursorIsText = false
          return
        }
        const midStart = minY + Math.floor(bh * 0.35)
        const midEnd = minY + Math.ceil(bh * 0.65)
        let midSum = 0, midN = 0
        for (let y = midStart; y <= Math.min(maxY, midEnd); y++) {
          midSum += rowW[y]
          midN++
        }
        const midW = midN ? midSum / midN : bw
        const capSpan = Math.max(2, Math.floor(bh * 0.22))
        let topW = 0, botW = 0
        for (let y = minY; y < Math.min(h, minY + capSpan); y++) topW = Math.max(topW, rowW[y])
        for (let y = Math.max(0, maxY - capSpan + 1); y <= maxY; y++) botW = Math.max(botW, rowW[y])
        const isIBeam = bw / bh <= 0.62 && midW > 0 && midW <= bw * 0.55 && topW >= midW * 1.4 && botW >= midW * 1.4
        if (cursorTextCache.size > 64) cursorTextCache.clear()
        cursorTextCache.set(dataUrl, isIBeam)
        cursorIsText = isIBeam
      } catch {
        cursorIsText = false
      }
    }
    img.src = dataUrl
  }

  function syncCursorWatcher() {
    // voxl renders the remote cursor bitmap onto #pointer (and #surface.style.cursor).
    const cur = document.getElementById('pointer') || document.getElementById('cursor')
    if (!cur || typeof MutationObserver === 'undefined') return
    let lastBg = ''
    const check = () => {
      const bg = cur.style.backgroundImage || ''
      if (bg === lastBg) return
      lastBg = bg
      const m = bg.match(/url\(["']?(data:image\/[^"')]+)["']?\)/)
      analyzeCursorUrl(m ? m[1] : '')
    }
    check()
    new MutationObserver(check).observe(cur, {attributes: true, attributeFilter: ['style']})
  }

  let origKbdFocus = null

  function lockMobileKbd(kbd) {
    if (!kbd) return
    kbd.setAttribute('inputmode', 'none')
    kbd.setAttribute('aria-hidden', 'true')
    kbd.readOnly = true
    kbd.disabled = true
    if (document.activeElement === kbd) {
      try {
        kbd.blur()
      } catch {}
    }
  }

  function setTouchSoftKeyboard(open, manual = false) {
    const kbd = document.getElementById('kbd')
    if (!kbd) return
    softKbdWanted = Boolean(open)
    manualSoftKbd = softKbdWanted ? Boolean(manual || manualSoftKbd) : false
    if (softKbdWanted) {
      kbd.disabled = false
      kbd.readOnly = false
      kbd.removeAttribute('aria-hidden')
      kbd.setAttribute('inputmode', 'text')
      kbd.dataset.soft = '1'
      try {
        if (origKbdFocus) origKbdFocus({preventScroll: true})
        else kbd.focus({preventScroll: true})
      } catch {}
    } else {
      delete kbd.dataset.soft
      if (isMobileOS || isTouchPosture()) {
        lockMobileKbd(kbd)
        focusVoxlInput()
      } else {
        kbd.disabled = false
        kbd.readOnly = false
        kbd.removeAttribute('inputmode')
        if (document.activeElement === kbd) {
          try {
            kbd.blur()
          } catch {}
        }
      }
    }
    const kbBtn = document.getElementById('kb-btn')
    if (kbBtn) kbBtn.classList.toggle('on', softKbdWanted)
  }

  // Guard voxl's automatic kbd.focus() on mobile OSes — INCLUDING Android Desktop Mode
  // (Honor MagicOS / Samsung DeX), where mouse clicks on #surface call app.kbd.focus()
  // and would otherwise trigger the Android virtual keyboard & text-input cursor.
  // Physical Bluetooth/USB keyboards still work seamlessly via installExternalKeyboardBridge().
  function installMobileKeyboardGuard() {
    const kbd = document.getElementById('kbd')
    if (!kbd) return
    if (!origKbdFocus && typeof kbd.focus === 'function') {
      origKbdFocus = kbd.focus.bind(kbd)
      kbd.focus = (opts) => {
        if ((isMobileOS || isTouchPosture()) && !softKbdWanted) return
        return origKbdFocus(opts)
      }
    }
    if ((isMobileOS || isTouchPosture()) && !softKbdWanted) {
      lockMobileKbd(kbd)
    }
    kbd.addEventListener('focus', () => {
      if ((isMobileOS || isTouchPosture()) && !softKbdWanted) {
        lockMobileKbd(kbd)
        setTimeout(() => {
          if ((isMobileOS || isTouchPosture()) && !softKbdWanted && document.activeElement === kbd) {
            lockMobileKbd(kbd)
          }
        }, 0)
      }
    })
    kbd.addEventListener('blur', () => {
      if (isMobileOS || isTouchPosture()) {
        softKbdWanted = false
        manualSoftKbd = false
        delete kbd.dataset.soft
        lockMobileKbd(kbd)
        document.getElementById('kb-btn')?.classList.remove('on')
      }
    })
    const kbBtn = document.getElementById('kb-btn')
    if (kbBtn) {
      kbBtn.addEventListener(
        'click',
        (e) => {
          if (!isMobileOS && !isTouchPosture()) return
          e.stopImmediatePropagation()
          setTouchSoftKeyboard(!softKbdWanted, true)
        },
        true,
      )
    }
  }

  // ---------- External Bluetooth Keyboard + Homerow Hold Bridge ----------
  // 1. voxl only attaches keydown/keyup to #kbd and #surface. On mobile when #kbd
  //    is blurred (so the soft keyboard stays closed), physical Bluetooth keyboard
  //    events target document.body and would be dropped unless forwarded to #surface.
  // 2. Suppresses repeated keydown bursts (e.repeat) for modifier keys so holding a
  //    modifier / Homerow trigger sends clean native press/release transitions.
  // 3. Optional Swap ⌘/⌃ toggle cancels voxl's Android Ctrl<->Cmd swap when using
  //    a Mac-layout Bluetooth keyboard paired to an Android phone/tablet.
  const MOD_CODES = new Set([
    'MetaLeft',
    'MetaRight',
    'OSLeft',
    'OSRight',
    'ControlLeft',
    'ControlRight',
    'AltLeft',
    'AltRight',
    'ShiftLeft',
    'ShiftRight',
    'CapsLock',
  ])
  const forwardedKeyEvents = new WeakSet()

  function maybeSwapCodeAndKey(code, key) {
    if (!swapCmdCtrl) return {code, key}
    if (code === 'MetaLeft' || code === 'OSLeft') return {code: 'ControlLeft', key: 'Control'}
    if (code === 'MetaRight' || code === 'OSRight') return {code: 'ControlRight', key: 'Control'}
    if (code === 'ControlLeft') return {code: 'MetaLeft', key: 'Meta'}
    if (code === 'ControlRight') return {code: 'MetaRight', key: 'Meta'}
    return {code, key}
  }

  const CODE_TO_KEY = {
    Space: ' ',
    Enter: 'Enter',
    NumpadEnter: 'Enter',
    Backspace: 'Backspace',
    Tab: 'Tab',
    Escape: 'Escape',
    Delete: 'Delete',
    Insert: 'Insert',
    CapsLock: 'CapsLock',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Minus: ['-', '_'],
    Equal: ['=', '+'],
    BracketLeft: ['[', '{'],
    BracketRight: [']', '}'],
    Backslash: ['\\', '|'],
    Semicolon: [';', ':'],
    Quote: ["'", '"'],
    Backquote: ['`', '~'],
    Comma: [',', '<'],
    Period: ['.', '>'],
    Slash: ['/', '?'],
    NumpadAdd: '+',
    NumpadSubtract: '-',
    NumpadMultiply: '*',
    NumpadDivide: '/',
    NumpadDecimal: '.',
  }
  const SHIFT_DIGITS = ')!@#$%^&*('

  function resolveFallbackKey(code, key, shiftKey) {
    if (key && key !== 'Unidentified' && key !== 'Process' && key !== 'Dead') return key
    if (!code) return key
    if (/^Key[A-Z]$/.test(code)) {
      const ch = code.slice(3)
      return shiftKey ? ch : ch.toLowerCase()
    }
    if (/^Digit[0-9]$/.test(code)) {
      const d = Number(code.slice(5))
      return shiftKey ? SHIFT_DIGITS[d] : String(d)
    }
    if (/^Numpad[0-9]$/.test(code)) return code.slice(6)
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code
    const m = CODE_TO_KEY[code]
    if (Array.isArray(m)) return shiftKey ? m[1] : m[0]
    if (typeof m === 'string') return m
    return key
  }

  function installExternalKeyboardBridge() {
    const onPhysicalKey = (e) => {
      if (forwardedKeyEvents.has(e) || e.isComposing) return
      const target = e.target
      const kbd = document.getElementById('kbd')
      const surface = document.getElementById('surface')
      if (!surface) return

      // Don't hijack typing inside actual text/select form controls, file dialogs, or open display menu,
      // but NEVER drop typing just because a toolbar <button> inside #tools kept focus!
      if (
        target &&
        target !== kbd &&
        target !== surface &&
        target !== document.body &&
        target !== document.documentElement
      ) {
        const tag = (target.tagName || '').toUpperCase()
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return
        if (target.closest && (target.closest('#files') || target.closest('#display-menu'))) return
      }

      // Track recent physical keyboard usage (Android/iOS soft keyboards emit empty code)
      if (e.code && e.key !== 'Process') {
        lastPhysicalKeyAt = performance.now()
      }

      // Suppress modifier key auto-repeat while held (matches native macOS hardware for Homerow hold triggers)
      if (e.type === 'keydown' && e.repeat && MOD_CODES.has(e.code)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }

      // Only synthesize missing key values from e.code when #kbd isn't actively receiving
      // IME/soft-keyboard input events, so mobile virtual keyboards never double-type.
      const resolvedKey = target === kbd ? e.key : resolveFallbackKey(e.code, e.key, e.shiftKey)
      const mapped = maybeSwapCodeAndKey(e.code, resolvedKey)
      const needsModFlagSwap = swapCmdCtrl && Boolean(e.metaKey) !== Boolean(e.ctrlKey)
      const needsRewrite = mapped.code !== e.code || mapped.key !== e.key || needsModFlagSwap
      const missedVoxl = target !== kbd && target !== surface

      if (!needsRewrite && !missedVoxl) return

      e.preventDefault()
      e.stopImmediatePropagation()
      const synth = new KeyboardEvent(e.type, {
        key: mapped.key,
        code: mapped.code,
        location: e.location,
        repeat: e.repeat,
        bubbles: true,
        cancelable: true,
        metaKey: swapCmdCtrl ? e.ctrlKey : e.metaKey,
        ctrlKey: swapCmdCtrl ? e.metaKey : e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
      })
      forwardedKeyEvents.add(synth)
      surface.dispatchEvent(synth)
    }

    window.addEventListener('keydown', onPhysicalKey, true)
    window.addEventListener('keyup', onPhysicalKey, true)
  }

  function toggleSwapCmdCtrl() {
    swapCmdCtrl = !swapCmdCtrl
    try {
      localStorage.setItem('reflex-swap-cmd-ctrl', swapCmdCtrl ? '1' : '0')
    } catch {}
    syncTopBarState()
    showCamToast(
      swapCmdCtrl ? 'Mac keyboard mode: ⌘ stays ⌘, ⌃ stays ⌃' : 'PC keyboard mode: ⌃→⌘, ⌘→⌃ (voxl default)',
      2400,
    )
  }

  function focusVoxlInput() {
    const surface = document.getElementById('surface')
    const filesOpen = Boolean(document.getElementById('files')?.classList.contains('open'))
    if (filesOpen) return
    // On mobile OSes (including Android Desktop Mode), focus #surface (plain div,
    // tabindex=0) instead of #kbd so physical keyboards work immediately without
    // opening the Android virtual keyboard or leaving focus stuck on #tools buttons.
    if (isMobileOS || isTouchPosture()) {
      if (softKbdWanted) return
      if (surface) {
        try {
          surface.focus({preventScroll: true})
        } catch {}
      }
      return
    }
    const kbd = document.getElementById('kbd')
    if (kbd) {
      try {
        kbd.focus({preventScroll: true})
      } catch {}
    }
  }

  // ---------- Hold-and-Release Keyboard Dispatcher ----------
  // Maps macOS Cmd / Ctrl cleanly for both Mac clients and Android/Honor Desktop Mode.
  const CMD_CODE = clientIsMac ? 'MetaLeft' : 'ControlLeft'
  const RCMD_CODE = clientIsMac ? 'MetaRight' : 'ControlRight'
  const CTRL_CODE = clientIsMac ? 'ControlLeft' : 'MetaLeft'

  const KEY_DEFS = {
    cmd: {key: clientIsMac ? 'Meta' : 'Control', code: CMD_CODE, mod: true},
    rcmd: {key: clientIsMac ? 'Meta' : 'Control', code: RCMD_CODE, mod: true},
    ctrl: {key: clientIsMac ? 'Control' : 'Meta', code: CTRL_CODE, mod: true},
    alt: {key: 'Alt', code: 'AltLeft', mod: true},
    shift: {key: 'Shift', code: 'ShiftLeft', mod: true},
    caps: {key: 'CapsLock', code: 'CapsLock'},
    esc: {key: 'Escape', code: 'Escape'},
    tab: {key: 'Tab', code: 'Tab'},
    space: {key: ' ', code: 'Space'},
    left: {key: 'ArrowLeft', code: 'ArrowLeft'},
    down: {key: 'ArrowDown', code: 'ArrowDown'},
    up: {key: 'ArrowUp', code: 'ArrowUp'},
    right: {key: 'ArrowRight', code: 'ArrowRight'},
  }

  const heldKeys = new Set()
  const latchedMods = new Set()
  const activePointers = new Map() // pointerId -> {ids: string[], modToggle?: string, downAt: number}

  function dispatchVoxlKey(type, def) {
    const surface = document.getElementById('surface') || document.getElementById('kbd')
    if (!surface) return
    const ev = new KeyboardEvent(type, {
      key: def.key,
      code: def.code,
      bubbles: true,
      cancelable: true,
      metaKey: heldKeys.has('cmd') || heldKeys.has('rcmd') || latchedMods.has('cmd') || latchedMods.has('rcmd'),
      ctrlKey: heldKeys.has('ctrl') || latchedMods.has('ctrl'),
      altKey: heldKeys.has('alt') || latchedMods.has('alt'),
      shiftKey: heldKeys.has('shift') || latchedMods.has('shift'),
    })
    surface.dispatchEvent(ev)
  }

  function pressKeyId(id) {
    const def = KEY_DEFS[id]
    if (!def || heldKeys.has(id)) return
    heldKeys.add(id)
    dispatchVoxlKey('keydown', def)
    syncHoldBarVisuals()
  }

  function releaseKeyId(id) {
    const def = KEY_DEFS[id]
    if (!def || !heldKeys.has(id)) return
    if (latchedMods.has(id)) return
    heldKeys.delete(id)
    dispatchVoxlKey('keyup', def)
    syncHoldBarVisuals()
  }

  function releaseAllHeld() {
    latchedMods.clear()
    for (const id of [...heldKeys].reverse()) {
      const def = KEY_DEFS[id]
      heldKeys.delete(id)
      if (def) dispatchVoxlKey('keyup', def)
    }
    syncHoldBarVisuals()
  }

  const holdBar = document.createElement('div')
  holdBar.id = 'rx-holdbar'
  holdBar.className = 'rx-ov'
  holdBar.innerHTML = `
    <button type="button" class="rx-hk" data-hk="cmd" title="Hold Left Command (double-tap to latch)">⌘</button>
    <button type="button" class="rx-hk" data-hk="rcmd" title="Hold Right Command (double-tap to latch)">⌘R</button>
    <button type="button" class="rx-hk" data-hk="ctrl" title="Hold Control (double-tap to latch)">⌃</button>
    <button type="button" class="rx-hk" data-hk="alt" title="Hold Option (double-tap to latch)">⌥</button>
    <button type="button" class="rx-hk" data-hk="shift" title="Hold Shift (double-tap to latch)">⇧</button>
    <button type="button" class="rx-hk" data-hk="caps" title="Hold & release CapsLock">⇪</button>
    <span class="rx-hk-sep"></span>
    <button type="button" class="rx-hk" data-chord="cmd,shift,space" title="Hold & release ⌘⇧Space (Homerow)">Homerow</button>
    <button type="button" class="rx-hk" data-chord="cmd,space" title="Hold & release ⌘Space">⌘␣</button>
    <span class="rx-hk-sep"></span>
    <button type="button" class="rx-hk" data-hk="esc">Esc</button>
    <button type="button" class="rx-hk" data-hk="tab">Tab</button>
    <button type="button" class="rx-hk" data-hk="space">Space</button>
    <button type="button" class="rx-hk" data-hk="left">←</button>
    <button type="button" class="rx-hk" data-hk="down">↓</button>
    <button type="button" class="rx-hk" data-hk="up">↑</button>
    <button type="button" class="rx-hk" data-hk="right">→</button>
    <span class="rx-hk-sep"></span>
    <button type="button" class="rx-hk" data-release-all title="Release all held keys">↺</button>
  `
  document.body.appendChild(holdBar)

  function syncHoldBarVisuals() {
    for (const btn of holdBar.querySelectorAll('.rx-hk[data-hk]')) {
      const id = btn.dataset.hk
      btn.classList.toggle('held', heldKeys.has(id) && !latchedMods.has(id))
      btn.classList.toggle('latched', latchedMods.has(id))
    }
  }

  let lastModTap = {id: '', at: 0}
  holdBar.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
    const btn = e.target.closest('.rx-hk')
    if (!btn) return
    e.preventDefault()
    if (btn.hasAttribute('data-release-all')) {
      releaseAllHeld()
      return
    }
    try {
      btn.setPointerCapture(e.pointerId)
    } catch {}
    const chord = btn.dataset.chord
    if (chord) {
      const ids = chord.split(',')
      btn.classList.add('held')
      for (const id of ids) pressKeyId(id)
      activePointers.set(e.pointerId, {ids, btn, downAt: performance.now()})
      return
    }
    const id = btn.dataset.hk
    if (!id) return
    const def = KEY_DEFS[id]
    if (def?.mod) {
      const now = performance.now()
      if (latchedMods.has(id)) {
        latchedMods.delete(id)
        releaseKeyId(id)
        return
      }
      if (lastModTap.id === id && now - lastModTap.at < 320) {
        latchedMods.add(id)
        pressKeyId(id)
        lastModTap = {id: '', at: 0}
        return
      }
      lastModTap = {id, at: now}
    }
    pressKeyId(id)
    activePointers.set(e.pointerId, {ids: [id], btn, downAt: performance.now()})
  })

  function endHoldPointer(e) {
    const rec = activePointers.get(e.pointerId)
    if (!rec) return
    activePointers.delete(e.pointerId)
    if (rec.btn && rec.btn.dataset.chord) rec.btn.classList.remove('held')
    for (const id of [...rec.ids].reverse()) releaseKeyId(id)
    // Release one-shot latched modifiers after a non-modifier chord or key
    if (rec.ids.some((id) => !KEY_DEFS[id]?.mod) && latchedMods.size > 0) {
      const toDrop = [...latchedMods]
      latchedMods.clear()
      for (const id of toDrop) releaseKeyId(id)
    }
  }

  holdBar.addEventListener('pointerup', (e) => {
    e.stopPropagation()
    endHoldPointer(e)
  })
  holdBar.addEventListener('pointercancel', (e) => {
    e.stopPropagation()
    endHoldPointer(e)
  })
  window.addEventListener('blur', releaseAllHeld)

  function setHoldBar(open) {
    holdBarOpen = Boolean(open)
    holdBar.classList.toggle('open', holdBarOpen)
    if (!holdBarOpen) releaseAllHeld()
    if (toolEls.holdBtn) toolEls.holdBtn.classList.toggle('on', holdBarOpen)
    if (inIframe) {
      window.parent.postMessage({type: 'reflex:holdbar', open: holdBarOpen}, location.origin)
    }
  }

  // ---------- Embedded Reflex Controls inside voxl's #tools pill ----------
  // No separate floating Reflex pill/bar overlay: all Reflex extras (Camera, Camera picker/flip,
  // Mac keyboard mode ⌘=⌘, Hold Keys) sit directly inside voxl's native corner #tools pill,
  // and hide cleanly in fullscreen so the phone's natural Back gesture exits without friction.
  const toolEls = {
    camBtn: null,
    camSelect: null,
    camFlipBtn: null,
    swapBtn: null,
    plockBtn: null,
    holdBtn: null,
    statsBtn: null,
  }

  // ---------- Pointer Lock Cursor Capture (Android Chromium / MagicOS Desktop Mode) ----------
  // Captures the OS cursor via Element.requestPointerLock() so Honor MagicOS / Android Desktop
  // Mode stops stealing screen-edge gestures (top titlebar, bottom dock, edge back) and translates
  // relative movementX/movementY + clicks + 2-finger wheel scrolls onto voxl's #surface while
  // rendering voxl's live macOS #pointer cursor bitmap.
  let pointerLocked = false
  let pointerLockPending = false
  let pointerLockShowErrors = false
  let pointerLockLockedAt = 0
  let pointerLockFirstMove = false
  let pointerLockArmNextClick = false
  let plNx = 0.5
  let plNy = 0.5
  let lastLockedPointerMoveTs = -1
  let lastLockedDownTs = -1
  let lastLockedUpTs = -1
  const synthesizedPointerEvents = new WeakSet()

  const clamp01 = (v) => Math.max(0, Math.min(1, v))

  function isPointerLockSupported() {
    const surface = document.getElementById('surface')
    return Boolean(
      (surface && typeof surface.requestPointerLock === 'function') ||
        (typeof Element !== 'undefined' && typeof Element.prototype?.requestPointerLock === 'function'),
    )
  }

  function isPointerLocked() {
    return Boolean(document.pointerLockElement)
  }

  function shouldAutoLockInFullscreen() {
    return isAndroid && (isDesktopPosture() || anyFineMq.matches || window.innerWidth >= 760) && isPointerLockSupported()
  }

  function getSurfaceRect() {
    const surface = document.getElementById('surface')
    if (!surface || typeof surface.getBoundingClientRect !== 'function') return null
    const r = surface.getBoundingClientRect()
    return r && r.width > 0 && r.height > 0 ? r : null
  }

  function virtualClientPoint(rect) {
    return {
      clientX: rect.left + plNx * rect.width,
      clientY: rect.top + plNy * rect.height,
    }
  }

  function syncVirtualPointerEl() {
    const ptr = document.getElementById('pointer')
    if (!ptr) return
    ptr.style.left = `${(plNx * 100).toFixed(4)}%`
    ptr.style.top = `${(plNy * 100).toFixed(4)}%`
  }

  function dispatchSyntheticPointer(type, src, clientX, clientY) {
    const surface = document.getElementById('surface')
    if (!surface) return
    const Ctor =
      typeof PointerEvent === 'function'
        ? PointerEvent
        : typeof MouseEvent === 'function'
          ? MouseEvent
          : null
    if (!Ctor) return
    const ev = new Ctor(type, {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      screenX: clientX,
      screenY: clientY,
      button: src?.button ?? 0,
      buttons: src?.buttons ?? 0,
      ctrlKey: Boolean(src?.ctrlKey),
      shiftKey: Boolean(src?.shiftKey),
      altKey: Boolean(src?.altKey),
      metaKey: Boolean(src?.metaKey),
      pointerId: src?.pointerId ?? 1,
      pointerType: 'mouse',
      isPrimary: true,
    })
    synthesizedPointerEvents.add(ev)
    surface.dispatchEvent(ev)
  }

  function dispatchSyntheticWheel(src, clientX, clientY) {
    const surface = document.getElementById('surface')
    if (!surface) return
    const Ctor =
      typeof WheelEvent === 'function'
        ? WheelEvent
        : typeof Event === 'function'
          ? Event
          : null
    if (!Ctor) return
    const ev = new Ctor('wheel', {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      deltaX: src?.deltaX ?? 0,
      deltaY: src?.deltaY ?? 0,
      deltaZ: src?.deltaZ ?? 0,
      deltaMode: src?.deltaMode ?? 0,
      ctrlKey: Boolean(src?.ctrlKey),
      shiftKey: Boolean(src?.shiftKey),
      altKey: Boolean(src?.altKey),
      metaKey: Boolean(src?.metaKey),
    })
    if (!('clientX' in ev)) {
      ev.clientX = clientX
      ev.clientY = clientY
      ev.deltaX = src?.deltaX ?? 0
      ev.deltaY = src?.deltaY ?? 0
      ev.deltaZ = src?.deltaZ ?? 0
      ev.deltaMode = src?.deltaMode ?? 0
    }
    synthesizedPointerEvents.add(ev)
    surface.dispatchEvent(ev)
  }

  function applyLockedDelta(dx, dy, src) {
    if (!dx && !dy) return
    if (pointerLockFirstMove) {
      pointerLockFirstMove = false
      if (Math.hypot(dx, dy) > 300 && performance.now() - pointerLockLockedAt < 80) return
    }
    const rect = getSurfaceRect()
    if (!rect) return
    plNx = clamp01(plNx + dx / rect.width)
    plNy = clamp01(plNy + dy / rect.height)
    syncVirtualPointerEl()
    const pt = virtualClientPoint(rect)
    dispatchSyntheticPointer('pointermove', src, pt.clientX, pt.clientY)
  }

  function requestSurfacePointerLock(showErrToast = false) {
    const surface = document.getElementById('surface')
    if (!surface || typeof surface.requestPointerLock !== 'function') {
      if (showErrToast) showCamToast('Pointer Lock unavailable in this browser', 2600)
      return false
    }
    if (document.pointerLockElement) return true
    if (document.getElementById('tools')?.classList.contains('read-only')) return false
    try {
      pointerLockPending = true
      pointerLockShowErrors = Boolean(showErrToast)
      const res = surface.requestPointerLock()
      if (res && typeof res.catch === 'function') {
        res.catch((err) => {
          pointerLockPending = false
          if (isFullscreen && shouldAutoLockInFullscreen()) {
            pointerLockArmNextClick = true
          }
          if (showErrToast) {
            const name = err?.name || 'Error'
            const detail =
              name === 'NotSupportedError'
                ? 'Pointer Lock unsupported here (needs mouse/trackpad in Chrome 144+)'
                : err?.message
                  ? `Pointer Lock failed (${name}): ${err.message}`
                  : `Could not capture cursor (${name})`
            showCamToast(detail, 3200)
          }
          syncTopBarState()
        })
      }
      return true
    } catch (err) {
      pointerLockPending = false
      if (showErrToast) showCamToast(`Could not capture cursor (${err?.name || 'error'})`, 2800)
      return false
    }
  }

  function exitSurfacePointerLock() {
    pointerLockPending = false
    pointerLockArmNextClick = false
    if (isPointerLocked() && typeof document.exitPointerLock === 'function') {
      try {
        document.exitPointerLock()
      } catch {}
    }
  }

  function togglePointerLock() {
    if (isPointerLocked()) exitSurfacePointerLock()
    else requestSurfacePointerLock(true)
  }

  function installPointerLockBridge() {
    window.addEventListener(
      'pointermove',
      (e) => {
        if (synthesizedPointerEvents.has(e)) return
        if (!isPointerLocked()) {
          if (e.pointerType === 'mouse' && lastPointerType !== 'mouse') {
            syncPostureTools('mouse')
          }
          if (e.pointerType !== 'touch') {
            const rect = getSurfaceRect()
            if (rect && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
              if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
                plNx = clamp01((e.clientX - rect.left) / rect.width)
                plNy = clamp01((e.clientY - rect.top) / rect.height)
              }
            }
          }
          return
        }
        if (e.pointerType === 'touch') return
        e.preventDefault()
        e.stopImmediatePropagation()
        const dx = e.movementX || 0
        const dy = e.movementY || 0
        if (dx || dy) {
          lastLockedPointerMoveTs = e.timeStamp || performance.now()
          applyLockedDelta(dx, dy, e)
        }
      },
      true,
    )

    // Fallback for Android Chromium Beta builds delivering relative deltas on mousemove
    // (or when pointermove fires with zero delta right before mousemove carries the real delta).
    window.addEventListener(
      'mousemove',
      (e) => {
        if (synthesizedPointerEvents.has(e) || !isPointerLocked()) return
        const ts = e.timeStamp || performance.now()
        if (Math.abs(ts - lastLockedPointerMoveTs) <= 4) return
        const dx = e.movementX || 0
        const dy = e.movementY || 0
        if (!dx && !dy) return
        e.preventDefault()
        e.stopImmediatePropagation()
        applyLockedDelta(dx, dy, e)
      },
      true,
    )

    const onLockedButton = (e) => {
      if (synthesizedPointerEvents.has(e) || !isPointerLocked()) return
      if (e.pointerType === 'touch') return
      e.preventDefault()
      e.stopImmediatePropagation()
      const ts = e.timeStamp || performance.now()
      if (e.type === 'pointerdown') {
        lastLockedDownTs = ts
        focusVoxlInput()
      } else {
        lastLockedUpTs = ts
      }
      const rect = getSurfaceRect()
      if (!rect) return
      const pt = virtualClientPoint(rect)
      dispatchSyntheticPointer(e.type, e, pt.clientX, pt.clientY)
    }
    window.addEventListener('pointerdown', onLockedButton, true)
    window.addEventListener('pointerup', onLockedButton, true)

    // Fallback for Android Chromium Beta builds that emit mousedown/mouseup without pointerdown/pointerup under lock.
    const onLockedMouseFallback = (e) => {
      if (synthesizedPointerEvents.has(e) || !isPointerLocked()) return
      const ts = e.timeStamp || performance.now()
      const mappedType = e.type === 'mousedown' ? 'pointerdown' : 'pointerup'
      const prevTs = mappedType === 'pointerdown' ? lastLockedDownTs : lastLockedUpTs
      if (Math.abs(ts - prevTs) <= 4) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (mappedType === 'pointerdown') focusVoxlInput()
      const rect = getSurfaceRect()
      if (!rect) return
      const pt = virtualClientPoint(rect)
      dispatchSyntheticPointer(mappedType, e, pt.clientX, pt.clientY)
    }
    window.addEventListener('mousedown', onLockedMouseFallback, true)
    window.addEventListener('mouseup', onLockedMouseFallback, true)

    // First-click Pointer Lock fallback in Android Desktop Mode fullscreen:
    // uses `click` (never `pointerdown`) so it never collides with voxl's setPointerCapture
    // and always runs inside a clean W3C transient user activation.
    window.addEventListener(
      'click',
      (e) => {
        if (!pointerLockArmNextClick || isPointerLocked()) return
        if (!isFullscreen || !shouldAutoLockInFullscreen()) {
          pointerLockArmNextClick = false
          return
        }
        const surface = document.getElementById('surface')
        const onDesk =
          e.target === surface ||
          Boolean(e.target?.closest?.('#surface')) ||
          e.target === document.body ||
          e.target?.id === 'pad'
        if (onDesk) {
          pointerLockArmNextClick = false
          requestSurfacePointerLock(true)
        }
      },
      true,
    )

    window.addEventListener(
      'wheel',
      (e) => {
        if (synthesizedPointerEvents.has(e) || !isPointerLocked()) return
        e.preventDefault()
        e.stopImmediatePropagation()
        const rect = getSurfaceRect()
        if (!rect) return
        const pt = virtualClientPoint(rect)
        dispatchSyntheticWheel(e, pt.clientX, pt.clientY)
      },
      {capture: true, passive: false},
    )

    window.addEventListener(
      'contextmenu',
      (e) => {
        if (isPointerLocked()) e.preventDefault()
      },
      true,
    )

    document.addEventListener('pointerlockchange', () => {
      const locked = isPointerLocked()
      const surface = document.getElementById('surface')
      const tools = document.getElementById('tools')
      pointerLocked = locked
      pointerLockPending = false
      pointerLockShowErrors = false
      if (surface) surface.classList.toggle('reflex-pointer-lock', locked)
      document.body.classList.toggle('reflex-pointer-locked', locked)
      if (locked) {
        pointerLockArmNextClick = false
        pointerLockLockedAt = performance.now()
        pointerLockFirstMove = true
        if (tools && !tools.classList.contains('menu-open')) tools.classList.remove('show')
        syncVirtualPointerEl()
        const rect = getSurfaceRect()
        if (rect) {
          const pt = virtualClientPoint(rect)
          dispatchSyntheticPointer('pointermove', {}, pt.clientX, pt.clientY)
        }
        focusVoxlInput()
        showCamToast(isFullscreen ? 'Cursor captured — hold Esc to exit' : 'Cursor captured — press Esc to release', 2200)
      } else {
        pointerLockArmNextClick = false
      }
      syncTopBarState()
    })

    document.addEventListener('pointerlockerror', () => {
      const showErr = pointerLockShowErrors
      pointerLockPending = false
      pointerLockShowErrors = false
      if (isFullscreen && shouldAutoLockInFullscreen()) {
        pointerLockArmNextClick = true
      }
      if (showErr) {
        showCamToast('Pointer Lock blocked — ensure a mouse/trackpad is active and allow pointer lock', 3200)
      }
      syncTopBarState()
    })
  }

  const STATS_STORE_KEY = 'reflex-show-stats'
  let savedShowStats = ''
  try {
    savedShowStats = localStorage.getItem(STATS_STORE_KEY) || ''
  } catch {}
  const urlHasStats = (() => {
    try {
      return new URLSearchParams(location.search || '').has('stats')
    } catch {
      return false
    }
  })()
  let showStatsHud = Boolean(window.__reflexShowStats) || urlHasStats || savedShowStats === '1'

  function renderStatsHud() {
    const statsEl = document.getElementById('stats')
    if (!statsEl) return
    if (!showStatsHud) {
      if (!urlHasStats) statsEl.style.display = 'none'
      return
    }
    statsEl.style.display = 'block'
    const m = window.voxlStats
    if (m && typeof m.fps === 'number') {
      const fps = m.fps.toFixed(1)
      const mbps = typeof m.kbps === 'number' ? (m.kbps / 1000).toFixed(2) : '0.00'
      const dec = typeof m.decodeMs === 'number' ? m.decodeMs.toFixed(1) : '0.0'
      const pipe = typeof m.pipeMs === 'number' ? m.pipeMs.toFixed(1) : '0.0'
      const codec = m.codec || ''
      const q = m.queue ?? 0
      statsEl.textContent = `${fps} fps  ${mbps} Mbps\ndecode ${dec} ms  server ${pipe} ms\n${codec} q=${q}`
    }
  }

  function toggleStatsHud() {
    showStatsHud = !showStatsHud
    try {
      localStorage.setItem(STATS_STORE_KEY, showStatsHud ? '1' : '0')
    } catch {}
    renderStatsHud()
    syncTopBarState()
    showCamToast(showStatsHud ? 'Live stats HUD on' : 'Live stats HUD off', 1600)
  }

  setInterval(renderStatsHud, 500)

  const SWAP_CMD_SVG = `<svg class="rx-swap-cmd" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M18 3A3 3 0 0 0 15 6V18A3 3 0 0 0 18 21A3 3 0 0 0 21 18A3 3 0 0 0 18 15H6A3 3 0 0 0 3 18A3 3 0 0 0 6 21A3 3 0 0 0 9 18V6A3 3 0 0 0 6 3A3 3 0 0 0 3 6A3 3 0 0 0 6 9H18A3 3 0 0 0 21 6A3 3 0 0 0 18 3Z" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  const SWAP_CTRL_SVG = `<svg class="rx-swap-ctrl" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 16L12 8L20 16" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  const SWAP_ARROWS_SVG = `<svg class="rx-swap-arrows" viewBox="0 0 20 10" fill="none" aria-hidden="true"><path d="M3 5H17M6 2L3 5L6 8M14 2L17 5L14 8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  function renderSwapBtnContent(isMacMode) {
    const stateMarkup = isMacMode ? `<span class="rx-swap-tag">MAC</span>` : SWAP_ARROWS_SVG
    return `<span class="rx-swap-pair">${SWAP_CMD_SVG}${SWAP_CTRL_SVG}</span><span class="rx-swap-state">${stateMarkup}</span>`
  }

  function syncToolsClearance() {
    const tools = document.getElementById('tools')
    if (!tools || typeof tools.getBoundingClientRect !== 'function') return
    const h = Math.round(tools.getBoundingClientRect().height || 0)
    if (h > 0) document.documentElement?.style?.setProperty?.('--rx-tools-h', `${h}px`)
  }

  function syncTopBarState() {
    if (toolEls.camBtn) {
      toolEls.camBtn.hidden = !camAvailable
      toolEls.camBtn.classList.toggle('cam-on', camState.active)
      toolEls.camBtn.classList.toggle('starting', camState.starting)
      toolEls.camBtn.setAttribute('aria-pressed', String(camState.active))
      toolEls.camBtn.title = camState.starting
        ? 'Starting camera…'
        : camState.active
          ? `Camera live${camState.label ? ` (${camState.label})` : ''} — click to stop`
          : 'Stream your camera to Reflex Camera on this Mac'
    }
    const showSelect = camState.active && !isTouchPosture() && camState.devices.length > 1
    if (toolEls.camFlipBtn) {
      toolEls.camFlipBtn.hidden = !camState.active || !camState.canFlip || showSelect
    }
    if (toolEls.camSelect) {
      toolEls.camSelect.hidden = !showSelect
      if (showSelect) {
        const sig = camState.devices.map((d) => `${d.deviceId}:${d.label}`).join('|')
        if (toolEls.camSelect.dataset.sig !== sig) {
          toolEls.camSelect.innerHTML = ''
          for (const d of camState.devices) {
            const opt = document.createElement('option')
            opt.value = d.deviceId
            opt.textContent = d.label || 'Camera'
            toolEls.camSelect.appendChild(opt)
          }
          toolEls.camSelect.dataset.sig = sig
        }
        if (camState.deviceId && toolEls.camSelect.value !== camState.deviceId) {
          toolEls.camSelect.value = camState.deviceId
        }
      }
    }
    if (toolEls.swapBtn) {
      toolEls.swapBtn.hidden = clientIsMac
      toolEls.swapBtn.classList.toggle('on', swapCmdCtrl)
      toolEls.swapBtn.dataset.mode = swapCmdCtrl ? 'mac' : 'pc'
      toolEls.swapBtn.setAttribute('aria-pressed', String(swapCmdCtrl))
      toolEls.swapBtn.setAttribute(
        'aria-label',
        swapCmdCtrl ? 'Mac keyboard mode (⌘ stays ⌘, ⌃ stays ⌃)' : 'Swap ⌘ and ⌃ (PC keyboard mode)',
      )
      toolEls.swapBtn.innerHTML = renderSwapBtnContent(swapCmdCtrl)
      toolEls.swapBtn.title = swapCmdCtrl
        ? 'Mac keyboard mode ON (⌘ stays ⌘, ⌃ stays ⌃) — click for PC mode'
        : 'Swap ⌘/⌃ for Mac-mode Bluetooth keyboard (click to keep ⌘ as ⌘)'
    }
    if (toolEls.plockBtn) {
      const showPlock =
        isPointerLockSupported() && (!isTouchPosture() || anyFineMq.matches || lastPointerType === 'mouse' || window.innerWidth >= 760)
      const locked = isPointerLocked()
      toolEls.plockBtn.hidden = !showPlock
      toolEls.plockBtn.classList.toggle('on', locked)
      toolEls.plockBtn.setAttribute('aria-pressed', String(locked))
      toolEls.plockBtn.title = locked
        ? 'Cursor captured (Pointer Lock) — press Esc to release'
        : 'Capture cursor (Pointer Lock) — keeps MagicOS/OS edges from stealing the mouse'
    }
    if (toolEls.holdBtn) {
      toolEls.holdBtn.classList.toggle('on', holdBarOpen)
      toolEls.holdBtn.setAttribute('aria-pressed', String(holdBarOpen))
    }
    if (toolEls.statsBtn) {
      toolEls.statsBtn.classList.toggle('on', showStatsHud)
      toolEls.statsBtn.setAttribute('aria-pressed', String(showStatsHud))
    }
    syncToolsClearance()
  }

  function setUiOpen(open) {
    uiOpen = Boolean(open)
    document.body.classList.toggle('reflex-ui-open', uiOpen)
    if (uiOpen) syncTopBarState()
    else focusVoxlInput()
  }

  function applyFullscreenState(fs) {
    const entering = fs && !isFullscreen
    isFullscreen = Boolean(fs)
    document.body.classList.toggle('reflex-fs-clean', isFullscreen)
    if (entering) {
      setUiOpen(false)
      ensureTrackpadOn()
      // Lock ALL keys (no array filter) so Cmd+Shift+Space (Homerow), Cmd+Tab, Esc, etc. pass through.
      if (navigator.keyboard && typeof navigator.keyboard.lock === 'function') {
        navigator.keyboard
          .lock()
          .then(() => {
            keysLocked = true
            syncTopBarState()
          })
          .catch(() => {
            keysLocked = false
          })
      }
      // On Android / MagicOS Desktop Mode, auto-capture the cursor via Pointer Lock so OS
      // top-bar / taskbar / edge gestures don't hijack macOS edges; fall back to first canvas click
      // if Android's fullscreen window-focus transition rejects the immediate request.
      if (shouldAutoLockInFullscreen() && !isPointerLocked()) {
        pointerLockArmNextClick = true
        requestSurfacePointerLock(false)
      }
    } else if (!isFullscreen) {
      setUiOpen(false)
      exitSurfacePointerLock()
      try {
        navigator.keyboard?.unlock?.()
      } catch {}
      keysLocked = false
    }
    syncTopBarState()
  }

  // ---------- Camera Passthrough Publisher (Phone / Mac -> Reflex Camera CMIOExtension) ----------
  const camAvailable = Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function')
  const CAM_STORE_KEY = 'reflex.camDeviceId'
  const VIRTUAL_CAM_RE = /\b(obs\s*virtual|virtual\s*cam|reflex\s*camera|camo\b|snap\s*camera|mmhmm|ndi|desk\s*view|epoccam|iriun|manycam|ecamm|loom)\b/i
  const REAL_CAM_RE = /\b(facetime|built-?in|integrated|isight|macbook|studio\s*display|pro\s*display|continuity|iphone|ipad|logitech|brio|c920|c922|elgato|sony|canon|insta360|razer|webcam|hd\s*camera|usb)\b/i
  const REFLEX_CAM_RE = /\breflex\s*camera\b/i

  function rankCameraDevice(dev) {
    const label = String(dev?.label || '')
    if (REFLEX_CAM_RE.test(label)) return -100
    if (VIRTUAL_CAM_RE.test(label)) return -10
    if (REAL_CAM_RE.test(label)) return 100
    return label ? 50 : 0
  }

  function pickPreferredCamera(devs, savedId) {
    if (!Array.isArray(devs) || !devs.length) return null
    if (savedId) {
      const saved = devs.find((d) => d.deviceId === savedId)
      if (saved && !REFLEX_CAM_RE.test(saved.label || '')) return saved
    }
    const sorted = [...devs].sort((a, b) => rankCameraDevice(b) - rankCameraDevice(a))
    return sorted[0] || null
  }

  let savedCamDeviceId = ''
  try {
    savedCamDeviceId = localStorage.getItem(CAM_STORE_KEY) || ''
  } catch {}

  const camState = {
    active: false,
    starting: false,
    facingMode: 'user',
    deviceId: savedCamDeviceId,
    label: '',
    devices: [],
    canFlip: false,
    sinkReady: true,
    ws: null,
    stream: null,
    video: null,
    encoder: null,
    encW: 0,
    encH: 0,
    frameIdx: 0,
    reader: null,
    pumpTimer: 0,
    jpegBusy: false,
    useJpeg: false,
    canvas: null,
    ctx: null,
    startAt: 0,
  }

  let camToastEl = null
  let camToastTimer = 0
  function showCamToast(msg, ms = 3200) {
    if (!camToastEl) {
      camToastEl = document.createElement('div')
      camToastEl.id = 'rx-cam-toast'
      camToastEl.className = 'rx-ov'
      document.body.appendChild(camToastEl)
    }
    camToastEl.textContent = msg
    camToastEl.classList.add('show')
    clearTimeout(camToastTimer)
    camToastTimer = setTimeout(() => camToastEl?.classList.remove('show'), ms)
  }

  function camWsUrl() {
    const u = new URL('cam', location.href)
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
    return u.toString()
  }

  function sendCamPacket(kind, payload) {
    const ws = camState.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (kind === 2 && ws.bufferedAmount > 512 * 1024) return
    const ts = (Math.max(0, Math.round(performance.now() - camState.startAt)) >>> 0)
    const out = new Uint8Array(5 + payload.byteLength)
    out[0] = kind
    out[1] = (ts >>> 24) & 0xff
    out[2] = (ts >>> 16) & 0xff
    out[3] = (ts >>> 8) & 0xff
    out[4] = ts & 0xff
    out.set(payload, 5)
    try {
      ws.send(out)
    } catch {}
  }

  function closeCamEncoder() {
    if (camState.reader) {
      try {
        camState.reader.cancel()
      } catch {}
      camState.reader = null
    }
    if (camState.pumpTimer) {
      clearInterval(camState.pumpTimer)
      camState.pumpTimer = 0
    }
    if (camState.encoder) {
      try {
        if (camState.encoder.state !== 'closed') camState.encoder.close()
      } catch {}
      camState.encoder = null
    }
    camState.encW = 0
    camState.encH = 0
    camState.frameIdx = 0
    camState.jpegBusy = false
  }

  function stopCamera(silent) {
    const wasActive = camState.active || camState.starting
    camState.active = false
    camState.starting = false
    closeCamEncoder()
    if (camState.stream) {
      for (const t of camState.stream.getTracks()) {
        try {
          t.stop()
        } catch {}
      }
      camState.stream = null
    }
    if (camState.video) {
      try {
        camState.video.pause()
        camState.video.srcObject = null
        camState.video.remove()
      } catch {}
      camState.video = null
    }
    if (camState.ws) {
      const ws = camState.ws
      camState.ws = null
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"stop"}')
      } catch {}
      try {
        ws.close()
      } catch {}
    }
    if (wasActive && !silent) {
      syncTopBarState()
      notifyCamCaps()
    }
  }

  function notifyCamCaps() {
    if (inIframe) {
      const tools = document.getElementById('tools')
      const micBtn = document.getElementById('mic-btn')
      const tpBtn = document.getElementById('tp-btn')
      window.parent.postMessage(
        {
          type: 'reflex:caps',
          micAvailable: Boolean(tools?.classList.contains('mic')),
          micOn: Boolean(micBtn?.classList.contains('on')),
          camAvailable,
          camOn: camState.active,
          camStarting: camState.starting,
          camCanFlip: camState.canFlip,
          trackpadOn: Boolean(tpBtn?.classList.contains('on')),
          holdBarOpen,
        },
        location.origin,
      )
    }
  }

  async function ensureVideoEncoder(rawW, rawH) {
    let w = Math.max(160, rawW | 0)
    let h = Math.max(120, rawH | 0)
    const scale = Math.min(1, 1280 / Math.max(w, h))
    w = Math.max(160, Math.round(w * scale) & ~1)
    h = Math.max(120, Math.round(h * scale) & ~1)
    if (camState.encoder && camState.encoder.state === 'configured' && camState.encW === w && camState.encH === h) {
      return true
    }
    if (camState.encoder) {
      try {
        if (camState.encoder.state !== 'closed') camState.encoder.close()
      } catch {}
      camState.encoder = null
    }
    if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return false
    const cfg = {
      codec: 'avc1.42001f',
      width: w,
      height: h,
      bitrate: 2_000_000,
      framerate: 30,
      latencyMode: 'realtime',
      avc: {format: 'annexb'},
    }
    try {
      const sup = await VideoEncoder.isConfigSupported(cfg)
      if (!sup?.supported) return false
    } catch {
      return false
    }
    const enc = new VideoEncoder({
      output: (chunk) => {
        if (!camState.active) return
        const buf = new Uint8Array(chunk.byteLength)
        chunk.copyTo(buf)
        sendCamPacket(chunk.type === 'key' ? 1 : 2, buf)
      },
      error: () => {
        // Fall back to JPEG capture if hardware encoder errors mid-stream.
        if (camState.active && !camState.useJpeg) {
          camState.useJpeg = true
          startJpegPump()
        }
      },
    })
    enc.configure(cfg)
    camState.encoder = enc
    camState.encW = w
    camState.encH = h
    camState.frameIdx = 0
    if (camState.ws?.readyState === WebSocket.OPEN) {
      camState.ws.send(JSON.stringify({type: 'start', codec: 'h264', width: w, height: h, fps: 30}))
    }
    return true
  }

  function startJpegPump() {
    closeCamEncoder()
    const video = camState.video
    if (!video || !camState.active) return
    if (!camState.canvas) {
      camState.canvas = document.createElement('canvas')
      camState.ctx = camState.canvas.getContext('2d')
    }
    if (camState.ws?.readyState === WebSocket.OPEN) {
      camState.ws.send(JSON.stringify({type: 'start', codec: 'jpeg', width: 960, height: 540, fps: 20}))
    }
    camState.pumpTimer = setInterval(() => {
      if (!camState.active || camState.jpegBusy || !camState.video || camState.video.readyState < 2) return
      const vw = camState.video.videoWidth || 1280
      const vh = camState.video.videoHeight || 720
      const scale = Math.min(1, 960 / Math.max(vw, vh))
      const cw = Math.max(160, Math.round(vw * scale) & ~1)
      const ch = Math.max(120, Math.round(vh * scale) & ~1)
      if (camState.canvas.width !== cw || camState.canvas.height !== ch) {
        camState.canvas.width = cw
        camState.canvas.height = ch
      }
      camState.ctx.drawImage(camState.video, 0, 0, cw, ch)
      camState.jpegBusy = true
      camState.canvas.toBlob(
        (blob) => {
          if (!blob || !camState.active) {
            camState.jpegBusy = false
            return
          }
          blob
            .arrayBuffer()
            .then((ab) => {
              sendCamPacket(3, new Uint8Array(ab))
            })
            .catch(() => {})
            .finally(() => {
              camState.jpegBusy = false
            })
        },
        'image/jpeg',
        0.72,
      )
    }, 50)
  }

  async function startTrackCapture(track) {
    closeCamEncoder()
    const settings = track.getSettings ? track.getSettings() : {}
    const initW = settings.width || 1280
    const initH = settings.height || 720
    const canH264 = !camState.useJpeg && (await ensureVideoEncoder(initW, initH))
    if (!camState.active) return

    if (canH264 && typeof MediaStreamTrackProcessor !== 'undefined') {
      const proc = new MediaStreamTrackProcessor({track})
      const reader = proc.readable.getReader()
      camState.reader = reader
      ;(async () => {
        try {
          while (camState.active && camState.reader === reader) {
            const {value: frame, done} = await reader.read()
            if (done || !frame) break
            try {
              if (camState.encoder && camState.encoder.encodeQueueSize <= 2) {
                const fw = frame.displayWidth || frame.codedWidth || initW
                const fh = frame.displayHeight || frame.codedHeight || initH
                await ensureVideoEncoder(fw, fh)
                if (camState.encoder && camState.encoder.state === 'configured') {
                  const keyFrame = camState.frameIdx % 60 === 0
                  camState.frameIdx++
                  camState.encoder.encode(frame, {keyFrame})
                }
              }
            } finally {
              try {
                frame.close()
              } catch {}
            }
          }
        } catch {}
      })()
      return
    }

    // Safari / WKWebView / Firefox path: drive via hidden muted <video>
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.autoplay = true
    video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:0'
    video.srcObject = camState.stream
    document.body.appendChild(video)
    camState.video = video
    await video.play().catch(() => {})
    if (!camState.active) return

    if (!canH264) {
      startJpegPump()
      return
    }

    camState.pumpTimer = setInterval(() => {
      if (!camState.active || !camState.video || camState.video.readyState < 2) return
      if (!camState.encoder || camState.encoder.state !== 'configured' || camState.encoder.encodeQueueSize > 2) return
      try {
        const vf = new VideoFrame(camState.video, {timestamp: Math.round(performance.now() * 1000)})
        const keyFrame = camState.frameIdx % 60 === 0
        camState.frameIdx++
        camState.encoder.encode(vf, {keyFrame})
        vf.close()
      } catch {}
    }, 33)
  }

  async function listVideoInputs() {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return []
      const devs = await navigator.mediaDevices.enumerateDevices()
      const vids = devs.filter((d) => d.kind === 'videoinput')
      const nonReflex = vids.filter((d) => !REFLEX_CAM_RE.test(d.label || ''))
      return nonReflex.length ? nonReflex : vids
    } catch {
      return []
    }
  }

  async function openCameraStream(opts = {}) {
    const base = {
      width: {ideal: 1280},
      height: {ideal: 720},
      frameRate: {ideal: 30},
    }
    if (opts.deviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: {...base, deviceId: {exact: opts.deviceId}},
          audio: false,
        })
      } catch {
        // Selected device disappeared or is busy; fall back cleanly below.
      }
    }
    return navigator.mediaDevices.getUserMedia({
      video: {...base, facingMode: {ideal: opts.facingMode || camState.facingMode}},
      audio: false,
    })
  }

  async function startCamera(opts) {
    if (!camAvailable) {
      showCamToast('Camera requires HTTPS (open via Tailscale HTTPS)')
      return
    }
    if (camState.starting) return
    camState.starting = true
    const req = typeof opts === 'string' ? {facingMode: opts} : opts || {}
    if (req.facingMode) camState.facingMode = req.facingMode
    syncTopBarState()
    notifyCamCaps()

    try {
      // On desktop (macOS/Windows/Linux), Chromium ignores facingMode and defaults to
      // device index 0 (often OBS Virtual Camera!). Prefer a real hardware webcam
      // (FaceTime HD Camera, USB webcam, etc.) unless the user explicitly picked another.
      let targetDeviceId = req.deviceId || ''
      const explicitChoice = Boolean(req.explicit && req.deviceId)
      if (!targetDeviceId && !isTouchPosture()) {
        const preDevs = await listVideoInputs()
        const hasLabels = preDevs.some((d) => Boolean(d.label))
        if (hasLabels) {
          const best = pickPreferredCamera(preDevs, savedCamDeviceId)
          if (best?.deviceId) targetDeviceId = best.deviceId
        }
      }

      let stream = await openCameraStream({deviceId: targetDeviceId, facingMode: camState.facingMode})
      let track = stream.getVideoTracks()[0]
      if (!track) throw new Error('No camera track available')

      // Refresh full labeled device list now that camera permission is granted.
      const devs = await listVideoInputs()
      camState.devices = devs
      camState.canFlip = devs.length > 1 || isTouchPosture()

      // If labels weren't visible pre-permission and Chromium picked a virtual camera
      // (e.g. OBS Virtual Camera) while a real hardware camera exists, swap immediately!
      if (!explicitChoice && !isTouchPosture() && devs.length > 1) {
        const curId = track.getSettings?.().deviceId || ''
        const curDev = devs.find((d) => d.deviceId === curId) || {deviceId: curId, label: track.label || ''}
        const best = pickPreferredCamera(devs, savedCamDeviceId)
        if (best && best.deviceId && best.deviceId !== curId && rankCameraDevice(best) > rankCameraDevice(curDev)) {
          for (const t of stream.getTracks()) {
            try {
              t.stop()
            } catch {}
          }
          stream = await openCameraStream({deviceId: best.deviceId, facingMode: camState.facingMode})
          track = stream.getVideoTracks()[0] || track
        }
      }

      const activeId = track.getSettings?.().deviceId || targetDeviceId || ''
      camState.deviceId = activeId
      camState.label = track.label || devs.find((d) => d.deviceId === activeId)?.label || ''
      if (explicitChoice && activeId) {
        savedCamDeviceId = activeId
        try {
          localStorage.setItem(CAM_STORE_KEY, activeId)
        } catch {}
      }

      // Replace old tracks if switching camera without dropping WebSocket
      const prevStream = camState.stream
      camState.stream = stream
      if (prevStream) {
        for (const t of prevStream.getTracks()) {
          try {
            t.stop()
          } catch {}
        }
      }
      if (camState.video) {
        try {
          camState.video.pause()
          camState.video.srcObject = null
          camState.video.remove()
        } catch {}
        camState.video = null
      }

      camState.startAt = performance.now()

      if (!camState.ws || camState.ws.readyState > WebSocket.OPEN) {
        const ws = new WebSocket(camWsUrl())
        ws.binaryType = 'arraybuffer'
        camState.ws = ws
        await new Promise((resolve, reject) => {
          const to = setTimeout(() => reject(new Error('Camera relay timed out')), 6000)
          ws.addEventListener(
            'open',
            () => {
              clearTimeout(to)
              resolve()
            },
            {once: true},
          )
          ws.addEventListener(
            'error',
            () => {
              clearTimeout(to)
              reject(new Error('Camera relay connection failed'))
            },
            {once: true},
          )
        })
        ws.addEventListener('message', (ev) => {
          if (typeof ev.data !== 'string') return
          try {
            const msg = JSON.parse(ev.data)
            if (msg.type === 'status') {
              const prevReady = camState.sinkReady
              camState.sinkReady = Boolean(msg.ready)
              if (camState.active && !msg.ready && prevReady) {
                showCamToast('Enable Reflex Camera in Reflex Settings on this Mac', 4500)
              } else if (camState.active && msg.ready && !prevReady) {
                showCamToast('Reflex Camera live', 2200)
              }
            }
          } catch {}
        })
        ws.addEventListener('close', () => {
          if (camState.ws === ws) stopCamera(false)
        })
      }

      camState.active = true
      camState.starting = false
      await startTrackCapture(track)
      track.addEventListener('ended', () => {
        if (camState.stream === stream) stopCamera(false)
      })
      if (camState.label) {
        showCamToast(`Camera: ${camState.label}`, 2200)
      }
      syncTopBarState()
      notifyCamCaps()
    } catch (err) {
      stopCamera(true)
      syncTopBarState()
      notifyCamCaps()
      showCamToast(err?.message || 'Could not start camera')
    }
  }

  function toggleCamera() {
    if (camState.active || camState.starting) stopCamera(false)
    else void startCamera({facingMode: camState.facingMode})
  }

  function flipCamera() {
    if (!camState.active) return
    if (!isTouchPosture() && camState.devices.length > 1) {
      const idx = camState.devices.findIndex((d) => d.deviceId === camState.deviceId)
      const nextDev = camState.devices[(idx + 1) % camState.devices.length]
      if (nextDev?.deviceId) {
        void startCamera({deviceId: nextDev.deviceId, explicit: true})
        return
      }
    }
    const next = camState.facingMode === 'user' ? 'environment' : 'user'
    void startCamera({facingMode: next})
  }

  function selectCamera(deviceId) {
    if (!deviceId || deviceId === camState.deviceId) return
    void startCamera({deviceId, explicit: true})
  }

  window.addEventListener('pagehide', () => stopCamera(true))
  window.addEventListener('beforeunload', () => stopCamera(true))

  function mountToolsExtras() {
    const tools = document.getElementById('tools')
    if (!tools) return
    const fsBtn = document.getElementById('fs-btn')
    const filesBtn = document.getElementById('files-btn')
    const insertTool = (el) => {
      if (fsBtn && typeof tools.insertBefore === 'function' && fsBtn.parentNode === tools) {
        tools.insertBefore(el, fsBtn)
      } else {
        tools.appendChild(el)
      }
    }
    // Place camera controls immediately next to the microphone button (before #files-btn).
    const insertCameraTool = (el) => {
      if (filesBtn && typeof tools.insertBefore === 'function' && filesBtn.parentNode === tools) {
        tools.insertBefore(el, filesBtn)
      } else {
        insertTool(el)
      }
    }

    const camBtn = document.createElement('button')
    camBtn.id = 'rx-cam-btn'
    camBtn.type = 'button'
    camBtn.className = 'ib rx-ib-cam'
    camBtn.dataset.rx = 'cam'
    camBtn.setAttribute('aria-label', 'Camera')
    camBtn.title = 'Stream your camera to Reflex Camera on this Mac'
    camBtn.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none"><path d="M15 8.5V7C15 5.89543 14.1046 5 13 5H5C3.89543 5 3 5.89543 3 7V17C3 18.1046 3.89543 19 5 19H13C14.1046 19 15 18.1046 15 17V15.5L21 18.5V5.5L15 8.5Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    camBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleCamera()
    })
    insertCameraTool(camBtn)
    toolEls.camBtn = camBtn

    const camSelect = document.createElement('select')
    camSelect.id = 'rx-cam-select'
    camSelect.className = 'rx-tool-select'
    camSelect.dataset.rx = 'cam-select'
    camSelect.hidden = true
    camSelect.setAttribute('aria-label', 'Select camera')
    camSelect.title = 'Choose which camera to stream'
    camSelect.addEventListener('focus', () => tools.classList.add('menu-open'))
    camSelect.addEventListener('blur', () => tools.classList.remove('menu-open'))
    camSelect.addEventListener('change', (e) => {
      e.stopPropagation()
      tools.classList.remove('menu-open')
      if (camSelect.value) selectCamera(camSelect.value)
    })
    insertCameraTool(camSelect)
    toolEls.camSelect = camSelect

    const camFlipBtn = document.createElement('button')
    camFlipBtn.id = 'rx-cam-flip'
    camFlipBtn.type = 'button'
    camFlipBtn.className = 'ib'
    camFlipBtn.dataset.rx = 'cam-flip'
    camFlipBtn.hidden = true
    camFlipBtn.setAttribute('aria-label', 'Switch camera')
    camFlipBtn.title = 'Switch camera'
    camFlipBtn.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none"><path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5V9H8M4 13A8.1 8.1 0 0 0 19.5 15M20 19V15H16" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    camFlipBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      flipCamera()
    })
    insertCameraTool(camFlipBtn)
    toolEls.camFlipBtn = camFlipBtn

    const swapBtn = document.createElement('button')
    swapBtn.id = 'rx-swap-btn'
    swapBtn.type = 'button'
    swapBtn.className = 'ib rx-ib-swap'
    swapBtn.dataset.rx = 'swap-mod'
    swapBtn.setAttribute('aria-label', 'Mac keyboard mode')
    swapBtn.innerHTML = renderSwapBtnContent(swapCmdCtrl)
    swapBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleSwapCmdCtrl()
    })
    insertTool(swapBtn)
    toolEls.swapBtn = swapBtn

    const plockBtn = document.createElement('button')
    plockBtn.id = 'rx-plock-btn'
    plockBtn.type = 'button'
    plockBtn.className = 'ib rx-ib-plock'
    plockBtn.dataset.rx = 'plock'
    plockBtn.hidden = true
    plockBtn.setAttribute('aria-label', 'Capture cursor')
    plockBtn.title = 'Capture cursor (Pointer Lock) — keeps MagicOS/OS edges from stealing the mouse'
    plockBtn.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none"><path d="M4 8V6C4 4.89543 4.89543 4 6 4H8M16 4H18C19.1046 4 20 4.89543 20 6V8M20 16V18C20 19.1046 19.1046 20 18 20H16M8 20H6C4.89543 20 4 19.1046 4 18V16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M9.5 8.5L16.5 12L13 13.2L11.8 16.5L9.5 8.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`
    plockBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      togglePointerLock()
    })
    insertTool(plockBtn)
    toolEls.plockBtn = plockBtn

    const holdBtn = document.createElement('button')
    holdBtn.id = 'rx-hold-btn'
    holdBtn.type = 'button'
    holdBtn.className = 'ib rx-ib-hold'
    holdBtn.dataset.rx = 'hold'
    holdBtn.setAttribute('aria-label', 'Hold keys bar')
    holdBtn.title = 'Hold Keys bar (Homerow, modifiers, arrows)'
    holdBtn.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none"><path d="M18 3A3 3 0 0 0 15 6V18A3 3 0 0 0 18 21A3 3 0 0 0 21 18A3 3 0 0 0 18 15H6A3 3 0 0 0 3 18A3 3 0 0 0 6 21A3 3 0 0 0 9 18V6A3 3 0 0 0 6 3A3 3 0 0 0 3 6A3 3 0 0 0 6 9H18A3 3 0 0 0 21 6A3 3 0 0 0 18 3Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    holdBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      setHoldBar(!holdBarOpen)
    })
    insertTool(holdBtn)
    toolEls.holdBtn = holdBtn

    const statsBtn = document.createElement('button')
    statsBtn.id = 'rx-stats-btn'
    statsBtn.type = 'button'
    statsBtn.className = 'ib rx-ib-stats'
    statsBtn.dataset.rx = 'stats'
    statsBtn.setAttribute('aria-label', 'Live stats overlay')
    statsBtn.title = 'Toggle live stream stats HUD (fps, Mbps, codec, latency)'
    statsBtn.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none"><path d="M3 12H7L10 5L14 19L17 12H21" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    statsBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleStatsHud()
    })
    insertTool(statsBtn)
    toolEls.statsBtn = statsBtn
    renderStatsHud()

    if (nativeHost) {
      const browserBtn = document.createElement('button')
      browserBtn.type = 'button'
      browserBtn.className = 'ib'
      browserBtn.dataset.rx = 'browser'
      browserBtn.title = 'Open in browser'
      browserBtn.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none"><path d="M14 5H19V10M19 5L10 14M17 14V18C17 18.5523 16.5523 19 16 19H6C5.44772 19 5 18.5523 5 18V8C5 7.44772 5.44772 7 6 7H10" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
      browserBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        window.webkit.messageHandlers.reflexNative.postMessage({action: 'openBrowser'})
      })
      insertTool(browserBtn)

      const closeBtn = document.createElement('button')
      closeBtn.type = 'button'
      closeBtn.className = 'ib'
      closeBtn.dataset.rx = 'back'
      closeBtn.title = 'Close'
      closeBtn.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        window.webkit.messageHandlers.reflexNative.postMessage({action: 'close'})
      })
      insertTool(closeBtn)
    }

    // Keep focus on #surface (or #kbd) when clicking toolbar buttons with a mouse;
    // allow <select> to open normally and never block touch clicks.
    tools.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
      const tag = (e.target?.tagName || '').toUpperCase()
      if (e.pointerType !== 'touch' && tag !== 'SELECT' && tag !== 'OPTION') e.preventDefault()
    })

    // On non-fullscreen desktop, keep #tools visible while hovered so wider controls don't auto-fade mid-click.
    let toolsHoverTimer = 0
    let toolsHovered = false
    const showCornerTools = (ms = 2200) => {
      if (isFullscreen || tools.classList.contains('touch')) return
      tools.classList.add('show')
      clearTimeout(toolsHoverTimer)
      if (ms > 0) {
        toolsHoverTimer = setTimeout(() => {
          if (!toolsHovered && !tools.classList.contains('menu-open') && !tools.classList.contains('touch')) {
            tools.classList.remove('show')
          }
        }, ms)
      }
    }
    tools.addEventListener('pointerenter', () => {
      toolsHovered = true
      clearTimeout(toolsHoverTimer)
      if (!isFullscreen) tools.classList.add('show')
    })
    tools.addEventListener('pointerleave', () => {
      toolsHovered = false
      showCornerTools(1200)
    })
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerType === 'touch' || isFullscreen || tools.classList.contains('touch')) return
        if (e.clientY < 56 && e.clientX > window.innerWidth - 360) showCornerTools(2400)
      },
      {capture: true, passive: true},
    )

    if (fsBtn && typeof fsBtn.addEventListener === 'function') {
      // Request Pointer Lock synchronously inside the #fs-btn click gesture (after voxl's
      // requestFullscreen handler) so Chromium's transient user activation is guaranteed intact.
      fsBtn.addEventListener('click', () => {
        if (!document.fullscreenElement && shouldAutoLockInFullscreen()) {
          pointerLockArmNextClick = true
          requestSurfacePointerLock(false)
        }
      })
    }

    syncTopBarState()
    if (!isFullscreen && !tools.classList.contains('touch')) {
      showCornerTools(2800)
    }
  }

  if (!inIframe) {
    mountToolsExtras()
    syncPostureClasses()

    window.__reflexNativeFullscreen = (fs, captured) => {
      keysLocked = Boolean(fs && captured)
      applyFullscreenState(Boolean(fs))
      if (fs && captured) {
        keysLocked = true
        syncTopBarState()
      }
    }
    window.__reflexNativeKey = (type, key, code, mods) => {
      const surface = document.getElementById('surface') || document.getElementById('kbd')
      if (!surface) return
      const ev = new KeyboardEvent(type, {
        key,
        code,
        bubbles: true,
        cancelable: true,
        metaKey: Boolean(mods?.meta),
        ctrlKey: Boolean(mods?.ctrl),
        altKey: Boolean(mods?.alt),
        shiftKey: Boolean(mods?.shift),
        repeat: Boolean(mods?.repeat),
      })
      surface.dispatchEvent(ev)
    }

    document.addEventListener('fullscreenchange', () => {
      applyFullscreenState(Boolean(document.fullscreenElement))
      syncPostureClasses()
    })
  } else {
    // Embedded inside Reflex's #desktopViewer iframe: parent owns chrome; relay hover/actions.
    window.addEventListener('message', (ev) => {
      if (ev.origin !== location.origin) return
      const msg = ev.data
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'reflex:fs') applyFullscreenState(Boolean(msg.fs))
      else if (msg.type === 'reflex:ui') setUiOpen(Boolean(msg.open))
      else if (msg.type === 'reflex:holdbar') setHoldBar(Boolean(msg.open))
      else if (msg.type === 'reflex:click-mic') {
        document.getElementById('mic-btn')?.click()
        setTimeout(notifyParentCapabilities, 150)
      } else if (msg.type === 'reflex:click-cam') {
        toggleCamera()
      } else if (msg.type === 'reflex:click-cam-flip') {
        flipCamera()
      } else if (msg.type === 'reflex:click-tp') {
        document.getElementById('tp-btn')?.click()
        setTimeout(notifyParentCapabilities, 80)
      }
    })

    let lastHot = false
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerType === 'touch') return
        const hot = e.clientY <= 18 && Math.abs(e.clientX - window.innerWidth / 2) <= 170
        if (hot !== lastHot) {
          lastHot = hot
          window.parent.postMessage({type: 'reflex:top-hover', active: hot}, location.origin)
        }
      },
      {capture: true, passive: true},
    )

    function notifyParentCapabilities() {
      notifyCamCaps()
    }
    setInterval(notifyParentCapabilities, 1500)
  }

  // Mobile touch tap helper: open soft keyboard ONLY when tapping an I-beam cursor
  // in handheld mode with no recent physical keyboard (and never interfere with Back/edge gestures).
  let tapStart = null
  const activeTouches = new Set()
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch') return
      activeTouches.add(e.pointerId)
      const onSurface = e.target?.id === 'surface' || Boolean(e.target?.closest?.('#surface'))
      if (activeTouches.size === 1 && onSurface) {
        tapStart = {id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now()}
      } else {
        tapStart = null
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointermove',
    (e) => {
      if (tapStart && e.pointerId === tapStart.id) {
        if (Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) > 12) tapStart = null
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointerup',
    (e) => {
      if (e.pointerType !== 'touch') return
      if (tapStart && e.pointerId === tapStart.id && activeTouches.size === 1 && isTouchPosture()) {
        const dt = performance.now() - tapStart.at
        const dist = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y)
        tapStart = null
        if (dt < 300 && dist <= 12 && !manualSoftKbd) {
          const recentPhysical = lastPhysicalKeyAt > 0 && performance.now() - lastPhysicalKeyAt < 60000
          setTouchSoftKeyboard(cursorIsText && !recentPhysical, false)
        }
      } else if (tapStart && e.pointerId === tapStart.id) {
        tapStart = null
      }
      activeTouches.delete(e.pointerId)
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointercancel',
    (e) => {
      activeTouches.delete(e.pointerId)
      if (tapStart && tapStart.id === e.pointerId) tapStart = null
    },
    {capture: true, passive: true},
  )

  // ---------- Dynamic Honor Magic / Android Desktop Mode Adaptation ----------
  function syncPostureTools(pointerType) {
    if (pointerType === 'mouse' || pointerType === 'touch') lastPointerType = pointerType
    syncPostureClasses()
    const tools = document.getElementById('tools')
    const kbd = document.getElementById('kbd')
    const desktopLike = isDesktopPosture(pointerType)
    if (tools) {
      if (desktopLike) {
        tools.classList.remove('touch')
      } else if (coarseMq.matches) {
        tools.classList.add('touch')
        if (isFullscreen) ensureTrackpadOn()
      }
    }
    if (kbd) {
      // NEVER unlock #kbd on mobile OSes (including Android Desktop Mode!) unless the
      // user explicitly opened the virtual keyboard — otherwise clicking in Desktop Mode
      // triggers Android's IME popup and text-input cursor.
      if (isMobileOS || !desktopLike) {
        if (!softKbdWanted) lockMobileKbd(kbd)
      } else {
        kbd.disabled = false
        kbd.readOnly = false
        kbd.removeAttribute('inputmode')
      }
    }
    syncToolsClearance()
    syncTopBarState()
  }
  fineMq.addEventListener?.('change', () => syncPostureTools())
  anyFineMq.addEventListener?.('change', () => syncPostureTools())
  window.addEventListener('resize', () => syncPostureTools())
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (synthesizedPointerEvents.has(e)) return
      if (e.pointerType === 'mouse' || e.pointerType === 'touch') syncPostureTools(e.pointerType)
      // On mobile OSes (including Android Desktop Mode), voxl's pointerdown calls
      // e.preventDefault() + app.kbd.focus() (which we suppress to stop virtual keyboard popups).
      // Explicitly focus #surface (a plain div with tabindex=0) on mouse clicks so
      // document.activeElement never stays stuck elsewhere and physical keyboards type reliably.
      if ((isMobileOS || isTouchPosture()) && e.pointerType !== 'touch' && !softKbdWanted) {
        const surface = document.getElementById('surface')
        const onDesk =
          e.target === surface ||
          e.target?.closest?.('#surface') ||
          e.target === document.body ||
          e.target?.id === 'pad'
        if (surface && onDesk) {
          try {
            surface.focus({preventScroll: true})
          } catch {}
        }
      }
    },
    {capture: true, passive: true},
  )

  // Initial sync once voxl finishes setting up #tools, #pointer, and #kbd
  installMobileKeyboardGuard()
  installExternalKeyboardBridge()
  installPointerLockBridge()
  syncCursorWatcher()
  syncPostureClasses()
  setTimeout(() => {
    syncPostureTools()
    focusVoxlInput()
    if (document.fullscreenElement) applyFullscreenState(true)
    else if (coarseMq.matches) ensureTrackpadOn()
  }, 200)
})()
