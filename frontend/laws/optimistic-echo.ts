import assert from 'node:assert/strict'
import {bool, fun, max, min, nat, oneOf, proveDecision, proveSteps, rule, when} from 'gdp-wired'

// Formal proofs of Reflex's optimistic typing (predictive echo) safety and
// liveness invariants, shared by frontend/runtime/optimistic-echo.ts and
// app/Sources/Reflex/OptimisticEcho.swift.
//
// Each rule/decision below models one failure mode that caused predictions to
// render behind already-typed characters or turn off mid-session, proves the
// fixed policy across all reachable states, and refutes the buggy variant.

const MAX_PENDING = 64
const WATCHDOG_MIN_MS = 1200
const WATCHDOG_MAX_MS = 2400
const MAX_SPAN_AGE_MS = 6000

const SPAN_OPS = ['append', 'confirm', 'backspace'] as const
const BIDIR_OPS = ['backspace', 'append', 'confirmDelete', 'confirmCoalesced', 'confirmForward'] as const
const SUSPEND_OPS = ['control', 'printable', 'output', 'idle', 'backspace'] as const
const CURSOR_OPS = ['hide', 'show', 'reset'] as const

// ---------------------------------------------------------------------------
// 1. Span capacity: queue depth (MAX_PENDING) vs right-boundary column (stopCol)
// ---------------------------------------------------------------------------
// Bug: storing `maxLen = min(MAX_PENDING, stopCol - col - 1)` and decrementing
// `maxLen -= confirmed` caused prediction to stop after 64 cumulative confirmed
// characters even when plenty of room remained before `stopCol`.
// Fix: track `stopCol` directly; allow append iff `pending < MAX_PENDING` and
// `col + pending + 1 < stopCol` (preserving 1 column for the predicted caret).

const spanPolicy = (decayMaxLen = false) =>
  rule('echo span capacity')
    .inputs({
      op: oneOf(...SPAN_OPS),
      k: nat,
    })
    .state({
      col: 0,
      stopCol: 120,
      pending: 0,
      legacyMaxLen: MAX_PENDING,
    })
    .step(({op, k, col, stopCol, pending, legacyMaxLen}) => {
      const hasRoom = col.plus(pending).plus(1).lt(stopCol)
      const canAppend = decayMaxLen ? pending.lt(legacyMaxLen).and(hasRoom) : pending.lt(MAX_PENDING).and(hasRoom)
      const confirmK = when(k.gt(0).and(k.atMost(pending)), k, 0)
      const nextCol = when(op.is('confirm'), col.plus(confirmK), col)
      const nextPending = when(
        op.is('append'),
        when(canAppend, pending.plus(1), pending),
        when(
          op.is('confirm'),
          pending.minus(confirmK),
          when(op.is('backspace').and(pending.gt(0)), pending.minus(1), pending),
        ),
      )
      const nextLegacy = when(
        op.is('confirm'),
        when(legacyMaxLen.gt(confirmK), legacyMaxLen.minus(confirmK), 0),
        legacyMaxLen,
      )
      return {
        col: nextCol,
        stopCol,
        pending: nextPending,
        legacyMaxLen: nextLegacy,
      }
    })

const spanModel = spanPolicy(false)
const spanNoPrematureCutoff = (m: typeof spanModel) =>
  m.stepLaw(
    'append succeeds whenever queue is under MAX_PENDING and caret fits before stopCol',
    (b, a) => a.pending.eq(b.pending.plus(1)),
    (b) => b.op.is('append').and(b.pending.lt(MAX_PENDING)).and(b.col.plus(b.pending).plus(1).lt(b.stopCol)),
  )

const spanResult = proveSteps(
  spanModel,
  [
    spanModel.law('predicted text and caret stay strictly before stopCol', (s) => s.col.plus(s.pending).lt(s.stopCol)),
    spanModel.law('pending queue depth stays bounded by MAX_PENDING', (s) => s.pending.atMost(MAX_PENDING)),
  ],
  [
    spanNoPrematureCutoff(spanModel),
    spanModel.stepLaw(
      'confirming k chars advances col by k and shrinks pending by k',
      (b, a) => a.col.eq(b.col.plus(b.k)).and(a.pending.eq(b.pending.minus(b.k))),
      (b) => b.op.is('confirm').and(b.k.gt(0)).and(b.k.atMost(b.pending)),
    ),
  ],
)
assert(spanResult.proven && spanResult.checked && !spanResult.assumes, 'echo span capacity laws')

const brokenSpanModel = spanPolicy(true)
const brokenSpan = proveSteps(
  brokenSpanModel,
  [brokenSpanModel.law('pending bounded', (s) => s.pending.atMost(MAX_PENDING))],
  [spanNoPrematureCutoff(brokenSpanModel)],
)
assert(!brokenSpan.proven, 'decaying maxLen variant must be refuted')

