import {claudeChoiceFocus, options} from './core.ts'
import {decideClaudeAnswer} from './gate-policy.ts'
import {claudeHiddenLines} from './permission-menus.ts'
import {sameBlockedPrompt} from './gate.ts'

// On tall prompts the command header can scroll out of view. Keep the
// visible command as the anchor, excluding the editor and its moving footer.
function question(screen: string) {
  const marker = 'Do you want to proceed?'
  const at = screen.lastIndexOf(marker)
  return at < 0 ? screen : screen.slice(0, at + marker.length)
}

const busy = new Set<string>()

// Claude routes number keys into its editor when a draft is present. Only
// an explicit manual answer may use Claude's advertised reversible stash.
export async function deliverClaudeChoice(
  pane: string, key: string, expected: string, manual: boolean,
  read: () => Promise<string>, send: (key: string) => Promise<boolean>,
  wait: () => Promise<void>,
): Promise<boolean> {
  if (busy.has(pane)) return false
  busy.add(pane)
  try {
    const opts = options(expected, pane)
    if (!opts.some(o => o.key === key)) return false
    const prior = question(expected)
    const permission = expected.includes('Do you want to proceed?')
    let sent = false
    let focused = false
    for (let attempt = 0; attempt < 12; attempt++) {
      if (attempt) await wait()
      const screen = await read()
      if (!screen.trim()) return false
      const live = question(screen)
      const focus = claudeChoiceFocus(screen)
      const same = (prior === expected || prior.includes('Bash command') || live.trimEnd().endsWith(prior.trim())) &&
        sameBlockedPrompt(prior, opts, live, options(screen, pane))
      const clipped = !!(claudeHiddenLines(expected) || claudeHiddenLines(screen))
      const action = decideClaudeAnswer({same, clipped, manual, first: !attempt, sent,
        menu: focus === 'menu', draft: focus === 'draft'})
      if (action.press) {
        // Let pending editor redraws land. A loss of focus between observations
        // cancels the choice, even if the editor advertises stash.
        if (permission && !focused) {
          focused = true
          continue
        }
        if (!await send(key)) return false
        sent = true
        // Other Claude questions include checkboxes that stay open by design.
        if (!permission) return true
      } else if (action.stash) {
        if (!await send('ctrl-s')) return false
      } else if (sent) {
        if (focus === 'draft' || /send or clear your message to answer/i.test(screen)) return false
        if (!same && (!screen.includes('Do you want to proceed?') || focus === 'menu')) return true
      } else if (focused || !same || clipped || !manual || focus !== 'draft' || attempt >= 5) return false
    }
    return false
  } finally { busy.delete(pane) }
}
