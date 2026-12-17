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
  const at = screen.lastIndexOf('Do you want to proceed?')
  if (at < 0) return
  const tail = screen.slice(at).split(/send or clear your message to answer|esc to cancel/i, 1)[0]!
  return /^\s*↑\s*(\d+) more lines?\s*$/im.exec(tail)?.[1]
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
    case 'opencode':
      return !!openCodeMenu(rows)
    default:
      return false
  }
}
