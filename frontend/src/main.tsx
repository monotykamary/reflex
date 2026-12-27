import {THEMES} from './terminalThemes'
import {parseAskDirectives} from './askModel'
import {agentModel} from './agentModel'
import * as commentTime from './comment-time.generated'
import DOMPurify from 'dompurify'
import {navigation} from './Navigation'
import {hydrateRoot} from 'react-dom/client'
import {useEffect} from 'react'
import {App, notification} from './App'
import {page} from './Page'
import {sheet} from './Settings'
import {keyboard} from './CodeKeys'
import type {Options, Scale} from './keyboard/controller'

// The Android shell transfers separate control and video channels to the paired document.
type VideoResult = {failed?: boolean; ms: number; muted: boolean; playing: boolean}
let videoPort: MessagePort | undefined
let finishVideo: ((result: VideoResult) => void) | undefined
window.addEventListener('message', (event) => {
  if (event.source != null || event.data !== 'reflex-feed-video' || !event.ports[0]) return
  videoPort?.close()
  videoPort = event.ports[0]
  videoPort.onmessage = ({data}) => {
    const done = finishVideo
    finishVideo = undefined
    done?.(JSON.parse(data))
  }
})

function nativeVideo(video: HTMLVideoElement, done: (result: VideoResult) => void) {
  if (!videoPort || finishVideo || !navigator.userActivation?.isActive) return false
  const url = new URL(video.currentSrc || video.src, location.href)
  if (url.origin !== location.origin || url.pathname !== '/api/media') return false
  // The native player authenticates with the paired origin's cookie. Never
  // forward the URL, which can contain a bearer token.
  videoPort.postMessage(JSON.stringify({
    path: url.searchParams.get('path'), machine: url.searchParams.get('machine') || '',
    ms: Math.round(video.currentTime * 1000), playing: !video.paused, muted: video.muted,
  }))
  finishVideo = done
  return true
}

// No key values or terminal input cross this channel.
let keyFeedback: MessagePort | undefined
window.addEventListener('message', (event) => {
  if (event.source != null || event.data !== 'reflex-key-feedback' || !event.ports[0]) return
  keyFeedback?.close()
  keyFeedback = event.ports[0]
})

const ui = {
  THEMES,
  agentModel,
  parseAskDirectives,
  nativeVideo,
  commentTime,
  toast: notification.set,
  stopAndroidAlerts: () => keyFeedback?.postMessage('stop-alerts'),
  setList(el: Element, markup: string) {
    const content = DOMPurify.sanitize(markup, {RETURN_DOM_FRAGMENT: true})
    el.replaceChildren(content ?? '')
  },
  navigation: navigation.set,
  page: page.set,
  preferences: sheet.set,
  createKeyboard(options: Options, scale: Scale) {
    const feedback = options.onHaptic
    options = {
      ...options,
      onHaptic() {
        if (!keyFeedback) return feedback?.() ?? false
        keyFeedback.postMessage('press')
        return true
      },
    }
    keyboard.set({options, scale})
    return {
      setScale(next: Scale) {
        keyboard.set({options, scale: next})
      },
      destroy() {
        keyboard.set(null)
      },
    }
  },
}
export type BrowserViews = typeof ui
declare function startReflex(views: typeof ui): void

function Client() {
  useEffect(() => {
    // The controller installs document-lifetime listeners. Start it only
    // after hydration, outside React's commit, so it can switch pages.
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) startReflex(ui)
    })
    return () => {
      cancelled = true
    }
  }, [])
  return <App />
}
const root = document.getElementById('root')
if (!root) throw new Error('Missing Reflex root')
hydrateRoot(root, <Client />)
