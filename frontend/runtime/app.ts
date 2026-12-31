// Reflex Web & Mobile PWA Controller
// - Cookie + Bearer auth with seamless zero-re-pair upgrade (/api/auth/cookie)
// - Live /ws/state push + resilient fallback polling
// - Real-time /ws/term xterm.js 6.0 controller with optimistic typing & Code Keys OSK
// - First-class Voxl Mac Desktop Streaming tab & Fullscreen Keyboard Lock viewer

function startReflex(ui: import('../src/main').BrowserViews) {
  type Controls = {
    ask: HTMLFormElement
    askFile: HTMLInputElement
    askAttach: HTMLButtonElement
    askMachineBtn: HTMLButtonElement
    askText: HTMLTextAreaElement
    askSend: HTMLButtonElement
    newSheet: HTMLDialogElement
    newSheetClose: HTMLButtonElement
    kbdSheet: HTMLDialogElement
    kbdSheetClose: HTMLButtonElement
    mediaLightbox: HTMLDialogElement
    mediaLightboxClose: HTMLButtonElement
    mediaLightboxImg: HTMLImageElement
    docReader: HTMLDialogElement
    docReaderCopy: HTMLButtonElement
    docReaderClose: HTMLButtonElement
    sBack: HTMLButtonElement
    sTitleBtn: HTMLButtonElement
    sKbdBtn: HTMLButtonElement
    sMore: HTMLButtonElement
    sTheme: HTMLSelectElement
    sSmaller: HTMLButtonElement
    sLarger: HTMLButtonElement
    sScaleToggle: HTMLButtonElement
    sTakeOrRelease: HTMLButtonElement
    sKbdToggle: HTMLButtonElement
    sCopyScreen: HTMLButtonElement
    sPaste: HTMLButtonElement
    sFocusMac: HTMLButtonElement
    sCloseSession: HTMLButtonElement
    jumpBottom: HTMLButtonElement
    oskFile: HTMLInputElement
    agentSearch: HTMLInputElement
    agentSearchClear: HTMLButtonElement
    nsFolderQuery: HTMLInputElement
    nsPrompt: HTMLTextAreaElement
    nsStartBtn: HTMLButtonElement
    nsResumeQuery: HTMLInputElement
    themeColor: HTMLMetaElement
    themeColorLight: HTMLMetaElement
  }
  const $ = <K extends string>(id: K) =>
    document.getElementById(id) as K extends keyof Controls ? Controls[K] : HTMLElement
  const esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c],
    )
  const terminalPrefix = '#terminal/'
  const params = new URLSearchParams(location.search)
  const route = params.get('reflexHost')
  const host = route === 'feed' || route === 'desktops' || route === 'new' || route === 'palette' ? route : null
  const terminalOnly = !host && location.hash.startsWith(terminalPrefix)
  const embedded = Boolean(host || terminalOnly)
  // A retained WKWebView can have a visible document while its tab is hidden.
  const pageHidden = () => document.hidden || window.reflexPageVisible === false
  if (host) document.documentElement.dataset.reflexHost = host
  // Native preferences belong to this WebView, separate from the paired PWA.
  const previewPrefs = new Map<string, string>()
  if (embedded) {
    try {
      const prefs = JSON.parse(params.get('terminalPrefs') || '{}')
      if (terminalOnly && prefs.split === true) document.documentElement.classList.add('split-terminal')
      if (['system', 'light', 'dark'].includes(prefs.appearance))
        previewPrefs.set('reflex.appearance', prefs.appearance)
      if (['auto', 'single', 'bytes', 'raw'].includes(prefs.stream))
        previewPrefs.set('reflex.stream', prefs.stream)
      if (typeof prefs.theme === 'string') previewPrefs.set('reflex.term', prefs.theme)
      if (Number.isFinite(prefs.font) && prefs.font >= 8 && prefs.font <= 32)
        previewPrefs.set('reflex.fs', String(prefs.font))
      if (['compact', 'normal', 'tall'].includes(prefs.scale)) previewPrefs.set('reflex.kbdScale', prefs.scale)
      for (const key of ['observer', 'echo', 'haptics', 'preview', 'repeat', 'dynamicZones', 'flicks', 'uppercase']) {
        if (typeof prefs[key] === 'boolean')
          previewPrefs.set('reflex.' + (key === 'observer' ? 'scaleObs' : key), prefs[key] ? '1' : '0')
      }
    } catch {
      // Ignore malformed bootstrap data and use the terminal defaults.
    }
  }
  const store = {
    get: (k, d) => {
      if (embedded) return previewPrefs.get(k) ?? d
      try {
        return localStorage.getItem(k) ?? d
      } catch {
        return d
      }
    },
    set: (k, v) => {
      if (embedded) {
        previewPrefs.set(k, v)
        return
      }
      try {
        localStorage.setItem(k, v)
      } catch {}
    },
  }

  // ---------- Auth & API ----------
  // Native terminal WebViews authenticate solely via the HttpOnly session cookie.
  const qs = embedded ? new URLSearchParams() : params
  let token = qs.get('t') || ''
  if (token) {
    store.set('reflex.token', token)
    history.replaceState(null, '', location.pathname + location.hash)
  } else if (!embedded) {
    token = store.get('reflex.token', '')
  }
  const pairFragment = !embedded && /^#pair=([0-9a-f]{32})$/.exec(location.hash)
  const pairCode = pairFragment?.[1] || qs.get('p')
  let pairError = ''
  if (pairCode) history.replaceState(null, '', location.pathname + (pairFragment ? '' : location.hash))

  let authed = !!token
  let offline = false
  let state: import("../src/contracts.generated").StateInfo = null
  let stateWs = null
  let stateWsRetry = null
  let stateReceived = 0

  async function api(path: string, body?: unknown) {
    const headers: Record<string, string> = {'content-type': 'application/json'}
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
  const {THEMES} = ui
  let appearance = store.get('reflex.appearance', 'system')
  let themeName = store.get('reflex.term', 'Auto')
  if (themeName !== 'Auto' && !Object.hasOwn(THEMES, themeName)) themeName = 'Auto'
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
  let activeTab: import('../src/Navigation').Tab = 'agents'
  let filterMachine = 'all'
  let filterStatus = 'all'
  let filterHarness = 'all'
  let filtersScrollLeft = 0
  let filtersTouching = false
  type Filter = import('../src/AgentList').Filter
  let visibleFilters: Filter[] = []
  let searchQuery = ''

  // Harness logo assets served from /logos/<kind>.png (exact match to macOS HarnessLogo)
  const KNOWN_LOGOS = new Set(harnessCapabilities.profiles)
  const LOGO_FILES = {'pi-fabric': 'pi'}
  const MONO_LOGOS = new Set(['opencode'])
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
    if (embedded || typeof history?.pushState !== 'function') return
    const desired = desiredNavDepth()
    if (navBackInFlight) return
    if (historyDepth < desired) {
      for (let d = historyDepth + 1; d <= desired; d++) {
        const view = openPane
          ? d === (activeTab === 'feed' ? 2 : 1)
            ? 'session'
            : d === (activeTab === 'feed' ? 3 : 2)
              ? 'osk'
              : 'kbdSheet'
          : d === 1
            ? 'feed'
            : 'feedOverlay'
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
  // Match the side-by-side Feed layout. Keep video chrome dark, but theme
  // discussion content whenever it has its own opaque column.
  // A trackpad can change the primary pointer without changing the available
  // space. Keep the native landscape layout stable on every tablet size.
  const splitFeed = matchMedia(host === 'feed'
    ? '(orientation: landscape) and (min-width: 568px)'
    : '(orientation: landscape) and (min-width: 568px) and (max-height: 740px), (orientation: landscape) and (min-width: 900px) and (any-pointer: coarse)')
  document.documentElement.classList.toggle('split-feed', splitFeed.matches)
  splitFeed.addEventListener('change', () => {
    document.documentElement.classList.toggle('split-feed', splitFeed.matches)
    document.querySelectorAll('.reel.cinema').forEach(reel => reel.classList.toggle('adaptive', splitFeed.matches))
  })
  const wideViewportMq = matchMedia('(min-width: 760px)')
  let lastPosture = ''
  function syncDevicePosture(hintPointer?: string) {
    const isDesktop =
      (finePointerMq.matches || hintPointer === 'mouse') && (wideViewportMq.matches || window.innerWidth >= 760)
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

  // Feed state
  const FEED_POS_KEY = host === 'feed' ? 'reflex.embedded.feed' : 'reflex.feed.pos'
  let savedReel = ''
  let openingFeed = false
  let feedData: import("../src/contracts.generated").FeedSnapshotResponse = null
  let feedLoading = false
  let lastFeedRev = -1
  let feedDrafts = {}
  const draftTimes = new Map<string, import('../src/comment-time.generated').State>()
  function draftEvent(key: string, event: import('../src/comment-time.generated').Input['event'], cursor = 0) {
    const next = ui.commentTime.step({}, draftTimes.get(key) ?? ui.commentTime.init(), {event, cursor})
    if (next.pinned) draftTimes.set(key, next)
    else draftTimes.delete(key)
    return next
  }
  let feedAttachments = {} // draftKey -> Array<{path, url, name}>
  let feedSending = new Set()
  let feedOpening = new Set()
  let feedExpanded = new Set()
  let feedRepliesOpen = new Set()
  let feedCarouselIdx = new Map() // postId -> active horizontal slide index
  const readingOrder = new ReadingOrder()

  const playback = new FeedPlayback((media) => {
    if (!feedMounted || !authed || activeTab !== 'feed' || openPane || media.isConnected === false) return false
    if (feedFullscreen?.native) return false
    const fullscreen = feedFullscreen?.vid || getNativeFullscreenVideo()
    if (fullscreen) return fullscreen === media
    if (pageHidden()) return false
    const reel = media.closest<HTMLElement>('.reel')
    if (!reel || reel.dataset.reelId !== feedActiveReelId) return false
    const slide = media.closest<HTMLElement>('.feed-slide')
    return Number(slide?.dataset.slideIdx || 0) === (feedCarouselIdx.get(reel.dataset.postId) || 0)
  })
  let feedMounted = false
  let feedMuted = true
  let feedHudHidden = false
  let feedActiveReelId = ''
  let reviewingPrompt: number | null = null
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
      const raw = host === 'feed' ? localStorage.getItem(FEED_POS_KEY) : store.get(FEED_POS_KEY, '')
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return
      if (host === 'feed') {
        if (typeof parsed.active === 'string') savedReel = parsed.active
        for (const [key, draft] of Object.entries<any>(parsed.drafts || {})) {
          if (!/::[0-9]+$/.test(key) || !draft) continue
          if (typeof draft.body === 'string') feedDrafts[key] = draft.body
          if (Number.isSafeInteger(draft.ms) && draft.ms >= 0) draftEvent(key, 'focus', draft.ms)
          if (Array.isArray(draft.images)) feedAttachments[key] = draft.images
            .filter(path => typeof path === 'string').slice(0, 8)
            .map(path => ({path, name: leaf(path), url: feedMediaUrl({path}, '')}))
        }
      }
      if (parsed.slides && typeof parsed.slides === 'object') {
        for (const [pid, idx] of Object.entries(parsed.slides)) {
          if (typeof idx === 'number' && Number.isFinite(idx) && idx > 0) feedCarouselIdx.set(pid, Math.floor(idx))
        }
      }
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
      if (host === 'feed') {
        const drafts = {}
        for (const key of new Set([...Object.keys(feedDrafts), ...Object.keys(feedAttachments)])) {
          if (feedDrafts[key] || feedAttachments[key]?.length) {
            drafts[key] = {body: feedDrafts[key], ms: draftTimes.get(key)?.ms, images: feedAttachments[key]?.map(a => a.path)}
          }
        }
        localStorage.setItem(FEED_POS_KEY, JSON.stringify({slides, active: feedActiveReelId || savedReel, drafts}))
      } else store.set(FEED_POS_KEY, JSON.stringify({slides}))
    } catch {}
  }

  let readTimer: ReturnType<typeof setTimeout> | undefined
  let readKey = ''

  function observeFeedPost() {
    const post = activeTab === 'feed' && !openPane && !openingFeed && !pageHidden() && renderedReels.has(feedActiveReelId)
      ? findFeedPostById(feedActiveReelId) : null
    const replies = post?.replies?.map(r => r.id) ?? []
    const key = post?.status === 'open' && !post.read ? JSON.stringify([post.id, ...replies]) : ''
    if (key === readKey) return
    clearTimeout(readTimer)
    readKey = key
    if (!key) return
    readTimer = setTimeout(() => {
      if (key === readKey && !pageHidden() && activeTab === 'feed' && feedActiveReelId === post.id) {
        void markFeedRead(post.id, replies)
      }
    }, 1500)
  }

  function advanceFeed(reelId: string) {
    // An outgoing sheet must not cover the next post or keep its header hidden.
    if (splitFeed.matches && reelId !== feedActiveReelId && feedRepliesOpen.size) {
      feedRepliesOpen.clear()
      syncFeedCommentsUi()
    }
    feedActiveReelId = reelId
    if (host === 'feed') saveFeedPosition()
    readingOrder.visit(reelId)
    observeFeedPost()
  }

  if (host === 'feed') window.addEventListener('pagehide', saveFeedPosition)

  // Desktops (Voxl) state
  let desktops = []
  let desktopsLoaded = false
  let desktopsLoading = false
  let desktopStats = {}
  let desktopSettings = null
  let desktopSettingsArgs = []
  let desktopAdvOpen = false
  let startingMachines = new Set()
  let desktopListTimer = null

  // Main Reflex computer config (default harness/profile, signed-in choices, default machine)
  const DEFAULT_HARNESS_CHOICES = harnessCapabilities.profiles
  let commandPalette: ReturnType<typeof mountReflexPalette> | undefined
  let serverConfig = {
    canCreateFolder: false, newFolderParent: '', newKeyword: '',
    decisionImages: false,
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

  const machineProfiles = new Map<string, {names: string[]; refreshAt: number}>()

  function harnessChoicesOn(machine: string) {
    if (!machine || machine === '.') return effectiveHarnessChoices()
    let entry = machineProfiles.get(machine)
    if (!entry || Date.now() >= entry.refreshAt) {
      const next = {names: entry?.names ?? [], refreshAt: Infinity}
      entry = next
      machineProfiles.set(machine, next)
      void api('/api/profiles', {machine}).then(result => {
        if (!result.ok || !Array.isArray(result.names)) return
        next.names = result.names
        commandPalette?.configure()
        next.refreshAt = Date.now() + 30000
        if (askPickerMode === 'harness' || askAcTrigger?.type === 'harness') renderAskAutocomplete()
        if (selectedNewMachine === machine && !$('newSheet').hidden && newSheetTab === 'spawn') renderNewSheet()
      }).catch(() => {}).finally(() => {
        if (next.refreshAt === Infinity) next.refreshAt = Date.now() + 5000
      })
    }
    const names = entry.names
    return DEFAULT_HARNESS_CHOICES.flatMap(kind => [kind, ...names.filter(spec => splitHarnessSpec(spec).kind === kind)])
  }

  function effectiveDefaultMachineScope() {
    const m = serverConfig.defaultMachine || ''
    return m && m !== 'gcp' && m !== 'boat' && m !== 'instabox' ? m : ''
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
  const closingPanes = new Map<string, {phase: keyof typeof sessionClose.success; until: number}>()

  function advanceClose(pane: string, event: keyof typeof sessionClose) {
    const entry = closingPanes.get(pane)
    if (!entry) return
    const phase = sessionClose[event][entry.phase]
    if (!phase) closingPanes.delete(pane)
    else {
      if (phase === 'confirmed' && entry.phase === 'pending') entry.until = performance.now() + 15_000
      entry.phase = phase
    }
  }

  const seen = new Set()
  const fresh = (k) => (seen.has(k) ? '' : (seen.add(k), ' new'))
  const leaf = (p) => {
    const raw = pathOnMachine(p)
    return raw.split('/').filter(Boolean).pop() || raw || String(p || '')
  }
  const word = {working: 'Working', blocked: 'Needs you', done: 'Done', idle: 'Idle'}
  const norm = (s) => (word[s] ? s : 'idle')
  const asks = (i) => i.kind === 'ask' || (i.options && i.options.length > 0)
  const displayStatus = (a) =>
    state?.inbox.some((i) => i.kind === 'ask' && i.pane === a.pane) ? 'blocked' : norm(a.status)
  const ago = (ms) => {
    const s = Math.max(0, Math.round(((state?.now ?? Date.now()) - ms) / 1000))
    return s < 10
      ? 'now'
      : s < 60
        ? s + 's'
        : s < 3600
          ? Math.floor(s / 60) + 'm'
          : s < 86400
            ? Math.floor(s / 3600) + 'h'
            : Math.floor(s / 86400) + 'd'
  }
  const sentDateTimeFmt = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  const fullDateTimeFmt = new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  const sentDateTime = (ms: number) => {
    const d = new Date(ms)
    const nowDate = new Date(state?.now ?? Date.now())
    return (d.getFullYear() === nowDate.getFullYear() ? sentDateTimeFmt : fullDateTimeFmt).format(d)
  }
  const fullDateTime = (ms: number) => fullDateTimeFmt.format(new Date(ms))
  const postTimeLabel = (ms: number) => {
    const rel = ago(ms)
    return Number.isFinite(ms) && ms > 0 ? `${rel} · ${sentDateTime(ms)}` : rel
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
        if ('animationName' in animation && animation.animationName === 'spin' && animation.startTime !== 0)
          animation.startTime = 0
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
      if (!m || m === '.' || m === 'this-mac' || m === 'local' || m === 'gcp' || m === 'boat' || m === 'instabox') return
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
    const w = String(word || '')
      .trim()
      .toLowerCase()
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
    const stripBox = (l) =>
      l
        .trim()
        .replace(/^[│┃║]\s*/, '')
        .replace(/\s*[│┃║]$/, '')
        .trim()
    for (let i = cleanLines.length - 1; i >= 0; i--) {
      const ft = stripBox(cleanLines[i]).toLowerCase()
      if (!ft.includes('ctrl+k') || !ft.includes('alt+j')) continue
      let topBordered = -1
      let hitTopOrRule = false
      for (let j = i - 1; j >= Math.max(0, i - 48); j--) {
        const rawT = cleanLines[j].trim()
        if (/^[─━═-]{12,}$/.test(rawT)) {
          if (j <= 2) hitTopOrRule = true
          break
        }
        if (/^[│┃║]/.test(rawT)) topBordered = j
        const ht = stripBox(cleanLines[j])
        if (/\b(?:needs approval for|has a question)\b/i.test(ht)) {
          const inner = []
          for (let k = j + 1; k < i; k++) {
            const bt = stripBox(cleanLines[k])
            if (!bt || /^[─━═—\-_╌┄]+$/.test(bt)) continue
            inner.push(bt.replace(/^[⏺●•]\s+/, ''))
          }
          const detail = inner
            .join(' ')
            .replace(/^(?:Bash|Command|Run)\(([\s\S]*)\)$/i, '$1')
            .trim()
          return detail ? `${ht} — ${detail}` : ht
        }
        if (j === 0) hitTopOrRule = true
      }
      const footerBordered = /^[│┃║]/.test(cleanLines[i].trim())
      const below = cleanLines.slice(i + 1).join('\n').toLowerCase()
      if (
        footerBordered &&
        hitTopOrRule &&
        topBordered >= 0 &&
        (below.includes('alt+[ agents') || below.includes('needs you') || below.includes('blocked · '))
      ) {
        const inner = []
        for (let k = topBordered; k < i; k++) {
          const bt = stripBox(cleanLines[k])
          if (!bt || /^[─━═—\-_╌┄]+$/.test(bt)) continue
          inner.push(bt.replace(/^[⏺●•]\s+/, ''))
        }
        const label = ft.includes('ctrl+k approve') ? 'Subagent needs approval' : 'Subagent has a question'
        const detail = inner.join(' ').trim()
        return detail ? `${label} — ${detail}` : label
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
    // A host can resize the WebView before its visual viewport catches up.
    // Keep the layout height independent of keyboard and fullscreen snapshots.
    if (host === 'feed' && window.innerHeight > 0) {
      document.documentElement.style.setProperty('--feed-height', window.innerHeight + 'px')
    }
    const h = Math.round(window.visualViewport?.height || window.innerHeight)
    document.documentElement.style.setProperty('--vvh', h + 'px')
    if (openPane) {
      window.scrollTo(0, 0)
      termCtrl?.refit()
    }
  }
  window.visualViewport?.addEventListener('resize', syncViewport)
  window.addEventListener('resize', syncViewport)
  window.addEventListener('pageshow', syncViewport)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncViewport() })
  syncViewport()

  // ---------- Toasts ----------
  let toastTimer = null
  function toast(text, opts: {bad?: boolean; sticky?: boolean; pane?: string} = {}) {
    clearTimeout(toastTimer)
    ui.toast(text ? {text, bad: opts.bad, pane: opts.pane} : null)
    if (text && !opts.sticky) toastTimer = setTimeout(() => toast(''), 5200)
  }

  let termToastTimer = null
  function showTermToast(text, opts: {bad?: boolean} = {}) {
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

  // A launch refresh can finish after a newer WebSocket snapshot.
  let stateRevision = 0
  // Keep startup gaps local to the list. Terminal actions and inbox items
  // always use the latest server snapshot.
  const newRows = new Map<string, {agent: any; index: number}>()

  function trackNewRows(agents) {
    if (!state || !Array.isArray(agents)) return
    const prior = new Set(state.agents.map((a) => a.pane))
    agents.forEach((agent, index) => {
      const row = newRows.get(agent.pane)
      if (row) {
        row.agent = agent
        row.index = index
      } else if (!prior.has(agent.pane) && !closingPanes.has(agent.pane)) {
        const entry = {agent, index}
        newRows.set(agent.pane, entry)
        setTimeout(() => {
          if (newRows.get(agent.pane) !== entry) return
          newRows.delete(agent.pane)
          if (activeTab === 'agents' && !state?.agents.some((a) => a.pane === agent.pane)) render()
        }, 2000)
      }
    })
  }

  function applyIncomingState(next: import("../src/contracts.generated").StateInfo) {
    // A stale push can follow even a snapshot that omitted the pane.
    if (closingPanes.size && Array.isArray(next?.agents)) {
      const present = new Set(next.agents.map((a) => a.pane))
      const now = performance.now()
      for (const [pane, entry] of closingPanes) {
        advanceClose(pane, now >= entry.until ? 'expired' : present.has(pane) ? 'present' : 'absent')
      }
    }
    trackNewRows(next?.agents)
    return hideClosing(next)
  }

  function hideClosing(next) {
    if (!next || typeof next !== 'object') return next
    if (closingPanes.size === 0) return next
    return {
      ...next,
      pending: Array.isArray(next.pending) ? next.pending.filter((p) => !closingPanes.has(p.action?.pane)) : next.pending,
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
    newRows.delete(pane)
    closingPanes.set(pane, {phase: 'pending', until: Infinity})
    state = hideClosing(state)
    if (openPane === pane) closeSession()
    render()
    let res
    try {
      res = await api('/api/close', {pane})
    } catch {
      res = {ok: false}
    }
    const closed = res.ok || /not_found|no terminal|not found/i.test(res.error || '')
    advanceClose(pane, closed ? 'success' : 'failure')
    if (closed) toast('Session closed')
    else toast(res.error || 'Could not close session', {bad: true})
    // Reconcile failures from current data. Replaying saved arrays would undo
    // concurrent closes and discard unrelated arrivals.
    void refreshState()
  }

  // ---------- Live State WebSocket & Polling ----------
  function connectStateWs() {
    if (!authed || window.reflexPageVisible === false) return
    clearTimeout(stateWsRetry)
    if (stateWs && (stateWs.readyState === WebSocket.OPEN || stateWs.readyState === WebSocket.CONNECTING)) return
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const q = token ? `?t=${encodeURIComponent(token)}` : ''
    const ws = new WebSocket(`${proto}//${location.host}/ws/state${q}`)
    stateWs = ws
    ws.addEventListener('open', () => {
      stateReceived = Date.now()
    })
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return
      try {
        const msg = JSON.parse(ev.data)
        if (msg.type === 'pong') return
        if (ws === stateWs && Array.isArray(msg.agents)) {
          if (msg.version != null && msg.version !== 1) { ws.close(); return }
          stateReceived = Date.now()
          stateRevision++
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
    const revision = ++stateRevision
    try {
      const next = await api('/api/state')
      if (revision !== stateRevision) return
      authed = true
      state = applyIncomingState(next)
      if (pendingDesktopOpen) openDesktopDeepLinkInternal(pendingDesktopOpen, true)
      offline = false
      const nextRev = next?.feed && typeof next.feed.rev === 'number' ? next.feed.rev : -1
      if (nextRev >= 0 && nextRev !== lastFeedRev) {
        lastFeedRev = nextRev
        void refreshFeed(true)
      }
    } catch (e) {
      if (revision !== stateRevision) return
      if (e.message === 'token') {
        authed = false
        token = ''
        if (!embedded) store.set('reflex.token', '')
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
          newKeyword: typeof res.newKeyword === 'string' ? res.newKeyword.trim().toLowerCase() : '',
          canCreateFolder: res.canCreateFolder === true, newFolderParent: res.newFolderParent || '',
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
        if (!selectedHarnessManual || !harnessChoicesOn(selectedNewMachine).includes(selectedHarness)) {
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
          activeEl &&
          (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA') &&
          activeEl.closest?.('#newSheet')
        if (!$('newSheet').hidden && !typingInNewSheet) renderNewSheet()
      }
    } catch {}
  }

  function ensureFreshConfigForMachines() {
    if (Date.now() - lastConfigRefreshAt > 10_000) {
      void refreshConfig()
    }
  }

  // ---------- Feed API ----------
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

  let feedRequest = 0
  async function refreshFeed(quiet = false) {
    if ((embedded && (host !== 'feed' || activeTab !== 'feed')) || !authed) return
    const request = ++feedRequest
    if (!quiet) {
      feedLoading = true
      if (activeTab === 'feed') render()
    }
    try {
      const res = await api('/api/feed?scope=timeline&limit=160')
      if (request !== feedRequest) return
      if (res?.ok && Array.isArray(res.posts)) {
        if (!openingFeed && res.overflow && feedData) {
          const loaded = new Map(feedData.posts.map(p => [p.id, p]))
          for (const id of res.overflow) if (loaded.has(id)) res.posts.push(loaded.get(id))
        }
        // A cached card may already have focus while the opening request is in flight.
        feedData = res
        if (typeof res.rev === 'number') lastFeedRev = res.rev
      }
    } catch {}
    if (request !== feedRequest) return
    feedLoading = false
    openingFeed = false
    syncNavChrome()
    if (activeTab === 'feed') render()
  }

  function needsFeedAnswer(post) {
    return post.needsAnswer === true
  }

  function findFeedPostById(postId) {
    return feedData?.posts.find(p => p.id === postId) ?? null
  }

  function feedDraftKey(postId, slideIdx = 0) {
    return `${postId}::${slideIdx}`
  }

  function activeFeedReel() {
    return $('shell')?.querySelector?.<HTMLElement>(`.reel[data-reel-id="${CSS.escape(feedActiveReelId)}"]`)
  }

  function activePlayer(reel = activeFeedReel()) {
    if (!reel || reel.dataset.reelId !== feedActiveReelId) return
    const idx = feedCarouselIdx.get(reel.dataset.postId) || 0
    return reel.querySelectorAll?.<HTMLElement>('.feed-slide')?.[idx]?.querySelector?.<HTMLMediaElement>('video, audio')
  }

  function pauseForComment(media: HTMLMediaElement) {
    media._userPaused = true
    media.pause()
  }

  function updateCommentTime(id: string, media: HTMLMediaElement, event: 'focus' | 'scrub', seconds: number) {
    if (id !== feedActiveReelId || !Number.isFinite(seconds)) return
    const key = feedDraftKey(id, feedCarouselIdx.get(id) || 0)
    const next = draftEvent(key, event, Math.max(0, Math.round(seconds * 1000)))
    if (next.pause && (!media.paused || !media._userPaused)) pauseForComment(media)
    if (next.seek) media.currentTime = next.ms / 1000
    if (!next.pinned) return
    if (host === 'feed' && event === 'scrub') saveFeedPosition()
    for (const stamp of media.closest('.reel')?.querySelectorAll<HTMLElement>('[data-draft-time]') || []) {
      stamp.textContent = fmtMediaTime(next.ms / 1000)
      stamp.hidden = false
    }
  }

  function beginComment(id: string) {
    const media = activePlayer()
    if (media) updateCommentTime(id, media, 'focus', media.currentTime)
  }

  async function attachImagesToFeedReply(postId: string, files: ArrayLike<File>) {
    const imgs = Array.from(files || []).filter((f) => f && (!f.type || f.type.startsWith('image/')))
    if (!postId || !imgs.length) return
    beginComment(postId)
    const slideIdx = feedCarouselIdx.get(postId) || 0
    const key = feedDraftKey(postId, slideIdx)
    const cur = Array.isArray(feedAttachments[key]) ? feedAttachments[key] : []
    toast(imgs.length === 1 ? 'Uploading image…' : `Uploading ${imgs.length} images…`, {sticky: true})
    const uploads = await Promise.allSettled(
      imgs.slice(0, Math.max(0, 8 - cur.length)).map((file) => uploadImageFile(file)),
    )
    let added = 0
    for (const [index, result] of uploads.entries()) {
      if (result.status === 'rejected') {
        toast(result.reason?.message || 'Image upload failed', {bad: true})
      } else if (result.value && cur.length < 8) {
        const path = result.value
        cur.push({path, url: feedMediaUrl({path}, ''), name: imgs[index].name || leaf(path)})
        added++
      }
    }
    if (added > 0) {
      feedAttachments[key] = cur
      if (host === 'feed') saveFeedPosition()
      toast(added === 1 ? `Attached ${cur[cur.length - 1].name}` : `Attached ${added} images`)
      render(true)
    }
  }

  const RESUMABLE_FEED_HARNESSES = new Set(harnessCapabilities.feedResume)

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
    const targetMachine =
      post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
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
    const kind = String(post.authorKind || '')
      .trim()
      .toLowerCase()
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

  async function replyToFeedPost(postId, text, choiceKey = '') {
    const body = String(text || '').trim()
    const post = findFeedPostById(postId)
    const visuals = Array.isArray(post?.media) ? post.media.filter(isRichMedia) : []
    const slideIdx = Math.min(Math.max(0, feedCarouselIdx.get(postId) || 0), Math.max(0, visuals.length - 1))
    const dKey = feedDraftKey(postId, slideIdx)
    const attached = !choiceKey && Array.isArray(feedAttachments[dKey]) ? feedAttachments[dKey] : []
    const imagePaths = attached.map((a) => a.path)
    if (!post || (!body && !imagePaths.length) || feedSending.has(postId)) return
    if (choiceKey && (post.status !== 'open' || !post.options?.some(o => o.key === choiceKey))) return
    const activeSlide = !choiceKey && visuals.length > 0 ? visuals[slideIdx] : null
    const mediaPath = activeSlide?.path
    const mediaDisplayPath = activeSlide && (activeSlide.displayPath || leaf(activeSlide.path))
    const mediaIndex = activeSlide ? slideIdx + 1 : undefined
    const mediaCount = activeSlide ? visuals.length : undefined
    const shouldResolve = Boolean(choiceKey) || (needsFeedAnswer(post) && !post.options?.length &&
      !visuals.length && !feedRepliesOpen.has(postId))

    feedSending.add(postId)
    render(true)
    try {
      const res = await api('/api/feed/reply', {
        id: postId,
        body,
        choiceKey: choiceKey || undefined,
        images: imagePaths.length > 0 ? imagePaths : undefined,
        mediaPath: mediaPath || undefined,
        mediaDisplayPath: mediaDisplayPath || undefined,
        mediaTimeMs: activeSlide && ['video', 'audio'].includes(activeSlide.kind) ? draftTimes.get(dKey)?.ms : undefined,
        mediaIndex: mediaIndex || undefined,
        mediaCount: mediaCount || undefined,
        author: 'user',
        resolve: shouldResolve,
      })
      const current = findFeedPostById(postId)
      if (res?.ok && current && res.post?.id === postId && (current.updatedAt ?? 0) <= res.post.updatedAt) {
        Object.assign(current, res.post)
      }
      if (!choiceKey) draftEvent(dKey, res?.ok ? 'sent' : 'failed')
      if (res?.ok && !choiceKey) {
        delete feedDrafts[dKey]
        delete feedDrafts[postId]
        delete feedAttachments[dKey]
        if (host === 'feed') saveFeedPosition()
      }
      if (!res?.ok) {
        toast(res?.error || 'Could not send reply', {bad: true})
      } else if (shouldResolve) {
        if (res.resumed) {
          void refreshState()
          toast('Resumed session & sent reply', res.pane ? {pane: res.pane} : {})
        } else {
          toast(res.delivered ? 'Reply sent to agent' : 'Reply saved')
        }
      } else {
        const slideLbl = mediaDisplayPath
          ? `${mediaCount && mediaCount > 1 && mediaIndex ? `${mediaIndex}/${mediaCount} · ` : ''}${leaf(mediaDisplayPath)}`
          : ''
        const imgNote =
          imagePaths.length > 0 ? ` (+${imagePaths.length} ${imagePaths.length === 1 ? 'image' : 'images'})` : ''
        if (res.resumed) {
          void refreshState()
          toast(
            slideLbl ? `Resumed & sent on ${slideLbl}${imgNote}` : `Resumed session & sent reply${imgNote}`,
            res.pane ? {pane: res.pane} : {},
          )
        } else {
          toast(
            slideLbl
              ? `Sent on ${slideLbl}${imgNote}`
              : res.delivered
                ? `Reply sent to agent${imgNote}`
                : `Reply saved${imgNote}`,
          )
        }
      }
      await refreshFeed(true)
    } catch {
      toast('Could not send reply', {bad: true})
    } finally {
      feedSending.delete(postId)
      render(true)
    }
  }

  async function markFeedRead(id, replyIds) {
    try {
      await api('/api/feed/read', {id, replyIds})
    } catch {
      readKey = ''
    }
    await refreshFeed(true)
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
    img.style.transform =
      lbZoom.scale <= 1.005
        ? ''
        : `translate3d(${lbZoom.tx.toFixed(1)}px, ${lbZoom.ty.toFixed(1)}px, 0) scale(${lbZoom.scale.toFixed(4)})`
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
    if ((e.target as HTMLInputElement)?.closest?.('#mediaLightboxClose')) return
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

  function showDialog(dialog) {
    dialog.hidden = false
    if (!dialog.open) dialog.showModal?.()
  }

  function hideDialog(dialog) {
    dialog.close?.()
    dialog.hidden = true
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
    showDialog(lb)
    if (activeTab === 'feed') syncNavHistory()
  }

  function closeMediaLightbox(opts: {fromPop?: boolean} = {}) {
    const lb = $('mediaLightbox')
    const img = $('mediaLightboxImg')
    if (!lb) return
    resetLightboxZoom(false)
    hideDialog(lb)
    if (img) img.removeAttribute?.('src')
    if (!opts.fromPop && activeTab === 'feed') syncNavHistory()
  }

  let docReaderSeq = 0
  let docReaderRawText = ''
  let docReaderCloseTimer = null

  function isReadableDocPath(rawPath) {
    const clean = String(rawPath || '')
      .split('?')[0]
      .split('#')[0]
    return /\.(?:md|markdown|mdx|txt|tsv|csv|json|yaml|yml|log)$/i.test(clean)
  }

  function isMarkdownDocPath(rawPath) {
    const clean = String(rawPath || '')
      .split('?')[0]
      .split('#')[0]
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
    showDialog(modal)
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

  function closeDocReader(opts: {fromPop?: boolean} = {}) {
    const modal = $('docReader')
    if (!modal || (!docReaderOpen && modal.hidden)) return
    docReaderOpen = false
    docReaderSeq++
    modal.classList?.remove('open')
    if (docReaderCloseTimer) clearTimeout(docReaderCloseTimer)
    docReaderCloseTimer = setTimeout(() => {
      hideDialog(modal)
      docReaderCloseTimer = null
    }, 280)
    if (!opts.fromPop && activeTab === 'feed') syncNavHistory()
  }

  // ---------- Desktops (Voxl) API ----------
  let desktopRequest = 0
  async function refreshDesktops(quiet = false) {
    if (!authed) return
    const request = ++desktopRequest
    if (!quiet) {
      desktopsLoading = true
      if (activeTab === 'desktops') render()
    }
    try {
      const [res, sRes] = await Promise.all([api('/api/desktops'), api('/api/desktops/settings').catch(() => null)])
      if (request !== desktopRequest) return
      if (sRes && sRes.ok && sRes.settings) {
        desktopSettings = sRes.settings
        desktopSettingsArgs = Array.isArray(sRes.args) ? sRes.args : []
      }
      if (res.ok && Array.isArray(res.desktops)) {
        desktops = res.desktops
        desktopsLoaded = true
        for (const d of desktops) {
          if (d.phase === 'running') {
            api(`/api/desktops/stats?machine=${encodeURIComponent(d.id)}`)
              .then((st) => {
                if (request === desktopRequest && st.ok && st.stats) {
                  desktopStats[d.id] = st.stats
                  if (activeTab === 'desktops') render()
                }
              })
              .catch(() => {})
          }
        }
      }
    } catch {}
    if (request !== desktopRequest) return
    desktopsLoading = false
    renderAskControls()
    if (askPickerMode === 'machine' || (askAcTrigger && askAcTrigger.type === 'machine')) renderAskAutocomplete()
    if (activeTab === 'desktops') render()
    if (desktopsLoaded && authed && pendingDesktopOpen) {
      const nextPending = pendingDesktopOpen
      pendingDesktopOpen = ''
      openDesktopDeepLinkInternal(nextPending, true)
    }
  }

  function openDesktopTab(tabWin, url) {
    if (tabWin && !tabWin.closed) {
      tabWin.location.href = url
      return
    }
    const opened = window.open(url, '_blank')
    if (!opened) location.href = url
  }

  async function startDesktop(machine, {readOnly = false, takeover = ''} = {}) {
    // Pre-open the tab synchronously inside the click gesture so Safari /
    // Chromium never block a direct cross-host URL as a popup after await.
    if (host && (startingMachines.size || streamFrame)) return
    const tabWin = host ? null : window.open('about:blank', '_blank')
    startingMachines.add(machine)
    render()
    try {
      if (takeover) {
        const result = await api('/api/desktops/control', {machine, id: takeover, action: 'pause'})
        if (!result.ok) throw new Error(result.error || 'Could not pause automation')
      }
      // Direct-first for remote launches: hit the remote Mac's own Tailscale
      // HTTPS Reflex endpoint directly (zero SSH tunnel, survives this hub
      // Mac sleeping) whenever it's running Reflex over Tailscale.
      if (!host && !readOnly && machine !== 'this-mac') {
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
      const path = `/desktop/${encodeURIComponent(id)}/`
      if (host === 'desktops') openStream(path, id)
      else openDesktopTab(tabWin, path)
    } catch (err) {
      if (tabWin && !tabWin.closed) tabWin.close()
      startingMachines.delete(machine)
      render()
      toast('Could not start stream: ' + (err.message || err), {bad: true})
    } finally {
      if (startingMachines.size === 0 && queuedDesktopOpen) {
        const nextQueued = queuedDesktopOpen
        queuedDesktopOpen = ''
        openDesktopDeepLinkInternal(nextQueued, true)
      }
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
    if (terminalOnly) {
      setThemeColor()
      return
    }
    const inFeed = Boolean(authed && activeTab === 'feed' && (!openPane || host === 'feed'))
    $('dock').hidden = embedded || !authed || activeTab !== 'agents' || !!openPane
    $('shell').classList.toggle('no-dock', !authed || activeTab !== 'agents')
    document.documentElement.classList.toggle('feed-snap', inFeed)
    document.documentElement.classList.toggle('feed-mode', inFeed)
    setThemeColor()
    const qsCount = state ? state.inbox.filter(asks).length : 0
    ui.navigation({active: activeTab, hidden: embedded || !authed || inFeed, questions: qsCount, feed: feedOpenCount() + qsCount})
  }

  function syncScrollFades(el) {
    if (!el) return
    const max = Math.max(0, (el.scrollWidth || 0) - (el.clientWidth || 0))
    const left = el.scrollLeft || 0
    const showLeft = max > 2 && left > 2
    const showRight = max > 2 && left < max - 2
    el.classList.toggle('fade-left', showLeft)
    el.classList.toggle('fade-right', showRight)
    const wrap = el.parentElement
    if (wrap?.matches('.filters-wrap, .agent-line')) {
      wrap.classList.toggle('fade-left', showLeft)
      wrap.classList.toggle('fade-right', showRight)
    }
  }

  document.addEventListener('scroll', (event) => {
    if (event.target instanceof HTMLElement && event.target.matches('.agent-line > span, .sheet .filters')) {
      syncScrollFades(event.target)
    }
  }, true)

  function syncSheetPills() {
    document.querySelectorAll<HTMLElement>('.sheet .filters').forEach((row) => {
      if (!row.parentElement?.classList.contains('filters-wrap')) {
        const wrap = document.createElement('div')
        wrap.className = 'filters-wrap'
        row.replaceWith(wrap)
        wrap.appendChild(row)
      }
      syncScrollFades(row)
    })
  }
  window.addEventListener('resize', syncSheetPills)

  function syncAgentLines() {
    $('shell')?.querySelectorAll('.agent-line > span').forEach(syncScrollFades)
  }

  function bindFilterStrip(el) {
    if (!el || el._boundFilters) return
    el._boundFilters = true
    el.addEventListener(
      'scroll',
      () => {
        filtersScrollLeft = el.scrollLeft || 0
        syncScrollFades(el)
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
      if (activeTab === 'agents') render()
    }
    el.addEventListener('touchend', finishTouch, {passive: true})
    el.addEventListener('touchcancel', finishTouch, {passive: true})
  }

  function renderAgentsParts() {
    const s = {...state, agents: [...state.agents]}
    for (const {agent, index} of newRows.values()) {
      if (!s.agents.some((a) => a.pane === agent.pane)) s.agents.splice(index, 0, agent)
    }
    const qs = s.inbox.filter(asks)
    const ups = s.inbox.filter((i) => !asks(i))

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
              <div class="who"><b>${linkText(esc(i.title || i.agent))}</b><span>${esc(i.agent)}</span></div>
              ${i.pane ? `<button type="button" class="open" data-open="${esc(i.pane)}">Open</button>` : ''}
              <button type="button" class="x" data-dismiss="${i.id}" aria-label="Dismiss">${xIcon}</button>
            </div>
            ${g ? `<div class="gist">${linkText(esc(g))}</div>` : ''}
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
    const model = ui.agentModel(s.agents.map(a => {
      const machine = machineOf(a)
      const profile = a.profile || String(a.kind || '').match(/\[([^\]]+)\]/)?.[1] || ''
      return {
        ...a, machine, harness: baseHarness(a.kind), status: displayStatus(a), label: '',
        search: [a.title, a.kind, profile, a.cwd, machine, machine && '@' + machine].join(' '),
      }
    }), {query: searchQuery, harness: filterHarness, machine: filterMachine, status: filterStatus})
    const {machines, harnesses, active: hasActiveFilter} = model
    filterHarness = model.harness
    filterMachine = model.machine
    const showSearch = s.agents.length > 0
    const showFilters = showSearch && (harnesses.length > 1 || machines.length > 0 || s.agents.length > 2)
    const filters: Filter[] = []
    const logo = (k: string) => (KNOWN_LOGOS.has(k) ? '/logos/' + (LOGO_FILES[k] || k) + '.png' : '')
    if (harnesses.length > 1) {
      filters.push({kind: 'fharness', value: 'all', label: 'All', active: filterHarness === 'all'})
      for (const h of harnesses) {
        const k = baseHarness(h)
        filters.push({
          kind: 'fharness',
          value: h,
          label: h,
          active: filterHarness === h,
          logo: logo(k),
          mono: MONO_LOGOS.has(k),
        })
      }
    }
    if (machines.length) {
      for (const value of ['all', 'local', ...machines])
        filters.push({
          kind: 'fmachine',
          value,
          label: value === 'all' ? 'All Macs' : value === 'local' ? 'This Mac' : value,
          active: filterMachine === value,
        })
    }
    if (s.agents.length > 2)
      for (const value of ['working', 'blocked', 'done'])
        filters.push({kind: 'fstatus', value, label: word[value], active: filterStatus === value})
    if (!filtersTouching) visibleFilters = filters

    const rows = model.rows.map(({agent: a, depth}) => {
      const harness = a.harness || a.kind
      const status = a.status
      return {
        pane: a.pane,
        harness,
        status,
        logo: logo(harness),
        mono: MONO_LOGOS.has(harness),
        machine: machineOf(a),
        depth,
        armed: armedClosePane === a.pane,
        title: a.title || `${harness} · ${leaf(a.cwd)}`,
        fresh: fresh('a' + a.pane),
        label: `${harness} · ${leaf(a.cwd)} · ${word[status]}`,
      }
    })
    let bodyHtml = ''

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
            <div class="text"><div class="t1">${esc(i.agent)}</div><div class="t2">${linkText(esc(i.title))}</div>${g ? `<div class="gist">${linkText(esc(g))}</div>` : ''}</div>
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
      needsHtml,
      showSearch,
      showFilters,
      filters: visibleFilters,
      countText: hasActiveFilter ? `${rows.length}/${s.agents.length}` : '',
      bodyHtml,
      rows,
    }
  }

  function showAgents() {
    const parts = state ? renderAgentsParts() : null
    ui.page({
      kind: 'agents',
      parts,
      query: searchQuery,
      offline,
      settings: settingsSnapshot(),
      mounted() {
        if (!parts) return
        syncSpinners()
        syncAgentLines()
        const strip = $('shell').querySelector<HTMLElement>('#agentFilters')
        if (!strip || !parts.showFilters) return
        bindFilterStrip(strip)
        if (!filtersTouching) strip.scrollLeft = filtersScrollLeft
        syncScrollFades(strip)
      },
    })
  }

  function showDesktops() {
    const isSecure =
      location.protocol === 'https:' ||
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1' ||
      location.hostname === '[::1]'
    const machines = desktops.map((d) => {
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

      return {...d, starting, live, dotClass, statusLine}
    })
    ui.page({
      kind: 'desktops',
      embedded: host === 'desktops',
      sharePhone: host === 'desktops' && /ReflexAndroid/.test(navigator.userAgent),
      settings: settingsSnapshot(),
      machines,
      isSecure,
      loading: desktopsLoading,
      quality: desktopSettings,
      advanced: desktopAdvOpen,
      args: desktopSettingsArgs,
    })
  }

  function updatePreferences() {
    if (!$('kbdSheet').hidden) renderKbdSheet()
    render()
  }

  const preferenceActions = {
    font(delta) {
      fontSize = Math.max(9, Math.min(22, fontSize + delta))
      store.set('reflex.fs', String(fontSize))
      termCtrl?.setFontSize(fontSize)
      $('sFontLabel').textContent = String(fontSize)
      updatePreferences()
    },
    scale(size) {
      kbdScale = size
      store.set('reflex.kbdScale', size)
      oskCtrl?.setScale(size)
      setTimeout(() => termCtrl?.refit(), 60)
      updatePreferences()
    },
    toggle(key) {
      const enabled = !keyboardPreferences()[key]
      switch (key) {
        case 'preview':
          kbdPreview = enabled
          break
        case 'haptics':
          kbdHaptics = enabled
          break
        case 'repeat':
          kbdRepeat = enabled
          break
        case 'dynamicZones':
          kbdDynamicZones = enabled
          break
        case 'echo':
          optimisticEcho = enabled
          termCtrl?.setOptimisticEcho(enabled)
          break
        default:
          return
      }
      store.set('reflex.' + key, enabled ? '1' : '0')
      updatePreferences()
    },
    fit() {
      scaleObserver = !scaleObserver
      store.set('reflex.scaleObs', scaleObserver ? '1' : '0')
      termCtrl?.setScaleObserver(scaleObserver)
      render()
    },
  }

  const androidShell = /ReflexAndroid/.test(navigator.userAgent)
  let alertsEnabled = store.get('reflex.alerts', '') === 'on'
  let changingAlerts = false
  navigator.serviceWorker?.addEventListener('message', event => {
    if (authed && event.data === 'reflex-open-feed') {
      if (openPane) closeSession()
      switchTab('feed')
    }
  })

  async function setAlerts(enable: boolean, restore = false) {
    if (changingAlerts || androidShell) return
    if (!navigator.serviceWorker || !window.PushManager || !window.Notification) {
      if (!restore) toast('Open Reflex over HTTPS in a browser with Web Push support.', {bad: true})
      return
    }
    changingAlerts = true
    try {
      if (restore && Notification.permission !== 'granted') {
        alertsEnabled = false
        store.set('reflex.alerts', '')
        return
      }
      if (enable && Notification.permission !== 'granted' &&
          await Notification.requestPermission() !== 'granted') {
        toast('Allow notifications in your browser settings.', {bad: true})
        return
      }
      if (enable) await navigator.serviceWorker.register('/alerts.js')
      const registration = enable ? await navigator.serviceWorker.ready : await navigator.serviceWorker.getRegistration()
      let sub = await registration?.pushManager.getSubscription()
      if (enable) {
        const {publicKey} = await api('/api/alerts')
        if (!publicKey || !registration) throw new Error('Push unavailable')
        if (sub && sub.options.applicationServerKey) {
          const current = btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey)))
            .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
          if (current !== publicKey) {
            await sub.unsubscribe()
            sub = null
          }
        }
        sub ??= await registration.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: publicKey})
        if (!authed) {
          await sub.unsubscribe()
          return
        }
        const result = await api('/api/alerts', {endpoint: sub.endpoint, ...sub.toJSON().keys})
        if (!result.ok) throw new Error('Subscription refused')
      } else if (sub) {
        await sub.unsubscribe()
        void api('/api/alerts', {action: 'remove', endpoint: sub.endpoint}).catch(() => {})
      }
      alertsEnabled = enable
      store.set('reflex.alerts', enable ? 'on' : '')
    } catch {
      if (!restore) toast('Could not change notifications. Check your connection and browser permissions.', {bad: true})
    } finally {
      changingAlerts = false
      if (authed && activeTab === 'settings') render()
    }
  }

  const settingsActions = {
    notifications() {
      void setAlerts(!alertsEnabled)
    },
    images() {
      store.set('reflex.askImages', useAskImages() ? '0' : '1')
      clearAskCandidates()
      scheduleAskCandidates()
      render()
    },
    appearance(value) {
      appearance = value
      store.set('reflex.appearance', value)
      applyAppearance()
    },
    theme(name) {
      themeName = name
      store.set('reflex.term', name)
      applyTheme()
      render()
    },
    stream() {
      streamMode = {auto: 'single', single: 'bytes', bytes: 'raw', raw: 'auto'}[streamMode]
      store.set('reflex.stream', streamMode)
      render()
    },
    async signOut() {
      ui.stopAndroidAlerts?.()
      if (alertsEnabled) await setAlerts(false)
      token = ''
      authed = false
      store.set('reflex.token', '')
      stateWs?.close()
      render()
    },
  }

  function keyboardPreferences() {
    return {
      actions: preferenceActions,
      scale: kbdScale,
      fontSize,
      preview: kbdPreview,
      haptics: kbdHaptics,
      repeat: kbdRepeat,
      dynamicZones: kbdDynamicZones,
      echo: optimisticEcho,
    }
  }

  async function loadProfiles() {
    const result = await api('/api/profiles')
    if (!result.ok || !Array.isArray(result.profiles)) throw new Error('Profiles unavailable')
    return result.profiles
  }

  function settingsSnapshot() {
    const autoTheme = THEMES[isDark() ? 'Tokyo Night' : 'Tokyo Night Day']
    return {
      questions: state?.inbox.filter(asks).length || 0,
      feedCount: feedOpenCount(),
      live: desktops.some((d) => d.phase === 'running'),
      offline,
      agents: state?.agents.length,
      working: state?.agents.filter((a) => displayStatus(a) === 'working').length || 0,
      core: state?.herdr,
      ...keyboardPreferences(),
      settingsActions,
      alertButton: androidShell ? '' : alertsEnabled ? 'Turn off' : 'Turn on',
      appearance,
      themeName,
      themes: {Auto: autoTheme, ...THEMES},
      scaleObserver,
      useImages: useAskImages(),
      decisionImages: serverConfig.decisionImages,
      streamMode,
      origin: location.origin,
      connection:
        location.protocol === 'https:'
          ? 'HTTPS secure context'
          : ['127.0.0.1', 'localhost'].includes(location.hostname)
            ? 'Local secure context'
            : 'HTTP — enable Tailscale HTTPS',
    }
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
    const opening =
      first.type === 'heading' ? first.text : first.type === 'list' ? first.items[0]?.text : first.lines?.[0]
    if (!opening) return title
    if (body.trimStart().split('\n', 1)[0].trim() === title) return ''
    if (title.length === 96 && title.endsWith('…')) {
      const line = opening.replace(/\s+/g, ' ').trim()
      if (line.length > 96 && line.startsWith(title.slice(0, -1))) return ''
    }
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

  function linkText(escaped: string, stash = (html: string) => html) {
    let result = ''
    let offset = 0
    for (const {start, text, href} of webLinks(escaped, true)) {
      result += escaped.slice(offset, start)
      result += stash(`<a class="md-link" href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`)
      offset = start + text.length
    }
    return result + escaped.slice(offset)
  }

  function renderInlineMd(raw) {
    // Protect inline code spans and links before applying emphasis (never mangles snake_case).
    const tokens = []
    const stash = (html) => {
      const idx = tokens.push(html) - 1
      return `\u0000M${idx}\u0000`
    }
    let s = esc(raw)
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code class="md-code">${linkText(code)}</code>`))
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
    s = linkText(s, stash)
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
    const lines = String(raw || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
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
            items.push({
              marker: li.marker,
              indent: Math.min(3, Math.floor(Math.max(0, li.spaces - baseSpaces) / 2)),
              text: li.text,
            })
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

  function renderFeedMd(raw, feed = false) {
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
            .map(
              (it) =>
                `<li${it.indent > 0 ? ` style="margin-left:${it.indent * 12}px"` : ''}>${renderInlineMd(it.text)}</li>`,
            )
            .join('')
          return `<${tag} class="md-list">${inner}</${tag}>`
        }
        if (b.type === 'quote') {
          return `<blockquote class="md-quote">${b.lines.map(renderInlineMd).join('<br>')}</blockquote>`
        }
        if (b.type === 'code') {
          return `<pre class="md-pre"><code>${linkText(esc(b.code))}</code></pre>`
        }
        if (b.type === 'table') {
          const head = `<thead><tr>${b.headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join('')}</tr></thead>`
          const body = b.rows.length
            ? `<tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineMd(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
            : ''
          const table = `<div class="md-table-wrap"><table class="md-table">${head}${body}</table></div>`
          return feed ? `<div class="reel-table-wrap">${table}</div>` : table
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
    // Keep one line beyond the preview for overflow detection, including
    // short lines in lists, tables and fenced code.
    for (const b of blocks) {
      if (lines.length >= 5) break
      if (b.type === 'heading') lines.push(`<strong class="md-h-inline">${renderInlineMd(b.text)}</strong>`)
      else if (b.type === 'paragraph' || b.type === 'quote') {
        for (const line of b.lines.slice(0, 5)) lines.push((b.type === 'quote' ? '│ ' : '') + renderInlineMd(line))
      } else if (b.type === 'list') {
        for (const it of b.items.slice(0, 5)) lines.push(`${esc(it.marker)} ${renderInlineMd(it.text)}`)
      } else if (b.type === 'code') {
        for (const line of b.code.split('\n', 5)) lines.push(`<code class="md-code">${linkText(esc(line))}</code>`)
      } else if (b.type === 'table') {
        lines.push(`<strong>${renderInlineMd(b.headers.join(' · '))}</strong>`)
        for (const row of b.rows.slice(0, 5)) lines.push(renderInlineMd(row.join(' · ')))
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
    toTop: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h14M12 21V8m-6 6 6-6 6 6"/></svg>`,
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
      expanded: feedExpanded.has(post.id),
      sending: feedSending.has(post.id),
      visualCount: visuals.length,
      hasPlayable: visuals.some((m) => m.kind === 'video' || m.kind === 'audio'),
      files: files.map((f) => f.path),
      options: options.map((o) => [o.key, o.label]),
      attachments: (feedAttachments[feedDraftKey(post.id, feedCarouselIdx.get(post.id) || 0)] || []).map((a) => a.path),
      replies: replies.map((r) => [
        r.id || r.at,
        r.authorLabel || r.author,
        r.body || r.text,
        r.choiceKey,
        r.mediaTimeMs,
        r.mediaIndex || 0,
        r.mediaDisplayPath || '',
        (r.images || []).join(','),
      ]),
    })
  }

  function repliedSlideIndicesForPost(post, visuals) {
    const set = new Set()
    const replies = Array.isArray(post?.replies) ? post.replies : []
    const paths = new Map<string, number>()
    const displays = new Map<string, number>()
    for (let i = visuals.length - 1; i >= 0; i--) {
      const m = visuals[i]
      paths.set(m.path, i)
      if (m.displayPath) {
        paths.set(m.displayPath, i)
        displays.set(m.displayPath, i)
      }
    }
    for (const r of replies) {
      const i =
        r.mediaIndex >= 1 && r.mediaIndex <= visuals.length
          ? r.mediaIndex - 1
          : r.mediaPath
            ? paths.get(r.mediaPath)
            : displays.get(r.mediaDisplayPath)
      if (i !== undefined) set.add(i)
    }
    return set
  }

  function replyCountForSlide(post, slide, idx) {
    const replies = Array.isArray(post?.replies) ? post.replies : []
    if (!slide) return 0
    return replies.filter((r) => {
      if (r.mediaIndex && r.mediaIndex === idx + 1) return true
      if (r.mediaPath && r.mediaPath === slide.path) return true
      if (r.mediaDisplayPath && r.mediaDisplayPath === (slide.displayPath || slide.label || leaf(slide.path)))
        return true
      return false
    }).length
  }

  function formatReplyStoryRef(r) {
    const bits = []
    if (Number.isFinite(r.mediaTimeMs)) bits.push(fmtMediaTime(r.mediaTimeMs / 1000))
    if (r.mediaIndex) bits.push(r.mediaCount ? `${r.mediaIndex}/${r.mediaCount}` : `#${r.mediaIndex}`)
    if (r.mediaDisplayPath) bits.push(leaf(r.mediaDisplayPath))
    return bits.join(' · ')
  }

  function storyPlaceholderForSlide(authorName, slide, idx, total) {
    if (!slide) return `Reply to ${authorName}…`
    const name = leaf(slide.displayPath || slide.label || slide.path)
    return total > 1 ? `Reply on ${idx + 1}/${total} · ${name}…` : `Reply on ${name}…`
  }

  function mediaSnapshot(post, visuals, backdrop, selected, machine): import('../src/ReelMedia').MediaState {
    const notes = repliedSlideIndicesForPost(post, visuals)
    return {
      backdrop,
      selected,
      muted: feedMuted,
      slides: visuals.map((m, index) => {
        const src = feedMediaUrl(m, machine)
        const label = m.displayPath || m.label || leaf(m.path) || m.path
        return {
          id: JSON.stringify([src, index]),
          kind: m.kind,
          src,
          path: m.path || '',
          name: leaf(m.path) || label,
          label,
          caption: m.displayPath || m.path || label,
          noted: notes.has(index),
        }
      }),
    }
  }

  function renderReelChromeHtml(post) {
    const km = feedKindMeta(post.kind)
    const urgent =
      post.userUrgency === 'urgent' ||
      post.urgency === 'urgent' ||
      post.userTier === 'urgent' ||
      post.kind === 'blocker'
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
    const expanded = hasVisuals && feedExpanded.has(post.id)
    const repliesOpen = feedRepliesOpen.has(post.id)
    const authorName = post.authorName || post.author || 'Agent'
    const authorLogo = harnessLogoTile(post.authorKind || authorName, true)
    const mach = post.machine || (post.authorPane && post.authorPane.includes('/') ? post.authorPane.split('/')[0] : '')
    const ts = post.at || post.createdAt || post.updatedAt || Date.now()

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
    const mediaTools = []
    if (visuals.some((m) => m.kind === 'video' || m.kind === 'audio')) {
      mediaTools.push(
        `<button type="button" class="reel-mtool${feedMuted ? '' : ' active'}" data-reel-mute="${esc(post.id)}"${activePlayable ? '' : ' hidden'} title="${feedMuted ? 'Unmute (M)' : 'Mute (M)'}" aria-label="${feedMuted ? 'Unmute' : 'Mute'}">${feedMuted ? REEL_ICONS.soundOff : REEL_ICONS.soundOn}</button>`,
      )
    }
    if (visuals.some((m) => m.kind === 'image' || m.kind === 'video')) {
      mediaTools.push(
        `<button type="button" class="reel-mtool" data-reel-expand-media="${esc(post.id)}"${activeExpandable ? '' : ' hidden'} title="Fullscreen media (F)" aria-label="Fullscreen media">${REEL_ICONS.expand}</button>`,
      )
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

    const activeLabel = activeSlide
      ? activeSlide.displayPath || leaf(activeSlide.path) || activeSlide.path
      : ''
    const activeKindIcon =
      activeSlide?.kind === 'video'
        ? REEL_ICONS.film
        : activeSlide?.kind === 'audio'
          ? REEL_ICONS.audio
          : REEL_ICONS.photo
    const slideNotes = activeSlide ? replyCountForSlide(post, activeSlide, savedIdx) : 0
    const mediaChipHtml = activeSlide
      ? `<button type="button" class="reel-file-chip reel-media-chip" data-reel-expand-media="${esc(post.id)}" title="${esc(activeSlide.path || activeLabel)}">
          <span class="reel-media-ico" data-reel-mico>${activeKindIcon}</span>
          <span class="reel-media-name" data-reel-mname>${esc(activeLabel)}</span>${
            visuals.length > 1
              ? `<span class="reel-counter" data-reel-counter>${savedIdx + 1}/${visuals.length}</span>`
              : ''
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

    const answer = post.status === 'resolved' && options.length
      ? replies.slice().reverse().find(r => r.author === 'user' && r.choiceKey)
      : null
    const selected = answer && options.find(o => o.key === answer.choiceKey)
    const optsHtml =
      isOpen && options.length
        ? `<div class="reel-opts">${options
            .map(
              (o) =>
                `<button type="button" class="reel-opt" data-feed-choice="${esc(post.id)}" data-choice-key="${esc(o.key)}" data-choice-label="${esc(o.label)}"${isSending ? ' disabled' : ''}><span class="key">${esc(o.key)}</span><span>${esc(o.label)}</span></button>`,
            )
            .join('')}</div>`
        : selected
          ? `<div class="reel-opts"><div class="reel-opt" role="status" data-feed-answer>✓ You chose ${esc(selected.label)}</div></div>`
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
      ? `Add a comment on ${visuals.length > 1 ? `${savedIdx + 1}/${visuals.length} · ` : ''}${leaf(activeSlide.displayPath || activeSlide.path)}…`
      : `Add a comment for ${authorName}…`
    const ms = draftTimes.get(dKey)?.ms
    const stamp = `<span class="reel-draft-time" data-draft-time${ms == null ? ' hidden' : ''}>${ms == null ? '' : fmtMediaTime(ms / 1000)}</span>`
    const composerHtml = `<form class="reel-reply-form" data-feed-reply-form="${esc(post.id)}">
          <button type="button" class="reel-reply-attach" data-feed-attach="${esc(post.id)}" title="Attach image (or paste / drop)" aria-label="Attach image"${isSending ? ' disabled' : ''}>${REEL_ICONS.imageAdd}</button>
          <input type="file" class="reel-reply-file" data-feed-file="${esc(post.id)}" accept="image/*" multiple hidden>
          ${stamp}<input type="text" class="reel-reply-input" data-feed-draft="${esc(post.id)}" data-author-name="${esc(authorName)}" value="${esc(draftVal)}" placeholder="${esc(placeholder)}" autocomplete="off"${isSending ? ' disabled' : ''}>
          <button type="submit" class="reel-reply-send" title="${needsFeedAnswer(post) && !options.length && !hasVisuals ? 'Send answer' : 'Send comment'}" aria-label="Send reply"${isSending ? ' disabled' : ''}>${isSending ? '…' : REEL_ICONS.send}</button>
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
              <span class="reel-sheet-spacer"></span>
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
                          <span class="ig-comment-age"${r.at ? ` title="Sent ${esc(fullDateTime(r.at))}"` : ''}>${esc(postTimeLabel(r.at))}</span>
                          ${isAuthor ? '<span class="ig-comment-badge">Author</span>' : ''}
                          ${
                            refLbl
                              ? `<button type="button" class="feed-reply-ref"${Number.isFinite(r.mediaTimeMs) ? ` data-jump-ms="${r.mediaTimeMs}"` : ''}${refIdx >= 0 ? ` data-jump-slide="${refIdx}"` : ''} title="${esc(r.mediaPath || refLbl)}">${esc(refLbl)}</button>`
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
                ${stamp}<input type="text" class="reel-reply-input" data-feed-draft="${esc(post.id)}" data-author-name="${esc(authorName)}" value="${esc(draftVal)}" placeholder="${esc(sheetPlaceholder)}" autocomplete="off"${isSending ? ' disabled' : ''}>
                <button type="button" class="reel-reply-attach" data-feed-attach="${esc(post.id)}" title="Attach image (or paste / drop)" aria-label="Attach image"${isSending ? ' disabled' : ''}>${REEL_ICONS.imageAdd}</button>
                <button type="submit" class="reel-reply-send" title="Send comment" aria-label="Send comment"${isSending ? ' disabled' : ''}>${isSending ? '…' : REEL_ICONS.send}</button>
              </form>
            </div>
          </div>
        </section>
      </div>`

    const metaBits = [post.project || null, mach || null, post.userReason || null].filter(Boolean).map(esc).join(' · ')
    const displayTitle = feedDisplayTitle(post.title, bodyText, post.source)

    const title = displayTitle ? renderInlineMd(displayTitle) : ''
    const caption = hasVisuals && !expanded
      ? `<div class="reel-preview"><div class="reel-desc">${[
          title && `<strong class="reel-title">${title}</strong>`,
          bodyText && renderFeedMdCompact(bodyText),
        ].filter(Boolean).join('\n')}</div></div>`
      : `${title ? `<h3 class="reel-title">${title}</h3>` : ''}
         ${bodyText ? `<div class="reel-desc">${renderFeedMd(bodyText, true)}</div>` : ''}`

    return `<div class="reel-overlay${expanded ? ' expanded' : ''}${activePlayable ? ' has-vbar' : ''}">
        ${hasVisuals ? '<div class="reel-details">' : ''}
        <div class="reel-copy">
          <div class="reel-author-line">
            <span class="reel-handle">@${esc(authorName)}</span>
            <span class="feed-kind ${km.cls}">${esc(km.label)}</span>
            ${urgent && isOpen ? '<span class="feed-urgent-dot" title="Urgent"></span>' : ''}
            <span class="reel-age" data-ts="${ts}" title="Sent ${esc(fullDateTime(ts))}">${esc(postTimeLabel(ts))}</span>
          </div>
          ${metaBits ? `<div class="reel-submeta">${metaBits}</div>` : ''}
          ${caption}
          ${hasVisuals ? `<button type="button" class="reel-more" data-feed-expand="${esc(post.id)}" aria-expanded="${expanded}"${expanded ? '' : ' hidden'}>${expanded ? 'Show less' : 'Read more'}</button>` : ''}
          ${filesHtml}
        </div>
        ${optsHtml}
        ${hasVisuals ? '</div>' : ''}
        ${attachTrayHtml}
        <div class="reel-composer">
          <div class="reel-rail" aria-label="Post actions">${mediaCapsuleHtml}${railBtns.join('')}</div>
          ${composerHtml}
        </div>
      </div>
      ${vbarHtml}
      ${commentsSheetHtml}`
  }

  type ReelSnapshot = import('../src/Routes').ReelState
  let renderedReels = new Map<string, ReelSnapshot>()
  function postSnapshot(post, force: boolean, focused: string): ReelSnapshot {
    const km = feedKindMeta(post.kind)
    const urgent =
      post.userUrgency === 'urgent' ||
      post.urgency === 'urgent' ||
      post.userTier === 'urgent' ||
      post.kind === 'blocker'
    const media = Array.isArray(post.media) ? post.media : []
    const visuals = media.filter(isRichMedia)
    const hasVisuals = visuals.length > 0
    const savedIdx = Math.min(Math.max(0, feedCarouselIdx.get(post.id) || 0), Math.max(0, visuals.length - 1))
    const activeKind = visuals[savedIdx]?.kind || ''
    const isCinema = activeKind === 'image' || activeKind === 'video'
    const isOpen = post.status === 'open'
    const commentsOpen = feedRepliesOpen.has(post.id)
    const mediaSig = postMediaSig(post)
    const prev = renderedReels.get(post.id)
    const same = prev?.mediaSig === mediaSig
    const metaSig = postMetaSig(post)
    const preserve = same && (prev.metaSig === metaSig || (!force && focused === post.id))
    const machine = post.machine || (post.authorPane?.includes('/') ? post.authorPane.split('/')[0] : '')
    return {
      id: post.id,
      postId: post.id,
      machine,
      classes: `reel${hasVisuals ? ' has-media' : ' text-only'}${isCinema ? ' cinema' : ''}${!isCinema || splitFeed.matches ? ' adaptive' : ''}${visuals.length > 1 ? ' has-stories' : ''}${commentsOpen ? ' comments-open' : ''} kind-${km.cls}${urgent && isOpen ? ' urgent' : ''}`,
      mediaSig,
      metaSig: preserve ? prev.metaSig : metaSig,
      media: same ? prev.media : mediaSnapshot(post, visuals, km.cls, savedIdx, machine),
      chrome: preserve ? prev.chrome : renderReelChromeHtml(post),
    }
  }

  function liveSnapshot(item, s): ReelSnapshot {
    const pend = s.pending.find((p) => p.item === item.id)
    const g = item.options.length ? gist(item.body) : item.body
    const ag = s.agents.find((a) => a.pane === item.pane)
    const hLogo = ag ? harnessLogoTile(ag.kind, true) : harnessLogoTile((item.agent || '').split(' · ')[0], true)
    const cls = item.kind === 'route' ? 'handoff' : 'decision'
    const sig = JSON.stringify({id: item.id, title: item.title, body: g, pend: pend?.label || '', opts: item.options})
    return {
      id: `live_${item.id}`,
      classes: `reel text-only adaptive reel-live kind-${cls} urgent`,
      mediaSig: 'live',
      metaSig: sig,
      media: {backdrop: cls, selected: 0, muted: true, slides: []},
      chrome: `
        <div class="reel-rail" aria-label="Prompt actions">
          ${
            item.pane
              ? `<button type="button" class="reel-rbtn avatar" data-open="${esc(item.pane)}" title="Open terminal" aria-label="Open terminal">
                  <span class="reel-ricon">${hLogo}<span class="reel-open-pip">${REEL_ICONS.open}</span></span>
                  <span class="reel-rlabel">Open</span>
                </button>`
              : ''
          }
        </div>
        <div class="reel-overlay">
          <div class="reel-copy">
            <div class="reel-author-line">
              <span class="reel-handle">${esc(item.agent || 'Agent')}</span>
              <span class="feed-kind ${cls}">Needs you</span>
              <span class="feed-urgent-dot" title="Live prompt"></span>
            </div>
            ${item.title && item.title !== 'needs you' ? `<h3 class="reel-title">${linkText(esc(item.title))}</h3>` : ''}
            ${g ? `<div class="reel-desc">${linkText(esc(g))}</div>` : ''}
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
    `,
    }
  }

  function buildFeedItems() {
    const entries = (feedData?.posts ?? []).map(post => ({type: 'post' as const, id: post.id, post}))
    const posts = entries.filter(item => item.post.priority)
    return readingOrder.reconcile(entries.filter(item => !item.post.priority), posts, feedActiveReelId, feedData?.overflow)
  }

  function reviewPrompt(id: number | null) {
    reviewingPrompt = id
    render()
  }

  function syncNewPosts(stage: Element) {
    const prompt = stage?.querySelector?.<HTMLButtonElement>('[data-feed-prompts]')
    if (prompt) {
      const count = state?.inbox.filter(asks).length ?? 0
      prompt.hidden = !count
      prompt.textContent = `Needs you · ${count}`
    }
    const button = stage?.querySelector?.<HTMLButtonElement>('[data-feed-new]')
    if (!button) return
    const count = readingOrder.arrivals.size
    button.hidden = !count
    if (!count) return
    button.textContent = count === 1 ? '↑ New post' : `↑ ${count} new posts`
  }

  function renderFeedHeaderHtml(totalReels) {
    return `<div class="reel-top-left">
      <button type="button" class="reel-top-btn reel-back-btn" data-feed-back aria-label="Back" title="Back">${REEL_ICONS.chevL}</button>
      <button type="button" class="reel-new" data-feed-prompts hidden></button>
      <button type="button" class="reel-new" data-feed-new hidden></button>
    </div>
    <div class="reel-top-actions">
      ${totalReels > 1 ? `<span class="reel-pos">
        <button type="button" data-feed-top aria-label="Scroll to top" title="Scroll to top" disabled>${REEL_ICONS.toTop}</button>
        <span id="feedPos"></span>
      </span>` : ''}
      <span class="reel-player-slot"><button type="button" class="reel-top-btn" data-feed-play hidden></button></span>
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

  function syncFeedCommentsUi(opts: {fromPop?: boolean} = {}) {
    const shell = $('shell')
    const track = shell?.querySelector?.<HTMLElement>('#feedTrack')
    syncFeedHudClass()
    if (!opts.fromPop && activeTab === 'feed') syncNavHistory()
    if (!track || typeof track.querySelectorAll !== 'function') {
      render(true)
      return
    }
    for (const reel of track.querySelectorAll<HTMLElement>('.reel')) {
      const pid = reel.dataset?.postId
      if (!pid) continue
      const isOpen = feedRepliesOpen.has(pid)
      reel.classList?.toggle('comments-open', isOpen)
      const layer = reel.querySelector?.<HTMLElement>('.reel-comments-layer')
      if (layer) layer.setAttribute('aria-hidden', String(!isOpen))
      const tBtn = reel.querySelector?.<HTMLElement>('.reel-rail [data-reel-thread]')
      if (tBtn) tBtn.classList?.toggle('active', isOpen)
      const idx = feedCarouselIdx.get(pid) || 0
      const draftVal = feedDrafts[feedDraftKey(pid, idx)] ?? feedDrafts[pid] ?? ''
      for (const inp of reel.querySelectorAll?.<HTMLInputElement>('[data-feed-draft]') || []) {
        if (document.activeElement !== inp) inp.value = draftVal
      }
    }
  }

  function syncFeedMuteUi() {
    const shell = $('shell')
    const track = shell?.querySelector?.<HTMLElement>('#feedTrack')
    if (!track || typeof track.querySelectorAll !== 'function') {
      render(true)
      return
    }
    for (const m of track.querySelectorAll<HTMLMediaElement>('video.feed-video, audio.feed-audio')) {
      m.muted = feedMuted
    }
    for (const btn of track.querySelectorAll<HTMLElement>('[data-reel-mute]')) {
      btn.classList?.toggle('active', !feedMuted)
      btn.setAttribute('title', feedMuted ? 'Unmute (M)' : 'Mute (M)')
      btn.setAttribute('aria-label', feedMuted ? 'Unmute' : 'Mute')
      btn.innerHTML = feedMuted ? REEL_ICONS.soundOff : REEL_ICONS.soundOn
    }
  }

  function updateStoryBar(reel: HTMLElement, idx, fraction) {
    if (!reel) return
    const segs = reel.querySelectorAll?.<HTMLElement>('.reel-story-seg') || []
    if (!segs.length) return
    const clamped = Math.max(0, Math.min(1, fraction))
    segs.forEach((seg: HTMLElement, i) => {
      const fill = seg.querySelector?.<HTMLElement>('.reel-story-fill')
      if (!fill) return
      fill.style.width = i < idx ? '100%' : i === idx ? `${(clamped * 100).toFixed(2)}%` : '0%'
    })
  }

  function getNativeFullscreenVideo() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement || null
    if (fsEl) {
      if (fsEl.tagName === 'VIDEO' && fsEl.classList?.contains?.('feed-video')) return fsEl as HTMLVideoElement
      const inner = fsEl.querySelector?.<HTMLVideoElement>('video.feed-video')
      if (inner) return inner
    }
    const track = $('shell')?.querySelector?.<HTMLElement>('#feedTrack')
    if (track && typeof track.querySelectorAll === 'function') {
      for (const v of track.querySelectorAll<HTMLVideoElement>('video.feed-video')) {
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
    const base =
      reel.offsetParent && reel.offsetParent !== track && typeof track.offsetTop === 'number' ? track.offsetTop : 0
    return Math.max(0, reel.offsetTop - base)
  }

  function detectVisibleReelId(track) {
    if (!track || typeof track.querySelectorAll !== 'function') return ''
    const reels = Array.from<HTMLElement>(track.querySelectorAll('.reel'))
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
    const reels = Array.from<HTMLElement>(track.querySelectorAll?.('.reel') || [])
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
    const wantedId = feedActiveReelId
    if (!wantedId) {
      feedNeedsScrollRestore = false
      return false
    }
    const reels = Array.from<HTMLElement>(track.querySelectorAll?.('.reel') || [])
    if (!reels.length) return false
    const target = reels.find((r) => r.dataset?.reelId === wantedId)
    if (!target) {
      if (feedData) feedNeedsScrollRestore = false
      return false
    }
    feedActiveReelId = wantedId
    feedNeedsScrollRestore = false
    cancelFeedScrollRestore()
    feedScrollRestoreUntil = Date.now() + 450
    alignTrackToActiveReel(track)
    const alignAgain = () => {
      if (activeTab !== 'feed' || isActiveFeedVideoFullscreen() || !feedScrollRestoreUntil) return
      const liveTrack = $('shell')?.querySelector?.('#feedTrack')
      if (liveTrack !== track) return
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
    if (reelId) feedActiveReelId = reelId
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
      const reels = Array.from<HTMLElement>(track.querySelectorAll?.('.reel') || [])
      syncFeedHeader(track, reels)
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
        if (liveTrack !== track || !feedFullscreenGraceUntil) return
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
    const request = feedFullscreen
    if (!vid._nativeFailed && ui.nativeVideo?.(vid, (result) => {
      if (feedFullscreen !== request) return
      if (result.failed) {
        vid._nativeFailed = true
        toast('Native playback unavailable. Tap fullscreen again for browser playback.')
      } else {
        vid.muted = result.muted
        if (Number.isFinite(result.ms) && vid.readyState >= 1) vid.currentTime = result.ms / 1000
      }
      request.native = false
      if (result.failed ? request.wasPlaying : result.playing) playback.play(vid)
      onFeedVideoFullscreenExited(vid)
    })) {
      request.native = true
      request.entered = true
      playback.release()
      vid.pause()
      return
    }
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
    if (!feedMounted || activeTab !== 'feed') return
    const fsVid = getNativeFullscreenVideo()
    if (fsVid && fsVid.isConnected !== false) {
      const prevWasPlaying = feedFullscreen?.vid === fsVid ? feedFullscreen.wasPlaying : !fsVid.paused
      lockFeedVideoFullscreen(fsVid, fsVid.closest?.('.reel'), undefined, true)
      if (feedFullscreen) feedFullscreen.wasPlaying = prevWasPlaying
      if (prevWasPlaying && fsVid.paused) playback.play(fsVid)
      return
    }
    if (feedFullscreen) {
      onFeedVideoFullscreenExited(feedFullscreen.vid)
    }
  }
  document.addEventListener('fullscreenchange', handleFeedFullscreenChange)
  document.addEventListener('webkitfullscreenchange', handleFeedFullscreenChange)

  function isStoryAutoplayPaused(reel) {
    if (!feedMounted || reel?.isConnected === false || reel?.dataset?.reelId !== feedActiveReelId) return true
    if (pageHidden() || !authed || activeTab !== 'feed' || openPane) return true
    if (isFeedVideoFullscreen()) return true
    if ($('mediaLightbox') && !$('mediaLightbox').hidden) return true
    if (docReaderOpen || ($('docReader') && !$('docReader').hidden)) return true
    const postId = reel?.dataset?.postId || ''
    if (
      postId &&
      (feedExpanded.has(postId) || feedRepliesOpen.has(postId) || feedOpening.has(postId))
    )
      return true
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
    const reels = Array.from<HTMLElement>(track.querySelectorAll('.reel'))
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
    // A metadata refresh while typing must not rewind a paused screenshot.
    let elapsed = Number(activeSlide.dataset.elapsedMs || 0)
    updateStoryBar(activeReel, idx, elapsed / durationMs)
    feedStoryTimer = setInterval(() => {
      if (activeReel.dataset.imagePaused || isStoryAutoplayPaused(activeReel)) return
      elapsed += 50
      activeSlide.dataset.elapsedMs = String(elapsed >= durationMs ? 0 : elapsed)
      if (elapsed >= durationMs) {
        clearInterval(feedStoryTimer)
        feedStoryTimer = null
        advanceStoryOnReel(activeReel)
      } else {
        updateStoryBar(activeReel, idx, elapsed / durationMs)
      }
    }, 50)
  }

  function syncReelActiveSlideUi(reel, idx, opts: {preservePlayback?: boolean} = {}) {
    if (!reel) return
    const preservePlayback = Boolean(opts.preservePlayback)
    const postId = reel.dataset.postId || ''
    const slides = reel.querySelectorAll?.('.feed-slide') || []
    if (!slides.length) return
    const clamped = Math.max(0, Math.min(slides.length - 1, idx))
    const prevSlideIdx = reel.dataset.activeSlideIdx !== undefined ? Number(reel.dataset.activeSlideIdx) : -1
    const slideChanged = prevSlideIdx !== clamped
    if (slideChanged) delete reel.dataset.imagePaused
    reel.dataset.activeSlideIdx = String(clamped)
    if (postId) {
      feedCarouselIdx.set(postId, clamped)
      if (slideChanged && prevSlideIdx >= 0) saveFeedPosition()
    }
    const active = slides[clamped]
    if (slideChanged && prevSlideIdx >= 0 && active?.dataset) delete active.dataset.elapsedMs
    const kind = active?.dataset?.slideKind || 'image'
    const label = active?.dataset?.slideLabel || ''
    const isCinema = kind === 'image' || kind === 'video'
    reel.classList?.toggle('cinema', isCinema)
    reel.classList?.toggle('adaptive', !isCinema || splitFeed.matches)

    const counter = reel.querySelector?.('[data-reel-counter]')
    if (counter) counter.textContent = `${clamped + 1}/${slides.length}`
    const mname = reel.querySelector?.('[data-reel-mname]')
    if (mname && label) mname.textContent = label
    const mico = reel.querySelector?.('[data-reel-mico]')
    if (mico)
      mico.innerHTML = kind === 'video' ? REEL_ICONS.film : kind === 'audio' ? REEL_ICONS.audio : REEL_ICONS.photo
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
    if (filesEl) syncReelFades(filesEl)
    if (slideChanged) {
      const ms = draftTimes.get(feedDraftKey(postId, clamped))?.ms
      for (const stamp of reel.querySelectorAll?.('[data-draft-time]') || []) {
        stamp.hidden = ms == null
        stamp.textContent = ms == null ? '' : fmtMediaTime(ms / 1000)
      }
    }
    const draftInps = reel.querySelectorAll?.('[data-feed-draft]') || []
    for (const draftInp of draftInps) {
      const authorName = draftInp.dataset?.authorName || postObj?.authorName || 'Agent'
      const slideObj = visuals[clamped] || {path: active?.dataset?.slidePath || label, displayPath: label}
      const inSheet = Boolean(draftInp.closest?.('.reel-comments-sheet'))
      draftInp.placeholder = inSheet
        ? `Add a comment on ${slides.length > 1 ? `${clamped + 1}/${slides.length} · ` : ''}${leaf(slideObj.displayPath || slideObj.path)}…`
        : storyPlaceholderForSlide(authorName, slideObj, clamped, slides.length)
      if (slideChanged || document.activeElement !== draftInp) {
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
    const isReelActive = feedActiveReelId === reel.dataset.reelId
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
              if (vid.paused && !vid._userPaused) playback.play(vid)
            } else vid.pause?.()
          }
        }
        const aud = s.querySelector?.('audio')
        if (aud) {
          if (fsVid || i !== clamped || !isReelActive) aud.pause?.()
          else {
            aud.muted = feedMuted
            if (slides.length > 1 && slideChanged && prevSlideIdx >= 0) aud.currentTime = 0
            if (aud.paused && !aud._userPaused) playback.play(aud)
          }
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
      if (slideChanged && document.activeElement?.closest?.('[data-feed-reply-form]')) beginComment(postId)
      syncPlayControl(reel)
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track) startStoryTimerForActiveReel(track)
    }
  }

  function syncReelFades(el) {
    if (!el || !el.classList) return
    const max = Math.max(0, (el.scrollWidth || 0) - (el.clientWidth || 0))
    const left = el.scrollLeft || 0
    const showLeft = max > 2 && left > 2
    const showRight = max > 2 && left < max - 2
    el.classList.toggle('fade-left', showLeft)
    el.classList.toggle('fade-right', showRight)
    const wrap = el.parentElement
    if (wrap?.classList) {
      wrap.classList.toggle('fade-left', showLeft)
      wrap.classList.toggle('fade-right', showRight)
    }
  }

  function bindReelInteractions(reel) {
    if (!reel || typeof reel.querySelectorAll !== 'function') return
    for (const el of reel.querySelectorAll('[data-reel-files], .reel-table-wrap > .md-table-wrap')) {
      if (el._boundFade) continue
      el._boundFade = true
      const sync = () => syncReelFades(el)
      el.addEventListener('scroll', sync, {passive: true})
      sync()
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(sync)
        observer.observe(el)
        if (el.firstElementChild) observer.observe(el.firstElementChild)
      }
    }
    const carousel = reel.querySelector('[data-feed-carousel]')
    if (carousel && !carousel._boundCarousel) {
      carousel._boundCarousel = true
      // Pointer down precedes the browser's automatic blur. Consume the
      // matching tap so dismissing the keyboard can't play or expand media.
      let dismissDraft = false
      carousel.addEventListener('pointerdown', () => {
        dismissDraft = Boolean(document.activeElement?.closest?.('[data-feed-reply-form]'))
      }, true)
      carousel.addEventListener('pointercancel', () => { dismissDraft = false })
      carousel.addEventListener('click', (event) => {
        if (!dismissDraft) return
        dismissDraft = false
        event.stopPropagation()
        if (document.activeElement?.closest?.('[data-feed-reply-form]')) (document.activeElement as HTMLElement).blur()
      }, true)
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
          if (reel.isConnected === false || isFeedVideoFullscreen()) return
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
      img.addEventListener('click', () => {
        if (reel === activeFeedReel() && hasImageTimer(reel)) toggleFeedPlayback()
      })
    }
    for (const vid of reel.querySelectorAll('video.feed-video')) {
      if (vid._boundVid) continue
      vid._boundVid = true
      vid.muted = feedMuted
      const slide = vid.closest?.('.feed-slide')
      const syncVideoUi = () => syncPlayControl(reel)
      const syncVidFit = () => {
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          vid.classList.toggle('portrait-fill', vid.videoHeight > vid.videoWidth * 1.05)
        }
        updateScrubUi(vid)
      }
      vid.addEventListener('loadedmetadata', syncVidFit)
      vid.addEventListener('play', () => {
        if (playback.accept(vid)) syncVideoUi()
      })
      vid.addEventListener('pause', syncVideoUi)
      vid.addEventListener('webkitbeginfullscreen', () => {
        // WebKit can deliver the old player's event after the feed has closed.
        if (!feedMounted || activeTab !== 'feed' || vid.isConnected === false) return
        const prevWasPlaying = feedFullscreen?.vid === vid ? feedFullscreen.wasPlaying : !vid.paused
        lockFeedVideoFullscreen(vid, reel, Number(slide?.dataset?.slideIdx ?? 0), true)
        if (feedFullscreen) feedFullscreen.wasPlaying = prevWasPlaying
        if (prevWasPlaying && vid.paused) playback.play(vid)
      })
      vid.addEventListener('webkitendfullscreen', () => {
        if (feedFullscreen?.vid === vid) {
          onFeedVideoFullscreenExited(vid)
        }
      })
      vid.addEventListener('ended', () => {
        if (!playback.owns(vid)) return
        if ((reel.querySelectorAll?.('.feed-slide')?.length || 0) > 1) {
          if (isStoryAutoplayPaused(reel)) {
            vid.currentTime = 0
            playback.play(vid)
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
          ;(document.activeElement as HTMLElement).blur?.()
          return
        }
        togglePlayer(vid)
      })
      if (vid.videoWidth > 0) syncVidFit()
      syncVideoUi()
    }
    for (const aud of reel.querySelectorAll('audio.feed-audio')) {
      if (aud._boundAud) continue
      aud._boundAud = true
      const slide = aud.closest?.('.feed-slide')
      const timeEl = slide?.querySelector?.('[data-audio-time]')
      const syncAudioUi = () => {
        syncPlayControl(reel)
        if (timeEl) timeEl.textContent = `${fmtMediaTime(aud.currentTime || 0)} / ${fmtMediaTime(aud.duration)}`
      }
      aud.addEventListener('loadedmetadata', () => {
        syncAudioUi()
        updateScrubUi(aud)
      })
      aud.addEventListener('play', () => {
        if (playback.accept(aud)) syncAudioUi()
      })
      aud.addEventListener('pause', syncAudioUi)
      aud.addEventListener('ended', () => {
        if (!playback.owns(aud)) return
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
        return (
          reel.querySelectorAll('.feed-slide')[idx]?.querySelector('video, audio') || reel.querySelector('video, audio')
        )
      }
      let pendingSeek: number | null = null
      let seekTimer: ReturnType<typeof setTimeout> | null = null
      const applySeek = (med: HTMLMediaElement, seconds: number, exact: boolean) => {
        if (!exact && typeof (med as HTMLMediaElement & {fastSeek?: (t: number) => void}).fastSeek === 'function') {
          try {
            ;(med as HTMLMediaElement & {fastSeek: (t: number) => void}).fastSeek(seconds)
            return
          } catch {}
        }
        med.currentTime = seconds
      }
      const flushSeek = (exact: boolean) => {
        if (seekTimer) {
          clearTimeout(seekTimer)
          seekTimer = null
        }
        const target = pendingSeek
        pendingSeek = null
        if (target == null) return
        const med = getActiveMedia()
        if (med && med.duration && Number.isFinite(med.duration)) {
          applySeek(med, target, exact)
        }
      }
      const endScrub = () => {
        seek._scrubbing = false
        vbarEl?.classList?.remove('scrubbing')
        const med = getActiveMedia()
        if (med && med.duration && Number.isFinite(med.duration)) {
          const seconds = (Number(seek.value) / 1000) * med.duration
          pendingSeek = seconds
          flushSeek(true)
        }
      }
      seek.addEventListener('pointerdown', () => {
        seek._scrubbing = true
        vbarEl?.classList?.add('scrubbing')
      })
      seek.addEventListener('pointerup', endScrub)
      seek.addEventListener('pointercancel', endScrub)
      seek.addEventListener('change', () => {
        if (!seek._scrubbing) endScrub()
      })
      seek.addEventListener('input', () => {
        const med = getActiveMedia()
        const pct = Number(seek.value) / 10
        const fill = reel.querySelector?.('[data-reel-vfill]')
        const vtime = reel.querySelector?.('[data-reel-vtime]')
        if (fill) fill.style.width = `${pct}%`
        if (med && med.duration && Number.isFinite(med.duration)) {
          const seconds = (Number(seek.value) / 1000) * med.duration
          updateCommentTime(reel.dataset.postId, med, 'scrub', seconds)
          if (vtime) vtime.textContent = `${fmtMediaTime(seconds)} / ${fmtMediaTime(med.duration)}`
          pendingSeek = seconds
          if (!seek._scrubbing) {
            flushSeek(true)
          } else if (!med.seeking && !seekTimer) {
            flushSeek(false)
            seekTimer = setTimeout(() => {
              seekTimer = null
              if (pendingSeek != null) flushSeek(false)
            }, 90)
          } else if (!seekTimer) {
            seekTimer = setTimeout(() => {
              seekTimer = null
              if (pendingSeek != null) flushSeek(false)
            }, 90)
          }
        }
      })
    }
  }

  function hasStoryBar(item?: ReelSnapshot) {
    return (item?.media.slides.length ?? 0) > 1
  }

  function hasImageTimer(reel: HTMLElement) {
    const slides = reel.querySelectorAll?.<HTMLElement>('.feed-slide')
    const idx = feedCarouselIdx.get(reel.dataset.postId) || 0
    return slides?.length > 1 && slides[idx]?.dataset.slideKind === 'image'
  }

  function toggleFeedPlayback() {
    const reel = activeFeedReel()
    if (!reel) return false
    const media = activePlayer(reel)
    if (media) togglePlayer(media)
    else if (hasImageTimer(reel)) {
      if (reel.dataset.imagePaused) delete reel.dataset.imagePaused
      else reel.dataset.imagePaused = 'true'
      syncPlayControl(reel)
    } else return false
    return true
  }

  function syncPlayControl(reel: HTMLElement) {
    if (!reel || reel.dataset?.reelId !== feedActiveReelId) return
    const button = $('shell')?.querySelector?.<HTMLButtonElement>('[data-feed-play]')
    if (!button) return
    const media = activePlayer(reel)
    button.hidden = !media && !hasImageTimer(reel)
    if (button.hidden) return
    const paused = media ? media.paused : Boolean(reel.dataset.imagePaused)
    const action = paused ? 'Play' : 'Pause'
    if (button.getAttribute('aria-label') === action) return
    button.setAttribute('aria-label', action)
    button.title = action + ' (Space)'
    button.innerHTML = paused ? REEL_ICONS.play : REEL_ICONS.pause
  }

  function togglePlayer(media: HTMLMediaElement) {
    media._userPaused = !media.paused
    if (!media.paused) return media.pause()
    if (media.tagName === 'AUDIO') {
      feedMuted = false
      media.muted = false
      syncFeedMuteUi()
    }
    playback.play(media)
  }

  function syncFeedHeader(track: Element, reels: HTMLElement[]) {
    const stage = track.parentElement
    const index = Math.max(0, reels.findIndex((r) => r.dataset.reelId === feedActiveReelId))
    const item = renderedReels.get(reels[index]?.dataset.reelId || '')
    // The pinned discussion must switch together with playback and the counter.
    for (const [i, reel] of reels.entries()) {
      reel.toggleAttribute('data-current', i === index)
      const adjacent = Math.abs(i - index) === 1
      if (adjacent && !reel.hasAttribute('data-neighbor')) {
        // Warm just the visible slide of each neighbor, never an entire album.
        const slide = feedCarouselIdx.get(reel.dataset.postId) || 0
        const image = reel.querySelector<HTMLImageElement>(`.feed-slide[data-slide-idx="${slide}"] img.feed-img`)
        if (image) {
          image.loading = 'eager'
          void image.decode?.().catch(() => {})
        }
      }
      reel.toggleAttribute('data-neighbor', adjacent)
    }
    stage?.classList?.toggle('has-story-bar', hasStoryBar(item))
    syncNewPosts(stage)
    syncPlayControl(reels[index])
    const top = stage?.querySelector?.<HTMLButtonElement>('[data-feed-top]')
    if (top) {
      top.disabled = index === 0
      top.inert = top.disabled
    }
    const pos = stage?.querySelector?.('#feedPos')
    if (pos && reels.length) pos.textContent = `${index + 1}/${reels.length}`
  }

  function updateFeedPlayback(track) {
    if (!track || typeof track.querySelectorAll !== 'function') return
    const reels = Array.from<HTMLElement>(track.querySelectorAll('.reel'))
    if (!reels.length) return
    const fsVid = feedFullscreen?.vid || getNativeFullscreenVideo()
    if (fsVid) {
      const fsReelId = feedFullscreen?.reelId || fsVid.closest?.('.reel')?.dataset?.reelId || feedActiveReelId
      if (fsReelId) feedActiveReelId = fsReelId
      pauseAllFeedMediaExcept(track, fsVid)
      syncFeedHeader(track, reels)
      clearInterval(feedStoryTimer)
      feedStoryTimer = null
      return
    }
    if (!feedActiveReelId || !reels.some((r) => r.dataset.reelId === feedActiveReelId)) {
      feedActiveReelId = reels[0].dataset.reelId || ''
    }
    syncFeedHeader(track, reels)

    for (const r of reels) {
      const active = r.dataset.reelId === feedActiveReelId
      if (!active) delete r.dataset.imagePaused
      const postId = r.dataset.postId || ''
      const slideIdx = feedCarouselIdx.get(postId) || 0
      const slides = r.querySelectorAll?.('.feed-slide') || []
      slides.forEach((s, i) => {
        const vid = s.querySelector?.('video')
        if (vid) {
          vid.muted = feedMuted
          if (active && i === slideIdx) {
            if (vid.paused && !vid._userPaused) playback.play(vid)
          } else vid.pause?.()
        }
        const aud = s.querySelector?.('audio')
        if (aud) {
          aud.muted = feedMuted
          if (active && i === slideIdx) {
            if (aud.paused && !aud._userPaused) playback.play(aud)
          } else aud.pause?.()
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
    const current = () =>
      feedMounted &&
      activeTab === 'feed' &&
      track.isConnected !== false &&
      $('shell')?.querySelector?.('#feedTrack') === track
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
      const settle = () => {
        clearTimeout(feedScrollSettleTimer)
        if (!current() || isFeedVideoFullscreen() || Date.now() < feedScrollRestoreUntil) return
        const visible = detectVisibleReelId(track)
        if (!visible || visible === feedActiveReelId) return
        if (splitFeed.matches) {
          // A pause halfway through a swipe is not a new selection. WebKit
          // can also finish a canceled smooth scroll as the next one begins.
          const reel = track.querySelector(`[data-reel-id="${CSS.escape(visible)}"]`)
          const top = reelOffsetInTrack(track, reel)
          if (top === null || Math.abs(track.scrollTop - top) > 2) return
        }
        advanceFeed(visible)
        updateFeedPlayback(track)
      }
      track.addEventListener('scrollend', settle, {passive: true})
      track.addEventListener('scroll', () => {
        clearTimeout(feedScrollSettleTimer)
        feedScrollSettleTimer = setTimeout(settle, 120)
      }, {passive: true})
    }
    const observer = new IntersectionObserver(
      (entries) => {
        // A pinned panel changes only at the snap point. A threshold crossing
        // would briefly show intermediate posts or undo an explicit key step.
        if (splitFeed.matches || isFeedVideoFullscreen() || Date.now() < feedScrollRestoreUntil) return
        if (!current() || feedObserver !== observer) return
        let best = null
        for (const e of entries) {
          if (
            e.isIntersecting &&
            e.intersectionRatio >= 0.55 &&
            (!best || e.intersectionRatio > best.intersectionRatio)
          ) {
            best = e
          }
        }
        const visible = best && detectVisibleReelId(track)
        if (visible && visible === best.target.dataset.reelId && visible !== feedActiveReelId) {
          advanceFeed(visible)
          updateFeedPlayback(track)
        }
      },
      {root: track, threshold: [0.55, 0.75]},
    )
    feedObserver = observer
    for (const r of track.querySelectorAll('.reel')) {
      feedObserver.observe(r)
    }
  }

  function teardownFeed() {
    if (feedMounted) saveFeedPosition()
    feedActiveReelId = ''
    observeFeedPost()
    feedNeedsScrollRestore = false
    cancelFeedScrollRestore()
    playback.release()
    readingOrder.reset()
    reviewingPrompt = null
    feedMounted = false
    renderedReels.clear()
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
      for (const m of shell.querySelectorAll<HTMLMediaElement>('video.feed-video, audio.feed-audio')) {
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
    const reels = Array.from<HTMLElement>(track.querySelectorAll('.reel'))
    if (reels.length < 2) return
    const curIdx = Math.max(
      0,
      reels.findIndex((r) => r.dataset.reelId === feedActiveReelId),
    )
    const nextIdx = Math.max(0, Math.min(reels.length - 1, curIdx + delta))
    const target = reels[nextIdx]
    if (target) {
      advanceFeed(target.dataset.reelId || '')
      clearTimeout(feedScrollSettleTimer)
      target.scrollIntoView?.({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start'})
      updateFeedPlayback(track)
    }
  }

  const retireReel = (root: HTMLElement) => playback.retire(root)
  function showFeed(force: boolean) {
    if (isFeedVideoFullscreen()) {
      feedRenderDeferredAfterFs = true
      return
    }
    const items = buildFeedItems()
    const focused = document.activeElement?.closest<HTMLElement>('[data-feed-reply-form]')?.dataset.feedReplyForm || ''
    // Live requests never occupy scroll slots, even while being reviewed.
    const reels = items.map(entry => postSnapshot(entry.post, force, focused))
    const prompts = (state?.inbox || []).filter(asks)
    const selected = prompts.findIndex(item => item.id === reviewingPrompt)
    if (selected < 0) reviewingPrompt = null
    const previous = renderedReels
    const oldIds = [...previous.keys()]
    const oldIndex = oldIds.indexOf(feedActiveReelId)
    if (!oldIds.length && reels.length) {
      feedActiveReelId = reels.find(item => item.id === savedReel)?.id || reels[0].id
      feedNeedsScrollRestore = true
    }
    const changed =
      oldIndex < 0 ||
      !feedMounted ||
      oldIds.length !== reels.length ||
      reels.some((item, i) => item.id !== oldIds[i] || previous.get(item.id)?.mediaSig !== item.mediaSig)
    let position = reels.findIndex((item) => item.id === feedActiveReelId)
    if (position < 0 && reels.length) {
      position = Math.max(0, Math.min(oldIndex, items.length - 1))
      feedActiveReelId = reels[position].id
    }
    readingOrder.visit(feedActiveReelId)
    const activeChanged =
      oldIndex < 0 ||
      oldIds[oldIndex] !== reels[position]?.id ||
      previous.get(feedActiveReelId)?.mediaSig !== reels[position]?.mediaSig
    ui.page({
      kind: 'feed',
      settings: settingsSnapshot(),
      reels,
      review: selected < 0 ? null : {
        card: liveSnapshot(prompts[selected], state), index: selected, count: prompts.length,
        select: index => reviewPrompt(prompts[index]?.id ?? null),
      },
      retire: retireReel,
      header: renderFeedHeaderHtml(reels.length),
      stageClass: `feed-stage${hasStoryBar(reels[position]) ? ' has-story-bar' : ''}${feedHudHidden && reels.length ? ' hud-hidden' : ''}${feedRepliesOpen.size ? ' comments-open' : ''}`,
      empty: openingFeed || (feedLoading && !feedData) ? 'loading' : 'empty',
      mounted() {
        feedMounted = true
        renderedReels = new Map(reels.map((item) => [item.id, item]))
        observeFeedPost()
        const track = $('shell').querySelector<HTMLElement>('#feedTrack')
        if (!track) return
        // Keep the header DOM stable across read receipts and feed refreshes.
        syncFeedHeader(track, Array.from(track.querySelectorAll<HTMLElement>('.reel')))
        if (!reels.length) {
          playback.release()
          feedObserver?.disconnect()
          feedObserver = null
          clearInterval(feedStoryTimer)
          feedStoryTimer = null
          return
        }
        for (const el of track.querySelectorAll<HTMLElement>('.reel')) {
          const id = el.dataset.reelId
          const prev = previous.get(id)
          const item = renderedReels.get(id)
          if (!prev || prev.mediaSig !== item?.mediaSig || prev.metaSig !== item?.metaSig) {
            bindReelInteractions(el)
            if (prev && item?.postId) syncReelActiveSlideUi(el, feedCarouselIdx.get(id) || 0, {preservePlayback: true})
          }
          const age = el.querySelector<HTMLElement>('.reel-age')
          if (age?.dataset.ts) age.textContent = postTimeLabel(Number(age.dataset.ts))
        }
        const restore = feedNeedsScrollRestore
        if (restore) restoreFeedScrollPosition(track)
        else if (changed && oldIndex !== position) alignTrackToActiveReel(track)
        if (changed) setupFeedObserver(track)
        if (activeChanged || restore) updateFeedPlayback(track)
      },
    })
  }

  function render(force = false) {
    if (host === 'palette') return commandPalette?.refresh()
    if (host === 'new') return checkHostReceipt()
    if (terminalOnly || (host && (!authed || activeTab !== host))) return
    syncNavChrome()
    if (!authed || activeTab !== 'feed') teardownFeed()
    if (!authed) {
      ui.page({kind: 'pair', used: !!pairError})
      return
    }
    renderAskControls()
    if (activeTab === 'agents') showAgents()
    else if (activeTab === 'feed') showFeed(force)
    else if (activeTab === 'desktops') {
      if (!force && document.activeElement?.closest?.('[data-desk-settings]')) return
      showDesktops()
    } else if (activeTab === 'profiles') {
      ui.page({kind: 'profiles', settings: settingsSnapshot(), load: loadProfiles})
    } else ui.page({kind: 'settings', settings: settingsSnapshot()})
  }

  window.addEventListener('resize', () => {
    syncAgentLines()
    syncScrollFades($('shell')?.querySelector('#agentFilters'))
  })

  function switchTab(next, opts: {fromPop?: boolean} = {}) {
    if (host && next !== host) return
    const changed = next !== activeTab
    if (next !== 'agents') filtersTouching = false
    if (activeTab !== 'feed' && next === 'feed') {
      openingFeed = true
      lastNonFeedTab = activeTab || 'agents'
    } else if (next !== 'feed') {
      lastNonFeedTab = next
    }
    activeTab = next
    clearInterval(desktopListTimer)
    if (next === 'feed') {
      feedNeedsScrollRestore = Boolean(feedActiveReelId)
      void refreshFeed(Boolean(feedData))
    } else if (next === 'desktops') {
      void refreshDesktops()
      desktopListTimer = setInterval(() => {
        if (!pageHidden()) void refreshDesktops(true)
      }, 4000)
    }
    render(true)
    // Embedded surfaces already animate when their native host reveals them.
    // Fade just the page on the web, leaving the navigation bar in place.
    if (changed && !embedded && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      $('shell')?.animate?.([{opacity: 0.6}, {opacity: 1}], {duration: 140, easing: 'ease-out'})
    }
    if (!opts.fromPop) syncNavHistory()
  }

  function exitFeedToLastTab(opts: {fromPop?: boolean} = {}) {
    if (host) return hostBack()
    if (location.hash === '#feed') {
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
    termCtrl = new window.ReflexTerminalController({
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
    const st = a ? displayStatus(a) : 'idle'
    if ($('sGlyph').className !== 'g ' + st) {
      $('sGlyph').className = 'g ' + st
      if (st === 'working') syncSpinners()
    }
    const m = a ? machineOf(a) : ''
    const statusParts = [
      a ? word[st] : 'Live',
      m || null,
      termConn.label === 'reconnecting' ? 'Reconnecting…' : null,
    ].filter(Boolean)
    $('sStatus').textContent = statusParts.join(' · ')
    $('sConnDot').className =
      'conn-dot ' + (termConn.live ? 'live' : termConn.label === 'reconnecting' ? 'reconnecting' : '')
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
          ${glyph(displayStatus(a))}
          ${harnessLogoTile(a.kind, true)}
          <div class="stext"><b>${esc(a.title || `${a.kind} · ${leaf(a.cwd)}`)}</b><span>${esc(a.kind)} · ${esc(leaf(a.cwd))}${m ? ` · ${esc(m)}` : ''}</span></div>
        </button>`
      })
      .join('')
  }

  // Focus is independent of who controls the PTY's dimensions. Keep all
  // hardware input on xterm's normal keyboard and composition path.
  function focusHardwareTerminal(direct = false, reclaim = false) {
    if (!window.reflexHardwareKeyboard || (!direct && window.reflexTerminalFocusAllowed === false)) return false
    if (!terminalAcceptsInput() || document.hidden) return false
    const input = $('termMount')?.querySelector('textarea')
    if (!input) return false
    input.inputMode = 'none'
    // WKWebView can report a stale DOM focus after a different view owned
    // the keyboard. Reseat only on native handoff, never during composition.
    if (reclaim && document.activeElement === input) input.blur()
    if (document.activeElement !== input) input.focus({preventScroll: true})
    return document.activeElement === input
  }

  function terminalAcceptsInput() {
    if (!authed || !openPane || !termCtrl) return false
    if (document.querySelector('dialog[open]') || !$('sSwitcher').hidden || !$('sMenu').hidden) return false
    const field = document.activeElement?.closest('input, textarea, select, [contenteditable="true"]')
    return !field || $('termMount').contains(field)
  }

  if (terminalOnly || host === 'feed') {
    window.reflexFocusHardwareTerminal = reclaim => focusHardwareTerminal(false, reclaim)
    // WebKit can leave the accessory keyboard on a sidebar control even
    // when the terminal's textarea is still the DOM active element.
    function requestTerminalFocus() {
      if (!window.reflexHardwareKeyboard || !terminalAcceptsInput()) return
      if (terminalOnly && window.webkit?.messageHandlers?.reflexTerminal) postHost({event: 'terminalFocus'})
      focusHardwareTerminal(true)
    }
    $('termStage').addEventListener('pointerdown', e => {
      if (e.isPrimary && e.button === 0) requestTerminalFocus()
    }, true)
    // A click can focus its button after pointerdown. Restore only when
    // that action has finished and no menu, sheet or other editor is open.
    $('session').addEventListener('click', () => {
      requestAnimationFrame(() => {
        if (!$('sSwitcher').hidden || !$('sMenu').hidden) return
        if (document.activeElement !== $('termMount')?.querySelector('textarea')) requestTerminalFocus()
      })
    }, true)
    window.addEventListener('focus', () => focusHardwareTerminal())
    document.addEventListener('visibilitychange', () => focusHardwareTerminal())
  }

  function renderSessionDock() {
    const dock = $('sdock')
    // Keep xterm editable for physical keyboards but suppress its native IME
    // while Code Keys owns touch input.
    const input = $('termMount')?.querySelector('textarea')
    if (input) {
      if (oskOpen) {
        input.inputMode = 'none'
        if (document.activeElement === input) input.blur()
      } else if (window.reflexHardwareKeyboard) {
        input.inputMode = 'none'
      } else if (input.inputMode === 'none') {
        input.removeAttribute('inputmode')
      }
    }
    const barBtn = $('sKbdBtn')
    const menuBtn = $('sKbdToggle')
    if (barBtn) barBtn.hidden = !!window.reflexHardwareKeyboard
    if (menuBtn) menuBtn.hidden = !!window.reflexHardwareKeyboard
    oskCtrl?.destroy()
    oskCtrl = null

    if (barBtn) {
      barBtn.setAttribute('aria-pressed', String(oskOpen))
      barBtn.setAttribute('aria-label', oskOpen ? 'Hide Code Keys' : 'Show Code Keys')
    }

    if (!oskOpen) {
      dock.hidden = true
      if (menuBtn) menuBtn.textContent = 'Show Code Keys'
      setTimeout(() => termCtrl?.refit(), 60)
      return
    }

    dock.hidden = false
    if (menuBtn) menuBtn.textContent = 'Hide Code Keys'
    const activeAgent = openPane ? state?.agents.find((x) => x.pane === openPane) : null
    const agentKind = activeAgent?.kind || ''
    const frontmostApp =
      agentKind === 'codex'
        ? 'codex'
        : agentKind === 'pi' || agentKind === 'pi-fabric'
          ? 'pi'
          : agentKind === 'agy'
            ? 'agy'
            : agentKind === 'claude'
              ? 'claude'
              : 'terminal'
    oskCtrl = ui.createKeyboard(
      {
        onData: (seq) => termCtrl?.sendInput(seq),
        getHaptics: () => kbdHaptics,
        onHaptic: () => {
          const bridge = embedded && window.webkit?.messageHandlers?.reflexTerminal
          if (!bridge) return false
          bridge.postMessage({event: 'haptic'})
          return true
        },
        getPreview: () => kbdPreview,
        getRepeat: () => kbdRepeat,
        getDynamicZones: () => kbdDynamicZones,
        showCornerFlicks: previewPrefs.get('reflex.flicks') !== '0',
        hardwareUppercase: previewPrefs.get('reflex.uppercase') !== '0',
        onAttachImage: () => $('oskFile').click(),
        onSettings: () => openKbdSheet(),
        onDismiss: () => setOskOpen(false),
        frontmostApp,
        outputMode: 'terminal',
      },
      kbdScale,
    )
    setTimeout(() => termCtrl?.refit(), 60)
  }

  function setOskOpen(open, opts: {fromPop?: boolean} = {}) {
    if (open && window.reflexHardwareKeyboard) return focusHardwareTerminal()
    oskOpen = !!open
    if (!oskOpen) hideDialog($('kbdSheet'))
    renderSessionDock()
    if (!opts.fromPop) syncNavHistory()
  }

  function renderKbdSheet() {
    ui.preferences(keyboardPreferences())
  }

  function openKbdSheet() {
    showDialog($('kbdSheet'))
    renderKbdSheet()
    syncNavHistory()
  }

  function closeKbdSheet() {
    if ($('kbdSheet').hidden) return
    hideDialog($('kbdSheet'))
    syncNavHistory()
  }

  $('kbdSheetClose').onclick = () => closeKbdSheet()
  $('kbdSheet').addEventListener('click', (e) => {
    if (e.target === $('kbdSheet')) closeKbdSheet()
  })

  $('oskFile').onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0]
    ;(e.target as HTMLInputElement).value = ''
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

  if (terminalOnly || host === 'feed') {
    // Native hardware keys can arrive while the touch keyboard owns focus.
    window.reflexTerminalInput = (text) => {
      if (!terminalAcceptsInput() || typeof text !== 'string' || !text) return false
      termCtrl.sendInput(text)
      return true
    }
  }

  function postHost(message: NativeSurfaceEvent) {
    window.webkit?.messageHandlers?.reflexTerminal?.postMessage(message)
    const android = window.ReflexTerminal
    if (android && 'postMessage' in android) android.postMessage(JSON.stringify(message))
  }

  let streamFrame: HTMLIFrameElement | null = null
  let activeStreamMachine = ''
  let activeStreamLocked: boolean | null = null
  let lastNativePosture: Record<string, unknown> | null = null
  let lastPostureSig = ''
  let lastPostureAt = 0
  let lastPostureRef: unknown = null
  let pendingDesktopOpen = ''
  let queuedDesktopOpen = ''

  function sanitizeNativePosture(raw: unknown): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'object') return null
    const src = raw as Record<string, unknown>
    const out: Record<string, unknown> = {}
    if (src.posture !== undefined) {
      if (src.posture === 'unfolded' || src.posture === 'landscape') out.posture = 'landscape'
      else if (src.posture === 'portrait' || src.posture === 'clamshell' || src.posture === 'cover') out.posture = src.posture
      else return null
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
    if (!('posture' in out) && !('transition' in out)) return null
    return out
  }

  if (window.__reflexLastNativePosture) {
    lastNativePosture = sanitizeNativePosture(window.__reflexLastNativePosture)
  }

  function forwardNativePosture(raw: Record<string, unknown> | null | undefined) {
    const detail = sanitizeNativePosture(raw)
    if (!detail) return
    const now = performance.now()
    const sig = `${detail.posture ?? ''}|${detail.transition ?? ''}|${detail.aspect ?? ''}|${detail.hingeAngle ?? ''}`
    if ((raw === lastPostureRef || sig === lastPostureSig) && now - lastPostureAt < 100) return
    lastPostureRef = raw
    lastPostureSig = sig
    lastPostureAt = now
    lastNativePosture = detail
    const targetWin = streamFrame?.contentWindow
    if (!targetWin) return
    try {
      targetWin.postMessage({type: 'reflex:native-posture', detail}, location.origin)
    } catch {}
  }

  function decodeSingleDesktopSegment(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) return null
    let decoded: string
    try {
      decoded = decodeURIComponent(trimmed)
    } catch {
      return null
    }
    const clean = decoded.trim()
    if (!clean || clean === '.' || clean === '..' || clean.includes('/') || clean.includes('\\')) return null
    return clean
  }

  function openDesktopDeepLinkInternal(
    machineId: string,
    alreadyDecoded = false,
  ): {ok: boolean; queued?: boolean; error?: string} {
    const id = alreadyDecoded ? machineId : decodeSingleDesktopSegment(machineId)
    if (!id) return {ok: false, error: 'Invalid desktop id'}
    if (!authed) {
      pendingDesktopOpen = id
      return {ok: true, queued: true}
    }
    if (startingMachines.size > 0) {
      queuedDesktopOpen = id
      return {ok: true, queued: true}
    }
    if (!desktopsLoaded) {
      pendingDesktopOpen = id
      if (!desktopsLoading) void refreshDesktops(true)
      return {ok: true, queued: true}
    }
    const target = (desktops || []).find((d) => d && d.id === id)
    if (!target) {
      toast('Unknown desktop: ' + id, {bad: true})
      return {ok: false, error: 'Unknown desktop'}
    }
    pendingDesktopOpen = ''
    if (!host) switchTab('desktops')
    if (streamFrame) {
      const targetPath = `/desktop/${encodeURIComponent(target.id)}/`
      try {
        if (new URL(streamFrame.src, location.href).pathname === targetPath) {
          streamFrame.focus()
          return {ok: true}
        }
      } catch {}
      closeStream()
    }
    // Preserve read-only mode so deep links never stop & force-restart a Watch desktop as writable.
    const preserveReadOnly = Boolean(target.readOnly)
    void startDesktop(target.id, {readOnly: preserveReadOnly})
    return {ok: true}
  }

  function openDesktopDeepLink(machineId: string): {ok: boolean; queued?: boolean; error?: string} {
    return openDesktopDeepLinkInternal(machineId, false)
  }

  window.__reflexOpenDesktop = openDesktopDeepLink
  window.__reflexNativePosture = detail => {
    if (!detail || typeof detail !== 'object') return
    forwardNativePosture(detail)
  }
  window.addEventListener('reflex:native-posture', ev => {
    const detail = (ev as CustomEvent<Record<string, unknown>>).detail
    if (detail && typeof detail === 'object') forwardNativePosture(detail)
  })
  window.reflexSetHardwareKeyboard = connected => {
    window.reflexHardwareKeyboard = connected
    commandPalette?.keyboard()
    streamFrame?.contentWindow?.reflexSetHardwareKeyboard?.(connected)
    if (!openPane) return
    if (connected && oskOpen) setOskOpen(false)
    else renderSessionDock()
    if (connected) focusHardwareTerminal()
    else $('termMount')?.querySelector('textarea')?.blur()
  }
  let exited = false
  function hostEvent(event: 'ready' | 'state' | 'exit' | 'created', pane?: string) {
    if (!host || exited) return
    if (event === 'exit' || event === 'created') exited = true
    const streamMeta =
      host === 'desktops' && streamFrame
        ? {
            ...(activeStreamMachine ? {desktop: activeStreamMachine, machine: activeStreamMachine} : {}),
            ...(activeStreamLocked !== null ? {locked: activeStreamLocked} : {}),
          }
        : {}
    postHost({
      surface: host,
      event,
      streaming: !!streamFrame,
      terminal: !!openPane,
      ...(pane ? {pane} : {}),
      ...streamMeta,
    })
  }

  function openStream(path: string, machineId?: string) {
    if (exited || streamFrame) return
    const inferred =
      machineId ||
      (() => {
        const m = path.match(/^\/desktop\/([^/]+)\//)
        return m ? decodeSingleDesktopSegment(m[1]) || '' : ''
      })()
    activeStreamMachine = inferred
    activeStreamLocked = null
    const frame = document.createElement('iframe')
    frame.id = 'desktopViewer'
    frame.title = 'Remote desktop'
    frame.allow = 'autoplay; fullscreen; microphone; camera; clipboard-read; clipboard-write'
    frame.src = path + '?reflexHost=stream'
    frame.onload = () => {
      if (streamFrame !== frame) return
      if (!frame.contentDocument?.getElementById('surface')) {
        closeStream()
        toast('Could not load the desktop viewer', {bad: true})
        return
      }
      if (typeof window.reflexHardwareKeyboard === 'boolean') {
        frame.contentWindow?.reflexSetHardwareKeyboard?.(window.reflexHardwareKeyboard)
      }
      // The native host expands the scene before the iframe finishes loading.
      if (window.webkit?.messageHandlers?.reflexNative) frame.contentWindow?.__reflexNativeFullscreen?.(true, false)
      if (lastNativePosture) {
        try {
          frame.contentWindow?.postMessage(
            {type: 'reflex:native-posture', detail: {...lastNativePosture, transition: 'settled'}},
            location.origin,
          )
        } catch {}
      }
      frame.focus()
    }
    streamFrame = frame
    $('shell').inert = true
    document.body.append(frame)
    hostEvent('state')
  }

  function closeStream() {
    streamFrame?.remove()
    streamFrame = null
    activeStreamMachine = ''
    activeStreamLocked = null
    $('shell').inert = false
    hostEvent('state')
    void refreshDesktops(true)
  }

  function hostBack() {
    if (!host || exited) return
    if (commandPalette) return commandPalette.escape()
    if (!$('kbdSheet').hidden) return closeKbdSheet()
    if (docReaderOpen) return closeDocReader()
    if (!$('mediaLightbox').hidden) return closeMediaLightbox()
    if (reviewingPrompt !== null) return reviewPrompt(null)
    if (openPane) {
      if (!$('sSwitcher').hidden || !$('sMenu').hidden) {
        $('sSwitcher').hidden = $('sMenu').hidden = true
        focusHardwareTerminal()
        return
      }
      if (oskOpen) return setOskOpen(false)
      return closeSession()
    }
    if (feedRepliesOpen.size) {
      feedRepliesOpen.clear()
      return syncFeedCommentsUi()
    }
    if (streamFrame?.contentDocument && streamFrame.contentWindow?.reflexStreamBack?.()) return
    if (document.fullscreenElement) {
      void document.exitFullscreen()
      return
    }
    const video = getNativeFullscreenVideo()
    if (video?.webkitExitFullscreen) return video.webkitExitFullscreen()
    if (streamFrame) return closeStream()
    if (host === 'feed') {
      saveFeedPosition()
      playback.release()
    }
    hostEvent('exit')
  }

  window.addEventListener('message', event => {
    if (event.origin !== location.origin || !streamFrame || event.source !== streamFrame.contentWindow) return
    const data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'reflex:close-stream') {
      if (host) closeStream()
      return
    }
    if (data.type === 'reflex:lock-state') {
      const locked: boolean | null = typeof data.locked === 'boolean' ? data.locked : null
      const desktopId =
        (typeof data.machine === 'string' && data.machine) ||
        (typeof data.desktop === 'string' && data.desktop) ||
        activeStreamMachine
      activeStreamLocked = locked
      if (desktopId) activeStreamMachine = desktopId
      window.webkit?.messageHandlers?.reflexNative?.postMessage({
        type: 'lock-state',
        machine: desktopId,
        desktop: desktopId,
        locked,
      })
      if (host) {
        postHost({
          surface: host,
          event: 'state',
          streaming: !!streamFrame,
          terminal: !!openPane,
          ...(desktopId ? {desktop: desktopId, machine: desktopId} : {}),
          locked,
        })
      }
      return
    }
    if (data.type === 'reflex:unlock-request') {
      const desktopId =
        (typeof data.machine === 'string' && data.machine) ||
        (typeof data.desktop === 'string' && data.desktop) ||
        activeStreamMachine
      window.webkit?.messageHandlers?.reflexNative?.postMessage({
        type: 'unlock-request',
        machine: desktopId,
        desktop: desktopId,
      })
      if (host) {
        postHost({
          type: 'unlock-request',
          surface: host,
          event: 'state',
          streaming: !!streamFrame,
          terminal: !!openPane,
          ...(desktopId ? {desktop: desktopId, machine: desktopId} : {}),
          locked: activeStreamLocked,
        })
      }
    }
  })

  if (host) {
    window.reflexHostBack = hostBack
    window.__reflexNativeKey = (...args) => streamFrame?.contentWindow?.__reflexNativeKey?.(...args)
    window.__reflexNativeFullscreen = (...args) => streamFrame?.contentWindow?.__reflexNativeFullscreen?.(...args)
  }

  function reportTerminalPane(pane: string) {
    if (host === 'feed') {
      $('shell').inert = !!pane
      observeFeedPost()
      hostEvent('state')
    }
    if (!terminalOnly) return
    history.replaceState(null, '', terminalPrefix + encodeURIComponent(pane))
    postHost({pane})
  }

  function openSession(pane) {
    playback.release()
    for (const m of $('shell')?.querySelectorAll?.<HTMLMediaElement>('video.feed-video, audio.feed-audio') || [])
      m.pause?.()
    openPane = pane
    oskOpen = false
    $('sMenu').hidden = true
    disarmMenuClose()
    $('sSwitcher').hidden = true
    hideDialog($('kbdSheet'))
    $('session').classList.add('on')
    $('session').inert = false
    syncNavChrome()
    applyTheme()
    renderSessionChrome()
    renderSessionDock()
    syncNavHistory()
    const ctrl = ensureTerminalController()
    ctrl.open(pane)
    focusHardwareTerminal()
    renderSizePill()
    reportTerminalPane(pane)
    setTimeout(() => ctrl.refit(), 280)
  }

  function closeSession(opts: {fromPop?: boolean} = {}) {
    if (!openPane) return
    openPane = ''
    oskOpen = false
    oskCtrl?.destroy()
    oskCtrl = null
    $('sMenu').hidden = true
    disarmMenuClose()
    $('sSwitcher').hidden = true
    hideDialog($('kbdSheet'))
    $('session').classList.remove('on')
    $('session').inert = true
    termCtrl?.close()
    reportTerminalPane('')
    syncNavChrome()
    setThemeColor()
    if (activeTab === 'feed') {
      const track = $('shell')?.querySelector?.('#feedTrack')
      if (track) updateFeedPlayback(track)
    }
    if (!opts.fromPop) syncNavHistory()
  }

  window.addEventListener('popstate', (e) => {
    if (embedded) return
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
        hideDialog($('kbdSheet'))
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
        ui.setList(foldersEl, renderFolderItems([], query, mScope))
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

  let launching = false
  let launchId: number | null = null

  function sheetStatus(message: string) {
    let status = $('newSheetStatus')
    if (!status) {
      status = document.createElement('p')
      status.id = 'newSheetStatus'
      status.setAttribute('role', 'status')
      $('newSheetClose').before(status)
    }
    status.textContent = message
    $('newSheetBody').inert = $('newSheetTabs').inert = launching
  }

  function checkHostReceipt() {
    if (launchId === null) return
    const receipt = state?.receipts?.find(item => item.id === launchId)
    if (!receipt) return
    launchId = null
    if (receipt.ok) hostEvent('created', receipt.detail === 'sent' ? undefined : receipt.detail)
    else {
      launching = false
      sheetStatus(receipt.detail || 'Could not start session')
    }
  }

  async function launchSession(path: string, payload: object, label: string) {
    if (launching) return
    if (host === 'new') {
      launching = true
      sheetStatus(label)
    } else {
      hideDialog($('newSheet'))
      toast(label)
    }
    try {
      const result = await api(path, payload)
      if (result.ok === false) throw new Error(result.error || 'Could not start session')
      if (host === 'new') {
        if (result.pane || typeof result.id !== 'number') hostEvent('created', result.pane)
        else {
          launchId = result.id
          checkHostReceipt()
        }
      }
      void refreshState()
    } catch (error) {
      launching = false
      if (host === 'new') sheetStatus(error.message || 'Could not start session')
      else toast('Could not start session', {bad: true})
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
    showDialog($('newSheet'))
    renderNewSheet()
    if (tab === 'spawn') {
      try {
        await refreshConfig()
        const profile = host === 'new' && params.get('profile')
        if (profile && !selectedHarnessManual && effectiveHarnessChoices().includes(profile)) {
          selectedHarness = profile
          selectedHarnessManual = true
          selectedNewMachine = '.'
          selectedNewMachineManual = true
          renderNewSheet()
        }
        if (!selectedNewMachineManual) {
          const dfltM = effectiveDefaultMachineScope()
          selectedNewMachine = dfltM || (knownMachines().length > 0 ? '.' : '')
        }
        await loadNewSheetFolders('')
      } catch {}
    } else {
      try {
        const [sess, stop] = await Promise.all([
          api('/api/sessions').catch(() => ({})),
          api('/api/stopped').catch(() => ({})),
        ])
        recentSessions = (sess.sessions || []).map(normSession)
        stoppedSessions = stop.stopped || stop.terminals || []
        renderNewSheet()
      } catch {}
    }
  }

  function renderNewSheet() {
    for (const b of $('newSheetTabs').querySelectorAll<HTMLElement>('button[data-newtab]')) {
      b.setAttribute('aria-pressed', String(b.dataset.newtab === newSheetTab))
    }
    const body = $('newSheetBody')
    if (newSheetTab === 'spawn') {
      const prevFolderQuery = body.querySelector?.<HTMLInputElement>('#nsFolderQuery')?.value || ''
      const prevPrompt = body.querySelector?.<HTMLInputElement>('#nsPrompt')?.value || ''
      const machines = knownMachines()
      const showMachines = machines.length > 0
      if (showMachines && !selectedNewMachine) {
        selectedNewMachine = effectiveDefaultMachineScope() || '.'
      } else if (!showMachines && selectedNewMachine === '.') {
        selectedNewMachine = ''
      }
      const mScope = selectedNewMachine
      const isRemoteNew = Boolean(mScope && mScope !== '.')
      const choices = harnessChoicesOn(mScope)
      if (!selectedHarness || !choices.includes(selectedHarness) || (isRemoteNew && !selectedHarnessManual)) {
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
          .map(
            (k) =>
              `<button type="button" class="pill" data-pick-harness="${esc(k)}" aria-pressed="${selectedHarness === k}">${harnessPillImg(k)}${esc(k)}</button>`,
          )
          .join('')}</div>
        <h3>Initial prompt (optional)</h3>
        <textarea class="field" id="nsPrompt" rows="2" placeholder="What should this agent work on?">${esc(prevPrompt)}</textarea>
        <button type="button" class="btn primary" id="nsStartBtn" style="width:100%;height:42px;margin-top:12px" ${selectedFolder ? '' : 'disabled'}>Start ${esc(selectedHarness)} session${mScope && mScope !== '.' ? ` on @${esc(mScope)}` : ''}</button>`

      requestAnimationFrame(syncSheetPills)
      const folderQueryEl = body.querySelector?.<HTMLInputElement>('#nsFolderQuery')
      const startBtnEl = body.querySelector?.<HTMLInputElement>('#nsStartBtn')
      folderQueryEl?.addEventListener('input', async (e) => {
        const seq = ++nsFoldersSeq
        const q = (e.target as HTMLInputElement).value
        try {
          const curScope = selectedNewMachine
          const mParam = curScope ? `&machine=${encodeURIComponent(curScope)}` : ''
          const res = await api(`/api/folders?q=${encodeURIComponent(q)}${mParam}`)
          if (seq !== nsFoldersSeq) return
          foldersCache = res.folders || []
          const foldersEl = body.querySelector?.<HTMLInputElement>('#nsFolders')
          if (foldersEl) ui.setList(foldersEl, renderFolderItems(foldersCache, q, curScope))
        } catch {}
      })
      if (startBtnEl) {
        startBtnEl.onclick = async () => {
          if (!selectedFolder) return
          const promptEl = body.querySelector?.<HTMLInputElement>('#nsPrompt')
          const text = (promptEl?.value || '').trim()
          const specStr = selectedHarness || effectiveDefaultHarness()
          const fm = pathMachine(selectedFolder)
          const parsed = splitHarnessSpec(specStr)
          const kind = parsed.kind
          const profile = fm && !selectedHarnessManual ? '' : parsed.profile
          const displaySpec = formatHarnessSpec(kind, profile)
          await launchSession('/api/spawn', {cwd: selectedFolder, kind, ...(profile ? {profile} : {}), text},
            `Starting ${displaySpec} in ${leaf(selectedFolder)}${fm ? ` on @${fm}` : ''}…`)
        }
      }
      return
    }

    // Resume Recent tab
    const prevResumeQuery = body.querySelector?.<HTMLInputElement>('#nsResumeQuery')?.value || ''
    const resumeMachines = [
      ...new Set(recentSessions.map((s) => s.machine || pathMachine(s.cwd)).filter(Boolean)),
    ].sort()
    if (
      selectedResumeMachine !== 'all' &&
      selectedResumeMachine !== 'local' &&
      !resumeMachines.includes(selectedResumeMachine)
    ) {
      selectedResumeMachine = 'all'
    }
    const renderResumeItems = (q) => {
      const needle = (q || '').trim().toLowerCase()
      const filtered = recentSessions
        .map((raw, idx) => ({s: normSession(raw), idx}))
        .filter(({s}) => {
          if (selectedResumeMachine === 'local' && s.machine) return false
          if (
            selectedResumeMachine !== 'all' &&
            selectedResumeMachine !== 'local' &&
            s.machine !== selectedResumeMachine
          )
            return false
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
          ({
            s,
            idx,
          }) => `<button type="button" class="folder-item" data-resume-idx="${idx}" style="flex-direction:row;align-items:center;gap:10px">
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
              .map(
                (m) =>
                  `<button type="button" class="pill" data-resume-machine="${esc(m)}" aria-pressed="${selectedResumeMachine === m}">@${esc(m)}</button>`,
              )
              .join('')}
          </div>`
        : ''
    body.innerHTML = `<h3>Recent sessions</h3>${
      recentSessions.length
        ? `${resumeFilterHtml}<input class="field" id="nsResumeQuery" placeholder="Search recent sessions, harnesses, folders, or @machine…" value="${esc(prevResumeQuery)}" autocomplete="off" style="margin-bottom:8px">
           <div class="folder-list" id="nsResumeList" style="max-height:340px">${renderResumeItems(prevResumeQuery)}</div>`
        : `<div class="empty"><b>No recent sessions</b>Finished Claude, Agy, Pi, and Codex sessions appear here to resume in one tap.</div>`
    }`
    requestAnimationFrame(syncSheetPills)
    const resumeQueryEl = body.querySelector?.('#nsResumeQuery')
    resumeQueryEl?.addEventListener('input', (e) => {
      const listEl = body.querySelector?.('#nsResumeList')
      if (listEl) ui.setList(listEl, renderResumeItems((e.target as HTMLInputElement).value))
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
        mScope && mScope !== '.' && !q
          ? `No indexed folders on @${esc(mScope)} yet — type a path like /Users/…`
          : 'No matching folders'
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

  function parseAskDirectives(raw: string) {
    return ui.parseAskDirectives(raw, DEFAULT_HARNESS_CHOICES)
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
    const payload: Record<string, string | string[]> = {text}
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
    } catch {
      return null
    } finally {
      image?.close?.()
    }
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
    const q = String(query || '')
      .trim()
      .toLowerCase()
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
    const q = String(query || '')
      .trim()
      .toLowerCase()
    const parsedM = parseAskDirectives($('askText')?.value || '').machine
    const effM = parsedM ? resolveDirectiveMachine(parsedM) : askMachine
    const isRemote = Boolean(effM && effM !== '.')
    const dflt = isRemote ? splitHarnessSpec(effectiveDefaultHarness()).kind : effectiveDefaultHarness()
    const choices = harnessChoicesOn(effM)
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
      const choices = harnessChoicesOn(askMachine)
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
      a.type === 'prompt' ? 'Send' : a.type === 'spawn' ? 'New session' : a.type === 'resume' ? 'Resume' : 'Run'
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
        const previews = await Promise.all(
          [...askImages].filter(([path]) => rawText.includes(path)).map(([, preview]) => preview),
        )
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
    if ((e.target as HTMLInputElement).closest?.('button')) e.preventDefault()
  })
  askTokens?.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLInputElement).closest?.('button')) e.preventDefault()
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
    if ((e.target as HTMLInputElement).closest?.('[data-ask-clear-machine]')) {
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
    if ((e.target as HTMLInputElement).closest?.('[data-ask-pick-machine]')) {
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
    if ((e.target as HTMLInputElement).closest?.('[data-ask-clear-harness]')) {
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
    if ((e.target as HTMLInputElement).closest?.('[data-ask-pick-harness]')) {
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
    if ((e.target as HTMLInputElement).closest<HTMLElement>('[data-ask-close]')) {
      if (askPickerMode || askAcItems.length > 0) {
        closeAskAutocomplete(true)
        scheduleAskCandidates()
      } else {
        clearAskCandidates()
      }
      return
    }
    const acRow = (e.target as HTMLInputElement).closest<HTMLElement>('[data-ask-ac]')
    if (acRow) {
      const idx = Number(acRow.dataset.askAc)
      const item = askAcItems[idx]
      if (item) applyAskAutocomplete(item, {keepFocus: true})
      return
    }
    const row = (e.target as HTMLInputElement).closest<HTMLElement>('[data-ask-cand]')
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
    const file = (e.target as HTMLInputElement).files?.[0]
    ;(e.target as HTMLInputElement).value = ''
    await attachAskImage(file)
  }
  askText.addEventListener('paste', (e) => {
    if (e.clipboardData?.getData('text/plain')) return
    const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    void (async () => {
      for (const file of files) await attachAskImage(file)
    })()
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
  if (document.documentElement.classList.contains('split-terminal')) {
    const hide = document.createElement('button')
    hide.type = 'button'
    hide.textContent = 'Hide preview'
    hide.onclick = () => closeSession()
    $('sMenu').prepend(hide)
  }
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
    themeName = (e.target as HTMLInputElement).value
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
  $('newSheetClose').onclick = () => host === 'new' ? hostBack() : hideDialog($('newSheet'))
  $('newSheet').addEventListener('click', (e) => {
    if (e.target === $('newSheet')) $('newSheetClose').click()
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
      navigator.clipboard
        .writeText(docReaderRawText)
        .then(done)
        .catch(() => {})
    }
  }
  window.addEventListener(
    'resize',
    () => {
      for (const f of $('shell')?.querySelectorAll?.<HTMLElement>('[data-reel-files]') || []) syncReelFades(f)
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

  document.addEventListener('focusout', (e) => {
    const input = e.target as HTMLInputElement
    const pid = input?.dataset?.feedDraft
    if (!pid) return
    const key = feedDraftKey(pid, feedCarouselIdx.get(pid) || 0)
    const keep = input.value || feedAttachments[key]?.length || feedDrafts[key]
    if (draftEvent(key, keep ? 'leave' : 'empty').pinned) return
    for (const el of input.closest('.reel')?.querySelectorAll<HTMLElement>('[data-draft-time]') || []) el.hidden = true
  })

  document.addEventListener('focusin', (e) => {
    const pid = (e.target as HTMLInputElement)?.dataset?.feedDraft
    if (pid) beginComment(pid)
  })

  document.addEventListener('input', (e) => {
    if ((e.target as HTMLInputElement)?.id === 'agentSearch') {
      searchQuery = (e.target as HTMLInputElement).value
      render()
    } else if ((e.target as HTMLInputElement)?.dataset?.feedDraft) {
      const pid = (e.target as HTMLInputElement).dataset.feedDraft
      const sidx = feedCarouselIdx.get(pid) || 0
      if (!draftTimes.has(feedDraftKey(pid, sidx))) beginComment(pid)
      feedDrafts[feedDraftKey(pid, sidx)] = (e.target as HTMLInputElement).value
      if (host === 'feed') saveFeedPosition()
    }
  })

  document.addEventListener('change', (e) => {
    const fileInp = (e.target as HTMLInputElement)?.closest?.<HTMLInputElement>('[data-feed-file]')
    if (!fileInp) return
    const postId = fileInp.dataset.feedFile
    const files = fileInp.files
    if (files && files.length) void attachImagesToFeedReply(postId, files)
    fileInp.value = ''
  })

  document.addEventListener('paste', (e) => {
    const inp = (e.target as HTMLInputElement)?.closest?.<HTMLInputElement>('[data-feed-draft]')
    if (!inp) return
    const items = Array.from(e.clipboardData?.items || [])
    const imgFiles = items
      .filter((it) => it.kind === 'file' && it.type?.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter(Boolean)
    if (!imgFiles.length) return
    e.preventDefault()
    void attachImagesToFeedReply(inp.dataset.feedDraft, imgFiles)
  })

  document.addEventListener('dragover', (e) => {
    const form = (e.target as HTMLInputElement)?.closest?.<HTMLElement>('[data-feed-reply-form]')
    if (!form) return
    e.preventDefault()
    form.classList?.add('drop-over')
  })

  document.addEventListener('dragleave', (e) => {
    const form = (e.target as HTMLInputElement)?.closest?.<HTMLElement>('[data-feed-reply-form]')
    if (form) form.classList?.remove('drop-over')
  })

  document.addEventListener('drop', (e) => {
    const form = (e.target as HTMLInputElement)?.closest?.<HTMLElement>('[data-feed-reply-form]')
    if (!form) return
    form.classList?.remove('drop-over')
    const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type?.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    void attachImagesToFeedReply(form.dataset.feedReplyForm, files)
  })

  document.addEventListener('submit', (e) => {
    const form = (e.target as HTMLInputElement)?.closest?.<HTMLElement>('[data-feed-reply-form]')
    if (!form) return
    e.preventDefault()
    const postId = form.dataset.feedReplyForm
    const inp = form.querySelector?.<HTMLInputElement>('[data-feed-draft]')
    const sidx = feedCarouselIdx.get(postId) || 0
    const text = inp ? inp.value : feedDrafts[feedDraftKey(postId, sidx)] || feedDrafts[postId] || ''
    if (inp && !form.classList?.contains('sheet-form')) inp.blur?.()
    void replyToFeedPost(postId, text)
  })

  document.addEventListener('keydown', (e) => {
    if (host && e.key === 'Escape' && !openPane && !e.defaultPrevented) {
      e.preventDefault()
      return hostBack()
    }
    if (reviewingPrompt !== null) return
    if (e.key === 'Escape' && docReaderOpen) {
      closeDocReader()
      return
    }
    if (e.key === 'Escape' && !$('mediaLightbox').hidden) {
      closeMediaLightbox()
      return
    }
    const target = e.target as HTMLElement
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
        const track = $('shell')?.querySelector?.<HTMLElement>('#feedTrack')
        const activeReel =
          track?.querySelector?.<HTMLElement>(
            `.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`,
          ) || track?.querySelector?.<HTMLElement>('.reel')
        const pid = activeReel?.dataset?.postId
        if (pid) {
          e.preventDefault()
          void openFeedPostAuthor(pid)
          return
        }
      }
      if (e.key === 'c' || e.key === 'C') {
        const track = $('shell')?.querySelector?.<HTMLElement>('#feedTrack')
        const activeReel =
          track?.querySelector?.<HTMLElement>(
            `.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`,
          ) || track?.querySelector?.<HTMLElement>('.reel')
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
        const track = $('shell')?.querySelector?.<HTMLElement>('#feedTrack')
        const activeReel =
          track?.querySelector?.<HTMLElement>(
            `.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`,
          ) || track?.querySelector?.<HTMLElement>('.reel')
        const postId = activeReel?.dataset?.postId || ''
        const idx = feedCarouselIdx.get(postId) || 0
        const slide = activeReel?.querySelectorAll?.<HTMLElement>('.feed-slide')?.[idx]
        const vid = slide?.querySelector?.<HTMLMediaElement>('video')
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
        const track = $('shell')?.querySelector?.<HTMLElement>('#feedTrack')
        const activeReel =
          track?.querySelector?.<HTMLElement>(
            `.reel[data-reel-id="${CSS.escape ? CSS.escape(feedActiveReelId) : feedActiveReelId}"]`,
          ) || track?.querySelector?.<HTMLElement>('.reel')
        const car = activeReel?.querySelector?.<HTMLElement>('[data-feed-carousel]')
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
      if (e.key === ' ' && toggleFeedPlayback()) {
        e.preventDefault()
        return
      }
    }
    if (e.key !== 'Enter' && e.key !== ' ') return
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
    const row = target.closest?.<HTMLElement>('.row[data-open]')
    if (row && row === target) {
      e.preventDefault()
      openSession(row.dataset.open)
    }
  })

  document.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement
    const link = target.closest<HTMLAnchorElement>('a.md-link')
    if (link) {
      // DOMPurify strips target. Restore it only on web links, and leave
      // modified clicks to the browser without activating the surrounding row.
      if (!/^https?:$/i.test(link.protocol)) {
        e.preventDefault()
        return
      }
      link.rel = 'noopener noreferrer'
      link.target = androidShell ? '_self' : '_blank'
      return
    }
    if (
      activeTab === 'feed' &&
      document.activeElement?.closest?.<HTMLElement>('[data-feed-reply-form]') &&
      !target?.closest?.<HTMLElement>('[data-feed-reply-form]')
    ) {
      ;(document.activeElement as HTMLElement).blur?.()
    }
    if (!target.closest<HTMLElement>('#sMenu') && !target.closest<HTMLElement>('#sMore')) {
      $('sMenu').hidden = true
      disarmMenuClose()
    }
    if (!target.closest<HTMLElement>('#sSwitcher') && !target.closest<HTMLElement>('#sTitleBtn'))
      $('sSwitcher').hidden = true
    if (
      (askPickerMode || askAcItems.length > 0) &&
      !target.closest<HTMLElement>('#askLive') &&
      !target.closest<HTMLElement>('#askMachineBtn') &&
      !target.closest<HTMLElement>('#askTokens') &&
      !target.closest<HTMLElement>('#ask')
    ) {
      closeAskAutocomplete(true)
      scheduleAskCandidates()
    }

    const closeBtn = target.closest<HTMLElement>('[data-close-pane]')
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
    const tabBtn = target.closest<HTMLElement>('[data-tab]')
    if (tabBtn) {
      switchTab(tabBtn.dataset.tab)
      return
    }

    // Feed actions
    const fAttach = target.closest<HTMLElement>('[data-feed-attach]')
    if (fAttach) {
      const form = fAttach.closest?.<HTMLElement>('[data-feed-reply-form]')
      form?.querySelector?.<HTMLInputElement>('[data-feed-file]')?.click?.()
      return
    }
    const fRmAttach = target.closest<HTMLElement>('[data-feed-rm-attach]')
    if (fRmAttach) {
      const pid = fRmAttach.dataset.feedRmAttach
      const idx = Number(fRmAttach.dataset.attachIdx)
      const key = feedDraftKey(pid, feedCarouselIdx.get(pid) || 0)
      if (Array.isArray(feedAttachments[key]) && Number.isFinite(idx)) {
        feedAttachments[key].splice(idx, 1)
        if (feedAttachments[key].length === 0) delete feedAttachments[key]
        if (host === 'feed') saveFeedPosition()
        render(true)
      }
      return
    }
    if (target.closest<HTMLElement>('[data-toggle-hud]')) {
      feedHudHidden = !feedHudHidden
      syncFeedHudClass()
      return
    }
    if (target.closest<HTMLElement>('[data-refresh-feed]')) {
      void refreshFeed()
      return
    }
    const fJump = target.closest<HTMLElement>('[data-jump-slide]')
    if (fJump) {
      const reel = fJump.closest?.<HTMLElement>('.reel')
      const car = reel?.querySelector?.<HTMLElement>('[data-feed-carousel]')
      const next = Number(fJump.dataset.jumpSlide) || 0
      if (car && car.clientWidth > 0) {
        car.scrollTo?.({left: next * car.clientWidth, behavior: 'smooth'})
      }
      const seconds = Number(fJump.dataset.jumpMs) / 1000
      const media = reel?.querySelectorAll<HTMLElement>('.feed-slide')[next]?.querySelector<HTMLMediaElement>('video, audio')
      if (media && Number.isFinite(seconds)) pauseForComment(media)
      if (reel) syncReelActiveSlideUi(reel, next)
      if (media && Number.isFinite(seconds)) media.currentTime = seconds
      return
    }
    if (target.closest('[data-feed-prompts]')) {
      const request = state?.inbox.find(asks)
      if (request) reviewPrompt(request.id)
      return
    }
    if (target.closest('[data-feed-new], [data-feed-top]')) {
      const notices = target.closest('[data-feed-new]') ? readingOrder.arrivals : null
      const id = [...renderedReels.keys()].find(key => !notices || notices.has(key))
      const track = $('shell')?.querySelector<HTMLElement>('#feedTrack')
      if (!track || !id || isActiveFeedVideoFullscreen()) return
      cancelFeedScrollRestore()
      cancelFeedFullscreenGrace()
      advanceFeed(id)
      alignTrackToActiveReel(track)
      updateFeedPlayback(track)
      return
    }
    const fStep = target.closest<HTMLElement>('[data-reel-step]')
    if (fStep) {
      stepReel(Number(fStep.dataset.reelStep) || 1)
      return
    }
    const fStory = target.closest<HTMLElement>('[data-story-idx]')
    if (fStory) {
      const reel = fStory.closest?.<HTMLElement>('.reel')
      const car = reel?.querySelector?.<HTMLElement>('[data-feed-carousel]')
      const next = Number(fStory.dataset.storyIdx) || 0
      if (car && car.clientWidth > 0) {
        car.scrollTo?.({left: next * car.clientWidth, behavior: 'smooth'})
      }
      if (reel) syncReelActiveSlideUi(reel, next)
      return
    }
    if (target.closest('[data-feed-play]')) {
      toggleFeedPlayback()
      return
    }
    const fMute = target.closest<HTMLElement>('[data-reel-mute]')
    if (fMute) {
      feedMuted = !feedMuted
      syncFeedMuteUi()
      return
    }
    const fExpandMedia = target.closest<HTMLElement>('[data-reel-expand-media]')
    if (fExpandMedia) {
      const reel = fExpandMedia.closest?.<HTMLElement>('.reel')
      const postId = fExpandMedia.dataset.reelExpandMedia || ''
      const idx = feedCarouselIdx.get(postId) || 0
      const slide = reel?.querySelectorAll?.<HTMLElement>('.feed-slide')?.[idx]
      const vid = slide?.querySelector?.<HTMLMediaElement>('video')
      if (vid) {
        enterFeedVideoFullscreen(vid, reel, idx)
      } else if (slide?.dataset?.slideSrc) {
        openMediaLightbox(slide.dataset.slideSrc, slide.dataset.slideLabel || '')
      }
      return
    }
    const fBack = target.closest<HTMLElement>('[data-feed-back]')
    if (fBack) {
      exitFeedToLastTab()
      return
    }
    const fCloseComments = target.closest<HTMLElement>('[data-close-comments]')
    if (fCloseComments) {
      feedRepliesOpen.clear()
      syncFeedCommentsUi()
      return
    }
    const fFocusSheetReply = target.closest<HTMLElement>('[data-focus-sheet-reply]')
    if (fFocusSheetReply) {
      const sheet = fFocusSheetReply.closest?.<HTMLElement>('.reel-comments-sheet')
      sheet?.querySelector?.<HTMLInputElement>('[data-feed-draft]')?.focus?.()
      return
    }
    const fThread = target.closest<HTMLElement>('[data-reel-thread]')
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
    const docBtn = target.closest<HTMLElement>('[data-read-doc]')
    if (docBtn) {
      e.stopPropagation?.()
      const docPath = docBtn.dataset.readDoc || ''
      const docMach =
        docBtn.dataset.docMachine ??
        docBtn.closest?.<HTMLElement>('.reel')?.dataset?.postMachine ??
        $('docReader')?.dataset?.docMachine ??
        ''
      const docLabel = docBtn.dataset.docLabel || docPath
      if (docPath) void openDocReader(docPath, docMach, docLabel)
      return
    }
    const fExp = target.closest<HTMLElement>('[data-feed-expand]')
    if (fExp) {
      const id = fExp.dataset.feedExpand
      if (feedExpanded.has(id)) feedExpanded.delete(id)
      else feedExpanded.add(id)
      render(true)
      return
    }
    const lbImg = target.closest<HTMLElement>('[data-lightbox-src]')
    if (lbImg) {
      openMediaLightbox(lbImg.dataset.lightboxSrc, lbImg.dataset.lightboxCap || '')
      return
    }
    const fOpen = target.closest<HTMLElement>('[data-feed-open]')
    if (fOpen) {
      void openFeedPostAuthor(fOpen.dataset.feedOpen)
      return
    }
    const fChoice = target.closest<HTMLElement>('[data-feed-choice]')
    if (fChoice) {
      const id = fChoice.dataset.feedChoice
      const key = fChoice.dataset.choiceKey || ''
      const label = fChoice.dataset.choiceLabel || key
      void replyToFeedPost(id, label, key)
      return
    }
    // Terminal size-pill actions
    if (target.closest<HTMLElement>('[data-term-take]')) {
      termCtrl?.takeSize()
      return
    }
    if (target.closest<HTMLElement>('[data-term-release]')) {
      termCtrl?.releaseSize()
      return
    }
    if (target.closest<HTMLElement>('[data-term-scale]')) {
      scaleObserver = !scaleObserver
      store.set('reflex.scaleObs', scaleObserver ? '1' : '0')
      termCtrl?.setScaleObserver(scaleObserver)
      return
    }

    // Session switcher
    const swBtn = target.closest<HTMLElement>('[data-switch-pane]')
    if (swBtn) {
      $('sSwitcher').hidden = true
      openSession(swBtn.dataset.switchPane)
      return
    }

    // Filters & search clear
    if (target.closest<HTMLElement>('[data-clear-search]')) {
      searchQuery = ''
      render()
      $('agentSearch')?.focus()
      return
    }
    const fh = target.closest<HTMLElement>('[data-fharness]')
    if (fh) {
      filterHarness =
        filterHarness === fh.dataset.fharness && fh.dataset.fharness !== 'all' ? 'all' : fh.dataset.fharness
      render()
      return
    }
    const fm = target.closest<HTMLElement>('[data-fmachine]')
    if (fm) {
      filterMachine =
        filterMachine === fm.dataset.fmachine && fm.dataset.fmachine !== 'all' ? 'all' : fm.dataset.fmachine
      render()
      return
    }
    const fs = target.closest<HTMLElement>('[data-fstatus]')
    if (fs) {
      filterStatus = filterStatus === fs.dataset.fstatus ? 'all' : fs.dataset.fstatus
      render()
      return
    }

    // New Session / Resume sheet
    if (target.closest<HTMLElement>('[data-new-session]')) {
      void openNewSheet('spawn')
      return
    }
    const nt = target.closest<HTMLElement>('[data-newtab]')
    if (nt) {
      void openNewSheet(nt.dataset.newtab)
      return
    }
    const pm = target.closest<HTMLElement>('[data-pick-machine]')
    if (pm) {
      selectedNewMachine = pm.dataset.pickMachine
      selectedNewMachineManual = true
      selectedFolder = ''
      foldersCache = []
      const prevQ = $('newSheetBody').querySelector?.<HTMLInputElement>('#nsFolderQuery')?.value || ''
      renderNewSheet()
      void loadNewSheetFolders(prevQ)
      return
    }
    const rm = target.closest<HTMLElement>('[data-resume-machine]')
    if (rm) {
      selectedResumeMachine = rm.dataset.resumeMachine
      renderNewSheet()
      return
    }
    const pf = target.closest<HTMLElement>('[data-pick-folder]')
    if (pf) {
      selectedFolder = pf.dataset.pickFolder
      renderNewSheet()
      return
    }
    const ph = target.closest<HTMLElement>('[data-pick-harness]')
    if (ph) {
      selectedHarness = ph.dataset.pickHarness
      selectedHarnessManual = true
      renderNewSheet()
      return
    }
    const ri = target.closest<HTMLElement>('[data-resume-idx]')
    if (ri) {
      const raw = recentSessions[Number(ri.dataset.resumeIdx)]
      const s = raw ? normSession(raw) : null
      if (s) {
        await launchSession('/api/resume', {
          cwd: s.cwd,
          kind: s.kind,
          profile: s.profile || '',
          session: s.session,
          label: s.title || leaf(s.cwd),
        }, `Resuming ${s.title || leaf(s.cwd)}${s.machine ? ` on @${s.machine}` : ''}…`)
      }
      return
    }

    // Desktops (Voxl) actions
    if (target.closest<HTMLElement>('[data-refresh-desktops]')) {
      void refreshDesktops()
      return
    }
    const control = target.closest<HTMLElement>('[data-cua-action]')
    if (control) {
      const {cuaMachine: machine, cuaId: id, cuaAction: action} = control.dataset
      if (!machine || !id || !action) return
      if (action === 'pause') void startDesktop(machine, {takeover: id})
      else void api('/api/desktops/control', {machine, id, action}).then(res => {
        if (!res.ok) toast(res.error || 'Control state changed', {bad: true})
      }).catch(() => toast('Desktop unavailable', {bad: true})).finally(() => refreshDesktops(true))
      return
    }
    const streamBtn = target.closest<HTMLElement>('[data-stream]')
    if (streamBtn) {
      void startDesktop(streamBtn.dataset.stream, {readOnly: streamBtn.dataset.streamMode === 'ro'})
      return
    }
    const streamRo = target.closest<HTMLElement>('[data-stream-ro]')
    if (streamRo) {
      void startDesktop(streamRo.dataset.streamRo, {readOnly: true})
      return
    }
    const streamStop = target.closest<HTMLElement>('[data-stream-stop]')
    if (streamStop) {
      void stopDesktop(streamStop.dataset.streamStop)
      return
    }
    const permBtn = target.closest<HTMLElement>('[data-perm-machine]')
    if (permBtn) {
      void openMacPermissions(permBtn.dataset.permMachine, permBtn.dataset.permPane)
      return
    }

    // Stream Quality & Encoder controls
    const dsProf = target.closest<HTMLElement>('[data-ds-profile]')
    if (dsProf) {
      void saveDesktopSettings({profile: dsProf.dataset.dsProfile})
      return
    }
    const dsTog = target.closest<HTMLElement>('[data-ds-toggle]')
    if (dsTog && desktopSettings) {
      const key = dsTog.dataset.dsToggle
      void saveDesktopSettings({[key]: !desktopSettings[key]})
      return
    }
    const advBtn = target.closest<HTMLElement>('[data-ds-adv-toggle]')
    if (advBtn) {
      desktopAdvOpen = !desktopAdvOpen
      advBtn.setAttribute('aria-expanded', String(desktopAdvOpen))
      const advBody = advBtn.parentElement?.querySelector<HTMLElement>('[data-ds-adv-body]')
      if (advBody) advBody.hidden = !desktopAdvOpen
      else render(true)
      return
    }

    // Inbox & Agent actions
    const act = target.closest<HTMLElement>('[data-dismiss],[data-item],[data-open],[data-clearall]')
    if (!act) return
    if (act.dataset.dismiss) {
      e.stopPropagation()
      const id = Number(act.dataset.dismiss)
      if (state) state.inbox = state.inbox.filter((i) => i.id !== id)
      render()
      await api('/api/dismiss', {item: id}).catch(() => {})
      void refreshState()
    } else if (act.dataset.item) {
      await api('/api/answer', {
        item: Number(act.dataset.item),
        key: act.dataset.key,
        pane: act.dataset.pane || '',
      }).catch(() => {})
      void refreshState()
    } else if (act.hasAttribute('data-clearall')) {
      const ids = (state?.inbox || []).filter((i) => !asks(i)).map((i) => i.id)
      if (state) state.inbox = state.inbox.filter(asks)
      render()
      await Promise.allSettled(ids.map((item) => api('/api/dismiss', {item})))
      void refreshState()
    } else if (act.dataset.open) {
      if (reviewingPrompt !== null) reviewPrompt(null)
      openSession(act.dataset.open)
    }
  })

  $('shell').addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement
    if (!el || !el.closest?.<HTMLElement>('[data-desk-settings]')) return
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

  // Hash routing (#feed, #desktops, #desktop/<machine>)
  function handleHash() {
    if (!authed) return
    const h = location.hash
    if (host) {
      if (host === 'desktops' && h.startsWith('#desktop/')) {
        const rawSeg = h.slice('#desktop/'.length)
        if (rawSeg) {
          history.replaceState(null, '', '#desktops')
          openDesktopDeepLink(rawSeg)
        }
      }
      return
    }
    if (terminalOnly) {
      let pane = ''
      if (h.startsWith(terminalPrefix)) {
        try {
          pane = decodeURIComponent(h.slice(terminalPrefix.length))
        } catch {
          // A malformed host route closes the preview.
        }
      }
      if (!pane && openPane) closeSession()
      else if (!pane) reportTerminalPane('')
      else if (pane !== openPane) openSession(pane)
      return
    }
    if (h === '#feed') {
      switchTab('feed')
    } else if (h === '#desktops') {
      switchTab('desktops')
    } else if (h.startsWith('#desktop/')) {
      const rawSeg = h.slice('#desktop/'.length)
      if (rawSeg) {
        history.replaceState(null, '', '#desktops')
        openDesktopDeepLink(rawSeg)
      }
    }
  }
  window.addEventListener('hashchange', handleHash)

  function updatePageVisibility() {
    observeFeedPost()
    if (pageHidden() && !isActiveFeedVideoFullscreen()) playback.release()
    if (pageHidden() && host === 'feed') saveFeedPosition()
    if (!pageHidden() && authed) {
      void refreshState()
      if (!embedded || host === 'new') void refreshConfig()
      connectStateWs()
      if (activeTab === 'feed') {
        updateFeedPlayback($('shell')?.querySelector?.<HTMLElement>('#feedTrack'))
        void refreshFeed(true)
      }
      if (activeTab === 'desktops') void refreshDesktops(true)
    }
  }
  document.addEventListener('visibilitychange', updatePageVisibility)
  if (host === 'feed' || host === 'desktops') {
    window.reflexSetPageVisible = (visible) => {
      if (window.reflexPageVisible === visible) return
      window.reflexPageVisible = visible
      if (visible) {
        // Back ends a presentation. The paired document survives for re-entry.
        exited = false
        syncViewport()
      } else {
        stateWs?.close()
      }
      if (activeTab === host) updatePageVisibility()
    }
  }

  // ---------- Boot ----------
  async function boot() {
    loadFeedPosition()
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
      if (host) {
        if (host === 'palette') {
          commandPalette = mountReflexPalette({
            api, esc, leaf, normSession, machineOf, pathMachine, harnessLogoTile, splitHarnessSpec,
            machines: knownMachines, choices: harnessChoicesOn, config: () => serverConfig,
            agents: () => state?.agents || [], receipts: () => state?.receipts || [],
            uploadImageFile, askPreview, refreshState, hostEvent,
          })
          void refreshConfig().then(() => commandPalette?.configure(effectiveDefaultMachineScope()))
        } else if (host === 'new') void openNewSheet()
        else switchTab(host)
        hostEvent('ready')
      } else if (!terminalOnly) {
        if (alertsEnabled) void setAlerts(true, true)
        void refreshConfig()
        void refreshFeed(true)
        void refreshDesktops(true)
      }
      handleHash()
      if (pendingDesktopOpen) openDesktopDeepLinkInternal(pendingDesktopOpen, true)
    } else if (embedded) {
      hostEvent('exit')
      return
    }
    // Gentle fallback poll when WS is down
    setInterval(() => {
      if (stateWs?.readyState === WebSocket.OPEN && Date.now() - stateReceived > 12000) stateWs.close()
      if (window.reflexPageVisible !== false && authed && (!stateWs || stateWs.readyState !== WebSocket.OPEN)) {
        void refreshState()
      }
    }, 8000)
  }

  void boot()
}
