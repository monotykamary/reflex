import * as Term from '../src/term.ts'
import {spyOn, afterEach, describe, expect, test} from 'bun:test'
import {statSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import vm from 'node:vm'
import {inflateSync} from 'node:zlib'
import * as Http from '../src/http.ts'
import {Daemon, type Cfg} from '../src/main.ts'
import {
  canForwardTerminalQuery,
  EMPTY_SIZE_OWNERSHIP,
  shouldAcceptFrameGen,
  shouldUnpinOnFrameResize,
  stepSizeOwnership,
} from '../src/size-policy.ts'
import {
  canProxyDesktopRequest,
  EMPTY_VOXL_LIFECYCLE,
  stepVoxlLifecycle,
  VOXL_IDLE_LIMIT,
  VOXL_MAX_CRASHES,
} from '../src/voxl-policy.ts'
import {
  classifyStderr,
  desktopTarget,
  DEFAULT_VOXL_SETTINGS,
  normalizeMachineId,
  normalizeVoxlSettings,
  parseTailscaleServeUrl,
  MAC_MIC_SETUP,
  REMOTE_VOXL_LAUNCHER,
  supportsDesktopGrant,
  VOXL_PRESETS,
  VoxlManager,
  voxlSettingsToArgs,
} from '../src/voxl.ts'

const tempDirs: string[] = []
const activeDaemons: Daemon[] = []
const activeServers: Array<{stop: (closeActive?: boolean) => void}> = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeCfg(dataDir: string, webDir: string, token = 'test-secret-token-12345'): Cfg {
  return {
    sock: join(dataDir, 'herdr.sock'),
    core: join(dataDir, 'core.sock'),
    shell: '/bin/sh',
    backend: 'core',
    link: join(dataDir, 'link.sock'),
    bind: '127.0.0.1',
    port: 0,
    token,
    jev: 'jev-fabric',
    harness: 'claude',
    threshold: 6000,
    home: dataDir,
    data: dataDir,
    web: webDir,
    scan: '/usr/bin/true',
    undo: 0,
    shown: false,
  }
}

afterEach(() => {
  for (const s of activeServers.splice(0)) {
    try {
      s.stop(true)
    } catch {}
  }
  for (const d of activeDaemons.splice(0)) {
    try {
      d.close()
    } catch {}
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, {recursive: true, force: true})
    } catch {}
  }
})

// These VM tests use lightweight DOM stubs. Exercise React hydration separately.
// Bun loads the browser-side renderer with its own JSX/DOM tsconfig.
const {renderHeadless} = require('../../frontend/tests/headless.tsx')
function withControllerViews(code: string,ctx:any) {
  ctx.renderHeadless=renderHeadless
  ctx.commentTime = require('../../frontend/src/comment-time.generated.ts')
  return code + `
startReflex({
    commentTime,
    navigation(snapshot) { window.navigationSnapshot = snapshot },
    toast(message) {window.lastNotification=message},
    setList(el,markup){el.innerHTML=markup},
    page(screen) { renderHeadless(document.getElementById('shell'),screen) },
    preferences() {},
    createKeyboard(options) { return window.ReflexKeyboard.create(null, options) },
  })`
}

describe('size-ownership flicker prevention', () => {
  test('Mac open -> Phone open -> Phone takes -> Mac query reply & sub-cell jitter never steal back', () => {
    let s = {...EMPTY_SIZE_OWNERSHIP}
    s = stepSizeOwnership(s, 'mac_open')
    expect(s.owner).toBe('mac')
    expect(s.macView).toBe('own')

    // Phone opens while Mac window is open: stays observing, Mac keeps ownership
    s = stepSizeOwnership(s, 'phone_open')
    expect(s.owner).toBe('mac')
    expect(s.phoneView).toBe('observing')

    // Phone passive refit while observing must NOT steal from Mac
    const genBefore = s.gen
    s = stepSizeOwnership(s, 'phone_passive_refit')
    expect(s.owner).toBe('mac')
    expect(s.phoneView).toBe('observing')
    expect(s.gen).toBe(genBefore)

    // User taps "Fit to phone": Phone owns size, Mac cleanly yields to following
    s = stepSizeOwnership(s, 'phone_take')
    expect(s.owner).toBe('phone')
    expect(s.phoneView).toBe('owning')
    expect(s.macView).toBe('following')
    expect(s.gen).toBeGreaterThan(genBefore)

    // Mac receives PTY paint and emits query reply / sub-cell jitter: MUST NOT bounce
    const phoneGen = s.gen
    s = stepSizeOwnership(s, 'mac_follow_paint')
    s = stepSizeOwnership(s, 'mac_query_reply')
    s = stepSizeOwnership(s, 'mac_layout_jitter')
    expect(s.owner).toBe('phone')
    expect(s.macView).toBe('following')
    expect(s.gen).toBe(phoneGen)

    expect(canForwardTerminalQuery('mac', 'phone', false)).toBe(false)
    expect(canForwardTerminalQuery('phone', 'phone', true)).toBe(false)
    expect(canForwardTerminalQuery('phone', 'phone', false)).toBe(true)

    // Mac SwiftUI overlay pill causes sub-cell frame resize with same cell grid: MUST NOT unpin
    expect(shouldUnpinOnFrameResize(true, false, false)).toBe(false)
    expect(shouldUnpinOnFrameResize(true, true, false)).toBe(true)
    expect(shouldUnpinOnFrameResize(true, false, true)).toBe(true)

    // Mac explicit focus/drag reclaims ownership cleanly, Phone yields to following
    s = stepSizeOwnership(s, 'mac_focus')
    expect(s.owner).toBe('mac')
    expect(s.macView).toBe('own')
    expect(s.phoneView).toBe('following')
    expect(s.gen).toBeGreaterThan(phoneGen)

    // Stale frame from Phone's previous generation is rejected
    expect(shouldAcceptFrameGen(phoneGen, s.gen)).toBe(false)
    expect(shouldAcceptFrameGen(s.gen, s.gen)).toBe(true)
  })
})

describe('voxl lifecycle & reverse-proxy policy', () => {
  test('on-demand start -> viewer join/leave -> idle auto-stop -> crash backoff', () => {
    let s = {...EMPTY_VOXL_LIFECYCLE}
    s = stepVoxlLifecycle(s, 'request_start')
    expect(s.phase).toBe('starting')
    expect(s.hasSecret).toBe(true)

    s = stepVoxlLifecycle(s, 'healthy')
    expect(s.phase).toBe('running')

    s = stepVoxlLifecycle(s, 'viewer_join')
    expect(s.viewers).toBe(1)

    // Idle ticks do nothing while a viewer is connected
    for (let i = 0; i < VOXL_IDLE_LIMIT + 3; i++) {
      s = stepVoxlLifecycle(s, 'idle_tick')
      expect(s.phase).toBe('running')
    }

    s = stepVoxlLifecycle(s, 'viewer_leave')
    expect(s.viewers).toBe(0)

    for (let i = 0; i < VOXL_IDLE_LIMIT - 1; i++) {
      s = stepVoxlLifecycle(s, 'idle_tick')
      expect(s.phase).toBe('running')
    }
    s = stepVoxlLifecycle(s, 'idle_tick')
    expect(s.phase).toBe('stopped')
    expect(s.hasSecret).toBe(false)

    // Crash backoff caps at VOXL_MAX_CRASHES
    for (let i = 0; i < VOXL_MAX_CRASHES; i++) {
      s = stepVoxlLifecycle(s, 'request_start')
      s = stepVoxlLifecycle(s, 'process_exit')
    }
    expect(s.phase).toBe('backoff')
    expect(s.crashes).toBe(VOXL_MAX_CRASHES)

    // Explicit reset recovers cleanly
    s = stepVoxlLifecycle(s, 'reset_backoff')
    expect(s.phase).toBe('stopped')
    expect(s.crashes).toBe(0)
  })

  test('proxy access gate enforces auth, same-origin CSRF, valid machine, per-launch secret, and loopback upstream', () => {
    expect(
      canProxyDesktopRequest({
        authenticated: true,
        cookieAuth: true,
        sameOrigin: true,
        machineValid: true,
        hasPerLaunchSecret: true,
        loopbackUpstream: true,
      }),
    ).toBe(true)
    expect(
      canProxyDesktopRequest({
        authenticated: false,
        cookieAuth: false,
        sameOrigin: true,
        machineValid: true,
        hasPerLaunchSecret: true,
        loopbackUpstream: true,
      }),
    ).toBe(false)
    expect(
      canProxyDesktopRequest({
        authenticated: true,
        cookieAuth: true,
        sameOrigin: false,
        machineValid: true,
        hasPerLaunchSecret: true,
        loopbackUpstream: true,
      }),
    ).toBe(false)
    expect(
      canProxyDesktopRequest({
        authenticated: true,
        cookieAuth: false,
        sameOrigin: false,
        machineValid: true,
        hasPerLaunchSecret: true,
        loopbackUpstream: true,
      }),
    ).toBe(true)
    expect(
      canProxyDesktopRequest({
        authenticated: true,
        cookieAuth: true,
        sameOrigin: true,
        machineValid: true,
        hasPerLaunchSecret: false,
        loopbackUpstream: true,
      }),
    ).toBe(false)
    expect(
      canProxyDesktopRequest({
        authenticated: true,
        cookieAuth: true,
        sameOrigin: true,
        machineValid: true,
        hasPerLaunchSecret: true,
        loopbackUpstream: false,
      }),
    ).toBe(false)
    expect(
      canProxyDesktopRequest({
        authenticated: true,
        cookieAuth: true,
        sameOrigin: true,
        machineValid: false,
        hasPerLaunchSecret: true,
        loopbackUpstream: true,
      }),
    ).toBe(false)
  })

  test('HTTP helpers handle cookies, constant-time secret comparison, and machine IDs', () => {
    expect(Http.sameSecret('abc123', 'abc123')).toBe(true)
    expect(Http.sameSecret('abc123', 'abc124')).toBe(false)
    expect(Http.sameSecret('abc', 'abcd')).toBe(false)
    expect(Http.readCookie('foo=1; reflex_session=tok99; bar=2', Http.SESSION_COOKIE_NAME)).toBe('tok99')
    expect(Http.buildSessionCookie('sec', true)).toContain('HttpOnly')
    expect(Http.buildSessionCookie('sec', true)).toContain('Secure')
    expect(Http.buildSessionCookie('sec', false)).not.toContain('Secure')
    expect(normalizeMachineId('this-mac')).toBe('this-mac')
    expect(normalizeMachineId('.')).toBe('this-mac')
    expect(normalizeMachineId('mac-mini.local')).toBe('mac-mini.local')
    expect(normalizeMachineId('../evil')).toBe('')
  })

  test('classifyStderr distinguishes sleeping/unavailable headless displays from real Screen Recording TCC denial', () => {
    // Regression: voxl appends "(is Screen Recording allowed...?)" to every shareable_display() error,
    // including when a headless Mac mini's display is simply asleep/offline.
    const headlessAsleep = classifyStderr(
      'ERROR voxl: display 7 is not available for capture (is Screen Recording allowed in System Settings > Privacy & Security?)',
    )
    expect(headlessAsleep.code).toBe('display_asleep')

    const noContent = classifyStderr(
      'ERROR voxl: no shareable content (is Screen Recording allowed in System Settings > Privacy & Security?)',
    )
    expect(noContent.code).toBe('display_asleep')

    const realMissing = classifyStderr(
      'ERROR voxl: Screen Recording permission is missing: allow voxl (or the terminal running it) in System Settings > Privacy & Security > Screen Recording, then restart it',
    )
    expect(realMissing.code).toBe('screen_recording_denied')

    const tccDeclined = classifyStderr(
      'ERROR voxl: The user declined TCCs for application, window, display capture (is Screen Recording allowed in System Settings > Privacy & Security?)',
    )
    expect(tccDeclined.code).toBe('screen_recording_denied')

    const missingBin = classifyStderr('VOXL_ERR:not_installed')
    expect(missingBin.code).toBe('not_installed')
  })
})

async function canLoopback(): Promise<boolean> {
  try {
    const s = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response('ok'),
    })
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/`)
      return r.ok
    } finally {
      s.stop(true)
    }
  } catch {
    return false
  }
}

describe('live HTTP + WebSocket + mock voxl sidecar integration', () => {
  test('auth cookies, CSRF protection, /api/upload, /ws/state, and /desktop/this-mac HTTP+WS proxy', async () => {
    if (!(await canLoopback())) {
      console.log('skipping loopback network integration test inside restricted sandbox')
      return
    }

    const dataDir = makeTempDir('reflex-data-')
    const webDir = makeTempDir('reflex-web-')
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Reflex</title>')
    writeFileSync(join(webDir, 'voxl-overlay.js'), '// overlay')
    writeFileSync(join(webDir, 'voxl-audio.js'), readFileSync(resolve(import.meta.dir, '../../web/voxl-audio.js'), 'utf8'))
    writeFileSync(join(webDir, 'icon-192.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    mkdirSync(join(webDir, 'logos'), {recursive: true})
    writeFileSync(join(webDir, 'logos', 'claude.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    // Create a mock `voxl` executable powered by Bun that mirrors tembo/voxl's
    // exact CLI flags, VOXL_PASSWORD env auth, /healthz, /stats, static assets, and /ws!
    const mockVoxlPath = join(dataDir, 'mock-voxl')
    const metaPath = join(dataDir, 'mock-voxl-meta.json')
    const bunBin = process.execPath
    const mockScript = `#!${bunBin}
const args = process.argv.slice(2)
const portArg = args.find((a) => a.startsWith('--port='))?.split('=')[1] || '0'
const port = Number(portArg)
const password = process.env.VOXL_PASSWORD || ''
const readOnly = args.includes('--read-only')

await Bun.write(${JSON.stringify(metaPath)}, JSON.stringify({
  args,
  hasPasswordEnv: password.length >= 16,
  passwordInArgs: args.some((a) => password && a.includes(password)),
  readOnly,
}))

function checkAuth(req) {
  if (!password) return true
  const auth = req.headers.get('authorization') || ''
  return auth === 'Bearer ' + password
}

const server = Bun.serve({
  port,
  hostname: '127.0.0.1',
  fetch(req, srv) {
    const url = new URL(req.url)
    if (url.pathname === '/healthz') return new Response('ok')
    if (!checkAuth(req)) {
      return new Response('Unauthorized', {status: 401, headers: {'www-authenticate': 'Bearer realm="voxl"'}})
    }
    if (url.pathname === '/ws') {
      if (srv.upgrade(req, {data: {}})) return undefined
      return new Response('upgrade failed', {status: 400})
    }
    if (url.pathname === '/stats') {
      return Response.json({fps: 60, bitrate_kbps: 4500, clients: 1, readOnly})
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response('<html><title>Mock Voxl</title><script src="client.js"></script></html>', {
        headers: {'content-type': 'text/html; charset=utf-8', 'www-authenticate': 'should-be-stripped'},
      })
    }
    if (url.pathname === '/client.js') {
      return new Response('console.log("mock-voxl-client")', {headers: {'content-type': 'application/javascript'}})
    }
    return new Response('not found', {status: 404})
  },
  websocket: {
    message(ws, msg) {
      if (typeof msg === 'string') {
        ws.sendText('echo:' + msg)
      } else {
        const bytes = new Uint8Array(msg)
        const out = new Uint8Array(bytes.length + 1)
        out[0] = 0xaa
        out.set(bytes, 1)
        ws.sendBinary(out)
      }
    },
  },
})

process.on('SIGTERM', () => {
  server.stop(true)
  process.exit(0)
})
`
    writeFileSync(mockVoxlPath, mockScript)
    chmodSync(mockVoxlPath, 0o755)

    const prevVoxl = process.env.REFLEX_VOXL
    process.env.REFLEX_VOXL = mockVoxlPath
    try {
      const token = 'reflex-e2e-token-987654'
      const d = new Daemon(makeCfg(dataDir, webDir, token))
      activeDaemons.push(d)
      const server = d.startServer(0, '127.0.0.1')
      activeServers.push(server)
      const base = `http://127.0.0.1:${server.port}`

      // 1. Unauthenticated API rejected, /desktop redirects to /#desktops
      const unauthApi = await fetch(`${base}/api/state`)
      expect(unauthApi.status).toBe(401)
      const unauthDesktop = await fetch(`${base}/desktop/this-mac/`, {redirect: 'manual'})
      expect(unauthDesktop.status).toBe(302)
      expect(unauthDesktop.headers.get('location')).toBe('/#desktops')

      // 2. Bootstrap /?t=<token> sets HttpOnly cookie and strips ?t=
      const bootRes = await fetch(`${base}/?t=${token}`, {redirect: 'manual'})
      expect(bootRes.status).toBe(302)
      expect(bootRes.headers.get('location')).toBe('/')
      const setCookie = bootRes.headers.get('set-cookie') || ''
      expect(setCookie).toContain('reflex_session=')
      expect(setCookie).toContain('HttpOnly')
      const cookieHeader = setCookie.split(';')[0]!

      // 3. Cookie auth works on same-origin requests, blocks cross-origin CSRF POST
      const okState = await fetch(`${base}/api/state`, {headers: {cookie: cookieHeader}})
      expect(okState.status).toBe(200)
      const csrfPost = await fetch(`${base}/api/desktops/stop`, {
        method: 'POST',
        headers: {
          cookie: cookieHeader,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({machine: 'this-mac'}),
      })
      expect(csrfPost.status).toBe(403)

      const machine = 'this-mac'
      const pending = await d.cua.request({op: 'request', machine, owner: 'smoke', origin: 'lane-test', existingProfile: true})
      expect(pending.ok).toBeTrue()
      const id = d.cua.status(machine)!.id
      const control = (headers: Record<string,string>, action = 'approve') => fetch(base + '/api/desktops/control', {
        headers: {...headers, 'content-type': 'application/json'}, method: 'POST', body: JSON.stringify({machine,id,action}),
      })
      expect((await control({})).status).toBe(401)
      expect((await control({cookie: cookieHeader, origin: 'https://evil.example'})).status).toBe(403)
      const authHeader = {authorization: 'Bearer ' + token}
      expect((await (await control(authHeader, 'call')).json() as {ok:boolean}).ok).toBeFalse()
      expect((await (await control(authHeader)).json() as {ok:boolean}).ok).toBeTrue()
      expect(d.cua.status(machine)?.existingProfile).toBeTrue()
      expect(d.cua.status(machine)?.state).toBe('active')
      await control(authHeader, 'pause')
      expect(d.cua.status(machine)?.state).toBe('paused')
      await control(authHeader, 'stop')
      expect(d.cua.status(machine)).toBeUndefined()

      // 4. /api/upload saves a valid base64 PNG safely
      const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      const upRes = await fetch(`${base}/api/upload`, {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
        body: JSON.stringify({name: 'shot.png', dataUrl: tinyPng}),
      })
      expect(upRes.status).toBe(200)
      const upJson = (await upRes.json()) as {ok: boolean; path: string; bytes: number}
      expect(upJson.ok).toBe(true)
      expect(upJson.path.endsWith('.png')).toBe(true)
      expect(upJson.bytes).toBeGreaterThan(20)
      rmSync(upJson.path, {force: true})

      // 5. /ws/state pushes initial state and live updates when actor changes
      const stateMsgs: string[] = []
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/state`, {
          headers: {cookie: cookieHeader, origin: base},
        })
        const timer = setTimeout(() => {
          ws.close()
          reject(new Error('ws/state timed out'))
        }, 4000)
        ws.addEventListener('message', (ev) => {
          stateMsgs.push(String(ev.data))
          if (stateMsgs.length === 1) {
            d.post({m: 'post', kind: 'note', pane: 't1', agent: 'claude', title: 'hi', body: 'done', opts: []})
          } else if (stateMsgs.length >= 2) {
            clearTimeout(timer)
            ws.close()
            resolve()
          }
        })
        ws.addEventListener('error', (err) => {
          clearTimeout(timer)
          reject(err)
        })
      })
      expect(stateMsgs.length).toBeGreaterThanOrEqual(2)
      expect(stateMsgs[1]).toContain('"title":"hi"')

      // 6. /desktop/this-mac without trailing slash -> 307 trailing slash redirect
      const slashRes = await fetch(`${base}/desktop/this-mac`, {
        headers: {cookie: cookieHeader},
        redirect: 'manual',
      })
      expect(slashRes.status).toBe(307)
      expect(slashRes.headers.get('location')).toBe('/desktop/this-mac/')

      // 7. /desktop/this-mac/ launches mock voxl on demand, injects VOXL_PASSWORD in env (not args),
      //    enables microphone passthrough, strips www-authenticate, injects /voxl-overlay.js once,
      //    and serves harness logos + PWA PNG icons cleanly!
      const deskHtmlRes = await fetch(`${base}/desktop/this-mac/`, {headers: {cookie: cookieHeader}})
      expect(deskHtmlRes.status).toBe(200)
      expect(deskHtmlRes.headers.get('www-authenticate')).toBeNull()
      const deskHtml = await deskHtmlRes.text()
      expect(deskHtml).toContain('Mock Voxl')
      expect(deskHtml).toContain('<script defer src="/voxl-overlay.js"></script>')
      expect(deskHtml.split('/voxl-overlay.js').length - 1).toBe(1)

      d.enableDesktopRelay()
      const relayHeaders = {Authorization: 'Bearer ' + readFileSync(join(dataDir, 'desktop-relay'), 'utf8')}
      const relayStart = await fetch(`${base}/api/desktops/start`, {
        method: 'POST', headers: relayHeaders, body: JSON.stringify({machine: 'this-mac', readOnly: false}),
      })
      expect(await relayStart.json()).toEqual({ok: true})
      const relayPage = await fetch(`${base}/desktop/this-mac/`, {headers: relayHeaders})
      expect(await relayPage.text()).toContain('Mock Voxl')

      const overlayRes = await fetch(`${base}/voxl-overlay.js`)
      expect(overlayRes.status).toBe(200)
      expect(overlayRes.headers.get('content-type') || '').toContain('javascript')
      const logoRes = await fetch(`${base}/logos/claude.png`)
      expect(logoRes.status).toBe(200)
      expect(logoRes.headers.get('content-type')).toBe('image/png')
      const iconRes = await fetch(`${base}/icon-192.png`)
      expect(iconRes.status).toBe(200)
      expect(iconRes.headers.get('content-type')).toBe('image/png')

      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as {
        args: string[]
        hasPasswordEnv: boolean
        passwordInArgs: boolean
      }
      expect(meta.hasPasswordEnv).toBe(true)
      expect(meta.passwordInArgs).toBe(false)
      expect(meta.args.some((a) => a.startsWith('--allowed-hosts=127.0.0.1,localhost'))).toBe(true)
      if (process.platform !== 'linux') expect(meta.args).toContain('--microphone-enabled')
      else expect(meta.args.includes('--microphone-enabled')).toBe(meta.args.some(a => a.startsWith('--microphone-fifo=/tmp/reflex-mic.')))

      const jsRes = await fetch(`${base}/desktop/this-mac/client.js`, {headers: {cookie: cookieHeader}})
      expect(jsRes.status).toBe(200)
      expect(await jsRes.text()).toContain('mock-voxl-client')

      // /desktop/this-mac/audio.js serves Reflex's adaptive AudioWorklet with injected audioBuffer mode
      const audioJsRes = await fetch(`${base}/desktop/this-mac/audio.js`, {headers: {cookie: cookieHeader}})
      expect(audioJsRes.status).toBe(200)
      expect(audioJsRes.headers.get('content-type') || '').toContain('javascript')
      const audioJsBody = await audioJsRes.text()
      expect(audioJsBody).toContain('globalThis.__REFLEX_AUDIO_CFG={"mode":"adaptive"};')
      expect(audioJsBody).toContain("registerProcessor('pcm-player'")

      // Updating audioBuffer updates /audio.js immediately without restarting the running sidecar
      const audioBufPatch = await fetch(`${base}/api/desktops/settings`, {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
        body: JSON.stringify({audioBuffer: 'smooth'}),
      })
      const audioBufJson = (await audioBufPatch.json()) as {ok: boolean; restarted: boolean; settings?: {audioBuffer: string}}
      expect(audioBufJson.ok).toBe(true)
      expect(audioBufJson.restarted).toBe(false)
      expect(audioBufJson.settings?.audioBuffer).toBe('smooth')
      const smoothAudioJs = await (await fetch(`${base}/desktop/this-mac/audio.js`, {headers: {cookie: cookieHeader}})).text()
      expect(smoothAudioJs).toContain('globalThis.__REFLEX_AUDIO_CFG={"mode":"smooth"};')

      // 8. /api/desktops/stats returns upstream telemetry
      const statsRes = await fetch(`${base}/api/desktops/stats?machine=this-mac`, {
        headers: {authorization: `Bearer ${token}`},
      })
      const statsJson = (await statsRes.json()) as {ok: boolean; stats?: {fps: number}}
      expect(statsJson.ok).toBe(true)
      expect(statsJson.stats?.fps).toBe(60)

      // 9. /desktop/this-mac/ws proxies both text and binary frames cleanly through voxl Bearer auth
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/desktop/this-mac/ws`, {
          headers: {cookie: cookieHeader, origin: base},
        })
        ws.binaryType = 'arraybuffer'
        let gotText = false
        let gotBin = false
        const timer = setTimeout(() => {
          ws.close()
          reject(new Error('voxl ws proxy timed out'))
        }, 5000)
        ws.addEventListener('open', () => {
          ws.send('hello-voxl')
          ws.send(new Uint8Array([1, 2, 3, 4]))
        })
        ws.addEventListener('message', (ev) => {
          if (typeof ev.data === 'string') {
            expect(ev.data).toBe('echo:hello-voxl')
            gotText = true
          } else {
            const bytes = new Uint8Array(ev.data as ArrayBuffer)
            expect(Array.from(bytes)).toEqual([0xaa, 1, 2, 3, 4])
            gotBin = true
          }
          if (gotText && gotBin) {
            clearTimeout(timer)
            ws.close()
            resolve()
          }
        })
        ws.addEventListener('error', (err) => {
          clearTimeout(timer)
          reject(err)
        })
      })

      // Pace the real mic protocol through the proxy. Mute must purge queued speech.
      const mic = new WebSocket(`ws://127.0.0.1:${server.port}/desktop/this-mac/ws`, {
        headers: {cookie: cookieHeader, origin: base},
      })
      mic.binaryType = 'arraybuffer'
      const frames: number[] = []
      const muted = Promise.withResolvers<void>()
      mic.onmessage = event => {
        if (event.data === 'echo:mi,0') muted.resolve()
        if (event.data instanceof ArrayBuffer) frames.push(new Uint8Array(event.data)[2]!)
      }
      try {
        await new Promise<void>((resolve, reject) => {
          mic.onopen = () => resolve()
          mic.onerror = reject
        })
        mic.send('mi,1')
        for (let n = 1; n <= 6; n++) {
          const packet = new Uint8Array(1921)
          packet[0] = 0x13
          packet[1] = n
          mic.send(packet)
        }
        for (let i = 0; i < 100 && frames.length < 2; i++) await Bun.sleep(10)
        expect(frames.slice(0, 2)).toEqual([1, 2])
        const info = await fetch(`${base}/desktop/this-mac/reflex-mic`, {headers: {cookie: cookieHeader}})
        expect(await info.json()).toHaveProperty('jitterMs')
        mic.send('mi,0')
        await muted.promise
        const count = frames.length
        await Bun.sleep(100)
        expect(frames.length).toBe(count)
        expect(await (await fetch(`${base}/desktop/this-mac/reflex-mic`, {headers: {cookie: cookieHeader}})).json()).toBeNull()
      } finally {
        mic.close()
      }

      // 10. Explicit stop terminates the sidecar cleanly
      const stopRes = await fetch(`${base}/api/desktops/stop`, {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
        body: JSON.stringify({machine: 'this-mac'}),
      })
      expect((await stopRes.json()) as {ok: boolean}).toEqual({ok: true})

      const listAfter = (await (
        await fetch(`${base}/api/desktops`, {headers: {authorization: `Bearer ${token}`}})
      ).json()) as {ok: boolean; desktops: Array<{id: string; phase: string}>}
      expect(listAfter.ok).toBe(true)
      expect(listAfter.desktops.find((x) => x.id === 'this-mac')?.phase).toBe('stopped')

      // 11. /api/auth/grant and /api/desktops/launch mint single-use ?g= bootstrap grants
      //     (never placing the permanent token in the URL); replay and traversal are rejected.
      const grantRes = await fetch(`${base}/api/auth/grant`, {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
        body: '{}',
      })
      expect(grantRes.status).toBe(200)
      const grantJson = (await grantRes.json()) as {ok: boolean; grant: string; url: string}
      expect(grantJson.ok).toBe(true)
      expect(grantJson.grant).toMatch(/^[0-9a-f]{32}$/)
      expect(grantJson.url).not.toContain(token)

      const firstUse = await fetch(`${base}/desktop/this-mac/?g=${grantJson.grant}`, {redirect: 'manual'})
      expect(firstUse.status).toBe(302)
      expect(firstUse.headers.get('location')).toBe('/desktop/this-mac/')
      expect(firstUse.headers.get('set-cookie') || '').toContain('reflex_session=')

      // Replaying the same single-use grant without cookie must NOT authenticate.
      const replayUse = await fetch(`${base}/desktop/this-mac/?g=${grantJson.grant}`, {redirect: 'manual'})
      expect(replayUse.status).toBe(302)
      expect(replayUse.headers.get('location')).toBe('/#desktops')
      expect(replayUse.headers.get('set-cookie')).toBeNull()

      // Traversal / malformed grant is rejected.
      const badGrant = await fetch(`${base}/desktop/this-mac/?g=../../token`, {redirect: 'manual'})
      expect(badGrant.status).toBe(302)
      expect(badGrant.headers.get('location')).toBe('/#desktops')
      expect(badGrant.headers.get('set-cookie')).toBeNull()

      // /api/desktops/launch for this-mac returns a local launch URL with ?g=.
      const launchRes = await fetch(`${base}/api/desktops/launch`, {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
        body: JSON.stringify({machine: 'this-mac'}),
      })
      const launchJson = (await launchRes.json()) as {ok: boolean; mode: string; url: string; cleanUrl: string}
      expect(launchJson.ok).toBe(true)
      expect(launchJson.mode).toBe('local')
      expect(launchJson.url).toContain('/desktop/this-mac/?g=')
      expect(launchJson.url).not.toContain(token)
    } finally {
      if (prevVoxl === undefined) delete process.env.REFLEX_VOXL
      else process.env.REFLEX_VOXL = prevVoxl
    }
  })

  test('Tailscale Serve JSON parsing and grant semver detection', () => {
    const serve443 = JSON.stringify({
      Web: {
        'toms-mac-mini.taild0936.ts.net:443': {
          Handlers: {'/': {Proxy: 'http://127.0.0.1:47823'}},
        },
      },
    })
    expect(parseTailscaleServeUrl(serve443, 47823)).toBe('https://toms-mac-mini.taild0936.ts.net')
    expect(parseTailscaleServeUrl(serve443, 9999)).toBeNull()

    const serve8443 = JSON.stringify({
      Web: {
        'toms-mac-mini.taild0936.ts.net:443': {
          Handlers: {'/': {Proxy: 'http://127.0.0.1:3000'}},
        },
        'toms-mac-mini.taild0936.ts.net:8443': {
          Handlers: {'/': {Proxy: 'http://localhost:47823/'}},
        },
      },
    })
    expect(parseTailscaleServeUrl(serve8443, 47823)).toBe('https://toms-mac-mini.taild0936.ts.net:8443')
    expect(parseTailscaleServeUrl('{}', 47823)).toBeNull()
    expect(parseTailscaleServeUrl('not-json', 47823)).toBeNull()

    expect(supportsDesktopGrant('0.1.143')).toBe(true)
    expect(supportsDesktopGrant('0.1.144')).toBe(true)
    expect(supportsDesktopGrant('0.2.0')).toBe(true)
    expect(supportsDesktopGrant('1.0.0')).toBe(true)
    expect(supportsDesktopGrant('0.1.142')).toBe(false)
    expect(supportsDesktopGrant('')).toBe(false)
  })

  test('Mac mic selection requires a live Reflex device and preserves spaced arguments', () => {
    const probe = join(makeTempDir('mic-'), 'ready')
    const script = MAC_MIC_SETUP.replace(/^probe=.*$/m, 'probe="$TEST_PROBE"') + 'printf "%s\\n" "$@"'
    const args = ['voxl', '--title=My Mac', '--microphone-enabled']
    for (const status of [null, 1, 0]) {
      if (status !== null) writeFileSync(probe, '#!/bin/sh\nexit ' + status, {mode: 0o755})
      const result = Bun.spawnSync(['/bin/sh', '-c', script, 'test', ...args], {env: {TEST_PROBE: probe}})
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString().trim().split('\n')).toEqual(
        status === 0 ? [...args, '--microphone-device=Reflex Microphone'] : args,
      )
    }
  })

  test('REMOTE_VOXL_LAUNCHER stays alive while stdin stays open and kills voxl on EOF (no status 143 bug)', async () => {
    const binDir = makeTempDir('reflex-remote-launcher-')
    const outPath = join(binDir, 'seen.txt')
    // Linux enables the microphone only when PulseAudio is available.
    // Model a machine with audio even on headless test runners.
    writeFileSync(join(binDir, 'pactl'), '#!/bin/sh\ncase "$1" in info) exit 0;; load-module) echo 37;; unload-module) echo "$2" > "$HOME/unloaded";; esac\n', {mode: 0o755})
    const fakeVoxl = join(binDir, 'voxl')
    writeFileSync(
      fakeVoxl,
      `#!/bin/sh
printf '%s|%s\n' "$VOXL_PASSWORD" "$*" > ${JSON.stringify(outPath)}
sleep 30
`,
    )
    chmodSync(fakeVoxl, 0o755)

    const proc = Bun.spawn(
      ['/bin/sh', '-c', REMOTE_VOXL_LAUNCHER, 'reflex-voxl', '45123', 'Mini — Reflex', '0'],
      {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {...process.env, HOME: binDir, PATH: `${binDir}:/usr/bin:/bin`},
      },
    )
    const sink = proc.stdin as import('bun').FileSink
    sink.write('pw-super-secret\n')
    await sink.flush()

    // Must remain alive (previous POSIX background-stdin bug exited immediately with status 143).
    let exitedEarly = false
    const race = await Promise.race([
      proc.exited.then((code) => {
        exitedEarly = true
        return code
      }),
      new Promise<null>((r) => setTimeout(() => r(null), 500)),
    ])
    expect(exitedEarly).toBe(false)
    expect(race).toBeNull()

    // Wait briefly for fake voxl to flush outPath under parallel test CPU load.
    let seen = ''
    for (let i = 0; i < 20; i++) {
      try {
        seen = readFileSync(outPath, 'utf8').trim()
        if (seen) break
      } catch {}
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(seen.startsWith('pw-super-secret|')).toBe(true)
    expect(seen).toContain('--port=45123')
    expect(seen).toContain('--microphone-enabled')
    if (process.platform === 'linux') expect(seen).toContain('--microphone-fifo=/tmp/reflex-mic.')
    expect(seen).not.toContain('--password')

    // Closing stdin (simulating SSH disconnect/stop) must terminate remote voxl promptly.
    await sink.end()
    const exitCode = await Promise.race([
      proc.exited,
      new Promise<number>((r) => setTimeout(() => r(-1), 3000)),
    ])
    expect(exitCode).not.toBe(-1)
    if (process.platform === 'linux') expect(readFileSync(join(binDir, 'unloaded'), 'utf8').trim()).toBe('37')
  })
})

