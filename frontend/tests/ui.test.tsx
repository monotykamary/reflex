import {Badge} from '../src/Navigation'
import {expect, test} from 'bun:test'
import {Window} from 'happy-dom'
import {renderToStaticMarkup} from 'react-dom/server'
import {Settings, type SettingsState} from '../src/Settings'
import {App} from '../src/App'
import {ReelMedia} from '../src/ReelMedia'
import {transitions} from '../src/keyboard/transitions'

const settings: SettingsState = {
  actions: {toggle() {}, scale() {}, font() {}, fit() {}},
  alertButton: 'Turn on',
  settingsActions: {notifications() {}, images() {}, appearance() {}, theme() {}, stream() {}, signOut() {}},
  questions: 0,
  feedCount: 0,
  live: false,
  offline: false,
  agents: 1,
  working: 0,
  core: true,
  scale: 'normal',
  fontSize: 13,
  preview: true,
  haptics: true,
  repeat: true,
  dynamicZones: true,
  echo: true,
  appearance: 'dark',
  themes: {Auto: ['#fff', '#000', 'a b c d red']},
  themeName: 'Auto',
  scaleObserver: true,
  useImages: false,
  decisionImages: false,
  streamMode: 'auto',
  origin: 'https://example.test',
  connection: 'HTTPS secure context',
}
test('rendered preferences expose the controller actions and accessible sign-out', () => {
  const win = new Window()
  try {
    const doc = win.document
    doc.body.innerHTML = renderToStaticMarkup(<Settings settings={settings} />)
    expect(doc.body.textContent).toContain('Notifications')
    const button = doc.querySelector('.pref-row.signout-row .btn.sm.danger.signout-btn[data-signout]')
    expect(button?.getAttribute('aria-label')).toBe('Sign Out')
    expect(button?.getAttribute('title')).toBe('Sign Out')
    expect(button?.querySelector('.signout-ico')).toBeTruthy()
    expect(button?.querySelector('.signout-label')?.textContent).toBe('Sign Out')
    expect(doc.querySelector('[data-toggle-dynamic-zones]')?.getAttribute('aria-pressed')).toBe('true')
    expect(doc.querySelector('[data-ask-images]')?.hasAttribute('disabled')).toBe(true)
    expect(doc.querySelector('[data-kbd-scale][aria-pressed=true]')?.getAttribute('data-kbd-scale')).toBe('normal')
  } finally {
    win.close()
  }
})
test('server shell has unique controls, with keyboard initially hidden', () => {
  const win = new Window()
  try {
    const doc = win.document
    doc.body.innerHTML = renderToStaticMarkup(<App />)
    const ids = Array.from(doc.querySelectorAll('[id]'), (el) => el.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(doc.getElementById('sdock')?.hasAttribute('hidden')).toBe(true)
    expect(doc.getElementById('sKbdBtn')?.getAttribute('aria-pressed')).toBe('false')
  } finally {
    win.close()
  }
})
test('only a long press locks Shift, other modifiers cycle', () => {
  expect(transitions.shiftTap.oneShot).toBe('off')
  expect(transitions.holdShift.off).toBe('locked')
  expect(transitions.tap.off).toBe('oneShot')
  expect(transitions.tap.oneShot).toBe('locked')
  expect(transitions.tap.locked).toBe('off')
})

test('tab badges hide empty counts and cap large ones', () => {
  const badge = (count: number) => renderToStaticMarkup(<Badge id="tabFeedBadge" count={count} />)
  expect(badge(0)).toContain('hidden')
  expect(badge(1)).not.toContain('hidden')
  expect(badge(1)).toContain('>1<')
  expect(badge(100)).toContain('>99+<')
})

test('ReelMedia never exposes raw absolute paths in alt text and renders clean missing-media placeholders', () => {
  const withValidSrc = renderToStaticMarkup(
    <ReelMedia
      postId="post-1"
      media={{
        backdrop: 'artifact',
        selected: 0,
        muted: true,
        slides: [
          {
            id: 's1',
            kind: 'image',
            src: '/api/media?path=%2FUsers%2Ftom%2Fshot.png',
            path: '/Users/tom/VCS/project/shot.png',
            name: 'shot.png',
            label: '/Users/tom/VCS/project/shot.png',
            caption: '',
            noted: false,
          },
        ],
      }}
    />,
  )
  expect(withValidSrc).toContain('alt="shot.png"')
  expect(withValidSrc).not.toContain('alt="/Users/tom')

  const missingImage = renderToStaticMarkup(
    <ReelMedia
      postId="post-2"
      media={{
        backdrop: 'artifact',
        selected: 0,
        muted: true,
        slides: [
          {
            id: 's2',
            kind: 'image',
            src: '',
            path: '/Users/tom/VCS/missing-shot.png',
            name: '/Users/tom/VCS/missing-shot.png',
            label: '/Users/tom/VCS/missing-shot.png',
            caption: '',
            noted: false,
          },
        ],
      }}
    />,
  )
  expect(missingImage).toContain('reel-media-missing')
  expect(missingImage).toContain('Preview unavailable')
  expect(missingImage).toContain('missing-shot.png')
  expect(missingImage).not.toContain('/Users/tom/VCS/missing-shot.png</div')

  const missingVideo = renderToStaticMarkup(
    <ReelMedia
      postId="post-3"
      media={{
        backdrop: 'artifact',
        selected: 0,
        muted: true,
        slides: [
          {
            id: 's3',
            kind: 'video',
            src: '',
            path: '/Users/tom/VCS/demo.mp4',
            name: 'demo.mp4',
            label: 'demo.mp4',
            caption: '',
            noted: false,
          },
        ],
      }}
    />,
  )
  expect(missingVideo).toContain('reel-media-missing')
  expect(missingVideo).toContain('Video unavailable')
  expect(missingVideo).toContain('demo.mp4')
})
