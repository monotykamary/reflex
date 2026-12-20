// Read only controls belonging to the active card. Terminal output and diff
// content can themselves contain commands, permission headings and choices.
export function fabricMenu(rows: readonly string[]) {
  const at = rows.findLastIndex(r => r.includes('│ Approval required: '))
  if (at < 1 || !/┌─+┐/.test(rows[at - 1]!)) return
  const title = /│ Approval required: ([\w.-]+)\s*│/.exec(rows[at]!)
  const divider = at + (/├─+┤/.test(rows[at + 1] ?? '') ? 1 : 2)
  if (!title || !/├─+┤/.test(rows[divider] ?? '') || !/└─+┘/.test(rows[divider + 3] ?? '')) return
  const allow = /│ (→ |  )Allow once\s+(.*?)\s*│/.exec(rows[divider + 1] ?? '')
  const deny = /│ (→ |  )Deny\s+Block this tool call/.exec(rows[divider + 2] ?? '')
  if (!allow || !deny || allow[1] === deny[1]) return
  return {tool: title[1]!, args: allow[2]!, selected: allow[1] === '→ ' ? 0 : 1}
}

// Amp 0.0.1797782441 queues other tool requests *below* the active card.
// Enter can persist an allow-all rule if focus moves. Only delegate decisions
// on structured input; the TUI fallback is a manual handoff with no keys.
export function ampMenu(rows: readonly string[]) {
  const top = rows.findLastIndex(r => /^╭─+ Approval Required ─+╮$/.test(r.trim()))
  if (top < 0) return
  const end = rows.findLastIndex(r => /^╰─+ ↑\/↓\/j\/k move · Enter select · Esc cancel ─╯$/.test(r.trim()))
  if (end <= top) return
  const tail = rows.slice(end + 1).map(r => r.trim()).filter(Boolean)
  if (!/^╰ [∼≈] Running Tools ─.*╯$/.test(tail.at(-1) ?? '')) return
  const card = rows.slice(top + 1, end).map(r => r.trim()).filter(Boolean)
  if (card.some(r => !/^│.*│$/.test(r))) return
  const content = card.map(r => r.slice(1, -1).trim()).filter(Boolean)
  const choices = content.slice(-4)
  if (choices.filter(r => r.startsWith('‣ ')).length !== 1 ||
      choices.map(r => r.replace(/^‣ /, '')).join('\n') !==
        'Allow Once\nReject with feedback\nAllow All for This Session\nAllow All for Every Session') return
  return content.slice(0, -4).join('\n')
}

// OpenCode's horizontal selection is indicated by color. Plain text cannot
// identify the selected button, so hand it off without manufacturing keys.
export function openCodeMenu(rows: readonly string[]) {
  const at = rows.findLastIndex(r => /Permission required:\s*\S/i.test(r))
  if (at < 0) return
  const buttons = rows.findLastIndex(r => /Allow once\s+Always allow\s+Reject/.test(r))
  const footer = rows.slice(buttons + 1).map(r => r.trim()).filter(Boolean)
  if (buttons <= at || footer.length > 3 || footer.some(r => /^[>›❯]/.test(r))) return
  return rows.slice(at, buttons).map(r => r.trim()).join('\n')
}

// The overflow marker outlives menu focus when Claude opens its editor.
export function claudeHiddenLines(screen: string) {
  const rows = screen.split('\n').map(r => r.trim()).filter(Boolean)
  const at = rows.lastIndexOf('Do you want to proceed?')
  if (at < 0 || !/^(?:❯\s*)?1\. Yes$/.test(rows[at + 1] ?? '')) return
  // Ignore a previous prompt in scrollback and overflow markers in a draft.
  const end = rows.findIndex((r, i) => i > at && /^↑\s*\d+ more lines?$/i.test(r))
  if (end < 0 || !/^(?:❯\s*)?[2-9]\. No$/.test(rows[end - 1] ?? '')) return
  const after = rows.slice(end + 1)
  const footer = after.findIndex(r => /^send or clear your message to answer/i.test(r))
  if (after.slice(0, footer < 0 ? after.length : footer).some(r => /^(?:❯\s*)?1\. /.test(r))) return
  return rows[end]!.match(/\d+/)![0]
}

// Claude can keep reporting "working" while a command prompt owns input.
// A long command can scroll the entire Bash heading off the visible screen.
export function claudeProceed(rows: readonly string[]) {
  const tail = rows.slice(-16).map(r => r.trim()).filter(Boolean)
  const at = tail.lastIndexOf('Do you want to proceed?')
  if (at < 0 || !/\besc to cancel$/i.test(tail.at(-1) ?? '')) return
  const menu = tail.slice(at + 1, -1)
  const clipped = /^↑\s*\d+ more lines?$/i.test(menu.at(-1) ?? '')
  if (clipped) menu.pop()
  if (!/^(?:❯\s*)?1\. Yes$/.test(menu[0] ?? '') ||
      !/^(?:❯\s*)?[2-9]\. No$/.test(menu.at(-1) ?? '') ||
      menu.filter(r => /^❯\s*[1-9]\. /.test(r)).length !== 1) return
  return {clipped}
}

export function focusedPermission(kind: string, screen: string): boolean {
  const rows = screen.trimEnd().split('\n')
  const tail = rows.slice(-14).map(r => r.trim()).filter(Boolean)
  const last = tail.at(-1) ?? ''
  const first = tail.findLastIndex(r => /^[>›❯]?\s*1\. Yes\b/.test(r))
  const choices = tail.slice(first)
  switch (kind) {
    case 'agy':
      return first > 0 && /^(?:Accept this file edit|Allow creation of this file|Run this command|Allow access to this [^?]+)\?$/.test(tail[first - 1]!) &&
        choices.some(r => /^> [1-9]\. /.test(r)) && /^>?\s*[2-9]\. No,/.test(tail.at(-3) ?? '') &&
        /^↑\/↓ Navigate/.test(tail.at(-2) ?? '') && /^esc to cancel/i.test(last)
    case 'codex':
      return first >= 0 && rows.some(r => /^(?:Would you like to (?:make the following edits|grant these permissions|run the following command)\?|Codex wants to edit |Do you want to approve network access to )/.test(r.trim())) &&
        choices.some(r => /^› [1-9]\. /.test(r)) &&
        /^›?\s*[2-9]\. No, (?:and tell Codex|cancel)/.test(/^enter (?:confirm|to confirm)/i.test(last) ? tail.at(-2) ?? '' : last)
    case 'claude':
      if (claudeProceed(rows)) return true
      return first > 0 && /^Do you want to (?:make this edit to|create|overwrite|delete) .+\?$/.test(tail[first - 1]!) &&
        choices.some(r => /^❯ [1-9]\. /.test(r)) && /\bEsc to cancel/i.test(last)
    case 'pi':
    case 'pi-fabric':
      return !!fabricMenu(rows)
    case 'amp':
      return !!ampMenu(rows)
    case 'opencode':
      return !!openCodeMenu(rows)
    default:
      return false
  }
}
