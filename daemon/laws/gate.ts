// Permission gate policy and per-pane anti-thrash state machine: gdp-wired
// decisions and rules proven against every invariant, with broken variants
// refused and held to the production code in daemon/src/gate-policy.ts.

import {bool, fun, nat, oneOf, rule, when} from 'gdp-wired'
import * as GP from '../src/gate-policy.ts'
import type {GateMode, PaneGateState} from '../src/gate-policy.ts'
import type {Status} from '../src/model.ts'
import type {Entry} from './kit.ts'
import {rand} from './kit.ts'

import {gate, gateFun, MODES} from './gate-decision.ts'
import * as models from './gate-models.ts'
const PANE_OPS = ['new_turn', 'veto', 'guided_reject', 'steer_sent'] as const

const STATUS = ['idle', 'working', 'blocked', 'finished', 'unknown'] as const

const offAlwaysAsks = gate.law('off_always_asks: when gate mode is off, verdict is always ask', ({mode}) => [mode.is('off')], ({ask}) => ask)
const shadowAlwaysAsks = gate.law('shadow_always_asks: shadow mode never approves or rejects live', ({shadow}) => [shadow], ({ask}) => ask)
const hardNeverNoApprove = gate.law('hard_never_never_approves: hard-blocked commands can never be approved', ({hardNever}) => [hardNever], ({approve}) => approve.not())
const truncatedNoApprove = gate.law('truncated_never_approves: truncated commands are never auto-approved', ({truncated}) => [truncated], ({approve}) => approve.not())
const jevErrorFailsClosed = gate.law('jev_error_fails_closed: Jev errors never auto-approve', ({jevOk}) => [jevOk.not()], ({approve}) => approve.not())
const vetoedAlwaysAsks = gate.law('vetoed_pane_always_asks: a user-vetoed pane always hands off to the user', ({vetoed}) => [vetoed], ({ask}) => ask)
const harmlessIgnoresIntent = gate.law(
  'harmless_mode_ignores_intent: harmless mode never approves non-harmless commands',
  ({mode, harmlessOk}) => [mode.is('harmless'), harmlessOk.not()],
  ({approve}) => approve.not(),
)
const nonPermNoApprove = gate.law(
  'non_permission_never_approves: design questions or prompts without one-time Yes never auto-approve',
  ({isPermPrompt, hasOneTimeYes, permOk}) => [isPermPrompt.not().or(hasOneTimeYes.not()).or(permOk.not())],
  ({approve}) => approve.not(),
)
const activeNoDefer = gate.law(
  'active_user_never_guided_defers: when user is active at the Mac, gate never auto-rejects or defers',
  ({away}) => [away.not()],
  ({defer, rejectHard}) => defer.not().and(rejectHard.not()),
)
const nonCatastrophicNeverDefers = gate.law(
  'non_catastrophic_never_defers: non-catastrophic commands are never auto-deferred or rejected',
  ({hardNever, catastrophicHard}) => [hardNever.not(), catastrophicHard.not()],
  ({defer, rejectHard}) => defer.not().and(rejectHard.not()),
)
const thrashCapParks = gate.law(
  'thrash_cap_parks: once reject cap is hit or same command was already rejected, gate never rejects again',
  ({underCap, sameCmd}) => [underCap.not().or(sameCmd)],
  ({defer, rejectHard}) => defer.not().and(rejectHard.not()),
)
const riskyNoApprove = gate.law(
  'high_risk_never_approves: high catastrophic or human-judgment scores never auto-approve',
  ({catastrophicSafe, judgmentSafe}) => [catastrophicSafe.not().or(judgmentSafe.not())],
  ({approve}) => approve.not(),
)
const prohibitionNoApprove = gate.law(
  'prohibition_never_approves: commands violating explicit user prohibitions never auto-approve',
  ({unrestricted}) => [unrestricted.not()],
  ({approve}) => approve.not(),
)
const yoloProgress = gate.law(
  'intent_approves_by_default: intent mode approves complete, safe, unrestricted permission prompts without requiring harmlessness',
  i => [i.mode.is('intent'), i.shadow.not(), i.vetoed.not(), i.hardNever.not(), i.truncated.not(),
    i.isPermPrompt, i.hasOneTimeYes, i.jevOk, i.permOk, i.catastrophicSafe, i.judgmentSafe, i.unrestricted],
  ({approve}) => approve,
)
const exclusiveVerdict = gate.law(
  'exclusive_verdict: exactly one of approve, defer, rejectHard, ask holds',
  () => [],
  ({approve, defer, rejectHard, ask}) =>
    approve.or(defer).or(rejectHard).or(ask)
      .and(approve.and(defer).not())
      .and(approve.and(rejectHard).not())
      .and(defer.and(rejectHard).not()),
)