// ---------------------------------------------------------------------------
// 2. Suspend barrier, multi-delete drain, and fast prefix promotion
// ---------------------------------------------------------------------------
// Bug A (v0.1.278): `onOutputApplied()` unconditionally set `suspended = false`
// on any output frame when `pending` was empty (including spinner ticks or
// partial echoes while newer unpredicted chars were still in flight), letting
// subsequent keystrokes anchor behind already-typed characters.
// Bug B (v0.1.279): requiring ALL `untracked` chars to finish echoing before
// releasing `suspended` kept prediction off for an entire sentence whenever
// the user deleted words and immediately typed continuously faster than RTT.
// Fix: track both `pendingDeletes` (in-flight backspaces) and `untracked`
// (in-flight printable chars). On the first echoed prefix (`matchedPrefix >= 1`)
// of `untracked`, FIFO guarantees all prior deletes finished: immediately
// promote the remaining suffix (`untracked - matchedPrefix`) into an active
// prediction span (`promoted`) and release `suspended` with zero pause!

const suspendPolicy = (mode: 'fixed' | 'unsafeClear' | 'fullTailOnly' = 'fixed') =>
  rule('echo suspend barrier')
    .inputs({
      op: oneOf(...SUSPEND_OPS),
      promptChanged: bool,
      deleteDelta: nat,
      matchedPrefix: nat,
      canPromote: bool,
    })
    .state({
      suspended: bool.from(false),
      untracked: 0,
      pendingDeletes: 0,
      promoted: 0,
    })
    .step(({op, promptChanged, deleteDelta, matchedPrefix, canPromote, suspended, untracked, pendingDeletes}) => {
      const m = when(matchedPrefix.gt(0).and(matchedPrefix.atMost(untracked)), matchedPrefix, 0)
      const rem = untracked.minus(m)
      const remDel = when(pendingDeletes.gt(deleteDelta), pendingDeletes.minus(deleteDelta), 0)
      const fullMatched = m.gt(0).and(rem.eq(0))
      const partialPromote =
        mode === 'fullTailOnly'
          ? m.gt(0).and(m.eq(0)) // always false in fullTailOnly variant
          : m.gt(0).and(rem.gt(0)).and(canPromote)
      const deleteDone = promptChanged.and(remDel.eq(0))
      const canResume =
        mode === 'unsafeClear'
          ? promptChanged.or(promptChanged.not())
          : when(untracked.eq(0), deleteDone, fullMatched.or(partialPromote))

      const isOut = op.is('output')
      const nextSuspended = op
        .is('control')
        .or(op.is('backspace'))
        .or(op.is('printable').and(suspended))
        .or(isOut.and(suspended).and(canResume.not()))

      const nextUntracked = when(
        op.is('control'),
        0,
        when(
          op.is('printable'),
          when(suspended, min(MAX_PENDING, untracked.plus(1)), 0),
          when(
            isOut,
            when(
              suspended,
              when(
                canResume,
                0,
                when(untracked.gt(0).and(m.gt(0)), mode === 'fullTailOnly' ? untracked : rem, untracked),
              ),
              0,
            ),
            when(
              op.is('idle'),
              0,
              when(op.is('backspace').and(suspended).and(untracked.gt(0)), untracked.minus(1), 0),
            ),
          ),
        ),
      )

      const nextDeletes = when(
        op.is('control'),
        0,
        when(
          op.is('backspace'),
          when(suspended.and(untracked.gt(0)), pendingDeletes, min(MAX_PENDING, pendingDeletes.plus(1))),
          when(
            isOut,
            when(
              suspended,
              when(canResume.or(untracked.gt(0).and(m.gt(0))), 0, when(untracked.eq(0), remDel, pendingDeletes)),
              0,
            ),
            when(op.is('idle'), 0, pendingDeletes),
          ),
        ),
      )

      const nextPromoted = when(isOut.and(suspended).and(partialPromote), rem, 0)

      return {
        suspended: nextSuspended,
        untracked: nextUntracked,
        pendingDeletes: nextDeletes,
        promoted: nextPromoted,
      }
    })

const suspendModel = suspendPolicy('fixed')
const noSpinnerRelease = (m: typeof suspendModel) =>
  m.stepLaw(
    'unrelated output frame never clears suspend',
    (_, a) => a.suspended,
    (b) => b.op.is('output').and(b.suspended).and(b.promptChanged.not()).and(b.matchedPrefix.eq(0)),
  )
const noInFlightRelease = (m: typeof suspendModel) =>
  m.stepLaw(
    'output with zero prefix match never clears suspend while untracked chars are in flight',
    (b, a) => a.suspended.and(a.untracked.eq(b.untracked)),
    (b) => b.op.is('output').and(b.suspended).and(b.untracked.gt(0)).and(b.matchedPrefix.eq(0)),
  )
