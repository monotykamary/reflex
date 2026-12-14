import DOMPurify from 'dompurify'
import {navigation} from './Navigation'
import {hydrateRoot} from 'react-dom/client'
import {useEffect} from 'react'
import {App, notification} from './App'
import {page} from './Page'
import {sheet} from './Settings'
import {keyboard} from './CodeKeys'
import type {Options, Scale} from './keyboard/controller'

const ui = {
  toast: notification.set,
  setList(el: Element, markup: string) {
    const content = DOMPurify.sanitize(markup, {RETURN_DOM_FRAGMENT: true})
    el.replaceChildren(content ?? '')
  },
  navigation: navigation.set,
  page: page.set,
  preferences: sheet.set,
  createKeyboard(options: Options, scale: Scale) {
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
