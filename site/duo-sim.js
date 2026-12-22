/* ==========================================================================
   Reflex Interactive 3D Three.js Free-Roam Full-App Simulator
   iPhone Duo (5.4" Cover · 7.6" Unfolded · 90° 3D Clamshell) & iPhone 18 Pro
   - Transparent floating Three.js WebGL + CSS3DRenderer hardware stage
   - Physical Grade-5 Night Sky Titanium articulated hinge & orbitable Clamshell
   - Faithful iOS matched-geometry spring open/close (stays on Cover!)
   - Full 5-tab Reflex app: Agents, Terminal + KeyDeck + Dictation, Reels Feed,
     Desktops -> Live Remote Mac (NO fake mini-phone!), Settings & Profiles
   Exposes window.mountReflexDuoSim(el, opts) and auto-mounts on
   [data-reflex-duo-sim] or #reflex-duo-sim.
   ========================================================================== */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------------
     Script Base URL Resolution (Works in both <script type="module"> & defer)
     ------------------------------------------------------------------------ */
  const SCRIPT_BASE = (function () {
    try {
      if (document.currentScript && document.currentScript.src) {
        return document.currentScript.src.replace(/[^/]*$/, '');
      }
      const scripts = document.querySelectorAll('script[src*="duo-sim.js"]');
      if (scripts.length) {
        return scripts[scripts.length - 1].src.replace(/[^/]*$/, '');
      }
    } catch (_) {}
    return '';
  })();

  function assetUrl(rel) {
    return SCRIPT_BASE ? (SCRIPT_BASE + rel) : rel;
  }

  let threePromise = null;
  function loadThree() {
    if (!threePromise) {
      threePromise = import(assetUrl('vendor/three-bundle.js')).catch(function (err) {
        console.warn('[ReflexDuoSim] Three.js bundle unavailable, using 2D fallback:', err);
        return null;
      });
    }
    return threePromise;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ------------------------------------------------------------------------
     SVG Icon Library (SF Symbols / Meniscus × Nimvo Fidelity)
     ------------------------------------------------------------------------ */
  const IC = {
    apple: '<svg width="11" height="13" viewBox="0 0 16 18" fill="currentColor" aria-hidden="true"><path d="M13.3 9.6c0-2.2 1.8-3.3 1.9-3.4-1-1.5-2.6-1.7-3.2-1.7-1.3-.1-2.6.8-3.3.8-.7 0-1.7-.8-2.8-.8C4.4 4.5 3 5.4 2.2 6.8.7 9.5 1.8 13.4 3.3 15.5c.7 1 1.5 2.2 2.6 2.1 1-.1 1.4-.7 2.7-.7 1.2 0 1.6.7 2.7.6 1.1 0 1.8-1 2.5-2.1.8-1.2 1.1-2.3 1.1-2.4 0 0-2.1-.8-2.1-3.4zM11.2 3.2c.6-.7 1-1.7.9-2.7-.9 0-1.9.6-2.5 1.3-.6.6-1 1.6-.9 2.6 1 .1 1.9-.5 2.5-1.2z"/></svg>',
    duo: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><line x1="12" y1="4" x2="12" y2="20"/></svg>',
    pro: '<svg width="14" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="3"/><line x1="10" y1="5.5" x2="14" y2="5.5"/></svg>',
    folded: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="6" y="3" width="12" height="18" rx="3"/><line x1="9" y1="3" x2="9" y2="21"/></svg>',
    clamshell: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h14v10H5z"/><path d="M2.5 19h19l-2.5-5H5z"/></svg>',
    unfolded: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><line x1="12" y1="4.5" x2="12" y2="19.5" stroke-dasharray="2 2"/></svg>',
    home: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/></svg>',
    back: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
    reset3d: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/></svg>',
    rotate: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="10" rx="2.5"/><path d="M9 3h6l-1.5 2"/></svg>',
    gear: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    display: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M8 20h8M12 16.5V20"/></svg>',
    split: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><line x1="12" y1="4" x2="12" y2="20"/></svg>',
    term: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 8 10 12 5 16"/><line x1="12" y1="16" x2="19" y2="16"/></svg>',
    audio: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5.5a9.5 9.5 0 0 1 0 13"/></svg>',
    clip: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
    moon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    touch: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-5.9-2.5L3.3 16a2 2 0 0 1 2.7-2.9l2 1.6"/></svg>',
    ret: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>',
    del: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><line x1="18" y1="9" x2="12" y2="15"/><line x1="12" y1="9" x2="18" y2="15"/></svg>',
    expose: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/></svg>',
    search: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    cam: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="14" height="12" rx="2.5"/><path d="M16.5 10.2 21.5 7v10l-5-3.2"/></svg>',
    spark: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9L12 3z"/></svg>',
    mic: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5 10.5a7 7 0 0 0 14 0"/><line x1="12" y1="17.5" x2="12" y2="21.5"/><line x1="8.5" y1="21.5" x2="15.5" y2="21.5"/></svg>',
    kbd: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6.5 9.5h.01M10 9.5h.01M13.5 9.5h.01M17 9.5h.01M7.5 13h9"/></svg>',
    pad: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="3"/><line x1="3" y1="15.5" x2="21" y2="15.5"/><line x1="12" y1="15.5" x2="12" y2="20"/></svg>',
    qr: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h2"/></svg>',
    searchOrb: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6.8"/><line x1="20.5" y1="20.5" x2="15.7" y2="15.7"/></svg>',
    wifiMenu: '<svg width="13" height="11" viewBox="0 0 18 14" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"><path d="M1.8 4.8a10.4 10.4 0 0 1 14.4 0"/><path d="M4.6 7.7a6.4 6.4 0 0 1 8.8 0"/><path d="M7.3 10.5a2.6 2.6 0 0 1 3.4 0"/><circle cx="9" cy="12.5" r="1.1" fill="currentColor" stroke="none"/></svg>',
    ctrlCenter: '<svg width="12" height="11" viewBox="0 0 16 14" fill="none" stroke="currentColor" stroke-width="1.35"><rect x="1" y="1" width="14" height="5" rx="2.5"/><circle cx="11.5" cy="3.5" r="1.6" fill="currentColor" stroke="none"/><rect x="1" y="8" width="14" height="5" rx="2.5"/><circle cx="4.5" cy="10.5" r="1.6" fill="currentColor" stroke="none"/></svg>',
    winCube: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M8 1.6 13.5 4.8v6.4L8 14.4 2.5 11.2V4.8L8 1.6z"/><path d="M2.5 4.8 8 8l5.5-3.2M8 8v6.4"/></svg>',
    winDock: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="2" y1="10.2" x2="14" y2="10.2"/></svg>',
    lock: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    check: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    close: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    globe: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18"/></svg>',
    sunLo: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3.5"/><path d="M12 4v2M12 18v2M4 12h2M18 12h2"/></svg>',
    sunHi: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/></svg>',
    prev: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M11 19V5l-9 7 9 7zm11 0V5l-9 7 9 7z"/></svg>',
    playPause: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M3 5v14l9-7-9-7zm11 0h3v14h-3V5zm5 0h3v14h-3V5z"/></svg>',
    next: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M2 19V5l9 7-9 7zm11 0V5l9 7-9 7z"/></svg>',
    mute: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
    volLo: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6"/></svg>',
    volHi: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5.5a9.5 9.5 0 0 1 0 13"/></svg>',
    feed: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="4" y="4" width="16" height="16" rx="3"/><polygon points="10 8.5 16 12 10 15.5 10 8.5" fill="currentColor" stroke="none"/></svg>',
    agents: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9h4M7 13h10M7 16.5h6"/></svg>',
    server: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><circle cx="7" cy="7" r="1" fill="currentColor"/><circle cx="7" cy="17" r="1" fill="currentColor"/></svg>',
    more: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
    chevDown: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="6 9 12 15 18 9"/></svg>',
    chevUp: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="18 15 12 9 6 15"/></svg>',
    chevLeft: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="15 18 9 12 15 6"/></svg>',
    macCursor: '<svg viewBox="0 0 20 24" width="20" height="24"><path d="M3 2 L3 19.5 L7.6 15.2 L10.8 21.8 L13.4 20.5 L10.3 14.1 L16.5 14.1 Z" fill="#101218" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    mountains: '<svg viewBox="0 0 800 560" preserveAspectRatio="none"><defs><linearGradient id="rdsM1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2b3158" stop-opacity="0.55"/><stop offset="100%" stop-color="#0f1426" stop-opacity="0.92"/></linearGradient><linearGradient id="rdsM2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1e2444" stop-opacity="0.72"/><stop offset="100%" stop-color="#0b0e1c" stop-opacity="0.96"/></linearGradient></defs><path d="M0 320 Q120 250 240 285 T510 235 T800 275 L800 560 L0 560 Z" fill="url(#rdsM1)"/><path d="M0 385 Q170 315 330 355 T640 310 T800 345 L800 560 L0 560 Z" fill="url(#rdsM2)"/><ellipse cx="220" cy="245" rx="220" ry="38" fill="rgba(255,190,145,0.14)"/><ellipse cx="590" cy="275" rx="260" ry="32" fill="rgba(145,168,255,0.12)"/></svg>',
    duoWallpaper:
      '<svg viewBox="0 0 412 600" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
        '<defs>' +
          '<linearGradient id="dwBase" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#070913"/><stop offset="44%" stop-color="#111428"/><stop offset="100%" stop-color="#191d3a"/></linearGradient>' +
          '<radialGradient id="dwTopRight" cx="78%" cy="15%" r="62%"><stop offset="0%" stop-color="#525a92" stop-opacity="0.82"/><stop offset="48%" stop-color="#25294c" stop-opacity="0.68"/><stop offset="100%" stop-color="#080a16" stop-opacity="0"/></radialGradient>' +
          '<linearGradient id="dwLobeTop" x1="0" y1="0" x2="1" y2="0.85"><stop offset="0%" stop-color="#14172d"/><stop offset="60%" stop-color="#2a2f57"/><stop offset="100%" stop-color="#0a0c19"/></linearGradient>' +
          '<linearGradient id="dwMidFold" x1="0.1" y1="0.15" x2="0.95" y2="0.85"><stop offset="0%" stop-color="#070912"/><stop offset="34%" stop-color="#1b1f3d"/><stop offset="70%" stop-color="#3a4170"/><stop offset="100%" stop-color="#111429"/></linearGradient>' +
          '<linearGradient id="dwLowWave" x1="0.15" y1="0.2" x2="0.88" y2="0.95"><stop offset="0%" stop-color="#080a15"/><stop offset="44%" stop-color="#1e2345"/><stop offset="76%" stop-color="#485086"/><stop offset="100%" stop-color="#191e3c"/></linearGradient>' +
          '<linearGradient id="dwBottomLobe" x1="0" y1="0.1" x2="0.95" y2="0.9"><stop offset="0%" stop-color="#111428"/><stop offset="45%" stop-color="#353d6c"/><stop offset="85%" stop-color="#576098"/><stop offset="100%" stop-color="#24294c"/></linearGradient>' +
          '<linearGradient id="dwRimBright" x1="0" y1="0" x2="1" y2="0.3"><stop offset="0%" stop-color="rgba(160,172,235,0.04)"/><stop offset="38%" stop-color="rgba(216,225,255,0.44)"/><stop offset="72%" stop-color="rgba(188,198,255,0.36)"/><stop offset="100%" stop-color="rgba(140,152,216,0.08)"/></linearGradient>' +
          '<linearGradient id="dwRimSoft" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="rgba(182,194,252,0.08)"/><stop offset="50%" stop-color="rgba(210,220,255,0.34)"/><stop offset="100%" stop-color="rgba(125,136,204,0.05)"/></linearGradient>' +
        '</defs>' +
        '<rect width="412" height="600" fill="url(#dwBase)"/>' +
        '<rect width="412" height="600" fill="url(#dwTopRight)"/>' +
        '<path d="M-12 -10 L178 -10 C222 18 228 92 178 138 C126 184 48 186 -12 224 Z" fill="url(#dwLobeTop)" opacity="0.92"/>' +
        '<path d="M168 -8 C218 24 226 94 176 140 C124 186 46 188 -12 224" fill="none" stroke="url(#dwRimSoft)" stroke-width="2.2"/>' +
        '<path d="M424 148 C355 186 245 202 128 242 C48 269 10 294 -12 316 L-12 228 C64 190 156 176 232 132 C310 88 378 44 424 12 Z" fill="url(#dwMidFold)" opacity="0.94"/>' +
        '<path d="M424 108 C354 168 238 194 116 236 C46 260 8 286 -12 310" fill="none" stroke="url(#dwRimBright)" stroke-width="1.8"/>' +
        '<path d="M-14 294 C70 250 185 268 292 298 C354 316 392 318 426 278 L426 392 C348 424 248 446 146 492 C66 528 18 564 -14 612 Z" fill="url(#dwLowWave)"/>' +
        '<path d="M-12 294 C72 252 188 270 294 298 C354 314 394 314 424 274" fill="none" stroke="url(#dwRimBright)" stroke-width="1.8"/>' +
        '<path d="M-12 536 C46 446 146 404 252 372 C328 349 382 320 424 256 L424 612 L-12 612 Z" fill="url(#dwBase)" opacity="0.9"/>' +
        '<path d="M-10 538 C48 448 148 406 254 374 C330 351 384 320 424 254" fill="none" stroke="url(#dwRimBright)" stroke-width="2"/>' +
        '<path d="M226 612 C188 552 212 486 286 432 C340 392 384 358 424 318 L424 612 Z" fill="url(#dwBottomLobe)" opacity="0.92"/>' +
        '<path d="M226 612 C188 552 212 486 286 432 C340 392 384 358 424 318" fill="none" stroke="url(#dwRimBright)" stroke-width="1.7"/>' +
      '</svg>'
  };

  function statusRingSvg(cls) {
    return (
      '<svg class="' + cls + '" viewBox="0 0 44 44" fill="none" aria-hidden="true">' +
        '<path d="M 10.6 32.8 A 16 16 0 1 1 33.4 32.8" stroke="rgba(255,255,255,0.18)" stroke-width="2.9" stroke-linecap="round"/>' +
        '<path d="M 10.6 32.8 A 16 16 0 0 1 17.6 6.6" stroke="#32d74b" stroke-width="2.9" stroke-linecap="round"/>' +
        '<path d="M 26.4 6.6 A 16 16 0 0 1 33.4 32.8" stroke="#32d74b" stroke-width="2.9" stroke-linecap="round"/>' +
        '<path d="M 23.0 3.0 L 18.8 9.0 H 21.8 L 20.6 13.6 L 25.2 7.5 H 22.1 Z" fill="#32d74b"/>' +
        '<path d="M 15.0 21.2 A 9.6 9.6 0 0 1 29.0 21.2" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round"/>' +
        '<path d="M 17.7 24.1 A 5.8 5.8 0 0 1 26.3 24.1" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round"/>' +
        '<circle cx="22.0" cy="27.2" r="1.6" fill="#ffffff"/>' +
        '<circle cx="14.7" cy="36.2" r="1.55" fill="#ffffff"/>' +
        '<circle cx="18.3" cy="37.7" r="1.55" fill="#ffffff"/>' +
        '<circle cx="22.0" cy="38.2" r="1.55" fill="#ffffff"/>' +
        '<circle cx="25.7" cy="37.7" r="1.55" fill="#ffffff"/>' +
        '<circle cx="29.3" cy="36.2" r="1.55" fill="rgba(255,255,255,0.42)"/>' +
      '</svg>'
    );
  }

  function renderIosIconArt(kind) {
    switch (kind) {
      case 'calendar':
        return '<div style="text-align:center;line-height:1"><div style="font-size:10px;font-weight:700;color:#ff3b30">Tue</div><div style="font-size:26px;font-weight:400;color:#111318;letter-spacing:-0.03em;margin-top:1px">22</div></div>';
      case 'photos':
        return '<svg width="40" height="40" viewBox="0 0 44 44"><g style="mix-blend-mode:multiply">' +
          '<rect x="18" y="3.5" width="8" height="15" rx="4" fill="#ff9500" opacity=".9"/>' +
          '<rect x="18" y="3.5" width="8" height="15" rx="4" fill="#ffcc00" opacity=".9" transform="rotate(45 22 22)"/>' +
          '<rect x="18" y="3.5" width="8" height="15" rx="4" fill="#34c759" opacity=".9" transform="rotate(90 22 22)"/>' +
          '<rect x="18" y="3.5" width="8" height="15" rx="4" fill="#30b0c7" opacity=".9" transform="rotate(135 22 22)"/>' +
          '<rect x="18" y="3.5" width="8" height="15" rx="4" fill="#007aff" opacity=".9" transform="rotate(180 22 22)"/>' +
          '<rect x="18" y="3.5" width="8" height="15" rx="4" fill="#5856d6" opacity=".88" transform="rotate(225 22 22)"/>' +
          '<rect x="18" y="3.5" width="8" height="15" rx="4" fill="#af52de" opacity=".88" transform="rotate(270 22 22)"/>' +
          '<rect x="18" y="3.5" width="8" height="15" rx="4" fill="#ff2d55" opacity=".9" transform="rotate(315 22 22)"/>' +
        '</g></svg>';
      case 'maps':
        return '<svg width="54" height="54" viewBox="0 0 56 56" style="border-radius:13px;overflow:hidden"><rect width="56" height="56" fill="#edf2eb"/><path d="M0 0 H56 V26 C42 28 32 16 24 0 Z" fill="#63d668"/><path d="M22 0 H33 V56 H22 Z" fill="#1e88ff"/><path d="M0 16 L56 44" stroke="#ffffff" stroke-width="9"/><path d="M0 40 L24 28 L56 44" stroke="#f7cb45" stroke-width="5.5" fill="none"/><circle cx="24" cy="34" r="11.5" fill="#1e88ff" stroke="#ffffff" stroke-width="2.6"/><path d="M24 27.5 L28.5 39 L24 36.2 L19.5 39 Z" fill="#ffffff"/></svg>';
      case 'health':
        return '<svg width="54" height="54" viewBox="0 0 56 56"><defs><linearGradient id="hG" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ff6688"/><stop offset="100%" stop-color="#ff2550"/></linearGradient></defs><path d="M36 28.5c-1.4-1.4-11.5-8.2-11.5-14.2 0-3.5 2.7-6.3 6.2-6.3 2.1 0 4.1 1.1 5.3 2.8 1.2-1.7 3.2-2.8 5.3-2.8 3.5 0 6.2 2.8 6.2 6.3 0 6-10.1 12.8-11.5 14.2z" fill="url(#hG)"/></svg>';
      case 'wallet':
        return '<svg width="40" height="40" viewBox="0 0 44 44"><rect x="5" y="9" width="34" height="26" rx="5.5" fill="#2c2e34" stroke="rgba(255,255,255,0.14)"/><rect x="7" y="11" width="30" height="8" rx="2.5" fill="#32ade6"/><rect x="7" y="14.5" width="30" height="8" rx="2.5" fill="#ffd60a"/><rect x="7" y="18" width="30" height="8" rx="2.5" fill="#ff453a"/><path d="M7 22 H16.5 C17.5 24.4 19.6 25.8 22 25.8 C24.4 25.8 26.5 24.4 27.5 22 H37 V31 C37 32.7 35.7 34 34 34 H10 C8.3 34 7 32.7 7 31 Z" fill="#e8d8c8"/></svg>';
      case 'siri':
        return '<svg width="42" height="42" viewBox="0 0 44 44"><defs><radialGradient id="siriB" cx="44%" cy="32%" r="62%"><stop offset="0%" stop-color="#3c4252"/><stop offset="38%" stop-color="#141822"/><stop offset="68%" stop-color="#8b95ab"/><stop offset="100%" stop-color="#dce2ee"/></radialGradient></defs><circle cx="22" cy="22" r="18.5" fill="url(#siriB)"/><path d="M5.5 21 C12 18.5 18 25.5 26 23 C31.5 21.3 35.5 18 39 20.5" fill="none" stroke="#8fd3ff" stroke-width="2.8" stroke-linecap="round"/></svg>';
      case 'settings':
        return '<svg width="40" height="40" viewBox="0 0 44 44" fill="none"><circle cx="22" cy="22" r="15.5" stroke="#e5e7eb" stroke-width="3.2" stroke-dasharray="2.4 2.45"/><circle cx="22" cy="22" r="11.5" stroke="#d1d5db" stroke-width="2"/><circle cx="22" cy="22" r="4" fill="#6b7280" stroke="#e5e7eb" stroke-width="2"/></svg>';
      case 'safari':
        return '<svg width="40" height="40" viewBox="0 0 44 44"><defs><linearGradient id="safB" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38b6ff"/><stop offset="100%" stop-color="#0b66f5"/></linearGradient></defs><circle cx="22" cy="22" r="18.5" fill="url(#safB)"/><circle cx="22" cy="22" r="16" fill="none" stroke="rgba(255,255,255,0.62)" stroke-width="1.3" stroke-dasharray="1.1 2.25"/><polygon points="31.5,12.5 24.4,24.4 19.6,19.6" fill="#ff3b30"/><polygon points="12.5,31.5 19.6,19.6 24.4,24.4" fill="#ffffff"/></svg>';
      case 'messages':
        return '<svg width="30" height="30" viewBox="0 0 28 28" fill="#ffffff"><path d="M14 3.5C7.8 3.5 2.8 7.7 2.8 12.9c0 2.9 1.5 5.4 3.9 7.1-.3 1.5-1.1 3-2.1 4 2.1-.1 4.2-.8 5.6-1.8 1.2.3 2.5.5 3.8.5 6.2 0 11.2-4.2 11.2-9.8S20.2 3.5 14 3.5z"/></svg>';
      default:
        return '';
    }
  }

  function renderQrSvg() {
    const cells = [
      '111111101010101111111',
      '100000100110001000001',
      '101110101001101011101',
      '101110101100101011101',
      '101110100110001011101',
      '100000101001001000001',
      '111111101010101111111',
      '000000001101000000000',
      '101101110010110101101',
      '010010001101001010010',
      '111010110110111011011',
      '001101001001000100100',
      '101011101101110111011',
      '000000001010001000101',
      '111111100110101011010',
      '100000101001011100101',
      '101110101110100011110',
      '101110100011011010001',
      '101110101100101101100',
      '100000100101010010011',
      '111111101011101101101'
    ];
    let rects = '';
    for (let r = 0; r < cells.length; r++) {
      for (let c = 0; c < cells[r].length; c++) {
        if (cells[r][c] === '1') {
          rects += '<rect x="' + (c * 6) + '" y="' + (r * 6) + '" width="5.6" height="5.6" rx="1" fill="#111318"/>';
        }
      }
    }
    return '<svg width="126" height="126" viewBox="0 0 126 126" aria-label="Tailscale QR Pairing Code">' + rects + '</svg>';
  }

  /* ------------------------------------------------------------------------
     KeyDeck Layouts & Dictation Phrases
     ------------------------------------------------------------------------ */
  const DICTATION_PHRASES = {
    English: [
      'run the Permission Guard suite and post to feed.',
      'verify 90 degree clamshell hinge alignment on Mac Studio.',
      'add haptic ticks every 0.1x on the zoom ruler.'
    ],
    Español: [
      'ejecuta las pruebas del simulador en Mac Studio.',
      'abre la terminal de agy y aprueba el comando.'
    ],
    日本語: [
      'Mac Studioでテストを実行してフィードに投稿して。',
      'クラムシェル表示のキーボードを確認して。'
    ]
  };

  const CLAMSHELL_FN_KEYS = [
    { id: 'Escape', label: 'esc', fnLabel: 'esc', u: 1.25, mod: true },
    { id: 'F1', icon: IC.sunLo, fnLabel: 'F1', u: 1 },
    { id: 'F2', icon: IC.sunHi, fnLabel: 'F2', u: 1 },
    { id: 'F3', icon: IC.expose, fnLabel: 'F3', u: 1 },
    { id: 'F4', icon: IC.search, fnLabel: 'F4', u: 1 },
    { id: 'F5', icon: IC.mic, fnLabel: 'F5', u: 1 },
    { id: 'F6', icon: IC.moon, fnLabel: 'F6', u: 1 },
    { id: 'F7', icon: IC.prev, fnLabel: 'F7', u: 1 },
    { id: 'F8', icon: IC.playPause, fnLabel: 'F8', u: 1 },
    { id: 'F9', icon: IC.next, fnLabel: 'F9', u: 1 },
    { id: 'F10', icon: IC.mute, fnLabel: 'F10', u: 1 },
    { id: 'F11', icon: IC.volLo, fnLabel: 'F11', u: 1 },
    { id: 'F12', icon: IC.volHi, fnLabel: 'F12', u: 1 }
  ];

  const CLAMSHELL_ROWS = [
    [
      { id: '`', p: '`', s: '~' }, { id: '1', p: '1', s: '!' }, { id: '2', p: '2', s: '@' },
      { id: '3', p: '3', s: '#' }, { id: '4', p: '4', s: '$' }, { id: '5', p: '5', s: '%' },
      { id: '6', p: '6', s: '^' }, { id: '7', p: '7', s: '&' }, { id: '8', p: '8', s: '*' },
      { id: '9', p: '9', s: '(' }, { id: '0', p: '0', s: ')' }, { id: '-', p: '-', s: '_' },
      { id: '=', p: '=', s: '+' }, { id: 'Backspace', w: 'delete', u: 1.65, mod: true }
    ],
    [
      { id: 'Tab', w: 'tab', u: 1.45, mod: true },
      { id: 'q', a: 'Q' }, { id: 'w', a: 'W' }, { id: 'e', a: 'E' }, { id: 'r', a: 'R' },
      { id: 't', a: 'T' }, { id: 'y', a: 'Y' }, { id: 'u', a: 'U' }, { id: 'i', a: 'I' },
      { id: 'o', a: 'O' }, { id: 'p', a: 'P' },
      { id: '[', p: '[', s: '{' }, { id: ']', p: ']', s: '}' }, { id: '\\', p: '\\', s: '|', u: 1.15 }
    ],
    [
      { id: 'CapsLock', w: 'caps lock', u: 1.72, mod: true },
      { id: 'a', a: 'A' }, { id: 's', a: 'S' }, { id: 'd', a: 'D' }, { id: 'f', a: 'F' },
      { id: 'g', a: 'G' }, { id: 'h', a: 'H' }, { id: 'j', a: 'J' }, { id: 'k', a: 'K' },
      { id: 'l', a: 'L' }, { id: ';', p: ';', s: ':' }, { id: "'", p: "'", s: '"' },
      { id: 'Enter', w: 'return', u: 1.82, mod: true }
    ],
    [
      { id: 'Shift', sym: '⇧', u: 2.15, mod: true },
      { id: 'z', a: 'Z' }, { id: 'x', a: 'X' }, { id: 'c', a: 'C' }, { id: 'v', a: 'V' },
      { id: 'b', a: 'B' }, { id: 'n', a: 'N' }, { id: 'm', a: 'M' },
      { id: ',', p: ',', s: '<' }, { id: '.', p: '.', s: '>' }, { id: '/', p: '/', s: '?' },
      { id: 'ShiftR', sym: '⇧', u: 2.15, mod: true }
    ]
  ];

  const PORTRAIT_ROWS = [
    [
      { id: '`', p: '`', s: '~' }, { id: '1', p: '1', s: '!' }, { id: '2', p: '2', s: '@' },
      { id: '3', p: '3', s: '#' }, { id: '4', p: '4', s: '$' }, { id: '5', p: '5', s: '%' },
      { id: '6', p: '6', s: '^' }, { id: '7', p: '7', s: '&' }, { id: '8', p: '8', s: '*' },
      { id: '9', p: '9', s: '(' }, { id: '0', p: '0', s: ')' }
    ],
    [
      { id: 'Tab', sym: '⇥', u: 1, mod: true },
      { id: 'q', a: 'q' }, { id: 'w', a: 'w' }, { id: 'e', a: 'e' }, { id: 'r', a: 'r' },
      { id: 't', a: 't' }, { id: 'y', a: 'y' }, { id: 'u', a: 'u' }, { id: 'i', a: 'i' },
      { id: 'o', a: 'o' }, { id: 'p', a: 'p' }
    ],
    [
      { id: 'CapsLock', sym: '⇪', u: 1.35, mod: true },
      { id: 'a', a: 'a' }, { id: 's', a: 's' }, { id: 'd', a: 'd' }, { id: 'f', a: 'f' },
      { id: 'g', a: 'g' }, { id: 'h', a: 'h' }, { id: 'j', a: 'j' }, { id: 'k', a: 'k' },
      { id: 'l', a: 'l', u: 1.15 }
    ],
    [
      { id: 'Shift', sym: '⇧', u: 1.35, mod: true },
      { id: 'z', a: 'z' }, { id: 'x', a: 'x' }, { id: 'c', a: 'c' }, { id: 'v', a: 'v' },
      { id: 'b', a: 'b' }, { id: 'n', a: 'n' }, { id: 'm', a: 'm' },
      { id: 'Backspace', sym: '⌫', u: 1.75, mod: true }
    ],
    [
      { id: 'Escape', w: 'esc', u: 1.08, mod: true },
      { id: 'Control', sym: '^', u: 0.96, mod: true },
      { id: 'Alt', sym: '⌥', u: 0.96, mod: true },
      { id: 'Meta', sym: '⌘', u: 1.08, mod: true },
      { id: ' ', w: 'space', u: 3.45, mod: true },
      { id: 'Enter', w: 'return', u: 1.85, mod: true }
    ]
  ];

  const SHIFT_MAP = {
    '`': '~', '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
    '-': '_', '=': '+', '[': '{', ']': '}', '\\': '|', ';': ':', "'": '"', ',': '<', '.': '>', '/': '?'
  };

  /* ------------------------------------------------------------------------
     Three.js 3D Physical Hardware Stage (WebGL + Synced CSS3DRenderer)
     1 Three.js world unit == 1 CSS pixel -> mathematically exact alignment!
     ------------------------------------------------------------------------ */
  function createThreeStage(viewportEl, screens, onOrbitChange) {
    const ctx = {
      ready: false,
      fallback: false,
      THREE: null,
      webgl: null,
      css3d: null,
      scene: null,
      cssScene: null,
      camera: null,
      controls: null,
      rafId: 0,
      destroyed: false,

      // Mode & animated hinge state
      mode: 'duo-cover', // 'duo-cover' | 'duo-unfolded' | 'duo-clamshell' | 'pro-portrait' | 'pro-landscape'
      targetHingeDeg: 0,
      currentHingeDeg: 0,
      targetClamAngleDeg: 106,
      currentClamAngleDeg: 106,
      targetProRotZ: 0,
      currentProRotZ: 0,

      // Camera smooth tween state
      camGoalPos: null,
      camGoalTarget: null,
      camTweening: false,
      defaultCamPos: null,
      defaultCamTarget: null,
      isOrbited: false,
      lastReportedOrbited: false,
      lastReportedAngle: -1,

      // Scene groups
      duoBookGroup: null,
      bookHingeRoot: null,
      bookLeftPivot: null,
      bookRightPivot: null,
      bookLeftMesh: null,
      bookSpineMesh: null,
      duoClamGroup: null,
      clamTopPivot: null,
      proGroup: null,
      shadowMesh: null,
      cssObjs: {},
      screenEls: screens,
      onAngleTick: null
    };

    /* Procedural Chamfered Rounded-Rectangle Slab Geometry (True Concentric Apple Corners!)
       tl, tr, br, bl are per-corner XY radii; centered at (0,0,0) with total Z depth = thickness. */
    function makeRoundedSlabGeo(THREE, w, h, thickness, radii, bevel) {
      const bev = typeof bevel === 'number' ? bevel : 1.5;
      const bw = w - bev * 2;
      const bh = h - bev * 2;
      const hw = bw / 2;
      const hh = bh / 2;
      const r = Array.isArray(radii) ? radii : [radii, radii, radii, radii];
      const maxR = Math.min(hw, hh) - 1;
      const tl = Math.max(1, Math.min(maxR, r[0] - bev));
      const tr = Math.max(1, Math.min(maxR, r[1] - bev));
      const br = Math.max(1, Math.min(maxR, r[2] - bev));
      const bl = Math.max(1, Math.min(maxR, r[3] - bev));

      const shape = new THREE.Shape();
      shape.moveTo(-hw + bl, -hh);
      shape.lineTo(hw - br, -hh);
      shape.quadraticCurveTo(hw, -hh, hw, -hh + br);
      shape.lineTo(hw, hh - tr);
      shape.quadraticCurveTo(hw, hh, hw - tr, hh);
      shape.lineTo(-hw + tl, hh);
      shape.quadraticCurveTo(-hw, hh, -hw, hh - tl);
      shape.lineTo(-hw, -hh + bl);
      shape.quadraticCurveTo(-hw, -hh, -hw + bl, -hh);

      const coreDepth = Math.max(0.4, thickness - bev * 2);
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: coreDepth,
        bevelEnabled: bev > 0,
        bevelThickness: bev,
        bevelSize: bev,
        bevelSegments: 4,
        curveSegments: 20
      });
      geo.translate(0, 0, -coreDepth / 2);
      geo.computeVertexNormals();
      return geo;
    }

    function createShadowTexture(THREE) {
      const c = document.createElement('canvas');
      c.width = 512;
      c.height = 512;
      const g = c.getContext('2d');
      const grad = g.createRadialGradient(256, 256, 36, 256, 256, 248);
      grad.addColorStop(0, 'rgba(6, 8, 16, 0.56)');
      grad.addColorStop(0.45, 'rgba(6, 8, 16, 0.28)');
      grad.addColorStop(0.78, 'rgba(6, 8, 16, 0.08)');
      grad.addColorStop(1, 'rgba(6, 8, 16, 0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 512, 512);
      const tex = new THREE.CanvasTexture(c);
      tex.needsUpdate = true;
      return tex;
    }

    function addCameraPlateau(THREE, parent, x, y, zBack, titaniumMat, darkGlassMat, lensRimMat, lensGlassMat) {
      const plateauGroup = new THREE.Group();
      plateauGroup.position.set(x, y, zBack - 2.6);

      const base = new THREE.Mesh(
        new THREE.RoundedBoxGeometry(112, 118, 6.5, 4, 24),
        titaniumMat
      );
      plateauGroup.add(base);

      const glassPad = new THREE.Mesh(
        new THREE.RoundedBoxGeometry(102, 108, 2, 3, 20),
        darkGlassMat
      );
      glassPad.position.z = -2.6;
      plateauGroup.add(glassPad);

      // 3 Sapphire Camera Lenses
      const lensCoords = [
        [-22, 24],
        [-22, -24],
        [24, 0]
      ];
      lensCoords.forEach(function (pt) {
        const rim = new THREE.Mesh(new THREE.CylinderGeometry(18, 19, 6.5, 28), lensRimMat);
        rim.rotation.x = Math.PI / 2;
        rim.position.set(pt[0], pt[1], -4.2);
        plateauGroup.add(rim);

        const glass = new THREE.Mesh(new THREE.CylinderGeometry(13.5, 13.5, 2, 24), lensGlassMat);
        glass.rotation.x = Math.PI / 2;
        glass.position.set(pt[0], pt[1], -6.8);
        plateauGroup.add(glass);

        const glint = new THREE.Mesh(
          new THREE.CircleGeometry(4.2, 16),
          new THREE.MeshBasicMaterial({ color: 0x3b6cb7, transparent: true, opacity: 0.42 })
        );
        glint.rotation.y = Math.PI;
        glint.position.set(pt[0] - 4, pt[1] + 4, -7.9);
        plateauGroup.add(glint);
      });

      // Warm Flash & LiDAR Scanner
      const flash = new THREE.Mesh(
        new THREE.CircleGeometry(7.5, 20),
        new THREE.MeshStandardMaterial({ color: 0xffe4b8, roughness: 0.25, metalness: 0.2, emissive: 0x3b2e18 })
      );
      flash.rotation.y = Math.PI;
      flash.position.set(24, 30, -4.1);
      plateauGroup.add(flash);

      const lidar = new THREE.Mesh(
        new THREE.CircleGeometry(6.8, 20),
        new THREE.MeshStandardMaterial({ color: 0x090b12, roughness: 0.15, metalness: 0.7 })
      );
      lidar.rotation.y = Math.PI;
      lidar.position.set(24, -30, -4.1);
      plateauGroup.add(lidar);

      parent.add(plateauGroup);
    }

    function addSideButtons(THREE, parent, sideX, mat) {
      const specs = [
        { y: 120, h: 36 },
        { y: 58, h: 52 },
        { y: -6, h: 52 }
      ];
      specs.forEach(function (s) {
        const b = new THREE.Mesh(new THREE.RoundedBoxGeometry(3.4, s.h, 4.4, 2, 1.4), mat);
        b.position.set(sideX, s.y, 0);
        parent.add(b);
      });
    }

    function computeCameraPose(mode, stageW, stageH) {
      const THREE = ctx.THREE;
      const aspect = Math.max(0.55, stageW / Math.max(1, stageH));
      const fovRad = THREE.MathUtils.degToRad(ctx.camera.fov);
      const fitDist = function (boxW, boxH, margin) {
        const distH = (boxH * margin) / (2 * Math.tan(fovRad / 2));
        const distW = (boxW * margin) / (2 * Math.tan(fovRad / 2) * aspect);
        return Math.max(distH, distW);
      };

      if (mode === 'duo-clamshell') {
        const isNarrow = stageW < 520;
        const d = fitDist(760, 610, isNarrow ? 1.20 : 1.22);
        const az = THREE.MathUtils.degToRad(-9);
        const pol = THREE.MathUtils.degToRad(53);
        const target = new THREE.Vector3(0, 128, 146);
        const pos = new THREE.Vector3(
          target.x + d * Math.sin(pol) * Math.sin(az),
          target.y + d * Math.cos(pol),
          target.z + d * Math.sin(pol) * Math.cos(az)
        );
        return { pos: pos, target: target };
      }

      if (mode === 'duo-unfolded') {
        const d = fitDist(856, 632, 1.09);
        return { pos: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 0) };
      }

      if (mode === 'pro-portrait') {
        const d = fitDist(416, 698, 1.08);
        return { pos: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 0) };
      }

      if (mode === 'pro-landscape') {
        const d = fitDist(704, 422, 1.10);
        return { pos: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 0) };
      }

      // duo-cover (5.4" Folded)
      const d = fitDist(452, 632, 1.10);
      return { pos: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 0) };
    }

    function isMobileTouchViewport() {
      const coarse = !!(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);
      const narrow = (global.innerWidth || 1280) < 860;
      return coarse || narrow;
    }

    function applyOrbitLimits(mode) {
      if (!ctx.controls) return;
      const c = ctx.controls;
      const mobileScrollSafe = isMobileTouchViewport();
      // Never hijack single-finger vertical page scroll on touch/mobile screens!
      c.enabled = !mobileScrollSafe;
      if (ctx.webgl && ctx.webgl.domElement) {
        ctx.webgl.domElement.style.pointerEvents = mobileScrollSafe ? 'none' : 'auto';
        ctx.webgl.domElement.style.cursor = mobileScrollSafe ? 'default' : 'grab';
      }
      if (mode === 'duo-clamshell') {
        c.minAzimuthAngle = -Math.PI * 0.42;
        c.maxAzimuthAngle = Math.PI * 0.42;
        c.minPolarAngle = 0.34;
        c.maxPolarAngle = Math.PI * 0.485;
      } else {
        c.minAzimuthAngle = -Math.PI * 0.24;
        c.maxAzimuthAngle = Math.PI * 0.24;
        c.minPolarAngle = Math.PI * 0.34;
        c.maxPolarAngle = Math.PI * 0.66;
      }
    }

    function setCameraImmediate(pose) {
      if (!ctx.camera || !ctx.controls) return;
      ctx.camera.position.copy(pose.pos);
      ctx.controls.target.copy(pose.target);
      ctx.controls.update();
      ctx.defaultCamPos = pose.pos.clone();
      ctx.defaultCamTarget = pose.target.clone();
      ctx.camTweening = false;
      ctx.isOrbited = false;
      if (ctx.lastReportedOrbited) {
        ctx.lastReportedOrbited = false;
        onOrbitChange && onOrbitChange(false);
      }
    }

    function tweenCameraTo(pose) {
      if (!ctx.camera || !ctx.controls) return;
      ctx.defaultCamPos = pose.pos.clone();
      ctx.defaultCamTarget = pose.target.clone();
      ctx.camGoalPos = pose.pos.clone();
      ctx.camGoalTarget = pose.target.clone();
      ctx.camTweening = true;
    }

    function updateBookRig() {
      if (!ctx.duoBookGroup) return;
      const THREE = ctx.THREE;
      const deg = ctx.currentHingeDeg; // 0 (folded) -> 180 (unfolded flat)
      const t = Math.max(0, Math.min(1, deg / 180));
      const foldRad = THREE.MathUtils.degToRad(180 - deg); // PI at 0deg -> 0 at 180deg

      // Center folded stack at x=0 and unfolded duo at x=0
      ctx.duoBookGroup.position.x = -205 * (1 - t);

      // Physical separation when stacked at 0deg so left leaf sits cleanly in front of right leaf
      const zSep = 6.2 * Math.pow(1 - t, 1.4);
      ctx.bookLeftPivot.position.z = zSep;
      ctx.bookLeftMesh.position.z = -5.5 * (1 - t);
      ctx.bookLeftPivot.rotation.y = foldRad;

      // Subtle studio yaw during open/close motion so titanium edge & hinge glint
      ctx.duoBookGroup.rotation.y = Math.sin(t * Math.PI) * 0.2;

      // Screen cross-handover at perpendicular (88 deg) — set CSS3DObject.visible AND pointerEvents!
      const isBook = ctx.mode === 'duo-cover' || ctx.mode === 'duo-unfolded';
      const showCover = isBook && deg < 88;
      const showFlat = isBook && deg >= 88;
      if (ctx.cssObjs.cover) ctx.cssObjs.cover.visible = showCover;
      if (ctx.cssObjs.flat) ctx.cssObjs.flat.visible = showFlat;
      ctx.screenEls.cover.style.pointerEvents = showCover ? 'auto' : 'none';
      ctx.screenEls.flat.style.pointerEvents = showFlat ? 'auto' : 'none';
      if (showFlat) {
        const flatAlpha = Math.max(0, Math.min(1, (deg - 88) / 36));
        ctx.screenEls.flat.style.opacity = flatAlpha.toFixed(3);
      } else {
        ctx.screenEls.cover.style.opacity = '1';
      }

      if (ctx.shadowMesh && (ctx.mode === 'duo-cover' || ctx.mode === 'duo-unfolded')) {
        const sw = 480 + 440 * t;
        ctx.shadowMesh.scale.set(sw, 180, 1);
        ctx.shadowMesh.position.set(0, -334, -20);
        ctx.shadowMesh.rotation.set(-Math.PI / 2, 0, 0);
      }
    }

    function updateClamRig() {
      if (!ctx.duoClamGroup || !ctx.clamTopPivot) return;
      const THREE = ctx.THREE;
      // Opening angle 106 deg => tilt back 16 deg past vertical
      const tiltBackDeg = ctx.currentClamAngleDeg - 90;
      ctx.clamTopPivot.rotation.x = -THREE.MathUtils.degToRad(tiltBackDeg);

      if (ctx.shadowMesh && ctx.mode === 'duo-clamshell') {
        ctx.shadowMesh.scale.set(760, 540, 1);
        ctx.shadowMesh.position.set(0, -3, 175);
        ctx.shadowMesh.rotation.set(-Math.PI / 2, 0, 0);
      }
    }

    function updateProRig() {
      if (!ctx.proGroup) return;
      ctx.proGroup.rotation.z = ctx.currentProRotZ;
      const isPort = ctx.mode === 'pro-portrait';
      const isLand = ctx.mode === 'pro-landscape';
      if (ctx.cssObjs.proPortrait) ctx.cssObjs.proPortrait.visible = isPort;
      if (ctx.cssObjs.proLandscape) ctx.cssObjs.proLandscape.visible = isLand;
      ctx.screenEls.proPortrait.style.pointerEvents = isPort ? 'auto' : 'none';
      ctx.screenEls.proLandscape.style.pointerEvents = isLand ? 'auto' : 'none';

      if (ctx.shadowMesh && (isPort || isLand)) {
        ctx.shadowMesh.scale.set(isLand ? 700 : 440, 170, 1);
        ctx.shadowMesh.position.set(0, isLand ? -215 : -366, -18);
        ctx.shadowMesh.rotation.set(-Math.PI / 2, 0, 0);
      }
    }

    function syncVisibility() {
      if (!ctx.ready) return;
      const isBook = ctx.mode === 'duo-cover' || ctx.mode === 'duo-unfolded';
      const isClam = ctx.mode === 'duo-clamshell';
      const isPort = ctx.mode === 'pro-portrait';
      const isLand = ctx.mode === 'pro-landscape';
      const isPro = isPort || isLand;

      ctx.duoBookGroup.visible = isBook;
      ctx.duoClamGroup.visible = isClam;
      ctx.proGroup.visible = isPro;

      const showCover = isBook && ctx.currentHingeDeg < 88;
      const showFlat = isBook && ctx.currentHingeDeg >= 88;
      if (ctx.cssObjs.cover) ctx.cssObjs.cover.visible = showCover;
      if (ctx.cssObjs.flat) ctx.cssObjs.flat.visible = showFlat;
      if (ctx.cssObjs.clamTop) ctx.cssObjs.clamTop.visible = isClam;
      if (ctx.cssObjs.clamBottom) ctx.cssObjs.clamBottom.visible = isClam;
      if (ctx.cssObjs.proPortrait) ctx.cssObjs.proPortrait.visible = isPort;
      if (ctx.cssObjs.proLandscape) ctx.cssObjs.proLandscape.visible = isLand;

      ctx.screenEls.cover.style.pointerEvents = showCover ? 'auto' : 'none';
      ctx.screenEls.flat.style.pointerEvents = showFlat ? 'auto' : 'none';
      ctx.screenEls.clamTop.style.pointerEvents = isClam ? 'auto' : 'none';
      ctx.screenEls.clamBottom.style.pointerEvents = isClam ? 'auto' : 'none';
      ctx.screenEls.proPortrait.style.pointerEvents = isPort ? 'auto' : 'none';
      ctx.screenEls.proLandscape.style.pointerEvents = isLand ? 'auto' : 'none';
    }

    function setMode(nextMode, instant) {
      const prevMode = ctx.mode;
      ctx.mode = nextMode;
      if (nextMode === 'duo-cover') ctx.targetHingeDeg = 0;
      else if (nextMode === 'duo-unfolded') ctx.targetHingeDeg = 180;
      else if (nextMode === 'duo-clamshell') {
        ctx.targetClamAngleDeg = 106;
        if (prevMode !== 'duo-clamshell' && !instant) {
          ctx.currentClamAngleDeg = 152; // smoothly folds down into 106 deg laptop angle!
        } else if (instant) {
          ctx.currentClamAngleDeg = 106;
        }
      } else if (nextMode === 'pro-portrait') {
        ctx.targetProRotZ = 0;
      } else if (nextMode === 'pro-landscape') {
        ctx.targetProRotZ = -Math.PI / 2;
      }

      if (instant) {
        ctx.currentHingeDeg = ctx.targetHingeDeg;
        ctx.currentClamAngleDeg = ctx.targetClamAngleDeg;
        ctx.currentProRotZ = ctx.targetProRotZ;
      }

      if (!ctx.ready) {
        updateFallbackLayout();
        return;
      }

      applyOrbitLimits(nextMode);
      syncVisibility();
      updateBookRig();
      updateClamRig();
      updateProRig();

      const w = Math.max(300, viewportEl.clientWidth || 860);
      const h = Math.max(360, viewportEl.clientHeight || 672);
      const pose = computeCameraPose(nextMode, w, h);
      if (instant || prevMode === nextMode) setCameraImmediate(pose);
      else tweenCameraTo(pose);
    }

    function resize() {
      if (!ctx.ready) {
        updateFallbackLayout();
        return;
      }
      const w = Math.max(280, viewportEl.clientWidth || 860);
      const h = Math.max(240, viewportEl.clientHeight || 672);
      if (w === ctx.lastW && h === ctx.lastH) return;
      ctx.lastW = w;
      ctx.lastH = h;
      ctx.camera.aspect = w / h;
      ctx.camera.updateProjectionMatrix();
      ctx.webgl.setSize(w, h, false);
      ctx.css3d.setSize(w, h);
      applyOrbitLimits(ctx.mode);
      const pose = computeCameraPose(ctx.mode, w, h);
      if (!ctx.isOrbited) {
        setCameraImmediate(pose);
      } else {
        ctx.defaultCamPos = pose.pos.clone();
        ctx.defaultCamTarget = pose.target.clone();
      }
    }

    function resetOrbit() {
      if (!ctx.ready) return;
      const w = Math.max(300, viewportEl.clientWidth || 860);
      const h = Math.max(360, viewportEl.clientHeight || 672);
      tweenCameraTo(computeCameraPose(ctx.mode, w, h));
      ctx.isOrbited = false;
      ctx.lastReportedOrbited = false;
      onOrbitChange && onOrbitChange(false);
    }

    function orbitTo(azimuthDeg, polarDeg, smooth) {
      if (!ctx.ready || !ctx.controls) return;
      const THREE = ctx.THREE;
      const target = ctx.controls.target.clone();
      const d = ctx.camera.position.distanceTo(target) || 1260;
      const az = THREE.MathUtils.degToRad(azimuthDeg);
      const pol = THREE.MathUtils.degToRad(polarDeg);
      const nextPos = new THREE.Vector3(
        target.x + d * Math.sin(pol) * Math.sin(az),
        target.y + d * Math.cos(pol),
        target.z + d * Math.sin(pol) * Math.cos(az)
      );
      if (smooth) {
        ctx.camGoalPos = nextPos;
        ctx.camGoalTarget = target;
        ctx.camTweening = true;
      } else {
        ctx.camTweening = false;
        ctx.camera.position.copy(nextPos);
        ctx.controls.update();
      }
      const drifted = !ctx.defaultCamPos || nextPos.distanceTo(ctx.defaultCamPos) > 26;
      ctx.isOrbited = drifted;
      ctx.lastReportedOrbited = drifted;
      onOrbitChange && onOrbitChange(drifted);
    }

    // Graceful 2D fallback (only used if WebGL fails to initialize)
    let fallbackWrap = null;
    function activateFallback() {
      ctx.fallback = true;
      viewportEl.innerHTML = '';
      viewportEl.style.display = 'flex';
      viewportEl.style.alignItems = 'center';
      viewportEl.style.justifyContent = 'center';
      fallbackWrap = document.createElement('div');
      fallbackWrap.className = 'rds-fallback-frame';
      Object.values(screens).forEach(function (el) {
        fallbackWrap.appendChild(el);
      });
      viewportEl.appendChild(fallbackWrap);
      updateFallbackLayout();
    }

    function updateFallbackLayout() {
      if (!ctx.fallback || !fallbackWrap) return;
      Object.keys(screens).forEach(function (k) {
        screens[k].style.display = 'none';
      });
      if (ctx.mode === 'duo-cover') screens.cover.style.display = 'block';
      else if (ctx.mode === 'duo-unfolded') screens.flat.style.display = 'block';
      else if (ctx.mode === 'duo-clamshell') {
        screens.clamTop.style.display = 'block';
        screens.clamBottom.style.display = 'block';
        screens.clamBottom.style.marginTop = '10px';
      } else if (ctx.mode === 'pro-portrait') screens.proPortrait.style.display = 'block';
      else if (ctx.mode === 'pro-landscape') screens.proLandscape.style.display = 'block';

      const w = viewportEl.clientWidth || 840;
      const targetW = ctx.mode === 'duo-unfolded' ? 816 : (ctx.mode === 'duo-clamshell' ? 604 : (ctx.mode === 'pro-landscape' ? 674 : 420));
      const scale = Math.min(1, (w - 24) / targetW);
      fallbackWrap.style.transform = 'scale(' + scale.toFixed(4) + ')';
    }

    function animate() {
      if (ctx.destroyed) return;
      ctx.rafId = requestAnimationFrame(animate);

      // Smooth spring-like interpolation for book hinge & clamshell angle
      const bookDiff = ctx.targetHingeDeg - ctx.currentHingeDeg;
      if (Math.abs(bookDiff) > 0.12) {
        ctx.currentHingeDeg += bookDiff * 0.14;
      } else {
        ctx.currentHingeDeg = ctx.targetHingeDeg;
      }

      const clamDiff = ctx.targetClamAngleDeg - ctx.currentClamAngleDeg;
      if (Math.abs(clamDiff) > 0.12) {
        ctx.currentClamAngleDeg += clamDiff * 0.14;
      } else {
        ctx.currentClamAngleDeg = ctx.targetClamAngleDeg;
      }

      const proDiff = ctx.targetProRotZ - ctx.currentProRotZ;
      if (Math.abs(proDiff) > 0.004) {
        ctx.currentProRotZ += proDiff * 0.16;
      } else {
        ctx.currentProRotZ = ctx.targetProRotZ;
      }

      updateBookRig();
      updateClamRig();
      updateProRig();

      // Report live animating hinge angle for side rail readout
      const shownAngle = ctx.mode === 'duo-clamshell'
        ? Math.round(ctx.currentClamAngleDeg)
        : Math.round(ctx.currentHingeDeg);
      if (shownAngle !== ctx.lastReportedAngle) {
        ctx.lastReportedAngle = shownAngle;
        ctx.onAngleTick && ctx.onAngleTick(shownAngle);
      }

      // Smooth camera preset tween
      if (ctx.camTweening && ctx.camGoalPos && ctx.camGoalTarget) {
        ctx.camera.position.lerp(ctx.camGoalPos, 0.14);
        ctx.controls.target.lerp(ctx.camGoalTarget, 0.14);
        if (ctx.camera.position.distanceTo(ctx.camGoalPos) < 1.5 &&
            ctx.controls.target.distanceTo(ctx.camGoalTarget) < 1.5) {
          ctx.camera.position.copy(ctx.camGoalPos);
          ctx.controls.target.copy(ctx.camGoalTarget);
          ctx.camTweening = false;
        }
      }

      ctx.controls.update();

      // Detect whether user orbited away from hero angle
      if (!ctx.camTweening && ctx.defaultCamPos) {
        const drifted = ctx.camera.position.distanceTo(ctx.defaultCamPos) > 26;
        if (drifted !== ctx.lastReportedOrbited) {
          ctx.isOrbited = drifted;
          ctx.lastReportedOrbited = drifted;
          onOrbitChange && onOrbitChange(drifted);
        }
      }

      ctx.webgl.render(ctx.scene, ctx.camera);
      ctx.css3d.render(ctx.cssScene, ctx.camera);
    }

    // Async boot of Three.js WebGL + CSS3DRenderer
    loadThree().then(function (THREE) {
      if (ctx.destroyed) return;
      if (!THREE) {
        activateFallback();
        return;
      }

      try {
        ctx.THREE = THREE;
        const w = Math.max(300, viewportEl.clientWidth || 860);
        const h = Math.max(360, viewportEl.clientHeight || 672);

        const webgl = new THREE.WebGLRenderer({
          alpha: true,
          antialias: true,
          powerPreference: 'high-performance'
        });
        webgl.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
        webgl.setSize(w, h, false);
        webgl.setClearColor(0x000000, 0);
        webgl.toneMapping = THREE.ACESFilmicToneMapping;
        webgl.toneMappingExposure = 1.18;
        webgl.domElement.className = 'rds-webgl-canvas';

        const css3d = new THREE.CSS3DRenderer();
        css3d.setSize(w, h);
        css3d.domElement.className = 'rds-css3d-layer';

        viewportEl.innerHTML = '';
        viewportEl.appendChild(webgl.domElement);
        viewportEl.appendChild(css3d.domElement);

        const scene = new THREE.Scene();
        const cssScene = new THREE.Scene();

        // Studio PMREM RoomEnvironment reflections on Grade-5 Night Sky Titanium
        const pmrem = new THREE.PMREMGenerator(webgl);
        const envTex = pmrem.fromScene(new THREE.RoomEnvironment(), 0.04).texture;
        scene.environment = envTex;
        pmrem.dispose();

        // Studio Lights
        scene.add(new THREE.AmbientLight(0xdbe4ff, 0.72));
        const keyLight = new THREE.DirectionalLight(0xffffff, 1.55);
        keyLight.position.set(420, 680, 740);
        scene.add(keyLight);
        const rimLight = new THREE.DirectionalLight(0x88b4ff, 1.15);
        rimLight.position.set(-540, 320, -480);
        scene.add(rimLight);
        const fillLight = new THREE.DirectionalLight(0xeef2ff, 0.55);
        fillLight.position.set(-340, -240, 560);
        scene.add(fillLight);

        const camera = new THREE.PerspectiveCamera(32, w / h, 20, 6000);
        const controls = new THREE.OrbitControls(camera, webgl.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.enableZoom = false;
        controls.enablePan = false;
        controls.rotateSpeed = 0.72;
        controls.addEventListener('start', function () {
          ctx.camTweening = false;
        });

        // Shared Grade-5 Night Sky Titanium & Glass PBR Materials
        const titaniumMat = new THREE.MeshStandardMaterial({
          color: 0x454e63,
          metalness: 0.88,
          roughness: 0.24,
          envMapIntensity: 1.45
        });
        const hingeMat = new THREE.MeshStandardMaterial({
          color: 0x5c6782,
          metalness: 0.94,
          roughness: 0.16,
          envMapIntensity: 1.7
        });
        const bezelMat = new THREE.MeshStandardMaterial({
          color: 0x0b0d14,
          metalness: 0.35,
          roughness: 0.22
        });
        const backGlassMat = new THREE.MeshStandardMaterial({
          color: 0x1e2436,
          metalness: 0.32,
          roughness: 0.34,
          envMapIntensity: 1.1
        });
        const lensRimMat = new THREE.MeshStandardMaterial({
          color: 0x59657f,
          metalness: 0.92,
          roughness: 0.18
        });
        const lensGlassMat = new THREE.MeshStandardMaterial({
          color: 0x060916,
          metalness: 0.9,
          roughness: 0.06,
          envMapIntensity: 1.8
        });

        // Soft Grounded Studio Contact Shadow Plane (transparent directly on site background!)
        const isLightSite = global.matchMedia && global.matchMedia('(prefers-color-scheme: light)').matches;
        const shadowMat = new THREE.MeshBasicMaterial({
          map: createShadowTexture(THREE),
          transparent: true,
          opacity: isLightSite ? 0.44 : 0.68,
          depthWrite: false
        });
        const shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMat);
        scene.add(shadowMesh);

        /* ------------------------------------------------------------------
           RIG A: iPhone Duo Book-Fold Hardware (0° Cover ↔ 180° Unfolded)
           ------------------------------------------------------------------ */
        const duoBookGroup = new THREE.Group();
        scene.add(duoBookGroup);
        const cssBookGroup = new THREE.Group();
        cssScene.add(cssBookGroup);

        // Machined Cylindrical Center Hinge Spine
        const bookSpine = new THREE.Mesh(
          new THREE.CylinderGeometry(6.4, 6.4, 598, 28),
          hingeMat
        );
        duoBookGroup.add(bookSpine);

        // Hinge Knuckle Caps
        [-248, 248].forEach(function (ky) {
          const cap = new THREE.Mesh(new THREE.CylinderGeometry(7.2, 7.2, 24, 24), titaniumMat);
          cap.position.set(0, ky, 0);
          duoBookGroup.add(cap);
        });

        // Right Leaf (fixed relative to spine, extends x: 0..+410; left=hinge sharpish, right=outer rounded!)
        const bookRightPivot = new THREE.Group();
        duoBookGroup.add(bookRightPivot);

        const rightFrame = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 412, 604, 11, [10, 42, 42, 10], 1.6),
          titaniumMat
        );
        rightFrame.position.set(206, 0, 0);
        bookRightPivot.add(rightFrame);

        const rightBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 400, 590, 1.4, [8, 34, 34, 8], 0.3),
          bezelMat
        );
        rightBezel.position.set(204, 0, 5.1);
        bookRightPivot.add(rightBezel);

        const rightBackGlass = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 396, 588, 1.4, [8, 34, 34, 8], 0.3),
          backGlassMat
        );
        rightBackGlass.position.set(206, 0, -5.2);
        bookRightPivot.add(rightBackGlass);

        addCameraPlateau(THREE, bookRightPivot, 326, 206, -5.6, titaniumMat, backGlassMat, lensRimMat, lensGlassMat);
        addSideButtons(THREE, bookRightPivot, 413, hingeMat);

        // Left Leaf Pivot (swings 180° closed on top of rightLeaf -> 0° flat left!)
        const bookLeftPivot = new THREE.Group();
        duoBookGroup.add(bookLeftPivot);

        const bookLeftMesh = new THREE.Group();
        bookLeftPivot.add(bookLeftMesh);

        const leftFrame = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 412, 604, 11, [42, 10, 10, 42], 1.6),
          titaniumMat
        );
        leftFrame.position.set(-206, 0, 0);
        bookLeftMesh.add(leftFrame);

        const leftInnerBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 400, 590, 1.4, [34, 8, 8, 34], 0.3),
          bezelMat
        );
        leftInnerBezel.position.set(-204, 0, 5.1);
        bookLeftMesh.add(leftInnerBezel);

        const leftCoverBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 404, 590, 1.4, [38, 14, 14, 38], 0.3),
          bezelMat
        );
        leftCoverBezel.position.set(-206, 0, -5.1);
        bookLeftMesh.add(leftCoverBezel);

        // CSS3D Cover Screen (mounted directly on Left Leaf outer face!)
        const cssLeftPivot = new THREE.Group();
        cssBookGroup.add(cssLeftPivot);
        const cssLeftInner = new THREE.Group();
        cssLeftPivot.add(cssLeftInner);

        const coverObj = new THREE.CSS3DObject(screens.cover);
        coverObj.position.set(-206, 0, -6.4);
        coverObj.rotation.y = Math.PI;
        cssLeftInner.add(coverObj);

        // CSS3D Seamless Unfolded 7.6" Inner Screen
        const flatObj = new THREE.CSS3DObject(screens.flat);
        flatObj.position.set(0, 0, 6.4);
        cssBookGroup.add(flatObj);

        /* ------------------------------------------------------------------
           RIG B: Interactive 3D 90° Clamshell Mini-MacBook Hardware
           ------------------------------------------------------------------ */
        const duoClamGroup = new THREE.Group();
        scene.add(duoClamGroup);
        const cssClamGroup = new THREE.Group();
        cssScene.add(cssClamGroup);

        // Horizontal Cylindrical Titanium Hinge Barrel along X
        const clamSpine = new THREE.Mesh(
          new THREE.CylinderGeometry(6.8, 6.8, 602, 28),
          hingeMat
        );
        clamSpine.rotation.z = Math.PI / 2;
        clamSpine.position.set(0, 6.5, 0);
        duoClamGroup.add(clamSpine);

        [-210, 210].forEach(function (kx) {
          const knuckle = new THREE.Mesh(new THREE.CylinderGeometry(7.6, 7.6, 44, 24), titaniumMat);
          knuckle.rotation.z = Math.PI / 2;
          knuckle.position.set(kx, 6.5, 0);
          duoClamGroup.add(knuckle);
        });

        // Bottom Leaf resting flat on studio surface (z: 0..+396; rear hinge=10px, front outer=34px!)
        const clamBottomGeo = makeRoundedSlabGeo(THREE, 604, 396, 11, [10, 10, 34, 34], 1.6);
        clamBottomGeo.rotateX(-Math.PI / 2);
        const clamBottomFrame = new THREE.Mesh(clamBottomGeo, titaniumMat);
        clamBottomFrame.position.set(0, 5.5, 198);
        duoClamGroup.add(clamBottomFrame);

        const clamBottomBezelGeo = makeRoundedSlabGeo(THREE, 590, 382, 1.4, [8, 8, 28, 28], 0.3);
        clamBottomBezelGeo.rotateX(-Math.PI / 2);
        const clamBottomBezel = new THREE.Mesh(clamBottomBezelGeo, bezelMat);
        clamBottomBezel.position.set(0, 10.6, 198);
        duoClamGroup.add(clamBottomBezel);

        // USB-C port detail on front titanium edge
        const usbc = new THREE.Mesh(new THREE.RoundedBoxGeometry(26, 3.6, 2, 2, 1.5), bezelMat);
        usbc.position.set(0, 5.5, 396.4);
        duoClamGroup.add(usbc);

        // Side buttons on bottom leaf right titanium rail
        [110, 175, 232].forEach(function (bz) {
          const btn = new THREE.Mesh(new THREE.RoundedBoxGeometry(3.4, 4.4, 38, 2, 1.4), hingeMat);
          btn.position.set(303.2, 5.5, bz);
          duoClamGroup.add(btn);
        });

        const clamBottomObj = new THREE.CSS3DObject(screens.clamBottom);
        clamBottomObj.position.set(0, 12.1, 198);
        clamBottomObj.rotation.x = -Math.PI / 2;
        cssClamGroup.add(clamBottomObj);

        // Top Leaf hinged upright from horizontal spine at (0, 6.5, 0)
        const clamTopPivot = new THREE.Group();
        clamTopPivot.position.set(0, 6.5, 0);
        duoClamGroup.add(clamTopPivot);

        const cssClamTopPivot = new THREE.Group();
        cssClamTopPivot.position.set(0, 6.5, 0);
        cssClamGroup.add(cssClamTopPivot);

        const clamTopFrame = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 604, 396, 11, [34, 34, 10, 10], 1.6),
          titaniumMat
        );
        clamTopFrame.position.set(0, 198, 0);
        clamTopPivot.add(clamTopFrame);

        const clamTopBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 590, 382, 1.4, [28, 28, 8, 8], 0.3),
          bezelMat
        );
        clamTopBezel.position.set(0, 198, 5.1);
        clamTopPivot.add(clamTopBezel);

        const clamTopBackGlass = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 584, 378, 1.4, [28, 28, 8, 8], 0.3),
          backGlassMat
        );
        clamTopBackGlass.position.set(0, 198, -5.2);
        clamTopPivot.add(clamTopBackGlass);

        // Sculpted Triple-Camera Titanium Plateau on Rear of Top Lid!
        addCameraPlateau(THREE, clamTopPivot, 208, 306, -5.6, titaniumMat, backGlassMat, lensRimMat, lensGlassMat);

        const clamTopObj = new THREE.CSS3DObject(screens.clamTop);
        clamTopObj.position.set(0, 198, 6.4);
        cssClamTopPivot.add(clamTopObj);

        /* ------------------------------------------------------------------
           RIG C: iPhone 18 Pro Grade-5 Titanium Slab (Portrait ↔ Landscape)
           ------------------------------------------------------------------ */
        const proGroup = new THREE.Group();
        scene.add(proGroup);
        const cssProGroup = new THREE.Group();
        cssScene.add(cssProGroup);

        const proFrame = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 382, 676, 12.5, 52, 1.8),
          titaniumMat
        );
        proGroup.add(proFrame);

        const proBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 368, 662, 1.4, 46, 0.3),
          bezelMat
        );
        proBezel.position.z = 5.8;
        proGroup.add(proBezel);

        const proBack = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 366, 660, 1.4, 46, 0.3),
          backGlassMat
        );
        proBack.position.z = -5.8;
        proGroup.add(proBack);

        addCameraPlateau(THREE, proGroup, 108, 240, -6.2, titaniumMat, backGlassMat, lensRimMat, lensGlassMat);
        addSideButtons(THREE, proGroup, -192, hingeMat);
        const proPower = new THREE.Mesh(new THREE.RoundedBoxGeometry(3.4, 72, 4.4, 2, 1.4), hingeMat);
        proPower.position.set(192, 62, 0);
        proGroup.add(proPower);

        const proPortObj = new THREE.CSS3DObject(screens.proPortrait);
        proPortObj.position.set(0, 0, 7.1);
        cssProGroup.add(proPortObj);

        const proLandObj = new THREE.CSS3DObject(screens.proLandscape);
        proLandObj.position.set(0, 0, 7.1);
        proLandObj.rotation.z = Math.PI / 2; // Counter-rotates when proGroup rotates -90 deg!
        cssProGroup.add(proLandObj);

        // Wire synced CSS scene mirror updates into rig updater
        const origBookUpdate = updateBookRig;
        ctx._syncCssMirrors = function () {
          cssBookGroup.position.copy(duoBookGroup.position);
          cssBookGroup.rotation.copy(duoBookGroup.rotation);
          cssLeftPivot.position.copy(bookLeftPivot.position);
          cssLeftPivot.rotation.copy(bookLeftPivot.rotation);
          cssLeftInner.position.copy(bookLeftMesh.position);
          cssClamGroup.position.copy(duoClamGroup.position);
          cssClamTopPivot.rotation.copy(clamTopPivot.rotation);
          cssProGroup.rotation.copy(proGroup.rotation);
        };

        ctx.webgl = webgl;
        ctx.css3d = css3d;
        ctx.scene = scene;
        ctx.cssScene = cssScene;
        ctx.camera = camera;
        ctx.controls = controls;
        ctx.duoBookGroup = duoBookGroup;
        ctx.bookLeftPivot = bookLeftPivot;
        ctx.bookRightPivot = bookRightPivot;
        ctx.bookLeftMesh = bookLeftMesh;
        ctx.bookSpineMesh = bookSpine;
        ctx.duoClamGroup = duoClamGroup;
        ctx.clamTopPivot = clamTopPivot;
        ctx.proGroup = proGroup;
        ctx.shadowMesh = shadowMesh;
        ctx.cssObjs = {
          cover: coverObj,
          flat: flatObj,
          clamTop: clamTopObj,
          clamBottom: clamBottomObj,
          proPortrait: proPortObj,
          proLandscape: proLandObj
        };
        ctx.ready = true;

        // Wall-clock delta-time (dt) animation loop — identical 420ms motion at 120fps, 60fps & 10fps SwiftShader!
        let lastTs = performance.now();
        ctx._runLoop = function loop(now) {
          if (ctx.destroyed) return;
          ctx.rafId = requestAnimationFrame(loop);

          const dt = Math.min(0.1, Math.max(0.004, ((now || performance.now()) - lastTs) / 1000));
          lastTs = now || performance.now();
          const k = 1 - Math.exp(-10.5 * dt);

          const bookDiff = ctx.targetHingeDeg - ctx.currentHingeDeg;
          ctx.currentHingeDeg = Math.abs(bookDiff) > 0.25 ? ctx.currentHingeDeg + bookDiff * k : ctx.targetHingeDeg;
          const clamDiff = ctx.targetClamAngleDeg - ctx.currentClamAngleDeg;
          ctx.currentClamAngleDeg = Math.abs(clamDiff) > 0.25 ? ctx.currentClamAngleDeg + clamDiff * k : ctx.targetClamAngleDeg;
          const proDiff = ctx.targetProRotZ - ctx.currentProRotZ;
          ctx.currentProRotZ = Math.abs(proDiff) > 0.005 ? ctx.currentProRotZ + proDiff * k : ctx.targetProRotZ;

          origBookUpdate();
          updateClamRig();
          updateProRig();
          ctx._syncCssMirrors();

          const shownAngle = ctx.mode === 'duo-clamshell'
            ? Math.round(ctx.currentClamAngleDeg)
            : Math.round(ctx.currentHingeDeg);
          if (shownAngle !== ctx.lastReportedAngle) {
            ctx.lastReportedAngle = shownAngle;
            ctx.onAngleTick && ctx.onAngleTick(shownAngle);
          }

          if (ctx.camTweening && ctx.camGoalPos && ctx.camGoalTarget) {
            const camK = 1 - Math.exp(-10.0 * dt);
            ctx.camera.position.lerp(ctx.camGoalPos, camK);
            ctx.controls.target.lerp(ctx.camGoalTarget, camK);
            if (ctx.camera.position.distanceTo(ctx.camGoalPos) < 1.8 &&
                ctx.controls.target.distanceTo(ctx.camGoalTarget) < 1.8) {
              ctx.camera.position.copy(ctx.camGoalPos);
              ctx.controls.target.copy(ctx.camGoalTarget);
              ctx.camTweening = false;
            }
          }

          ctx.controls.update();

          if (!ctx.camTweening && ctx.defaultCamPos) {
            const drifted = ctx.camera.position.distanceTo(ctx.defaultCamPos) > 26;
            if (drifted !== ctx.lastReportedOrbited) {
              ctx.isOrbited = drifted;
              ctx.lastReportedOrbited = drifted;
              onOrbitChange && onOrbitChange(drifted);
            }
          }

          // Guard against browser scrollIntoView ever offsetting CSS3DRenderer container!
          if (ctx.css3d.domElement.scrollLeft !== 0) ctx.css3d.domElement.scrollLeft = 0;
          if (ctx.css3d.domElement.scrollTop !== 0) ctx.css3d.domElement.scrollTop = 0;
          if (viewportEl.scrollLeft !== 0) viewportEl.scrollLeft = 0;
          if (viewportEl.scrollTop !== 0) viewportEl.scrollTop = 0;

          ctx.webgl.render(ctx.scene, ctx.camera);
          ctx.css3d.render(ctx.cssScene, ctx.camera);
        };

        setMode(ctx.mode, true);
        ctx._syncCssMirrors();
        ctx._runLoop();
      } catch (err) {
        console.warn('[ReflexDuoSim] WebGL init failed, activating fallback:', err);
        activateFallback();
      }
    });

    return {
      setMode: setMode,
      resize: resize,
      resetOrbit: resetOrbit,
      orbitTo: orbitTo,
      getState: function () {
        return {
          ready: ctx.ready,
          fallback: ctx.fallback,
          mode: ctx.mode,
          hingeDeg: Math.round(ctx.mode === 'duo-clamshell' ? ctx.currentClamAngleDeg : ctx.currentHingeDeg),
          isOrbited: ctx.isOrbited
        };
      },
      setOnAngleTick: function (fn) { ctx.onAngleTick = fn; },
      destroy: function () {
        ctx.destroyed = true;
        if (ctx.rafId) cancelAnimationFrame(ctx.rafId);
        if (ctx.controls) ctx.controls.dispose();
        if (ctx.webgl) ctx.webgl.dispose();
      }
    };
  }

  /* ------------------------------------------------------------------------
     Simulator Instance Factory
     ------------------------------------------------------------------------ */
  function mountReflexDuoSim(container, options) {
    if (!container) return null;
    if (container.dataset.rdsMounted === '1' && container._rdsInstance) {
      return container._rdsInstance;
    }
    container.dataset.rdsMounted = '1';

    const opts = Object.assign({
      device: 'duo',
      posture: 'duo-cover',
      autoTour: false
    }, options || {});

    const prefersReduced = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);

    const state = {
      // Hardware state
      device: opts.device === 'pro' ? 'pro' : 'duo',
      duoPosture: opts.posture || 'duo-cover', // 'duo-cover' | 'duo-unfolded' | 'duo-clamshell'
      proLandscape: false,
      liveAngleDeg: 0,
      isOrbited: false,
      mobileAngleIdx: 0,

      // App open/close & full navigation state
      appOpen: false, // Starts on pixel-faithful Cover Home Screen!
      springAnimating: false,
      activeTab: 'agents', // 'agents' | 'terminal' | 'feed' | 'desktops' | 'settings'
      terminalPushed: false,
      activeDesktop: null, // null | 'mac-studio' | 'mac-mini' | 'workbench'
      showQrModal: false,
      history: [],

      // Auto-tour state (Default OFF for pure free-roam; starts on click & yields immediately on interaction!)
      tourRunning: false,
      tourTimers: [],

      // Agents & Peek Guard state
      peekStatus: 'pending', // 'pending' | 'running' | 'done' | 'denied'
      agentFilter: 'all', // 'all' | 'asking' | 'working' | 'done'
      activeAgent: 'agy',
      askDraft: '',

      terminalLog: {
        agy: [
          { cls: 'rds-tl-prompt', text: 'tom@Mac-Studio ~/VCS/reflex (main) $ agy --profile tom' },
          { cls: 'rds-tl-blue', text: '● Thought for 1m 5s (Verified 3D hinge kinematics & optics)' },
          { cls: 'rds-tl-green', text: '✓ Built Three.js Grade-5 Titanium WebGL + CSS3D rig' },
          { cls: 'rds-tl-amber', text: '⚑ Requesting permission: ovnfs land wave4-duo-sim-3d' }
        ],
        claude: [
          { cls: 'rds-tl-prompt', text: 'tom@Mac-Studio ~/VCS/reflex (main) $ claude --profile tom' },
          { cls: 'rds-tl-amber', text: '✳ Claude Code · Connected to Reflex Meniscus Bridge' },
          { cls: 'rds-tl-green', text: '✓ ReflexShared (.macOS(.v26), .iOS(.v26)) compiled clean' },
          { cls: 'rds-tl-blue', text: '● Streaming virtual display 1280×800 @2× (8 ms LAN)' }
        ],
        codex: [
          { cls: 'rds-tl-prompt', text: 'tom@Mac-Studio ~/VCS/api (main) $ codex --profile work' },
          { cls: 'rds-tl-blue', text: '● Running UniFFI Swift & Kotlin parity check…' },
          { cls: 'rds-tl-green', text: '✓ 24/24 Duo Posture & KeyDeck tests passed (1.4s)' }
        ],
        pi: [
          { cls: 'rds-tl-prompt', text: 'tom@workbench ~/VCS/docs $ pi build --feed' },
          { cls: 'rds-tl-green', text: '✓ Published push-based feed delivery docs & changelog' }
        ]
      },
      terminalDraft: '',
      termKbdOpen: true,

      // Dictation state
      dictOpen: false,
      dictListening: true,
      dictLang: 'English',
      dictIdx: 0,

      // Feed Reels state
      feedIdx: 0,
      feedReplyDraft: '',
      feedPushedBanner: '',
      feedPosts: [
        {
          id: 'release-323',
          author: 'claude · reflex',
          authorId: 'claude',
          logo: 'assets/logos/claude.png',
          machine: 'Mac Studio · M3 Ultra',
          time: '2m ago',
          kicker: 'SHIPPED · v0.1.323',
          title: 'v0.1.323 Release & Fleet Rollout',
          body: 'Signed DMG notarized for macOS 26, Android Jetpack Compose APK published, and TestFlight wave 2 uploaded with 5-posture iPhone Duo hinge choreography.',
          metrics: ['0 warnings', '8 ms Tailnet', 'UniFFI v0.1.0'],
          unread: true,
          comments: [
            { who: 'claude · reflex', isAuthor: true, text: 'Appcast XML updated and verified against Sparkle EdDSA signature.' }
          ]
        },
        {
          id: 'perm-guard-113',
          author: 'agy · reflex',
          authorId: 'agy',
          logo: 'assets/logos/agy.png',
          machine: 'Mac Studio · M3 Ultra',
          time: '6m ago',
          kicker: 'PERMISSION GUARD · VERIFIED',
          title: 'AGY Permission Guard 113/113',
          body: 'Thin-Wall Intent Policy passed all 113 deterministic hard-never and intent-aligned cases. Force-pushes, protected rm -rf, and secret exfiltration stay hard-blocked in Rust.',
          metrics: ['113/113 PASS', 'gdp-wired proven', '410 ms avg'],
          unread: true,
          comments: [
            { who: 'agy · reflex', isAuthor: true, text: 'Hook latency held under 480 ms across Claude Code, agy, and pi.' }
          ]
        },
        {
          id: 'duo-uniffi',
          author: 'codex · api',
          authorId: 'codex',
          logo: 'assets/logos/codex.png',
          machine: "Tom's Mac mini · M4",
          time: '14m ago',
          kicker: 'MOBILE CORE · UNIFFI',
          title: 'iPhone Duo Live UniFFI PASS',
          body: 'Shared native reflex-client + reflex-wire core verified on iOS 27.3 iPhone Duo Simulator and Android Foldables with zero frame drops across 0° → 90° → 180° transitions.',
          metrics: ['60 fps', '14pt hinge safe', '0.0px drift'],
          unread: false,
          comments: []
        },
        {
          id: 'push-feed',
          author: 'pi · docs',
          authorId: 'pi',
          logo: 'assets/logos/pi.png',
          machine: 'workbench · Instabox',
          time: '29m ago',
          kicker: 'PROTOCOL · FEED v2',
          title: 'Push-Based Feed Delivery',
          body: 'Replying on any Feed card now pushes your message mid-turn straight into the authoring agent terminal over Reflex Link QUIC — no polling or session restarts.',
          metrics: ['Mid-turn push', 'QUIC v6', 'Instant sync'],
          unread: false,
          comments: []
        }
      ],

      // Remote Mac state
      activeMacWin: 'agy', // 'agy' | 'claude' | 'codex'
      clamFocus: 'editor', // 'editor' | 'terminal'
      clamTerminalAgent: 'agy', // 'agy' | 'claude' | 'codex'
      clamPadMode: false,
      clamScroll: 0,
      editorTitle: 'Duo Remote',
      editorExtraLine: '',

      remoteZoom: 1.0,
      zoomBarOpen: false,
      hudHidden: false,
      micLive: false,
      touchMode: false,
      remoteKbdOpen: false,
      remotePeekOpen: false,
      telemetryOpen: false,
      exposeActive: false,
      spotlightOpen: false,
      displayPresetIdx: 0,
      macCursor: { x: 46, y: 52 },

      coverScroll: 0,
      dragLock: false,
      coverCursor: { x: 52, y: 50 },
      proRemoteKbd: false,

      // KeyDeck modifiers
      fnActive: false,
      shiftActive: false,
      capsActive: false,
      modActive: { Control: false, Alt: false, Meta: false },
      lastLitKey: null,

      // Settings & Profiles state
      appTheme: 'dark', // 'dark' | 'light'
      leftHanded: false,
      hapticsEnabled: true,
      gateMode: 'intent', // 'off' | 'harmless' | 'intent'

      // Transient feedback
      toast: '',
      toastTimer: null
    };

    const DISPLAY_PRESETS = [
      'Balanced 1280×800 @2×',
      'More space 1440×900 @2×',
      'Solo Virtual Display (Mac dark)'
    ];

    const DESKTOPS = [
      { id: 'mac-studio', name: 'Mac Studio', spec: 'M3 Ultra · 8 ms LAN', os: 'macos', status: 'LIVE', caps: ['voxl 0.1.323', 'Reflex Mic', 'Tailscale'] },
      { id: 'mac-mini', name: "Tom's Mac mini", spec: 'M4 Pro · 11 ms LAN', os: 'macos', status: 'LIVE', caps: ['Xcode 27.3', 'Duo Sim', '60 fps'] },
      { id: 'workbench', name: 'workbench', spec: 'Instabox 16×32 · 24 ms', os: 'linux', status: 'READY', caps: ['X11 Desktop', 'Rust Core', 'Tailnet'] }
    ];

    /* ----------------------------------------------------------------------
       Build Floating Transparent Root + Top Bar + 3D Stage + Side Rail
       ---------------------------------------------------------------------- */
    container.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'rds-root';
    root.tabIndex = 0;
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Interactive 3D Reflex iPhone Duo and iPhone 18 Pro simulator');

    root.innerHTML =
      '<div class="rds-topbar">' +
        '<div class="rds-segmented" role="tablist" aria-label="Device model">' +
          '<button type="button" class="rds-seg-btn" data-device="duo" role="tab">' + IC.duo + '<span>iPhone Duo</span><span class="rds-seg-badge">3D</span></button>' +
          '<button type="button" class="rds-seg-btn" data-device="pro" role="tab">' + IC.pro + '<span>iPhone 18 Pro</span></button>' +
        '</div>' +
        '<button type="button" class="rds-tour-btn" data-action="toggle-tour"><i class="rds-tour-dot" aria-hidden="true"></i><span data-tour-label>Auto-tour</span></button>' +
        '<div class="rds-posture-pill" data-posture-label></div>' +
      '</div>' +
      '<div class="rds-stage-layout">' +
        '<div class="rds-stage-host">' +
          '<div class="rds-3d-viewport" data-3d-viewport></div>' +
        '</div>' +
        '<aside class="rds-hw-rail" data-hw-rail aria-label="Hardware and posture controls"></aside>' +
      '</div>' +
      '<div class="rds-micro-hint" data-micro-hint></div>';

    container.appendChild(root);

    const elStageHost = root.querySelector('.rds-stage-host');
    const elViewport3d = root.querySelector('[data-3d-viewport]');
    const elHwRail = root.querySelector('[data-hw-rail]');
    const elPostureLabel = root.querySelector('[data-posture-label]');
    const elTourBtn = root.querySelector('[data-action="toggle-tour"]');
    const elTourLabel = root.querySelector('[data-tour-label]');
    const elMicroHint = root.querySelector('[data-micro-hint]');

    // Create the dedicated interactive CSS3D screen surfaces (reused across renders!)
    function makeScreenSurface(cls) {
      const el = document.createElement('div');
      el.className = 'rds-css3d-screen ' + cls;
      el.innerHTML = '<div class="rds-screen-viewport" data-screen-content></div>';
      return el;
    }

    const screenEls = {
      cover: makeScreenSurface('is-cover'),
      flat: makeScreenSurface('is-flat'),
      clamTop: makeScreenSurface('is-clam-top'),
      clamBottom: makeScreenSurface('is-clam-bottom'),
      proPortrait: makeScreenSurface('is-pro-portrait'),
      proLandscape: makeScreenSurface('is-pro-landscape')
    };

    // Route pointerdowns inside screen surfaces safely without triggering OrbitControls
    Object.values(screenEls).forEach(function (el) {
      el.addEventListener('pointerdown', function (e) {
        e.stopPropagation();
      });
    });

    const stage3d = createThreeStage(elViewport3d, screenEls, function (orbited) {
      state.isOrbited = orbited;
      renderHardwareRail();
    });

    stage3d.setOnAngleTick(function (deg) {
      state.liveAngleDeg = deg;
      const angleEl = elHwRail.querySelector('[data-hw-angle]');
      if (angleEl) angleEl.textContent = deg + '°';
    });

    function getActiveMode() {
      if (state.device === 'pro') {
        return state.proLandscape ? 'pro-landscape' : 'pro-portrait';
      }
      return state.duoPosture;
    }

    function getActiveScreenEl() {
      const m = getActiveMode();
      if (m === 'duo-cover') return screenEls.cover;
      if (m === 'duo-unfolded') return screenEls.flat;
      if (m === 'duo-clamshell') return screenEls.clamTop;
      if (m === 'pro-landscape') return screenEls.proLandscape;
      return screenEls.proPortrait;
    }

    function getUnreadFeedCount() {
      return state.feedPosts.filter(function (p) { return p.unread; }).length;
    }

    function getAgentsList() {
      const agyStatus = state.peekStatus === 'pending' ? 'asking'
        : (state.peekStatus === 'done' ? 'done' : 'working');
      return [
        { id: 'agy', name: 'agy · reflex', title: 'Build 3D Duo stage & verify optics', meta: 'agy[tom] · reflex', status: agyStatus },
        { id: 'claude', name: 'claude · reflex', title: 'Meniscus KeyDeck & Remote Mac', meta: 'claude[tom] · reflex', status: 'working' },
        { id: 'codex', name: 'codex · api', title: 'UniFFI Swift & Kotlin test matrix', meta: 'codex[work] · api', status: 'working' },
        { id: 'pi', name: 'pi · docs', title: 'Push-based Feed delivery docs', meta: 'pi · docs', status: 'done' }
      ];
    }

    function showToast(msg) {
      state.toast = msg;
      if (state.toastTimer) clearTimeout(state.toastTimer);
      renderToastOnly();
      state.toastTimer = setTimeout(function () {
        state.toast = '';
        renderToastOnly();
      }, 2200);
    }

    function renderToastOnly() {
      root.querySelectorAll('.rds-toast').forEach(function (n) { n.remove(); });
      if (!state.toast) return;
      const host = getActiveScreenEl().querySelector('[data-screen-content]');
      if (!host) return;
      const t = document.createElement('div');
      t.className = 'rds-toast';
      t.textContent = state.toast;
      host.appendChild(t);
    }

    function canGoBack() {
      if (!state.appOpen) return false;
      return Boolean(state.showQrModal || state.activeDesktop || state.terminalPushed || state.history.length > 0);
    }

    function pushHistorySnapshot() {
      state.history.push({
        activeTab: state.activeTab,
        terminalPushed: state.terminalPushed,
        activeDesktop: state.activeDesktop
      });
      if (state.history.length > 16) state.history.shift();
    }

    /* ----------------------------------------------------------------------
       Outer Floating Controls & Side Hardware Rail
       ---------------------------------------------------------------------- */
    function renderTopBar() {
      root.querySelectorAll('.rds-seg-btn').forEach(function (btn) {
        const active = btn.getAttribute('data-device') === state.device;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });

      const mode = getActiveMode();
      const labels = {
        'duo-cover': '5.4″ Folded Cover · 0°',
        'duo-unfolded': '7.6″ Unfolded Flat · 180°',
        'duo-clamshell': '90° Clamshell · 3D Orbit',
        'pro-portrait': '6.3″ iPhone 18 Pro · Portrait',
        'pro-landscape': '6.3″ iPhone 18 Pro · Landscape'
      };
      elPostureLabel.textContent = labels[mode] || '';

      elTourBtn.classList.toggle('is-playing', state.tourRunning);
      elTourLabel.textContent = state.tourRunning ? 'Touring · Pause' : 'Auto-tour';
    }

    function renderHardwareRail() {
      const mode = getActiveMode();
      if (elStageHost) elStageHost.setAttribute('data-mode', mode);
      const isNarrow = (global.innerWidth || 1280) < 860 || !!(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);

      if (state.device === 'duo') {
        const isFolded = state.duoPosture === 'duo-cover';
        const isClam = state.duoPosture === 'duo-clamshell';
        const isUnfolded = state.duoPosture === 'duo-unfolded';
        const quickToggleLabel = isFolded ? 'Unfold Duo' : 'Fold Duo';
        const quickToggleTarget = isFolded ? 'duo-unfolded' : 'duo-cover';

        const thirdBtn = isNarrow
          ? '<button type="button" class="rds-hw-btn' + (state.isOrbited ? ' is-primary' : '') + '" data-action="cycle-3d-angle">' +
              IC.reset3d + '<span>' + (state.isOrbited ? 'Reset 3D' : 'Tilt 3D') + '</span>' +
            '</button>'
          : ((isClam || state.isOrbited)
            ? '<button type="button" class="rds-hw-btn' + (state.isOrbited ? ' is-primary' : '') + '" data-action="reset-3d">' +
                IC.reset3d + '<span>Reset 3D</span>' +
              '</button>'
            : '');

        elHwRail.innerHTML =
          '<div class="rds-hw-group">' +
            '<div class="rds-hw-label"><span>Hinge</span><span class="rds-hw-angle" data-hw-angle>' + state.liveAngleDeg + '°</span></div>' +
            '<button type="button" class="rds-hw-btn is-primary is-desktop-only" data-action="set-posture" data-posture="' + quickToggleTarget + '">' +
              (isFolded ? IC.unfolded : IC.folded) + '<span>' + quickToggleLabel + '</span>' +
            '</button>' +
            '<button type="button" class="rds-hw-btn' + (isFolded ? ' is-active' : '') + '" data-action="set-posture" data-posture="duo-cover">' +
              IC.folded + '<span>Folded</span><span class="rds-hw-sub">0°</span>' +
            '</button>' +
            '<button type="button" class="rds-hw-btn' + (isClam ? ' is-active' : '') + '" data-action="set-posture" data-posture="duo-clamshell">' +
              IC.clamshell + '<span>Clamshell</span><span class="rds-hw-sub">90°</span>' +
            '</button>' +
            '<button type="button" class="rds-hw-btn' + (isUnfolded ? ' is-active' : '') + '" data-action="set-posture" data-posture="duo-unfolded">' +
              IC.unfolded + '<span>Unfolded</span><span class="rds-hw-sub">180°</span>' +
            '</button>' +
          '</div>' +
          '<div class="rds-hw-sep"></div>' +
          '<div class="rds-hw-group">' +
            '<div class="rds-hw-label"><span>Hardware</span></div>' +
            '<button type="button" class="rds-hw-btn" data-action="hw-home"' + (state.appOpen ? '' : ' disabled') + '>' +
              IC.home + '<span>Home</span>' +
            '</button>' +
            '<button type="button" class="rds-hw-btn" data-action="hw-back"' + (canGoBack() ? '' : ' disabled') + '>' +
              IC.back + '<span>Back</span>' +
            '</button>' +
            thirdBtn +
          '</div>';
      } else {
        elHwRail.innerHTML =
          '<div class="rds-hw-group">' +
            '<div class="rds-hw-label"><span>Hardware</span></div>' +
            '<button type="button" class="rds-hw-btn" data-action="hw-home"' + (state.appOpen ? '' : ' disabled') + '>' +
              IC.home + '<span>Home</span>' +
            '</button>' +
            '<button type="button" class="rds-hw-btn" data-action="hw-back"' + (canGoBack() ? '' : ' disabled') + '>' +
              IC.back + '<span>Back</span>' +
            '</button>' +
            '<button type="button" class="rds-hw-btn' + (state.proLandscape ? ' is-active' : '') + '" data-action="toggle-rotate">' +
              IC.rotate + '<span>' + (state.proLandscape ? 'Portrait' : 'Rotate') + '</span>' +
            '</button>' +
            (state.isOrbited ? (
              '<button type="button" class="rds-hw-btn is-primary" data-action="reset-3d">' +
                IC.reset3d + '<span>Reset 3D</span>' +
              '</button>'
            ) : '') +
          '</div>';
      }

      // Micro-hint floating cleanly underneath
      let hint = '';
      if (mode === 'duo-clamshell') {
        hint = isNarrow
          ? '<span>Tap <strong>Tilt 3D</strong> to inspect angles · Type on KeyDeck or flip to <strong>Trackpad</strong></span>'
          : '<span><strong>Drag around the device</strong> to orbit in 3D · Click inside to type on KeyDeck, approve <strong>agy · reflex</strong>, or flip to <strong>Trackpad</strong></span>';
      } else if (!state.appOpen) {
        hint = '<span>Tap <strong>Reflex</strong> to launch inside the screen · Use the controls to <strong>Unfold</strong> or open <strong>90° Clamshell</strong></span>';
      } else if (state.activeDesktop) {
        hint = '<span>Streaming <strong>Mac Studio</strong> · Try <strong>2.5× Zoom</strong>, <strong>Mic</strong>, <strong>KeyDeck</strong>, click/drag the <strong>grabber</strong> to hide HUD, or fold to <strong>90° Clamshell</strong></span>';
      } else {
        hint = '<span>Free-roam live app · Explore <strong>Agents</strong>, <strong>Terminal</strong>, <strong>Feed</strong>, <strong>Desktops</strong> &amp; <strong>Settings</strong> · Press <strong>Home</strong> anytime</span>';
      }
      const replayBtn = state.peekStatus !== 'pending'
        ? '<button type="button" class="rds-reset-pill" data-action="reset-peek">↺ Replay Permission Prompt</button>'
        : '';
      elMicroHint.innerHTML = hint + replayBtn;
    }

    /* ----------------------------------------------------------------------
       Screen Renderers: iOS 27 Home Screen
       ---------------------------------------------------------------------- */
    function renderHomeHtml(variant) {
      const badgeHtml = state.peekStatus === 'pending'
        ? '<span class="rds-app-badge" aria-label="1 agent waiting">1</span>'
        : '';
      const reflexImg = '<span class="rds-app-icon-clip"><img class="rds-app-icon-img" src="' + assetUrl('assets/icon-512.png') + '" alt="Reflex"></span>';

      if (variant === 'duo-cover' || variant === 'duo-unfolded') {
        const duoApps = [
          { name: 'Calendar', bg: 'linear-gradient(180deg,#ffffff,#f0f2f7)', glyph: renderIosIconArt('calendar') },
          { name: 'Photos', bg: 'linear-gradient(180deg,#ffffff,#f3f5fa)', glyph: renderIosIconArt('photos') },
          { name: 'Maps', bg: '#edf2eb', glyph: renderIosIconArt('maps'), flush: true },
          { name: 'Reflex', isReflex: true },
          { name: 'Health', bg: 'linear-gradient(180deg,#ffffff,#f2f3f7)', glyph: renderIosIconArt('health'), flush: true },
          { name: 'Wallet', bg: 'linear-gradient(160deg,#24262c,#111216)', glyph: renderIosIconArt('wallet') },
          { name: 'Siri', bg: 'linear-gradient(180deg,#ffffff,#eef0f6)', glyph: renderIosIconArt('siri') },
          { name: 'Settings', bg: 'linear-gradient(160deg,#8d929c,#5d626d)', glyph: renderIosIconArt('settings') }
        ];

        const gridHtml = duoApps.map(function (a) {
          if (a.isReflex) {
            return '<button type="button" class="rds-app-tile is-reflex-tile" data-action="launch-reflex" aria-label="Open Reflex">' +
              '<span class="rds-app-icon is-reflex" data-reflex-icon>' + reflexImg + badgeHtml + '</span>' +
              '<span class="rds-app-label" style="font-weight:600">Reflex</span>' +
            '</button>';
          }
          return '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="' + a.name + '">' +
            '<span class="rds-app-icon" style="background:' + a.bg + (a.flush ? ';overflow:hidden' : '') + '">' + a.glyph + '</span>' +
            '<span class="rds-app-label">' + a.name + '</span>' +
          '</button>';
        }).join('');

        return (
          '<div class="rds-duo-home' + (variant === 'duo-unfolded' ? ' is-unfolded-home' : '') + '">' +
            '<div class="rds-duo-wallpaper" aria-hidden="true">' + IC.duoWallpaper + '</div>' +
            '<div class="rds-duo-grid-zone">' +
              '<div class="rds-duo-widgets">' +
                '<div class="rds-duo-widget-col">' +
                  '<button type="button" class="rds-duo-widget-card is-reflex-widget" data-action="launch-reflex" aria-label="Open Reflex from widget">' +
                    '<div>' +
                      '<div class="rds-rw-top">' +
                        '<span class="rds-rw-brand"><img src="' + assetUrl('assets/icon-512.png') + '" alt="">Reflex</span>' +
                        '<span class="rds-bead ' + (state.peekStatus === 'pending' ? 'is-asking' : 'is-working') + '" style="width:7px;height:7px"></span>' +
                      '</div>' +
                      '<div class="rds-rw-count">' + (state.peekStatus === 'pending' ? '1 Asking' : '4 Live') + '</div>' +
                      '<div class="rds-rw-sub">Mac Studio · 8 ms</div>' +
                    '</div>' +
                    '<div class="rds-rw-rows">' +
                      '<div class="rds-rw-row"><span class="rds-bead ' + (state.peekStatus === 'pending' ? 'is-asking' : 'is-done') + '"></span>agy · ' + (state.peekStatus === 'pending' ? 'needs you' : 'ready') + '</div>' +
                      '<div class="rds-rw-row"><span class="rds-bead is-working"></span>claude · working</div>' +
                    '</div>' +
                  '</button>' +
                  '<span class="rds-app-label">Reflex</span>' +
                '</div>' +
                '<div class="rds-duo-widget-col">' +
                  '<div class="rds-duo-widget-card">' +
                    '<div><div class="rds-cal-day">TUESDAY</div><div class="rds-cal-num">22</div></div>' +
                    '<div class="rds-cal-empty">No Events Today</div>' +
                  '</div>' +
                  '<span class="rds-app-label">Calendar</span>' +
                '</div>' +
              '</div>' +
              '<div class="rds-duo-icon-grid">' + gridHtml + '</div>' +
              '<div class="rds-duo-page-dots" aria-hidden="true"><i class="is-active"></i><i></i></div>' +
            '</div>' +
            '<div class="rds-duo-status-float">' +
              '<div class="rds-duo-status-time">09:41</div>' +
              statusRingSvg('rds-duo-status-ring') +
            '</div>' +
            '<aside class="rds-duo-vdock" aria-label="iPhone Duo vertical Liquid Glass dock">' +
              '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="Safari"><span class="rds-app-icon" style="background:#ffffff">' + renderIosIconArt('safari') + '</span></button>' +
              '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="Messages"><span class="rds-app-icon" style="background:linear-gradient(160deg,#5df074,#22c55e)">' + renderIosIconArt('messages') + '</span></button>' +
            '</aside>' +
            '<button type="button" class="rds-duo-search-orb" data-action="toast" data-msg="Spotlight · Tap Reflex to launch" aria-label="Search">' + IC.searchOrb + '</button>' +
          '</div>'
        );
      }

      // iPhone 18 Pro Home Screen
      const proApps = [
        { name: 'Calendar', bg: 'linear-gradient(180deg,#ffffff,#f0f2f7)', glyph: renderIosIconArt('calendar') },
        { name: 'Photos', bg: 'linear-gradient(180deg,#ffffff,#f3f5fa)', glyph: renderIosIconArt('photos') },
        { name: 'Maps', bg: '#edf2eb', glyph: renderIosIconArt('maps'), flush: true },
        { name: 'Health', bg: 'linear-gradient(180deg,#ffffff,#f2f3f7)', glyph: renderIosIconArt('health'), flush: true },
        { name: 'Wallet', bg: 'linear-gradient(160deg,#24262c,#111216)', glyph: renderIosIconArt('wallet') },
        { name: 'Siri', bg: 'linear-gradient(180deg,#ffffff,#eef0f6)', glyph: renderIosIconArt('siri') },
        { name: 'Settings', bg: 'linear-gradient(160deg,#8d929c,#5d626d)', glyph: renderIosIconArt('settings') },
        { name: 'Reflex', isReflex: true }
      ];
      const proGrid = proApps.map(function (a) {
        if (a.isReflex) {
          return '<button type="button" class="rds-app-tile is-reflex-tile" data-action="launch-reflex" aria-label="Open Reflex">' +
            '<span class="rds-app-icon is-reflex" data-reflex-icon>' + reflexImg + badgeHtml + '</span>' +
            '<span class="rds-app-label" style="font-weight:700">Reflex</span>' +
          '</button>';
        }
        return '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="' + a.name + '">' +
          '<span class="rds-app-icon" style="background:' + a.bg + (a.flush ? ';overflow:hidden' : '') + '">' + a.glyph + '</span>' +
          '<span class="rds-app-label">' + a.name + '</span>' +
        '</button>';
      }).join('');

      return (
        '<div class="rds-duo-home">' +
          '<div class="rds-duo-wallpaper" aria-hidden="true">' + IC.duoWallpaper + '</div>' +
          '<div class="rds-dynamic-island" aria-hidden="true"><i class="rds-island-lens"></i><i class="rds-island-dot' + (state.peekStatus === 'pending' ? ' is-amber' : '') + '"></i></div>' +
          '<div class="rds-home-main">' +
            '<div>' +
              '<div class="rds-ios-status is-on-dark"><span>09:41</span><span class="rds-ios-status-right">5G · 94%</span></div>' +
              '<div class="rds-home-widget-row">' +
                '<button type="button" class="rds-glass-widget" data-action="launch-reflex">' +
                  '<div class="rds-widget-kicker"><span class="rds-bead ' + (state.peekStatus === 'pending' ? 'is-asking' : 'is-working') + '"></span>Reflex</div>' +
                  '<div class="rds-widget-big">' + (state.peekStatus === 'pending' ? '1 Asking' : '4 Live') + '</div>' +
                  '<div class="rds-widget-sub">Mac Studio · 8 ms</div>' +
                '</button>' +
                '<div class="rds-glass-widget" style="background:rgba(16,17,22,0.86)">' +
                  '<div class="rds-cal-day">TUESDAY</div>' +
                  '<div class="rds-cal-num" style="font-size:23px">22</div>' +
                  '<div class="rds-widget-sub" style="color:rgba(255,255,255,0.48)">No Events Today</div>' +
                '</div>' +
              '</div>' +
              '<div class="rds-app-grid">' + proGrid + '</div>' +
            '</div>' +
            '<div class="rds-ios-dock">' +
              '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="Safari"><span class="rds-app-icon" style="background:#ffffff">' + renderIosIconArt('safari') + '</span></button>' +
              '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="Messages"><span class="rds-app-icon" style="background:linear-gradient(160deg,#5df074,#22c55e)">' + renderIosIconArt('messages') + '</span></button>' +
              '<button type="button" class="rds-app-tile" data-action="launch-reflex"><span class="rds-app-icon is-reflex">' + reflexImg + '</span></button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       Shared App Components: Peek Card, KeyDeck, Tab Bars
       ---------------------------------------------------------------------- */
    function renderPeekCardHtml(compact) {
      if (state.peekStatus !== 'pending') {
        const msg = state.peekStatus === 'denied'
          ? 'agy · reflex denied · waiting for steer'
          : (state.peekStatus === 'done'
            ? 'agy · reflex approved · 24/24 Duo tests PASS'
            : 'agy · reflex approved · running ovnfs land…');
        return '<div class="rds-peek-resolved">' +
          '<span style="display:inline-flex;align-items:center;gap:6px"><span class="rds-bead ' + (state.peekStatus === 'done' ? 'is-done' : 'is-working') + '"></span>' + msg + '</span>' +
        '</div>';
      }
      return (
        '<div class="rds-peek-card" data-peek-card>' +
          '<div class="rds-peek-top">' +
            '<span class="rds-peek-who"><span class="rds-bead is-asking"></span>agy · reflex</span>' +
            (compact ? '<button type="button" data-action="close-remote-peek" style="opacity:.7">✕</button>' : '<span style="opacity:.65;font-size:9.5px">Permission Guard</span>') +
          '</div>' +
          '<div class="rds-peek-q">Allow ovnfs land on wave4-duo-sim-3d?</div>' +
          '<div class="rds-peek-cmd">ovnfs land wave4-duo-sim-3d &amp;&amp; git log -n 2 --oneline</div>' +
          '<div class="rds-peek-actions">' +
            '<button type="button" class="rds-peek-btn" data-action="peek-decision" data-decision="once"><span class="rds-peek-btn-l"><span class="rds-peek-num">1</span>Allow once</span><span>↗</span></button>' +
            '<button type="button" class="rds-peek-btn" data-action="peek-decision" data-decision="session"><span class="rds-peek-btn-l"><span class="rds-peek-num">2</span>Allow for session</span><span>↗</span></button>' +
            '<button type="button" class="rds-peek-btn" data-action="peek-decision" data-decision="deny"><span class="rds-peek-btn-l"><span class="rds-peek-num">3</span>Deny</span><span>✕</span></button>' +
          '</div>' +
        '</div>'
      );
    }

    function renderBottomTabBar() {
      const asking = state.peekStatus === 'pending' ? 1 : 0;
      const unread = getUnreadFeedCount();
      const tabs = [
        { id: 'agents', label: 'Agents', icon: IC.agents, badge: asking, cls: '' },
        { id: 'terminal', label: 'Term', icon: IC.term, badge: 0, cls: '' },
        { id: 'feed', label: 'Feed', icon: IC.feed, badge: unread, cls: 'is-blue' },
        { id: 'desktops', label: 'Macs', icon: IC.display, badge: 0, cls: '' },
        { id: 'settings', label: 'Settings', icon: IC.gear, badge: 0, cls: '' }
      ];
      return (
        '<div class="rds-tab-bar-wrap">' +
          '<div class="rds-tab-capsule" role="tablist">' +
            tabs.map(function (t) {
              const act = state.activeTab === t.id ? ' is-active' : '';
              const dot = t.badge > 0 ? '<span class="rds-tab-dot ' + t.cls + '">' + t.badge + '</span>' : '';
              return '<button type="button" class="rds-tab-btn' + act + '" data-action="select-tab" data-tab="' + t.id + '">' +
                t.icon + '<span>' + t.label + '</span>' + dot +
              '</button>';
            }).join('') +
          '</div>' +
        '</div>'
      );
    }

    function renderMiniTabBar() {
      const asking = state.peekStatus === 'pending';
      const unread = getUnreadFeedCount() > 0;
      const tabs = [
        { id: 'agents', title: 'Agents', icon: IC.agents, dot: asking ? '' : null },
        { id: 'terminal', title: 'Terminal', icon: IC.term, dot: null },
        { id: 'feed', title: 'Feed', icon: IC.feed, dot: unread ? 'is-blue' : null },
        { id: 'desktops', title: 'Desktops', icon: IC.display, dot: null },
        { id: 'settings', title: 'Settings', icon: IC.gear, dot: null }
      ];
      return (
        '<div class="rds-mini-tabs" role="tablist">' +
          tabs.map(function (t) {
            const act = state.activeTab === t.id ? ' is-active' : '';
            const dot = t.dot !== null ? '<i class="rds-mini-tab-dot ' + t.dot + '"></i>' : '';
            return '<button type="button" class="rds-mini-tab' + act + '" data-action="select-tab" data-tab="' + t.id + '" title="' + t.title + '">' + t.icon + dot + '</button>';
          }).join('') +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       TAB 1: AGENTS SCREEN
       ---------------------------------------------------------------------- */
    function renderAgentsTabHtml(isDual) {
      const agents = getAgentsList();
      const askingCount = agents.filter(function (a) { return a.status === 'asking'; }).length;
      const filtered = agents.filter(function (a) {
        if (state.agentFilter === 'all') return true;
        return a.status === state.agentFilter;
      });

      const rowsHtml = filtered.map(function (a) {
        const bead = a.status === 'asking' ? 'is-asking' : (a.status === 'done' ? 'is-done' : 'is-working');
        const metaCls = a.status === 'asking' ? ' is-amber' : (a.status === 'done' ? ' is-green' : '');
        const sel = a.id === state.activeAgent ? ' is-selected' : '';
        return '<button type="button" class="rds-agent-card' + sel + '" data-action="select-agent" data-agent="' + a.id + '">' +
          '<span class="rds-bead ' + bead + '"></span>' +
          '<span class="rds-agent-info">' +
            '<div class="rds-agent-name">' + escapeHtml(a.name) + ' · ' + escapeHtml(a.title) + '</div>' +
            '<div class="rds-agent-meta' + metaCls + '">' + escapeHtml(a.meta) + '</div>' +
          '</span>' +
          '<span style="opacity:.45;font-family:var(--rds-mono);font-size:10.5px">&gt;_</span>' +
        '</button>';
      }).join('');

      return (
        '<div class="rds-pane-col">' +
          '<div class="rds-rail-head">' +
            '<div><div class="rds-rail-title">Agents</div><div class="rds-rail-sub"><i class="rds-dot-live"></i>Mac Studio · 8 ms LAN</div></div>' +
            '<button type="button" class="rds-ask-pill" data-action="focus-ask">' + IC.spark + '<span>Ask</span></button>' +
          '</div>' +
          '<div class="rds-filters">' +
            '<button type="button" class="rds-filter-chip' + (state.agentFilter === 'all' ? ' is-active' : '') + '" data-action="filter-agents" data-filter="all">All (' + agents.length + ')</button>' +
            '<button type="button" class="rds-filter-chip' + (state.agentFilter === 'asking' ? ' is-active' : '') + '" data-action="filter-agents" data-filter="asking">Asking (' + askingCount + ')</button>' +
            '<button type="button" class="rds-filter-chip' + (state.agentFilter === 'working' ? ' is-active' : '') + '" data-action="filter-agents" data-filter="working">Working</button>' +
            '<button type="button" class="rds-filter-chip' + (state.agentFilter === 'done' ? ' is-active' : '') + '" data-action="filter-agents" data-filter="done">Done</button>' +
          '</div>' +
          '<div class="rds-scroll-list">' +
            (state.peekStatus === 'pending' ? '<div class="rds-sec-label is-amber">Needs your input</div>' : '') +
            renderPeekCardHtml(false) +
            '<div class="rds-sec-label">Live Sessions</div>' +
            (rowsHtml || '<div style="font-size:11px;opacity:.55;padding:8px 4px">No agents match this filter.</div>') +
          '</div>' +
          '<form class="rds-ask-bar" data-form="ask-agent">' +
            '<input type="text" data-input="ask" value="' + escapeHtml(state.askDraft) + '" placeholder="Ask or prompt ' + escapeHtml(state.activeAgent) + '…">' +
            '<button type="submit" class="rds-ask-send">Send</button>' +
          '</form>' +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       TAB 2: TERMINAL + KEYDECK + LIVE DICTATION
       ---------------------------------------------------------------------- */
    function renderKeyDeckHtml(mode) {
      const isPortrait = mode === 'portrait' || mode === 'dictation';
      const isDict = mode === 'dictation';
      const shifted = state.shiftActive || state.capsActive;

      if (isPortrait) {
        const rowsHtml = PORTRAIT_ROWS.map(function (row) {
          return '<div class="rds-key-row">' + row.map(function (k) {
            const cls = ['rds-key'];
            if (k.mod) cls.push('is-mod');
            if ((k.id === 'Shift' && state.shiftActive) || state.modActive[k.id]) cls.push('is-latched');
            if (k.id === 'CapsLock' && state.capsActive) cls.push('is-locked');
            if (state.lastLitKey === k.id) cls.push('is-pressed');
            let inner = '';
            if (k.p) inner = '<span class="rds-k-pri">' + escapeHtml(k.p) + '</span><span class="rds-k-sub">' + escapeHtml(k.s) + '</span>';
            else if (k.a) inner = '<span class="rds-k-alpha">' + (shifted ? k.a.toUpperCase() : k.a) + '</span>';
            else if (k.sym) inner = '<span class="rds-k-sym">' + k.sym + '</span>';
            else inner = '<span class="rds-k-word">' + escapeHtml(k.w) + '</span>';
            return '<button type="button" class="' + cls.join(' ') + '" style="--u:' + (k.u || 1) + '" data-key="' + escapeHtml(k.id) + '">' + inner + '</button>';
          }).join('') + '</div>';
        }).join('');

        return (
          '<div class="rds-deck-shell">' +
            '<div class="rds-deck-strip">' +
              '<div class="rds-deck-strip-left">' +
                '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="git status">git status</button>' +
                '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="tests">tests</button>' +
              '</div>' +
              '<div class="rds-deck-strip-right">' +
                (isDict ? (
                  '<div class="rds-commit-capsule">' +
                    '<button type="button" class="rds-commit-icon" data-action="dict-cancel" title="Cancel">' + IC.close + '</button>' +
                    '<button type="button" class="rds-commit-icon" data-action="dict-submit" title="Commit &amp; Send">' + IC.ret + '</button>' +
                    '<button type="button" class="rds-commit-check" data-action="dict-commit" title="Commit">' + IC.check + '</button>' +
                  '</div>'
                ) : (
                  '<button type="button" class="rds-strip-mic" data-action="toggle-dictation" title="Live Dictation">' + IC.mic + '</button>'
                )) +
              '</div>' +
            '</div>' +
            '<div class="rds-keywell' + (shifted ? ' is-shifted' : '') + '">' + rowsHtml + '</div>' +
          '</div>'
        );
      }

      // 6-Row Clamshell / Overlay KeyDeck
      const fnRowHtml = '<div class="rds-key-row is-fn-row">' + CLAMSHELL_FN_KEYS.map(function (k) {
        const cls = ['rds-key', 'is-fn'];
        if (k.mod) cls.push('is-mod');
        if (state.lastLitKey === k.id) cls.push('is-pressed');
        const inner = state.fnActive || !k.icon
          ? '<span class="rds-k-word">' + k.fnLabel + '</span>'
          : k.icon;
        return '<button type="button" class="' + cls.join(' ') + '" style="--u:' + (k.u || 1) + '" data-key="' + k.id + '">' + inner + '</button>';
      }).join('') + '</div>';

      const mainRowsHtml = CLAMSHELL_ROWS.map(function (row) {
        return '<div class="rds-key-row">' + row.map(function (k) {
          const cls = ['rds-key'];
          if (k.mod) cls.push('is-mod');
          if ((k.id === 'Shift' || k.id === 'ShiftR') && state.shiftActive) cls.push('is-latched');
          if (k.id === 'CapsLock' && state.capsActive) cls.push('is-locked');
          if (state.lastLitKey === k.id) cls.push('is-pressed');
          let inner = '';
          if (k.p) inner = '<span class="rds-k-pri">' + escapeHtml(k.p) + '</span><span class="rds-k-sub">' + escapeHtml(k.s) + '</span>';
          else if (k.a) inner = '<span class="rds-k-alpha">' + k.a + '</span>';
          else if (k.sym) inner = '<span class="rds-k-sym">' + k.sym + '</span>';
          else inner = '<span class="rds-k-word">' + escapeHtml(k.w) + '</span>';
          return '<button type="button" class="' + cls.join(' ') + '" style="--u:' + (k.u || 1) + '" data-key="' + escapeHtml(k.id) + '">' + inner + '</button>';
        }).join('') + '</div>';
      }).join('');

      const bottomRowHtml =
        '<div class="rds-key-row">' +
          '<button type="button" class="rds-key is-mod' + (state.fnActive ? ' is-latched' : '') + '" style="--u:1" data-key="Fn">' + IC.globe + '</button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Control ? ' is-latched' : '') + '" style="--u:1" data-key="Control"><span class="rds-k-sym">^</span></button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Alt ? ' is-latched' : '') + '" style="--u:1" data-key="Alt"><span class="rds-k-sym">⌥</span></button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Meta ? ' is-latched' : '') + '" style="--u:1.25" data-key="Meta"><span class="rds-k-sym">⌘</span></button>' +
          '<button type="button" class="rds-key' + (state.lastLitKey === ' ' ? ' is-pressed' : '') + '" style="--u:5.05" data-key=" "></button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Meta ? ' is-latched' : '') + '" style="--u:1.25" data-key="Meta"><span class="rds-k-sym">⌘</span></button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Alt ? ' is-latched' : '') + '" style="--u:1" data-key="Alt"><span class="rds-k-sym">⌥</span></button>' +
          '<div class="rds-arrow-cluster">' +
            '<div class="rds-arrow-side"><button type="button" class="rds-key is-mod rds-arrow-half" data-key="ArrowLeft">←</button></div>' +
            '<div class="rds-arrow-mid">' +
              '<button type="button" class="rds-key is-mod rds-arrow-half" data-key="ArrowUp">↑</button>' +
              '<button type="button" class="rds-key is-mod rds-arrow-half" data-key="ArrowDown">↓</button>' +
            '</div>' +
            '<div class="rds-arrow-side"><button type="button" class="rds-key is-mod rds-arrow-half" data-key="ArrowRight">→</button></div>' +
          '</div>' +
        '</div>';

      const pinnedApps = [
        { id: 'vscode', label: 'VS Code', icon: '<span style="color:#60a5fa;font-weight:800">{ }</span>', act: state.clamFocus === 'editor' },
        { id: 'agy', label: 'agy', icon: '<img src="' + assetUrl('assets/logos/agy.png') + '" alt="">', act: state.clamFocus === 'terminal' && state.clamTerminalAgent === 'agy' },
        { id: 'claude', label: 'Claude', icon: '<img src="' + assetUrl('assets/logos/claude.png') + '" alt="">', act: state.clamFocus === 'terminal' && state.clamTerminalAgent === 'claude' },
        { id: 'codex', label: 'Codex', icon: '<img src="' + assetUrl('assets/logos/codex.png') + '" alt="">', act: state.clamFocus === 'terminal' && state.clamTerminalAgent === 'codex' }
      ];

      const isTermOverlay = mode === 'term-overlay';
      const stripLeft = isTermOverlay
        ? '<button type="button" class="rds-lang-pill" data-action="toggle-fn"><span>' + (state.fnActive ? 'FN' : 'EN') + '</span>' + IC.chevDown + '</button>' +
          '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="git status">git status</button>' +
          '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="tests">tests</button>' +
          '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="ls">ls</button>'
        : '<button type="button" class="rds-lang-pill" data-action="toggle-fn"><span>' + (state.fnActive ? 'FN' : 'EN') + '</span>' + IC.chevDown + '</button>' +
          pinnedApps.map(function (p) {
            return '<button type="button" class="rds-pinned-app' + (p.act ? ' is-active' : '') + '" data-action="clam-pin" data-pin="' + p.id + '" title="' + p.label + '">' + p.icon + '<span>' + p.label + '</span></button>';
          }).join('');

      return (
        '<div class="rds-deck-shell">' +
          '<div class="rds-deck-strip">' +
            '<div class="rds-deck-strip-left">' + stripLeft + '</div>' +
            '<span class="rds-strip-grabber" aria-hidden="true"></span>' +
            '<div class="rds-deck-strip-right">' +
              (mode === 'clamshell'
                ? '<button type="button" class="rds-deck-mode-pill" data-action="toggle-clam-pad" title="Flip to Dedicated Trackpad">' + IC.pad + '<span>Trackpad</span></button>'
                : '') +
              '<button type="button" class="rds-strip-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="' + (isTermOverlay ? 'toggle-dictation' : 'toggle-mic') + '" title="' + (isTermOverlay ? 'Live Dictation' : 'Toggle Reflex Mac Microphone') + '">' + IC.mic + '</button>' +
              '<button type="button" class="rds-strip-icon-btn" data-key="Enter" title="Return">' + IC.ret + '</button>' +
              ((mode === 'overlay' || isTermOverlay)
                ? '<button type="button" class="rds-strip-icon-btn" data-action="' + (isTermOverlay ? 'toggle-term-kbd' : 'toggle-remote-kbd') + '" title="Close KeyDeck">' + IC.close + '</button>'
                : '') +
            '</div>' +
          '</div>' +
          '<div class="rds-keywell' + (shifted ? ' is-shifted' : '') + '">' +
            fnRowHtml + mainRowsHtml + bottomRowHtml +
          '</div>' +
        '</div>'
      );
    }

    function renderTerminalTabHtml(compactMode) {
      const agents = getAgentsList();
      const cur = agents.find(function (a) { return a.id === state.activeAgent; }) || agents[0];
      const beadCls = cur.status === 'asking' ? 'is-asking' : (cur.status === 'done' ? 'is-done' : 'is-working');
      const lines = state.terminalLog[state.activeAgent] || state.terminalLog.agy;

      const switcherHtml = agents.map(function (a) {
        const b = a.status === 'asking' ? 'is-asking' : (a.status === 'done' ? 'is-done' : 'is-working');
        const act = a.id === state.activeAgent ? ' is-active' : '';
        return '<button type="button" class="rds-term-pill' + act + '" data-action="switch-term-agent" data-agent="' + a.id + '"><span class="rds-bead ' + b + '" style="width:6px;height:6px"></span>' + escapeHtml(a.name) + '</button>';
      }).join('');

      const phrases = DICTATION_PHRASES[state.dictLang] || DICTATION_PHRASES.English;
      const curPhrase = phrases[state.dictIdx % phrases.length];
      const dictHtml = state.dictOpen
        ? '<div class="rds-dictation-area">' +
            '<div class="rds-dict-pill">' +
              '<span class="rds-wave" style="color:#8cb6ff"><i></i><i></i><i></i><i></i></span>' +
              '<button type="button" class="rds-dict-text" data-action="dict-next-phrase" title="Tap to cycle spoken phrase">' + escapeHtml(curPhrase) + '</button>' +
              '<button type="button" class="rds-dict-lang" data-action="dict-lang">' + state.dictLang + '</button>' +
            '</div>' +
          '</div>'
        : '';

      return (
        '<div class="rds-term-pane">' +
          '<div class="rds-term-header">' +
            '<div class="rds-term-title-wrap">' +
              (state.terminalPushed && compactMode
                ? '<button type="button" class="rds-term-chip" data-action="hw-back">' + IC.chevLeft + '<span>Agents</span></button>'
                : '') +
              '<span class="rds-bead ' + beadCls + '"></span>' +
              '<div style="min-width:0"><div class="rds-term-title">' + escapeHtml(cur.name) + '</div><div class="rds-term-sub">' + escapeHtml(cur.meta) + ' · ~/VCS/reflex</div></div>' +
            '</div>' +
            '<div style="display:inline-flex;gap:5px;flex-shrink:0">' +
              '<button type="button" class="rds-term-chip' + (state.dictOpen ? ' is-active' : '') + '" data-action="toggle-dictation" title="Live Dictation">' + IC.mic + '</button>' +
              '<button type="button" class="rds-term-chip' + (state.termKbdOpen ? ' is-active' : '') + '" data-action="toggle-term-kbd" title="Toggle KeyDeck">' + IC.kbd + '</button>' +
            '</div>' +
          '</div>' +
          '<div class="rds-term-switcher">' + switcherHtml + '</div>' +
          '<div class="rds-term-body" data-term-body>' +
            lines.map(function (l) {
              return '<div class="rds-tl-line ' + l.cls + '">' + escapeHtml(l.text) + '</div>';
            }).join('') +
            '<div class="rds-tl-line"><span class="rds-tl-prompt">&gt; </span><span data-term-draft>' + escapeHtml(state.terminalDraft) + '</span><span class="rds-cursor"></span></div>' +
          '</div>' +
          dictHtml +
          (state.termKbdOpen
            ? '<div style="height:' + (compactMode ? '216px' : '228px') + ';flex-shrink:0;padding:4px 6px 6px;background:#0d0f17">' + renderKeyDeckHtml(state.dictOpen ? 'dictation' : (compactMode ? 'portrait' : 'term-overlay')) + '</div>'
            : '<div class="rds-term-quickbar">' +
                '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="help">help</button>' +
                '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="git status">git status</button>' +
                '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="tests">tests</button>' +
                '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="ls">ls</button>' +
                '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="clear">clear</button>' +
              '</div>') +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       TAB 3: FEED REELS SCREEN
       ---------------------------------------------------------------------- */
    function renderFeedTabHtml() {
      const idx = Math.max(0, Math.min(state.feedPosts.length - 1, state.feedIdx));
      const post = state.feedPosts[idx];
      post.unread = false; // Viewing card marks it read!

      const segs = state.feedPosts.map(function (p, i) {
        const cls = i === idx ? ' is-active' : (i < idx ? ' is-seen' : '');
        return '<button type="button" class="rds-stories-seg' + cls + '" data-action="feed-goto" data-idx="' + i + '" aria-label="Feed card ' + (i + 1) + '"><i></i></button>';
      }).join('');

      const commentsHtml = post.comments.map(function (c) {
        return '<div class="rds-reel-comment">' +
          '<div class="rds-reel-comment-head">' +
            '<span>' + escapeHtml(c.who) + '</span>' +
            (c.isAuthor ? '<span class="rds-author-pill">Author</span>' : '') +
          '</div>' +
          '<div>' + escapeHtml(c.text) + '</div>' +
        '</div>';
      }).join('');

      return (
        '<div class="rds-feed-screen">' +
          '<div class="rds-feed-top">' +
            '<span class="rds-feed-badge">' + IC.feed + '<span>For You</span></span>' +
            '<div class="rds-feed-nav">' +
              '<button type="button" class="rds-feed-step" data-action="feed-step" data-delta="-1"' + (idx === 0 ? ' disabled' : '') + ' aria-label="Previous card">' + IC.chevUp + '</button>' +
              '<span class="rds-feed-count">' + (idx + 1) + ' / ' + state.feedPosts.length + '</span>' +
              '<button type="button" class="rds-feed-step" data-action="feed-step" data-delta="1"' + (idx === state.feedPosts.length - 1 ? ' disabled' : '') + ' aria-label="Next card">' + IC.chevDown + '</button>' +
            '</div>' +
          '</div>' +
          '<div class="rds-stories-bar">' + segs + '</div>' +
          '<div class="rds-reel-card">' +
            '<div class="rds-reel-author">' +
              '<img src="' + assetUrl(post.logo) + '" alt="">' +
              '<div><div class="rds-reel-author-name">' + escapeHtml(post.author) + '</div><div class="rds-reel-author-meta">' + escapeHtml(post.machine) + ' · ' + post.time + '</div></div>' +
              '<button type="button" class="rds-reel-term-btn" data-action="select-agent" data-agent="' + post.authorId + '">' + IC.term + '<span>Terminal</span></button>' +
            '</div>' +
            '<div class="rds-reel-hero">' +
              '<div class="rds-reel-kicker">' + escapeHtml(post.kicker) + '</div>' +
              '<div class="rds-reel-title">' + escapeHtml(post.title) + '</div>' +
              '<div class="rds-reel-body">' + escapeHtml(post.body) + '</div>' +
              '<div class="rds-reel-metrics">' + post.metrics.map(function (m) {
                return '<span class="rds-reel-stat">' + escapeHtml(m) + '</span>';
              }).join('') + '</div>' +
            '</div>' +
            (state.feedPushedBanner ? '<div class="rds-pushed-badge">' + IC.check + '<span>' + escapeHtml(state.feedPushedBanner) + '</span></div>' : '') +
            '<div class="rds-reel-comments">' +
              '<div class="rds-sec-label">Thread (' + post.comments.length + ')</div>' +
              (commentsHtml || '<div style="font-size:10.5px;opacity:.55">No comments yet — reply to push directly mid-turn.</div>') +
            '</div>' +
          '</div>' +
          '<form class="rds-ask-bar" data-form="feed-reply">' +
            '<input type="text" data-input="feed-reply" value="' + escapeHtml(state.feedReplyDraft) + '" placeholder="Reply mid-turn to ' + escapeHtml(post.author) + '…">' +
            '<button type="submit" class="rds-ask-send">Push</button>' +
          '</form>' +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       TAB 4: DESKTOPS PICKER SCREEN
       ---------------------------------------------------------------------- */
    function renderDesktopsTabHtml() {
      const cardsHtml = DESKTOPS.map(function (d) {
        const isLin = d.os === 'linux';
        return (
          '<div class="rds-desktop-card">' +
            '<div class="rds-desktop-top">' +
              '<span class="rds-desktop-icon' + (isLin ? ' is-linux' : '') + '">' + (isLin ? IC.server : IC.display) + '</span>' +
              '<div style="min-width:0">' +
                '<div class="rds-desktop-name"><span>' + escapeHtml(d.name) + '</span><span class="rds-live-tag">' + d.status + '</span></div>' +
                '<div class="rds-desktop-sub">' + escapeHtml(d.spec) + '</div>' +
              '</div>' +
              '<button type="button" class="rds-connect-btn" data-action="connect-desktop" data-desktop="' + d.id + '">Connect</button>' +
            '</div>' +
            '<div class="rds-desktop-caps">' + d.caps.map(function (c) { return '<span>• ' + escapeHtml(c) + '</span>'; }).join('') + '</div>' +
          '</div>'
        );
      }).join('');

      return (
        '<div class="rds-pane-col">' +
          '<div class="rds-rail-head">' +
            '<div><div class="rds-rail-title">Desktops</div><div class="rds-rail-sub">60 fps voxl · Mic &amp; Camera passthrough</div></div>' +
            '<button type="button" class="rds-ask-pill" data-action="open-qr">' + IC.qr + '<span>Pair</span></button>' +
          '</div>' +
          '<div class="rds-scroll-list">' + cardsHtml + '</div>' +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       TAB 5: SETTINGS & PROFILES SCREEN
       ---------------------------------------------------------------------- */
    function renderSettingsTabHtml() {
      const profiles = [
        { spec: 'claude[tom]', plan: 'Max 20×', pct: 34, label: '5h window · 34% used' },
        { spec: 'codex[work]', plan: 'Pro', pct: 62, label: 'Weekly · 62% used' },
        { spec: 'agy[tom]', plan: 'Ultra', pct: 19, label: '5h window · 19% used' }
      ];
      return (
        '<div class="rds-pane-col">' +
          '<div class="rds-rail-head">' +
            '<div><div class="rds-rail-title">Settings</div><div class="rds-rail-sub">Core · Theme · Profiles</div></div>' +
            '<button type="button" class="rds-ask-pill" data-action="open-qr">' + IC.qr + '<span>Pair QR</span></button>' +
          '</div>' +
          '<div class="rds-scroll-list">' +
            '<div class="rds-rust-card">' +
              '<div class="rds-rust-title"><i class="rds-dot-live"></i><span>ReflexRustCore: ACTIVE</span></div>' +
              '<div class="rds-rust-meta">v0.1.0 · meniscus-nimvo-1 · gdp-wired proven<br>Transport: UniFFI + Reflex Link QUIC v6</div>' +
            '</div>' +
            '<div class="rds-sec-label">Appearance &amp; Ergonomics</div>' +
            '<div class="rds-setting-group">' +
              '<div class="rds-setting-row"><div><div>App Theme</div><div class="rds-setting-sub">' + (state.appTheme === 'dark' ? 'Meniscus Dark' : 'Meniscus Light') + '</div></div><button type="button" class="rds-switch' + (state.appTheme === 'light' ? ' is-on' : '') + '" data-action="toggle-app-theme" aria-label="Toggle Light Theme"></button></div>' +
              '<div class="rds-setting-row"><div><div>Left-Handed Controls</div><div class="rds-setting-sub">Mirror scroll wheel &amp; hotbar</div></div><button type="button" class="rds-switch' + (state.leftHanded ? ' is-on' : '') + '" data-action="toggle-left-handed" aria-label="Toggle Left-Handed Controls"></button></div>' +
              '<div class="rds-setting-row"><div><div>Haptic Detents</div><div class="rds-setting-sub">KeyDeck &amp; 0.1× zoom ticks</div></div><button type="button" class="rds-switch' + (state.hapticsEnabled ? ' is-on' : '') + '" data-action="toggle-haptics" aria-label="Toggle Haptics"></button></div>' +
              '<div class="rds-setting-row"><div><div>Permission Guard</div><div class="rds-setting-sub">Thin-Wall Intent Policy</div></div><button type="button" class="rds-filter-chip is-active" data-action="cycle-gate-mode">' + state.gateMode + '</button></div>' +
            '</div>' +
            '<div class="rds-sec-label">Connected Profiles (reflex-keys)</div>' +
            '<div class="rds-setting-group">' +
              profiles.map(function (p) {
                return '<div class="rds-prof-row">' +
                  '<div class="rds-prof-head"><span>' + p.spec + '</span><span style="opacity:.6;font-weight:500">' + p.plan + '</span></div>' +
                  '<div style="font-size:9.5px;opacity:.65">' + p.label + '</div>' +
                  '<div class="rds-prof-bar"><i style="width:' + p.pct + '%"></i></div>' +
                '</div>';
              }).join('') +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    function renderQrModalHtml() {
      if (!state.showQrModal) return '';
      return (
        '<div class="rds-modal-backdrop" data-action="close-qr">' +
          '<div class="rds-qr-sheet" onclick="event.stopPropagation()">' +
            '<div style="font-size:15px;font-weight:700">Pair a Mac via Tailscale</div>' +
            '<div style="font-size:11px;opacity:.68">Scan from Reflex on macOS → Settings → Phone</div>' +
            '<div class="rds-qr-box">' + renderQrSvg() + '</div>' +
            '<div style="font-family:var(--rds-mono);font-size:9.5px;opacity:.7">mac-studio.tail7c9a.ts.net:8443</div>' +
            '<div style="display:flex;gap:8px;width:100%;margin-top:4px">' +
              '<button type="button" class="rds-connect-btn" style="flex:1;margin:0" data-action="simulate-pair">Instant Pair ✓</button>' +
              '<button type="button" class="rds-filter-chip" style="height:30px;padding:0 12px" data-action="close-qr">Close</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       Faithful Reflex macOS Terminal Window Renderer (Matches real agy!)
       Used in BOTH Unfolded Remote Mac AND 90° Clamshell Top Screen!
       ZERO fake mini-phone simulator!
       ---------------------------------------------------------------------- */
    function renderAgyWindowInnerHtml(compact) {
      const beadPending = state.peekStatus === 'pending';
      const permBlock = beadPending
        ? '<div class="rds-agy-perm">' +
            '<div class="rds-agy-perm-head">Command</div>' +
            '<div style="font-weight:700;color:#111827;font-size:8.8px">Requesting permission for:</div>' +
            '<div class="rds-agy-perm-cmd">ovnfs land wave4-duo-sim-3d &amp;&amp; git log -n 2 --oneline</div>' +
            '<div class="rds-agy-perm-q">Run this command?</div>' +
            '<button type="button" class="rds-agy-opt is-primary" data-action="peek-decision" data-decision="once">&gt; 1. Yes, run command</button>' +
            '<button type="button" class="rds-agy-opt" data-action="peek-decision" data-decision="session">&nbsp;&nbsp;2. Yes, allow \'ovnfs\' for session</button>' +
            '<button type="button" class="rds-agy-opt" data-action="peek-decision" data-decision="deny">&nbsp;&nbsp;3. No, cancel</button>' +
          '</div>'
        : '<div class="rds-agy-perm">' +
            '<div class="rds-agy-perm-head" style="color:' + (state.peekStatus === 'denied' ? '#c26a0a' : '#15803d') + '">' +
              (state.peekStatus === 'denied' ? '✕ Command cancelled' : (state.peekStatus === 'done' ? '✓ Command completed (0.8s)' : '● Running approved command…')) +
            '</div>' +
            '<div class="rds-agy-perm-cmd">' + (state.peekStatus === 'denied' ? 'Paused · waiting for steer' : '✓ Landed wave4-duo-sim-3d · 24/24 PASS') + '</div>' +
            '<div style="color:#1e293b;margin-top:3px"><span style="color:#2563eb;font-weight:700">&gt; </span><span data-term-draft>' + escapeHtml(state.terminalDraft) + '</span><span class="rds-cursor" style="background:#2563eb"></span></div>' +
          '</div>';

      return (
        '<div class="rds-mac-titlebar">' +
          '<div class="rds-rfx-tb-left">' +
            '<span class="rds-traffic"><i></i><i></i><i></i></span>' +
            '<span class="rds-rfx-spinner" aria-hidden="true"></span>' +
            '<img class="rds-rfx-tb-logo" src="' + assetUrl('assets/logos/agy.png') + '" alt="">' +
            '<span class="rds-rfx-name">agy · reflex</span>' +
            '<span class="rds-rfx-profile">◉ tom</span>' +
            (compact ? '' : '<span class="rds-rfx-tb-meta">' + (beadPending ? 'working · ⚑ 1 needs you · Antigravity CLI' : 'working · all clear · Antigravity CLI') + '</span>') +
          '</div>' +
          '<div class="rds-rfx-tb-right">' + IC.winCube + IC.winDock + '</div>' +
        '</div>' +
        '<div class="rds-mac-win-body">' +
          '<div class="rds-agy-para"><strong>Xcode 27.3</strong> (Swift 6.4 + iOS 27.3 / Duo SDK) live on <span class="rds-agy-code">mini</span> via <span class="rds-agy-code">reflex cua</span>; verifying 3D Clamshell &amp; KeyDeck.</div>' +
          '<div class="rds-agy-step"><i class="rds-dot-ring"></i><span>Thought for 1m 5s (Verified 3D hinge &amp; optics)</span></div>' +
          '<div class="rds-agy-step"><i class="rds-dot-sm" style="background:#16a34a"></i><span><span class="rds-agy-act">Messaged</span> 1 subagent · 10 actions</span></div>' +
          '<div class="rds-agy-step"><i class="rds-dot-ring is-amber"></i><span><span class="rds-agy-act">Running</span> (reflex cua --on mini snapshot)</span></div>' +
          permBlock +
        '</div>' +
        '<div class="rds-agy-footer">' +
          '<span>↑/↓ Navigate · tab Amend</span>' +
          '<span>Neon · <span class="rds-agy-footer-flag' + (beadPending ? '' : ' is-ok') + '">' + (beadPending ? '⚑ 1 needs you' : '✓ 0 pending') + '</span></span>' +
        '</div>'
      );
    }

    function renderDarkReflexWindowInnerHtml(agentId) {
      const isClaude = agentId === 'claude';
      const logo = isClaude ? 'assets/logos/claude.png' : 'assets/logos/codex.png';
      const title = isClaude ? 'claude · reflex' : 'codex · api';
      const prof = isClaude ? '◉ tom' : '◉ work';
      const profCls = isClaude ? 'is-claude' : 'is-codex';
      const lines = isClaude
        ? '<div class="rds-tl-line" style="color:#f5c2a7">❯ Align KeyDeck pills &amp; Mic dock</div>' +
          '<div class="rds-tl-line rds-tl-blue">● Update(site/duo-sim.css)</div>' +
          '<div class="rds-tl-line rds-diff-del">- justify-content: space-between;</div>' +
          '<div class="rds-tl-line rds-diff-add">+ grid-template-columns: 1fr auto 1fr;</div>' +
          '<div class="rds-tl-line rds-tl-green">✓ 12/12 checks passed (0.00px drift)</div>' +
          '<div class="rds-tl-line"><span style="color:#f3a283">❯ </span><span data-term-draft>' + escapeHtml(state.terminalDraft) + '</span><span class="rds-cursor"></span></div>'
        : '<div class="rds-tl-line rds-tl-prompt">› codex --profile work --sandbox</div>' +
          '<div class="rds-tl-line rds-tl-dim">• Read DuoPostureEngine.swift</div>' +
          '<div class="rds-tl-line rds-tl-blue">• Ran xcodebuild test ReflexiOS</div>' +
          '<div class="rds-tl-line rds-tl-green">✓ 24/24 Duo Sim tests passed</div>' +
          '<div class="rds-tl-line"><span class="rds-tl-prompt">› </span><span data-term-draft>' + escapeHtml(state.terminalDraft) + '</span><span class="rds-cursor"></span></div>';

      return (
        '<div class="rds-mac-titlebar">' +
          '<div class="rds-rfx-tb-left">' +
            '<span class="rds-traffic"><i></i><i></i><i></i></span>' +
            '<img class="rds-rfx-tb-logo" src="' + assetUrl(logo) + '" alt="">' +
            '<span class="rds-rfx-name">' + title + '</span>' +
            '<span class="rds-rfx-profile ' + profCls + '">' + prof + '</span>' +
          '</div>' +
          '<span class="rds-bead ' + (isClaude ? 'is-working' : 'is-done') + '" style="width:7px;height:7px"></span>' +
        '</div>' +
        '<div class="rds-mac-win-body" style="font-size:9px">' + lines + '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       REMOTE MAC RENDERERS (Unfolded, Clamshell, Cover, Pro)
       ---------------------------------------------------------------------- */
    function renderUnfoldedRemoteMacHtml(compactLandscape) {
      const desktopObj = DESKTOPS.find(function (d) { return d.id === state.activeDesktop; }) || DESKTOPS[0];
      const zoomScale = state.remoteZoom.toFixed(2);
      const zoomPct = Math.max(0, Math.min(100, ((state.remoteZoom - 1.0) / 2.0) * 100));
      const ticks = [];
      for (let i = 0; i <= 20; i++) ticks.push('<i class="rds-zoom-tick' + (i % 5 === 0 ? ' is-major' : '') + '"></i>');
      const beadPending = state.peekStatus === 'pending';

      const w1 = compactLandscape ? 'left:54px;top:36px;width:342px;height:256px' : 'left:56px;top:56px;width:410px;height:412px';
      const w2 = compactLandscape ? 'left:406px;top:36px;width:232px;height:124px' : 'left:476px;top:36px;width:296px;height:224px';
      const w3 = compactLandscape ? 'left:406px;top:168px;width:232px;height:124px' : 'left:476px;top:270px;width:296px;height:198px';

      return (
        '<div class="rds-remote-stage' + (state.touchMode ? ' is-touch-mode' : '') + '" data-remote-surface>' +
          '<div class="rds-mac-canvas rds-wallpaper-sequoia" data-mac-canvas style="transform:scale(' + zoomScale + ')">' +
            '<div class="rds-wallpaper-mountains">' + IC.mountains + '</div>' +
            '<div class="rds-mac-menubar">' +
              '<div class="rds-mac-menu-left">' +
                '<span style="display:inline-flex;align-items:center">' + IC.apple + '</span>' +
                '<span class="rds-mac-menu-app">Reflex</span>' +
                '<span class="rds-mac-menu-item">File</span><span class="rds-mac-menu-item">Edit</span><span class="rds-mac-menu-item">Window</span>' +
              '</div>' +
              '<div class="rds-mac-menu-right">' +
                '<button type="button" class="rds-mac-menu-status-btn" data-action="toggle-telemetry">' +
                  '<img src="' + assetUrl('assets/icon-512.png') + '" alt=""><i class="rds-dot-live" style="width:5px;height:5px"></i><span>8 ms</span>' +
                '</button>' +
                IC.wifiMenu + IC.ctrlCenter + '<span>Tue Dec 22 &nbsp;9:41 AM</span>' +
              '</div>' +
            '</div>' +
            '<aside class="rds-meniscus-rail">' +
              '<button type="button" class="rds-meniscus-item' + (state.activeMacWin === 'agy' ? ' is-active' : '') + '" data-action="focus-win" data-win="agy" title="agy · reflex"><img src="' + assetUrl('assets/logos/agy.png') + '" alt="agy"><i class="rds-meniscus-dot ' + (beadPending ? 'is-asking' : 'is-done') + '"></i></button>' +
              '<button type="button" class="rds-meniscus-item' + (state.activeMacWin === 'claude' ? ' is-active' : '') + '" data-action="focus-win" data-win="claude" title="claude · reflex"><img src="' + assetUrl('assets/logos/claude.png') + '" alt="claude"><i class="rds-meniscus-dot is-working"></i></button>' +
              '<button type="button" class="rds-meniscus-item' + (state.activeMacWin === 'codex' ? ' is-active' : '') + '" data-action="focus-win" data-win="codex" title="codex · api"><img src="' + assetUrl('assets/logos/codex.png') + '" alt="codex"><i class="rds-meniscus-dot is-done"></i></button>' +
            '</aside>' +
            '<div class="rds-mac-win' + (state.activeMacWin === 'claude' ? ' is-focused' : '') + (state.exposeActive ? ' is-expose' : '') + '" data-action="focus-win" data-win="claude" style="' + w2 + '">' + renderDarkReflexWindowInnerHtml('claude') + '</div>' +
            '<div class="rds-mac-win' + (state.activeMacWin === 'codex' ? ' is-focused' : '') + (state.exposeActive ? ' is-expose' : '') + '" data-action="focus-win" data-win="codex" style="' + w3 + '">' + renderDarkReflexWindowInnerHtml('codex') + '</div>' +
            '<div class="rds-mac-win is-reflex-light' + (state.activeMacWin === 'agy' ? ' is-focused' : '') + (state.exposeActive ? ' is-expose' : '') + '" data-action="focus-win" data-win="agy" style="' + w1 + '">' + renderAgyWindowInnerHtml(compactLandscape) + '</div>' +
          '</div>' +
          '<div class="rds-mac-cursor" data-mac-cursor style="left:' + state.macCursor.x + '%;top:' + state.macCursor.y + '%">' + IC.macCursor + '</div>' +
          '<button type="button" class="rds-back-pill" data-action="exit-desktop">' + IC.chevLeft + '<span>' + escapeHtml(desktopObj.name) + '</span></button>' +
          (state.telemetryOpen ? (
            '<div class="rds-telemetry-pop">' +
              '<div class="rds-telemetry-row"><span class="rds-telemetry-k">Host</span><span class="rds-telemetry-v">' + escapeHtml(desktopObj.name) + '</span></div>' +
              '<div class="rds-telemetry-row"><span class="rds-telemetry-k">Display</span><span class="rds-telemetry-v">' + DISPLAY_PRESETS[state.displayPresetIdx].split(' ')[0] + ' 1280×800</span></div>' +
              '<div class="rds-telemetry-row"><span class="rds-telemetry-k">Route</span><span class="rds-telemetry-v is-green">Same Wi-Fi · 8 ms</span></div>' +
              '<div class="rds-telemetry-row"><span class="rds-telemetry-k">Video</span><span class="rds-telemetry-v">60 fps · HEVC</span></div>' +
            '</div>'
          ) : '') +
          (state.micLive ? (
            '<div class="rds-mic-banner"><span style="color:var(--rds-orange);display:inline-flex">' + IC.mic + '</span><span>Your Mac hears this phone · Reflex Microphone</span><span class="rds-wave" style="color:var(--rds-orange)"><i></i><i></i><i></i><i></i><i></i></span><button type="button" class="rds-mic-banner-off" data-action="toggle-mic">Off</button></div>'
          ) : '') +
          (state.spotlightOpen ? '<div class="rds-spotlight-pop">' + IC.search + '<span style="flex:1">Spotlight · <span style="opacity:.6">agy, claude, codex…</span></span><button type="button" data-action="toggle-spotlight">esc</button></div>' : '') +
          (state.remotePeekOpen && !state.hudHidden ? '<div class="rds-remote-peek-pop">' + renderPeekCardHtml(true) + '</div>' : '') +
          (state.remoteKbdOpen && !state.hudHidden ? '<div class="rds-remote-kbd-overlay">' + renderKeyDeckHtml('overlay') + '</div>' : '') +
          ((state.zoomBarOpen || state.remoteZoom > 1.02) && !state.hudHidden ? (
            '<div class="rds-zoom-bar" data-zoom-bar><span class="rds-zoom-val" data-zoom-val>' + state.remoteZoom.toFixed(1) + '×</span><div class="rds-zoom-track" data-zoom-track>' + ticks.join('') + '<span class="rds-zoom-thumb" data-zoom-thumb style="left:' + zoomPct.toFixed(1) + '%"></span></div><button type="button" class="rds-fit-btn" data-action="zoom-fit">100% Fit</button></div>'
          ) : '') +
          '<div class="rds-hotbar-wrap' + (state.leftHanded ? ' is-left-handed' : '') + (state.hudHidden ? ' is-hud-hidden' : '') + '" data-hud-hotbar>' +
            '<div class="rds-capsule rds-cap-1">' +
              '<button type="button" class="rds-hb-btn" data-action="toggle-telemetry" title="Display &amp; Stats">' + IC.gear + '</button>' +
              '<button type="button" class="rds-hb-btn is-blue-tint" data-action="cycle-display" title="Virtual Display">' + IC.display + '</button>' +
              '<button type="button" class="rds-hb-btn' + (state.zoomBarOpen || state.remoteZoom > 1.02 ? ' is-blue' : '') + '" data-action="toggle-zoom" title="Zoom 2.5×">' + IC.split + '</button>' +
              '<button type="button" class="rds-agent-bead-btn' + (beadPending ? '' : ' is-clear') + '" data-action="toggle-remote-peek" title="Agent Peek"><span class="rds-bead ' + (beadPending ? 'is-asking' : 'is-working') + '"></span><span>' + (beadPending ? '1' : '4') + '</span></button>' +
            '</div>' +
            '<div class="rds-capsule rds-cap-2">' +
              '<button type="button" class="rds-hb-btn" data-action="focus-win" data-win="agy" title="agy">' + IC.term + '</button>' +
              '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Mac Audio · 48kHz stereo">' + IC.audio + '</button>' +
              '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Mac Studio awake · Tap &amp; hold to sleep">' + IC.moon + '</button>' +
              '<button type="button" class="rds-hb-btn' + (state.touchMode ? ' is-blue' : '') + '" data-action="toggle-touch" title="Pointer Mode">' + IC.touch + '</button>' +
              '<button type="button" class="rds-hb-btn" data-key="Enter">' + IC.ret + '</button>' +
              '<button type="button" class="rds-hb-btn" data-key="Escape">esc</button>' +
              '<button type="button" class="rds-hb-btn' + (state.exposeActive ? ' is-lit' : '') + '" data-action="toggle-expose">' + IC.expose + '</button>' +
              '<button type="button" class="rds-hb-btn' + (state.spotlightOpen ? ' is-lit' : '') + '" data-action="toggle-spotlight">' + IC.search + '</button>' +
              '<button type="button" class="rds-hb-btn' + (state.remoteZoom > 1.02 ? ' is-blue' : '') + '" data-action="toggle-zoom" style="font-size:10px">' + (state.remoteZoom > 1.02 ? state.remoteZoom.toFixed(1) + '×' : '2.5×') + '</button>' +
              '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Reflex Camera · CMIOExtension ready">' + IC.cam + '</button>' +
            '</div>' +
            '<div class="rds-cap-3-stack">' +
              '<button type="button" class="rds-cap-grabber-btn" data-action="toggle-hud" data-hud-grabber="hide" title="Hide HUD (click or drag down)" aria-label="Hide remote HUD"><span class="rds-cap-grabber" aria-hidden="true"></span></button>' +
              '<div class="rds-capsule rds-cap-3">' +
                '<button type="button" class="rds-hb-btn" data-action="toggle-remote-peek">' + IC.spark + '</button>' +
                '<button type="button" class="rds-hb-btn' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic">' + IC.mic + '</button>' +
                '<button type="button" class="rds-hb-btn' + (state.remoteKbdOpen ? ' is-lit' : '') + '" data-action="toggle-remote-kbd">' + IC.kbd + '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="rds-hud-reveal' + (state.leftHanded ? ' is-left-handed' : '') + (state.hudHidden ? ' is-visible' : '') + '" data-action="toggle-hud" data-hud-grabber="show" title="Show HUD (click or drag up)" aria-label="Show remote HUD">' +
            '<span class="rds-hud-reveal-bar" aria-hidden="true"></span>' +
            (beadPending ? '<i class="rds-hud-reveal-dot" aria-label="1 agent asking"></i>' : '') +
          '</button>' +
        '</div>'
      );
    }

    /* 90° 3D Clamshell Top Screen: VS Code + Faithful Reflex macOS Terminal (ZERO fake mini-phone!) */
    function renderClamshellTopHtml() {
      const termIsAgy = state.clamTerminalAgent === 'agy';
      const rfxInner = termIsAgy
        ? renderAgyWindowInnerHtml(true)
        : renderDarkReflexWindowInnerHtml(state.clamTerminalAgent);

      return (
        '<div class="rds-clam-top-shell rds-wallpaper-sequoia">' +
          '<div class="rds-mac-menubar">' +
            '<div class="rds-mac-menu-left">' +
              '<span style="display:inline-flex;align-items:center">' + IC.apple + '</span>' +
              '<span class="rds-mac-menu-app">' + (state.clamFocus === 'editor' ? 'Code' : 'Reflex') + '</span>' +
              '<span class="rds-mac-menu-item">File</span><span class="rds-mac-menu-item">Edit</span><span class="rds-mac-menu-item">View</span>' +
            '</div>' +
            '<div class="rds-mac-menu-right">' +
              '<i class="rds-dot-live" style="width:5px;height:5px"></i>' +
              '<span>90° Clamshell · Mac Studio</span>' +
              IC.wifiMenu + '<span>09:41</span>' +
            '</div>' +
          '</div>' +
          '<div class="rds-clam-split">' +
            /* Left: VS Code Live Editor */
            '<div class="rds-clam-editor' + (state.clamFocus === 'editor' ? ' is-focused' : '') + '" data-action="clam-pin" data-pin="vscode">' +
              '<div class="rds-clam-tabs"><span class="rds-clam-tab-active"><span style="color:#60a5fa">⚛</span> DuoPosture.swift</span><span style="opacity:.5;font-size:9px">Swift 6.4</span></div>' +
              '<div class="rds-clam-crumb">ios &gt; ReflexiOS &gt; DuoPosture.swift</div>' +
              '<div class="rds-clam-code">' +
                '<div data-cover-code style="transform:translateY(-' + state.clamScroll + 'px);transition:transform 80ms ease-out">' +
                  '<div><span class="rds-ln">1</span><span class="rds-kw">import</span> SwiftUI</div>' +
                  '<div><span class="rds-ln">2</span><span class="rds-kw">struct</span> <span class="rds-typ">ClamshellStage</span>: <span class="rds-typ">View</span> {</div>' +
                  '<div><span class="rds-ln">3</span>  <span class="rds-kw">var</span> title = <span class="rds-str">"<span data-live-title>' + escapeHtml(state.editorTitle) + '</span>"</span>' + (state.clamFocus === 'editor' ? '<span class="rds-cursor"></span>' : '') + '</div>' +
                  '<div><span class="rds-ln">4</span>  <span class="rds-kw">let</span> hingeDeg = <span class="rds-num">106</span></div>' +
                  '<div><span class="rds-ln">5</span>  <span class="rds-kw">let</span> creaseDeadZone = <span class="rds-num">14</span></div>' +
                  '<div><span class="rds-ln">6</span>  <span class="rds-kw">let</span> dragLockMs = <span class="rds-num">350</span></div>' +
                  '<div><span class="rds-ln">7</span>  <span class="rds-kw">var</span> body: <span class="rds-kw">some</span> <span class="rds-typ">View</span> {</div>' +
                  '<div><span class="rds-ln">8</span>    <span class="rds-typ">KeyDeck</span>(glow: .<span class="rds-fn">ledBlue</span>)</div>' +
                  '<div><span class="rds-ln">9</span>  }</div>' +
                  '<div><span class="rds-ln">10</span>}</div>' +
                  '<div><span class="rds-ln">11</span><span class="rds-com">// ' + escapeHtml(state.editorExtraLine || 'Type below or flip to Trackpad to scroll') + '</span></div>' +
                  '<div><span class="rds-ln">12</span><span class="rds-kw">let</span> transport = <span class="rds-str">"ReflexLink-QUIC-v6"</span></div>' +
                  '<div><span class="rds-ln">13</span><span class="rds-kw">let</span> latencyMs = <span class="rds-num">8</span></div>' +
                '</div>' +
              '</div>' +
              '<div class="rds-clam-status"><span>⎇ main* · 0 err</span><span data-scroll-readout>' + (state.clamPadMode ? (Math.round((state.clamScroll / 90) * 100) + '% · Pad') : 'Live Edit') + '</span></div>' +
            '</div>' +
            /* Right: Authentic Reflex macOS Terminal Popout (agy / claude / codex) */
            '<div class="rds-clam-rfx-win' + (termIsAgy ? ' is-reflex-light' : '') + (state.clamFocus === 'terminal' ? ' is-focused' : '') + '" data-action="clam-pin" data-pin="' + state.clamTerminalAgent + '">' +
              rfxInner +
            '</div>' +
          '</div>' +
          (state.clamPadMode ? '<div class="rds-mac-cursor" data-cover-cursor style="left:' + state.coverCursor.x + '%;top:' + state.coverCursor.y + '%">' + IC.macCursor + '</div>' : '') +
          (state.dragLock ? '<button type="button" class="rds-drag-pill" data-action="release-drag">' + IC.lock + '<span>Tap to let go</span></button>' : '') +
          (state.micLive ? '<div class="rds-mic-banner"><span style="color:var(--rds-orange);display:inline-flex">' + IC.mic + '</span><span>Reflex Microphone live</span><span class="rds-wave" style="color:var(--rds-orange)"><i></i><i></i><i></i><i></i></span><button type="button" class="rds-mic-banner-off" data-action="toggle-mic">Off</button></div>' : '') +
        '</div>'
      );
    }

    function renderClamshellBottomHtml() {
      if (!state.clamPadMode) {
        return '<div class="rds-clam-bottom-shell">' + renderKeyDeckHtml('clamshell') + '</div>';
      }
      return (
        '<div class="rds-clam-bottom-shell">' +
          '<div class="rds-deck-shell">' +
            '<div class="rds-deck-strip">' +
              '<div class="rds-deck-strip-left">' +
                '<span class="rds-lang-pill" style="color:#93b4ff;border-color:rgba(92,140,255,0.45)"><span>Trackpad</span></span>' +
                '<button type="button" class="rds-pinned-app' + (state.clamFocus === 'editor' ? ' is-active' : '') + '" data-action="clam-pin" data-pin="vscode"><span style="color:#60a5fa;font-weight:800">{ }</span><span>VS Code</span></button>' +
                '<button type="button" class="rds-pinned-app' + (state.clamFocus === 'terminal' && state.clamTerminalAgent === 'agy' ? ' is-active' : '') + '" data-action="clam-pin" data-pin="agy"><img src="' + assetUrl('assets/logos/agy.png') + '" alt=""><span>agy</span></button>' +
              '</div>' +
              '<span class="rds-strip-grabber" aria-hidden="true"></span>' +
              '<div class="rds-deck-strip-right">' +
                '<button type="button" class="rds-deck-mode-pill" data-action="toggle-clam-pad">' + IC.kbd + '<span>KeyDeck</span></button>' +
                '<button type="button" class="rds-strip-icon-btn' + (state.dragLock ? ' is-active' : '') + '" data-action="toggle-drag-lock" title="Drag-Lock">' + IC.lock + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="rds-pad-row' + (state.leftHanded ? ' is-left-handed' : '') + '">' +
              '<div class="rds-trackpad' + (state.dragLock ? ' is-drag-lock' : '') + '" data-trackpad>' +
                '<div class="rds-pad-hint">↖ Dedicated Clamshell Trackpad<br>Glide cursor on Mac above · Hold 350ms for Drag-Lock</div>' +
                '<div class="rds-pad-halo" data-pad-halo></div>' +
              '</div>' +
              '<div class="rds-scroll-wheel" data-scroll-wheel data-scroll-max="90" title="Scroll Mac editor">' +
                '<div class="rds-wheel-ticks"></div><div class="rds-wheel-cue">↕</div>' +
              '</div>' +
            '</div>' +
            '<div class="rds-clam-pad-dock">' +
              '<div class="rds-cover-cap">' +
                '<button type="button" class="rds-hb-btn" data-action="toggle-clam-pad" title="KeyDeck">' + IC.kbd + '</button>' +
                '<button type="button" class="rds-hb-btn" data-action="clam-pin" data-pin="agy" title="agy">' + IC.term + '</button>' +
              '</div>' +
              '<button type="button" class="rds-big-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Reflex Mac Mic">' + IC.mic + '</button>' +
              '<div class="rds-cover-cap">' +
                '<button type="button" class="rds-hb-btn" data-key="Enter" title="Return">' + IC.ret + '</button>' +
                '<button type="button" class="rds-hb-btn' + (state.dragLock ? ' is-blue' : '') + '" data-action="toggle-drag-lock" title="Drag-Lock">' + IC.lock + '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    function renderCoverRemoteMacHtml() {
      const desktopObj = DESKTOPS.find(function (d) { return d.id === state.activeDesktop; }) || DESKTOPS[0];
      const beadPending = state.peekStatus === 'pending';
      const codeLines = [
        '<span class="rds-ln">01</span><span class="rds-kw">import</span> SwiftUI',
        '<span class="rds-ln">02</span><span class="rds-kw">struct</span> <span class="rds-typ">DuoPostureEngine</span> {',
        '<span class="rds-ln">03</span>  <span class="rds-kw">static let</span> creaseDeadZone = <span class="rds-num">14</span>',
        '<span class="rds-ln">04</span>  <span class="rds-kw">static let</span> resizeDebounceMs = <span class="rds-num">250</span>',
        '<span class="rds-ln">05</span>  <span class="rds-kw">func</span> <span class="rds-fn">applyHingeAngle</span>(_ deg: <span class="rds-typ">Double</span>) {',
        '<span class="rds-ln">06</span>    <span class="rds-kw">case</span> <span class="rds-num">0</span>..&lt;<span class="rds-num">30</span>: setPosture(.coverPad)',
        '<span class="rds-ln">07</span>    <span class="rds-kw">case</span> <span class="rds-num">65</span>...<span class="rds-num">135</span>: setPosture(.clamshell90)',
        '<span class="rds-ln">08</span>    <span class="rds-kw">default</span>: setPosture(.unfoldedFlat)',
        '<span class="rds-ln">09</span>  }',
        '<span class="rds-ln">10</span>  <span class="rds-com">// Machined right-edge scroll wheel</span>',
        '<span class="rds-ln">11</span>  <span class="rds-kw">func</span> <span class="rds-fn">emitWheel</span>(_ dy: <span class="rds-typ">CGFloat</span>) { voxl.scroll(dy) }',
        '<span class="rds-ln">12</span>}'
      ].map(function (l) { return '<div>' + l + '</div>'; }).join('');

      return (
        '<div class="rds-cover-pad-view">' +
          '<div class="rds-cover-mac-top rds-wallpaper-sequoia">' +
            '<div class="rds-mac-menubar" style="height:20px;font-size:9px;padding:0 12px">' +
              '<div class="rds-mac-menu-left"><button type="button" data-action="exit-desktop" style="display:inline-flex;align-items:center;gap:3px;color:#fff;font-weight:700">' + IC.chevLeft + '<span>' + escapeHtml(desktopObj.name) + '</span></button></div>' +
              '<div class="rds-mac-menu-right" style="font-size:9px"><span>Cover 5.4″</span>' + IC.wifiMenu + '<span>09:41</span></div>' +
            '</div>' +
            '<div class="rds-cover-code-scroll">' +
              '<div class="rds-mac-titlebar" style="height:21px;font-size:9px"><span class="rds-traffic"><i></i><i></i><i></i></span><span>DuoPostureEngine.swift</span><span data-scroll-readout>' + Math.round((state.coverScroll / 110) * 100) + '%</span></div>' +
              '<div style="flex:1;overflow:hidden"><div class="rds-cover-code-inner" data-cover-code style="transform:translateY(-' + state.coverScroll + 'px)">' + codeLines + '</div></div>' +
            '</div>' +
            '<div class="rds-mac-cursor" data-cover-cursor style="left:' + state.coverCursor.x + '%;top:' + state.coverCursor.y + '%">' + IC.macCursor + '</div>' +
            (state.dragLock ? '<button type="button" class="rds-drag-pill" data-action="release-drag">' + IC.lock + '<span>Tap to let go</span></button>' : '') +
            (state.micLive ? '<div class="rds-mic-banner" style="top:24px;font-size:9.5px"><span style="color:var(--rds-orange);display:inline-flex">' + IC.mic + '</span><span>Reflex Mic live</span></div>' : '') +
          '</div>' +
          '<div class="rds-cover-pad-bottom">' +
            '<div class="rds-pad-row' + (state.leftHanded ? ' is-left-handed' : '') + '">' +
              '<div class="rds-trackpad' + (state.dragLock ? ' is-drag-lock' : '') + '" data-trackpad>' +
                '<div class="rds-pad-hint">One-Handed Cover Trackpad<br>Glide cursor · Hold 350ms to drag</div>' +
                '<div class="rds-pad-halo" data-pad-halo></div>' +
              '</div>' +
              '<div class="rds-scroll-wheel" data-scroll-wheel data-scroll-max="110">' +
                '<div class="rds-wheel-ticks"></div><div class="rds-wheel-cue">↕</div>' +
              '</div>' +
            '</div>' +
            '<div class="rds-cover-dock">' +
              '<div class="rds-cover-cap">' +
                '<button type="button" class="rds-hb-btn" data-action="set-posture" data-posture="duo-clamshell" title="90° Clamshell KeyDeck">' + IC.kbd + '</button>' +
                '<button type="button" class="rds-hb-btn" data-action="set-posture" data-posture="duo-unfolded" title="Unfold 7.6″">' + IC.display + '</button>' +
                '<button type="button" class="rds-agent-bead-btn' + (beadPending ? '' : ' is-clear') + '" data-action="exit-desktop"><span class="rds-bead ' + (beadPending ? 'is-asking' : 'is-working') + '"></span><span>' + (beadPending ? '1' : '4') + '</span></button>' +
              '</div>' +
              '<button type="button" class="rds-big-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Reflex Mac Mic">' + IC.mic + '</button>' +
              '<div class="rds-cover-cap">' +
                '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Sent Return (↩)">' + IC.ret + '</button>' +
                '<button type="button" class="rds-hb-btn' + (state.dragLock ? ' is-blue' : '') + '" data-action="toggle-drag-lock" title="Drag-Lock">' + IC.lock + '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    function renderProPortraitRemoteMacHtml() {
      const desktopObj = DESKTOPS.find(function (d) { return d.id === state.activeDesktop; }) || DESKTOPS[0];
      const beadPending = state.peekStatus === 'pending';
      return (
        '<div class="rds-cover-pad-view" style="position:relative">' +
          '<div class="rds-cover-mac-top rds-wallpaper-sequoia" style="height:' + (state.hudHidden ? '100%' : '290px') + ';transition:height 320ms var(--rds-spring)">' +
            '<div class="rds-dynamic-island" aria-hidden="true"><i class="rds-island-lens"></i><i class="rds-island-dot' + (state.micLive ? ' is-orange' : '') + '"></i></div>' +
            '<div class="rds-ios-status is-on-dark"><span>09:41</span><span class="rds-ios-status-right">5G · 8 ms</span></div>' +
            '<div class="rds-mac-win is-reflex-light is-focused" style="left:10px;right:10px;top:40px;height:' + (state.hudHidden ? '540px' : '212px') + ';transition:height 320ms var(--rds-spring)">' + renderAgyWindowInnerHtml(true) + '</div>' +
            '<div class="rds-mac-cursor" data-cover-cursor style="left:' + state.coverCursor.x + '%;top:' + state.coverCursor.y + '%">' + IC.macCursor + '</div>' +
            '<button type="button" class="rds-back-pill" style="top:auto;bottom:8px;left:10px" data-action="exit-desktop">' + IC.chevLeft + '<span>' + escapeHtml(desktopObj.name) + '</span></button>' +
          '</div>' +
          (state.hudHidden ? '' : (state.proRemoteKbd
            ? '<div style="flex:1;padding:6px 8px 16px;background:#0d0f17;display:flex;flex-direction:column">' +
                '<div style="display:flex;justify-content:center;margin-bottom:2px"><button type="button" class="rds-cap-grabber-btn" data-action="toggle-hud" data-hud-grabber="hide" title="Hide HUD"><span class="rds-cap-grabber"></span></button></div>' +
                '<div style="flex:1;min-height:0">' + renderKeyDeckHtml('portrait') + '</div>' +
              '</div>'
            : '<div class="rds-cover-pad-bottom" style="padding-top:4px">' +
                '<div style="display:flex;justify-content:center"><button type="button" class="rds-cap-grabber-btn" data-action="toggle-hud" data-hud-grabber="hide" title="Hide HUD"><span class="rds-cap-grabber"></span></button></div>' +
                '<div class="rds-pad-row">' +
                  '<div class="rds-trackpad' + (state.dragLock ? ' is-drag-lock' : '') + '" data-trackpad>' +
                    '<div class="rds-pad-hint">Portrait Remote Trackpad<br>Tap KeyDeck below or Rotate for full Mac hotbar</div>' +
                    '<div class="rds-pad-halo" data-pad-halo></div>' +
                  '</div>' +
                '</div>' +
                '<div class="rds-cover-dock">' +
                  '<div class="rds-cover-cap"><button type="button" class="rds-hb-btn" data-action="toggle-pro-remote-kbd">' + IC.kbd + '</button><button type="button" class="rds-hb-btn" data-action="toggle-rotate">' + IC.rotate + '</button></div>' +
                  '<button type="button" class="rds-big-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic">' + IC.mic + '</button>' +
                  '<div class="rds-cover-cap"><button type="button" class="rds-hb-btn" data-key="Enter">' + IC.ret + '</button><button type="button" class="rds-hb-btn" data-action="toggle-drag-lock">' + IC.lock + '</button></div>' +
                '</div>' +
              '</div>')) +
          '<button type="button" class="rds-hud-reveal' + (state.hudHidden ? ' is-visible' : '') + '" data-action="toggle-hud" data-hud-grabber="show" title="Show HUD" aria-label="Show remote HUD">' +
            '<span class="rds-hud-reveal-bar" aria-hidden="true"></span>' +
            (beadPending ? '<i class="rds-hud-reveal-dot" aria-label="1 agent asking"></i>' : '') +
          '</button>' +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       Full App Shell Renderer (Adapts to Cover, Unfolded Dual-Pane, Pro)
       ---------------------------------------------------------------------- */
    function renderReflexAppHtml(mode) {
      const themeCls = state.appTheme === 'light' ? ' rds-app-theme-light' : '';
      const homeInd = '<button type="button" class="rds-home-indicator" data-action="hw-home" aria-label="Return to Home Screen"><i></i></button>';

      // Live Remote Mac takes full screen cleanly across every posture
      if (state.activeDesktop) {
        let remoteHtml = '';
        if (mode === 'duo-unfolded') remoteHtml = renderUnfoldedRemoteMacHtml(false);
        else if (mode === 'duo-cover') remoteHtml = renderCoverRemoteMacHtml();
        else if (mode === 'pro-landscape') remoteHtml = renderUnfoldedRemoteMacHtml(true);
        else remoteHtml = renderProPortraitRemoteMacHtml();
        return '<div class="rds-app-shell' + themeCls + '">' + remoteHtml + homeInd + '</div>';
      }

      // Unfolded 7.6" Authentic Dual-Pane Workspace (Left Meniscus Rail + Right Live Detail!)
      if (mode === 'duo-unfolded') {
        let rightPane = '';
        if (state.activeTab === 'feed') rightPane = renderFeedTabHtml();
        else if (state.activeTab === 'desktops') rightPane = renderDesktopsTabHtml();
        else if (state.activeTab === 'settings') rightPane = renderSettingsTabHtml();
        else rightPane = renderTerminalTabHtml(false);

        return (
          '<div class="rds-app-shell' + themeCls + '">' +
            '<div class="rds-ios-status"><span>09:41 &nbsp;Tue Dec 22 &nbsp;Reflex</span><span class="rds-ios-status-right">7.6″ Dual-Pane · Wi-Fi · 94%</span></div>' +
            '<div class="rds-dual-body">' +
              '<div class="rds-dual-left">' +
                renderMiniTabBar() +
                renderAgentsTabHtml(true) +
              '</div>' +
              '<div class="rds-dual-right">' + rightPane + '</div>' +
            '</div>' +
            renderQrModalHtml() +
            homeInd +
          '</div>'
        );
      }

      // Single-Pane Full App (5.4" Folded Cover & 6.3" iPhone 18 Pro)
      let tabContent = '';
      if (state.terminalPushed || state.activeTab === 'terminal') {
        tabContent = renderTerminalTabHtml(true);
      } else if (state.activeTab === 'feed') {
        tabContent = renderFeedTabHtml();
      } else if (state.activeTab === 'desktops') {
        tabContent = renderDesktopsTabHtml();
      } else if (state.activeTab === 'settings') {
        tabContent = renderSettingsTabHtml();
      } else {
        tabContent = renderAgentsTabHtml(false);
      }

      const isPro = mode === 'pro-portrait' || mode === 'pro-landscape';
      return (
        '<div class="rds-app-shell' + themeCls + '">' +
          (isPro ? '<div class="rds-dynamic-island" aria-hidden="true"><i class="rds-island-lens"></i><i class="rds-island-dot' + (state.micLive ? ' is-orange' : (state.peekStatus === 'pending' ? ' is-amber' : '')) + '"></i></div>' : '') +
          '<div class="rds-ios-status"><span>09:41</span><span class="rds-ios-status-right">' + (isPro ? '5G · 94%' : '5.4″ Cover · 94%') + '</span></div>' +
          '<div class="rds-app-body">' + tabContent + '</div>' +
          renderBottomTabBar() +
          renderQrModalHtml() +
          homeInd +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       Main Render Coordinator
       ---------------------------------------------------------------------- */
    function renderAll(skipThreeModeSync) {
      const mode = getActiveMode();
      renderTopBar();
      renderHardwareRail();
      if (!skipThreeModeSync) {
        stage3d.setMode(mode, false);
      }

      if (mode === 'duo-clamshell') {
        screenEls.clamTop.querySelector('[data-screen-content]').innerHTML = renderClamshellTopHtml();
        screenEls.clamBottom.querySelector('[data-screen-content]').innerHTML = renderClamshellBottomHtml();
      } else {
        const host = getActiveScreenEl().querySelector('[data-screen-content]');
        if (state.appOpen) {
          host.innerHTML = renderReflexAppHtml(mode);
        } else {
          host.innerHTML = renderHomeHtml(mode);
        }
      }

      renderToastOnly();
      bindDynamicSurfaceEvents();
    }

    /* ----------------------------------------------------------------------
       Faithful iOS Matched-Geometry Spring Open / Close Animation
       NEVER auto-unfolds the Duo when tapping Reflex on Cover!
       ---------------------------------------------------------------------- */
    function measureLocalRect(el, containerEl) {
      const r = el.getBoundingClientRect();
      const cr = containerEl.getBoundingClientRect();
      if (!cr.width || !cr.height) {
        return { x: 240, y: 220, w: 54, h: 54 };
      }
      const scaleX = containerEl.offsetWidth / cr.width;
      const scaleY = containerEl.offsetHeight / cr.height;
      return {
        x: (r.left - cr.left) * scaleX,
        y: (r.top - cr.top) * scaleY,
        w: Math.max(36, r.width * scaleX),
        h: Math.max(36, r.height * scaleY)
      };
    }

    function launchReflexWithSpring(sourceEl) {
      if (state.appOpen || state.springAnimating) return;
      const mode = getActiveMode();
      const host = getActiveScreenEl().querySelector('[data-screen-content]');
      if (!host || prefersReduced || mode === 'duo-clamshell') {
        state.appOpen = true;
        renderAll(true);
        return;
      }

      const iconEl = (sourceEl && sourceEl.querySelector('.rds-app-icon')) ||
        sourceEl ||
        host.querySelector('[data-reflex-icon]');
      const rect = iconEl ? measureLocalRect(iconEl, host) : { x: 220, y: 215, w: 54, h: 54 };

      state.springAnimating = true;
      const homeMarkup = renderHomeHtml(mode);
      const appMarkup = renderReflexAppHtml(mode);

      host.innerHTML =
        '<div class="rds-spring-home" data-spring-home>' + homeMarkup + '</div>' +
        '<div class="rds-spring-app" data-spring-app style="left:' + rect.x.toFixed(1) + 'px;top:' + rect.y.toFixed(1) + 'px;width:' + rect.w.toFixed(1) + 'px;height:' + rect.h.toFixed(1) + 'px;border-radius:15px">' +
          '<div class="rds-spring-app-inner" style="width:' + host.offsetWidth + 'px;height:' + host.offsetHeight + 'px">' + appMarkup + '</div>' +
          '<div class="rds-spring-icon-veil" data-spring-veil><img src="' + assetUrl('assets/icon-512.png') + '" alt=""></div>' +
        '</div>';

      const homeLayer = host.querySelector('[data-spring-home]');
      const appLayer = host.querySelector('[data-spring-app]');
      const veil = host.querySelector('[data-spring-veil]');

      // Force initial layout commit before triggering spring transition
      void appLayer.offsetWidth;

      requestAnimationFrame(function () {
        appLayer.style.transition = 'left 440ms var(--rds-spring), top 440ms var(--rds-spring), width 440ms var(--rds-spring), height 440ms var(--rds-spring), border-radius 440ms var(--rds-spring)';
        homeLayer.classList.add('is-receded');
        appLayer.style.left = '0px';
        appLayer.style.top = '0px';
        appLayer.style.width = '100%';
        appLayer.style.height = '100%';
        appLayer.style.borderRadius = '0px';
        if (veil) veil.style.opacity = '0';
      });

      setTimeout(function () {
        state.springAnimating = false;
        state.appOpen = true;
        renderAll(true);
      }, 450);
    }

    function closeReflexToHomeWithSpring() {
      if (!state.appOpen || state.springAnimating) return;

      // If in 90° Clamshell, fold smoothly back to Cover Home
      if (state.device === 'duo' && state.duoPosture === 'duo-clamshell') {
        state.activeDesktop = null;
        state.appOpen = false;
        state.duoPosture = 'duo-cover';
        renderAll(false);
        return;
      }

      const mode = getActiveMode();
      const host = getActiveScreenEl().querySelector('[data-screen-content]');
      if (!host || prefersReduced) {
        state.appOpen = false;
        state.activeDesktop = null;
        state.showQrModal = false;
        state.terminalPushed = false;
        renderAll(true);
        return;
      }

      state.springAnimating = true;
      const appMarkup = renderReflexAppHtml(mode);
      const homeMarkup = renderHomeHtml(mode);

      host.innerHTML =
        '<div class="rds-spring-home is-receded" data-spring-home>' + homeMarkup + '</div>' +
        '<div class="rds-spring-app" data-spring-app style="left:0px;top:0px;width:100%;height:100%;border-radius:0px">' +
          '<div class="rds-spring-app-inner" style="width:' + host.offsetWidth + 'px;height:' + host.offsetHeight + 'px">' + appMarkup + '</div>' +
          '<div class="rds-spring-icon-veil" data-spring-veil style="opacity:0"><img src="' + assetUrl('assets/icon-512.png') + '" alt=""></div>' +
        '</div>';

      const homeLayer = host.querySelector('[data-spring-home]');
      const appLayer = host.querySelector('[data-spring-app]');
      const veil = host.querySelector('[data-spring-veil]');
      const targetIcon = homeLayer.querySelector('[data-reflex-icon]');
      const rect = targetIcon ? measureLocalRect(targetIcon, host) : { x: 220, y: 215, w: 54, h: 54 };

      void appLayer.offsetWidth;

      requestAnimationFrame(function () {
        appLayer.style.transition = 'left 410ms var(--rds-spring), top 410ms var(--rds-spring), width 410ms var(--rds-spring), height 410ms var(--rds-spring), border-radius 410ms var(--rds-spring), opacity 140ms ease 270ms';
        homeLayer.classList.remove('is-receded');
        appLayer.style.left = rect.x.toFixed(1) + 'px';
        appLayer.style.top = rect.y.toFixed(1) + 'px';
        appLayer.style.width = rect.w.toFixed(1) + 'px';
        appLayer.style.height = rect.h.toFixed(1) + 'px';
        appLayer.style.borderRadius = '15px';
        appLayer.style.opacity = '0';
        if (veil) veil.style.opacity = '1';
      });

      setTimeout(function () {
        state.springAnimating = false;
        state.appOpen = false;
        state.activeDesktop = null;
        state.showQrModal = false;
        state.terminalPushed = false;
        state.history = [];
        renderAll(true);
      }, 430);
    }

    /* ----------------------------------------------------------------------
       Live Key Input, Terminal Execution & Peek Guard Handlers
       ---------------------------------------------------------------------- */
    function flashKeyEl(keyId) {
      state.lastLitKey = keyId;
      const escId = keyId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const el = root.querySelector('[data-key="' + escId + '"]');
      if (el) {
        el.classList.add('is-pressed');
        setTimeout(function () {
          el.classList.remove('is-pressed');
          if (state.lastLitKey === keyId) state.lastLitKey = null;
        }, 160);
      }
    }

    function executeTerminalCommand(cmd) {
      const clean = (cmd || '').trim();
      const agentId = (getActiveMode() === 'duo-clamshell' && state.clamFocus === 'terminal')
        ? state.clamTerminalAgent
        : state.activeAgent;
      const log = state.terminalLog[agentId] || state.terminalLog.agy;
      if (!clean) return;

      if (clean === 'clear') {
        state.terminalLog[agentId] = [{ cls: 'rds-tl-dim', text: 'Terminal cleared · ready.' }];
        state.terminalDraft = '';
        renderAll(true);
        return;
      }

      log.push({ cls: 'rds-tl-prompt', text: '> ' + clean });
      if (clean === 'help') {
        log.push({ cls: 'rds-tl-blue', text: 'Commands: help · git status · tests · ls · clear · stream' });
      } else if (clean.indexOf('git') !== -1) {
        log.push({ cls: 'rds-tl-green', text: '## main...origin/main · M site/duo-sim.js · M ios/DuoPosture.swift' });
      } else if (clean.indexOf('test') !== -1) {
        log.push({ cls: 'rds-tl-green', text: '✓ Executed 113 Permission Guard + 24 Duo tests (0 failures)' });
      } else if (clean === 'ls') {
        log.push({ cls: 'rds-tl-dim', text: 'crates/  daemon/  ios/  android/  site/' });
      } else if (clean.indexOf('stream') !== -1) {
        log.push({ cls: 'rds-tl-green', text: '✓ Connecting to Mac Studio via voxl (8 ms LAN)…' });
        state.terminalDraft = '';
        state.activeDesktop = 'mac-studio';
        renderAll(true);
        return;
      } else {
        log.push({ cls: 'rds-tl-blue', text: '● ' + agentId + ' received: "' + clean + '" · applying change ✓' });
      }

      if (log.length > 12) log.splice(0, log.length - 12);
      state.terminalDraft = '';
      renderAll(true);
      const tb = getActiveScreenEl().querySelector('[data-term-body]');
      if (tb) tb.scrollTop = tb.scrollHeight;
    }

    function updateLiveTextNodes() {
      root.querySelectorAll('[data-live-title]').forEach(function (n) { n.textContent = state.editorTitle; });
      root.querySelectorAll('[data-term-draft]').forEach(function (n) { n.textContent = state.terminalDraft; });
    }

    function handleVirtualKey(keyId) {
      flashKeyEl(keyId);

      if (keyId === 'Fn') { state.fnActive = !state.fnActive; renderAll(true); return; }
      if (keyId === 'Shift' || keyId === 'ShiftR') { state.shiftActive = !state.shiftActive; renderAll(true); return; }
      if (keyId === 'CapsLock') { state.capsActive = !state.capsActive; renderAll(true); return; }
      if (keyId === 'Control' || keyId === 'Alt' || keyId === 'Meta') {
        state.modActive[keyId] = !state.modActive[keyId];
        renderAll(true);
        return;
      }
      if (keyId === 'Escape') {
        if (state.spotlightOpen) { state.spotlightOpen = false; renderAll(true); return; }
        showToast('Sent Escape (esc)');
        return;
      }
      if (/^F\d+$/.test(keyId)) {
        showToast(state.fnActive ? ('Sent ' + keyId) : ('Media ' + keyId));
        return;
      }
      if (keyId.indexOf('Arrow') === 0) {
        showToast('Cursor ' + keyId.replace('Arrow', ''));
        return;
      }

      const editingCode = getActiveMode() === 'duo-clamshell' && state.clamFocus === 'editor';

      if (keyId === 'Backspace') {
        if (editingCode) state.editorTitle = state.editorTitle.slice(0, -1);
        else state.terminalDraft = state.terminalDraft.slice(0, -1);
        updateLiveTextNodes();
        return;
      }
      if (keyId === 'Enter') {
        if (editingCode) {
          state.editorExtraLine = 'saved "' + (state.editorTitle || 'Duo Remote') + '" · 60fps';
          showToast('Saved DuoPosture.swift on Mac Studio');
          renderAll(true);
        } else {
          executeTerminalCommand(state.terminalDraft || 'tests');
        }
        return;
      }

      let ch = '';
      if (keyId === 'Tab') ch = '  ';
      else if (keyId.length === 1) {
        const upper = state.shiftActive || state.capsActive;
        if (SHIFT_MAP[keyId] && state.shiftActive) ch = SHIFT_MAP[keyId];
        else ch = upper ? keyId.toUpperCase() : keyId;
      }

      if (ch) {
        if (editingCode) {
          if (state.editorTitle.length < 24) state.editorTitle += ch;
        } else {
          if (state.terminalDraft.length < 48) state.terminalDraft += ch;
        }
        if (state.shiftActive) {
          state.shiftActive = false;
          renderAll(true);
          flashKeyEl(keyId);
        } else {
          updateLiveTextNodes();
        }
      }
    }

    function handlePeekDecision(decision) {
      if (decision === 'deny') {
        state.peekStatus = 'denied';
        state.terminalLog.agy.push({ cls: 'rds-tl-amber', text: '✕ Denied · paused for manual steer' });
        state.remotePeekOpen = false;
        showToast('Denied agy · reflex command');
        renderAll(true);
        return;
      }
      state.peekStatus = 'running';
      state.remotePeekOpen = false;
      state.terminalLog.agy.push({
        cls: 'rds-tl-green',
        text: decision === 'session' ? '✓ Allowed for session · running ovnfs land…' : '✓ Allowed once · running ovnfs land…'
      });
      showToast(decision === 'session' ? 'Allowed agy for session' : 'Allowed agy once');
      renderAll(true);
      setTimeout(function () {
        if (state.peekStatus !== 'running') return;
        state.peekStatus = 'done';
        state.terminalLog.agy.push({ cls: 'rds-tl-green', text: '✓ Landed wave4-duo-sim-3d · 24/24 Duo tests PASS' });
        renderAll(true);
      }, 950);
    }

    function queryAllScreens(sel) {
      const out = [];
      Object.values(screenEls).forEach(function (scr) {
        scr.querySelectorAll(sel).forEach(function (el) { out.push(el); });
      });
      return out;
    }

    /* ----------------------------------------------------------------------
       High-Frequency Surface Interactions (Cursor, Zoom Ruler, Trackpad, Wheel)
       ---------------------------------------------------------------------- */
    function bindDynamicSurfaceEvents() {
      // 1. Live macOS Pointer Tracking on Unfolded Remote Mac
      queryAllScreens('[data-remote-surface]').forEach(function (remoteSurf) {
        if (remoteSurf.dataset.rdsBound === '1') return;
        remoteSurf.dataset.rdsBound = '1';
        const macCursor = remoteSurf.querySelector('[data-mac-cursor]');
        if (!macCursor) return;
        remoteSurf.addEventListener('pointermove', function (e) {
          if (e.target.closest('.rds-hotbar-wrap, .rds-zoom-bar, .rds-remote-kbd-overlay, .rds-remote-peek-pop')) return;
          const r = remoteSurf.getBoundingClientRect();
          if (!r.width || !r.height) return;
          const x = Math.max(2, Math.min(97, ((e.clientX - r.left) / r.width) * 100));
          const y = Math.max(4, Math.min(92, ((e.clientY - r.top) / r.height) * 100));
          state.macCursor.x = x;
          state.macCursor.y = y;
          macCursor.style.left = x.toFixed(2) + '%';
          macCursor.style.top = y.toFixed(2) + '%';
        });
      });

      // 2. Draggable Camera-Style 2.5x Zoom Scrubber
      queryAllScreens('[data-zoom-track]').forEach(function (zoomTrack) {
        if (zoomTrack.dataset.rdsBound === '1') return;
        zoomTrack.dataset.rdsBound = '1';
        const stage = zoomTrack.closest('[data-remote-surface]');
        const zoomThumb = stage && stage.querySelector('[data-zoom-thumb]');
        const zoomVal = stage && stage.querySelector('[data-zoom-val]');
        const macCanvas = stage && stage.querySelector('[data-mac-canvas]');
        if (!zoomThumb || !macCanvas) return;
        let dragging = false;
        const applyAt = function (clientX) {
          const r = zoomTrack.getBoundingClientRect();
          const t = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
          const z = Math.round((1.0 + t * 2.0) * 10) / 10;
          state.remoteZoom = z;
          zoomThumb.style.left = (t * 100).toFixed(1) + '%';
          if (zoomVal) zoomVal.textContent = z.toFixed(1) + '×';
          macCanvas.style.transform = 'scale(' + z.toFixed(2) + ')';
        };
        zoomTrack.addEventListener('pointerdown', function (e) {
          yieldTour();
          dragging = true;
          zoomTrack.setPointerCapture && zoomTrack.setPointerCapture(e.pointerId);
          applyAt(e.clientX);
        });
        zoomTrack.addEventListener('pointermove', function (e) { if (dragging) applyAt(e.clientX); });
        zoomTrack.addEventListener('pointerup', function () { dragging = false; });
      });

      // 3. Dedicated Trackpad + 44px Blue Halo + 350ms Drag-Lock (Cover, Clamshell, Pro)
      queryAllScreens('[data-trackpad]').forEach(function (pad) {
        if (pad.dataset.rdsBound === '1') return;
        pad.dataset.rdsBound = '1';
        const halo = pad.querySelector('[data-pad-halo]');
        const isClam = getActiveMode() === 'duo-clamshell';
        const cursorHost = isClam ? screenEls.clamTop : getActiveScreenEl();
        const coverCursor = cursorHost.querySelector('[data-cover-cursor]');
        if (!halo) return;

        let holdTimer = null;
        let lastX = null;
        let lastY = null;
        let down = false;

        const moveHalo = function (e) {
          const r = pad.getBoundingClientRect();
          if (!r.width || !r.height) return;
          const scaleX = pad.offsetWidth / r.width;
          const scaleY = pad.offsetHeight / r.height;
          const x = Math.max(12, Math.min(pad.offsetWidth - 12, (e.clientX - r.left) * scaleX));
          const y = Math.max(12, Math.min(pad.offsetHeight - 12, (e.clientY - r.top) * scaleY));
          halo.style.left = x + 'px';
          halo.style.top = y + 'px';
          halo.classList.add('is-visible');
          if (coverCursor && lastX !== null) {
            const dx = (e.clientX - lastX) * 0.45;
            const dy = (e.clientY - lastY) * 0.5;
            state.coverCursor.x = Math.max(8, Math.min(92, state.coverCursor.x + dx));
            state.coverCursor.y = Math.max(14, Math.min(88, state.coverCursor.y + dy));
            coverCursor.style.left = state.coverCursor.x.toFixed(1) + '%';
            coverCursor.style.top = state.coverCursor.y.toFixed(1) + '%';
          }
          lastX = e.clientX;
          lastY = e.clientY;
        };

        pad.addEventListener('pointerdown', function (e) {
          if (e.target.closest('button')) return;
          yieldTour();
          down = true;
          lastX = e.clientX;
          lastY = e.clientY;
          moveHalo(e);
          if (state.dragLock) {
            state.dragLock = false;
            renderAll(true);
            return;
          }
          holdTimer = setTimeout(function () {
            if (!down) return;
            state.dragLock = true;
            showToast('Drag-Lock engaged · Tap to let go');
            renderAll(true);
          }, 350);
        });
        pad.addEventListener('pointermove', function (e) {
          if (down && holdTimer && Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY) > 6) {
            clearTimeout(holdTimer);
            holdTimer = null;
          }
          moveHalo(e);
        });
        const endPad = function () {
          down = false;
          lastX = null;
          lastY = null;
          if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
          halo.classList.remove('is-visible');
        };
        pad.addEventListener('pointerup', endPad);
        pad.addEventListener('pointerleave', endPad);
      });

      // 4. Machined Right-Edge Vertical Scroll Wheel
      queryAllScreens('[data-scroll-wheel]').forEach(function (wheel) {
        if (wheel.dataset.rdsBound === '1') return;
        wheel.dataset.rdsBound = '1';
        const isClam = getActiveMode() === 'duo-clamshell';
        const codeHost = isClam ? screenEls.clamTop : getActiveScreenEl();
        const codeInner = codeHost.querySelector('[data-cover-code]');
        const readout = codeHost.querySelector('[data-scroll-readout]');
        if (!codeInner) return;
        const maxS = Number(wheel.getAttribute('data-scroll-max')) || 90;
        let dragging = false;
        let startY = 0;
        let startScroll = 0;

        const applyScroll = function (val) {
          const clamped = Math.max(0, Math.min(maxS, val));
          if (isClam) state.clamScroll = clamped;
          else state.coverScroll = clamped;
          codeInner.style.transform = 'translateY(-' + clamped.toFixed(1) + 'px)';
          if (readout) readout.textContent = Math.round((clamped / maxS) * 100) + (isClam ? '% · Pad' : '%');
        };

        wheel.addEventListener('pointerdown', function (e) {
          yieldTour();
          dragging = true;
          startY = e.clientY;
          startScroll = isClam ? state.clamScroll : state.coverScroll;
          wheel.classList.add('is-active');
          wheel.setPointerCapture && wheel.setPointerCapture(e.pointerId);
        });
        wheel.addEventListener('pointermove', function (e) {
          if (!dragging) return;
          applyScroll(startScroll + (e.clientY - startY) * 1.1);
        });
        const endW = function () { dragging = false; wheel.classList.remove('is-active'); };
        wheel.addEventListener('pointerup', endW);
        wheel.addEventListener('pointercancel', endW);
      });

      // 5. Hideable HUD Grabber Drag-Down / Drag-Up Gesture (Remote Mac Hotbar)
      queryAllScreens('[data-hud-grabber]').forEach(function (grab) {
        if (grab.dataset.hudBound === '1') return;
        grab.dataset.hudBound = '1';
        const dir = grab.getAttribute('data-hud-grabber'); // 'hide' | 'show'
        let startY = null;
        let triggeredDrag = false;
        const onMove = function (e) {
          if (startY === null || triggeredDrag) return;
          const dy = e.clientY - startY;
          if (dir === 'hide' && dy > 14) {
            triggeredDrag = true;
            grab._dragHandledAt = performance.now();
            setHudHidden(true);
          } else if (dir === 'show' && dy < -12) {
            triggeredDrag = true;
            grab._dragHandledAt = performance.now();
            setHudHidden(false);
          }
        };
        const onUp = function () {
          startY = null;
          global.removeEventListener('pointermove', onMove);
          global.removeEventListener('pointerup', onUp);
          global.removeEventListener('pointercancel', onUp);
        };
        grab.addEventListener('pointerdown', function (e) {
          yieldTour();
          startY = e.clientY;
          triggeredDrag = false;
          global.addEventListener('pointermove', onMove);
          global.addEventListener('pointerup', onUp);
          global.addEventListener('pointercancel', onUp);
        });
      });

      // 6. Controlled Input Sync (Agents Ask bar + Feed Reply bar)
      queryAllScreens('[data-input="ask"]').forEach(function (inp) {
        inp.addEventListener('input', function () { state.askDraft = inp.value; });
      });
      queryAllScreens('[data-input="feed-reply"]').forEach(function (inp) {
        inp.addEventListener('input', function () { state.feedReplyDraft = inp.value; });
      });
    }

    /* ----------------------------------------------------------------------
       Navigation & State Actions
       ---------------------------------------------------------------------- */
    function setHudHidden(hidden) {
      const next = Boolean(hidden);
      if (state.hudHidden === next) return;
      state.hudHidden = next;
      if (next) {
        state.remotePeekOpen = false;
        state.remoteKbdOpen = false;
        state.zoomBarOpen = false;
      }
      // Smooth spring slide in-place if 3-capsule hotbar is mounted (zero DOM flash!)
      const screenEl = getActiveScreenEl();
      const hotbar = screenEl && screenEl.querySelector('[data-hud-hotbar]');
      const reveal = screenEl && screenEl.querySelector('[data-hud-grabber="show"]');
      if (hotbar && reveal) {
        hotbar.classList.toggle('is-hud-hidden', next);
        reveal.classList.toggle('is-visible', next);
        if (next) {
          screenEl.querySelectorAll('.rds-remote-peek-pop, .rds-remote-kbd-overlay, .rds-zoom-bar').forEach(function (el) {
            el.remove();
          });
        }
      } else {
        renderAll(true);
      }
    }

    function setDevice(dev) {
      const next = dev === 'pro' ? 'pro' : 'duo';
      if (state.device === next) return;
      state.device = next;
      state.proLandscape = false;
      state.showQrModal = false;
      renderAll(false);
    }

    function setDuoPosture(posture) {
      state.device = 'duo';
      state.duoPosture = posture;
      if (posture === 'duo-clamshell') {
        state.appOpen = true; // Clamshell showcases the 3D Mini-MacBook Workspace directly
      }
      renderAll(false);
    }

    function handleBack() {
      if (state.showQrModal) {
        state.showQrModal = false;
        renderAll(true);
        return;
      }
      if (state.device === 'duo' && state.duoPosture === 'duo-clamshell') {
        state.duoPosture = 'duo-unfolded';
        state.activeDesktop = null;
        state.activeTab = 'desktops';
        renderAll(false);
        return;
      }
      if (state.activeDesktop) {
        state.activeDesktop = null;
        state.activeTab = 'desktops';
        renderAll(true);
        return;
      }
      if (state.terminalPushed) {
        state.terminalPushed = false;
        state.activeTab = 'agents';
        renderAll(true);
        return;
      }
      if (state.history.length > 0) {
        const prev = state.history.pop();
        state.activeTab = prev.activeTab;
        state.terminalPushed = prev.terminalPushed;
        state.activeDesktop = prev.activeDesktop;
        renderAll(true);
      }
    }

    root.addEventListener('submit', function (e) {
      const form = e.target.closest('[data-form]');
      if (!form) return;
      e.preventDefault();
      yieldTour();
      const kind = form.getAttribute('data-form');

      if (kind === 'ask-agent') {
        const text = (state.askDraft || '').trim();
        if (!text) return;
        const target = state.activeAgent || 'agy';
        const log = state.terminalLog[target] || state.terminalLog.agy;
        log.push({ cls: 'rds-tl-prompt', text: '✦ Ask → ' + target + ' · reflex (94%): ' + text });
        log.push({ cls: 'rds-tl-blue', text: '● Working on "' + text + '" in ~/VCS/reflex…' });
        state.askDraft = '';
        showToast('Routed to ' + target + ' · reflex (94%)');
        if (getActiveMode() !== 'duo-unfolded') {
          pushHistorySnapshot();
          state.terminalPushed = true;
          state.activeTab = 'terminal';
        }
        renderAll(true);
      } else if (kind === 'feed-reply') {
        const text = (state.feedReplyDraft || '').trim();
        if (!text) return;
        const post = state.feedPosts[state.feedIdx];
        post.comments.push({ who: 'You', isAuthor: false, text: text });
        const log = state.terminalLog[post.authorId] || state.terminalLog.agy;
        log.push({ cls: 'rds-tl-green', text: '↩ Feed reply pushed mid-turn: "' + text + '"' });
        state.feedReplyDraft = '';
        state.feedPushedBanner = 'Pushed mid-turn to ' + post.author + ' ✓';
        renderAll(true);
      }
    });

    root.addEventListener('click', function (e) {
      const tourBtn = e.target.closest('[data-action="toggle-tour"]');
      if (tourBtn) {
        if (state.tourRunning) pauseTour();
        else playTour();
        return;
      }

      yieldTour();

      const devBtn = e.target.closest('[data-device]');
      if (devBtn) {
        setDevice(devBtn.getAttribute('data-device'));
        return;
      }

      const keyBtn = e.target.closest('[data-key]');
      if (keyBtn) {
        handleVirtualKey(keyBtn.getAttribute('data-key'));
        return;
      }

      const actEl = e.target.closest('[data-action]');
      if (!actEl) return;
      const act = actEl.getAttribute('data-action');

      switch (act) {
        case 'set-posture':
          setDuoPosture(actEl.getAttribute('data-posture'));
          break;
        case 'hw-home':
          closeReflexToHomeWithSpring();
          break;
        case 'hw-back':
          handleBack();
          break;
        case 'reset-3d':
          state.mobileAngleIdx = 0;
          stage3d.resetOrbit();
          break;
        case 'cycle-3d-angle': {
          const isClamMode = getActiveMode() === 'duo-clamshell';
          const presets = isClamMode
            ? [null, [34, 56], [-34, 56]]
            : [null, [22, 86], [-22, 86]];
          state.mobileAngleIdx = (state.mobileAngleIdx + 1) % presets.length;
          const p = presets[state.mobileAngleIdx];
          if (!p) stage3d.resetOrbit();
          else stage3d.orbitTo(p[0], p[1], true);
          break;
        }
        case 'toggle-rotate':
          state.proLandscape = !state.proLandscape;
          renderAll(false);
          break;
        case 'launch-reflex':
          launchReflexWithSpring(actEl);
          break;
        case 'demo-app':
          showToast('Tap Reflex to launch on ' + (getActiveMode() === 'duo-cover' ? '5.4″ Cover Screen' : 'this screen'));
          break;
        case 'select-tab': {
          const tab = actEl.getAttribute('data-tab');
          if (tab !== state.activeTab || state.terminalPushed) {
            pushHistorySnapshot();
            state.activeTab = tab;
            state.terminalPushed = false;
            state.feedPushedBanner = '';
            renderAll(true);
          }
          break;
        }
        case 'select-agent': {
          const aid = actEl.getAttribute('data-agent');
          state.activeAgent = aid;
          if (getActiveMode() !== 'duo-unfolded') {
            pushHistorySnapshot();
            state.terminalPushed = true;
            state.activeTab = 'terminal';
          } else {
            state.activeTab = 'terminal';
          }
          renderAll(true);
          break;
        }
        case 'switch-term-agent':
          state.activeAgent = actEl.getAttribute('data-agent');
          renderAll(true);
          break;
        case 'filter-agents':
          state.agentFilter = actEl.getAttribute('data-filter');
          renderAll(true);
          break;
        case 'focus-ask': {
          const inp = getActiveScreenEl().querySelector('[data-input="ask"]');
          if (inp) inp.focus();
          break;
        }
        case 'peek-decision':
          handlePeekDecision(actEl.getAttribute('data-decision'));
          break;
        case 'reset-peek':
          state.peekStatus = 'pending';
          renderAll(true);
          break;
        case 'toggle-term-kbd':
          state.termKbdOpen = !state.termKbdOpen;
          renderAll(true);
          break;
        case 'toggle-dictation':
          state.dictOpen = !state.dictOpen;
          if (state.dictOpen) state.termKbdOpen = true;
          renderAll(true);
          break;
        case 'dict-lang': {
          const langs = Object.keys(DICTATION_PHRASES);
          state.dictLang = langs[(langs.indexOf(state.dictLang) + 1) % langs.length];
          renderAll(true);
          break;
        }
        case 'dict-next-phrase':
          state.dictIdx += 1;
          renderAll(true);
          break;
        case 'dict-commit': {
          const phrases = DICTATION_PHRASES[state.dictLang] || DICTATION_PHRASES.English;
          state.terminalDraft = phrases[state.dictIdx % phrases.length];
          state.dictOpen = false;
          showToast('Dictation committed to prompt');
          renderAll(true);
          break;
        }
        case 'dict-submit': {
          const phrases = DICTATION_PHRASES[state.dictLang] || DICTATION_PHRASES.English;
          const p = phrases[state.dictIdx % phrases.length];
          state.dictOpen = false;
          state.dictIdx += 1;
          executeTerminalCommand(p);
          break;
        }
        case 'dict-cancel':
          state.dictOpen = false;
          renderAll(true);
          break;
        case 'quick-cmd':
          executeTerminalCommand(actEl.getAttribute('data-cmd'));
          break;
        case 'feed-step': {
          const d = Number(actEl.getAttribute('data-delta')) || 0;
          state.feedIdx = Math.max(0, Math.min(state.feedPosts.length - 1, state.feedIdx + d));
          state.feedPushedBanner = '';
          renderAll(true);
          break;
        }
        case 'feed-goto':
          state.feedIdx = Number(actEl.getAttribute('data-idx')) || 0;
          state.feedPushedBanner = '';
          renderAll(true);
          break;
        case 'connect-desktop':
          pushHistorySnapshot();
          state.activeDesktop = actEl.getAttribute('data-desktop') || 'mac-studio';
          state.hudHidden = false;
          renderAll(true);
          break;
        case 'exit-desktop':
          state.activeDesktop = null;
          state.hudHidden = false;
          state.activeTab = 'desktops';
          renderAll(true);
          break;
        case 'focus-win':
          state.activeMacWin = actEl.getAttribute('data-win');
          renderAll(true);
          break;
        case 'clam-pin': {
          const pin = actEl.getAttribute('data-pin');
          if (pin === 'vscode') {
            state.clamFocus = 'editor';
          } else {
            state.clamFocus = 'terminal';
            state.clamTerminalAgent = pin;
          }
          renderAll(true);
          break;
        }
        case 'toggle-clam-pad':
          state.clamPadMode = !state.clamPadMode;
          renderAll(true);
          break;
        case 'toggle-fn':
          state.fnActive = !state.fnActive;
          renderAll(true);
          break;
        case 'cycle-display':
          state.displayPresetIdx = (state.displayPresetIdx + 1) % DISPLAY_PRESETS.length;
          showToast('Virtual Display · ' + DISPLAY_PRESETS[state.displayPresetIdx]);
          renderAll(true);
          break;
        case 'toggle-zoom':
          if (state.remoteZoom > 1.02 || state.zoomBarOpen) {
            state.remoteZoom = 1.0;
            state.zoomBarOpen = false;
          } else {
            state.remoteZoom = 2.5;
            state.zoomBarOpen = true;
          }
          renderAll(true);
          break;
        case 'zoom-fit':
          state.remoteZoom = 1.0;
          state.zoomBarOpen = false;
          showToast('Zoom reset · 100% Fit');
          renderAll(true);
          break;
        case 'toggle-mic':
          state.micLive = !state.micLive;
          showToast(state.micLive ? 'Reflex Microphone active on Mac Studio' : 'Mac Microphone turned off');
          renderAll(true);
          break;
        case 'toggle-touch':
          state.touchMode = !state.touchMode;
          showToast(state.touchMode ? 'Direct Touch Mode' : 'Trackpad Pointer Mode');
          renderAll(true);
          break;
        case 'toggle-hud':
          if (actEl._dragHandledAt && (performance.now() - actEl._dragHandledAt) < 500) return;
          setHudHidden(!state.hudHidden);
          break;
        case 'toggle-remote-kbd':
          state.remoteKbdOpen = !state.remoteKbdOpen;
          renderAll(true);
          break;
        case 'toggle-remote-peek':
          state.remotePeekOpen = !state.remotePeekOpen;
          renderAll(true);
          break;
        case 'close-remote-peek':
          state.remotePeekOpen = false;
          renderAll(true);
          break;
        case 'toggle-telemetry':
          state.telemetryOpen = !state.telemetryOpen;
          renderAll(true);
          break;
        case 'toggle-expose':
          state.exposeActive = !state.exposeActive;
          renderAll(true);
          break;
        case 'toggle-spotlight':
          state.spotlightOpen = !state.spotlightOpen;
          renderAll(true);
          break;
        case 'release-drag':
          state.dragLock = false;
          renderAll(true);
          break;
        case 'toggle-drag-lock':
          state.dragLock = !state.dragLock;
          renderAll(true);
          break;
        case 'toggle-pro-remote-kbd':
          state.proRemoteKbd = !state.proRemoteKbd;
          renderAll(true);
          break;
        case 'toggle-app-theme':
          state.appTheme = state.appTheme === 'dark' ? 'light' : 'dark';
          renderAll(true);
          break;
        case 'toggle-left-handed':
          state.leftHanded = !state.leftHanded;
          showToast(state.leftHanded ? 'Left-Handed Controls ON' : 'Right-Handed Controls ON');
          renderAll(true);
          break;
        case 'toggle-haptics':
          state.hapticsEnabled = !state.hapticsEnabled;
          showToast(state.hapticsEnabled ? 'Haptic Detents ON' : 'Haptic Detents OFF');
          renderAll(true);
          break;
        case 'cycle-gate-mode': {
          const order = ['off', 'harmless', 'intent'];
          state.gateMode = order[(order.indexOf(state.gateMode) + 1) % order.length];
          showToast('Permission Guard: ' + state.gateMode);
          renderAll(true);
          break;
        }
        case 'open-qr':
          state.showQrModal = true;
          renderAll(true);
          break;
        case 'close-qr':
          state.showQrModal = false;
          renderAll(true);
          break;
        case 'simulate-pair':
          state.showQrModal = false;
          showToast('Paired Mac Studio over Tailscale HTTPS ✓');
          renderAll(true);
          break;
        case 'toast':
          showToast(actEl.getAttribute('data-msg') || '');
          break;
      }
    });

    // Yield Auto-tour immediately if user starts orbiting in 3D
    elViewport3d.addEventListener('pointerdown', function () {
      yieldTour();
    });

    // Physical Keyboard Bridge (respects focused <input> elements!)
    function onKeyDown(e) {
      const activeTag = document.activeElement && document.activeElement.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey) return;
      if (document.activeElement !== root && !root.contains(document.activeElement)) return;

      const mode = getActiveMode();
      const canType = mode === 'duo-clamshell' ||
        (state.appOpen && (state.activeTab === 'terminal' || state.terminalPushed || state.remoteKbdOpen || state.proRemoteKbd));
      if (!canType) return;

      if (e.key === 'Backspace' || e.key === 'Enter' || e.key === 'Escape' || e.key === ' ' || e.key.length === 1) {
        e.preventDefault();
        yieldTour();
        handleVirtualKey(e.key.length === 1 ? e.key.toLowerCase() : e.key);
      }
    }
    global.addEventListener('keydown', onKeyDown);

    /* ----------------------------------------------------------------------
       Optional Auto-Tour Choreography (Yields Immediately on ANY Interaction)
       ---------------------------------------------------------------------- */
    function clearTourTimers() {
      state.tourTimers.forEach(clearTimeout);
      state.tourTimers = [];
    }

    function pauseTour() {
      clearTourTimers();
      state.tourRunning = false;
      renderTopBar();
    }

    function yieldTour() {
      if (state.tourRunning) pauseTour();
    }

    function scheduleTour(ms, fn) {
      const id = setTimeout(function () {
        if (!state.tourRunning) return;
        fn();
      }, ms);
      state.tourTimers.push(id);
    }

    function playTour() {
      if (prefersReduced) return;
      clearTourTimers();
      state.tourRunning = true;
      renderTopBar();

      const runCycle = function () {
        if (!state.tourRunning) return;
        // 1. Folded Cover Home -> Open Reflex RIGHT ON COVER
        state.device = 'duo';
        state.duoPosture = 'duo-cover';
        state.appOpen = false;
        state.activeDesktop = null;
        state.activeTab = 'agents';
        state.terminalPushed = false;
        renderAll(false);

        scheduleTour(1400, function () { launchReflexWithSpring(null); });
        // 2. Peek into Feed Reels on Cover
        scheduleTour(3400, function () { state.activeTab = 'feed'; renderAll(true); });
        // 3. Physically unfold the iPhone Duo in 3D to 7.6" Dual-Pane!
        scheduleTour(5400, function () { state.activeTab = 'agents'; setDuoPosture('duo-unfolded'); });
        // 4. Launch Live Remote Mac Studio
        scheduleTour(7600, function () { state.activeDesktop = 'mac-studio'; renderAll(true); });
        // 5. Fold into Interactive 3D 90° Clamshell + live KeyDeck typing + Trackpad flip!
        scheduleTour(10200, function () {
          state.clamPadMode = false;
          state.clamFocus = 'editor';
          state.editorTitle = 'Duo ';
          setDuoPosture('duo-clamshell');
        });
        ['r', 'e', 'f', 'l', 'e', 'x'].forEach(function (ch, idx) {
          scheduleTour(11100 + idx * 190, function () {
            if (getActiveMode() === 'duo-clamshell' && !state.clamPadMode) handleVirtualKey(ch);
          });
        });
        scheduleTour(12800, function () {
          state.clamPadMode = true;
          renderAll(true);
        });
        scheduleTour(15200, function () {
          state.clamPadMode = false;
          state.editorTitle = 'Duo Remote';
          if (state.tourRunning) runCycle();
        });
      };

      runCycle();
    }

    // ResizeObserver keeps 3D WebGL & CSS3DRenderer crisp across every viewport width
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(function () { stage3d.resize(); });
      ro.observe(elViewport3d);
    }
    const onResize = function () {
      renderHardwareRail();
      stage3d.resize();
    };
    global.addEventListener('resize', onResize);

    // Initial render
    renderAll(false);
    if (opts.autoTour && !prefersReduced) {
      playTour();
    }

    const api = {
      setDevice: setDevice,
      setPosture: setDuoPosture,
      openApp: function () { launchReflexWithSpring(null); },
      goHome: function () { closeReflexToHomeWithSpring(); },
      goBack: handleBack,
      selectTab: function (tab) {
        state.appOpen = true;
        state.activeDesktop = null;
        state.terminalPushed = false;
        state.activeTab = tab;
        renderAll(true);
      },
      connectDesktop: function (id) {
        state.appOpen = true;
        state.activeDesktop = id || 'mac-studio';
        state.hudHidden = false;
        renderAll(true);
      },
      toggleHud: function (v) {
        setHudHidden(typeof v === 'boolean' ? v : !state.hudHidden);
      },
      setClamTrackpad: function (on) {
        state.clamPadMode = Boolean(on);
        renderAll(true);
      },
      pressKey: handleVirtualKey,
      approvePeek: function (mode) { handlePeekDecision(mode || 'once'); },
      orbitTo: function (az, pol) { stage3d.orbitTo(az, pol); },
      resetOrbit: function () { stage3d.resetOrbit(); },
      playTour: playTour,
      pauseTour: pauseTour,
      getState: function () {
        return {
          device: state.device,
          posture: getActiveMode(),
          appOpen: state.appOpen,
          activeTab: state.activeTab,
          activeDesktop: state.activeDesktop,
          hudHidden: state.hudHidden,
          peekStatus: state.peekStatus,
          clamPadMode: state.clamPadMode,
          three: stage3d.getState()
        };
      },
      destroy: function () {
        clearTourTimers();
        if (ro) ro.disconnect();
        global.removeEventListener('resize', onResize);
        global.removeEventListener('keydown', onKeyDown);
        stage3d.destroy();
      }
    };

    container._rdsInstance = api;
    return api;
  }

  global.mountReflexDuoSim = mountReflexDuoSim;

  function autoMount() {
    const nodes = document.querySelectorAll('[data-reflex-duo-sim], #reflex-duo-sim');
    nodes.forEach(function (el) {
      if (el.dataset.rdsMounted === '1') return;
      mountReflexDuoSim(el, {
        device: el.getAttribute('data-device') || 'duo',
        posture: el.getAttribute('data-posture') || 'duo-cover',
        autoTour: el.getAttribute('data-auto-tour') === 'true'
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoMount);
  } else {
    autoMount();
  }
})(window);
