// Core: the pure heart of reflexd. `step` folds one message into the state and
// says which dispatches must run now. It performs no IO, so every rule below
// (the undo window, exactly-once dispatch, inbox transitions) is a plain
// function that laws/ states facts about and proves.

import {ampMenu, claudeHiddenLines, fabricMenu, openCodeMenu} from './permission-menus.ts'
import * as Js from './js.ts'
import type {Action, Agent, Dispatch, Item, Msg, Opt, Out, Receipt, Reply, Sort, State, Status} from './model.ts'
import {dispatchJson, stateJson} from './model.ts'
import {add32, isEmpty, lines, trim, trimStart} from './str.ts'


export const isBlocked = (s: Status): boolean => s === 'blocked'
export const isWorking = (s: Status): boolean => s === 'working'
export const isReady = (s: Status): boolean => s === 'idle' || s === 'finished'

// The undo window
// ---------------

export type Split = {due: Dispatch[]; rest: Dispatch[]}

// A dispatch is ripe once its undo window has passed.
export const ripe = (now: number, d: Dispatch): boolean => d.due <= now

// One element of `fire`: a dispatch put in front of the due or the rest.
export function splitPut(d: Dispatch, isRipe: boolean, s: Split): Split {
  return isRipe ? {due: [d, ...s.due], rest: s.rest} : {due: s.due, rest: [d, ...s.rest]}
}

// Dispatches whose undo window has passed, and the ones still waiting (each
// in the order it was pending).
export function fire(pending: readonly Dispatch[], now: number): Split {
  let sp: Split = {due: [], rest: []}
  for (let i = pending.length - 1; i >= 0; i--) sp = splitPut(pending[i]!, ripe(now, pending[i]!), sp)
  return sp
}

// Undo: the pending list without dispatch `id`.
// One element of `cancel`: a dispatch kept in front of the rest, or left out.
export const keepDispatch = (keep: boolean, d: Dispatch, rest: Dispatch[]): Dispatch[] => (keep ? [d, ...rest] : rest)

export function cancel(pending: readonly Dispatch[], id: number): Dispatch[] {
  let out: Dispatch[] = []
  for (let i = pending.length - 1; i >= 0; i--) out = keepDispatch(pending[i]!.id !== id, pending[i]!, out)
  return out
}

export const hasDispatch = (pending: readonly Dispatch[], id: number): boolean => pending.some((d) => d.id === id)

export const allRipe = (now: number, ds: readonly Dispatch[]): boolean => ds.every((d) => ripe(now, d))
export const noneRipe = (now: number, ds: readonly Dispatch[]): boolean => ds.every((d) => !ripe(now, d))

// Inbox items
// -----------

const dropItem = (items: readonly Item[], id: number): Item[] => items.filter((i) => i.id !== id)

// Items cleared by a list of dispatches that just ran.
function dropRan(ran: readonly Dispatch[], items: readonly Item[]): Item[] {
  let xs = items.slice()
  for (const d of ran) xs = dropItem(xs, d.item)
  return xs
}

export const findItem = (items: readonly Item[], id: number): Item | undefined => items.find((i) => i.id === id)
export const findOpt = (opts: readonly Opt[], key: string): Opt | undefined => opts.find((o) => o.key === key)

// Reading numbered options off a blocked agent's screen
// ----------------------------------------------------
// A line like "❯ 1. Yes" or "  2) No, and tell Claude" becomes {key: "2", ...}.
// Scans into sequential groups starting at 1 so numbered prose higher up in
// scrollback never hijacks or mixes with the active prompt at the bottom.

const isMarker = (c: number) => c === 10095 || c === 62 || c === 8250 || c === 9654 || c === 9679
const isArrowMarker = (c: number) => c === 10095 || c === 62 || c === 8250 || c === 9654
const isBorder = (c: number) => c === 9474 || c === 9475 || c === 9553 // │ ┃ ║

function stripBox(s: string): string {
  let t = trim(s)
  while (t.length > 0 && isBorder(t.charCodeAt(0))) t = trimStart(t.slice(1))
  while (t.length > 0 && isBorder(t.charCodeAt(t.length - 1))) t = trim(t.slice(0, t.length - 1))
  return t
}

function optOf(s: string, pane: string): Opt | undefined {
  const cs = Array.from(s)
  if (cs.length < 3) return undefined
  const d = cs[0]!.codePointAt(0)!
  const p = cs[1]!.codePointAt(0)!
  const sp = cs[2]!.codePointAt(0)!
  if (!(d >= 49 && d <= 57 && (p === 46 || p === 41) && sp === 32)) return undefined
  const key = cs[0]!
  return {key, label: trim(cs.slice(3).join('')), action: {type: 'press', pane, key}}
}

