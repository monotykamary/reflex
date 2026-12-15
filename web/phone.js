const $ = selector => document.querySelector(selector)
const status = $('#status')
const audio = $('#audio')
const input = $('input')
const tools = $('#tools')
const message = $('#message')
try {
  const theme = localStorage.getItem('reflex.appearance')
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
} catch { /* Follow the system when storage is unavailable. */ }

// Keep one field for paste, autofill and keyboard navigation. The space is display-only.
input.oninput = () => {
  const digits = input.value.replace(/\D/g, '').slice(0, 8)
  const before = input.value.slice(0, input.selectionStart).replace(/\D/g, '').length
  input.value = digits.replace(/^(\d{4})(\d+)/, '$1 $2')
  const caret = before + (before > 4 ? 1 : 0)
  input.setSelectionRange(caret, caret)
  message.textContent = ''
}
input.onkeydown = event => {
  if (input.selectionStart !== input.selectionEnd || input.value[4] !== ' ') return
  if (event.key === 'Backspace' && input.selectionStart === 5) input.setSelectionRange(4, 4)
  if (event.key === 'Delete' && input.selectionStart === 4) input.setSelectionRange(5, 5)
}

let hideTimer
function revealTools() {
  tools.classList.remove('idle')
  clearTimeout(hideTimer)
  hideTimer = setTimeout(() => tools.classList.add('idle'), 2500)
}
document.addEventListener('pointermove', event => {
  if (!tools.hidden && event.clientY < 56) revealTools()
})

let worker, canvas, context, volume, timer, gesture
let control = false
let mode = ''
function send(d) {
  if (control) worker?.postMessage({t:'send', d})
}
function end(reason) {
  clearTimeout(timer)
  worker?.terminate()
  worker = null
  closeAudio()
  canvas?.remove()
  control = false
  gesture = null
  $('#join').hidden = false
  $('main').classList.remove('streaming')
  tools.hidden = true
  clearTimeout(hideTimer)
  message.textContent = reason
  $('input').focus()
}
$('#stop').onclick = () => end('Disconnected')
window.addEventListener('pagehide', () => end('Disconnected'))
$('form').onsubmit = event => {
  event.preventDefault()
  if (!window.VideoDecoder || !window.OffscreenCanvas || !window.isSecureContext) {
    message.textContent = 'Use a current Chromium browser over HTTPS or localhost.'
    return
  }
  const code = input.value.replace(' ', '')
  $('input').value = ''
  $('#join').hidden = true
  $('main').classList.add('streaming')
  for (const b of tools.querySelectorAll('[data-key], #audio')) b.hidden = true
  tools.hidden = false
  revealTools()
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
      revealTools()
      for (const b of document.querySelectorAll('[data-key]')) b.hidden = !control
      audio.hidden = !m.audio
    }
    if (m.t === 'audioError') audioFailure()
    if (m.t === 'stats' && m.fps > 0) {
      clearTimeout(timer)
      status.textContent = mode + ' · ' + Math.round(m.fps) + ' fps'
    }
  }
  worker.postMessage({t:'init', canvas:surface, url:url.href, code, presentToMain:false}, [surface])
}
function showAudio(on) {
  audio.setAttribute('aria-pressed', String(on))
  audio.title = on ? 'Mute phone audio' : 'Unmute phone audio'
}
function closeAudio() {
  context?.close()
  context = volume = null
  audio.disabled = false
  showAudio(false)
}
function audioFailure() {
  worker?.postMessage({t:'send', d:'au,0'})
  closeAudio()
  audio.title = 'Audio unavailable'
  audio.disabled = true
}
audio.onclick = async () => {
  if (!window.AudioDecoder) return audioFailure()
  const source = worker
  audio.disabled = true
  revealTools()
  canvas.focus()
  try {
    if (volume) {
      // Also mute locally for older companions that ignore au,0. Keep the
      // worklet draining live frames so unmuting never replays buffered audio.
      const on = volume.gain.value === 0
      if (on) await context.resume()
      if (worker !== source || !volume) return
      volume.gain.value = on ? 1 : 0
      source.postMessage({t:'send', d:on ? 'au,1' : 'au,0'})
      showAudio(on)
      return
    }
    const ctx = context = new AudioContext({sampleRate:48000})
    await ctx.resume()
    await ctx.audioWorklet.addModule('/voxl-audio.js')
    if (ctx !== context) return
    const node = new AudioWorkletNode(ctx, 'pcm-player', {outputChannelCount:[2]})
    const {port1, port2} = new MessageChannel()
    node.port.postMessage({port:port1}, [port1])
    volume = ctx.createGain()
    node.connect(volume).connect(ctx.destination)
    source.postMessage({t:'audioPort', port:port2}, [port2])
    showAudio(true)
  } catch {
    if (source === worker) audioFailure()
  } finally {
    if (source === worker && volume) audio.disabled = false
  }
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
