#!/bin/bash
# Inspect all active displays. Only --configure replaces a virtual screen's mode list.
set -eu
bd=/Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay
# Longer custom lists can stop a virtual screen reconnecting. Keep the
# familiar 16:9 modes and pair each viewer shape with its rotation.
modes=1920x1080,3840x2160,2560x1440,1280x720,1440x900,800x800
for edge in 880 1000 1066 1132 1200 1218 1280 1422 1480 1600 1680 1732 1778; do
    modes="$modes,800x$edge,${edge}x800"
done
set_checked() {
    local result failed succeeded
    # CLI 5.4.2 exits nonzero when every requested value is already set.
    result=$("$bd" set "$@" -json) || {
        [[ "$result" == *'"code":"alreadyInRequestedState"'* ]] || return 1
    }
    failed=$(printf '%s' "$result" | plutil -extract summary.failed raw -o - -) || return 1
    succeeded=$(printf '%s' "$result" | plutil -extract summary.succeeded raw -o - -) || return 1
    if [[ $failed != 0 || ( ! $succeeded =~ ^[1-9][0-9]*$ && "$result" != *'"code":"alreadyInRequestedState"'* ) ]]; then
        echo "BetterDisplay did not apply the requested settings: $result" >&2
        return 1
    fi
}
read_mode() {
    resolution=$("$bd" get "${display[@]}" -resolution)
    hidpi=$("$bd" get "${display[@]}" -hiDPI)
    rate=$("$bd" get "${display[@]}" -refreshRate)
    rate=${rate%Hz}
    if [[ ! $resolution =~ ^[0-9]+x[0-9]+$ || ! $hidpi =~ ^(on|off)$ || ! $rate =~ ^[0-9]+([.][0-9]+)?$ ]]; then
        echo 'Could not read the active display mode. Check that the display and virtual screen names match.' >&2
        return 1
    fi
}
case "${1:-}" in
    --modes) echo "$modes" ;;
    --configure)
        if [[ $# != 2 || -z "$2" ]]; then
            echo 'Specify the exact name of a dedicated BetterDisplay virtual screen.' >&2
            exit 2
        fi
        screen=(-objectType=virtualScreen -name="$2")
        connected=$("$bd" get "${screen[@]}" -connected)
        if [[ $connected != on && $connected != off ]]; then
            echo 'Could not identify one virtual screen. Check the name and BetterDisplay connection.' >&2
            exit 1
        fi
        if [[ $connected == on ]]; then
            display=(-objectType=display -name="$2")
            read_mode
            original="$resolution,$hidpi,$rate"
            # Retain a nonstandard working mode without exceeding 32 entries.
            if [[ ,$modes, != *",$resolution,"* ]]; then
                modes=${modes/1440x900/$resolution}
            fi
        fi
        set_checked "${screen[@]}" -useResolutionList=on -resolutionList="$modes"
        if [[ $connected == on ]]; then
            sleep 4
            if [[ $("$bd" get "${screen[@]}" -connected) == off ]]; then
                set_checked "${screen[@]}" -connected=on
                sleep 4
            fi
            if [[ $("$bd" get "${screen[@]}" -connected) != on ]]; then
                echo 'Virtual screen did not reconnect. Restore the saved settings in BetterDisplay.' >&2
                exit 1
            fi
            # Reconnecting can select the largest available desktop.
            saved_resolution=$resolution
            saved_hidpi=$hidpi
            saved_rate=$rate
            read_mode
            if [[ "$resolution,$hidpi,$rate" != "$original" ]]; then
                set_checked "${display[@]}" -resolution="$saved_resolution" -hiDPI="$saved_hidpi" -refreshRate="$saved_rate"
                sleep 2
                read_mode
                if [[ "$resolution,$hidpi,$rate" != "$original" ]]; then
                    echo "Restore the original display mode in BetterDisplay: $original" >&2
                    exit 1
                fi
            fi
        fi
        echo 'Resolution list updated. Repeat the display check before starting a new stream.'
        ;;
    "")
        xcrun swift - <<'SWIFT'
import CoreGraphics
import Foundation

let env = ProcessInfo.processInfo.environment
let budget = Double(env["MAX_CAPTURE_PIXELS"] ?? "") ?? 8_294_400
let forced = Double(env["CAPTURE_SCALE"] ?? "") ?? 0
var ids = [CGDirectDisplayID](repeating: 0, count: 16)
var count: UInt32 = 0
guard CGGetActiveDisplayList(UInt32(ids.count), &ids, &count) == .success, count > 0 else {
    print("No active displays. Connect a display or start a virtual screen.")
    exit(1)
}
let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
for id in ids.prefix(Int(count)) {
    guard let current = CGDisplayCopyDisplayMode(id),
          let all = CGDisplayCopyAllDisplayModes(id, options) as? [CGDisplayMode] else {
        print("Cannot read modes for display \(id)")
        continue
    }
    let retina = current.pixelWidth > current.width
    let native = Double(current.pixelWidth) / Double(current.width)
    let auto = max(0.25, min(native, sqrt(budget / Double(current.width * current.height))))
    let scale = forced > 0 ? forced : auto
    let modes = all.filter {
        let w = Int((Double($0.width) * scale).rounded()) & ~1
        let h = Int((Double($0.height) * scale).rounded()) & ~1
        let original = $0.width == current.width && $0.height == current.height
        return $0.isUsableForDesktopGUI() && ($0.pixelWidth > $0.width) == retina &&
            abs($0.refreshRate - current.refreshRate) <= 0.5 &&
            w >= 640 && h >= 480 && (original || Double(w * h) <= budget * 1.02)
    }
    let main = id == CGMainDisplayID() ? " (main)" : ""
    print("Display \(id)\(main) \(current.width)×\(current.height), \(current.refreshRate) Hz, HiDPI \(retina)")
    let capturedW = Int((Double(current.width) * scale).rounded()) & ~1
    let capturedH = Int((Double(current.height) * scale).rounded()) & ~1
    print("Current backing pixels \(current.pixelWidth)×\(current.pixelHeight), estimated capture \(capturedW)×\(capturedH)")
    if !retina || (forced == 0 && scale < 2) {
        print("For a matched stream Reflex looks for a 2× mode near the current aspect at the same refresh rate.")
    }
    print("Eligible logical modes at \(scale) streamed pixels per point, budget \(Int(budget))")
    print(Set(modes.map { "\($0.width)x\($0.height)" }).sorted().joined(separator: ", "))
    if !modes.contains(where: { $0.height > $0.width }) {
        print("No portrait modes available. See docs/viewer-resolution.md.")
    }
}
SWIFT
        echo "Suggested custom list for a dedicated virtual screen"
        echo "$modes"
        ;;
    *) echo "Usage: $0 [--modes | --configure 'virtual screen name']" >&2; exit 2 ;;
esac