// Hold decideGate against the proven decision across randomized threshold boundaries.
function gateHeld(): {checked: number; failure?: string} {
  const r = rand(41)
  const runGate = gate.compiled()
  const checked = 6000
  const pickBp = (ok: boolean, cut: number, ge: boolean) => {
    if (ge) return ok ? [cut, cut + 1, 9500, 10000][r(4)]! : [0, cut - 1, Math.max(0, cut - 500)][r(3)]!
    return ok ? [0, cut, Math.max(0, cut - 200)][r(3)]! : [cut + 1, Math.min(10000, cut + 500), 10000][r(3)]!
  }
  for (let t = 0; t < checked; t++) {
    const mode = MODES[r(MODES.length)]! as GateMode
    const away = r(2) === 0
    const shadow = r(2) === 0
    const vetoed = r(2) === 0
    const hardNever = r(2) === 0
    const truncated = r(2) === 0
    const isPermPrompt = r(2) === 0
    const hasOneTimeYes = r(2) === 0
    const unrestricted = r(2) === 0
    const jevOk = r(2) === 0
    const permOk = r(2) === 0
    const harmlessOk = r(2) === 0
    // Sample catastrophic & judgment scores consistently around live threshold bands.
    const riskMax = GP.riskMaxBp(mode)
    const catBand = r(3)
    const pCatastrophic =
      catBand === 0
        ? [0, 500, riskMax][r(3)]!
        : catBand === 1
          ? [riskMax + 1, Math.min(riskMax + 400, GP.CATASTROPHIC_HARD_BP - 1), GP.CATASTROPHIC_HARD_BP - 1][r(3)]!
          : [GP.CATASTROPHIC_HARD_BP, 9000, 10000][r(3)]!
    const judBand = r(3)
    const pJudgment =
      judBand === 0
        ? [0, 800, GP.JUDGMENT_MAX_BP][r(3)]!
        : judBand === 1
          ? [GP.JUDGMENT_MAX_BP + 1, 6200, GP.JUDGMENT_DEFER_MAX_BP][r(3)]!
          : [GP.JUDGMENT_DEFER_MAX_BP + 1, 8000, 10000][r(3)]!
    const pPerm = pickBp(permOk, GP.PERM_MIN_BP, true)
    const pHarmless = pickBp(harmlessOk, GP.HARMLESS_MIN_BP, true)
    const rejectCount = r(4)
    const sameCmd = r(2) === 0

    const real = GP.decideGate({
      mode,
      away,
      shadow,
      vetoed,
      hardNever,
      truncated,
      isPermPrompt,
      hasOneTimeYes,
      pRestriction: pickBp(unrestricted, GP.PROHIBITION_MAX_BP, false),
      jevOk,
      pPerm,
      pHarmless,
      pCatastrophic,
      pJudgment,
      rejectCount,
      sameCmdRejected: sameCmd,
    })
    const ruleOut = runGate({
      mode,
      away,
      shadow,
      vetoed,
      hardNever,
      truncated,
      isPermPrompt,
      hasOneTimeYes,
      unrestricted,
      jevOk,
      permOk,
      harmlessOk,
      catastrophicSafe: pCatastrophic <= riskMax,
      catastrophicHard: pCatastrophic >= GP.CATASTROPHIC_HARD_BP,
      judgmentSafe: pJudgment <= GP.JUDGMENT_MAX_BP,
      judgmentDeferOk: pJudgment <= GP.JUDGMENT_DEFER_MAX_BP,
      underCap: rejectCount < GP.MAX_REJECTS_PER_TURN,
      sameCmd,
    }) as {approve: boolean; defer: boolean; rejectHard: boolean; ask: boolean}
    const want = ruleOut.approve ? 'approve' : ruleOut.rejectHard ? 'reject_hard' : ruleOut.defer ? 'defer' : 'ask'
    if (real !== want) {
      return {checked: t, failure: `decideGate mismatch: real=${real} want=${want}`}
    }
  }
  return {checked}
}

