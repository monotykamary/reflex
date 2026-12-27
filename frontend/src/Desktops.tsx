interface Machine {
  cua?: {id: string; state: 'pending' | 'active' | 'paused'; controller: string; existingProfile: boolean; observe: boolean; tool: string; busy: boolean}
  id: string
  name?: string
  host?: string
  directUrl?: string
  model?: string
  local?: boolean
  os?: string
  online: boolean
  live: boolean
  starting: boolean
  readOnly?: boolean
  statusLine: string
  dotClass: string
  micDevice?: string
  micMissingLoopback?: boolean
  error?: string
  errorCode?: string
  accessibilityWarning?: boolean
  voxlInstalled?: boolean
}
export interface DesktopState {
  kind: 'desktops'
  embedded?: boolean
  sharePhone?: boolean
  isSecure: boolean
  loading: boolean
  machines: Machine[]
  quality: Quality | null
  advanced: boolean
  args: string[]
}
function Permission({id, screen = false}: {id: string; screen?: boolean}) {
  return (
    <div style={{marginTop: 8}}>
      <button
        type="button"
        className="btn sm"
        data-perm-machine={id}
        data-perm-pane={screen ? 'screen' : 'accessibility'}
      >
        Open {screen ? 'Screen Recording' : 'Accessibility'} Settings
      </button>
    </div>
  )
}
function Issue({d}: {d: Machine}) {
  const install =
    d.os === 'linux'
      ? 'sudo apt-get install -y libx264-dev libopus-dev libyuv-dev libx11-dev libxfixes-dev libxdamage-dev libxrandr-dev libxtst-dev libxi-dev libxext-dev libpulse-dev libclang-dev clang esbuild pkg-config && cargo install --locked voxl-server'
      : 'brew install x264 opus pkgconf esbuild && cargo install voxl-server'
  if (d.error && !d.live)
    return (
      <div className="dcard-err">
        {d.error}
        {d.errorCode === 'not_installed' && <div className="dcard-cmd">{install}</div>}
        {d.errorCode === 'screen_recording_denied' && <Permission id={d.id} screen />}
        {(d.errorCode === 'accessibility_denied' || d.accessibilityWarning) && <Permission id={d.id} />}
      </div>
    )
  if (d.accessibilityWarning && d.live)
    return (
      <div className="dcard-err">
        Accessibility permission is missing on {d.name || d.id} — video works, input is blocked.
        <Permission id={d.id} />
      </div>
    )
  if (d.voxlInstalled === false && !d.live)
    return (
      <div className="dcard-err">
        Install <b>voxl</b> on {d.local ? 'this Mac' : d.name || d.id}
        <div className="dcard-cmd">{install}</div>
      </div>
    )
  return null
}
function MachineHeader({d}: {d: Machine}) {
  const mini = [d.name, d.host, d.model].join(' ').toLowerCase().includes('mini')
  const host = d.directUrl && URL.canParse(d.directUrl) ? new URL(d.directUrl).host : d.host || d.id
  return (
    <div className="dcard-head">
      <div className={'dcard-icon' + (d.local ? ' local' : '')}>
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {mini ? (
            <>
              <rect x="3" y="8" width="18" height="8" rx="2.5" />
              <circle cx="17.5" cy="12" r="0.8" fill="currentColor" />
              <path d="M6 12h4" />
            </>
          ) : (
            <>
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path d="M2 19h20" />
            </>
          )}
        </svg>
        <span className={'dot ' + d.dotClass} />
      </div>
      <div className="dcard-meta">
        <b>{d.name || d.id}</b>
        <span>
          {d.local ? 'This Mac' : host}
          {d.model && d.model !== 'This Mac' ? ' · ' + d.model : ''}
        </span>
      </div>
    </div>
  )
}
function MachineCard({d}: {d: Machine}) {
  return (
    <div className={'dcard' + (d.live ? ' live' : '')}>
      <MachineHeader d={d} />
      <div className="dcard-status">
        <span>
          {d.statusLine}
          {d.readOnly ? ' · Watch' : ''}
        </span>
        {d.micDevice ? (
          <span className="dcard-tag ok">Mic · {d.micDevice}</span>
        ) : (
          d.micMissingLoopback && (
            <span className="dcard-tag" title="Install Reflex Microphone in Settings → Phone on the destination Mac">
              Set up Reflex Microphone
            </span>
          )
        )}
      </div>
      <Issue d={d} />
      {d.cua && (
        <section>
          <strong>{d.cua.controller} · {d.cua.busy ? 'running' : d.cua.state} · {d.cua.tool}</strong>
          {d.cua.existingProfile && <p><strong>Includes signed-in Chromium profile</strong></p>}
          <p>{d.cua.observe ? 'Screen reads only' : 'Full desktop access'} · expires after 5 min idle</p>
          <div className="dcard-actions">
            <button type="button" className="btn primary" data-cua-machine={d.id} data-cua-id={d.cua.id}
              data-cua-action={{pending: 'approve', active: 'pause', paused: 'resume'}[d.cua.state]}>
              {{pending: d.cua.observe ? 'Allow viewing' : d.cua.existingProfile ? 'Allow control + profile' : 'Allow control', active: 'Take over', paused: 'Resume'}[d.cua.state]}
            </button>
            <button type="button" className="btn" data-cua-machine={d.id} data-cua-id={d.cua.id} data-cua-action="stop">
              {d.cua.state === 'pending' ? 'Deny' : 'Stop'}
            </button>
          </div>
        </section>
      )}
      <div className="dcard-actions">
        <button
          type="button"
          className="btn primary"
          data-stream={d.id}
          data-stream-mode={d.live && d.readOnly ? 'ro' : undefined}
          disabled={d.starting || !d.online}
        >
          {d.starting ? 'Starting…' : d.live ? 'Connect' : 'Stream'}
        </button>
        {d.live ? (
          <button type="button" className="btn danger" data-stream-stop={d.id}>
            Stop
          </button>
        ) : (
          <button type="button" className="btn" data-stream-ro={d.id} disabled={d.starting || !d.online}>
            Watch
          </button>
        )}
      </div>
    </div>
  )
}
export function Desktops({screen: s}: {screen: DesktopState}) {
  return (
    <>
      {!s.isSecure && (
        <div className="callout">
          <div>
            <b>Enable Tailscale HTTPS for Mac desktop streaming</b> Browsers require HTTPS (or localhost) for WebCodecs
            hardware video decoding, clipboard sync, and Fullscreen Keyboard Lock. Turn on HTTPS in{' '}
            <b>Reflex → Settings → Phone → Enable HTTPS</b>.
          </div>
        </div>
      )}
      {s.embedded ? (
        <div className="section dcard-actions">
          <button type="button" className="btn" data-refresh-desktops="">Refresh Macs</button>
          {s.sharePhone && <a className="btn" href="reflex-app://phone">Share this phone</a>}
        </div>
      ) : (
        <div className="section">
          <a className="btn" href="/phone.html" target="_blank" rel="noopener">View Android phone</a>
        </div>
      )}
      {s.machines.length === 0 ? (
        <div className="section">
          <div className="group">
            <div className="empty">
              <b>{s.loading ? 'Discovering your Macs…' : 'No Macs found'}</b>
              {s.loading
                ? 'Checking this Mac and connected herdr-core machines.'
                : 'Add Macs in Reflex → Settings → Machines to stream their screens here.'}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="section">
            <div className="label">
              Desktops <span className="n">{s.machines.length}</span>
            </div>
            <div className="desktop-grid">
              {s.machines.map((d) => (
                <MachineCard key={d.id} d={d} />
              ))}
            </div>
          </div>
          {s.quality && (
            <StreamQuality
              key={JSON.stringify(s.quality)}
              s={s.quality}
              desktopAdvOpen={s.advanced}
              desktopSettingsArgs={s.args}
            />
          )}
        </>
      )}
    </>
  )
}
interface Quality {
  adaptiveThreads: boolean
  audioBitrate: number
  audioBuffer: string
  audioEnabled: boolean
  captureScale: number
  coalesceUs: number
  convertThreads: number
  crf: number
  enableClipboard: string
  enableResize: boolean
  encoderThreads: number
  framerate: number
  maxCapturePixels: number
  maxKbps: number
  minKbps: number
  paintoverBurst: number
  paintoverCrf: number
  paintoverDelayMs: number
  preset: string
  profile: string
  scrollPxPerNotch: number
  showCursor: boolean
  showStats: boolean
  stripes: number
}
function options(items: [number | string, string][]) {
  return items.map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ))
}
function StreamQuality({
  s,
  desktopAdvOpen,
  desktopSettingsArgs,
}: {
  s: Quality
  desktopAdvOpen: boolean
  desktopSettingsArgs: string[]
}) {
  const prof = s.profile || 'sharp'
  const profiles = [
    ['sharp', 'Sharp'],
    ['balanced', 'Balanced'],
    ['low-bandwidth', 'Low BW'],
    ['stock', 'Stock'],
  ]
  const fmtMbps = (kbps: number) => (kbps % 1000 === 0 ? String(kbps / 1000) : (kbps / 1000).toFixed(1))
  const summaryLine = `${s.preset} · CRF ${s.crf} (still ${s.paintoverCrf}) · ${fmtMbps(s.minKbps)}–${fmtMbps(s.maxKbps)} Mbps · ${s.framerate} fps`
  return (
    <div className="section" data-desk-settings="">
      <div className="label">
        Stream Quality <span className="n">{prof === 'custom' ? 'Custom' : prof}</span>
      </div>
      <div className="group ds-card">
        <div className="ds-head">
          <div className="seg ds-seg">
            {profiles.map(([id, label]) => (
              <button type="button" key={id} data-ds-profile={id} aria-pressed={prof === id}>
                {label}
              </button>
            ))}
          </div>
          <div className="ds-sub">{summaryLine}</div>
        </div>
        <div className="pref-row">
          <div>
            <b>Live Stats HUD</b>
            <span>Show fps, Mbps, decode/server ms, codec &amp; queue on streams.</span>
          </div>
          <button type="button" className={`btn sm${s.showStats ? ' primary' : ''}`} data-ds-toggle="showStats">
            {s.showStats ? 'On' : 'Off'}
          </button>
        </div>
        <div className="pref-row">
          <div>
            <b>System Audio</b>
            <span>Stream desktop audio (Opus {Math.round((s.audioBitrate || 128000) / 1000)} kbps).</span>
          </div>
          <button type="button" className={`btn sm${s.audioEnabled ? ' primary' : ''}`} data-ds-toggle="audioEnabled">
            {s.audioEnabled ? 'On' : 'Off'}
          </button>
        </div>
        {s.audioEnabled ? (
          <div className="pref-row">
            <div>
              <b>Audio Buffer</b>
              <span>Smooths video bursts &amp; Tailscale jitter without clicks. Reload stream tab to apply.</span>
            </div>
            <select
              className="ds-select"
              aria-label="Audio buffer"
              data-ds-field="audioBuffer"
              defaultValue={String(s.audioBuffer || 'adaptive')}
            >
              {options([
                ['adaptive', 'Adaptive'],
                ['low', 'Low Latency (50 ms)'],
                ['smooth', 'Smooth (140 ms+)'],
              ])}
            </select>
          </div>
        ) : (
          ''
        )}
        <div className="pref-row">
          <div>
            <b>Match Viewer Resolution</b>
            <span>Match the viewer’s shape and size. Mac streams prefer HiDPI up to 4K and override manual capture limits. Restart the stream to apply.</span>
          </div>
          <button type="button" className={`btn sm${s.enableResize ? ' primary' : ''}`} data-ds-toggle="enableResize">
            {s.enableResize ? 'On' : 'Off'}
          </button>
        </div>
        <div className="pref-row">
          <div>
            <b>Clipboard Sync</b>
            <span>Direction for copy/paste sync between viewer and Mac.</span>
          </div>
          <select
            className="ds-select"
            aria-label="Clipboard sync"
            data-ds-field="enableClipboard"
            defaultValue={String(s.enableClipboard)}
          >
            {options([
              ['true', 'Two-way'],
              ['in', 'To Mac only'],
              ['out', 'From Mac only'],
              ['false', 'Off'],
            ])}
          </select>
        </div>
        <Advanced s={s} desktopAdvOpen={desktopAdvOpen} desktopSettingsArgs={desktopSettingsArgs} />
      </div>
    </div>
  )
}

