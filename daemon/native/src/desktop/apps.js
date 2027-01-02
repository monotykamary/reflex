// Run with osascript -l JavaScript on the Mac that owns the desktop.
// Resolve a selection against a fresh inventory. Never open a supplied URL or path.
// Uses pure ImageIO (`CGImageSourceCreateThumbnailAtIndex`) instead of AppKit
// `NSWorkspace.iconForFile` + `NSImage.lockFocus`, which stalls for ~6s/app on
// headless/SSH sessions and IconServices XPC.
ObjC.import('Foundation')
ObjC.import('ImageIO')
ObjC.import('AppKit')

function icon(bundle) {
  let iconName = ObjC.unwrap(bundle.objectForInfoDictionaryKey('CFBundleIconFile')) || ''
  if (!iconName) {
    const icons = bundle.objectForInfoDictionaryKey('CFBundleIcons')
    if (icons) {
      const prim = icons.objectForKey('CFBundlePrimaryIcon')
      if (prim) iconName = ObjC.unwrap(prim.objectForKey('CFBundleIconName')) || ''
    }
  }
  if (!iconName) return undefined
  const base = iconName.replace(/\.(icns|png)$/i, '')
  let iconPath = ObjC.unwrap(bundle.pathForResourceOfType(base, 'icns'))
  if (!iconPath) iconPath = ObjC.unwrap(bundle.pathForResourceOfType(base, 'png'))
  if (!iconPath) return undefined
  const url = $.NSURL.fileURLWithPath(iconPath)
  const src = $.CGImageSourceCreateWithURL(url, null)
  if (!src) return undefined
  const opts = $({
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceThumbnailMaxPixelSize: 48,
    kCGImageSourceCreateThumbnailWithTransform: true,
  })
  const cg = $.CGImageSourceCreateThumbnailAtIndex(src, 0, opts)
  if (!cg) return undefined
  const data = $.NSMutableData.data
  const dst = $.CGImageDestinationCreateWithData(data, $('public.png'), 1, null)
  if (!dst) return undefined
  $.CGImageDestinationAddImage(dst, cg, null)
  if (!$.CGImageDestinationFinalize(dst)) return undefined
  return ObjC.unwrap(data.base64EncodedStringWithOptions(0))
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
  const started = Date.now()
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
      if (!args.length && apps.length < 160 && (Date.now() - started) < 2500) {
        try { png = icon(bundle) } catch {}
      }
      apps.push({id, png, name: file.slice(0, -4), running: running.has(id)})
    }
  }
  if (args.length) throw Error('App unavailable')
  return JSON.stringify({ok: true, apps})
}
