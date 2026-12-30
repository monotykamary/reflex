import Foundation
import ReflexShared
import UserNotifications

// Real actionable lock-screen notifications (`REFLEX_APPROVAL`), deep-link parser,
// revision deduplication, and authenticated host-confirmed action execution.
//
// Delivery model: Reflex schedules local `UNNotificationRequest`s while the app is
// connected/active (via `/ws/state` and REST polling). There is no APNs push relay
// server. Expiry is only enforced locally when an explicit server-provided `expiresAtMs`
// is attached; otherwise the paired daemon authoritatively decides staleness on
// `/api/answer` or `/api/desktops/control`.

public enum ReflexNotificationIdentifiers {
    public static let approvalCategory = "REFLEX_APPROVAL"
    public static let actionShowMe = "SHOW_ME"
    public static let actionDeny = "DENY"
    public static let actionApprove = "APPROVE"
}

public enum ReflexDeepLink: Equatable, Sendable {
    case approval(id: String, pane: String?, machine: String?, mode: String?)
    case desktop(id: String)

    public static func parse(_ url: URL) -> ReflexDeepLink? {
        guard let scheme = url.scheme?.lowercased(), scheme == "reflex",
              let host = url.host?.lowercased() else { return nil }
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let rawPath = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let id = rawPath.removingPercentEncoding ?? rawPath
        guard !id.isEmpty else { return nil }

        switch host {
        case "approval":
            let queryItems = components?.queryItems ?? []
            func query(_ name: String) -> String? {
                let value = queryItems.first(where: { $0.name == name })?.value
                return (value?.isEmpty == false) ? value : nil
            }
            return .approval(
                id: id,
                pane: query("pane"),
                machine: query("machine"),
                mode: query("mode")
            )
        case "desktop":
            return .desktop(id: id)
        default:
            return nil
        }
    }

    public var url: URL? {
        var comps = URLComponents()
        comps.scheme = "reflex"
        switch self {
        case .approval(let id, let pane, let machine, let mode):
            comps.host = "approval"
            comps.path = "/" + id
            var items: [URLQueryItem] = []
            if let pane, !pane.isEmpty { items.append(URLQueryItem(name: "pane", value: pane)) }
            if let machine, !machine.isEmpty { items.append(URLQueryItem(name: "machine", value: machine)) }
            if let mode, !mode.isEmpty { items.append(URLQueryItem(name: "mode", value: mode)) }
            if !items.isEmpty { comps.queryItems = items }
        case .desktop(let id):
            comps.host = "desktop"
            comps.path = "/" + id
        }
        return comps.url
    }
}

public enum ReflexApprovalSource: String, Codable, Equatable, Sendable {
    case inbox = "inbox"
    case desktopCUA = "desktop_cua"
}

public struct ReflexApprovalNotificationPayload: Equatable, Sendable {
    public let source: ReflexApprovalSource
    public let requestId: String
    public let itemId: Int?
    public let pane: String
    public let machine: String
    public let title: String
    public let body: String
    public let approveKey: String
    public let denyKey: String
    public let revision: String
    public let expiresAtMs: Int?

    public init(
        source: ReflexApprovalSource,
        requestId: String,
        itemId: Int?,
        pane: String,
        machine: String,
        title: String,
        body: String,
        approveKey: String,
        denyKey: String,
        revision: String,
        expiresAtMs: Int?
    ) {
        self.source = source
        self.requestId = requestId
        self.itemId = itemId
        self.pane = pane
        self.machine = machine
        self.title = title
        self.body = body
        self.approveKey = approveKey
        self.denyKey = denyKey
        self.revision = revision
        self.expiresAtMs = expiresAtMs
    }

    public var deduplicationKey: String {
        "\(source.rawValue):\(requestId)"
    }

    public var notificationIdentifier: String {
        "reflex.approval.\(source.rawValue).\(requestId)"
    }

    public var deepLink: ReflexDeepLink {
        switch source {
        case .inbox:
            return .approval(
                id: requestId,
                pane: pane.isEmpty ? nil : pane,
                machine: machine.isEmpty ? nil : machine,
                mode: "show"
            )
        case .desktopCUA:
            if !machine.isEmpty {
                return .desktop(id: machine)
            }
            return .approval(id: requestId, pane: nil, machine: nil, mode: "show")
        }
    }

