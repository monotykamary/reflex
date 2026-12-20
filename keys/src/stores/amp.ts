// Amp's multi-account CLI keeps one access/refresh pair per server, user and
// session. Never send the entire account registry or the OAuth store.
import {join} from 'node:path'
import {parse, type Profile} from '../profile'
import {fail, jwtExp, now, readJson, writeJson} from '../util'
import {fp, margin, run, type Store} from './store'

const server = 'https://ampcode.com/'
type Account = {serverURL: string; userID: string; sessionID: string; email: string}
type Login = {account: Account; access: string; refresh?: string}
const root = (p: Profile) => join(p.hhome, '.local/share/amp')
const registry = (p: Profile) => join(root(p), 'accounts.json')
const secrets = (p: Profile) => join(root(p), 'accounts/secrets.json')
function index(p: Profile) {
  const db = readJson(registry(p)) ?? {version: 1, accounts: [], active: {}, legacyHandled: {}, legacyDisabled: true}
  if (db.version !== 1 || !Array.isArray(db.accounts) || !db.active) fail('Unsupported Amp account registry')
  return db
}
function identity(a: Account) {
  if (a?.serverURL !== server || !/^user_[a-zA-Z0-9_-]+$/.test(a.userID) ||
      !/^[a-zA-Z0-9_-]+$/.test(a.sessionID) || typeof a.email !== 'string' || !a.email) fail('Expected an Amp CLI OAuth account')
  return {serverURL: server, userID: a.userID, sessionID: a.sessionID, email: a.email}
}
function slots(a: Account) {
  const suffix = '@' + server + '#cli-account=' + a.userID + '&session=' + a.sessionID
  return {access: 'apiKey' + suffix, refresh: 'oauth-refresh-token' + suffix}
}
function erase(db: any, a: Account) {
  const names = slots(a)
  delete db[names.access]
  delete db[names.refresh]
}
function current(p: Profile): Login | null {
  const db = index(p)
  const active = db.accounts.find((a: Account) => a.serverURL === server && a.userID === db.active[server])
  if (!active?.sessionID || active.legacy) return null
  const account = identity(active), names = slots(account)
  const data = readJson(secrets(p)) ?? {}
  const access = data[names.access], refresh = data[names.refresh]
  if (!jwtExp(access)) return null
  return {account, access, ...(typeof refresh === 'string' && refresh ? {refresh} : {})}
}
const native = (p: Profile) => run(p, ['amp', 'threads', 'list', '--limit', '1'], {HOME: p.home, XDG_DATA_HOME: join(p.hhome, '.local/share'), XDG_CACHE_HOME: join(p.hhome, '.cache')},
  {drop: ['AMP_API_KEY', 'AMP_URL'], timeout: 30000})

export function ampStore(p: Profile): Store {
  return {
    rotates: true, where: registry(p),
    async read() { return current(p) },
    usable: (c: Login) => !!c?.refresh && !!jwtExp(c.access),
    strip: (c: Login) => ({account: identity(c.account), access: c.access}),
    async write(c: Login, full) {
      const account = identity(c.account), names = slots(account)
      if (!jwtExp(c.access) || (full && !c.refresh)) fail('Incomplete Amp session')
      const db = index(p), data = readJson(secrets(p)) ?? {}
      const old = db.accounts.find((a: Account) => a.serverURL === server && a.userID === account.userID)
      if (db.active[server] && db.active[server] !== account.userID) fail('Amp profile belongs to a different account')
      if (old?.sessionID) erase(data, old)
      data[names.access] = c.access
      delete data[names.refresh]
      if (full) data[names.refresh] = c.refresh
      db.accounts = db.accounts.filter((a: Account) => a !== old)
      db.accounts.push({...account, legacy: null, legacyURL: null})
      db.active[server] = account.userID
      writeJson(secrets(p), data)
      writeJson(registry(p), db)
    },
    expiry: c => jwtExp(c.access), loginEnd: () => null,
    fingerprint: c => fp(c.account, c.access, c.refresh),
    due: c => (jwtExp(c.access) ?? 0) <= now() + margin('amp', 5 * 60_000),
    async refresh(c) {
      // Let Amp decide when to exchange its own OAuth token. Never impersonate its client.
      await native(p)
      const next = current(p)
      if (!next?.refresh || next.account.userID !== c.account.userID) fail('Check the Amp holder login')
      return next.access === c.access ? 'Amp session still current' : 'Amp renewed its session'
    },
    guard: fn => fn(),
  }
}

// Move just the selected native session. Refuse an occupied target and
// detach the source only after the new account works. Logout would revoke it.
export async function adoptAmp(p: Profile, email: string) {
  if (p.harness !== 'amp' || !p.name) fail('Expected amp[NAME]')
  const source = parse('amp'), login = current(source)
  if (!login?.refresh || login.account.email !== email) fail('Expected the selected Amp account in the home login')
  if (index(p).accounts.length) fail('Amp profile already has accounts')
  const store = ampStore(p)
  await store.write(login, true)
  await native(p)
  const after = current(p)
  if (!after?.refresh || after.account.userID !== login.account.userID ||
      store.fingerprint(current(source)) !== store.fingerprint(login)) fail('Amp changed during adoption. Check both accounts.')
  const db = index(source), data = readJson(secrets(source))
  db.accounts = db.accounts.filter((a: Account) => a.serverURL !== server || a.userID !== login.account.userID)
  delete db.active[server]
  erase(data, login.account)
  writeJson(registry(source), db)
  writeJson(secrets(source), data)
}
