import {Profiles, type Profile} from './Profiles'
import {Desktops, type DesktopState} from './Desktops'
import {Agents, Feed, type AgentsState, type FeedState} from './Routes'
import {Settings, type SettingsState} from './Settings'
import {viewStore} from './store'

export type Screen =
  | ((AgentsState | FeedState | DesktopState) & {settings: SettingsState})
  | {kind: 'pair'; used: boolean}
  | {kind: 'profiles'; settings: SettingsState; load: () => Promise<Profile[]>}
  | {kind: 'settings'; settings: SettingsState}
export const page = viewStore<Screen | null>(null)

function Status({settings: s}: {settings: SettingsState}) {
  if (s.offline) return <span className="chip bad">Offline</span>
  if (s.agents === undefined) return <span className="chip">Connecting…</span>
  if (!s.core) return <span className="chip bad">Core offline</span>
  return (
    <span className="chip">
      <span className={'g ' + (s.working ? 'working' : s.agents ? 'done' : 'idle')}>
        <i />
      </span>
      {s.working ? s.working + ' working' : s.agents + ' agent' + (s.agents === 1 ? '' : 's')}
    </span>
  )
}

function Header({settings: s, tab}: {settings: SettingsState; tab: string}) {
  const count = s.questions + s.feedCount
  return (
    <header className="top">
      <span className="brand">
        <img src="/favicon.png" alt="" />
        <h1>Reflex</h1>
      </span>
      <div className="desktop-tabs">
        <button type="button" data-tab="agents" aria-current={tab === 'agents' ? 'page' : undefined}>
          Agents{s.questions > 0 && <span className="badge-dot">{s.questions}</span>}
        </button>
        <button type="button" data-tab="feed" aria-current={tab === 'feed' ? 'page' : undefined}>
          Feed{count > 0 && <span className="badge-dot">{count}</span>}
        </button>
        <button type="button" data-tab="desktops" aria-current={tab === 'desktops' ? 'page' : undefined}>
          Desktops{s.live && <span className="conn-dot live" />}
        </button>
        <button type="button" data-tab="profiles" aria-current={tab === 'profiles' ? 'page' : undefined}>
          Profiles
        </button>
        <button type="button" data-tab="settings" aria-current={tab === 'settings' ? 'page' : undefined}>
          Settings
        </button>
      </div>
      <div className="top-right">
        <Status settings={s} />
        {tab === 'agents' && (
          <button
            type="button"
            className="icon-btn"
            data-new-session=""
            aria-label="New or resume session"
            title="New or resume session"
          >
            ＋
          </button>
        )}
        {tab === 'desktops' && (
          <button
            type="button"
            className="icon-btn"
            data-refresh-desktops=""
            aria-label="Refresh Macs"
            title="Refresh Macs"
          >
            ↻
          </button>
        )}
      </div>
    </header>
  )
}

export function Page() {
  return (
    <main className="shell" id="shell">
      <Content screen={page.useSnapshot()} />
    </main>
  )
}
export function Content({screen}: {screen: Screen | null}) {
  if (!screen) return null
  if (screen.kind === 'pair')
    return (
      <div className="lock">
        <div>
          <b>{screen.used ? 'This code has been used' : 'Pair with your Mac'}</b>
          {screen.used
            ? 'Each code works once. Scan the current code in Desktops → Connect Phone on your Mac.'
            : 'On your Mac, open Desktops on the rail → Connect Phone, and scan the QR code.'}
        </div>
      </div>
    )
  const header = <Header tab={screen.kind} settings={screen.settings} />
  return (
    <>
      {screen.kind === 'feed' ? <div id="feedTop">{header}</div> : header}
      {screen.kind === 'profiles' && <Profiles load={screen.load} />}
      {screen.kind === 'settings' && <Settings settings={screen.settings} />}
      {screen.kind === 'agents' && <Agents screen={screen} />}
      {screen.kind === 'feed' && <Feed screen={screen} />}
      {screen.kind === 'desktops' && <Desktops screen={screen} />}
    </>
  )
}