    public func userInfo() -> [AnyHashable: Any] {
        var info: [AnyHashable: Any] = [
            "source": source.rawValue,
            "requestId": requestId,
            "pane": pane,
            "machine": machine,
            "approveKey": approveKey,
            "denyKey": denyKey,
            "revision": revision,
        ]
        if let itemId { info["itemId"] = itemId }
        if let expiresAtMs { info["expiresAtMs"] = expiresAtMs }
        if let link = deepLink.url?.absoluteString { info["deepLink"] = link }
        return info
    }

    public static func from(userInfo: [AnyHashable: Any]) -> ReflexApprovalNotificationPayload? {
        guard let rawSource = userInfo["source"] as? String,
              let source = ReflexApprovalSource(rawValue: rawSource),
              let requestId = userInfo["requestId"] as? String,
              !requestId.isEmpty else { return nil }
        let itemId = (userInfo["itemId"] as? Int)
            ?? (userInfo["itemId"] as? NSNumber)?.intValue
            ?? Int(requestId)
        let pane = userInfo["pane"] as? String ?? ""
        let machine = userInfo["machine"] as? String ?? ""
        let approveKey = userInfo["approveKey"] as? String ?? "1"
        let denyKey = userInfo["denyKey"] as? String ?? "n"
        let revision = userInfo["revision"] as? String ?? ""
        let expiresAtMs = (userInfo["expiresAtMs"] as? Int)
            ?? (userInfo["expiresAtMs"] as? NSNumber)?.intValue
        return ReflexApprovalNotificationPayload(
            source: source,
            requestId: requestId,
            itemId: source == .inbox ? itemId : nil,
            pane: pane,
            machine: machine,
            title: "",
            body: "",
            approveKey: approveKey,
            denyKey: denyKey,
            revision: revision,
            expiresAtMs: expiresAtMs
        )
    }

    /// Maps an actionable inbox permission / blocking prompt into a notification payload.
    /// Does not synthesize an artificial client-side TTL; only an explicit server-provided
    /// `expiresAtMs` causes local pre-dispatch expiry rejection.
    public static func from(item: ItemInfo, expiresAtMs: Int? = nil) -> ReflexApprovalNotificationPayload? {
        guard item.isActionableAsk || item.isLivePrompt else { return nil }
        let machine = PaneAddress.machine(of: item.pane)
        let (approveKey, denyKey) = resolveOptionKeys(item.options)
        let optionSignature = item.options.map { "\($0.key)=\($0.label)" }.joined(separator: "|")
        let revision = "\(item.at):\(item.title.count):\(item.body.count):\(optionSignature)"
        let title = item.agent.isEmpty ? (item.title.isEmpty ? "Agent needs approval" : item.title) : "\(item.agent) needs input"
        let body = item.body.isEmpty ? item.title : item.body
        return ReflexApprovalNotificationPayload(
            source: .inbox,
            requestId: String(item.id),
            itemId: item.id,
            pane: item.pane,
            machine: machine,
            title: title,
            body: body,
            approveKey: approveKey,
            denyKey: denyKey,
            revision: revision,
            expiresAtMs: expiresAtMs
        )
    }

    /// Maps a pending CUA desktop control request into a notification payload.
    /// Does not synthesize an artificial client-side TTL; staleness is checked by the daemon
    /// unless an explicit server-provided `expiresAtMs` is present.
    public static func from(desktop: DesktopInfo, expiresAtMs: Int? = nil) -> ReflexApprovalNotificationPayload? {
        guard let cua = desktop.cua else { return nil }
        let state = cua.state.lowercased()
        guard state == "pending" || state == "asking" else { return nil }
        let revision = "\(cua.id):\(state):\(cua.tool):\(cua.controller)"
        let toolText = cua.tool.isEmpty ? "desktop control" : cua.tool
        let title = "\(desktop.name): Approve agent control?"
        let body = "\(cua.controller.isEmpty ? "An agent" : cua.controller) requested \(toolText)."
        return ReflexApprovalNotificationPayload(
            source: .desktopCUA,
            requestId: cua.id,
            itemId: nil,
            pane: "",
            machine: desktop.id,
            title: title,
            body: body,
            approveKey: "approve",
            denyKey: "stop",
            revision: revision,
            expiresAtMs: expiresAtMs
        )
    }

