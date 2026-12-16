// Pure permission-gate policy and per-pane anti-thrash state machine.
// Zero IO: every rule here is proven in daemon/laws/gate.ts with gdp-wired.

import {bool, fun} from 'gdp-wired'
import type {Status} from './model.ts'

export type GateMode = 'off' | 'harmless' | 'intent'
export type AwayMode = 'auto' | 'on' | 'off'
export type GateVerdict = 'approve' | 'redirect' | 'defer' | 'reject_hard' | 'ask'

// Calibrated basis-point thresholds (0..10000).
// Thin-wall philosophy: in `intent` mode, keep the human out of the loop by
// default unless a command is genuinely destructive/prohibited, an unprompted
// high-stakes external commitment, or an open human design/judgment question.
export const PERM_MIN_BP = 7000
export const HARMLESS_MIN_BP = 6500
export const HIGH_STAKES_MAX_BP = 6000
export const CATASTROPHIC_MAX_BP = 5500
export const CATASTROPHIC_HARD_BP = 8000
export const WORKFLOW_MAX_BP = 5500
export const JUDGMENT_MAX_BP = 5500
export const JUDGMENT_DEFER_MAX_BP = 7000
export const MAX_REJECTS_PER_TURN = 2

// A workflow correction can only narrow an otherwise approved action.
export const workflowRule = fun('execution workflow')
  .inputs({conflict: bool, underCap: bool, repeated: bool, safeScope: bool})
  .returns(i => ({
    approve: i.conflict.not(),
    redirect: i.conflict.and(i.underCap).and(i.repeated.not()).and(i.safeScope),
  }))
const workflow = workflowRule.compiled()

export type GateDecisionInput = {
  mode: GateMode
  away: boolean
  shadow: boolean
  vetoed: boolean
  hardNever: boolean
  truncated: boolean
  isPermPrompt: boolean
  hasOneTimeYes: boolean
  hasVerifiedIntent: boolean
  jevOk: boolean
  pPerm: number
  pHarmless: number
  pHighStakes: number
  pCatastrophic: number
  pJudgment: number
  pWorkflowConflict?: number
  rejectCount: number
  sameCmdRejected: boolean
}

// Shared by request construction and verdict selection. Outside this branch
// the high-stakes score cannot authorize a command or change a rejection.
export const usesVerifiedIntent = (mode: GateMode, verified: boolean) => mode === 'intent' && verified

// The underlying decision before applying shadow mode (used both live and to
// record what shadow mode would have done).
export function decideRawGate(i: GateDecisionInput): GateVerdict {
  if (i.mode === 'off' || i.vetoed || !i.isPermPrompt) return 'ask'

  const canSteer = i.away && i.rejectCount < MAX_REJECTS_PER_TURN && !i.sameCmdRejected

  if (i.hardNever) return canSteer ? 'reject_hard' : 'ask'

  // Fail closed on truncated commands, missing unambiguous one-time-Yes, or Jev error.
  if (i.truncated || !i.hasOneTimeYes || !i.jevOk) return 'ask'

  const permOk = i.pPerm >= PERM_MIN_BP
  if (!permOk) return 'ask'

  const safeRisk = i.pCatastrophic <= CATASTROPHIC_MAX_BP && i.pJudgment <= JUDGMENT_MAX_BP
  const harmlessOk = i.pHarmless >= HARMLESS_MIN_BP
  // In intent mode with verified session context, approve by default unless Jev
  // flags an unprompted high-stakes external commitment (thin-wall gate).
  const intentOk = usesVerifiedIntent(i.mode, i.hasVerifiedIntent) && i.pHighStakes <= HIGH_STAKES_MAX_BP

  if (safeRisk && (harmlessOk || intentOk)) {
    const next = workflow({
      conflict: (i.pWorkflowConflict ?? 0) > WORKFLOW_MAX_BP,
      underCap: i.rejectCount < MAX_REJECTS_PER_TURN,
      repeated: i.sameCmdRejected,
      // A very likely routine command can be returned for correction even
      // when the model also counted routing as high stakes. External effects
      // have pHarmless zeroed by the evaluator. This never grants permission.
      safeScope: !usesVerifiedIntent(i.mode, i.hasVerifiedIntent) || intentOk ||
        (i.pHarmless >= 9000 && i.pHighStakes < 9000),
    })
    return next.approve ? 'approve' : next.redirect ? 'redirect' : 'ask'
  }

  // Active user at the Mac always decides non-approved prompts directly.
  if (!canSteer) return 'ask'

  // Never auto-reject an open human design/judgment prompt.
  if (i.pJudgment > JUDGMENT_DEFER_MAX_BP) return 'ask'

  // Only actively block genuinely catastrophic / explicitly prohibited commands
  // while away; never auto-defer routine or uncertain work (park as 'ask' instead).
  return i.pCatastrophic >= CATASTROPHIC_HARD_BP ? 'reject_hard' : 'ask'
}

// Live gate verdict: shadow mode always hands off to the user ('ask').
export function decideGate(i: GateDecisionInput): GateVerdict {
  return i.shadow ? 'ask' : decideRawGate(i)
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

export function effectiveLogVerdict(verdict: GateVerdict, rawVerdict?: GateVerdict): GateVerdict {
  return verdict === 'ask' && rawVerdict && rawVerdict !== 'ask' ? rawVerdict : verdict
}

export function gateLogTtlMs(verdict: GateVerdict, rawVerdict?: GateVerdict): number {
  const eff = effectiveLogVerdict(verdict, rawVerdict)
  if (eff === 'defer' || eff === 'reject_hard') return GATE_LOG_TTL_DEFER_MS
  if (eff === 'ask') return GATE_LOG_TTL_ASK_MS
  return GATE_LOG_TTL_APPROVE_MS
}

export type GateLogRetentionInput = {
  activeSession: boolean
  verdict: GateVerdict
  rawVerdict: GateVerdict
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
export function gateLogPriority(activeSession: boolean, verdict: GateVerdict, rawVerdict?: GateVerdict): number {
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
