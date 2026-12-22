// Run with playwright-core and Chrome installed. Serve only this checkout's site.
const {chromium} = require('playwright-core')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '../site')
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const file = path.resolve(root, '.' + url.pathname + (url.pathname.endsWith('/') ? 'index.html' : ''))
  if (!file.startsWith(root + '/') || !fs.existsSync(file)) return res.writeHead(404).end()
  const type = {'.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.xml':'application/xml'}[path.extname(file)]
  if (type) res.setHeader('Content-Type', type + '; charset=utf-8')
  fs.createReadStream(file).pipe(res)
})
async function test() {
  const browser = await chromium.launch(process.env.CHROME ? {executablePath: process.env.CHROME} : {channel: 'chrome'})
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await page.goto('http://127.0.0.1:' + server.address().port + '/docs/')
    assert.deepEqual(await page.locator('pre').first().locator('.sh-command').allTextContents(), ['curl', 'sh'])
    assert.equal(await page.locator('pre').filter({hasText:'Reflex.app'}).locator('span').count(), 0)
    const header = await page.locator('header').elementHandle()
    const links = await page.locator('#docs-sidebar a').evaluateAll(rows => rows.map(r => r.pathname))
    assert(links.includes('/docs/amp/'))
    for (const href of links.slice(1)) {
      await page.click('#docs-sidebar a[href="' + href + '"]')
      await page.waitForSelector('#docs-sidebar a.active[href="' + href + '"]')
      assert.equal(await page.evaluate(() => location.pathname), href)
      assert(await header.evaluate(h => h === document.querySelector('header')))
      assert.equal(await page.locator('#docs-toc a').count(), await page.locator('main :is(h2,h3)[id]').count())
    }
    await page.route('**/docs/profiles/', async route => {
      await new Promise(resolve => setTimeout(resolve, 250))
      await route.continue().catch(() => {})
    })
    await page.click('#docs-sidebar a[href="/docs/profiles/"]')
    await page.click('#docs-sidebar a[href="/docs/feed/"]')
    await page.waitForSelector('#streaming')
    await page.waitForTimeout(300)
    assert.equal(await page.evaluate(() => location.pathname), '/docs/feed/')
    await page.click('#search-trigger')
    await page.fill('#docs-search-input', 'standalone adapter')
    await page.press('#docs-search-input', 'Enter')
    await page.waitForSelector('#adapter')
    assert.match(await page.title(), /Amp/)
    const orb = page.locator('.code-block').filter({hasText:'reflex amp orb team/project'})
    assert.deepEqual(await orb.locator('.sh-command').allTextContents(), ['reflex', 'amp', 'orb'])
    assert.equal(await orb.locator('.sh-string').textContent(), '"Run the browser tests and report failures"')
    assert.equal(await page.locator('.sh-flag').first().textContent(), '--bg')
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      value: {writeText: async text => { window.copied = text }}
    }))
    await orb.locator('[data-copy]').click()
    assert.equal(await page.evaluate(() => window.copied), 'reflex amp orb team/project "Run the browser tests and report failures"')
    await page.click('#docs-toc a[href="#adapter"]')
    await page.waitForURL('**/amp/#adapter')
    await page.click('#docs-pager .next')
    await page.waitForURL('**/phone-and-desktops/')
    await page.goBack()
    await page.waitForSelector('#adapter')
    await page.goForward()
    await page.waitForSelector('#docs-sidebar a.active[href="/docs/phone-and-desktops/"]')
    await page.setViewportSize({width: 390, height: 844})
    await page.click('#menu-btn')
    await page.click('#docs-sidebar a[href="/docs/amp/"]')
    await page.waitForSelector('#adapter')
    assert(await page.evaluate(() => !document.body.classList.contains('nav-open') && document.documentElement.scrollWidth <= innerWidth))
    await page.goto('http://127.0.0.1:' + server.address().port + '/')
    assert.equal(await page.locator('#remote').count(), 0)
    assert.equal(await page.locator('.voxl-phone').count(), 0)
    for (const width of [390, 1280]) {
      await page.setViewportSize({width, height: 900})
      const section = page.locator('#mobile-duo')
      const sim = page.locator('#reflex-duo-sim')
      await section.scrollIntoViewIfNeeded()
      await sim.scrollIntoViewIfNeeded()
      assert.equal(await section.count(), 1)
      assert.equal(await sim.count(), 1)
      assert(await page.evaluate(() => {
        const el = document.querySelector('#reflex-duo-sim')
        const frame = document.querySelector('.duo-stage-frame')
        if (!el || !frame) return false
        const rect = el.getBoundingClientRect()
        const cs = getComputedStyle(frame)
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          rect.width > 0 &&
          rect.height > 0 &&
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          cs.backgroundColor === 'rgba(0, 0, 0, 0)' &&
          cs.boxShadow === 'none'
        )
      }))
      if (process.env.REFLEX_SCREENSHOT) {
        await page.waitForTimeout(950)
        await section.screenshot({path: process.env.REFLEX_SCREENSHOT + width + '.png'})
      }
    }
    assert.deepEqual(errors, [])
    console.log(links.length, 'guides, persistent header, search, history, mobile drawer and width passed')
  } finally { await browser.close() }
}
server.listen(0, '127.0.0.1', () => test().catch(err => { console.error(err); process.exitCode = 1 }).finally(() => server.close()))
