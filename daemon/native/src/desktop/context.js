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

function probeScreenLock() {
  try {
    const raw = $.CGSessionCopyCurrentDictionary()
    if (!raw) return { locked: null, lockUnknown: true }
    const dict = ObjC.castRefToObject(raw)
    if (!dict || (typeof dict.isNil === 'function' && dict.isNil())) {
      return { locked: null, lockUnknown: true }
    }
    const session = ObjC.deepUnwrap(dict)
    if (!session || typeof session !== 'object') {
      return { locked: null, lockUnknown: true }
    }
    return { locked: Boolean(session.CGSSessionScreenIsLocked), lockUnknown: false }
  } catch {
    return { locked: null, lockUnknown: true }
  }
}

function run() {
  const lockProbe = probeScreenLock()
  if (lockProbe.locked === true) {
    return JSON.stringify({
      ok: true,
      bundleId: null,
      appName: null,
      locked: true,
      lockUnknown: false,
      supported: true,
    })
  }
  if (lockProbe.lockUnknown) {
    return JSON.stringify({
      ok: true,
      bundleId: null,
      appName: null,
      locked: null,
      lockUnknown: true,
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
    lockUnknown: false,
    supported: true,
  })
}
