import type {Composer} from './contract'

export function target(id: string) {
  return id === 'local' ? 'This Mac' : id || 'Any machine'
}

// Keep free-form mentions, addresses and pasted prompts intact. Only a
// standalone leading @query opens the machine chooser while typing.
export function machineChoices(text: string, machines: string[] = [], expanded = false) {
  const query = expanded ? '' : /^@([^\s@]*)$/.exec(text)?.[1]?.toLowerCase()
  if (query === undefined || !machines.length) return []
  return [...new Set(['', ...machines])].filter(
    (id) => id.toLowerCase().includes(query) || target(id).toLowerCase().includes(query),
  )
}

export function visibleCandidates(state: Composer, text: string, dismissed: boolean) {
  // Candidate IDs index the host's current ranking. Never apply an old
  // ranking to newer local input while the host is processing a keystroke.
  if (state.sending || dismissed || !text.trim() || state.text !== text) return []
  return state.candidates?.slice(0, 5) ?? []
}
