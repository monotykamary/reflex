import {existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {generateVAPIDKeys, sendNotification, type PushSubscription} from 'web-push'

export function alertIds(inbox: {kind: string; opts?: unknown[]; id: number; at: number}[], feed: string[]) {
  return [
    ...inbox.filter(i => i.kind === 'ask' || i.opts?.length).map(i => 'prompt:' + i.at + ':' + i.id),
    ...feed.map(id => 'feed:' + id),
  ]
}

// Only send to browser push services. Never let a subscription select an arbitrary HTTP target.
export function supportedEndpoint(endpoint: string) {
  return /^https:\/\/(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)\/[A-Za-z0-9_:.\/-]+$/.test(endpoint)
}

type Registry = {owner: string; keys: ReturnType<typeof generateVAPIDKeys>; devices: PushSubscription[]}
export class Alerts {
  private file: string
  private registry?: Registry
  private previous?: Set<string>

  constructor(data: string, private owner: string, private send = sendNotification) {
    this.file = join(data, 'web-push.json')
    if (!existsSync(this.file)) return
    try {
      const registry: Registry = JSON.parse(readFileSync(this.file, 'utf8'))
      if (registry.owner === owner && registry.keys.publicKey && registry.keys.privateKey && Array.isArray(registry.devices)) {
        this.registry = registry
      }
    } catch {
      console.warn('reflexd: could not load push subscriptions')
    }
  }

  get active() { return !!this.registry?.devices.length }

  private save(next: Registry) {
    writeFileSync(this.file + '.tmp', JSON.stringify(next), {mode: 0o600})
    renameSync(this.file + '.tmp', this.file)
    this.registry = next
  }

  publicKey() {
    if (!this.registry) this.save({owner: this.owner, keys: generateVAPIDKeys(), devices: []})
    return this.registry!.keys.publicKey
  }

  update(endpoint: string, auth: string, p256dh: string, remove: boolean) {
    if (!this.registry || !supportedEndpoint(endpoint) || endpoint.length > 4096) return false
    const devices = this.registry.devices.filter(d => d.endpoint !== endpoint)
    if (!remove) {
      if (devices.length >= 64 || !/^[\w-]{22}$/.test(auth) || !/^[\w-]{87}$/.test(p256dh)) return false
      devices.push({endpoint, keys: {auth, p256dh}})
    }
    const existing = this.registry.devices.find(d => d.endpoint === endpoint)
    if (!remove && existing?.keys.auth === auth && existing.keys.p256dh === p256dh) return true
    this.save({...this.registry, devices})
    if (!devices.length) this.previous = undefined
    return true
  }

  observe(ids: string[]) {
    const old = this.previous
    this.previous = new Set(ids)
    if (!old || !this.registry) return
    const fresh = ids.filter(id => !old.has(id))
    if (!fresh.length) return
    const kind = fresh.some(id => id.startsWith('prompt:')) ? 'prompt' : 'feed'
    for (const device of this.registry.devices) {
      void this.send(device, kind, {
        vapidDetails: {subject: 'https://github.com/monotykamary/reflex', ...this.registry.keys},
        TTL: 600, urgency: 'high', timeout: 10000,
      }).catch(err => {
        if ((err.statusCode === 404 || err.statusCode === 410) && this.registry?.devices.includes(device)) {
          this.update(device.endpoint, '', '', true)
        } else console.warn('reflexd: push failed', err.statusCode ?? 'transport error')
      }).catch(() => console.warn('reflexd: could not remove expired push subscription'))
    }
  }
}
