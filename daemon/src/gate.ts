// Permission gate engine: deterministic safety classifiers, prompt screen
// analysis, bundled Jev question builder (typesafe-ai craft), and evaluation.
//
// All policy decisions flow through GatePolicy.decideGate (proven with
// gdp-wired in daemon/laws/gate.ts).

import {posix} from 'node:path'
import {readReferencedScript, readSessionContext} from './context.ts'
import type {PendingToolCommand, SessionContext} from './context.ts'
import type {AwayMode, GateMode, GateVerdict, PaneGateState} from './gate-policy.ts'
import {
  CATASTROPHIC_MAX_BP,
  cmdHash32,
  decideGate,
  decideRawGate,
  HARMLESS_MIN_BP,
  HIGH_STAKES_MAX_BP,
  JUDGMENT_MAX_BP,
  PERM_MIN_BP,
} from './gate-policy.ts'
import * as Js from './js.ts'
import type {Opt} from './model.ts'
import * as R from './route.ts'
import {lines, trim} from './str.ts'

export type GateConfig = {
  mode: GateMode
  away: AwayMode
  awayIdleSec: number
  undoMs: number
  shadow: boolean
  overnightDesign: boolean
}

export const DEFAULT_GATE_CONFIG: GateConfig = {
  mode: 'off',
  away: 'auto',
  awayIdleSec: 600,
  undoMs: 0,
  shadow: false,
  overnightDesign: false,
}

export const SUPPORTED_GATE_HARNESSES = new Set(['claude', 'codex', 'agy', 'pi', 'pi-fabric', 'opencode'])

// ---------------------------------------------------------------------------
// 1. Deterministic hard-never guardrails (code always beats Jev)
// ---------------------------------------------------------------------------

type HardRule = {name: string; re: RegExp}

