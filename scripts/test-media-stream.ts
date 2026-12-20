// macOS fixture. Real HTTP and AVFoundation, with a local stand-in for the peer.
import {MediaStreams} from '../daemon/src/media-stream.ts'
import * as Js from '../daemon/src/js.ts'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync, rmSync, truncateSync, openSync, closeSync, writeSync} from 'node:fs'
import assert from 'node:assert/strict'

const temp = mkdtempSync(join(tmpdir(), 'reflex-stream-'))
try {
  const bin = join(temp, 'check')
  assert.equal((await Bun.spawn(['swiftc', '-parse-as-library', 'app/Sources/Reflex/MediaStream.swift',
    'scripts/test-media-stream.swift', '-o', bin], {stderr: 'inherit'}).exited), 0)
  const wav = join(temp, 'long.wav')
  const length = 48 * 1024 * 1024
  const header = Buffer.alloc(44)
  header.write('RIFF')
  header.writeUInt32LE(length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(2, 22)
  header.writeUInt32LE(48000, 24)
  header.writeUInt32LE(192000, 28)
  header.writeUInt16LE(4, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(length, 40)
  await Bun.write(wav, header)
  truncateSync(wav, length + 44)
  const tone = Buffer.alloc(192000 * 4)
  for (let i = 0; i < tone.length; i += 2) tone.writeInt16LE(Math.round(4000 * Math.sin(i / 64)), i)
  const fd = openSync(wav, 'r+')
  writeSync(fd, tone, 0, tone.length, 44 + Math.floor(length * 0.85 / 4) * 4)
  closeSync(fd)
  const streams = new MediaStreams(async (_, method, params) => {
    assert.equal(method, 'machine.exec')
    const p = Bun.spawnSync(['sh', '-c', JSON.parse(params).line])
    return Js.read(JSON.stringify({code: p.exitCode, stdout: p.stdout.toString('base64')}))
  })
  const ranges: string[] = []
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, idleTimeout: 120, fetch(req) {
    if (req.headers.get('authorization') !== 'Bearer fixture') return new Response(null, {status: 401})
    const video = new URL(req.url).pathname === '/mp4'
    if (req.method !== 'HEAD') ranges.push(req.headers.get('range') || '')
    return streams.serve(req, '', 'fixture', video ? 'site/assets/doomscroll.mp4' : wav, video ? 'video/mp4' : 'audio/wav')
  }})
  try {
    const proc = Bun.spawn([bin, server.url.href, 'wav', 'mp4'], {stdout: 'inherit', stderr: 'inherit'})
    assert.equal(await proc.exited, 0)
    assert(ranges.length > 1)
    assert(ranges.every(range => {
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      return match && Number(match[2]) - Number(match[1]) < 512 * 1024
    }))
    console.log('PASS bounded authenticated requests', ranges.length)
  } finally { server.stop(true) }
} finally { rmSync(temp, {recursive: true, force: true}) }
