import * as Hc from './hc.ts'
import * as Js from './js.ts'

// Both local files and machine.exec sources use the same HTTP range semantics.
export function mediaResponse(req: Request, mime: string, size: number,
  read: (start: number, endExclusive: number) => Blob | ReadableStream<Uint8Array>, etag?: string): Response {
  const headers = new Headers({
    'content-type': mime, 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff',
    'cache-control': /^(text\/|application\/json)/.test(mime) ? 'private, no-cache' : 'private, max-age=60',
  })
  if (etag) {
    headers.set('etag', etag)
    if (req.headers.has('if-match') && req.headers.get('if-match') !== etag) return new Response(null, {status: 412})
  }
  const range = req.headers.get('range')
  const match = range && (!req.headers.has('if-range') || req.headers.get('if-range') === etag)
    ? /^bytes=(\d*)-(\d*)$/i.exec(range.trim()) : null
  let start = 0, end = size
  if (match) {
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
    if (match[1] && match[2]) end = Math.min(size, Number(match[2]) + 1)
    if (start >= end) {
      headers.set('content-range', 'bytes */' + size)
      return new Response(null, {status: 416, headers})
    }
    headers.set('content-range', `bytes ${start}-${end - 1}/${size}`)
  }
  headers.set('content-length', String(end - start))
  return new Response(req.method === 'HEAD' || !size ? null : read(start, end), {status: match ? 206 : 200, headers})
}

const chunk = 512 * 1024
const maxBlocks = 64
type Entry = {until: number, data: Promise<Buffer>}

// A player probes the header, then often jumps straight to the end of an MP4.
// Share aligned reads between overlapping requests, without a full-file buffer.
export class MediaStreams {
  private blocks = new Map<string, Entry>()
  constructor(private call = Hc.call) {}

  async serve(req: Request, core: string, machine: string, path: string, mime: string) {
    const quoted = "'" + path.replace(/'/g, "'\\''") + "'"
    const stat = 'stat -c "%s:%i:%Y" "$f" 2>/dev/null || stat -f "%z:%i:%m" "$f"'
    const exec = async (command: string) => {
      const line = `f=${quoted}; test -f "$f" || exit 1; ${command}`
      const params = Js.obj([Js.kv('on', Js.str(machine)), Js.kv('line', Js.str(line)), Js.kv('timeout', '30')])
      const res = await this.call(core, 'machine.exec', params, 35_000)
      if (!res.ok || Js.asU32(Js.get(res.v, 'code'), 1) !== 0) throw Error('remote media unavailable')
      return Buffer.from(Js.textAt(res.v, 'stdout'), 'base64')
    }
    const version = await exec(stat).then(b => b.toString().trim()).catch(() => '')
    const size = Number(version.split(':')[0])
    if (!/^\d+:\d+:\d+$/.test(version) || !Number.isSafeInteger(size)) return new Response(null, {status: 502})
    const blockAt = (i: number) => {
      const key = JSON.stringify([machine, path, version, i])
      const hit = this.blocks.get(key)
      this.blocks.delete(key)
      if (hit && hit.until > Date.now()) {
        this.blocks.set(key, hit)
        return hit.data
      }
      const check = `test "$(${stat})" = "${version}" || exit 1`
      const data = exec(`${check}; dd if="$f" bs=${chunk} skip=${i} count=1 2>/dev/null || exit 1; ${check}`).then(bytes => {
        if (bytes.length !== Math.min(chunk, size - i * chunk)) throw Error('incomplete media block')
        return bytes
      })
      const entry = {data, until: Date.now() + 60_000}
      data.catch(() => { if (this.blocks.get(key) === entry) this.blocks.delete(key) })
      if (this.blocks.size >= maxBlocks) this.blocks.delete(this.blocks.keys().next().value!)
      this.blocks.set(key, entry)
      return data
    }
    return mediaResponse(req, mime, size, (offset, end) => {
      let cancelled = false
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (req.signal.aborted) return controller.close()
          const i = Math.floor(offset / chunk)
          const bytes = await blockAt(i)
          if (cancelled) return
          const part = bytes.subarray(offset % chunk, Math.min(chunk, end - i * chunk))
          controller.enqueue(part)
          offset += part.length
          if (offset === end) controller.close()
        },
        cancel() { cancelled = true },
      }, {highWaterMark: 0})
    }, '"' + version + '"')
  }
}
