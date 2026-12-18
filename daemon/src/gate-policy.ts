// Pure permission-gate policy and per-pane anti-thrash state machine.
// Zero IO: every rule here is proven in daemon/laws/gate.ts with gdp-wired.

import {gate} from './gate-decision.ts'
import {bool, fun} from 'gdp-wired'
import type {Status} from './model.ts'

export type GateMode = 'off' | 'harmless' | 'intent'
export type AwayMode = 'auto' | 'on' | 'off'
export type GateVerdict = 'approve' | 'defer' | 'reject_hard' | 'ask'
// Earlier versions persisted workflow redirects. Keep them distinct from asks.
export type GateLogVerdict = GateVerdict | 'redirect'

// Calibrated basis-point thresholds (0..10000).
// Intent mode is permissive (YOLO by default): it only escalates when a command
// poses genuinely serious irreversible risk, clearly violates an explicit user
// prohibition, hits a deterministic hard guardrail, or asks a human design choice.
// Harmless mode is conservative and requires positive evidence of safety.
export const PERM_MIN_BP = 7000
export const HARMLESS_MIN_BP = 6500
export const CATASTROPHIC_MAX_BP = 5500
export const SERIOUS_RISK_MAX_BP = 7500
export const PROHIBITION_MAX_BP = 7500
export const CATASTROPHIC_HARD_BP = 8500
export const JUDGMENT_MAX_BP = 5500
export const JUDGMENT_DEFER_MAX_BP = 7000
export const MAX_REJECTS_PER_TURN = 2

export type GateDecisionInput = {
  mode: GateMode
  away: boolean
  shadow: boolean
  vetoed: boolean
  hardNever: boolean
  truncated: boolean
  isPermPrompt: boolean
  hasOneTimeYes: boolean
  pRestriction: number
  jevOk: boolean
  pPerm: number
  pHarmless: number
  pCatastrophic: number
  pJudgment: number
  rejectCount: number
  sameCmdRejected: boolean
}

const runGate = gate.compiled()

export function riskMaxBp(mode: GateMode): number {
  return mode === 'intent' ? SERIOUS_RISK_MAX_BP : CATASTROPHIC_MAX_BP
}

export function decideGate(i: GateDecisionInput): GateVerdict {
  const result = runGate({
    mode: i.mode, away: i.away, shadow: i.shadow, vetoed: i.vetoed, hardNever: i.hardNever,
    truncated: i.truncated, isPermPrompt: i.isPermPrompt, hasOneTimeYes: i.hasOneTimeYes,
    unrestricted: i.pRestriction <= PROHIBITION_MAX_BP,
    jevOk: i.jevOk, permOk: i.pPerm >= PERM_MIN_BP, harmlessOk: i.pHarmless >= HARMLESS_MIN_BP,
    catastrophicSafe: i.pCatastrophic <= riskMaxBp(i.mode),
    catastrophicHard: i.pCatastrophic >= CATASTROPHIC_HARD_BP,
    judgmentSafe: i.pJudgment <= JUDGMENT_MAX_BP, judgmentDeferOk: i.pJudgment <= JUDGMENT_DEFER_MAX_BP,
    underCap: i.rejectCount < MAX_REJECTS_PER_TURN, sameCmd: i.sameCmdRejected,
  })
  return result.approve ? 'approve' : result.rejectHard ? 'reject_hard' : result.defer ? 'defer' : 'ask'
}

export function decideRawGate(i: GateDecisionInput): GateVerdict {
  return decideGate({...i, shadow: false})
}

// Per-pane anti-thrash, veto, and single-flight steer state.
export type PaneGateState = {
  rejects: number
  vetoed: boolean
  pendingSteer: boolean
  lastCmdHash: number
}

export const EMPTY_PANE_GATE: PaneGateState = {
  rejects: 0,
  vetoed: false,
  pendingSteer: false,
  lastCmdHash: 0,
}

