const $ = selector => document.querySelector(selector)
const status = $('#status')
const audio = $('#audio')
let worker, canvas, context, timer, gesture
let control = false
let mode = ''
function send(d) {
  if (control) worker?.postMessage({t:'send', d})
}
function end(reason) {
  clearTimeout(timer)
  worker?.terminate()
  worker = null
  context?.close()
  context = null
  canvas?.remove()
  control = false
  gesture = null
  $('#join').hidden = false
  $('footer').hidden = $('#stop').hidden = true
  status.textContent = reason
  $('input').focus()
}
$('#stop').onclick = () => end('Disconnected')
window.addEventListener('pagehide', () => end('Disconnected'))
$('form').onsubmit = event => {
  event.preventDefault()
  if (!window.VideoDecoder || !window.OffscreenCanvas || !window.isSecureContext) {
    status.textContent = 'Use a current Chromium browser over HTTPS or localhost.'
    return
  }
  const code = $('input').value
  $('input').value = ''
  $('#join').hidden = true
  $('#stop').hidden = false
  status.textContent = 'Connecting…'
  canvas = document.createElement('canvas')
  canvas.tabIndex = 0
  $('main').append(canvas)
  canvas.focus()
  installPointer(canvas)
  const surface = canvas.transferControlToOffscreen()
  const url = new URL('/ws/phone/viewer', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  worker = new Worker('/phone-worker.js')
  timer = setTimeout(() => end('No video. Check pairing and retry.'), 15000)
  worker.onerror = () => end('Video worker failed')
  worker.onmessage = ({data:m}) => {
    if (m.t === 'status' && m.s === 'closed') return end('Session closed. Check the code or start sharing again.')
    if (m.t === 'hello') {
      control = m.readOnly === false
      mode = control ? 'Control enabled' : 'View only'
      status.textContent = mode
      $('footer').hidden = !control && !m.audio
      for (const b of document.querySelectorAll('[data-key]')) b.hidden = !control
      audio.hidden = !m.audio || !!context
    }
    if (m.t === 'audioError') audioFailure()
    if (m.t === 'stats' && m.fps > 0) {
      clearTimeout(timer)
      status.textContent = mode + ' · ' + Math.round(m.fps) + ' fps'
    }
  }
  worker.postMessage({t:'init', canvas:surface, url:url.href, code, presentToMain:false}, [surface])
}
function audioFailure() {
  audio.hidden = false
  audio.textContent = 'Audio unavailable'
  audio.disabled = true
}
audio.onclick = async () => {
  if (!window.AudioDecoder) return audioFailure()
  try {
    const ctx = context = new AudioContext({sampleRate:48000})
    await ctx.resume()
    await ctx.audioWorklet.addModule('/voxl-audio.js')
    if (ctx !== context) return
    const node = new AudioWorkletNode(ctx, 'pcm-player', {outputChannelCount:[2]})
    const {port1, port2} = new MessageChannel()
    node.port.postMessage({port:port1}, [port1])
    node.connect(ctx.destination)
    worker.postMessage({t:'audioPort', port:port2}, [port2])
    audio.hidden = true
  } catch { audioFailure() }
}
for (const button of document.querySelectorAll('[data-key]')) {
  button.onclick = () => { send(button.dataset.key); canvas.focus() }
}
const clamp = n => Math.max(0, Math.min(1,n))
function installPointer(el) {
  function point(e) {
    const r = el.getBoundingClientRect()
    return [clamp((e.clientX-r.left)/r.width), clamp((e.clientY-r.top)/r.height)]
  }
  el.onpointerdown = e => {
    if (!control || !e.isPrimary || e.button !== 0) return
    el.setPointerCapture(e.pointerId)
    gesture = {start:point(e), at:e.timeStamp}
  }
  el.onpointercancel = () => { gesture = null }
  el.onpointerup = e => {
    if (!gesture || !e.isPrimary) return
    send(['g', ...gesture.start, ...point(e), Math.round(Math.min(2000,Math.max(45,e.timeStamp-gesture.at)))].join(','))
    gesture = null
  }
  let last = -Infinity
  el.onwheel = e => {
    e.preventDefault()
    if (e.timeStamp-last < 150 || !e.deltaY) return
    last = e.timeStamp
    const [x,y] = point(e)
    const d = Math.sign(e.deltaY)*0.13
    send(['g', x, clamp(y+d), x, clamp(y-d), 120].join(','))
  }
  el.oncontextmenu = e => { e.preventDefault(); send('back') }
  el.onkeydown = e => {
    if (!control || e.metaKey || e.ctrlKey || e.altKey) return
    const command = {Backspace:'delete',Escape:'back',Enter:'text,\n'}[e.key] || (e.key.length === 1 && 'text,'+e.key)
    if (command) { e.preventDefault(); send(command) }
  }
  el.onpaste = e => {
    e.preventDefault()
    send('text,'+e.clipboardData.getData('text/plain').slice(0,4000))
  }
}
