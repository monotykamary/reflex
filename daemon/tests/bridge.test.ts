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
  expect(admissionReport.outputs.length).toBe(16)
  for (const [mask, allowed] of admissionReport.outputs.entries()) {
    expect(admit(...[1,2,4,8].map(bit => Number(!!(mask & bit))))).toBe(Number(allowed))
  }
})
