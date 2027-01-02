import AppKit

// Match the same popup at both ends of tracking. A submenu can be
// reparented between notifications, and a discarded menu must release focus.
@MainActor
final class RailMenuTracking {
    private weak var root: NSMenu?
    var active: Bool { root != nil }

    func begin(_ menu: NSMenu) -> Bool {
        guard menu.supermenu == nil else { return false }
        root = menu
        return true
    }

    func end(_ menu: NSMenu) -> Bool {
        guard menu === root else { return false }
        root = nil
        return true
    }
}

// When the rail opens, and when it goes.
//
//   tab showing   hover the tab (a short intent) and the rail opens there
//   no tab        rest on the right edge of a screen for half a second — a
//                 sliver grows meanwhile — and the rail opens at that height
//   open          it stays while the pointer is anywhere near it (a generous
//                 dead zone, then a short grace) and closes back into the tab
//
// While the pointer is over the open rail it takes the keyboard (1–3 answer
// the card); when the pointer leaves, focus goes back to the app you were in.
//
// A screen showing a full-screen app (native full screen, or a window that
// covers the whole screen, menu bar too: Parsec, a game, a video) is left
// alone: no tab, no edge to hover, no rail.

@MainActor
final class EdgeReveal {
    var delay: TimeInterval { Settings.shared.edgeDelay }
    let tabIntent: TimeInterval = 0.12
    /// How far outside the rail the pointer may stray before it starts closing.
    let deadzone = CGSize(width: 48, height: 36)

    /// Bounding footprint of the side panel while a search filter is active so
    /// shrinking the filtered list never strands the pointer outside the rail.
    private var filterBounds: NSRect?

    /// Whether a point is on the open rail or within its hover dead zone
    /// (including the bridged gap between column and side, and the pre-shrink
    /// search area). Used ONLY for hover/focus retention, never for click-away.
    func near(_ p: NSPoint) -> Bool {
        EdgeReveal.isNear(p, rects: rects(), filterBounds: filterBounds, deadzone: deadzone)
    }

    /// Exact hit test against the rail's currently visible surfaces (no hover
    /// dead zone, no pre-shrink filter bounds): clicking anywhere outside the
    /// visible rail or agent list closes it immediately.
    func containsExact(_ p: NSPoint) -> Bool {
        EdgeReveal.isInsideExact(p, rects: rects())
    }

    static func isInsideExact(_ p: NSPoint, rects: [NSRect]) -> Bool {
        rects.contains { $0.contains(p) }
    }

    static func isNear(_ p: NSPoint, rects: [NSRect], filterBounds: NSRect? = nil, deadzone: CGSize) -> Bool {
        if rects.contains(where: { $0.insetBy(dx: -deadzone.width, dy: -deadzone.height).contains(p) }) {
            return true
        }
        if let fb = filterBounds, fb.insetBy(dx: -deadzone.width, dy: -deadzone.height).contains(p) {
            return true
        }
        // Bridge any horizontal gap between two rail surfaces (e.g. column and side).
        if rects.count >= 2, let u = unionRect(rects) {
            if u.insetBy(dx: -deadzone.width, dy: -deadzone.height).contains(p) {
                return true
            }
        }
        return false
    }

    private static func unionRect(_ rects: [NSRect]) -> NSRect? {
        guard var u = rects.first else { return nil }
        for r in rects.dropFirst() { u = u.union(r) }
        return u
    }

    let grace: TimeInterval = 0.55
    let tolerance: CGFloat = 6

