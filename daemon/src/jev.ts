// Persistent warm `jev-fabric -- serve` client.
//
// Keeps one `jev-fabric -- serve` child alive across calls (up to 1 hour,
// 500 evaluations, 5M tokens) so TLS connections and resolved credentials stay
// warm for both ⌥⌥ routing and permission gating.
//
// Backwards-compatible with one-shot test mocks: if a spawned binary does not
// print a `{"ready":...}` banner shortly after startup, it falls back cleanly
// to the one-shot stdin-to-EOF `Host.run` path.

import * as Host from './host.ts'
import * as Js from './js.ts'

const WARM_ARGS = ['--', 'serve', '--timeout-ms', '3600000', '500', '5000000']
const ONESHOT_ARGS = ['--', 'serve', '--timeout-ms', '60000', '1', '60000']

type Waiter = {
  resolve: (res: {banner: string; line: string; detached?: boolean} | null) => void
  timer: ReturnType<typeof setTimeout>
}

const RE_TOP_ID = /^\{\s*"id"\s*:\s*(?:[0-9]+|"(?:[^"\\]|\\.)*")\s*,/

// Rewrites the top-level `"id":...` field of a serve request JSON line to `id`,
// or inserts it when absent. Preserves the exact request payload verbatim.
export function withRequestId(line: string, id: number): string {
  const t = line.trim()
  if (!t.startsWith('{')) return line
  if (RE_TOP_ID.test(t)) return t.replace(RE_TOP_ID, `{"id":${id},`) + '\n'
  return `{"id":${id},${t.slice(1)}\n`
}

// Extracts a numeric `id` from a JSONL serve response line, or null if absent.
export function responseId(line: string): number | null {
  const r = Js.read(line)
  if (!r.ok) return null
  const v = Js.get(r.v, 'id')
  if (!v || v.t !== 'num') return null
  const n = Number(v.lex)
  return Number.isFinite(n) ? n : null
}

// True when a serve response indicates the session's budget or lifetime ended
// and a fresh warm session should be spawned.
export function needsRespawn(line: string): boolean {
  const r = Js.read(line)
  if (!r.ok) return false
  if (Js.asBool(Js.get(r.v, 'ok'))) return false
  const msg = (Js.textOf(Js.path(['error', 'message'], r.v)) || Js.textAt(r.v, 'error')).toLowerCase()
  const code = Js.asU32(Js.path(['error', 'code'], r.v), 0)
  return msg === 'jev session recycled' || msg === 'jev-fabric serve exited' || code === 124 || msg.includes('budget exhausted') || msg.includes('deadline') || msg.includes('session ended')
}

// True when a completed `decide` response exhausted the warm session's budget
// (for example, unknown usage on an upstream HTTP error). Recycle after
// returning this reply so the next call gets a fresh warm session.
export function budgetExhausted(line: string): boolean {
  const r = Js.read(line)
  if (!r.ok || !Js.asBool(Js.get(r.v, 'ok'))) return false
  return Js.asBool(Js.path(['result', 'budget', 'exhausted'], r.v))
}

const LEGACY_JEV_PROVIDERS = new Set(['typesafe', 'openrouter', 'vercel', 'subq'])

// Builds the child environment for `jev-fabric -- serve`. Legacy `JEV_PROVIDER`
// only accepts typesafe/openrouter/vercel/subq at serve startup, so non-legacy
// providers (gemini, openai) are forwarded via DECISION_PROVIDER and stripped
// from JEV_PROVIDER.
export function jevEnv(src: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {...src}
  if (!env.DECISION_PROVIDER && env.JEV_PROVIDER) env.DECISION_PROVIDER = env.JEV_PROVIDER
  if (env.JEV_PROVIDER && !LEGACY_JEV_PROVIDERS.has(env.JEV_PROVIDER)) {
    delete env.JEV_PROVIDER
  }
  if (!env.DECISION_CREDENTIAL_COMMAND && env.JEV_CREDENTIAL_COMMAND) {
    env.DECISION_CREDENTIAL_COMMAND = env.JEV_CREDENTIAL_COMMAND
  }
  return env
}

