// Visual verification & video/screenshot capture across 3 viewports:
// 1. iPhone Portrait (393x852)
// 2. iPhone Duo 90° Clamshell (740x820)
// 3. iPhone Duo Unfolded Flat Landscape (1132x800)
import assert from 'node:assert/strict'
import {mkdir, readFile, readdir, rename} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'

const OUT_DIR = process.env.PWA_ARTIFACTS_DIR || '/data/workspace/pwa-artifacts'
const WEB_DIR = new URL('../../web/', import.meta.url)

await mkdir(OUT_DIR, {recursive: true})

const CONTENT_TYPES = {
  js: 'text/javascript',
  css: 'text/css',
  html: 'text/html',
  woff2: 'font/woff2',
  png: 'image/png',
  json: 'application/json',
}

function mockMacDesktopHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<title>Mac Studio — Reflex Remote</title>
<style>
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden;
    background: #0b0d14;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
  }
  #surface {
    position: fixed; inset: 0; overflow: hidden; outline: none;
    background:
      radial-gradient(ellipse 80% 70% at 22% 18%, rgba(92, 140, 255, 0.42), transparent 60%),
      radial-gradient(ellipse 75% 65% at 80% 28%, rgba(158, 122, 255, 0.34), transparent 58%),
      radial-gradient(ellipse 90% 60% at 50% 88%, rgba(41, 179, 199, 0.28), transparent 62%),
      linear-gradient(155deg, #0f1629 0%, #171530 48%, #0d1d2b 100%);
  }
  #screen {
    position: absolute; inset: 0; width: 100%; height: 100%;
    transition: transform 180ms cubic-bezier(0.23, 1, 0.32, 1);
  }
  .mac-menubar {
    position: absolute; top: 0; left: 0; right: 0; height: 26px;
    padding: 0 14px; display: flex; align-items: center; gap: 14px;
    background: rgba(16, 18, 26, 0.56);
    backdrop-filter: blur(18px);
    color: rgba(244, 246, 252, 0.92);
    font-size: 12px; font-weight: 500;
    border-bottom: 0.5px solid rgba(255,255,255,0.1);
  }
  .mac-menubar b { font-weight: 700; }
  .mac-workspace {
    position: absolute; top: 38px; left: 18px; right: 18px; bottom: 72px;
    display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 14px;
  }
  @media (max-width: 780px) {
    .mac-workspace { grid-template-columns: 1fr; bottom: 18px; top: 32px; left: 12px; right: 12px; }
    .mac-win.secondary { display: none; }
  }
  .mac-win {
    border-radius: 14px;
    background: rgba(21, 23, 31, 0.94);
    border: 1px solid rgba(255, 255, 255, 0.13);
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.5);
    display: flex; flex-direction: column; overflow: hidden;
  }
  .mac-titlebar {
    height: 32px; padding: 0 12px; display: flex; align-items: center; gap: 7px;
    background: rgba(255, 255, 255, 0.04);
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    color: rgba(240, 242, 248, 0.72); font-size: 12px; font-weight: 600;
  }
  .tl { width: 10px; height: 10px; border-radius: 50%; }
  .tl.r { background: #ff5f57; } .tl.y { background: #febc2e; } .tl.g { background: #28c840; }
  .mac-code {
    flex: 1; padding: 14px 16px; margin: 0;
    font: 12.5px/1.6 ui-monospace, "SF Mono", Menlo, monospace;
    color: #c8d3f5; overflow: hidden;
  }
  .kw { color: #c099ff; } .fn { color: #82aaff; } .str { color: #c3e88d; } .cm { color: #636da6; } .num { color: #ff966c; }
  .mac-dock {
    position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%);
    height: 48px; padding: 5px 10px; border-radius: 16px;
    background: rgba(255, 255, 255, 0.14);
    backdrop-filter: blur(22px);
    border: 1px solid rgba(255, 255, 255, 0.22);
    display: flex; align-items: center; gap: 8px;
  }
  body.reflex-posture-clamshell .mac-dock { display: none; }
  .dock-app {
    width: 36px; height: 36px; border-radius: 10px;
    display: grid; place-items: center; font-size: 16px; font-weight: 700; color: #fff;
    box-shadow: 0 4px 12px rgba(0,0,0,0.32);
  }
  #tools { position: fixed; top: 8px; right: 8px; display: flex; gap: 4px; }
  #kbd { position: fixed; opacity: 0; pointer-events: none; }
</style>
</head>
<body>
  <div id="surface" tabindex="0">
    <div id="screen">
      <div class="mac-menubar">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="8" opacity="0.92"/></svg>
        <b>Ghostty</b>
        <span>File</span><span>Edit</span><span>View</span><span>Window</span><span>Help</span>
      </div>
      <div class="mac-workspace">
        <div class="mac-win">
          <div class="mac-titlebar">
            <span class="tl r"></span><span class="tl y"></span><span class="tl g"></span>
            <span style="margin-left:8px">reflex-pwa — claude · ~/VCS/reflex</span>
          </div>
          <pre class="mac-code"><span class="cm">// Meniscus × Nimvo Remote Desktop Stage</span>
<span class="kw">export const</span> <span class="fn">KeyDeck</span> = {
  shell: <span class="str">"3-layer frosted glass + recessed keywell"</span>,
  layouts: [<span class="str">"compact-5-row"</span>, <span class="str">"clamshell-6-row"</span>],
  ledGlow: <span class="str">"#3B82F6"</span>,
  dragLockMs: <span class="num">350</span>,
  motion: <span class="str">"cubic-bezier(0.23, 1, 0.32, 1)"</span>,
}

<span class="cm">❯ bun run check</span>
<span class="str">✓</span> 7 modifier laws checked, sticky variant refuted
<span class="str">✓</span> KeyDeck dictation &amp; 350ms drag-lock laws proven
<span class="str">✓</span> 100% green across typecheck, build, test, doctor</pre>
        </div>
        <div class="mac-win secondary">
          <div class="mac-titlebar">
            <span class="tl r"></span><span class="tl y"></span><span class="tl g"></span>
            <span style="margin-left:8px">Design.swift — Meniscus Tokens</span>
          </div>
          <pre class="mac-code"><span class="kw">enum</span> <span class="fn">Tone</span> {
  <span class="kw">static let</span> working = <span class="str">#5C8CFF</span>
  <span class="kw">static let</span> blocked = <span class="str">#FFB021</span>
  <span class="kw">static let</span> done    = <span class="str">#40D187</span>
  <span class="kw">static let</span> route   = <span class="str">#9E7AFF</span>
  <span class="kw">static let</span> remote  = <span class="str">#29B3C7</span>
}

<span class="cm">// Live Stream · 60 fps · 4.2 Mbps · 6.1 ms RTT</span></pre>
        </div>
      </div>
      <div class="mac-dock">
        <span class="dock-app" style="background:linear-gradient(135deg,#3b82f6,#1d4ed8)">☺</span>
        <span class="dock-app" style="background:linear-gradient(135deg,#181920,#2e3240)">&gt;_</span>
        <span class="dock-app" style="background:linear-gradient(135deg,#d97857,#b45334)">✳</span>
        <span class="dock-app" style="background:linear-gradient(135deg,#2563eb,#0ea5e9)">⌘</span>
        <span class="dock-app" style="background:linear-gradient(135deg,#10b981,#059669)">🧭</span>
      </div>
    </div>
  </div>
  <input id="kbd" />
  <div id="tools">
    <button id="audio-btn" type="button"></button>
    <button id="files-btn" type="button"></button>
    <button id="mic-btn" type="button"></button>
    <button id="tp-btn" type="button"></button>
    <button id="fs-btn" type="button"></button>
  </div>
  <script>
    window.voxlStats = { fps: 60, kbps: 4250, decodeMs: 2.1, pipeMs: 6.4, codec: 'H.264', queue: 0 };
  </script>
  <script src="/keyboard.js"></script>
  <script src="/voxl-overlay.js"></script>
</body>
</html>`
}

async function setupRoutes(page) {
  await page.routeWebSocket('**/ws/**', (socket) => {
    const pathname = new URL(socket.url()).pathname
    if (pathname === '/ws/term') {
      socket.onMessage(() => {})
      setTimeout(() => {
        try {
          socket.send(JSON.stringify({type: 'state', owner: 'phone', mode: 'owner', ptyCols: 44, ptyRows: 22, gen: 1, macOpen: false}))
          const ansi =
            '\x1b[1;36m❯\x1b[0m \x1b[1mclaude\x1b[0m --project reflex-option-a\r\n' +
            '\x1b[38;2;92;140;255m●\x1b[0m Meniscus × Nimvo PWA live on KeyDeck\r\n' +
            '\x1b[38;2;64;209;135m✓\x1b[0m 7 modifier laws + dictation laws proven\r\n' +
            '\x1b[38;2;64;209;135m✓\x1b[0m 350ms drag-lock infinite clutch verified\r\n' +
            '\x1b[2m────────────────────────────────────────\x1b[0m\r\n' +
            '\x1b[38;2;158;122;255m❯\x1b[0m '
          socket.send(Buffer.from(ansi, 'utf8'))
        } catch {}
      }, 60)
    }
  })

  await page.route('https://reflex.test/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/ws/term' && route.request().method() === 'POST') return route.fulfill({status: 204})
    if (path === '/desktop/mac-studio/') {
      return route.fulfill({body: mockMacDesktopHtml(), contentType: 'text/html'})
    }
    if (path.startsWith('/api/')) {
      if (path === '/api/state') {
        return route.fulfill({
          json: {
            herdr: true,
            agents: [
              {pane: 'claude-pwa', kind: 'claude', title: 'PWA Meniscus & Nimvo UX', cwd: '/Users/tom/reflex/frontend', status: 'working', profile: 'work'},
              {pane: 'rust-core', kind: 'codex', title: 'Rust Core Daemon & Laws', cwd: '/Users/tom/reflex/daemon', status: 'blocked', machine: 'mac-studio'},
              {pane: 'ios-duo', kind: 'agy', title: 'iOS Duo Clamshell Shell', cwd: '/Users/tom/reflex/app', status: 'done', machine: 'mac-mini'},
            ],
            inbox: [
              {
                id: 101,
                pane: 'rust-core',
                kind: 'ask',
                agent: 'codex',
                title: 'Approve Tailscale HTTPS virtual display resize?',
                body: 'Match device shape to 1280×800 @2× HiDPI when unfolded on iPhone Duo.',
                options: [
                  {key: '1', label: 'Approve & match device shape'},
                  {key: '2', label: 'Keep fixed 1440×900'},
                ],
              },
            ],
            pending: [],
            receipts: [],
            feed: {rev: 1},
          },
        })
      }
      if (path === '/api/desktops') {
        return route.fulfill({
          json: {
            ok: true,
            desktops: [
              {id: 'mac-studio', name: 'Mac Studio M4', host: 'mac-studio.ts.net', online: true, local: true, live: true, phase: 'running', micDevice: 'Reflex Microphone'},
              {id: 'mac-mini', name: 'Mac Mini Build', host: 'mac-mini.ts.net', online: true, local: false, live: false},
            ],
          },
        })
      }
      if (path === '/api/desktops/settings') {
        return route.fulfill({
          json: {
            ok: true,
            settings: {
              profile: 'sharp',
              preset: 'superfast',
              audioEnabled: true,
              audioBuffer: 'adaptive',
              crf: 24,
              paintoverCrf: 16,
              paintoverBurst: 3,
              paintoverDelayMs: 250,
              framerate: 60,
              minKbps: 2000,
              maxKbps: 12000,
              enableResize: true,
              enableClipboard: 'true',
              showStats: true,
            },
          },
        })
      }
      return route.fulfill({json: {ok: true, posts: [], machines: [], desktops: []}})
    }
    const asset = path === '/' ? 'index.html' : path.slice(1)
    const ext = asset.split('.').pop() || 'html'
    try {
      const body = await readFile(new URL(asset, WEB_DIR))
      await route.fulfill({body, contentType: CONTENT_TYPES[ext] || 'application/octet-stream'})
    } catch {
      await route.abort()
    }
  })
}

const browser = await chromium.launch({
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

const errors = []

async function recordScenario(name, viewport, opts, fn) {
  const videoTmp = join(OUT_DIR, '_tmp_' + name)
  await mkdir(videoTmp, {recursive: true})
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    isMobile: Boolean(opts.isMobile),
    hasTouch: true,
    colorScheme: 'dark',
    recordVideo: {dir: videoTmp, size: viewport},
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`))
  await setupRoutes(page)
  await fn(page)
  const video = page.video()
  await context.close()
  if (video) {
    const files = await readdir(videoTmp)
    const webm = files.find((f) => f.endsWith('.webm'))
    if (webm) {
      await rename(join(videoTmp, webm), join(OUT_DIR, `video-${name}.webm`))
    }
  }
  const {rm} = await import('node:fs/promises')
  await rm(videoTmp, {recursive: true, force: true})
}

