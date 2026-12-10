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
  const navEpoch = Date.now()
  let historyDepth = 0
  let navBackInFlight = false
  let navBackResetTimer = null

  function desiredNavDepth() {
    if (!openPane) return 0
    if (!oskOpen) return 1
    if (!$('kbdSheet').hidden) return 3
    return 2
  }

  function syncNavHistory() {
    if (typeof history?.pushState !== 'function') return
    const desired = desiredNavDepth()
    if (navBackInFlight) return
    if (historyDepth < desired) {
      for (let d = historyDepth + 1; d <= desired; d++) {
        const view = d === 1 ? 'session' : d === 2 ? 'osk' : 'kbdSheet'
        history.pushState({reflexDepth: d, reflexEpoch: navEpoch, view, pane: openPane}, '')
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
    } else if (desired === 1 && typeof history.replaceState === 'function') {
      history.replaceState({reflexDepth: 1, reflexEpoch: navEpoch, view: 'session', pane: openPane}, '')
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
  let feedData = null
  let feedLoading = false
  let lastFeedRev = -1
  let feedSubTab = 'forYou' // 'forYou' | 'all' | 'resolved'
  let feedProject = ''
  let feedDrafts = {}
  let feedSending = new Set()
  let feedExpanded = new Set()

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
  const glyph = (s) => `<span class="g ${s}"><i></i></span>`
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
    const out = []
    let cur = ''
    const flush = () => {
      const t = cur.trim()
      if (t) out.push(t)
      cur = ''
    }
    for (const raw of String(body || '')
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
      .split('\n')) {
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
        serverConfig = {
          harness: typeof res.harness === 'string' && res.harness.trim() ? res.harness.trim() : serverConfig.harness,
          defaultMachine: typeof res.defaultMachine === 'string' ? res.defaultMachine.trim() : '',
          choices: Array.isArray(res.choices) && res.choices.length ? res.choices : serverConfig.choices,
          defaults: res.defaults && typeof res.defaults === 'object' ? res.defaults : {},
          machines: Array.isArray(res.machines) ? res.machines : [],
          machineStates: res.machineStates && typeof res.machineStates === 'object' ? res.machineStates : {},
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
      if (res && res.ok && Array.isArray(res.posts)) {
        feedData = res
        if (typeof res.rev === 'number') lastFeedRev = res.rev
      }
    } catch {}
    feedLoading = false
    syncNavChrome()
    if (activeTab === 'feed') render()
  }

  function applyLocalPostStatus(postId, status) {
    if (!feedData || !Array.isArray(feedData.posts)) return
    const p = feedData.posts.find((x) => x.id === postId)
    if (p) {
      p.status = status
      p.updatedAt = Date.now()
    }
    feedData.open = feedData.posts.filter((x) => x.status === 'open').length
  }

  async function replyToFeedPost(postId, text, choiceKey = '') {
    const body = String(text || '').trim()
    if (!postId || !body || feedSending.has(postId)) return
    feedSending.add(postId)
    delete feedDrafts[postId]
    render(true)
    try {
      const res = await api('/api/feed/reply', {
        id: postId,
        text: body,
        choice: choiceKey || undefined,
        author: 'user',
        resolve: true,
      })
      feedSending.delete(postId)
      if (!res?.ok) {
        toast(res?.error || 'Could not send reply', {bad: true})
      } else {
        applyLocalPostStatus(postId, 'resolved')
        toast(res.delivered ? 'Reply sent to agent' : 'Reply saved')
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

  function openMediaLightbox(src, caption) {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    const cap = $('mediaLightboxCap')
    if (!lb || !img) return
    img.src = src
    img.alt = caption || ''
    if (cap) cap.textContent = caption || ''
    lb.hidden = false
  }

  function closeMediaLightbox() {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    if (!lb) return
    lb.hidden = true
    if (img) img.src = ''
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
    $('tabbar').hidden = !authed
    $('dock').hidden = !authed || activeTab !== 'agents' || !!openPane
    $('shell').classList.toggle('no-dock', !authed || activeTab !== 'agents')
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
            : activeTab === 'feed'
              ? `<button type="button" class="icon-btn" data-refresh-feed aria-label="Refresh feed" title="Refresh feed"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg></button>`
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

    let bodyHtml = `<div class="section"><div class="label">Agents ${agents.length ? `<span class="n">${agents.length}</span>` : ''}<button type="button" class="act" data-new-session>+ New / Resume</button></div>`
    bodyHtml += agents.length
      ? `<div class="group">` +
        agents
          .map((a) => {
            const m = machineOf(a)
            const prof = profileOf(a)
            const hk = baseHarness(a.kind) || a.kind
            const armed = armedClosePane === a.pane
            return `<div class="row agent-row${fresh('a' + a.pane)}${depth[a.pane] ? ' sub' : ''}" data-open="${esc(a.pane)}" role="button" tabindex="0"${depth[a.pane] ? ` style="--in:${14 + 22 * depth[a.pane]}px"` : ''}>
              ${glyph(norm(a.status))}
              ${harnessLogoTile(a.kind)}
              <div class="text">
                <div class="t1"><span>${esc(a.title || `${hk} · ${leaf(a.cwd)}`)}</span>${prof ? `<span class="pchip">${esc(prof)}</span>` : ''}${m ? `<span class="mchip">${esc(m)}</span>` : ''}</div>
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
      bodyHtml,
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

    setHtmlIfChanged(q('#agentsBody'), parts.bodyHtml)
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

  function feedKindMeta(kind) {
    switch (kind) {
      case 'decision':
        return {label: 'Decision', cls: 'decision'}
      case 'artifact':
        return {label: 'Review', cls: 'artifact'}
      case 'blocker':
        return {label: 'Blocked', cls: 'blocker'}
      case 'handoff':
        return {label: 'Handoff', cls: 'handoff'}
      default:
        return {label: 'Update', cls: 'update'}
    }
  }

  function renderFeedCard(post) {
    const km = feedKindMeta(post.kind)
    const urgent = post.urgency === 'urgent' || post.userTier === 'urgent' || post.kind === 'blocker'
    const media = Array.isArray(post.media) ? post.media : []
    const visuals = media.filter((m) => m.kind === 'image' || m.kind === 'video')
    const files = media.filter((m) => m.kind === 'file')
    const replies = Array.isArray(post.replies) ? post.replies : []
    const options = Array.isArray(post.options) ? post.options : []
    const isOpen = post.status === 'open'
    const isSending = feedSending.has(post.id)
    const bodyText = String(post.body || '').trim()
    const isLong = bodyText.length > 260 || bodyText.split('\n').length > 5
    const expanded = feedExpanded.has(post.id)
    const authorLogo = harnessLogoTile(post.authorKind || post.author, true)
    const mach = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')

    let mediaHtml = ''
    if (visuals.length) {
      mediaHtml = `<div class="feed-carousel" aria-label="Media previews">${visuals
        .map((m, idx) => {
          const url = feedMediaUrl(m, mach)
          const label = m.label || leaf(m.path) || m.path
          const slideMach = m.machine || mach
          const counter = visuals.length > 1 ? `<span class="feed-counter">${idx + 1}/${visuals.length}</span>` : ''
          const inner =
            m.kind === 'video'
              ? `<video class="feed-video" controls playsinline preload="metadata" src="${esc(url)}"></video>`
              : `<img class="feed-img" loading="lazy" src="${esc(url)}" alt="${esc(label)}" data-lightbox-src="${esc(url)}" data-lightbox-cap="${esc(m.path || label)}">`
          return `<div class="feed-slide">
            <div class="feed-stage">${inner}${counter}</div>
            <div class="feed-cap"><span class="feed-cap-path">${esc(label)}</span>${slideMach ? `<span class="mchip">${esc(slideMach)}</span>` : ''}</div>
          </div>`
        })
        .join('')}</div>`
    }

    const filesHtml = files.length
      ? `<div class="feed-files">${files
          .map((f) => `<span class="feed-file-chip" title="${esc(f.path)}">${esc(f.label || leaf(f.path) || f.path)}</span>`)
          .join('')}</div>`
      : ''

    const optsHtml =
      isOpen && options.length
        ? `<div class="feed-opts">${options
            .map(
              (o) =>
                `<button type="button" class="feed-opt" data-feed-choice="${esc(post.id)}" data-choice-key="${esc(o.key)}" data-choice-label="${esc(o.label)}"${isSending ? ' disabled' : ''}><span class="key">${esc(o.key)}</span><span>${esc(o.label)}</span></button>`,
            )
            .join('')}</div>`
        : ''

    const repliesHtml = replies.length
      ? `<div class="feed-replies">${replies
          .map(
            (r) => `<div class="feed-reply">
              <div class="feed-reply-head"><b>${esc(r.author === 'user' ? 'You' : r.author)}</b><span>${ago(r.at)}</span></div>
              <div class="feed-reply-text">${esc(r.text)}</div>
            </div>`,
          )
          .join('')}</div>`
      : ''

    const composerHtml = isOpen
      ? `<form class="feed-reply-form" data-feed-reply-form="${esc(post.id)}">
          <input type="text" class="feed-reply-input" data-feed-draft="${esc(post.id)}" value="${esc(feedDrafts[post.id] || '')}" placeholder="Reply to ${esc(post.author || 'agent')}…" autocomplete="off"${isSending ? ' disabled' : ''}>
          <button type="submit" class="feed-reply-send"${isSending ? ' disabled' : ''}>${isSending ? '…' : 'Send'}</button>
        </form>`
      : ''

    const actionsHtml = isOpen
      ? `<div class="feed-actions">
          <button type="button" class="feed-act" data-feed-resolve="${esc(post.id)}">Resolve</button>
          <button type="button" class="feed-act" data-feed-snooze="${esc(post.id)}">Snooze 1h</button>
          <button type="button" class="feed-act muted" data-feed-less="${esc(post.id)}">Less like this</button>
          <button type="button" class="feed-act muted" data-feed-dismiss="${esc(post.id)}">Dismiss</button>
        </div>`
      : `<div class="feed-actions"><span class="feed-status-note">${esc(post.status)}${post.resolvedBy ? ` · by ${esc(post.resolvedBy)}` : ''}</span></div>`

    return `<article class="feed-card${urgent && isOpen ? ' urgent' : ''}" data-post-id="${esc(post.id)}">
      <div class="feed-head">
        ${authorLogo || `<span class="feed-avatar">${esc((post.author || 'A').slice(0, 1).toUpperCase())}</span>`}
        <div class="feed-author">
          <div class="feed-author-row">
            <b>${esc(post.author || 'Agent')}</b>
            <span class="feed-kind ${km.cls}">${esc(km.label)}</span>
            ${urgent && isOpen ? '<span class="feed-urgent-dot" title="Urgent"></span>' : ''}
            ${post.source === 'passive' ? '<span class="feed-src-chip">Auto</span>' : ''}
          </div>
          <div class="feed-meta">${[post.project || null, mach || null, ago(post.createdAt)].filter(Boolean).map(esc).join(' · ')}</div>
        </div>
        ${post.authorPane ? `<button type="button" class="open" data-open="${esc(post.authorPane)}">Open</button>` : ''}
      </div>
      ${mediaHtml}
      <div class="feed-body-wrap">
        <h3 class="feed-title">${esc(post.title || post.author)}</h3>
        ${bodyText ? `<div class="feed-body${isLong && !expanded ? ' clamped' : ''}">${esc(bodyText)}</div>` : ''}
        ${isLong ? `<button type="button" class="feed-more" data-feed-expand="${esc(post.id)}">${expanded ? 'Show less' : 'Show more'}</button>` : ''}
        ${filesHtml}
      </div>
      ${optsHtml}
      ${repliesHtml}
      ${composerHtml}
      ${actionsHtml}
    </article>`
  }

  function renderFeedTab() {
    const s = state
    const qs = s ? s.inbox.filter(asks) : []
    const allPosts = Array.isArray(feedData?.posts) ? feedData.posts : []
    const openPosts = allPosts.filter((p) => p.status === 'open')
    const forYouPosts = openPosts.filter((p) => p.userTier !== 'ignore')
    const resolvedPosts = allPosts.filter((p) => p.status !== 'open')

    const projects = [...new Set(allPosts.map((p) => p.project).filter(Boolean))].sort()
    if (feedProject && !projects.includes(feedProject)) feedProject = ''

    const baseList = feedSubTab === 'forYou' ? forYouPosts : feedSubTab === 'all' ? openPosts : resolvedPosts
    const visible = feedProject ? baseList.filter((p) => p.project === feedProject) : baseList

    let h = renderTopBar()
    h += `<div class="feed-bar">
      <div class="seg feed-seg">
        <button type="button" data-feed-subtab="forYou" aria-pressed="${feedSubTab === 'forYou'}">For You${forYouPosts.length ? ` (${forYouPosts.length})` : ''}</button>
        <button type="button" data-feed-subtab="all" aria-pressed="${feedSubTab === 'all'}">All${openPosts.length ? ` (${openPosts.length})` : ''}</button>
        <button type="button" data-feed-subtab="resolved" aria-pressed="${feedSubTab === 'resolved'}">Resolved${resolvedPosts.length ? ` (${resolvedPosts.length})` : ''}</button>
      </div>
    </div>`

    if (projects.length > 1) {
      h += `<div class="filters feed-proj-filters">
        <button type="button" class="pill" data-feed-project="" aria-pressed="${!feedProject}">All projects</button>
        ${projects.map((pr) => `<button type="button" class="pill" data-feed-project="${esc(pr)}" aria-pressed="${feedProject === pr}">${esc(pr)}</button>`).join('')}
      </div>`
    }

    if (feedSubTab === 'forYou' && qs.length) {
      h += `<div class="section"><div class="label">Live prompts <span class="n">${qs.length}</span></div>`
      h += qs
        .map((i) => {
          const pend = s.pending.find((p) => p.item === i.id)
          const g = gist(i.body)
          const ag = s.agents.find((a) => a.pane === i.pane)
          const hLogo = ag ? harnessLogoTile(ag.kind, true) : harnessLogoTile((i.agent || '').split(' · ')[0], true)
          return `<div class="q${i.kind === 'route' ? ' route' : ''}">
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
      h += `</div>`
    }

    if (feedLoading && !feedData) {
      h += `<div class="section"><div class="group"><div class="empty"><b>Loading your feed…</b>Fetching decisions, reviews, and media from your agents.</div></div></div>`
      return h
    }

    if (!visible.length) {
      const emptyTitle =
        feedSubTab === 'resolved'
          ? 'No resolved items yet'
          : feedProject
            ? `Nothing open in ${feedProject}`
            : 'All caught up'
      const emptySub =
        feedSubTab === 'resolved'
          ? 'Answered decisions and completed reviews show up here.'
          : 'When an agent needs a decision or shares an image/video preview via reflex post, it appears here.'
      h += `<div class="section"><div class="group"><div class="empty"><b>${esc(emptyTitle)}</b>${esc(emptySub)}</div></div></div>`
      return h
    }

    h += `<div class="feed-list">${visible.map(renderFeedCard).join('')}</div>`
    return h
  }

  function render(force = false) {
    syncNavChrome()
    const shell = $('shell')
    if (!authed) {
      agentsMounted = false
      shell.innerHTML = `<div class="lock"><div><b>${pairError ? 'This code has been used' : 'Pair with your Mac'}</b>${
        pairError
          ? 'Each code works once, for ten minutes. Make a new one on your Mac: open Desktops on the rail → Pair QR.'
          : 'On your Mac, open Desktops on the rail → Pair QR, and scan the QR code.'
      }</div></div>`
      return
    }
    renderAskControls()
    if (activeTab === 'agents') {
      renderAgentsInto(shell)
      return
    }
    agentsMounted = false
    if (activeTab === 'feed') {
      if (!force && document.activeElement?.closest?.('[data-feed-reply-form]')) return
      shell.innerHTML = renderFeedTab()
    } else if (activeTab === 'desktops') {
      // Never blow away focused stream-settings inputs/selects during background polls
      if (!force && document.activeElement?.closest?.('[data-desk-settings]')) return
      shell.innerHTML = renderDesktopsTab()
    } else shell.innerHTML = renderSettingsTab()
  }

  window.addEventListener('resize', () => {
    syncFilterFades($('shell')?.querySelector('#agentFilters'))
  })

  function switchTab(next) {
    activeTab = next
    clearInterval(desktopListTimer)
    if (next === 'feed') {
      void refreshFeed()
    } else if (next === 'desktops') {
      void refreshDesktops()
      desktopListTimer = setInterval(() => void refreshDesktops(true), 4000)
    }
    render(true)
  }

  // ---------- Terminal Session Management ----------
  function ensureTerminalController() {
    if (termCtrl) return termCtrl
    termCtrl = new window.ReflexTerminal({
      stageEl: $('termStage'),
      mountEl: $('termMount'),
      touchEl: $('termTouch'),
      fontSize,
      scaleObserver,
      optimisticEcho,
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
    $('sGlyph').className = 'g ' + st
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
    if (actualDepth < 3 && !$('kbdSheet').hidden) {
      $('kbdSheet').hidden = true
    }
    if (actualDepth < 2 && oskOpen) {
      setOskOpen(false, {fromPop: true})
    }
    if (actualDepth < 1 && openPane) {
      closeSession({fromPop: true})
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
      const choices = effectiveHarnessChoices()
      if (!selectedHarness || !choices.includes(selectedHarness)) {
        selectedHarness = effectiveDefaultHarness()
      }
      const machines = knownMachines()
      const showMachines = machines.length > 0
      if (showMachines && !selectedNewMachine) {
        selectedNewMachine = effectiveDefaultMachineScope() || '.'
      } else if (!showMachines && selectedNewMachine === '.') {
        selectedNewMachine = ''
      }
      const mScope = selectedNewMachine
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
          const {kind, profile} = splitHarnessSpec(specStr)
          const fm = pathMachine(selectedFolder)
          $('newSheet').hidden = true
          toast(`Starting ${specStr} in ${leaf(selectedFolder)}${fm ? ` on @${fm}` : ''}…`)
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
    let harness = parsed.harness
    let profile = parsed.profile
    if (!harness && askHarness) {
      const sp = splitHarnessSpec(askHarness)
      harness = sp.kind.toLowerCase()
      profile = sp.profile
    }
    if (harness && !profile) {
      if (harness === dflt.kind && dflt.profile) profile = dflt.profile
      else if (serverConfig.defaults[harness]) profile = serverConfig.defaults[harness]
    }
    const machine = parsed.machine ? resolveDirectiveMachine(parsed.machine) : askMachine
    const payload = {text}
    if (harness) {
      payload.harness = harness
      if (profile) payload.profile = profile
    }
    if (machine) payload.machine = machine
    return {text, harness, profile, machine, payload}
  }

  function askCacheKey(rawText) {
    return `${askMachine}\0${askHarness}\0${rawText}`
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
    const dflt = effectiveDefaultHarness()
    const choices = effectiveHarnessChoices()
    const prefix = []
    const substr = []
    for (const c of choices) {
      const cl = c.toLowerCase()
      const item = {
        type: 'harness',
        value: c,
        label: '/' + c,
        active: askHarness === c,
        sub: c === dflt ? 'Your default agent' : `Use ${c} for new sessions`,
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
        const profile = action.profile || sp.profile || (!sp.kind ? dflt.profile : '')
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
    if (!file) return
    toast('Uploading image…', {sticky: true})
    try {
      const path = await uploadImageFile(file)
      if (path) {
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
  $('mediaLightbox').addEventListener('click', (e) => {
    if (e.target === $('mediaLightbox')) closeMediaLightbox()
  })

  document.addEventListener('input', (e) => {
    if (e.target?.id === 'agentSearch') {
      searchQuery = e.target.value
      render()
    } else if (e.target?.dataset?.feedDraft) {
      feedDrafts[e.target.dataset.feedDraft] = e.target.value
    }
  })

  document.addEventListener('submit', (e) => {
    const form = e.target?.closest?.('[data-feed-reply-form]')
    if (!form) return
    e.preventDefault()
    const postId = form.dataset.feedReplyForm
    const inp = form.querySelector?.('[data-feed-draft]')
    const text = inp ? inp.value : feedDrafts[postId] || ''
    void replyToFeedPost(postId, text)
  })

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('mediaLightbox').hidden) {
      closeMediaLightbox()
      return
    }
    if (e.key !== 'Enter' && e.key !== ' ') return
    const target = e.target
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
    const row = target.closest?.('.row[data-open]')
    if (row && row === target) {
      e.preventDefault()
      openSession(row.dataset.open)
    }
  })

  document.addEventListener('click', async (e) => {
    const target = e.target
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
    if (target.closest('[data-refresh-feed]')) {
      void refreshFeed()
      return
    }
    const fSub = target.closest('[data-feed-subtab]')
    if (fSub) {
      feedSubTab = fSub.dataset.feedSubtab
      render(true)
      return
    }
    const fProj = target.closest('[data-feed-project]')
    if (fProj) {
      feedProject = fProj.dataset.feedProject || ''
      render(true)
      return
    }
    const fExp = target.closest('[data-feed-expand]')
    if (fExp) {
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
