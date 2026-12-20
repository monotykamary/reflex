import * as Hc from './hc.ts'
import * as Js from './js.ts'

// machine.exec returns base64 in an 8 MiB JSON frame. Keep transfers
// sequential so other requests can use the same machine between blocks.
const block = 2 * 1024 * 1024
const limit = 40 * 1024 * 1024

export async function remoteMedia(core: string, machine: string, path: string, call = Hc.call): Promise<Buffer | null> {
  const quoted = "'" + path.replace(/'/g, "'\\''") + "'"
  const deadline = Date.now() + 110_000
  let result: Buffer | undefined
  let version = ''
  for (let offset = 0; offset < limit; offset += block) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return null
    const line = [
      `f=${quoted}`,
      'test -f "$f" || exit 1',
      'v=$(stat -c "%s:%i:%Y" "$f" 2>/dev/null || stat -f "%z:%i:%m" "$f") || exit 1',
      `test "\${v%%:*}" -le ${limit} || exit 1`,
      'echo "$v"',
      `dd if="$f" bs=${block} skip=${offset / block} count=1 2>/dev/null`,
    ].join('; ')
    const params = Js.obj([Js.kv('on', Js.str(machine)), Js.kv('line', Js.str(line)), Js.kv('timeout', '30')])
    const res = await call(core, 'machine.exec', params, Math.min(remaining, 35_000))
    if (!res.ok || Js.asU32(Js.get(res.v, 'code'), 1) !== 0) return null
    const data = Buffer.from(Js.textAt(res.v, 'stdout'), 'base64')
    const nl = data.indexOf(10)
    if (nl < 1 || nl > 80) return null
    const header = data.toString('utf8', 0, nl)
    if (!result) {
      if (!/^\d+:\d+:\d+$/.test(header)) return null
      const size = Number(header.split(':')[0])
      if (!size || size > limit) return null
      version = header
      result = Buffer.alloc(size)
    }
    if (version !== header || data.length - nl - 1 !== Math.min(block, result.length - offset)) return null
    data.copy(result, offset, nl + 1)
    if (offset + block >= result.length) return result
  }
  return null
}
