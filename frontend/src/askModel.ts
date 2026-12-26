export function parseAskDirectives(raw: string, choices: readonly string[]) {
  let rest = String(raw || '').trim()
  let harness = ''
  let profile = ''
  let machine = ''
  for (let i = 0; i < 2; i++) {
    const m = /^(\/[a-zA-Z0-9_-]+(?:\[[^\]]+\])?|@[a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (!m) break
    const tok = m[1]
    if (tok.startsWith('/') && !harness) {
      const spec = tok.slice(1)
      const open = spec.indexOf('[')
      const kindLower = (open < 0 ? spec : spec.slice(0, open)).toLowerCase()
      if (choices.includes(kindLower)) {
        harness = kindLower
        profile = open < 0 ? '' : spec.slice(open + 1, -1)
        rest = (m[2] || '').trim()
        continue
      }
    } else if (tok.startsWith('@') && !machine) {
      machine = tok.slice(1)
      rest = (m[2] || '').trim()
      continue
    }
    break
  }
  return {text: rest, harness, profile, machine}
}
