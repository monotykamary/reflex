// Isolate snapshot and delta encoding time from PTY parsing and network delay.
import {ScreenStream} from '../src/screen-stream.ts'

const enc = new TextEncoder()
for (const [cols, rows] of [[132, 48], [240, 70]] as const) {
  for (const dense of [false, true]) {
    let count = 0, bytes = 0
    const stream = new ScreenStream(cols, rows, data => {
      bytes += data.length
      return ++count
    }, () => {throw Error('unexpected raw')}, () => {throw Error('unexpected fallback')})
    stream.visibility('hidden')
    const samples: number[] = []
    const line = 'abcdef012345'.repeat(Math.ceil(cols/12)).slice(0,cols)
    const background = Array.from({length:rows}, (_, i) =>
      '\x1b['+(i+1)+';1H\x1b[1;38;2;70;'+(80+i)+';90;48;5;17m'+line+'\x1b[m').join('')
    try {
      for (let i=0;i<220;i++) {
        const data = enc.encode((i===0 ? '\x1b[?1049h' : '') + (i===0 || dense ? background : '') +
          '\x1b[1;24H\x1b[32m'+String(i).padStart(4,'0')+'\x1b[m')
        await new Promise<void>(done => stream.write(data,done))
        const before = performance.now()
        stream['paint']()
        const ms = performance.now()-before
        if (i>=20) samples.push(ms)
        stream.ack(count)
      }
      samples.sort((a,b)=>a-b)
      if (count !== 220) throw Error('missing frame')
      console.log(JSON.stringify({cols,rows,dense,count,bytes,p50:samples[100],p95:samples[190]}))
    } finally {stream.dispose()}
  }
}