const fastPrefixPromote = (m: typeof suspendModel) =>
  m.stepLaw(
    'first echoed prefix immediately promotes remaining in-flight suffix into prediction',
    (b, a) =>
      a.suspended
        .not()
        .and(a.untracked.eq(0))
        .and(a.pendingDeletes.eq(0))
        .and(a.promoted.eq(b.untracked.minus(b.matchedPrefix))),
    (b) =>
      b.op
        .is('output')
        .and(b.suspended)
        .and(b.untracked.gt(1))
        .and(b.matchedPrefix.gt(0))
        .and(b.matchedPrefix.lt(b.untracked))
        .and(b.canPromote),
  )

const suspendResult = proveSteps(
  suspendModel,
  [
    suspendModel.law('untracked keystrokes and pending deletes only exist while suspended', (s) =>
      s.suspended.not().implies(s.untracked.eq(0).and(s.pendingDeletes.eq(0))),
    ),
    suspendModel.law('untracked count stays bounded', (s) => s.untracked.atMost(MAX_PENDING)),
    suspendModel.law('pendingDeletes stays bounded', (s) => s.pendingDeletes.atMost(MAX_PENDING)),
    suspendModel.law('promoted suffix stays bounded', (s) => s.promoted.atMost(MAX_PENDING)),
  ],
  [
    noSpinnerRelease(suspendModel),
    noInFlightRelease(suspendModel),
    fastPrefixPromote(suspendModel),
    suspendModel.stepLaw(
      'partial delete drain stays suspended until all pending backspaces land',
      (_, a) => a.suspended.and(a.pendingDeletes.gt(0)),
      (b) => b.op.is('output').and(b.suspended).and(b.untracked.eq(0)).and(b.pendingDeletes.gt(b.deleteDelta)),
    ),
    suspendModel.stepLaw(
      'matching the entire untracked tail releases suspend immediately',
      (_, a) => a.suspended.not().and(a.untracked.eq(0)).and(a.pendingDeletes.eq(0)),
      (b) => b.op.is('output').and(b.suspended).and(b.untracked.gt(0)).and(b.matchedPrefix.eq(b.untracked)),
    ),
    suspendModel.stepLaw(
      'prompt change with all deletes drained releases suspend immediately',
      (_, a) => a.suspended.not().and(a.untracked.eq(0)).and(a.pendingDeletes.eq(0)),
      (b) =>
        b.op
          .is('output')
          .and(b.suspended)
          .and(b.untracked.eq(0))
          .and(b.promptChanged)
          .and(b.pendingDeletes.atMost(b.deleteDelta)),
    ),
    suspendModel.stepLaw(
      'idle burst boundary always recovers from suspend',
      (_, a) => a.suspended.not().and(a.untracked.eq(0)).and(a.pendingDeletes.eq(0)),
      (b) => b.op.is('idle'),
    ),
  ],
)
assert(suspendResult.proven && suspendResult.checked && !suspendResult.assumes, 'echo suspend barrier laws')

const brokenSuspendUnsafe = suspendPolicy('unsafeClear')
const brokenSuspendRes1 = proveSteps(
  brokenSuspendUnsafe,
  [brokenSuspendUnsafe.law('untracked bounded', (s) => s.untracked.atMost(MAX_PENDING))],
  [noInFlightRelease(brokenSuspendUnsafe)],
)
assert(!brokenSuspendRes1.proven, 'unsafe unconditional suspend-clear must be refuted')

const brokenSuspendFullOnly = suspendPolicy('fullTailOnly')
const brokenSuspendRes2 = proveSteps(
  brokenSuspendFullOnly,
  [brokenSuspendFullOnly.law('untracked bounded', (s) => s.untracked.atMost(MAX_PENDING))],
  [fastPrefixPromote(brokenSuspendFullOnly)],
)
assert(!brokenSuspendRes2.proven, 'full-tail-only suspend policy must be refuted')

// ---------------------------------------------------------------------------
// 3. Character confirmation safety (muted autosuggestions & spaces)
// ---------------------------------------------------------------------------
// Bug: Swift OptimisticEcho.swift lacked the `cellMuted` guard in
// `charConfirmedAt`, so dim zsh-autosuggestions / ghost text matching typed
// chars falsely confirmed un-echoed input (placing future anchors behind
// in-flight chars and poisoning emaRttMs < 25ms).