function Advanced({
  s,
  desktopAdvOpen,
  desktopSettingsArgs,
}: {
  s: Quality
  desktopAdvOpen: boolean
  desktopSettingsArgs: string[]
}) {
  return (
    <div className="ds-adv-wrap">
      <button type="button" className="ds-adv-toggle" data-ds-adv-toggle="" aria-expanded={desktopAdvOpen}>
        <span>Advanced Encoder &amp; Capture Settings</span>
        <svg
          className="ds-chev"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <div data-ds-adv-body="" hidden={!desktopAdvOpen}>
        <div className="ds-adv-grid">
          <label className="ds-field">
            <span>x264 Preset</span>
            <select className="ds-select" data-ds-field="preset" defaultValue={String(s.preset)}>
              {options([
                ['ultrafast', 'ultrafast (Baseline)'],
                ['superfast', 'superfast (High · Recommended)'],
                ['veryfast', 'veryfast (High)'],
                ['faster', 'faster (High)'],
                ['fast', 'fast (High · Heavy CPU)'],
              ])}
            </select>
          </label>
          <label className="ds-field">
            <span>Base CRF (10–35, lower = sharper)</span>
            <input
              type="number"
              className="ds-input"
              min="10"
              max="35"
              step="1"
              data-ds-num="crf"
              defaultValue={s.crf}
            />
          </label>
          <label className="ds-field">
            <span>Still Paint-Over CRF (8–30)</span>
            <input
              type="number"
              className="ds-input"
              min="8"
              max="30"
              step="1"
              data-ds-num="paintoverCrf"
              defaultValue={s.paintoverCrf}
            />
          </label>
          <label className="ds-field">
            <span>Paint-Over Burst (0–8 frames)</span>
            <input
              type="number"
              className="ds-input"
              min="0"
              max="8"
              step="1"
              data-ds-num="paintoverBurst"
              defaultValue={s.paintoverBurst}
            />
          </label>
          <label className="ds-field">
            <span>Paint-Over Delay (50–1000 ms)</span>
            <input
              type="number"
              className="ds-input"
              min="50"
              max="1000"
              step="10"
              data-ds-num="paintoverDelayMs"
              defaultValue={s.paintoverDelayMs}
            />
          </label>
          <label className="ds-field">
            <span>Framerate Cap</span>
            <select className="ds-select" data-ds-num="framerate" defaultValue={String(s.framerate)}>
              {options([
                [15, '15 fps'],
                [24, '24 fps'],
                [30, '30 fps'],
                [45, '45 fps'],
                [60, '60 fps'],
                [90, '90 fps'],
                [120, '120 fps'],
              ])}
            </select>
          </label>
          <label className="ds-field">
            <span>Min Bitrate Floor (kbps)</span>
            <input
              type="number"
              className="ds-input"
              min="500"
              max="25000"
              step="500"
              data-ds-num="minKbps"
              defaultValue={s.minKbps}
            />
          </label>
          <label className="ds-field">
            <span>Max Bitrate Ceiling (kbps)</span>
            <input
              type="number"
              className="ds-input"
              min="2000"
              max="100000"
              step="1000"
              data-ds-num="maxKbps"
              defaultValue={s.maxKbps}
            />
          </label>
          <label className="ds-field">
            <span>Encoder Threads</span>
            <select className="ds-select" data-ds-num="encoderThreads" defaultValue={String(s.encoderThreads)}>
              {options([
                [0, 'Auto (cores/4)'],
                [1, '1 thread'],
                [2, '2 threads'],
                [3, '3 threads'],
                [4, '4 threads'],
                [6, '6 threads'],
                [8, '8 threads'],
              ])}
            </select>
          </label>
          <label className="ds-field">
            <span>Convert Threads (1–8)</span>
            <input
              type="number"
              className="ds-input"
              min="1"
              max="8"
              step="1"
              data-ds-num="convertThreads"
              defaultValue={s.convertThreads}
            />
          </label>
          <label className="ds-field">
            <span>Max Capture Pixels</span>
            <select className="ds-select" data-ds-num="maxCapturePixels" defaultValue={String(s.maxCapturePixels)}>
              {options([
                [921600, '720p (0.9M px)'],
                [2073600, '1080p (2.1M px)'],
                [3686400, '1440p (3.7M px)'],
                [4096000, '2560×1600 (4.1M px)'],
                [8294400, '4K (8.3M px)'],
              ])}
            </select>
          </label>
          <label className="ds-field">
            <span>Capture Scale (0 = Auto)</span>
            <select className="ds-select" data-ds-float="captureScale" defaultValue={String(s.captureScale)}>
              {options([
                [0, 'Auto (native within budget)'],
                [1, '1.0×'],
                [1.25, '1.25×'],
                [1.5, '1.5×'],
                [1.75, '1.75×'],
                [2, '2.0× (Full Retina)'],
              ])}
            </select>
          </label>
          <label className="ds-field">
            <span>Audio Bitrate</span>
            <select className="ds-select" data-ds-num="audioBitrate" defaultValue={String(s.audioBitrate)}>
              {options([
                [64000, '64 kbps'],
                [96000, '96 kbps'],
                [128000, '128 kbps'],
                [192000, '192 kbps'],
                [256000, '256 kbps'],
              ])}
            </select>
          </label>
          <label className="ds-field">
            <span>Scroll Speed (px/notch)</span>
            <input
              type="number"
              className="ds-input"
              min="40"
              max="480"
              step="10"
              data-ds-num="scrollPxPerNotch"
              defaultValue={s.scrollPxPerNotch}
            />
          </label>
          <label className="ds-field">
            <span>Stripes (Experimental)</span>
            <select className="ds-select" data-ds-num="stripes" defaultValue={String(s.stripes)}>
              {options([
                [1, '1 (Standard)'],
                [2, '2 stripes'],
                [4, '4 stripes'],
              ])}
            </select>
          </label>
          <label className="ds-field">
            <span>Frame Coalesce (µs)</span>
            <input
              type="number"
              className="ds-input"
              min="0"
              max="16000"
              step="500"
              data-ds-num="coalesceUs"
              defaultValue={s.coalesceUs}
            />
          </label>
          <div className="ds-field ds-field-row">
            <span>Adaptive Threads</span>
            <button
              type="button"
              className={`btn sm${s.adaptiveThreads ? ' primary' : ''}`}
              data-ds-toggle="adaptiveThreads"
            >
              {s.adaptiveThreads ? 'On' : 'Off'}
            </button>
          </div>
          <div className="ds-field ds-field-row">
            <span>Host Cursor in Video</span>
            <button type="button" className={`btn sm${s.showCursor ? ' primary' : ''}`} data-ds-toggle="showCursor">
              {s.showCursor ? 'On' : 'Off'}
            </button>
          </div>
        </div>
        <div className="ds-adv-foot">
          <div className="ds-flags">{desktopSettingsArgs.join(' ')}</div>
          <button type="button" className={`btn sm`} data-ds-profile="sharp">
            Reset to Sharp
          </button>
        </div>
      </div>
    </div>
  )
}
