// Reflex overlay injected into /desktop/<machine>/ (voxl).
//
// Responsibilities:
// 1. Clean fullscreen mode: hides all Reflex chrome and voxl's floating/bottom-right
//    buttons (#tools), automatically enables trackpad mode on touch, and locks
//    all keyboard shortcuts (including Cmd+Shift+Space for Homerow) via Keyboard Lock.
// 2. Top-center hover reveal (and top-center swipe-down / 3-finger tap on touch):
//    reveals a compact "Reflex Controls ▾" pill; clicking it expands the full
//    controls bar and unhides voxl's tools (displays, files, mic, trackpad, etc.).
// 3. Hold-and-release key bar: dispatches real discrete keydown on pointerdown
//    and keyup on pointerup into voxl for Homerow (⌘⇧Space), modifiers, and arrows.
// 4. Honor Magic / Android Desktop Mode adaptation: dynamically switches between
//    handheld touch and fine-pointer desktop chrome without reloading.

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
  const coarseMq = window.matchMedia('(pointer: coarse)')
  let lastPointerType = ''
  function isDesktopPosture(pointerType) {
    const pt = pointerType || lastPointerType
    return (fineMq.matches || pt === 'mouse') && window.innerWidth >= 760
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

  // Inject crisp, gradient-free macOS matte styles.
  const style = document.createElement('style')
  style.textContent = `
    :root {
      --rx-top: max(10px, env(safe-area-inset-top, 0px));
      --rx-bottom: max(16px, calc(env(safe-area-inset-bottom, 0px) + 10px));
    }
    /* Clear macOS fullscreen menu bar / Chrome exit toast */
    body.reflex-fs-clean {
      --rx-top: max(46px, calc(env(safe-area-inset-top, 0px) + 36px));
    }
    /* Clear Android Desktop Mode window titlebar & fullscreen-exit overlay (44-52px) */
    body.reflex-android.reflex-fs-clean {
      --rx-top: max(62px, calc(env(safe-area-inset-top, 0px) + 56px));
    }
    /* Clear mobile phone status bar & punch-hole camera cutout even when safe-area reports 0px */
    body.reflex-touch {
      --rx-top: max(54px, calc(env(safe-area-inset-top, 0px) + 16px));
    }
    /* Never leak browser text-selection cursor or text highlight on the remote desktop canvas */
    html, body, #surface, #pad, #screen {
      user-select: none !important;
      -webkit-user-select: none !important;
    }
    #kbd {
      cursor: default !important;
      caret-color: transparent !important;
    }
    body.reflex-fs-clean:not(.reflex-ui-open) #tools {
      opacity: 0 !important;
      pointer-events: none !important;
    }
    body.reflex-ui-open #tools {
      opacity: 1 !important;
      pointer-events: auto !important;
    }
    /* Keep voxl #tools cleanly below Reflex bar (or safe top when bar is bottom-docked) */
    body.reflex-ui-open:not(.reflex-in-iframe) #tools:not(.touch) {
      top: calc(var(--rx-top) + 46px);
    }
    body.reflex-ui-open.reflex-bar-bottom:not(.reflex-in-iframe) #tools:not(.touch) {
      top: var(--rx-top);
    }
    .rx-ov, .rx-ov * {
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
    }
    #rx-pill {
      position: fixed;
      top: var(--rx-top);
      left: 50%;
      transform: translate(-50%, -84px);
      z-index: 20;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 30px;
      padding: 0 12px 0 8px;
      border-radius: 99px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(22, 22, 24, 0.9);
      color: rgba(242, 242, 245, 0.94);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: -0.01em;
      cursor: pointer;
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      box-shadow: 0 6px 22px rgba(0, 0, 0, 0.42);
      opacity: 0;
      pointer-events: none;
      transition: transform 0.18s cubic-bezier(0.23, 1, 0.32, 1), opacity 0.16s ease;
    }
    body.reflex-bar-bottom #rx-pill {
      top: auto;
      bottom: var(--rx-bottom);
      transform: translate(-50%, 84px);
    }
    #rx-pill.show,
    body.reflex-bar-bottom #rx-pill.show {
      transform: translate(-50%, 0);
      opacity: 1;
      pointer-events: auto;
    }
    #rx-pill img {
      width: 16px;
      height: 16px;
      border-radius: 4px;
      display: block;
    }
    #rx-pill .rx-mic-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #f25f66;
      display: none;
    }
    #rx-pill.mic-live .rx-mic-dot {
      display: inline-block;
    }
    #rx-bar {
      position: fixed;
      top: var(--rx-top);
      left: 50%;
      transform: translateX(-50%);
      z-index: 21;
      max-width: calc(100vw - 16px);
      display: none;
      align-items: center;
      gap: 5px;
      padding: 4px 6px;
      border-radius: 12px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(20, 20, 22, 0.92);
      color: rgba(242, 242, 245, 0.94);
      backdrop-filter: blur(24px);
      -webkit-backdrop-filter: blur(24px);
      box-shadow: 0 12px 34px rgba(0, 0, 0, 0.48);
      overflow-x: auto;
      scrollbar-width: none;
    }
    body.reflex-bar-bottom #rx-bar {
      top: auto;
      bottom: var(--rx-bottom);
    }
    #rx-bar::-webkit-scrollbar { display: none; }
    #rx-bar.open { display: flex; }
    .rx-btn {
      flex: none;
      height: 28px;
      padding: 0 9px;
      border: 0;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.08);
      color: rgba(242, 242, 245, 0.92);
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 0.12s ease;
    }
    .rx-btn:hover { background: rgba(255, 255, 255, 0.14); }
    .rx-btn:active { background: rgba(255, 255, 255, 0.2); }
    .rx-btn.on {
      background: rgba(255, 255, 255, 0.92);
      color: #0e0e10;
    }
    .rx-btn.mic-on {
      background: rgba(242, 95, 102, 0.22);
      color: #ff8c91;
    }
    .rx-btn.cam-on {
      background: rgba(61, 214, 140, 0.2);
      color: #5ee6a5;
    }
    .rx-select {
      flex: none;
      height: 28px;
      max-width: 170px;
      padding: 0 8px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.08);
      color: rgba(242, 242, 245, 0.92);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      outline: none;
    }
    .rx-select:hover { background: rgba(255, 255, 255, 0.14); }
    .rx-select option {
      background: #161618;
      color: #f2f2f5;
    }
    #rx-cam-toast {
      position: fixed;
      top: calc(var(--rx-top) + 46px);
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
    body.reflex-bar-bottom #rx-cam-toast {
      top: auto;
      bottom: calc(var(--rx-bottom) + 48px);
    }
    #rx-cam-toast.show { opacity: 1; }
    .rx-stat {
      flex: none;
      font: 500 11.5px/1 ui-monospace, "SF Mono", Menlo, monospace;
      color: rgba(242, 242, 245, 0.62);
      padding: 0 6px;
      white-space: nowrap;
    }
    .rx-stat.lock {
      color: #3dd68c;
    }
    /* Hold-and-release keyboard bar (for Homerow, modifiers, arrows) */
    #rx-holdbar {
      position: fixed;
      left: 50%;
      bottom: max(12px, env(safe-area-inset-bottom));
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
    body.reflex-bar-bottom.reflex-ui-open #rx-holdbar {
      bottom: calc(var(--rx-bottom) + 48px);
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

  const BAR_POS_KEY = 'reflex-bar-pos'
  let savedBarPos = ''
  try {
    savedBarPos = localStorage.getItem(BAR_POS_KEY) || ''
  } catch {}

  function effectiveBarPos() {
    if (savedBarPos === 'top' || savedBarPos === 'bottom') return savedBarPos
    // Default mobile handheld to bottom (zero status-bar / camera-cutout / notification-shade
    // collision, easy thumb reach). Desktop & Android Desktop Mode use safe-offset top
    // (62px below Android's fullscreen-exit titlebar) unless flipped by the user.
    return isTouchPosture() ? 'bottom' : 'top'
  }

  function syncPostureClasses() {
    const touch = isTouchPosture()
    document.body.classList.toggle('reflex-touch', touch)
    document.body.classList.toggle('reflex-bar-bottom', effectiveBarPos() === 'bottom')
    if (pill) {
      const lbl = pill.querySelector('.rx-pill-lbl')
      if (lbl) lbl.textContent = effectiveBarPos() === 'bottom' ? 'Reflex Controls ▴' : 'Reflex Controls ▾'
    }
    if (topBar) {
      const dp = topBar.querySelector('[data-rx="dock-pos"]')
      if (dp) {
        dp.title = effectiveBarPos() === 'bottom' ? 'Move Reflex Controls to top' : 'Move Reflex Controls to bottom'
      }
    }
  }

  function toggleBarPosition() {
    savedBarPos = effectiveBarPos() === 'bottom' ? 'top' : 'bottom'
    try {
      localStorage.setItem(BAR_POS_KEY, savedBarPos)
    } catch {}
    syncPostureClasses()
    showCamToast(savedBarPos === 'bottom' ? 'Controls docked at bottom' : 'Controls docked at top', 1800)
  }

  let isFullscreen = false
  let uiOpen = false
  let holdBarOpen = false
  let pillHideTimer = 0
  let pillHovered = false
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
    if (topBar) {
      const kb = topBar.querySelector('[data-rx="kbd"]')
      if (kb) kb.classList.toggle('on', softKbdWanted)
    }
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
        if (topBar) topBar.querySelector('[data-rx="kbd"]')?.classList.remove('on')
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

      // Don't hijack typing inside actual text/select form controls or file dialogs,
      // but NEVER drop typing just because a toolbar <button> inside #rx-bar kept focus!
      if (
        target &&
        target !== kbd &&
        target !== surface &&
        target !== document.body &&
        target !== document.documentElement
      ) {
        const tag = (target.tagName || '').toUpperCase()
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return
        if (target.closest && target.closest('#files')) return
      }

      // Shortcut: Ctrl+Alt+Shift+R (or Cmd+Opt+Shift+R) toggles Reflex Controls
      // cleanly without touching any OS fullscreen-exit or status bar edge.
      if (e.type === 'keydown' && !e.repeat && e.code === 'KeyR' && e.altKey && e.shiftKey && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (!inIframe) setUiOpen(!uiOpen)
        return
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
    // opening the Android virtual keyboard or leaving focus stuck on #rx-bar buttons.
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
    if (topBar) {
      const hb = topBar.querySelector('[data-rx="hold"]')
      if (hb) hb.classList.toggle('on', holdBarOpen)
    }
    if (inIframe) {
      window.parent.postMessage({type: 'reflex:holdbar', open: holdBarOpen}, location.origin)
    }
  }

  // ---------- Top-level Reflex Controls Pill & Expandable Bar ----------
  let pill = null
  let topBar = null

  function showPillTemporarily(ms = 2200) {
    if (!pill || uiOpen) return
    pill.classList.add('show')
    clearTimeout(pillHideTimer)
    if (ms > 0) {
      pillHideTimer = setTimeout(() => {
        if (!pillHovered && !uiOpen) pill.classList.remove('show')
      }, ms)
    }
  }

  function hidePill() {
    clearTimeout(pillHideTimer)
    if (pill) pill.classList.remove('show')
  }

  function syncTopBarState() {
    if (!topBar && !pill) return
    const micBtn = document.getElementById('mic-btn')
    const tpBtn = document.getElementById('tp-btn')
    const tools = document.getElementById('tools')
    const micAvail = Boolean(tools && tools.classList.contains('mic'))
    const micLive = Boolean(micBtn && micBtn.classList.contains('on'))
    const tpOn = Boolean(tpBtn && tpBtn.classList.contains('on'))
    if (pill) pill.classList.toggle('mic-live', micLive || camState.active)
    if (!topBar) return

    const statEl = topBar.querySelector('[data-rx="stat"]')
    const st = window.voxlStats
    if (statEl) {
      if (st && typeof st.fps === 'number' && st.fps > 0) {
        const mbps = typeof st.kbps === 'number' ? ` · ${(st.kbps / 1000).toFixed(1)} Mbps` : ''
        statEl.textContent = `${Math.round(st.fps)} fps${mbps}`
      } else {
        statEl.textContent = 'Live'
      }
    }
    const lockEl = topBar.querySelector('[data-rx="lock"]')
    if (lockEl) lockEl.hidden = !keysLocked
    const mBtn = topBar.querySelector('[data-rx="mic"]')
    if (mBtn) {
      mBtn.hidden = !micAvail
      mBtn.classList.toggle('mic-on', micLive)
      mBtn.textContent = micLive ? '● Mic On' : 'Mic'
    }
    const cBtn = topBar.querySelector('[data-rx="cam"]')
    if (cBtn) {
      cBtn.hidden = !camAvailable
      cBtn.classList.toggle('cam-on', camState.active)
      cBtn.textContent = camState.starting ? 'Cam…' : camState.active ? '● Cam On' : 'Cam'
    }
    const cfBtn = topBar.querySelector('[data-rx="cam-flip"]')
    if (cfBtn) {
      const showSelect = camState.active && !isTouchPosture() && camState.devices.length > 1
      cfBtn.hidden = !camState.active || !camState.canFlip || showSelect
    }
    const cSel = topBar.querySelector('[data-rx="cam-select"]')
    if (cSel) {
      const showSelect = camState.active && !isTouchPosture() && camState.devices.length > 1
      cSel.hidden = !showSelect
      if (showSelect) {
        const sig = camState.devices.map((d) => `${d.deviceId}:${d.label}`).join('|')
        if (cSel.dataset.sig !== sig) {
          cSel.innerHTML = ''
          for (const d of camState.devices) {
            const opt = document.createElement('option')
            opt.value = d.deviceId
            opt.textContent = d.label || 'Camera'
            cSel.appendChild(opt)
          }
          cSel.dataset.sig = sig
        }
        if (camState.deviceId && cSel.value !== camState.deviceId) {
          cSel.value = camState.deviceId
        }
      }
    }
    const tBtn = topBar.querySelector('[data-rx="tp"]')
    if (tBtn) {
      tBtn.classList.toggle('on', tpOn)
      tBtn.textContent = tpOn ? 'Trackpad On' : 'Trackpad'
    }
    const fBtn = topBar.querySelector('[data-rx="fs"]')
    if (fBtn) fBtn.textContent = isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'
    const swBtn = topBar.querySelector('[data-rx="swap-mod"]')
    if (swBtn) {
      swBtn.classList.toggle('on', swapCmdCtrl)
      swBtn.textContent = swapCmdCtrl ? '⌘=⌘ Mac Kbd' : '⌘↔⌃'
    }
  }

  function setUiOpen(open) {
    uiOpen = Boolean(open)
    document.body.classList.toggle('reflex-ui-open', uiOpen)
    if (topBar) topBar.classList.toggle('open', uiOpen)
    if (uiOpen) {
      hidePill()
      syncTopBarState()
    } else {
      focusVoxlInput()
    }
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
    } else if (!isFullscreen) {
      setUiOpen(false)
      hidePill()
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

  if (!inIframe) {
    pill = document.createElement('button')
    pill.id = 'rx-pill'
    pill.type = 'button'
    pill.className = 'rx-ov'
    pill.innerHTML = `<img src="/favicon.png" alt=""><span class="rx-mic-dot"></span><span class="rx-pill-lbl">Reflex Controls ▾</span>`
    pill.addEventListener('pointerenter', () => {
      pillHovered = true
      clearTimeout(pillHideTimer)
    })
    pill.addEventListener('pointerleave', () => {
      pillHovered = false
      if (!uiOpen) showPillTemporarily(1400)
    })
    pill.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
      if (e.pointerType !== 'touch') e.preventDefault()
    })
    pill.addEventListener('click', (e) => {
      e.stopPropagation()
      setUiOpen(true)
    })
    document.body.appendChild(pill)

    topBar = document.createElement('div')
    topBar.id = 'rx-bar'
    topBar.className = 'rx-ov'
    topBar.innerHTML = `
      <button type="button" class="rx-btn" data-rx="back">${nativeHost ? 'Close' : '‹ Reflex'}</button>
      <span class="rx-stat" data-rx="stat">Live</span>
      <span class="rx-stat lock" data-rx="lock" hidden>Keys Locked</span>
      <button type="button" class="rx-btn" data-rx="mic" hidden>Mic</button>
      <button type="button" class="rx-btn" data-rx="cam" title="Stream your camera to Reflex Camera on this Mac">Cam</button>
      <select class="rx-select" data-rx="cam-select" hidden aria-label="Select camera" title="Choose which camera to stream"></select>
      <button type="button" class="rx-btn" data-rx="cam-flip" hidden title="Switch camera">Flip</button>
      <button type="button" class="rx-btn" data-rx="tp">Trackpad</button>
      <button type="button" class="rx-btn" data-rx="kbd">Keyboard</button>
      <button type="button" class="rx-btn" data-rx="hold">Hold Keys</button>
      <button type="button" class="rx-btn" data-rx="swap-mod" title="Swap Command and Control for an external Mac/Windows Bluetooth keyboard">⌘↔⌃</button>
      ${nativeHost ? '<button type="button" class="rx-btn" data-rx="browser">Browser ↗</button>' : ''}
      <button type="button" class="rx-btn" data-rx="fs">Fullscreen</button>
      <button type="button" class="rx-btn" data-rx="dock-pos" title="Move Reflex Controls between top and bottom">⇅</button>
      <button type="button" class="rx-btn" data-rx="hide">Hide</button>
    `
    topBar.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
      // Keep focus on #surface (or #kbd when virtual keyboard is open) instead of
      // letting toolbar <button> elements steal focus on mouse click. Allow <select>
      // to open normally and avoid preventing default on touch so mobile clicks always fire.
      const tag = (e.target?.tagName || '').toUpperCase()
      if (e.pointerType !== 'touch' && tag !== 'SELECT' && tag !== 'OPTION') e.preventDefault()
    })
    topBar.addEventListener('change', (e) => {
      e.stopPropagation()
      const sel = e.target.closest?.('[data-rx="cam-select"]')
      if (sel && sel.value) selectCamera(sel.value)
    })
    topBar.addEventListener('click', (e) => {
      e.stopPropagation()
      const btn = e.target.closest('[data-rx]')
      if (!btn) return
      switch (btn.dataset.rx) {
        case 'back':
          if (nativeHost) {
            window.webkit.messageHandlers.reflexNative.postMessage({action: 'close'})
            break
          }
          if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
          location.href = '/#desktops'
          break
        case 'browser':
          if (nativeHost) window.webkit.messageHandlers.reflexNative.postMessage({action: 'openBrowser'})
          break
        case 'mic':
          document.getElementById('mic-btn')?.click()
          setTimeout(syncTopBarState, 120)
          break
        case 'cam':
          toggleCamera()
          break
        case 'cam-flip':
          flipCamera()
          break
        case 'tp':
          document.getElementById('tp-btn')?.click()
          setTimeout(syncTopBarState, 80)
          break
        case 'kbd':
          setTouchSoftKeyboard(!softKbdWanted, true)
          if (softKbdWanted) setUiOpen(false)
          break
        case 'hold':
          setHoldBar(!holdBarOpen)
          break
        case 'swap-mod':
          toggleSwapCmdCtrl()
          break
        case 'dock-pos':
          toggleBarPosition()
          break
        case 'fs':
          if (nativeHost) {
            window.webkit.messageHandlers.reflexNative.postMessage({action: 'toggleFullscreen'})
            break
          }
          if (document.fullscreenElement) {
            document.exitFullscreen?.().catch(() => {})
          } else {
            document.documentElement.requestFullscreen?.({navigationUI: 'hide'}).catch(() => {})
          }
          break
        case 'hide':
          setUiOpen(false)
          break
      }
    })
    document.body.appendChild(topBar)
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

    // Show pill when hovering trigger zones and auto-sync stats/mic state while visible.
    setInterval(() => {
      if (uiOpen || pill?.classList.contains('show')) syncTopBarState()
    }, 1500)
  } else {
    // Embedded inside Reflex's #desktopViewer iframe: parent owns the top bar
    // and pill; we relay reveal hover/swipe events and apply hide/show state.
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

    function notifyParentCapabilities() {
      notifyCamCaps()
    }
    setInterval(notifyParentCapabilities, 1500)
  }

  // ---------- Zero-Collision Hover & Touch Reveal Detection ----------
  // Desktop / Android Desktop Mode:
  //   - Top-center hover (extended to y<=72 on Android fullscreen so hovering just below
  //     y=0 reveals Reflex Controls without triggering Android's fullscreen-exit titlebar)
  //   - Right-edge middle hover (matches Reflex's native macOS edge rail; zero OS chrome)
  //   - Bottom-center hover when controls are bottom-docked
  //   - Keyboard shortcut: Ctrl+Alt+Shift+R / Cmd+Opt+Shift+R
  let lastHot = false
  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch') return
      const w = window.innerWidth
      const h = window.innerHeight
      const cx = w / 2
      const barPos = effectiveBarPos()
      const topLimit = isAndroid && isFullscreen ? 72 : 18
      const inTopCenter = e.clientY <= topLimit && Math.abs(e.clientX - cx) <= 170
      const inRightEdge = e.clientX >= w - 8 && Math.abs(e.clientY - h / 2) <= Math.max(90, h * 0.22)
      const inBottomCenter = barPos === 'bottom' && e.clientY >= h - 22 && Math.abs(e.clientX - cx) <= 170
      const hot = inTopCenter || inRightEdge || inBottomCenter
      if (hot !== lastHot) {
        lastHot = hot
        if (inIframe) {
          window.parent.postMessage({type: 'reflex:top-hover', active: hot}, location.origin)
        } else if (hot && !uiOpen) {
          showPillTemporarily(2600)
        }
      } else if (hot && !inIframe && !uiOpen) {
        showPillTemporarily(2600)
      }
    },
    {capture: true, passive: true},
  )

  // Mobile Touch gestures (all avoid Android/iOS top status bar & notification shade):
  // - 3-finger tap anywhere -> directly opens/toggles Reflex Controls
  // - 1-finger swipe up from bottom-center (or swipe down starting below status bar) -> shows pill
  // - Single-finger tap on #surface opens soft keyboard ONLY when tapping an I-beam cursor
  //   in handheld mode with no recent physical keyboard.
  let edgeSwipe = null // {id, dir: 'up' | 'down', y}
  let tapStart = null
  const activeTouches = new Set()
  let threeFingerTapAt = 0
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch') return
      activeTouches.add(e.pointerId)
      if (activeTouches.size === 3) threeFingerTapAt = performance.now()
      const cx = window.innerWidth / 2
      const h = window.innerHeight
      if (activeTouches.size === 1 && Math.abs(e.clientX - cx) <= 145) {
        // Bottom-center pull-up (cleanly avoids status bar & notification shade!)
        if (e.clientY >= h - 72) {
          edgeSwipe = {id: e.pointerId, dir: 'up', y: e.clientY}
        } else if (e.clientY >= 20 && e.clientY <= 112) {
          // Upper-center swipe-down starting below Android's status-bar grab zone
          edgeSwipe = {id: e.pointerId, dir: 'down', y: e.clientY}
        }
      }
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
      if (edgeSwipe && e.pointerId === edgeSwipe.id) {
        const dy = e.clientY - edgeSwipe.y
        const triggered = (edgeSwipe.dir === 'up' && dy <= -28) || (edgeSwipe.dir === 'down' && dy >= 28)
        if (triggered) {
          edgeSwipe = null
          if (inIframe) window.parent.postMessage({type: 'reflex:top-hover', active: true}, location.origin)
          else showPillTemporarily(3800)
        }
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointerup',
    (e) => {
      if (e.pointerType !== 'touch') return
      if (threeFingerTapAt && performance.now() - threeFingerTapAt < 350 && activeTouches.size === 3) {
        threeFingerTapAt = 0
        if (inIframe) window.parent.postMessage({type: 'reflex:top-hover', active: true}, location.origin)
        else setUiOpen(!uiOpen)
      }
      if (tapStart && e.pointerId === tapStart.id && activeTouches.size === 1 && isTouchPosture()) {
        const dt = performance.now() - tapStart.at
        const dist = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y)
        tapStart = null
        if (dt < 300 && dist <= 12) {
          // Only auto-toggle soft keyboard if the user didn't explicitly open it via Keyboard button.
          if (!manualSoftKbd) {
            const recentPhysical = lastPhysicalKeyAt > 0 && performance.now() - lastPhysicalKeyAt < 60000
            setTouchSoftKeyboard(cursorIsText && !recentPhysical, false)
          }
        }
      } else if (tapStart && e.pointerId === tapStart.id) {
        tapStart = null
      }
      activeTouches.delete(e.pointerId)
      if (edgeSwipe && edgeSwipe.id === e.pointerId) edgeSwipe = null
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointercancel',
    (e) => {
      activeTouches.delete(e.pointerId)
      if (edgeSwipe && edgeSwipe.id === e.pointerId) edgeSwipe = null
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
  }
  fineMq.addEventListener?.('change', () => syncPostureTools())
  window.addEventListener('resize', () => syncPostureTools())
  window.addEventListener(
    'pointerdown',
    (e) => {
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
  syncCursorWatcher()
  syncPostureClasses()
  setTimeout(() => {
    syncPostureTools()
    focusVoxlInput()
    if (document.fullscreenElement) applyFullscreenState(true)
    else if (coarseMq.matches) ensureTrackpadOn()
  }, 200)
})()
