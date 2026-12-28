// Real-time WebSocket terminal controller (/ws/term) backed by xterm.js 6.0.
//
// Zero-flicker multi-viewer size ownership:
//   - Strictly follows server-authoritative `{type:'state', owner, ptyCols, ptyRows, gen, macOpen}`
//   - Uses `replay-start` / `replay-end` + xterm write-callback fencing so terminal
//     query replies (DA1/DA2/CPR/OSC) emitted while draining replay NEVER bounce size
//   - Never sends `resize` while observing another viewer (`owner !== 'phone'`)
//   - When observing a wider Mac window (`owner === 'other'`), scales the crisp
//     xterm canvas cleanly to fit the viewport width (with toggleable 1:1 pan)
//     and floats a non-layout-shifting overlay pill (`Mac · C×R [Fit to phone]`)
//
// World-class mobile touch ergonomics:
//   - Smooth 1-finger vertical scroll with inertia (normal buffer scrollback OR SGR wheel in TUIs)
//   - Horizontal pan when viewing an unscaled wider PTY
//   - Long-press (380ms) + drag cell selection with automatic clipboard copy on release
//   - Single tap URL open OR SGR mouse click in mouse-reporting TUIs
//   - 2-finger pinch-to-zoom font size
//   - Screen Wake Lock while viewing

