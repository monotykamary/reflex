import {expect, test} from 'bun:test'
import {options} from '../src/core.ts'
import {analyzeScreenPrompt} from '../src/gate.ts'
import {claudeHiddenLines, focusedPermission} from '../src/permission-menus.ts'

const parse = (s: string) => analyzeScreenPrompt(s, options(s, 't1'))

const edit = `Edited 1 file (target-proof.ts) (ctrl+o to expand)
Pending edit
──────────────────────────
/Users/dev/checkouts/demo-branch/target-proof.ts +3
3     !entry ||
6  +  typeof entry.role !== "string" ||
7  +  typeof entry.name !== "string" ||
8  +  (entry.context !== undefined && typeof entry.context !== "string") ||
9     seenRefs.has(entry.ref)
shift+tab to auto-approve file edits
Accept this file edit?
> 1. Yes, accept this change
  2. No, reject this change

↑/↓ Navigate · f full diff
esc to cancel                         Gemini 4 Neon · xhigh`

test('agy counts visible changes and only offers one-time accept on a live menu', () => {
  expect(focusedPermission('agy', edit)).toBe(true)
  expect(focusedPermission('agy', edit + '\n> Composer')).toBe(false)
  expect(focusedPermission('agy', edit.replace('> 1.', '  1.'))).toBe(false)
  const result = parse(edit)
  expect(result).toMatchObject({isPermissionPrompt: true, tool: 'edit', oneTimeYesPress: '1', rejectPress: '2', truncated: false})
  expect(result.command).toStartWith('edit /Users/dev/checkouts/demo-branch/target-proof.ts')
  expect(result.command).toContain('typeof entry.role')
  for (const clipped of [edit.replace('+3', '+4'), edit.replace('/Users', '/…'), edit.slice(edit.indexOf('6  +'))])
    expect(parse(clipped)).toMatchObject({isPermissionPrompt: true, truncated: true})
})

test('Claude edit cards use the bounded preview and Codex retains the edit target', () => {
  const claude = `Edit file
src/file.ts
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
1 + updated
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
Do you want to make this edit to src/file.ts?
❯ 1. Yes
  2. Yes, allow all edits during this session
  3. No
Esc to cancel`
  expect(focusedPermission('claude', claude)).toBe(true)
  expect(parse(claude)).toMatchObject({tool: 'edit', command: 'edit src/file.ts\n1 + updated', truncated: false})
  expect(parse(claude.replace('1 + updated', '… +9 more lines'))).toMatchObject({truncated: true})
  expect(parse(claude.replace('make this edit to', 'create')).command).toStartWith('create src/file.ts')
  const codex = `Would you like to make the following edits?
src/file.ts (+1 -0)
1 + updated
› 1. Yes, proceed (y)
  2. No, and tell Codex what to do differently (esc)`
  expect(focusedPermission('codex', codex)).toBe(true)
  expect(focusedPermission('codex', codex + '\n› Composer')).toBe(false)
  expect(parse(codex)).toMatchObject({tool: 'edit', truncated: false})
  expect(parse(codex).command).toContain('src/file.ts')
  expect(parse(codex.replace('1 + updated', '1 + updated\n\n2 + more')).command).toContain('2 + more')
  expect(parse(codex.replace('1 + updated', '…')).truncated).toBe(true)
})

test('Pi approval overlays map the arrow selection and keep clipped JSON manual', () => {
  const menu = `work ┌─────────────────────────────────────────────────────────────────────┐
     │ Approval required: bash                                             │
     │ Needs approval                                                      │
     ├─────────────────────────────────────────────────────────────────────┤
     │ → Allow once               {"command":"pwd"}                         │
     │   Deny                     Block this tool call and inform the agent │
     └─────────────────────────────────────────────────────────────────────┘`
  for (const kind of ['pi', 'pi-fabric']) expect(focusedPermission(kind, menu)).toBe(true)
  expect(parse(menu)).toMatchObject({command: 'pwd', oneTimeYesPress: 'enter', rejectPress: 'down enter', truncated: false})
  expect(parse(menu.replace('→ Allow', '  Allow').replace('  Deny', '→ Deny')).oneTimeYesPress).toBe('up enter')
  expect(parse(menu.replace('pwd"}', 'pwd…')).truncated).toBe(true)
  expect(parse(menu.replace('Approval required:', 'Question:')).isPermissionPrompt).toBe(false)
})

test('OpenCode horizontal buttons stay manual, even with numbered scrollback', () => {
  const menu = '1. Yes\n2. No\nPermission required: edit\nfile.ts\nAllow once   Always allow   Reject\n← → select   enter confirm'
  expect(focusedPermission('opencode', menu)).toBe(true)
  expect(options(menu, 'p')).toEqual([])
  expect(parse(menu)).toMatchObject({isPermissionPrompt: true, truncated: true})
  expect(parse(menu).oneTimeYesPress).toBeUndefined()
})

