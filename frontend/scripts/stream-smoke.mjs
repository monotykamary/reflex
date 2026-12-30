// Exercise the built overlay against the DOM and events used by the Voxl viewer.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright-core'

const browser = await chromium.launch({executablePath: process.env.CHROME_PATH})
let failed = false
try {
  // macOS: a stream losing focus must never re-focus its hidden textarea.
  const mac = await browser.newPage({viewport: {width: 1600, height: 900}})
  mac.setDefaultTimeout(5000)
  await mac.setContent(`
    <style>body{margin:0}#surface{width:100vw;height:75vh}</style>
    <div id="surface" tabindex="0"><canvas id="screen"></canvas></div>
    <textarea id="kbd"></textarea><div id="tools"><div id="display-picker">
    <button id="display-btn" onclick="document.querySelector('#display-menu').hidden=false"></button>
    <div id="display-menu" hidden><button onclick="this.parentElement.hidden=true">Main screen</button></div>
    </div></div><div id="status" style="display:none"></div>
  `)
  await mac.evaluate(() => {
    window.messages = []
    window.webkit = {messageHandlers: {reflexNative: {postMessage: m => messages.push(m)}}}
    window.remoteKeys = []
    for (const target of document.querySelectorAll('#kbd, #surface')) {
      target.addEventListener('keydown', e => remoteKeys.push(e.code))
    }
    window.blurs = 0
    window.addEventListener('blur', () => window.blurs++)
  })
  await mac.addScriptTag({path: new URL('../../web/voxl-overlay.js', import.meta.url).pathname})
  assert.ok(await mac.locator('#rx-toolbar').isVisible(), 'wide Mac starts with the unified slim toolbar')
  assert.equal(await mac.locator('#tools').isVisible(), false)
  await mac.waitForFunction(() => document.activeElement === document.querySelector('#kbd'))
  await mac.evaluate(() => {
    document.querySelector('#kbd').blur()
    window.__reflexNativeFullscreen(false, false)
  })
  assert.equal(await mac.evaluate(() => document.activeElement.id), '')
  assert.equal(await mac.evaluate(() => window.__reflexNativeCanCapture(.5, .4)), true)
  assert.equal(await mac.evaluate(() => window.__reflexNativeCanCapture(.5, .9)), false)
  await mac.evaluate(() => window.__reflexNativeCapture('captured'))
  assert.match(await mac.locator('#rx-cam-toast').innerText(), /Control \+ Option \+ Z/)
  assert.ok((await mac.locator('#rx-cam-toast').boundingBox()).height < 60)
  assert.equal(await mac.evaluate(() => document.activeElement.id), 'kbd')
  await mac.keyboard.press('a')
  await mac.evaluate(() => {
    for (const [key, code] of [[' ', 'Space'], ['q', 'KeyQ']]) {
      window.__reflexNativeKey('keydown', key, code, {meta: true})
      window.__reflexNativeKey('keyup', key, code, {meta: true})
    }
  })
  assert.deepEqual(await mac.evaluate(() => remoteKeys), ['KeyA', 'Space', 'KeyQ'])
  await mac.locator('[data-hb=displays]').click()
  await mac.getByText('Switch Mac Display').click()
  await mac.getByText('Main screen').click()
  assert.equal(await mac.locator('#display-btn').isVisible(), false)
  await mac.evaluate(() => document.querySelector('#tools').classList.add('read-only'))
  assert.equal(await mac.evaluate(() => window.__reflexNativeCanCapture(.5, .4)), false)
  assert.equal(await mac.evaluate(() => messages.at(-1).action), 'releaseCapture')
  await mac.evaluate(() => window.__reflexNativeCapture('released'))
  assert.equal(await mac.evaluate(() => window.blurs), 1)
  await mac.keyboard.press('b')
  assert.deepEqual(await mac.evaluate(() => remoteKeys), ['KeyA', 'Space', 'KeyQ'])
  await mac.evaluate(() => window.__reflexNativeCapture('unavailable'))
  assert.match(await mac.locator('#rx-cam-toast').innerText(), /Accessibility/)
  await mac.close()

  // Exercise the same touch targets used to select a Codex suggestion.
  const terminal = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true})
  terminal.setDefaultTimeout(3500)
  await terminal.setContent('<meta name="viewport" content="width=device-width"><div id="deck"></div>')
  await terminal.addStyleTag({content: await readFile(new URL('../../web/styles.css', import.meta.url), 'utf8')})
  await terminal.addScriptTag({path: new URL('../../web/keyboard.js', import.meta.url).pathname})
  await terminal.evaluate(() => {
    window.sent = []
    window.ReflexKeyboard.create(document.querySelector('#deck'), {
      variant: 'compact', frontmostApp: 'terminal', onData: bytes => window.sent.push(bytes),
    }).setLayer('symbols')
  })
  const key = symbol => terminal.locator('.rkbd-key .main').filter({hasText: symbol})
  await key('⇧').tap()
  await key('→').tap()
  await key('→').tap()
  assert.deepEqual(await terminal.evaluate(() => window.sent), ['\x1b[1;2C', '\x1b[C'])
  await terminal.close()

  for (const [width, height] of [
    [360, 780],
    [412, 892],
    [844, 390],
    [744, 1133],
    [1180, 820],
    [1366, 1024],
    [780, 810],
  ]) {
    const page = await browser.newPage({viewport: {width, height}, isMobile: true, hasTouch: true, deviceScaleFactor: width === 744 ? 2 : 1})
    const tablet = width >= 740 && height >= 700
    if (tablet) {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'platform', {value: 'MacIntel'})
        Object.defineProperty(navigator, 'maxTouchPoints', {value: 5})
      })
    }
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(3500)
    let playOnHost = false
    await page.route('https://reflex.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (['/voxl-overlay.js', '/keyboard.js'].includes(path)) {
        return route.fulfill({
          body: await readFile(new URL('../../web' + path, import.meta.url)),
          contentType: 'text/javascript',
        })
      }
      if (path === '/desktop/mini/reflex-host-audio') {
        if (route.request().method() === 'POST') playOnHost = new URL(route.request().url()).searchParams.get('play') === '1'
        return route.fulfill({json: {playOnHost, state: playOnHost ? 'local' : 'silent'}})
      }
      if (path !== '/desktop/mini/') return route.fulfill({json: {}})
      return route.fulfill({
        contentType: 'text/html',
        body: `
        <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>html,body{overflow:hidden;height:100%;margin:0}body{margin:0;display:flex;align-items:center;justify-content:center;height:100%;background:black}
        #surface{position:relative;transform-origin:0 0;width:min(100vw,160vh);aspect-ratio:1.6;background:#38435b}
        #pad{position:fixed;inset:0}#screen{pointer-events:none}
        #pointer{display:none;position:absolute;pointer-events:none;width:24px;height:24px;background:white}
        #surface.trackpad #pointer{display:block}
        #tools,#kbd{position:fixed}#kbd{opacity:0;pointer-events:none}</style>
        <div id="pad" hidden></div>
        <div id="surface" tabindex="0"><canvas id="screen" style="width:100%;height:100%;position:absolute"></canvas><div id="pointer"></div></div>
        <textarea id="kbd"></textarea>
        <div id="tools" class="mic"><button id="kb-btn"></button><button id="mic-btn" onclick="this.classList.toggle('on')"></button>
        <button id="tp-btn" onclick="pad.hidden=!surface.classList.toggle('trackpad',this.classList.toggle('on'))"></button></div>
        <script>
          window.received = []
          for (const type of ['pointermove','pointerdown','pointerup','wheel']) {
            surface.addEventListener(type, e => {
              received.push(e.type)
              if (type !== 'wheel' && e.pointerType !== 'mouse') return
              // Voxl pointer.ts toDesk, with a 2x 1920x1200 Mac desktop.
              const r = surface.getBoundingClientRect()
              const pixel = (fraction, size) => Math.max(0, Math.min(size - 1, Math.round(fraction * size)))
              window.deskPoint = [pixel((e.clientX-r.left)/r.width,3840),pixel((e.clientY-r.top)/r.height,2400)]
              if (type === 'pointerdown' && e.isTrusted) surface.setPointerCapture(e.pointerId)
            })
          }
          kbd.addEventListener('compositionend', e => received.push(e.data))
          window.SpeechRecognition = class {
            start() { this.onresult({results:[[{transcript:'Café 你好'}]]}); this.onend() }
            abort() {}
          }
        </script><script defer src="/voxl-overlay.js" data-reflex-host-audio></script>`,
      })
    })
    await page.goto('https://reflex.test/desktop/mini/')
    const bar = page.locator('#rx-toolbar')
    const touchCursor = page.locator('#pointer')
    await bar.waitFor()
    if (tablet) {
      await page.locator('[data-hb=settings]').tap()
      const host = page.locator('[data-host-audio]')
      await page.locator('[data-host-audio][aria-pressed]').waitFor()
      assert.equal(await host.getAttribute('aria-pressed'), 'false')
      for (const expected of [true, false]) {
        await host.tap()
        await page.locator('[data-host-audio][aria-pressed="' + expected + '"]').waitFor()
        assert.equal(playOnHost, expected)
      }
      await page.getByText('Mac Keyboard Mode', {exact: false}).tap()
      const toast = page.locator('#rx-cam-toast.show')
      const touchToast = await toast.boundingBox()
      assert.ok(touchToast.height < 60 && touchToast.y > height / 2)
      await touchCursor.waitFor()
      await page.mouse.move(width / 2, height / 2)
      assert.equal(await touchCursor.isVisible(), false, 'hardware trackpad has a single browser cursor')
      assert.notEqual(await page.locator('#screen').evaluate(el => getComputedStyle(el).cursor), 'none')
      const pointerToast = await toast.boundingBox()
      assert.equal(pointerToast.height, touchToast.height, 'mouse movement must not stretch a visible toast')
      if (width >= 760) assert.ok(pointerToast.y < height / 2)
      await page.mouse.click(width / 2, height / 2, {button: 'right'})
      assert.equal(await touchCursor.isVisible(), false)
      await page.touchscreen.tap(width / 2, height / 2)
      assert.equal(await touchCursor.isVisible(), true, 'finger input restores the remote cursor')
      await page.mouse.wheel(0, 10)
      await touchCursor.waitFor({state: 'hidden'})
      assert.equal(await page.locator('#kbd').isDisabled(), true)
      assert.equal(await bar.isVisible(), true)
      assert.equal(
        await page.evaluate(() => window.__reflexOverlayApi.getState().posture),
        height > width ? 'portrait' : 'landscape',
      )
      // Jump directly from center to the left bar, with and without Voxl's #pad.
      await page.locator('#surface').evaluate(el => el.style.width = '50vw')
      for (const mode of ['direct-touch', 'screen-trackpad']) {
        await page.evaluate(m => window.__reflexOverlayApi.setPointerMode(m), mode)
        await page.mouse.move(width / 2, height / 2)
        assert.deepEqual(await page.evaluate(() => deskPoint), [1920, 1200])
        await page.mouse.move(0, height / 2)
        assert.deepEqual(await page.evaluate(() => deskPoint), [0, 1200])
        await page.mouse.move(width - 1, height / 2)
        assert.deepEqual(await page.evaluate(() => deskPoint), [3839, 1200])
        await page.mouse.click(width * 3 / 8, height / 2)
        assert.deepEqual(await page.evaluate(() => deskPoint), [960, 1200])
      }
      await page.evaluate(() => window.__reflexOverlayApi.setZoom(2.5))
      await page.mouse.move(width * 3 / 8, height / 2)
      assert.deepEqual(await page.evaluate(() => deskPoint), [1536, 1200])
      await page.evaluate(() => {
        window.__reflexOverlayApi.setZoom(1)
        surface.style.width = ''
        received.length = 0
      })
    }
    const micBtn = page.locator('#rx-toolbar [data-hb=mic]')
    if (await micBtn.isVisible()) {
      await micBtn.tap()
    } else {
      await page.locator('#rx-toolbar [data-tb=overflow]').tap()
      await page.locator('#rx-popover').getByText('Reflex Microphone', {exact: true}).tap()
    }
    await page.locator('#rx-toolbar [data-hb=mic][aria-pressed=true]').waitFor({state: 'attached'})
    await page.locator('[data-hb=layout]').tap()
    const trackpadHint = page.getByText('Tap to click · hold to drag', {exact: true})
    assert.equal(await trackpadHint.evaluate(el => getComputedStyle(el).textAlign), 'right')
    await page.getByText('Dedicated Trackpad deck', {exact: true}).tap()
    assert.equal(await bar.isVisible(), true, 'Slim toolbar persists when Trackpad deck opens')
    async function checkFit(selector) {
      await page.locator(selector).waitFor()
      const screen = await page.locator('#surface').boundingBox()
      const deck = await page.locator(selector).boundingBox()
      assert.ok(
        screen.height > 20 && screen.y >= -1 && screen.y + screen.height <= deck.y + 1,
        JSON.stringify({width, height, screen, deck}),
      )
    }
    await checkFit('#rx-trackpad-deck')
    await page.locator('#rx-tp-well').tap()
    assert.equal(await touchCursor.isVisible(), true, 'touch-deck synthetic mouse events keep the cursor visible')
    assert.deepEqual(await page.evaluate(() => received), ['pointerdown', 'pointerup'])
    if (tablet) assert.deepEqual(await page.evaluate(() => deskPoint), [1536, 1200], 'switching to fingers keeps the last pointer position')
    assert.equal(await page.locator('#rx-scroll-wheel').count(), 0)
    const pad = await page.locator('#rx-tp-well').boundingBox()
    await page.mouse.move(pad.x + pad.width / 2, pad.y + pad.height / 3)
    await page.mouse.down()
    await page.mouse.move(pad.x + pad.width / 2, pad.y + pad.height / 3 + 24, {steps: 3})
    await page.mouse.move(pad.x, pad.y + pad.height / 2)
    assert.equal(await page.evaluate(() => deskPoint[0]), 0, 'hardware movement on the deck is absolute')
    await page.mouse.up()
    assert.equal(await page.evaluate(() => received.at(-1)), 'pointermove')
    await page.locator('[data-tp-action=kbd]').tap()
    await page.locator('#rx-keydeck-host .rkbd').waitFor()
    assert.equal(await bar.isVisible(), true, 'Slim toolbar persists when KeyDeck opens')
    await checkFit('#rx-keydeck-host')
    const dictateBtn = page.locator('#rx-toolbar [data-tb=dictate]')
    if (await dictateBtn.isVisible()) {
      await dictateBtn.tap()
    } else {
      await page.locator('#rx-toolbar [data-tb=overflow]').tap()
      await page.locator('#rx-popover').getByText('Voice Typing', {exact: true}).tap()
    }
    await page.locator('#rx-toolbar [data-tb=dict-ok]').tap()
    assert.equal(await page.evaluate(() => received.at(-1)), 'Café 你好')
    assert.equal(await page.locator('#rx-toolbar [data-hb=mic]').getAttribute('aria-pressed'), 'false')
    await page.evaluate(() => window.__reflexOverlayApi.closeKeyDeck())
    await bar.waitFor()
    await page.evaluate(() => window.__reflexOverlayApi.setHotbarCollapsed(true))
    await page.locator('#rx-hotbar-pill').waitFor()
    await page.locator('#surface').tap()
    await page.locator('#rx-hotbar-pill.busy').waitFor()
    await page.locator('#rx-hotbar-pill:not(.busy)').waitFor()
    if (width === 360 || width === 744) {
      // A remote text cursor normally opens the IME. The same tap with the
      // deck visible must leave it closed, including after a resize.
      await page.locator('#surface').tap()
      await page.evaluate(() => {
        const cursor = document.createElement('canvas')
        cursor.width = 8
        cursor.height = 20
        const ctx = cursor.getContext('2d')
        ctx.fillRect(0, 0, 8, 2)
        ctx.fillRect(3, 0, 2, 20)
        ctx.fillRect(0, 18, 8, 2)
        surface.style.cursor = 'url("' + cursor.toDataURL() + '"), text'
      })
      await page.waitForFunction(() => document.activeElement === kbd)
      await page.evaluate(() => window.__reflexOverlayApi.openKeyDeck())
      await page.locator('#rx-keydeck-host').waitFor()
      assert.equal(await page.locator('#kbd').isDisabled(), true)
      await page.evaluate(() => window.dispatchEvent(new Event('resize')))
      await page.locator('#surface').tap()
      assert.equal(await page.locator('#kbd').isDisabled(), true)
      assert.equal(await page.evaluate(() => document.activeElement === kbd), false)
      await page.evaluate(() => document.getElementById('kb-btn').click())
      assert.equal(await page.locator('#rx-keydeck-host').isVisible(), false)
      assert.equal(await page.evaluate(() => document.activeElement === kbd), true)
      await page.evaluate(() => window.reflexSetHardwareKeyboard(true))
      await page.locator('#surface').tap()
      assert.equal(await page.locator('#kbd').isDisabled(), true)
      await page.evaluate(() => window.reflexSetHardwareKeyboard(false))
      await page.evaluate(() => window.__reflexOverlayApi.openKeyDeck())
      await page.locator('#rx-keydeck-host').waitFor()
      await page.evaluate(() => window.reflexSetHardwareKeyboard(true))
      assert.equal(await page.locator('#rx-keydeck-host').isVisible(), false)
    }
    if (width === 744) {
      await page.addInitScript(() => {
        window.actions = []
        window.webkit = {messageHandlers: {reflexNative: {postMessage: m => actions.push(m.action)}}}
      })
      await page.reload()
      await bar.waitFor()
      await page.evaluate(() => {
        window.__reflexNativeFullscreen(true, false)
        surface.style.cursor = 'none'
        surface.style.width = '50vw'
      })
      // Even a host with the previous native bridge must never be asked to lock.
      assert.equal(await page.evaluate(() => typeof window.__reflexNativeCanCapture), 'undefined')
      for (const mode of ['direct-touch', 'screen-trackpad']) {
        await page.evaluate(m => window.__reflexOverlayApi.setPointerMode(m), mode)
        for (const retainTarget of [true, false]) {
          await page.evaluate(retain => {
            surface.setPointerCapture = retain ? Element.prototype.setPointerCapture : () => {}
            received.length = 0
          }, retainTarget)
          await page.mouse.move(width / 2, height / 2)
          assert.equal(await page.locator('#screen').evaluate(el => getComputedStyle(el).cursor), 'default')
          assert.equal(await touchCursor.isVisible(), false)
          await page.mouse.down()
          await page.mouse.move(0, height / 2)
          await page.mouse.up()
          assert.deepEqual(await page.evaluate(() => deskPoint), [0, 1200])
          assert.deepEqual(await page.evaluate(() => received), ['pointermove', 'pointerdown', 'pointermove', 'pointerup'])
        }
        await page.evaluate(() => {
          surface.style.transform = 'translate(-40px, -25px) scale(1.25)'
          window.__reflexOverlayApi.setZoom(2.5)
          received.length = 0
        })
        const box = await page.locator('#screen').boundingBox()
        const x = box.x + box.width * .25
        const y = box.y + box.height * .75
        await page.mouse.click(x, y, {button: 'right'})
        assert.deepEqual(await page.evaluate(() => deskPoint), [960, 1800], 'pan and zoom use the displayed image rectangle')
        assert.deepEqual(await page.evaluate(() => received), ['pointermove', 'pointerdown', 'pointerup'])
        await page.evaluate(() => {
          surface.style.transform = ''
          window.__reflexOverlayApi.setZoom(1)
        })
      }
      assert.deepEqual(await page.evaluate(() => actions), [])
    }
    assert.deepEqual(errors, [])
    console.log('Stream controls passed', width, height)
    await page.close()
  }

  // Meniscus × Nimvo 1.14 Unified Slim Toolbar, Independent Input Modes & Live Context Tests
  {
    const page = await browser.newPage({viewport: {width: 960, height: 760}, isMobile: true, hasTouch: true})
    page.setDefaultTimeout(4500)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))

    let hostCtx = {ok: true, bundleId: 'com.apple.Safari', appName: 'Safari', locked: false, focusGen: 1, supported: true}
    const actionsSent = []

    await page.route('https://reflex.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (['/voxl-overlay.js', '/keyboard.js'].includes(path)) {
        return route.fulfill({
          body: await readFile(new URL('../../web' + path, import.meta.url)),
          contentType: 'text/javascript',
        })
      }
      if (path === '/desktop/mini/reflex-desktop-context') {
        return route.fulfill({json: hostCtx})
      }
      if (path === '/desktop/mini/reflex-desktop-action') {
        const body = JSON.parse(route.request().postData() || '{}')
        actionsSent.push(body)
        if (body.action === 'lock') {
          hostCtx = {...hostCtx, locked: true, focusGen: hostCtx.focusGen + 1}
        }
        return route.fulfill({json: {ok: true, action: body.action}})
      }
      if (path === '/api/desktops/apps') {
        return route.fulfill({
          json: {
            ok: true,
            apps: [{id: 'com.apple.Safari', name: 'Safari', running: true}],
          },
        })
      }
      if (path !== '/desktop/mini/') return route.fulfill({json: {ok: true}})
      return route.fulfill({
        contentType: 'text/html',
        body: `
          <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
          <style>html,body{overflow:hidden;height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;background:#090b10}
          #surface{position:relative;width:min(100vw,160vh);aspect-ratio:1.6;background:#38435b}
          #pad{position:fixed;inset:0}#tools,#kbd{position:fixed}#kbd{opacity:0;pointer-events:none}</style>
          <div id="pad" hidden></div>
          <div id="surface" tabindex="0"><canvas id="screen" style="width:100%;height:100%;position:absolute"></canvas><div id="pointer"></div></div>
          <textarea id="kbd"></textarea>
          <div id="tools" class="mic"><button id="kb-btn"></button><button id="mic-btn"></button><button id="tp-btn"></button></div>
          <script>
            window.surfacePointerLeaks = []
            window.surfaceKeys = []
            for (const t of ['pointerdown', 'pointermove', 'pointerup']) {
              surface.addEventListener(t, e => {
                if (e.pointerId !== -2) window.surfacePointerLeaks.push(t)
              })
            }
            surface.addEventListener('keydown', e => {
              window.surfaceKeys.push({key: e.key, code: e.code, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey})
            })
          </script>
          <script defer src="/voxl-overlay.js" data-reflex-desktop-controls></script>`,
      })
    })

    await page.goto('https://reflex.test/desktop/mini/')
    const toolbar = page.locator('#rx-toolbar')
    await toolbar.waitFor()

    // 1. Live Focus Context: Safari frontmost app icon appears when unlocked & supported
    await page.locator('#rx-toolbar [data-tb=front-app]').waitFor()
    assert.equal(await page.locator('#rx-unlock-pill.show').count(), 0)

    // 1b. Cold tap on [data-tb="front-app"] BEFORE KeyDeck is mounted loads /keyboard.js and opens .rkbd-cmd-grid (NOT #rx-quick),
    // and fades .rkbd-grid to opacity: 0 / pointer-events: none!
    assert.equal(await page.evaluate(() => window.__reflexOverlayApi.getKeyDeck()), null)
    await page.locator('#rx-toolbar [data-tb=front-app]').tap()
    await page.locator('#rx-keydeck-host .rkbd-cmd-grid:not([hidden])').waitFor()
    assert.equal(await page.locator('#rx-quick').isVisible(), false, 'Cold front-app tap must open Command Grid, not #rx-quick')
    await page.waitForFunction(() => {
      const g = document.querySelector('#rx-keydeck-host .rkbd-grid')
      if (!g) return false
      const cs = getComputedStyle(g)
      return cs.opacity === '0' && cs.pointerEvents === 'none'
    })
    assert.ok(
      (await page.locator('#rx-keydeck-host .rkbd-cmd-tile').count()) >= 4,
      'Cold Command Grid renders curated Safari command tiles',
    )
    // Close Command Grid
    await page.locator('#rx-toolbar [data-tb=front-app]').tap()
    await page.locator('#rx-keydeck-host .rkbd-cmd-grid[hidden]').waitFor({state: 'attached'})

    // 1c. Switching Toolbar Style Slim -> Classic -> Slim while KeyDeck is mounted cleanly toggles .rkbd-accessory!
    assert.equal(await page.locator('#rx-keydeck-host .rkbd-accessory').isVisible(), false)
    await page.locator('#rx-toolbar [data-tb=settings]').tap()
    await page.locator('#rx-popover').getByText('Toolbar Style', {exact: true}).tap()
    await page.locator('#rx-keydeck-host .rkbd-accessory').waitFor()
    assert.equal(await page.locator('#rx-keydeck-host .rkbd').getAttribute('data-external-toolbar'), '0')
    assert.ok((await page.locator('#rx-keydeck-host .rkbd-accessory button').count()) > 0)
    await page.evaluate(() => window.__reflexOverlayApi.openPopover('settings'))
    await page.locator('#rx-popover').getByText('Toolbar Style', {exact: true}).tap()
    assert.equal(await page.locator('#rx-keydeck-host .rkbd-accessory').isVisible(), false)
    assert.equal(await page.locator('#rx-keydeck-host .rkbd').getAttribute('data-external-toolbar'), '1')
    // Toggle Live Mirror Dictation in Settings (defaults false -> true -> false)
    assert.equal(await page.evaluate(() => window.__reflexOverlayApi.getState().liveMirror), false)
    await page.locator('#rx-toolbar [data-tb=settings]').tap()
    await page.locator('#rx-popover').getByText('Live Mirror Dictation', {exact: true}).tap()
    assert.equal(await page.evaluate(() => window.__reflexOverlayApi.getState().liveMirror), true)
    assert.equal(await page.evaluate(() => window.__reflexOverlayApi.getKeyDeck().getState().liveMirror), true)
    await page.locator('#rx-toolbar [data-tb=settings]').tap()
    await page.locator('#rx-popover').getByText('Live Mirror Dictation', {exact: true}).tap()
    assert.equal(await page.evaluate(() => window.__reflexOverlayApi.getState().liveMirror), false)

    // 2. Toolbar persists when KeyDeck opens & Mac vs Mac+Mini-Pad keeps #surface height invariant!
    assert.equal(await toolbar.isVisible(), true, 'Slim toolbar persists when KeyDeck opens')
    const macSurfaceBox = await page.locator('#surface').boundingBox()
    await page.locator('#rx-toolbar [data-tb=mac-pad]').tap()
    await page.locator('.rkbd-minipad-slot, #rx-mini-pad, .rkbd-mini-pad').first().waitFor()
    const macPadSurfaceBox = await page.locator('#surface').boundingBox()
    assert.ok(
      Math.abs(macSurfaceBox.height - macPadSurfaceBox.height) <= 1,
      `Mac vs Mac+Mini-Pad must keep #surface height invariant: ${macSurfaceBox.height} vs ${macPadSurfaceBox.height}`,
    )

    // 2b. Tapping frontmost app icon opens in-place 4-column Command Grid (Safari presets) without shifting #surface!
    await page.locator('#rx-toolbar [data-tb=front-app]').tap()
    await page.locator('#rx-keydeck-host .rkbd-cmd-grid:not([hidden])').waitFor()
    assert.ok(
      (await page.locator('#rx-keydeck-host .rkbd-cmd-tile').count()) >= 4,
      'Command grid renders curated Safari command tiles',
    )
    const cmdGridSurfaceBox = await page.locator('#surface').boundingBox()
    assert.ok(
      Math.abs(macSurfaceBox.height - cmdGridSurfaceBox.height) <= 1,
      `Command grid must keep #surface height invariant: ${macSurfaceBox.height} vs ${cmdGridSurfaceBox.height}`,
    )
    await page.locator('#rx-toolbar [data-tb=front-app]').tap()

    // 3. Abc mode injects latchable ⌘ ⌃ ⌥ modifiers into Zone 2 and fires real Mac chords (including beforeinput deleteContentBackward)!
    await page.locator('#rx-toolbar [data-tb=abc]').tap()
    await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').waitFor()
    await page.locator('#rx-toolbar [data-tb=abc-mod-ctrl]').waitFor()
    await page.locator('#rx-toolbar [data-tb=abc-mod-alt]').waitFor()
    await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').tap()
    assert.equal(await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').getAttribute('data-mod-state'), 'one-shot')
    await page.evaluate(() => { window.surfaceKeys.length = 0 })
    await page.keyboard.press('c')
    const sentKeys = await page.evaluate(() => window.surfaceKeys)
    assert.ok(sentKeys.some((k) => k.code === 'KeyC' && k.meta === true), `Expected Cmd+C chord, got ${JSON.stringify(sentKeys)}`)
    assert.equal(await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').getAttribute('data-mod-state'), 'off')
    // beforeinput deleteContentBackward with ⌘ active dispatches ⌘Backspace!
    await page.waitForTimeout(50)
    await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').tap()
    assert.equal(await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').getAttribute('data-mod-state'), 'one-shot')
    await page.evaluate(() => {
      window.surfaceKeys.length = 0
      document.getElementById('kbd').dispatchEvent(
        new InputEvent('beforeinput', {inputType: 'deleteContentBackward', bubbles: true, cancelable: true}),
      )
    })
    const backKeys = await page.evaluate(() => window.surfaceKeys)
    assert.ok(
      backKeys.some((k) => k.code === 'Backspace' && k.meta === true),
      `Expected Cmd+Backspace from beforeinput deleteContentBackward, got ${JSON.stringify(backKeys)}`,
    )
    assert.equal(await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').getAttribute('data-mod-state'), 'off')
    await page.locator('#rx-toolbar [data-tb=abc]').tap()

    // 4. Grip drag docks to right edge with dotted preview and ZERO pointer leakage to #surface!
    await page.evaluate(() => { window.surfacePointerLeaks.length = 0 })
    const gripBox = await page.locator('#rx-toolbar .rx-tb-grip').boundingBox()
    await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(945, 320, {steps: 6})
    assert.equal(await page.locator('#rx-dock-preview.show').isVisible(), true, 'Dotted dock preview appears during grip drag')
    await page.mouse.up()
    assert.equal(await toolbar.getAttribute('data-edge'), 'right')
    assert.deepEqual(await page.evaluate(() => window.surfacePointerLeaks), [], 'Grip drag must leak ZERO pointer events to #surface')
    await page.waitForFunction(() => !document.getElementById('rx-toolbar').classList.contains('snapping'))

    // 4b. End-drag resize on vertical rail adjusts maxSlots & sheds excess Zone 2 items behind overflow
    const resizeBox = await page.locator('#rx-toolbar .rx-tb-resize-handle').boundingBox()
    await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2 - 220, {steps: 5})
    await page.mouse.up()
    assert.ok(await page.evaluate(() => window.__reflexOverlayApi.getState().toolbarMaxSlots) < 10)
    assert.equal(await page.locator('#rx-toolbar [data-tb=overflow]').isVisible(), true)

    // 5. Outward edge tuck (>24px right) + amber dot + 2-stage glass-first unfurl!
    await page.evaluate(() => window.__reflexOverlayApi.setAgentState({status: 'blocked', blockedCount: 2}))
    const tbBox = await toolbar.boundingBox()
    await page.mouse.move(tbBox.x + 8, tbBox.y + tbBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(tbBox.x + 48, tbBox.y + tbBox.height / 2, {steps: 4})
    await page.mouse.up()
    await page.locator('#rx-tuck-tab').waitFor()
    assert.equal(await page.locator('#rx-tuck-tab .rx-tuck-amber-dot').isVisible(), true, 'Blocked count renders amber dot above tuck tab')
    await page.locator('#rx-tuck-tab').tap()
    await toolbar.waitFor()
    assert.equal(await toolbar.isVisible(), true, 'Tapping tuck tab unfurls slim toolbar')

    // 6. Real Lock action + Host locked: true shows #rx-unlock-pill and hides frontmost app icon!
    const lockBtn = page.locator('#rx-toolbar [data-tb=lock]')
    if (await lockBtn.isVisible()) {
      await lockBtn.tap()
    } else {
      await page.locator('#rx-toolbar [data-tb=overflow]').tap()
      await page.locator('#rx-popover').getByText('Lock Mac', {exact: true}).tap()
    }
    await page.locator('#rx-unlock-pill.show').waitFor()
    assert.equal(actionsSent.some((a) => a.action === 'lock'), true, 'Lock button calls real reflex-desktop-action')
    assert.equal(await page.locator('#rx-toolbar [data-tb=front-app]').count(), 0, 'Frontmost app icon hides when host is locked')
    // Clicking Unlock raises KeyDeck but NEVER optimistically hides #rx-unlock-pill while host stays locked!
    await page.locator('#rx-unlock-pill').tap()
    await page.locator('#rx-keydeck-host .rkbd').waitFor()
    assert.equal(await page.locator('#rx-unlock-pill.show').isVisible(), true)

    // 7. Linux graceful degradation (supported: false) hides Lock & Frontmost App icon
    hostCtx = {ok: true, bundleId: null, appName: null, locked: false, focusGen: 3, supported: false}
    await page.evaluate(() => window.__reflexOverlayApi.pollDesktopContext(true))
    assert.equal(await page.locator('#rx-unlock-pill.show').count(), 0)
    assert.equal(await page.locator('#rx-toolbar [data-tb=front-app]').count(), 0)
    assert.equal(await page.locator('#rx-toolbar [data-tb=lock]').count(), 0)

    // 8. 250ms Dark Slate Hinge-Fold Veil on postMessage reflex:native-posture folding transition + unfolded normalization
    await page.evaluate(() => {
      window.postMessage(
        {
          type: 'reflex:native-posture',
          detail: {posture: 'clamshell', aspect: 1.33, hingeAngle: 110, transition: 'folding'},
        },
        location.origin,
      )
    })
    await page.locator('#rx-fold-veil.show').waitFor()
    await page.waitForFunction(() => !document.getElementById('rx-fold-veil').classList.contains('show'))
    assert.equal(await page.evaluate(() => window.__reflexOverlayApi.getState().posture), 'clamshell')
    await page.evaluate(() => {
      window.postMessage(
        {
          type: 'reflex:native-posture',
          detail: {posture: 'unfolded', transition: 'settled'},
        },
        location.origin,
      )
    })
    await page.waitForFunction(() => window.__reflexOverlayApi.getState().posture === 'landscape')
    assert.equal(await page.evaluate(() => window.__reflexOverlayApi.getState().posture), 'landscape')

    assert.deepEqual(errors, [])
    console.log('Meniscus x Nimvo 1.14 overlay tests passed')
    await page.close()
  }

  // Adversarial Review Regression Suite:
  // XSS sanitization, 320px/375px/Abc zero-overlap budgeting, async Command Grid stale-focus rejection,
  // honest stats popover, overflow app:<bundle> launch, Peek draft preservation + live /api/state tuck dot,
  // seam downward tuck + >=40px tuck hit pad, unlock-request without blind pointer click, and Abc one-shot IME!
  {
    const page = await browser.newPage({viewport: {width: 375, height: 812}, isMobile: true, hasTouch: true})
    page.setDefaultTimeout(4500)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))

    const xssPayload = '<img src=x onerror="window.__xssFired=1">EvilApp'
    const peekXssTitle = '<img src=x onerror="window.__xssFired=2">EvilAgent'
    const peekXssBody = '<img src=x onerror="window.__xssFired=3">Question?'
    let hostCtx = {ok: true, bundleId: 'com.apple.Safari', appName: xssPayload, locked: false, focusGen: 10, supported: true}
    let statePayload = {
      agents: [],
      inbox: [{id: 'info-1', kind: 'ready', title: 'Done notice', body: 'Non-actionable'}],
    }
    let sendReplyOk = false
    let actionReturnMalformed = false
    const launchedBundles = []

    await page.route('https://reflex.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (['/voxl-overlay.js', '/keyboard.js'].includes(path)) {
        return route.fulfill({
          body: await readFile(new URL('../../web' + path, import.meta.url)),
          contentType: 'text/javascript',
        })
      }
      if (path === '/desktop/mini/reflex-desktop-context') {
        return route.fulfill({json: hostCtx})
      }
      if (path === '/desktop/mini/reflex-desktop-action') {
        if (actionReturnMalformed) {
          return route.fulfill({status: 200, contentType: 'text/plain', body: 'not-json'})
        }
        const body = JSON.parse(route.request().postData() || '{}')
        return route.fulfill({json: {ok: true, action: body.action}})
      }
      if (path === '/api/desktops/apps') {
        const body = JSON.parse(route.request().postData() || '{}')
        if (body.bundle) {
          launchedBundles.push(body.bundle)
          return route.fulfill({json: {ok: true}})
        }
        return route.fulfill({
          json: {
            ok: true,
            apps: [{id: 'com.apple.Notes', name: xssPayload, running: true}],
          },
        })
      }
      if (path === '/api/state') {
        return route.fulfill({json: statePayload})
      }
      if (path === '/api/send') {
        if (!sendReplyOk) {
          return route.fulfill({status: 200, json: {ok: false, error: 'Agent busy'}})
        }
        return route.fulfill({status: 200, json: {ok: true}})
      }
      if (path !== '/desktop/mini/') return route.fulfill({json: {ok: true}})
      return route.fulfill({
        contentType: 'text/html',
        body: `
          <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
          <style>html,body{overflow:hidden;height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;background:#090b10}
          #surface{position:relative;width:100vw;aspect-ratio:1.6;background:#38435b}
          #pad{position:fixed;inset:0}#tools,#kbd{position:fixed}#kbd{opacity:0;pointer-events:none}</style>
          <div id="pad" hidden></div>
          <div id="surface" tabindex="0"><canvas id="screen" style="width:100%;height:100%;position:absolute"></canvas><div id="pointer"></div></div>
          <textarea id="kbd"></textarea>
          <div id="tools" class="mic"><button id="kb-btn"></button><button id="mic-btn"></button><button id="tp-btn"></button></div>
          <script>
            window.__xssFired = 0
            window.nativeMsgs = []
            window.webkit = {messageHandlers: {reflexNative: {postMessage: m => window.nativeMsgs.push(m)}}}
            window.surfaceKeys = []
            window.surfaceClicks = []
            window.imeTexts = []
            surface.addEventListener('keydown', e => window.surfaceKeys.push({key: e.key, code: e.code, meta: e.metaKey}))
            surface.addEventListener('pointerdown', e => { if (e.pointerId === -2) window.surfaceClicks.push('down') })
            kbd.addEventListener('compositionend', e => window.imeTexts.push(e.data))
          </script>
          <script defer src="/voxl-overlay.js" data-reflex-desktop-controls></script>`,
      })
    })

    await page.goto('https://reflex.test/desktop/mini/')
    const toolbar = page.locator('#rx-toolbar')
    await toolbar.waitFor()

    // Helper: assert ZERO bounding-box overlap between visible toolbar buttons AND >=36px hit targets AND within viewport!
    async function assertToolbarNoOverlap(label) {
      const report = await page.evaluate(() => {
        const tb = document.getElementById('rx-toolbar')
        const vw = window.innerWidth
        const tbRect = tb.getBoundingClientRect()
        const btns = Array.from(tb.querySelectorAll('.rx-tb-btn')).filter((b) => {
          const cs = getComputedStyle(b)
          return !b.hidden && cs.display !== 'none' && cs.visibility !== 'hidden'
        })
        const rects = btns.map((b) => {
          const r = b.getBoundingClientRect()
          return {id: b.dataset.tb, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height}
        })
        const overlaps = []
        for (let i = 0; i < rects.length; i++) {
          for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i]
            const b = rects[j]
            const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left)
            const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
            if (xOverlap > 0.5 && yOverlap > 0.5) overlaps.push([a.id, b.id, xOverlap, yOverlap])
          }
        }
        const tooSmall = rects.filter((r) => r.width < 35.5 || r.height < 35.5)
        return {vw, tbLeft: tbRect.left, tbRight: tbRect.right, count: rects.length, overlaps, tooSmall}
      })
      assert.deepEqual(report.overlaps, [], `${label}: zero overlap (${JSON.stringify(report)})`)
      assert.deepEqual(report.tooSmall, [], `${label}: all targets >=36px (${JSON.stringify(report)})`)
      assert.ok(report.tbLeft >= -1 && report.tbRight <= report.vw + 1, `${label}: fits inside viewport (${JSON.stringify(report)})`)
    }

    // 1. 375px portrait normal & Abc mode: zero overlap, >=36px targets
    await assertToolbarNoOverlap('375px normal')
    await page.locator('#rx-toolbar [data-tb=abc]').tap()
    await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').waitFor()
    await assertToolbarNoOverlap('375px Abc')

    // 1b. Abc one-shot modifier applies ONLY to first char of IME insertion + fast separate keystroke is NOT eaten!
    await page.locator('#rx-toolbar [data-tb=abc-mod-meta]').tap()
    await page.evaluate(() => {
      window.surfaceKeys.length = 0
      window.imeTexts.length = 0
      const kbd = document.getElementById('kbd')
      kbd.dispatchEvent(new InputEvent('beforeinput', {inputType: 'insertText', data: 'abc', bubbles: true, cancelable: true}))
      // Fast separate keystroke 10ms later with different char must NOT be suppressed
      const e = new InputEvent('beforeinput', {inputType: 'insertText', data: 'z', bubbles: true, cancelable: true})
      window.__fastZDefaultPrevented = !kbd.dispatchEvent(e)
    })
    assert.deepEqual(
      await page.evaluate(() => window.surfaceKeys.filter((k) => k.code !== 'MetaLeft')),
      [{key: 'a', code: 'KeyA', meta: true}],
      'One-shot Cmd must apply ONLY to first char of multi-char IME insertion',
    )
    assert.deepEqual(await page.evaluate(() => window.imeTexts), ['bc'], 'Remaining IME chars pass normally without Cmd')
    assert.equal(await page.evaluate(() => window.__fastZDefaultPrevented), false, 'Fast unrelated keystroke must not be swallowed')

    // 2. 320px portrait normal & Abc mode: zero overlap, >=36px targets!
    await page.setViewportSize({width: 320, height: 640})
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await assertToolbarNoOverlap('320px Abc')
    await page.locator('#rx-toolbar [data-tb=abc]').tap()
    await assertToolbarNoOverlap('320px normal')

    // 3. Stats popover NEVER shows fabricated 60 fps / LAN / 6.4 ms / Tailscale HTTPS
    await page.evaluate(() => window.__reflexOverlayApi.openPopover('stats'))
    const statsText = await page.locator('#rx-popover').innerText()
    assert.doesNotMatch(statsText, /60 fps|6\.4 ms|LAN|Tailscale HTTPS|Same Wi-Fi/)
    assert.match(statsText, /Unavailable/)

    // 4. Lock popover Sleep subtitle accurately says "System sleep" & malformed HTTP 200 action returns false
    await page.evaluate(() => window.__reflexOverlayApi.openPopover('lock'))
    assert.match(await page.locator('#rx-popover').innerText(), /System sleep/)
    actionReturnMalformed = true
    assert.equal(await page.evaluate(() => window.__reflexOverlayApi.sendDesktopAction('lock', 10)), false)
    actionReturnMalformed = false
    await page.evaluate(() => window.__reflexOverlayApi.closePopovers())

    // 5. XSS test: remote app name + Peek title/body with <img onerror=...> rendered via textContent (zero injected <img>!)
    await page.evaluate(() => {
      window.__reflexOverlayApi.togglePinnedBundle('com.apple.Notes')
    })
    await page.evaluate(() => window.__reflexOverlayApi.openPopover('overflow'))
    assert.equal(await page.locator('#rx-popover img').count(), 0, 'Overflow menu must never inject <img> from remote app names')
    assert.equal(await page.evaluate(() => window.__xssFired), 0)

    // 5b. Clicking overflow app:<bundle> launches the real bundle!
    await page.locator('#rx-popover button').filter({hasText: xssPayload}).tap()
    await page.waitForFunction(() => true)
    assert.deepEqual(launchedBundles, ['com.apple.Notes'], 'Overflow app:<bundle> must invoke shared launchPinnedApp')

    // 6. Live /api/state background refresh: ignores non-actionable inbox, updates tuck dot WITHOUT opening Peek!
    await page.setViewportSize({width: 960, height: 760})
    // Downward seam tuck swipe on bottom-docked toolbar + >=40px tuck hit pad!
    const seamBox = await toolbar.boundingBox()
    await page.mouse.move(seamBox.x + seamBox.width / 2, seamBox.y + seamBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(seamBox.x + seamBox.width / 2, seamBox.y + seamBox.height / 2 + 40, {steps: 4})
    await page.mouse.up()
    await page.locator('#rx-tuck-tab').waitFor()
    const tuckBox = await page.locator('#rx-tuck-tab').boundingBox()
    assert.ok(tuckBox.width >= 40 && tuckBox.height >= 40, `Tuck tab hit target must be >=40px, got ${JSON.stringify(tuckBox)}`)
    // Initially only non-actionable 'ready' item -> amber dot stays hidden
    assert.equal(await page.locator('#rx-tuck-tab .rx-tuck-amber-dot').isVisible(), false)
    // Now /api/state transitions to an actionable 'ask' with XSS payload -> background poll updates tuck dot WITHOUT opening Peek!
    statePayload = {
      agents: [{pane: 'core:1', status: 'blocked', title: peekXssTitle}],
      inbox: [{id: 'ask-1', kind: 'ask', pane: 'core:1', title: peekXssTitle, body: peekXssBody}],
    }
    await page.waitForFunction(
      () => {
        const dot = document.querySelector('#rx-tuck-tab .rx-tuck-amber-dot')
        return dot && !dot.hidden
      },
      {timeout: 7000},
    )
    assert.equal(await page.locator('#rx-peek-sheet.open').count(), 0, 'Tuck dot updated live without opening Peek')

    // Unfurl & open Peek: verify zero XSS <img> injection + draft preserved on error + cleared with "Queued" on success!
    await page.locator('#rx-tuck-tab').tap()
    await toolbar.waitFor()
    await page.locator('#rx-toolbar [data-tb=agent-bead]').tap()
    await page.locator('#rx-peek-sheet.open').waitFor()
    assert.equal(await page.locator('#rx-peek-sheet img').count(), 0, 'Peek sheet must never inject <img> from agent title/body')
    assert.equal(await page.evaluate(() => window.__xssFired), 0)
    const peekInput = page.locator('#rx-peek-form input')
    await peekInput.fill('retryable draft')
    sendReplyOk = false
    await page.locator('#rx-peek-form button[type=submit]').click()
    await page.waitForTimeout(150)
    assert.equal(await peekInput.inputValue(), 'retryable draft', 'Draft MUST be preserved on send error')
    assert.equal(await page.locator('#rx-peek-sheet.open').count(), 1, 'Peek stays open on send error')
    sendReplyOk = true
    await page.locator('#rx-peek-form button[type=submit]').click()
    await page.locator('#rx-peek-sheet:not(.open)').waitFor({state: 'attached'})
    assert.match(await page.locator('#rx-cam-toast').innerText(), /Queued/)

    // 7. Async focus-change validation between Command Grid render and tap rejects stale command and closes grid!
    await page.locator('#rx-toolbar [data-tb=front-app]').tap()
    await page.locator('#rx-keydeck-host .rkbd-cmd-grid:not([hidden])').waitFor()
    await page.evaluate(() => { window.surfaceKeys.length = 0 })
    // Host focus changes on the Mac BEFORE user taps a Safari tile!
    hostCtx = {ok: true, bundleId: 'com.apple.finder', appName: 'Finder', locked: false, focusGen: 11, supported: true}
    await page.locator('#rx-keydeck-host .rkbd-cmd-tile').first().click()
    await page.locator('#rx-keydeck-host .rkbd-cmd-grid[hidden]').waitFor({state: 'attached'})
    assert.deepEqual(await page.evaluate(() => window.surfaceKeys), [], 'Stale Command Grid tap must NOT fire shortcut at wrong app')
    assert.match(await page.locator('#rx-cam-toast').innerText(), /Focus changed/)

    // 8. Unlock pill notifies native host with unlock-request and NEVER blindly clicks remote pointer coordinates!
    hostCtx = {ok: true, bundleId: null, appName: null, locked: true, focusGen: 12, supported: true}
    await page.evaluate(() => window.__reflexOverlayApi.pollDesktopContext(true))
    await page.locator('#rx-unlock-pill.show').waitFor()
    await page.evaluate(() => {
      window.surfaceClicks.length = 0
      window.nativeMsgs.length = 0
    })
    await page.locator('#rx-unlock-pill').tap()
    assert.deepEqual(await page.evaluate(() => window.surfaceClicks), [], 'Unlock pill must NEVER blindly click remote pointer coordinates')
    assert.equal(
      await page.evaluate(() => window.nativeMsgs.some((m) => m && m.type === 'unlock-request')),
      true,
      'Unlock pill notifies native host with unlock-request',
    )

    assert.deepEqual(errors, [])
    console.log('Adversarial review regression tests passed')
    await page.close()
  }
} catch (err) {
  failed = true
  console.error(err)
} finally {
  let closeTimer
  await Promise.race([
    browser.close().catch(() => {}),
    new Promise((resolve) => {
      closeTimer = setTimeout(resolve, 1500)
      closeTimer.unref?.()
    }),
  ])
  clearTimeout(closeTimer)
  try {
    browser.process?.()?.kill?.('SIGKILL')
  } catch {}
  process.exit(failed ? 1 : 0)
}
