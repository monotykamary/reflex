import {parseAskDirectives} from '../src/askModel'
import {expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const script = readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8')
function section(start: string, end: string) {
  const from = script.indexOf(start)
  const to = script.indexOf(end, from)
  if (from < 0 || to < 0) throw new Error(start)
  return script.slice(from, to)
}

test('machine-first slash choices use the destination and either directive order sends the same profile', async () => {
  const ctx = {
    ui: {parseAskDirectives},
    DEFAULT_HARNESS_CHOICES: ['agy'], serverConfig: {harness: 'agy[local]', choices: ['agy[local]']},
    api: async (_: string, {machine}: {machine: string}) => ({ok: true, names: machine === 'workbench' ? ['agy[mono]', 'agy[tom]'] : []}),
    askMachine: '', askHarness: '', askPickerMode: '', askAcTrigger: null, selectedNewMachine: '',
    resolveDirectiveMachine: (name: string) => name,
    $: () => ({value: '@workbench /agy'}),
  }
  runInNewContext(section('function splitHarnessSpec(', 'function effectiveDefaultMachineScope(') +
    section('function parseAskDirectives(', 'function resolveAskPayload(') +
    section('function resolveAskPayload(', '\n  }\n') + '\n}\n' +
    section('function buildHarnessAcItems(', 'function renderAskAutocomplete('), ctx)
  const choices = () => runInNewContext("buildHarnessAcItems('agy').map(i => i.value)", ctx)
  expect(choices()).toEqual(['agy'])
  await Promise.resolve()
  expect(choices()).toEqual(['agy', 'agy[mono]', 'agy[tom]'])
  expect(runInNewContext("harnessChoicesOn('mini')", ctx)).toEqual(['agy'])
  for (const text of ['@workbench /agy[tom] hello', '/agy[tom] @workbench hello']) {
    expect(runInNewContext(`resolveAskPayload('${text}').payload`, ctx)).toEqual({machine: 'workbench', harness: 'agy', profile: 'tom', text: 'hello'})
  }
})