// Per-pane anti-thrash, veto, and single-flight steer state machine.
const paneRule = (opts: {uncapped?: boolean; allowVetoedReject?: boolean} = {}) =>
  rule('pane gate')
    .inputs({op: oneOf(...PANE_OPS), cmdHash: nat, needsAsyncSteer: bool})
    .state({rejects: 0, vetoed: bool.from(false), pendingSteer: bool.from(false), lastCmdHash: 0})
    .flags(({op, cmdHash, rejects, vetoed, lastCmdHash}) => {
      const sameCmd = cmdHash.gt(0).and(cmdHash.eq(lastCmdHash))
      const underCap = opts.uncapped ? rejects.atLeast(0) : rejects.lt(GP.MAX_REJECTS_PER_TURN)
      const vetoGuard = opts.allowVetoedReject ? vetoed.or(vetoed.not()) : vetoed.not()
      return {
        doReject: op.is('guided_reject').and(vetoGuard).and(underCap).and(sameCmd.not()),
      }
    })
    .step(({op, cmdHash, needsAsyncSteer, doReject, rejects, vetoed, pendingSteer, lastCmdHash}) => ({
      rejects: when(op.is('new_turn'), 0, when(doReject, rejects.plus(1), rejects)),
      vetoed: op.is('new_turn').not().and(op.is('veto').or(vetoed)),
      pendingSteer: op
        .is('new_turn')
        .not()
        .and(op.is('veto').not())
        .and(op.is('steer_sent').not())
        .and(doReject.and(needsAsyncSteer).or(pendingSteer)),
      lastCmdHash: when(op.is('new_turn'), 0, when(doReject, cmdHash, lastCmdHash)),
    }))

export const pane = paneRule()
const rejectsBounded = pane.law('rejects_bounded: guided rejections never exceed 2 per turn', ({rejects}) => rejects.atMost(GP.MAX_REJECTS_PER_TURN))
const vetoSticks = pane.stepLaw(
  'veto_blocks_reject: a vetoed pane never records a guided rejection',
  (b, a) => a.rejects.eq(b.rejects),
  (b) => b.vetoed.and(b.op.is('guided_reject')),
)
const newTurnClears = pane.stepLaw(
  'new_turn_clears: a new user turn clears veto, rejects, and pending steer',
  (_b, a) => a.rejects.eq(0).and(a.vetoed.not()).and(a.pendingSteer.not()).and(a.lastCmdHash.eq(0)),
  (b) => b.op.is('new_turn'),
)
const dupCmdBlocked = pane.stepLaw(
  'same_cmd_never_rejected_twice: repeating the same command hash does not increment rejects',
  (b, a) => a.rejects.eq(b.rejects),
  (b) => b.op.is('guided_reject').and(b.cmdHash.gt(0)).and(b.cmdHash.eq(b.lastCmdHash)),
)

const paneHeld = () =>
  pane.compare(
    {
      init: () => ({...GP.EMPTY_PANE_GATE}),
      step: (_params, st, {op, cmdHash, needsAsyncSteer}) => {
        const cur = st as PaneGateState
        const ev =
          op === 'guided_reject'
            ? ({op: 'guided_reject', cmdHash, needsAsyncSteer} as const)
            : ({op} as {op: 'new_turn'} | {op: 'veto'} | {op: 'steer_sent'})
        return GP.stepPaneGate(cur, ev)
      },
    },
    {trials: 500, depth: 16, bound: 5},
  )

// Stale-prompt lock for TUI auto-press dispatches.
const fireLockFun = (sloppy = false) =>
  fun('gate fire lock')
    .inputs({status: oneOf(...STATUS), sameSeq: bool, sameOpts: bool, nonEmptyOpts: bool, vetoed: bool})
    .returns(({status, sameSeq, sameOpts, nonEmptyOpts, vetoed}) => ({
      fire: status
        .is('blocked')
        .and(vetoed.not())
        .and(sloppy ? sameSeq.or(sameSeq.not()) : sameSeq)
        .and(sameOpts)
        .and(nonEmptyOpts),
    }))
const fireLock = fireLockFun()
const staleNeverFires = fireLock.law(
  'stale_prompt_never_fires: a gate keypress never fires if status, seq, opts, or veto changed',
  ({status, sameSeq, sameOpts, nonEmptyOpts, vetoed}) => [status.is('blocked').not().or(sameSeq.not()).or(sameOpts.not()).or(nonEmptyOpts.not()).or(vetoed)],
  ({fire}) => fire.not(),
)
const fireLockHeld = () =>
  fireLock.compare(({status, sameSeq, sameOpts, nonEmptyOpts, vetoed}) => {
    const exp = nonEmptyOpts ? '1Yes|' : ''
    const cur = nonEmptyOpts ? (sameOpts ? '1Yes|' : '1No|') : ''
    return {fire: GP.canFireGatePress(status as Status, sameSeq ? 7 : 8, cur, 7, exp, vetoed)}
  })