    public static func resolveOptionKeys(_ options: [OptionInfo]) -> (approve: String, deny: String) {
        let approveKeywords = ["allow", "approve", "yes", "confirm", "continue", "run", "accept", "ok"]
        let denyKeywords = ["deny", "reject", "no", "cancel", "stop", "block", "decline"]

        let approveOption = options.first { opt in
            let lower = opt.label.lowercased()
            return approveKeywords.contains { lower.contains($0) }
        } ?? options.first

        let denyOption = options.first { opt in
            let lower = opt.label.lowercased()
            return denyKeywords.contains { lower.contains($0) }
        } ?? (options.count >= 2 ? options.last : nil)

        return (approveOption?.key ?? "1", denyOption?.key ?? "n")
    }
}

/// Deduplicates local notifications by `(itemKey, revision)` so polls never re-alert
/// the same prompt while genuine updates or new prompts alert immediately.
public struct NotificationDeduplicator: Equatable, Sendable {
    public private(set) var seenRevisions: [String: String] = [:]

    public init() {}

    public mutating func shouldNotify(key: String, revision: String) -> Bool {
        if seenRevisions[key] == revision {
            return false
        }
        seenRevisions[key] = revision
        return true
    }

    /// Removes keys that are no longer active and returns the pruned keys.
    @discardableResult
    public mutating func prune(keeping activeKeys: Set<String>) -> [String] {
        let stale = seenRevisions.keys.filter { !activeKeys.contains($0) }
        for key in stale {
            seenRevisions.removeValue(forKey: key)
        }
        return stale
    }
}

public enum ReflexApprovalActionResult: Equatable, Sendable {
    case openedDeepLink(ReflexDeepLink)
    case confirmed(action: String, requestId: String)
    case expired(requestId: String)
    case failed(action: String, reason: String)
}

public protocol ReflexApprovalDaemonDispatching: Sendable {
    func answerInbox(item: Int, pane: String, key: String) async -> Bool
    func controlDesktop(machine: String, id: String, action: String) async -> Bool
}

public struct LiveReflexApprovalDispatcher: ReflexApprovalDaemonDispatching {
    private let baseURL: URL
    private let token: String

    public init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
    }

    public func answerInbox(item: Int, pane: String, key: String) async -> Bool {
        let client = ReflexAPIClient(base: baseURL, token: token)
        return await client.answer(item: item, pane: pane, key: key)
    }

    public func controlDesktop(machine: String, id: String, action: String) async -> Bool {
        let client = ReflexAPIClient(base: baseURL, token: token)
        return await client.desktopControl(machine, id: id, action: action)
    }
}

