// Reflex adaptive jitter-buffered PCM AudioWorklet for voxl (/desktop/<machine>/audio.js).
//
// Replaces voxl's fixed 50 ms hard-repriming / hard-dropping worklet with:
// 1. Configurable jitter buffer modes ("adaptive", "low", "smooth") injected by reflexd.
// 2. Smart jitter-underrun vs true-silence detection (voxl skips all-zero 10 ms frames),
//    expanding the target buffer on mid-stream network stalls and relaxing back once clean.
// 3. Smooth ±1.5–2.5% fractional linear-interpolation rate control to absorb TCP bursts
//    and host/client clock drift without hard sample cuts.
// 4. Zero-click exponential fade-out on underrun, 4 ms fade-in on recovery, and 5 ms
//    overlap-add crossfade if an extreme stall forces a catch-up skip.
//
// Compatible with voxl's AudioWorkletNode('pcm-player') + MessageChannel protocol.

(() => {
  const CFG = (typeof globalThis !== 'undefined' && globalThis.__REFLEX_AUDIO_CFG) || {}

  function resolveModeParams(mode, sr) {
    const ms = (v) => Math.max(128, Math.round((sr * v) / 1000))
    if (mode === 'low') {
      return {
        mode: 'low',
        minTarget: ms(50),
        initTarget: ms(50),
        maxTarget: ms(90),
        adaptStep: 0,
        relaxAfter: sr * 8,
        relaxPerBlock: 0,
        maxSpeedUp: 0.02,
        maxSlowDown: 0.012,
        hardCapOffset: ms(150),
      }
    }
    if (mode === 'smooth') {
      return {
        mode: 'smooth',
        minTarget: ms(130),
        initTarget: ms(140),
        maxTarget: ms(280),
        adaptStep: ms(30),
        relaxAfter: sr * 10,
        relaxPerBlock: 0.0015 * 128,
        maxSpeedUp: 0.025,
        maxSlowDown: 0.015,
        hardCapOffset: ms(220),
      }
    }
    // Default: "adaptive"
    return {
      mode: 'adaptive',
      minTarget: ms(60),
      initTarget: ms(75),
      maxTarget: ms(220),
      adaptStep: ms(25),
      relaxAfter: sr * 6,
      relaxPerBlock: 0.002 * 128,
      maxSpeedUp: 0.025,
      maxSlowDown: 0.015,
      hardCapOffset: ms(180),
    }
  }

  class ReflexPcmPlayer extends AudioWorkletProcessor {
    constructor() {
      super()
      const sr = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000
      this.sr = sr
      // 131072 samples = ~2.73 s at 48 kHz (power-of-2 mask for branchless wrap)
      this.cap = 131072
      this.mask = this.cap - 1
      this.l = new Float32Array(this.cap)
      this.r = new Float32Array(this.cap)
      this.rd = 0
      this.wr = 0
      this.avail = 0
      this.frac = 0

      this.fadeLen = Math.max(64, Math.round((sr * 4) / 1000)) // 4 ms ramp
      this.xfadeLen = Math.max(96, Math.round((sr * 5) / 1000)) // 5 ms skip crossfade
      this.deadband = Math.max(128, Math.round((sr * 12) / 1000)) // ±12 ms bit-exact zone
      this.jitterGapMax = Math.round((sr * 450) / 1000) // <= 450 ms gap after active audio = jitter underrun

      this.applyMode(CFG.mode || 'adaptive')

      this.priming = true
      this.rate = 1.0
      this.fadeInPos = 0
      this.lastL = 0
      this.lastR = 0
      this.signalEnv = 0
      this.wasActiveBeforeDry = false
      this.dryGapSamples = 0
      this.cleanSamples = 0
      this.underruns = 0
      this.skips = 0

      this.port.addEventListener('message', (e) => {
        const d = e && e.data
        if (!d) return
        if (d.mode) this.applyMode(d.mode)
        if (d.port) {
          d.port.addEventListener('message', (m) => this.push(m.data))
          d.port.start()
        }
      })
      this.port.start()
    }

    applyMode(mode) {
      const p = resolveModeParams(mode, this.sr)
      this.mode = p.mode
      this.minTarget = p.minTarget
      this.maxTarget = p.maxTarget
      this.target = p.initTarget
      this.adaptStep = p.adaptStep
      this.relaxAfter = p.relaxAfter
      this.relaxPerBlock = p.relaxPerBlock
      this.maxSpeedUp = p.maxSpeedUp
      this.maxSlowDown = p.maxSlowDown
      this.hardCapOffset = p.hardCapOffset
    }

    push(chunk) {
      if (!chunk || !chunk.l || !chunk.l.length) return
      const l = chunk.l
      const r = chunk.r && chunk.r.length >= l.length ? chunk.r : l
      const len = l.length
      const mask = this.mask

      // Guard against ring overflow if the worklet hasn't been pulled (e.g. suspended AudioContext).
      if (len >= this.cap - 2) {
        const keep = Math.min(len, this.cap - 2)
        const off = len - keep
        this.rd = 0
        this.wr = 0
        this.avail = 0
        this.frac = 0
        for (let i = 0; i < keep; i++) {
          this.l[this.wr] = l[off + i]
          this.r[this.wr] = r[off + i]
          this.wr = (this.wr + 1) & mask
        }
        this.avail = keep
      } else {
        const maxSafe = this.cap - 2
        if (this.avail + len > maxSafe) {
          const drop = this.avail + len - maxSafe
          this.rd = (this.rd + drop) & mask
          this.avail -= drop
          this.frac = 0
        }
        let w = this.wr
        const ringL = this.l
        const ringR = this.r
        for (let i = 0; i < len; i++) {
          ringL[w] = l[i]
          ringR[w] = r[i]
          w = (w + 1) & mask
        }
        this.wr = w
        this.avail += len
      }

      // If audio resumed quickly after running dry during active sound, count as a jitter underrun
      // rather than a normal pause (voxl suppresses all-zero 10 ms silence frames).
      if (this.priming && this.wasActiveBeforeDry) {
        if (this.dryGapSamples <= this.jitterGapMax) {
          this.underruns++
          if (this.adaptStep > 0) {
            this.target = Math.min(this.maxTarget, this.target + this.adaptStep)
          }
        }
        this.wasActiveBeforeDry = false
      }

      // Extreme burst safety cap (e.g., tab wake / multi-second TCP stall): crossfade-skip excess
      // smoothly down to target so latency stays bounded with zero click.
      const hardCap = Math.max(this.target, this.minTarget) + this.hardCapOffset
      if (this.avail > hardCap) {
        const want = Math.max(this.xfadeLen + 2, Math.round(this.target))
        const drop = this.avail - want
        if (drop > 0) {
          const xf = Math.min(this.xfadeLen, drop, want)
          const oldRd = this.rd
          const newRd = (this.rd + drop) & mask
          const ringL = this.l
          const ringR = this.r
          for (let k = 0; k < xf; k++) {
            const a = k / xf
            const b = 1 - a
            const oi = (oldRd + k) & mask
            const ni = (newRd + k) & mask
            ringL[ni] = ringL[oi] * b + ringL[ni] * a
            ringR[ni] = ringR[oi] * b + ringR[ni] * a
          }
          this.rd = newRd
          this.avail -= drop
          this.frac = 0
          this.skips++
        }
      }
    }

    process(_inputs, outputs) {
      const out = outputs[0]
      if (!out || !out[0]) return true
      const outL = out[0]
      const outR = out[1]
      const n = outL.length

      if (this.priming) {
        this.dryGapSamples += n
        // Smoothly decay any residual tail from an underrun to zero before resuming.
        if (Math.abs(this.lastL) > 1e-5 || Math.abs(this.lastR) > 1e-5) {
          let lv = this.lastL
          let rv = this.lastR
          for (let i = 0; i < n; i++) {
            lv *= 0.94
            rv *= 0.94
            outL[i] = lv
            if (outR) outR[i] = rv
          }
          this.lastL = Math.abs(lv) > 1e-5 ? lv : 0
          this.lastR = Math.abs(rv) > 1e-5 ? rv : 0
          return true
        }
        if (this.avail < this.target) return true
        this.priming = false
        this.fadeInPos = 0
        this.frac = 0
        this.rate = 1.0
      }

      // Compute gentle playback-rate adjustment once per render quantum (~2.67 ms).
      const level = this.avail - this.frac
      const err = level - this.target
      let wantRate = 1.0
      if (err > this.deadband) {
        const over = err - this.deadband
        wantRate = 1.0 + Math.min(this.maxSpeedUp, over / (this.sr * 1.5))
      } else if (err < -this.deadband && this.avail > this.fadeLen * 2) {
        const under = -err - this.deadband
        wantRate = 1.0 - Math.min(this.maxSlowDown, under / (this.sr * 2.5))
      }
      this.rate = this.rate * 0.9 + wantRate * 0.1
      const step = Math.abs(this.rate - 1.0) < 0.0005 ? 1.0 : this.rate

      const ringL = this.l
      const ringR = this.r
      const mask = this.mask
      const fadeLen = this.fadeLen
      let env = this.signalEnv
      let lastL = this.lastL
      let lastR = this.lastR

      for (let i = 0; i < n; i++) {
        if (this.avail < 2) {
          // Underrun: decay smoothly to zero over remaining samples in this block and re-prime.
          this.priming = true
          this.wasActiveBeforeDry = env > 0.0015
          this.dryGapSamples = n - i
          this.cleanSamples = 0
          for (let j = i; j < n; j++) {
            lastL *= 0.94
            lastR *= 0.94
            outL[j] = lastL
            if (outR) outR[j] = lastR
          }
          this.lastL = Math.abs(lastL) > 1e-5 ? lastL : 0
          this.lastR = Math.abs(lastR) > 1e-5 ? lastR : 0
          this.signalEnv = env
          return true
        }

        const i0 = this.rd
        const i1 = (i0 + 1) & mask
        const f = this.frac
        let sl = f === 0 ? ringL[i0] : ringL[i0] + (ringL[i1] - ringL[i0]) * f
        let sr = f === 0 ? ringR[i0] : ringR[i0] + (ringR[i1] - ringR[i0]) * f

        const peak = Math.max(Math.abs(sl), Math.abs(sr))
        env = peak > env ? peak : env * 0.9985

        if (this.fadeInPos < fadeLen) {
          const g = this.fadeInPos / fadeLen
          sl *= g
          sr *= g
          this.fadeInPos++
        }

        outL[i] = sl
        if (outR) outR[i] = sr
        lastL = sl
        lastR = sr

        const nextPos = f + step
        let whole = nextPos | 0
        if (whole >= this.avail) {
          whole = this.avail
          this.frac = 0
        } else {
          this.frac = nextPos - whole
        }
        this.rd = (i0 + whole) & mask
        this.avail -= whole
      }

      this.lastL = lastL
      this.lastR = lastR
      this.signalEnv = env

      // Slowly relax an expanded adaptive target back toward minTarget during sustained clean audio.
      if (this.relaxPerBlock > 0 && env > 0.0015) {
        this.cleanSamples += n
        if (this.cleanSamples >= this.relaxAfter && this.target > this.minTarget) {
          this.target = Math.max(this.minTarget, this.target - this.relaxPerBlock)
        }
      }
      return true
    }
  }

  registerProcessor('pcm-player', ReflexPcmPlayer)
})()
