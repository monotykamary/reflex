import {useEffect, useState} from 'react'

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

const date = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})

type Limit = NonNullable<Profile['usage']>['windows'][number]

function groupLimits(windows: Limit[]) {
  const groups = new Map<string, {limit: Limit; span: string}[]>()
  for (const limit of windows) {
    const parts = limit.label.split(' · ')
    const period = parts.find(s => ['Week', '5h', '5 hours'].includes(s))
    const group = parts.filter(s => s !== period).join(' · ') || 'All models'
    const entries = groups.get(group) ?? []
    entries.push({limit, span: period === '5 hours' ? '5h' : period ?? ''})
    groups.set(group, entries)
  }
  return [...groups]
}

function tokenLife(expires: number) {
  const mins = Math.floor((expires - Date.now()) / 60000)
  if (mins < 0) return 'token expired'
  const duration = mins < 60 ? mins + 'm' : mins < 2880 ? Math.floor(mins / 60) + 'h' : Math.floor(mins / 1440) + 'd'
  return 'token ' + duration + ' left'
}

export function ProfileCard({profile: {name, isDefault, usage, status}}: {profile: Profile}) {
  const harness = name.split('[')[0]!
  const warning = status?.warning || status?.behind.length || usage?.stale || !usage?.windows.length
  const subtitle = [usage?.plan, status?.expires && tokenLife(status.expires)].filter(Boolean).join(' · ')
  return (
    <article className="group profile-card" data-harness={harness}>
      <div className="profile-heading">
        <span className="hlogo"><img src={`/logos/${harness}.png`} alt="" /></span>
        <div>
          <strong>{harness}<span>{name.slice(harness.length)}</span></strong>
          <div className="profile-plan" data-warning={Boolean(warning)}>
            {subtitle || (warning ? 'Check usage' : 'Signed in')}
          </div>
        </div>
        {isDefault && <small className="profile-default">Default</small>}
      </div>
      {status?.owner && (
        <div className="profile-owner">
          <svg width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" fill="none" aria-hidden="true">
            <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" />
          </svg>
          Refresh owner · {status.owner}
        </div>
      )}
      {!usage?.windows.length ? <small>Usage unavailable</small> : (
        <>
          {groupLimits(usage.windows).map(([group, entries]) => (
            <div key={group} className="profile-limits">
              <b>{group}</b>
              {entries.map(({limit, span}) => {
                const left = 100 - Math.max(0, Math.min(100, limit.percent))
                return (
                  <div className="profile-limit" key={limit.label}>
                    <span>{span}</span>
                    <div className="profile-track" aria-hidden="true">
                      <div style={{width: left + '%'}} />
                    </div>
                    <b>{left}% left</b>
                    {limit.resetsAt != null && limit.percent > 0 && <small>Resets {date.format(limit.resetsAt)}</small>}
                  </div>
                )
              })}
            </div>
          ))}
          {usage.stale && <small role="status">Refresh failed · Last known {date.format(usage.at)}</small>}
        </>
      )}
      {status && (status.current.length > 0 || status.behind.length > 0) && (
        <div className="profile-machines">
          {status.current.map(machine => <span key={machine}>✓ {machine}</span>)}
          {status.behind.map(machine => <span key={machine} className="behind">⚠ {machine} · Behind</span>)}
        </div>
      )}
    </article>
  )
}

export function Profiles({load}: {load: () => Promise<Profile[]>}) {
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let active = true
    load().then(rows => {
      if (!active) return
      setProfiles(rows)
      setStatus('ready')
    }).catch(() => {
      if (active) setStatus('error')
    })
    return () => { active = false }
  }, [load, revision])

  return (
    <div className="section">
      <div className="profile-line">
        <h2>Profiles</h2>
        <button type="button" className="btn sm" disabled={status === 'loading'} onClick={() => {
          setStatus('loading')
          setRevision(n => n + 1)
        }}>{status === 'loading' ? 'Loading…' : 'Refresh'}</button>
      </div>
      {status === 'error' && <p role="alert">Couldn’t refresh profiles. Check your connection and try again.</p>}
      {status === 'ready' && !profiles.length && <p>No Claude, Codex, or Antigravity profiles on this machine yet.</p>}
      <div className="profile-grid">
        {profiles.map(profile => <ProfileCard key={profile.name} profile={profile} />)}
      </div>
    </div>
  )
}
