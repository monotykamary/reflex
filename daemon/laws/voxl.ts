// Voxl on-demand sidecar lifecycle & authenticated reverse-proxy access laws:
// proves loopback+secret isolation, idle auto-shutdown, bounded crash backoff,
// and strict authentication + same-origin CSRF/CSWSH enforcement.

import {all, any, bool, fun, oneOf, rule, when} from 'gdp-wired'
import * as VP from '../src/voxl-policy.ts'
import type {VoxlLifecycleEvent, VoxlLifecycleState} from '../src/voxl-policy.ts'
import type {Entry} from './kit.ts'

const PHASES = ['stopped', 'starting', 'running', 'backoff'] as const

type LifecycleFault = 'none' | 'no_secret_on_start' | 'idle_stops_active_viewer' | 'unbounded_crashes' | 'never_idle_stops'

const voxlRule = (fault: LifecycleFault = 'none') =>
  rule('voxl lifecycle')
    .inputs({ev: oneOf(...VP.VOXL_EVENTS)})
    .state({
      phase: oneOf(...PHASES).from('stopped'),
      viewers: 0,
      idleTicks: 0,
      crashes: 0,
      hasSecret: bool.from(false),
      loopbackOnly: bool.from(true),
    })
    .flags(({ev, phase, viewers, idleTicks, crashes}) => {
      const doStart = ev.is('request_start').and(phase.is('stopped'))
      const doJoinStart = ev.is('viewer_join').and(phase.is('stopped'))
      const doHealthy = ev.is('healthy').and(phase.is('starting'))
      const doJoinActive = ev.is('viewer_join').and(phase.is('starting').or(phase.is('running')))
      const doLeave = ev.is('viewer_leave')
      const idleRunning = ev.is('idle_tick').and(phase.is('running'))
      const idleZero = fault === 'idle_stops_active_viewer' ? idleRunning : idleRunning.and(viewers.eq(0))
      const idleStops =
        fault === 'never_idle_stops' ? any() : idleZero.and(idleTicks.plus(1).atLeast(VP.VOXL_IDLE_LIMIT))
      const idleAdvances = idleZero.and(idleStops.not())
      const idleReset = idleRunning.and(viewers.gt(0)).and(fault === 'idle_stops_active_viewer' ? any() : all())
      const doExit = ev.is('process_exit').and(phase.is('starting').or(phase.is('running')))
      const exitBackoff = fault === 'unbounded_crashes' ? any() : doExit.and(crashes.plus(1).atLeast(VP.VOXL_MAX_CRASHES))
      const exitStop = doExit.and(exitBackoff.not())
      const doStop = ev.is('stop')
      const doReset = ev.is('reset_backoff').and(phase.is('backoff'))
      return {
        doStart,
        doJoinStart,
        doHealthy,
        doJoinActive,
        doLeave,
        idleStops,
        idleAdvances,
        idleReset,
        exitBackoff,
        exitStop,
        doStop,
        doReset,
      }
    })
    .step((s) => {
      const startNow = s.doStart.or(s.doJoinStart)
      const stopNow = s.doStop.or(s.idleStops).or(s.doReset)
      const nextPhase = when(
        stopNow,
        'stopped',
        when(
          s.exitBackoff,
          'backoff',
          when(s.exitStop, 'stopped', when(startNow, 'starting', when(s.doHealthy, 'running', s.phase))),
        ),
      )
      const nextViewers = when(
        stopNow.or(s.exitBackoff).or(s.exitStop),
        0,
        when(s.doJoinStart.or(s.doJoinActive), s.viewers.plus(1), when(s.doLeave, when(s.viewers.gt(0), s.viewers.minus(1), 0), s.viewers)),
      )
      const nextIdle = when(
        s.idleAdvances,
        s.idleTicks.plus(1),
        when(
          stopNow.or(s.exitBackoff).or(s.exitStop).or(startNow).or(s.doHealthy).or(s.doJoinActive).or(s.idleReset).or(s.ev.is('request_start')),
          0,
          s.idleTicks,
        ),
      )
      const nextCrashes = when(
        s.doHealthy.or(stopNow),
        0,
        when(s.exitBackoff, VP.VOXL_MAX_CRASHES, when(s.exitStop, s.crashes.plus(1), s.crashes)),
      )
      const nextSecret = stopNow
        .or(s.exitBackoff)
        .or(s.exitStop)
        .not()
        .and(
          (fault === 'no_secret_on_start' ? any() : startNow)
            .or(s.doHealthy)
            .or(startNow.not().and(s.hasSecret)),
        )
      return {
        phase: nextPhase,
        viewers: nextViewers,
        idleTicks: nextIdle,
        crashes: nextCrashes,
        hasSecret: nextSecret,
        loopbackOnly: all(),
      }
    })

