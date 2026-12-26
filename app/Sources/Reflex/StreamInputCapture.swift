import AppKit

/// Only active after a click in a writable desktop. Control-Option-Z
/// releases the mouse and keyboard without leaving the stream.
@MainActor
final class StreamInputCapture {
    struct Mods {
        var meta: Bool
        var ctrl: Bool
        var alt: Bool
        var shift: Bool
        var isRepeat: Bool
    }

    var onKeyEvent: ((_ type: String, _ key: String, _ code: String, _ mods: Mods) -> Void)?
    var warp: (CGPoint) -> Void = { CGWarpMouseCursorPosition($0) }
    var bounds: (() -> CGRect?)?
    var onRelease: (() -> Void)?
    var onExitFullscreenShortcut: (() -> Void)?
    private(set) var active = false

    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var swallowedCodes: Set<Int64> = []
    private var capsHeld = false

    func start() {
        guard tap == nil, AXIsProcessTrusted() else { return }
        let mask: CGEventMask = (1 << CGEventType.keyDown.rawValue)
            | (1 << CGEventType.keyUp.rawValue)
            | (1 << CGEventType.flagsChanged.rawValue)
            | (1 << CGEventType.mouseMoved.rawValue)
            | (1 << CGEventType.leftMouseDragged.rawValue)
            | (1 << CGEventType.rightMouseDragged.rawValue)
            | (1 << CGEventType.otherMouseDragged.rawValue)
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        guard let port = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .defaultTap,
            eventsOfInterest: mask,
            callback: { _, type, event, refcon in
                guard let refcon else { return Unmanaged.passUnretained(event) }
                let me = Unmanaged<StreamInputCapture>.fromOpaque(refcon).takeUnretainedValue()
                return me.handle(type: type, event: event)
            },
            userInfo: refcon
        ) else {
            active = false
            return
        }
        let src = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), src, .commonModes)
        CGEvent.tapEnable(tap: port, enable: true)
        tap = port
        source = src
        active = true
    }

    func stop() {
        swallowedCodes.removeAll()
        capsHeld = false
        if let port = tap {
            CGEvent.tapEnable(tap: port, enable: false)
            CFMachPortInvalidate(port)
            tap = nil
        }
        if let src = source {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), src, .commonModes)
            source = nil
        }
        active = false
    }

    func handle(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
        guard type != .tapDisabledByTimeout, type != .tapDisabledByUserInput,
              let rect = bounds?(), !rect.isEmpty else {
            onRelease?()
            return Unmanaged.passUnretained(event)
        }
        switch type {
        case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
            let p = event.location
            let clamped = CGPoint(x: min(max(p.x, rect.minX), rect.maxX - 1),
                                  y: min(max(p.y, rect.minY), rect.maxY - 1))
            if clamped != p {
                event.location = clamped
                warp(clamped)
            }
            return Unmanaged.passUnretained(event)
        default: break
        }

        let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
        let flags = event.flags
        let cmd = flags.contains(.maskCommand)
        let ctrl = flags.contains(.maskControl)
        let alt = flags.contains(.maskAlternate)
        let shift = flags.contains(.maskShift)
        let isRepeat = event.getIntegerValueField(.keyboardEventAutorepeat) != 0

        if type == .keyDown && keyCode == 6 && ctrl && alt && !cmd && !shift {
            onRelease?()
            return nil
        }

        // Unswallowable local escape hatch: Ctrl+Option+Cmd+F exits fullscreen.
        if type == .keyDown && keyCode == 3 && cmd && ctrl && alt {
            onExitFullscreenShortcut?()
            return nil
        }

        // CapsLock hold-and-release (keyCode 57): forward cleanly as discrete keydown/keyup.
        if type == .flagsChanged && keyCode == 57 {
            let down = flags.contains(.maskAlphaShift)
            if down != capsHeld {
                capsHeld = down
                let mods = Mods(meta: cmd, ctrl: ctrl, alt: alt, shift: shift, isRepeat: false)
                onKeyEvent?(down ? "keydown" : "keyup", "CapsLock", "CapsLock", mods)
            }
            return nil
        }

        guard type == .keyDown || type == .keyUp else {
            return Unmanaged.passUnretained(event)
        }

        // Forward only shortcuts AppKit or WindowServer would take. Leave
        // text entry, keyboard layouts, IME and clipboard paste to WebKit.
        guard let (key, code) = Self.mapKey(keyCode) else {
            return Unmanaged.passUnretained(event)
        }
        if type == .keyDown {
            let systemShortcut = cmd || (ctrl && (123...126).contains(keyCode))
                || (alt && keyCode == 49)
            guard systemShortcut else { return Unmanaged.passUnretained(event) }
            swallowedCodes.insert(keyCode)
        } else if swallowedCodes.remove(keyCode) == nil {
            return Unmanaged.passUnretained(event)
        }
        let mods = Mods(meta: cmd, ctrl: ctrl, alt: alt, shift: shift, isRepeat: isRepeat)
        onKeyEvent?(type == .keyDown ? "keydown" : "keyup", key, code, mods)
        return nil
    }

    private static func mapKey(_ keyCode: Int64) -> (String, String)? {
        switch keyCode {
        case 49: return (" ", "Space")
        case 48: return ("Tab", "Tab")
        case 50: return ("`", "Backquote")
        case 34: return ("i", "KeyI")
        case 43: return (",", "Comma")
        case 4: return ("h", "KeyH")
        case 46: return ("m", "KeyM")
        case 12: return ("q", "KeyQ")
        case 13: return ("w", "KeyW")
        case 123: return ("ArrowLeft", "ArrowLeft")
        case 124: return ("ArrowRight", "ArrowRight")
        case 125: return ("ArrowDown", "ArrowDown")
        case 126: return ("ArrowUp", "ArrowUp")
        default: return nil
        }
    }
}
