import Combine
import GameController
import SwiftUI

enum PaletteShortcut: String, CaseIterable {
    static let preference = "paletteShortcut"
    case doubleOption, commandK, commandShiftP

    var title: String {
        switch self {
        case .doubleOption: "Option twice"
        case .commandK: "⌘K"
        case .commandShiftP: "⌘⇧P"
        }
    }
}

/// A modifier-only gesture cannot be expressed as a UIKit key command.
/// Match the Mac's 350ms interval, rejecting repeats and Option chords.
struct DoubleOptionGesture {
    private var down = Set<GCKeyCode>()
    private var candidate = false
    private var firstTap: TimeInterval?

    mutating func update(_ key: GCKeyCode, pressed: Bool, at time: TimeInterval) -> Bool {
        let option = key == .leftAlt || key == .rightAlt
        if pressed {
            guard down.insert(key).inserted else { return false }
            candidate = option && down.count == 1
            if !candidate { firstTap = nil }
            return false
        }
        guard down.remove(key) != nil, option, candidate else { return false }
        candidate = false
        if let firstTap, time - firstTap < 0.35 {
            self.firstTap = nil
            return true
        }
        firstTap = time
        return false
    }
}

extension PostureGeometry {
    func hidesAgentComposer(keyboard: Bool, isPad: Bool, paletteAvailable: Bool) -> Bool {
        keyboard && paletteAvailable && ((isPad && !isSimulatedOverride) || posture == .unfoldedFlat)
    }

    func hidesAgentSearch(keyboard: Bool, isPad: Bool) -> Bool {
        guard keyboard else { return false }
        if isPad && !isSimulatedOverride { return containerSize.width > containerSize.height }
        return posture == .unfoldedFlat
    }
}

/// Tracks keyboard reconnects without changing any WebView URL or intercepting typing.
@MainActor
final class HardwareKeyboardPresence: ObservableObject {
    static let shared = HardwareKeyboardPresence()
    @Published private(set) var attached = false
    let doubleOption = PassthroughSubject<Void, Never>()
    let escape = PassthroughSubject<Void, Never>()
    private var notifications: AnyCancellable?
    private weak var input: GCKeyboardInput?
    private var gesture = DoubleOptionGesture()

    private init() {
        let center = NotificationCenter.default
        notifications = center.publisher(for: .GCKeyboardDidConnect)
            .merge(with: center.publisher(for: .GCKeyboardDidDisconnect),
                   center.publisher(for: UIApplication.didBecomeActiveNotification),
                   center.publisher(for: UIApplication.willResignActiveNotification))
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.reconnect() }
        reconnect()
    }

    private func reconnect() {
        input?.keyChangedHandler = nil
        gesture = DoubleOptionGesture()
        let keyboard = GCKeyboard.coalesced
        var present = keyboard != nil
        #if DEBUG && targetEnvironment(simulator)
        present = present || ProcessInfo.processInfo.arguments.contains("--e2e-hardware-keyboard")
        if ProcessInfo.processInfo.arguments.contains("--e2e-software-keyboard") { present = false }
        #endif
        if attached != present { attached = present }
        input = keyboard?.keyboardInput
        input?.keyChangedHandler = { [weak self] keyboard, _, key, pressed in
            let time = ProcessInfo.processInfo.systemUptime
            DispatchQueue.main.async {
                guard let self, self.input === keyboard,
                      UIApplication.shared.applicationState == .active else { return }
                if pressed && key == .escape { self.escape.send() }
                if self.gesture.update(key, pressed: pressed, at: time) {
                    self.doubleOption.send()
                }
            }
        }
    }

    #if DEBUG && targetEnvironment(simulator)
    func simulateDoubleOption() {
        var input = DoubleOptionGesture()
        for index in 0..<4 {
            if input.update(.leftAlt, pressed: index.isMultiple(of: 2), at: Double(index) * 0.05) {
                doubleOption.send()
            }
        }
    }
    #endif
}
