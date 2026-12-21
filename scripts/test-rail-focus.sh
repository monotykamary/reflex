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
    let tracking = RailMenuTracking()
    let popup = NSMenu()
    let parent = NSMenu()
    let item = parent.addItem(withTitle: "More", action: nil, keyEquivalent: "")
    check(tracking.begin(popup) && tracking.active, "root popup holds focus")
    item.submenu = popup
    check(!tracking.end(parent) && tracking.active, "unrelated close cannot release popup")
    check(tracking.end(popup) && !tracking.active, "reparented popup releases focus")
    autoreleasepool {
        let transient = NSMenu()
        check(tracking.begin(transient), "track temporary popup")
    }
    check(!tracking.active, "discarded popup cannot latch the rail")
    let dz = CGSize(width: 48, height: 36)
    let column = NSRect(x: 1390, y: 300, width: 50, height: 300)
    let sideTall = NSRect(x: 1000, y: 200, width: 380, height: 500)
    let sideShrunk = NSRect(x: 1000, y: 390, width: 380, height: 120)

    // 1. Popup menu open: never steal key to railKeys and never release/activate background app
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: true, menuOpen: true,
                             othersKey: false, filtering: false, oursKey: false) == .hold,
        "popup menu open while pointer on ⋯ never steals focus back to railKeys"
    )
    check(
        EdgeReveal.keyAction(under: false, near: false, keepOpen: true, menuOpen: true,
                             othersKey: false, filtering: false, oursKey: true) == .hold,
        "moving pointer into popup menu or submenu outside deadzone never activates background app"
    )

    // 2. Ask bar / inbox has focus: rail never overrides it
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: false, menuOpen: false,
                             othersKey: true, filtering: false, oursKey: false) == .hold,
        "Ask bar or inbox key window is never overridden by railKeys"
    )

    // 3. Crossing the 10 pt gap between column and side panel keeps focus
    let gapPoint = NSPoint(x: 1385, y: 450)
    check(!column.contains(gapPoint) && !sideTall.contains(gapPoint), "gap point is strictly outside column and side")
    check(EdgeReveal.isNear(gapPoint, rects: [column, sideTall], deadzone: dz), "gap between column and side stays in deadzone")
    check(
        EdgeReveal.keyAction(under: false, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: true) == .hold,
        "crossing column-to-side gap never unfocuses rail"
    )

    // 4. Searching sessions shrinks AgentList vertically: pointer stranded at bottom stays near via filterBounds & keeps keys
    let strandedPoint = NSPoint(x: 1180, y: 230)
    check(!sideShrunk.contains(strandedPoint), "pointer is outside shrunk filtered AgentList")
    check(EdgeReveal.isNear(strandedPoint, rects: [column, sideShrunk], filterBounds: sideTall, deadzone: dz),
          "pre-shrink filterBounds keeps stranded pointer inside active rail zone")
    check(
        EdgeReveal.keyAction(under: false, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: true, oursKey: true) == .hold,
        "searching sessions in AgentList never drops focus when list shrinks"
    )

    // 5. Moving well outside the rail (with no menu and no filter) cleanly returns keys
    let farAway = NSPoint(x: 400, y: 450)
    check(!EdgeReveal.isNear(farAway, rects: [column, sideTall], deadzone: dz), "far point is outside deadzone")
    check(
        EdgeReveal.keyAction(under: false, near: false, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: true) == .release,
        "leaving rail deadzone cleanly returns focus to previous app"
    )

    // 6. Entering rail content acquires keys (both when Reflex terminals are open and when all are closed)
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: false) == .acquire,
        "entering rail content acquires keys for session search"
    )

    // 7. Hover deadzone (generous) vs click-away hit test (exact):
    //    clicking 20 pt outside the open agent list closes it even though hovering there keeps it open
    let justOutside = NSPoint(x: sideTall.minX - 20, y: sideTall.midY)
    check(EdgeReveal.isNear(justOutside, rects: [column, sideTall], deadzone: dz),
          "hovering 20 pt outside agent list stays inside hover deadzone")
    check(!EdgeReveal.isInsideExact(justOutside, rects: [column, sideTall]),
          "clicking 20 pt outside agent list is outside exact click-away bounds")
    check(EdgeReveal.isInsideExact(NSPoint(x: sideTall.midX, y: sideTall.midY), rects: [column, sideTall]),
          "clicking inside agent list stays inside exact bounds")
    check(!EdgeReveal.isInsideExact(strandedPoint, rects: [column, sideShrunk]),
          "clicking outside shrunk agent list closes it immediately (does not use filterBounds)")

    // 8. Bare rail column (wantsKeys == false) never steals focus, and closing agents/question releases keys
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: false, wantsKeys: false) == .hold,
        "hovering bare rail column without agents or question never steals keyboard focus"
    )
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: false, menuOpen: false,
                             othersKey: false, filtering: false, oursKey: true, wantsKeys: false) == .release,
        "closing agents list or answering last question releases railKeys back to previous app"
    )
    check(
        EdgeReveal.keyAction(under: true, near: true, keepOpen: false, menuOpen: false,
                             othersKey: true, filtering: false, oursKey: true, wantsKeys: false) == .hold,
        "opening Desktops, Inbox, Pairing, or Ask bar holds without reactivating background app"
    )

    // 9. Pinned rail (`railAlways == true`): hide() keeps the column steady unless forced (fullscreen / menu bar)
    let reveal = EdgeReveal()
    Settings.shared.railAlways = true
    RailModel.shared.visible = true
    RailModel.shared.hovering = true
    reveal.hide(returnFocus: false)
    check(RailModel.shared.visible == true,
          "hide() with railAlways keeps column visible (no 33 ms blink when opening Desktops/Inbox)")
    check(RailModel.shared.hovering == false,
          "hide() with railAlways still clears hovering state")
    reveal.hide(returnFocus: false, force: true)
    check(RailModel.shared.visible == false,
          "hide(force: true) hides pinned rail for fullscreen or menu bar mode")

    Settings.shared.railAlways = false
    RailModel.shared.visible = true
    reveal.hide(returnFocus: false)
    check(RailModel.shared.visible == false,
          "hide() with auto-hide rail closes the rail normally")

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
