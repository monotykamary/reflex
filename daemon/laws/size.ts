// Multi-viewer terminal size ownership (Mac window vs Phone/Web client):
// gdp-wired rules and decisions proving zero passive steals, zero ping-pong
// flicker, monotonic generation fencing, and owner-only terminal query replies.
// Every broken variant models a real-world flicker bug and is refuted by search.

import {all, any, bool, fun, nat, oneOf, rule, when} from 'gdp-wired'
import * as SP from '../src/size-policy.ts'
import type {SizeOwnershipEvent, SizeOwnershipState} from '../src/size-policy.ts'
import type {Entry} from './kit.ts'

const OWNERS = ['none', 'mac', 'phone'] as const
const PTY_SIZES = ['unset', 'mac', 'phone'] as const
const MAC_VIEWS = ['closed', 'own', 'following'] as const
const PHONE_VIEWS = ['closed', 'observing', 'owning', 'following'] as const

type SizeFault =
  | 'none'
  | 'mac_query_steals'
  | 'mac_layout_jitter_steals'
  | 'phone_passive_refit_steals'
  | 'phone_stale_frame_demotes'
  | 'phone_open_steals_from_mac'

const sizeRule = (fault: SizeFault = 'none') =>
  rule('size ownership')
    .inputs({ev: oneOf(...SP.SIZE_EVENTS)})
    .state({
      macOpen: bool.from(false),
      phoneOpen: bool.from(false),
      owner: oneOf(...OWNERS).from('none'),
      ptySize: oneOf(...PTY_SIZES).from('unset'),
      macView: oneOf(...MAC_VIEWS).from('closed'),
      phoneView: oneOf(...PHONE_VIEWS).from('closed'),
      gen: 0,
      resizes: 0,
    })
    .flags(({ev, macOpen, phoneOpen, owner}) => {
      const macTakes =
        ev.is('mac_open')
          .or(macOpen.and(ev.is('mac_user_input').or(ev.is('mac_focus')).or(ev.is('mac_grid_resize'))))
          .or(fault === 'mac_query_steals' ? macOpen.and(ev.is('mac_query_reply')) : any())
          .or(fault === 'mac_layout_jitter_steals' ? macOpen.and(ev.is('mac_layout_jitter')) : any())
      const macCloseHandoff = ev.is('mac_close').and(macOpen).and(phoneOpen)
      const macCloseEmpty = ev.is('mac_close').and(macOpen).and(phoneOpen.not())
      const phoneOpenClaims =
        ev.is('phone_open').and(phoneOpen.not()).and(fault === 'phone_open_steals_from_mac' ? all() : macOpen.not())
      const phoneOpenObserves =
        ev.is('phone_open').and(phoneOpen.not()).and(fault === 'phone_open_steals_from_mac' ? any() : macOpen)
      const phoneCloseHandoff = ev.is('phone_close').and(phoneOpen).and(macOpen)
      const phoneCloseEmpty = ev.is('phone_close').and(phoneOpen).and(macOpen.not())
      const phoneTakes =
        phoneOpen
          .and(
            ev
              .is('phone_take')
              .or(ev.is('phone_user_input'))
              .or(fault === 'phone_passive_refit_steals' ? ev.is('phone_passive_refit') : any()),
          )
      const phoneOwnResize = ev.is('phone_grid_resize').and(phoneOpen).and(owner.is('phone'))
      const phoneStaleDemote = fault === 'phone_stale_frame_demotes' ? phoneOpen.and(owner.is('phone')).and(ev.is('phone_stale_frame')) : any()
      return {
        macTakes,
        macCloseHandoff,
        macCloseEmpty,
        phoneOpenClaims,
        phoneOpenObserves,
        phoneCloseHandoff,
        phoneCloseEmpty,
        phoneTakes,
        phoneOwnResize,
        phoneStaleDemote,
      }
    })
    .step((s) => {
      const nextMacOpen = s.ev.is('mac_open').or(s.ev.is('mac_close').not().and(s.macOpen))
      const nextPhoneOpen = s.ev.is('phone_open').or(s.ev.is('phone_close').not().and(s.phoneOpen))

      const macWins = s.macTakes.or(s.phoneCloseHandoff)
      const phoneWins = s.phoneTakes.or(s.phoneOpenClaims).or(s.macCloseHandoff)
      const clears = s.macCloseEmpty.or(s.phoneCloseEmpty)

      const nextOwner = when(
        macWins,
        'mac',
        when(phoneWins, 'phone', when(clears, 'none', when(s.phoneStaleDemote, 'mac', s.owner))),
      )

      const nextPtySize = when(
        macWins,
        'mac',
        when(phoneWins.or(s.phoneOwnResize), 'phone', when(clears, 'unset', s.ptySize)),
      )

      const nextMacView = when(
        nextMacOpen.not(),
        'closed',
        when(macWins, 'own', when(phoneWins, 'following', s.macView)),
      )

      const nextPhoneView = when(
        nextPhoneOpen.not(),
        'closed',
        when(
          phoneWins,
          'owning',
          when(
            s.phoneOpenObserves,
            'observing',
            when(macWins.or(s.phoneStaleDemote), 'following', s.phoneView),
          ),
        ),
      )

      const ownerChanged =
        macWins
          .and(s.owner.is('mac').not())
          .or(phoneWins.and(s.owner.is('phone').not()))
          .or(clears.and(s.owner.is('none').not()))
          .or(s.phoneStaleDemote.and(s.owner.is('mac').not()))
      const sizeChanged =
        macWins
          .and(s.ptySize.is('mac').not().or(s.ev.is('mac_grid_resize')))
          .or(phoneWins.and(s.ptySize.is('phone').not()))
          .or(s.phoneOwnResize)

      return {
        macOpen: nextMacOpen,
        phoneOpen: nextPhoneOpen,
        owner: nextOwner,
        ptySize: nextPtySize,
        macView: nextMacView,
        phoneView: nextPhoneView,
        gen: when(ownerChanged, s.gen.plus(1), s.gen),
        resizes: when(sizeChanged, s.resizes.plus(1), s.resizes),
      }
    })

