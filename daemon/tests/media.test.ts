import {expect, test} from 'bun:test'
import {MicPlayout, opusDecoder} from '../src/mic.ts'
import {LinuxCamera, LINUX_CAMERA} from '../src/linux-camera.ts'

function pcm(value: number) {
  const bytes = new Uint8Array(1921)
  bytes[0] = 0x13
  bytes.set(new Uint8Array(new Int16Array(960).fill(value).buffer), 1)
  return bytes
}

test('mic owns frames, primes, fades on stalls, re-buffers and forgets audio on stop', () => {
  const out: Uint8Array[] = []
  const mic = new MicPlayout(p => out.push(p), false)
  expect(mic.push(new Uint8Array([0x11, 1]))).toBe(false)
  const packet = pcm(1234)
  for (let i = 0; i < 2; i++) mic.push(packet, i * 20)
  mic.tick()
  expect(out.length).toBe(0)
  mic.push(packet, 40)
  packet.fill(0)
  for (let i = 0; i < 6; i++) mic.tick()
  expect(out.length).toBe(5)
  expect(out[0]).toEqual(pcm(1234))
  const fade = new Int16Array(out[3]!.slice(1).buffer)
  expect(fade[0]).toBe(1234)
  expect(fade[250]).toBe(0)
  expect(mic.stats()).toMatchObject({targetMs: 80, underruns: 1, bufferedMs: 0})
  mic.stop()
  for (let i = 0; i < 6; i++) mic.push(pcm(300))
  mic.tick()
  expect(out.length).toBe(5)
})

test('mic bounds bursts, rejects malformed input and relaxes after clean delivery', () => {
  const out: Uint8Array[] = []
  const mic = new MicPlayout(p => out.push(p), false)
  mic.push(new Uint8Array([0x12]))
  mic.push(new Uint8Array([0x13, 2]))
  for (let i = 0; i < 30; i++) mic.push(pcm(i), 0)
  expect(mic.stats()).toMatchObject({bufferedMs: 160, dropped: 24, targetMs: 100})
  mic.tick()
  expect(out[0]![1]).toBe(22)
  for (let i = 1; i <= 1000; i++) {
    mic.push(pcm(1), i * 20)
    mic.tick()
  }
  expect(mic.stats().targetMs).toBe(60)
  expect(out.every(p => p.length === 1921)).toBe(true)
})

test('jitter and sustained high then low occupancy preserve voice samples and phase at 1x', () => {
  const expected: Uint8Array[] = []
  const actual: Uint8Array[] = []
  const mic = new MicPlayout(p => actual.push(p), false)
  const push = (arrival: number) => {
    const samples = new Int16Array(960)
    for (let i = 0; i < samples.length; i++) {
      const t = (expected.length * 960 + i) / 48000
      samples[i] = Math.round(12000 * Math.sin(2 * Math.PI * 173 * t) + 4000 * Math.sin(2 * Math.PI * 521 * t))
    }
    const frame = pcm(0)
    frame.set(new Uint8Array(samples.buffer), 1)
    expected.push(frame)
    mic.push(frame, arrival)
  }
  for (let i = 0; i < 7; i++) push(0)
  for (let i = 1; i <= 600; i++) {
    mic.tick()
    if (i <= 300 || i > 306) push(i * 20 + (i % 2 ? 9 : -9))
  }
  mic.tick()
  expect(mic.stats()).toMatchObject({underruns: 0, dropped: 0, trimmedSilence: 0})
  expect(actual.length).toBe(expected.length)
  expect(Buffer.concat(actual).equals(Buffer.concat(expected))).toBe(true)
})

test('catch-up only trims complete silent frames and leaves the next onset intact', () => {
  const out: Uint8Array[] = []
  const mic = new MicPlayout(p => out.push(p), false)
  for (let i = 0; i < 6; i++) mic.push(pcm(i < 4 ? 0 : 1), i * 20)
  for (let i = 0; i < 4; i++) mic.tick()
  expect(mic.stats().trimmedSilence).toBe(2)
  expect(out).toEqual([pcm(0), pcm(0), pcm(1), pcm(1)])
})