    /// Anchor the rail at a height on a screen.
    var place: (_ screen: NSScreen, _ y: CGFloat) -> Void = { _, _ in }
    var panel: () -> NSWindow? = { nil }
    /// The window beside the column (question card, agent list).
    var side: () -> NSWindow? = { nil }
    /// Where the open rail's content is on screen — the column, what sits
    /// beside it when that takes clicks, and any open popup menu windows.
    var rects: () -> [NSRect] = { [] }
    /// Where the edge tab is on screen.
    var tabRect: () -> NSRect? = { nil }
    /// The invisible window that takes the keys while the pointer is on the rail.
    var keys: () -> NSWindow? = { nil }
    var sliver: () -> NSWindow? = { nil }
    var tabShown: () -> Bool = { false }
    var anchor: () -> NSScreen? = { nil }
    var keepOpen: () -> Bool = { false }
    /// A popup menu, submenu, or context menu owned by Reflex is open.
    var menuOpen: () -> Bool = { false }
    /// Another Reflex panel (the bar, inbox, desktops, pairing) has the keys: leave them there.
    var othersKey: () -> Bool = { false }
    var showingPermission: () -> Bool = { false }
    /// Whether the rail currently shows an interactive side surface (agent list
    /// or question card) that handles keyboard input. Keeps a pinned rail from
    /// stealing keys when the pointer merely brushes past the bare column.
    var wantsKeys: () -> Bool = { true }
    var onReveal: () -> Void = {}
    /// Off while the rail lives in the menu bar.
    var enabled: () -> Bool = { true }
    /// The edge's windows (tab, sliver, column, side): hidden on a screen a
    /// full-screen app has.
    var windows: () -> [NSWindow] = { [] }
    /// Screens currently covered by Reflex's own fullscreen windows (e.g. a
    /// streamed Mac desktop window), which `FullScreen.covered(_, me:)` skips.
    var ownFullScreen: () -> [CGRect] = { [] }

    /// The status item is shared across displays, even when only one is covered.
    var onCoverageChange: (Bool) -> Void = { _ in }

    /// Pure focus action for one rail tick: acquire keys on entering visible
    /// content, hold keys across gaps/deadzone/search shrink, and never fight
    /// an open popup menu or the Ask bar / inbox / desktops / pairing.
    enum KeyAction: Equatable { case hold, acquire, release }

    static func keyAction(under: Bool, near: Bool, keepOpen: Bool, menuOpen: Bool,
                          othersKey: Bool, filtering: Bool, oursKey: Bool,
                          wantsKeys: Bool = true) -> KeyAction {
        if menuOpen || othersKey { return .hold }
        if !wantsKeys { return oursKey ? .release : .hold }
        if under { return oursKey ? .hold : .acquire }
        if oursKey {
            if near || keepOpen || filtering { return .hold }
            return .release
        }
        return .hold
    }

    /// Extend the rail's hold window and arm key capture immediately when the
    /// user interacts with the rail (opening the agent list, typing, or
    /// dismissing a menu).
    func noteActivity() {
        shownAt = nil
        holdUntil = max(holdUntil, now + max(grace, 1.5))
    }

    /// Screens a full-screen app covers, looked at twice a second.
    private var covered: [CGRect] = []
    private var coveredAt: TimeInterval = 0
    private var coveredAsking = false

