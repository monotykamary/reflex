#if DEBUG
import GameController
import SwiftUI
import UIKit

struct StreamInputSurface: UIViewRepresentable {
    enum Mode { case relative, direct, deck }

    let remote: RemoteDesktopState
    let canvasSize: CGSize
    let mode: Mode
    var onContact: (CGPoint?) -> Void = { _ in }

    func makeUIView(context: Context) -> StreamInputView {
        StreamInputView(input: self)
    }

    func updateUIView(_ view: StreamInputView, context: Context) {
        let enabled = context.environment.isEnabled
        if view.input.mode != mode || view.input.canvasSize != canvasSize ||
            (view.isUserInteractionEnabled && !enabled) { view.reset() }
        if !enabled && view.isFirstResponder { _ = view.resignFirstResponder() }
        view.isUserInteractionEnabled = enabled
        view.input = self
    }

    static func dismantleUIView(_ view: StreamInputView, coordinator: ()) {
        view.reset()
    }
}

final class StreamInputView: UIView {
    var input: StreamInputSurface
    private var remote: RemoteDesktopState { input.remote }
    override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }
    private var hold: DispatchWorkItem?
    private weak var finger: UITouch?
    private weak var mouse: UITouch?
    private var button: Int?
    private var start = CGPoint.zero
    private var last = CGPoint.zero
    private var timestamp: TimeInterval = 0
    private var moved = false
    private var pinching = false
    private var keyboard = StreamKeyboard()

    // A plain responder accepts hardware presses without requesting a software
    // keyboard. Never steal focus from a local editor during a SwiftUI update.
    override var canBecomeFirstResponder: Bool { isUserInteractionEnabled && input.mode != .deck }

    override func willMove(toWindow newWindow: UIWindow?) {
        if let window {
            NotificationCenter.default.removeObserver(self, name: UIWindow.didResignKeyNotification, object: window)
        }
        if let newWindow {
            NotificationCenter.default.addObserver(self, selector: #selector(reset),
                name: UIWindow.didResignKeyNotification, object: newWindow)
        }
        super.willMove(toWindow: newWindow)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { reset() }
        else if canBecomeFirstResponder { becomeFirstResponder() }
    }

    override func resignFirstResponder() -> Bool {
        releaseKeys()
        return super.resignFirstResponder()
    }

    @objc private func releaseKeys() {
        let events = keyboard.releaseAll()
        events.forEach(remote.handleKeyDeckOutput)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var unhandled = Set<UIPress>()
        // UIKit may batch a modifier with the key it modifies.
        for press in presses.sorted(by: { ($0.key?.keyCode.rawValue ?? 0) > ($1.key?.keyCode.rawValue ?? 0) }) {
            guard let key = press.key else { unhandled.insert(press); continue }
            let usage = key.keyCode.rawValue
            if usage < 224 {
                keyboard.sync(key.modifierFlags).forEach(remote.handleKeyDeckOutput)
            }
            let shortcut = !key.modifierFlags.intersection([.command, .control]).isEmpty
            let text = shortcut ? key.charactersIgnoringModifiers : key.characters
            guard let events = keyboard.press(usage, text: text) else {
                unhandled.insert(press)
                continue
            }
            events.forEach(remote.handleKeyDeckOutput)
        }
        if !unhandled.isEmpty { super.pressesBegan(unhandled, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var unhandled = Set<UIPress>()
        for press in presses.sorted(by: { ($0.key?.keyCode.rawValue ?? 0) < ($1.key?.keyCode.rawValue ?? 0) }) {
            guard let key = press.key else { unhandled.insert(press); continue }
            let events = keyboard.release(key.keyCode.rawValue)
            if events.isEmpty { unhandled.insert(press) }
            events.forEach(remote.handleKeyDeckOutput)
        }
        if !unhandled.isEmpty { super.pressesEnded(unhandled, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        releaseKeys()
        super.pressesCancelled(presses, with: event)
    }

    init(input: StreamInputSurface) {
        self.input = input
        super.init(frame: .zero)
        isMultipleTouchEnabled = true
        backgroundColor = .clear

        // iPad mouse clicks are indirect touches. A two-finger trackpad
        // scroll is a *zero* touch pan, separate from all touchscreen pans.
        let scroll = UIPanGestureRecognizer(target: self, action: #selector(wheel))
        scroll.allowedScrollTypesMask = .all
        scroll.allowedTouchTypes = []
        scroll.cancelsTouchesInView = false
        addGestureRecognizer(scroll)
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hover)))

        let secondary = UITapGestureRecognizer(target: self, action: #selector(rightClick))
        secondary.numberOfTouchesRequired = 2
        let pan = UIPanGestureRecognizer(target: self, action: #selector(fingerScroll))
        pan.minimumNumberOfTouches = 2
        pan.maximumNumberOfTouches = 2
        let swipe = UIPanGestureRecognizer(target: self, action: #selector(threeFingerSwipe))
        swipe.minimumNumberOfTouches = 3
        swipe.maximumNumberOfTouches = 3
        for gesture in [secondary, pan, swipe] {
            gesture.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
            addGestureRecognizer(gesture)
        }
        if input.mode != .deck {
            let pinch = UIPinchGestureRecognizer(target: self, action: #selector(zoom))
            pinch.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
            addGestureRecognizer(pinch)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(releaseKeys),
            name: .GCKeyboardDidDisconnect, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(reset),
            name: .GCMouseDidDisconnect, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(reset),
            name: UIApplication.willResignActiveNotification, object: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    static func domButton(_ mask: UIEvent.ButtonMask) -> Int? {
        // Control-primary remains a modified primary click. macOS handles
        // it, and apps that distinguish it from a secondary click still can.
        if mask.contains(.secondary) { return 2 }
        if mask.contains(UIEvent.ButtonMask(rawValue: 4)) { return 1 }
        return mask.isEmpty || mask.contains(.primary) ? 0 : nil
    }

    func position(_ pt: CGPoint) -> CGPoint? {
        guard input.mode != .deck else { return nil }
        let scale = max(1, remote.zoomScale)
        return CGPoint(
            x: 0.5 + (pt.x - bounds.midX - remote.panOffset.width) / (max(1, bounds.width) * scale),
            y: 0.5 + (pt.y - bounds.midY - remote.panOffset.height) / (max(1, bounds.height) * scale)
        )
    }

    @objc func reset() {
        releaseKeys()
        resetPointer()
    }

    private func resetPointer() {
        hold?.cancel()
        hold = nil
        if button != nil || remote.isDragLocked { remote.cancelPointer() }
        mouse = nil
        finger = nil
        button = nil
        pinching = false
    }

    @objc private func hover(_ gesture: UIHoverGestureRecognizer) {
        guard input.mode != .deck, mouse == nil, finger == nil, !remote.isDragLocked,
              gesture.state == .began || gesture.state == .changed else { return }
        remote.pointer("move", at: position(gesture.location(in: self)))
    }

    @objc private func wheel(_ gesture: UIPanGestureRecognizer) {
        guard gesture.numberOfTouches == 0, finger == nil, !pinching else { return }
        let t = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        guard t != .zero else { return }
        // UIKit reports content travel and already applies the system natural
        // scrolling preference. DOM WheelEvent reports travel in the other direction.
        remote.pointer("wheel", at: position(gesture.location(in: self)),
            scroll: CGPoint(x: -t.x, y: -t.y))
    }

    @objc private func zoom(_ gesture: UIPinchGestureRecognizer) {
        guard mouse == nil else { return }
        pinching = gesture.state == .began || gesture.state == .changed
        if pinching {
            remote.zoomScale = min(4, max(1, remote.zoomScale * gesture.scale))
            gesture.scale = 1
        } else if remote.zoomScale < 1.05 {
            remote.resetZoom()
        }
    }

    @objc private func rightClick() {
        if mouse == nil { remote.sendClick(rightClick: true) }
    }

    @objc private func fingerScroll(_ gesture: UIPanGestureRecognizer) {
        guard mouse == nil, !pinching else { return }
        let t = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        remote.sendScroll(dx: -t.x, dy: -t.y)
    }

    @objc private func threeFingerSwipe(_ gesture: UIPanGestureRecognizer) {
        guard mouse == nil, gesture.state == .ended else { return }
        let t = gesture.translation(in: self)
        guard max(abs(t.x), abs(t.y)) > 25 else { return }
        remote.sendThreeFingerGesture(abs(t.y) > abs(t.x)
            ? (t.y < 0 ? "up" : "down") : (t.x < 0 ? "left" : "right"))
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard mouse == nil else { return }
        if canBecomeFirstResponder && !isFirstResponder { becomeFirstResponder() }
        if let indirect = touches.first(where: { $0.type == .indirectPointer }) {
            guard let code = Self.domButton(event?.buttonMask ?? []) else { return }
            resetPointer()
            if isFirstResponder, let event {
                keyboard.sync(event.modifierFlags).forEach(remote.handleKeyDeckOutput)
            }
            input.onContact(nil)
            mouse = indirect
            button = code
            last = indirect.location(in: self)
            remote.pointer("down", at: position(last), button: code)
            return
        }
        guard event?.touches(for: self)?.count == 1, let touch = touches.first else {
            // Never turn the last finger of a scroll/pinch into a left click.
            resetPointer()
            input.onContact(nil)
            return
        }
        finger = touch
        start = touch.location(in: self)
        last = start
        timestamp = touch.timestamp
        moved = false
        input.onContact(start)
        if input.mode == .direct && touch.type != .pencil {
            // Wait for movement or lift. A second finger may start a pinch or
            // scroll, which must not send a stray primary click.
            return
        }
        if touch.type == .pencil && input.mode != .deck {
            button = 0
            remote.pointer("down", at: position(start))
        } else {
            let work = DispatchWorkItem { [weak self, weak touch] in
                guard let self, let touch, self.finger === touch, !self.moved else { return }
                self.moved = true
                self.remote.engageDragLock()
            }
            hold = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = mouse ?? finger, touches.contains(touch) else { return }
        let pt = touch.location(in: self)
        defer { last = pt; timestamp = touch.timestamp }
        if mouse == nil { input.onContact(pt) }
        if input.mode == .direct && button == nil {
            guard hypot(pt.x - start.x, pt.y - start.y) > 4 else { return }
            button = 0
            remote.pointer("down", at: position(start))
        }
        if button != nil && input.mode != .deck {
            remote.pointer("move", at: position(pt))
            return
        }
        if hypot(pt.x - start.x, pt.y - start.y) > 6 {
            moved = true
            hold?.cancel()
        }
        let delta = CGSize(width: pt.x - last.x, height: pt.y - last.y)
        let speed = hypot(delta.width, delta.height) / max(0.004, touch.timestamp - timestamp)
        remote.moveCursorRelative(delta: delta, velocity: speed, canvasSize: input.canvasSize)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = mouse ?? finger, touches.contains(touch) else { return }
        hold?.cancel()
        hold = nil
        input.onContact(nil)
        if let button {
            remote.pointer("up", at: position(touch.location(in: self)), button: button)
        } else if input.mode == .direct {
            remote.pointer("down", at: position(start))
            remote.pointer("up", at: position(start))
        } else if !moved {
            remote.sendClick()
        }
        mouse = nil
        finger = nil
        button = nil
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = mouse ?? finger, touches.contains(touch) else { return }
        resetPointer()
        input.onContact(nil)
    }
}
#endif
