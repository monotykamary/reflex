import * as m from 'motion/react-m'
import {LazyMotion, domAnimation, useReducedMotion} from 'motion/react'
import type {Scale} from './keyboard/controller'
import {viewStore} from './store'

export interface Preferences {
  actions: {
    toggle(key: (typeof options)[number][0]): void
    scale(size: Scale): void
    font(delta: 1 | -1): void
    fit(): void
  }
  scale: Scale
  fontSize: number
  preview: boolean
  haptics: boolean
  repeat: boolean
  dynamicZones: boolean
  echo: boolean
}
export const sheet = viewStore<Preferences | null>(null)
export interface SettingsState extends Preferences {
  settingsActions: {
    images(): void
    appearance(value: SettingsState['appearance']): void
    theme(name: string): void
    stream(): void
    notifications(): void
    signOut(): void
  }
  alertButton: string
  questions: number
  feedCount: number
  live: boolean
  offline: boolean
  agents?: number
  working: number
  core: boolean
  appearance: 'system' | 'light' | 'dark'
  themes: Record<string, [string, string, string]>
  themeName: string
  scaleObserver: boolean
  useImages: boolean
  decisionImages: boolean
  streamMode: 'auto' | 'single' | 'bytes' | 'raw'
  origin: string
  connection: string
}
const options = [
  ['preview', 'Key callout popup', 'Show a magnified key on holds and swipes.', 'preview'],
  ['haptics', 'Haptic feedback', 'Subtle vibration on key taps.', 'haptics'],
  ['repeat', 'Key repeat', 'Hold a key or arrow to repeat.', 'repeat'],
  ['dynamicZones', 'Dynamic tap zones', 'Expand likely next keys and adapt to thumb offset.', 'dynamic-zones'],
  ['echo', 'Optimistic typing', 'Instant local echo on remote/mobile links.', 'echo'],
] as const

function PreferencesList({prefs, scaleObserver}: {prefs: Preferences; scaleObserver?: boolean}) {
  return (
    <div className="group">
      <div className="pref-row">
        <div>
          <b>Terminal font size</b>
          <span>Pinch to zoom inside any terminal.</span>
        </div>
        <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
          <button
            type="button"
            className="btn sm"
            aria-label="Decrease font size"
            onClick={() => prefs.actions.font(-1)}
          >
            −
          </button>
          <span style={{font: '600 13px var(--mono)', minWidth: 32, textAlign: 'center'}}>{prefs.fontSize}px</span>
          <button
            type="button"
            className="btn sm"
            aria-label="Increase font size"
            onClick={() => prefs.actions.font(1)}
          >
            +
          </button>
        </div>
      </div>
      {scaleObserver !== undefined && (
        <div className="pref-row">
          <div>
            <b>Scale Mac-sized terminal</b>
            <span>Fit a wider Mac window cleanly without taking its size.</span>
          </div>
          <button type="button" className="btn sm" onClick={prefs.actions.fit} aria-pressed={scaleObserver}>
            {scaleObserver ? 'On' : 'Pan 1:1'}
          </button>
        </div>
      )}
      <div className="pref-row">
        <div>
          <b>Keyboard height</b>
          <span>Size of keys in Code Keys.</span>
        </div>
        <div className="seg" style={{width: 168}}>
          {(['compact', 'normal', 'tall'] as const).map((size, i) => (
            <button
              type="button"
              key={size}
              data-kbd-scale={size}
              onClick={() => prefs.actions.scale(size)}
              aria-label={size}
              aria-pressed={prefs.scale === size}
            >
              {'SML'[i]}
            </button>
          ))}
        </div>
      </div>
      {options.map(([key, title, description, attr]) => (
        <div className="pref-row" key={key}>
          <div>
            <b>{title}</b>
            <span>{description}</span>
          </div>
          <button
            type="button"
            className="btn sm"
            {...{['data-toggle-' + attr]: ''}}
            onClick={() => prefs.actions.toggle(key)}
            aria-label={title}
            aria-pressed={prefs[key]}
          >
            {prefs[key] ? 'On' : 'Off'}
          </button>
        </div>
      ))}
    </div>
  )
}
export function KeyboardPreferences() {
  const prefs = sheet.useSnapshot()
  return prefs && <PreferencesList prefs={prefs} />
}

