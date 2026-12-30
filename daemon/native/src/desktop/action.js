// Run with osascript -l JavaScript on the Mac that owns the desktop.
// Executes only allowlisted macOS system and media control actions.
ObjC.import('AppKit')
ObjC.import('ApplicationServices')
ObjC.import('CoreGraphics')
ObjC.import('Foundation')

const ACCESSIBILITY_ERROR = 'Accessibility permission required on Mac'
const HID_TAP = 0
const FLAG_COMMAND = 0x100000
const FLAG_CONTROL = 0x40000
const FLAG_OPTION = 0x80000

const NX_KEYTYPE_BRIGHTNESS_UP = 2
const NX_KEYTYPE_BRIGHTNESS_DOWN = 3
const NX_KEYTYPE_PLAY = 16
const NX_KEYTYPE_NEXT = 17
const NX_KEYTYPE_PREVIOUS = 18

function toBase64(bytes) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0
    const n = (a << 16) | (b << 8) | c
    out += chars[(n >> 18) & 63]
    out += chars[(n >> 12) & 63]
    out += i + 1 < bytes.length ? chars[(n >> 6) & 63] : '='
    out += i + 2 < bytes.length ? chars[n & 63] : '='
  }
  return out
}

function isAccessibilityTrusted() {
  try {
    return Boolean($.AXIsProcessTrusted())
  } catch {
    return false
  }
}

function auxEventData(keyCode, down) {
  const buf = new Uint8Array(128)
  // NXEventData.compound.subType (offset 2, SInt16) = NX_SUBTYPE_AUX_CONTROL_BUTTONS (8)
  buf[2] = 8
  // NXEventData.compound.misc.L[0] (offset 4, SInt32) = (keyCode << 16) | (down ? 0xa00 : 0xb00)
  buf[5] = down ? 0x0a : 0x0b
  buf[6] = keyCode & 0xff
  buf[7] = (keyCode >> 8) & 0xff
  // NXEventData.compound.misc.L[1] (offset 8, SInt32) = -1
  buf[8] = 0xff
  buf[9] = 0xff
  buf[10] = 0xff
  buf[11] = 0xff
  return $.NSData.alloc.initWithBase64EncodedStringOptions($(toBase64(buf)), 0)
}

function postAuxKey(keyCode) {
  if (!isAccessibilityTrusted()) {
    return { ok: false, error: ACCESSIBILITY_ERROR }
  }
  try {
    ObjC.bindFunction('dlopen', ['void*', ['string', 'int']])
    $.dlopen('/System/Library/Frameworks/IOKit.framework/IOKit', 1)
    ObjC.bindFunction('IOServiceMatching', ['void*', ['string']])
    ObjC.bindFunction('IOServiceGetMatchingService', ['unsigned int', ['unsigned int', 'void*']])
    ObjC.bindFunction('IOServiceOpen', ['int', ['unsigned int', 'unsigned int', 'unsigned int', 'unsigned int*']])
    ObjC.bindFunction('IOServiceClose', ['int', ['unsigned int']])
    ObjC.bindFunction('IOObjectRelease', ['int', ['unsigned int']])
    ObjC.bindFunction('mach_task_self', ['unsigned int', []])
    ObjC.bindFunction('IOHIDPostEvent', ['int', ['unsigned int', 'unsigned int', 'unsigned int', 'void*', 'unsigned int', 'unsigned int', 'unsigned int']])

    const service = $.IOServiceGetMatchingService(0, $.IOServiceMatching('IOHIDSystem'))
    if (!service) {
      return { ok: false, error: 'IOHIDSystem service unavailable' }
    }
    const connect = Ref()
    const opened = $.IOServiceOpen(service, $.mach_task_self(), 1, connect)
    if (opened !== 0 || !connect[0]) {
      $.IOObjectRelease(service)
      return { ok: false, error: 'Failed to open IOHIDSystem (' + opened + ')' }
    }
    const conn = connect[0]
    try {
      const down = auxEventData(keyCode, true)
      const up = auxEventData(keyCode, false)
      const r1 = $.IOHIDPostEvent(conn, 14, 0, down.bytes, 2, 0, 0)
      const r2 = $.IOHIDPostEvent(conn, 14, 0, up.bytes, 2, 0, 0)
      if (r1 !== 0 || r2 !== 0) {
        return { ok: false, error: 'IOHIDPostEvent failed (' + r1 + ', ' + r2 + ')' }
      }
      return { ok: true }
    } finally {
      $.IOServiceClose(conn)
      $.IOObjectRelease(service)
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e || 'Failed to post HID event') }
  }
}

