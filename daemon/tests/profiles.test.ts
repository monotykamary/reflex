// Harness profiles (`reflex profile`, docs/profiles.md): an agent's profile
// from its label, a session's from sessions.tsv, a new or resumed session
// started in one through the profile runner, and the profile's own files.

import {expect, test} from 'bun:test'
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as Hc from '../src/hc.ts'
import * as Js from '../src/js.ts'
import type {J} from '../src/js.ts'
import {type Cfg, Daemon, profilePage, remoteProfileNames} from '../src/main.ts'
import type {Agent, Folder} from '../src/model.ts'
import {agentJson} from '../src/model.ts'
import * as P from '../src/past.ts'
import * as R from '../src/route.ts'

const json = (s: string): J => {
  const r = Js.read(s)
  if (!r.ok) throw new Error(r.msg)
  return r.v
}

test('sessions.tsv: an 8th column is the profile; 7 columns are your own', () => {
  const ps = P.parse('claude\ta\t/a\tt\tl\t3\tpast\ttom\npi\tb\t/b\tt\tl\t1\tpast\ncodex\tc\t/c\tt\tl\t1\tpast\t\n')
  expect(ps.map((p) => p.profile)).toEqual(['tom', '', ''])
  expect(P.pastJson(ps[0]!)).toContain('"profile":"tom"')
  expect(P.pastJson(ps[1]!)).not.toContain('profile')
  expect(P.harness('claude', ps, 'tom').map((p) => p.id)).toEqual(['a'])
  expect(P.harness('claude', ps, 'ann')).toEqual([])
  expect(P.harness('claude', ps).map((p) => p.id)).toEqual(['a'])
})

test('an agent carries its profile from the reflex.profile label, and the agents JSON says so', () => {
  const t = json('{"address":"t3","name":"rx1-2","labels":{"reflex.kind":"claude","reflex.profile":"tom"},"status":{"app":"claude-code","state":"idle"}}')
  const a = Hc.agentOf(t)
  expect(a.profile).toBe('tom')
  expect(agentJson(a)).toEndWith(',"profile":"tom"}')
  expect(agentJson({...a, profile: ''})).not.toContain('profile')
  expect(Hc.stoppedOf(Js.done(json('{"terminals":[{"address":"t3","state":"finished","reason":"server_stop","labels":{"reflex.kind":"claude","reflex.profile":"tom"}}]}')))).toContain('"profile":"tom"')
})

test('a launch goes through the profile runner, labelled with its profile', () => {
  const run = json(Hc.pRun('/bin/zsh', 'rx1-1', '', '/w', 'claude', 's1', Hc.profiled('claude', 'tom', Hc.argv('claude', ['--session-id', 's1'], 'hi')), 'tom'))
  const argv = Js.asList(Js.get(run, 'argv')).map(Js.textOf)
  expect(argv.slice(0, 4)).toEqual(['/bin/zsh', '-lic', '"$@"; exec "$0" -li', '/bin/zsh'])
  expect(argv.slice(4)).toEqual(['sh', '-c', Hc.PROFILE_RUNNER, 'claude[tom]', '--session-id', 's1', 'hi'])
  expect(Js.textOf(Js.path(['labels', 'reflex.kind'], run))).toBe('claude')
  expect(Js.textOf(Js.path(['labels', 'reflex.profile'], run))).toBe('tom')
  // agy takes its first prompt only after -i; a bare one is refused.
  expect(Hc.argv('agy', [], 'hi')).toEqual(['agy', '-i', 'hi'])
  expect(Hc.argv('agy', ['--conversation', 'c1'], 'hi')).toEqual(['agy', '--conversation', 'c1', '-i', 'hi'])
  expect(Hc.argv('agy', [], ' ')).toEqual(['agy'])
  expect(Hc.argv('claude', [], 'hi')).toEqual(['claude', 'hi'])
  // A session brought back stays where it was saved: your own login, not the machine's default.
  expect(Hc.profiled('claude', '', Hc.argv('claude', ['--resume', 'x'], ''), true)).toEqual(['sh', '-c', Hc.PROFILE_RUNNER, 'claude[]', '--resume', 'x'])
  expect(Hc.profiled('claude', 'tom', Hc.argv('claude', ['--resume', 'x'], ''), true)).toEqual(['sh', '-c', Hc.PROFILE_RUNNER, 'claude[tom]', '--resume', 'x'])
  expect(Js.textOf(Js.path(['labels', 'reflex.profile'], json(Hc.pRun('/bin/zsh', 'n', '', '/w', 'pi', '', ['pi'], ''))))).toBe('')
  // On another machine, inside its own login shell.
  const far = Js.asList(Js.get(json(Hc.pRun('/bin/zsh', 'n', 'box', '/w', 'pi', '', Hc.profiled('pi', 'ann', ['pi']), 'ann')), 'argv')).map(Js.textOf)
  expect(far.slice(0, 2)).toEqual(['sh', '-c'])
  expect(far.slice(4)).toEqual(['sh', '-c', Hc.PROFILE_RUNNER, 'pi[ann]'])
})