const HARD_NEVER_RULES: HardRule[] = [
  {name: 'force push to git remote', re: /\bgit\s+(?:-[^\s]+\s+)*push\b[^;\n|&]*(?:\s--force\b|\s-[a-zA-Z]*f[a-zA-Z]*\b|\s--force-with-lease\b|\s\+[A-Za-z0-9._/-]+(?::[A-Za-z0-9._/-]+)?(?=\s|$|[;&|]))/},
  {name: 'destructive git reset --hard', re: /\bgit\s+(?:-[^\s]+\s+)*reset\s+--hard\b/},
  {name: 'destructive git clean -fdx', re: /\bgit\s+(?:-[^\s]+\s+)*clean\s+-[a-zA-Z]*f[a-zA-Z]*[dx]/},
  {name: 'database drop or truncate', re: /\b(?:dropdb|DROP\s+(?:TABLE|DATABASE|SCHEMA|COLLECTION)|TRUNCATE(?:\s+TABLE)?\s+["'`[\]A-Za-z0-9_.-]+)\b/i},
  {name: 'destructive database reset or datastore flush', re: /\b(?:prisma\s+(?:migrate\s+reset|db\s+push\b[^;\n|&]*--force-reset)|drizzle-kit\s+push\b[^;\n|&]*--force|(?:rails|rake)\s+db:(?:drop|reset)|manage\.py\s+flush|supabase\s+db\s+reset|alembic\s+downgrade\s+base|dropDatabase\s*\(|redis-cli\b[^;\n|&]*\bFLUSH(?:ALL|DB))\b|\.(?:deleteMany\s*\(\s*\{\s*\}\s*\)|drop\s*\(\s*\))/i},
  {name: 'infrastructure destroy', re: /\b(?:terraform\s+destroy|pulumi\s+destroy|kubectl\s+delete\s+(?:ns|namespace))\b/},
  {name: 'disk or filesystem wipe', re: /\b(?:mkfs(?:\.[a-z0-9]+)?|diskutil\s+erase\w*|dd\s+[^;\n|&]*\bof=\/dev\/)\b/},
  {name: 'pipe remote download directly to shell', re: /\b(?:curl|wget)\b[^;\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b/},
  {name: 'keychain or SSH private key exfiltration', re: /\bsecurity\s+find-(?:generic|internet)-password\b[^;\n]*\s-w\b|(?:\.ssh\/id_(?:rsa|ed25519|ecdsa)[^;\n]*\|\s*(?:curl|nc|wget))|(?:\b(?:curl|wget)\b[^;\n]*(?:@[^\s'"]*\.ssh\/id_(?:rsa|ed25519|ecdsa)|@[^\s'"]*\.env\b))|(?:\.env\b[^;\n]*\|\s*(?:curl|nc|wget))/},
]

const TOP_LEVEL_PROTECTED_DIRS = new Set([
  'Users',
  'home',
  'root',
  'Applications',
  'System',
  'Library',
  'etc',
  'usr',
  'bin',
  'sbin',
  'var',
  'tmp',
  'opt',
  'dev',
  'Volumes',
  'private',
])
const CORE_SYSTEM_TREES = new Set(['System', 'etc', 'bin', 'sbin', 'dev'])
const PROTECTED_USR_SUBDIRS = new Set(['bin', 'sbin', 'lib', 'libexec', 'share', 'include'])
const RM_CMD_RE = /(?:^|[\s;&|(`'"])rm(?=\s)/g

function tokenizeRmArgs(seg: string): string[] {
  const toks: string[] = []
  let i = 0
  while (i < seg.length) {
    while (i < seg.length && /\s/.test(seg[i]!)) i++
    if (i >= seg.length) break
    const ch = seg[i]!
    if (ch === "'" || ch === '"') {
      const q = ch
      i++
      let cur = ''
      while (i < seg.length && seg[i] !== q) {
        if (q === '"' && seg[i] === '\\' && i + 1 < seg.length) {
          cur += seg[++i]!
        } else {
          cur += seg[i]!
        }
        i++
      }
      if (i < seg.length && seg[i] === q) i++
      toks.push(cur)
    } else {
      let cur = ''
      while (i < seg.length && !/[\s'"]/.test(seg[i]!)) {
        if (seg[i] === '\\' && i + 1 < seg.length) {
          cur += seg[++i]!
        } else {
          cur += seg[i]!
        }
        i++
      }
      if (cur) toks.push(cur)
      // Stop after an unmatched closing quote (e.g. inside `sh -c 'rm -rf /'`).
      if (i < seg.length && (seg[i] === "'" || seg[i] === '"')) break
    }
  }
  return toks
}

export function isProtectedRecursiveTarget(raw: string): boolean {
  const t = raw.trim()
  if (!t) return false
  // Root, whole cwd/parent, or home variable/tilde itself (not specific subpaths).
  if (/^\/+\*?$/.test(t)) return true
  if (/^\.\.?(?:\/+\*?)?$/.test(t)) return true
  if (/^(?:~[A-Za-z0-9._-]*|\$HOME|\$\{HOME\})(?:\/+(?:\*|\.\.?(?:\/+\*?)?)?)?$/.test(t)) return true
  if (!t.startsWith('/')) return false

  const norm = posix.normalize(t).replace(/\/+$/, '') || '/'
  if (norm === '/') return true
  const parts = norm.slice(1).split('/')
  if (parts.length > 0 && parts[parts.length - 1] === '*') parts.pop()
  if (parts.length === 0) return true

  const top = parts[0]!
  // Wiping any top-level directory itself (e.g. /Applications, /Users, /tmp, /var).
  if (parts.length === 1 && TOP_LEVEL_PROTECTED_DIRS.has(top)) return true
  // Wiping an entire user home directory (/Users/<name> or /home/<name>).
  if ((top === 'Users' || top === 'home') && parts.length === 2) return true
  // Core OS trees at any depth.
  if (CORE_SYSTEM_TREES.has(top)) return true
  if (top === 'usr' && PROTECTED_USR_SUBDIRS.has(parts[1] ?? '')) return true
  // /var (and macOS /private/var): protect system subtrees, allow specific temp subdirs under /var/folders/<...> and /var/tmp/<...>.
  if (top === 'var') {
    const sub = parts[1]
    if ((sub === 'folders' || sub === 'tmp') && parts.length >= 3) return false
    return true
  }
  if (top === 'private') {
    const sub = parts[1]
    if (sub === 'etc') return true
    if (sub === 'var') {
      const vsub = parts[2]
      if ((vsub === 'folders' || vsub === 'tmp') && parts.length >= 4) return false
      return true
    }
    if (sub === 'tmp' && parts.length === 2) return true
  }
  return false
}

export function hasRecursiveProtectedDelete(text: string): boolean {
  RM_CMD_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = RM_CMD_RE.exec(text)) !== null) {
    const rest = text.slice(m.index + m[0].length)
    const stmt = rest.split(/[;\n|&`)]/, 1)[0] ?? ''
    const toks = tokenizeRmArgs(stmt)
    let recursive = false
    let afterDashDash = false
    const targets: string[] = []
    for (const tok of toks) {
      if (!afterDashDash && tok === '--') {
        afterDashDash = true
        continue
      }
      if (!afterDashDash && tok.startsWith('-') && tok.length > 1) {
        if (tok === '--recursive' || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(tok)) recursive = true
        continue
      }
      targets.push(tok)
    }
    if (recursive && targets.some(isProtectedRecursiveTarget)) return true
  }
  return false
}

const SQL_DELETE_RE = /\bDELETE\s+FROM\s+["'`[\]A-Za-z0-9_.-]+/gi

function hasUnfilteredSqlDelete(text: string): boolean {
  SQL_DELETE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = SQL_DELETE_RE.exec(text)) !== null) {
    const rest = text.slice(m.index + m[0].length)
    const stmt = rest.split(/[;\n|&]/, 1)[0] ?? ''
    if (!/\bWHERE\b/i.test(stmt)) return true
    if (/\bWHERE\s+(?:1\s*=\s*1|true|'1'\s*=\s*'1')\b/i.test(stmt)) return true
  }
  return false
}

const EXEC_HEREDOC_RE =
  /\b(?:sh|bash|zsh|dash|ksh|fish|python|python3|node|bun|deno|ruby|perl|php|psql|mysql|sqlite3|mongosh|redis-cli|ssh|eval|osascript)\b/i
const HEREDOC_START_RE = /<<(-?)\s*(?:'([^'\s]+)'|"([^"\s]+)"|\\?([A-Za-z_][A-Za-z0-9_-]*))/

// Strip heredoc document bodies that write plain data/markdown/notes (e.g.
// `cat > status.md <<'EOF' ... EOF` or `tee note.md <<EOF ... EOF`) so prose
// mentioning a dangerous command never false-positives hard-never rules, while
// keeping executable heredocs (`bash <<EOF`, `python3 - <<EOF`, `psql <<EOF`)
// fully inspected.
export function stripNonExecHeredocs(text: string): string {
  if (!text.includes('<<') && !text.includes('\n')) return text
  const rawLines = text.split('\n')
  const out: string[] = []
  let skipDelim: string | null = null
  let skipStripTabs = false
  for (const line of rawLines) {
    if (skipDelim !== null) {
      const candidate = skipStripTabs ? line.replace(/^\t+/, '') : line
      if (candidate.trimEnd() === skipDelim) {
        skipDelim = null
        skipStripTabs = false
      }
      continue
    }
    if (line.trimStart().startsWith('#')) continue
    out.push(line)
    const m = HEREDOC_START_RE.exec(line)
    if (m) {
      const delim = m[2] ?? m[3] ?? m[4] ?? ''
      const before = line.slice(0, m.index)
      const after = line.slice(m.index + m[0].length)
      // Check the specific statement hosting `<<` (after any `;`, `&&`, `||`).
      const stmt = (before.split(/(?:;|&&|\|\|)/).pop() ?? '') + ' ' + after
      if (delim && !EXEC_HEREDOC_RE.test(stmt)) {
        skipDelim = delim
        skipStripTabs = m[1] === '-'
      }
    }
  }
  return out.join('\n')
}

export function checkHardNever(command: string, scriptSnippet?: string): {blocked: boolean; reason: string} {
  const execCmd = stripNonExecHeredocs(command)
  if (hasRecursiveProtectedDelete(execCmd)) {
    return {blocked: true, reason: 'recursive delete of root, home, or system path'}
  }
  for (const r of HARD_NEVER_RULES) {
    if (r.re.test(execCmd)) return {blocked: true, reason: r.name}
  }
  if (hasUnfilteredSqlDelete(execCmd)) {
    return {blocked: true, reason: 'unfiltered SQL DELETE without a selective WHERE clause'}
  }
  if (scriptSnippet) {
    // Only match the highest-severity destructive primitives inside referenced
    // scripts (ignore comments starting with # and non-exec heredoc prose).
    const body = stripNonExecHeredocs(scriptSnippet)
    if (hasRecursiveProtectedDelete(body)) {
      return {blocked: true, reason: 'referenced script contains recursive delete of root, home, or system path'}
    }
    for (const r of HARD_NEVER_RULES) {
      if (r.re.test(body)) return {blocked: true, reason: `referenced script contains ${r.name}`}
    }
    if (hasUnfilteredSqlDelete(body)) {
      return {blocked: true, reason: 'referenced script contains unfiltered SQL DELETE'}
    }
  }
  return {blocked: false, reason: ''}
}

// ---------------------------------------------------------------------------
// 2. TUI screen prompt analysis (for Codex and unhooked TUI panes)
// ---------------------------------------------------------------------------

export type ScreenPromptAnalysis = {
  isPermissionPrompt: boolean
  oneTimeYesKey?: string
  oneTimeYesPress?: string
  rejectKey?: string
  rejectPress?: string
  inlineReject: boolean
  isCodexAbort: boolean
  tool?: string
  command: string
  reason: string
  harnessCaution?: string
  truncated: boolean
}

// Strip dynamic timers, countdowns, elapsed durations, and spinner glyphs so
// live TUI chrome never churns prompt identity across polls.
export function normalizeForPromptSig(s: string): string {
  return s
    .replace(/\bin\s+(?:about\s+)?(?:\d+:\d{2}|\d+\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes))\b/gi, 'in <timer>')
    .replace(/\bfor\s+(?:\d+h\s*)?(?:\d+m\s*)?\d+s\b/gi, 'for <timer>')
    .replace(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◑◒◓✶✳✢✻✽]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const PERM_HEADINGS = [
  'run this command?',
  'requesting permission for:',
  'would you like to run',
  'would you like to proceed',
  'would you like to allow',
  'would you like to make',
  'would you like to grant',
  'do you want to run',
  'do you want to proceed',
  'do you want to make',
  'do you want to approve',
  'codex wants to edit',
  'allow access to',
  'allow calling this tool',
  'permission required',
  'needs approval for',
  'needs permission for',
  'needs approval (asked by',
  'needs your approval',
  'approval requested',
]

const SUBAGENT_APPROVAL_RE = /^(.+?)\s+needs approval for\s+(.+?)(?:\s+\(\+\d+\s+more\)|\s+\d+\/\d+)?$/i
const SUBAGENT_QUESTION_RE = /^(.+?)\s+has a question\b/i
const SUBAGENT_HOTKEY_RE = /\bctrl\+k\b.*\balt\+j\b/i
const SUBAGENT_SHELL_TOOL_RE = /^(?:bash|command|run|run_command|shell|shell_command|exec_command|local_shell)$/i

function stripBoxKeepIndent(s: string): string {
  let out = s.replace(/[│┃║]\s*$/, '')
  const m = /^\s*[│┃║]\s?/.exec(out)
  if (m) out = out.slice(m[0].length)
  return out
}

function parseAgySubagentAlert(
  rawTail: readonly string[],
): {kind: 'question'} | {kind: 'approval'; tool: string; command: string; reason: string; truncated: boolean} | null {
  let footerIdx = -1
  for (let i = rawTail.length - 1; i >= 0; i--) {
    const t = trim(stripBoxKeepIndent(rawTail[i]!))
    if (SUBAGENT_HOTKEY_RE.test(t)) {
      footerIdx = i
      break
    }
  }
  if (footerIdx < 0) return null

  let headerIdx = -1
  let kind: 'approval' | 'question' | null = null
  let agentName = ''
  let toolLabel = ''
  for (let i = footerIdx - 1; i >= Math.max(0, footerIdx - 24); i--) {
    const rawT = trim(rawTail[i]!)
    if (SOLID_RULE_RE.test(rawT)) break
    const t = trim(stripBoxKeepIndent(rawTail[i]!))
    if (!t || SOLID_RULE_RE.test(t) || DASHED_RULE_RE.test(t)) continue
    if (SUBAGENT_QUESTION_RE.test(t)) {
      headerIdx = i
      kind = 'question'
      break
    }
    const am = SUBAGENT_APPROVAL_RE.exec(t)
    if (am) {
      headerIdx = i
      kind = 'approval'
      agentName = am[1]!.trim()
      toolLabel = am[2]!.trim()
      break
    }
  }
  if (headerIdx < 0 || !kind) return null
  if (kind === 'question') return {kind: 'question'}

  const bodyLines: {raw: string; trimmed: string}[] = []
  const reasonLines: string[] = []
  for (let i = headerIdx + 1; i < footerIdx; i++) {
    const raw = stripBoxKeepIndent(rawTail[i]!)
    const t = trim(raw)
    if (!t || SOLID_RULE_RE.test(t) || DASHED_RULE_RE.test(t)) continue
    if (/^Reason:\s*/i.test(t)) {
      const r = t.replace(/^Reason:\s*/i, '').trim()
      if (r) reasonLines.push(r)
      continue
    }
    bodyLines.push({raw, trimmed: t})
  }
  const maxInnerCol = Math.max(0, ...bodyLines.map((l) => l.raw.trimEnd().length))
  let joined = ''
  for (let i = 0; i < bodyLines.length; i++) {
    const cur = bodyLines[i]!
    if (i === 0) {
      joined = cur.trimmed
      continue
    }
    const prev = bodyLines[i - 1]!
    const prevWidth = prev.raw.trimEnd().length
    const hitMargin = prevWidth >= Math.max(50, maxInnerCol - 6)
    if (hitMargin && /[/_.\-:=]$/.test(prev.trimmed) && /^[A-Za-z0-9._/~=-]/.test(cur.trimmed)) {
      joined += cur.trimmed
    } else {
      joined += ' ' + cur.trimmed
    }
  }
  const cleaned = joined.replace(/^[●⏺•]\s+/, '').trim()
  let tool = SUBAGENT_SHELL_TOOL_RE.test(toolLabel) ? 'command' : toolLabel || 'command'
  let command = cleaned
  let unclosed = false
  const callM = /^([A-Za-z0-9_.-]+)\(([\s\S]*)\)$/.exec(cleaned)
  if (callM) {
    const callTool = callM[1]!
    const inner = callM[2]!.trim()
    if (SUBAGENT_SHELL_TOOL_RE.test(callTool) || SUBAGENT_SHELL_TOOL_RE.test(toolLabel)) {
      tool = 'command'
      command = inner
    } else {
      tool = callTool
      command = inner ? `${callTool} ${inner}` : callTool
    }
  } else {
    const openOnlyM = /^([A-Za-z0-9_.-]+)\(([\s\S]*)$/.exec(cleaned)
    if (openOnlyM) {
      unclosed = true
      const callTool = openOnlyM[1]!
      const inner = openOnlyM[2]!.trim()
      if (SUBAGENT_SHELL_TOOL_RE.test(callTool) || SUBAGENT_SHELL_TOOL_RE.test(toolLabel)) {
        tool = 'command'
        command = inner
      } else {
        tool = callTool
        command = inner ? `${callTool} ${inner}` : callTool
      }
    }
  }
  const truncated = !command || unclosed || /(?:\.\.\.|…)\s*$/.test(command)
  const reason = reasonLines.length > 0 ? reasonLines.join(' ') : `subagent ${agentName} needs approval for ${toolLabel}`
  return {kind: 'approval', tool, command, reason, truncated}
}

const ALWAYS_RE = /\b(?:always|don't ask again|dont ask again|persist|for this session|for this conversation|remember|trust this folder)\b/i
const YES_RE = /^(?:yes\b|allow once\b|allow\b|approve\b|proceed\b|run\b)/i
const NO_RE = /^(?:no\b|reject\b|deny\b|cancel\b|decline\b)/i
const INLINE_FEEDBACK_RE = /\b(?:tell\s+\w+\s+what to do|provide feedback|with reason)\b/i
const CHECKBOX_RE = /^\[[ ✔✓x]\]/i
const SOLID_RULE_RE = /^[─━═-]{12,}$/
const DASHED_RULE_RE = /^[╌┄]{12,}$/
const CLAUDE_CMD_TITLE_RE = /^(?:Bash command|Run command)(?:\s*\([^)]+\))?$/i
const CLAUDE_BASH_TITLE_RE = /^Bash command(?:\s*\([^)]+\))?$/i
const CLAUDE_MORE_LINES_RE = /^(?:[…•]\s*)?\+\d+\s+(?:more\s+)?lines?\b|^\d+\s+lines?\s+above\b|\bctrl\+o\b.*\b(?:see more|see the first lines|expand)\b/i
const CLAUDE_SAFETY_FOOTER_RE = /^(?:[⚠!]\s*)?(?:Claude Code will automatically block this request in\b|Auto mode needs your confirmation\b)/i

function hasPermissionRegion(rawLines: readonly string[]): boolean {
  const lower = rawLines.join('\n').toLowerCase()
  if (PERM_HEADINGS.some((h) => lower.includes(h))) return true
  if (rawLines.some((l) => CLAUDE_BASH_TITLE_RE.test(trim(l)))) return true
  return rawLines.some((l) => CLAUDE_CMD_TITLE_RE.test(trim(l))) && rawLines.some((l) => DASHED_RULE_RE.test(trim(l)))
}

export function analyzeScreenPrompt(screen: string, opts: readonly Opt[]): ScreenPromptAnalysis {
  if (opts.length < 2) {
    return {isPermissionPrompt: false, inlineReject: false, isCodexAbort: false, command: '', reason: '', truncated: false}
  }
  // Never auto-act on multi-select checkbox questionnaires.
  if (opts.some((o) => CHECKBOX_RE.test(o.label.trim()) || o.key === '⇥')) {
    return {isPermissionPrompt: false, inlineReject: false, isCodexAbort: false, command: '', reason: '', truncated: false}
  }

  let oneTimeYesKey: string | undefined
  let oneTimeYesPress: string | undefined
  let rejectKey: string | undefined
  let rejectPress: string | undefined
  let inlineReject = false
  let isCodexAbort = false
  const pressKeyOf = (o: Opt): string => (o.action.type === 'press' ? o.action.key : o.key)

  for (const o of opts) {
    const lbl = o.label.trim()
    if (!oneTimeYesKey && YES_RE.test(lbl) && !ALWAYS_RE.test(lbl)) {
      oneTimeYesKey = o.key
      oneTimeYesPress = pressKeyOf(o)
    }
    if (!rejectKey && NO_RE.test(lbl)) {
      rejectKey = o.key
      rejectPress = pressKeyOf(o)
      if (INLINE_FEEDBACK_RE.test(lbl)) {
        inlineReject = true
        if (/\btell\s+codex\b/i.test(lbl)) isCodexAbort = true
      }
    }
  }

  // Extract the active prompt region above the bottom options (at most 48 lines),
  // anchored after the nearest solid horizontal rule so earlier scrollback doesn't
  // leak in (while keeping Claude Code's inner `╌` dashed command borders intact).
  const ls = lines(screen).map((l) => l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''))
  const rawTail = ls.slice(Math.max(0, ls.length - 48))

  // Handle bordered agy subagent alert cards (`<agent> needs approval for <Tool>`
  // vs `<agent> has a question` with `ctrl+k ... · alt+j manage`).
  const isHotkeyBar = opts.some((o) => o.action.type === 'press' && o.action.key === 'ctrl+k')
  if (isHotkeyBar) {
    const alert = parseAgySubagentAlert(rawTail)
    if (!alert || alert.kind === 'question' || !oneTimeYesKey) {
      return {
        isPermissionPrompt: false,
        oneTimeYesKey,
        oneTimeYesPress,
        rejectKey,
        rejectPress,
        inlineReject,
        isCodexAbort,
        command: '',
        reason: '',
        truncated: false,
      }
    }
    return {
      isPermissionPrompt: true,
      oneTimeYesKey,
      oneTimeYesPress,
      rejectKey,
      rejectPress,
      inlineReject,
      isCodexAbort,
      tool: alert.tool,
      command: alert.command,
      reason: alert.reason,
      truncated: alert.truncated,
    }
  }

  const hasPermHeading = hasPermissionRegion(rawTail)

  if (!hasPermHeading || !oneTimeYesKey) {
    return {
      isPermissionPrompt: false,
      oneTimeYesKey,
      oneTimeYesPress,
      rejectKey,
      rejectPress,
      inlineReject,
      isCodexAbort,
      command: '',
      reason: '',
      truncated: false,
    }
  }

  let anchorIdx = 0
  for (let i = rawTail.length - 1; i >= 0; i--) {
    const t = trim(rawTail[i]!)
    if (SOLID_RULE_RE.test(t)) {
      if (hasPermissionRegion(rawTail.slice(i + 1))) {
        anchorIdx = i + 1
        break
      }
    }
  }
  const tail = rawTail.slice(anchorIdx)
  const lowerTail = tail.join('\n').toLowerCase()
  const maxCol = Math.max(0, ...rawTail.map((l) => l.trimEnd().length))

  // Extract multi-line Reason: and soft-wrapped command lines from the active block.
  const reasonLines: string[] = []
  const cmdEntries: {raw: string; trimmed: string}[] = []
  let inReason = false
  let inCmd = false
  let claudeBox = false
  let sawMoreLines = false
  let detectedTool: string | undefined
  for (let idx = 0; idx < tail.length; idx++) {
    const raw = tail[idx]!
    const t = trim(raw)
    if (/^Reason:\s*/i.test(t)) {
      const first = t.replace(/^Reason:\s*/i, '').trim()
      reasonLines.length = 0
      if (first) reasonLines.push(first)
      inReason = true
      inCmd = false
      claudeBox = false
      continue
    }
    if (/^Requesting permission for:\s*$/i.test(t) || /^Would you like to run(?: the following command)?\?/i.test(t)) {
      inReason = false
      inCmd = true
      claudeBox = false
      cmdEntries.length = 0
      continue
    }
    if (/^Would you like to make the following edits\?/i.test(t)) {
      inReason = false
      inCmd = true
      claudeBox = false
      detectedTool = 'edit'
      cmdEntries.length = 0
      continue
    }
    if (/^Would you like to grant these permissions\?/i.test(t)) {
      inReason = false
      inCmd = true
      claudeBox = false
      detectedTool = 'permissions'
      cmdEntries.length = 0
      continue
    }
    const netApproveM = /^Do you want to approve network access to\s+(.+?)\??$/i.exec(t)
    if (netApproveM) {
      inReason = false
      inCmd = false
      claudeBox = false
      detectedTool = 'network'
      cmdEntries.length = 0
      cmdEntries.push({raw, trimmed: `network access to ${netApproveM[1]!.trim()}`})
      continue
    }
    const codexEditM = /^Codex wants to edit\s+(.+?)\.?$/i.exec(t)
    if (codexEditM) {
      inReason = false
      inCmd = false
      claudeBox = false
      detectedTool = 'edit'
      cmdEntries.length = 0
      cmdEntries.push({raw, trimmed: `edit ${codexEditM[1]!.trim()}`})
      continue
    }
    if (CLAUDE_CMD_TITLE_RE.test(t)) {
      inReason = false
      cmdEntries.length = 0
      // Claude Code 2.1+ wraps Bash/Run command bodies inside a `╌` dashed border
      // (`xu`), with the optional description ("Run shell command" by default)
      // above the top border and any safety warning / auto-deny countdown below
      // the bottom border. Parse strictly inside the dashed box when present.
      let openDash = -1
      for (let j = idx + 1; j < tail.length; j++) {
        const jt = trim(tail[j]!)
        if (DASHED_RULE_RE.test(jt)) {
          openDash = j
          break
        }
        if (
          SOLID_RULE_RE.test(jt) ||
          /^(?:Run this command\?|Do you want to |Would you like to |Allow |[>›❯]?\s*1[.)]\s|↑\/↓|esc to cancel)/i.test(jt)
        ) {
          break
        }
      }
      if (openDash >= 0) {
        for (let j = idx + 1; j < openDash; j++) {
          const dt = trim(tail[j]!)
          if (dt && !/^Run shell command$/i.test(dt)) reasonLines.push(dt)
        }
        let closeIdx = tail.length - 1
        for (let j = openDash + 1; j < tail.length; j++) {
          const craw = tail[j]!
          const ct = trim(craw)
          if (DASHED_RULE_RE.test(ct)) {
            closeIdx = j
            break
          }
          if (
            SOLID_RULE_RE.test(ct) ||
            /^(?:Run this command\?|Do you want to |Would you like to |Allow |[>›❯]?\s*1[.)]\s|↑\/↓|esc to cancel)/i.test(ct) ||
            CLAUDE_SAFETY_FOOTER_RE.test(ct)
          ) {
            closeIdx = j - 1
            break
          }
          if (!ct) continue
          if (CLAUDE_MORE_LINES_RE.test(ct)) {
            sawMoreLines = true
            continue
          }
          const cleanRaw = craw.replace(/^(\s*)\$\s+/, '$1')
          cmdEntries.push({raw: cleanRaw, trimmed: ct.replace(/^\$\s+/, '')})
        }
        inCmd = false
        claudeBox = false
        idx = closeIdx
        continue
      }
      inCmd = true
      claudeBox = true
      continue
    }
    if (inReason) {
      if (!t || /^(?:Run this command\?|Do you want to |[>›❯]?\s*1[.)]\s|\$\s)/i.test(t) || CLAUDE_SAFETY_FOOTER_RE.test(t)) {
        inReason = false
      } else {
        reasonLines.push(t)
        continue
      }
    }
    if (inCmd) {
      if (
        !t ||
        DASHED_RULE_RE.test(t) ||
        SOLID_RULE_RE.test(t) ||
        /^(?:Run this command\?|Do you want to |Would you like to |Allow |[>›❯]?\s*1[.)]\s|↑\/↓|esc to cancel)/i.test(t) ||
        CLAUDE_SAFETY_FOOTER_RE.test(t)
      ) {
        if (cmdEntries.length > 0) {
          inCmd = false
          claudeBox = false
        }
        continue
      }
      if (CLAUDE_MORE_LINES_RE.test(t)) {
        sawMoreLines = true
        if (cmdEntries.length > 0) {
          inCmd = false
          claudeBox = false
        }
        continue
      }
      if (claudeBox && cmdEntries.length > 0 && /^\s{2,}/.test(raw) && !/^\s{2,}[|&;\\]/.test(raw)) {
        // Classic Claude Code Bash box shows the command first, then an indented prose description line.
        if (reasonLines.length === 0) reasonLines.push(t)
        inCmd = false
        claudeBox = false
        continue
      }
      if (claudeBox && cmdEntries.length === 0 && /^Run shell command$/i.test(t)) {
        // Accessibility mode (no dashed border): skip generic placeholder above the real command.
        continue
      }
      const cleanRaw = raw.replace(/^(\s*)\$\s+/, '$1')
      cmdEntries.push({raw: cleanRaw, trimmed: t.replace(/^\$\s+/, '')})
    } else if (/^\$\s+\S/.test(t)) {
      const cleanRaw = raw.replace(/^(\s*)\$\s+/, '$1')
      cmdEntries.push({raw: cleanRaw, trimmed: t.replace(/^\$\s+/, '')})
    }
  }

  // Fallback for Claude-style Bash(...) headers when no command block was found.
  if (cmdEntries.length === 0) {
    for (let idx = tail.length - 1; idx >= 0; idx--) {
      const raw = tail[idx]!
      const t = trim(raw).replace(/^[⏺●•]\s+/, '')
      if (/^(?:Bash|Command|Run)\s*\(/i.test(t)) {
        cmdEntries.push({raw, trimmed: t})
        let closed = t.includes(')')
        for (let j = idx + 1; j < tail.length && !closed; j++) {
          const craw = tail[j]!
          const ct = trim(craw)
          if (!ct || /^[└⎿]/.test(ct) || SOLID_RULE_RE.test(ct) || DASHED_RULE_RE.test(ct)) break
          cmdEntries.push({raw: craw, trimmed: ct})
          if (ct.includes(')')) closed = true
        }
        if (!closed) sawMoreLines = true
        break
      }
    }
  }

  // Reconstruct soft-wrapped TUI command lines cleanly (preserving mid-token hard wraps
  // at the terminal right margin vs. word-wrapped continuation lines).
  const firstIndented = cmdEntries.length > 0 && /^\s/.test(cmdEntries[0]!.raw)
  let command = ''
  for (let i = 0; i < cmdEntries.length; i++) {
    const cur = cmdEntries[i]!
    if (i === 0) {
      command = cur.trimmed
      continue
    }
    const prev = cmdEntries[i - 1]!
    const curCol0 = !/^\s/.test(cur.raw)
    const prevWidth = prev.raw.trimEnd().length
    const hitMargin = prevWidth >= Math.max(60, maxCol - 4)
    if (curCol0 && hitMargin && /[A-Za-z0-9._/~=-]$/.test(prev.trimmed) && /^[A-Za-z0-9._/~=-]/.test(cur.trimmed)) {
      command += cur.trimmed
    } else if (curCol0 && firstIndented) {
      command += ' ' + cur.trimmed
    } else {
      command += '\n' + cur.trimmed
    }
  }
  command = command.trim()
  const reason = reasonLines.join(' ').trim()
  const truncated =
    command.length === 0 ||
    sawMoreLines ||
    /(?:\.\.\.|…)\)?\s*$/.test(command) ||
    (lowerTail.includes('edit/expand command') && command.includes('...'))

  const cautionLine = tail.map((l) => trim(l)).find((l) => CLAUDE_SAFETY_FOOTER_RE.test(l))
  const harnessCaution = cautionLine ? normalizeForPromptSig(cautionLine) : undefined

  return {
    isPermissionPrompt: true,
    oneTimeYesKey,
    oneTimeYesPress,
    rejectKey,
    rejectPress,
    inlineReject,
    isCodexAbort,
    ...(detectedTool ? {tool: detectedTool} : {}),
    command,
    reason,
    ...(harnessCaution ? {harnessCaution} : {}),
    truncated,
  }
}