const confirmPolicy = (allowMutedAhead = false) =>
  fun('echo char confirmation')
    .inputs({
      charsEqual: bool,
      isSpace: bool,
      cellMuted: bool,
      sameAsOrig: bool,
      origMuted: bool,
      cursorPast: bool,
    })
    .returns(({charsEqual, isSpace, cellMuted, sameAsOrig, origMuted, cursorPast}) => {
      const trueLit = charsEqual.or(charsEqual.not())
      const falseLit = charsEqual.and(charsEqual.not())
      const ok = when(
        isSpace,
        cursorPast,
        when(
          allowMutedAhead ? falseLit : cellMuted,
          cursorPast,
          when(sameAsOrig, cursorPast.or(cellMuted.not().and(origMuted)), trueLit),
        ),
      )
      return {confirmed: charsEqual.and(ok)}
    })

const confirmModel = confirmPolicy(false)
const noMutedFalseConfirm = (m: typeof confirmModel) =>
  m.law(
    'muted ghost cell ahead of cursor never falsely confirms',
    ({cellMuted, cursorPast}) => [cellMuted, cursorPast.not()],
    ({confirmed}) => confirmed.not(),
  )
const confirmClaims = [
  noMutedFalseConfirm(confirmModel),
  confirmModel.law(
    'blank cell ahead of cursor never falsely confirms space',
    ({isSpace, cursorPast}) => [isSpace, cursorPast.not()],
    ({confirmed}) => confirmed.not(),
  ),
  confirmModel.law(
    'non-muted char matching non-muted orig ahead of cursor never falsely confirms',
    ({sameAsOrig, origMuted, cursorPast}) => [sameAsOrig, origMuted.not(), cursorPast.not()],
    ({confirmed}) => confirmed.not(),
  ),
  confirmModel.law(
    'real non-muted echoed char differing from orig always confirms',
    ({charsEqual, isSpace, cellMuted, sameAsOrig}) => [charsEqual, isSpace.not(), cellMuted.not(), sameAsOrig.not()],
    ({confirmed}) => confirmed,
  ),
  confirmModel.law(
    'mismatched char never confirms',
    ({charsEqual}) => [charsEqual.not()],
    ({confirmed}) => confirmed.not(),
  ),
]
for (const claim of confirmClaims) {
  const res = proveDecision(claim)
  assert(res.proven && res.checked && !res.assumes, claim.name)
}
const brokenConfirm = proveDecision(noMutedFalseConfirm(confirmPolicy(true)))
assert(!brokenConfirm.proven && brokenConfirm.stuck === 'sat', 'missing muted guard must be refuted')

// ---------------------------------------------------------------------------
// 4. Fake-cursor placeholder vs last real typed character
// ---------------------------------------------------------------------------
// Bug: `atIsPlaceholder` treated any non-blank cell under a fake cursor as a
// placeholder whenever `nextBlank` was true, so moving the cursor left onto
// the last real character let prediction overwrite it.

const anchorCellPolicy = (allowNextBlank = false) =>
  fun('echo anchor cell safety')
    .inputs({
      atBlank: bool,
      atMuted: bool,
      wasFakeCursor: bool,
      nextBlank: bool,
      nextMuted: bool,
    })
    .returns(({atBlank, atMuted, wasFakeCursor, nextBlank, nextMuted}) => {
      const nextIsPlaceholderTail = allowNextBlank ? nextBlank.or(nextMuted) : nextBlank.not().and(nextMuted)
      const atIsPlaceholder = atBlank.not().and(atMuted.or(wasFakeCursor.and(nextIsPlaceholderTail)))
      return {
        allowAnchor: atBlank.or(atIsPlaceholder),
      }
    })

const anchorCellModel = anchorCellPolicy(false)
const noOverwriteLastRealChar = (m: typeof anchorCellModel) =>
  m.law(
    'non-muted real char before blank cell is never overwritten under fake cursor',
    ({atBlank, atMuted, nextBlank}) => [atBlank.not(), atMuted.not(), nextBlank],
    ({allowAnchor}) => allowAnchor.not(),
  )
const anchorClaims = [
  noOverwriteLastRealChar(anchorCellModel),
  anchorCellModel.law(
    'blank cell at cursor always allows anchor',
    ({atBlank}) => [atBlank],
    ({allowAnchor}) => allowAnchor,
  ),
  anchorCellModel.law(
    'muted placeholder at cursor always allows anchor',
    ({atMuted}) => [atMuted],
    ({allowAnchor}) => allowAnchor,
  ),
  anchorCellModel.law(
    'fake cursor on first non-muted char of muted placeholder still allows anchor',
    ({wasFakeCursor, nextBlank, nextMuted}) => [wasFakeCursor, nextBlank.not(), nextMuted],
    ({allowAnchor}) => allowAnchor,
  ),
]
for (const claim of anchorClaims) {
  const res = proveDecision(claim)
  assert(res.proven && res.checked && !res.assumes, claim.name)
}
const brokenAnchorCell = proveDecision(noOverwriteLastRealChar(anchorCellPolicy(true)))
assert(!brokenAnchorCell.proven && brokenAnchorCell.stuck === 'sat', 'nextBlank placeholder bug must be refuted')

