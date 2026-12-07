// Tests for herdr-core global `events.subscribe` push wakeup and OSC 7577
// recovery harmonization (profile restart_env + restarting grace window).

import {expect, test} from 'bun:test'
import * as Hc from '../src/hc.ts'
import * as Js from '../src/js.ts'
import type {J} from '../src/js.ts'
import {classifyCoreEventLine, POLL_EVENTS_MS, POLL_FAST_MS, pollIntervalMs} from '../src/main.ts'

const json = (s: string): J => {
  const r = Js.read(s)
  if (!r.ok) throw new Error(r.msg)
  return r.v
}

test('classifyCoreEventLine wakes on agent/terminal changes and ignores noise', () => {
  expect(classifyCoreEventLine('')).toEqual({wake: false})
  expect(classifyCoreEventLine('not-json')).toEqual({wake: false})
  expect(classifyCoreEventLine('{"jsonrpc":"2.0","method":"heartbeat","params":{"seq":9}}')).toEqual({wake: false})
  expect(classifyCoreEventLine('{"jsonrpc":"2.0","method":"event","params":{"type":"size","terminal":"t1","data":{"cols":80,"rows":24}}}')).toEqual({wake: false})
  expect(classifyCoreEventLine('{"jsonrpc":"2.0","method":"event","params":{"type":"doc","data":{"name":"x"}}}')).toEqual({wake: false})
  expect(classifyCoreEventLine('{"jsonrpc":"2.0","method":"missed","params":{"seq":12}}')).toEqual({wake: true})
  expect(classifyCoreEventLine('{"jsonrpc":"2.0","method":"event","params":{"type":"status","terminal":"t1","data":{"status":{"state":"blocked"}}}}')).toEqual({wake: true})
  expect(classifyCoreEventLine('{"jsonrpc":"2.0","method":"event","params":{"type":"created","terminal":"box/t2","data":{}}}')).toEqual({wake: true})
  expect(classifyCoreEventLine('{"jsonrpc":"2.0","method":"event","params":{"type":"finished","terminal":"t1","data":{"reason":"exited"}}}')).toEqual({wake: true})
  expect(classifyCoreEventLine('{"jsonrpc":"2.0","method":"event","params":{"type":"restarted","terminal":"t4","data":{}}}')).toEqual({
    wake: true,
    restartedTerminal: 't4',
  })
})

test('pollIntervalMs relaxes idle polling only when events are live, unblocked, and core-only', () => {
  expect(pollIntervalMs(true, false, false)).toBe(POLL_EVENTS_MS)
  expect(pollIntervalMs(false, false, false)).toBe(POLL_FAST_MS)
  expect(pollIntervalMs(true, true, false)).toBe(POLL_FAST_MS)
  expect(pollIntervalMs(true, false, true)).toBe(POLL_FAST_MS)
  expect(POLL_EVENTS_MS).toBeGreaterThan(POLL_FAST_MS)
})

