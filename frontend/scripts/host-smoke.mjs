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
  posts[0].media = ['wide', 'tall'].map(name => ({kind: 'image', path: '/' + name + '.png'}))
  posts[1].media = [posts[0].media[1]]
  await page.context().addCookies([{name: 'reflex_session', value: 'test-cookie', url: origin, httpOnly: true}])
  await page.addInitScript(() => {
    window.reflexDeferPaletteFocus = location.search.includes("prewarm=1")
    if (location.search.includes('cached=1')) window.reflexPageVisible = false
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
    if (path === '/api/media') {
      const width = request.url().includes('wide') ? 1800 : 450
      return route.fulfill({contentType: 'image/svg+xml', body:
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="900"><rect width="100%" height="100%" fill="red"/></svg>`})
    }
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
      if (path === '/api/config') Object.assign(result, {canCreateFolder: true, newKeyword: 'fresh setup', newFolderParent: '/projects', machines: ['mini','mini2'], harness: 'claude', choices: ['claude', 'codex[work]']})
      if (path === '/api/folders') result.folders = [{path: '/demo'}]
      if (path === '/api/sessions') result.sessions = [{session: 'session-1', kind: 'codex', cwd: '/demo'}]
      if (path === '/api/profiles') result.names = ['codex[work]']
      if (path === '/api/candidates') {
        const action = {type: 'prompt', pane: 'demo'}
        result.ranked = [{action, bp: 9000}]
        result.decision = {decision: 'go', action}
      }
      if (path === '/api/send' || path === '/api/spawn' || path === '/api/resume') {
        result.id = state.receipts.length + 1
        state.receipts.push({id: result.id, ok: true, detail: 'created-' + result.id})
      }
      return route.fulfill({json: result})
    }
    const asset = path === '/' ? 'index.html' : path.slice(1)
    const types = {html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', png: 'image/png'}
    const body = await readFile(new URL('../../web/' + asset, import.meta.url)).catch(() => null)
    if (asset === 'index.html') {
      const probe = '<script>window.firstCanvas = getComputedStyle(document.documentElement).backgroundColor</script>'
      return route.fulfill({body: body.toString().replace('<link rel="manifest"', probe + '<link rel="manifest"'), contentType: 'text/html'})
    }
    // Android WebView 124 reports a positive visualViewport but resolves dvh to zero.
    if (asset === 'styles.css' && body) {
      return route.fulfill({body: body.toString().replace(/\b\d+dvh\b/g, '0px'), contentType: 'text/css'})
    }
    return body ? route.fulfill({body, contentType: types[asset.split('.').pop()]}) : route.abort()
  })
  const back = () => page.evaluate(() => window.reflexHostBack())
  const events = () => page.evaluate(() => window.events)
  let visit = 0
  const enter = async (surface, extra = '') => {
    await page.goto(origin + '/?reflexHost=' + surface + extra + '&visit=' + (++visit) + '#' + surface)
    await page.waitForFunction(() => window.events[0]?.event === 'ready')
    assert.equal((await events())[0].surface, surface)
    assert.equal(await page.locator('#tabbar:visible, .desktop-tabs:visible, #dock:visible, .top:visible').count(), 0)
  }
  await enter('feed', '&cached=1')
  await page.waitForSelector('[data-reel-id="first"]')
  await page.waitForTimeout(1650)
  assert.ok(!requests.some(r => r.path === '/api/feed/read'))
  await page.evaluate(() => window.reflexSetPageVisible(true))
  await page.locator('[data-feed-back]').click()
  const before = requests.filter(r => r.path === '/api/feed').length
  assert.equal(await page.evaluate(() => {
    const post = document.querySelector('[data-reel-id="first"]')
    window.reflexSetPageVisible(false)
    window.reflexSetPageVisible(true)
    return post.isConnected && post.offsetHeight > 0
  }), true)
  await page.locator('[data-feed-back]').click()
  assert.equal((await events()).filter(e => e.event === 'exit').length, 2)
  assert.ok(requests.filter(r => r.path === '/api/feed').length > before)
  await enter('feed')
  await page.waitForSelector('[data-reel-id="second"]')
  assert.equal(await page.locator('#feedStage').evaluate(node => node.clientHeight), 844)
  for (const [width, height] of [[440, 956], [756, 1158], [1158, 756], [1366, 1024], [390, 844]]) {
    await page.setViewportSize({width, height})
    await page.waitForFunction(h => document.querySelector('#feedStage').clientHeight === h, height)
    if (width > height) {
      for (const pointerType of ['mouse', 'touch']) {
        await page.evaluate(type => document.dispatchEvent(new PointerEvent('pointermove', {pointerType: type})), pointerType)
        await page.waitForFunction(() => document.documentElement.classList.contains('split-feed'))
        await page.waitForFunction(() => {
          const images = document.querySelectorAll('[data-reel-id="first"] .feed-img')
          return images.length === 2 && getComputedStyle(images[0].closest('.reel-media')).borderTopRightRadius === '0px' && getComputedStyle(document.querySelector('.reel[data-current] .reel-overlay')).borderRadius === '18px' && Math.abs(images[0].closest('.reel-media').clientWidth - (innerWidth - 380)) < 1 && [...images].every(img => img.complete && img.naturalWidth > 0)
        })
        assert.deepEqual(await page.locator('[data-reel-id="first"] .feed-carousel').evaluate(carousel => {
          const rect = carousel.getBoundingClientRect()
          // The discussion column can leave a fractional width during rotation.
          return [Math.abs(carousel.scrollWidth - rect.width * 2) <= 1, ...[...carousel.querySelectorAll('img')].map(img => {
            const box = img.getBoundingClientRect()
            const slide = img.parentElement.getBoundingClientRect()
            return box.top === rect.top && box.bottom === rect.bottom &&
              Math.abs(box.width / box.height - img.naturalWidth / img.naturalHeight) < 0.01 &&
              Math.abs(box.left + box.right - slide.left - slide.right) < 1
          })]
        }), [true, true, true])
        assert.deepEqual(await page.locator('#feedStage').evaluate(stage => {
          const r = stage.getBoundingClientRect()
          return [r.left, r.right, getComputedStyle(stage).boxShadow, document.querySelector('.feed-desk-nav').offsetWidth]
        }), [0, width, 'none', 0])
      }
    }
    if (width === 1158) {
      const track = page.locator('#feedTrack')
      const panel = page.locator('.reel[data-current] .reel-overlay')
      const frame = await panel.boundingBox()
      const mask = () => page.locator('#feedStage').evaluate(stage => {
        const style = getComputedStyle(stage, '::after')
        return [style.position, style.borderRadius, style.width, style.height, style.pointerEvents]
      })
      const corners = await mask()
      assert.deepEqual(corners, ['absolute', '18px', '778px', '756px', 'none'])
      assert.equal(await page.locator('[data-neighbor] .feed-img').first().getAttribute('loading'), 'eager')
      await track.evaluate(el => {
        window.panelChanges = []
        const observer = new MutationObserver(() => {
          const visible = [...el.querySelectorAll('.reel-overlay')].filter(node =>
            node.getClientRects().length && getComputedStyle(node).visibility === 'visible')
          window.panelChanges.push(visible.map(node => node.closest('.reel').dataset.reelId))
        })
        observer.observe(el, {subtree:true, attributes:true, attributeFilter:['data-current']})
      })
      assert.ok(frame.x > width - 380 && frame.x + frame.width < width && frame.y > 0)
      await track.evaluate(el => {
        el.dispatchEvent(new Event('touchstart'))
        el.style.scrollSnapType = 'none'
        el.scrollTop = el.clientHeight / 3
      })
      await page.waitForFunction(() => document.querySelector('.reel-media').getBoundingClientRect().top < -200)
      assert.deepEqual(await panel.boundingBox(), frame, 'discussion frame moved during scroll')
      assert.deepEqual(await mask(), corners)
      // Rock across the midpoint and pause long enough to trigger both the
      // intersection observer and the fallback settle timer, then cancel.
      for (const fraction of [0.68, 0.32, 0]) {
        await track.evaluate((el, f) => { el.scrollTop = el.clientHeight * f }, fraction)
        await page.waitForTimeout(165)
      }
      assert.deepEqual(await page.evaluate(() => window.panelChanges), [])
      await track.evaluate(el => { el.scrollTop = el.clientHeight })
      await page.waitForSelector('[data-reel-id="second"][data-current]')
      assert.deepEqual(await panel.boundingBox(), frame)
      assert.deepEqual(await page.evaluate(() => window.panelChanges), [['second']])
      await panel.locator('.reel-rbtn[data-reel-thread]').first().click()
      const sheet = page.locator('.reel[data-current] .reel-comments-sheet')
      await sheet.waitFor()
      assert.deepEqual(await sheet.boundingBox(), frame)
      await track.evaluate(el => { el.scrollTop = 0; el.style.scrollSnapType = '' })
      await page.waitForSelector('[data-reel-id="first"][data-current]')
      assert.equal(await page.locator('.reel-comments-sheet:visible').count(), 0)
      assert.ok(await page.locator('[data-feed-back]').isVisible())
      assert.deepEqual(await page.evaluate(() => window.panelChanges), [['second'], ['first']])
    }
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
  await second.locator('.reel-rbtn[data-reel-thread="second"]').first().click()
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
  await enter('desktops', '&terminalPrefs=' + encodeURIComponent(JSON.stringify({appearance: 'dark'})))
  await page.waitForSelector('[data-stream="mini"]')
  assert.deepEqual(await page.evaluate(() => [window.firstCanvas, getComputedStyle(document.body).backgroundColor]),
    ['rgb(11, 11, 13)', 'rgb(11, 11, 13)'])
  const widths = await page.evaluate(() => ['mouse', 'touch', 'mouse'].map(pointerType => {
    document.dispatchEvent(new PointerEvent('pointerdown', {pointerType, bubbles: true}))
    return document.getElementById('shell').getBoundingClientRect().width
  }))
  assert.deepEqual(widths, [920, 920, 920])
  assert.equal(await page.getByText('Share this phone').getAttribute('href'), 'reflex-app://phone')
  await page.evaluate(() => window.reflexSetHardwareKeyboard(true))
  // Reproduce a long list of desktops underneath the fixed stream.
  const oldOverflow = await page.evaluate(() => {
    document.querySelector('#shell').style.minHeight = '2500px'
    return getComputedStyle(document.documentElement).overflowY
  })
  await page.locator('[data-stream="mini"]').click()
  const overlay = page.frameLocator('#desktopViewer')
  await overlay.locator('#rx-hotbar').waitFor()
  assert.equal((await events()).at(-1).streaming, true)
  const surface = overlay.locator('#surface')
  assert.deepEqual(await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement)
    return [root.overflowY, root.scrollbarGutter, root.overscrollBehaviorY]
  }), ['hidden', 'auto', 'none'])
  await surface.evaluate(el => {
    el.style.cssText = 'position:fixed;inset:0'
    el.addEventListener('wheel', e => { window.remoteWheel = [e.deltaX, e.deltaY] })
  })
  await page.mouse.move(500, 300)
  await page.mouse.wheel(24, 120)
  await page.waitForFunction(() => document.querySelector('#desktopViewer').contentWindow.remoteWheel)
  assert.deepEqual(await surface.evaluate(() => [window.remoteWheel, window.scrollY,
    getComputedStyle(document.documentElement).overscrollBehaviorY]), [[24, 120], 0, 'none'])
  assert.equal(await page.evaluate(() => scrollY), 0)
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
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), oldOverflow)
  await page.evaluate(() => { document.querySelector('#shell').style.minHeight = '' })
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
  const query = page.locator('#paletteQuery')
  const row = key => page.locator('[data-palette-row="' + key + '"]')
  const created = () => page.waitForFunction(() => window.events.at(-1)?.event === 'created')
  await page.setViewportSize({width: 1133, height: 744})
  await enter('palette', '&prewarm=1')
  await row('s:demo').waitFor()
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'paletteQuery')
  assert.deepEqual(await page.evaluate(() => {
    window.reflexOpenPalette()
    return [document.activeElement.id, !!document.querySelector('[data-palette-row="s:demo"]')]
  }), ['paletteQuery', true])
  await enter('palette')
  await page.waitForFunction(() => document.activeElement.id === 'paletteQuery')
  await page.evaluate(() => window.reflexSetHardwareKeyboard(true))
  assert.equal(await query.getAttribute('inputmode'), 'none')
  await query.fill('Demo')
  await row('s:demo').waitFor()
  await query.press('Enter')
  await created()
  assert.equal((await events()).at(-1).pane, 'demo')
  assert.ok(!requests.some(r => r.path === '/api/send'))
  await enter('palette')
  await query.fill('@')
  await row('@mini2').waitFor()
  await query.press('ArrowDown')
  await query.press('Enter')
  assert.match(await page.locator('#paletteTokens').innerText(), /@mini/)
  await query.fill('/')
  await row('/codex[work]').waitFor()
  await query.fill('/codex[work] ')
  assert.match(await page.locator('#paletteTokens').innerText(), /codex\[work\]/)
  await query.press('Backspace')
  await query.press('Backspace')
  await query.fill('/resume ')
  await page.getByRole('option').first().waitFor()
  await query.press('Enter')
  await created()
  assert.equal(JSON.parse(requests.filter(r => r.path === '/api/resume').at(-1).body).session, 'session-1')
  await enter('palette')
  await query.fill('/folder ')
  await row('f:/demo').click()
  await query.press('Enter')
  await created()
  assert.equal(JSON.parse(requests.filter(r => r.path === '/api/spawn').at(-1).body).cwd, '/demo')
  await enter('palette')
  await query.fill('/new ')
  await row('new').waitFor()
  await query.press('Enter')
  await query.fill('test-project')
  await query.press('Enter')
  await created()
  assert.equal(JSON.parse(requests.filter(r => r.path === '/api/spawn').at(-1).body).newFolder, 'test-project')
  await enter('palette')
  await query.fill('/')
  await row('/new').waitFor()
  await query.fill('fresh setup for tablet UI')
  await query.press('Enter')
  assert.equal(await query.inputValue(), 'tablet-ui')
  await query.fill('../bad')
  await query.press('Enter')
  assert.match(await page.locator('.pal-foot').innerText(), /single folder/)
  await back()
  assert.equal(await query.inputValue(), 'fresh setup for tablet UI')
  await query.fill('Demo')
  await row('s:demo').waitFor()
  await query.evaluate(el => el.dispatchEvent(new InputEvent('beforeinput', {inputType: 'insertLineBreak', cancelable: true})))
  await created()
  await enter('palette')
  await query.fill('fix the layout')
  await query.press('Meta+Enter')
  await created()
  assert.equal((await events()).at(-1).pane, 'demo')
  assert.deepEqual(requests.filter(r => r.path === '/api/send').map(r => JSON.parse(r.body).text), ['fix the layout'])
  await enter('palette')
  await row('s:demo').waitFor()
  await query.press('Meta+Backspace')
  assert.equal(requests.filter(r => r.path === '/api/close').length, 0)
  await query.press('Meta+Backspace')
  await page.waitForFunction(() => !document.querySelector('#paletteQuery').readOnly)
  assert.equal(requests.filter(r => r.path === '/api/close').length, 1)
  await query.press('Escape')
  assert.equal((await events()).at(-1).event, 'exit')
  await enter('palette')
  await query.fill('fix the header')
  await query.press('Escape')
  await enter('palette')
  await query.press('Meta+z')
  assert.equal(await query.inputValue(), 'fix the header')
  await query.fill('Demo')
  await query.press('Meta+1')
  await created()
  assert.ok(requests.every(({headers}) => !headers.authorization && headers.cookie?.includes('reflex_session=test-cookie')))
  assert.ok(!requests.some(({path}) => ['/api/desktops/launch', '/api/auth/cookie'].includes(path)))
  assert.ok(sockets.every(url => !new URL(url).searchParams.has('t')))
  assert.deepEqual(errors, [])
  await page.close()
  console.log('Cookie-only Feed, Desktops, New, Resume and keyboard palette surfaces passed')
}
