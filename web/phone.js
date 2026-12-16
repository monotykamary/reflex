const $ = selector => document.querySelector(selector)
const status = $('#status')
const audio = $('#audio')
const input = $('input')
const tools = $('#tools')
const message = $('#message')
const invite = $('#invite')
const scan = $('#scan')
const changeMethod = $('#switch')
const mirrorPanel = window.webkit?.messageHandlers?.reflexMirror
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

// The Mac draws its own combined QR. The browser viewer stays mirror-only.
const nativeMethod = mirrorPanel && new URLSearchParams(location.search).get('method')
const browser = !!nativeMethod && new URLSearchParams(location.search).get('browser') === '1'
const fullscreen = $('#fullscreen')
fullscreen.hidden = !nativeMethod && !document.fullscreenEnabled
fullscreen.onclick = () => {
  const native = window.webkit?.messageHandlers?.reflexFullscreen
  if (native) native.postMessage('toggle')
  else if (document.fullscreenElement) document.exitFullscreen()
  else document.documentElement.requestFullscreen()
  canvas?.focus()
}
if (nativeMethod) {
  changeMethod.hidden = true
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
  if (reason && nativeMethod === 'qr' && document.documentElement.classList.contains('mirror-panel')) {
    mirrorPanel.postMessage('unavailable')
  }
  clearTimeout(timer)
  if (worker) {
    worker.onmessage = worker.onerror = null
    worker.terminate()
    worker = null
  }
  invite.removeAttribute('src')
  invite.hidden = true
  $('#expires').hidden = true
  $('#refresh').hidden = false
  closeAudio()
  canvas?.remove()
  control = false
  gesture = null
  $('#join').hidden = false
  $('main').classList.remove('streaming')
  tools.hidden = true
  clearTimeout(hideTimer)
  message.textContent = reason
  if (scan.hidden) input.focus()
}
function chooseMethod(qr) {
  end('')
  input.value = ''
  scan.hidden = !qr
  if (nativeMethod === 'qr' && document.documentElement.classList.contains('mirror-panel')) {
    document.documentElement.classList.add('native-qr')
  }
  if (document.documentElement.classList.contains('mirror-panel')) mirrorPanel.postMessage(qr ? 'qr' : 'pin')
  $('form').hidden = $('#instructions').hidden = qr
  changeMethod.textContent = qr ? 'Enter PIN instead' : 'Scan QR instead'
  if (qr) {
    $('#refresh').hidden = true
    $('#expires').textContent = 'Creating QR code…'
    $('#expires').hidden = false
    connect('qr')
  } else input.focus()
}
changeMethod.onclick = () => chooseMethod(scan.hidden)
$('#refresh').onclick = () => chooseMethod(true)
$('#stop').onclick = () => end('Disconnected')
window.addEventListener('pagehide', () => end('Disconnected'))
window.addEventListener('pageshow', e => { if (e.persisted) chooseMethod(true) })
$('form').onsubmit = event => {
  event.preventDefault()
  const code = input.value.replace(' ', '')
  input.value = ''
  connect(code)
}

function showStream() {
  clearTimeout(timer)
  invite.removeAttribute('src')
  invite.hidden = true
  $('#join').hidden = true
  $('main').classList.add('streaming')
  for (const b of tools.querySelectorAll('[data-key], #audio')) b.hidden = true
  tools.hidden = false
  revealTools()
  status.textContent = 'Connecting…'
  $('main').append(canvas)
  canvas.focus()
  timer = setTimeout(() => end('No video. Check pairing and retry.'), 15000)
}

function connect(code) {
  if (!window.VideoDecoder || !window.OffscreenCanvas || !window.isSecureContext) {
    return end('Use a current Chromium browser over HTTPS or localhost.')
  }
  canvas = document.createElement('canvas')
  canvas.tabIndex = 0
  installPointer(canvas)
  if (code === 'qr') timer = setTimeout(() => end('QR code expired.'), 120000)
  else showStream()
  const surface = canvas.transferControlToOffscreen()
  const url = new URL('/ws/phone/viewer', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  worker = new Worker('/phone-worker.js')
  worker.onerror = () => end('Video worker failed')
  worker.onmessage = ({data:m}) => {
    if (browser && m.t === 'handoff' && /^reflex-view:[0-9a-f]{32}$/.test(m.ticket)) {
      end('')
      mirrorPanel.postMessage(m.ticket)
      return
    }
    if (m.t === 'status' && m.s === 'closed') return end(canvas.isConnected
      ? 'Session closed. Check the code or start sharing again.' : 'QR code expired or disconnected.')
    if (m.t === 'qr' && !canvas.isConnected && m.image?.startsWith('data:image/gif;base64,')) {
      if (nativeMethod === 'qr' && document.documentElement.classList.contains('mirror-panel')) {
        mirrorPanel.postMessage(m.ticket)
        return
      }
      invite.src = m.image
      invite.hidden = false
      $('#expires').textContent = 'Single use · Expires in 2 minutes'
    }
    if (m.t === 'hello') {
      if (!canvas.isConnected) showStream()
      if (document.documentElement.classList.contains('mirror-panel')) {
        changeMethod.hidden = false
        document.documentElement.classList.remove('mirror-panel', 'native-qr')
        mirrorPanel.postMessage('connected')
      }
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
  worker.postMessage({t:'init', canvas:surface, url:url.href, code, browser, presentToMain:false}, [surface])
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

const handoff = location.hash.slice(1)
if (!nativeMethod && /^reflex-view:[0-9a-f]{32}$/.test(handoff)) {
  history.replaceState(null, '', location.pathname + location.search)
  connect(handoff)
} else chooseMethod(nativeMethod !== 'pin')