describe('web client runtime boot smoke tests', () => {
  function makeStubEl(id = '', tag = 'div') {
    const classes = new Set<string>()
    const attrs = new Map<string, string>()
    const styleProps = new Map<string, string>()
    const children: any[] = []
    const el: any = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      value: '',
      textContent: '',
      innerHTML: '',
      scrollHeight: 24,
      dataset: {},
      style: {
        setProperty(k: string, v: string) {
          styleProps.set(k, String(v))
        },
        getPropertyValue(k: string) {
          return styleProps.get(k) ?? ''
        },
        removeProperty(k: string) {
          styleProps.delete(k)
        },
      },
      classList: {
        add(...cs: string[]) {
          cs.forEach((c) => classes.add(c))
        },
        remove(...cs: string[]) {
          cs.forEach((c) => classes.delete(c))
        },
        toggle(c: string, force?: boolean) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c)
            else classes.add(c)
          } else if (force) classes.add(c)
          else classes.delete(c)
          return classes.has(c)
        },
        contains(c: string) {
          return classes.has(c)
        },
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v))
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null
      },
      hasAttribute(k: string) {
        return attrs.has(k)
      },
      removeAttribute(k: string) {
        attrs.delete(k)
      },
      appendChild(child: any) {
        children.push(child)
        return child
      },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true
      },
      querySelector() {
        return null
      },
      querySelectorAll() {
        return []
      },
      closest() {
        return null
      },
      focus() {},
      blur() {},
      click() {},
      setSelectionRange() {},
      contentWindow: {postMessage() {}},
    }
    return el
  }

  test('web/app.js boots cleanly against web/index.html IDs with zero TDZ or missing-element errors', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')

    const els = new Map<string, any>()
    const elListeners = new Map<string, Record<string, Array<(e: any) => void>>>()
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      const stub = makeStubEl(m[1]!)
      const map: Record<string, Array<(e: any) => void>> = {}
      elListeners.set(m[1]!, map)
      stub.addEventListener = (ev: string, fn: (e: any) => void) => {
        ;(map[ev] ??= []).push(fn)
      }
      els.set(m[1]!, stub)
    }
    const docEl = makeStubEl('html', 'html')
    const bodyEl = makeStubEl('body', 'body')
    const headEl = makeStubEl('head', 'head')
    const metaTheme = makeStubEl('meta-theme', 'meta')
    const storage = new Map<string, string>([['reflex.token', 'tok-smoke-123']])

    const timers: any[] = []
    const ctx: any = {
      console,
      URLSearchParams,
      URL,
      Set,
      Map,
      Promise,
      Date,
      Math,
      JSON,
      Number,
      String,
      Boolean,
      Array,
      Object,
      RegExp,
      Error,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout(fn: any, ms: number) {
        const id = {fn, ms}
        timers.push(id)
        return id
      },
      clearTimeout() {},
      setInterval() {
        return 1
      },
      clearInterval() {},
      requestAnimationFrame() {
        return 1
      },
      performance: {now: () => 0},
      location: {
        protocol: 'https:',
        hostname: 'toms-macbook-air-1.taild0936.ts.net',
        origin: 'https://toms-macbook-air-1.taild0936.ts.net',
        pathname: '/',
        search: '',
        hash: '',
        href: 'https://toms-macbook-air-1.taild0936.ts.net/',
      },
      history: {replaceState() {}, pushState() {}},
      navigator: {platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)', clipboard: {}},
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, String(v))
        },
        removeItem: (k: string) => {
          storage.delete(k)
        },
      },
      matchMedia: (q: string) => ({
        matches: q.includes('pointer: fine') || q.includes('min-width: 760px'),
        media: q,
        addEventListener() {},
        removeEventListener() {},
      }),
      fetch: async (path: string) => ({
        status: 200,
        ok: true,
        json: async () =>
          path.startsWith('/api/desktops')
            ? {
                ok: true,
                desktops: [
                  {
                    id: 'this-mac',
                    name: 'MacBook Air',
                    local: true,
                    online: true,
                    phase: 'running',
                    viewers: 0,
                    voxlInstalled: true,
                    voxlVersion: '0.4.0',
                    micDevice: 'BlackHole 2ch',
                    micMissingLoopback: false,
                    url: '/desktop/this-mac/',
                  },
                ],
              }
            : {
                ok: true,
                herdr: true,
                agents: [
                  {pane: 't1', kind: 'claude', profile: 'tom', title: 'Fix bug', cwd: '/repo/reflex', status: 'working'},
                  {pane: 'mini/t2', kind: 'agy', profile: 'mono', title: 'Review', cwd: '/repo/app', status: 'done'},
                ],
                inbox: [],
                pending: [],
                receipts: [],
              },
      }),
      WebSocket: class {
        addEventListener() {}
        close() {}
      },
      document: {
        documentElement: docEl,
        body: bodyEl,
        head: headEl,
        activeElement: null,
        fullscreenElement: null,
        hidden: false,
        getElementById(id: string) {
          const found = els.get(id)
          if (!found) throw new Error(`Missing DOM id referenced by app.js: #${id}`)
          return found
        },
        querySelector(sel: string) {
          if (sel.includes('theme-color')) return metaTheme
          return null
        },
        querySelectorAll: () => [],
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener() {},
        removeEventListener() {},
      },
      visualViewport: {height: 800, offsetTop: 0, addEventListener() {}},
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      open() {
        return null
      },
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
    await new Promise((r) => setTimeout(r, 30))
    expect(docEl.dataset.posture).toBe('desktop')
    const shellHtml = els.get('shell')!.innerHTML as string
    expect(shellHtml).toContain('/favicon.png')
    expect(shellHtml).toContain('/logos/claude.png')
    expect(shellHtml).toContain('/logos/agy.png')
    expect(shellHtml).toContain('id="agentSearch"')
  })

  test('web/app.js renders Instagram-like For You feed with inline image/video previews and handles quick choices', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')
    expect(html).toContain('data-tab="feed"')
    expect(html).toContain('id="tabFeedBadge"')
    expect(html).toContain('id="mediaLightbox"')
    expect(css).toContain('.feed-carousel')
    expect(css).toContain('scroll-snap-type: x mandatory')
    expect(css).toContain('scroll-snap-type: y mandatory')
    expect(css).toContain('scroll-snap-stop: always')

    expect(css).toContain('.media-lightbox')
    expect(css).toContain('touch-action: none')

    const els = new Map<string, any>()
    const elListeners = new Map<string, Record<string, Array<(e: any) => void>>>()
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      const stub = makeStubEl(m[1]!)
      const map: Record<string, Array<(e: any) => void>> = {}
      elListeners.set(m[1]!, map)
      stub.addEventListener = (ev: string, fn: (e: any) => void) => {
        ;(map[ev] ??= []).push(fn)
      }
      els.set(m[1]!, stub)
    }
    const docEl = makeStubEl('html', 'html')
    const bodyEl = makeStubEl('body', 'body')
    const headEl = makeStubEl('head', 'head')
    const metaTheme = makeStubEl('meta-theme', 'meta')
    const storage = new Map<string, string>([['reflex.token', 'tok-feed-999']])
    const docListeners: Record<string, Array<(e: any) => void>> = {}
    const apiPosts: Array<{path: string; body: any}> = []

    const samplePost = {
      id: 'p_media1',
      authorName: 'acme-ui',
      authorPane: 'mini/t145',
      authorKind: 'claude',
      project: 'acme',
      machine: 'mini',
      kind: 'review',
      userUrgency: 'urgent',
      userReason: 'decision model: urgent (94%)',
      source: 'explicit',
      status: 'open',
      title: 'Hero cut ready for review',
      body: '## Summary\nCompare the **hero still** and `cut.mp4` render preview.\n- Light & dark checked',
      media: [
        {path: '/repo/acme/qa/hero.png', displayPath: 'qa/hero.png', kind: 'image', machine: 'mini'},
        {path: '/repo/acme/qa/cut.mp4', displayPath: 'qa/cut.mp4', kind: 'video', machine: 'mini'},
        {path: '/repo/acme/qa/vo.mp3', displayPath: 'qa/vo.mp3', kind: 'audio', machine: 'mini'},
      ],
      options: [
        {key: '1', label: 'Ship it'},
        {key: '2', label: 'Trim intro'},
      ],
      replies: [],
      at: Date.now() - 30_000,
      updatedAt: Date.now() - 30_000,
    }
    const mockFeed = {
      ok: true,
      rev: 3,
      open: 1,
      urgent: 1,
      posts: [samplePost],
      all: [samplePost],
      resolved: [],
    }

    const ctx: any = {
      console,
      URLSearchParams,
      URL,
      Set,
      Map,
      Promise,
      Date,
      Math,
      JSON,
      Number,
      String,
      Boolean,
      Array,
      Object,
      RegExp,
      Error,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout: (fn: any) => ({fn}),
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      requestAnimationFrame: () => 1,
      performance: {now: () => 0},
      location: {
        protocol: 'https:',
        hostname: 'mac.tailnet.ts.net',
        origin: 'https://mac.tailnet.ts.net',
        pathname: '/',
        search: '',
        hash: '#feed',
        href: 'https://mac.tailnet.ts.net/#feed',
      },
      history: {replaceState() {}, pushState() {}},
      navigator: {platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone)', clipboard: {}},
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, String(v)),
        removeItem: (k: string) => storage.delete(k),
      },
      matchMedia: () => ({matches: false, media: '', addEventListener() {}, removeEventListener() {}}),
      fetch: async (path: string, init?: any) => {
        if (init?.method === 'POST') {
          apiPosts.push({path, body: JSON.parse(String(init.body || '{}'))})
        }
        return {
          status: 200,
          ok: true,
          text: async () => {
            if (path.startsWith('/api/media')) return '# Spec\n\n- Check **mix** and `cut.mp4`.\n'
            return ''
          },
          json: async () => {
            if (path.startsWith('/api/feed/reply')) return {ok: true, delivered: true}
            if (path.startsWith('/api/feed')) return mockFeed
            if (path.startsWith('/api/desktops')) return {ok: true, desktops: []}
            if (path.startsWith('/api/config')) return {ok: true, harness: 'claude', choices: ['claude'], machines: []}
            return {
              ok: true,
              herdr: true,
              agents: [{pane: 'mini/t145', kind: 'claude', title: 'acme', cwd: '/repo/acme', status: 'done'}],
              inbox: [],
              pending: [],
              receipts: [],
              feed: {rev: 3, open: 1, urgent: 1},
            }
          },
        }
      },
      WebSocket: class {
        addEventListener() {}
        close() {}
      },
      document: {
        documentElement: docEl,
        body: bodyEl,
        head: headEl,
        activeElement: null,
        fullscreenElement: null,
        hidden: false,
        getElementById(id: string) {
          const found = els.get(id)
          if (!found) throw new Error(`Missing DOM id referenced by app.js: #${id}`)
          return found
        },
        querySelector(sel: string) {
          if (sel.includes('theme-color')) return metaTheme
          return null
        },
        querySelectorAll: () => [],
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener(ev: string, fn: (e: any) => void) {
          ;(docListeners[ev] ??= []).push(fn)
        },
        removeEventListener() {},
      },
      visualViewport: {height: 800, offsetTop: 0, addEventListener() {}},
      innerWidth: 390,
      innerHeight: 844,
      addEventListener() {},
      removeEventListener() {},
      open: () => null,
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
    await new Promise((r) => setTimeout(r, 40))

    // Badge shows 1 open feed item and #feed hash activates TikTok/Reels fullscreen For You view (mobile tabbar hidden!)
    expect(ctx.navigationSnapshot.feed).toBe(1)
    expect(docEl.classList.contains('feed-mode')).toBe(true)
    expect(ctx.navigationSnapshot.hidden).toBe(true)
    const shell = els.get('shell')!
    const shellHtml = shell.innerHTML as string
    expect(shellHtml).toContain('class="reel-files-wrap"')
    expect(shellHtml).toContain('data-reel-files')
    expect(shellHtml).toContain('data-feed-back')
    expect(shellHtml).toContain('Hero cut ready for review')
    expect(shellHtml).toContain('<strong class="md-h-inline">Summary</strong>')
    expect(shellHtml).toContain('<strong>hero still</strong>')
    expect(shellHtml).toContain('<code class="md-code">cut.mp4</code>')
    expect(shellHtml).toContain('• Light &amp; dark checked')
    expect(shellHtml).not.toContain('data-refresh-feed')
    expect(shellHtml).not.toContain('data-feed-project')
    expect(shellHtml).toContain('class="reel-feed"')
    expect(shellHtml).toContain('class="reel-rail"')
    expect(shellHtml).toContain('class="reel-overlay"')
    expect(shellHtml).toContain('class="reel-stories"')
    expect(shellHtml).toContain('class="reel-mtools-cap"')
    expect(shellHtml).toContain('class="reel-file-chip reel-media-chip"')
    expect(shellHtml).toContain('data-toggle-hud')
    expect(shellHtml).toContain('data-feed-attach="p_media1"')
    expect(shellHtml).toContain('data-feed-file="p_media1"')
    expect(shellHtml).toContain('placeholder="Reply on 1/3 · hero.png…"')
    expect(shellHtml).not.toContain('class="reel-media-pill"')
    expect(shellHtml).not.toContain('class="reel-media-tools"')
    expect(shellHtml).not.toContain('class="reel-cnav')
    expect(shellHtml).not.toContain('class="feed-dots"')
    expect(shellHtml).toContain('class="feed-carousel"')
    expect(shellHtml).toContain('<img class="feed-img"')
    expect(shellHtml).toMatch(/<video class="feed-video" playsinline/i)
    expect(shellHtml).toContain('<audio class="feed-audio"')
    expect(shellHtml).toContain('class="reel-audio-stage"')
    expect(shellHtml).toContain('/api/media?path=%2Frepo%2Facme%2Fqa%2Fhero.png&amp;machine=mini')
    expect(shellHtml).toContain('/api/media?path=%2Frepo%2Facme%2Fqa%2Fcut.mp4&amp;machine=mini')
    expect(shellHtml).toContain('/api/media?path=%2Frepo%2Facme%2Fqa%2Fvo.mp3&amp;machine=mini')
    expect(shellHtml).toContain('1/3')
    expect(shellHtml).toContain('data-feed-choice="p_media1"')

    // Background state ticks MUST NOT rewrite shell.innerHTML (prevents carousel reset & flicker)
    let shellWrites = 0
    let currentHtml = shell.innerHTML
    Object.defineProperty(shell, 'innerHTML', {
      get: () => currentHtml,
      set: (v: string) => {
        shellWrites++
        currentHtml = v
      },
      configurable: true,
    })
    for (const fn of docListeners.visibilitychange || []) fn({})
    await new Promise((r) => setTimeout(r, 25))
    expect(shellWrites).toBe(0)

    // Hide HUD toggle button + H / Escape shortcuts toggle .hud-hidden without rebuilding DOM
    els.get('mediaLightbox')!.hidden = true
    const hudStageStub = makeStubEl('feedStage')
    const hudBtnStub = makeStubEl('hudBtn')
    shell.querySelector = (sel: string) => {
      if (sel === '#feedStage') return hudStageStub
      if (sel === '[data-toggle-hud]') return hudBtnStub
      return null
    }
    const hudClickTarget = {
      closest(sel: string) {
        return sel === '[data-toggle-hud]' ? hudClickTarget : null
      },
    }
    for (const fn of docListeners.click || []) {
      await fn({target: hudClickTarget, stopPropagation() {}, preventDefault() {}})
    }
    expect(hudStageStub.classList.contains('hud-hidden')).toBe(true)
    for (const fn of docListeners.keydown || []) {
      fn({key: 'Escape', target: docEl, preventDefault() {}})
    }
    expect(hudStageStub.classList.contains('hud-hidden')).toBe(false)
    for (const fn of docListeners.keydown || []) {
      fn({key: 'h', target: docEl, preventDefault() {}})
    }
    expect(hudStageStub.classList.contains('hud-hidden')).toBe(true)
    for (const fn of docListeners.keydown || []) {
      fn({key: 'h', target: docEl, preventDefault() {}})
    }
    expect(hudStageStub.classList.contains('hud-hidden')).toBe(false)
    shell.querySelector = () => null

    // Typed reply on a multi-story media post sends exact story metadata AND resolve: false (keeps post open!)
    const storyForm = {
      dataset: {feedReplyForm: 'p_media1'},
      closest(sel: string) {
        return sel === '[data-feed-reply-form]' ? storyForm : null
      },
      querySelector(sel: string) {
        return sel === '[data-feed-draft]' ? {value: 'Brighten shadows slightly on this frame'} : null
      },
    }
    for (const fn of docListeners.submit || []) {
      await fn({target: storyForm, preventDefault() {}})
    }
    await new Promise((r) => setTimeout(r, 20))
    const storyReplyCall = apiPosts.find((c) => c.path === '/api/feed/reply' && !c.body.choiceKey)
    expect(storyReplyCall).toBeDefined()
    expect(storyReplyCall!.body).toMatchObject({
      id: 'p_media1',
      body: 'Brighten shadows slightly on this frame',
      resolve: false,
      mediaPath: '/repo/acme/qa/hero.png',
      mediaDisplayPath: 'qa/hero.png',
      mediaIndex: 1,
      mediaCount: 3,
    })

    // Clicking comment rail button smoothly toggles .comments-open on the existing reel without rebuilding DOM or restarting media
    const commentsStageStub = makeStubEl('feedStage')
    const commentsReelStub = makeStubEl('reel_p_media1')
    commentsReelStub.dataset.postId = 'p_media1'
    const commentsLayerStub = makeStubEl('commentsLayer')
    const commentsRailBtnStub = makeStubEl('railBtn')
    commentsReelStub.querySelector = (sel: string) => {
      if (sel === '.reel-comments-layer') return commentsLayerStub
      if (sel === '.reel-rail [data-reel-thread]') return commentsRailBtnStub
      return null
    }
    const commentsTrackStub = makeStubEl('feedTrack')
    commentsTrackStub.querySelectorAll = (sel: string) => (sel === '.reel' ? [commentsReelStub] : [])
    shell.querySelector = (sel: string) => {
      if (sel === '#feedStage') return commentsStageStub
      if (sel === '#feedTrack') return commentsTrackStub
      return null
    }
    const writesBeforeComments = shellWrites
    const threadBtn = {
      dataset: {reelThread: 'p_media1'},
      closest(sel: string) {
        return sel === '[data-reel-thread]' ? threadBtn : null
      },
    }
    for (const fn of docListeners.click || []) {
      await fn({target: threadBtn, stopPropagation() {}, preventDefault() {}})
    }
    expect(shellWrites).toBe(writesBeforeComments)
    expect(commentsStageStub.classList.contains('comments-open')).toBe(true)
    expect(commentsReelStub.classList.contains('comments-open')).toBe(true)
    expect(commentsLayerStub.getAttribute('aria-hidden')).toBe('false')
    expect(currentHtml).toContain('class="reel-comments-sheet"')
    expect(currentHtml).toContain('class="reel-sheet-dock"')
    const cssText = readFileSync(resolve(import.meta.dir, '../../web/styles.css'), 'utf8')
    expect(cssText).toMatch(/\.reel-sheet-head\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*1fr auto 1fr;/s)
    expect(cssText).toMatch(/\.reel-sheet-title\s*\{[^}]*grid-column:\s*2;[^}]*justify-self:\s*center;/s)
    const closeCommentsBtn = {
      dataset: {closeComments: 'p_media1'},
      closest(sel: string) {
        return sel === '[data-close-comments]' ? closeCommentsBtn : null
      },
    }
    for (const fn of docListeners.click || []) {
      await fn({target: closeCommentsBtn, stopPropagation() {}, preventDefault() {}})
    }
    expect(shellWrites).toBe(writesBeforeComments)
    expect(commentsStageStub.classList.contains('comments-open')).toBe(false)
    expect(commentsReelStub.classList.contains('comments-open')).toBe(false)
    expect(commentsLayerStub.getAttribute('aria-hidden')).toBe('true')
    shell.querySelector = () => null

    // Clicking quick choice button sends /api/feed/reply with resolve: true
    const choiceBtn = {
      dataset: {feedChoice: 'p_media1', choiceKey: '1', choiceLabel: 'Ship it'},
      closest(sel: string) {
        return sel === '[data-feed-choice]' ? choiceBtn : null
      },
    }
    for (const fn of docListeners.click || []) {
      await fn({target: choiceBtn, stopPropagation() {}, preventDefault() {}})
    }
    await new Promise((r) => setTimeout(r, 20))
    const replyCall = apiPosts.find((c) => c.path === '/api/feed/reply' && c.body.choiceKey === '1')
    expect(replyCall).toBeDefined()
    expect(replyCall!.body).toMatchObject({id: 'p_media1', choiceKey: '1', body: 'Ship it', resolve: true})

    // Pinch-to-zoom inside screenshot lightbox scales image and toggles .zoomed
    const lb = els.get('mediaLightbox')!
    const lbImg = els.get('mediaLightboxImg')!
    const imgTarget = {
      dataset: {lightboxSrc: '/api/media?path=%2Frepo%2Facme%2Fqa%2Fhero.png', lightboxCap: 'qa/hero.png'},
      closest(sel: string) {
        return sel === '[data-lightbox-src]' ? imgTarget : null
      },
    }
    for (const fn of docListeners.click || []) {
      await fn({target: imgTarget, stopPropagation() {}, preventDefault() {}})
    }
    expect(lb.hidden).toBe(false)
    const lbL = elListeners.get('mediaLightbox') || {}
    for (const fn of lbL.touchstart || []) {
      fn({
        target: lbImg,
        touches: [
          {clientX: 150, clientY: 300},
          {clientX: 250, clientY: 300},
        ],
        preventDefault() {},
      })
    }
    for (const fn of lbL.touchmove || []) {
      fn({
        target: lbImg,
        touches: [
          {clientX: 100, clientY: 300},
          {clientX: 300, clientY: 300},
        ],
        preventDefault() {},
      })
    }
    expect(lb.classList.contains('zoomed')).toBe(true)
    expect(String(lbImg.style.transform || '')).toContain('scale(2.0000)')
    els.get('mediaLightboxClose')!.onclick?.()
    expect(lb.hidden).toBe(true)
    expect(lb.classList.contains('zoomed')).toBe(false)

    // Clicking a .md artifact chip opens the mobile Markdown reader sheet, renders uniform block MD, and closes on Escape
    const docTarget = {
      dataset: {readDoc: '/repo/acme/gate/cues.md', docMachine: 'mini', docLabel: 'gate/cues.md'},
      closest(sel: string) {
        return sel === '[data-read-doc]' ? docTarget : null
      },
    }
    for (const fn of docListeners.click || []) {
      await fn({target: docTarget, stopPropagation() {}, preventDefault() {}})
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(els.get('docReader')!.hidden).toBe(false)
    expect(els.get('docReaderTitle')!.textContent).toBe('cues.md')
    expect(els.get('docReaderPath')!.textContent).toBe('mini · gate/cues.md')
    expect(String(els.get('docReaderBody')!.innerHTML)).toContain('<div class="md-h">Spec</div>')
    expect(String(els.get('docReaderBody')!.innerHTML)).toContain('<strong>mix</strong>')
    for (const fn of docListeners.keydown || []) {
      fn({key: 'Escape', target: docEl, preventDefault() {}})
    }
    expect(els.get('docReader')!.classList.contains('open')).toBe(false)

    // Typing in a story reply blurs cleanly when clicking outside the form (so story autoplay resumes) and on inline submit
    let replyInputBlurred = 0
    const fakeDraftInput = {
      value: 'Hold this slide',
      closest(sel: string) {
        return sel === '[data-feed-reply-form]' ? {dataset: {feedReplyForm: 'p_media1'}} : null
      },
      blur() {
        replyInputBlurred++
        ctx.document.activeElement = null
      },
    }
    ctx.document.activeElement = fakeDraftInput
    const outsideTarget = {closest: () => null}
    for (const fn of docListeners.click || []) {
      await fn({target: outsideTarget, stopPropagation() {}, preventDefault() {}})
    }
    expect(replyInputBlurred).toBe(1)
    expect(ctx.document.activeElement).toBe(null)
    // Verify web/app.js guards ended video/audio events and advanceStoryOnReel with isStoryAutoplayPaused
    expect(code).toContain('function isStoryAutoplayPaused(reel)')
    expect(code).toContain('if (!reel || isStoryAutoplayPaused(reel)) return')
    expect(code).toContain('if (isStoryAutoplayPaused(reel)) {\n            vid.currentTime = 0')

    // Tapping Back from For You restores the previous tab and unhides the mobile tabbar
    const backBtn = {
      dataset: {feedBack: ''},
      closest(sel: string) {
        return sel === '[data-feed-back]' ? backBtn : null
      },
    }
    for (const fn of docListeners.click || []) {
      await fn({target: backBtn, stopPropagation() {}, preventDefault() {}})
    }
    expect(docEl.classList.contains('feed-mode')).toBe(false)
    expect(ctx.navigationSnapshot.hidden).toBe(false)
  })

  test('For You feed shows Resume for closed author sessions, resumes via /api/feed/open, and surfaces resumed reply toast with Open button', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')
    const els = new Map<string, any>()
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      els.set(m[1]!, makeStubEl(m[1]!))
    }
    let currentHtml = ''
    const openedPanes: string[] = []
    const shell = els.get('shell')!
    Object.defineProperty(shell, 'innerHTML', {
      get: () => currentHtml,
      set: (v: string) => {
        currentHtml = String(v)
      },
    })
    const docEl = makeStubEl('html', 'html')
    const bodyEl = makeStubEl('body', 'body')
    const headEl = makeStubEl('head', 'head')
    const metaTheme = makeStubEl('theme', 'meta')
    const docListeners: Record<string, Array<(e: any) => void>> = {}
    const apiPosts: Array<{path: string; body: any}> = []
    const storageMap = new Map<string, string>([['reflex.token', 'tok-resume']])
    const closedPost = {
      id: 'p_closed1',
      seq: 20,
      at: Date.now() - 60_000,
      updatedAt: Date.now() - 60_000,
      source: 'explicit',
      kind: 'review',
      status: 'open',
      authorPane: 't42',
      authorName: 'closed-claude',
      authorKind: 'claude',
      authorSession: 'sess-closed-1',
      cwd: '/repo/reflex',
      project: 'reflex',
      machine: '',
      title: 'Closed author post',
      body: 'Ready for review after session closed.',
      media: [],
      options: [],
      mentions: ['user'],
      tags: [],
      replies: [],
      userScore: 18000,
      userUrgency: 'urgent',
      userReason: 'directed to you',
    }
    const mockFeed = {ok: true, rev: 5, open: 1, urgent: 1, projects: ['reflex'], posts: [closedPost], all: [closedPost], resolved: []}
    const ctx: any = {
      console,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      Set,
      Map,
      Date,
      Math,
      JSON,
      Promise,
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      clearInterval() {},
      requestAnimationFrame: (cb: () => void) => cb(),
      matchMedia: () => ({matches: false, addEventListener() {}}),
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => storageMap.set(k, String(v)),
        removeItem: (k: string) => storageMap.delete(k),
      },
      location: {protocol: 'http:', host: '127.0.0.1:47823', pathname: '/', search: '', hash: '#feed'},
      history: {state: null, replaceState() {}, pushState() {}, back() {}},
      navigator: {userAgent: 'Mozilla/5.0 (iPhone)', clipboard: {writeText: async () => {}}},
      ReflexTerminal: class {
        open(p: string) {
          openedPanes.push(p)
        }
        close() {}
        refit() {}
        takeSize() {}
        setTheme() {}
        setFontSize() {}
        setScale() {}
        sendText() {}
        sendKey() {}
      },
      fetch: async (url: string, init?: any) => {
        const path = String(url)
        if (init?.method === 'POST') apiPosts.push({path, body: JSON.parse(String(init.body || '{}'))})
        return {
          status: 200,
          ok: true,
          text: async () => '',
          json: async () => {
            if (path.startsWith('/api/feed/open')) return {ok: true, pane: 't95', resumed: true}
            if (path.startsWith('/api/feed/reply')) return {ok: true, delivered: true, resumed: true, pane: 't96'}
            if (path.startsWith('/api/feed')) return mockFeed
            if (path.startsWith('/api/desktops')) return {ok: true, desktops: []}
            if (path.startsWith('/api/config')) return {ok: true, harness: 'claude', choices: ['claude'], machines: []}
            return {ok: true, herdr: true, agents: [], inbox: [], pending: [], receipts: [], feed: {rev: 5, open: 1, urgent: 1}}
          },
        }
      },
      WebSocket: class {
        addEventListener() {}
        close() {}
      },
      document: {
        documentElement: docEl,
        body: bodyEl,
        head: headEl,
        activeElement: null,
        fullscreenElement: null,
        hidden: false,
        getElementById: (id: string) => els.get(id),
        querySelector: (sel: string) => (sel.includes('theme-color') ? metaTheme : null),
        querySelectorAll: () => [],
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener(ev: string, fn: (e: any) => void) {
          ;(docListeners[ev] ??= []).push(fn)
        },
        removeEventListener() {},
      },
      visualViewport: {height: 800, offsetTop: 0, addEventListener() {}},
      innerWidth: 390,
      innerHeight: 844,
      addEventListener() {},
      removeEventListener() {},
      open: () => null,
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
    await new Promise((r) => setTimeout(r, 40))

    // Closed author renders Resume badge and data-feed-open attribute
    expect(currentHtml).toContain('data-feed-open="p_closed1"')
    expect(currentHtml).toContain('reel-open-pip resume')
    expect(currentHtml).toContain('<span class="reel-rlabel">Resume</span>')

    // Clicking Resume calls /api/feed/open and opens the returned resumed pane t95
    const resumeBtn = {
      dataset: {feedOpen: 'p_closed1'},
      closest(sel: string) {
        return sel === '[data-feed-open]' ? resumeBtn : null
      },
    }
    for (const fn of docListeners.click || []) {
      await fn({target: resumeBtn, stopPropagation() {}, preventDefault() {}})
    }
    await new Promise((r) => setTimeout(r, 25))
    expect(apiPosts.some((c) => c.path === '/api/feed/open' && c.body.id === 'p_closed1')).toBe(true)
    expect(openedPanes).toContain('t95')

    // Replying to a closed post shows a Resumed toast with a clickable Open button for the resumed pane
    const replyInp = {value: 'Continue from here', blur() {}}
    const replyForm = {
      dataset: {feedReplyForm: 'p_closed1'},
      querySelector: () => replyInp,
      closest(sel: string) {
        return sel === '[data-feed-reply-form]' ? replyForm : null
      },
    }
    for (const fn of docListeners.submit || []) {
      await fn({target: replyForm, preventDefault() {}})
    }
    await new Promise((r) => setTimeout(r, 25))
    expect(apiPosts.some((c) => c.path === '/api/feed/reply' && c.body.id === 'p_closed1')).toBe(true)
    expect(ctx.window.lastNotification.text).toContain('Resumed session')
    expect(ctx.window.lastNotification.pane).toBe('t96')
  })

  test('web/app.js locks active reel during mobile fullscreen video and blocks background reel playback', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')

    const els = new Map<string, any>()
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      els.set(m[1]!, makeStubEl(m[1]!))
    }
    const docEl = makeStubEl('html', 'html')
    const bodyEl = makeStubEl('body', 'body')
    const headEl = makeStubEl('head', 'head')
    const metaTheme = makeStubEl('meta-theme', 'meta')
    const docListeners: Record<string, Array<(e: any) => void>> = {}
    const winListeners: Record<string, Array<(e: any) => void>> = {}
    const vvListeners: Record<string, Array<(e: any) => void>> = {}
    const storage = new Map<string, string>([['reflex.token', 'tok-fs-123']])

    // Build interactive video/slide/reel/track stubs so bindReelInteractions, setupFeedObserver,
    // updateFeedPlayback, and fullscreen lifecycle events execute end-to-end.
    const makeInteractiveVideo = (reel: any, slide: any, mode: 'std' | 'webkit') => {
      const listeners: Record<string, Array<(e: any) => void>> = {}
      const vid: any = makeStubEl('', 'VIDEO')
      vid.classList.add('feed-video')
      vid.paused = true
      vid.muted = true
      vid.currentTime = 12
      vid.duration = 40
      vid.playCalls = 0
      vid.pauseCalls = 0
      vid.fsRequests = 0
      vid.webkitFsRequests = 0
      vid.webkitDisplayingFullscreen = false
      vid.addEventListener = (ev: string, fn: (e: any) => void) => {
        ;(listeners[ev] ??= []).push(fn)
      }
      vid.dispatch = (ev: string, payload: any = {}) => {
        for (const fn of listeners[ev] || []) fn({target: vid, stopPropagation() {}, preventDefault() {}, ...payload})
      }
      vid.closest = (sel: string) => {
        if (sel === '.reel') return reel
        if (sel === '.feed-slide') return slide
        return null
      }
      vid.play = () => {
        vid.playCalls++
        vid.paused = false
        vid.dispatch('play')
        return Promise.resolve()
      }
      vid.pause = () => {
        vid.pauseCalls++
        vid.paused = true
        vid.dispatch('pause')
      }
      if (mode === 'std') {
        vid.requestFullscreen = () => {
          vid.fsRequests++
          ctx.document.fullscreenElement = vid
          return Promise.resolve()
        }
      } else {
        vid.webkitEnterFullscreen = () => {
          vid.webkitFsRequests++
          // Simulate iOS Safari momentarily pausing while opening AVPlayerViewController
          vid.paused = true
          vid.webkitDisplayingFullscreen = true
        }
      }
      return vid
    }

    const makeInteractiveReel = (
      reelId: string,
      postId: string,
      offsetTop: number,
      mode: 'std' | 'webkit',
      multiSlide: boolean,
    ) => {
      const reel: any = makeStubEl(`reel_${postId}`, 'article')
      reel.classList.add('reel')
      reel.dataset.reelId = reelId
      reel.dataset.postId = postId
      reel.offsetTop = offsetTop

      const slide0: any = makeStubEl('', 'div')
      slide0.classList.add('feed-slide')
      slide0.dataset.slideIdx = '0'
      slide0.dataset.slideKind = 'video'
      slide0.dataset.slideLabel = `${postId}.mp4`
      const vid = makeInteractiveVideo(reel, slide0, mode)
      slide0.querySelector = (sel: string) => (sel.includes('video') ? vid : null)

      const slides: any[] = [slide0]
      if (multiSlide) {
        const slide1: any = makeStubEl('', 'div')
        slide1.classList.add('feed-slide')
        slide1.dataset.slideIdx = '1'
        slide1.dataset.slideKind = 'image'
        slide1.dataset.slideLabel = `${postId}_still.png`
        slide1.querySelector = () => null
        slides.push(slide1)
      }

      const carListeners: Record<string, Array<(e: any) => void>> = {}
      const carousel: any = makeStubEl('', 'div')
      carousel.dataset.feedCarousel = postId
      carousel.clientWidth = 390
      carousel.scrollLeft = 0
      carousel.scrollTo = ({left}: {left: number}) => {
        carousel.scrollLeft = left
      }
      carousel.addEventListener = (ev: string, fn: (e: any) => void) => {
        ;(carListeners[ev] ??= []).push(fn)
      }
      carousel.dispatch = (ev: string) => {
        for (const fn of carListeners[ev] || []) fn({target: carousel})
      }

      const seek: any = makeStubEl('', 'input')
      seek.value = '0'
      const vfill: any = makeStubEl('', 'div')
      const vtime: any = makeStubEl('', 'span')

      reel.querySelector = (sel: string) => {
        if (sel === '[data-feed-carousel]') return carousel
        if (sel === '.reel-seek') return seek
        if (sel === '[data-reel-vfill]') return vfill
        if (sel === '[data-reel-vtime]') return vtime
        if (sel === 'video' || sel === 'video.feed-video') return vid
        return null
      }
      reel.querySelectorAll = (sel: string) => {
        if (sel === '.feed-slide') return slides
        if (sel === 'video.feed-video' || sel === 'video') return [vid]
        return []
      }
      return {reel, vid, slide0, carousel, slides, seek, vfill, vtime}
    }

    const r1 = makeInteractiveReel('p_vid1', 'p_vid1', 0, 'std', true)
    r1.reel.dataset.mediaSig = JSON.stringify([
      ['video', '/repo/a.mp4', 'mini'],
      ['image', '/repo/a.png', 'mini'],
    ])
    const r2 = makeInteractiveReel('p_vid2', 'p_vid2', 844, 'webkit', false)
    r2.reel.dataset.mediaSig = JSON.stringify([['video', '/repo/b.mp4', 'mini']])

    const trackListeners: Record<string, Array<(e: any) => void>> = {}
    const posEl = makeStubEl('feedPos', 'span')
    const feedTopEl = makeStubEl('feedTop', 'div')
    const feedHeaderEl = makeStubEl('feedHeader', 'div')
    const feedStageEl = makeStubEl('feedStage', 'div')
    feedStageEl.querySelector = (sel: string) => (sel === '#feedPos' ? posEl : null)

    const trackEl: any = makeStubEl('feedTrack', 'div')
    trackEl.scrollTop = 0
    trackEl.clientHeight = 844
    trackEl.parentElement = feedStageEl
    trackEl.children = [r1.reel, r2.reel]
    trackEl.insertBefore = () => {}
    trackEl.addEventListener = (ev: string, fn: (e: any) => void) => {
      ;(trackListeners[ev] ??= []).push(fn)
    }
    trackEl.dispatch = (ev: string) => {
      for (const fn of trackListeners[ev] || []) fn({target: trackEl})
    }
    trackEl.querySelectorAll = (sel: string) => {
      if (sel === '.reel') return [r1.reel, r2.reel]
      if (sel.includes('video.feed-video')) return [r1.vid, r2.vid]
      if (sel.includes('video')) return [r1.vid, r2.vid]
      return []
    }
    trackEl.querySelector = (sel: string) => {
      if (sel.includes('p_vid1')) return r1.reel
      if (sel.includes('p_vid2')) return r2.reel
      if (sel === '.reel') return r1.reel
      return null
    }

    const shell = els.get('shell')!
    shell.querySelector = (sel: string) => {
      if (sel === '#feedTrack') return trackEl
      if (sel === '#feedStage') return feedStageEl
      if (sel === '#feedTop') return feedTopEl
      if (sel === '#feedHeader') return feedHeaderEl
      return null
    }
    shell.querySelectorAll = (sel: string) => trackEl.querySelectorAll(sel)

    const ioCallbacks: Array<(entries: any[]) => void> = []
    const fireIo = (entries: any[]) => {
      ioCallbacks[ioCallbacks.length - 1]?.(entries)
    }
    class FakeIntersectionObserver {
      cb: (entries: any[]) => void
      constructor(cb: (entries: any[]) => void) {
        this.cb = cb
        ioCallbacks.push(cb)
      }
      observe() {}
      disconnect() {}
    }

    const feedPosts = [
      {
        id: 'p_vid1',
        createdAt: Date.now() - 2000,
        updatedAt: Date.now() - 1000,
        author: 'agent-1',
        authorName: 'agent-1',
        authorKind: 'claude',
        machine: 'mini',
        kind: 'review',
        title: 'First video reel',
        body: 'Watch this cut',
        urgency: 'normal',
        priority: true,
        status: 'open',
        media: [
          {kind: 'video', path: '/repo/a.mp4', displayPath: 'a.mp4'},
          {kind: 'image', path: '/repo/a.png', displayPath: 'a.png'},
        ],
        replies: [],
      },
      {
        id: 'p_vid2',
        createdAt: Date.now() - 4000,
        updatedAt: Date.now() - 3000,
        author: 'agent-2',
        authorName: 'agent-2',
        authorKind: 'codex',
        machine: 'mini',
        kind: 'review',
        title: 'Second video reel',
        body: 'Next video in feed',
        urgency: 'normal',
        priority: true,
        status: 'open',
        media: [{kind: 'video', path: '/repo/b.mp4', displayPath: 'b.mp4'}],
        replies: [],
      },
    ]

    const ctx: any = {
      console,
      URLSearchParams,
      URL,
      Set,
      Map,
      Promise,
      Date,
      Math,
      JSON,
      Number,
      String,
      Boolean,
      Array,
      Object,
      RegExp,
      Error,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
      performance: {now: () => 0},
      IntersectionObserver: FakeIntersectionObserver,
      location: {
        protocol: 'https:',
        hostname: 'example.ts.net',
        origin: 'https://example.ts.net',
        pathname: '/',
        search: '',
        hash: '#feed',
        href: 'https://example.ts.net/#feed',
      },
      history: {state: null, pushState() {}, replaceState() {}},
      navigator: {platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/134.0 Mobile', clipboard: {}},
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, String(v)),
        removeItem: (k: string) => storage.delete(k),
      },
      matchMedia: () => ({matches: false, media: '', addEventListener() {}, removeEventListener() {}}),
      fetch: async (url: string) => {
        if (String(url).includes('/api/feed')) {
          return {status: 200, ok: true, json: async () => ({ok: true, rev: 1, counts: {forYou: 2, all: 2, resolved: 0}, posts: feedPosts})}
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({ok: true, herdr: true, agents: [], inbox: [], pending: [], receipts: [], desktops: []}),
        }
      },
      WebSocket: class {
        addEventListener() {}
        close() {}
      },
      document: {
        documentElement: docEl,
        body: bodyEl,
        head: headEl,
        activeElement: null,
        fullscreenElement: null,
        hidden: false,
        getElementById(id: string) {
          const found = els.get(id)
          if (!found) throw new Error(`Missing DOM id referenced by app.js: #${id}`)
          return found
        },
        querySelector(sel: string) {
          if (sel.includes('theme-color')) return metaTheme
          return null
        },
        querySelectorAll: () => [],
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener(ev: string, fn: (e: any) => void) {
          ;(docListeners[ev] ??= []).push(fn)
        },
        removeEventListener() {},
      },
      visualViewport: {
        height: 844,
        offsetTop: 0,
        addEventListener(ev: string, fn: (e: any) => void) {
          ;(vvListeners[ev] ??= []).push(fn)
        },
      },
      innerWidth: 390,
      innerHeight: 844,
      addEventListener(ev: string, fn: (e: any) => void) {
        ;(winListeners[ev] ??= []).push(fn)
      },
      removeEventListener() {},
      open: () => null,
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
    await new Promise((r) => setTimeout(r, 40))

    // Initial state: Reel 1 video plays, Reel 2 video is paused
    expect(r1.vid.paused).toBe(false)
    expect(r2.vid.paused).toBe(true)
    expect(r2.vid.playCalls).toBe(0)
    expect(posEl.textContent).toBe('1/2')
    expect(feedStageEl.classList.contains('has-story-bar')).toBe(true)

    // 1. User taps Fullscreen on Reel 1's video (Android Chrome requestFullscreen path)
    const expandBtn = {
      dataset: {reelExpandMedia: 'p_vid1'},
      closest(sel: string) {
        if (sel === '[data-reel-expand-media]') return expandBtn
        if (sel === '.reel') return r1.reel
        return null
      },
    }
    const r1PausesBeforeFs = r1.vid.pauseCalls
    for (const fn of docListeners.click || []) {
      await fn({target: expandBtn, stopPropagation() {}, preventDefault() {}})
    }
    expect(r1.vid.fsRequests).toBe(1)
    expect(trackEl.classList.contains('video-fs')).toBe(true)

    // Fire fullscreenchange + simulate mobile landscape rotation resize & IntersectionObserver jumping to Reel 2
    for (const fn of docListeners.fullscreenchange || []) fn({})
    ctx.visualViewport.height = 390
    for (const fn of vvListeners.resize || []) fn({})
    expect(docEl.style.getPropertyValue('--vvh')).toBe('844px') // viewport CSS not thrashed mid-fullscreen

    trackEl.scrollTop = 844 // browser scroll-snap tried to jump onto Reel 2
    fireIo([{target: r2.reel, isIntersecting: true, intersectionRatio: 1}])

    // CRITICAL: Reel 1 MUST keep playing and Reel 2 MUST NOT start playing in the background!
    expect(r1.vid.paused).toBe(false)
    expect(r1.vid.pauseCalls).toBe(r1PausesBeforeFs)
    expect(r2.vid.paused).toBe(true)
    expect(r2.vid.playCalls).toBe(0)
    expect(posEl.textContent).toBe('1/2')

    // Rogue play on Reel 2 during fullscreen is immediately paused
    r2.vid.play()
    expect(r2.vid.paused).toBe(true)

    // Tapping native fullscreen video controls does not double-toggle pause
    r1.vid.dispatch('click')
    expect(r1.vid.paused).toBe(false)

    // Multi-slide video ending in fullscreen loops in place instead of advancing to slide 2
    r1.vid.currentTime = 40
    r1.vid.dispatch('ended')
    expect(r1.vid.currentTime).toBe(0)
    expect(r1.vid.paused).toBe(false)
    expect(r1.carousel.scrollLeft).toBe(0)

    // Scrubbing inside fullscreen and exiting syncs inline scrubber, timecode, and paused badge immediately
    r1.vid.currentTime = 26
    // 2. Exit fullscreen -> viewport restores, track realigns to Reel 1, and grace window blocks spurious jumps
    ctx.visualViewport.height = 844
    ctx.document.fullscreenElement = null
    for (const fn of docListeners.fullscreenchange || []) fn({})
    expect(trackEl.classList.contains('video-fs')).toBe(false)
    expect(docEl.style.getPropertyValue('--vvh')).toBe('844px')
    expect(trackEl.scrollTop).toBe(0)
    expect(r1.seek.value).toBe('650')
    expect(r1.vfill.style.width).toBe('65%')
    expect(r1.vtime.textContent).toBe('0:26 / 0:40')
    expect(r1.slide0.classList.contains('paused')).toBe(false)

    // Spurious IntersectionObserver event during post-exit rotation animation is ignored
    fireIo([{target: r2.reel, isIntersecting: true, intersectionRatio: 0.9}])
    expect(posEl.textContent).toBe('1/2')
    expect(r1.vid.paused).toBe(false)
    expect(r2.vid.paused).toBe(true)

    // 3. Once the user intentionally touches the track and scrolls to Reel 2, Reel 2 becomes active immediately
    trackEl.dispatch('touchstart')
    trackEl.scrollTop = 844
    fireIo([{target: r2.reel, isIntersecting: true, intersectionRatio: 0.95}])
    expect(posEl.textContent).toBe('2/2')
    expect(feedStageEl.classList.contains('has-story-bar')).toBe(false)
    expect(r1.vid.paused).toBe(true)
    expect(r2.vid.paused).toBe(false)

    // 4. iOS Safari webkitEnterFullscreen / webkitbeginfullscreen / webkitendfullscreen path on Reel 2
    const expandBtn2 = {
      dataset: {reelExpandMedia: 'p_vid2'},
      closest(sel: string) {
        if (sel === '[data-reel-expand-media]') return expandBtn2
        if (sel === '.reel') return r2.reel
        return null
      },
    }
    const r1PlaysBeforeWebkitFs = r1.vid.playCalls
    for (const fn of docListeners.click || []) {
      await fn({target: expandBtn2, stopPropagation() {}, preventDefault() {}})
    }
    expect(r2.vid.webkitFsRequests).toBe(1)
    r2.vid.dispatch('webkitbeginfullscreen')
    // Resumes even though Safari momentarily paused during fullscreen presentation
    expect(r2.vid.paused).toBe(false)
    // Spurious observer jump back to Reel 1 during iOS fullscreen is blocked
    trackEl.scrollTop = 0
    fireIo([{target: r1.reel, isIntersecting: true, intersectionRatio: 1}])
    expect(r1.vid.paused).toBe(true)
    expect(r1.vid.playCalls).toBe(r1PlaysBeforeWebkitFs)
    expect(r2.vid.paused).toBe(false)

    // Exiting iOS fullscreen realigns track to Reel 2
    r2.vid.webkitDisplayingFullscreen = false
    r2.vid.dispatch('webkitendfullscreen')
    expect(trackEl.scrollTop).toBe(844)
    expect(posEl.textContent).toBe('2/2')
  })

  test('feed opens on unseen posts with history below', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')

    expect(css).toMatch(/\.reel-feed\s*\{[^}]*position:\s*relative;/s)

    const feedPayload = {
      ok: true,
      rev: 3,
      open: 1,
      posts: [
        {
          id: 'p_open1',
          createdAt: Date.now() - 1000,
          updatedAt: Date.now() - 1000,
          author: 'a1',
          authorName: 'a1',
          kind: 'decision',
          title: 'Open item',
          body: 'Needs review',
          urgency: 'normal',
          priority: true,
          status: 'open',
          media: [],
          replies: [],
        },
        {
          id: 'p_res1',
          createdAt: Date.now() - 5000,
          updatedAt: Date.now() - 5000,
          author: 'r1',
          authorName: 'r1',
          kind: 'review',
          title: 'Resolved one',
          body: 'Done 1',
          status: 'resolved',
          media: [],
          replies: [],
        },
        {
          id: 'p_res2',
          createdAt: Date.now() - 6000,
          updatedAt: Date.now() - 6000,
          author: 'r2',
          authorName: 'r2',
          kind: 'review',
          title: 'Resolved two',
          body: 'Done 2',
          status: 'resolved',
          media: [],
          replies: [],
        },
        {
          id: 'p_res3',
          createdAt: Date.now() - 7000,
          updatedAt: Date.now() - 7000,
          author: 'r3',
          authorName: 'r3',
          kind: 'review',
          title: 'Resolved three',
          body: 'Done 3',
          status: 'resolved',
          media: [],
          replies: [],
        },
      ],
    }

    const storage = new Map<string, string>([['reflex.token', 'tok-pos-123']])

    const bootInstance = async () => {
      const els = new Map<string, any>()
      for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
        els.set(m[1]!, makeStubEl(m[1]!))
      }
      const docEl = makeStubEl('html', 'html')
      const bodyEl = makeStubEl('body', 'body')
      const headEl = makeStubEl('head', 'head')
      const metaTheme = makeStubEl('meta-theme', 'meta')
      const docListeners: Record<string, Array<(e: any) => void>> = {}
      const ioCallbacks: Array<(entries: any[]) => void> = []
      const fireIo = (entries: any[]) => ioCallbacks[ioCallbacks.length - 1]?.(entries)

      const makeReelStub = (id: string, offsetTop: number) => {
        const r: any = makeStubEl(`reel_${id}`, 'article')
        r.classList.add('reel')
        r.dataset.reelId = id
        r.dataset.postId = id
        r.dataset.mediaSig = '[]'
        r.offsetTop = offsetTop
        r.remove = () => {
          const i = currentReels.indexOf(r)
          if (i >= 0) currentReels.splice(i, 1)
        }
        return r
      }

      const resReels = ['p_open1', 'p_res1', 'p_res2', 'p_res3'].map((id, i) => makeReelStub(id, i * 844))
      const allReelsById = new Map<string, any>(resReels.map((r) => [r.dataset.reelId, r]))
      let currentReels: any[] = []

      const trackListeners: Record<string, Array<(e: any) => void>> = {}
      const posEl = makeStubEl('feedPos', 'span')
      const feedTopEl = makeStubEl('feedTop', 'div')
      const feedHeaderEl = makeStubEl('feedHeader', 'div')
      const feedStageEl = makeStubEl('feedStage', 'div')
      feedStageEl.querySelector = (sel: string) => (sel === '#feedPos' ? posEl : null)

      const trackEl: any = makeStubEl('feedTrack', 'div')
      trackEl.scrollTop = 0
      trackEl.clientHeight = 844
      trackEl.parentElement = feedStageEl
      trackEl.scrollTo = ({top}: {top: number}) => {
        trackEl.scrollTop = top
      }
      trackEl.addEventListener = (ev: string, fn: (e: any) => void) => {
        ;(trackListeners[ev] ??= []).push(fn)
      }
      trackEl.dispatch = (ev: string) => {
        for (const fn of trackListeners[ev] || []) fn({target: trackEl})
      }
      Object.defineProperty(trackEl, 'children', {get: () => currentReels})
      trackEl.insertBefore = (el: any, ref: any) => {
        const existingIdx = currentReels.indexOf(el)
        if (existingIdx >= 0) currentReels.splice(existingIdx, 1)
        const refIdx = ref ? currentReels.indexOf(ref) : -1
        if (refIdx >= 0) currentReels.splice(refIdx, 0, el)
        else currentReels.push(el)
      }
      trackEl.querySelectorAll = (sel: string) => (sel === '.reel' ? [...currentReels] : [])
      trackEl.querySelector = (sel: string) => {
        if (sel === '.reel') return currentReels[0] || null
        for (const [id, r] of allReelsById.entries()) {
          if (sel.includes(id)) return r
        }
        return null
      }

      const shell = els.get('shell')!
      let rawShellHtml = ''
      Object.defineProperty(shell, 'innerHTML', {
        get: () => rawShellHtml,
        set: (v: string) => {
          rawShellHtml = String(v)
          // Sync stubbed reels whenever #feedTrack is freshly mounted from HTML
          const ids = [...rawShellHtml.matchAll(/data-reel-id="([^"]+)"/g)].map((m) => m[1]!)
          currentReels = ids.map((id) => allReelsById.get(id)).filter(Boolean)
          trackEl.scrollTop = 0
        },
        configurable: true,
      })
      shell.querySelector = (sel: string) => {
        if (sel === '#feedTrack') return rawShellHtml.includes('id="feedTrack"') ? trackEl : null
        if (sel === '#feedStage') return rawShellHtml.includes('id="feedStage"') ? feedStageEl : null
        if (sel === '#feedTop') return rawShellHtml.includes('id="feedTop"') ? feedTopEl : null
        if (sel === '#feedHeader') return rawShellHtml.includes('id="feedHeader"') ? feedHeaderEl : null
        return null
      }
      shell.querySelectorAll = (sel: string) => trackEl.querySelectorAll(sel)

      class FakeIntersectionObserver {
        constructor(cb: (entries: any[]) => void) {
          ioCallbacks.push(cb)
        }
        observe() {}
        disconnect() {}
      }

      const ctx: any = {
        console,
        URLSearchParams,
        URL,
        Set,
        Map,
        Promise,
        Date,
        Math,
        JSON,
        Number,
        String,
        Boolean,
        Array,
        Object,
        RegExp,
        Error,
        parseInt,
        encodeURIComponent,
        decodeURIComponent,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
        performance: {now: () => 0},
        IntersectionObserver: FakeIntersectionObserver,
        location: {
          protocol: 'https:',
          hostname: 'example.ts.net',
          origin: 'https://example.ts.net',
          pathname: '/',
          search: '',
          hash: '#feed',
          href: 'https://example.ts.net/#feed',
        },
        history: {state: null, pushState() {}, replaceState() {}},
        navigator: {platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/134.0 Mobile', clipboard: {}},
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => storage.set(k, String(v)),
          removeItem: (k: string) => storage.delete(k),
        },
        matchMedia: () => ({matches: false, media: '', addEventListener() {}, removeEventListener() {}}),
        fetch: async (url: string) => {
          if (String(url).includes('/api/feed')) {
            return {status: 200, ok: true, json: async () => feedPayload}
          }
          return {
            status: 200,
            ok: true,
            json: async () => ({ok: true, herdr: true, agents: [], inbox: [], pending: [], receipts: [], desktops: []}),
          }
        },
        WebSocket: class {
          addEventListener() {}
          close() {}
        },
        document: {
          documentElement: docEl,
          body: bodyEl,
          head: headEl,
          activeElement: null,
          fullscreenElement: null,
          hidden: false,
          getElementById(id: string) {
            const found = els.get(id)
            if (!found) throw new Error(`Missing DOM id referenced by app.js: #${id}`)
            return found
          },
          querySelector(sel: string) {
            if (sel.includes('theme-color')) return metaTheme
            return null
          },
          querySelectorAll: () => [],
          createElement(tag: string) {
            const el: any = makeStubEl('', tag)
            Object.defineProperty(el, 'firstElementChild', {
              get() {
                const m = String(el.innerHTML || '').match(/data-reel-id="([^"]+)"/)
                return (m && allReelsById.get(m[1]!)) || makeStubEl('', 'div')
              },
            })
            return el
          },
          addEventListener(ev: string, fn: (e: any) => void) {
            ;(docListeners[ev] ??= []).push(fn)
          },
          removeEventListener() {},
        },
        visualViewport: {height: 844, offsetTop: 0, addEventListener() {}},
        innerWidth: 360,
        innerHeight: 844,
        addEventListener() {},
        removeEventListener() {},
        open: () => null,
      }
      ctx.window = ctx
      ctx.self = ctx
      ctx.globalThis = ctx

      vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
      await new Promise((r) => setTimeout(r, 40))
      return {shell, trackEl, posEl, feedHeaderEl, docListeners, fireIo, resReels}
    }

    const app1 = await bootInstance()

    expect(app1.feedHeaderEl.innerHTML || app1.shell.innerHTML).not.toContain('data-feed-subtab')
    expect(app1.trackEl.scrollTop).toBe(0)
    expect(app1.posEl.textContent).toBe('1/4')
    const clickTarget = (sel: string, dataset: Record<string, string>) => {
      const el: any = {dataset, closest: (q: string) => (q === sel ? el : null)}
      return el
    }
    const click = async (docListeners: any, target: any) => {
      for (const fn of docListeners.click || []) {
        await fn({target, stopPropagation() {}, preventDefault() {}})
      }
    }

    app1.trackEl.dispatch('touchstart')
    app1.trackEl.scrollTop = 844
    app1.fireIo([{target: app1.resReels[1], isIntersecting: true, intersectionRatio: 0.95}])
    expect(app1.posEl.textContent).toBe('2/4')
    await click(app1.docListeners, clickTarget('[data-feed-back]', {feedBack: ''}))
    await click(app1.docListeners, clickTarget('[data-tab]', {tab: 'feed'}))
    await new Promise((r) => setTimeout(r, 40))
    expect(app1.trackEl.scrollTop).toBe(0)
    expect(app1.posEl.textContent).toBe('1/4')
    const app2 = await bootInstance()
    expect(app2.trackEl.scrollTop).toBe(0)
    expect(app2.posEl.textContent).toBe('1/4')
  })

  test('web/app.js hides Code Keys by default when entering a session on mobile and handles Back navigation cleanly', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')

    const els = new Map<string, any>()
    const elListeners = new Map<string, Record<string, Array<(e: any) => void>>>()
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      const stub = makeStubEl(m[1]!)
      const map: Record<string, Array<(e: any) => void>> = {}
      elListeners.set(m[1]!, map)
      stub.addEventListener = (ev: string, fn: (e: any) => void) => {
        ;(map[ev] ??= []).push(fn)
      }
      els.set(m[1]!, stub)
    }
    const docEl = makeStubEl('html', 'html')
    const bodyEl = makeStubEl('body', 'body')
    const headEl = makeStubEl('head', 'head')
    const metaTheme = makeStubEl('meta-theme', 'meta')
    const storage = new Map<string, string>([['reflex.token', 'tok-smoke-123']])
    const docListeners: Record<string, Array<(e: any) => void>> = {}
    const winListeners: Record<string, Array<(e: any) => void>> = {}
    let kbdCreateCalls = 0
    let lastDynamicSetting: any = null
    let lastKbdOpts: any = null

    // Simulated browser session history stack supporting sync or deferred popstate
    const histStack: any[] = [null]
    let histIdx = 0
    let deferPopstate = false
    const deferredPops: Array<() => void> = []
    const firePopstate = () => {
      const st = histStack[histIdx] ?? null
      for (const fn of winListeners.popstate || []) fn({state: st})
    }
    const simHistory = {
      get state() {
        return histStack[histIdx] ?? null
      },
      pushState(state: any) {
        histStack.splice(histIdx + 1)
        histStack.push(state)
        histIdx = histStack.length - 1
      },
      replaceState(state: any) {
        histStack[histIdx] = state
      },
      go(delta: number) {
        const next = Math.max(0, Math.min(histStack.length - 1, histIdx + delta))
        if (next === histIdx) return
        const run = () => {
          histIdx = next
          firePopstate()
        }
        if (deferPopstate) deferredPops.push(run)
        else run()
      },
      back() {
        simHistory.go(-1)
      },
    }

    const ctx: any = {
      console,
      URLSearchParams,
      URL,
      Set,
      Map,
      Promise,
      Date,
      Math,
      JSON,
      Number,
      String,
      Boolean,
      Array,
      Object,
      RegExp,
      Error,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout() {
        return 1
      },
      clearTimeout() {},
      setInterval() {
        return 1
      },
      clearInterval() {},
      requestAnimationFrame() {
        return 1
      },
      performance: {now: () => 0},
      location: {
        protocol: 'https:',
        hostname: 'toms-macbook-air-1.taild0936.ts.net',
        origin: 'https://toms-macbook-air-1.taild0936.ts.net',
        pathname: '/',
        search: '',
        hash: '',
        href: 'https://toms-macbook-air-1.taild0936.ts.net/',
      },
      history: simHistory,
      navigator: {platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone)', clipboard: {}},
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, String(v))
        },
        removeItem: (k: string) => {
          storage.delete(k)
        },
      },
      matchMedia: () => ({
        matches: false,
        media: '',
        addEventListener() {},
        removeEventListener() {},
      }),
      fetch: async () => ({
        status: 200,
        ok: true,
        json: async () => ({
          ok: true,
          herdr: true,
          agents: [{pane: 't1', kind: 'claude', profile: 'tom', title: 'Fix bug', cwd: '/repo/reflex', status: 'working'}],
          inbox: [],
          pending: [],
          receipts: [],
          desktops: [],
        }),
      }),
      WebSocket: class {
        addEventListener() {}
        close() {}
      },
      ReflexTerminal: class {
        open() {}
        close() {}
        refit() {}
        setTheme() {}
        setFontSize() {}
        setScaleObserver() {}
        setOptimisticEcho() {}
        sendInput() {}
        scrollToBottom() {}
        takeSize() {}
        releaseSize() {}
        copyVisibleText() {
          return ''
        }
      },
      ReflexKeyboard: {
        create(_host: any, opts: any) {
          kbdCreateCalls++
          lastKbdOpts = opts
          lastDynamicSetting = opts.getDynamicZones()
          return {setScale() {}, resetModifiers() {}, destroy() {}}
        },
      },
      document: {
        documentElement: docEl,
        body: bodyEl,
        head: headEl,
        activeElement: null,
        fullscreenElement: null,
        hidden: false,
        getElementById(id: string) {
          const found = els.get(id)
          if (!found) throw new Error(`Missing DOM id referenced by app.js: #${id}`)
          return found
        },
        querySelector(sel: string) {
          if (sel.includes('theme-color')) return metaTheme
          return null
        },
        querySelectorAll: () => [],
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener(type: string, fn: (e: any) => void) {
          ;(docListeners[type] ||= []).push(fn)
        },
        removeEventListener() {},
      },
      visualViewport: {height: 844, offsetTop: 0, addEventListener() {}},
      innerWidth: 390,
      innerHeight: 844,
      addEventListener(type: string, fn: (e: any) => void) {
        ;(winListeners[type] ||= []).push(fn)
      },
      removeEventListener() {},
      open() {
        return null
      },
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
    await new Promise((r) => setTimeout(r, 30))
    expect(docEl.dataset.posture).toBe('handheld')

    const openAgentSession = () => {
      const openBtn = {dataset: {open: 't1'}, hasAttribute: () => false}
      const fakeTarget = {
        closest(sel: string) {
          return sel.includes('[data-open]') ? openBtn : null
        },
      }
      for (const fn of docListeners.click || []) fn({target: fakeTarget})
    }

    // 1. Entering a session keeps Code Keys hidden by default and pushes depth=1
    openAgentSession()
    expect(els.get('session')!.classList.contains('on')).toBe(true)
    expect(els.get('sdock')!.hidden).toBe(true)
    expect(els.get('sKbdBtn')!.getAttribute('aria-pressed')).toBe('false')
    expect(els.get('sKbdBtn')!.getAttribute('aria-label')).toBe('Show Code Keys')
    expect(els.get('sKbdToggle')!.textContent).toBe('Show Code Keys')
    expect(kbdCreateCalls).toBe(0)
    expect(histIdx).toBe(1)

    // 2. Tapping the top-bar keyboard icon opens Code Keys with dynamic tap zones enabled (depth=2)
    els.get('sKbdBtn')!.onclick()
    expect(els.get('sdock')!.hidden).toBe(false)
    expect(els.get('sKbdBtn')!.getAttribute('aria-pressed')).toBe('true')
    expect(els.get('sKbdBtn')!.getAttribute('aria-label')).toBe('Hide Code Keys')
    expect(els.get('sKbdToggle')!.textContent).toBe('Hide Code Keys')
    expect(kbdCreateCalls).toBe(1)
    expect(lastDynamicSetting).toBe(true)
    expect(histIdx).toBe(2)

    // 3. Opening keyboard settings sheet pushes depth=3; Back closes sheet first, keeping Code Keys open
    lastKbdOpts.onSettings()
    expect(els.get('kbdSheet')!.hidden).toBe(false)
    expect(histIdx).toBe(3)
    simHistory.back()
    expect(els.get('kbdSheet')!.hidden).toBe(true)
    expect(els.get('sdock')!.hidden).toBe(false)
    expect(els.get('session')!.classList.contains('on')).toBe(true)
    expect(histIdx).toBe(2)

    // 4. Back while Code Keys is open hides Code Keys WITHOUT closing the session or exiting the app
    simHistory.back()
    expect(els.get('sdock')!.hidden).toBe(true)
    expect(els.get('sKbdBtn')!.getAttribute('aria-pressed')).toBe('false')
    expect(els.get('session')!.classList.contains('on')).toBe(true)
    expect(histIdx).toBe(1)

    // 5. Next Back closes the session and returns to Agents (still inside the app)
    simHistory.back()
    expect(els.get('session')!.classList.contains('on')).toBe(false)
    expect(histIdx).toBe(0)

    // 6. Manual hide via #sKbdBtn pops depth 2 -> 1 cleanly so subsequent Back leaves session immediately
    openAgentSession()
    els.get('sKbdBtn')!.onclick()
    expect(histIdx).toBe(2)
    els.get('sKbdBtn')!.onclick()
    expect(els.get('sdock')!.hidden).toBe(true)
    expect(histIdx).toBe(1)
    simHistory.back()
    expect(els.get('session')!.classList.contains('on')).toBe(false)
    expect(histIdx).toBe(0)

    // 7. Rapid toggle while programmatic history.back() popstate is deferred still converges to depth=2
    openAgentSession()
    els.get('sKbdBtn')!.onclick()
    expect(histIdx).toBe(2)
    deferPopstate = true
    els.get('sKbdBtn')!.onclick() // hides OSK, queues history.go(-1)
    els.get('sKbdBtn')!.onclick() // immediately re-opens OSK before popstate arrives
    deferPopstate = false
    while (deferredPops.length) deferredPops.shift()!()
    expect(els.get('sdock')!.hidden).toBe(false)
    expect(histIdx).toBe(2)
    // System Back now hides Code Keys cleanly
    simHistory.back()
    expect(els.get('sdock')!.hidden).toBe(true)
    expect(els.get('session')!.classList.contains('on')).toBe(true)
    expect(histIdx).toBe(1)
  })

  test('web/voxl-overlay.js boots cleanly in both top-level and iframe modes', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const code = readFileSync(join(webDir, 'voxl-overlay.js'), 'utf8')

    for (const [inIframe, isTouch] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const headEl = makeStubEl('head', 'head')
      const bodyEl = makeStubEl('body', 'body')
      const toolsEl = makeStubEl('tools', 'div')
      const tpBtn = makeStubEl('tp-btn', 'button')
      const micBtn = makeStubEl('mic-btn', 'button')
      const kbBtn = makeStubEl('kb-btn', 'button')
      const kbdEl = makeStubEl('kbd', 'textarea')
      const curEl = makeStubEl('cursor', 'div')
      const surfaceEl = makeStubEl('surface', 'canvas')
      const byId: Record<string, any> = {
        tools: toolsEl,
        'tp-btn': tpBtn,
        'mic-btn': micBtn,
        'kb-btn': kbBtn,
        kbd: kbdEl,
        cursor: curEl,
        surface: surfaceEl,
      }
      const ctx: any = {
        console,
        Set,
        WeakSet,
        Map,
        Array,
        Object,
        Boolean,
        String,
        Number,
        Math,
        Uint16Array,
        KeyboardEvent: class FakeKeyboardEvent {
          type: string
          key: string
          code: string
          location: number
          repeat: boolean
          metaKey: boolean
          ctrlKey: boolean
          altKey: boolean
          shiftKey: boolean
          constructor(type: string, init: any = {}) {
            this.type = type
            this.key = init.key ?? ''
            this.code = init.code ?? ''
            this.location = init.location ?? 0
            this.repeat = Boolean(init.repeat)
            this.metaKey = Boolean(init.metaKey)
            this.ctrlKey = Boolean(init.ctrlKey)
            this.altKey = Boolean(init.altKey)
            this.shiftKey = Boolean(init.shiftKey)
          }
        },
        performance: {now: () => 0},
        setTimeout() {
          return 1
        },
        clearTimeout() {},
        setInterval() {
          return 1
        },
        clearInterval() {},
        location: {origin: 'https://toms-mac-mini.taild0936.ts.net', href: 'https://toms-mac-mini.taild0936.ts.net/desktop/this-mac/'},
        navigator: {platform: isTouch ? 'Linux armv8l' : 'MacIntel', userAgent: isTouch ? 'Mozilla/5.0 (Android)' : 'Mozilla/5.0 (Macintosh)'},
        localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
        matchMedia: (q: string) => ({
          matches: isTouch ? q.includes('pointer: coarse') : q.includes('pointer: fine'),
          addEventListener() {},
        }),
        document: {
          head: headEl,
          body: bodyEl,
          documentElement: makeStubEl('html', 'html'),
          fullscreenElement: null,
          activeElement: null,
          getElementById: (id: string) => byId[id] ?? null,
          createElement: (tag: string) => makeStubEl('', tag),
          addEventListener() {},
        },
        innerWidth: isTouch ? 412 : 1280,
        innerHeight: isTouch ? 915 : 800,
        addEventListener() {},
        parent: {postMessage() {}},
      }
      ctx.window = ctx
      ctx.top = inIframe ? {} : ctx

      vm.runInNewContext(code, ctx, {filename: 'web/voxl-overlay.js'})
      expect(ctx.__reflexVoxlOverlay).toBe(true)
      if (isTouch) expect(kbdEl.getAttribute('inputmode')).toBe('none')
    }
  })

  test('web/styles.css hides both native and xterm 6.0 DOM scrollbars in terminal preview', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')
    expect(css).toContain('.term-stage .xterm .xterm-viewport')
    expect(css).toContain('scrollbar-width: none')
    expect(css).toContain('.term-stage .xterm .xterm-scrollable-element > .scrollbar')
  })

  test('web settings sign-out button progressively discloses icon on narrow rows and keeps text on wide rows', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')
    // The rendered sign-out button is checked by frontend/tests.
    expect(css).toContain('.pref-row .btn {\n  flex: none;\n  white-space: nowrap;\n}')
    expect(css).toContain('.pref-row.signout-row {\n  container-type: inline-size;\n  container-name: signout-row;\n}')
    expect(css).toContain('@container signout-row (max-width: 480px)')
    expect(css).toContain('.btn.sm.signout-btn')
  })

  test('parseInstaboxTarget and buildRemoteSshSpec handle Instabox and standard SSH hosts', async () => {
    const {parseInstaboxTarget, buildRemoteSshSpec} = await import('../src/voxl.ts')
    expect(parseInstaboxTarget('instabox ssh m_agrac2hkauycu4xtofe3mmcjqm --')).toBe('m_agrac2hkauycu4xtofe3mmcjqm')
    expect(parseInstaboxTarget('instabox ssh workbench')).toBe('workbench')
    expect(parseInstaboxTarget('mini')).toBeNull()
    expect(parseInstaboxTarget('boat ssh m_abc --')).toBeNull()

    const std = buildRemoteSshSpec('/tmp', 'mini', ['-o', 'BatchMode=yes'], 'echo hi')
    expect(std).toEqual({bin: '/usr/bin/ssh', args: ['-o', 'BatchMode=yes', 'mini', '--', 'echo hi']})

    const fakeBin = join(makeTempDir('instabox-bin-'), 'instabox')
    writeFileSync(fakeBin, '#!/bin/sh\n')
    const prev = process.env.REFLEX_INSTABOX
    process.env.REFLEX_INSTABOX = fakeBin
    try {
      const ib = buildRemoteSshSpec('/tmp', 'instabox ssh m_abc123 --', ['-T', '-L', '127.0.0.1:1:127.0.0.1:2'], 'sh -c ok')
      expect(ib).toEqual({
        bin: fakeBin,
        args: ['ssh', 'm_abc123', '--no-paste', '--', '-T', '-L', '127.0.0.1:1:127.0.0.1:2', 'sh -c ok'],
      })
    } finally {
      if (prev === undefined) delete process.env.REFLEX_INSTABOX
      else process.env.REFLEX_INSTABOX = prev
    }
  })

  test('voxl-overlay.js forwards external Bluetooth keyboard events from document.body to #surface and suppresses modifier repeats', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const code = readFileSync(join(webDir, 'voxl-overlay.js'), 'utf8')

    const headEl = makeStubEl('head', 'head')
    const bodyEl = makeStubEl('body', 'body')
    const toolsEl = makeStubEl('tools', 'div')
    const kbdEl = makeStubEl('kbd', 'textarea')
    const surfaceEl = makeStubEl('surface', 'canvas')
    const dispatched: any[] = []
    surfaceEl.dispatchEvent = (ev: any) => {
      dispatched.push(ev)
      return true
    }
    const winListeners: Record<string, Array<(e: any) => void>> = {}
    const byId: Record<string, any> = {
      tools: toolsEl,
      'tp-btn': makeStubEl('tp-btn', 'button'),
      'mic-btn': makeStubEl('mic-btn', 'button'),
      'kb-btn': makeStubEl('kb-btn', 'button'),
      kbd: kbdEl,
      cursor: makeStubEl('cursor', 'div'),
      surface: surfaceEl,
    }
    const ctx: any = {
      console,
      Set,
      WeakSet,
      Map,
      Array,
      Object,
      Boolean,
      String,
      Number,
      Math,
      Uint16Array,
      KeyboardEvent: class FakeKeyboardEvent {
        type: string
        key: string
        code: string
        location: number
        repeat: boolean
        metaKey: boolean
        ctrlKey: boolean
        altKey: boolean
        shiftKey: boolean
        constructor(type: string, init: any = {}) {
          this.type = type
          this.key = init.key ?? ''
          this.code = init.code ?? ''
          this.location = init.location ?? 0
          this.repeat = Boolean(init.repeat)
          this.metaKey = Boolean(init.metaKey)
          this.ctrlKey = Boolean(init.ctrlKey)
          this.altKey = Boolean(init.altKey)
          this.shiftKey = Boolean(init.shiftKey)
        }
      },
      performance: {now: () => 100},
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      location: {origin: 'https://toms-mac-mini.taild0936.ts.net', href: 'https://toms-mac-mini.taild0936.ts.net/desktop/this-mac/'},
      navigator: {platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Android)'},
      localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
      matchMedia: (q: string) => ({matches: q.includes('pointer: coarse'), addEventListener() {}}),
      document: {
        head: headEl,
        body: bodyEl,
        documentElement: makeStubEl('html', 'html'),
        fullscreenElement: null,
        activeElement: null,
        getElementById: (id: string) => byId[id] ?? null,
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener() {},
      },
      innerWidth: 412,
      innerHeight: 915,
      addEventListener(type: string, fn: (e: any) => void) {
        ;(winListeners[type] ||= []).push(fn)
      },
      parent: {postMessage() {}},
    }
    ctx.window = ctx
    ctx.top = ctx

    vm.runInNewContext(code, ctx, {filename: 'web/voxl-overlay.js'})

    // External Bluetooth MetaLeft keydown on document.body (kbd blurred) forwards to #surface
    let prevented = false
    let stopped = false
    for (const fn of winListeners.keydown ?? []) {
      fn({
        type: 'keydown',
        target: bodyEl,
        key: 'Meta',
        code: 'MetaLeft',
        location: 1,
        repeat: false,
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault: () => {
          prevented = true
        },
        stopImmediatePropagation: () => {
          stopped = true
        },
      })
    }
    expect(prevented).toBe(true)
    expect(stopped).toBe(true)
    expect(dispatched.length).toBe(1)
    expect(dispatched[0].code).toBe('MetaLeft')

    // Held MetaLeft repeat is suppressed cleanly (no duplicate down burst for Homerow hold)
    for (const fn of winListeners.keydown ?? []) {
      fn({
        type: 'keydown',
        target: bodyEl,
        key: 'Meta',
        code: 'MetaLeft',
        location: 1,
        repeat: true,
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault() {},
        stopImmediatePropagation() {},
      })
    }
    expect(dispatched.length).toBe(1)

    // Physical keyup forwards cleanly to #surface
    for (const fn of winListeners.keyup ?? []) {
      fn({
        type: 'keyup',
        target: bodyEl,
        key: 'Meta',
        code: 'MetaLeft',
        location: 1,
        repeat: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault() {},
        stopImmediatePropagation() {},
      })
    }
    expect(dispatched.length).toBe(2)
    expect(dispatched[1].type).toBe('keyup')
    expect(dispatched[1].code).toBe('MetaLeft')
  })

  test('CameraRelay forwards frames from source to sink, drops deltas under backpressure, and sends stop on close', async () => {
    const {CameraRelay, CAM_FRAME_H264_KEY, CAM_FRAME_H264_DELTA, CAM_FRAME_JPEG} = await import('../src/cam-relay.ts')
    const relay = new CameraRelay()

    const sinkTexts: string[] = []
    const sinkBins: Uint8Array[] = []
    let sinkBuffered = 0
    const fakeSink: any = {
      sendText: (t: string) => sinkTexts.push(t),
      sendBinary: (b: Uint8Array) => sinkBins.push(new Uint8Array(b)),
      getBufferedAmount: () => sinkBuffered,
      close() {},
    }

    const srcTexts: string[] = []
    let srcClosed = false
    const fakeSource: any = {
      sendText: (t: string) => srcTexts.push(t),
      sendBinary() {},
      getBufferedAmount: () => 0,
      close: () => {
        srcClosed = true
      },
    }

    relay.attach(fakeSink, 'sink')
    relay.onMessage(fakeSink, 'sink', JSON.stringify({type: 'status', ready: true}))
    expect(relay.status()).toEqual({sinkConnected: true, ready: true, active: false})

    relay.attach(fakeSource, 'source')
    expect(relay.status()).toEqual({sinkConnected: true, ready: true, active: true})
    expect(srcTexts.some((t) => t.includes('"ready":true'))).toBe(true)

    relay.onMessage(fakeSource, 'source', JSON.stringify({type: 'start', codec: 'h264', width: 1280, height: 720, fps: 30}))
    expect(sinkTexts[0]).toContain('"start"')

    // Keyframe + delta pass normally
    const keyPkt = new Uint8Array([CAM_FRAME_H264_KEY, 0, 0, 0, 1, 0, 0, 0, 1, 0x67])
    const deltaPkt = new Uint8Array([CAM_FRAME_H264_DELTA, 0, 0, 0, 2, 0, 0, 0, 1, 0x41])
    const jpegPkt = new Uint8Array([CAM_FRAME_JPEG, 0, 0, 0, 3, 0xff, 0xd8, 0xff])
    relay.onMessage(fakeSource, 'source', keyPkt)
    relay.onMessage(fakeSource, 'source', deltaPkt)
    expect(sinkBins.length).toBe(2)

    // Under backpressure (>512KB), delta is dropped while keyframe and JPEG still deliver
    sinkBuffered = 1024 * 1024
    relay.onMessage(fakeSource, 'source', deltaPkt)
    expect(sinkBins.length).toBe(2)
    relay.onMessage(fakeSource, 'source', jpegPkt)
    expect(sinkBins.length).toBe(3)

    // New source supersedes old source cleanly
    const fakeSource2: any = {sendText() {}, sendBinary() {}, getBufferedAmount: () => 0, close() {}}
    relay.attach(fakeSource2, 'source')
    expect(srcClosed).toBe(true)
    expect(sinkTexts[sinkTexts.length - 1]).toBe('{"type":"stop"}')

    relay.detach(fakeSource2, 'source')
    expect(relay.status().active).toBe(false)
    relay.detach(fakeSink, 'sink')
    expect(relay.status()).toEqual({sinkConnected: false, ready: false, active: false})
  })

  test('live /ws/cam sink and /desktop/this-mac/cam source relay with auth', async () => {
    if (!(await canLoopback())) {
      console.log('skipping loopback camera relay test inside restricted sandbox')
      return
    }
    const dataDir = makeTempDir('reflex-cam-data-')
    const webDir = makeTempDir('reflex-cam-web-')
    const token = 'reflex-cam-token-123456'
    const d = new Daemon(makeCfg(dataDir, webDir, token))
    activeDaemons.push(d)
    const server = d.startServer(0, '127.0.0.1')
    activeServers.push(server)
    const base = `http://127.0.0.1:${server.port}`

    // Unauthenticated rejected
    const unauth = await fetch(`${base}/ws/cam?role=source`)
    expect(unauth.status).toBe(401)

    // Connect sink (simulating Reflex.app)
    const sinkReceived: Array<string | Uint8Array> = []
    const sinkWs = new WebSocket(`ws://127.0.0.1:${server.port}/ws/cam?role=sink`, {
      headers: {authorization: `Bearer ${token}`},
    })
    sinkWs.binaryType = 'arraybuffer'
    await new Promise<void>((resolve, reject) => {
      sinkWs.addEventListener('open', () => resolve(), {once: true})
      sinkWs.addEventListener('error', (e) => reject(e), {once: true})
    })
    sinkWs.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') sinkReceived.push(ev.data)
      else sinkReceived.push(new Uint8Array(ev.data as ArrayBuffer))
    })
    sinkWs.send(JSON.stringify({type: 'status', ready: true}))
    await new Promise((r) => setTimeout(r, 40))

    // Connect source via /desktop/this-mac/cam (simulating phone/browser overlay)
    const srcStatus: string[] = []
    const srcWs = new WebSocket(`ws://127.0.0.1:${server.port}/desktop/this-mac/cam`, {
      headers: {authorization: `Bearer ${token}`},
    })
    await new Promise<void>((resolve, reject) => {
      srcWs.addEventListener('open', () => resolve(), {once: true})
      srcWs.addEventListener('error', (e) => reject(e), {once: true})
    })
    srcWs.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') srcStatus.push(ev.data)
    })

    srcWs.send(JSON.stringify({type: 'start', codec: 'jpeg', width: 960, height: 540, fps: 20}))
    const pkt = new Uint8Array([3, 0, 0, 0, 42, 0xff, 0xd8, 0xff, 0xd9])
    srcWs.send(pkt)
    await new Promise((r) => setTimeout(r, 60))

    expect(srcStatus.some((s) => s.includes('"ready":true'))).toBe(true)
    expect(sinkReceived.some((m) => typeof m === 'string' && m.includes('"start"'))).toBe(true)
    const bin = sinkReceived.find((m) => m instanceof Uint8Array) as Uint8Array | undefined
    expect(bin).toBeDefined()
    expect(Array.from(bin!)).toEqual(Array.from(pkt))

    srcWs.close()
    await new Promise((r) => setTimeout(r, 60))
    expect(sinkReceived.some((m) => m === '{"type":"stop"}')).toBe(true)
    sinkWs.close()
  })

  test('web/styles.css and web/app.js support smooth mobile filter scroll with edge fade/blur and no snap-back', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')
    const js = readFileSync(join(webDir, 'app.js'), 'utf8')
    expect(css).toContain('.filters-wrap')
    expect(css).toContain(':is(.filters-wrap, .agent-line).fade-left::before')
    expect(css).toContain(':is(.filters-wrap, .agent-line).fade-right::after')
    expect(css).toContain('touch-action: pan-x pan-y;')
    expect(css).toContain('backdrop-filter: blur(2.5px);')
    expect(js).toContain('function showAgents(')
    expect(js).toContain('function syncScrollFades(')
    expect(js).toContain('filtersScrollLeft')
    expect(js).toContain('filtersTouching')
  })

  test('web/voxl-overlay.js prefers hardware webcams over OBS Virtual Camera and Reflex Camera and exposes a camera selector', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const overlay = readFileSync(join(webDir, 'voxl-overlay.js'), 'utf8')
    expect(overlay).toContain('pickPreferredCamera')
    expect(overlay).toContain("camSelect.dataset.rx = 'cam-select'")
    expect(overlay).toContain('obs\\s*virtual')
    expect(overlay).toContain('facetime')
    // Execute the exact ranking helper in a sandboxed VM to verify FaceTime HD beats OBS & Reflex Camera
    const match = overlay.match(/const VIRTUAL_CAM_RE =[\s\S]*?function pickPreferredCamera[\s\S]*?\n  \}/)
    expect(match).not.toBeNull()
    const pick = vm.runInNewContext(`(() => { ${match![0]}; return pickPreferredCamera })()`)
    const macDevs = [
      {deviceId: 'obs', label: 'OBS Virtual Camera', kind: 'videoinput'},
      {deviceId: 'rx', label: 'Reflex Camera', kind: 'videoinput'},
      {deviceId: 'ft', label: 'FaceTime HD Camera', kind: 'videoinput'},
      {deviceId: 'camo', label: 'Camo Camera', kind: 'videoinput'},
    ]
    expect(pick(macDevs, '')?.deviceId).toBe('ft')
    // Explicit user preference is honored unless it is Reflex Camera itself
    expect(pick(macDevs, 'camo')?.deviceId).toBe('camo')
    expect(pick(macDevs, 'rx')?.deviceId).toBe('ft')
  })

  test('web/voxl-overlay.js embeds controls in #tools with zero floating overlay and preserves Android typing + Mac keyboard mode', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const code = readFileSync(join(webDir, 'voxl-overlay.js'), 'utf8')
    expect(code).not.toContain("id = 'rx-pill'")
    expect(code).not.toContain("id = 'rx-bar'")
    expect(code).toContain('body.reflex-fs-clean:not(.reflex-ui-open) #tools')
    expect(code).toContain("document.getElementById('pointer')")

    // Simulate Android Desktop Mode: Android UA + fine mouse pointer + wide external display (1920x1080)
    const headEl = makeStubEl('head', 'head')
    const bodyEl = makeStubEl('body', 'body')
    const toolsEl = makeStubEl('tools', 'div')
    const toolsChildren: any[] = []
    const createdById: Record<string, any> = {}
    const trackAppend = (parent: any, list?: any[]) => {
      const orig = parent.appendChild
      parent.appendChild = (child: any) => {
        if (child?.id) createdById[child.id] = child
        if (list) list.push(child)
        return orig(child)
      }
    }
    trackAppend(bodyEl)
    trackAppend(toolsEl, toolsChildren)
    const tpBtn = makeStubEl('tp-btn', 'button')
    const micBtn = makeStubEl('mic-btn', 'button')
    const kbBtn = makeStubEl('kb-btn', 'button')
    const kbListeners: Record<string, Array<(e: any) => void>> = {}
    kbBtn.addEventListener = (type: string, fn: (e: any) => void) => {
      ;(kbListeners[type] ||= []).push(fn)
    }
    const kbdEl = makeStubEl('kbd', 'textarea')
    let nativeFocusCalls = 0
    kbdEl.focus = () => {
      nativeFocusCalls++
    }
    const surfaceEl = makeStubEl('surface', 'div')
    let surfaceFocusCalls = 0
    surfaceEl.focus = () => {
      surfaceFocusCalls++
    }
    const surfaceDispatched: any[] = []
    surfaceEl.dispatchEvent = (ev: any) => {
      surfaceDispatched.push(ev)
      return true
    }
    const pointerEl = makeStubEl('pointer', 'div')
    const byId: Record<string, any> = {
      tools: toolsEl,
      'tp-btn': tpBtn,
      'mic-btn': micBtn,
      'kb-btn': kbBtn,
      kbd: kbdEl,
      surface: surfaceEl,
      pointer: pointerEl,
    }
    const winListeners: Record<string, Array<(e: any) => void>> = {}
    const ctx: any = {
      console,
      Map,
      Set,
      WeakSet,
      Promise,
      URL,
      Uint8Array,
      Uint16Array,
      Math,
      JSON,
      Date,
      performance: {now: () => 1000},
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      KeyboardEvent: class {
        type: string
        constructor(type: string, opts: any) {
          this.type = type
          Object.assign(this, opts)
        }
      },
      navigator: {
        platform: 'Linux armv81',
        userAgent: 'Mozilla/5.0 (Linux; Android 15; Honor Magic) AppleWebKit/537.36 Chrome/135.0.0.0 Mobile Safari/537.36',
        maxTouchPoints: 5,
      },
      location: {origin: 'https://mac.tail.ts.net', href: 'https://mac.tail.ts.net/desktop/mini/', protocol: 'https:'},
      localStorage: {getItem: () => null, setItem() {}},
      matchMedia: (q: string) => ({
        matches: q.includes('pointer: fine') || q.includes('hover: hover'),
        addEventListener() {},
      }),
      innerWidth: 1920,
      innerHeight: 1080,
      document: {
        head: headEl,
        body: bodyEl,
        documentElement: makeStubEl('html', 'html'),
        activeElement: null,
        fullscreenElement: null,
        createElement: (tag: string) => {
          const el = makeStubEl('', tag)
          const origListeners: Record<string, Array<(e: any) => void>> = {}
          el._listeners = origListeners
          el.addEventListener = (type: string, fn: (e: any) => void) => {
            ;(origListeners[type] ||= []).push(fn)
          }
          return el
        },
        getElementById: (id: string) => byId[id] ?? createdById[id] ?? null,
        addEventListener() {},
      },
      addEventListener(type: string, fn: (e: any) => void) {
        ;(winListeners[type] ||= []).push(fn)
      },
      removeEventListener() {},
    }
    ctx.window = ctx
    ctx.top = ctx
    ctx.parent = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(code, ctx, {filename: 'web/voxl-overlay.js'})
    // No floating #rx-pill or #rx-bar overlay; Reflex buttons live natively inside voxl's #tools
    expect(createdById['rx-pill']).toBeUndefined()
    expect(createdById['rx-bar']).toBeUndefined()
    expect(createdById['rx-cam-btn']).toBeDefined()
    expect(createdById['rx-cam-select']).toBeDefined()
    expect(createdById['rx-swap-btn']).toBeDefined()
    expect(createdById['rx-hold-btn']).toBeDefined()
    expect(toolsChildren).toContain(createdById['rx-cam-btn'])
    expect(toolsChildren).toContain(createdById['rx-swap-btn'])

    // In Android Desktop Mode, #kbd must stay locked (disabled + readOnly + inputmode=none)
    // and calling kbd.focus() (as voxl's pointer.ts does on click) must NOT invoke native focus!
    expect(kbdEl.getAttribute('inputmode')).toBe('none')
    expect(kbdEl.readOnly).toBe(true)
    expect(kbdEl.disabled).toBe(true)
    expect(bodyEl.classList.contains('reflex-android')).toBe(true)
    kbdEl.focus({preventScroll: true})
    expect(nativeFocusCalls).toBe(0)

    // Mouse pointerdown on #surface focuses #surface (not #kbd) so physical keyboards type immediately
    for (const fn of winListeners.pointerdown ?? []) {
      fn({pointerType: 'mouse', target: surfaceEl, clientX: 500, clientY: 500})
    }
    expect(surfaceFocusCalls).toBeGreaterThan(0)
    expect(nativeFocusCalls).toBe(0)

    // Physical key pressed while a <button> inside #tools holds focus must NOT be dropped
    const toolBtn = makeStubEl('', 'button')
    toolBtn.closest = (sel: string) => (sel === '#tools' ? toolsEl : null)
    for (const fn of winListeners.keydown ?? []) {
      fn({
        type: 'keydown',
        target: toolBtn,
        key: 'a',
        code: 'KeyA',
        location: 0,
        repeat: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault() {},
        stopImmediatePropagation() {},
      })
    }
    expect(surfaceDispatched.length).toBe(1)
    expect(surfaceDispatched[0].key).toBe('a')
    expect(surfaceDispatched[0].code).toBe('KeyA')

    // Android IME physical keyboard emitting key='Unidentified' with code='KeyH' (shifted & unshifted)
    // and code='Digit1' + Shift must resolve to real printable characters on #surface
    for (const [code, shiftKey, expected] of [
      ['KeyH', false, 'h'],
      ['KeyH', true, 'H'],
      ['Digit1', true, '!'],
      ['Enter', false, 'Enter'],
      ['Numpad5', false, '5'],
      ['F5', false, 'F5'],
    ] as const) {
      for (const fn of winListeners.keydown ?? []) {
        fn({
          type: 'keydown',
          target: surfaceEl,
          key: 'Unidentified',
          code,
          location: 0,
          repeat: false,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey,
          isComposing: false,
          preventDefault() {},
          stopImmediatePropagation() {},
        })
      }
      expect(surfaceDispatched[surfaceDispatched.length - 1].key).toBe(expected)
      expect(surfaceDispatched[surfaceDispatched.length - 1].code).toBe(code)
    }

    // Enabling Mac keyboard mode (compact ⌘/⌃ toggle inside #tools) swaps MetaLeft -> ControlLeft
    // (cancelling voxl's Android Cmd/Ctrl swap) and swaps metaKey/ctrlKey on chorded keys like ⌘+V
    const swapBtn = createdById['rx-swap-btn']
    expect(swapBtn.dataset.mode).toBe('pc')
    expect(swapBtn.innerHTML).toContain('rx-swap-cmd')
    expect(swapBtn.innerHTML).toContain('rx-swap-ctrl')
    expect(swapBtn.innerHTML).toContain('rx-swap-arrows')
    for (const fn of swapBtn._listeners.click ?? []) {
      fn({stopPropagation() {}})
    }
    expect(swapBtn.dataset.mode).toBe('mac')
    expect(swapBtn.classList.contains('on')).toBe(true)
    expect(swapBtn.innerHTML).toContain('rx-swap-cmd')
    expect(swapBtn.innerHTML).toContain('rx-swap-ctrl')
    expect(swapBtn.innerHTML).toContain('MAC')
    for (const fn of winListeners.keydown ?? []) {
      fn({
        type: 'keydown',
        target: surfaceEl,
        key: 'Meta',
        code: 'MetaLeft',
        location: 1,
        repeat: false,
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault() {},
        stopImmediatePropagation() {},
      })
      fn({
        type: 'keydown',
        target: surfaceEl,
        key: 'v',
        code: 'KeyV',
        location: 0,
        repeat: false,
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault() {},
        stopImmediatePropagation() {},
      })
    }
    const metaEv = surfaceDispatched[surfaceDispatched.length - 2]
    const pasteEv = surfaceDispatched[surfaceDispatched.length - 1]
    expect(metaEv.code).toBe('ControlLeft')
    expect(metaEv.key).toBe('Control')
    expect(pasteEv.code).toBe('KeyV')
    expect(pasteEv.ctrlKey).toBe(true)
    expect(pasteEv.metaKey).toBe(false)

    // Explicitly clicking voxl's #kb-btn unlocks #kbd and calls native focus()
    for (const fn of kbListeners.click ?? []) {
      fn({stopImmediatePropagation() {}})
    }
    expect(kbdEl.disabled).toBe(false)
    expect(kbdEl.readOnly).toBe(false)
    expect(kbdEl.getAttribute('inputmode')).toBe('text')
    expect(nativeFocusCalls).toBe(1)

    // When #kbd is actively open (target === kbd), Unidentified soft-keyboard keydowns must NOT be rewritten
    const beforeSoftCount = surfaceDispatched.length
    for (const fn of winListeners.keydown ?? []) {
      fn({
        type: 'keydown',
        target: kbdEl,
        key: 'Unidentified',
        code: 'KeyH',
        location: 0,
        repeat: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault() {},
        stopImmediatePropagation() {},
      })
    }
    expect(surfaceDispatched.length).toBe(beforeSoftCount)
    // Live Stats HUD toggle (#rx-stats-btn) is mounted in #tools
    expect(createdById['rx-stats-btn']).toBeDefined()
    expect(toolsChildren).toContain(createdById['rx-stats-btn'])
  })

  test('web/voxl-overlay.js places camera next to mic, fits portrait touch toolbar, and renders compact non-overflowing ⌘/⌃ toggle', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const code = readFileSync(join(webDir, 'voxl-overlay.js'), 'utf8')

    // Portrait touch layout + compact non-overflowing swap button CSS
    expect(code).toContain('@media (max-width: 520px)')
    expect(code).toContain('@media (max-width: 390px)')
    expect(code).toContain('flex-wrap: wrap;')
    expect(code).toContain('#tools.read-only .rx-ib-swap')
    expect(code).toContain('#tools .rx-ib-swap {\n      box-sizing: border-box;\n      padding: 0;\n      overflow: hidden;')

    // Build a realistic #tools tree with mic -> files -> fs and verify camera mounts before files (next to mic)
    const headEl = makeStubEl('head', 'head')
    const bodyEl = makeStubEl('body', 'body')
    const toolsEl = makeStubEl('tools', 'div')
    const ordered: any[] = []
    toolsEl.appendChild = (child: any) => {
      child.parentNode = toolsEl
      ordered.push(child)
      return child
    }
    toolsEl.insertBefore = (child: any, ref: any) => {
      child.parentNode = toolsEl
      const idx = ordered.indexOf(ref)
      if (idx >= 0) ordered.splice(idx, 0, child)
      else ordered.push(child)
      return child
    }
    const kbBtn = makeStubEl('kb-btn', 'button')
    const tpBtn = makeStubEl('tp-btn', 'button')
    const micBtn = makeStubEl('mic-btn', 'button')
    const filesBtn = makeStubEl('files-btn', 'button')
    const fsBtn = makeStubEl('fs-btn', 'button')
    for (const el of [kbBtn, tpBtn, micBtn, filesBtn, fsBtn]) toolsEl.appendChild(el)

    const kbdEl = makeStubEl('kbd', 'textarea')
    const surfaceEl = makeStubEl('surface', 'div')
    const byId: Record<string, any> = {
      tools: toolsEl,
      'kb-btn': kbBtn,
      'tp-btn': tpBtn,
      'mic-btn': micBtn,
      'files-btn': filesBtn,
      'fs-btn': fsBtn,
      kbd: kbdEl,
      surface: surfaceEl,
    }
    const ctx: any = {
      console,
      Map,
      Set,
      WeakSet,
      Promise,
      URL,
      Uint8Array,
      Uint16Array,
      Math,
      JSON,
      Date,
      performance: {now: () => 1000},
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      KeyboardEvent: class {},
      navigator: {
        platform: 'Linux armv8l',
        userAgent: 'Mozilla/5.0 (Linux; Android 15; Honor Magic) AppleWebKit/537.36 Chrome/135.0.0.0 Mobile Safari/537.36',
        maxTouchPoints: 5,
        mediaDevices: {getUserMedia: async () => ({})},
      },
      location: {origin: 'https://mac.tail.ts.net', href: 'https://mac.tail.ts.net/desktop/this-mac/', protocol: 'https:'},
      localStorage: {getItem: () => null, setItem() {}},
      matchMedia: (q: string) => ({
        matches: q.includes('pointer: coarse'),
        addEventListener() {},
      }),
      innerWidth: 390,
      innerHeight: 844,
      document: {
        head: headEl,
        body: bodyEl,
        documentElement: makeStubEl('html', 'html'),
        activeElement: null,
        fullscreenElement: null,
        createElement: (tag: string) => makeStubEl('', tag),
        getElementById: (id: string) => byId[id] ?? null,
        addEventListener() {},
      },
      addEventListener() {},
      removeEventListener() {},
    }
    ctx.window = ctx
    ctx.top = ctx
    ctx.parent = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(code, ctx, {filename: 'web/voxl-overlay.js'})
    const ids = ordered.map((el) => el.id)
    expect(ids).toEqual([
      'kb-btn',
      'tp-btn',
      'mic-btn',
      'rx-cam-btn',
      'rx-cam-select',
      'rx-cam-flip',
      'files-btn',
      'rx-swap-btn',
      'rx-hold-btn',
      'rx-stats-btn',
      'fs-btn',
    ])
    // Cursor capture / Pointer Lock is completely removed; touchpad (#tp-btn / voxl-trackpad) stays intact
    expect(ordered.find((el) => el.id === 'rx-plock-btn')).toBeUndefined()
    expect(code).not.toContain('rx-plock-btn')
    expect(code).not.toContain('requestPointerLock')
    expect(code).not.toContain('exitPointerLock')
    expect(code).not.toContain('pointerLockElement')
    expect(code).not.toContain('reflex-pointer-lock')
    expect(code).toContain('ensureTrackpadOn')
    expect(code).toContain('voxl-trackpad')
  })

  test('web/voxl-overlay.js auto-opens virtual keyboard on text-field taps in direct tab (#pad trackpad, #surface, wide touchscreens, iOS touchend, 3x DPR cursors, and Android Back reset)', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const code = readFileSync(join(webDir, 'voxl-overlay.js'), 'utf8')

    // Helper to synthesize RGBA pixels for an I-beam vs an arrow cursor bitmap at any resolution
    const renderCursorPixels = (kind: 'ibeam' | 'arrow', w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4)
      const setPx = (x: number, y: number) => {
        if (x < 0 || y < 0 || x >= w || y >= h) return
        data[(y * w + x) * 4 + 3] = 255
      }
      if (kind === 'ibeam') {
        // Vertical stem in center (~22% width) + serifs at top & bottom (~42% width)
        const x0 = Math.floor(w * 0.29)
        const x1 = Math.floor(w * 0.71)
        const sx0 = Math.floor(w * 0.44)
        const sx1 = Math.floor(w * 0.56)
        const y0 = Math.floor(h * 0.08)
        const y1 = Math.floor(h * 0.92)
        const capH = Math.max(2, Math.floor((y1 - y0) * 0.14))
        for (let y = y0; y <= y1; y++) {
          const isCap = y < y0 + capH || y > y1 - capH
          for (let x = isCap ? x0 : sx0; x <= (isCap ? x1 : sx1); x++) setPx(x, y)
        }
      } else {
        // Diagonal arrow: narrow top, wide middle & bottom
        const y0 = Math.floor(h * 0.1)
        const y1 = Math.floor(h * 0.88)
        for (let y = y0; y <= y1; y++) {
          const t = (y - y0) / Math.max(1, y1 - y0)
          const rowSpan = Math.max(2, Math.floor(w * (0.1 + 0.68 * t)))
          for (let x = Math.floor(w * 0.15); x < Math.floor(w * 0.15) + rowSpan; x++) setPx(x, y)
        }
      }
      return data
    }

    const IBEAM_URL = 'data:image/png;base64,IBEAM3X'
    const ARROW_URL = 'data:image/png;base64,ARROW3X'

    const runScenario = (opts: {ua: string; platform: string; width: number; height: number; anyFine: boolean}) => {
      const headEl = makeStubEl('head', 'head')
      const bodyEl = makeStubEl('body', 'body')
      const toolsEl = makeStubEl('tools', 'div')
      const tpBtn = makeStubEl('tp-btn', 'button')
      let tpClicks = 0
      tpBtn.click = () => {
        tpClicks++
        tpBtn.classList.add('on')
      }
      const kbBtn = makeStubEl('kb-btn', 'button')
      const kbdEl = makeStubEl('kbd', 'textarea')
      let nativeFocusCalls = 0
      let blurCalls = 0
      const kbdListeners: Record<string, Array<(e: any) => void>> = {}
      kbdEl.addEventListener = (type: string, fn: (e: any) => void) => {
        ;(kbdListeners[type] ||= []).push(fn)
      }
      kbdEl.focus = () => {
        nativeFocusCalls++
        docStub.activeElement = kbdEl
      }
      kbdEl.blur = () => {
        blurCalls++
        if (docStub.activeElement === kbdEl) docStub.activeElement = bodyEl
      }
      const pointerEl = makeStubEl('pointer', 'div')
      const surfaceEl = makeStubEl('surface', 'div')
      surfaceEl.dispatchEvent = () => true
      const padEl = makeStubEl('pad', 'div')
      const byId: Record<string, any> = {
        tools: toolsEl,
        'tp-btn': tpBtn,
        'kb-btn': kbBtn,
        kbd: kbdEl,
        pointer: pointerEl,
        surface: surfaceEl,
        pad: padEl,
      }

      let nowMs = 5000
      let vkShowCalls = 0
      const winListeners: Record<string, Array<(e: any) => void>> = {}
      const vvListeners: Record<string, Array<(e: any) => void>> = {}
      const timers: Array<{id: number; fn: () => void; ms: number; cleared: boolean}> = []
      const observers: Array<() => void> = []

      class FakeMutationObserver {
        cb: () => void
        constructor(cb: () => void) {
          this.cb = cb
          observers.push(cb)
        }
        observe() {}
        disconnect() {}
      }

      class FakeImage {
        naturalWidth = 0
        naturalHeight = 0
        _kind: 'ibeam' | 'arrow' = 'arrow'
        onload: (() => void) | null = null
        set src(url: string) {
          // Simulate 3x DPR zoomed macOS cursor bitmap (> 256px) that previously failed size gate
          this.naturalWidth = 384
          this.naturalHeight = 366
          this._kind = url === IBEAM_URL ? 'ibeam' : 'arrow'
          if (this.onload) this.onload()
        }
      }

      const visualViewport = {
        height: opts.height,
        offsetTop: 0,
        addEventListener(type: string, fn: (e: any) => void) {
          ;(vvListeners[type] ||= []).push(fn)
        },
      }

      const docStub: any = {
        head: headEl,
        body: bodyEl,
        documentElement: makeStubEl('html', 'html'),
        activeElement: null,
        fullscreenElement: null,
        createElement: (tag: string) => {
          const el = makeStubEl('', tag)
          if (tag === 'canvas') {
            el.width = 0
            el.height = 0
            let drawnKind: 'ibeam' | 'arrow' = 'arrow'
            el.getContext = () => ({
              drawImage(img: FakeImage) {
                drawnKind = img._kind
              },
              getImageData(_x: number, _y: number, w: number, h: number) {
                return {data: renderCursorPixels(drawnKind, w, h)}
              },
            })
          }
          return el
        },
        getElementById: (id: string) => byId[id] ?? null,
        addEventListener() {},
      }

      const ctx: any = {
        console,
        Map,
        Set,
        WeakSet,
        Promise,
        URL,
        Uint8Array,
        Uint16Array,
        Uint8ClampedArray,
        Math,
        JSON,
        Date,
        Image: FakeImage,
        MutationObserver: FakeMutationObserver,
        performance: {now: () => nowMs},
        setTimeout: (fn: () => void, ms = 0) => {
          const id = timers.length + 1
          timers.push({id, fn, ms, cleared: false})
          return id
        },
        clearTimeout: (id: number) => {
          const t = timers.find((x) => x.id === id)
          if (t) t.cleared = true
        },
        setInterval: () => 1,
        clearInterval() {},
        KeyboardEvent: class {
          type: string
          constructor(type: string, init: any = {}) {
            this.type = type
            Object.assign(this, init)
          }
        },
        navigator: {
          platform: opts.platform,
          userAgent: opts.ua,
          maxTouchPoints: 5,
          virtualKeyboard: {
            show() {
              vkShowCalls++
            },
          },
        },
        location: {origin: 'https://mac.tail.ts.net', href: 'https://mac.tail.ts.net/desktop/this-mac/', protocol: 'https:'},
        localStorage: {getItem: () => null, setItem() {}},
        matchMedia: (q: string) => ({
          matches: q.includes('pointer: coarse') || (opts.anyFine && q.includes('any-pointer: fine')),
          addEventListener() {},
        }),
        innerWidth: opts.width,
        innerHeight: opts.height,
        visualViewport,
        document: docStub,
        addEventListener(type: string, fn: (e: any) => void) {
          ;(winListeners[type] ||= []).push(fn)
        },
        removeEventListener() {},
      }
      ctx.window = ctx
      ctx.top = ctx
      ctx.parent = ctx
      ctx.self = ctx
      ctx.globalThis = ctx

      vm.runInNewContext(code, ctx, {filename: 'web/voxl-overlay.js'})

      const setCursor = (url: string, onSurface = false) => {
        if (onSurface) {
          pointerEl.style.backgroundImage = ''
          surfaceEl.style.cursor = `url("${url}") 12 12, auto`
        } else {
          pointerEl.style.backgroundImage = `url("${url}")`
        }
        for (const cb of observers) cb()
      }
      const emitWin = (type: string, ev: any) => {
        for (const fn of winListeners[type] ?? []) fn(ev)
      }
      const flushTimers = () => {
        for (const t of [...timers]) {
          if (!t.cleared) {
            t.cleared = true
            t.fn()
          }
        }
      }
      const touchTap = (target: any, x = 200, y = 400) => {
        emitWin('pointerdown', {pointerType: 'touch', pointerId: 1, target, clientX: x, clientY: y})
        nowMs += 40
        emitWin('pointerup', {pointerType: 'touch', pointerId: 1, target, clientX: x, clientY: y})
      }

      return {
        kbdEl,
        surfaceEl,
        padEl,
        tpBtn,
        kbBtn,
        visualViewport,
        vvListeners,
        setCursor,
        emitWin,
        touchTap,
        flushTimers,
        getNow: () => nowMs,
        advanceNow: (dt: number) => {
          nowMs += dt
        },
        getFocusCalls: () => nativeFocusCalls,
        getBlurCalls: () => blurCalls,
        getVkShowCalls: () => vkShowCalls,
        getTpClicks: () => tpClicks,
      }
    }

    // 1. Android phone/foldable in wide landscape (1024px) with coarse + any-pointer: fine (trackpad mode on #pad)
    const android = runScenario({
      ua: 'Mozilla/5.0 (Linux; Android 15; Honor Magic) AppleWebKit/537.36 Chrome/136.0.0.0 Mobile Safari/537.36',
      platform: 'Linux armv8l',
      width: 1024,
      height: 800,
      anyFine: true,
    })

    // Boot timer auto-enables trackpad (#tp-btn) on coarse touch device
    android.flushTimers()
    expect(android.getTpClicks()).toBe(1)

    // Remote cursor is 3x DPR zoomed I-beam (384x366) -> tapping #pad opens soft keyboard immediately!
    android.setCursor(IBEAM_URL)
    android.touchTap(android.padEl)
    expect(android.kbdEl.disabled).toBe(false)
    expect(android.kbdEl.readOnly).toBe(false)
    expect(android.kbdEl.getAttribute('inputmode')).toBe('text')
    expect(android.kbBtn.classList.contains('on')).toBe(true)
    expect(android.getFocusCalls()).toBe(1)
    expect(android.getVkShowCalls()).toBe(1)

    // Pressing Enter / Backspace on the virtual keyboard (#kbd) must NOT poison lastPhysicalKeyAt!
    android.emitWin('keydown', {
      type: 'keydown',
      target: android.kbdEl,
      key: 'Enter',
      code: 'Enter',
      isTrusted: true,
      isComposing: false,
      preventDefault() {},
      stopImmediatePropagation() {},
    })
    // Android Back dismisses IME (visualViewport shrinks then restores to baseline) -> cleanly resets state
    android.visualViewport.height = 420
    for (const fn of android.vvListeners.resize ?? []) fn({})
    expect(android.kbdEl.disabled).toBe(false)
    android.visualViewport.height = 800
    for (const fn of android.vvListeners.resize ?? []) fn({})
    expect(android.kbdEl.disabled).toBe(true)
    expect(android.kbBtn.classList.contains('on')).toBe(false)

    // Next tap on a text field opens the soft keyboard again (Enter on #kbd did not suppress auto-keyboard!)
    android.advanceNow(100)
    android.touchTap(android.padEl)
    expect(android.kbdEl.disabled).toBe(false)
    expect(android.getFocusCalls()).toBe(2)

    // 2. Direct tap on #surface while cursor is still an arrow: I-beam arriving asynchronously 120ms later
    //    via #surface.style.cursor still opens the soft keyboard within the 750ms window!
    android.visualViewport.height = 420
    for (const fn of android.vvListeners.resize ?? []) fn({})
    android.visualViewport.height = 800
    for (const fn of android.vvListeners.resize ?? []) fn({})
    expect(android.kbdEl.disabled).toBe(true)

    android.setCursor(ARROW_URL, true)
    android.advanceNow(100)
    android.touchTap(android.surfaceEl)
    expect(android.kbdEl.disabled).toBe(true) // arrow cursor: waiting for macOS cursor update
    android.advanceNow(120)
    android.setCursor(IBEAM_URL, true)
    expect(android.kbdEl.disabled).toBe(false)
    expect(android.getFocusCalls()).toBe(3)

    // 3. iOS Safari: clean touchstart -> touchend tap on #pad opens soft keyboard (and dedupes concurrent pointerup)
    const ios = runScenario({
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Version/18.3 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      width: 393,
      height: 852,
      anyFine: false,
    })
    ios.setCursor(IBEAM_URL)
    ios.emitWin('touchstart', {target: ios.padEl, touches: [{clientX: 180, clientY: 320}]})
    ios.advanceNow(35)
    ios.emitWin('touchend', {target: ios.padEl, touches: [], changedTouches: [{clientX: 180, clientY: 320}]})
    // Concurrent pointerup within 50ms is deduplicated
    ios.emitWin('pointerup', {pointerType: 'touch', pointerId: 1, target: ios.padEl, clientX: 180, clientY: 320})
    expect(ios.kbdEl.disabled).toBe(false)
    expect(ios.getFocusCalls()).toBe(1)
  })

  test('web/app.js inherits default harness/profile, signed-in choices, and default machine from /api/config across Ask search and + New / Resume', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')

    const els = new Map<string, any>()
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      const el = makeStubEl(m[1]!)
      const listeners: Record<string, Array<(e: any) => void>> = {}
      el._listeners = listeners
      el.addEventListener = (type: string, fn: (e: any) => void) => {
        ;(listeners[type] ||= []).push(fn)
      }
      el.requestSubmit = () => {
        for (const fn of listeners.submit ?? []) fn({preventDefault() {}})
      }
      els.set(m[1]!, el)
    }
    const nsStartBtn = makeStubEl('nsStartBtn', 'button')
    const nsPrompt = makeStubEl('nsPrompt', 'textarea')
    const nsFolderQuery = makeStubEl('nsFolderQuery', 'input')
    const newSheetBody = els.get('newSheetBody')!
    newSheetBody.querySelector = (sel: string) => {
      if (sel === '#nsStartBtn') return nsStartBtn
      if (sel === '#nsPrompt') return nsPrompt
      if (sel === '#nsFolderQuery') return nsFolderQuery
      return null
    }

    const docEl = makeStubEl('html', 'html')
    const bodyEl = makeStubEl('body', 'body')
    const headEl = makeStubEl('head', 'head')
    const metaTheme = makeStubEl('meta-theme', 'meta')
    const storage = new Map<string, string>([['reflex.token', 'tok-cfg-123']])
    const docListeners: Record<string, Array<(e: any) => void>> = {}
    const fetched: Array<{path: string; method: string; body?: any}> = []

    let pushState: (agents: any[]) => void
    let expireRow: () => void
    const ctx: any = {
      console,
      URLSearchParams,
      URL,
      Set,
      Map,
      Promise,
      Date,
      Math,
      JSON,
      Number,
      String,
      Boolean,
      Array,
      Object,
      RegExp,
      Error,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout: (fn: () => void, ms = 0) => {
        if (ms === 2000) expireRow = fn
        if (ms <= 250) queueMicrotask(fn)
        return 1
      },
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      requestAnimationFrame: () => 1,
      performance: {now: () => 0},
      location: {protocol: 'https:', hostname: 'mac.ts.net', origin: 'https://mac.ts.net', pathname: '/', search: '', hash: '', href: 'https://mac.ts.net/'},
      history: {replaceState() {}, pushState() {}},
      navigator: {platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Android)', clipboard: {}},
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, String(v)),
        removeItem: (k: string) => storage.delete(k),
      },
      matchMedia: (q: string) => ({matches: q.includes('pointer: coarse'), media: q, addEventListener() {}, removeEventListener() {}}),
      fetch: async (path: string, init?: any) => {
        const method = init?.method || 'GET'
        const body = init?.body ? JSON.parse(init.body) : undefined
        fetched.push({path, method, body})
        if (path === '/api/upload') return {ok: true, status: 200, json: async () => ({ok: true, path: '/tmp/paste.jpg'})}
        if (path === '/api/config') {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              ok: true,
              decisionImages: true,
              harness: 'agy[tom]',
              defaultMachine: 'mini',
              choices: ['claude[tom]', 'agy[tom]', 'pi', 'opencode'],
              defaults: {claude: 'tom', agy: 'tom'},
              machines: ['mini'],
            }),
          }
        }
        if (path.startsWith('/api/folders')) {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              ok: true,
              folders: [{path: 'mini:/Users/me/VCS/reflex', name: 'reflex', short: 'mini:VCS/reflex', branch: 'main'}],
            }),
          }
        }
        if (path === '/api/sessions') {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              ok: true,
              sessions: [{kind: 'agy', profile: 'tom', session: 'conv-42', cwd: '/Users/me/VCS/reflex', title: 'Fix voxl', short: 'VCS/reflex'}],
            }),
          }
        }
        if (path === '/api/candidates') {
          const kind = body?.harness || 'agy'
          const profile = body?.profile || (kind === 'agy' ? 'tom' : '')
          const label = `new ${profile ? `${kind}[${profile}]` : kind} in reflex`
          return {
            status: 200,
            ok: true,
            json: async () => ({
              ok: true,
              ms: 18,
              harness: kind,
              profile,
              decision: {decision: 'go', label, action: {type: 'spawn', cwd: 'mini:/Users/me/VCS/reflex', kind, profile, text: body?.text || ''}},
              ranked: [{label, bp: 9200, action: {type: 'spawn', cwd: 'mini:/Users/me/VCS/reflex', kind, profile, text: body?.text || ''}}],
            }),
          }
        }
        if (path === '/api/spawn' || path === '/api/resume') {
          return {status: 200, ok: true, json: async () => ({ok: true, id: 1})}
        }
        return {
          status: 200,
          ok: true,
          json: async () =>
            path.startsWith('/api/desktops')
              ? {ok: true, desktops: []}
              : {ok: true, herdr: true, agents: [], inbox: [], pending: [], receipts: []},
        }
      },
      WebSocket: class {
        addEventListener(type: string, listener: (event: any) => void) {
          if (type === 'message') pushState = agents => listener({
            data: JSON.stringify({ok: true, herdr: true, agents, inbox: [], pending: [], receipts: []}),
          })
        }
        close() {}
      },
      document: {
        documentElement: docEl,
        body: bodyEl,
        head: headEl,
        activeElement: null,
        fullscreenElement: null,
        hidden: false,
        getElementById: (id: string) => els.get(id) ?? null,
        querySelector: (sel: string) => (sel.includes('theme-color') ? metaTheme : null),
        querySelectorAll: () => [],
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener(type: string, fn: (e: any) => void) {
          ;(docListeners[type] ||= []).push(fn)
        },
        removeEventListener() {},
      },
      visualViewport: {height: 800, offsetTop: 0, addEventListener() {}},
      innerWidth: 390,
      innerHeight: 844,
      addEventListener() {},
      removeEventListener() {},
      open: () => null,
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
    await new Promise((r) => setTimeout(r, 30))

    // Boot fetched /api/config
    expect(fetched.some((f) => f.path === '/api/config')).toBe(true)

    // 1. Opening + New inherits defaultMachine=mini; on a remote machine, omits this Mac's local 'tom' profile
    //    so @mini resolves its own default profile instead of inheriting this Mac's.
    const newBtn = makeStubEl('', 'button')
    newBtn.closest = (sel: string) => (sel === '[data-new-session]' ? newBtn : null)
    for (const fn of docListeners.click ?? []) fn({target: newBtn, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 30))

    expect(fetched.some((f) => f.path === '/api/folders?q=&machine=mini')).toBe(true)
    expect(newSheetBody.innerHTML).toContain('data-pick-harness="agy" aria-pressed="true"')
    expect(newSheetBody.innerHTML).toContain('data-pick-harness="claude"')
    expect(newSheetBody.innerHTML).toContain('Start agy session on @mini')
    expect(newSheetBody.innerHTML).not.toContain('cursor')

    // Clicking Start on @mini sends bare {cwd, kind: 'agy', text} (no local 'tom' profile)
    nsPrompt.value = 'Fix the keyboard'
    const launched = {pane: 'mini:42', title: 'Launching agent', kind: 'agy', cwd: '/tmp', status: 'working'}
    const originalFetch = ctx.fetch
    ctx.fetch = async (path: string, init: any) => {
      const response = await originalFetch(path, init)
      // The live pane arrives while the post-spawn refresh still has an empty list.
      if (path === '/api/state') pushState([launched])
      return response
    }
    await nsStartBtn.onclick()
    ctx.fetch = originalFetch
    const shell = els.get('shell')
    // Even after the grace period the stale HTTP result must not win.
    expireRow!()
    expect(shell.innerHTML).toContain('Launching agent')
    pushState!([])
    expect(shell.innerHTML).not.toContain('Launching agent')

    // A brief gap in live snapshots keeps the row until it returns or expires.
    pushState!([launched])
    pushState!([])
    expect(shell.innerHTML).toContain('Launching agent')
    pushState!([{...launched, title: 'Ready agent'}])
    expect(shell.innerHTML).toContain('Ready agent')
    expect(shell.innerHTML).not.toContain('Launching agent')
    pushState!([])
    expect(shell.innerHTML).toContain('Ready agent')
    expireRow!()
    expect(shell.innerHTML).not.toContain('Ready agent')
    const spawnCall = fetched.find((f) => f.path === '/api/spawn')
    expect(spawnCall?.body).toEqual({
      cwd: 'mini:/Users/me/VCS/reflex',
      kind: 'agy',
      text: 'Fix the keyboard',
    })

    // Switching to This Mac ('.') restores this Mac's signed-in profile choices (agy[tom], claude[tom])
    const pickThisMac = makeStubEl('', 'button')
    pickThisMac.dataset.pickMachine = '.'
    pickThisMac.closest = (sel: string) => (sel === '[data-pick-machine]' ? pickThisMac : null)
    for (const fn of docListeners.click ?? []) fn({target: pickThisMac, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 30))
    expect(newSheetBody.innerHTML).toContain('data-pick-harness="agy[tom]" aria-pressed="true"')
    expect(newSheetBody.innerHTML).toContain('data-pick-harness="claude[tom]"')
    expect(newSheetBody.innerHTML).toContain('Start agy[tom] session')

    // 2. Resume Recent preserves s.profile on /api/resume
    const resumeTabBtn = makeStubEl('', 'button')
    resumeTabBtn.dataset.newtab = 'resume'
    resumeTabBtn.closest = (sel: string) => (sel === '[data-newtab]' ? resumeTabBtn : null)
    for (const fn of docListeners.click ?? []) fn({target: resumeTabBtn, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 30))
    const resumeRow = makeStubEl('', 'button')
    resumeRow.dataset.resumeIdx = '0'
    resumeRow.closest = (sel: string) => (sel === '[data-resume-idx]' ? resumeRow : null)
    for (const fn of docListeners.click ?? []) fn({target: resumeRow, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 20))
    const resumeCall = fetched.find((f) => f.path === '/api/resume')
    expect(resumeCall?.body).toMatchObject({kind: 'agy', profile: 'tom', session: 'conv-42'})

    // 3. Ask bar inherits defaultMachine='mini', does NOT treat "cursor" as a harness, and renders agy[tom]
    const askText = els.get('askText')!
    const askLive = els.get('askLive')!
    askText.value = 'Help me remove the cursor capture logic from reflex'
    for (const fn of askText._listeners.input ?? []) fn({})
    await new Promise((r) => setTimeout(r, 30))

    const candCall = fetched.filter((f) => f.path === '/api/candidates')[0]
    expect(candCall?.body).toEqual({
      text: 'Help me remove the cursor capture logic from reflex',
      machine: 'mini',
    })
    expect(askLive.innerHTML).toContain('new agy[tom] in reflex')
    expect(askLive.innerHTML).toContain('New session · agy[tom] · reflex')
    expect(askLive.innerHTML).toContain('mini')

    // 4. Explicit /claude @other omits this Mac's local 'tom' profile so @other uses its own default,
    //    while local /claude @. resolves this Mac's default claude profile ('tom').
    askText.value = '/claude @other fix bug'
    for (const fn of askText._listeners.input ?? []) fn({})
    await new Promise((r) => setTimeout(r, 30))
    const dirCand = fetched.filter((f) => f.path === '/api/candidates')[1]
    expect(dirCand?.body).toEqual({
      text: 'fix bug',
      harness: 'claude',
      machine: 'other',
    })

    askText.value = '/claude @. fix bug'
    for (const fn of askText._listeners.input ?? []) fn({})
    await new Promise((r) => setTimeout(r, 30))
    const localDirCand = fetched.filter((f) => f.path === '/api/candidates')[2]
    expect(localDirCand?.body).toEqual({
      text: 'fix bug',
      harness: 'claude',
      profile: 'tom',
      machine: '.',
    })
    // A paste carries a preview only while its attachment remains in this draft.
    ctx.FileReader = class {
      result = 'data:image/jpeg;base64,/9j/2Q=='
      onload?: () => void
      readAsDataURL() { this.onload?.() }
    }
    ctx.createImageBitmap = async () => ({width: 1600, height: 800})
    ctx.document.createElement = (tag: string) => tag === 'canvas'
      ? {getContext: () => ({drawImage() {}}), toDataURL: () => 'data:image/jpeg;base64,/9j/2Q=='}
      : makeStubEl('', tag)
    for (const fn of askText._listeners.paste ?? []) fn({
      clipboardData: {files: [{type: 'image/jpeg'}], getData: () => ''}, preventDefault() {},
    })
    await new Promise((r) => setTimeout(r, 30))
    const lastRank = () => fetched.filter(f => f.path === '/api/candidates').at(-1)?.body
    expect(lastRank().images).toEqual(['/9j/2Q=='])
    expect(lastRank().text).toContain('/tmp/paste.jpg')
    storage.set('reflex.askImages', '0')
    for (const fn of askText._listeners.input ?? []) fn({})
    await new Promise((r) => setTimeout(r, 30))
    expect(lastRank().images).toBeUndefined()
    storage.set('reflex.askImages', '1')
    askText.value = 'fix the failure'
    for (const fn of askText._listeners.input ?? []) fn({})
    askText.value = 'read /tmp/paste.jpg'
    for (const fn of askText._listeners.input ?? []) fn({})
    await new Promise((r) => setTimeout(r, 30))
    expect(lastRank().images).toBeUndefined()
  })

  test('web mobile UI supports selecting and autocompleting machines across Ask bar, + New Session, and Resume Recent', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')

    expect(html).toContain('id="askTokens"')
    expect(html).toContain('id="askMachineBtn"')
    expect(css).toContain('.ask-tokens')
    expect(css).toContain('.machine-btn')
    expect(css).toContain('.ask-ac-ico')

    const els = new Map<string, any>()
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      const el = makeStubEl(m[1]!)
      const listeners: Record<string, Array<(e: any) => void>> = {}
      el._listeners = listeners
      el.addEventListener = (type: string, fn: (e: any) => void) => {
        ;(listeners[type] ||= []).push(fn)
      }
      el.requestSubmit = () => {
        for (const fn of listeners.submit ?? []) fn({preventDefault() {}})
      }
      el.focus = () => {
        el._focused = (el._focused || 0) + 1
      }
      el.setSelectionRange = (s: number) => {
        el.selectionStart = s
      }
      els.set(m[1]!, el)
    }
    const nsStartBtn = makeStubEl('nsStartBtn', 'button')
    const nsPrompt = makeStubEl('nsPrompt', 'textarea')
    const nsFolderQuery = makeStubEl('nsFolderQuery', 'input')
    const nsFolders = makeStubEl('nsFolders', 'div')
    const newSheetBody = els.get('newSheetBody')!
    newSheetBody.querySelector = (sel: string) => {
      if (sel === '#nsStartBtn') return nsStartBtn
      if (sel === '#nsPrompt') return nsPrompt
      if (sel === '#nsFolderQuery') return nsFolderQuery
      if (sel === '#nsFolders') return nsFolders
      return null
    }

    const docEl = makeStubEl('html', 'html')
    const bodyEl = makeStubEl('body', 'body')
    const headEl = makeStubEl('head', 'head')
    const metaTheme = makeStubEl('meta-theme', 'meta')
    const storage = new Map<string, string>([['reflex.token', 'tok-mach-123']])
    const docListeners: Record<string, Array<(e: any) => void>> = {}
    const fetched: Array<{path: string; method: string; body?: any}> = []

    const ctx: any = {
      console,
      URLSearchParams,
      URL,
      Set,
      Map,
      Promise,
      Date,
      Math,
      JSON,
      Number,
      String,
      Boolean,
      Array,
      Object,
      RegExp,
      Error,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout: (fn: () => void, ms = 0) => {
        if (ms <= 250) queueMicrotask(fn)
        return 1
      },
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      requestAnimationFrame: () => 1,
      performance: {now: () => 0},
      location: {protocol: 'https:', hostname: 'mac.ts.net', origin: 'https://mac.ts.net', pathname: '/', search: '', hash: '', href: 'https://mac.ts.net/'},
      history: {replaceState() {}, pushState() {}},
      navigator: {platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Android)', clipboard: {}},
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, String(v)),
        removeItem: (k: string) => storage.delete(k),
      },
      matchMedia: (q: string) => ({matches: q.includes('pointer: coarse'), media: q, addEventListener() {}, removeEventListener() {}}),
      fetch: async (path: string, init?: any) => {
        const method = init?.method || 'GET'
        const body = init?.body ? JSON.parse(init.body) : undefined
        fetched.push({path, method, body})
        if (path === '/api/config') {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              ok: true,
              harness: 'agy[tom]',
              defaultMachine: 'mini',
              choices: ['claude[tom]', 'agy[tom]', 'pi', 'opencode'],
              defaults: {claude: 'tom', agy: 'tom'},
              machines: ['mini', 'work'],
              machineStates: {mini: 'connected', work: 'disconnected'},
            }),
          }
        }
        if (path.startsWith('/api/folders')) {
          const url = new URL('https://mac.ts.net' + path)
          const m = url.searchParams.get('machine') || ''
          const folders =
            m === 'work'
              ? [{path: 'work:/Users/me/VCS/api', name: 'api', short: 'work:~/VCS/api', branch: 'main'}]
              : m === '.'
                ? [{path: '/Users/me/VCS/local-repo', name: 'local-repo', short: '~/VCS/local-repo', branch: 'main'}]
                : [{path: 'mini:/Users/me/VCS/reflex', name: 'reflex', short: 'mini:~/VCS/reflex', branch: 'main'}]
          return {status: 200, ok: true, json: async () => ({ok: true, folders})}
        }
        if (path === '/api/sessions') {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              ok: true,
              sessions: [
                {agent: 'claude', id: 'sess-local', cwd: '/Users/me/VCS/local-repo', title: 'Local task', ageHours: 2, state: 'past', profile: 'tom'},
                {agent: 'agy', id: 'sess-work', cwd: 'work:/Users/me/VCS/api', title: 'Remote task', ageHours: 5, state: 'past', profile: 'tom'},
              ],
            }),
          }
        }
        if (path === '/api/candidates') {
          const m = body?.machine || ''
          const cwd = m === 'work' ? 'work:/Users/me/VCS/api' : m === 'mini' ? 'mini:/Users/me/VCS/reflex' : '/Users/me/VCS/local-repo'
          return {
            status: 200,
            ok: true,
            json: async () => ({
              ok: true,
              ms: 12,
              decision: {decision: 'go', label: `new agy[tom] in ${cwd.split('/').pop()}`, action: {type: 'spawn', cwd, kind: body?.harness || 'agy', profile: body?.profile || 'tom', text: body?.text || ''}},
              ranked: [{label: `new agy[tom] in ${cwd.split('/').pop()}`, bp: 9100, action: {type: 'spawn', cwd, kind: body?.harness || 'agy', profile: body?.profile || 'tom', text: body?.text || ''}}],
            }),
          }
        }
        if (path === '/api/spawn' || path === '/api/resume') {
          return {status: 200, ok: true, json: async () => ({ok: true, id: 1})}
        }
        return {
          status: 200,
          ok: true,
          json: async () =>
            path.startsWith('/api/desktops')
              ? {ok: true, desktops: [{id: 'this-mac', local: true, online: true}, {id: 'studio', local: false, online: true}]}
              : {
                  ok: true,
                  herdr: true,
                  agents: [
                    {pane: 't1', kind: 'claude', title: 'Local agent', cwd: '/Users/me/VCS/local-repo', status: 'idle'},
                    {pane: 'mini/t2', kind: 'agy', title: 'Mini agent', cwd: '/Users/me/VCS/reflex', status: 'working'},
                  ],
                  inbox: [],
                  pending: [],
                  receipts: [],
                },
        }
      },
      WebSocket: class {
        addEventListener() {}
        close() {}
      },
      document: {
        documentElement: docEl,
        body: bodyEl,
        head: headEl,
        activeElement: null,
        fullscreenElement: null,
        hidden: false,
        getElementById: (id: string) => els.get(id) ?? null,
        querySelector: (sel: string) => (sel.includes('theme-color') ? metaTheme : null),
        querySelectorAll: () => [],
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener(type: string, fn: (e: any) => void) {
          ;(docListeners[type] ||= []).push(fn)
        },
        removeEventListener() {},
      },
      visualViewport: {height: 800, offsetTop: 0, addEventListener() {}},
      innerWidth: 390,
      innerHeight: 844,
      addEventListener() {},
      removeEventListener() {},
      open: () => null,
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
    await new Promise((r) => setTimeout(r, 30))

    const askText = els.get('askText')!
    const askLive = els.get('askLive')!
    const askTokens = els.get('askTokens')!
    const askMachineBtn = els.get('askMachineBtn')!

    // Boot shows @ button and defaultMachine chip (@mini)
    expect(askMachineBtn.hidden).toBe(false)
    expect(askTokens.hidden).toBe(false)
    expect(askTokens.innerHTML).toContain('@mini')
    expect(askText.placeholder).toContain('@mini')

    // 1. Typing "@" opens machine autocomplete with all machines (config + desktops) and This Mac
    askText.value = '@'
    askText.selectionStart = 1
    for (const fn of askText._listeners.input ?? []) fn({})
    expect(askLive.hidden).toBe(false)
    expect(askLive.innerHTML).toContain('@mini')
    expect(askLive.innerHTML).toContain('@work')
    expect(askLive.innerHTML).toContain('@studio')
    expect(askLive.innerHTML).toContain('This Mac')

    // 2. Typing "@W" (mobile auto-cap) filters case-insensitively to @work and tapping selects it
    askText.value = '@W'
    askText.selectionStart = 2
    for (const fn of askText._listeners.input ?? []) fn({})
    expect(askLive.innerHTML).toContain('@work')
    expect(askLive.innerHTML).not.toContain('@mini')

    const acRow = makeStubEl('', 'button')
    acRow.dataset.askAc = '0'
    acRow.closest = (sel: string) => (sel === '[data-ask-ac]' ? acRow : null)
    for (const fn of askLive._listeners.click ?? []) fn({target: acRow})
    expect(askText.value).toBe('')
    expect(askTokens.innerHTML).toContain('@work')
    expect(askText.placeholder).toContain('@work')

    // 3. Typing a prompt routes on @work
    askText.value = 'fix auth endpoint'
    askText.selectionStart = askText.value.length
    for (const fn of askText._listeners.input ?? []) fn({})
    await new Promise((r) => setTimeout(r, 30))
    const workCand = fetched.filter((f) => f.path === '/api/candidates').at(-1)
    expect(workCand?.body).toEqual({text: 'fix auth endpoint', machine: 'work'})

    // 4. Inline "@st" at end of prompt autocompletes @studio while keeping prompt text and re-routing
    askText.value = 'fix auth endpoint @st'
    askText.selectionStart = askText.value.length
    for (const fn of askText._listeners.input ?? []) fn({})
    expect(askLive.hidden).toBe(false)
    expect(askLive.innerHTML).toContain('@studio')
    const enterEv = {key: 'Enter', shiftKey: false, isComposing: false, preventDefault() {}}
    for (const fn of askText._listeners.keydown ?? []) fn(enterEv)
    await new Promise((r) => setTimeout(r, 30))
    expect(askText.value.trim()).toBe('fix auth endpoint')
    expect(askTokens.innerHTML).toContain('@studio')
    const studioCand = fetched.filter((f) => f.path === '/api/candidates').at(-1)
    expect(studioCand?.body).toEqual({text: 'fix auth endpoint', machine: 'studio'})

    // 5. Email addresses never trigger @ machine autocomplete
    askText.value = 'email tom@work'
    askText.selectionStart = askText.value.length
    for (const fn of askText._listeners.input ?? []) fn({})
    expect(askLive.innerHTML).not.toContain('data-ask-ac')

    // 6. Trailing space after unique prefix "@w " promotes to @work chip; "/cl" autocompletes harness
    askText.value = '@w '
    askText.selectionStart = 3
    for (const fn of askText._listeners.input ?? []) fn({})
    expect(askText.value).toBe('')
    expect(askTokens.innerHTML).toContain('@work')

    askText.value = '/cl'
    askText.selectionStart = 3
    for (const fn of askText._listeners.input ?? []) fn({})
    expect(askLive.innerHTML).toContain('/claude</span>')
    expect(askLive.innerHTML).not.toContain('/claude[tom]')
    const tabEv = {key: 'Tab', shiftKey: false, isComposing: false, preventDefault() {}}
    for (const fn of askText._listeners.keydown ?? []) fn(tabEv)
    expect(askText.value).toBe('')
    expect(askTokens.innerHTML).toContain('/claude')
    expect(askTokens.innerHTML).not.toContain('/claude[tom]')

    // 7. Clearing @work chip via × overrides defaultMachine='mini' back to This Mac
    const clearMach = makeStubEl('', 'button')
    clearMach.closest = (sel: string) => (sel === '[data-ask-clear-machine]' ? clearMach : null)
    for (const fn of askTokens._listeners.click ?? []) fn({target: clearMach, stopPropagation() {}})
    expect(askTokens.innerHTML).not.toContain('@work')
    expect(askTokens.innerHTML).not.toContain('@mini')

    askText.value = 'check local logs'
    askText.selectionStart = askText.value.length
    for (const fn of askText._listeners.input ?? []) fn({})
    await new Promise((r) => setTimeout(r, 30))
    const localCand = fetched.filter((f) => f.path === '/api/candidates').at(-1)
    expect(localCand?.body).toEqual({text: 'check local logs', harness: 'claude', profile: 'tom'})

    // 8. Tapping @ button opens picker directly without typing @
    for (const fn of askMachineBtn._listeners.click ?? []) fn({stopPropagation() {}})
    expect(askLive.hidden).toBe(false)
    expect(askLive.innerHTML).toContain('Select machine')
    expect(askLive.innerHTML).toContain('This Mac')
    expect(askLive.innerHTML).toContain('@mini')
    expect(askLive.innerHTML).toContain('@work')

    // 9. + New Session sheet shows Machine picker, switches to @work and This Mac, and spawns remotely
    const newBtn = makeStubEl('', 'button')
    newBtn.closest = (sel: string) => (sel === '[data-new-session]' ? newBtn : null)
    for (const fn of docListeners.click ?? []) fn({target: newBtn, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 30))
    expect(newSheetBody.innerHTML).toContain('id="nsMachines"')
    expect(newSheetBody.innerHTML).toContain('data-pick-machine="."')
    expect(newSheetBody.innerHTML).toContain('data-pick-machine="mini" aria-pressed="true"')
    expect(newSheetBody.innerHTML).toContain('data-pick-machine="work"')

    const pickWork = makeStubEl('', 'button')
    pickWork.dataset.pickMachine = 'work'
    pickWork.closest = (sel: string) => (sel === '[data-pick-machine]' ? pickWork : null)
    for (const fn of docListeners.click ?? []) fn({target: pickWork, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 30))
    expect(fetched.some((f) => f.path === '/api/folders?q=&machine=work')).toBe(true)
    expect(newSheetBody.innerHTML).toContain('data-pick-machine="work" aria-pressed="true"')
    expect(newSheetBody.innerHTML).toContain('work:/Users/me/VCS/api')
    expect(newSheetBody.innerHTML).toContain('Start agy session on @work')

    await nsStartBtn.onclick()
    const spawnWork = fetched.filter((f) => f.path === '/api/spawn').at(-1)
    expect(spawnWork?.body).toEqual({cwd: 'work:/Users/me/VCS/api', kind: 'agy', text: ''})

    // Switching to This Mac fetches machine=.
    const pickLocal = makeStubEl('', 'button')
    pickLocal.dataset.pickMachine = '.'
    pickLocal.closest = (sel: string) => (sel === '[data-pick-machine]' ? pickLocal : null)
    for (const fn of docListeners.click ?? []) fn({target: pickLocal, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 30))
    expect(fetched.some((f) => f.path === '/api/folders?q=&machine=.')).toBe(true)

    // 10. Resume Recent normalizes daemon pastJson (agent/id/ageHours) & filters by machine
    const resumeTabBtn = makeStubEl('', 'button')
    resumeTabBtn.dataset.newtab = 'resume'
    resumeTabBtn.closest = (sel: string) => (sel === '[data-newtab]' ? resumeTabBtn : null)
    for (const fn of docListeners.click ?? []) fn({target: resumeTabBtn, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 30))
    expect(newSheetBody.innerHTML).toContain('data-resume-machine="work"')
    expect(newSheetBody.innerHTML).toContain('Remote task')
    expect(newSheetBody.innerHTML).toContain('@work')

    const resumeRow = makeStubEl('', 'button')
    resumeRow.dataset.resumeIdx = '1'
    resumeRow.closest = (sel: string) => (sel === '[data-resume-idx]' ? resumeRow : null)
    for (const fn of docListeners.click ?? []) fn({target: resumeRow, stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 20))
    const resumeCall = fetched.filter((f) => f.path === '/api/resume').at(-1)
    expect(resumeCall?.body).toMatchObject({cwd: 'work:/Users/me/VCS/api', kind: 'agy', profile: 'tom', session: 'sess-work'})
  })

  test('web mobile UI supports two-step Close Session from both Agents list and open session menu', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const code = readFileSync(join(webDir, 'app.js'), 'utf8')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')

    expect(html).toContain('id="sCloseSession"')
    expect(css).toContain('.row-close.armed')
    expect(css).toContain('.menu button.danger.armed')
    expect(code).toContain("api('/api/close', {pane})")

    // Verify full two-step arm -> confirm close flow in runtime VM
    const els = new Map<string, any>()
    const elListeners = new Map<string, Record<string, Array<(e: any) => void>>>()
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      const stub = makeStubEl(m[1]!)
      const map: Record<string, Array<(e: any) => void>> = {}
      elListeners.set(m[1]!, map)
      stub.addEventListener = (ev: string, fn: (e: any) => void) => {
        ;(map[ev] ??= []).push(fn)
      }
      els.set(m[1]!, stub)
    }
    const docEl = makeStubEl('html', 'html')
    const bodyEl = makeStubEl('body', 'body')
    const headEl = makeStubEl('head', 'head')
    const metaTheme = makeStubEl('meta-theme', 'meta')
    const storage = new Map<string, string>([['reflex.token', 'tok-close-123']])
    const docListeners: Record<string, Array<(e: any) => void>> = {}
    const posted: Array<{path: string; body: any}> = []
    let push!: (rows: typeof agents) => void
    let now = 0
    const agents = [
      {pane: 't1', kind: 'claude', profile: 'tom', title: 'Fix bug', cwd: '/repo/reflex', status: 'working'},
      {pane: 'mini/t2', kind: 'agy', profile: 'mono', title: 'Review', cwd: '/repo/app', status: 'done'},
    ]

    const ctx: any = {
      console,
      URLSearchParams,
      URL,
      Set,
      Map,
      Promise,
      Date,
      Math,
      JSON,
      Number,
      String,
      Boolean,
      Array,
      Object,
      RegExp,
      Error,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      requestAnimationFrame: () => 1,
      performance: {now: () => now},
      location: {protocol: 'https:', hostname: 'mac.ts.net', origin: 'https://mac.ts.net', pathname: '/', search: '', hash: '', href: 'https://mac.ts.net/'},
      history: {replaceState() {}, pushState() {}},
      navigator: {platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Android)', clipboard: {}},
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, String(v)),
        removeItem: (k: string) => storage.delete(k),
      },
      matchMedia: (q: string) => ({matches: q.includes('pointer: coarse'), media: q, addEventListener() {}, removeEventListener() {}}),
      fetch: async (path: string, init?: any) => {
        if (init?.method === 'POST') {
          const parsed = init.body ? JSON.parse(init.body) : {}
          posted.push({path, body: parsed})
          if (path === '/api/close') {
            if (parsed.pane === 't3') return {status: 200, ok: true, json: async () => ({ok: false, error: 'busy'})}
            // The immediate HTTP refresh still lists the closed pane.
            return {status: 200, ok: true, json: async () => ({ok: true, detail: 'closed'})}
          }
        }
        return {
          status: 200,
          ok: true,
          json: async () =>
            path.startsWith('/api/desktops')
              ? {ok: true, desktops: []}
              : {ok: true, herdr: true, agents, inbox: [], pending: [], receipts: []},
        }
      },
      WebSocket: class {
        addEventListener(type: string, fn: (event: any) => void) {
          if (type === 'message') push = rows => fn({data: JSON.stringify({agents: rows, inbox: [], pending: [], receipts: []})})
        }
        close() {}
      },
      document: {
        documentElement: docEl,
        body: bodyEl,
        head: headEl,
        activeElement: null,
        fullscreenElement: null,
        hidden: false,
        getElementById: (id: string) => els.get(id) ?? null,
        querySelector: (sel: string) => (sel.includes('theme-color') ? metaTheme : null),
        querySelectorAll: () => [],
        createElement: (tag: string) => makeStubEl('', tag),
        addEventListener(type: string, fn: (e: any) => void) {
          ;(docListeners[type] ||= []).push(fn)
        },
        removeEventListener() {},
      },
      visualViewport: {height: 800, offsetTop: 0, addEventListener() {}},
      innerWidth: 390,
      innerHeight: 844,
      addEventListener() {},
      removeEventListener() {},
      open: () => null,
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(withControllerViews(code,ctx), ctx, {filename: 'web/app.js'})
    await new Promise((r) => setTimeout(r, 30))

    // Agents list renders a close button for each session
    expect(els.get('shell')!.innerHTML).toContain('data-close-pane="t1"')
    expect(els.get('shell')!.innerHTML).toContain('data-close-pane="mini/t2"')

    // First tap on close button arms it (no /api/close yet)
    const closeBtnStub = {
      dataset: {closePane: 't1'},
      closest(sel: string) {
        return sel === '[data-close-pane]' ? this : null
      },
    }
    for (const fn of docListeners.click ?? []) {
      await fn({target: closeBtnStub, stopPropagation() {}})
    }
    expect(posted.filter((p) => p.path === '/api/close').length).toBe(0)
    expect(els.get('shell')!.innerHTML).toContain('class="row-close armed" data-close-pane="t1"')

    // Second tap confirms and calls POST /api/close with {pane: 't1'} and removes t1 immediately
    for (const fn of docListeners.click ?? []) {
      await fn({target: closeBtnStub, stopPropagation() {}})
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(posted.filter((p) => p.path === '/api/close')).toEqual([{path: '/api/close', body: {pane: 't1'}}])
    expect(els.get('shell')!.innerHTML).not.toContain('data-close-pane="t1"')
    expect(els.get('shell')!.innerHTML).toContain('data-close-pane="mini/t2"')

    // A clean push followed by an older one must not resurrect t1.
    push(agents.slice(1))
    push(agents)
    expect(els.get('shell')!.innerHTML).not.toContain('data-close-pane="t1"')

    // Also test closing from inside an open session via #sCloseSession (two-step)
    const openRowStub = {
      dataset: {open: 'mini/t2'},
      hasAttribute: () => false,
      closest(sel: string) {
        return sel.includes('[data-open]') ? this : null
      },
    }
    ctx.ReflexTerminal = class {
      open() {}
      close() {}
      refit() {}
      setTheme() {}
      setFontSize() {}
      setScaleObserver() {}
      setOptimisticEcho() {}
    }
    for (const fn of docListeners.click ?? []) {
      await fn({target: openRowStub, stopPropagation() {}})
    }
    expect(els.get('session')!.classList.contains('on')).toBe(true)

    const menuCloseBtn = els.get('sCloseSession')!
    // First tap arms the menu item
    menuCloseBtn.onclick({stopPropagation() {}})
    expect(menuCloseBtn.classList.contains('armed')).toBe(true)
    expect(menuCloseBtn.textContent).toBe('Tap again to close')
    expect(posted.filter((p) => p.path === '/api/close').length).toBe(1)

    // Second tap confirms, closes the pane via /api/close, and exits the session view
    menuCloseBtn.onclick({stopPropagation() {}})
    await new Promise((r) => setTimeout(r, 20))
    expect(posted.filter((p) => p.path === '/api/close')).toEqual([
      {path: '/api/close', body: {pane: 't1'}},
      {path: '/api/close', body: {pane: 'mini/t2'}},
    ])
    expect(els.get('session')!.classList.contains('on')).toBe(false)
    push(agents)
    expect(els.get('shell')!.innerHTML).not.toContain('data-close-pane="mini/t2"')
    // A failed close must restore only its own row while both successes are hidden.
    agents.push({...agents[0]!, pane: 't3'})
    push(agents)
    closeBtnStub.dataset.closePane = 't3'
    for (let tap = 0; tap < 2; tap++) {
      for (const fn of docListeners.click ?? []) await fn({target: closeBtnStub, stopPropagation() {}})
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(posted.some(p => p.path === '/api/close' && p.body.pane === 't3')).toBe(true)
    expect(els.get('shell')!.innerHTML).toContain('data-close-pane="t3"')
    expect(els.get('shell')!.innerHTML).not.toContain('data-close-pane="t1"')
    now = 15_000
    push(agents)
    expect(els.get('shell')!.innerHTML).toContain('data-close-pane="t1"')
  })

  test('web Desktops tab defaults Stream and Watch to direct top-level tabs without embedded viewer chrome', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const appJs = readFileSync(join(webDir, 'app.js'), 'utf8')
    const indexHtml = readFileSync(join(webDir, 'index.html'), 'utf8')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')

    // No embedded iframe desktop viewer or separate Direct Tab / Watch Only labels
    expect(indexHtml).not.toContain('id="desktopViewer"')
    expect(indexHtml).not.toContain('id="dvFrame"')
    expect(appJs).not.toContain('data-stream-tab')
    expect(appJs).not.toContain('Direct Tab')
    expect(appJs).not.toContain('Watch Only')
    expect(appJs).not.toContain('openDesktopViewer')
    expect(css).not.toContain('.dview-frame')

    // Stream/Connect and Watch both launch in direct top-level tab mode
    expect(readFileSync(join(webDir, '../frontend/src/Desktops.tsx'), 'utf8')).toMatch(/>\s*Watch\s*<\/button>/)
    expect(appJs).toContain("const tabWin = window.open('about:blank', '_blank')")
    expect(appJs).toContain("if (!readOnly && machine !== 'this-mac')")
    expect(appJs).toContain('openDesktopTab(tabWin, launch.url)')
    expect(appJs).toContain('openDesktopTab(tabWin, `/desktop/${encodeURIComponent(id)}/`)')
  })

  test('VoxlStreamSettings defaults to sharp High Profile with audio-friendly 2 Mbps floor, validates/clamps overrides, builds CLI flags, and persists to disk', () => {
    // Sharp default upgrades x264 from ultrafast Baseline to superfast High Profile with crisp CRF,
    // 2-45 Mbps floor/ceiling (letting RateCtl back off under jitter so audio doesn't choke), and adaptive audio buffer
    expect(DEFAULT_VOXL_SETTINGS.profile).toBe('sharp')
    expect(DEFAULT_VOXL_SETTINGS.preset).toBe('superfast')
    expect(DEFAULT_VOXL_SETTINGS.crf).toBe(18)
    expect(DEFAULT_VOXL_SETTINGS.paintoverCrf).toBe(12)
    expect(DEFAULT_VOXL_SETTINGS.minKbps).toBe(2000)
    expect(DEFAULT_VOXL_SETTINGS.maxKbps).toBe(45000)
    expect(DEFAULT_VOXL_SETTINGS.encoderThreads).toBe(4)
    expect(DEFAULT_VOXL_SETTINGS.audioBuffer).toBe('adaptive')
    expect(VOXL_PRESETS.balanced.minKbps).toBe(1500)
    expect(VOXL_PRESETS['low-bandwidth'].minKbps).toBe(1000)
    expect(VOXL_PRESETS['low-bandwidth'].audioBuffer).toBe('smooth')
    expect(VOXL_PRESETS.stock.audioBuffer).toBe('low')

    // Preset switching applies full preset while preserving showStats unless overridden
    const withStats = normalizeVoxlSettings({showStats: true, audioBuffer: 'smooth'}, DEFAULT_VOXL_SETTINGS)
    expect(withStats.showStats).toBe(true)
    expect(withStats.audioBuffer).toBe('smooth')
    expect(withStats.profile).toBe('sharp')
    const lowBw = normalizeVoxlSettings({profile: 'low-bandwidth'}, withStats)
    expect(lowBw.profile).toBe('low-bandwidth')
    expect(lowBw.framerate).toBe(30)
    expect(lowBw.minKbps).toBe(1000)
    expect(lowBw.maxKbps).toBe(12000)
    expect(lowBw.adaptiveThreads).toBe(true)
    expect(lowBw.audioBuffer).toBe('smooth')
    expect(lowBw.showStats).toBe(true)

    // Tweaking an individual knob flips profile to custom and clamps out-of-range inputs safely
    const custom = normalizeVoxlSettings({crf: 3, minKbps: 20000, maxKbps: 1000, stripes: 3, preset: 'bogus', audioBuffer: 'bogus'}, DEFAULT_VOXL_SETTINGS)
    expect(custom.profile).toBe('custom')
    expect(custom.crf).toBe(10)
    expect(custom.minKbps).toBe(20000)
    expect(custom.maxKbps).toBe(20000)
    expect(custom.stripes).toBe(1)
    expect(custom.preset).toBe('superfast')
    expect(custom.audioBuffer).toBe('adaptive')

    // CLI args include macOS capture options on macOS and exclude macOS-only flags on Linux
    const macArgs = voxlSettingsToArgs({...DEFAULT_VOXL_SETTINGS, enableResize: true, captureScale: 1.5, showCursor: true}, {platform: 'macos', readOnly: false})
    expect(macArgs).toContain('--preset=superfast')
    expect(macArgs).toContain('--crf=18')
    expect(macArgs).toContain('--paintover-crf=12')
    expect(macArgs).toContain('--min-kbps=2000')
    expect(macArgs).toContain('--max-kbps=45000')
    expect(macArgs).toContain('--encoder-threads=4')
    expect(macArgs).toContain('--capture-scale=1.5')
    expect(macArgs).toContain('--max-capture-pixels=4096000')
    expect(macArgs).toContain('--enable-resize')
    expect(macArgs).toContain('--show-cursor=true')

    const linuxArgs = voxlSettingsToArgs({...VOXL_PRESETS.stock, captureScale: 2, showCursor: true}, {platform: 'linux', readOnly: false})
    expect(linuxArgs).toContain('--preset=ultrafast')
    expect(linuxArgs).not.toContain('--capture-scale=2')
    expect(linuxArgs).not.toContain('--show-cursor=true')
    expect(linuxArgs.some((a) => a.startsWith('--encoder-threads='))).toBe(false)

    // Persistence across VoxlManager restarts
    const dataDir = makeTempDir('reflex-voxl-settings-')
    const m1 = new VoxlManager({home: dataDir, coreSock: join(dataDir, 'c.sock'), data: dataDir})
    try {
      expect(m1.getSettings().profile).toBe('sharp')
      const updated = m1.updateSettings({preset: 'veryfast', crf: 16, minKbps: 8000, showStats: true, audioBuffer: 'smooth'})
      expect(updated.settings.profile).toBe('custom')
      expect(updated.settings.preset).toBe('veryfast')
      expect(updated.settings.audioBuffer).toBe('smooth')
      expect(updated.args).toContain('--preset=veryfast')
      expect(updated.args).toContain('--crf=16')
    } finally {
      m1.close()
    }
    const m2 = new VoxlManager({home: dataDir, coreSock: join(dataDir, 'c.sock'), data: dataDir})
    try {
      expect(m2.getSettings().preset).toBe('veryfast')
      expect(m2.getSettings().crf).toBe(16)
      expect(m2.getSettings().minKbps).toBe(8000)
      expect(m2.getSettings().showStats).toBe(true)
      expect(m2.getSettings().audioBuffer).toBe('smooth')
    } finally {
      m2.close()
    }
  })

  test('daemon serves bundled terminal & symbol WOFF2 fonts with immutable caching and rejects traversal', async () => {
    const dataDir = makeTempDir('reflex-fonts-data-')
    const webDir = resolve(import.meta.dir, '../../web')
    const daemon = new Daemon(makeCfg(dataDir, webDir))
    activeDaemons.push(daemon)
    const dispatch = (path: string): Promise<Response> =>
      (daemon as unknown as {handleBunFetch(req: Request, srv: unknown): Promise<Response>}).handleBunFetch(
        new Request(`http://127.0.0.1:4200${path}`),
        {},
      )

    const fonts = [
      'geist-mono-1.7.0.woff2',
      'geist-mono-italic-1.7.0.woff2',
      'juliamono-symbols-0.63.2.woff2',
      'nerd-symbols-3.5.1.woff2',
    ]
    for (const f of fonts) {
      const res = await dispatch(`/fonts/${f}`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('font/woff2')
      expect(res.headers.get('cache-control')).toContain('immutable')
      const bytes = new Uint8Array(await res.arrayBuffer())
      // WOFF2 magic header: "wOF2"
      expect(String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!)).toBe('wOF2')
      expect(bytes.byteLength).toBeGreaterThan(10_000)
    }

    const missing = await dispatch('/fonts/does-not-exist.woff2')
    expect(missing.status).toBe(404)

    const traversal = await dispatch('/fonts/..%2Findex.html')
    expect(traversal.status).toBe(404)
  })

  test('web/term.js loads terminal symbol fonts, enables glyph rescaling, refreshes atlas on font load, and lazily loads Nerd Font PUA', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const css = readFileSync(join(webDir, 'styles.css'), 'utf8')
    const code = readFileSync(join(webDir, 'term.js'), 'utf8')

    expect(html).toContain('/fonts/geist-mono-1.7.0.woff2')
    expect(html).toContain('/fonts/juliamono-symbols-0.63.2.woff2')
    expect(css).toContain('font-family: "Reflex Mono"')
    expect(css).toContain('font-family: "Reflex Symbols"')
    expect(css).toContain('font-family: "Reflex Nerd Symbols"')

    let termOpts: any = null
    let atlasClears = 0
    let charMeasures = 0
    let refreshes = 0
    const fontLoads: Array<{spec: string; text: string}> = []
    let loadingDoneListener: (() => void) | null = null
    let removedListener = false
    const wsMessageListeners: Array<(ev: {data: unknown}) => void> = []

    class FakeTerminal {
      cols = 80
      rows = 24
      options: any
      buffer = {active: {type: 'normal', viewportY: 0, baseY: 0, length: 24, getLine: () => null}}
      modes = {mouseTrackingMode: 'none'}
      unicode = {activeVersion: '6'}
      _core = {
        _charSizeService: {
          measure: () => {
            charMeasures++
          },
        },
        _renderService: {dimensions: {css: {cell: {width: 7.2, height: 15}}}},
      }
      constructor(opts: any) {
        termOpts = opts
        this.options = {...opts}
      }
      loadAddon() {}
      open() {}
      onData() {}
      onScroll() {}
      reset() {}
      resize(c: number, r: number) {
        this.cols = c
        this.rows = r
      }
      write(_data: unknown, cb?: () => void) {
        if (cb) cb()
      }
      clearTextureAtlas() {
        atlasClears++
      }
      refresh() {
        refreshes++
      }
      dispose() {}
    }

    class FakeWebSocket {
      static OPEN = 1
      readyState = 1
      binaryType = ''
      addEventListener(type: string, fn: any) {
        if (type === 'message') wsMessageListeners.push(fn)
      }
      send() {}
      close() {}
    }

    const makeEl = () => ({
      style: {} as Record<string, string>,
      classList: {add() {}, remove() {}, toggle() {}},
      getBoundingClientRect: () => ({left: 0, top: 0, width: 390, height: 700}),
      addEventListener() {},
      removeEventListener() {},
    })

    const ctx: any = {
      console,
      Math,
      Number,
      String,
      Array,
      Map,
      Set,
      Promise,
      Uint8Array,
      ArrayBuffer,
      URLSearchParams,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      performance: {now: () => 0},
      location: {protocol: 'http:', host: '127.0.0.1:4200'},
      navigator: {},
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      Terminal: FakeTerminal,
      WebSocket: FakeWebSocket,
      document: {
        visibilityState: 'visible',
        addEventListener() {},
        removeEventListener() {},
        fonts: {
          load(spec: string, text = '') {
            fontLoads.push({spec, text})
            return Promise.resolve([])
          },
          addEventListener(type: string, fn: () => void) {
            if (type === 'loadingdone') loadingDoneListener = fn
          },
          removeEventListener(type: string, fn: () => void) {
            if (type === 'loadingdone' && fn === loadingDoneListener) removedListener = true
          },
        },
      },
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(code, ctx, {filename: 'web/term.js'})
    const ctrl = new ctx.ReflexTerminal({
      stageEl: makeEl(),
      mountEl: makeEl(),
      touchEl: makeEl(),
      getThemeTuple: () => ['#1a1b26', '#c0caf5', '#15161e '.repeat(16).trim()],
    })

    expect(termOpts.fontFamily).toContain('"Reflex Mono"')
    expect(termOpts.fontFamily).toContain('"Reflex Symbols"')
    expect(termOpts.fontFamily).toContain('"Reflex Nerd Symbols"')
    expect(termOpts.customGlyphs).toBe(true)
    expect(termOpts.rescaleOverlappingGlyphs).toBe(true)

    // Eager core fonts (Mono + Symbols) loaded immediately; Nerd Font stays lazy until PUA arrives
    expect(fontLoads.some((f) => f.spec.includes('"Reflex Mono"'))).toBe(true)
    expect(fontLoads.some((f) => f.spec.includes('"Reflex Symbols"') && f.text.includes('⏺') && f.text.includes('⎿'))).toBe(true)
    expect(fontLoads.some((f) => f.spec.includes('"Reflex Nerd Symbols"'))).toBe(false)

    await new Promise((r) => setTimeout(r, 60))
    expect(atlasClears).toBeGreaterThanOrEqual(1)
    expect(charMeasures).toBeGreaterThanOrEqual(1)
    expect(refreshes).toBeGreaterThanOrEqual(1)

    // Receiving non-PUA agy/claude glyphs does NOT trigger the 488 KB Nerd Font download
    ctrl.open('t1')
    const agyClaudeBytes = new TextEncoder().encode('⏺ Read(web/term.js)\r\n  ⎿  Done ✻ ⛁ ⠋\r\n❯ ')
    for (const fn of wsMessageListeners) fn({data: agyClaudeBytes.buffer})
    await new Promise((r) => setTimeout(r, 40))
    expect(fontLoads.some((f) => f.spec.includes('"Reflex Nerd Symbols"'))).toBe(false)

    // Receiving a Nerd Font PUA glyph lazily triggers Reflex Nerd Symbols load & atlas refresh
    const clearsBefore = atlasClears
    const puaBytes = new TextEncoder().encode('main \ue0b0 \uf07b reflex\r\n')
    for (const fn of wsMessageListeners) fn({data: puaBytes.buffer})
    await new Promise((r) => setTimeout(r, 60))
    expect(fontLoads.some((f) => f.spec.includes('"Reflex Nerd Symbols"'))).toBe(true)
    expect(atlasClears).toBeGreaterThan(clearsBefore)

    ctrl.destroy()
    expect(removedListener).toBe(true)
  })

  test('web/keyboard.js matches LocalTerm 5-row layout, avoids multi-word corner overlaps, and encodes terminal chords accurately', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const code = readFileSync(join(webDir, 'keyboard.js'), 'utf8')
    const appCode = readFileSync(join(webDir, 'app.js'), 'utf8')

    // /btw feature and legacy terminal Message/Keyboard/keybar chrome are removed from web UI
    const indexHtml = readFileSync(join(webDir, 'index.html'), 'utf8')
    const stylesCss = readFileSync(join(webDir, 'styles.css'), 'utf8')
    expect(appCode).not.toContain('/api/side')
    expect(appCode).not.toContain('btwMode')
    expect(appCode).not.toContain('sBtw')
    expect(indexHtml).not.toContain('id="keybar"')
    expect(indexHtml).not.toContain('id="inputModeSeg"')
    expect(indexHtml).not.toContain('id="ghost"')
    expect(indexHtml).not.toContain('data-imode=')
    expect(indexHtml).toContain('id="sdock" hidden')
    expect(indexHtml).toContain('id="sKbdBtn" aria-label="Show Code Keys" aria-pressed="false"')
    expect(indexHtml).not.toContain('id="kbdShow"')
    expect(indexHtml).toContain('id="sKbdToggle">Show Code Keys<')
    expect(appCode).not.toContain('renderKeybar')
    expect(appCode).not.toContain('setInputMode')
    expect(appCode).not.toContain("kbdShow")
    expect(appCode).toContain('let oskOpen = false')
    expect(appCode).toContain('getDynamicZones: () => kbdDynamicZones')
    expect(stylesCss).not.toContain('.keybar')
    expect(stylesCss).not.toContain('.mode-seg')
    expect(stylesCss).not.toContain('.kbd-fab')
    expect(stylesCss).toContain('.bar .kbd-toggle')
    const manifestJson = JSON.parse(readFileSync(join(webDir, 'manifest.json'), 'utf8'))
    expect(manifestJson.background_color).toBe('#0b0b0d')
    expect(manifestJson.icons.some((i: any) => i.purpose === 'maskable' && String(i.src).startsWith('/icon-maskable-512.png'))).toBe(true)
    expect(indexHtml).toContain('id="themeColorLight"')
    expect(indexHtml).toContain('media="(prefers-color-scheme: light)"')
    expect(indexHtml).toContain('media="(prefers-color-scheme: dark)"')
    const maskablePng = readFileSync(join(webDir, 'icon-maskable-512.png'))
    expect(maskablePng.readUInt32BE(16)).toBe(512)
    expect(maskablePng.readUInt32BE(20)).toBe(512)
    expect(maskablePng[25]).toBe(6) // RGBA
    const idatChunks: Buffer[] = []
    for (let pos = 8; pos + 12 <= maskablePng.length; ) {
      const len = maskablePng.readUInt32BE(pos)
      const type = maskablePng.subarray(pos + 4, pos + 8).toString('ascii')
      if (type === 'IDAT') idatChunks.push(maskablePng.subarray(pos + 8, pos + 8 + len))
      pos += 12 + len
    }
    const rawPixels = inflateSync(Buffer.concat(idatChunks))
    // First pixel (0,0) on scanline 0 has left=0, above=0, upperLeft=0 under all PNG filters.
    expect(rawPixels[4]).toBe(0)

    let keyFaceWrites = 0
    const makeKbdEl = (tag = 'div') => {
      const classes = new Set<string>()
      const attrs = new Map<string, string>()
      const listeners: Record<string, Array<(e: any) => void>> = {}
      let html = ''
      let text = ''
      const el: any = {
        tagName: tag.toUpperCase(),
        children: [] as any[],
        get textContent() {
          return text
        },
        set textContent(v: string) {
          if (el.parentElement?.dataset.keyId) keyFaceWrites++
          text = v
        },
        get innerHTML() {
          return html
        },
        set innerHTML(v: string) {
          if (el.parentElement?.dataset.keyId) keyFaceWrites++
          html = String(v)
          if (html === '') el.children.length = 0
        },
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        classList: {
          add(...cs: string[]) {
            cs.forEach((c) => classes.add(c))
          },
          remove(...cs: string[]) {
            cs.forEach((c) => classes.delete(c))
          },
          toggle(c: string, force?: boolean) {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c)
              else classes.add(c)
            } else if (force) classes.add(c)
            else classes.delete(c)
            return classes.has(c)
          },
          contains: (c: string) => classes.has(c),
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, String(v))
        },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        appendChild(child: any) {
          el.children.push(child)
          child.parentElement = el
          return child
        },
        remove() {
          if (el.parentElement) {
            el.parentElement.children = el.parentElement.children.filter((c: any) => c !== el)
          }
        },
        addEventListener(type: string, fn: (e: any) => void) {
          ;(listeners[type] ||= []).push(fn)
        },
        removeEventListener(type: string, fn: (e: any) => void) {
          if (listeners[type]) listeners[type] = listeners[type].filter((f) => f !== fn)
        },
        setPointerCapture() {},
        getBoundingClientRect: () => ({left: 0, top: 0, width: 390, height: 210}),
        _listeners: listeners,
      }
      return el
    }

    const ctx: any = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Map,
      Set,
      RegExp,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      navigator: {},
      document: {createElement: (tag: string) => makeKbdEl(tag)},
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(code, ctx, {filename: 'web/keyboard.js'})
    const {
      LAYOUT,
      buildCharOutput,
      buildSpecialOutput,
      computeSlideTarget,
      rectSignedDistance,
      createTapZoneModel,
      resolveKeyHit,
      create,
    } = ctx.ReflexKeyboard

    // Exact 5-row LocalTerm structure (number row + 3 QWERTY rows + bottom controls)
    expect(LAYOUT.rows.map((r: any) => r.cells.length)).toEqual([10, 10, 9, 9, 4])
    expect(LAYOUT.rows[0].cells.map((c: any) => c.center.label).join('')).toBe('1234567890')
    expect(LAYOUT.rows[1].cells.map((c: any) => c.center.label).join('')).toBe('qwertyuiop')
    expect(LAYOUT.rows[2].cells.map((c: any) => c.center.label).join('')).toBe('asdfghjkl')
    expect(LAYOUT.rows[3].cells[0].action).toBe('shift')
    expect(LAYOUT.rows[3].cells[8].action).toBe('backspace')
    expect(LAYOUT.rows[4].cells.map((c: any) => (c.type === 'char' ? c.center.label : c.action))).toEqual([
      'control',
      'alternate',
      'space',
      'enter',
    ])

    // Every visible corner/edge label is a single glyph or icon (except standalone "fn" in Ctrl NE) — no PgUp/PgDn/Home/End collisions
    for (const row of LAYOUT.rows) {
      for (const cell of row.cells) {
        if (!cell.alternates) continue
        const topCorners = [cell.alternates.northWest, cell.alternates.northEast].filter(Boolean)
        const botCorners = [cell.alternates.southWest, cell.alternates.southEast].filter(Boolean)
        for (const [dir, glyph] of Object.entries(cell.alternates) as Array<[string, any]>) {
          if (glyph.icon) continue
          const len = Array.from(String(glyph.label)).length
          if (glyph.label === 'fn') {
            expect(dir).toBe('northEast')
            expect(topCorners.length).toBe(1)
          } else {
            expect(len).toBe(1)
          }
          if (glyph.fnLabel) expect(Array.from(String(glyph.fnLabel)).length).toBe(1)
          if (glyph.shiftLabel) expect(Array.from(String(glyph.shiftLabel)).length).toBe(1)
        }
        // Bottom corners on the same key must never be multi-char words
        for (const g of botCorners as any[]) {
          if (!g.icon) expect(Array.from(String(g.label)).length).toBe(1)
        }
      }
    }

    // Key alternates match LocalTerm exactly
    expect(LAYOUT.rows[1].cells[0].alternates.northWest).toMatchObject({label: '⎋', output: '\x1b', name: 'esc'})
    expect(LAYOUT.rows[2].cells[0].alternates.northWest).toMatchObject({label: '⇥', output: '\t', name: 'tab'})
    expect(LAYOUT.rows[2].cells[8].alternates).toMatchObject({
      southEast: {label: "'", output: "'"},
      northEast: {label: '"', output: '"'},
    })
    expect(LAYOUT.rows[4].cells[0].alternates.northEast.action).toBe('function')
    expect(LAYOUT.rows[4].cells[0].alternates.southWest.action).toBe('attach-image')
    expect(LAYOUT.rows[4].cells[1].alternates.northEast).toMatchObject({label: '⌘', action: 'command'})
    expect(LAYOUT.rows[4].cells[1].alternates.southWest.action).toBe('keyboard-settings')
    expect(LAYOUT.rows[4].cells[3].alternates.southEast.action).toBe('dismiss')

    // Angle-gated slide detection leaves wrong-direction swipes free for drag-to-correct
    const enterAlts = LAYOUT.rows[4].cells[3].alternates
    expect(computeSlideTarget(18, 18, 18, enterAlts)?.direction).toBe('southEast')
    expect(computeSlideTarget(-18, 0, 18, enterAlts)).toBeNull()
    expect(computeSlideTarget(4, 4, 18, enterAlts)).toBeNull()

    // Terminal output semantics match LocalTerm
    const off = {shift: 'off', control: 'off', alternate: 'off', command: 'off', function: 'off'}
    expect(buildCharOutput({label: 'a', output: 'a'}, off)).toBe('a')
    expect(buildCharOutput({label: 'a', output: 'a'}, {...off, shift: 'oneShot'})).toBe('A')
    expect(buildCharOutput({label: 'c', output: 'c'}, {...off, control: 'oneShot'})).toBe('\x03')
    expect(buildCharOutput({label: 'b', output: 'b'}, {...off, alternate: 'oneShot'})).toBe('\x1bb')
    expect(buildCharOutput({label: '⇥', output: '\t'}, {...off, shift: 'oneShot'})).toBe('\x1b[Z')

    // Arrow editing + fn navigation remaps (no xterm ;3D/;5D leaks)
    expect(buildCharOutput({label: '←', output: '\x1b[D'}, {...off, alternate: 'oneShot'})).toBe('\x1bb')
    expect(buildCharOutput({label: '→', output: '\x1b[C'}, {...off, control: 'oneShot'})).toBe('\x1bf')
    expect(buildCharOutput({label: '←', output: '\x1b[D'}, {...off, command: 'oneShot'})).toBe('\x01')
    expect(buildCharOutput({label: '→', output: '\x1b[C'}, {...off, command: 'oneShot'})).toBe('\x05')
    expect(buildCharOutput({label: '↑', output: '\x1b[A'}, {...off, function: 'oneShot'})).toBe('\x1b[5~')
    expect(buildCharOutput({label: '↓', output: '\x1b[B'}, {...off, function: 'oneShot'})).toBe('\x1b[6~')
    expect(buildCharOutput({label: '←', output: '\x1b[D'}, {...off, function: 'oneShot'})).toBe('\x1b[H')
    expect(buildCharOutput({label: '→', output: '\x1b[C'}, {...off, function: 'oneShot'})).toBe('\x1b[F')

    // Backspace & Enter special outputs
    expect(buildSpecialOutput('backspace', off)).toBe('\x7f')
    expect(buildSpecialOutput('backspace', {...off, function: 'oneShot'})).toBe('\x1b[3~')
    expect(buildSpecialOutput('backspace', {...off, command: 'oneShot'})).toBe('\x15')
    expect(buildSpecialOutput('backspace', {...off, alternate: 'oneShot'})).toBe('\x1b\x7f')
    expect(buildSpecialOutput('enter', off)).toBe('\r')
    expect(buildSpecialOutput('enter', {...off, shift: 'oneShot'})).toBe('\x1b\r')
    expect(buildSpecialOutput('enter', {...off, shift: 'oneShot'}, {kittyKeyboardFlags: 1})).toBe('\x1b[13;2u')

    // DOM mount smoke test + full dynamic tap-zone pipeline tests
    const host = makeKbdEl('div')
    const emitted: string[] = []
    let dynamicEnabled = true
    const ctrl = create(host, {
      onData(seq: string) {
        emitted.push(seq)
      },
      getDynamicZones: () => dynamicEnabled,
      onAttachImage() {},
      onSettings() {},
      onDismiss() {},
    })
    ctrl.setScale('compact')
    expect(host.dataset.scale).toBe('compact')
    // 1 callout layer + 5 rows
    expect(host.children.length).toBe(6)

    // Assign realistic 390px phone flex layout rects to every rendered key
    const keyRects = new Map<string, {left: number; top: number; width: number; height: number}>()
    const rowY = [4, 46, 88, 130, 172]
    const rowH = [37, 37, 37, 37, 39]
    const gap = 5
    const totalW = 385
    for (let r = 0; r < LAYOUT.rows.length; r++) {
      const row = LAYOUT.rows[r]
      const rowEl = host.children[r + 1]
      const sumGrow = row.cells.reduce((acc: number, c: any) => acc + (c.grow ?? 1), 0)
      const availW = totalW - gap * (row.cells.length - 1)
      let x = 2
      for (let c = 0; c < row.cells.length; c++) {
        const w = (availW * (row.cells[c].grow ?? 1)) / sumGrow
        const rect = {left: x, top: rowY[r]!, width: w, height: rowH[r]!}
        const keyEl = rowEl.children[c]
        keyEl.getBoundingClientRect = () => rect
        const id = `${r}-${c}`
        keyRects.set(id, rect)
        x += w + gap
      }
    }

    const fire = (type: string, e: Record<string, any>) => {
      for (const fn of host._listeners[type] || []) fn({preventDefault() {}, pointerId: 1, ...e})
    }
    const tapAt = (x: number, y: number, pointerId = 1) => {
      fire('pointerdown', {clientX: x, clientY: y, pointerId})
      fire('pointerup', {clientX: x, clientY: y, pointerId})
    }
    const centerOf = (keyId: string) => {
      const r = keyRects.get(keyId)!
      return {x: r.left + r.width / 2, y: r.top + r.height / 2}
    }

    // 1. Wide-key edge accuracy: tapping 2px inside the left edge of spacebar hits space (not alt!)
    const spaceRect = keyRects.get('4-2')!
    const altRect = keyRects.get('4-1')!
    expect(rectSignedDistance(spaceRect.left + 2, spaceRect.top + spaceRect.height / 2, spaceRect)).toBeLessThan(0)
    expect(rectSignedDistance(spaceRect.left + 2, spaceRect.top + spaceRect.height / 2, altRect)).toBeGreaterThan(0)
    const spaceHit = resolveKeyHit(
      spaceRect.left + 2,
      spaceRect.top + spaceRect.height / 2,
      [
        {keyId: '4-1', cell: LAYOUT.rows[4].cells[1], rect: altRect},
        {keyId: '4-2', cell: LAYOUT.rows[4].cells[2], rect: spaceRect},
      ],
      {useDynamic: false},
    )
    expect(spaceHit.keyId).toBe('4-2')

    // 2. Predictive dynamic tap zone: after 'q', tapping 2px inside neighbor 'y' near 'u' resolves to 'u',
    //    while a deliberate center tap on 'y' still resolves to 'y'.
    const qCenter = centerOf('1-0')
    const yRect = keyRects.get('1-5')!
    const uRect = keyRects.get('1-6')!
    // Ordinary taps should leave all key labels and SVGs mounted.
    keyFaceWrites = 0
    tapAt(qCenter.x, qCenter.y)
    expect(keyFaceWrites).toBe(0)
    expect(emitted.at(-1)).toBe('q')
    // Rim tap 2px inside 'y' on the side closest to 'u'
    tapAt(yRect.left + yRect.width - 2, yRect.top + yRect.height / 2)
    expect(emitted.at(-1)).toBe('u')

    // Two-thumb rollover: finger 1 still down on 'q' when finger 2 hits 'y' rim -> predicts 'u' immediately
    ctrl.resetContext()
    fire('pointerdown', {clientX: qCenter.x, clientY: qCenter.y, pointerId: 11})
    fire('pointerdown', {clientX: yRect.left + yRect.width - 2, clientY: yRect.top + yRect.height / 2, pointerId: 12})
    fire('pointerup', {clientX: qCenter.x, clientY: qCenter.y, pointerId: 11})
    fire('pointerup', {clientX: yRect.left + yRect.width - 2, clientY: yRect.top + yRect.height / 2, pointerId: 12})
    expect(emitted.slice(-2)).toEqual(['q', 'u'])

    // Deliberate center tap on 'y' after 'q' is never stolen by 'u'
    ctrl.resetContext()
    tapAt(qCenter.x, qCenter.y)
    tapAt(yRect.left + yRect.width / 2, yRect.top + yRect.height / 2)
    expect(emitted.at(-1)).toBe('y')

    // Disabling dynamic tap zones keeps the rim tap strictly on 'y'
    ctrl.resetContext()
    dynamicEnabled = false
    tapAt(qCenter.x, qCenter.y)
    tapAt(yRect.left + yRect.width - 2, yRect.top + yRect.height / 2)
    expect(emitted.at(-1)).toBe('y')
    dynamicEnabled = true

    // 3. Shell subcommands, session vocabulary, and backspace context restoration
    const model = createTapZoneModel()
    for (const ch of 'git ') model.recordOutput(ch, off)
    const gitBonuses = model.predict(14)
    expect((gitBonuses.get('s') ?? 0)).toBeGreaterThan((gitBonuses.get('z') ?? 0) + 3)
    for (const ch of 'stat') model.recordOutput(ch, off)
    const statBonuses = model.predict(14)
    expect((statBonuses.get('u') ?? 0)).toBeGreaterThan(8)
    // Mis-type 'r' then backspace -> 'u' is predicted again
    model.recordOutput('r', off)
    model.recordBackspace(off)
    expect((model.predict(14).get('u') ?? 0)).toBeGreaterThan(8)
    // Session vocabulary learns custom project identifiers on completion
    model.reset()
    for (const ch of 'voxlstream ') model.recordOutput(ch, off)
    for (const ch of 'voxlst') model.recordOutput(ch, off)
    expect((model.predict(14).get('r') ?? 0)).toBeGreaterThan(7)

    // 4. Special key safety: tapping inside backspace is NEVER stolen by a strongly predicted neighbor ('l' or 'm')
    ctrl.resetContext()
    const bsRect = keyRects.get('3-8')!
    const hC = centerOf('2-5')
    const eC = centerOf('1-2')
    const lC = centerOf('2-8')
    tapAt(hC.x, hC.y)
    tapAt(eC.x, eC.y)
    tapAt(lC.x, lC.y) // 'hel' strongly predicts 'l' right above backspace
    // Tap 1.5px inside top edge of backspace
    tapAt(bsRect.left + bsRect.width / 2, bsRect.top + 1.5)
    expect(emitted.at(-1)).toBe('\x7f')

    // 5. Modifier chord safety: with Ctrl active, dynamic char bias is disabled (no accidental Ctrl+C / Ctrl+U)
    ctrl.resetContext()
    tapAt(qCenter.x, qCenter.y)
    const ctrlC = centerOf('4-0')
    tapAt(ctrlC.x, ctrlC.y) // one-shot Ctrl
    // Tap 2px inside 'y' rim toward 'u' -> must emit Ctrl+Y (\x19), NOT Ctrl+U (\x15)!
    tapAt(yRect.left + yRect.width - 2, yRect.top + yRect.height / 2)
    expect(emitted.at(-1)).toBe('\x19')

    // 6. Drag-to-correct stays WYSIWYG (unbiased) during pointermove
    ctrl.resetContext()
    tapAt(qCenter.x, qCenter.y)
    // Start on 'u', drag left onto 'y' -> must commit 'y', never pulled back to 'u'
    fire('pointerdown', {clientX: uRect.left + uRect.width / 2, clientY: uRect.top + uRect.height / 2, pointerId: 9})
    fire('pointermove', {clientX: yRect.left + yRect.width - 2, clientY: yRect.top + yRect.height / 2, pointerId: 9})
    fire('pointerup', {clientX: yRect.left + yRect.width - 2, clientY: yRect.top + yRect.height / 2, pointerId: 9})
    expect(emitted.at(-1)).toBe('y')

    // 7. Adaptive thumb-offset calibration converges gently and respects hard clamp
    ctrl.resetContext()
    const fRect = keyRects.get('2-3')!
    for (let i = 0; i < 30; i++) {
      // Consistently tap 6px below center (still >2px inside key rect)
      tapAt(fRect.left + fRect.width / 2, fRect.top + fRect.height / 2 + 6)
    }
    const st = ctrl.getTapZoneState()
    expect(st.offset.y).toBeGreaterThan(2.5)
    expect(st.offset.y).toBeLessThanOrEqual(4.5)
    expect(Math.abs(st.offset.x)).toBeLessThanOrEqual(3.5)
    ctrl.resetContext()
    expect(ctrl.getTapZoneState().offset).toEqual({x: 0, y: 0})

    // Modifier changes still update the affected faces and revert after one key.
    const shift = centerOf('3-0')
    const qFace = host.children[2].children[0].children.at(-1)
    const deleteFace = host.children[4].children[8].children.at(-1)
    const originalDelete = deleteFace.innerHTML
    tapAt(shift.x, shift.y)
    expect(qFace.textContent).toBe('Q')
    tapAt(qCenter.x, qCenter.y)
    expect(emitted.at(-1)).toBe('Q')
    expect(qFace.textContent).toBe('q')

    const fnCorner = {clientX: ctrlC.x + 24, clientY: ctrlC.y - 24}
    fire('pointerdown', {clientX: ctrlC.x, clientY: ctrlC.y})
    fire('pointermove', fnCorner)
    fire('pointerup', fnCorner)
    expect(deleteFace.innerHTML).not.toBe(originalDelete)
    tapAt(qCenter.x, qCenter.y)
    expect(deleteFace.innerHTML).toBe(originalDelete)

    ctrl.destroy()
    expect(host.children.length).toBe(0)
  })

  test('web/optimistic-echo.js predicts cleanly across shells, Claude Code TUIs, spaces, backspace, Enter, RTT probes, and safety gates', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const code = readFileSync(join(webDir, 'optimistic-echo.js'), 'utf8')
    const ctx: any = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Map,
      Set,
      RegExp,
      performance: {now: () => 0},
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx
    vm.runInNewContext(code, ctx, {filename: 'web/optimistic-echo.js'})

    const {OptimisticEcho, findTypingAnchor, isSingleCellPrintable, constants} = ctx.ReflexOptimisticEcho

    // Single-cell printable classifier
    expect(isSingleCellPrintable('a')).toBe(true)
    expect(isSingleCellPrintable(' ')).toBe(true)
    expect(isSingleCellPrintable('é')).toBe(true)
    expect(isSingleCellPrintable('ab')).toBe(false)
    expect(isSingleCellPrintable('\r')).toBe(false)
    expect(isSingleCellPrintable('\x1b[A')).toBe(false)
    expect(isSingleCellPrintable('🔥')).toBe(false)
    expect(isSingleCellPrintable('中')).toBe(false)

    // Deterministic fake terminal grid + manual clock/timer scheduler
    function makeGrid(cols = 80, rows = 24) {
      const cells = Array.from({length: rows}, () =>
        Array.from({length: cols}, () => ({ch: ' ', isInverse: false, isDim: false, isMuted: false, bgHex: null as string | null})),
      )
      const screen: any = {
        cols,
        rows,
        themeBgHex: '#1a1b26',
        isAlternate: false,
        isScrolledUp: false,
        cursorHidden: false,
        cursorX: 0,
        cursorY: 0,
        getCell(r: number, c: number) {
          if (r < 0 || r >= rows || c < 0 || c >= cols) {
            return {ch: ' ', isInverse: false, isDim: false, isMuted: false, bgHex: null}
          }
          return cells[r]![c]!
        },
        getRowText(r: number) {
          if (r < 0 || r >= rows) return ''
          return cells[r]!.map((cell) => cell.ch).join('')
        },
        put(
          r: number,
          c: number,
          text: string,
          opts: {isInverse?: boolean; isDim?: boolean; isMuted?: boolean; bgHex?: string | null} = {},
        ) {
          const chars = Array.from(text)
          for (let i = 0; i < chars.length && c + i < cols; i++) {
            cells[r]![c + i] = {
              ch: chars[i]!,
              isInverse: !!opts.isInverse,
              isDim: !!opts.isDim,
              isMuted: !!(opts.isDim || opts.isMuted),
              bgHex: opts.bgHex ?? null,
            }
          }
        },
        clearRow(r: number) {
          for (let c = 0; c < cols; c++) {
            cells[r]![c] = {ch: ' ', isInverse: false, isDim: false, isMuted: false, bgHex: null}
          }
        },
      }
      return screen
    }

    function makeHarness(opts: {isRemote?: boolean; enabled?: boolean} = {}) {
      let nowMs = 1000
      let nextTimerId = 1
      const timers = new Map<number, {at: number; fn: () => void}>()
      const screen = makeGrid(80, 24)
      const renders: any[] = []
      const echo = new OptimisticEcho({
        enabled: opts.enabled ?? true,
        isRemote: opts.isRemote ?? true,
        readScreen: () => screen,
        onRender: (s: any) => renders.push(s),
        now: () => nowMs,
        setTimer: (fn: () => void, ms: number) => {
          const id = nextTimerId++
          timers.set(id, {at: nowMs + ms, fn})
          return id
        },
        clearTimer: (id: number) => {
          timers.delete(id)
        },
      })
      const advance = (ms: number) => {
        nowMs += ms
        let fired = true
        while (fired) {
          fired = false
          for (const [id, t] of Array.from(timers.entries())) {
            if (t.at <= nowMs) {
              timers.delete(id)
              t.fn()
              fired = true
            }
          }
        }
      }
      return {echo, screen, renders, advance, getNow: () => nowMs}
    }

    // 1. Remote shell: predicts on keystroke 1 and confirms progressively without flicker
    {
      const h = makeHarness({isRemote: true})
      h.screen.put(5, 0, '$ ')
      h.screen.cursorY = 5
      h.screen.cursorX = 2

      h.echo.onInput('h')
      h.echo.onInput('e')
      h.echo.onInput('l')
      h.echo.onInput('l')
      h.echo.onInput('o')
      expect(h.echo.getOverlayState()).toEqual({row: 5, col: 2, text: 'hello', clearCols: 6, showCaret: true, bgHex: null})

      // Partial echo arrives ("he") after 120ms
      h.advance(120)
      h.screen.put(5, 2, 'he')
      h.screen.cursorX = 4
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toEqual({row: 5, col: 4, text: 'llo', clearCols: 4, showCaret: true, bgHex: null})
      expect(h.echo.emaRttMs).toBe(120)

      // Remaining "llo" arrives
      h.advance(30)
      h.screen.put(5, 4, 'llo')
      h.screen.cursorX = 7
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toBeNull()
      expect(h.echo.hasPending()).toBe(false)
    }

    // 2. Space confirmation guard: pre-existing blanks must NOT falsely confirm an un-echoed space
    {
      const h = makeHarness({isRemote: true})
      h.screen.put(5, 0, '$ ')
      h.screen.cursorY = 5
      h.screen.cursorX = 2

      h.echo.onInput(' ')
      h.echo.onInput('a')
      expect(h.echo.getOverlayState()?.text).toBe(' a')

      // Unrelated frame arrives before PTY echoes the space: cell (5,2) is already ' ', cursor still at 2
      h.advance(40)
      h.screen.put(0, 0, 'tick')
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toEqual({row: 5, col: 2, text: ' a', clearCols: 3, showCaret: true, bgHex: null})

      // Now PTY moves cursor past space (to col 3) without 'a' yet -> space confirms!
      h.advance(60)
      h.screen.cursorX = 3
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toEqual({row: 5, col: 3, text: 'a', clearCols: 2, showCaret: true, bgHex: null})

      // Now 'a' arrives -> clears completely
      h.screen.put(5, 3, 'a')
      h.screen.cursorX = 4
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toBeNull()
    }

    // 3. Claude Code hidden hardware cursor + isolated inverse cell + dim placeholder + spinner + row shift
    {
      const h = makeHarness({isRemote: true})
      h.screen.cursorHidden = true
      h.screen.put(10, 0, '❯ ')
      h.screen.put(10, 2, 'T', {isInverse: true, isDim: true})
      h.screen.put(10, 3, 'ry "fix tests"', {isDim: true})
      // Right-aligned status hint separated by >=2 spaces must NOT be covered by placeholderClearCols
      h.screen.put(10, 50, 'shift+tab', {isDim: true})

      const anchor = findTypingAnchor(h.screen)
      expect(anchor).not.toBeNull()
      expect(anchor.row).toBe(10)
      expect(anchor.col).toBe(2)
      expect(anchor.placeholderClearCols).toBe('Try "fix tests"'.length)

      // Typing 'T' (collides with dim placeholder 'T') must NOT prematurely confirm on a spinner tick
      h.echo.onInput('T')
      h.echo.onInput('h')
      expect(h.echo.getOverlayState()).toEqual({
        row: 10,
        col: 2,
        text: 'Th',
        clearCols: 'Try "fix tests"'.length,
        showCaret: true,
        bgHex: null,
      })

      // Spinner animates on row 8 -> head cell unchanged -> overlay stays rock steady!
      h.advance(50)
      h.screen.put(8, 0, '✻ Thinking…')
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()?.text).toBe('Th')

      // Streaming output pushes prompt down 1 row (10 -> 11) and echoes 'T' (non-dim) with inverse cursor at col 3
      h.advance(70)
      h.screen.clearRow(10)
      h.screen.put(11, 0, '❯ T')
      h.screen.put(11, 3, ' ', {isInverse: true})
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()?.row).toBe(11)
      expect(h.echo.getOverlayState()?.col).toBe(3)
      expect(h.echo.getOverlayState()?.text).toBe('h')

      // 'h' echoes at row 11, col 3
      h.screen.put(11, 3, 'h')
      h.screen.put(11, 4, ' ', {isInverse: true})
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toBeNull()
    }

    // 4. Optimistic Backspace + transient echo suppression (abc⌫d)
    {
      const h = makeHarness({isRemote: true})
      h.screen.put(4, 0, '$ ')
      h.screen.cursorY = 4
      h.screen.cursorX = 2

      h.echo.onInput('a')
      h.echo.onInput('b')
      h.echo.onInput('c')
      h.echo.onInput('\x7f')
      expect(h.echo.getOverlayState()?.text).toBe('ab')
      h.echo.onInput('d')
      expect(h.echo.getOverlayState()?.text).toBe('abd')

      // 'a' and 'b' confirm, leaving 'd' at col 4
      h.advance(80)
      h.screen.put(4, 2, 'ab')
      h.screen.cursorX = 4
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toEqual({row: 4, col: 4, text: 'd', clearCols: 2, showCaret: true, bgHex: null})

      // Pre-backspace 'c' briefly arrives at col 4 -> suppressed by recentlyPopped (no mismatch wipe!)
      h.advance(20)
      h.screen.put(4, 4, 'c')
      h.screen.cursorX = 5
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()?.text).toBe('d')

      // Backspace + 'd' settles at col 4 -> confirmed!
      h.advance(20)
      h.screen.put(4, 4, 'd')
      h.screen.cursorX = 5
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toBeNull()
    }

    // 5. Enter freezes pending overlay (without caret) until next PTY frame or FREEZE_MAX_MS
    {
      const h = makeHarness({isRemote: true})
      h.screen.put(3, 0, '$ ')
      h.screen.cursorY = 3
      h.screen.cursorX = 2

      h.echo.onInput('l')
      h.echo.onInput('s')
      h.echo.onInput('\r')
      expect(h.echo.getOverlayState()).toEqual({row: 3, col: 2, text: 'ls', clearCols: 3, showCaret: false, bgHex: null})
      h.advance(constants.FREEZE_MAX_MS + 10)
      expect(h.echo.getOverlayState()).toBeNull()

      // Also clears immediately when PTY frame arrives after Enter
      h.advance(500)
      h.echo.onInput('p')
      h.echo.onInput('\r')
      expect(h.echo.getOverlayState()?.showCaret).toBe(false)
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toBeNull()
    }

    // 6. Safety gates: alt-screen, scrolled-up, password prompts, choice menus, mid-line text, box borders
    {
      const s = makeGrid(80, 24)
      s.put(5, 0, '$ ')
      s.cursorY = 5
      s.cursorX = 2

      s.isAlternate = true
      expect(findTypingAnchor(s)).toBeNull()
      s.isAlternate = false

      s.isScrolledUp = true
      expect(findTypingAnchor(s)).toBeNull()
      s.isScrolledUp = false

      // Password prompts (same line & previous line)
      s.clearRow(5)
      s.put(5, 0, 'Password: ')
      s.cursorX = 10
      expect(findTypingAnchor(s)).toBeNull()

      s.clearRow(5)
      s.put(4, 0, '[sudo] password for tom:')
      s.cursorY = 5
      s.cursorX = 0
      expect(findTypingAnchor(s)).toBeNull()

      s.clearRow(4)
      s.put(5, 0, "Enter passphrase for key '/Users/dev/.ssh/id_ed25519': ")
      s.cursorX = 55
      expect(findTypingAnchor(s)).toBeNull()

      s.clearRow(5)
      s.put(5, 0, "Password for 'https://tom@github.com': ")
      s.cursorX = 39
      expect(findTypingAnchor(s)).toBeNull()

      // Numbered choice menu & y/N prompt
      s.clearRow(4)
      s.clearRow(5)
      s.put(5, 0, '❯ 1. Yes, allow ')
      s.cursorY = 5
      s.cursorX = 16
      expect(findTypingAnchor(s)).toBeNull()

      s.clearRow(5)
      s.put(5, 0, 'Continue? [y/N] ')
      s.cursorX = 16
      expect(findTypingAnchor(s)).toBeNull()

      // Mid-line real non-dim text
      s.clearRow(5)
      s.put(5, 0, '$ hello')
      s.cursorX = 3 // sitting on 'e'
      expect(findTypingAnchor(s)).toBeNull()

      // Box border caps maxLen cleanly so overlay never stomps right border
      s.clearRow(5)
      s.put(5, 0, '│ >       │')
      s.cursorX = 4
      const bordered = findTypingAnchor(s)
      expect(bordered).not.toBeNull()
      expect(bordered.maxLen).toBe(5) // cols 4..8 + 1 caret col before border at col 10
    }

    // 7. Watchdog expiry + cooldown & consecutive true mismatches -> cooldown
    {
      const h = makeHarness({isRemote: true})
      h.screen.put(5, 0, '$ ')
      h.screen.cursorY = 5
      h.screen.cursorX = 2

      h.echo.onInput('x')
      expect(h.echo.getOverlayState()?.text).toBe('x')
      h.advance(constants.WATCHDOG_MS + 10)
      expect(h.echo.getOverlayState()).toBeNull()

      // During cooldown, new keystrokes stay silent
      h.advance(500)
      h.echo.onInput('y')
      expect(h.echo.getOverlayState()).toBeNull()

      // After cooldown expires, predictions resume
      h.advance(constants.COOLDOWN_MS)
      h.echo.onInput('z')
      expect(h.echo.getOverlayState()?.text).toBe('z')

      // 2 consecutive true mismatches trigger cooldown
      h.screen.put(5, 2, 'Q')
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toBeNull()

      h.screen.clearRow(5)
      h.screen.put(5, 0, '$ ')
      h.screen.cursorX = 2
      h.echo.onInput('a')
      expect(h.echo.getOverlayState()?.text).toBe('a')
      h.screen.put(5, 2, 'W')
      h.echo.onOutputApplied()
      expect(h.echo.getOverlayState()).toBeNull()

      // Now in cooldown: next keystroke must not predict
      h.screen.clearRow(5)
      h.screen.put(5, 0, '$ ')
      h.screen.cursorX = 2
      h.echo.onInput('b')
      expect(h.echo.getOverlayState()).toBeNull()
    }

    // 8. Local link silent RTT probe: stays silent on fast localhost, activates automatically if slow
    {
      const fast = makeHarness({isRemote: false})
      fast.screen.put(5, 0, '$ ')
      fast.screen.cursorY = 5
      fast.screen.cursorX = 2

      fast.echo.onInput('a')
      expect(fast.echo.getOverlayState()).toBeNull()
      expect(fast.renders.length).toBe(0)
      fast.advance(8)
      fast.screen.put(5, 2, 'a')
      fast.screen.cursorX = 3
      fast.echo.onOutputApplied()
      expect(fast.echo.emaRttMs).toBe(8)
      fast.echo.onInput('b')
      expect(fast.echo.getOverlayState()).toBeNull()

      // A handoff during the fresh 8 ms estimate should react within one
      // confirmed character, even on a nominally local connection.
      fast.advance(500)
      fast.echo.onInput('c')
      fast.advance(700)
      fast.screen.put(5, 3, 'c')
      fast.screen.cursorX = 4
      fast.echo.onOutputApplied()
      fast.echo.onInput('d')
      expect(fast.echo.getOverlayState()?.text).toBe('d')
      fast.echo.onInput('\r')
      fast.advance(450)
      expect(fast.echo.getOverlayState()?.text).toBe('d')
      fast.advance(800)
      expect(fast.echo.getOverlayState()).toBeNull()
      fast.advance(11000)
      fast.echo.onInput('e')
      expect(fast.echo.getOverlayState()).toBeNull()

      const slow = makeHarness({isRemote: false})
      slow.screen.put(5, 0, '$ ')
      slow.screen.cursorY = 5
      slow.screen.cursorX = 2

      slow.echo.onInput('a')
      expect(slow.echo.getOverlayState()).toBeNull() // probe is silent
      slow.advance(95)
      slow.screen.put(5, 2, 'a')
      slow.screen.cursorX = 3
      slow.echo.onOutputApplied()
      expect(slow.echo.emaRttMs).toBe(95)

      // Next keystroke predicts immediately because measured RTT > 45ms
      slow.echo.onInput('b')
      expect(slow.echo.getOverlayState()?.text).toBe('b')
    }

    // 9. Harness TUIs: pi (no prompt glyph between ──── rules), OpenCode (alt-screen + ┃ + card bg +
    //    non-dim muted placeholder + bg block cursor), Claude Code fullscreen alt-screen, Codex alt-screen,
    //    agy boxed input, while vim/less/htop alt-screen stay hard-blocked!
    {
      // pi: hidden cursor, inverse block at col 0 between horizontal rules, NO prompt glyph, row shift
      const pi = makeHarness({isRemote: true})
      pi.screen.isAlternate = true
      pi.screen.cursorHidden = true
      pi.screen.put(19, 0, '─'.repeat(60))
      pi.screen.put(20, 0, ' ', {isInverse: true})
      pi.screen.put(21, 0, '─'.repeat(60))
      pi.screen.put(22, 0, '~/VCS/reflex (main)')

      pi.echo.onInput('h')
      pi.echo.onInput('i')
      expect(pi.echo.getOverlayState()).toEqual({row: 20, col: 0, text: 'hi', clearCols: 3, showCaret: true, bgHex: null})

      // Streaming shifts pi box down by 1 row (20 -> 21) and echoes 'h'
      pi.screen.clearRow(19)
      pi.screen.clearRow(20)
      pi.screen.clearRow(21)
      pi.screen.put(20, 0, '─'.repeat(60))
      pi.screen.put(21, 0, 'h')
      pi.screen.put(21, 1, ' ', {isInverse: true})
      pi.screen.put(22, 0, '─'.repeat(60))
      pi.echo.onOutputApplied()
      expect(pi.echo.getOverlayState()).toEqual({row: 21, col: 1, text: 'i', clearCols: 2, showCaret: true, bgHex: null})

      // OpenCode: alt-screen, ┃ left border, shaded card bg (#24283b), non-dim muted placeholder,
      // bg-colored block cursor (#c0caf5), and card right edge stopping maxLen before col 42
      const oc = makeHarness({isRemote: true})
      oc.screen.isAlternate = true
      oc.screen.cursorHidden = true
      oc.screen.put(19, 0, ' '.repeat(42), {bgHex: '#24283b'})
      oc.screen.put(19, 0, '┃ ', {bgHex: '#24283b'})
      oc.screen.put(19, 2, 'A', {isMuted: true, bgHex: '#c0caf5'}) // bg block cursor over muted 'A'
      oc.screen.put(19, 3, 'sk anything...', {isMuted: true, bgHex: '#24283b'})
      oc.screen.put(20, 0, '╹' + '▀'.repeat(41))

      const ocAnchor = findTypingAnchor(oc.screen)
      expect(ocAnchor).not.toBeNull()
      expect(ocAnchor.row).toBe(19)
      expect(ocAnchor.col).toBe(2)
      expect(ocAnchor.surfaceBg).toBe('#24283b')
      expect(ocAnchor.maxLen).toBe(39) // card cols 2..41 minus 1 caret col
      expect(ocAnchor.placeholderClearCols).toBe('Ask anything...'.length)

      // Typing 'A' (matches muted placeholder 'A') must not falsely confirm on unrelated redraw
      oc.echo.onInput('A')
      oc.echo.onInput('d')
      expect(oc.echo.getOverlayState()).toEqual({
        row: 19,
        col: 2,
        text: 'Ad',
        clearCols: 'Ask anything...'.length,
        showCaret: true,
        bgHex: '#24283b',
      })
      oc.screen.put(2, 0, 'streaming token')
      oc.echo.onOutputApplied()
      expect(oc.echo.getOverlayState()?.text).toBe('Ad')

      // Real non-muted 'A' echoes + bg cursor moves to col 3
      oc.screen.put(19, 2, 'A', {isMuted: false, bgHex: '#24283b'})
      oc.screen.put(19, 3, ' ', {bgHex: '#c0caf5'})
      oc.echo.onOutputApplied()
      expect(oc.echo.getOverlayState()?.col).toBe(3)
      expect(oc.echo.getOverlayState()?.text).toBe('d')

      // Codex & agy in alt-screen with muted placeholders
      const cx = makeGrid(80, 24)
      cx.isAlternate = true
      cx.put(20, 0, '› ')
      cx.put(20, 2, 'Ask Codex to do anything', {isMuted: true})
      cx.cursorY = 20
      cx.cursorX = 2
      expect(findTypingAnchor(cx)?.placeholderClearCols).toBe('Ask Codex to do anything'.length)

      const agy = makeGrid(80, 24)
      agy.isAlternate = true
      agy.put(19, 0, '╭' + '─'.repeat(40) + '╮')
      agy.put(20, 0, '│ > ')
      agy.put(20, 4, 'Type a message...', {isMuted: true})
      agy.put(20, 41, '│')
      agy.put(21, 0, '╰' + '─'.repeat(40) + '╯')
      agy.cursorY = 20
      agy.cursorX = 4
      const agyAnchor = findTypingAnchor(agy)
      expect(agyAnchor?.maxLen).toBe(36)
      expect(agyAnchor?.placeholderClearCols).toBe('Type a message...'.length)

      // vim, less, and htop in alt-screen remain hard-blocked even if text has '>' or '#'
      const vim = makeGrid(80, 24)
      vim.isAlternate = true
      vim.put(18, 0, '> markdown quote line')
      vim.put(23, 0, '-- NORMAL --                                            18,2          Bot')
      vim.cursorY = 18
      vim.cursorX = 2
      expect(findTypingAnchor(vim)).toBeNull()

      const less = makeGrid(80, 24)
      less.isAlternate = true
      less.put(20, 0, '> line in pager')
      less.put(23, 0, '(END)')
      less.cursorY = 20
      less.cursorX = 2
      expect(findTypingAnchor(less)).toBeNull()

      const htop = makeGrid(80, 24)
      htop.isAlternate = true
      htop.put(3, 0, '  PID USER      PRI  NI  VIRT   RES   SHR S CPU% MEM%')
      htop.put(23, 0, 'F1Help  F2Setup F3Search F4Filter F5Tree F10Quit')
      htop.cursorY = 20
      htop.cursorX = 2
      expect(findTypingAnchor(htop)).toBeNull()
    }
  })

  test('web/term.js integrates ReflexOptimisticEcho for remote panes and daemon serves /optimistic-echo.js', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const html = readFileSync(join(webDir, 'index.html'), 'utf8')
    const echoCode = readFileSync(join(webDir, 'optimistic-echo.js'), 'utf8')
    const termCode = readFileSync(join(webDir, 'term.js'), 'utf8')

    // Script load order: optimistic-echo.js must precede term.js
    const echoIdx = html.indexOf('<script src="/optimistic-echo.js"></script>')
    const termIdx = html.indexOf('<script src="/term.js"></script>')
    expect(echoIdx).toBeGreaterThan(-1)
    expect(termIdx).toBeGreaterThan(echoIdx)

    // Daemon serves /optimistic-echo.js as JS
    const dataDir = makeTempDir('reflex-echo-asset-')
    const daemon = new Daemon(makeCfg(dataDir, webDir))
    activeDaemons.push(daemon)
    const res = await (daemon as unknown as {handleBunFetch(req: Request, srv: unknown): Promise<Response>}).handleBunFetch(
      new Request('http://127.0.0.1:4200/optimistic-echo.js'),
      {},
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type') || '').toContain('javascript')

    // Integration: ReflexTerminal + ReflexOptimisticEcho
    const grid = Array.from({length: 24}, () => Array.from({length: 80}, () => ({ch: ' ', inv: false, dim: false})))
    const putRow = (r: number, c: number, s: string) => {
      for (let i = 0; i < s.length; i++) grid[r]![c + i] = {ch: s[i]!, inv: false, dim: false}
    }
    putRow(2, 0, '$ ')

    const wsListeners: Record<string, Array<(ev: any) => void>> = {}
    const sentMsgs: any[] = []
    let csiHandlers: Array<{spec: any; fn: (params: number[]) => boolean}> = []

    class FakeTerminal {
      cols = 80
      rows = 24
      options: any
      buffer = {
        active: {
          type: 'normal',
          viewportY: 0,
          baseY: 0,
          length: 24,
          cursorX: 2,
          cursorY: 2,
          getLine: (y: number) => ({
            getCell: (x: number) => ({
              getChars: () => grid[y]?.[x]?.ch ?? ' ',
              isInverse: () => !!grid[y]?.[x]?.inv,
              isDim: () => !!grid[y]?.[x]?.dim,
            }),
            translateToString: () => (grid[y] || []).map((c) => c.ch).join(''),
          }),
        },
      }
      modes = {mouseTrackingMode: 'none'}
      unicode = {activeVersion: '6'}
      parser = {
        registerCsiHandler(spec: any, fn: (params: number[]) => boolean) {
          csiHandlers.push({spec, fn})
        },
      }
      _core = {
        _charSizeService: {measure() {}},
        _renderService: {dimensions: {css: {cell: {width: 8, height: 16}}}},
      }
      constructor(opts: any) {
        this.options = {...opts}
      }
      loadAddon() {}
      open() {}
      onData() {}
      onScroll() {}
      reset() {}
      resize(c: number, r: number) {
        this.cols = c
        this.rows = r
      }
      write(data: any, cb?: () => void) {
        if (data instanceof Uint8Array && data.length > 0) {
          const text = new TextDecoder().decode(data)
          if (text === 'h') {
            putRow(2, 2, 'h')
            this.buffer.active.cursorX = 3
          }
        }
        if (cb) cb()
      }
      clearTextureAtlas() {}
      refresh() {}
      dispose() {}
    }

    class FakeWebSocket {
      static OPEN = 1
      readyState = 1
      binaryType = ''
      addEventListener(type: string, fn: any) {
        ;(wsListeners[type] ||= []).push(fn)
      }
      send(raw: string) {
        sentMsgs.push(JSON.parse(raw))
      }
      close() {}
    }

    const makeEl = () => {
      const children: any[] = []
      return {
        hidden: false,
        className: '',
        innerHTML: '',
        children,
        style: {} as Record<string, string>,
        classList: {add() {}, remove() {}, toggle() {}},
        appendChild(child: any) {
          children.push(child)
          return child
        },
        querySelector() {
          return null
        },
        getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 400}),
        addEventListener() {},
        removeEventListener() {},
      }
    }

    const mountEl = makeEl()
    const ctx: any = {
      console,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Map,
      Set,
      RegExp,
      Promise,
      Uint8Array,
      ArrayBuffer,
      TextDecoder,
      URLSearchParams,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      performance: {now: () => 500},
      location: {protocol: 'http:', host: '127.0.0.1:4200', hostname: '127.0.0.1'},
      navigator: {},
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      Terminal: FakeTerminal,
      WebSocket: FakeWebSocket,
      document: {
        visibilityState: 'visible',
        createElement: () => makeEl(),
        addEventListener() {},
        removeEventListener() {},
      },
    }
    ctx.window = ctx
    ctx.self = ctx
    ctx.globalThis = ctx

    vm.runInNewContext(echoCode, ctx, {filename: 'web/optimistic-echo.js'})
    vm.runInNewContext(termCode, ctx, {filename: 'web/term.js'})

    const ctrl = new ctx.ReflexTerminal({
      stageEl: makeEl(),
      mountEl,
      touchEl: makeEl(),
      getThemeTuple: () => ['#1a1b26', '#c0caf5', '#15161e '.repeat(16).trim()],
    })

    // Overlay element mounted inside mountEl and DECTCEM handlers installed
    expect(mountEl.children.length).toBe(1)
    const overlayEl = mountEl.children[0]!
    expect(overlayEl.className).toBe('term-echo-overlay')
    expect(overlayEl.hidden).toBe(true)
    const hide = csiHandlers.find(h => h.spec.prefix === '?' && h.spec.final === 'l')!
    const show = csiHandlers.find(h => h.spec.prefix === '?' && h.spec.final === 'h')!
    const softReset = csiHandlers.find(h => h.spec.intermediates === '!' && h.spec.final === 'p')!
    for (const restore of [show, softReset]) {
      hide.fn([25])
      expect(ctrl._cursorHidden).toBe(true)
      restore.fn(restore === show ? [25] : [])
      expect(ctrl._cursorHidden).toBe(false)
    }

    // Open remote sandbox pane ("boat-1/t1"), simulate open + replay-end
    ctrl.open('boat-1/t1')
    for (const fn of wsListeners.open || []) fn({})
    for (const fn of wsListeners.message || []) fn({data: JSON.stringify({type: 'replay-end'})})

    // Keep the simulated link above the fast-echo cutoff for both predictions.
    let now = 1000
    ctrl._echo.now = () => now
    // Typing 'h' shows optimistic overlay immediately before remote echo arrives
    ctrl.sendInput('h')
    expect(sentMsgs.some((m) => m.type === 'input' && m.data === 'h')).toBe(true)
    expect(overlayEl.hidden).toBe(false)
    expect(ctrl.term.options.cursorInactiveStyle).toBe('none')
    expect(overlayEl.innerHTML).toContain('term-echo-ch')
    expect(overlayEl.innerHTML).toContain('>h<')

    // Remote echo arrives -> xterm writes 'h' -> callback reconciles and hides overlay
    now += 100
    const echoBytes = new TextEncoder().encode('h')
    for (const fn of wsListeners.message || []) fn({data: echoBytes.buffer})
    expect(overlayEl.hidden).toBe(true)
    expect(ctrl.term.options.cursorInactiveStyle).toBe('outline')

    // Disabling mid-prediction must also restore the real cursor.
    ctrl.sendInput('i')
    expect(ctrl.term.options.cursorInactiveStyle).toBe('none')
    ctrl.setOptimisticEcho(false)
    expect(overlayEl.hidden).toBe(true)
    expect(ctrl.term.options.cursorInactiveStyle).toBe('outline')
    ctrl.sendInput('j')
    expect(overlayEl.hidden).toBe(true)

    ctrl.destroy()
  })

  test('web/optimistic-echo.js + web/term.js open keyboard only when tapping the TUI editor area while preserving copy/scroll elsewhere', async () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const echoCode = readFileSync(join(webDir, 'optimistic-echo.js'), 'utf8')
    const termCode = readFileSync(join(webDir, 'term.js'), 'utf8')
    const appCode = readFileSync(join(webDir, 'app.js'), 'utf8')
    expect(appCode).toContain('onRequestKeyboard: () => {')

    const makeScreen = (
      lines: string[],
      opts: {
        cols?: number
        isAlternate?: boolean
        isScrolledUp?: boolean
        cursorHidden?: boolean
        cursorX?: number
        cursorY?: number
        bgRows?: Record<number, string>
        mutedRows?: number[]
        fakeCursor?: {row: number; col: number}
      } = {},
    ) => {
      const cols = opts.cols ?? 60
      const rows = lines.length
      const mutedSet = new Set(opts.mutedRows || [])
      return {
        cols,
        rows,
        themeBgHex: '#1a1b26',
        isAlternate: !!opts.isAlternate,
        isScrolledUp: !!opts.isScrolledUp,
        cursorHidden: !!opts.cursorHidden,
        cursorX: opts.cursorX ?? 0,
        cursorY: opts.cursorY ?? 0,
        getRowText: (r: number) => (lines[r] ?? '').padEnd(cols, ' '),
        getCell: (r: number, c: number) => {
          const text = lines[r] ?? ''
          const ch = c < text.length ? text[c]! : ' '
          return {
            ch,
            isInverse: !!(opts.fakeCursor && opts.fakeCursor.row === r && opts.fakeCursor.col === c),
            isDim: mutedSet.has(r) && ch !== ' ',
            isMuted: mutedSet.has(r) && ch !== ' ',
            bgHex: opts.bgRows?.[r] ?? null,
          }
        },
      }
    }

    const unitCtx: any = {window: {}, self: {}, globalThis: {}, console, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, parseInt}
    unitCtx.window = unitCtx
    unitCtx.self = unitCtx
    unitCtx.globalThis = unitCtx
    vm.runInNewContext(echoCode, unitCtx, {filename: 'web/optimistic-echo.js'})
    const {findTuiEditorRange} = unitCtx.ReflexOptimisticEcho

    // 1. Claude Code rule-sandwiched box (with transcript above and status bar below)
    const claudeLines = [
      ...Array(14).fill('⏺ Done! Output line to copy.'),
      '────────────────────────────────────────────────────────────',
      '❯ Try "fix typecheck errors"                                ',
      '────────────────────────────────────────────────────────────',
      '  ⏵⏵ bypass permissions on · esc to interrupt               ',
    ]
    expect(findTuiEditorRange(makeScreen(claudeLines, {cursorHidden: true}))).toEqual({top: 14, bottom: 16})
    // Scrolled up in history -> NEVER opens keyboard
    expect(findTuiEditorRange(makeScreen(claudeLines, {isScrolledUp: true}))).toBeNull()

    // 2. Pi rule-sandwiched empty editor box (even while agent is streaming with cursor hidden)
    const piLines = [
      ...Array(14).fill('Some streaming agent response text'),
      '────────────────────────────────────────────────────────────',
      '                                                            ',
      '─── esc to abort ───────────────────────────────────────────',
      '  ~/repo · sonnet                                           ',
    ]
    expect(findTuiEditorRange(makeScreen(piLines, {cursorHidden: true}))).toEqual({top: 14, bottom: 16})

    // 3. OpenCode / Amp left-accent shaded card near bottom
    const openCodeLines = [
      ...Array(14).fill('Transcript line'),
      '┃ Ask anything...                                           ',
      '┃                                                           ',
      '┃ Build · claude-sonnet-4                                   ',
      '  ctrl+p commands                                           ',
    ]
    expect(
      findTuiEditorRange(
        makeScreen(openCodeLines, {
          cursorHidden: true,
          bgRows: {14: '#24283b', 15: '#24283b', 16: '#24283b'},
          mutedRows: [14],
        }),
      ),
    ).toEqual({top: 14, bottom: 16})

    // 4. Codex shaded card near bottom (no ┃ accent, distinct card bg + › prompt)
    const codexLines = [
      ...Array(15).fill('Agent reply above'),
      '  › Implement feature                                       ',
      '                                                            ',
      '  ? for shortcuts · 100% left                               ',
    ]
    expect(
      findTuiEditorRange(
        makeScreen(codexLines, {
          cursorHidden: true,
          bgRows: {15: '#2a2e3f', 16: '#2a2e3f'},
          mutedRows: [15],
        }),
      ),
    ).toEqual({top: 15, bottom: 16})

    // 5. Permission choice menu is rejected (NOT a text editor)
    const menuLines = [
      ...Array(13).fill('Bash(rm -rf foo)'),
      '────────────────────────────────────────────────────────────',
      '❯ 1. Yes                                                    ',
      '  2. No                                                     ',
      '────────────────────────────────────────────────────────────',
    ]
    expect(findTuiEditorRange(makeScreen(menuLines, {cursorHidden: true}))).toBeNull()

    // 6. Alternate-screen vim NORMAL / less pager rejected
    const vimLines = [...Array(17).fill('const x = 1;'), '-- NORMAL --                                          1,1 Top']
    expect(findTuiEditorRange(makeScreen(vimLines, {isAlternate: true, cursorY: 5, cursorX: 2}))).toBeNull()

    // 7. Plain shell active prompt line opens only on the prompt row (not transcript rows above)
    const shellLines = [
      'npm test',
      '106 pass, 0 fail',
      '$ git status',
      '',
    ]
    expect(findTuiEditorRange(makeScreen(shellLines, {cursorY: 2, cursorX: 12}))).toEqual({top: 2, bottom: 3})

    // 8. End-to-end ReflexTerminal touch integration:
    //    tap inside editor -> onRequestKeyboard(); tap transcript -> no keyboard;
    //    tap URL -> opens URL without keyboard; long-press -> selects & copies without keyboard;
    //    desktop mouse -> ignored by touch layer.
    const screenLines = [
      'Visit https://example.com/docs for info                     ',
      'Output line that user may want to copy                      ',
      'Another transcript line                                     ',
      '────────────────────────────────────────────────────────────',
      '❯                                                           ',
      '────────────────────────────────────────────────────────────',
      '  status bar                                                ',
    ]
    const touchListeners: Record<string, Array<(e: any) => void>> = {}
    const makeEl = () => {
      const el: any = {
        style: {},
        children: [] as any[],
        classList: {add() {}, remove() {}, toggle() {}},
        getBoundingClientRect: () => ({left: 0, top: 0, width: 480, height: 140}),
        appendChild(c: any) {
          this.children.push(c)
          return c
        },
        setPointerCapture() {},
        addEventListener(ev: string, fn: (e: any) => void) {
          ;(touchListeners[ev] ??= []).push(fn)
        },
      }
      return el
    }

    let selectedRange: {col: number; row: number; len: number} | null = null
    let selectionText = ''
    let copiedText = ''
    let openedUrl = ''
    let keyboardRequests = 0
    let fakeNow = 1000

    class FakeTerminal {
      cols = 60
      rows = screenLines.length
      options: any = {fontSize: 12}
      modes = {mouseTrackingMode: 'none'}
      parser = {registerCsiHandler: () => {}}
      buffer = {
        active: {
          type: 'normal',
          viewportY: 0,
          baseY: 0,
          cursorX: 2,
          cursorY: 4,
          length: screenLines.length,
          getLine: (y: number) => ({
            translateToString: () => screenLines[y] ?? '',
            getCell: (c: number) => ({
              getChars: () => (screenLines[y] ?? '')[c] ?? ' ',
              isInverse: () => false,
              isDim: () => false,
              isBgRGB: () => false,
              isBgPalette: () => false,
              isFgDefault: () => true,
            }),
          }),
        },
      }
      _core = {_renderService: {dimensions: {css: {cell: {width: 8, height: 20}}}}}
      open() {}
      loadAddon() {}
      onData() {}
      onScroll() {}
      onTitleChange() {}
      hasSelection() {
        return selectionText.length > 0
      }
      clearSelection() {
        selectedRange = null
        selectionText = ''
      }
      select(col: number, row: number, len: number) {
        selectedRange = {col, row, len}
        selectionText = (screenLines[row] ?? '').slice(col, col + len)
      }
      getSelection() {
        return selectionText
      }
      dispose() {}
    }

    const touchEl = makeEl()
    const mountEl = makeEl()
    const stageEl = makeEl()
    const termCtx: any = {
      console,
      Math,
      Map,
      Set,
      Array,
      Object,
      Number,
      String,
      Boolean,
      RegExp,
      Promise,
      parseInt,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      performance: {now: () => fakeNow},
      location: {protocol: 'https:', host: 'example.ts.net', hostname: 'example.ts.net'},
      navigator: {
        clipboard: {
          writeText: async (txt: string) => {
            copiedText = txt
          },
        },
      },
      open: (u: string) => {
        openedUrl = u
        return null
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      Terminal: FakeTerminal,
      WebSocket: class {
        addEventListener() {}
        close() {}
      },
      document: {
        visibilityState: 'visible',
        createElement: () => makeEl(),
        addEventListener() {},
        removeEventListener() {},
      },
    }
    termCtx.window = termCtx
    termCtx.self = termCtx
    termCtx.globalThis = termCtx

    vm.runInNewContext(echoCode, termCtx, {filename: 'web/optimistic-echo.js'})
    vm.runInNewContext(termCode, termCtx, {filename: 'web/term.js'})

    const ctrl = new termCtx.ReflexTerminal({
      stageEl,
      mountEl,
      touchEl,
      getThemeTuple: () => ['#1a1b26', '#c0caf5', '#15161e '.repeat(16).trim()],
      onRequestKeyboard: () => {
        keyboardRequests++
      },
    })

    const fireTouch = (ev: string, x: number, y: number, pointerType = 'touch', pointerId = 1) => {
      for (const fn of touchListeners[ev] || []) {
        fn({pointerId, pointerType, button: 0, clientX: x, clientY: y, preventDefault() {}})
      }
    }

    // Tap transcript row 1 (y = 25 -> row 1): must NOT open keyboard
    fireTouch('pointerdown', 40, 25)
    fireTouch('pointerup', 40, 25)
    expect(keyboardRequests).toBe(0)

    // Tap URL on row 0 (col ~10 -> x = 80, y = 10): opens URL, must NOT open keyboard
    fireTouch('pointerdown', 80, 10)
    fireTouch('pointerup', 80, 10)
    expect(openedUrl).toBe('https://example.com/docs')
    expect(keyboardRequests).toBe(0)

    // Tap inside TUI editor row 4 (y = 85 -> row 4): MUST open keyboard!
    fireTouch('pointerdown', 80, 85)
    fireTouch('pointerup', 80, 85)
    expect(keyboardRequests).toBe(1)

    // Tap on top border of TUI editor row 3 (y = 65 -> row 3): MUST open keyboard!
    fireTouch('pointerdown', 80, 65)
    fireTouch('pointerup', 80, 65)
    expect(keyboardRequests).toBe(2)

    // Desktop mouse click on row 4: ignored by touch layer -> must NOT open keyboard!
    fireTouch('pointerdown', 80, 85, 'mouse')
    fireTouch('pointerup', 80, 85, 'mouse')
    expect(keyboardRequests).toBe(2)

    // Long-press (380ms) + drag on transcript row 1 -> selects & copies text, must NOT open keyboard!
    fireTouch('pointerdown', 0, 25, 'touch', 2)
    await new Promise((r) => setTimeout(r, 410))
    fireTouch('pointermove', 48, 25, 'touch', 2)
    fireTouch('pointerup', 48, 25, 'touch', 2)
    await new Promise((r) => setTimeout(r, 15))
    expect(selectedRange).not.toBeNull()
    expect(copiedText).toBe('Output ')
    expect(keyboardRequests).toBe(2)

    ctrl.destroy()
  })

  test('web/voxl-audio.js keeps bit-exact 1.0x pitch, adapts to jitter underruns, ignores long silence, trims quiet gaps, and fades without clicks', () => {
    const webDir = resolve(import.meta.dir, '../../web')
    const code = readFileSync(join(webDir, 'voxl-audio.js'), 'utf8')

    function makeWorklet(mode: 'adaptive' | 'low' | 'smooth') {
      let ProcessorCtor: any = null
      const makePort = () => {
        const listeners: Array<(e: {data: any}) => void> = []
        return {
          addEventListener(type: string, fn: (e: {data: any}) => void) {
            if (type === 'message') listeners.push(fn)
          },
          start() {},
          emit(data: any) {
            for (const fn of listeners) fn({data})
          },
        }
      }
      class BaseProcessor {
        port = makePort()
      }
      const ctx: any = {
        Float32Array,
        Math,
        AudioWorkletProcessor: BaseProcessor,
        sampleRate: 48000,
        __REFLEX_AUDIO_CFG: {mode},
        registerProcessor(name: string, ctor: any) {
          if (name === 'pcm-player') ProcessorCtor = ctor
        },
      }
      ctx.globalThis = ctx
      vm.runInNewContext(code, ctx, {filename: 'web/voxl-audio.js'})
      expect(ProcessorCtor).toBeTruthy()
      const proc = new ProcessorCtor()
      const mediaPort = makePort()
      proc.port.emit({port: mediaPort})
      const pushTone = (samples = 480, amp = 0.5) => {
        const l = new Float32Array(samples)
        const r = new Float32Array(samples)
        for (let i = 0; i < samples; i++) {
          l[i] = amp
          r[i] = -amp
        }
        mediaPort.emit({l, r})
      }
      const pushSine = (startIdx: number, samples = 480, freq = 440, amp = 0.5) => {
        const l = new Float32Array(samples)
        const r = new Float32Array(samples)
        for (let i = 0; i < samples; i++) {
          const v = Math.sin((2 * Math.PI * freq * (startIdx + i)) / 48000) * amp
          l[i] = v
          r[i] = v
        }
        mediaPort.emit({l, r})
      }
      const pull = (n = 128) => {
        const outL = new Float32Array(n)
        const outR = new Float32Array(n)
        proc.process([], [[outL, outR]])
        return {outL, outR}
      }
      return {proc, mediaPort, pushTone, pushSine, pull}
    }

    // 1. Mode targets match low (50ms), adaptive (80ms), smooth (150ms)
    expect(makeWorklet('low').proc.target).toBe(2400)
    expect(makeWorklet('adaptive').proc.target).toBe(3840)
    expect(makeWorklet('smooth').proc.target).toBe(7200)

    // 2. Adaptive mode primes cleanly with cosine fade-in (sample 0 == 0, ramps to full amplitude)
    const w = makeWorklet('adaptive')
    for (let i = 0; i < 7; i++) w.pushTone(480, 0.5) // 3360 < 3840 -> still priming
    expect(w.pull().outL[0]).toBe(0)
    expect(w.proc.priming).toBe(true)

    w.pushTone(480, 0.5) // 3840 >= 3840 -> exits priming
    const firstBlock = w.pull()
    expect(w.proc.priming).toBe(false)
    expect(firstBlock.outL[0]).toBe(0)
    expect(firstBlock.outL[127]!).toBeGreaterThan(0.25)
    const secondBlock = w.pull()
    expect(secondBlock.outL[127]!).toBeCloseTo(0.5, 4)

    // 3. Bit-exact 1.0x pitch fidelity: 440 Hz sine wave is reproduced sample-for-sample with ZERO pitch shift
    //    even when a +60 ms TCP burst pushes fill well above target
    const wPitch = makeWorklet('adaptive')
    let idx = 0
    for (let i = 0; i < 14; i++) {
      wPitch.pushSine(idx, 480) // 6720 samples = 140 ms (+60 ms burst above 80 ms target)
      idx += 480
    }
    // Pull past the 4 ms fade-in (192 samples = 2 blocks), then verify bit-exact samples for 20 blocks
    wPitch.pull()
    wPitch.pull()
    let readIdx = 256
    for (let b = 0; b < 20; b++) {
      const {outL} = wPitch.pull()
      for (let i = 0; i < 128; i++) {
        const expected = Math.sin((2 * Math.PI * 440 * (readIdx + i)) / 48000) * 0.5
        expect(outL[i]!).toBeCloseTo(expected, 5)
      }
      readIdx += 128
    }
    expect(wPitch.proc.skips).toBe(0)

    // 4. Mid-stream jitter underrun decays smoothly without hard drop and expands adaptive target
    const targetBefore = w.proc.target
    let lastNonZeroBeforeDry = 0
    let dryBlock: Float32Array | null = null
    for (let b = 0; b < 45; b++) {
      const {outL} = w.pull()
      if (w.proc.priming) {
        dryBlock = outL
        break
      }
      lastNonZeroBeforeDry = outL[127]!
    }
    expect(lastNonZeroBeforeDry).toBeGreaterThan(0.4)
    expect(dryBlock).not.toBeNull()
    expect(dryBlock!.some((v) => v > 0.01 && v < 0.48)).toBe(true)
    for (let b = 0; b < 11; b++) w.pull() // ~30 ms stall
    w.pushTone(480, 0.5)
    expect(w.proc.underruns).toBe(1)
    expect(w.proc.target).toBe(targetBefore + 1200)

    // 5. Genuine long silence (> 500 ms) does NOT falsely inflate target
    const wSil = makeWorklet('adaptive')
    for (let i = 0; i < 8; i++) wSil.pushTone(480, 0.5)
    for (let b = 0; b < 45; b++) wSil.pull() // drain to dry
    expect(wSil.proc.priming).toBe(true)
    const tBeforeSil = wSil.proc.target
    for (let b = 0; b < 220; b++) wSil.pull() // ~586 ms of true silence
    wSil.pushTone(480, 0.5)
    expect(wSil.proc.underruns).toBe(0)
    expect(wSil.proc.target).toBe(tBeforeSil)

    // 6. Quiet-gap excess trim sheds burst buildup invisibly during silence without pitch warp
    const wQuiet = makeWorklet('adaptive')
    for (let i = 0; i < 18; i++) wQuiet.pushTone(480, 0.0) // 8640 samples (180 ms) of quiet audio (> 80+80 ms)
    wQuiet.pull() // exits priming and trims excess cleanly during quiet passage
    expect(wQuiet.proc.quietTrims).toBe(1)
    expect(wQuiet.proc.avail).toBeLessThanOrEqual(wQuiet.proc.target)

    // 7. Extreme burst (+400 ms stall catch-up) performs bounded Hann-crossfade skip cleanly
    const wExtreme = makeWorklet('adaptive')
    for (let i = 0; i < 40; i++) wExtreme.pushTone(480, 0.3) // 19200 samples (400 ms)
    expect(wExtreme.proc.skips).toBeGreaterThan(0)
    expect(wExtreme.proc.avail).toBeLessThanOrEqual(wExtreme.proc.target + wExtreme.proc.hardCapOffset)
    const outAfterSkip = wExtreme.pull().outL
    for (let i = 0; i < outAfterSkip.length; i++) {
      expect(Number.isFinite(outAfterSkip[i]!)).toBe(true)
    }
    wExtreme.pushTone(16000, 0.25)
    expect(wExtreme.proc.avail).toBe(wExtreme.proc.target)
  })
})

