import {viewStore} from './store'

export type Tab = 'agents' | 'feed' | 'desktops' | 'profiles' | 'settings'
export const navigation = viewStore<{active: Tab; hidden: boolean; questions: number; feed: number}>({
  active: 'agents',
  hidden: true,
  questions: 0,
  feed: 0,
})

export function Badge({id, count}: {id: string; count: number}) {
  return (
    <span className="tbadge" id={id} hidden={count === 0}>
      {count > 99 ? '99+' : count}
    </span>
  )
}

export function Navigation() {
  const {active, hidden, questions, feed} = navigation.useSnapshot()
  return (
    <nav className="tabbar" id="tabbar" hidden={hidden} aria-label="Primary">
      <button type="button" data-tab="agents" aria-pressed={active === 'agents'}>
        <svg
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="5" width="18" height="14" rx="3" />
          <path d="m7.5 9 3 3-3 3M12.5 15h4" />
        </svg>
        <span>Agents</span>
        <Badge id="tabNeedsBadge" count={questions} />
      </button>
      <button type="button" data-tab="feed" aria-pressed={active === 'feed'}>
        <svg
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 3l2.2 5.4L20 10l-4.5 3.6L16.8 20 12 16.9 7.2 20l1.3-6.4L4 10l5.8-1.6L12 3z" />
        </svg>
        <span>Feed</span>
        <Badge id="tabFeedBadge" count={feed} />
      </button>
      <button type="button" data-tab="desktops" aria-pressed={active === 'desktops'}>
        <svg
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="2" y="3" width="20" height="14" rx="2.5" />
          <path d="M8 21h8M12 17v4" />
        </svg>
        <span>Desktops</span>
      </button>
      <button type="button" data-tab="profiles" aria-pressed={active === 'profiles'}>
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="10" cy="8" r="4" />
          <path d="M3 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M17 5a4 4 0 0 1 0 7m2 3q3 1 3 5" />
        </svg>
        <span>Profiles</span>
      </button>
      <button type="button" data-tab="settings" aria-pressed={active === 'settings'}>
        <svg
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z" />
        </svg>
        <span>Settings</span>
      </button>
    </nav>
  )
}