function Connection({settings: s}: {settings: SettingsState}) {
  return (
    <div className="section">
      <div className="label">Connection</div>
      <div className="group">
        <div className="pref-row">
          <div>
            <b>Terminal stream</b>
            <span>
              Auto separates screen updates on compatible connections. Single keeps one socket. Bytes preserves terminal
              controls. Raw uses the legacy stream. Applies on next connection.
            </span>
          </div>
          <button type="button" className="btn sm" onClick={s.settingsActions.stream}>
            {{auto: 'Auto', single: 'Single', bytes: 'Bytes', raw: 'Raw'}[s.streamMode]}
          </button>
        </div>
        <div className="pref-row">
          <div>
            <b>Origin</b>
            <span>
              {s.origin} ({s.connection})
            </span>
          </div>
        </div>
        {s.alertButton && (
          <div className="pref-row">
            <div>
              <b>Notifications</b>
              <span>Agent prompts, new feed posts and replies on this device.</span>
            </div>
            <button type="button" className="btn sm" onClick={s.settingsActions.notifications}>
              {s.alertButton}
            </button>
          </div>
        )}
        <div className="pref-row signout-row">
          <div>
            <b>Sign out this browser</b>
            <span>Clears local token and lets you pair again with a fresh QR code.</span>
          </div>
          <button
            type="button"
            className="btn sm danger signout-btn"
            data-signout
            onClick={s.settingsActions.signOut}
            aria-label="Sign Out"
            title="Sign Out"
          >
            <svg
              className="signout-ico"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
            <span className="signout-label">Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  )
}
export function Settings({settings: s}: {settings: SettingsState}) {
  const reduced = useReducedMotion()
  return (
    <LazyMotion features={domAnimation}>
      <m.div initial={reduced ? false : {opacity: 0, y: 4}} animate={{opacity: 1, y: 0}} transition={{duration: 0.16}}>
        <div className="section">
          <div className="label">Ask</div>
          <div className="group">
            <div className="pref-row">
              <div>
                <b>Use images for routing</b>
                <span>
                  {s.decisionImages
                    ? 'Send up to four previews to the decision model while typing on this device.'
                    : 'Text only. Check the decision model and routing settings on your Mac.'}
                </span>
              </div>
              <button
                type="button"
                className="btn sm"
                data-ask-images
                onClick={s.settingsActions.images}
                aria-pressed={s.useImages}
                disabled={!s.decisionImages}
              >
                {s.useImages ? 'On' : 'Off'}
              </button>
            </div>
          </div>
        </div>
        <div className="section">
          <div className="label">Appearance</div>
          <div className="group" style={{padding: 14}}>
            <div className="seg">
              {(['system', 'light', 'dark'] as const).map((label) => (
                <button
                  type="button"
                  key={label[0].toUpperCase() + label.slice(1)}
                  onClick={() => s.settingsActions.appearance(label)}
                  aria-pressed={s.appearance === label}
                >
                  {label[0].toUpperCase() + label.slice(1)}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="section">
          <div className="label">Terminal Theme</div>
          <div className="group" style={{padding: 14}}>
            <div className="themes">
              {Object.entries(s.themes).map(([name, t]) => (
                <button
                  type="button"
                  key={name}
                  className="theme"
                  onClick={() => s.settingsActions.theme(name)}
                  aria-pressed={s.themeName === name}
                >
                  <span className="swatch" style={{background: t[0], color: t[2].split(' ')[4]}}>
                    Aa
                  </span>
                  <span>{name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="section">
          <div className="label">Mobile Terminal &amp; Code Keyboard</div>
          <PreferencesList prefs={s} scaleObserver={s.scaleObserver} />
        </div>
        <Connection settings={s} />
      </m.div>
    </LazyMotion>
  )
}