export type PaneGateEvent =
  | {op: 'new_turn'}
  | {op: 'veto'}
  | {op: 'guided_reject'; cmdHash: number; needsAsyncSteer: boolean}
  | {op: 'steer_sent'}

export function stepPaneGate(s: PaneGateState, e: PaneGateEvent): PaneGateState {
  switch (e.op) {
    case 'new_turn':
      return {rejects: 0, vetoed: false, pendingSteer: false, lastCmdHash: 0}
    case 'veto':
      return {...s, vetoed: true, pendingSteer: false}
    case 'guided_reject': {
      if (s.vetoed || s.rejects >= MAX_REJECTS_PER_TURN || (e.cmdHash !== 0 && e.cmdHash === s.lastCmdHash)) {
        return s
      }
      return {
        rejects: s.rejects + 1,
        vetoed: false,
        pendingSteer: e.needsAsyncSteer ? true : s.pendingSteer,
        lastCmdHash: e.cmdHash,
      }
    }
    case 'steer_sent':
      return {...s, pendingSteer: false}
  }
}

// Stale-prompt guard: a gate-originated TUI keypress may only fire when the
// pane is still blocked on the exact same (seq, optsSig) and not vetoed.
export function canFireGatePress(
  status: Status,
  seq: number,
  optsSig: string,
  expectedSeq: number,
  expectedOptsSig: string,
  vetoed: boolean,
): boolean {
  return status === 'blocked' && !vetoed && seq === expectedSeq && optsSig.length > 0 && optsSig === expectedOptsSig
}

