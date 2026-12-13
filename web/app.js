// Reflex Web & Mobile PWA Controller
// - Cookie + Bearer auth with seamless zero-re-pair upgrade (/api/auth/cookie)
// - Live /ws/state push + resilient fallback polling
// - Real-time /ws/term xterm.js 6.0 controller with optimistic typing & Code Keys OSK
// - First-class Voxl Mac Desktop Streaming tab & Fullscreen Keyboard Lock viewer

(() => {
  const $ = (id) => document.getElementById(id)
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c])
  const store = {
    get: (k, d) => {
      try {
        return localStorage.getItem(k) ?? d
      } catch {
        return d
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v)
      } catch {}
    },
  }

  // ---------- Auth & API ----------
  const qs = new URLSearchParams(location.search)
  let token = qs.get('t') || ''
  if (token) {
    store.set('reflex.token', token)
    history.replaceState(null, '', location.pathname + location.hash)
  } else {
    token = store.get('reflex.token', '')
  }
  const pairCode = qs.get('p')
  let pairError = ''
  if (pairCode) history.replaceState(null, '', location.pathname + location.hash)

  let authed = !!token
  let offline = false
  let state = null
  let stateWs = null
  let stateWsRetry = null

  async function api(path, body) {
    const headers = {'content-type': 'application/json'}
    if (token) headers.authorization = 'Bearer ' + token
    const r = await fetch(path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (r.status === 401) throw new Error('token')
    return r.json()
  }

  async function ensureSessionCookie() {
    if (!token) return
    try {
      await api('/api/auth/cookie', {})
    } catch {}
  }

  // ---------- Themes & Preferences ----------
  const THEMES = {
    'Tokyo Night': [
      '#1a1b26',
      '#c0caf5',
      '#15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5',
    ],
    'Tokyo Night Storm': [
      '#24283b',
      '#c0caf5',
      '#1d202f #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5',
    ],
    'Tokyo Night Day': [
      '#e1e2e7',
      '#3760bf',
      '#e9e9ed #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #6172b0 #a1a6c5 #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #3760bf',
    ],
    'Catppuccin Mocha': [
      '#1e1e2e',
      '#cdd6f4',
      '#45475a #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #bac2de #585b70 #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #a6adc8',
    ],
    'Catppuccin Latte': [
      '#eff1f5',
      '#4c4f69',
      '#5c5f77 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #acb0be #6c6f85 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #bcc0cc',
    ],
    Dracula: [
      '#282a36',
      '#f8f8f2',
      '#21222c #ff5555 #50fa7b #f1fa8c #bd93f9 #ff79c6 #8be9fd #f8f8f2 #6272a4 #ff6e6e #69ff94 #ffffa5 #d6acff #ff92df #a4ffff #ffffff',
    ],
    'Gruvbox Dark': [
      '#1d2021',
      '#ebdbb2',
      '#282828 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #a89984 #928374 #fb4934 #b8bb26 #fabd2f #83a598 #d3869b #8ec07c #ebdbb2',
    ],
    'GitHub Light': [
      '#ffffff',
      '#1f2328',
      '#24292f #cf222e #116329 #4d2d00 #0969da #8250df #1b7c83 #6e7781 #57606a #a40e26 #1a7f37 #633c01 #218bff #a475f9 #3192aa #8c959f',
    ],
  }

  let appearance = store.get('reflex.appearance', 'system')
  let themeName = store.get('reflex.term', 'Auto')
  if (themeName !== 'Auto' && !THEMES[themeName]) themeName = 'Auto'
  let fontSize = Number(store.get('reflex.fs', '12')) || 12
  let kbdScale = store.get('reflex.kbdScale', 'normal')
  let kbdHaptics = store.get('reflex.haptics', '1') !== '0'
  let kbdPreview = store.get('reflex.preview', '1') !== '0'
  let kbdRepeat = store.get('reflex.repeat', '1') !== '0'
  let kbdDynamicZones = store.get('reflex.dynamicZones', '1') !== '0'
  let streamMode = qs.get('stream') || store.get('reflex.stream', 'auto')
  if (!['auto', 'split', 'single', 'screen', 'bytes', 'raw'].includes(streamMode)) streamMode = 'auto'
  if (streamMode === 'screen' || streamMode === 'split') streamMode = 'auto'
  let optimisticEcho = store.get('reflex.echo', '1') !== '0'
  let scaleObserver = store.get('reflex.scaleObs', '1') !== '0'

  const mq = matchMedia('(prefers-color-scheme: dark)')
  const isDark = () => appearance === 'dark' || (appearance === 'system' && mq.matches)
  const termTheme = () => THEMES[themeName === 'Auto' ? (isDark() ? 'Tokyo Night' : 'Tokyo Night Day') : themeName]
  const isLightHex = (hex) => {
    const n = parseInt(hex.slice(1), 16)
    return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6
  }

  // ---------- App Navigation & View State ----------
  let activeTab = 'agents' // 'agents' | 'feed' | 'desktops' | 'settings'
  let filterMachine = 'all'
  let filterStatus = 'all'
  let filterHarness = 'all'
  let filtersScrollLeft = 0
  let filtersTouching = false
  let filtersPendingHtml = null
  let agentsMounted = false
  let searchQuery = ''

  // Harness logo assets served from /logos/<kind>.png (exact match to macOS HarnessLogo)
  const KNOWN_LOGOS = new Set(['claude', 'codex', 'agy', 'pi', 'pi-fabric', 'amp', 'grok', 'opencode'])
  const LOGO_FILES = {'pi-fabric': 'pi'}
  const MONO_LOGOS = new Set(['grok', 'opencode'])
  function baseHarness(kind) {
    return String(kind || '')
      .toLowerCase()
      .split('[')[0]
      .trim()
  }
  function harnessLogoTile(kind, small = false) {
    const k = baseHarness(kind)
    if (!KNOWN_LOGOS.has(k)) return ''
    const file = LOGO_FILES[k] || k
    const mono = MONO_LOGOS.has(k) ? ' mono' : ''
    return `<span class="hlogo${small ? ' sm' : ''}"><img class="${mono.trim()}" src="/logos/${file}.png" alt="${esc(k)}" loading="lazy"></span>`
  }
  function harnessPillImg(kind) {
    const k = baseHarness(kind)
    if (!KNOWN_LOGOS.has(k)) return ''
    const file = LOGO_FILES[k] || k
    const mono = MONO_LOGOS.has(k) ? ' mono' : ''
    return `<img class="plogo${mono}" src="/logos/${file}.png" alt="">`
  }
  function macHardwareSvg(d) {
    const hay = `${d.name || ''} ${d.host || ''} ${d.model || ''}`.toLowerCase()
    if (hay.includes('mini')) {
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="8" rx="2.5"/><circle cx="17.5" cy="12" r="0.8" fill="currentColor"/><path d="M6 12h4"/></svg>`
    }
    return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 19h20"/></svg>`
  }

  let openPane = ''
  let oskOpen = false
  let termCtrl = null
  let oskCtrl = null
  let lastNonFeedTab = 'agents'
  const navEpoch = Date.now()
  let historyDepth = 0
  let navBackInFlight = false
  let navBackResetTimer = null

  let docReaderOpen = false

  function hasFeedOverlay() {
    if (feedRepliesOpen.size > 0) return true
    if (docReaderOpen) return true
    if ($('mediaLightbox') && !$('mediaLightbox').hidden) return true
    return false
  }

  function desiredNavDepth() {
    const feedBase = activeTab === 'feed' ? 1 : 0
    if (openPane) {
      if (!oskOpen) return feedBase + 1
      if (!$('kbdSheet').hidden) return feedBase + 3
      return feedBase + 2
    }
    if (feedBase === 1) {
      return hasFeedOverlay() ? 2 : 1
    }
    return 0
  }

  function syncNavHistory() {
    if (typeof history?.pushState !== 'function') return
    const desired = desiredNavDepth()
    if (navBackInFlight) return
    if (historyDepth < desired) {
      for (let d = historyDepth + 1; d <= desired; d++) {
        const view = openPane ? (d === (activeTab === 'feed' ? 2 : 1) ? 'session' : d === (activeTab === 'feed' ? 3 : 2) ? 'osk' : 'kbdSheet') : d === 1 ? 'feed' : 'feedOverlay'
        history.pushState({reflexDepth: d, reflexEpoch: navEpoch, view, pane: openPane || ''}, '')
      }
      historyDepth = desired
    } else if (historyDepth > desired) {
      const delta = desired - historyDepth
      if (typeof history.go === 'function') {
        navBackInFlight = true
        clearTimeout(navBackResetTimer)
        navBackResetTimer = setTimeout(() => {
          navBackInFlight = false
          historyDepth = desiredNavDepth()
        }, 400)
        history.go(delta)
      } else {
        historyDepth = desired
      }
    } else if (openPane && desired === (activeTab === 'feed' ? 2 : 1) && typeof history.replaceState === 'function') {
      history.replaceState({reflexDepth: desired, reflexEpoch: navEpoch, view: 'session', pane: openPane}, '')
    }
  }
  let termState = {owner: 'none', mode: 'observer', ptyCols: 80, ptyRows: 24, gen: 0, macOpen: false, scaleObserver}
  let termConn = {live: false, label: ''}

  // Dynamic device posture detection (seamless Honor Magic / Android Desktop Mode transfer)
  const finePointerMq = matchMedia('(pointer: fine) and (hover: hover)')
  const wideViewportMq = matchMedia('(min-width: 760px)')
  let lastPosture = ''
  function syncDevicePosture(hintPointer) {
    const isDesktop = (finePointerMq.matches || hintPointer === 'mouse') && (wideViewportMq.matches || window.innerWidth >= 760)
    const next = isDesktop ? 'desktop' : 'handheld'
    if (next !== lastPosture) {
      lastPosture = next
      document.documentElement.dataset.posture = next
      if (openPane) setTimeout(() => termCtrl?.refit(), 80)
    }
  }
  syncDevicePosture()
  finePointerMq.addEventListener?.('change', () => syncDevicePosture())
  wideViewportMq.addEventListener?.('change', () => syncDevicePosture())
  window.addEventListener('resize', () => syncDevicePosture())
  window.addEventListener('orientationchange', () => setTimeout(() => syncDevicePosture(), 150))
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse' || e.pointerType === 'touch') syncDevicePosture(e.pointerType)
    },
    {capture: true, passive: true},
  )

  // For You Feed state
  const FEED_POS_KEY = 'reflex.feed.pos'
  const VALID_FEED_SUBTABS = new Set(['forYou', 'all', 'resolved'])
  let feedData = null
  let feedLoading = false
  let lastFeedRev = -1
  let feedSubTab = 'forYou' // 'forYou' | 'all' | 'resolved'
  let feedDrafts = {}
  let feedAttachments = {} // draftKey -> Array<{path, url, name}>
  let feedSending = new Set()
  let feedOpening = new Set()
  let feedExpanded = new Set()
  let feedRepliesOpen = new Set()
  let feedCarouselIdx = new Map() // postId -> active horizontal slide index
  let feedMounted = false
  let feedMuted = true
  let feedHudHidden = false
  let feedActiveReelId = ''
  let feedActiveReelByTab = {forYou: '', all: '', resolved: ''}
  let feedNeedsScrollRestore = false
  let feedScrollRestoreUntil = 0
  let feedScrollRestoreTimers = []
  let feedScrollSettleTimer = null
  let feedObserver = null
  let feedStoryTimer = null
  let feedFullscreen = null // {vid, reelId, postId, slideIdx, entered, wasPlaying}
  let feedFullscreenGraceUntil = 0
  let feedFsPendingTimer = null
  let feedFsRestoreTimers = []
  let feedRenderDeferredAfterFs = false

  function loadFeedPosition() {
    try {
      const raw = store.get(FEED_POS_KEY, '')
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return
      if (VALID_FEED_SUBTABS.has(parsed.subTab)) feedSubTab = parsed.subTab
      if (parsed.reels && typeof parsed.reels === 'object') {
        for (const tab of VALID_FEED_SUBTABS) {
          if (typeof parsed.reels[tab] === 'string') feedActiveReelByTab[tab] = parsed.reels[tab]
        }
      }
      if (parsed.slides && typeof parsed.slides === 'object') {
        for (const [pid, idx] of Object.entries(parsed.slides)) {
          if (typeof idx === 'number' && Number.isFinite(idx) && idx > 0) feedCarouselIdx.set(pid, Math.floor(idx))
        }
      }
      feedActiveReelId = feedActiveReelByTab[feedSubTab] || ''
      feedNeedsScrollRestore = Boolean(feedActiveReelId)
    } catch {}
  }

  function saveFeedPosition() {
    try {
      const slides = {}
      let kept = 0
      for (const [pid, idx] of feedCarouselIdx.entries()) {
        if (idx > 0 && kept < 80) {
          slides[pid] = idx
          kept++
        }
      }
      store.set(
        FEED_POS_KEY,
        JSON.stringify({
          subTab: feedSubTab,
          reels: feedActiveReelByTab,
          slides,
        }),
      )
    } catch {}
  }

  function recordActiveFeedReel(reelId) {
    if (!reelId) return
    feedActiveReelId = reelId
    feedActiveReelByTab[feedSubTab] = reelId
    saveFeedPosition()
  }

  loadFeedPosition()

  // Desktops (Voxl) state
  let desktops = []
  let desktopsLoading = false
  let desktopStats = {}
  let desktopSettings = null
  let desktopSettingsArgs = []
  let desktopAdvOpen = false
  let startingMachines = new Set()
  let desktopListTimer = null

  // Main Reflex computer config (default harness/profile, signed-in choices, default machine)
  const DEFAULT_HARNESS_CHOICES = ['claude', 'codex', 'agy', 'pi', 'pi-fabric', 'opencode', 'amp', 'grok']
  let serverConfig = {
    harness: '',
    defaultMachine: '',
    choices: [],
    defaults: {},
    machines: [],
    machineStates: {},
  }
  let lastConfigRefreshAt = 0

  function splitHarnessSpec(specStr) {
    const s = String(specStr || '').trim()
    const open = s.indexOf('[')
    if (open > 0 && s.endsWith(']')) return {kind: s.slice(0, open), profile: s.slice(open + 1, -1)}
    return {kind: s, profile: ''}
  }

  function formatHarnessSpec(kind, profile) {
    return profile && kind && !String(kind).includes('[') ? `${kind}[${profile}]` : kind || ''
  }

  function effectiveDefaultHarness() {
    return serverConfig.harness || 'claude'
  }

  function effectiveHarnessChoices() {
    const base = serverConfig.choices.length ? serverConfig.choices : DEFAULT_HARNESS_CHOICES
    const dflt = effectiveDefaultHarness()
    return base.includes(dflt) ? base : [dflt, ...base]
  }

  function effectiveDefaultMachineScope() {
    const m = serverConfig.defaultMachine || ''
    return m && m !== 'boat' && m !== 'instabox' ? m : ''
  }

  function pathMachine(p) {
    const s = String(p || '')
    return s && !s.startsWith('/') && s.includes(':') ? s.split(':')[0] : ''
  }

  function pathOnMachine(p) {
    const s = String(p || '')
    const m = pathMachine(s)
    return m ? s.slice(m.length + 1) : s
  }

  // New Session / Resume sheet state
  let newSheetTab = 'spawn'
  let foldersCache = []
  let selectedFolder = ''
  let selectedNewMachine = ''
  let selectedNewMachineManual = false
  let nsFoldersSeq = 0
  let nsFoldersLoading = false
  let selectedHarness = ''
  let selectedHarnessManual = false
  let recentSessions = []
  let selectedResumeMachine = 'all'
  let stoppedSessions = []

  // Global Ask composer machine/harness token & autocomplete state
  let askMachine = ''
  let askMachineManual = false
  let askHarness = ''
  let askPickerMode = ''
  let askAcItems = []
  let askAcIdx = 0
  let askAcTrigger = null
  let askAcDismissedKey = ''

  // Two-step close session state (matches desktop CloseSessionButton)
  let armedClosePane = ''
  let armedCloseTimer = null
  let armedMenuClose = false
  let armedMenuCloseTimer = null
  const closingPanes = new Set()

  const seen = new Set()
  const fresh = (k) => (seen.has(k) ? '' : (seen.add(k), ' new'))
  const leaf = (p) => {
    const raw = pathOnMachine(p)
    return raw.split('/').filter(Boolean).pop() || raw || String(p || '')
  }
  const word = {working: 'Working', blocked: 'Needs you', done: 'Done', idle: 'Idle'}
  const norm = (s) => (word[s] ? s : 'idle')
  const asks = (i) => i.options && i.options.length > 0
  const ago = (ms) => {
    const s = Math.max(0, Math.round(((state?.now ?? Date.now()) - ms) / 1000))
    return s < 10 ? 'now' : s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'
  }
  // A status tick may remount a whole list. Anchor each new CSS animation
  // to the document timeline so its first visible frame continues the spin.
  // Keep time out of the HTML signatures (otherwise every tick remounts).
  let spinQueued = false
  function syncSpinners() {
    if (spinQueued || !document.getAnimations || typeof requestAnimationFrame !== 'function') return
    spinQueued = true
    requestAnimationFrame(() => {
      spinQueued = false
      for (const animation of document.getAnimations()) {
        if (animation.animationName === 'spin' && animation.startTime !== 0) animation.startTime = 0
      }
    })
  }

  function glyph(s) {
    if (s === 'working') syncSpinners()
    return `<span class="g ${s}"><i></i></span>`
  }
  const chev = `<svg class="chev" viewBox="0 0 8 13" fill="none"><path d="m1.5 1.5 5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  const xIcon = `<svg width="11" height="11" viewBox="0 0 11 11"><path d="m1.5 1.5 8 8m0-8-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`
  const machineOf = (a) => a.machine || (a.pane && a.pane.includes('/') ? a.pane.split('/')[0] : '')

  function machineOnlineState(m) {
    if (!m) return ''
    const st = serverConfig.machineStates?.[m]
    if (st === 'connected') return 'online'
    if (st) return 'offline'
    const d = (desktops || []).find((x) => x && !x.local && x.id === m)
    if (d) return d.online ? 'online' : 'offline'
    return ''
  }

  function knownMachines() {
    const seenM = new Set()
    const rest = []
    const dflt = effectiveDefaultMachineScope()
    const add = (raw) => {
      const m = String(raw || '').trim()
      if (!m || m === '.' || m === 'this-mac' || m === 'local' || m === 'boat' || m === 'instabox') return
      if (seenM.has(m)) return
      seenM.add(m)
      if (m !== dflt) rest.push(m)
    }
    if (dflt) add(dflt)
    for (const m of serverConfig.machines || []) add(m)
    for (const d of desktops || []) {
      if (d && !d.local) add(d.id)
    }
    for (const a of state?.agents || []) add(machineOf(a))
    for (const s of recentSessions || []) add(s.machine || pathMachine(s.cwd))
    for (const f of foldersCache || []) add(pathMachine(f.path))
    rest.sort((a, b) => {
      const ao = machineOnlineState(a) === 'online' ? 0 : 1
      const bo = machineOnlineState(b) === 'online' ? 0 : 1
      return ao !== bo ? ao - bo : a.localeCompare(b)
    })
    return dflt && seenM.has(dflt) ? [dflt, ...rest] : rest
  }

  function resolveKnownMachine(word) {
    const w = String(word || '').trim().toLowerCase()
    if (!w) return ''
    const ms = knownMachines()
    const exact = ms.find((m) => m.toLowerCase() === w)
    if (exact) return exact
    const prefs = ms.filter((m) => m.toLowerCase().startsWith(w))
    return prefs.length === 1 ? prefs[0] : ''
  }

  function resolveDirectiveMachine(word) {
    const raw = String(word || '').trim()
    const w = raw.toLowerCase()
    if (!w) return ''
    if (w === 'this-mac' || w === 'local' || w === '.') return '.'
    return resolveKnownMachine(raw) || raw
  }

  function normSession(s) {
    const kind = s.kind || s.agent || ''
    const session = s.session || s.id || ''
    const cwd = s.cwd || ''
    const machine = s.machine || pathMachine(cwd)
    const short = s.short || (machine ? `${machine}:${leaf(cwd)}` : leaf(cwd))
    const age =
      s.age ||
      (typeof s.ageHours === 'number'
        ? s.ageHours < 1
          ? '<1h'
          : s.ageHours < 48
            ? `${Math.round(s.ageHours)}h`
            : `${Math.round(s.ageHours / 24)}d`
        : '')
    return {...s, kind, session, cwd, machine, short, age}
  }

  function gist(body) {
    const cleanLines = String(body || '')
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
      .split('\n')
    const stripBox = (l) => l.trim().replace(/^[│┃║]\s*/, '').replace(/\s*[│┃║]$/, '').trim()
    for (let i = cleanLines.length - 1; i >= 0; i--) {
      const ft = stripBox(cleanLines[i]).toLowerCase()
      if (!ft.includes('ctrl+k') || !ft.includes('alt+j')) continue
      for (let j = i - 1; j >= Math.max(0, i - 24); j--) {
        const rawT = cleanLines[j].trim()
        if (/^[─━═-]{12,}$/.test(rawT)) break
        const ht = stripBox(cleanLines[j])
        if (/\b(?:needs approval for|has a question)\b/i.test(ht)) {
          const inner = []
          for (let k = j + 1; k < i; k++) {
            const bt = stripBox(cleanLines[k])
            if (!bt || /^[─━═—\-_╌┄]+$/.test(bt)) continue
            inner.push(bt.replace(/^[⏺●•]\s+/, ''))
          }
          const detail = inner.join(' ').replace(/^(?:Bash|Command|Run)\(([\s\S]*)\)$/i, '$1').trim()
          return detail ? `${ht} — ${detail}` : ht
        }
      }
    }
    const out = []
    let cur = ''
    const flush = () => {
      const t = cur.trim()
      if (t) out.push(t)
      cur = ''
    }
    for (const raw of cleanLines) {
      const t = raw.trim()
      if (!t || /^[─━═—\-_│┃╭╮╰╯┌┐└┘├┤┬┴┼\s]+$/.test(t)) {
        flush()
        continue
      }
      if (/^[❯>›$]\s*$/.test(t)) {
        flush()
        continue
      }
      if (/^[*✻✽✶✳✢·⏵⎿]\s*\S+ for \d|esc to interrupt|\? for shortcuts|^⏵⏵|bypass permissions|accept edits/i.test(t)) {
        flush()
        continue
      }
      const text = t.replace(/^[⏺●•]\s+/, '')
      if (cur && (raw.startsWith(' ') || !cur.endsWith('.'))) cur += ' ' + text
      else {
        flush()
        cur = text
      }
    }
    flush()
    return out.slice(-2).join(' ')
  }

  function setThemeColor() {
    const color = openPane ? termTheme()[0] : isDark() ? '#0b0b0d' : '#f4f4f6'
    $('themeColor').content = color
    $('themeColorLight').content = color
  }

  function applyTheme() {
    const t = termTheme()
    const el = $('session')
    el.dataset.term = isLightHex(t[0]) ? 'light' : 'dark'
    el.style.setProperty('--term-bg', t[0])
    el.style.setProperty('--term-fg', t[1])
    setThemeColor()
    termCtrl?.setTheme(t)
    const sel = $('sTheme')
    if (sel) {
      sel.innerHTML = ['Auto', ...Object.keys(THEMES)]
        .map((n) => `<option value="${esc(n)}"${n === themeName ? ' selected' : ''}>${esc(n)}</option>`)
        .join('')
    }
  }

  function applyAppearance() {
    if (appearance === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = appearance
    applyTheme()
    if (activeTab === 'settings') render()
  }

  mq.addEventListener('change', () => {
    if (appearance === 'system') applyAppearance()
  })

  // Visual viewport sync (prevents iOS virtual keyboard overlap)
  const syncViewport = () => {
    if (isActiveFeedVideoFullscreen()) return
    const h = window.visualViewport ? Math.round(window.visualViewport.height) : window.innerHeight
    document.documentElement.style.setProperty('--vvh', h + 'px')
    if (openPane) {
      window.scrollTo(0, 0)
      termCtrl?.refit()
    }
  }
  window.visualViewport?.addEventListener('resize', syncViewport)
  window.addEventListener('resize', syncViewport)
  syncViewport()

  // ---------- Toasts ----------
  let toastTimer = null
  function toast(text, opts = {}) {
    clearTimeout(toastTimer)
    $('toast').innerHTML = text
      ? `<div class="toast${opts.bad ? ' bad' : ''}"><span>${esc(text)}</span>${opts.pane ? `<button type="button" data-open="${esc(opts.pane)}">Open</button>` : ''}</div>`
      : ''
    if (text && !opts.sticky) toastTimer = setTimeout(() => toast(''), 5200)
  }

  let termToastTimer = null
  function showTermToast(text, opts = {}) {
    clearTimeout(termToastTimer)
    const el = $('termToast')
    el.textContent = text || ''
    el.hidden = !text
    el.style.color = opts.bad ? '#ff8c91' : '#fff'
    if (text) termToastTimer = setTimeout(() => (el.hidden = true), 2600)
  }

  // ---------- Image Upload Helper ----------
  async function uploadImageFile(file) {
    if (!file) return null
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('read failed'))
      reader.readAsDataURL(file)
    })
    const res = await api('/api/upload', {name: file.name || 'image.png', dataUrl})
    if (!res.ok) throw new Error(res.error || 'upload failed')
    return res.path
  }

  function applyIncomingState(next) {
    if (!next || typeof next !== 'object') return next
    if (closingPanes.size === 0) return next
    return {
      ...next,
      agents: Array.isArray(next.agents) ? next.agents.filter((a) => !closingPanes.has(a.pane)) : next.agents,
      inbox: Array.isArray(next.inbox) ? next.inbox.filter((i) => !closingPanes.has(i.pane)) : next.inbox,
    }
  }

  function disarmCloseSession(rerender = false) {
    clearTimeout(armedCloseTimer)
    armedCloseTimer = null
    const had = Boolean(armedClosePane)
    armedClosePane = ''
    if (rerender && had) render()
  }

  function armClosePane(pane) {
    clearTimeout(armedCloseTimer)
    armedClosePane = pane
    render()
    armedCloseTimer = setTimeout(() => {
      if (armedClosePane === pane) {
        armedClosePane = ''
        render()
      }
    }, 3500)
  }

  function disarmMenuClose() {
    clearTimeout(armedMenuCloseTimer)
    armedMenuCloseTimer = null
    armedMenuClose = false
    const btn = $('sCloseSession')
    if (btn) {
      btn.classList.remove('armed')
      btn.textContent = 'Close session'
    }
  }

  async function endSession(pane) {
    if (!pane || closingPanes.has(pane)) return
    disarmCloseSession(false)
    disarmMenuClose()
    closingPanes.add(pane)
    const prevAgents = state?.agents ? [...state.agents] : null
    const prevInbox = state?.inbox ? [...state.inbox] : null
    if (state) {
      state.agents = (state.agents || []).filter((a) => a.pane !== pane)
      state.inbox = (state.inbox || []).filter((i) => i.pane !== pane)
    }
    if (openPane === pane) closeSession()
    render()
    try {
      const res = await api('/api/close', {pane})
      closingPanes.delete(pane)
      if (!res.ok) {
        if (state && prevAgents) state.agents = prevAgents
        if (state && prevInbox) state.inbox = prevInbox
        render()
        toast(res.error || 'Could not close session', {bad: true})
        return
      }
      toast('Session closed')
      void refreshState()
    } catch {
      closingPanes.delete(pane)
      if (state && prevAgents) state.agents = prevAgents
      if (state && prevInbox) state.inbox = prevInbox
      render()
      toast('Could not close session', {bad: true})
    }
  }

  // ---------- Live State WebSocket & Polling ----------
  function connectStateWs() {
    if (!authed) return
    clearTimeout(stateWsRetry)
    if (stateWs && (stateWs.readyState === WebSocket.OPEN || stateWs.readyState === WebSocket.CONNECTING)) return
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const q = token ? `?t=${encodeURIComponent(token)}` : ''
    const ws = new WebSocket(`${proto}//${location.host}/ws/state${q}`)
    stateWs = ws
    ws.addEventListener('open', () => {
      offline = false
    })
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return
      try {
        const msg = JSON.parse(ev.data)
        if (msg.type === 'pong') return
        if (Array.isArray(msg.agents)) {
          state = applyIncomingState(msg)
          offline = false
          const nextRev = msg.feed && typeof msg.feed.rev === 'number' ? msg.feed.rev : -1
          if (nextRev >= 0 && nextRev !== lastFeedRev) {
            lastFeedRev = nextRev
            void refreshFeed(true)
          }
          render()
          if (openPane) renderSessionChrome()
        }
      } catch {}
    })
    ws.addEventListener('close', () => {
      if (stateWs === ws) stateWs = null
      if (!authed) return
      stateWsRetry = setTimeout(connectStateWs, 2500)
    })
  }

  async function refreshState() {
    try {
      const next = await api('/api/state')
      authed = true
      state = applyIncomingState(next)
      offline = false
      const nextRev = next?.feed && typeof next.feed.rev === 'number' ? next.feed.rev : -1
      if (nextRev >= 0 && nextRev !== lastFeedRev) {
        lastFeedRev = nextRev
        void refreshFeed(true)
      }
    } catch (e) {
      if (e.message === 'token') {
        authed = false
        token = ''
        store.set('reflex.token', '')
      } else {
        offline = true
      }
    }
    render()
    if (openPane) renderSessionChrome()
  }

  async function refreshConfig() {
    if (!authed) return
    try {
      const res = await api('/api/config')
      if (res && res.ok) {
        lastConfigRefreshAt = Date.now()
        const visionChanged = serverConfig.decisionImages !== (res.decisionImages === true)
        serverConfig = {
          decisionImages: res.decisionImages === true,
          harness: typeof res.harness === 'string' && res.harness.trim() ? res.harness.trim() : serverConfig.harness,
          defaultMachine: typeof res.defaultMachine === 'string' ? res.defaultMachine.trim() : '',
          choices: Array.isArray(res.choices) && res.choices.length ? res.choices : serverConfig.choices,
          defaults: res.defaults && typeof res.defaults === 'object' ? res.defaults : {},
          machines: Array.isArray(res.machines) ? res.machines : [],
          machineStates: res.machineStates && typeof res.machineStates === 'object' ? res.machineStates : {},
        }
        if (visionChanged && askImages.size) {
          clearAskCandidates()
          scheduleAskCandidates()
        }
        if (!selectedHarnessManual || !effectiveHarnessChoices().includes(selectedHarness)) {
          selectedHarness = effectiveDefaultHarness()
        }
        if (!askMachineManual) {
          askMachine = effectiveDefaultMachineScope()
        }
        if (!selectedNewMachineManual) {
          const dfltM = effectiveDefaultMachineScope()
          selectedNewMachine = dfltM || (knownMachines().length > 0 ? '.' : '')
        }
        renderAskControls()
        if (askPickerMode || askAcItems.length > 0) renderAskAutocomplete()
        const activeEl = document.activeElement
        const typingInNewSheet =
          activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA') && activeEl.closest?.('#newSheet')
        if (!$('newSheet').hidden && !typingInNewSheet) renderNewSheet()
      }
    } catch {}
  }

  function ensureFreshConfigForMachines() {
    if (Date.now() - lastConfigRefreshAt > 10_000) {
      void refreshConfig()
    }
  }

  // ---------- For You Feed API ----------
  function feedOpenCount() {
    if (feedData && typeof feedData.open === 'number') {
      if (!state?.feed || feedData.rev === state.feed.rev) return feedData.open
    }
    if (state?.feed && typeof state.feed.open === 'number') return state.feed.open
    if (feedData && typeof feedData.open === 'number') return feedData.open
    return 0
  }

  function feedMediaUrl(item, fallbackMachine) {
    const p = String(item?.path || '')
    const mach = String(item?.machine || fallbackMachine || '')
    let url = `/api/media?path=${encodeURIComponent(p)}`
    if (mach) url += `&machine=${encodeURIComponent(mach)}`
    if (token) url += `&t=${encodeURIComponent(token)}`
    return url
  }

  async function refreshFeed(quiet = false) {
    if (!authed) return
    if (!quiet) {
      feedLoading = true
      if (activeTab === 'feed') render()
    }
    try {
      const res = await api('/api/feed?scope=user&limit=80')
      if (res && res.ok && (Array.isArray(res.forYou) || Array.isArray(res.all) || Array.isArray(res.posts))) {
        feedData = res
        if (typeof res.rev === 'number') lastFeedRev = res.rev
      }
    } catch {}
    feedLoading = false
    syncNavChrome()
    if (activeTab === 'feed') render()
  }

  function feedLists() {
    if (!feedData) return {forYou: [], all: [], resolved: []}
    if (Array.isArray(feedData.forYou) || Array.isArray(feedData.all)) {
      return {
        forYou: Array.isArray(feedData.forYou) ? feedData.forYou : [],
        all: Array.isArray(feedData.all) ? feedData.all : [],
        resolved: Array.isArray(feedData.resolved) ? feedData.resolved : [],
      }
    }
    const posts = Array.isArray(feedData.posts) ? feedData.posts : []
    const open = posts.filter((p) => p.status === 'open')
    return {
      forYou: open.filter((p) => (p.userUrgency || p.userTier) !== 'ignore'),
      all: open,
      resolved: posts.filter((p) => p.status !== 'open'),
    }
  }

  function applyLocalPostStatus(postId, status) {
    if (!feedData) return
    let moved = null
    for (const key of ['forYou', 'all', 'posts']) {
      if (!Array.isArray(feedData[key])) continue
      const idx = feedData[key].findIndex((x) => x.id === postId)
      if (idx >= 0) {
        const p = feedData[key][idx]
        p.status = status
        p.updatedAt = Date.now()
        moved = p
        if (key !== 'posts') feedData[key].splice(idx, 1)
      }
    }
    if (moved && Array.isArray(feedData.resolved) && !feedData.resolved.some((x) => x.id === postId)) {
      feedData.resolved.unshift(moved)
    }
    const lists = feedLists()
    feedData.open = lists.forYou.length
    if (state?.feed) state.feed.open = feedData.open
  }

  function findFeedPostById(postId) {
    if (!feedData || !postId) return null
    for (const key of ['forYou', 'all', 'posts', 'resolved']) {
      if (!Array.isArray(feedData[key])) continue
      const hit = feedData[key].find((x) => x.id === postId)
      if (hit) return hit
    }
    return null
  }

  function feedDraftKey(postId, slideIdx = 0) {
    return `${postId}::${slideIdx}`
  }

  function appendLocalPostReply(postId, reply) {
    if (!feedData) return
    for (const key of ['forYou', 'all', 'posts', 'resolved']) {
      if (!Array.isArray(feedData[key])) continue
      const p = feedData[key].find((x) => x.id === postId)
      if (p) {
        if (!Array.isArray(p.replies)) p.replies = []
        if (!p.replies.some((r) => r.id === reply.id)) p.replies.push(reply)
      }
    }
  }

  async function attachImagesToFeedReply(postId, files) {
    const imgs = Array.from(files || []).filter((f) => f && (!f.type || f.type.startsWith('image/')))
    if (!postId || !imgs.length) return
    const slideIdx = feedCarouselIdx.get(postId) || 0
    const key = feedDraftKey(postId, slideIdx)
    const cur = Array.isArray(feedAttachments[key]) ? feedAttachments[key] : []
    toast(imgs.length === 1 ? 'Uploading image…' : `Uploading ${imgs.length} images…`, {sticky: true})
    let added = 0
    for (const file of imgs) {
      if (cur.length >= 8) break
      try {
        const path = await uploadImageFile(file)
        if (path) {
          cur.push({path, url: feedMediaUrl({path}, ''), name: file.name || leaf(path)})
          added++
        }
      } catch (err) {
        toast(err.message || 'Image upload failed', {bad: true})
      }
    }
    if (added > 0) {
      feedAttachments[key] = cur
      toast(added === 1 ? `Attached ${cur[cur.length - 1].name}` : `Attached ${added} images`)
      render(true)
    }
  }

  const RESUMABLE_FEED_HARNESSES = new Set(['claude', 'agy', 'pi', 'pi-fabric', 'codex', 'opencode', 'amp', 'grok'])

  function sameSessionId(a, b) {
    if (!a || !b) return false
    return a === b || a.endsWith(`_${b}.jsonl`) || b.endsWith(`_${a}.jsonl`)
  }

  function findLiveAgentForPost(post) {
    if (!post) return null
    const agents = state?.agents || []
    if (post.authorPane) {
      const byPane = agents.find((a) => a.pane === post.authorPane)
      if (byPane) return byPane
    }
    const sid = String(post.authorSession || '').trim()
    if (!sid) return null
    const targetMachine = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    return agents.find((a) => machineOf(a) === targetMachine && sameSessionId(a.session, sid)) || null
  }

  function isPostAuthorLive(post) {
    const live = findLiveAgentForPost(post)
    if (!live) return false
    const mach = post.machine || machineOf(live)
    return !mach || machineOnlineState(mach) !== 'offline'
  }

  function isPostAuthorResumable(post) {
    if (!post) return false
    const kind = String(post.authorKind || '').trim().toLowerCase()
    if (!post.cwd || !RESUMABLE_FEED_HARNESSES.has(kind)) return false
    if (kind === 'amp' && !String(post.authorSession || '').trim()) return false
    return true
  }

  async function openFeedPostAuthor(postId) {
    const post = findFeedPostById(postId)
    if (!post) return
    const live = findLiveAgentForPost(post)
    if (live) {
      const mach = post.machine || machineOf(live)
      if (!mach || machineOnlineState(mach) !== 'offline') {
        openSession(live.pane)
        return
      }
    }
    if (feedOpening.has(postId)) return
    feedOpening.add(postId)
    render(true)
    toast(`Resuming ${post.authorName || post.authorKind || 'session'}…`)
    try {
      const res = await api('/api/feed/open', {id: postId})
      feedOpening.delete(postId)
      if (res?.ok && res.pane) {
        post.authorPane = res.pane
        void refreshState()
        void refreshFeed(true)
        openSession(res.pane)
        render(true)
      } else {
        toast(res?.error || 'Could not resume session', {bad: true})
        render(true)
      }
    } catch {
      feedOpening.delete(postId)
      toast('Could not resume session', {bad: true})
      render(true)
    }
  }

  async function replyToFeedPost(postId, text, choiceKey = '', opts = {}) {
    const body = String(text || '').trim()
    const post = findFeedPostById(postId)
    const visuals = Array.isArray(post?.media) ? post.media.filter(isRichMedia) : []
    const slideIdx = Math.min(Math.max(0, feedCarouselIdx.get(postId) || 0), Math.max(0, visuals.length - 1))
    const dKey = feedDraftKey(postId, slideIdx)
    const attached = !choiceKey && Array.isArray(feedAttachments[dKey]) ? feedAttachments[dKey] : []
    const imagePaths = Array.isArray(opts.images) ? opts.images : attached.map((a) => a.path)
    if (!postId || (!body && imagePaths.length === 0) || feedSending.has(postId)) return
    const activeSlide = !choiceKey && visuals.length > 0 ? visuals[slideIdx] : null
    const mediaPath = opts.mediaPath !== undefined ? opts.mediaPath : activeSlide?.path
    const mediaDisplayPath =
      opts.mediaDisplayPath !== undefined ? opts.mediaDisplayPath : activeSlide ? activeSlide.displayPath || activeSlide.label || leaf(activeSlide.path) : undefined
    const mediaIndex = opts.mediaIndex !== undefined ? opts.mediaIndex : activeSlide ? slideIdx + 1 : undefined
    const mediaCount = opts.mediaCount !== undefined ? opts.mediaCount : activeSlide ? visuals.length : undefined
    const inSheet = feedRepliesOpen.has(postId)
    const isPostOpen = !post || post.status === 'open'
    const shouldResolve = opts.resolve !== undefined ? Boolean(opts.resolve) : Boolean(choiceKey) || (isPostOpen && visuals.length === 0 && !inSheet)

    feedSending.add(postId)
    delete feedDrafts[dKey]
    delete feedDrafts[postId]
    delete feedAttachments[dKey]
    render(true)
    try {
      const res = await api('/api/feed/reply', {
        id: postId,
        body,
        choiceKey: choiceKey || undefined,
        images: imagePaths.length > 0 ? imagePaths : undefined,
        mediaPath: mediaPath || undefined,
        mediaDisplayPath: mediaDisplayPath || undefined,
        mediaIndex: mediaIndex || undefined,
        mediaCount: mediaCount || undefined,
        author: 'user',
        resolve: shouldResolve,
      })
      feedSending.delete(postId)
      if (!res?.ok) {
        toast(res?.error || 'Could not send reply', {bad: true})
      } else if (shouldResolve) {
        if (post && res.pane) post.authorPane = res.pane
        applyLocalPostStatus(postId, 'resolved')
        if (res.resumed) {
          void refreshState()
          toast('Resumed session & sent reply', res.pane ? {pane: res.pane} : {})
        } else {
          toast(res.delivered ? 'Reply sent to agent' : 'Reply saved')
        }
      } else {
        if (post && res.pane) post.authorPane = res.pane
        appendLocalPostReply(postId, {
          id: `r_local_${Date.now()}`,
          at: Date.now(),
          author: 'user',
          authorLabel: 'You',
          body,
          ...(imagePaths.length > 0 ? {images: imagePaths} : {}),
          ...(mediaPath ? {mediaPath} : {}),
          ...(mediaDisplayPath ? {mediaDisplayPath} : {}),
          ...(mediaIndex ? {mediaIndex} : {}),
          ...(mediaCount ? {mediaCount} : {}),
          via: 'ui',
        })
        const slideLbl = mediaDisplayPath
          ? `${mediaCount && mediaCount > 1 && mediaIndex ? `${mediaIndex}/${mediaCount} · ` : ''}${leaf(mediaDisplayPath)}`
          : ''
        const imgNote = imagePaths.length > 0 ? ` (+${imagePaths.length} ${imagePaths.length === 1 ? 'image' : 'images'})` : ''
        if (res.resumed) {
          void refreshState()
          toast(
            slideLbl ? `Resumed & sent on ${slideLbl}${imgNote}` : `Resumed session & sent reply${imgNote}`,
            res.pane ? {pane: res.pane} : {},
          )
        } else {
          toast(slideLbl ? `Sent on ${slideLbl}${imgNote}` : res.delivered ? `Reply sent to agent${imgNote}` : `Reply saved${imgNote}`)
        }
      }
      await refreshFeed(true)
      render(true)
    } catch {
      feedSending.delete(postId)
      toast('Could not send reply', {bad: true})
      render(true)
    }
  }

  async function resolveFeedPost(postId) {
    applyLocalPostStatus(postId, 'resolved')
    render(true)
    try {
      await api('/api/feed/resolve', {id: postId, by: 'user'})
      toast('Marked resolved')
      await refreshFeed(true)
      render(true)
    } catch {
      toast('Could not resolve post', {bad: true})
      void refreshFeed(true)
    }
  }

  async function snoozeFeedPost(postId, minutes = 60) {
    applyLocalPostStatus(postId, 'snoozed')
    render(true)
    try {
      await api('/api/feed/snooze', {id: postId, minutes})
      toast(`Snoozed for ${minutes}m`)
      await refreshFeed(true)
      render(true)
    } catch {
      toast('Could not snooze post', {bad: true})
      void refreshFeed(true)
    }
  }

  async function dismissFeedPost(postId, lessLikeThis = false) {
    applyLocalPostStatus(postId, 'dismissed')
    render(true)
    try {
      await api('/api/feed/dismiss', {id: postId, lessLikeThis})
      toast(lessLikeThis ? 'Dismissed — showing less like this' : 'Dismissed')
      await refreshFeed(true)
      render(true)
    } catch {
      toast('Could not dismiss post', {bad: true})
      void refreshFeed(true)
    }
  }

  // ---------- Media Lightbox (Pinch-to-Zoom, Double-Tap Zoom, Pan & Wheel Zoom) ----------
  const lbZoom = {
    scale: 1,
    tx: 0,
    ty: 0,
    min: 1,
    max: 6,
    pinching: false,
    panning: false,
    mouseDown: false,
    startDist: 0,
    startScale: 1,
    startMidX: 0,
    startMidY: 0,
    startTx: 0,
    startTy: 0,
    panStartX: 0,
    panStartY: 0,
    lastTapAt: 0,
    lastTapX: 0,
    lastTapY: 0,
    moved: false,
    suppressCloseUntil: 0,
  }

  function lightboxImgCenter() {
    const lb = $('mediaLightbox')
    const vw = lb?.clientWidth || window.innerWidth || 390
    const vh = lb?.clientHeight || window.innerHeight || 844
    return {cx: vw / 2, cy: vh / 2, vw, vh}
  }

  function clampLightboxPan() {
    const img = $('mediaLightboxImg')
    if (!img || lbZoom.scale <= 1.01) {
      lbZoom.scale = 1
      lbZoom.tx = 0
      lbZoom.ty = 0
      return
    }
    const {vw, vh} = lightboxImgCenter()
    const baseW = img.offsetWidth || img.naturalWidth || vw
    const baseH = img.offsetHeight || img.naturalHeight || vh
    const maxX = Math.max(0, (baseW * lbZoom.scale - vw) / 2 + 24)
    const maxY = Math.max(0, (baseH * lbZoom.scale - vh) / 2 + 24)
    lbZoom.tx = Math.max(-maxX, Math.min(maxX, lbZoom.tx))
    lbZoom.ty = Math.max(-maxY, Math.min(maxY, lbZoom.ty))
  }

  function applyLightboxTransform(animate = false) {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    if (!lb || !img) return
    lbZoom.scale = Math.max(lbZoom.min, Math.min(lbZoom.max, lbZoom.scale))
    clampLightboxPan()
    img.style.transition = animate ? 'transform 0.2s cubic-bezier(0.23, 1, 0.32, 1)' : 'none'
    img.style.transform = lbZoom.scale <= 1.005 ? '' : `translate3d(${lbZoom.tx.toFixed(1)}px, ${lbZoom.ty.toFixed(1)}px, 0) scale(${lbZoom.scale.toFixed(4)})`
    lb.classList.toggle('zoomed', lbZoom.scale > 1.02)
    lb.classList.toggle('panning', Boolean(lbZoom.panning || lbZoom.mouseDown))
  }

  function resetLightboxZoom(animate = false) {
    lbZoom.scale = 1
    lbZoom.tx = 0
    lbZoom.ty = 0
    lbZoom.pinching = false
    lbZoom.panning = false
    lbZoom.mouseDown = false
    lbZoom.moved = false
    applyLightboxTransform(animate)
  }

  function zoomLightboxAt(nextScale, clientX, clientY, animate = false) {
    const prev = lbZoom.scale
    const clamped = Math.max(lbZoom.min, Math.min(lbZoom.max, nextScale))
    if (clamped <= 1.02) {
      resetLightboxZoom(animate)
      return
    }
    const {cx, cy} = lightboxImgCenter()
    const dx = clientX - cx - lbZoom.tx
    const dy = clientY - cy - lbZoom.ty
    const ratio = clamped / prev
    lbZoom.scale = clamped
    lbZoom.tx = lbZoom.tx + dx * (1 - ratio)
    lbZoom.ty = lbZoom.ty + dy * (1 - ratio)
    applyLightboxTransform(animate)
  }

  function beginLightboxPinch(t0, t1) {
    lbZoom.pinching = true
    lbZoom.panning = false
    lbZoom.moved = true
    lbZoom.startDist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY))
    lbZoom.startScale = lbZoom.scale
    lbZoom.startMidX = (t0.clientX + t1.clientX) / 2
    lbZoom.startMidY = (t0.clientY + t1.clientY) / 2
    lbZoom.startTx = lbZoom.tx
    lbZoom.startTy = lbZoom.ty
  }

  function handleLightboxTouchStart(e) {
    if ($('mediaLightbox').hidden) return
    if (e.target?.closest?.('#mediaLightboxClose')) return
    const touches = e.touches
    if (!touches || touches.length === 0) return
    if (touches.length >= 2) {
      e.preventDefault()
      beginLightboxPinch(touches[0], touches[1])
      return
    }
    const t = touches[0]
    lbZoom.moved = false
    if (lbZoom.scale > 1.02) {
      e.preventDefault()
      lbZoom.panning = true
      lbZoom.panStartX = t.clientX
      lbZoom.panStartY = t.clientY
      lbZoom.startTx = lbZoom.tx
      lbZoom.startTy = lbZoom.ty
      applyLightboxTransform(false)
    }
  }

  function handleLightboxTouchMove(e) {
    if ($('mediaLightbox').hidden) return
    const touches = e.touches
    if (!touches || touches.length === 0) return
    if (touches.length >= 2) {
      e.preventDefault()
      if (!lbZoom.pinching) beginLightboxPinch(touches[0], touches[1])
      const t0 = touches[0]
      const t1 = touches[1]
      const dist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY))
      const midX = (t0.clientX + t1.clientX) / 2
      const midY = (t0.clientY + t1.clientY) / 2
      const nextScale = Math.max(lbZoom.min, Math.min(lbZoom.max, lbZoom.startScale * (dist / lbZoom.startDist)))
      const {cx, cy} = lightboxImgCenter()
      const ratio = nextScale / lbZoom.startScale
      const dx = lbZoom.startMidX - cx - lbZoom.startTx
      const dy = lbZoom.startMidY - cy - lbZoom.startTy
      lbZoom.scale = nextScale
      lbZoom.tx = lbZoom.startTx + dx * (1 - ratio) + (midX - lbZoom.startMidX)
      lbZoom.ty = lbZoom.startTy + dy * (1 - ratio) + (midY - lbZoom.startMidY)
      lbZoom.moved = true
      applyLightboxTransform(false)
      return
    }
    if (lbZoom.panning && lbZoom.scale > 1.02) {
      e.preventDefault()
      const t = touches[0]
      if (Math.hypot(t.clientX - lbZoom.panStartX, t.clientY - lbZoom.panStartY) > 4) {
        lbZoom.moved = true
      }
      lbZoom.tx = lbZoom.startTx + (t.clientX - lbZoom.panStartX)
      lbZoom.ty = lbZoom.startTy + (t.clientY - lbZoom.panStartY)
      applyLightboxTransform(false)
    }
  }

  function handleLightboxTouchEnd(e) {
    if ($('mediaLightbox').hidden) return
    const touches = e.touches || []
    if (lbZoom.pinching) {
      lbZoom.suppressCloseUntil = Date.now() + 280
      if (touches.length >= 2) {
        beginLightboxPinch(touches[0], touches[1])
        return
      }
      lbZoom.pinching = false
      if (touches.length === 1 && lbZoom.scale > 1.02) {
        lbZoom.panning = true
        lbZoom.panStartX = touches[0].clientX
        lbZoom.panStartY = touches[0].clientY
        lbZoom.startTx = lbZoom.tx
        lbZoom.startTy = lbZoom.ty
      } else if (lbZoom.scale <= 1.04) {
        resetLightboxZoom(true)
      }
      applyLightboxTransform(false)
      return
    }
    if (lbZoom.panning) {
      lbZoom.panning = false
      if (lbZoom.moved) lbZoom.suppressCloseUntil = Date.now() + 240
      applyLightboxTransform(false)
    }
    // Double-tap on image toggles between 1× and 2.5× centered on tap
    if (!lbZoom.moved && touches.length === 0 && e.changedTouches?.length === 1) {
      const t = e.changedTouches[0]
      if (e.target === $('mediaLightboxImg')) {
        const now = Date.now()
        if (now - lbZoom.lastTapAt < 300 && Math.hypot(t.clientX - lbZoom.lastTapX, t.clientY - lbZoom.lastTapY) < 36) {
          lbZoom.lastTapAt = 0
          lbZoom.suppressCloseUntil = now + 260
          if (lbZoom.scale > 1.08) resetLightboxZoom(true)
          else zoomLightboxAt(2.5, t.clientX, t.clientY, true)
        } else {
          lbZoom.lastTapAt = now
          lbZoom.lastTapX = t.clientX
          lbZoom.lastTapY = t.clientY
        }
      }
    }
  }

  function openMediaLightbox(src, caption) {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    const cap = $('mediaLightboxCap')
    if (!lb || !img) return
    resetLightboxZoom(false)
    img.src = src
    img.alt = caption || ''
    if (cap) cap.textContent = caption || ''
    lb.hidden = false
    if (activeTab === 'feed') syncNavHistory()
  }

  function closeMediaLightbox(opts = {}) {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    if (!lb) return
    resetLightboxZoom(false)
    lb.hidden = true
    if (img) img.src = ''
    if (!opts.fromPop && activeTab === 'feed') syncNavHistory()
  }

  let docReaderSeq = 0
  let docReaderRawText = ''
  let docReaderCloseTimer = null

  function isReadableDocPath(rawPath) {
    const clean = String(rawPath || '').split('?')[0].split('#')[0]
    return /\.(?:md|markdown|mdx|txt|tsv|csv|json|yaml|yml|log)$/i.test(clean)
  }

  function isMarkdownDocPath(rawPath) {
    const clean = String(rawPath || '').split('?')[0].split('#')[0]
    return /\.(?:md|markdown|mdx)$/i.test(clean)
  }

  function renderTsvTableHtml(raw) {
    const lines = String(raw || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .filter((l) => l.trim().length > 0)
    if (lines.length < 2 || lines.length > 300) return `<pre class="doc-reader-raw">${esc(raw)}</pre>`
    const rows = lines.map((l) => l.split('\t'))
    const cols = rows[0].length
    if (cols < 2) return `<pre class="doc-reader-raw">${esc(raw)}</pre>`
    const head = `<thead><tr>${rows[0].map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>`
    const body = `<tbody>${rows
      .slice(1)
      .map((r) => `<tr>${Array.from({length: cols}, (_, i) => `<td>${esc(r[i] ?? '')}</td>`).join('')}</tr>`)
      .join('')}</tbody>`
    return `<div class="md-table-wrap"><table class="md-table">${head}${body}</table></div>`
  }

  async function openDocReader(path, machine = '', label = '') {
    const modal = $('docReader')
    const titleEl = $('docReaderTitle')
    const pathEl = $('docReaderPath')
    const bodyEl = $('docReaderBody')
    const copyBtn = $('docReaderCopy')
    if (!modal || !bodyEl) return
    if (docReaderCloseTimer) {
      clearTimeout(docReaderCloseTimer)
      docReaderCloseTimer = null
    }
    const seq = ++docReaderSeq
    docReaderRawText = ''
    const cleanPath = String(path || '').trim()
    const display = label || cleanPath
    if (titleEl) titleEl.textContent = leaf(display || cleanPath) || 'Document'
    if (pathEl) pathEl.textContent = machine ? `${machine} · ${display}` : display
    if (copyBtn) {
      copyBtn.disabled = true
      copyBtn.textContent = 'Copy'
    }
    bodyEl.innerHTML = `<div class="doc-reader-state">Loading ${esc(leaf(display || cleanPath) || 'document')}…</div>`
    docReaderOpen = true
    modal.hidden = false
    modal.dataset.docMachine = machine || ''
    if (activeTab === 'feed') syncNavHistory()
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => modal.classList?.add('open'))
    } else {
      modal.classList?.add('open')
    }
    try {
      const url = feedMediaUrl({path: cleanPath, machine}, machine)
      const res = await fetch(url, {credentials: 'same-origin'})
      if (seq !== docReaderSeq) return
      if (!res.ok) {
        let errText = `Could not open file (${res.status})`
        try {
          const j = await res.json()
          if (j?.error) errText = j.error
        } catch {}
        bodyEl.innerHTML = `<div class="doc-reader-state err">${esc(errText)}</div>`
        return
      }
      const text = await res.text()
      if (seq !== docReaderSeq) return
      docReaderRawText = text
      if (copyBtn) copyBtn.disabled = !text
      if (!text.trim()) {
        bodyEl.innerHTML = `<div class="doc-reader-state">File is empty.</div>`
      } else if (isMarkdownDocPath(cleanPath)) {
        bodyEl.innerHTML = `<div class="doc-reader-md">${renderFeedMd(text)}</div>`
      } else if (/\.tsv$/i.test(cleanPath)) {
        bodyEl.innerHTML = `<div class="doc-reader-md">${renderTsvTableHtml(text)}</div>`
      } else {
        bodyEl.innerHTML = `<pre class="doc-reader-raw">${esc(text)}</pre>`
      }
      bodyEl.scrollTop = 0
    } catch {
      if (seq !== docReaderSeq) return
      bodyEl.innerHTML = `<div class="doc-reader-state err">Network error loading file.</div>`
    }
  }

  function closeDocReader(opts = {}) {
    const modal = $('docReader')
    if (!modal || (!docReaderOpen && modal.hidden)) return
    docReaderOpen = false
    docReaderSeq++
    modal.classList?.remove('open')
    if (docReaderCloseTimer) clearTimeout(docReaderCloseTimer)
    docReaderCloseTimer = setTimeout(() => {
      modal.hidden = true
      docReaderCloseTimer = null
    }, 280)
    if (!opts.fromPop && activeTab === 'feed') syncNavHistory()
  }

  // ---------- Desktops (Voxl) API ----------
  async function refreshDesktops(quiet = false) {
    if (!authed) return
    if (!quiet) {
      desktopsLoading = true
      if (activeTab === 'desktops') render()
    }
    try {
      const [res, sRes] = await Promise.all([
        api('/api/desktops'),
        api('/api/desktops/settings').catch(() => null),
      ])
      if (sRes && sRes.ok && sRes.settings) {
        desktopSettings = sRes.settings
        desktopSettingsArgs = Array.isArray(sRes.args) ? sRes.args : []
      }
      if (res.ok && Array.isArray(res.desktops)) {
        desktops = res.desktops
        for (const d of desktops) {
          if (d.phase === 'running') {
            api(`/api/desktops/stats?machine=${encodeURIComponent(d.id)}`)
              .then((st) => {
                if (st.ok && st.stats) {
                  desktopStats[d.id] = st.stats
                  if (activeTab === 'desktops') render()
                }
              })
              .catch(() => {})
          }
        }
      }
    } catch {}
    desktopsLoading = false
    renderAskControls()
    if (askPickerMode === 'machine' || (askAcTrigger && askAcTrigger.type === 'machine')) renderAskAutocomplete()
    if (activeTab === 'desktops') render()
  }

  function openDesktopTab(tabWin, url) {
    if (tabWin && !tabWin.closed) {
      tabWin.location.href = url
      return
    }
    const opened = window.open(url, '_blank')
    if (!opened) location.href = url
  }

  async function startDesktop(machine, {readOnly = false} = {}) {
    // Pre-open the tab synchronously inside the click gesture so Safari /
    // Chromium never block a direct cross-host URL as a popup after await.
    const tabWin = window.open('about:blank', '_blank')
    startingMachines.add(machine)
    render()
    try {
      // Direct-first for remote launches: hit the remote Mac's own Tailscale
      // HTTPS Reflex endpoint directly (zero SSH tunnel, survives this hub
      // Mac sleeping) whenever it's running Reflex over Tailscale.
      if (!readOnly && machine !== 'this-mac') {
        try {
          const launch = await api('/api/desktops/launch', {machine})
          if (launch.ok && launch.mode === 'direct' && launch.url) {
            startingMachines.delete(machine)
            await refreshDesktops(true)
            openDesktopTab(tabWin, launch.url)
            return
          }
        } catch {}
      }
      const res = await api('/api/desktops/start', {machine, readOnly})
      startingMachines.delete(machine)
      await refreshDesktops(true)
      if (!res.ok) {
        if (tabWin && !tabWin.closed) tabWin.close()
        toast(res.error || 'Could not start desktop stream', {bad: true})
        return
      }
      const id = res.machine || machine
      openDesktopTab(tabWin, `/desktop/${encodeURIComponent(id)}/`)
    } catch (err) {
      if (tabWin && !tabWin.closed) tabWin.close()
      startingMachines.delete(machine)
      render()
      toast('Could not start stream: ' + (err.message || err), {bad: true})
    }
  }

  async function stopDesktop(machine) {
    try {
      await api('/api/desktops/stop', {machine})
      delete desktopStats[machine]
      await refreshDesktops(true)
      toast('Desktop stream stopped')
    } catch (err) {
      toast('Failed to stop stream', {bad: true})
    }
  }

  async function saveDesktopSettings(patch, quiet = false) {
    try {
      const res = await api('/api/desktops/settings', patch)
      if (res.ok && res.settings) {
        desktopSettings = res.settings
        desktopSettingsArgs = Array.isArray(res.args) ? res.args : []
        if (activeTab === 'desktops') render(true)
        if (!quiet) {
          toast(res.restarted ? 'Stream quality updated (restarting stream…)' : 'Stream settings saved')
        }
      }
    } catch {
      toast('Could not save stream settings', {bad: true})
    }
  }

  async function openMacPermissions(machine, pane) {
    try {
      const res = await api('/api/desktops/permissions', {machine, pane})
      toast(res.message || (res.ok ? 'Opened System Settings' : 'Failed'), {bad: !res.ok})
    } catch {
      toast('Could not open System Settings', {bad: true})
    }
  }

  // ---------- Rendering: Shell & Tabs ----------
  function syncNavChrome() {
    const inFeed = Boolean(authed && activeTab === 'feed' && !openPane)
    $('tabbar').hidden = !authed || inFeed
    $('dock').hidden = !authed || activeTab !== 'agents' || !!openPane
    $('shell').classList.toggle('no-dock', !authed || activeTab !== 'agents')
    document.documentElement.classList.toggle('feed-snap', inFeed)
    document.documentElement.classList.toggle('feed-mode', inFeed)
    setThemeColor()
    const qsCount = state ? state.inbox.filter(asks).length : 0
    const badge = $('tabNeedsBadge')
    badge.hidden = qsCount === 0
    badge.textContent = qsCount > 99 ? '99+' : String(qsCount)
    const feedCount = feedOpenCount() + qsCount
    const feedBadge = $('tabFeedBadge')
    if (feedBadge) {
      feedBadge.hidden = feedCount === 0
      feedBadge.textContent = feedCount > 99 ? '99+' : String(feedCount)
    }
    for (const btn of $('tabbar').querySelectorAll('button[data-tab]')) {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === activeTab))
    }
  }

  function renderTopBar() {
    const qsCount = state ? state.inbox.filter(asks).length : 0
    const feedCount = feedOpenCount() + qsCount
    const working = state ? state.agents.filter((a) => a.status === 'working').length : 0
    const liveDesktops = desktops.filter((d) => d.phase === 'running').length
    const statusChip = !state
      ? `<span class="chip">${offline ? 'Offline' : 'Connecting…'}</span>`
      : offline
        ? `<span class="chip bad">Offline</span>`
        : !state.herdr
          ? `<span class="chip bad">Core offline</span>`
          : `<span class="chip">${glyph(working ? 'working' : state.agents.length ? 'done' : 'idle')}${working ? `${working} working` : `${state.agents.length} agent${state.agents.length === 1 ? '' : 's'}`}</span>`

    return `<header class="top">
      <span class="brand"><img src="/favicon.png" alt=""><h1>Reflex</h1></span>
      <div class="desktop-tabs" role="tablist">
        <button type="button" data-tab="agents" aria-selected="${activeTab === 'agents'}">Agents${qsCount ? `<span class="badge-dot">${qsCount}</span>` : ''}</button>
        <button type="button" data-tab="feed" aria-selected="${activeTab === 'feed'}">For You${feedCount ? `<span class="badge-dot">${feedCount}</span>` : ''}</button>
        <button type="button" data-tab="desktops" aria-selected="${activeTab === 'desktops'}">Desktops${liveDesktops ? `<span class="conn-dot live"></span>` : ''}</button>
        <button type="button" data-tab="settings" aria-selected="${activeTab === 'settings'}">Settings</button>
      </div>
      <div class="top-right">
        ${statusChip}
        ${
          activeTab === 'agents'
            ? `<button type="button" class="icon-btn" data-new-session aria-label="New or resume session" title="New or resume session"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>`
            : activeTab === 'desktops'
              ? `<button type="button" class="icon-btn" data-refresh-desktops aria-label="Refresh Macs" title="Refresh Macs"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg></button>`
              : ''
        }
      </div>
    </header>`
  }

  function syncFilterFades(el) {
    if (!el) return
    const max = Math.max(0, (el.scrollWidth || 0) - (el.clientWidth || 0))
    const left = el.scrollLeft || 0
    const showLeft = max > 2 && left > 2
    const showRight = max > 2 && left < max - 2
    el.classList.toggle('fade-left', showLeft)
    el.classList.toggle('fade-right', showRight)
    const wrap = el.parentElement
    if (wrap && wrap.classList?.contains('filters-wrap')) {
      wrap.classList.toggle('fade-left', showLeft)
      wrap.classList.toggle('fade-right', showRight)
    }
  }

  function bindFilterStrip(el) {
    if (!el || el._boundFilters) return
    el._boundFilters = true
    el.addEventListener(
      'scroll',
      () => {
        filtersScrollLeft = el.scrollLeft || 0
        syncFilterFades(el)
      },
      {passive: true},
    )
    el.addEventListener(
      'touchstart',
      () => {
        filtersTouching = true
      },
      {passive: true},
    )
    const finishTouch = () => {
      filtersTouching = false
      if (filtersPendingHtml !== null) {
        const next = filtersPendingHtml
        filtersPendingHtml = null
        if (el.dataset.sig !== next) {
          el.innerHTML = next
          el.dataset.sig = next
          el.scrollLeft = filtersScrollLeft
          syncFilterFades(el)
        }
      }
    }
    el.addEventListener('touchend', finishTouch, {passive: true})
    el.addEventListener('touchcancel', finishTouch, {passive: true})
  }

  function setHtmlIfChanged(el, html) {
    if (!el) return
    if (el.dataset.sig === html) return
    el.innerHTML = html
    el.dataset.sig = html
  }

  // Titles can change at animation frequency. Keep them out of the list
  // signature so a title tick never replaces a row or its working indicator.
  function updateAgentTitles(body, titles) {
    const nodes = body?.querySelectorAll?.('[data-agent-title]')
    if (!nodes) return
    nodes.forEach((node, i) => {
      if (node.textContent !== titles[i]) node.textContent = titles[i]
    })
  }

  function renderAgentsParts() {
    const s = state
    const qs = s.inbox.filter(asks)
    const ups = s.inbox.filter((i) => !asks(i))
    const topHtml = renderTopBar()

    // Needs You cards
    let needsHtml = ''
    if (qs.length) {
      needsHtml += `<div class="section"><div class="label">Needs you <span class="n">${qs.length}</span></div>`
      needsHtml += qs
        .map((i) => {
          const pend = s.pending.find((p) => p.item === i.id)
          const g = gist(i.body)
          const ag = s.agents.find((a) => a.pane === i.pane)
          const hLogo = ag ? harnessLogoTile(ag.kind, true) : harnessLogoTile((i.agent || '').split(' · ')[0], true)
          return `<div class="q${i.kind === 'route' ? ' route' : ''}${fresh('q' + i.id)}">
            <div class="head">${glyph(i.kind === 'route' ? 'route' : 'blocked')}${hLogo}
              <div class="who"><b>${esc(i.title || i.agent)}</b><span>${esc(i.agent)}</span></div>
              ${i.pane ? `<button type="button" class="open" data-open="${esc(i.pane)}">Open</button>` : ''}
              <button type="button" class="x" data-dismiss="${i.id}" aria-label="Dismiss">${xIcon}</button>
            </div>
            ${g ? `<div class="gist">${esc(g)}</div>` : ''}
            ${
              pend
                ? `<div class="sent">${glyph('working')} ${esc(pend.label.replace(/^→ /, ''))}</div>`
                : `<div class="opts">${i.options
                    .map(
                      (o) =>
                        `<button type="button" class="opt" data-item="${i.id}" data-key="${esc(o.key)}" data-pane="${esc(i.pane || '')}"><span class="key">${esc(o.key)}</span><span>${esc(o.label)}</span></button>`,
                    )
                    .join('')}</div>`
            }
          </div>`
        })
        .join('')
      needsHtml += `</div>`
    }

    // Search & harness / machine / status filters
    const machines = [...new Set(s.agents.map((a) => machineOf(a)).filter(Boolean))].sort()
    const harnesses = [...new Set(s.agents.map((a) => baseHarness(a.kind)).filter(Boolean))].sort()
    if (filterHarness !== 'all' && !harnesses.includes(filterHarness)) filterHarness = 'all'
    if (filterMachine !== 'all' && filterMachine !== 'local' && !machines.includes(filterMachine)) filterMachine = 'all'

    const profileOf = (a) => {
      if (a.profile) return a.profile
      const m = String(a.kind || '').match(/\[([^\]]+)\]/)
      return m ? m[1] : ''
    }

    // Agents list (hierarchical)
    const order = {blocked: 0, working: 1, done: 2, idle: 3}
    const qLower = searchQuery.trim().toLowerCase()
    const filtered = s.agents.filter((a) => {
      const m = machineOf(a)
      const hk = baseHarness(a.kind)
      if (filterHarness !== 'all' && hk !== filterHarness) return false
      if (filterMachine === 'local' && m) return false
      if (filterMachine !== 'all' && filterMachine !== 'local' && m !== filterMachine) return false
      if (filterStatus !== 'all' && norm(a.status) !== filterStatus) return false
      if (qLower) {
        const hay = `${a.title || ''} ${a.kind || ''} ${profileOf(a)} ${a.cwd || ''} ${m} ${m ? '@' + m : ''}`.toLowerCase()
        if (!hay.includes(qLower)) return false
      }
      return true
    })

    const hasActiveFilter = !!qLower || filterHarness !== 'all' || filterMachine !== 'all' || filterStatus !== 'all'
    const showSearch = s.agents.length > 0
    const showFilters = showSearch && (harnesses.length > 1 || machines.length > 0 || s.agents.length > 2)
    let filtersHtml = ''
    if (showFilters) {
      if (harnesses.length > 1) {
        filtersHtml += `<button type="button" class="pill" data-fharness="all" aria-pressed="${filterHarness === 'all'}">All</button>`
        for (const hk of harnesses) {
          filtersHtml += `<button type="button" class="pill" data-fharness="${esc(hk)}" aria-pressed="${filterHarness === hk}">${harnessPillImg(hk)}${esc(hk)}</button>`
        }
      }
      if (machines.length > 0) {
        filtersHtml += `<button type="button" class="pill" data-fmachine="all" aria-pressed="${filterMachine === 'all'}">All Macs</button>`
        filtersHtml += `<button type="button" class="pill" data-fmachine="local" aria-pressed="${filterMachine === 'local'}">This Mac</button>`
        for (const m of machines) {
          filtersHtml += `<button type="button" class="pill" data-fmachine="${esc(m)}" aria-pressed="${filterMachine === m}">${esc(m)}</button>`
        }
      }
      if (s.agents.length > 2) {
        for (const [k, lbl] of [
          ['working', 'Working'],
          ['blocked', 'Needs you'],
          ['done', 'Done'],
        ]) {
          filtersHtml += `<button type="button" class="pill" data-fstatus="${k}" aria-pressed="${filterStatus === k}">${lbl}</button>`
        }
      }
    }

    const sorted = [...filtered].sort((a, b) => order[norm(a.status)] - order[norm(b.status)])
    const listed = new Set(sorted.map((a) => a.pane))
    const up = (a) => (a.parent && a.parent !== a.pane && listed.has(a.parent) ? a.parent : null)
    const agents = []
    const depth = {}
    const placed = new Set()
    const put = (a, d) => {
      if (placed.has(a.pane)) return
      placed.add(a.pane)
      agents.push(a)
      depth[a.pane] = Math.min(d, 3)
      sorted.filter((c) => up(c) === a.pane).forEach((c) => put(c, d + 1))
    }
    sorted.filter((a) => !up(a)).forEach((a) => put(a, 0))
    sorted.forEach((a) => put(a, 0))

    const titles = []
    let bodyHtml = `<div class="section"><div class="label">Agents ${agents.length ? `<span class="n">${agents.length}</span>` : ''}<button type="button" class="act" data-new-session>+ New / Resume</button></div>`
    bodyHtml += agents.length
      ? `<div class="group">` +
        agents
          .map((a) => {
            const m = machineOf(a)
            const prof = profileOf(a)
            const hk = baseHarness(a.kind) || a.kind
            const armed = armedClosePane === a.pane
            titles.push(a.title || `${hk} · ${leaf(a.cwd)}`)
            return `<div class="row agent-row${fresh('a' + a.pane)}${depth[a.pane] ? ' sub' : ''}" data-open="${esc(a.pane)}" role="button" tabindex="0"${depth[a.pane] ? ` style="--in:${14 + 22 * depth[a.pane]}px"` : ''}>
              ${glyph(norm(a.status))}
              ${harnessLogoTile(a.kind)}
              <div class="text">
                <div class="t1"><span data-agent-title></span>${prof ? `<span class="pchip">${esc(prof)}</span>` : ''}${m ? `<span class="mchip">${esc(m)}</span>` : ''}</div>
                <div class="t2">${esc(hk)} · ${esc(leaf(a.cwd))} · ${word[norm(a.status)]}</div>
              </div>
              <button type="button" class="row-close${armed ? ' armed' : ''}" data-close-pane="${esc(a.pane)}" aria-label="${armed ? 'Confirm close session' : 'Close session'}" title="${armed ? 'Tap again to close session' : 'Close session'}">${armed ? 'Close' : xIcon}</button>
              ${chev}
            </div>`
          })
          .join('') +
        `</div>`
      : `<div class="group"><div class="empty"><b>${s.agents.length ? 'No matching agents' : 'No agents running'}</b>${s.agents.length ? 'Try clearing your search or filter above.' : 'Ask below or tap + New / Resume to launch one.'}</div></div>`
    bodyHtml += `</div>`

    // Updates
    if (ups.length) {
      bodyHtml += `<div class="section"><div class="label">Updates <span class="n">${ups.length}</span><button type="button" class="act" data-clearall>Clear</button></div><div class="group">`
      bodyHtml += ups
        .map((i) => {
          const g = gist(i.body)
          const bg = i.pane.startsWith('bg:')
          const ag = s.agents.find((a) => a.pane === i.pane)
          const uLogo = ag ? harnessLogoTile(ag.kind, true) : harnessLogoTile((i.agent || '').split(' · ')[0], true)
          return `<div class="row${fresh('u' + i.id)}"${bg ? '' : ` data-open="${esc(i.pane)}" role="button"`}>
            ${glyph(bg ? (i.title.startsWith('needs') ? 'blocked' : 'done') : i.kind === 'ready' || i.kind === 'reply' ? 'done' : 'idle')}
            ${uLogo}
            <div class="text"><div class="t1">${esc(i.agent)}</div><div class="t2">${esc(i.title)}</div>${g ? `<div class="gist">${esc(g)}</div>` : ''}</div>
            <span class="side">${ago(i.at)}</span>
            <button type="button" class="x" data-dismiss="${i.id}" aria-label="Clear">${xIcon}</button>
          </div>`
        })
        .join('')
      bodyHtml += `</div></div>`
    } else if (!qs.length && s.agents.length) {
      bodyHtml += `<div class="section"><div class="group allclear">
        <svg width="22" height="22" viewBox="0 0 22 22" fill="none"><circle cx="11" cy="11" r="10" stroke="currentColor" stroke-width="1.6"/><path d="m6.5 11.2 3 3 6-6.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <div><b>All clear</b><span>Nothing needs you right now.</span></div>
      </div></div>`
    }

    const recent = (s.receipts || []).slice(0, 4)
    if (recent.length) {
      bodyHtml += `<div class="section"><div class="label">Recently</div><div class="activity">${recent
        .map((r) => `<div class="${r.ok ? '' : 'bad'}">${esc(r.label.replace(/^→ /, ''))} · ${esc(r.detail)}</div>`)
        .join('')}</div></div>`
    }

    return {
      topHtml,
      needsHtml,
      showSearch,
      showFilters,
      filtersHtml,
      countText: hasActiveFilter ? `${filtered.length}/${s.agents.length}` : '',
      bodyHtml, titles,
    }
  }

  function renderAgentsInto(shell) {
    if (!state) {
      agentsMounted = false
      shell.innerHTML = `${renderTopBar()}<div class="section"><div class="group"><div class="empty"><b>${offline ? 'Cannot reach your Mac' : 'Connecting to reflexd…'}</b>${offline ? 'Check Tailscale or Wi-Fi and pull to refresh.' : 'Loading live agents and inbox.'}</div></div></div>`
      return
    }
    const q = (sel) => shell.querySelector(sel)
    const parts = renderAgentsParts()
    // Mount stable regions once so live /ws/state ticks never destroy #agentSearch
    // or #agentFilters (which would cancel mobile touch-scrolling and snap scrollLeft to 0).
    if (!agentsMounted || !q('#agentFilters')) {
      shell.innerHTML = `<div id="agentsTop">${parts.topHtml}</div>
        <div id="agentsNeeds">${parts.needsHtml}</div>
        <div class="search-panel" id="agentsSearchPanel"${parts.showSearch ? '' : ' hidden'}>
          <div class="search-row">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" opacity="0.5"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            <input type="search" id="agentSearch" placeholder="Search agents, harnesses, folders, or Macs…" value="${esc(searchQuery)}" autocomplete="off" spellcheck="false">
            <span class="search-count" id="agentSearchCount"${parts.countText ? '' : ' hidden'}>${esc(parts.countText)}</span>
            <button type="button" class="search-clear" id="agentSearchClear" data-clear-search aria-label="Clear search"${searchQuery ? '' : ' hidden'}>×</button>
          </div>
          <div class="filters-wrap" id="agentFiltersWrap"${parts.showFilters ? '' : ' hidden'}>
            <div class="filters" id="agentFilters">${parts.filtersHtml}</div>
          </div>
        </div>
        <div id="agentsBody">${parts.bodyHtml}</div>`
      agentsMounted = true
      const topEl = q('#agentsTop')
      if (topEl) topEl.dataset.sig = parts.topHtml
      const needsEl = q('#agentsNeeds')
      if (needsEl) needsEl.dataset.sig = parts.needsHtml
      const bodyEl = q('#agentsBody')
      if (bodyEl) bodyEl.dataset.sig = parts.bodyHtml
      updateAgentTitles(bodyEl, parts.titles)
      const fEl = q('#agentFilters')
      if (fEl) {
        fEl.dataset.sig = parts.filtersHtml
        bindFilterStrip(fEl)
        fEl.scrollLeft = filtersScrollLeft
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            fEl.scrollLeft = filtersScrollLeft
            syncFilterFades(fEl)
          })
        } else {
          syncFilterFades(fEl)
        }
      }
      return
    }

    setHtmlIfChanged(q('#agentsTop'), parts.topHtml)
    setHtmlIfChanged(q('#agentsNeeds'), parts.needsHtml)

    const panel = q('#agentsSearchPanel')
    if (panel) panel.hidden = !parts.showSearch
    const inp = q('#agentSearch')
    if (inp && document.activeElement !== inp && inp.value !== searchQuery) {
      inp.value = searchQuery
    }
    const cnt = q('#agentSearchCount')
    if (cnt) {
      cnt.hidden = !parts.countText
      if (cnt.textContent !== parts.countText) cnt.textContent = parts.countText
    }
    const clr = q('#agentSearchClear')
    if (clr) clr.hidden = !searchQuery

    const fWrap = q('#agentFiltersWrap')
    const fEl = q('#agentFilters')
    if (fWrap) fWrap.hidden = !parts.showFilters
    if (fEl && parts.showFilters) {
      bindFilterStrip(fEl)
      if (fEl.dataset.sig !== parts.filtersHtml) {
        if (filtersTouching) {
          filtersPendingHtml = parts.filtersHtml
        } else {
          filtersPendingHtml = null
          fEl.innerHTML = parts.filtersHtml
          fEl.dataset.sig = parts.filtersHtml
          fEl.scrollLeft = filtersScrollLeft
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              fEl.scrollLeft = filtersScrollLeft
              syncFilterFades(fEl)
            })
          } else {
            syncFilterFades(fEl)
          }
        }
      } else {
        syncFilterFades(fEl)
      }
    }

    const body = q('#agentsBody')
    setHtmlIfChanged(body, parts.bodyHtml)
    updateAgentTitles(body, parts.titles)
  }

  function renderDesktopsTab() {
    const isSecure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '[::1]'
    let h = renderTopBar()

    if (!isSecure) {
      h += `<div class="callout">
        <div>
          <b>Enable Tailscale HTTPS for Mac desktop streaming</b>
          Browsers require HTTPS (or localhost) for WebCodecs hardware video decoding, clipboard sync, and Fullscreen Keyboard Lock. Turn on HTTPS in <b>Reflex → Settings → Phone → Enable HTTPS</b>.
        </div>
      </div>`
    }

    if (desktopsLoading && desktops.length === 0) {
      h += `<div class="section"><div class="group"><div class="empty"><b>Discovering your Macs…</b>Checking this Mac and connected herdr-core machines.</div></div></div>`
      return h
    }

    if (desktops.length === 0) {
      h += `<div class="section"><div class="group"><div class="empty"><b>No Macs found</b>Add Macs in Reflex → Settings → Machines to stream their screens here.</div></div></div>`
      return h
    }

    h += `<div class="section"><div class="label">Desktops <span class="n">${desktops.length}</span></div><div class="desktop-grid">`
    h += desktops
      .map((d) => {
        const starting = startingMachines.has(d.id) || d.phase === 'starting'
        const live = d.phase === 'running'
        const st = desktopStats[d.id]
        const dotClass = live ? 'live' : starting ? 'starting' : d.error || !d.online ? 'err' : ''
        const statusLine = starting
          ? 'Starting voxl…'
          : live
            ? [
                'Streaming',
                d.viewers ? `${d.viewers} viewer${d.viewers === 1 ? '' : 's'}` : null,
                st && typeof st.fps === 'number' ? `${Math.round(st.fps)} fps` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : !d.online
              ? 'Offline'
              : d.voxlInstalled === false
                ? 'voxl not installed'
                : d.voxlVersion
                  ? `Ready · voxl ${d.voxlVersion}`
                  : d.model && !d.local
                    ? d.model
                    : 'Ready'

        let errBlock = ''
        if (d.error && !live) {
          const showInstall = d.errorCode === 'not_installed'
          const showScreenPerm = d.errorCode === 'screen_recording_denied'
          const showAccPerm = d.errorCode === 'accessibility_denied' || d.accessibilityWarning
          const installCmd =
            d.os === 'linux'
              ? 'sudo apt-get install -y libx264-dev libopus-dev libyuv-dev libx11-dev libxfixes-dev libxdamage-dev libxrandr-dev libxtst-dev libxi-dev libxext-dev libpulse-dev libclang-dev clang esbuild pkg-config && cargo install --locked voxl-server'
              : 'brew install x264 opus pkgconf esbuild && cargo install voxl-server'
          errBlock = `<div class="dcard-err">
            ${esc(d.error)}
            ${showInstall ? `<div class="dcard-cmd">${esc(installCmd)}</div>` : ''}
            ${
              showScreenPerm
                ? `<div style="margin-top:8px"><button type="button" class="btn sm" data-perm-machine="${esc(d.id)}" data-perm-pane="screen">Open Screen Recording Settings</button></div>`
                : ''
            }
            ${
              showAccPerm
                ? `<div style="margin-top:8px"><button type="button" class="btn sm" data-perm-machine="${esc(d.id)}" data-perm-pane="accessibility">Open Accessibility Settings</button></div>`
                : ''
            }
          </div>`
        } else if (d.accessibilityWarning && live) {
          errBlock = `<div class="dcard-err">
            Accessibility permission is missing on ${esc(d.name || d.id)} — video works, input is blocked.
            <div style="margin-top:8px"><button type="button" class="btn sm" data-perm-machine="${esc(d.id)}" data-perm-pane="accessibility">Open Accessibility Settings</button></div>
          </div>`
        } else if (d.voxlInstalled === false && !live) {
          errBlock = `<div class="dcard-err">
            Install <b>voxl</b> on ${d.local ? 'this Mac' : esc(d.name || d.id)}:
            <div class="dcard-cmd">brew install x264 opus pkgconf esbuild && cargo install voxl-server</div>
          </div>`
        }

        const micTag = d.micDevice
          ? `<span class="dcard-tag ok">Mic · ${esc(d.micDevice)}</span>`
          : d.micMissingLoopback
            ? `<span class="dcard-tag" title="Install BlackHole 2ch on this Mac for phone microphone passthrough">No mic loopback (brew install blackhole-2ch)</span>`
            : ''

        return `<div class="dcard${live ? ' live' : ''}">
          <div class="dcard-head">
            <div class="dcard-icon${d.local ? ' local' : ''}">
              ${macHardwareSvg(d)}
              <span class="dot ${dotClass}"></span>
            </div>
            <div class="dcard-meta">
              <b>${esc(d.name || d.id)}</b>
              <span>${d.local ? 'This Mac' : d.directUrl ? esc(new URL(d.directUrl).host) : esc(d.host || d.id)}${d.model && d.model !== 'This Mac' ? ` · ${esc(d.model)}` : ''}</span>
            </div>
          </div>
          <div class="dcard-status"><span>${esc(statusLine)}${d.readOnly ? ' · Watch' : ''}</span>${micTag}</div>
          ${errBlock}
          <div class="dcard-actions">
            <button type="button" class="btn primary" data-stream="${esc(d.id)}"${live && d.readOnly ? ' data-stream-mode="ro"' : ''} ${starting || !d.online ? 'disabled' : ''}>${starting ? 'Starting…' : live ? 'Connect' : 'Stream'}</button>
            ${!live ? `<button type="button" class="btn" data-stream-ro="${esc(d.id)}" ${starting || !d.online ? 'disabled' : ''}>Watch</button>` : ''}
            ${live ? `<button type="button" class="btn danger" data-stream-stop="${esc(d.id)}">Stop</button>` : ''}
          </div>
        </div>`
      })
      .join('')
    h += `</div></div>`

    if (desktopSettings) {
      const s = desktopSettings
      const prof = s.profile || 'sharp'
      const profiles = [
        ['sharp', 'Sharp'],
        ['balanced', 'Balanced'],
        ['low-bandwidth', 'Low BW'],
        ['stock', 'Stock'],
      ]
      const optList = (items, cur) =>
        items
          .map(([val, label]) => `<option value="${esc(String(val))}"${String(cur) === String(val) ? ' selected' : ''}>${esc(label)}</option>`)
          .join('')
      const fmtMbps = (kbps) => (kbps % 1000 === 0 ? String(kbps / 1000) : (kbps / 1000).toFixed(1))
      const summaryLine = `${s.preset} · CRF ${s.crf} (still ${s.paintoverCrf}) · ${fmtMbps(s.minKbps)}–${fmtMbps(s.maxKbps)} Mbps · ${s.framerate} fps`
      h += `<div class="section" data-desk-settings>
        <div class="label">Stream Quality <span class="n">${esc(prof === 'custom' ? 'Custom' : prof)}</span></div>
        <div class="group ds-card">
          <div class="ds-head">
            <div class="seg ds-seg">${profiles
              .map(
                ([id, label]) =>
                  `<button type="button" data-ds-profile="${id}" aria-pressed="${prof === id}">${label}</button>`,
              )
              .join('')}</div>
            <div class="ds-sub">${esc(summaryLine)}</div>
          </div>
          <div class="pref-row">
            <div><b>Live Stats HUD</b><span>Show fps, Mbps, decode/server ms, codec &amp; queue on streams.</span></div>
            <button type="button" class="btn sm${s.showStats ? ' primary' : ''}" data-ds-toggle="showStats">${s.showStats ? 'On' : 'Off'}</button>
          </div>
          <div class="pref-row">
            <div><b>System Audio</b><span>Stream desktop audio (Opus ${Math.round((s.audioBitrate || 128000) / 1000)} kbps).</span></div>
            <button type="button" class="btn sm${s.audioEnabled ? ' primary' : ''}" data-ds-toggle="audioEnabled">${s.audioEnabled ? 'On' : 'Off'}</button>
          </div>
          ${
            s.audioEnabled
              ? `<div class="pref-row">
            <div><b>Audio Buffer</b><span>Smooths video bursts &amp; Tailscale jitter without clicks. Reload stream tab to apply.</span></div>
            <select class="ds-select" data-ds-field="audioBuffer">${optList(
              [
                ['adaptive', 'Adaptive'],
                ['low', 'Low Latency (50 ms)'],
                ['smooth', 'Smooth (140 ms+)'],
              ],
              s.audioBuffer || 'adaptive',
            )}</select>
          </div>`
              : ''
          }
          <div class="pref-row">
            <div><b>Match Viewer Resolution</b><span>Dynamically resize this Mac's display to match the viewer window.</span></div>
            <button type="button" class="btn sm${s.enableResize ? ' primary' : ''}" data-ds-toggle="enableResize">${s.enableResize ? 'On' : 'Off'}</button>
          </div>
          <div class="pref-row">
            <div><b>Clipboard Sync</b><span>Direction for copy/paste sync between viewer and Mac.</span></div>
            <select class="ds-select" data-ds-field="enableClipboard">${optList(
              [
                ['true', 'Two-way'],
                ['in', 'To Mac only'],
                ['out', 'From Mac only'],
                ['false', 'Off'],
              ],
              s.enableClipboard,
            )}</select>
          </div>
          <div class="ds-adv-wrap">
            <button type="button" class="ds-adv-toggle" data-ds-adv-toggle aria-expanded="${desktopAdvOpen}">
              <span>Advanced Encoder &amp; Capture Settings</span>
              <svg class="ds-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
            </button>
            <div data-ds-adv-body${desktopAdvOpen ? '' : ' hidden'}>
              <div class="ds-adv-grid">
                    <label class="ds-field"><span>x264 Preset</span>
                      <select class="ds-select" data-ds-field="preset">${optList(
                        [
                          ['ultrafast', 'ultrafast (Baseline)'],
                          ['superfast', 'superfast (High · Recommended)'],
                          ['veryfast', 'veryfast (High)'],
                          ['faster', 'faster (High)'],
                          ['fast', 'fast (High · Heavy CPU)'],
                        ],
                        s.preset,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Base CRF (10–35, lower = sharper)</span>
                      <input type="number" class="ds-input" min="10" max="35" step="1" data-ds-num="crf" value="${s.crf}" />
                    </label>
                    <label class="ds-field"><span>Still Paint-Over CRF (8–30)</span>
                      <input type="number" class="ds-input" min="8" max="30" step="1" data-ds-num="paintoverCrf" value="${s.paintoverCrf}" />
                    </label>
                    <label class="ds-field"><span>Paint-Over Burst (0–8 frames)</span>
                      <input type="number" class="ds-input" min="0" max="8" step="1" data-ds-num="paintoverBurst" value="${s.paintoverBurst}" />
                    </label>
                    <label class="ds-field"><span>Paint-Over Delay (50–1000 ms)</span>
                      <input type="number" class="ds-input" min="50" max="1000" step="10" data-ds-num="paintoverDelayMs" value="${s.paintoverDelayMs}" />
                    </label>
                    <label class="ds-field"><span>Framerate Cap</span>
                      <select class="ds-select" data-ds-num="framerate">${optList(
                        [
                          [15, '15 fps'],
                          [24, '24 fps'],
                          [30, '30 fps'],
                          [45, '45 fps'],
                          [60, '60 fps'],
                          [90, '90 fps'],
                          [120, '120 fps'],
                        ],
                        s.framerate,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Min Bitrate Floor (kbps)</span>
                      <input type="number" class="ds-input" min="500" max="25000" step="500" data-ds-num="minKbps" value="${s.minKbps}" />
                    </label>
                    <label class="ds-field"><span>Max Bitrate Ceiling (kbps)</span>
                      <input type="number" class="ds-input" min="2000" max="100000" step="1000" data-ds-num="maxKbps" value="${s.maxKbps}" />
                    </label>
                    <label class="ds-field"><span>Encoder Threads</span>
                      <select class="ds-select" data-ds-num="encoderThreads">${optList(
                        [
                          [0, 'Auto (cores/4)'],
                          [1, '1 thread'],
                          [2, '2 threads'],
                          [3, '3 threads'],
                          [4, '4 threads'],
                          [6, '6 threads'],
                          [8, '8 threads'],
                        ],
                        s.encoderThreads,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Convert Threads (1–8)</span>
                      <input type="number" class="ds-input" min="1" max="8" step="1" data-ds-num="convertThreads" value="${s.convertThreads}" />
                    </label>
                    <label class="ds-field"><span>Max Capture Pixels</span>
                      <select class="ds-select" data-ds-num="maxCapturePixels">${optList(
                        [
                          [921600, '720p (0.9M px)'],
                          [2073600, '1080p (2.1M px)'],
                          [3686400, '1440p (3.7M px)'],
                          [4096000, '2560×1600 (4.1M px)'],
                          [8294400, '4K (8.3M px)'],
                        ],
                        s.maxCapturePixels,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Capture Scale (0 = Auto)</span>
                      <select class="ds-select" data-ds-float="captureScale">${optList(
                        [
                          [0, 'Auto (native within budget)'],
                          [1, '1.0×'],
                          [1.25, '1.25×'],
                          [1.5, '1.5×'],
                          [1.75, '1.75×'],
                          [2, '2.0× (Full Retina)'],
                        ],
                        s.captureScale,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Audio Bitrate</span>
                      <select class="ds-select" data-ds-num="audioBitrate">${optList(
                        [
                          [64000, '64 kbps'],
                          [96000, '96 kbps'],
                          [128000, '128 kbps'],
                          [192000, '192 kbps'],
                          [256000, '256 kbps'],
                        ],
                        s.audioBitrate,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Scroll Speed (px/notch)</span>
                      <input type="number" class="ds-input" min="40" max="480" step="10" data-ds-num="scrollPxPerNotch" value="${s.scrollPxPerNotch}" />
                    </label>
                    <label class="ds-field"><span>Stripes (Experimental)</span>
                      <select class="ds-select" data-ds-num="stripes">${optList(
                        [
                          [1, '1 (Standard)'],
                          [2, '2 stripes'],
                          [4, '4 stripes'],
                        ],
                        s.stripes,
                      )}</select>
                    </label>
                    <label class="ds-field"><span>Frame Coalesce (µs)</span>
                      <input type="number" class="ds-input" min="0" max="16000" step="500" data-ds-num="coalesceUs" value="${s.coalesceUs}" />
                    </label>
                    <div class="ds-field ds-field-row">
                      <span>Adaptive Threads</span>
                      <button type="button" class="btn sm${s.adaptiveThreads ? ' primary' : ''}" data-ds-toggle="adaptiveThreads">${s.adaptiveThreads ? 'On' : 'Off'}</button>
                    </div>
                    <div class="ds-field ds-field-row">
                      <span>Host Cursor in Video</span>
                      <button type="button" class="btn sm${s.showCursor ? ' primary' : ''}" data-ds-toggle="showCursor">${s.showCursor ? 'On' : 'Off'}</button>
                    </div>
                  </div>
                  <div class="ds-adv-foot">
                    <div class="ds-flags">${esc(desktopSettingsArgs.join(' '))}</div>
                    <button type="button" class="btn sm" data-ds-profile="sharp">Reset to Sharp</button>
                  </div>
            </div>
          </div>
        </div>
      </div>`
    }
    return h
  }

  function renderSettingsTab() {
    const autoTheme = THEMES[isDark() ? 'Tokyo Night' : 'Tokyo Night Day']
    const themeTile = (name, t, label) =>
      `<button type="button" class="theme" data-set-term="${esc(name)}" aria-pressed="${themeName === name}"><span class="swatch" style="background:${t[0]};color:${t[2].split(' ')[4]}">Aa</span><span>${esc(label)}</span></button>`

    let h = renderTopBar()
    h += `<div class="section"><div class="label">Ask</div><div class="group">
      <div class="pref-row"><div><b>Use images for routing</b><span>${serverConfig.decisionImages
        ? 'Send up to four previews to the decision model while typing on this device.'
        : 'Text only. Check the decision model and routing settings on your Mac.'}</span></div>
        <button type="button" class="btn sm" data-ask-images aria-pressed="${useAskImages()}" ${serverConfig.decisionImages ? '' : 'disabled'}>${useAskImages() ? 'On' : 'Off'}</button>
      </div></div></div>`
    h += `<div class="section"><div class="label">Appearance</div><div class="group" style="padding:14px">
      <div class="seg">${[
        ['system', 'System'],
        ['light', 'Light'],
        ['dark', 'Dark'],
      ]
        .map(([v, l]) => `<button type="button" data-set-appearance="${v}" aria-pressed="${appearance === v}">${l}</button>`)
        .join('')}</div>
    </div></div>`

    h += `<div class="section"><div class="label">Terminal Theme</div><div class="group" style="padding:14px">
      <div class="themes">${themeTile('Auto', autoTheme, 'Auto')}${Object.keys(THEMES)
        .map((n) => themeTile(n, THEMES[n], n))
        .join('')}</div>
    </div></div>`

    h += `<div class="section"><div class="label">Mobile Terminal & Code Keyboard</div><div class="group">
      <div class="pref-row">
        <div><b>Font size</b><span>Pinch to zoom inside any terminal.</span></div>
        <div style="display:flex;align-items:center;gap:8px">
          <button type="button" class="btn sm" data-fs-delta="-1">−</button>
          <span style="font:600 13px var(--mono);min-width:32px;text-align:center">${fontSize}px</span>
          <button type="button" class="btn sm" data-fs-delta="1">+</button>
        </div>
      </div>
      <div class="pref-row">
        <div><b>Scale Mac-sized terminal</b><span>Fit a wider Mac window cleanly without taking its size.</span></div>
        <button type="button" class="btn sm" data-toggle-scale>${scaleObserver ? 'On' : 'Pan 1:1'}</button>
      </div>
      <div class="pref-row">
        <div><b>Code Keyboard height</b><span>Size of keys in the custom programmer keyboard.</span></div>
        <div class="seg" style="width:190px">${[
          ['compact', 'S'],
          ['normal', 'M'],
          ['tall', 'L'],
        ]
          .map(([v, l]) => `<button type="button" data-kbd-scale="${v}" aria-pressed="${kbdScale === v}">${l}</button>`)
          .join('')}</div>
      </div>
      <div class="pref-row">
        <div><b>Key callout popup</b><span>Show magnified symbol above finger when swiping corners.</span></div>
        <button type="button" class="btn sm" data-toggle-preview>${kbdPreview ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Haptic feedback</b><span>Subtle tap vibration on supported phones.</span></div>
        <button type="button" class="btn sm" data-toggle-haptics>${kbdHaptics ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Key repeat</b><span>Hold a key or spacebar arrow to repeat continuously.</span></div>
        <button type="button" class="btn sm" data-toggle-repeat>${kbdRepeat ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Dynamic tap zones</b><span>Subtly expand likely next keys and adapt to thumb offset.</span></div>
        <button type="button" class="btn sm" data-toggle-dynamic-zones>${kbdDynamicZones ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Optimistic typing</b><span>Show keystrokes immediately on remote machines, sandboxes, and mobile links before the echo returns.</span></div>
        <button type="button" class="btn sm" data-toggle-echo>${optimisticEcho ? 'On' : 'Off'}</button>
      </div>
    </div></div>`

    h += `<div class="section"><div class="label">Connection</div><div class="group">
      <div class="pref-row">
        <div><b>Terminal stream</b><span>Auto separates screen updates on compatible connections. Single keeps one socket. Bytes preserves terminal controls. Raw uses the legacy stream. Applies on next connection.</span></div>
        <button type="button" class="btn sm" data-stream-mode-cycle>${{auto: 'Auto', single: 'Single', bytes: 'Bytes', raw: 'Raw'}[streamMode]}</button>
      </div>
      <div class="pref-row"><div><b>Origin</b><span>${esc(location.origin)} (${location.protocol === 'https:' ? 'HTTPS secure context' : location.hostname === '127.0.0.1' || location.hostname === 'localhost' ? 'Local secure context' : 'HTTP — enable Tailscale HTTPS'})</span></div></div>
      <div class="pref-row signout-row">
        <div><b>Sign out this browser</b><span>Clears local token; scan a fresh QR code on your Mac to pair again.</span></div>
        <button type="button" class="btn sm danger signout-btn" data-signout aria-label="Sign Out" title="Sign Out">
          <svg class="signout-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          <span class="signout-label">Sign Out</span>
        </button>
      </div>
    </div></div>`

    return h
  }

  function isMdNoiseDivider(text) {
    const t = String(text || '').trim()
    if (!t) return false
    if (/^[─━═—\-_│┃╭╮╰╯┌┐└┘├┤┬┴┼\s]+$/.test(t)) return true
    if (/[─━═]{4,}/.test(t)) return true
    return false
  }

  function feedDisplayTitle(rawTitle, body, source) {
    const title = cleanDisplayTitle(rawTitle, body)
    if (source !== 'passive' || !title) return title
    const first = parseMdBlocks(body || '')[0]
    if (!first) return title
    const opening = first.type === 'heading' ? first.text : first.type === 'list' ? first.items[0]?.text : first.lines?.[0]
    if (!opening) return title
    // Compare escaped text after removing only the markup emitted by the renderer.
    const visible = (s) => renderInlineMd(s).replace(/<[^>]*>/g, '')
    return opening === title || visible(opening) === visible(title) ? '' : title
  }

  function cleanDisplayTitle(rawTitle, body) {
    const t = String(rawTitle || '').trim()
    if (t && !isMdNoiseDivider(t)) return t
    const blocks = parseMdBlocks(body || '')
    for (const b of blocks) {
      if (b.type === 'heading' && b.text) return b.text
      if (b.type === 'list' && b.items[0]?.text) {
        const s = b.items[0].text
        return s.length > 96 ? `${s.slice(0, 95)}…` : s
      }
      if (b.type === 'paragraph' && b.lines[0]) {
        const s = b.lines[0].trim()
        if (s.length >= 6) return s.length > 96 ? `${s.slice(0, 95)}…` : s
      }
    }
    return ''
  }

  function renderInlineMd(raw) {
    // Protect inline code spans and links before applying emphasis (never mangles snake_case).
    const tokens = []
    const stash = (html) => {
      const idx = tokens.push(html) - 1
      return `\u0000M${idx}\u0000`
    }
    let s = esc(raw)
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code class="md-code">${code}</code>`))
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
      stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`),
    )
    s = s.replace(/\[([^\]]+)\]\((file:\/\/[^\s)]+)\)/g, (_, label, url) => {
      const filePath = decodeURIComponent(url.replace(/^file:\/\//i, '').split('#')[0])
      if (isReadableDocPath(filePath)) {
        return stash(
          `<button type="button" class="md-code md-file md-doc-link" data-read-doc="${esc(filePath)}" data-doc-label="${label}" title="Read ${esc(filePath)}">${label}</button>`,
        )
      }
      return stash(`<code class="md-code md-file" title="${url}">${label}</code>`)
    })
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)/g, (m, pre, rawUrl) => {
      let url = rawUrl
      let trail = ''
      while (/[.,;:!?]$/.test(url)) {
        trail = url.slice(-1) + trail
        url = url.slice(0, -1)
      }
      return `${pre}${stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}${trail}`
    })
    s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/(^|[^a-zA-Z0-9])__([^_\n]+)__(?=$|[^a-zA-Z0-9])/g, '$1<strong>$2</strong>')
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    s = s.replace(/(^|[\s(])\*([^*\s][^*\n]*?[^*\s]|[^*\s])\*(?=$|[\s).,!?:;])/g, '$1<em>$2</em>')
    s = s.replace(/(^|[^a-zA-Z0-9_])_([^_\s][^_\n]*?[^_\s]|[^_\s])_(?=$|[^a-zA-Z0-9_])/g, '$1<em>$2</em>')
    return s.replace(/\u0000M(\d+)\u0000/g, (_, i) => tokens[Number(i)] || '')
  }

  function parseMdTableRow(line) {
    const trimmed = String(line || '').trim()
    if (!trimmed.includes('|')) return null
    let s = trimmed
    if (s.startsWith('|')) s = s.slice(1)
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
    const cells = []
    let cur = ''
    let inCode = false
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (ch === '\\' && s[i + 1] === '|') {
        cur += '|'
        i++
        continue
      }
      if (ch === '`') {
        inCode = !inCode
        cur += ch
        continue
      }
      if (ch === '|' && !inCode) {
        cells.push(cur.trim())
        cur = ''
        continue
      }
      cur += ch
    }
    cells.push(cur.trim())
    return cells.length >= 2 ? cells : null
  }

  function isMdTableSep(line) {
    const cells = parseMdTableRow(line)
    if (!cells || cells.length < 2) return false
    return cells.every((c) => /^:?-{2,}:?$/.test(c.trim()))
  }

  function parseMdListLine(line) {
    const expanded = line.replace(/\t/g, '  ')
    const indentMatch = /^( *)/.exec(expanded)
    const spaces = indentMatch ? indentMatch[1].length : 0
    const rest = expanded.slice(spaces)
    const um = /^[-*•●⏺]\s+(.+)$/.exec(rest)
    if (um) return {ordered: false, marker: '•', spaces, text: um[1].trim()}
    const om = /^(\d{1,3})[.)]\s+(.+)$/.exec(rest)
    if (om) return {ordered: true, marker: `${om[1]}.`, spaces, text: om[2].trim()}
    return null
  }

  function isMdHorizontalRule(trimmed) {
    if (isMdNoiseDivider(trimmed) && trimmed.replace(/\s+/g, '').length >= 3) return true
    const compact = trimmed.replace(/\s+/g, '')
    return compact.length >= 3 && (/^-+$/.test(compact) || /^\*+$/.test(compact) || /^_+$/.test(compact))
  }

  function parseMdBlocks(raw) {
    const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n')
    const blocks = []
    let i = 0
    while (i < lines.length) {
      const line = lines[i]
      const trimmed = line.trim()
      if (!trimmed) {
        i++
        continue
      }
      // Fenced code block
      const fm = /^(```|~~~)(.*)$/.exec(trimmed)
      if (fm) {
        const marker = fm[1]
        const lang = fm[2].trim()
        const codeLines = []
        i++
        while (i < lines.length) {
          const ct = lines[i].trim()
          if (ct.startsWith(marker) && ct.slice(marker.length).trim() === '') {
            i++
            break
          }
          codeLines.push(lines[i])
          i++
        }
        if (codeLines.length) blocks.push({type: 'code', lang, code: codeLines.join('\n')})
        continue
      }
      // Heading (#..######)
      const hm = /^#{1,6}\s+(.+)$/.exec(trimmed)
      if (hm) {
        blocks.push({type: 'heading', text: hm[1].trim()})
        i++
        continue
      }
      // Horizontal rule
      if (isMdHorizontalRule(trimmed)) {
        blocks.push({type: 'rule'})
        i++
        continue
      }
      // GFM pipe table
      if (i + 1 < lines.length) {
        const headers = parseMdTableRow(line)
        if (headers && isMdTableSep(lines[i + 1])) {
          i += 2
          const rows = []
          while (i < lines.length) {
            const rt = lines[i].trim()
            if (!rt || !rt.includes('|') || /^#{1,6}\s+/.test(rt) || /^(```|~~~)/.test(rt)) break
            if (isMdTableSep(lines[i])) {
              i++
              continue
            }
            const cells = parseMdTableRow(lines[i])
            if (!cells) break
            while (cells.length < headers.length) cells.push('')
            rows.push(cells.slice(0, headers.length))
            i++
          }
          blocks.push({type: 'table', headers, rows})
          continue
        }
      }
      // Blockquote
      if (trimmed === '>' || trimmed.startsWith('> ')) {
        const qLines = []
        while (i < lines.length) {
          const qt = lines[i].trim()
          if (qt.startsWith('> ')) {
            qLines.push(qt.slice(2))
            i++
          } else if (qt === '>') {
            qLines.push('')
            i++
          } else break
        }
        blocks.push({type: 'quote', lines: qLines})
        continue
      }
      // List (unordered or ordered)
      const firstLi = parseMdListLine(line)
      if (firstLi) {
        const ordered = firstLi.ordered
        const items = []
        const baseSpaces = firstLi.spaces
        while (i < lines.length) {
          const cur = lines[i]
          const ct = cur.trim()
          if (!ct) break
          const li = parseMdListLine(cur)
          if (li && li.ordered === ordered) {
            items.push({marker: li.marker, indent: Math.min(3, Math.floor(Math.max(0, li.spaces - baseSpaces) / 2)), text: li.text})
            i++
          } else if (
            items.length > 0 &&
            !li &&
            !/^#{1,6}\s+/.test(ct) &&
            !isMdHorizontalRule(ct) &&
            !/^(```|~~~)/.test(ct) &&
            !ct.startsWith('> ') &&
            !(i + 1 < lines.length && parseMdTableRow(cur) && isMdTableSep(lines[i + 1]))
          ) {
            const prevText = items[items.length - 1].text
            const endsSentence = /[.!?)]$/.test(prevText)
            const indentedLower = /^ {2,}/.test(cur) && /^[a-z]/.test(ct)
            if (!endsSentence || indentedLower) {
              items[items.length - 1].text = `${prevText} ${ct}`
              i++
              continue
            }
            break
          } else {
            break
          }
        }
        blocks.push({type: 'list', ordered, items})
        continue
      }
      // Paragraph
      const pLines = []
      while (i < lines.length) {
        const cur = lines[i]
        const ct = cur.trim()
        if (!ct) break
        if (
          pLines.length > 0 &&
          (/^(```|~~~)/.test(ct) ||
            /^#{1,6}\s+/.test(ct) ||
            isMdHorizontalRule(ct) ||
            ct.startsWith('> ') ||
            parseMdListLine(cur) ||
            (i + 1 < lines.length && parseMdTableRow(cur) && isMdTableSep(lines[i + 1])))
        ) {
          break
        }
        pLines.push(ct)
        i++
      }
      if (pLines.length) blocks.push({type: 'paragraph', lines: pLines})
    }
    return blocks
  }

  function renderFeedMd(raw) {
    const blocks = parseMdBlocks(raw)
    return blocks
      .map((b) => {
        if (b.type === 'heading') {
          return `<div class="md-h">${renderInlineMd(b.text)}</div>`
        }
        if (b.type === 'paragraph') {
          return `<p class="md-p">${b.lines.map(renderInlineMd).join('<br>')}</p>`
        }
        if (b.type === 'list') {
          const tag = b.ordered ? 'ol' : 'ul'
          const inner = b.items
            .map((it) => `<li${it.indent > 0 ? ` style="margin-left:${it.indent * 12}px"` : ''}>${renderInlineMd(it.text)}</li>`)
            .join('')
          return `<${tag} class="md-list">${inner}</${tag}>`
        }
        if (b.type === 'quote') {
          return `<blockquote class="md-quote">${b.lines.map(renderInlineMd).join('<br>')}</blockquote>`
        }
        if (b.type === 'code') {
          return `<pre class="md-pre"><code>${esc(b.code)}</code></pre>`
        }
        if (b.type === 'table') {
          const head = `<thead><tr>${b.headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join('')}</tr></thead>`
          const body = b.rows.length
            ? `<tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineMd(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
            : ''
          return `<div class="md-table-wrap"><table class="md-table">${head}${body}</table></div>`
        }
        if (b.type === 'rule') {
          return `<hr class="md-hr">`
        }
        return ''
      })
      .join('')
  }

  function renderFeedMdCompact(raw) {
    const blocks = parseMdBlocks(raw)
    const lines = []
    for (const b of blocks.slice(0, 6)) {
      if (b.type === 'heading') lines.push(`<strong class="md-h-inline">${renderInlineMd(b.text)}</strong>`)
      else if (b.type === 'paragraph') lines.push(renderInlineMd(b.lines.join(' ')))
      else if (b.type === 'list') {
        for (const it of b.items.slice(0, 3)) lines.push(`${esc(it.marker)} ${renderInlineMd(it.text)}`)
      } else if (b.type === 'quote') lines.push(`│ ${renderInlineMd(b.lines.join(' '))}`)
      else if (b.type === 'code') {
        const first = b.code.split('\n').find((l) => l.trim())
        if (first) lines.push(`<code class="md-code">${esc(first.trim())}</code>`)
      } else if (b.type === 'table') {
        const summary = b.headers.filter(Boolean).join(' · ')
        if (summary) lines.push(`<strong>${renderInlineMd(summary)}</strong>`)
      }
    }
    return lines.join('\n')
  }

  function feedKindMeta(kind) {
    switch (kind) {
      case 'decision':
        return {label: 'Decision', cls: 'decision'}
      case 'question':
        return {label: 'Question', cls: 'decision'}
      case 'review':
      case 'artifact':
        return {label: 'Review', cls: 'artifact'}
      case 'blocker':
        return {label: 'Blocker', cls: 'blocker'}
      case 'discovery':
        return {label: 'Discovery', cls: 'handoff'}
      case 'handoff':
        return {label: 'Handoff', cls: 'handoff'}
      default:
        return {label: 'Update', cls: 'update'}
    }
  }

  const REEL_ICONS = {
    open: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M9 7h8v8"/></svg>`,
    resume: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
    reply: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`,
    check: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    clock: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`,
    thumbsDown: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3z"/><path d="M17 2h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>`,
    dismiss: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
    soundOn: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
    soundOff: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
    expand: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
    eye: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
    eyeOff: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`,
    film: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 4v16M17 4v16M2 9h5M17 9h5M2 15h5M17 15h5"/></svg>`,
    photo: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5-11 9"/></svg>`,
    audio: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16M8 8v8M16 7v10M4 11v2M20 10v4"/></svg>`,
    doc: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`,
    bubbleFill: `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-6.2l-3.6 3.2A.8.8 0 0 1 9 20.6V18H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg>`,
    imageAdd: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-4.5-4.5L7 20"/></svg>`,
    send: `<svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    play: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 5.14v13.72a1 1 0 0 0 1.53.85l10.67-6.86a1 1 0 0 0 0-1.7L9.03 4.29A1 1 0 0 0 7.5 5.14z"/></svg>`,
    pause: `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/></svg>`,
    chevL: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
    chevR: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`,
    chevUp: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`,
    chevDown: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
  }

  const isRichMedia = (m) => m && (m.kind === 'image' || m.kind === 'video' || m.kind === 'audio')

  function fmtMediaTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '--:--'
    const s = Math.floor(sec)
    const m = Math.floor(s / 60)
    const r = s % 60
    return `${m}:${r < 10 ? '0' : ''}${r}`
  }

  function postMediaSig(post) {
    const media = Array.isArray(post.media) ? post.media : []
    const visuals = media.filter(isRichMedia)
    const mach = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    return JSON.stringify(visuals.map((m) => [m.kind, m.path, m.machine || mach]))
  }

  function postMetaSig(post) {
    const media = Array.isArray(post.media) ? post.media : []
    const files = media.filter((m) => m.kind === 'file')
    const visuals = media.filter(isRichMedia)
    const replies = Array.isArray(post.replies) ? post.replies : []
    const options = Array.isArray(post.options) ? post.options : []
    return JSON.stringify({
      status: post.status,
      title: post.title,
      body: post.body,
      kind: post.kind,
      authorName: post.authorName || post.author,
      authorKind: post.authorKind,
      authorPane: post.authorPane,
      authorLive: isPostAuthorLive(post),
      opening: feedOpening.has(post.id),
      project: post.project,
      machine: post.machine,
      userUrgency: post.userUrgency || post.urgency || post.userTier,
      userReason: post.userReason,
      source: post.source,
      resolvedBy: post.resolvedBy,
      expanded: feedExpanded.has(post.id),
      sending: feedSending.has(post.id),
      visualCount: visuals.length,
      hasPlayable: visuals.some((m) => m.kind === 'video' || m.kind === 'audio'),
      files: files.map((f) => f.path),
      options: options.map((o) => [o.key, o.label]),
      attachments: (feedAttachments[feedDraftKey(post.id, feedCarouselIdx.get(post.id) || 0)] || []).map((a) => a.path),
      replies: replies.map((r) => [r.id || r.at, r.authorLabel || r.author, r.body || r.text, r.mediaIndex || 0, r.mediaDisplayPath || '', (r.images || []).join(',')]),
    })
  }

  function repliedSlideIndicesForPost(post, visuals) {
    const set = new Set()
    const replies = Array.isArray(post?.replies) ? post.replies : []
    for (const r of replies) {
      if (r.mediaIndex && r.mediaIndex >= 1 && r.mediaIndex <= visuals.length) {
        set.add(r.mediaIndex - 1)
      } else if (r.mediaPath) {
        const i = visuals.findIndex((m) => m.path === r.mediaPath || m.displayPath === r.mediaPath)
        if (i >= 0) set.add(i)
      } else if (r.mediaDisplayPath) {
        const i = visuals.findIndex((m) => m.displayPath === r.mediaDisplayPath)
        if (i >= 0) set.add(i)
      }
    }
    return set
  }

  function replyCountForSlide(post, slide, idx) {
    const replies = Array.isArray(post?.replies) ? post.replies : []
    if (!slide) return 0
    return replies.filter((r) => {
      if (r.mediaIndex && r.mediaIndex === idx + 1) return true
      if (r.mediaPath && r.mediaPath === slide.path) return true
      if (r.mediaDisplayPath && r.mediaDisplayPath === (slide.displayPath || slide.label || leaf(slide.path))) return true
      return false
    }).length
  }

  function formatReplyStoryRef(r) {
    const bits = []
    if (r.mediaIndex) bits.push(r.mediaCount ? `${r.mediaIndex}/${r.mediaCount}` : `#${r.mediaIndex}`)
    if (r.mediaDisplayPath) bits.push(leaf(r.mediaDisplayPath))
    return bits.join(' · ')
  }

  function storyPlaceholderForSlide(authorName, slide, idx, total) {
    if (!slide) return `Reply to ${authorName}…`
    const name = leaf(slide.displayPath || slide.label || slide.path)
    return total > 1 ? `Reply on ${idx + 1}/${total} · ${name}…` : `Reply on ${name}…`
  }

  function renderReelMediaHtml(post) {
    const km = feedKindMeta(post.kind)
    const media = Array.isArray(post.media) ? post.media : []
    const visuals = media.filter(isRichMedia)
    const mach = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    if (!visuals.length) {
      return `<div class="reel-backdrop kind-${km.cls}" aria-hidden="true"></div>`
    }
    const savedIdx = Math.min(Math.max(0, feedCarouselIdx.get(post.id) || 0), visuals.length - 1)
    const multiSlide = visuals.length > 1
    const notedSlides = repliedSlideIndicesForPost(post, visuals)
    const slidesHtml = visuals
      .map((m, idx) => {
        const url = feedMediaUrl(m, mach)
        const label = m.displayPath || m.label || leaf(m.path) || m.path
        const ext = (String(m.path || '').split('.').pop() || 'AUDIO').toUpperCase().slice(0, 6)
        let inner = ''
        if (m.kind === 'video') {
          inner = `<video class="feed-video" playsinline webkit-playsinline${multiSlide ? '' : ' loop'} ${feedMuted ? 'muted' : ''} preload="metadata" src="${esc(url)}"></video>
             <div class="reel-play-badge" aria-hidden="true">${REEL_ICONS.play}</div>`
        } else if (m.kind === 'audio') {
          const bars = [32, 58, 86, 46, 94, 68, 42, 98, 76, 52, 88, 60, 44, 78, 54, 34]
            .map((h, i) => `<i style="--bh:${h}%;--bd:${(i % 6) * 0.11}s"></i>`)
            .join('')
          inner = `<div class="reel-audio-stage">
              <div class="reel-audio-badge">${esc(ext)} · Audio</div>
              <div class="reel-eq" aria-hidden="true">${bars}</div>
              <button type="button" class="reel-audio-play" data-audio-toggle aria-label="Play or pause audio">
                <span class="ico-play">${REEL_ICONS.play}</span>
                <span class="ico-pause">${REEL_ICONS.pause}</span>
              </button>
              <div class="reel-audio-name">${esc(leaf(m.path) || label)}</div>
              <div class="reel-audio-time" data-audio-time>0:00 / --:--</div>
              <audio class="feed-audio" preload="metadata" src="${esc(url)}"></audio>
            </div>`
        } else {
          inner = `<img class="feed-img" loading="lazy" decoding="async" src="${esc(url)}" alt="${esc(label)}" data-lightbox-src="${esc(url)}" data-lightbox-cap="${esc(m.displayPath || m.path || label)}">`
        }
        return `<div class="feed-slide" data-slide-idx="${idx}" data-slide-kind="${esc(m.kind)}" data-slide-label="${esc(label)}" data-slide-path="${esc(m.path || '')}" data-slide-src="${esc(url)}">${inner}</div>`
      })
      .join('')
    const storiesHtml = multiSlide
      ? `<div class="reel-stories" data-reel-stories="${esc(post.id)}" aria-label="Media slides">${visuals
          .map(
            (_, idx) =>
              `<button type="button" class="reel-story-seg${notedSlides.has(idx) ? ' has-note' : ''}" data-story-idx="${idx}" aria-label="Slide ${idx + 1}"><span class="reel-story-fill" style="width:${idx < savedIdx ? '100%' : '0%'}"></span></button>`,
          )
          .join('')}</div>`
      : ''
    return `<div class="feed-carousel" data-feed-carousel="${esc(post.id)}" aria-label="Media previews">${slidesHtml}</div>${storiesHtml}`
  }

  function renderReelChromeHtml(post) {
    const km = feedKindMeta(post.kind)
    const urgent = post.userUrgency === 'urgent' || post.urgency === 'urgent' || post.userTier === 'urgent' || post.kind === 'blocker'
    const media = Array.isArray(post.media) ? post.media : []
    const visuals = media.filter(isRichMedia)
    const files = media.filter((m) => m.kind === 'file')
    const hasVisuals = visuals.length > 0
    const savedIdx = Math.min(Math.max(0, feedCarouselIdx.get(post.id) || 0), Math.max(0, visuals.length - 1))
    const activeSlide = visuals[savedIdx] || null
    const activePlayable = activeSlide?.kind === 'video' || activeSlide?.kind === 'audio'
    const activeExpandable = activeSlide?.kind === 'image' || activeSlide?.kind === 'video'
    const replies = Array.isArray(post.replies) ? post.replies : []
    const options = Array.isArray(post.options) ? post.options : []
    const isOpen = post.status === 'open'
    const isSending = feedSending.has(post.id)
    const bodyText = String(post.body || '').trim()
    const isLong = bodyText.length > (hasVisuals ? 140 : 420) || bodyText.split('\n').length > (hasVisuals ? 3 : 10)
    const expanded = feedExpanded.has(post.id)
    const repliesOpen = feedRepliesOpen.has(post.id)
    const authorName = post.authorName || post.author || 'Agent'
    const authorLogo = harnessLogoTile(post.authorKind || authorName, true)
    const mach = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    const ts = post.updatedAt || post.at || post.createdAt || Date.now()

    const railBtns = []
    const authorLive = isPostAuthorLive(post)
    const authorResumable = !authorLive && isPostAuthorResumable(post)
    const isOpening = feedOpening.has(post.id)
    if (post.authorPane || authorResumable) {
      const btnTitle = isOpening ? 'Resuming session…' : authorResumable ? 'Resume session' : 'Open terminal'
      const btnLabel = isOpening ? 'Resuming' : authorResumable ? 'Resume' : 'Open'
      const pipCls = authorResumable ? 'reel-open-pip resume' : 'reel-open-pip'
      const pipIcon = authorResumable ? REEL_ICONS.resume : REEL_ICONS.open
      railBtns.push(`<button type="button" class="reel-rbtn avatar${isOpening ? ' opening' : ''}" data-feed-open="${esc(post.id)}" title="${btnTitle}" aria-label="${btnTitle}"${isOpening ? ' disabled' : ''}>
        <span class="reel-ricon">${authorLogo || `<span class="reel-av-char">${esc(authorName.slice(0, 1).toUpperCase())}</span>`}<span class="${pipCls}">${pipIcon}</span></span>
        <span class="reel-rlabel">${btnLabel}</span>
      </button>`)
    }
    railBtns.push(`<button type="button" class="reel-rbtn${repliesOpen ? ' active' : ''}" data-reel-thread="${esc(post.id)}" title="${replies.length ? `Comments (${replies.length}) · C` : 'Comments (C)'}" aria-label="Comments">
      <span class="reel-ricon">${REEL_ICONS.reply}${replies.length ? `<span class="reel-rbdg">${replies.length}</span>` : ''}</span>
      <span class="reel-rlabel">${replies.length ? String(replies.length) : 'Reply'}</span>
    </button>`)
    if (isOpen) {
      railBtns.push(`<button type="button" class="reel-rbtn" data-feed-resolve="${esc(post.id)}" title="Mark resolved" aria-label="Mark resolved">
        <span class="reel-ricon">${REEL_ICONS.check}</span>
        <span class="reel-rlabel">Done</span>
      </button>`)
      railBtns.push(`<button type="button" class="reel-rbtn" data-feed-snooze="${esc(post.id)}" title="Snooze 1 hour" aria-label="Snooze 1 hour">
        <span class="reel-ricon">${REEL_ICONS.clock}</span>
        <span class="reel-rlabel">Snooze</span>
      </button>`)
      railBtns.push(`<button type="button" class="reel-rbtn" data-feed-less="${esc(post.id)}" title="Less like this" aria-label="Less like this">
        <span class="reel-ricon">${REEL_ICONS.thumbsDown}</span>
        <span class="reel-rlabel">Less</span>
      </button>`)
      railBtns.push(`<button type="button" class="reel-rbtn" data-feed-dismiss="${esc(post.id)}" title="Dismiss" aria-label="Dismiss">
        <span class="reel-ricon">${REEL_ICONS.dismiss}</span>
        <span class="reel-rlabel">Skip</span>
      </button>`)
    }

    const mediaTools = []
    if (visuals.some((m) => m.kind === 'video' || m.kind === 'audio')) {
      mediaTools.push(`<button type="button" class="reel-mtool${feedMuted ? '' : ' active'}" data-reel-mute="${esc(post.id)}"${activePlayable ? '' : ' hidden'} title="${feedMuted ? 'Unmute (M)' : 'Mute (M)'}" aria-label="${feedMuted ? 'Unmute' : 'Mute'}">${feedMuted ? REEL_ICONS.soundOff : REEL_ICONS.soundOn}</button>`)
    }
    if (visuals.some((m) => m.kind === 'image' || m.kind === 'video')) {
      mediaTools.push(`<button type="button" class="reel-mtool" data-reel-expand-media="${esc(post.id)}"${activeExpandable ? '' : ' hidden'} title="Fullscreen media (F)" aria-label="Fullscreen media">${REEL_ICONS.expand}</button>`)
    }
    const mediaCapsuleHtml = mediaTools.length
      ? `<div class="reel-mtools-cap" data-reel-mtools${activePlayable || activeExpandable ? '' : ' hidden'}>${mediaTools.join('')}</div>`
      : ''

    const vbarHtml = visuals.some((m) => m.kind === 'video' || m.kind === 'audio')
      ? `<div class="reel-vbar" data-reel-vbar="${esc(post.id)}"${activePlayable ? '' : ' hidden'}>
          <span class="reel-vbar-time" data-reel-vtime>0:00 / --:--</span>
          <div class="reel-vbar-track"><div class="reel-vbar-fill" data-reel-vfill></div></div>
          <input type="range" class="reel-seek" min="0" max="1000" value="0" aria-label="Seek media">
        </div>`
      : ''

    const activeLabel = activeSlide ? activeSlide.displayPath || activeSlide.label || leaf(activeSlide.path) || activeSlide.path : ''
    const activeKindIcon = activeSlide?.kind === 'video' ? REEL_ICONS.film : activeSlide?.kind === 'audio' ? REEL_ICONS.audio : REEL_ICONS.photo
    const slideNotes = activeSlide ? replyCountForSlide(post, activeSlide, savedIdx) : 0
    const mediaChipHtml = activeSlide
      ? `<button type="button" class="reel-file-chip reel-media-chip" data-reel-expand-media="${esc(post.id)}" title="${esc(activeSlide.path || activeLabel)}">
          <span class="reel-media-ico" data-reel-mico>${activeKindIcon}</span>
          <span class="reel-media-name" data-reel-mname>${esc(activeLabel)}</span>${
            visuals.length > 1 ? `<span class="reel-counter" data-reel-counter>${savedIdx + 1}/${visuals.length}</span>` : ''
          }
        </button>${
          slideNotes > 0
            ? `<button type="button" class="reel-slide-notes" data-reel-thread="${esc(post.id)}" data-reel-slide-notes title="Notes on this slide" aria-label="${slideNotes} ${slideNotes === 1 ? 'note' : 'notes'} on this slide">${REEL_ICONS.bubbleFill}<span>${slideNotes}</span></button>`
            : `<button type="button" class="reel-slide-notes" data-reel-thread="${esc(post.id)}" data-reel-slide-notes hidden></button>`
        }`
      : ''

    const filesHtml =
      mediaChipHtml || files.length
        ? `<div class="reel-files-wrap"><div class="reel-files" data-reel-files>${mediaChipHtml}${files
            .map((f) => {
              const label = f.displayPath || f.label || leaf(f.path) || f.path
              const fMach = f.machine || mach
              if (isReadableDocPath(f.path)) {
                return `<button type="button" class="reel-file-chip reel-doc-chip" data-read-doc="${esc(f.path)}" data-doc-machine="${esc(fMach)}" data-doc-label="${esc(label)}" title="Read ${esc(f.path)}"><span class="reel-media-ico">${REEL_ICONS.doc}</span><span class="reel-file-name">${esc(label)}</span></button>`
              }
              return `<span class="reel-file-chip" title="${esc(f.path)}"><span class="reel-file-name">${esc(label)}</span></span>`
            })
            .join('')}</div></div>`
        : ''

    const optsHtml =
      isOpen && options.length
        ? `<div class="reel-opts">${options
            .map(
              (o) =>
                `<button type="button" class="reel-opt" data-feed-choice="${esc(post.id)}" data-choice-key="${esc(o.key)}" data-choice-label="${esc(o.label)}"${isSending ? ' disabled' : ''}><span class="key">${esc(o.key)}</span><span>${esc(o.label)}</span></button>`,
            )
            .join('')}</div>`
        : ''

    const dKey = feedDraftKey(post.id, savedIdx)
    const draftVal = feedDrafts[dKey] ?? feedDrafts[post.id] ?? ''
    const attached = Array.isArray(feedAttachments[dKey]) ? feedAttachments[dKey] : []
    const attachTrayHtml = attached.length
      ? `<div class="reel-attach-tray" data-reel-attach-tray="${esc(post.id)}">${attached
          .map(
            (a, i) =>
              `<div class="reel-attach-item"><img src="${esc(a.url)}" alt="${esc(a.name)}"><button type="button" class="reel-attach-rm" data-feed-rm-attach="${esc(post.id)}" data-attach-idx="${i}" aria-label="Remove image">×</button></div>`,
          )
          .join('')}</div>`
      : ''
    const placeholder = storyPlaceholderForSlide(authorName, activeSlide, savedIdx, visuals.length)
    const sheetPlaceholder = activeSlide
      ? `Add a comment on ${visuals.length > 1 ? `${savedIdx + 1}/${visuals.length} · ` : ''}${leaf(activeSlide.displayPath || activeSlide.label || activeSlide.path)}…`
      : `Add a comment for ${authorName}…`
    const closedPillHtml = !isOpen
      ? `<div class="reel-closed-pill">${esc(post.status)}${post.resolvedBy ? ` · by ${esc(post.resolvedBy)}` : ''}</div>`
      : ''
    const composerHtml = `${closedPillHtml}${attachTrayHtml}<form class="reel-reply-form" data-feed-reply-form="${esc(post.id)}">
          <button type="button" class="reel-reply-attach" data-feed-attach="${esc(post.id)}" title="Attach image (or paste / drop)" aria-label="Attach image"${isSending ? ' disabled' : ''}>${REEL_ICONS.imageAdd}</button>
          <input type="file" class="reel-reply-file" data-feed-file="${esc(post.id)}" accept="image/*" multiple hidden>
          <input type="text" class="reel-reply-input" data-feed-draft="${esc(post.id)}" data-author-name="${esc(authorName)}" value="${esc(draftVal)}" placeholder="${esc(placeholder)}" autocomplete="off"${isSending ? ' disabled' : ''}>
          <button type="submit" class="reel-reply-send" title="${!isOpen || hasVisuals ? 'Send comment (keeps status unchanged)' : 'Send reply and resolve'}" aria-label="Send reply"${isSending ? ' disabled' : ''}>${isSending ? '…' : REEL_ICONS.send}</button>
        </form>`

    const commentsSheetHtml = `<div class="reel-comments-layer" aria-hidden="${!repliesOpen}">
        <div class="reel-comments-backdrop" data-close-comments="${esc(post.id)}" aria-label="Close comments"></div>
        ${
          activePlayable
            ? `<button type="button" class="reel-sheet-mute${feedMuted ? '' : ' active'}" data-reel-mute="${esc(post.id)}" title="${feedMuted ? 'Unmute (M)' : 'Mute (M)'}" aria-label="${feedMuted ? 'Unmute' : 'Mute'}">${feedMuted ? REEL_ICONS.soundOff : REEL_ICONS.soundOn}</button>`
            : ''
        }
        <section class="reel-comments-sheet" role="dialog" aria-label="Comments">
          <div class="reel-sheet-top">
            <div class="reel-sheet-handle" data-close-comments="${esc(post.id)}" aria-hidden="true"></div>
            <div class="reel-sheet-head">
              ${!isOpen ? `<span class="reel-sheet-status">${esc(post.status)}</span>` : '<span class="reel-sheet-spacer"></span>'}
              <span class="reel-sheet-title">Comments${replies.length ? ` <em>${replies.length}</em>` : ''}</span>
              <button type="button" class="reel-sheet-close" data-close-comments="${esc(post.id)}" aria-label="Close comments">×</button>
            </div>
          </div>
          <div class="reel-comments-list">${
            replies.length
              ? replies
                  .map((r) => {
                    const isUser = r.author === 'user'
                    const isAuthor = !isUser && post.authorPane && r.author === post.authorPane
                    const refLbl = formatReplyStoryRef(r)
                    const refIdx = r.mediaIndex && r.mediaIndex >= 1 ? r.mediaIndex - 1 : -1
                    const rImgs = Array.isArray(r.images) ? r.images : []
                    const rImgsHtml = rImgs.length
                      ? `<div class="feed-reply-imgs">${rImgs
                          .map((imgPath) => {
                            const iUrl = feedMediaUrl({path: imgPath}, mach)
                            return `<img class="feed-reply-img" loading="lazy" src="${esc(iUrl)}" alt="${esc(leaf(imgPath))}" data-lightbox-src="${esc(iUrl)}" data-lightbox-cap="${esc(leaf(imgPath))}">`
                          })
                          .join('')}</div>`
                      : ''
                    const avHtml = isUser
                      ? `<span class="ig-av user">Y</span>`
                      : `<span class="ig-av agent">${authorLogo || esc((r.authorLabel || 'A').slice(0, 1).toUpperCase())}</span>`
                    return `<div class="ig-comment">
                      ${avHtml}
                      <div class="ig-comment-body">
                        <div class="ig-comment-head">
                          <b>${esc(r.authorLabel || (isUser ? 'You' : r.author))}</b>
                          <span class="ig-comment-age">${ago(r.at)}</span>
                          ${isAuthor ? '<span class="ig-comment-badge">Author</span>' : ''}
                          ${
                            refLbl
                              ? `<button type="button" class="feed-reply-ref"${refIdx >= 0 ? ` data-jump-slide="${refIdx}"` : ''} title="${esc(r.mediaPath || refLbl)}">${esc(refLbl)}</button>`
                              : ''
                          }
                        </div>
                        ${r.body || r.text ? `<div class="ig-comment-text">${renderInlineMd(r.body || r.text || '')}</div>` : ''}
                        ${rImgsHtml}
                        <button type="button" class="ig-comment-reply" data-focus-sheet-reply="${esc(post.id)}">Reply</button>
                      </div>
                    </div>`
                  })
                  .join('')
              : `<div class="reel-comments-empty"><b>No comments yet</b><span>Add a follow-up note or attach an image below.</span></div>`
          }</div>
          <div class="reel-sheet-dock">
            ${attachTrayHtml}
            <div class="reel-sheet-bar">
              <span class="ig-av user">Y</span>
              <form class="reel-reply-form sheet-form" data-feed-reply-form="${esc(post.id)}">
                <input type="file" class="reel-reply-file" data-feed-file="${esc(post.id)}" accept="image/*" multiple hidden>
                <input type="text" class="reel-reply-input" data-feed-draft="${esc(post.id)}" data-author-name="${esc(authorName)}" value="${esc(draftVal)}" placeholder="${esc(sheetPlaceholder)}" autocomplete="off"${isSending ? ' disabled' : ''}>
                <button type="button" class="reel-reply-attach" data-feed-attach="${esc(post.id)}" title="Attach image (or paste / drop)" aria-label="Attach image"${isSending ? ' disabled' : ''}>${REEL_ICONS.imageAdd}</button>
                <button type="submit" class="reel-reply-send" title="Send comment" aria-label="Send comment"${isSending ? ' disabled' : ''}>${isSending ? '…' : REEL_ICONS.send}</button>
              </form>
            </div>
          </div>
        </section>
      </div>`

    const metaBits = [post.project || null, mach || null, post.userReason || null].filter(Boolean).map(esc).join(' · ')
    const displayTitle = feedDisplayTitle(post.title, bodyText, post.source)

    return `<div class="reel-rail" aria-label="Post actions">${mediaCapsuleHtml}${railBtns.join('')}</div>
      <div class="reel-overlay${expanded ? ' expanded' : ''}${activePlayable ? ' has-vbar' : ''}">
        <div class="reel-copy">
          <div class="reel-author-line">
            <span class="reel-handle">@${esc(authorName)}</span>
            <span class="feed-kind ${km.cls}">${esc(km.label)}</span>
            ${urgent && isOpen ? '<span class="feed-urgent-dot" title="Urgent"></span>' : ''}
            <span class="reel-age" data-ts="${ts}">${ago(ts)}</span>
          </div>
          ${metaBits ? `<div class="reel-submeta">${metaBits}</div>` : ''}
          ${displayTitle ? `<h3 class="reel-title">${renderInlineMd(displayTitle)}</h3>` : ''}
          ${
            bodyText
              ? `<div class="reel-desc${hasVisuals && !expanded ? ' clamped' : ''}" data-feed-expand="${esc(post.id)}">${
                  hasVisuals && !expanded ? renderFeedMdCompact(bodyText) : renderFeedMd(bodyText)
                }</div>`
              : ''
          }
          ${
            isLong && hasVisuals
              ? `<button type="button" class="reel-more" data-feed-expand="${esc(post.id)}">${expanded ? 'Less' : 'More'}</button>`
              : ''
          }
          ${filesHtml}
        </div>
        ${optsHtml}
        ${composerHtml}
      </div>
      ${vbarHtml}
      ${commentsSheetHtml}`
  }

  function renderPostReelElHtml(post) {
    const km = feedKindMeta(post.kind)
    const urgent = post.userUrgency === 'urgent' || post.urgency === 'urgent' || post.userTier === 'urgent' || post.kind === 'blocker'
    const media = Array.isArray(post.media) ? post.media : []
    const visuals = media.filter(isRichMedia)
    const hasVisuals = visuals.length > 0
    const savedIdx = Math.min(Math.max(0, feedCarouselIdx.get(post.id) || 0), Math.max(0, visuals.length - 1))
    const activeKind = visuals[savedIdx]?.kind || ''
    const isCinema = activeKind === 'image' || activeKind === 'video'
    const isOpen = post.status === 'open'
    const commentsOpen = feedRepliesOpen.has(post.id)
    return `<article class="reel${hasVisuals ? ' has-media' : ' text-only'}${isCinema ? ' cinema' : ' adaptive'}${visuals.length > 1 ? ' has-stories' : ''}${commentsOpen ? ' comments-open' : ''} kind-${km.cls}${urgent && isOpen ? ' urgent' : ''}" data-reel-id="${esc(post.id)}" data-post-id="${esc(post.id)}" data-post-machine="${esc(post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : ''))}" data-media-sig="${esc(postMediaSig(post))}" data-meta-sig="${esc(postMetaSig(post))}">
      <div class="reel-media">${renderReelMediaHtml(post)}</div>
      <div class="reel-chrome">${renderReelChromeHtml(post)}</div>
    </article>`
  }

  function renderLivePromptReelHtml(item, s) {
    const pend = s.pending.find((p) => p.item === item.id)
    const g = gist(item.body)
    const ag = s.agents.find((a) => a.pane === item.pane)
    const hLogo = ag ? harnessLogoTile(ag.kind, true) : harnessLogoTile((item.agent || '').split(' · ')[0], true)
    const cls = item.kind === 'route' ? 'handoff' : 'decision'
    const sig = JSON.stringify({id: item.id, title: item.title, body: g, pend: pend?.label || '', opts: item.options})
    return `<article class="reel text-only adaptive reel-live kind-${cls} urgent" data-reel-id="live_${item.id}" data-media-sig="live" data-meta-sig="${esc(sig)}">
      <div class="reel-media"><div class="reel-backdrop kind-${cls}" aria-hidden="true"></div></div>
      <div class="reel-chrome">
        <div class="reel-rail" aria-label="Prompt actions">
          ${
            item.pane
              ? `<button type="button" class="reel-rbtn avatar" data-open="${esc(item.pane)}" title="Open terminal" aria-label="Open terminal">
                  <span class="reel-ricon">${hLogo}<span class="reel-open-pip">${REEL_ICONS.open}</span></span>
                  <span class="reel-rlabel">Open</span>
                </button>`
              : ''
          }
          <button type="button" class="reel-rbtn" data-dismiss="${item.id}" title="Dismiss prompt" aria-label="Dismiss">
            <span class="reel-ricon">${REEL_ICONS.dismiss}</span>
            <span class="reel-rlabel">Skip</span>
          </button>
        </div>
        <div class="reel-overlay">
          <div class="reel-copy">
            <div class="reel-author-line">
              <span class="reel-handle">${esc(item.agent || 'Agent')}</span>
              <span class="feed-kind ${cls}">Needs you</span>
              <span class="feed-urgent-dot" title="Live prompt"></span>
            </div>
            <h3 class="reel-title">${esc(item.title || item.agent || 'Waiting on you')}</h3>
            ${g ? `<div class="reel-desc">${esc(g)}</div>` : ''}
          </div>
          ${
            pend
              ? `<div class="reel-closed-pill">${glyph('working')} ${esc(pend.label.replace(/^→ /, ''))}</div>`
              : `<div class="reel-opts">${item.options
                  .map(
                    (o) =>
                      `<button type="button" class="reel-opt" data-item="${item.id}" data-key="${esc(o.key)}" data-pane="${esc(item.pane || '')}"><span class="key">${esc(o.key)}</span><span>${esc(o.label)}</span></button>`,
                  )
                  .join('')}</div>`
          }
        </div>
      </div>
    </article>`
  }

  function buildFeedItems() {
    const s = state
    const qs = s && feedSubTab === 'forYou' ? s.inbox.filter(asks) : []
    const {forYou: forYouPosts, all: openPosts, resolved: resolvedPosts} = feedLists()
    const visible = feedSubTab === 'forYou' ? forYouPosts : feedSubTab === 'all' ? openPosts : resolvedPosts
    const items = []
    for (const qItem of qs) items.push({type: 'live', id: `live_${qItem.id}`, item: qItem})
    for (const post of visible) items.push({type: 'post', id: post.id, post})
    return {items, counts: {forYou: forYouPosts.length + (s ? s.inbox.filter(asks).length : 0), all: openPosts.length, resolved: resolvedPosts.length}}
  }

  function renderFeedHeaderHtml(counts, totalReels) {
    return `<div class="reel-top-left">
      <button type="button" class="reel-top-btn reel-back-btn" data-feed-back aria-label="Back" title="Back">${REEL_ICONS.chevL}</button>
      <div class="reel-tabs" role="tablist">
        <button type="button" data-feed-subtab="forYou" aria-pressed="${feedSubTab === 'forYou'}">For You${counts.forYou ? ` <span class="cnt">${counts.forYou}</span>` : ''}</button>
        <button type="button" data-feed-subtab="all" aria-pressed="${feedSubTab === 'all'}">All${counts.all ? ` <span class="cnt">${counts.all}</span>` : ''}</button>
        <button type="button" data-feed-subtab="resolved" aria-pressed="${feedSubTab === 'resolved'}">Resolved${counts.resolved ? ` <span class="cnt">${counts.resolved}</span>` : ''}</button>
      </div>
    </div>
    <div class="reel-top-actions">
      ${totalReels > 1 ? `<span class="reel-pos" id="feedPos">1/${totalReels}</span>` : ''}
      ${
        totalReels > 0
          ? `<button type="button" class="reel-top-btn reel-hud-btn" data-toggle-hud aria-pressed="${feedHudHidden}" aria-label="${feedHudHidden ? 'Show HUD' : 'Hide HUD'}" title="${feedHudHidden ? 'Show HUD (H)' : 'Hide HUD (H)'}">${feedHudHidden ? REEL_ICONS.eye : REEL_ICONS.eyeOff}</button>`
          : ''
      }
    </div>`
  }

  function syncFeedHudClass() {
    const stage = $('shell')?.querySelector?.('#feedStage')
    if (stage) {
      stage.classList?.toggle('hud-hidden', Boolean(feedHudHidden))
      stage.classList?.toggle('comments-open', feedRepliesOpen.size > 0)
    }
    const btn = $('shell')?.querySelector?.('[data-toggle-hud]')
    if (btn) {
      btn.setAttribute('aria-pressed', String(Boolean(feedHudHidden)))
      btn.setAttribute('aria-label', feedHudHidden ? 'Show HUD' : 'Hide HUD')
      btn.setAttribute('title', feedHudHidden ? 'Show HUD (H)' : 'Hide HUD (H)')
      btn.innerHTML = feedHudHidden ? REEL_ICONS.eye : REEL_ICONS.eyeOff
    }
  }

  function syncFeedCommentsUi(opts = {}) {
    const shell = $('shell')
    const track = shell?.querySelector?.('#feedTrack')
    syncFeedHudClass()
    if (!opts.fromPop && activeTab === 'feed') syncNavHistory()
    if (!track || typeof track.querySelectorAll !== 'function') {
      render(true)
      return
    }
    for (const reel of track.querySelectorAll('.reel')) {
      const pid = reel.dataset?.postId
      if (!pid) continue
      const isOpen = feedRepliesOpen.has(pid)
      reel.classList?.toggle('comments-open', isOpen)
      const layer = reel.querySelector?.('.reel-comments-layer')
      if (layer) layer.setAttribute('aria-hidden', String(!isOpen))
      const tBtn = reel.querySelector?.('.reel-rail [data-reel-thread]')
      if (tBtn) tBtn.classList?.toggle('active', isOpen)
      const idx = feedCarouselIdx.get(pid) || 0
      const draftVal = feedDrafts[feedDraftKey(pid, idx)] ?? feedDrafts[pid] ?? ''
      for (const inp of reel.querySelectorAll?.('[data-feed-draft]') || []) {
        if (document.activeElement !== inp) inp.value = draftVal
      }
    }
  }

  function syncFeedMuteUi() {
    const shell = $('shell')
    const track = shell?.querySelector?.('#feedTrack')
    if (!track || typeof track.querySelectorAll !== 'function') {
      render(true)
      return
    }
    for (const m of track.querySelectorAll('video.feed-video, audio.feed-audio')) {
      m.muted = feedMuted
    }
    for (const btn of track.querySelectorAll('[data-reel-mute]')) {
      btn.classList?.toggle('active', !feedMuted)
      btn.setAttribute('title', feedMuted ? 'Unmute (M)' : 'Mute (M)')
      btn.setAttribute('aria-label', feedMuted ? 'Unmute' : 'Mute')
      btn.innerHTML = feedMuted ? REEL_ICONS.soundOff : REEL_ICONS.soundOn
    }
  }

  function renderFeedEmptyHtml() {
    if (feedLoading && !feedData) {
      return `<div class="reel-empty"><b>Loading your feed…</b><span>Fetching decisions, reviews, and media from your agents.</span></div>`
    }
    const emptyTitle = feedSubTab === 'resolved' ? 'No resolved items yet' : 'All caught up'
    const emptySub =
      feedSubTab === 'resolved'
        ? 'Answered decisions and completed reviews show up here.'
        : 'When an agent needs a decision or shares an image/video preview via reflex post, it appears here.'
    return `<div class="reel-empty"><b>${esc(emptyTitle)}</b><span>${esc(emptySub)}</span></div>`
  }

  function updateStoryBar(reel, idx, fraction) {
    if (!reel) return
    const segs = reel.querySelectorAll?.('.reel-story-seg') || []
    if (!segs.length) return
    const clamped = Math.max(0, Math.min(1, fraction))
    segs.forEach((seg, i) => {
      const fill = seg.querySelector?.('.reel-story-fill')
      if (!fill) return
      fill.style.width = i < idx ? '100%' : i === idx ? `${(clamped * 100).toFixed(2)}%` : '0%'
    })
  }

  function getNativeFullscreenVideo() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement || null
    if (fsEl) {
      if (fsEl.tagName === 'VIDEO' && fsEl.classList?.contains?.('feed-video')) return fsEl
      const inner = fsEl.querySelector?.('video.feed-video')
      if (inner) return inner
    }
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (track && typeof track.querySelectorAll === 'function') {
      for (const v of track.querySelectorAll('video.feed-video')) {
        if (v.webkitDisplayingFullscreen) return v
      }
    }
    return null
  }

  function isActiveFeedVideoFullscreen() {
    return Boolean(feedFullscreen) || Boolean(getNativeFullscreenVideo())
  }

  function isFeedVideoFullscreen() {
    return isActiveFeedVideoFullscreen() || Date.now() < feedFullscreenGraceUntil
  }

  function cancelFeedFullscreenGrace() {
    feedFullscreenGraceUntil = 0
    while (feedFsRestoreTimers.length) {
      clearTimeout(feedFsRestoreTimers.pop())
    }
  }

  function pauseAllFeedMediaExcept(track, keepMedia) {
    if (!track || typeof track.querySelectorAll !== 'function') return
    for (const m of track.querySelectorAll('video.feed-video, audio.feed-audio')) {
      if (m !== keepMedia) m.pause?.()
    }
  }

  function reelOffsetInTrack(track, reel) {
    if (!track || !reel || typeof reel.offsetTop !== 'number') return null
    const base = reel.offsetParent && reel.offsetParent !== track && typeof track.offsetTop === 'number' ? track.offsetTop : 0
    return Math.max(0, reel.offsetTop - base)
  }

  function detectVisibleReelId(track) {
    if (!track || typeof track.querySelectorAll !== 'function') return ''
    const reels = Array.from(track.querySelectorAll('.reel'))
    if (!reels.length) return ''
    const top = track.scrollTop || 0
    const h = track.clientHeight || 0
    if (h <= 0) return ''
    let bestId = ''
    let bestDist = Infinity
    for (const r of reels) {
      const rid = r.dataset?.reelId
      const rTop = reelOffsetInTrack(track, r)
      if (!rid || rTop === null) continue
      const dist = Math.abs(rTop - top)
      if (dist < bestDist) {
        bestDist = dist
        bestId = rid
      }
    }
    return bestId
  }

  function alignTrackToActiveReel(track) {
    if (!track || !feedActiveReelId) return false
    const reels = Array.from(track.querySelectorAll?.('.reel') || [])
    const target = reels.find((r) => r.dataset?.reelId === feedActiveReelId)
    if (!target) return false
    const top = reelOffsetInTrack(track, target)
    if (top !== null) {
      track.scrollTop = top
    } else {
      target.scrollIntoView?.({behavior: 'auto', block: 'start'})
    }
    const postId = target.dataset?.postId || ''
    const savedSlide = postId ? feedCarouselIdx.get(postId) || 0 : 0
    if (savedSlide > 0) {
      const car = target.querySelector?.('[data-feed-carousel]')
      const w = car?.clientWidth || 0
      if (car && w > 0) car.scrollLeft = savedSlide * w
    }
    return true
  }

  function cancelFeedScrollRestore() {
    feedScrollRestoreUntil = 0
    while (feedScrollRestoreTimers.length) {
      clearTimeout(feedScrollRestoreTimers.pop())
    }
  }

  function restoreFeedScrollPosition(track) {
    if (!track) return false
    const wantedId = feedActiveReelId || feedActiveReelByTab[feedSubTab] || ''
    if (!wantedId) {
      feedNeedsScrollRestore = false
      return false
    }
    const reels = Array.from(track.querySelectorAll?.('.reel') || [])
    if (!reels.length) return false
    const target = reels.find((r) => r.dataset?.reelId === wantedId)
    if (!target) {
      if (feedData) feedNeedsScrollRestore = false
      return false
    }
    feedActiveReelId = wantedId
    feedActiveReelByTab[feedSubTab] = wantedId
    feedNeedsScrollRestore = false
    cancelFeedScrollRestore()
    feedScrollRestoreUntil = Date.now() + 450
    alignTrackToActiveReel(track)
    const alignAgain = () => {
      if (activeTab !== 'feed' || isActiveFeedVideoFullscreen() || !feedScrollRestoreUntil) return
      const liveTrack = $('shell')?.querySelector?.('#feedTrack')
      if (!liveTrack) return
      if (feedActiveReelId === wantedId) alignTrackToActiveReel(liveTrack)
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(alignAgain)
    feedScrollRestoreTimers.push(setTimeout(alignAgain, 120))
    feedScrollRestoreTimers.push(setTimeout(alignAgain, 280))
    return true
  }

  function lockFeedVideoFullscreen(vid, reel, slideIdx, entered = false) {
    if (!vid) return
    const targetReel = reel || vid.closest?.('.reel')
    const reelId = targetReel?.dataset?.reelId || feedActiveReelId || ''
    const postId = targetReel?.dataset?.postId || ''
    const resolvedSlideIdx = Number.isFinite(slideIdx)
      ? slideIdx
      : Number(vid.closest?.('.feed-slide')?.dataset?.slideIdx ?? (postId ? feedCarouselIdx.get(postId) || 0 : 0))
    if (reelId) recordActiveFeedReel(reelId)
    if (postId) feedCarouselIdx.set(postId, resolvedSlideIdx)
    clearInterval(feedStoryTimer)
    feedStoryTimer = null
    clearTimeout(feedFsPendingTimer)
    feedFsPendingTimer = null
    cancelFeedFullscreenGrace()
    const prevSame = feedFullscreen?.vid === vid
    const wasPlaying = prevSame ? feedFullscreen.wasPlaying : !vid.paused
    feedFullscreen = {
      vid,
      reelId: feedActiveReelId,
      postId,
      slideIdx: resolvedSlideIdx,
      entered: Boolean(entered || (prevSame && feedFullscreen.entered)),
      wasPlaying,
    }
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (track) {
      track.classList?.add('video-fs')
      pauseAllFeedMediaExcept(track, vid)
      const reels = Array.from(track.querySelectorAll?.('.reel') || [])
      const posEl = track.parentElement?.querySelector?.('#feedPos')
      const activeIndex = Math.max(0, reels.findIndex((r) => r.dataset?.reelId === feedActiveReelId))
      if (posEl && reels.length) posEl.textContent = `${activeIndex + 1}/${reels.length}`
    }
  }

  function onFeedVideoFullscreenExited(vid) {
    const saved = feedFullscreen
    const targetVid = vid || saved?.vid || null
    clearTimeout(feedFsPendingTimer)
    feedFsPendingTimer = null
    feedFullscreen = null
    cancelFeedFullscreenGrace()
    if (saved?.reelId) feedActiveReelId = saved.reelId
    if (saved?.postId && Number.isFinite(saved.slideIdx)) feedCarouselIdx.set(saved.postId, saved.slideIdx)
    feedFullscreenGraceUntil = Date.now() + 800
    if (targetVid && typeof targetVid.muted === 'boolean') {
      feedMuted = Boolean(targetVid.muted)
      syncFeedMuteUi()
    }
    if (targetVid) {
      const slide = targetVid.closest?.('.feed-slide')
      if (slide) slide.classList?.toggle('paused', Boolean(targetVid.paused))
      const reel = targetVid.closest?.('.reel')
      if (reel) {
        const postId = reel.dataset?.postId || saved?.postId || ''
        const idx = Number.isFinite(saved?.slideIdx) ? saved.slideIdx : feedCarouselIdx.get(postId) || 0
        syncReelActiveSlideUi(reel, idx, {preservePlayback: true})
      }
    }
    syncViewport()
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (track) {
      track.classList?.remove('video-fs')
      pauseAllFeedMediaExcept(track, targetVid)
      alignTrackToActiveReel(track)
      const restoreLater = () => {
        if (activeTab !== 'feed' || isActiveFeedVideoFullscreen()) return
        const liveTrack = $('shell')?.querySelector?.('#feedTrack')
        if (!liveTrack) return
        if (saved?.reelId) feedActiveReelId = saved.reelId
        pauseAllFeedMediaExcept(liveTrack, targetVid)
        alignTrackToActiveReel(liveTrack)
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreLater)
      feedFsRestoreTimers.push(setTimeout(restoreLater, 180))
      feedFsRestoreTimers.push(setTimeout(restoreLater, 450))
      feedFsRestoreTimers.push(
        setTimeout(() => {
          restoreLater()
          if (feedRenderDeferredAfterFs && !isActiveFeedVideoFullscreen() && activeTab === 'feed') {
            feedFullscreenGraceUntil = 0
            feedRenderDeferredAfterFs = false
            render(true)
          }
        }, 820),
      )
    } else if (feedRenderDeferredAfterFs && activeTab === 'feed') {
      feedFullscreenGraceUntil = 0
      feedRenderDeferredAfterFs = false
      render(true)
    }
  }

  function enterFeedVideoFullscreen(vid, reel, slideIdx) {
    if (!vid) return
    lockFeedVideoFullscreen(vid, reel, slideIdx, false)
    const releaseIfNotFullscreen = () => {
      if (feedFullscreen?.vid === vid && !feedFullscreen.entered && !getNativeFullscreenVideo()) {
        clearTimeout(feedFsPendingTimer)
        feedFsPendingTimer = null
        feedFullscreen = null
        $('shell')?.querySelector?.('#feedTrack')?.classList?.remove('video-fs')
      }
    }
    feedFsPendingTimer = setTimeout(releaseIfNotFullscreen, 1500)
    if (typeof vid.requestFullscreen === 'function') {
      try {
        const p = vid.requestFullscreen()
        if (p && typeof p.catch === 'function') p.catch(releaseIfNotFullscreen)
      } catch {
        releaseIfNotFullscreen()
      }
    } else if (typeof vid.webkitEnterFullscreen === 'function') {
      try {
        vid.webkitEnterFullscreen()
      } catch {
        releaseIfNotFullscreen()
      }
    } else {
      releaseIfNotFullscreen()
    }
  }

  function handleFeedFullscreenChange() {
    const fsVid = getNativeFullscreenVideo()
    if (fsVid) {
      const prevWasPlaying = feedFullscreen?.vid === fsVid ? feedFullscreen.wasPlaying : !fsVid.paused
      lockFeedVideoFullscreen(fsVid, fsVid.closest?.('.reel'), undefined, true)
      if (feedFullscreen) feedFullscreen.wasPlaying = prevWasPlaying
      if (prevWasPlaying && fsVid.paused) fsVid.play?.()?.catch?.(() => {})
      return
    }
    if (feedFullscreen) {
      onFeedVideoFullscreenExited(feedFullscreen.vid)
    }
  }
  document.addEventListener('fullscreenchange', handleFeedFullscreenChange)
  document.addEventListener('webkitfullscreenchange', handleFeedFullscreenChange)

  function isStoryAutoplayPaused(reel) {
    if (document.hidden || !authed || activeTab !== 'feed' || openPane) return true
    if (isFeedVideoFullscreen()) return true
    if ($('mediaLightbox') && !$('mediaLightbox').hidden) return true
    if (docReaderOpen || ($('docReader') && !$('docReader').hidden)) return true
    const postId = reel?.dataset?.postId || ''
    if (postId && (feedExpanded.has(postId) || feedRepliesOpen.has(postId) || feedSending.has(postId) || feedOpening.has(postId))) return true
    if (document.activeElement?.closest?.('[data-feed-reply-form]')) return true
    return false
  }

  function advanceStoryOnReel(reel) {
    if (!reel || isStoryAutoplayPaused(reel)) return
    const car = reel.querySelector?.('[data-feed-carousel]')
    const slides = reel.querySelectorAll?.('.feed-slide') || []
    if (!car || slides.length < 2) return
    const postId = reel.dataset.postId || ''
    const cur = feedCarouselIdx.get(postId) || 0
    const next = (cur + 1) % slides.length
    feedCarouselIdx.set(postId, next)
    const w = car.clientWidth || 0
    if (w > 0) car.scrollTo?.({left: next * w, behavior: next === 0 ? 'auto' : 'smooth'})
    syncReelActiveSlideUi(reel, next)
  }

  function startStoryTimerForActiveReel(track) {
    clearInterval(feedStoryTimer)
    feedStoryTimer = null
    if (!track || typeof track.querySelector !== 'function') return
    const reels = Array.from(track.querySelectorAll('.reel'))
    const activeReel = reels.find((r) => r.dataset.reelId === feedActiveReelId) || reels[0]
    if (!activeReel) return
    const slides = activeReel.querySelectorAll?.('.feed-slide') || []
    if (slides.length < 2) return
    const postId = activeReel.dataset.postId || ''
    const idx = feedCarouselIdx.get(postId) || 0
    const activeSlide = slides[idx]
    if (!activeSlide) return
    if (activeSlide.dataset.slideKind !== 'image') return

    const durationMs = 5500
    let elapsed = 0
    updateStoryBar(activeReel, idx, 0)
    feedStoryTimer = setInterval(() => {
      if (isStoryAutoplayPaused(activeReel)) return
      elapsed += 50
      if (elapsed >= durationMs) {
        clearInterval(feedStoryTimer)
        feedStoryTimer = null
        advanceStoryOnReel(activeReel)
      } else {
        updateStoryBar(activeReel, idx, elapsed / durationMs)
      }
    }, 50)
  }

  function syncReelActiveSlideUi(reel, idx, opts = {}) {
    if (!reel) return
    const preservePlayback = Boolean(opts.preservePlayback)
    const postId = reel.dataset.postId || ''
    const slides = reel.querySelectorAll?.('.feed-slide') || []
    if (!slides.length) return
    const clamped = Math.max(0, Math.min(slides.length - 1, idx))
    const prevSlideIdx = reel.dataset.activeSlideIdx !== undefined ? Number(reel.dataset.activeSlideIdx) : -1
    const slideChanged = prevSlideIdx !== clamped
    reel.dataset.activeSlideIdx = String(clamped)
    if (postId) {
      feedCarouselIdx.set(postId, clamped)
      if (slideChanged && prevSlideIdx >= 0) saveFeedPosition()
    }
    const active = slides[clamped]
    const kind = active?.dataset?.slideKind || 'image'
    const label = active?.dataset?.slideLabel || ''
    const isCinema = kind === 'image' || kind === 'video'
    reel.classList?.toggle('cinema', isCinema)
    reel.classList?.toggle('adaptive', !isCinema)

    const counter = reel.querySelector?.('[data-reel-counter]')
    if (counter) counter.textContent = `${clamped + 1}/${slides.length}`
    const mname = reel.querySelector?.('[data-reel-mname]')
    if (mname && label) mname.textContent = label
    const mico = reel.querySelector?.('[data-reel-mico]')
    if (mico) mico.innerHTML = kind === 'video' ? REEL_ICONS.film : kind === 'audio' ? REEL_ICONS.audio : REEL_ICONS.photo
    const postObj = findFeedPostById(postId)
    const visuals = Array.isArray(postObj?.media) ? postObj.media.filter(isRichMedia) : []
    const noted = postObj ? repliedSlideIndicesForPost(postObj, visuals) : new Set()
    reel.querySelectorAll?.('.reel-story-seg')?.forEach?.((seg, i) => {
      seg.classList?.toggle('has-note', noted.has(i))
    })
    const notesBtn = reel.querySelector?.('[data-reel-slide-notes]')
    if (notesBtn && postObj) {
      const cnt = replyCountForSlide(postObj, visuals[clamped], clamped)
      notesBtn.hidden = cnt <= 0
      if (cnt > 0) {
        notesBtn.setAttribute('aria-label', `${cnt} ${cnt === 1 ? 'note' : 'notes'} on this slide`)
        notesBtn.innerHTML = `${REEL_ICONS.bubbleFill}<span>${cnt}</span>`
      }
    }
    const filesEl = reel.querySelector?.('[data-reel-files]')
    if (filesEl) syncReelFilesFades(filesEl)
    const draftInps = reel.querySelectorAll?.('[data-feed-draft]') || []
    for (const draftInp of draftInps) {
      const authorName = draftInp.dataset?.authorName || postObj?.authorName || 'Agent'
      const slideObj = visuals[clamped] || {path: active?.dataset?.slidePath || label, displayPath: label}
      const inSheet = Boolean(draftInp.closest?.('.reel-comments-sheet'))
      draftInp.placeholder = inSheet
        ? `Add a comment on ${slides.length > 1 ? `${clamped + 1}/${slides.length} · ` : ''}${leaf(slideObj.displayPath || slideObj.label || slideObj.path)}…`
        : storyPlaceholderForSlide(authorName, slideObj, clamped, slides.length)
      if (document.activeElement !== draftInp) {
        draftInp.value = feedDrafts[feedDraftKey(postId, clamped)] ?? ''
      }
    }
    if (postId && Object.keys(feedAttachments).some((k) => k.startsWith(`${postId}::`))) {
      const tray = reel.querySelector?.('[data-reel-attach-tray]')
      const curAtt = feedAttachments[feedDraftKey(postId, clamped)] || []
      if (tray && curAtt.length === 0) tray.remove?.()
    }
    updateStoryBar(reel, clamped, 0)

    const isPlayable = kind === 'video' || kind === 'audio'
    const isExpandable = kind === 'image' || kind === 'video'
    const mtools = reel.querySelector?.('[data-reel-mtools]')
    if (mtools) mtools.hidden = !isPlayable && !isExpandable
    const muteBtn = reel.querySelector?.('[data-reel-mute]')
    if (muteBtn) muteBtn.hidden = !isPlayable
    const expBtn = reel.querySelector?.('[data-reel-expand-media]')
    if (expBtn) expBtn.hidden = !isExpandable
    const vbar = reel.querySelector?.('[data-reel-vbar]')
    if (vbar) vbar.hidden = !isPlayable
    const overlay = reel.querySelector?.('.reel-overlay')
    if (overlay) overlay.classList.toggle('has-vbar', isPlayable)

    // Pause non-active slide videos/audio; play active video if this reel is active without restarting on UI updates
    const isReelActive = !feedActiveReelId || feedActiveReelId === reel.dataset.reelId
    const fsVid = feedFullscreen?.vid || getNativeFullscreenVideo()
    if (!preservePlayback) {
      slides.forEach((s, i) => {
        const vid = s.querySelector?.('video')
        if (vid) {
          if (fsVid) {
            if (vid !== fsVid) vid.pause?.()
          } else {
            vid.muted = feedMuted
            if (i === clamped && isReelActive) {
              if (slides.length > 1 && slideChanged && prevSlideIdx >= 0) vid.currentTime = 0
              if (vid.paused) vid.play?.()?.catch?.(() => {})
            } else vid.pause?.()
          }
        }
        const aud = s.querySelector?.('audio')
        if (aud) {
          if (fsVid || i !== clamped || !isReelActive) aud.pause?.()
          else aud.muted = feedMuted
        }
      })
    }
    // Sync bottom hairline scrubber to active slide's current progress
    const seek = reel.querySelector?.('.reel-seek')
    const fill = reel.querySelector?.('[data-reel-vfill]')
    const vtime = reel.querySelector?.('[data-reel-vtime]')
    const activeMedia = active?.querySelector?.('video, audio')
    if (seek && activeMedia && activeMedia.duration && Number.isFinite(activeMedia.duration)) {
      const pct = Math.max(0, Math.min(100, (activeMedia.currentTime / activeMedia.duration) * 100))
      seek.value = String(Math.round(pct * 10))
      if (fill) fill.style.width = `${pct}%`
      if (vtime) vtime.textContent = `${fmtMediaTime(activeMedia.currentTime)} / ${fmtMediaTime(activeMedia.duration)}`
      updateStoryBar(reel, clamped, pct / 100)
    } else if (seek) {
      seek.value = '0'
      if (fill) fill.style.width = '0%'
      if (vtime) vtime.textContent = '0:00 / --:--'
    }
    if (isReelActive) {
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track) startStoryTimerForActiveReel(track)
    }
  }

  function syncReelFilesFades(el) {
    if (!el || !el.classList) return
    const max = Math.max(0, (el.scrollWidth || 0) - (el.clientWidth || 0))
    const left = el.scrollLeft || 0
    const showLeft = max > 2 && left > 2
    const showRight = max > 2 && left < max - 2
    el.classList.toggle('fade-left', showLeft)
    el.classList.toggle('fade-right', showRight)
    const wrap = el.closest?.('.reel-files-wrap')
    if (wrap?.classList) {
      wrap.classList.toggle('fade-left', showLeft)
      wrap.classList.toggle('fade-right', showRight)
    }
  }

  function bindReelInteractions(reel) {
    if (!reel || typeof reel.querySelectorAll !== 'function') return
    const filesEl = reel.querySelector('[data-reel-files]')
    if (filesEl && !filesEl._boundFilesFade) {
      filesEl._boundFilesFade = true
      filesEl.addEventListener('scroll', () => syncReelFilesFades(filesEl), {passive: true})
      syncReelFilesFades(filesEl)
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => syncReelFilesFades(filesEl))
    }
    const carousel = reel.querySelector('[data-feed-carousel]')
    if (carousel && !carousel._boundCarousel) {
      carousel._boundCarousel = true
      const postId = carousel.dataset.feedCarousel || ''
      const saved = feedCarouselIdx.get(postId) || 0
      if (saved > 0) {
        const restore = () => {
          const w = carousel.clientWidth || 0
          if (w > 0) carousel.scrollLeft = saved * w
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore)
        else restore()
      }
      carousel.addEventListener(
        'scroll',
        () => {
          if (isFeedVideoFullscreen()) return
          const w = carousel.clientWidth || 1
          const idx = Math.max(0, Math.round((carousel.scrollLeft || 0) / w))
          syncReelActiveSlideUi(reel, idx)
        },
        {passive: true},
      )
    }
    const updateScrubUi = (med) => {
      if (!med || !med.duration || !Number.isFinite(med.duration)) return
      const seek = reel.querySelector?.('.reel-seek')
      const fill = reel.querySelector?.('[data-reel-vfill]')
      const vtime = reel.querySelector?.('[data-reel-vtime]')
      if (!seek || seek._scrubbing) return
      const pct = Math.max(0, Math.min(100, (med.currentTime / med.duration) * 100))
      seek.value = String(Math.round(pct * 10))
      if (fill) fill.style.width = `${pct}%`
      if (vtime) vtime.textContent = `${fmtMediaTime(med.currentTime)} / ${fmtMediaTime(med.duration)}`
      const slideIdx = Number(med.closest?.('.feed-slide')?.dataset?.slideIdx ?? 0)
      updateStoryBar(reel, slideIdx, pct / 100)
    }
    for (const img of reel.querySelectorAll('img.feed-img')) {
      if (img._boundFit) continue
      img._boundFit = true
      const syncFit = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          const ratio = img.naturalHeight / img.naturalWidth
          img.classList.toggle('portrait-fill', ratio > 1.15)
          img.classList.toggle('portrait-top', ratio > 2.35)
        }
      }
      img.addEventListener('load', syncFit)
      if (img.complete) syncFit()
      // Direct 2-finger pinch on a screenshot in the feed hands off smoothly into the zoomable lightbox.
      img.addEventListener(
        'touchstart',
        (e) => {
          if (e.touches?.length === 2 && img.dataset.lightboxSrc) {
            e.preventDefault()
            img._handoffPinch = true
            openMediaLightbox(img.dataset.lightboxSrc, img.dataset.lightboxCap || '')
            beginLightboxPinch(e.touches[0], e.touches[1])
          }
        },
        {passive: false},
      )
      img.addEventListener(
        'touchmove',
        (e) => {
          if (img._handoffPinch) handleLightboxTouchMove(e)
        },
        {passive: false},
      )
      const endHandoff = (e) => {
        if (!img._handoffPinch) return
        handleLightboxTouchEnd(e)
        if (!e.touches || e.touches.length === 0) img._handoffPinch = false
      }
      img.addEventListener('touchend', endHandoff)
      img.addEventListener('touchcancel', endHandoff)
    }
    for (const vid of reel.querySelectorAll('video.feed-video')) {
      if (vid._boundVid) continue
      vid._boundVid = true
      vid.muted = feedMuted
      const slide = vid.closest?.('.feed-slide')
      const syncPlayBadge = () => {
        if (slide) slide.classList.toggle('paused', Boolean(vid.paused))
      }
      const syncVidFit = () => {
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          vid.classList.toggle('portrait-fill', vid.videoHeight > vid.videoWidth * 1.05)
        }
        updateScrubUi(vid)
      }
      vid.addEventListener('loadedmetadata', syncVidFit)
      vid.addEventListener('play', () => {
        const fsVid = feedFullscreen?.vid || getNativeFullscreenVideo()
        if (fsVid && fsVid !== vid) {
          vid.pause?.()
          return
        }
        syncPlayBadge()
      })
      vid.addEventListener('pause', syncPlayBadge)
      vid.addEventListener('webkitbeginfullscreen', () => {
        const prevWasPlaying = feedFullscreen?.vid === vid ? feedFullscreen.wasPlaying : !vid.paused
        lockFeedVideoFullscreen(vid, reel, Number(slide?.dataset?.slideIdx ?? 0), true)
        if (feedFullscreen) feedFullscreen.wasPlaying = prevWasPlaying
        if (prevWasPlaying && vid.paused) vid.play?.()?.catch?.(() => {})
      })
      vid.addEventListener('webkitendfullscreen', () => {
        if (feedFullscreen?.vid === vid || feedFullscreen) {
          onFeedVideoFullscreenExited(vid)
        }
      })
      vid.addEventListener('ended', () => {
        if ((reel.querySelectorAll?.('.feed-slide')?.length || 0) > 1) {
          if (isStoryAutoplayPaused(reel)) {
            vid.currentTime = 0
            vid.play?.()?.catch?.(() => {})
            return
          }
          advanceStoryOnReel(reel)
        }
      })
      vid.addEventListener('timeupdate', () => updateScrubUi(vid))
      vid.addEventListener('click', (e) => {
        if (getNativeFullscreenVideo() === vid || (feedFullscreen?.vid === vid && feedFullscreen.entered)) return
        e.stopPropagation()
        if (document.activeElement?.closest?.('[data-feed-reply-form]')) {
          document.activeElement.blur?.()
          return
        }
        if (vid.paused) vid.play?.()?.catch?.(() => {})
        else vid.pause?.()
      })
      if (vid.videoWidth > 0) syncVidFit()
      syncPlayBadge()
    }
    for (const aud of reel.querySelectorAll('audio.feed-audio')) {
      if (aud._boundAud) continue
      aud._boundAud = true
      const slide = aud.closest?.('.feed-slide')
      const timeEl = slide?.querySelector?.('[data-audio-time]')
      const syncAudioUi = () => {
        if (slide) slide.classList.toggle('playing', !aud.paused)
        if (timeEl) timeEl.textContent = `${fmtMediaTime(aud.currentTime || 0)} / ${fmtMediaTime(aud.duration)}`
      }
      aud.addEventListener('loadedmetadata', () => {
        syncAudioUi()
        updateScrubUi(aud)
      })
      aud.addEventListener('play', () => {
        if (feedFullscreen?.vid || getNativeFullscreenVideo()) {
          aud.pause?.()
          return
        }
        syncAudioUi()
      })
      aud.addEventListener('pause', syncAudioUi)
      aud.addEventListener('ended', () => {
        syncAudioUi()
        if ((reel.querySelectorAll?.('.feed-slide')?.length || 0) > 1) {
          if (isStoryAutoplayPaused(reel)) return
          advanceStoryOnReel(reel)
        }
      })
      aud.addEventListener('timeupdate', () => {
        syncAudioUi()
        updateScrubUi(aud)
      })
      syncAudioUi()
    }
    const seek = reel.querySelector('.reel-seek')
    const vbarEl = reel.querySelector('[data-reel-vbar]')
    if (seek && !seek._boundSeek) {
      seek._boundSeek = true
      const getActiveMedia = () => {
        const postId = reel.dataset.postId || ''
        const idx = feedCarouselIdx.get(postId) || 0
        return reel.querySelectorAll('.feed-slide')[idx]?.querySelector('video, audio') || reel.querySelector('video, audio')
      }
      const endScrub = () => {
        seek._scrubbing = false
        vbarEl?.classList?.remove('scrubbing')
      }
      seek.addEventListener('pointerdown', () => {
        seek._scrubbing = true
        vbarEl?.classList?.add('scrubbing')
      })
      seek.addEventListener('pointerup', endScrub)
      seek.addEventListener('pointercancel', endScrub)
      seek.addEventListener('input', () => {
        const med = getActiveMedia()
        const pct = Number(seek.value) / 10
        const fill = reel.querySelector?.('[data-reel-vfill]')
        const vtime = reel.querySelector?.('[data-reel-vtime]')
        if (fill) fill.style.width = `${pct}%`
        if (med && med.duration && Number.isFinite(med.duration)) {
          med.currentTime = (pct / 100) * med.duration
          if (vtime) vtime.textContent = `${fmtMediaTime(med.currentTime)} / ${fmtMediaTime(med.duration)}`
        }
      })
    }
  }

  function updateFeedPlayback(track) {
    if (!track || typeof track.querySelectorAll !== 'function') return
    const reels = Array.from(track.querySelectorAll('.reel'))
    if (!reels.length) return
    const fsVid = feedFullscreen?.vid || getNativeFullscreenVideo()
    if (fsVid) {
      const fsReelId = feedFullscreen?.reelId || fsVid.closest?.('.reel')?.dataset?.reelId || feedActiveReelId
      if (fsReelId) feedActiveReelId = fsReelId
      pauseAllFeedMediaExcept(track, fsVid)
      const posEl = track.parentElement?.querySelector?.('#feedPos')
      const activeIndex = Math.max(0, reels.findIndex((r) => r.dataset.reelId === feedActiveReelId))
      if (posEl) posEl.textContent = `${activeIndex + 1}/${reels.length}`
      clearInterval(feedStoryTimer)
      feedStoryTimer = null
      return
    }
    if (!feedActiveReelId || !reels.some((r) => r.dataset.reelId === feedActiveReelId)) {
      feedActiveReelId = reels[0].dataset.reelId || ''
      if (feedActiveReelId) feedActiveReelByTab[feedSubTab] = feedActiveReelId
    }
    const posEl = track.parentElement?.querySelector?.('#feedPos')
    const activeIndex = Math.max(0, reels.findIndex((r) => r.dataset.reelId === feedActiveReelId))
    if (posEl) posEl.textContent = `${activeIndex + 1}/${reels.length}`

    for (const r of reels) {
      const active = r.dataset.reelId === feedActiveReelId
      const postId = r.dataset.postId || ''
      const slideIdx = feedCarouselIdx.get(postId) || 0
      const slides = r.querySelectorAll?.('.feed-slide') || []
      slides.forEach((s, i) => {
        const vid = s.querySelector?.('video')
        if (vid) {
          vid.muted = feedMuted
          if (active && i === slideIdx) vid.play?.()?.catch?.(() => {})
          else vid.pause?.()
        }
        const aud = s.querySelector?.('audio')
        if (aud) {
          if (!active || i !== slideIdx) aud.pause?.()
          else aud.muted = feedMuted
        }
      })
    }
    startStoryTimerForActiveReel(track)
  }

  function setupFeedObserver(track) {
    if (feedObserver) {
      feedObserver.disconnect()
      feedObserver = null
    }
    if (!track || typeof IntersectionObserver !== 'function') return
    if (!track._boundFsGrace) {
      track._boundFsGrace = true
      const onUserScrollIntent = () => {
        if (!isActiveFeedVideoFullscreen() && feedFullscreenGraceUntil) {
          cancelFeedFullscreenGrace()
        }
        if (feedScrollRestoreUntil) {
          cancelFeedScrollRestore()
        }
      }
      track.addEventListener?.('touchstart', onUserScrollIntent, {passive: true})
      track.addEventListener?.('wheel', onUserScrollIntent, {passive: true})
      track.addEventListener?.(
        'scroll',
        () => {
          if (isFeedVideoFullscreen() || Date.now() < feedScrollRestoreUntil) return
          clearTimeout(feedScrollSettleTimer)
          feedScrollSettleTimer = setTimeout(() => {
            if (activeTab !== 'feed' || isFeedVideoFullscreen() || Date.now() < feedScrollRestoreUntil) return
            const visId = detectVisibleReelId(track)
            if (visId && visId !== feedActiveReelId) {
              recordActiveFeedReel(visId)
              updateFeedPlayback(track)
            }
          }, 120)
        },
        {passive: true},
      )
    }
    feedObserver = new IntersectionObserver(
      (entries) => {
        if (isFeedVideoFullscreen() || Date.now() < feedScrollRestoreUntil) return
        let best = null
        for (const e of entries) {
          if (e.isIntersecting && (!best || e.intersectionRatio > best.intersectionRatio)) {
            best = e
          }
        }
        if (best?.target?.dataset?.reelId && best.target.dataset.reelId !== feedActiveReelId) {
          recordActiveFeedReel(best.target.dataset.reelId)
          updateFeedPlayback(track)
        }
      },
      {root: track, threshold: [0.55, 0.75]},
    )
    for (const r of track.querySelectorAll('.reel')) {
      feedObserver.observe(r)
    }
  }

  function teardownFeed() {
    if (feedMounted) {
      const liveTrack = $('shell')?.querySelector?.('#feedTrack')
      if (liveTrack && !isFeedVideoFullscreen() && Date.now() >= feedScrollRestoreUntil) {
        const visId = detectVisibleReelId(liveTrack)
        if (visId) recordActiveFeedReel(visId)
        else saveFeedPosition()
      } else {
        saveFeedPosition()
      }
    }
    feedMounted = false
    feedHudHidden = false
    feedRepliesOpen.clear()
    clearInterval(feedStoryTimer)
    feedStoryTimer = null
    clearTimeout(feedFsPendingTimer)
    feedFsPendingTimer = null
    clearTimeout(feedScrollSettleTimer)
    feedScrollSettleTimer = null
    cancelFeedFullscreenGrace()
    cancelFeedScrollRestore()
    feedFullscreen = null
    feedRenderDeferredAfterFs = false
    if (feedObserver) {
      feedObserver.disconnect()
      feedObserver = null
    }
    const shell = $('shell')
    if (shell && typeof shell.querySelectorAll === 'function') {
      for (const m of shell.querySelectorAll('video.feed-video, audio.feed-audio')) {
        m.pause?.()
      }
    }
  }

  function stepReel(delta) {
    if (isActiveFeedVideoFullscreen()) return
    cancelFeedFullscreenGrace()
    cancelFeedScrollRestore()
    const track = $('shell')?.querySelector?.('#feedTrack')
    if (!track) return
    const reels = Array.from(track.querySelectorAll('.reel'))
    if (reels.length < 2) return
    const curIdx = Math.max(0, reels.findIndex((r) => r.dataset.reelId === feedActiveReelId))
    const nextIdx = Math.max(0, Math.min(reels.length - 1, curIdx + delta))
    const target = reels[nextIdx]
    if (target) {
      recordActiveFeedReel(target.dataset.reelId || '')
      target.scrollIntoView?.({behavior: 'smooth', block: 'start'})
      updateFeedPlayback(track)
    }
  }

  function renderFeedInto(shell, force = false) {
    const {items, counts} = buildFeedItems()
    const topHtml = renderTopBar()
    const headerHtml = renderFeedHeaderHtml(counts, items.length)
    const emptyHtml = items.length ? '' : renderFeedEmptyHtml()

    // Full structural signature (excludes volatile relative timestamps so background
    // /ws/state ticks NEVER rebuild DOM even in non-DOM test environments).
    const fullSig = JSON.stringify({
      subTab: feedSubTab,
      loading: feedLoading && !feedData,
      counts,
      items: items.map((x) =>
        x.type === 'live'
          ? [x.id, x.item.title, gist(x.item.body), state?.pending?.find((p) => p.item === x.item.id)?.label || '']
          : [x.id, postMediaSig(x.post), postMetaSig(x.post)],
      ),
    })

    const track = feedMounted ? shell.querySelector?.('#feedTrack') : null
    if (!feedMounted || !track) {
      if (!force && feedMounted && shell.dataset.feedSig === fullSig) return
      const trackBody = items.length
        ? items.map((x) => (x.type === 'live' ? renderLivePromptReelHtml(x.item, state) : renderPostReelElHtml(x.post))).join('')
        : emptyHtml
      shell.innerHTML = `<div id="feedTop">${topHtml}</div>
        <div class="feed-desk-wrap" id="feedDeskWrap">
          <div class="feed-stage${feedHudHidden && items.length ? ' hud-hidden' : ''}${feedRepliesOpen.size > 0 ? ' comments-open' : ''}" id="feedStage">
            <div class="reel-header" id="feedHeader">${headerHtml}</div>
            <div class="reel-feed" id="feedTrack">${trackBody}</div>
          </div>
          <div class="feed-desk-nav" aria-label="Scroll feed">
            <button type="button" class="feed-nav-btn" data-reel-step="-1" title="Previous (↑)" aria-label="Previous">${REEL_ICONS.chevUp}</button>
            <button type="button" class="feed-nav-btn" data-reel-step="1" title="Next (↓)" aria-label="Next">${REEL_ICONS.chevDown}</button>
          </div>
        </div>`
      feedMounted = true
      shell.dataset.feedSig = fullSig
      const topEl = shell.querySelector?.('#feedTop')
      if (topEl) topEl.dataset.sig = topHtml
      const headEl = shell.querySelector?.('#feedHeader')
      if (headEl) headEl.dataset.sig = headerHtml
      const liveTrack = shell.querySelector?.('#feedTrack')
      if (liveTrack) {
        liveTrack.dataset.emptySig = emptyHtml
        for (const r of liveTrack.querySelectorAll?.('.reel') || []) bindReelInteractions(r)
        if (feedNeedsScrollRestore || feedActiveReelId) restoreFeedScrollPosition(liveTrack)
        setupFeedObserver(liveTrack)
        updateFeedPlayback(liveTrack)
      }
      return
    }

    // Live browser incremental reconciliation — NEVER tears down unchanged media/carousels!
    setHtmlIfChanged(shell.querySelector?.('#feedTop'), topHtml)
    setHtmlIfChanged(shell.querySelector?.('#feedHeader'), headerHtml)
    if (isFeedVideoFullscreen()) {
      feedRenderDeferredAfterFs = true
      return
    }
    syncFeedHudClass()
    shell.dataset.feedSig = fullSig

    if (!items.length) {
      if (track.dataset.emptySig !== emptyHtml) {
        for (const vid of track.querySelectorAll?.('video.feed-video') || []) vid.pause?.()
        track.innerHTML = emptyHtml
        track.dataset.emptySig = emptyHtml
      }
      return
    }
    if (track.dataset.emptySig) {
      track.innerHTML = ''
      track.dataset.emptySig = ''
    }

    const existing = new Map()
    for (const child of Array.from(track.children || [])) {
      const rid = child.dataset?.reelId
      if (rid) existing.set(rid, child)
    }

    const wantedIds = new Set(items.map((x) => x.id))
    for (const [rid, el] of existing.entries()) {
      if (!wantedIds.has(rid)) {
        for (const vid of el.querySelectorAll?.('video') || []) vid.pause?.()
        el.remove()
        existing.delete(rid)
      }
    }

    let topologyChanged = false
    const focusedForm = document.activeElement?.closest?.('[data-feed-reply-form]')
    const focusedPostId = focusedForm?.dataset?.feedReplyForm || ''

    items.forEach((entry, idx) => {
      let el = existing.get(entry.id)
      if (entry.type === 'live') {
        const html = renderLivePromptReelHtml(entry.item, state)
        const tmp = document.createElement('div')
        tmp.innerHTML = html
        const freshEl = tmp.firstElementChild
        if (!el) {
          el = freshEl
          topologyChanged = true
        } else if (el.dataset.metaSig !== freshEl.dataset.metaSig) {
          el.dataset.metaSig = freshEl.dataset.metaSig
          const chrome = el.querySelector('.reel-chrome')
          const nextChrome = freshEl.querySelector('.reel-chrome')
          if (chrome && nextChrome) chrome.innerHTML = nextChrome.innerHTML
        }
      } else {
        const post = entry.post
        const mSig = postMediaSig(post)
        const metaSig = postMetaSig(post)
        if (!el || el.dataset.mediaSig !== mSig) {
          const tmp = document.createElement('div')
          tmp.innerHTML = renderPostReelElHtml(post)
          const freshEl = tmp.firstElementChild
          if (el) {
            for (const vid of el.querySelectorAll?.('video') || []) vid.pause?.()
            el.replaceWith(freshEl)
          }
          el = freshEl
          bindReelInteractions(el)
          topologyChanged = true
        } else {
          // Media is untouched! Only patch .reel-chrome if metadata changed and user isn't typing in this post.
          if (el.dataset.metaSig !== metaSig && (force || focusedPostId !== post.id)) {
            el.dataset.metaSig = metaSig
            const chrome = el.querySelector('.reel-chrome')
            el.classList?.toggle('comments-open', feedRepliesOpen.has(post.id))
            if (chrome) {
              chrome.innerHTML = renderReelChromeHtml(post)
              bindReelInteractions(el)
              syncReelActiveSlideUi(el, feedCarouselIdx.get(post.id) || 0, {preservePlayback: true})
            }
          }
          // Update relative timestamp cleanly in place without touching media or carousel
          const ageEl = el.querySelector('.reel-age')
          if (ageEl && ageEl.dataset.ts) {
            const nextAge = ago(Number(ageEl.dataset.ts))
            if (ageEl.textContent !== nextAge) ageEl.textContent = nextAge
          }
        }
      }

      const currentAtIdx = track.children[idx]
      if (currentAtIdx !== el) {
        track.insertBefore(el, currentAtIdx || null)
        topologyChanged = true
      }
    })

    if (topologyChanged) {
      if (feedNeedsScrollRestore) restoreFeedScrollPosition(track)
      setupFeedObserver(track)
      updateFeedPlayback(track)
    } else if (feedNeedsScrollRestore) {
      restoreFeedScrollPosition(track)
      updateFeedPlayback(track)
    }
  }

  function render(force = false) {
    syncNavChrome()
    const shell = $('shell')
    if (!authed) {
      agentsMounted = false
      teardownFeed()
      shell.innerHTML = `<div class="lock"><div><b>${pairError ? 'This code has been used' : 'Pair with your Mac'}</b>${
        pairError
          ? 'Each code works once, for ten minutes. Make a new one on your Mac: open Desktops on the rail → Pair QR.'
          : 'On your Mac, open Desktops on the rail → Pair QR, and scan the QR code.'
      }</div></div>`
      return
    }
    renderAskControls()
    if (activeTab === 'agents') {
      teardownFeed()
      renderAgentsInto(shell)
      return
    }
    agentsMounted = false
    if (activeTab === 'feed') {
      renderFeedInto(shell, force)
    } else if (activeTab === 'desktops') {
      teardownFeed()
      // Never blow away focused stream-settings inputs/selects during background polls
      if (!force && document.activeElement?.closest?.('[data-desk-settings]')) return
      shell.innerHTML = renderDesktopsTab()
    } else {
      teardownFeed()
      shell.innerHTML = renderSettingsTab()
    }
  }

  window.addEventListener('resize', () => {
    syncFilterFades($('shell')?.querySelector('#agentFilters'))
  })

  function switchTab(next, opts = {}) {
    if (activeTab !== 'feed' && next === 'feed') {
      lastNonFeedTab = activeTab || 'agents'
    } else if (next !== 'feed') {
      lastNonFeedTab = next
    }
    activeTab = next
    clearInterval(desktopListTimer)
    if (next === 'feed') {
      feedActiveReelId = feedActiveReelByTab[feedSubTab] || feedActiveReelId || ''
      feedNeedsScrollRestore = Boolean(feedActiveReelId)
      void refreshFeed(Boolean(feedData))
    } else if (next === 'desktops') {
      void refreshDesktops()
      desktopListTimer = setInterval(() => void refreshDesktops(true), 4000)
    }
    render(true)
    if (!opts.fromPop) syncNavHistory()
  }

  function exitFeedToLastTab(opts = {}) {
    if (location.hash === '#feed' || location.hash === '#foryou') {
      try {
        history.replaceState(history.state, '', location.pathname + location.search)
      } catch {}
    }
    const target = lastNonFeedTab && lastNonFeedTab !== 'feed' ? lastNonFeedTab : 'agents'
    switchTab(target, opts)
  }

  // ---------- Terminal Session Management ----------
  function ensureTerminalController() {
    if (termCtrl) return termCtrl
    window.reflexStreamStats = () => termCtrl?.streamStats() ?? null
    termCtrl = new window.ReflexTerminal({
      stageEl: $('termStage'),
      mountEl: $('termMount'),
      touchEl: $('termTouch'),
      fontSize,
      scaleObserver,
      optimisticEcho,
      getStreamMode: () => streamMode,
      getToken: () => token,
      getThemeTuple: () => termTheme(),
      onStateChange: (st) => {
        termState = st
        renderSizePill()
      },
      onConnectionChange: (live, label) => {
        termConn = {live, label}
        renderSessionChrome()
      },
      onToast: (msg, opts) => showTermToast(msg, opts),
      onFontSizeChange: (fs) => {
        fontSize = fs
        store.set('reflex.fs', String(fs))
        $('sFontLabel').textContent = String(fs)
      },
      onScrollStateChange: (up) => {
        $('jumpBottom').hidden = !up
      },
      onRequestKeyboard: () => {
        if (openPane && !oskOpen) setOskOpen(true)
      },
    })
    return termCtrl
  }

  function renderSizePill() {
    const pill = $('sizePill')
    $('sScaleState').textContent = scaleObserver ? 'On' : 'Off'
    if (!openPane) {
      pill.hidden = true
      return
    }
    if (termState.owner === 'other') {
      pill.hidden = false
      pill.innerHTML = `<span>Mac</span><span class="dim">${termState.ptyCols}×${termState.ptyRows}</span><button type="button" data-term-scale>${scaleObserver ? '1:1' : 'Scale'}</button><button type="button" class="fit-btn" data-term-take>Fit to phone</button>`
      $('sTakeOrRelease').textContent = 'Fit terminal to phone'
      return
    }
    if (termState.owner === 'phone' && termState.macOpen) {
      pill.hidden = false
      pill.innerHTML = `<span>Phone</span><span class="dim">${termState.ptyCols}×${termState.ptyRows}</span><button type="button" data-term-release>Release</button>`
      $('sTakeOrRelease').textContent = 'Give size back to Mac'
      return
    }
    pill.hidden = true
    $('sTakeOrRelease').textContent = 'Fit terminal to phone'
  }

  function renderSessionChrome() {
    if (!openPane) return
    const a = state?.agents.find((x) => x.pane === openPane)
    $('sTitle').textContent = a ? a.title || `${a.kind} · ${leaf(a.cwd)}` : openPane
    const st = a ? norm(a.status) : 'idle'
    if ($('sGlyph').className !== 'g ' + st) {
      $('sGlyph').className = 'g ' + st
      if (st === 'working') syncSpinners()
    }
    const m = a ? machineOf(a) : ''
    const statusParts = [a ? word[st] : 'Live', m || null, termConn.label === 'reconnecting' ? 'Reconnecting…' : null].filter(Boolean)
    $('sStatus').textContent = statusParts.join(' · ')
    $('sConnDot').className = 'conn-dot ' + (termConn.live ? 'live' : termConn.label === 'reconnecting' ? 'reconnecting' : '')
    $('sFontLabel').textContent = String(fontSize)
  }

  function renderSwitcher() {
    const sw = $('sSwitcher')
    const agents = state?.agents || []
    if (!agents.length) {
      sw.innerHTML = `<div style="padding:14px;text-align:center;opacity:.65;font-size:13px">No other agents</div>`
      return
    }
    sw.innerHTML = agents
      .map((a) => {
        const m = machineOf(a)
        return `<button type="button" class="${a.pane === openPane ? 'active' : ''}" data-switch-pane="${esc(a.pane)}">
          ${glyph(norm(a.status))}
          ${harnessLogoTile(a.kind, true)}
          <div class="stext"><b>${esc(a.title || `${a.kind} · ${leaf(a.cwd)}`)}</b><span>${esc(a.kind)} · ${esc(leaf(a.cwd))}${m ? ` · ${esc(m)}` : ''}</span></div>
        </button>`
      })
      .join('')
  }

  function renderSessionDock() {
    const dock = $('sdock')
    const body = $('sdockBody')
    const barBtn = $('sKbdBtn')
    const menuBtn = $('sKbdToggle')
    oskCtrl?.destroy()
    oskCtrl = null

    if (barBtn) {
      barBtn.setAttribute('aria-pressed', String(oskOpen))
      barBtn.setAttribute('aria-label', oskOpen ? 'Hide Code Keys' : 'Show Code Keys')
    }

    if (!oskOpen) {
      body.innerHTML = ''
      dock.hidden = true
      if (menuBtn) menuBtn.textContent = 'Show Code Keys'
      setTimeout(() => termCtrl?.refit(), 60)
      return
    }

    dock.hidden = false
    if (menuBtn) menuBtn.textContent = 'Hide Code Keys'
    const host = document.createElement('div')
    body.innerHTML = ''
    body.appendChild(host)
    oskCtrl = window.ReflexKeyboard.create(host, {
      onData: (seq) => termCtrl?.sendInput(seq),
      getHaptics: () => kbdHaptics,
      getPreview: () => kbdPreview,
      getRepeat: () => kbdRepeat,
      getDynamicZones: () => kbdDynamicZones,
      onAttachImage: () => $('oskFile').click(),
      onSettings: () => openKbdSheet(),
      onDismiss: () => setOskOpen(false),
    })
    oskCtrl.setScale(kbdScale)
    setTimeout(() => termCtrl?.refit(), 60)
  }

  function setOskOpen(open, opts = {}) {
    oskOpen = !!open
    if (!oskOpen) $('kbdSheet').hidden = true
    renderSessionDock()
    if (!opts.fromPop) syncNavHistory()
  }

  function renderKbdSheet() {
    $('kbdSheetBody').innerHTML = `<div class="group">
      <div class="pref-row">
        <div><b>Keyboard height</b><span>Size of keys in Code Keys.</span></div>
        <div class="seg" style="width:168px">${[
          ['compact', 'S'],
          ['normal', 'M'],
          ['tall', 'L'],
        ]
          .map(([v, l]) => `<button type="button" data-kbd-scale="${v}" aria-pressed="${kbdScale === v}">${l}</button>`)
          .join('')}</div>
      </div>
      <div class="pref-row">
        <div><b>Terminal font size</b><span>Adjust columns and readability.</span></div>
        <div style="display:flex;align-items:center;gap:8px">
          <button type="button" class="btn sm" data-fs-delta="-1">−</button>
          <span style="font:600 13px var(--mono);min-width:32px;text-align:center">${fontSize}px</span>
          <button type="button" class="btn sm" data-fs-delta="1">+</button>
        </div>
      </div>
      <div class="pref-row">
        <div><b>Key callout popup</b><span>Magnified preview above finger.</span></div>
        <button type="button" class="btn sm" data-toggle-preview>${kbdPreview ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Haptic feedback</b><span>Subtle vibration on key taps.</span></div>
        <button type="button" class="btn sm" data-toggle-haptics>${kbdHaptics ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Key repeat</b><span>Hold a key or arrow to repeat.</span></div>
        <button type="button" class="btn sm" data-toggle-repeat>${kbdRepeat ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Dynamic tap zones</b><span>Expand likely next keys and adapt to thumb offset.</span></div>
        <button type="button" class="btn sm" data-toggle-dynamic-zones>${kbdDynamicZones ? 'On' : 'Off'}</button>
      </div>
      <div class="pref-row">
        <div><b>Optimistic typing</b><span>Instant local echo on remote/mobile links.</span></div>
        <button type="button" class="btn sm" data-toggle-echo>${optimisticEcho ? 'On' : 'Off'}</button>
      </div>
    </div>`
  }

  function openKbdSheet() {
    $('kbdSheet').hidden = false
    renderKbdSheet()
    syncNavHistory()
  }

  function closeKbdSheet() {
    if ($('kbdSheet').hidden) return
    $('kbdSheet').hidden = true
    syncNavHistory()
  }

  $('kbdSheetClose').onclick = () => closeKbdSheet()
  $('kbdSheet').addEventListener('click', (e) => {
    if (e.target === $('kbdSheet')) closeKbdSheet()
  })

  $('oskFile').onchange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !openPane) return
    showTermToast('Uploading image…')
    try {
      const path = await uploadImageFile(file)
      if (path) {
        termCtrl?.sendInput(path + ' ')
        showTermToast('Attached ' + leaf(path))
      }
    } catch (err) {
      showTermToast(err.message || 'Upload failed', {bad: true})
    }
  }

  function openSession(pane) {
    for (const m of $('shell')?.querySelectorAll?.('video.feed-video, audio.feed-audio') || []) m.pause?.()
    openPane = pane
    oskOpen = false
    $('sMenu').hidden = true
    disarmMenuClose()
    $('sSwitcher').hidden = true
    $('kbdSheet').hidden = true
    $('session').classList.add('on')
    $('session').setAttribute('aria-hidden', 'false')
    syncNavChrome()
    applyTheme()
    renderSessionChrome()
    renderSessionDock()
    syncNavHistory()
    const ctrl = ensureTerminalController()
    ctrl.open(pane)
    setTimeout(() => ctrl.refit(), 280)
  }

  function closeSession(opts = {}) {
    if (!openPane) return
    openPane = ''
    oskOpen = false
    oskCtrl?.destroy()
    oskCtrl = null
    $('sMenu').hidden = true
    disarmMenuClose()
    $('sSwitcher').hidden = true
    $('kbdSheet').hidden = true
    $('session').classList.remove('on')
    $('session').setAttribute('aria-hidden', 'true')
    termCtrl?.close()
    syncNavChrome()
    setThemeColor()
    if (activeTab === 'feed') {
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track) updateFeedPlayback(track)
    }
    if (!opts.fromPop) syncNavHistory()
  }

  window.addEventListener('popstate', (e) => {
    const actualDepth = e.state?.reflexEpoch === navEpoch ? Number(e.state.reflexDepth) || 0 : 0
    historyDepth = actualDepth
    if (navBackInFlight) {
      navBackInFlight = false
      clearTimeout(navBackResetTimer)
      navBackResetTimer = null
      syncNavHistory()
      return
    }
    $('sMenu').hidden = true
    disarmMenuClose()
    $('sSwitcher').hidden = true
    const feedBase = activeTab === 'feed' ? 1 : 0
    if (openPane) {
      if (actualDepth < feedBase + 3 && !$('kbdSheet').hidden) {
        $('kbdSheet').hidden = true
      }
      if (actualDepth < feedBase + 2 && oskOpen) {
        setOskOpen(false, {fromPop: true})
      }
      if (actualDepth < feedBase + 1 && openPane) {
        closeSession({fromPop: true})
      }
    } else if (activeTab === 'feed') {
      if (actualDepth < 2 && hasFeedOverlay()) {
        if (docReaderOpen) closeDocReader({fromPop: true})
        else if ($('mediaLightbox') && !$('mediaLightbox').hidden) closeMediaLightbox({fromPop: true})
        else if (feedRepliesOpen.size > 0) {
          feedRepliesOpen.clear()
          syncFeedCommentsUi({fromPop: true})
        }
      } else if (actualDepth < 1) {
        exitFeedToLastTab({fromPop: true})
      }
    }
    if (actualDepth > desiredNavDepth()) {
      syncNavHistory()
    }
  })

  // ---------- New Session & Resume Sheet ----------
  async function loadNewSheetFolders(query = '') {
    const seq = ++nsFoldersSeq
    const mScope = selectedNewMachine
    const mParam = mScope ? `&machine=${encodeURIComponent(mScope)}` : ''
    nsFoldersLoading = true
    if (!$('newSheet').hidden && newSheetTab === 'spawn') {
      const body = $('newSheetBody')
      const foldersEl = body.querySelector?.('#nsFolders')
      if (foldersEl && foldersCache.length === 0) {
        foldersEl.innerHTML = renderFolderItems([], query, mScope)
      }
    }
    try {
      const res = await api(`/api/folders?q=${encodeURIComponent(query)}${mParam}`)
      if (seq !== nsFoldersSeq) return
      nsFoldersLoading = false
      foldersCache = res.folders || []
      if (!foldersCache.some((f) => f.path === selectedFolder)) {
        selectedFolder = foldersCache[0]?.path || ''
      }
      if (!$('newSheet').hidden && newSheetTab === 'spawn') {
        renderNewSheet()
      }
    } catch {
      if (seq !== nsFoldersSeq) return
      nsFoldersLoading = false
      if (!$('newSheet').hidden && newSheetTab === 'spawn') renderNewSheet()
    }
  }

  async function openNewSheet(tab = 'spawn') {
    newSheetTab = tab
    if (tab === 'spawn') {
      selectedHarnessManual = false
      selectedHarness = effectiveDefaultHarness()
      selectedNewMachineManual = false
      const dfltM = effectiveDefaultMachineScope()
      selectedNewMachine = dfltM || (knownMachines().length > 0 ? '.' : '')
    } else {
      selectedResumeMachine = 'all'
    }
    $('newSheet').hidden = false
    renderNewSheet()
    if (tab === 'spawn') {
      try {
        await refreshConfig()
        if (!selectedNewMachineManual) {
          const dfltM = effectiveDefaultMachineScope()
          selectedNewMachine = dfltM || (knownMachines().length > 0 ? '.' : '')
        }
        await loadNewSheetFolders('')
      } catch {}
    } else {
      try {
        const [sess, stop] = await Promise.all([api('/api/sessions').catch(() => ({})), api('/api/stopped').catch(() => ({}))])
        recentSessions = (sess.sessions || []).map(normSession)
        stoppedSessions = stop.stopped || stop.terminals || []
        renderNewSheet()
      } catch {}
    }
  }

  function renderNewSheet() {
    for (const b of $('newSheetTabs').querySelectorAll('button[data-newtab]')) {
      b.setAttribute('aria-pressed', String(b.dataset.newtab === newSheetTab))
    }
    const body = $('newSheetBody')
    if (newSheetTab === 'spawn') {
      const prevFolderQuery = body.querySelector?.('#nsFolderQuery')?.value || ''
      const prevPrompt = body.querySelector?.('#nsPrompt')?.value || ''
      const machines = knownMachines()
      const showMachines = machines.length > 0
      if (showMachines && !selectedNewMachine) {
        selectedNewMachine = effectiveDefaultMachineScope() || '.'
      } else if (!showMachines && selectedNewMachine === '.') {
        selectedNewMachine = ''
      }
      const mScope = selectedNewMachine
      const isRemoteNew = Boolean(mScope && mScope !== '.')
      const localChoices = effectiveHarnessChoices()
      const choices = isRemoteNew
        ? [...new Set(localChoices.map((k) => splitHarnessSpec(k).kind))]
        : localChoices
      if (!selectedHarness || !choices.includes(selectedHarness)) {
        const dfltSpec = effectiveDefaultHarness()
        selectedHarness = isRemoteNew ? splitHarnessSpec(dfltSpec).kind : dfltSpec
      }
      const machinePickerHtml = showMachines
        ? `<h3>Machine</h3>
        <div class="filters" id="nsMachines">
          <button type="button" class="pill" data-pick-machine="." aria-pressed="${mScope === '.' || !mScope}">This Mac</button>
          ${machines
            .map((m) => {
              const st = machineOnlineState(m)
              const dot = st ? `<span class="mdot ${st}"></span>` : ''
              return `<button type="button" class="pill" data-pick-machine="${esc(m)}" aria-pressed="${mScope === m}">${dot}@${esc(m)}</button>`
            })
            .join('')}
        </div>`
        : ''
      const folderHeadingSuffix = mScope && mScope !== '.' ? ` · @${esc(mScope)}` : showMachines ? ' · This Mac' : ''
      body.innerHTML = `${machinePickerHtml}
        <h3>Project folder${folderHeadingSuffix}</h3>
        <input class="field" id="nsFolderQuery" placeholder="Search folders${mScope && mScope !== '.' ? ` on @${esc(mScope)}` : ''}…" value="${esc(prevFolderQuery)}" autocomplete="off">
        <div class="folder-list" id="nsFolders">${renderFolderItems(foldersCache, prevFolderQuery, mScope)}</div>
        <h3>Agent</h3>
        <div class="filters" id="nsHarnesses">${choices
          .map((k) => `<button type="button" class="pill" data-pick-harness="${esc(k)}" aria-pressed="${selectedHarness === k}">${harnessPillImg(k)}${esc(k)}</button>`)
          .join('')}</div>
        <h3>Initial prompt (optional)</h3>
        <textarea class="field" id="nsPrompt" rows="2" placeholder="What should this agent work on?">${esc(prevPrompt)}</textarea>
        <button type="button" class="btn primary" id="nsStartBtn" style="width:100%;height:42px;margin-top:12px" ${selectedFolder ? '' : 'disabled'}>Start ${esc(selectedHarness)} session${mScope && mScope !== '.' ? ` on @${esc(mScope)}` : ''}</button>`

      const folderQueryEl = body.querySelector?.('#nsFolderQuery')
      const startBtnEl = body.querySelector?.('#nsStartBtn')
      folderQueryEl?.addEventListener('input', async (e) => {
        const seq = ++nsFoldersSeq
        const q = e.target.value
        try {
          const curScope = selectedNewMachine
          const mParam = curScope ? `&machine=${encodeURIComponent(curScope)}` : ''
          const res = await api(`/api/folders?q=${encodeURIComponent(q)}${mParam}`)
          if (seq !== nsFoldersSeq) return
          foldersCache = res.folders || []
          const foldersEl = body.querySelector?.('#nsFolders')
          if (foldersEl) foldersEl.innerHTML = renderFolderItems(foldersCache, q, curScope)
        } catch {}
      })
      if (startBtnEl) {
        startBtnEl.onclick = async () => {
          if (!selectedFolder) return
          const promptEl = body.querySelector?.('#nsPrompt')
          const text = (promptEl?.value || '').trim()
          const specStr = selectedHarness || effectiveDefaultHarness()
          const fm = pathMachine(selectedFolder)
          const parsed = splitHarnessSpec(specStr)
          const kind = parsed.kind
          const profile = fm && !selectedHarnessManual ? '' : parsed.profile
          const displaySpec = formatHarnessSpec(kind, profile)
          $('newSheet').hidden = true
          toast(`Starting ${displaySpec} in ${leaf(selectedFolder)}${fm ? ` on @${fm}` : ''}…`)
          try {
            await api('/api/spawn', {cwd: selectedFolder, kind, ...(profile ? {profile} : {}), text})
            await refreshState()
          } catch {
            toast('Could not start session', {bad: true})
          }
        }
      }
      return
    }

    // Resume Recent tab
    const prevResumeQuery = body.querySelector?.('#nsResumeQuery')?.value || ''
    const resumeMachines = [...new Set(recentSessions.map((s) => s.machine || pathMachine(s.cwd)).filter(Boolean))].sort()
    if (selectedResumeMachine !== 'all' && selectedResumeMachine !== 'local' && !resumeMachines.includes(selectedResumeMachine)) {
      selectedResumeMachine = 'all'
    }
    const renderResumeItems = (q) => {
      const needle = (q || '').trim().toLowerCase()
      const filtered = recentSessions
        .map((raw, idx) => ({s: normSession(raw), idx}))
        .filter(({s}) => {
          if (selectedResumeMachine === 'local' && s.machine) return false
          if (selectedResumeMachine !== 'all' && selectedResumeMachine !== 'local' && s.machine !== selectedResumeMachine) return false
          if (!needle) return true
          return `${s.title || ''} ${s.kind || ''} ${s.profile || ''} ${s.cwd || ''} ${s.short || ''} ${s.machine || ''} ${s.machine ? '@' + s.machine : ''}`
            .toLowerCase()
            .includes(needle)
        })
        .slice(0, 30)
      if (!filtered.length) {
        return `<div style="padding:14px;text-align:center;color:var(--ink2);font-size:13px">${recentSessions.length ? 'No matching sessions' : 'No recent sessions'}</div>`
      }
      return filtered
        .map(
          ({s, idx}) => `<button type="button" class="folder-item" data-resume-idx="${idx}" style="flex-direction:row;align-items:center;gap:10px">
            ${harnessLogoTile(s.kind, true)}
            <span style="min-width:0;flex:1;display:flex;flex-direction:column;gap:1px">
              <b class="folder-title" style="color:var(--ink)"><span>${esc(s.title || leaf(s.cwd) || s.kind)}</span>${s.machine ? `<span class="mchip">@${esc(s.machine)}</span>` : ''}</b>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.kind)}${s.profile ? ` · ${esc(s.profile)}` : ''} · ${esc(s.short || leaf(s.cwd))}${s.age ? ` · ${esc(s.age)}` : ''}</span>
            </span>
          </button>`,
        )
        .join('')
    }
    const resumeFilterHtml =
      resumeMachines.length > 0
        ? `<div class="filters" id="nsResumeMachines" style="margin-bottom:6px">
            <button type="button" class="pill" data-resume-machine="all" aria-pressed="${selectedResumeMachine === 'all'}">All</button>
            <button type="button" class="pill" data-resume-machine="local" aria-pressed="${selectedResumeMachine === 'local'}">This Mac</button>
            ${resumeMachines
              .map((m) => `<button type="button" class="pill" data-resume-machine="${esc(m)}" aria-pressed="${selectedResumeMachine === m}">@${esc(m)}</button>`)
              .join('')}
          </div>`
        : ''
    body.innerHTML = `<h3>Recent sessions</h3>${
      recentSessions.length
        ? `${resumeFilterHtml}<input class="field" id="nsResumeQuery" placeholder="Search recent sessions, harnesses, folders, or @machine…" value="${esc(prevResumeQuery)}" autocomplete="off" style="margin-bottom:8px">
           <div class="folder-list" id="nsResumeList" style="max-height:340px">${renderResumeItems(prevResumeQuery)}</div>`
        : `<div class="empty"><b>No recent sessions</b>Finished Claude, Agy, Pi, and Codex sessions appear here to resume in one tap.</div>`
    }`
    const resumeQueryEl = body.querySelector?.('#nsResumeQuery')
    resumeQueryEl?.addEventListener('input', (e) => {
      const listEl = body.querySelector?.('#nsResumeList')
      if (listEl) listEl.innerHTML = renderResumeItems(e.target.value)
    })
  }

  function renderFolderItems(list, query = '', mScope = selectedNewMachine) {
    const q = String(query || '').trim()
    if (!list.length) {
      if (nsFoldersLoading) {
        return `<div style="padding:14px;text-align:center;color:var(--ink2);font-size:13px">Loading folders${mScope && mScope !== '.' ? ` on @${esc(mScope)}` : ''}…</div>`
      }
      if (q.startsWith('/')) {
        const customPath = mScope && mScope !== '.' ? `${mScope}:${q}` : q
        return `<button type="button" class="folder-item" data-pick-folder="${esc(customPath)}" aria-selected="${customPath === selectedFolder}">
          <b class="folder-title"><span>Use ${esc(leaf(q))}</span>${mScope && mScope !== '.' ? `<span class="mchip">@${esc(mScope)}</span>` : ''}</b>
          <span>${esc(q)}</span>
        </button>`
      }
      return `<div style="padding:14px;text-align:center;color:var(--ink2);font-size:13px">${
        mScope && mScope !== '.' && !q ? `No indexed folders on @${esc(mScope)} yet — type a path like /Users/…` : 'No matching folders'
      }</div>`
    }
    return list
      .slice(0, 24)
      .map((f) => {
        const fm = pathMachine(f.path)
        return `<button type="button" class="folder-item" data-pick-folder="${esc(f.path)}" aria-selected="${f.path === selectedFolder}">
          <b class="folder-title"><span>${esc(f.name || leaf(f.path))}</span>${fm ? `<span class="mchip">@${esc(fm)}</span>` : ''}</b>
          <span>${esc(f.short || f.path)}${f.branch ? ` · ${esc(f.branch)}` : ''}</span>
        </button>`
      })
      .join('')
  }

  // ---------- Global Ask Composer (with @machine / /harness autocomplete & realtime Jev candidates) ----------
  const askText = $('askText')
  const askSend = $('askSend')
  const askLive = $('askLive')
  const askTokens = $('askTokens')
  const askMachineBtn = $('askMachineBtn')
  let askCandTimer = 0
  let askCandSeq = 0
  let askCandQuery = ''
  let askCandData = null
  let askCandLoading = false
  let askCandIdx = 0
  let askCandManualPick = false

  const autosizeAsk = () => {
    askText.style.height = 'auto'
    askText.style.height = Math.min(askText.scrollHeight, 132) + 'px'
  }

  function renderAskControls() {
    const machines = knownMachines()
    const hasMachines = machines.length > 0 || Boolean(askMachine)
    if (askMachineBtn) {
      askMachineBtn.hidden = !hasMachines
      const active = Boolean(askMachine) || askPickerMode === 'machine'
      askMachineBtn.classList.toggle('active', active)
      askMachineBtn.setAttribute('aria-pressed', String(active))
      askMachineBtn.setAttribute('aria-label', askMachine ? `Machine @${askMachine} — tap to change` : 'Select machine')
    }
    if (askTokens) {
      let html = ''
      if (askMachine) {
        const st = machineOnlineState(askMachine)
        const dot = st ? `<span class="mdot ${st}"></span>` : ''
        html += `<span class="ask-token machine"><button type="button" class="ask-token-pick" data-ask-pick-machine aria-label="Change machine @${esc(askMachine)}">${dot}@${esc(askMachine)}</button><button type="button" class="ask-token-x" data-ask-clear-machine aria-label="Clear machine">×</button></span>`
      }
      if (askHarness) {
        html += `<span class="ask-token harness"><button type="button" class="ask-token-pick" data-ask-pick-harness aria-label="Change agent /${esc(askHarness)}">${harnessPillImg(askHarness)}/${esc(askHarness)}</button><button type="button" class="ask-token-x" data-ask-clear-harness aria-label="Clear agent">×</button></span>`
      }
      askTokens.innerHTML = html
      askTokens.hidden = !html
    }
    if (askText) {
      if (askHarness && askMachine) askText.placeholder = `Ask /${askHarness} on @${askMachine}…`
      else if (askMachine) askText.placeholder = `Ask on @${askMachine}…`
      else if (askHarness) askText.placeholder = `Ask /${askHarness}…`
      else askText.placeholder = 'Ask your agents…'
    }
  }

  function clearAskCandidates() {
    clearTimeout(askCandTimer)
    askCandSeq++
    askCandQuery = ''
    askCandData = null
    askCandLoading = false
    askCandIdx = 0
    askCandManualPick = false
    if (!askPickerMode && askAcItems.length === 0) {
      askLive.hidden = true
      askLive.innerHTML = ''
    }
  }

  function closeAskAutocomplete(dismissInline = false) {
    if (dismissInline && askAcTrigger) askAcDismissedKey = askText.value
    askPickerMode = ''
    askAcItems = []
    askAcIdx = 0
    askAcTrigger = null
    if (!askCandLoading && !askCandData) {
      askLive.hidden = true
      askLive.innerHTML = ''
    }
    renderAskControls()
  }

  function parseAskDirectives(raw) {
    let rest = String(raw || '').trim()
    let harness = ''
    let profile = ''
    let machine = ''
    for (let i = 0; i < 2; i++) {
      const m = /^(\/[a-zA-Z0-9_-]+(?:\[[^\]]+\])?|@[a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/.exec(rest)
      if (!m) break
      const tok = m[1]
      if (tok.startsWith('/') && !harness) {
        const sp = splitHarnessSpec(tok.slice(1))
        const kindLower = sp.kind.toLowerCase()
        if (DEFAULT_HARNESS_CHOICES.includes(kindLower)) {
          harness = kindLower
          profile = sp.profile
          rest = (m[2] || '').trim()
          continue
        }
      } else if (tok.startsWith('@') && !machine) {
        machine = tok.slice(1)
        rest = (m[2] || '').trim()
        continue
      }
      break
    }
    return {text: rest, harness, profile, machine}
  }

  function resolveAskPayload(rawText) {
    const parsed = parseAskDirectives(rawText)
    const text = parsed.text
    const dflt = splitHarnessSpec(effectiveDefaultHarness())
    const machine = parsed.machine ? resolveDirectiveMachine(parsed.machine) : askMachine
    const isRemote = Boolean(machine && machine !== '.')
    let harness = parsed.harness
    let profile = parsed.profile
    if (!harness && askHarness) {
      const sp = splitHarnessSpec(askHarness)
      harness = sp.kind.toLowerCase()
      profile = sp.profile
    }
    if (harness && !profile && !isRemote) {
      if (harness === dflt.kind && dflt.profile) profile = dflt.profile
      else if (serverConfig.defaults[harness]) profile = serverConfig.defaults[harness]
    }
    const payload = {text}
    if (harness) {
      payload.harness = harness
      if (profile) payload.profile = profile
    }
    if (machine) payload.machine = machine
    return {text, harness, profile, machine, payload}
  }

  // Only files attached to this draft can produce evidence. Typed paths never do.
  const askImages = new Map()
  const useAskImages = () => serverConfig.decisionImages === true && store.get('reflex.askImages', '1') !== '0'
  async function askPreview(file) {
    let image
    try {
      image = await createImageBitmap(file)
      const scale = Math.min(1, 1024 / Math.max(image.width, image.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
      const jpeg = canvas.toDataURL('image/jpeg', 0.78).split(',')[1]
      return jpeg && jpeg.length <= 524288 ? jpeg : null
    } catch { return null } finally { image?.close?.() }
  }

  function askCacheKey(rawText) {
    return `${useAskImages()}\0${askMachine}\0${askHarness}\0${rawText}`
  }

  function detectAskTrigger(raw, cursor) {
    const val = String(raw || '')
    const pos = typeof cursor === 'number' && cursor >= 0 && cursor <= val.length ? cursor : val.length
    if (pos < val.length && !/\s/.test(val[pos])) return null
    const before = val.slice(0, pos)
    const atM = /(^|\s)(@([a-zA-Z0-9._-]*))$/.exec(before)
    if (atM) {
      const tok = atM[2]
      return {type: 'machine', query: atM[3] || '', start: pos - tok.length, end: pos}
    }
    const slM = /^(?:@[a-zA-Z0-9._-]+\s+)?(\/([a-zA-Z0-9_.\[\]-]*))$/.exec(before)
    if (slM) {
      const tok = slM[1]
      return {type: 'harness', query: slM[2] || '', start: pos - tok.length, end: pos}
    }
    return null
  }

  function buildMachineAcItems(query, pickerFirstLocal = false) {
    const q = String(query || '').trim().toLowerCase()
    const dflt = effectiveDefaultMachineScope()
    const machines = knownMachines()
    const localItem = {
      type: 'machine',
      value: '',
      label: 'This Mac',
      active: !askMachine,
      status: 'online',
      isLocal: true,
      sub: 'All live sessions · this Mac’s folders',
    }
    const remoteItems = machines.map((m) => {
      const st = machineOnlineState(m)
      const subParts = [
        m === dflt ? 'Default' : null,
        st === 'online' ? 'Online' : st === 'offline' ? 'Offline · wakes on send' : null,
        `Only ${m}’s sessions & folders`,
      ].filter(Boolean)
      return {
        type: 'machine',
        value: m,
        label: '@' + m,
        active: askMachine === m,
        status: st,
        isLocal: false,
        sub: subParts.join(' · '),
      }
    })
    if (!q) {
      return pickerFirstLocal ? [localItem, ...remoteItems] : [...remoteItems, localItem]
    }
    const prefix = []
    const substr = []
    for (const item of remoteItems) {
      const ml = item.value.toLowerCase()
      if (ml.startsWith(q)) prefix.push(item)
      else if (ml.includes(q)) substr.push(item)
    }
    const localAliases = ['this-mac', 'this', 'local', 'mac']
    const localMatch = localAliases.some((a) => a.startsWith(q))
    if (localMatch) {
      if (pickerFirstLocal) prefix.unshift(localItem)
      else substr.push(localItem)
    }
    return [...prefix, ...substr]
  }

  function buildHarnessAcItems(query) {
    const q = String(query || '').trim().toLowerCase()
    const parsedM = parseAskDirectives($('askText')?.value || '').machine
    const effM = parsedM ? resolveDirectiveMachine(parsedM) : askMachine
    const isRemote = Boolean(effM && effM !== '.')
    const dflt = isRemote ? splitHarnessSpec(effectiveDefaultHarness()).kind : effectiveDefaultHarness()
    const rawChoices = effectiveHarnessChoices()
    const choices = isRemote ? [...new Set(rawChoices.map((c) => splitHarnessSpec(c).kind).filter(Boolean))] : rawChoices
    const prefix = []
    const substr = []
    for (const c of choices) {
      const cl = c.toLowerCase()
      const item = {
        type: 'harness',
        value: c,
        label: '/' + c,
        active: askHarness === c,
        sub: c === dflt ? (isRemote ? `Default on @${effM}` : 'Your default agent') : `Use ${c} for new sessions`,
      }
      if (!q || cl.startsWith(q)) prefix.push(item)
      else if (cl.includes(q)) substr.push(item)
    }
    return [...prefix, ...substr]
  }

  function renderAskAutocomplete() {
    let mode = askPickerMode
    let query = ''
    let trigger = null
    if (!mode) {
      if (askAcDismissedKey && askText.value === askAcDismissedKey) {
        askAcItems = []
        askAcTrigger = null
        return false
      }
      trigger = detectAskTrigger(askText.value, askText.selectionStart)
      if (!trigger) {
        askAcItems = []
        askAcTrigger = null
        return false
      }
      mode = trigger.type
      query = trigger.query
    }
    askAcTrigger = trigger
    if (mode === 'machine') ensureFreshConfigForMachines()
    const items = mode === 'machine' ? buildMachineAcItems(query, Boolean(askPickerMode)) : buildHarnessAcItems(query)
    askAcItems = items
    if (askAcIdx >= items.length) askAcIdx = 0

    const headText =
      mode === 'machine'
        ? askPickerMode
          ? 'Select machine'
          : query
            ? `Machines matching @${query}`
            : 'Select machine'
        : query
          ? `Agents matching /${query}`
          : 'Select agent'

    let body = ''
    if (items.length) {
      body = `<div class="ask-live-list">${items
        .map((item, idx) => {
          const ico =
            item.type === 'machine'
              ? item.isLocal
                ? `<span class="ask-ac-ico local">${macHardwareSvg({name: 'macbook'})}</span>`
                : `<span class="ask-ac-ico">@${item.status ? `<span class="mdot ${item.status}"></span>` : ''}</span>`
              : harnessLogoTile(item.value, true) || `<span class="ask-ac-ico">/</span>`
          return `<button type="button" class="ask-cand ask-ac" data-ask-ac="${idx}" aria-selected="${idx === askAcIdx}">
            ${ico}
            <span class="ask-cand-body">
              <span class="ask-cand-title"><span>${esc(item.label)}</span>${item.active ? `<span class="ask-ac-tag">Selected</span>` : ''}</span>
              <span class="ask-cand-sub">${esc(item.sub)}</span>
            </span>
          </button>`
        })
        .join('')}</div>`
    } else {
      body = `<div class="ask-live-empty">${
        mode === 'machine'
          ? 'No matching machines — check Reflex → Settings → Machines on your Mac.'
          : 'No matching agents.'
      }</div>`
    }

    askLive.innerHTML = `<div class="ask-live-head"><span>${esc(headText)}</span><button type="button" class="ask-live-close" data-ask-close aria-label="Dismiss suggestions">×</button></div>${body}`
    askLive.hidden = false
    renderAskControls()
    return true
  }

  function applyAskAutocomplete(item, {keepFocus = true} = {}) {
    if (!item) return
    if (item.type === 'machine') {
      askMachine = item.value
      askMachineManual = true
    } else if (item.type === 'harness') {
      askHarness = item.value
    }
    if (askAcTrigger) {
      const val = String(askText.value || '')
      const before = val.slice(0, askAcTrigger.start)
      const after = val.slice(askAcTrigger.end)
      let next = ''
      let nextPos = 0
      if (!before.trim()) {
        next = after.replace(/^\s+/, '')
        nextPos = 0
      } else if (!after.trim()) {
        next = before.replace(/\s+$/, '') + ' '
        nextPos = next.length
      } else {
        const left = before.replace(/\s+$/, '')
        const right = after.replace(/^\s+/, '')
        next = left + ' ' + right
        nextPos = left.length + 1
      }
      askText.value = next
      askText.setSelectionRange?.(nextPos, nextPos)
    }
    askPickerMode = ''
    askAcItems = []
    askAcIdx = 0
    askAcTrigger = null
    askAcDismissedKey = ''
    askCandQuery = ''
    askCandData = null
    renderAskControls()
    autosizeAsk()
    askSend.disabled = !resolveAskPayload(askText.value).text
    if (keepFocus) askText.focus?.()
    scheduleAskCandidates()
  }

  function tryPromoteTrailingDirective() {
    const val = String(askText.value || '')
    const atM = /^@([a-zA-Z0-9._-]+)\s$/.exec(val)
    if (atM) {
      const word = atM[1]
      const wl = word.toLowerCase()
      if (wl === 'this-mac' || wl === 'local' || wl === '.') {
        askMachine = ''
        askMachineManual = true
        askText.value = ''
        return true
      }
      const matched = resolveKnownMachine(word)
      if (matched) {
        askMachine = matched
        askMachineManual = true
        askText.value = ''
        return true
      }
    }
    const slM = /^\/([a-zA-Z0-9_.\[\]-]+)\s$/.exec(val)
    if (slM) {
      const word = slM[1]
      const wl = word.toLowerCase()
      const choices = effectiveHarnessChoices()
      const exact = choices.find((c) => c.toLowerCase() === wl)
      const prefs = choices.filter((c) => c.toLowerCase().startsWith(wl))
      const matched = exact || (prefs.length === 1 ? prefs[0] : '') || (DEFAULT_HARNESS_CHOICES.includes(wl) ? wl : '')
      if (matched) {
        askHarness = matched
        askText.value = ''
        return true
      }
    }
    return false
  }

  function candMeta(c) {
    const a = c.action || {}
    const liveAg = a.pane && state ? state.agents.find((x) => x.pane === a.pane) : null
    const rawKind = a.kind || liveAg?.kind || ''
    const profile = a.profile || liveAg?.profile || ''
    const kind = formatHarnessSpec(rawKind, profile)
    const machine =
      (a.pane && a.pane.includes('/') ? a.pane.split('/')[0] : '') ||
      (a.cwd && a.cwd.includes(':') && !a.cwd.startsWith('/') ? a.cwd.split(':')[0] : '')
    const verb =
      a.type === 'prompt'
        ? 'Send'
        : a.type === 'spawn'
          ? 'New session'
          : a.type === 'resume'
            ? 'Resume'
            : 'Run'
    const where = a.cwd ? leaf(a.cwd) : liveAg ? leaf(liveAg.cwd) : ''
    const sub = [verb, kind || null, where || null].filter(Boolean).join(' · ')
    return {kind, machine, sub}
  }

  function renderAskCandidates() {
    if (askPickerMode || askAcItems.length > 0) return
    const text = askText.value.trim()
    if (!text || (!askCandLoading && !askCandData)) {
      askLive.hidden = true
      askLive.innerHTML = ''
      return
    }
    const ranked = (askCandData?.ranked || []).slice(0, 5)
    const dec = askCandData?.decision
    let headText = 'Routing…'
    if (!askCandLoading && askCandData) {
      const ms = typeof askCandData.ms === 'number' ? ` · ${askCandData.ms}ms` : ''
      if (askCandData.ok === false) headText = askCandData.error || 'Routing unavailable'
      else if (dec?.decision === 'go') headText = `Recommended${ms}`
      else if (ranked.length) headText = `Pick where to send${ms}`
      else headText = 'No matching targets'
    }

    let body = ''
    if (askCandLoading && !ranked.length) {
      body = `<div class="ask-live-empty">Checking live agents, recent sessions, and folders…</div>`
    } else if (ranked.length) {
      if (askCandIdx >= ranked.length) askCandIdx = 0
      body = `<div class="ask-live-list">${ranked
        .map((c, idx) => {
          const {kind, machine, sub} = candMeta(c)
          const pct = Math.max(0, Math.min(100, Math.round((c.bp || 0) / 100)))
          const cleanLabel = String(c.label || '').replace(/^→\s*/, '')
          return `<button type="button" class="ask-cand" data-ask-cand="${idx}" aria-selected="${idx === askCandIdx}">
            ${harnessLogoTile(kind, true)}
            <span class="ask-cand-body">
              <span class="ask-cand-title"><span>${esc(cleanLabel)}</span>${machine ? `<span class="mchip">${esc(machine)}</span>` : ''}</span>
              <span class="ask-cand-sub">${esc(sub)}</span>
            </span>
            <span class="ask-cand-pct">${pct}%</span>
          </button>`
        })
        .join('')}</div>`
    } else {
      body = `<div class="ask-live-empty">${esc(askCandData?.error || 'Keep typing or tap + New / Resume.')}</div>`
    }

    askLive.innerHTML = `<div class="ask-live-head"><span>${esc(headText)}</span><button type="button" class="ask-live-close" data-ask-close aria-label="Dismiss suggestions">×</button></div>${body}`
    askLive.hidden = false
  }

  async function fetchAskCandidates(rawText, seq) {
    const {payload} = resolveAskPayload(rawText)
    const cacheKey = askCacheKey(rawText)
    try {
      if (useAskImages() && askImages.size) {
        const previews = await Promise.all([...askImages].filter(([path]) => rawText.includes(path)).map(([, preview]) => preview))
        if (seq !== askCandSeq || cacheKey !== askCacheKey(rawText)) return null
        const images = previews.filter(Boolean)
        if (images.length) payload.images = images
      }
      const res = await api('/api/candidates', payload)
      if (seq !== askCandSeq) return null
      askCandLoading = false
      askCandData = res
      askCandQuery = cacheKey
      askCandIdx = 0
      askCandManualPick = false
      renderAskCandidates()
      return res
    } catch {
      if (seq !== askCandSeq) return null
      askCandLoading = false
      askCandData = {ok: false, error: "Couldn't reach your Mac", ranked: []}
      renderAskCandidates()
      return null
    }
  }

  function scheduleAskCandidates() {
    clearTimeout(askCandTimer)
    if (askPickerMode || askAcItems.length > 0) return
    const rawText = askText.value.trim()
    const {text} = resolveAskPayload(rawText)
    if (text.length < 3) {
      clearAskCandidates()
      return
    }
    const seq = ++askCandSeq
    askCandLoading = true
    renderAskCandidates()
    askCandTimer = setTimeout(() => {
      void fetchAskCandidates(rawText, seq)
    }, 220)
  }

  async function executeCandidateAction(action, label) {
    if (!action || !action.type) return false
    const clean = String(label || '').replace(/^→\s*/, '')
    askImages.clear()
    askText.value = ''
    askHarness = ''
    askMachine = effectiveDefaultMachineScope()
    askMachineManual = false
    askPickerMode = ''
    askAcItems = []
    askAcTrigger = null
    askAcDismissedKey = ''
    renderAskControls()
    autosizeAsk()
    askSend.disabled = true
    clearAskCandidates()
    try {
      if (action.type === 'prompt' && action.pane) {
        await api('/api/send', {pane: action.pane, text: action.text || '', label: clean || action.pane})
        toast(clean ? `Sent to ${clean}` : 'Sent', {pane: action.pane})
      } else if (action.type === 'spawn' && action.cwd) {
        const dflt = splitHarnessSpec(effectiveDefaultHarness())
        const sp = splitHarnessSpec(action.kind || '')
        const kind = sp.kind || dflt.kind
        const remote = Boolean(pathMachine(action.cwd))
        const profile = action.profile || sp.profile || (!sp.kind && !remote ? dflt.profile : '')
        await api('/api/spawn', {
          cwd: action.cwd,
          kind,
          ...(profile ? {profile} : {}),
          text: action.text || '',
        })
        toast(clean ? `Starting ${clean}` : `Starting ${formatHarnessSpec(kind, profile)} in ${leaf(action.cwd)}`)
      } else if (action.type === 'resume' && action.cwd) {
        await api('/api/resume', {
          cwd: action.cwd,
          kind: action.kind || '',
          profile: action.profile || '',
          session: action.session || '',
          mode: action.mode || 'attach',
          text: action.text || '',
          label: clean || leaf(action.cwd),
        })
        toast(clean ? `Resuming ${clean}` : `Resuming ${leaf(action.cwd)}`)
      } else {
        return false
      }
      void refreshState()
      return true
    } catch {
      toast("Couldn't send to your Mac", {bad: true})
      return false
    }
  }

  // Keep #askText focused on mobile taps inside #askLive / #askTokens / #askMachineBtn
  askLive.addEventListener('mousedown', (e) => {
    if (e.target.closest?.('button')) e.preventDefault()
  })
  askTokens?.addEventListener('mousedown', (e) => {
    if (e.target.closest?.('button')) e.preventDefault()
  })
  askMachineBtn?.addEventListener('mousedown', (e) => {
    e.preventDefault()
  })

  askMachineBtn?.addEventListener('click', (e) => {
    e.stopPropagation?.()
    if (askPickerMode === 'machine') {
      closeAskAutocomplete(false)
      scheduleAskCandidates()
      return
    }
    clearTimeout(askCandTimer)
    askCandSeq++
    askPickerMode = 'machine'
    askAcIdx = 0
    renderAskAutocomplete()
  })

  askTokens?.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-ask-clear-machine]')) {
      e.stopPropagation?.()
      askMachine = ''
      askMachineManual = true
      askCandQuery = ''
      askCandData = null
      if (askPickerMode === 'machine') closeAskAutocomplete(false)
      renderAskControls()
      askSend.disabled = !resolveAskPayload(askText.value).text
      scheduleAskCandidates()
      return
    }
    if (e.target.closest?.('[data-ask-pick-machine]')) {
      e.stopPropagation?.()
      if (askPickerMode === 'machine') {
        closeAskAutocomplete(false)
        scheduleAskCandidates()
      } else {
        clearTimeout(askCandTimer)
        askCandSeq++
        askPickerMode = 'machine'
        askAcIdx = 0
        renderAskAutocomplete()
      }
      return
    }
    if (e.target.closest?.('[data-ask-clear-harness]')) {
      e.stopPropagation?.()
      askHarness = ''
      askCandQuery = ''
      askCandData = null
      if (askPickerMode === 'harness') closeAskAutocomplete(false)
      renderAskControls()
      askSend.disabled = !resolveAskPayload(askText.value).text
      scheduleAskCandidates()
      return
    }
    if (e.target.closest?.('[data-ask-pick-harness]')) {
      e.stopPropagation?.()
      if (askPickerMode === 'harness') {
        closeAskAutocomplete(false)
        scheduleAskCandidates()
      } else {
        clearTimeout(askCandTimer)
        askCandSeq++
        askPickerMode = 'harness'
        askAcIdx = 0
        renderAskAutocomplete()
      }
    }
  })

  askLive.addEventListener('click', (e) => {
    if (e.target.closest('[data-ask-close]')) {
      if (askPickerMode || askAcItems.length > 0) {
        closeAskAutocomplete(true)
        scheduleAskCandidates()
      } else {
        clearAskCandidates()
      }
      return
    }
    const acRow = e.target.closest('[data-ask-ac]')
    if (acRow) {
      const idx = Number(acRow.dataset.askAc)
      const item = askAcItems[idx]
      if (item) applyAskAutocomplete(item, {keepFocus: true})
      return
    }
    const row = e.target.closest('[data-ask-cand]')
    if (!row) return
    const idx = Number(row.dataset.askCand)
    const cand = (askCandData?.ranked || [])[idx]
    if (cand?.action) {
      void executeCandidateAction(cand.action, cand.label)
    }
  })

  askText.addEventListener('input', () => {
    for (const path of askImages.keys()) if (!askText.value.includes(path)) askImages.delete(path)
    if (askText.value !== askAcDismissedKey) askAcDismissedKey = ''
    askPickerMode = ''
    if (tryPromoteTrailingDirective()) {
      renderAskControls()
    }
    autosizeAsk()
    askSend.disabled = !resolveAskPayload(askText.value).text
    if (renderAskAutocomplete()) {
      clearTimeout(askCandTimer)
      askCandSeq++
      askCandLoading = false
      return
    }
    scheduleAskCandidates()
  })
  askText.addEventListener('keydown', (e) => {
    if (!askLive.hidden && askAcItems.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        askAcIdx = (askAcIdx + 1) % askAcItems.length
        renderAskAutocomplete()
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        askAcIdx = (askAcIdx - 1 + askAcItems.length) % askAcItems.length
        renderAskAutocomplete()
        return
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
        e.preventDefault()
        applyAskAutocomplete(askAcItems[askAcIdx] || askAcItems[0], {keepFocus: true})
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closeAskAutocomplete(true)
        return
      }
    }
    if (e.key === 'Backspace' && !askText.value && (askHarness || askMachine)) {
      e.preventDefault()
      if (askHarness) {
        askHarness = ''
      } else {
        askMachine = ''
        askMachineManual = true
      }
      askCandQuery = ''
      askCandData = null
      renderAskControls()
      return
    }
    const ranked = (askCandData?.ranked || []).slice(0, 5)
    if (!askLive.hidden && ranked.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        askCandIdx = (askCandIdx + 1) % ranked.length
        askCandManualPick = true
        renderAskCandidates()
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        askCandIdx = (askCandIdx - 1 + ranked.length) % ranked.length
        askCandManualPick = true
        renderAskCandidates()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        clearAskCandidates()
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      $('ask').requestSubmit()
    }
  })
  $('askAttach').onclick = () => $('askFile').click()
  $('askFile').onchange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    await attachAskImage(file)
  }
  askText.addEventListener('paste', (e) => {
    if (e.clipboardData?.getData('text/plain')) return
    const files = Array.from(e.clipboardData?.files || []).filter(f => f.type.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    void (async () => { for (const file of files) await attachAskImage(file) })()
  })
  async function attachAskImage(file) {
    if (!file) return
    toast('Uploading image…', {sticky: true})
    try {
      const path = await uploadImageFile(file)
      if (path) {
        if (askImages.size < 4 && useAskImages()) askImages.set(path, askPreview(file))
        askText.value = (askText.value ? askText.value.trimEnd() + ' ' : '') + path + ' '
        autosizeAsk()
        askSend.disabled = !resolveAskPayload(askText.value).text
        askText.focus?.()
        scheduleAskCandidates()
        toast('Attached ' + leaf(path))
      }
    } catch (err) {
      toast(err.message || 'Upload failed', {bad: true})
    }
  }
  $('ask').addEventListener('submit', async (e) => {
    e.preventDefault()
    if (!askLive.hidden && askAcItems.length && askAcTrigger) {
      applyAskAutocomplete(askAcItems[askAcIdx] || askAcItems[0], {keepFocus: true})
      return
    }
    const text = askText.value.trim()
    if (!resolveAskPayload(text).text) return
    const cacheKey = askCacheKey(text)

    if (askCandData && askCandQuery === cacheKey) {
      const ranked = (askCandData.ranked || []).slice(0, 5)
      if (askCandManualPick && ranked[askCandIdx]?.action) {
        await executeCandidateAction(ranked[askCandIdx].action, ranked[askCandIdx].label)
        return
      }
      if (askCandData.decision?.decision === 'go' && askCandData.decision.action) {
        await executeCandidateAction(askCandData.decision.action, askCandData.decision.label)
        return
      }
      if (ranked.length) {
        renderAskCandidates()
        return
      }
    }

    clearTimeout(askCandTimer)
    const seq = ++askCandSeq
    askCandLoading = true
    renderAskCandidates()
    const res = await fetchAskCandidates(text, seq)
    if (!res) return
    if (res.decision?.decision === 'go' && res.decision.action) {
      await executeCandidateAction(res.decision.action, res.decision.label)
    } else if (!res.ranked || res.ranked.length === 0) {
      toast(res.error || "Couldn't find a matching agent or folder", {bad: true})
    }
  })

  // ---------- Event Delegation ----------
  $('sBack').onclick = () => closeSession()
  $('sTitleBtn').onclick = (e) => {
    e.stopPropagation()
    $('sMenu').hidden = true
    const sw = $('sSwitcher')
    sw.hidden = !sw.hidden
    if (!sw.hidden) renderSwitcher()
  }
  $('sMore').onclick = (e) => {
    e.stopPropagation()
    $('sSwitcher').hidden = true
    const willOpen = $('sMenu').hidden
    $('sMenu').hidden = !willOpen
    if (!willOpen) disarmMenuClose()
  }
  $('sTheme').onchange = (e) => {
    themeName = e.target.value
    store.set('reflex.term', themeName)
    applyTheme()
  }
  $('sSmaller').onclick = () => termCtrl?.setFontSize(fontSize - 1)
  $('sLarger').onclick = () => termCtrl?.setFontSize(fontSize + 1)
  $('sScaleToggle').onclick = () => {
    scaleObserver = !scaleObserver
    store.set('reflex.scaleObs', scaleObserver ? '1' : '0')
    termCtrl?.setScaleObserver(scaleObserver)
    $('sMenu').hidden = true
  }
  $('sTakeOrRelease').onclick = () => {
    $('sMenu').hidden = true
    if (termState.owner === 'phone' && termState.macOpen) termCtrl?.releaseSize()
    else termCtrl?.takeSize()
  }
  $('sKbdToggle').onclick = () => {
    $('sMenu').hidden = true
    setOskOpen(!oskOpen)
  }
  $('sKbdBtn').onclick = () => setOskOpen(!oskOpen)
  $('sCopyScreen').onclick = () => {
    $('sMenu').hidden = true
    const text = termCtrl?.copyVisibleText() || ''
    navigator.clipboard?.writeText(text).then(
      () => showTermToast('Copied visible screen'),
      () => showTermToast('Clipboard unavailable', {bad: true}),
    )
  }
  $('sPaste').onclick = async () => {
    $('sMenu').hidden = true
    try {
      const text = await navigator.clipboard.readText()
      if (text) termCtrl?.sendInput(text)
    } catch {
      showTermToast('Clipboard paste blocked', {bad: true})
    }
  }
  $('sFocusMac').onclick = async () => {
    $('sMenu').hidden = true
    disarmMenuClose()
    if (openPane) {
      await api('/api/focus', {pane: openPane}).catch(() => {})
      showTermToast('Brought to front on Mac')
    }
  }
  $('sCloseSession').onclick = (e) => {
    e.stopPropagation()
    if (!openPane) return
    if (armedMenuClose) {
      $('sMenu').hidden = true
      void endSession(openPane)
      return
    }
    armedMenuClose = true
    const btn = $('sCloseSession')
    btn.classList.add('armed')
    btn.textContent = 'Tap again to close'
    clearTimeout(armedMenuCloseTimer)
    armedMenuCloseTimer = setTimeout(() => disarmMenuClose(), 3500)
  }
  $('jumpBottom').onclick = () => termCtrl?.scrollToBottom()
  $('newSheetClose').onclick = () => ($('newSheet').hidden = true)
  $('newSheet').addEventListener('click', (e) => {
    if (e.target === $('newSheet')) $('newSheet').hidden = true
  })
  $('mediaLightboxClose').onclick = () => closeMediaLightbox()
  $('docReaderClose').onclick = () => closeDocReader()
  $('docReaderBackdrop').onclick = () => closeDocReader()
  $('docReaderHandle').onclick = () => closeDocReader()
  $('docReaderCopy').onclick = () => {
    if (!docReaderRawText) return
    const btn = $('docReaderCopy')
    const done = () => {
      if (!btn) return
      btn.textContent = 'Copied'
      setTimeout(() => {
        if (btn.textContent === 'Copied') btn.textContent = 'Copy'
      }, 1500)
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(docReaderRawText).then(done).catch(() => {})
    }
  }
  window.addEventListener(
    'resize',
    () => {
      for (const f of $('shell')?.querySelectorAll?.('[data-reel-files]') || []) syncReelFilesFades(f)
    },
    {passive: true},
  )
  $('mediaLightbox').addEventListener('click', (e) => {
    if (Date.now() < lbZoom.suppressCloseUntil) return
    if (e.target === $('mediaLightbox') && lbZoom.scale <= 1.02) closeMediaLightbox()
  })
  $('mediaLightbox').addEventListener('touchstart', handleLightboxTouchStart, {passive: false})
  $('mediaLightbox').addEventListener('touchmove', handleLightboxTouchMove, {passive: false})
  $('mediaLightbox').addEventListener('touchend', handleLightboxTouchEnd)
  $('mediaLightbox').addEventListener('touchcancel', handleLightboxTouchEnd)
  $('mediaLightbox').addEventListener(
    'wheel',
    (e) => {
      if ($('mediaLightbox').hidden) return
      e.preventDefault()
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025))
      zoomLightboxAt(lbZoom.scale * factor, e.clientX, e.clientY, false)
    },
    {passive: false},
  )
  $('mediaLightboxImg').addEventListener('dblclick', (e) => {
    e.preventDefault()
    if (lbZoom.scale > 1.08) resetLightboxZoom(true)
    else zoomLightboxAt(2.5, e.clientX, e.clientY, true)
  })
  $('mediaLightboxImg').addEventListener('mousedown', (e) => {
    if (lbZoom.scale <= 1.02) return
    e.preventDefault()
    lbZoom.mouseDown = true
    lbZoom.moved = false
    lbZoom.panStartX = e.clientX
    lbZoom.panStartY = e.clientY
    lbZoom.startTx = lbZoom.tx
    lbZoom.startTy = lbZoom.ty
    applyLightboxTransform(false)
  })
  window.addEventListener('mousemove', (e) => {
    if (!lbZoom.mouseDown) return
    lbZoom.moved = true
    lbZoom.tx = lbZoom.startTx + (e.clientX - lbZoom.panStartX)
    lbZoom.ty = lbZoom.startTy + (e.clientY - lbZoom.panStartY)
    applyLightboxTransform(false)
  })
  window.addEventListener('mouseup', () => {
    if (!lbZoom.mouseDown) return
    lbZoom.mouseDown = false
    if (lbZoom.moved) lbZoom.suppressCloseUntil = Date.now() + 200
    applyLightboxTransform(false)
  })

  document.addEventListener('input', (e) => {
    if (e.target?.id === 'agentSearch') {
      searchQuery = e.target.value
      render()
    } else if (e.target?.dataset?.feedDraft) {
      const pid = e.target.dataset.feedDraft
      const sidx = feedCarouselIdx.get(pid) || 0
      feedDrafts[feedDraftKey(pid, sidx)] = e.target.value
    }
  })

  document.addEventListener('change', (e) => {
    const fileInp = e.target?.closest?.('[data-feed-file]')
    if (!fileInp) return
    const postId = fileInp.dataset.feedFile
    const files = fileInp.files
    if (files && files.length) void attachImagesToFeedReply(postId, files)
    fileInp.value = ''
  })

  document.addEventListener('paste', (e) => {
    const inp = e.target?.closest?.('[data-feed-draft]')
    if (!inp) return
    const items = Array.from(e.clipboardData?.items || [])
    const imgFiles = items.filter((it) => it.kind === 'file' && it.type?.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean)
    if (!imgFiles.length) return
    e.preventDefault()
    void attachImagesToFeedReply(inp.dataset.feedDraft, imgFiles)
  })

  document.addEventListener('dragover', (e) => {
    const form = e.target?.closest?.('[data-feed-reply-form]')
    if (!form) return
    e.preventDefault()
    form.classList?.add('drop-over')
  })

  document.addEventListener('dragleave', (e) => {
    const form = e.target?.closest?.('[data-feed-reply-form]')
    if (form) form.classList?.remove('drop-over')
  })

  document.addEventListener('drop', (e) => {
    const form = e.target?.closest?.('[data-feed-reply-form]')
    if (!form) return
    form.classList?.remove('drop-over')
    const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type?.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    void attachImagesToFeedReply(form.dataset.feedReplyForm, files)
  })

  document.addEventListener('submit', (e) => {
    const form = e.target?.closest?.('[data-feed-reply-form]')
    if (!form) return
    e.preventDefault()
    const postId = form.dataset.feedReplyForm
    const inp = form.querySelector?.('[data-feed-draft]')
    const sidx = feedCarouselIdx.get(postId) || 0
    const text = inp ? inp.value : feedDrafts[feedDraftKey(postId, sidx)] || feedDrafts[postId] || ''
    if (inp && !form.classList?.contains('sheet-form')) inp.blur?.()
    void replyToFeedPost(postId, text)
  })

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && docReaderOpen) {
      closeDocReader()
      return
    }
    if (e.key === 'Escape' && !$('mediaLightbox').hidden) {
      closeMediaLightbox()
      return
    }
    const target = e.target
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    if (authed && activeTab === 'feed' && !openPane && !typing) {
      if (e.key === 'Escape' && feedRepliesOpen.size > 0) {
        e.preventDefault()
        feedRepliesOpen.clear()
        syncFeedCommentsUi()
        return
      }
      if (e.key === 'Escape' && feedHudHidden) {
        e.preventDefault()
        feedHudHidden = false
        syncFeedHudClass()
        return
      }
      if (e.key === 'Enter') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const pid = activeReel?.dataset?.postId
        if (pid) {
          e.preventDefault()
          void openFeedPostAuthor(pid)
          return
        }
      }
      if (e.key === 'c' || e.key === 'C') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const pid = activeReel?.dataset?.postId
        if (pid) {
          e.preventDefault()
          if (feedRepliesOpen.has(pid)) feedRepliesOpen.delete(pid)
          else {
            feedRepliesOpen.clear()
            feedRepliesOpen.add(pid)
          }
          syncFeedCommentsUi()
          return
        }
      }
      if (e.key === 'h' || e.key === 'H') {
        e.preventDefault()
        feedHudHidden = !feedHudHidden
        syncFeedHudClass()
        return
      }
      if (e.key === 'f' || e.key === 'F') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const postId = activeReel?.dataset?.postId || ''
        const idx = feedCarouselIdx.get(postId) || 0
        const slide = activeReel?.querySelectorAll?.('.feed-slide')?.[idx]
        const vid = slide?.querySelector?.('video')
        if (vid) {
          e.preventDefault()
          enterFeedVideoFullscreen(vid, activeReel, idx)
          return
        }
        if (slide?.dataset?.slideSrc && slide?.dataset?.slideKind === 'image') {
          e.preventDefault()
          openMediaLightbox(slide.dataset.slideSrc, slide.dataset.slideLabel || '')
          return
        }
      }
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault()
        stepReel(1)
        return
      }
      if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault()
        stepReel(-1)
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const car = activeReel?.querySelector?.('[data-feed-carousel]')
        if (car && car.clientWidth > 0) {
          e.preventDefault()
          const dir = e.key === 'ArrowRight' ? 1 : -1
          const cur = Math.round((car.scrollLeft || 0) / car.clientWidth)
          car.scrollTo?.({left: Math.max(0, cur + dir) * car.clientWidth, behavior: 'smooth'})
          return
        }
      }
      if (e.key === 'm' || e.key === 'M') {
        feedMuted = !feedMuted
        syncFeedMuteUi()
        return
      }
      if (e.key === ' ') {
        const track = $('shell')?.querySelector?.('#feedTrack')
        const activeReel = track?.querySelector?.(`.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`) || track?.querySelector?.('.reel')
        const postId = activeReel?.dataset?.postId || ''
        const idx = feedCarouselIdx.get(postId) || 0
        const med = activeReel?.querySelectorAll?.('.feed-slide')?.[idx]?.querySelector?.('video, audio')
        if (med) {
          e.preventDefault()
          if (med.paused) {
            if (med.tagName === 'AUDIO') {
              feedMuted = false
              med.muted = false
              syncFeedMuteUi()
            }
            med.play?.()?.catch?.(() => {})
          } else med.pause?.()
          return
        }
      }
    }
    if (e.key !== 'Enter' && e.key !== ' ') return
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
    const row = target.closest?.('.row[data-open]')
    if (row && row === target) {
      e.preventDefault()
      openSession(row.dataset.open)
    }
  })

  document.addEventListener('click', async (e) => {
    const target = e.target
    if (
      activeTab === 'feed' &&
      document.activeElement?.closest?.('[data-feed-reply-form]') &&
      !target?.closest?.('[data-feed-reply-form]')
    ) {
      document.activeElement.blur?.()
    }
    if (!target.closest('#sMenu') && !target.closest('#sMore')) {
      $('sMenu').hidden = true
      disarmMenuClose()
    }
    if (!target.closest('#sSwitcher') && !target.closest('#sTitleBtn')) $('sSwitcher').hidden = true
    if ((askPickerMode || askAcItems.length > 0) && !target.closest('#askLive') && !target.closest('#askMachineBtn') && !target.closest('#askTokens') && !target.closest('#ask')) {
      closeAskAutocomplete(true)
      scheduleAskCandidates()
    }

    const closeBtn = target.closest('[data-close-pane]')
    if (closeBtn) {
      e.stopPropagation()
      const pane = closeBtn.dataset.closePane
      if (!pane) return
      if (armedClosePane === pane) void endSession(pane)
      else armClosePane(pane)
      return
    }
    if (armedClosePane) disarmCloseSession(true)

    // Tab switching
    const tabBtn = target.closest('[data-tab]')
    if (tabBtn) {
      switchTab(tabBtn.dataset.tab)
      return
    }

    // For You Feed actions
    const fAttach = target.closest('[data-feed-attach]')
    if (fAttach) {
      const form = fAttach.closest?.('[data-feed-reply-form]')
      form?.querySelector?.('[data-feed-file]')?.click?.()
      return
    }
    const fRmAttach = target.closest('[data-feed-rm-attach]')
    if (fRmAttach) {
      const pid = fRmAttach.dataset.feedRmAttach
      const idx = Number(fRmAttach.dataset.attachIdx)
      const key = feedDraftKey(pid, feedCarouselIdx.get(pid) || 0)
      if (Array.isArray(feedAttachments[key]) && Number.isFinite(idx)) {
        feedAttachments[key].splice(idx, 1)
        if (feedAttachments[key].length === 0) delete feedAttachments[key]
        render(true)
      }
      return
    }
    if (target.closest('[data-toggle-hud]')) {
      feedHudHidden = !feedHudHidden
      syncFeedHudClass()
      return
    }
    if (target.closest('[data-refresh-feed]')) {
      void refreshFeed()
      return
    }
    const fJump = target.closest('[data-jump-slide]')
    if (fJump) {
      const reel = fJump.closest?.('.reel')
      const car = reel?.querySelector?.('[data-feed-carousel]')
      const next = Number(fJump.dataset.jumpSlide) || 0
      if (car && car.clientWidth > 0) {
        car.scrollTo?.({left: next * car.clientWidth, behavior: 'smooth'})
      }
      if (reel) syncReelActiveSlideUi(reel, next)
      return
    }
    const fSub = target.closest('[data-feed-subtab]')
    if (fSub) {
      const nextSub = fSub.dataset.feedSubtab
      if (!VALID_FEED_SUBTABS.has(nextSub)) return
      const prevTrack = $('shell')?.querySelector?.('#feedTrack')
      if (nextSub === feedSubTab) {
        cancelFeedScrollRestore()
        feedNeedsScrollRestore = false
        feedActiveReelId = ''
        feedActiveReelByTab[feedSubTab] = ''
        saveFeedPosition()
        if (prevTrack) {
          feedScrollRestoreUntil = Date.now() + 650
          if (typeof prevTrack.scrollTo === 'function') prevTrack.scrollTo({top: 0, behavior: 'smooth'})
          else prevTrack.scrollTop = 0
          updateFeedPlayback(prevTrack)
          const settleTop = setTimeout(() => {
            feedScrollRestoreTimers = feedScrollRestoreTimers.filter((id) => id !== settleTop)
            const curTrack = $('shell')?.querySelector?.('#feedTrack')
            if (!curTrack || activeTab !== 'feed') return
            if (curTrack.scrollTop > 2) curTrack.scrollTop = 0
            feedScrollRestoreUntil = 0
            updateFeedPlayback(curTrack)
          }, 480)
          feedScrollRestoreTimers.push(settleTop)
        }
        return
      }
      if (prevTrack && !isFeedVideoFullscreen() && Date.now() >= feedScrollRestoreUntil) {
        const visId = detectVisibleReelId(prevTrack)
        if (visId) feedActiveReelByTab[feedSubTab] = visId
        else if (feedActiveReelId) feedActiveReelByTab[feedSubTab] = feedActiveReelId
      } else if (feedActiveReelId) {
        feedActiveReelByTab[feedSubTab] = feedActiveReelId
      }
      feedSubTab = nextSub
      feedActiveReelId = feedActiveReelByTab[feedSubTab] || ''
      feedNeedsScrollRestore = Boolean(feedActiveReelId)
      saveFeedPosition()
      if (prevTrack && !feedActiveReelId) {
        cancelFeedScrollRestore()
        prevTrack.scrollTop = 0
      }
      render(true)
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track && !feedActiveReelId) {
        track.scrollTop = 0
        updateFeedPlayback(track)
      }
      return
    }
    const fStep = target.closest('[data-reel-step]')
    if (fStep) {
      stepReel(Number(fStep.dataset.reelStep) || 1)
      return
    }
    const fStory = target.closest('[data-story-idx]')
    if (fStory) {
      const reel = fStory.closest?.('.reel')
      const car = reel?.querySelector?.('[data-feed-carousel]')
      const next = Number(fStory.dataset.storyIdx) || 0
      if (car && car.clientWidth > 0) {
        car.scrollTo?.({left: next * car.clientWidth, behavior: 'smooth'})
      }
      if (reel) syncReelActiveSlideUi(reel, next)
      return
    }
    const fAud = target.closest('[data-audio-toggle]')
    if (fAud) {
      const slide = fAud.closest?.('.feed-slide')
      const aud = slide?.querySelector?.('audio.feed-audio')
      if (aud) {
        if (aud.paused) {
          feedMuted = false
          aud.muted = false
          aud.play?.()?.catch?.(() => {})
          syncFeedMuteUi()
        } else {
          aud.pause?.()
        }
      }
      return
    }
    const fMute = target.closest('[data-reel-mute]')
    if (fMute) {
      feedMuted = !feedMuted
      syncFeedMuteUi()
      return
    }
    const fExpandMedia = target.closest('[data-reel-expand-media]')
    if (fExpandMedia) {
      const reel = fExpandMedia.closest?.('.reel')
      const postId = fExpandMedia.dataset.reelExpandMedia || ''
      const idx = feedCarouselIdx.get(postId) || 0
      const slide = reel?.querySelectorAll?.('.feed-slide')?.[idx]
      const vid = slide?.querySelector?.('video')
      if (vid) {
        enterFeedVideoFullscreen(vid, reel, idx)
      } else if (slide?.dataset?.slideSrc) {
        openMediaLightbox(slide.dataset.slideSrc, slide.dataset.slideLabel || '')
      }
      return
    }
    const fBack = target.closest('[data-feed-back]')
    if (fBack) {
      exitFeedToLastTab()
      return
    }
    const fCloseComments = target.closest('[data-close-comments]')
    if (fCloseComments) {
      feedRepliesOpen.clear()
      syncFeedCommentsUi()
      return
    }
    const fFocusSheetReply = target.closest('[data-focus-sheet-reply]')
    if (fFocusSheetReply) {
      const sheet = fFocusSheetReply.closest?.('.reel-comments-sheet')
      sheet?.querySelector?.('[data-feed-draft]')?.focus?.()
      return
    }
    const fThread = target.closest('[data-reel-thread]')
    if (fThread) {
      const id = fThread.dataset.reelThread
      if (feedRepliesOpen.has(id)) {
        feedRepliesOpen.delete(id)
      } else {
        feedRepliesOpen.clear()
        feedRepliesOpen.add(id)
      }
      syncFeedCommentsUi()
      return
    }
    const docBtn = target.closest('[data-read-doc]')
    if (docBtn) {
      e.stopPropagation?.()
      const docPath = docBtn.dataset.readDoc || ''
      const docMach =
        docBtn.dataset.docMachine ??
        docBtn.closest?.('.reel')?.dataset?.postMachine ??
        $('docReader')?.dataset?.docMachine ??
        ''
      const docLabel = docBtn.dataset.docLabel || docPath
      if (docPath) void openDocReader(docPath, docMach, docLabel)
      return
    }
    const fExp = target.closest('[data-feed-expand]')
    if (fExp) {
      // Allow clicking links or readable doc chips inside expanded Markdown without collapsing
      if (target.closest?.('a.md-link, [data-read-doc]')) return
      const id = fExp.dataset.feedExpand
      if (feedExpanded.has(id)) feedExpanded.delete(id)
      else feedExpanded.add(id)
      render(true)
      return
    }
    const lbImg = target.closest('[data-lightbox-src]')
    if (lbImg) {
      openMediaLightbox(lbImg.dataset.lightboxSrc, lbImg.dataset.lightboxCap || '')
      return
    }
    const fOpen = target.closest('[data-feed-open]')
    if (fOpen) {
      void openFeedPostAuthor(fOpen.dataset.feedOpen)
      return
    }
    const fChoice = target.closest('[data-feed-choice]')
    if (fChoice) {
      const id = fChoice.dataset.feedChoice
      const key = fChoice.dataset.choiceKey || ''
      const label = fChoice.dataset.choiceLabel || key
      void replyToFeedPost(id, label, key)
      return
    }
    const fRes = target.closest('[data-feed-resolve]')
    if (fRes) {
      void resolveFeedPost(fRes.dataset.feedResolve)
      return
    }
    const fSnz = target.closest('[data-feed-snooze]')
    if (fSnz) {
      void snoozeFeedPost(fSnz.dataset.feedSnooze, 60)
      return
    }
    const fLess = target.closest('[data-feed-less]')
    if (fLess) {
      void dismissFeedPost(fLess.dataset.feedLess, true)
      return
    }
    const fDis = target.closest('[data-feed-dismiss]')
    if (fDis) {
      void dismissFeedPost(fDis.dataset.feedDismiss, false)
      return
    }

    // Terminal size-pill actions
    if (target.closest('[data-term-take]')) {
      termCtrl?.takeSize()
      return
    }
    if (target.closest('[data-term-release]')) {
      termCtrl?.releaseSize()
      return
    }
    if (target.closest('[data-term-scale]')) {
      scaleObserver = !scaleObserver
      store.set('reflex.scaleObs', scaleObserver ? '1' : '0')
      termCtrl?.setScaleObserver(scaleObserver)
      return
    }

    // Session switcher
    const swBtn = target.closest('[data-switch-pane]')
    if (swBtn) {
      $('sSwitcher').hidden = true
      openSession(swBtn.dataset.switchPane)
      return
    }

    // Filters & search clear
    if (target.closest('[data-clear-search]')) {
      searchQuery = ''
      render()
      $('agentSearch')?.focus()
      return
    }
    const fh = target.closest('[data-fharness]')
    if (fh) {
      filterHarness = filterHarness === fh.dataset.fharness && fh.dataset.fharness !== 'all' ? 'all' : fh.dataset.fharness
      render()
      return
    }
    const fm = target.closest('[data-fmachine]')
    if (fm) {
      filterMachine = filterMachine === fm.dataset.fmachine && fm.dataset.fmachine !== 'all' ? 'all' : fm.dataset.fmachine
      render()
      return
    }
    const fs = target.closest('[data-fstatus]')
    if (fs) {
      filterStatus = filterStatus === fs.dataset.fstatus ? 'all' : fs.dataset.fstatus
      render()
      return
    }

    // New Session / Resume sheet
    if (target.closest('[data-new-session]')) {
      void openNewSheet('spawn')
      return
    }
    const nt = target.closest('[data-newtab]')
    if (nt) {
      void openNewSheet(nt.dataset.newtab)
      return
    }
    const pm = target.closest('[data-pick-machine]')
    if (pm) {
      selectedNewMachine = pm.dataset.pickMachine
      selectedNewMachineManual = true
      selectedFolder = ''
      foldersCache = []
      const prevQ = $('newSheetBody').querySelector?.('#nsFolderQuery')?.value || ''
      renderNewSheet()
      void loadNewSheetFolders(prevQ)
      return
    }
    const rm = target.closest('[data-resume-machine]')
    if (rm) {
      selectedResumeMachine = rm.dataset.resumeMachine
      renderNewSheet()
      return
    }
    const pf = target.closest('[data-pick-folder]')
    if (pf) {
      selectedFolder = pf.dataset.pickFolder
      renderNewSheet()
      return
    }
    const ph = target.closest('[data-pick-harness]')
    if (ph) {
      selectedHarness = ph.dataset.pickHarness
      selectedHarnessManual = true
      renderNewSheet()
      return
    }
    const ri = target.closest('[data-resume-idx]')
    if (ri) {
      const raw = recentSessions[Number(ri.dataset.resumeIdx)]
      const s = raw ? normSession(raw) : null
      if (s) {
        $('newSheet').hidden = true
        toast(`Resuming ${s.title || leaf(s.cwd)}${s.machine ? ` on @${s.machine}` : ''}…`)
        await api('/api/resume', {
          cwd: s.cwd,
          kind: s.kind,
          profile: s.profile || '',
          session: s.session,
          label: s.title || leaf(s.cwd),
        }).catch(() => {})
        void refreshState()
      }
      return
    }

    // Desktops (Voxl) actions
    if (target.closest('[data-refresh-desktops]')) {
      void refreshDesktops()
      return
    }
    const streamBtn = target.closest('[data-stream]')
    if (streamBtn) {
      void startDesktop(streamBtn.dataset.stream, {readOnly: streamBtn.dataset.streamMode === 'ro'})
      return
    }
    const streamRo = target.closest('[data-stream-ro]')
    if (streamRo) {
      void startDesktop(streamRo.dataset.streamRo, {readOnly: true})
      return
    }
    const streamStop = target.closest('[data-stream-stop]')
    if (streamStop) {
      void stopDesktop(streamStop.dataset.streamStop)
      return
    }
    const permBtn = target.closest('[data-perm-machine]')
    if (permBtn) {
      void openMacPermissions(permBtn.dataset.permMachine, permBtn.dataset.permPane)
      return
    }

    // Stream Quality & Encoder controls
    const dsProf = target.closest('[data-ds-profile]')
    if (dsProf) {
      void saveDesktopSettings({profile: dsProf.dataset.dsProfile})
      return
    }
    const dsTog = target.closest('[data-ds-toggle]')
    if (dsTog && desktopSettings) {
      const key = dsTog.dataset.dsToggle
      void saveDesktopSettings({[key]: !desktopSettings[key]})
      return
    }
    const advBtn = target.closest('[data-ds-adv-toggle]')
    if (advBtn) {
      desktopAdvOpen = !desktopAdvOpen
      advBtn.setAttribute('aria-expanded', String(desktopAdvOpen))
      const advBody = advBtn.parentElement?.querySelector('[data-ds-adv-body]')
      if (advBody) advBody.hidden = !desktopAdvOpen
      else render(true)
      return
    }

    // Settings controls
    if (target.closest('[data-ask-images]')) {
      store.set('reflex.askImages', useAskImages() ? '0' : '1')
      clearAskCandidates()
      scheduleAskCandidates()
      render()
      return
    }
    const setApp = target.closest('[data-set-appearance]')
    if (setApp) {
      appearance = setApp.dataset.setAppearance
      store.set('reflex.appearance', appearance)
      applyAppearance()
      return
    }
    const setTermBtn = target.closest('[data-set-term]')
    if (setTermBtn) {
      themeName = setTermBtn.dataset.setTerm
      store.set('reflex.term', themeName)
      applyTheme()
      render()
      return
    }
    const fsDelta = target.closest('[data-fs-delta]')
    if (fsDelta) {
      fontSize = Math.max(9, Math.min(22, fontSize + Number(fsDelta.dataset.fsDelta)))
      store.set('reflex.fs', String(fontSize))
      termCtrl?.setFontSize(fontSize)
      $('sFontLabel').textContent = String(fontSize)
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-scale]')) {
      scaleObserver = !scaleObserver
      store.set('reflex.scaleObs', scaleObserver ? '1' : '0')
      termCtrl?.setScaleObserver(scaleObserver)
      render()
      return
    }
    const kScale = target.closest('[data-kbd-scale]')
    if (kScale) {
      kbdScale = kScale.dataset.kbdScale
      store.set('reflex.kbdScale', kScale.dataset.kbdScale)
      oskCtrl?.setScale(kbdScale)
      if (!$('kbdSheet').hidden) renderKbdSheet()
      setTimeout(() => termCtrl?.refit(), 60)
      render()
      return
    }
    if (target.closest('[data-toggle-preview]')) {
      kbdPreview = !kbdPreview
      store.set('reflex.preview', kbdPreview ? '1' : '0')
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-haptics]')) {
      kbdHaptics = !kbdHaptics
      store.set('reflex.haptics', kbdHaptics ? '1' : '0')
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-repeat]')) {
      kbdRepeat = !kbdRepeat
      store.set('reflex.repeat', kbdRepeat ? '1' : '0')
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-toggle-dynamic-zones]')) {
      kbdDynamicZones = !kbdDynamicZones
      store.set('reflex.dynamicZones', kbdDynamicZones ? '1' : '0')
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-stream-mode-cycle]')) {
      streamMode = {auto: 'single', single: 'bytes', bytes: 'raw', raw: 'auto'}[streamMode]
      store.set('reflex.stream', streamMode)
      render()
      return
    }
    if (target.closest('[data-toggle-echo]')) {
      optimisticEcho = !optimisticEcho
      store.set('reflex.echo', optimisticEcho ? '1' : '0')
      termCtrl?.setOptimisticEcho(optimisticEcho)
      if (!$('kbdSheet').hidden) renderKbdSheet()
      render()
      return
    }
    if (target.closest('[data-signout]')) {
      token = ''
      authed = false
      store.set('reflex.token', '')
      stateWs?.close()
      render()
      return
    }

    // Inbox & Agent actions
    const act = target.closest('[data-dismiss],[data-item],[data-open],[data-clearall]')
    if (!act) return
    if (act.dataset.dismiss) {
      e.stopPropagation()
      const id = Number(act.dataset.dismiss)
      if (state) state.inbox = state.inbox.filter((i) => i.id !== id)
      render()
      await api('/api/dismiss', {item: id}).catch(() => {})
      void refreshState()
    } else if (act.dataset.item) {
      await api('/api/answer', {item: Number(act.dataset.item), key: act.dataset.key, pane: act.dataset.pane || ''}).catch(() => {})
      void refreshState()
    } else if (act.hasAttribute('data-clearall')) {
      const ids = (state?.inbox || []).filter((i) => !asks(i)).map((i) => i.id)
      if (state) state.inbox = state.inbox.filter(asks)
      render()
      for (const id of ids) await api('/api/dismiss', {item: id}).catch(() => {})
      void refreshState()
    } else if (act.dataset.open) {
      openSession(act.dataset.open)
    }
  })

  $('shell').addEventListener('change', (e) => {
    const el = e.target
    if (!el || !el.closest?.('[data-desk-settings]')) return
    if (el.dataset.dsField) {
      void saveDesktopSettings({[el.dataset.dsField]: el.value})
    } else if (el.dataset.dsNum) {
      const n = Number(el.value)
      if (Number.isFinite(n)) void saveDesktopSettings({[el.dataset.dsNum]: n})
    } else if (el.dataset.dsFloat) {
      const n = Number(el.value)
      if (Number.isFinite(n)) void saveDesktopSettings({[el.dataset.dsFloat]: n})
    }
  })

  // Hash routing (#feed, #foryou, #desktops, #desktop/<machine>)
  function handleHash() {
    if (!authed) return
    const h = location.hash
    if (h === '#feed' || h === '#foryou') {
      switchTab('feed')
    } else if (h === '#desktops') {
      switchTab('desktops')
    } else if (h.startsWith('#desktop/')) {
      const m = decodeURIComponent(h.slice('#desktop/'.length))
      if (m) {
        history.replaceState(null, '', '#desktops')
        switchTab('desktops')
        void startDesktop(m)
      }
    }
  }
  window.addEventListener('hashchange', handleHash)

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && authed) {
      void refreshState()
      void refreshConfig()
      connectStateWs()
      if (activeTab === 'feed') void refreshFeed(true)
      if (activeTab === 'desktops') void refreshDesktops(true)
    }
  })

  // ---------- Boot ----------
  async function boot() {
    applyAppearance()
    if (pairCode) {
      try {
        const r = await api('/api/pair', {code: pairCode})
        if (r.ok && r.token) {
          token = r.token
          authed = true
          store.set('reflex.token', token)
        } else {
          pairError = r.error || 'expired'
        }
      } catch {
        pairError = 'expired'
      }
    } else if (token) {
      await ensureSessionCookie()
    }
    await refreshState()
    if (authed) {
      connectStateWs()
      void refreshConfig()
      void refreshFeed(true)
      void refreshDesktops(true)
      handleHash()
    }
    // Gentle fallback poll when WS is down
    setInterval(() => {
      if (authed && (!stateWs || stateWs.readyState !== WebSocket.OPEN)) {
        void refreshState()
      }
    }, 8000)
  }

  void boot()
})()
