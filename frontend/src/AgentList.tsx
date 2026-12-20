import type {CSSProperties} from 'react'
export interface AgentRow {
  pane: string
  status: string
  label: string
  title: string
  machine: string
  profile: string
  depth: number
  armed: boolean
  fresh: string
  logo: string
  mono: boolean
  harness: string
}
export type Filter = {
  kind: 'fharness' | 'fmachine' | 'fstatus'
  value: string
  label: string
  active: boolean
  logo?: string
  mono?: boolean
}
export function FilterStrip({filters}: {filters: Filter[]}) {
  return (
    <div className="filters" id="agentFilters">
      {filters.map((f) => (
        <button
          type="button"
          className="pill"
          key={f.kind + '/' + f.value}
          {...{['data-' + f.kind]: f.value}}
          aria-pressed={f.active}
        >
          {f.logo && <img className={'plogo' + (f.mono ? ' mono' : '')} src={f.logo} alt="" />}
          {f.label}
        </button>
      ))}
    </div>
  )
}
export function AgentList({rows, hasAgents}: {rows: AgentRow[]; hasAgents: boolean}) {
  return (
    <div className="section">
      <div className="label">
        Agents {rows.length > 0 && <span className="n">{rows.length}</span>}
        <button type="button" className="act" data-new-session="">
          + New / Resume
        </button>
      </div>
      <div className="group">
        {rows.length === 0 && (
          <div className="empty">
            <b>{hasAgents ? 'No matching agents' : 'No agents running'}</b>
            {hasAgents ? 'Try clearing your search or filter above.' : 'Ask below or tap + New / Resume to launch one.'}
          </div>
        )}
        {rows.map((row) => (
          <div
            key={row.pane}
            className={'row agent-row' + row.fresh + (row.depth ? ' sub' : '')}
            data-open={row.pane}
            style={row.depth ? ({'--in': 14 + 22 * row.depth + 'px'} as CSSProperties) : undefined}
          >
            <span className={'g ' + row.status}>
              <i />
            </span>
            {row.logo && (
              <span className="hlogo">
                <img className={row.mono ? 'mono' : ''} src={row.logo} alt={row.harness} loading="lazy" />
              </span>
            )}
            <button type="button" className="text agent-link" data-open={row.pane}>
              <span className="agent-line">
                <span className="t1">
                  <span data-agent-title="">{row.title}</span>
                  {row.profile && <span className="pchip">{row.profile}</span>}
                  {row.machine && <span className="mchip">{row.machine}</span>}
                </span>
              </span>
              <span className="agent-line">
                <span className="t2">{row.label}</span>
              </span>
            </button>
            <button
              type="button"
              className={'row-close' + (row.armed ? ' armed' : '')}
              data-close-pane={row.pane}
              aria-label={row.armed ? 'Confirm close session' : 'Close session'}
              title={row.armed ? 'Tap again to close session' : 'Close session'}
            >
              {row.armed ? 'Close' : '×'}
            </button>
            <svg className="chev" viewBox="0 0 8 13" fill="none" aria-hidden="true">
              <path
                d="m1.5 1.5 5 5-5 5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        ))}
      </div>
    </div>
  )
}
