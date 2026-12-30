import Combine
import CoreGraphics
import Foundation

// Opt-in, strictly view-only observer for macOS TCC / System Permission dialogs.
// Watches CGWindowListCopyWindowInfo for UserNotificationCenter, CoreServicesUIAgent,
// and SecurityAgent while a local stream or supervised agent is active, deduplicates
// by kCGWindowNumber, and posts a view-only notice to Reflex's feed linking to
// `reflex://desktop/this-mac` with a clean "Dismiss" action.
// NEVER synthesizes clicks or keyboard input on OS security dialogs.

struct TCCDialogNotice: Equatable, Sendable {
    let windowNumber: Int
    let owner: String
    let title: String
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
            let rawTitle = (info[kCGWindowName as String] as? String ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let safeTitle = sanitizeTitle(rawTitle)
            notices.append(TCCDialogNotice(windowNumber: windowNumber, owner: owner, title: safeTitle))
        }
        return notices
    }

    /// Reads strictly non-sensitive window title metadata, collapsing whitespace and capping length.
    static func sanitizeTitle(_ raw: String) -> String {
        let collapsed = raw
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        if collapsed.count <= 120 { return collapsed }
        return String(collapsed.prefix(120)) + "…"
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
    }

    private func setEnabled(_ enabled: Bool) {
        pollTask?.cancel()
        pollTask = nil
        if !enabled {
            seenWindowIDs.removeAll()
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
        guard Settings.shared.watchMacPermissions else { return }
        guard await hasActiveSupervisedContext() else {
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

        let activeIDs = Set(notices.map(\.windowNumber))
        seenWindowIDs.formIntersection(activeIDs)

        for notice in notices where !seenWindowIDs.contains(notice.windowNumber) {
            seenWindowIDs.insert(notice.windowNumber)
            await postViewOnlyNotice(notice)
        }
    }

    private func hasActiveSupervisedContext() async -> Bool {
        let localAgentActive = Store.shared.state.agents.contains { agent in
            agent.machine.isEmpty && (agent.status == "working" || agent.status == "blocked")
        }
        if localAgentActive { return true }

        let now = Date()
        if now.timeIntervalSince(lastDesktopCheck) >= 6 {
            lastDesktopCheck = now
            if let desktops = await Client.local.desktops() {
                cachedLocalStreamLive = desktops.contains { desktop in
                    let phase = desktop.phase.lowercased()
                    let isLive = phase == "running" || phase == "live"
                    return desktop.local && (isLive || desktop.viewers > 0 || desktop.cua != nil)
                }
            } else {
                cachedLocalStreamLive = false
            }
        }
        return cachedLocalStreamLive
    }

    private func postViewOnlyNotice(_ notice: TCCDialogNotice) async {
        let hostName = Host.current().localizedName ?? ProcessInfo.processInfo.hostName
        let titleSuffix = notice.title.isEmpty ? notice.owner : "\(notice.owner): \(notice.title)"
        let title = "macOS permission dialog on \(hostName) — \(titleSuffix)"
        let body = """
        macOS is showing a system permission prompt (\(notice.owner)\(notice.title.isEmpty ? "" : " · \(notice.title)")) on \(hostName).
        This notice is view-only: open the desktop stream to review and respond directly on your Mac.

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
        _ = try? await URLSession.shared.data(for: req)
    }
}