type NumOpt = {num: number; marked: boolean; opt: Opt}

function numOptOf(line: string, pane: string): NumOpt | undefined {
  const s = stripBox(line)
  if (s.length === 0) return undefined
  const c = s.codePointAt(0)!
  const marked = isMarker(c)
  const rest = marked ? trimStart(s.slice(c > 0xffff ? 2 : 1)) : s
  const opt = optOf(rest, pane)
  return opt ? {num: opt.key.charCodeAt(0) - 48, marked, opt} : undefined
}

type NumGroup = {start: number; end: number; marked: boolean; opts: Opt[]}

function numberedGroups(ls: readonly string[], pane: string): NumGroup[] {
  const groups: NumGroup[] = []
  let cur: NumGroup | undefined
  for (let i = 0; i < ls.length; i++) {
    const n = numOptOf(ls[i]!, pane)
    if (!n) continue
    if (n.num === 1) {
      if (cur) groups.push(cur)
      cur = {start: i, end: i, marked: n.marked, opts: [n.opt]}
    } else if (cur && n.num === cur.opts.length + 1 && i - cur.end <= 10) {
      cur = {start: cur.start, end: i, marked: cur.marked || n.marked, opts: [...cur.opts, n.opt]}
    }
  }
  if (cur) groups.push(cur)
  return groups.filter((g) => g.opts.length >= 2 || (g.opts.length === 1 && g.marked))
}

function nonEmptyAfter(ls: readonly string[], idx: number): number {
  let n = 0
  for (let i = idx + 1; i < ls.length; i++) if (!isEmpty(trim(ls[i]!))) n++
  return n
}

// Checkbox lists (multi-select): a digit only ticks a box, so there is also
// a way on — Tab, to the next question or the review.
const isCheck = (label: string) =>
  label.startsWith('[ ]') || label.startsWith('[✔]') || label.startsWith('[✓]') || label.startsWith('[x]')

const withNext = (xs: Opt[], pane: string): Opt[] =>
  xs.some((o) => isCheck(o.label))
    ? [...xs, {key: '⇥', label: 'Next — keep these choices', action: {type: 'press', pane, key: 'tab'}}]
    : xs

// Menus without numbers ("❯ No, exit" over "  Yes, I trust this folder"):
// the run of lines at the selected line's indent are its items, answered by
// moving there with the arrows and pressing Enter.
type Line = {idx: number; col: number; text: string; sel: boolean}
type MenuRun = {start: number; end: number; items: Line[]}

function lead(s: string): number {
  let n = 0
  while (n < s.length && s.charCodeAt(n) === 32) n++
  return n
}

function lineOf(s: string, idx: number): Line {
  const n = lead(s)
  const t = trimStart(s)
  const cs = Array.from(t)
  if (cs.length >= 2 && isArrowMarker(cs[0]!.codePointAt(0)!) && cs[1] === ' ')
    return {idx, col: add32(n, 2), text: trim(cs.slice(2).join('')), sel: true}
  return {idx, col: n, text: trim(t), sel: false}
}

const settle = (run: Line[], best: MenuRun | undefined): MenuRun | undefined =>
  run.filter((l) => l.sel).length === 1 && run.length >= 2 ? {start: run[0]!.idx, end: run[run.length - 1]!.idx, items: run} : best

// The last run on screen that holds exactly one selected line and at least one
// other, ignoring numbered option rows so they stay handled by numberedGroups.
function menu(ls: readonly string[]): MenuRun | undefined {
  let col = 100000
  let run: Line[] = []
  let best: MenuRun | undefined
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i]!
    const x = lineOf(l, i)
    if (isEmpty(x.text) || numOptOf(l, '') !== undefined) {
      best = settle(run, best)
      col = 100000
      run = []
    } else if (x.col === col) {
      run = [...run, x]
    } else {
      best = settle(run, best)
      col = x.col
      run = [x]
    }
  }
  return settle(run, best)
}

// The keys from the selected item to item i, then Enter.
const moves = (i: number, sel: number): string =>
  i < sel ? 'up '.repeat(sel - i) + 'enter' : 'down '.repeat(i - sel) + 'enter'

function arrowsOf(m: readonly Line[], pane: string): Opt[] {
  const found = m.findIndex((l) => l.sel)
  const sel = found < 0 ? 0 : found
  const out: Opt[] = []
  for (let i = 0; i < m.length; i++) {
    if (!(i < 9)) break
    out.push({key: String.fromCharCode(49 + i), label: m[i]!.text, action: {type: 'press', pane, key: moves(i, sel)}})
  }
  return out
}

