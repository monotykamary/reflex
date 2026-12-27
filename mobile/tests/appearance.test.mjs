import test from 'node:test'
import assert from 'node:assert/strict'
import {themeSwatch} from '../../frontend/src/terminalThemes.ts'
import {profileColors, profileName} from '../src/appearance.ts'

test('Auto previews the current light or dark terminal, fixed themes stay unchanged', () => {
  assert.deepEqual(themeSwatch('Auto', false), ['#e1e2e7', '#2e7de9'])
  assert.deepEqual(themeSwatch('Auto', true), ['#1a1b26', '#7aa2f7'])
  for (const dark of [false, true]) {
    assert.deepEqual(themeSwatch('Dracula', dark), ['#282a36', '#bd93f9'])
    assert.deepEqual(themeSwatch('GitHub Light', dark), ['#ffffff', '#0969da'])
  }
})

test('profile suffixes include both brackets and are never duplicated', () => {
  assert.deepEqual(profileName('agy[mono]'), {harness: 'agy', suffix: '[mono]'})
  assert.deepEqual(profileName('codex', 'tom'), {harness: 'codex', suffix: '[tom]'})
  assert.deepEqual(profileName('codex[tom]', 'tom'), profileName('codex', 'tom'))
  assert.equal(profileName('claude').suffix, '')
})

test('usage bars use the web harness tint and text blends with the current ink', () => {
  assert.deepEqual(profileColors('agy', false), {tint: '#4285f5', text: '#3b74d4'})
  assert.deepEqual(profileColors('codex', true), {tint: '#6b73fa', text: '#7f86f9'})
  assert.equal(profileColors('claude', true).tint, '#d97857')
})
