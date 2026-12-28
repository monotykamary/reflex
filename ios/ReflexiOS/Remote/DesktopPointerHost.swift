import GameController
import UIKit
import WebKit

/// Keep native input silent until UIKit confirms the lock. In particular, the
/// click that requested capture has already gone to WebKit.
struct CapturedPointer {
    private(set) var locked = false
    private(set) var held = Set<Int>()
    private var motion = CGPoint.zero
    private var wheel = CGPoint.zero

    mutating func activate() { locked = true }

    mutating func accumulate(_ dx: Float, _ dy: Float, scrolling: Bool) {
        guard locked, dx.isFinite, dy.isFinite else { return }
        // Game Controller uses positive Y up. Web PointerEvents use Y down.
        if scrolling {
            wheel.x += CGFloat(dx)
            wheel.y -= CGFloat(dy)
        } else {
            motion.x += CGFloat(dx)
            motion.y -= CGFloat(dy)
        }
    }

    mutating func drain() -> (motion: CGPoint, wheel: CGPoint) {
        defer { motion = .zero; wheel = .zero }
        return (motion, wheel)
    }

    mutating func change(button: Int, down: Bool) -> Bool {
        guard locked else { return false }
        return down ? held.insert(button).inserted : held.remove(button) != nil
    }

    mutating func release() -> Set<Int> {
        defer { self = CapturedPointer() }
        return held
    }
}

/// UIKit takes pointer-lock preferences from the full-screen controller. Keep
/// the same web view and playing stream when moving it into this presentation.
private final class CaptureController: UIViewController {
    weak var host: DesktopPointerHost?
    override var prefersPointerLocked: Bool { host != nil }
    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        setNeedsUpdateOfPrefersPointerLocked()
        host?.checkLock()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        host?.release()
    }

    override var keyCommands: [UIKeyCommand]? {
        let key = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [.control, .alternate],
                               action: #selector(releasePointer))
        key.wantsPriorityOverSystemBehavior = true
        key.discoverabilityTitle = "Release Pointer"
        return [key]
    }

    @objc private func releasePointer() { host?.release() }
}

final class DesktopPointerHost: UIView {
    let web: WKWebView
    private var controller: CaptureController?
    private var mouse: GCMouseInput?
    private var pointer = CapturedPointer()
    private var timeout: Task<Void, Never>?
    private var flushTask: Task<Void, Never>?
    private var fullscreen = false

    init(web: WKWebView) {
        self.web = web
        super.init(frame: .zero)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(web)
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(checkLock), name: UIPointerLockState.didChangeNotification, object: nil)
        for event in [Notification.Name.GCMouseDidConnect, .GCMouseDidDisconnect,
                      UIWindow.didBecomeKeyNotification, UIWindow.didResignKeyNotification,
                      UIScene.willDeactivateNotification, UIScene.didActivateNotification] {
            center.addObserver(self, selector: #selector(environmentChanged), name: event, object: nil)
        }
    }

    required init?(coder: NSCoder) { fatalError("Use init(web:)") }

    override func layoutSubviews() {
        super.layoutSubviews()
        if web.superview === self { web.frame = bounds }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { release() }
    }

    private var available: Bool {
        guard fullscreen, traitCollection.userInterfaceIdiom == .pad,
              let window, window.isKeyWindow, let scene = window.windowScene,
              scene.activationState == .foregroundActive,
              scene.effectiveGeometry.coordinateSpace.bounds.size == scene.screen.bounds.size else { return false }
        return GCMouse.mice().contains { $0.mouseInput != nil }
    }

    func setFullscreen(_ value: Bool) {
        guard value != fullscreen else { return }
        fullscreen = value
        if value { sendState() } else { release() }
    }

    @objc private func environmentChanged(_ notification: Notification) {
        guard fullscreen else { return }
        if let scene = notification.object as? UIScene, scene !== window?.windowScene { return }
        if let other = notification.object as? UIWindow, other !== window { return }
        if notification.name == UIScene.willDeactivateNotification ||
           notification.name == UIWindow.didResignKeyNotification ||
           notification.name == .GCMouseDidDisconnect {
            release()
        } else if controller == nil { sendState() }
    }

