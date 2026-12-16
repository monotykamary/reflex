import {claudeChoiceFocus, options} from './core.ts'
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
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await wait()
      const screen = await read()
      const prior = question(expected)
      const live = question(screen)
      if (prior !== expected && !prior.includes('Bash command') && !live.trimEnd().endsWith(prior.trim())) return false
      if (!sameBlockedPrompt(prior, opts, live, options(screen, pane))) return false
      const focus = claudeChoiceFocus(screen)
      if (focus === 'menu') return await send(key)
      if (!manual || focus !== 'draft') return false
      if (!attempt && !(await send('ctrl-s'))) return false
    }
    return false
  } finally { busy.delete(pane) }
}
