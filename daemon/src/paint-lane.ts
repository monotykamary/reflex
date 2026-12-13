import {keepQuic, sidePressure, sideRoute} from './stream-policy.ts'
import type {ServerWebSocket} from 'bun'

type Socket = ServerWebSocket<unknown>
const offers = new Map<string, PaintLane>()

// The upgrade has the same authentication and origin checks as /ws/term.
// Bind exactly once via the first message, keeping capabilities out of URLs.
export function bindPaint(ws: Socket, ticket: unknown) {
  const h3 = typeof ticket === 'string' && ticket.startsWith('h3:')
  const lane = typeof ticket === 'string' && offers.get(h3 ? ticket.slice(3) : ticket)
  if (!lane || !lane.bind(ws, h3)) {
    ws.close(4003, 'invalid paint ticket')
    return
  }
  return {close: () => lane.lost(ws), drain: lane.drain}
}

export class PaintLane {
  private socket?: Socket
  private h3 = false
  private losses = 0
  private ticket?: string
  private expires?: ReturnType<typeof setTimeout>
  private timeout?: ReturnType<typeof setTimeout>
  private offered = false
  private readonly pending = new Map<number, number>()
  private readonly sizes = new Map<number, number>()
  private fast = false
  private rtt = 0
  private priorityUntil = 0

  constructor(private readonly recover: () => void, readonly drain: () => void) {}

  offer() {
    if (this.offered) return
    this.offered = true
    this.ticket = crypto.randomUUID()
    offers.set(this.ticket, this)
    this.expires = setTimeout(() => this.revoke(), 15000)
    return this.ticket
  }

  private revoke() {
    clearTimeout(this.expires)
    if (this.ticket) offers.delete(this.ticket)
    this.ticket = undefined
  }

  bind(ws: Socket, h3 = false) {
    if (!this.ticket) return false
    this.revoke()
    this.socket = ws
    this.h3 = h3
    return true
  }

  // Never switch sockets in the middle of a dependent chain. A full
  // snapshot on the primary connection can supersede the whole chain.
  send(id: number, packet: Uint8Array, outstanding: number) {
    const route = sideRoute(!!this.socket, outstanding !== this.pending.size, this.outstanding,
      performance.now() < this.priorityUntil)
    if (!this.socket || !route.side) return false
    this.sizes.set(id, packet.byteLength)
    this.pending.set(id, performance.now())
    // Even a lone final patch needs recovery if the socket goes half-open.
    if (this.pending.size === 1) this.watch()
    try {
      if (this.socket.sendBinary(packet) !== 0) return true
    } catch {}
    const failed = this.socket
    this.lost(failed)
    try { failed.terminate() } catch {}
    // The caller records the failed id before the recovery microtask.
    return true
  }

  motion(id: number, text: string) {
    if (!this.pending.has(id)) return false
    try { this.socket?.sendText(text) } catch {}
    return true
  }

  private watch() {
    clearTimeout(this.timeout)
    const oldest = this.pending.values().next().value
    if (oldest !== undefined) {
      // A missing datagram can invalidate the rest of the chain. Bound
      // its lifetime even when there is no further output or user input.
      const limit = this.h3 ? Math.max(300, Math.min(1500, this.rtt * 4)) : 5000
      this.timeout = setTimeout(this.recover, Math.max(0, oldest + limit - performance.now()))
    }
  }

  ack(id: number) {
    const sent = this.pending.get(id)
    if (sent === undefined) return
    this.losses = 0
    const sample = performance.now() - sent
    this.fast = sample < 100
    this.rtt = this.rtt ? this.rtt * 0.75 + sample * 0.25 : sample
    for (const key of this.pending.keys()) {
      this.pending.delete(key)
      this.sizes.delete(key)
      if (key === id) break
    }
    this.watch()
  }

  interact() {
    const now = performance.now()
    this.priorityUntil = now + 300
    const oldest = this.pending.values().next().value
    const deadline = Math.max(120, Math.min(350, this.rtt * 1.5))
    return oldest === undefined ? undefined : Math.max(16, oldest + deadline - now)
  }

  get buffered() {
    const oldest = this.pending.values().next().value
    if (oldest === undefined) return false
    let bytes = 0
    for (const size of this.sizes.values()) bytes += size
    const now = performance.now()
    // A missed ACK on a previously fast link is an early sign of a
    // shared queue. Allow jitter without spending a fixed 80 ms window.
    const overdue = Math.min(80, Math.max(20, this.rtt * 1.5))
    return sidePressure(true, this.fast, now - oldest >= overdue, bytes >= (this.h3 ? 1000 : 1024), this.pending.size >= 4,
      now < this.priorityUntil, (this.socket?.getBufferedAmount() ?? 0) > 0).pause
  }
  get outstanding() { return this.pending.size > 0 }

  supersede() {
    const ids = [...this.pending.keys()]
    if (!ids.length) return ids
    if (keepQuic(this.h3, !!this.socket, (this.socket?.getBufferedAmount?.() ?? 0) > 0, ++this.losses >= 3).keep) {
      clearTimeout(this.timeout)
      this.pending.clear()
      this.sizes.clear()
      this.fast = false
    } else this.close()
    return ids
  }

  lost(ws: Socket) {
    if (ws !== this.socket) return
    this.socket = undefined
    if (this.outstanding) queueMicrotask(this.recover)
  }

  close() {
    this.revoke()
    clearTimeout(this.timeout)
    this.pending.clear()
    this.sizes.clear()
    const socket = this.socket
    this.socket = undefined
    try { socket?.terminate() } catch {}
  }
}