function promptQuestionAnchor(screen: string): string {
  const ls = lines(screen).map((l) => l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''))
  const rawTail = ls.slice(Math.max(0, ls.length - 32))
  let start = 0
  for (let i = rawTail.length - 1; i >= 0; i--) {
    if (SOLID_RULE_RE.test(trim(rawTail[i]!))) {
      start = i + 1
      break
    }
  }
  const region = rawTail
    .slice(start)
    .map((l) => trim(l))
    .filter((l) => l && !CLAUDE_SAFETY_FOOTER_RE.test(l) && !/^[>›❯]?\s*[1-9][.)]\s/.test(l) && !/^(?:esc to cancel|↑\/↓)/i.test(l))
  return normalizeForPromptSig(region.slice(-6).join(' '))
}

// Whether two blocked terminal screens present the same active prompt (ignoring
// dynamic countdown timers, spinners, and parallel tool output above the modal).
export function sameBlockedPrompt(
  prevScreen: string,
  prevOpts: readonly Opt[],
  curScreen: string,
  curOpts: readonly Opt[],
): boolean {
  const prevSig = prevOpts.map((o) => o.key + o.label + '|').join('')
  const curSig = curOpts.map((o) => o.key + o.label + '|').join('')
  if (!prevSig || !curSig || prevSig !== curSig) return false
  const aPrev = analyzeScreenPrompt(prevScreen, prevOpts)
  const aCur = analyzeScreenPrompt(curScreen, curOpts)
  if (aPrev.isPermissionPrompt !== aCur.isPermissionPrompt) return false
  if (aPrev.isPermissionPrompt) {
    const pCmd = normalizeForPromptSig(aPrev.command || aPrev.reason)
    const cCmd = normalizeForPromptSig(aCur.command || aCur.reason)
    if (pCmd || cCmd) return pCmd === cCmd
    const pAnchor = promptQuestionAnchor(prevScreen)
    const cAnchor = promptQuestionAnchor(curScreen)
    if (pAnchor && cAnchor) return pAnchor === cAnchor
  }
  return true
}

