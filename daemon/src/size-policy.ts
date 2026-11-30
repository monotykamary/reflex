// Pure multi-viewer terminal size ownership state machine and guard decisions.
// Zero IO: every rule and decision here is formally proven in daemon/laws/size.ts
// with gdp-wired (including refuted broken variants for each real-world flicker bug).

export type SizeOwner = 'none' | 'mac' | 'phone'
export type PtySize = 'unset' | 'mac' | 'phone'
export type MacViewState = 'closed' | 'own' | 'following'
export type PhoneViewState = 'closed' | 'observing' | 'owning' | 'following'

export type SizeOwnershipState = {
  macOpen: boolean
  phoneOpen: boolean
  owner: SizeOwner
  ptySize: PtySize
  macView: MacViewState
  phoneView: PhoneViewState
  gen: number
  resizes: number
}

export const EMPTY_SIZE_OWNERSHIP: SizeOwnershipState = {
  macOpen: false,
  phoneOpen: false,
  owner: 'none',
  ptySize: 'unset',
  macView: 'closed',
  phoneView: 'closed',
  gen: 0,
  resizes: 0,
}

export const SIZE_EVENTS = [
  'mac_open',
  'mac_close',
  'mac_user_input',
  'mac_grid_resize',
  'mac_focus',
  'mac_query_reply',
  'mac_layout_jitter',
  'mac_follow_paint',
  'phone_open',
  'phone_close',
  'phone_take',
  'phone_user_input',
  'phone_grid_resize',
  'phone_passive_refit',
  'phone_query_reply',
  'phone_stale_frame',
] as const

export type SizeOwnershipEvent = (typeof SIZE_EVENTS)[number]

export function isPassiveSizeEvent(ev: SizeOwnershipEvent): boolean {
  return (
    ev === 'mac_query_reply' ||
    ev === 'mac_layout_jitter' ||
    ev === 'mac_follow_paint' ||
    ev === 'phone_passive_refit' ||
    ev === 'phone_query_reply' ||
    ev === 'phone_stale_frame'
  )
}