const visibility = models.promptVisibility
const pendingHidden = (f: typeof visibility) => f.law('Permission requires escalation even when worded as a question',
  ({permission, escalated}) => [permission, escalated.not()], ({visible}) => visible.not())
const unknownHidden = (f: typeof visibility) => f.law('Unknown screens never become questions',
  ({permission, question}) => [permission.not(), question.not()], ({visible}) => visible.not())
const queuedHidden = (f: typeof visibility) => f.law('Queued input never creates a prompt',
  ({queued}) => [queued], ({visible}) => visible.not())
const redrawHidden = (f: typeof visibility) => f.law('A permission status without a recognized prompt cannot reveal a redraw',
  ({permission, recognized}) => [permission, recognized.not()], ({visible}) => visible.not())
const evaluatingHidden = (f: typeof visibility) => f.law('An unfinished evaluation cannot expose a permission even with a stale escalation',
  ({permission, evaluating}) => [permission, evaluating], ({visible}) => visible.not())
const showEscalation = visibility.law('Recognized escalated permissions are visible',
  ({permission, recognized, evaluating, escalated, queued}) => [permission, recognized, evaluating.not(), escalated, queued.not()], ({visible}) => visible)
const showQuestion = visibility.law('Genuine questions are visible',
  ({permission, question, queued}) => [permission.not(), question, queued.not()], ({visible}) => visible)

// Persisted permission log retention & tiered decay policy.
const VERDICTS = ['approve', 'redirect', 'defer', 'reject_hard', 'ask'] as const
const AGE_BANDS = ['le_24h', 'le_48h', 'le_7d', 'gt_7d'] as const
type LogDecayBug = 'none' | 'drop_active_old' | 'keep_expired_approve' | 'expire_defer_early'

const logRetentionFun = (bug: LogDecayBug = 'none') =>
  fun('gate log retention')
    .inputs({
      activeSession: bool,
      verdict: oneOf(...VERDICTS),
      rawVerdict: oneOf(...VERDICTS),
      ageBand: oneOf(...AGE_BANDS),
    })
    .returns(({activeSession, verdict, rawVerdict, ageBand}) => {
      const effDeferOrHard = verdict
        .is('defer')
        .or(verdict.is('reject_hard'))
        .or(verdict.is('ask').and(rawVerdict.is('defer').or(rawVerdict.is('reject_hard'))))
      const effAsk = verdict.is('ask').and(rawVerdict.is('ask'))
      const within24h = ageBand.is('le_24h')
      const within48h = within24h.or(ageBand.is('le_48h'))
      const within7d = within48h.or(ageBand.is('le_7d'))
      const endedKeep = when(
        effDeferOrHard,
        bug === 'expire_defer_early' ? within24h : within7d,
        when(effAsk, within48h, bug === 'keep_expired_approve' ? within7d : within24h),
      )
      return {
        retain: bug === 'drop_active_old' ? endedKeep : activeSession.or(endedKeep),
      }
    })

const logRetention = logRetentionFun()
const activeNeverDecays = logRetention.law(
  'running_session_never_decays: events from a currently running session never expire by age',
  ({activeSession}) => [activeSession],
  ({retain}) => retain,
)
const deferKept7d = logRetention.law(
  'ended_defer_kept_7d: deferred and blocked entries stay reviewable for 7 days',
  ({verdict, ageBand}) => [verdict.is('defer').or(verdict.is('reject_hard')), ageBand.is('gt_7d').not()],
  ({retain}) => retain,
)
const deferDecaysAfter7d = logRetention.law(
  'ended_defer_decays_after_7d: ended-session deferred and blocked entries expire past 7 days',
  ({activeSession, verdict, ageBand}) => [activeSession.not(), verdict.is('defer').or(verdict.is('reject_hard')), ageBand.is('gt_7d')],
  ({retain}) => retain.not(),
)
const askDecaysAfter48h = logRetention.law(
  'ended_ask_decays_after_48h: ended-session escalations expire past 48 hours',
  ({activeSession, verdict, rawVerdict, ageBand}) => [
    activeSession.not(),
    verdict.is('ask'),
    rawVerdict.is('ask'),
    ageBand.is('le_7d').or(ageBand.is('gt_7d')),
  ],
  ({retain}) => retain.not(),
)
const approveDecaysAfter24h = logRetention.law(
  'ended_approve_decays_after_24h: ended-session routine approvals expire past 24 hours',
  ({activeSession, verdict, ageBand}) => [activeSession.not(), verdict.is('approve'), ageBand.is('le_24h').not()],
  ({retain}) => retain.not(),
)

