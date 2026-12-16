import WebKit

/// The pairing card goes away on connection. Each viewer needs its own
/// owner until the user closes it, even if the phone disconnects first.
@MainActor
final class MirrorWindowController: NSWindowController, NSWindowDelegate, WKScriptMessageHandler {
    private static var openWindows = Set<MirrorWindowController>()

    static func fullScreenScreens() -> [CGRect] {
        openWindows.compactMap { controller in
            guard let win = controller.window, win.isVisible, win.isOnActiveSpace,
                  win.styleMask.contains(.fullScreen) else { return nil }
            return win.screen?.frame
        }
    }

    static func open(_ viewer: WKWebView) {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenPrimary]
        window.title = "Mirror Android"
        window.contentMinSize = NSSize(width: 300, height: 360)
        window.contentView = viewer
        window.center()

        let controller = MirrorWindowController(window: window)
        openWindows.insert(controller)
        window.delegate = controller
        viewer.configuration.userContentController.add(controller, name: "reflexFullscreen")
        AppDelegate.activateSelf()
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
        window.makeFirstResponder(viewer)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.webView === window?.contentView else { return }
        window?.toggleFullScreen(nil)
    }

    func windowDidEnterFullScreen(_ notification: Notification) { AppDelegate.current?.refreshFullScreenRail() }
    func windowDidExitFullScreen(_ notification: Notification) { AppDelegate.current?.refreshFullScreenRail() }

    func windowWillClose(_ notification: Notification) {
        // Unload the worker and its socket even if WebKit retains the view.
        let viewer = window?.contentView as? WKWebView
        viewer?.configuration.userContentController.removeScriptMessageHandler(forName: "reflexFullscreen")
        viewer?.loadHTMLString("", baseURL: nil)
        Self.openWindows.remove(self)
        AppDelegate.current?.refreshFullScreenRail()
    }
}
