import AppKit
import ApplicationServices

enum MacControlAccess: Equatable {
    case none, limited, all

    static var current: Self {
        guard AXIsProcessTrusted() else { return .none }
        // Starting with 27.3 the legacy query can succeed for just one app.
        // Check scope without prompting for any additional permissions.
        if #available(macOS 27.3, *) {
            #if compiler(>=6.4.4)
            let key = kAXTrustedCheckOptionTargetBundleIdentifier as String
            return AXIsProcessTrustedWithOptions([key: kAXTrustedCheckTargetAllApplications] as CFDictionary)
                ? .all : .limited
            #else
            return .limited
            #endif
        }
        return .all
    }

    static var supportsAppSelection: Bool {
        if #available(macOS 27.3, *) { return true }
        return false
    }

    static var pane: String {
        if supportsAppSelection { return "System & App Protection Override" }
        if #available(macOS 27, *) { return "Device Control and Data Access" }
        return "Accessibility"
    }

    var detail: String {
        switch self {
        case .none: return "Allow ⌥⌥ and remote keyboard and mouse control in other apps."
        case .limited: return "Access is limited. Review which apps Reflex can control."
        case .all: return "Reflex can use ⌥⌥ and remote input across apps."
        }
    }

    var action: String { self == .none ? "Set Up…" : "Review…" }
}

// Double-tap Option, with nothing else pressed in between, opens the command
// bar. Global monitors need permission to receive events outside Reflex.

@MainActor
final class DoubleOption {
    private var lastTap: TimeInterval = 0
    private var optionDown = false
    private var dirty = false
    private var monitors: [Any] = []
    private let window: TimeInterval = 0.35
    private let action: () -> Void

    init(action: @escaping () -> Void) {
        self.action = action
    }

    /// Global monitors registered before Accessibility was granted stay deaf;
    /// register them again once it is.
    func restart() {
        monitors.forEach { NSEvent.removeMonitor($0) }
        monitors.removeAll()
        start()
    }

    func start() {
        let flags: (NSEvent) -> Void = { [weak self] e in self?.flags(e) }
        let key: (NSEvent) -> Void = { [weak self] _ in self?.dirty = true; self?.lastTap = 0 }
        monitors.append(NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged, handler: flags) as Any)
        monitors.append(NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: key) as Any)
        monitors.append(NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { e in flags(e); return e } as Any)
        monitors.append(NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in key(e); return e } as Any)
    }

    private func flags(_ e: NSEvent) {
        let mods = e.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let onlyOption = mods == .option
        if onlyOption && !optionDown {
            optionDown = true
            dirty = false
        } else if mods.isEmpty && optionDown {
            optionDown = false
            guard !dirty else { lastTap = 0; return }
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastTap < window {
                lastTap = 0
                action()
            } else {
                lastTap = now
            }
        } else if !mods.isEmpty && !onlyOption {
            dirty = true
            lastTap = 0
        }
    }
}