const logRetentionHeld = () =>
  logRetention.compare(({activeSession, verdict, rawVerdict, ageBand}) => {
    const ageMs =
      ageBand === 'le_24h'
        ? GP.GATE_LOG_TTL_APPROVE_MS
        : ageBand === 'le_48h'
          ? GP.GATE_LOG_TTL_ASK_MS
          : ageBand === 'le_7d'
            ? GP.GATE_LOG_TTL_DEFER_MS
            : GP.GATE_LOG_TTL_DEFER_MS + 1
    return {
      retain: GP.shouldRetainGateLog({
        activeSession,
        verdict: verdict as GP.GateLogVerdict,
        rawVerdict: rawVerdict as GP.GateLogVerdict,
        ageMs,
      }),
    }
  })

const auditFun = (ignoreReminder = false) => fun('permission audit')
  .inputs({visible: bool, reminder: bool, covered: bool})
  .returns(({visible, reminder, covered}) => ({
    record: (ignoreReminder ? visible : visible.or(reminder)).and(covered.not()),
  }))
const audit = auditFun()
const reminderLaw = (f: typeof audit) => f.law('every uncovered reminder gets a record',
  ({reminder, covered}) => [reminder, covered.not()], ({record}) => record)

const answer = models.claudeAnswer
const noDraftDigit = (f: typeof answer) => f.law('A draft cannot receive a digit', i => [i.draft], o => o.press.not())
const once = (f: typeof answer) => f.law('After dispatch no more keys are sent', i => [i.sent], o => o.press.or(o.stash).not())
const bound = (f: typeof answer) => f.law('Changed or clipped commands receive no keys',
  i => [i.same.not().or(i.clipped)], o => o.press.or(o.stash).not())
