import {proveDecision} from 'gdp-wired'
import {admissionLaws, makeAdmission} from '../src/cua-policy.ts'
import {expect, test} from 'bun:test'
import {writeFileSync, mkdtempSync, rmSync, statSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {createServer} from 'node:net'
import {CuaBroker, PackedLiveChannel, openDriver, type Driver} from '../src/cua.ts'

test('desktop admission laws are checked and a broken guard is refuted', () => {
  for (const law of admissionLaws()) {
    const verdict = proveDecision(law)
    expect(verdict.proven && verdict.checked).toBeTrue()
  }
  for (const law of admissionLaws(makeAdmission(true)).slice(1)) {
    expect(proveDecision(law).stuck).toBe('sat')
  }
})

const machine = 'this-mac'
const desktop = {id: machine, local: true, name: machine, online: true, target: '.', host: '.', os: 'linux' as const, model: ''}
const req = {op: 'call', tool: 'list_windows', args: {}, machine, owner: 'a', pane: '1'}
function fixture(driver: Driver, allowed = () => true) {
  const events: unknown[] = []
  const broker = new CuaBroker({machines: async () => [desktop], open: () => driver, allowed,
    audit: (...args) => events.push(args), notify: (...args) => events.push(args)})
  return {broker, events}
}

test('sandbox access to another desktop still requires review', async () => {
  const req = {op: 'call', tool: 'list_windows', args: {}, machine, owner: 'a', pane: '1', origin: 'lane-test'}
  let closed = 0, allowed = true
  const calls: unknown[] = []
  const {broker: b, events} = fixture({call: async (...args) => { calls.push(args); return {ok: true} }, close: () => closed++}, () => allowed)
  expect((await b.request({...req, tool: 'serve'})).ok).toBeFalse()
  expect((await b.request({...req, args: {steps: [{session: 'x'}]}})).ok).toBeFalse()
  expect(b.status(machine)).toBeUndefined()
  expect((await b.request(req)).ok).toBeFalse()
  const id = b.status(machine)!.id
  expect(b.control(machine, 'stale', 'approve').ok).toBeFalse()
  expect((await b.request({...req, op: 'approve'})).ok).toBeFalse()
  expect(b.control(machine, id, 'approve').ok).toBeTrue()
  expect((await b.request({...req, op: 'request', existingProfile: true})).ok).toBeFalse()
  expect(b.status(machine)?.existingProfile).toBeFalse()
  for (const change of [{pane: '2'}, {owner: 'b'}, {origin: 'box'}, {machine: 'other'}]) {
    expect((await b.request({...req, ...change})).ok).toBeFalse()
  }
  expect(calls).toHaveLength(0)
  const type = {...req, tool: 'type_text', args: {text: 'secret'}}
  expect((await b.request(type)).ok).toBeFalse()
  await b.request({...req, tool: 'get_window_state', args: {pid: 123, window_id: 9}})
  expect((await b.request(type)).ok).toBeTrue()
  expect(calls[1]).toEqual(['type_text', {pid: 123, window_id: 9, text: 'secret'}])
  expect(JSON.stringify(events)).not.toContain('secret')
  expect((await b.request({...req, op: 'handoff'})).ok).toBeTrue()
  expect(closed).toBe(1)
  expect((await b.request(req)).ok).toBeFalse()
  expect(b.control(machine, id, 'resume').ok).toBeTrue()
  allowed = false
  expect((await b.request(req)).ok).toBeFalse()
  expect(b.status(machine)).toBeUndefined()
  allowed = true
  await b.request(req)
  b.expire(Date.now() + 121000)
  expect(b.status(machine)).toBeUndefined()
  b.close()
})

test('trusted desktop routes start immediately, including explicit profile requests', async () => {
  for (const origin of ['here', 'peer', '.', machine]) {
    let calls = 0
    const {broker, events} = fixture({call: async () => { calls++; return {ok: true} }, close() {}})
    const access = {...req, origin, op: 'request', existingProfile: true}
    expect((await broker.request(access)).ok).toBeTrue()
    const lease = broker.status(machine)!
    expect(lease.state).toBe('active')
    expect(lease.existingProfile).toBeTrue()
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual([lease.controller.split(' · ')[0], machine, 'request --existing-profile', 'approve'])
    expect((await broker.request({...req, origin, owner: 'other'})).ok).toBeFalse()
    expect((await broker.request({...req, origin})).ok).toBeTrue()
    expect(broker.control(machine, lease.id, 'pause').ok).toBeTrue()
    expect((await broker.request(access)).result).toMatchObject({state: 'paused'})
    expect((await broker.request({...req, origin})).ok).toBeFalse()
    expect(calls).toBe(1)
    expect(broker.control(machine, lease.id, 'stop').ok).toBeTrue()
    expect(broker.status(machine)).toBeUndefined()
    expect((await broker.request(access)).ok).toBeFalse()
    broker.close()
  }
  const {broker} = fixture({call: async () => ({ok: true}), close() {}}, () => false)
  expect((await broker.request({...req, op: 'request', existingProfile: true})).ok).toBeFalse()
  expect(broker.status(machine)).toBeUndefined()
  broker.close()
})

test('observation never grants input, scripts, or profile access', async () => {
  const {broker} = fixture({call: async () => ({ok: true}), close() {}})
  const read = {...req, op: 'request', observe: true}
  expect((await broker.request({...read, existingProfile: true})).ok).toBeFalse()
  await broker.request(read)
  expect(broker.status(machine)?.state).toBe('active')
  expect((await broker.request(req)).ok).toBeTrue()
  for (const tool of ['run_script', 'run_steps', 'launch_app', 'click', 'browser_navigate']) {
    expect((await broker.request({...req, tool})).ok).toBeFalse()
  }
  expect((await broker.request({...read, observe: false})).ok).toBeFalse()
  broker.expire(Date.now() + 301000)
  expect(broker.status(machine)).toBeUndefined()
  expect((await broker.request({...req, tool: 'launch_app'})).ok).toBeFalse()
  expect((await broker.request(read)).ok).toBeTrue()
  expect(broker.status(machine)?.observe).toBeTrue()
  broker.close()
})

test('veto during an action closes driver and discards late responses', async () => {
  let finish!: () => void
  const {broker: b} = fixture({call: () => new Promise(resolve => { finish = () => resolve({ok: true}) }), close: () => finish()})
  await b.request({...req, op: 'request'})
  const result = b.request(req)
  expect((await b.request(req)).ok).toBeFalse()
  b.revokePane('1')
  expect((await result).ok).toBeFalse()
  expect(b.status(machine)).toBeUndefined()
  b.close()
})

test('live event followed by a reply in the same socket read keeps its request ID', async () => {
  const dir = mkdtempSync('/tmp/rx-live-')
  const path = join(dir, 'live.sock')
  const server = createServer(socket => {
    let buf = ''
    socket.on('data', data => {
      const lines = (buf + data.toString()).split('\n')
      buf = lines.pop()!
      for (const line of lines) {
        const r = JSON.parse(line)
        if (r.method === 'packed_mcp_stream') socket.write('{"ok":true}\n')
        else if (r.id) socket.write('{"method":"notifications/progress"}\n' +
          JSON.stringify({id: r.id, result: {content: [r.id]}}) + '\n')
      }
    })
  })
  const client = new PackedLiveChannel(path, false)
  try {
    await new Promise<void>(resolve => server.listen(path, resolve))
    expect(await client.call('apps', {})).toEqual({ok: true, result: {content: [2]}})
    expect(await client.call('computer', {})).toEqual({ok: true, result: {content: [3]}})
  } finally {
    client.close()
    server.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('live apps and computer respect observe-only boundaries and foreground opt-in', async () => {
  const opened: {profile: boolean; observe: boolean; foreground: boolean}[] = []
  const calls: unknown[] = []
  const broker = new CuaBroker({
    machines: async () => [desktop],
    open: (_m, _id, profile, observe, foreground = false) => {
      opened.push({profile, observe, foreground})
      return {call: async (tool, args) => { calls.push([tool, args]); return {ok: true, result: {content: []}} }, close() {}}
    },
    allowed: () => true,
    audit() {},
    notify() {},
  })
  try {
    // Observe-only refuses --foreground, allows read-only live ops, blocks launch/actions.
    expect((await broker.request({...req, op: 'request', observe: true, foreground: true})).ok).toBeFalse()
    expect((await broker.request({...req, op: 'request', observe: true})).ok).toBeTrue()
    expect((await broker.request({...req, tool: 'apps', args: {}})).ok).toBeTrue()
    expect((await broker.request({...req, tool: 'apps', args: {select: 42}})).ok).toBeTrue()
    expect((await broker.request({...req, tool: 'computer', args: {}})).ok).toBeTrue()
    expect((await broker.request({...req, tool: 'computer', args: {query: 'Save', wait_for: 'change', wait_ms: 500, replay: true}})).ok).toBeTrue()
    expect((await broker.request({...req, tool: 'computer', args: {image_only: true, actions: [{key: 'Enter'}]}})).ok).toBeFalse()
    expect((await broker.request({...req, tool: 'computer', args: {stop: true}})).ok).toBeTrue()
    expect((await broker.request({...req, tool: 'apps', args: {launch: 'Safari'}})).ok).toBeFalse()
    expect((await broker.request({...req, tool: 'computer', args: {view: 1, actions: [{click: {point: [10, 10]}}]}})).ok).toBeFalse()
    expect(opened).toEqual([{profile: false, observe: true, foreground: false}])

    // Release and request foreground control: propagates foreground flag and permits live actions.
    expect((await broker.request({...req, op: 'release'})).ok).toBeTrue()
    expect((await broker.request({...req, op: 'request', foreground: true})).ok).toBeTrue()
    expect(broker.status(machine)?.foreground).toBeTrue()
    expect((await broker.request({...req, tool: 'apps', args: {launch: 'Safari'}})).ok).toBeTrue()
    expect((await broker.request({...req, tool: 'computer', args: {view: 1, actions: [{click: {point: [10, 10]}}]}})).ok).toBeTrue()
    expect(opened[1]).toEqual({profile: false, observe: false, foreground: true})
  } finally {
    broker.close()
  }
})

test.skipIf(!process.env.REFLEX_TEST_CUA)('private CLI through broker to real X11 driver', async () => {
  const data = mkdtempSync('/tmp/rx-test-')
  const scripts = resolve(import.meta.dir, '../../scripts')
  const b = new CuaBroker({machines: async () => [desktop], allowed: () => true, audit() {}, notify() {},
    open: (m,id) => openDriver(m,id,data,scripts)})
  const cli = async (...args: string[]) => {
    const p = Bun.spawn(['sh', join(scripts, 'reflex.sh'), 'cua', '--session', 'test', ...args],
      {env: {...process.env, REFLEX_DATA: data}, stdout: 'pipe', stderr: 'pipe'})
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    if (code) throw new Error(err.slice(0, 500))
    return JSON.parse(out)
  }
  try {
    await b.listen(data)
    expect(statSync(join(data, 'cua.sock')).mode & 0o777).toBe(0o600)
    const other = fixture({call: async () => ({ok: true}), close() {}}).broker
    try { await expect(other.listen(data)).rejects.toThrow('already in use') } finally { other.close() }
    const health = await cli('doctor')
    expect(health.permissions.x11).toBeTrue()
    expect(JSON.stringify(health.probe)).toContain('42')
    expect(b.status(machine)).toBeUndefined()
    await Bun.sleep(300)
    expect((await cli('request')).state).toBe('active')
    expect((await cli('permissions')).x11).toBeTrue()
    const win = (await cli('windows')).windows[0]
    expect(win.app_name).toBe('XTerm')
    await cli('live', 'select', String(win.pid))
    const view = await cli('live', 'view', '--image-only', '--wait-for', 'change', '--wait-ms', '50', '--out', join(data, 'live.png'))
    expect(view.image.bytes).toBeGreaterThan(100)
    await cli('live', 'stop')
    expect((await cli('screenshot', '--out', join(data, 'screen.png'))).bytes).toBeGreaterThan(100)
    await cli('snapshot', '--app', 'XTerm')
    await cli('key', 'a')
    await cli('type', 'Reflex')
    await cli('screenshot', '--app', 'XTerm', '--out', join(data, 'window.png'))
    const script = join(data, 'flow.js')
    writeFileSync(script, 'return (await cua.listWindows()).length')
    await cli('script', script)
    if (process.env.REFLEX_TEST_WORKFLOW) {
      const examples = resolve(scripts, '../workflow/examples')
      const review = join(examples, 'review.ts')
      const model = join(examples, 'guard.ts')
      const verification = await cli('prove', review, '--model', model)
      expect(verification.proofs[1].laws.every((l: {checked:boolean}) => l.checked)).toBeTrue()
      const result = await cli('script', review, '--model', model)
      expect(JSON.stringify(result)).toContain('"submit":false')
      const host = await cli('script', '--host', join(examples, 'host.ts'))
      expect(host.result.state).toBe('active')
      const bad = join(data, 'bad.ts')
      writeFileSync(bad, 'return cua.notARealMethod()')
      await expect(cli('check', bad)).rejects.toThrow('notARealMethod')
      writeFileSync(bad, 'export default ({fun,bool})=>{const decision=fun("broken").inputs({x:bool}).returns(({x})=>({allow:x}));return {decision,laws:[decision.law("deny",()=>[],({allow})=>allow.not())]}}')
      await expect(cli('prove', review, '--model', bad)).rejects.toThrow('not all laws')
    }
    const steps = join(data, 'steps.json')
    writeFileSync(steps, JSON.stringify([{tool: 'press_key', args: {pid: win.pid, window_id: win.window_id, key: 'b'}}]))
    await cli('run', steps)
    await cli('release')

    // Exercise the fixed remote bootstrap and shell quoting without any
    // external account or network host. Only the SSH transport is simulated.
    const shim = join(data, 'instabox')
    writeFileSync(shim, '#!/bin/sh\n[ "$1" = ssh ] && [ "$2" = m_test ] || exit 1\nfor arg do cmd=$arg; done\nexec sh -c "$cmd"\n', {mode: 0o700})
    const old = process.env.REFLEX_INSTABOX
    process.env.REFLEX_INSTABOX = shim
    try {
      await Bun.sleep(300)
      const remote = openDriver({...desktop, local: false, target: 'instabox ssh m_test --'}, 'id', data, scripts)
      try {
        expect((await remote.call('list_windows', {})).ok).toBeTrue()
        const competing = openDriver(desktop, 'id2', data, scripts)
        try {
          expect((await competing.call('list_windows', {})).error).toContain('Another Reflex controller')
        } finally { competing.close() }
      } finally { remote.close() }
    } finally {
      if (old === undefined) delete process.env.REFLEX_INSTABOX
      else process.env.REFLEX_INSTABOX = old
    }
  } finally { b.close(); rmSync(data, {recursive: true, force: true}) }
}, 150000)

test('a bus claim carries only metadata and routes to the correct desktop', async () => {
  const data = mkdtempSync('/tmp/rx-bus-')
  const script = resolve(import.meta.dir, '../../scripts/reflex.sh')
  const {broker} = fixture({call: async () => ({ok: true}), close() {}})
  const env = {...process.env, HOME: data, REFLEX_DATA: data + '/remote', HC_TERMINAL_ID: '42'}
  const {mkdirSync, renameSync, readdirSync, readFileSync} = await import('node:fs')
  try {
    await broker.listen(data)
    const bus = join(data, '.reflex/bus')
    mkdirSync(join(bus, 'taken'), {recursive: true})
    mkdirSync(join(bus, 'out'))
    writeFileSync(join(data, '.reflex/home'), JSON.stringify({home: machine}))
    writeFileSync(join(data, '.reflex/id'), machine)
    const cli = Bun.spawn(['sh', script, 'cua', '--session', 'remote', 'type', 'privateText'], {env, stderr: 'pipe'})
    try {
      let file: string | undefined
      for (let i = 0; i < 100 && !file; i++) {
        await Bun.sleep(20)
        file = readdirSync(join(bus, 'out')).find(n => n.endsWith('.json'))
      }
      const out = join(bus, 'out', file!)
      const msg = readFileSync(out, 'utf8')
      expect(msg).not.toContain('privateText')
      renameSync(out, join(bus, 'taken', file!))
      const relay = Bun.spawn(['sh', script, '_cuaBus', '.', JSON.parse(msg).id], {env: {...env, REFLEX_DATA: data}})
      expect(await relay.exited).toBe(0)
      expect(await new Response(cli.stderr).text()).toContain('Snapshot an exact window first')
      expect(broker.status(machine)?.tool).toBe('type_text')
      expect(readdirSync(join(bus, 'alive'))).toHaveLength(0)
    } finally { if (cli.exitCode === null) cli.kill() }
  } finally { broker.close(); rmSync(data, {recursive: true, force: true}) }
})
