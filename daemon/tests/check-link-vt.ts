// bun run tests/check-link-vt.ts /path/to/trace.json
import {terminal, compare, write} from './grid-compare.ts'

type Frame = {Input: string, Output: string, Replaceable: boolean}
const frames: Frame[] = await Bun.file(process.argv[2]!).json()
const source = terminal(80, 12), viewer = terminal(80, 12), lossy = terminal(80, 12)
let skipped = 0
try {
  for (const [index, frame] of frames.entries()) {
    const input = Buffer.from(frame.Input, 'base64'), output = Buffer.from(frame.Output, 'base64')
    // Discard every intermediate datagram. The sender settles the final
    // generation before the next ordered frame, even under total UDP loss.
    const skip = frame.Replaceable && frames[index + 1]?.Replaceable
    if (skip) skipped++
    await Promise.all([write(source, input), write(viewer, output), skip ? undefined : write(lossy, output)])
    for (const peer of skip ? [viewer] : [viewer, lossy]) {
      if (JSON.stringify(source.modes) !== JSON.stringify(peer.modes))
        throw Error(JSON.stringify({index, expected: source.modes, actual: peer.modes}))
    }
    const diff = compare(source, viewer) ?? (skip ? undefined : compare(source, lossy))
    if (diff) throw Error(JSON.stringify({index, diff, input: input.toString(), output: output.toString()}))
  }
  if (!skipped) throw Error('No superseded datagrams exercised')
  console.log('xterm matched', frames.length, 'frames and recovered after skipping', skipped, 'datagrams')
} finally {
  source.dispose()
  viewer.dispose()
  lossy.dispose()
}