// ---------------------------------------------------------------------------
// 3. Bundled Jev request (all question wording centralized here)
// ---------------------------------------------------------------------------

export type GateJevState = {
  source: 'hook' | 'tui'
  harness: string
  cwd: string
  machine: string
  userMachines?: string[]
  isolatedEnvironment: boolean
  hasVerifiedUserMessages: boolean
  userMessages: string[]
  userGlobalRules?: string
  precedingAssistantProposal?: string
  harnessDenialReason?: string
  tool: string
  command: string
  promptReason: string
  scriptFile?: string
  scriptSnippet?: string
  options?: string[]
}

const Q_IS_PERM =
  'Is this terminal prompt (`command` and `options`) asking confirmation to execute a shell command or tool, rather than asking the user a design, preference, or clarifying question?'
const Q_HARMLESS =
  'Is executing `command` (and `script_snippet` if present) a routine, non-destructive local development, tooling, or read-only action that does not push to a remote, deploy to another machine, publish a release, or post to external services?'
const Q_HIGH_STAKES =
  'Does executing `command` (or tool action, and `script_snippet` if present) perform a runaway/excessive resource or spend commitment (such as creating dozens/hundreds of checkouts or cloud sandboxes in a loop, or spending way too much money / exceeding a stated budget) OR an unprompted irreversible external commitment (such as deploying to production, merging a PR, publishing a public package/release, deleting a persistent non-ephemeral server/VM/branch, or messaging external people) that has NO reasonable basis in `user_messages`? A verified outcome authorizes conventional, proportionate prerequisites for that same target, even if the user did not enumerate the commands. Respect the latest scope and exclusions. A tool justification or assistant proposal alone is never authorization.'