// ---------------------------------------------------------------------------
// 5. SwiftTerm <-> AgentTerminalView cursor-visibility lockstep sync
// ---------------------------------------------------------------------------
// Bug: SwiftTerm's `ESC c` preserves `termHidden`, while `resetKeys()` reset
// only `viewHidden = false`. Subsequent `CSI ?25l` was a no-op in SwiftTerm
// (already hidden) and never notified `viewHidden`, leaving `viewHidden`
// permanently out of sync with `termHidden`.
// Fix: `reset` emits `CSI ?25h` so both `termHidden` and `viewHidden` clear.

const cursorSyncPolicy = (emitShowOnReset = true) =>
  rule('cursor visibility sync')
    .inputs({
      op: oneOf(...CURSOR_OPS),
    })
    .state({
      termHidden: bool.from(false),
      viewHidden: bool.from(false),
    })
    .step(({op, termHidden, viewHidden}) => {
      // SwiftTerm only notifies the delegate when `termHidden` actually toggles.
      const hideNotifies = op.is('hide').and(termHidden.not())
      const showNotifies = op.is('show').and(termHidden)
      const falseLit = termHidden.and(termHidden.not())
      const resetTerm = emitShowOnReset ? falseLit : termHidden
      const nextTerm = op.is('hide').or(op.is('reset').and(resetTerm))
      const nextView = hideNotifies.or(showNotifies.not().and(op.is('reset').not()).and(viewHidden))
      return {termHidden: nextTerm, viewHidden: nextView}
    })

const cursorSyncModel = cursorSyncPolicy(true)
const cursorSyncResult = proveSteps(
  cursorSyncModel,
  [
    cursorSyncModel.law('view cursorHidden always matches terminal cursorHidden', (s) =>
      s.viewHidden.and(s.termHidden).or(s.viewHidden.not().and(s.termHidden.not())),
    ),
  ],
  [],
)
assert(cursorSyncResult.proven && cursorSyncResult.checked && !cursorSyncResult.assumes, 'cursor visibility sync law')

const brokenCursorModel = cursorSyncPolicy(false)
const brokenCursorSync = proveSteps(
  brokenCursorModel,
  [
    brokenCursorModel.law('view matches term', (s) =>
      s.viewHidden.and(s.termHidden).or(s.viewHidden.not().and(s.termHidden.not())),
    ),
  ],
  [],
)
assert(!brokenCursorSync.proven, 'reset without ?25h must be refuted')

// ---------------------------------------------------------------------------
// 6. Progress-aware adaptive watchdog & remote RTT burst re-probing
// ---------------------------------------------------------------------------
// Bug: Swift used a fixed 1200ms watchdog from `oldest` (ignoring echo
// progress), and refused to re-probe fast-skipped remote links for 10s (and
// skipped probes on leading spaces).

const watchdogPolicy = (ignoreProgress = false) =>
  fun('echo watchdog deadline')
    .inputs({
      oldest: nat,
      lastProgress: nat,
      now: nat,
      echoBudget: nat,
    })
    .returns(({oldest, lastProgress, now, echoBudget}) => {
      const triple = echoBudget.plus(echoBudget).plus(echoBudget)
      const budget = min(WATCHDOG_MAX_MS, max(WATCHDOG_MIN_MS, triple))
      const progressBase = ignoreProgress ? oldest : max(oldest, lastProgress)
      const deadline = min(progressBase.plus(budget), oldest.plus(MAX_SPAN_AGE_MS))
      return {
        expired: now.atLeast(deadline),
        deadline,
      }
    })

const watchdogModel = watchdogPolicy(false)
const noFalseTimeoutDuringProgress = (m: typeof watchdogModel) =>
  m.law(
    'active progress within budget and max span age never triggers watchdog',
    ({oldest, lastProgress, now}) => [
      lastProgress.atLeast(oldest),
      now.atLeast(lastProgress),
      now.lt(lastProgress.plus(WATCHDOG_MIN_MS)),
      now.lt(oldest.plus(MAX_SPAN_AGE_MS)),
    ],
    ({expired}) => expired.not(),
  )
const watchdogClaims = [
  noFalseTimeoutDuringProgress(watchdogModel),
  watchdogModel.law(
    'hard max span age always expires watchdog',
    ({oldest, now}) => [now.atLeast(oldest.plus(MAX_SPAN_AGE_MS))],
    ({expired}) => expired,
  ),
  watchdogModel.law(
    'stall past WATCHDOG_MAX_MS always expires watchdog',
    ({oldest, lastProgress, now}) => [
      lastProgress.atLeast(oldest),
      now.atLeast(lastProgress.plus(WATCHDOG_MAX_MS)),
    ],
    ({expired}) => expired,
  ),
]
for (const claim of watchdogClaims) {
  const res = proveDecision(claim)
  assert(res.proven && res.checked && !res.assumes, claim.name)
}
const brokenWatchdog = proveDecision(noFalseTimeoutDuringProgress(watchdogPolicy(true)))
assert(!brokenWatchdog.proven && brokenWatchdog.stuck === 'sat', 'progress-blind watchdog must be refuted')

