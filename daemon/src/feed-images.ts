import {createHash, randomBytes} from 'node:crypto'
import {readFile, stat} from 'node:fs/promises'
import {extname} from 'node:path'
import {bool, fun, nat} from 'gdp-wired'

export const imageBatch = fun('feed image delivery')
  .inputs({requested: nat, verified: nat, sameTarget: bool})
  .returns(({requested, verified, sameTarget}) => ({send: sameTarget.and(requested.eq(verified))}))
const decide = imageBatch.compiled()

type Execute = (line: string, input: Buffer) => Promise<string | null>

// Print the path only after reading back the file. macOS ships shasum, Linux
// normally ships sha256sum. A missing checksum tool fails the transfer.
async function copy(path: string, execute: Execute): Promise<string | null> {
  const info = await stat(path)
  if (!info.isFile() || !info.size || info.size > 12 * 1024 * 1024) return null
  const input = await readFile(path)
  if (input.length !== info.size) return null
  const hash = createHash('sha256').update(input).digest('hex')
  const ext = extname(path).replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'png'
  for (let attempt = 0; attempt < 2; attempt++) {
    const name = `image-${randomBytes(12).toString('hex')}.${ext}`
    const line = `sh -c '
      umask 077
      d="\${TMPDIR:-$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)}"
      d="\${d:-/tmp/}"
      d="\${d%/}/Reflex"
      mkdir -p "$d" || exit 1
      f="$d/${name}"
      cat > "$f" || exit 1
      sum=$(sha256sum < "$f" 2>/dev/null || shasum -a 256 < "$f") || exit 1
      if [ "\${sum%% *}" != "${hash}" ]; then rm -f "$f"; exit 1; fi
      printf "%s" "$f"
    '`
    const result = await execute(line, input).catch(() => null)
    if (result?.startsWith('/') && result.endsWith('/' + name) && !/[\r\n\0]/.test(result)) return result
  }
  return null
}

export async function prepareFeedImages(paths: string[], execute: Execute, sameTarget: () => boolean) {
  const images: string[] = []
  for (const path of paths) {
    const verified = await copy(path, execute).catch(() => null)
    if (!verified) break
    images.push(verified)
  }
  return decide({requested: paths.length, verified: images.length, sameTarget: sameTarget()}).send ? images : null
}