function postKey(virtualKey, flags) {
  if (!isAccessibilityTrusted()) {
    return { ok: false, error: ACCESSIBILITY_ERROR }
  }
  try {
    const down = $.CGEventCreateKeyboardEvent(null, virtualKey, true)
    const up = $.CGEventCreateKeyboardEvent(null, virtualKey, false)
    if (!down || !up) {
      return { ok: false, error: 'Failed to create keyboard event' }
    }
    if (flags) {
      $.CGEventSetFlags(down, flags)
      $.CGEventSetFlags(up, flags)
    }
    $.CGEventPost(HID_TAP, down)
    $.CGEventPost(HID_TAP, up)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e || 'Failed to post keyboard event') }
  }
}

function symbolicHotKey(id) {
  try {
    const prefs = $.NSUserDefaults.alloc.initWithSuiteName($('com.apple.symbolichotkeys'))
    const all = ObjC.deepUnwrap(prefs.objectForKey($('AppleSymbolicHotKeys'))) || {}
    const entry = all[String(id)]
    if (!entry || !entry.enabled || !entry.value || !Array.isArray(entry.value.parameters)) return null
    const params = entry.value.parameters
    const keyCode = Number(params[1])
    const flags = Number(params[2]) || 0
    if (!Number.isFinite(keyCode) || keyCode < 0 || keyCode >= 65535) return null
    return { keyCode, flags }
  } catch {
    return null
  }
}

function runTask(launchPath, args) {
  try {
    const task = $.NSTask.alloc.init
    task.launchPath = $(launchPath)
    task.arguments = $(args)
    const outPipe = $.NSPipe.pipe
    const errPipe = $.NSPipe.pipe
    task.standardOutput = outPipe
    task.standardError = errPipe
    task.launch
    task.waitUntilExit
    const outData = outPipe.fileHandleForReading.readDataToEndOfFile
    const errData = errPipe.fileHandleForReading.readDataToEndOfFile
    const out = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(outData, $.NSUTF8StringEncoding)) || ''
    const stderr = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(errData, $.NSUTF8StringEncoding)) || ''
    return { status: Number(task.terminationStatus), stdout: out, stderr }
  } catch (e) {
    return { status: -1, stdout: '', stderr: String((e && e.message) || e || 'Task launch failed') }
  }
}

function adjustVolume(action) {
  try {
    const app = Application.currentApplication()
    app.includeStandardAdditions = true
    const s = app.getVolumeSettings()
    const current = Number(s.outputVolume) || 0
    if (action === 'volume-mute') {
      app.setVolume(null, { outputMuted: !Boolean(s.outputMuted) })
      return { ok: true }
    }
    const delta = action === 'volume-up' ? 6 : -6
    const next = Math.max(0, Math.min(100, current + delta))
    app.setVolume(null, { outputVolume: next, outputMuted: next === 0 && action === 'volume-down' })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e || 'Volume adjustment failed') }
  }
}

function toggleDnd() {
  let err = ''
  const hotkey = symbolicHotKey(175)
  if (hotkey) {
    const res = postKey(hotkey.keyCode, hotkey.flags)
    if (res.ok) return { ok: true }
    if (res.error) err = res.error
  }

  // Try Option+Click on the ControlCenter Clock menu bar item when Accessibility is granted.
  if (isAccessibilityTrusted()) {
    try {
      const se = Application('System Events')
      const cc = se.processes.byName('ControlCenter')
      const bars = cc.menuBars()
      const items = bars.length ? bars[0].menuBarItems() : []
      for (let i = 0; i < items.length; i++) {
        let desc = ''
        let name = ''
        try { desc = String(items[i].description() || '') } catch {}
        try { name = String(items[i].name() || '') } catch {}
        if (/clock|time|date|:\d\d/i.test(desc + ' ' + name)) {
          const pos = items[i].position()
          const sz = items[i].size()
          if (pos && sz && sz[0] > 0 && sz[1] > 0) {
            const pt = $.CGPointMake(pos[0] + sz[0] / 2, pos[1] + sz[1] / 2)
            const down = $.CGEventCreateMouseEvent(null, 1, pt, 0)
            const up = $.CGEventCreateMouseEvent(null, 2, pt, 0)
            if (down && up) {
              $.CGEventSetFlags(down, FLAG_OPTION)
              $.CGEventSetFlags(up, FLAG_OPTION)
              $.CGEventPost(HID_TAP, down)
              $.CGEventPost(HID_TAP, up)
              return { ok: true }
            }
          }
        }
      }
    } catch (e) {
      if (!err) err = String((e && e.message) || e || '')
    }
  } else if (!err) {
    err = ACCESSIBILITY_ERROR
  }

  // Try a user-installed Focus / Do Not Disturb shortcut if available.
  const listed = runTask('/usr/bin/shortcuts', ['list'])
  if (listed.status === 0) {
    const names = listed.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    const match = names.find(n => /^(toggle )?do not disturb$/i.test(n))
    if (match) {
      const ran = runTask('/usr/bin/shortcuts', ['run', match])
      if (ran.status === 0) return { ok: true }
      if (!err && ran.stderr.trim()) err = ran.stderr.trim()
    }
  }

  return {
    ok: false,
    error: err || 'Do Not Disturb requires Accessibility permission or a Do Not Disturb shortcut',
  }
}