export const sizeOwnership = sizeRule()

// State invariants
const ownerMatchesPty = sizeOwnership.law(
  'owner_matches_pty_size: an active owner always matches the PTY size',
  ({owner, ptySize}) =>
    owner.is('mac').implies(ptySize.is('mac'))
      .and(owner.is('phone').implies(ptySize.is('phone')))
      .and(owner.is('none').implies(ptySize.is('unset'))),
)

const ownerMustBeOpen = sizeOwnership.law(
  'owner_must_be_open: a closed viewer never owns the PTY size',
  ({macOpen, phoneOpen, owner}) =>
    owner.is('mac').implies(macOpen).and(owner.is('phone').implies(phoneOpen)),
)

const viewsConsistent = sizeOwnership.law(
  'views_consistent_with_owner: owning viewer shows own/owning and other open viewer follows or observes',
  ({macOpen, phoneOpen, owner, macView, phoneView}) =>
    macOpen.not().implies(macView.is('closed'))
      .and(phoneOpen.not().implies(phoneView.is('closed')))
      .and(owner.is('mac').implies(macView.is('own')))
      .and(owner.is('phone').implies(phoneView.is('owning')))
      .and(macOpen.and(owner.is('phone')).implies(macView.is('following')))
      .and(phoneOpen.and(owner.is('mac')).implies(phoneView.is('observing').or(phoneView.is('following')))),
)

// Step laws (preventing passive steals and bounce-back flicker)
const passiveNeverSteals = sizeOwnership.stepLaw(
  'passive_never_changes_owner: query replies, layout jitter, follow paints, passive refits, and stale frames never change owner, PTY size, views, or resizes',
  (b, a) =>
    a.owner.eq(b.owner)
      .and(a.ptySize.eq(b.ptySize))
      .and(a.macView.eq(b.macView))
      .and(a.phoneView.eq(b.phoneView))
      .and(a.gen.eq(b.gen))
      .and(a.resizes.eq(b.resizes)),
  (b) =>
    b.ev.is('mac_query_reply')
      .or(b.ev.is('mac_layout_jitter'))
      .or(b.ev.is('mac_follow_paint'))
      .or(b.ev.is('phone_passive_refit'))
      .or(b.ev.is('phone_query_reply'))
      .or(b.ev.is('phone_stale_frame')),
)

const phoneOpenRespectsMac = sizeOwnership.stepLaw(
  'phone_open_respects_open_mac: opening on phone while Mac window is open observes without resizing or stealing',
  (b, a) => a.owner.eq(b.owner).and(a.ptySize.eq(b.ptySize)).and(a.resizes.eq(b.resizes)).and(a.phoneView.is('observing')),
  (b) => b.ev.is('phone_open').and(b.phoneOpen.not()).and(b.macOpen),
)

const phoneOpenClaimsUnheld = sizeOwnership.stepLaw(
  'phone_open_claims_when_unheld: opening on phone when no Mac window is open immediately fits to phone',
  (_b, a) => a.owner.is('phone').and(a.ptySize.is('phone')).and(a.phoneView.is('owning')),
  (b) => b.ev.is('phone_open').and(b.phoneOpen.not()).and(b.macOpen.not()),
)

