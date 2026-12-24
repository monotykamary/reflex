#!/bin/bash
# Inspect the main display. Only --configure replaces a virtual screen's mode list.
set -eu
bd=/Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay
modes=1920x1080,1600x900,1280x800,1280x720,1024x768,960x540,800x600,800x1000,800x1066,800x1200,800x1280,800x1440,800x1600,1024x1364
case "${1:-}" in
    --configure)
        if [[ $# != 2 || -z "$2" ]]; then
            echo 'Specify the exact name of a dedicated BetterDisplay virtual screen.' >&2
            exit 2
        fi
        "$bd" set -objectType=virtualScreen -name="$2" -virtualScreenHiDPI=on \
            -useResolutionList=on -resolutionList="$modes"
        echo 'Reconnect the virtual screen and run this check again before starting a new stream.'
        ;;
    "")
        xcrun swift - <<'SWIFT'
import CoreGraphics
let id = CGMainDisplayID()
let current = CGDisplayCopyDisplayMode(id)!
let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
let all = CGDisplayCopyAllDisplayModes(id, options) as! [CGDisplayMode]
let retina = current.pixelWidth > current.width
let modes = all.filter {
    $0.isUsableForDesktopGUI() && ($0.pixelWidth > $0.width) == retina &&
    abs($0.refreshRate - current.refreshRate) <= 0.5
}
print("Main display \(current.width)×\(current.height), \(current.refreshRate) Hz, HiDPI \(retina)")
print("Compatible desktop modes before the stream pixel limit")
print(Set(modes.map { "\($0.width)x\($0.height)" }).sorted().joined(separator: ", "))
if !modes.contains(where: { $0.height > $0.width }) {
    print("No portrait modes available. See docs/viewer-resolution.md.")
}
SWIFT
        echo "Suggested custom list for a dedicated virtual screen"
        echo "$modes"
        ;;
    *) echo "Usage: $0 [--configure 'virtual screen name']" >&2; exit 2 ;;
esac