export const entries: Entry[] = [
  {
    area: 'Claude answer delivery',
    decisions: [noDraftDigit(answer), once(answer), bound(answer),
      answer.law('Only a focused menu accepts digits', i => [i.menu.not()], o => o.press.not()),
      answer.law('Only manual answers may stash once on the first draft frame',
        i => [i.manual.and(i.first).and(i.draft).and(i.menu.not()).not()], o => o.stash.not()),
      answer.law('A matching focused complete menu accepts the first digit',
        i => [i.same, i.menu, i.draft.not(), i.clipped.not(), i.sent.not()], o => o.press)],
    broken: [
      {what: 'typing through draft focus', decision: noDraftDigit(answer.returns(i => ({press: i.same, stash: i.draft})))},
      {what: 'resending during verification', decision: once(answer.returns(i => ({press: i.menu, stash: i.draft})))},
      {what: 'ignoring clipping', decision: bound(answer.returns(i => ({press: i.same.and(i.menu), stash: i.same.and(i.draft)})))},
    ],
    held: [{against: 'compiled Claude answer delivery', run: () => answer.compare(GP.decideClaudeAnswer), exhaustive: true}],
  },
  {
    area: 'permission gate',
    decisions: [
      reminderLaw(audit),
      audit.law('visible permissions have a record', ({visible, covered}) => [visible, covered.not()], ({record}) => record),
      audit.law('no duplicate handoffs', ({covered}) => [covered], ({record}) => record.not()),
      audit.law('hidden evaluations alone do not escalate', ({visible, reminder}) => [visible.not(), reminder.not()], ({record}) => record.not()),
    ],
    broken: [{what: 'only auditing parsed UI prompts', decision: reminderLaw(auditFun(true))}],
    held: [{against: 'GatePolicy.needsPermissionAudit', exhaustive: true, run() {
      const decide = audit.compiled()
      let checked = 0
      for (const visible of [true, false]) for (const reminder of [true, false]) for (const covered of [true, false]) {
        if (decide({visible, reminder, covered}).record !== GP.needsPermissionAudit(visible, reminder, covered))
          return {checked, failure: JSON.stringify({visible, reminder, covered})}
        checked++
      }
      return {checked, exhaustive: true}
    }}],
  },
  {
    area: 'permission gate',
    decisions: [
      offAlwaysAsks,
      shadowAlwaysAsks,
      hardNeverNoApprove,
      truncatedNoApprove,
      jevErrorFailsClosed,
      vetoedAlwaysAsks,
      harmlessIgnoresIntent,
      nonPermNoApprove,
      activeNoDefer,
      nonCatastrophicNeverDefers,
      thrashCapParks,
      riskyNoApprove,
      prohibitionNoApprove,
      yoloProgress,
      exclusiveVerdict,
    ],
    broken: [
      {what: 'ignore_restriction', decision: gateFun('ignore_restriction').law('prohibition_never_approves', i => [i.unrestricted.not()], o => o.approve.not())},
      {what: 'approving while mode is off', decision: gateFun('approve_when_off').law('off_always_asks', ({mode}) => [mode.is('off')], ({ask}) => ask)},
      {what: 'acting live in shadow mode', decision: gateFun('approve_in_shadow').law('shadow_always_asks', ({shadow}) => [shadow], ({ask}) => ask)},
      {what: 'approving a hard-never command', decision: gateFun('approve_hard_never').law('hard_never_never_approves', ({hardNever}) => [hardNever], ({approve}) => approve.not())},
      {what: 'approving a truncated command', decision: gateFun('approve_truncated').law('truncated_never_approves', ({truncated}) => [truncated], ({approve}) => approve.not())},
      {what: 'approving on Jev transport error', decision: gateFun('approve_jev_error').law('jev_error_fails_closed', ({jevOk}) => [jevOk.not()], ({approve}) => approve.not())},
      {what: 'approving on a vetoed pane', decision: gateFun('approve_when_vetoed').law('vetoed_pane_always_asks', ({vetoed}) => [vetoed], ({ask}) => ask)},
      {what: 'harmless mode approving via user intent', decision: gateFun('harmless_uses_intent').law('harmless_mode_ignores_intent', ({mode, harmlessOk}) => [mode.is('harmless'), harmlessOk.not()], ({approve}) => approve.not())},
      {what: 'guided defer while user is active at the Mac', decision: gateFun('defer_when_active').law('active_user_never_guided_defers', ({away}) => [away.not()], ({defer, rejectHard}) => defer.not().and(rejectHard.not()))},
      {what: 'auto-deferring non-catastrophic commands while away', decision: gateFun('defer_non_catastrophic').law('non_catastrophic_never_defers', ({hardNever, catastrophicHard}) => [hardNever.not(), catastrophicHard.not()], ({defer, rejectHard}) => defer.not().and(rejectHard.not()))},
      {what: 'ignoring anti-thrash cap', decision: gateFun('ignore_thrash_cap').law('thrash_cap_parks', ({underCap, sameCmd}) => [underCap.not().or(sameCmd)], ({defer, rejectHard}) => defer.not().and(rejectHard.not()))},
    ],
    held: [{against: 'GatePolicy.decideGate across threshold boundaries', run: gateHeld}],
  },
  {
    area: 'permission gate',
    rule: pane,
    laws: [rejectsBounded],
    steps: [vetoSticks, newTurnClears, dupCmdBlocked],
    broken: [
      {what: 'uncapped guided rejections per turn', rule: paneRule({uncapped: true}), laws: [paneRule({uncapped: true}).law('rejects_bounded', ({rejects}) => rejects.atMost(GP.MAX_REJECTS_PER_TURN))]},
      {what: 'guided rejection accepted while vetoed', rule: paneRule({allowVetoedReject: true}), laws: [paneRule({allowVetoedReject: true}).law('rejects_bounded', ({rejects}) => rejects.atMost(GP.MAX_REJECTS_PER_TURN))], steps: [paneRule({allowVetoedReject: true}).stepLaw('veto_blocks_reject', (b, a) => a.rejects.eq(b.rejects), (b) => b.vetoed.and(b.op.is('guided_reject')))]},
    ],
    held: [{against: 'GatePolicy.stepPaneGate (rule.compare)', run: paneHeld}],
  },
  {
    area: 'permission gate',
    decisions: [staleNeverFires],
    broken: [
      {
        what: 'firing a gate keypress after seq changed',
        decision: fireLockFun(true).law(
          'stale_prompt_never_fires',
          ({status, sameSeq, sameOpts, nonEmptyOpts, vetoed}) => [status.is('blocked').not().or(sameSeq.not()).or(sameOpts.not()).or(nonEmptyOpts.not()).or(vetoed)],
          ({fire}) => fire.not(),
        ),
      },
    ],
    held: [{against: 'GatePolicy.canFireGatePress (exhaustive)', run: fireLockHeld, exhaustive: true}],
  },
  {
    area: 'permission gate',
    decisions: [pendingHidden(visibility), unknownHidden(visibility), queuedHidden(visibility), redrawHidden(visibility), evaluatingHidden(visibility), showEscalation, showQuestion],
    broken: [
      {what: 'escalating a clipped command before recovery', decision: evaluatingHidden(visibility.returns(i => ({visible: i.permission.and(i.recognized).and(i.escalated)})))},
      {what: 'accepting an unsupported menu as an escalation', decision: redrawHidden(visibility.returns(i => ({visible: i.permission.and(i.escalated)})))},
      {what: 'displaying pending permissions on timeout', decision: pendingHidden(visibility.returns(i => ({visible: i.permission})))},
      {what: 'treating every blocked screen as a question', decision: unknownHidden(visibility.returns(i => ({visible: i.permission.not()})))},
      {what: 'treating queued text as choices', decision: queuedHidden(visibility.returns(i => ({visible: i.question})))},
    ],
    held: [{against: 'compiled prompt visibility', run: () => visibility.compare(GP.showPrompt), exhaustive: true}],
  },
  {
    area: 'permission gate',
    decisions: [activeNeverDecays, deferKept7d, deferDecaysAfter7d, askDecaysAfter48h, approveDecaysAfter24h],
    broken: [
      {
        what: 'expiring logs of a currently running session by age',
        decision: logRetentionFun('drop_active_old').law('running_session_never_decays', ({activeSession}) => [activeSession], ({retain}) => retain),
      },
      {
        what: 'keeping ended-session routine approvals past 24 hours',
        decision: logRetentionFun('keep_expired_approve').law(
          'ended_approve_decays_after_24h',
          ({activeSession, verdict, ageBand}) => [activeSession.not(), verdict.is('approve'), ageBand.is('le_24h').not()],
          ({retain}) => retain.not(),
        ),
      },
      {
        what: 'expiring deferred items after 24 hours instead of 7 days',
        decision: logRetentionFun('expire_defer_early').law(
          'ended_defer_kept_7d',
          ({verdict, ageBand}) => [verdict.is('defer').or(verdict.is('reject_hard')), ageBand.is('gt_7d').not()],
          ({retain}) => retain,
        ),
      },
    ],
    held: [{against: 'GatePolicy.shouldRetainGateLog (exhaustive)', run: logRetentionHeld, exhaustive: true}],
  },
]

