// Generic permission-gate scope helpers.
// Zero repo-specific or personal workflow rules.

// Standalone literal data writes (`printf`/`echo` with single-quoted or bare
// words and optional redirection) carry no external side effects.
function transportText(command: string): string {
  if (/^\s*(?:printf|echo)\s+(?:'[^']*'|[\w.%+/-]+)(?:[ \t]+(?:'[^']*'|[\w.%+/-]+))*(?:[ \t]*>>?[ \t]*[\w./-]+)?\s*$/.test(command)) return ''
  return command
}

// Conservative external-write detector used ONLY in `harmless` mode so that
// read-only / local-dev auto-approval never silently passes remote mutations.
export function externalEffect(command: string): boolean {
  const text = transportText(command).replace(/['"]/g, '').replace(/\\\n/g, '')
  const gh = text.replace(/\bgh(?:\s+(?:--repo|-R|--hostname)\s+\S+)+\s+/gi, 'gh ')
  return /\bgit(?:\s+(?:-C|-c)\s+\S+)*\s+push\b/i.test(text) ||
    /\bgh\s+(?:workflow\s+(?:run|enable|disable)|run\s+(?:rerun|cancel|delete)|(?:pr|issue|release)\s+(?:create|merge|edit|close|reopen|review|comment|delete|upload|ready))\b/i.test(gh) ||
    /\bgh\s+api\b[^\n;&|]*(?:dispatches|--method[ =](?:POST|PATCH|PUT|DELETE)|-X\s*(?:POST|PATCH|PUT|DELETE)|\bmutation\b)/i.test(gh) ||
    /\b(?:(?:npm|pnpm|yarn|bun)\s+publish|docker\s+push|kubectl\s+(?:apply|delete|rollout)|scp|rsync\b[^\n;&|]*\S+:\S+)/i.test(text) ||
    /\bssh\s+\S+\s+[^\n|]*(?:install|restart|deploy|ditto|\brm\s)/i.test(text) ||
    /\bcurl\b[^\n;&|]*\s(?:--(?:data(?:-\w+)?|upload-file|form)\b|-[dFT](?:\s|@)|(?:-X\s*|--request[ =])(?:POST|PUT|DELETE|PATCH)\b)/i.test(text) ||
    /\b(?:curl|wget)\b[^;\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b/i.test(text)
}

// Extract explicit standing limits ONLY from a dedicated `# Permission Guard`
// section in user-global instructions (CLAUDE.md / AGENTS.md / GEMINI.md).
// General agent workflow conventions outside that section stay with the agent
// and must never trigger human permission escalations.
export function permissionGuardRules(rules = ''): string[] {
  const out: string[] = []
  let inSection = false
  let sectionLevel = 0
  for (const rawLine of rules.split('\n')) {
    const line = rawLine.trim()
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      const level = heading[1]!.length
      const title = heading[2]!.trim()
      if (/^Permission Guard\b/i.test(title)) {
        inSection = true
        sectionLevel = level
      } else if (inSection && level <= sectionLevel) {
        inSection = false
        sectionLevel = 0
      }
      continue
    }
    if (!inSection || !line) continue
    const cleaned = line.replace(/^[-*•]\s+/, '').trim()
    if (cleaned) out.push(cleaned)
  }
  return out
}