// Bordered subagent alert cards (e.g. agy's `│ self needs approval for Bash`
// or `│ self has a question` with footer `│ ctrl+k approve · alt+j manage`).
type HotkeyBar = {idx: number; opts: Opt[]}

const SUBAGENT_ALERT_HEADER_RE = /\b(?:needs approval for|has a question)\b/i
const HOTKEY_ITEM_RE = /^((?:ctrl|alt|shift|meta)\+[a-z0-9]|esc|enter|tab)\s+([a-z][a-z0-9 _/-]{0,28})$/i
const HOTKEY_COUNT_RE = /^\(?(?:\+?\d+\s*(?:more|pending|waiting|alerts?)|\d+\/\d+)\)?$/i
const UNBOXED_SOLID_RULE_RE = /^[─━═-]{12,}$/

function capFirst(s: string): string {
  const t = trim(s)
  return t ? t[0]!.toUpperCase() + t.slice(1) : t
}

function hotkeyBar(ls: readonly string[], pane: string): HotkeyBar | undefined {
  for (let i = ls.length - 1; i >= 0; i--) {
    if (nonEmptyAfter(ls, i) > 16) break
    const raw = stripBox(ls[i]!).replace(/\s+\(?(?:\+\d+\s+more|\d+\/\d+)\)?$/i, '')
    const lower = raw.toLowerCase()
    if (!raw || !lower.includes('ctrl+k') || !lower.includes('alt+j')) continue
    const segs = raw
      .split(/\s*[·•|]\s*/)
      .map((s) => trim(s))
      .filter(Boolean)
    if (segs.length < 2) continue
    const parsed: {key: string; verb: string}[] = []
    let valid = true
    for (const seg of segs) {
      const m = HOTKEY_ITEM_RE.exec(seg)
      if (m) {
        parsed.push({key: m[1]!.toLowerCase(), verb: trim(m[2]!)})
      } else if (!HOTKEY_COUNT_RE.test(seg)) {
        valid = false
        break
      }
    }
    if (!valid || parsed.length < 2 || !parsed.some((p) => p.key === 'ctrl+k') || !parsed.some((p) => p.key === 'alt+j')) continue
    let hasAlertHeader = false
    for (let j = i - 1; j >= Math.max(0, i - 24); j--) {
      const rawT = trim(ls[j]!)
      if (UNBOXED_SOLID_RULE_RE.test(rawT)) break
      if (SUBAGENT_ALERT_HEADER_RE.test(stripBox(ls[j]!))) {
        hasAlertHeader = true
        break
      }
    }
    if (!hasAlertHeader) continue
    const opts: Opt[] = parsed.slice(0, 9).map((p, idx) => ({
      key: String.fromCharCode(49 + idx),
      label: `${capFirst(p.verb)} (${p.key})`,
      action: {type: 'press', pane, key: p.key},
    }))
    return {idx: i, opts}
  }
  return undefined
}

// Only a live footer at the bottom of the screen can identify a focused
// question. Its shortcuts wrap on narrow terminals.
const questionFooter = /^enter submit .*?\bskip\b.*? (?:main prompt|prev question)(?: \S+ (?:next question|queued messages))?$/i
const joined = (rows: string[]) => rows.join(' ').trim().replace(/\s+/g, ' ')

// Codex keeps working while the user types. Keep drafts out of the inbox
// and never offer key presses for text fields, including the Other editor.
export function codexWrittenQuestion(screen: string) {
  if (!screen.includes('submit')) return
  const rows = lines(screen.trimEnd()).map(s => s.trim())
  const start = rows.lastIndexOf('• Queued follow-up inputs')
  if (start < 0) return
  const end = rows.findLastIndex(row => /^enter\b/i.test(row))
  if (end <= start || !questionFooter.test(joined(rows.slice(end)))) return
  const content = rows.slice(start + 1, end)
  while (content[0] === '') content.shift()
  const split = content.findIndex(row => !row || /^›/.test(row))
  if (split < 1) return
  const body = joined(content.slice(0, split))
  return {body, opts: [] as Opt[]}
}

// Only accept a focused numbered menu immediately above its live footer.
export function codexQuestion(screen: string, pane: string) {
  if (!screen.includes('submit')) return
  const ls = lines(screen.trimEnd())
  const group = numberedGroups(ls, pane).at(-1)
  if (!group?.marked || group.opts.at(-1)?.label !== 'Other') return
  if (!questionFooter.test(joined(ls.slice(group.end + 1)))) return

  // Ignore streaming output above the question and cursor movement within it.
  const above = ls.slice(0, group.start).join('\n').trimEnd()
  const title = above.split(/\n[ \t]*\n/).at(-1)?.trim().replace(/\s+/g, ' ')
  if (!title) return
  const body = [title, ...group.opts.map(o => o.key + '. ' + o.label)].join('\n')
  const opts: Opt[] = group.opts.map(o => ({
    ...o, action: {type: 'press', pane, key: o.key, expectedQuestion: body},
  }))
  return {body, opts}
}