export class JevSession {
  private readonly cmd: string
  private readonly readyGraceMs: number
  private proc: ReturnType<typeof Bun.spawn> | null = null
  private sink: import('bun').FileSink | null = null
  private banner = ''
  private nextId = 1
  private waiters = new Map<number, Waiter>()
  private starting: Promise<boolean> | null = null
  private oneshotOnly = false
  private startTimeouts = 0
  private closed = false

  constructor(cmd: string, readyGraceMs?: number) {
    this.cmd = cmd
    // Real jev-fabric emits `{"ready":...}` in ~20-150ms; give it 2s on cold
    // startup. Non-jev-fabric mock scripts in tests wait on stdin EOF, so give
    // them a shorter grace window.
    this.readyGraceMs = readyGraceMs ?? (cmd.includes('jev-fabric') ? 2000 : 250)
  }

  // Send one `jev` JSONL request line and return `banner + "\n" + responseLine`
  // (matching the two-line format expected by Route.response).
  async call(line: string, max: number, timeoutMs: number): Promise<string> {
    if (this.closed) return ''
    if (this.oneshotOnly) return this.oneshot(line, max, timeoutMs)

    const started = Date.now()
    const out = await this.callWarm(line, timeoutMs)
    if (out === null) {
      return this.oneshot(line, max, timeoutMs)
    }
    if (!this.closed && needsRespawn(out.line)) {
      // These synthetic failures already detached the old worker. A sibling
      // waiter may have started its replacement before our continuation runs.
      if (!out.detached) this.reset()
      const remaining = timeoutMs - (Date.now() - started)
      if (remaining < 100) return out.banner + '\n' + out.line
      const retry = await this.callWarm(line, remaining)
      if (retry !== null) {
        if (budgetExhausted(retry.line)) this.reset()
        return retry.banner + '\n' + retry.line
      }
      const left = timeoutMs - (Date.now() - started)
      return this.closed || left < 100 ? out.banner + '\n' + out.line : this.oneshot(line, max, left)
    }
    if (budgetExhausted(out.line)) this.reset()
    return out.banner + '\n' + out.line
  }

  // Gracefully close the warm child (called on daemon shutdown).
  close() {
    this.closed = true
    this.reset()
  }

  private async oneshot(line: string, max: number, timeoutMs: number): Promise<string> {
    const r = await Host.run(this.cmd, ONESHOT_ARGS, line, max, timeoutMs)
    return r.ok ? r.v.out : ''
  }