test('routing starts all reads together and keeps input order on timeout', async () => {
  const d = new Daemon(makeCfg(makeTempDir('seen-'), makeTempDir('web-')))
  activeDaemons.push(d)
  const agents = ['t1', 't2', 'mini/t3'].map((pane) => ({
    pane, name: '', kind: 'pi', status: 'idle' as const, cwd: '', title: '', seq: 0,
    session: '', screen: '', parent: '', profile: '',
  }))
  let release!: () => void
  const first = new Promise<void>((resolve) => { release = resolve })
  const read = spyOn(Term, 'readPane').mockImplementation(async (_, pane) => {
    if (pane === 't1') await first
    return pane === 't2' ? {ok: false, code: 1, msg: 'timeout'} : {ok: true, v: pane}
  })
  try {
    const pending = d.readSeen(agents)
    expect(read).toHaveBeenCalledTimes(3)
    release()
    expect((await pending).map(x => x.recent)).toEqual(['t1', '', 'mini/t3'])
  } finally {
    release()
    read.mockRestore()
  }
})

test('desktop transport handles wrapped targets and names the Mac on permission failure', () => {
  const wrapper = "sh -c 'exec ...' reflex-stream /path/helper "
  expect(desktopTarget(wrapper + '/usr/bin/ssh -T -o BatchMode=yes -o ConnectTimeout=15 mini')).toBe('mini')
  expect(desktopTarget(wrapper + 'instabox ssh m_123 --')).toBe('instabox ssh m_123 --')
  const absolute = '/Users/example.name/.local/bin/instabox ssh m_123 --'
  expect(desktopTarget(absolute)).toBe('instabox ssh m_123 --')
  expect(desktopTarget("sh -c 'exec ...' reflex-stream '/Applications/Reflex.app/Contents/Resources/scripts/reflex-stream' " + absolute)).toBe('instabox ssh m_123 --')
  expect(desktopTarget(wrapper + absolute + ' extra')).toBe('')
  expect(desktopTarget(wrapper + 'fakeinstabox ssh m_123 --')).toBe('')
  expect(desktopTarget(wrapper + 'unexpected')).toBe('')
  const denial = classifyStderr('declined TCC', 'mini')
  expect(denial.message).toContain('mini')
  expect(denial.message).toContain('/Applications/Reflex.app')
})