test('Opus silence and two concealment frames use the PCM wire format when libopus is present', () => {
  const out: Uint8Array[] = []
  const mic = new MicPlayout(p => out.push(p), false)
  const opus = new Uint8Array([0x12, 0xf8, 0xff, 0xfe])
  for (let i = 0; i < 3; i++) mic.push(opus, i * 20)
  for (let i = 0; i < 5; i++) mic.tick()
  if (process.env.REFLEX_TEST_OPUS) expect(opusDecoder()).not.toBeNull()
  if (mic.stats().opusPLC) {
    expect(mic.stats()).toMatchObject({concealed: 2, dropped: 0})
    for (const frame of out) expect(frame).toEqual(pcm(0))
  } else expect(out[0]).toEqual(opus)
})

test('Linux camera launcher accepts only fixed formats', async () => {
  const proc = Bun.spawn(['/bin/sh', '-c', LINUX_CAMERA, 'camera', 'bad'], {stdin: 'ignore'})
  expect(await proc.exited).toBe(process.platform === 'linux' ? 41 : 40)
})

test('camera strips wire header, waits for a keyframe and restarts on codec change', async () => {
  const events: string[] = []
  const camera = new LinuxCamera(format => {
    events.push(format)
    return ['/bin/sh', '-c', 'read -r line; [ "$line" = frame ] && echo frame=1; cat >/dev/null']
  }, ready => events.push(ready ? 'ready' : 'error'))
  const send = (kind: number) => camera.onMessage(new Uint8Array([kind, 0, 0, 0, 0, ...Buffer.from('frame\n')]))
  try {
    for (const [codec, kind] of [['h264', 1], ['jpeg', 3]] as const) {
      camera.onMessage(JSON.stringify({type: 'start', codec}))
      send(2)
      send(kind === 1 ? 3 : 1)
      send(kind)
      for (let i = 0; i < 100 && events.at(-1) !== 'ready'; i++) await Bun.sleep(10)
      expect(events.at(-1)).toBe('ready')
    }
    expect(events).toEqual(['h264', 'ready', 'mjpeg', 'ready'])
  } finally {
    camera.stop()
  }
})

test('camera surfaces a missing Linux backend without reporting live', async () => {
  const result = Promise.withResolvers<string>()
  const camera = new LinuxCamera(() => ['/bin/sh', '-c', 'exit 44'], (_, error) => result.resolve(error ?? 'live'))
  camera.onMessage('{"type":"start","codec":"jpeg"}')
  try {
    expect(await result.promise).toContain('v4l2loopback')
  } finally {
    camera.stop()
  }
})

// Run in a disposable PipeWire session with WirePlumber and no loopback
// device. Verify real decoded pixels reach another process for both codecs.
for (const codec of ['jpeg', 'h264'] as const) {
  test.skipIf(!process.env.REFLEX_TEST_PIPEWIRE)(`Linux camera delivers ${codec} to a PipeWire reader`, async () => {
    const format = codec === 'jpeg' ? 'mjpeg' : 'h264'
    const frame = Bun.spawnSync(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240',
      '-frames:v', '1', '-f', format, 'pipe:1'])
    expect(frame.exitCode).toBe(0)
    const packet = Buffer.concat([Buffer.from([codec === 'jpeg' ? 3 : 1, 0, 0, 0, 0]), frame.stdout])
    const ready = Promise.withResolvers<void>()
    const camera = new LinuxCamera(f => ['/bin/sh', '-c', LINUX_CAMERA, 'reflex-camera', f], (ok, error) => {
      if (ok) ready.resolve()
      else ready.reject(new Error(error))
    })
    camera.onMessage(JSON.stringify({type: 'start', codec}))
    const timer = setInterval(() => camera.onMessage(packet), 40)
    try {
      await ready.promise
      const reader = Bun.spawn(['timeout', '6', 'gst-launch-1.0', '-q', 'pipewiresrc', 'target-object=reflex_camera', 'stream-properties=props,media.type=Video,media.category=Capture,media.role=Camera',
        'num-buffers=3', '!', 'video/x-raw,format=I420,width=1280,height=720', '!', 'fdsink', 'fd=1'], {stdout: 'pipe', stderr: 'inherit'})
      const pixels = await new Response(reader.stdout).arrayBuffer()
      expect(await reader.exited).toBe(0)
      expect(pixels.byteLength).toBe(3 * 1280 * 720 * 3 / 2)
    } finally {
      clearInterval(timer)
      camera.stop()
    }
  }, 25000)
}
