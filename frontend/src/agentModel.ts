// Platform adapters supply the same display status and searchable fields.
// Match the Mac rail even when activity or arrival order changes.
export type AgentSummary = {
  pane: string
  createdAtMs?: number | null
  parent?: string | null
  harness: string
  machine: string
  status: string
  title: string
  label: string
  search?: string
}
export type Selection = {query: string; harness: string; machine: string; status: string}
export const initialSelection: Selection = {query: '', harness: 'all', machine: 'all', status: 'all'}
export const statusWords = {working: 'Working', blocked: 'Needs you', done: 'Done', idle: 'Idle'}

export function agentModel<T extends AgentSummary>(source: T[], selection: Selection) {
  const distinct = (key: 'harness' | 'machine') => [...new Set(source.map((a) => a[key]).filter(Boolean))].sort()
  const machines = distinct('machine')
  const harnesses = distinct('harness')
  const harness = harnesses.includes(selection.harness) ? selection.harness : 'all'
  const machine = selection.machine === 'local' || machines.includes(selection.machine) ? selection.machine : 'all'
  const status = selection.status
  const query = selection.query.trim().toLowerCase()
  const active = Boolean(query || harness !== 'all' || machine !== 'all' || status !== 'all')
  const sorted = source
    .filter((a) => {
      if (harness !== 'all' && a.harness !== harness) return false
      if (machine !== 'all' && (machine === 'local' ? !!a.machine : a.machine !== machine)) return false
      if (status !== 'all' && status !== a.status) return false
      const text = a.search ?? [a.title, a.label, a.harness, a.machine, a.machine && '@' + a.machine].join(' ')
      return !query || text.toLowerCase().includes(query)
    })
    .sort((a, b) => {
      const newer = (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)
      return newer || (a.pane < b.pane ? -1 : a.pane > b.pane ? 1 : 0)
    })

  const children = new Map<string, T[]>()
  const listed = new Set(sorted.map((a) => a.pane))
  const roots: T[] = []
  for (const a of sorted) {
    if (!a.parent || a.parent === a.pane || !listed.has(a.parent)) roots.push(a)
    else {
      const group = children.get(a.parent) ?? []
      group.push(a)
      children.set(a.parent, group)
    }
  }
  // Iterative preorder tolerates deep trees, dangling edges and parent cycles.
  const rows: {agent: T; depth: number}[] = []
  const seen = new Set<string>()
  for (const root of [...roots, ...sorted]) {
    if (seen.has(root.pane)) continue
    const stack = [{agent: root, depth: 0}]
    while (stack.length) {
      const {agent, depth} = stack.pop()!
      if (seen.has(agent.pane)) continue
      seen.add(agent.pane)
      rows.push({agent, depth})
      const group = children.get(agent.pane) ?? []
      for (let i = group.length - 1; i >= 0; i--) stack.push({agent: group[i], depth: Math.min(depth + 1, 3)})
    }
  }
  return {harnesses, machines, machine, harness, active, rows}
}