    private var timer: Timer?
    private var dwellStart: NSPoint?
    private var dwellAt: TimeInterval = 0
    private var tabHoverAt: TimeInterval?
    private var holdUntil: TimeInterval = 0
    private var lent: NSRunningApplication?
    /// Where the pointer was when the rail opened. Until it moves, the rail
    /// does not take the keyboard: a rail that slid out under a resting
    /// pointer (a question arriving) must not swallow what you type elsewhere.
    private var shownAt: NSPoint?
    private let debugDwell = ProcessInfo.processInfo.environment["REFLEX_DEBUG_DWELL"] != nil
    private let debugHover = ProcessInfo.processInfo.environment["REFLEX_DEBUG_HOVER"] != nil

    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    func start() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
    }

    func screensChanged() {
        // Dwell, pointer bounds and fullscreen coverage all use global coordinates.
        dwellStart = nil
        tabHoverAt = nil
        filterBounds = nil
        RailModel.shared.dwell = 0
        coveredAt = 0
    }

    private func tick() {
        if debugDwell { return }
        let rail = RailModel.shared
        guard enabled() else {
            if rail.visible { hide(force: true) }
            if dwellStart != nil || rail.dwell != 0 { dwellStart = nil; rail.dwell = 0 }
            return
        }
        let p = NSEvent.mouseLocation
        if now - coveredAt > 0.5, !coveredAsking {
            coveredAt = now
            coveredAsking = true
            let frames = NSScreen.screens.map(\.frame), me = ProcessInfo.processInfo.processIdentifier
            Task { [weak self] in
                let full = await Blocking.run { FullScreen.covered(frames, me: me) }
                self?.cover(full)
            }
        }
        if let s = screen(at: p), covered.contains(s.frame) {
            if rail.visible, !keepOpen() { hide(force: true) }
            if dwellStart != nil || rail.dwell != 0 { dwellStart = nil; rail.dwell = 0 }
            tabHoverAt = nil
            return
        }
        if Settings.shared.railAlways {
            if !rail.visible, let s = anchor(), !covered.contains(s.frame) { reveal() }
        }
        if rail.visible {
            let currentRects = rects()
            let menu = menuOpen()
            let filtering = rail.panel == .agents && !rail.filter.isEmpty
            // Remember the largest side footprint while the agents list is open
            // so narrowing it via search never strands the cursor outside the rail.
            if rail.panel == .agents, let u = EdgeReveal.unionRect(currentRects) {
                filterBounds = filterBounds.map { $0.union(u) } ?? u
            } else if !filtering {
                filterBounds = nil
            }
            let under = currentRects.contains { $0.contains(p) }
            let isNear = under || near(p)
            let stay = keepOpen() || menu
            if isNear || stay {
                holdUntil = max(holdUntil, now + grace)
            }
            let hovering = under || menu || debugHover
            if rail.hovering != hovering { rail.hovering = hovering }
            takeKeys(under: under, near: isNear, keepOpen: stay, menuOpen: menu, filtering: filtering)
            if PermissionRail.shouldHide(
                pinned: Settings.shared.railAlways, menu: menu, elapsed: now > holdUntil,
                permission: showingPermission()
            ) { hide() }
            return
        }
        if Settings.shared.railAlways { return }
        // The bar or inbox is up: the edge stays quiet.
        if othersKey() {
            if dwellStart != nil || rail.dwell != 0 { dwellStart = nil; rail.dwell = 0 }
            tabHoverAt = nil
            return
        }
        // Hovering the tab opens the rail where the tab is.
        if tabShown(), let f = tabRect(), f.insetBy(dx: -2, dy: -4).contains(p) {
            if let t = tabHoverAt {
                if now - t >= tabIntent { reveal() }
            } else {
                tabHoverAt = now
            }
            return
        }
        tabHoverAt = nil
        // An empty edge: dwell, with the sliver growing.
        guard let s = screen(at: p), atRealEdge(p, of: s) else {
            if dwellStart != nil || rail.dwell != 0 { dwellStart = nil; rail.dwell = 0 }
            return
        }
        if let start = dwellStart, hypot(p.x - start.x, p.y - start.y) <= tolerance {
            let progress = min(1, (now - dwellAt) / delay)
            rail.dwell = progress
            if progress >= 1 { show(on: s, y: p.y) }
        } else {
            dwellStart = p
            dwellAt = now
            rail.dwell = 0
            sliver()?.setFrameOrigin(NSPoint(x: s.frame.maxX - 14, y: p.y - 60))
        }
    }

    /// Over the rail: the invisible keys panel takes keystrokes while the
    /// pointer is over or near the rail. Never steals key from an open popup
    /// menu or the Ask bar / inbox, and never drops focus across gaps or
    /// while searching sessions.
    private func takeKeys(under: Bool, near: Bool, keepOpen: Bool, menuOpen: Bool, filtering: Bool) {
        if othersKey() { lent = nil; return }
        if menuOpen { return }
        if let p0 = shownAt {
            let p = NSEvent.mouseLocation
            if hypot(p.x - p0.x, p.y - p0.y) < 4 { return }
            shownAt = nil
        }
        let oursKey = ours.contains(where: \.isKeyWindow)
        switch EdgeReveal.keyAction(under: under, near: near, keepOpen: keepOpen, menuOpen: menuOpen,
                                    othersKey: false, filtering: filtering, oursKey: oursKey,
                                    wantsKeys: wantsKeys()) {
        case .acquire:
            let front = NSWorkspace.shared.frontmostApplication
            lent = front?.processIdentifier == ProcessInfo.processInfo.processIdentifier ? nil : front
            if let k = keys() {
                k.orderFrontRegardless()
                k.makeKey()
            }
        case .release:
            returnKeys()
        case .hold:
            break
        }
    }

    /// Re-evaluate key focus immediately (e.g. right after clicking the agent
    /// dots so typing works without waiting for the next 33 ms timer tick).
    func syncKeysNow() {
        let rail = RailModel.shared
        guard rail.visible, enabled() else { return }
        let p = NSEvent.mouseLocation
        let currentRects = rects()
        let under = currentRects.contains { $0.contains(p) }
        let isNear = under || near(p)
        let menu = menuOpen()
        let filtering = rail.panel == .agents && !rail.filter.isEmpty
        takeKeys(under: under, near: isNear, keepOpen: keepOpen() || menu, menuOpen: menu, filtering: filtering)
    }

    private var ours: [NSWindow] { [panel(), side(), keys()].compactMap { $0 } }

    /// Immediately re-evaluate fullscreen coverage (e.g. when a streamed Mac
    /// desktop window enters/exits fullscreen or switches Spaces).
    func refreshCoveredNow() {
        let own = ownFullScreen()
        if !own.isEmpty {
            cover(own)
            if RailModel.shared.visible, !keepOpen() { hide(returnFocus: false, force: true) }
        }
        coveredAt = 0
        let frames = NSScreen.screens.map(\.frame), me = ProcessInfo.processInfo.processIdentifier
        coveredAsking = true
        Task { [weak self] in
            let full = await Blocking.run { FullScreen.covered(frames, me: me) }
            self?.cover(full)
        }
    }

    /// What the full-screen check found (screen frames): their edge windows hidden.
    private func cover(_ full: [CGRect]) {
        coveredAsking = false
        var merged = full
        for f in ownFullScreen() where !merged.contains(f) { merged.append(f) }
        let wasEmpty = covered.isEmpty
        covered = NSScreen.screens.map(\.frame).filter { merged.contains($0) }
        if wasEmpty != covered.isEmpty { onCoverageChange(!covered.isEmpty) }
        for w in windows() {
            let hidden = covered.contains { $0.intersects(w.frame) }
            if (w.alphaValue == 0) != hidden { w.alphaValue = hidden ? 0 : 1 }
        }
    }

    private func returnKeys() {
        guard let w = ours.first(where: \.isKeyWindow) else { return }
        if let app = lent { app.activate() } else { w.resignKey() }
        lent = nil
    }

    /// Release keyboard focus from the rail's key panel without hiding the
    /// rail column (used when dismissing the agents list in pinned rail mode).
    func releaseKeys(returnFocus: Bool = true) {
        filterBounds = nil
        if returnFocus {
            returnKeys()
        } else {
            if let w = ours.first(where: \.isKeyWindow) { w.resignKey() }
            lent = nil
        }
    }

    private func screen(at p: NSPoint) -> NSScreen? {
        NSScreen.screens.first { NSMouseInRect(p, $0.frame, false) }
    }

    /// The right edge of this screen, where no other screen continues.
    private func atRealEdge(_ p: NSPoint, of s: NSScreen) -> Bool {
        guard p.x >= s.frame.maxX - 3 else { return false }
        let beyond = NSPoint(x: s.frame.maxX + 4, y: p.y)
        return !NSScreen.screens.contains { $0 !== s && NSMouseInRect(beyond, $0.frame, false) }
    }

    func show(on s: NSScreen, y: CGFloat, hold: TimeInterval = 0) {
        place(s, y)
        reveal(hold: hold)
    }

    // Reopening at the tab or for a notification must not overwrite the
    // preferred display with a temporary mirror or a clamped tab position.
    private func reveal(hold: TimeInterval = 0) {
        dwellStart = nil
        tabHoverAt = nil
        RailModel.shared.dwell = 0
        holdUntil = now + max(grace, hold)
        if !RailModel.shared.visible { shownAt = NSEvent.mouseLocation }
        if !RailModel.shared.visible {
            RailModel.shared.visible = true
            onReveal()
        }
    }

    /// Close the rail. Pass `returnFocus: false` when another Reflex panel is
    /// about to take the keys, so the app the rail borrowed them from does not
    /// snatch them back. When "Keep the rail open" (`railAlways`) is on and
    /// `force` is false, keep the button column steady and only release keys.
    func hide(returnFocus: Bool = true, force: Bool = false) {
        let rail = RailModel.shared
        guard rail.visible else { return }
        releaseKeys(returnFocus: returnFocus)
        rail.hovering = false
        if Settings.shared.railAlways && !force { return }
        rail.visible = false
    }

    /// A new question: open the rail where it is anchored, like a notification.
    func surface() {
        guard enabled() else { return }
        // The choices may replace a Review card just before its hold expires.
        if RailModel.shared.visible {
            holdUntil = max(holdUntil, now + 6)
            return
        }
        guard let s = anchor(), !covered.contains(s.frame) else { return }
        reveal(hold: 6)
    }
}

