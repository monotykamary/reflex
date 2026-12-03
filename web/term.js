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

(() => {
  const QUERY_REPLY_RE =
    /^(?:\x1b\[[?>=]?[0-9;]*[cRn]|(?:\x1b\[[0-9;]+R)+|\x1b\]1[012];[^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[?>]?[0-9;]*\$y|\x1bP[01]\+r[^\x1b]*\x1b\\|\x1b\[[?>]?[0-9;]*u)$/

  const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/g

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
    constructor(opts) {
      this.stageEl = opts.stageEl
      this.mountEl = opts.mountEl
      this.touchEl = opts.touchEl
      this.onStateChange = opts.onStateChange || (() => {})
      this.onConnectionChange = opts.onConnectionChange || (() => {})
      this.onToast = opts.onToast || (() => {})
      this.onFontSizeChange = opts.onFontSizeChange || (() => {})
      this.onScrollStateChange = opts.onScrollStateChange || (() => {})
      this.getToken = opts.getToken || (() => '')
      this.getThemeTuple = opts.getThemeTuple

      this.fontSize = opts.fontSize || 12
      this.lineHeight = opts.lineHeight || 1.24
      this.scaleObserver = opts.scaleObserver !== false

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
      this._installFontWatch()
      this._installTouch()
      this._installResizeObserver()
      this._onVisibility = () => {
        if (!this.closed && document.visibilityState === 'visible') {
          void this._acquireWakeLock()
          if (!this.connected && this.pane) this._connect()
        }
      }
      document.addEventListener('visibilitychange', this._onVisibility)
    }

    _initXterm() {
      const TermCtor = window.Terminal
      if (!TermCtor) throw new Error('xterm.js failed to load')
      const term = new TermCtor({
        cursorBlink: true,
        cursorStyle: 'bar',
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

      this.fitAddon = window.FitAddon ? new window.FitAddon.FitAddon() : null
      if (this.fitAddon) term.loadAddon(this.fitAddon)
      if (window.Unicode11Addon) {
        try {
          const u11 = new window.Unicode11Addon.Unicode11Addon()
          term.loadAddon(u11)
          term.unicode.activeVersion = '11'
        } catch {}
      }

      term.open(this.mountEl)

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
        this._emitScrollState()
      })

      this.term = term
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
      this.closed = false
      this.owner = 'none'
      this.mode = 'observer'
      this.inReplay = false
      this.panX = 0
      this.currentScale = 1
      this.reconnectDelay = 500
      this.term.reset()
      this._applyLayout()
      this._connect()
      void this._acquireWakeLock()
    }

    close() {
      this.closed = true
      this.connected = false
      this.pane = ''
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
      if (this.closed || !this.pane) return
      clearTimeout(this.reconnectTimer)
      if (this.ws) {
        try {
          this.ws.close()
        } catch {}
        this.ws = null
      }
      const {cols, rows} = this.computeFittedGrid()
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const params = new URLSearchParams({pane: this.pane, cols: String(cols), rows: String(rows)})
      const tok = this.getToken()
      if (tok) params.set('t', tok)
      const url = `${proto}//${location.host}/ws/term?${params.toString()}`
      this.onConnectionChange(false, 'connecting')

      const ws = new WebSocket(url)
      ws.binaryType = 'arraybuffer'
      this.ws = ws

      ws.addEventListener('open', () => {
        if (this.ws !== ws || this.closed) return
        this.connected = true
        this.reconnectDelay = 500
        this.onConnectionChange(true, 'live')
        const t = this.getThemeTuple()
        this._send({type: 'display', bg: t[0], fg: t[1], cursor: t[1]})
        clearInterval(this.pingTimer)
        this.pingTimer = setInterval(() => {
          if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
            this._send({type: 'ping'})
          }
        }, 25000)
      })

      ws.addEventListener('message', (ev) => {
        if (this.ws !== ws || this.closed) return
        if (ev.data instanceof ArrayBuffer) {
          const bytes = new Uint8Array(ev.data)
          if (!this._nerdFontRequested && hasNerdPuaBytes(bytes)) {
            this._ensureNerdFontLoaded()
          }
          this.term.write(bytes)
          return
        }
        if (typeof ev.data !== 'string') return
        let msg
        try {
          msg = JSON.parse(ev.data)
        } catch {
          return
        }
        this._handleControl(msg)
      })

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return
        this.ws = null
        this.connected = false
        clearInterval(this.pingTimer)
        if (this.closed) return
        this.onConnectionChange(false, 'reconnecting')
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

    _send(obj) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
      try {
        this.ws.send(JSON.stringify(obj))
        return true
      } catch {
        return false
      }
    }

    sendInput(data) {
      if (!data) return
      if (!this._send({type: 'input', data})) {
        this.onToast('Reconnecting terminal…', {bad: true})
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
      if (this.connected) {
        this._send({type: 'display', bg: themeTuple[0], fg: themeTuple[1], cursor: themeTuple[1]})
      }
    }

    setFontSize(size) {
      const clamped = Math.max(9, Math.min(22, Math.round(size * 2) / 2))
      if (clamped === this.fontSize) return
      this.fontSize = clamped
      if (this.term) {
        this.term.options.fontSize = clamped
        this.refit()
      }
      this.onFontSizeChange(clamped)
    }

    setLineHeight(lh) {
      const clamped = Math.max(1.05, Math.min(1.5, Number(lh) || 1.24))
      this.lineHeight = clamped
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
          this.term.resize(cols, rows)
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

    _urlAtCell(col, row) {
      const buf = this.term?.buffer?.active
      if (!buf) return null
      const line = buf.getLine(buf.viewportY + row)
      if (!line) return null
      const text = line.translateToString(true)
      let m
      URL_RE.lastIndex = 0
      while ((m = URL_RE.exec(text))) {
        if (col >= m.index && col <= m.index + m[0].length) {
          return m[0].replace(/[.,;:!?)]+$/, '')
        }
      }
      return null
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
          const url = this._urlAtCell(col, row)
          if (url) {
            window.open(url, '_blank', 'noopener,noreferrer')
          } else if (this.term?.modes?.mouseTrackingMode && this.term.modes.mouseTrackingMode !== 'none') {
            this.sendInput(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`)
          } else if (this.term.hasSelection()) {
            this.term.clearSelection()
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
      if (!('wakeLock' in navigator) || this.wakeLock) return
      try {
        this.wakeLock = await navigator.wakeLock.request('screen')
        this.wakeLock.addEventListener('release', () => {
          this.wakeLock = null
        })
      } catch {}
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
      clearTimeout(this._fontRefreshTimer)
      this._fontRefreshTimer = null
      if (this._onFontsDone && document.fonts && typeof document.fonts.removeEventListener === 'function') {
        document.fonts.removeEventListener('loadingdone', this._onFontsDone)
      }
      this._onFontsDone = null
      this.close()
      document.removeEventListener('visibilitychange', this._onVisibility)
      this._ro?.disconnect()
      try {
        this.webglAddon?.dispose()
      } catch {}
      try {
        this.term?.dispose()
      } catch {}
    }
  }

  window.ReflexTerminal = ReflexTerminal
})()