test('desktop relay rotates a private key independent of Phone Remote and denies general API access', async () => {
  const data = makeTempDir('relay-')
  const d = new Daemon(makeCfg(data, makeTempDir('web-')))
  activeDaemons.push(d)
  const server = d.startServer(0, '127.0.0.1')
  activeServers.push(server)
  d.enableDesktopRelay()
  const file = join(data, 'desktop-relay')
  expect(statSync(file).mode & 0o777).toBe(0o600)
  const headers = {Authorization: 'Bearer ' + readFileSync(file, 'utf8')}
  const base = 'http://127.0.0.1:' + server.port
  const stats = () => fetch(base + '/api/desktops/stats?machine=this-mac', {headers})
  expect((await stats()).status).toBe(200)
  expect((await fetch(base + '/api/state', {headers})).status).toBe(403)
  expect((await fetch(base + '/api/desktops/start', {headers, method: 'POST', body: '{"machine":"other"}'})).status).toBe(403)
  d.enableDesktopRelay()
  expect((await stats()).status).toBe(401)
})

test('phone relay requires same-origin auth, consumes a code once and closes both ends', async () => {
  const token = 'phone-relay-test-token'
  const daemon = new Daemon(makeCfg(makeTempDir('phone-'), makeTempDir('phone-web-'), token))
  activeDaemons.push(daemon)
  const server = daemon.startServer(0, '127.0.0.1')
  activeServers.push(server)
  const origin = 'http://127.0.0.1:' + server.port
  const base = origin.replace('http:', 'ws:') + '/ws/phone/'
  const cookie = 'reflex_session=' + token
  for (const headers of [{origin, cookie: ''}, {origin: 'https://other.example', cookie}]) {
    const res = await fetch(origin + '/ws/phone/viewer', {headers})
    expect([401, 403]).toContain(res.status)
  }
  const connect = (role: string) => new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(base + role, {headers: {cookie, origin}})
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => resolve(ws)
    ws.onerror = reject
  })
  const next = (s: WebSocket) => new Promise<unknown>(resolve => { s.onmessage = e => resolve(e.data) })
  const closed = (s: WebSocket) => new Promise<void>(resolve => { s.onclose = () => resolve() })
  const source = await connect('source')
  const joined = next(source)
  source.send('12345678')
  const viewer = await connect('viewer')
  viewer.send('12345678')
  expect(await joined).toBe('joined')
  const duplicate = await connect('viewer')
  const denied = closed(duplicate)
  duplicate.send('12345678')
  await denied
  const frame = next(viewer)
  source.send(new Uint8Array([1, 2, 3]))
  expect([...new Uint8Array(await frame as ArrayBuffer)]).toEqual([1, 2, 3])
  const input = next(source)
  viewer.send('home')
  expect(await input).toBe('home')
  const done = closed(source)
  viewer.close()
  await done

  const invite = async () => {
    const screen = await connect('viewer')
    const ready = next(screen)
    screen.send('qr')
    const {ticket} = JSON.parse(String(await ready))
    expect(ticket).toMatch(/^reflex-mirror:[0-9a-f]{32}$/)
    return {screen, ticket}
  }
  const rejectTicket = async (role: string, ticket: string) => {
    const socket = await connect(role)
    const rejected = closed(socket)
    socket.send(ticket)
    await rejected
  }
  for (const method of ['qr', '87654321']) {
    const panel = await connect('viewer')
    const phone = await connect('source')
    const started = next(phone)
    let handoff
    if (method === 'qr') {
      const invitation = next(panel)
      panel.send('browser:qr')
      const {ticket} = JSON.parse(String(await invitation))
      handoff = next(panel)
      phone.send(ticket)
    } else {
      phone.send(method)
      handoff = next(panel)
      panel.send('browser:' + method)
    }
    const redirect = JSON.parse(String(await handoff))
    expect(redirect.t).toBe('handoff')
    expect(redirect.ticket).toMatch(/^reflex-view:[0-9a-f]{32}$/)
    await rejectTicket('source', redirect.ticket)
    await rejectTicket('viewer', 'browser:' + redirect.ticket)
    const browser = await connect('viewer')
    browser.send(redirect.ticket)
    expect(await started).toBe('joined')
    await rejectTicket('viewer', redirect.ticket)
    const frame = next(browser)
    phone.send('hello')
    expect(await frame).toBe('hello')
    const stopped = closed(phone)
    browser.close()
    await stopped
  }
  const {screen, ticket} = await invite()
  await rejectTicket('viewer', ticket)
  const device = await connect('source')
  const accepted = next(device)
  device.send(ticket)
  expect(await accepted).toBe('joined')
  await rejectTicket('source', ticket)
  const output = next(screen)
  device.send('hello')
  expect(await output).toBe('hello')
  const stopped = closed(device)
  screen.close()
  await stopped
  const cancelled = await invite()
  const gone = closed(cancelled.screen)
  cancelled.screen.close()
  await gone
  await rejectTicket('source', cancelled.ticket)
})