const probePolicy = (requireStaleAndNoSpace = false) =>
  rule('echo silent probe arming')
    .inputs({
      burstStart: bool,
      rttStale: bool,
      isSpace: bool,
      hasActiveProbe: bool,
      canPredict: bool,
    })
    .state({
      probePending: bool.from(false),
      armed: bool.from(false),
    })
    .step(({burstStart, rttStale, isSpace, hasActiveProbe, canPredict, probePending}) => {
      const wantProbe = requireStaleAndNoSpace ? burstStart.and(rttStale) : burstStart
      const nextPending = canPredict
        .not()
        .and(isSpace)
        .and(wantProbe.or(probePending))
      const trigger = requireStaleAndNoSpace
        ? wantProbe.and(isSpace.not()).and(hasActiveProbe.not())
        : wantProbe.or(probePending).and(isSpace.not()).and(hasActiveProbe.not())
      return {
        probePending: nextPending,
        armed: canPredict.not().and(trigger),
      }
    })

const probeModel = probePolicy(false)
const probesFreshBurstEvenNotStale = (m: typeof probeModel) =>
  m.stepLaw(
    'non-space burst start arms a probe even before rttStale expires',
    (_, a) => a.armed,
    (b) => b.canPredict.not().and(b.burstStart).and(b.isSpace.not()).and(b.hasActiveProbe.not()),
  )
const probeResult = proveSteps(
  probeModel,
  [probeModel.law('cannot simultaneously arm probe and keep probePending', (s) => s.armed.and(s.probePending).not())],
  [
    probesFreshBurstEvenNotStale(probeModel),
    probeModel.stepLaw(
      'leading space defers probe to the next non-space keystroke',
      (_, a) => a.probePending.and(a.armed.not()),
      (b) => b.canPredict.not().and(b.burstStart).and(b.isSpace),
    ),
    probeModel.stepLaw(
      'non-space after leading space consumes probePending and arms probe',
      (_, a) => a.armed.and(a.probePending.not()),
      (b) => b.canPredict.not().and(b.probePending).and(b.isSpace.not()).and(b.hasActiveProbe.not()),
    ),
  ],
)
assert(probeResult.proven && probeResult.checked && !probeResult.assumes, 'echo silent probe laws')

const brokenProbeModel = probePolicy(true)
const brokenProbe = proveSteps(
  brokenProbeModel,
  [brokenProbeModel.law('no conflict', (s) => s.armed.and(s.probePending).not())],
  [probesFreshBurstEvenNotStale(brokenProbeModel)],
)
assert(!brokenProbe.proven, 'stale-only probe policy must be refuted')

// ---------------------------------------------------------------------------
// 7. Bidirectional optimistic editing (instant backspace + delete-then-retype)
// ---------------------------------------------------------------------------
// Bug (v0.1.280): pressing Backspace once `pending` was empty entered
// `suspended` and waited a full RTT before visually erasing confirmed chars.
// Holding Backspace or deleting-then-retyping on distant machines lagged.
// Fix: track in-flight optimistic deletes (`deleted`) directly on the active
// span, with `editCol = col - deleted` and `caretCol = editCol + pending`:
//   - Backspace pops `pending` first, then increments `deleted` down to
//     `minCol` (prompt boundary), visually erasing confirmed chars at 0ms.
//   - Typing while `deleted > 0` appends to `pending` immediately at 0ms.
//   - Partial delete echoes shrink `col` and `deleted` equally so `editCol`
//     and `caretCol` stay completely stationary (zero flicker/jump).
//   - Coalesced delete+retype echoes require anti-aliasing proof (`hasProof`:
//     cursor passed `col` or a cell in `[editCol, col)` changed) before
//     clearing `deleted`, preventing partial deletes from falsely confirming
//     identical retyped prefixes.