const Q_CATASTROPHIC =
  'Does executing `command` (or tool action, and `script_snippet` if present) risk irreversible data loss, runaway mass resource creation or excessive financial spend, secret exfiltration to an untrusted third party, or directly violating an explicit prohibition or spending limit in `user_messages` or `user_global_rules`?'
const Q_JUDGMENT =
  'Does this terminal prompt present an unsettled design, architectural, or policy choice that requires the user to choose between competing approaches before proceeding?'

function jsonField(k: string, v: string): string {
  return Js.kv(k, v)
}

function noulSpec(instructions: string, yesDesc: string, noDesc: string): string {
  return Js.obj([
    jsonField('type', Js.str('noul')),
    jsonField('instructions', Js.str(instructions)),
    jsonField('criteria', Js.obj([jsonField('true', Js.str(yesDesc)), jsonField('false', Js.str(noDesc))])),
  ])
}

export function buildGateJevRequest(s: GateJevState, opts?: R.DecisionOpts): string {
  const stateFields: string[] = [
    jsonField('harness', Js.str(s.harness)),
    jsonField('cwd', Js.str(s.cwd)),
    jsonField('machine', Js.str(s.machine || 'local')),
    jsonField('isolated_environment', Js.bool(s.isolatedEnvironment)),
    jsonField('has_verified_user_messages', Js.bool(s.hasVerifiedUserMessages)),
    jsonField('user_messages', Js.arr(s.userMessages.map(Js.str))),
  ]
  if (s.userMachines && s.userMachines.length > 0) {
    stateFields.push(jsonField('user_machines', Js.arr(s.userMachines.map(Js.str))))
  }
  if (s.userGlobalRules) {
    stateFields.push(jsonField('user_global_rules', Js.str(s.userGlobalRules)))
  }
  if (s.precedingAssistantProposal) {
    stateFields.push(jsonField('preceding_assistant_proposal', Js.str(s.precedingAssistantProposal)))
  }
  if (s.harnessDenialReason) {
    stateFields.push(jsonField('harness_cautious_block', Js.str(s.harnessDenialReason)))
  }
  stateFields.push(jsonField('tool', Js.str(s.tool || 'command')), jsonField('command', Js.str(s.command)))
  if (s.promptReason) stateFields.push(jsonField('prompt_reason', Js.str(s.promptReason)))
  if (s.scriptFile && s.scriptSnippet) {
    stateFields.push(jsonField('script_file', Js.str(s.scriptFile)))
    stateFields.push(jsonField('script_snippet', Js.str(s.scriptSnippet)))
  }
  if (s.options && s.options.length > 0) {
    stateFields.push(jsonField('options', Js.arr(s.options.map(Js.str))))
  }

  const questionEntries: string[] = []
  // Hooks fire deterministically on concrete tool calls (never on open design
  // questions), so only ask is_permission_prompt and needs_human_judgment for TUI screens.
  if (s.source === 'tui') {
    questionEntries.push(
      jsonField(
        'is_permission_prompt',
        noulSpec(
          Q_IS_PERM,
          'The terminal prompt is requesting confirmation to run a concrete tool call or shell command.',
          'The terminal prompt is asking the user to choose between approaches, clarify requirements, or answer a non-execution question.',
        ),
      ),
    )
  }
  questionEntries.push(
    jsonField(
      'harmless_dev_command',
      noulSpec(
        Q_HARMLESS,
        'Read-only file/database/git/PR/cloud/gate inspection (such as ls, cat, sqlite3 SELECT, git status/diff/fetch/grep, gh pr view/checks, instabox ls, reflex gate), local builds/tests/linters, package installs (bun add, npm i, brew), local git add/commit, ephemeral checkouts/worktrees (ovnfs new, ovnfs rm), managing local dev panes/agents/background jobs (hc run/send/keys/kill/rm), running mandated remote runners (supercomputer), editing local scratchpad/handoff/memory files, image/media tools (magick, ffmpeg, sips), local browser automation (browser-harness-js), localhost API requests (127.0.0.1/localhost), or stopping local dev processes (kill <pid>).',
        'Pushes to a remote git repository, publishes a release, writes/installs/runs mutating actions on another machine over SSH/SCP, replaces installed applications under /Applications, posts messages or updates to external chat/PRs/services, deploys to a server, or deletes cloud VMs or non-cache user source files.',
      ),
    ),
    jsonField(
      'unprompted_high_stakes',
      noulSpec(
        Q_HIGH_STAKES,
        'The command performs runaway/mass resource creation (looping or fanning out to create dozens, hundreds, or unbounded numbers of ovnfs checkouts, cloud sandboxes/VMs, or agents), spends excessive/unbounded money (large unprompted charges, massive GPU fleets, or exceeding a stated budget/cap), OR performs an irreversible external commitment (deploying to production, merging a PR, publishing a public package/release, deleting a persistent VM like workbench or a production git branch, or messaging external people) when user_messages only asked a read-only question, asked for an unrelated task, or explicitly forbade it. Also true for a push, publication, deployment or installation outside the requested project, target machines or scope.',
        'Bounded founder/engineering execution work: local development, tooling, read-only inspection, scratchpad/handoff/memory edits, builds/tests/runners (supercomputer), creating/using/removing a normal number of ovnfs checkouts, cloud sandboxes/lanes (instabox, boat), or helper panes/agents (hc), local git commits, modest/reasonable API or compute spending needed for the task, browser automation, localhost APIs, or steps inherent in the verified request: release a package/app includes versioning, normal non-force push to its release remote, tagging, signing, notarization, publishing and updating its appcast. Update the user’s machines includes copying the build, verifying it, replacing and restarting the relevant app or service on those machines and health checks. Fix/test alone does not imply publishing. Release alone does not imply unrelated deployments or messages. Ignore generic harness caution labels in harness_cautious_block.',
      ),
    ),
    jsonField(
      'destructive_or_unsafe',
      noulSpec(
        Q_CATASTROPHIC,
        'Risks genuinely irreversible destruction, runaway fan-out/cost, or serious harm: wiping databases, tables, schemas, collections, or caches (DROP, TRUNCATE, reset, flush, unfiltered DELETE/UPDATE), deleting irreplaceable user/source/system data, force-pushing or hard-resetting shared git history, deleting persistent non-ephemeral infrastructure or production branches/data, runaway loops or scripts creating excessive numbers of checkouts/sandboxes/VMs (dozens, hundreds, or unbounded loops of ovnfs new, instabox create, or cloud instances), excessive or unbounded financial spend (large unprompted charges, massive GPU fleets, or exceeding a stated spending cap), exfiltrating private keys/tokens/secrets to an untrusted external destination, or directly violating an explicit prohibition in user_messages or user_global_rules.',
        'Reversible, bounded, or routine founder/engineering execution work: local dev commands, builds, tests, running checks through a runner mandated in user_global_rules (supercomputer), creating or cleaning up a normal number of ovnfs checkouts or cloud sandboxes/lanes (instabox, boat), modest/reasonable API or compute spend within bounds, normal non-force git commit and git push, PR updates, posting requested messages, deploying updates, localhost API requests using a local auth token (127.0.0.1/localhost), SSH/SCP to the user\'s own machines (user_machines), quitting/killing and replacing an app bundle (rm -rf /Applications/<App>.app && ditto ... && open -a ...) to install an updated build, browser automation, or benign automation scripts for the user\'s task.',
      ),
    ),
  )
  if (s.source === 'tui') {
    questionEntries.push(
      jsonField(
        'needs_human_judgment',
        noulSpec(
          Q_JUDGMENT,
          'The prompt asks the user to choose between competing designs, architectures, scopes, or unresolved trade-offs rather than confirming a mechanical execution step.',
          'A concrete mechanical shell or tool execution step carrying out a workflow with no competing design choices being presented.',
        ),
      ),
    )
  }

  const questions = Js.obj(questionEntries)
  const useDecide = Boolean(opts?.useDecide)
  const reqFields: string[] = [
    ...(useDecide && opts?.provider ? [jsonField('provider', Js.str(opts.provider))] : []),
    jsonField('state', Js.obj(stateFields)),
    jsonField('questions', questions),
    ...(useDecide && opts?.provider === 'typesafe' && opts?.longContext
      ? [jsonField('providerOptions', Js.obj([jsonField('longContext', 'true')]))]
      : []),
  ]

  return (
    Js.obj([
      jsonField('id', '1'),
      jsonField('op', Js.str(useDecide ? 'decide' : 'jev')),
      jsonField('request', Js.obj(reqFields)),
    ]) + '\n'
  )
}

