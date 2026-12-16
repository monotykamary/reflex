#!/bin/sh
# macOS GUI smoke test. Exercise the actual window owner without launching Reflex.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d -t reflex-android-window)
trap 'rm -rf "$work"' EXIT
cat > "$work/main.swift" <<'SWIFT'
import WebKit

@MainActor final class AppDelegate {
    static var current: AppDelegate? { nil }
    func refreshFullScreenRail() {}
    static func activateSelf() {} // Avoid switching away from the user's app.
}

@MainActor func exercise() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.finishLaunching()
    for iteration in 0..<4 {
        weak var owner: NSWindowController?
        autoreleasepool {
            let viewer = WKWebView()
            MirrorWindowController.open(viewer)
            let window = viewer.window!
            owner = window.windowController
            precondition(window.isVisible && owner != nil && !window.isReleasedWhenClosed)
            precondition(window.styleMask.contains(.titled) && !window.styleMask.contains(.fullSizeContentView))
            precondition(window.collectionBehavior.contains(.fullScreenPrimary))
            precondition(window.standardWindowButton(.zoomButton)?.isEnabled == true)
            let close = window.standardWindowButton(.closeButton)!
            precondition(!viewer.bounds.intersects(close.convert(close.bounds, to: viewer)))
            if iteration % 2 == 0 {
                viewer.loadHTMLString("Disconnected", baseURL: nil)
            }
            window.close()
        }
        // Drain AppKit's deferred releases before reopening.
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.15))
        precondition(owner == nil)
    }
}

MainActor.assumeIsolated { exercise() }
print("Android mirror window open/close passed")
SWIFT
swiftc -swift-version 5 "$root/app/Sources/Reflex/MirrorWindowController.swift" "$work/main.swift" -o "$work/check"
"$work/check"