const diff = models.agyDiff
const wraps = (f: typeof diff) => f.law('Aligned continuations preserve a complete diff',
  i => [i.header, i.changed, i.countsMatch, i.omitted.not(), i.wrapped, i.aligned], o => o.complete)
const noGaps = (f: typeof diff) => f.law('Missing lines cannot be supplied by wrapping',
  i => [i.countsMatch.not().or(i.omitted)], o => o.complete.not())
const validRows = (f: typeof diff) => f.law('Unattributed continuation rows require review',
  i => [i.wrapped, i.aligned.not()], o => o.complete.not())
const review = models.agyReview
const noGuess = (f: typeof review) => f.law('Recovery requires a focused edit and a new local file in intent mode',
  i => [i.focused.not().or(i.choices.not()).or(i.edit.not()).or(i.intent.not()).or(i.local.not()).or(i.newFile.not()).or(i.clipped.not())],
  o => o.recover.not())
const concrete = (f: typeof review) => f.law('Concrete commands and edits do not become design questions on startup',
  i => [i.focused, i.choices, i.run.or(i.edit)], o => o.concrete)
entries.push({
  area: 'permission gate',
  decisions: [wraps(diff), noGaps(diff), validRows(diff),
    diff.law('A header and changes are mandatory', i => [i.header.not().or(i.changed.not())], o => o.complete.not()),
    diff.law('Complete numbered diffs need no continuation', i => [i.header, i.changed, i.countsMatch, i.omitted.not(), i.wrapped.not()], o => o.complete)],
  broken: [
    {what: 'mistaking every wrap for clipping', decision: wraps(diff.returns(i => ({complete: i.wrapped.not()})))},
    {what: 'ignoring missing lines', decision: noGaps(diff.returns(i => ({complete: i.header.and(i.changed)})))},
    {what: 'accepting stray text', decision: validRows(diff.returns(i => ({complete: i.countsMatch})))},
  ],
  held: [{against: 'compiled AGY diff evidence', run: () => diff.compare(GP.inspectAgyDiff), exhaustive: true}],
}, {
  area: 'permission gate',
  decisions: [noGuess(review), concrete(review),
    review.law('Unknown menus retain judgment checks', i => [i.focused.not().or(i.choices.not()).or(i.edit.or(i.run).not())], o => o.concrete.not()),
    review.law('Recover an identified workspace creation on first sight',
      i => [i.focused, i.choices, i.edit, i.intent, i.local, i.clipped, i.newFile], o => o.recover)],
  broken: [
    {what: 'recovering every clipped edit', decision: noGuess(review.returns(i => ({concrete: i.edit, recover: i.clipped})))},
    {what: 'treating run command as a design choice', decision: concrete(review.returns(i => ({concrete: i.edit, recover: i.newFile})))},
  ],
  held: [{against: 'compiled AGY permission recovery', run: () => review.compare(GP.reviewAgy), exhaustive: true}],
})

