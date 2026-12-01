import type {ServerWebSocket} from 'bun'

// Low-latency authenticated WebSocket camera relay (phone / remote Mac -> local Reflex.app -> CMIOExtension).
//
// Wire framing (binary, source -> sink):
//   byte 0:    frame kind (1 = H.264 Annex-B keyframe, 2 = H.264 Annex-B delta, 3 = JPEG)
//   bytes 1-4: uint32 big-endian monotonic timestamp (ms)
//   bytes 5..: encoded frame payload
//
// Text JSON control messages:
//   source -> sink: {"type":"start","codec":"h264"|"jpeg","width":1280,"height":720,"fps":30}
//                   {"type":"stop"}
//                   {"type":"ping"}
//   sink -> source: {"type":"status","sinkConnected":true,"ready":true,"viewers":0}

const MAX_FRAME_BYTES = 4 * 1024 * 1024
const SINK_BACKPRESSURE_BYTES = 512 * 1024

export const CAM_FRAME_H264_KEY = 1
export const CAM_FRAME_H264_DELTA = 2
export const CAM_FRAME_JPEG = 3

export type CamRole = 'source' | 'sink'

export class CameraRelay {
  private readonly sinks = new Set<ServerWebSocket<unknown>>()
  private activeSource: ServerWebSocket<unknown> | null = null
  private sinkReady = false
  private lastStartMsg: string | null = null

  status(): {sinkConnected: boolean; ready: boolean; active: boolean} {
    return {
      sinkConnected: this.sinks.size > 0,
      ready: this.sinks.size > 0 && this.sinkReady,
      active: this.activeSource !== null,
    }
  }

  private sendStatusToSource() {
    if (!this.activeSource) return
    try {
      this.activeSource.sendText(
        JSON.stringify({
          type: 'status',
          sinkConnected: this.sinks.size > 0,
          ready: this.sinks.size > 0 && this.sinkReady,
        }),
      )
    } catch {}
  }

  attach(ws: ServerWebSocket<unknown>, role: CamRole) {
    if (role === 'sink') {
      this.sinks.add(ws)
      if (this.activeSource && this.lastStartMsg) {
        try {
          ws.sendText(this.lastStartMsg)
        } catch {}
      }
      this.sendStatusToSource()
      return
    }

    // New source takes over cleanly so stale tabs never block a fresh camera stream.
    if (this.activeSource && this.activeSource !== ws) {
      const prev = this.activeSource
      this.activeSource = null
      this.lastStartMsg = null
      try {
        prev.close(1000, 'superseded')
      } catch {}
      this.broadcastToSinks('{"type":"stop"}')
    }
    this.activeSource = ws
    this.sendStatusToSource()
  }

  onMessage(ws: ServerWebSocket<unknown>, role: CamRole, message: string | Buffer | Uint8Array) {
    if (role === 'sink') {
      if (typeof message !== 'string') return
      try {
        const msg = JSON.parse(message) as {type?: string; ready?: boolean}
        if (msg.type === 'ping') {
          ws.sendText('{"type":"pong"}')
          return
        }
        if (msg.type === 'status') {
          if (typeof msg.ready === 'boolean') this.sinkReady = msg.ready
          this.sendStatusToSource()
        }
      } catch {}
      return
    }

    // Source messages: ignore if no longer the active source.
    if (ws !== this.activeSource) return

    if (typeof message === 'string') {
      try {
        const msg = JSON.parse(message) as {type?: string}
        if (msg.type === 'ping') {
          ws.sendText('{"type":"pong"}')
          return
        }
        if (msg.type === 'start') {
          this.lastStartMsg = message
          this.broadcastToSinks(message)
          return
        }
        if (msg.type === 'stop') {
          this.lastStartMsg = null
          this.broadcastToSinks(message)
        }
      } catch {}
      return
    }

    const bytes = message instanceof Uint8Array ? message : new Uint8Array(message)
    if (bytes.byteLength < 5 || bytes.byteLength > MAX_FRAME_BYTES) return
    const frameKind = bytes[0]!

    for (const sink of this.sinks) {
      // Under backpressure, drop H.264 delta frames so latency stays low while
      // letting keyframes and JPEGs through to recover cleanly.
      if (frameKind === CAM_FRAME_H264_DELTA && sink.getBufferedAmount() > SINK_BACKPRESSURE_BYTES) {
        continue
      }
      try {
        sink.sendBinary(bytes)
      } catch {
        this.sinks.delete(sink)
      }
    }
  }

  detach(ws: ServerWebSocket<unknown>, role: CamRole) {
    if (role === 'sink') {
      this.sinks.delete(ws)
      if (this.sinks.size === 0) this.sinkReady = false
      this.sendStatusToSource()
      return
    }

    if (ws === this.activeSource) {
      this.activeSource = null
      this.lastStartMsg = null
      this.broadcastToSinks('{"type":"stop"}')
    }
  }

  private broadcastToSinks(text: string) {
    for (const sink of this.sinks) {
      try {
        sink.sendText(text)
      } catch {
        this.sinks.delete(sink)
      }
    }
  }
}