    func sendState() {
        guard controller == nil || pointer.locked else { return }
        web.evaluateJavaScript("window.__reflexNativePointer?.({type:'state',available:\(available),locked:\(pointer.locked)})")
    }

    func capture() {
        guard controller == nil else {
            if pointer.locked { sendState() }
            return
        }
        guard available, let presenter = window?.rootViewController,
              presenter.presentedViewController == nil,
              let input = GCMouse.current?.mouseInput ?? GCMouse.mice().first?.mouseInput else {
            sendState()
            return
        }
        mouse = input
        let lock = CaptureController()
        lock.host = self
        lock.modalPresentationStyle = .overFullScreen
        lock.modalPresentationCapturesStatusBarAppearance = true
        lock.isModalInPresentation = true
        lock.view.backgroundColor = .clear
        controller = lock
        presenter.present(lock, animated: false)
        timeout = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(750))
            guard !Task.isCancelled, let self, !self.pointer.locked else { return }
            self.release()
        }
    }

    @objc fileprivate func checkLock() {
        guard let controller else { return }
        guard available, window?.windowScene?.pointerLockState?.isLocked == true else {
            if pointer.locked { release() }
            return
        }
        guard !pointer.locked, controller.view.window != nil, let mouse else { return }
        timeout?.cancel()
        controller.view.addSubview(web)
        web.frame = controller.view.bounds
        web.becomeFirstResponder()
        pointer.activate()
        sendState()
        mouse.mouseMovedHandler = { [weak self] _, dx, dy in self?.move(dx, dy, scrolling: false) }
        mouse.scroll.valueChangedHandler = { [weak self] _, dx, dy in self?.move(dx, dy, scrolling: true) }
        for (index, button) in [mouse.leftButton, mouse.middleButton, mouse.rightButton].enumerated() {
            button?.pressedChangedHandler = { [weak self] _, _, down in
                guard let self, self.pointer.change(button: index, down: down) else { return }
                self.flush()
                self.sendButton(index, down)
            }
        }
    }

    private func move(_ dx: Float, _ dy: Float, scrolling: Bool) {
        pointer.accumulate(dx, dy, scrolling: scrolling)
        guard pointer.locked, flushTask == nil else { return }
        // Bound WebKit IPC even on high polling rate gaming mice.
        flushTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(8))
            if !Task.isCancelled { self?.flush() }
        }
    }

    private func flush() {
        flushTask?.cancel()
        flushTask = nil
        let (motion, wheel) = pointer.drain()
        for (kind, delta) in [("move", motion), ("wheel", wheel)] where delta != .zero {
            web.evaluateJavaScript("window.__reflexNativePointer?.({type:'\(kind)',dx:\(delta.x),dy:\(delta.y)})")
        }
    }

    private func sendButton(_ index: Int, _ down: Bool) {
        web.evaluateJavaScript("window.__reflexNativePointer?.({type:'button',button:\(index),down:\(down)})")
    }

    func release() {
        guard let lock = controller else { return }
        controller = nil
        timeout?.cancel()
        flushTask?.cancel()
        flushTask = nil
        if pointer.locked, let mouse {
            mouse.mouseMovedHandler = nil
            mouse.scroll.valueChangedHandler = nil
            mouse.leftButton.pressedChangedHandler = nil
            mouse.middleButton?.pressedChangedHandler = nil
            mouse.rightButton?.pressedChangedHandler = nil
        }
        mouse = nil
        for button in pointer.release() { sendButton(button, false) }
        lock.host = nil
        lock.setNeedsUpdateOfPrefersPointerLocked()
        if web.superview !== self {
            addSubview(web)
            web.frame = bounds
        }
        if lock.presentingViewController != nil { lock.dismiss(animated: false) }
        sendState()
    }
}
