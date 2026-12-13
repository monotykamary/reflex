// bun scripts/measure-stream.ts t1 t2 ...  (observer only, no PTY contents logged)
import {CoreStreamClient} from '../daemon/src/core-stream.ts'
import {createDeflate, constants} from 'node:zlib'

const panes = process.argv.slice(2)
if (!panes.length) throw Error('supply one or more hc addresses')
const hc = new CoreStreamClient('', process.env.HOME!)
try {
  await Promise.all(panes.map(async pane => {
    const info = Bun.spawnSync(['hc', 'get', pane, '--json'])
    if (!info.success) throw Error('hc get failed')
    const {cols, rows} = JSON.parse(info.stdout.toString())
    const stream = await hc.attach(pane, cols, rows, {observe: true, history: 0})
    const codec = createDeflate({level: 3})
    let bytes = 0, compressed = 0, chunks = 0, largest = 0, sync = 0, paint = 0
    let tail = ''
    codec.on('data', chunk => compressed += chunk.length)
    const start = performance.now()
    stream.start({
      onClose() {},
      onData(data) {
        if (performance.now() - start < 250) { paint += data.length; return }
        bytes += data.length
        chunks++
        largest = Math.max(largest, data.length)
        const text = tail + Buffer.from(data).toString('latin1')
        sync += text.split('\x1b[?2026l').length - 1
        tail = text.slice(-7)
        codec.write(data)
        codec.flush(constants.Z_SYNC_FLUSH)
      }
    })
    await Bun.sleep(250 + Number(process.env.MEASURE_MS || 2000))
    stream.close()
    await new Promise<void>(resolve => {codec.on('end', resolve); codec.end()})
    console.log({pane, paint, bytes, chunks, largest, sync, compressed: bytes ? compressed : 0})
  }))
} finally { hc.close() }
