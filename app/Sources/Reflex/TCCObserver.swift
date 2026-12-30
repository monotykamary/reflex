import Combine
import CoreGraphics
import Foundation
import ReflexShared

// Opt-in, strictly view-only, owner-only observer for macOS TCC / System Permission dialogs.
// Watches CGWindowListCopyWindowInfo for UserNotificationCenter, CoreServicesUIAgent,
// and SecurityAgent ONLY while a supervised local desktop stream (`phase == "running"` /
// active remote viewer) is live. Defaults to owner-only metadata (never leaks window titles
// into feed posts), rechecks opt-in state after async awaits, and marks a dialog seen ONLY
// after receiving a confirmed HTTP 2xx response from `/api/feed/post`.
// NEVER synthesizes clicks or keyboard input on OS security dialogs.

struct TCCDialogNotice: Equatable, Sendable {
    let windowNumber: Int
    let owner: String
}

enum TCCWindowClassifier {
    static let watchedOwners: Set<String> = [
        "UserNotificationCenter",
        "CoreServicesUIAgent",
        "SecurityAgent",
    ]

    static func extractNotices(from windowList: [[String: Any]]) -> [TCCDialogNotice] {
        var notices: [TCCDialogNotice] = []
        for info in windowList {
            guard let owner = info[kCGWindowOwnerName as String] as? String,
                  watchedOwners.contains(owner) else { continue }
            guard let windowNumber = (info[kCGWindowNumber as String] as? NSNumber)?.intValue,
                  windowNumber > 0 else { continue }
            if let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue, layer < 0 {
                continue
            }
            if let boundsDict = info[kCGWindowBounds as String] as? NSDictionary {
                var rect = CGRect.zero
                if CGRectMakeWithDictionaryRepresentation(boundsDict, &rect) {
                    if rect.width < 120 || rect.height < 60 { continue }
                }
            }
            // Owner-only metadata: intentionally do NOT read or forward kCGWindowName (window titles).
            notices.append(TCCDialogNotice(windowNumber: windowNumber, owner: owner))
        }
        return notices
    }

    static func isSupervisedLocalDesktop(_ desktop: DesktopInfo) -> Bool {
        guard desktop.local else { return false }
        let phase = desktop.phase.lowercased()
        return phase == "running" || phase == "live" || desktop.viewers > 0
    }
}

@MainActor
final class TCCObserver {
    static let shared = TCCObserver()

    private var settingSub: AnyCancellable?
    private var pollTask: Task<Void, Never>?
    private var seenWindowIDs: Set<Int> = []
    private var lastDesktopCheck = Date.distantPast
    private var cachedLocalStreamLive = false

    private init() {}

    func start() {
        stop()
        settingSub = Settings.shared.$watchMacPermissions
            .removeDuplicates()
            .sink { [weak self] enabled in
                Task { @MainActor in
                    self?.setEnabled(enabled)
                }
            }
        setEnabled(Settings.shared.watchMacPermissions)
    }

    func stop() {
        settingSub?.cancel()
        settingSub = nil
        pollTask?.cancel()
        pollTask = nil
        seenWindowIDs.removeAll()
        cachedLocalStreamLive = false
    }

    private func setEnabled(_ enabled: Bool) {
        pollTask?.cancel()
        pollTask = nil
        if !enabled {
            seenWindowIDs.removeAll()
            cachedLocalStreamLive = false
            return
        }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.tick()
                try? await Task.sleep(for: .milliseconds(2500))
            }
        }
    }

    private func tick() async {
        guard !Task.isCancelled, Settings.shared.watchMacPermissions else {
            seenWindowIDs.removeAll()
            return
        }
        guard await hasActiveSupervisedDesktop() else {
            seenWindowIDs.removeAll()
            return
        }
        // Recheck opt-in setting after async desktop lookup.
        guard !Task.isCancelled, Settings.shared.watchMacPermissions else {
            seenWindowIDs.removeAll()
            return
        }

        let notices = await Blocking.run { () -> [TCCDialogNotice] in
            let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
            guard let raw = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
                return []
            }
            return TCCWindowClassifier.extractNotices(from: raw)
        }

        // Recheck opt-in setting after WindowServer inspection before posting.
        guard !Task.isCancelled, Settings.shared.watchMacPermissions else {
            seenWindowIDs.removeAll()
            return
        }

        let activeIDs = Set(notices.map(\.windowNumber))
        seenWindowIDs.formIntersection(activeIDs)

        for notice in notices where !seenWindowIDs.contains(notice.windowNumber) {
            guard !Task.isCancelled, Settings.shared.watchMacPermissions else {
                seenWindowIDs.removeAll()
                return
            }
            // Only mark as seen after receiving a confirmed HTTP 2xx response from /api/feed/post.
            if await postViewOnlyNotice(notice) {
                seenWindowIDs.insert(notice.windowNumber)
            }
        }
    }

    /// Requires an actual supervised local desktop (`phase == "running"` / `"live"` or active remote viewer),
    /// never merely a working local terminal agent.
    private func hasActiveSupervisedDesktop() async -> Bool {
        let now = Date()
        if now.timeIntervalSince(lastDesktopCheck) >= 6 {
            lastDesktopCheck = now
            if let desktops = await Client.local.desktops() {
                cachedLocalStreamLive = desktops.contains(where: TCCWindowClassifier.isSupervisedLocalDesktop)
            } else {
                cachedLocalStreamLive = false
            }
        }
        return cachedLocalStreamLive
    }

    private func postViewOnlyNotice(_ notice: TCCDialogNotice) async -> Bool {
        guard !Task.isCancelled, Settings.shared.watchMacPermissions else { return false }
        let hostName = Host.current().localizedName ?? ProcessInfo.processInfo.hostName
        let title = "macOS permission dialog on \(hostName) — \(notice.owner)"
        let body = """
        macOS is showing a system permission prompt (\(notice.owner)) on \(hostName).
        This notice is owner-only and view-only: open the desktop stream to review and respond directly on your Mac.

        Open desktop: reflex://desktop/this-mac
        """
        let payload: [String: Any] = [
            "kind": "update",
            "authorName": "macOS Permissions",
            "authorKind": "system",
            "machine": "",
            "title": title,
            "body": body,
            "mentions": ["user"],
            "tags": ["tcc", "permission", "desktop:this-mac"],
            "options": [
                [
                    "key": "dismiss",
                    "label": "Dismiss",
                    "detail": "Mark this view-only macOS permission notice as seen",
                ]
            ],
        ]
        let req = Client.local.request("/api/feed/post", body: payload, timeout: 8)
        guard let (_, resp) = try? await URLSession.shared.data(for: req),
              let http = resp as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            return false
        }
        return true
    }
}