/// Pure, testable router for `SHOW_ME`, `DENY`, and `APPROVE` notification actions.
public enum ReflexApprovalActionHandler {
    public static func makeApprovalCategory() -> UNNotificationCategory {
        let showMe = UNNotificationAction(
            identifier: ReflexNotificationIdentifiers.actionShowMe,
            title: "Show Me",
            options: [.foreground]
        )
        let deny = UNNotificationAction(
            identifier: ReflexNotificationIdentifiers.actionDeny,
            title: "Deny",
            options: [.destructive, .authenticationRequired]
        )
        let approve = UNNotificationAction(
            identifier: ReflexNotificationIdentifiers.actionApprove,
            title: "Approve",
            options: [.authenticationRequired]
        )
        return UNNotificationCategory(
            identifier: ReflexNotificationIdentifiers.approvalCategory,
            actions: [showMe, deny, approve],
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
    }

    public static func execute(
        actionIdentifier: String,
        payload: ReflexApprovalNotificationPayload,
        dispatcher: (any ReflexApprovalDaemonDispatching)?,
        nowMs: Int = Int(Date().timeIntervalSince1970 * 1000)
    ) async -> ReflexApprovalActionResult {
        switch actionIdentifier {
        case ReflexNotificationIdentifiers.actionShowMe, UNNotificationDefaultActionIdentifier:
            return .openedDeepLink(payload.deepLink)

        case ReflexNotificationIdentifiers.actionApprove:
            if let expiresAtMs = payload.expiresAtMs, nowMs > expiresAtMs {
                return .expired(requestId: payload.requestId)
            }
            guard let dispatcher else {
                return .failed(action: ReflexNotificationIdentifiers.actionApprove, reason: "No paired Mac connection")
            }
            let confirmed: Bool
            switch payload.source {
            case .inbox:
                guard let itemId = payload.itemId else {
                    return .failed(action: ReflexNotificationIdentifiers.actionApprove, reason: "Invalid approval item ID")
                }
                confirmed = await dispatcher.answerInbox(item: itemId, pane: payload.pane, key: payload.approveKey)
            case .desktopCUA:
                confirmed = await dispatcher.controlDesktop(machine: payload.machine, id: payload.requestId, action: "approve")
            }
            if confirmed {
                return .confirmed(action: ReflexNotificationIdentifiers.actionApprove, requestId: payload.requestId)
            }
            return .failed(action: ReflexNotificationIdentifiers.actionApprove, reason: "Host did not confirm approval (request may be stale or offline)")

        case ReflexNotificationIdentifiers.actionDeny:
            guard let dispatcher else {
                return .failed(action: ReflexNotificationIdentifiers.actionDeny, reason: "No paired Mac connection")
            }
            let confirmed: Bool
            switch payload.source {
            case .inbox:
                guard let itemId = payload.itemId else {
                    return .failed(action: ReflexNotificationIdentifiers.actionDeny, reason: "Invalid denial item ID")
                }
                confirmed = await dispatcher.answerInbox(item: itemId, pane: payload.pane, key: payload.denyKey)
            case .desktopCUA:
                let action = payload.denyKey.isEmpty ? "stop" : payload.denyKey
                confirmed = await dispatcher.controlDesktop(machine: payload.machine, id: payload.requestId, action: action)
            }
            if confirmed {
                return .confirmed(action: ReflexNotificationIdentifiers.actionDeny, requestId: payload.requestId)
            }
            return .failed(action: ReflexNotificationIdentifiers.actionDeny, reason: "Host did not confirm denial (request may be stale or offline)")

        default:
            return .failed(action: actionIdentifier, reason: "Unsupported notification action")
        }
    }
}

/// Live iOS notification center manager wired to `ReflexMobileStore`.
@MainActor
public final class ReflexNotificationManager: NSObject, UNUserNotificationCenterDelegate {
    public static let shared = ReflexNotificationManager()

    private weak var store: ReflexMobileStore?
    private var deduplicator = NotificationDeduplicator()
    private var activeIdentifiersByKey: [String: String] = [:]
    private var configured = false

    public private(set) var isAppForeground: Bool = true
    public private(set) var focusedPane: String? = nil
    public private(set) var focusedDesktopID: String? = nil

    private override init() {
        super.init()
    }

    public func configure(store: ReflexMobileStore, requestAuthorization: Bool = true) {
        self.store = store
        guard !configured else { return }
        configured = true

        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories([ReflexApprovalActionHandler.makeApprovalCategory()])

        if requestAuthorization && !store.isDemoMode && !Self.isRunningTests {
            center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
        }
    }

    public func updateForeground(_ foreground: Bool) {
        isAppForeground = foreground
    }

    public func updateFocus(pane: String?, desktopID: String?) {
        focusedPane = pane
        focusedDesktopID = desktopID
    }

    public func isForegroundFocused(on payload: ReflexApprovalNotificationPayload) -> Bool {
        guard isAppForeground else { return false }
        switch payload.source {
        case .inbox:
            if let focusedPane, !payload.pane.isEmpty, focusedPane == payload.pane {
                return true
            }
            return false
        case .desktopCUA:
            if let focusedDesktopID, !payload.machine.isEmpty, focusedDesktopID == payload.machine {
                return true
            }
            return false
        }
    }

