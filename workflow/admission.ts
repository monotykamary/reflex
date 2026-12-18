// Both the decision and the checked law reports come from the native Rust crate.
import {admissionReport, policyBytes, sourceHash} from '../daemon/policies/bridge.generated.ts'

const mod = new WebAssembly.Module(Buffer.from(policyBytes, 'base64'))
const exported = new WebAssembly.Instance(mod).exports.admit
if (typeof exported !== 'function' || exported.length !== 6) throw Error('Invalid admission bridge')
const check = exported as (...args: boolean[]) => number
type Call = {approved: boolean; observing: boolean; read: boolean; profile: boolean; needsProfile: boolean; used: number; limit: number}
export const admit = (i: Call) => ({allow: check(i.approved, i.observing, i.read, i.used < i.limit, i.profile, i.needsProfile) === 1})

export const admissionProof = {
  name: 'Reflex desktop admission',
  digest: sourceHash,
  laws: admissionReport.laws,
  allProven: admissionReport.laws.every(l => l.proven && l.checked),
}
