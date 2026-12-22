/* ==========================================================================
   Reflex Interactive iPhone Duo & iPhone 18 Pro Hardware/OS Web Simulation
   Zero-dependency, 60fps Meniscus × Nimvo faithful simulation.
   Exposes window.mountReflexDuoSim(el, opts) and auto-mounts on
   [data-reflex-duo-sim] or #reflex-duo-sim.
   ========================================================================== */
(function (global) {
  'use strict';

  const STAGES = {
    duo: [
      { id: 'duo-home', num: '1', label: 'Cover Home → Open', posture: 'duo-cover', badge: '5.4″ Folded Cover · iOS 27' },
      { id: 'duo-workspace', num: '2', label: 'Unfold · Agents & Terminal', posture: 'duo-unfolded', badge: '7.6″ Unfolded Flat · Dual-Pane' },
      { id: 'duo-remote', num: '3', label: 'Remote Mac + Hotbar', posture: 'duo-unfolded', badge: '7.6″ Unfolded Flat · Mac Studio' },
      { id: 'duo-clamshell', num: '4', label: '90° Clamshell KeyDeck', posture: 'duo-clamshell', badge: '90° Clamshell Hinge · Mini-MacBook' },
      { id: 'duo-cover-pad', num: '5', label: 'Folded Cover Trackpad', posture: 'duo-cover', badge: '5.4″ Folded Cover · Scroll Wheel' }
    ],
    pro: [
      { id: 'pro-home', num: '1', label: 'Home → Open Reflex', posture: 'pro-slab', badge: '6.3″ iPhone 18 Pro · iOS 27' },
      { id: 'pro-agents', num: '2', label: 'Agents & Peek Card', posture: 'pro-slab', badge: '6.3″ Portrait · Meniscus Agents' },
      { id: 'pro-terminal', num: '3', label: 'Terminal + KeyDeck', posture: 'pro-slab', badge: '6.3″ Portrait · 5-Row KeyDeck' },
      { id: 'pro-dictation', num: '4', label: 'Live Dictation', posture: 'pro-slab', badge: '6.3″ Portrait · On-Device Speech' },
      { id: 'pro-remote', num: '5', label: 'Remote Mac', posture: 'pro-slab', badge: '6.3″ Portrait · Mac Studio' }
    ]
  };

  const POSTURE_DIMS = {
    'duo-cover': { w: 396, h: 616 },
    'duo-unfolded': { w: 812, h: 588 },
    'duo-clamshell': { w: 664, h: 660 },
    'pro-slab': { w: 368, h: 668 }
  };

  const DICTATION_PHRASES = {
    English: [
      'change the background in the home screen.',
      'add haptic ticks every 0.1x on the zoom ruler.',
      'run the Xcode 26 Simulator matrix on Mac Studio.'
    ],
    Español: [
      'cambia el fondo en la pantalla de inicio.',
      'ejecuta las pruebas del simulador en Mac Studio.'
    ],
    日本語: [
      'ホーム画面の背景グラデーションを更新して。',
      'Mac Studioでシミュレータテストを実行して。'
    ]
  };

  /* ------------------------------------------------------------------------
     Crisp Inline SVG Icon Library (SF Symbols / Nimvo Outline Fidelity)
     ------------------------------------------------------------------------ */
  const IC = {
    apple: '<svg width="11" height="13" viewBox="0 0 16 18" fill="currentColor" aria-hidden="true"><path d="M13.3 9.6c0-2.2 1.8-3.3 1.9-3.4-1-1.5-2.6-1.7-3.2-1.7-1.3-.1-2.6.8-3.3.8-.7 0-1.7-.8-2.8-.8C4.4 4.5 3 5.4 2.2 6.8.7 9.5 1.8 13.4 3.3 15.5c.7 1 1.5 2.2 2.6 2.1 1-.1 1.4-.7 2.7-.7 1.2 0 1.6.7 2.7.6 1.1 0 1.8-1 2.5-2.1.8-1.2 1.1-2.3 1.1-2.4 0 0-2.1-.8-2.1-3.4zM11.2 3.2c.6-.7 1-1.7.9-2.7-.9 0-1.9.6-2.5 1.3-.6.6-1 1.6-.9 2.6 1 .1 1.9-.5 2.5-1.2z"/></svg>',
    duo: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><line x1="12" y1="4" x2="12" y2="20"/></svg>',
    pro: '<svg width="14" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="3"/><line x1="10" y1="5.5" x2="14" y2="5.5"/></svg>',
    gear: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    display: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M8 20h8M12 16.5V20"/></svg>',
    split: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><line x1="12" y1="4" x2="12" y2="20"/></svg>',
    term: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 8 10 12 5 16"/><line x1="12" y1="16" x2="19" y2="16"/></svg>',
    audio: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5.5a9.5 9.5 0 0 1 0 13"/></svg>',
    clip: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
    moon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    touch: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-5.9-2.5L3.3 16a2 2 0 0 1 2.7-2.9l2 1.6"/></svg>',
    ret: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/></svg>',
    del: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><line x1="18" y1="9" x2="12" y2="15"/><line x1="12" y1="9" x2="18" y2="15"/></svg>',
    expose: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/></svg>',
    search: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    cam: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="14" height="12" rx="2.5"/><path d="M16.5 10.2 21.5 7v10l-5-3.2"/></svg>',
    spark: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9L12 3z"/></svg>',
    mic: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5 10.5a7 7 0 0 0 14 0"/><line x1="12" y1="17.5" x2="12" y2="21.5"/><line x1="8.5" y1="21.5" x2="15.5" y2="21.5"/></svg>',
    kbd: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M6.5 9.5h.01M10 9.5h.01M13.5 9.5h.01M17 9.5h.01M7.5 13h9"/></svg>',
    pad: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><line x1="3" y1="15.5" x2="21" y2="15.5"/><line x1="12" y1="15.5" x2="12" y2="20"/></svg>',
    lock: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    close: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    globe: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18"/></svg>',
    sunLo: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3.5"/><path d="M12 4v2M12 18v2M4 12h2M18 12h2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M17.7 6.3l-1.4 1.4M7.7 16.3l-1.4 1.4"/></svg>',
    sunHi: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/></svg>',
    prev: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M11 19V5l-9 7 9 7zm11 0V5l-9 7 9 7z"/></svg>',
    playPause: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M3 5v14l9-7-9-7zm11 0h3v14h-3V5zm5 0h3v14h-3V5z"/></svg>',
    next: '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M2 19V5l9 7-9 7zm11 0V5l9 7-9 7z"/></svg>',
    mute: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
    volLo: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6"/></svg>',
    volHi: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5.5a9.5 9.5 0 0 1 0 13"/></svg>',
    feed: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="4" y="4" width="16" height="16" rx="3"/><polygon points="10 8.5 16 12 10 15.5 10 8.5" fill="currentColor" stroke="none"/></svg>',
    agents: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9h4M7 13h10M7 16.5h6"/></svg>',
    hammer: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.1-3.1a5 5 0 0 1-6.9 6.9l-6.6 6.6a2.1 2.1 0 1 1-3-3l6.6-6.6a5 5 0 0 1 6.9-6.9l-3.1 3.1z"/></svg>',
    safari: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5" fill="currentColor" stroke="none"/></svg>',
    more: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
    chevDown: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="6 9 12 15 18 9"/></svg>',
    chevLeft: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="15 18 9 12 15 6"/></svg>',
    macCursor: '<svg viewBox="0 0 20 24" width="20" height="24"><path d="M3 2 L3 19.5 L7.6 15.2 L10.8 21.8 L13.4 20.5 L10.3 14.1 L16.5 14.1 Z" fill="#101218" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    reflexLogo: '<svg width="32" height="32" viewBox="0 0 40 40" fill="none"><rect x="4" y="6" width="32" height="28" rx="9" fill="url(#rdsG)" stroke="rgba(255,255,255,0.34)" stroke-width="1.2"/><circle cx="15" cy="19.5" r="3.4" fill="#7FB1FF"/><circle cx="25" cy="19.5" r="3.4" fill="#7FB1FF"/><path d="M15 26.5c2.2 1.8 7.8 1.8 10 0" stroke="#DCE8FF" stroke-width="2" stroke-linecap="round"/><defs><linearGradient id="rdsG" x1="4" y1="6" x2="36" y2="34" gradientUnits="userSpaceOnUse"><stop stop-color="#27365B"/><stop offset="1" stop-color="#111624"/></linearGradient></defs></svg>',
    mountains: '<svg viewBox="0 0 800 560" preserveAspectRatio="none"><defs><linearGradient id="rdsM1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2b3158" stop-opacity="0.55"/><stop offset="100%" stop-color="#0f1426" stop-opacity="0.92"/></linearGradient><linearGradient id="rdsM2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1e2444" stop-opacity="0.72"/><stop offset="100%" stop-color="#0b0e1c" stop-opacity="0.96"/></linearGradient></defs><path d="M0 320 Q120 250 240 285 T510 235 T800 275 L800 560 L0 560 Z" fill="url(#rdsM1)"/><path d="M0 385 Q170 315 330 355 T640 310 T800 345 L800 560 L0 560 Z" fill="url(#rdsM2)"/><ellipse cx="220" cy="245" rx="220" ry="38" fill="rgba(255,190,145,0.14)"/><ellipse cx="590" cy="275" rx="260" ry="32" fill="rgba(145,168,255,0.12)"/></svg>'
  };

  /* iPhone Duo Circular Battery + Wi-Fi + 5 Signal Dots Ring (exact 06 & 07) */
  function statusRingSvg(cls, greenCharge) {
    const stroke = greenCharge ? '#40d187' : 'rgba(255,255,255,0.86)';
    return (
      '<svg class="' + cls + '" viewBox="0 0 40 40" fill="none" aria-hidden="true">' +
      '<path d="M 9.4 29.8 A 15 15 0 1 1 30.6 29.8" stroke="rgba(255,255,255,0.2)" stroke-width="2.6" stroke-linecap="round"/>' +
      '<path d="M 9.4 29.8 A 15 15 0 1 1 31.8 26.5" stroke="' + stroke + '" stroke-width="2.6" stroke-linecap="round"/>' +
      (greenCharge ? '<path d="M21 4.2 L17.6 9.8 H20.2 L19.1 13.8 L22.8 8.2 H20.2 Z" fill="#40d187"/>' : '') +
      '<path d="M14.2 19.6a8.2 8.2 0 0 1 11.6 0" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/>' +
      '<path d="M16.7 22.3a4.6 4.6 0 0 1 6.6 0" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/>' +
      '<circle cx="20" cy="25" r="1.4" fill="#fff"/>' +
      '<circle cx="13.2" cy="33.5" r="1.45" fill="#fff"/>' +
      '<circle cx="16.5" cy="35.1" r="1.45" fill="#fff"/>' +
      '<circle cx="20" cy="35.6" r="1.45" fill="#fff"/>' +
      '<circle cx="23.5" cy="35.1" r="1.45" fill="#fff"/>' +
      '<circle cx="26.8" cy="33.5" r="1.45" fill="rgba(255,255,255,0.45)"/>' +
      '</svg>'
    );
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ------------------------------------------------------------------------
     KeyDeck Layouts (Exact Nimvo × Meniscus Spec — 6-Row & 5-Row)
     ------------------------------------------------------------------------ */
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
      { id: ' ', w: 'U.S.', u: 3.45, mod: true },
      { id: 'Enter', w: 'return', u: 1.85, mod: true }
    ]
  ];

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
      stage: 'duo-home',
      autoTour: true
    }, options || {});

    const prefersReduced = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);

    const state = {
      device: opts.device === 'pro' ? 'pro' : 'duo',
      stage: opts.stage || (opts.device === 'pro' ? 'pro-home' : 'duo-home'),
      lastPosture: null,
      tourRunning: false,
      tourUserYielded: false,
      tourTimers: [],

      // Shared live workspace state
      peekStatus: 'pending', // 'pending' | 'running' | 'done' | 'rejected'
      agentFilter: 'all',
      activeAgent: 'claude',
      terminalLog: {
        claude: [
          { cls: 'rds-tl-prompt', text: 'reflex@Mac-Studio ~/VCS/reflex (main) $ claude --profile tom' },
          { cls: 'rds-tl-amber', text: '✳ Claude Code v1.2 · Connected to Reflex Meniscus Bridge' },
          { cls: 'rds-tl-green', text: '✓ Extracted ReflexShared (.macOS(.v26), .iOS(.v26))' },
          { cls: 'rds-tl-green', text: '✓ KeyDeck 5-row portrait + 6-row LED clamshell ready' },
          { cls: 'rds-tl-blue', text: '● Streaming virtual display 1280×800 @2x (8 ms LAN)' }
        ],
        codex: [
          { cls: 'rds-tl-prompt', text: 'reflex@Mac-Studio ~/VCS/reflex $ codex --profile work' },
          { cls: 'rds-tl-amber', text: '⏳ Waiting for permission: xcodebuild test -scheme ReflexiOS' }
        ],
        agy: [
          { cls: 'rds-tl-prompt', text: 'reflex@Mac-Studio ~/VCS/reflex $ agy --profile mono' },
          { cls: 'rds-tl-blue', text: '● Tuning voxl 250ms hinge fold debounce curve…' },
          { cls: 'rds-tl-green', text: '✓ Zero frame drops across Cover → Clamshell → Flat' }
        ],
        pi: [
          { cls: 'rds-tl-prompt', text: 'reflex@Mac-Studio ~/VCS/reflex $ pi export uniffi' },
          { cls: 'rds-tl-green', text: '✓ Exported ReflexClientFFI Swift & Kotlin bindings (0 warnings)' }
        ]
      },
      terminalDraft: '',

      // Remote Mac state
      activeMacWin: 'ghostty', // 'ghostty' | 'vscode'
      remoteZoom: 1.0,
      zoomBarOpen: false,
      micLive: false,
      touchMode: false,
      remoteKbdOpen: false,
      remotePeekOpen: false,
      telemetryOpen: false,
      exposeActive: false,
      spotlightOpen: false,
      displayPresetIdx: 0,
      macCursor: { x: 46, y: 54 }, // % coordinates

      // Clamshell state
      clamApp: 'vscode', // 'claude' | 'ghostty' | 'vscode' | 'xcode' | 'safari'
      clamPadMode: false,
      clamScroll: 0,
      editorTitle: 'Duo Remote',
      editorExtraLine: '',
      fnActive: false,
      shiftActive: false,
      capsActive: false,
      modActive: { Control: false, Alt: false, Meta: false },
      lastLitKey: null,

      // Folded Cover Trackpad state
      coverScroll: 0, // 0..160 px
      dragLock: false,
      coverCursor: { x: 54, y: 52 },

      // iPhone 18 Pro Dictation & Remote state
      dictLang: 'English',
      dictIdx: 0,
      dictListening: true,
      dictCommittedText: '',
      proRemoteKbd: false,

      // Transient feedback
      toast: '',
      toastTimer: null,
      launching: false
    };

    const DISPLAY_PRESETS = [
      'Balanced 1280×800 @2×',
      'More space 1440×900 @2×',
      'Solo Virtual Display (Mac screens dark)'
    ];

    // Build root skeleton once
    container.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'rds-root';
    root.tabIndex = 0;
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Interactive Reflex iPhone Duo and iPhone 18 Pro simulator');

    root.innerHTML =
      '<div class="rds-controls">' +
        '<div class="rds-controls-top">' +
          '<div class="rds-segmented" role="tablist" aria-label="Device model">' +
            '<button type="button" class="rds-seg-btn" data-device="duo" role="tab">' + IC.duo + '<span>iPhone Duo</span><span class="rds-seg-badge">Flagship</span></button>' +
            '<button type="button" class="rds-seg-btn" data-device="pro" role="tab">' + IC.pro + '<span>iPhone 18 Pro</span></button>' +
          '</div>' +
          '<button type="button" class="rds-tour-btn" data-action="toggle-tour"><i class="rds-tour-dot" aria-hidden="true"></i><span data-tour-label>Auto-tour</span></button>' +
          '<div class="rds-posture-pill" data-posture-label></div>' +
        '</div>' +
        '<div class="rds-stages" data-stage-bar role="tablist" aria-label="Simulation stage"></div>' +
      '</div>' +
      '<div class="rds-arena">' +
        '<div class="rds-scaler" data-scaler>' +
          '<div class="rds-scale-inner" data-scale-inner>' +
            '<div class="rds-device" data-device-frame data-posture="duo-cover">' +
              '<div class="rds-hinge-spine" aria-hidden="true"></div>' +
              '<div class="rds-seam-top" aria-hidden="true"></div>' +
              '<div class="rds-seam-bottom" aria-hidden="true"></div>' +
              '<div class="rds-hw-btn rds-hw-btn-vol1" aria-hidden="true"></div>' +
              '<div class="rds-hw-btn rds-hw-btn-power" aria-hidden="true"></div>' +
              '<div class="rds-bezel">' +
                '<div class="rds-screen">' +
                  '<div class="rds-dynamic-island" aria-hidden="true"><i class="rds-island-lens"></i><i class="rds-island-dot" data-island-dot></i></div>' +
                  '<div class="rds-screen-viewport" data-viewport></div>' +
                  '<div class="rds-refract-sheen" aria-hidden="true"></div>' +
                  '<div class="rds-flat-crease" aria-hidden="true"></div>' +
                  '<div class="rds-home-bar" aria-hidden="true"></div>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="rds-caption" data-caption></div>' +
      '</div>';

    container.appendChild(root);

    const elStageBar = root.querySelector('[data-stage-bar]');
    const elPostureLabel = root.querySelector('[data-posture-label]');
    const elTourBtn = root.querySelector('[data-action="toggle-tour"]');
    const elTourLabel = root.querySelector('[data-tour-label]');
    const elScaler = root.querySelector('[data-scaler]');
    const elScaleInner = root.querySelector('[data-scale-inner]');
    const elDevice = root.querySelector('[data-device-frame]');
    const elViewport = root.querySelector('[data-viewport]');
    const elIslandDot = root.querySelector('[data-island-dot]');
    const elCaption = root.querySelector('[data-caption]');

    function getStageMeta(stageId) {
      const list = STAGES[state.device];
      return list.find(function (s) { return s.id === stageId; }) || list[0];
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
      const existing = elViewport.querySelector('.rds-toast');
      if (existing) existing.remove();
      if (!state.toast) return;
      const t = document.createElement('div');
      t.className = 'rds-toast';
      t.textContent = state.toast;
      elViewport.appendChild(t);
    }

    function updateResponsiveScale() {
      const meta = getStageMeta(state.stage);
      const dims = POSTURE_DIMS[meta.posture] || POSTURE_DIMS['duo-unfolded'];
      const availW = Math.max(280, (elScaler.clientWidth || root.clientWidth || 840) - 12);
      const scale = Math.min(1, availW / dims.w);
      elScaleInner.style.width = dims.w + 'px';
      elScaleInner.style.transform = 'scale(' + scale.toFixed(4) + ')';
      elScaler.style.height = Math.ceil(dims.h * scale) + 'px';
    }

    function triggerUnfoldRefraction(prevPosture, nextPosture) {
      if (!prevPosture || prevPosture === nextPosture || prefersReduced) return;
      elDevice.classList.remove('is-unfolding');
      void elDevice.offsetWidth; // force reflow for crisp re-trigger
      elDevice.classList.add('is-unfolding');
      setTimeout(function () {
        elDevice.classList.remove('is-unfolding');
      }, 390);
    }

    function renderControls() {
      root.querySelectorAll('.rds-seg-btn').forEach(function (btn) {
        const active = btn.getAttribute('data-device') === state.device;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });

      const list = STAGES[state.device];
      const meta = getStageMeta(state.stage);
      elPostureLabel.textContent = meta.badge;

      elStageBar.innerHTML = list.map(function (s) {
        const act = s.id === state.stage ? ' is-active' : '';
        return '<button type="button" class="rds-stage-pill' + act + '" data-stage="' + s.id + '" role="tab" aria-selected="' + (act ? 'true' : 'false') + '">' +
          '<span class="rds-stage-num">' + s.num + '</span><span>' + s.label + '</span></button>';
      }).join('');

      elTourBtn.classList.toggle('is-playing', state.tourRunning);
      elTourLabel.textContent = state.tourRunning ? 'Touring · Click to pause' : 'Auto-tour';

      // Dynamic Island live dot
      elIslandDot.className = 'rds-island-dot' +
        (state.micLive ? ' is-orange' : (state.peekStatus === 'pending' ? ' is-amber' : ''));
    }

    function renderCaption() {
      const hints = {
        'duo-home': 'Tap the glowing <strong>Reflex</strong> icon to launch with iOS 27 Duo unfold blur &amp; refraction.',
        'duo-workspace': 'Approve <strong>codex[work]</strong> on the amber Peek card, switch agents, or click <strong>Stream Mac Studio →</strong>.',
        'duo-remote': 'Move your pointer across Mac Studio · Click <strong>2.5×</strong> for the haptic zoom ruler, <strong>Mic</strong> for orange Mac Mic, <strong>KeyDeck</strong> for keyboard, or the amber bead.',
        'duo-clamshell': 'Type on the <strong>6-row etched-glass KeyDeck</strong> (with #3B82F6 LED bloom) or click <strong>Trackpad</strong> in the strip to flip the bottom half into a dedicated glass trackpad + scroll wheel.',
        'duo-cover-pad': 'Glide across the matte trackpad (hold <kbd>350ms</kbd> for Drag-Lock) or drag/scroll the machined <strong>right-edge scroll wheel</strong>.',
        'pro-home': 'Tap <strong>Reflex</strong> on iPhone 18 Pro to open Meniscus Agents.',
        'pro-agents': 'Approve or reject <strong>codex[work]</strong> directly from the amber Peek card, or tap any agent session.',
        'pro-terminal': 'Type on the 5-row etched-glass Compact KeyDeck (or your physical keyboard) into Claude Code.',
        'pro-dictation': 'Tap <strong>✓</strong> to commit speech without sending, <strong>↵</strong> to commit &amp; submit to Claude Code, or toggle the language pill.',
        'pro-remote': 'Glide on the portrait trackpad, flip to 5-row KeyDeck (bottom-left), or stream live orange Mac Mic (bottom-right).'
      };
      const resetHtml = state.peekStatus !== 'pending'
        ? '<button type="button" class="rds-reset-btn" data-action="reset-peek">↺ Replay Peek Approval</button>'
        : '';
      elCaption.innerHTML = '<span>' + (hints[state.stage] || '') + '</span>' + resetHtml;
    }

    /* ----------------------------------------------------------------------
       Scene Renderers
       ---------------------------------------------------------------------- */
    function renderIosStatusBar(compactRight) {
      if (state.device === 'pro') {
        return '<div class="rds-ios-status"><span>09:41</span><span class="rds-ios-status-right">5G · 94%</span></div>';
      }
      return '<div class="rds-ios-status"><span>09:41 &nbsp;Tue 22 Dec &nbsp;Reflex</span><span class="rds-ios-status-right">' +
        (compactRight || 'Wi-Fi · 94%') + '</span></div>';
    }

    function renderHomeScene(isPro) {
      const badgeHtml = state.peekStatus === 'pending'
        ? '<span class="rds-app-badge" aria-label="1 agent waiting">1</span>'
        : '';
      const apps = [
        { name: 'Messages', bg: 'linear-gradient(155deg,#55e57e,#1ca648)', glyph: '<svg width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M12 3C6.5 3 2 6.8 2 11.5c0 2.5 1.3 4.8 3.4 6.3L4 21l4.1-1.3c1.2.4 2.5.6 3.9.6 5.5 0 10-3.8 10-8.8S17.5 3 12 3z"/></svg>' },
        { name: 'Calendar', bg: 'linear-gradient(155deg,#ffffff,#e6eaf2)', glyph: '<div style="text-align:center;line-height:1"><div style="font-size:8px;font-weight:800;color:#e53935">TUE</div><div style="font-size:21px;font-weight:700;color:#141720">22</div></div>' },
        { name: 'Photos', bg: 'linear-gradient(155deg,#fff,#eef2fb)', glyph: '<svg width="26" height="26" viewBox="0 0 24 24"><circle cx="12" cy="7.5" r="3.6" fill="#ff7043" opacity=".85"/><circle cx="16.5" cy="12" r="3.6" fill="#ffd54f" opacity=".85"/><circle cx="12" cy="16.5" r="3.6" fill="#42a5f5" opacity=".85"/><circle cx="7.5" cy="12" r="3.6" fill="#66bb6a" opacity=".85"/></svg>' },
        { name: 'Weather', bg: 'linear-gradient(160deg,#5299f7,#1f4ea8)', glyph: '<svg width="25" height="25" viewBox="0 0 24 24" fill="none"><circle cx="15" cy="9" r="3.8" fill="#ffd447"/><path d="M6.5 18h10a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6-1A3.6 3.6 0 0 0 6.5 18z" fill="#fff"/></svg>' },
        { name: 'Notes', bg: 'linear-gradient(180deg,#ffd54f 0%,#ffd54f 28%,#ffffff 28%,#f1f3f8 100%)', glyph: '<div style="margin-top:11px;width:28px;height:14px;border-top:1.5px solid #cbd2e2;border-bottom:1.5px solid #cbd2e2"></div>' },
        { name: 'Safari', bg: 'linear-gradient(155deg,#4db5ff,#1d6ef2)', glyph: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><polygon points="15.8 8.2 13.6 13.6 8.2 15.8 10.4 10.4" fill="#ff5252" stroke="none"/></svg>' },
        { name: 'Mail', bg: 'linear-gradient(155deg,#55b7ff,#2474f0)', glyph: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.9"><rect x="3" y="5" width="18" height="14" rx="2.5"/><polyline points="3 7 12 13 21 7"/></svg>' },
        { name: 'Settings', bg: 'linear-gradient(155deg,#949eb3,#545c6e)', glyph: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8"><circle cx="12" cy="12" r="3.5"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>' },
        { name: 'Ghostty', bg: 'linear-gradient(155deg,#252b3d,#11141e)', glyph: '<span style="font-family:var(--rds-mono);font-size:16px;font-weight:700;color:#7aa2f7">&gt;_</span>' },
        { name: 'Reflex', isReflex: true },
        { name: 'Music', bg: 'linear-gradient(155deg,#ff5e7a,#e11d48)', glyph: '<svg width="22" height="22" viewBox="0 0 24 24" fill="#fff"><path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg>' },
        { name: 'Files', bg: 'linear-gradient(155deg,#5bc2ff,#1a7ff0)', glyph: '<svg width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>' }
      ];

      const gridHtml = apps.map(function (a) {
        if (a.isReflex) {
          return '<button type="button" class="rds-app-tile is-reflex-tile" data-action="launch-reflex" aria-label="Open Reflex">' +
            '<span class="rds-app-icon is-reflex">' + IC.reflexLogo + badgeHtml + '</span>' +
            '<span class="rds-app-label" style="font-weight:700">Reflex</span>' +
          '</button>';
        }
        return '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="' + a.name + '">' +
          '<span class="rds-app-icon" style="background:' + a.bg + '">' + a.glyph + '</span>' +
          '<span class="rds-app-label">' + a.name + '</span>' +
        '</button>';
      }).join('');

      const dockHtml =
        '<div class="rds-ios-dock">' +
          '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="Phone"><span class="rds-app-icon" style="background:linear-gradient(155deg,#52e078,#1da447)"><svg width="22" height="22" viewBox="0 0 24 24" fill="#fff"><path d="M6.6 10.8a15.2 15.2 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.36 2.3.55 3.6.55a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.6 21 3 13.4 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.3.2 2.5.55 3.6a1 1 0 0 1-.25 1l-2.2 2.2z"/></svg></span></button>' +
          '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="Safari"><span class="rds-app-icon" style="background:linear-gradient(155deg,#4db5ff,#1d6ef2)"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><polygon points="15.8 8.2 13.6 13.6 8.2 15.8 10.4 10.4" fill="#ff5252" stroke="none"/></svg></span></button>' +
          '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="Messages"><span class="rds-app-icon" style="background:linear-gradient(155deg,#55e57e,#1ca648)"><svg width="22" height="22" viewBox="0 0 24 24" fill="#fff"><path d="M12 3C6.5 3 2 6.8 2 11.5c0 2.5 1.3 4.8 3.4 6.3L4 21l4.1-1.3c1.2.4 2.5.6 3.9.6 5.5 0 10-3.8 10-8.8S17.5 3 12 3z"/></svg></span></button>' +
          '<button type="button" class="rds-app-tile" data-action="demo-app" data-app-name="Music"><span class="rds-app-icon" style="background:linear-gradient(155deg,#ff5e7a,#e11d48)"><svg width="20" height="20" viewBox="0 0 24 24" fill="#fff"><path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg></span></button>' +
        '</div>';

      const edgeBarHtml = isPro ? '' : (
        '<aside class="rds-duo-edge-bar" aria-label="iPhone Duo verticalBarEdge status indicator">' +
          '<div class="rds-edge-time">09:41</div>' +
          statusRingSvg('rds-edge-ring', true) +
        '</aside>'
      );

      const widgetHtml =
        '<div class="rds-home-widget-row">' +
          '<div class="rds-glass-widget">' +
            '<div class="rds-widget-kicker"><span class="rds-bead ' + (state.peekStatus === 'pending' ? 'is-asking' : 'is-working') + '"></span>Reflex</div>' +
            '<div class="rds-widget-big">' + (state.peekStatus === 'pending' ? '1 Asking' : '4 Active') + '</div>' +
            '<div class="rds-widget-sub">Mac Studio · 8 ms LAN</div>' +
          '</div>' +
          '<div class="rds-glass-widget">' +
            '<div class="rds-widget-kicker">Cupertino</div>' +
            '<div class="rds-widget-big">64°</div>' +
            '<div class="rds-widget-sub">Clear · H:68° L:52°</div>' +
          '</div>' +
        '</div>';

      return (
        '<div class="rds-home-layout rds-wallpaper-sequoia">' +
          '<div class="rds-wallpaper-mountains">' + IC.mountains + '</div>' +
          '<div class="rds-home-main">' +
            '<div>' +
              (isPro ? renderIosStatusBar() : '<div class="rds-home-date"><div class="rds-home-day">Tuesday, December 22</div></div>') +
              widgetHtml +
              '<div class="rds-app-grid">' + gridHtml + '</div>' +
              '<div style="text-align:center"><button type="button" class="rds-open-hint" data-action="launch-reflex">' +
                '<span class="rds-bead ' + (state.peekStatus === 'pending' ? 'is-asking' : 'is-working') + '"></span>' +
                '<span>' + (isPro ? 'Tap Reflex to open' : 'Tap Reflex to open &amp; unfold 7.6″') + '</span>' +
              '</button></div>' +
            '</div>' +
            dockHtml +
          '</div>' +
          edgeBarHtml +
          (state.launching ? '<div class="rds-launch-flash"></div>' : '') +
        '</div>'
      );
    }

    function renderPeekCardHtml(compact) {
      if (state.peekStatus !== 'pending') {
        const msg = state.peekStatus === 'rejected'
          ? 'codex[work] paused · waiting for steer'
          : (state.peekStatus === 'done'
            ? 'codex[work] · 24/24 Simulator tests passed'
            : 'codex[work] approved · running remote tests…');
        return '<div class="rds-peek-resolved">' +
          '<span style="display:inline-flex;align-items:center;gap:6px"><span class="rds-bead ' + (state.peekStatus === 'done' ? 'is-done' : 'is-working') + '"></span>' + msg + '</span>' +
        '</div>';
      }
      return (
        '<div class="rds-peek-card">' +
          '<div class="rds-peek-top">' +
            '<span class="rds-peek-who"><span class="rds-bead is-asking"></span>codex[work]</span>' +
            (compact ? '<button type="button" data-action="close-remote-peek" style="opacity:.65">✕</button>' : '<span style="opacity:.6;font-size:10px">Permission Guard</span>') +
          '</div>' +
          '<div class="rds-peek-q">Allow remote Xcode Simulator test run?</div>' +
          '<div class="rds-peek-cmd">xcodebuild test -project ios/ReflexiOS.xcodeproj -scheme ReflexiOS</div>' +
          '<div class="rds-peek-actions">' +
            '<button type="button" class="rds-peek-btn" data-action="peek-decision" data-decision="once"><span class="rds-peek-btn-l"><span class="rds-peek-num">1</span>Allow once</span><span>↗</span></button>' +
            '<button type="button" class="rds-peek-btn" data-action="peek-decision" data-decision="session"><span class="rds-peek-btn-l"><span class="rds-peek-num">2</span>Allow for session</span><span>↗</span></button>' +
            '<button type="button" class="rds-peek-btn" data-action="peek-decision" data-decision="reject"><span class="rds-peek-btn-l"><span class="rds-peek-num">3</span>Reject &amp; steer</span><span>↗</span></button>' +
          '</div>' +
        '</div>'
      );
    }

    function getAgentsList() {
      const codexState = state.peekStatus === 'pending' ? 'asking'
        : (state.peekStatus === 'done' ? 'done' : 'working');
      return [
        { id: 'claude', title: 'Build iOS 26 Meniscus KeyDeck & Duo', meta: 'claude[tom] · reflex', status: 'working' },
        { id: 'codex', title: 'Run Xcode 26 Simulator matrix & verify', meta: 'codex[work] · reflex', status: codexState },
        { id: 'agy', title: 'Tune voxl 250ms fold debounce', meta: 'agy[mono] · streaming', status: 'working' },
        { id: 'pi', title: 'Export UniFFI ReflexClientFFI Swift', meta: 'pi · reflex-client', status: 'done' }
      ];
    }

    function renderAgentRailHtml(isFull) {
      const agents = getAgentsList();
      const askingCount = state.peekStatus === 'pending' ? 1 : 0;
      const filtered = agents.filter(function (a) {
        if (state.agentFilter === 'asking') return a.status === 'asking';
        if (state.agentFilter === 'working') return a.status === 'working';
        return true;
      });

      const cardsHtml = filtered.map(function (a) {
        const beadCls = a.status === 'asking' ? 'is-asking' : (a.status === 'done' ? 'is-done' : 'is-working');
        const metaCls = a.status === 'asking' ? ' is-amber' : (a.status === 'done' ? ' is-green' : '');
        const sel = a.id === state.activeAgent ? ' is-selected' : '';
        return '<button type="button" class="rds-agent-card' + sel + '" data-action="select-agent" data-agent="' + a.id + '">' +
          '<span class="rds-bead ' + beadCls + '"></span>' +
          '<span class="rds-agent-info"><div class="rds-agent-name">' + a.title + '</div><div class="rds-agent-meta' + metaCls + '">' + a.meta + '</div></span>' +
          '<span style="opacity:.45;font-family:var(--rds-mono);font-size:11px">&gt;_</span>' +
        '</button>';
      }).join('');

      return (
        '<div class="rds-rail' + (isFull ? ' is-full' : '') + '">' +
          (isFull ? '' : (
            '<div class="rds-mini-tabs">' +
              '<button type="button" class="rds-mini-tab is-active" title="Agents">' + IC.agents + '</button>' +
              '<button type="button" class="rds-mini-tab" data-action="toast" data-msg="Reels Feed · 4 live sessions" title="Feed">' + IC.feed + '</button>' +
              '<button type="button" class="rds-mini-tab" data-action="goto-remote" title="Macs">' + IC.display + '</button>' +
              '<button type="button" class="rds-mini-tab" data-action="toast" data-msg="Ask (⌥⌥) · TypeSafe Jev ready" title="Ask">' + IC.spark + '</button>' +
              '<button type="button" class="rds-mini-tab" data-action="toast" data-msg="Meniscus Glass · Night Sky" title="Settings">' + IC.gear + '</button>' +
            '</div>'
          )) +
          '<div class="rds-rail-head">' +
            '<div><div class="rds-rail-title">Agents</div><div class="rds-rail-sub"><i class="rds-dot-live"></i>Mac Studio · Live</div></div>' +
            '<button type="button" class="rds-ask-pill" data-action="toast" data-msg="Ask (⌥⌥) · Routed via System 1 Jev">' + IC.spark + '<span>Ask</span></button>' +
          '</div>' +
          '<div class="rds-filters">' +
            '<button type="button" class="rds-filter-chip' + (state.agentFilter === 'all' ? ' is-active' : '') + '" data-action="filter-agents" data-filter="all">All (4)</button>' +
            '<button type="button" class="rds-filter-chip' + (state.agentFilter === 'asking' ? ' is-active' : '') + '" data-action="filter-agents" data-filter="asking">Asking (' + askingCount + ')</button>' +
            '<button type="button" class="rds-filter-chip' + (state.agentFilter === 'working' ? ' is-active' : '') + '" data-action="filter-agents" data-filter="working">Working</button>' +
          '</div>' +
          '<div class="rds-rail-scroll">' +
            (state.peekStatus === 'pending' ? '<div class="rds-sec-label is-amber">Needs your input</div>' : '') +
            renderPeekCardHtml(false) +
            '<div class="rds-sec-label">Mac Studio</div>' +
            cardsHtml +
          '</div>' +
          (isFull ? '' : (
            '<button type="button" class="rds-stream-cta" data-action="goto-remote">' + IC.display + '<span>Stream Mac Studio →</span></button>'
          )) +
        '</div>'
      );
    }

    function renderTerminalPaneHtml(showQuickBar) {
      const agents = getAgentsList();
      const cur = agents.find(function (a) { return a.id === state.activeAgent; }) || agents[0];
      const beadCls = cur.status === 'asking' ? 'is-asking' : (cur.status === 'done' ? 'is-done' : 'is-working');
      const lines = state.terminalLog[state.activeAgent] || state.terminalLog.claude;
      const linesHtml = lines.map(function (l) {
        return '<div class="rds-tl-line ' + l.cls + '">' + escapeHtml(l.text) + '</div>';
      }).join('');

      return (
        '<div class="rds-term-pane">' +
          '<div class="rds-term-header">' +
            '<div class="rds-term-title-wrap">' +
              '<span class="rds-bead ' + beadCls + '"></span>' +
              '<div style="min-width:0"><div class="rds-term-title">' + escapeHtml(cur.title) + '</div><div class="rds-term-sub">' + escapeHtml(cur.meta) + ' · ~/VCS/reflex</div></div>' +
            '</div>' +
            (state.device === 'duo'
              ? '<button type="button" class="rds-term-chip" data-action="goto-remote">Stream Mac →</button>'
              : '<button type="button" class="rds-term-chip" data-action="goto-stage" data-target="pro-dictation">' + IC.mic + '</button>') +
          '</div>' +
          '<div class="rds-term-body" data-term-body>' +
            linesHtml +
            '<div class="rds-tl-line"><span class="rds-tl-prompt">&gt; </span><span data-term-draft>' + escapeHtml(state.terminalDraft) + '</span><span class="rds-cursor"></span></div>' +
          '</div>' +
          (showQuickBar ? (
            '<div class="rds-term-quickbar">' +
              '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="git status -sb">git status</button>' +
              '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="xcodebuild test">run tests</button>' +
              '<button type="button" class="rds-term-chip" data-action="quick-cmd" data-cmd="reflex stream mac-studio">stream mac</button>' +
            '</div>'
          ) : '') +
        '</div>'
      );
    }

    function renderDuoWorkspaceScene() {
      return (
        '<div class="rds-workspace">' +
          renderIosStatusBar() +
          '<div class="rds-workspace-body">' +
            renderAgentRailHtml(false) +
            renderTerminalPaneHtml(true) +
          '</div>' +
        '</div>'
      );
    }

    /* KeyDeck Renderer — 6-Row Clamshell / Overlay OR 5-Row Compact Portrait */
    function renderKeyDeckHtml(mode) {
      const isPortrait = mode === 'portrait';
      const isDictation = mode === 'dictation';
      const shifted = state.shiftActive || state.capsActive;

      if (isPortrait || isDictation) {
        const rowsHtml = PORTRAIT_ROWS.map(function (row) {
          const keys = row.map(function (k) {
            const cls = ['rds-key'];
            if (k.mod) cls.push('is-mod');
            if ((k.id === 'Shift' && state.shiftActive) || (state.modActive[k.id])) cls.push('is-latched');
            if (k.id === 'CapsLock' && state.capsActive) cls.push('is-locked');
            if (state.lastLitKey === k.id) cls.push('is-pressed');
            let inner = '';
            if (k.p) {
              inner = '<span class="rds-k-pri">' + escapeHtml(k.p) + '</span><span class="rds-k-sub">' + escapeHtml(k.s) + '</span>';
            } else if (k.a) {
              inner = '<span class="rds-k-alpha">' + (shifted ? k.a.toUpperCase() : k.a) + '</span>';
            } else if (k.sym) {
              inner = '<span class="rds-k-sym">' + k.sym + '</span>';
            } else {
              inner = '<span class="rds-k-word">' + escapeHtml(k.w) + '</span>';
            }
            return '<button type="button" class="' + cls.join(' ') + '" style="--u:' + (k.u || 1) + '" data-key="' + escapeHtml(k.id) + '">' + inner + '</button>';
          }).join('');
          return '<div class="rds-key-row">' + keys + '</div>';
        }).join('');

        const stripHtml = isDictation
          ? (
            '<div class="rds-deck-strip">' +
              '<div class="rds-deck-strip-left">' +
                '<button type="button" class="rds-strip-icon-btn" style="background:transparent;border:0" data-action="toast" data-msg="KeyDeck · Code Keys &amp; Layouts">' + IC.more + '</button>' +
                '<div class="rds-app-ctx-pill">' +
                  '<span class="rds-app-ctx-badge">&gt;_</span>' +
                  '<button type="button" class="rds-ctx-sc" data-action="quick-cmd" data-cmd="/clear">⌘T</button>' +
                  '<span style="opacity:.5">' + IC.chevDown + '</span>' +
                '</div>' +
              '</div>' +
              '<div class="rds-deck-strip-right">' +
                '<div class="rds-commit-capsule">' +
                  '<button type="button" class="rds-commit-icon" data-action="dict-cancel" title="Cancel dictation">' + IC.close + '</button>' +
                  '<button type="button" class="rds-commit-icon" data-action="dict-submit" title="Commit and press Return">' + IC.ret + '</button>' +
                  '<button type="button" class="rds-commit-check" data-action="dict-commit" title="Commit without pressing Return">' + IC.check + '</button>' +
                '</div>' +
                '<button type="button" class="rds-strip-icon-btn" data-action="goto-stage" data-target="pro-remote" title="Trackpad">' + IC.pad + '</button>' +
              '</div>' +
            '</div>'
          )
          : (
            '<div class="rds-deck-strip">' +
              '<div class="rds-deck-strip-left">' +
                '<button type="button" class="rds-strip-icon-btn" style="background:transparent;border:0" data-action="toast" data-msg="KeyDeck · Code Keys &amp; Layouts">' + IC.more + '</button>' +
                '<div class="rds-app-ctx-pill">' +
                  '<span class="rds-app-ctx-badge">&gt;_</span>' +
                  '<button type="button" class="rds-ctx-sc" data-action="quick-cmd" data-cmd="new tab">⌘T</button>' +
                  '<button type="button" class="rds-ctx-sc" data-action="quick-cmd" data-cmd="clear">⌘K</button>' +
                  '<span style="opacity:.5">' + IC.chevDown + '</span>' +
                '</div>' +
              '</div>' +
              '<div class="rds-deck-strip-right">' +
                '<button type="button" class="rds-strip-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="goto-stage" data-target="pro-dictation" title="Live Dictation">' + IC.mic + '</button>' +
                '<button type="button" class="rds-strip-icon-btn" data-action="goto-stage" data-target="pro-remote" title="Trackpad">' + IC.pad + '</button>' +
              '</div>' +
            '</div>'
          );

        return (
          '<div class="rds-deck-shell">' +
            stripHtml +
            '<div class="rds-keywell is-portrait' + (shifted ? ' is-shifted' : '') + '">' + rowsHtml + '</div>' +
          '</div>'
        );
      }

      // 6-Row Clamshell / Overlay KeyDeck
      const fnRowHtml = '<div class="rds-key-row is-fn-row">' + CLAMSHELL_FN_KEYS.map(function (k) {
        const cls = ['rds-key', 'is-fn'];
        if (k.mod) cls.push('is-mod');
        if (state.lastLitKey === k.id) cls.push('is-pressed');
        const inner = state.fnActive || !k.icon
          ? '<span class="rds-k-word" style="color:rgba(244,246,250,0.72)">' + k.fnLabel + '</span>'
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
          if (k.p) {
            inner = '<span class="rds-k-pri">' + escapeHtml(k.p) + '</span><span class="rds-k-sub">' + escapeHtml(k.s) + '</span>';
          } else if (k.a) {
            inner = '<span class="rds-k-alpha">' + k.a + '</span>';
          } else if (k.sym) {
            inner = '<span class="rds-k-sym">' + k.sym + '</span>';
          } else {
            inner = '<span class="rds-k-word">' + escapeHtml(k.w) + '</span>';
          }
          return '<button type="button" class="' + cls.join(' ') + '" style="--u:' + (k.u || 1) + '" data-key="' + escapeHtml(k.id) + '">' + inner + '</button>';
        }).join('') + '</div>';
      }).join('');

      const bottomRowHtml =
        '<div class="rds-key-row">' +
          '<button type="button" class="rds-key is-mod' + (state.fnActive ? ' is-latched' : '') + '" style="--u:1" data-key="Fn" title="Toggle Media / F1–F12">' + IC.globe + '</button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Control ? ' is-latched' : '') + '" style="--u:1" data-key="Control"><span class="rds-k-sym">^</span></button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Alt ? ' is-latched' : '') + '" style="--u:1" data-key="Alt"><span class="rds-k-sym">⌥</span></button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Meta ? ' is-latched' : '') + '" style="--u:1.25" data-key="Meta"><span class="rds-k-sym">⌘</span></button>' +
          '<button type="button" class="rds-key' + (state.lastLitKey === ' ' ? ' is-pressed' : '') + '" style="--u:5.05" data-key=" "><span class="rds-k-word" style="opacity:.25"></span></button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Meta ? ' is-latched' : '') + '" style="--u:1.25" data-key="Meta"><span class="rds-k-sym">⌘</span></button>' +
          '<button type="button" class="rds-key is-mod' + (state.modActive.Alt ? ' is-latched' : '') + '" style="--u:1" data-key="Alt"><span class="rds-k-sym">⌥</span></button>' +
          '<div class="rds-arrow-cluster">' +
            '<div class="rds-arrow-side"><button type="button" class="rds-key is-mod rds-arrow-half' + (state.lastLitKey === 'ArrowLeft' ? ' is-pressed' : '') + '" data-key="ArrowLeft">←</button></div>' +
            '<div class="rds-arrow-mid">' +
              '<button type="button" class="rds-key is-mod rds-arrow-half' + (state.lastLitKey === 'ArrowUp' ? ' is-pressed' : '') + '" data-key="ArrowUp">↑</button>' +
              '<button type="button" class="rds-key is-mod rds-arrow-half' + (state.lastLitKey === 'ArrowDown' ? ' is-pressed' : '') + '" data-key="ArrowDown">↓</button>' +
            '</div>' +
            '<div class="rds-arrow-side"><button type="button" class="rds-key is-mod rds-arrow-half' + (state.lastLitKey === 'ArrowRight' ? ' is-pressed' : '') + '" data-key="ArrowRight">→</button></div>' +
          '</div>' +
        '</div>';

      const pinnedApps = [
        { id: 'vscode', title: 'VS Code · index.tsx', icon: '<span style="font-size:11px;font-weight:800;color:#60a5fa">{ }</span>' },
        { id: 'claude', title: 'Claude Code', icon: '<span style="color:#ffb067">' + IC.spark + '</span>' },
        { id: 'ghostty', title: 'Ghostty', icon: '<span style="font-family:var(--rds-mono);font-size:10px;font-weight:700;color:#93b4ff">&gt;_</span>' },
        { id: 'xcode', title: 'Xcode', icon: '<span style="color:#7dd3fc">' + IC.hammer + '</span>' },
        { id: 'safari', title: 'Safari', icon: '<span style="color:#60a5fa">' + IC.safari + '</span>' }
      ];

      const strip =
        '<div class="rds-deck-strip">' +
          '<div class="rds-deck-strip-left">' +
            '<button type="button" class="rds-lang-pill" data-action="toggle-fn"><span>' + (state.fnActive ? 'FN' : 'EN') + '</span>' + IC.chevDown + '</button>' +
            pinnedApps.map(function (p) {
              const act = (mode === 'clamshell' ? state.clamApp : state.activeMacWin) === p.id ? ' is-active' : '';
              return '<button type="button" class="rds-pinned-app' + act + '" data-action="switch-clam-app" data-app="' + p.id + '" title="' + p.title + '">' + p.icon + '</button>';
            }).join('') +
          '</div>' +
          '<span class="rds-strip-grabber" aria-hidden="true"></span>' +
          '<div class="rds-deck-strip-right">' +
            (mode === 'clamshell'
              ? '<button type="button" class="rds-deck-mode-pill" data-action="toggle-clam-pad" title="Flip bottom half to Dedicated Trackpad">' + IC.pad + '<span>Trackpad</span></button>'
              : '') +
            '<button type="button" class="rds-strip-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Toggle Reflex Mac Microphone">' + IC.mic + '</button>' +
            '<button type="button" class="rds-strip-icon-btn" data-action="toast" data-msg="Shortcut Drawer · ⌘P, ⌘⇧P, ⌃⌥→">' + IC.expose + '</button>' +
            '<button type="button" class="rds-strip-icon-btn" data-key="Enter" title="Quick Return">' + IC.ret + '</button>' +
            '<button type="button" class="rds-strip-icon-btn" data-action="' + (mode === 'overlay' ? 'toggle-remote-kbd' : 'toast') + '" data-msg="Display · Audio · Camera">' + (mode === 'overlay' ? IC.close : IC.more) + '</button>' +
          '</div>' +
        '</div>';

      return (
        '<div class="rds-deck-shell">' +
          strip +
          '<div class="rds-keywell' + (shifted ? ' is-shifted' : '') + '">' +
            fnRowHtml + mainRowsHtml + bottomRowHtml +
          '</div>' +
        '</div>'
      );
    }

    function renderRemoteMacScene() {
      const appTitle = state.activeMacWin === 'vscode' ? 'Code' : 'Ghostty';
      const zoomScale = state.remoteZoom.toFixed(2);
      const zoomPct = Math.max(0, Math.min(100, ((state.remoteZoom - 1.0) / 2.0) * 100));
      const ticks = [];
      for (let i = 0; i <= 20; i++) {
        ticks.push('<i class="rds-zoom-tick' + (i % 5 === 0 ? ' is-major' : '') + '"></i>');
      }

      const ghosttyLines = (state.terminalLog.claude || []).slice(-4).map(function (l) {
        return '<div class="rds-tl-line ' + l.cls + '">' + escapeHtml(l.text) + '</div>';
      }).join('');

      const micBanner = state.micLive
        ? '<div class="rds-mic-banner">' +
            '<span style="color:var(--rds-orange);display:inline-flex">' + IC.mic + '</span>' +
            '<span>Your Mac hears this phone · Reflex Microphone</span>' +
            '<span class="rds-wave" style="color:var(--rds-orange)"><i></i><i></i><i></i><i></i><i></i></span>' +
            '<button type="button" class="rds-mic-banner-off" data-action="toggle-mic">Turn off</button>' +
          '</div>'
        : '';

      const zoomBar = (state.zoomBarOpen || state.remoteZoom > 1.02)
        ? '<div class="rds-zoom-bar" data-zoom-bar>' +
            '<span class="rds-zoom-val" data-zoom-val>' + state.remoteZoom.toFixed(1) + '×</span>' +
            '<div class="rds-zoom-track" data-zoom-track>' + ticks.join('') +
              '<span class="rds-zoom-thumb" data-zoom-thumb style="left:' + zoomPct.toFixed(1) + '%"></span>' +
            '</div>' +
            '<button type="button" class="rds-fit-btn" data-action="zoom-fit">100% Fit</button>' +
          '</div>'
        : '';

      const beadPending = state.peekStatus === 'pending';
      const hotbarHtml =
        '<div class="rds-hotbar-wrap">' +
          '<div class="rds-capsule rds-cap-1">' +
            '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Mac Studio · 60fps HEVC · 8ms LAN" title="Settings">' + IC.gear + '</button>' +
            '<button type="button" class="rds-hb-btn is-blue-tint" data-action="cycle-display" title="Reflex Virtual Display">' + IC.display + '</button>' +
            '<button type="button" class="rds-hb-btn' + (state.zoomBarOpen || state.remoteZoom > 1.02 ? ' is-blue' : '') + '" data-action="toggle-zoom" title="Zoom Scrubber (2.5×)">' + IC.split + '</button>' +
            '<button type="button" class="rds-agent-bead-btn' + (beadPending ? '' : ' is-clear') + '" data-action="toggle-remote-peek" title="Meniscus Agent Peek">' +
              '<span class="rds-bead ' + (beadPending ? 'is-asking' : 'is-working') + '"></span>' +
              '<span>' + (beadPending ? '1' : '4') + '</span>' +
            '</button>' +
          '</div>' +
          '<div class="rds-capsule rds-cap-2">' +
            '<button type="button" class="rds-hb-btn" data-action="focus-win" data-win="ghostty" title="Ghostty Terminal">' + IC.term + '</button>' +
            '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Mac Audio · Streaming 48kHz stereo" title="Mac Audio">' + IC.audio + '</button>' +
            '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Send photo/file → ~/Downloads/Reflex/" title="Send to Mac">' + IC.clip + '</button>' +
            '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Mac Studio awake · Tap &amp; hold to sleep" title="Sleep Mac">' + IC.moon + '</button>' +
            '<button type="button" class="rds-hb-btn' + (state.touchMode ? ' is-blue' : '') + '" data-action="toggle-touch" title="Direct Touch vs Screen-as-Trackpad">' + IC.touch + '</button>' +
            '<button type="button" class="rds-hb-btn" data-key="Enter" title="Return">' + IC.ret + '</button>' +
            '<button type="button" class="rds-hb-btn" data-key="Backspace" title="Delete">' + IC.del + '</button>' +
            '<button type="button" class="rds-hb-btn" data-key="Escape" style="font-size:10.5px;font-weight:600" title="Escape">esc</button>' +
            '<button type="button" class="rds-hb-btn' + (state.exposeActive ? ' is-lit' : '') + '" data-action="toggle-expose" title="Mission Control">' + IC.expose + '</button>' +
            '<button type="button" class="rds-hb-btn' + (state.spotlightOpen ? ' is-lit' : '') + '" data-action="toggle-spotlight" title="Mac Spotlight">' + IC.search + '</button>' +
            '<button type="button" class="rds-hb-btn' + (state.remoteZoom > 1.02 ? ' is-blue' : '') + '" data-action="toggle-zoom" style="font-size:10px;font-variant-numeric:tabular-nums" title="Zoom 2.5×">' + (state.remoteZoom > 1.02 ? state.remoteZoom.toFixed(1) + '×' : '2.5×') + '</button>' +
            '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Reflex Camera · CMIOExtension ready" title="Reflex Camera">' + IC.cam + '</button>' +
          '</div>' +
          '<div class="rds-cap-3-stack">' +
            '<span class="rds-cap-grabber" aria-hidden="true"></span>' +
            '<div class="rds-capsule rds-cap-3">' +
              '<button type="button" class="rds-hb-btn" data-action="toggle-remote-peek" title="Reflex Ask &amp; Agents">' + IC.spark + '</button>' +
              '<button type="button" class="rds-hb-btn' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Use Phone as Mac Microphone">' + IC.mic + '</button>' +
              '<button type="button" class="rds-hb-btn' + (state.remoteKbdOpen ? ' is-lit' : '') + '" data-action="toggle-remote-kbd" title="Toggle 6-Row Etched-Glass KeyDeck">' + IC.kbd + '</button>' +
            '</div>' +
          '</div>' +
        '</div>';

      return (
        '<div class="rds-remote-stage' + (state.touchMode ? ' is-touch-mode' : '') + '" data-remote-surface>' +
          '<div class="rds-mac-canvas rds-wallpaper-sequoia" data-mac-canvas style="transform:scale(' + zoomScale + ')">' +
            '<div class="rds-wallpaper-mountains">' + IC.mountains + '</div>' +
            '<div class="rds-mac-menubar">' +
              '<div class="rds-mac-menu-left">' +
                '<span style="display:inline-flex;align-items:center">' + IC.apple + '</span>' +
                '<span class="rds-mac-menu-app">' + appTitle + '</span>' +
                '<span class="rds-mac-menu-item">File</span>' +
                '<span class="rds-mac-menu-item">Edit</span>' +
                '<span class="rds-mac-menu-item">View</span>' +
                '<span class="rds-mac-menu-item">Window</span>' +
              '</div>' +
              '<div class="rds-mac-menu-right"><span>Reflex Virtual Display</span><span>' + DISPLAY_PRESETS[state.displayPresetIdx].split(' ')[0] + '</span></div>' +
            '</div>' +

            /* Window 1: Ghostty running Claude Code */
            '<div class="rds-mac-win' + (state.activeMacWin === 'ghostty' ? ' is-focused' : '') + (state.exposeActive ? ' is-expose' : '') + '" ' +
              'data-action="focus-win" data-win="ghostty" style="left:46px;top:92px;width:430px;height:294px">' +
              '<div class="rds-mac-titlebar">' +
                '<span class="rds-traffic"><i></i><i></i><i></i></span>' +
                '<span>ghostty — claude[tom] · reflex</span>' +
                '<span class="rds-bead is-working" style="width:7px;height:7px"></span>' +
              '</div>' +
              '<div class="rds-mac-win-body">' +
                ghosttyLines +
                '<div class="rds-tl-line"><span class="rds-tl-prompt">&gt; </span><span data-term-draft>' + escapeHtml(state.terminalDraft) + '</span><span class="rds-cursor"></span></div>' +
              '</div>' +
            '</div>' +

            /* Window 2: VS Code index.tsx */
            '<div class="rds-mac-win' + (state.activeMacWin === 'vscode' ? ' is-focused' : '') + (state.exposeActive ? ' is-expose' : '') + '" ' +
              'data-action="focus-win" data-win="vscode" style="left:354px;top:130px;width:398px;height:278px">' +
              '<div class="rds-mac-titlebar">' +
                '<span class="rds-traffic"><i></i><i></i><i></i></span>' +
                '<span>index.tsx — reflex-duo</span>' +
                '<span style="font-size:9px;color:#7aa2f7">TSX</span>' +
              '</div>' +
              '<div class="rds-mac-win-body">' +
                '<div><span class="rds-ln">1</span><span class="rds-kw">import</span> { <span class="rds-typ">PlaceholderScreen</span> } <span class="rds-kw">from</span> <span class="rds-str">\'@/components\'</span></div>' +
                '<div><span class="rds-ln">2</span></div>' +
                '<div><span class="rds-ln">3</span><span class="rds-kw">export default function</span> <span class="rds-fn">HomeScreen</span>() {</div>' +
                '<div><span class="rds-ln">4</span>  <span class="rds-kw">return</span> &lt;<span class="rds-typ">PlaceholderScreen</span> title=<span class="rds-str">"<span data-live-title>' + escapeHtml(state.editorTitle) + '</span>"</span> /&gt;</div>' +
                '<div><span class="rds-ln">5</span>}</div>' +
                '<div><span class="rds-ln">6</span><span class="rds-com">// Meniscus Liquid Glass + 3-Capsule Hotbar</span></div>' +
              '</div>' +
            '</div>' +
          '</div>' +

          /* Interactive macOS Arrow Pointer (always 1x crisp even at 2.5x zoom!) */
          '<div class="rds-mac-cursor" data-mac-cursor style="left:' + state.macCursor.x + '%;top:' + state.macCursor.y + '%">' + IC.macCursor + '</div>' +

          '<button type="button" class="rds-back-pill" data-action="goto-stage" data-target="duo-workspace">' + IC.chevLeft + '<span>Mac Studio</span></button>' +

          '<button type="button" class="rds-hud-topright" data-action="toggle-telemetry" title="Stream &amp; Link Telemetry">' +
            IC.lock +
            '<span class="rds-hud-clock">09:41</span>' +
            statusRingSvg('rds-hud-ring', true) +
          '</button>' +

          (state.telemetryOpen ? (
            '<div class="rds-telemetry-pop">' +
              '<div class="rds-telemetry-row"><span class="rds-telemetry-k">Host</span><span class="rds-telemetry-v">Mac Studio M3 Ultra</span></div>' +
              '<div class="rds-telemetry-row"><span class="rds-telemetry-k">Route</span><span class="rds-telemetry-v is-green">Same Wi-Fi · 8 ms</span></div>' +
              '<div class="rds-telemetry-row"><span class="rds-telemetry-k">Video</span><span class="rds-telemetry-v">60 fps · 4.2 Mbps</span></div>' +
              '<div class="rds-telemetry-row"><span class="rds-telemetry-k">Pointer</span><span class="rds-telemetry-v">' + (state.touchMode ? 'Direct Touch' : 'Trackpad') + '</span></div>' +
            '</div>'
          ) : '') +

          micBanner +

          (state.spotlightOpen ? (
            '<div class="rds-spotlight-pop">' + IC.search + '<span style="flex:1">Spotlight Search · <span style="opacity:.6">Xcode, Ghostty…</span></span><button type="button" data-action="toggle-spotlight" style="opacity:.6">esc</button></div>'
          ) : '') +

          (state.remotePeekOpen ? '<div class="rds-remote-peek-pop">' + renderPeekCardHtml(true) + '</div>' : '') +

          (state.remoteKbdOpen ? '<div class="rds-remote-kbd-overlay" style="height:262px">' + renderKeyDeckHtml('overlay') + '</div>' : '') +

          zoomBar +
          hotbarHtml +
        '</div>'
      );
    }

    function renderClamshellScene() {
      let topContent = '';
      if (state.clamApp === 'ghostty' || state.clamApp === 'claude') {
        const lines = (state.terminalLog.claude || []).map(function (l) {
          return '<div class="rds-tl-line ' + l.cls + '">' + escapeHtml(l.text) + '</div>';
        }).join('');
        topContent =
          '<div style="width:100%;height:100%;display:flex;flex-direction:column;background:#10121b">' +
            '<div class="rds-mac-menubar"><div class="rds-mac-menu-left"><span style="display:inline-flex;align-items:center">' + IC.apple + '</span><span class="rds-mac-menu-app">' + (state.clamApp === 'claude' ? 'Claude Code' : 'Ghostty') + '</span><span class="rds-mac-menu-item">File</span><span class="rds-mac-menu-item">Edit</span><span class="rds-mac-menu-item">View</span></div><div class="rds-mac-menu-right"><span>Mac Studio · Clamshell</span></div></div>' +
            '<div style="flex:1;padding:12px 16px;font-family:var(--rds-mono);font-size:11.5px;line-height:1.58;overflow:hidden">' +
              lines +
              '<div class="rds-tl-line"><span class="rds-tl-prompt">&gt; </span><span data-term-draft>' + escapeHtml(state.terminalDraft) + '</span><span class="rds-cursor"></span></div>' +
            '</div>' +
          '</div>';
      } else if (state.clamApp === 'xcode') {
        topContent =
          '<div class="rds-clam-editor" style="width:64%">' +
            '<div class="rds-clam-tabs"><span class="rds-clam-tab-active">KeyDeckView.swift</span><span style="opacity:.5;font-size:10px">ReflexiOS · iOS 26</span></div>' +
            '<div class="rds-clam-crumb">ios &gt; ReflexiOS &gt; KeyDeckView.swift</div>' +
            '<div class="rds-clam-code">' +
              '<div><span class="rds-ln">1</span><span class="rds-kw">struct</span> <span class="rds-typ">KeyDeckView</span>: <span class="rds-typ">View</span> {</div>' +
              '<div><span class="rds-ln">2</span>  <span class="rds-kw">let</span> posture: <span class="rds-typ">DuoPosture</span> = .<span class="rds-fn">clamshell90</span></div>' +
              '<div><span class="rds-ln">3</span>  <span class="rds-kw">var</span> title = <span class="rds-str">"<span data-live-title>' + escapeHtml(state.editorTitle) + '</span>"</span><span class="rds-cursor"></span></div>' +
              '<div><span class="rds-ln">4</span>  <span class="rds-kw">var</span> body: <span class="rds-kw">some</span> <span class="rds-typ">View</span> {</div>' +
              '<div><span class="rds-ln">5</span>    <span class="rds-typ">EtchedKeywell</span>(gutter: <span class="rds-num">2</span>, glow: .<span class="rds-fn">ledBlue</span>)</div>' +
              '<div><span class="rds-ln">6</span>  }</div>' +
              '<div><span class="rds-ln">7</span>}</div>' +
            '</div>' +
            '<div class="rds-clam-status"><span>⎇ main* · Build Succeeded</span><span>Swift 6.1</span></div>' +
          '</div>' +
          '<div class="rds-clam-sim">' +
            '<div class="rds-mini-sim-phone"><div class="rds-mini-sim-notch"></div><div class="rds-mini-sim-title" data-sim-title>' + escapeHtml(state.editorTitle) + '</div><div class="rds-mini-sim-sub">iPhone Duo Simulator</div><div class="rds-mini-sim-dots"><i></i><i></i><i></i></div></div>' +
          '</div>';
      } else if (state.clamApp === 'safari') {
        topContent =
          '<div style="width:100%;height:100%;display:flex;flex-direction:column;background:#131622">' +
            '<div class="rds-clam-tabs"><span class="rds-clam-tab-active">reflex.farm — Live Preview</span><span style="font-family:var(--rds-mono);font-size:10px;opacity:.55">localhost:3000</span></div>' +
            '<div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:18px;text-align:center">' +
              '<div style="font-size:11px;font-weight:700;color:#7aa2f7;letter-spacing:.08em;text-transform:uppercase">Reflex Live Preview</div>' +
              '<div style="font-size:24px;font-weight:700;letter-spacing:-0.03em;color:#fff" data-sim-title>' + escapeHtml(state.editorTitle) + '</div>' +
              '<div style="font-size:12px;color:rgba(237,237,239,0.62)">Type on the 6-row etched-glass KeyDeck below to live-edit this heading.</div>' +
            '</div>' +
          '</div>';
      } else {
        // Default: Exact uploaded_media_0 (VS Code index.tsx + Live iOS Simulator Preview!)
        topContent =
          '<div class="rds-clam-editor">' +
            '<div class="rds-clam-tabs"><span class="rds-clam-tab-active"><span style="color:#60a5fa">⚛</span> index.tsx</span><span style="opacity:.5;font-size:10px">Prettier · TSX</span></div>' +
            '<div class="rds-clam-crumb">src &gt; app &gt; index.tsx</div>' +
            '<div class="rds-clam-code">' +
              '<div class="rds-clam-code-scroll" data-cover-code style="transform:translateY(-' + state.clamScroll + 'px)">' +
                '<div><span class="rds-ln">1</span><span class="rds-kw">import</span> { <span class="rds-typ">PlaceholderScreen</span> } <span class="rds-kw">from</span> <span class="rds-str">\'@/components\'</span></div>' +
                '<div><span class="rds-ln">2</span><span class="rds-kw">import</span> { <span class="rds-typ">MeniscusGlass</span> } <span class="rds-kw">from</span> <span class="rds-str">\'@reflex/ios\'</span></div>' +
                '<div><span class="rds-ln">3</span></div>' +
                '<div><span class="rds-ln">4</span><span class="rds-kw">export default function</span> <span class="rds-fn">HomeScreen</span>() {</div>' +
                '<div><span class="rds-ln">5</span>  <span class="rds-kw">return</span> &lt;<span class="rds-typ">PlaceholderScreen</span></div>' +
                '<div><span class="rds-ln">6</span>    title=<span class="rds-str">"<span data-live-title>' + escapeHtml(state.editorTitle) + '</span>"</span><span class="rds-cursor"></span></div>' +
                '<div><span class="rds-ln">7</span>    posture=<span class="rds-str">"clamshell-90"</span></div>' +
                '<div><span class="rds-ln">8</span>  /&gt;</div>' +
                '<div><span class="rds-ln">9</span>}</div>' +
                '<div><span class="rds-ln">10</span><span class="rds-com">// ' + escapeHtml(state.editorExtraLine || 'Scroll via trackpad or right-edge wheel') + '</span></div>' +
                '<div><span class="rds-ln">11</span><span class="rds-kw">export const</span> <span class="rds-fn">hingeDeadZonePt</span> = <span class="rds-num">14</span></div>' +
                '<div><span class="rds-ln">12</span><span class="rds-kw">export const</span> <span class="rds-fn">dragLockHoldMs</span> = <span class="rds-num">350</span></div>' +
                '<div><span class="rds-ln">13</span><span class="rds-kw">export const</span> <span class="rds-fn">ledGlowColor</span> = <span class="rds-str">"#3B82F6"</span></div>' +
              '</div>' +
            '</div>' +
            '<div class="rds-clam-status"><span>⎇ main* &nbsp;0 ⚠ 0 ✕ &nbsp;-- INSERT --</span><span data-scroll-readout>' + (state.clamPadMode ? (Math.round((state.clamScroll / 110) * 100) + '% · Pad') : 'Prettier') + '</span></div>' +
          '</div>' +
          '<div class="rds-clam-sim">' +
            '<div class="rds-mini-sim-phone">' +
              '<div class="rds-mini-sim-notch"></div>' +
              '<div class="rds-mini-sim-title" data-sim-title>' + escapeHtml(state.editorTitle) + '</div>' +
              '<div class="rds-mini-sim-sub">Live Simulator</div>' +
              '<div class="rds-mini-sim-dots"><i></i><i></i><i></i></div>' +
            '</div>' +
          '</div>';
      }

      const pinnedAppsClam = [
        { id: 'vscode', title: 'VS Code · index.tsx', icon: '<span style="font-size:11px;font-weight:800;color:#60a5fa">{ }</span>' },
        { id: 'claude', title: 'Claude Code', icon: '<span style="color:#ffb067">' + IC.spark + '</span>' },
        { id: 'ghostty', title: 'Ghostty', icon: '<span style="font-family:var(--rds-mono);font-size:10px;font-weight:700;color:#93b4ff">&gt;_</span>' },
        { id: 'xcode', title: 'Xcode', icon: '<span style="color:#7dd3fc">' + IC.hammer + '</span>' },
        { id: 'safari', title: 'Safari', icon: '<span style="color:#60a5fa">' + IC.safari + '</span>' }
      ];

      const bottomContent = state.clamPadMode
        ? (
          '<div class="rds-deck-shell">' +
            '<div class="rds-deck-strip">' +
              '<div class="rds-deck-strip-left">' +
                '<span class="rds-lang-pill" style="color:#93b4ff;border-color:rgba(92,140,255,0.4)">Trackpad</span>' +
                pinnedAppsClam.map(function (p) {
                  const act = state.clamApp === p.id ? ' is-active' : '';
                  return '<button type="button" class="rds-pinned-app' + act + '" data-action="switch-clam-app" data-app="' + p.id + '" title="' + p.title + '">' + p.icon + '</button>';
                }).join('') +
              '</div>' +
              '<span class="rds-strip-grabber" aria-hidden="true"></span>' +
              '<div class="rds-deck-strip-right">' +
                '<button type="button" class="rds-deck-mode-pill" data-action="toggle-clam-pad" title="Flip back to 6-Row KeyDeck">' + IC.kbd + '<span>KeyDeck</span></button>' +
                '<button type="button" class="rds-strip-icon-btn' + (state.dragLock ? ' is-active' : '') + '" data-action="toggle-drag-lock" title="Toggle 350ms Drag-Lock">' + IC.lock + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="rds-pad-row" style="flex:1;min-height:0">' +
              '<div class="rds-trackpad' + (state.dragLock ? ' is-drag-lock' : '') + '" data-trackpad>' +
                '<div class="rds-pad-hint">↖ Dedicated Clamshell Trackpad<br>Glide cursor on Mac above · Wheel to scroll · Hold 350ms for Drag-Lock</div>' +
                '<div class="rds-pad-halo" data-pad-halo></div>' +
              '</div>' +
              '<div class="rds-scroll-wheel" data-scroll-wheel data-scroll-max="110" title="Drag or wheel vertically to scroll Mac editor">' +
                '<div class="rds-wheel-ticks"></div>' +
                '<div class="rds-wheel-cue">↕</div>' +
              '</div>' +
            '</div>' +
            '<div class="rds-clam-pad-dock">' +
              '<div class="rds-cover-cap">' +
                '<button type="button" class="rds-hb-btn" data-action="toggle-clam-pad" title="Switch to 6-Row KeyDeck">' + IC.kbd + '</button>' +
                '<button type="button" class="rds-hb-btn" data-action="switch-clam-app" data-app="ghostty" title="Ghostty">' + IC.term + '</button>' +
                '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Quick Ask · TypeSafe Jev">' + IC.spark + '</button>' +
              '</div>' +
              '<button type="button" class="rds-big-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Voice / Reflex Mac Mic">' + IC.mic + '</button>' +
              '<div class="rds-cover-cap">' +
                '<button type="button" class="rds-hb-btn" data-key="Enter" title="Return">' + IC.ret + '</button>' +
                '<button type="button" class="rds-hb-btn' + (state.dragLock ? ' is-blue' : '') + '" data-action="toggle-drag-lock" title="Drag-Lock">' + IC.lock + '</button>' +
              '</div>' +
            '</div>' +
          '</div>'
        )
        : renderKeyDeckHtml('clamshell');

      return (
        '<div class="rds-clamshell">' +
          '<div class="rds-clam-top">' +
            topContent +
            (state.clamPadMode ? '<div class="rds-mac-cursor" data-cover-cursor style="left:' + state.coverCursor.x + '%;top:' + state.coverCursor.y + '%">' + IC.macCursor + '</div>' : '') +
            (state.dragLock ? '<button type="button" class="rds-drag-pill" style="top:34px" data-action="release-drag">' + IC.lock + '<span>Tap to let go</span></button>' : '') +
            '<button type="button" class="rds-hud-topright" style="top:8px;right:10px" data-action="toast" data-msg="90° Clamshell · 14pt hinge dead zone">' +
              IC.lock +
              '<span class="rds-hud-clock">12:09</span>' +
              statusRingSvg('rds-hud-ring', false) +
            '</button>' +
            (state.micLive ? (
              '<div class="rds-mic-banner" style="top:10px">' +
                '<span style="color:var(--rds-orange);display:inline-flex">' + IC.mic + '</span>' +
                '<span>Reflex Microphone live</span>' +
                '<span class="rds-wave" style="color:var(--rds-orange)"><i></i><i></i><i></i><i></i><i></i></span>' +
                '<button type="button" class="rds-mic-banner-off" data-action="toggle-mic">Off</button>' +
              '</div>'
            ) : '') +
          '</div>' +
          '<div class="rds-clam-hinge" aria-label="Physical 14px hinge crease"></div>' +
          '<div class="rds-clam-bottom">' + bottomContent + '</div>' +
        '</div>'
      );
    }

    function renderCoverTrackpadScene() {
      const codeLines = [
        '<span class="rds-ln">01</span><span class="rds-kw">import</span> SwiftUI',
        '<span class="rds-ln">02</span><span class="rds-kw">struct</span> <span class="rds-typ">DuoPostureEngine</span> {',
        '<span class="rds-ln">03</span>  <span class="rds-kw">static let</span> creaseDeadZone: <span class="rds-typ">CGFloat</span> = <span class="rds-num">14</span>',
        '<span class="rds-ln">04</span>  <span class="rds-kw">static let</span> resizeDebounceMs = <span class="rds-num">250</span>',
        '<span class="rds-ln">05</span>  <span class="rds-kw">var</span> scrollWheelActive = <span class="rds-kw">true</span>',
        '<span class="rds-ln">06</span>  <span class="rds-kw">func</span> <span class="rds-fn">applyHingeAngle</span>(_ deg: <span class="rds-typ">Double</span>) {',
        '<span class="rds-ln">07</span>    <span class="rds-kw">switch</span> deg {',
        '<span class="rds-ln">08</span>    <span class="rds-kw">case</span> <span class="rds-num">0</span>..&lt;<span class="rds-num">30</span>: setPosture(.coverPad)',
        '<span class="rds-ln">09</span>    <span class="rds-kw">case</span> <span class="rds-num">65</span>...<span class="rds-num">135</span>: setPosture(.clamshell90)',
        '<span class="rds-ln">10</span>    <span class="rds-kw">default</span>: setPosture(.unfoldedFlat)',
        '<span class="rds-ln">11</span>    }',
        '<span class="rds-ln">12</span>  }',
        '<span class="rds-ln">13</span>  <span class="rds-com">// Machined right-edge scroll wheel</span>',
        '<span class="rds-ln">14</span>  <span class="rds-kw">func</span> <span class="rds-fn">emitWheelDelta</span>(_ dy: <span class="rds-typ">CGFloat</span>) {',
        '<span class="rds-ln">15</span>    voxlBridge.<span class="rds-fn">scroll</span>(dx: <span class="rds-num">0</span>, dy: dy)',
        '<span class="rds-ln">16</span>  }',
        '<span class="rds-ln">17</span>}'
      ].map(function (l) { return '<div>' + l + '</div>'; }).join('');

      const beadPending = state.peekStatus === 'pending';
      return (
        '<div class="rds-cover-pad-view">' +
          '<div class="rds-cover-mac-top rds-wallpaper-sequoia">' +
            '<div class="rds-mac-menubar" style="height:20px;font-size:9.5px">' +
              '<div class="rds-mac-menu-left"><span style="display:inline-flex;align-items:center">' + IC.apple + '</span><span class="rds-mac-menu-app">Xcode</span><span class="rds-mac-menu-item">Mac Studio</span></div>' +
              '<div class="rds-mac-menu-right"><span>Cover 5.4″</span></div>' +
            '</div>' +
            '<div class="rds-cover-code-scroll">' +
              '<div class="rds-mac-titlebar" style="height:22px;font-size:9.5px;padding-right:48px"><span class="rds-traffic"><i></i><i></i><i></i></span><span>DuoPostureEngine.swift</span><span style="opacity:.55" data-scroll-readout>' + Math.round((state.coverScroll / 150) * 100) + '%</span></div>' +
              '<div style="flex:1;overflow:hidden;position:relative">' +
                '<div class="rds-cover-code-inner" data-cover-code style="transform:translateY(-' + state.coverScroll + 'px)">' + codeLines + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="rds-mac-cursor" data-cover-cursor style="left:' + state.coverCursor.x + '%;top:' + state.coverCursor.y + '%">' + IC.macCursor + '</div>' +
            '<button type="button" class="rds-hud-topright" style="top:22px;right:8px" data-action="toast" data-msg="Cover 5.4″ · 8 ms LAN">' +
              '<span class="rds-hud-clock">09:41</span>' +
              statusRingSvg('rds-hud-ring', true) +
            '</button>' +
            (state.dragLock ? '<button type="button" class="rds-drag-pill" data-action="release-drag">' + IC.lock + '<span>Tap to let go</span></button>' : '') +
          '</div>' +

          '<div class="rds-cover-pad-bottom">' +
            '<div class="rds-pad-row">' +
              '<div class="rds-trackpad' + (state.dragLock ? ' is-drag-lock' : '') + '" data-trackpad>' +
                '<div class="rds-pad-hint">One-Handed Trackpad<br>Glide cursor · Hold 350ms to drag</div>' +
                '<div class="rds-pad-halo" data-pad-halo></div>' +
              '</div>' +
              '<div class="rds-scroll-wheel" data-scroll-wheel title="Drag or wheel vertically to scroll Mac">' +
                '<div class="rds-wheel-ticks"></div>' +
                '<div class="rds-wheel-cue">↕</div>' +
              '</div>' +
            '</div>' +
            '<div class="rds-cover-dock">' +
              '<div class="rds-cover-cap">' +
                '<button type="button" class="rds-hb-btn" data-action="goto-stage" data-target="duo-clamshell" title="Open Clamshell KeyDeck">' + IC.kbd + '</button>' +
                '<button type="button" class="rds-hb-btn" data-action="goto-stage" data-target="duo-remote" title="Unfold to 7.6″">' + IC.display + '</button>' +
                '<button type="button" class="rds-agent-bead-btn' + (beadPending ? '' : ' is-clear') + '" data-action="goto-stage" data-target="duo-workspace"><span class="rds-bead ' + (beadPending ? 'is-asking' : 'is-working') + '"></span><span>' + (beadPending ? '1' : '4') + '</span></button>' +
              '</div>' +
              '<button type="button" class="rds-big-mic' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Voice / Reflex Mac Mic">' + IC.mic + '</button>' +
              '<div class="rds-cover-cap">' +
                '<button type="button" class="rds-hb-btn" data-action="toast" data-msg="Sent Return (↩) to Mac Studio">' + IC.ret + '</button>' +
                '<button type="button" class="rds-hb-btn" data-action="toggle-drag-lock" style="font-size:12px" title="Toggle Drag-Lock">⌘</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    /* iPhone 18 Pro Scenes */
    function renderProTabBar(active) {
      return (
        '<div class="rds-pro-tabbar">' +
          '<button type="button" class="rds-pro-tab' + (active === 'agents' ? ' is-active' : '') + '" data-action="goto-stage" data-target="pro-agents">' + IC.agents + '<span>Agents</span></button>' +
          '<button type="button" class="rds-pro-tab' + (active === 'terminal' ? ' is-active' : '') + '" data-action="goto-stage" data-target="pro-terminal">' + IC.term + '<span>Term</span></button>' +
          '<button type="button" class="rds-pro-tab' + (active === 'dictation' ? ' is-active' : '') + '" data-action="goto-stage" data-target="pro-dictation">' + IC.mic + '<span>Voice</span></button>' +
          '<button type="button" class="rds-pro-tab' + (active === 'remote' ? ' is-active' : '') + '" data-action="goto-stage" data-target="pro-remote">' + IC.display + '<span>Macs</span></button>' +
        '</div>'
      );
    }

    function renderProAgentsScene() {
      return (
        '<div class="rds-pro-shell">' +
          renderIosStatusBar() +
          '<div style="flex:1;min-height:0;display:flex">' + renderAgentRailHtml(true) + '</div>' +
          renderProTabBar('agents') +
        '</div>'
      );
    }

    function renderProTerminalScene() {
      return (
        '<div class="rds-pro-shell">' +
          renderIosStatusBar() +
          '<div style="flex:1;min-height:0;display:flex">' + renderTerminalPaneHtml(false) + '</div>' +
          '<div class="rds-pro-deck-wrap">' + renderKeyDeckHtml('portrait') + '</div>' +
        '</div>'
      );
    }

    function renderProDictationScene() {
      const phrases = DICTATION_PHRASES[state.dictLang] || DICTATION_PHRASES.English;
      const curPhrase = phrases[state.dictIdx % phrases.length];
      const displaySnippet = curPhrase.length > 34 ? '…' + curPhrase.slice(-33) : curPhrase;

      return (
        '<div class="rds-pro-shell">' +
          renderIosStatusBar() +
          '<div style="flex:1;min-height:0;display:flex">' + renderTerminalPaneHtml(false) + '</div>' +
          '<div class="rds-dictation-area">' +
            (state.dictListening
              ? '<div class="rds-dict-pill">' +
                  '<span class="rds-wave" style="color:#8cb6ff"><i></i><i></i><i></i><i></i></span>' +
                  '<button type="button" class="rds-dict-text" style="text-align:left" data-action="dict-next-phrase" title="Click to cycle spoken prompt">' + escapeHtml(displaySnippet) + '</button>' +
                  '<button type="button" class="rds-dict-lang" data-action="dict-lang">' + state.dictLang + '</button>' +
                '</div>'
              : '<button type="button" class="rds-dict-pill" style="width:100%;justify-content:center;gap:8px" data-action="dict-restart">' +
                  IC.mic + '<span style="font-size:12px;font-weight:600">Tap to dictate another prompt to Claude Code</span>' +
                '</button>') +
          '</div>' +
          '<div class="rds-pro-deck-wrap">' + renderKeyDeckHtml('dictation') + '</div>' +
        '</div>'
      );
    }

    function renderProRemoteScene() {
      const beadPending = state.peekStatus === 'pending';
      return (
        '<div class="rds-pro-shell">' +
          '<div style="position:relative;height:330px;flex-shrink:0;overflow:hidden;border-bottom:1px solid rgba(255,255,255,0.12)" class="rds-wallpaper-sequoia">' +
            renderIosStatusBar() +
            '<div class="rds-mac-win is-focused" style="left:12px;right:12px;top:52px;height:218px">' +
              '<div class="rds-mac-titlebar"><span class="rds-traffic"><i></i><i></i><i></i></span><span>ghostty — claude[tom]</span><span class="rds-bead is-working" style="width:7px;height:7px"></span></div>' +
              '<div class="rds-mac-win-body" style="font-size:10.5px">' +
                '<div class="rds-tl-line rds-tl-prompt">$ claude --profile tom</div>' +
                '<div class="rds-tl-line rds-tl-green">✓ Connected to Mac Studio M3 Ultra</div>' +
                '<div class="rds-tl-line rds-tl-blue">● Portrait Remote Mac · Match shape</div>' +
                '<div class="rds-tl-line"><span class="rds-tl-prompt">&gt; </span><span data-term-draft>' + escapeHtml(state.terminalDraft) + '</span><span class="rds-cursor"></span></div>' +
              '</div>' +
            '</div>' +
            '<div class="rds-mac-cursor" data-cover-cursor style="left:' + state.coverCursor.x + '%;top:' + state.coverCursor.y + '%">' + IC.macCursor + '</div>' +
            '<div style="position:absolute;bottom:8px;left:12px;right:12px;display:flex;align-items:center;justify-content:space-between;padding:5px 10px;border-radius:999px;background:rgba(24,27,36,0.78);border:1px solid rgba(255,255,255,0.16);font-size:11px">' +
              '<span style="display:inline-flex;align-items:center;gap:6px">' + IC.display + '<strong>Mac Studio</strong></span>' +
              '<button type="button" class="rds-agent-bead-btn' + (beadPending ? '' : ' is-clear') + '" data-action="goto-stage" data-target="pro-agents"><span class="rds-bead ' + (beadPending ? 'is-asking' : 'is-working') + '"></span><span>' + (beadPending ? '1' : '4') + '</span></button>' +
            '</div>' +
            (state.micLive ? '<div class="rds-mic-banner" style="top:46px;font-size:10px"><span style="color:var(--rds-orange);display:inline-flex">' + IC.mic + '</span><span>Reflex Mic live</span><span class="rds-wave" style="color:var(--rds-orange)"><i></i><i></i><i></i></span></div>' : '') +
            (state.dragLock ? '<button type="button" class="rds-drag-pill" style="top:46px" data-action="release-drag">' + IC.lock + '<span>Tap to let go</span></button>' : '') +
          '</div>' +

          (state.proRemoteKbd
            ? '<div class="rds-pro-deck-wrap" style="flex:1;height:auto;padding-top:8px">' + renderKeyDeckHtml('portrait') + '</div>'
            : '<div style="flex:1;padding:10px 10px 18px;display:flex;position:relative">' +
                '<div class="rds-trackpad' + (state.dragLock ? ' is-drag-lock' : '') + '" data-trackpad style="flex:1">' +
                  '<div class="rds-pad-hint">Portrait Matte Trackpad<br>Glide cursor · Hold 350ms for Drag-Lock</div>' +
                  '<div class="rds-pad-halo" data-pad-halo></div>' +
                  '<div class="rds-pro-pad-corners">' +
                    '<button type="button" class="rds-corner-fab" data-action="toggle-pro-remote-kbd" title="Raise 5-Row KeyDeck">' + IC.kbd + '</button>' +
                    '<button type="button" class="rds-corner-fab' + (state.micLive ? ' is-orange' : '') + '" data-action="toggle-mic" title="Toggle Mac Microphone">' + IC.mic + '</button>' +
                  '</div>' +
                '</div>' +
              '</div>') +
        '</div>'
      );
    }

    function renderScene() {
      const meta = getStageMeta(state.stage);
      const prevPosture = state.lastPosture;
      if (prevPosture && prevPosture !== meta.posture) {
        triggerUnfoldRefraction(prevPosture, meta.posture);
      }
      state.lastPosture = meta.posture;
      elDevice.setAttribute('data-posture', meta.posture);

      let html = '';
      switch (state.stage) {
        case 'duo-home': html = renderHomeScene(false); break;
        case 'duo-workspace': html = renderDuoWorkspaceScene(); break;
        case 'duo-remote': html = renderRemoteMacScene(); break;
        case 'duo-clamshell': html = renderClamshellScene(); break;
        case 'duo-cover-pad': html = renderCoverTrackpadScene(); break;
        case 'pro-home': html = renderHomeScene(true); break;
        case 'pro-agents': html = renderProAgentsScene(); break;
        case 'pro-terminal': html = renderProTerminalScene(); break;
        case 'pro-dictation': html = renderProDictationScene(); break;
        case 'pro-remote': html = renderProRemoteScene(); break;
        default: html = renderHomeScene(false);
      }
      elViewport.innerHTML = html;
      renderToastOnly();
      renderControls();
      renderCaption();
      updateResponsiveScale();
      bindDynamicInteractions();
    }

    /* ----------------------------------------------------------------------
       Live Key Input Engine (Electric-Blue #3B82F6 LED Bloom + Live Editing)
       ---------------------------------------------------------------------- */
    const SHIFT_MAP = {
      '`': '~', '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
      '-': '_', '=': '+', '[': '{', ']': '}', '\\': '|', ';': ':', "'": '"', ',': '<', '.': '>', '/': '?'
    };

    function flashKeyEl(keyId) {
      state.lastLitKey = keyId;
      const escId = keyId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const el = elViewport.querySelector('[data-key="' + escId + '"]');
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
      const log = state.terminalLog[state.activeAgent] || state.terminalLog.claude;
      if (!clean) return;
      log.push({ cls: 'rds-tl-prompt', text: '> ' + clean });
      if (clean.indexOf('stream') !== -1) {
        log.push({ cls: 'rds-tl-green', text: '✓ Opening voxl stream to Mac Studio…' });
        state.terminalDraft = '';
        renderScene();
        if (state.device === 'duo') setTimeout(function () { setStage('duo-remote'); }, 350);
        return;
      }
      if (clean.indexOf('git') !== -1) {
        log.push({ cls: 'rds-tl-green', text: '## main...origin/main · M ios/KeyDeckView.swift' });
      } else if (clean.indexOf('test') !== -1) {
        log.push({ cls: 'rds-tl-green', text: '✓ Executed 24 tests, with 0 failures (1.4s)' });
      } else {
        log.push({ cls: 'rds-tl-blue', text: '● Claude Code applied change · ready for preview' });
      }
      if (log.length > 10) log.splice(0, log.length - 10);
      state.terminalDraft = '';
      renderScene();
      const tb = elViewport.querySelector('[data-term-body]');
      if (tb) tb.scrollTop = tb.scrollHeight;
    }

    function handleVirtualKey(keyId) {
      flashKeyEl(keyId);

      if (keyId === 'Fn') {
        state.fnActive = !state.fnActive;
        renderScene();
        return;
      }
      if (keyId === 'Shift' || keyId === 'ShiftR') {
        state.shiftActive = !state.shiftActive;
        renderScene();
        return;
      }
      if (keyId === 'CapsLock') {
        state.capsActive = !state.capsActive;
        renderScene();
        return;
      }
      if (keyId === 'Control' || keyId === 'Alt' || keyId === 'Meta') {
        state.modActive[keyId] = !state.modActive[keyId];
        renderScene();
        return;
      }
      if (keyId === 'Escape') {
        if (state.spotlightOpen) { state.spotlightOpen = false; renderScene(); return; }
        showToast('Sent Escape (esc)');
        return;
      }
      if (/^F\d+$/.test(keyId)) {
        const labels = { F3: 'Mission Control', F4: 'Spotlight', F5: 'Dictation', F6: 'Focus', F10: 'Mute', F11: 'Volume −', F12: 'Volume +' };
        showToast(state.fnActive ? ('Sent ' + keyId) : (labels[keyId] || keyId));
        return;
      }
      if (keyId.indexOf('Arrow') === 0) {
        showToast('Cursor ' + keyId.replace('Arrow', ''));
        return;
      }

      const editingCode = (state.stage === 'duo-clamshell' && (state.clamApp === 'vscode' || state.clamApp === 'xcode' || state.clamApp === 'safari')) ||
        (state.stage === 'duo-remote' && state.activeMacWin === 'vscode');

      let ch = '';
      if (keyId === 'Backspace') {
        if (editingCode) {
          state.editorTitle = state.editorTitle.slice(0, -1);
          updateLiveTextNodes();
        } else {
          state.terminalDraft = state.terminalDraft.slice(0, -1);
          updateLiveTextNodes();
        }
        return;
      }
      if (keyId === 'Enter') {
        if (editingCode) {
          state.editorExtraLine = 'saved "' + (state.editorTitle || 'Duo Remote') + '" · 60fps';
          showToast('Saved & hot-reloaded iOS Simulator');
          renderScene();
        } else {
          executeTerminalCommand(state.terminalDraft || 'reflex status');
        }
        return;
      }
      if (keyId === 'Tab') {
        ch = '  ';
      } else if (keyId.length === 1) {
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
          renderScene();
          flashKeyEl(keyId);
        } else {
          updateLiveTextNodes();
        }
      }
    }

    function updateLiveTextNodes() {
      elViewport.querySelectorAll('[data-live-title]').forEach(function (n) { n.textContent = state.editorTitle; });
      elViewport.querySelectorAll('[data-sim-title]').forEach(function (n) { n.textContent = state.editorTitle || 'Duo Remote'; });
      elViewport.querySelectorAll('[data-term-draft]').forEach(function (n) { n.textContent = state.terminalDraft; });
    }

    function handlePeekDecision(decision) {
      if (decision === 'reject') {
        state.peekStatus = 'rejected';
        state.terminalLog.codex.push({ cls: 'rds-tl-amber', text: '✕ Rejected · ready for steer prompt' });
        state.activeAgent = 'codex';
        state.remotePeekOpen = false;
        showToast('codex[work] paused for steering');
        renderScene();
        return;
      }
      state.peekStatus = 'running';
      state.activeAgent = 'codex';
      state.remotePeekOpen = false;
      state.terminalLog.codex.push({
        cls: 'rds-tl-green',
        text: decision === 'session' ? '✓ Allowed for session · launching xcodebuild test…' : '✓ Allowed once · launching xcodebuild test…'
      });
      showToast(decision === 'session' ? 'Allowed codex[work] for session' : 'Allowed codex[work] once');
      renderScene();
      setTimeout(function () {
        if (state.peekStatus !== 'running') return;
        state.peekStatus = 'done';
        state.terminalLog.codex.push({ cls: 'rds-tl-green', text: '✓ ReflexiOSUITests: 24/24 passed (1.8s)' });
        renderScene();
      }, 1250);
    }

    /* ----------------------------------------------------------------------
       High-Frequency 60fps Surface Bindings (Cursor, Zoom Ruler, Trackpad, Wheel)
       ---------------------------------------------------------------------- */
    function bindDynamicInteractions() {
      // 1. Live macOS Pointer Tracking on Unfolded Remote Mac
      const remoteSurf = elViewport.querySelector('[data-remote-surface]');
      const macCursor = elViewport.querySelector('[data-mac-cursor]');
      if (remoteSurf && macCursor) {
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
      }

      // 2. Draggable Camera-Style Zoom Scrubber
      const zoomTrack = elViewport.querySelector('[data-zoom-track]');
      const zoomThumb = elViewport.querySelector('[data-zoom-thumb]');
      const zoomVal = elViewport.querySelector('[data-zoom-val]');
      const macCanvas = elViewport.querySelector('[data-mac-canvas]');
      if (zoomTrack && zoomThumb && macCanvas) {
        let draggingZoom = false;
        const applyZoomAt = function (clientX) {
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
          draggingZoom = true;
          zoomTrack.setPointerCapture && zoomTrack.setPointerCapture(e.pointerId);
          applyZoomAt(e.clientX);
        });
        zoomTrack.addEventListener('pointermove', function (e) {
          if (!draggingZoom) return;
          applyZoomAt(e.clientX);
        });
        zoomTrack.addEventListener('pointerup', function () { draggingZoom = false; });
      }

      // 3. Trackpad Cursor Glide + Blue 44px Contact Halo + 350ms Drag-Lock
      const pad = elViewport.querySelector('[data-trackpad]');
      const halo = elViewport.querySelector('[data-pad-halo]');
      const coverCursor = elViewport.querySelector('[data-cover-cursor]');
      if (pad && halo) {
        let holdTimer = null;
        let lastX = null;
        let lastY = null;
        let down = false;
        const moveHalo = function (e) {
          const r = pad.getBoundingClientRect();
          const x = Math.max(12, Math.min(r.width - 12, e.clientX - r.left));
          const y = Math.max(12, Math.min(r.height - 12, e.clientY - r.top));
          halo.style.left = x + 'px';
          halo.style.top = y + 'px';
          halo.classList.add('is-visible');
          if (coverCursor && lastX !== null) {
            const dx = (e.clientX - lastX) * 0.42;
            const dy = (e.clientY - lastY) * 0.48;
            state.coverCursor.x = Math.max(8, Math.min(90, state.coverCursor.x + dx));
            state.coverCursor.y = Math.max(16, Math.min(88, state.coverCursor.y + dy));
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
            renderScene();
            return;
          }
          holdTimer = setTimeout(function () {
            if (!down) return;
            state.dragLock = true;
            showToast('Drag-Lock engaged · Lift & glide');
            renderScene();
          }, 350);
        });
        pad.addEventListener('pointermove', function (e) {
          if (down) {
            if (holdTimer && Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY) > 6) {
              clearTimeout(holdTimer);
              holdTimer = null;
            }
            moveHalo(e);
          } else {
            // Gentle hover glide so desktop visitors immediately feel the trackpad!
            moveHalo(e);
          }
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
        // 2-finger / mouse-wheel scrolling directly on the trackpad scrolls the Mac code view!
        const codeForPad = elViewport.querySelector('[data-cover-code]');
        const readoutForPad = elViewport.querySelector('[data-scroll-readout]');
        if (codeForPad) {
          pad.addEventListener('wheel', function (e) {
            e.preventDefault();
            yieldTour();
            const isClam = state.stage === 'duo-clamshell';
            const maxS = isClam ? 110 : 150;
            const cur = isClam ? state.clamScroll : state.coverScroll;
            const next = Math.max(0, Math.min(maxS, cur + e.deltaY * 0.45));
            if (isClam) state.clamScroll = next;
            else state.coverScroll = next;
            codeForPad.style.transform = 'translateY(-' + next.toFixed(1) + 'px)';
            if (readoutForPad) readoutForPad.textContent = Math.round((next / maxS) * 100) + (isClam ? '% · Pad' : '%');
          }, { passive: false });
        }
      }

      // 4. Machined Right-Edge Vertical Scroll Wheel (Cover + Clamshell Trackpad)
      const wheel = elViewport.querySelector('[data-scroll-wheel]');
      const codeInner = elViewport.querySelector('[data-cover-code]');
      const scrollReadout = elViewport.querySelector('[data-scroll-readout]');
      if (wheel && codeInner) {
        const isClamWheel = state.stage === 'duo-clamshell';
        const maxScroll = Number(wheel.getAttribute('data-scroll-max')) || (isClamWheel ? 110 : 150);
        let draggingWheel = false;
        let startY = 0;
        let startScroll = 0;
        const applyScroll = function (val) {
          const clamped = Math.max(0, Math.min(maxScroll, val));
          if (isClamWheel) state.clamScroll = clamped;
          else state.coverScroll = clamped;
          codeInner.style.transform = 'translateY(-' + clamped.toFixed(1) + 'px)';
          if (scrollReadout) scrollReadout.textContent = Math.round((clamped / maxScroll) * 100) + (isClamWheel ? '% · Pad' : '%');
        };
        wheel.addEventListener('pointerdown', function (e) {
          yieldTour();
          draggingWheel = true;
          startY = e.clientY;
          startScroll = isClamWheel ? state.clamScroll : state.coverScroll;
          wheel.classList.add('is-active');
          wheel.setPointerCapture && wheel.setPointerCapture(e.pointerId);
        });
        wheel.addEventListener('pointermove', function (e) {
          if (!draggingWheel) return;
          applyScroll(startScroll + (e.clientY - startY) * 1.15);
        });
        const endWheel = function () {
          draggingWheel = false;
          wheel.classList.remove('is-active');
        };
        wheel.addEventListener('pointerup', endWheel);
        wheel.addEventListener('pointercancel', endWheel);
        wheel.addEventListener('wheel', function (e) {
          e.preventDefault();
          yieldTour();
          wheel.classList.add('is-active');
          const cur = isClamWheel ? state.clamScroll : state.coverScroll;
          applyScroll(cur + e.deltaY * 0.45);
          setTimeout(function () { wheel.classList.remove('is-active'); }, 220);
        }, { passive: false });
      }
    }

    /* ----------------------------------------------------------------------
       Event Delegation & State Navigation
       ---------------------------------------------------------------------- */
    function setDevice(dev) {
      const next = dev === 'pro' ? 'pro' : 'duo';
      if (state.device === next) return;
      state.device = next;
      state.stage = STAGES[next][0].id;
      renderScene();
    }

    function setStage(stageId) {
      const targetDevice = stageId.indexOf('pro-') === 0 ? 'pro' : 'duo';
      state.device = targetDevice;
      state.stage = stageId;
      state.launching = false;
      renderScene();
    }

    function launchReflexAnimated() {
      state.launching = true;
      renderScene();
      setTimeout(function () {
        state.launching = false;
        setStage(state.device === 'pro' ? 'pro-agents' : 'duo-workspace');
      }, 210);
    }

    root.addEventListener('click', function (e) {
      const tourBtn = e.target.closest('[data-action="toggle-tour"]');
      if (tourBtn) {
        if (state.tourRunning) pauseTour(true);
        else playTour();
        return;
      }

      // Any other manual interaction immediately yields Auto-tour
      yieldTour();

      const devBtn = e.target.closest('[data-device]');
      if (devBtn) {
        setDevice(devBtn.getAttribute('data-device'));
        return;
      }

      const stageBtn = e.target.closest('[data-stage]');
      if (stageBtn) {
        setStage(stageBtn.getAttribute('data-stage'));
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
        case 'launch-reflex':
          launchReflexAnimated();
          break;
        case 'demo-app':
          showToast('Tap Reflex to launch the interactive demo');
          break;
        case 'goto-remote':
          setStage(state.device === 'pro' ? 'pro-remote' : 'duo-remote');
          break;
        case 'goto-stage':
          setStage(actEl.getAttribute('data-target'));
          break;
        case 'select-agent':
          state.activeAgent = actEl.getAttribute('data-agent');
          if (state.stage === 'pro-agents') setStage('pro-terminal');
          else renderScene();
          break;
        case 'filter-agents':
          state.agentFilter = actEl.getAttribute('data-filter');
          renderScene();
          break;
        case 'peek-decision':
          handlePeekDecision(actEl.getAttribute('data-decision'));
          break;
        case 'reset-peek':
          state.peekStatus = 'pending';
          state.terminalLog.codex = [
            { cls: 'rds-tl-prompt', text: 'reflex@Mac-Studio ~/VCS/reflex $ codex --profile work' },
            { cls: 'rds-tl-amber', text: '⏳ Waiting for permission: xcodebuild test -scheme ReflexiOS' }
          ];
          renderScene();
          break;
        case 'quick-cmd':
          executeTerminalCommand(actEl.getAttribute('data-cmd'));
          break;
        case 'focus-win':
          state.activeMacWin = actEl.getAttribute('data-win');
          renderScene();
          break;
        case 'cycle-display':
          state.displayPresetIdx = (state.displayPresetIdx + 1) % DISPLAY_PRESETS.length;
          showToast('Virtual Display · ' + DISPLAY_PRESETS[state.displayPresetIdx]);
          renderScene();
          break;
        case 'toggle-zoom':
          if (state.remoteZoom > 1.02 || state.zoomBarOpen) {
            state.remoteZoom = 1.0;
            state.zoomBarOpen = false;
          } else {
            state.remoteZoom = 2.5;
            state.zoomBarOpen = true;
          }
          renderScene();
          break;
        case 'zoom-fit':
          state.remoteZoom = 1.0;
          state.zoomBarOpen = false;
          showToast('Zoom reset · 100% Fit');
          renderScene();
          break;
        case 'toggle-mic':
          state.micLive = !state.micLive;
          showToast(state.micLive ? 'Reflex Microphone active on Mac Studio' : 'Mac Microphone turned off');
          renderScene();
          break;
        case 'toggle-touch':
          state.touchMode = !state.touchMode;
          showToast(state.touchMode ? 'Direct Touch Mode ON' : 'Screen-as-Trackpad Mode ON');
          renderScene();
          break;
        case 'toggle-remote-kbd':
          state.remoteKbdOpen = !state.remoteKbdOpen;
          renderScene();
          break;
        case 'toggle-remote-peek':
          state.remotePeekOpen = !state.remotePeekOpen;
          renderScene();
          break;
        case 'close-remote-peek':
          state.remotePeekOpen = false;
          renderScene();
          break;
        case 'toggle-telemetry':
          state.telemetryOpen = !state.telemetryOpen;
          renderScene();
          break;
        case 'toggle-expose':
          state.exposeActive = !state.exposeActive;
          renderScene();
          break;
        case 'toggle-spotlight':
          state.spotlightOpen = !state.spotlightOpen;
          renderScene();
          break;
        case 'switch-clam-app':
          state.clamApp = actEl.getAttribute('data-app');
          state.activeMacWin = state.clamApp === 'vscode' ? 'vscode' : 'ghostty';
          renderScene();
          break;
        case 'toggle-fn':
          state.fnActive = !state.fnActive;
          renderScene();
          break;
        case 'toggle-clam-pad':
          state.clamPadMode = !state.clamPadMode;
          renderScene();
          break;
        case 'release-drag':
          state.dragLock = false;
          renderScene();
          break;
        case 'toggle-drag-lock':
          state.dragLock = !state.dragLock;
          renderScene();
          break;
        case 'dict-lang': {
          const langs = Object.keys(DICTATION_PHRASES);
          state.dictLang = langs[(langs.indexOf(state.dictLang) + 1) % langs.length];
          renderScene();
          break;
        }
        case 'dict-next-phrase':
          state.dictIdx += 1;
          renderScene();
          break;
        case 'dict-commit': {
          const phrases = DICTATION_PHRASES[state.dictLang] || DICTATION_PHRASES.English;
          state.terminalDraft = phrases[state.dictIdx % phrases.length];
          state.dictListening = false;
          showToast('Committed to prompt · ready to edit');
          renderScene();
          break;
        }
        case 'dict-submit': {
          const phrases = DICTATION_PHRASES[state.dictLang] || DICTATION_PHRASES.English;
          const p = phrases[state.dictIdx % phrases.length];
          state.dictListening = false;
          state.dictIdx += 1;
          showToast('Committed & sent to Claude Code');
          executeTerminalCommand(p);
          break;
        }
        case 'dict-cancel':
          state.dictListening = false;
          showToast('Dictation cancelled · saved in history');
          renderScene();
          break;
        case 'dict-restart':
          state.dictListening = true;
          state.dictIdx += 1;
          renderScene();
          break;
        case 'toggle-pro-remote-kbd':
          state.proRemoteKbd = !state.proRemoteKbd;
          renderScene();
          break;
        case 'toast':
          showToast(actEl.getAttribute('data-msg') || '');
          break;
      }
    });

    // Yield auto-tour on direct hover/pointer inside device chassis
    elDevice.addEventListener('pointerenter', function () {
      if (state.tourRunning) yieldTour();
    });

    // Physical Keyboard Bridge (works seamlessly when simulator focused or keyboard stage active)
    function onKeyDown(e) {
      const activeTag = document.activeElement && document.activeElement.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey) return;

      const kbdStages = ['duo-clamshell', 'pro-terminal', 'pro-dictation'];
      const hasKbd = kbdStages.indexOf(state.stage) !== -1 ||
        (state.stage === 'duo-remote' && state.remoteKbdOpen) ||
        (state.stage === 'pro-remote' && state.proRemoteKbd);
      if (!hasKbd) return;
      if (document.activeElement !== root && !root.contains(document.activeElement)) return;

      if (e.key === 'Backspace' || e.key === 'Enter' || e.key === 'Escape' || e.key === ' ' || e.key.length === 1) {
        e.preventDefault();
        yieldTour();
        handleVirtualKey(e.key.length === 1 ? e.key.toLowerCase() : e.key);
      }
    }
    global.addEventListener('keydown', onKeyDown);

    /* ----------------------------------------------------------------------
       Gentle Auto-Tour Choreography (Yields Immediately to Manual Control)
       ---------------------------------------------------------------------- */
    function clearTourTimers() {
      state.tourTimers.forEach(clearTimeout);
      state.tourTimers = [];
    }

    function pauseTour(userInitiated) {
      clearTourTimers();
      state.tourRunning = false;
      if (userInitiated) state.tourUserYielded = true;
      renderControls();
    }

    function yieldTour() {
      if (state.tourRunning) pauseTour(true);
    }

    function scheduleTourStep(ms, fn) {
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
      state.tourUserYielded = false;
      renderControls();

      const runCycle = function () {
        if (!state.tourRunning) return;
        // 1. Cover Home → Launch & Unfold
        setStage('duo-home');
        scheduleTourStep(1900, function () { launchReflexAnimated(); });
        // 2. Dual-Pane Agents & Terminal
        scheduleTourStep(4700, function () { setStage('duo-remote'); });
        // 3. Remote Mac + 2.5x Zoom & Orange Mic preview
        scheduleTourStep(6400, function () {
          state.remoteZoom = 1.6;
          state.zoomBarOpen = true;
          renderScene();
        });
        scheduleTourStep(7900, function () {
          state.remoteZoom = 1.0;
          state.zoomBarOpen = false;
          state.micLive = true;
          renderScene();
        });
        // 4. 90° Clamshell KeyDeck + Live LED Keycap Typing → Dedicated Trackpad flip!
        scheduleTourStep(9600, function () {
          state.micLive = false;
          state.clamApp = 'vscode';
          state.clamPadMode = false;
          state.editorTitle = 'Duo ';
          setStage('duo-clamshell');
        });
        ['r', 'e', 'f', 'l', 'e', 'x'].forEach(function (ch, idx) {
          scheduleTourStep(10350 + idx * 220, function () {
            if (state.stage === 'duo-clamshell' && !state.clamPadMode) handleVirtualKey(ch);
          });
        });
        scheduleTourStep(12100, function () {
          if (state.stage === 'duo-clamshell') {
            state.clamPadMode = true;
            renderScene();
          }
        });
        // 5. Folded Cover Trackpad
        scheduleTourStep(14000, function () {
          state.clamPadMode = false;
          state.editorTitle = 'Duo Remote';
          setStage('duo-cover-pad');
        });
        scheduleTourStep(16800, function () {
          if (state.tourRunning) runCycle();
        });
      };

      runCycle();
    }

    // ResizeObserver for crisp zero-clipping responsive scaling
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(function () { updateResponsiveScale(); });
      ro.observe(root);
    }
    const onResize = function () { updateResponsiveScale(); };
    global.addEventListener('resize', onResize);

    // IntersectionObserver to start Auto-tour gently when scrolled into view
    let io = null;
    if (opts.autoTour && !prefersReduced && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting && !state.tourUserYielded && !state.tourRunning) {
            playTour();
          } else if (!entry.isIntersecting && state.tourRunning) {
            pauseTour(false);
          }
        });
      }, { threshold: 0.35 });
      io.observe(root);
    }

    // Initial render
    renderScene();

    const api = {
      setDevice: setDevice,
      setStage: setStage,
      playTour: playTour,
      pauseTour: function () { pauseTour(true); },
      pressKey: handleVirtualKey,
      approvePeek: function (mode) { handlePeekDecision(mode || 'once'); },
      toggleZoom: function (z) {
        if (typeof z === 'number') {
          state.remoteZoom = z;
          state.zoomBarOpen = z > 1.02;
        } else {
          state.remoteZoom = state.remoteZoom > 1.02 ? 1.0 : 2.5;
          state.zoomBarOpen = state.remoteZoom > 1.02;
        }
        renderScene();
      },
      toggleMic: function (v) {
        state.micLive = typeof v === 'boolean' ? v : !state.micLive;
        renderScene();
      },
      toggleRemoteKeyboard: function (v) {
        state.remoteKbdOpen = typeof v === 'boolean' ? v : !state.remoteKbdOpen;
        renderScene();
      },
      toggleRemotePeek: function (v) {
        state.remotePeekOpen = typeof v === 'boolean' ? v : !state.remotePeekOpen;
        renderScene();
      },
      toggleClamPad: function (v) {
        state.clamPadMode = typeof v === 'boolean' ? v : !state.clamPadMode;
        renderScene();
      },
      toggleDragLock: function (v) {
        state.dragLock = typeof v === 'boolean' ? v : !state.dragLock;
        renderScene();
      },
      getState: function () { return Object.assign({}, state); },
      destroy: function () {
        clearTourTimers();
        if (ro) ro.disconnect();
        if (io) io.disconnect();
        global.removeEventListener('resize', onResize);
        global.removeEventListener('keydown', onKeyDown);
        container.innerHTML = '';
        delete container.dataset.rdsMounted;
        delete container._rdsInstance;
      }
    };

    container._rdsInstance = api;
    return api;
  }

  function autoMountAll() {
    const targets = document.querySelectorAll('[data-reflex-duo-sim], #reflex-duo-sim');
    targets.forEach(function (el) {
      if (el.dataset.rdsMounted === '1') return;
      const autoAttr = el.getAttribute('data-auto-tour');
      const devAttr = el.getAttribute('data-device');
      const stageAttr = el.getAttribute('data-stage');
      mountReflexDuoSim(el, {
        autoTour: autoAttr === 'false' ? false : true,
        device: devAttr || 'duo',
        stage: stageAttr || undefined
      });
    });
  }

  global.mountReflexDuoSim = mountReflexDuoSim;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoMountAll);
  } else {
    autoMountAll();
  }
})(typeof window !== 'undefined' ? window : this);
