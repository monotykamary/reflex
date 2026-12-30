// Run with osascript -l JavaScript on the Mac that owns the desktop.
// Reports only minimal non-PII frontmost-app and screen-lock telemetry.
// Never reads or returns window titles, document names, or clipboard content.
ObjC.import('AppKit')
ObjC.import('CoreGraphics')

function stringOrNull(value) {
  if (!value) return null
  try {
    if (typeof value.isNil === 'function' && value.isNil()) return null
    const unwrapped = ObjC.unwrap(value)
    return typeof unwrapped === 'string' && unwrapped.length ? unwrapped : null
  } catch {
    return null
  }
}

function isScreenLocked() {
  try {
    const raw = $.CGSessionCopyCurrentDictionary()
    if (!raw) return false
    const dict = ObjC.castRefToObject(raw)
    const session = ObjC.deepUnwrap(dict) || {}
    return Boolean(session.CGSSessionScreenIsLocked)
  } catch {
    return false
  }
}

function run() {
  const locked = isScreenLocked()
  if (locked) {
    return JSON.stringify({
      ok: true,
      bundleId: null,
      appName: null,
      locked: true,
      supported: true,
    })
  }
  let bundleId = null
  let appName = null
  try {
    const app = $.NSWorkspace.sharedWorkspace.frontmostApplication
    if (app && (typeof app.isNil !== 'function' || !app.isNil())) {
      bundleId = stringOrNull(app.bundleIdentifier)
      appName = stringOrNull(app.localizedName)
    }
  } catch {}
  return JSON.stringify({
    ok: true,
    bundleId,
    appName,
    locked: false,
    supported: true,
  })
}