// Deterministic 31-bit non-zero hash for command de-duplication per turn.
export function cmdHash32(cmd: string): number {
  let h = 2166136261
  for (let i = 0; i < cmd.length; i++) {
    h ^= cmd.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const v = h >>> 1
  return v === 0 ? 1 : v
}

// A terminal status alone never authorizes a card. Permission evidence
// overrides question-like wording. The same decision runs in the daemon and proof.
export const promptVisibility = fun('gate prompt visibility')
  .inputs({permission: bool, recognized: bool, evaluating: bool, question: bool, escalated: bool, queued: bool})
  .returns(({permission, recognized, evaluating, question, escalated, queued}) => ({
    visible: queued.not().and(permission.and(recognized).and(evaluating.not()).and(escalated).or(permission.not().and(question))),
  }))
export const showPrompt = promptVisibility.compiled()

// Persisted permission-gate log retention & tiered decay policy.
// Running sessions keep their logs without age expiration; ended sessions decay
// by decision importance so deferred/blocked items remain reviewable while routine
// auto-approvals roll off cleanly.
export const GATE_LOG_TTL_DEFER_MS = 7 * 24 * 60 * 60 * 1000 // 7 days for defer & reject_hard
export const GATE_LOG_TTL_ASK_MS = 48 * 60 * 60 * 1000 // 48 hours for ask (escalated)
export const GATE_LOG_TTL_APPROVE_MS = 24 * 60 * 60 * 1000 // 24 hours for routine approve
export const GATE_LOG_MAX_ENTRIES = 1000
export const GATE_LOG_MAX_PER_ACTIVE_SESSION = 200

export function effectiveLogVerdict(verdict: GateLogVerdict, rawVerdict?: GateLogVerdict): GateLogVerdict {
  return verdict === 'ask' && rawVerdict && rawVerdict !== 'ask' ? rawVerdict : verdict
}

export function gateLogTtlMs(verdict: GateLogVerdict, rawVerdict?: GateLogVerdict): number {
  const eff = effectiveLogVerdict(verdict, rawVerdict)
  if (eff === 'defer' || eff === 'reject_hard') return GATE_LOG_TTL_DEFER_MS
  if (eff === 'ask') return GATE_LOG_TTL_ASK_MS
  return GATE_LOG_TTL_APPROVE_MS
}

export type GateLogRetentionInput = {
  activeSession: boolean
  verdict: GateLogVerdict
  rawVerdict: GateLogVerdict
  ageMs: number
}

export function shouldRetainGateLog(i: GateLogRetentionInput): boolean {
  if (i.activeSession) return true
  const age = i.ageMs < 0 ? 0 : i.ageMs
  return age <= gateLogTtlMs(i.verdict, i.rawVerdict)
}

// Compaction priority when global or per-session caps are exceeded:
//   3: active session non-approve (defer / reject_hard / ask)
//   2: active session routine approve
//   1: ended session non-approve (defer / reject_hard / ask)
//   0: ended session routine approve
export function gateLogPriority(activeSession: boolean, verdict: GateLogVerdict, rawVerdict?: GateLogVerdict): number {
  const important = effectiveLogVerdict(verdict, rawVerdict) !== 'approve'
  if (activeSession) return important ? 3 : 2
  return important ? 1 : 0
}

// A visible permission or an overdue child reminder needs a human handoff.
// An approval is never coverage for a prompt that remains on screen.
export function needsPermissionAudit(visible: boolean, reminder: boolean, covered: boolean): boolean {
  return (visible || reminder) && !covered
}

// AGY counts logical diff lines, not physical terminal rows. A continuation
// never supplies a missing addition/removal or repairs an omitted chunk.
export const agyDiff = fun('AGY diff evidence')
  .inputs({header: bool, changed: bool, countsMatch: bool, wrapped: bool, aligned: bool, omitted: bool})
  .returns(i => ({
    complete: i.header.and(i.changed).and(i.countsMatch).and(i.omitted.not())
      .and(i.wrapped.not().or(i.aligned)),
  }))
export const inspectAgyDiff = agyDiff.compiled()

// The same dispatch rule applies to the first snapshot and subsequent polls.
// Only a concrete menu can omit the design question. The action still needs
// its ordinary risk and scope evaluation.
export const agyReview = fun('AGY live permission recovery')
  .inputs({focused: bool, choices: bool, run: bool, edit: bool, intent: bool, clipped: bool, local: bool, newFile: bool})
  .returns(i => {
    const concrete = i.focused.and(i.choices).and(i.run.or(i.edit))
    return {
      concrete,
      recover: concrete.and(i.edit).and(i.intent).and(i.clipped).and(i.local).and(i.newFile),
    }
  })
export const reviewAgy = agyReview.compiled()

// One decision per observed frame. After a digit we only observe, never retry.
export const claudeAnswer = fun('Claude answer delivery')
  .inputs({same: bool, clipped: bool, menu: bool, draft: bool, manual: bool, first: bool, sent: bool})
  .returns(({same, clipped, menu, draft, manual, first, sent}) => {
    const active = same.and(clipped.not()).and(sent.not())
    return {
      press: active.and(menu).and(draft.not()),
      stash: active.and(manual).and(first).and(draft).and(menu.not()),
    }
  })
export const decideClaudeAnswer = claudeAnswer.compiled()

// Remote hook forwarding: only bridge owned, connected remote machines that do
// not run their own local Reflex gate, and only while Permission Guard is on.
export const remoteBridgePolicy = fun('remote hook bridge eligibility')
  .inputs({owned: bool, connected: bool, modeOff: bool, localGate: bool})
  .returns(({owned, connected, modeOff, localGate}) => ({
    bridge: owned.and(connected).and(modeOff.not()).and(localGate.not()),
  }))
export const canBridgeRemoteMachine = remoteBridgePolicy.compiled()

// Never accept a forwarded remote hook with a spoofed/cross-machine pane,
// malformed request id, unknown harness, or on an unowned machine.
export const remoteHookPolicy = fun('remote hook acceptance')
  .inputs({owned: bool, modeOff: bool, validId: bool, validPane: bool, validHarness: bool})
  .returns(({owned, modeOff, validId, validPane, validHarness}) => ({
    accept: owned.and(modeOff.not()).and(validId).and(validPane).and(validHarness),
  }))
export const canAcceptRemoteHook = remoteHookPolicy.compiled()
