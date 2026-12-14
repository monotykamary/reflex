// Reflex adaptive jitter-buffered PCM AudioWorklet for voxl (/desktop/<machine>/audio.js).
//
// Replaces voxl's fixed 50 ms hard-repriming / hard-dropping worklet with:
// 1. Configurable jitter buffer modes ("adaptive", "low", "smooth") injected by reflexd.
// 2. Strictly bit-exact 1.0x playback (ZERO pitch/rate warping — never resamples audio).
// 3. Smart jitter-underrun vs true-silence detection (voxl skips all-zero 10 ms frames),
//    expanding the target buffer on mid-stream network stalls and relaxing back once clean.
// 4. Silent-gap excess trimming (inaudible catch-up during quiet passages) and a 10 ms
//    cosine/Hann overlap-add crossfade if an extreme burst exceeds hard headroom.
// 5. Zero-click exponential decay tail on underrun and 4 ms cosine fade-in on recovery.
//
// Compatible with voxl's AudioWorkletNode('pcm-player') + MessageChannel protocol.

;(() => {
  const CFG = (typeof globalThis !== 'undefined' && globalThis.__REFLEX_AUDIO_CFG) || {}

  function resolveModeParams(mode: string, sr: number) {
    const ms = (v: number) => Math.max(128, Math.round((sr * v) / 1000))
    if (mode === 'low') {
      return {
        mode: 'low',
        minTarget: ms(50),
        initTarget: ms(50),
        maxTarget: ms(80),
        adaptStep: 0,
        relaxAfter: sr * 8,
        relaxPerBlock: 0,
        softTrimOffset: ms(70),
        hardCapOffset: ms(160),
      }
    }
    if (mode === 'smooth') {
      return {
        mode: 'smooth',
        minTarget: ms(140),
        initTarget: ms(150),
        maxTarget: ms(300),
        adaptStep: ms(30),
        relaxAfter: sr * 10,
        relaxPerBlock: 0.0015 * 128,
        softTrimOffset: ms(90),
        hardCapOffset: ms(200),
      }
    }
    // Default: "adaptive"
    return {
      mode: 'adaptive',
      minTarget: ms(65),
      initTarget: ms(80),
      maxTarget: ms(220),
      adaptStep: ms(25),
      relaxAfter: sr * 8,
      relaxPerBlock: 0.002 * 128,
      softTrimOffset: ms(80),
      hardCapOffset: ms(180),
    }
  }

  class ReflexPcmPlayer extends AudioWorkletProcessor {
    declare sr: number
    declare cap: number
    declare mask: number
    declare l: Float32Array
    declare r: Float32Array
    declare rd: number
    declare wr: number
    declare avail: number
    declare fadeLen: number
    declare xfadeLen: number
    declare jitterGapMax: number
    declare priming: boolean
    declare fadeInPos: number
    declare lastL: number
    declare lastR: number
    declare signalEnv: number
    declare wasActiveBeforeDry: boolean
    declare dryGapSamples: number
    declare cleanSamples: number
    declare underruns: number
    declare skips: number
    declare quietTrims: number
    declare mode: string
    declare minTarget: number
    declare maxTarget: number
    declare target: number
    declare adaptStep: number
    declare relaxAfter: number
    declare relaxPerBlock: number
    declare softTrimOffset: number
    declare hardCapOffset: number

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

      this.fadeLen = Math.max(64, Math.round((sr * 4) / 1000)) // 4 ms cosine fade-in
      this.xfadeLen = Math.max(128, Math.round((sr * 10) / 1000)) // 10 ms Hann splice on hard cap
      this.jitterGapMax = Math.round((sr * 450) / 1000) // <= 450 ms gap after active audio = jitter underrun

      this.applyMode(CFG.mode || 'adaptive')

      this.priming = true
      this.fadeInPos = 0
      this.lastL = 0
      this.lastR = 0
      this.signalEnv = 0
      this.wasActiveBeforeDry = false
      this.dryGapSamples = 0
      this.cleanSamples = 0
      this.underruns = 0
      this.skips = 0
      this.quietTrims = 0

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

    applyMode(mode: string) {
      const p = resolveModeParams(mode, this.sr)
      this.mode = p.mode
      this.minTarget = p.minTarget
      this.maxTarget = p.maxTarget
      this.target = p.initTarget
      this.adaptStep = p.adaptStep
      this.relaxAfter = p.relaxAfter
      this.relaxPerBlock = p.relaxPerBlock
      this.softTrimOffset = p.softTrimOffset
      this.hardCapOffset = p.hardCapOffset
    }

    crossfadeTrimTo(wantSamples) {
      const want = Math.max(this.xfadeLen + 1, Math.round(wantSamples))
      const drop = this.avail - want
      if (drop <= 0) return false
      const mask = this.mask
      const xf = Math.min(this.xfadeLen, drop, want)
      const oldRd = this.rd
      const newRd = (this.rd + drop) & mask
      const ringL = this.l
      const ringR = this.r
      for (let k = 0; k < xf; k++) {
        // Equal-amplitude raised-cosine (Hann) crossfade for click-free splice
        const a = 0.5 * (1 - Math.cos((Math.PI * k) / xf))
        const b = 1 - a
        const oi = (oldRd + k) & mask
        const ni = (newRd + k) & mask
        ringL[ni] = ringL[oi] * b + ringL[ni] * a
        ringR[ni] = ringR[oi] * b + ringR[ni] * a
      }
      this.rd = newRd
      this.avail -= drop
      return true
    }

    push(chunk: {l: Float32Array; r?: Float32Array}) {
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

      // Extreme burst safety cap (e.g., tab wake / large TCP stall): crossfade-skip excess
      // smoothly down to target with zero pitch shift and zero click.
      const hardCap = Math.max(this.target, this.minTarget) + this.hardCapOffset
      if (this.avail > hardCap) {
        if (this.crossfadeTrimTo(this.target)) {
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
            lv *= 0.92
            rv *= 0.92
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
      }

      // If excess audio accumulated from a prior burst or clock drift, trim invisibly
      // during a quiet/silent passage (zero pitch warp, zero audible splice).
      if (this.signalEnv < 0.003 && this.avail > this.target + this.softTrimOffset) {
        if (this.crossfadeTrimTo(this.target)) {
          this.quietTrims++
        }
      }

      // Bit-exact 1:1 sample playback (never warps pitch or tone).
      const ringL = this.l
      const ringR = this.r
      const mask = this.mask
      const fadeLen = this.fadeLen
      let rd = this.rd
      let avail = this.avail
      let env = this.signalEnv
      let lastL = this.lastL
      let lastR = this.lastR

      for (let i = 0; i < n; i++) {
        if (avail === 0) {
          // Underrun: decay smoothly to zero over remaining samples in this block and re-prime.
          this.rd = rd
          this.avail = 0
          this.priming = true
          this.wasActiveBeforeDry = env > 0.0015
          this.dryGapSamples = n - i
          this.cleanSamples = 0
          for (let j = i; j < n; j++) {
            lastL *= 0.92
            lastR *= 0.92
            outL[j] = lastL
            if (outR) outR[j] = lastR
          }
          this.lastL = Math.abs(lastL) > 1e-5 ? lastL : 0
          this.lastR = Math.abs(lastR) > 1e-5 ? lastR : 0
          this.signalEnv = env
          return true
        }

        let sl = ringL[rd]
        let sr = ringR[rd]
        rd = (rd + 1) & mask
        avail--

        const peak = Math.max(Math.abs(sl), Math.abs(sr))
        env = peak > env ? peak : env * 0.9985

        if (this.fadeInPos < fadeLen) {
          const g = 0.5 * (1 - Math.cos((Math.PI * this.fadeInPos) / fadeLen))
          sl *= g
          sr *= g
          this.fadeInPos++
        }

        outL[i] = sl
        if (outR) outR[i] = sr
        lastL = sl
        lastR = sr
      }

      this.rd = rd
      this.avail = avail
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
