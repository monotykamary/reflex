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
  const clientIsMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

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
    body.reflex-fs-clean:not(.reflex-ui-open) #tools {
      opacity: 0 !important;
      pointer-events: none !important;
    }
    body.reflex-ui-open #tools {
      opacity: 1 !important;
      pointer-events: auto !important;
    }
    /* When top-level Reflex bar is open, keep voxl #tools comfortably below it on desktop */
    body.reflex-ui-open:not(.reflex-in-iframe) #tools:not(.touch) {
      top: 52px;
    }
    .rx-ov, .rx-ov * {
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
    }
    #rx-pill {
      position: fixed;
      top: 8px;
      left: 50%;
      transform: translate(-50%, -56px);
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
    #rx-pill.show {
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
      top: 8px;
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

  let isFullscreen = false
  let uiOpen = false
  let holdBarOpen = false
  let pillHideTimer = 0
  let pillHovered = false
  let keysLocked = false

  function focusVoxlInput() {
    const kbd = document.getElementById('kbd')
    if (kbd && !document.getElementById('files')?.classList.contains('open')) {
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
    if (pill) pill.classList.toggle('mic-live', micLive)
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
    const tBtn = topBar.querySelector('[data-rx="tp"]')
    if (tBtn) {
      tBtn.classList.toggle('on', tpOn)
      tBtn.textContent = tpOn ? 'Trackpad On' : 'Trackpad'
    }
    const fBtn = topBar.querySelector('[data-rx="fs"]')
    if (fBtn) fBtn.textContent = isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'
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

  if (!inIframe) {
    pill = document.createElement('button')
    pill.id = 'rx-pill'
    pill.type = 'button'
    pill.className = 'rx-ov'
    pill.innerHTML = `<img src="/favicon.png" alt=""><span class="rx-mic-dot"></span><span>Reflex Controls ▾</span>`
    pill.addEventListener('pointerenter', () => {
      pillHovered = true
      clearTimeout(pillHideTimer)
    })
    pill.addEventListener('pointerleave', () => {
      pillHovered = false
      if (!uiOpen) showPillTemporarily(1400)
    })
    pill.addEventListener('pointerdown', (e) => e.stopPropagation())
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
      <button type="button" class="rx-btn" data-rx="tp">Trackpad</button>
      <button type="button" class="rx-btn" data-rx="hold">Hold Keys</button>
      ${nativeHost ? '<button type="button" class="rx-btn" data-rx="browser">Browser ↗</button>' : ''}
      <button type="button" class="rx-btn" data-rx="fs">Fullscreen</button>
      <button type="button" class="rx-btn" data-rx="hide">Hide</button>
    `
    topBar.addEventListener('pointerdown', (e) => e.stopPropagation())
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
        case 'tp':
          document.getElementById('tp-btn')?.click()
          setTimeout(syncTopBarState, 80)
          break
        case 'hold':
          setHoldBar(!holdBarOpen)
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
    })

    // Show top-center pill in non-fullscreen too when hovering top-center,
    // and auto-sync stats/mic state while visible.
    setInterval(() => {
      if (uiOpen || pill?.classList.contains('show')) syncTopBarState()
    }, 1500)
  } else {
    // Embedded inside Reflex's #desktopViewer iframe: parent owns the top bar
    // and pill; we relay top-center hover/swipe events and apply hide/show state.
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
      } else if (msg.type === 'reflex:click-tp') {
        document.getElementById('tp-btn')?.click()
        setTimeout(notifyParentCapabilities, 80)
      }
    })

    function notifyParentCapabilities() {
      const tools = document.getElementById('tools')
      const micBtn = document.getElementById('mic-btn')
      const tpBtn = document.getElementById('tp-btn')
      window.parent.postMessage(
        {
          type: 'reflex:caps',
          micAvailable: Boolean(tools?.classList.contains('mic')),
          micOn: Boolean(micBtn?.classList.contains('on')),
          trackpadOn: Boolean(tpBtn?.classList.contains('on')),
          holdBarOpen,
        },
        location.origin,
      )
    }
    setInterval(notifyParentCapabilities, 1500)
  }

  // ---------- Top-Center Hover + Touch Gesture Detection ----------
  let lastHot = false
  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch') return
      const cx = window.innerWidth / 2
      const inTopCenter = e.clientY <= 18 && Math.abs(e.clientX - cx) <= 160
      if (inTopCenter !== lastHot) {
        lastHot = inTopCenter
        if (inIframe) {
          window.parent.postMessage({type: 'reflex:top-hover', active: inTopCenter}, location.origin)
        } else if (inTopCenter && !uiOpen) {
          showPillTemporarily(2400)
        }
      } else if (inTopCenter && !inIframe && !uiOpen) {
        showPillTemporarily(2400)
      }
    },
    {capture: true, passive: true},
  )

  // Touch gesture in fullscreen: swipe down from top-center OR 3-finger tap reveals Reflex Controls.
  let topSwipe = null
  const activeTouches = new Set()
  let threeFingerTapAt = 0
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch') return
      activeTouches.add(e.pointerId)
      if (activeTouches.size === 3) threeFingerTapAt = performance.now()
      const cx = window.innerWidth / 2
      if (activeTouches.size === 1 && e.clientY <= 30 && Math.abs(e.clientX - cx) <= 130) {
        topSwipe = {id: e.pointerId, y: e.clientY}
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointermove',
    (e) => {
      if (topSwipe && e.pointerId === topSwipe.id && e.clientY - topSwipe.y >= 24) {
        topSwipe = null
        if (inIframe) window.parent.postMessage({type: 'reflex:top-hover', active: true}, location.origin)
        else showPillTemporarily(3500)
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
        else showPillTemporarily(3500)
      }
      activeTouches.delete(e.pointerId)
      if (topSwipe && topSwipe.id === e.pointerId) topSwipe = null
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointercancel',
    (e) => {
      activeTouches.delete(e.pointerId)
      if (topSwipe && topSwipe.id === e.pointerId) topSwipe = null
    },
    {capture: true, passive: true},
  )

  // ---------- Dynamic Honor Magic / Android Desktop Mode Adaptation ----------
  const fineMq = window.matchMedia('(pointer: fine) and (hover: hover)')
  function syncPostureTools(pointerType) {
    const tools = document.getElementById('tools')
    if (!tools) return
    const desktopLike = (fineMq.matches || pointerType === 'mouse') && window.innerWidth >= 760
    if (desktopLike) {
      tools.classList.remove('touch')
    } else if (window.matchMedia('(pointer: coarse)').matches) {
      tools.classList.add('touch')
      if (isFullscreen) ensureTrackpadOn()
    }
  }
  fineMq.addEventListener?.('change', () => syncPostureTools())
  window.addEventListener('resize', () => syncPostureTools())
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse' || e.pointerType === 'touch') syncPostureTools(e.pointerType)
    },
    {capture: true, passive: true},
  )

  // Initial sync once voxl finishes setting up #tools
  setTimeout(() => {
    syncPostureTools()
    if (document.fullscreenElement) applyFullscreenState(true)
    else if (window.matchMedia('(pointer: coarse)').matches) ensureTrackpadOn()
  }, 200)
})()
