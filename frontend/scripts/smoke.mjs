// Run after the build with Playwright Chromium available.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright-core'
import {verifyNativeSurfaces} from './host-smoke.mjs'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const WEBM_STUB = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHNTbuMU6uEElTDZ1OsggEa7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpyrXsYMPQkBNgI1MYXZmNjMuMTYuMTAwV0GNTGF2ZjYzLjE2LjEwMBZUrmvIrgEAAAAAAAA/14EBc8WI6kYie4Akvu+cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QCYloA4JCwgRC6gRCagQJVsIRVuYEBElTDZ9hzc6BjwIBnyJpFo4dFTkNPREVSRIeNTGF2ZjYzLjE2LjEwMHNzsmPAi2PFiOpGInuAJL7vZ8ihRaOHRU5DT0RFUkSHlExhdmM2My4yNC4xMDAgbGlidnB4H0O2ddbngQCjo4EAAIAQAgCdASoQABAAAEcIhYWIhYSIAgIADA1gAP7/q1CAo5WBACgAsQEAARAQABgAGFgv9AAIAACjlYEAUACxAQABEBAAGAAYWC/0AAgAAA==',
  'base64',
)
const errors = []
const browser = await chromium.launch(
  process.env.CHROME_PATH
    ? {
        executablePath: process.env.CHROME_PATH,
        args: ['--disable-gpu'],
      }
    : {},
)
try {
  await verifyNativeSurfaces(browser)
  const page = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true})
  page.setDefaultTimeout(5000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  const inputs = []
  let stateSocket
  const state = {
    herdr: true,
    agents: [{pane: 'demo', kind: 'codex', title: 'Demo', cwd: '/demo', status: 'working'}],
    inbox: [],
    receipts: [],
    feed: {rev: 1},
  }
  const post = (id, kind = 'video') => ({
    id,
    title: id,
    body: 'Review',
    kind: 'review',
    status: 'open',
    authorName: 'Demo',
    machine: 'mini',
    at: Date.now(),
    media: [{kind, path: '/' + id + (kind === 'audio' ? '.mp3' : '.mp4')}],
    options: [],
    replies: [],
  })
  const first = {...post('first'), at: 2},
    second = {...post('second', 'audio'), at: 1},
    third = post('third')
  let snapshot = Promise.withResolvers()
  const preview = Promise.withResolvers()
  let posts = []
  let history = []
  let overflow
  const submissions = []
  const publish = (next) => {
    posts = next
    state.feed.rev++
    stateSocket.send(JSON.stringify(state))
  }
  await page.addInitScript(() => {
    localStorage.setItem('reflex.feed.pos', JSON.stringify({subTab: 'all', reels: {all: 'old'}}))
    const playing = (window.playing = new Set())
    const proto = HTMLMediaElement.prototype
    Object.defineProperty(proto, 'paused', {
      get() {
        return !playing.has(this)
      },
    })
    proto.play = function () {
      playing.add(this)
      this.dispatchEvent(new Event('play'))
      if (playing.size > 1) throw new Error('Overlapping playback')
      return Promise.resolve()
    }
    proto.pause = function () {
      if (playing.delete(this)) this.dispatchEvent(new Event('pause'))
    }
  })
  const previewSockets = []
  const previewMessages = []
  let previewActive = true
  await page.routeWebSocket('**/ws/**', (socket) => {
    if (previewActive) previewSockets.push(new URL(socket.url()))
    if (new URL(socket.url()).pathname === '/ws/state') stateSocket = socket
    socket.onMessage((data) => {
      const message = JSON.parse(data.toString())
      if (previewActive) previewMessages.push(message.type)
      if (message.type === 'input') inputs.push(message.data)
    })
  })
  await page.route('https://reflex.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    // A relay without WebTransport responds with 204 to the upgrade probe.
    if (path === '/ws/term' && route.request().method() === 'POST') return route.fulfill({status: 204})
    if (path.startsWith('/api/')) {
      if (path === '/api/profiles')
        return route.fulfill({json: {ok: true, profiles: [
          {name: 'codex[demo]', isDefault: true,
            status: {owner: 'air', expires: null, current: ['mini'], behind: [], warning: false},
            usage: {plan: 'Pro', at: Date.now(), stale: false,
            windows: [{label: 'Week', percent: 23, resetsAt: Date.now() + 3600000}]}},
          {name: 'claude[demo]', isDefault: false, status: null, usage: null},
        ]}})
      if (path === '/api/desktops')
        return route.fulfill({json: {ok: true, desktops: [{id: 'mini', name: 'Demo Mini', online: true, local: true}]}})
      if (path === '/api/desktops/settings')
        return route.fulfill({
          json: {
            ok: true,
            settings: {
              profile: 'sharp',
              audioEnabled: true,
              crf: 25,
              showStats: true,
              framerate: 60,
              minKbps: 1000,
              maxKbps: 8000,
            },
          },
        })
      if (path === '/api/feed/reply') {
        const request = route.request().postDataJSON()
        submissions.push(request)
        if (submissions.length === 1) return route.fulfill({json: {ok: false, error: 'Retry'}})
        const original = [...posts, ...history].find(p => p.id === request.id)
        const updated = {...original, updatedAt: Date.now(), status: request.resolve ? 'resolved' : original.status,
          replies: [...original.replies, {...request, id: 'reply-' + submissions.length}]}
        posts = posts.filter(p => p.id !== updated.id)
        history = [updated, ...history.filter(p => p.id !== updated.id)]
        state.feed.rev++
        return route.fulfill({json: {ok: true, post: updated}})
      }
      if (path === '/api/feed/read') {
        const {id, replyIds} = route.request().postDataJSON()
        assert.ok(Array.isArray(replyIds))
        history = [...posts.filter(p => p.id === id), ...history]
        posts = posts.filter(p => p.id !== id)
        state.feed.rev++
        return route.fulfill({json: {ok: true}})
      }
      if (path === '/api/feed') {
        await snapshot.promise
        return route.fulfill({
          json: {
            ok: true,
            rev: state.feed.rev,
            posts: [...posts.slice().sort((a, b) => (b.updatedAt ?? b.at) - (a.updatedAt ?? a.at))
              .map(p => ({...p, priority: true, read: false})),
              ...history.map(p => ({...p, priority: false, read: true}))],
            overflow: overflow ?? [],
            open: 2,
          },
        })
      }
      if (path === '/api/media' && route.request().url().includes('slow.png')) await preview.promise
      if (path === '/api/media') {
        const mediaPath = new URL(route.request().url()).searchParams.get('path') || ''
        if (mediaPath.endsWith('.png')) return route.fulfill({body: PNG_1X1, contentType: 'image/png'})
        if (mediaPath.endsWith('.mp4')) return route.fulfill({body: WEBM_STUB, contentType: 'video/webm'})
        return route.fulfill({status: 204})
      }
      return route.fulfill({json: path === '/api/state' ? state : {ok: true, posts: [], machines: [], desktops: []}})
    }
    const asset = path === '/' ? 'index.html' : path.slice(1)
    const type = {
      js: 'text/javascript',
      css: 'text/css',
      html: 'text/html',
      woff2: 'font/woff2',
      png: 'image/png',
      json: 'application/json',
    }
    try {
      const body = await readFile(new URL('../../web/' + asset, import.meta.url))
      await route.fulfill({body, contentType: type[asset.split('.').pop()]})
    } catch (error) {
      console.log('Failed request', path, error.message)
      await route.abort()
    }
  })
  // The native preview shares the terminal renderer with the PWA. Both bridges must
  // work without touching stored credentials, desktop streams, or the feed.
  await page.context().addCookies([{name: 'reflex_session', value: 'test-cookie', url: 'https://reflex.test', httpOnly: true}])
  await page.addInitScript(() => {
    if (!location.hash.startsWith('#terminal/')) return
    localStorage.setItem('reflex.token', 'stale')
    localStorage.setItem('reflex.fs', '11')
    window.paneEvents = []
    window.focusRequests = 0
    window.webkit = {messageHandlers: {reflexTerminal: {postMessage: data => data.event === 'terminalFocus' ? window.focusRequests++ : window.paneEvents.push(data.pane)}}}
    window.ReflexTerminal = {postMessage: data => { if ('pane' in JSON.parse(data)) window.paneEvents.push(JSON.parse(data).pane) }}
  })
  const previewPane = 'work/%7 #demo+π'
  const prefs = encodeURIComponent(JSON.stringify({theme: 'GitHub Light', stream: 'bytes', font: 15, observer: false, scale: 'tall', flicks: false, uppercase: false}))
  const previewRequests = []
  const trackApi = request => {
    if (request.url().includes('/api/')) previewRequests.push(request)
  }
  page.on('request', trackApi)
  await page.goto('https://reflex.test/?terminalPrefs=' + prefs + '#terminal/' + encodeURIComponent(previewPane))
  await page.waitForSelector('#session.on .xterm')
  assert.equal(await page.locator('#sTitle').textContent(), previewPane)
  assert.equal(await page.locator('#sFontLabel').textContent(), '15')
  assert.equal(await page.locator('#sTheme').inputValue(), 'GitHub Light')
  assert.equal(await page.locator('#sScaleState').textContent(), 'Off')
  assert.equal(await page.locator('#tabbar:visible, .desktop-tabs:visible, #dock:visible').count(), 0)
  await page.locator('#sMore').click()
  assert.equal(await page.evaluate(() => window.reflexTerminalInput('blocked')), false)
  await page.locator('#sLarger').click()
  await page.locator('#sMore').click()
  await page.locator('#sKbdBtn').click()
  await page.waitForSelector('.rkbd[data-scale="tall"][data-flicks="0"]')
  assert.equal(await page.evaluate(() => window.reflexTerminalInput('\x1b[1;2D')), true)
  await page.locator('#sKbdBtn').click()
  await page.setViewportSize({width: 1200, height: 800})
  await page.locator('#sKbdBtn').click()
  await page.waitForSelector('.rkbd[data-variant="clamshell"] .main:text-is("a")')
  await page.locator('#sKbdBtn').click()
  // A Mac can own the grid while the tablet takes keyboard input. Guard
  // the sidebar editor, then recover focus by tapping anywhere on the screen.
  const hasTerminalFocus = () => document.activeElement === document.querySelector('#termMount textarea')
  await page.evaluate(() => {
    document.activeElement.blur()
    window.reflexTerminalFocusAllowed = false
    window.reflexSetHardwareKeyboard(true)
  })
  assert.equal(await page.evaluate(() => window.reflexFocusHardwareTerminal()), false)
  const stage = await page.locator('#termStage').boundingBox()
  await page.mouse.click(stage.x + 40, stage.y + 42)
  await page.waitForFunction(hasTerminalFocus)
  assert.ok(await page.evaluate(() => window.focusRequests > 0))
  await page.keyboard.press('a')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Enter')
  await page.locator('#sMore').click()
  assert.equal(await page.evaluate(() => {
    window.reflexTerminalFocusAllowed = true
    return window.reflexFocusHardwareTerminal()
  }), false)
  await page.locator('#sMore').click()
  await page.waitForFunction(hasTerminalFocus)
  await page.keyboard.press('b')
  assert.equal(await page.evaluate(() => {
    let blurs = 0
    document.activeElement.addEventListener('blur', () => blurs++, {once: true})
    window.reflexFocusHardwareTerminal()
    window.reflexFocusHardwareTerminal(true)
    return blurs
  }), 1)
  await page.evaluate(() => {
    document.activeElement.blur()
    window.dispatchEvent(new Event('focus'))
  })
  await page.waitForFunction(hasTerminalFocus)
  await page.keyboard.press('ArrowLeft')
  await page.evaluate(() => window.reflexSetHardwareKeyboard(false))
  assert.equal(await page.evaluate(hasTerminalFocus), false)
  await page.locator('#sTitleBtn').click()
  await page.locator('[data-switch-pane="demo"]').click()
  assert.equal(await page.evaluate(() => location.hash), '#terminal/demo')
  assert.equal(await page.locator('#tabbar:visible, .desktop-tabs:visible, #dock:visible').count(), 0)
  await page.evaluate(pane => { location.hash = '#terminal/' + encodeURIComponent(pane) }, previewPane)
  await page.waitForFunction(() => window.paneEvents.length >= 6)
  await page.locator('#sBack').click()
  assert.deepEqual(await page.evaluate(() => window.paneEvents), [previewPane, previewPane, 'demo', 'demo', previewPane, previewPane, '', ''])
  assert.deepEqual(await page.evaluate(() => [localStorage.getItem('reflex.token'), localStorage.getItem('reflex.fs')]), ['stale', '11'])
  assert.deepEqual(previewRequests.map(request => new URL(request.url()).pathname), ['/api/state'])
  const headers = await previewRequests[0].allHeaders()
  assert.equal(headers.authorization, undefined)
  assert.match(headers.cookie, /reflex_session=test-cookie/)
  assert.ok(previewSockets.every(url => !url.searchParams.has('t')))
  assert.deepEqual(previewSockets.filter(url => url.pathname === '/ws/term').map(url => url.searchParams.get('pane')), [previewPane, 'demo', previewPane])
  assert.ok(previewSockets.filter(url => url.pathname === '/ws/term').every(url => url.searchParams.get('stream') === 'v1'))
  assert.ok(!previewMessages.includes('take'))
  assert.deepEqual(inputs.splice(0), ['\x1b[1;2D', 'a', '\n', '\r', 'b', '\x1b[D'])
  assert.equal(await page.evaluate(() => window.reflexTerminalInput('blocked')), false)
  const split = encodeURIComponent(JSON.stringify({split: true}))
  await page.goto('https://reflex.test/?terminalPrefs=' + split + '#terminal/demo')
  await page.waitForSelector('#session.on .xterm')
  assert.equal(await page.locator('#sTitleBtn').isVisible(), false)
  assert.equal(await page.locator('#termStage').evaluate(el => el.offsetTop), 0)
  await page.locator('#sMore').click()
  await page.getByText('Hide preview', {exact:true}).click()
  previewActive = false
  page.off('request', trackApi)
  await page.evaluate(() => {
    localStorage.removeItem('reflex.token')
    localStorage.removeItem('reflex.fs')
  })
  await page.context().clearCookies()
  await page.setViewportSize({width: 390, height: 844})
  console.log('Cookie-only native terminal, preferences, bridge events and pane switching passed')
  await page.goto('https://reflex.test/')
  const tab = (name) => page.locator('#tabbar [data-tab="' + name + '"]')
  await page.waitForSelector('.agent-row .working i')
  assert.equal(await page.evaluate(() => typeof window.reflexTerminalInput), 'undefined')
  const gestures = await page.context().newCDPSession(page)
  await gestures.send('Emulation.setSafeAreaInsetsOverride', {insets: {bottom: 34}})
  assert.deepEqual(await page.evaluate(() => {
    const tabs = document.querySelector('#tabbar').getBoundingClientRect()
    const dock = document.querySelector('#dock').getBoundingClientRect()
    return [innerHeight - tabs.bottom, tabs.height, tabs.top - dock.bottom]
  }), [0, 58, 0])
  await gestures.send('Emulation.setSafeAreaInsetsOverride', {insets: {}})
  await gestures.detach()
  async function checkSearchSpacing() {
    const gaps = await page.evaluate(() => {
      const rect = el => el.getBoundingClientRect()
      const row = rect(document.querySelector('.search-row'))
      const header = document.querySelector('.top')
      const above = Math.max(...Array.from(header.children, el => rect(el).bottom))
      const below = document.querySelector('#agentFilters .pill') || document.querySelector('#agentsBody .label')
      return [row.top - above, rect(below).top - row.bottom]
    })
    assert.deepEqual(gaps, [16, 16])
  }
  assert.deepEqual(await page.evaluate(() => {
    const dock = document.querySelector('#dock').getBoundingClientRect()
    const ask = document.querySelector('#ask').getBoundingClientRect()
    return [ask.top - dock.top, dock.bottom - ask.bottom]
  }), [10, 10])
  await checkSearchSpacing()
  state.agents.push({...state.agents[0], pane: 'other', kind: 'claude'})
  stateSocket.send(JSON.stringify(state))
  await page.waitForSelector('#agentFilters .pill')
  await checkSearchSpacing()
  state.agents.pop()
  stateSocket.send(JSON.stringify(state))
  await page.waitForSelector('#agentFilters .pill', {state: 'hidden'})
  await page.evaluate(() => {
    window.spinner = document.querySelector('.agent-row .working i')
  })
  const demo = state.agents[0]
  state.agents[0] = {...demo, title: 'Long title '.repeat(10), cwd: '/' + 'project-'.repeat(10)}
  stateSocket.send(JSON.stringify(state))
  for (const line of ['.t1', '.t2']) {
    const strip = page.locator('.agent-line > ' + line)
    await page.locator('.agent-line.fade-right:not(.fade-left) > ' + line).waitFor()
    await strip.evaluate(el => { el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2 })
    await page.locator('.agent-line.fade-left.fade-right > ' + line).waitFor()
    await strip.evaluate(el => { el.scrollLeft = el.scrollWidth })
    await page.locator('.agent-line.fade-left:not(.fade-right) > ' + line).waitFor()
  }
  state.agents[0] = demo
  state.agents[0].title = 'Demo <progress>'
  stateSocket.send(JSON.stringify(state))
  await page.getByText('Demo <progress>', {exact: true}).waitFor()
  await page.locator('.agent-line:is(.fade-left, .fade-right)').waitFor({state: 'hidden'})
  assert.ok(await page.evaluate(() => window.spinner === document.querySelector('.agent-row .working i')))
  await page.emulateMedia({colorScheme: 'dark'})
  await tab('feed').click()
  await page.locator('#feedTrack').waitFor()
  assert.equal(await page.locator('[data-feed-subtab]').count(), 0)
  // Gate metadata and the first image independently, including a warm reopen.
  await page.locator('.reel-placeholder').waitFor()
  assert.ok(await page.locator('[data-feed-back]').isVisible())
  posts = [{...post('slow'), media: [{kind: 'image', path: '/slow.png'}]}, second]
  const requested = page.waitForRequest(r => r.url().includes('slow.png'))
  snapshot.resolve()
  await requested
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '1/2')
  await page.locator('[data-feed-back]').click()
  snapshot = Promise.withResolvers()
  await tab('feed').click()
  await page.locator('[data-reel-id="slow"]').waitFor()
  assert.ok(await page.locator('[data-toggle-hud]').isVisible())
  assert.equal(await page.locator('.reel-placeholder').count(), 0)
  preview.resolve()
  posts = []
  snapshot.resolve()
  async function checkEmptyFeed(title) {
    await page.getByText(title, {exact: true}).waitFor()
    const [header, heading, detail] = await Promise.all([
      page.locator('#feedHeader').boundingBox(),
      page.locator('.reel-empty b').boundingBox(),
      page.locator('.reel-empty span').boundingBox(),
    ])
    const {width, height} = page.viewportSize()
    assert.ok(heading.y >= header.y + header.height, 'Feed tabs cover the empty heading')
    assert.ok(detail.y + detail.height <= height, 'Empty message extends below the viewport')
    assert.ok(detail.x >= 0 && detail.x + detail.width <= width, 'Empty message is clipped horizontally')
  }
  for (const [width, height] of [
    [360, 614],
    [614, 280],
    [390, 844],
  ]) {
    await page.setViewportSize({width, height})
    await page.waitForFunction(h => document.documentElement.style.getPropertyValue('--vvh') === h + 'px', height)
    await checkEmptyFeed('No posts yet')
    // Reproduce a browser tab returning with an old keyboard-height measurement.
    const bottom = await page.evaluate(() => {
      const style = document.documentElement.style
      const saved = style.getPropertyValue('--vvh')
      style.setProperty('--vvh', '180px')
      const edge = document.getElementById('shell').getBoundingClientRect().bottom
      style.setProperty('--vvh', saved)
      return edge
    })
    assert.ok(Math.abs(bottom - height) < 1, 'Feed left a dead area below the viewport')
  }
  state.inbox = [{id: 42, pane: 'demo', kind: 'ask', agent: 'claude', title: 'needs you',
    body: 'Command · 7 lines hidden. Open terminal to review.', options: []}]
  state.pending = []
  publish([])
  const promptNotice = page.locator('[data-feed-prompts]')
  await promptNotice.click()
  await page.getByText('Command · 7 lines hidden. Open terminal to review.', {exact: true}).waitFor()
  assert.equal(await page.locator('.reel-live [data-dismiss],.reel-live [data-item]').count(), 0)
  // The prediction layer must match xterm's active cursor, even after a
  // shell changes shape with DECSCUSR. Keep simulated TUI cursors as blocks.
  const cursors = await page.evaluate(async () => {
    const term = new window.Terminal({cursorStyle: 'bar', cursorWidth: 2, theme: {cursor: '#123456'}})
    const mountEl = document.body.appendChild(document.createElement('div'))
    const el = mountEl.appendChild(document.createElement('div'))
    el.className = 'term-echo-overlay'
    el.hidden = true
    const view = Object.assign(Object.create(window.ReflexTerminalController.prototype), {
      term, mountEl, _echoEl: el, getCellSize: () => ({w: 9, h: 18}), fontSize: 13,
    })
    const draw = () => {
      view._renderEchoOverlay({text: 'a', row: 0, col: 0, clearCols: 2, showCaret: true})
      const caret = el.querySelector('.term-echo-caret')
      const result = [caret.offsetWidth, caret.offsetHeight, getComputedStyle(caret).backgroundColor]
      view._renderEchoOverlay(null)
      return result
    }
    try {
      const result = [draw()]
      for (const style of [2, 4, 6]) {
        await new Promise(resolve => term.write('\x1b[' + style + ' q', resolve))
        result.push(draw())
      }
      view._echo = {anchor: {wasFakeCursor: true}}
      return [...result, draw()]
    } finally {
      mountEl.remove()
      term.dispose()
    }
  })
  assert.deepEqual(cursors, [[2,18], [9,18], [9,1], [2,18], [9,18]].map(size => [...size, 'rgb(18, 52, 86)']))
  // Real xterm cells include wide glyphs, wrapped links and named OSC 8 links.
  const terminalLinks = await page.evaluate(async () => {
    const term = new window.Terminal({cols: 20, rows: 6, allowProposedApi: true})
    const controller = Object.create(window.ReflexTerminal.prototype)
    controller.term = term
    const activated = []
    const open = window.open
    const confirm = window.confirm
    try {
      window.open = url => activated.push(url)
      window.confirm = () => true
      await new Promise(resolve => term.write('界 (https://example.org/a(b)?x=1&y=2).\r\n\x1b]8;;https://example.org/named\x07title\x1b]8;;\x07', resolve))
      controller._activateLink(3, 0) // opening parenthesis
      controller._activateLink(4, 0)
      controller._activateLink(5, 1)
      controller._activateLink(2, 2)
      return activated
    } finally {
      window.open = open
      window.confirm = confirm
      term.dispose()
    }
  })
  assert.deepEqual(terminalLinks, ['https://example.org/a(b)?x=1&y=2', 'https://example.org/a(b)?x=1&y=2', 'https://example.org/named'])
  state.inbox[0].body = 'Review https://example.org/review?a=1&b=2.'
  publish([])
  const link = page.locator('.reel-live a.md-link')
  await link.waitFor()
  assert.equal(await link.getAttribute('href'), 'https://example.org/review?a=1&b=2')
  await page.context().route('https://example.org/**', route => route.fulfill({body: 'OK'}))
  const [popup] = await Promise.all([page.waitForEvent('popup'), link.tap()])
  await popup.waitForLoadState()
  assert.equal(popup.url(), 'https://example.org/review?a=1&b=2')
  assert.equal(await popup.evaluate(() => window.opener), null)
  await popup.close()
  assert.ok(await link.isVisible())
  const latest = page.locator('[data-feed-new]')
  const toTop = page.getByRole('button', {name: 'Scroll to top'})
  assert.equal(await latest.isVisible(), false)
  assert.equal(await page.locator('#feedTrack .reel').count(), 0)
  await page.getByRole('button', {name: 'Done', exact: true}).click()
  state.inbox = []
  publish([{...post('long-question'), media: [], body: 'A long question with details. '.repeat(90),
    options: [1, 2, 3].map(key => ({key: String(key), label: 'A choice with a long description that wraps'}))}])
  await page.locator('[data-feed-choice="long-question"]').first().waitFor()
  await page.waitForFunction(() => document.querySelector('#feedTrack').scrollTop === 0)
  for (const [width, height] of [[360, 614], [614, 280], [390, 844]]) {
    await page.setViewportSize({width, height})
    await page.waitForFunction(h => document.documentElement.style.getPropertyValue('--vvh') === h + 'px', height)
    const layout = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect()
      const desc = document.querySelector('.reel-desc')
      const options = document.querySelector('.reel-opts')
      desc.scrollTop = desc.scrollHeight
      options.scrollTop = options.scrollHeight
      return {
        visible: rect('.reel-author-line').top >= rect('#feedHeader').bottom &&
          rect('.reel-reply-form').bottom <= innerHeight,
        readable: desc.clientHeight > 0 && desc.scrollTop > 0 &&
          desc.scrollTop + desc.clientHeight >= desc.scrollHeight - 1,
        choices: rect('.reel-opt:last-child').bottom <= rect('.reel-reply-form').top,
      }
    })
    assert.deepEqual(layout, {visible: true, readable: true, choices: true}, JSON.stringify({width, height, layout}))
  }
  // A media question must scroll while still collapsed, even in landscape.
  const mediaQuestion = {
    ...post('caption'),
    authorPane: 'demo',
    title: 'Title',
    body: 'One\nTwo\nThree',
    options: Array.from({length: 10}, (_, i) => ({key: String(i), label: 'A long option that can wrap on mobile '.repeat(3)})),
  }
  publish([mediaQuestion])
  const caption = page.locator('[data-reel-id="caption"] .reel-preview')
  const more = page.locator('[data-reel-id="caption"] .reel-more')
  await caption.waitFor()
  await page.waitForFunction(() => document.querySelector('.reel-preview')?.textContent.endsWith('Three'))
  assert.equal(await more.isVisible(), false)
  publish([{...mediaQuestion, body: 'One\nTwo\nThree\nFour'}])
  await more.waitFor()
  const details = page.locator('[data-reel-id="caption"] .reel-details')
  const touch = await page.context().newCDPSession(page)
  for (const [width, height] of [[360, 614], [614, 280], [820, 377], [390, 844]]) {
    await page.setViewportSize({width, height})
    await page.waitForFunction(h => document.documentElement.style.getPropertyValue('--vvh') === h + 'px', height)
    await details.evaluate(el => { el.scrollTop = 0 })
    const box = await details.boundingBox()
    const header = await page.locator('#feedHeader').boundingBox()
    const reply = await page.locator('[data-reel-id="caption"] .reel-overlay .reel-reply-form').boundingBox()
    if (width > height) {
      await page.waitForFunction(() => {
        const media = document.querySelector('.reel-media').getBoundingClientRect()
        return media.right <= document.querySelector('.reel-details').getBoundingClientRect().left
      })
      await page.waitForFunction(() => {
        const panel = document.querySelector('.reel.has-media .reel-overlay')
        return panel && getComputedStyle(panel).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
          getComputedStyle(panel).borderRadius === '18px' && getComputedStyle(panel.parentElement).position === 'fixed' &&
          panel.closest('.reel').classList.contains('adaptive')
      })
      const blocked = await page.evaluate(() => {
        const buttons = document.querySelectorAll('.reel-rail button, .reel-top-btn, .reel-overlay .reel-reply-form button')
        return [...buttons].filter(button => {
          const r = button.getBoundingClientRect()
          return !button.hidden && (r.width < 44 || r.height < 44 ||
            !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)))
        }).map(button => button.outerHTML.slice(0, 100))
      })
      assert.deepEqual(blocked, [])
    }
    assert.ok((box.x >= header.x + header.width || box.y >= header.y + header.height - 1) && box.height > 48 && box.y + box.height <= reply.y &&
      reply.y + reply.height <= height, JSON.stringify({box, header, reply}))
    const lines = await caption.evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))
    assert.ok(Math.abs(lines - 4) < 0.05, 'Expected four shared lines, got ' + lines)
    const swipe = (type, y) => touch.send('Input.dispatchTouchEvent', {
      type, touchPoints: y ? [{x: Math.round(box.x + 40), y: Math.round(y)}] : [],
    })
    // Keep the gesture within the scrollable content, clear of the edge fades.
    await swipe('touchStart', box.y + box.height * 0.8)
    await swipe('touchMove', box.y + box.height * 0.2)
    await swipe('touchEnd')
    await page.waitForFunction(() => document.querySelector('.reel-details').scrollTop > 0)
    assert.equal(await more.getAttribute('aria-expanded'), 'false')
    await details.evaluate(el => { el.scrollTop = el.scrollHeight })
    const last = await details.locator('.reel-opt').last().boundingBox()
    assert.ok(last.y + last.height <= reply.y && last.y >= box.y - 1, JSON.stringify({last, box, reply}))
    assert.equal(await page.locator('#feedTrack').evaluate(el => el.scrollTop), 0)
  }
  await touch.detach()
  await more.click()
  await page.locator('.reel-overlay.expanded').waitFor()
  assert.ok((await details.textContent()).includes('Four'))
  await more.click()
  await caption.waitFor()
  publish([{...mediaQuestion, title: 'Long title '.repeat(24), body: '', options: []}])
  await page.waitForFunction(() => document.querySelector('.reel-preview')?.textContent.includes('Long title'))
  await more.waitFor()
  publish([{...mediaQuestion, title: 'Title', body: 'W'.repeat(86), options: []}])
  await page.waitForFunction(() => document.querySelector('.reel-preview')?.textContent.includes('WW'))
  await more.waitFor()
  // Widen the caption without switching to the landscape discussion panel.
  await page.setViewportSize({width: 640, height: 800})
  await more.waitFor({state: 'hidden'})
  await page.setViewportSize({width: 390, height: 844})
  await more.waitFor()
  const report = 'Long report with **Markdown**. '.repeat(150) + 'End of report'
  publish([{...mediaQuestion, body: report, options: []}])
  await page.waitForFunction(() => document.querySelector('.reel-preview')?.textContent.includes('Long report'))
  await more.click()
  await page.locator('.reel-overlay.expanded').waitFor()
  await details.evaluate(el => { el.scrollTop = el.scrollHeight })
  assert.ok(await details.evaluate(el => el.scrollTop > 0 &&
    el.querySelector('.reel-desc').textContent.endsWith('End of report') &&
    el.querySelector('.reel-more').getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1))
  await more.click()
  publish([{...post('files'), media: [{kind: 'file', path: '/notes.md'}], body: report}])
  const files = page.locator('[data-reel-id="files"]')
  await files.waitFor()
  assert.equal(await files.locator('.reel-more').count(), 0)
  assert.ok(await files.locator('.reel-desc').evaluate(el => {
    el.scrollTop = el.scrollHeight
    return el.scrollTop > 0 && el.textContent.endsWith('End of report')
  }))
  const readResponse = page.waitForResponse(r => r.url().endsWith('/api/feed/read') &&
    r.request().postDataJSON()?.id === 'read-test')
  publish([post('read-test'), {...second, kind: 'question', needsAnswer: true}])
  await page.locator('[data-reel-id="read-test"]').waitFor()
  assert.equal(await page.locator('[data-feed-read],[data-feed-resolve],[data-feed-dismiss],[data-feed-less],[data-feed-snooze]').count(), 0)
  await page.waitForTimeout(400)
  assert.ok(!history.some(p => p.id === 'read-test'))
  await readResponse
  assert.equal(history[0]?.id, 'read-test')
  await page.locator('[data-feed-back]').click()
  await tab('feed').click()
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '1/2')
  await page.locator('[data-feed-back]').click()
  publish([])
  await tab('feed').click()
  await page.locator('[data-reel-id="read-test"]').waitFor()
  assert.equal(await page.locator('.reel').count(), 1)
  assert.equal(await latest.isVisible(), false)
  await page.locator('[data-feed-back]').click()
  history = []
  publish([first, second])
  await tab('feed').click()
  const active = (id) =>
    page.waitForFunction(
      (id) => window.playing.size === 1 && [...window.playing][0].closest('.reel').dataset.reelId === id,
      id,
    )
  await active('first')
  // Simulate a decoded PQ frame and the paired Android channel. Browser
  // playback must yield exclusively to the native surface until Back.
  await page.evaluate(() => {
    const original = window.VideoFrame
    window.VideoFrame = class {
      colorSpace = {transfer: 'pq'}
      close() { window.frameClosed = true }
    }
    document.querySelector('video').dispatchEvent(new Event('playing'))
    window.VideoFrame = original
    const channel = new MessageChannel()
    window.nativePlayer = channel.port1
    channel.port1.onmessage = ({data}) => { window.videoRequest = JSON.parse(data) }
    window.dispatchEvent(new MessageEvent('message', {data: 'reflex-feed-video', ports: [channel.port2]}))
  })
  await page.getByText('HDR source · PQ').waitFor()
  assert.ok(await page.evaluate(() => window.frameClosed))
  const expand = page.locator('[data-reel-id="first"] .reel-mtool[data-reel-expand-media]')
  await expand.click()
  await page.waitForFunction(() => window.videoRequest)
  const request = await page.evaluate(() => window.videoRequest)
  assert.equal(request.path, '/first.mp4')
  assert.equal(request.machine, 'mini')
  assert.equal(request.playing, true)
  assert.deepEqual(Object.keys(request).sort(), ['machine', 'ms', 'muted', 'path', 'playing'])
  assert.equal(await page.evaluate(() => window.playing.size), 0)
  await page.evaluate(() => {
    const video = document.querySelector('video')
    Object.defineProperty(video, 'readyState', {value: 4, configurable: true})
    Object.defineProperty(video, 'currentTime', {value: 0, writable: true, configurable: true})
    window.nativePlayer.postMessage(JSON.stringify({ms: 3250, playing: true, muted: true}))
  })
  await active('first')
  assert.equal(await page.locator('video').first().evaluate(el => el.currentTime), 3.25)
  await page.waitForTimeout(850)
  assert.equal(await toTop.isVisible(), false)
  const navigation = await page.evaluate(async () => {
    const track = document.querySelector('#feedTrack')
    const rect = selector => document.querySelector(selector).getBoundingClientRect()
    const samples = []
    const counter = document.querySelector('#feedPos')
    const sample = () => samples.push({
      preserved: counter === document.querySelector('#feedPos'),
      width: rect('.reel-pos').width,
      right: rect('#feedPos').right,
      play: rect('[data-feed-play]').left,
      hud: rect('[data-toggle-hud]').left,
    })
    const frames = async ms => {
      const end = performance.now() + ms
      do {
        await new Promise(requestAnimationFrame)
        sample()
      } while (performance.now() < end)
    }
    await frames(250)
    samples.length = 0
    sample()
    window.oldVideo = document.querySelector('video')
    track.dispatchEvent(new Event('touchstart'))
    for (const [index, delay] of [[1, 320], [0, 100], [1, 100], [0, 320], [1, 320]]) {
      track.scrollTop = index * track.clientHeight
      await frames(delay)
    }
    return samples
  })
  const start = navigation[0]
  for (const frame of navigation) {
    assert.ok(frame.preserved, 'Counter replaced during a swipe')
    for (const key of ['right', 'play', 'hud']) {
      assert.ok(Math.abs(frame[key] - start[key]) < 0.5, key + ' moved: ' + JSON.stringify(frame))
    }
  }
  assert.ok(navigation.some(f => f.width > start.width + 1 && f.width < start.width + 23))
  assert.equal(navigation.at(-1).width - start.width, 24)
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '2/2')
  assert.equal(await latest.isVisible(), false)
  await toTop.waitFor()
  const play = page.locator('.reel-top-actions [data-feed-play]')
  assert.equal(await play.getAttribute('aria-label'), 'Play')
  assert.equal(await page.locator('.reel-play-badge,.reel-audio-play').count(), 0)
  await page.locator('.reel-orb').waitFor()
  await play.click()
  await active('second')
  assert.equal(await play.getAttribute('aria-label'), 'Pause')
  const audioDraft = page.locator('[data-reel-id="second"] .reel-overlay [data-feed-draft]').first()
  await audioDraft.focus()
  await page.waitForFunction(() => !window.playing.size)
  const viewport = () => page.locator('#feedTrack').evaluate(track => [
    track.scrollTop, track.scrollHeight, track.querySelector('[data-reel-id="second"]')?.getBoundingClientRect().top,
  ])
  const beforePrompt = await viewport()
  const permission = {id: 107, pane: 'demo', kind: 'ask', agent: 'codex', title: 'Allow command?',
    body: 'Review the command', options: [{key: '1', label: 'Yes'}]}
  state.inbox = [permission]
  stateSocket.send(JSON.stringify(state))
  await promptNotice.waitFor()
  await page.waitForTimeout(250)
  assert.equal(await promptNotice.textContent(), 'Needs you · 1')
  assert.ok(await audioDraft.evaluate(el => document.activeElement === el))
  assert.equal(await latest.isVisible(), false)
  assert.equal(await page.locator('#feedPos').textContent(), '2/2')
  assert.deepEqual(await viewport(), beforePrompt)
  state.inbox = []
  stateSocket.send(JSON.stringify(state))
  await promptNotice.waitFor({state: 'hidden'})
  assert.deepEqual(await viewport(), beforePrompt)
  assert.ok(await audioDraft.evaluate(el => document.activeElement === el))
  await play.click()
  await active('second')
  await page.evaluate(() => {
    window.oldAudio = document.querySelector('audio')
    window.topBefore = document.querySelector('#feedTrack').scrollTop
  })
  history = [first]
  publish([third, {...second, title: 'Updated'}])
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '3/3')
  assert.deepEqual(await page.locator('.reel').evaluateAll((nodes) => nodes.map((n) => n.dataset.reelId)), [
    'third',
    'first',
    'second',
  ])
  assert.ok(
    await page.evaluate(
      () =>
        window.oldAudio === document.querySelector('audio') &&
        document.querySelector('#feedTrack').scrollTop === window.topBefore + document.querySelector('#feedTrack').clientHeight,
    ),
  )
  await page.evaluate(() => {
    window.oldVideo.play()
    window.oldVideo.dispatchEvent(new Event('ended'))
  })
  await active('second')
  assert.equal(await latest.textContent(), '↑ New post')
  await page.locator('[data-toggle-hud]').click()
  await latest.waitFor({state: 'hidden'})
  assert.equal(await toTop.isVisible(), false)
  await page.locator('[data-toggle-hud]').click()
  await latest.click()
  await active('third')
  assert.equal(await latest.isVisible(), false)
  history = []
  publish([third, first])
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '1/2')
  await active('third')
  state.inbox = [permission]
  stateSocket.send(JSON.stringify(state))
  await promptNotice.waitFor()
  await active('third')
  assert.equal(await page.locator('#feedPos').textContent(), '1/2')
  await promptNotice.click()
  await page.getByRole('dialog', {name: 'Needs you'}).waitFor()
  assert.equal(await page.locator('#feedPos').textContent(), '1/2')
  state.inbox = []
  stateSocket.send(JSON.stringify(state))
  await active('third')
  publish([post('at-top'), third, first])
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '2/3')
  await active('third')
  assert.equal(await latest.isVisible(), false)
  await page.evaluate(() => window.oldAudio.play())
  await active('third')
  await page.evaluate(() => {
    window.retired = document.querySelector('[data-reel-id="third"] video')
  })
  publish([{...third, media: [{kind: 'video', path: '/new.mp4'}]}, first])
  await page.waitForFunction(() => !window.retired.isConnected)
  await page.evaluate(() => window.retired.play())
  await active('third')
  assert.ok(await page.evaluate(() => window.retired.paused))
  const table = '| Machine | Status |\n|---|---|\n| Workbench | Already current, verified and returned to suspended state |'
  publish([{...first, media: [], body: table}])
  const wrap = page.locator('.reel-table-wrap .md-table-wrap')
  await page.locator('.md-table-wrap.fade-right:not(.fade-left)').waitFor()
  await wrap.evaluate(el => { el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2 })
  await page.locator('.md-table-wrap.fade-left.fade-right').waitFor()
  await wrap.evaluate(el => { el.scrollLeft = el.scrollWidth })
  await page.locator('.md-table-wrap.fade-left:not(.fade-right)').waitFor()
  publish([{...first, media: [], body: '| A | B |\n|---|---|\n| 1 | 2 |'}])
  await page.locator('.md-table-wrap:not(.fade-left):not(.fade-right)').waitFor()
  async function checkInsets(expected) {
    await page.waitForFunction((inset) => {
      const stage = document.querySelector('#feedStage').getBoundingClientRect()
      const top = document.querySelector('.reel-back-btn').getBoundingClientRect().top - stage.top
      const bottom = stage.bottom - document.querySelector('.reel-overlay .reel-reply-form').getBoundingClientRect().bottom
      return Math.abs(top - inset) < 0.1 && Math.abs(bottom - inset) < 0.1
    }, expected)
  }
  await checkInsets(14)
  const railGap = await page.locator('.reel-overlay .reel-reply-form').evaluate(form => {
    const label = form.closest('.reel').querySelector('.reel-rail .reel-rbtn:last-child .reel-rlabel')
    form.style.minHeight = '100px'
    const gap = form.getBoundingClientRect().top - label.getBoundingClientRect().bottom
    form.style.removeProperty('min-height')
    return gap
  })
  assert.ok(railGap >= 10, 'action labels must clear a tall reply field')
  history = [second]
  publish([{...first, kind: 'question', needsAnswer: true, media: [...first.media, ...second.media]}])
  await page.locator('.reel-stories').waitFor()
  await checkInsets(18.5)
  await page.locator('#feedHeader').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
  const gaps = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect()
    const stage = rect('#feedStage')
    const line = rect('.reel-story-fill')
    const bar = rect('.reel-stories')
    return [line.top - stage.top, line.height, rect('.reel-hud-btn').top - line.bottom,
      bar.left - stage.left, stage.right - bar.right]
  })
  assert.deepEqual(gaps, [8, 2.5, 8, 16, 16])
  await active('first')
  for (const [index, end] of [[1, 14], [0, 18.5]]) {
    const samples = await page.evaluate(async index => {
      const track = document.querySelector('#feedTrack')
      const stage = document.querySelector('#feedStage')
      const menu = () => document.querySelector('.reel-hud-btn')
      const samples = []
      track.dispatchEvent(new Event('touchstart'))
      track.scrollTop = index * track.clientHeight
      const start = performance.now()
      do {
        await new Promise(requestAnimationFrame)
        samples.push(menu().getBoundingClientRect().top - stage.getBoundingClientRect().top)
      } while (performance.now() - start < 550)
      return samples
    }, index)
    assert.ok(samples.some(y => y > 14.1 && y < 18.4), JSON.stringify({index, samples}))
    assert.ok(Math.abs(samples.at(-1) - end) < 0.1)
  }
  await active('first')
  await page.evaluate(() => { window.previousVideo = document.querySelector('video') })
  await page.locator('[data-feed-back]').click()
  await page.waitForFunction(() => !window.playing.size)
  history = [second]
  publish([first, {...third, updatedAt: Date.now() + 1000}])
  // A delayed native event from the detached player must not lock the next feed.
  await page.evaluate(() => window.previousVideo.dispatchEvent(new Event('webkitbeginfullscreen')))
  await tab('feed').click()
  await active('third')
  await page.waitForFunction(() => {
    const track = document.querySelector('#feedTrack')
    return track.scrollTop === 0
  })
  await page.evaluate(() => {
    window.previousVideo.play()
    window.oldAudio.play()
    document.querySelector('[data-reel-id="second"] audio').play()
  })
  await active('third')
  await page.locator('[data-feed-back]').click()
  await page.waitForFunction(() => !window.playing.size)
  history = []
  publish([third])
  await tab('feed').click()
  await active('third')
  // Playback can start from cache. Wait for the single-post snapshot before
  // sending the next revision so this exercises an in-session insertion.
  await page.locator('#feedTrack[aria-busy="false"] .reel:only-child').waitFor()
  const question = {...third, kind: 'question', needsAnswer: true, options: [{key: '1', label: 'Keep it'}],
    media: [{kind: 'image', path: '/preview.png'}, ...third.media]}
  overflow = ['first']
  publish([post('newer'), question])
  const card = page.locator('[data-reel-id="third"]')
  const imageDraft = card.locator('.reel-overlay [data-feed-draft]').first()
  const progress = card.locator('.reel-story-fill').first()
  await page.waitForFunction(() => parseFloat(document.querySelector('[data-reel-id="third"] .reel-story-fill')?.style.width) > 0)
  await play.click()
  assert.equal(await play.getAttribute('aria-label'), 'Play')
  const pausedWidth = await progress.evaluate(el => el.style.width)
  await page.waitForTimeout(220)
  assert.equal(await progress.evaluate(el => el.style.width), pausedWidth)
  await page.keyboard.press('Space')
  assert.equal(await play.getAttribute('aria-label'), 'Pause')
  await page.waitForFunction(width => parseFloat(document.querySelector('[data-reel-id="third"] .reel-story-fill').style.width) > parseFloat(width), pausedWidth)
  const tapScreenshot = () => card.locator('.feed-img').tap({position: {x: 85, y: 130}})
  await tapScreenshot()
  assert.equal(await page.locator('#mediaLightbox').isVisible(), false)
  assert.equal(await play.getAttribute('aria-label'), 'Play')
  const tappedWidth = await progress.evaluate(el => el.style.width)
  await page.waitForTimeout(220)
  assert.equal(await progress.evaluate(el => el.style.width), tappedWidth)
  await tapScreenshot()
  assert.equal(await play.getAttribute('aria-label'), 'Pause')
  await card.locator('.reel-mtool[data-reel-expand-media]').click()
  await page.locator('#mediaLightbox').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#mediaLightbox').waitFor({state: 'hidden'})
  await imageDraft.fill('Unfinished screenshot note')
  const held = await progress.evaluate(el => el.style.width)
  await page.waitForTimeout(220)
  assert.equal(await progress.evaluate(el => el.style.width), held)
  await card.locator('.feed-img').click({position: {x: 85, y: 130}})
  assert.equal(await imageDraft.inputValue(), 'Unfinished screenshot note')
  await page.waitForFunction(held => parseFloat(document.querySelector('[data-reel-id="third"] .reel-story-fill').style.width) > parseFloat(held), held)
  await card.locator('[data-story-idx="1"]').click()
  await active('third')
  await page.evaluate(() => {
    window.answerVideo = [...window.playing][0]
    window.answerTop = document.querySelector('#feedTrack').scrollTop
  })
  const choice = card.locator('[data-feed-choice="third"]')
  await choice.click()
  await choice.click()
  await card.locator('[data-feed-answer]').waitFor()
  assert.match(await card.locator('[data-feed-answer]').innerText(), /Keep it/)
  assert.equal(await choice.count(), 0)
  await active('third')
  assert.ok(await page.evaluate(() => window.answerTop > 0 &&
    window.answerTop === document.querySelector('#feedTrack').scrollTop && window.playing.has(window.answerVideo)))
  const draft = card.locator('[data-feed-draft]:visible').first()
  await page.evaluate(() => {
    Object.defineProperty(window.answerVideo, 'currentTime', {value: 12.345, writable: true})
  })
  await draft.fill('Looks good')
  assert.ok(await page.evaluate(() => window.answerVideo.paused))
  await card.locator('video').click({position: {x: 85, y: 130}})
  assert.equal(await draft.inputValue(), 'Looks good')
  assert.ok(await page.evaluate(() => window.answerVideo.paused && !document.activeElement?.matches('[data-feed-draft]')))
  await play.click()
  await active('third')
  await page.evaluate(() => { window.answerVideo.currentTime = 15 })
  await draft.focus()
  assert.ok(await page.evaluate(() => window.answerVideo.paused && window.answerVideo.currentTime === 12.345))
  await play.click()
  await active('third')
  await card.locator('.reel-seek').evaluate(input => {
    Object.defineProperty(window.answerVideo, 'duration', {value: 50})
    for (const target of ['0', '645']) {
      input.value = target
      input.dispatchEvent(new Event('input', {bubbles: true}))
    }
  })
  assert.ok(await page.evaluate(() => window.answerVideo.paused && window.answerVideo.currentTime === 32.25))
  assert.equal(await card.locator('.reel-overlay [data-draft-time]').textContent(), '0:32')
  await page.evaluate(() => { window.answerVideo.currentTime = 42 })
  await draft.focus()
  assert.equal(await page.evaluate(() => window.answerVideo.currentTime), 32.25)
  await draft.press('Enter')
  await page.waitForFunction(() => !document.querySelector('[data-reel-id="third"] [data-feed-draft]').value)
  assert.equal(submissions.length, 3)
  assert.equal(submissions[2].resolve, false)
  assert.equal(submissions[2].mediaIndex, 2)
  assert.equal(submissions[2].mediaTimeMs, 32250)
  assert.ok(await page.evaluate(() => window.answerVideo.paused))
  await card.locator('.reel-rail [data-reel-thread]').click()
  const ref = card.locator('[data-jump-ms="32250"]')
  assert.match(await ref.textContent(), /0:32/)
  await page.evaluate(() => { window.answerVideo.currentTime = 2 })
  await ref.click()
  assert.equal(await page.evaluate(() => window.answerVideo.currentTime), 32.25)
  await card.locator('.reel-sheet-close').click()
  await play.click()
  await active('third')
  await card.locator('[data-feed-answer]').waitFor()
  overflow = ['third']
  history = []
  publish([...posts, first])
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '2/3')
  assert.equal(await latest.isVisible(), false)
  assert.ok(await page.evaluate(() => window.playing.has(window.answerVideo)))
  await active('third')
  await toTop.click()
  await active('newer')
  await page.waitForFunction(() => document.querySelector('#feedTrack').scrollTop === 0)
  assert.ok(await page.locator('[data-feed-top]').isDisabled())
  await page.locator('[data-feed-top]').waitFor({state: 'hidden'})
  await page.locator('[data-feed-back]').click()
  await page.waitForFunction(() => !window.playing.size)
  await tab('profiles').click()
  await page.getByText('23% used', {exact: true}).waitFor()
  assert.equal(await page.locator('.profile-track > div').evaluate(bar => bar.style.width), '23%')
  await page.getByText('Refresh owner · air').waitFor()
  await page.getByText('✓ mini').waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('.profile-card img')].every(img => img.naturalWidth > 0))
  assert.ok(await page.locator('.profile-card').evaluateAll(cards => cards.every(c => c.scrollWidth <= c.clientWidth)))
  await page.getByText('Usage unavailable').waitFor()
  assert.equal(await page.locator('.profile-card').count(), 2)
  await tab('desktops').click()
  await page.locator('[data-stream-ro="mini"]').waitFor()
  await page.locator('[data-ds-adv-toggle]').click()
  assert.equal(await page.locator('[data-ds-num="crf"]').inputValue(), '25')
  await tab('settings').click()
  await page.locator('[data-toggle-dynamic-zones]').click()
  assert.equal(await page.evaluate(() => localStorage.getItem('reflex.dynamicZones')), '0')
  await tab('agents').click()
  await page.locator('[data-open="demo"]').first().click()
  await page.locator('#sKbdBtn').click()
  await page.waitForSelector('.rkbd-key')
  assert.equal(await page.locator('.rkbd-key').count(), 47)
  const fast = await page.evaluate(() => {
    const channel = new MessageChannel()
    window.pulses = []
    channel.port1.onmessage = e => window.pulses.push(e.data)
    window.dispatchEvent(new MessageEvent('message', {data: 'reflex-key-feedback', ports: [channel.port2]}))
    const key = document.querySelector('[data-key-id="1-1"]')
    const box = key.getBoundingClientRect()
    const init = {pointerId: 5, bubbles: true, clientX: box.x + box.width/2, clientY: box.y + box.height/2}
    for (let i = 0; i < 12; i++) {
      key.dispatchEvent(new PointerEvent('pointerdown', init))
      if (document.querySelector('.rkbd-callout')) return false
      key.dispatchEvent(new PointerEvent('pointerup', init))
    }
    return key.isConnected
  })
  assert.ok(fast)
  await page.waitForFunction(() => window.pulses.length === 12)
  assert.ok(await page.evaluate(() => window.pulses.every(x => x === 'press')))
  await page.locator('[data-key-id="1-1"]').hover()
  await page.mouse.down()
  await page.locator('.rkbd-callout').waitFor()
  await page.mouse.up()
  await page.locator('.rkbd-callout').waitFor({state: 'detached'})
  await page.locator('[data-key-id="3-0"]').tap()
  assert.equal(await page.locator('[data-key-id="1-1"] .main').textContent(), 'Q')
  await page.locator('[data-key-id="1-1"]').tap()
  assert.equal(await page.locator('[data-key-id="1-1"] .main').textContent(), 'q')
  const alt = await page.locator('[data-key-id="4-2"]').boundingBox()
  const x = alt.x + alt.width / 2
  const y = alt.y + alt.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 21, y + 21)
  await page.mouse.up()
  await page.locator('#kbdSheet [data-kbd-scale="tall"]').click()
  await page.waitForSelector('.rkbd[data-scale="tall"]')
  await page.locator('#kbdSheet [data-toggle-dynamic-zones]').click()
  assert.equal(await page.evaluate(() => localStorage.getItem('reflex.dynamicZones')), '1')
  await page.locator('#kbdSheet [data-toggle-haptics]').click()
  await page.locator('#kbdSheetClose').click()
  const beforeMutedTap = await page.evaluate(() => window.pulses.length)
  await page.locator('[data-key-id="1-1"]').tap()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await page.evaluate(() => window.pulses.length), beforeMutedTap)
  await page.locator('#sKbdBtn').click()
  await page.waitForSelector('.rkbd-key', {state: 'detached'})
  await page.locator('#sBack').click()
  await tab('settings').click()
  await page.locator('[data-signout]').click()
  await page.getByText('Pair with your Mac', {exact: true}).waitFor()
  assert.deepEqual(inputs, [...Array(13).fill('q'), 'Q', 'q'])
  assert.deepEqual(errors, [])
  console.log('Chromium mobile hydration, navigation, preferences, terminal, Code Keys and sign-out passed')
} finally {
  console.log('Page errors', errors)
  await Promise.all(browser.contexts().map(context => context.close()))
  await browser.close()
}