// Before the menu has focus Codex shows only a count and a navigation
// shortcut. Ignore the changing timer and require the live composer below it.
export function queuedCodexQuestion(screen: string, pane: string) {
  if (!screen.includes('⇧← to answer')) return
  const rows = lines(screen.trimEnd()).map(s => s.trim()).filter(Boolean)
  const start = rows.lastIndexOf('• Queued follow-up inputs')
  if (start < 0 || rows.length - start > 9 || rows[start + 2] !== '⇧← to answer' || !/^›(?:\s|$)/.test(rows[start + 3] ?? '')) return
  const count = /^\? ([1-9]\d*) questions?(?: · (?:\d+[hms] ?)+)?$/.exec(rows[start + 1] ?? '')?.[1]
  if (!count) return
  const body = count === '1' ? 'Codex has a question for you.' : `Codex has ${count} questions for you.`
  // A distinct shortcut prevents a stale Review click from choosing option 1.
  const opts: Opt[] = [{key: 'r', label: count === '1' ? 'Review question' : 'Review questions',
    action: {type: 'press', pane, key: 'shift-left', expectedQuestion: body}}]
  return {body, opts}
}

// Codex paints the folder decision before reporting its first terminal state.
// Require the entire live menu and footer so a past decision cannot be replayed.
export function codexFolderAccess(screen: string, pane: string) {
  if (!screen.includes('Folder access')) return
  const rows = lines(screen.trimEnd()).map(s => s.trim()).filter(Boolean)
  const start = rows.lastIndexOf('Folder access')
  const first = rows.at(-3) ?? ''
  const second = rows.at(-2) ?? ''
  if (start < 0 || !/^enter continue\s*·\s*esc back\s*·\s*[\^⌃]c quit$/.test(rows.at(-1) ?? '')) return
  if (!/^(?:› )?1\. Trust and continue$/.test(first) || !/^(?:› )?2\. Back to Agent Command Center$/.test(second)) return
  if (first.startsWith('›') === second.startsWith('›')) return
  const question = rows.findIndex((row, i) => i > start && row.startsWith('Trust this folder?'))
  if (question <= start + 1 || question >= rows.length - 3) return
  const path = rows.slice(start + 1, question).join('')
  if (!path.startsWith('/') || path.includes('…')) return
  const body = 'Trust this folder?\n' + path + '\n' + rows.slice(question, -3).join(' ').slice('Trust this folder?'.length).trim()
  const opts: Opt[] = [
    {key: '1', label: 'Trust and continue', action: {type: 'press', pane, key: first.startsWith('›') ? 'enter' : 'up enter', folderChoice: '1', expectedQuestion: body}},
    {key: '2', label: 'Back to Agent Command Center', action: {type: 'press', pane, key: 'escape', folderChoice: '2', expectedQuestion: body}},
  ]
  return {body, opts}
}

