// Reflex AudioWorklet processor for voxl microphone passthrough (/desktop/<machine>/mic.js).
//
// Fixes two browser/WebKit audio capture failures in stock voxl mic.js:
// 1. Writes silent output buffers so WebKit/Safari/WKWebView audio render threads
//    actively pull process() when connected through a zero-gain sink to destination.
// 2. Cleanly resamples non-48 kHz AudioContext sample rates (e.g., 96 kHz built-in
//    MacBook mics or 44.1 kHz Bluetooth headsets) to exact 48 kHz 960-sample (20 ms)
//    frames, staying bit-exact 1:1 when sampleRate === 48000.

;(() => {
  const TARGET_RATE = 48000
  const FRAME_SAMPLES = 960

  class ReflexMicCapture extends AudioWorkletProcessor {
    buf: Float32Array
    n: number
    srcRate: number
    ratio: number
    pos: number
    prevSample: number
    hasPrev: boolean

    constructor() {
      super()
      this.buf = new Float32Array(FRAME_SAMPLES)
      this.n = 0
      this.srcRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : TARGET_RATE
      this.ratio = this.srcRate / TARGET_RATE
      this.pos = 0
      this.prevSample = 0
      this.hasPrev = false
    }

    pushSample(v: number) {
      this.buf[this.n++] = v
      if (this.n === FRAME_SAMPLES) {
        const out = this.buf
        this.port.postMessage(out, [out.buffer])
        this.buf = new Float32Array(FRAME_SAMPLES)
        this.n = 0
      }
    }

    process(inputs: Float32Array[][], outputs: Float32Array[][]) {
      // Zero any connected output so a WebKit pull-graph connection to destination stays silent.
      const outGroup = outputs && outputs[0]
      if (outGroup) {
        for (let c = 0; c < outGroup.length; c++) {
          outGroup[c]?.fill(0)
        }
      }

      const inGroup = inputs && inputs[0]
      const ch0 = inGroup && inGroup[0]
      if (!ch0 || ch0.length === 0) return true

      if (Math.abs(this.srcRate - TARGET_RATE) < 1) {
        // Exact 48 kHz fast path: bit-identical to stock voxl mic.js.
        for (let i = 0; i < ch0.length; i++) {
          this.pushSample(ch0[i])
        }
        return true
      }

      // Linear resampling from arbitrary hardware sampleRate (e.g., 96 kHz / 44.1 kHz) to 48 kHz.
      const len = ch0.length
      if (!this.hasPrev) {
        this.prevSample = ch0[0]
        this.hasPrev = true
      }
      const step = this.ratio
      let p = this.pos
      while (p < len) {
        const idx = Math.floor(p)
        const frac = p - idx
        const s0 = idx === 0 ? (p < 0 ? this.prevSample : ch0[0]) : ch0[idx]
        const s1 = idx + 1 < len ? ch0[idx + 1] : ch0[len - 1]
        const sample = p < 0 ? this.prevSample * (1 - (p + 1)) + ch0[0] * (p + 1) : s0 + (s1 - s0) * frac
        this.pushSample(sample)
        p += step
      }
      this.prevSample = ch0[len - 1]
      this.pos = p - len
      return true
    }
  }

  registerProcessor('mic-capture', ReflexMicCapture)
})()