  private async callWarm(line: string, timeoutMs: number): Promise<{banner: string; line: string; detached?: boolean} | null> {
    const ok = await this.ensureStarted()
    if (!ok || !this.sink) return null
    const id = this.nextId++
    const framed = withRequestId(line, id)
    return new Promise<{banner: string; line: string; detached?: boolean} | null>((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id)
        // A hung call may have wedged the session's serial Jev queue; recycle it.
        this.reset()
        resolve({
          detached: true,
          banner: '{"ready":{}}',
          line: '{"id":' + id + ',"ok":false,"error":{"code":124,"message":"jev request timed out"}}',
        })
      }, Math.max(100, timeoutMs))
      this.waiters.set(id, {resolve, timer})
      try {
        this.sink!.write(framed)
        void this.sink!.flush()
      } catch {
        clearTimeout(timer)
        this.waiters.delete(id)
        this.reset()
        resolve(null)
      }
    })
  }

  private ensureStarted(): Promise<boolean> {
    if (this.proc && this.sink && this.banner) return Promise.resolve(true)
    if (this.starting) return this.starting
    this.starting = this.spawnWarm().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private spawnWarm(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let proc: ReturnType<typeof Bun.spawn>
      try {
        proc = Bun.spawn([this.cmd, ...WARM_ARGS], {stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: jevEnv()})
      } catch {
        this.oneshotOnly = true
        resolve(false)
        return
      }
      this.proc = proc
      this.sink = proc.stdin as import('bun').FileSink
      this.banner = ''

      let settled = false
      const finishStart = (ok: boolean, permanentFallback: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(readyTimer)
        if (ok) {
          this.startTimeouts = 0
        } else {
          if (permanentFallback) this.oneshotOnly = true
          this.reset()
        }
        resolve(ok)
      }

      const readyTimer = setTimeout(() => {
        this.startTimeouts++
        const permanent = !this.cmd.includes('jev-fabric') || this.startTimeouts >= 2
        finishStart(false, permanent)
      }, this.readyGraceMs)

      // Drain stderr so the child can never block on a full stderr pipe.
      const stderr = proc.stderr as ReadableStream<Uint8Array> | null
      if (stderr) {
        void (async () => {
          try {
            const rd = stderr.getReader()
            while (!(await rd.read()).done) {
              // discard
            }
          } catch {}
        })()
      }

      const stdout = proc.stdout as ReadableStream<Uint8Array> | null
      if (!stdout) {
        finishStart(false, true)
        return
      }

      void (async () => {
        const decoder = new TextDecoder()
        let buf = ''
        try {
          const rd = stdout.getReader()
          for (;;) {
            const {value, done} = await rd.read()
            if (done) break
            buf += decoder.decode(value, {stream: true})
            let nl = buf.indexOf('\n')
            while (nl >= 0) {
              const raw = buf.slice(0, nl).replace(/\r$/, '')
              buf = buf.slice(nl + 1)
              nl = buf.indexOf('\n')
              if (!raw.trim()) continue
              if (!this.banner) {
                if (raw.trim().startsWith('{"ready":')) {
                  this.banner = raw
                  finishStart(true, false)
                } else {
                  finishStart(false, true)
                  return
                }
                continue
              }
              this.onLine(raw)
            }
          }
        } catch {
          // stream ended
        } finally {
          if (!settled) finishStart(false, false)
          if (this.proc === proc) this.failAllWaiters('jev-fabric serve exited')
        }
      })()

      void proc.exited.then(() => {
        if (!settled) finishStart(false, false)
        if (this.proc === proc) this.failAllWaiters('jev-fabric serve exited')
      })
    })
  }

  private onLine(line: string) {
    const id = responseId(line)
    if (id !== null) {
      const w = this.waiters.get(id)
      if (w) {
        clearTimeout(w.timer)
        this.waiters.delete(id)
        w.resolve({banner: this.banner, line})
        return
      }
    }
    if (this.waiters.size === 1) {
      const [onlyId, w] = this.waiters.entries().next().value!
      clearTimeout(w.timer)
      this.waiters.delete(onlyId)
      w.resolve({banner: this.banner, line})
    }
  }

  private failAllWaiters(reason: string) {
    const proc = this.proc
    const banner = this.banner || '{"ready":{}}'
    this.proc = null
    this.sink = null
    this.banner = ''
    for (const [id, w] of this.waiters) {
      clearTimeout(w.timer)
      w.resolve({
        detached: true,
        banner,
        line: Js.obj([Js.kv('id', Js.num(id)), Js.kv('ok', 'false'), Js.kv('error', Js.obj([Js.kv('code', '1'), Js.kv('message', Js.str(reason))]))]),
      })
    }
    this.waiters.clear()
    try {
      proc?.kill()
    } catch {}
  }

  private reset() {
    const proc = this.proc
    const sink = this.sink
    this.proc = null
    this.sink = null
    this.banner = ''
    try {
      void sink?.end()
    } catch {}
    try {
      proc?.kill()
    } catch {}
    for (const [id, w] of this.waiters) {
      clearTimeout(w.timer)
      w.resolve({
        detached: true,
        banner: '{"ready":{}}',
        line: Js.obj([Js.kv('id', Js.num(id)), Js.kv('ok', 'false'), Js.kv('error', Js.obj([Js.kv('code', '1'), Js.kv('message', Js.str('jev session recycled'))]))]),
      })
    }
    this.waiters.clear()
  }
}