// Claude and agy put instructions between the question and the choices.
// Require a focused pair and the harness's live footer, not just trust prose.
export function arrowFolderAccess(screen: string, pane: string, kind?: string) {
  if (!screen.includes('Yes, I trust this folder')) return
  const rows = lines(screen.trimEnd()).map(stripBox).filter(Boolean)
  // agy can render its model and effort below the navigation controls.
  // Only skip that specific status line, never a composer or later output.
  const navigation = /^↑\/↓ Navigate\s*·\s*enter Confirm(?:\s+.*)?$/i
  if (navigation.test(rows.at(-2) ?? '') &&
      /^Gemini\s+[\w .()-]+\s+·\s+(?:minimal|low|medium|high|xhigh|max)$/i.test(rows.at(-1) ?? '')) rows.pop()
  const footer = rows.at(-1) ?? ''
  const agy = navigation.test(footer)
  if (kind && kind !== (agy ? 'agy' : 'claude')) return
  if (!agy && !/^Enter to confirm\s*·\s*Esc to cancel$/i.test(footer)) return
  const menu = rows.slice(-3, -1)
  const labels = menu.map(row => row.replace(/^[❯>›▶]\s+/, '').replace(/^[12][.)]\s+/, ''))
  if (!labels.includes('No, exit') || !labels.includes('Yes, I trust this folder')) return
  const selected = menu.map(row => /^[❯>›▶]\s+/.test(row))
  if (selected[0] === selected[1]) return
  const numbered = labels.map((label, i) => String(i + 1) + '. ' + label)
  let body: string
  if (agy) {
    const start = rows.lastIndexOf('Accessing workspace:')
    const question = 'Do you trust the contents of this project?'
    const at = rows.lastIndexOf(question)
    if (start < 0 || at <= start + 1 || at >= rows.length - 3) return
    const path = rows.slice(start + 1, at).join('')
    if (!/^(?:\/|~\/)/.test(path) || path.includes('…')) return
    const note = joined(rows.slice(at + 1, -3))
    if (note !== 'Antigravity CLI requires permission to read, edit, and execute files here.') return
    body = [question, path, note, ...numbered].join('\n')
  } else {
    const title = rows.findLastIndex(row => row === 'Trust this folder?' || /^(?:Quick safety check:|Do you trust (?:this|the) folder\?)/i.test(row))
    if (title < 0 || title >= rows.length - 3) return
    if (rows[title] === 'Trust this folder?') {
      const warning = rows.findIndex((row, i) => i > title && row.startsWith('Files here'))
      if (warning <= title + 1) return
      const path = rows.slice(title + 1, warning).join('')
      const note = joined(rows.slice(warning, -3))
      if (!/^(?:\/|~\/)/.test(path) || path.includes('…') || note !== 'Files here can run code without asking. Learn more') return
      body = [rows[title]!, path, note, ...numbered, footer].join('\n')
    } else {
      body = [...rows.slice(Math.max(0, title - 3), -3), ...numbered, footer].join('\n')
    }
  }
  const opts: Opt[] = labels.map((label, i) => ({
    key: String(i + 1), label, action: {type: 'press', pane, key: selected[i] ? 'enter' : i ? 'down enter' : 'up enter',
      expectedQuestion: body, folderChoice: i ? '2' : '1'},
  }))
  return {body, opts}
}

export function folderAccess(a: Agent) {
  if (a.status !== 'unknown' && !isBlocked(a.status)) return
  if (a.kind === 'codex') return codexFolderAccess(a.screen, a.pane)
  if (a.kind === 'claude' || a.kind === 'agy') return arrowFolderAccess(a.screen, a.pane, a.kind)
}

export const probesStartup = (a: Agent) => a.status === 'unknown' && (a.kind === 'codex' || a.kind === 'claude' || a.kind === 'agy')
const asyncAsk = (a: Agent) => {
  if (!isWorking(a.status)) return folderAccess(a)
  if (a.kind !== 'codex') return
  return codexQuestion(a.screen, a.pane) ?? codexWrittenQuestion(a.screen) ?? queuedCodexQuestion(a.screen, a.pane)
}

const queuedInputFooter = /^\s*└\s*Queued\s*·\s*ctrl\+enter to send now\s*$/i

export function endsInQueuedInput(screen: string): boolean {
  const trimmed = screen.trimEnd()
  return queuedInputFooter.test(trimmed.slice(trimmed.lastIndexOf('\n') + 1))
}

export function claudeChoiceFocus(screen: string) {
  const rows = lines(screen)
  const group = numberedGroups(rows, '').at(-1)
  if (!group) return
  const footer = rows.slice(group.end + 1).join('\n')
  if (/send or clear your message to answer/i.test(footer))
    return /ctrl\+s to stash/i.test(footer) ? 'draft' : undefined
  if (group.marked && !/^\s*❯/m.test(footer) && nonEmptyAfter(rows, group.end) <= 6) return 'menu'
}

// The answers on a blocked agent's screen: the active (bottom-most) numbered
// prompt, arrow menu, or subagent alert hotkey bar, with checkboxes getting a way on.
export function options(screen: string, pane: string): Opt[] {
  // Claude's queued input uses the same ❯ and indentation as an arrow
  // menu. Neither the wrapped draft nor earlier scrollback is actionable.
  const rows = lines(screen)
  const queued = rows.findLastIndex(row => queuedInputFooter.test(row))
  const ls = queued < 0 ? rows : rows.slice(queued + 1)
  const fabric = fabricMenu(ls)
  if (fabric) return ['Allow once', 'Deny'].map((label, i) => ({
    key: String(i + 1), label, action: {type: 'press', pane, key: moves(i, fabric.selected)},
  }))
  if (ampMenu(ls) || openCodeMenu(ls)) return []
  const groups = numberedGroups(ls, pane)
  const lastMarked = groups.filter((g) => g.marked).at(-1)
  const lastUnmarked = groups.filter((g) => !g.marked && nonEmptyAfter(ls, g.end) <= 6).at(-1)
  const numGroup =
    lastMarked && lastUnmarked
      ? lastUnmarked.start > lastMarked.end
        ? lastUnmarked
        : lastMarked
      : (lastMarked ?? lastUnmarked)
  const rawAm = menu(ls)
  const am = rawAm && nonEmptyAfter(ls, rawAm.end) <= 8 ? rawAm : undefined
  const hb = hotkeyBar(ls, pane)
  if (am && (!numGroup || am.start > numGroup.end) && (!hb || am.start > hb.idx)) return arrowsOf(am.items, pane)
  if (numGroup && (!hb || numGroup.start > hb.idx)) return withNext(numGroup.opts, pane)
  if (hb) return hb.opts
  return []
}

