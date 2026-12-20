import {expect, test} from 'bun:test'
import {MediaStreams} from '../src/media-stream.ts'
import * as Js from '../src/js.ts'

const chunk = 512 * 1024
const size = 128 * chunk + 29
function fixture() {
  const reads: number[] = []
  let version = 1, short = false
  const streams = new MediaStreams(async (_, method, params) => {
    const command = JSON.parse(params).line
    const i = command.match(/skip=(\d+)/)?.[1]
    const data = i === undefined ? Buffer.from(`${size}:44:${version}\n`) :
      Buffer.alloc(Math.min(chunk, size - Number(i) * chunk) - (short ? 1 : 0), Number(i))
    if (i !== undefined) reads.push(Number(i))
    return Js.read(JSON.stringify({code: 0, stdout: data.toString('base64')}))
  })
  const get = (range = '', method = 'GET', headers = {}) => streams.serve(new Request('http://localhost/api/media',
    {method, headers: {...headers, ...(range ? {range} : {})}}), '', 'box', '/tmp/mix.mp4', 'video/mp4')
  return {get, reads, change: () => version++, truncate: (value: boolean) => short = value}
}

test('HEAD, invalid ranges and stale validators read no payload', async () => {
  const f = fixture()
  const head = await f.get('', 'HEAD')
  expect(head.headers.get('content-length')).toBe(String(size))
  expect(head.body).toBeNull()
  for (const range of ['bytes=-0', 'bytes=9-2', 'bytes=' + size + '-']) {
    const res = await f.get(range)
    expect(res.status).toBe(416)
    expect(res.headers.get('content-range')).toBe('bytes */' + size)
  }
  f.change()
  expect((await f.get('bytes=1-3', 'GET', {'if-match': head.headers.get('etag')})).status).toBe(412)
  expect(f.reads).toEqual([])
})

test('suffix seek over 40 MiB reads only the final block and overlaps reuse it', async () => {
  const f = fixture()
  const [tail, overlap] = await Promise.all([f.get('bytes=-10'), f.get('bytes=' + (size - 20) + '-')])
  expect(tail.status).toBe(206)
  expect(tail.headers.get('content-range')).toBe(`bytes ${size-10}-${size-1}/${size}`)
  const bytes = await Promise.all([tail.bytes(), overlap.bytes()])
  expect(bytes.map(b => b.length)).toEqual([10, 20])
  expect(f.reads).toEqual([128])
  const crossing = await f.get('bytes=524287-524288')
  expect(Array.from(await crossing.bytes())).toEqual([0, 1])
  expect(f.reads).toEqual([128, 0, 1])
})

test('full playback delivers the first block before EOF and stops pulling on cancel', async () => {
  const f = fixture()
  const res = await f.get()
  expect(res.status).toBe(200)
  const reader = res.body!.getReader()
  expect((await reader.read()).value?.length).toBe(chunk)
  await reader.cancel()
  expect(f.reads).toEqual([0])
})

test('short block fails the stream and a new request retries it', async () => {
  const f = fixture()
  f.truncate(true)
  await expect((await f.get('bytes=0-10')).bytes()).rejects.toThrow()
  f.truncate(false)
  expect((await (await f.get('bytes=0-10')).bytes()).length).toBe(11)
  expect(f.reads).toEqual([0, 0])
})