test('profileEnv persists local harness profile dirs into herdr-core restart_env without hijacking HOME or remotes', () => {
  expect(Hc.profileEnv('/Users/me', '', 'claude', 'tom')).toEqual([
    ['CLAUDE_CONFIG_DIR', '/Users/me/.reflex/profiles/claude/tom/claude'],
    ['REFLEX_HARNESS_PROFILE', 'claude[tom]'],
  ])
  expect(Hc.profileEnv('/Users/me', '', 'pi', 'work')).toEqual([
    ['PI_CODING_AGENT_DIR', '/Users/me/.reflex/profiles/pi/work/pi'],
    ['REFLEX_HARNESS_PROFILE', 'pi[work]'],
  ])
  expect(Hc.profileEnv('/Users/me', '', 'pi-fabric', 'work')).toEqual([
    ['PI_CODING_AGENT_DIR', '/Users/me/.reflex/profiles/pi-fabric/work/pi-fabric'],
    ['REFLEX_HARNESS_PROFILE', 'pi-fabric[work]'],
  ])
  expect(Hc.profileEnv('/Users/me', '', 'codex', 'alt')).toEqual([
    ['CODEX_HOME', '/Users/me/.reflex/profiles/codex/alt/codex'],
    ['REFLEX_HARNESS_PROFILE', 'codex[alt]'],
  ])
  // HOME-farmed harnesses must not override the interactive shell's HOME in restart_env.
  expect(Hc.profileEnv('/Users/me', '', 'agy', 'tom')).toEqual([])
  // Remote launches must never leak this Mac's local home path.
  expect(Hc.profileEnv('/Users/me', 'workbench', 'claude', 'tom')).toEqual([])
  // Bare / unprofiled launches set nothing extra.
  expect(Hc.profileEnv('/Users/me', '', 'claude', '')).toEqual([])

  const localRun = json(Hc.pRun('/bin/zsh', 'rx1', '', '/w', 'claude', 's1', ['claude'], 'tom', '/Users/me'))
  expect(Js.textOf(Js.path(['env', 'CLAUDE_CONFIG_DIR'], localRun))).toBe('/Users/me/.reflex/profiles/claude/tom/claude')
  expect(Js.textOf(Js.path(['env', 'REFLEX_HARNESS_PROFILE'], localRun))).toBe('claude[tom]')
  expect(Js.textOf(Js.path(['env', 'PI_CLIPBOARD_OSC52'], localRun))).toBe('1')

  // Default profile (bare label, envProfile resolved from defaults) keeps labels clean while preserving restart_env.
  const defRun = json(Hc.pRun('/bin/zsh', 'rx2', '', '/w', 'pi', 's2', ['pi'], '', '/Users/me', 'work'))
  expect(Js.textOf(Js.path(['labels', 'reflex.profile'], defRun))).toBe('')
  expect(Js.textOf(Js.path(['env', 'PI_CODING_AGENT_DIR'], defRun))).toBe('/Users/me/.reflex/profiles/pi/work/pi')

  expect(Hc.defaultProfileFromText('claude tom\npi work\n', 'claude')).toBe('tom')
  expect(Hc.defaultProfileFromText('claude tom\npi work\n', 'pi')).toBe('work')
  expect(Hc.defaultProfileFromText('claude tom\n', 'codex')).toBe('')
})

test('stoppedOf holds recently-restarted kept terminals during OSC 7577 boot grace window', () => {
  // Kept terminal whose shell pid changed after restart and currently shows zsh while OSC 7577 boots.
  const payload = json(
    JSON.stringify({
      terminals: [
        {
          address: 't1',
          name: 'pi7',
          state: 'live',
          keep: true,
          pid: 500,
          argv: ['/bin/zsh', '-l'],
          foreground: {pid: 500, argv: ['/bin/zsh', '-l'], cwd: '/w'},
          labels: {'reflex.kind': 'pi', 'reflex.session': 's-1', 'reflex.shell': '400'},
          status: null,
        },
        {
          address: 't2',
          name: 'lost',
          state: 'finished',
          reason: 'server_stop',
          labels: {'reflex.kind': 'claude', 'reflex.session': 's-2'},
        },
      ],
    }),
  )

  // During the grace window after `restarted`, live t1 is suppressed while finished t2 still appears.
  const during = JSON.parse(Hc.stoppedOf(Js.done(payload), new Set(['t1']))) as {ok: boolean; stopped: Array<{pane: string}>}
  expect(during.ok).toBe(true)
  expect(during.stopped.map((x) => x.pane)).toEqual(['t2'])

  // Once the grace window expires (no OSC 7577 agent came up), t1 appears cleanly as stopped.
  const after = JSON.parse(Hc.stoppedOf(Js.done(payload), new Set())) as {ok: boolean; stopped: Array<{pane: string; why: string}>}
  expect(after.ok).toBe(true)
  expect(after.stopped.map((x) => x.pane)).toEqual(['t1', 't2'])
  expect(after.stopped[0]!.why).toBe('restart')
})