const phoneTakeClean = sizeOwnership.stepLaw(
  'phone_take_transfers_cleanly: Fit to phone transfers ownership to phone, pins Mac to following, and resizes at most once',
  (b, a) =>
    a.owner.is('phone')
      .and(a.ptySize.is('phone'))
      .and(a.phoneView.is('owning'))
      .and(b.macOpen.implies(a.macView.is('following')))
      .and(a.resizes.atMost(b.resizes.plus(1))),
  (b) => b.ev.is('phone_take').and(b.phoneOpen),
)

const macReclaimsClean = sizeOwnership.stepLaw(
  'mac_activity_reclaims_cleanly: real Mac input or focus reclaims ownership and demotes open phone to following',
  (b, a) =>
    a.owner.is('mac')
      .and(a.ptySize.is('mac'))
      .and(a.macView.is('own'))
      .and(b.phoneOpen.implies(a.phoneView.is('following'))),
  (b) => b.macOpen.and(b.ev.is('mac_user_input').or(b.ev.is('mac_focus'))),
)

const phoneResizeOnlyWhenOwning = sizeOwnership.stepLaw(
  'phone_resize_only_when_owning: phone grid resize never steals from Mac when phone does not own',
  (b, a) => a.owner.eq(b.owner).and(a.ptySize.eq(b.ptySize)).and(a.resizes.eq(b.resizes)),
  (b) => b.ev.is('phone_grid_resize').and(b.owner.is('phone').not()),
)

const genMonotonic = sizeOwnership.stepLaw(
  'gen_monotonic: ownership generation never decreases',
  (b, a) => a.gen.atLeast(b.gen),
)

const sizeHeld = () =>
  sizeOwnership.compare(
    {
      init: () => ({...SP.EMPTY_SIZE_OWNERSHIP}),
      step: (_params, st, {ev}) => SP.stepSizeOwnership(st as SizeOwnershipState, ev as SizeOwnershipEvent),
    },
    {trials: 600, depth: 20, bound: 6},
  )

// Pure guard decisions
const queryForwardFun = (sloppy = false) =>
  fun('terminal query forward')
    .inputs({viewer: oneOf('mac', 'phone'), owner: oneOf(...OWNERS), inReplay: bool})
    .returns(({viewer, owner, inReplay}) => ({
      forward: (sloppy ? inReplay.or(inReplay.not()) : inReplay.not()).and(
        viewer.is('mac').and(owner.is('mac')).or(viewer.is('phone').and(owner.is('phone'))),
      ),
    }))

const queryForward = queryForwardFun()
const onlyOwnerReplies = queryForward.law(
  'only_owner_replies_to_queries: passive/following viewers and replaying streams never forward terminal query replies',
  ({viewer, owner, inReplay}) => [
    inReplay.or(viewer.is('mac').and(owner.is('mac').not())).or(viewer.is('phone').and(owner.is('phone').not())),
  ],
  ({forward}) => forward.not(),
)
const queryForwardHeld = () =>
  queryForward.compare(({viewer, owner, inReplay}) => ({
    forward: SP.canForwardTerminalQuery(viewer as 'mac' | 'phone', owner as SP.SizeOwner, inReplay),
  }))

const unpinFun = (sloppy = false) =>
  fun('unpin on frame resize')
    .inputs({pinned: bool, colsChanged: bool, rowsChanged: bool})
    .returns(({pinned, colsChanged, rowsChanged}) => ({
      unpin: pinned.and(sloppy ? colsChanged.or(colsChanged.not()) : colsChanged.or(rowsChanged)),
    }))

const unpin = unpinFun()
const jitterNeverUnpins = unpin.law(
  'subcell_jitter_never_unpins: layout passes that do not change cell cols or rows never unpin a following Mac window',
  ({colsChanged, rowsChanged}) => [colsChanged.not(), rowsChanged.not()],
  ({unpin}) => unpin.not(),
)
const unpinHeld = () =>
  unpin.compare(({pinned, colsChanged, rowsChanged}) => ({
    unpin: SP.shouldUnpinOnFrameResize(pinned, colsChanged, rowsChanged),
  }))

const frameGenFun = (sloppy = false) =>
  fun('accept frame gen')
    .inputs({frameGen: nat, currentGen: nat})
    .returns(({frameGen, currentGen}) => ({
      accept: sloppy ? frameGen.atLeast(0) : frameGen.atLeast(currentGen),
    }))

const frameGen = frameGenFun()
const staleGenRejected = frameGen.law(
  'stale_frame_gen_rejected: frames from an older ownership generation are always discarded',
  ({frameGen, currentGen}) => [frameGen.lt(currentGen)],
  ({accept}) => accept.not(),
)
const frameGenHeld = () =>
  frameGen.compare(({frameGen: fg, currentGen: cg}) => ({
    accept: SP.shouldAcceptFrameGen(fg, cg),
  }))