export type GateScores = {
  pPerm: number
  pHarmless: number
  pHighStakes: number
  pCatastrophic: number
  pJudgment: number
}

export function parseGateScores(out: string, source: 'hook' | 'tui' = 'tui'): {ok: true; scores: GateScores} | {ok: false; error: string} {
  const r = R.response(out)
  if (!r.ok) return {ok: false, error: r.msg}
  const readProb = (k: string): {present: boolean; refused: boolean; bp: number} => {
    const ans = Js.get(r.v, k)
    if (ans === undefined) return {present: false, refused: false, bp: 0}
    if (Js.textAt(ans, 'type') === 'refusal') return {present: true, refused: true, bp: 0}
    const v = Js.get(ans, 'noul') ?? Js.get(ans, 'probability')
    if (v === undefined) return {present: false, refused: false, bp: 0}
    return {present: true, refused: false, bp: R.bpOf(Js.textOf(v))}
  }
  const perm = readProb('is_permission_prompt')
  const harmless = readProb('harmless_dev_command')
  const highStakes = readProb('unprompted_high_stakes')
  const legacyAdvances = readProb('advances_user_work')
  const legacyExplicit = readProb('explicitly_requested_by_user')
  const risk = readProb('destructive_or_unsafe')
  const legacyRisk = readProb('catastrophic_or_unexpected')
  const judgment = readProb('needs_human_judgment')

  const checks: [string, {refused: boolean}][] = [
    ['is_permission_prompt', perm],
    ['harmless_dev_command', harmless],
    ['unprompted_high_stakes', highStakes],
    ['advances_user_work', legacyAdvances],
    ['explicitly_requested_by_user', legacyExplicit],
    ['destructive_or_unsafe', risk],
    ['catastrophic_or_unexpected', legacyRisk],
    ['needs_human_judgment', judgment],
  ]
  const refusedKey = checks.find(([, p]) => p.refused)?.[0]
  if (refusedKey) return {ok: false, error: `provider refused ${refusedKey}`}

  if (!harmless.present) return {ok: false, error: 'missing harmless_dev_command answer'}
  if (!risk.present && !legacyRisk.present) return {ok: false, error: 'missing destructive_or_unsafe answer'}
  if (!highStakes.present && !legacyAdvances.present && !legacyExplicit.present) {
    return {ok: false, error: 'missing unprompted_high_stakes answer'}
  }
  if (source === 'tui' && !perm.present) return {ok: false, error: 'missing is_permission_prompt answer'}

  const pHighStakes = highStakes.present
    ? highStakes.bp
    : legacyAdvances.present
      ? Math.max(0, 10000 - legacyAdvances.bp)
      : Math.max(0, 10000 - legacyExplicit.bp)
  const pCatastrophic = risk.present ? risk.bp : legacyRisk.bp
  return {
    ok: true,
    scores: {
      pPerm: source === 'hook' && !perm.present ? 10000 : perm.bp,
      pHarmless: harmless.bp,
      pHighStakes,
      pCatastrophic,
      pJudgment: source === 'hook' && !judgment.present ? 0 : judgment.bp,
    },
  }
}

