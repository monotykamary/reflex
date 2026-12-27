import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

export async function verifyNativeSurfaces(browser) {
  const origin = 'https://reflex.test'
  const page = await browser.newPage({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true, userAgent: 'ReflexAndroid'})
  page.setDefaultTimeout(5000)
  const errors = []
  const requests = []
  const sockets = []
  const state = {herdr: true, agents: [{pane: 'demo', kind: 'codex', title: 'Demo', cwd: '/demo', status: 'working'}],
    inbox: [], receipts: [], feed: {rev: 1}}
  const posts = ['first', 'second'].map(id => ({id, title: id, body: 'Review', kind: 'review', status: 'open',
    authorName: 'Demo', authorPane: 'demo', at: Date.now(), media: [], options: [], replies: []}))
  await page.context().addCookies([{name: 'reflex_session', value: 'test-cookie', url: origin, httpOnly: true}])
  await page.addInitScript(() => {
    window.events = []
    window.iosEvents = []
    localStorage.setItem('reflex.token', 'stale')
    window.webkit = {messageHandlers: {reflexTerminal: {postMessage: event => window.iosEvents.push(event)}}}
    if (window !== window.top) window.webkit.messageHandlers.reflexNative = {postMessage: event => window.iosEvents.push(event)}
    window.ReflexTerminal = {postMessage: data => window.events.push(JSON.parse(data))}
  })
  page.on('pageerror', e => errors.push(e.message))
  await page.routeWebSocket('**/ws/**', socket => sockets.push(socket.url()))
  await page.route(origin + '/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/ws/term') return route.fulfill({status: 204})
    if (path === '/desktop/mini/') {
      return route.fulfill({contentType: 'text/html', body: `<div id="surface" tabindex="0"><canvas id="screen"></canvas></div>
        <input id="kbd"><div id="tools"><button id="fs-btn"></button></div><script src="/voxl-overlay.js"></script>`})
    }
    if (path.startsWith('/api/')) {
      requests.push({path, headers: await request.allHeaders(), body: request.postData()})
      let result = {ok: true}
      if (path === '/api/state') result = state
      if (path === '/api/feed') Object.assign(result, {posts, rev: 1})
      if (path === '/api/desktops') result.desktops = [{id: 'mini', name: 'Mini', online: true}]
      if (path === '/api/config') Object.assign(result, {harness: 'claude', choices: ['claude', 'codex[work]']})
      if (path === '/api/folders') result.folders = [{path: '/demo'}]
      if (path === '/api/sessions') result.sessions = [{session: 'session-1', kind: 'codex', cwd: '/demo'}]
      if (path === '/api/spawn' || path === '/api/resume') {
        result.id = state.receipts.length + 1
        state.receipts.push({id: result.id, ok: true, detail: 'created-' + result.id})
      }
      return route.fulfill({json: result})
    }
    const asset = path === '/' ? 'index.html' : path.slice(1)
    const types = {html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', png: 'image/png'}
    const body = await readFile(new URL('../../web/' + asset, import.meta.url)).catch(() => null)
    // Android WebView 124 reports a positive visualViewport but resolves dvh to zero.
    if (asset === 'styles.css' && body) {
      return route.fulfill({body: body.toString().replace(/\b\d+dvh\b/g, '0px'), contentType: 'text/css'})
    }
    return body ? route.fulfill({body, contentType: types[asset.split('.').pop()]}) : route.abort()
  })
  const back = () => page.evaluate(() => window.reflexHostBack())
  const events = () => page.evaluate(() => window.events)
  const enter = async (surface, extra = '') => {
    await page.goto(origin + '/?reflexHost=' + surface + extra + '#' + surface)
    await page.waitForFunction(() => window.events[0]?.event === 'ready')
    assert.equal((await events())[0].surface, surface)
    assert.equal(await page.locator('#tabbar:visible, .desktop-tabs:visible, #dock:visible, .top:visible').count(), 0)
  }
  await enter('feed')
  await page.waitForSelector('[data-reel-id="second"]')
  assert.equal(await page.locator('#feedStage').evaluate(node => node.clientHeight), 844)
  for (const [width, height] of [[440, 956], [756, 1158], [1158, 756], [390, 844]]) {
    await page.setViewportSize({width, height})
    await page.waitForFunction(h => document.querySelector('#feedStage').clientHeight === h, height)
    await page.evaluate(() => document.documentElement.style.setProperty('--vvh', '710px'))
    const layout = await page.locator('[data-feed-back]').evaluate(button => {
      const rect = button.getBoundingClientRect()
      const glass = getComputedStyle(button, '::before')
      const stage = button.closest('.feed-stage')
      return {
        height: rect.height, width: rect.width,
        glass: rect.height - parseFloat(glass.top) - parseFloat(glass.bottom),
        counter: stage.querySelector('.reel-pos').getBoundingClientRect().height,
        split: !!getComputedStyle(stage).getPropertyValue('--discussion'),
        bottom: stage.getBoundingClientRect().bottom,
        tappable: button.contains(document.elementFromPoint(rect.x + 22, rect.y + 2))
      }
    })
    await page.evaluate(() => window.dispatchEvent(new Event('resize')))
    assert.deepEqual(layout, {height: 44, width: 44, glass: 34, counter: 34,
      split: width > height, bottom: height, tappable: true})
  }
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '2/2')
  const second = page.locator('[data-reel-id="second"]')
  const draft = second.locator('.reel-overlay [data-feed-draft]').first()
  await draft.fill('Keep this draft')
  await second.locator('[data-reel-thread="second"]').first().click()
  await second.locator('.reel-comments-sheet').waitFor()
  await back()
  assert.equal((await events()).length, 1)
  await page.reload()
  await page.waitForFunction(() => document.querySelector('#feedPos')?.textContent === '2/2')
  assert.equal(await draft.inputValue(), 'Keep this draft')
  await second.locator('[data-feed-open]').click()
  await page.waitForSelector('#session.on .xterm')
  assert.equal((await events()).at(-1).terminal, true)
  await page.locator('#sKbdBtn').click()
  await page.locator('#sdock').waitFor()
  await page.evaluate(() => window.reflexSetHardwareKeyboard(true))
  assert.equal(await page.locator('#sdock').isVisible(), false)
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#termMount textarea')), true)
  assert.equal(await page.locator('#termMount textarea').getAttribute('inputmode'), 'none')
  await page.evaluate(() => window.reflexSetHardwareKeyboard(false))
  await page.locator('#sKbdBtn').click()
  await page.locator('#sdock').waitFor()
  await back()
  await back()
  assert.equal((await events()).at(-1).terminal, false)
  assert.equal(await draft.inputValue(), 'Keep this draft')
  await page.locator('[data-feed-back]').click()
  assert.equal((await events()).at(-1).event, 'exit')
  assert.deepEqual(await page.evaluate(() => window.iosEvents), await events())
  await page.setViewportSize({width: 1132, height: 800})
  await enter('desktops')
  await page.waitForSelector('[data-stream="mini"]')
  assert.equal(await page.getByText('Share this phone').getAttribute('href'), 'reflex-app://phone')
  await page.evaluate(() => window.reflexSetHardwareKeyboard(true))
  await page.locator('[data-stream="mini"]').click()
  const overlay = page.frameLocator('#desktopViewer')
  await overlay.locator('#rx-hotbar').waitFor()
  assert.equal((await events()).at(-1).streaming, true)
  const surface = overlay.locator('#surface')
  await surface.evaluate(() => window.__reflexOverlayApi.openKeyDeck())
  assert.equal(await surface.evaluate(() => window.__reflexOverlayApi.getState().keyDeckOpen), false)
  assert.equal(await overlay.locator('#rx-cam-toast').textContent(), 'Hardware keyboard connected')
  await page.evaluate(() => window.reflexSetHardwareKeyboard(false))
  assert.equal(await surface.evaluate(() => window.reflexHardwareKeyboard), false)
  await overlay.locator('[data-hb=settings]').click()
  await back()
  await overlay.locator('#rx-popover.open').waitFor({state: 'detached'})
  await back()
  assert.equal((await events()).at(-1).streaming, false)
  // A WebKit-hosted stream starts edge to edge without HTML fullscreen.
  await page.evaluate(() => { window.webkit.messageHandlers.reflexNative = {postMessage() {}} })
  await page.locator('[data-stream-ro="mini"]').click()
  await overlay.locator('body.reflex-fs-clean').waitFor()
  await overlay.locator('[data-hb=displays]').click()
  await overlay.getByText('Toggle Fullscreen').click()
  assert.equal(await overlay.locator('body').evaluate(() => window.iosEvents.at(-1).action), 'toggleFullscreen')
  await overlay.locator('[data-hb=back]').click()
  await page.waitForSelector('#desktopViewer', {state: 'detached'})
  assert.deepEqual(requests.filter(r => r.path === '/api/desktops/start').map(r => JSON.parse(r.body).readOnly), [false, true])
  await back()
  assert.equal((await events()).at(-1).event, 'exit')
  await page.setViewportSize({width: 390, height: 844})
  await enter('new', '&profile=codex%5Bwork%5D')
  assert.ok(await page.locator('#newSheet .card').evaluate(node => node.clientHeight > 140))
  await page.locator('#nsStartBtn:enabled').click()
  await page.waitForFunction(() => window.events.at(-1)?.event === 'created')
  assert.equal((await events()).at(-1).pane, 'created-1')
  assert.equal(JSON.parse(requests.find(r => r.path === '/api/spawn').body).profile, 'work')
  await enter('new')
  await page.locator('[data-newtab=resume]').click()
  await page.locator('[data-resume-idx]').first().click()
  await page.waitForFunction(() => window.events.at(-1)?.event === 'created')
  assert.equal((await events()).at(-1).pane, 'created-2')
  await page.reload()
  await page.locator('#newSheetClose').click()
  assert.equal((await events()).at(-1).event, 'exit')
  assert.ok(requests.every(({headers}) => !headers.authorization && headers.cookie?.includes('reflex_session=test-cookie')))
  assert.ok(!requests.some(({path}) => ['/api/desktops/launch', '/api/auth/cookie'].includes(path)))
  assert.ok(sockets.every(url => !new URL(url).searchParams.has('t')))
  assert.deepEqual(errors, [])
  await page.close()
  console.log('Cookie-only Feed, Desktops, New and Resume surfaces passed')
}
