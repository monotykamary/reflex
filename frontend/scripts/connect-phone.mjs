// After the frontend build, run with Playwright Chromium installed.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright-core'

const browser = await chromium.launch({executablePath: process.env.CHROME_PATH})
const origin = 'https://mini.example.ts.net'
const code = '01'.repeat(16)
const ticket = 'ab'.repeat(16)
try {
  for (const [platform, width, colorScheme] of [
    ['Android', 320, 'light'],
    ['Android', 390, 'dark'],
    ['iPhone', 390, 'light'],
  ]) {
    const options = {
      userAgent: 'Mozilla/5.0 (' + platform + ')',
      viewport: {width, height: 720}, isMobile: true, hasTouch: true, colorScheme,
    }
    const exchanges = []
    const requests = []
    const serve = async route => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      requests.push(req.url())
      if (path === '/api/pair') {
        exchanges.push(req.postDataJSON())
        return route.fulfill({json: {ok: false, error: 'expired'}})
      }
      if (path.startsWith('/api/')) return route.fulfill({status: 401, json: {ok: false}})
      const file = path === '/' ? '/index.html' : path
      const body = await readFile(new URL('../../web' + file, import.meta.url))
      const type = {js: 'text/javascript', css: 'text/css', html: 'text/html', png: 'image/png'}
      await route.fulfill({body, contentType: type[file.split('.').pop()]})
    }
    const landing = origin + '/connect.html'
    let url = landing + '#' + code + '.' + ticket
    if (platform === 'Android' && colorScheme === 'dark') {
      // Model Zalo’s Open in Chrome with a separate browser context. Only
      // the visible URL crosses over, with no shared cookies or storage.
      const inApp = await browser.newPage({...options, userAgent: 'Mozilla/5.0 (Android; wv) Zalo'})
      await inApp.route(origin + '/**', serve)
      await inApp.goto(landing)
      assert(await inApp.locator('button').isHidden())
      await inApp.goto('about:blank')
      await inApp.goto(url + '.invalid')
      assert(await inApp.locator('button').isHidden())
      await inApp.goto('about:blank')
      await inApp.goto(url)
      await inApp.getByRole('button', {name: 'Continue in browser'}).waitFor({timeout: 6000})
      url = inApp.url()
      assert.equal(url, landing + '#' + code)
      assert.deepEqual(exchanges, [])
      await inApp.close()
    }
    const page = await browser.newPage(options)
    page.setDefaultTimeout(6000)
    await page.route(origin + '/**', serve)
    const paired = page.waitForResponse(origin + '/api/pair')
    await page.goto(url, {waitUntil: 'commit'})
    if (platform === 'Android') {
      const button = page.getByRole('button', {name: 'Continue in browser'})
      await button.waitFor()
      assert.equal(page.url(), landing + '#' + code)
      assert.equal(await page.locator('a').getAttribute('href'),
        'https://github.com/monotykamary/reflex/releases/latest/download/Reflex-Android-Control.apk')
      assert.deepEqual(exchanges, [])
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (process.env.SUPERCOMPUTER_OUTPUT_DIR)
        await page.screenshot({path: process.env.SUPERCOMPUTER_OUTPUT_DIR + '/' + colorScheme + '.png'})
      await button.click()
    }
    await paired
    await page.waitForURL(origin + '/')
    assert.deepEqual(exchanges, [{code}])
    assert(!requests.some(url => url.includes(ticket) || url.includes(code)))
    await page.close()
    console.log(platform, colorScheme, 'browser pairing passed')
  }
} finally {
  await browser.close()
}