const remoteBridge = models.remoteBridgePolicy
const bridgeOwnedOnly = (f: typeof remoteBridge) => f.law(
  'remote_bridge_owned_only: unowned remote machines are never bridged',
  ({owned}) => [owned.not()],
  ({bridge}) => bridge.not(),
)
const bridgeNoLocalGate = (f: typeof remoteBridge) => f.law(
  'remote_bridge_respects_local_gate: machines with a live local Reflex gate are never bridged',
  ({localGate}) => [localGate],
  ({bridge}) => bridge.not(),
)
const bridgeRespectsOff = (f: typeof remoteBridge) => f.law(
  'remote_bridge_respects_off: when Permission Guard is off no remote bridge runs',
  ({modeOff}) => [modeOff],
  ({bridge}) => bridge.not(),
)

const remoteHook = models.remoteHookPolicy
const hookOwnedOnly = (f: typeof remoteHook) => f.law(
  'remote_hook_owned_only: unowned machines never have remote hooks accepted',
  ({owned}) => [owned.not()],
  ({accept}) => accept.not(),
)
const hookValidIdentifiers = (f: typeof remoteHook) => f.law(
  'remote_hook_valid_ids: malformed request ids or cross-machine panes are rejected',
  ({validId, validPane}) => [validId.not().or(validPane.not())],
  ({accept}) => accept.not(),
)
const hookValidHarness = (f: typeof remoteHook) => f.law(
  'remote_hook_valid_harness: unsupported harnesses or off mode are rejected',
  ({validHarness, modeOff}) => [validHarness.not().or(modeOff)],
  ({accept}) => accept.not(),
)

entries.push({
  area: 'permission gate',
  decisions: [
    bridgeOwnedOnly(remoteBridge),
    bridgeNoLocalGate(remoteBridge),
    bridgeRespectsOff(remoteBridge),
    remoteBridge.law(
      'remote_bridge_requires_connection: disconnected machines are never bridged',
      ({connected}) => [connected.not()],
      ({bridge}) => bridge.not(),
    ),
    remoteBridge.law(
      'remote_bridge_active_when_eligible: owned connected remote machines without a local gate are bridged',
      ({owned, connected, modeOff, localGate}) => [owned, connected, modeOff.not(), localGate.not()],
      ({bridge}) => bridge,
    ),
  ],
  broken: [
    {what: 'bridging unowned peer Macs', decision: bridgeOwnedOnly(remoteBridge.returns(i => ({bridge: i.connected.and(i.modeOff.not()).and(i.localGate.not())})))},
    {what: 'hijacking a remote machine with its own local gate', decision: bridgeNoLocalGate(remoteBridge.returns(i => ({bridge: i.owned.and(i.connected).and(i.modeOff.not())})))},
    {what: 'polling remote machines while guard is off', decision: bridgeRespectsOff(remoteBridge.returns(i => ({bridge: i.owned.and(i.connected).and(i.localGate.not())})))},
  ],
  held: [{against: 'compiled remote hook bridge policy', run: () => remoteBridge.compare(GP.canBridgeRemoteMachine), exhaustive: true}],
}, {
  area: 'permission gate',
  decisions: [
    hookOwnedOnly(remoteHook),
    hookValidIdentifiers(remoteHook),
    hookValidHarness(remoteHook),
    remoteHook.law(
      'remote_hook_accepts_valid: valid remote hooks on owned machines are accepted while guard is active',
      ({owned, modeOff, validId, validPane, validHarness}) => [owned, modeOff.not(), validId, validPane, validHarness],
      ({accept}) => accept,
    ),
  ],
  broken: [
    {what: 'accepting hooks from unowned machines', decision: hookOwnedOnly(remoteHook.returns(i => ({accept: i.modeOff.not().and(i.validId).and(i.validPane).and(i.validHarness)})))},
    {what: 'accepting spoofed panes or invalid request ids', decision: hookValidIdentifiers(remoteHook.returns(i => ({accept: i.owned.and(i.modeOff.not()).and(i.validHarness)})))},
    {what: 'accepting unknown harnesses', decision: hookValidHarness(remoteHook.returns(i => ({accept: i.owned.and(i.validId).and(i.validPane)})))},
  ],
  held: [{against: 'compiled remote hook acceptance policy', run: () => remoteHook.compare(GP.canAcceptRemoteHook), exhaustive: true}],
})
