import {bool, fun} from 'gdp-wired'

// A terminal status alone never authorizes a card. Permission evidence
// overrides question-like wording. The proof suite checks this model against the embedded Rust decision.
export const promptVisibility = fun('gate prompt visibility')
  .inputs({permission: bool, recognized: bool, evaluating: bool, question: bool, escalated: bool, queued: bool})
  .returns(({permission, recognized, evaluating, question, escalated, queued}) => ({
    visible: queued.not().and(permission.and(recognized).and(evaluating.not()).and(escalated).or(permission.not().and(question))),
  }))

// AGY counts logical diff lines, not physical terminal rows. A continuation
// never supplies a missing addition/removal or repairs an omitted chunk.
export const agyDiff = fun('AGY diff evidence')
  .inputs({header: bool, changed: bool, countsMatch: bool, wrapped: bool, aligned: bool, omitted: bool})
  .returns(i => ({
    complete: i.header.and(i.changed).and(i.countsMatch).and(i.omitted.not())
      .and(i.wrapped.not().or(i.aligned)),
  }))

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

// Remote hook forwarding: only bridge owned, connected remote machines that do
// not run their own local Reflex gate, and only while Permission Guard is on.
export const remoteBridgePolicy = fun('remote hook bridge eligibility')
  .inputs({owned: bool, connected: bool, modeOff: bool, localGate: bool})
  .returns(({owned, connected, modeOff, localGate}) => ({
    bridge: owned.and(connected).and(modeOff.not()).and(localGate.not()),
  }))

// Never accept a forwarded remote hook with a spoofed/cross-machine pane,
// malformed request id, unknown harness, or on an unowned machine.
export const remoteHookPolicy = fun('remote hook acceptance')
  .inputs({owned: bool, modeOff: bool, validId: bool, validPane: bool, validHarness: bool})
  .returns(({owned, modeOff, validId, validPane, validHarness}) => ({
    accept: owned.and(modeOff.not()).and(validId).and(validPane).and(validHarness),
  }))
