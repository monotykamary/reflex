import UIKit

/// Keep physical keys paired by USB HID usage even when the character changes
/// between press and release (e.g. Shift released before the letter).
struct StreamKeyboard {
    private struct Key {
        let value: String
        let code: String
    }

    private static let modifiers: [(UIKeyModifierFlags, String, String)] = [
        (.control, "Control", "Control"), (.shift, "Shift", "Shift"),
        (.alternate, "Alt", "Alt"), (.command, "Meta", "Meta")
    ]
    private static let named = [
        40: "Enter", 41: "Escape", 42: "Backspace", 43: "Tab", 44: "Space",
        57: "CapsLock", 73: "Insert", 74: "Home", 75: "PageUp", 76: "Delete",
        77: "End", 78: "PageDown", 79: "ArrowRight", 80: "ArrowLeft",
        81: "ArrowDown", 82: "ArrowUp", 88: "NumpadEnter"
    ]
    private var held: [Int: Key] = [:]

    private static func translate(_ usage: Int, _ text: String) -> Key? {
        if (224...231).contains(usage) {
            let (_, value, code) = modifiers[(usage - 224) % 4]
            return Key(value: value, code: code + (usage < 228 ? "Left" : "Right"))
        }
        if let code = named[usage] {
            return Key(value: code == "Space" ? " " : code == "NumpadEnter" ? "Enter" : code, code: code)
        }
        if (58...69).contains(usage) {
            let fn = "F\(usage - 57)"
            return Key(value: fn, code: fn)
        }
        guard text.unicodeScalars.count == 1, let scalar = text.unicodeScalars.first,
              !CharacterSet.controlCharacters.contains(scalar) else { return nil }
        let code: String
        switch usage {
        case 4...29: code = "Key" + String(UnicodeScalar(65 + usage - 4)!)
        case 30...39: code = "Digit\((usage - 29) % 10)"
        default: code = "HID\(usage)"
        }
        return Key(value: text, code: code)
    }

    private func event(_ key: Key, down: Bool, repeating: Bool = false) -> KeyDeckOutputEvent {
        let codes = held.values.map(\.code)
        func has(_ prefix: String) -> Bool { codes.contains { $0.hasPrefix(prefix) } }
        return .desktopKey(type: down ? "keydown" : "keyup", key: key.value, code: key.code,
            mods: .init(meta: has("Meta"), ctrl: has("Control"), alt: has("Alt"),
                        shift: has("Shift"), isRepeat: repeating))
    }

    // iPadOS can deliver a modified click or shortcut without the preceding
    // modifier press, e.g. after focus moves to this window.
    mutating func sync(_ flags: UIKeyModifierFlags) -> [KeyDeckOutputEvent] {
        var events: [KeyDeckOutputEvent] = []
        for (index, modifier) in Self.modifiers.enumerated() {
            let left = 224 + index
            if flags.contains(modifier.0) {
                if held[left] == nil && held[left + 4] == nil {
                    events += press(left, text: "") ?? []
                }
            } else {
                events += release(left)
                events += release(left + 4)
            }
        }
        return events
    }

    mutating func press(_ usage: Int, text: String) -> [KeyDeckOutputEvent]? {
        if let key = held[usage] {
            return usage >= 224 ? [] : [event(key, down: true, repeating: true)]
        }
        guard let key = Self.translate(usage, text) else { return nil }
        held[usage] = key
        return [event(key, down: true)]
    }

    mutating func release(_ usage: Int) -> [KeyDeckOutputEvent] {
        guard let key = held.removeValue(forKey: usage) else { return [] }
        return [event(key, down: false)]
    }

    mutating func releaseAll() -> [KeyDeckOutputEvent] {
        // Release regular keys first, then modifiers.
        held.keys.sorted().flatMap { release($0) }
    }
}
