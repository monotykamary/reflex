// Both sockets are authenticated by reflexd. PINs wait for a viewer, QR tickets
// wait for a phone. Never put either in URLs, logs or device discovery responses.
export type PhoneRole = 'source' | 'viewer'
type Peer = {
  sendText(text: string): number
  sendBinary(data: Uint8Array): number
  close(code: number, reason: string): void
  getBufferedAmount(): number
}

type Link = {role: PhoneRole; browser?: boolean; timer?: ReturnType<typeof setTimeout>; code?: string; peer?: Peer}

export class PhoneRelay {
  private links = new Map<Peer, Link>()
  private waiting = new Map<string, Peer>()
  private attempts: number[] = []

  open(ws: Peer, role: PhoneRole) {
    const timer = setTimeout(() => this.end(ws), 10000)
    this.links.set(ws, {role, timer})
  }

  private end(ws: Peer) {
    this.close(ws)
    ws.close(4001, 'Phone session ended')
  }

  close(ws: Peer) {
    const link = this.links.get(ws)
    if (!link) return
    this.links.delete(ws)
    clearTimeout(link.timer)
    if (link.code) this.waiting.delete(link.code)
    if (link.peer) {
      this.links.delete(link.peer)
      link.peer.close(4001, 'Phone session ended')
    }
  }

  message(ws: Peer, data: string | Uint8Array) {
    const link = this.links.get(ws)
    if (!link) return
    if (link.peer) {
      const dest = link.peer
      if (dest.getBufferedAmount() > 2_000_000) return this.end(ws)
      if (typeof data === 'string') {
        if (data.length > 4096 || dest.sendText(data) === 0) this.end(ws)
      } else if (link.role !== 'source' || data.byteLength > 4_000_000 ||
                 (data[0] !== 1 && data[0] !== 2) || dest.sendBinary(data) === 0) this.end(ws)
      return
    }
    if (link.code || typeof data !== 'string') return this.end(ws)
    if (link.role === 'viewer' && /^reflex-view:[0-9a-f]{32}$/.test(data)) {
      const phone = this.waiting.get(data)
      if (!phone) return this.end(ws)
      return this.join(phone, ws, data)
    }
    if (link.role === 'viewer' && /^browser:(qr|[0-9]{8})$/.test(data)) {
      link.browser = true
      data = data.slice('browser:'.length)
    }
    if (link.role === 'viewer' && data === 'qr') {
      const ticket = 'reflex-mirror:' + crypto.randomUUID().replaceAll('-', '')
      this.wait(ws, link, ticket)
      if (!ws.sendText(JSON.stringify({t: 'invite', ticket}))) this.end(ws)
      return
    }
    if (link.role === 'source' && /^reflex-mirror:[0-9a-f]{32}$/.test(data)) {
      const viewer = this.waiting.get(data)
      if (!viewer) return this.end(ws)
      return this.join(ws, viewer, data)
    }
    if (!/^[0-9]{8}$/.test(data)) return this.end(ws)
    if (link.role === 'source') {
      if (this.waiting.has(data)) return this.end(ws)
      return this.wait(ws, link, data)
    }
    const now = Date.now()
    this.attempts = this.attempts.filter(t => t > now - 60000)
    if (this.attempts.length >= 20) return this.end(ws)
    const phone = this.waiting.get(data)
    if (!phone) {
      this.attempts.push(now)
      return this.end(ws)
    }
    this.join(phone, ws, data)
  }

  private wait(ws: Peer, link: Link, code: string, ttl = 120000) {
    clearTimeout(link.timer)
    link.code = code
    this.waiting.set(code, ws)
    link.timer = setTimeout(() => this.end(ws), ttl)
  }

  private join(phone: Peer, viewer: Peer, code: string) {
    this.waiting.delete(code)
    const panel = this.links.get(viewer)!
    if (panel.browser) {
      // Consume the invite now, but start capture only when the browser arrives.
      clearTimeout(panel.timer)
      this.links.delete(viewer)
      const ticket = 'reflex-view:' + crypto.randomUUID().replaceAll('-', '')
      this.wait(phone, this.links.get(phone)!, ticket, 30000)
      if (!viewer.sendText(JSON.stringify({t: 'handoff', ticket}))) this.end(phone)
      viewer.close(1000, 'Opening browser')
      return
    }
    for (const [ws, peer] of [[phone, viewer], [viewer, phone]] as const) {
      const link = this.links.get(ws)!
      clearTimeout(link.timer)
      link.code = undefined
      link.peer = peer
    }
    if (!phone.sendText('joined')) this.end(phone)
  }
}