test('Agy file creation survives a clipped diff and goes to manual review', () => {
  const create = `Create file
────────────────────────
/Users/dev/docs/spec.md  +79
  1  +  # Spec
  … 78 more lines (f for full diff)

Allow creation of this file?
> 1. Yes, allow creation
  2. No, deny creation

  ↑/↓ Navigate · f full diff
esc to cancel                         Gemini 4 Neon · xhigh`
  expect(focusedPermission('agy', create)).toBe(true)
  expect(focusedPermission('agy', create + '\n> Composer')).toBe(false)
  expect(parse(create)).toMatchObject({isPermissionPrompt: true, tool: 'edit', truncated: true})
  expect(parse(create).command).toStartWith('create /Users/dev/docs/spec.md')
  expect(parse(create.replace('Yes, allow creation', 'Yes, allow all')).tool).not.toBe('edit')
})

test('a wrapped AGY +1 -1 Markdown diff keeps the complete text and both counts', () => {
  const card = `Pending edit
────────────────────────
/Users/dev/checkouts/demo-branch/flow-runner/docs/replay-v2-architecture.md  +1 -1
  1  -  | **0** | Exact identity | Exact anchor +
        no same-scope visible-label competitor. Incidental page landmark titles
        do not break globally unique controls. |
  1  +  | **0** | Exact identity | Exact anchor +
        no same-scope visible-label competitor. Only single-page landmarks
        may lose incidental titles before mutations. |

  shift+tab to auto-approve file edits
Accept this file edit?
> 1. Yes, accept this change
  2. No, reject this change
  ↑/↓ Navigate · f full diff
esc to cancel                      Gemini 4 Neon · xhigh`
  expect(parse(card).truncated).toBe(false)
  expect(parse(card).command).toContain('may lose incidental titles before mutations.')
  expect(parse(card.replace('+1 -1', '+2 -1')).truncated).toBe(true)
  expect(parse(card.replace('        may lose', 'may lose')).truncated).toBe(true)
  expect(parse(card.replace('        may lose', '        … 7 more lines (f for full diff)\n        may lose')).truncated).toBe(true)
})

test('Claude command menus require focus and keep scrolled commands manual', () => {
  const menu = `Bash command
  echo visible
Do you want to proceed?
  1. Yes
❯ 2. No
Tab to amend · Esc to cancel`
  expect(focusedPermission('claude', menu)).toBe(true)
  expect(focusedPermission('claude', menu.replace('2. No', '2. Other'))).toBe(false)
  const clipped = menu.replace('Tab to amend', '↑ 508 more lines\nTab to amend')
  expect(parse(clipped)).toMatchObject({isPermissionPrompt: true, truncated: true, tool: 'permission'})
  for (const count of [1, 12, 1024]) {
    const overflow = clipped.replace('508 more lines', count + (count === 1 ? ' more line' : ' more lines'))
    expect(claudeHiddenLines(overflow)).toBe(String(count))
    expect(claudeHiddenLines(overflow + '\nWhich option?\n❯ 1. First\n  2. Second')).toBeUndefined()
  }
  expect(parse(clipped).oneTimeYesKey).toBeUndefined()
})

test('Amp active approval stays manual even with queued tools and older numbered choices', () => {
  const screen = `› 1. Yes
  2. No
╭─ Approval Required ────────────────────────────────────────╮
│ Bash:                                                     │
│   pwd                                                     │
│   Working directory: /tmp                                 │
│ Matches user permissions rule 1: ask shell_command         │
│ ‣ Allow Once                                              │
│   Reject with feedback                                    │
│   Allow All for This Session                               │
│   Allow All for Every Session                              │
╰────────────── ↑/↓/j/k move · Enter select · Esc cancel ─╯
 Up next (1)
 2. Approval Required  Bash: another command
╭─────────────────────────────────────────── opus 5.5 ─╮
│                                                      │
╰ ≈ Running Tools ───── permissions: on (deprecated) ─╯`
  for (const current of [screen, screen.replace('‣ Allow Once', '  Allow Once')
    .replace('  Allow All for Every', '‣ Allow All for Every').replace('≈', '∼')]) {
    expect(focusedPermission('amp', current)).toBe(true)
    expect(options(current, 't1')).toEqual([])
    const analysis = parse(current)
    expect(analysis).toMatchObject({isPermissionPrompt: true, tool: 'permission', truncated: true})
    expect(analysis.command).toContain('pwd')
    expect(analysis.command).not.toContain('another command')
    expect(analysis.oneTimeYesPress).toBeUndefined()
  }
  for (const stale of [screen + '\n› Ready', screen.replace('Running Tools', 'Streaming'),
    screen.replace('‣', ' '), screen.replace('Esc cancel', 'Esc back')])
    expect(focusedPermission('amp', stale)).toBe(false)
})
