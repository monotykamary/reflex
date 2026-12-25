import DOMPurify from 'dompurify'
import {AgentList, FilterStrip, type Filter, type AgentRow} from './AgentList'
import {ReelMedia, type MediaState} from './ReelMedia'
import {memo, useLayoutEffect, useRef} from 'react'

// Only the controller's escaped markup formatters produce these fragments.
// Preserve native player state and text selection across unrelated updates.
const FragmentView = memo(function FragmentView({
  id,
  className,
  html,
}: {
  id?: string
  className?: string
  html: string
}) {
  // The server only renders empty routes. The DOM-less test renderer receives
  // controller output directly so it can also check escaping before sanitizing.
  const content = typeof window === 'undefined' ? html : DOMPurify.sanitize(html)
  return <div id={id} className={className} dangerouslySetInnerHTML={{__html: content}} />
})

export type AgentsState = {
  kind: 'agents'
  offline: boolean
  query: string
  parts: null | {
    showSearch: boolean
    showFilters: boolean
    countText: string
    needsHtml: string
    bodyHtml: string
    filters: Filter[]
    rows: AgentRow[]
  }
  mounted(): void
}
export function Agents({screen: s}: {screen: AgentsState}) {
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (input.current && document.activeElement !== input.current) input.current.value = s.query
    s.mounted()
  }, [s])
  const p = s.parts
  if (!p)
    return (
      <div className="section">
        <div className="group">
          <div className="empty">
            <b>{s.offline ? 'Cannot reach your Mac' : 'Connecting to reflexd…'}</b>
            {s.offline ? 'Check Tailscale or Wi-Fi and pull to refresh.' : 'Loading live agents and inbox.'}
          </div>
        </div>
      </div>
    )
  return (
    <>
      <FragmentView id="agentsNeeds" html={p.needsHtml} />
      <div className="search-panel" id="agentsSearchPanel" hidden={!p.showSearch}>
        <div className="search-row">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            opacity="0.5"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={input}
            type="search"
            id="agentSearch"
            placeholder="Search agents, harnesses, folders, or Macs…"
            aria-label="Search agents"
            defaultValue={s.query}
            autoComplete="off"
            spellCheck={false}
          />
          <span className="search-count" id="agentSearchCount" hidden={!p.countText}>
            {p.countText}
          </span>
          <button
            type="button"
            className="search-clear"
            id="agentSearchClear"
            data-clear-search=""
            aria-label="Clear search"
            hidden={!s.query}
          >
            ×
          </button>
        </div>
        <div className="filters-wrap" id="agentFiltersWrap" hidden={!p.showFilters}>
          <FilterStrip filters={p.filters} />
        </div>
      </div>
      <div id="agentsBody">
        <AgentList rows={p.rows} hasAgents={p.showSearch} />
        <FragmentView html={p.bodyHtml} />
      </div>
    </>
  )
}
export type ReelState = {
  id: string
  postId?: string
  machine?: string
  classes: string
  mediaSig: string
  metaSig: string
  media: MediaState
  chrome: string
}
export type FeedState = {
  kind: 'feed'
  reels: ReelState[]
  review: {card: ReelState; index: number; count: number; select(index: number): void} | null
  header: string
  empty: 'loading' | 'empty'
  stageClass: string
  mounted(): void
  retire(root: HTMLElement): void
}
function Reel({item, retire}: {item: ReelState; retire: FeedState['retire']}) {
  const root = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = root.current
    if (el) return () => retire(el)
  }, [retire])
  useLayoutEffect(() => {
    const preview = root.current?.querySelector<HTMLElement>('.reel-preview')
    const text = preview?.firstElementChild
    const more = root.current?.querySelector<HTMLButtonElement>('.reel-more')
    if (!preview || !text || !more) return
    // Observe the unclipped child so wrapping and font changes are detected
    // even when the visible preview stays exactly four lines high.
    const measure = () => {
      const clipped = text.clientHeight > preview.clientHeight
      more.hidden = !clipped
      if (clipped) preview.dataset.feedExpand = item.id
      else delete preview.dataset.feedExpand
    }
    if (typeof ResizeObserver === 'undefined') return measure()
    const observer = new ResizeObserver(measure)
    observer.observe(text)
    return () => observer.disconnect()
  }, [item.chrome, item.id])
  return (
    <article
      ref={root}
      className={item.classes}
      data-reel-id={item.id}
      data-post-id={item.postId}
      data-post-machine={item.machine}
      data-media-sig={item.mediaSig}
      data-meta-sig={item.metaSig}
    >
      <div className="reel-media">
        <ReelMedia postId={item.id} media={item.media} />
      </div>
      <FragmentView className="reel-chrome" html={item.chrome} />
    </article>
  )
}
function EmptyFeed({state}: {state: FeedState['empty']}) {
  if (state === 'loading') {
    return (
      <div className="reel-placeholder" role="status" aria-label="Loading feed">
        <div className="reel-placeholder-media" />
        <div className="reel-placeholder-author" />
        <div className="reel-placeholder-caption" />
        <div className="reel-placeholder-reply" />
      </div>
    )
  }
  return (
    <div className="reel-empty" role="status">
      <b>No posts yet</b>
      <span>When an agent needs a decision or shares an image/video preview via reflex post, it appears here.</span>
    </div>
  )
}

function PromptReview({review}: {review: NonNullable<FeedState['review']>}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const {card, index, count, select} = review
  return (
    <dialog ref={dialog} className="feed-review" aria-label="Needs you" onCancel={() => select(-1)}>
      <div className="feed-review-controls">
        <button type="button" onClick={() => select(-1)}>Done</button>
        {count > 1 && <>
          <button type="button" disabled={!index} onClick={() => select(index - 1)}>Previous</button>
          <span>{index + 1}/{count}</span>
          <button type="button" disabled={index + 1 === count} onClick={() => select(index + 1)}>Next</button>
        </>}
      </div>
      <div key={card.id} className={card.classes}>
        <FragmentView className="reel-chrome" html={card.chrome} />
      </div>
    </dialog>
  )
}

export function Feed({screen: s}: {screen: FeedState}) {
  useLayoutEffect(() => s.mounted(), [s])
  return (
    <div className="feed-desk-wrap" id="feedDeskWrap">
      <div className={s.reels.length ? s.stageClass : s.stageClass + ' is-empty'} id="feedStage">
        <FragmentView className="reel-header" id="feedHeader" html={s.header} />
        <div className="reel-feed" id="feedTrack" aria-busy={s.empty === 'loading'}>
          {s.reels.length ? (
            s.reels.map((item) => <Reel key={JSON.stringify([item.id, item.mediaSig])} item={item} retire={s.retire} />)
          ) : (
            <EmptyFeed state={s.empty} />
          )}
        </div>
      </div>
      {s.review && <PromptReview review={s.review} />}
      <div className="feed-desk-nav" aria-label="Scroll feed">
        {([-1, 1] as const).map((step) => (
          <button
            type="button"
            key={step}
            className="feed-nav-btn"
            data-reel-step={step}
            title={step < 0 ? 'Previous (↑)' : 'Next (↓)'}
            aria-label={step < 0 ? 'Previous' : 'Next'}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d={step < 0 ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
            </svg>
          </button>
        ))}
      </div>
    </div>
  )
}