// Require a live question signal. A question mark in older output, or a
// numbered list alone, does not turn a blocked pane into a questionnaire.
export function focusedQuestion(screen: string, opts: readonly Opt[]): boolean {
  if (!opts.length) return false
  const rows = lines(screen).map(stripBox).filter(Boolean)
  if (rows.slice(-5).some(row => /^(?:enter to select|tab\/arrow keys to navigate)\b/i.test(row))) return true
  if (opts.some(o => o.action.type === 'press' && o.action.key === 'ctrl+k')) return rows.slice(-24).some(row => /has a question\b/i.test(row))
  const first = rows.findLastIndex(row => row.replace(/^[❯>›▶●]\s*/, '').replace(/^1[.)]\s+/, '') === opts[0]!.label)
  return first > 0 && /[?？]$/.test(rows[first - 1]!)
}

// What a question offers, as one string: when it changes while the agent
// stays blocked (the next question, a ticked box, the review), it is a new ask.
export const optsSig = (xs: readonly Opt[]): string => xs.map((o) => o.key + o.label + '|').join('')

// The last n non-empty lines of a screen, for an inbox card.
export function tailLines(screen: string, n: number): string {
  const xs = lines(screen).filter((h) => !isEmpty(trim(h)))
  return xs.slice(Math.max(0, xs.length - n)).join('\n')
}

// Agent transitions
// -----------------

export type Change = 'none' | 'blocked' | 'finished'

export function changeOf(wasBlocked: boolean, wasWorking: boolean, sameSeq: boolean, nowBlocked: boolean, nowReady: boolean): Change {
  if (nowBlocked) return wasBlocked && sameSeq ? 'none' : 'blocked'
  if (nowReady) return wasWorking ? 'finished' : 'none'
  return 'none'
}

export const findAgent = (agents: readonly Agent[], pane: string): Agent | undefined => agents.find((a) => a.pane === pane)

// The same question as before: same choices — or none readable right now
// (a redraw), which is not a new one either.
function sameAsk(p: Agent, cur: Agent): boolean {
  const was = optsSig(options(p.screen, ''))
  const now = optsSig(options(cur.screen, ''))
  if (cur.kind === 'claude' && now && was === now && cur.screen.includes('Do you want to proceed?')) {
    const prompt = (s: string) => s.slice(0, s.lastIndexOf('Do you want to proceed?')).split(/Bash command/).at(-1)!.trim()
    return prompt(p.screen) === prompt(cur.screen) &&
      claudeHiddenLines(p.screen) === claudeHiddenLines(cur.screen) &&
      claudeChoiceFocus(p.screen) === claudeChoiceFocus(cur.screen)
  }
  return was === now || isEmpty(now)
}

export function change(prev: Agent | undefined, cur: Agent): Change {
  if (prev === undefined) return changeOf(false, false, false, isBlocked(cur.status), false)
  return changeOf(
    isBlocked(prev.status),
    isWorking(prev.status),
    prev.seq === cur.seq && sameAsk(prev, cur),
    isBlocked(cur.status),
    isReady(cur.status),
  )
}

// The last non-empty path component ("" for none).
export function baseName(path: string): string {
  let last = ''
  for (const h of path.split('/')) if (!isEmpty(h)) last = h
  return last
}

const agentLabel = (kind: string, cwd: string) => kind + ' · ' + baseName(cwd)