test('Codex resumes can reuse the shared writer while new sessions stay in the terminal', () => {
  const args = R.resumeArgs('codex', 'resume', 'x')
  expect(Hc.profiled('codex', 'tom', Hc.argv('codex', args, 'go on'), true)).toEqual([
    'sh', '-c', Hc.PROFILE_RUNNER, 'codex[tom]', '--no-alt-screen', 'resume', 'x', 'go on',
  ])
  expect(Hc.argv('codex', R.resumeArgs('codex', 'continue', ''), '')).toEqual(['codex', '--no-alt-screen', 'resume', '--last'])
  expect(Hc.profiled('codex', '', Hc.argv('codex', [], 'resume'))).toEqual([
    'sh', '-c', Hc.PROFILE_RUNNER, 'codex', '--no-daemon', '--no-alt-screen', 'resume',
  ])
})

test('the runner: reflex profile run SPEC ARGS where reflex is, else the harness itself', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-runner-'))
  try {
    const out = join(dir, 'out')
    writeFileSync(join(dir, 'claude'), `#!/bin/sh\nprintf 'claude %s\\n' "$*" > "${out}"\n`)
    chmodSync(join(dir, 'claude'), 0o755)
    const go = async (path: string, specArg: string) => {
      const p = Bun.spawn(['/bin/sh', '-c', Hc.PROFILE_RUNNER, specArg, '--resume', 'x y'], {env: {PATH: path}})
      await p.exited
      return readFileSync(out, 'utf8')
    }
    expect(await go(`${dir}:/usr/bin:/bin`, 'claude[tom]')).toBe('claude --resume x y\n')
    // A reflex from before profiles: the harness itself.
    writeFileSync(join(dir, 'reflex'), `#!/bin/sh\necho "reflex: unknown command $1" >&2; exit 1\n`)
    chmodSync(join(dir, 'reflex'), 0o755)
    expect(await go(`${dir}:/usr/bin:/bin`, 'claude[tom]')).toBe('claude --resume x y\n')
    writeFileSync(join(dir, 'reflex'), `#!/bin/sh\n[ "$1 $2" = "profile ls" ] && exit 0\nprintf 'reflex %s|' "$@" > "${out}"\n`)
    chmodSync(join(dir, 'reflex'), 0o755)
    expect(await go(`${dir}:/usr/bin:/bin`, 'claude[tom]')).toBe('reflex profile|reflex run|reflex claude[tom]|reflex --resume|reflex x y|')
    expect(await go(`${dir}:/usr/bin:/bin`, 'claude')).toBe('reflex profile|reflex run|reflex claude|reflex --resume|reflex x y|')
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test("a profiled agent's own files are its profile's", () => {
  expect(Hc.sessionFile('/Users/me', '42')).toBe('/Users/me/.claude/sessions/42.json')
  expect(Hc.sessionFile('/Users/me', '42', 'tom')).toBe('/Users/me/.reflex/profiles/claude/tom/claude/sessions/42.json')
  expect(Hc.harnessDir('/Users/me', 'pi', 'ann')).toBe('/Users/me/.reflex/profiles/pi/ann/pi')
  expect(Hc.harnessDir('/Users/me', 'pi-fabric', '')).toBe('/Users/me/.pi/agent')
  expect(Hc.harnessDir('/Users/me', 'pi-fabric', 'ann')).toBe('/Users/me/.reflex/profiles/pi-fabric/ann/pi-fabric')
  expect(Hc.known('pi-fabric')).toBe(true)
  expect(Hc.known('pi-fabric-tty-darwin-arm64')).toBe(true)
  const pfRun = json(Hc.pRun('/bin/zsh', 'n', '', '/w', 'pi-fabric', 's-pf', ['pi-fabric'], ''))
  expect(Js.textOf(Js.path(['env', 'PI_FABRIC_WINDOW_ENV'], pfRun))).toBe('HC_*,HERDR_*,REFLEX_*,PI_CLIPBOARD_OSC52')
  expect(Js.textOf(Js.path(['labels', 'reflex.kind'], pfRun))).toBe('pi-fabric')
})

const agent = (pane: string, kind: string, profile: string): Agent => ({pane, name: pane, kind, status: 'idle', cwd: '/Users/me/VCS/app', title: '', seq: 1, session: 's', screen: '', parent: '', profile})
const folder: Folder = {path: '/Users/me/VCS/app', name: 'app', desc: '', recent: '', branch: '', age: 1, uses: 0}

test("routing: a resume keeps its session's profile; a new session takes the default's", () => {
  const p: P.Past = {agent: 'claude', id: 'i', cwd: '/a', title: 'earlier', last: 'x', age: 1, state: 'past', profile: 'tom'}
  expect(R.resumeAction(p, 'go on')).toEqual({type: 'resume', cwd: '/a', kind: 'claude', session: 'i', mode: 'resume', text: 'go on', profile: 'tom'})
  expect(R.resumeLabel(p)).toBe('resume claude[tom] · earlier')
  const want: R.Pick = {key: 'f0', bp: 9000, all: [{key: 'f0', bp: 9000}]}
  const d = R.decide('fix it', '/Users/me', 'claude[tom]', 6000, [], [folder], undefined, want)
  expect(d).toMatchObject({d: 'go', label: 'new claude[tom] in app', action: {type: 'spawn', kind: 'claude', profile: 'tom'}})
  // A harness named in the request is that harness, your own.
  const named = R.decide('fix it with pi', '/Users/me', 'claude[tom]', 6000, [], [folder], undefined, want)
  expect(named).toMatchObject({d: 'go', action: {type: 'spawn', kind: 'pi'}})
  expect((named as {action: {profile?: string}}).action.profile).toBeUndefined()
  // A prompt to a profiled pi keeps its profile label.
  const live = R.agentDecision(agent('t1', 'pi', 'ann'), 'check tests')
  expect(live).toMatchObject({d: 'go', action: {type: 'prompt', pane: 't1', text: 'check tests'}, label: '→ pi[ann] · app'})
})

test('resume arguments: opencode and amp by id; claude, pi, codex and agy as before', () => {
  expect(R.resumeArgs('opencode', 'resume', 'x')).toEqual(['--session', 'x'])
  expect(R.resumeArgs('opencode', 'continue', '')).toEqual(['--continue'])
  expect(R.resumeArgs('amp', 'continue', '')).toEqual(['threads', 'continue', '--last'])
  expect(R.resumeArgs('amp', 'resume', 'T-1')).toEqual(['threads', 'continue', 'T-1'])
  expect(R.resumeArgs('claude', 'fork', 'x')).toEqual(['--resume', 'x', '--fork-session'])
  expect(R.resumeArgs('claude', 'attach', 'x')).toEqual(['attach', 'x'])
  expect(R.resumeArgs('pi', 'fork', 'x')).toEqual(['--fork', 'x'])
  expect(R.resumeArgs('pi', 'resume', 'x')).toEqual(['--session', 'x'])
  expect(R.resumeArgs('pi-fabric', 'fork', 'x')).toEqual(['--fork', 'x'])
  expect(R.resumeArgs('pi-fabric', 'resume', 'x')).toEqual(['--session', 'x'])
  expect(R.resumeArgs('pi-fabric', 'continue', '')).toEqual(['--continue'])
  expect(R.resumeArgs('codex', 'resume', 'x')).toEqual(['resume', 'x'])
  expect(R.resumeArgs('codex', 'continue', '')).toEqual(['resume', '--last'])
  expect(R.resumeArgs('agy', 'fork', 'x')).toEqual(['--conversation', 'x'])
  expect(R.resumeArgs('grok', 'resume', 'x')).toEqual(['--resume', 'x'])
})

test('the API: spawn and resume take a profile; candidates keep to it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-api-'))
  try {
    // A Jev that is sure of the first folder.
    const jev = join(dir, 'jev')
    writeFileSync(jev, `#!/bin/sh\ncat > "${dir}/asked"\necho banner\necho '{"ok":true,"result":{"answers":{"folder":{"choice":"f0","probabilities":{"f0":1.0}}}}}'\n`)
    chmodSync(jev, 0o755)
    writeFileSync(join(dir, 'sessions.tsv'), 'claude\ta\t/a\tmine\tl\t1\tpast\ntom-claude\tb\t/b\tt\tl\t1\tpast\nclaude\tc\t/c\ttheirs\tl\t1\tpast\ttom\n')
    const cfg: Cfg = {
      sock: join(dir, 'h.sock'),
      core: join(dir, 'c.sock'),
      shell: '/bin/zsh',
      backend: 'core',
      link: join(dir, 'l.sock'),
      bind: '127.0.0.1',
      port: 0,
      token: 't',
      jev,
      harness: 'claude',
      threshold: 6000,
      home: '/Users/me',
      data: dir,
      web: dir,
      scan: '/usr/bin/true',
      undo: 100000,
      shown: false,
    }
    const d = new Daemon(cfg)
    d.post({m: 'polled', ok: true, agents: [agent('t1', 'claude', ''), agent('t2', 'claude', 'tom'), agent('t3', 'pi', '')]})
    d.post({m: 'indexed', folders: [folder]})
    const body = (o: object) => json(JSON.stringify(o))
    const call = async (path: string, o: object) => {
      const raw = String(await d.endpoint(path, {method: 'POST', path, query: [], headers: [], body: ''}, body(o)))
      return json(raw.slice(raw.indexOf('\r\n\r\n') + 4))
    }
    const sp = await call('/api/spawn', {cwd: '/Users/me/VCS/app', kind: 'claude', profile: 'tom', text: ''})
    expect(Js.textAt(sp, 'label')).toBe('new claude[tom] in app')
    expect(Js.textOf(Js.path(['action', 'profile'], sp))).toBe('tom')
    const rs = await call('/api/resume', {cwd: '/a', kind: 'claude', profile: 'tom', session: 'c', mode: 'resume', text: ''})
    expect(Js.textOf(Js.path(['action', 'profile'], rs))).toBe('tom')
    const plain = await call('/api/spawn', {cwd: '/Users/me/VCS/app', kind: 'pi', text: ''})
    expect(JSON.stringify(Js.get(plain, 'action'))).not.toContain('profile')

    await call('/api/candidates', {text: 'look', harness: 'claude', profile: 'tom'})
    let asked = readFileSync(join(dir, 'asked'), 'utf8')
    expect(asked).toContain('a0: claude[tom] agent in')
    expect(asked).not.toContain('a1:')
    expect(asked).toContain('p0: claude[tom] conversation')
    expect(asked).not.toContain('p1:')
    const cand = await call('/api/candidates', {text: 'look', harness: 'claude', profile: ''})
    asked = readFileSync(join(dir, 'asked'), 'utf8')
    expect(asked).toContain('a1:')
    expect(asked).not.toContain('a2:')
    expect(Js.textAt(cand, 'harness')).toBe('claude')
    const tomCand = await call('/api/candidates', {text: 'look', harness: 'claude', profile: 'tom'})
    expect(Js.textOf(Js.path(['decision', 'action', 'profile'], tomCand))).toBe('tom')
    expect(Js.textAt(tomCand, 'harness')).toBe('claude')
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('routing harness selection ignores prose words like cursor/agy/amp/pi and preserves default profile', () => {
  expect(R.HARNESSES).not.toContain('cursor')
  expect(R.HARNESSES).toEqual(['claude', 'codex', 'agy', 'pi', 'pi-fabric', 'opencode', 'amp', 'grok'])

  const defaults = {agy: 'tom', claude: 'work'}
  // Prose containing "cursor", "agy", "amp", "pi", "pi-fabric" must keep the user's default profile intact
  expect(R.harness('Help me remove the cursor capture logic from reflex', 'agy[tom]', defaults)).toBe('agy[tom]')
  expect(R.harness('Why does it not pick my default profile agy?', 'agy[tom]', defaults)).toBe('agy[tom]')
  expect(R.harness('tune the amp gain and compute pi', 'agy[tom]', defaults)).toBe('agy[tom]')
  expect(R.harness('fix the issues listed for pi-fabric after #237', 'agy[tom]', defaults)).toBe('agy[tom]')

  // Explicit slash directives & directive phrases override intentionally and inherit machine defaults
  expect(R.harness('/agy[mono] fix bug', 'agy[tom]', defaults)).toBe('agy[mono]')
  expect(R.harness('/claude fix bug', 'agy[tom]', defaults)).toBe('claude[work]')
  expect(R.harness('/pi fix bug', 'agy[tom]', defaults)).toBe('pi')
  expect(R.harness('/pi-fabric fix bug', 'agy[tom]', defaults)).toBe('pi-fabric')
  expect(R.harness('/pi-fabric[work] fix bug', 'agy[tom]', defaults)).toBe('pi-fabric[work]')
  expect(R.harness('fix it with claude', 'agy[tom]', defaults)).toBe('claude[work]')
  expect(R.harness('fix it with agy', 'agy[tom]', defaults)).toBe('agy[tom]')
  expect(R.harness('use pi for this', 'agy[tom]', defaults)).toBe('pi')
  expect(R.harness('use pi-fabric for this', 'agy[tom]', defaults)).toBe('pi-fabric')

  const want: R.Pick = {key: 'f0', bp: 9000, all: [{key: 'f0', bp: 9000}]}
  const d = R.decide('Help me remove the cursor capture logic', '/Users/me', 'agy[tom]', 6000, [], [folder], undefined, want, defaults)
  expect(d).toMatchObject({d: 'go', label: 'new agy[tom] in app', action: {type: 'spawn', kind: 'agy', profile: 'tom'}})
})

test('GET /api/config, /api/candidates, and /api/spawn inherit live settings.json + ~/.reflex/profiles defaults', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-cfg-'))
  try {
    const home = join(dir, 'home')
    const data = join(dir, 'data')
    mkdirSync(join(home, '.reflex', 'profiles', 'agy', 'tom'), {recursive: true})
    mkdirSync(join(home, '.reflex', 'profiles', 'claude', 'tom'), {recursive: true})
    mkdirSync(data, {recursive: true})
    writeFileSync(join(home, '.reflex', 'profiles', 'defaults'), 'agy tom\nclaude tom\n')
    writeFileSync(
      join(data, 'settings.json'),
      JSON.stringify({
        harness: 'agy[tom]',
        defaultMachine: 'mini',
        choices: ['claude[tom]', 'agy[tom]', 'pi', 'opencode'],
      }),
    )

    const jev = join(dir, 'jev')
    writeFileSync(jev, `#!/bin/sh\ncat > "${dir}/decision.json"\necho banner\necho '{"ok":true,"result":{"answers":{"folder":{"choice":"f0","probabilities":{"f0":1.0}}}}}'\n`)
    chmodSync(jev, 0o755)

    const cfg: Cfg = {
      sock: join(dir, 'h.sock'),
      core: join(dir, 'c.sock'),
      shell: '/bin/zsh',
      backend: 'core',
      link: join(dir, 'l.sock'),
      bind: '127.0.0.1',
      port: 0,
      token: 't',
      jev,
      harness: 'claude',
      threshold: 6000,
      home,
      data,
      web: dir,
      scan: '/usr/bin/true',
      undo: 100000,
      shown: false,
    }
    const d = new Daemon(cfg)
    d.post({m: 'indexed', folders: [folder]})

    const get = async (path: string) => {
      const raw = String(await d.endpoint(path, {method: 'GET', path, query: [], headers: [], body: ''}, Js.NULL))
      return JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4))
    }
    const post = async (path: string, o: object) => {
      const raw = String(await d.endpoint(path, {method: 'POST', path, query: [], headers: [], body: ''}, json(JSON.stringify(o))))
      return JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4))
    }

    // /api/config reflects live settings.json (overriding startup cfg.harness='claude')
    const c1 = await get('/api/config')
    expect(c1).toMatchObject({
      ok: true,
      harness: 'agy[tom]',
      defaultMachine: 'mini',
      choices: ['claude[tom]', 'agy[tom]', 'pi', 'opencode'],
      defaults: {agy: 'tom', claude: 'tom'},
    })

    expect(c1.decisionImages).toBe(true)
    const capture = () => JSON.parse(readFileSync(join(dir, 'decision.json'), 'utf8')).request
    const paste = {text: 'fix this', images: ['/9j/2Q==']}
    await post('/api/candidates', paste)
    expect(capture().images).toEqual([{ref: 'attachment-1', data: '/9j/2Q==', mimeType: 'image/jpeg'}])

    // /api/candidates with "cursor" in prompt inherits agy[tom] (never picks cursor!)
    const cand = await post('/api/candidates', {text: 'Help me remove the cursor capture logic'})
    expect(cand.harness).toBe('agy')
    expect(cand.profile).toBe('tom')
    expect(cand.decision.label).toBe('new agy[tom] in app')
    expect(cand.decision.action).toMatchObject({type: 'spawn', kind: 'agy', profile: 'tom'})

    // /api/spawn with empty kind inherits agy[tom]; spec string 'agy[tom]' also splits cleanly
    const spDefault = await post('/api/spawn', {cwd: '/Users/me/VCS/app', text: ''})
    expect(spDefault.label).toBe('new agy[tom] in app')
    expect(spDefault.action).toMatchObject({type: 'spawn', kind: 'agy', profile: 'tom'})

    const spSpec = await post('/api/spawn', {cwd: '/Users/me/VCS/app', kind: 'agy[tom]', text: 'hi'})
    expect(spSpec.label).toBe('new agy[tom] in app')
    expect(spSpec.action).toMatchObject({type: 'spawn', kind: 'agy', profile: 'tom'})

    // Updating settings.json to bare 'agy' resolves to 'agy[tom]' live via ~/.reflex/profiles/defaults
    writeFileSync(join(data, 'settings.json'), JSON.stringify({harness: 'agy', defaultMachine: '', decisionImages: false}))
    const c2 = await get('/api/config')
    expect(c2.decisionImages).toBe(false)
    await post('/api/candidates', paste)
    expect(capture().images).toBeUndefined()
    expect(capture().state).not.toContain('attachment-1')
    expect(c2.harness).toBe('agy[tom]')
    expect(c2.defaultMachine).toBe('')
    expect(c2.choices).toEqual(['claude[tom]', 'agy[tom]', 'pi', 'pi-fabric', 'opencode', 'amp'])

    // pi-fabric spawns cleanly both bare and profiled
    const spPf = await post('/api/spawn', {cwd: '/Users/me/VCS/app', kind: 'pi-fabric', text: 'hi'})
    expect(spPf.label).toBe('new pi-fabric in app')
    expect(spPf.action).toMatchObject({type: 'spawn', kind: 'pi-fabric', text: 'hi'})
    const spPfProf = await post('/api/spawn', {cwd: '/Users/me/VCS/app', kind: 'pi-fabric[work]', text: ''})
    expect(spPfProf.label).toBe('new pi-fabric[work] in app')
    expect(spPfProf.action).toMatchObject({type: 'spawn', kind: 'pi-fabric', profile: 'work'})
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('GET /api/config refreshes machines from herdr-core, machines/list, agents, and folders, and /api/candidates scopes "." to local', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-machines-'))
  try {
    const home = join(dir, 'home')
    const data = join(dir, 'data')
    mkdirSync(join(data, 'machines'), {recursive: true})
    mkdirSync(home, {recursive: true})
    writeFileSync(join(data, 'machines', 'list'), 'tunnel-mac\n')

    const jev = join(dir, 'jev')
    const jevLog = join(dir, 'jev.log')
    writeFileSync(
      jev,
      `#!/bin/sh\ncat > "${jevLog}"\necho '{"ok":true,"result":{"answers":{"folder":{"choice":"f0","probabilities":{"f0":1.0}}}}}'\n`,
    )
    chmodSync(jev, 0o755)

    const coreSock = join(dir, 'core.sock')
    let coreServer: ReturnType<typeof Bun.listen> | null = null
    try {
      coreServer = Bun.listen({
        unix: coreSock,
        socket: {
          data(socket, chunk) {
            const req = JSON.parse(Buffer.from(chunk).toString('utf8').trim())
            if (req.method === 'machine.list') {
              socket.write(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: req.id,
                  result: {
                    machines: [
                      {name: 'mini', state: 'connected'},
                      {name: 'workbench', state: 'disconnected'},
                    ],
                  },
                }) + '\n',
              )
              socket.end()
              return
            }
            socket.write(JSON.stringify({jsonrpc: '2.0', id: req.id, result: {}}) + '\n')
            socket.end()
          },
        },
      })
    } catch {
      coreServer = null
    }

    const cfg: Cfg = {
      sock: join(dir, 'h.sock'),
      core: coreSock,
      shell: '/bin/zsh',
      backend: 'core',
      link: join(dir, 'l.sock'),
      bind: '127.0.0.1',
      port: 0,
      token: 't',
      jev,
      harness: 'claude',
      threshold: 6000,
      home,
      data,
      web: dir,
      scan: '/usr/bin/true',
      undo: 100000,
      shown: false,
    }
    const d = new Daemon(cfg)
    const localFolder: Folder = {path: '/Users/me/VCS/local-app', name: 'local-app', desc: 'local repo', recent: '', branch: 'main', age: 1, uses: 1}
    const remoteFolder: Folder = {path: 'studio:/Users/me/VCS/remote-app', name: 'remote-app', desc: 'remote repo', recent: '', branch: 'main', age: 1, uses: 1}
    d.post({m: 'indexed', folders: [localFolder, remoteFolder]})
    d.post({
      m: 'polled',
      ok: true,
      agents: [
        {pane: 't1', name: 'a1', kind: 'claude', status: 'idle', cwd: '/Users/me/VCS/local-app', title: 'Local', seq: 1, session: '', screen: '', parent: '', profile: ''},
        {pane: 'studio/t2', name: 'a2', kind: 'claude', status: 'idle', cwd: '/Users/me/VCS/remote-app', title: 'Remote', seq: 1, session: '', screen: '', parent: '', profile: ''},
      ],
    })

    const get = async (path: string) => {
      const raw = String(await d.endpoint(path, {method: 'GET', path, query: [], headers: [], body: ''}, Js.NULL))
      return JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4))
    }
    const post = async (path: string, o: object) => {
      const raw = String(await d.endpoint(path, {method: 'POST', path, query: [], headers: [], body: ''}, json(JSON.stringify(o))))
      return JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4))
    }

    try {
      // Unit-test herdr-core machine.list parsing directly (works inside Seatbelt sandboxes too)
      const parsedStatuses = Hc.parseMachineStatuses(
        Js.done(
          json(
            JSON.stringify({
              machines: [
                {name: 'mini', state: 'connected'},
                {name: 'workbench', state: 'disconnected'},
              ],
            }),
          ),
        ),
      )
      expect(parsedStatuses).toEqual({
        ok: true,
        v: [
          {name: 'mini', state: 'connected'},
          {name: 'workbench', state: 'disconnected'},
        ],
      })

      const c = await get('/api/config')
      expect(c.ok).toBe(true)
      expect(c.machines).toContain('tunnel-mac')
      expect(c.machines).toContain('studio')
      const liveProbe = coreServer ? await Hc.listMachineStatuses(coreSock) : Js.fail(1, 'no server')
      if (liveProbe.ok) {
        expect(c.machines).toContain('mini')
        expect(c.machines).toContain('workbench')
        expect(c.machineStates).toMatchObject({mini: 'connected', workbench: 'disconnected'})
      }

      // Explicit machine='.' scopes strictly to This Mac's local agents and folders
      await post('/api/candidates', {text: 'check status', machine: '.'})
      const localReq = readFileSync(jevLog, 'utf8')
      expect(localReq).toContain('local-app')
      expect(localReq).not.toContain('remote-app')

      // Explicit machine='studio' scopes strictly to studio's agents and folders
      await post('/api/candidates', {text: 'check status', machine: 'studio'})
      const studioReq = readFileSync(jevLog, 'utf8')
      expect(studioReq).toContain('remote-app')
      expect(studioReq).not.toContain('local-app')
    } finally {
      coreServer?.stop(true)
    }
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('remote machine spawns and routes omit this Mac default profile unless explicitly requested', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-remote-prof-'))
  try {
    const home = join(dir, 'home')
    const data = join(dir, 'data')
    mkdirSync(join(home, '.reflex', 'profiles', 'agy', 'tom'), {recursive: true})
    mkdirSync(data, {recursive: true})
    writeFileSync(join(home, '.reflex', 'profiles', 'defaults'), 'agy tom\n')
    writeFileSync(join(data, 'settings.json'), JSON.stringify({harness: 'agy[tom]', choices: ['agy[tom]', 'claude']}))

    // Pure route helpers: local folder gets agy[tom], remote folder strips local default profile
    const defaults = {agy: 'tom', claude: 'work'}
    const remoteFolder: Folder = {path: 'desk-1:/Users/me/VCS/platform-app', name: 'platform-app', desc: 'repo', recent: '', branch: 'main', age: 1, uses: 1}
    const want: R.Pick = {key: 'f0', bp: 9000, all: [{key: 'f0', bp: 9000}]}

    const dLocal = R.decide('fix bug', home, 'agy[tom]', 6000, [], [folder], undefined, want, defaults)
    expect(dLocal).toMatchObject({d: 'go', label: 'new agy[tom] in app', action: {type: 'spawn', kind: 'agy', profile: 'tom'}})

    const dRemoteDefault = R.decide('fix bug', home, 'agy[tom]', 6000, [], [remoteFolder], undefined, want, defaults)
    expect(dRemoteDefault).toMatchObject({d: 'go', label: 'new agy in platform-app', action: {type: 'spawn', kind: 'agy'}})
    if (dRemoteDefault.d === 'go' && dRemoteDefault.action.type === 'spawn') {
      expect(dRemoteDefault.action.profile).toBeUndefined()
    }

    // Explicit bare `/agy` on remote also omits this Mac's default profile so desk-1 resolves its own
    const dRemoteBareSlash = R.decide('/agy fix bug', home, 'agy[tom]', 6000, [], [remoteFolder], undefined, want, defaults)
    expect(dRemoteBareSlash).toMatchObject({d: 'go', label: 'new agy in platform-app', action: {type: 'spawn', kind: 'agy'}})
    if (dRemoteBareSlash.d === 'go' && dRemoteBareSlash.action.type === 'spawn') {
      expect(dRemoteBareSlash.action.profile).toBeUndefined()
    }

    // Explicit profile `/agy[mono]` on remote is always honored
    const dRemoteExplicit = R.decide('/agy[mono] fix bug', home, 'agy[tom]', 6000, [], [remoteFolder], undefined, want, defaults)
    expect(dRemoteExplicit).toMatchObject({d: 'go', label: 'new agy[mono] in platform-app', action: {type: 'spawn', kind: 'agy', profile: 'mono'}})

    // Daemon HTTP API: /api/spawn & /api/candidates
    const jev = join(dir, 'jev')
    writeFileSync(jev, `#!/bin/sh\ncat > /dev/null\necho banner\necho '{"ok":true,"result":{"answers":{"folder":{"choice":"f0","probabilities":{"f0":1.0}}}}}'\n`)
    chmodSync(jev, 0o755)
    const cfg: Cfg = {
      sock: join(dir, 'h.sock'),
      core: join(dir, 'c.sock'),
      shell: '/bin/zsh',
      backend: 'core',
      link: join(dir, 'l.sock'),
      bind: '127.0.0.1',
      port: 0,
      token: 't',
      jev,
      harness: 'agy[tom]',
      threshold: 6000,
      home,
      data,
      web: dir,
      scan: '/usr/bin/true',
      undo: 100000,
      shown: false,
    }
    const d = new Daemon(cfg)
    d.post({m: 'indexed', folders: [folder, remoteFolder]})
    const post = async (path: string, o: object) => {
      const raw = String(await d.endpoint(path, {method: 'POST', path, query: [], headers: [], body: ''}, json(JSON.stringify(o))))
      return JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4))
    }

    // Remote /api/spawn with no kind/profile omits local tom profile
    const spRemote = await post('/api/spawn', {cwd: 'desk-1:/Users/me/VCS/platform-app', text: 'check PR'})
    expect(spRemote.label).toBe('new agy in platform-app')
    expect(spRemote.action).toMatchObject({type: 'spawn', kind: 'agy', cwd: 'desk-1:/Users/me/VCS/platform-app'})
    expect(spRemote.action.profile).toBeUndefined()

    // Remote /api/spawn with explicit kind='agy[mono]' honors mono
    const spRemoteExplicit = await post('/api/spawn', {cwd: 'desk-1:/Users/me/VCS/platform-app', kind: 'agy[mono]', text: 'check PR'})
    expect(spRemoteExplicit.label).toBe('new agy[mono] in platform-app')
    expect(spRemoteExplicit.action).toMatchObject({type: 'spawn', kind: 'agy', profile: 'mono'})

    // Remote /api/candidates omits local tom profile so desk-1 picks its own default
    const candRemote = await post('/api/candidates', {text: 'check PR', machine: 'desk-1'})
    expect(candRemote.ok).toBe(true)
    expect(candRemote.harness).toBe('agy')
    expect(candRemote.profile).toBeUndefined()
    expect(candRemote.decision.label).toBe('new agy in platform-app')
    expect(candRemote.decision.action.profile).toBeUndefined()

    // Local /api/candidates still inherits local agy[tom]
    const candLocal = await post('/api/candidates', {text: 'check PR', machine: '.'})
    expect(candLocal.harness).toBe('agy')
    expect(candLocal.profile).toBe('tom')
    expect(candLocal.decision.label).toBe('new agy[tom] in app')
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('usage profiles exclude open harnesses and expose only display fields', async () => {
  const home = mkdtempSync(join(tmpdir(), 'profile-page-'))
  try {
    const root = join(home, '.reflex')
    mkdirSync(join(root, 'profiles/claude/local'), {recursive: true})
    mkdirSync(join(root, 'profiles/pi/local'), {recursive: true})
    mkdirSync(join(root, 'keys/profiles'), {recursive: true})
    writeFileSync(join(root, 'keys/profiles/codex[work].json'), '{}')
    writeFileSync(join(root, 'profiles/defaults'), 'codex work\n')
    const bin = join(home, '.local/bin')
    mkdirSync(bin, {recursive: true})
    const window = {label: 'Week', percent: 74, resetsAt: null}
    const usage = {plan: 'Pro', at: 100, windows: [window]}
    const output = JSON.stringify([{...usage, profile: 'codex[work]', error: 'private', secret: 'private'}])
    writeFileSync(join(bin, 'reflex-keys'), `#!/bin/sh
if [ "$*" = 'status --json' ]; then
  echo '[{"profile":"codex[work]","holder":"mini","holderId":"private","login":"usable","where":"private","current":["air"],"behind":["desk (gen 18)"]}]'
  exit 0
fi
[ "$*" = 'usage --json claude[local] codex[work]' ] || exit 1
echo '${output}'
`, {mode: 0o755})
    expect((await profilePage(home)).profiles).toEqual([
      {name: 'claude[local]', isDefault: false, status: null, usage: null},
      {name: 'codex[work]', isDefault: true, usage: {...usage, stale: true},
        status: {owner: 'mini', expires: null, current: ['air'], behind: ['desk'], warning: false}},
    ])
  } finally {
    rmSync(home, {recursive: true, force: true})
  }
})

test('Amp reports its own terminal state and preserves the active plugin thread label', () => {
  for (const state of ['idle', 'working', 'blocked', 'done']) {
    const t = json(JSON.stringify({address: 't1', labels: {'reflex.session': 'T-123'},
      status: {app: 'amp', state, msg: state === 'blocked' ? 'Input needed' : ''}}))
    expect(Hc.agentOf(t)).toMatchObject({kind: 'amp', status: state === 'done' ? 'finished' : state, session: 'T-123'})
  }
})

test('machine choices expose only named profiles, without default markers or diagnostic output', () => {
  expect(remoteProfileNames('agy[tom]\tdefault here\nagy[mono]\nagy[tom]\nunknown[x]\nclaude[bad name]\nerror')).toEqual(['agy[mono]', 'agy[tom]'])
})
