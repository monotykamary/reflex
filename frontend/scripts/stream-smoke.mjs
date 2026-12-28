// Exercise the built overlay against the DOM and events used by the Voxl viewer.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright-core'

const browser = await chromium.launch({executablePath: process.env.CHROME_PATH})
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
  assert.ok(await mac.locator('#rx-hotbar').isVisible(), 'wide Mac starts with the bottom toolbar')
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
    const page = await browser.newPage({viewport: {width, height}, isMobile: true, hasTouch: true})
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
    const bar = page.locator('#rx-hotbar')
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
    await page.locator('[data-hb=mic]').tap()
    await page.locator('[data-hb=mic][aria-pressed=true]').waitFor()
    await page.locator('[data-hb=layout]').tap()
    const trackpadHint = page.getByText('Tap to click · hold to drag', {exact: true})
    assert.equal(await trackpadHint.evaluate(el => getComputedStyle(el).textAlign), 'right')
    await page.getByText('Dedicated Trackpad deck', {exact: true}).tap()
    await bar.waitFor({state: 'hidden'})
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
    await page.locator('.rkbd-acc-btn.mic').waitFor()
    await checkFit('#rx-keydeck-host')
    await page.locator('.rkbd-acc-btn.mic').tap()
    await page.locator('.rkbd-commit-btn.ok').tap()
    assert.equal(await page.evaluate(() => received.at(-1)), 'Café 你好')
    assert.equal(await page.locator('[data-hb=mic]').getAttribute('aria-pressed'), 'false')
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
      const clickDesktop = () => page.mouse.click(width / 2, height / 2)
      const lockState = (locked, available = true) => page.evaluate(
        state => window.__reflexNativePointer(state), {type: 'state', available, locked},
      )
      await page.evaluate(() => window.__reflexNativeFullscreen(true, false))
      assert.equal(await page.evaluate(() => actions.at(-1)), 'pointerState')
      await lockState(false, false)
      await clickDesktop()
      assert.equal(await page.evaluate(() => actions.includes('capturePointer')), false)
      await lockState(false)
      await clickDesktop()
      assert.equal(await page.evaluate(() => actions.at(-1)), 'capturePointer')
      assert.equal(await touchCursor.isVisible(), false, 'absolute mode until confirmed')
      await lockState(true)
      assert.match(await page.locator('#rx-cam-toast').innerText(), /Control \+ Option \+ Esc/)
      assert.equal(await touchCursor.isVisible(), true)
      await page.evaluate(() => {
        received.length = 0
        window.blurs = 0
        window.addEventListener('blur', () => blurs++)
        window.__reflexNativePointer({type: 'move', dx: -1000, dy: 0})
        for (const down of [true, true, false]) window.__reflexNativePointer({type: 'button', button: 2, down})
        window.__reflexNativePointer({type: 'wheel', dx: 2, dy: -3})
      })
      await page.mouse.move(width - 2, 15)
      await clickDesktop()
      await page.mouse.wheel(0, 1)
      assert.deepEqual(await page.evaluate(() => received), ['pointermove', 'pointerdown', 'pointerup', 'wheel'])
      assert.deepEqual(await page.evaluate(() => deskPoint), [0, 1200], 'scroll preserves the fractional pointer location')
      await page.keyboard.press('Control+Alt+Escape')
      assert.equal(await page.evaluate(() => actions.at(-1)), 'releasePointer')
      assert.equal(await page.evaluate(() => blurs), 1)
      assert.equal(await touchCursor.isVisible(), false)
      await lockState(false)
      await page.evaluate(() => window.__reflexOverlayApi.setPointerMode('direct-touch'))
      await clickDesktop()
      await lockState(true)
      assert.equal(await touchCursor.isVisible(), true, 'locked cursor in direct mode')
      await page.evaluate(() => {
        window.__reflexNativePointer({type: 'move', dx: 186, dy: 0})
        received.length = 0
      })
      assert.equal(await touchCursor.evaluate(el => el.style.left), '75%')
      await page.touchscreen.tap(width / 2, height / 2)
      assert.equal(await page.evaluate(() => actions.at(-1)), 'releasePointer')
      assert.equal(await page.evaluate(() => received.includes('pointerdown')), false)
      await clickDesktop()
      await lockState(true)
      await page.evaluate(() => window.__reflexNativeFullscreen(false, false))
      assert.equal(await page.evaluate(() => actions.at(-1)), 'releasePointer')
      await page.mouse.move(width / 4, height / 2)
      assert.deepEqual(await page.evaluate(() => deskPoint), [960, 1200])
    }
    assert.deepEqual(errors, [])
    console.log('Stream controls passed', width, height)
    await page.close()
  }
} finally {
  await browser.close()
}