test('paired Android receives only alert IDs and Web Push registration requires authentication', async () => {
  const token = 'phone-alert-test-token'
  const daemon = new Daemon(makeCfg(makeTempDir('alerts-'), makeTempDir('web-'), token))
  activeDaemons.push(daemon)
  const server = daemon.startServer(0, '127.0.0.1')
  activeServers.push(server)
  const origin = 'http://127.0.0.1:' + server.port
  const headers = {origin, cookie: 'reflex_session=' + token}
  expect((await fetch(origin + '/api/alerts')).status).toBe(401)
  expect((await fetch(origin + '/ws/alerts', {headers: {...headers, origin: 'https://other.example'}})).status).toBe(403)
  const key = await (await fetch(origin + '/api/alerts', {headers})).json() as {publicKey: string}
  expect(key.publicKey).toHaveLength(87)
  const endpoint = 'https://fcm.googleapis.com/fcm/send/test'
  const register = (data: object) => fetch(origin + '/api/alerts', {
    method: 'POST', headers: {...headers, 'content-type': 'application/json'}, body: JSON.stringify(data),
  }).then(r => r.json())
  expect(await register({endpoint, auth: 'a'.repeat(22), p256dh: key.publicKey})).toEqual({ok: true})
  expect(await register({endpoint, action: 'remove'})).toEqual({ok: true})
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws/alerts', {headers})
  const next = () => new Promise<string[]>((resolve, reject) => {
    ws.onmessage = e => resolve(JSON.parse(String(e.data)))
    ws.onerror = reject
  })
  try {
    expect(await next()).toEqual([])
    const prompt = next()
    daemon.post({m: 'post', kind: 'ask', pane: 't1', agent: 'claude', title: 'hi', body: 'private', opts: []})
    const ids = await prompt
    expect(ids).toEqual([expect.stringMatching(/^prompt:\d+:\d+$/)])
    const feed = next()
    const post = await daemon.feed.createPost({title: 'Review', body: 'Private', kind: 'decision', authorPane: 't1', mentions: ['user']})
    expect(await feed).toEqual([...ids, 'feed:' + post.id])
  } finally {
    ws.close()
  }
})
