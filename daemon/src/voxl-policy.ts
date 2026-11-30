// Pure voxl sidecar lifecycle state machine and reverse-proxy access policy.
// Zero IO: every rule and decision here is formally proven in daemon/laws/voxl.ts
// with gdp-wired.

export type VoxlPhase = 'stopped' | 'starting' | 'running' | 'backoff'

export const VOXL_MAX_CRASHES = 4
export const VOXL_IDLE_LIMIT = 5

export type VoxlLifecycleState = {
  phase: VoxlPhase
  viewers: number
  idleTicks: number
  crashes: number
  hasSecret: boolean
  loopbackOnly: boolean
}

export const EMPTY_VOXL_LIFECYCLE: VoxlLifecycleState = {
  phase: 'stopped',
  viewers: 0,
  idleTicks: 0,
  crashes: 0,
  hasSecret: false,
  loopbackOnly: true,
}

export const VOXL_EVENTS = [
  'request_start',
  'healthy',
  'viewer_join',
  'viewer_leave',
  'idle_tick',
  'process_exit',
  'stop',
  'reset_backoff',
] as const

export type VoxlLifecycleEvent = (typeof VOXL_EVENTS)[number]

// Governs one managed on-demand voxl sidecar (local Mac or SSH-tunneled remote Mac).
//
// Core invariants:
// 1. Whenever starting or running, a per-launch secret is present and the
//    sidecar binds strictly to loopback (127.0.0.1).
// 2. Active viewers prevent idle auto-shutdown and keep idleTicks at 0.
// 3. Zero viewers for VOXL_IDLE_LIMIT ticks automatically stops the sidecar
//    and clears its per-launch secret.
// 4. Consecutive unexpected exits (e.g. display sleep or missing TCC permission)
//    cap at VOXL_MAX_CRASHES and enter backoff instead of spin-looping.
// 5. Explicit stop always returns cleanly to stopped with 0 viewers and no secret.
export function stepVoxlLifecycle(s: VoxlLifecycleState, ev: VoxlLifecycleEvent): VoxlLifecycleState {
  switch (ev) {
    case 'request_start': {
      if (s.phase === 'running' || s.phase === 'starting') {
        return {...s, idleTicks: 0}
      }
      if (s.phase === 'backoff') return s
      return {
        phase: 'starting',
        viewers: s.viewers,
        idleTicks: 0,
        crashes: s.crashes,
        hasSecret: true,
        loopbackOnly: true,
      }
    }

    case 'healthy': {
      if (s.phase !== 'starting') return s
      return {
        ...s,
        phase: 'running',
        idleTicks: 0,
        crashes: 0,
        hasSecret: true,
        loopbackOnly: true,
      }
    }

    case 'viewer_join': {
      if (s.phase === 'backoff') return s
      if (s.phase === 'stopped') {
        return {
          phase: 'starting',
          viewers: s.viewers + 1,
          idleTicks: 0,
          crashes: s.crashes,
          hasSecret: true,
          loopbackOnly: true,
        }
      }
      return {
        ...s,
        viewers: s.viewers + 1,
        idleTicks: 0,
      }
    }

    case 'viewer_leave': {
      return {
        ...s,
        viewers: s.viewers > 0 ? s.viewers - 1 : 0,
      }
    }

    case 'idle_tick': {
      if (s.phase !== 'running') return s
      if (s.viewers > 0) return {...s, idleTicks: 0}
      const nextIdle = s.idleTicks + 1
      if (nextIdle >= VOXL_IDLE_LIMIT) {
        return {
          phase: 'stopped',
          viewers: 0,
          idleTicks: 0,
          crashes: 0,
          hasSecret: false,
          loopbackOnly: true,
        }
      }
      return {...s, idleTicks: nextIdle}
    }

    case 'process_exit': {
      if (s.phase === 'stopped' || s.phase === 'backoff') return s
      const nextCrashes = s.crashes + 1
      if (nextCrashes >= VOXL_MAX_CRASHES) {
        return {
          phase: 'backoff',
          viewers: 0,
          idleTicks: 0,
          crashes: VOXL_MAX_CRASHES,
          hasSecret: false,
          loopbackOnly: true,
        }
      }
      return {
        phase: 'stopped',
        viewers: 0,
        idleTicks: 0,
        crashes: nextCrashes,
        hasSecret: false,
        loopbackOnly: true,
      }
    }

    case 'stop': {
      return {
        phase: 'stopped',
        viewers: 0,
        idleTicks: 0,
        crashes: 0,
        hasSecret: false,
        loopbackOnly: true,
      }
    }

    case 'reset_backoff': {
      if (s.phase !== 'backoff') return s
      return {
        phase: 'stopped',
        viewers: 0,
        idleTicks: 0,
        crashes: 0,
        hasSecret: false,
        loopbackOnly: true,
      }
    }
  }
}

export type ProxyDesktopInput = {
  authenticated: boolean
  cookieAuth: boolean
  sameOrigin: boolean
  machineValid: boolean
  hasPerLaunchSecret: boolean
  loopbackUpstream: boolean
}

// Access gate for Reflex's /desktop/<machine>/* HTTP and WebSocket reverse proxy.
// Every request must pass Reflex auth, target a valid machine with a loopback
// upstream and a per-launch VOXL_PASSWORD, and cookie-authenticated requests
// must be same-origin (blocking cross-site WebSocket hijacking / CSRF).
export function canProxyDesktopRequest(i: ProxyDesktopInput): boolean {
  if (!i.authenticated) return false
  if (i.cookieAuth && !i.sameOrigin) return false
  if (!i.machineValid || !i.hasPerLaunchSecret || !i.loopbackUpstream) return false
  return true
}
