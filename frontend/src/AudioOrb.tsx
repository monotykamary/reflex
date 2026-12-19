import {useEffect, useRef, type RefObject} from 'react'

let context: AudioContext | undefined
const sources = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>()

// Only connect a running context. Keep normal element playback if analysis
// is unavailable (for example, when the browser blocks Web Audio).
async function monitor(audio: HTMLAudioElement) {
  context ??= new AudioContext()
  if (context.state === 'suspended') await context.resume()
  if (audio.paused || context.state !== 'running') return
  let source = sources.get(audio)
  if (!source) {
    source = context.createMediaElementSource(audio)
    source.connect(context.destination)
    sources.set(audio, source)
  }
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  source.connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  return {
    level() {
      analyser.getFloatTimeDomainData(samples)
      let sum = 0
      for (const sample of samples) sum += sample * sample
      return Math.min(1, 3 * Math.sqrt(sum / samples.length))
    },
    stop() { source.disconnect(analyser) },
  }
}

function draw(ctx: CanvasRenderingContext2D, t: number, level: number) {
  ctx.clearRect(0, 0, 220, 220)
  const layers = Array.from({length: 8}, () => new Path2D())
  for (let row = 1; row < 40; row++) {
    const latitude = row * Math.PI / 40
    const y = Math.cos(latitude), ring = Math.sin(latitude)
    const count = Math.max(4, Math.floor(76 * ring))
    const ripple = Math.sin(y * 7 - t * 2.4)
    for (let col = 0; col < count; col++) {
      const angle = col * 2 * Math.PI / count + t * 0.32 + y * 0.6
      const x = ring * Math.cos(angle), z = ring * Math.sin(angle)
      const r = 88 + level * 9 + (3 + level * 9) * ripple * Math.sin(2 * angle + t)
      const light = Math.max(0, Math.min(1, 0.48 + z * 0.44 - x * 0.24 - y * 0.18))
      const px = 110 + r * (0.94 * x - 0.34 * y)
      const py = 110 + r * (0.34 * x + 0.94 * y)
      const radius = 0.425 + light * 1.125
      const path = layers[Math.floor(light * 7)]
      path.moveTo(px + radius, py)
      path.arc(px, py, radius, 0, 2 * Math.PI)
    }
  }
  layers.forEach((path, i) => {
    ctx.globalAlpha = 0.09 + i * 0.13
    ctx.fill(path)
  })
}

export function AudioOrb({player}: {player: RefObject<HTMLAudioElement | null>}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const audio = player.current
    const surface = canvas.current
    if (!surface || !audio) return
    // A long feed can contain many audio slides. Only allocate a drawing
    // surface for a visible slide, and release it when it leaves the viewport.
    let ctx: CanvasRenderingContext2D | null = null
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    let meter: Awaited<ReturnType<typeof monitor>>
    let frame = 0, generation = 0, last = 0, level = 0
    function animate(now: number) {
      if (!ctx) return
      if (now - last >= 32) {
        const target = meter?.level() ?? 0
        level += (target - level) * (target > level ? 0.8 : 0.32)
        draw(ctx, now / 1000, level)
        last = now
      }
      frame = requestAnimationFrame(animate)
    }
    const stop = () => {
      generation++
      cancelAnimationFrame(frame)
      meter?.stop()
      meter = undefined
    }
    const sync = () => {
      stop()
      if (!ctx || audio.paused || reduce.matches) return
      const current = generation
      void monitor(audio).then(next => {
        if (current === generation) meter = next
        else next?.stop()
      }).catch(() => {})
      frame = requestAnimationFrame(animate)
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) {
        stop()
        ctx = null
        surface.width = surface.height = 0
        return
      }
      surface.width = surface.height = 440
      ctx = surface.getContext('2d')
      if (!ctx) return
      ctx.setTransform(2, 0, 0, 2, 0, 0)
      draw(ctx, 0, 0)
      sync()
    })
    observer.observe(surface)
    audio.addEventListener('play', sync)
    audio.addEventListener('pause', stop)
    reduce.addEventListener('change', sync)
    return () => {
      stop()
      observer.disconnect()
      audio.removeEventListener('play', sync)
      audio.removeEventListener('pause', stop)
      reduce.removeEventListener('change', sync)
      sources.get(audio)?.disconnect()
      sources.delete(audio)
    }
  }, [player])
  return <canvas className="reel-orb" aria-hidden="true" width="0" height="0" ref={canvas} />
}