/// Which screens a full-screen app has: the frontmost app's window says it's
/// full screen (Accessibility: on a notched MacBook a native full-screen
/// window stops below the notch, the same shape as a zoomed one), or one of
/// another app's ordinary windows covers the whole screen, menu bar included
/// (borderless ones, a game's). Window bounds need no screen-recording
/// permission.
enum FullScreen {
    /// Of `screens` (frames, the primary first), the ones a full-screen app
    /// has. Off the main thread: window lists and Accessibility can take
    /// tens of milliseconds, and the edge asks twice a second.
    nonisolated static func covered(_ screens: [CGRect], me: pid_t) -> [CGRect] {
        var out = bounds(screens, me: me)
        if let s = frontmost(screens, me: me), !out.contains(s) { out.append(s) }
        return out
    }

    /// The screen of the frontmost app's focused window, when it's full screen.
    nonisolated private static func frontmost(_ screens: [CGRect], me: pid_t) -> CGRect? {
        guard AXIsProcessTrusted(),
              let app = NSWorkspace.shared.frontmostApplication,
              app.processIdentifier != me,
              app.activationPolicy == .regular,
              !ignoredFullScreenBundles.contains(app.bundleIdentifier ?? "")
        else { return nil }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        // (An app that's hung mustn't hold this up.)
        AXUIElementSetMessagingTimeout(ax, 0.2)
        var win: CFTypeRef?
        guard AXUIElementCopyAttributeValue(ax, kAXFocusedWindowAttribute as CFString, &win) == .success,
              let w = win, CFGetTypeID(w) == AXUIElementGetTypeID() else { return nil }
        let window = w as! AXUIElement
        var full: CFTypeRef?
        guard AXUIElementCopyAttributeValue(window, "AXFullScreen" as CFString, &full) == .success, (full as? Bool) == true else { return nil }
        var pos: CFTypeRef?
        var p = CGPoint.zero
        if AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &pos) == .success, let v = pos, CFGetTypeID(v) == AXValueGetTypeID() {
            AXValueGetValue(v as! AXValue, .cgPoint, &p)
        }
        // (Accessibility measures from the top of the primary screen.)
        let primary = screens.first?.height ?? 0
        let point = CGPoint(x: p.x + 1, y: primary - p.y - 1)
        return screens.first { $0.contains(point) } ?? screens.first
    }

    private static let ignoredFullScreenBundles: Set<String> = [
        "com.trycua.driver",
        "com.apple.PIPAgent",
        "com.apple.WindowManager",
        "com.apple.dock",
        "com.apple.systemuiserver",
        "com.apple.controlcenter",
        "com.apple.screencaptureui",
    ]

    private static let ignoredFullScreenOwners: Set<String> = [
        "cua-driver",
        "reflex-viewer",
        "reflexd",
        "PIPAgent",
        "PIP",
        "WindowManager",
        "Dock",
        "SystemUIServer",
        "ControlCenter",
        "NotificationCenter",
        "CoreServicesUIAgent",
        "Screenshot",
        "screencaptureui",
        "UniversalControl",
        "OSDUIHelper",
    ]

    nonisolated private static func bounds(_ screens: [CGRect], me: pid_t) -> [CGRect] {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
        let primary = screens.first?.height ?? 0
        let candidates: [(CGRect, pid_t, String)] = list.compactMap { w in
            guard (w[kCGWindowLayer as String] as? Int) == 0,
                  let pid = w[kCGWindowOwnerPID as String] as? pid_t, pid != me,
                  (w[kCGWindowAlpha as String] as? Double ?? 1) > 0,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat] else { return nil }
            let owner = (w[kCGWindowOwnerName as String] as? String) ?? ""
            return (CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0), pid, owner)
        }
        return screens.filter { s in
            // (CoreGraphics measures from the top of the primary screen.)
            let f = CGRect(x: s.minX, y: primary - s.maxY, width: s.width, height: s.height)
            return candidates.contains { rect, pid, owner in
                guard rect.insetBy(dx: -1, dy: -1).contains(f) else { return false }
                if ignoredFullScreenOwners.contains(owner) { return false }
                // Only real user-facing foreground apps (.regular) can legitimately
                // cover a screen as a borderless fullscreen app/game — never helper
                // daemons, embedded cua-driver, PIPAgent, or WindowManager overlays!
                guard let app = NSRunningApplication(processIdentifier: pid),
                      app.activationPolicy == .regular else { return false }
                return !ignoredFullScreenBundles.contains(app.bundleIdentifier ?? "")
            }
        }
    }
}