const ALL_LAWS = [ownerMatchesPty, ownerMustBeOpen, viewsConsistent]
const ALL_STEPS = [
  passiveNeverSteals,
  phoneOpenRespectsMac,
  phoneOpenClaimsUnheld,
  phoneTakeClean,
  macReclaimsClean,
  phoneResizeOnlyWhenOwning,
  genMonotonic,
]

function brokenSize(what: string, fault: SizeFault) {
  const r = sizeRule(fault)
  return {
    what,
    rule: r,
    laws: [
      r.law('owner_matches_pty_size', ({owner, ptySize}) =>
        owner.is('mac').implies(ptySize.is('mac')).and(owner.is('phone').implies(ptySize.is('phone'))).and(owner.is('none').implies(ptySize.is('unset'))),
      ),
      r.law('owner_must_be_open', ({macOpen, phoneOpen, owner}) => owner.is('mac').implies(macOpen).and(owner.is('phone').implies(phoneOpen))),
    ],
    steps: [
      r.stepLaw(
        'passive_never_changes_owner',
        (b, a) => a.owner.eq(b.owner).and(a.ptySize.eq(b.ptySize)).and(a.phoneView.eq(b.phoneView)).and(a.resizes.eq(b.resizes)),
        (b) =>
          b.ev.is('mac_query_reply')
            .or(b.ev.is('mac_layout_jitter'))
            .or(b.ev.is('mac_follow_paint'))
            .or(b.ev.is('phone_passive_refit'))
            .or(b.ev.is('phone_query_reply'))
            .or(b.ev.is('phone_stale_frame')),
      ),
      r.stepLaw(
        'phone_open_respects_open_mac',
        (b, a) => a.owner.eq(b.owner).and(a.ptySize.eq(b.ptySize)).and(a.resizes.eq(b.resizes)).and(a.phoneView.is('observing')),
        (b) => b.ev.is('phone_open').and(b.phoneOpen.not()).and(b.macOpen),
      ),
    ],
  }
}

export const entries: Entry[] = [
  {
    area: 'size ownership',
    rule: sizeOwnership,
    laws: ALL_LAWS,
    steps: ALL_STEPS,
    broken: [
      brokenSize('SwiftTerm query reply treated as Mac input (Mac steals back from phone)', 'mac_query_steals'),
      brokenSize('sub-cell Mac layout jitter unpins and steals back from phone', 'mac_layout_jitter_steals'),
      brokenSize('stale phone sized flag lets passive refit steal back from Mac', 'phone_passive_refit_steals'),
      brokenSize('stale ANSI frame demotes phone back to following (paint heuristic bounce)', 'phone_stale_frame_demotes'),
      brokenSize('opening on phone steals unconditionally from open Mac window', 'phone_open_steals_from_mac'),
    ],
    held: [{against: 'SizePolicy.stepSizeOwnership (rule.compare)', run: sizeHeld}],
  },
  {
    area: 'size ownership',
    decisions: [onlyOwnerReplies],
    broken: [
      {
        what: 'forwarding terminal query replies during initial replay',
        decision: queryForwardFun(true).law(
          'only_owner_replies_to_queries',
          ({viewer, owner, inReplay}) => [inReplay.or(viewer.is('mac').and(owner.is('mac').not())).or(viewer.is('phone').and(owner.is('phone').not()))],
          ({forward}) => forward.not(),
        ),
      },
    ],
    held: [{against: 'SizePolicy.canForwardTerminalQuery (exhaustive)', run: queryForwardHeld, exhaustive: true}],
  },
  {
    area: 'size ownership',
    decisions: [jitterNeverUnpins],
    broken: [
      {
        what: 'unpinning on any setFrameSize call even when grid dims are unchanged',
        decision: unpinFun(true).law('subcell_jitter_never_unpins', ({colsChanged, rowsChanged}) => [colsChanged.not(), rowsChanged.not()], ({unpin}) => unpin.not()),
      },
    ],
    held: [{against: 'SizePolicy.shouldUnpinOnFrameResize (exhaustive)', run: unpinHeld, exhaustive: true}],
  },
  {
    area: 'size ownership',
    decisions: [staleGenRejected],
    broken: [
      {
        what: 'accepting stale frames from older ownership generations',
        decision: frameGenFun(true).law('stale_frame_gen_rejected', ({frameGen, currentGen}) => [frameGen.lt(currentGen)], ({accept}) => accept.not()),
      },
    ],
    held: [{against: 'SizePolicy.shouldAcceptFrameGen (fun.compare)', run: frameGenHeld}],
  },
]
