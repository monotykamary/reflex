import AppKit

// Drive the event handler directly. Never post a global shortcut or move
// the user's cursor during this test.
@MainActor
func exerciseCapture() {
    let input = StreamInputCapture()
    var keys = [String]()
    var released = 0
    var warped: CGPoint?
    input.bounds = { CGRect(x: -800, y: 100, width: 800, height: 500) }
    input.warp = { warped = $0 }
    input.onRelease = { released += 1; input.stop() }
    input.onKeyEvent = { type, _, code, mods in
        keys.append("\(type):\(code):\(mods.meta)")
    }
    @MainActor func key(_ code: CGKeyCode, _ flags: CGEventFlags, down: Bool = true) -> Bool {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!
        event.flags = flags
        return input.handle(type: down ? .keyDown : .keyUp, event: event) == nil
    }
    for code: CGKeyCode in [49, 12] {
        precondition(key(code, .maskCommand))
        precondition(key(code, [], down: false))
    }
    precondition(keys == ["keydown:Space:true", "keyup:Space:false", "keydown:KeyQ:true", "keyup:KeyQ:false"])
    precondition(!key(12, []))
    precondition(!key(53, [])) // Escape belongs to the remote app.
    let drag = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged,
                       mouseCursorPosition: CGPoint(x: -900, y: 710), mouseButton: .left)!
    precondition(input.handle(type: .leftMouseDragged, event: drag) != nil)
    precondition(warped == CGPoint(x: -800, y: 599) && drag.location == warped)
    precondition(key(6, [.maskControl, .maskAlternate]))
    precondition(released == 1 && keys.count == 4)
    input.bounds = { nil }
    precondition(!key(12, .maskCommand))
    precondition(released == 2)
    print("Stream shortcut routing, pointer bounds and release passed")
}
MainActor.assumeIsolated { exerciseCapture() }