function itemFor(c: Change, id: number, now: number, a: Agent): Item | undefined {
  if (c === 'blocked') {
    const item = {id, kind: 'ask' as const, pane: a.pane, agent: agentLabel(a.kind, a.cwd), title: 'needs you', at: now}
    const opts = options(a.screen, a.pane)
    const body = tailLines(a.screen, 24)
    if (a.kind !== 'claude') return {...item, body, opts}
    const hidden = claudeHiddenLines(a.screen)
    const draft = claudeChoiceFocus(a.screen) === 'draft'
    if (hidden) return {...item, opts: [], body:
      `Command · ${hidden} lines hidden. ${draft ? 'Draft focused. ' : ''}Open terminal to review.`}
    // A complete terminal frame can still lose the command heading in
    // the 24-line inbox preview. Never offer an answer on that fragment.
    if (a.screen.includes('Do you want to proceed?') &&
        /^\s*(?:Bash|Run) command\b/m.test(a.screen.trim()) && !/^\s*(?:Bash|Run) command\b/m.test(body.trim()))
      return {...item, opts: [], body: 'Command preview incomplete. Open terminal to review.'}
    // Capture the frame that created this item, before any click or undo delay.
    for (const o of opts) if (o.action.type === 'press' && /^[1-9]$/.test(o.action.key))
      o.action = {...o.action, claudeScreen: a.screen}
    return {...item, body: draft ? body + '\nDraft focused · answering will stash it' : body, opts}
  }
  if (c === 'finished')
    return {id, kind: 'ready', pane: a.pane, agent: agentLabel(a.kind, a.cwd), title: 'finished', body: tailLines(a.screen, 10), opts: [], at: now}
  return undefined
}

// New inbox items for every agent whose state changed since `prev` (the last
// agent's first), and the next id.
function transitions(cur: readonly Agent[], prev: readonly Agent[], now: number, next: number): {next: number; items: Item[]} {
  let items: Item[] = []
  for (const a of cur) {
    const prior = findAgent(prev, a.pane)
    const question = asyncAsk(a)
    if (question && prior && asyncAsk(prior)?.body === question.body) continue
    const i: Item | undefined = question
      ? {id: next, kind: 'ask', pane: a.pane, agent: agentLabel(a.kind, a.cwd), title: 'needs you', ...question, at: now}
      : itemFor(change(prior, a), next, now, a)
    if (i) {
      next = add32(next, 1)
      items = [i, ...items]
    }
  }
  return {next, items}
}

// An ask card goes once its agent is no longer blocked; a ready card once its
// agent works again or disappears.
export function itemLiveOf(kind: Sort, here: Agent | undefined): boolean {
  if (kind === 'ask') return here !== undefined && isBlocked(here.status)
  if (kind === 'ready') return here !== undefined && !isWorking(here.status)
  return true
}

const itemLive = (agents: readonly Agent[], i: Item) => {
  const here = findAgent(agents, i.pane)
  if (i.kind === 'ask' && here && asyncAsk(here)) return true
  return itemLiveOf(i.kind, here)
}

const prune = (items: readonly Item[], agents: readonly Agent[]) => items.filter((i) => itemLive(agents, i))

// A pane's new question replaces the one it asked before.
const dropStale = (items: readonly Item[], fresh: readonly Item[]) =>
  items.filter((h) => !(h.kind === 'ask' && fresh.some((f) => f.kind === 'ask' && f.pane === h.pane)))

// step
// ----

const text = (json: string): Reply => ({r: 'text', json})
const okReply = (): Reply => text('{"ok":true}')
const errReply = (msg: string): Reply => text(Js.obj([Js.kv('ok', 'false'), Js.kv('error', Js.str(msg))]))

const INBOX = 60
const RECEIPTS = 30

function onPolled(s: State, ok: boolean, agents: Agent[]): Out {
  if (!ok) return {state: {...s, herdr: false}, run: [], reply: okReply()}
  const f = transitions(agents, s.agents, s.now, s.next)
  return {
    state: {...s, next: f.next, herdr: true, agents, inbox: [...f.items, ...prune(dropStale(s.inbox, f.items), agents)].slice(0, INBOX)},
    run: [],
    reply: okReply(),
  }
}

function onTick(s: State, now: number): Out {
  const sp = fire(s.pending, now)
  return {state: {...s, now, inbox: dropRan(sp.due, s.inbox), pending: sp.rest}, run: sp.due, reply: okReply()}
}

function enqueue(s: State, action: Action, label: string, item: number): Out {
  const d: Dispatch = {id: s.next, action, label, due: add32(s.now, s.undo), item}
  return {state: {...s, next: add32(s.next, 1), pending: [...s.pending, d]}, run: [], reply: text(dispatchJson(s.now, d))}
}

function onCancel(s: State, id: number): Out {
  return {
    state: {...s, pending: cancel(s.pending, id)},
    run: [],
    reply: text(Js.obj([Js.kv('ok', 'true'), Js.kv('cancelled', Js.bool(hasDispatch(s.pending, id)))])),
  }
}

const optLabel = (item: Item, o: Opt) => item.agent + ' ← ' + o.key + '. ' + o.label

