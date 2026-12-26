import assert from 'node:assert/strict'
import test from 'node:test'
import {machineChoices, visibleCandidates} from '../src/draft.ts'
import {parseAskDirectives} from '../../frontend/src/askModel.ts'
import {harnesses} from '../../frontend/src/harnesses.generated.ts'

test('machine shortcuts filter and deduplicate without consuming literal mentions', () => {
  const names = ['local', 'mini1', 'mini2', 'mini2']
  assert.deepEqual(machineChoices('@MINI', names), ['mini1', 'mini2'])
  assert.deepEqual(machineChoices('@this', names), ['local'])
  assert.deepEqual(machineChoices('look at @mini', names), [])
  assert.deepEqual(machineChoices('@mini check build', names), [])
  assert.deepEqual(machineChoices('hello', names, true), ['', 'local', 'mini1', 'mini2'])
})

test('only show destinations for the current editable draft', () => {
  const candidates = [{id: '0', title: 'mini1'}]
  const state = {text: 'fix', candidates}
  assert.deepEqual(visibleCandidates(state, 'fix', false), candidates)
  assert.deepEqual(visibleCandidates(state, 'fix UI', false), [])
  assert.deepEqual(visibleCandidates(state, 'fix', true), [])
  assert.deepEqual(visibleCandidates({...state, sending: true}, 'fix', false), [])
})

test('mobile and web preserve the profile and machine in either order', () => {
  for (const prefix of ['/agy[tom] @mini2', '@mini2 /agy[tom]']) {
    assert.deepEqual(parseAskDirectives(prefix + ' check\nstatus', harnesses), {
      text: 'check\nstatus',
      harness: 'agy',
      profile: 'tom',
      machine: 'mini2',
    })
  }
  assert.equal(parseAskDirectives('/tmp hello', harnesses).text, '/tmp hello')
  assert.equal(parseAskDirectives('@mini /codex', harnesses).text, '')
})
