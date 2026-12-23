/* ==========================================================================
   Reflex Interactive 3D Three.js Free-Roam Full-App Simulator
   iPhone Duo (5.4" Cover · 7.6" Unfolded · 90° 3D Clamshell) & iPhone 18 Pro Max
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
    spark: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5l1.9 5.6L19.5 12l-5.6 1.9L12 19.5l-1.9-5.6L4.5 12l5.6-1.9L12 4.5z"/></svg>',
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
    profiles: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c1.5-3.4 4.2-5 7-5s5.5 1.6 7 5"/></svg>',
    server: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><circle cx="7" cy="7" r="1" fill="currentColor"/><circle cx="7" cy="17" r="1" fill="currentColor"/></svg>',
    more: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
    chevDown: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="6 9 12 15 18 9"/></svg>',
    chevUp: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="18 15 12 9 6 15"/></svg>',
    chevLeft: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="15 18 9 12 15 6"/></svg>',
    chevRight: '<svg width="8" height="12" viewBox="0 0 8 13" fill="none" aria-hidden="true"><path d="m1.5 1.5 5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    monitor: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M8 20h8M12 16.5V20"/></svg>',
    userCircle: '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="9.5" r="2.8"/><path d="M7.4 18.2c1.1-2.1 2.8-3.1 4.6-3.1s3.5 1 4.6 3.1"/></svg>',
    bubble: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3C6.8 3 2.5 6.7 2.5 11.3c0 2.5 1.3 4.8 3.4 6.3-.3 1.4-1 2.7-1.9 3.6 2-.1 3.9-.8 5.2-1.7.9.2 1.8.3 2.8.3 5.2 0 9.5-3.7 9.5-8.5S17.2 3 12 3z"/></svg>',
    heart: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>',
    heartFill: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>',
    eye: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/></svg>',
    eyeSlash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.6 10.6 0 0 1 12 18.5C5.8 18.5 2 12 2 12a18.2 18.2 0 0 1 5.06-5.24"/><path d="M9.9 4.4A10.4 10.4 0 0 1 12 4.2c6.2 0 10 6.5 10 6.5a18 18 0 0 1-2.16 2.9"/><line x1="2" y1="2" x2="22" y2="22"/></svg>',
    play: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
    pause: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>',
    sendArrow: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="6 11 12 5 18 11"/></svg>',
    cellBars: '<svg width="15" height="10" viewBox="0 0 16 11" fill="currentColor" aria-hidden="true"><rect x="0.5" y="6.8" width="2.6" height="3.7" rx="0.9"/><rect x="4.5" y="4.9" width="2.6" height="5.6" rx="0.9"/><rect x="8.5" y="2.7" width="2.6" height="7.8" rx="0.9"/><rect x="12.5" y="0.6" width="2.6" height="9.9" rx="0.9"/></svg>',
    wifiBar: '<svg width="14" height="10" viewBox="0 0 16 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" aria-hidden="true"><path d="M1.4 4.2a9.8 9.8 0 0 1 13.2 0"/><path d="M4.0 6.9a6.0 6.0 0 0 1 8.0 0"/><path d="M6.5 9.4a2.4 2.4 0 0 1 3.0 0"/><circle cx="8" cy="10.9" r="1.05" fill="currentColor" stroke="none"/></svg>',
    battery94: '<svg width="24" height="11" viewBox="0 0 26 12" fill="none" aria-hidden="true"><rect x="0.75" y="0.9" width="21.5" height="10.2" rx="2.9" stroke="currentColor" stroke-opacity="0.48" stroke-width="1.2"/><rect x="2.4" y="2.55" width="17.1" height="6.9" rx="1.5" fill="currentColor"/><path d="M23.5 4.2v3.6c.8-.3 1.3-.95 1.3-1.8s-.5-1.5-1.3-1.8z" fill="currentColor" fill-opacity="0.52"/></svg>',
    macCursor: '<svg viewBox="0 0 20 24" width="20" height="24"><path d="M3 2 L3 19.5 L7.6 15.2 L10.8 21.8 L13.4 20.5 L10.3 14.1 L16.5 14.1 Z" fill="#101218" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg>'
  };

  /* Real Harness Logo Registry (1:1 Parity with macOS, Web, iOS & Android) */
  const HARNESS_LOGOS = {
    agy:      { file: 'assets/logos/agy.png',      mono: false },
    claude:   { file: 'assets/logos/claude.png',   mono: false },
    codex:    { file: 'assets/logos/codex.png',    mono: false },
    pi:       { file: 'assets/logos/pi.png',       mono: false },
    opencode: { file: 'assets/logos/opencode.png', mono: true  }
  };
  const _preloadedLogos = {};

  function preloadHarnessLogos() {
    Object.keys(HARNESS_LOGOS).forEach(function (k) {
      if (_preloadedLogos[k]) return;
      try {
        const img = new Image();
        img.decoding = 'sync';
        img.src = assetUrl(HARNESS_LOGOS[k].file);
        _preloadedLogos[k] = img;
      } catch (_) {}
    });
  }

  function getHarnessLogoMeta(harness) {
    return HARNESS_LOGOS[harness] || HARNESS_LOGOS.agy;
  }

  function renderHarnessLogoTile(harness, sizeCls) {
    const meta = getHarnessLogoMeta(harness);
    return '<span class="rds-hlogo' + (sizeCls ? ' ' + sizeCls : '') + '">' +
      '<img class="' + (meta.mono ? 'is-mono' : '') + '" src="' + assetUrl(meta.file) + '" alt="' + escapeHtml(harness || 'agent') + '" decoding="sync" loading="eager">' +
    '</span>';
  }

  function renderHarnessInlineLogo(harness, extraCls) {
    const meta = getHarnessLogoMeta(harness);
    const cls = ['rds-plogo'];
    if (meta.mono) cls.push('is-mono');
    if (extraCls) cls.push(extraCls);
    return '<img class="' + cls.join(' ') + '" src="' + assetUrl(meta.file) + '" alt="" decoding="sync" loading="eager">';
  }

  let _svgUid = 0;

  function renderMountainsSvg() {
    const u = ++_svgUid;
    return '<svg viewBox="0 0 800 560" preserveAspectRatio="none"><defs>' +
      '<linearGradient id="rdsM1_' + u + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2b3158" stop-opacity="0.55"/><stop offset="100%" stop-color="#0f1426" stop-opacity="0.92"/></linearGradient>' +
      '<linearGradient id="rdsM2_' + u + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1e2444" stop-opacity="0.72"/><stop offset="100%" stop-color="#0b0e1c" stop-opacity="0.96"/></linearGradient>' +
      '</defs>' +
      '<path d="M0 320 Q120 250 240 285 T510 235 T800 275 L800 560 L0 560 Z" fill="url(#rdsM1_' + u + ')"/>' +
      '<path d="M0 385 Q170 315 330 355 T640 310 T800 345 L800 560 L0 560 Z" fill="url(#rdsM2_' + u + ')"/>' +
      '<ellipse cx="220" cy="245" rx="220" ry="38" fill="rgba(255,190,145,0.14)"/>' +
      '<ellipse cx="590" cy="275" rx="260" ry="32" fill="rgba(145,168,255,0.12)"/></svg>';
  }

  /* Unique-ID Scoped Sculpted iOS 27 Indigo Wave Wallpaper (Cover/Pro + Wide 7.6" Unfolded)
     Every instance receives unique gradient IDs so hidden CSS3D screens never break url(#id) paint servers! */
  function renderDuoWallpaperSvg(isWide) {
    const u = ++_svgUid;
    if (isWide) {
      return '<svg viewBox="0 0 808 588" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
        '<defs>' +
          '<linearGradient id="dwb_' + u + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#060812"/><stop offset="42%" stop-color="#10142a"/><stop offset="100%" stop-color="#1a1f40"/></linearGradient>' +
          '<radialGradient id="dwtr_' + u + '" cx="76%" cy="16%" r="58%"><stop offset="0%" stop-color="#5863a4" stop-opacity="0.86"/><stop offset="46%" stop-color="#272c54" stop-opacity="0.68"/><stop offset="100%" stop-color="#080a16" stop-opacity="0"/></radialGradient>' +
          '<radialGradient id="dwtl_' + u + '" cx="22%" cy="84%" r="54%"><stop offset="0%" stop-color="#485392" stop-opacity="0.62"/><stop offset="52%" stop-color="#1d2244" stop-opacity="0.42"/><stop offset="100%" stop-color="#070913" stop-opacity="0"/></radialGradient>' +
          '<linearGradient id="dwlt_' + u + '" x1="0" y1="0" x2="1" y2="0.82"><stop offset="0%" stop-color="#13172e"/><stop offset="56%" stop-color="#2e3564"/><stop offset="100%" stop-color="#0b0d1c"/></linearGradient>' +
          '<linearGradient id="dwmf_' + u + '" x1="0.06" y1="0.18" x2="0.94" y2="0.82"><stop offset="0%" stop-color="#080a14"/><stop offset="32%" stop-color="#1d2246"/><stop offset="68%" stop-color="#424a82"/><stop offset="100%" stop-color="#12162e"/></linearGradient>' +
          '<linearGradient id="dwlw_' + u + '" x1="0.12" y1="0.18" x2="0.90" y2="0.94"><stop offset="0%" stop-color="#090b17"/><stop offset="40%" stop-color="#222850"/><stop offset="74%" stop-color="#4f5996"/><stop offset="100%" stop-color="#1a2042"/></linearGradient>' +
          '<linearGradient id="dwbl_' + u + '" x1="0" y1="0.1" x2="0.95" y2="0.9"><stop offset="0%" stop-color="#12162d"/><stop offset="44%" stop-color="#384178"/><stop offset="84%" stop-color="#5d68a8"/><stop offset="100%" stop-color="#242a52"/></linearGradient>' +
          '<linearGradient id="dwrb_' + u + '" x1="0" y1="0" x2="1" y2="0.28"><stop offset="0%" stop-color="rgba(165,178,242,0.06)"/><stop offset="34%" stop-color="rgba(220,230,255,0.48)"/><stop offset="68%" stop-color="rgba(192,204,255,0.40)"/><stop offset="100%" stop-color="rgba(145,158,225,0.08)"/></linearGradient>' +
          '<linearGradient id="dwrs_' + u + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="rgba(186,198,255,0.10)"/><stop offset="50%" stop-color="rgba(216,226,255,0.36)"/><stop offset="100%" stop-color="rgba(130,142,212,0.06)"/></linearGradient>' +
        '</defs>' +
        '<rect width="808" height="588" fill="url(#dwb_' + u + ')"/>' +
        '<rect width="808" height="588" fill="url(#dwtr_' + u + ')"/>' +
        '<rect width="808" height="588" fill="url(#dwtl_' + u + ')"/>' +
        '<path d="M-20 -14 L320 -14 C394 26 402 108 322 158 C234 214 96 218 -20 264 Z" fill="url(#dwlt_' + u + ')" opacity="0.93"/>' +
        '<path d="M308 -10 C388 30 398 110 318 160 C230 216 92 220 -20 264" fill="none" stroke="url(#dwrs_' + u + ')" stroke-width="2.4"/>' +
        '<path d="M828 112 C692 162 492 184 266 232 C112 264 24 294 -20 322 L-20 232 C126 188 306 168 456 118 C606 68 738 22 828 -10 Z" fill="url(#dwmf_' + u + ')" opacity="0.94"/>' +
        '<path d="M828 84 C692 146 482 178 250 226 C106 256 22 286 -20 314" fill="none" stroke="url(#dwrb_' + u + ')" stroke-width="2.0"/>' +
        '<path d="M-20 302 C142 246 364 266 568 298 C686 318 756 318 828 268 L828 394 C676 430 486 456 286 504 C132 542 36 574 -20 612 Z" fill="url(#dwlw_' + u + ')"/>' +
        '<path d="M-18 302 C144 248 368 268 570 298 C688 316 758 314 826 264" fill="none" stroke="url(#dwrb_' + u + ')" stroke-width="2.0"/>' +
        '<path d="M-20 536 C96 442 292 396 498 362 C644 338 746 308 828 240 L828 604 L-20 604 Z" fill="url(#dwb_' + u + ')" opacity="0.88"/>' +
        '<path d="M-18 538 C98 444 294 398 500 364 C646 340 748 308 828 238" fill="none" stroke="url(#dwrb_' + u + ')" stroke-width="2.1"/>' +
        '<path d="M446 604 C382 540 424 470 562 414 C666 372 752 338 828 296 L828 604 Z" fill="url(#dwbl_' + u + ')" opacity="0.92"/>' +
        '<path d="M446 604 C382 540 424 470 562 414 C666 372 752 338 828 296" fill="none" stroke="url(#dwrb_' + u + ')" stroke-width="1.9"/>' +
      '</svg>';
    }
    return '<svg viewBox="0 0 412 600" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
      '<defs>' +
        '<linearGradient id="dwBase_' + u + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#070913"/><stop offset="44%" stop-color="#111428"/><stop offset="100%" stop-color="#191d3a"/></linearGradient>' +
        '<radialGradient id="dwTopRight_' + u + '" cx="78%" cy="15%" r="62%"><stop offset="0%" stop-color="#525a92" stop-opacity="0.82"/><stop offset="48%" stop-color="#25294c" stop-opacity="0.68"/><stop offset="100%" stop-color="#080a16" stop-opacity="0"/></radialGradient>' +
        '<linearGradient id="dwLobeTop_' + u + '" x1="0" y1="0" x2="1" y2="0.85"><stop offset="0%" stop-color="#14172d"/><stop offset="60%" stop-color="#2a2f57"/><stop offset="100%" stop-color="#0a0c19"/></linearGradient>' +
        '<linearGradient id="dwMidFold_' + u + '" x1="0.1" y1="0.15" x2="0.95" y2="0.85"><stop offset="0%" stop-color="#070912"/><stop offset="34%" stop-color="#1b1f3d"/><stop offset="70%" stop-color="#3a4170"/><stop offset="100%" stop-color="#111429"/></linearGradient>' +
        '<linearGradient id="dwLowWave_' + u + '" x1="0.15" y1="0.2" x2="0.88" y2="0.95"><stop offset="0%" stop-color="#080a15"/><stop offset="44%" stop-color="#1e2345"/><stop offset="76%" stop-color="#485086"/><stop offset="100%" stop-color="#191e3c"/></linearGradient>' +
        '<linearGradient id="dwBottomLobe_' + u + '" x1="0" y1="0.1" x2="0.95" y2="0.9"><stop offset="0%" stop-color="#111428"/><stop offset="45%" stop-color="#353d6c"/><stop offset="85%" stop-color="#576098"/><stop offset="100%" stop-color="#24294c"/></linearGradient>' +
        '<linearGradient id="dwRimBright_' + u + '" x1="0" y1="0" x2="1" y2="0.3"><stop offset="0%" stop-color="rgba(160,172,235,0.04)"/><stop offset="38%" stop-color="rgba(216,225,255,0.44)"/><stop offset="72%" stop-color="rgba(188,198,255,0.36)"/><stop offset="100%" stop-color="rgba(140,152,216,0.08)"/></linearGradient>' +
        '<linearGradient id="dwRimSoft_' + u + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="rgba(182,194,252,0.08)"/><stop offset="50%" stop-color="rgba(210,220,255,0.34)"/><stop offset="100%" stop-color="rgba(125,136,204,0.05)"/></linearGradient>' +
      '</defs>' +
      '<rect width="412" height="600" fill="url(#dwBase_' + u + ')"/>' +
      '<rect width="412" height="600" fill="url(#dwTopRight_' + u + ')"/>' +
      '<path d="M-12 -10 L178 -10 C222 18 228 92 178 138 C126 184 48 186 -12 224 Z" fill="url(#dwLobeTop_' + u + ')" opacity="0.92"/>' +
      '<path d="M168 -8 C218 24 226 94 176 140 C124 186 46 188 -12 224" fill="none" stroke="url(#dwRimSoft_' + u + ')" stroke-width="2.2"/>' +
      '<path d="M424 148 C355 186 245 202 128 242 C48 269 10 294 -12 316 L-12 228 C64 190 156 176 232 132 C310 88 378 44 424 12 Z" fill="url(#dwMidFold_' + u + ')" opacity="0.94"/>' +
      '<path d="M424 108 C354 168 238 194 116 236 C46 260 8 286 -12 310" fill="none" stroke="url(#dwRimBright_' + u + ')" stroke-width="1.8"/>' +
      '<path d="M-14 294 C70 250 185 268 292 298 C354 316 392 318 426 278 L426 392 C348 424 248 446 146 492 C66 528 18 564 -14 612 Z" fill="url(#dwLowWave_' + u + ')"/>' +
      '<path d="M-12 294 C72 252 188 270 294 298 C354 314 394 314 424 274" fill="none" stroke="url(#dwRimBright_' + u + ')" stroke-width="1.8"/>' +
      '<path d="M-12 536 C46 446 146 404 252 372 C328 349 382 320 424 256 L424 612 L-12 612 Z" fill="url(#dwBase_' + u + ')" opacity="0.9"/>' +
      '<path d="M-10 538 C48 448 148 406 254 374 C330 351 384 320 424 254" fill="none" stroke="url(#dwRimBright_' + u + ')" stroke-width="2"/>' +
      '<path d="M226 612 C188 552 212 486 286 432 C340 392 384 358 424 318 L424 612 Z" fill="url(#dwBottomLobe_' + u + ')" opacity="0.92"/>' +
      '<path d="M226 612 C188 552 212 486 286 432 C340 392 384 358 424 318" fill="none" stroke="url(#dwRimBright_' + u + ')" stroke-width="1.7"/>' +
    '</svg>';
  }

  function renderIosStatusIcons(opts) {
    const o = opts || {};
    return (
      '<span class="rds-ios-status-right" data-ios-status-icons>' +
        IC.cellBars +
        (o.fiveG ? '<span class="rds-sb-5g">5G</span>' : IC.wifiBar) +
        IC.battery94 +
      '</span>'
    );
  }

  function statusRingSvg(cls) {
    return (
      '<svg class="' + cls + '" viewBox="0 0 44 44" fill="none" aria-hidden="true">' +
        '<path d="M 10.6 32.8 A 16 16 0 1 1 33.4 32.8" stroke="currentColor" stroke-opacity="0.18" stroke-width="2.9" stroke-linecap="round"/>' +
        '<path d="M 10.6 32.8 A 16 16 0 0 1 17.6 6.6" stroke="#32d74b" stroke-width="2.9" stroke-linecap="round"/>' +
        '<path d="M 26.4 6.6 A 16 16 0 0 1 33.4 32.8" stroke="#32d74b" stroke-width="2.9" stroke-linecap="round"/>' +
        '<path d="M 23.0 3.0 L 18.8 9.0 H 21.8 L 20.6 13.6 L 25.2 7.5 H 22.1 Z" fill="#32d74b"/>' +
        '<path d="M 15.0 21.2 A 9.6 9.6 0 0 1 29.0 21.2" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>' +
        '<path d="M 17.7 24.1 A 5.8 5.8 0 0 1 26.3 24.1" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>' +
        '<circle cx="22.0" cy="27.2" r="1.6" fill="currentColor"/>' +
        '<circle cx="14.7" cy="36.2" r="1.55" fill="currentColor"/>' +
        '<circle cx="18.3" cy="37.7" r="1.55" fill="currentColor"/>' +
        '<circle cx="22.0" cy="38.2" r="1.55" fill="currentColor"/>' +
        '<circle cx="25.7" cy="37.7" r="1.55" fill="currentColor"/>' +
        '<circle cx="29.3" cy="36.2" r="1.55" fill="currentColor" fill-opacity="0.42"/>' +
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
      case 'health': {
        const u = ++_svgUid;
        return '<svg width="54" height="54" viewBox="0 0 56 56"><defs><linearGradient id="hG_' + u + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ff6688"/><stop offset="100%" stop-color="#ff2550"/></linearGradient></defs><path d="M36 28.5c-1.4-1.4-11.5-8.2-11.5-14.2 0-3.5 2.7-6.3 6.2-6.3 2.1 0 4.1 1.1 5.3 2.8 1.2-1.7 3.2-2.8 5.3-2.8 3.5 0 6.2 2.8 6.2 6.3 0 6-10.1 12.8-11.5 14.2z" fill="url(#hG_' + u + ')"/></svg>';
      }
      case 'wallet':
        return '<svg width="40" height="40" viewBox="0 0 44 44"><rect x="5" y="9" width="34" height="26" rx="5.5" fill="#2c2e34" stroke="rgba(255,255,255,0.14)"/><rect x="7" y="11" width="30" height="8" rx="2.5" fill="#32ade6"/><rect x="7" y="14.5" width="30" height="8" rx="2.5" fill="#ffd60a"/><rect x="7" y="18" width="30" height="8" rx="2.5" fill="#ff453a"/><path d="M7 22 H16.5 C17.5 24.4 19.6 25.8 22 25.8 C24.4 25.8 26.5 24.4 27.5 22 H37 V31 C37 32.7 35.7 34 34 34 H10 C8.3 34 7 32.7 7 31 Z" fill="#e8d8c8"/></svg>';
      case 'siri': {
        const u = ++_svgUid;
        return '<svg width="42" height="42" viewBox="0 0 44 44"><defs><radialGradient id="siriB_' + u + '" cx="44%" cy="32%" r="62%"><stop offset="0%" stop-color="#3c4252"/><stop offset="38%" stop-color="#141822"/><stop offset="68%" stop-color="#8b95ab"/><stop offset="100%" stop-color="#dce2ee"/></radialGradient></defs><circle cx="22" cy="22" r="18.5" fill="url(#siriB_' + u + ')"/><path d="M5.5 21 C12 18.5 18 25.5 26 23 C31.5 21.3 35.5 18 39 20.5" fill="none" stroke="#8fd3ff" stroke-width="2.8" stroke-linecap="round"/></svg>';
      }
      case 'settings':
        return '<svg width="40" height="40" viewBox="0 0 44 44" fill="none"><circle cx="22" cy="22" r="15.5" stroke="#e5e7eb" stroke-width="3.2" stroke-dasharray="2.4 2.45"/><circle cx="22" cy="22" r="11.5" stroke="#d1d5db" stroke-width="2"/><circle cx="22" cy="22" r="4" fill="#6b7280" stroke="#e5e7eb" stroke-width="2"/></svg>';
      case 'safari': {
        const u = ++_svgUid;
        return '<svg width="40" height="40" viewBox="0 0 44 44"><defs><linearGradient id="safB_' + u + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38b6ff"/><stop offset="100%" stop-color="#0b66f5"/></linearGradient></defs><circle cx="22" cy="22" r="18.5" fill="url(#safB_' + u + ')"/><circle cx="22" cy="22" r="16" fill="none" stroke="rgba(255,255,255,0.62)" stroke-width="1.3" stroke-dasharray="1.1 2.25"/><polygon points="31.5,12.5 24.4,24.4 19.6,19.6" fill="#ff3b30"/><polygon points="12.5,31.5 19.6,19.6 24.4,24.4" fill="#ffffff"/></svg>';
      }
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
     Three.js 3D Physical Hardware Stage (WebGL + Synced CSS3DRenderer +
     Layer 3 High-DPI GLSL SDF Bezel & Spatial Hinge Optical Veil Overlay)
     1 Three.js world unit == 1 CSS pixel -> mathematically exact alignment!
     - 1:1 Apple iPhone Duo back: Horizontal Dual-Camera Pill Plateau half +
       Glossy 5.4" Ceramic Shield 2 Cover Display half (vertical selfie pill!)
     - 1:1 Apple iPhone 18 Pro back: Full-width Pro 3-lens plateau (left) +
       Flash/LiDAR (right) + rectangular Ceramic Shield 2 inset panel
     - Custom Apple Product Studio HDR Softbox PMREM Environment
     - Per-pixel GLSL SDF concentric bezels (`sdRoundedBox4` + `fwidth` AA)
       with mirror-polished Grade-5 Titanium chamfer + Fresnel glass rim
     - High-DPI WebGL GLSL Spatial Hinge Optical Veil (ZERO CSS 3D blur!)
     ------------------------------------------------------------------------ */
  function createThreeStage(viewportEl, screens, onOrbitChange) {
    const ctx = {
      ready: false,
      fallback: false,
      THREE: null,
      webgl: null,
      overlayWebgl: null,
      css3d: null,
      scene: null,
      overlayScene: null,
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
      manualScrubbing: false,

      // Live optical hinge veil state (for telemetry & verification)
      foldBlurPx: 0,
      spatialBlurPx: 0,
      hingeOpticsFactor: 0,

      // Camera smooth tween state
      camGoalPos: null,
      camGoalTarget: null,
      camTweening: false,
      defaultCamPos: null,
      defaultCamTarget: null,
      isOrbited: false,
      lastReportedOrbited: false,
      lastReportedAngle: -1,

      // Scene groups & hardware flags
      duoBookGroup: null,
      bookLeftPivot: null,
      bookRightPivot: null,
      bookLeftMesh: null,
      bookSpineMesh: null,
      bookKnuckles: [],
      duoClamGroup: null,
      clamTopPivot: null,
      proGroup: null,
      shadowMesh: null,
      cssObjs: {},
      ovBezels: {},
      ovOptics: {},
      ovBookGroup: null,
      ovLeftPivot: null,
      ovLeftInner: null,
      ovClamGroup: null,
      ovClamTopPivot: null,
      ovProGroup: null,
      screenEls: screens,
      onAngleTick: null,
      onFoldNeedSnapshot: null,
      foldSnapshotActive: false
    };

    /* True Circular-Arc Concentric Rounded-Rectangle Slab Geometry (0.00px match to GLSL sdRoundedBox4!)
       radii = [TL, TR, BR, BL] outer XY corner radii; centered at (0,0,0) with total Z depth = thickness.
       Optional holes = [{ x, y, r }] mill true physical circular cavities right through the slab! */
    function makeRoundedSlabGeo(THREE, w, h, thickness, radii, bevel, holes, bevelSegs) {
      const bev = typeof bevel === 'number' ? bevel : 1.5;
      const bSegs = typeof bevelSegs === 'number' ? bevelSegs : 5;
      const bw = w - bev * 2;
      const bh = h - bev * 2;
      const hw = bw / 2;
      const hh = bh / 2;
      const r = Array.isArray(radii) ? radii : [radii, radii, radii, radii];
      const maxR = Math.min(hw, hh) - 0.4;
      const tl = Math.max(0.4, Math.min(maxR, r[0] - bev));
      const tr = Math.max(0.4, Math.min(maxR, r[1] - bev));
      const br = Math.max(0.4, Math.min(maxR, r[2] - bev));
      const bl = Math.max(0.4, Math.min(maxR, r[3] - bev));

      const shape = new THREE.Shape();
      shape.moveTo(-hw + bl, -hh);
      shape.lineTo(hw - br, -hh);
      shape.absarc(hw - br, -hh + br, br, -Math.PI / 2, 0, false);
      shape.lineTo(hw, hh - tr);
      shape.absarc(hw - tr, hh - tr, tr, 0, Math.PI / 2, false);
      shape.lineTo(-hw + tl, hh);
      shape.absarc(-hw + tl, hh - tl, tl, Math.PI / 2, Math.PI, false);
      shape.lineTo(-hw, -hh + bl);
      shape.absarc(-hw + bl, -hh + bl, bl, Math.PI, Math.PI * 1.5, false);

      if (holes && holes.length) {
        for (let hi = 0; hi < holes.length; hi++) {
          const hSpec = holes[hi];
          const hole = new THREE.Shape();
          // Expand hole radius by bev so ExtrudeGeometry's inward bevel clears exact hSpec.r!
          hole.absarc(hSpec.x, hSpec.y, hSpec.r + bev, 0, Math.PI * 2, true);
          shape.holes.push(hole);
        }
      }

      const coreDepth = Math.max(0.3, thickness - bev * 2);
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: coreDepth,
        bevelEnabled: bev > 0,
        bevelThickness: bev,
        bevelSize: bev,
        bevelSegments: bSegs,
        curveSegments: holes && holes.length ? 16 : 28
      });
      geo.translate(0, 0, -coreDepth / 2);
      geo.computeVertexNormals();
      return geo;
    }

    /* Seamless 360° Revolved 3D Lathe Profile Geometry around local +Z axis.
       profilePts = [[radius_0, z_0], [radius_1, z_1], ...]
       Normal rule: as j increases, (-dz, +dr) points outward (inner bore UP -> lip OUT -> outer wall DOWN;
       convex dome apex -> rim). Seam normals are averaged across theta=0/2PI for 0.00 seam artifacts! */
    function makeLatheProfileGeo(THREE, profilePts, radialSegs) {
      const segs = radialSegs || 48;
      const rows = profilePts.length - 1;
      const geo = new THREE.CylinderGeometry(1, 1, 1, segs, rows, true);
      const pos = geo.attributes.position;
      const stride = segs + 1;
      for (let j = 0; j <= rows; j++) {
        const rad = profilePts[j][0];
        const zVal = profilePts[j][1];
        for (let i = 0; i <= segs; i++) {
          const idx = j * stride + i;
          const theta = (i / segs) * Math.PI * 2;
          pos.setXYZ(idx, Math.cos(theta) * rad, Math.sin(theta) * rad, zVal);
        }
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      // Stitch UV seam normals smoothly & enforce pure (0,0,1) normal at spherical apexes
      const nrm = geo.attributes.normal;
      for (let j = 0; j <= rows; j++) {
        const rad = profilePts[j][0];
        if (rad < 0.025) {
          for (let i = 0; i <= segs; i++) {
            nrm.setXYZ(j * stride + i, 0, 0, 1);
          }
          continue;
        }
        const i0 = j * stride;
        const iN = j * stride + segs;
        let nx = nrm.getX(i0) + nrm.getX(iN);
        let ny = nrm.getY(i0) + nrm.getY(iN);
        let nz = nrm.getZ(i0) + nrm.getZ(iN);
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;
        nrm.setXYZ(i0, nx, ny, nz);
        nrm.setXYZ(iN, nx, ny, nz);
      }
      nrm.needsUpdate = true;
      return geo;
    }

    /* Custom Apple Product Studio HDR Softbox Environment (PMREM)
       Dark studio negative-fill + overhead strip lightbox + crisp cool/warm rim softboxes! */
    function createAppleStudioEnv(THREE, webgl) {
      const envScene = new THREE.Scene();
      const disposables = [];
      const track = function (obj) { disposables.push(obj); return obj; };

      // Deep dark studio cyclorama enclosure (authentic Apple negative-fill contrast!)
      const domeGeo = track(new THREE.BoxGeometry(80, 60, 80));
      const domeMat = track(new THREE.MeshBasicMaterial({ color: 0x05080f, side: THREE.DoubleSide }));
      envScene.add(new THREE.Mesh(domeGeo, domeMat));

      const addSoftbox = function (w, h, colorRgb, pos, lookTarget) {
        const g = track(new THREE.PlaneGeometry(w, h));
        const m = track(new THREE.MeshBasicMaterial({
          color: new THREE.Color(colorRgb[0], colorRgb[1], colorRgb[2]),
          side: THREE.DoubleSide
        }));
        const mesh = new THREE.Mesh(g, m);
        mesh.position.set(pos[0], pos[1], pos[2]);
        mesh.lookAt(lookTarget[0], lookTarget[1], lookTarget[2]);
        envScene.add(mesh);
      };

      // 1. Overhead long Apple studio strip softbox (front-top sweep across rails & lenses)
      addSoftbox(42, 9, [4.6, 4.9, 5.4], [2, 24, 14], [0, 0, 0]);
      // 2. Crisp rear-top overhead strip softbox (sculpts Dual-Camera pill & Pro plateau shoulders!)
      addSoftbox(44, 7.5, [4.8, 5.1, 5.7], [-4, 23, -15], [0, 0, 0]);
      // 3. Tall left cool-silver rim softbox (gleaming vertical mirror highlight on hinge & titanium rail)
      addSoftbox(7, 34, [3.5, 4.1, 5.2], [-28, 4, 8], [0, 0, 0]);
      // 4. Tall right warm-neutral edge softbox (contrasting studio reflection band on right rail)
      addSoftbox(8, 32, [3.3, 3.4, 3.8], [28, 2, -6], [0, 0, 0]);
      // 5. Rear-left studio key softbox (rolls smooth satin light across Night Sky matte rear glass!)
      addSoftbox(20, 22, [2.4, 2.75, 3.35], [-18, 10, -26], [0, 0, 0]);
      // 6. Rear-right subtle cool grazing rim strip (catches lens chamfers & Pro Ceramic Shield seam)
      addSoftbox(8, 26, [2.1, 2.5, 3.3], [22, -4, -22], [0, 0, 0]);
      // 7. Front-right subtle fill softbox (gentle specular sheen on front glass & buttons)
      addSoftbox(16, 18, [1.5, 1.7, 2.1], [20, -4, 24], [0, 0, 0]);
      // 8. Soft studio floor bounce (lifts underside USB-C port & bottom chamfer cleanly)
      addSoftbox(34, 34, [0.42, 0.52, 0.72], [0, -24, 0], [0, 0, 0]);
      // 9. Dark negative-fill contrast flags (creates crisp dark bands between mirror reflections!)
      addSoftbox(10, 32, [0.015, 0.02, 0.035], [-16, 0, 22], [0, 0, 0]);
      addSoftbox(10, 32, [0.015, 0.02, 0.035], [16, 0, 22], [0, 0, 0]);
      addSoftbox(14, 32, [0.01, 0.014, 0.025], [8, -6, -28], [0, 0, 0]);

      const pmrem = new THREE.PMREMGenerator(webgl);
      const rt = pmrem.fromScene(envScene, 0.032);
      pmrem.dispose();
      disposables.forEach(function (d) { d.dispose && d.dispose(); });
      return rt.texture;
    }

    /* GLSL Shared Helper: Analytical Studio Softbox Environment + Concentric Rounded-Box SDF */
    const GLSL_SDF_LIB =
      'float sdRoundedBox4(vec2 p, vec2 b, vec2 rRight, vec2 rLeft) {\n' +
      '  vec2 rr = (p.x > 0.0) ? rRight : rLeft;\n' +
      '  float rad = (p.y > 0.0) ? rr.x : rr.y;\n' +
      '  vec2 q = abs(p) - b + rad;\n' +
      '  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - rad;\n' +
      '}\n' +
      'vec3 evalAppleStudioEnv(vec3 r) {\n' +
      '  vec3 d = normalize(r);\n' +
      '  // Dark studio negative-fill gradient\n' +
      '  vec3 env = mix(vec3(0.035, 0.050, 0.085), vec3(0.10, 0.14, 0.22), smoothstep(-0.6, 0.85, d.y));\n' +
      '  // Overhead white strip softbox (continuous metallic gleam across top rail & concentric corners)\n' +
      '  float stripTop = smoothstep(0.42, 0.90, d.y) * smoothstep(0.85, 0.06, abs(d.z - 0.26));\n' +
      '  env += vec3(0.94, 0.97, 1.0) * stripTop * 1.32;\n' +
      '  // Left cool-silver vertical rim strip\n' +
      '  float stripL = smoothstep(0.58, 0.95, -d.x) * smoothstep(0.78, 0.08, abs(d.y - 0.12));\n' +
      '  env += vec3(0.74, 0.84, 1.0) * stripL * 0.98;\n' +
      '  // Right crisp neutral-silver rim strip\n' +
      '  float stripR = smoothstep(0.60, 0.95, d.x) * smoothstep(0.76, 0.10, abs(d.y + 0.08));\n' +
      '  env += vec3(0.86, 0.90, 0.98) * stripR * 0.92;\n' +
      '  // Subtle diagonal studio specular sweep\n' +
      '  float diag = exp(-pow((d.x * 0.65 + d.y * 0.76 - 0.32) * 5.2, 2.0));\n' +
      '  env += vec3(0.78, 0.86, 1.0) * diag * 0.42;\n' +
      '  // Negative-fill dark contrast band for realistic mirror titanium separation\n' +
      '  float negBand = exp(-pow((d.x * 0.72 - d.y * 0.68 + 0.14) * 5.5, 2.0));\n' +
      '  env *= (1.0 - 0.62 * negBand);\n' +
      '  return env;\n' +
      '}\n';

    /* SHADER 1: Per-Pixel GLSL SDF Concentric Bezel + Mirror-Polished Titanium Rim + Glass Fresnel
       Draws ONLY the bezel & titanium outer rim; inside dInner < 0 is 100% discarded/transparent! */
    function createSdfBezelMaterial(THREE, cfg) {
      const uniforms = {
        uOuterHalf: { value: new THREE.Vector2(cfg.outerW / 2, cfg.outerH / 2) },
        uOuterRRight: { value: new THREE.Vector2(cfg.outerR[1], cfg.outerR[2]) }, // TR, BR
        uOuterRLeft: { value: new THREE.Vector2(cfg.outerR[0], cfg.outerR[3]) },  // TL, BL
        uInnerHalf: { value: new THREE.Vector2(cfg.innerW / 2, cfg.innerH / 2) },
        uInnerOffset: { value: new THREE.Vector2(cfg.innerOffsetX || 0, cfg.innerOffsetY || 0) },
        uInnerRRight: { value: new THREE.Vector2(cfg.innerR[1], cfg.innerR[2]) },
        uInnerRLeft: { value: new THREE.Vector2(cfg.innerR[0], cfg.innerR[3]) },
        uRimT: { value: typeof cfg.rimT === 'number' ? cfg.rimT : 2.0 },
        uHingeSide: { value: cfg.hingeSide || 0.0 }, // 0=none, -1=left, +1=right, -2=bottom, +2=top
        uHasSelfiePill: { value: cfg.hasSelfiePill ? 1.0 : 0.0 }
      };

      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.FrontSide
      });
      mat.userData.uniforms = uniforms;
      mat.userData.isSdfBezel = true;
      mat.customProgramCacheKey = function () { return cfg.hasSelfiePill ? 'rds-sdf-bezel-v18-pill' : 'rds-sdf-bezel-v6'; };
      mat.onBeforeCompile = function (shader) {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader =
          'varying vec2 vLocalPos;\n' +
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'varying vec3 vWTanX;\n' +
          'varying vec3 vWTanY;\n' +
          'void main() {\n' +
          '  vLocalPos = position.xy;\n' +
          '  vec4 wp = modelMatrix * vec4(position, 1.0);\n' +
          '  vWorldPos = wp.xyz;\n' +
          '  mat3 m3 = mat3(modelMatrix);\n' +
          '  vWNormal = normalize(m3 * vec3(0.0, 0.0, 1.0));\n' +
          '  vWTanX = normalize(m3 * vec3(1.0, 0.0, 0.0));\n' +
          '  vWTanY = normalize(m3 * vec3(0.0, 1.0, 0.0));\n' +
          '  gl_Position = projectionMatrix * viewMatrix * wp;\n' +
          '}\n';

        shader.fragmentShader =
          'uniform float opacity;\n' +
          'uniform vec2 uOuterHalf;\n' +
          'uniform vec2 uOuterRRight;\n' +
          'uniform vec2 uOuterRLeft;\n' +
          'uniform vec2 uInnerHalf;\n' +
          'uniform vec2 uInnerOffset;\n' +
          'uniform vec2 uInnerRRight;\n' +
          'uniform vec2 uInnerRLeft;\n' +
          'uniform float uRimT;\n' +
          'uniform float uHingeSide;\n' +
          'uniform float uHasSelfiePill;\n' +
          'varying vec2 vLocalPos;\n' +
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'varying vec3 vWTanX;\n' +
          'varying vec3 vWTanY;\n' +
          GLSL_SDF_LIB +
          'void main() {\n' +
          '  vec2 p = vLocalPos;\n' +
          '  float dOuter = sdRoundedBox4(p, uOuterHalf, uOuterRRight, uOuterRLeft);\n' +
          '  float dInner = sdRoundedBox4(p - uInnerOffset, uInnerHalf, uInnerRRight, uInnerRLeft);\n' +
          '  float aaOut = max(fwidth(dOuter), 0.45);\n' +
          '  float aaIn = max(fwidth(dInner), 0.45);\n' +
          '  float outerMask = 1.0 - smoothstep(-aaOut * 0.35, aaOut * 0.65, dOuter);\n' +
          '  float innerMask = smoothstep(-aaIn * 0.55, aaIn * 0.45, dInner);\n' +
          '  float alpha = outerMask * innerMask;\n' +
          '  // 1:1 Vertical Pill Selfie Camera Cutout on Cover Display (always visible at 0° closed & opening!)\n' +
          '  if (uHasSelfiePill > 0.5 && alpha < 0.99) {\n' +
          '    vec2 camCenter = vec2(uInnerHalf.x - 29.0, uInnerHalf.y - 43.0);\n' +
          '    vec2 cp = p - camCenter;\n' +
          '    float dPill = sdRoundedBox4(cp, vec2(10.2, 20.5), vec2(10.2), vec2(10.2));\n' +
          '    float pillMask = 1.0 - smoothstep(-0.55, 0.55, dPill);\n' +
          '    if (pillMask > 0.004) {\n' +
          '      float pillRecess = smoothstep(-2.4, 0.0, dPill) * pillMask;\n' +
          '      float pillRim = exp(-pow((dPill - 0.35) / 0.70, 2.0));\n' +
          '      vec2 lp = cp - vec2(0.0, 7.6);\n' +
          '      float dLens = length(lp) - 5.2;\n' +
          '      float lensRing = exp(-pow((dLens + 0.35) / 0.65, 2.0));\n' +
          '      float lensGlassMask = 1.0 - smoothstep(-0.4, 0.4, dLens + 0.8);\n' +
          '      float lensPupil = 1.0 - smoothstep(-0.4, 0.5, length(lp) - 2.1);\n' +
          '      float lensAr = lensGlassMask * (1.0 - lensPupil) * smoothstep(-3.0, 4.0, lp.y - lp.x * 0.5);\n' +
          '      float lensGlint = exp(-pow(length(lp - vec2(-1.7, 1.8)) / 1.15, 2.0));\n' +
          '      vec2 sp = cp - vec2(0.0, -7.8);\n' +
          '      float dSens = length(sp) - 2.2;\n' +
          '      float sensDot = 1.0 - smoothstep(-0.4, 0.45, dSens);\n' +
          '      float sensGlint = exp(-pow(length(sp - vec2(-0.5, 0.6)) / 0.90, 2.0));\n' +
          '      vec3 pillCol = vec3(0.0005, 0.001, 0.002) + vec3(0.015, 0.022, 0.036) * pillRecess;\n' +
          '      pillCol += vec3(0.07, 0.19, 0.34) * lensAr * 0.68;\n' +
          '      pillCol += vec3(0.14, 0.20, 0.32) * lensRing * 0.46;\n' +
          '      pillCol += vec3(0.68, 0.80, 0.96) * lensGlint * 0.48;\n' +
          '      pillCol += vec3(0.06, 0.28, 0.18) * sensDot * 0.72 + vec3(0.32, 0.72, 0.48) * sensGlint * 0.35;\n' +
          '      pillCol += vec3(0.08, 0.12, 0.19) * pillRim * 0.22;\n' +
          '      gl_FragColor = vec4(pillCol, pillMask * opacity);\n' +
          '      return;\n' +
          '    }\n' +
          '  }\n' +
          '  if (alpha < 0.004) discard;\n' +
          '  // Suppress outer titanium rim along open inner hinge seam if applicable\n' +
          '  float suppressRim = 0.0;\n' +
          '  if (uHingeSide > 0.5 && uHingeSide < 1.5) suppressRim = smoothstep(uOuterHalf.x - 8.0, uOuterHalf.x - 2.0, p.x);\n' +
          '  else if (uHingeSide < -0.5 && uHingeSide > -1.5) suppressRim = smoothstep(-uOuterHalf.x + 8.0, -uOuterHalf.x + 2.0, p.x);\n' +
          '  else if (uHingeSide < -1.5) suppressRim = smoothstep(-uOuterHalf.y + 8.0, -uOuterHalf.y + 2.0, p.y);\n' +
          '  else if (uHingeSide > 1.5) suppressRim = smoothstep(uOuterHalf.y - 8.0, uOuterHalf.y - 2.0, p.y);\n' +
          '  // Analytical SDF outward normal in local XY\n' +
          '  float eps = 0.25;\n' +
          '  vec2 grad = vec2(\n' +
          '    sdRoundedBox4(p + vec2(eps, 0.0), uOuterHalf, uOuterRRight, uOuterRLeft) -\n' +
          '    sdRoundedBox4(p - vec2(eps, 0.0), uOuterHalf, uOuterRRight, uOuterRLeft),\n' +
          '    sdRoundedBox4(p + vec2(0.0, eps), uOuterHalf, uOuterRRight, uOuterRLeft) -\n' +
          '    sdRoundedBox4(p - vec2(0.0, eps), uOuterHalf, uOuterRRight, uOuterRLeft)\n' +
          '  );\n' +
          '  vec2 n2 = normalize(grad + vec2(1e-5));\n' +
          '  vec3 V = normalize(cameraPosition - vWorldPos);\n' +
          '  vec3 Nface = normalize(vWNormal);\n' +
          '  // Mirror-Polished Grade-5 Night Sky Titanium outer chamfer band\n' +
          '  float rimBand = smoothstep(-uRimT - aaOut * 0.55, -uRimT + aaOut * 0.45, dOuter) * (1.0 - suppressRim);\n' +
          '  float rimU = clamp((dOuter + uRimT) / max(uRimT, 0.5), 0.0, 1.0);\n' +
          '  float tilt = mix(0.22, 1.16, smoothstep(0.0, 1.0, rimU));\n' +
          '  vec3 localN = normalize(vec3(n2 * sin(tilt), cos(tilt)));\n' +
          '  vec3 Nrim = normalize(vWTanX * localN.x + vWTanY * localN.y + Nface * localN.z);\n' +
          '  vec3 Rrim = reflect(-V, Nrim);\n' +
          '  float ndvRim = max(dot(Nrim, V), 0.0);\n' +
          '  vec3 f0Ti = vec3(0.42, 0.49, 0.62);\n' +
          '  vec3 fresnelTi = f0Ti + (1.0 - f0Ti) * pow(1.0 - ndvRim, 4.0);\n' +
          '  // Continuous directional studio sheen wrapping smoothly around every corner\n' +
          '  float cornerAngle = atan(n2.y, n2.x);\n' +
          '  float sheenBand = 0.58 + 0.42 * cos(cornerAngle * 2.0 - 0.95) + 0.24 * cos(cornerAngle * 4.0 + 1.4);\n' +
          '  vec3 tiStudio = evalAppleStudioEnv(Rrim) * clamp(sheenBand, 0.35, 1.45);\n' +
          '  vec3 rimCol = vec3(0.045, 0.068, 0.115) + fresnelTi * tiStudio * vec3(0.22, 0.30, 0.44);\n' +
          '  // Crisp 2.5D curved glass bezel (pure jet-black OLED obsidian + delicate grazing Fresnel)\n' +
          '  float glassEdge = smoothstep(-uRimT - 2.4, -uRimT - 0.15, dOuter) * (1.0 - suppressRim);\n' +
          '  vec3 Nglass = normalize(Nface + (vWTanX * n2.x + vWTanY * n2.y) * (glassEdge * 0.32));\n' +
          '  vec3 Rglass = reflect(-V, Nglass);\n' +
          '  float fresnelGlass = pow(1.0 - max(dot(Nglass, V), 0.0), 4.2);\n' +
          '  vec3 glassEnv = evalAppleStudioEnv(Rglass);\n' +
          '  vec3 bezelCol = vec3(0.004, 0.005, 0.008);\n' +
          '  bezelCol += glassEnv * (0.022 + 0.14 * fresnelGlass + 0.095 * glassEdge);\n' +
          '  // Precision hairline CNC seam where titanium meets Ceramic Shield glass\n' +
          '  float seam = exp(-pow((dOuter + uRimT) / 0.52, 2.0)) * (1.0 - suppressRim);\n' +
          '  vec3 col = mix(bezelCol, rimCol, rimBand) * (1.0 - 0.45 * seam);\n' +
          '  gl_FragColor = vec4(col, alpha * opacity);\n' +
          '}\n';
      };
      return mat;
    }

    /* SHADER 2: Authentic Apple iPhone Duo "Frosted Window / Tracing Paper" Distance-From-Plane Optical Shader
       - ZERO frost/darkening at the hinge edge (dist == 0 -> touching the stationary software plane!)
       - Smooth exponential frosted-glass diffusion & light attenuation growing AWAY from hinge toward outer free edge! */
    function createHingeOpticsMaterial(THREE, cfg) {
      const uniforms = {
        uFactor: { value: 0.0 },
        uFoldAngle: { value: 0.0 },
        uTime: { value: 0.0 },
        uHingeMode: { value: cfg.hingeMode || 0.0 }, // -1=hinge-left, +1=hinge-right, 0=center, -2=hinge-bottom, +2=hinge-top
        uHalfSize: { value: new THREE.Vector2(cfg.w / 2, cfg.h / 2) },
        uRRight: { value: new THREE.Vector2(cfg.r[1], cfg.r[2]) },
        uRLeft: { value: new THREE.Vector2(cfg.r[0], cfg.r[3]) }
      };

      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.FrontSide
      });
      mat.userData.uniforms = uniforms;
      mat.userData.isHingeOptics = true;
      mat.customProgramCacheKey = function () { return 'rds-hinge-optics-v10'; };
      mat.onBeforeCompile = function (shader) {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader =
          'varying vec2 vLocalPos;\n' +
          'varying vec2 vUv;\n' +
          'void main() {\n' +
          '  vLocalPos = position.xy;\n' +
          '  vUv = uv;\n' +
          '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);\n' +
          '}\n';

        shader.fragmentShader =
          'uniform float uFactor;\n' +
          'uniform float uFoldAngle;\n' +
          'uniform float uTime;\n' +
          'uniform float uHingeMode;\n' +
          'uniform vec2 uHalfSize;\n' +
          'uniform vec2 uRRight;\n' +
          'uniform vec2 uRLeft;\n' +
          'varying vec2 vLocalPos;\n' +
          'varying vec2 vUv;\n' +
          GLSL_SDF_LIB +
          'float ign(vec2 p) {\n' +
          '  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));\n' +
          '}\n' +
          'void main() {\n' +
          '  if (uFactor <= 0.008) discard;\n' +
          '  float dScreen = sdRoundedBox4(vLocalPos, uHalfSize, uRRight, uRLeft);\n' +
          '  float aa = max(fwidth(dScreen), 0.5);\n' +
          '  float mask = 1.0 - smoothstep(-aa * 0.5, aa * 0.5, dScreen);\n' +
          '  if (mask < 0.004) discard;\n' +
          '  // Normalized distance FROM the sharp hinge axis (0.0 at hinge -> 1.0 at outer free edge!)\n' +
          '  float dist = 0.0;\n' +
          '  if (uHingeMode < -1.5) { dist = vUv.y; }\n' +
          '  else if (uHingeMode > 1.5) { dist = 1.0 - vUv.y; }\n' +
          '  else if (uHingeMode < -0.5) { dist = vUv.x; }\n' +
          '  else if (uHingeMode > 0.5) { dist = 1.0 - vUv.x; }\n' +
          '  else { dist = abs(vUv.x - 0.5) * 2.0; }\n' +
          '  // Physical distance off the stationary software plane: 0 at hinge, maximal at outer free edge!\n' +
          '  float planeDist = clamp(dist, 0.0, 1.0) * uFactor;\n' +
          '  float frost = 1.0 - exp(-pow(planeDist * 1.45, 1.35));\n' +
          '  float outerGlassSheen = smoothstep(0.18, 0.96, dist) * uFactor;\n' +
          '  // Subtle neutral-slate frosted tracing-paper tone (never bright blue/gray wash!)\n' +
          '  vec3 frostTint = mix(vec3(0.07, 0.09, 0.14), vec3(0.16, 0.19, 0.26), outerGlassSheen * 0.55);\n' +
          '  frostTint += (ign(gl_FragCoord.xy) - 0.5) * (1.6 / 255.0);\n' +
          '  float alpha = mask * clamp(frost * 0.24, 0.0, 0.26);\n' +
          '  gl_FragColor = vec4(frostTint, alpha);\n' +
          '}\n';
      };
      return mat;
    }

    /* High-DPI Procedural Canvas Texture of our Sculpted iOS 27 Indigo Wave Wallpaper
       Displayed inside the active OLED area of the 5.4" rear Cover Display (matching Apple's iPhone Duo promos!) */
    function createCoverWallpaperTexture(THREE) {
      const w = 824;
      const h = 1200;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.scale(2, 2); // Draw in exact 412x600 coordinate space at 2x HiDPI!

      // Base deep midnight-indigo vertical-diagonal gradient
      const base = g.createLinearGradient(0, 0, 412, 600);
      base.addColorStop(0.0, '#070913');
      base.addColorStop(0.44, '#111428');
      base.addColorStop(1.0, '#191d3a');
      g.fillStyle = base;
      g.fillRect(0, 0, 412, 600);

      // Luminous top-right indigo-lavender glow (contrasts cleanly behind the upper-right vertical selfie pill!)
      const topRight = g.createRadialGradient(322, 90, 12, 322, 90, 310);
      topRight.addColorStop(0.0, 'rgba(94, 106, 172, 0.90)');
      topRight.addColorStop(0.48, 'rgba(42, 48, 88, 0.72)');
      topRight.addColorStop(1.0, 'rgba(8, 10, 22, 0)');
      g.fillStyle = topRight;
      g.fillRect(0, 0, 412, 600);

      // Helper for bright specular silk-wave rim stroke
      const rimBright = g.createLinearGradient(0, 0, 412, 180);
      rimBright.addColorStop(0.0, 'rgba(165, 178, 240, 0.08)');
      rimBright.addColorStop(0.38, 'rgba(224, 232, 255, 0.52)');
      rimBright.addColorStop(0.72, 'rgba(196, 206, 255, 0.42)');
      rimBright.addColorStop(1.0, 'rgba(148, 160, 224, 0.12)');

      const rimSoft = g.createLinearGradient(0, 0, 412, 600);
      rimSoft.addColorStop(0.0, 'rgba(186, 198, 255, 0.12)');
      rimSoft.addColorStop(0.50, 'rgba(216, 226, 255, 0.40)');
      rimSoft.addColorStop(1.0, 'rgba(128, 140, 210, 0.08)');

      // Wave 1: Top-left sculpted silk lobe
      const lobeTop = g.createLinearGradient(0, 0, 412, 510);
      lobeTop.addColorStop(0.0, '#14172d');
      lobeTop.addColorStop(0.60, '#2f3564');
      lobeTop.addColorStop(1.0, '#0a0c19');
      g.save();
      g.globalAlpha = 0.92;
      g.fillStyle = lobeTop;
      g.beginPath();
      g.moveTo(-12, -10);
      g.lineTo(178, -10);
      g.bezierCurveTo(222, 18, 228, 92, 178, 138);
      g.bezierCurveTo(126, 184, 48, 186, -12, 224);
      g.closePath();
      g.fill();
      g.restore();

      g.strokeStyle = rimSoft;
      g.lineWidth = 2.2;
      g.beginPath();
      g.moveTo(168, -8);
      g.bezierCurveTo(218, 24, 226, 94, 176, 140);
      g.bezierCurveTo(124, 186, 46, 188, -12, 224);
      g.stroke();

      // Wave 2: Sweeping diagonal mid-fold ribbon
      const midFold = g.createLinearGradient(41, 90, 391, 510);
      midFold.addColorStop(0.0, '#070912');
      midFold.addColorStop(0.34, '#1e2348');
      midFold.addColorStop(0.70, '#444d86');
      midFold.addColorStop(1.0, '#12162e');
      g.save();
      g.globalAlpha = 0.94;
      g.fillStyle = midFold;
      g.beginPath();
      g.moveTo(424, 148);
      g.bezierCurveTo(355, 186, 245, 202, 128, 242);
      g.bezierCurveTo(48, 269, 10, 294, -12, 316);
      g.lineTo(-12, 228);
      g.bezierCurveTo(64, 190, 156, 176, 232, 132);
      g.bezierCurveTo(310, 88, 378, 44, 424, 12);
      g.closePath();
      g.fill();
      g.restore();

      g.strokeStyle = rimBright;
      g.lineWidth = 1.9;
      g.beginPath();
      g.moveTo(424, 108);
      g.bezierCurveTo(354, 168, 238, 194, 116, 236);
      g.bezierCurveTo(46, 260, 8, 286, -12, 310);
      g.stroke();

      // Wave 3: Lower luminous wave fold
      const lowWave = g.createLinearGradient(62, 120, 362, 570);
      lowWave.addColorStop(0.0, '#080a15');
      lowWave.addColorStop(0.42, '#222852');
      lowWave.addColorStop(0.76, '#545ea0');
      lowWave.addColorStop(1.0, '#1c2246');
      g.fillStyle = lowWave;
      g.beginPath();
      g.moveTo(-14, 294);
      g.bezierCurveTo(70, 250, 185, 268, 292, 298);
      g.bezierCurveTo(354, 316, 392, 318, 426, 278);
      g.lineTo(426, 392);
      g.bezierCurveTo(348, 424, 248, 446, 146, 492);
      g.bezierCurveTo(66, 528, 18, 564, -14, 612);
      g.closePath();
      g.fill();

      g.strokeStyle = rimBright;
      g.lineWidth = 1.9;
      g.beginPath();
      g.moveTo(-12, 294);
      g.bezierCurveTo(72, 252, 188, 270, 294, 298);
      g.bezierCurveTo(354, 314, 394, 314, 424, 274);
      g.stroke();

      // Wave 4: Deep foreground fold
      g.save();
      g.globalAlpha = 0.90;
      g.fillStyle = base;
      g.beginPath();
      g.moveTo(-12, 536);
      g.bezierCurveTo(46, 446, 146, 404, 252, 372);
      g.bezierCurveTo(328, 349, 382, 320, 424, 256);
      g.lineTo(424, 612);
      g.lineTo(-12, 612);
      g.closePath();
      g.fill();
      g.restore();

      g.strokeStyle = rimBright;
      g.lineWidth = 2.0;
      g.beginPath();
      g.moveTo(-10, 538);
      g.bezierCurveTo(48, 448, 148, 406, 254, 374);
      g.bezierCurveTo(330, 351, 384, 320, 424, 254);
      g.stroke();

      // Wave 5: Bottom-right bright silk lobe
      const botLobe = g.createLinearGradient(0, 60, 391, 540);
      botLobe.addColorStop(0.0, '#12162d');
      botLobe.addColorStop(0.45, '#3b447a');
      botLobe.addColorStop(0.85, '#646eb0');
      botLobe.addColorStop(1.0, '#272e58');
      g.save();
      g.globalAlpha = 0.92;
      g.fillStyle = botLobe;
      g.beginPath();
      g.moveTo(226, 612);
      g.bezierCurveTo(188, 552, 212, 486, 286, 432);
      g.bezierCurveTo(340, 392, 384, 358, 424, 318);
      g.lineTo(424, 612);
      g.closePath();
      g.fill();
      g.restore();

      g.strokeStyle = rimBright;
      g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(226, 612);
      g.bezierCurveTo(188, 552, 212, 486, 286, 432);
      g.bezierCurveTo(340, 392, 384, 358, 424, 318);
      g.stroke();

      const tex = new THREE.CanvasTexture(c);
      if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      return tex;
    }

    /* SHADER 3: 1:1 5.4" Outer Cover Display Glass (Ceramic Shield 2 + Illuminated Promo Wallpaper!)
       Visible on the right half of the unfolded iPhone Duo back — matches Apple's iPhone Duo promos!
       Includes concentric SDF titanium rim + pure jet-black OLED bezel + illuminated sculpted iOS 27
       wallpaper + glossy Fresnel Ceramic Shield reflections + upper-right vertical pill selfie camera! */
    function createCoverGlassMaterial(THREE, cfg) {
      const wpTex = cfg.wallpaperTex || null;
      const uniforms = {
        uOuterHalf: { value: new THREE.Vector2(cfg.outerW / 2, cfg.outerH / 2) },
        uOuterRRight: { value: new THREE.Vector2(cfg.outerR[1], cfg.outerR[2]) },
        uOuterRLeft: { value: new THREE.Vector2(cfg.outerR[0], cfg.outerR[3]) },
        uInnerHalf: { value: new THREE.Vector2(cfg.innerW / 2, cfg.innerH / 2) },
        uInnerRRight: { value: new THREE.Vector2(cfg.innerR[1], cfg.innerR[2]) },
        uInnerRLeft: { value: new THREE.Vector2(cfg.innerR[0], cfg.innerR[3]) },
        uRimT: { value: 2.0 },
        uWallpaper: { value: wpTex },
        uHasWallpaper: { value: wpTex ? 1.0 : 0.0 },
        uWallpaperLit: { value: cfg.initialLit ? 1.0 : 0.0 }
      };

      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        depthWrite: true,
        depthTest: true,
        side: THREE.FrontSide
      });
      mat.userData.uniforms = uniforms;
      mat.userData.isCoverGlass = true;
      mat.customProgramCacheKey = function () { return wpTex ? 'rds-cover-glass-v13-wp' : 'rds-cover-glass-v13-dark'; };
      mat.onBeforeCompile = function (shader) {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader =
          'varying vec2 vLocalPos;\n' +
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'varying vec3 vWTanX;\n' +
          'varying vec3 vWTanY;\n' +
          'void main() {\n' +
          '  vLocalPos = position.xy;\n' +
          '  vec4 wp = modelMatrix * vec4(position, 1.0);\n' +
          '  vWorldPos = wp.xyz;\n' +
          '  mat3 m3 = mat3(modelMatrix);\n' +
          '  vWNormal = normalize(m3 * vec3(0.0, 0.0, 1.0));\n' +
          '  vWTanX = normalize(m3 * vec3(1.0, 0.0, 0.0));\n' +
          '  vWTanY = normalize(m3 * vec3(0.0, 1.0, 0.0));\n' +
          '  gl_Position = projectionMatrix * viewMatrix * wp;\n' +
          '}\n';

        shader.fragmentShader =
          'uniform vec2 uOuterHalf;\n' +
          'uniform vec2 uOuterRRight;\n' +
          'uniform vec2 uOuterRLeft;\n' +
          'uniform vec2 uInnerHalf;\n' +
          'uniform vec2 uInnerRRight;\n' +
          'uniform vec2 uInnerRLeft;\n' +
          'uniform float uRimT;\n' +
          'uniform sampler2D uWallpaper;\n' +
          'uniform float uHasWallpaper;\n' +
          'uniform float uWallpaperLit;\n' +
          'varying vec2 vLocalPos;\n' +
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'varying vec3 vWTanX;\n' +
          'varying vec3 vWTanY;\n' +
          GLSL_SDF_LIB +
          'void main() {\n' +
          '  vec2 p = vLocalPos;\n' +
          '  float dOuter = sdRoundedBox4(p, uOuterHalf, uOuterRRight, uOuterRLeft);\n' +
          '  float dInner = sdRoundedBox4(p, uInnerHalf, uInnerRRight, uInnerRLeft);\n' +
          '  float aa = max(fwidth(dOuter), 0.5);\n' +
          '  float aaIn = max(fwidth(dInner), 0.45);\n' +
          '  float alpha = 1.0 - smoothstep(-aa * 0.35, aa * 0.65, dOuter);\n' +
          '  if (alpha < 0.004) discard;\n' +
          '  vec3 V = normalize(cameraPosition - vWorldPos);\n' +
          '  vec3 N = normalize(vWNormal);\n' +
          '  vec3 R = reflect(-V, N);\n' +
          '  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);\n' +
          '  vec2 uvNorm = p / uOuterHalf;\n' +
          '  float diagBand = exp(-pow((uvNorm.x * 0.68 - uvNorm.y * 0.56 - 0.12) * 3.1, 2.0));\n' +
          '  float secondarySheen = exp(-pow((uvNorm.x * 0.55 - uvNorm.y * 0.72 + 0.58) * 5.0, 2.0));\n' +
          '  vec3 studioRefl = evalAppleStudioEnv(R);\n' +
          '  // Active 5.4" OLED display content: illuminated sculpted iOS 27 wallpaper when unfolded/open!\n' +
          '  vec3 oledOff = vec3(0.008, 0.011, 0.018);\n' +
          '  vec3 oledContent = oledOff;\n' +
          '  if (uHasWallpaper > 0.5 && uWallpaperLit > 0.01) {\n' +
          '    vec2 wpUv = clamp((p / (uInnerHalf * 2.0)) + 0.5, 0.0, 1.0);\n' +
          '    vec3 wpSample = texture2D(uWallpaper, wpUv).rgb * 1.12;\n' +
          '    oledContent = mix(oledOff, wpSample, uWallpaperLit);\n' +
          '  }\n' +
          '  // Glossy Ceramic Shield 2 Fresnel glass reflection subtly layered over the active OLED display\n' +
          '  float reflGain = mix(1.0, 0.42, uWallpaperLit * uHasWallpaper);\n' +
          '  vec3 screenCol = oledContent + studioRefl * (0.032 + 0.18 * fresnel) * reflGain + vec3(0.42, 0.50, 0.68) * (diagBand * 0.052 + secondarySheen * 0.022) * reflGain;\n' +
          '  // Crisp 1:1 pure jet-black OLED bezel framing the active cover display cleanly on all 4 edges!\n' +
          '  float inBezel = smoothstep(-aaIn * 0.5, aaIn * 0.5, dInner);\n' +
          '  vec3 bezelCol = vec3(0.002, 0.003, 0.005) + studioRefl * (0.012 + 0.08 * fresnel);\n' +
          '  vec3 glassCol = mix(screenCol, bezelCol, inBezel);\n' +
          '  // Whisper-subtle inner OLED seam catchlight (never milky!)\n' +
          '  float oledSeam = exp(-pow(dInner / 0.65, 2.0));\n' +
          '  glassCol += vec3(0.08, 0.11, 0.16) * oledSeam * 0.08;\n' +
          '  // 1:1 Vertical Pill Selfie Camera Cutout in upper-right corner (matches Apple iPhone Duo promos!)\n' +
          '  vec2 camCenter = vec2(uInnerHalf.x - 28.0, uInnerHalf.y - 42.0);\n' +
          '  vec2 cp = p - camCenter;\n' +
          '  float dPill = sdRoundedBox4(cp, vec2(10.2, 20.5), vec2(10.2), vec2(10.2));\n' +
          '  float pillMask = 1.0 - smoothstep(-0.55, 0.55, dPill);\n' +
          '  float pillRecess = smoothstep(-2.4, 0.0, dPill) * pillMask;\n' +
          '  float pillRim = exp(-pow((dPill - 0.35) / 0.70, 2.0));\n' +
          '  // Deep recessed sapphire selfie camera lens (upper circle inside vertical pill)\n' +
          '  vec2 lp = cp - vec2(0.0, 7.6);\n' +
          '  float dLens = length(lp) - 5.2;\n' +
          '  float lensRing = exp(-pow((dLens + 0.35) / 0.65, 2.0));\n' +
          '  float lensGlassMask = 1.0 - smoothstep(-0.4, 0.4, dLens + 0.8);\n' +
          '  float lensPupil = 1.0 - smoothstep(-0.4, 0.5, length(lp) - 2.1);\n' +
          '  float lensAr = lensGlassMask * (1.0 - lensPupil) * smoothstep(-3.0, 4.0, lp.y - lp.x * 0.5);\n' +
          '  float lensGlint = exp(-pow(length(lp - vec2(-1.7, 1.8)) / 1.15, 2.0));\n' +
          '  // Lower tiny optical sensor / camera indicator dot inside vertical pill (matches Apple promo!)\n' +
          '  vec2 sp = cp - vec2(0.0, -7.8);\n' +
          '  float dSens = length(sp) - 2.2;\n' +
          '  float sensDot = 1.0 - smoothstep(-0.4, 0.45, dSens);\n' +
          '  float sensGlint = exp(-pow(length(sp - vec2(-0.5, 0.6)) / 0.90, 2.0));\n' +
          '  vec3 pillCol = vec3(0.0005, 0.001, 0.002) + vec3(0.015, 0.022, 0.036) * pillRecess;\n' +
          '  pillCol += vec3(0.07, 0.19, 0.34) * lensAr * 0.68;\n' +
          '  pillCol += vec3(0.14, 0.20, 0.32) * lensRing * 0.46;\n' +
          '  pillCol += vec3(0.68, 0.80, 0.96) * lensGlint * 0.48;\n' +
          '  pillCol += vec3(0.06, 0.28, 0.18) * sensDot * 0.72 + vec3(0.32, 0.72, 0.48) * sensGlint * 0.35;\n' +
          '  glassCol = mix(glassCol, pillCol, pillMask) + vec3(0.06, 0.09, 0.14) * pillRim * 0.20;\n' +
          '  // Mirror-polished Grade-5 Titanium outer rim matching chassis frame\n' +
          '  float rimBand = smoothstep(-uRimT - 0.45, -uRimT + 0.45, dOuter);\n' +
          '  float eps = 0.25;\n' +
          '  vec2 n2 = normalize(vec2(\n' +
          '    sdRoundedBox4(p + vec2(eps, 0.0), uOuterHalf, uOuterRRight, uOuterRLeft) -\n' +
          '    sdRoundedBox4(p - vec2(eps, 0.0), uOuterHalf, uOuterRRight, uOuterRLeft),\n' +
          '    sdRoundedBox4(p + vec2(0.0, eps), uOuterHalf, uOuterRRight, uOuterRLeft) -\n' +
          '    sdRoundedBox4(p - vec2(0.0, eps), uOuterHalf, uOuterRRight, uOuterRLeft)\n' +
          '  ) + vec2(1e-5));\n' +
          '  vec3 Nrim = normalize(N * 0.72 + (vWTanX * n2.x + vWTanY * n2.y) * 0.69);\n' +
          '  vec3 rimCol = vec3(0.032, 0.052, 0.092) + evalAppleStudioEnv(reflect(-V, Nrim)) * vec3(0.085, 0.118, 0.175);\n' +
          '  vec3 finalCol = mix(glassCol, rimCol, rimBand);\n' +
          '  gl_FragColor = vec4(finalCol, alpha);\n' +
          '  #include <tonemapping_fragment>\n' +
          '  #include <colorspace_fragment>\n' +
          '}\n';
      };
      return mat;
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

    /* Subtle Glossy-on-Matte Embossed Reflex Mascot Rear Emblem (matches site/assets/icon-512.png!)
       Rendered like Apple's tone-on-tone polished obsidian glass inlay on matte Night Sky Ceramic Shield 2 */
    function createRearEmblemTexture(THREE) {
      const c = document.createElement('canvas');
      c.width = 512;
      c.height = 512;
      const g = c.getContext('2d');
      g.clearRect(0, 0, 512, 512);

      // Organic softly-tilted cushion/pebble head silhouette matching Reflex mascot (icon-512.png)
      const traceMascotHead = function (ctx2d) {
        ctx2d.beginPath();
        ctx2d.moveTo(-4, -92);
        ctx2d.bezierCurveTo(64, -95, 102, -58, 108, 4);
        ctx2d.bezierCurveTo(114, 62, 82, 97, 8, 104);
        ctx2d.bezierCurveTo(-68, 111, -108, 72, -112, 8);
        ctx2d.bezierCurveTo(-116, -54, -74, -89, -4, -92);
        ctx2d.closePath();
      };

      const tracePillEye = function (ctx2d, cx, cy, w, h, angleRad) {
        ctx2d.save();
        ctx2d.translate(cx, cy);
        ctx2d.rotate(angleRad);
        const r = h / 2;
        const hw = w / 2;
        ctx2d.beginPath();
        ctx2d.moveTo(-hw + r, -r);
        ctx2d.lineTo(hw - r, -r);
        ctx2d.arc(hw - r, 0, r, -Math.PI / 2, Math.PI / 2, false);
        ctx2d.lineTo(-hw + r, r);
        ctx2d.arc(-hw + r, 0, r, Math.PI / 2, Math.PI * 1.5, false);
        ctx2d.closePath();
        ctx2d.restore();
      };

      g.save();
      g.translate(256, 256);

      // 1. Subtle recessed micro-shadow rim around mascot inlay
      g.save();
      g.translate(0, 2);
      traceMascotHead(g);
      g.fillStyle = 'rgba(2, 5, 11, 0.24)';
      g.fill();
      g.restore();

      // 2. Tone-on-tone polished obsidian-navy glass body (glossy contrast on matte Ceramic Shield 2!)
      const grad = g.createLinearGradient(-96, -96, 102, 108);
      grad.addColorStop(0.0, 'rgba(34, 52, 84, 0.50)');
      grad.addColorStop(0.28, 'rgba(13, 21, 36, 0.72)');
      grad.addColorStop(0.62, 'rgba(6, 11, 22, 0.80)');
      grad.addColorStop(0.86, 'rgba(18, 30, 50, 0.64)');
      grad.addColorStop(1.0, 'rgba(8, 14, 26, 0.76)');

      traceMascotHead(g);
      g.fillStyle = grad;
      g.fill();

      // 3. Delicate glossy top-left specular sheen sweep across curved emblem surface
      g.save();
      traceMascotHead(g);
      g.clip();
      const spec = g.createRadialGradient(-26, -54, 6, -16, -42, 128);
      spec.addColorStop(0.0, 'rgba(128, 162, 218, 0.16)');
      spec.addColorStop(0.45, 'rgba(80, 112, 168, 0.06)');
      spec.addColorStop(1.0, 'rgba(80, 112, 168, 0.0)');
      g.fillStyle = spec;
      g.fillRect(-130, -130, 260, 260);
      g.restore();

      // 4. Directional physically-beveled hairline rim (subtle studio highlight top-left, shadow bottom-right)
      const rimGrad = g.createLinearGradient(-100, -96, 100, 104);
      rimGrad.addColorStop(0.0, 'rgba(118, 152, 210, 0.22)');
      rimGrad.addColorStop(0.5, 'rgba(54, 78, 118, 0.10)');
      rimGrad.addColorStop(1.0, 'rgba(4, 8, 16, 0.28)');
      traceMascotHead(g);
      g.strokeStyle = rimGrad;
      g.lineWidth = 1.8;
      g.stroke();

      // 5. Cut out the two signature Reflex mascot horizontal pill eyes (matching icon-512.png look-right angle!)
      g.save();
      g.globalCompositeOperation = 'destination-out';
      tracePillEye(g, 11, -13, 52, 19, -0.21);
      g.fillStyle = '#000000';
      g.fill();
      tracePillEye(g, 76, -27, 42, 17, -0.21);
      g.fill();
      g.restore();

      // 6. Subtle tone-on-tone inner bevel around eye cutouts so they catch studio light cleanly
      g.strokeStyle = 'rgba(104, 136, 192, 0.18)';
      g.lineWidth = 1.4;
      tracePillEye(g, 11, -13, 52, 19, -0.21);
      g.stroke();
      tracePillEye(g, 76, -27, 42, 17, -0.21);
      g.stroke();

      g.restore();

      const tex = new THREE.CanvasTexture(c);
      tex.needsUpdate = true;
      return tex;
    }

    /* Procedural Micro-Sandblasted Frosted Ceramic Shield 2 Backplate Maps (Bump + Roughness)
       Gives Night Sky matte glass authentic Apple satin-mineral tactile depth instead of flat color! */
    function createFrostedGlassMaps(THREE) {
      const sz = 256;
      const bc = document.createElement('canvas');
      bc.width = sz; bc.height = sz;
      const bg = bc.getContext('2d');
      const bImg = bg.createImageData(sz, sz);

      const rc = document.createElement('canvas');
      rc.width = sz; rc.height = sz;
      const rg = rc.getContext('2d');
      const rImg = rg.createImageData(sz, sz);

      // Deterministic PRNG for clean repeatable micro-mineral frosted grain
      let seed = 133742;
      const rand = function () {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };

      for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
          const idx = (y * sz + x) * 4;
          // Ultra-fine sandblasted quartz speckle + gentle broad satin wave
          const wave = Math.sin((x / sz) * Math.PI * 2) * Math.cos((y / sz) * Math.PI * 2) * 8;
          const fine = (rand() - 0.5) * 34;
          const bVal = Math.max(0, Math.min(255, Math.round(128 + fine + wave)));
          bImg.data[idx] = bVal;
          bImg.data[idx + 1] = bVal;
          bImg.data[idx + 2] = bVal;
          bImg.data[idx + 3] = 255;

          // Roughness map centered near mid-satin matte (~0.45..0.58)
          const rVal = Math.max(96, Math.min(182, Math.round(134 + fine * 0.45 + wave * 0.5)));
          rImg.data[idx] = rVal;
          rImg.data[idx + 1] = rVal;
          rImg.data[idx + 2] = rVal;
          rImg.data[idx + 3] = 255;
        }
      }
      bg.putImageData(bImg, 0, 0);
      rg.putImageData(rImg, 0, 0);

      const bumpTex = new THREE.CanvasTexture(bc);
      bumpTex.wrapS = 1000; // RepeatWrapping
      bumpTex.wrapT = 1000;
      bumpTex.repeat.set(0.011, 0.011);
      bumpTex.needsUpdate = true;

      const roughTex = new THREE.CanvasTexture(rc);
      roughTex.wrapS = 1000;
      roughTex.wrapT = 1000;
      roughTex.repeat.set(0.011, 0.011);
      roughTex.needsUpdate = true;

      return { bumpMap: bumpTex, roughnessMap: roughTex };
    }

    /* Soft Procedural Rounded-Rect Ambient Occlusion Contact Shadow beneath Camera Plateau Skirt */
    function createPlateauAoTexture(THREE, pw, ph, pr, padPx) {
      const pad = padPx || 26;
      const totalW = pw + pad * 2;
      const totalH = ph + pad * 2;
      const cw = 512;
      const ch = Math.max(128, Math.round((totalH / totalW) * 512));
      const sx = cw / totalW;
      const sy = ch / totalH;

      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const g = c.getContext('2d');
      g.clearRect(0, 0, cw, ch);

      const traceRoundRect = function (x, y, w, h, rad) {
        const rr = Math.min(rad, w / 2, h / 2);
        g.beginPath();
        g.moveTo(x + rr, y);
        g.lineTo(x + w - rr, y);
        g.arcTo(x + w, y, x + w, y + rr, rr);
        g.lineTo(x + w, y + h - rr);
        g.arcTo(x + w, y + h, x + w - rr, y + h, rr);
        g.lineTo(x + rr, y + h);
        g.arcTo(x, y + h, x, y + h - rr, rr);
        g.lineTo(x, y + rr);
        g.arcTo(x, y, x + rr, y, rr);
        g.closePath();
      };

      // Multi-pass layered soft contact AO + subtle directional downward drop shadow
      const passes = [
        { expand: 16, dy: 4.5, alpha: 0.09 },
        { expand: 11, dy: 3.2, alpha: 0.14 },
        { expand: 7.5, dy: 2.0, alpha: 0.22 },
        { expand: 4.5, dy: 1.2, alpha: 0.30 },
        { expand: 2.0, dy: 0.6, alpha: 0.42 },
        { expand: 0.2, dy: 0.0, alpha: 0.54 }
      ];
      for (let i = 0; i < passes.length; i++) {
        const p = passes[i];
        const rx = (pad - p.expand) * sx;
        const ry = (pad - p.expand + p.dy) * sy;
        const rw = (pw + p.expand * 2) * sx;
        const rh = (ph + p.expand * 2) * sy;
        const rr = (pr + p.expand) * Math.min(sx, sy);
        traceRoundRect(rx, ry, rw, rh, rr);
        g.fillStyle = 'rgba(2, 4, 10, ' + p.alpha + ')';
        g.fill();
      }

      const tex = new THREE.CanvasTexture(c);
      tex.needsUpdate = true;
      return tex;
    }

    /* Soft Radial Ambient Occlusion Contact Shadow beneath Each Protruding Titanium Camera Ring */
    function createLensAoTexture(THREE) {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const g = c.getContext('2d');
      g.clearRect(0, 0, 256, 256);

      // Subtle directional studio shadow offset (slightly down-right from upper-left key light)
      const gDrop = g.createRadialGradient(133, 136, 46, 133, 136, 122);
      gDrop.addColorStop(0.0, 'rgba(1, 2, 6, 0.52)');
      gDrop.addColorStop(0.56, 'rgba(1, 2, 6, 0.34)');
      gDrop.addColorStop(0.80, 'rgba(1, 2, 6, 0.12)');
      gDrop.addColorStop(1.0, 'rgba(1, 2, 6, 0.0)');
      g.fillStyle = gDrop;
      g.fillRect(0, 0, 256, 256);

      // Tight grounded AO ring directly hugging the protruding titanium lens base
      const gBase = g.createRadialGradient(128, 128, 56, 128, 128, 106);
      gBase.addColorStop(0.0, 'rgba(0, 1, 4, 0.0)');
      gBase.addColorStop(0.32, 'rgba(0, 1, 4, 0.72)');
      gBase.addColorStop(0.58, 'rgba(1, 3, 8, 0.36)');
      gBase.addColorStop(0.82, 'rgba(1, 3, 8, 0.10)');
      gBase.addColorStop(1.0, 'rgba(1, 3, 8, 0.0)');
      g.fillStyle = gBase;
      g.fillRect(0, 0, 256, 256);

      const tex = new THREE.CanvasTexture(c);
      tex.needsUpdate = true;
      return tex;
    }

    /* Procedural 7-Blade Dark Metallic Iris Aperture Ring & Deep Obsidian Optical Pupil */
    function createIrisBladesTexture(THREE) {
      const sz = 512;
      const c = document.createElement('canvas');
      c.width = sz;
      c.height = sz;
      const g = c.getContext('2d');
      g.clearRect(0, 0, sz, sz);

      const cx = sz / 2;
      const cy = sz / 2;

      // Dark outer barrel mechanical housing backing
      g.fillStyle = '#05070c';
      g.beginPath();
      g.arc(cx, cy, 248, 0, Math.PI * 2);
      g.fill();

      // Subtle concentric internal anodized retaining grooves
      const grooves = [232, 206, 178, 150];
      grooves.forEach(function (gr, gi) {
        g.beginPath();
        g.arc(cx, cy, gr, 0, Math.PI * 2);
        g.strokeStyle = gi % 2 === 0 ? 'rgba(34, 46, 68, 0.42)' : 'rgba(14, 20, 32, 0.75)';
        g.lineWidth = gi === 0 ? 5 : 3;
        g.stroke();
      });

      // 7 Overlapping Dark Anodized Titanium Iris Aperture Blades around central pupil!
      const bladeCount = 7;
      const pupilR = 72;
      const irisOuterR = 148;
      g.save();
      g.beginPath();
      g.arc(cx, cy, irisOuterR, 0, Math.PI * 2);
      g.clip();
      for (let i = 0; i < bladeCount; i++) {
        const a0 = (i / bladeCount) * Math.PI * 2;
        const a1 = ((i + 1.12) / bladeCount) * Math.PI * 2;
        g.save();
        g.translate(cx, cy);
        g.rotate(a0);
        const bg = g.createLinearGradient(-irisOuterR, -irisOuterR * 0.4, irisOuterR, irisOuterR * 0.6);
        bg.addColorStop(0, '#0a0e16');
        bg.addColorStop(0.45, '#192233');
        bg.addColorStop(0.75, '#0e131e');
        bg.addColorStop(1, '#06080e');
        g.fillStyle = bg;
        g.beginPath();
        g.moveTo(pupilR * 0.96, -14);
        g.quadraticCurveTo(irisOuterR * 0.62, -46, irisOuterR + 12, -20);
        g.arc(0, 0, irisOuterR + 12, -0.14, a1 - a0 + 0.14, false);
        g.lineTo(pupilR * Math.cos(a1 - a0), pupilR * Math.sin(a1 - a0));
        g.closePath();
        g.fill();

        // Crisp dark overlapping blade seam + faint metallic bevel catch
        g.strokeStyle = 'rgba(2, 3, 6, 0.92)';
        g.lineWidth = 3.2;
        g.stroke();
        g.beginPath();
        g.moveTo(pupilR * 1.02, -12);
        g.quadraticCurveTo(irisOuterR * 0.60, -42, irisOuterR, -18);
        g.strokeStyle = 'rgba(92, 118, 162, 0.24)';
        g.lineWidth = 1.4;
        g.stroke();
        g.restore();
      }
      g.restore();

      // Deep central optical pupil cutout (transparent center so deep CMOS glint shines through!)
      g.globalCompositeOperation = 'destination-out';
      g.beginPath();
      g.arc(cx, cy, pupilR - 2, 0, Math.PI * 2);
      g.fill();
      g.globalCompositeOperation = 'source-over';

      // Razor-thin anodized pupil bezel edge
      g.beginPath();
      g.arc(cx, cy, pupilR, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(58, 76, 110, 0.36)';
      g.lineWidth = 2.4;
      g.stroke();

      const tex = new THREE.CanvasTexture(c);
      tex.needsUpdate = true;
      return tex;
    }

    /* Photorealistic Apple True Tone Dual-LED Micro-Fresnel Diffuser Disc Texture */
    function createTrueToneFlashTexture(THREE) {
      const sz = 512;
      const c = document.createElement('canvas');
      c.width = sz;
      c.height = sz;
      const g = c.getContext('2d');
      const cx = sz / 2;
      const cy = sz / 2;

      // Dual-zone warm-ivory to cool-pearl True Tone diffuser calibrated for ACESFilmic (zero white clipping!)
      const baseGrad = g.createLinearGradient(70, 70, 442, 442);
      baseGrad.addColorStop(0.0, '#d9c298');
      baseGrad.addColorStop(0.42, '#dfd0b3');
      baseGrad.addColorStop(0.58, '#d4dce6');
      baseGrad.addColorStop(1.0, '#bcc7d6');
      g.fillStyle = baseGrad;
      g.beginPath();
      g.arc(cx, cy, 250, 0, Math.PI * 2);
      g.fill();

      // Dual subtle LED emitter warm/cool hotspots underneath diffuser
      const warmSpot = g.createRadialGradient(cx - 56, cy - 52, 8, cx - 56, cy - 52, 132);
      warmSpot.addColorStop(0, 'rgba(246, 204, 126, 0.52)');
      warmSpot.addColorStop(1, 'rgba(246, 204, 126, 0)');
      g.fillStyle = warmSpot;
      g.fillRect(0, 0, sz, sz);

      const coolSpot = g.createRadialGradient(cx + 58, cy + 54, 8, cx + 58, cy + 54, 132);
      coolSpot.addColorStop(0, 'rgba(240, 246, 255, 0.48)');
      coolSpot.addColorStop(1, 'rgba(240, 246, 255, 0)');
      g.fillStyle = coolSpot;
      g.fillRect(0, 0, sz, sz);

      // 13 Precision Concentric Micro-Fresnel Prism Diffuser Rings (clearly visible under ACESFilmic!)
      for (let r = 24; r <= 234; r += 17) {
        g.beginPath();
        g.arc(cx, cy, r, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(84, 68, 48, 0.52)';
        g.lineWidth = 4.4;
        g.stroke();

        g.beginPath();
        g.arc(cx, cy, r - 3.0, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(255, 248, 232, 0.62)';
        g.lineWidth = 2.0;
        g.stroke();
      }

      // Soft perimeter recess vignette (seats diffuser deep inside metallic flash bezel!)
      const vig = g.createRadialGradient(cx, cy, 158, cx, cy, 252);
      vig.addColorStop(0.0, 'rgba(18, 20, 26, 0)');
      vig.addColorStop(0.76, 'rgba(24, 24, 30, 0.26)');
      vig.addColorStop(1.0, 'rgba(8, 10, 16, 0.78)');
      g.fillStyle = vig;
      g.beginPath();
      g.arc(cx, cy, 252, 0, Math.PI * 2);
      g.fill();

      const tex = new THREE.CanvasTexture(c);
      tex.needsUpdate = true;
      return tex;
    }

    /* GLSL SHADER 4: Recessed 3D Convex Multi-Coated Inner Glass Optical Element
       Sits physically DEEP inside the camera barrel; curved spherical normals produce authentic
       view-dependent emerald-teal / sapphire-violet AR coating sheen with semi-clear center! */
    function createInnerOpticsMaterial(THREE, arTintRgb, cacheSuffix) {
      const uniforms = {
        uArTint: { value: new THREE.Vector3(arTintRgb[0], arTintRgb[1], arTintRgb[2]) }
      };
      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.FrontSide
      });
      mat.userData.uniforms = uniforms;
      mat.customProgramCacheKey = function () { return 'rds-inner-optics-v7-' + cacheSuffix; };
      mat.onBeforeCompile = function (shader) {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader =
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'varying vec2 vLocalXY;\n' +
          'void main() {\n' +
          '  vLocalXY = position.xy;\n' +
          '  vec4 wp = modelMatrix * vec4(position, 1.0);\n' +
          '  vWorldPos = wp.xyz;\n' +
          '  vWNormal = normalize(mat3(modelMatrix) * normal);\n' +
          '  gl_Position = projectionMatrix * viewMatrix * wp;\n' +
          '}\n';

        shader.fragmentShader =
          'uniform vec3 uArTint;\n' +
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'varying vec2 vLocalXY;\n' +
          GLSL_SDF_LIB +
          'void main() {\n' +
          '  vec3 N = normalize(vWNormal);\n' +
          '  vec3 V = normalize(cameraPosition - vWorldPos);\n' +
          '  float ndv = clamp(dot(N, V), 0.0, 1.0);\n' +
          '  vec3 R = reflect(-V, N);\n' +
          '  // Physical Fresnel + thin-film optical multi-coating interference shift\n' +
          '  float f0 = 0.06;\n' +
          '  float fresnel = f0 + (1.0 - f0) * pow(1.0 - ndv, 3.4);\n' +
          '  vec3 arEmerald = vec3(0.06, 0.44, 0.46);\n' +
          '  vec3 arViolet = vec3(0.28, 0.16, 0.56);\n' +
          '  vec3 filmCol = mix(uArTint, mix(arEmerald, arViolet, smoothstep(0.18, 0.82, 1.0 - ndv)), 0.42);\n' +
          '  // Curved internal studio softbox reflection gliding smoothly across convex lens dome\n' +
          '  vec3 studioRefl = evalAppleStudioEnv(R);\n' +
          '  float crispGlint = pow(max(dot(R, normalize(vec3(-0.38, 0.62, -0.68))), 0.0), 42.0);\n' +
          '  float secondGlint = pow(max(dot(R, normalize(vec3(0.45, -0.32, -0.83))), 0.0), 28.0);\n' +
          '  // Deep obsidian optical glass core with restrained authentic Leica/Apple AR sheen\n' +
          '  vec3 col = vec3(0.012, 0.018, 0.032);\n' +
          '  col += filmCol * (0.14 + 0.62 * fresnel);\n' +
          '  col += studioRefl * (0.04 + 0.24 * fresnel) * mix(vec3(0.75, 0.90, 1.0), filmCol * 1.6, 0.55);\n' +
          '  col += vec3(0.66, 0.88, 1.0) * crispGlint * 0.55;\n' +
          '  col += filmCol * secondGlint * 0.36;\n' +
          '  // Semi-transparent center lets deep iris blades & CMOS glint show through in true 3D parallax!\n' +
          '  float alpha = clamp(0.28 + 0.58 * fresnel + crispGlint * 0.35, 0.26, 0.86);\n' +
          '  gl_FragColor = vec4(col, alpha);\n' +
          '}\n';
      };
      return mat;
    }

    /* GLSL SHADER 5: TRUE TRANSPARENT SAPPHIRE CRYSTAL COVER GLASS (IOR 1.77 Schlick Fresnel!)
       Crystal-clear straight-on center (alpha ~0.10-0.14) so you look THROUGH the glass into the
       deep optical barrel & inner lenses with true 3D parallax; crisp studio softbox reflection & rim glare! */
    function createSapphireCoverMaterial(THREE, isFlash) {
      const uniforms = {
        uIsFlash: { value: isFlash ? 1.0 : 0.0 }
      };
      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.FrontSide
      });
      mat.userData.uniforms = uniforms;
      mat.userData.isTransparentSapphireCover = true;
      mat.customProgramCacheKey = function () { return isFlash ? 'rds-sapphire-cover-flash-v7' : 'rds-sapphire-cover-v7'; };
      mat.onBeforeCompile = function (shader) {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader =
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'varying vec2 vUv;\n' +
          'void main() {\n' +
          '  vUv = uv;\n' +
          '  vec4 wp = modelMatrix * vec4(position, 1.0);\n' +
          '  vWorldPos = wp.xyz;\n' +
          '  vWNormal = normalize(mat3(modelMatrix) * normal);\n' +
          '  gl_Position = projectionMatrix * viewMatrix * wp;\n' +
          '}\n';

        shader.fragmentShader =
          'uniform float uIsFlash;\n' +
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'varying vec2 vUv;\n' +
          GLSL_SDF_LIB +
          'void main() {\n' +
          '  vec3 N = normalize(vWNormal);\n' +
          '  vec3 V = normalize(cameraPosition - vWorldPos);\n' +
          '  float ndv = clamp(dot(N, V), 0.0, 1.0);\n' +
          '  vec3 R = reflect(-V, N);\n' +
          '  // True Sapphire Crystal Schlick Fresnel (IOR = 1.77 -> F0 = 0.077)\n' +
          '  float f0 = 0.077;\n' +
          '  float fresnel = f0 + (1.0 - f0) * pow(1.0 - ndv, 4.2);\n' +
          '  // Radial coordinate from dome center (0) to outer beveled glass edge (1)\n' +
          '  float rNorm = clamp(1.0 - vUv.y, 0.0, 1.0);\n' +
          '  float edgeBevel = smoothstep(0.84, 0.99, rNorm);\n' +
          '  // Crisp Apple studio softbox reflection gliding smoothly across curved sapphire dome\n' +
          '  vec3 env = evalAppleStudioEnv(R);\n' +
          '  float softboxStreak = exp(-pow((R.y * 0.78 - R.x * 0.52 - 0.32) * 5.6, 2.0)) * smoothstep(-0.25, 0.50, -R.z);\n' +
          '  float upperArcGlare = exp(-pow((rNorm - 0.62) * 5.2, 2.0)) * smoothstep(0.18, 0.88, R.y - R.x * 0.45);\n' +
          '  float keySpec = pow(max(dot(R, normalize(vec3(-0.34, 0.56, -0.75))), 0.0), 48.0);\n' +
          '  float subtleTint = smoothstep(0.28, 0.95, 1.0 - ndv);\n' +
          '  vec3 reflCol = env * (0.28 + 0.58 * fresnel);\n' +
          '  reflCol += vec3(0.94, 0.97, 1.0) * (softboxStreak * (uIsFlash > 0.5 ? 0.55 : 0.46) + upperArcGlare * 0.34 + keySpec * (uIsFlash > 0.5 ? 0.92 : 0.84));\n' +
          '  reflCol += vec3(0.45, 0.64, 0.90) * edgeBevel * (0.24 + 0.42 * fresnel);\n' +
          '  // Subtle sapphire blue-green grazing AR cast\n' +
          '  reflCol = mix(reflCol, reflCol * vec3(0.86, 0.96, 1.06), subtleTint * 0.36);\n' +
          '  // Crystal-clear transparent center (alpha ~0.07..0.14) with unmistakable curved glossy sapphire streak!\n' +
          '  float baseAlpha = uIsFlash > 0.5 ? 0.05 : 0.07;\n' +
          '  float alpha = clamp(baseAlpha + fresnel * 0.54 + softboxStreak * 0.30 + upperArcGlare * 0.22 + keySpec * 0.66 + edgeBevel * 0.20, 0.07, 0.78);\n' +
          '  gl_FragColor = vec4(reflCol, alpha);\n' +
          '}\n';
      };
      return mat;
    }

    /* GLSL SHADER 6: Deep Obsidian LiDAR Optical VCSEL Window (subtle grazing ruby-IR sheen!) */
    function createLidarOpticsMaterial(THREE) {
      const mat = new THREE.MeshBasicMaterial({
        side: THREE.FrontSide
      });
      mat.customProgramCacheKey = function () { return 'rds-lidar-optics-v7'; };
      mat.onBeforeCompile = function (shader) {
        shader.vertexShader =
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'void main() {\n' +
          '  vec4 wp = modelMatrix * vec4(position, 1.0);\n' +
          '  vWorldPos = wp.xyz;\n' +
          '  vWNormal = normalize(mat3(modelMatrix) * normal);\n' +
          '  gl_Position = projectionMatrix * viewMatrix * wp;\n' +
          '}\n';
        shader.fragmentShader =
          'varying vec3 vWorldPos;\n' +
          'varying vec3 vWNormal;\n' +
          'void main() {\n' +
          '  vec3 N = normalize(vWNormal);\n' +
          '  vec3 V = normalize(cameraPosition - vWorldPos);\n' +
          '  float ndv = clamp(dot(N, V), 0.0, 1.0);\n' +
          '  float grazing = pow(1.0 - ndv, 2.8);\n' +
          '  // Deep jet-black IR-transmissive obsidian glass with subtle deep crimson-plum sensor sheen\n' +
          '  vec3 col = vec3(0.014, 0.012, 0.018) + vec3(0.24, 0.05, 0.09) * grazing * 0.75;\n' +
          '  gl_FragColor = vec4(col, 1.0);\n' +
          '}\n';
      };
      return mat;
    }

    /* Real 3D Recessed USB-C Port + Inner Collar + Central Contact Tongue +
       2 Machined Pentalobe Screws + Asymmetric Acoustic Speaker Perforations */
    function addUsbCAndSpeakers(THREE, parent, cfg, mats) {
      const g = new THREE.Group();
      g.name = 'usbc-port-assembly';
      g.position.set(cfg.x, cfg.y, cfg.z);
      if (cfg.rotX) g.rotation.x = cfg.rotX;
      if (cfg.rotY) g.rotation.y = cfg.rotY;
      if (cfg.rotZ) g.rotation.z = cfg.rotZ;

      const s = cfg.scale || 1;
      const portW = 28 * s;
      const portH = 9.2 * s;

      // 1. Chamfered anodized outer collar flush with titanium edge
      const outerCollar = new THREE.Mesh(
        makeRoundedSlabGeo(THREE, portW + 3.4, portH + 2.6, 0.8, (portH + 2.6) / 2, 0.25),
        mats.portCollar
      );
      outerCollar.position.set(0, 0, 0.12);
      g.add(outerCollar);

      // 2. Dark recessed metallic inner bezel rim
      const innerRim = new THREE.Mesh(
        makeRoundedSlabGeo(THREE, portW + 1.2, portH + 0.8, 0.8, (portH + 0.8) / 2, 0.15),
        mats.portRim
      );
      innerRim.position.set(0, 0, 0.22);
      g.add(innerRim);

      // 3. Deep jet-black recessed USB-C cavity cutout
      const cavity = new THREE.Mesh(
        makeRoundedSlabGeo(THREE, portW - 1.0, portH - 1.0, 1.0, (portH - 1.0) / 2, 0.1),
        mats.cavityBlack
      );
      cavity.position.set(0, 0, 0.34);
      g.add(cavity);

      // 4. Real central horizontal USB-C contact tongue inside cavity
      const tongue = new THREE.Mesh(
        new THREE.BoxGeometry(portW - 9.2, 2.0 * s, 0.9),
        mats.portTongue
      );
      tongue.position.set(0, 0, 0.56);
      g.add(tongue);

      // Subtle gold pin strip along contact tongue
      const pins = new THREE.Mesh(
        new THREE.BoxGeometry(portW - 12.2, 0.7 * s, 0.3),
        mats.portGold
      );
      pins.position.set(0, 0, 0.92);
      g.add(pins);

      // 5. Two flanking machined Pentalobe screws
      const screwOffset = 23.5 * s;
      [-screwOffset, screwOffset].forEach(function (sx) {
        const ring = new THREE.Mesh(new THREE.CircleGeometry(2.35 * s, 18), mats.cavityBlack);
        ring.position.set(sx, 0, 0.28);
        g.add(ring);

        const head = new THREE.Mesh(new THREE.CircleGeometry(1.75 * s, 18), mats.screwHead);
        head.position.set(sx, 0, 0.36);
        g.add(head);

        const star = new THREE.Mesh(new THREE.CircleGeometry(0.68 * s, 5), mats.cavityBlack);
        star.position.set(sx, 0, 0.42);
        g.add(star);
      });

      // 6. Asymmetric machined speaker & mic perforations (5 right, 4 left — real iPhone cadence!)
      const rightHoles = [39, 46.8, 54.6, 62.4, 70.2];
      const leftHoles = [-39, -46.8, -54.6, -62.4];
      rightHoles.concat(leftHoles).forEach(function (hx) {
        const xPos = hx * s;
        const chamfer = new THREE.Mesh(new THREE.CircleGeometry(2.35 * s, 16), mats.portCollar);
        chamfer.position.set(xPos, 0, 0.24);
        g.add(chamfer);

        const bore = new THREE.Mesh(new THREE.CircleGeometry(1.72 * s, 16), mats.cavityBlack);
        bore.position.set(xPos, 0, 0.34);
        g.add(bore);
      });

      parent.add(g);
      return g;
    }

    /* 1:1 Apple Sculpted 3D Camera Plateau & True Multi-Element Optical Camera Assembly
       (rotated Y = PI so local +Z faces rear viewer, -X = viewer LEFT, +X = viewer RIGHT, +Y = UP!):
       - True milled circular optical pits piercing right through the 8-segment beveled plateau!
       - Procedural Ambient Occlusion contact shadows under plateau skirt & every protruding lens base!
       - Protruding DARK anodized titanium lens rings (zero flat chalky white bullseye rings!)
       - Deep matte-black stepped internal anti-glare barrel + 7-blade iris + CMOS glint +
         curved multi-coated inner glass dome + TRUE TRANSPARENT SAPPHIRE CRYSTAL COVER GLASS! */
    function addCameraPlateau(THREE, parent, cfg, mats) {
      const plateauGroup = new THREE.Group();
      plateauGroup.name = 'camera-plateau';
      plateauGroup.position.set(cfg.x, cfg.y, cfg.zBack);
      plateauGroup.rotation.y = Math.PI; // Local +Z faces outward from back; -X = viewer LEFT, +X = viewer RIGHT!

      const isProWide = cfg.variant === 'pro-wide';
      const pw = cfg.pw || (isProWide ? 308 : 276);
      const ph = cfg.ph || (isProWide ? 186 : 106);
      const pr = cfg.pr || (isProWide ? 42 : ph / 2); // Exact stadium capsule for Duo, concentric Pro corners!
      const pd = isProWide ? 9.6 : 8.2;
      const pBev = isProWide ? 6.0 : 5.2;
      const s = isProWide ? (pw / 322) : (pw / 276);

      // Compute exact lens & sensor hole specs so ExtrudeGeometry mills REAL physical optical pits!
      let lensSpecs;
      let flashSpec;
      let lidarSpec = null;
      let micSpec;

      if (isProWide) {
        // 1:1 Apple iPhone 18 Pro Max (322 × 178 = 24.1% of 738 body height):
        // Same real-world mm 48MP triple lenses on the wider 78.0mm Pro Max body -> cleaner breathing space
        // and sleeker proportions than 6.3" Pro, balanced with Flash / Mic / LiDAR on the right!
        lensSpecs = [
          { x: -105 * s, y: 41 * s, outerR: 38.2 * s, arTint: [0.18, 0.34, 0.78], tag: 'pro-uw' },
          { x: -105 * s, y: -41 * s, outerR: 38.2 * s, arTint: [0.34, 0.22, 0.68], tag: 'pro-main' },
          { x: -29 * s, y: 0, outerR: 38.2 * s, arTint: [0.10, 0.50, 0.56], tag: 'pro-tele' }
        ];
        flashSpec = { x: 109 * s, y: 48 * s, r: 14.5 * s };
        micSpec = { x: 109 * s, y: 0, r: 2.9 * s, isPill: false };
        lidarSpec = { x: 109 * s, y: -48 * s, r: 15.0 * s };
      } else {
        // 1:1 Apple iPhone Duo (276 × 106 = 67% width × 17.6% height of 412×604 leaf!):
        // Matches real Apple product photo proportions (outerR 39.5 = 74.5% of pill height, sleek right flash + mic)
        lensSpecs = [
          { x: -82 * s, y: 0, outerR: 39.5 * s, arTint: [0.15, 0.40, 0.76], tag: 'duo-uw' },
          { x: 8 * s, y: 0, outerR: 39.5 * s, arTint: [0.12, 0.54, 0.56], tag: 'duo-main' }
        ];
        micSpec = { x: 90 * s, y: 16 * s, r: 2.6 * s, isPill: true };
        flashSpec = { x: 90 * s, y: -15 * s, r: 10.4 * s };
      }

      const holes = [];
      lensSpecs.forEach(function (ls) {
        // Clear inner barrel bore right through the plateau slab!
        holes.push({ x: ls.x, y: ls.y, r: ls.outerR * 0.76 });
      });
      holes.push({ x: flashSpec.x, y: flashSpec.y, r: flashSpec.r * 0.84 });
      if (lidarSpec) holes.push({ x: lidarSpec.x, y: lidarSpec.y, r: lidarSpec.r * 0.84 });

      // 1. Soft Procedural Rounded-Rect Ambient Occlusion Contact Shadow sitting strictly inside backplate margin!
      const aoPad = 10;
      const plateauAoTex = createPlateauAoTexture(THREE, pw + 4, ph + 4, pr + 2, aoPad);
      const plateauAoMat = new THREE.MeshBasicMaterial({
        map: plateauAoTex,
        transparent: true,
        depthWrite: false,
        depthTest: true
      });
      const plateauAoMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(pw + 4 + aoPad * 2, ph + 4 + aoPad * 2),
        plateauAoMat
      );
      plateauAoMesh.position.set(0, -1.0, 0.08);
      plateauAoMesh.renderOrder = 1;
      plateauGroup.add(plateauAoMesh);

      // 2a. Gradual Translucent Molded-Acrylic / Sculpted Glass Transition Skirt (stays strictly within frame margin!)
      const skirtGeo = makeRoundedSlabGeo(THREE, pw + 12, ph + 12, pd * 0.52, pr + 6, pd * 0.44, null, 8);
      const skirtMesh = new THREE.Mesh(skirtGeo, mats.plateauAcrylicSkirt);
      skirtMesh.position.z = pd * 0.22;
      skirtMesh.renderOrder = 2;
      plateauGroup.add(skirtMesh);

      // 2b. Sculpted Glossy Color-Infused Glass Camera Plateau (10 smooth bevel segments + pierced optical pits!)
      const plateauGeo = makeRoundedSlabGeo(THREE, pw, ph, pd, pr, pBev, holes, 10);
      const base = new THREE.Mesh(
        plateauGeo,
        isProWide ? mats.proPlateauTitanium : mats.duoPlateauTitanium
      );
      base.position.z = pd / 2 - 0.15;
      plateauGroup.add(base);

      // Helper: True 3D Recessed Multi-Element Optical Camera Assembly with Transparent Sapphire Glass!
      const addOpticalLens = function (ls) {
        const lx = ls.x;
        const ly = ls.y;
        const outerR = ls.outerR;
        const ringH = (isProWide ? 5.8 : 6.2) * s;
        const zTop = pd + ringH;
        const glassR = outerR * 0.84;    // Generous edge-to-edge sapphire crystal glass opening
        const boreR = outerR * 0.77;     // Deep dark recessed optical barrel diameter
        const pitFloorZ = 0.85;          // Physical pit bottom (~13px deep below cover glass!)

        const lensGroup = new THREE.Group();
        lensGroup.name = 'optical-camera-lens';
        lensGroup.position.set(lx, ly, 0);
        plateauGroup.add(lensGroup);

        // (a) Soft radial Ambient Occlusion contact shadow grounding lens ring onto plateau face
        const aoPlane = new THREE.Mesh(
          new THREE.PlaneGeometry(outerR * 2.95, outerR * 2.95),
          mats.lensAoMat
        );
        aoPlane.position.set(0, -0.6, pd - 0.06);
        aoPlane.renderOrder = 1;
        lensGroup.add(aoPlane);

        // (b) CNC Precision-Cut Dark Anodized Titanium Protruding Camera Ring
        // Flat precision-milled top face + crisp narrow 45° diamond-cut micro-chamfers + straight vertical CNC wall!
        const rInnerFlat = glassR + 0.55;
        const rOuterFlat = outerR - 0.48;
        const ringProfile = [
          [boreR, pd - 0.6],
          [boreR, zTop - 1.15],
          [glassR + 0.22, zTop - 0.72],        // Recessed shelf where sapphire cover glass seats flush
          [glassR + 0.25, zTop - 0.36],        // Crisp inner glass lip wall
          [rInnerFlat, zTop],                  // Sharp 45° inner diamond-cut micro-chamfer
          [rInnerFlat + 0.14, zTop],           // Planar normal anchor (keeps top face dead-flat!)
          [rOuterFlat - 0.14, zTop],           // Planar normal anchor
          [rOuterFlat, zTop],                  // Outer flat edge before 45° diamond-cut bevel
          [outerR, zTop - 0.46],               // Razor-crisp 45° outer diamond-cut micro-chamfer
          [outerR, zTop - 0.62],               // Vertical cylinder normal anchor
          [outerR, pd + 0.55],                 // Straight precision-cut cylindrical outer wall
          [outerR + 0.16, pd + 0.18],          // Tight machined micro-fillet into plateau
          [outerR + 0.58, pd - 0.18]
        ];
        const ringMesh = new THREE.Mesh(
          makeLatheProfileGeo(THREE, ringProfile, 64),
          mats.darkLensTitanium
        );
        lensGroup.add(ringMesh);

        // (c) Razor-thin subtle dark-chrome inner bevel edge right where sapphire glass meets titanium ring
        const microChamferProfile = [
          [glassR - 0.15, zTop - 0.62],
          [glassR + 0.55, zTop - 0.16],
          [glassR + 1.15, zTop - 0.02]
        ];
        const microChamfer = new THREE.Mesh(
          makeLatheProfileGeo(THREE, microChamferProfile, 40),
          mats.darkLensChamfer
        );
        lensGroup.add(microChamfer);

        // (d) Deep Matte-Black Stepped Anti-Glare Internal Optical Barrel Pit (~12.5px real depth!)
        // 3 concentric stepped micro-baffle ledges stepping inward down into the dark cavity
        const b1 = boreR * 0.97;
        const b2 = boreR * 0.84;
        const b3 = boreR * 0.69;
        const barrelProfile = [
          [b3, pitFloorZ],
          [b3, pitFloorZ + 2.3],
          [b2, pitFloorZ + 2.7],
          [b2, pitFloorZ + 5.6],
          [b1, pitFloorZ + 6.1],
          [b1, zTop - 1.15],
          [glassR + 0.1, zTop - 0.95]
        ];
        const barrelMesh = new THREE.Mesh(
          makeLatheProfileGeo(THREE, barrelProfile, 36),
          mats.opticalBarrelBlack
        );
        lensGroup.add(barrelMesh);

        // Subtle dark-graphite chamfer catches on the internal stepped baffle rims (visible in 3D parallax!)
        const baffleStep1 = new THREE.Mesh(
          new THREE.RingGeometry(b2 - 0.4, b2 + 0.75, 36),
          mats.opticalBaffleEdge
        );
        baffleStep1.position.z = pitFloorZ + 5.75;
        lensGroup.add(baffleStep1);

        const baffleStep2 = new THREE.Mesh(
          new THREE.RingGeometry(b3 - 0.35, b3 + 0.65, 32),
          mats.opticalBaffleEdge
        );
        baffleStep2.position.z = pitFloorZ + 2.55;
        lensGroup.add(baffleStep2);

        // (e) Pitch-black deep optical pit floor + subtle recessed rectangular CMOS image sensor glint!
        const pitFloor = new THREE.Mesh(
          new THREE.CircleGeometry(b1 + 1.0, 28),
          mats.cavityBlack
        );
        pitFloor.position.z = pitFloorZ;
        lensGroup.add(pitFloor);

        const sensorW = boreR * 0.30;
        const sensorH = boreR * 0.22;
        const cmosGlint = new THREE.Mesh(
          new THREE.PlaneGeometry(sensorW, sensorH),
          mats.cmosSensorMat
        );
        cmosGlint.position.set(0, 0, pitFloorZ + 0.32);
        lensGroup.add(cmosGlint);

        // (f) Deep 7-Blade Dark-Metallic Circular Iris Aperture Ring surrounding the central pupil!
        const irisMesh = new THREE.Mesh(
          new THREE.CircleGeometry(b2 * 0.96, 36),
          mats.irisBladesMat
        );
        irisMesh.position.z = pitFloorZ + 2.15;
        irisMesh.renderOrder = 2;
        lensGroup.add(irisMesh);

        // (g) True 3D Recessed Convex Multi-Coated Inner Glass Element (visible through cover glass in parallax!)
        const innerR = b2 * 0.94;
        const innerBaseZ = pitFloorZ + 3.0;
        const innerSag = Math.min(3.4, innerR * 0.24);
        const innerLensPts = [];
        const domeRings = 6;
        for (let di = 0; di <= domeRings; di++) {
          const t = di / domeRings;
          const r = di === 0 ? 0.008 : innerR * Math.sin(t * Math.PI * 0.5);
          const z = innerBaseZ + innerSag * Math.cos(t * Math.PI * 0.5);
          innerLensPts.push([r, z]);
        }
        const innerLensMesh = new THREE.Mesh(
          makeLatheProfileGeo(THREE, innerLensPts, 32),
          createInnerOpticsMaterial(THREE, ls.arTint, ls.tag)
        );
        innerLensMesh.renderOrder = 4;
        lensGroup.add(innerLensMesh);

        // (h) Mid-barrel secondary dark optical lens retainer collar
        const retainerMesh = new THREE.Mesh(
          new THREE.RingGeometry(innerR * 0.92, b1 * 1.01, 36),
          mats.opticalRetainerMat
        );
        retainerMesh.position.z = innerBaseZ + 0.45;
        retainerMesh.renderOrder = 5;
        lensGroup.add(retainerMesh);

        // (i) TRUE TRANSPARENT SAPPHIRE CRYSTAL COVER GLASS DOME (flush at top of titanium ring!)
        // Gently crowned 0.58px optical dome so studio softbox streaks glide across with IOR 1.77 Fresnel!
        const coverPts = [];
        const coverBaseZ = zTop - 0.72;
        const coverSag = 0.58 * s;
        for (let ci = 0; ci <= 6; ci++) {
          const t = ci / 6;
          const r = ci === 0 ? 0.008 : glassR * Math.sin(t * Math.PI * 0.5);
          const z = coverBaseZ + coverSag * Math.cos(t * Math.PI * 0.5);
          coverPts.push([r, z]);
        }
        const coverGlass = new THREE.Mesh(
          makeLatheProfileGeo(THREE, coverPts, 36),
          mats.sapphireCoverMat
        );
        coverGlass.name = 'transparent-sapphire-cover';
        coverGlass.renderOrder = 8;
        lensGroup.add(coverGlass);
      };

      // Helper: Recessed True Tone LED Flash (Micro-Fresnel Diffuser under Transparent Convex Glass Dome!)
      const addTrueToneFlash = function (fs) {
        const fg = new THREE.Group();
        fg.name = 'truetone-flash';
        fg.position.set(fs.x, fs.y, 0);
        plateauGroup.add(fg);

        const fr = fs.r;
        const recessZ = pd - 2.2;

        // Recessed dark metallic bezel collar seating the flash slightly proud/flush with crisp shadow
        const bezelPts = [
          [fr * 0.85, recessZ],
          [fr * 0.85, pd - 0.15],
          [fr * 0.94, pd + 0.35],
          [fr * 1.08, pd + 0.25],
          [fr * 1.18, pd - 0.25]
        ];
        fg.add(new THREE.Mesh(makeLatheProfileGeo(THREE, bezelPts, 36), mats.darkLensTitanium));

        // Recessed dual-tone concentric micro-Fresnel diffuser disc deep inside cavity
        const diffuser = new THREE.Mesh(
          new THREE.CircleGeometry(fr * 0.87, 36),
          mats.trueToneFlashMat
        );
        diffuser.position.z = recessZ + 0.35;
        fg.add(diffuser);

        // Flush transparent convex sapphire cover glass jewel dome over the Fresnel diffuser!
        const domePts = [];
        for (let di = 0; di <= 6; di++) {
          const t = di / 6;
          const r = di === 0 ? 0.008 : (fr * 0.91) * Math.sin(t * Math.PI * 0.5);
          const z = (pd - 0.15) + (0.72 * s) * Math.cos(t * Math.PI * 0.5);
          domePts.push([r, z]);
        }
        const flashCover = new THREE.Mesh(
          makeLatheProfileGeo(THREE, domePts, 36),
          mats.flashCoverGlassMat
        );
        flashCover.renderOrder = 8;
        fg.add(flashCover);
      };

      // Helper: Recessed Deep Obsidian LiDAR Scanner (iPhone 18 Pro)
      const addLidarScanner = function (ls) {
        const lg = new THREE.Group();
        lg.name = 'lidar-scanner';
        lg.position.set(ls.x, ls.y, 0);
        plateauGroup.add(lg);

        const lr = ls.r;
        const recessZ = pd - 2.4;

        // Recessed dark metallic bezel collar
        const bezelPts = [
          [lr * 0.84, recessZ],
          [lr * 0.84, pd - 0.12],
          [lr * 0.94, pd + 0.30],
          [lr * 1.08, pd + 0.20],
          [lr * 1.18, pd - 0.25]
        ];
        lg.add(new THREE.Mesh(makeLatheProfileGeo(THREE, bezelPts, 36), mats.darkLensTitanium));

        // Deep obsidian IR VCSEL optical window
        const irDisc = new THREE.Mesh(
          new THREE.CircleGeometry(lr * 0.86, 36),
          mats.lidarOpticsMat
        );
        irDisc.position.z = recessZ + 0.45;
        lg.add(irDisc);

        // Transparent glossy sapphire cover glass flush at top
        const coverPts = [];
        for (let di = 0; di <= 6; di++) {
          const t = di / 6;
          const r = di === 0 ? 0.008 : (lr * 0.90) * Math.sin(t * Math.PI * 0.5);
          const z = (pd - 0.12) + (0.42 * s) * Math.cos(t * Math.PI * 0.5);
          coverPts.push([r, z]);
        }
        const lidarCover = new THREE.Mesh(
          makeLatheProfileGeo(THREE, coverPts, 36),
          mats.sapphireCoverMat
        );
        lidarCover.renderOrder = 8;
        lg.add(lidarCover);
      };

      // Build all optical camera assemblies
      lensSpecs.forEach(addOpticalLens);
      addTrueToneFlash(flashSpec);
      if (lidarSpec) addLidarScanner(lidarSpec);

      // Refined Recessed Rear Acoustic Microphone Pinhole
      if (micSpec.isPill) {
        // Subtle compact recessed acoustic micro-pill matching iPhone Duo studio hardware
        const micRim = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 9.6 * s, 4.6 * s, 0.45, 2.3 * s, 0.15),
          mats.darkLensTitanium
        );
        micRim.position.set(micSpec.x, micSpec.y, pd - 0.05);
        plateauGroup.add(micRim);

        const micBore = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 7.2 * s, 2.6 * s, 0.55, 1.3 * s, 0.08),
          mats.cavityBlack
        );
        micBore.position.set(micSpec.x, micSpec.y, pd + 0.06);
        plateauGroup.add(micBore);
      } else {
        const micChamfer = new THREE.Mesh(new THREE.RingGeometry(micSpec.r * 0.85, micSpec.r * 1.45, 20), mats.darkLensTitanium);
        micChamfer.position.set(micSpec.x, micSpec.y, pd + 0.02);
        plateauGroup.add(micChamfer);

        const rearMic = new THREE.Mesh(new THREE.CircleGeometry(micSpec.r * 0.92, 20), mats.cavityBlack);
        rearMic.position.set(micSpec.x, micSpec.y, pd + 0.08);
        plateauGroup.add(rearMic);
      }

      parent.add(plateauGroup);
      return plateauGroup;
    }

    function addSideButtons(THREE, parent, sideX, mat, specs) {
      const list = specs || [
        { y: 122, h: 34, depth: 6.2 },
        { y: 58, h: 52, depth: 6.2 },
        { y: -6, h: 52, depth: 6.2 }
      ];
      list.forEach(function (s) {
        const b = new THREE.Mesh(
          new THREE.RoundedBoxGeometry(3.4, s.h, s.depth || 6.2, 2, 1.5),
          mat
        );
        b.position.set(sideX, s.y, s.z || 0);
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
        const d = fitDist(780, 620, isNarrow ? 1.22 : 1.22);
        // Subtle right-front 3/4 hero angle showcasing thicker titanium body + right-edge USB-C port!
        const az = THREE.MathUtils.degToRad(15);
        const pol = THREE.MathUtils.degToRad(56);
        const target = new THREE.Vector3(0, 126, 146);
        const pos = new THREE.Vector3(
          target.x + d * Math.sin(pol) * Math.sin(az),
          target.y + d * Math.cos(pol),
          target.z + d * Math.sin(pol) * Math.cos(az)
        );
        return { pos: pos, target: target };
      }

      if (mode === 'duo-unfolded') {
        const d = fitDist(860, 636, 1.13);
        return { pos: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 0) };
      }

      if (mode === 'pro-portrait') {
        const d = fitDist(396, 776, 1.07);
        return { pos: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 0) };
      }

      if (mode === 'pro-landscape') {
        const d = fitDist(780, 402, 1.09);
        return { pos: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 0) };
      }

      // duo-cover (5.4" Folded)
      const d = fitDist(452, 636, 1.10);
      return { pos: new THREE.Vector3(0, 0, d), target: new THREE.Vector3(0, 0, 0) };
    }

    function isMobileTouchViewport() {
      const coarse = !!(global.matchMedia && global.matchMedia('(pointer: coarse)').matches);
      const narrow = (global.innerWidth || 1280) < 860;
      return coarse || narrow;
    }

    function applyOrbitLimits() {
      if (!ctx.controls) return;
      const c = ctx.controls;
      const mobileScrollSafe = isMobileTouchViewport();
      // Never hijack single-finger vertical page scroll on touch/mobile screens!
      c.enabled = !mobileScrollSafe;
      if (ctx.webgl && ctx.webgl.domElement) {
        ctx.webgl.domElement.style.pointerEvents = mobileScrollSafe ? 'none' : 'auto';
        ctx.webgl.domElement.style.cursor = mobileScrollSafe ? 'default' : 'grab';
      }
      // FULL 360° horizontal orbit + generous vertical orbit on ALL postures & devices!
      c.minAzimuthAngle = -Infinity;
      c.maxAzimuthAngle = Infinity;
      c.minPolarAngle = 0.12;
      c.maxPolarAngle = Math.PI - 0.12;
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

    /* Drive High-DPI WebGL GLSL Spatial/Positional Hinge Optical Veil (ZERO CSS 3D filter:blur!)
       Settles to EXACT 0.0 crystal sharpness at resting 0°, 106° Clamshell, and 180°. */
    function updateHingeOpticsMesh(key, factor, angleNorm, nowSec) {
      const mesh = ctx.ovOptics[key];
      if (!mesh || !mesh.material || !mesh.material.userData.uniforms) return;
      const u = mesh.material.userData.uniforms;
      const active = factor > 0.008;
      u.uFactor.value = active ? factor : 0.0;
      u.uFoldAngle.value = angleNorm;
      u.uTime.value = nowSec || 0;
    }

    function smoothstepRange(x, edge0, edge1) {
      const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
      return t * t * (3 - 2 * t);
    }

    function getScreenOpticsCache(screenEl) {
      if (!screenEl._opticsCache) {
        const optics = screenEl.querySelector('[data-fold-optics]');
        screenEl._opticsCache = {
          optics: optics,
          m1: optics ? optics.querySelector('.rds-fb-m1') : null,
          m2: optics ? optics.querySelector('.rds-fb-m2') : null,
          wedge: optics ? optics.querySelector('.rds-fb-wedge') : null,
          isFromOuterTop: optics ? optics.classList.contains('is-from-outer-top') : false
        };
      }
      return screenEl._opticsCache;
    }

    function driveFrostedWindow(screenEl, opts) {
      if (!screenEl) return;
      const o = opts || {};
      const blur = Math.max(0, Math.min(1, Number(o.blur) || 0));
      const dark = Math.max(0, Math.min(1, Number(o.dark) || 0));
      const blackout = Math.max(0, Math.min(1, Number(o.blackout) || 0));
      const cache = getScreenOpticsCache(screenEl);
      const optics = cache.optics;
      if (screenEl === ctx.screenEls.cover || screenEl === ctx.screenEls.foldLeft) {
        const edgeStr = blur > 0.012 ? ((blur * 68).toFixed(1) + 'px') : '0px';
        if (screenEl._lastEdgeDepth !== edgeStr) {
          screenEl._lastEdgeDepth = edgeStr;
          screenEl.style.setProperty('--edge-depth', edgeStr);
        }
      }
      const active = blur > 0.012 || dark > 0.012 || blackout > 0.012;
      if (screenEl._lastFolding !== active) {
        screenEl._lastFolding = active;
        screenEl.classList.toggle('is-folding', active);
      }

      if (!optics) return;
      if (!active) {
        if (optics._lastActive) {
          optics._lastActive = false;
          optics.classList.remove('is-active');
          optics._b1 = '0'; optics._b2 = '0'; optics._dk = '0'; optics._bo = '0';
          optics.style.setProperty('--fold-b1', '0');
          optics.style.setProperty('--fold-b2', '0');
          optics.style.setProperty('--fold-dark', '0');
          optics.style.setProperty('--fold-blackout', '0');
        }
        return;
      }
      if (!optics._lastActive) {
        optics._lastActive = true;
        optics.classList.add('is-active');
      }
      const b1Str = (cache.isFromOuterTop ? Math.min(1, Math.pow(blur, 0.92) * 1.08) : Math.min(1, blur * 3)).toFixed(3);
      const b2Str = Math.min(1, blur * 2).toFixed(3);
      const dkStr = dark.toFixed(3);
      const boStr = blackout.toFixed(3);
      if (optics._b1 !== b1Str) { optics._b1 = b1Str; optics.style.setProperty('--fold-b1', b1Str); }
      if (optics._b2 !== b2Str) { optics._b2 = b2Str; optics.style.setProperty('--fold-b2', b2Str); }
      if (optics._dk !== dkStr) { optics._dk = dkStr; optics.style.setProperty('--fold-dark', dkStr); }
      if (optics._bo !== boStr) { optics._bo = boStr; optics.style.setProperty('--fold-blackout', boStr); }
    }

    function updateBookRig(nowSec) {
      if (!ctx.duoBookGroup) return;
      const THREE = ctx.THREE;
      const deg = Math.max(0, Math.min(180, ctx.currentHingeDeg)); // 0 (closed cover) -> 180 (unfolded flat)
      const t = deg / 180;
      const foldRad = THREE.MathUtils.degToRad(180 - deg); // PI at 0deg -> 0 at 180deg
      const midSin = Math.sin(t * Math.PI);

      // STATIONARY SOFTWARE PLANE: Right half stays rock-steady parallel to viewer (rotation.y = 0!)
      // Only the Left Cover Leaf swings out of the software plane and converges back onto it!
      ctx.duoBookGroup.position.x = -206 * (1 - t);
      ctx.duoBookGroup.position.z = -9.75 * (1 - t) - midSin * 68;
      ctx.duoBookGroup.rotation.y = 0;

      // Front-surface hinge pivot (exact teardrop kinematics: 0.00px overlap at every fold angle 0°..180°!)
      // Right leaf spans z = -9.5..+9.5; Left leaf hangs at local z = -9.5 from pivot at z = +9.5 (+0.25px closed gap)!
      const zClosedGap = 0.25 * Math.pow(1 - t, 1.2);
      ctx.bookLeftPivot.position.z = 9.5 + zClosedGap;
      ctx.bookLeftMesh.position.z = -9.5;
      ctx.bookLeftPivot.rotation.y = foldRad;

      // Articulated spine barrel smoothly bridges both leaves when folded & sits flush when unfolded
      if (ctx.bookSpineMesh) {
        ctx.bookSpineMesh.position.z = 9.625 * (1 - t);
        ctx.bookSpineMesh.scale.set(1 + 0.18 * (1 - t), 1, 1 + 0.96 * (1 - t));
      }
      ctx.bookKnuckles.forEach(function (kn) {
        kn.position.z = 9.625 * (1 - t);
        kn.scale.set(1 + 0.14 * (1 - t), 1, 1 + 0.96 * (1 - t));
      });

      const isBook = ctx.mode === 'duo-cover' || ctx.mode === 'duo-unfolded';
      const inMidFold = isBook && deg > 2 && deg < 178.5;

      // Sync bent-half snapshot when actively mid-fold (2° .. 178.5°)
      if (inMidFold && !ctx.foldSnapshotActive) {
        ctx.foldSnapshotActive = true;
        ctx.onFoldNeedSnapshot && ctx.onFoldNeedSnapshot();
      } else if (!inMidFold && ctx.foldSnapshotActive) {
        ctx.foldSnapshotActive = false;
      }

      // ---- APPLE iPHONE DUO "FROSTED WINDOW + BLACK SPACE" SOFTWARE-PLANE PHYSICS ----
      // 1. Front Cover Display (peeling AWAY from software plane as deg goes 0° -> 72°):
      //    Hinge edge (LEFT) stays 100% sharp & flush; outer RIGHT edge lifts off the software plane,
      //    revealing pure-2D black space + silky 3-layer feathered spatial blur before powering off!
      const coverAngleRad = THREE.MathUtils.degToRad(Math.min(90, deg));
      const coverSin = isBook ? Math.sin(coverAngleRad) : 0;
      const coverBlur = deg > 1.5 ? Math.pow(coverSin, 0.90) : 0;
      const coverDark = deg > 1.5 ? Math.pow(coverSin, 1.30) * 0.85 : 0;
      const coverBlackout = isBook ? smoothstepRange(deg, 40, 72) : 0;

      // The two snapshots share a single plane and overlap by two CSS pixels.
      const alphaDeg = 180 - deg; // degrees left wing stands off the flat software plane
      const innerAngleRad = THREE.MathUtils.degToRad(Math.min(90, alphaDeg));
      const innerSin = inMidFold ? Math.sin(innerAngleRad) : 0;
      const leftBlur = inMidFold ? Math.pow(innerSin, 0.86) : 0;
      const leftDark = inMidFold ? Math.pow(innerSin, 1.28) * 0.82 : 0;
      // Inner displays wake up EARLY (14° -> 42°) so the software-plane blur feels alive right as you open the Duo!
      const innerBlackout = inMidFold ? (1 - smoothstepRange(deg, 14, 42)) : 0;
      const coverFade = 1 - smoothstepRange(deg, 52, 72);
      ctx.ovBezels.cover.material.opacity = coverFade;
      const activeMetric = deg < 90 ? coverBlur * coverFade : leftBlur;
      ctx.hingeOpticsFactor = activeMetric > 0.012 ? Number(activeMetric.toFixed(3)) : 0;
      ctx.foldBlurPx = activeMetric > 0.012 ? Number((activeMetric * 5.0).toFixed(2)) : 0;
      ctx.spatialBlurPx = activeMetric > 0.012 ? Number((Math.min(1, activeMetric * 2) * 42).toFixed(2)) : 0;

      driveFrostedWindow(ctx.screenEls.cover, {
        blur: coverBlur, dark: coverDark, blackout: coverBlackout
      });
      driveFrostedWindow(ctx.screenEls.flat, { blur: 0, dark: 0, blackout: 0 });
      driveFrostedWindow(ctx.screenEls.foldLeft, {
        blur: leftBlur, dark: leftDark, blackout: innerBlackout
      });
      // Plane-locked Right Half: NEVER blurs, NEVER shifts! Only wakes smoothly from black on hardware handoff!
      driveFrostedWindow(ctx.screenEls.foldRight, {
        blur: 0, dark: 0, blackout: innerBlackout
      });

      // Layer 3 subtle frosted-glass scattering overlay (ZERO on plane-locked foldRight & flat!)
      updateHingeOpticsMesh('cover', coverBlur * coverFade * (1 - coverBlackout * 0.85), t, nowSec);
      updateHingeOpticsMesh('flat', 0, t, nowSec);
      updateHingeOpticsMesh('foldLeft', leftBlur * (1 - innerBlackout * 0.85), t, nowSec);
      updateHingeOpticsMesh('foldRight', 0, t, nowSec);

      // Illuminate rear 5.4" Cover Display with sculpted iOS 27 wallpaper when unfolded / tent-open (>82°)!
      if (ctx.coverGlassMat && ctx.coverGlassMat.userData && ctx.coverGlassMat.userData.uniforms) {
        ctx.coverGlassMat.userData.uniforms.uWallpaperLit.value = isBook ? smoothstepRange(deg, 82, 108) : 0.0;
      }

      if (ctx.shadowMesh && isBook) {
        const sw = 490 + 440 * t;
        ctx.shadowMesh.scale.set(sw, 195, 1);
        ctx.shadowMesh.position.set(0, -334, -10);
        ctx.shadowMesh.rotation.set(-Math.PI / 2, 0, 0);
      }
    }

    function updateClamRig(nowSec) {
      if (!ctx.duoClamGroup || !ctx.clamTopPivot) return;
      const THREE = ctx.THREE;
      const tiltBackDeg = ctx.currentClamAngleDeg - 90;
      ctx.clamTopPivot.rotation.x = -THREE.MathUtils.degToRad(tiltBackDeg);

      // Bottom KeyDeck stays flat on desk (0 blur!). Top Lid free top edge softly converges on 106°!
      if (ctx.mode === 'duo-clamshell') {
        const motionDelta = Math.abs(ctx.targetClamAngleDeg - ctx.currentClamAngleDeg);
        const clamFactor = motionDelta > 0.45 ? Math.min(1, motionDelta / 38) : 0;
        ctx.hingeOpticsFactor = clamFactor > 0.012 ? Number(clamFactor.toFixed(3)) : 0;
        ctx.foldBlurPx = clamFactor > 0.012 ? Number((clamFactor * 6.0).toFixed(2)) : 0;
        ctx.spatialBlurPx = clamFactor > 0.012 ? Number((clamFactor * 20.0).toFixed(2)) : 0;
        driveFrostedWindow(ctx.screenEls.clamTop, { blur: clamFactor * 0.85, dark: clamFactor * 0.35, blackout: 0 });
        driveFrostedWindow(ctx.screenEls.clamBottom, { blur: 0, dark: 0, blackout: 0 });
        updateHingeOpticsMesh('clamTop', clamFactor * 0.8, ctx.currentClamAngleDeg / 180, nowSec);
        updateHingeOpticsMesh('clamBottom', 0, ctx.currentClamAngleDeg / 180, nowSec);
      } else {
        driveFrostedWindow(ctx.screenEls.clamTop, { blur: 0, dark: 0, blackout: 0 });
        driveFrostedWindow(ctx.screenEls.clamBottom, { blur: 0, dark: 0, blackout: 0 });
        updateHingeOpticsMesh('clamTop', 0, 0.5, nowSec);
        updateHingeOpticsMesh('clamBottom', 0, 0.5, nowSec);
      }

      if (ctx.shadowMesh && ctx.mode === 'duo-clamshell') {
        ctx.shadowMesh.scale.set(780, 560, 1);
        ctx.shadowMesh.position.set(0, -2, 178);
        ctx.shadowMesh.rotation.set(-Math.PI / 2, 0, 0);
      }
    }

    function updateProRig() {
      if (!ctx.proGroup) return;
      ctx.proGroup.rotation.z = ctx.currentProRotZ;
      const isPort = ctx.mode === 'pro-portrait';
      const isLand = ctx.mode === 'pro-landscape';
      if (isPort || isLand) {
        ctx.hingeOpticsFactor = 0;
        ctx.foldBlurPx = 0;
        ctx.spatialBlurPx = 0;
      }

      if (ctx.shadowMesh && (isPort || isLand)) {
        ctx.shadowMesh.scale.set(isLand ? 780 : 408, 180, 1);
        ctx.shadowMesh.position.set(0, isLand ? -206 : -402, -10);
        ctx.shadowMesh.rotation.set(-Math.PI / 2, 0, 0);
      }
    }

    /* Bulletproof Per-Leaf World-Space Backface Culling + Exact 3D Ray-vs-Top-Lid Occlusion!
       - Keeps EVERY display crisp all the way down to razor-thin side grazing angles (dot > 0.005)!
       - NEVER blanks out Clamshell KeyDeck or Top Screen in side-profile orbit!
       - Still guarantees 0 CSS3D bleed-through when orbiting 180° behind the Top Lid! */
    const _tmpPos = { v: null };
    const _tmpQuat = { v: null };
    const _tmpNorm = { v: null };
    const _tmpToCam = { v: null };
    const _tmpLidCam = { v: null };
    const _tmpLidPt = { v: null };

    function isCssObjFacingCamera(cssObj, minDot) {
      if (!cssObj || !ctx.camera || !ctx.THREE) return false;
      const THREE = ctx.THREE;
      if (!_tmpPos.v) {
        _tmpPos.v = new THREE.Vector3();
        _tmpQuat.v = new THREE.Quaternion();
        _tmpNorm.v = new THREE.Vector3();
        _tmpToCam.v = new THREE.Vector3();
      }
      cssObj.updateWorldMatrix(true, false);
      _tmpPos.v.setFromMatrixPosition(cssObj.matrixWorld);
      _tmpQuat.v.setFromRotationMatrix(cssObj.matrixWorld);
      _tmpNorm.v.set(0, 0, 1).applyQuaternion(_tmpQuat.v).normalize();
      _tmpToCam.v.copy(ctx.camera.position).sub(_tmpPos.v).normalize();
      return _tmpNorm.v.dot(_tmpToCam.v) > (typeof minDot === 'number' ? minDot : 0.005);
    }

    /* Universal Zero-Alloc 3D Ray-Plane Slab Occlusion for ANY Screen vs ANY Titanium Leaf!
       Transforms camera & the 8 corners of `localBox` (in `occluderMat` space) into `screenCssObj`'s
       local 2D plane (z = 0, front normal +Z), clips all 12 box edges to z in [0.1, camL.z - 2.0],
       projects onto z = 0, computes 2D convex hull clipped to [0..cssW] x [0..cssH], and returns
       a constant-syntax `polygon(evenodd, ...)` so 0.0px EVER bleeds from ANY 360° angle with ZERO flicker! */
    const OCC_EDGES = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7]
    ];

    function computeSlabOcclusionOnScreen(localBox, occluderMat, screenCssObj, cssW, cssH, cornerRadiusOpts) {
      const noOccClip = 'polygon(evenodd, 0px 0px, ' + cssW + 'px 0px, ' + cssW + 'px ' + cssH + 'px, 0px ' + cssH + 'px, 0px 0px)';
      if (!occluderMat || !screenCssObj || !ctx.camera || !ctx.THREE) {
        return { fullyBlocked: false, hasHole: false, clipPath: noOccClip };
      }
      const THREE = ctx.THREE;
      if (!ctx._occInvMat) {
        ctx._occInvMat = screenCssObj.matrixWorld.clone();
        ctx._occRelMat = screenCssObj.matrixWorld.clone();
        ctx._occCamL = new THREE.Vector3();
        ctx._occPts = [];
        for (let k = 0; k < 8; k++) ctx._occPts.push(new THREE.Vector3());
      }

      screenCssObj.updateWorldMatrix(true, false);
      ctx._occInvMat.copy(screenCssObj.matrixWorld).invert();
      ctx._occCamL.copy(ctx.camera.position).applyMatrix4(ctx._occInvMat);
      const camX = ctx._occCamL.x, camY = ctx._occCamL.y, camZ = ctx._occCamL.z;
      if (camZ <= 1.5) return { fullyBlocked: false, hasHole: false, clipPath: noOccClip };

      ctx._occRelMat.multiplyMatrices(ctx._occInvMat, occluderMat);
      const x0 = localBox[0], x1 = localBox[1], y0 = localBox[2], y1 = localBox[3], z0 = localBox[4], z1 = localBox[5];
      const pts = ctx._occPts;
      pts[0].set(x0, y0, z0).applyMatrix4(ctx._occRelMat);
      pts[1].set(x1, y0, z0).applyMatrix4(ctx._occRelMat);
      pts[2].set(x1, y1, z0).applyMatrix4(ctx._occRelMat);
      pts[3].set(x0, y1, z0).applyMatrix4(ctx._occRelMat);
      pts[4].set(x0, y0, z1).applyMatrix4(ctx._occRelMat);
      pts[5].set(x1, y0, z1).applyMatrix4(ctx._occRelMat);
      pts[6].set(x1, y1, z1).applyMatrix4(ctx._occRelMat);
      pts[7].set(x0, y1, z1).applyMatrix4(ctx._occRelMat);

      const minZ = 0.15;
      const maxZ = camZ - 2.0;
      const halfW = cssW * 0.5;
      const halfH = cssH * 0.5;
      const proj = [];
      const pushPoint = function (px, py, pz) {
        const dz = pz - camZ;
        if (Math.abs(dz) < 1e-4) return;
        const t = -camZ / dz;
        if (t <= 0) return;
        const hx = camX + t * (px - camX);
        const hy = camY + t * (py - camY);
        proj.push([hx + halfW, halfH - hy]);
      };

      for (let i = 0; i < 12; i++) {
        const a = pts[OCC_EDGES[i][0]];
        const b = pts[OCC_EDGES[i][1]];
        let ax = a.x, ay = a.y, az = a.z;
        let bx = b.x, by = b.y, bz = b.z;
        if (az < minZ && bz < minZ) continue;
        if (az > maxZ && bz > maxZ) continue;
        if (az < minZ) {
          const f = (minZ - az) / (bz - az);
          ax += f * (bx - ax); ay += f * (by - ay); az = minZ;
        } else if (bz < minZ) {
          const f = (minZ - bz) / (az - bz);
          bx += f * (ax - bx); by += f * (ay - by); bz = minZ;
        }
        if (az > maxZ && bz > maxZ) continue;
        if (az > maxZ) {
          const f = (maxZ - az) / (bz - az);
          ax += f * (bx - ax); ay += f * (by - ay); az = maxZ;
        } else if (bz > maxZ) {
          const f = (maxZ - bz) / (az - bz);
          bx += f * (ax - bx); by += f * (ay - by); bz = maxZ;
        }
        pushPoint(ax, ay, az);
        pushPoint(bx, by, bz);
      }

      if (proj.length < 3) return { fullyBlocked: false, hasHole: false, clipPath: noOccClip };

      proj.sort(function (p, q) { return p[0] !== q[0] ? p[0] - q[0] : p[1] - q[1]; });
      const cross = function (o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); };
      const lower = [];
      for (let i = 0; i < proj.length; i++) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], proj[i]) <= 0) lower.pop();
        lower.push(proj[i]);
      }
      const upper = [];
      for (let i = proj.length - 1; i >= 0; i--) {
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], proj[i]) <= 0) upper.pop();
        upper.push(proj[i]);
      }
      lower.pop();
      upper.pop();
      let poly = lower.concat(upper);
      if (poly.length < 3) return { fullyBlocked: false, hasHole: false, clipPath: noOccClip };

      const clipEdge = function (arr, insideFn, intersectFn) {
        if (!arr.length) return [];
        const out = [];
        let s = arr[arr.length - 1];
        let sIn = insideFn(s);
        for (let i = 0; i < arr.length; i++) {
          const e = arr[i];
          const eIn = insideFn(e);
          if (eIn) {
            if (!sIn) out.push(intersectFn(s, e));
            out.push(e);
          } else if (sIn) {
            out.push(intersectFn(s, e));
          }
          s = e;
          sIn = eIn;
        }
        return out;
      };
      poly = clipEdge(poly, function (p) { return p[0] >= 0; }, function (a, b) { const t = (0 - a[0]) / (b[0] - a[0]); return [0, a[1] + t * (b[1] - a[1])]; });
      poly = clipEdge(poly, function (p) { return p[0] <= cssW; }, function (a, b) { const t = (cssW - a[0]) / (b[0] - a[0]); return [cssW, a[1] + t * (b[1] - a[1])]; });
      poly = clipEdge(poly, function (p) { return p[1] >= 0; }, function (a, b) { const t = (0 - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), 0]; });
      poly = clipEdge(poly, function (p) { return p[1] <= cssH; }, function (a, b) { const t = (cssH - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), cssH]; });

      if (poly.length < 3) return { fullyBlocked: false, hasHole: false, clipPath: noOccClip };

      let area2 = 0;
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        area2 += p[0] * q[1] - q[0] * p[1];
      }
      const area = Math.abs(area2) * 0.5;
      if (area < 4.0) return { fullyBlocked: false, hasHole: false, clipPath: noOccClip };
      if (area >= cssW * cssH * 0.985) return { fullyBlocked: true, hasHole: true, clipPath: noOccClip };

      const holePts = poly.map(function (p) { return p[0].toFixed(1) + 'px ' + p[1].toFixed(1) + 'px'; });
      holePts.push(holePts[0]);
      return {
        fullyBlocked: false,
        hasHole: true,
        clipPath: 'polygon(evenodd, 0px 0px, ' + cssW + 'px 0px, ' + cssW + 'px ' + cssH + 'px, 0px ' + cssH + 'px, 0px 0px, ' + holePts.join(', ') + ')'
      };
    }

    function applyStableClip(el, occ, fallbackEmpty) {
      if (!el) return;
      const next = (occ && occ.hasHole) ? occ.clipPath : (fallbackEmpty ? '' : (occ ? occ.clipPath : ''));
      if (el._lastClip !== next) {
        el._lastClip = next;
        el.style.clipPath = next;
        el.style.webkitClipPath = next;
      }
    }

    // Precomputed local rounded-rect vertex tables for zero-alloc, zero-trig per-frame book window projection!
    const BOOK_WINDOW_TEMPLATES = (function () {
      const build = function (cover) {
        const coords = [];
        const steps = 6;
        for (let corner = 0; corner < 4; corner++) {
          const right = corner === 1 || corner === 2;
          const bottom = corner >= 2;
          const radius = right ? (cover ? 33 : 0) : (cover ? 7 : 33);
          const cx = right ? (cover ? 199 : 207) - radius : -199 + radius;
          const cy = (bottom ? -1 : 1) * (295 - radius);
          for (let step = 0; step <= steps; step++) {
            const angle = (corner + step / steps) * Math.PI / 2;
            coords.push(cx - radius * Math.cos(angle), cy + radius * Math.sin(angle));
          }
        }
        return coords;
      };
      return { cover: build(true), foldLeft: build(false) };
    })();

    // Intersect eye rays through the rounded glass rim with the fixed CSS plane (zero per-frame allocations!).
    // In the front hemisphere the right slab lies entirely behind both planes.
    // The moving slab can still occlude the right display (handled separately).
    function projectBookWindow(key) {
      const cover = key === 'cover';
      const obj = ctx.cssObjs[key];
      const glass = ctx.ovBezels[key];
      if (!isCssObjFacingCamera(obj) || !isCssObjFacingCamera(glass)) return false;
      if (!ctx._projInv) {
        ctx._projInv = obj.matrixWorld.clone();
        ctx._projRel = obj.matrixWorld.clone();
        ctx._projEye = new ctx.THREE.Vector3();
        ctx._projPt = new ctx.THREE.Vector3();
      }
      ctx._projInv.copy(obj.matrixWorld).invert();
      ctx._projEye.copy(ctx.camera.position).applyMatrix4(ctx._projInv);
      ctx._projRel.multiplyMatrices(ctx._projInv, glass.matrixWorld);
      const eye = ctx._projEye;
      const point = ctx._projPt;
      const width = cover ? 398 : 406;
      const halfW = width * 0.5;
      const coords = cover ? BOOK_WINDOW_TEMPLATES.cover : BOOK_WINDOW_TEMPLATES.foldLeft;
      const points = new Array(coords.length >> 1);
      let span = 0;
      for (let i = 0, pi = 0; i < coords.length; i += 2, pi++) {
        point.set(coords[i], coords[i + 1], 0).applyMatrix4(ctx._projRel);
        // At grazing views the free edge can pass the eye plane.
        const t = eye.z / Math.max(0.5, eye.z - point.z);
        const px = eye.x + (point.x - eye.x) * t;
        const py = eye.y + (point.y - eye.y) * t;
        const u = px + halfW;
        const s = cover ? u : width - u;
        if (s > span) span = s;
        points[pi] = u.toFixed(1) + 'px ' + (295 - py).toFixed(1) + 'px';
      }
      const el = obj.element;
      applyStableClip(el, { hasHole: true, clipPath: 'polygon(evenodd, ' + points.join(',') + ')' });
      const spanStr = Math.min(width, span).toFixed(1) + 'px';
      if (el._lastWindowSpan !== spanStr) {
        el._lastWindowSpan = spanStr;
        // Because --window-span has inherits:false (@property), setting it directly on the 4 leaf
        // elements avoids invalidating style on the 1,200+ DOM nodes inside the UI & blur clones!
        el.style.setProperty('--window-span', spanStr);
        const cache = getScreenOpticsCache(el);
        if (cache.m1) cache.m1.style.setProperty('--window-span', spanStr);
        if (cache.m2) cache.m2.style.setProperty('--window-span', spanStr);
        if (cache.wedge) cache.wedge.style.setProperty('--window-span', spanStr);
      }
      return span > 0;
    }

    function updateCssVisibilityAndCrease() {
      if (!ctx.ready) return;
      const isBook = ctx.mode === 'duo-cover' || ctx.mode === 'duo-unfolded';
      const isClam = ctx.mode === 'duo-clamshell';
      const isPort = ctx.mode === 'pro-portrait';
      const isLand = ctx.mode === 'pro-landscape';
      const deg = ctx.currentHingeDeg;
      const inMidFold = isBook && deg > 2 && deg < 178.5;

      // Exact 360° Ray-Plane Occlusion for BOTH Clamshell leaves & ALL mid-fold Book leaves!
      if (isBook && ctx.duoBookGroup) ctx.duoBookGroup.updateWorldMatrix(true, true);
      if (isClam && ctx.duoClamGroup) ctx.duoClamGroup.updateWorldMatrix(true, true);

      const clamBottomOcc = isClam && ctx.clamTopPivot
        ? computeSlabOcclusionOnScreen([-303.5, 303.5, -2.0, 397.5, -10.5, 10.5], ctx.clamTopPivot.matrixWorld, ctx.cssObjs.clamBottom, 590, 384)
        : null;
      const clamTopOcc = isClam && ctx.duoClamGroup
        ? computeSlabOcclusionOnScreen([-303.5, 303.5, -1.5, 20.5, -2.0, 397.5], ctx.duoClamGroup.matrixWorld, ctx.cssObjs.clamTop, 590, 384)
        : null;

      // Stop occluder slabs 2.5px BEFORE the hinge (x = 0) so NEITHER leaf ever clips a black hairline slit at the crease!
      const foldRightOcc = (inMidFold && ctx.bookLeftMesh)
        ? computeSlabOcclusionOnScreen([-413.5, -2.5, -303.5, 303.5, -10.5, 10.5], ctx.bookLeftMesh.matrixWorld, ctx.cssObjs.foldRight, 406, 590)
        : null;
      const leftVisible = inMidFold && deg >= 20 && projectBookWindow('foldLeft');
      const coverVisible = isBook && deg < 72 && projectBookWindow('cover');

      // Apply exact silhouette polygon clips (constant polygon(evenodd) on book halves -> ZERO clip-layer flicker!)
      applyStableClip(ctx.screenEls.clamBottom, clamBottomOcc, true);
      applyStableClip(ctx.screenEls.clamTop, clamTopOcc, true);
      if (isBook) applyStableClip(ctx.screenEls.foldRight, foldRightOcc || {
        clipPath: 'polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0)'
      }, false);

      const want = {
        cover: coverVisible,
        // Pre-composite flat 2° early (z = +0.50 behind foldLeft/Right z = +0.55) for ZERO 1-frame settle blink!
        flat: isBook && deg >= 176.5,
        // Inner screens wake up EARLY (20° / 12°) so the frosted software plane is alive right away!
        foldLeft: leftVisible,
        foldRight: inMidFold && deg >= 12 && !(foldRightOcc && foldRightOcc.fullyBlocked),
        // NEVER prematurely shut off Clamshell Top Screen at low front angles — clip ONLY what's behind base!
        clamTop: isClam && !(clamTopOcc && clamTopOcc.fullyBlocked),
        clamBottom: isClam && !(clamBottomOcc && clamBottomOcc.fullyBlocked),
        proPortrait: isPort,
        proLandscape: isLand
      };

      const facingMap = {};
      const bookKeys = { cover: true, flat: true, foldLeft: true, foldRight: true };
      Object.keys(want).forEach(function (k) {
        const obj = ctx.cssObjs[k];
        const el = ctx.screenEls[k];
        if (!obj || !el) return;
        const minDot = (k === 'foldLeft' || (k === 'cover' && deg > 4)) ? 0.06 : 0.005;
        const show = want[k] && isCssObjFacingCamera(obj, minDot);
        facingMap[k] = show;

        // ZERO-FLICKER GPU TEXTURE RETENTION + ZERO REDUNDANT STYLE WRITES:
        // In Book mode, keep all 4 book CSS3D layers HOT in VRAM (obj.visible = true -> NEVER display:none!)
        // and switch via visibility/opacity so macOS Chromium Metal NEVER drops black frames mid-fold!
        let nextVis, nextOp;
        if (bookKeys[k] && isBook) {
          obj.visible = true;
          if (k === 'cover') {
            const coverFade = show ? ctx.ovBezels.cover.material.opacity : 0;
            const vis = coverFade > 0.01;
            nextVis = vis ? 'visible' : 'hidden';
            nextOp = vis ? coverFade.toFixed(3) : '0';
          } else {
            nextVis = show ? 'visible' : 'hidden';
            nextOp = show ? '1' : '0';
          }
        } else {
          obj.visible = show;
          nextVis = show ? 'visible' : 'hidden';
          nextOp = show ? '1' : '0';
        }
        if (el._lastVis !== nextVis) { el._lastVis = nextVis; el.style.visibility = nextVis; }
        if (el._lastOp !== nextOp) { el._lastOp = nextOp; el.style.opacity = nextOp; }
        const nextPe = (show && k !== 'foldLeft' && k !== 'foldRight') ? 'auto' : 'none';
        if (el._lastPe !== nextPe) { el._lastPe = nextPe; el.style.pointerEvents = nextPe; }
      });

      // Sync Layer 3 GLSL SDF Concentric Bezels & High-DPI Spatial Hinge Optical Veils!
      if (ctx.ovBookGroup) ctx.ovBookGroup.visible = isBook;
      if (ctx.ovClamGroup) ctx.ovClamGroup.visible = isClam;
      if (ctx.ovProGroup) ctx.ovProGroup.visible = isPort || isLand;

      const bezelVis = {
        cover: !!facingMap.cover && deg < 72,
        flat: !!facingMap.flat,
        foldLeft: !!facingMap.foldLeft,
        foldRight: !!facingMap.foldRight,
        clamTop: !!facingMap.clamTop,
        clamBottom: !!facingMap.clamBottom,
        pro: !!(facingMap.proPortrait || facingMap.proLandscape)
      };
      Object.keys(bezelVis).forEach(function (k) {
        if (ctx.ovBezels[k]) ctx.ovBezels[k].visible = bezelVis[k];
      });

      Object.keys(ctx.ovOptics).forEach(function (k) {
        const m = ctx.ovOptics[k];
        if (!m) return;
        const u = m.material && m.material.userData && m.material.userData.uniforms;
        const hasOptics = !!(u && u.uFactor.value > 0.008);
        m.visible = !!facingMap[k] && hasOptics;
      });

      // Whisper-Subtle Dynamic OLED Micro-Crease reflection shift coupled to camera azimuth angle!
      // Barely visible straight-on (~0.008), delicately catches light only as you tilt/orbit in 3D!
      if (ctx.screenEls.flat && ctx.camera && ctx.controls && facingMap.flat) {
        const flatCrease = ctx._flatCreaseEl || (ctx._flatCreaseEl = ctx.screenEls.flat.querySelector('[data-oled-crease]'));
        if (flatCrease) {
          const dx = ctx.camera.position.x - ctx.controls.target.x;
          const dz = ctx.camera.position.z - ctx.controls.target.z;
          const azRad = Math.atan2(dx, Math.max(1, Math.abs(dz)));
          const shift = Math.max(-1, Math.min(1, azRad / 0.72));
          const glint = Math.min(0.055, 0.006 + Math.abs(shift) * 0.048);
          const sStr = shift.toFixed(3);
          const gStr = glint.toFixed(3);
          if (flatCrease._lastShift !== sStr) { flatCrease._lastShift = sStr; flatCrease.style.setProperty('--crease-shift', sStr); }
          if (flatCrease._lastGlint !== gStr) { flatCrease._lastGlint = gStr; flatCrease.style.setProperty('--crease-glint', gStr); }
        }
      }
    }

    function syncVisibility() {
      if (!ctx.ready) return;
      const isBook = ctx.mode === 'duo-cover' || ctx.mode === 'duo-unfolded';
      const isClam = ctx.mode === 'duo-clamshell';
      const isPro = ctx.mode === 'pro-portrait' || ctx.mode === 'pro-landscape';

      ctx.duoBookGroup.visible = isBook;
      ctx.duoClamGroup.visible = isClam;
      ctx.proGroup.visible = isPro;
      updateCssVisibilityAndCrease();
    }

    function setMode(nextMode, instant) {
      const prevMode = ctx.mode;
      ctx.mode = nextMode;
      ctx.manualScrubbing = false;
      if (nextMode === 'duo-cover') ctx.targetHingeDeg = 0;
      else if (nextMode === 'duo-unfolded') ctx.targetHingeDeg = 180;
      else if (nextMode === 'duo-clamshell') {
        ctx.targetClamAngleDeg = 106;
        if (prevMode !== 'duo-clamshell' && !instant) {
          ctx.currentClamAngleDeg = 152;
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

      // Pre-populate all book surfaces & static pre-blurred clones BEFORE animation frame 0 (zero mid-fold hitch!)
      if ((nextMode === 'duo-cover' || nextMode === 'duo-unfolded') && prevMode !== nextMode) {
        ctx.onFoldNeedSnapshot && ctx.onFoldNeedSnapshot();
      }

      applyOrbitLimits();
      updateBookRig();
      updateClamRig();
      updateProRig();
      ctx._syncCssMirrors && ctx._syncCssMirrors();
      syncVisibility();

      const w = Math.max(300, viewportEl.clientWidth || 860);
      const h = Math.max(360, viewportEl.clientHeight || 672);
      const pose = computeCameraPose(nextMode, w, h);
      if (instant || prevMode === nextMode) setCameraImmediate(pose);
      else tweenCameraTo(pose);
      ctx._wakeLoop && ctx._wakeLoop();
    }

    /* Direct live scrubbing of the 3D Duo Book Hinge (0° — 180°) */
    function setHingeAngle(deg, instant) {
      const clamped = Math.max(0, Math.min(180, Number(deg) || 0));
      const wasClamOrPro = ctx.mode !== 'duo-cover' && ctx.mode !== 'duo-unfolded';
      ctx.mode = clamped >= 90 ? 'duo-unfolded' : 'duo-cover';
      ctx.manualScrubbing = true;
      ctx.targetHingeDeg = clamped;
      if (instant !== false) {
        ctx.currentHingeDeg = clamped;
      }
      if (!ctx.ready) {
        updateFallbackLayout();
        return;
      }
      applyOrbitLimits();
      updateBookRig();
      ctx._syncCssMirrors && ctx._syncCssMirrors();
      syncVisibility();

      // Fit camera smoothly to frame the opening/closing Duo cleanly with zero edge clipping!
      const w = Math.max(300, viewportEl.clientWidth || 860);
      const h = Math.max(360, viewportEl.clientHeight || 672);
      if (wasClamOrPro || (!ctx.isOrbited && clamped > 5 && clamped < 175)) {
        const pose = computeCameraPose('duo-unfolded', w, h);
        // Pull camera slightly back during mid-fold so the swung-forward left wing fits 100% in frame!
        pose.pos.z *= 1.24;
        if (instant !== false) setCameraImmediate(pose);
        else tweenCameraTo(pose);
      } else if (!ctx.isOrbited && (clamped <= 5 || clamped >= 175)) {
        const pose = computeCameraPose(clamped >= 175 ? 'duo-unfolded' : 'duo-cover', w, h);
        if (instant !== false) setCameraImmediate(pose);
        else tweenCameraTo(pose);
      }
      ctx._wakeLoop && ctx._wakeLoop();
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
      if (ctx.overlayWebgl) ctx.overlayWebgl.setSize(w, h, false);
      ctx.css3d.setSize(w, h);
      applyOrbitLimits();
      const pose = computeCameraPose(ctx.mode, w, h);
      if (!ctx.isOrbited) {
        setCameraImmediate(pose);
      } else {
        ctx.defaultCamPos = pose.pos.clone();
        ctx.defaultCamTarget = pose.target.clone();
      }
      ctx._wakeLoop && ctx._wakeLoop();
    }

    function resetOrbit() {
      if (!ctx.ready) return;
      const w = Math.max(300, viewportEl.clientWidth || 860);
      const h = Math.max(360, viewportEl.clientHeight || 672);
      tweenCameraTo(computeCameraPose(ctx.mode, w, h));
      ctx.isOrbited = false;
      ctx.lastReportedOrbited = false;
      onOrbitChange && onOrbitChange(false);
      ctx._wakeLoop && ctx._wakeLoop();
    }

    function orbitTo(azimuthDeg, polarDeg, smooth, opts) {
      if (!ctx.ready || !ctx.controls) return;
      const THREE = ctx.THREE;
      const o = opts || {};
      const baseTarget = ctx.defaultCamTarget ? ctx.defaultCamTarget.clone() : ctx.controls.target.clone();
      const target = baseTarget.clone();
      if (Array.isArray(o.targetOffset) && o.targetOffset.length === 3) {
        target.set(
          baseTarget.x + (Number(o.targetOffset[0]) || 0),
          baseTarget.y + (Number(o.targetOffset[1]) || 0),
          baseTarget.z + (Number(o.targetOffset[2]) || 0)
        );
      }
      const baseDist = (ctx.defaultCamPos && ctx.defaultCamTarget)
        ? ctx.defaultCamPos.distanceTo(ctx.defaultCamTarget)
        : (ctx.camera.position.distanceTo(ctx.controls.target) || 1260);
      const distScale = typeof o.distScale === 'number' && o.distScale > 0.15 ? o.distScale : 1.0;
      const d = baseDist * distScale;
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
        ctx.controls.target.copy(target);
        ctx.camera.position.copy(nextPos);
        ctx.controls.update();
        updateCssVisibilityAndCrease();
      }
      const drifted = !ctx.defaultCamPos || nextPos.distanceTo(ctx.defaultCamPos) > 26;
      ctx.isOrbited = drifted;
      ctx.lastReportedOrbited = drifted;
      onOrbitChange && onOrbitChange(drifted);
      ctx._wakeLoop && ctx._wakeLoop();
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
      ['cover', 'flat', 'clamTop', 'clamBottom', 'proPortrait', 'proLandscape'].forEach(function (k) {
        if (screens[k]) fallbackWrap.appendChild(screens[k]);
      });
      viewportEl.appendChild(fallbackWrap);
      updateFallbackLayout();
    }

    function updateFallbackLayout() {
      if (!ctx.fallback || !fallbackWrap) return;
      fallbackWrap.setAttribute('data-mode', ctx.mode);
      Object.keys(screens).forEach(function (k) {
        const el = screens[k];
        el.style.display = 'none';
        el.style.visibility = 'visible';
        el.style.opacity = '1';
        el.style.pointerEvents = 'auto';
        el.style.marginTop = '';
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
      const targetW = ctx.mode === 'duo-unfolded' ? 826
        : (ctx.mode === 'duo-clamshell' ? 606
          : (ctx.mode === 'pro-landscape' ? 743
            : (ctx.mode === 'pro-portrait' ? 357 : 414)));
      const scale = Math.min(1, (w - 24) / targetW);
      fallbackWrap.style.transform = 'scale(' + scale.toFixed(4) + ')';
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

        let webgl = null;
        try {
          webgl = new THREE.WebGLRenderer({
            alpha: true,
            antialias: true,
            powerPreference: 'high-performance'
          });
        } catch (_) {
          webgl = new THREE.WebGLRenderer({ alpha: true, antialias: false });
        }
        webgl.setPixelRatio(Math.min(global.devicePixelRatio || 1, 1.75));
        webgl.setSize(w, h, false);
        webgl.setClearColor(0x000000, 0);
        webgl.toneMapping = THREE.ACESFilmicToneMapping;
        webgl.toneMappingExposure = 1.2;
        webgl.domElement.className = 'rds-webgl-canvas';

        const css3d = new THREE.CSS3DRenderer();
        css3d.setSize(w, h);
        css3d.domElement.className = 'rds-css3d-layer';

        // Layer 3: High-DPI Synced WebGL Optical Overlay (Per-Pixel GLSL SDF Concentric Bezels
        // + Zero-Artifact GLSL Spatial Hinge Optical Veil; pointer-events: none!)
        // Degrades independently if Safari hits a per-browser WebGL context cap.
        let overlayWebgl = null;
        try {
          overlayWebgl = new THREE.WebGLRenderer({
            alpha: true,
            antialias: true,
            powerPreference: 'high-performance'
          });
          overlayWebgl.setPixelRatio(Math.min(global.devicePixelRatio || 1, 1.75));
          overlayWebgl.setSize(w, h, false);
          overlayWebgl.setClearColor(0x000000, 0);
          overlayWebgl.domElement.className = 'rds-webgl-overlay';
        } catch (ovErr) {
          console.warn('[ReflexDuoSim] Overlay WebGL unavailable, continuing with primary 3D stage:', ovErr);
          overlayWebgl = null;
        }

        viewportEl.innerHTML = '';
        viewportEl.appendChild(webgl.domElement);
        viewportEl.appendChild(css3d.domElement);
        if (overlayWebgl) viewportEl.appendChild(overlayWebgl.domElement);

        const scene = new THREE.Scene();
        const overlayScene = new THREE.Scene();
        const cssScene = new THREE.Scene();

        // Custom Apple Product Studio HDR Softbox Environment (PMREM)
        const envTex = createAppleStudioEnv(THREE, webgl);
        scene.environment = envTex;

        // Balanced Studio Keynote Lighting (Dramatic Sculpted Rear Relief + Crisp Titanium Edge Rim!)
        scene.add(new THREE.AmbientLight(0xd2dfff, 0.28));
        const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
        keyLight.position.set(420, 680, 740);
        scene.add(keyLight);
        const rearKeyLight = new THREE.DirectionalLight(0xf3f7ff, 1.78);
        rearKeyLight.position.set(-520, 640, -600);
        scene.add(rearKeyLight);
        const rimLight = new THREE.DirectionalLight(0xb2d0ff, 1.28);
        rimLight.position.set(620, 260, -480);
        scene.add(rimLight);
        const bottomFill = new THREE.DirectionalLight(0xdbe7ff, 0.48);
        bottomFill.position.set(160, -480, 420);
        scene.add(bottomFill);

        const camera = new THREE.PerspectiveCamera(32, w / h, 20, 6000);
        const controls = new THREE.OrbitControls(camera, webgl.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.enableZoom = false;
        controls.enablePan = false;
        controls.rotateSpeed = 0.78;
        controls.addEventListener('start', function () {
          ctx.camTweening = false;
          ctx._orbitDragging = true;
          ctx._wakeLoop && ctx._wakeLoop();
        });
        controls.addEventListener('end', function () {
          ctx._orbitDragging = false;
          ctx._wakeLoop && ctx._wakeLoop();
        });
        controls.addEventListener('change', function () {
          ctx._wakeLoop && ctx._wakeLoop();
        });

        // Procedural Micro-Sandblasted Frosted Ceramic Shield 2 Maps (Tactile Satin Depth!)
        const frostedMaps = createFrostedGlassMaps(THREE);

        // 1:1 Apple Night Sky Grade-5 Mirror-Polished Titanium & Satin Ceramic Shield 2 Materials
        const titaniumMat = new THREE.MeshPhysicalMaterial({
          color: 0x1b2639,
          metalness: 0.95,
          roughness: 0.13,
          clearcoat: 0.45,
          clearcoatRoughness: 0.10,
          envMapIntensity: 1.55
        });
        const hingeMat = new THREE.MeshPhysicalMaterial({
          color: 0x24334a,
          metalness: 0.94,
          roughness: 0.15,
          clearcoat: 0.48,
          clearcoatRoughness: 0.12,
          envMapIntensity: 1.55
        });
        // PURE JET-BLACK OLED BEZEL GLASS (NEVER washes out to light gray!)
        const obsidianGlassMat = new THREE.MeshStandardMaterial({
          color: 0x010204,
          metalness: 0.0,
          roughness: 0.12,
          envMapIntensity: 0.12
        });
        // Matte Frosted Deep Night Sky Ceramic Shield 2 Backplate (Duo & satin mineral depth!)
        const backGlassMat = new THREE.MeshPhysicalMaterial({
          color: 0x172437,
          metalness: 0.12,
          roughness: 0.56,
          roughnessMap: frostedMaps.roughnessMap,
          bumpMap: frostedMaps.bumpMap,
          bumpScale: 0.42,
          clearcoat: 0.18,
          clearcoatRoughness: 0.52,
          envMapIntensity: 1.12
        });
        // Satin-Anodized Night Sky Unibody Titanium Back Frame for iPhone 18 Pro (matches pro-contrast.jpg!)
        const proUnibodyBackMat = new THREE.MeshPhysicalMaterial({
          color: 0x152235,
          metalness: 0.56,
          roughness: 0.34,
          roughnessMap: frostedMaps.roughnessMap,
          bumpMap: frostedMaps.bumpMap,
          bumpScale: 0.22,
          clearcoat: 0.28,
          clearcoatRoughness: 0.34,
          envMapIntensity: 1.28
        });
        // Subtle Contrasting Frosted Matte Ceramic Shield 2 Lower Inset Panel on iPhone 18 Pro!
        const proInsetGlassMat = new THREE.MeshPhysicalMaterial({
          color: 0x1c2b41,
          metalness: 0.08,
          roughness: 0.62,
          roughnessMap: frostedMaps.roughnessMap,
          bumpMap: frostedMaps.bumpMap,
          bumpScale: 0.48,
          clearcoat: 0.14,
          clearcoatRoughness: 0.58,
          envMapIntensity: 1.02
        });
        const antennaMat = new THREE.MeshStandardMaterial({
          color: 0x151d2b,
          metalness: 0.25,
          roughness: 0.65
        });
        // Depth-only hardware occluder material for Layer 3 overlayScene
        const depthOnlyMat = new THREE.MeshBasicMaterial({
          colorWrite: false,
          depthWrite: true,
          depthTest: true
        });

        const detailMats = {
          // Glossy sculpted color-infused acrylic/glass plateau (contrasts with satin matte Ceramic Shield back!)
          duoPlateauTitanium: new THREE.MeshPhysicalMaterial({
            color: 0x16243b,
            metalness: 0.16,
            roughness: 0.15,
            clearcoat: 1.0,
            clearcoatRoughness: 0.06,
            ior: 1.54,
            reflectivity: 1.0,
            envMapIntensity: 1.72
          }),
          proPlateauTitanium: new THREE.MeshPhysicalMaterial({
            color: 0x17263d,
            metalness: 0.22,
            roughness: 0.16,
            clearcoat: 1.0,
            clearcoatRoughness: 0.07,
            ior: 1.54,
            reflectivity: 1.0,
            envMapIntensity: 1.72
          }),
          // Gradual translucent molded-acrylic transition collar around plateau base!
          plateauAcrylicSkirt: new THREE.MeshPhysicalMaterial({
            color: 0x203556,
            metalness: 0.05,
            roughness: 0.10,
            clearcoat: 1.0,
            clearcoatRoughness: 0.05,
            ior: 1.52,
            reflectivity: 1.0,
            transparent: true,
            opacity: 0.36,
            depthWrite: false,
            envMapIntensity: 1.85
          }),
          // Dark Machined Anodized Titanium Lens Ring (NEVER bright chalky white!)
          darkLensTitanium: new THREE.MeshPhysicalMaterial({
            color: 0x121b29,
            metalness: 0.92,
            roughness: 0.22,
            clearcoat: 0.36,
            clearcoatRoughness: 0.18,
            envMapIntensity: 1.38
          }),
          // Razor-subtle chamfer catchlight along inner sapphire seating rim
          darkLensChamfer: new THREE.MeshPhysicalMaterial({
            color: 0x263246,
            metalness: 0.94,
            roughness: 0.16,
            clearcoat: 0.40,
            clearcoatRoughness: 0.14,
            envMapIntensity: 1.45
          }),
          // Deep Matte Optical Anti-Glare Stepped Internal Barrel Wall
          opticalBarrelBlack: new THREE.MeshStandardMaterial({
            color: 0x040508,
            metalness: 0.18,
            roughness: 0.80,
            envMapIntensity: 0.22
          }),
          opticalBaffleEdge: new THREE.MeshStandardMaterial({
            color: 0x141b28,
            metalness: 0.55,
            roughness: 0.48,
            envMapIntensity: 0.55
          }),
          opticalRetainerMat: new THREE.MeshStandardMaterial({
            color: 0x0b1019,
            metalness: 0.48,
            roughness: 0.42,
            envMapIntensity: 0.48
          }),
          cmosSensorMat: new THREE.MeshPhysicalMaterial({
            color: 0x14263b,
            metalness: 0.88,
            roughness: 0.14,
            emissive: 0x12202e,
            emissiveIntensity: 0.32,
            envMapIntensity: 1.8
          }),
          irisBladesMat: new THREE.MeshBasicMaterial({
            map: createIrisBladesTexture(THREE),
            transparent: true,
            depthWrite: false,
            depthTest: true
          }),
          sapphireCoverMat: createSapphireCoverMaterial(THREE, false),
          flashCoverGlassMat: createSapphireCoverMaterial(THREE, true),
          trueToneFlashMat: new THREE.MeshStandardMaterial({
            map: createTrueToneFlashTexture(THREE),
            roughness: 0.46,
            metalness: 0.04,
            emissive: 0x1c150c,
            emissiveIntensity: 0.08
          }),
          lidarOpticsMat: createLidarOpticsMaterial(THREE),
          lensAoMat: new THREE.MeshBasicMaterial({
            map: createLensAoTexture(THREE),
            transparent: true,
            depthWrite: false,
            depthTest: true
          }),
          portCollar: new THREE.MeshStandardMaterial({
            color: 0x1c2536,
            metalness: 0.92,
            roughness: 0.20,
            envMapIntensity: 1.4
          }),
          portRim: new THREE.MeshStandardMaterial({
            color: 0x0c1018,
            metalness: 0.65,
            roughness: 0.35
          }),
          cavityBlack: new THREE.MeshBasicMaterial({ color: 0x020305 }),
          portTongue: new THREE.MeshStandardMaterial({
            color: 0x5c6478,
            metalness: 0.85,
            roughness: 0.25
          }),
          portGold: new THREE.MeshStandardMaterial({
            color: 0xc2a15a,
            metalness: 0.9,
            roughness: 0.25
          }),
          screwHead: new THREE.MeshStandardMaterial({
            color: 0x67728a,
            metalness: 0.94,
            roughness: 0.18
          })
        };

        const rearEmblemMat = new THREE.MeshBasicMaterial({
          map: createRearEmblemTexture(THREE),
          transparent: true,
          depthWrite: false
        });

        // Soft Grounded Studio Contact Shadow Plane
        const isLightSite = global.matchMedia && global.matchMedia('(prefers-color-scheme: light)').matches;
        const shadowMat = new THREE.MeshBasicMaterial({
          map: createShadowTexture(THREE),
          transparent: true,
          opacity: isLightSite ? 0.40 : 0.64,
          depthWrite: false
        });
        const shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMat);
        scene.add(shadowMesh);

        /* ------------------------------------------------------------------
           RIG A: iPhone Duo Book-Fold Hardware (0° Cover ↔ 180° Unfolded)
           19px per leaf (~4.7mm real scale) -> 38.5px folded (~9.5mm solid!)
           EXACT CONCENTRICITY: outerR=40, rimT=2.0, bezelT=6.0 -> innerR=32!
           1:1 REAR HALVES:
             - Right Leaf Rear (+X = viewer LEFT from behind): Matte Night Sky
               Ceramic Shield 2 + Horizontal Dual-Camera Pill Plateau + Emblem!
             - Left Leaf Outer (-X = viewer RIGHT from behind): Glossy Jet-Black
               5.4" Cover Display + Upper-Right Vertical Pill Selfie Camera!
           ------------------------------------------------------------------ */
        const DUO_LEAF_THICK = 19;
        const DUO_HALF_T = DUO_LEAF_THICK / 2; // 9.5

        const duoBookGroup = new THREE.Group();
        scene.add(duoBookGroup);
        const cssBookGroup = new THREE.Group();
        cssScene.add(cssBookGroup);
        const ovBookGroup = new THREE.Group();
        overlayScene.add(ovBookGroup);

        // Flush Machined Cylindrical Center Hinge Spine (9.4px radius sits 100% flush between both leaves!)
        const bookSpineGeo = new THREE.CylinderGeometry(9.4, 9.4, 604, 32);
        const bookSpine = new THREE.Mesh(bookSpineGeo, hingeMat);
        duoBookGroup.add(bookSpine);
        const ovBookSpine = new THREE.Mesh(bookSpineGeo, depthOnlyMat);
        ovBookGroup.add(ovBookSpine);

        // Subtle Hinge Knuckle T-Caps (flush at top/bottom, zero V-notch!)
        const bookKnuckles = [];
        [-286, 0, 286].forEach(function (ky, i) {
          const cap = new THREE.Mesh(
            new THREE.CylinderGeometry(9.55, 9.55, i === 1 ? 34 : 26, 28),
            titaniumMat
          );
          cap.position.set(0, ky, 0);
          duoBookGroup.add(cap);
          bookKnuckles.push(cap);
        });

        // Right Leaf = CAMERA HALF (fixed to spine, x: 0..+412; outer corners = 40.0px exact!)
        const bookRightPivot = new THREE.Group();
        duoBookGroup.add(bookRightPivot);

        const rightFrameGeo = makeRoundedSlabGeo(THREE, 412, 604, DUO_LEAF_THICK, [2.5, 40, 40, 2.5], 1.5);
        const rightFrame = new THREE.Mesh(rightFrameGeo, titaniumMat);
        rightFrame.position.set(206, 0, 0);
        bookRightPivot.add(rightFrame);

        const ovRightDepth = new THREE.Mesh(rightFrameGeo, depthOnlyMat);
        ovRightDepth.position.set(206, 0, 0);
        ovBookGroup.add(ovRightDepth);

        // Pure jet-black OLED bezel backing on inner face
        const rightBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 409, 600, 1.0, [1.5, 38, 38, 1.5], 0.2),
          obsidianGlassMat
        );
        rightBezel.position.set(205.5, 0, DUO_HALF_T - 0.35);
        bookRightPivot.add(rightBezel);

        // Matte deep Night Sky Ceramic Shield 2 rear glass backplate
        const rightBackGlass = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 404, 596, 1.0, [2, 36, 36, 2], 0.2),
          backGlassMat
        );
        rightBackGlass.position.set(206, 0, -DUO_HALF_T + 0.35);
        bookRightPivot.add(rightBackGlass);

        // Centered glossy dark rear emblem on Camera Half
        const duoRearEmblem = new THREE.Mesh(new THREE.PlaneGeometry(148, 148), rearEmblemMat);
        duoRearEmblem.rotation.y = Math.PI;
        duoRearEmblem.position.set(206, -24, -DUO_HALF_T - 0.22);
        bookRightPivot.add(duoRearEmblem);

        // 1:1 Official Apple Horizontal Dual-Camera Stadium Pill Plateau on Camera Half Rear!
        // Exact Apple proportion: 276 × 106 (67% width × 17.6% height of 412×604 leaf, 20px outer/top margin!)
        addCameraPlateau(THREE, bookRightPivot, {
          variant: 'duo-pill', x: 254, y: 229, zBack: -DUO_HALF_T - 0.12, pw: 276, ph: 106, pr: 53
        }, detailMats);

        // Side Volume + Flush Touch ID Power Buttons on Right Titanium Rail
        addSideButtons(THREE, bookRightPivot, 412.6, hingeMat, [
          { y: 120, h: 48, depth: 7.4 },
          { y: 52, h: 48, depth: 7.4 },
          { y: -38, h: 64, depth: 7.8 }
        ]);

        // Real 3D Recessed USB-C Port + Screws + Machined Speaker Perforations on Bottom Edge!
        addUsbCAndSpeakers(THREE, bookRightPivot, {
          x: 206, y: -302.1, z: 0, rotX: Math.PI / 2, scale: 1.0
        }, detailMats);

        // Dielectric antenna break bands on mirror-polished right titanium rail
        [244, -244].forEach(function (ay) {
          const band = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.2, DUO_LEAF_THICK - 2), antennaMat);
          band.position.set(411.2, ay, 0);
          bookRightPivot.add(band);
        });

        // Left Leaf = COVER-DISPLAY HALF (swings 180° closed on top of rightLeaf -> 0° flat left!)
        const bookLeftPivot = new THREE.Group();
        duoBookGroup.add(bookLeftPivot);
        const bookLeftMesh = new THREE.Group();
        bookLeftPivot.add(bookLeftMesh);

        const ovLeftPivot = new THREE.Group();
        ovBookGroup.add(ovLeftPivot);
        const ovLeftInner = new THREE.Group();
        ovLeftPivot.add(ovLeftInner);

        const leftFrameGeo = makeRoundedSlabGeo(THREE, 412, 604, DUO_LEAF_THICK, [40, 2.5, 2.5, 40], 1.5);
        const leftFrame = new THREE.Mesh(leftFrameGeo, titaniumMat);
        leftFrame.position.set(-206, 0, 0);
        bookLeftMesh.add(leftFrame);

        const ovLeftDepth = new THREE.Mesh(leftFrameGeo, depthOnlyMat);
        ovLeftDepth.position.set(-206, 0, 0);
        ovLeftInner.add(ovLeftDepth);

        const leftInnerBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 409, 600, 1.0, [38, 1.5, 1.5, 38], 0.2),
          obsidianGlassMat
        );
        leftInnerBezel.position.set(-205.5, 0, DUO_HALF_T - 0.35);
        bookLeftMesh.add(leftInnerBezel);

        // 1:1 5.4" OUTER COVER DISPLAY GLASS (Illuminated with sculpted iOS 27 wallpaper when unfolded/open!)
        // Exact concentric bezels: outerW=412, innerW=394 (2px Ti rim + 7px pure jet-black OLED bezel!), outerR=40 -> innerR=31!
        const coverWallpaperTex = createCoverWallpaperTexture(THREE);
        const coverGlassMat = createCoverGlassMaterial(THREE, {
          outerW: 412, outerH: 604,
          outerR: [4, 40, 40, 4],   // Local +X = outer-right corners (40), local -X = hinge-left (4)
          innerW: 394, innerH: 586,
          innerR: [7, 31, 31, 7],   // Exact concentric outer-right innerR = 40 - 9 = 31, crisp 7px hinge corners!
          wallpaperTex: coverWallpaperTex,
          initialLit: false
        });
        ctx.coverGlassMat = coverGlassMat;
        const leftCoverGlass = new THREE.Mesh(new THREE.PlaneGeometry(412, 604), coverGlassMat);
        leftCoverGlass.rotation.y = Math.PI;
        leftCoverGlass.position.set(-206, 0, -(DUO_HALF_T + 0.14));
        bookLeftMesh.add(leftCoverGlass);

        // Subtle acoustic pinhole on bottom edge of Left Leaf
        const leftMic = new THREE.Mesh(new THREE.CircleGeometry(1.9, 14), detailMats.cavityBlack);
        leftMic.rotation.x = Math.PI / 2;
        leftMic.position.set(-180, -302.3, 0);
        bookLeftMesh.add(leftMic);

        // Fixed at the closed cover depth. Only the physical aperture moves.
        const coverObj = new THREE.CSS3DObject(screens.cover);
        coverObj.position.set(206, 0, 3 * DUO_HALF_T + 0.25 + 0.55);
        cssBookGroup.add(coverObj);

        const foldLeftObj = new THREE.CSS3DObject(screens.foldLeft);
        foldLeftObj.position.set(-202.0, 0, DUO_HALF_T + 0.55);
        cssBookGroup.add(foldLeftObj);

        const foldRightObj = new THREE.CSS3DObject(screens.foldRight);
        foldRightObj.position.set(202.0, 0, DUO_HALF_T + 0.55);
        cssBookGroup.add(foldRightObj);

        // CSS3D Seamless Unfolded 7.6" Inner Screen (at resting 180°; z=+0.50 behind fold halves +0.55 for 0-blink overlap!)
        const flatObj = new THREE.CSS3DObject(screens.flat);
        flatObj.position.set(0, 0, DUO_HALF_T + 0.50);
        cssBookGroup.add(flatObj);

        // Layer 3 GLSL SDF Concentric Bezels & High-DPI Spatial Hinge Optical Veils for RIG A!
        const ovBezelCover = new THREE.Mesh(
          new THREE.PlaneGeometry(412, 604),
          createSdfBezelMaterial(THREE, {
            outerW: 412, outerH: 604, outerR: [4, 40, 40, 4],
            innerW: 396, innerH: 588, innerR: [6, 32, 32, 6],
            rimT: 2.0, hingeSide: 0.0, hasSelfiePill: true
          })
        );
        ovBezelCover.rotation.y = Math.PI;
        ovBezelCover.position.set(-206, 0, -(DUO_HALF_T + 0.85));
        ovLeftInner.add(ovBezelCover);

        const ovOpticsCover = new THREE.Mesh(
          new THREE.PlaneGeometry(396, 588),
          createHingeOpticsMaterial(THREE, { w: 396, h: 588, r: [6, 32, 32, 6], hingeMode: -1.0 })
        );
        ovOpticsCover.rotation.y = Math.PI;
        ovOpticsCover.position.set(-206, 0, -(DUO_HALF_T + 0.72));
        ovLeftInner.add(ovOpticsCover);

        const ovBezelFlat = new THREE.Mesh(
          new THREE.PlaneGeometry(824, 604),
          createSdfBezelMaterial(THREE, {
            outerW: 824, outerH: 604, outerR: [40, 40, 40, 40],
            innerW: 808, innerH: 588, innerR: [32, 32, 32, 32],
            rimT: 2.0, hingeSide: 0.0
          })
        );
        ovBezelFlat.position.set(0, 0, DUO_HALF_T + 0.85);
        ovBookGroup.add(ovBezelFlat);

        const ovOpticsFlat = new THREE.Mesh(
          new THREE.PlaneGeometry(808, 588),
          createHingeOpticsMaterial(THREE, { w: 808, h: 588, r: [32, 32, 32, 32], hingeMode: 0.0 })
        );
        ovOpticsFlat.position.set(0, 0, DUO_HALF_T + 0.72);
        ovBookGroup.add(ovOpticsFlat);

        const ovBezelFoldLeft = new THREE.Mesh(
          new THREE.PlaneGeometry(412, 604),
          createSdfBezelMaterial(THREE, {
            outerW: 412, outerH: 604, outerR: [40, 0.5, 0.5, 40],
            // Extend inner cutout 6px past the hinge edge so ZERO black bezel border paints at the center crease!
            innerW: 410, innerH: 588, innerOffsetX: 7, innerR: [32, 0.5, 0.5, 32],
            rimT: 2.0, hingeSide: 1.0
          })
        );
        ovBezelFoldLeft.position.set(-206, 0, DUO_HALF_T + 0.85);
        ovLeftInner.add(ovBezelFoldLeft);

        const ovOpticsFoldLeft = new THREE.Mesh(
          new THREE.PlaneGeometry(404, 588),
          createHingeOpticsMaterial(THREE, { w: 404, h: 588, r: [32, 0.5, 0.5, 32], hingeMode: 1.0 })
        );
        ovOpticsFoldLeft.position.set(-202, 0, DUO_HALF_T + 0.72);
        ovLeftInner.add(ovOpticsFoldLeft);

        const ovBezelFoldRight = new THREE.Mesh(
          new THREE.PlaneGeometry(412, 604),
          createSdfBezelMaterial(THREE, {
            outerW: 412, outerH: 604, outerR: [0.5, 40, 40, 0.5],
            // Extend inner cutout 6px past the hinge edge so ZERO black bezel border paints at the center crease!
            innerW: 410, innerH: 588, innerOffsetX: -7, innerR: [0.5, 32, 32, 0.5],
            rimT: 2.0, hingeSide: -1.0
          })
        );
        ovBezelFoldRight.position.set(206, 0, DUO_HALF_T + 0.85);
        ovBookGroup.add(ovBezelFoldRight);

        const ovOpticsFoldRight = new THREE.Mesh(
          new THREE.PlaneGeometry(404, 588),
          createHingeOpticsMaterial(THREE, { w: 404, h: 588, r: [0.5, 32, 32, 0.5], hingeMode: -1.0 })
        );
        ovOpticsFoldRight.position.set(202, 0, DUO_HALF_T + 0.72);
        ovBookGroup.add(ovOpticsFoldRight);

        /* ------------------------------------------------------------------
           RIG B: Interactive 3D 90° Clamshell Mini-MacBook Hardware
           Solid 19px Titanium leaves, Recessed Right-Edge USB-C + Speakers,
           1:1 Rear Horizontal Dual-Camera Pill Plateau + Glossy Cover Underside!
           ------------------------------------------------------------------ */
        const duoClamGroup = new THREE.Group();
        scene.add(duoClamGroup);
        const cssClamGroup = new THREE.Group();
        cssScene.add(cssClamGroup);
        const ovClamGroup = new THREE.Group();
        overlayScene.add(ovClamGroup);

        // Horizontal Cylindrical Titanium Hinge Barrel along X
        const clamSpineGeo = new THREE.CylinderGeometry(9.6, 9.6, 604, 32);
        const clamSpine = new THREE.Mesh(clamSpineGeo, hingeMat);
        clamSpine.rotation.z = Math.PI / 2;
        clamSpine.position.set(0, DUO_HALF_T, 0);
        duoClamGroup.add(clamSpine);

        const ovClamSpine = new THREE.Mesh(clamSpineGeo, depthOnlyMat);
        ovClamSpine.rotation.z = Math.PI / 2;
        ovClamSpine.position.set(0, DUO_HALF_T, 0);
        ovClamGroup.add(ovClamSpine);

        [-228, 0, 228].forEach(function (kx, i) {
          const knuckle = new THREE.Mesh(
            new THREE.CylinderGeometry(10.1, 10.1, i === 1 ? 34 : 42, 28),
            titaniumMat
          );
          knuckle.rotation.z = Math.PI / 2;
          knuckle.position.set(kx, DUO_HALF_T, 0);
          duoClamGroup.add(knuckle);
        });

        // Bottom Leaf resting flat on studio surface (z: 0..+396, thickness: 19px, outerR=36!)
        const clamBottomGeo = makeRoundedSlabGeo(THREE, 604, 396, DUO_LEAF_THICK, [3, 3, 36, 36], 1.5);
        clamBottomGeo.rotateX(-Math.PI / 2);
        const clamBottomFrame = new THREE.Mesh(clamBottomGeo, titaniumMat);
        clamBottomFrame.position.set(0, DUO_HALF_T, 198);
        duoClamGroup.add(clamBottomFrame);

        const ovClamBottomDepth = new THREE.Mesh(clamBottomGeo, depthOnlyMat);
        ovClamBottomDepth.position.set(0, DUO_HALF_T, 198);
        ovClamGroup.add(ovClamBottomDepth);

        // Pure jet-black OLED bezel backing on top of bottom leaf
        const clamBottomBezelGeo = makeRoundedSlabGeo(THREE, 600, 392, 1.0, [2, 2, 34, 34], 0.2);
        clamBottomBezelGeo.rotateX(-Math.PI / 2);
        const clamBottomBezel = new THREE.Mesh(clamBottomBezelGeo, obsidianGlassMat);
        clamBottomBezel.position.set(0, DUO_LEAF_THICK - 0.35, 198);
        duoClamGroup.add(clamBottomBezel);

        // 1:1 Glossy Jet-Black Outer Cover Display on underside of Clamshell base!
        const clamCoverGlassMat = createCoverGlassMaterial(THREE, {
          outerW: 604, outerH: 396,
          outerR: [36, 36, 4, 4],
          innerW: 588, innerH: 380,
          innerR: [28, 28, 6, 6]
        });
        const clamUnderGlass = new THREE.Mesh(new THREE.PlaneGeometry(604, 396), clamCoverGlassMat);
        clamUnderGlass.rotation.x = Math.PI / 2;
        clamUnderGlass.position.set(0, -0.14, 198);
        duoClamGroup.add(clamUnderGlass);

        // REAL 3D RECESSED USB-C PORT + CONTACT TONGUE + SCREWS + SPEAKER GRILLES on Right Titanium Edge!
        addUsbCAndSpeakers(THREE, duoClamGroup, {
          x: 302.1, y: DUO_HALF_T, z: 198, rotY: Math.PI / 2, scale: 1.05
        }, detailMats);

        // Touch ID Power & Volume buttons on front titanium rail of Clamshell base
        [-115, -45, 36].forEach(function (bx, i) {
          const btn = new THREE.Mesh(
            new THREE.RoundedBoxGeometry(i === 2 ? 56 : 42, 7.2, 3.2, 2, 1.4),
            hingeMat
          );
          btn.position.set(bx, DUO_HALF_T, 396.5);
          duoClamGroup.add(btn);
        });

        // Left-edge subtle mic pinhole on Clamshell base
        const clamLeftMic = new THREE.Mesh(new THREE.CircleGeometry(1.9, 14), detailMats.cavityBlack);
        clamLeftMic.rotation.y = -Math.PI / 2;
        clamLeftMic.position.set(-302.3, DUO_HALF_T, 198);
        duoClamGroup.add(clamLeftMic);

        const clamBottomObj = new THREE.CSS3DObject(screens.clamBottom);
        clamBottomObj.position.set(0, DUO_LEAF_THICK + 0.55, 197);
        clamBottomObj.rotation.x = -Math.PI / 2;
        cssClamGroup.add(clamBottomObj);

        // Layer 3 GLSL SDF Concentric Bezel & Spatial Hinge Veil for Clamshell Bottom Deck
        const ovBezelClamBottom = new THREE.Mesh(
          new THREE.PlaneGeometry(604, 396),
          createSdfBezelMaterial(THREE, {
            outerW: 604, outerH: 396, outerR: [3, 3, 36, 36],
            innerW: 588, innerH: 382, innerOffsetY: 1, innerR: [4, 4, 28, 28],
            rimT: 2.0, hingeSide: 2.0
          })
        );
        ovBezelClamBottom.position.set(0, DUO_LEAF_THICK + 0.85, 198);
        ovBezelClamBottom.rotation.x = -Math.PI / 2;
        ovClamGroup.add(ovBezelClamBottom);

        const ovOpticsClamBottom = new THREE.Mesh(
          new THREE.PlaneGeometry(588, 382),
          createHingeOpticsMaterial(THREE, { w: 588, h: 382, r: [4, 4, 28, 28], hingeMode: 2.0 })
        );
        ovOpticsClamBottom.position.set(0, DUO_LEAF_THICK + 0.72, 197);
        ovOpticsClamBottom.rotation.x = -Math.PI / 2;
        ovClamGroup.add(ovOpticsClamBottom);

        // Top Leaf hinged upright from horizontal spine at (0, DUO_HALF_T, 0)
        const clamTopPivot = new THREE.Group();
        clamTopPivot.position.set(0, DUO_HALF_T, 0);
        duoClamGroup.add(clamTopPivot);

        const cssClamTopPivot = new THREE.Group();
        cssClamTopPivot.position.set(0, DUO_HALF_T, 0);
        cssClamGroup.add(cssClamTopPivot);

        const ovClamTopPivot = new THREE.Group();
        ovClamTopPivot.position.set(0, DUO_HALF_T, 0);
        ovClamGroup.add(ovClamTopPivot);

        const clamTopGeo = makeRoundedSlabGeo(THREE, 604, 396, DUO_LEAF_THICK, [36, 36, 3, 3], 1.5);
        const clamTopFrame = new THREE.Mesh(clamTopGeo, titaniumMat);
        clamTopFrame.position.set(0, 198, 0);
        clamTopPivot.add(clamTopFrame);

        const ovClamTopDepth = new THREE.Mesh(clamTopGeo, depthOnlyMat);
        ovClamTopDepth.position.set(0, 198, 0);
        ovClamTopPivot.add(ovClamTopDepth);

        const clamTopBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 600, 392, 1.0, [34, 34, 2, 2], 0.2),
          obsidianGlassMat
        );
        clamTopBezel.position.set(0, 198, DUO_HALF_T - 0.35);
        clamTopPivot.add(clamTopBezel);

        const clamTopBackGlass = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 594, 386, 1.0, [32, 32, 2, 2], 0.2),
          backGlassMat
        );
        clamTopBackGlass.position.set(0, 198, -DUO_HALF_T + 0.35);
        clamTopPivot.add(clamTopBackGlass);

        // Centered Glossy Dark Emblem on back of Clamshell Lid!
        const clamRearEmblem = new THREE.Mesh(new THREE.PlaneGeometry(148, 148), rearEmblemMat);
        clamRearEmblem.rotation.y = Math.PI;
        clamRearEmblem.position.set(0, 186, -DUO_HALF_T - 0.22);
        clamTopPivot.add(clamRearEmblem);

        // 1:1 Official Apple Horizontal Dual-Camera Stadium Pill Plateau on Rear of Top Lid!
        addCameraPlateau(THREE, clamTopPivot, {
          variant: 'duo-pill', x: 156, y: 326, zBack: -DUO_HALF_T - 0.12, pw: 256, ph: 98, pr: 49
        }, detailMats);

        const clamTopObj = new THREE.CSS3DObject(screens.clamTop);
        clamTopObj.position.set(0, 197, DUO_HALF_T + 0.55);
        cssClamTopPivot.add(clamTopObj);

        // Layer 3 GLSL SDF Concentric Bezel & Spatial Hinge Veil for Clamshell Top Lid
        const ovBezelClamTop = new THREE.Mesh(
          new THREE.PlaneGeometry(604, 396),
          createSdfBezelMaterial(THREE, {
            outerW: 604, outerH: 396, outerR: [36, 36, 3, 3],
            innerW: 588, innerH: 382, innerOffsetY: -1, innerR: [28, 28, 4, 4],
            rimT: 2.0, hingeSide: -2.0
          })
        );
        ovBezelClamTop.position.set(0, 198, DUO_HALF_T + 0.85);
        ovClamTopPivot.add(ovBezelClamTop);

        const ovOpticsClamTop = new THREE.Mesh(
          new THREE.PlaneGeometry(588, 382),
          createHingeOpticsMaterial(THREE, { w: 588, h: 382, r: [28, 28, 4, 4], hingeMode: -2.0 })
        );
        ovOpticsClamTop.position.set(0, 197, DUO_HALF_T + 0.72);
        ovClamTopPivot.add(ovOpticsClamTop);

        /* ------------------------------------------------------------------
           RIG C: iPhone 18 Pro Max 6.9" Grade-5 Titanium Slab (Portrait ↔ Landscape)
           EXACT REAL-LIFE PROPORTION: 78.0 × 163.4 × 8.75 mm (H / W = 2.095!)
           Chassis: 352 × 738 (H / W = 2.097), outerR=54, rimT=1.9, bezelT=4.6
           -> ultra-slim 6.9" innerW=339, innerH=725, innerR=47.5 (0.00px drift!)
           1:1 PRO MAX REAR: Proportionally sleeker 322×178 triple-48MP plateau (24.1% H)
           + grander taller 318×496 frosted Ceramic Shield 2 lower inset panel (67.2% H)!
           ------------------------------------------------------------------ */
        const PRO_W = 352;
        const PRO_H = 738;
        const PRO_THICK = 33;
        const PRO_HALF_T = PRO_THICK / 2; // 16.5

        const proGroup = new THREE.Group();
        scene.add(proGroup);
        const cssProGroup = new THREE.Group();
        cssScene.add(cssProGroup);
        const ovProGroup = new THREE.Group();
        overlayScene.add(ovProGroup);

        const proFrameGeo = makeRoundedSlabGeo(THREE, PRO_W, PRO_H, PRO_THICK, 54, 1.8, null, 6);
        const proFrame = new THREE.Mesh(proFrameGeo, titaniumMat);
        proGroup.add(proFrame);

        const ovProDepth = new THREE.Mesh(proFrameGeo, depthOnlyMat);
        ovProGroup.add(ovProDepth);

        // Pure Jet-Black OLED Bezel backing on front face
        const proBezel = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, PRO_W - 4, PRO_H - 4, 1.0, 52, 0.2),
          obsidianGlassMat
        );
        proBezel.position.z = PRO_HALF_T - 0.35;
        proGroup.add(proBezel);

        // Full rear satin-anodized Grade-5 Titanium unibody backplate
        const proBack = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, PRO_W - 8, PRO_H - 8, 1.0, 50, 0.2),
          proUnibodyBackMat
        );
        proBack.position.z = -PRO_HALF_T + 0.35;
        proGroup.add(proBack);

        // 1:1 iPhone 18 Pro Max Tall Frosted Ceramic Shield 2 Lower Inset Panel (318 × 496)
        // Exact concentric corner radius: outerR 54 - 17px side margin = 37px!
        const proInsetGrooveMat = new THREE.MeshStandardMaterial({
          color: 0x09101c,
          metalness: 0.42,
          roughness: 0.55,
          envMapIntensity: 0.55
        });
        const proInsetBevelLipMat = new THREE.MeshStandardMaterial({
          color: 0x263752,
          metalness: 0.65,
          roughness: 0.28,
          envMapIntensity: 1.15
        });
        const proInsetLip = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 321.6, 499.6, 0.45, 38.6, 0.18),
          proInsetBevelLipMat
        );
        proInsetLip.position.set(0, -104.0, -PRO_HALF_T + 0.14);
        proGroup.add(proInsetLip);

        const proInsetSeam = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 320.2, 498.2, 0.6, 38.0, 0.18),
          proInsetGrooveMat
        );
        proInsetSeam.position.set(0, -104.0, -PRO_HALF_T + 0.04);
        proGroup.add(proInsetSeam);

        const proInsetGlass = new THREE.Mesh(
          makeRoundedSlabGeo(THREE, 318.0, 496.0, 1.05, 37.0, 0.42, null, 6),
          proInsetGlassMat
        );
        proInsetGlass.position.set(0, -104.0, -PRO_HALF_T - 0.12);
        proGroup.add(proInsetGlass);

        // Centered Glossy Dark Rear Emblem on Ceramic Shield 2 Inset Panel
        const proRearEmblem = new THREE.Mesh(new THREE.PlaneGeometry(140, 140), rearEmblemMat);
        proRearEmblem.rotation.y = Math.PI;
        proRearEmblem.position.set(0, -102, -PRO_HALF_T - 0.72);
        proGroup.add(proRearEmblem);

        // 1:1 iPhone 18 Pro Max Full-Width Sculpted Camera Plateau (322 × 178 -> 24.1% of 738 height!)
        addCameraPlateau(THREE, proGroup, {
          variant: 'pro-wide', x: 0, y: 263, zBack: -PRO_HALF_T - 0.12, pw: 322, ph: 178, pr: 42
        }, detailMats);

        // Left edge: Action Button + Volume Up + Volume Down
        addSideButtons(THREE, proGroup, -(PRO_W / 2) - 0.6, hingeMat, [
          { y: 178, h: 28, depth: 9.0 },
          { y: 110, h: 54, depth: 9.0 },
          { y: 40, h: 54, depth: 9.0 }
        ]);

        // Right edge: Side Power Button + Recessed Camera Control Capacitive Button
        const proPower = new THREE.Mesh(new THREE.RoundedBoxGeometry(3.4, 78, 9.0, 2, 1.5), hingeMat);
        proPower.position.set((PRO_W / 2) + 0.6, 88, 0);
        proGroup.add(proPower);

        const proCamCtrl = new THREE.Mesh(new THREE.RoundedBoxGeometry(2.0, 58, 8.0, 2, 1.2), detailMats.portCollar);
        proCamCtrl.position.set((PRO_W / 2) - 0.2, -136, 0);
        proGroup.add(proCamCtrl);

        // Dielectric antenna bands on mirror-polished titanium rails
        [-288, 288].forEach(function (ay) {
          [-(PRO_W / 2) + 0.8, (PRO_W / 2) - 0.8].forEach(function (ax) {
            const band = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.2, PRO_THICK - 4), antennaMat);
            band.position.set(ax, ay, 0);
            proGroup.add(band);
          });
        });

        // Real 3D Recessed USB-C Port + Contact Tongue + 2 Pentalobe Screws + 5/4 Speaker Holes!
        addUsbCAndSpeakers(THREE, proGroup, {
          x: 0, y: -(PRO_H / 2) - 0.1, z: 0, rotX: Math.PI / 2, scale: 0.96
        }, detailMats);

        const proPortObj = new THREE.CSS3DObject(screens.proPortrait);
        proPortObj.position.set(0, 0, PRO_HALF_T + 0.55);
        cssProGroup.add(proPortObj);

        const proLandObj = new THREE.CSS3DObject(screens.proLandscape);
        proLandObj.position.set(0, 0, PRO_HALF_T + 0.55);
        proLandObj.rotation.z = Math.PI / 2;
        cssProGroup.add(proLandObj);

        // Layer 3 Per-Pixel GLSL SDF Ultra-Slim 6.9" Concentric Bezel (352×738 -> 339×725, R 54 -> 47.5!)
        const ovBezelPro = new THREE.Mesh(
          new THREE.PlaneGeometry(PRO_W, PRO_H),
          createSdfBezelMaterial(THREE, {
            outerW: PRO_W, outerH: PRO_H, outerR: [54, 54, 54, 54],
            innerW: 339, innerH: 725, innerR: [47.5, 47.5, 47.5, 47.5],
            rimT: 1.9, hingeSide: 0.0
          })
        );
        ovBezelPro.position.set(0, 0, PRO_HALF_T + 0.85);
        ovProGroup.add(ovBezelPro);

        // Wire synced CSS3D + Layer 3 GLSL Overlay scene mirror updates into rig updater
        const origBookUpdate = updateBookRig;
        ctx._syncCssMirrors = function () {
          cssBookGroup.position.copy(duoBookGroup.position);
          cssBookGroup.rotation.copy(duoBookGroup.rotation);
          cssClamGroup.position.copy(duoClamGroup.position);
          cssClamTopPivot.rotation.copy(clamTopPivot.rotation);
          cssProGroup.rotation.copy(proGroup.rotation);

          ovBookGroup.position.copy(duoBookGroup.position);
          ovBookGroup.rotation.copy(duoBookGroup.rotation);
          ovLeftPivot.position.copy(bookLeftPivot.position);
          ovLeftPivot.rotation.copy(bookLeftPivot.rotation);
          ovLeftInner.position.copy(bookLeftMesh.position);
          ovBookSpine.position.copy(bookSpine.position);
          ovBookSpine.scale.copy(bookSpine.scale);
          ovClamGroup.position.copy(duoClamGroup.position);
          ovClamTopPivot.rotation.copy(clamTopPivot.rotation);
          ovProGroup.rotation.copy(proGroup.rotation);
        };

        ctx.webgl = webgl;
        ctx.overlayWebgl = overlayWebgl;
        ctx.css3d = css3d;
        ctx.scene = scene;
        ctx.overlayScene = overlayScene;
        ctx.cssScene = cssScene;
        ctx.camera = camera;
        ctx.controls = controls;
        ctx.duoBookGroup = duoBookGroup;
        ctx.bookLeftPivot = bookLeftPivot;
        ctx.bookRightPivot = bookRightPivot;
        ctx.bookLeftMesh = bookLeftMesh;
        ctx.bookSpineMesh = bookSpine;
        ctx.bookKnuckles = bookKnuckles;
        ctx.duoClamGroup = duoClamGroup;
        ctx.clamTopPivot = clamTopPivot;
        ctx.proGroup = proGroup;
        ctx.ovBookGroup = ovBookGroup;
        ctx.ovLeftPivot = ovLeftPivot;
        ctx.ovLeftInner = ovLeftInner;
        ctx.ovClamGroup = ovClamGroup;
        ctx.ovClamTopPivot = ovClamTopPivot;
        ctx.ovProGroup = ovProGroup;
        ctx.shadowMesh = shadowMesh;
        ctx.cssObjs = {
          cover: coverObj,
          flat: flatObj,
          foldLeft: foldLeftObj,
          foldRight: foldRightObj,
          clamTop: clamTopObj,
          clamBottom: clamBottomObj,
          proPortrait: proPortObj,
          proLandscape: proLandObj
        };
        ctx.ovBezels = {
          cover: ovBezelCover,
          flat: ovBezelFlat,
          foldLeft: ovBezelFoldLeft,
          foldRight: ovBezelFoldRight,
          clamTop: ovBezelClamTop,
          clamBottom: ovBezelClamBottom,
          pro: ovBezelPro
        };
        ctx.ovOptics = {
          cover: ovOpticsCover,
          flat: ovOpticsFlat,
          foldLeft: ovOpticsFoldLeft,
          foldRight: ovOpticsFoldRight,
          clamTop: ovOpticsClamTop,
          clamBottom: ovOpticsClamBottom
        };
        ctx.ready = true;

        // On-Demand Wall-Clock Animation Loop: 120Hz silky smooth when active, 0.0% CPU/GPU when settled idle!
        let lastTs = performance.now();
        let idleFrames = 0;
        let prevCamX = NaN, prevCamY = NaN, prevCamZ = NaN;
        ctx._loopActive = false;

        ctx._wakeLoop = function wakeLoop() {
          if (ctx.destroyed) return;
          idleFrames = 0;
          if (!ctx._loopActive) {
            ctx._loopActive = true;
            lastTs = performance.now();
            ctx.rafId = requestAnimationFrame(ctx._runLoop);
          }
        };

        ctx._runLoop = function loop(now) {
          if (ctx.destroyed) return;

          const ts = now || performance.now();
          const dt = Math.min(0.1, Math.max(0.004, (ts - lastTs) / 1000));
          lastTs = ts;
          // Silky ~750ms Apple hinge sweep so the 3D fold + progressive perspective blur is tactile & unmistakable!
          const kFold = 1 - Math.exp(-4.4 * dt);
          const kPro = 1 - Math.exp(-10.5 * dt);

          const bookDiff = ctx.targetHingeDeg - ctx.currentHingeDeg;
          const bookMoving = Math.abs(bookDiff) > 0.25;
          ctx.currentHingeDeg = bookMoving ? ctx.currentHingeDeg + bookDiff * kFold : ctx.targetHingeDeg;
          const clamDiff = ctx.targetClamAngleDeg - ctx.currentClamAngleDeg;
          const clamMoving = Math.abs(clamDiff) > 0.25;
          ctx.currentClamAngleDeg = clamMoving ? ctx.currentClamAngleDeg + clamDiff * kFold : ctx.targetClamAngleDeg;
          const proDiff = ctx.targetProRotZ - ctx.currentProRotZ;
          const proMoving = Math.abs(proDiff) > 0.005;
          ctx.currentProRotZ = proMoving ? ctx.currentProRotZ + proDiff * kPro : ctx.targetProRotZ;

          const nowSec = ts * 0.001;
          if (ctx.mode === 'duo-cover' || ctx.mode === 'duo-unfolded') {
            origBookUpdate(nowSec);
          } else if (ctx.mode === 'duo-clamshell') {
            updateClamRig(nowSec);
          } else {
            updateProRig();
          }
          ctx._syncCssMirrors();

          const shownAngle = ctx.mode === 'duo-clamshell'
            ? Math.round(ctx.currentClamAngleDeg)
            : Math.round(ctx.currentHingeDeg);
          if (shownAngle !== ctx.lastReportedAngle) {
            ctx.lastReportedAngle = shownAngle;
            ctx.onAngleTick && ctx.onAngleTick(shownAngle);
          }

          if (ctx.camTweening && ctx.camGoalPos && ctx.camGoalTarget) {
            const camK = 1 - Math.exp(-6.2 * dt);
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
          updateCssVisibilityAndCrease();

          const camDelta = Math.abs(ctx.camera.position.x - prevCamX) +
            Math.abs(ctx.camera.position.y - prevCamY) +
            Math.abs(ctx.camera.position.z - prevCamZ);
          prevCamX = ctx.camera.position.x;
          prevCamY = ctx.camera.position.y;
          prevCamZ = ctx.camera.position.z;

          if (!ctx.camTweening && ctx.defaultCamPos) {
            const drifted = ctx.camera.position.distanceTo(ctx.defaultCamPos) > 26;
            if (drifted !== ctx.lastReportedOrbited) {
              ctx.isOrbited = drifted;
              ctx.lastReportedOrbited = drifted;
              onOrbitChange && onOrbitChange(drifted);
            }
          }

          if (ctx.css3d.domElement.scrollLeft !== 0) ctx.css3d.domElement.scrollLeft = 0;
          if (ctx.css3d.domElement.scrollTop !== 0) ctx.css3d.domElement.scrollTop = 0;
          if (viewportEl.scrollLeft !== 0) viewportEl.scrollLeft = 0;
          if (viewportEl.scrollTop !== 0) viewportEl.scrollTop = 0;

          ctx.webgl.render(ctx.scene, ctx.camera);
          ctx.css3d.render(ctx.cssScene, ctx.camera);
          if (ctx.overlayWebgl) {
            let hasOverlayContent = false;
            const ovKeys = Object.keys(ctx.ovBezels);
            for (let oi = 0; oi < ovKeys.length; oi++) {
              if (ctx.ovBezels[ovKeys[oi]] && ctx.ovBezels[ovKeys[oi]].visible) {
                hasOverlayContent = true;
                break;
              }
            }
            if (hasOverlayContent) {
              ctx.overlayWebgl.render(ctx.overlayScene, ctx.camera);
              ctx._overlayCleared = false;
            } else if (!ctx._overlayCleared) {
              ctx.overlayWebgl.clear();
              ctx._overlayCleared = true;
            }
          }

          const anyActive = bookMoving || clamMoving || proMoving || ctx.camTweening || ctx._orbitDragging || camDelta > 0.04;
          if (anyActive) {
            idleFrames = 0;
            ctx.rafId = requestAnimationFrame(loop);
          } else if (idleFrames < 18) {
            idleFrames++;
            ctx.rafId = requestAnimationFrame(loop);
          } else {
            ctx._loopActive = false;
            ctx.rafId = null;
          }
        };

        setMode(ctx.mode, true);
        ctx._syncCssMirrors();
        ctx._wakeLoop();
      } catch (err) {
        console.warn('[ReflexDuoSim] WebGL init failed, activating fallback:', err);
        activateFallback();
      }
    });

    return {
      setMode: setMode,
      setHingeAngle: setHingeAngle,
      resize: resize,
      resetOrbit: resetOrbit,
      orbitTo: orbitTo,
      wake: function () { ctx._wakeLoop && ctx._wakeLoop(); },
      getState: function () {
        return {
          ready: ctx.ready,
          fallback: ctx.fallback,
          mode: ctx.mode,
          hingeDeg: Math.round(ctx.mode === 'duo-clamshell' ? ctx.currentClamAngleDeg : ctx.currentHingeDeg),
          isOrbited: ctx.isOrbited,
          foldBlurPx: ctx.foldBlurPx,
          spatialBlurPx: ctx.spatialBlurPx
        };
      },
      getDebug: function () {
        const visibleCss = [];
        Object.keys(ctx.cssObjs).forEach(function (k) {
          if (ctx.cssObjs[k] && ctx.cssObjs[k].visible) visibleCss.push(k);
        });
        let usbCCount = 0;
        let plateauCount = 0;
        let opticalLensCount = 0;
        let transparentCoverGlassCount = 0;
        let sdfBezelCount = 0;
        let hingeOpticsCount = 0;
        let visibleSdfBezels = [];
        let visibleHingeOptics = [];
        if (ctx.scene) {
          ctx.scene.traverse(function (o) {
            if (o.name === 'usbc-port-assembly') usbCCount += 1;
            if (o.name === 'camera-plateau') plateauCount += 1;
            if (o.name === 'optical-camera-lens') opticalLensCount += 1;
            if (o.name === 'transparent-sapphire-cover') transparentCoverGlassCount += 1;
          });
        }
        Object.keys(ctx.ovBezels).forEach(function (k) {
          sdfBezelCount += 1;
          if (ctx.ovBezels[k] && ctx.ovBezels[k].visible) visibleSdfBezels.push(k);
        });
        Object.keys(ctx.ovOptics).forEach(function (k) {
          hingeOpticsCount += 1;
          if (ctx.ovOptics[k] && ctx.ovOptics[k].visible) visibleHingeOptics.push(k);
        });
        return {
          ready: ctx.ready,
          overlayWebglReady: Boolean(ctx.overlayWebgl),
          minAzimuthAngle: ctx.controls ? ctx.controls.minAzimuthAngle : null,
          maxAzimuthAngle: ctx.controls ? ctx.controls.maxAzimuthAngle : null,
          minPolarAngle: ctx.controls ? ctx.controls.minPolarAngle : null,
          maxPolarAngle: ctx.controls ? ctx.controls.maxPolarAngle : null,
          usbCCount: usbCCount,
          plateauCount: plateauCount,
          opticalLensCount: opticalLensCount,
          transparentCoverGlassCount: transparentCoverGlassCount,
          proChassis: { w: 336, h: 702, aspectHOverW: Number((702 / 336).toFixed(4)) },
          sdfBezelCount: sdfBezelCount,
          hingeOpticsCount: hingeOpticsCount,
          visibleSdfBezels: visibleSdfBezels,
          visibleHingeOptics: visibleHingeOptics,
          visibleCssScreens: visibleCss,
          hingeOpticsFactor: ctx.hingeOpticsFactor,
          foldBlurPx: ctx.foldBlurPx,
          spatialBlurPx: ctx.spatialBlurPx,
          hingeDeg: Math.round(ctx.mode === 'duo-clamshell' ? ctx.currentClamAngleDeg : ctx.currentHingeDeg)
        };
      },
      setOnAngleTick: function (fn) { ctx.onAngleTick = fn; },
      setOnFoldNeedSnapshot: function (fn) { ctx.onFoldNeedSnapshot = fn; },
      destroy: function () {
        ctx.destroyed = true;
        if (ctx.rafId) cancelAnimationFrame(ctx.rafId);
        if (ctx.controls) ctx.controls.dispose();
        if (ctx.webgl) ctx.webgl.dispose();
        if (ctx.overlayWebgl) ctx.overlayWebgl.dispose();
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
    preloadHarnessLogos();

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
      agentHarness: '', // '' | 'agy' | 'claude' | 'codex' | 'pi' | 'opencode'
      agentSearch: '',
      armedCloseAgent: null,
      closedAgents: {},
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
        'claude-lane-1': [
          { cls: 'rds-tl-prompt', text: 'mono@Mac-Studio ~/VCS/reflex (lane/duo-sim) $ claude --profile mono' },
          { cls: 'rds-tl-blue', text: '● Syncing harness icon tiles across Agents, Feed & Terminal' },
          { cls: 'rds-tl-green', text: '✓ Preloaded agy, claude, codex, pi & opencode logos' }
        ],
        'claude-lane-2': [
          { cls: 'rds-tl-prompt', text: 'mono@Mac-Studio ~/VCS/reflex (lane/mobile) $ claude --profile mono' },
          { cls: 'rds-tl-blue', text: '● Auditing iOS SwiftUI & Android Compose agent rows' },
          { cls: 'rds-tl-green', text: '✓ Parent/child tree connectors & profile pills aligned' }
        ],
        codex: [
          { cls: 'rds-tl-prompt', text: 'tom@workbench ~/VCS/api (main) $ codex --profile tom' },
          { cls: 'rds-tl-blue', text: '● Running UniFFI Swift & Kotlin parity check…' },
          { cls: 'rds-tl-green', text: '✓ 24/24 Duo Posture & KeyDeck tests passed (1.4s)' }
        ],
        pi: [
          { cls: 'rds-tl-prompt', text: 'tom@workbench ~/VCS/docs $ pi build --feed' },
          { cls: 'rds-tl-green', text: '✓ Published push-based feed delivery docs & changelog' }
        ],
        opencode: [
          { cls: 'rds-tl-prompt', text: 'tom@Mac-Studio ~/VCS/reflex (main) $ opencode audit --guard' },
          { cls: 'rds-tl-green', text: '✓ 113/113 Thin-Wall Intent Policy assertions verified' }
        ]
      },
      terminalDraft: '',
      termKbdOpen: true,

      // Dictation state
      dictOpen: false,
      dictListening: true,
      dictLang: 'English',
      dictIdx: 0,

      // Feed Reels state (Authentic Full-Bleed Instagram / TikTok Reels Feed!)
      feedIdx: 0,
      feedSlideIdx: 0,
      feedCommentsOpen: false,
      feedHudHidden: false,
      feedPaused: false,
      feedReplyDraft: '',
      feedPushedBanner: '',
      lastCloseMetrics: null,
      feedPosts: [
        {
          id: 'release-323',
          author: 'claude · reflex',
          authorId: 'claude',
          logo: 'assets/logos/claude.png',
          machine: 'Mac Studio',
          time: '2m',
          kind: 'Shipped',
          kindCls: 'is-green',
          captionTitle: 'v0.1.323 Fleet Rollout',
          captionBody: 'Signed macOS 26 DMG notarized, Jetpack Compose APK live, and TestFlight wave 2 uploaded with 5-posture Duo choreography.',
          likes: 14,
          liked: false,
          unread: true,
          slides: [
            {
              bg: 'rds-slide-bg-indigo',
              file: 'release-v0.1.323.png',
              pill: 'SHIPPED · v0.1.323',
              tag: 'Mac Studio · 8 ms',
              headline: 'v0.1.323 Signed & Notarized',
              code: [
                '<span class="rds-tl-green">✓</span> Reflex-0.1.323.dmg <span class="rds-tl-dim">(Apple Notary PASS)</span>',
                '<span class="rds-tl-green">✓</span> ReflexiOS-Duo.ipa <span class="rds-tl-dim">(TestFlight Wave 2)</span>',
                '<span class="rds-tl-blue">●</span> Sparkle EdDSA appcast live on reflex.farm'
              ],
              kpis: [
                { v: '0', k: 'Warnings' },
                { v: '8 ms', k: 'Tailnet' },
                { v: '60 fps', k: 'Duo Sim' }
              ]
            },
            {
              bg: 'rds-slide-bg-cyan',
              file: 'DuoPostureEngine.diff',
              pill: 'DIFF · +142 / -18',
              tag: 'Swift 6.4',
              headline: 'Spatial Hinge Blur & Crease',
              code: [
                '<span class="rds-diff-del">- blurRadius = isFolding ? 12 : 0</span>',
                '<span class="rds-diff-add">+ blurRadius = sin(hingeRad) * 14.5</span>',
                '<span class="rds-diff-add">+ creaseGlint = clamp(azimuth / 0.7)</span>'
              ],
              kpis: [
                { v: '0.0px', k: 'Icon Drift' },
                { v: '180°', k: 'Full Sweep' },
                { v: 'PASS', k: '24 Tests' }
              ]
            },
            {
              bg: 'rds-slide-bg-emerald',
              file: 'frame-pacing-bench.svg',
              pill: 'BENCHMARK · 60 FPS',
              tag: 'HEVC Stream',
              headline: 'Zero-Drop Virtual Display',
              code: [
                '<span class="rds-tl-blue">p50</span>  6.4 ms  <span class="rds-tl-green">████████████████░░</span>',
                '<span class="rds-tl-blue">p95</span>  8.1 ms  <span class="rds-tl-green">█████████████████░</span>',
                '<span class="rds-tl-blue">p99</span> 11.2 ms  <span class="rds-tl-amber">██████████████░░░░</span>'
              ],
              kpis: [
                { v: '1280×800', k: '2× Retina' },
                { v: '0.0%', k: 'Drops' },
                { v: 'QUIC v6', k: 'Transport' }
              ]
            }
          ],
          comments: [
            { who: 'claude · reflex', harness: 'claude', isAuthor: true, time: '1m', slideRef: '1/3', text: 'Appcast XML updated and verified against Sparkle EdDSA signature.' },
            { who: 'agy · reflex', harness: 'agy', isAuthor: false, time: '42s', slideRef: '2/3', text: 'Verified 0.0px close-to-icon alignment on Cover & iPhone 18 Pro.' }
          ]
        },
        {
          id: 'perm-guard-113',
          author: 'agy · reflex',
          authorId: 'agy',
          logo: 'assets/logos/agy.png',
          machine: 'Mac Studio',
          time: '6m',
          kind: 'Verified',
          kindCls: 'is-amber',
          captionTitle: 'Permission Guard 113/113',
          captionBody: 'Thin-Wall Intent Policy passed all 113 deterministic hard-never & intent cases — zero solver trust via gdp-wired.',
          likes: 21,
          liked: false,
          unread: true,
          slides: [
            {
              bg: 'rds-slide-bg-amber',
              file: 'perm-guard-audit.png',
              pill: 'PERMISSION GUARD · LIVE',
              tag: '113 / 113 PASS',
              headline: 'Thin-Wall Intent Policy',
              code: [
                '<span class="rds-tl-amber">⚑</span> Intercepted: <span class="rds-str">ovnfs land wave5-duo</span>',
                '<span class="rds-tl-green">✓</span> Hard-never rules: 48/48 blocked in Rust',
                '<span class="rds-tl-blue">●</span> Intent aligned: 65/65 auto-verified'
              ],
              kpis: [
                { v: '113/113', k: 'Suite Pass' },
                { v: '410 ms', k: 'Avg Hook' },
                { v: '0', k: 'Bypasses' }
              ]
            },
            {
              bg: 'rds-slide-bg-emerald',
              file: 'gdp-wired-proof.lean',
              pill: 'GDP-WIRED · KERNEL PROOF',
              tag: 'Lean 4 Replay',
              headline: 'Zero-Solver-Trust Audit',
              code: [
                '<span class="rds-tl-green">✓</span> theorem no_force_push_main : PROVED',
                '<span class="rds-tl-green">✓</span> theorem no_secret_exfil    : PROVED',
                '<span class="rds-tl-blue">●</span> TrustReport emitted · 0 axioms'
              ],
              kpis: [
                { v: 'Lean 4', k: 'Kernel' },
                { v: '100%', k: 'Replayed' },
                { v: 'Rust', k: 'Runtime' }
              ]
            }
          ],
          comments: [
            { who: 'agy · reflex', harness: 'agy', isAuthor: true, time: '4m', slideRef: '1/2', text: 'Hook latency held under 480 ms across Claude Code, agy, and pi.' }
          ]
        },
        {
          id: 'duo-uniffi',
          author: 'codex · api',
          authorId: 'codex',
          logo: 'assets/logos/codex.png',
          machine: 'Mac mini',
          time: '14m',
          kind: 'Update',
          kindCls: '',
          captionTitle: 'iPhone Duo UIHingeInteraction',
          captionBody: 'Shared Rust reflex-client + UniFFI core verified across 0° Cover, 90° Clamshell & 180° Dual-Pane on iOS 27.3.',
          likes: 9,
          liked: false,
          unread: false,
          slides: [
            {
              bg: 'rds-slide-bg-cyan',
              file: 'UIHingeInteraction.swift',
              pill: 'iOS 27.3 · DUO SDK',
              tag: 'Posture Matrix',
              headline: '0° → 90° → 180° Choreography',
              code: [
                '<span class="rds-kw">case</span> <span class="rds-num">0..&lt;30</span>:  .coverOneHandPad',
                '<span class="rds-kw">case</span> <span class="rds-num">65...135</span>: .clamshellKeyDeck',
                '<span class="rds-kw">default</span>:      .unfoldedDualPane'
              ],
              kpis: [
                { v: '5.4″', k: 'Cover' },
                { v: '90°', k: 'Clamshell' },
                { v: '7.6″', k: 'Unfolded' }
              ]
            },
            {
              bg: 'rds-slide-bg-indigo',
              file: 'uniffi-selftest.log',
              pill: 'UNIFFI · SELF-TEST PASS',
              tag: 'Swift + Kotlin',
              headline: 'Shared Native Rust Core',
              code: [
                '<span class="rds-tl-green">✓</span> reflex_wire::self_test() == PASS',
                '<span class="rds-tl-green">✓</span> Swift 6.4 strict concurrency clean',
                '<span class="rds-tl-green">✓</span> Kotlin Jetpack Compose parity OK'
              ],
              kpis: [
                { v: 'v0.1.0', k: 'UniFFI' },
                { v: '2', k: 'Mobile OS' },
                { v: 'PASS', k: 'SelfTest' }
              ]
            }
          ],
          comments: [
            { who: 'codex · api', harness: 'codex', isAuthor: true, time: '11m', slideRef: '2/2', text: 'Zero allocations on the 120Hz hinge callback path.' }
          ]
        },
        {
          id: 'push-feed',
          author: 'pi · docs',
          authorId: 'pi',
          logo: 'assets/logos/pi.png',
          machine: 'workbench',
          time: '29m',
          kind: 'Launch',
          kindCls: 'is-green',
          captionTitle: 'reflex.farm Interactive Showcase',
          captionBody: 'Mid-turn Feed replies push straight into live agent PTYs over QUIC v6 — zero polling, instant thread sync.',
          likes: 18,
          liked: false,
          unread: false,
          slides: [
            {
              bg: 'rds-slide-bg-emerald',
              file: 'reflex-farm-live.png',
              pill: 'LAUNCH · REFLEX.FARM',
              tag: 'QUIC v6 Push',
              headline: 'Mid-Turn Push Feed v2',
              code: [
                '<span class="rds-tl-blue">→</span> Phone Feed reply: <span class="rds-str">"ship it"</span>',
                '<span class="rds-tl-green">→</span> QUIC v6 stream (6 ms LAN)',
                '<span class="rds-tl-amber">→</span> Agent PTY injected mid-turn ✓'
              ],
              kpis: [
                { v: '6 ms', k: 'Delivery' },
                { v: '0', k: 'Polls' },
                { v: 'E2E', k: 'Encrypted' }
              ]
            },
            {
              bg: 'rds-slide-bg-indigo',
              file: 'feed-architecture.svg',
              pill: 'PROTOCOL · LIVE SYNC',
              tag: 'Multi-Slide Reels',
              headline: 'Instagram-Class Agent Feed',
              code: [
                '<span class="rds-tl-green">✓</span> Stories segmented slide progress',
                '<span class="rds-tl-green">✓</span> Clean View HUD hide toggle (H)',
                '<span class="rds-tl-green">✓</span> Split-preview Comments sheet (C)'
              ],
              kpis: [
                { v: '4', k: 'Reels' },
                { v: '9:16', k: 'Full-Bleed' },
                { v: 'Live', k: 'Mid-Turn' }
              ]
            }
          ],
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
      coverRemoteKbd: false,
      proRemoteKbd: false,

      // KeyDeck modifiers
      fnActive: false,
      shiftActive: false,
      capsActive: false,
      modActive: { Control: false, Alt: false, Meta: false },
      lastLitKey: null,

      // Settings & Profiles state (follows OS/browser system theme by default!)
      appTheme: 'system', // 'system' | 'dark' | 'light'
      leftHanded: false,
      hapticsEnabled: true,
      gateMode: 'intent', // 'off' | 'harmless' | 'intent'

      // Transient feedback
      toast: '',
      toastTimer: null,
      renderRev: 0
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
    root.setAttribute('aria-label', 'Interactive 3D Reflex iPhone Duo and iPhone 18 Pro Max simulator');

    root.innerHTML =
      '<div class="rds-topbar">' +
        '<div class="rds-segmented" role="tablist" aria-label="Device model">' +
          '<button type="button" class="rds-seg-btn" data-device="duo" role="tab">' + IC.duo + '<span>iPhone Duo</span><span class="rds-seg-badge">3D</span></button>' +
          '<button type="button" class="rds-seg-btn" data-device="pro" role="tab">' + IC.pro + '<span>iPhone 18 Pro Max</span></button>' +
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

    // Create the dedicated interactive CSS3D screen surfaces (with wide soft OLED crease & zero-flicker static blur clones!)
    function blurLayer(level, strength) {
      return '<div class="rds-fb-clone-mask rds-fb-' + level + '"><div class="rds-fb-clone-host">' +
        '<div class="rds-fb-clone-blur" data-fold-blur-' + strength + '></div></div></div>';
    }

    function makeScreenSurface(cls, optsSurface) {
      const o = optsSurface || {};
      const el = document.createElement('div');
      el.className = 'rds-css3d-screen ' + cls;
      const hasBlurClones = o.opticsCls && o.opticsCls !== 'is-plane-locked';
      el.innerHTML =
        (o.clipInner
          ? '<div class="rds-fold-clip-inner" data-fold-clip></div>'
          : '<div class="rds-screen-viewport" data-screen-content></div>') +
        (o.opticsCls
          ? '<div class="rds-fold-optics ' + o.opticsCls + '" data-fold-optics aria-hidden="true">' +
              (hasBlurClones ? blurLayer('m1', 'soft') : '') +
              (o.clipInner || cls === 'is-cover' ? blurLayer('m2', 'deep') : '') +
              '<i class="rds-fb-dark"></i>' +
              '<i class="rds-fb-wedge"></i>' +
              '<i class="rds-fb-blackout"></i>' +
            '</div>'
          : '') +
        (o.creaseCls ? '<div class="rds-oled-crease ' + o.creaseCls + '" data-oled-crease aria-hidden="true"></div>' : '');
      return el;
    }

    const screenEls = {
      cover: makeScreenSurface('is-cover', { opticsCls: 'is-from-outer-right' }),
      flat: makeScreenSurface('is-flat', { creaseCls: 'is-vertical' }),
      foldLeft: makeScreenSurface('is-fold-half is-fold-left', { clipInner: true, opticsCls: 'is-from-outer-left', creaseCls: 'is-fold-bend-right' }),
      foldRight: makeScreenSurface('is-fold-half is-fold-right', { clipInner: true, opticsCls: 'is-plane-locked', creaseCls: 'is-fold-bend-left' }),
      clamTop: makeScreenSurface('is-clam-top', { opticsCls: 'is-from-outer-top', creaseCls: 'is-horizontal-bottom' }),
      clamBottom: makeScreenSurface('is-clam-bottom', { creaseCls: 'is-horizontal-top' }),
      proPortrait: makeScreenSurface('is-pro-portrait'),
      proLandscape: makeScreenSurface('is-pro-landscape')
    };

    // Route pointerdowns inside interactive screen surfaces without triggering OrbitControls
    ['cover', 'flat', 'clamTop', 'clamBottom', 'proPortrait', 'proLandscape'].forEach(function (k) {
      screenEls[k].addEventListener('pointerdown', function (e) {
        e.stopPropagation();
      });
    });

    const stage3d = createThreeStage(elViewport3d, screenEls, function (orbited) {
      state.isOrbited = orbited;
      renderHardwareRail();
    });

    let lastFoldSyncRev = -1;

    function syncFoldHalfSnapshots(force) {
      const rev = String(state.renderRev);
      const renderUnfolded = function () {
        return state.appOpen ? renderReflexAppHtml('duo-unfolded') : renderHomeHtml('duo-unfolded');
      };
      const renderCover = function () {
        return state.appOpen ? renderReflexAppHtml('duo-cover') : renderHomeHtml('duo-cover');
      };

      // ALWAYS keep both flat (180°) and cover (0°) populated & fresh so scrubbing the Hinge slider
      // from 0° -> 180° (or 180° -> 0°) NEVER reveals a blank screen!
      const flatHost = screenEls.flat.querySelector('[data-screen-content]');
      let populatedInteractive = false;
      let unfoldedHtml = null;
      let coverHtml = null;
      const getUnfolded = function () { return unfoldedHtml !== null ? unfoldedHtml : (unfoldedHtml = renderUnfolded()); };
      const getCover = function () { return coverHtml !== null ? coverHtml : (coverHtml = renderCover()); };

      if (flatHost && (!flatHost.innerHTML || flatHost.dataset.syncRev !== rev)) {
        flatHost.innerHTML = getUnfolded();
        flatHost.dataset.syncRev = rev;
        populatedInteractive = true;
      }
      const coverHost = screenEls.cover.querySelector('[data-screen-content]');
      if (coverHost && (!coverHost.innerHTML || coverHost.dataset.syncRev !== rev)) {
        coverHost.innerHTML = getCover();
        coverHost.dataset.syncRev = rev;
        populatedInteractive = true;
      }

      // Populate fold halves + static pre-blurred masked clones ONCE per state revision (0 DOM writes during drag!)
      if (force || lastFoldSyncRev !== state.renderRev) {
        const uHtml = getUnfolded();
        const cHtml = getCover();
        const leftClip = screenEls.foldLeft.querySelector('[data-fold-clip]');
        const rightClip = screenEls.foldRight.querySelector('[data-fold-clip]');
        if (leftClip) leftClip.innerHTML = uHtml;
        if (rightClip) rightClip.innerHTML = uHtml;

        screenEls.foldLeft.querySelectorAll('.rds-fb-clone-blur').forEach(node => { node.innerHTML = uHtml; });
        screenEls.cover.querySelectorAll('.rds-fb-clone-blur').forEach(node => { node.innerHTML = cHtml; });

        lastFoldSyncRev = state.renderRev;
      }

      if (populatedInteractive) {
        bindDynamicSurfaceEvents();
      }
    }

    stage3d.setOnFoldNeedSnapshot(syncFoldHalfSnapshots);

    let _hwAngleEl = null;
    let _hwSliderEl = null;
    stage3d.setOnAngleTick(function (deg) {
      state.liveAngleDeg = deg;
      if (_hwAngleEl) _hwAngleEl.textContent = deg + '°';
      if (_hwSliderEl && document.activeElement !== _hwSliderEl) {
        _hwSliderEl.value = String(deg);
      }
    });

    function getEffectiveAppTheme() {
      if (state.appTheme === 'light' || state.appTheme === 'dark') return state.appTheme;
      return (global.matchMedia && global.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
    }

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
      const all = [
        { id: 'agy', harness: 'agy', name: 'agy · reflex', title: '3D Duo stage & optics', folder: 'reflex', profile: 'tom', profileTone: 'blue', machine: '', depth: 0, parentId: null, status: agyStatus },
        { id: 'claude', harness: 'claude', name: 'claude · reflex', title: 'Meniscus KeyDeck redesign', folder: 'reflex', profile: 'tom', profileTone: 'claude', machine: '', depth: 0, parentId: null, status: 'working' },
        { id: 'claude-lane-1', harness: 'claude', name: 'claude · reflex', short: '↳ parity', title: 'duo-sim harness parity', folder: 'reflex', profile: 'mono', profileTone: 'claude', machine: '', depth: 1, parentId: 'claude', status: 'working' },
        { id: 'claude-lane-2', harness: 'claude', name: 'claude · reflex', short: '↳ mobile', title: 'iOS & Android icon sweep', folder: 'reflex', profile: 'mono', profileTone: 'claude', machine: '', depth: 1, parentId: 'claude', status: 'working' },
        { id: 'codex', harness: 'codex', name: 'codex · api', title: 'UniFFI Swift & Kotlin', folder: 'api', profile: 'tom', profileTone: 'codex', machine: 'workbench', depth: 0, parentId: null, status: 'working' },
        { id: 'pi', harness: 'pi', name: 'pi · docs', title: 'Push-based Feed docs', folder: 'docs', profile: '', profileTone: '', machine: 'workbench', depth: 0, parentId: null, status: 'done' },
        { id: 'opencode', harness: 'opencode', name: 'opencode · reflex', title: 'Thin-wall policy audit', folder: 'reflex', profile: 'tom', profileTone: 'neutral', machine: '', depth: 0, parentId: null, status: 'done' }
      ];
      return all.filter(function (a) { return !state.closedAgents[a.id]; });
    }

    function getStatusLabel(status) {
      if (status === 'asking') return 'Needs you';
      if (status === 'done') return 'Done';
      return 'Working';
    }

    function getFilteredAgents(agents) {
      const q = (state.agentSearch || '').trim().toLowerCase();
      return agents.filter(function (a) {
        if (state.agentHarness && a.harness !== state.agentHarness) return false;
        if (state.agentFilter !== 'all' && a.status !== state.agentFilter) return false;
        if (q) {
          const hay = (a.title + ' ' + a.name + ' ' + a.harness + ' ' + a.folder + ' ' + a.profile + ' ' + a.machine + ' ' + getStatusLabel(a.status)).toLowerCase();
          if (hay.indexOf(q) === -1) return false;
        }
        return true;
      });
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
        'pro-portrait': '6.9″ iPhone 18 Pro Max · Portrait',
        'pro-landscape': '6.9″ iPhone 18 Pro Max · Landscape'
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
              IC.reset3d + '<span>' + (state.isOrbited ? 'Spin 360°' : 'Tilt 3D') + '</span>' +
            '</button>'
          : ((isClam || state.isOrbited)
            ? '<button type="button" class="rds-hw-btn' + (state.isOrbited ? ' is-primary' : '') + '" data-action="reset-3d">' +
                IC.reset3d + '<span>Reset 3D</span>' +
              '</button>'
            : '');

        elHwRail.innerHTML =
          '<div class="rds-hw-group">' +
            '<div class="rds-hw-label"><span>Hinge</span><span class="rds-hw-angle" data-hw-angle>' + state.liveAngleDeg + '°</span></div>' +
            '<div class="rds-hinge-scrubber">' +
              '<input type="range" class="rds-hinge-slider" min="0" max="180" step="1" value="' + Math.max(0, Math.min(180, state.liveAngleDeg)) + '" data-action="scrub-hinge" aria-label="Scrub iPhone Duo hinge angle 0 to 180 degrees">' +
              '<div class="rds-hinge-ticks"><span>0°</span><span>90°</span><span>180°</span></div>' +
            '</div>' +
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
        _hwAngleEl = elHwRail.querySelector('[data-hw-angle]');
        _hwSliderEl = elHwRail.querySelector('[data-action="scrub-hinge"]');
      } else {
        _hwAngleEl = null;
        _hwSliderEl = null;
        const proOrbBtn = isNarrow
          ? '<button type="button" class="rds-hw-btn' + (state.isOrbited ? ' is-primary' : '') + '" data-action="cycle-3d-angle">' +
              IC.reset3d + '<span>' + (state.isOrbited ? 'Spin 360°' : 'Tilt 3D') + '</span>' +
            '</button>'
          : (state.isOrbited ? (
              '<button type="button" class="rds-hw-btn is-primary" data-action="reset-3d">' +
                IC.reset3d + '<span>Reset 3D</span>' +
              '</button>'
            ) : '');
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
            proOrbBtn +
          '</div>';
      }

      // Micro-hint floating cleanly underneath
      let hint = '';
      if (mode === 'duo-clamshell') {
        hint = isNarrow
          ? '<span>Tap <strong>Tilt 3D</strong> to spin 360° · Type on KeyDeck or flip to <strong>Trackpad</strong></span>'
          : '<span><strong>Drag anywhere outside the screen</strong> to spin 360° (rear cameras &amp; USB-C) · Click inside to type on KeyDeck or flip to <strong>Trackpad</strong></span>';
      } else if (!state.appOpen) {
        hint = '<span>Tap <strong>Reflex</strong> to launch · Drag outside to <strong>spin 360°</strong> · Scrub the <strong>Hinge 0°–180°</strong> slider for live spatial blur</span>';
      } else if (state.activeDesktop) {
        hint = '<span>Streaming <strong>Mac Studio</strong> · Try <strong>2.5× Zoom</strong>, <strong>Mic</strong>, <strong>KeyDeck</strong>, click/drag the <strong>grabber</strong> to hide HUD, or fold to <strong>90° Clamshell</strong></span>';
      } else {
        hint = '<span>Free-roam live app · Explore <strong>Agents</strong>, <strong>Terminal</strong>, <strong>Reels Feed</strong>, <strong>Desktops</strong> &amp; <strong>Settings</strong> · Drag outside to <strong>spin 360°</strong></span>';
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
            '<div class="rds-duo-wallpaper" aria-hidden="true">' + renderDuoWallpaperSvg(variant === 'duo-unfolded') + '</div>' +
            '<div class="rds-duo-grid-zone">' +
              '<div class="rds-duo-widgets">' +
                '<div class="rds-duo-widget-col">' +
                  '<button type="button" class="rds-duo-widget-card is-reflex-widget" data-action="launch-reflex" aria-label="Open Reflex from widget">' +
                    '<div>' +
                      '<div class="rds-rw-top">' +
                        '<span class="rds-rw-brand"><img src="' + assetUrl('assets/icon-512.png') + '" alt="">Reflex</span>' +
                        '<span class="rds-bead ' + (state.peekStatus === 'pending' ? 'is-asking' : 'is-working') + '" style="width:7px;height:7px"></span>' +
                      '</div>' +
                      '<div class="rds-rw-count">' + (state.peekStatus === 'pending' ? '1 Asking' : (getAgentsList().length + ' Live')) + '</div>' +
                      '<div class="rds-rw-sub">Mac Studio · 8 ms</div>' +
                    '</div>' +
                    '<div class="rds-rw-rows">' +
                      '<div class="rds-rw-row"><span class="rds-bead ' + (state.peekStatus === 'pending' ? 'is-asking' : 'is-done') + '"></span>' + renderHarnessInlineLogo('agy', 'is-widget') + '<span>agy · ' + (state.peekStatus === 'pending' ? 'needs you' : 'ready') + '</span></div>' +
                      '<div class="rds-rw-row"><span class="rds-bead is-working"></span>' + renderHarnessInlineLogo('claude', 'is-widget') + '<span>claude · working</span></div>' +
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
          '<div class="rds-duo-wallpaper" aria-hidden="true">' + renderDuoWallpaperSvg(false) + '</div>' +
          '<div class="rds-dynamic-island" aria-hidden="true"><i class="rds-island-lens"></i><i class="rds-island-dot' + (state.micLive ? ' is-orange' : '') + '"></i></div>' +
          '<div class="rds-home-main">' +
            '<div>' +
              '<div class="rds-ios-status is-pro-bar is-on-dark"><span>9:41</span>' + renderIosStatusIcons({ fiveG: true }) + '</div>' +
              '<div class="rds-home-widget-row">' +
                '<button type="button" class="rds-glass-widget" data-action="launch-reflex">' +
                  '<div class="rds-widget-kicker"><span class="rds-bead ' + (state.peekStatus === 'pending' ? 'is-asking' : 'is-working') + '"></span>Reflex</div>' +
                  '<div class="rds-widget-big">' + (state.peekStatus === 'pending' ? '1 Asking' : (getAgentsList().length + ' Live')) + '</div>' +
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
          '<span style="display:inline-flex;align-items:center;gap:6px;min-width:0">' +
            '<span class="rds-bead ' + (state.peekStatus === 'done' ? 'is-done' : 'is-working') + '"></span>' +
            renderHarnessLogoTile('agy', 'is-xs') +
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + msg + '</span>' +
          '</span>' +
        '</div>';
      }
      return (
        '<div class="rds-peek-card" data-peek-card>' +
          '<div class="rds-peek-top">' +
            '<span class="rds-peek-who">' +
              '<span class="rds-bead is-asking"></span>' +
              renderHarnessLogoTile('agy', 'is-xs') +
              '<span>agy · reflex</span>' +
              '<span class="rds-pchip is-blue">' + IC.userCircle + '<span>tom</span></span>' +
            '</span>' +
            (compact ? '<button type="button" data-action="close-remote-peek" style="opacity:.7">✕</button>' : '<span class="rds-peek-tag">Guard</span>') +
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
        { id: 'feed', label: 'Feed', icon: IC.feed, badge: unread, cls: 'is-blue' },
        { id: 'desktops', label: 'Macs', icon: IC.display, badge: 0, cls: '' },
        { id: 'profiles', label: 'Profiles', icon: IC.profiles, badge: 0, cls: '' },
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
       TAB 1: AGENTS SCREEN (1:1 Cohesive Parity with macOS & Web App)
       ---------------------------------------------------------------------- */
    function renderAgentsGroupHtml(agents, filtered) {
      const visibleIds = {};
      filtered.forEach(function (a) { visibleIds[a.id] = true; });
      const closedCount = Object.keys(state.closedAgents).length;

      const rowsHtml = filtered.map(function (a) {
        const bead = a.status === 'asking' ? 'is-asking' : (a.status === 'done' ? 'is-done' : 'is-working');
        const statusCls = a.status === 'asking' ? ' is-amber' : (a.status === 'done' ? ' is-green' : '');
        const sel = a.id === state.activeAgent ? ' is-selected' : '';
        const isChild = a.depth > 0 && (!a.parentId || visibleIds[a.parentId]);
        const armed = state.armedCloseAgent === a.id;

        const profileHtml = a.profile
          ? '<span class="rds-pchip is-' + (a.profileTone || 'neutral') + '">' + IC.userCircle + '<span>' + escapeHtml(a.profile) + '</span></span>'
          : '';
        const machineHtml = a.machine
          ? '<span class="rds-mchip">' + IC.monitor + '<span>' + escapeHtml(a.machine) + '</span></span>'
          : '';

        return (
          '<div class="rds-agent-row' + sel + (isChild ? ' is-sub' : '') + '">' +
            '<button type="button" class="rds-agent-row-main" data-action="select-agent" data-agent="' + a.id + '">' +
              '<span class="rds-bead ' + bead + '"></span>' +
              renderHarnessLogoTile(a.harness) +
              '<span class="rds-agent-info">' +
                '<span class="rds-agent-title-row">' +
                  '<span class="rds-agent-name">' + escapeHtml(a.title) + '</span>' +
                  profileHtml +
                  machineHtml +
                '</span>' +
                '<span class="rds-agent-meta">' +
                  escapeHtml(a.harness) + ' · ' + escapeHtml(a.folder) + ' · <span class="rds-agent-st' + statusCls + '">' + getStatusLabel(a.status) + '</span>' +
                '</span>' +
              '</span>' +
            '</button>' +
            '<button type="button" class="rds-row-close' + (armed ? ' is-armed' : '') + '" data-action="close-agent" data-agent="' + a.id + '" aria-label="' + (armed ? 'Confirm close session' : 'Close session') + '" title="' + (armed ? 'Tap again to close' : 'Close session') + '">' + (armed ? 'Close' : '×') + '</button>' +
            '<button type="button" class="rds-row-chev" data-action="select-agent" data-agent="' + a.id + '" aria-label="Open ' + escapeHtml(a.title) + '">' + IC.chevRight + '</button>' +
          '</div>'
        );
      }).join('');

      return (
        '<div class="rds-sec-row">' +
          '<span class="rds-sec-heading">Agents <span class="rds-sec-count">' + filtered.length + '</span></span>' +
          '<button type="button" class="rds-sec-act" data-action="new-or-restore-agents">' + (closedCount > 0 ? '↺ Restore (' + closedCount + ')' : '+ New / Resume') + '</button>' +
        '</div>' +
        '<div class="rds-agent-group">' +
          (rowsHtml || '<div class="rds-agent-empty"><b>No matching agents</b><span>Try clearing your search or filter above.</span></div>') +
        '</div>'
      );
    }

    function renderAgentsTabHtml(isDual) {
      const agents = getAgentsList();
      const filtered = getFilteredAgents(agents);
      const isAllActive = !state.agentHarness && state.agentFilter === 'all';
      const hasQuery = Boolean((state.agentSearch || '').trim());
      const workingCount = agents.filter(function (a) { return a.status === 'working' || a.status === 'asking'; }).length;
      const showNeedsBlock = !hasQuery && !state.agentHarness && (state.agentFilter === 'all' || state.agentFilter === 'asking');

      const chips = [
        { kind: 'all',     value: 'all',      label: 'All',       active: isAllActive },
        { kind: 'harness', value: 'agy',      label: 'agy',       harness: 'agy',      active: state.agentHarness === 'agy' },
        { kind: 'harness', value: 'claude',   label: 'claude',    harness: 'claude',   active: state.agentHarness === 'claude' },
        { kind: 'harness', value: 'codex',    label: 'codex',     harness: 'codex',    active: state.agentHarness === 'codex' },
        { kind: 'status',  value: 'working',  label: 'Working',   active: state.agentFilter === 'working' },
        { kind: 'status',  value: 'asking',   label: 'Needs you', active: state.agentFilter === 'asking' },
        { kind: 'status',  value: 'done',     label: 'Done',      active: state.agentFilter === 'done' },
        { kind: 'harness', value: 'pi',       label: 'pi',        harness: 'pi',       active: state.agentHarness === 'pi' },
        { kind: 'harness', value: 'opencode', label: 'opencode',  harness: 'opencode', active: state.agentHarness === 'opencode' }
      ];

      const chipsHtml = chips.map(function (c) {
        const actAttr = c.kind === 'harness'
          ? 'data-action="filter-harness" data-harness="' + c.value + '"'
          : 'data-action="filter-agents" data-filter="' + c.value + '"';
        return '<button type="button" class="rds-agent-pill' + (c.active ? ' is-active' : '') + '" ' + actAttr + ' aria-pressed="' + (c.active ? 'true' : 'false') + '">' +
          (c.harness ? renderHarnessInlineLogo(c.harness) : '') +
          '<span>' + c.label + '</span>' +
        '</button>';
      }).join('');

      return (
        '<div class="rds-pane-col rds-agents-pane">' +
          '<div class="rds-rail-head rds-agents-head">' +
            '<div class="rds-agents-brand">' +
              '<span class="rds-rail-title">Agents</span>' +
              '<span class="rds-working-pill"><i class="rds-bead is-working"></i><span>' + workingCount + ' working</span></span>' +
            '</div>' +
            '<div class="rds-rail-sub"><i class="rds-dot-live"></i>Mac Studio · 8 ms</div>' +
          '</div>' +
          '<div class="rds-search-row">' +
            '<span class="rds-search-ico">' + IC.search + '</span>' +
            '<input type="search" data-input="agent-search" value="' + escapeHtml(state.agentSearch) + '" placeholder="Search agents, harnesses, folders, or Macs…" aria-label="Search agents" autocomplete="off" spellcheck="false">' +
            '<span class="rds-search-count" data-search-count' + (hasQuery ? '' : ' hidden') + '>' + filtered.length + '/' + agents.length + '</span>' +
            '<button type="button" class="rds-search-clear" data-action="clear-agent-search" aria-label="Clear search"' + (hasQuery ? '' : ' hidden') + '>×</button>' +
          '</div>' +
          '<div class="rds-agent-filters" data-agent-filters>' + chipsHtml + '</div>' +
          '<div class="rds-scroll-list">' +
            '<div data-agents-needs-host' + (showNeedsBlock ? '' : ' hidden') + '>' +
              (state.peekStatus === 'pending' ? '<div class="rds-sec-label is-amber">Needs your input</div>' : '') +
              renderPeekCardHtml(false) +
            '</div>' +
            '<div data-agents-list-host>' + renderAgentsGroupHtml(agents, filtered) + '</div>' +
          '</div>' +
          '<form class="rds-ask-pill-bar" data-form="ask-agent">' +
            '<button type="button" class="rds-ask-ico-btn" data-action="toast" data-msg="Attach screenshot or file to prompt" aria-label="Attach">' + IC.clip + '</button>' +
            '<button type="button" class="rds-ask-ico-btn is-at" data-action="insert-ask-mention" aria-label="Mention machine">@</button>' +
            '<input type="text" data-input="ask" value="' + escapeHtml(state.askDraft) + '" placeholder="Ask your agents…">' +
            '<button type="submit" class="rds-ask-send-orb' + ((state.askDraft || '').trim() ? ' is-ready' : '') + '" aria-label="Send prompt">' + IC.sendArrow + '</button>' +
          '</form>' +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       TAB 2: TERMINAL + KEYDECK + LIVE DICTATION
       ---------------------------------------------------------------------- */
    function renderKeyDeckHtml(mode, opts) {
      const o = opts || {};
      const isPortrait = mode === 'portrait' || mode === 'dictation';
      const isDict = mode === 'dictation';
      const shifted = state.shiftActive || state.capsActive;

      if (isPortrait) {
        const rowsHtml = PORTRAIT_ROWS.map(function (row) {
          return '<div class="rds-key-row">' + row.map(function (k) {
            const cls = ['rds-key'];
            if (k.mod) cls.push('is-mod');
            if (k.p) cls.push('is-dual');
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

        const rd = o.remoteDock;
        const stripHtml = rd
          ? (
            '<div class="rds-deck-strip is-remote-dock">' +
              '<div class="rds-deck-strip-left">' +
                '<div class="rds-deck-cap">' +
                  '<button type="button" class="rds-hb-btn" data-action="exit-desktop" title="Disconnect ' + escapeHtml(rd.desktopName || 'Mac') + '">' + IC.chevLeft + '</button>' +
                  '<button type="button" class="rds-hb-btn is-blue" data-action="' + rd.toggleAction + '" title="Switch to Trackpad">' + IC.pad + '</button>' +
                  (rd.secondaryHtml || '') +
                '</div>' +
                '<button type="button" class="rds-term-chip is-compact" data-action="quick-cmd" data-cmd="git status">git status</button>' +
              '</div>' +
              '<div class="rds-deck-strip-right">' +
                (rd.beadHtml || '') +
                '<button type="button" class="rds-strip-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Reflex Mac Mic">' + IC.mic + '</button>' +
              '</div>' +
            '</div>'
          )
          : (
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
            '</div>'
          );

        return (
          '<div class="rds-deck-shell">' +
            stripHtml +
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
          if (k.p) cls.push('is-dual');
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
      const fallbackAgent = { id: 'agy', harness: 'agy', name: 'agy · reflex', title: '3D Duo stage & optics', folder: 'reflex', profile: 'tom', profileTone: 'blue', machine: '', status: 'working' };
      const cur = agents.find(function (a) { return a.id === state.activeAgent; }) || agents[0] || fallbackAgent;
      const beadCls = cur.status === 'asking' ? 'is-asking' : (cur.status === 'done' ? 'is-done' : 'is-working');
      const lines = state.terminalLog[cur.id] || state.terminalLog.agy;

      const switcherHtml = agents.map(function (a) {
        const b = a.status === 'asking' ? 'is-asking' : (a.status === 'done' ? 'is-done' : 'is-working');
        const act = a.id === cur.id ? ' is-active' : '';
        const lbl = a.short || a.name;
        return '<button type="button" class="rds-term-pill' + act + '" data-action="switch-term-agent" data-agent="' + a.id + '">' +
          '<span class="rds-bead ' + b + '" style="width:6px;height:6px"></span>' +
          renderHarnessInlineLogo(a.harness, 'is-term-pill') +
          '<span>' + escapeHtml(lbl) + '</span>' +
        '</button>';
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

      const curProfileHtml = cur.profile
        ? '<span class="rds-pchip is-' + (cur.profileTone || 'neutral') + '">' + IC.userCircle + '<span>' + escapeHtml(cur.profile) + '</span></span>'
        : '';
      const curMachineHtml = cur.machine
        ? '<span class="rds-mchip">' + IC.monitor + '<span>' + escapeHtml(cur.machine) + '</span></span>'
        : '';

      return (
        '<div class="rds-term-pane">' +
          '<div class="rds-term-header">' +
            '<div class="rds-term-title-wrap">' +
              (state.terminalPushed && compactMode
                ? '<button type="button" class="rds-term-chip" data-action="hw-back">' + IC.chevLeft + '<span>Agents</span></button>'
                : '') +
              '<span class="rds-bead ' + beadCls + '"></span>' +
              renderHarnessLogoTile(cur.harness, 'is-sm') +
              '<div style="min-width:0;flex:1">' +
                '<div class="rds-term-title-line">' +
                  '<span class="rds-term-title">' + escapeHtml(cur.title || cur.name) + '</span>' +
                  curProfileHtml +
                  curMachineHtml +
                '</div>' +
                '<div class="rds-term-sub">' + escapeHtml(cur.harness) + ' · ~/VCS/' + escapeHtml(cur.folder || 'reflex') + ' · ' + getStatusLabel(cur.status) + '</div>' +
              '</div>' +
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
            ? '<div class="rds-term-kbd-wrap" style="height:' + (compactMode ? '228px' : '256px') + '">' + renderKeyDeckHtml(state.dictOpen ? 'dictation' : (compactMode ? 'portrait' : 'term-overlay')) + '</div>'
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
       TAB 3: AUTHENTIC FULL-BLEED INSTAGRAM / TIKTOK REELS FEED (InboxView.swift)
       ---------------------------------------------------------------------- */
    function renderFeedTabHtml() {
      const idx = Math.max(0, Math.min(state.feedPosts.length - 1, state.feedIdx));
      const post = state.feedPosts[idx];
      post.unread = false;

      const slides = post.slides || [];
      const sIdx = Math.max(0, Math.min(slides.length - 1, state.feedSlideIdx));
      const slide = slides[sIdx] || slides[0];
      const scrubPct = slides.length > 0 ? (((sIdx + (state.feedPaused ? 0.45 : 0.72)) / slides.length) * 100) : 60;

      // Segmented Instagram Stories progress bar across top of active reel
      const segsHtml = slides.map(function (_s, i) {
        let cls = 'rds-story-seg';
        if (i < sIdx) cls += ' is-done';
        else if (i === sIdx) cls += ' is-active' + (state.feedPaused ? ' is-paused' : '');
        return '<button type="button" class="' + cls + '" data-action="feed-slide-goto" data-slide-idx="' + i + '" aria-label="Slide ' + (i + 1) + ' of ' + slides.length + '"><i></i></button>';
      }).join('');

      // Visual Artwork Stage inside Full-Bleed 9:16 Media Canvas
      const visualStageHtml =
        '<div class="rds-reel-canvas ' + slide.bg + '" data-reel-slide="' + sIdx + '">' +
          '<div class="rds-slide-grid" aria-hidden="true"></div>' +
          '<div class="rds-slide-stage-card">' +
            '<div class="rds-slide-chip-row">' +
              '<span class="rds-slide-pill">' + escapeHtml(slide.pill) + '</span>' +
              '<span style="font-family:var(--rds-mono);font-size:9px;color:rgba(255,255,255,0.62)">' + escapeHtml(slide.tag) + '</span>' +
            '</div>' +
            '<div class="rds-slide-headline">' + escapeHtml(slide.headline) + '</div>' +
            '<div class="rds-slide-code">' +
              slide.code.map(function (ln) { return '<div>' + ln + '</div>'; }).join('') +
            '</div>' +
            '<div class="rds-slide-kpi-row">' +
              slide.kpis.map(function (k) {
                return '<div class="rds-slide-kpi"><div class="rds-slide-kpi-v">' + escapeHtml(k.v) + '</div><div class="rds-slide-kpi-k">' + escapeHtml(k.k) + '</div></div>';
              }).join('') +
            '</div>' +
          '</div>' +
        '</div>';

      // Instagram-style Comments Bottom Sheet (InboxView.swift)
      const commentsSheetHtml = state.feedCommentsOpen
        ? '<div class="rds-ig-sheet" data-feed-comments-sheet>' +
            '<div class="rds-ig-sheet-head">' +
              '<span class="rds-ig-grabber" aria-hidden="true"></span>' +
              '<div class="rds-ig-sheet-title"><span>Comments</span>' +
                (post.comments.length ? '<span class="rds-ig-sheet-count">' + post.comments.length + '</span>' : '') +
              '</div>' +
              '<button type="button" class="rds-ig-sheet-close" data-action="feed-toggle-comments" aria-label="Close comments">' + IC.close + '</button>' +
            '</div>' +
            '<div class="rds-ig-sheet-list">' +
              (post.comments.length
                ? post.comments.map(function (c) {
                    const isUser = c.who === 'You';
                    const cMeta = getHarnessLogoMeta(c.harness || post.authorId);
                    return '<div class="rds-ig-row">' +
                      '<span class="rds-ig-ava' + (isUser ? ' is-user' : '') + '">' +
                        (isUser ? 'Y' : '<img class="' + (cMeta.mono ? 'is-mono' : '') + '" src="' + assetUrl(cMeta.file) + '" alt="" decoding="sync" loading="eager">') +
                      '</span>' +
                      '<div class="rds-ig-row-body">' +
                        '<div class="rds-ig-row-meta">' +
                          '<span>' + escapeHtml(c.who) + '</span>' +
                          '<span class="rds-ig-row-time">' + escapeHtml(c.time || 'now') + '</span>' +
                          (c.isAuthor ? '<span class="rds-ig-author-tag">Author</span>' : '') +
                          (c.slideRef ? '<span class="rds-ig-slide-ref">Slide ' + escapeHtml(c.slideRef) + '</span>' : '') +
                        '</div>' +
                        '<div class="rds-ig-row-text">' + escapeHtml(c.text) + '</div>' +
                      '</div>' +
                    '</div>';
                  }).join('')
                : '<div style="text-align:center;padding:28px 12px;opacity:.62;font-size:11.5px">No comments yet — reply below to push mid-turn to ' + escapeHtml(post.author) + '.</div>') +
            '</div>' +
            '<div class="rds-ig-sheet-composer">' +
              (state.feedPushedBanner ? '<div class="rds-reels-pushed-pill">' + IC.check + '<span>' + escapeHtml(state.feedPushedBanner) + '</span></div>' : '') +
              '<div class="rds-ig-composer-row">' +
                '<span class="rds-ig-ava is-user">Y</span>' +
                '<form class="rds-reels-reply-bar" data-form="feed-reply">' +
                  '<input type="text" data-input="feed-reply" value="' + escapeHtml(state.feedReplyDraft) + '" placeholder="Add a comment on ' + (sIdx + 1) + '/' + slides.length + ' · ' + escapeHtml(slide.file) + '…">' +
                  '<button type="submit" class="rds-reels-send-btn" aria-label="Send comment">' + IC.sendArrow + '</button>' +
                '</form>' +
              '</div>' +
            '</div>' +
          '</div>'
        : '';

      const rootCls = 'rds-reels-root' +
        (state.feedHudHidden ? ' is-hud-hidden' : '') +
        (state.feedCommentsOpen ? ' is-comments-open' : '');

      return (
        '<div class="' + rootCls + '" data-feed-reels>' +
          /* Layer 1: Full-Bleed Visual Media Stage (shrinks cleanly into preview card when Comments open!) */
          '<div class="rds-reels-media-wrap">' +
            '<div class="rds-reels-media-frame">' +
              visualStageHtml +
              '<div class="rds-reel-tap-zones">' +
                (state.feedCommentsOpen
                  ? '<button type="button" class="rds-reel-tap-zone" data-action="feed-toggle-comments" aria-label="Close comments preview"></button>'
                  : '<button type="button" class="rds-reel-tap-zone" data-action="feed-slide-step" data-delta="-1" aria-label="Previous slide"></button>' +
                    '<button type="button" class="rds-reel-tap-zone" data-action="feed-slide-step" data-delta="1" aria-label="Next slide"></button>') +
              '</div>' +
            '</div>' +
          '</div>' +

          /* Layer 2: Instagram Stories Segmented Top Progress Bar */
          '<div class="rds-stories-top" data-stories-bar>' + segsHtml + '</div>' +

          /* Layer 3: Floating Top Chrome (Author Harness Chip + [1/N ^ v] + Pause + Hide HUD) */
          '<div class="rds-reels-header">' +
            '<div class="rds-reels-header-left">' +
              '<button type="button" class="rds-reels-author-pill" data-action="select-agent" data-agent="' + post.authorId + '" title="Open ' + escapeHtml(post.author) + '">' +
                renderHarnessLogoTile(post.authorId, 'is-xs') +
                '<span class="rds-reels-author-pill-txt">' + escapeHtml(post.author) + '</span>' +
              '</button>' +
            '</div>' +
            '<div class="rds-reels-header-right">' +
              '<div class="rds-reels-nav-pill">' +
                '<span class="rds-reels-counter">' + (idx + 1) + '/' + state.feedPosts.length + '</span>' +
                '<button type="button" class="rds-reels-nav-btn" data-action="feed-step" data-delta="-1"' + (idx === 0 ? ' disabled' : '') + ' aria-label="Previous post">' + IC.chevUp + '</button>' +
                '<button type="button" class="rds-reels-nav-btn" data-action="feed-step" data-delta="1"' + (idx === state.feedPosts.length - 1 ? ' disabled' : '') + ' aria-label="Next post">' + IC.chevDown + '</button>' +
              '</div>' +
              '<button type="button" class="rds-reels-icon-btn" data-action="feed-toggle-pause" aria-label="' + (state.feedPaused ? 'Play' : 'Pause') + '">' + (state.feedPaused ? IC.play : IC.pause) + '</button>' +
              '<button type="button" class="rds-reels-icon-btn' + (state.feedHudHidden ? ' is-hud-restore' : '') + '" data-action="feed-toggle-hud" aria-label="' + (state.feedHudHidden ? 'Show HUD' : 'Hide HUD') + '" title="' + (state.feedHudHidden ? 'Show HUD' : 'Hide HUD') + '">' + (state.feedHudHidden ? IC.eye : IC.eyeSlash) + '</button>' +
            '</div>' +
          '</div>' +

          /* Layer 4: Minimal Bottom-Right Action Stack (1:1 with real Reflex Feed: Open + Reply only!) */
          '<div class="rds-reels-rail" data-reels-action-rail>' +
            '<button type="button" class="rds-rail-action" data-action="select-agent" data-agent="' + post.authorId + '" title="Open Terminal">' +
              '<span class="rds-rail-circle rds-rail-avatar-circle"><img src="' + assetUrl(post.logo) + '" alt="" decoding="sync" loading="eager"><span class="rds-rail-avatar-badge">↗</span></span>' +
              '<span class="rds-rail-lbl">Open</span>' +
            '</button>' +
            '<button type="button" class="rds-rail-action" data-action="feed-toggle-comments" title="Reply">' +
              '<span class="rds-rail-circle' + (state.feedCommentsOpen ? ' is-active' : '') + '">' + IC.bubble + (post.comments.length ? '<span class="rds-rail-count-badge">' + post.comments.length + '</span>' : '') + '</span>' +
              '<span class="rds-rail-lbl">Reply</span>' +
            '</button>' +
          '</div>' +

          /* Layer 5: Bottom Cinema Gradient Scrim + Caption + Inline Reply Pill */
          '<div class="rds-reels-scrim">' +
            (state.feedPushedBanner && !state.feedCommentsOpen ? '<div class="rds-reels-pushed-pill">' + IC.check + '<span>' + escapeHtml(state.feedPushedBanner) + '</span></div>' : '') +
            '<div class="rds-reels-caption-block">' +
              '<div class="rds-reels-author-row">' +
                renderHarnessLogoTile(post.authorId, 'is-xs') +
                '<span class="rds-reels-handle">@' + escapeHtml(post.author) + '</span>' +
                '<span class="rds-reels-kind-pill ' + post.kindCls + '">' + escapeHtml(post.kind) + '</span>' +
                '<span class="rds-reels-ago">' + escapeHtml(post.time) + '</span>' +
              '</div>' +
              '<div class="rds-reels-subline">' + escapeHtml(post.machine) + ' · ' + (sIdx + 1) + '/' + slides.length + ' · ' + escapeHtml(slide.file) + '</div>' +
              '<div class="rds-reels-caption"><strong>' + escapeHtml(post.captionTitle) + '</strong> — ' + escapeHtml(post.captionBody) + '</div>' +
            '</div>' +
            '<form class="rds-reels-reply-bar" data-form="feed-reply">' +
              '<input type="text" data-input="feed-reply" value="' + escapeHtml(state.feedReplyDraft) + '" placeholder="Reply to ' + escapeHtml(post.authorId) + '…">' +
              '<button type="submit" class="rds-reels-send-btn" aria-label="Push reply mid-turn">' + IC.sendArrow + '</button>' +
            '</form>' +
          '</div>' +

          /* Layer 6: Instagram / TikTok Bottom-Edge Hairline Playback Scrubber */
          '<div class="rds-reels-scrubber" aria-hidden="true"><i style="width:' + scrubPct.toFixed(1) + '%"></i></div>' +

          /* Layer 7: Instagram-Style Comments Bottom Sheet */
          commentsSheetHtml +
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
       TAB 4: HARNESS PROFILES & QUOTAS SCREEN (1:1 with ProfilesScreen.swift)
       ---------------------------------------------------------------------- */
    function renderProfilesTabHtml() {
      const profiles = [
        { harness: 'claude', spec: 'claude[tom]', plan: 'Max 20×', isDefault: true, pct: 34, label: '5h window · 34% used', resets: 'Resets in 2h 14m', machines: ['Mac Studio', 'mini'] },
        { harness: 'codex', spec: 'codex[tom]', plan: 'Pro', isDefault: false, pct: 62, label: 'Weekly · 62% used', resets: 'Resets Thu', machines: ['Mac Studio', 'workbench'] },
        { harness: 'agy', spec: 'agy[tom]', plan: 'Ultra', isDefault: true, pct: 19, label: '5h window · 19% used', resets: 'Resets in 4h 05m', machines: ['Mac Studio', 'mini', 'workbench'] }
      ];
      return (
        '<div class="rds-pane-col">' +
          '<div class="rds-rail-head">' +
            '<div><div class="rds-rail-title">Profiles</div><div class="rds-rail-sub">Signed-in harnesses · reflex-keys</div></div>' +
            '<button type="button" class="rds-ask-pill" data-action="open-qr">' + IC.qr + '<span>Sync</span></button>' +
          '</div>' +
          '<div class="rds-scroll-list">' +
            profiles.map(function (p) {
              return '<div class="rds-setting-group" style="padding:10px 11px;display:flex;flex-direction:column;gap:7px">' +
                '<div class="rds-prof-head">' +
                  '<span style="display:inline-flex;align-items:center;gap:7px">' +
                    renderHarnessLogoTile(p.harness) +
                    '<span style="font-family:var(--rds-mono);font-weight:700">' + p.spec + '</span>' +
                    (p.isDefault ? '<span style="font-size:9px;font-weight:700;padding:2px 6px;border-radius:999px;background:rgba(92,140,255,0.18);color:var(--rds-blue)">Default</span>' : '') +
                  '</span>' +
                  '<span style="opacity:.65;font-weight:500;font-size:10.5px">' + p.plan + '</span>' +
                '</div>' +
                '<div style="display:flex;justify-content:space-between;font-size:9.5px;opacity:.72"><span>' + p.label + '</span><span>' + p.resets + '</span></div>' +
                '<div class="rds-prof-bar"><i style="width:' + p.pct + '%"></i></div>' +
                '<div style="display:flex;gap:5px;flex-wrap:wrap">' +
                  p.machines.map(function (m) {
                    return '<span style="display:inline-flex;align-items:center;gap:4px;font-size:9.5px;padding:2px 7px;border-radius:999px;background:var(--rds-app-pill);border:1px solid var(--rds-app-border)"><i class="rds-dot-live" style="width:5px;height:5px"></i>' + m + '</span>';
                  }).join('') +
                '</div>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>'
      );
    }

    /* ----------------------------------------------------------------------
       TAB 5: SETTINGS SCREEN
       ---------------------------------------------------------------------- */
    function renderSettingsTabHtml() {
      return (
        '<div class="rds-pane-col">' +
          '<div class="rds-rail-head">' +
            '<div><div class="rds-rail-title">Settings</div><div class="rds-rail-sub">Core · Theme · Guard</div></div>' +
            '<button type="button" class="rds-ask-pill" data-action="open-qr">' + IC.qr + '<span>Pair QR</span></button>' +
          '</div>' +
          '<div class="rds-scroll-list">' +
            '<div class="rds-rust-card">' +
              '<div class="rds-rust-title"><i class="rds-dot-live"></i><span>ReflexRustCore: ACTIVE</span></div>' +
              '<div class="rds-rust-meta">v0.1.0 · meniscus-nimvo-1 · gdp-wired proven<br>Transport: UniFFI + Reflex Link QUIC v6</div>' +
            '</div>' +
            '<div class="rds-sec-label">Appearance &amp; Ergonomics</div>' +
            '<div class="rds-setting-group">' +
              '<div class="rds-setting-row"><div><div>App Theme</div><div class="rds-setting-sub">' + (state.appTheme === 'system' ? ('System (' + (getEffectiveAppTheme() === 'light' ? 'Light' : 'Dark') + ')') : (state.appTheme === 'light' ? 'Meniscus Light' : 'Meniscus Dark')) + '</div></div><button type="button" class="rds-filter-chip is-active" data-action="toggle-app-theme" aria-label="Cycle App Theme">' + (state.appTheme === 'system' ? 'System' : (state.appTheme === 'light' ? 'Light' : 'Dark')) + '</button></div>' +
              '<div class="rds-setting-row"><div><div>Left-Handed Controls</div><div class="rds-setting-sub">Mirror scroll wheel &amp; hotbar</div></div><button type="button" class="rds-switch' + (state.leftHanded ? ' is-on' : '') + '" data-action="toggle-left-handed" aria-label="Toggle Left-Handed Controls"></button></div>' +
              '<div class="rds-setting-row"><div><div>Haptic Detents</div><div class="rds-setting-sub">KeyDeck &amp; 0.1× zoom ticks</div></div><button type="button" class="rds-switch' + (state.hapticsEnabled ? ' is-on' : '') + '" data-action="toggle-haptics" aria-label="Toggle Haptics"></button></div>' +
              '<div class="rds-setting-row"><div><div>Permission Guard</div><div class="rds-setting-sub">Thin-Wall Intent Policy</div></div><button type="button" class="rds-filter-chip is-active" data-action="cycle-gate-mode">' + state.gateMode + '</button></div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    function renderQrModalHtml() {
      if (!state.showQrModal) return '';
      return (
        '<div class="rds-modal-backdrop" data-action="close-qr-backdrop">' +
          '<div class="rds-qr-sheet">' +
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

      const w1 = compactLandscape ? 'left:54px;top:30px;width:366px;height:226px' : 'left:56px;top:56px;width:410px;height:412px';
      const w2 = compactLandscape ? 'left:428px;top:30px;width:244px;height:110px' : 'left:476px;top:36px;width:296px;height:224px';
      const w3 = compactLandscape ? 'left:428px;top:146px;width:244px;height:110px' : 'left:476px;top:270px;width:296px;height:198px';

      return (
        '<div class="rds-remote-stage' + (state.touchMode ? ' is-touch-mode' : '') + '" data-remote-surface>' +
          '<div class="rds-mac-canvas rds-wallpaper-sequoia" data-mac-canvas style="transform:scale(' + zoomScale + ')">' +
            '<div class="rds-wallpaper-mountains">' + renderMountainsSvg() + '</div>' +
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
              '<button type="button" class="rds-hb-btn" data-action="exit-desktop" title="Disconnect ' + escapeHtml(desktopObj.name) + '">' + IC.chevLeft + '</button>' +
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
                  '<div><span class="rds-ln">3</span>  <span class="rds-kw">var</span> title = <span class="rds-str">"<span data-live-title>' + escapeHtml(state.editorTitle) + '</span>' + (state.clamFocus === 'editor' ? '<span class="rds-cursor"></span>' : '') + '"</span></div>' +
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
        '<span class="rds-ln">03</span>  <span class="rds-kw">var</span> title = <span class="rds-str">"<span data-live-title>' + escapeHtml(state.editorTitle) + '</span>' + (state.coverRemoteKbd ? '<span class="rds-cursor"></span>' : '') + '"</span>',
        '<span class="rds-ln">04</span>  <span class="rds-kw">static let</span> creaseDeadZone = <span class="rds-num">14</span>',
        '<span class="rds-ln">05</span>  <span class="rds-kw">static let</span> resizeDebounceMs = <span class="rds-num">250</span>',
        '<span class="rds-ln">06</span>  <span class="rds-kw">func</span> <span class="rds-fn">applyHingeAngle</span>(_ deg: <span class="rds-typ">Double</span>) {',
        '<span class="rds-ln">07</span>    <span class="rds-kw">case</span> <span class="rds-num">0</span>..&lt;<span class="rds-num">30</span>: setPosture(.coverPad)',
        '<span class="rds-ln">08</span>    <span class="rds-kw">case</span> <span class="rds-num">65</span>...<span class="rds-num">135</span>: setPosture(.clamshell90)',
        '<span class="rds-ln">09</span>    <span class="rds-kw">default</span>: setPosture(.unfoldedFlat)',
        '<span class="rds-ln">10</span>  }',
        '<span class="rds-ln">11</span>  <span class="rds-com">// Machined right-edge scroll wheel</span>',
        '<span class="rds-ln">12</span>  <span class="rds-kw">func</span> <span class="rds-fn">emitWheel</span>(_ dy: <span class="rds-typ">CGFloat</span>) { voxl.scroll(dy) }',
        '<span class="rds-ln">13</span>}'
      ].map(function (l) { return '<div>' + l + '</div>'; }).join('');

      return (
        '<div class="rds-cover-pad-view">' +
          '<div class="rds-cover-mac-top rds-wallpaper-sequoia"' + (state.coverRemoteKbd ? ' style="height:288px"' : '') + '>' +
            '<div class="rds-mac-menubar" style="height:20px;font-size:9px;padding:0 12px">' +
              '<div class="rds-mac-menu-left"><span style="display:inline-flex;align-items:center">' + IC.apple + '</span><span class="rds-mac-menu-app">Code</span><span class="rds-mac-menu-item">File</span><span class="rds-mac-menu-item">Edit</span></div>' +
              '<div class="rds-mac-menu-right" style="font-size:9px"><i class="rds-dot-live" style="width:5px;height:5px"></i>' + IC.wifiMenu + '<span>09:41</span></div>' +
            '</div>' +
            '<div class="rds-cover-code-scroll">' +
              '<div class="rds-mac-titlebar" style="height:21px;font-size:9px"><span class="rds-traffic"><i></i><i></i><i></i></span><span>DuoPostureEngine.swift</span><span data-scroll-readout>' + (state.coverRemoteKbd ? 'KeyDeck' : (Math.round((state.coverScroll / 110) * 100) + '%')) + '</span></div>' +
              '<div style="flex:1;overflow:hidden"><div class="rds-cover-code-inner" data-cover-code style="transform:translateY(-' + state.coverScroll + 'px)">' + codeLines + '</div></div>' +
            '</div>' +
            '<div class="rds-mac-cursor" data-cover-cursor style="left:' + state.coverCursor.x + '%;top:' + state.coverCursor.y + '%">' + IC.macCursor + '</div>' +
            (state.dragLock ? '<button type="button" class="rds-drag-pill" data-action="release-drag">' + IC.lock + '<span>Tap to let go</span></button>' : '') +
            (state.micLive ? '<div class="rds-mic-banner" style="top:24px;font-size:9.5px"><span style="color:var(--rds-orange);display:inline-flex">' + IC.mic + '</span><span>Reflex Mic live</span></div>' : '') +
          '</div>' +
          (state.coverRemoteKbd
            ? '<div class="rds-cover-pad-bottom" style="padding:6px 6px 10px;gap:0">' +
                '<div style="flex:1;min-height:0">' + renderKeyDeckHtml('portrait', {
                  remoteDock: {
                    desktopName: desktopObj.name,
                    toggleAction: 'toggle-cover-remote-kbd',
                    secondaryHtml: '<button type="button" class="rds-hb-btn" data-action="set-posture" data-posture="duo-unfolded" title="Unfold 7.6″">' + IC.display + '</button>',
                    beadHtml: '<button type="button" class="rds-agent-bead-btn' + (beadPending ? '' : ' is-clear') + '" data-action="exit-desktop" title="Agents"><span class="rds-bead ' + (beadPending ? 'is-asking' : 'is-working') + '"></span><span>' + (beadPending ? '1' : '4') + '</span></button>'
                  }
                }) + '</div>' +
              '</div>'
            : '<div class="rds-cover-pad-bottom">' +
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
                    '<button type="button" class="rds-hb-btn" data-action="exit-desktop" title="Disconnect ' + escapeHtml(desktopObj.name) + '">' + IC.chevLeft + '</button>' +
                    '<button type="button" class="rds-hb-btn" data-action="toggle-cover-remote-kbd" title="Folded Cover KeyDeck">' + IC.kbd + '</button>' +
                    '<button type="button" class="rds-hb-btn" data-action="set-posture" data-posture="duo-unfolded" title="Unfold 7.6″">' + IC.display + '</button>' +
                  '</div>' +
                  '<button type="button" class="rds-big-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Reflex Mac Mic">' + IC.mic + '</button>' +
                  '<div class="rds-cover-cap">' +
                    '<button type="button" class="rds-hb-btn" data-key="Enter" title="Return">' + IC.ret + '</button>' +
                    '<button type="button" class="rds-hb-btn' + (state.dragLock ? ' is-blue' : '') + '" data-action="toggle-drag-lock" title="Drag-Lock">' + IC.lock + '</button>' +
                  '</div>' +
                '</div>' +
              '</div>') +
        '</div>'
      );
    }

    function renderProPortraitRemoteMacHtml() {
      const desktopObj = DESKTOPS.find(function (d) { return d.id === state.activeDesktop; }) || DESKTOPS[0];
      const beadPending = state.peekStatus === 'pending';
      const topH = state.hudHidden ? '100%' : (state.proRemoteKbd ? '380px' : '306px');
      const winH = state.hudHidden ? '568px' : (state.proRemoteKbd ? '304px' : '220px');
      return (
        '<div class="rds-cover-pad-view" style="position:relative">' +
          '<div class="rds-cover-mac-top rds-wallpaper-sequoia" style="height:' + topH + ';transition:height 320ms var(--rds-spring)">' +
            '<div class="rds-dynamic-island" aria-hidden="true"><i class="rds-island-lens"></i><i class="rds-island-dot' + (state.micLive ? ' is-orange' : '') + '"></i></div>' +
            '<div class="rds-ios-status is-pro-bar is-on-dark"><span>9:41</span>' + renderIosStatusIcons({ fiveG: true }) + '</div>' +
            '<div class="rds-mac-win is-reflex-light is-focused" style="left:10px;right:10px;top:46px;height:' + winH + ';transition:height 320ms var(--rds-spring)">' + renderAgyWindowInnerHtml(true) + '</div>' +
            '<div class="rds-mac-cursor" data-cover-cursor style="left:' + state.coverCursor.x + '%;top:' + state.coverCursor.y + '%">' + IC.macCursor + '</div>' +
          '</div>' +
          (state.hudHidden ? '' : (state.proRemoteKbd
            ? '<div style="flex:1;padding:6px 8px 14px;background:#0d0f17;display:flex;flex-direction:column;gap:4px">' +
                '<div style="display:flex;justify-content:center;margin-bottom:1px"><button type="button" class="rds-cap-grabber-btn" data-action="toggle-hud" data-hud-grabber="hide" title="Hide HUD"><span class="rds-cap-grabber"></span></button></div>' +
                '<div style="flex:1;min-height:0">' + renderKeyDeckHtml('portrait', {
                  remoteDock: {
                    desktopName: desktopObj.name,
                    toggleAction: 'toggle-pro-remote-kbd',
                    secondaryHtml: '<button type="button" class="rds-hb-btn" data-action="toggle-rotate" title="Rotate">' + IC.rotate + '</button>',
                    beadHtml: '<button type="button" class="rds-agent-bead-btn' + (beadPending ? '' : ' is-clear') + '" data-action="exit-desktop" title="Agents"><span class="rds-bead ' + (beadPending ? 'is-asking' : 'is-working') + '"></span><span>' + (beadPending ? '1' : '4') + '</span></button>'
                  }
                }) + '</div>' +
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
                  '<div class="rds-cover-cap"><button type="button" class="rds-hb-btn" data-action="exit-desktop" title="Disconnect ' + escapeHtml(desktopObj.name) + '">' + IC.chevLeft + '</button><button type="button" class="rds-hb-btn" data-action="toggle-pro-remote-kbd" title="KeyDeck">' + IC.kbd + '</button><button type="button" class="rds-hb-btn" data-action="toggle-rotate" title="Rotate">' + IC.rotate + '</button></div>' +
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
       Authentic iPhone Duo Persistent Right-Edge Vertical Rail (Cover & Unfolded!)
       Matches real iOS 27 Duo apps (Claude unfolded & Apple News folded):
       Top 09:41 + status ring -> vertical Liquid Glass action pill -> vertical 5-tab capsule
       ---------------------------------------------------------------------- */
    function renderDuoEdgeRailHtml(isUnfolded, isCinemaFeed) {
      const asking = state.peekStatus === 'pending' ? 1 : 0;
      const unread = getUnreadFeedCount();
      // Exact 1:1 parity with native iOS MainShellView.swift (Agents · Feed · Macs · Profiles · Settings — zero duplicate tabs!)
      const tabs = [
        { id: 'agents', title: 'Agents & Terminal', icon: IC.agents, badge: asking, cls: '' },
        { id: 'feed', title: 'Feed', icon: IC.feed, badge: unread, cls: 'is-blue' },
        { id: 'desktops', title: 'Macs', icon: IC.display, badge: 0, cls: '' },
        { id: 'profiles', title: 'Profiles', icon: IC.profiles, badge: 0, cls: '' },
        { id: 'settings', title: 'Settings', icon: IC.gear, badge: 0, cls: '' }
      ];
      const backEnabled = canGoBack();
      return (
        '<aside class="rds-duo-edge-rail' + (isCinemaFeed ? ' is-on-dark' : '') + '" aria-label="iPhone Duo persistent vertical edge rail">' +
          '<div class="rds-duo-edge-top">' +
            '<div class="rds-duo-edge-status">' +
              '<div class="rds-duo-edge-time">09:41</div>' +
              statusRingSvg('rds-duo-edge-ring') +
            '</div>' +
            '<div class="rds-duo-edge-pill" role="group" aria-label="Contextual actions">' +
              '<button type="button" class="rds-duo-edge-btn' + (backEnabled ? '' : ' is-disabled') + '" data-action="hw-back" title="Back" aria-label="Back">' + IC.chevLeft + '</button>' +
              '<button type="button" class="rds-duo-edge-btn is-accent" data-action="focus-ask" title="Ask Agent" aria-label="Ask Agent">' + IC.spark + '</button>' +
              '<button type="button" class="rds-duo-edge-btn" data-action="open-qr" title="Pair Mac QR" aria-label="Pair Mac">' + IC.more + '</button>' +
            '</div>' +
          '</div>' +
          '<nav class="rds-duo-edge-tabs" role="tablist" aria-label="Reflex navigation">' +
            tabs.map(function (t) {
              const act = state.activeTab === t.id ? ' is-active' : '';
              const badge = t.badge > 0 ? '<span class="rds-duo-edge-badge ' + t.cls + '">' + t.badge + '</span>' : '';
              return '<button type="button" class="rds-duo-edge-btn' + act + '" data-action="select-tab" data-tab="' + t.id + '" title="' + t.title + '" aria-label="' + t.title + '">' +
                t.icon + badge +
              '</button>';
            }).join('') +
          '</nav>' +
        '</aside>'
      );
    }

    /* ----------------------------------------------------------------------
       Full App Shell Renderer (Adapts to Cover, Unfolded Dual-Pane, Pro)
       ---------------------------------------------------------------------- */
    function renderReflexAppHtml(mode) {
      const themeCls = getEffectiveAppTheme() === 'light' ? ' rds-app-theme-light' : '';
      const homeInd = '<button type="button" class="rds-home-indicator" data-action="hw-home" aria-label="Return to Home Screen"><i></i></button>';

      // Live Remote Mac takes full screen cleanly across every posture (Nimvo fullscreen look — no edge rail!)
      if (state.activeDesktop) {
        let remoteHtml = '';
        if (mode === 'duo-unfolded') remoteHtml = renderUnfoldedRemoteMacHtml(false);
        else if (mode === 'duo-cover') remoteHtml = renderCoverRemoteMacHtml();
        else if (mode === 'pro-landscape') remoteHtml = renderUnfoldedRemoteMacHtml(true);
        else remoteHtml = renderProPortraitRemoteMacHtml();
        return '<div class="rds-app-shell' + themeCls + '">' + remoteHtml + homeInd + '</div>';
      }

      // Unfolded 7.6" Authentic iPhone Duo Workspace: Left Agents Sidebar + Center Live Detail + Persistent Right Duo Edge Rail!
      if (mode === 'duo-unfolded') {
        let rightPane = '';
        if (state.activeTab === 'feed') rightPane = renderFeedTabHtml();
        else if (state.activeTab === 'desktops') rightPane = renderDesktopsTabHtml();
        else if (state.activeTab === 'profiles') rightPane = renderProfilesTabHtml();
        else if (state.activeTab === 'settings') rightPane = renderSettingsTabHtml();
        else rightPane = renderTerminalTabHtml(false);

        return (
          '<div class="rds-app-shell' + themeCls + '">' +
            '<div class="rds-duo-app-frame">' +
              '<div class="rds-duo-app-main">' +
                '<div class="rds-dual-body">' +
                  '<div class="rds-dual-left">' +
                    renderAgentsTabHtml(true) +
                  '</div>' +
                  '<div class="rds-dual-right">' + rightPane + '</div>' +
                '</div>' +
                homeInd +
              '</div>' +
              renderDuoEdgeRailHtml(true, false) +
            '</div>' +
            renderQrModalHtml() +
          '</div>'
        );
      }

      // Single-Pane Full App (5.4" Folded Duo Cover uses Persistent Right-Edge Rail; 6.9" iPhone 18 Pro Max uses Classic Top Bar + Bottom Capsule)
      let tabContent = '';
      if (state.terminalPushed) {
        tabContent = renderTerminalTabHtml(true);
      } else if (state.activeTab === 'feed') {
        tabContent = renderFeedTabHtml();
      } else if (state.activeTab === 'desktops') {
        tabContent = renderDesktopsTabHtml();
      } else if (state.activeTab === 'profiles') {
        tabContent = renderProfilesTabHtml();
      } else if (state.activeTab === 'settings') {
        tabContent = renderSettingsTabHtml();
      } else {
        tabContent = renderAgentsTabHtml(false);
      }

      const isFeedFullBleed = !state.terminalPushed && state.activeTab === 'feed';
      const isCinemaFeed = isFeedFullBleed && getEffectiveAppTheme() === 'dark';

      // 5.4" Folded Duo Cover: Authentic iOS 27 Duo persistent right-edge rail (NO top status bar, NO bottom tab bar!)
      if (mode === 'duo-cover') {
        return (
          '<div class="rds-app-shell' + themeCls + '"' + (isCinemaFeed ? ' style="background:#05060a"' : '') + '>' +
            '<div class="rds-duo-app-frame">' +
              '<div class="rds-duo-app-main is-cover-pane' + (isFeedFullBleed ? ' is-feed-pane' : '') + (isCinemaFeed ? ' is-cinema-pane' : '') + '">' +
                '<div class="rds-app-body">' + tabContent + '</div>' +
                homeInd +
              '</div>' +
              renderDuoEdgeRailHtml(false, isCinemaFeed) +
            '</div>' +
            renderQrModalHtml() +
          '</div>'
        );
      }

      // 6.3" iPhone 18 Pro (Portrait & Landscape): Dynamic Island + Top Status Bar + Bottom 5-Tab Liquid Glass Capsule
      const isPro = mode === 'pro-portrait' || mode === 'pro-landscape';
      return (
        '<div class="rds-app-shell' + themeCls + '"' + (isCinemaFeed ? ' style="background:#05060a"' : '') + '>' +
          (isPro ? '<div class="rds-dynamic-island" aria-hidden="true"><i class="rds-island-lens"></i><i class="rds-island-dot' + (state.micLive ? ' is-orange' : '') + '"></i></div>' : '') +
          '<div class="rds-ios-status' + (isPro ? ' is-pro-bar' : '') + (isCinemaFeed ? ' is-on-dark' : '') + '"><span>9:41</span>' + renderIosStatusIcons({ fiveG: isPro }) + '</div>' +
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
    let prewarmTimer = null;
    function scheduleFoldPrewarm() {
      if (prewarmTimer) { clearTimeout(prewarmTimer); prewarmTimer = null; }
      if (state.device !== 'duo') return;
      prewarmTimer = setTimeout(function () {
        prewarmTimer = null;
        if (state.device !== 'duo') return;
        const run = function () {
          if (state.device === 'duo') syncFoldHalfSnapshots(false);
        };
        if (typeof global.requestIdleCallback === 'function') {
          global.requestIdleCallback(run, { timeout: 600 });
        } else {
          run();
        }
      }, 180);
    }

    function renderAll(skipThreeModeSync) {
      state.renderRev = (state.renderRev || 0) + 1;
      const mode = getActiveMode();
      renderTopBar();
      renderHardwareRail();
      if (!skipThreeModeSync) {
        stage3d.setMode(mode, false);
      }

      if (mode === 'duo-clamshell') {
        screenEls.clamTop.querySelector('[data-screen-content]').innerHTML = renderClamshellTopHtml();
        screenEls.clamBottom.querySelector('[data-screen-content]').innerHTML = renderClamshellBottomHtml();
        const ctSoft = screenEls.clamTop.querySelector('[data-fold-blur-soft]');
        if (ctSoft) ctSoft.innerHTML = renderClamshellTopHtml();
      } else {
        const host = getActiveScreenEl().querySelector('[data-screen-content]');
        if (state.appOpen) {
          host.innerHTML = renderReflexAppHtml(mode);
        } else {
          host.innerHTML = renderHomeHtml(mode);
        }
        host.dataset.syncRev = String(state.renderRev);
      }

      renderToastOnly();
      bindDynamicSurfaceEvents();
      stage3d.wake && stage3d.wake();
      scheduleFoldPrewarm();
    }

    /* ----------------------------------------------------------------------
       Faithful iOS Matched-Geometry Spring Open / Close Animation (0.0px Drift!)
       Pure DOM layout geometry (offsetLeft/offsetTop) is 100% invariant to
       CSS scale(0.91) on .rds-spring-home.is-receded AND Three.js 3D perspective!
       ---------------------------------------------------------------------- */
    function measureLocalRect(el, containerEl) {
      if (!el || !containerEl) {
        return { x: 220, y: 215, w: 54, h: 54 };
      }
      let x = 0;
      let y = 0;
      let cur = el;
      let reached = false;
      while (cur && cur !== containerEl) {
        x += cur.offsetLeft || 0;
        y += cur.offsetTop || 0;
        cur = cur.offsetParent;
        if (cur === containerEl) {
          reached = true;
          break;
        }
      }
      if (reached) {
        return {
          x: x,
          y: y,
          w: el.offsetWidth || 54,
          h: el.offsetHeight || 54
        };
      }
      // Fallback: compute absolute offset deltas (still 100% transform-invariant!)
      let ex = 0;
      let ey = 0;
      let a = el;
      while (a) { ex += a.offsetLeft || 0; ey += a.offsetTop || 0; a = a.offsetParent; }
      let cx = 0;
      let cy = 0;
      let b = containerEl;
      while (b) { cx += b.offsetLeft || 0; cy += b.offsetTop || 0; b = b.offsetParent; }
      return {
        x: ex - cx,
        y: ey - cy,
        w: el.offsetWidth || 54,
        h: el.offsetHeight || 54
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
        '<div class="rds-spring-app" data-spring-app style="left:' + rect.x.toFixed(2) + 'px;top:' + rect.y.toFixed(2) + 'px;width:' + rect.w.toFixed(2) + 'px;height:' + rect.h.toFixed(2) + 'px;border-radius:14px">' +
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
      // Transform-invariant layout rect — exact 0.00px match even while homeLayer is scaled(0.91)!
      const rect = targetIcon ? measureLocalRect(targetIcon, host) : { x: 220, y: 215, w: 54, h: 54 };

      state.lastCloseMetrics = {
        targetRect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h, cx: rect.x + rect.w / 2, cy: rect.y + rect.h / 2 },
        iconRect: null
      };

      void appLayer.offsetWidth;

      requestAnimationFrame(function () {
        appLayer.style.transition = 'left 410ms var(--rds-spring), top 410ms var(--rds-spring), width 410ms var(--rds-spring), height 410ms var(--rds-spring), border-radius 410ms var(--rds-spring), opacity 140ms ease 270ms';
        homeLayer.classList.remove('is-receded');
        appLayer.style.left = rect.x.toFixed(2) + 'px';
        appLayer.style.top = rect.y.toFixed(2) + 'px';
        appLayer.style.width = rect.w.toFixed(2) + 'px';
        appLayer.style.height = rect.h.toFixed(2) + 'px';
        appLayer.style.borderRadius = '14px';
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
        // Record settled Home Reflex icon layout rect to verify 0.00px drift!
        const settledIcon = host.querySelector('[data-reflex-icon]');
        if (settledIcon && state.lastCloseMetrics) {
          const ir = measureLocalRect(settledIcon, host);
          state.lastCloseMetrics.iconRect = { x: ir.x, y: ir.y, w: ir.w, h: ir.h, cx: ir.x + ir.w / 2, cy: ir.y + ir.h / 2 };
          state.lastCloseMetrics.deltaX = Math.abs(state.lastCloseMetrics.targetRect.cx - ir.x - ir.w / 2);
          state.lastCloseMetrics.deltaY = Math.abs(state.lastCloseMetrics.targetRect.cy - ir.y - ir.h / 2);
        }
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

      const editingCode = (getActiveMode() === 'duo-clamshell' && state.clamFocus === 'editor') ||
        (getActiveMode() === 'duo-cover' && Boolean(state.activeDesktop) && state.coverRemoteKbd);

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

      // 6. Controlled Input Sync (Agents Search + Ask bar + Feed Reply bar)
      queryAllScreens('[data-input="agent-search"]').forEach(function (inp) {
        if (inp.dataset.rdsBound === '1') return;
        inp.dataset.rdsBound = '1';
        inp.addEventListener('input', function () {
          state.agentSearch = inp.value;
          state.armedCloseAgent = null;
          state.renderRev = (state.renderRev || 0) + 1;
          const pane = inp.closest('.rds-agents-pane');
          if (pane) {
            const agents = getAgentsList();
            const filtered = getFilteredAgents(agents);
            const hasQ = Boolean((state.agentSearch || '').trim());
            const host = pane.querySelector('[data-agents-list-host]');
            if (host) host.innerHTML = renderAgentsGroupHtml(agents, filtered);
            const needsHost = pane.querySelector('[data-agents-needs-host]');
            if (needsHost) {
              needsHost.hidden = hasQ || Boolean(state.agentHarness) || (state.agentFilter !== 'all' && state.agentFilter !== 'asking');
            }
            const cnt = pane.querySelector('[data-search-count]');
            if (cnt) {
              cnt.hidden = !hasQ;
              cnt.textContent = filtered.length + '/' + agents.length;
            }
            const clr = pane.querySelector('[data-action="clear-agent-search"]');
            if (clr) clr.hidden = !hasQ;
          }
          scheduleFoldPrewarm();
        });
      });
      queryAllScreens('[data-agent-filters]').forEach(function (strip) {
        if (strip.dataset.rdsBound === '1') return;
        strip.dataset.rdsBound = '1';
        strip.addEventListener('wheel', function (e) {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            strip.scrollLeft += e.deltaY;
            e.preventDefault();
          }
        }, { passive: false });
      });
      queryAllScreens('[data-input="ask"]').forEach(function (inp) {
        if (inp.dataset.rdsBound === '1') return;
        inp.dataset.rdsBound = '1';
        inp.addEventListener('input', function () {
          state.askDraft = inp.value;
          const form = inp.closest('[data-form="ask-agent"]');
          const orb = form && form.querySelector('.rds-ask-send-orb');
          if (orb) orb.classList.toggle('is-ready', Boolean((state.askDraft || '').trim()));
        });
      });
      queryAllScreens('[data-input="feed-reply"]').forEach(function (inp) {
        if (inp.dataset.rdsBound === '1') return;
        inp.dataset.rdsBound = '1';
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
        const totalSlides = (post.slides && post.slides.length) || 1;
        const curSlideNum = Math.min(totalSlides, state.feedSlideIdx + 1);
        post.comments.push({
          who: 'You',
          isAuthor: false,
          time: 'now',
          slideRef: curSlideNum + '/' + totalSlides,
          text: text
        });
        const log = state.terminalLog[post.authorId] || state.terminalLog.agy;
        log.push({ cls: 'rds-tl-green', text: '↩ Feed reply pushed mid-turn: "' + text + '"' });
        state.feedReplyDraft = '';
        state.feedPushedBanner = 'Pushed mid-turn to ' + post.author + ' ✓';
        renderAll(true);
      }
    });

    // Live 0° — 180° Hinge Angle Scrubber in Side Hardware Rail (updates flat & cover without dropping drag!)
    root.addEventListener('input', function (e) {
      const slider = e.target.closest('[data-action="scrub-hinge"]');
      if (!slider) return;
      yieldTour();
      const deg = Number(slider.value) || 0;
      const prevPosture = state.duoPosture;
      state.device = 'duo';
      state.duoPosture = deg >= 90 ? 'duo-unfolded' : 'duo-cover';
      state.liveAngleDeg = deg;
      const angleEl = elHwRail.querySelector('[data-hw-angle]');
      if (angleEl) angleEl.textContent = deg + '°';
      syncFoldHalfSnapshots();
      stage3d.setHingeAngle(deg, true);
      if (prevPosture !== state.duoPosture || deg <= 2 || deg >= 177) {
        renderTopBar();
        if (elStageHost) elStageHost.setAttribute('data-mode', getActiveMode());
        elHwRail.querySelectorAll('[data-action="set-posture"]').forEach(function (btn) {
          const p = btn.getAttribute('data-posture');
          if (!btn.classList.contains('is-primary')) {
            btn.classList.toggle('is-active', p === state.duoPosture);
          }
        });
      }
    });

    root.addEventListener('change', function (e) {
      const slider = e.target.closest('[data-action="scrub-hinge"]');
      if (!slider) return;
      syncFoldHalfSnapshots();
      renderTopBar();
      renderHardwareRail();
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
      if (!actEl) {
        if (state.armedCloseAgent) {
          state.armedCloseAgent = null;
          renderAll(true);
        }
        return;
      }
      const act = actEl.getAttribute('data-action');
      if (act !== 'close-agent' && state.armedCloseAgent) {
        state.armedCloseAgent = null;
      }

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
          // Clean 360° mobile presets: Front Hero -> 3/4 Right -> Side USB-C Edge -> Rear Camera Plateau!
          const presets = isClamMode
            ? [null, [38, 60], [88, 76], [156, 66]]
            : [null, [32, 84], [86, 86], [176, 84]];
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
            state.activeTab = 'agents';
          } else {
            state.activeTab = 'agents';
          }
          renderAll(true);
          break;
        }
        case 'switch-term-agent':
          state.activeAgent = actEl.getAttribute('data-agent');
          renderAll(true);
          break;
        case 'filter-agents': {
          const f = actEl.getAttribute('data-filter');
          if (f === 'all') {
            state.agentFilter = 'all';
            state.agentHarness = '';
          } else {
            state.agentFilter = (state.agentFilter === f) ? 'all' : f;
          }
          renderAll(true);
          break;
        }
        case 'filter-harness': {
          const h = actEl.getAttribute('data-harness') || '';
          state.agentHarness = (state.agentHarness === h) ? '' : h;
          renderAll(true);
          break;
        }
        case 'clear-agent-search': {
          state.agentSearch = '';
          renderAll(true);
          const inp = getActiveScreenEl().querySelector('[data-input="agent-search"]');
          if (inp) inp.focus();
          break;
        }
        case 'close-agent': {
          const aid = actEl.getAttribute('data-agent');
          if (!aid) break;
          if (state.armedCloseAgent === aid) {
            state.closedAgents[aid] = true;
            state.armedCloseAgent = null;
            const remaining = getAgentsList();
            if (state.activeAgent === aid && remaining.length) {
              state.activeAgent = remaining[0].id;
            }
            showToast('Closed session · tap Restore anytime');
          } else {
            state.armedCloseAgent = aid;
          }
          renderAll(true);
          break;
        }
        case 'new-or-restore-agents': {
          if (Object.keys(state.closedAgents).length > 0) {
            state.closedAgents = {};
            state.armedCloseAgent = null;
            showToast('Restored all simulated agents');
            renderAll(true);
          } else {
            const inp = getActiveScreenEl().querySelector('[data-input="ask"]');
            if (inp) inp.focus();
            showToast('Type a prompt below to launch a new agent');
          }
          break;
        }
        case 'insert-ask-mention': {
          const mentions = ['@workbench ', '@mac-studio ', '@claude '];
          const curDraft = state.askDraft || '';
          let nextMention = mentions[0];
          for (let mi = 0; mi < mentions.length; mi++) {
            if (curDraft.indexOf(mentions[mi].trim()) === 0) {
              nextMention = mentions[(mi + 1) % mentions.length];
              state.askDraft = nextMention + curDraft.slice(mentions[mi].length).trimStart();
              break;
            }
            if (mi === mentions.length - 1) {
              state.askDraft = nextMention + curDraft;
            }
          }
          renderAll(true);
          const inp = getActiveScreenEl().querySelector('[data-input="ask"]');
          if (inp) {
            inp.focus();
            inp.setSelectionRange && inp.setSelectionRange(inp.value.length, inp.value.length);
          }
          break;
        }
        case 'focus-ask': {
          if (getActiveMode() === 'duo-cover' && (state.activeTab !== 'agents' || state.terminalPushed)) {
            pushHistorySnapshot();
            state.activeTab = 'agents';
            state.terminalPushed = false;
            renderAll(true);
          }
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
          state.feedSlideIdx = 0;
          state.feedCommentsOpen = false;
          state.feedPushedBanner = '';
          renderAll(true);
          break;
        }
        case 'feed-goto':
          state.feedIdx = Number(actEl.getAttribute('data-idx')) || 0;
          state.feedSlideIdx = 0;
          state.feedCommentsOpen = false;
          state.feedPushedBanner = '';
          renderAll(true);
          break;
        case 'feed-slide-step': {
          const d = Number(actEl.getAttribute('data-delta')) || 1;
          const post = state.feedPosts[state.feedIdx];
          const count = (post && post.slides && post.slides.length) || 1;
          if (state.feedSlideIdx + d < 0) {
            if (state.feedIdx > 0) {
              state.feedIdx -= 1;
              const prevSlides = state.feedPosts[state.feedIdx].slides || [];
              state.feedSlideIdx = Math.max(0, prevSlides.length - 1);
            } else {
              state.feedSlideIdx = 0;
            }
          } else if (state.feedSlideIdx + d >= count) {
            if (state.feedIdx < state.feedPosts.length - 1) {
              state.feedIdx += 1;
              state.feedSlideIdx = 0;
            } else {
              state.feedSlideIdx = 0;
            }
          } else {
            state.feedSlideIdx += d;
          }
          renderAll(true);
          break;
        }
        case 'feed-slide-goto': {
          const sIdx = Number(actEl.getAttribute('data-slide-idx')) || 0;
          const post = state.feedPosts[state.feedIdx];
          const count = (post && post.slides && post.slides.length) || 1;
          state.feedSlideIdx = Math.max(0, Math.min(count - 1, sIdx));
          renderAll(true);
          break;
        }
        case 'feed-toggle-comments':
          state.feedCommentsOpen = !state.feedCommentsOpen;
          if (state.feedCommentsOpen) state.feedHudHidden = false;
          renderAll(true);
          break;
        case 'feed-toggle-hud':
          state.feedHudHidden = !state.feedHudHidden;
          if (state.feedHudHidden) state.feedCommentsOpen = false;
          renderAll(true);
          break;
        case 'feed-toggle-pause':
          state.feedPaused = !state.feedPaused;
          renderAll(true);
          break;
        case 'feed-toggle-like': {
          const post = state.feedPosts[state.feedIdx];
          if (post) {
            post.liked = !post.liked;
            post.likes += post.liked ? 1 : -1;
            showToast(post.liked ? ('Approved ' + post.author) : 'Removed approval');
            renderAll(true);
          }
          break;
        }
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
        case 'toggle-cover-remote-kbd':
          state.coverRemoteKbd = !state.coverRemoteKbd;
          renderAll(true);
          break;
        case 'toggle-pro-remote-kbd':
          state.proRemoteKbd = !state.proRemoteKbd;
          renderAll(true);
          break;
        case 'toggle-app-theme': {
          const order = ['system', 'light', 'dark'];
          state.appTheme = order[(order.indexOf(state.appTheme) + 1) % order.length];
          showToast('App Theme: ' + (state.appTheme === 'system' ? 'System' : (state.appTheme === 'light' ? 'Light' : 'Dark')));
          renderAll(true);
          break;
        }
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
        case 'close-qr-backdrop':
          if (e.target === actEl) {
            state.showQrModal = false;
            renderAll(true);
          }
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
        (state.appOpen && ((mode === 'duo-unfolded' && state.activeTab === 'agents') || state.terminalPushed || state.remoteKbdOpen || state.coverRemoteKbd || state.proRemoteKbd));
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

    // Live OS/browser system theme sync when App Theme is set to 'system'
    const themeMql = global.matchMedia ? global.matchMedia('(prefers-color-scheme: light)') : null;
    const onSystemThemeChange = function () {
      if (state.appTheme === 'system') renderAll(true);
    };
    if (themeMql && themeMql.addEventListener) {
      themeMql.addEventListener('change', onSystemThemeChange);
    }

    // Initial render
    renderAll(false);
    if (opts.autoTour && !prefersReduced) {
      playTour();
    }

    const api = {
      setDevice: setDevice,
      setPosture: setDuoPosture,
      setHingeAngle: function (deg, instant) {
        state.device = 'duo';
        state.duoPosture = deg >= 90 ? 'duo-unfolded' : 'duo-cover';
        state.liveAngleDeg = Math.round(deg);
        syncFoldHalfSnapshots();
        stage3d.setHingeAngle(deg, instant !== false);
        renderTopBar();
        renderHardwareRail();
      },
      openApp: function () { launchReflexWithSpring(null); },
      goHome: function () { closeReflexToHomeWithSpring(); },
      goBack: handleBack,
      selectTab: function (tab) {
        state.appOpen = true;
        state.activeDesktop = null;
        state.feedCommentsOpen = false;
        state.feedHudHidden = false;
        if (tab === 'terminal') {
          state.activeTab = 'agents';
          state.terminalPushed = getActiveMode() !== 'duo-unfolded';
        } else {
          state.terminalPushed = false;
          state.activeTab = tab;
        }
        renderAll(true);
      },
      toggleFeedComments: function (open) {
        state.feedCommentsOpen = typeof open === 'boolean' ? open : !state.feedCommentsOpen;
        if (state.feedCommentsOpen) state.feedHudHidden = false;
        renderAll(true);
      },
      toggleFeedHud: function (hidden) {
        state.feedHudHidden = typeof hidden === 'boolean' ? hidden : !state.feedHudHidden;
        if (state.feedHudHidden) state.feedCommentsOpen = false;
        renderAll(true);
      },
      stepFeedSlide: function (delta) {
        const post = state.feedPosts[state.feedIdx];
        const count = (post && post.slides && post.slides.length) || 1;
        state.feedSlideIdx = (state.feedSlideIdx + (delta || 1) + count) % count;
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
      setTheme: function (theme) {
        if (theme === 'system' || theme === 'light' || theme === 'dark') {
          state.appTheme = theme;
          renderAll(true);
        }
      },
      filterAgents: function (filter) {
        state.agentFilter = filter || 'all';
        if (state.agentFilter === 'all') state.agentHarness = '';
        renderAll(true);
      },
      filterHarness: function (harness) {
        state.agentHarness = harness || '';
        renderAll(true);
      },
      setAgentSearch: function (q) {
        state.agentSearch = String(q || '');
        renderAll(true);
      },
      orbitTo: function (az, pol, smooth, opts) { stage3d.orbitTo(az, pol, Boolean(smooth), opts); },
      resetOrbit: function () { stage3d.resetOrbit(); },
      getThreeDebug: function () { return stage3d.getDebug(); },
      getLastCloseMetrics: function () { return state.lastCloseMetrics; },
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
          feedIdx: state.feedIdx,
          feedSlideIdx: state.feedSlideIdx,
          feedCommentsOpen: state.feedCommentsOpen,
          feedHudHidden: state.feedHudHidden,
          three: stage3d.getState()
        };
      },
      destroy: function () {
        clearTourTimers();
        if (ro) ro.disconnect();
        global.removeEventListener('resize', onResize);
        if (themeMql && themeMql.removeEventListener) {
          themeMql.removeEventListener('change', onSystemThemeChange);
        }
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
