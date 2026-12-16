// Classify execution routing only. No match grants permission, skips payload
// inspection, or removes the original command from the safety/scope review.
const path = /^[a-zA-Z0-9_./-]+$/
const gitReads = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'diff-tree'])

function preparationStep(step: string): boolean {
  const words = step.trim().split(/\s+/)
  if (words.at(0) === 'nice' && words[1] === '-n' && /^\d+$/.test(words[2] ?? '')) words.splice(0, 3)
  if (words.at(0) === 'instabox' && words[1] === 'exec') {
    words.splice(0, 2)
    if (words.at(0) === '--stdin=false') words.shift()
    if (!/^[\w][\w.-]*$/.test(words.shift() ?? '')) return false
    if (words.at(0) === '--cwd' && path.test(words[1] ?? '')) words.splice(0, 2)
    if (words.shift() !== '--') return false
  }
  const cmd = words.shift()
  if (cmd === 'git') {
    if (words.at(0) === '-C' && path.test(words[1] ?? '')) words.splice(0, 2)
    const op = words.shift() ?? ''
    if (op === 'archive') {
      if (words.at(0) === '--format=tar') words.shift()
      if (words.at(0) === '-o' && path.test(words[1] ?? '')) words.splice(0, 2)
      return words.length > 0 && words.every(w => path.test(w) && !w.startsWith('-'))
    }
    if (!gitReads.has(op) && !['add', 'commit', 'merge'].includes(op)) return false
    return words.every(w => /^[\w./:^~+-]+$/.test(w) &&
      (!w.startsWith('-') || /^(?:--(?:quiet|oneline|name-status|name-only|no-edit|stat|short)?|-[0-9]+|-[uqm])$/.test(w)))
  }
  if (cmd === 'tar') return words.length === 2 && words.at(0) === '-tf' && path.test(words[1]!)
  if (cmd === 'find') return words.length === 5 && path.test(words[0]!) && words.slice(1).join(' ') === '-type f -size +0'
  if (cmd === 'grep') return words.join(' ') === '-v DIRS'
  if (cmd === 'while') return words.join(' ') === 'read f'
  if (cmd === 'done') return /^< [\w./-]+$/.test(words.join(' '))
  if (cmd === 'do') return /^mkdir -p [\w./-]+\/DIR$/.test(words.join(' '))
  return ['cd', 'ls', 'wc', 'tail', 'head', 'echo', 'mkdir'].includes(cmd ?? '') &&
    words.every(w => path.test(w) || w === '+0')
}

export function isBatchPreparation(command: string): boolean {
  // Recognize the literal file-list transformations used to stage a Git
  // snapshot. Unknown expansions, interpreters and additional steps fall back.
  if (/[\n\r]/.test(command.trim())) return false
  const text = command.trim()
    .replace(/ -- (?:bash|sh) -l?c '([^']+)'$/, ' -- $1')
    .replaceAll("grep -v '/$'", 'grep -v DIRS')
    .replace(/\$\(tr '\\n' ' ' < [\w./-]+\)/g, 'FILES')
    .replaceAll('$(dirname $f)', 'DIR')
    .replaceAll('"FAIL $f"', 'FAIL')
    .replace(/\$f\b/g, 'FILE')
    .replace(/\s+> [\w./-]+(?=\s*(?:;|\|\||$))/g, '')
  if (!text || /[\n\r`$\\(){}"!*?]/.test(text) || !/\bgit\s/.test(text)) return false
  return text.split(/;|&&|\|\|?/).every(preparationStep)
}

// A single publication/transfer command isn't a compute job. These still go
// through externalEffect and verified-intent review, even in a sandbox.
export function isDelivery(command: string): boolean {
  const match = /^(gh release (?:create|upload)|git push|scp) (.+)$/.exec(command)
  if (!match) return false
  return match[2]!.split(' ').every(arg =>
    /^[a-zA-Z0-9_./:@+][a-zA-Z0-9_./:@+-]*$/.test(arg) ||
    (match[1] === 'gh release create' && arg === '--notes-file'))
}
