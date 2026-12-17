import {expect, test} from 'bun:test'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {prepareFeedImages} from '../src/feed-images.ts'

test('remote image batch checks bytes, retries, and rejects partial or redirected delivery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feed copy '))
  try {
    const path = join(dir, 'a b.png')
    const bytes = Buffer.from([0, 255, 10, 1])
    writeFileSync(path, bytes)
    let calls = 0
    const execute = async (line: string, input: Buffer) => {
      calls++
      const res = Bun.spawnSync(['sh', '-c', line], {stdin: input, env: {...process.env, TMPDIR: dir}})
      return res.exitCode === 0 ? res.stdout.toString() : null
    }
    const same = () => true
    const paths = await prepareFeedImages([path], (line, input) =>
      execute(line, calls ? input : Buffer.alloc(input.length)), same)
    expect(calls).toBe(2)
    expect(readFileSync(paths![0]!)).toEqual(bytes)
    expect(await prepareFeedImages([path], execute, () => false)).toBeNull()
    expect(await prepareFeedImages([path, path + '.missing'], execute, same)).toBeNull()
    expect(await prepareFeedImages([path], async () => path, same)).toBeNull()
    expect(await prepareFeedImages([path], async () => {throw Error('offline')}, same)).toBeNull()
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})
