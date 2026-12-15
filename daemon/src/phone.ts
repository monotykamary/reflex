// Both sockets are authenticated by reflexd. The phone also generates a short-lived,
// single-use join code. Never put codes in URLs, logs or device discovery responses.
export type PhoneRole = 'source' | 'viewer'
type Peer = {
  sendText(text: string): number
  sendBinary(data: Uint8Array): number
  close(code: number, reason: string): void
  getBufferedAmount(): number
}

type Link = {role: PhoneRole; timer?: ReturnType<typeof setTimeout>; code?: string; peer?: Peer}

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
    if (link.code || typeof data !== 'string' || !/^[0-9]{8}$/.test(data)) return this.end(ws)
    clearTimeout(link.timer)
    if (link.role === 'source') {
      if (this.waiting.has(data)) return this.end(ws)
      link.code = data
      this.waiting.set(data, ws)
      link.timer = setTimeout(() => this.end(ws), 120000)
      return
    }
    const now = Date.now()
    this.attempts = this.attempts.filter(t => t > now - 60000)
    if (this.attempts.length >= 20) return this.end(ws)
    const phone = this.waiting.get(data)
    if (!phone) {
      this.attempts.push(now)
      return this.end(ws)
    }
    this.waiting.delete(data)
    const source = this.links.get(phone)!
    clearTimeout(source.timer)
    source.code = undefined
    source.peer = ws
    link.peer = phone
    phone.sendText('joined')
  }
}
