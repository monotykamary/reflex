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

;(() => {
  if (window.__reflexVoxlOverlay) return
  window.__reflexVoxlOverlay = true

  // Fix WebKit / Safari / WKWebView AudioWorkletNode pull-graph bug for voxl mic-capture:
  // Stock voxl client.js creates AudioWorkletNode('mic-capture', {numberOfOutputs: 0}) and
  // never connects it to destination. In WebKit, a disconnected 0-output AudioWorkletNode is
  // never pulled by the audio render thread, producing silent mic passthrough.
  ;(() => {
    const NativeAWN = window.AudioWorkletNode
    if (typeof NativeAWN === 'function') {
      const PatchedAWN = function (this: unknown, context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        if (name === 'mic-capture') {
          const patchedOpts: AudioWorkletNodeOptions = {
            ...(options || {}),
            numberOfOutputs: Math.max(1, options?.numberOfOutputs ?? 0),
            outputChannelCount: [1],
          }
          const node = new NativeAWN(context, name, patchedOpts)
          try {
            const sink = context.createGain()
            sink.gain.value = 0
            node.connect(sink)
            sink.connect(context.destination)
            const ac = context as AudioContext
            if (typeof ac.resume === 'function') {
              const keepRunning = () => {
                if (ac.state === 'suspended') ac.resume().catch(() => {})
              }
              keepRunning()
              ac.addEventListener?.('statechange', keepRunning)
            }
          } catch {}
          return node
        }
        return new NativeAWN(context, name, options)
      } as unknown as typeof AudioWorkletNode
      PatchedAWN.prototype = NativeAWN.prototype
      try {
        Object.setPrototypeOf(PatchedAWN, NativeAWN)
      } catch {}
      window.AudioWorkletNode = PatchedAWN
    }

    // On Safari / WKWebView, WebCodecs AudioEncoder for Opus has inconsistent frame sizes
    // and silent drops. Prefer voxl's lossless 48 kHz PCM (0x13) path on WebKit.
    const uaStr = navigator.userAgent || ''
    const isWebKitBrowser =
      Boolean(window.webkit?.messageHandlers?.reflexNative) ||
      (/AppleWebKit/i.test(uaStr) && !/Chrome|Chromium|Edg|CriOS|FxiOS/i.test(uaStr))
    const NativeAE = (window as unknown as {AudioEncoder?: {isConfigSupported?: (cfg: {codec?: string}) => Promise<{supported: boolean}>}}).AudioEncoder
    if (isWebKitBrowser && NativeAE && typeof NativeAE.isConfigSupported === 'function') {
      const origIsSupported = NativeAE.isConfigSupported.bind(NativeAE)
      NativeAE.isConfigSupported = async (cfg: {codec?: string}) => {
        if (cfg && typeof cfg.codec === 'string' && cfg.codec.toLowerCase() === 'opus') {
          return {supported: false}
        }
        return origIsSupported(cfg)
      }
    }
  })()

  const embeddedStream = window !== window.top && new URLSearchParams(location.search).get('reflexHost') === 'stream'
  const inIframe = window !== window.top && !embeddedStream
  const nativeHost = Boolean(window.webkit?.messageHandlers?.reflexNative)
  const ua = navigator.userAgent || ''
  const clientIsMac = /Mac|iPhone|iPad/.test(navigator.platform || ua)
  const isLinuxTouch = /Linux/i.test(navigator.platform || ua) && navigator.maxTouchPoints > 0 && !/CrOS/i.test(ua)
  const isAndroid = /Android|HarmonyOS/i.test(ua) || isLinuxTouch
  // Desktop-site Safari on iPad reports MacIntel even with a Magic Keyboard
  // connected. Keep mobile IME suppression when the last input was a mouse.
  const isIPad = /iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const isMobileOS = isAndroid || isIPad || /iPhone|iPod/i.test(ua)
  const fineMq = window.matchMedia('(pointer: fine) and (hover: hover)')
  const coarseMq = window.matchMedia('(pointer: coarse)')
  let lastPointerType = ''
  function isDesktopPosture(pointerType?: string) {
    const pt = pointerType || lastPointerType
    if (pt === 'touch') return false
    return (fineMq.matches || pt === 'mouse') && window.innerWidth >= 760
  }
  function isTouchPosture() {
    return (coarseMq.matches || lastPointerType === 'touch') && !isDesktopPosture()
  }

  // Always prefer trackpad mode when entering fullscreen on touch screens.
  function ensureTrackpadOn() {
    if (pointerMode === 'direct-touch') return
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
    /* Contain trackpad momentum at the viewer, including the letterbox.
       Leave remote wheel events and the nested controls' scrolling alone. */
    html, body {
      overflow: hidden;
      overscroll-behavior: none;
      scrollbar-width: none;
      scrollbar-gutter: auto;
    }
    html::-webkit-scrollbar, body::-webkit-scrollbar { display: none; }
    /* Never leak browser text-selection cursor or text highlight on the remote desktop canvas */
    html, body, #surface, #pad, #screen {
      user-select: none !important;
      -webkit-user-select: none !important;
    }
    /* The remote canvas is focused programmatically. Leave keyboard
       focus rings on the actual controls. */
    #surface:focus { outline: none; }
    /* Voxl keeps a second bitmap for finger-driven trackpad mode. A hardware
       pointer already displays the cursor via #surface's native CSS cursor. */
    body.rx-native-pointer #surface #pointer { display: none !important; }
    /* Keep the iPadOS pointer and its native hotspot even when Voxl changes
       the remote CSS cursor to a HiDPI bitmap or 'none'. */
    ${isIPad ? 'body.rx-native-pointer #surface { cursor: default !important; }' : ''}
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
      bottom: 12px;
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
    #tools.read-only .rx-ib-cam,
    #tools.read-only .rx-ib-swap,
    #tools.read-only .rx-ib-hold {
      display: none !important;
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
      bottom: 68px;
    }
    #rx-cam-toast.show { opacity: 1; }

    /* =====================================================================
       Meniscus × Nimvo Remote Desktop Overlay (3-Capsule Hotbar, Status HUD,
       Trackpad & 350ms Drag-Lock, Unified Reflex KeyDeck)
       ===================================================================== */
    :root {
      --rx-tone-working: #5c8cff;
      --rx-tone-blocked: #ffb021;
      --rx-tone-done: #40d187;
      --rx-tone-route: #9e7aff;
      --rx-tone-remote: #29b3c7;
      --rx-tone-mic: #ff8a2b;
      --rx-glass-capsule: rgba(28, 32, 42, 0.45);
      --rx-glass-rim: rgba(255, 255, 255, 0.16);
      --rx-glass-rim-top: rgba(255, 255, 255, 0.22);
      --rx-deck-shell: rgba(16, 20, 28, 0.58);
      --rx-deck-well: rgba(255, 255, 255, 0.025);
      --rx-deck-well-rim: rgba(255, 255, 255, 0.11);
      --rx-key-bg: rgba(255, 255, 255, 0.055);
      --rx-key-mod: rgba(255, 255, 255, 0.03);
      --rx-key-rim: rgba(255, 255, 255, 0.07);
      --rx-key-glow: #3b82f6;
      --rx-key-bloom: rgba(59, 130, 246, 0.68);
      --rx-key-ink: rgba(255, 255, 255, 0.88);
      --rx-key-mod-ink: rgba(255, 255, 255, 0.5);
      --rx-key-sub: rgba(255, 255, 255, 0.35);
      --rx-out: cubic-bezier(0.23, 1, 0.32, 1);
      --rx-rounded: "SF Pro Rounded", ui-rounded, -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif;
    }

    body.reflex-nimvo-active #tools {
      visibility: hidden !important;
      opacity: 0 !important;
      pointer-events: none !important;
    }

    /* Voxl owns the monitor list inside its toolbar. Keep that menu usable
       without exposing the legacy buttons or their hit targets. */
    body.reflex-nimvo-active #tools:has(#display-menu:not([hidden])) {
      position: fixed;
      width: max-content;
      opacity: 1 !important;
      background: none;
      box-shadow: none;
      border: 0;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      top: auto;
      bottom: 64px;
      right: auto;
      left: 50%;
      transform: translateX(-50%);
      z-index: 30;
    }
    body.reflex-nimvo-active #tools:has(#display-menu:not([hidden])) > :not(#display-picker),
    body.reflex-nimvo-active #tools #display-btn { display: none; }
    body.reflex-nimvo-active #tools #display-menu:not([hidden]) {
      position: static;
      visibility: visible !important;
      pointer-events: auto !important;
      max-height: 65vh;
      overflow: auto;
    }
    body:has(#tools.read-only) #rx-hotbar :is(#rx-cap-2, #rx-cap-3, [data-hb=layout]) { display: none; }
    body.reflex-toolbar-slim #rx-hotbar { display: none !important; }
    body.reflex-toolbar-classic :is(#rx-toolbar, #rx-tuck-tab, #rx-dock-preview) { display: none !important; }
    body.reflex-native-host :is(#rx-toolbar, #rx-tuck-tab, #rx-dock-preview, #rx-unlock-pill) { display: none !important; }
    body.reflex-toolbar-classic.reflex-trackpad-deck-open :is(#rx-hotbar, #rx-hotbar-pill),
    body.reflex-toolbar-classic.reflex-keydeck-open #rx-hotbar { display: none !important; }
    #rx-hotbar-pill { transition: opacity 220ms ease; }
    #rx-hotbar-pill.busy:not(:active):not(:focus-visible) { opacity: .18; }
    @media (prefers-reduced-motion: reduce) { #rx-hotbar-pill { transition: none; } }

    /* =====================================================================
       Meniscus × Nimvo 1.14 Unified Persistent Slim Toolbar (#rx-toolbar),
       Dock Landing Preview, Edge Tuck Tab, Unlock Pill & Hinge-Fold Veil
       ===================================================================== */
    #rx-toolbar {
      position: fixed;
      z-index: 28;
      display: none;
      align-items: center;
      gap: 4px;
      padding: 4px 6px;
      border-radius: 9999px;
      color-scheme: light dark;
      --tb-glass: rgba(24, 27, 36, 0.72);
      --tb-solid: #1d2029;
      --tb-rim: rgba(255, 255, 255, 0.18);
      --tb-rim-top: rgba(255, 255, 255, 0.28);
      --tb-ink: rgba(246, 247, 251, 0.94);
      --tb-muted: rgba(246, 247, 251, 0.62);
      --tb-hover: rgba(255, 255, 255, 0.12);
      --rx-sai-left: env(safe-area-inset-left, 0px);
      --rx-sai-right: env(safe-area-inset-right, 0px);
      --rx-sai-top: env(safe-area-inset-top, 0px);
      --rx-sai-bottom: env(safe-area-inset-bottom, 0px);
      color: var(--tb-ink);
      background: linear-gradient(155deg, rgba(255, 255, 255, 0.11), transparent 40%, rgba(255, 255, 255, 0.03)), var(--tb-glass);
      border: 1px solid var(--tb-rim);
      box-shadow: inset 0 1px 0 var(--tb-rim-top), 0 10px 30px rgba(0, 0, 0, 0.42);
      backdrop-filter: blur(28px) saturate(180%);
      -webkit-backdrop-filter: blur(28px) saturate(180%);
      user-select: none;
      -webkit-user-select: none;
      touch-action: none;
      max-width: calc(100vw - 12px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
      transition: opacity 180ms var(--rx-out);
    }
    #rx-toolbar.snapping {
      transition: opacity 180ms var(--rx-out), transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
      #rx-toolbar { background: var(--tb-solid); }
    }
    body.reflex-nimvo-active.reflex-toolbar-slim:not(.reflex-hotbar-collapsed):not(.reflex-toolbar-tucked) #rx-toolbar {
      display: flex;
    }
    #rx-toolbar[data-orientation="horizontal"] {
      flex-direction: row;
      height: 46px;
    }
    #rx-toolbar[data-orientation="vertical"] {
      flex-direction: column;
      width: 48px;
      padding: 6px 4px;
      border-radius: 26px;
    }
    #rx-toolbar.dragging {
      transition: none !important;
      opacity: 0.72;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 16px 42px rgba(0, 0, 0, 0.56);
      z-index: 32;
    }
    #rx-toolbar.tucking[data-edge="right"] {
      transition: transform 180ms var(--rx-out), opacity 180ms var(--rx-out);
      transform: translateX(calc(100% + 18px));
      opacity: 0.15;
    }
    #rx-toolbar.tucking[data-edge="left"] {
      transition: transform 180ms var(--rx-out), opacity 180ms var(--rx-out);
      transform: translateX(calc(-100% - 18px));
      opacity: 0.15;
    }
    #rx-toolbar.tucking[data-edge="seam"] {
      transition: transform 180ms var(--rx-out), opacity 180ms var(--rx-out);
      transform: translateY(calc(100% + 18px));
      opacity: 0.15;
    }
    #rx-toolbar.unfurling-shell {
      transition: transform 125ms var(--rx-out), opacity 125ms var(--rx-out);
    }
    #rx-toolbar.unfurling-shell .rx-tb-zone,
    #rx-toolbar.unfurling-shell .rx-tb-sep {
      opacity: 0;
      transition: none;
    }
    #rx-toolbar.unfurling-icons .rx-tb-zone,
    #rx-toolbar.unfurling-icons .rx-tb-sep {
      opacity: 1;
      transition: opacity 135ms ease-out;
    }
    #rx-toolbar.rx-idle:not(.dragging):not(:active):not(:has(:focus-visible)) {
      opacity: 0.88;
    }
    .rx-tb-grip {
      flex: none;
      border: 0;
      padding: 0;
      margin: 0;
      background: transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: grab;
      touch-action: none;
      appearance: none;
      -webkit-appearance: none;
    }
    .rx-tb-grip:active { cursor: grabbing; }
    #rx-toolbar[data-orientation="horizontal"] .rx-tb-grip {
      width: 18px;
      height: 36px;
    }
    #rx-toolbar[data-orientation="horizontal"] .rx-tb-grip::after {
      content: "";
      width: 3.5px;
      height: 20px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.44);
    }
    #rx-toolbar[data-orientation="vertical"] .rx-tb-grip {
      width: 38px;
      height: 18px;
    }
    #rx-toolbar[data-orientation="vertical"] .rx-tb-grip::after {
      content: "";
      width: 22px;
      height: 3.5px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.44);
    }
    .rx-tb-zone {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      min-width: 0;
      min-height: 0;
    }
    #rx-toolbar[data-orientation="vertical"] .rx-tb-zone {
      flex-direction: column;
    }
    .rx-tb-z2 {
      flex: 0 1 auto;
    }
    .rx-tb-sep {
      flex: none;
      background: rgba(255, 255, 255, 0.14);
      border-radius: 99px;
    }
    #rx-toolbar[data-orientation="horizontal"] .rx-tb-sep {
      width: 1px;
      height: 22px;
      margin: 0 2px;
    }
    #rx-toolbar[data-orientation="vertical"] .rx-tb-sep {
      width: 22px;
      height: 1px;
      margin: 2px 0;
    }
    .rx-tb-btn {
      position: relative;
      flex: none;
      min-width: 36px;
      height: 38px;
      padding: 0 6px;
      margin: 0;
      border: 0;
      border-radius: 9999px;
      box-sizing: border-box;
      appearance: none;
      -webkit-appearance: none;
      background: transparent;
      color: var(--tb-ink);
      font: 600 12px/1 var(--rx-rounded);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      cursor: pointer;
      touch-action: manipulation;
      transition: background-color 140ms var(--rx-out), color 140ms var(--rx-out), transform 110ms var(--rx-out);
    }
    #rx-toolbar[data-orientation="vertical"] .rx-tb-btn {
      width: 38px;
      height: 38px;
      padding: 0;
    }
    .rx-tb-btn[hidden] { display: none !important; }
    .rx-tb-btn:hover { background: var(--tb-hover); color: #fff; }
    .rx-tb-btn:active { transform: scale(0.94); }
    .rx-tb-btn svg { width: 17px; height: 17px; display: block; flex: none; }
    .rx-tb-btn.on {
      background: rgba(59, 130, 246, 0.88);
      color: #fff;
      box-shadow: 0 0 12px rgba(59, 130, 246, 0.45);
    }
    .rx-tb-btn.cam-on {
      background: rgba(64, 209, 135, 0.24);
      color: var(--rx-tone-done);
    }
    .rx-tb-btn.mic-live {
      background: var(--rx-tone-mic);
      color: #fff;
      box-shadow: 0 0 12px rgba(255, 138, 43, 0.55);
    }
    .rx-tb-btn.rx-tb-app-btn {
      padding: 0;
      width: 38px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.08);
    }
    .rx-tb-btn.rx-tb-app-btn img {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      object-fit: cover;
      display: block;
    }
    .rx-tb-btn.rx-tb-abc-mod {
      min-width: 38px;
      font: 650 14.5px/1 var(--rx-rounded);
      background: rgba(255, 255, 255, 0.08);
    }
    .rx-tb-btn.rx-tb-abc-mod[data-mod-state="one-shot"] {
      background: rgba(92, 140, 255, 0.88);
      color: #fff;
    }
    .rx-tb-btn.rx-tb-abc-mod[data-mod-state="locked"] {
      background: var(--rx-key-glow);
      color: #fff;
      box-shadow: inset 0 -2.5px 0 #fff, 0 0 12px var(--rx-key-bloom);
    }
    .rx-tb-btn.rx-tb-dict-ok {
      width: 40px;
      height: 40px;
      background: #fff;
      color: #101218;
      box-shadow: 0 4px 16px rgba(255, 255, 255, 0.25);
    }
    .rx-tb-btn.rx-tb-dict-ok:hover { background: #f2f4f8; color: #101218; }
    .rx-tb-btn.rx-tb-text-chip {
      font: 700 11.5px/1 var(--rx-rounded);
      letter-spacing: 0.01em;
      padding: 0 8px;
    }
    #rx-toolbar[data-orientation="vertical"] .rx-tb-btn.rx-tb-text-chip {
      padding: 0;
      font-size: 11px;
    }
    .rx-tb-resize-handle {
      display: none;
      flex: none;
      width: 38px;
      height: 14px;
      border: 0;
      padding: 0;
      margin: 0;
      background: transparent;
      align-items: center;
      justify-content: center;
      cursor: ns-resize;
      touch-action: none;
      appearance: none;
      -webkit-appearance: none;
    }
    .rx-tb-resize-handle::after {
      content: "";
      width: 18px;
      height: 3px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.32);
    }
    #rx-toolbar[data-orientation="vertical"] .rx-tb-resize-handle {
      display: inline-flex;
    }
    .rx-tb-overflow-dot {
      position: absolute;
      top: 4px;
      right: 4px;
      width: 6px;
      height: 6px;
      border-radius: 9999px;
      background: var(--rx-tone-blocked);
      box-shadow: 0 0 6px var(--rx-tone-blocked);
      pointer-events: none;
    }
    body.reflex-posture-clamshell #rx-toolbar[data-orientation="vertical"] .rx-tb-btn {
      width: 36px;
      height: 36px;
    }
    body.reflex-posture-clamshell #rx-toolbar[data-orientation="vertical"] .rx-tb-btn svg {
      width: 15px;
      height: 15px;
    }
    body:has(#tools.read-only) #rx-toolbar :is(.rx-tb-z2, .rx-tb-z3, [data-tb="controls"], .rx-tb-sep) {
      display: none !important;
    }
    @media (max-height: 500px) and (orientation: landscape) {
      #rx-toolbar[data-orientation="horizontal"] { height: 42px; padding: 3px 5px; }
      #rx-toolbar[data-orientation="horizontal"] .rx-tb-btn { height: 36px; min-width: 36px; }
    }
    @media (max-width: 440px) {
      #rx-toolbar[data-orientation="horizontal"] { gap: 2px; padding: 3px 4px; height: 42px; }
      #rx-toolbar[data-orientation="horizontal"] .rx-tb-zone { gap: 1px; }
      #rx-toolbar[data-orientation="horizontal"] .rx-tb-grip { width: 10px; }
      #rx-toolbar[data-orientation="horizontal"] .rx-tb-btn { min-width: 36px; height: 36px; padding: 0 4px; }
      #rx-toolbar[data-orientation="horizontal"] .rx-tb-btn.rx-tb-abc-mod { min-width: 36px; }
      #rx-toolbar[data-orientation="horizontal"] .rx-tb-btn.rx-tb-text-chip { padding: 0 4px; font-size: 11px; }
      #rx-toolbar[data-orientation="horizontal"] .rx-tb-btn svg { width: 16px; height: 16px; }
      #rx-toolbar[data-orientation="horizontal"] .rx-tb-sep { margin: 0 1px; }
    }

    #rx-dock-preview {
      position: fixed;
      z-index: 31;
      display: none;
      align-items: center;
      justify-content: center;
      border-radius: 9999px;
      border: 2px dashed rgba(255, 255, 255, 0.88);
      background: rgba(255, 255, 255, 0.08);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      box-shadow: 0 0 24px rgba(255, 255, 255, 0.16);
      pointer-events: none;
      transition: left 140ms var(--rx-out), top 140ms var(--rx-out), width 140ms var(--rx-out), height 140ms var(--rx-out);
    }
    #rx-dock-preview.show { display: flex; }
    #rx-dock-preview .rx-dock-preview-grip {
      width: 24px;
      height: 4px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.92);
    }
    #rx-dock-preview[data-orientation="horizontal"] .rx-dock-preview-grip {
      width: 4px;
      height: 20px;
    }

    #rx-tuck-tab {
      position: fixed;
      z-index: 28;
      display: none;
      align-items: center;
      justify-content: flex-end;
      width: 44px;
      height: 48px;
      padding: 0;
      margin: 0;
      border: 0;
      background: transparent;
      cursor: pointer;
      touch-action: none;
      appearance: none;
      -webkit-appearance: none;
      opacity: 0.34;
      transition: opacity 160ms var(--rx-out);
    }
    #rx-tuck-tab:hover,
    #rx-tuck-tab:focus-visible,
    #rx-tuck-tab:active,
    #rx-tuck-tab:has(.rx-tuck-amber-dot:not([hidden])) {
      opacity: 1;
    }
    body.reflex-nimvo-active.reflex-toolbar-slim.reflex-toolbar-tucked:not(.reflex-hotbar-collapsed) #rx-tuck-tab {
      display: inline-flex;
    }
    #rx-tuck-tab[data-edge="right"] {
      right: 0;
      justify-content: flex-end;
    }
    #rx-tuck-tab[data-edge="left"] {
      left: 0;
      justify-content: flex-start;
    }
    #rx-tuck-tab[data-edge="seam"] {
      width: 56px;
      height: 44px;
      left: 50%;
      transform: translateX(-50%);
      bottom: max(0px, env(safe-area-inset-bottom, 0px));
      align-items: flex-end;
      justify-content: center;
      padding-bottom: 0;
    }
    #rx-tuck-tab .rx-tuck-pill {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 12px;
      height: 40px;
      border: 1px solid rgba(255, 255, 255, 0.24);
      background: rgba(28, 32, 42, 0.68);
      backdrop-filter: blur(22px) saturate(160%);
      -webkit-backdrop-filter: blur(22px) saturate(160%);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.44);
    }
    #rx-tuck-tab[data-edge="right"] .rx-tuck-pill {
      border-right: 0;
      border-radius: 10px 0 0 10px;
    }
    #rx-tuck-tab[data-edge="left"] .rx-tuck-pill {
      border-left: 0;
      border-radius: 0 10px 10px 0;
    }
    #rx-tuck-tab[data-edge="seam"] .rx-tuck-pill {
      width: 44px;
      height: 12px;
      border-bottom: 0;
      border-radius: 10px 10px 0 0;
    }
    /* Desktop fine-pointer: tighten hidden tab hit box to the visible handle so it never
       creates an oversized click deadzone over the remote Mac's Dock or edge controls. */
    @media (pointer: fine) and (hover: hover) {
      body:not(.reflex-touch) #rx-tuck-tab[data-edge="left"],
      body:not(.reflex-touch) #rx-tuck-tab[data-edge="right"] {
        width: 16px;
        height: 40px;
      }
      body:not(.reflex-touch) #rx-tuck-tab[data-edge="seam"] {
        width: 46px;
        height: 14px;
      }
    }
    #rx-tuck-tab .rx-tuck-bar {
      width: 3px;
      height: 22px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.92);
    }
    #rx-tuck-tab[data-edge="seam"] .rx-tuck-bar {
      width: 22px;
      height: 3px;
    }
    #rx-tuck-tab .rx-tuck-amber-dot {
      position: absolute;
      top: 0;
      right: 4px;
      width: 7px;
      height: 7px;
      border-radius: 9999px;
      background: var(--rx-tone-blocked);
      box-shadow: 0 0 10px var(--rx-tone-blocked), 0 0 4px #fff6;
    }
    #rx-tuck-tab[data-edge="left"] .rx-tuck-amber-dot {
      right: auto;
      left: 4px;
    }
    #rx-tuck-tab[data-edge="seam"] .rx-tuck-amber-dot {
      top: -5px;
      right: auto;
      left: 50%;
      transform: translateX(-50%);
    }

    #rx-unlock-pill {
      position: fixed;
      top: max(12px, env(safe-area-inset-top, 0px));
      left: 50%;
      transform: translateX(-50%) translateY(-8px) scale(0.96);
      z-index: 29;
      height: 34px;
      padding: 0 14px;
      border-radius: 9999px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(16, 18, 24, 0.84);
      backdrop-filter: blur(26px) saturate(180%);
      -webkit-backdrop-filter: blur(26px) saturate(180%);
      box-shadow: inset 0 0.5px 0 rgba(255, 255, 255, 0.22), 0 10px 28px rgba(0, 0, 0, 0.48);
      color: #f6f7fb;
      font: 600 12.5px/1 var(--rx-rounded);
      display: none;
      align-items: center;
      gap: 7px;
      cursor: pointer;
      opacity: 0;
      pointer-events: none;
      transition: opacity 180ms var(--rx-out), transform 200ms var(--rx-out);
      white-space: nowrap;
    }
    #rx-unlock-pill.show {
      display: inline-flex;
      opacity: 1;
      pointer-events: auto;
      transform: translateX(-50%) translateY(0) scale(1);
    }

    #rx-fold-veil {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: 50vh;
      z-index: 29;
      background: rgba(12, 15, 22, 0.94);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      pointer-events: none;
      opacity: 0;
      transition: opacity 120ms ease;
    }
    #rx-fold-veil.show { opacity: 1; }

    .rx-mini-pad {
      position: absolute;
      left: 50%;
      top: 4px;
      bottom: 4px;
      transform: translateX(-50%);
      width: min(230px, 34%);
      min-width: 120px;
      z-index: 8;
      border-radius: 12px;
      background: rgba(30, 34, 44, 0.86);
      border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow: inset 0 1px 8px rgba(0, 0, 0, 0.36), 0 4px 16px rgba(0, 0, 0, 0.3);
      display: grid;
      place-items: center;
      overflow: hidden;
      touch-action: none;
    }
    .rx-mini-pad.drag-locked {
      border-color: rgba(92, 160, 255, 0.88);
      box-shadow: inset 0 0 20px rgba(59, 130, 246, 0.28), 0 0 12px rgba(59, 130, 246, 0.45);
    }
    .rx-mini-pad-hint {
      font: 600 10.5px/1.2 var(--rx-rounded);
      color: rgba(244, 245, 248, 0.42);
      pointer-events: none;
      letter-spacing: 0.02em;
    }
    .rx-pop-cust-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 8px;
      border-radius: 11px;
      background: rgba(255, 255, 255, 0.04);
      font: 500 12.5px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
    }
    .rx-pop-cust-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .rx-pop-mini-btn {
      min-width: 26px;
      height: 26px;
      padding: 0 7px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.08);
      color: #f4f5f8;
      font: 600 11.5px/1 var(--rx-rounded);
      cursor: pointer;
    }
    .rx-pop-mini-btn:hover { background: rgba(255, 255, 255, 0.16); }
    .rx-pop-mini-btn.active { background: rgba(92, 140, 255, 0.35); border-color: rgba(92, 140, 255, 0.65); }
    @media (prefers-reduced-motion: reduce) {
      #rx-toolbar, #rx-toolbar.tucking, #rx-toolbar.unfurling-shell, #rx-toolbar.unfurling-icons .rx-tb-zone,
      #rx-dock-preview, #rx-unlock-pill, #rx-fold-veil, .rx-tb-btn {
        transition: none !important;
        animation: none !important;
      }
      .rx-tb-btn:active { transform: none !important; }
    }
    #rx-hinge-gutter {
      position: fixed;
      left: 0;
      right: 0;
      top: calc(50vh - 7px);
      height: 14px;
      background: #070709;
      z-index: 21;
      display: none;
      pointer-events: none;
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.06), inset 0 -1px 0 rgba(255,255,255,0.06);
    }
    body.reflex-posture-clamshell #rx-hinge-gutter { display: block; }

    #rx-drag-pill {
      position: fixed;
      top: max(12px, env(safe-area-inset-top, 0px));
      left: 50%;
      transform: translateX(-50%) translateY(-8px) scale(0.96);
      z-index: 28;
      height: 34px;
      padding: 0 14px;
      border-radius: 9999px;
      border: 1px solid rgba(92, 160, 255, 0.5);
      background: rgba(22, 34, 62, 0.78);
      backdrop-filter: blur(28px) saturate(180%);
      -webkit-backdrop-filter: blur(28px) saturate(180%);
      box-shadow: inset 0 0.5px 0 rgba(255, 255, 255, 0.25), 0 10px 30px rgba(0, 0, 0, 0.42);
      color: #f4f7ff;
      font: 600 12px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      cursor: pointer;
      opacity: 0;
      pointer-events: none;
      transition: opacity 200ms var(--rx-out), transform 220ms var(--rx-out);
      white-space: nowrap;
    }
    #rx-drag-pill.show {
      opacity: 1;
      pointer-events: auto;
      transform: translateX(-50%) translateY(0) scale(1);
    }

    #rx-drag-frame {
      position: fixed;
      inset: 6px;
      border-radius: 20px;
      border: 1.5px solid rgba(92, 160, 255, 0.78);
      box-shadow: inset 0 0 24px rgba(59, 130, 246, 0.22), 0 0 18px rgba(59, 130, 246, 0.35);
      pointer-events: none;
      z-index: 25;
      opacity: 0;
      transition: opacity 200ms var(--rx-out);
    }
    #rx-drag-frame.active { opacity: 1; }

    .rx-peek-close {
      height: 28px;
      padding: 0 11px;
      border: 0;
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.14);
      color: #fff;
      font: 600 11.5px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
      cursor: pointer;
    }
    .rx-peek-close:active { transform: scale(0.96); }
    #rx-hotbar {
      position: fixed;
      left: 50%;
      bottom: 6px;
      transform: translateX(-50%);
      z-index: 26;
      max-width: calc(100vw - 14px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
      display: none;
      align-items: center;
      gap: 7px;
      transition: opacity 220ms var(--rx-out), transform 280ms var(--rx-out);
      user-select: none;
      -webkit-user-select: none;
    }
    body.reflex-nimvo-active:not(.reflex-hotbar-collapsed) #rx-hotbar {
      display: flex;
    }
    body.reflex-keydeck-open #rx-hotbar {
      opacity: 0;
      pointer-events: none;
      transform: translateX(-50%) translateY(14px) scale(0.96);
    }
    .rx-capsule {
      height: 38px;
      padding: 0 5px;
      border-radius: 9999px;
      display: inline-flex;
      align-items: center;
      gap: 1px;
      flex: none;
    }
    .rx-capsule.scroll-cap {
      flex: 1 1 auto;
      min-width: 0;
      max-width: min(620px, calc(100vw - 260px));
      overflow-x: auto;
      scrollbar-width: none;
      padding: 0 8px;
    }
    .rx-capsule.scroll-cap::-webkit-scrollbar { display: none; }
    @media (max-width: 680px) {
      #rx-hotbar { gap: 5px; }
      .rx-capsule { height: 36px; padding: 0 4px; }
      .rx-capsule.scroll-cap { max-width: calc(100vw - 230px); padding: 0 6px; }
    }
    .rx-hb-btn {
      position: relative;
      flex: none;
      min-width: 30px;
      height: 30px;
      padding: 0 6px;
      margin: 0;
      border: 0;
      border-radius: 9999px;
      box-sizing: border-box;
      appearance: none;
      -webkit-appearance: none;
      background: transparent;
      color: rgba(244, 245, 248, 0.86);
      font: 500 11.5px/1 var(--rx-rounded);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      cursor: pointer;
      transition: background-color 140ms var(--rx-out), color 140ms var(--rx-out), transform 110ms var(--rx-out);
    }
    .rx-hb-btn:hover { background: rgba(255, 255, 255, 0.09); color: #fff; }
    .rx-hb-btn:active { transform: scale(0.95); }
    .rx-hb-btn svg { width: 15px; height: 15px; display: block; flex: none; }
    .rx-hb-btn.on {
      background: rgba(59, 130, 246, 0.85);
      color: #fff;
      box-shadow: 0 0 12px rgba(59, 130, 246, 0.45);
    }
    .rx-hb-btn.soft-on {
      background: transparent;
      color: rgba(244, 245, 248, 0.92);
    }
    .rx-hb-btn.cam-on {
      background: rgba(64, 209, 135, 0.24);
      color: var(--rx-tone-done);
    }
    .rx-hb-btn.mic-live {
      background: var(--rx-tone-mic);
      color: #fff;
      box-shadow: 0 0 12px rgba(255, 138, 43, 0.55);
    }
    .rx-hb-btn.app-pill {
      height: 30px;
      min-width: 28px;
      padding: 0 6px;
      border-radius: 9999px;
      background: transparent;
      border: 0;
      color: rgba(244, 245, 248, 0.88);
      font: 600 11.5px/1 var(--rx-rounded);
    }

    .rx-agent-bead-btn { width: 30px; height: 30px; padding: 0; }
    .rx-bead {
      width: 8px;
      height: 8px;
      border-radius: 9999px;
      background: var(--rx-tone-working);
      box-shadow: 0 0 10px rgba(92, 140, 255, 0.78), 0 0 3px var(--rx-tone-working);
      animation: rx-bead-breathe 2.8s ease-in-out infinite;
    }
    .rx-bead.blocked {
      background: var(--rx-tone-blocked);
      box-shadow: 0 0 0 2.5px rgba(255, 176, 33, 0.28), 0 0 8px rgba(255, 176, 33, 0.65);
      animation: none;
    }
    .rx-bead.done {
      background: var(--rx-tone-done);
      box-shadow: 0 0 8px rgba(64, 209, 135, 0.65);
      animation: none;
    }
    .rx-bead-count {
      position: absolute;
      top: 1px;
      right: 1px;
      min-width: 12px;
      height: 12px;
      padding: 0 3px;
      border-radius: 9999px;
      background: var(--rx-tone-blocked);
      color: #111;
      font: 700 8.5px/12px var(--rx-rounded);
      text-align: center;
    }
    @keyframes rx-bead-breathe {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.55; transform: scale(0.9); }
    }

    /* A mouse switches the toast to a top anchor, even on a touch tablet. */
    body.reflex-nimvo-active:not(.reflex-hotbar-collapsed):not(.reflex-keydeck-open)
      :is(#rx-popover, #rx-peek-sheet, .reflex-touch #rx-cam-toast) {
      bottom: calc(6px + var(--rx-toolbar-clearance, 72px));
    }
    #rx-hotbar.rx-idle:not(:active):not(:has(:focus-visible)) { opacity: 0.82; }
    #rx-hotbar-collapse {
      position: absolute;
      left: 50%;
      transform: translateX(-50%);
      bottom: 100%;
      width: 104px;
      height: 28px;
      border: 0;
      padding: 0;
      background: transparent;
      touch-action: none;
      cursor: grab;
    }
    #rx-hotbar-collapse::after {
      content: "";
      display: block;
      margin: auto;
      width: 38px;
      height: 4px;
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.72);
      box-shadow: 0 1px 4px #0008;
    }
    @media (max-width: 560px) {
      body { --rx-toolbar-clearance: 128px; }
      #rx-hotbar {
        width: 100%;
        flex-wrap: wrap;
        justify-content: center;
      }
      #rx-hotbar .rx-capsule { height: 46px; padding: 0 2px; }
      #rx-hotbar .rx-hb-btn svg { width: 18px; height: 18px; }
      #rx-hotbar .rx-hb-btn { min-width: clamp(38px, 12vw, 48px); height: 40px; }
      #rx-hotbar .scroll-cap {
        order: 3;
        flex: 0 1 auto;
        box-sizing: border-box;
        max-width: 100%;
        touch-action: pan-x;
      }
    }
    #rx-hotbar-pill {
      touch-action: none;
      position: fixed;
      left: 50%;
      bottom: 10px;
      transform: translateX(-50%);
      z-index: 26;
      height: 26px;
      padding: 0 16px;
      border-radius: 9999px;
      border: 1px solid var(--rx-glass-rim);
      background: var(--rx-glass-capsule);
      backdrop-filter: blur(24px) saturate(160%);
      -webkit-backdrop-filter: blur(24px) saturate(160%);
      box-shadow: inset 0 0.5px 0 var(--rx-glass-rim-top), 0 8px 24px rgba(0, 0, 0, 0.4);
      display: none;
      align-items: center;
      gap: 7px;
      color: rgba(244, 245, 248, 0.78);
      font: 600 11px/1 var(--rx-rounded);
      cursor: pointer;
    }
    body.reflex-nimvo-active.reflex-hotbar-collapsed:not(.reflex-keydeck-open) #rx-hotbar-pill {
      display: inline-flex;
    }
    #rx-hotbar-pill .bar {
      width: 28px;
      height: 3.5px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.45);
    }

    #rx-popover,
    #rx-peek-sheet {
      position: fixed;
      z-index: 30;
      min-width: 248px;
      max-width: min(340px, calc(100vw - 24px));
      padding: 8px;
      border-radius: 20px;
      background: rgba(24, 26, 34, 0.86);
      backdrop-filter: blur(30px) saturate(180%);
      -webkit-backdrop-filter: blur(30px) saturate(180%);
      border: 1px solid var(--rx-glass-rim);
      box-shadow: inset 0 0.5px 0 var(--rx-glass-rim-top), 0 18px 48px rgba(0, 0, 0, 0.52);
      color: #f4f5f8;
      display: none;
      flex-direction: column;
      gap: 4px;
    }
    #rx-popover.open,
    #rx-peek-sheet.open { display: flex; }
    #rx-popover {
      left: 50%;
      bottom: 66px;
      transform: translateX(-50%);
    }
    #rx-peek-sheet {
      right: max(12px, env(safe-area-inset-right, 0px));
      bottom: 66px;
      width: min(340px, calc(100vw - 24px));
      padding: 12px;
      gap: 10px;
    }
    .rx-pop-title {
      padding: 4px 8px 6px;
      font: 700 11px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: rgba(244, 245, 248, 0.48);
    }
    .rx-pop-row {
      width: 100%;
      min-height: 36px;
      padding: 7px 10px;
      border: 0;
      border-radius: 12px;
      background: transparent;
      color: #f4f5f8;
      font: 500 13px/1.25 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      text-align: left;
      cursor: pointer;
    }
    .rx-pop-row:hover { background: rgba(255, 255, 255, 0.08); }
    .rx-pop-row.active { background: rgba(92, 140, 255, 0.2); color: #a8c4ff; }
    .rx-pop-row small { color: rgba(244, 245, 248, 0.52); font-size: 11px; text-align: right; }
    .rx-peek-card {
      padding: 10px 12px;
      border-radius: 14px;
      background: #151518;
      border: 1px solid rgba(255, 255, 255, 0.09);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .rx-peek-card b { font-size: 13.5px; }
    .rx-peek-card p { margin: 0; font-size: 12.5px; color: rgba(240, 240, 243, 0.68); line-height: 1.4; }
    .rx-peek-ask {
      display: flex;
      gap: 6px;
      padding: 2px 2px 2px 13px;
      border-radius: 9999px;
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(255, 255, 255, 0.12);
    }
    .rx-peek-ask input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: #fff; font-size: 13px; }
    .rx-peek-ask button { height: 36px; padding: 0 17px; border: 0; border-radius: 9999px; background: var(--rx-tone-working); color: #fff; font: 600 12px/1 var(--rx-rounded); cursor: pointer; }
    .rx-thinking-line { height: 2px; border-radius: 99px; overflow: hidden; background: rgba(158, 122, 255, 0.16); position: relative; }
    .rx-thinking-line::after { content: ""; position: absolute; inset: 0; width: 40%; background: linear-gradient(90deg, transparent, var(--rx-tone-route), transparent); animation: rx-think 0.9s ease-in-out infinite; }
    @keyframes rx-think { from { transform: translateX(-100%); } to { transform: translateX(350%); } }

    #rx-trackpad-deck {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      height: 44vh;
      min-height: 220px;
      max-height: 390px;
      z-index: 24;
      padding: 8px 10px 10px;
      border-radius: 26px 26px 0 0;
      background: var(--rx-deck-shell);
      backdrop-filter: blur(32px) saturate(160%);
      -webkit-backdrop-filter: blur(32px) saturate(160%);
      border-top: 1px solid var(--rx-glass-rim);
      box-shadow: inset 0 1px 0 var(--rx-glass-rim-top), 0 -10px 32px rgba(0, 0, 0, 0.42);
      display: none;
      flex-direction: column;
      gap: 8px;
      user-select: none;
      -webkit-user-select: none;
      touch-action: none;
    }
    body.reflex-trackpad-deck-open:not(.reflex-keydeck-open) #rx-trackpad-deck { display: flex; }
    body.reflex-posture-clamshell #rx-trackpad-deck { height: calc(50vh - 7px); max-height: none; border-radius: 0; }
    .rx-tp-body { flex: 1; min-height: 0; display: flex; gap: 8px; }
    .rx-tp-well {
      position: relative;
      flex: 1;
      border-radius: 16px;
      background: rgba(38, 41, 50, 0.72);
      border: 1px solid var(--rx-deck-well-rim);
      box-shadow: inset 0 1px 6px rgba(0, 0, 0, 0.32);
      overflow: hidden;
      display: grid;
      place-items: center;
      touch-action: none;
    }
    .rx-tp-well.drag-locked {
      border-color: rgba(92, 160, 255, 0.85);
      box-shadow: inset 0 0 24px rgba(59, 130, 246, 0.25), 0 0 14px rgba(59, 130, 246, 0.42);
    }
    .rx-tp-hint { font: 500 12.5px/1.3 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; color: rgba(244, 245, 248, 0.36); pointer-events: none; text-align: center; }
    .rx-pad-halo {
      position: absolute;
      width: 44px;
      height: 44px;
      border-radius: 9999px;
      background: rgba(59, 130, 246, 0.36);
      border: 1.5px solid rgba(92, 160, 255, 0.75);
      transform: translate(-50%, -50%) scale(0.7);
      opacity: 0;
      pointer-events: none;
      transition: opacity 120ms ease-out, transform 120ms ease-out;
    }
    .rx-pad-halo.on { opacity: 1; transform: translate(-50%, -50%) scale(1); }
    /* Keep the desktop sharp. Blur only the floating controls. */
    #rx-quick, .rx-capsule {
      color-scheme: light dark;
      --glass: rgb(26 26 29 / 62%);
      --solid: #222225;
      --line: #fff3;
      --edge: #ffffff38;
      --secondary: #ffffffce;
      --selection: #ffffff24;
      --ink: #fff;
      --caret: #64b5ff;
      color: var(--ink);
      border: 1px solid var(--edge);
      background: linear-gradient(150deg, #ffffff1a, transparent 36%, #ffffff06), var(--glass);
      -webkit-backdrop-filter: saturate(180%) blur(28px);
      backdrop-filter: saturate(180%) blur(28px);
    }
    @media (prefers-color-scheme: light) {
      #rx-quick, .rx-capsule {
        --glass: rgb(250 250 252 / 64%);
        --solid: #f4f4f6;
        --line: #0002;
        --edge: #ffffffa6;
        --secondary: #28282ed9;
        --selection: #fff9;
        --ink: #111114;
        --caret: #007aff;
      }
    }
    .rx-capsule {
      box-shadow: inset 0 1px 0 #ffffff40, 0 2px 10px #0002;
    }
    .rx-hb-btn:not(.on, .mic-live, .cam-on) { color: inherit; }
    .rx-hb-btn:not(.on, .mic-live, .cam-on):hover { background: var(--selection); }
    #rx-quick {
      width: min(480px, calc(100vw - 24px));
      max-height: min(392px, 66dvh);
      margin: max(10dvh, env(safe-area-inset-top)) auto auto;
      padding: 0 8px 8px;
      overflow: hidden;
      border-radius: 28px;
      box-shadow: inset 0 1px 0 #ffffff52, inset 0 -1px 0 #ffffff12,
        0 0 0 1px #00000014, 0 2px 6px #0001, 0 18px 54px -8px #0005;
    }
    #rx-quick::backdrop { background: rgb(0 0 0 / 6%); }
    #rx-quick[open] { display: flex; flex-direction: column; }
    #rx-quick header, #rx-quick button { display: flex; align-items: center; gap: 10px; }
    #rx-quick header { flex: none; min-height: 60px; margin: 0 5px 0 11px; color: var(--secondary); }
    #rx-quick input {
      flex: 1; min-width: 0; padding: 0; margin: 0;
      background: transparent; border: 0; box-shadow: none; outline: none;
      font-size: 21px; font-weight: 400; letter-spacing: -0.45px;
      color: var(--ink); caret-color: var(--caret);
      appearance: none; -webkit-appearance: none;
    }
    #rx-quick input::placeholder { color: var(--secondary); }
    #rx-quick input::-webkit-search-cancel-button { display: none; }
    #rx-quick button {
      color: inherit; background: transparent; cursor: pointer;
      border: 0; border-radius: 14px; min-height: 44px; padding: 0 10px;
      font-size: 16px; letter-spacing: -0.25px; font-weight: 500;
    }
    #rx-quick header button { justify-content: center; margin-right: -6px; width: 44px; }
    #rx-quick header button svg { background: var(--line); border-radius: 50%; padding: 5px; }
    #rx-quick p {
      margin: 0 10px; padding: 10px 2px 6px; line-height: 17px; border-top: 1px solid var(--line);
      font-size: 13px; font-weight: 550; color: var(--secondary);
    }
    #rx-quick section { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; }
    #rx-quick section::-webkit-scrollbar { display: none; }
    #rx-quick section button { width: 100%; min-height: 48px; text-align: start; }
    #rx-quick section button:is([aria-selected="true"], :active, :focus-visible) {
      background: var(--selection); box-shadow: inset 0 0 0 1px var(--edge);
    }
    #rx-quick [aria-selected="true"]::after { content: '↩' / ''; margin-left: auto; font-size: 18px; color: var(--secondary); }
    #rx-quick img { width: 36px; height: 36px; flex: none; }
    #rx-quick section span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
      #rx-quick, .rx-capsule { background: var(--solid); -webkit-backdrop-filter: none; backdrop-filter: none; }
    }
    @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
      #rx-quick, .rx-capsule { background: var(--solid); }
    }
    @media (prefers-reduced-motion: no-preference) {
      #rx-quick[open] { animation: rx-quick-in 180ms var(--rx-out); }
      @keyframes rx-quick-in { from { opacity: 0; transform: translateY(5px) scale(.97); } }
    }
    .rx-tp-dock { display: flex; align-items: center; justify-content: space-between; padding: 0 4px; }
    .rx-tp-thumb { width: 44px; height: 44px; border-radius: 9999px; border: 1px solid var(--rx-glass-rim); background: var(--rx-glass-capsule); color: #f4f5f8; display: inline-grid; place-items: center; cursor: pointer; }
    .rx-tp-thumb.mic { background: var(--rx-tone-working); border-color: transparent; box-shadow: 0 0 18px rgba(92, 140, 255, 0.55); }

    #rx-keydeck-host { position: fixed; left: 0; right: 0; bottom: 0; z-index: 27; display: none; }
    body.reflex-keydeck-open #rx-keydeck-host,
    body.reflex-posture-clamshell.reflex-keydeck-open #rx-keydeck-host { display: block; }
    body.reflex-posture-clamshell #rx-keydeck-host .rkbd {
      border-radius: 0;
      height: calc(50vh - 7px);
      justify-content: flex-start;
      gap: 7px;
      --key-h: 50px;
      --key-bottom-h: 52px;
      --key-media-h: 32px;
      --key-gap-x: 2px;
      --key-gap-y: 2px;
    }
    body.reflex-posture-clamshell #rx-keydeck-host .rkbd-well {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: center;
    }

    #rx-keydeck-host .rkbd {
      position: relative; display: flex; flex-direction: column; gap: 6px;
      padding: 6px 8px 8px; border-radius: 22px 22px 0 0;
      background: var(--rx-deck-shell); backdrop-filter: blur(24px) saturate(1.3); -webkit-backdrop-filter: blur(24px) saturate(1.3);
      border-top: 0.75px solid var(--rx-glass-rim); box-shadow: inset 0 0.5px 0 var(--rx-glass-rim-top), 0 -4px 16px rgba(0, 0, 0, 0.18);
      color: var(--rx-key-ink); user-select: none; -webkit-user-select: none; touch-action: none;
      --key-h: 44px; --key-bottom-h: 45px; --key-media-h: 28px; --key-gap-x: 2px; --key-gap-y: 2px;
      --key-radius: 7px; --key-font: 17.5px; --key-num-font: 15px; --key-num-sub-font: 9.5px;
      --key-word-font: 11px; --key-special-font: 14.5px; --sub-font: 8.5px; --icon-size: 17px; --sub-icon-size: 10px;
    }
    #rx-keydeck-host .rkbd[data-variant="clamshell"] {
      border-radius: 20px 20px 0 0; --key-h: 42px; --key-bottom-h: 44px; --key-media-h: 28px;
      --key-gap-x: 2px; --key-gap-y: 2px; --key-radius: 6.5px; --key-font: 15px;
      --key-num-font: 13.5px; --key-num-sub-font: 9px; --key-word-font: 10.5px; --key-special-font: 13.5px; --icon-size: 15.5px;
    }
    #rx-keydeck-host .rkbd-dictation-pill {
      position: absolute; left: 12px; right: 12px; bottom: calc(100% + 8px); height: 44px;
      padding: 0 8px 0 14px; border-radius: 9999px; background: var(--rx-glass-capsule);
      backdrop-filter: blur(28px) saturate(180%); -webkit-backdrop-filter: blur(28px) saturate(180%);
      border: 1px solid var(--rx-glass-rim); box-shadow: inset 0 0.5px 0 var(--rx-glass-rim-top), 0 10px 30px rgba(0,0,0,0.42);
      display: flex; align-items: center; gap: 10px; z-index: 25;
    }
    #rx-keydeck-host .rkbd-wave { flex: none; width: 20px; height: 16px; display: inline-flex; align-items: center; justify-content: space-between; }
    #rx-keydeck-host .rkbd-wave i { display: block; width: 3px; height: 10px; border-radius: 99px; background: var(--rx-tone-working); }
    #rx-keydeck-host .rkbd-dictation-text { flex: 1; min-width: 0; font: 400 14px/1.2 -apple-system, system-ui, sans-serif; color: var(--rx-key-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #rx-keydeck-host .rkbd-dictation-lang { flex: none; height: 26px; padding: 0 11px; border-radius: 9999px; background: rgba(255,255,255,0.12); border: 1px solid var(--rx-glass-rim); color: var(--rx-key-ink); font: 600 12px/1 -apple-system, system-ui, sans-serif; }
    #rx-keydeck-host .rkbd-grabber { display: flex; justify-content: center; padding: 2px 0 0; cursor: pointer; }
    #rx-keydeck-host .rkbd-grabber span { width: 36px; height: 3.5px; border-radius: 99px; background: rgba(255,255,255,0.22); }
    #rx-keydeck-host .rkbd-accessory { height: 44px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 2px; }
    #rx-keydeck-host .rkbd-acc-group { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
    #rx-keydeck-host .rkbd-acc-group.left { flex: 1 1 auto; overflow: hidden; }
    #rx-keydeck-host .rkbd-acc-group.right { flex: none; }
    #rx-keydeck-host .rkbd-acc-btn { flex: none; width: 36px; height: 36px; padding: 0; margin: 0; line-height: 1; box-sizing: border-box; appearance: none; -webkit-appearance: none; border-radius: 9999px; display: inline-flex; align-items: center; justify-content: center; color: var(--rx-key-ink); background: rgba(255,255,255,0.08); border: 1px solid var(--rx-key-rim); cursor: pointer; }
    #rx-keydeck-host .rkbd-acc-btn svg { width: 17px; height: 17px; display: block; flex: none; }
    #rx-keydeck-host .rkbd-acc-btn.active { background: var(--rx-tone-working); color: #fff; border-color: transparent; }
    #rx-keydeck-host .rkbd-acc-btn.clamshell-mic { width: 36px; height: 36px; background: #fff; color: #121318; border-color: transparent; }
    #rx-keydeck-host .rkbd-acc-btn.mic-live { background: var(--rx-tone-mic); color: #fff; border-color: transparent; box-shadow: 0 0 16px rgba(255,138,43,0.65); }
    #rx-keydeck-host .rkbd-app-capsule { flex: 1; min-width: 0; max-width: 300px; height: 36px; padding: 0 4px 0 6px; border-radius: 9999px; background: var(--rx-glass-capsule); border: 1px solid var(--rx-glass-rim); display: inline-flex; align-items: center; gap: 4px; }
    #rx-keydeck-host .rkbd-app-capsule.compressed { flex: 0 1 auto; max-width: 132px; }
    #rx-keydeck-host .rkbd-app-ico { flex: none; width: 24px; height: 24px; border-radius: 7px; background: rgba(92,140,255,0.2); color: #8cb2ff; display: inline-flex; align-items: center; justify-content: center; line-height: 1; }
    #rx-keydeck-host .rkbd-app-ico svg { width: 14px; height: 14px; display: block; flex: none; }
    #rx-keydeck-host .rkbd-sc-btn { flex: 1; min-width: 0; height: 28px; padding: 0 8px; margin: 0; border: 0; border-radius: 9999px; background: transparent; display: inline-flex; align-items: center; justify-content: center; font: 600 13px/1 var(--rx-rounded); color: var(--rx-key-ink); cursor: pointer; }
    #rx-keydeck-host .rkbd-sc-chev { flex: none; width: 26px; height: 26px; padding: 0; margin: 0; line-height: 1; border: 0; border-radius: 9999px; background: transparent; color: var(--rx-key-sub); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
    #rx-keydeck-host .rkbd-sc-chev svg { width: 14px; height: 14px; display: block; flex: none; }
    #rx-keydeck-host .rkbd-commit-capsule { height: 36px; padding: 2px 3px 2px 5px; border-radius: 9999px; background: var(--rx-glass-capsule); border: 1px solid var(--rx-glass-rim); display: inline-flex; align-items: center; gap: 4px; }
    #rx-keydeck-host .rkbd-commit-btn { width: 30px; height: 30px; padding: 0; margin: 0; line-height: 1; border: 0; border-radius: 9999px; background: transparent; color: var(--rx-key-ink); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
    #rx-keydeck-host .rkbd-commit-btn svg { width: 16px; height: 16px; display: block; flex: none; }
    #rx-keydeck-host .rkbd-commit-btn.ok { width: 32px; height: 32px; background: #fff; color: #121318; }
    #rx-keydeck-host .rkbd-lang-chip { flex: none; height: 36px; padding: 0 11px; margin: 0; border-radius: 9999px; background: rgba(255,255,255,0.08); border: 1px solid var(--rx-key-rim); display: inline-flex; align-items: center; justify-content: center; font: 600 12px/1 var(--rx-rounded); color: var(--rx-key-ink); cursor: pointer; white-space: nowrap; }
    #rx-keydeck-host .rkbd-action-strip { flex: 0 1 auto; min-width: 0; max-width: 100%; height: 36px; display: inline-flex; align-items: center; gap: 4px; padding: 3px 4px; border-radius: 12px; background: var(--rx-deck-well); border: 1px solid var(--rx-deck-well-rim); box-sizing: border-box; }
    #rx-keydeck-host .rkbd-action-scroll { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 5px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; -webkit-overflow-scrolling: touch; }
    #rx-keydeck-host .rkbd-action-scroll::-webkit-scrollbar { display: none; }
    #rx-keydeck-host .rkbd-action-scroll.fade-right:not(.fade-left) { -webkit-mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 18px), transparent 100%); mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 18px), transparent 100%); }
    #rx-keydeck-host .rkbd-action-scroll.fade-left:not(.fade-right) { -webkit-mask-image: linear-gradient(to right, transparent 0, #000 18px, #000 100%); mask-image: linear-gradient(to right, transparent 0, #000 18px, #000 100%); }
    #rx-keydeck-host .rkbd-action-scroll.fade-left.fade-right { -webkit-mask-image: linear-gradient(to right, transparent 0, #000 16px, #000 calc(100% - 16px), transparent 100%); mask-image: linear-gradient(to right, transparent 0, #000 16px, #000 calc(100% - 16px), transparent 100%); }
    #rx-keydeck-host .rkbd-action-chip { flex: none; height: 28px; padding: 0 9px; margin: 0; border-radius: 8px; border: 1px solid var(--rx-key-rim); background: rgba(255,255,255,0.07); color: var(--rx-key-ink); font: 600 12px/1 var(--rx-rounded); letter-spacing: 0.01em; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; gap: 4px; box-sizing: border-box; appearance: none; -webkit-appearance: none; cursor: pointer; }
    #rx-keydeck-host .rkbd-action-chip:hover, #rx-keydeck-host .rkbd-action-chip:active { background: rgba(255,255,255,0.14); }
    #rx-keydeck-host .rkbd-action-chip svg { width: 13px; height: 13px; display: block; flex: none; }
    #rx-keydeck-host .rkbd-action-chip.custom { border-color: rgba(92,140,255,0.36); background: rgba(92,140,255,0.14); }
    #rx-keydeck-host .rkbd-action-chip.add { width: 28px; padding: 0; background: rgba(92,140,255,0.2); border-color: rgba(92,140,255,0.44); color: #8cb2ff; }
    #rx-keydeck-host .rkbd-action-chip.add svg { width: 14px; height: 14px; }
    #rx-keydeck-host .rkbd-shortcut-drawer { display: flex; align-items: center; gap: 6px; padding: 4px 2px 2px; overflow-x: auto; scrollbar-width: none; }
    #rx-keydeck-host .rkbd-shortcut-drawer::-webkit-scrollbar { display: none; }
    #rx-keydeck-host .rkbd-drawer-chip { flex: none; height: 30px; padding: 0 11px; margin: 0; border-radius: 9999px; background: var(--rx-key-mod); border: 1px solid var(--rx-key-rim); color: var(--rx-key-ink); font: 600 12.5px/1 var(--rx-rounded); display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; cursor: pointer; }
    #rx-keydeck-host .rkbd-drawer-chip.add { background: rgba(92,140,255,0.18); border-color: rgba(92,140,255,0.45); color: #8cb2ff; }
    #rx-keydeck-host .rkbd-popover { position: absolute; bottom: calc(100% + 8px); z-index: 30; min-width: 230px; max-width: min(300px, calc(100vw - 24px)); padding: 6px; border-radius: 18px; background: #181a22; backdrop-filter: blur(28px) saturate(180%); -webkit-backdrop-filter: blur(28px) saturate(180%); border: 1px solid var(--rx-glass-rim); box-shadow: inset 0 0.5px 0 var(--rx-glass-rim-top), 0 16px 40px rgba(0, 0, 0, 0.44); display: flex; flex-direction: column; gap: 2px; }
    #rx-keydeck-host .rkbd-more-menu { left: 10px; }
    #rx-keydeck-host .rkbd[data-variant="clamshell"] .rkbd-more-menu { left: auto; right: 10px; }
    #rx-keydeck-host .rkbd-mic-menu { right: 10px; }
    #rx-keydeck-host .rkbd-pop-item { width: 100%; min-height: 36px; padding: 7px 11px; border: 0; border-radius: 11px; background: transparent; display: flex; align-items: center; justify-content: space-between; gap: 10px; text-align: left; color: var(--rx-key-ink); font: 500 13px/1.25 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; cursor: pointer; }
    #rx-keydeck-host .rkbd-pop-item:hover { background: rgba(255,255,255,0.1); }
    #rx-keydeck-host .rkbd-pop-item kbd { font: 600 11px/1 ui-monospace, monospace; padding: 3px 7px; border-radius: 6px; background: rgba(255,255,255,0.1); color: rgba(255,255,255,0.72); }
    #rx-keydeck-host .rkbd-shortcut-builder { position: absolute; left: 10px; right: 10px; bottom: calc(100% + 8px); z-index: 35; padding: 12px; border-radius: 22px; background: rgba(18, 21, 29, 0.94); backdrop-filter: blur(28px) saturate(180%); -webkit-backdrop-filter: blur(28px) saturate(180%); border: 1px solid var(--rx-glass-rim); box-shadow: inset 0 0.5px 0 var(--rx-glass-rim-top), 0 18px 48px rgba(0, 0, 0, 0.52); display: flex; flex-direction: column; gap: 9px; color: var(--rx-key-ink); }
    #rx-keydeck-host .rkbd-sb-head, #rx-keydeck-host .rkbd-sb-preview, #rx-keydeck-host .rkbd-sb-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    #rx-keydeck-host .rkbd-sb-pill { height: 30px; padding: 0 12px; border-radius: 9999px; background: rgba(255,255,255,0.1); border: 1px solid var(--rx-key-rim); color: var(--rx-key-ink); font: 600 12.5px/1 var(--rx-rounded); cursor: pointer; }
    #rx-keydeck-host .rkbd-sb-pill.primary { background: var(--rx-tone-working); color: #fff; border-color: transparent; }
    #rx-keydeck-host .rkbd-sb-mods { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; }
    #rx-keydeck-host .rkbd-sb-mod { height: 38px; border-radius: 9px; background: var(--rx-key-mod); border: 1px solid var(--rx-key-rim); color: var(--rx-key-ink); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; cursor: pointer; font: 600 10.5px/1 var(--rx-rounded); }
    #rx-keydeck-host .rkbd-sb-mod.on { background: var(--rx-key-glow); color: #fff; border-color: transparent; }
    #rx-keydeck-host .rkbd-sb-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3px; }
    #rx-keydeck-host .rkbd-sb-tab, #rx-keydeck-host .rkbd-sb-key { height: 30px; border-radius: 8px; background: rgba(255,255,255,0.06); border: 1px solid var(--rx-key-rim); color: var(--rx-key-ink); font: 600 12px/1 var(--rx-rounded); cursor: pointer; }
    #rx-keydeck-host .rkbd-sb-tab.on, #rx-keydeck-host .rkbd-sb-key.on { background: var(--rx-tone-working); color: #fff; border-color: transparent; }
    #rx-keydeck-host .rkbd-sb-keys { display: grid; grid-template-columns: repeat(auto-fill, minmax(42px, 1fr)); gap: 4px; max-height: 112px; overflow-y: auto; }
    #rx-keydeck-host .rkbd-sb-input { flex: 1; min-width: 0; height: 32px; padding: 0 10px; border-radius: 10px; background: rgba(255,255,255,0.07); border: 1px solid var(--rx-key-rim); color: #fff; font: 500 12.5px/1 -apple-system, system-ui, sans-serif; outline: none; }
    #rx-keydeck-host .rkbd-well { position: relative; box-sizing: border-box; padding: 3px; border-radius: 13px; background: var(--rx-deck-well); border: 0.75px solid var(--rx-deck-well-rim); box-shadow: none; }
    #rx-keydeck-host .rkbd-grid { display: flex; flex-direction: column; gap: var(--key-gap-y); touch-action: none; }
    #rx-keydeck-host .rkbd-row { display: flex; gap: var(--key-gap-x); align-items: flex-end; }
    @media (max-height: 500px) and (orientation: landscape) {
      #rx-keydeck-host .rkbd[data-variant] {
        --key-h: clamp(24px, 7dvh, 34px);
        --key-bottom-h: clamp(26px, 8dvh, 38px);
        --key-media-h: 22px;
        --key-font: 15px;
      }
    }
    #rx-keydeck-host .rkbd-key { position: relative; height: var(--key-h); min-width: 0; border-radius: var(--key-radius); background: var(--rx-key-bg); border: 0.75px solid var(--rx-key-rim); box-shadow: none; display: flex; align-items: center; justify-content: center; font: 500 var(--key-font)/1 var(--rx-rounded); color: var(--rx-key-ink); touch-action: none; }
    #rx-keydeck-host .rkbd-row.media-row .rkbd-key { height: var(--key-media-h); border-radius: 6px; background: var(--rx-key-mod); color: var(--rx-key-mod-ink); font: 500 10.5px/1 var(--rx-rounded); }
    #rx-keydeck-host .rkbd-row.media-row .rkbd-key .main.has-icon svg { width: 14px; height: 14px; opacity: 0.78; }
    #rx-keydeck-host .rkbd-row.bottom .rkbd-key { height: var(--key-bottom-h); }
    #rx-keydeck-host .rkbd-key.word { font: 500 var(--key-word-font)/1 var(--rx-rounded); }
    #rx-keydeck-host .rkbd-key.align-left { justify-content: flex-start; padding-left: 9px; }
    #rx-keydeck-host .rkbd-key.align-right { justify-content: flex-end; padding-right: 9px; }
    #rx-keydeck-host .rkbd-key.dual { flex-direction: column; justify-content: center; gap: 1.5px; }
    #rx-keydeck-host .rkbd-key.dual .main { font: 500 var(--key-num-font)/1 var(--rx-rounded); color: var(--rx-key-ink); }
    #rx-keydeck-host .rkbd-key.dual .dual-sub { font: 500 var(--key-num-sub-font)/1 var(--rx-rounded); color: var(--rx-key-sub); }
    #rx-keydeck-host .rkbd[data-shifted="1"] .rkbd-key.dual .main { opacity: 0.42; }
    #rx-keydeck-host .rkbd[data-shifted="1"] .rkbd-key.dual .dual-sub { color: #fff; opacity: 0.98; }
    #rx-keydeck-host .rkbd-arrow-stack { display: flex; flex-direction: column; gap: 2px; height: var(--key-bottom-h); min-width: 0; }
    #rx-keydeck-host .rkbd-row.bottom .rkbd-key.half { height: calc((var(--key-bottom-h) - 2px) / 2); border-radius: 6px; background: var(--rx-key-mod); color: var(--rx-key-mod-ink); }
    #rx-keydeck-host .rkbd-key.half .main.has-icon svg { width: 13px; height: 13px; }
    #rx-keydeck-host .rkbd-key.fn, #rx-keydeck-host .rkbd-key.mod, #rx-keydeck-host .rkbd-key.primary { background: var(--rx-key-mod); color: var(--rx-key-mod-ink); }
    #rx-keydeck-host .rkbd-key.space { color: var(--rx-key-mod-ink); }
    #rx-keydeck-host .rkbd-key .main { display: inline-flex; align-items: center; justify-content: center; pointer-events: none; }
    #rx-keydeck-host .rkbd-key .main.has-icon svg { width: var(--icon-size); height: var(--icon-size); }
    #rx-keydeck-host .rkbd-key .caps-led { position: absolute; top: 5px; left: 6px; width: 4.5px; height: 4.5px; border-radius: 99px; background: rgba(255,255,255,0.2); }
    #rx-keydeck-host .rkbd[data-caps="1"] .rkbd-key .caps-led { background: #60a5fa; box-shadow: 0 0 8px #3b82f6; }
    #rx-keydeck-host .rkbd-key.down { background: var(--rx-key-glow); color: #fff; border-color: rgba(255,255,255,0.28); box-shadow: 0 0 18px var(--rx-key-bloom), inset 0 1px 0 rgba(255,255,255,0.35); transform: scale(0.96); z-index: 2; }
    #rx-keydeck-host .rkbd-key.mod[data-state="on"] { background: rgba(92,140,255,0.85); color: #fff; border-color: transparent; }
    #rx-keydeck-host .rkbd-key.mod[data-state="locked"] { background: var(--rx-key-glow); color: #fff; border-color: transparent; box-shadow: inset 0 -2.5px 0 #fff, 0 0 14px var(--rx-key-bloom); }
    #rx-keydeck-host .rkbd-key .sub { position: absolute; font: 600 var(--sub-font)/1 ui-monospace, monospace; font-style: normal; opacity: 0.38; pointer-events: none; }
    #rx-keydeck-host .rkbd[data-flicks="0"] .rkbd-key .sub { opacity: 0; }
    #rx-keydeck-host .rkbd-callouts { position: absolute; inset: 0; pointer-events: none; z-index: 20; }
    #rx-keydeck-host .rkbd-callout { position: absolute; transform: translate(-50%, -100%); min-width: 44px; height: 44px; padding: 0 13px; border-radius: 12px; background: var(--rx-key-glow); color: #fff; font: 700 19px/44px var(--rx-rounded); text-align: center; box-shadow: 0 10px 26px rgba(0,0,0,0.42); }
    #rx-keydeck-host .rkbd-dictation-target { flex: none; padding: 3px 8px; border-radius: 999px; background: rgba(92,140,255,0.2); border: 0.75px solid rgba(92,140,255,0.42); color: #b7ceff; font: 600 11px/1 var(--rx-rounded); white-space: nowrap; }
    #rx-keydeck-host .rkbd-well { position: relative; box-sizing: border-box; }
    #rx-keydeck-host .rkbd-well.cmd-grid-open .rkbd-grid { opacity: 0; pointer-events: none; transition: opacity 180ms cubic-bezier(0.23, 1, 0.32, 1); }
    #rx-keydeck-host .rkbd-grid { transition: opacity 180ms cubic-bezier(0.23, 1, 0.32, 1); }
    #rx-keydeck-host .rkbd-cmd-grid { position: absolute; inset: 4px; z-index: 8; display: flex; flex-direction: column; gap: 7px; padding: 4px; border-radius: 12px; background: rgba(16, 19, 27, 0.94); backdrop-filter: blur(18px); opacity: 0; pointer-events: none; transition: opacity 180ms cubic-bezier(0.23, 1, 0.32, 1); }
    #rx-keydeck-host .rkbd-well.cmd-grid-open .rkbd-cmd-grid:not([hidden]) { opacity: 1; pointer-events: auto; }
    #rx-keydeck-host .rkbd-cmd-bar { display: flex; align-items: center; gap: 6px; flex: none; }
    #rx-keydeck-host .rkbd-cmd-search { flex: 1; min-width: 0; height: 32px; padding: 0 11px; border-radius: 9px; border: 0.75px solid var(--rx-key-rim); background: rgba(255,255,255,0.08); color: var(--rx-key-ink); font: 500 12.5px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; outline: none; }
    #rx-keydeck-host .rkbd-cmd-more,
    #rx-keydeck-host .rkbd-cmd-close { flex: none; width: 32px; height: 32px; border-radius: 9px; border: 0.75px solid var(--rx-key-rim); background: rgba(255,255,255,0.08); color: var(--rx-key-ink); font: 700 14px/1 system-ui, sans-serif; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
    #rx-keydeck-host .rkbd-cmd-close svg { width: 15px; height: 15px; display: block; }
    #rx-keydeck-host .rkbd-cmd-tiles { flex: 1; min-height: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; overflow-y: auto; overscroll-behavior: contain; align-content: start; }
    @media (max-width: 520px) { #rx-keydeck-host .rkbd-cmd-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    #rx-keydeck-host .rkbd-cmd-tile { min-height: 46px; padding: 7px 9px; border-radius: 10px; border: 0.75px solid var(--rx-key-rim); background: rgba(54, 58, 70, 0.88); color: var(--rx-key-ink); display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 3px; text-align: left; cursor: pointer; appearance: none; -webkit-appearance: none; transition: background-color 140ms ease, transform 110ms ease; }
    #rx-keydeck-host .rkbd-cmd-tile:active { transform: scale(0.97); background: var(--rx-key-glow); }
    #rx-keydeck-host .rkbd-cmd-tile.add { background: rgba(92,140,255,0.16); border-color: rgba(92,140,255,0.42); }
    #rx-keydeck-host .rkbd-cmd-tile.destructive .rkbd-cmd-name { color: #fca5a5; }
    #rx-keydeck-host .rkbd-cmd-name { font: 600 12.5px/1.15 var(--rx-rounded); color: var(--rx-key-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
    #rx-keydeck-host .rkbd-cmd-chord { font: 600 10.5px/1 ui-monospace, "SF Mono", monospace; color: var(--rx-key-sub); }
    #rx-keydeck-host .rkbd.with-minipad.cmd-grid-open .rkbd-minipad-slot { display: none; }
    #rx-keydeck-host .rkbd.with-minipad,
    body.reflex-posture-clamshell #rx-keydeck-host .rkbd.with-minipad { --key-h: 27px; --key-bottom-h: 29px; --key-media-h: 20px; --key-gap-y: 2px; }
    #rx-keydeck-host .rkbd-minipad-slot { position: relative; width: 52%; min-width: 196px; max-width: 340px; height: 68px; margin: 6px auto 2px; border-radius: 12px; background: rgba(30, 34, 44, 0.86); border: 1px solid var(--rx-glass-rim); box-shadow: inset 0 1px 8px rgba(0, 0, 0, 0.34); touch-action: none; overflow: hidden; display: flex; align-items: center; justify-content: center; }
    #rx-keydeck-host .rkbd-minipad-slot.drag-locked { border-color: rgba(92, 160, 255, 0.88); box-shadow: inset 0 0 20px rgba(59, 130, 246, 0.28), 0 0 12px rgba(59, 130, 246, 0.45); }
    #rx-keydeck-host .rkbd-minipad-slot::before { content: 'Mini Trackpad · Tap / 2-finger scroll'; font: 500 10px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; color: rgba(244,245,248,0.34); pointer-events: none; }
    #rx-keydeck-host [hidden] { display: none !important; }
    @media (prefers-reduced-motion: reduce) {
      .rx-bead, .rx-thinking-line::after { animation: none !important; }
      #rx-keydeck-host .rkbd-key.down, #rx-keydeck-host .rkbd-cmd-tile:active, .rx-hb-btn:active { transform: none !important; }
      #rx-keydeck-host .rkbd-cmd-grid, #rx-keydeck-host .rkbd-grid { transition: none !important; }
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
  let nativeInputReleased = false
  let softKbdWanted = false
  let manualSoftKbd = false
  let cursorIsText = false
  let lastPhysicalKeyAt = 0
  let pendingTextTapUntil = 0
  let pendingKbdCloseTimer = 0
  let vvBaselineH = typeof window !== 'undefined' ? window.visualViewport?.height || window.innerHeight || 0 : 0
  let sawSoftKbdShrink = false
  let swapCmdCtrl = false
  try {
    swapCmdCtrl = localStorage.getItem('reflex-swap-cmd-ctrl') === '1'
  } catch {}
  const cursorTextCache = new Map() // dataUrl -> boolean

  function isReadOnlyDesk() {
    return Boolean(document.getElementById('tools')?.classList.contains('read-only'))
  }

  function hasRecentPhysicalKey() {
    return window.reflexHardwareKeyboard || lastPhysicalKeyAt > 0 && performance.now() - lastPhysicalKeyAt < 60000
  }

  function applyCursorIsText(isText) {
    cursorIsText = Boolean(isText)
    if (cursorIsText && pendingTextTapUntil >= performance.now()) {
      pendingTextTapUntil = 0
      clearTimeout(pendingKbdCloseTimer)
      pendingKbdCloseTimer = 0
      if (!manualSoftKbd && !isReadOnlyDesk() && !hasRecentPhysicalKey()) {
        setTouchSoftKeyboard(true, false)
      }
    }
  }

  // Detect macOS I-beam text cursor from voxl's live cursor bitmap.
  // Only I-beam has a tall narrow bbox (aspect <= 0.62), thin center stem
  // (midW <= 0.55 * bw), and wider top & bottom serifs (>= 1.4 * midW).
  function analyzeCursorUrl(dataUrl) {
    if (!dataUrl || !dataUrl.startsWith('data:image/')) {
      applyCursorIsText(false)
      return
    }
    if (cursorTextCache.has(dataUrl)) {
      applyCursorIsText(cursorTextCache.get(dataUrl))
      return
    }
    if (typeof Image === 'undefined') return
    const img = new Image()
    img.onload = () => {
      try {
        const rawW = img.naturalWidth || img.width
        const rawH = img.naturalHeight || img.height
        if (!rawW || !rawH || rawW > 2048 || rawH > 2048) {
          cursorTextCache.set(dataUrl, false)
          applyCursorIsText(false)
          return
        }
        // Downscale high-DPR / pinch-zoomed cursor bitmaps cleanly so 3x+ screens work at any zoom.
        const scale = Math.min(1, 128 / Math.max(rawW, rawH))
        const w = Math.max(1, Math.round(rawW * scale))
        const h = Math.max(1, Math.round(rawH * scale))
        const cv = document.createElement('canvas')
        cv.width = w
        cv.height = h
        const ctx = cv.getContext('2d', {willReadFrequently: true})
        if (!ctx) return
        ctx.drawImage(img, 0, 0, w, h)
        const d = ctx.getImageData(0, 0, w, h).data
        let minX = w,
          maxX = -1,
          minY = h,
          maxY = -1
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
          applyCursorIsText(false)
          return
        }
        const midStart = minY + Math.floor(bh * 0.35)
        const midEnd = minY + Math.ceil(bh * 0.65)
        let midSum = 0,
          midN = 0
        for (let y = midStart; y <= Math.min(maxY, midEnd); y++) {
          midSum += rowW[y]
          midN++
        }
        const midW = midN ? midSum / midN : bw
        const capSpan = Math.max(2, Math.floor(bh * 0.22))
        let topW = 0,
          botW = 0
        for (let y = minY; y < Math.min(h, minY + capSpan); y++) topW = Math.max(topW, rowW[y])
        for (let y = Math.max(0, maxY - capSpan + 1); y <= maxY; y++) botW = Math.max(botW, rowW[y])
        const isIBeam = bw / bh <= 0.62 && midW > 0 && midW <= bw * 0.55 && topW >= midW * 1.4 && botW >= midW * 1.4
        if (cursorTextCache.size > 64) cursorTextCache.clear()
        cursorTextCache.set(dataUrl, isIBeam)
        applyCursorIsText(isIBeam)
      } catch {
        applyCursorIsText(false)
      }
    }
    img.src = dataUrl
  }

  function extractCursorDataUrl(str) {
    if (!str) return ''
    const m = String(str).match(/url\(["']?(data:image\/[^"')]+)["']?\)/)
    return m ? m[1] : ''
  }

  function syncCursorWatcher() {
    // voxl renders the remote cursor bitmap onto #pointer (and #surface.style.cursor).
    const cur = document.getElementById('pointer') || document.getElementById('cursor')
    const surface = document.getElementById('surface')
    if ((!cur && !surface) || typeof MutationObserver === 'undefined') return
    let lastUrl = ''
    const check = () => {
      const url = extractCursorDataUrl(cur?.style?.backgroundImage) || extractCursorDataUrl(surface?.style?.cursor)
      if (url === lastUrl) return
      lastUrl = url
      analyzeCursorUrl(url)
    }
    check()
    const obs = new MutationObserver(check)
    if (cur) obs.observe(cur, {attributes: true, attributeFilter: ['style', 'class']})
    if (surface) obs.observe(surface, {attributes: true, attributeFilter: ['style']})
  }

  // The iOS stream view supplies its own input surface outside this document.
  const nativeInput = '__reflexNativeHost' in window && window.__reflexNativeHost === true
  const usesDeck = () => holdBarOpen || nativeInput
  const guardInput = () => usesDeck() || isMobileOS || isTouchPosture()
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
    if (open && window.reflexHardwareKeyboard) {
      if (manual) showCamToast('Hardware keyboard connected')
      return
    }
    if (open && usesDeck()) {
      // A delayed cursor update must never replace the deck. An explicit
      // keyboard button press switches input methods instead of stacking them.
      if (!manual || nativeInput) return
      setHoldBar(false)
    }
    const kbd = document.getElementById('kbd') as HTMLInputElement
    if (!kbd) return
    clearTimeout(pendingKbdCloseTimer)
    pendingKbdCloseTimer = 0
    softKbdWanted = Boolean(open)
    manualSoftKbd = softKbdWanted ? Boolean(manual || manualSoftKbd) : false
    if (softKbdWanted) {
      const curH = window.visualViewport?.height || window.innerHeight || 0
      if (curH > vvBaselineH) vvBaselineH = curH
      sawSoftKbdShrink = false
      kbd.disabled = false
      kbd.readOnly = false
      kbd.removeAttribute('aria-hidden')
      kbd.setAttribute('inputmode', 'text')
      kbd.dataset.soft = '1'
      try {
        if (origKbdFocus) origKbdFocus({preventScroll: true})
        else kbd.focus({preventScroll: true})
        if (typeof navigator !== 'undefined' && typeof navigator.virtualKeyboard?.show === 'function') {
          navigator.virtualKeyboard.show()
        }
      } catch {}
    } else {
      sawSoftKbdShrink = false
      delete kbd.dataset.soft
      if (guardInput()) {
        lockMobileKbd(kbd)
        focusVoxlInput()
      } else {
        kbd.disabled = false
        kbd.readOnly = false
        kbd.removeAttribute('aria-hidden')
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
    if (softKbdWanted && inputMode !== 'abc') {
      inputMode = 'abc'
      if (typeof renderSlimToolbar === 'function') renderSlimToolbar()
    } else if (!softKbdWanted && inputMode === 'abc') {
      inputMode = 'none'
      releaseAbcMods()
      if (typeof renderSlimToolbar === 'function') renderSlimToolbar()
    }
  }

  // Guard voxl's automatic kbd.focus() on mobile OSes — INCLUDING Android Desktop Mode
  // (Honor MagicOS / Samsung DeX), where mouse clicks on #surface call app.kbd.focus()
  // and would otherwise trigger the Android virtual keyboard & text-input cursor.
  // Physical Bluetooth/USB keyboards still work seamlessly via installExternalKeyboardBridge().
  function installMobileKeyboardGuard() {
    const kbd = document.getElementById('kbd') as HTMLInputElement
    if (!kbd) return
    if (!origKbdFocus && typeof kbd.focus === 'function') {
      origKbdFocus = kbd.focus.bind(kbd)
      kbd.focus = (opts) => {
        if (guardInput() && !softKbdWanted) return
        return origKbdFocus(opts)
      }
    }
    if (guardInput() && !softKbdWanted) {
      lockMobileKbd(kbd)
    }
    kbd.addEventListener('focus', () => {
      if (guardInput() && !softKbdWanted) {
        lockMobileKbd(kbd)
        setTimeout(() => {
          if (guardInput() && !softKbdWanted && document.activeElement === kbd) {
            lockMobileKbd(kbd)
          }
        }, 0)
      }
    })
    kbd.addEventListener('blur', () => {
      if (guardInput()) {
        if (inputMode === 'abc' && abcModTapping) {
          requestAnimationFrame(() => {
            if (inputMode === 'abc' && softKbdWanted) {
              try {
                kbd.focus({preventScroll: true})
              } catch {}
            }
          })
          return
        }
        softKbdWanted = false
        manualSoftKbd = false
        sawSoftKbdShrink = false
        delete kbd.dataset.soft
        lockMobileKbd(kbd)
        document.getElementById('kb-btn')?.classList.remove('on')
        if (inputMode === 'abc') {
          inputMode = 'none'
          releaseAbcMods()
          syncHotbarVisuals()
        }
      }
    })
    // Detect Android Back / system hide dismissing the soft keyboard while #kbd stays activeElement.
    if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
      window.visualViewport.addEventListener('resize', () => {
        if (!isMobileOS && !isTouchPosture()) return
        const h = window.visualViewport.height || 0
        if (!h) return
        if (!softKbdWanted) {
          if (h > vvBaselineH || Math.abs(h - (window.innerHeight || h)) < 40) vvBaselineH = h
          return
        }
        if (vvBaselineH > 0 && h < vvBaselineH - 100) {
          sawSoftKbdShrink = true
        } else if (sawSoftKbdShrink && vvBaselineH > 0 && h >= vvBaselineH - 40) {
          setTouchSoftKeyboard(false, false)
        }
      })
    }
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
      if (nativeInputReleased && e.isTrusted) return
      if (forwardedKeyEvents.has(e) || e.isComposing || document.querySelector('#rx-quick[open]')) return
      const target = e.target
      const kbd = document.getElementById('kbd') as HTMLInputElement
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

      // Track recent physical keyboard usage ONLY outside soft-keyboard input
      // (mobile virtual keyboards emit Enter/Backspace with non-empty e.code on #kbd).
      if (
        target !== kbd &&
        !softKbdWanted &&
        e.isTrusted !== false &&
        e.code &&
        e.key !== 'Process' &&
        e.key !== 'Unidentified'
      ) {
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

      // When native OS keyboard (Abc) is active and latchable Mac modifiers (⌘/⌃/⌥) are armed,
      // inject real metaKey/ctrlKey/altKey flags onto the next keydown/keyup from #kbd!
      const abcHasMod = inputMode === 'abc' && hasActiveAbcMod()
      if (abcHasMod && target === kbd && !MOD_CODES.has(e.code) && resolvedKey && resolvedKey !== 'Unidentified' && resolvedKey !== 'Process') {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (e.type === 'keydown') {
          const kind =
            resolvedKey === 'Backspace' ? 'backspace' : resolvedKey === 'Enter' ? 'enter' : 'char'
          lastAbcModHandled = {at: performance.now(), kind, data: resolvedKey}
          const code = e.code || charToCode(resolvedKey)
          sendKeyTap(resolvedKey, code, {
            meta: Boolean(e.metaKey || abcMods.meta !== 'off'),
            ctrl: Boolean(e.ctrlKey || abcMods.ctrl !== 'off'),
            alt: Boolean(e.altKey || abcMods.alt !== 'off'),
            shift: Boolean(e.shiftKey),
          })
          consumeOneShotAbcMods()
        }
        return
      }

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

    // Catch mobile IME/virtual keyboard insertions, Backspace, and Enter on #kbd when Abc Mac modifiers are latched.
    const kbdEl = document.getElementById('kbd') as HTMLTextAreaElement | HTMLInputElement | null
    if (kbdEl) {
      kbdEl.addEventListener(
        'beforeinput',
        (e: Event) => {
          const ie = e as InputEvent
          if (inputMode !== 'abc') return
          const inputType = ie.inputType || ''
          const now = performance.now()
          if (lastAbcModHandled && now - lastAbcModHandled.at <= 80) {
            const matchesDuplicate =
              (lastAbcModHandled.kind === 'backspace' && inputType === 'deleteContentBackward') ||
              (lastAbcModHandled.kind === 'enter' &&
                (inputType === 'insertLineBreak' || inputType === 'insertParagraph')) ||
              (lastAbcModHandled.kind === 'char' &&
                typeof ie.data === 'string' &&
                ie.data.length > 0 &&
                (ie.data === lastAbcModHandled.data ||
                  ie.data.toLowerCase() === lastAbcModHandled.data.toLowerCase()))
            if (matchesDuplicate) {
              e.preventDefault()
              e.stopImmediatePropagation()
              return
            }
          }
          if (!hasActiveAbcMod()) return
          if (inputType === 'deleteContentBackward') {
            e.preventDefault()
            e.stopImmediatePropagation()
            lastAbcModHandled = {at: now, kind: 'backspace', data: 'Backspace'}
            sendKeyTap('Backspace', 'Backspace', {
              meta: abcMods.meta !== 'off',
              ctrl: abcMods.ctrl !== 'off',
              alt: abcMods.alt !== 'off',
              shift: false,
            })
            consumeOneShotAbcMods()
            return
          }
          if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') {
            e.preventDefault()
            e.stopImmediatePropagation()
            lastAbcModHandled = {at: now, kind: 'enter', data: 'Enter'}
            sendKeyTap('Enter', 'Enter', {
              meta: abcMods.meta !== 'off',
              ctrl: abcMods.ctrl !== 'off',
              alt: abcMods.alt !== 'off',
              shift: false,
            })
            consumeOneShotAbcMods()
            return
          }
          const data = ie.data
          if (!data) return
          const chars = Array.from(data)
          if (!chars.length) return
          e.preventDefault()
          e.stopImmediatePropagation()
          const first = chars[0]
          lastAbcModHandled = {at: now, kind: 'char', data}
          sendKeyTap(first, charToCode(first), {
            meta: abcMods.meta !== 'off',
            ctrl: abcMods.ctrl !== 'off',
            alt: abcMods.alt !== 'off',
            shift: first !== first.toLowerCase() && first === first.toUpperCase(),
          })
          consumeOneShotAbcMods()
          if (chars.length > 1) {
            if (hasActiveAbcMod()) {
              for (const ch of chars.slice(1)) {
                sendKeyTap(ch, charToCode(ch), {
                  meta: abcMods.meta !== 'off',
                  ctrl: abcMods.ctrl !== 'off',
                  alt: abcMods.alt !== 'off',
                  shift: ch !== ch.toLowerCase() && ch === ch.toUpperCase(),
                })
              }
            } else {
              const rest = chars.slice(1).join('')
              kbdEl.dispatchEvent(new CompositionEvent('compositionend', {data: rest, bubbles: true}))
            }
          }
        },
        true,
      )
      kbdEl.addEventListener(
        'input',
        (e: Event) => {
          if (inputMode !== 'abc' || !lastAbcModHandled) return
          const now = performance.now()
          if (now - lastAbcModHandled.at > 80) {
            lastAbcModHandled = null
            return
          }
          const val = kbdEl.value || ''
          const matchesHandled =
            lastAbcModHandled.kind === 'backspace' ||
            lastAbcModHandled.kind === 'enter' ||
            val === lastAbcModHandled.data ||
            val.toLowerCase() === lastAbcModHandled.data.toLowerCase()
          if (matchesHandled) {
            e.stopImmediatePropagation()
            lastAbcModHandled = null
            try {
              kbdEl.value = ''
            } catch {}
          }
        },
        true,
      )
    }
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
    if (nativeHost && (nativeInputReleased || !document.hasFocus())) return
    const surface = document.getElementById('surface')
    const filesOpen = Boolean(document.getElementById('files')?.classList.contains('open'))
    if (filesOpen) return
    // On mobile OSes (including Android Desktop Mode), focus #surface (plain div,
    // tabindex=0) instead of #kbd so physical keyboards work immediately without
    // opening the Android virtual keyboard or leaving focus stuck on #tools buttons.
    if (guardInput()) {
      if (softKbdWanted) return
      if (surface) {
        try {
          surface.focus({preventScroll: true})
        } catch {}
      }
      return
    }
    const kbd = document.getElementById('kbd') as HTMLInputElement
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

  const heldKeys = new Set<string>()
  const latchedMods = new Set()
  const activePointers = new Map() // pointerId -> {ids: string[], modToggle?: string, downAt: number}

  function dispatchVoxlKey(type, def) {
    const surface = document.getElementById('surface') || (document.getElementById('kbd') as HTMLInputElement)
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
    forwardedKeyEvents.add(ev)
    surface.dispatchEvent(ev)
  }

  function pressKeyId(id) {
    const def = KEY_DEFS[id]
    if (!def || heldKeys.has(id)) return
    heldKeys.add(id)
    dispatchVoxlKey('keydown', def)
  }

  function releaseKeyId(id) {
    const def = KEY_DEFS[id]
    if (!def || !heldKeys.has(id)) return
    if (latchedMods.has(id)) return
    heldKeys.delete(id)
    dispatchVoxlKey('keyup', def)
  }

  function releaseAllHeld() {
    latchedMods.clear()
    for (const id of [...heldKeys].reverse()) {
      const def = KEY_DEFS[id]
      heldKeys.delete(id)
      if (def) dispatchVoxlKey('keyup', def)
    }
  }

  function sendKeyTap(key, code, mods: {meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean} = {}) {
    const surface = document.getElementById('surface') || (document.getElementById('kbd') as HTMLInputElement)
    if (!surface) return
    const flags = {
      bubbles: true,
      cancelable: true,
      metaKey: Boolean(mods.meta),
      ctrlKey: Boolean(mods.ctrl),
      altKey: Boolean(mods.alt),
      shiftKey: Boolean(mods.shift),
    }
    const modList: {key: string; code: string}[] = []
    if (mods.ctrl) modList.push({key: 'Control', code: 'ControlLeft'})
    if (mods.alt) modList.push({key: 'Alt', code: 'AltLeft'})
    if (mods.shift) modList.push({key: 'Shift', code: 'ShiftLeft'})
    if (mods.meta) modList.push({key: 'Meta', code: 'MetaLeft'})
    for (const m of modList) {
      const md = new KeyboardEvent('keydown', {key: m.key, code: m.code, ...flags})
      forwardedKeyEvents.add(md)
      surface.dispatchEvent(md)
    }
    const down = new KeyboardEvent('keydown', {key, code, ...flags})
    const up = new KeyboardEvent('keyup', {key, code, ...flags})
    forwardedKeyEvents.add(down)
    forwardedKeyEvents.add(up)
    surface.dispatchEvent(down)
    surface.dispatchEvent(up)
    for (const m of [...modList].reverse()) {
      const mu = new KeyboardEvent('keyup', {key: m.key, code: m.code, ...flags})
      forwardedKeyEvents.add(mu)
      surface.dispatchEvent(mu)
    }
  }

  // =========================================================================
  // Meniscus × Nimvo 1.14 Remote Desktop Chrome
  // (Unified Persistent Slim Toolbar, Independent Input Modes, Mini-Pad,
  // Live Focus Context Polling, Real Host Media/Lock Actions, Hinge-Fold Veil,
  // Optional Classic 3-Capsule Fallback)
  // =========================================================================
  type PointerMode = 'screen-trackpad' | 'trackpad' | 'direct-touch'
  type InputMode = 'none' | 'abc' | 'mac' | 'mac-pad' | 'trackpad'
  type PostureName = 'portrait' | 'clamshell' | 'landscape' | 'cover'
  type PostureMode = 'auto' | PostureName
  type DockEdge = 'seam' | 'left' | 'right'
  type ToolbarStyle = 'slim' | 'classic'
  type ModLatch = 'off' | 'one-shot' | 'locked'

  type ToolbarPrefs = {
    edge: DockEdge
    offsetRatio: number
    seamOffsetRatio: number
    maxSlots: number
    tucked: boolean
    order: string[]
    pinnedBundles: string[]
    style: ToolbarStyle
  }

  const DEFAULT_TOOLBAR_ORDER = [
    'dictate',
    'lang',
    'host-audio',
    'send',
    'zoom',
    'camera',
    'mic',
    'mission-control',
    'lock',
  ]
  const TOOLBAR_PREFS_PREFIX = 'reflex.nimvo.toolbar.v2.'
  const DICTATION_LANGS = [
    {code: 'en-US', short: 'US', label: 'English'},
    {code: 'es-ES', short: 'ES', label: 'Español'},
    {code: 'en-GB', short: 'UK', label: 'English (UK)'},
    {code: 'fr-FR', short: 'FR', label: 'Français'},
    {code: 'de-DE', short: 'DE', label: 'Deutsch'},
    {code: 'ja-JP', short: 'JA', label: '日本語'},
    {code: 'zh-CN', short: 'ZH', label: '中文'},
  ] as const

  const DESKTOP_ACTION_MAP: Record<string, string> = {
    'brightness-down': 'brightness-down',
    'media-bright-down': 'brightness-down',
    'brightness-up': 'brightness-up',
    'media-bright-up': 'brightness-up',
    'mission-control': 'mission-control',
    'media-mission-control': 'mission-control',
    spotlight: 'spotlight',
    'media-spotlight': 'spotlight',
    dnd: 'dnd',
    'media-dnd': 'dnd',
    'media-prev': 'media-prev',
    'media-play': 'media-play',
    'media-next': 'media-next',
    'volume-mute': 'volume-mute',
    'media-mute': 'volume-mute',
    'volume-down': 'volume-down',
    'media-vol-down': 'volume-down',
    'volume-up': 'volume-up',
    'media-vol-up': 'volume-up',
    lock: 'lock',
    'media-lock': 'lock',
    sleep: 'sleep',
    'media-sleep': 'sleep',
  }

  let pointerMode: PointerMode = 'screen-trackpad'
  let inputMode: InputMode = 'none'
  let manualPosturePref: PostureMode = 'auto'
  let nativePostureOverride: PostureName | null = null
  let resolvedPosture: PostureName = 'landscape'
  let hotbarCollapsed = false
  let trackpadDeckOpen = false
  let macMicLive = false
  let zoomScale = 1.0
  let dictatingActive = false
  let dictationLangIdx = 0
  let commandGridOpen = false
  const LIVE_MIRROR_STORE_KEY = 'reflex.nimvo.liveMirror'
  let liveMirror = false
  try {
    liveMirror = localStorage.getItem(LIVE_MIRROR_STORE_KEY) === '1'
  } catch {}

  function setLiveMirror(enabled: boolean) {
    liveMirror = Boolean(enabled)
    try {
      localStorage.setItem(LIVE_MIRROR_STORE_KEY, liveMirror ? '1' : '0')
    } catch {}
    keyDeckCtrl?.setLiveMirror?.(liveMirror)
  }

  // Latchable Mac modifiers for Abc (native OS keyboard) mode
  const abcMods: Record<'meta' | 'ctrl' | 'alt', ModLatch> = {meta: 'off', ctrl: 'off', alt: 'off'}
  const abcModLastTap: Record<'meta' | 'ctrl' | 'alt', number> = {meta: 0, ctrl: 0, alt: 0}
  let abcModTapping = false
  let abcModTapClearTimer = 0
  let lastAbcModHandled: {at: number; kind: 'char' | 'backspace' | 'enter'; data: string} | null = null
  let suppressAbcModClick = false
  let suppressAbcModClickTimer = 0

  function markAbcModTapping() {
    abcModTapping = true
    clearTimeout(abcModTapClearTimer)
    abcModTapClearTimer = window.setTimeout(() => {
      abcModTapping = false
      abcModTapClearTimer = 0
    }, 250)
  }
  function refocusKbdForAbc() {
    if (inputMode !== 'abc') return
    const kbd = document.getElementById('kbd') as HTMLInputElement | null
    if (kbd && document.activeElement !== kbd) {
      try {
        kbd.focus({preventScroll: true})
      } catch {}
    }
  }

  function hasActiveAbcMod() {
    return abcMods.meta !== 'off' || abcMods.ctrl !== 'off' || abcMods.alt !== 'off'
  }
  function releaseAbcMods() {
    abcMods.meta = 'off'
    abcMods.ctrl = 'off'
    abcMods.alt = 'off'
  }
  function consumeOneShotAbcMods() {
    let changed = false
    for (const k of ['meta', 'ctrl', 'alt'] as const) {
      if (abcMods[k] === 'one-shot') {
        abcMods[k] = 'off'
        changed = true
      }
    }
    if (changed) renderSlimToolbar()
  }
  function tapAbcMod(mod: 'meta' | 'ctrl' | 'alt') {
    const now = performance.now()
    const cur = abcMods[mod]
    if (cur === 'off') {
      abcMods[mod] = 'one-shot'
      abcModLastTap[mod] = now
    } else if (cur === 'one-shot') {
      if (now - abcModLastTap[mod] <= 380) {
        abcMods[mod] = 'locked'
      } else {
        abcMods[mod] = 'off'
      }
      abcModLastTap[mod] = now
    } else {
      abcMods[mod] = 'off'
      abcModLastTap[mod] = 0
    }
    renderSlimToolbar()
  }
  function charToCode(ch: string): string {
    if (!ch) return ''
    if (ch === ' ') return 'Space'
    if (ch === 'Enter' || ch === '\n') return 'Enter'
    if (ch === 'Backspace') return 'Backspace'
    if (ch === 'Tab' || ch === '\t') return 'Tab'
    if (ch === 'Escape') return 'Escape'
    if (/^[a-zA-Z]$/.test(ch)) return 'Key' + ch.toUpperCase()
    if (/^[0-9]$/.test(ch)) return 'Digit' + ch
    const map: Record<string, string> = {
      '-': 'Minus', _: 'Minus', '=': 'Equal', '+': 'Equal',
      '[': 'BracketLeft', '{': 'BracketLeft', ']': 'BracketRight', '}': 'BracketRight',
      '\\': 'Backslash', '|': 'Backslash', ';': 'Semicolon', ':': 'Semicolon',
      "'": 'Quote', '"': 'Quote', '`': 'Backquote', '~': 'Backquote',
      ',': 'Comma', '<': 'Comma', '.': 'Period', '>': 'Period', '/': 'Slash', '?': 'Slash',
    }
    return map[ch] || ch
  }

  // Host desktop focus & lock state (polled from daemon)
  const hasDirectDesktopControls = !!document.querySelector('script[data-reflex-desktop-controls]')
  let hostContextKnown = false
  let hostContextSupported = true
  let hostFrontBundleId: string | null = null
  let hostFrontAppName: string | null = null
  let hostLocked: boolean | null = null
  let lastEmittedLockState: boolean | null | undefined = undefined
  let hostFocusGen = 0
  let contextPollingBusy = false
  let lastContextAppFetchAt = 0
  let peekDraft = ''
  let agentPollBusy = false

  let agentState = {
    status: 'idle' as 'working' | 'blocked' | 'done' | 'idle',
    blockedCount: 0,
    workingCount: 0,
    agentPane: '',
    agentTitle: 'Reflex Agents',
    question: 'No active agent questions right now.',
  }
  let dragLockActive = false
  let dragHoldTimer = 0
  let dragPressStart: {id: number; x: number; y: number; target: HTMLElement} | null = null
  let dragJustLocked = false
  let keyDeckCtrl: ReturnType<NonNullable<Window['ReflexKeyboard']>['create']> | null = null
  let keyDeckLoading = false
  let postureResizeDebounce = 0

  function defaultToolbarPrefs(): ToolbarPrefs {
    return {
      edge: 'seam',
      offsetRatio: 0.5,
      seamOffsetRatio: 0.5,
      maxSlots: 10,
      tucked: false,
      order: [...DEFAULT_TOOLBAR_ORDER],
      pinnedBundles: [],
      style: 'slim',
    }
  }

  let toolbarPrefs: ToolbarPrefs = defaultToolbarPrefs()
  let toolbarStyle: ToolbarStyle = 'slim'
  let toolbarTucked = false
  let toolbarTuckTimer = 0
  let toolbarUnfurlStage1 = 0
  let toolbarUnfurlStage2 = 0
  let currentShedItems: string[] = []

  function loadToolbarPrefsForPosture(posture: PostureName) {
    const base = defaultToolbarPrefs()
    try {
      const raw = localStorage.getItem(TOOLBAR_PREFS_PREFIX + posture)
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ToolbarPrefs>
        if (parsed.edge === 'seam' || parsed.edge === 'left' || parsed.edge === 'right') base.edge = parsed.edge
        if (typeof parsed.offsetRatio === 'number' && Number.isFinite(parsed.offsetRatio)) {
          base.offsetRatio = Math.max(0, Math.min(1, parsed.offsetRatio))
        }
        if (typeof parsed.seamOffsetRatio === 'number' && Number.isFinite(parsed.seamOffsetRatio)) {
          base.seamOffsetRatio = Math.max(0, Math.min(1, parsed.seamOffsetRatio))
        }
        if (typeof parsed.maxSlots === 'number' && Number.isFinite(parsed.maxSlots)) {
          base.maxSlots = Math.max(3, Math.min(16, Math.round(parsed.maxSlots)))
        }
        if (typeof parsed.tucked === 'boolean') base.tucked = parsed.tucked
        if (Array.isArray(parsed.order) && parsed.order.length) {
          const valid = parsed.order.filter((id) => typeof id === 'string' && DEFAULT_TOOLBAR_ORDER.includes(id))
          const missing = DEFAULT_TOOLBAR_ORDER.filter((id) => !valid.includes(id))
          base.order = [...valid, ...missing]
        }
        if (Array.isArray(parsed.pinnedBundles)) {
          base.pinnedBundles = parsed.pinnedBundles.filter((b): b is string => typeof b === 'string' && b.length > 0)
        }
        if (parsed.style === 'slim' || parsed.style === 'classic') base.style = parsed.style
      }
    } catch {}
    toolbarPrefs = base
    toolbarStyle = base.style
    toolbarTucked = base.tucked
  }

  function saveToolbarPrefsForPosture(posture: PostureName = resolvedPosture) {
    toolbarPrefs.style = toolbarStyle
    toolbarPrefs.tucked = toolbarTucked
    try {
      localStorage.setItem(TOOLBAR_PREFS_PREFIX + posture, JSON.stringify(toolbarPrefs))
    } catch {}
  }

  function classifyViewportSegments(): 'vertical-stack' | 'horizontal-split' | null {
    const vvSegs = window.visualViewport?.segments
    const vpSegs = window.viewport?.segments
    const segs = Array.isArray(vvSegs) && vvSegs.length >= 2 ? vvSegs : Array.isArray(vpSegs) && vpSegs.length >= 2 ? vpSegs : null
    if (!segs) return null
    const a = segs[0]
    const b = segs[1]
    if (!a || !b) return null
    const dy = Math.abs(a.top + a.height / 2 - (b.top + b.height / 2))
    const dx = Math.abs(a.left + a.width / 2 - (b.left + b.width / 2))
    if (dy > dx) return 'vertical-stack'
    if (dx > dy) return 'horizontal-split'
    return null
  }

  function currentSegmentSignature(): string {
    const segKind = classifyViewportSegments()
    const vvLen = Array.isArray(window.visualViewport?.segments) ? window.visualViewport.segments.length : 0
    const vpLen = Array.isArray(window.viewport?.segments) ? window.viewport.segments.length : 0
    return `${segKind || 'single'}:${Math.max(1, vvLen, vpLen)}`
  }

  let lastSegmentSig = currentSegmentSignature()

  function detectPosture(): PostureName {
    if (manualPosturePref !== 'auto') return manualPosturePref
    if (nativePostureOverride) return nativePostureOverride
    const w = window.innerWidth || 1024
    const h = window.innerHeight || 768
    const segKind = classifyViewportSegments()
    if (segKind === 'vertical-stack') return 'clamshell'
    if (segKind === 'horizontal-split') return 'landscape'
    try {
      if (window.matchMedia('(vertical-viewport-segments: 2)').matches) return 'clamshell'
      if (window.matchMedia('(horizontal-viewport-segments: 2)').matches) return 'landscape'
    } catch {}
    if (isIPad) return h > w ? 'portrait' : 'landscape'
    if (w < 380 && h > w) return 'cover'
    if (w >= 680 && w <= 860 && h >= 700 && Math.abs(w - h) < 160) return 'clamshell'
    if (h > w) return 'portrait'
    return 'landscape'
  }

  resolvedPosture = detectPosture()
  loadToolbarPrefsForPosture(resolvedPosture)

  function shouldShowNimvoChrome() {
    // Keep the same toolbar when a Mac window grows or an iPad switches to a mouse.
    return !inIframe && new URLSearchParams(location.search).get('nimvo') !== '0'
  }

  if (nativeInput) document.body.classList.add('reflex-native-host')

  const hingeGutter = document.createElement('div')
  hingeGutter.id = 'rx-hinge-gutter'
  hingeGutter.className = 'rx-ov'
  hingeGutter.setAttribute('aria-hidden', 'true')
  document.body.appendChild(hingeGutter)

  const foldVeil = document.createElement('div')
  foldVeil.id = 'rx-fold-veil'
  foldVeil.className = 'rx-ov'
  foldVeil.setAttribute('aria-hidden', 'true')
  document.body.appendChild(foldVeil)

  const dragFrame = document.createElement('div')
  dragFrame.id = 'rx-drag-frame'
  dragFrame.className = 'rx-ov'
  document.body.appendChild(dragFrame)

  const dragPill = document.createElement('button')
  dragPill.id = 'rx-drag-pill'
  dragPill.type = 'button'
  dragPill.className = 'rx-ov'
  dragPill.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><span>Tap to let go</span>`
  dragPill.addEventListener('click', (e) => {
    e.stopPropagation()
    releaseDragLock()
  })
  document.body.appendChild(dragPill)

  const unlockPill = document.createElement('button')
  unlockPill.id = 'rx-unlock-pill'
  unlockPill.type = 'button'
  unlockPill.className = 'rx-ov'
  unlockPill.setAttribute('aria-label', 'Unlock Mac')
  unlockPill.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><span>Unlock</span>`
  unlockPill.addEventListener('click', (e) => {
    e.stopPropagation()
    const desktopId = machine || ''
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({type: 'reflex:unlock-request', machine: desktopId, desktop: desktopId}, location.origin)
      } catch {}
    }
    try {
      window.webkit?.messageHandlers?.reflexNative?.postMessage({
        type: 'unlock-request',
        machine: desktopId,
        desktop: desktopId,
      })
    } catch {}
    // Open KeyDeck for explicit user password entry; never click blind pointer coordinates or fake unlock.
    setInputMode('mac')
    void pollDesktopContext(true)
  })
  document.body.appendChild(unlockPill)

  const dockPreview = document.createElement('div')
  dockPreview.id = 'rx-dock-preview'
  dockPreview.className = 'rx-ov'
  dockPreview.setAttribute('aria-hidden', 'true')
  dockPreview.innerHTML = `<span class="rx-dock-preview-grip"></span>`
  document.body.appendChild(dockPreview)

  function setZoom(next: number) {
    const clamped = Math.max(1.0, Math.min(4.0, next))
    zoomScale = Number(clamped.toFixed(2))
    if (zoomScale <= 1.02) zoomScale = 1
    fitDeck()
    renderSlimToolbar()
  }

  const popoverEl = document.createElement('div')
  popoverEl.id = 'rx-popover'
  popoverEl.className = 'rx-ov'
  document.body.appendChild(popoverEl)

  const peekSheet = document.createElement('div')
  peekSheet.id = 'rx-peek-sheet'
  peekSheet.className = 'rx-ov'
  document.body.appendChild(peekSheet)

  type PopoverKind =
    | ''
    | 'settings'
    | 'displays'
    | 'layout'
    | 'mic'
    | 'camera'
    | 'audio'
    | 'lock'
    | 'overflow'
    | 'customize'
    | 'stats'
    | 'arrange'
  let activePopover: PopoverKind = ''
  let peekOpen = false

  // Scope the switch to the current desktop. The target Mac owns the tap,
  // including when this page is served through another Mac's SSH relay.
  const canControlHostAudio = !!document.querySelector('script[data-reflex-host-audio]')
  let hostAudio: {playOnHost: boolean; state: string} | null = null
  let audioRequest = 0
  let audioTimer = 0
  async function syncHostAudio(play?: boolean) {
    clearTimeout(audioTimer)
    const request = ++audioRequest
    try {
      const change = play === undefined ? '' : '?play=' + (play ? '1' : '0')
      const res = await fetch('reflex-host-audio' + change, {
        method: change ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(5000),
      })
      if (!res.ok) throw new Error('No audio control')
      const status = await res.json()
      if (request !== audioRequest || typeof status.playOnHost !== 'boolean') return
      if (status.state === 'unavailable' && hostAudio?.state !== 'unavailable') {
        showCamToast('Could not silence this Mac. Check System Audio Recording permission.', 6500)
      }
      hostAudio = status
      const button = popoverEl.querySelector<HTMLButtonElement>('[data-host-audio]')
      if (button) renderHostAudio(button)
      renderSlimToolbar()
    } catch {
      if (request !== audioRequest) return
      if (play !== undefined) showCamToast('Could not change host audio')
    }
    audioTimer = window.setTimeout(() => syncHostAudio(), hostAudio?.state === 'starting' ? 800 : 5000)
  }

  function renderHostAudio(button: HTMLButtonElement) {
    button.disabled = !hostAudio
    if (!hostAudio) return
    const {playOnHost, state} = hostAudio
    button.classList.toggle('active', playOnHost)
    button.setAttribute('aria-pressed', String(playOnHost))
    button.querySelector('small').textContent =
      playOnHost ? 'On' : state === 'unavailable' ? 'Unavailable' : state === 'starting' ? 'Starting…' : 'Off'
  }

  function emitLockState(locked: boolean | null, force = false) {
    if (!force && lastEmittedLockState === locked) return
    lastEmittedLockState = locked
    const desktopId = machine || ''
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage(
          {type: 'reflex:lock-state', machine: desktopId, desktop: desktopId, locked},
          location.origin,
        )
      } catch {}
    }
    if (embeddedStream || locked !== null) {
      try {
        window.webkit?.messageHandlers?.reflexNative?.postMessage({
          type: 'lock-state',
          machine: desktopId,
          desktop: desktopId,
          locked,
        })
      } catch {}
    }
  }

  // Real daemon desktop context polling & allowlisted host actions (Worker 1 contract)
  let activeContextPoll: Promise<unknown> | null = null
  async function pollDesktopContext(force = false): Promise<unknown> {
    if (document.hidden || typeof fetch !== 'function' || !/^https?:$/.test(location.protocol || '')) {
      return null
    }
    if (!hasDirectDesktopControls && !machine) return null
    if (contextPollingBusy) {
      if (!force) return activeContextPoll
      try {
        await activeContextPoll
      } catch {}
    }
    contextPollingBusy = true
    const run = (async () => {
      const handleProbeFailure = () => {
        const prevLocked = hostLocked
        // Preserve unknown (null) on probe failure instead of flipping to unlocked (false).
        if (hostLocked !== true) hostLocked = null
        if (prevLocked !== hostLocked) {
          emitLockState(hostLocked)
          renderSlimToolbar()
        }
        return null
      }
      try {
        const res = hasDirectDesktopControls
          ? await fetch('reflex-desktop-context', {method: 'GET', cache: 'no-store', signal: AbortSignal.timeout(3500)})
          : await fetch('/api/desktops/context', {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({machine}),
              cache: 'no-store',
              signal: AbortSignal.timeout(3500),
            })
        if (!res.ok) return handleProbeFailure()
        const data = await res.json().catch(() => null)
        if (!data || data.ok !== true) return handleProbeFailure()
        const prevSupported = hostContextSupported
        const prevKnown = hostContextKnown
        const prevLocked = hostLocked
        hostContextKnown = true
        hostContextSupported = Boolean(data.supported)
        const nextLocked: boolean | null =
          hostContextSupported && typeof data.locked === 'boolean' ? data.locked : null
        const nextBundle =
          hostContextSupported && nextLocked === false && typeof data.bundleId === 'string' && data.bundleId.trim()
            ? data.bundleId.trim()
            : null
        const nextAppName =
          hostContextSupported && nextLocked === false && typeof data.appName === 'string' && data.appName.trim()
            ? data.appName.trim()
            : null
        const nextGen = typeof data.focusGen === 'number' && Number.isFinite(data.focusGen) ? data.focusGen : hostFocusGen
        const changed =
          !prevKnown ||
          prevSupported !== hostContextSupported ||
          nextLocked !== hostLocked ||
          nextBundle !== hostFrontBundleId ||
          nextAppName !== hostFrontAppName ||
          nextGen !== hostFocusGen
        hostLocked = nextLocked
        hostFrontBundleId = nextBundle
        hostFrontAppName = nextAppName
        hostFocusGen = nextGen

        const ctrlAny = keyDeckCtrl as any
        if (ctrlAny?.setContext) {
          ctrlAny.setContext({
            bundleId: hostFrontBundleId,
            focusGen: hostFocusGen,
            targetLabel: hostFrontAppName || hostFrontBundleId || '',
          })
        } else {
          ctrlAny?.setFrontmostApp?.(hostFrontBundleId, hostFocusGen)
          ctrlAny?.setTargetLabel?.(hostFrontAppName || hostFrontBundleId || '')
        }
        ctrlAny?.setLocked?.(hostLocked === true)

        if (hostFrontBundleId && machine && !findCachedApp(hostFrontBundleId) && Date.now() - lastContextAppFetchAt > 15000) {
          lastContextAppFetchAt = Date.now()
          void refreshApps().then(() => renderSlimToolbar())
        }
        unlockPill.classList.toggle('show', hostLocked === true)
        if (!prevKnown || prevLocked !== hostLocked) emitLockState(hostLocked, !prevKnown)
        if (changed) renderSlimToolbar()
        return data
      } catch {
        return handleProbeFailure()
      } finally {
        contextPollingBusy = false
        activeContextPoll = null
      }
    })()
    activeContextPoll = run
    return run
  }

  async function sendDesktopAction(rawAction: string, expectedFocusGen?: number): Promise<boolean> {
    const action = DESKTOP_ACTION_MAP[rawAction]
    if (!action || typeof fetch !== 'function' || !/^https?:$/.test(location.protocol || '')) return false
    if (!hasDirectDesktopControls && !machine) return false
    try {
      const payload: Record<string, unknown> = {action}
      if (typeof expectedFocusGen === 'number' && expectedFocusGen > 0) payload.expectedFocusGen = expectedFocusGen
      if (!hasDirectDesktopControls) payload.machine = machine
      const res = hasDirectDesktopControls
        ? await fetch('reflex-desktop-action', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(5000),
          })
        : await fetch('/api/desktops/action', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(5000),
          })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data || data.ok !== true) {
        const msg = data && typeof data.error === 'string' && data.error ? data.error : 'Host action unavailable'
        showCamToast(msg, 2200)
        return false
      }
      if (action === 'lock') {
        showCamToast('Lock requested…', 2000)
        setTimeout(() => void pollDesktopContext(true), 350)
        setTimeout(() => {
          if (hostLocked !== true) void pollDesktopContext(true)
        }, 1200)
      }
      return true
    } catch {
      showCamToast('Could not reach host controls', 2000)
      return false
    }
  }

  setInterval(() => {
    if (!document.hidden) void pollDesktopContext()
  }, 1500)
  setInterval(() => {
    if (!document.hidden) void refreshAgentState()
  }, 5000)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      void pollDesktopContext()
      void refreshAgentState()
    }
  })

  function closeRemotePopovers() {
    activePopover = ''
    popoverEl.classList.remove('open')
    peekOpen = false
    peekSheet.classList.remove('open')
  }

  function itemLabel(id: string): string {
    if (id.startsWith('app:')) {
      const bundle = id.slice(4)
      return findCachedApp(bundle)?.name || bundle.split('.').pop() || bundle
    }
    const labels: Record<string, string> = {
      settings: 'Settings',
      displays: 'Displays',
      controls: 'Controls & Pointer',
      'agent-bead': agentState.blockedCount > 0 ? `Reflex Agents (${agentState.blockedCount})` : 'Reflex Agents',
      quick: 'Quick Open',
      abc: 'Native Keyboard (Abc)',
      mac: 'Mac KeyDeck',
      'mac-pad': 'Mac KeyDeck + Mini-Pad',
      trackpad: 'Trackpad / Touch',
      dictate: 'Voice Typing',
      lang: `Language (${DICTATION_LANGS[dictationLangIdx]?.short || 'US'})`,
      'host-audio': 'Host Audio',
      send: 'Send File',
      zoom: `Zoom (${zoomScale <= 1.02 ? '1' : zoomScale.toFixed(1)}×)`,
      camera: 'Reflex Camera',
      mic: 'Reflex Microphone',
      'mission-control': 'Mission Control',
      lock: 'Lock Mac',
    }
    return labels[id] || id
  }

  function openPopover(kind: PopoverKind) {
    if (activePopover === kind) {
      closeRemotePopovers()
      return
    }
    peekOpen = false
    peekSheet.classList.remove('open')
    activePopover = kind
    popoverEl.replaceChildren()
    const addTitle = (t: string) => {
      const el = document.createElement('div')
      el.className = 'rx-pop-title'
      el.textContent = t
      popoverEl.appendChild(el)
    }
    const addRow = (label: string, meta: string, active: boolean, onClick: () => void) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'rx-pop-row' + (active ? ' active' : '')
      const labelSpan = document.createElement('span')
      labelSpan.textContent = label
      btn.appendChild(labelSpan)
      if (meta) {
        const metaEl = document.createElement('small')
        metaEl.textContent = meta
        btn.appendChild(metaEl)
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        onClick()
      })
      popoverEl.appendChild(btn)
      return btn
    }

    if (kind === 'settings') {
      addTitle('Reflex Remote Settings')
      addRow(
        'Toolbar Style',
        toolbarStyle === 'slim' ? 'Slim Rail (1.14)' : 'Classic 3-Capsule',
        toolbarStyle === 'slim',
        () => {
          setToolbarStyle(toolbarStyle === 'slim' ? 'classic' : 'slim')
          openPopover('settings')
        },
      )
      if (toolbarStyle === 'slim') {
        const edgeName = toolbarPrefs.edge === 'seam' ? 'Bottom Seam' : toolbarPrefs.edge === 'left' ? 'Left Edge' : 'Right Edge'
        addRow('Dock Position', edgeName, false, () => {
          const nextEdge: DockEdge = toolbarPrefs.edge === 'seam' ? 'right' : toolbarPrefs.edge === 'right' ? 'left' : 'seam'
          setToolbarDock(nextEdge, toolbarPrefs.offsetRatio)
          openPopover('settings')
        })
        addRow('Customize Toolbar…', `${toolbarPrefs.maxSlots} slots`, false, () => {
          openPopover('customize')
        })
        addRow(toolbarTucked ? 'Unfurl Toolbar' : 'Tuck Toolbar to Edge', toolbarPrefs.edge, toolbarTucked, () => {
          closeRemotePopovers()
          setToolbarTucked(!toolbarTucked)
        })
      }
      addRow('Live Stats HUD', showStatsHud ? 'On' : 'Off', showStatsHud, () => {
        toggleStatsHud()
        openPopover('settings')
      })
      addRow('Live Mirror Dictation', liveMirror ? 'On' : 'Off', liveMirror, () => {
        setLiveMirror(!liveMirror)
        openPopover('settings')
      })
      addRow('Mac Keyboard Mode (⌘=⌘)', swapCmdCtrl ? 'Mac' : 'PC', swapCmdCtrl, () => {
        toggleSwapCmdCtrl()
        openPopover('settings')
      })
      if (canControlHostAudio) {
        const button = addRow('Play audio on host', 'Checking…', !!hostAudio?.playOnHost, () => {
          if (hostAudio) void syncHostAudio(!hostAudio.playOnHost)
        })
        button.dataset.hostAudio = ''
        renderHostAudio(button)
      }
      if (camState.active && (camState.canFlip || camState.devices.length > 1)) {
        addRow('Switch camera', 'Next', false, () => {
          closeRemotePopovers()
          flipCamera()
        })
      }
      if (nativeHost && !embeddedStream) {
        for (const [title, action] of [['Open in browser', 'openBrowser'], ['Close stream', 'close']]) {
          addRow(title, '', false, () => {
            closeRemotePopovers()
            window.webkit?.messageHandlers?.reflexNative?.postMessage({action})
          })
        }
      }
      if (toolbarStyle === 'classic') {
        addRow('Collapse Hotbar', 'Slim pill', false, () => {
          closeRemotePopovers()
          setHotbarCollapsed(true)
        })
      }
    } else if (kind === 'customize') {
      addTitle('Customize Toolbar')
      const slotRow = document.createElement('div')
      slotRow.className = 'rx-pop-cust-row'
      const slotLabel = document.createElement('span')
      slotLabel.textContent = 'Visible Zone 2 slots'
      const slotActions = document.createElement('span')
      slotActions.className = 'rx-pop-cust-actions'
      const minusBtn = document.createElement('button')
      minusBtn.type = 'button'
      minusBtn.className = 'rx-pop-mini-btn'
      minusBtn.dataset.slotDelta = '-1'
      minusBtn.setAttribute('aria-label', 'Fewer slots')
      minusBtn.textContent = '−'
      const slotCount = document.createElement('span')
      slotCount.style.minWidth = '22px'
      slotCount.style.textAlign = 'center'
      slotCount.textContent = String(toolbarPrefs.maxSlots)
      const plusBtn = document.createElement('button')
      plusBtn.type = 'button'
      plusBtn.className = 'rx-pop-mini-btn'
      plusBtn.dataset.slotDelta = '1'
      plusBtn.setAttribute('aria-label', 'More slots')
      plusBtn.textContent = '+'
      slotActions.append(minusBtn, slotCount, plusBtn)
      slotRow.append(slotLabel, slotActions)
      slotRow.addEventListener('click', (e) => {
        const b = (e.target as HTMLElement).closest<HTMLElement>('[data-slot-delta]')
        if (!b) return
        e.stopPropagation()
        setToolbarMaxSlots(toolbarPrefs.maxSlots + Number(b.dataset.slotDelta || 0))
        openPopover('customize')
      })
      popoverEl.appendChild(slotRow)
      for (let i = 0; i < toolbarPrefs.order.length; i++) {
        const id = toolbarPrefs.order[i]
        const row = document.createElement('div')
        row.className = 'rx-pop-cust-row'
        const lbl = document.createElement('span')
        lbl.textContent = itemLabel(id)
        const acts = document.createElement('span')
        acts.className = 'rx-pop-cust-actions'
        const upBtn = document.createElement('button')
        upBtn.type = 'button'
        upBtn.className = 'rx-pop-mini-btn'
        upBtn.dataset.move = 'up'
        upBtn.disabled = i === 0
        upBtn.setAttribute('aria-label', 'Move up')
        upBtn.textContent = '↑'
        const downBtn = document.createElement('button')
        downBtn.type = 'button'
        downBtn.className = 'rx-pop-mini-btn'
        downBtn.dataset.move = 'down'
        downBtn.disabled = i === toolbarPrefs.order.length - 1
        downBtn.setAttribute('aria-label', 'Move down')
        downBtn.textContent = '↓'
        acts.append(upBtn, downBtn)
        row.append(lbl, acts)
        row.addEventListener('click', (e) => {
          const b = (e.target as HTMLElement).closest<HTMLElement>('[data-move]')
          if (!b) return
          e.stopPropagation()
          const dir = b.dataset.move === 'up' ? -1 : 1
          const next = [...toolbarPrefs.order]
          const swapIdx = i + dir
          if (swapIdx >= 0 && swapIdx < next.length) {
            ;[next[i], next[swapIdx]] = [next[swapIdx], next[i]]
            setToolbarOrder(next)
            openPopover('customize')
          }
        })
        popoverEl.appendChild(row)
      }
      if (machine) {
        addTitle('Pin Mac Apps')
        if (!apps.length) void refreshApps().then(() => { if (activePopover === 'customize') openPopover('customize') })
        const pinnedSet = new Set(toolbarPrefs.pinnedBundles)
        for (const app of apps.slice(0, 6)) {
          const pinned = pinnedSet.has(app.id)
          addRow(app.name, pinned ? 'Pinned' : 'Pin', pinned, () => {
            togglePinnedBundle(app.id)
            openPopover('customize')
          })
        }
      }
      addRow('← Back to Settings', '', false, () => openPopover('settings'))
    } else if (kind === 'overflow') {
      addTitle('More Controls')
      for (const id of currentShedItems) {
        const meta =
          id === 'mic'
            ? macMicLive ? 'Live' : 'Off'
            : id === 'camera'
              ? camState.active ? 'Live' : 'Off'
              : id === 'zoom'
                ? `${zoomScale <= 1.02 ? '1' : zoomScale.toFixed(1)}×`
                : ''
        const active = (id === 'mic' && macMicLive) || (id === 'camera' && camState.active)
        addRow(itemLabel(id), meta, active, () => {
          closeRemotePopovers()
          handleToolbarAction(id)
        })
      }
      addRow('Customize Toolbar…', '', false, () => openPopover('customize'))
    } else if (kind === 'displays') {
      addTitle('Display & Viewport')
      const displayBtn = document.getElementById('display-btn')
      if (displayBtn && !displayBtn.closest('[hidden]') && !displayBtn.matches(':disabled')) {
        addRow('Switch Mac Display', 'Monitors', false, () => {
          closeRemotePopovers()
          displayBtn.click()
        })
      }
      addRow('Toggle Fullscreen', isFullscreen ? 'Exit' : 'Enter', isFullscreen, () => {
        closeRemotePopovers()
        if (nativeHost) {
          window.webkit?.messageHandlers?.reflexNative?.postMessage({action: 'toggleFullscreen'})
        } else {
          document.getElementById('fs-btn')?.click()
        }
      })
      addRow('Zoom 100% Fit', `${zoomScale.toFixed(1)}×`, zoomScale <= 1.02, () => {
        setZoom(1.0)
        closeRemotePopovers()
      })
      addRow('Zoom 2.5×', 'Inspect', zoomScale > 1.05, () => {
        setZoom(2.5)
        closeRemotePopovers()
      })
    } else if (kind === 'layout') {
      addTitle('Pointer & Posture Controls')
      addRow('Screen as trackpad', 'Default fullscreen', pointerMode === 'screen-trackpad' && !trackpadDeckOpen, () => {
        setPointerMode('screen-trackpad')
        closeRemotePopovers()
      })
      addRow('Direct Touch mode', 'Tap & drag directly', pointerMode === 'direct-touch', () => {
        setPointerMode('direct-touch')
        closeRemotePopovers()
      })
      addRow('Dedicated Trackpad deck', 'Tap to click · hold to drag', pointerMode === 'trackpad' || trackpadDeckOpen, () => {
        setPointerMode('trackpad')
        closeRemotePopovers()
      })
      addRow('Posture: Auto', manualPosturePref === 'auto' ? resolvedPosture : 'Follow device', manualPosturePref === 'auto', () => {
        setPosture('auto')
        closeRemotePopovers()
      })
      addRow('Posture: Clamshell 6-row', 'Mini MacBook mode', resolvedPosture === 'clamshell', () => {
        setPosture('clamshell')
        closeRemotePopovers()
      })
      addRow('Posture: Unfolded Flat', 'Full viewport', resolvedPosture === 'landscape', () => {
        setPosture('landscape')
        closeRemotePopovers()
      })
    } else if (kind === 'mic') {
      addTitle('Microphone & Dictation')
      addRow('Start voice typing', 'Dictate into Mac', dictatingActive, () => {
        closeRemotePopovers()
        setInputMode('mac', {startDictation: true})
      })
      addRow(
        macMicLive ? 'Turn off Reflex Microphone' : 'Use as Mac mic',
        'Reflex Microphone on Mac',
        macMicLive,
        () => {
          closeRemotePopovers()
          setMacMicLive(!macMicLive)
        },
      )
    } else if (kind === 'camera') {
      addTitle('Reflex Camera')
      addRow(camState.active ? 'Stop Camera' : 'Start Camera', camState.label || 'Video', camState.active, () => {
        closeRemotePopovers()
        toggleCamera()
      })
      if (camState.active && (camState.canFlip || camState.devices.length > 1)) {
        addRow('Flip / Switch Camera', 'Next input', false, () => {
          closeRemotePopovers()
          flipCamera()
        })
      }
    } else if (kind === 'audio') {
      addTitle('Host Audio & Volume')
      if (canControlHostAudio) {
        const button = addRow('Play audio on host', 'Checking…', !!hostAudio?.playOnHost, () => {
          if (hostAudio) void syncHostAudio(!hostAudio.playOnHost)
        })
        button.dataset.hostAudio = ''
        renderHostAudio(button)
      }
      addRow('Mute / Unmute Mac', 'Host volume', false, () => {
        closeRemotePopovers()
        void sendDesktopAction('volume-mute', hostFocusGen)
      })
      addRow('Volume Down', 'Host', false, () => {
        void sendDesktopAction('volume-down', hostFocusGen)
      })
      addRow('Volume Up', 'Host', false, () => {
        void sendDesktopAction('volume-up', hostFocusGen)
      })
    } else if (kind === 'lock') {
      addTitle('Mac Security & Power')
      addRow('Lock Mac Screen', '⌃⌘Q', false, () => {
        closeRemotePopovers()
        void sendDesktopAction('lock', hostFocusGen)
      })
      addRow('Sleep Mac', 'System sleep', false, () => {
        closeRemotePopovers()
        void sendDesktopAction('sleep', hostFocusGen)
      })
    } else if (kind === 'stats') {
      addTitle('Live Stream & Route')
      const m = window.voxlStats
      const hasPerf = Boolean(m && typeof m.fps === 'number' && Number.isFinite(m.fps) && typeof m.kbps === 'number' && Number.isFinite(m.kbps))
      const hasLatency = Boolean(
        m &&
          typeof m.decodeMs === 'number' &&
          Number.isFinite(m.decodeMs) &&
          typeof m.pipeMs === 'number' &&
          Number.isFinite(m.pipeMs),
      )
      addRow('Route', 'Unavailable', false, () => {})
      addRow(
        'Performance',
        hasPerf && m ? `${m.fps.toFixed(0)} fps · ${(m.kbps / 1000).toFixed(1)} Mbps` : 'Unavailable',
        false,
        () => {},
      )
      addRow(
        'Latency',
        hasLatency && m ? `decode ${m.decodeMs.toFixed(1)}ms · pipe ${m.pipeMs.toFixed(1)}ms` : '—',
        false,
        () => {},
      )
      addRow('Toggle overlay stats', showStatsHud ? 'Visible' : 'Hidden', showStatsHud, () => {
        toggleStatsHud()
        closeRemotePopovers()
      })
    } else if (kind === 'arrange') {
      addTitle('Window Arrange & Zoom')
      addRow('100% Fit viewport', 'Reset zoom', zoomScale <= 1.02, () => {
        setZoom(1.0)
        closeRemotePopovers()
      })
      addRow('Zoom 2.5×', 'Precision inspect', zoomScale > 1.02, () => {
        setZoom(2.5)
        closeRemotePopovers()
      })
      addRow('Snap Left Half', '⌃⌥←', false, () => {
        sendKeyTap('ArrowLeft', 'ArrowLeft', {ctrl: true, alt: true})
        closeRemotePopovers()
      })
      addRow('Snap Right Half', '⌃⌥→', false, () => {
        sendKeyTap('ArrowRight', 'ArrowRight', {ctrl: true, alt: true})
        closeRemotePopovers()
      })
    }
    popoverEl.classList.add('open')
  }

  async function refreshAgentState() {
    if (agentPollBusy || document.hidden || typeof fetch !== 'function' || !/^https?:$/.test(location.protocol || '')) return
    agentPollBusy = true
    try {
      const res = await fetch('/api/state', {cache: 'no-store'})
      if (!res.ok) return
      const data = await res.json().catch(() => null)
      if (!data || typeof data !== 'object') return
      const agents = Array.isArray(data?.agents) ? data.agents : []
      const inbox = Array.isArray(data?.inbox) ? data.inbox : []
      const actionableInbox = inbox.filter(
        (i: {kind?: string; options?: unknown[]}) =>
          i && (i.kind === 'ask' || (Array.isArray(i.options) && i.options.length > 0)),
      )
      const working = agents.filter((a: {status?: string}) => a?.status === 'working')
      const blocked = agents.filter((a: {status?: string}) => a?.status === 'blocked')
      const blockedCount = Math.max(blocked.length, actionableInbox.length)
      const topInbox = actionableInbox[0]
      const primary = blocked[0] || working[0] || agents[0]
      agentState = {
        status: blockedCount > 0 ? 'blocked' : working.length > 0 ? 'working' : agents.length > 0 ? 'done' : 'idle',
        blockedCount,
        workingCount: working.length,
        agentPane: String(topInbox?.pane || primary?.pane || ''),
        agentTitle: String(topInbox?.title || primary?.title || primary?.pane || 'Reflex Agents'),
        question: String(
          topInbox?.body ||
            (working.length > 0
              ? `${working.length} agent${working.length === 1 ? '' : 's'} active`
              : agents.length > 0
                ? `${agents.length} agent session${agents.length === 1 ? '' : 's'} connected`
                : 'No active agent sessions right now.'),
        ),
      }
      syncHotbarVisuals()
    } catch {
    } finally {
      agentPollBusy = false
    }
  }

  function renderPeekSheet(askFocus = false) {
    const existingInput = peekSheet.querySelector<HTMLInputElement>('#rx-peek-form input')
    if (existingInput && peekOpen) {
      peekDraft = existingInput.value
      const beadSpan = peekSheet.querySelector<HTMLElement>('[data-rx-peek-bead]')
      if (beadSpan) beadSpan.className = 'rx-bead ' + (agentState.blockedCount > 0 ? 'blocked' : agentState.status)
      const statusText = peekSheet.querySelector<HTMLElement>('[data-rx-peek-status]')
      if (statusText) {
        statusText.textContent =
          'Reflex Agents · ' +
          (agentState.blockedCount > 0
            ? `${agentState.blockedCount} waiting`
            : agentState.workingCount > 0
              ? `${agentState.workingCount} working`
              : 'ready')
      }
      const titleEl = peekSheet.querySelector<HTMLElement>('[data-rx-peek-title]')
      if (titleEl) titleEl.textContent = agentState.agentTitle
      const bodyEl = peekSheet.querySelector<HTMLElement>('[data-rx-peek-body]')
      if (bodyEl) bodyEl.textContent = agentState.question
      const thinkLine = peekSheet.querySelector<HTMLElement>('.rx-thinking-line')
      if (thinkLine) thinkLine.hidden = agentState.status !== 'working'
      return
    }

    peekSheet.replaceChildren()
    const header = document.createElement('div')
    header.style.display = 'flex'
    header.style.alignItems = 'center'
    header.style.justifyContent = 'space-between'
    header.style.gap = '8px'

    const statusWrap = document.createElement('span')
    statusWrap.style.display = 'inline-flex'
    statusWrap.style.alignItems = 'center'
    statusWrap.style.gap = '8px'
    statusWrap.style.font = '650 13px/1 var(--rx-rounded)'

    const beadSpan = document.createElement('span')
    beadSpan.dataset.rxPeekBead = ''
    beadSpan.className = 'rx-bead ' + (agentState.blockedCount > 0 ? 'blocked' : agentState.status)
    const statusText = document.createElement('span')
    statusText.dataset.rxPeekStatus = ''
    statusText.textContent =
      'Reflex Agents · ' +
      (agentState.blockedCount > 0
        ? `${agentState.blockedCount} waiting`
        : agentState.workingCount > 0
          ? `${agentState.workingCount} working`
          : 'ready')
    statusWrap.append(beadSpan, statusText)

    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'rx-peek-close'
    closeBtn.dataset.rxClosePeek = ''
    closeBtn.textContent = 'Close'
    closeBtn.addEventListener('click', () => closeRemotePopovers())
    header.append(statusWrap, closeBtn)
    peekSheet.appendChild(header)

    const thinkLine = document.createElement('div')
    thinkLine.className = 'rx-thinking-line'
    thinkLine.setAttribute('aria-hidden', 'true')
    thinkLine.hidden = agentState.status !== 'working'
    peekSheet.appendChild(thinkLine)

    const card = document.createElement('div')
    card.className = 'rx-peek-card'
    const titleEl = document.createElement('b')
    titleEl.dataset.rxPeekTitle = ''
    titleEl.textContent = agentState.agentTitle
    const bodyEl = document.createElement('p')
    bodyEl.dataset.rxPeekBody = ''
    bodyEl.textContent = agentState.question
    card.append(titleEl, bodyEl)
    peekSheet.appendChild(card)

    const form = document.createElement('form')
    form.className = 'rx-peek-ask'
    form.id = 'rx-peek-form'
    const input = document.createElement('input')
    input.type = 'text'
    input.placeholder = 'Message active agent…'
    input.setAttribute('aria-label', 'Message active agent')
    input.value = peekDraft
    input.addEventListener('input', () => {
      peekDraft = input.value
    })
    const sendBtn = document.createElement('button')
    sendBtn.type = 'submit'
    sendBtn.textContent = 'Send'
    form.append(input, sendBtn)

    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      const text = input.value.trim()
      if (!text || sendBtn.disabled) return
      if (!agentState.agentPane || typeof fetch !== 'function') {
        showCamToast('No active agent pane to message', 2200)
        return
      }
      sendBtn.disabled = true
      sendBtn.textContent = 'Sending…'
      try {
        const res = await fetch('/api/send', {
          method: 'POST',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify({pane: agentState.agentPane, text}),
        })
        if (!res.ok) {
          const errData = await res.json().catch(() => null)
          const errMsg =
            errData && typeof errData.error === 'string' && errData.error ? errData.error : 'Could not send to agent'
          showCamToast(errMsg, 2600)
          return
        }
        const data = await res.json().catch(() => null)
        const accepted = Boolean(data && typeof data === 'object' && data.ok !== false)
        if (!accepted) {
          const errMsg = data && typeof data.error === 'string' && data.error ? data.error : 'Could not send to agent'
          showCamToast(errMsg, 2600)
          return
        }
        peekDraft = ''
        input.value = ''
        closeRemotePopovers()
        const receipt =
          typeof data.status === 'string' && data.status
            ? data.status
            : `Queued for ${agentState.agentTitle}`
        showCamToast(receipt, 2400)
      } catch {
        showCamToast('Could not reach Reflex daemon', 2600)
      } finally {
        sendBtn.disabled = false
        sendBtn.textContent = 'Send'
      }
    })
    peekSheet.appendChild(form)

    peekOpen = true
    activePopover = ''
    popoverEl.classList.remove('open')
    peekSheet.classList.add('open')
    if (askFocus) {
      setTimeout(() => input.focus(), 40)
    }
  }

  // ---------- Unified Persistent Slim Toolbar (#rx-toolbar) ----------
  const toolbarEl = document.createElement('div')
  toolbarEl.id = 'rx-toolbar'
  toolbarEl.className = 'rx-ov'
  toolbarEl.setAttribute('role', 'toolbar')
  toolbarEl.setAttribute('aria-label', 'Remote desktop controls')
  toolbarEl.dataset.edge = toolbarPrefs.edge
  toolbarEl.dataset.orientation = toolbarPrefs.edge === 'seam' ? 'horizontal' : 'vertical'
  toolbarEl.dataset.mode = 'normal'
  toolbarEl.innerHTML = `
    <button type="button" class="rx-tb-grip" aria-label="Drag toolbar to dock" title="Drag to dock left, right, or seam"></button>
    <div class="rx-tb-zone rx-tb-z1" id="rx-tb-zone-1"></div>
    <span class="rx-tb-sep" aria-hidden="true"></span>
    <div class="rx-tb-zone rx-tb-z2" id="rx-tb-zone-2"></div>
    <span class="rx-tb-sep" aria-hidden="true"></span>
    <div class="rx-tb-zone rx-tb-z3" id="rx-tb-zone-3"></div>
    <button type="button" class="rx-tb-resize-handle" aria-label="Resize toolbar slots" title="Drag to resize toolbar"></button>
  `
  document.body.appendChild(toolbarEl)

  const tbZone1 = toolbarEl.querySelector('#rx-tb-zone-1') as HTMLElement
  const tbZone2 = toolbarEl.querySelector('#rx-tb-zone-2') as HTMLElement
  const tbZone3 = toolbarEl.querySelector('#rx-tb-zone-3') as HTMLElement
  const tbGrip = toolbarEl.querySelector('.rx-tb-grip') as HTMLButtonElement
  const tbResize = toolbarEl.querySelector('.rx-tb-resize-handle') as HTMLButtonElement

  const tuckTab = document.createElement('button')
  tuckTab.id = 'rx-tuck-tab'
  tuckTab.type = 'button'
  tuckTab.className = 'rx-ov'
  tuckTab.setAttribute('aria-label', 'Show remote controls toolbar')
  tuckTab.title = 'Show toolbar'
  tuckTab.dataset.edge = toolbarPrefs.edge
  tuckTab.innerHTML = `<span class="rx-tuck-amber-dot" hidden></span><span class="rx-tuck-pill"><span class="rx-tuck-bar"></span></span>`
  document.body.appendChild(tuckTab)

  // Classic 3-Capsule Hotbar (opt-in via Settings -> Toolbar Style: Classic 3-Capsule)
  const hotbarEl = document.createElement('div')
  hotbarEl.id = 'rx-hotbar'
  hotbarEl.className = 'rx-ov'
  hotbarEl.setAttribute('role', 'toolbar')
  hotbarEl.setAttribute('aria-label', 'Classic remote desktop controls')
  hotbarEl.innerHTML = `
    <div class="rx-capsule" id="rx-cap-1">
      ${embeddedStream ? '<button type="button" class="rx-hb-btn" data-classic-hb="back" aria-label="Close stream">‹</button>' : ''}
      <button type="button" class="rx-hb-btn" data-classic-hb="settings" title="Settings" aria-label="Settings">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z"/></svg>
      </button>
      <button type="button" class="rx-hb-btn" data-classic-hb="displays" title="Display & Fullscreen" aria-label="Displays">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="3" width="20" height="14" rx="2.5"/><path d="M8 21h8M12 17v4"/></svg>
      </button>
      <button type="button" class="rx-hb-btn" data-classic-hb="layout" title="Controls layout & pointer mode" aria-label="Controls layout">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>
      </button>
      <button type="button" class="rx-hb-btn rx-agent-bead-btn" data-classic-hb="agent-bead" title="Reflex Agents Peek" aria-label="Reflex Agents">
        <span class="rx-bead working" data-classic-bead></span>
        <span class="rx-bead-count" data-classic-bead-count hidden></span>
      </button>
    </div>
    <div class="rx-capsule scroll-cap" id="rx-cap-2">
      <button type="button" class="rx-hb-btn" data-classic-hb="send" title="Send photo or file to Mac" aria-label="Send to Mac">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
      </button>
      <button type="button" class="rx-hb-btn" data-classic-hb="touch" title="Direct Touch mode" aria-label="Direct Touch mode">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 11V5a1.5 1.5 0 0 1 3 0v6m0-2a1.5 1.5 0 0 1 3 0v3m0-1a1.5 1.5 0 0 1 3 0v4a7 7 0 0 1-7 7h-2a7 7 0 0 1-6.2-3.8L5.3 13a1.5 1.5 0 0 1 2.4-1.7L12 15"/></svg>
      </button>
      <button type="button" class="rx-hb-btn" data-classic-hb="quick" title="Quick Open" aria-label="Quick Open">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6"/><path d="m20 20-4.5-4.5"/></svg>
      </button>
      <button type="button" class="rx-hb-btn" data-classic-hb="camera" title="Reflex Camera" aria-label="Reflex Camera">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 8.5V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-1.5l6 3V5.5l-6 3Z"/></svg>
      </button>
      <button type="button" class="rx-hb-btn" data-classic-hb="mic" title="Microphone passthrough" aria-label="Microphone passthrough" aria-pressed="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8"/></svg>
      </button>
    </div>
    <div class="rx-capsule" id="rx-cap-3">
      <button type="button" class="rx-hb-btn" data-classic-hb="dictate" title="Voice typing" aria-label="Voice typing">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/></svg>
      </button>
      <button type="button" class="rx-hb-btn" data-classic-hb="keydeck" title="Toggle Reflex KeyDeck" aria-label="Toggle KeyDeck">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8"/></svg>
      </button>
    </div>
    <button type="button" id="rx-hotbar-collapse" aria-label="Collapse hotbar" title="Collapse hotbar"></button>
  `
  document.body.appendChild(hotbarEl)

  const hotbarPill = document.createElement('button')
  hotbarPill.id = 'rx-hotbar-pill'
  hotbarPill.type = 'button'
  hotbarPill.className = 'rx-ov'
  hotbarPill.setAttribute('aria-label', 'Expand remote controls')
  hotbarPill.innerHTML = `<span class="bar"></span>`
  hotbarPill.addEventListener('click', (e) => {
    e.stopPropagation()
    setHotbarCollapsed(false)
    wakeHotbar()
  })
  document.body.appendChild(hotbarPill)

  const trackpadDeck = document.createElement('div')
  trackpadDeck.id = 'rx-trackpad-deck'
  trackpadDeck.className = 'rx-ov'
  trackpadDeck.innerHTML = `
    <div class="rx-tp-body">
      <div class="rx-tp-well" id="rx-tp-well">
        <div class="rx-tp-hint">Tap to click · Hold to drag · Pinch for Quick Open</div>
        <div class="rx-pad-halo" id="rx-pad-halo"></div>
      </div>

    </div>
    <div class="rx-tp-dock">
      <button type="button" class="rx-tp-thumb" data-tp-action="kbd" aria-label="Open KeyDeck">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8"/></svg>
      </button>
      <button type="button" class="rx-tp-thumb" data-tp-action="quick" aria-label="Quick Open">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
      </button>
      <button type="button" class="rx-tp-thumb mic" data-tp-action="mic" aria-label="Start dictation">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/></svg>
      </button>
      <button type="button" class="rx-tp-thumb" data-tp-action="close" aria-label="Hide trackpad">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
      </button>
    </div>
  `
  document.body.appendChild(trackpadDeck)

  trackpadDeck.querySelector('[data-tp-action="kbd"]')?.addEventListener('click', (e) => {
    e.stopPropagation()
    setInputMode('mac')
  })
  trackpadDeck.querySelector('[data-tp-action="mic"]')?.addEventListener('click', (e) => {
    e.stopPropagation()
    setInputMode('mac', {startDictation: true})
  })
  trackpadDeck.querySelector('[data-tp-action="close"]')?.addEventListener('click', (e) => {
    e.stopPropagation()
    setInputMode('none')
  })

  const keydeckHost = document.createElement('div')
  keydeckHost.id = 'rx-keydeck-host'
  keydeckHost.className = 'rx-ov'
  const keydeckInner = document.createElement('div')
  keydeckInner.className = 'rx-keydeck-inner'
  keydeckHost.appendChild(keydeckInner)
  document.body.appendChild(keydeckHost)

  // Observe baseline KeyDeck dictation pill so Zone 2 dictation state stays in sync pre-merge too.
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => {
      const hasVisiblePill = Boolean(keydeckHost.querySelector('.rkbd-dictation-pill:not([hidden])'))
      const st = keyDeckCtrl?.getState?.() as {dictating?: boolean} | undefined
      const nextDictating = typeof st?.dictating === 'boolean' ? st.dictating : hasVisiblePill
      if (nextDictating !== dictatingActive) {
        dictatingActive = nextDictating
        renderSlimToolbar()
      }
    }).observe(keydeckHost, {childList: true, subtree: true, attributes: true, attributeFilter: ['hidden']})
  }

  // ---------- Slim Toolbar SVG Icons & Rendering ----------
  const TB_SVG = {
    settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z"/></svg>`,
    displays: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="3" width="20" height="14" rx="2.5"/><path d="M8 21h8M12 17v4"/></svg>`,
    controls: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/></svg>`,
    dictate: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4"/></svg>`,
    audio: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
    send: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`,
    camera: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 8.5V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-1.5l6 3V5.5l-6 3Z"/></svg>`,
    mic: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8"/></svg>`,
    mission: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/></svg>`,
    lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`,
    overflow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`,
    quick: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6"/><path d="m20 20-4.5-4.5"/></svg>`,
    mac: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8"/></svg>`,
    macPad: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="2" y="4" width="20" height="16" rx="2.5"/><rect x="8.5" y="8" width="7" height="8" rx="1.2"/><path d="M5 9h.01M5 13h.01M19 9h.01M19 13h.01"/></svg>`,
    trackpad: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 15h18M12 15v5"/></svg>`,
    appFallback: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="4.5"/><path d="M8 12h8M12 8v8"/></svg>`,
    cancel: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
    ret: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 10l-5 5 5 5"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>`,
    check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`,
    tuckDown: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 9 5 5 5-5"/><path d="M6 18h12"/></svg>`,
    tuckRight: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 7 5 5-5 5"/><path d="M18 6v12"/></svg>`,
    tuckLeft: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 7-5 5 5 5"/><path d="M6 6v12"/></svg>`,
  }

  function findCachedApp(bundleId: string | null): MacApp | undefined {
    if (!bundleId) return undefined
    const needle = bundleId.toLowerCase()
    return apps.find((a) => a.id.toLowerCase() === needle)
  }

  function syncClassicHookOwnership() {
    const slim = toolbarStyle === 'slim'
    // Keep #rx-hotbar-bead, #rx-hotbar-bead-count, and [data-hb=...] uniquely on the active bar!
    const classicBtns = hotbarEl.querySelectorAll<HTMLElement>('[data-classic-hb]')
    for (const el of classicBtns) {
      if (slim) el.removeAttribute('data-hb')
      else el.setAttribute('data-hb', el.dataset.classicHb || '')
    }
    const classicBead = hotbarEl.querySelector<HTMLElement>('[data-classic-bead]')
    const classicCount = hotbarEl.querySelector<HTMLElement>('[data-classic-bead-count]')
    if (classicBead) {
      if (slim) classicBead.removeAttribute('id')
      else classicBead.id = 'rx-hotbar-bead'
    }
    if (classicCount) {
      if (slim) classicCount.removeAttribute('id')
      else classicCount.id = 'rx-hotbar-bead-count'
    }
  }

  function getActiveDeckEl(): HTMLElement | null {
    return holdBarOpen ? keydeckHost : trackpadDeckOpen ? trackpadDeck : null
  }

  function readSafeAreaInsets() {
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(toolbarEl) : null
    const parsePx = (v: string | undefined) => {
      const n = parseFloat(v || '0')
      return Number.isFinite(n) && n > 0 ? n : 0
    }
    return {
      left: parsePx(cs?.getPropertyValue('--rx-sai-left')),
      right: parsePx(cs?.getPropertyValue('--rx-sai-right')),
      top: parsePx(cs?.getPropertyValue('--rx-sai-top')),
      bottom: parsePx(cs?.getPropertyValue('--rx-sai-bottom')),
    }
  }

  function computeVerticalBounds() {
    const vh = window.innerHeight || 768
    const sai = readSafeAreaInsets()
    const deck = getActiveDeckEl()
    const deckH = deck ? deck.offsetHeight : 0
    const safeTop = Math.max(10, Math.ceil(sai.top) + 6)
    const safeBottom = Math.max(10, Math.ceil(sai.bottom) + 6)
    let bottomMax = vh - deckH - safeBottom
    if (resolvedPosture === 'clamshell') {
      // Strictly stay above the 14px hinge crease (50vh - 7px .. 50vh + 7px)
      bottomMax = Math.min(bottomMax, Math.floor(vh / 2) - 11)
    }
    return {topMin: safeTop, bottomMax: Math.max(safeTop + 120, bottomMax), deckH}
  }

  function computeTotalToolbarButtonBudget(): number {
    const isVert = toolbarPrefs.edge === 'left' || toolbarPrefs.edge === 'right'
    const sai = readSafeAreaInsets()
    if (isVert) {
      const {topMin, bottomMax} = computeVerticalBounds()
      const availH = Math.max(0, bottomMax - topMin)
      // border (2) + padding (12) + grip (14) + resize handle (14) + 2 seps (10) + outer gaps (24) = 76
      const stride = resolvedPosture === 'clamshell' ? 38 : 40
      return Math.max(4, Math.floor((availH - 76 + 2) / stride))
    }
    const vw = window.innerWidth || 1024
    const availW = Math.max(0, vw - 12 - sai.left - sai.right)
    const narrow = vw <= 440
    // border (2) + padding (8 or 12) + grip (10 or 14) + 2 seps (6 or 10) + outer gaps (10 or 20) + 4px text chip cushion
    const overhead = narrow ? 40 : 62
    const stride = narrow ? 37 : 38
    return Math.max(5, Math.floor((availW - overhead) / stride))
  }

  const tbButtonPool = new Map<string, HTMLButtonElement>()
  function syncZoneChildren(zone: HTMLElement, desired: HTMLElement[]) {
    for (let i = 0; i < desired.length; i++) {
      const node = desired[i]
      if (zone.children[i] !== node) {
        zone.insertBefore(node, zone.children[i] || null)
      }
    }
    while (zone.children.length > desired.length) {
      zone.lastElementChild?.remove()
    }
  }

  const SAFE_BASE64_RE = /^[A-Za-z0-9+/=\s]+$/

  function makeTbBtn(
    tbId: string,
    opts: {
      poolKey?: string
      hb?: string
      title: string
      ariaLabel: string
      html?: string
      text?: string
      iconPng?: string
      cls?: string
      on?: boolean
      extraAttrs?: Record<string, string>
    },
  ): HTMLButtonElement {
    const key = opts.poolKey || tbId
    let b = tbButtonPool.get(key)
    if (!b) {
      b = document.createElement('button')
      b.type = 'button'
      tbButtonPool.set(key, b)
    }
    b.className = 'rx-tb-btn' + (opts.cls ? ' ' + opts.cls : '') + (opts.on ? ' on' : '')
    b.dataset.tb = tbId
    b.hidden = false
    delete b.dataset.shed
    if (opts.hb && toolbarStyle === 'slim') b.setAttribute('data-hb', opts.hb)
    else b.removeAttribute('data-hb')
    b.title = opts.title
    b.setAttribute('aria-label', opts.ariaLabel)
    if (opts.extraAttrs) {
      for (const [k, v] of Object.entries(opts.extraAttrs)) b.setAttribute(k, v)
    }
    if (opts.iconPng && SAFE_BASE64_RE.test(opts.iconPng)) {
      const sig = 'png:' + opts.iconPng.slice(0, 48) + ':' + opts.iconPng.length
      if (b.dataset.htmlKey !== sig) {
        const img = document.createElement('img')
        img.src = 'data:image/png;base64,' + opts.iconPng.replace(/\s+/g, '')
        img.alt = ''
        b.replaceChildren(img)
        b.dataset.htmlKey = sig
      }
    } else if (typeof opts.text === 'string') {
      const sig = 'txt:' + opts.text
      if (b.dataset.htmlKey !== sig) {
        b.textContent = opts.text
        b.dataset.htmlKey = sig
      }
    } else if (typeof opts.html === 'string' && b.dataset.htmlKey !== opts.html) {
      b.innerHTML = opts.html
      b.dataset.htmlKey = opts.html
    }
    return b
  }

  function renderSlimToolbar() {
    syncClassicHookOwnership()
    const isVert = toolbarPrefs.edge === 'left' || toolbarPrefs.edge === 'right'
    toolbarEl.dataset.edge = toolbarPrefs.edge
    toolbarEl.dataset.orientation = isVert ? 'vertical' : 'horizontal'
    toolbarEl.dataset.mode = dictatingActive ? 'dictation' : inputMode === 'abc' ? 'abc' : 'normal'

    const ro = isReadOnlyDesk()
    const showMacPad =
      (window.innerHeight || 768) >= 500 && ((window.innerWidth || 1024) >= 520 || resolvedPosture === 'clamshell')
    const showFrontApp = Boolean(
      !dictatingActive &&
        inputMode !== 'abc' &&
        hostFrontBundleId &&
        hostContextSupported &&
        hostLocked === false &&
        !ro,
    )

    // Build candidate Zone 2 customizable items (+ pinned Mac apps) for normal mode
    const macOnlyHidden = hostContextKnown && !hostContextSupported
    const z2Customizable: string[] = []
    if (!dictatingActive && inputMode !== 'abc') {
      for (const id of toolbarPrefs.order) {
        if (macOnlyHidden && (id === 'lock' || id === 'mission-control')) continue
        z2Customizable.push(id)
        if (id === 'zoom') {
          for (const bundle of toolbarPrefs.pinnedBundles) z2Customizable.push('app:' + bundle)
        }
      }
    }

    // Unified width/height budget across Zone 1 + Zone 2 + Zone 3 (every visible button >= 36px, zero overlap!)
    const totalBudget = computeTotalToolbarButtonBudget()

    const z1Required = new Set<string>(['displays', 'tuck'])
    if (embeddedStream) z1Required.add('back')

    const z3All: string[] = ['quick', 'abc', 'mac']
    if (showMacPad) z3All.push('mac-pad')
    z3All.push('trackpad')

    const z3Required = new Set<string>()
    if (inputMode === 'abc') z3Required.add('abc')
    else if (inputMode === 'mac') z3Required.add('mac')
    else if (inputMode === 'mac-pad') z3Required.add(showMacPad ? 'mac-pad' : 'mac')
    else if (inputMode === 'trackpad') z3Required.add('trackpad')
    else {
      z3Required.add('abc')
      z3Required.add('mac')
      z3Required.add('trackpad')
    }

    const z2FixedCount = dictatingActive || inputMode === 'abc' ? 3 : 0

    // Optional Z1/Z3 anchors in keep-priority order (shed lowest-priority first into ⌄ Overflow)
    const optionalKeepOrder: string[] =
      inputMode === 'abc'
        ? ['mac', 'trackpad', 'controls', 'settings', 'agent-bead', 'quick']
        : dictatingActive
          ? ['controls', 'abc', 'mac', 'mac-pad', 'trackpad', 'settings', 'agent-bead', 'quick']
          : ['abc', 'mac', 'trackpad', 'controls', 'mac-pad', 'quick', 'settings', 'agent-bead']

    const optionalCandidates = optionalKeepOrder.filter((id) => {
      if (id === 'mac-pad' && !showMacPad) return false
      if (z1Required.has(id) || z3Required.has(id)) return false
      return true
    })

    const allAnchorCount = z1Required.size + z3Required.size + optionalCandidates.length
    const normalAllCount = allAnchorCount + (showFrontApp ? 1 : 0) + z2Customizable.length
    const needsAnyShed =
      dictatingActive || inputMode === 'abc'
        ? allAnchorCount + z2FixedCount > totalBudget
        : normalAllCount > totalBudget || z2Customizable.length > toolbarPrefs.maxSlots

    const overflowReserve = needsAnyShed ? 1 : 0
    const requiredTotal = z1Required.size + z2FixedCount + z3Required.size + overflowReserve
    let remainingBudget = Math.max(0, totalBudget - requiredTotal)

    const keptAnchors = new Set<string>([...z1Required, ...z3Required])
    const shedAnchors: string[] = []
    for (const id of optionalCandidates) {
      if (remainingBudget > 0) {
        keptAnchors.add(id)
        remainingBudget--
      } else {
        shedAnchors.push(id)
      }
    }

    // Remaining budget goes to Zone 2 (normal mode): front-app + customizable items up to toolbarPrefs.maxSlots
    let keepFrontApp = false
    let z2VisibleLimit = 0
    if (!dictatingActive && inputMode !== 'abc') {
      const z2SlotCap = Math.min(toolbarPrefs.maxSlots, remainingBudget)
      if (showFrontApp && z2SlotCap > 0) {
        keepFrontApp = true
      }
      const customBudget = Math.max(0, z2SlotCap - (keepFrontApp ? 1 : 0))
      z2VisibleLimit = Math.min(z2Customizable.length, customBudget)
    }

    // Zone 1: System Anchors (required always kept; optional anchors shed into ⌄ when tight)
    const z1Nodes: HTMLElement[] = []
    if (embeddedStream && keptAnchors.has('back')) {
      z1Nodes.push(makeTbBtn('back', {hb: 'back', title: 'Close stream', ariaLabel: 'Close stream', text: '‹'}))
    }
    if (keptAnchors.has('settings')) {
      z1Nodes.push(
        makeTbBtn('settings', {
          hb: 'settings',
          title: 'Settings',
          ariaLabel: 'Settings',
          html: TB_SVG.settings,
          on: activePopover === 'settings' || activePopover === 'customize',
        }),
      )
    }
    if (keptAnchors.has('displays')) {
      z1Nodes.push(
        makeTbBtn('displays', {
          hb: 'displays',
          title: 'Display & Fullscreen (hold for more)',
          ariaLabel: 'Displays',
          html: TB_SVG.displays,
          on: isFullscreen || activePopover === 'displays',
        }),
      )
    }
    if (keptAnchors.has('controls')) {
      z1Nodes.push(
        makeTbBtn('controls', {
          hb: 'layout',
          title: 'Controls & pointer mode',
          ariaLabel: 'Controls layout',
          html: TB_SVG.controls,
          on: activePopover === 'layout',
        }),
      )
    }
    const beadVisibleInZ1 = keptAnchors.has('agent-bead')
    const beadBtn = makeTbBtn('agent-bead', {
      hb: 'agent-bead',
      title: 'Reflex Agents Peek',
      ariaLabel: 'Reflex Agents',
      cls: 'rx-agent-bead-btn',
      html: `<span class="rx-bead working" data-tb-bead></span><span class="rx-bead-count" data-tb-bead-count hidden></span>`,
    })
    const tbBead = beadBtn.querySelector<HTMLElement>('[data-tb-bead]')
    const tbCount = beadBtn.querySelector<HTMLElement>('[data-tb-bead-count]')
    if (tbBead) {
      if (toolbarStyle === 'slim') tbBead.id = 'rx-hotbar-bead'
      else tbBead.removeAttribute('id')
      tbBead.className = 'rx-bead ' + (agentState.blockedCount > 0 ? 'blocked' : agentState.status)
    }
    if (tbCount) {
      if (toolbarStyle === 'slim') tbCount.id = 'rx-hotbar-bead-count'
      else tbCount.removeAttribute('id')
      tbCount.hidden = agentState.blockedCount <= 0
      tbCount.textContent = agentState.blockedCount > 0 ? String(agentState.blockedCount) : ''
    }
    if (!beadVisibleInZ1) {
      beadBtn.hidden = true
      beadBtn.dataset.shed = '1'
    }
    z1Nodes.push(beadBtn)
    syncZoneChildren(tbZone1, z1Nodes)

    // Zone 2: Context & Customizable Middle (swaps in-place for Dictation or Abc modifiers!)
    const z2Nodes: HTMLElement[] = []
    currentShedItems = [...shedAnchors]

    if (dictatingActive) {
      z2Nodes.push(
        makeTbBtn('dict-cancel', {title: 'Cancel dictation', ariaLabel: 'Cancel dictation', html: TB_SVG.cancel}),
      )
      z2Nodes.push(
        makeTbBtn('dict-return', {title: 'Commit dictation and press Return', ariaLabel: 'Commit and Return', html: TB_SVG.ret}),
      )
      z2Nodes.push(
        makeTbBtn('dict-ok', {
          title: 'Commit dictation',
          ariaLabel: 'Commit dictation',
          cls: 'rx-tb-dict-ok',
          html: TB_SVG.check,
        }),
      )
    } else if (inputMode === 'abc') {
      const modDefs: Array<{key: 'meta' | 'ctrl' | 'alt'; sym: string; label: string}> = [
        {key: 'meta', sym: '⌘', label: 'Command modifier (tap one-shot, double-tap lock)'},
        {key: 'ctrl', sym: '⌃', label: 'Control modifier (tap one-shot, double-tap lock)'},
        {key: 'alt', sym: '⌥', label: 'Option modifier (tap one-shot, double-tap lock)'},
      ]
      for (const m of modDefs) {
        const st = abcMods[m.key]
        z2Nodes.push(
          makeTbBtn(`abc-mod-${m.key}`, {
            title: m.label,
            ariaLabel: m.label,
            cls: 'rx-tb-abc-mod',
            text: m.sym,
            extraAttrs: {'data-mod-state': st, 'aria-pressed': String(st !== 'off')},
          }),
        )
      }
    } else {
      // Slot 0: Live Frontmost Mac App Icon (hidden when hostLocked, !supported, read-only, or unknown)
      if (keepFrontApp && hostFrontBundleId) {
        const cached = findCachedApp(hostFrontBundleId)
        z2Nodes.push(
          makeTbBtn('front-app', {
            title: `${hostFrontAppName || hostFrontBundleId} — Tap for commands, hold for Quick Open`,
            ariaLabel: `Frontmost app ${hostFrontAppName || hostFrontBundleId}`,
            cls: 'rx-tb-app-btn',
            on: commandGridOpen,
            iconPng: cached?.png,
            html: TB_SVG.appFallback,
            extraAttrs: {'data-bundle-id': hostFrontBundleId},
          }),
        )
      }

      for (let i = 0; i < z2Customizable.length; i++) {
        const id = z2Customizable[i]
        const isShed = i >= z2VisibleLimit
        if (isShed) currentShedItems.push(id)
        let btn: HTMLButtonElement
        if (id === 'dictate') {
          btn = makeTbBtn('dictate', {
            hb: 'dictate',
            title: 'Voice typing (hold for mic options)',
            ariaLabel: 'Voice typing',
            html: TB_SVG.dictate,
          })
        } else if (id === 'lang') {
          const langEntry = DICTATION_LANGS[dictationLangIdx] || DICTATION_LANGS[0]
          btn = makeTbBtn('lang', {
            title: `Cycle dictation language (${langEntry.label})`,
            ariaLabel: `Dictation language ${langEntry.label}`,
            cls: 'rx-tb-text-chip',
            text: langEntry.short,
          })
        } else if (id === 'host-audio') {
          btn = makeTbBtn('host-audio', {
            title: 'Host audio (hold for volume)',
            ariaLabel: 'Host audio',
            html: TB_SVG.audio,
            on: Boolean(hostAudio?.playOnHost),
          })
        } else if (id === 'send') {
          btn = makeTbBtn('send', {
            hb: 'send',
            title: 'Send photo or file to Mac',
            ariaLabel: 'Send to Mac',
            html: TB_SVG.send,
          })
        } else if (id === 'zoom') {
          const label = `${zoomScale <= 1.02 ? '1' : zoomScale.toFixed(1)}×`
          btn = makeTbBtn('zoom', {
            title: 'Toggle zoom (hold for display options)',
            ariaLabel: `Zoom ${label}`,
            cls: 'rx-tb-text-chip',
            text: label,
            on: zoomScale > 1.05,
          })
        } else if (id === 'camera') {
          btn = makeTbBtn('camera', {
            hb: 'camera',
            title: 'Reflex Camera (hold for switch)',
            ariaLabel: 'Reflex Camera',
            cls: camState.active ? 'cam-on' : '',
            html: TB_SVG.camera,
            extraAttrs: {'aria-pressed': String(camState.active)},
          })
        } else if (id === 'mic') {
          btn = makeTbBtn('mic', {
            hb: 'mic',
            title: 'Microphone passthrough (hold for more)',
            ariaLabel: 'Microphone passthrough',
            cls: macMicLive ? 'mic-live' : '',
            html: TB_SVG.mic,
            extraAttrs: {'aria-pressed': String(macMicLive)},
          })
        } else if (id === 'mission-control') {
          btn = makeTbBtn('mission-control', {
            title: 'Mission Control',
            ariaLabel: 'Mission Control',
            html: TB_SVG.mission,
          })
        } else if (id === 'lock') {
          btn = makeTbBtn('lock', {
            title: 'Lock Mac (hold for Sleep)',
            ariaLabel: 'Lock Mac',
            html: TB_SVG.lock,
          })
        } else if (id.startsWith('app:')) {
          const bundle = id.slice(4)
          const app = findCachedApp(bundle)
          btn = makeTbBtn('pinned-app', {
            poolKey: id,
            title: `Open ${app?.name || bundle}`,
            ariaLabel: `Open ${app?.name || bundle}`,
            cls: 'rx-tb-app-btn',
            iconPng: app?.png,
            html: TB_SVG.appFallback,
            extraAttrs: {'data-bundle': bundle},
          })
        } else {
          continue
        }
        if (isShed) {
          btn.hidden = true
          btn.dataset.shed = '1'
        }
        z2Nodes.push(btn)
      }
    }

    if (currentShedItems.length > 0) {
      const showOverflowAlert = !beadVisibleInZ1 && agentState.blockedCount > 0
      z2Nodes.push(
        makeTbBtn('overflow', {
          title: 'More toolbar controls',
          ariaLabel: 'More controls',
          cls: 'rx-tb-overflow',
          on: activePopover === 'overflow',
          html: TB_SVG.overflow + (showOverflowAlert ? '<span class="rx-tb-overflow-dot" aria-hidden="true"></span>' : ''),
        }),
      )
    }
    syncZoneChildren(tbZone2, z2Nodes)

    // Zone 3: Input Cluster (active input exit ALWAYS kept; optional items shed into ⌄ when tight)
    const z3Nodes: HTMLElement[] = []
    if (keptAnchors.has('quick')) {
      z3Nodes.push(
        makeTbBtn('quick', {
          hb: 'quick',
          title: 'Quick Open / Spotlight',
          ariaLabel: 'Quick Open',
          html: TB_SVG.quick,
        }),
      )
    }
    if (keptAnchors.has('abc')) {
      z3Nodes.push(
        makeTbBtn('abc', {
          title: 'Native OS keyboard (Abc)',
          ariaLabel: 'Native keyboard',
          cls: 'rx-tb-text-chip',
          on: inputMode === 'abc',
          text: 'Abc',
        }),
      )
    }
    if (keptAnchors.has('mac')) {
      z3Nodes.push(
        makeTbBtn('mac', {
          hb: 'keydeck',
          title: 'Mac KeyDeck',
          ariaLabel: 'Toggle KeyDeck',
          on: inputMode === 'mac',
          html: TB_SVG.mac,
        }),
      )
    }
    if (showMacPad && keptAnchors.has('mac-pad')) {
      z3Nodes.push(
        makeTbBtn('mac-pad', {
          title: 'Mac KeyDeck + Mini-Trackpad',
          ariaLabel: 'Mac KeyDeck with Mini-Trackpad',
          on: inputMode === 'mac-pad',
          html: TB_SVG.macPad,
        }),
      )
    }
    if (keptAnchors.has('trackpad')) {
      z3Nodes.push(
        makeTbBtn('trackpad', {
          hb: 'touch',
          title: 'Trackpad / Direct Touch (hold for pointer modes)',
          ariaLabel: 'Trackpad or Direct Touch',
          on: inputMode === 'trackpad' || pointerMode === 'direct-touch',
          html: TB_SVG.trackpad,
        }),
      )
    }
    const tuckIcon =
      toolbarPrefs.edge === 'right' ? TB_SVG.tuckRight : toolbarPrefs.edge === 'left' ? TB_SVG.tuckLeft : TB_SVG.tuckDown
    z3Nodes.push(
      makeTbBtn('tuck', {
        title: 'Hide toolbar',
        ariaLabel: 'Hide toolbar',
        html: tuckIcon,
      }),
    )
    syncZoneChildren(tbZone3, z3Nodes)

    // Update tuck tab amber dot & edge
    tuckTab.dataset.edge = toolbarPrefs.edge
    const amberDot = tuckTab.querySelector<HTMLElement>('.rx-tuck-amber-dot')
    if (amberDot) amberDot.hidden = agentState.blockedCount <= 0

    positionSlimToolbar()
  }

  function computeHorizontalBounds() {
    const vw = window.innerWidth || 1024
    const sai = readSafeAreaInsets()
    const leftMin = Math.max(8, Math.ceil(sai.left) + 6)
    const rightMax = Math.max(leftMin + 120, vw - Math.max(8, Math.ceil(sai.right) + 6))
    return {leftMin, rightMax}
  }

  function positionSlimToolbar() {
    if (toolbarEl.classList.contains('dragging')) return
    const edge = toolbarPrefs.edge
    const deck = getActiveDeckEl()
    const deckH = deck ? deck.offsetHeight : 0
    const {topMin, bottomMax} = computeVerticalBounds()

    if (edge === 'seam') {
      const {leftMin, rightMax} = computeHorizontalBounds()
      const barW = toolbarEl.offsetWidth || Math.min(rightMax - leftMin, 480)
      const hSpan = Math.max(0, rightMax - leftMin - barW)
      const clampedLeft = Math.round(leftMin + hSpan * toolbarPrefs.seamOffsetRatio)
      toolbarEl.style.left = `${clampedLeft}px`
      toolbarEl.style.right = ''
      toolbarEl.style.top = ''
      toolbarEl.style.maxHeight = ''
      toolbarEl.style.transform = ''
      const bottomPx = deckH > 0 ? deckH + 6 : 8
      toolbarEl.style.bottom = `max(${bottomPx}px, env(safe-area-inset-bottom, 0px))`
      const tabCenterX = Math.max(leftMin + 28, Math.min(rightMax - 28, Math.round(clampedLeft + barW / 2)))
      tuckTab.style.left = `${tabCenterX}px`
      tuckTab.style.top = ''
      tuckTab.style.bottom = deckH > 0 ? `${deckH + 6}px` : ''
    } else {
      toolbarEl.style.bottom = ''
      toolbarEl.style.transform = ''
      toolbarEl.style.maxHeight = `${Math.max(120, bottomMax - topMin)}px`
      const railH = toolbarEl.offsetHeight || 280
      const span = Math.max(0, bottomMax - topMin - railH)
      const clampedTop = Math.round(topMin + span * toolbarPrefs.offsetRatio)
      toolbarEl.style.top = `${clampedTop}px`
      if (edge === 'left') {
        toolbarEl.style.left = 'max(8px, env(safe-area-inset-left, 0px))'
        toolbarEl.style.right = ''
      } else {
        toolbarEl.style.right = 'max(8px, env(safe-area-inset-right, 0px))'
        toolbarEl.style.left = ''
      }
      tuckTab.style.left = ''
      const tabTop = Math.max(topMin + 12, Math.min(bottomMax - 52, Math.round(clampedTop + railH / 2 - 20)))
      tuckTab.style.top = `${tabTop}px`
      tuckTab.style.bottom = ''
    }
  }

  function setToolbarStyle(next: ToolbarStyle) {
    toolbarStyle = next
    saveToolbarPrefsForPosture()
    syncHotbarVisuals()
    keyDeckCtrl?.setExternalToolbar?.(toolbarStyle === 'slim')
  }

  function setToolbarDock(edge: DockEdge, offsetRatio = toolbarPrefs.offsetRatio, seamRatio?: number) {
    toolbarPrefs.edge = edge
    if (edge === 'seam') {
      if (typeof seamRatio === 'number' && Number.isFinite(seamRatio)) {
        toolbarPrefs.seamOffsetRatio = Math.max(0, Math.min(1, seamRatio))
      }
    } else {
      toolbarPrefs.offsetRatio = Math.max(0, Math.min(1, offsetRatio))
    }
    saveToolbarPrefsForPosture()
    renderSlimToolbar()
    fitDeck()
  }

  function setToolbarMaxSlots(slots: number) {
    toolbarPrefs.maxSlots = Math.max(3, Math.min(16, Math.round(slots)))
    saveToolbarPrefsForPosture()
    renderSlimToolbar()
  }

  function setToolbarOrder(order: string[]) {
    const valid = order.filter((id) => DEFAULT_TOOLBAR_ORDER.includes(id))
    const missing = DEFAULT_TOOLBAR_ORDER.filter((id) => !valid.includes(id))
    toolbarPrefs.order = [...valid, ...missing]
    saveToolbarPrefsForPosture()
    renderSlimToolbar()
  }

  function togglePinnedBundle(bundleId: string) {
    if (!bundleId) return
    const idx = toolbarPrefs.pinnedBundles.indexOf(bundleId)
    if (idx >= 0) toolbarPrefs.pinnedBundles.splice(idx, 1)
    else toolbarPrefs.pinnedBundles.push(bundleId)
    saveToolbarPrefsForPosture()
    renderSlimToolbar()
  }

  function setToolbarTucked(tucked: boolean) {
    clearTimeout(toolbarTuckTimer)
    clearTimeout(toolbarUnfurlStage1)
    clearTimeout(toolbarUnfurlStage2)
    toolbarEl.classList.remove('tucking', 'unfurling-shell', 'unfurling-icons')
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    if (tucked) {
      if (toolbarTucked) return
      closeRemotePopovers()
      if (reducedMotion) {
        toolbarTucked = true
        saveToolbarPrefsForPosture()
        syncHotbarVisuals()
        return
      }
      toolbarEl.classList.add('tucking')
      toolbarTuckTimer = window.setTimeout(() => {
        toolbarEl.classList.remove('tucking')
        toolbarTucked = true
        saveToolbarPrefsForPosture()
        syncHotbarVisuals()
      }, 180)
    } else {
      toolbarTucked = false
      saveToolbarPrefsForPosture()
      syncHotbarVisuals()
      if (reducedMotion) return
      // 2-stage glass-first unfurl (260ms total): Stage 1 (0-125ms) glass capsule, Stage 2 (125-260ms) icons fade in
      toolbarEl.classList.add('unfurling-shell')
      toolbarUnfurlStage1 = window.setTimeout(() => {
        toolbarEl.classList.remove('unfurling-shell')
        toolbarEl.classList.add('unfurling-icons')
        toolbarUnfurlStage2 = window.setTimeout(() => {
          toolbarEl.classList.remove('unfurling-icons')
        }, 135)
      }, 125)
    }
  }

  // ---------- Grip Drag + Dotted Landing Previews (ZERO leakage to #surface) ----------
  let gripDragState: {
    pointerId: number
    startX: number
    startY: number
    startLeft: number
    startTop: number
    startW: number
    startH: number
    offsetX: number
    offsetY: number
    moved: boolean
    snapEdge: DockEdge
    snapRatio: number
    snapSeamRatio: number
  } | null = null

  function computeSnapLanding(dragLeft: number, dragTop: number, clientX: number, clientY: number) {
    const vw = window.innerWidth || 1024
    const vh = window.innerHeight || 768
    const baseThreshold = Math.min(92, vw * 0.18)
    const leftThresh = toolbarPrefs.edge === 'left' ? baseThreshold + 24 : baseThreshold
    const rightThresh = toolbarPrefs.edge === 'right' ? baseThreshold + 24 : baseThreshold
    const edge: DockEdge = clientX < leftThresh ? 'left' : clientX > vw - rightThresh ? 'right' : 'seam'
    const {topMin, bottomMax, deckH} = computeVerticalBounds()
    const {leftMin, rightMax} = computeHorizontalBounds()
    if (edge === 'seam') {
      const w =
        toolbarPrefs.edge === 'seam' && toolbarEl.offsetWidth > 120
          ? toolbarEl.offsetWidth
          : Math.min(rightMax - leftMin, 480)
      const h = 46
      const hSpan = Math.max(1, rightMax - leftMin - w)
      const desiredLeft =
        toolbarPrefs.edge === 'seam' ? dragLeft : Math.round(clientX - w / 2)
      const clampedLeft = Math.max(leftMin, Math.min(rightMax - w, Math.round(desiredLeft)))
      const seamRatio = Math.max(0, Math.min(1, (clampedLeft - leftMin) / hSpan))
      let top = vh - (deckH > 0 ? deckH + 6 : 8) - h
      if (resolvedPosture === 'clamshell' && deckH === 0) {
        top = Math.min(top, Math.floor(vh / 2) - 11 - h)
      }
      return {
        edge,
        ratio: toolbarPrefs.offsetRatio,
        seamRatio,
        rect: {left: clampedLeft, top: Math.max(topMin, top), width: w, height: h},
      }
    }
    const w = 48
    const h = Math.min(
      toolbarPrefs.edge !== 'seam' && toolbarEl.offsetHeight > 100 ? toolbarEl.offsetHeight : 280,
      Math.max(140, bottomMax - topMin),
    )
    const vSpan = Math.max(1, bottomMax - topMin - h)
    const desiredTop = toolbarPrefs.edge !== 'seam' ? dragTop : Math.round(clientY - h / 2)
    const clampedTop = Math.max(topMin, Math.min(bottomMax - h, Math.round(desiredTop)))
    const ratio = Math.max(0, Math.min(1, (clampedTop - topMin) / vSpan))
    const left = edge === 'left' ? leftMin : rightMax - w
    return {edge, ratio, seamRatio: toolbarPrefs.seamOffsetRatio, rect: {left, top: clampedTop, width: w, height: h}}
  }

  function showDockPreview(snap: ReturnType<typeof computeSnapLanding>) {
    dockPreview.dataset.orientation = snap.edge === 'seam' ? 'horizontal' : 'vertical'
    dockPreview.style.left = `${snap.rect.left}px`
    dockPreview.style.top = `${snap.rect.top}px`
    dockPreview.style.width = `${snap.rect.width}px`
    dockPreview.style.height = `${snap.rect.height}px`
    dockPreview.classList.add('show')
  }

  tbGrip.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
    e.preventDefault()
    if (!e.isPrimary) return
    closeRemotePopovers()
    tbGrip.setPointerCapture?.(e.pointerId)
    clearTimeout(snapAnimTimer)
    toolbarEl.classList.remove('snapping')
    const r = toolbarEl.getBoundingClientRect()
    gripDragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: r.left,
      startTop: r.top,
      startW: r.width,
      startH: r.height,
      offsetX: e.clientX - r.left,
      offsetY: e.clientY - r.top,
      moved: false,
      snapEdge: toolbarPrefs.edge,
      snapRatio: toolbarPrefs.offsetRatio,
      snapSeamRatio: toolbarPrefs.seamOffsetRatio,
    }
  })
  const onGripMove = (e: PointerEvent) => {
    if (!gripDragState || e.pointerId !== gripDragState.pointerId) return
    e.stopPropagation()
    e.preventDefault()
    const dist = Math.hypot(e.clientX - gripDragState.startX, e.clientY - gripDragState.startY)
    if (!gripDragState.moved) {
      if (dist < 4) return
      gripDragState.moved = true
      toolbarEl.classList.add('dragging')
      toolbarEl.style.left = `${Math.round(gripDragState.startLeft)}px`
      toolbarEl.style.top = `${Math.round(gripDragState.startTop)}px`
      toolbarEl.style.right = ''
      toolbarEl.style.bottom = ''
      toolbarEl.style.transform = ''
    }
    const vw = window.innerWidth || 1024
    const vh = window.innerHeight || 768
    const dragLeft = Math.max(4, Math.min(vw - gripDragState.startW - 4, Math.round(e.clientX - gripDragState.offsetX)))
    const dragTop = Math.max(4, Math.min(vh - gripDragState.startH - 4, Math.round(e.clientY - gripDragState.offsetY)))
    toolbarEl.style.left = `${dragLeft}px`
    toolbarEl.style.top = `${dragTop}px`
    const snap = computeSnapLanding(dragLeft, dragTop, e.clientX, e.clientY)
    gripDragState.snapEdge = snap.edge
    gripDragState.snapRatio = snap.ratio
    gripDragState.snapSeamRatio = snap.seamRatio
    showDockPreview(snap)
  }
  let snapAnimTimer = 0
  const finishGripDrag = (pointerId?: number) => {
    if (!gripDragState) return
    if (typeof pointerId === 'number' && pointerId !== gripDragState.pointerId) return
    const {moved, snapEdge, snapRatio, snapSeamRatio} = gripDragState
    gripDragState = null
    toolbarEl.classList.remove('dragging')
    dockPreview.classList.remove('show')
    if (!moved) return
    const before = toolbarEl.getBoundingClientRect()
    toolbarEl.style.transition = 'none'
    setToolbarDock(snapEdge, snapRatio, snapSeamRatio)
    const after = toolbarEl.getBoundingClientRect()
    const dx = Math.round(before.left - after.left)
    const dy = Math.round(before.top - after.top)
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    if (reducedMotion || (Math.abs(dx) < 2 && Math.abs(dy) < 2)) {
      toolbarEl.style.transition = ''
      toolbarEl.style.transform = ''
      return
    }
    toolbarEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
    void toolbarEl.offsetWidth
    toolbarEl.style.transition = ''
    toolbarEl.classList.add('snapping')
    toolbarEl.style.transform = 'translate3d(0, 0, 0)'
    clearTimeout(snapAnimTimer)
    snapAnimTimer = window.setTimeout(() => {
      toolbarEl.classList.remove('snapping')
      toolbarEl.style.transform = ''
    }, 220)
  }
  const endGripDrag = (e: PointerEvent) => {
    if (!gripDragState || e.pointerId !== gripDragState.pointerId) return
    e.stopPropagation()
    e.preventDefault()
    finishGripDrag(e.pointerId)
  }
  tbGrip.addEventListener('pointermove', onGripMove)
  tbGrip.addEventListener('pointerup', endGripDrag)
  tbGrip.addEventListener('pointercancel', endGripDrag)
  tbGrip.addEventListener('lostpointercapture', (e) => finishGripDrag(e.pointerId))
  window.addEventListener('pointermove', onGripMove)
  window.addEventListener('pointerup', endGripDrag)
  window.addEventListener('pointercancel', endGripDrag)

  // ---------- End-Drag Resize Handle (Vertical Rail, 3..16 slots) ----------
  let resizeDrag: {pointerId: number; startY: number; startSlots: number} | null = null
  tbResize.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
    e.preventDefault()
    if (!e.isPrimary) return
    tbResize.setPointerCapture?.(e.pointerId)
    resizeDrag = {pointerId: e.pointerId, startY: e.clientY, startSlots: toolbarPrefs.maxSlots}
  })
  const onResizeMove = (e: PointerEvent) => {
    if (!resizeDrag || e.pointerId !== resizeDrag.pointerId) return
    e.stopPropagation()
    e.preventDefault()
    const deltaSlots = Math.round((e.clientY - resizeDrag.startY) / 36)
    const next = Math.max(3, Math.min(16, resizeDrag.startSlots + deltaSlots))
    if (next !== toolbarPrefs.maxSlots) setToolbarMaxSlots(next)
  }
  const finishResizeDrag = (pointerId?: number) => {
    if (!resizeDrag) return
    if (typeof pointerId === 'number' && pointerId !== resizeDrag.pointerId) return
    resizeDrag = null
    saveToolbarPrefsForPosture()
  }
  const endResizeDrag = (e: PointerEvent) => {
    if (!resizeDrag || e.pointerId !== resizeDrag.pointerId) return
    e.stopPropagation()
    e.preventDefault()
    finishResizeDrag(e.pointerId)
  }
  tbResize.addEventListener('pointermove', onResizeMove)
  tbResize.addEventListener('pointerup', endResizeDrag)
  tbResize.addEventListener('pointercancel', endResizeDrag)
  tbResize.addEventListener('lostpointercapture', (e) => finishResizeDrag(e.pointerId))
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', endResizeDrag)
  window.addEventListener('pointercancel', endResizeDrag)

  // ---------- Outward Edge Tuck Swipe & Hold-Any-Button-For-More (420ms) ----------
  const HOLDABLE_TB = new Set(['displays', 'mic', 'dictate', 'camera', 'host-audio', 'lock', 'front-app', 'trackpad', 'zoom'])
  let tbSwipeStart: {id: number; x: number; y: number; tucked: boolean} | null = null
  let tbHoldTimer = 0
  let tbHoldStart: {id: number; x: number; y: number; tb: string} | null = null
  let suppressNextTbClick = false
  let suppressNextTbClickTimer = 0

  function armSuppressNextTbClick() {
    suppressNextTbClick = true
    clearTimeout(suppressNextTbClickTimer)
    suppressNextTbClickTimer = window.setTimeout(() => {
      suppressNextTbClick = false
      suppressNextTbClickTimer = 0
    }, 350)
  }

  function clearTbHold() {
    if (tbHoldTimer) {
      clearTimeout(tbHoldTimer)
      tbHoldTimer = 0
    }
    tbHoldStart = null
  }

  toolbarEl.addEventListener(
    'touchstart',
    (e) => {
      const modBtn = (e.target as HTMLElement)?.closest?.<HTMLElement>('.rx-tb-abc-mod')
      if (!modBtn) return
      e.stopPropagation()
      e.preventDefault()
      markAbcModTapping()
    },
    {passive: false},
  )
  toolbarEl.addEventListener('touchend', (e) => {
    const modBtn = (e.target as HTMLElement)?.closest?.<HTMLElement>('.rx-tb-abc-mod')
    if (!modBtn) return
    e.stopPropagation()
    e.preventDefault()
    markAbcModTapping()
    const tb = modBtn.dataset.tb || ''
    if (tb === 'abc-mod-meta') tapAbcMod('meta')
    else if (tb === 'abc-mod-ctrl') tapAbcMod('ctrl')
    else if (tb === 'abc-mod-alt') tapAbcMod('alt')
    suppressAbcModClick = true
    clearTimeout(suppressAbcModClickTimer)
    suppressAbcModClickTimer = window.setTimeout(() => {
      suppressAbcModClick = false
      suppressAbcModClickTimer = 0
    }, 350)
    refocusKbdForAbc()
  })

  toolbarEl.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
    // Keep #kbd focused when tapping toolbar controls (especially Abc ⌘/⌃/⌥ modifiers!)
    const target = e.target as HTMLElement
    if (target?.closest?.('.rx-tb-abc-mod')) {
      e.preventDefault()
      markAbcModTapping()
    } else if (target?.closest?.('.rx-tb-btn')) {
      e.preventDefault()
    }
    wakeHotbar()
    if (!e.isPrimary) return
    if (target.closest('.rx-tb-grip, .rx-tb-resize-handle')) return
    tbSwipeStart = {id: e.pointerId, x: e.clientX, y: e.clientY, tucked: false}
    const btn = target.closest<HTMLElement>('[data-tb]')
    const tb = btn?.dataset.tb || ''
    if (tb && HOLDABLE_TB.has(tb)) {
      clearTbHold()
      tbHoldStart = {id: e.pointerId, x: e.clientX, y: e.clientY, tb}
      tbHoldTimer = window.setTimeout(() => {
        tbHoldTimer = 0
        if (!tbHoldStart || tbHoldStart.id !== e.pointerId) return
        const heldTb = tbHoldStart.tb
        tbHoldStart = null
        armSuppressNextTbClick()
        try {
          navigator.vibrate?.(10)
        } catch {}
        if (heldTb === 'displays' || heldTb === 'zoom') openPopover('displays')
        else if (heldTb === 'mic' || heldTb === 'dictate') openPopover('mic')
        else if (heldTb === 'camera') openPopover('camera')
        else if (heldTb === 'host-audio') openPopover('audio')
        else if (heldTb === 'lock') openPopover('lock')
        else if (heldTb === 'front-app') openQuick()
        else if (heldTb === 'trackpad') openPopover('layout')
      }, 420)
    }
  })

  const onTbWindowMove = (e: PointerEvent) => {
    if (tbHoldStart && e.pointerId === tbHoldStart.id) {
      if (Math.hypot(e.clientX - tbHoldStart.x, e.clientY - tbHoldStart.y) > 10) clearTbHold()
    }
    if (tbSwipeStart && e.pointerId === tbSwipeStart.id && !tbSwipeStart.tucked) {
      const dx = e.clientX - tbSwipeStart.x
      const dy = e.clientY - tbSwipeStart.y
      if (toolbarPrefs.edge === 'right' || toolbarPrefs.edge === 'left') {
        const outward = toolbarPrefs.edge === 'right' ? dx : -dx
        if (outward > 24 && Math.abs(dx) > Math.abs(dy) * 1.15) {
          tbSwipeStart.tucked = true
          armSuppressNextTbClick()
          clearTbHold()
          setToolbarTucked(true)
        }
      } else if (toolbarPrefs.edge === 'seam') {
        if (dy > 24 && Math.abs(dy) > Math.abs(dx) * 1.15) {
          tbSwipeStart.tucked = true
          armSuppressNextTbClick()
          clearTbHold()
          setToolbarTucked(true)
        }
      }
    }
  }

  const endTbPointer = (e: PointerEvent) => {
    if (tbHoldStart && e.pointerId === tbHoldStart.id) clearTbHold()
    if (tbSwipeStart && e.pointerId === tbSwipeStart.id) tbSwipeStart = null
  }
  toolbarEl.addEventListener('pointermove', (e) => {
    e.stopPropagation()
    onTbWindowMove(e)
  })
  toolbarEl.addEventListener('pointerup', (e) => {
    e.stopPropagation()
    endTbPointer(e)
  })
  toolbarEl.addEventListener('pointercancel', (e) => {
    e.stopPropagation()
    endTbPointer(e)
  })
  window.addEventListener('pointermove', onTbWindowMove, {passive: true})
  window.addEventListener('pointerup', endTbPointer, {passive: true})
  window.addEventListener('pointercancel', endTbPointer, {passive: true})

  // Tuck tab inward swipe OR tap to unfurl (2-stage glass-first unfurl)
  let tuckTabSwipe: {id: number; x: number; y: number; fired: boolean} | null = null
  tuckTab.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
    e.preventDefault()
    if (!e.isPrimary) return
    tuckTab.setPointerCapture?.(e.pointerId)
    tuckTabSwipe = {id: e.pointerId, x: e.clientX, y: e.clientY, fired: false}
  })
  tuckTab.addEventListener('pointermove', (e) => {
    e.stopPropagation()
    if (!tuckTabSwipe || e.pointerId !== tuckTabSwipe.id || tuckTabSwipe.fired) return
    const dx = e.clientX - tuckTabSwipe.x
    const dy = e.clientY - tuckTabSwipe.y
    const inward =
      toolbarPrefs.edge === 'right' ? -dx : toolbarPrefs.edge === 'left' ? dx : -dy
    if (inward > 18) {
      tuckTabSwipe.fired = true
      setToolbarTucked(false)
    }
  })
  tuckTab.addEventListener('pointerup', (e) => {
    e.stopPropagation()
    if (!tuckTabSwipe || e.pointerId !== tuckTabSwipe.id) return
    const fired = tuckTabSwipe.fired
    tuckTabSwipe = null
    if (!fired) setToolbarTucked(false)
  })
  tuckTab.addEventListener('pointercancel', (e) => {
    e.stopPropagation()
    tuckTabSwipe = null
  })
  tuckTab.addEventListener('click', (e) => {
    e.stopPropagation()
    // Keyboard / assistive activation fallback
    if (e.detail === 0 || toolbarTucked) setToolbarTucked(false)
  })

  async function launchPinnedApp(bundleId: string): Promise<boolean> {
    const bundle = bundleId.trim()
    if (!bundle) return false
    try {
      await macApps(bundle)
      const cached = findCachedApp(bundle)
      if (cached) cached.running = true
      return true
    } catch {
      showCamToast('Could not open app', 2000)
      return false
    }
  }

  function handleToolbarAction(action: string, btn?: HTMLElement) {
    if (action === 'back') window.parent.postMessage({type: 'reflex:close-stream'}, location.origin)
    else if (action === 'settings') openPopover('settings')
    else if (action === 'displays') openPopover('displays')
    else if (action === 'controls' || action === 'layout') openPopover('layout')
    else if (action === 'agent-bead') {
      if (peekOpen) closeRemotePopovers()
      else {
        void refreshAgentState().then(() => {
          if (peekOpen) renderPeekSheet(false)
        })
        renderPeekSheet(false)
      }
    } else if (action === 'front-app') {
      if (!holdBarOpen || !keyDeckCtrl) {
        setInputMode('mac', {openCommandGrid: true})
        return
      }
      const ctrlAny = keyDeckCtrl as any
      if (typeof ctrlAny?.toggleCommandGrid === 'function') {
        ctrlAny.toggleCommandGrid()
        commandGridOpen = Boolean(ctrlAny.isCommandGridOpen?.() ?? !commandGridOpen)
        renderSlimToolbar()
      } else {
        openQuick()
      }
    } else if (action === 'dict-cancel') {
      ;(keyDeckCtrl as any)?.cancelDictation?.()
      dictatingActive = false
      renderSlimToolbar()
    } else if (action === 'dict-return') {
      ;(keyDeckCtrl as any)?.commitDictation?.(true)
      dictatingActive = false
      renderSlimToolbar()
    } else if (action === 'dict-ok') {
      ;(keyDeckCtrl as any)?.commitDictation?.(false)
      dictatingActive = false
      renderSlimToolbar()
    } else if (action === 'abc-mod-meta' || action === 'abc-mod-ctrl' || action === 'abc-mod-alt') {
      if (suppressAbcModClick) {
        suppressAbcModClick = false
        clearTimeout(suppressAbcModClickTimer)
        suppressAbcModClickTimer = 0
        return
      }
      markAbcModTapping()
      if (action === 'abc-mod-meta') tapAbcMod('meta')
      else if (action === 'abc-mod-ctrl') tapAbcMod('ctrl')
      else tapAbcMod('alt')
      refocusKbdForAbc()
    } else if (action === 'dictate') {
      setInputMode(inputMode === 'mac-pad' ? 'mac-pad' : 'mac', {startDictation: true})
    } else if (action === 'lang') {
      dictationLangIdx = (dictationLangIdx + 1) % DICTATION_LANGS.length
      const nextCode = DICTATION_LANGS[dictationLangIdx].code
      if (typeof (keyDeckCtrl as any)?.setDictationLanguage === 'function') {
        ;(keyDeckCtrl as any).setDictationLanguage(nextCode)
      } else {
        ;(keyDeckCtrl as any)?.cycleDictationLanguage?.()
      }
      renderSlimToolbar()
    } else if (action === 'host-audio') {
      if (canControlHostAudio && hostAudio) void syncHostAudio(!hostAudio.playOnHost)
      else openPopover('audio')
    } else if (action === 'send') {
      document.getElementById('files-btn')?.click()
    } else if (action === 'zoom') {
      setZoom(zoomScale > 1.05 ? 1.0 : 2.5)
    } else if (action === 'camera') {
      toggleCamera()
    } else if (action === 'mic') {
      setMacMicLive(!macMicLive)
    } else if (action === 'mission-control') {
      void sendDesktopAction('mission-control', hostFocusGen)
    } else if (action === 'lock') {
      void sendDesktopAction('lock', hostFocusGen)
    } else if (action === 'pinned-app') {
      const bundle = btn?.dataset.bundle
      if (bundle) void launchPinnedApp(bundle)
    } else if (action.startsWith('app:')) {
      const bundle = action.slice(4)
      if (bundle) void launchPinnedApp(bundle)
    } else if (action === 'overflow') {
      openPopover('overflow')
    } else if (action === 'quick') {
      if (machine) openQuick()
      else void sendDesktopAction('spotlight', hostFocusGen)
    } else if (action === 'abc') {
      setInputMode(inputMode === 'abc' ? 'none' : 'abc')
    } else if (action === 'mac' || action === 'keydeck') {
      setInputMode(inputMode === 'mac' ? 'none' : 'mac')
    } else if (action === 'mac-pad') {
      setInputMode(inputMode === 'mac-pad' ? 'none' : 'mac-pad')
    } else if (action === 'trackpad') {
      setInputMode(inputMode === 'trackpad' ? 'none' : 'trackpad')
    } else if (action === 'touch') {
      setPointerMode(pointerMode === 'direct-touch' ? 'screen-trackpad' : 'direct-touch')
    } else if (action === 'tuck') {
      setToolbarTucked(true)
    }
  }

  toolbarEl.addEventListener('click', (e) => {
    e.stopPropagation()
    if (suppressNextTbClick) {
      suppressNextTbClick = false
      clearTimeout(suppressNextTbClickTimer)
      suppressNextTbClickTimer = 0
      return
    }
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-tb]')
    if (!btn) return
    const action = btn.dataset.tb || ''
    handleToolbarAction(action, btn)
  })

  // Keep Voxl's zoom transform intact. Fit its entire surface above the measured deck & seam toolbar.
  function fitDeck() {
    const surface = document.getElementById('surface')
    if (!surface) return
    const deck = getActiveDeckEl()
    const deckH = deck?.offsetHeight || 0
    const seamToolbarReserve =
      toolbarStyle === 'slim' && !toolbarTucked && !hotbarCollapsed && toolbarPrefs.edge === 'seam' && deck
        ? Math.min(toolbarEl.offsetHeight + 10, Math.max(0, window.innerHeight - deckH - 64))
        : 0
    const available = Math.max(1, window.innerHeight - deckH - seamToolbarReserve)
    // Voxl maps hardware input through the surface rectangle. Scale that same
    // box, including the video stripes and touch pointer, never just the canvas.
    const fit = deck ? Math.min(1, available / Math.max(1, surface.offsetHeight)) : 1
    const scale = fit * zoomScale
    surface.style.scale = scale === 1 ? '' : String(scale)
    // Percentage translation uses the fractional CSS box, unlike offsetWidth.
    const center = (1 - scale) * 50 + '%'
    const y = deck ? `calc(${available / 2 - surface.offsetTop}px - ${scale * 50}%)` : center
    surface.style.translate = deck || scale !== 1 ? `${center} ${y}` : ''
    positionSlimToolbar()
  }
  let lastObservedViewportW = window.innerWidth || 0
  let lastObservedViewportH = window.innerHeight || 0
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      const vw = window.innerWidth || 0
      const vh = window.innerHeight || 0
      if (vw !== lastObservedViewportW || vh !== lastObservedViewportH) {
        lastObservedViewportW = vw
        lastObservedViewportH = vh
        handleViewportResizeOrRotate()
        return
      }
      fitDeck()
    })
    for (const el of [document.documentElement, keydeckHost, trackpadDeck, toolbarEl, document.getElementById('surface')]) {
      if (el) observer.observe(el)
    }
  }
  function syncMountedKeyDeckGeometry() {
    if (!keyDeckCtrl) return
    const wantVariant = resolvedPosture === 'portrait' || resolvedPosture === 'cover' ? 'compact' : 'clamshell'
    keyDeckCtrl.setVariant(wantVariant)
    keyDeckCtrl.setExternalToolbar?.(toolbarStyle === 'slim')
  }

  function handleViewportResizeOrRotate() {
    lastObservedViewportW = window.innerWidth || 0
    lastObservedViewportH = window.innerHeight || 0
    if (inputMode === 'mac-pad' && (window.innerHeight || 768) < 500) {
      setInputMode('mac')
    }
    const segSig = currentSegmentSignature()
    if (segSig !== lastSegmentSig) {
      lastSegmentSig = segSig
      if (manualPosturePref === 'auto') nativePostureOverride = null
      triggerFoldVeil(detectPosture())
      return
    }
    if (manualPosturePref === 'auto' && !nativePostureOverride) {
      const autoNext = detectPosture()
      if (autoNext !== resolvedPosture) {
        applyResolvedPosture(autoNext)
      }
    }
    syncMountedKeyDeckGeometry()
    renderSlimToolbar()
    fitDeck()
  }

  window.addEventListener('resize', handleViewportResizeOrRotate)
  window.addEventListener('orientationchange', handleViewportResizeOrRotate)
  window.visualViewport?.addEventListener?.('resize', handleViewportResizeOrRotate)

  function syncHotbarVisuals() {
    const showNimvo = shouldShowNimvoChrome()
    document.body.classList.toggle('reflex-nimvo-active', showNimvo)
    document.body.classList.toggle('reflex-toolbar-slim', toolbarStyle === 'slim')
    document.body.classList.toggle('reflex-toolbar-classic', toolbarStyle === 'classic')
    document.body.classList.toggle('reflex-toolbar-tucked', toolbarTucked)
    document.body.classList.toggle('reflex-hotbar-collapsed', hotbarCollapsed)
    document.body.classList.toggle('reflex-keydeck-open', holdBarOpen)
    document.body.classList.toggle('reflex-trackpad-deck-open', trackpadDeckOpen)
    document.body.classList.toggle('reflex-posture-clamshell', resolvedPosture === 'clamshell')

    renderSlimToolbar()

    hotbarEl.querySelector('[data-classic-hb="displays"]')?.classList.toggle('on', isFullscreen)
    hotbarEl.querySelector('[data-classic-hb="layout"]')?.classList.toggle('on', pointerMode === 'trackpad')
    hotbarEl.querySelector('[data-classic-hb="touch"]')?.classList.toggle('on', pointerMode === 'direct-touch')
    hotbarEl.querySelector('[data-classic-hb="camera"]')?.classList.toggle('cam-on', camState.active)
    hotbarEl.querySelector('[data-classic-hb="mic"]')?.classList.toggle('mic-live', macMicLive)
    hotbarEl.querySelector('[data-classic-hb="keydeck"]')?.classList.toggle('on', holdBarOpen)
    hotbarEl.querySelector('[data-classic-hb="mic"]')?.setAttribute('aria-pressed', String(macMicLive))
    hotbarEl.querySelector('[data-classic-hb="camera"]')?.setAttribute('aria-pressed', String(camState.active))

    const beadEl = document.getElementById('rx-hotbar-bead')
    const countEl = document.getElementById('rx-hotbar-bead-count')
    if (beadEl) {
      beadEl.className = 'rx-bead ' + (agentState.blockedCount > 0 ? 'blocked' : agentState.status)
    }
    if (countEl) {
      countEl.hidden = agentState.blockedCount <= 0
      countEl.textContent = String(agentState.blockedCount)
    }
    unlockPill.classList.toggle('show', hostLocked === true)
    fitDeck()
  }

  function setHotbarCollapsed(collapsed: boolean) {
    hotbarCollapsed = Boolean(collapsed)
    if (hotbarCollapsed) closeRemotePopovers()
    syncHotbarVisuals()
  }

  function setPointerMode(mode: PointerMode) {
    const tp = document.getElementById('tp-btn')
    if (tp && tp.classList.contains('on') !== (mode !== 'direct-touch')) tp.click()
    pointerMode = mode
    if (mode === 'trackpad') {
      setInputMode('trackpad')
      showCamToast('Dedicated trackpad deck', 1800)
      return
    }
    if (trackpadDeckOpen) {
      trackpadDeckOpen = false
      if (inputMode === 'trackpad') inputMode = 'none'
    }
    if (dragLockActive) releaseDragLock()
    syncHotbarVisuals()
    const labels: Record<PointerMode, string> = {
      'screen-trackpad': 'Screen as trackpad',
      trackpad: 'Dedicated trackpad deck',
      'direct-touch': 'Direct Touch mode',
    }
    showCamToast(labels[mode], 1800)
  }

  let foldVeilTimer = 0
  function triggerFoldVeil(nextPosture?: PostureName, aspect?: number, hingeAngle?: number) {
    clearTimeout(foldVeilTimer)
    foldVeil.classList.add('show')
    foldVeilTimer = window.setTimeout(() => {
      foldVeil.classList.remove('show')
      if (nextPosture && manualPosturePref === 'auto') {
        nativePostureOverride = nextPosture
      }
      applyResolvedPosture(detectPosture())
      if (typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0) {
        window.dispatchEvent(
          new CustomEvent('reflex:voxl-resize', {detail: {posture: resolvedPosture, aspect, hingeAngle}}),
        )
      }
      window.dispatchEvent(new Event('resize'))
      fitDeck()
    }, 250)
  }

  type NativePostureDetail = {
    posture?: PostureName | 'unfolded' | string
    aspect?: number
    hingeAngle?: number
    transition?: 'folding' | 'settled'
  }
  function sanitizeNativePostureDetail(raw: unknown): {
    posture?: PostureName
    aspect?: number
    hingeAngle?: number
    transition?: 'folding' | 'settled'
  } | null {
    if (!raw || typeof raw !== 'object') return null
    const src = raw as Record<string, unknown>
    const out: {
      posture?: PostureName
      aspect?: number
      hingeAngle?: number
      transition?: 'folding' | 'settled'
    } = {}
    if (src.posture !== undefined) {
      if (src.posture === 'unfolded' || src.posture === 'landscape') out.posture = 'landscape'
      else if (src.posture === 'portrait' || src.posture === 'clamshell' || src.posture === 'cover') {
        out.posture = src.posture
      } else {
        return null
      }
    }
    if (src.transition !== undefined) {
      if (src.transition === 'folding' || src.transition === 'settled') out.transition = src.transition
      else return null
    }
    if (typeof src.aspect === 'number' && Number.isFinite(src.aspect) && src.aspect > 0) {
      out.aspect = src.aspect
    }
    if (typeof src.hingeAngle === 'number' && Number.isFinite(src.hingeAngle) && src.hingeAngle >= 0 && src.hingeAngle <= 360) {
      out.hingeAngle = src.hingeAngle
    }
    if (!out.posture && !out.transition) return null
    return out
  }

  let lastHandledPostureSig = ''
  let lastHandledPostureAt = 0
  let lastHandledPostureRef: unknown = null

  function handleNativePostureDetail(raw: NativePostureDetail | null | undefined) {
    const detail = sanitizeNativePostureDetail(raw)
    if (!detail) return
    const now = performance.now()
    const sig = `${detail.posture || ''}|${detail.transition || ''}|${detail.aspect ?? ''}|${detail.hingeAngle ?? ''}`
    if ((raw === lastHandledPostureRef || sig === lastHandledPostureSig) && now - lastHandledPostureAt < 100) {
      return
    }
    lastHandledPostureRef = raw
    lastHandledPostureSig = sig
    lastHandledPostureAt = now

    const nextPosture = detail.posture
    if (detail.transition === 'folding') {
      triggerFoldVeil(nextPosture, detail.aspect, detail.hingeAngle)
    } else if (detail.transition === 'settled' || nextPosture) {
      clearTimeout(foldVeilTimer)
      foldVeil.classList.remove('show')
      if (nextPosture && manualPosturePref === 'auto') {
        nativePostureOverride = nextPosture
      }
      applyResolvedPosture(detectPosture())
      if (typeof detail.aspect === 'number' && Number.isFinite(detail.aspect) && detail.aspect > 0) {
        window.dispatchEvent(
          new CustomEvent('reflex:voxl-resize', {
            detail: {posture: resolvedPosture, aspect: detail.aspect, hingeAngle: detail.hingeAngle},
          }),
        )
      }
      window.dispatchEvent(new Event('resize'))
      fitDeck()
    }
  }

  // Native iOS Posture Bridge (Worker 4 contract — direct callback, CustomEvent, + strict parent postMessage)
  window.__reflexNativePosture = (detail) => {
    handleNativePostureDetail(detail as NativePostureDetail)
  }
  window.addEventListener('reflex:native-posture', (ev) => {
    handleNativePostureDetail((ev as CustomEvent<NativePostureDetail>).detail)
  })
  window.addEventListener('message', (ev) => {
    if (ev.origin !== location.origin || ev.source !== window.parent) return
    const data = ev.data as {type?: string; detail?: NativePostureDetail} | null
    if (data && data.type === 'reflex:native-posture' && data.detail) {
      handleNativePostureDetail(data.detail)
    }
  })

  function applyResolvedPosture(nextResolved: PostureName) {
    const prev = resolvedPosture
    resolvedPosture = nextResolved
    const transitioned = prev !== resolvedPosture
    if (transitioned) {
      loadToolbarPrefsForPosture(resolvedPosture)
      // Only apply posture mode defaults on an ACTUAL posture transition so repeated
      // identical posture events never clobber Trackpad or Abc mode!
      if (resolvedPosture === 'clamshell') {
        trackpadDeckOpen = false
        if (!holdBarOpen && inputMode !== 'abc') setInputMode('mac')
      }
    }
    syncMountedKeyDeckGeometry()
    syncHotbarVisuals()
    if (transitioned) {
      clearTimeout(postureResizeDebounce)
      postureResizeDebounce = setTimeout(() => {
        window.dispatchEvent(new CustomEvent('reflex:posture-settled', {detail: {posture: resolvedPosture}}))
      }, 250)
    }
  }

  function setPosture(next: PostureMode) {
    manualPosturePref = next
    if (next === 'auto') nativePostureOverride = null
    applyResolvedPosture(detectPosture())
  }

  const micSource = document.getElementById('mic-btn')
  function syncMic() {
    macMicLive = !!micSource?.classList.contains('on')
    keyDeckCtrl?.setMacMicActive(macMicLive)
    if (micSource?.classList.contains('err')) showCamToast(micSource.title || 'Microphone unavailable')
    syncHotbarVisuals()
  }
  if (micSource) new MutationObserver(syncMic).observe(micSource, {attributes: true, attributeFilter: ['class']})

  function setMacMicLive(active: boolean) {
    if (!micSource || micSource.matches(':disabled') || (active && !document.getElementById('tools')?.classList.contains('mic'))) {
      return showCamToast('Microphone passthrough is unavailable for this stream')
    }
    if (active !== micSource.classList.contains('on')) micSource.click()
    syncMic()
  }

  // Voxl listens to PointerEvents and maps client coordinates through the rendered surface.
  let cursorX = 0.5
  let cursorY = 0.5
  function absolutePoint(el: HTMLElement, e: MouseEvent) {
    const rect = el.getBoundingClientRect()
    if (!rect.width || !rect.height) return false
    cursorX = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    cursorY = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
    return true
  }
  function cursorPoint(dx = 0, dy = 0) {
    const rect = document.getElementById('surface')!.getBoundingClientRect()
    cursorX = Math.min(1, Math.max(0, cursorX + dx / Math.max(1, rect.width)))
    cursorY = Math.min(1, Math.max(0, cursorY + dy / Math.max(1, rect.height)))
    return {clientX: rect.left + cursorX * rect.width, clientY: rect.top + cursorY * rect.height}
  }
  function dispatchRemotePointer(type: 'pointerdown' | 'pointerup' | 'pointermove', dx = 0, dy = 0) {
    const surface = document.getElementById('surface')
    if (!surface) return
    surface.dispatchEvent(new window.PointerEvent(type, {
      ...cursorPoint(dx, dy), pointerType: 'mouse', pointerId: -2, bubbles: true, cancelable: true,
      button: type === 'pointermove' ? -1 : 0,
      buttons: type === 'pointerdown' || (type === 'pointermove' && dragLockActive) ? 1 : 0,
    }))
  }
  function dispatchRemoteWheel(deltaX: number, deltaY: number) {
    const surface = document.getElementById('surface')
    if (!surface) return
    surface.dispatchEvent(new WheelEvent('wheel', {deltaX, deltaY, bubbles: true, cancelable: true}))
  }

  function engageDragLock() {
    if (dragLockActive) return
    dragLockActive = true
    dragJustLocked = true
    dragFrame.classList.add('active')
    dragPill.classList.add('show')
    document.getElementById('rx-tp-well')?.classList.add('drag-locked')
    document.getElementById('rx-mini-pad')?.classList.add('drag-locked')
    ;(keyDeckCtrl as any)?.getMiniPadElement?.()?.classList?.add('drag-locked')
    try {
      navigator.vibrate?.([12, 18, 12])
    } catch {}
    dispatchRemotePointer('pointerdown')
  }

  function releaseDragLock() {
    if (!dragLockActive) return
    dragLockActive = false
    dragJustLocked = false
    dragFrame.classList.remove('active')
    dragPill.classList.remove('show')
    document.getElementById('rx-tp-well')?.classList.remove('drag-locked')
    document.getElementById('rx-mini-pad')?.classList.remove('drag-locked')
    ;(keyDeckCtrl as any)?.getMiniPadElement?.()?.classList?.remove('drag-locked')
    dispatchRemotePointer('pointerup')
  }

  function cancelDragTimer() {
    if (dragHoldTimer) {
      clearTimeout(dragHoldTimer)
      dragHoldTimer = 0
    }
    dragPressStart = null
  }

  function accelDelta(dx: number, dy: number, dtMs: number) {
    const dt = Math.max(4, dtMs)
    const speed = (Math.hypot(dx, dy) / dt) * 1000
    const gain = speed < 120 ? 0.65 : speed > 600 ? 2.2 : 0.65 + ((speed - 120) / 480) * 1.55
    return {dx: dx * gain, dy: dy * gain}
  }

  // Query only the Mac serving this stream. Search terms never leave the viewer.
  const machine = location.pathname.match(/^\/desktop\/([\w.-]+)\//)?.[1]
  type MacApp = {id: string; name: string; running: boolean; png?: string}
  let apps: MacApp[] = []
  let loadingApps = false
  let loadedAt = 0
  let launching = false
  let appError = ''
  async function macApps(bundle?: string) {
    const response = await fetch('/api/desktops/apps', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({machine, bundle}),
      signal: AbortSignal.timeout(7500),
    })
    if (!response.ok) throw Error('Desktop unavailable')
    const data = await response.json()
    if (!data.ok) throw Error('Mac unavailable')
    return data
  }

  const quick = document.createElement('dialog')
  quick.id = 'rx-quick'
  quick.className = 'rx-ov'
  quick.setAttribute('aria-label', 'Quick Open')
  quick.innerHTML = `
    <header>
      <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
        <circle cx="10.4" cy="10.4" r="7.2"/><path d="m16 16 5 5"/>
      </svg>
      <input type="search" role="combobox" aria-expanded="true" aria-controls="rx-apps" placeholder="Search apps" aria-label="Search Mac apps" autocomplete="off" autocapitalize="off" spellcheck="false" autofocus>
      <button type="button" aria-label="Close">
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M2 2l8 8m0-8-8 8"/>
        </svg>
      </button>
    </header>
    <p aria-live="polite"></p>
    <section id="rx-apps" role="listbox" aria-label="Mac apps"></section>`
  document.body.appendChild(quick)
  const query = quick.querySelector('input')
  const results = quick.querySelector('section')
  const status = quick.querySelector('p')

  async function launchApp(app: MacApp) {
    if (launching || !quick.open) return
    launching = true
    status.textContent = 'Opening ' + app.name + '…'
    try {
      await macApps(app.id)
      app.running = true
      quick.close()
    } catch {
      loadedAt = 0
      status.textContent = 'Could not open ' + app.name + '. Reopen to refresh.'
    } finally {
      launching = false
    }
  }

  function selectApp(button: HTMLButtonElement | null) {
    results.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false')
    if (!button) {
      query.removeAttribute('aria-activedescendant')
      return
    }
    button.setAttribute('aria-selected', 'true')
    query.setAttribute('aria-activedescendant', button.id)
  }

  function filterApps() {
    if (launching) return
    results.replaceChildren()
    const term = query.value.trim().toLowerCase()
    const matches = apps.filter(app => app.name.toLowerCase().includes(term))
    const rank = (app: MacApp) => {
      const name = app.name.toLowerCase()
      return name === term ? 0 : name.startsWith(term) ? 1 : 2
    }
    matches.sort((a, b) => rank(a) - rank(b) || Number(b.running) - Number(a.running) || a.name.localeCompare(b.name))
    for (const app of matches) {
      const button = document.createElement('button')
      button.id = 'rx-app-' + results.childElementCount
      button.setAttribute('role', 'option')
      button.tabIndex = -1
      button.onpointermove = e => {
        if (e.pointerType === 'mouse' && button.getAttribute('aria-selected') !== 'true') selectApp(button)
      }
      if (app.png) {
        const icon = document.createElement('img')
        icon.src = 'data:image/png;base64,' + app.png
        icon.alt = ''
        button.appendChild(icon)
      }
      const name = document.createElement('span')
      name.textContent = app.name
      button.appendChild(name)
      button.onclick = () => void launchApp(app)
      results.appendChild(button)
    }
    status.textContent = appError || (loadingApps && !apps.length ? 'Loading apps…' :
      matches.length ? (machine === 'this-mac' ? 'Mac apps' : 'Apps on ' + machine) : 'No matching apps')
    results.scrollTop = 0
    selectApp(results.querySelector('button'))
  }

  async function refreshApps() {
    if (!machine || loadingApps || (loadedAt && Date.now() - loadedAt < 30000)) return
    loadingApps = true
    appError = ''
    try {
      const data = await macApps()
      apps = Array.isArray(data.apps) ? data.apps : []
      loadedAt = Date.now()
    } catch {
      appError = 'Apps unavailable. Connect to a writable Mac desktop.'
    } finally {
      loadingApps = false
      if (quick.open) filterApps()
    }
  }

  if (machine && isTouchPosture() && !document.querySelector('#tools.read-only')) void refreshApps()

  function openQuick() {
    if (!machine || quick.open || launching || dragLockActive || document.querySelector('#tools.read-only')) return
    query.value = ''
    void refreshApps()
    filterApps()
    quick.showModal()
    query.focus()
  }
  quick.querySelector('button').onclick = () => quick.close()
  quick.onclick = e => { if (e.target === quick) quick.close() }
  query.oninput = filterApps
  query.onkeydown = (e) => {
    if (e.isComposing) return
    const active = results.querySelector<HTMLButtonElement>('[aria-selected="true"]')
    if (e.key === 'Enter') {
      e.preventDefault()
      active?.click()
    } else if (active && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const next = e.key === 'ArrowUp' ? active.previousElementSibling : active.nextElementSibling
      if (next instanceof HTMLButtonElement) {
        selectApp(next)
        next.scrollIntoView({block: 'nearest'})
      }
    }
  }
  trackpadDeck.querySelector('[data-tp-action="quick"]').addEventListener('click', openQuick)

  const attachedPads = new WeakSet<HTMLElement>()
  const tpWell = trackpadDeck.querySelector('#rx-tp-well') as HTMLElement
  const attachDragAndTrackpad = (el: HTMLElement, isDedicatedPad: boolean) => {
    if (attachedPads.has(el)) return
    attachedPads.add(el)
    let halo = el.querySelector<HTMLElement>('.rx-pad-halo')
    if (isDedicatedPad && !halo) {
      halo = document.createElement('div')
      halo.className = 'rx-pad-halo'
      el.appendChild(halo)
    }
    const padPointers = new Map<number, {x: number; y: number; t: number; startX: number; startY: number}>()

    let multiTouch = false
    let pinchSpan = 0
    let pinchReady = false
    let lastMidX = 0
    let lastMidY = 0
    el.addEventListener('pointerdown', (e) => {
      if (!isDedicatedPad && (pointerMode === 'direct-touch' || e.pointerType !== 'touch')) return
      if (isDedicatedPad) {
        e.stopPropagation()
        el.setPointerCapture?.(e.pointerId)
      }
      if (
        !isDedicatedPad &&
        (e.target as HTMLElement)?.closest?.(
          '#rx-toolbar, #rx-tuck-tab, #rx-dock-preview, #rx-unlock-pill, #rx-fold-veil, #rx-mini-pad, #rx-hotbar, #rx-keydeck-host, #rx-popover, #rx-peek-sheet, #rx-trackpad-deck, #rx-drag-pill',
        )
      ) {
        return
      }
      const now = performance.now()
      padPointers.set(e.pointerId, {x: e.clientX, y: e.clientY, t: now, startX: e.clientX, startY: e.clientY})
      if (isDedicatedPad && halo) {
        const r = el.getBoundingClientRect()
        halo.style.left = `${e.clientX - r.left}px`
        halo.style.top = `${e.clientY - r.top}px`
        halo.classList.add('on')
      }
      if (isDedicatedPad && e.pointerType === 'touch' && padPointers.size === 1 && !dragLockActive) {
        cancelDragTimer()
        dragPressStart = {id: e.pointerId, x: e.clientX, y: e.clientY, target: el}
        dragHoldTimer = setTimeout(() => {
          dragHoldTimer = 0
          if (dragPressStart && dragPressStart.id === e.pointerId) {
            engageDragLock()
          }
        }, 350)
      } else if (padPointers.size > 1) {
        cancelDragTimer()
        if (!dragLockActive && (isDedicatedPad || zoomScale <= 1.01)) {
          pinchReady = false
          multiTouch = true
          const [a, b] = padPointers.values()
          pinchSpan = padPointers.size === 2 ? Math.hypot(a.x - b.x, a.y - b.y) : 0
          lastMidX = (a.x + b.x) / 2
          lastMidY = (a.y + b.y) / 2
        }
      }
    })

    el.addEventListener('pointermove', (e) => {
      const rec = padPointers.get(e.pointerId)
      if (!rec) return
      if (isDedicatedPad) e.stopPropagation()
      const now = performance.now()
      const rawDx = e.clientX - rec.x
      const rawDy = e.clientY - rec.y
      if (dragPressStart && dragPressStart.id === e.pointerId) {
        if (Math.hypot(e.clientX - dragPressStart.x, e.clientY - dragPressStart.y) > 10) {
          cancelDragTimer()
        }
      }
      if (isDedicatedPad && halo) {
        const r = el.getBoundingClientRect()
        halo.style.left = `${e.clientX - r.left}px`
        halo.style.top = `${e.clientY - r.top}px`
      }
      const elapsed = now - rec.t
      rec.x = e.clientX
      rec.y = e.clientY
      rec.t = now
      if (multiTouch) {
        if (padPointers.size === 2) {
          const [a, b] = padPointers.values()
          const curDist = Math.hypot(a.x - b.x, a.y - b.y)
          if (pinchSpan >= 80 && pinchSpan - curDist >= Math.max(40, pinchSpan * 0.25)) {
            pinchSpan = 0
            pinchReady = true
            void refreshApps()
          } else if (isDedicatedPad && !pinchReady) {
            const midX = (a.x + b.x) / 2
            const midY = (a.y + b.y) / 2
            const sdx = lastMidX - midX
            const sdy = lastMidY - midY
            lastMidX = midX
            lastMidY = midY
            if (Math.hypot(sdx, sdy) > 0.5) dispatchRemoteWheel(sdx * 2, sdy * 2)
          }
        }
        return
      }
      if (isDedicatedPad && padPointers.size === 1) {
        if (e.pointerType === 'mouse') {
          if (absolutePoint(el, e)) dispatchRemotePointer('pointermove')
        } else {
          const moved = accelDelta(rawDx, rawDy, elapsed)
          dispatchRemotePointer('pointermove', moved.dx, moved.dy)
        }
      }
    })

    const onPadEnd = (e: PointerEvent) => {
      const rec = padPointers.get(e.pointerId)
      padPointers.delete(e.pointerId)
      if (isDedicatedPad) e.stopPropagation()
      if (dragPressStart && dragPressStart.id === e.pointerId) cancelDragTimer()
      if (isDedicatedPad && padPointers.size === 0 && halo) halo.classList.remove('on')
      if (multiTouch) {
        pinchSpan = 0
        if (e.type === 'pointercancel') pinchReady = false
        // Wait for both fingers to lift so the release cannot select a result.
        if (!padPointers.size) {
          multiTouch = false
          if (pinchReady) openQuick()
          pinchReady = false
        }
        return
      }
      if (e.type === 'pointercancel' && dragLockActive) releaseDragLock()
      if (!rec || e.type === 'pointercancel') return
      const dist = Math.hypot(e.clientX - rec.startX, e.clientY - rec.startY)
      if (dragLockActive) {
        if (dragJustLocked) {
          dragJustLocked = false
        } else if (dist <= 10) {
          releaseDragLock()
        }
      } else if (isDedicatedPad && dist <= 10 && padPointers.size === 0) {
        if (e.pointerType === 'mouse' && !absolutePoint(el, e)) return
        dispatchRemotePointer('pointerdown')
        dispatchRemotePointer('pointerup')
      }
    }

    el.addEventListener('pointerup', onPadEnd)
    el.addEventListener('pointercancel', onPadEnd)
  }

  if (tpWell) attachDragAndTrackpad(tpWell, true)
  const surfaceForTrackpad = document.getElementById('surface')
  if (surfaceForTrackpad) {
    attachDragAndTrackpad(surfaceForTrackpad, false)
    let mouseDrag: number | undefined
    // Voxl already routes mouse events on the image absolutely, even in
    // trackpad mode. Keep the deck in sync without sending duplicate input.
    const rememberMouse = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.pointerId === -2) return
      if (isIPad && e.type === 'pointerdown') mouseDrag = e.pointerId
      absolutePoint(surfaceForTrackpad, e)
    }
    for (const type of ['pointermove', 'pointerdown', 'pointerup'] as const) {
      surfaceForTrackpad.addEventListener(type, rememberMouse, {passive: true})
    }
    if (isIPad) {
      // Voxl normally receives the entire drag on the surface. If WebKit
      // retargets it to a bar or control, continue only that existing drag.
      // Use the original CSS coordinates so Voxl applies zoom and pan once.
      const continueDrag = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse' || e.pointerId !== mouseDrag) return
        if (e.type === 'pointermove' && !e.buttons) {
          mouseDrag = undefined
          return
        }
        if (e.type !== 'pointermove') mouseDrag = undefined
        if (surfaceForTrackpad.contains(e.target as Node)) return
        if (e.type !== 'pointercancel') absolutePoint(surfaceForTrackpad, e)
        surfaceForTrackpad.dispatchEvent(new PointerEvent(e.type, {
          pointerType: 'mouse', pointerId: -2, clientX: e.clientX, clientY: e.clientY,
          button: e.button, buttons: e.buttons, bubbles: true, cancelable: true,
        }))
      }
      for (const type of ['pointermove', 'pointerup', 'pointercancel'] as const) {
        window.addEventListener(type, continueDrag, {capture: true, passive: true})
      }
      window.addEventListener('blur', () => { mouseDrag = undefined })
    }
    // A fast movement can jump directly from mid-screen into a black bar.
    // Voxl's #pad only handles fingers. Project mouse hover onto the nearest
    // desktop edge, leaving presses outside the image and overlay controls alone.
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || e.pointerId === -2 || e.buttons) return
      if (e.target !== document.body && e.target !== document.documentElement &&
          e.target !== document.getElementById('pad')) return
      if (absolutePoint(surfaceForTrackpad, e)) dispatchRemotePointer('pointermove')
    }, {capture: true, passive: true})
  }

  hotbarEl.addEventListener('click', (e) => {
    e.stopPropagation()
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-classic-hb]')
    if (!btn) return
    const action = btn.dataset.classicHb || ''
    handleToolbarAction(action, btn)
  })

  let fadeTimer: number
  function fadePill(e: Event) {
    if (!hotbarCollapsed || (e.target as Element)?.closest?.('.rx-ov')) return
    hotbarPill.classList.add('busy')
    window.clearTimeout(fadeTimer)
    fadeTimer = window.setTimeout(() => hotbarPill.classList.remove('busy'), 950)
  }
  for (const event of ['pointermove', 'pointerdown', 'wheel', 'keydown']) {
    document.addEventListener(event, fadePill, {capture: true, passive: true})
  }

  let dimTimer: number
  function wakeHotbar() {
    hotbarEl.classList.remove('rx-idle')
    toolbarEl.classList.remove('rx-idle')
    window.clearTimeout(dimTimer)
    dimTimer = window.setTimeout(() => {
      hotbarEl.classList.add('rx-idle')
      toolbarEl.classList.add('rx-idle')
    }, 3000)
  }
  hotbarEl.addEventListener('pointerdown', wakeHotbar)
  hotbarEl.addEventListener('pointermove', wakeHotbar)
  hotbarEl.addEventListener('focusin', wakeHotbar)
  toolbarEl.addEventListener('pointermove', wakeHotbar)
  toolbarEl.addEventListener('focusin', wakeHotbar)
  wakeHotbar()

  function bindGrabber(handle: HTMLElement, collapse: boolean) {
    handle.addEventListener('pointerdown', (down) => {
      if (!down.isPrimary || down.button !== 0) return
      handle.setPointerCapture(down.pointerId)
      function finish(up: PointerEvent) {
        if (up.pointerId !== down.pointerId) return
        handle.removeEventListener('pointerup', finish)
        handle.removeEventListener('lostpointercapture', finish)
        if (up.type !== 'pointerup') return
        const dy = (up.clientY - down.clientY) * (collapse ? 1 : -1)
        if (dy > Math.max(16, Math.abs(up.clientX - down.clientX))) {
          setHotbarCollapsed(collapse)
          wakeHotbar()
        }
      }
      handle.addEventListener('pointerup', finish)
      handle.addEventListener('lostpointercapture', finish)
    })
  }
  const grabber = hotbarEl.querySelector<HTMLElement>('#rx-hotbar-collapse')
  bindGrabber(grabber, true)
  bindGrabber(hotbarPill, false)
  grabber.addEventListener('click', (e) => {
    e.stopPropagation()
    // Preserve keyboard and assistive activation. Touch collapse requires a downward pull.
    if (e.detail === 0) setHotbarCollapsed(true)
  })

  function ensureKeyboardScript(): Promise<boolean> {
    if (window.ReflexKeyboard?.create) return Promise.resolve(true)
    if (keyDeckLoading) {
      return new Promise((resolve) => {
        const poll = setInterval(() => {
          if (window.ReflexKeyboard?.create) {
            clearInterval(poll)
            resolve(true)
          }
        }, 30)
        setTimeout(() => {
          clearInterval(poll)
          resolve(Boolean(window.ReflexKeyboard?.create))
        }, 2500)
      })
    }
    keyDeckLoading = true
    return new Promise((resolve) => {
      const s = document.createElement('script')
      s.src = '/keyboard.js'
      s.async = true
      s.onload = () => {
        keyDeckLoading = false
        resolve(Boolean(window.ReflexKeyboard?.create))
      }
      s.onerror = () => {
        keyDeckLoading = false
        resolve(false)
      }
      document.head.appendChild(s)
    })
  }

  function syncMiniPadSurface(enabled: boolean) {
    const ctrlAny = keyDeckCtrl as any
    ctrlAny?.setMiniPad?.(enabled)
    const existingFallback = keydeckHost.querySelector<HTMLElement>('#rx-mini-pad')
    if (!enabled) {
      existingFallback?.remove()
      return
    }
    const nativePad = ctrlAny?.getMiniPadElement?.() as HTMLElement | null | undefined
    if (nativePad) {
      existingFallback?.remove()
      if (!nativePad.querySelector('.rx-pad-halo')) {
        const halo = document.createElement('div')
        halo.className = 'rx-pad-halo'
        nativePad.appendChild(halo)
      }
      if (nativePad.dataset.rxBound !== '1') {
        nativePad.dataset.rxBound = '1'
        attachDragAndTrackpad(nativePad, true)
      }
      return
    }
    // Pre-merge height-invariant centered Mini-Trackpad inside .rkbd-well so total deck height never jumps!
    const well = keydeckHost.querySelector<HTMLElement>('.rkbd-well') || keydeckHost.querySelector<HTMLElement>('.rkbd')
    if (!well) return
    let padEl = existingFallback
    if (!padEl) {
      padEl = document.createElement('div')
      padEl.id = 'rx-mini-pad'
      padEl.className = 'rx-mini-pad'
      padEl.setAttribute('aria-label', 'Mini Trackpad')
      padEl.innerHTML = `<span class="rx-mini-pad-hint">Mini Pad</span><div class="rx-pad-halo"></div>`
      well.appendChild(padEl)
    }
    attachDragAndTrackpad(padEl, true)
  }

  function mountKeyDeckNow(startDictationAfter: boolean, withMiniPad: boolean, openCommandGridAfter = false) {
    if (!window.ReflexKeyboard?.create) return
    if (!keyDeckCtrl) {
      const wantVariant = resolvedPosture === 'portrait' || resolvedPosture === 'cover' ? 'compact' : 'clamshell'
      keyDeckCtrl = window.ReflexKeyboard.create(keydeckInner, {
        outputMode: 'desktop',
        externalToolbar: toolbarStyle === 'slim',
        miniPad: withMiniPad,
        liveMirror,
        dictationLang: DICTATION_LANGS[dictationLangIdx]?.code || 'en-US',
        targetLabel: hostFrontAppName || hostFrontBundleId || '',
        frontmostApp: hostFrontBundleId ?? undefined,
        onDesktopText: (text: string) => {
          document.getElementById('kbd')?.dispatchEvent(new CompositionEvent('compositionend', {data: text, bubbles: true}))
        },
        variant: wantVariant,
        onHardwareKey: (
          type: 'keydown' | 'keyup',
          ev: {key: string; code: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean},
        ) => {
          const surface = document.getElementById('surface') || (document.getElementById('kbd') as HTMLInputElement)
          if (!surface) return
          const ke = new KeyboardEvent(type, {
            key: ev.key,
            code: ev.code,
            bubbles: true,
            cancelable: true,
            shiftKey: ev.shiftKey,
            ctrlKey: ev.ctrlKey,
            altKey: ev.altKey,
            metaKey: ev.metaKey,
          })
          forwardedKeyEvents.add(ke)
          surface.dispatchEvent(ke)
        },
        onMediaAction: (act: string) => {
          void sendDesktopAction(act, hostFocusGen)
        },
        onCommandGridChange: (open: boolean) => {
          commandGridOpen = Boolean(open)
          renderSlimToolbar()
        },
        onDictationStateChange: (state: {active: boolean; text: string; language: string} | boolean) => {
          dictatingActive = typeof state === 'boolean' ? state : Boolean(state?.active)
          if (typeof state === 'object' && state?.language) {
            const idx = DICTATION_LANGS.findIndex((l) => l.label === state.language || l.code === state.language)
            if (idx >= 0) dictationLangIdx = idx
          }
          renderSlimToolbar()
        },
        onValidateFocus: async (expected: {bundleId: string | null; focusGen: number; preset: string}) => {
          const reject = (msg: string) => {
            keyDeckCtrl?.setCommandGridOpen?.(false)
            commandGridOpen = false
            renderSlimToolbar()
            showCamToast(msg, 2400)
            return false
          }
          if (!expected?.bundleId) return reject('Target app unknown — commands closed')
          if (hostLocked === true) return reject('Mac is locked — unlock first')
          if (!hasDirectDesktopControls && !machine) return reject('Host context unavailable')
          const fresh = await pollDesktopContext(true)
          if (!fresh) return reject('Could not verify active Mac app')
          const currentLocked = ((): boolean | null => hostLocked)()
          if (currentLocked === true) return reject('Mac is locked — command cancelled')
          if (currentLocked !== false || !hostContextSupported || !hostFrontBundleId) {
            return reject('Active Mac app unavailable — commands closed')
          }
          if (hostFrontBundleId !== expected.bundleId || hostFocusGen !== expected.focusGen) {
            return reject(`Focus changed to ${hostFrontAppName || hostFrontBundleId} — command cancelled`)
          }
          return true
        },
        onMacMicToggle: (active: boolean) => setMacMicLive(active),
        onToggleTrackpad: () => setInputMode('trackpad'),
        onDismiss: () => setInputMode('none'),
      })
      keyDeckCtrl.setMacMicActive(macMicLive)
      const ctrlAny = keyDeckCtrl as any
      if (ctrlAny?.setContext) {
        ctrlAny.setContext({
          bundleId: hostFrontBundleId,
          focusGen: hostFocusGen,
          targetLabel: hostFrontAppName || hostFrontBundleId || '',
        })
      } else {
        ctrlAny?.setFrontmostApp?.(hostFrontBundleId, hostFocusGen)
      }
      ctrlAny?.setLocked?.(hostLocked === true)
    }
    syncMiniPadSurface(withMiniPad)
    if (startDictationAfter) {
      dictatingActive = true
      keyDeckCtrl.startDictation()
      renderSlimToolbar()
    }
    if (openCommandGridAfter && hostLocked !== true) {
      keyDeckCtrl.setCommandGridOpen(true)
      commandGridOpen = Boolean(keyDeckCtrl.isCommandGridOpen?.() ?? true)
      renderSlimToolbar()
    }
    fitDeck()
  }

  function setInputMode(next: InputMode, opts?: {startDictation?: boolean; openCommandGrid?: boolean}) {
    if (next === 'mac-pad' && (window.innerHeight || 768) < 500) {
      next = 'mac'
    }
    if ((next === 'mac' || next === 'mac-pad') && window.reflexHardwareKeyboard) {
      showCamToast(
        opts?.startDictation
          ? 'Disconnect the hardware keyboard to use KeyDeck dictation'
          : 'Hardware keyboard connected',
      )
      focusVoxlInput()
      return
    }
    if (next === 'abc' && window.reflexHardwareKeyboard) {
      showCamToast('Hardware keyboard connected')
      return
    }
    closeRemotePopovers()
    const leavingKeyDeck = (inputMode === 'mac' || inputMode === 'mac-pad') && next !== 'mac' && next !== 'mac-pad'
    if (leavingKeyDeck || next === 'abc' || next === 'none') {
      releaseAllHeld()
      releaseAbcMods()
      ;(keyDeckCtrl as any)?.releaseAllModifiers?.()
      keyDeckCtrl?.resetModifiers?.()
    }
    if (leavingKeyDeck) {
      keyDeckCtrl?.cancelDictation?.()
      dictatingActive = false
      commandGridOpen = false
      ;(keyDeckCtrl as any)?.setCommandGridOpen?.(false)
      syncMiniPadSurface(false)
    }
    if (inputMode === 'abc' && next !== 'abc') {
      setTouchSoftKeyboard(false, false)
    }

    inputMode = next

    if (next === 'none') {
      holdBarOpen = false
      trackpadDeckOpen = false
      if (pointerMode === 'trackpad') pointerMode = 'screen-trackpad'
      if (dragLockActive) releaseDragLock()
      if (toolEls.holdBtn) toolEls.holdBtn.classList.toggle('on', false)
      syncPostureTools()
      if (inIframe) window.parent.postMessage({type: 'reflex:holdbar', open: false}, location.origin)
      return
    }

    if (next === 'abc') {
      holdBarOpen = false
      trackpadDeckOpen = false
      if (pointerMode === 'trackpad') pointerMode = 'screen-trackpad'
      if (dragLockActive) releaseDragLock()
      if (toolEls.holdBtn) toolEls.holdBtn.classList.toggle('on', false)
      setTouchSoftKeyboard(true, true)
      syncHotbarVisuals()
      return
    }

    if (next === 'trackpad') {
      holdBarOpen = false
      trackpadDeckOpen = true
      pointerMode = 'trackpad'
      setTouchSoftKeyboard(false, false)
      const tp = document.getElementById('tp-btn')
      if (tp && !tp.classList.contains('on')) tp.click()
      if (dragLockActive) releaseDragLock()
      if (toolEls.holdBtn) toolEls.holdBtn.classList.toggle('on', false)
      syncHotbarVisuals()
      return
    }

    // next === 'mac' || next === 'mac-pad'
    const withMiniPad = next === 'mac-pad'
    holdBarOpen = true
    pendingTextTapUntil = 0
    setTouchSoftKeyboard(false, false)
    if (pointerMode === 'trackpad') pointerMode = 'screen-trackpad'
    if (dragLockActive) releaseDragLock()
    trackpadDeckOpen = false
    syncHotbarVisuals()
    if (toolEls.holdBtn) toolEls.holdBtn.classList.toggle('on', true)
    if (window.ReflexKeyboard?.create) {
      mountKeyDeckNow(Boolean(opts?.startDictation), withMiniPad, Boolean(opts?.openCommandGrid))
    } else {
      void ensureKeyboardScript().then((ok) => {
        if (!holdBarOpen) return
        if (ok) mountKeyDeckNow(Boolean(opts?.startDictation), inputMode === 'mac-pad', Boolean(opts?.openCommandGrid))
        else {
          setInputMode('none')
          showCamToast('Unable to load the keyboard. Try again.')
        }
      })
    }
    if (inIframe) {
      window.parent.postMessage({type: 'reflex:holdbar', open: true}, location.origin)
    }
  }

  function openKeyDeck(startDictationAfter = false, withMiniPad = false) {
    setInputMode(withMiniPad ? 'mac-pad' : 'mac', {startDictation: startDictationAfter})
  }

  window.addEventListener('blur', () => {
    releaseAllHeld()
    releaseAbcMods()
    finishGripDrag()
    finishResizeDrag()
    if (dragLockActive) releaseDragLock()
  })

  function setHoldBar(open) {
    if (open) {
      setInputMode('mac')
      return
    }
    if (inputMode === 'mac' || inputMode === 'mac-pad') {
      setInputMode('none')
    } else {
      holdBarOpen = false
      syncPostureTools()
      if (toolEls.holdBtn) toolEls.holdBtn.classList.toggle('on', false)
    }
  }

  if (embeddedStream) {
    window.reflexStreamBack = () => {
      if (quick.open) quick.close()
      else if (activePopover || peekOpen) closeRemotePopovers()
      else if (inputMode !== 'none') setInputMode('none')
      else if (document.fullscreenElement) void document.exitFullscreen()
      else return false
      return true
    }
  }

  // Emit initial unknown lock state and trigger initial desktop context & agent state polls once DOM is ready
  emitLockState(hostLocked, true)
  setTimeout(() => void pollDesktopContext(), 120)
  setTimeout(() => void refreshAgentState(), 250)

  window.__reflexOverlayApi = {
    setPosture,
    setPointerMode,
    setInputMode,
    setToolbarStyle,
    setToolbarDock,
    setToolbarTucked,
    setToolbarMaxSlots,
    setToolbarOrder,
    setLiveMirror,
    togglePinnedBundle,
    pollDesktopContext,
    sendDesktopAction,
    setZoom,
    setHotbarCollapsed,
    openKeyDeck,
    closeKeyDeck: () => setHoldBar(false),
    getKeyDeck: () => keyDeckCtrl,
    engageDragLock,
    releaseDragLock,
    setMacMicLive,
    toggleCamera,
    openQuick,
    spotlight: () => {
      if (hasDirectDesktopControls || machine) void sendDesktopAction('spotlight', hostFocusGen)
      else sendKeyTap(' ', 'Space', {meta: true})
    },
    openPopover,
    openPeek: (askFocus = false) => renderPeekSheet(askFocus),
    closePopovers: closeRemotePopovers,
    setAgentState(next: Partial<typeof agentState>) {
      agentState = {...agentState, ...next}
      syncHotbarVisuals()
    },
    getState() {
      return {
        posture: resolvedPosture,
        pointerMode,
        inputMode,
        toolbarStyle,
        toolbarEdge: toolbarPrefs.edge,
        toolbarTucked,
        toolbarMaxSlots: toolbarPrefs.maxSlots,
        hotbarCollapsed,
        keyDeckOpen: holdBarOpen,
        trackpadDeckOpen,
        zoomScale,
        dragLockActive,
        macMicLive,
        dictatingActive,
        liveMirror,
        commandGridOpen,
        abcMods: {...abcMods},
        hostLocked,
        hostFrontBundleId,
        hostFrontAppName,
        hostContextSupported,
        hostFocusGen,
        agentState,
      }
    },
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
    holdBtn: null,
    statsBtn: null,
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

  let micStats = ''
  let fetchingMicStats = false
  setInterval(async () => {
    if (!showStatsHud || !document.getElementById('mic-btn')?.classList.contains('on')) {
      micStats = ''
      return
    }
    if (fetchingMicStats) return
    fetchingMicStats = true
    try {
      const response = await fetch('reflex-mic', {cache: 'no-store', signal: AbortSignal.timeout(3000)})
      const s = response.ok && await response.json()
      micStats = s ? `\nmic ${s.bufferedMs} ms buffered · ${Math.round(s.jitterMs)} ms jitter\n${s.underruns} stalls · ${s.concealed} concealed · ${s.dropped} dropped` : ''
    } catch {
      micStats = ''
    } finally {
      fetchingMicStats = false
    }
  }, 1500)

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
      statsEl.textContent = `${fps} fps  ${mbps} Mbps\ndecode ${dec} ms  server ${pipe} ms\n${codec} q=${q}${micStats}`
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
          : 'Stream your camera to the remote desktop'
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
    if (fs === isFullscreen) return
    const entering = fs
    isFullscreen = fs
    document.body.classList.toggle('reflex-fs-clean', isFullscreen)
    if (entering) {
      setUiOpen(false)
      ensureTrackpadOn()
      // Lock ALL keys (no array filter) so Cmd+Shift+Space (Homerow), Cmd+Tab, Esc, etc. pass through.
      if (!nativeHost && navigator.keyboard && typeof navigator.keyboard.lock === 'function') {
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
  const VIRTUAL_CAM_RE =
    /\b(obs\s*virtual|virtual\s*cam|reflex\s*camera|camo\b|snap\s*camera|mmhmm|ndi|desk\s*view|epoccam|iriun|manycam|ecamm|loom)\b/i
  const REAL_CAM_RE =
    /\b(facetime|built-?in|integrated|isight|macbook|studio\s*display|pro\s*display|continuity|iphone|ipad|logitech|brio|c920|c922|elgato|sony|canon|insta360|razer|webcam|hd\s*camera|usb)\b/i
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
    sinkReady: false,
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

  if (canControlHostAudio) void syncHostAudio()

  function camWsUrl() {
    const u = new URL('cam', location.href)
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
    return u.toString()
  }

  function sendCamPacket(kind, payload) {
    const ws = camState.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (ws.bufferedAmount > (kind === 1 ? 1024 : 512) * 1024) return
    const ts = Math.max(0, Math.round(performance.now() - camState.startAt)) >>> 0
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
    syncHotbarVisuals()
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
      camState.sinkReady = false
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
    const cfg: VideoEncoderConfig = {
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

  async function openCameraStream(opts: {facingMode?: string; deviceId?: string} = {}) {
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
        await new Promise<void>((resolve, reject) => {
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
            if (camState.ws !== ws) return
            if (msg.type === 'status' && msg.error) {
              stopCamera(false)
              showCamToast(String(msg.error), 6500)
              return
            }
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
        ws.addEventListener('close', (event) => {
          if (camState.ws !== ws) return
          stopCamera(false)
          if (event.reason) showCamToast(event.reason, 4500)
        })
      }

      camState.active = true
      syncHotbarVisuals()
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
    if (nativeHost && fsBtn && !fsBtn.dataset.reflexFullscreen) {
      fsBtn.dataset.reflexFullscreen = 'true'
      fsBtn.addEventListener('click', event => {
        event.preventDefault()
        event.stopImmediatePropagation()
        window.webkit.messageHandlers.reflexNative.postMessage({action: 'toggleFullscreen'})
      }, true)
    }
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
    camBtn.title = 'Stream your camera to the remote desktop'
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

    if (nativeHost || embeddedStream) {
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
      if (!embeddedStream) insertTool(browserBtn)

      const closeBtn = document.createElement('button')
      closeBtn.type = 'button'
      closeBtn.className = 'ib'
      closeBtn.dataset.rx = 'back'
      closeBtn.title = 'Close'
      closeBtn.innerHTML = `<svg class="i" viewBox="0 0 24 24" fill="none"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        if (embeddedStream) window.parent.postMessage({type: 'reflex:close-stream'}, location.origin)
        else window.webkit.messageHandlers.reflexNative.postMessage({action: 'close'})
      })
      insertTool(closeBtn)
    }

    // Keep focus on #surface (or #kbd) when clicking toolbar buttons with a mouse;
    // allow <select> to open normally and never block touch clicks.
    tools.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
      const tag = ((e.target as HTMLElement)?.tagName || '').toUpperCase()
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

    syncTopBarState()
    if (!isFullscreen && !tools.classList.contains('touch')) {
      showCornerTools(2800)
    }
  }

  if (!inIframe) {
    mountToolsExtras()
    syncPostureClasses()

    if (nativeHost && !isIPad) {
      let captured = false
      const tools = document.getElementById('tools')
      const status = document.getElementById('status')
      const writable = () =>
        tools && !tools.classList.contains('read-only') && (!status || status.style.display === 'none')
      // The host supplies a native mouse-down point normalized to the web view.
      // A visible toolbar, menu or connection error must never lock the pointer.
      window.__reflexNativeCanCapture = (x, y) => {
        const hit = document.elementFromPoint(x * innerWidth, y * innerHeight)
        return Boolean(writable() && hit?.closest('#surface, #pad'))
      }
      const checkStream = () => {
        if (captured && !writable()) window.webkit?.messageHandlers?.reflexNative?.postMessage({action: 'releaseCapture'})
      }
      for (const el of [tools, status]) {
        if (el) new MutationObserver(checkStream).observe(el, {attributeFilter: ['class', 'style']})
      }
      window.__reflexNativeCapture = state => {
        captured = state === 'captured'
        nativeInputReleased = state === 'released'
        keysLocked = captured
        if (captured) {
          focusVoxlInput()
          showCamToast('Mouse and keyboard captured · Control + Option + Z to release', 3200)
          checkStream()
        } else if (nativeInputReleased) {
          const active = document.activeElement
          if (active instanceof HTMLElement && active.matches('#kbd, #surface')) active.blur()
          // Voxl's blur handler sends releaseAll even if the window stays key.
          window.dispatchEvent(new Event('blur'))
          showCamToast('Mouse and keyboard released', 1300)
        } else {
          showCamToast('Capture unavailable · Allow Reflex in Accessibility on this Mac', 3800)
        }
      }
      // The window may still be key after the release shortcut. Leave local
      // shortcuts alone and stop sending hover motion until the next click.
      const pause = (event: Event) => {
        if (nativeInputReleased && event.isTrusted && (event.target as Element)?.closest?.('#surface, #kbd, #pad')) {
          event.stopImmediatePropagation()
        }
      }
      for (const type of ['keydown', 'keyup', 'input', 'compositionend', 'pointermove', 'wheel']) {
        window.addEventListener(type, pause, true)
      }
    }
    window.__reflexNativeFullscreen = (fs, captured) => {
      applyFullscreenState(Boolean(fs))
      keysLocked = captured
      syncTopBarState()
    }
    window.__reflexNativeKey = (type, key, code, mods) => {
      const surface = document.getElementById('surface') || (document.getElementById('kbd') as HTMLInputElement)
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

  // Mobile touch tap helper: open soft keyboard when tapping a text field (on #surface OR #pad
  // in trackpad mode) whenever no recent physical keyboard is active. Opens synchronously when
  // the remote cursor is already an I-beam, and also catches I-beam cursors arriving shortly
  // after a direct tap once macOS moves the cursor into the field.
  function isDeskTarget(target) {
    if (!target) return false
    if (
      target.closest?.(
        '#tools, #rx-toolbar, #rx-tuck-tab, #rx-dock-preview, #rx-unlock-pill, #rx-fold-veil, #rx-mini-pad, #rx-hotbar, #rx-hotbar-pill, #rx-keydeck-host, #rx-popover, #rx-peek-sheet, #rx-trackpad-deck, #rx-drag-pill, #files, #display-menu',
      )
    )
      return false
    return (
      target.id === 'pad' || target.id === 'surface' || target.id === 'screen' || Boolean(target.closest?.('#surface'))
    )
  }

  let lastTouchTapHandledAt = -1000
  function handleDeskTouchTap(now) {
    if (now - lastTouchTapHandledAt < 50) return
    lastTouchTapHandledAt = now
    if (usesDeck() || manualSoftKbd || isReadOnlyDesk()) return
    const recentPhysical = hasRecentPhysicalKey()
    if (recentPhysical) {
      pendingTextTapUntil = 0
      setTouchSoftKeyboard(false, false)
      return
    }
    if (cursorIsText) {
      pendingTextTapUntil = 0
      setTouchSoftKeyboard(true, false)
      return
    }
    // Wait briefly for macOS to move the cursor and report an I-beam bitmap after the click.
    pendingTextTapUntil = now + 750
    if (softKbdWanted) {
      clearTimeout(pendingKbdCloseTimer)
      pendingKbdCloseTimer = setTimeout(() => {
        pendingKbdCloseTimer = 0
        if (!cursorIsText && !manualSoftKbd && softKbdWanted) {
          setTouchSoftKeyboard(false, false)
        }
      }, 180)
    }
  }

  let tapStart = null
  const activeTouches = new Set()
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch') return
      activeTouches.add(e.pointerId)
      if (activeTouches.size === 1 && isDeskTarget(e.target)) {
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
        if (Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) > 16) tapStart = null
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointerup',
    (e) => {
      if (e.pointerType !== 'touch') return
      if (tapStart && e.pointerId === tapStart.id && activeTouches.size === 1) {
        const now = performance.now()
        const dt = now - tapStart.at
        const dist = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y)
        tapStart = null
        if (dt < 400 && dist <= 16) {
          handleDeskTouchTap(now)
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

  // Mirror clean single-finger taps on touchend for iOS Safari, where focus() inside
  // touchend reliably opens the virtual keyboard when pointerdown called preventDefault().
  let touchTapStart = null
  window.addEventListener(
    'touchstart',
    (e) => {
      const t = e.touches?.length === 1 ? e.touches[0] : null
      if (t && isDeskTarget(e.target)) {
        touchTapStart = {x: t.clientX, y: t.clientY, at: performance.now()}
      } else {
        touchTapStart = null
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'touchmove',
    (e) => {
      if (!touchTapStart) return
      const t = e.touches?.length === 1 ? e.touches[0] : null
      if (!t || Math.hypot(t.clientX - touchTapStart.x, t.clientY - touchTapStart.y) > 16) {
        touchTapStart = null
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'touchend',
    (e) => {
      if (!touchTapStart || (e.touches && e.touches.length > 0)) {
        touchTapStart = null
        return
      }
      const t = e.changedTouches?.[0]
      const start = touchTapStart
      touchTapStart = null
      if (!t) return
      const now = performance.now()
      const dt = now - start.at
      const dist = Math.hypot(t.clientX - start.x, t.clientY - start.y)
      if (dt < 400 && dist <= 16) {
        handleDeskTouchTap(now)
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'touchcancel',
    () => {
      touchTapStart = null
    },
    {capture: true, passive: true},
  )

  // ---------- Dynamic Honor Magic / Android Desktop Mode Adaptation ----------
  function syncPostureTools(pointerType?: string) {
    if (pointerType === 'mouse' || pointerType === 'touch') lastPointerType = pointerType
    // iPad mini can be narrower than the desktop toolbar breakpoint, and
    // iPadOS still reports a coarse primary pointer with a trackpad attached.
    document.body.classList.toggle('rx-native-pointer', lastPointerType ? lastPointerType === 'mouse' : fineMq.matches)
    syncPostureClasses()
    const tools = document.getElementById('tools')
    const kbd = document.getElementById('kbd') as HTMLInputElement
    const desktopLike = isDesktopPosture(pointerType)
    if (tools) {
      if (desktopLike) {
        tools.classList.remove('touch')
      } else if (coarseMq.matches || lastPointerType === 'touch') {
        tools.classList.add('touch')
        if (isFullscreen) ensureTrackpadOn()
      }
    }
    if (kbd) {
      // NEVER unlock #kbd on mobile OSes (including Android Desktop Mode!) unless the
      // user explicitly opened the virtual keyboard — otherwise clicking in Desktop Mode
      // triggers Android's IME popup and text-input cursor.
      if (usesDeck() || isMobileOS || !desktopLike) {
        if (!softKbdWanted) lockMobileKbd(kbd)
      } else {
        kbd.disabled = false
        kbd.readOnly = false
        kbd.removeAttribute('aria-hidden')
        kbd.removeAttribute('inputmode')
      }
    }
    syncToolsClearance()
    syncTopBarState()
    const nextPosture = detectPosture()
    if (nextPosture !== resolvedPosture) {
      resolvedPosture = nextPosture
      loadToolbarPrefsForPosture(resolvedPosture)
    }
    syncHotbarVisuals()
  }
  fineMq.addEventListener?.('change', () => syncPostureTools())
  window.addEventListener('resize', () => syncPostureTools())
  window.addEventListener('wheel', (e) => {
    if (e.isTrusted && lastPointerType !== 'mouse') syncPostureTools('mouse')
  }, {capture: true, passive: true})
  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerId === -2) return
      if (e.pointerType === 'mouse' && lastPointerType !== 'mouse') {
        syncPostureTools('mouse')
      }
    },
    {capture: true, passive: true},
  )
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerId === -2) return
      if (e.pointerType === 'mouse' || e.pointerType === 'touch') syncPostureTools(e.pointerType)
      // On mobile OSes (including Android Desktop Mode), voxl's pointerdown calls
      // e.preventDefault() + app.kbd.focus() (which we suppress to stop virtual keyboard popups).
      // Explicitly focus #surface (a plain div with tabindex=0) on mouse clicks so
      // document.activeElement never stays stuck elsewhere and physical keyboards type reliably.
      if ((isMobileOS || isTouchPosture()) && e.pointerType !== 'touch' && !softKbdWanted) {
        const surface = document.getElementById('surface')
        const onDesk =
          e.target === surface ||
          (e.target as HTMLElement)?.closest?.('#surface') ||
          e.target === document.body ||
          (e.target as HTMLElement)?.id === 'pad'
        if (surface && onDesk) {
          try {
            surface.focus({preventScroll: true})
          } catch {}
        }
      }
    },
    {capture: true, passive: true},
  )

  // Take over before the first paint. Keep the upstream toolbar available
  // if the overlay fails to load or the user explicitly requests it.
  syncHotbarVisuals()
  document.getElementById('rx-toolbar-pending')?.remove()

  // Initial sync once voxl finishes setting up #tools, #pointer, and #kbd
  window.reflexSetHardwareKeyboard = connected => {
    window.reflexHardwareKeyboard = connected
    // Forget the last keypress on detach so touch input works immediately.
    lastPhysicalKeyAt = 0
    pendingTextTapUntil = 0
    if (connected) {
      if (holdBarOpen || inputMode === 'abc') setInputMode('none')
      setTouchSoftKeyboard(false)
    }
  }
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
