// Ported from daemon/tests/{asks,sent,machines,harness}.bend: the same cases,
// printed the same way, held to what the Bend daemon printed for them
// (tests/golden/*.txt, captured from the Bend binaries before the port).

import {expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import * as Core from '../src/core.ts'
import * as Ix from '../src/folders.ts'
import * as Herdr from '../src/herdr.ts'
import type {Agent, Folder, Opt} from '../src/model.ts'
import {actionJson, emptyState} from '../src/model.ts'
import * as P from '../src/past.ts'
import * as R from '../src/route.ts'

const golden = (name: string) => readFileSync(new URL(`./golden/${name}.txt`, import.meta.url), 'utf8')

test('Claude queued input cannot offer arrow choices or revive a stale menu', () => {
  const draft = '❯ <hc from="peer">Please review\n  documents/handoff.md</hc>\n  └ Queued · ctrl+enter to send now'
  expect(Core.options(draft, 'p')).toEqual([])
  const stale = '❯ 1. Yes\n  2. No\n────────────\n' + draft
  expect(Core.options(stale, 'p')).toEqual([])
  const question = '\n\nWhich adapter?\n❯ SQLite\n  Postgres'
  expect(Core.options(stale + question, 'p').map(o => o.label)).toEqual(['SQLite', 'Postgres'])
})

// Which answers Reflex reads off a blocked agent's screen (Core.options), on
// screens captured from Claude Code: an arrow menu, a multi-select, the
// review step, and an idle prompt that must offer nothing.
test('asks: the answers read off captured Claude Code screens', () => {
  const show = (xs: Opt[]) => xs.map((o) => '  ' + o.key + ' ' + o.label + '  =>  ' + actionJson(o.action) + '\n').join('')
  const trust =
    " Quick safety check: Is this a project you created or one you trust?\n\n Claude Code'll be able to read, edit, and execute files here.\n\n Security guide\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel"
  const multi =
    '←  ☒ Season  ☐ Fruits  ✔ Submit  →\n\nWhich fruits do you like?\n\n❯ 1. [✔] Apple\n         Crisp and sweet.\n  2. [ ] Banana\n         Soft.\n  3. [ ] Cherry\n  4. [ ] Type something\n     Submit\n──────\n  5. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel'
  const review = 'Review your answers\n\n ● What is your favorite season?\n   → Autumn\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel'
  const idle = '⏺ Red\n\n✻ Brewed for 7s\n\n──────────────\n❯ \n──────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)'
  const below = 'Pick one\n\n   Alpha\n   Beta\n ❯ Gamma\n   Delta\n'
  const out = [
    'trust:\n' + show(Core.options(trust, 'p')),
    'multi:\n' + show(Core.options(multi, 'p')),
    'review:\n' + show(Core.options(review, 'p')),
    'idle:\n' + show(Core.options(idle, 'p')),
    'below:\n' + show(Core.options(below, 'p')),
  ]
  expect(out.map((l) => l + '\n').join('')).toBe(golden('asks'))
})

test('asks: active permission prompt wins over earlier scrollback prose and stale prompts', () => {
  // Exact failure mode: earlier markdown numbered list (1-3) above a 4-option
  // agy command permission prompt must not hijack keys 1-3 or mix with key 4.
  const agyWithScrollback = [
    'Why option B costs more',
    '1. Enable auto-suspend on staging-demo: currently set to 0',
    '2. Tighten auto-suspend from 30m to 10m on batch boxes',
    '3. Check whether you need Team vs. Builder',
    '',
    '• Running (printf test)',
    'Command',
    '────────────────────────────────────────────────────',
    'Reason: The install script replaces /Applications/Example.app outside the workspace.',
    'Requesting permission for:',
    '  sh build/install-release.sh 0.1.118 abcdef 95af305 build/App.dmg',
    '',
    'Run this command?',
    '> 1. Yes, run command',
    "  2. Yes, and always allow in this conversation for commands that start with 'sh build/install-release.sh'",
    "  3. Yes, and always allow for commands that start with 'sh build/install-release.sh' (Persist to settings.json)",
    '  4. No, cancel',
    '',
    '↑/↓ Navigate · tab Amend · ctrl+g edit/expand command',
    'esc to cancel',
  ].join('\n')
  const agyOpts = Core.options(agyWithScrollback, 'p')
  expect(agyOpts.map((o) => [o.key, o.label])).toEqual([
    ['1', 'Yes, run command'],
    ['2', "Yes, and always allow in this conversation for commands that start with 'sh build/install-release.sh'"],
    ['3', "Yes, and always allow for commands that start with 'sh build/install-release.sh' (Persist to settings.json)"],
    ['4', 'No, cancel'],
  ])

  // Numbered prose list above an unnumbered arrow menu: arrow menu wins.
  const proseThenTrust = [
    'Next steps:',
    '1. Inspect config',
    '2. Update deploy script',
    '3. Verify health',
    '',
    'Quick safety check: Is this a project you trust?',
    '',
    ' ❯ No, exit',
    '   Yes, I trust this folder',
    '',
    'Enter to confirm · Esc to cancel',
  ].join('\n')
  const trustOpts = Core.options(proseThenTrust, 'p')
  expect(trustOpts.map((o) => [o.key, o.label, o.action.type === 'press' ? o.action.key : ''])).toEqual([
    ['1', 'No, exit', 'enter'],
    ['2', 'Yes, I trust this folder', 'down enter'],
  ])

  // Earlier marked numbered prompt in scrollback followed by a newer Codex prompt.
  const staleThenCodex = [
    'Do you want to proceed?',
    '❯ 1. Yes',
    '  2. No',
    '',
    'Would you like to run the following command?',
    '',
    '$ git push origin main',
    '',
    '› 1. Yes, proceed (y)',
    "  2. Yes, and don't ask again for commands that start with `git push` (p)",
    '  3. No, and tell Codex what to do differently (esc)',
    '',
    'Press enter to confirm or esc to cancel',
  ].join('\n')
  expect(Core.options(staleThenCodex, 'p').map((o) => [o.key, o.label])).toEqual([
    ['1', 'Yes, proceed (y)'],
    ['2', "Yes, and don't ask again for commands that start with `git push` (p)"],
    ['3', 'No, and tell Codex what to do differently (esc)'],
  ])

  // Unnumbered arrow menu with '>' marker and non-first selection.
  const gtMenu = ['Allow network access?', '  Allow once', '> Allow always', '  Deny'].join('\n')
  expect(Core.options(gtMenu, 'p').map((o) => [o.key, o.label, o.action.type === 'press' ? o.action.key : ''])).toEqual([
    ['1', 'Allow once', 'up enter'],
    ['2', 'Allow always', 'enter'],
    ['3', 'Deny', 'down enter'],
  ])

  // Markdown blockquote must not look like an arrow menu (multiple '>' lines).
  const blockquote = ['Summary:', '> First quoted line', '> Second quoted line', '', 'Enter your API token:'].join('\n')
  expect(Core.options(blockquote, 'p')).toEqual([])

  // Stale unmarked prose list far above a free-text prompt must return no options.
  const staleProse = [
    'Steps completed:',
    '1. Built package',
    '2. Verified output',
    'line 1',
    'line 2',
    'line 3',
    'line 4',
    'line 5',
    'line 6',
    'Enter password:',
  ].join('\n')
  expect(Core.options(staleProse, 'p')).toEqual([])

  // Cursor moved to option 2 and box borders around options.
  const boxed = ['│   1. Allow once │', '│ > 2. Always allow │', '│   3. Cancel │'].join('\n')
  expect(Core.options(boxed, 'p').map((o) => [o.key, o.label])).toEqual([
    ['1', 'Allow once'],
    ['2', 'Always allow'],
    ['3', 'Cancel'],
  ])

  // agy propagated subagent approval alert card with many drawer lines below.
  const agySubagentApproval = [
    '│ self needs approval for Bash',
    '│ ──────────────────────────────────────────────────────────',
    '│',
    '│ ● Bash(gh pr edit 2455 --repo acme-org/platform-app --add-reviewer teammate)',
    '│',
    '│ ctrl+k approve · alt+j manage',
    '────────────────────────────────────────────────────────────',
    '>',
    '────────────────────────────────────────────────────────────',
    '  ● Agent(self · Codebase Researcher)  needs approval',
    '  ● Agent(self · Reviewer)             running',
    '  ● Agent(self · Tests)                running',
    '  ● Agent(self · Lint)                 running',
    '  ● Agent(self · Build)                running',
    '    ↓ 2 more',
    '  ? for shortcuts',
  ].join('\n')
  expect(Core.options(agySubagentApproval, 'desk-1/t1').map((o) => [o.key, o.label, o.action.type === 'press' ? o.action.key : ''])).toEqual([
    ['1', 'Approve (ctrl+k)', 'ctrl+k'],
    ['2', 'Manage (alt+j)', 'alt+j'],
  ])

  // agy propagated subagent question alert card bubbles up clickable options.
  const agySubagentQuestion = [
    '│ research has a question',
    '│ ──────────────────────────────────────────────────────────',
    '│',
    '│ Should we preserve backwards compatibility with v1 hooks?',
    '│',
    '│ ctrl+k answer · alt+j manage',
    '────────────────────────────────────────────────────────────',
    '>',
    '────────────────────────────────────────────────────────────',
    '  ? for shortcuts',
  ].join('\n')
  expect(Core.focusedQuestion(agySubagentQuestion, Core.options(agySubagentQuestion, 'p'))).toBe(true)
  expect(Core.options(agySubagentQuestion, 'p').map((o) => [o.key, o.label, o.action.type === 'press' ? o.action.key : ''])).toEqual([
    ['1', 'Answer (ctrl+k)', 'ctrl+k'],
    ['2', 'Manage (alt+j)', 'alt+j'],
  ])

  // Active numbered question picker opened below a subagent alert wins over the hotkey bar.
  const agyPickerBelowAlert = [
    '│ research has a question',
    '│ ctrl+k answer · alt+j manage',
    '────────────────────────────────────────────────────────────',
    'Should we preserve backwards compatibility with v1 hooks?',
    '❯ 1. Yes, keep v1',
    '  2. No, v2 only',
  ].join('\n')
  expect(Core.options(agyPickerBelowAlert, 'p').map((o) => [o.key, o.label])).toEqual([
    ['1', 'Yes, keep v1'],
    ['2', 'No, v2 only'],
  ])

  // Random shortcuts footer without a subagent alert header returns no options.
  const shortcutsOnly = ['Ready.', 'ctrl+k quick action · alt+j view'].join('\n')
  expect(Core.options(shortcutsOnly, 'p')).toEqual([])
})

// Whether a prompt Reflex sent sits typed but unsent in the agent's input, or
// never arrived (Core.promptTyped, Core.promptMissing), on screens shaped like
// Claude Code's: the request in the box (its Enter taken as a new line), sent
// and in the conversation, lost, collapsed into a paste, wrapped in the box;
// then a working agent and a screen with no box at all.
test('sent: a prompt typed but unsent, or never arrived', () => {
  const ask = 'fix the flaky test in coralbricks please'
  const rule = '──────────────────────────────────────'
  const foot = '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
  const typed = '⏺ Done earlier.\n\n' + rule + '\n❯ fix the flaky test in coralbricks please\n  \n' + rule + '\n' + foot
  const sent = '❯ fix the flaky test in coralbricks please\n\n⏺ Looking at the tests…\n\n' + rule + '\n❯ \n' + rule + '\n' + foot
  const lost = '⏺ Done earlier.\n\n' + rule + '\n❯ \n' + rule + '\n' + foot
  const pasted = '⏺ Done earlier.\n\n' + rule + '\n❯ [Pasted text #1 +12 lines]\n' + rule + '\n' + foot
  const wrapped = '⏺ Done earlier.\n\n' + rule + '\n❯ fix the fla\n  ky test in coralbricks please\n' + rule + '\n' + foot
  const shell = '$ fix the flaky test in coralbricks please\nzsh: command not found: fix'
  const yes = (b: boolean) => (b ? 'yes' : 'no')
  const line = (name: string, status: string, screen: string) =>
    name + ': typed ' + yes(Core.promptTyped(status, screen, Core.probe(ask))) + ', missing ' + yes(Core.promptMissing(status, screen, Core.probe(ask)))
  const out = [
    line('typed', 'idle', typed),
    line('sent', 'idle', sent),
    line('lost', 'idle', lost),
    line('lost, done', 'done', lost),
    line('pasted', 'idle', pasted),
    line('wrapped', 'idle', wrapped),
    line('working', 'working', typed),
    line('no box', 'idle', shell),
  ]
  expect(out.map((l) => l + '\n').join('')).toBe(golden('sent'))
})

// Agents on other machines: which herdr socket a pane id goes to, the id that
// herdr knows it by, and a machine's agents kept while its tunnel is down.
// Places on them: a folder or session "work:/Users/you/VCS/app", its machine,
// its path there, how Jev reads it, and the folders a request scoped to one
// machine may start in.
test('machines: panes, places and folders on other machines', () => {
  const line = (pane: string) =>
    pane + '  =>  machine ' + Herdr.machine(pane) + ', pane ' + Herdr.bare(pane) + ', socket ' + Herdr.at('/local/herdr.sock', '/data/machines', pane)
  const agent = (pane: string): Agent => ({pane, name: 'a', kind: 'claude', status: 'idle', cwd: '/w', title: '', seq: 0, session: '', screen: '', parent: '', profile: ''})
  const panes = (xs: Agent[]) => xs.map((a) => a.pane + ' ').join('')
  const place = (path: string) =>
    path +
    '  =>  machine ' +
    Ix.machineOf(path) +
    ', path ' +
    Ix.pathOn(path) +
    ', reads ' +
    R.short('/Users/me', path) +
    ', pane ' +
    Herdr.paneOn(Ix.machineOf(path), 'w3:p1')
  const folder = (path: string): Folder => ({path, name: 'f', desc: '', recent: '', branch: '', age: 0, uses: 0})
  const paths = (xs: Folder[]) => xs.map((f) => f.path + ' ').join('')
  const out = [
    line('w1:p1'),
    line('work/w1:p1'),
    line(''),
    'tagged: ' + panes(Herdr.tags('work', [agent('w1:p1'), agent('w2:p3')])),
    'kept on work: ' + panes(Herdr.on('work', [agent('w1:p1'), agent('work/w1:p1'), agent('box/w1:p1'), agent('work/w2:p3')])),
    place('/Users/me/VCS/app'),
    place('work:/Users/you/VCS/app'),
    place('work:/opt/work'),
    place(''),
    'agent pane work/w1:p2 on: ' + Ix.paneMachine('work/w1:p2') + ', w1:p2 on: [' + Ix.paneMachine('w1:p2') + ']',
    'here: ' + paths(Ix.on('', [folder('/Users/me/a'), folder('work:/Users/you/b'), folder('box:/c')])),
    'on work: ' + paths(Ix.on('work', [folder('/Users/me/a'), folder('work:/Users/you/b'), folder('box:/c'), folder('work:/d')])),
  ]
  expect(out.map((l) => l + '\n').join('')).toBe(golden('machines'))
})

test('harness: earlier sessions of one harness, on one machine', () => {
  const xs: P.Past[] = [
    {agent: 'claude', id: 'a', cwd: '/a', title: '', last: '', age: 0, state: 'past', profile: ''},
    {agent: 'pi', id: 'b', cwd: '/b', title: '', last: '', age: 0, state: 'past', profile: ''},
    {agent: 'claude', id: 'c', cwd: 'work:/c', title: '', last: '', age: 0, state: 'past', profile: ''},
  ]
  const ids = (ps: P.Past[]) => ps.map((p) => p.id + ' ').join('')
  const out = [
    'all: ' + ids(P.harness('', xs)),
    'claude: ' + ids(P.harness('claude', xs)),
    'local claude: ' + ids(P.harness('claude', P.on('', xs))),
    'codex: ' + ids(P.harness('codex', xs)),
  ]
  expect(out.map((l) => l + '\n').join('')).toBe(golden('harness'))
})

test('Claude clipped card is terminal-only with either menu or draft focus', () => {
  const menu = 'continued command\ndate\n╌╌╌╌\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don’t ask again for: cat *\n  3. Auto\n  4. No'
  const draft = menu.replace('❯ ', '  ') + '\n↑ 69 more lines\nSend or clear your message to answer · ctrl+s to stash\n────\n❯ 1\n────\nmanual mode on'
  const poll = (screen: string, s = emptyState(0)) => Core.step(s, {m: 'polled', ok: true, agents: [{
    kind: 'claude', status: 'blocked', screen, pane: 'p', seq: 1, cwd: '/', title: '', session: 's', parent: '', profile: '', name: '',
  }]}).state
  const pending = poll(draft)
  expect(pending.inbox[0]).toMatchObject({opts: [], body: 'Command · 69 lines hidden. Draft focused. Open terminal to review.'})
  const clipped = poll(menu + '\n↑ 69 more lines\nEsc to cancel', pending)
  expect(clipped.inbox[0]).toMatchObject({opts: [], body: 'Command · 69 lines hidden. Open terminal to review.'})
  const long = poll('Bash command\n' + 'line\n'.repeat(30) + menu)
  expect(long.inbox[0]).toMatchObject({opts: [], body: 'Command preview incomplete. Open terminal to review.'})
  const full = poll(menu, clipped)
  expect(full.inbox[0]?.opts[0]?.action).toMatchObject({claudeScreen: menu})
  expect(poll(menu.replace('date','other'), full).inbox[0]?.id).not.toBe(full.inbox[0]?.id)
})
