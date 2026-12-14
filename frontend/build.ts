import {renderToString} from 'react-dom/server'
import {createElement} from 'react'
import {App} from './src/App'

const result = await Bun.build({
  entrypoints: ['./src/main.tsx', './src/keyboard/standalone.ts'],
  target: 'browser',
  format: 'iife',
  minify: true,
  define: {'process.env.NODE_ENV': '"production"'},
})
if (!result.success) throw new AggregateError(result.logs, 'Web build failed')
await Promise.all(
  result.outputs.map(async (file) => {
    const name = file.path.endsWith('standalone.js') ? 'keyboard' : 'reflex-ui'
    await Bun.write('../web/' + name + '.js', file)
  }),
)
const html = await Bun.file('index.html').text()
await Bun.write(
  '../web/index.html',
  html.replace('<!--app-->', () => renderToString(createElement(App))),
)

// Keep classic entry points for the isolated worklet, injected desktop page,
// and the daemon VM tests. Type erasure preserves their script-level globals.
const {default: stripTypes} = await import('ts-blank-space')
await Promise.all(
  ['app', 'term', 'optimistic-echo', 'voxl-audio', 'voxl-overlay'].map(async (name) => {
    const sources = name === 'app' ? ['feed', 'app'] : [name]
    const bodies = await Promise.all(
      sources.map(async (source) => stripTypes(await Bun.file('runtime/' + source + '.ts').text())),
    )
    await Bun.write('../web/' + name + '.js', bodies.join('\n;\n'))
  }),
)
