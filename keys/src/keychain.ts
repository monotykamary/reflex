// macOS Keychain items through /usr/bin/security. Secrets go in on stdin (`security -i`)
// and come out on stdout, never in argv.
import {spawnSync} from 'node:child_process'
import {userInfo} from 'node:os'
import {keychainStore, os} from './profile'
import {fail} from './util'

const SECURITY = '/usr/bin/security'
const LAUNCHCTL = '/bin/launchctl'
const env = (home?: string) => (home ? {...process.env, HOME: home} : process.env)
const q = (s: string) => {
  if (/["\n\\]/.test(s)) fail(`a Keychain name can't hold quotes, backslashes or newlines: ${s}`)
  return `"${s}"`
}

export type Item = {service: string; account: string; keychain?: string; home?: string}

// Your default Keychain, or the one REFLEX_KEYS_KEYCHAIN names (tests: a temp Keychain).
export const defaultKeychain = () => process.env.REFLEX_KEYS_KEYCHAIN || undefined

// macOS launchd session name ("Aqua", "Background", ...), or null off macOS.
export function launchdSession(): string | null {
  if (process.env.REFLEX_KEYS_SESSION !== undefined) return process.env.REFLEX_KEYS_SESSION || null
  if (os() !== 'darwin') return null
  try {
    const r = spawnSync(LAUNCHCTL, ['managername'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000})
    return r.status === 0 ? (r.stdout ?? '').trim() || null : null
  } catch { return null }
}

// Whether macOS's default Keychain is inaccessible in this process's session (e.g. a
// herdr-core running in the Background launchd session instead of Aqua). Never prompts.
export function accessProblem(): string | null {
  if (process.env.REFLEX_KEYS_KEYCHAIN_PROBLEM !== undefined) return process.env.REFLEX_KEYS_KEYCHAIN_PROBLEM || null
  if (!keychainStore() || defaultKeychain()) return null
  const sess = launchdSession()
  const r = spawnSync(SECURITY, ['show-keychain-info'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000})
  if (r.status === 0) return null
  const why = (r.stderr ?? '').trim()
  if (sess && sess !== 'Aqua') return `running in ${sess} session (Keychain inaccessible, exit ${r.status})`
  return `Keychain inaccessible (security exit ${r.status}${why ? `: ${why}` : ''})`
}

// `security` finds the default Keychain from $HOME: a write with no Keychain named under a
// HOME that has none asks about a missing Keychain in a dialog (and one under a profile's
// HOME lands in that profile's). So Claude's items are written with your real HOME (your
// login Keychain), agy's with HOME=<p>/home and that profile Keychain's path; a write naming
// no Keychain from any other HOME is refused.
function guard(it: Item) {
  if (it.keychain) return
  const h = it.home ?? process.env.HOME
  if (h && h !== userInfo().homedir) fail(`not writing "${it.service}" to the default Keychain from another HOME (${h}): name a Keychain`)
}

export function read(it: Item): string | null {
  const args = ['find-generic-password', '-a', it.account, '-s', it.service, '-w', ...(it.keychain ? [it.keychain] : [])]
  const r = spawnSync(SECURITY, args, {env: env(it.home), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000})
  if (r.status === 44) return null   // errSecItemNotFound
  if (r.status !== 0) {
    const detail = (r.stderr ?? '').trim() || (r.status === 36 ? `User interaction is not allowed (Keychain locked or ${launchdSession() ?? 'non-GUI'} session)` : '')
    fail(`reading the Keychain item "${it.service}" failed (security exit ${r.status})${detail ? `: ${detail}` : ''}`)
  }
  return r.stdout.replace(/\n$/, '')
}

export function present(it: Item): boolean {
  const args = ['find-generic-password', '-a', it.account, '-s', it.service, ...(it.keychain ? [it.keychain] : [])]
  return spawnSync(SECURITY, args, {env: env(it.home), stdio: 'ignore', timeout: 20_000}).status === 0
}

function interactive(line: string, home?: string) {
  // security -i reads a line of at most about 4 KB
  if (line.length > 4000) fail('this login is too long to hand to security on stdin')
  // (It ends at the end of its input: this security has no `quit`, which fails the run.)
  const r = spawnSync(SECURITY, ['-i'], {env: env(home), input: line + '\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000})
  if (r.status !== 0) fail(`security -i failed (exit ${r.status})`)
  return r
}

// Add or replace, then read back: security -i doesn't report a failed command in its exit code.
export function write(it: Item, value: string) {
  guard(it)
  const hex = Buffer.from(value, 'utf8').toString('hex')
  interactive(`add-generic-password -U -a ${q(it.account)} -s ${q(it.service)} -X ${q(hex)}${it.keychain ? ' ' + q(it.keychain) : ''}`, it.home)
  if (read(it) !== value) fail(`writing the Keychain item "${it.service}" didn't take (is that Keychain unlocked?)`)
}

export function unlock(keychain: string, password: string, home?: string) {
  interactive(`unlock-keychain -p ${q(password)} ${q(keychain)}`, home)
  const r = spawnSync(SECURITY, ['show-keychain-info', keychain], {env: env(home), stdio: 'ignore', timeout: 20_000})
  if (r.status !== 0) fail(`couldn't unlock ${keychain}`)
}
