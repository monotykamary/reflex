import {expect, test} from 'bun:test'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Alerts, alertIds, supportedEndpoint} from '../src/alerts.ts'

test('push only on new actionable items, including replacements at the same count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-alerts-'))
  try {
    const sent: unknown[] = []
    const alerts = new Alerts(dir, 'owner', async (_, payload) => {
      sent.push(payload)
      return {statusCode: 201, headers: {}, body: ''}
    })
    const endpoint = 'https://fcm.googleapis.com/fcm/send/device'
    const key = alerts.publicKey()
    expect(alerts.update(endpoint, 'a'.repeat(22), key, false)).toBe(true)
    expect(new Alerts(dir, 'owner').publicKey()).toBe(key)
    expect(new Alerts(dir, 'rotated').active).toBe(false)
    const items = [{id: 1, at: 1, kind: 'ready'}]
    alerts.observe(alertIds([], ['a']))
    alerts.observe(alertIds(items, ['a']))
    expect(sent).toEqual([])
    alerts.observe(alertIds(items, ['b']))
    items.push({id: 2, at: 2, kind: 'ask'})
    alerts.observe(alertIds(items, ['b']))
    alerts.observe(alertIds(items, ['b']))
    alerts.observe(alertIds([], []))
    expect(sent).toEqual(['feed', 'prompt'])
    expect(alerts.update(endpoint, '', '', true)).toBe(true)
    expect(new Alerts(dir, 'owner').active).toBe(false)
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('subscription endpoints are restricted to push providers', () => {
  expect(supportedEndpoint('https://web.push.apple.com/Qabc-123')).toBe(true)
  expect(supportedEndpoint('https://fcm.googleapis.com@localhost/foo')).toBe(false)
  expect(supportedEndpoint('https://localhost/foo')).toBe(false)
})
