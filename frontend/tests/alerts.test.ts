import {expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

test('push alerts use generic messages and open the feed in the existing or a new window', async () => {
  const events = new Map<string, (event: object) => void>()
  const shown: {body: string; tag: string}[] = []
  const opened: string[] = []
  const windows: object[] = []
  const self = {
    addEventListener: (name: string, handler: (event: object) => void) => events.set(name, handler),
    registration: {showNotification: async (_: string, options: typeof shown[number]) => shown.push(options)},
    clients: {matchAll: async () => windows, openWindow: (url: string) => opened.push(url)},
  }
  runInNewContext(readFileSync(new URL('../../web/alerts.js', import.meta.url), 'utf8'), {self, URL})
  function fire(name: string, data: object) {
    let done: Promise<unknown> | undefined
    events.get(name)!({...data, waitUntil: (work: Promise<unknown>) => { done = work }})
    return done
  }
  for (const kind of ['prompt', 'feed']) await fire('push', {data: {text: () => kind}})
  expect(shown.map(s => s.tag)).toEqual(['reflex-prompt', 'reflex-feed'])
  const click = {notification: {close() {}}}
  await fire('notificationclick', click)
  windows.push({url: 'https://mac.example/', postMessage: (msg: string) => opened.push(msg), focus() {}})
  await fire('notificationclick', click)
  expect(opened).toEqual(['/#feed', 'reflex-open-feed'])
})
