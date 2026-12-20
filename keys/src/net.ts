// The other machines, through herdr-core: `hc machine ls` lists them, `hc exec --on M -i`
// runs reflex-keys there with a payload on stdin (never in argv). A box gets the binary at
// ~/.local/bin/reflex-keys.
import type {Lease} from './lease'
import {harnessPath, os} from './profile'
import {redact} from './util'

export type Meta = {
  id: string; os: string; version: string
  ampOAuth?: boolean; session?: string; keychainError?: string
  profiles: Record<string, Lease & {pending?: boolean}>
}
export type Reply = {code: number; out: string; err: string}
export type ListedMachine = {name: string; state: string; temporary?: boolean}

const HC = () => process.env.REFLEX_KEYS_HC || 'hc'
const hcEnv = () => ({...process.env, PATH: harnessPath()})
const REMOTE = 'exec "$HOME/.local/bin/reflex-keys" "$@"'

// Every machine herdr-core currently has (connected or away), or null if hc didn't answer.
export async function listMachines(): Promise<ListedMachine[] | null> {
  try {
    const p = Bun.spawn([HC(), 'machine', 'ls', '--json'], {env: hcEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 30_000})
    const out = await new Response(p.stdout).text()
    if ((await p.exited) !== 0) return null
    const j = JSON.parse(out)
    if (!Array.isArray(j?.machines)) return null
    return j.machines
      .filter((m: any) => typeof m?.name === 'string' && m.name !== '')
      .map((m: any) => ({name: String(m.name), state: String(m.state ?? ''), temporary: Boolean(m.temporary)}))
  } catch { return null }
}

export async function machines(): Promise<string[]> {
  const list = await listMachines()
  return (list ?? []).filter(m => m.state === 'connected').map(m => m.name)
}

export async function call(machine: string, args: string[], input?: string, timeout = 120_000): Promise<Reply> {
  const p = Bun.spawn([HC(), 'exec', '--on', machine, '-i', '--timeout', String(Math.ceil(timeout / 1000)), '--', 'sh', '-c', REMOTE, 'reflex-keys', ...args], {
    env: hcEnv(),
    stdin: input === undefined ? 'ignore' : new Blob([input]), stdout: 'pipe', stderr: 'pipe', timeout: timeout + 15_000,
  })
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  return {code: await p.exited, out, err}
}

export async function callJson<T = any>(machine: string, args: string[], input?: string): Promise<T> {
  const r = await call(machine, args, input)
  let j: any
  try { j = JSON.parse(r.out) } catch {}
  if (r.code !== 0 || j === undefined) {
    const why = j?.error ?? (r.err.trim().split('\n').slice(-1)[0] || `exit ${r.code}`)
    throw new Error(`${machine}: ${redact(why)}`)
  }
  return j
}

// On macOS, which launchd session local herdr-core runs children in ("Aqua", "Background", ...).
export async function localCoreSession(): Promise<string | null> {
  if (os() !== 'darwin') return null
  try {
    const p = Bun.spawn([HC(), 'exec', '--timeout', '10', '--', '/bin/launchctl', 'managername'], {
      env: hcEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: 15_000,
    })
    const out = (await new Response(p.stdout).text()).trim()
    return (await p.exited) === 0 && out ? out : null
  } catch { return null }
}

// Restart local herdr-core in place (its terminals keep running). Run from Aqua so macOS
// bootstraps the replacement core into gui/<uid> when the previous core was stuck in Background.
export async function restartLocalCore(): Promise<{ok: boolean; err: string}> {
  try {
    const p = Bun.spawn([HC(), 'server', 'restart', '--json'], {
      env: hcEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 30_000,
    })
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
    return {ok: (await p.exited) === 0, err: redact((err.trim() || out.trim()).split('\n').slice(-1)[0] ?? '')}
  } catch (e: any) { return {ok: false, err: redact(e?.message ?? String(e))} }
}