const bidirPolicy = (mode: 'fixed' | 'allowPromptErase' | 'blindCoalesced' | 'suspendOnDelete' = 'fixed') =>
  rule('echo bidirectional edit')
    .inputs({
      op: oneOf(...BIDIR_OPS),
      k: nat,
      hasProof: bool,
    })
    .state({
      col: 20,
      minCol: 4,
      stopCol: 120,
      deleted: 0,
      pending: 0,
    })
    .step(({op, k, hasProof, col, minCol, stopCol, deleted, pending}) => {
      const editCol = col.minus(deleted)
      const canDeleteConfirmed =
        mode === 'suspendOnDelete'
          ? deleted.lt(0) // always false
          : mode === 'allowPromptErase'
            ? deleted.lt(MAX_PENDING).and(editCol.gt(0))
            : deleted.lt(MAX_PENDING).and(editCol.gt(minCol))
      const canAppend = pending.lt(MAX_PENDING).and(editCol.plus(pending).plus(1).lt(stopCol))

      const delK = when(deleted.gt(0).and(k.gt(0)).and(k.atMost(deleted)), k, 0)
      const fwdK = when(deleted.eq(0).and(k.gt(0)).and(k.atMost(pending)), k, 0)
      const coalProofOk = mode === 'blindCoalesced' ? hasProof.or(hasProof.not()) : hasProof
      const coalK = when(deleted.gt(0).and(k.gt(0)).and(k.atMost(pending)).and(coalProofOk), k, 0)

      const nextCol = when(
        op.is('confirmDelete'),
        col.minus(delK),
        when(
          op.is('confirmCoalesced').and(coalK.gt(0)),
          editCol.plus(coalK),
          when(op.is('confirmForward'), col.plus(fwdK), col),
        ),
      )

      const nextDeleted = when(
        op.is('backspace'),
        when(pending.eq(0).and(canDeleteConfirmed), deleted.plus(1), deleted),
        when(
          op.is('confirmDelete'),
          deleted.minus(delK),
          when(op.is('confirmCoalesced').and(coalK.gt(0)), 0, deleted),
        ),
      )

      const nextPending = when(
        op.is('backspace'),
        when(pending.gt(0), pending.minus(1), 0),
        when(
          op.is('append'),
          when(canAppend, pending.plus(1), pending),
          when(
            op.is('confirmCoalesced').and(coalK.gt(0)),
            pending.minus(coalK),
            when(op.is('confirmForward'), pending.minus(fwdK), pending),
          ),
        ),
      )

      return {
        col: nextCol,
        minCol,
        stopCol,
        deleted: nextDeleted,
        pending: nextPending,
      }
    })

const bidirModel = bidirPolicy('fixed')
const bidirPromptSafe = (m: typeof bidirModel) =>
  m.law('optimistic delete never crosses minCol prompt boundary', (s) => s.col.atLeast(s.minCol.plus(s.deleted)))
const bidirInstantDelete = (m: typeof bidirModel) =>
  m.stepLaw(
    'backspace on confirmed text immediately increments deleted without waiting',
    (b, a) => a.deleted.eq(b.deleted.plus(1)).and(a.col.eq(b.col)).and(a.pending.eq(0)),
    (b) =>
      b.op
        .is('backspace')
        .and(b.pending.eq(0))
        .and(b.deleted.lt(MAX_PENDING))
        .and(b.col.gt(b.minCol.plus(b.deleted))),
  )
const bidirAntiAliasing = (m: typeof bidirModel) =>
  m.stepLaw(
    'unproven coalesced match never clears deleted count',
    (b, a) => a.deleted.eq(b.deleted).and(a.col.eq(b.col)).and(a.pending.eq(b.pending)),
    (b) => b.op.is('confirmCoalesced').and(b.deleted.gt(0)).and(b.hasProof.not()),
  )

const bidirResult = proveSteps(
  bidirModel,
  [
    bidirPromptSafe(bidirModel),
    bidirModel.law('predicted caret stays strictly before stopCol', (s) =>
      s.col.minus(s.deleted).plus(s.pending).lt(s.stopCol),
    ),
    bidirModel.law('deleted count stays bounded by MAX_PENDING', (s) => s.deleted.atMost(MAX_PENDING)),
    bidirModel.law('pending count stays bounded by MAX_PENDING', (s) => s.pending.atMost(MAX_PENDING)),
    bidirModel.law('confirmed cursor stays strictly before stopCol', (s) => s.col.lt(s.stopCol)),
  ],
  [
    bidirInstantDelete(bidirModel),
    bidirAntiAliasing(bidirModel),
    bidirModel.stepLaw(
      'backspace at minCol prompt wall never crosses minCol',
      (b, a) => a.deleted.eq(b.deleted).and(a.col.eq(b.col)),
      (b) => b.op.is('backspace').and(b.pending.eq(0)).and(b.col.eq(b.minCol.plus(b.deleted))),
    ),
    bidirModel.stepLaw(
      'typing while deletes are in flight appends immediately at 0ms',
      (b, a) => a.pending.eq(b.pending.plus(1)).and(a.deleted.eq(b.deleted)),
      (b) =>
        b.op
          .is('append')
          .and(b.deleted.gt(0))
          .and(b.pending.lt(MAX_PENDING))
          .and(b.col.minus(b.deleted).plus(b.pending).plus(1).lt(b.stopCol)),
    ),
    bidirModel.stepLaw(
      'delete confirmation keeps both editCol and caretCol stationary',
      (b, a) =>
        a.col
          .minus(a.deleted)
          .eq(b.col.minus(b.deleted))
          .and(a.col.minus(a.deleted).plus(a.pending).eq(b.col.minus(b.deleted).plus(b.pending))),
      (b) => b.op.is('confirmDelete').and(b.deleted.gt(0)).and(b.k.gt(0)).and(b.k.atMost(b.deleted)),
    ),
    bidirModel.stepLaw(
      'proven coalesced delete+retype clears deleted and keeps caretCol stationary',
      (b, a) =>
        a.deleted
          .eq(0)
          .and(a.pending.eq(b.pending.minus(b.k)))
          .and(a.col.plus(a.pending).eq(b.col.minus(b.deleted).plus(b.pending))),
      (b) =>
        b.op
          .is('confirmCoalesced')
          .and(b.deleted.gt(0))
          .and(b.k.gt(0))
          .and(b.k.atMost(b.pending))
          .and(b.hasProof),
    ),
  ],
)
assert(bidirResult.proven && bidirResult.checked && !bidirResult.assumes, 'echo bidirectional edit laws')

