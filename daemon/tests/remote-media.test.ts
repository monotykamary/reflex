import {expect, test} from 'bun:test'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as Js from '../src/js.ts'
import {remoteMedia} from '../src/remote-media.ts'

const reply = (data: Buffer) => Js.read(JSON.stringify({code: 0, stdout: data.toString('base64')}))

test('remote audio crosses the base64 frame limit intact, including a short final block', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'audio-'))
  try {
    const file = join(dir, "Tom's mix.wav")
    const original = Buffer.alloc(12960078)
    for (let i = 0; i < original.length; i++) original[i] = i % 251
    writeFileSync(file, original)
    let count = 0
    const data = await remoteMedia('', 'workbench', file, async (_, method, params) => {
      expect(method).toBe('machine.exec')
      const result = Bun.spawnSync(['sh', '-c', JSON.parse(params).line])
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString('base64').length).toBeLessThan(8388608)
      count++
      return reply(result.stdout)
    })
    expect(count).toBe(7)
    expect(data?.equals(original)).toBe(true)
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('reject incomplete, oversized and replaced media instead of caching a partial file', async () => {
  for (const header of ['3:1:1', '41943041:1:1', 'bad']) {
    expect(await remoteMedia('', 'mini', '/x', async () => reply(Buffer.from(header + '\na')))).toBeNull()
  }
  let calls = 0
  expect(await remoteMedia('', 'mini', '/x', async () => {
    const header = Buffer.from(`2097153:${++calls}:1\n`)
    return reply(Buffer.concat([header, Buffer.alloc(calls === 1 ? 2097152 : 1)]))
  })).toBeNull()
  expect(calls).toBe(2)
})
