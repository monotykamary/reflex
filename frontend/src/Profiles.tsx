import {useEffect, useState} from 'react'

export type Profile = {
  name: string
  isDefault: boolean
  usage: {
    plan: string | null
    at: number
    stale: boolean
    windows: {label: string; percent: number; resetsAt: number | null}[]
  } | null
}

const date = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'})

export function ProfileCard({profile: {name, isDefault, usage}}: {profile: Profile}) {
  return (
    <article className="group profile-card">
      <div className="profile-line">
        <strong>{name}</strong>
        {isDefault && <span className="profile-default">Default</span>}
      </div>
      {usage?.plan && <small>{usage.plan}</small>}
      {!usage?.windows.length ? <p>Usage unavailable</p> : (
        <>
          {usage.windows.map(({label, percent, resetsAt}) => {
            const left = 100 - Math.max(0, Math.min(100, percent))
            return (
              <div className="profile-limit" key={label}>
                <div className="profile-line">
                  <span>{label}</span>
                  <b>{left}% left</b>
                </div>
                <div className="profile-track" aria-hidden="true">
                  <div style={{width: left + '%', background: left <= 10 ? 'var(--amber)' : 'var(--blue)'}} />
                </div>
                {resetsAt != null && <small>Resets {date.format(resetsAt)}</small>}
              </div>
            )
          })}
          {usage.at > 0 && <small>{usage.stale ? 'Refresh failed · Last known' : 'Updated'} {date.format(usage.at)}</small>}
        </>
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
      {status === 'ready' && !profiles.length && <p>No profiles on this machine yet.</p>}
      <div className="profile-grid">
        {profiles.map(profile => <ProfileCard key={profile.name} profile={profile} />)}
      </div>
    </div>
  )
}
