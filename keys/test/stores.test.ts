// The file and SQLite stores (amp, grok, opencode), the locks shared with the harnesses,
// and the atomic write, in a temp HOME.
import {afterAll, beforeAll, describe, expect, test} from 'bun:test'
import {Database} from 'bun:sqlite'
import {mkdirSync, mkdtempSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {dirLock, flock} from '../src/lock'
import {parse} from '../src/profile'
import {storeFor} from '../src/stores'
import {atomicWrite, redact} from '../src/util'
import {readJ, writeJ} from './world'

let T = ''
const saved = {...process.env}
beforeAll(() => { T = mkdtempSync(join(tmpdir(), 'reflex-keys-stores-')); Object.assign(process.env, {HOME: T, REFLEX_KEYS_STORE: 'file', REFLEX_KEYS_OS: 'linux'}) })
afterAll(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
  Object.assign(process.env, saved)
  rmSync(T, {recursive: true, force: true})
})

describe('stores', () => {
  test("agy off a Mac: the Keychain's value lands as agy's JSON file, and reads back the same", async () => {
    const p = parse('agy[t]'), s = storeFor(p), f = join(p.hhome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
    const json = JSON.stringify({token: {access_token: 'a1', token_type: 'Bearer', refresh_token: 'r1', expiry: '2030-01-01T00:00:00Z'}, auth_method: 'oauth', id_token_email: 'x@example.com'})
    const value = 'go-keyring-base64:' + Buffer.from(json).toString('base64')
    expect(await s.read()).toBe(null)
    await s.write({value}, false)
    expect(readJ(f)).toEqual(JSON.parse(json))
    expect(statSync(f).mode & 0o777).toBe(0o600)
    const back = await s.read()
    expect(back).toEqual({value})
    expect(s.fingerprint(back)).toBe(s.fingerprint({value}))
    await expect(s.write({value: 'go-keyring-base64:' + Buffer.from('not json').toString('base64')}, false)).rejects.toThrow()
    expect(readJ(f)).toEqual(JSON.parse(json))
  })

  test('grok: an oidc refresh token is left out of a copy; API keys stay', async () => {
    const p = parse('grok[t]'), s = storeFor(p), f = join(p.hhome, '.grok', 'auth.json')
    const login = {
      'https://auth.x.ai::b1a0': {key: 'k1', auth_mode: 'oidc', refresh_token: 'r1', expires_at: new Date(Date.now() + 3_600_000).toISOString(), create_time: new Date().toISOString()},
      'xai::api_key': {key: 'xai-1', auth_mode: 'api_key'},
    }
    writeJ(f, {other: {key: 'mine', auth_mode: 'api_key'}})
    expect(s.usable(login)).toBe(true)
    await s.write(login, false)
    const got = readJ(f)
    expect('refresh_token' in got['https://auth.x.ai::b1a0']).toBe(false)
    expect(got['xai::api_key'].key).toBe('xai-1')
    expect(got.other.key).toBe('mine')
    expect(s.usable(got)).toBe(false)
    expect(statSync(f).mode & 0o777).toBe(0o600)
  })

  test('Amp propagates the selected access session only and preserves local MCP', async () => {
    const p = parse('amp[t]'), s = storeFor(p), dir = join(p.hhome, '.local/share/amp')
    const file = join(dir, 'accounts/secrets.json')
    const account = {serverURL: 'https://ampcode.com/', userID: 'user_1', sessionID: 'abc-123', email: 'test@example.com'}
    const access = 'e30.' + Buffer.from(JSON.stringify({exp: 1900000000})).toString('base64url') + '.sig'
    const login = {account, access, refresh: 'holder-only'}
    writeJ(join(dir, 'secrets.json'), {'apiKey@https://ampcode.com/': 'old'})
    expect(await s.read()).toBeNull()
    writeJ(file, {'mcp-oauth-token@x': 'local'})
    await s.write(login, true)
    expect(await s.read()).toEqual(login)
    expect(s.expiry(login)).toBe(1900000000000)
    expect(s.strip(login)).toEqual({account, access})
    await s.write(login, false)
    expect(await s.read()).toEqual(s.strip(login))
    expect(s.usable(await s.read())).toBe(false)
    expect(readJ(file)['mcp-oauth-token@x']).toBe('local')
    expect(JSON.stringify(readJ(file))).not.toContain('holder-only')
    await expect(s.write({...login, account: {...account, userID:'user_2'}}, false)).rejects.toThrow('different account')
    await s.write({...login, account: {...account, sessionID: 'new'}}, true)
    expect(JSON.stringify(readJ(file))).not.toContain('abc-123')
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  test('opencode: rotating rows get refresh "" and expires 0; Copilot and keys as they are; other rows untouched', async () => {
    const p = parse('opencode[t]'), s = storeFor(p), f = join(p.hhome, '.local', 'share', 'opencode', 'opencode.db')
    mkdirSync(join(f, '..'), {recursive: true})
    const d = new Database(f, {create: true})
    d.exec('PRAGMA journal_mode = WAL')
    d.exec('CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT, label TEXT, value TEXT, active INTEGER, connector_id TEXT, method_id TEXT, time_created INTEGER, time_updated INTEGER)')
    d.query('INSERT INTO credential VALUES (?, ?, ?, ?, 1, NULL, ?, 1, 1)').run('cred_mcp', 'mcp:x', 'mcp', JSON.stringify({type: 'oauth', refresh: 'keep', access: 'a', expires: 5}), 'oauth')
    d.close()
    const rows = [
      {id: 'cred_oa', integration_id: 'openai', label: 'me', value: {type: 'oauth', methodID: 'chatgpt-browser', refresh: 'r1', access: 'a1', expires: Date.now() + 3_600_000}, active: 1, connector_id: null, method_id: 'chatgpt-browser', time_created: 2, time_updated: 2},
      {id: 'cred_gh', integration_id: 'github-copilot', label: 'gh', value: {type: 'oauth', methodID: 'device', refresh: 'gho', access: 'gho', expires: 0}, active: 1, connector_id: null, method_id: 'device', time_created: 2, time_updated: 2},
    ]
    expect(s.usable({rows})).toBe(true)
    await s.write({rows}, false)
    const got = (await s.read()).rows
    const oa = got.find((r: any) => r.id === 'cred_oa'), gh = got.find((r: any) => r.id === 'cred_gh')
    expect(oa.value).toMatchObject({refresh: '', expires: 0, access: 'a1'})
    expect(gh.value.refresh).toBe('gho')
    const db = new Database(f, {readonly: true})
    expect(JSON.parse((db.query("SELECT value FROM credential WHERE id = 'cred_mcp'").get() as any).value).refresh).toBe('keep')
    db.close()
    // a newer copy replaces the row in place
    await s.write({rows: [{...rows[0], value: {...rows[0].value, access: 'a2'}}]}, true)
    expect((await s.read()).rows.find((r: any) => r.id === 'cred_oa').value).toMatchObject({access: 'a2', refresh: 'r1'})
  })

  test('pi-fabric: parses bare and profiled specs and uses PI_CODING_AGENT_DIR auth.json like pi', async () => {
    const bare = parse('pi-fabric')
    expect(bare.harness).toBe('pi-fabric')
    expect(bare.name).toBe('')
    expect(bare.key).toBe('pi-fabric')

    const p = parse('pi-fabric[w]'), s = storeFor(p), f = join(p.dir!, 'pi-fabric', 'auth.json')
    expect(p.env.PI_CODING_AGENT_DIR).toBe(join(p.dir!, 'pi-fabric'))
    expect(s.where).toBe(f)
    const login = {
      anthropic: {type: 'oauth', refresh: 'rt-1', access: 'at-1', expires: Date.now() + 3_600_000},
      'github-copilot': {type: 'oauth', refresh: 'gho-1', access: 'gho-1', expires: Date.now() + 3_600_000},
    }
    expect(s.usable(login)).toBe(true)
    await s.write(login, false)
    const got = readJ(f)
    expect(got.anthropic.refresh).toBe('reflex-keys:not-the-holder')
    expect(got['github-copilot'].refresh).toBe('gho-1')
    expect(s.usable(got)).toBe(false)
  })
})

describe('locks and writes', () => {
  test("flock excludes another process (as Codex's and grok's locks do)", async () => {
    const f = join(T, 'auth.lock')
    const other = Bun.spawn(['python3', '-I', '-c', `import fcntl,time,sys\nf=open(sys.argv[1],'a')\nfcntl.flock(f,fcntl.LOCK_EX)\nprint('held',flush=True)\ntime.sleep(1.5)`, f], {stdout: 'pipe'})
    const reader = other.stdout.getReader()
    await reader.read()   // 'held'
    const t = Date.now()
    await flock(f, () => {}, {wait: 10_000})
    expect(Date.now() - t).toBeGreaterThan(800)
    await other.exited
  })

  test('a directory lock waits for its holder, clears one a dead process left, and is reentrant', async () => {
    const l = join(T, 'x.lock')
    let inner = false
    await dirLock(l, () => dirLock(l, () => { inner = true }, {stale: 5_000}), {stale: 5_000})
    expect(inner).toBe(true)
    mkdirSync(l); Bun.write(`${l}.reflex-keys`, '999999')   // left by a process that's gone
    await dirLock(l, () => {}, {stale: 60_000, wait: 2_000})
    mkdirSync(l)                                              // someone else's, fresh
    await expect(dirLock(l, () => {}, {stale: 60_000, wait: 300})).rejects.toThrow('locked')
    rmSync(l, {recursive: true})
  })

  test('atomic write: private, replaces a link target, never a partial file', () => {
    const f = join(T, 'a.json')
    atomicWrite(f, '{"a":1}')
    expect(statSync(f).mode & 0o777).toBe(0o600)
    atomicWrite(f, '{"a":2}')
    expect(readJ(f)).toEqual({a: 2})
  })

  test('redact hides anything token-like', () => {
    expect(redact('failed: sk-ant-oat01-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 bad')).toBe('failed: […] bad')
    expect(redact('claude[work]: gen 3')).toBe('claude[work]: gen 3')
  })
})