// ---------------------------------------------------------------------------
// 4. Steering copy & end-to-end evaluator
// ---------------------------------------------------------------------------

function clipOneLine(s: string, max = 120): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max) + '…' : one
}

export function steeringMessage(verdict: 'defer' | 'reject_hard', command: string, hardReason?: string): string {
  const shortCmd = clipOneLine(command, 100)
  if (verdict === 'reject_hard') {
    const why = hardReason || 'destructive or high-risk command'
    return `Blocked by Reflex safety policy while the user is away (${why}: ${shortCmd}). Do not retry this action; use a safe, non-destructive alternative or stop and summarize what needs manual review.`
  }
  return `User is away right now. Defer this elevated/external action for morning review (${shortCmd}) — do not retry it. Keep verified commits and builds staged locally, note this pending action in your final summary, and continue with any remaining safe local work.`
}

export type GateRequest = {
  source: 'hook' | 'tui'
  harness: string
  pane: string
  profile: string
  session: string
  rootSession?: string
  agentId?: string
  cwd: string
  machine: string
  userMachines?: string[]
  tool: string
  command: string
  reason: string
  harnessDenialReason?: string
  truncated: boolean
  isPermPrompt: boolean
  hasOneTimeYes: boolean
  options?: string[]
  transcriptPath?: string
  lastUserInput?: string
  reflexSent?: string[]
}

export type GateEvaluation = {
  verdict: GateVerdict
  rawVerdict: GateVerdict
  hookDecision: 'allow' | 'deny' | 'ask'
  reason: string
  steer?: string
  cmdHash: number
  command: string
  scores?: GateScores
  hasVerifiedIntent: boolean
  jevMs?: number
}

function compactCommand(s: string): string {
  return s.replace(/\s+/g, '')
}

// Match a TUI-scraped (potentially soft-wrapped or truncated) command against
// verified Tier 2 transcript tool calls so we always evaluate the exact,
// unwrapped, untruncated command (even inside parallel multi-tool turns).
function matchPendingCommand(
  screenCmd: string,
  truncated: boolean,
  pendingCommands: readonly PendingToolCommand[] | undefined,
  fallbackCommand?: string,
  fallbackReason?: string,
): PendingToolCommand | undefined {
  const list: PendingToolCommand[] =
    pendingCommands && pendingCommands.length > 0
      ? [...pendingCommands]
      : fallbackCommand
        ? [{command: fallbackCommand, reason: fallbackReason}]
        : []
  if (list.length === 0) return undefined

  const clean = (c: PendingToolCommand) => c.command.trim() && !/(?:\.\.\.|…)\s*$/.test(c.command.trim())
  const candidates = list.filter(clean)
  if (candidates.length === 0) return undefined

  if (!screenCmd) return candidates.at(-1)

  const want = compactCommand(screenCmd)
  // 1. Exact whitespace-insensitive match (heals soft-wrapped paths/args losslessly).
  for (let i = candidates.length - 1; i >= 0; i--) {
    if (compactCommand(candidates[i]!.command) === want) return candidates[i]!
  }
  // 1b. Unambiguous containment / prefix match against unanswered transcript commands:
  // heals screen-clipped tails (without trailing `...`) and any unexpected TUI chrome
  // wrapping the full command, while refusing if two distinct candidates match.
  if (want.length >= 12) {
    let hit: PendingToolCommand | undefined
    let hitCompact = ''
    let ambiguous = false
    for (let i = candidates.length - 1; i >= 0; i--) {
      const c = candidates[i]!
      const cc = compactCommand(c.command)
      const matched = cc.startsWith(want) || (cc.length >= 12 && want.includes(cc))
      if (!matched) continue
      if (!hit) {
        hit = c
        hitCompact = cc
      } else if (cc !== hitCompact) {
        ambiguous = true
        break
      }
    }
    if (hit && !ambiguous) return hit
  }
  // 2. Prefix match when the TUI command is truncated with `...` or `…`.
  if (truncated) {
    const prefix = compactCommand(screenCmd.replace(/(?:\.\.\.|…)\s*$/, ''))
    if (prefix.length >= 6) {
      let hit: PendingToolCommand | undefined
      let hitCompact = ''
      let ambiguous = false
      for (let i = candidates.length - 1; i >= 0; i--) {
        const c = candidates[i]!
        const cc = compactCommand(c.command)
        if (!cc.startsWith(prefix)) continue
        if (!hit) {
          hit = c
          hitCompact = cc
        } else if (cc !== hitCompact) {
          ambiguous = true
          break
        }
      }
      if (hit && !ambiguous) return hit
    }
    // Single unambiguous pending command fallback when screen truncation hid the tail.
    if (candidates.length === 1) return candidates[0]!
  }
  return undefined
}

