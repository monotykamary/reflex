// Generate alpha masks from the web app's inline SVGs. Commit the output so
// producing a device build doesn't require librsvg on the build host.
import {readFileSync, copyFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const source = (name) => readFileSync(new URL('../../frontend/src/' + name + '.tsx', import.meta.url), 'utf8')
const path = (name) => fileURLToPath(new URL('../src/icons/' + name + '.png', import.meta.url))
const navigation = source('Navigation')
const app = source('App')
function render(name, markup, anchor) {
  const start = markup.indexOf(anchor)
  const svg = markup.slice(start).match(/<svg\b[\s\S]*?<\/svg>/)?.[0]
  if (start < 0 || !svg) throw new Error('Missing web icon for ' + name)
  const input = svg
    .replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
    .replaceAll('currentColor', '#000')
    .replaceAll('strokeWidth=', 'stroke-width=')
    .replaceAll('strokeLinecap=', 'stroke-linecap=')
    .replaceAll('strokeLinejoin=', 'stroke-linejoin=')
  execFileSync('rsvg-convert', ['-w', '84', '-h', '84', '-o', path(name)], {input})
}
for (const tab of ['agents', 'feed', 'desktops', 'profiles', 'settings'])
  render(tab, navigation, 'data-tab="' + tab + '"')
render('attach', app, 'id="askAttach"')
render('send', app, 'id="askSend"')
copyFileSync(new URL('../../web/icon-192.png', import.meta.url), path('reflex'))