export const voxlLifecycle = voxlRule()

const activeAlwaysSecured = voxlLifecycle.law(
  'active_sidecar_always_secured: every starting or running voxl sidecar has a per-launch secret and loopback-only bind',
  ({phase, hasSecret, loopbackOnly}) => phase.is('starting').or(phase.is('running')).implies(hasSecret.and(loopbackOnly)),
)

const stoppedClearsSecret = voxlLifecycle.law(
  'stopped_clears_secret: stopped or backed-off sidecars hold no live secret and zero viewers',
  ({phase, hasSecret, viewers}) => phase.is('stopped').or(phase.is('backoff')).implies(hasSecret.not().and(viewers.eq(0))),
)

const crashesBounded = voxlLifecycle.law(
  'crashes_bounded: consecutive unexpected exits never exceed VOXL_MAX_CRASHES',
  ({crashes}) => crashes.atMost(VP.VOXL_MAX_CRASHES),
)

const activeViewerNeverIdleStops = voxlLifecycle.stepLaw(
  'active_viewer_never_idle_stops: idle ticks never stop a running voxl sidecar while viewers are connected',
  (_b, a) => a.phase.is('running').and(a.idleTicks.eq(0)),
  (b) => b.ev.is('idle_tick').and(b.phase.is('running')).and(b.viewers.gt(0)),
)

const idleLimitStops = voxlLifecycle.stepLaw(
  'idle_limit_auto_stops: reaching VOXL_IDLE_LIMIT with zero viewers automatically stops voxl and clears its secret',
  (_b, a) => a.phase.is('stopped').and(a.hasSecret.not()).and(a.viewers.eq(0)),
  (b) => b.ev.is('idle_tick').and(b.phase.is('running')).and(b.viewers.eq(0)).and(b.idleTicks.plus(1).atLeast(VP.VOXL_IDLE_LIMIT)),
)

const explicitStopClears = voxlLifecycle.stepLaw(
  'explicit_stop_always_stops: explicit stop always halts voxl and wipes its secret',
  (_b, a) => a.phase.is('stopped').and(a.hasSecret.not()).and(a.viewers.eq(0)),
  (b) => b.ev.is('stop'),
)

const voxlHeld = () =>
  voxlLifecycle.compare(
    {
      init: () => ({...VP.EMPTY_VOXL_LIFECYCLE}),
      step: (_params, st, {ev}) => VP.stepVoxlLifecycle(st as VoxlLifecycleState, ev as VoxlLifecycleEvent),
    },
    {trials: 600, depth: 20, bound: 6},
  )

// Reverse-proxy access decision
type ProxyFault = 'none' | 'allow_unauth' | 'allow_cross_origin_cookie' | 'allow_no_secret' | 'allow_non_loopback'

const proxyFun = (fault: ProxyFault = 'none') =>
  fun('desktop proxy access')
    .inputs({
      authenticated: bool,
      cookieAuth: bool,
      sameOrigin: bool,
      machineValid: bool,
      hasPerLaunchSecret: bool,
      loopbackUpstream: bool,
    })
    .returns((i) => {
      const authOk = fault === 'allow_unauth' ? i.authenticated.or(i.authenticated.not()) : i.authenticated
      const originOk = fault === 'allow_cross_origin_cookie' ? i.sameOrigin.or(i.sameOrigin.not()) : i.cookieAuth.implies(i.sameOrigin)
      const secretOk = fault === 'allow_no_secret' ? i.hasPerLaunchSecret.or(i.hasPerLaunchSecret.not()) : i.hasPerLaunchSecret
      const loopbackOk = fault === 'allow_non_loopback' ? i.loopbackUpstream.or(i.loopbackUpstream.not()) : i.loopbackUpstream
      return {
        allow: authOk.and(originOk).and(i.machineValid).and(secretOk).and(loopbackOk),
      }
    })