try {
  // -------------------------------------------------------------------------
  // 1. iPhone Portrait (393 x 852): Meniscus Agents + Compact KeyDeck + Dictation + Shortcut Builder
  // -------------------------------------------------------------------------
  await recordScenario('01-iphone-portrait', {width: 393, height: 852}, {isMobile: true}, async (page) => {
    await page.goto('https://reflex.test/')
    await page.waitForSelector('.agent-row .working i')
    await page.waitForTimeout(450)
    await page.screenshot({path: join(OUT_DIR, '01-iphone-portrait-meniscus-agents.png')})

    // Open terminal session & raise Compact 5-row KeyDeck
    await page.locator('[data-open="claude-pwa"]').first().click()
    await page.waitForSelector('#session.on')
    await page.waitForTimeout(300)
    await page.locator('#sKbdBtn').click()
    await page.waitForSelector('.rkbd-well .rkbd-key')
    assert.equal(await page.locator('.rkbd-key').count(), 47)
    await page.waitForTimeout(300)
    await page.screenshot({path: join(OUT_DIR, '02-iphone-portrait-keydeck-compact.png')})

    // Exercise typing & Shift dual-legend contrast inversion
    await page.locator('[data-key-id="3-0"]').click()
    await page.waitForTimeout(250)
    await page.locator('[data-key-id="1-1"]').click()
    await page.waitForTimeout(200)

    // Activate live dictation glass pill + Dictation Commit Capsule [× | ↵ | ✓]
    await page.locator('.rkbd-acc-btn.mic').click()
    await page.waitForSelector('.rkbd-dictation-pill:not([hidden])')
    await page.evaluate(() => {
      const txt = document.querySelector('.rkbd-dictation-text')
      if (txt) {
        txt.classList.remove('placeholder')
        txt.textContent = '...change the background in the home screen.'
      }
    })
    await page.waitForTimeout(400)
    await page.screenshot({path: join(OUT_DIR, '03-iphone-portrait-dictation-live.png')})

    // Commit dictation via solid-white ✓ button
    await page.locator('.rkbd-commit-btn.ok').click()
    await page.waitForTimeout(250)

    // Open Shortcut Drawer -> Shortcut Builder sheet
    await page.locator('.rkbd-sc-chev').click()
    await page.waitForSelector('.rkbd-drawer-chip.add')
    await page.locator('.rkbd-drawer-chip.add').click()
    await page.waitForSelector('.rkbd-shortcut-builder:not([hidden])')
    await page.waitForTimeout(350)
    await page.screenshot({path: join(OUT_DIR, '04-iphone-portrait-shortcut-builder.png')})
  })

  // -------------------------------------------------------------------------
  // 2. iPhone Duo 90° Clamshell (740 x 820): Top Mac Display + 14px Hinge + 6-Row Clamshell KeyDeck + Trackpad Drag-Lock
  // -------------------------------------------------------------------------
  await recordScenario('02-duo-clamshell', {width: 740, height: 820}, {isMobile: false}, async (page) => {
    await page.goto('https://reflex.test/desktop/mac-studio/?nimvo=1')
    await page.waitForSelector('#rx-hotbar')
    assert.equal(await page.locator('#rx-status-hud').count(), 0)
    assert.equal(await page.locator('#rx-edge-mag').count(), 0)
    await page.evaluate(() => {
      window.__reflexOverlayApi.setPosture('clamshell')
    })
    await page.waitForSelector('#rx-keydeck-host .rkbd[data-variant="clamshell"]')
    await page.waitForTimeout(350)

    // Illuminate electric-blue #3B82F6 LED press bloom on 'G' key (Row 3, Col 5) for screenshot + video
    await page.evaluate(() => {
      const key = document.querySelector('#rx-keydeck-host [data-key-id="3-5"]')
      key?.classList.add('down')
    })
    await page.waitForTimeout(250)
    await page.screenshot({path: join(OUT_DIR, '05-duo-clamshell-remote-keydeck.png')})

    // Animate electric-blue touch typing cascade in video
    for (const kid of ['3-5', '2-3', '3-4', '2-9', '3-9']) {
      await page.evaluate((id) => {
        document.querySelectorAll('#rx-keydeck-host .rkbd-key.down').forEach((k) => k.classList.remove('down'))
        document.querySelector(`#rx-keydeck-host [data-key-id="${id}"]`)?.classList.add('down')
      }, kid)
      await page.waitForTimeout(160)
    }
    await page.evaluate(() => {
      document.querySelectorAll('#rx-keydeck-host .rkbd-key.down').forEach((k) => k.classList.remove('down'))
    })

    // Switch to Dedicated Trackpad Deck + engage 350ms Long-Press Drag-Lock
    await page.evaluate(() => {
      window.__reflexOverlayApi.closeKeyDeck()
      window.__reflexOverlayApi.setPointerMode('trackpad')
      window.__reflexOverlayApi.engageDragLock()
      const halo = document.getElementById('rx-pad-halo')
      if (halo) {
        halo.style.left = '54%'
        halo.style.top = '48%'
        halo.classList.add('on')
      }
    })
    await page.waitForTimeout(350)
    await page.screenshot({path: join(OUT_DIR, '06-duo-clamshell-trackpad-draglock.png')})
    await page.evaluate(() => window.__reflexOverlayApi.releaseDragLock())
    await page.waitForTimeout(250)
  })

  // -------------------------------------------------------------------------
  // 3. iPhone Duo Unfolded Flat Landscape (1132 x 800): 3-Capsule Liquid Glass Hotbar + Zoom Scrubber + Agent Bead Peek + Collapse
  // -------------------------------------------------------------------------
  await recordScenario('03-duo-landscape', {width: 1132, height: 800}, {isMobile: false}, async (page) => {
    await page.goto('https://reflex.test/desktop/mac-studio/?nimvo=1')
    await page.waitForSelector('#rx-hotbar')
    await page.evaluate(() => {
      window.__reflexOverlayApi.setPosture('landscape')
      window.__reflexOverlayApi.setAgentState({status: 'blocked', blockedCount: 1, workingCount: 2})
    })
    await page.waitForTimeout(400)
    await page.screenshot({path: join(OUT_DIR, '07-duo-landscape-3capsule-hotbar.png')})

    // Zoom scrubber to 2.5x + open Meniscus Agent Peek/Ask floating glass sheet
    await page.evaluate(() => {
      window.__reflexOverlayApi.setZoom(2.5)
      window.__reflexOverlayApi.openPeek(false)
    })
    await page.waitForTimeout(400)
    await page.screenshot({path: join(OUT_DIR, '08-duo-landscape-zoom-and-peek.png')})

    // Reset zoom to 100% Fit, activate orange live Mac Mic banner, collapse hotbar to slim edge pill
    await page.locator('#rx-zoom-fit').click()
    await page.waitForTimeout(250)
    await page.evaluate(() => {
      window.__reflexOverlayApi.closePopovers()
      window.__reflexOverlayApi.setMacMicLive(true)
      window.__reflexOverlayApi.setHotbarCollapsed(true)
    })
    await page.waitForTimeout(350)
    await page.screenshot({path: join(OUT_DIR, '09-duo-landscape-collapsed-mic-live.png')})

    // Expand hotbar and raise translucent 6-row KeyDeck overlay for screenshot + video finale
    await page.locator('#rx-hotbar-pill').click()
    await page.waitForTimeout(250)
    await page.evaluate(() => {
      window.__reflexOverlayApi.setMacMicLive(false)
      window.__reflexOverlayApi.openKeyDeck(false)
    })
    await page.waitForSelector('#rx-keydeck-host .rkbd-key')
    await page.evaluate(() => {
      document.querySelector('#rx-keydeck-host [data-key-id="3-5"]')?.classList.add('down')
    })
    await page.waitForTimeout(350)
    await page.screenshot({path: join(OUT_DIR, '10-duo-landscape-translucent-keydeck.png')})
    await page.waitForTimeout(250)
  })

  assert.deepEqual(errors, [], `Page errors: ${errors.join('; ')}`)
  console.log('ALL 3 VIEWPORTS VERIFIED & RECORDED:', OUT_DIR)
} finally {
  await browser.close()
}
