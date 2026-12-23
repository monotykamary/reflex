// Run with osascript -l JavaScript on the Mac that owns the desktop.
// Resolve a selection against a fresh inventory. Never open a supplied URL or path.
ObjC.import('AppKit')

function icon(path) {
  const image = $.NSWorkspace.sharedWorkspace.iconForFile(path)
  const size = $.NSMakeSize(48,48)
  const thumbnail = $.NSImage.alloc.initWithSize(size)
  thumbnail.lockFocus
  image.drawInRectFromRectOperationFraction($.NSMakeRect(0,0,48,48), $.NSZeroRect, 2, 1)
  thumbnail.unlockFocus
  const bitmap = $.NSBitmapImageRep.imageRepWithData(thumbnail.TIFFRepresentation)
  return ObjC.unwrap(bitmap.representationUsingTypeProperties(4, $({})).base64EncodedStringWithOptions(0))
}

function run(args) {
  const ws = $.NSWorkspace.sharedWorkspace
  const fm = $.NSFileManager.defaultManager
  const running = new Set()
  const processes = ws.runningApplications
  for (let i = 0; i < processes.count; i++) {
    const process = processes.objectAtIndex(i)
    if (Number(process.activationPolicy) === 0) running.add(ObjC.unwrap(process.bundleIdentifier))
  }
  const apps = []
  const roots = ['/System/Applications', '/System/Applications/Utilities', '/Applications',
    '/Applications/Utilities', ObjC.unwrap($.NSHomeDirectory()) + '/Applications']
  for (const root of roots) {
    const files = ObjC.deepUnwrap(fm.contentsOfDirectoryAtPathError(root, null)) || []
    for (const file of files) {
      if (!file.endsWith('.app') || file.startsWith('.')) continue
      const path = root + '/' + file
      const bundle = $.NSBundle.bundleWithPath(path)
      if (!bundle || !bundle.isKindOfClass($.NSBundle)) continue
      const id = ObjC.unwrap(bundle.bundleIdentifier)
      if (!id || apps.some(app => app.id === id)) continue
      if (args.length && args[0] === id) {
        if (!ws.openURL($.NSURL.fileURLWithPath(path))) throw Error('Launch failed')
        return JSON.stringify({ok: true})
      }
      let png
      if (!args.length && apps.length < 160) {
        try { png = icon(path) } catch {}
      }
      apps.push({id, png, name: file.slice(0, -4), running: running.has(id)})
    }
  }
  if (args.length) throw Error('App unavailable')
  return JSON.stringify({ok: true, apps})
}