function lockScreen() {
  try {
    ObjC.bindFunction('dlopen', ['void*', ['string', 'int']])
    ObjC.bindFunction('dlsym', ['void*', ['void*', 'string']])
    const handle = $.dlopen('/System/Library/PrivateFrameworks/login.framework/Versions/Current/login', 1)
    if (!handle || !$.dlsym(handle, 'SACLockScreenImmediate')) {
      return { ok: false, error: 'SACLockScreenImmediate unavailable on this Mac' }
    }
    ObjC.bindFunction('SACLockScreenImmediate', ['void', []])
    $.SACLockScreenImmediate()
    return { ok: true, requested: true, verified: false }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e || 'Failed to invoke SACLockScreenImmediate') }
  }
}

function run(args) {
  const action = args && args.length ? String(args[0]) : ''
  let ok = false
  let err = ''
  switch (action) {
    case 'volume-mute':
    case 'volume-down':
    case 'volume-up': {
      const res = adjustVolume(action)
      ok = res.ok
      err = res.error || ''
      break
    }
    case 'brightness-up': {
      const aux = postAuxKey(NX_KEYTYPE_BRIGHTNESS_UP)
      if (aux.ok) {
        ok = true
      } else if (aux.error === ACCESSIBILITY_ERROR) {
        ok = false
        err = aux.error
      } else {
        const res = postKey(144, 0)
        ok = res.ok
        err = res.error || aux.error || ''
      }
      break
    }
    case 'brightness-down': {
      const aux = postAuxKey(NX_KEYTYPE_BRIGHTNESS_DOWN)
      if (aux.ok) {
        ok = true
      } else if (aux.error === ACCESSIBILITY_ERROR) {
        ok = false
        err = aux.error
      } else {
        const res = postKey(145, 0)
        ok = res.ok
        err = res.error || aux.error || ''
      }
      break
    }
    case 'media-play': {
      const res = postAuxKey(NX_KEYTYPE_PLAY)
      ok = res.ok
      err = res.error || ''
      break
    }
    case 'media-next': {
      const res = postAuxKey(NX_KEYTYPE_NEXT)
      ok = res.ok
      err = res.error || ''
      break
    }
    case 'media-prev': {
      const res = postAuxKey(NX_KEYTYPE_PREVIOUS)
      ok = res.ok
      err = res.error || ''
      break
    }
    case 'mission-control': {
      try {
        const ws = $.NSWorkspace.sharedWorkspace
        ok = Boolean(ws.openURL($.NSURL.fileURLWithPath($('/System/Applications/Mission Control.app'))))
      } catch (e) {
        ok = false
        err = String((e && e.message) || e || '')
      }
      if (!ok) {
        const res = postKey(126, FLAG_CONTROL)
        ok = res.ok
        err = res.error || err || ''
      }
      break
    }
    case 'spotlight': {
      const hotkey = symbolicHotKey(64)
      const res = hotkey ? postKey(hotkey.keyCode, hotkey.flags) : postKey(49, FLAG_COMMAND)
      ok = res.ok
      err = res.error || ''
      break
    }
    case 'dnd': {
      const res = toggleDnd()
      ok = res.ok
      err = res.error || 'Do Not Disturb requires Accessibility permission or a Do Not Disturb shortcut'
      break
    }
    case 'lock': {
      const res = lockScreen()
      if (res.ok) {
        return JSON.stringify({
          ok: true,
          action,
          requested: Boolean(res.requested),
          verified: Boolean(res.verified),
        })
      }
      return JSON.stringify({
        ok: false,
        action,
        error: res.error || 'Failed to lock screen',
      })
    }
    case 'sleep': {
      const res = runTask('/usr/bin/pmset', ['sleepnow'])
      if (res.status === 0) {
        return JSON.stringify({ ok: true, action: 'system-sleep', requested: true })
      }
      return JSON.stringify({
        ok: false,
        action: 'system-sleep',
        error: (res.stderr || res.stdout || '').trim() || 'Failed to put Mac to sleep',
      })
    }
    default:
      return JSON.stringify({ ok: false, error: 'Unsupported action' })
  }
  return JSON.stringify(ok ? { ok: true, action } : { ok: false, action, error: err || 'Action failed' })
}