const proxy = proxyFun()
const unauthDenied = proxy.law('unauth_desktop_denied: unauthenticated requests are never proxied to voxl', ({authenticated}) => [authenticated.not()], ({allow}) => allow.not())
const crossOriginCookieDenied = proxy.law(
  'cross_origin_cookie_denied: cross-origin cookie-authenticated requests are refused (blocks CSWSH/CSRF)',
  ({cookieAuth, sameOrigin}) => [cookieAuth, sameOrigin.not()],
  ({allow}) => allow.not(),
)
const secretRequired = proxy.law(
  'per_launch_secret_required: proxy never forwards to a voxl sidecar without a per-launch VOXL_PASSWORD',
  ({hasPerLaunchSecret}) => [hasPerLaunchSecret.not()],
  ({allow}) => allow.not(),
)
const loopbackRequired = proxy.law(
  'loopback_upstream_required: proxy only forwards to 127.0.0.1 upstreams',
  ({loopbackUpstream}) => [loopbackUpstream.not()],
  ({allow}) => allow.not(),
)
const proxyHeld = () =>
  proxy.compare((i) => ({
    allow: VP.canProxyDesktopRequest(i),
  }))

export const entries: Entry[] = [
  {
    area: 'voxl sidecar',
    rule: voxlLifecycle,
    laws: [activeAlwaysSecured, stoppedClearsSecret, crashesBounded],
    steps: [activeViewerNeverIdleStops, idleLimitStops, explicitStopClears],
    broken: [
      {
        what: 'starting voxl without a per-launch VOXL_PASSWORD',
        rule: voxlRule('no_secret_on_start'),
        laws: [voxlRule('no_secret_on_start').law('active_sidecar_always_secured', ({phase, hasSecret, loopbackOnly}) => phase.is('starting').or(phase.is('running')).implies(hasSecret.and(loopbackOnly)))],
      },
      {
        what: 'idle timer stopping voxl while viewers are actively streaming',
        rule: voxlRule('idle_stops_active_viewer'),
        laws: [voxlRule('idle_stops_active_viewer').law('crashes_bounded', ({crashes}) => crashes.atMost(VP.VOXL_MAX_CRASHES))],
        steps: [
          voxlRule('idle_stops_active_viewer').stepLaw(
            'active_viewer_never_idle_stops',
            (_b, a) => a.phase.is('running').and(a.idleTicks.eq(0)),
            (b) => b.ev.is('idle_tick').and(b.phase.is('running')).and(b.viewers.gt(0)),
          ),
        ],
      },
      {
        what: 'unbounded crash-restart loop on display sleep / TCC failure',
        rule: voxlRule('unbounded_crashes'),
        laws: [voxlRule('unbounded_crashes').law('crashes_bounded', ({crashes}) => crashes.atMost(VP.VOXL_MAX_CRASHES))],
      },
      {
        what: 'never auto-stopping an idle voxl sidecar with zero viewers',
        rule: voxlRule('never_idle_stops'),
        laws: [voxlRule('never_idle_stops').law('crashes_bounded', ({crashes}) => crashes.atMost(VP.VOXL_MAX_CRASHES))],
        steps: [
          voxlRule('never_idle_stops').stepLaw(
            'idle_limit_auto_stops',
            (_b, a) => a.phase.is('stopped').and(a.hasSecret.not()).and(a.viewers.eq(0)),
            (b) => b.ev.is('idle_tick').and(b.phase.is('running')).and(b.viewers.eq(0)).and(b.idleTicks.plus(1).atLeast(VP.VOXL_IDLE_LIMIT)),
          ),
        ],
      },
    ],
    held: [{against: 'VoxlPolicy.stepVoxlLifecycle (rule.compare)', run: voxlHeld}],
  },
  {
    area: 'voxl sidecar',
    decisions: [unauthDenied, crossOriginCookieDenied, secretRequired, loopbackRequired],
    broken: [
      {what: 'proxying unauthenticated requests to voxl', decision: proxyFun('allow_unauth').law('unauth_desktop_denied', ({authenticated}) => [authenticated.not()], ({allow}) => allow.not())},
      {what: 'allowing cross-origin cookie-auth WebSocket/HTTP requests', decision: proxyFun('allow_cross_origin_cookie').law('cross_origin_cookie_denied', ({cookieAuth, sameOrigin}) => [cookieAuth, sameOrigin.not()], ({allow}) => allow.not())},
      {what: 'proxying without a per-launch VOXL_PASSWORD', decision: proxyFun('allow_no_secret').law('per_launch_secret_required', ({hasPerLaunchSecret}) => [hasPerLaunchSecret.not()], ({allow}) => allow.not())},
      {what: 'proxying to a non-loopback upstream', decision: proxyFun('allow_non_loopback').law('loopback_upstream_required', ({loopbackUpstream}) => [loopbackUpstream.not()], ({allow}) => allow.not())},
    ],
    held: [{against: 'VoxlPolicy.canProxyDesktopRequest (exhaustive)', run: proxyHeld, exhaustive: true}],
  },
]