;(() => {
  // Keep the same event interface as a terminal WebSocket. A one-use
  // capability binds two ordered WebTransport streams. No input is
  // accepted until the daemon has redeemed it and returned READY.
  let relayDisabled = false
  function terminalSocket(url, token, controller) {
    if (
      relayDisabled ||
      !window.isSecureContext ||
      typeof WebTransport !== 'function' ||
      Date.now() < (controller._quicRetry || 0)
    )
      return new WebSocket(url)
    const socket = new EventTarget() as WebSocket & {readyState: number}
    socket.readyState = 0
    const abort = new AbortController()
    let transport,
      writer,
      deadline,
      heartbeat,
      pending = 0
    let last = Date.now(),
      usedResume = false,
      renewAt = 0
    const wake = () => {
      clearInterval(heartbeat)
      if (document.hidden || socket.readyState !== 1) return
      last = Date.now()
      renewAt = 0
      heartbeat = setInterval(() => {
        if (Date.now() - last > 8000) fail()
        else if (write(new Uint8Array(4))) renew()
      }, 2000)
    }
    socket.close = () => {
      if (socket.readyState === 3) return
      socket.readyState = 3
      clearTimeout(deadline)
      clearInterval(heartbeat)
      document.removeEventListener('visibilitychange', wake)
      abort.abort()
      try {
        transport?.close()
      } catch {}
      queueMicrotask(() => socket.dispatchEvent(new Event('close')))
    }
    const fail = () => {
      if (socket.readyState === 3) return
      if (socket.readyState === 0 ? !usedResume : !controller._resume || controller._resume.until <= Date.now()) {
        controller._quicRetry = Date.now() + 30000
      }
      if (socket.readyState === 0) {
        socket.close()
        if (controller.ws === socket) {
          controller.ws = null
          controller._connect()
        }
      } else socket.close()
    }
    function write(bytes) {
      if (pending + bytes.length > 2 ** 21) {
        fail()
        return false
      }
      pending += bytes.length
      writer.write(bytes).then(() => {
        pending -= bytes.length
      }, fail)
      return true
    }
    socket.send = (text: string) => {
      if (socket.readyState !== 1) throw Error('terminal is disconnected')
      const body = new TextEncoder().encode(text)
      if (body.length > 2 ** 20) throw Error('input too large')
      const packet = new Uint8Array(body.length + 4)
      new DataView(packet.buffer).setUint32(0, body.length)
      packet.set(body, 4)
      if (!write(packet)) throw Error('terminal queue full')
    }
    const renew = () => {
      if (Date.now() < renewAt) return
      renewAt = Date.now() + 10000
      try {
        socket.send('{"type":"renew"}')
      } catch {
        fail()
      }
    }
    async function start() {
      const target = new URL(url)
      target.searchParams.delete('t')
      let offer = controller._resume
      controller._resume = null
      if (!offer || offer.pane !== controller.pane || offer.until <= Date.now() || offer.query !== target.search) {
        const response = await fetch(target.pathname + target.search, {
          method: 'POST',
          signal: abort.signal,
          redirect: 'error',
          headers: token ? {Authorization: 'Bearer ' + token} : {},
        })
        if (response.status === 204) relayDisabled = true
        if (response.status !== 200) return fail()
        clearTimeout(deadline)
        deadline = setTimeout(fail, 1800)
        offer = await response.json()
      } else usedResume = true
      const {ticket, endpoint} = offer
      if (abort.signal.aborted) return
      transport = new WebTransport(endpoint, {allowPooling: false})
      transport.closed.then(fail, fail)
      await transport.ready
      writer = (await transport.createUnidirectionalStream()).getWriter()
      await writer.write(new TextEncoder().encode(ticket))
      const {value: stream} = await transport.incomingUnidirectionalStreams.getReader().read()
      if (!stream) return fail()
      const reader = stream.getReader()
      let chunk = new Uint8Array(),
        offset = 0
      async function read(n: number) {
        const result = new Uint8Array(n)
        // A frame spans arbitrary chunks. Consume the current bytes before
        // requesting more from the same ordered reader.
        let pos = 0
        while (pos < n) {
          if (offset === chunk.length) {
            const {value, done} = await reader.read()
            if (done) throw Error('terminal stream ended')
            chunk = value
            offset = 0
          }
          const count = Math.min(n - pos, chunk.length - offset)
          result.set(chunk.subarray(offset, offset + count), pos)
          pos += count
          offset += count
        }
        return result
      }
      if ((await read(1))[0] !== 82 || abort.signal.aborted) return fail()
      clearTimeout(deadline)
      socket.readyState = 1
      wake()
      document.addEventListener('visibilitychange', wake)
      socket.dispatchEvent(new Event('open'))
      if (abort.signal.aborted) return
      if (!document.hidden) renew()
      while (!abort.signal.aborted) {
        const header = new DataView((await read(4)).buffer).getUint32(0)
        const size = header & 0x7fffffff
        if (size > 8 << 20) throw Error('terminal frame too large')
        const body = await read(size)
        if (abort.signal.aborted) return
        last = Date.now()
        if (!header) continue
        const data = header >>> 31 ? body.buffer : new TextDecoder().decode(body)
        if (typeof data === 'string' && data.startsWith('{"type":"resume",')) {
          const offer = JSON.parse(data)
          if (offer.endpoint === endpoint && controller.ws === socket) {
            const query = new URL(target.href)
            query.searchParams.set('cols', String(offer.cols))
            query.searchParams.set('rows', String(offer.rows))
            controller._resume = {
              ticket: offer.ticket,
              endpoint,
              pane: controller.pane,
              query: query.search,
              until: Date.now() + 30000,
            }
          }
        } else socket.dispatchEvent(new MessageEvent('message', {data}))
        write(new Uint8Array(4).fill(255))
      }
    }
    deadline = setTimeout(fail, 1800)
    start().catch(fail)
    return socket
  }

  // Disposable patches travel separately. Input, replay
  // fences, snapshots, repairs and acknowledgments stay on the primary.
  async function openQuic(endpoint, ticket, lane, deliver) {
    const transport = new WebTransport(endpoint, {requireUnreliable: true, allowPooling: false})
    lane.close = () => {
      try {
        transport.close()
      } catch {}
    }
    transport.closed.then(lane.ended, lane.ended)
    const deadline = setTimeout(lane.close, 1500)
    try {
      await transport.ready
      const stream = await transport.createUnidirectionalStream()
      const writer = stream.getWriter()
      lane.committed = true
      await writer.write(new TextEncoder().encode(ticket))
      await writer.close()
    } finally {
      clearTimeout(deadline)
    }

    const datagrams = transport.datagrams.readable.getReader()
    const streams = transport.incomingUnidirectionalStreams.getReader()
    const emit = (bytes) =>
      deliver({
        data:
          bytes[0] === 123
            ? new TextDecoder().decode(bytes)
            : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      })
    async function pump(reader, reliable) {
      for (;;) {
        const {value, done} = await reader.read()
        if (done) return
        if (!reliable) emit(value)
        else {
          const chunks = []
          let length = 0
          const stream = value.getReader()
          const timer = setTimeout(lane.close, 3000)
          try {
            for (;;) {
              const part = await stream.read()
              if (part.done) break
              length += part.value.byteLength
              if (length > 8 * 1024 * 1024) throw Error('oversized paint')
              chunks.push(part.value)
            }
          } finally {
            clearTimeout(timer)
          }
          const bytes = new Uint8Array(length)
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          }
          emit(bytes)
        }
      }
    }
    try {
      await Promise.race([pump(datagrams, false), pump(streams, true)])
    } finally {
      lane.close()
    }
  }

  const QUERY_REPLY_RE =
    /^(?:\x1b\[[?>=]?[0-9;]*[cRn]|(?:\x1b\[[0-9;]+R)+|\x1b\]1[012];[^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[?>]?[0-9;]*\$y|\x1bP[01]\+r[^\x1b]*\x1b\\|\x1b\[[?>]?[0-9;]*u)$/


  const TERM_FONT_FAMILY =
    '"Reflex Mono", "Reflex Symbols", "Reflex Nerd Symbols", "Geist Mono", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Monaco, monospace'

  function hasNerdPuaBytes(bytes) {
    // BMP Private Use Area U+E000..U+F8FF encodes in UTF-8 as:
    //   0xEE 0x80..0xBF 0x80..0xBF  (U+E000..U+EFFF)
    //   0xEF 0x80..0xA3 0x80..0xBF  (U+F000..U+F8FF)
    for (let i = 0; i + 2 < bytes.length; i++) {
      const b0 = bytes[i]
      if (b0 === 0xee) {
        const b1 = bytes[i + 1]
        const b2 = bytes[i + 2]
        if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) return true
      } else if (b0 === 0xef) {
        const b1 = bytes[i + 1]
        const b2 = bytes[i + 2]
        if (b1 >= 0x80 && b1 <= 0xa3 && (b2 & 0xc0) === 0x80) return true
      }
    }
    return false
  }

  function isQueryReply(data) {
    return typeof data === 'string' && data.length > 1 && data.charCodeAt(0) === 0x1b && QUERY_REPLY_RE.test(data)
  }

  function parseHexRgb(hex) {
    if (typeof hex !== 'string' || hex.length < 7 || hex[0] !== '#') return null
    const n = parseInt(hex.slice(1, 7), 16)
    if (Number.isNaN(n)) return null
    return {r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255}
  }

  function rgbToHex(r, g, b) {
    const h = (v) =>
      Math.max(0, Math.min(255, v | 0))
        .toString(16)
        .padStart(2, '0')
    return `#${h(r)}${h(g)}${h(b)}`
  }

  function ansi256ToRgb(code, pal) {
    if (code >= 0 && code < 16) {
      return parseHexRgb(pal[code]) || {r: 128, g: 128, b: 128}
    }
    if (code >= 16 && code <= 231) {
      const idx = code - 16
      const r = Math.floor(idx / 36)
      const g = Math.floor((idx % 36) / 6)
      const b = idx % 6
      const map = (v) => (v === 0 ? 0 : 55 + v * 40)
      return {r: map(r), g: map(g), b: map(b)}
    }
    if (code >= 232 && code <= 255) {
      const v = 8 + (code - 232) * 10
      return {r: v, g: v, b: v}
    }
    return null
  }

  function rgbLum(c) {
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255
  }

  function hexThemeToXterm(themeTuple) {
    const pal = themeTuple[2].split(' ')
    const isLight = (() => {
      const n = parseInt(themeTuple[0].slice(1), 16)
      return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6
    })()
    return {
      background: themeTuple[0],
      foreground: themeTuple[1],
      cursor: themeTuple[1],
      cursorAccent: themeTuple[0],
      selectionBackground: isLight ? 'rgba(59,108,246,0.22)' : 'rgba(122,162,247,0.32)',
      scrollbarSliderBackground: 'rgba(0,0,0,0)',
      scrollbarSliderHoverBackground: 'rgba(0,0,0,0)',
      scrollbarSliderActiveBackground: 'rgba(0,0,0,0)',
      black: pal[0],
      red: pal[1],
      green: pal[2],
      yellow: pal[3],
      blue: pal[4],
      magenta: pal[5],
      cyan: pal[6],
      white: pal[7],
      brightBlack: pal[8],
      brightRed: pal[9],
      brightGreen: pal[10],
      brightYellow: pal[11],
      brightBlue: pal[12],
      brightMagenta: pal[13],
      brightCyan: pal[14],
      brightWhite: pal[15],
    }
  }

  class ReflexTerminal {
    declare stageEl: TerminalOptions['stageEl']
    declare mountEl: TerminalOptions['mountEl']
    declare touchEl: TerminalOptions['touchEl']
    declare onStateChange: TerminalOptions['onStateChange']
    declare onConnectionChange: TerminalOptions['onConnectionChange']
    declare onToast: TerminalOptions['onToast']
    declare onFontSizeChange: TerminalOptions['onFontSizeChange']
    declare onScrollStateChange: TerminalOptions['onScrollStateChange']
    declare onRequestKeyboard: TerminalOptions['onRequestKeyboard']
    declare getStreamMode: TerminalOptions['getStreamMode']
    declare getToken: TerminalOptions['getToken']
    declare getThemeTuple: TerminalOptions['getThemeTuple']
    declare fontSize: number
    declare lineHeight: number
    declare scaleObserver: boolean
    declare optimisticEchoEnabled: boolean
    declare isRemoteHost: boolean
    declare _cursorHidden: boolean
    declare _hasOutput: boolean
    declare _echoEl: HTMLElement
    declare _cancelEchoHandoff?: () => void
    declare _echo: EchoController
    declare pane: string
    declare ws: WebSocket
    declare reconnectTimer: number
    declare reconnectDelay: number
    declare pingTimer: number
    declare resizeTimer: number
    declare closed: boolean
    declare connected: boolean
    declare owner: string
    declare mode: string
    declare ptyCols: number
    declare ptyRows: number
    declare gen: number
    declare macOpen: boolean
    declare inReplay: boolean
    declare replaySeq: number
    declare currentScale: number
    declare panX: number
    declare maxPanX: number
    declare pointers: Map<number, {x: number; y: number; t: number}>
    declare gesture: {
      mode: string
      x0?: number
      y0?: number
      lastX?: number
      lastY?: number
      lastT?: number
      velY?: number
      selStart?: {col: number; row: number}
      longTimer?: number
    }
    declare inertiaRaf: number
    declare inertiaVel: number
    declare scrollAccumPx: number
    declare pinchStartDist: number
    declare pinchStartFont: number
    declare wakeLock: WakeLockSentinel
    declare _destroyed: boolean
    declare _fontRefreshTimer: number
    declare _nerdFontRequested: boolean
    declare _onFontsDone: () => void
    declare _onVisibility: () => void
    declare _onFocusChange: () => void
    declare _powerChanged: () => void
    declare _lowPower: boolean
    declare _battery: Battery
    declare fitAddon: import('@xterm/addon-fit').FitAddon
    declare _unicode11: boolean
    declare webglAddon: import('@xterm/addon-webgl').WebglAddon
    declare term: import('@xterm/xterm').Terminal & {
      _core?: {
        coreService?: {decPrivateModes?: {cursorStyle?: 'block' | 'bar' | 'underline'}}
        _oscLinkService?: {getLinkData(id: number): {uri: string} | undefined}
        _charSizeService?: {measure(): void}
        _renderService?: {dimensions: {css: {cell: {width: number; height: number}}}}
      }
    }
    declare _ro: ResizeObserver
    declare _metrics: Record<string, number>
    declare _lostAt: number
    declare _continuity: {token: string; offset: number; pending: number}
    declare _resume: {token: string; until: number; endpoint: string}
    declare _input: {socket: WebSocket; token: string; sent: number; ack: number; sample?: {seq: number; at: number}}
    declare _inputCheck: {token: string; sent: number}
    declare _split: boolean
    declare _gridFence: boolean
    declare _stopMotion: () => void
    declare _cpuSample: {cpuMs: number; uptimeMs: number}
    declare _closePaint: () => void
    declare _requestingWake: boolean

    constructor(opts: TerminalOptions) {
      this.stageEl = opts.stageEl
      this.mountEl = opts.mountEl
      this.touchEl = opts.touchEl
      this.onStateChange = opts.onStateChange || (() => {})
      this.onConnectionChange = opts.onConnectionChange || (() => {})
      this.onToast = opts.onToast || (() => {})
      this.onFontSizeChange = opts.onFontSizeChange || (() => {})
      this.onScrollStateChange = opts.onScrollStateChange || (() => {})
      this.onRequestKeyboard = opts.onRequestKeyboard || (() => {})
      this.getStreamMode = opts.getStreamMode || (() => 'auto')
      this.getToken = opts.getToken || (() => '')
      this.getThemeTuple = opts.getThemeTuple

      this.fontSize = opts.fontSize || 12
      this.lineHeight = opts.lineHeight || 1.24
      this.scaleObserver = opts.scaleObserver !== false
      this.optimisticEchoEnabled = opts.optimisticEcho !== false
      this.isRemoteHost =
        typeof opts.isRemoteHost === 'boolean'
          ? opts.isRemoteHost
          : typeof location !== 'undefined' && location.hostname !== '127.0.0.1' && location.hostname !== 'localhost'
      this._cursorHidden = false
      this._hasOutput = false
      this._echoEl = null
      this._echo = null

      this.pane = ''
      this.ws = null
      this.reconnectTimer = null
      this.reconnectDelay = 500
      this.pingTimer = null
      this.resizeTimer = null
      this.closed = true
      this.connected = false

      // Authoritative size-ownership state from server
      this.owner = 'none' // 'phone' | 'other' | 'none'
      this.mode = 'observer'
      this.ptyCols = 80
      this.ptyRows = 24
      this.gen = 0
      this.macOpen = false
      this.inReplay = false
      this.replaySeq = 0

      // Scaling & pan state for observer mode
      this.currentScale = 1
      this.panX = 0
      this.maxPanX = 0

      // Touch interaction state
      this.pointers = new Map()
      this.gesture = null
      this.inertiaRaf = 0
      this.inertiaVel = 0
      this.scrollAccumPx = 0
      this.pinchStartDist = 0
      this.pinchStartFont = 12
      this.wakeLock = null
      this._destroyed = false
      this._fontRefreshTimer = null
      this._nerdFontRequested = false
      this._onFontsDone = null

      this._initXterm()
      this._installOptimisticEcho()
      this._installFontWatch()
      this._installTouch()
      this._installResizeObserver()
      this._watchPower()
      this._onVisibility = () => {
        this._heartbeat()
        if (document.hidden) {
          this._releaseWakeLock()
          this._echo?.reset()
        }
        this._sendView()
        if (!this.closed && document.visibilityState === 'visible') {
          void this._acquireWakeLock()
          if (!this.connected && this.pane) this._connect()
        }
      }
      document.addEventListener('visibilitychange', this._onVisibility)
      this._onFocusChange = () => this._sendView()
      window.addEventListener?.('focus', this._onFocusChange)
      window.addEventListener?.('blur', this._onFocusChange)
    }

    // Power events are optional on mobile browsers. Visibility remains
    // the fallback and never changes reliable input or parser ordering.
    _watchPower() {
      const update = (this._powerChanged = () => {
        const low = !!this._battery && !this._battery.charging && this._battery.level <= 0.2
        if (this._lowPower === low) return
        this._lowPower = low
        if (low) this._releaseWakeLock()
        else if (!this.closed && this.pane) void this._acquireWakeLock()
        this._sendView()
      })
      this._lowPower = false
      window.navigator
        ?.getBattery?.()
        .then((battery) => {
          if (this._destroyed) return
          this._battery = battery
          battery.addEventListener('chargingchange', update)
          battery.addEventListener('levelchange', update)
          update()
        })
        .catch(() => {})
    }

    _heartbeat() {
      clearInterval(this.pingTimer)
      this.pingTimer = null
      if (!document.hidden && this.connected && !this.closed) {
        this.pingTimer = setInterval(() => {
          if (!document.hidden) this._send({type: 'ping'})
        }, 25000)
      }
    }

    streamStats() {
      const m = this._metrics
      if (!m) return null
      return {...m, elapsedMs: Date.now() - m.started, lowPower: !!this._lowPower}
    }

    _initXterm() {
      const TermCtor = window.Terminal
      if (!TermCtor) throw new Error('xterm.js failed to load')
      const term = new TermCtor({
        linkHandler: {activate: (_event, uri) => this._openNamedLink(uri)},
        cursorBlink: true,
        cursorStyle: 'bar',
        cursorInactiveStyle: window.reflexHardwareKeyboard ? 'bar' : 'outline',
        fontFamily: TERM_FONT_FAMILY,
        fontSize: this.fontSize,
        lineHeight: this.lineHeight,
        customGlyphs: true,
        rescaleOverlappingGlyphs: true,
        scrollback: 5000,
        convertEol: false,
        allowProposedApi: true,
        macOptionIsMeta: true,
        smoothScrollDuration: 0,
        theme: hexThemeToXterm(this.getThemeTuple()),
      })

      term.registerLinkProvider?.({
        provideLinks: (y, done) => done(this._webLinks(y - 1)),
      })

      this.fitAddon = window.FitAddon ? new window.FitAddon.FitAddon() : null
      if (this.fitAddon) term.loadAddon(this.fitAddon)
      this._unicode11 = false
      if (window.Unicode11Addon) {
        try {
          const u11 = new window.Unicode11Addon.Unicode11Addon()
          term.loadAddon(u11)
          term.unicode.activeVersion = '11'
          this._unicode11 = term.unicode.activeVersion === '11'
        } catch {}
      }

      term.open(this.mountEl)

      // iPad hardware Shift+Return can be normalized to a submitting CR by
      // WebKit/xterm. Send the editor's Ctrl+J once, before that translation.
      term.attachCustomKeyEventHandler?.((event) => {
        if (event.type !== 'keydown' || event.key !== 'Enter' || !event.shiftKey ||
            event.isComposing || event.altKey || event.metaKey || event.ctrlKey ||
            !window.reflexHardwareKeyboard) return true
        event.preventDefault()
        this.sendInput('\n')
        return false
      })

      // Prefer WebGL for crisp 60fps mobile rendering; degrade gracefully if unavailable
      if (window.WebglAddon) {
        try {
          const webgl = new window.WebglAddon.WebglAddon()
          webgl.onContextLoss(() => {
            try {
              webgl.dispose()
            } catch {}
            this.webglAddon = null
          })
          term.loadAddon(webgl)
          this.webglAddon = webgl
        } catch {
          this.webglAddon = null
        }
      }

      term.onData((data) => {
        if (this.closed) return
        if (isQueryReply(data)) {
          // Strict proven-law guard: NEVER send terminal query replies during replay
          // or while observing another viewer's size!
          if (!this.inReplay && this.owner === 'phone') {
            this._send({type: 'query-reply', data})
          }
          return
        }
        // Desktop browser direct typing into xterm canvas
        this.sendInput(data)
      })

      term.onScroll(() => {
        if (this.isScrolledUp()) this._echo?.reset()
        this._emitScrollState()
      })

      // Track DECTCEM cursor visibility (?25h/?25l) without consuming the sequence.
      if (term.parser && typeof term.parser.registerCsiHandler === 'function') {
        const showCursor = () => {
          this._cursorHidden = false
          return false
        }
        term.parser.registerEscHandler?.({final: 'c'}, showCursor)
        term.parser.registerCsiHandler({intermediates: '!', final: 'p'}, showCursor)
        term.parser.registerCsiHandler({prefix: '?', final: 'l'}, (params) => {
          for (let i = 0; i < params.length; i++) {
            if (params[i] === 25) this._cursorHidden = true
          }
          return false
        })
        term.parser.registerCsiHandler({prefix: '?', final: 'h'}, (params) => {
          for (let i = 0; i < params.length; i++) {
            if (params[i] === 25) this._cursorHidden = false
          }
          return false
        })
      }

      this.term = term
    }

    _installOptimisticEcho() {
      const api = typeof window !== 'undefined' ? window.ReflexOptimisticEcho : null
      if (!api || typeof api.OptimisticEcho !== 'function') return
      if (
        typeof document !== 'undefined' &&
        typeof document.createElement === 'function' &&
        typeof this.mountEl.appendChild === 'function'
      ) {
        const el = document.createElement('div')
        el.className = 'term-echo-overlay'
        el.hidden = true
        this.mountEl.appendChild(el)
        this._echoEl = el
      }
      this._echo = new api.OptimisticEcho({
        enabled: this.optimisticEchoEnabled,
        isRemote: this.isRemoteHost,
        readScreen: () => this._readEchoScreen(),
        onRender: (state, matchedRow) => this._renderEchoOverlay(state, matchedRow),
      })
    }

    _readEchoScreen() {
      const term = this.term
      const buf = term?.buffer?.active
      if (!term || !buf) return null
      const base = buf.viewportY || 0
      const cols = term.cols || 0
      const rows = term.rows || 0
      const tuple = typeof this.getThemeTuple === 'function' ? this.getThemeTuple() : ['#1a1b26', '#c0caf5', '']
      const themeBgHex = tuple[0] || '#1a1b26'
      const themeBgRgb = parseHexRgb(themeBgHex) || {r: 26, g: 27, b: 38}
      const themeFgRgb = parseHexRgb(tuple[1]) || {r: 192, g: 202, b: 245}
      const pal = typeof tuple[2] === 'string' && tuple[2] ? tuple[2].split(' ') : []
      const baseContrast = Math.abs(rgbLum(themeFgRgb) - rgbLum(themeBgRgb))

      return {
        cols,
        rows,
        themeBgHex,
        isAlternate: buf.type === 'alternate',
        isScrolledUp: buf.type !== 'alternate' && buf.viewportY < buf.baseY,
        cursorHidden: this._cursorHidden,
        cursorX: buf.cursorX || 0,
        cursorY: buf.cursorY || 0,
        getCell(row, col) {
          const line = buf.getLine(base + row)
          if (!line || typeof line.getCell !== 'function') {
            return {ch: ' ', isInverse: false, isDim: false, isMuted: false, bgHex: null}
          }
          const cell = line.getCell(col)
          if (!cell) return {ch: ' ', isInverse: false, isDim: false, isMuted: false, bgHex: null}
          const ch = typeof cell.getChars === 'function' ? cell.getChars() || ' ' : ' '
          const isInverse = typeof cell.isInverse === 'function' ? !!cell.isInverse() : false
          const isDim = typeof cell.isDim === 'function' ? !!cell.isDim() : false

          let bgRgb = null
          let bgHex = null
          if (typeof cell.isBgRGB === 'function' && cell.isBgRGB()) {
            const v = cell.getBgColor()
            bgRgb = {r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255}
            bgHex = rgbToHex(bgRgb.r, bgRgb.g, bgRgb.b)
          } else if (typeof cell.isBgPalette === 'function' && cell.isBgPalette()) {
            bgRgb = ansi256ToRgb(cell.getBgColor(), pal)
            if (bgRgb) bgHex = rgbToHex(bgRgb.r, bgRgb.g, bgRgb.b)
          }

          let isMuted = isDim
          if (!isMuted && typeof cell.isFgDefault === 'function' && !cell.isFgDefault()) {
            let fgRgb = null
            if (typeof cell.isFgRGB === 'function' && cell.isFgRGB()) {
              const v = cell.getFgColor()
              fgRgb = {r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255}
            } else if (typeof cell.isFgPalette === 'function' && cell.isFgPalette()) {
              const code = cell.getFgColor()
              if (code === 8) {
                isMuted = true
              } else {
                fgRgb = ansi256ToRgb(code, pal)
              }
            }
            if (!isMuted && fgRgb && baseContrast > 0.15) {
              const chroma = Math.max(fgRgb.r, fgRgb.g, fgRgb.b) - Math.min(fgRgb.r, fgRgb.g, fgRgb.b)
              const effBg = bgRgb || themeBgRgb
              const contrast = Math.abs(rgbLum(fgRgb) - rgbLum(effBg))
              if (chroma <= 72 && contrast < baseContrast * 0.58) {
                isMuted = true
              }
            }
          }

          return {ch, isInverse, isDim, isMuted, bgHex}
        },
        getRowText(row) {
          const line = buf.getLine(base + row)
          return line && typeof line.translateToString === 'function' ? line.translateToString(false) : ''
        },
      }
    }

    _renderEchoOverlay(state, matchedRow?: number) {
      this._cancelEchoHandoff?.()
      // xterm's write callback signals parsing, which can precede the paint.
      // A new keystroke cancels this release before it can hide a newer edit.
      if (matchedRow != null && this.term.onRender && this._echoEl && !this._echoEl.hidden) {
        const release = () => this._renderEchoOverlay(null)
        const subscription = this.term.onRender(({start, end}) => {
          if (start <= matchedRow && matchedRow <= end) release()
        })
        const timeout = setTimeout(release, 100) // hidden or paused renderer
        this._cancelEchoHandoff = () => {
          clearTimeout(timeout)
          subscription.dispose()
          this._cancelEchoHandoff = undefined
        }
        this.term.refresh(matchedRow, matchedRow)
        return
      }
      const el = this._echoEl
      if (!el) return
      // The phone keyboard leaves xterm unfocused. Its outline can peek above
      // the DOM overlay at fractional scales. Only switch on visibility changes
      // since changing an xterm option redraws the terminal.
      const visible = !!(state && (state.text.length > 0 || state.clearCols > 0))
      const inactive = window.reflexHardwareKeyboard ? 'bar' : 'outline'
      if (el.hidden === visible) this.term.options.cursorInactiveStyle = visible ? 'none' : inactive
      if (!visible) {
        el.hidden = true
        el.innerHTML = ''
        return
      }
      const cell = this.getCellSize()
      const theme = this.term?.options?.theme || {}
      const scale = this.currentScale || 1
      let offX = 0
      let offY = 0
      const screenEl =
        typeof this.mountEl.querySelector === 'function' ? this.mountEl.querySelector('.xterm-screen') : null
      if (
        screenEl &&
        typeof screenEl.getBoundingClientRect === 'function' &&
        typeof this.mountEl.getBoundingClientRect === 'function'
      ) {
        const mr = this.mountEl.getBoundingClientRect()
        const sr = screenEl.getBoundingClientRect()
        offX = (sr.left - mr.left) / scale
        offY = (sr.top - mr.top) / scale
      }
      el.style.left = `${(offX + state.col * cell.w).toFixed(2)}px`
      el.style.top = `${(offY + state.row * cell.h).toFixed(2)}px`
      el.style.width = `${(state.clearCols * cell.w).toFixed(2)}px`
      el.style.height = `${cell.h.toFixed(2)}px`
      el.style.fontFamily = TERM_FONT_FAMILY
      el.style.fontSize = `${this.fontSize}px`
      el.style.lineHeight = `${cell.h.toFixed(2)}px`
      el.style.background = state.bgHex || theme.background || '#1a1b26'
      el.style.color = theme.foreground || '#c0caf5'

      const cw = `${cell.w.toFixed(2)}px`
      let html = ''
      for (let i = 0; i < state.text.length; i++) {
        const ch = state.text[i]
        const escCh = ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === ' ' ? '&nbsp;' : ch
        html += `<span class="term-echo-ch" style="width:${cw}">${escCh}</span>`
      }
      if (state.showCaret) {
        // Match xterm's active DECSCUSR shape during the optimistic handoff.
        // Editors that draw their own inverse cell still need a full block.
        const options = this.term.options
        const shape = this._echo?.anchor?.wasFakeCursor ? 'block'
          : this.term.textarea && this.term.textarea !== document.activeElement ? inactive
          : this.term._core?.coreService?.decPrivateModes?.cursorStyle ?? options.cursorStyle ?? 'bar'
        const width = shape === 'bar' ? `${options.cursorWidth || 1}px` : cw
        html += `<span class="term-echo-caret" data-shape="${shape}" style="width:${width};color:${theme.cursor || theme.foreground || '#c0caf5'}"></span>`
      }
      el.innerHTML = html
      el.hidden = false
    }

    setOptimisticEcho(enabled) {
      this.optimisticEchoEnabled = !!enabled
      this._echo?.configure({enabled: this.optimisticEchoEnabled})
    }

    _installFontWatch() {
      const fonts = document.fonts
      if (!fonts || typeof fonts.load !== 'function') return
      const px = `${this.fontSize}px`
      const schedule = () => this._scheduleFontRefresh()

      this._onFontsDone = schedule
      if (typeof fonts.addEventListener === 'function') {
        fonts.addEventListener('loadingdone', this._onFontsDone)
      }

      // Eagerly fetch core monospace + Unicode terminal symbol fonts so WebGL
      // (whose glyph rasterizer uses a detached canvas) never caches tofu boxes
      // on mobile Safari/Chrome before @font-face finishes decoding.
      Promise.allSettled([
        fonts.load(`400 ${px} "Reflex Mono"`, 'M'),
        fonts.load(`700 ${px} "Reflex Mono"`, 'M'),
        fonts.load(`italic 400 ${px} "Reflex Mono"`, 'M'),
        fonts.load(`400 ${px} "Reflex Symbols"`, '⏺⎿❯⏵✻⠋⛁'),
      ]).then(schedule)
    }

    _ensureNerdFontLoaded() {
      if (this._nerdFontRequested || this._destroyed) return
      this._nerdFontRequested = true
      const fonts = document.fonts
      if (!fonts || typeof fonts.load !== 'function') return
      fonts.load(`400 ${this.fontSize}px "Reflex Nerd Symbols"`, '\ue0b0\uf07b').then(
        () => this._scheduleFontRefresh(),
        () => {},
      )
    }

    _scheduleFontRefresh() {
      if (this._destroyed || !this.term) return
      if (this._fontRefreshTimer !== null) return
      this._fontRefreshTimer = setTimeout(() => {
        this._fontRefreshTimer = null
        this._refreshForFonts()
      }, 24)
    }

    _refreshForFonts() {
      if (this._destroyed || !this.term) return
      try {
        this.term._core?._charSizeService?.measure()
      } catch {}
      try {
        this.term.clearTextureAtlas()
      } catch {}
      try {
        if (this.term.rows > 0) this.term.refresh(0, this.term.rows - 1)
      } catch {}
      if (!this.closed) this.refit()
    }

    _installResizeObserver() {
      this._ro = new ResizeObserver(() => {
        if (this.closed || !this.pane) return
        clearTimeout(this.resizeTimer)
        this.resizeTimer = setTimeout(() => this.refit(), 90)
      })
      this._ro.observe(this.stageEl)
    }

    getCellSize() {
      const dims = this.term?._core?._renderService?.dimensions
      const w = dims?.css?.cell?.width || this.fontSize * 0.602
      const h = dims?.css?.cell?.height || this.fontSize * this.lineHeight * 1.15
      return {w: Math.max(4, w), h: Math.max(8, h)}
    }

    computeFittedGrid() {
      const rect = this.stageEl.getBoundingClientRect()
      const padX = 12
      const padY = 12
      const availW = Math.max(120, rect.width - padX)
      const availH = Math.max(80, rect.height - padY)
      const cell = this.getCellSize()
      const cols = Math.max(24, Math.min(320, Math.floor(availW / cell.w)))
      const rows = Math.max(8, Math.min(180, Math.floor(availH / cell.h)))
      return {cols, rows}
    }

    open(pane) {
      if (this.pane === pane && !this.closed && this.ws) {
        this.refit()
        return
      }
      this.close()
      this.pane = pane
      this._metrics = {
        started: Date.now(),
        packets: 0,
        payloadBytes: 0,
        parsed: 0,
        parseQueueMs: 0,
        inputAckMs: null,
        reconnects: 0,
        reconnectMs: null,
        daemonCpuPercent: null,
      }
      this._lostAt = null
      this.closed = false
      this.owner = 'none'
      this.mode = 'observer'
      this.inReplay = false
      this.panX = 0
      this.currentScale = 1
      this.reconnectDelay = 500
      this._cursorHidden = false
      this._hasOutput = false
      this._echo?.configure({
        enabled: this.optimisticEchoEnabled,
        isRemote: pane.includes('/') || this.isRemoteHost,
      })
      this._echo?.reset()
      this.term.reset()
      this._applyLayout()
      this._connect()
      void this._acquireWakeLock()
    }

    close() {
      if (this._continuity && this.ws?.readyState === WebSocket.OPEN) {
        this._send({type: 'finish'})
      }
      if (this.pane) {
        try {
          sessionStorage.removeItem('reflex.continuity.' + this.pane)
        } catch {}
      }
      this._closePaint?.()
      this._stopMotion?.()
      this.closed = true
      this.connected = false
      this.pane = ''
      this._continuity = null
      this._resume = null
      this._input = null
      this._inputCheck = null
      this._cursorHidden = false
      this._hasOutput = false
      this._echo?.reset()
      clearTimeout(this.reconnectTimer)
      clearTimeout(this.resizeTimer)
      clearInterval(this.pingTimer)
      this._stopInertia()
      if (this.ws) {
        const old = this.ws
        this.ws = null
        try {
          old.close()
        } catch {}
      }
      this._releaseWakeLock()
      this.onConnectionChange(false, '')
    }

    _connect() {
      if (this.closed || !this.pane || document.hidden) return
      clearTimeout(this.reconnectTimer)
      this._closePaint?.()
      if (this.ws) {
        try {
          this.ws.close()
        } catch {}
        this.ws = null
      }
      const {cols, rows} = this.computeFittedGrid()
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const params = new URLSearchParams({pane: this.pane, cols: String(cols), rows: String(rows)})
      const mode = this.getStreamMode()
      const split = (mode === 'auto' || mode === 'split') && this._unicode11 !== false
      this._split = split
      this._gridFence = false
      if (mode !== 'raw') {
        params.set('continuity', '1')
        params.set('stream', mode === 'bytes' || this._unicode11 === false ? 'v1' : 'screen-v1')
        if (typeof DecompressionStream === 'function') params.set('codec', 'gzip')
      }
      const tok = this.getToken()
      if (tok) params.set('t', tok)
      const url = `${proto}//${location.host}/ws/term?${params.toString()}`
      this.onConnectionChange(false, 'connecting')

      const ws = terminalSocket(url, tok, this)
      const checkpointKey = 'reflex.continuity.' + this.pane
      let position = null
      let version = 0,
        base = 0,
        recovering = false,
        epoch = 0
      let ackTimer = null,
        applied = 0
      // Local motion is a short, reversible prediction. Only substitute
      // a known spinner glyph in a server-generated single-cell delta.
      // Restore its exact base in xterm's FIFO before any subsequent data.
      let candidate = null,
        timer = null,
        predicted = false
      const stopMotion = (this._stopMotion = () => {
        clearTimeout(timer)
        timer = null
        if (predicted && candidate && this.ws === ws) this.term.write(candidate)
        candidate = null
        predicted = false
      })
      const motionAllowed = () =>
        !this._lowPower &&
        !document.hidden &&
        document.hasFocus() &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === false
      const animate = (msg) => {
        if (
          !candidate ||
          timer !== null ||
          recovering ||
          msg.base !== base ||
          !motionAllowed() ||
          typeof msg.glyphs !== 'string' ||
          !/^[✻✽✶✳✢✣⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]{3,10}$/.test(msg.glyphs) ||
          !Number.isInteger(msg.ms) ||
          msg.ms < 45 ||
          msg.ms > 250
        )
          return
        const frame = new TextDecoder().decode(candidate)
        const parts =
          /^(\x1b\[\?2026h\x1b\[[0-9;]*H(?:\x1b\[[0-9;:]*m)?)(.)((?:\x1b\[m)?\x1b\[[0-9;]*H\x1b\[\?2026l)$/.exec(frame)
        if (!parts || parts[2] !== msg.glyphs.at(-1)) return
        const start = performance.now()
        let busy = false
        const tick = () => {
          const elapsed = performance.now() - start
          if (elapsed >= 1200 || this.closed || this.ws !== ws || !motionAllowed()) return stopMotion()
          timer = setTimeout(tick, Math.min(1200 - elapsed, msg.ms))
          if (busy || applied !== base) return
          const i = Math.max(0, Math.round(elapsed / msg.ms) - 1) % msg.glyphs.length
          predicted = busy = true
          this.term.write(parts[1] + msg.glyphs[i] + parts[3], () => {
            busy = false
          })
        }
        timer = setTimeout(tick, msg.ms)
      }
      const acknowledge = (id) => {
        applied = id
        ackTimer ??= setTimeout(() => {
          ackTimer = null
          if (!this.closed && this.ws === ws) this._send({type: 'applied', id: applied})
        }, 4)
      }
      ws.binaryType = 'arraybuffer'
      this.ws = ws
      this.gen = 0 // Generations are scoped to this connection.

      ws.addEventListener('open', () => {
        if (this.ws !== ws || this.closed) return
        if (mode !== 'raw') {
          // A lost replay-end can leave a retained parser query-suppressed.
          // Ask for a complete replay boundary in that case.
          const prior = this.inReplay || this._continuity?.pending ? null : this._continuity
          let token = prior?.token
          try {
            token ||= sessionStorage.getItem(checkpointKey)
          } catch {}
          this._send({type: 'continue', token, offset: prior?.offset})
        }
        this.connected = true
        this.reconnectDelay = 500
        this.onConnectionChange(true, 'live')
        const t = this.getThemeTuple()
        this._send({type: 'display', bg: t[0], fg: t[1], cursor: t[1]})
        this._heartbeat()
        if (this._lostAt != null && this._metrics) {
          this._metrics.reconnects++
          this._metrics.reconnectMs = Date.now() - this._lostAt
          this._lostAt = null
        }
      })

      this._cpuSample = null
      const countPacket = (data) => {
        if (this._metrics && data instanceof ArrayBuffer) {
          this._metrics.packets++
          this._metrics.payloadBytes += data.byteLength
        }
      }
      let paint = null
      const closePaint = (this._closePaint = () => {
        const old = paint
        paint = null
        old?.close()
      })
      const receive = (ev, side = null) => {
        // Only a patch on the current replay's socket with the exact
        // current base can advance the grid. A primary snapshot makes
        // the entire delayed chain obsolete, including its motion hints.
        if (side) {
          if (side !== paint || recovering || !base) return
          if (ev.data instanceof ArrayBuffer) {
            if (
              ev.data.byteLength < 9 ||
              new Uint8Array(ev.data)[0] !== 2 ||
              new DataView(ev.data).getUint32(5, true) !== base
            )
              return
          } else {
            try {
              if (JSON.parse(ev.data).type !== 'motion') return
            } catch {
              return
            }
          }
        }
        if (this.ws !== ws || this.closed) return
        if (ev.data instanceof ArrayBuffer) {
          stopMotion()
          let bytes = new Uint8Array(ev.data)
          let id = 0
          if (version === 1) {
            if (bytes.length < 9 || bytes[0] > (split ? 3 : 2)) return ws.close(4001, 'invalid terminal packet')
            const header = new DataView(ev.data)
            id = header.getUint32(1, true)
            if (bytes[0] === 1) recovering = false
            if (bytes[0] >= 2 && recovering) return
            if (bytes[0] >= 2 && (!base || (bytes[0] === 2 && header.getUint32(5, true) !== base))) {
              recovering = true
              this._send({type: 'resync'})
              return
            }
            if (bytes[0]) base = id
            if (bytes[0] === 2 && bytes.length <= 160) candidate = bytes.subarray(9)
            bytes = bytes.subarray(9)
          }
          this._hasOutput = true
          if (!this._nerdFontRequested && hasNerdPuaBytes(bytes)) {
            this._ensureNerdFontLoaded()
          }
          if (id || (this._echo && !this.inReplay && this._echo.needsReconcile())) {
            const generation = epoch,
              cursor = position,
              queued = Date.now()
            if (cursor) cursor.pending++
            this.term.write(bytes, () => {
              if (cursor && cursor === this._continuity) {
                cursor.offset += bytes.byteLength
                cursor.pending--
              }
              if (generation !== epoch || this.closed || this.ws !== ws) return
              if (this._metrics) {
                this._metrics.parsed++
                this._metrics.parseQueueMs += Math.max(0, Date.now() - queued)
              }
              if (id) acknowledge(id)
              if (!this.inReplay && this._echo?.needsReconcile()) this._echo.onOutputApplied()
            })
          } else {
            this.term.write(bytes)
          }
          return
        }
        if (typeof ev.data !== 'string') return
        let msg
        try {
          msg = JSON.parse(ev.data)
        } catch {
          return
        }
        if (msg.type === 'continuity' && version === 1 && typeof msg.token === 'string') {
          position = this._continuity = {token: msg.token, offset: 0, pending: 0}
          // A new page has lost the parser. Only the capability survives,
          // never the byte offset or any terminal data.
          try {
            sessionStorage.setItem(checkpointKey, msg.token)
          } catch {}
          return
        }
        if (msg.type === 'stream' && msg.version === 1) {
          version = 1
          this._gridFence = msg.grid === true
          const prior = this._input
          if (prior && prior.sent > prior.ack) {
            if (this._inputCheck || !msg.input)
              this.onToast?.('Last input unconfirmed. Check the terminal before retrying.', {bad: true})
            this._inputCheck = msg.input ? {token: prior.token, sent: prior.sent} : null
          }
          this._input = msg.input ? {socket: ws, token: msg.input, sent: 0, ack: 0} : null
          if (this._inputCheck && this._input) this._send({type: 'input-check', token: this._inputCheck.token})
          this._sendView()
          return
        }
        if (msg.type === 'input-ack' && this._input?.socket === ws) {
          const input = this._input
          if (Number.isSafeInteger(msg.seq) && msg.seq <= input.sent && msg.seq > input.ack) {
            input.ack = msg.seq
            if (input.sample && msg.seq >= input.sample.seq) {
              if (this._metrics) this._metrics.inputAckMs = Math.max(0, Date.now() - input.sample.at)
              input.sample = null
            }
          }
          return
        }
        if (msg.type === 'input-status' && this._inputCheck && msg.token === this._inputCheck.token) {
          if (msg.seq !== this._inputCheck.sent)
            this.onToast?.('Last input unconfirmed. Check the terminal before retrying.', {bad: true})
          this._inputCheck = null
          return
        }
        if (msg.type === 'paint' && split && !paint && typeof msg.ticket === 'string') {
          if (!URL.canParse(url)) return
          const target = new URL(url)
          target.search = '?paint=1'
          if (tok) target.searchParams.set('t', tok)
          const receiver = (lane) => {
            // A slow inflater on the optional socket must never block
            // primary recovery. Validate the base again after decompression.
            let paints = Promise.resolve()
            return (event) => {
              paints = paints
                .then(async () => {
                  if (lane !== paint || this.ws !== ws || this.closed) return
                  countPacket(event.data)
                  if (
                    event.data instanceof ArrayBuffer &&
                    event.data.byteLength >= 9 &&
                    new Uint8Array(event.data)[0] === 130
                  ) {
                    if (new DataView(event.data).getUint32(5, true) !== base) return
                    return receive(await inflate(event), lane)
                  }
                  return receive(event, lane)
                })
                .catch(() => {
                  if (paint === lane) closePaint()
                })
            }
          }
          const fallback = () => {
            if (this.ws !== ws || this.closed || paint) return
            try {
              const lane = (paint = new WebSocket(target.href))
              lane.binaryType = 'arraybuffer'
              lane.addEventListener('open', () => {
                if (lane === paint && this.ws === ws) lane.send(msg.ticket)
                else lane.close()
              })
              lane.addEventListener('message', receiver(lane))
              lane.addEventListener('close', () => {
                if (lane === paint) paint = null
              })
            } catch {
              closePaint()
            }
          }
          if (typeof WebTransport === 'function' && msg.quic?.startsWith('https://') && window.isSecureContext) {
            const lane = (paint = {
              committed: false,
              close() {},
              ended() {
                if (paint !== lane) return
                paint = null
                // A ticket can be redeemed only once. If QUIC already
                // bound it, the daemon falls back to the primary directly.
                if (!lane.committed) fallback()
              },
            })
            const deliver = receiver(lane)
            openQuic(msg.quic, msg.ticket, lane, deliver)
              .catch(() => lane.close())
              .finally(lane.ended)
          } else fallback()
          return
        }
        if (msg.type === 'pong' && Number.isFinite(msg.cpuMs) && Number.isFinite(msg.uptimeMs)) {
          const last = this._cpuSample
          if (last && this._metrics && msg.uptimeMs > last.uptimeMs && msg.cpuMs >= last.cpuMs)
            this._metrics.daemonCpuPercent = (100 * (msg.cpuMs - last.cpuMs)) / (msg.uptimeMs - last.uptimeMs)
          this._cpuSample = {cpuMs: msg.cpuMs, uptimeMs: msg.uptimeMs}
          return
        }
        if (['state', 'replay-start', 'replay-end'].includes(msg.type) && Number.isSafeInteger(msg.gen)) {
          if (msg.gen < this.gen) return
          this.gen = msg.gen
        }
        if (msg.type === 'motion') return animate(msg)
        if (msg.type === 'replay-start' || msg.type === 'closed') closePaint()
        if (['replay-start', 'state', 'closed', 'error'].includes(msg.type)) stopMotion()
        if (
          msg.type === 'state' &&
          this._gridFence &&
          msg.owner === 'phone' &&
          (this.term.cols !== msg.ptyCols || this.term.rows !== msg.ptyRows)
        ) {
          // Drain old-width paints before accepting a narrower grid.
          return new Promise<void>((resolve) => this.term.write('', resolve)).then(() => {
            if (this.ws !== ws || this.closed) return
            this.term.resize(msg.ptyCols, msg.ptyRows)
            this._handleControl(msg)
          })
        }
        if (msg.type === 'replay-start') {
          position = this._continuity = null
          try {
            sessionStorage.removeItem(checkpointKey)
          } catch {}
          epoch++
          recovering = false
          base = 0
          clearTimeout(ackTimer)
          ackTimer = null
          this.inReplay = true
          return new Promise<void>((resolve) => this.term.write('', resolve)).then(() => {
            if (this.ws === ws && !this.closed) this._handleControl(msg)
          })
        }
        this._handleControl(msg)
      }

      const inflate = async (ev) => {
        const stream = new Blob([ev.data.slice(9)]).stream().pipeThrough(new DecompressionStream('gzip'))
        const payload = await new Response(stream).arrayBuffer()
        const packet = new Uint8Array(9 + payload.byteLength)
        packet.set(new Uint8Array(ev.data, 0, 9))
        packet[0] &= 127
        packet.set(new Uint8Array(payload), 9)
        return {data: packet.buffer}
      }
      // Keep replay boundaries, snapshots and deltas ordered across an
      // asynchronous inflater. Uncompressed traffic stays synchronous.
      let decoding = null,
        decodeFailed = false
      ws.addEventListener('message', (ev) => {
        if (this.ws !== ws || this.closed) return
        countPacket(ev.data)
        const compressed =
          version === 1 && ev.data instanceof ArrayBuffer && ev.data.byteLength && new Uint8Array(ev.data)[0] & 128
        if (!decoding && !compressed) {
          const fence = receive(ev)
          if (fence) {
            decoding = fence
            fence.then(() => {
              if (decoding === fence) decoding = null
            })
          }
          return
        }
        const job = (decoding || Promise.resolve())
          .then(async () => {
            if (this.ws !== ws || this.closed || decodeFailed) return
            if (!compressed) return receive(ev)
            return receive(await inflate(ev))
          })
          .catch(() => {
            decodeFailed = true
            ws.close(4004, 'invalid compressed terminal packet')
          })
        decoding = job
        job.then(() => {
          if (decoding === job) decoding = null
        })
      })

      ws.addEventListener('close', async () => {
        // A close event can overtake decompression of already received
        // frames. Keep their socket identity until the queue drains.
        if (decoding) await decoding
        if (position && this.ws === ws && !this.closed)
          await new Promise<void>((resolve) => this.term.write('', resolve))
        closePaint()
        stopMotion()
        if (this.ws !== ws) return
        this.ws = null
        this.connected = false
        clearTimeout(ackTimer)
        clearInterval(this.pingTimer)
        if (this.closed) return
        this._lostAt ??= Date.now()
        this.onConnectionChange(false, 'reconnecting')
        if (document.hidden) return
        const wait = this.reconnectDelay
        this.reconnectDelay = Math.min(5000, Math.round(this.reconnectDelay * 1.6))
        this.reconnectTimer = setTimeout(() => this._connect(), wait)
      })

      ws.addEventListener('error', () => {
        // close listener handles reconnect cleanly
      })
    }

    _handleControl(msg) {
      if (msg.type === 'state') {
        this.owner = msg.owner || 'none'
        this.mode = msg.mode || 'observer'
        this.ptyCols = msg.ptyCols || this.ptyCols
        this.ptyRows = msg.ptyRows || this.ptyRows
        this.gen = msg.gen || this.gen
        this.macOpen = !!msg.macOpen
        this._applyLayout()
        this.onStateChange({
          owner: this.owner,
          mode: this.mode,
          ptyCols: this.ptyCols,
          ptyRows: this.ptyRows,
          gen: this.gen,
          macOpen: this.macOpen,
          scaleObserver: this.scaleObserver,
        })
        return
      }
      if (msg.type === 'replay-start') {
        this.replaySeq++
        this.inReplay = true
        this._cursorHidden = false
        this._echo?.reset()
        const cols = msg.cols || this.ptyCols
        const rows = msg.rows || this.ptyRows
        this.ptyCols = cols
        this.ptyRows = rows
        this.term.reset()
        if (this.term.cols !== cols || this.term.rows !== rows) {
          this.term.resize(cols, rows)
        }
        this._applyLayout()
        return
      }
      if (msg.type === 'replay-end') {
        const seq = this.replaySeq
        // Fence behind xterm's async write queue so replay escape replies are never sent!
        this.term.write('', () => {
          if (this.replaySeq === seq) {
            this.inReplay = false
            this._hasOutput = true
            this._emitScrollState()
          }
        })
        return
      }
      if (msg.type === 'error') {
        this.onToast(msg.message || 'Terminal error', {bad: true})
        return
      }
      if (msg.type === 'closed') {
        this.onConnectionChange(false, 'closed')
      }
    }

    _sendView() {
      const view = document.hidden ? 'hidden' : document.hasFocus() ? 'visible' : 'background'
      if (view !== 'visible' || this._lowPower) this._stopMotion?.()
      const blink = view === 'visible' && !this._lowPower
      if (this.term?.options && this.term.options.cursorBlink !== blink) this.term.options.cursorBlink = blink
      this._send({
        type: 'visibility',
        view,
        grid: this._gridFence || undefined,
        split: this._split || undefined,
        repair: this._split || undefined,
        motion:
          (!this._lowPower && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === false) || undefined,
      })
    }

    _send(obj) {
      if (['input', 'keys', 'take', 'resize', 'release', 'scroll'].includes(obj.type)) this._stopMotion?.()
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
      try {
        const input =
          this._input?.socket === this.ws && (obj.type === 'input' || obj.type === 'keys') ? this._input : null
        if (this.gen && ['take', 'release', 'resize', 'query-reply'].includes(obj.type)) obj = {...obj, gen: this.gen}
        this.ws.send(JSON.stringify(input ? {...obj, seq: input.sent + 1} : obj))
        if (input) {
          input.sent++
          input.sample ??= {seq: input.sent, at: Date.now()}
        }
        return true
      } catch {
        return false
      }
    }

    sendInput(data) {
      if (!data) return
      // The local preview must never gate transmission, even during a redraw.
      if (!this._send({type: 'input', data})) {
        this._echo?.reset()
        this.onToast('Reconnecting terminal…', {bad: true})
        return
      }
      if (this.connected && !this.inReplay && this._hasOutput) {
        try {
          this._echo?.onInput(data)
        } catch {
          this._echo?.reset()
        }
      }
    }

    sendKey(key) {
      if (!key) return
      this._send({type: 'keys', key})
    }

    takeSize() {
      const {cols, rows} = this.computeFittedGrid()
      this._send({type: 'take', cols, rows})
    }

    releaseSize() {
      this._send({type: 'release'})
    }

    setScaleObserver(enabled) {
      this.scaleObserver = !!enabled
      this.panX = 0
      this._applyLayout()
      this.onStateChange({
        owner: this.owner,
        mode: this.mode,
        ptyCols: this.ptyCols,
        ptyRows: this.ptyRows,
        gen: this.gen,
        macOpen: this.macOpen,
        scaleObserver: this.scaleObserver,
      })
    }

    setTheme(themeTuple) {
      if (!this.term) return
      this.term.options.theme = hexThemeToXterm(themeTuple)
      this._echo?.reset()
      if (this.connected) {
        this._send({type: 'display', bg: themeTuple[0], fg: themeTuple[1], cursor: themeTuple[1]})
      }
    }

    setFontSize(size) {
      const clamped = Math.max(9, Math.min(22, Math.round(size * 2) / 2))
      if (clamped === this.fontSize) return
      this.fontSize = clamped
      this._echo?.reset()
      if (this.term) {
        this.term.options.fontSize = clamped
        this.refit()
      }
      this.onFontSizeChange(clamped)
    }

    setLineHeight(lh) {
      const clamped = Math.max(1.05, Math.min(1.5, Number(lh) || 1.24))
      this.lineHeight = clamped
      this._echo?.reset()
      if (this.term) {
        this.term.options.lineHeight = clamped
        this.refit()
      }
    }

    refit() {
      if (this.closed || !this.term) return
      if (this.owner === 'phone') {
        const {cols, rows} = this.computeFittedGrid()
        if (this.term.cols !== cols || this.term.rows !== rows) {
          this._echo?.reset()
          if (!this._gridFence) this.term.resize(cols, rows)
        }
        if (cols !== this.ptyCols || rows !== this.ptyRows) {
          this.ptyCols = cols
          this.ptyRows = rows
          this._send({type: 'resize', cols, rows})
        }
      }
      this._applyLayout()
    }

    _applyLayout() {
      if (!this.term) return
      const rect = this.stageEl.getBoundingClientRect()
      const padX = 12
      const padY = 12
      const availW = Math.max(120, rect.width - padX)
      const availH = Math.max(80, rect.height - padY)

      if (this.owner === 'phone') {
        this.currentScale = 1
        this.panX = 0
        this.maxPanX = 0
        this.mountEl.style.width = ''
        this.mountEl.style.height = ''
        this.mountEl.style.transform = ''
        this.stageEl.classList.remove('is-scaled', 'is-pannable')
        return
      }

      // Observing another viewer's size (e.g. Mac window): keep xterm at exact
      // `(ptyCols, ptyRows)` so lines never wrap weirdly, and either scale neatly
      // to fit phone width OR allow smooth 1:1 horizontal panning!
      if (this.term.cols !== this.ptyCols || this.term.rows !== this.ptyRows) {
        this.term.resize(this.ptyCols, this.ptyRows)
      }
      const cell = this.getCellSize()
      const natW = Math.ceil(this.ptyCols * cell.w) + 6
      const natH = Math.ceil(this.ptyRows * cell.h) + 4
      this.mountEl.style.width = `${natW}px`
      this.mountEl.style.height = `${natH}px`

      if (this.scaleObserver && natW > availW) {
        const scale = Math.max(0.35, Math.min(1, Math.min(availW / natW, availH / natH)))
        this.currentScale = scale
        this.panX = 0
        this.maxPanX = 0
        this.mountEl.style.transform = `scale(${scale.toFixed(4)})`
        this.stageEl.classList.add('is-scaled')
        this.stageEl.classList.remove('is-pannable')
      } else {
        this.currentScale = 1
        this.maxPanX = Math.max(0, natW - availW)
        this.panX = Math.max(0, Math.min(this.maxPanX, this.panX))
        this.mountEl.style.transform = this.panX > 0 ? `translate3d(${-this.panX}px, 0, 0)` : ''
        this.stageEl.classList.remove('is-scaled')
        this.stageEl.classList.toggle('is-pannable', this.maxPanX > 0)
      }
    }

    scrollToBottom() {
      if (!this.term) return
      this.term.scrollToBottom()
      this._emitScrollState()
    }

    isScrolledUp() {
      const buf = this.term?.buffer?.active
      if (!buf || buf.type === 'alternate') return false
      return buf.viewportY < buf.baseY
    }

    _emitScrollState() {
      this.onScrollStateChange(this.isScrolledUp())
    }

    copyVisibleText() {
      const buf = this.term?.buffer?.active
      if (!buf) return ''
      const lines = []
      const start = buf.viewportY
      const end = Math.min(buf.length, start + this.term.rows)
      for (let i = start; i < end; i++) {
        const line = buf.getLine(i)
        if (line) lines.push(line.translateToString(true))
      }
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
      return lines.join('\n')
    }

    // ---------- Touch interactions ----------

    _clientToCell(clientX, clientY) {
      const r = this.mountEl.getBoundingClientRect()
      const cell = this.getCellSize()
      const scale = this.currentScale || 1
      const col = Math.max(0, Math.min(this.term.cols - 1, Math.floor((clientX - r.left) / (cell.w * scale))))
      const row = Math.max(0, Math.min(this.term.rows - 1, Math.floor((clientY - r.top) / (cell.h * scale))))
      return {col, row}
    }

    // Soft wraps belong to one logical line. Map UTF-16 offsets back to
    // 1-based xterm cells so wide glyphs and combining marks don't shift hits.
    _webLinks(y: number) {
      const buf = this.term.buffer.active
      const cols = this.term.cols
      let top = y
      let bottom = y
      const limit = Math.ceil(8192 / cols)
      while (top > 0 && buf.getLine(top)?.isWrapped && y - top < limit) top--
      while (bottom + 1 < buf.length && buf.getLine(bottom + 1)?.isWrapped && bottom - y < limit) bottom++
      if (buf.getLine(top)?.isWrapped || buf.getLine(bottom + 1)?.isWrapped) return []

      let text = ''
      const cells: number[] = []
      for (let row = top; row <= bottom; row++) {
        const line = buf.getLine(row)
        if (!line) return []
        for (let col = 0; col < cols; col++) {
          const cell = line.getCell(col)
          if (!cell || cell.getWidth?.() === 0) continue
          const chars = cell.getChars() || ' '
          text += chars
          for (let i = 0; i < chars.length; i++) cells.push(row * cols + col)
        }
      }
      const point = (n: number) => ({x: n % cols + 1, y: Math.floor(n / cols) + 1})
      return webLinks(text).map(link => ({
        text: link.text,
        range: {start: point(cells[link.start]), end: point(cells[link.start + link.text.length - 1])},
        activate: () => openWebLink(link.href),
      }))
    }

    _openNamedLink(uri: string) {
      // OSC 8 labels can hide the destination. Preserve xterm's confirmation.
      if (/^https?:\/\//i.test(uri) && window.confirm('Open this link?\n' + uri)) openWebLink(uri)
    }

    _activateLink(col: number, row: number) {
      const buf = this.term.buffer.active
      const y = buf.viewportY + row
      // The touch overlay bypasses xterm's mouse-only OSC 8 provider.
      const cell = buf.getLine(y)?.getCell(col) as {extended?: {urlId?: number}}
      const id = cell?.extended?.urlId
      const uri = id && this.term._core?._oscLinkService?.getLinkData(id)?.uri
      if (uri) {
        this._openNamedLink(uri)
        return true
      }
      for (const link of this._webLinks(y)) {
        const {start, end} = link.range
        if (y + 1 < start.y || y + 1 > end.y) continue
        if (y + 1 === start.y && col + 1 < start.x) continue
        if (y + 1 === end.y && col + 1 > end.x) continue
        link.activate()
        return true
      }
      return false
    }

    _isEditorCell(col, row) {
      const findRange = window.ReflexOptimisticEcho?.findTuiEditorRange
      if (typeof findRange !== 'function') return false
      const screen = this._readEchoScreen()
      if (!screen) return false
      const range = findRange(screen)
      if (!range) return false
      return row >= range.top && row <= range.bottom
    }

    _usesAltOrMouse() {
      const buf = this.term?.buffer?.active
      const modes = this.term?.modes
      const mouseTracking = !!(modes && modes.mouseTrackingMode && modes.mouseTrackingMode !== 'none')
      return (buf && buf.type === 'alternate') || mouseTracking
    }

    _scrollByPixels(dyPx, clientX, clientY) {
      const cell = this.getCellSize()
      const linePx = Math.max(12, cell.h * (this.currentScale || 1))
      this.scrollAccumPx += dyPx
      const lines = Math.trunc(this.scrollAccumPx / linePx)
      if (lines === 0) return
      this.scrollAccumPx -= lines * linePx

      // Swiping finger DOWN (dy > 0) scrolls UP into older history
      if (this._usesAltOrMouse()) {
        const dir = lines > 0 ? 'up' : 'down'
        const count = Math.min(8, Math.abs(lines))
        const modes = this.term?.modes
        if (modes && modes.mouseTrackingMode && modes.mouseTrackingMode !== 'none') {
          const {col, row} = this._clientToCell(clientX, clientY)
          const btn = dir === 'up' ? 64 : 65
          let seq = ''
          for (let i = 0; i < count; i++) seq += `\x1b[<${btn};${col + 1};${row + 1}M`
          this.sendInput(seq)
        } else {
          this._send({type: 'scroll', direction: dir, lines: count})
        }
      } else {
        this.term.scrollLines(-lines)
        this._emitScrollState()
      }
    }

    _stopInertia() {
      if (this.inertiaRaf) {
        cancelAnimationFrame(this.inertiaRaf)
        this.inertiaRaf = 0
      }
      this.inertiaVel = 0
    }

    _startInertia(velPxPerMs, clientX, clientY) {
      this._stopInertia()
      if (Math.abs(velPxPerMs) < 0.12) return
      this.inertiaVel = Math.max(-3.5, Math.min(3.5, velPxPerMs))
      let last = performance.now()
      const step = (now) => {
        const dt = Math.min(32, Math.max(1, now - last))
        last = now
        this._scrollByPixels(this.inertiaVel * dt, clientX, clientY)
        this.inertiaVel *= Math.pow(0.92, dt / 16)
        if (Math.abs(this.inertiaVel) > 0.05 && !this.closed) {
          this.inertiaRaf = requestAnimationFrame(step)
        } else {
          this.inertiaRaf = 0
        }
      }
      this.inertiaRaf = requestAnimationFrame(step)
    }

    _installTouch() {
      const el = this.touchEl
      const clearLongPress = () => {
        if (this.gesture?.longTimer) {
          clearTimeout(this.gesture.longTimer)
          this.gesture.longTimer = null
        }
      }

      el.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return
        // Desktop mouse lets xterm handle native selection & clicks directly
        if (e.pointerType === 'mouse') return
        e.preventDefault()
        try {
          el.setPointerCapture(e.pointerId)
        } catch {}
        this._stopInertia()
        this.pointers.set(e.pointerId, {x: e.clientX, y: e.clientY, t: performance.now()})

        if (this.pointers.size === 2) {
          clearLongPress()
          const pts = [...this.pointers.values()]
          this.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
          this.pinchStartFont = this.fontSize
          this.gesture = {mode: 'pinch'}
          return
        }

        if (this.pointers.size === 1) {
          this.scrollAccumPx = 0
          const start = {
            mode: 'pending',
            x0: e.clientX,
            y0: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            lastT: performance.now(),
            velY: 0,
            selStart: null,
            longTimer: null,
          }
          start.longTimer = setTimeout(() => {
            if (!this.gesture || this.gesture.mode !== 'pending') return
            this.gesture.mode = 'select'
            const cell = this._clientToCell(e.clientX, e.clientY)
            this.gesture.selStart = cell
            const buf = this.term.buffer.active
            this.term.select(cell.col, buf.viewportY + cell.row, 1)
            if (typeof navigator.vibrate === 'function') {
              try {
                navigator.vibrate(14)
              } catch {}
            }
            this.onToast('Selecting text… drag to expand')
          }, 380)
          this.gesture = start
        }
      })

      el.addEventListener('pointermove', (e) => {
        if (!this.pointers.has(e.pointerId)) return
        e.preventDefault()
        const now = performance.now()
        this.pointers.set(e.pointerId, {x: e.clientX, y: e.clientY, t: now})

        if (this.gesture?.mode === 'pinch' && this.pointers.size === 2) {
          const pts = [...this.pointers.values()]
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
          if (this.pinchStartDist > 20) {
            const ratio = dist / this.pinchStartDist
            this.setFontSize(this.pinchStartFont * ratio)
          }
          return
        }

        const g = this.gesture
        if (!g) return
        const dxTotal = e.clientX - g.x0
        const dyTotal = e.clientY - g.y0

        if (g.mode === 'pending' && Math.hypot(dxTotal, dyTotal) > 9) {
          clearLongPress()
          if (this.maxPanX > 0 && Math.abs(dxTotal) > Math.abs(dyTotal) * 1.25) {
            g.mode = 'pan'
          } else {
            g.mode = 'scroll'
          }
        }

        if (g.mode === 'scroll') {
          const dy = e.clientY - g.lastY
          const dt = Math.max(1, now - g.lastT)
          g.velY = g.velY * 0.65 + (dy / dt) * 0.35
          this._scrollByPixels(dy, e.clientX, e.clientY)
          g.lastX = e.clientX
          g.lastY = e.clientY
          g.lastT = now
          return
        }

        if (g.mode === 'pan') {
          const dx = e.clientX - g.lastX
          this.panX = Math.max(0, Math.min(this.maxPanX, this.panX - dx))
          this.mountEl.style.transform = this.panX > 0 ? `translate3d(${-this.panX}px, 0, 0)` : ''
          g.lastX = e.clientX
          g.lastY = e.clientY
          return
        }

        if (g.mode === 'select' && g.selStart) {
          const cur = this._clientToCell(e.clientX, e.clientY)
          const buf = this.term.buffer.active
          const cols = this.term.cols
          const a = (buf.viewportY + g.selStart.row) * cols + g.selStart.col
          const b = (buf.viewportY + cur.row) * cols + cur.col
          const lo = Math.min(a, b)
          const hi = Math.max(a, b)
          this.term.select(lo % cols, Math.floor(lo / cols), Math.max(1, hi - lo + 1))
        }
      })

      const endPointer = (e, cancelled) => {
        if (!this.pointers.has(e.pointerId)) return
        this.pointers.delete(e.pointerId)
        const g = this.gesture
        if (!g) return
        clearLongPress()

        if (g.mode === 'pinch') {
          if (this.pointers.size === 0) this.gesture = null
          return
        }

        if (!cancelled && g.mode === 'pending') {
          const {col, row} = this._clientToCell(e.clientX, e.clientY)
          if (!this._activateLink(col, row)) {
            const inEditor = this._isEditorCell(col, row)
            if (this.term?.modes?.mouseTrackingMode && this.term.modes.mouseTrackingMode !== 'none') {
              this.sendInput(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`)
            } else if (this.term.hasSelection()) {
              this.term.clearSelection()
            }
            if (inEditor) {
              this.onRequestKeyboard()
            }
          }
        } else if (!cancelled && g.mode === 'scroll') {
          if (performance.now() - g.lastT < 90) {
            this._startInertia(g.velY, e.clientX, e.clientY)
          }
        } else if (!cancelled && g.mode === 'select') {
          const sel = this.term.getSelection()
          if (sel) {
            navigator.clipboard?.writeText(sel).then(
              () => this.onToast(`Copied ${sel.length} chars`),
              () => this.onToast('Selected (use menu to copy)'),
            )
          }
        }

        if (this.pointers.size === 0) this.gesture = null
      }

      el.addEventListener('pointerup', (e) => endPointer(e, false))
      el.addEventListener('pointercancel', (e) => endPointer(e, true))
    }

    async _acquireWakeLock() {
      if (document.hidden || this._lowPower || !('wakeLock' in navigator) || this.wakeLock || this._requestingWake)
        return
      this._requestingWake = true
      try {
        const lock = await navigator.wakeLock.request('screen')
        if (document.hidden || this.closed || this._lowPower) return await lock.release()
        this.wakeLock = lock
        lock.addEventListener('release', () => {
          if (this.wakeLock === lock) this.wakeLock = null
        })
      } catch {
      } finally {
        this._requestingWake = false
      }
    }

    _releaseWakeLock() {
      if (!this.wakeLock) return
      try {
        void this.wakeLock.release()
      } catch {}
      this.wakeLock = null
    }

    destroy() {
      this._destroyed = true
      this._battery?.removeEventListener('chargingchange', this._powerChanged)
      this._battery?.removeEventListener('levelchange', this._powerChanged)
      this._cancelEchoHandoff?.()
      this._echo?.dispose()
      this._echo = null
      if (this._echoEl && typeof this._echoEl.remove === 'function') this._echoEl.remove()
      this._echoEl = null
      clearTimeout(this._fontRefreshTimer)
      this._fontRefreshTimer = null
      if (this._onFontsDone && document.fonts && typeof document.fonts.removeEventListener === 'function') {
        document.fonts.removeEventListener('loadingdone', this._onFontsDone)
      }
      this._onFontsDone = null
      this.close()
      document.removeEventListener('visibilitychange', this._onVisibility)
      window.removeEventListener?.('focus', this._onFocusChange)
      window.removeEventListener?.('blur', this._onFocusChange)
      this._ro?.disconnect()
      try {
        this.webglAddon?.dispose()
      } catch {}
      try {
        this.term?.dispose()
      } catch {}
    }
  }

  window.ReflexTerminalController = ReflexTerminal
  // Android injects its native message bridge under the original constructor name.
  window.ReflexTerminal ??= ReflexTerminal
})()
