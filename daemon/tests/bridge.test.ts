import {expect, test} from 'bun:test'
import {sourceHash} from '../policies/embed.ts'
import {sourceHash as embedded, policyBytes, admissionReport} from '../policies/bridge.generated.ts'

test('workflow uses the current native rules', () => {
  expect(embedded).toBe(sourceHash())
  const wasm = new WebAssembly.Module(Buffer.from(policyBytes, 'base64'))
  expect(WebAssembly.Module.imports(wasm)).toEqual([])
  const admit = new WebAssembly.Instance(wasm).exports.admit
  if (typeof admit !== 'function') throw Error('Missing admission export')
  expect(admissionReport.laws.length).toBeGreaterThan(0)
  expect(admissionReport.laws.every(l => l.checked && l.proven)).toBe(true)
  expect(admissionReport.outputs.length).toBe(64)
  for (const [mask, allowed] of admissionReport.outputs.entries()) {
    expect(admit(...[1,2,4,8,16,32].map(bit => Number(!!(mask & bit))))).toBe(Number(allowed))
  }
})

test('browser preparation requires control and a grant for existing profiles', async () => {
  const {admit} = await import('../../workflow/admission.ts')
  const call = {approved: true, observing: false, read: false, used: 0, limit: 1, profile: false, needsProfile: true}
  expect(admit(call).allow).toBe(false)
  expect(admit({...call, profile: true}).allow).toBe(true)
  expect(admit({...call, needsProfile: false}).allow).toBe(true)
  expect(admit({...call, profile: true, observing: true}).allow).toBe(false)
})
