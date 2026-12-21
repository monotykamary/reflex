// Compare warmed, synchronous permission decisions including the Bun/Wasm boundary.
import {gate} from '../laws/gate-decision.ts'
import {runGate} from '../src/policies.ts'

const reference = gate.compiled()
const inputs = Array.from({length: 1024}, (_, x) => {
  const bit = (n: number) => !!((x * 71237) & (1 << n))
  return {
    mode: (['off', 'intent', 'harmless'] as const)[x % 3]!,
    away: bit(0), shadow: bit(1), vetoed: bit(2), hardNever: bit(3), truncated: bit(4),
    isPermPrompt: bit(5), hasOneTimeYes: bit(6), unrestricted: bit(7), jevOk: bit(8),
    permOk: bit(9), harmlessOk: bit(10), catastrophicSafe: bit(11), catastrophicHard: bit(12),
    judgmentSafe: bit(13), judgmentDeferOk: bit(14), underCap: bit(15), sameCmd: bit(16),
  }
})
const calls = 20000
function sample(run: typeof runGate) {
  let checksum = 0
  const start = performance.now()
  for (let n = 0; n < calls; n++) {
    const r = run(inputs[n % inputs.length]!)
    checksum += r.approve ? 1 : r.rejectHard ? 2 : 0
  }
  return {elapsed: performance.now() - start, checksum}
}
const ts: number[] = [], rust: number[] = []
for (let n = 0; n < 8; n++) {
  const a = sample(reference), b = sample(runGate)
  if (a.checksum !== b.checksum) throw Error('Divergent policy results')
  if (n) { ts.push(a.elapsed); rust.push(b.elapsed) }
}
const median = (xs: number[]) => xs.sort((a,b) => a-b)[3]!.toFixed(2)
console.log(`Median of 7 warm runs of ${calls} decisions, TypeScript ${median(ts)} ms, Rust/Wasm ${median(rust)} ms`)