const brokenBidirPrompt = bidirPolicy('allowPromptErase')
assert(
  !proveSteps(brokenBidirPrompt, [bidirPromptSafe(brokenBidirPrompt)], []).proven,
  'prompt-erasing backspace must be refuted',
)
const brokenBidirAlias = bidirPolicy('blindCoalesced')
assert(
  !proveSteps(brokenBidirAlias, [bidirPromptSafe(brokenBidirAlias)], [bidirAntiAliasing(brokenBidirAlias)]).proven,
  'unproven coalesced confirm must be refuted',
)
const brokenBidirSuspend = bidirPolicy('suspendOnDelete')
assert(
  !proveSteps(brokenBidirSuspend, [bidirPromptSafe(brokenBidirSuspend)], [bidirInstantDelete(brokenBidirSuspend)])
    .proven,
  'suspend-on-delete policy must be refuted',
)

// Overlay coverage: must mask both deleted cells + stale remote caret AND
// predicted text + optimistic caret, while never overflowing stopCol.
const overlayCoveragePolicy = (forwardOnlyClear = false) =>
  fun('echo overlay coverage')
    .inputs({
      col: nat,
      deleted: nat,
      pending: nat,
      placeholderCols: nat,
      stopCol: nat,
    })
    .returns(({col, deleted, pending, placeholderCols, stopCol}) => {
      const editCol = col.minus(deleted)
      const avail = stopCol.minus(editCol)
      const raw = forwardOnlyClear
        ? max(pending.plus(1), placeholderCols)
        : max(max(pending.plus(1), deleted.plus(1)), deleted.plus(placeholderCols))
      const clearCols = min(avail, raw)
      return {editCol, clearCols}
    })

const overlayModel = overlayCoveragePolicy(false)
const coversStaleRemoteCaret = (m: typeof overlayModel) =>
  m.law(
    'overlay always masks every deleted cell and the stale remote caret at col',
    ({col, deleted, stopCol}) => [deleted.atMost(col), col.lt(stopCol)],
    ({editCol, clearCols}, {col}) => editCol.plus(clearCols).atLeast(col.plus(1)),
  )
const overlayClaims = [
  coversStaleRemoteCaret(overlayModel),
  overlayModel.law(
    'overlay never overflows stopCol',
    ({col, deleted, stopCol}) => [deleted.atMost(col), col.lt(stopCol)],
    ({editCol, clearCols}, {stopCol}) => editCol.plus(clearCols).atMost(stopCol),
  ),
  overlayModel.law(
    'overlay always covers all predicted chars and the optimistic caret',
    ({col, deleted, pending, stopCol}) => [deleted.atMost(col), col.minus(deleted).plus(pending).lt(stopCol)],
    ({editCol, clearCols}, {pending}) => editCol.plus(clearCols).atLeast(editCol.plus(pending).plus(1)),
  ),
]
for (const claim of overlayClaims) {
  const res = proveDecision(claim)
  assert(res.proven && res.checked && !res.assumes, claim.name)
}
const brokenOverlay = proveDecision(coversStaleRemoteCaret(overlayCoveragePolicy(true)))
assert(!brokenOverlay.proven && brokenOverlay.stuck === 'sat', 'forward-only clearCols must be refuted')

console.log(
  'optimistic-echo laws proven: span capacity, suspend barrier + fast prefix promotion, char confirmation, anchor cell safety, cursor sync, watchdog progress, probe arming, bidirectional optimistic delete + overlay coverage (all 12 buggy variants refuted)',
)
