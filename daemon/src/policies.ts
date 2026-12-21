// The Rust exports accept only predicates. Keep JS numbers (including epoch
// milliseconds) on this side of the ABI to avoid narrowing them to i32.
import {policyBytes} from './policies.generated.ts'
const module = new WebAssembly.Module(Buffer.from(policyBytes, 'base64'))
const wasm = new WebAssembly.Instance(module).exports
function decision(name: string, arity: number) {
  const fn = wasm[name]
  if (typeof fn !== 'function' || fn.length !== arity) throw Error('Invalid policy export: ' + name)
  return fn as (...args: boolean[]) => number
}

const gate = decision('gate', 19)
const visible = decision('visible', 6)
const diff = decision('diff', 6)
const review = decision('review', 8)
const answer = decision('answer', 7)
const bridge = decision('bridge', 4)
const hook = decision('hook', 5)
const tier = decision('tier', 4)
const order = decision('order', 4)
const batch = decision('batch', 2)
const admission = decision('admit', 4)
const ownership = decision('ownership', 5)

type Flags<K extends string> = Record<K, boolean>
export function runGate(i: {mode: 'off' | 'harmless' | 'intent'} & Flags<
  'away' | 'shadow' | 'vetoed' | 'hardNever' | 'truncated' | 'isPermPrompt' | 'hasOneTimeYes' |
  'unrestricted' | 'jevOk' | 'permOk' | 'harmlessOk' | 'catastrophicSafe' | 'catastrophicHard' |
  'judgmentSafe' | 'judgmentDeferOk' | 'underCap' | 'sameCmd'>) {
  const result = gate(i.mode === 'harmless', i.mode === 'intent', i.away, i.shadow, i.vetoed,
    i.hardNever, i.truncated, i.isPermPrompt, i.hasOneTimeYes, i.unrestricted, i.jevOk,
    i.permOk, i.harmlessOk, i.catastrophicSafe, i.catastrophicHard, i.judgmentSafe,
    i.judgmentDeferOk, i.underCap, i.sameCmd)
  return {approve: result === 1, rejectHard: result === 2, defer: false, ask: result !== 1 && result !== 2}
}

export function showPrompt(i: Flags<'permission' | 'recognized' | 'evaluating' | 'question' | 'escalated' | 'queued'>) {
  return {visible: !!visible(i.permission, i.recognized, i.evaluating, i.question, i.escalated, i.queued)}
}
export function inspectAgyDiff(i: Flags<'header' | 'changed' | 'countsMatch' | 'wrapped' | 'aligned' | 'omitted'>) {
  return {complete: !!diff(i.header, i.changed, i.countsMatch, i.wrapped, i.aligned, i.omitted)}
}
export function reviewAgy(i: Flags<'focused' | 'choices' | 'run' | 'edit' | 'intent' | 'clipped' | 'local' | 'newFile'>) {
  const r = review(i.focused, i.choices, i.run, i.edit, i.intent, i.clipped, i.local, i.newFile)
  return {concrete: !!(r & 1), recover: !!(r & 2)}
}
export function decideClaudeAnswer(i: Flags<'same' | 'clipped' | 'menu' | 'draft' | 'manual' | 'first' | 'sent'>) {
  const r = answer(i.same, i.clipped, i.menu, i.draft, i.manual, i.first, i.sent)
  return {press: !!(r & 1), stash: !!(r & 2)}
}
export function canBridgeRemoteMachine(i: Flags<'owned' | 'connected' | 'modeOff' | 'localGate'>) {
  return {bridge: !!bridge(i.owned, i.connected, i.modeOff, i.localGate)}
}
export function canAcceptRemoteHook(i: Flags<'owned' | 'modeOff' | 'validId' | 'validPane' | 'validHarness'>) {
  return {accept: !!hook(i.owned, i.modeOff, i.validId, i.validPane, i.validHarness)}
}
export function classifyPost(i: Flags<'open' | 'read' | 'snoozed' | 'actionable'>) {
  const r = tier(i.open, i.read, i.snoozed, i.actionable)
  return {needsAnswer: !!(r & 1), priority: !!(r & 2)}
}
type Ranked = {priority: boolean; updatedAt: number}
export function comparePosts(a: Ranked, b: Ranked) {
  const r = order(a.priority, b.priority, a.updatedAt > b.updatedAt, a.updatedAt < b.updatedAt)
  return (r & 1) - (r >> 1)
}
export function decideBatch(i: {requested: number; verified: number; sameTarget: boolean}) {
  return {send: !!batch(i.sameTarget, i.requested === i.verified)}
}
export function admit(i: {approved: boolean; observing: boolean; read: boolean; used: number; limit: number}) {
  return {allow: !!admission(i.approved, i.observing, i.read, i.used < i.limit)}
}
export function newClaim() {
  let busy = false
  let launched = false
  return (request: boolean, connected = false, live = false) => {
    const r = ownership(request, live, connected, busy, launched)
    busy = !!(r & 4)
    launched = !!(r & 8)
    return {claim: r & 1, launch: (r >> 1) & 1}
  }
}