    public func reconcile(state: StateInfo, desktops: [DesktopInfo], isDemoMode: Bool) {
        guard !isDemoMode else { return }
        var candidates: [ReflexApprovalNotificationPayload] = []
        for item in state.inbox {
            if let payload = ReflexApprovalNotificationPayload.from(item: item) {
                candidates.append(payload)
            }
        }
        for desktop in desktops {
            if let payload = ReflexApprovalNotificationPayload.from(desktop: desktop) {
                candidates.append(payload)
            }
        }

        let activeKeys = Set(candidates.map(\.deduplicationKey))
        let prunedKeys = deduplicator.prune(keeping: activeKeys)
        let staleIds = prunedKeys.compactMap { activeIdentifiersByKey.removeValue(forKey: $0) }
        if !staleIds.isEmpty {
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: staleIds)
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: staleIds)
        }

        for payload in candidates {
            guard deduplicator.shouldNotify(key: payload.deduplicationKey, revision: payload.revision) else {
                continue
            }
            guard !isForegroundFocused(on: payload) else { continue }
            activeIdentifiersByKey[payload.deduplicationKey] = payload.notificationIdentifier
            scheduleNotification(for: payload)
        }
    }

    public func reset() {
        deduplicator = NotificationDeduplicator()
        let ids = Array(activeIdentifiersByKey.values)
        activeIdentifiersByKey.removeAll()
        if !ids.isEmpty {
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ids)
        }
    }

    private func scheduleNotification(for payload: ReflexApprovalNotificationPayload) {
        let content = UNMutableNotificationContent()
        content.title = payload.title
        content.body = payload.body
        content.sound = .default
        content.categoryIdentifier = ReflexNotificationIdentifiers.approvalCategory
        content.userInfo = payload.userInfo()
        if !payload.pane.isEmpty {
            content.threadIdentifier = payload.pane
        } else if !payload.machine.isEmpty {
            content.threadIdentifier = payload.machine
        }

        let request = UNNotificationRequest(
            identifier: payload.notificationIdentifier,
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request) { _ in }
    }

    private func postActionFailureNotification(title: String, body: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let req = UNNotificationRequest(
            identifier: "reflex.approval.error.\(UUID().uuidString)",
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(req) { _ in }
    }

    private func makeDispatcher() -> (any ReflexApprovalDaemonDispatching)? {
        let urlString = store?.serverURLString ?? UserDefaults.standard.string(forKey: "reflex.serverURL") ?? ""
        let token = store?.serverToken ?? DeviceKeychain.load(account: "daemon-token") ?? ""
        guard let url = URL(string: urlString), !urlString.isEmpty else { return nil }
        return LiveReflexApprovalDispatcher(baseURL: url, token: token)
    }

    private static var isRunningTests: Bool {
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    }

    // MARK: - UNUserNotificationCenterDelegate

    public nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let userInfo = notification.request.content.userInfo
        Task { @MainActor in
            if let payload = ReflexApprovalNotificationPayload.from(userInfo: userInfo),
               self.isForegroundFocused(on: payload) {
                completionHandler([])
            } else {
                completionHandler([.banner, .sound, .list])
            }
        }
    }

    public nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let actionId = response.actionIdentifier
        let userInfo = response.notification.request.content.userInfo
        Task { @MainActor in
            defer { completionHandler() }
            guard let payload = ReflexApprovalNotificationPayload.from(userInfo: userInfo) else {
                if let rawLink = userInfo["deepLink"] as? String,
                   let url = URL(string: rawLink) {
                    _ = self.store?.handleDeepLinkURL(url)
                }
                return
            }

            let result = await ReflexApprovalActionHandler.execute(
                actionIdentifier: actionId,
                payload: payload,
                dispatcher: self.makeDispatcher()
            )
            switch result {
            case .openedDeepLink(let link):
                self.store?.handleDeepLink(link)
            case .confirmed(let action, _):
                self.store?.statusMessage = action == ReflexNotificationIdentifiers.actionApprove ? "Approved on Mac" : "Denied on Mac"
                await self.store?.refreshAll()
            case .expired:
                let msg = "Approval request expired before confirmation."
                self.store?.statusMessage = msg
                self.postActionFailureNotification(title: "Approval expired", body: msg)
            case .failed(let action, let reason):
                let verb = action == ReflexNotificationIdentifiers.actionApprove ? "Approval" : "Denial"
                self.store?.statusMessage = "\(verb) failed: \(reason)"
                self.postActionFailureNotification(title: "\(verb) did not complete", body: reason)
            }
        }
    }
}