// Single authoritative transition function for one terminal shared between a
// Mac window and a phone/web client.
//
// Core invariants:
// 1. Passive events (terminal query replies during feed/replay, sub-cell layout
//    jitter, follow repaints, passive phone refits, stale frames) NEVER change
//    owner, ptySize, view mode, gen, or resizes.
// 2. Opening on the phone while a Mac window holds the terminal enters passive
//    observing mode without resizing the Mac window.
// 3. Explicit user activity on either side transfers ownership once with zero
//    bounce-back.
// 4. Closing the owning viewer cleanly hands ownership to the other open viewer.
export function stepSizeOwnership(s: SizeOwnershipState, ev: SizeOwnershipEvent): SizeOwnershipState {
  switch (ev) {
    // Passive events: never mutate ownership, PTY size, views, or resize count.
    case 'mac_query_reply':
    case 'mac_layout_jitter':
    case 'mac_follow_paint':
    case 'phone_passive_refit':
    case 'phone_query_reply':
    case 'phone_stale_frame':
      return s

    case 'mac_open': {
      const changedOwner = s.owner !== 'mac'
      const changedSize = s.ptySize !== 'mac'
      return {
        macOpen: true,
        phoneOpen: s.phoneOpen,
        owner: 'mac',
        ptySize: 'mac',
        macView: 'own',
        phoneView: s.phoneOpen ? 'following' : 'closed',
        gen: changedOwner ? s.gen + 1 : s.gen,
        resizes: changedSize ? s.resizes + 1 : s.resizes,
      }
    }

    case 'mac_close': {
      if (!s.macOpen) return s
      if (s.phoneOpen) {
        const handoff = s.owner !== 'phone'
        const changedSize = s.ptySize !== 'phone'
        return {
          macOpen: false,
          phoneOpen: true,
          owner: 'phone',
          ptySize: 'phone',
          macView: 'closed',
          phoneView: 'owning',
          gen: handoff ? s.gen + 1 : s.gen,
          resizes: changedSize ? s.resizes + 1 : s.resizes,
        }
      }
      return {
        macOpen: false,
        phoneOpen: false,
        owner: 'none',
        ptySize: 'unset',
        macView: 'closed',
        phoneView: 'closed',
        gen: s.owner !== 'none' ? s.gen + 1 : s.gen,
        resizes: s.resizes,
      }
    }

    case 'mac_user_input':
    case 'mac_focus': {
      if (!s.macOpen) return s
      const changedOwner = s.owner !== 'mac'
      const changedSize = s.ptySize !== 'mac'
      return {
        ...s,
        owner: 'mac',
        ptySize: 'mac',
        macView: 'own',
        phoneView: s.phoneOpen ? 'following' : 'closed',
        gen: changedOwner ? s.gen + 1 : s.gen,
        resizes: changedSize ? s.resizes + 1 : s.resizes,
      }
    }

    case 'mac_grid_resize': {
      if (!s.macOpen) return s
      const changedOwner = s.owner !== 'mac'
      return {
        ...s,
        owner: 'mac',
        ptySize: 'mac',
        macView: 'own',
        phoneView: s.phoneOpen ? 'following' : 'closed',
        gen: changedOwner ? s.gen + 1 : s.gen,
        resizes: s.resizes + 1,
      }
    }

    case 'phone_open': {
      if (s.phoneOpen) return s
      if (s.macOpen) {
        // Respect the open Mac window: attach read-only without resizing.
        return {
          ...s,
          phoneOpen: true,
          phoneView: 'observing',
        }
      }
      const changedOwner = s.owner !== 'phone'
      const changedSize = s.ptySize !== 'phone'
      return {
        macOpen: false,
        phoneOpen: true,
        owner: 'phone',
        ptySize: 'phone',
        macView: 'closed',
        phoneView: 'owning',
        gen: changedOwner ? s.gen + 1 : s.gen,
        resizes: changedSize ? s.resizes + 1 : s.resizes,
      }
    }

    case 'phone_close': {
      if (!s.phoneOpen) return s
      if (s.macOpen) {
        const handoff = s.owner !== 'mac'
        const changedSize = s.ptySize !== 'mac'
        return {
          macOpen: true,
          phoneOpen: false,
          owner: 'mac',
          ptySize: 'mac',
          macView: 'own',
          phoneView: 'closed',
          gen: handoff ? s.gen + 1 : s.gen,
          resizes: changedSize ? s.resizes + 1 : s.resizes,
        }
      }
      return {
        macOpen: false,
        phoneOpen: false,
        owner: 'none',
        ptySize: 'unset',
        macView: 'closed',
        phoneView: 'closed',
        gen: s.owner !== 'none' ? s.gen + 1 : s.gen,
        resizes: s.resizes,
      }
    }

    case 'phone_take':
    case 'phone_user_input': {
      if (!s.phoneOpen) return s
      const changedOwner = s.owner !== 'phone'
      const changedSize = s.ptySize !== 'phone'
      return {
        ...s,
        owner: 'phone',
        ptySize: 'phone',
        macView: s.macOpen ? 'following' : 'closed',
        phoneView: 'owning',
        gen: changedOwner ? s.gen + 1 : s.gen,
        resizes: changedSize ? s.resizes + 1 : s.resizes,
      }
    }

    case 'phone_grid_resize': {
      if (!s.phoneOpen || s.owner !== 'phone') return s
      return {
        ...s,
        ptySize: 'phone',
        resizes: s.resizes + 1,
      }
    }
  }
}

// Only the active owner, outside initial/repaint replay, may forward terminal
// emulator query replies (DA/DSR/OSC/DECRQM) back to the live PTY.
export function canForwardTerminalQuery(viewer: 'mac' | 'phone', owner: SizeOwner, inReplay: boolean): boolean {
  return !inReplay && viewer === owner
}

// A pinned view unpins on frame layout only when its natural cell grid actually
// changes (never on sub-cell float rounding or SwiftUI overlay layout passes).
export function shouldUnpinOnFrameResize(pinned: boolean, naturalColsChanged: boolean, naturalRowsChanged: boolean): boolean {
  return pinned && (naturalColsChanged || naturalRowsChanged)
}

// Only accept a remote size/paint transition whose generation is at least our
// current ownership epoch; stale frames from before a takeover are discarded.
export function shouldAcceptFrameGen(frameGen: number, currentGen: number): boolean {
  return frameGen >= currentGen
}