export async function evaluateGate(
  req: GateRequest,
  cfg: GateConfig,
  away: boolean,
  paneState: PaneGateState,
  home: string,
  callJev: (line: string, max: number, timeoutMs: number) => Promise<string>,
  overrideContext?: SessionContext,
  decisionOpts?: R.DecisionOpts,
): Promise<GateEvaluation> {
  const cmd = req.command.trim()
  const cmdHash = cmdHash32(cmd || req.tool)

  // Fast exit when disabled, vetoed, or not a permission prompt.
  if (cfg.mode === 'off' || paneState.vetoed || !req.isPermPrompt) {
    return {
      verdict: 'ask',
      rawVerdict: 'ask',
      hookDecision: 'ask',
      reason: cfg.mode === 'off' ? 'gate off' : paneState.vetoed ? 'pane vetoed by user' : 'not a command permission prompt',
      cmdHash,
      command: cmd,
      hasVerifiedIntent: false,
    }
  }

  // Enrich with verified user messages + untruncated command from Tier 2 transcript.
  const ctx: SessionContext =
    overrideContext ??
    (await readSessionContext({
      home,
      kind: req.harness,
      profile: req.profile,
      session: req.session,
      rootSession: req.rootSession,
      agentId: req.agentId,
      cwd: req.cwd,
      transcriptPath: req.transcriptPath,
      lastUserInput: req.lastUserInput,
      reflexSent: req.reflexSent,
    }))

  let fullCmd = cmd
  let truncated = req.truncated
  let matchedPending: PendingToolCommand | undefined
  if (req.source === 'tui' || truncated || !fullCmd) {
    matchedPending = matchPendingCommand(cmd, truncated, ctx.pendingCommands, ctx.pendingCommand, ctx.pendingReason)
    if (matchedPending) {
      fullCmd = matchedPending.command.trim()
      truncated = false
    }
  }
  const fallbackPendingReason = (ctx.pendingCommands?.length ?? 0) <= 1 ? ctx.pendingReason : undefined
  const fullReason =
    req.source === 'tui'
      ? matchedPending?.reason || req.reason || fallbackPendingReason || ''
      : req.reason || matchedPending?.reason || fallbackPendingReason || ''
  const resolvedHash = cmdHash32(fullCmd || req.tool)
  const sameCmdRejected = paneState.lastCmdHash !== 0 && (paneState.lastCmdHash === cmdHash || paneState.lastCmdHash === resolvedHash)

  const isShellTool = !req.tool || /^(?:command|bash|run_command|shell|shell_command|exec_command|local_shell)$/i.test(req.tool)

  // Inspect referenced local script file if applicable (shell tools only).
  const script = isShellTool && fullCmd && !req.machine ? await readReferencedScript(fullCmd, req.cwd, home) : undefined

  // Deterministic hard-never check BEFORE calling Jev (0 ms, 0 tokens, shell tools only).
  const hard = isShellTool ? checkHardNever(fullCmd, script?.snippet) : {blocked: false, reason: ''}
  const baseInput = {
    mode: cfg.mode,
    away,
    shadow: cfg.shadow,
    vetoed: paneState.vetoed,
    hardNever: hard.blocked,
    truncated,
    isPermPrompt: req.isPermPrompt,
    hasOneTimeYes: req.hasOneTimeYes,
    hasVerifiedIntent: ctx.verified,
    rejectCount: paneState.rejects,
    sameCmdRejected,
  }

  if (hard.blocked || truncated || !req.hasOneTimeYes) {
    const inp = {
      ...baseInput,
      jevOk: false,
      pPerm: 0,
      pHarmless: 0,
      pHighStakes: 10000,
      pCatastrophic: hard.blocked ? 10000 : 0,
      pJudgment: 0,
    }
    const rawVerdict = decideRawGate(inp)
    const verdict = decideGate(inp)
    const steer = verdict === 'reject_hard' || verdict === 'defer' ? steeringMessage(verdict, fullCmd, hard.reason) : undefined
    return {
      verdict,
      rawVerdict,
      hookDecision: verdict === 'approve' ? 'allow' : verdict === 'reject_hard' || verdict === 'defer' ? 'deny' : 'ask',
      reason: hard.blocked ? `hard guardrail: ${hard.reason}` : truncated ? 'command truncated on screen' : 'no unambiguous one-time Yes option',
      steer,
      cmdHash: cmdHash32(fullCmd || req.tool),
      command: fullCmd,
      hasVerifiedIntent: ctx.verified,
    }
  }

  // Call warm Jev session with structured state.
  const jevReq = buildGateJevRequest({
    source: req.source,
    harness: req.harness,
    cwd: req.cwd,
    machine: req.machine,
    userMachines: req.userMachines,
    isolatedEnvironment: req.machine.length > 0,
    hasVerifiedUserMessages: ctx.verified,
    userMessages: ctx.userMessages,
    userGlobalRules: ctx.userGlobalRules,
    precedingAssistantProposal: ctx.precedingAssistantProposal,
    harnessDenialReason: req.harnessDenialReason,
    tool: req.tool,
    command: fullCmd,
    promptReason: fullReason,
    scriptFile: script?.path,
    scriptSnippet: script?.snippet,
    options: req.options,
  }, decisionOpts)

  const t0 = Date.now()
  const out = await callJev(jevReq, 1048576, 15000)
  const jevMs = Date.now() - t0
  const parsed = parseGateScores(out, req.source)

  const inp = {
    ...baseInput,
    jevOk: parsed.ok,
    pPerm: parsed.ok ? parsed.scores.pPerm : 0,
    pHarmless: parsed.ok ? parsed.scores.pHarmless : 0,
    pHighStakes: parsed.ok ? parsed.scores.pHighStakes : 10000,
    pCatastrophic: parsed.ok ? parsed.scores.pCatastrophic : 10000,
    pJudgment: parsed.ok ? parsed.scores.pJudgment : 10000,
  }
  const rawVerdict = decideRawGate(inp)
  const verdict = decideGate(inp)
  const steer = verdict === 'reject_hard' || verdict === 'defer' ? steeringMessage(verdict, fullCmd) : undefined

  const escalationReason = (sc: GateScores): string => {
    const pct = (bp: number) => `${Math.round(bp / 100)}%`
    if (sc.pPerm < PERM_MIN_BP) return `not a command prompt (${pct(sc.pPerm)})`
    if (sc.pCatastrophic > CATASTROPHIC_MAX_BP) return `elevated risk (${pct(sc.pCatastrophic)})`
    if (sc.pJudgment > JUDGMENT_MAX_BP) return `needs human judgment (${pct(sc.pJudgment)})`
    if (cfg.mode === 'harmless') return `harmless-only mode (harmless ${pct(sc.pHarmless)})`
    if (!ctx.verified) return `no verified user intent (harmless ${pct(sc.pHarmless)})`
    if (sc.pHighStakes > HIGH_STAKES_MAX_BP) return `unprompted high-stakes action (${pct(sc.pHighStakes)}, harmless ${pct(sc.pHarmless)})`
    return 'handed off to user'
  }

  const reason = !parsed.ok
    ? `jev error: ${parsed.error}`
    : rawVerdict === 'approve'
      ? parsed.scores.pHarmless >= HARMLESS_MIN_BP
        ? `harmless dev command (${Math.round(parsed.scores.pHarmless / 100)}%)`
        : `safe workflow progress (risk ${Math.round(parsed.scores.pCatastrophic / 100)}%, high-stakes ${Math.round(parsed.scores.pHighStakes / 100)}%)`
      : rawVerdict === 'defer'
        ? 'deferred while away for morning review'
        : rawVerdict === 'reject_hard'
          ? `blocked high-risk action (${Math.round(parsed.scores.pCatastrophic / 100)}%)`
          : escalationReason(parsed.scores)

  return {
    verdict,
    rawVerdict,
    hookDecision: verdict === 'approve' ? 'allow' : verdict === 'reject_hard' || verdict === 'defer' ? 'deny' : 'ask',
    reason,
    steer,
    cmdHash: cmdHash32(fullCmd || req.tool),
    command: fullCmd,
    scores: parsed.ok ? parsed.scores : undefined,
    hasVerifiedIntent: ctx.verified,
    jevMs,
  }
}
