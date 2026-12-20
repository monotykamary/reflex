import {expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const script = readFileSync(new URL('../../web/term.js', import.meta.url), 'utf8')

test('Android sends web addresses through WebView navigation and ignores non-web schemes', () => {
  const navigations: string[] = []
  const ctx = {
    window: {},
    navigator: {userAgent: 'Android ReflexAndroid'},
    location: {assign: (url: string) => navigations.push(url)},
  }
  runInNewContext(script, ctx)
  runInNewContext(`
    for (const url of ['javascript:alert(1)', 'intent://foo', 'file:///tmp/x', 'http://mac:3000/', 'https://example.org/']) {
      openWebLink(url)
    }
  `, ctx)
  expect(navigations).toEqual(['http://mac:3000/', 'https://example.org/'])
})

test('links retain balanced punctuation, query strings and fragments', () => {
  const ctx = {window: {}}
  runInNewContext(script, ctx)
  const urls = runInNewContext(`webLinks('See (https://example.org/a(b)?a=1&b=2#note). [www.example.com] http://[::1]:3000/').map(v => v.href)`, ctx)
  expect(urls).toEqual(['https://example.org/a(b)?a=1&b=2#note', 'https://www.example.com', 'http://[::1]:3000/'])
})
