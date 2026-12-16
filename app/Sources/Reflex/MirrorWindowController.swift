import WebKit

/// The pairing card goes away on connection. Each viewer needs its own
/// owner until the user closes it, even if the phone disconnects first.
@MainActor
final class MirrorWindowController: NSWindowController, NSWindowDelegate {
    private static var openWindows = Set<MirrorWindowController>()

    static func open(_ viewer: WKWebView) {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior.insert(.moveToActiveSpace)
        window.title = "Mirror Android"
        window.contentMinSize = NSSize(width: 300, height: 360)
        window.contentView = viewer
        window.center()

        let controller = MirrorWindowController(window: window)
        openWindows.insert(controller)
        window.delegate = controller
        AppDelegate.activateSelf()
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
        window.makeFirstResponder(viewer)
    }

    func windowWillClose(_ notification: Notification) {
        // Unload the worker and its socket even if WebKit retains the view.
        (window?.contentView as? WKWebView)?.loadHTMLString("", baseURL: nil)
        Self.openWindows.remove(self)
    }
}
