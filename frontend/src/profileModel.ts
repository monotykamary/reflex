export type Profile = {
  name: string
  isDefault: boolean
  status: {
    owner: string | null
    expires: number | null
    warning: boolean
    current: string[]
    behind: string[]
  } | null
  usage: {
    plan: string | null
    at: number
    stale: boolean
    windows: {label: string; percent: number; resetsAt: number | null}[]
  } | null
}

type Limit = NonNullable<Profile['usage']>['windows'][number]

export function groupLimits(windows: Limit[]) {
  const groups = new Map<string, {limit: Limit; span: string}[]>()
  for (const limit of windows) {
    const parts = limit.label.split(' · ')
    const period = parts.find((s) => ['Week', '5h', '5 hours'].includes(s))
    const group = parts.filter((s) => s !== period).join(' · ') || 'All models'
    const entries = groups.get(group) ?? []
    entries.push({limit, span: period === '5 hours' ? '5h' : (period ?? '')})
    groups.set(group, entries)
  }
  return [...groups]
}

export function tokenLife(expires: number, now = Date.now()) {
  const mins = Math.floor((expires - now) / 60000)
  if (mins < 0) return 'token expired'
  const duration =
    mins < 60 ? mins + 'm' : mins < 2880 ? Math.floor(mins / 60) + 'h' : Math.floor(mins / 1440) + 'd'
  return 'token ' + duration + ' left'
}
