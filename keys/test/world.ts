// A few machines in temp folders, reached through a fake `hc`; fake harnesses and a fake
// sign-in server whose refresh tokens work once.
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'

const KEYS = resolve(import.meta.dir, '..')
const BIN = process.env.REFLEX_KEYS_TEST_BIN ?? join(KEYS, "target", "debug", "reflex-keys")
const BUN = process.execPath

export type World = ReturnType<typeof world>

export function world(machines: Record<string, 'darwin' | 'linux'>) {
  const root = mkdtempSync(join(tmpdir(), 'reflex-keys-test-'))
  const bin = join(root, 'bin')
  mkdirSync(bin, {recursive: true})
  const sh = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755) }
  for (const t of ['claude', 'codex', 'pi', 'pi-fabric']) sh(t, `exec "${BUN}" "${KEYS}/test/fakes/harness.ts" ${t} "$@"`)
  // herdr-core, as far as reflex-keys uses it
  sh('hc', `
case "$1" in
  machine)
    [ -f "$WORLD/hc-fail" ] && { echo "herdr-core unavailable" >&2; exit 1; }
    printf '{"machines":['; sep=
    for d in "$WORLD"/m/*; do [ -d "$d" ] || continue; n=\${d##*/}; [ "$n" = "$SELF" ] && continue
      st=connected; [ -f "$WORLD/down/$n" ] && st=disconnected
      printf '%s{"name":"%s","state":"%s","temporary":false}' "$sep" "$n" "$st"; sep=,; done
    printf ']}\\n' ;;
  server)
    shift
    case "$1" in
      restart)
        echo restart >> "$WORLD/hc-restarts-$SELF"
        [ -f "$WORLD/hc-restart-fail" ] && { echo "restart refused" >&2; exit 1; }
        mkdir -p "$WORLD/hc-session"
        if [ ! -f "$WORLD/hc-stay-bg" ]; then printf 'Aqua\\n' > "$WORLD/hc-session/$SELF"; fi
        printf '{"restarted":true}\\n' ;;
      *) echo "fake hc server: $*" >&2; exit 2 ;;
    esac ;;
  exec) shift; on=
    while [ $# -gt 0 ]; do case $1 in --on) on=$2; shift 2 ;; -i) shift ;; --timeout) shift 2 ;; --) shift; break ;; *) break ;; esac; done
    if [ -z "$on" ]; then
      if [ "$1" = /bin/launchctl ] && [ "$2" = managername ]; then
        if [ -f "$WORLD/hc-session/$SELF" ]; then cat "$WORLD/hc-session/$SELF"; else printf 'Aqua\\n'; fi
        exit 0
      fi
      on="$SELF"
    fi
    [ -f "$WORLD/down/$on" ] && { echo "$on isn't connected" >&2; exit 255; }
    d="$WORLD/m/$on"; [ -d "$d" ] || { echo "no machine $on" >&2; exit 255; }
    if [ -f "$WORLD/receive-fail/$on" ] && printf '%s\\n' "$@" | grep -qx receive; then
      printf '{"error":"%s"}\\n' "$(cat "$WORLD/receive-fail/$on")"
      exit 1
    fi
    kp=""; sess=""
    [ -f "$WORLD/kc-problem/$on" ] && kp="$(cat "$WORLD/kc-problem/$on")" && sess="Background"
    cd "$d" && exec env HOME="$d" SELF="$on" REFLEX_KEYS_OS="$(cat "$d/.os")" \${kp:+REFLEX_KEYS_KEYCHAIN_PROBLEM="$kp"} \${sess:+REFLEX_KEYS_SESSION="$sess"} "$@" ;;
  *) echo "fake hc: $*" >&2; exit 2 ;;
esac`)
  for (const [name, os] of Object.entries(machines)) {
    const d = join(root, 'm', name)
    mkdirSync(join(d, '.local', 'bin'), {recursive: true})
    mkdirSync(join(d, '.reflex'), {recursive: true})
    writeFileSync(join(d, '.os'), os)
    writeFileSync(join(d, '.reflex', 'id'), `${name}-id\n`)
    writeFileSync(join(d, '.local', 'bin', 'reflex-keys'), `#!/bin/sh\nexec "${BIN}" "$@"\n`)
    chmodSync(join(d, '.local', 'bin', 'reflex-keys'), 0o755)
  }
  const env = (name: string): Record<string, string> => ({
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: join(root, 'm', name), SELF: name, WORLD: root, USER: 'tester',
    REFLEX_KEYS_OS: machines[name], REFLEX_KEYS_STORE: 'file', TMPDIR: tmpdir(), FAKE_LOG: join(root, 'fake.log'),
  })
  const transcript: string[] = []
  return {
    root,
    home: (name: string) => join(root, 'm', name),
    path: (name: string, ...rel: string[]) => join(root, 'm', name, ...rel),
    env,
    run(name: string, args: string[], input?: string, extra: Record<string, string> = {}) {
      const r = Bun.spawnSync([BIN, ...args], {cwd: join(root, 'm', name), env: {...env(name), ...extra}, stdin: input === undefined ? 'ignore' : Buffer.from(input), stdout: 'pipe', stderr: 'pipe'})
      const out = r.stdout.toString(), err = r.stderr.toString()
      transcript.push(out, err)
      return {code: r.exitCode, out, err}
    },
    down: (name: string) => { mkdirSync(join(root, 'down'), {recursive: true}); writeFileSync(join(root, 'down', name), '') },
    up: (name: string) => rmSync(join(root, 'down', name), {force: true}),
    remove: (name: string) => { rmSync(join(root, 'm', name), {recursive: true, force: true}); rmSync(join(root, 'down', name), {force: true}) },
    recreate: (name: string, os: 'darwin' | 'linux', newId: string) => {
      const d = join(root, 'm', name)
      rmSync(d, {recursive: true, force: true}); rmSync(join(root, 'down', name), {force: true})
      mkdirSync(join(d, '.local', 'bin'), {recursive: true}); mkdirSync(join(d, '.reflex'), {recursive: true})
      writeFileSync(join(d, '.os'), os); writeFileSync(join(d, '.reflex', 'id'), `${newId}\n`)
      writeFileSync(join(d, '.local', 'bin', 'reflex-keys'), `#!/bin/sh\nexec "${BIN}" "$@"\n`)
      chmodSync(join(d, '.local', 'bin', 'reflex-keys'), 0o755)
    },
    rename: (from: string, to: string) => { renameSync(join(root, 'm', from), join(root, 'm', to)) },
    failHc: (on: boolean) => { if (on) writeFileSync(join(root, 'hc-fail'), ''); else rmSync(join(root, 'hc-fail'), {force: true}) },
    setKeychainProblem: (name: string, problem: string | null) => {
      const f = join(root, 'kc-problem', name)
      if (problem) { mkdirSync(join(root, 'kc-problem'), {recursive: true}); writeFileSync(f, problem) }
      else rmSync(f, {force: true})
    },
    setReceiveError: (name: string, err: string | null) => {
      const f = join(root, 'receive-fail', name)
      if (err) { mkdirSync(join(root, 'receive-fail'), {recursive: true}); writeFileSync(f, err) }
      else rmSync(f, {force: true})
    },
    setLocalCoreSession: (name: string, session: string | null) => {
      const f = join(root, 'hc-session', name)
      if (session) { mkdirSync(join(root, 'hc-session'), {recursive: true}); writeFileSync(f, session + '\n') }
      else rmSync(f, {force: true})
    },
    failCoreRestart: (on: boolean) => { if (on) writeFileSync(join(root, 'hc-restart-fail'), ''); else rmSync(join(root, 'hc-restart-fail'), {force: true}) },
    stayBgAfterRestart: (on: boolean) => { if (on) writeFileSync(join(root, 'hc-stay-bg'), ''); else rmSync(join(root, 'hc-stay-bg'), {force: true}) },
    restarts: (name: string) => { try { return readFileSync(join(root, `hc-restarts-${name}`), 'utf8').trim().split('\n').filter(Boolean).length } catch { return 0 } },
    transcript: () => transcript.join('\n'),
    log: () => { try { return readFileSync(join(root, 'fake.log'), 'utf8') } catch { return '' } },
    done: () => rmSync(root, {recursive: true, force: true}),
  }
}

export const readJ = (f: string) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return null } }
export const writeJ = (f: string, v: unknown) => { mkdirSync(join(f, '..'), {recursive: true}); writeFileSync(f, JSON.stringify(v)) }
