#!/bin/sh
# Regression tests for EdgeReveal focus/deadzone/popup-menu/search-shrink logic.
set -eu
cd "$(dirname "$0")/.."

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cat > "$tmp/stub.swift" <<'EOF'
import AppKit

final class Settings {
    static let shared = Settings()
    var edgeDelay: TimeInterval = 0.5
    var railAlways = false
}

@MainActor
final class RailModel {
    static let shared = RailModel()
    enum Panel { case auto, question, agents }
    var visible = false
    var dwell: CGFloat = 0
    var hovering = false
    var panel: Panel = .auto
    var filter = ""
}

enum Blocking {
    static func run<T: Sendable>(_ body: @escaping @Sendable () -> T) async -> T { body() }
}
EOF

cat > "$tmp/main.swift" <<'EOF'
import AppKit

func check(_ cond: Bool, _ msg: String) {
    if cond {
        print("PASS \(msg)")
    } else {
        fputs("FAIL \(msg)\n", stderr)
        exit(1)
    }
}

@MainActor
func runTests() {
    let dz = CGSize(width: 48, height: 36)
    let column = NSRect(x: 1390, y: 300, width: 50, height: 300)
    let sideTall = NSRect(x: 1000, y: 200, width: 380, height: 500)
    let sideShrunk = NSRect(x: 1000, y: 390, width: 380, height: 120)

    // 1. Popup menu open: never steal key to railKeys and never release/activate background app
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: true, menuOpen: true,
                             othersKey: false, filtering: false, oursKey: false, otherAppWindowKey: true) == .hold,
        "popup menu open while pointer on ⋯ never steals focus back to railKeys"
    )
    check(
        EdgeReveal.keyAction(under: false, near: false, keepOpen: true, menuOpen: true,
                             othersKey: false, filtering: false, oursKey: true, otherAppWindowKey: false) == .hold,
        "moving pointer into popup menu or submenu outside deadzone never activates background app"
    )

    // 2. Any other NSApp key window (e.g. macOS 26 SwiftUI Menu window) never gets stolen from
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: false, otherAppWindowKey: true) == .hold,
        "another Reflex key window is never overridden by railKeys"
    )

    // 3. Crossing the 10 pt gap between column and side panel keeps focus
    let gapPoint = NSPoint(x: 1385, y: 450)
    check(!column.contains(gapPoint) && !sideTall.contains(gapPoint), "gap point is strictly outside column and side")
    check(EdgeReveal.isNear(gapPoint, rects: [column, sideTall], deadzone: dz), "gap between column and side stays in deadzone")
    check(
        EdgeReveal.keyAction(under: false, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: true, otherAppWindowKey: false) == .hold,
        "crossing column-to-side gap never unfocuses rail"
    )

    // 4. Searching sessions shrinks AgentList vertically: pointer stranded at bottom stays near via filterBounds & keeps keys
    let strandedPoint = NSPoint(x: 1180, y: 230)
    check(!sideShrunk.contains(strandedPoint), "pointer is outside shrunk filtered AgentList")
    check(EdgeReveal.isNear(strandedPoint, rects: [column, sideShrunk], filterBounds: sideTall, deadzone: dz),
          "pre-shrink filterBounds keeps stranded pointer inside active rail zone")
    check(
        EdgeReveal.keyAction(under: false, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: true, oursKey: true, otherAppWindowKey: false) == .hold,
        "searching sessions in AgentList never drops focus when list shrinks"
    )

    // 5. Moving well outside the rail (with no menu and no filter) cleanly returns keys
    let farAway = NSPoint(x: 400, y: 450)
    check(!EdgeReveal.isNear(farAway, rects: [column, sideTall], deadzone: dz), "far point is outside deadzone")
    check(
        EdgeReveal.keyAction(under: false, near: false, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: true, otherAppWindowKey: false) == .release,
        "leaving rail deadzone cleanly returns focus to previous app"
    )

    // 6. Entering rail content acquires keys when no other window is key
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: false, otherAppWindowKey: false) == .acquire,
        "entering rail content acquires keys"
    )

    print("Rail focus & menu deadzone: all checks passed")
}

@main
struct RailFocusTest {
    static func main() {
        MainActor.assumeIsolated { runTests() }
    }
}
EOF

swiftc -parse-as-library \
  app/Sources/Reflex/EdgeReveal.swift \
  "$tmp/stub.swift" \
  "$tmp/main.swift" \
  -o "$tmp/rail-focus"

"$tmp/rail-focus"
