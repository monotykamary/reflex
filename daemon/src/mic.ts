// voxl sends one 20 ms mono frame per binary message. Pace at the last
// Reflex proxy only, leaving voxl's own two-frame device prefill in place.
import {dlopen} from 'bun:ffi'

const SAMPLES = 960
const OPUS = 0x12
const PCM = 0x13

function loadOpus() {
  const paths = process.platform === 'darwin'
    ? ['/opt/homebrew/lib/libopus.0.dylib', '/usr/local/lib/libopus.0.dylib']
    : ['/usr/lib/x86_64-linux-gnu/libopus.so.0', '/usr/lib/aarch64-linux-gnu/libopus.so.0', '/usr/lib64/libopus.so.0', '/usr/lib/libopus.so.0']
  for (const path of paths) {
    try {
      return dlopen(path, {
        opus_decoder_get_size: {args: ['i32'], returns: 'i32'},
        opus_decoder_init: {args: ['ptr', 'i32', 'i32'], returns: 'i32'},
        opus_decode: {args: ['ptr', 'ptr', 'i32', 'ptr', 'i32', 'i32'], returns: 'i32'},
      }).symbols
    } catch {}
  }
  return null
}
let library: ReturnType<typeof loadOpus> | undefined

// Decode into voxl's existing PCM wire format. Conceal on a *copy* of the
// decoder: a WebSocket stall delays packets, it doesn't erase them.
export function opusDecoder() {
  if (library === undefined) library = loadOpus()
  const api = library
  if (!api) return null
  const state = new Uint8Array(api.opus_decoder_get_size(1))
  if (api.opus_decoder_init(state, 48000, 1)) return null
  let prediction: Uint8Array | undefined
  return (packet: Uint8Array | null) => {
    if (packet) prediction = undefined
    const decoder = packet ? state : (prediction ??= state.slice())
    const audio = new Int16Array(SAMPLES)
    const n = api.opus_decode(decoder, packet, packet?.length ?? 0, audio, SAMPLES, 0)
    return n === SAMPLES ? audio : null
  }
}

function pcmPacket(samples: Int16Array) {
  const packet = new Uint8Array(1 + samples.byteLength)
  packet[0] = PCM
  packet.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), 1)
  return packet
}

export class MicPlayout {
  private queue: Uint8Array[] = []
  private decoder = opusDecoder()
  private timer?: ReturnType<typeof setTimeout>
  private deadline = 0
  private lastArrival?: number
  private misses = 0
  private stable = 0
  private tail = 0
  private lastOpus = false
  private previousSilent = false
  private target = 3
  private running = false
  private stopped = false
  private counters = {underruns: 0, concealed: 0, trimmedSilence: 0, dropped: 0, jitterMs: 0}

  constructor(private send: (packet: Uint8Array) => void, private auto = true) {}

  stats() {
    return {...this.counters, bufferedMs: this.queue.length * 20, targetMs: this.target * 20, opusPLC: !!this.decoder}
  }

  push(packet: Uint8Array, now = performance.now()) {
    if (packet[0] !== OPUS && packet[0] !== PCM) return false
    if (this.stopped) return true
    if (packet[0] === PCM ? packet.length !== 1921 : packet.length < 2 || packet.length > 1276) {
      this.counters.dropped++
      return true
    }
    if (this.lastArrival !== undefined) {
      const deviation = Math.min(200, Math.abs(now - this.lastArrival - 20))
      this.counters.jitterMs += (deviation - this.counters.jitterMs) / 16
    }
    if (this.counters.jitterMs > 12) this.target = Math.max(5, this.target)
    this.lastArrival = now
    // Own the bytes across Bun WebSocket callbacks. Bound burst latency even
    // if a sleeping browser flushes seconds of stale speech at once.
    this.queue.push(new Uint8Array(packet))
    if (this.queue.length > 8) {
      this.queue.shift()
      this.counters.dropped++
    }
    if (!this.running && this.queue.length >= this.target) {
      this.running = true
      this.deadline = now
      if (this.auto) {
        this.tick() // prime voxl's device queue
        this.pump()
      }
    }
    return true
  }

  private pump() {
    this.tick()
    if (!this.running) return
    const now = performance.now()
    this.deadline = Math.max(now + 5, this.deadline + 20)
    this.timer = setTimeout(() => this.pump(), Math.ceil(this.deadline - now))
  }

  tick() {
    if (!this.running) return
    // Stay at 1x, even under sustained queue pressure. Decode in sequence
    // to preserve Opus state. Catch up only inside digital silence, one
    // complete 20 ms frame at a time. The hard cap in push handles overload.
    let packet = this.queue.shift()
    let audio: Int16Array | null = null
    if (!packet) {
      if (++this.misses === 1) {
        this.counters.underruns++
        this.target = Math.min(6, this.target + 1)
        this.stable = 0
      }
      if (this.misses > 2) {
        this.running = false
        this.misses = 0
        this.tail = 0
        return
      }
      if (this.lastOpus && this.decoder) audio = this.decoder(null)
      if (audio) this.counters.concealed++
      else {
        // PCM or no libopus: fade to silence instead of a hard cut.
        audio = new Int16Array(SAMPLES)
        for (let i = 0; i < 240; i++) audio[i] = this.tail * (1 - i / 240)
      }
    } else {
      this.misses = 0
      if (++this.stable >= 500) {
        if (this.counters.jitterMs < 5) this.target = Math.max(3, this.target - 1)
        this.stable = 0
      }
      while (packet) {
        this.lastOpus = packet[0] === OPUS
        if (this.lastOpus && !this.decoder) {
          this.previousSilent = false
          this.send(packet)
          return
        }
        audio = this.lastOpus ? this.decoder!(packet.subarray(1)) : new Int16Array(packet.slice(1).buffer)
        if (!audio) {
          this.counters.dropped++
          audio = new Int16Array(SAMPLES)
          break
        }
        if (!this.previousSilent || this.queue.length < this.target || audio.some(sample => sample !== 0)) break
        this.counters.trimmedSilence++
        packet = this.queue.shift()
      }
    }
    if (!audio) return
    this.previousSilent = !!packet && !audio.some(sample => sample !== 0)
    this.tail = audio[SAMPLES - 1]!
    this.send(pcmPacket(audio))
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    this.running = false
    this.queue = []
  }
}