function onAnswer(s: State, id: number, key: string): Out {
  const i = findItem(s.inbox, id)
  if (!i) return {state: s, run: [], reply: errReply('no such item')}
  const o = findOpt(i.opts, key)
  if (!o) return {state: s, run: [], reply: errReply('no such option')}
  const agent = findAgent(s.agents, i.pane)
  if (agent?.kind === 'claude' && o.action.type === 'press' && /^[1-9]$/.test(o.action.key) && !o.action.expectedQuestion)
    return enqueue(s, {...o.action, claudeScreen: o.action.claudeScreen ?? agent.screen}, optLabel(i, o), i.id)
  return enqueue(s, o.action, optLabel(i, o), i.id)
}

function onPost(s: State, kind: Sort, pane: string, agent: string, title: string, body: string, opts: Opt[]): Out {
  const item: Item = {id: s.next, kind, pane, agent, title, body, opts, at: s.now}
  return {
    state: {...s, next: add32(s.next, 1), inbox: [item, ...s.inbox].slice(0, INBOX)},
    run: [],
    reply: text(Js.obj([Js.kv('ok', 'true'), Js.kv('item', Js.num(s.next))])),
  }
}

function onReceipt(s: State, id: number, label: string, ok: boolean, detail: string): Out {
  const failure: Item[] = ok ? [] : [{id: s.next, kind: 'note', pane: '', agent: 'reflex', title: 'failed: ' + label, body: detail, opts: [], at: s.now}]
  const r: Receipt = {id, label, ok, detail, at: s.now}
  return {
    state: {...s, next: add32(s.next, 1), inbox: [...failure, ...s.inbox].slice(0, INBOX), receipts: [r, ...s.receipts].slice(0, RECEIPTS)},
    run: [],
    reply: okReply(),
  }
}

// The only function that changes a State.
export function step(s: State, m: Msg): Out {
  switch (m.m) {
    case 'tick':
      return onTick(s, m.now)
    case 'polled':
      return onPolled(s, m.ok, m.agents)
    case 'indexed':
      return {state: {...s, folders: m.folders}, run: [], reply: okReply()}
    case 'enqueue':
      return enqueue(s, m.action, m.label, m.item)
    case 'cancel':
      return onCancel(s, m.id)
    case 'answer':
      return onAnswer(s, m.item, m.key)
    case 'dismiss':
      return {state: {...s, inbox: dropItem(s.inbox, m.item)}, run: [], reply: okReply()}
    case 'post':
      return onPost(s, m.kind, m.pane, m.agent, m.title, m.body, m.opts)
    case 'receipted':
      return onReceipt(s, m.id, m.label, m.ok, m.detail)
    case 'query':
      return {state: s, run: [], reply: text(stateJson(s))}
    case 'context':
      return {state: s, run: [], reply: {r: 'context', agents: s.agents, folders: s.folders}}
  }
}

// A sent prompt, on screen
// ------------------------
// Claude Code and pi draw their input between two rules. Split the screen
// there: the conversation above the box, and what is typed in it. Matched
// with spaces, line breaks and box sides squashed out, so wrapping in the
// box can't hide the words.

type Box = {above: string; inside: string; found: boolean}

const isRule = (l: string) => l.includes('──────────')

export const squash = (s: string): string => s.split(' ').join('').split('\n').join('').split('│').join('')

// Bottom up: past the footer to the box's foot, then up to its top; what is
// between is typed, what is above is the conversation.
function box(screen: string): Box {
  let foot = false
  let top = false
  const inside: string[] = []
  const above: string[] = []
  for (const h of lines(screen).reverse()) {
    const r = isRule(h)
    if (!foot) {
      if (r) foot = true
    } else if (!top) {
      if (r) top = true
      else inside.unshift(h)
    } else above.unshift(h)
  }
  return {above: above.join('\n'), inside: inside.join('\n'), found: top}
}

// The words to look for: the request's first line, squashed, 20 characters.
export function probe(t: string): string {
  return Array.from(squash(lines(t)[0]!)).slice(0, 20).join('')
}

// A long paste shows as "[Pasted text #1 +12 lines]" rather than its words.
const holds = (s: string, p: string) => squash(s).includes(p) || s.includes('[Pasted text')

const readyText = (status: string) => status === 'idle' || status === 'done'

// Still idle with the request in its input: typed, not sent (its Enter read
// as a new line). With no box to read, the words anywhere on screen will do.
export function promptTyped(status: string, screen: string, p: string): boolean {
  if (!(readyText(status) && !isEmpty(p))) return false
  const b = box(screen)
  return b.found ? holds(b.inside, p) : squash(screen).includes(p)
}

// Still idle, an input box on screen, and the request nowhere: not in the
// box, not in the conversation above it. It never arrived.
export function promptMissing(status: string, screen: string, p: string): boolean {
  if (!(readyText(status) && !isEmpty(p))) return false
  const b = box(screen)
  return b.found && !holds(b.inside, p) && !holds(b.above, p)
}

