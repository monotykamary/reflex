import CryptoKit
import Foundation
import ReflexShared
import UserNotifications

// Actionable lock-screen notifications (`REFLEX_APPROVAL` / `REFLEX_APPROVAL_SHOW_ME`),
// strict deep-link parser, origin-scoped identifier management, revision deduplication,
// in-flight/delivered tracking with retry on add failure, and authenticated daemon dispatch.
//
// Delivery model: Reflex schedules local `UNNotificationRequest`s while the app is
// connected/active (via `/ws/state` and REST polling). There is no APNs push relay
// server. Binary Approve/Deny buttons are attached ONLY when the daemon explicitly
// supplies distinct `approveKey`, `denyKey`, and a non-empty `approvalNonce`.

public enum ReflexNotificationIdentifiers {
    public static let approvalCategory = "REFLEX_APPROVAL"
    public static let showMeOnlyCategory = "REFLEX_APPROVAL_SHOW_ME"
    public static let actionShowMe = "SHOW_ME"
    public static let actionDeny = "DENY"
    public static let actionApprove = "APPROVE"
    public static let identifierPrefix = "reflex.approval."
}

public enum ReflexOriginScope {
    public static func normalizedOrigin(for serverURLString: String) -> String {
        let trimmed = serverURLString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased(),
              !host.isEmpty else {
            return trimmed.lowercased()
        }
        let defaultPort = scheme == "https" ? 443 : (scheme == "http" ? 80 : nil)
        let port = url.port ?? defaultPort
        if let port {
            return "\(scheme)://\(host):\(port)"
        }
        return "\(scheme)://\(host)"
    }

    /// Deterministic 16-hex-char scope identifier for a paired server origin.
    public static func scope(for serverURLString: String) -> String {
        let normalized = normalizedOrigin(for: serverURLString)
        guard !normalized.isEmpty else { return "unpaired" }
        let digest = SHA256.hash(data: Data(normalized.utf8))
        return digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    static func sha256Hex(_ text: String) -> String {
        let digest = SHA256.hash(data: Data(text.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }
}

public enum ReflexDeepLink: Equatable, Sendable {
    case approval(id: String, pane: String?, machine: String?, mode: String?)
    case desktop(id: String)
    case desktops
    case pair

    /// Safely decodes exactly one path segment once, rejecting empty, multi-segment,
    /// invalid percent-encoding, or path-traversal (`..`, `/`, `\`, control chars) payloads.
    public static func decodeSinglePathSegment(from url: URL) -> String? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        let rawPath = components.percentEncodedPath
        guard rawPath.hasPrefix("/") else { return nil }
        let withoutLeadingSlash = String(rawPath.dropFirst())
        guard !withoutLeadingSlash.isEmpty else { return nil }
        // Reject trailing slashes, empty segments, and multi-segment paths (e.g. /a/b or /a/).
        guard !withoutLeadingSlash.contains("/") else { return nil }
        guard let decoded = withoutLeadingSlash.removingPercentEncoding else { return nil }
        let trimmed = decoded.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed == decoded else { return nil }
        guard decoded != ".", decoded != ".." else { return nil }
        if decoded.contains("/") || decoded.contains("\\") || decoded.contains("..") {
            return nil
        }
        if decoded.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) {
            return nil
        }
        return decoded
    }

    public static func parse(_ url: URL) -> ReflexDeepLink? {
        guard let scheme = url.scheme?.lowercased(), scheme == "reflex",
              let host = url.host?.lowercased() else { return nil }
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)

        switch host {
        case "pair":
            let rawPath = components?.percentEncodedPath ?? ""
            guard rawPath.isEmpty || rawPath == "/" else { return nil }
            return .pair
        case "desktops":
            let rawPath = components?.percentEncodedPath ?? ""
            guard rawPath.isEmpty || rawPath == "/" else { return nil }
            return .desktops
        case "approval":
            guard let id = decodeSinglePathSegment(from: url) else { return nil }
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
            guard let id = decodeSinglePathSegment(from: url) else { return nil }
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
        case .desktops:
            comps.host = "desktops"
        case .pair:
            comps.host = "pair"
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
    public let originScope: String
    public let requestId: String
    public let itemId: Int?
    public let pane: String
    public let machine: String
    public let title: String
    public let body: String
    public let approvalNonce: String?
    public let approveKey: String?
    public let denyKey: String?
    public let supportsBinaryActions: Bool
    public let revision: String
    public let expiresAtMs: Int?

    public init(
        source: ReflexApprovalSource,
        originScope: String = "unpaired",
        requestId: String,
        itemId: Int?,
        pane: String,
        machine: String,
        title: String,
        body: String,
        approvalNonce: String? = nil,
        approveKey: String?,
        denyKey: String?,
        supportsBinaryActions: Bool,
        revision: String,
        expiresAtMs: Int?
    ) {
        self.source = source
        self.originScope = originScope.isEmpty ? "unpaired" : originScope
        self.requestId = requestId
        self.itemId = itemId
        self.pane = pane
        self.machine = machine
        self.title = title
        self.body = body
        self.approvalNonce = approvalNonce
        self.approveKey = approveKey
        self.denyKey = denyKey
        self.supportsBinaryActions = supportsBinaryActions
        self.revision = revision
        self.expiresAtMs = expiresAtMs
    }

    public var categoryIdentifier: String {
        supportsBinaryActions
            ? ReflexNotificationIdentifiers.approvalCategory
            : ReflexNotificationIdentifiers.showMeOnlyCategory
    }

    public var deduplicationKey: String {
        "\(originScope):\(source.rawValue):\(requestId)"
    }

    public var notificationIdentifier: String {
        "\(ReflexNotificationIdentifiers.identifierPrefix)\(originScope).\(source.rawValue).\(requestId)"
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
            "originScope": originScope,
            "requestId": requestId,
            "pane": pane,
            "machine": machine,
            "supportsBinaryActions": supportsBinaryActions,
            "revision": revision,
        ]
        if let approvalNonce, !approvalNonce.isEmpty { info["approvalNonce"] = approvalNonce }
        if let approveKey, !approveKey.isEmpty { info["approveKey"] = approveKey }
        if let denyKey, !denyKey.isEmpty { info["denyKey"] = denyKey }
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
        let originScope = (userInfo["originScope"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "unpaired"
        let itemId = (userInfo["itemId"] as? Int)
            ?? (userInfo["itemId"] as? NSNumber)?.intValue
            ?? Int(requestId)
        let pane = userInfo["pane"] as? String ?? ""
        let machine = userInfo["machine"] as? String ?? ""
        let approvalNonce = (userInfo["approvalNonce"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let approveKey = (userInfo["approveKey"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let denyKey = (userInfo["denyKey"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawBinary = (userInfo["supportsBinaryActions"] as? Bool)
            ?? (userInfo["supportsBinaryActions"] as? NSNumber)?.boolValue
            ?? false
        let validatedBinary: Bool
        switch source {
        case .inbox:
            validatedBinary = rawBinary
                && !(approvalNonce ?? "").isEmpty
                && !(approveKey ?? "").isEmpty
                && !(denyKey ?? "").isEmpty
                && approveKey != denyKey
        case .desktopCUA:
            validatedBinary = rawBinary && !requestId.isEmpty
        }
        let revision = userInfo["revision"] as? String ?? ""
        let expiresAtMs = (userInfo["expiresAtMs"] as? Int)
            ?? (userInfo["expiresAtMs"] as? NSNumber)?.intValue
        return ReflexApprovalNotificationPayload(
            source: source,
            originScope: originScope,
            requestId: requestId,
            itemId: source == .inbox ? itemId : nil,
            pane: pane,
            machine: machine,
            title: "",
            body: "",
            approvalNonce: (approvalNonce?.isEmpty == false) ? approvalNonce : nil,
            approveKey: (approveKey?.isEmpty == false) ? approveKey : nil,
            denyKey: (denyKey?.isEmpty == false) ? denyKey : nil,
            supportsBinaryActions: validatedBinary,
            revision: revision,
            expiresAtMs: expiresAtMs
        )
    }

    /// Maps an actionable inbox permission / blocking prompt into a notification payload.
    /// ZERO substring option guessing: Approve/Deny buttons are enabled ONLY when the daemon
    /// explicitly provides distinct `approveKey` and `denyKey` matching real options AND a
    /// non-empty `approvalNonce`. Everything else gets a `Show Me`-only notification category.
    public static func from(
        item: ItemInfo,
        originURLString: String = "",
        expiresAtMs: Int? = nil
    ) -> ReflexApprovalNotificationPayload? {
        guard item.isActionableAsk || item.isLivePrompt else { return nil }
        let originScope = ReflexOriginScope.scope(for: originURLString)
        let machine = PaneAddress.machine(of: item.pane)

        let trimmedNonce = item.approvalNonce?.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedApprove = item.approveKey?.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedDeny = item.denyKey?.trimmingCharacters(in: .whitespacesAndNewlines)
        let binaryEligible = item.hasExplicitBinaryApproval

        let effectiveNonce = (trimmedNonce?.isEmpty == false) ? trimmedNonce : nil
        let effectiveApprove = binaryEligible ? trimmedApprove : nil
        let effectiveDeny = binaryEligible ? trimmedDeny : nil

        let optionSignature = item.options.map { "\($0.key)=\($0.label)" }.joined(separator: "\u{1F}")
        let revisionInput = [
            effectiveNonce ?? "",
            String(item.at),
            item.pane,
            item.title,
            item.body,
            optionSignature,
            effectiveApprove ?? "",
            effectiveDeny ?? "",
        ].joined(separator: "\u{1E}")
        let revision = effectiveNonce.map { "nonce:\($0):\(ReflexOriginScope.sha256Hex(revisionInput).prefix(16))" }
            ?? "sha256:\(ReflexOriginScope.sha256Hex(revisionInput).prefix(24))"

        let title = item.agent.isEmpty ? (item.title.isEmpty ? "Agent needs approval" : item.title) : "\(item.agent) needs input"
        let body = item.body.isEmpty ? item.title : item.body
        return ReflexApprovalNotificationPayload(
            source: .inbox,
            originScope: originScope,
            requestId: String(item.id),
            itemId: item.id,
            pane: item.pane,
            machine: machine,
            title: title,
            body: body,
            approvalNonce: effectiveNonce,
            approveKey: effectiveApprove,
            denyKey: effectiveDeny,
            supportsBinaryActions: binaryEligible,
            revision: revision,
            expiresAtMs: expiresAtMs ?? item.expiresAtMs
        )
    }

    /// Maps a pending CUA desktop control request into a notification payload.
    /// Uses pending-only `"deny"` for lock-screen denial (NEVER `"stop"`), so a stale
    /// denial can never kill an already-approved active desktop lease.
    public static func from(
        desktop: DesktopInfo,
        originURLString: String = "",
        expiresAtMs: Int? = nil
    ) -> ReflexApprovalNotificationPayload? {
        guard let cua = desktop.cua, !cua.id.isEmpty else { return nil }
        let state = cua.state.lowercased()
        guard state == "pending" || state == "asking" else { return nil }
        let originScope = ReflexOriginScope.scope(for: originURLString)
        let revisionInput = [cua.id, state, cua.tool, cua.controller, desktop.id].joined(separator: "\u{1E}")
        let revision = "cua:\(cua.id):\(ReflexOriginScope.sha256Hex(revisionInput).prefix(16))"
        let toolText = cua.tool.isEmpty ? "desktop control" : cua.tool
        let title = "\(desktop.name): Approve agent control?"
        let body = "\(cua.controller.isEmpty ? "An agent" : cua.controller) requested \(toolText)."
        return ReflexApprovalNotificationPayload(
            source: .desktopCUA,
            originScope: originScope,
            requestId: cua.id,
            itemId: nil,
            pane: "",
            machine: desktop.id,
            title: title,
            body: body,
            approvalNonce: cua.id,
            approveKey: "approve",
            denyKey: "deny",
            supportsBinaryActions: true,
            revision: revision,
            expiresAtMs: expiresAtMs
        )
    }
}

/// Deduplicates delivered local notifications by `(deduplicationKey, revision)`.
/// Supports separating pure checks (`needsNotification`) from confirmed delivery
/// (`markDelivered`) so failed `UNUserNotificationCenter.add` calls are retried.
public struct NotificationDeduplicator: Equatable, Sendable {
    public private(set) var seenRevisions: [String: String] = [:]

    public init() {}

    public func needsNotification(key: String, revision: String) -> Bool {
        seenRevisions[key] != revision
    }

    public mutating func markDelivered(key: String, revision: String) {
        seenRevisions[key] = revision
    }

    public mutating func shouldNotify(key: String, revision: String) -> Bool {
        guard needsNotification(key: key, revision: revision) else { return false }
        markDelivered(key: key, revision: revision)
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
    case dismissed
    case queued(action: String, requestId: String, dispatchId: Int?)
    case confirmed(action: String, requestId: String)
    case expired(requestId: String)
    case failed(action: String, reason: String)
}

public protocol ReflexApprovalDaemonDispatching: Sendable {
    func answerInbox(
        item: Int,
        pane: String,
        key: String,
        approvalNonce: String?,
        intent: String,
        source: String,
        authenticated: Bool,
        expiresAtMs: Int?
    ) async -> AnswerActionResult

    func controlDesktop(
        machine: String,
        requestId: String,
        action: String,
        source: String,
        authenticated: Bool,
        expiresAtMs: Int?
    ) async -> DesktopControlActionResult
}

public struct LiveReflexApprovalDispatcher: ReflexApprovalDaemonDispatching {
    private let baseURL: URL
    private let token: String

    public init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
    }

    public func answerInbox(
        item: Int,
        pane: String,
        key: String,
        approvalNonce: String?,
        intent: String,
        source: String,
        authenticated: Bool,
        expiresAtMs: Int?
    ) async -> AnswerActionResult {
        let client = ReflexAPIClient(base: baseURL, token: token)
        return await client.answer(
            id: item,
            key: key,
            approvalNonce: approvalNonce,
            pane: pane,
            intent: intent,
            source: source,
            authenticated: authenticated,
            expiresAtMs: expiresAtMs
        )
    }

    public func controlDesktop(
        machine: String,
        requestId: String,
        action: String,
        source: String,
        authenticated: Bool,
        expiresAtMs: Int?
    ) async -> DesktopControlActionResult {
        let client = ReflexAPIClient(base: baseURL, token: token)
        return await client.desktopControl(
            machine: machine,
            action: action,
            requestId: requestId,
            source: source,
            authenticated: authenticated,
            expiresAtMs: expiresAtMs
        )
    }
}

/// Pure, testable router for `SHOW_ME`, `DENY`, `APPROVE`, and dismissal notification actions.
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

    public static func makeShowMeOnlyCategory() -> UNNotificationCategory {
        let showMe = UNNotificationAction(
            identifier: ReflexNotificationIdentifiers.actionShowMe,
            title: "Show Me",
            options: [.foreground]
        )
        return UNNotificationCategory(
            identifier: ReflexNotificationIdentifiers.showMeOnlyCategory,
            actions: [showMe],
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
    }

    public static func execute(
        actionIdentifier: String,
        payload: ReflexApprovalNotificationPayload,
        dispatcher: (any ReflexApprovalDaemonDispatching)?,
        currentOriginScope: String? = nil,
        nowMs: Int = Int(Date().timeIntervalSince1970 * 1000)
    ) async -> ReflexApprovalActionResult {
        switch actionIdentifier {
        case UNNotificationDismissActionIdentifier:
            return .dismissed

        case ReflexNotificationIdentifiers.actionShowMe, UNNotificationDefaultActionIdentifier:
            return .openedDeepLink(payload.deepLink)

        case ReflexNotificationIdentifiers.actionApprove:
            if let currentOriginScope, !currentOriginScope.isEmpty,
               payload.originScope != "unpaired",
               payload.originScope != currentOriginScope {
                return .failed(action: ReflexNotificationIdentifiers.actionApprove, reason: "Notification belongs to a previous Mac pairing")
            }
            guard payload.supportsBinaryActions else {
                return .failed(action: ReflexNotificationIdentifiers.actionApprove, reason: "Open Reflex to choose an option for this prompt")
            }
            if let expiresAtMs = payload.expiresAtMs, nowMs > expiresAtMs {
                return .expired(requestId: payload.requestId)
            }
            guard let dispatcher else {
                return .failed(action: ReflexNotificationIdentifiers.actionApprove, reason: "No paired Mac connection")
            }
            switch payload.source {
            case .inbox:
                guard let itemId = payload.itemId,
                      let approveKey = payload.approveKey, !approveKey.isEmpty,
                      let nonce = payload.approvalNonce, !nonce.isEmpty else {
                    return .failed(action: ReflexNotificationIdentifiers.actionApprove, reason: "Missing daemon-authorized approval key or nonce")
                }
                let result = await dispatcher.answerInbox(
                    item: itemId,
                    pane: payload.pane,
                    key: approveKey,
                    approvalNonce: nonce,
                    intent: "approve",
                    source: "notification",
                    authenticated: true,
                    expiresAtMs: payload.expiresAtMs
                )
                if result.ok {
                    if result.queued {
                        return .queued(action: ReflexNotificationIdentifiers.actionApprove, requestId: payload.requestId, dispatchId: result.dispatchId)
                    }
                    return .confirmed(action: ReflexNotificationIdentifiers.actionApprove, requestId: payload.requestId)
                }
                return .failed(
                    action: ReflexNotificationIdentifiers.actionApprove,
                    reason: result.error ?? "Host did not accept approval (request may be stale or offline)"
                )

            case .desktopCUA:
                let result = await dispatcher.controlDesktop(
                    machine: payload.machine,
                    requestId: payload.requestId,
                    action: "approve",
                    source: "notification",
                    authenticated: true,
                    expiresAtMs: payload.expiresAtMs
                )
                if result.ok {
                    return .confirmed(action: ReflexNotificationIdentifiers.actionApprove, requestId: payload.requestId)
                }
                return .failed(
                    action: ReflexNotificationIdentifiers.actionApprove,
                    reason: result.error ?? "Host did not confirm approval (request may be stale or offline)"
                )
            }

        case ReflexNotificationIdentifiers.actionDeny:
            if let currentOriginScope, !currentOriginScope.isEmpty,
               payload.originScope != "unpaired",
               payload.originScope != currentOriginScope {
                return .failed(action: ReflexNotificationIdentifiers.actionDeny, reason: "Notification belongs to a previous Mac pairing")
            }
            guard payload.supportsBinaryActions else {
                return .failed(action: ReflexNotificationIdentifiers.actionDeny, reason: "Open Reflex to choose an option for this prompt")
            }
            guard let dispatcher else {
                return .failed(action: ReflexNotificationIdentifiers.actionDeny, reason: "No paired Mac connection")
            }
            switch payload.source {
            case .inbox:
                guard let itemId = payload.itemId,
                      let denyKey = payload.denyKey, !denyKey.isEmpty,
                      let nonce = payload.approvalNonce, !nonce.isEmpty else {
                    return .failed(action: ReflexNotificationIdentifiers.actionDeny, reason: "Missing daemon-authorized denial key or nonce")
                }
                let result = await dispatcher.answerInbox(
                    item: itemId,
                    pane: payload.pane,
                    key: denyKey,
                    approvalNonce: nonce,
                    intent: "deny",
                    source: "notification",
                    authenticated: true,
                    expiresAtMs: payload.expiresAtMs
                )
                if result.ok {
                    if result.queued {
                        return .queued(action: ReflexNotificationIdentifiers.actionDeny, requestId: payload.requestId, dispatchId: result.dispatchId)
                    }
                    return .confirmed(action: ReflexNotificationIdentifiers.actionDeny, requestId: payload.requestId)
                }
                return .failed(
                    action: ReflexNotificationIdentifiers.actionDeny,
                    reason: result.error ?? "Host did not accept denial (request may be stale or offline)"
                )

            case .desktopCUA:
                // Pending-only "deny" action — NEVER "stop" so a stale lock-screen denial
                // can never kill an already-approved active desktop lease.
                let result = await dispatcher.controlDesktop(
                    machine: payload.machine,
                    requestId: payload.requestId,
                    action: "deny",
                    source: "notification",
                    authenticated: true,
                    expiresAtMs: payload.expiresAtMs
                )
                if result.ok {
                    return .confirmed(action: ReflexNotificationIdentifiers.actionDeny, requestId: payload.requestId)
                }
                return .failed(
                    action: ReflexNotificationIdentifiers.actionDeny,
                    reason: result.error ?? "Host did not confirm denial (request may be stale or offline)"
                )
            }

        default:
            return .failed(action: actionIdentifier, reason: "Unsupported notification action")
        }
    }
}

public struct DeliveredNotificationRecord: Equatable, Sendable {
    public let identifier: String
    public let deduplicationKey: String?
    public let revision: String?
    public let originScope: String?

    public init(identifier: String, deduplicationKey: String?, revision: String?, originScope: String?) {
        self.identifier = identifier
        self.deduplicationKey = deduplicationKey
        self.revision = revision
        self.originScope = originScope
    }
}

public protocol NotificationDeliveryCenter: AnyObject {
    func setCategories(_ categories: Set<UNNotificationCategory>)
    func add(_ request: UNNotificationRequest, completion: @escaping @Sendable (Error?) -> Void)
    func removeDelivered(withIdentifiers identifiers: [String])
    func removePending(withIdentifiers identifiers: [String])
    func fetchDelivered(completion: @escaping @Sendable ([DeliveredNotificationRecord]) -> Void)
    func fetchPending(completion: @escaping @Sendable ([DeliveredNotificationRecord]) -> Void)
}

public final class SystemNotificationDeliveryCenter: NotificationDeliveryCenter {
    public init() {}

    public func setCategories(_ categories: Set<UNNotificationCategory>) {
        UNUserNotificationCenter.current().setNotificationCategories(categories)
    }

    public func add(_ request: UNNotificationRequest, completion: @escaping @Sendable (Error?) -> Void) {
        UNUserNotificationCenter.current().add(request, withCompletionHandler: completion)
    }

    public func removeDelivered(withIdentifiers identifiers: [String]) {
        guard !identifiers.isEmpty else { return }
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: identifiers)
    }

    public func removePending(withIdentifiers identifiers: [String]) {
        guard !identifiers.isEmpty else { return }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: identifiers)
    }

    public func fetchDelivered(completion: @escaping @Sendable ([DeliveredNotificationRecord]) -> Void) {
        UNUserNotificationCenter.current().getDeliveredNotifications { notifications in
            let records = notifications.map { note -> DeliveredNotificationRecord in
                let info = note.request.content.userInfo
                let payload = ReflexApprovalNotificationPayload.from(userInfo: info)
                return DeliveredNotificationRecord(
                    identifier: note.request.identifier,
                    deduplicationKey: payload?.deduplicationKey,
                    revision: payload?.revision,
                    originScope: payload?.originScope
                )
            }
            completion(records)
        }
    }

    public func fetchPending(completion: @escaping @Sendable ([DeliveredNotificationRecord]) -> Void) {
        UNUserNotificationCenter.current().getPendingNotificationRequests { requests in
            let records = requests.map { req -> DeliveredNotificationRecord in
                let info = req.content.userInfo
                let payload = ReflexApprovalNotificationPayload.from(userInfo: info)
                return DeliveredNotificationRecord(
                    identifier: req.identifier,
                    deduplicationKey: payload?.deduplicationKey,
                    revision: payload?.revision,
                    originScope: payload?.originScope
                )
            }
            completion(records)
        }
    }
}

/// Live iOS notification center manager wired to `ReflexMobileStore`.
@MainActor
public final class ReflexNotificationManager: NSObject, UNUserNotificationCenterDelegate {
    public static let shared = ReflexNotificationManager()

    private weak var store: ReflexMobileStore?
    private let center: any NotificationDeliveryCenter
    private var deduplicator = NotificationDeduplicator()
    private var deliveredIdentifiersByKey: [String: String] = [:]
    private var inFlightRevisionsByKey: [String: String] = [:]
    private var configured = false
    private var reconciledColdStart = false

    public private(set) var currentOriginScope: String = "unpaired"
    public private(set) var isAppForeground: Bool = true
    public private(set) var focusedPane: String? = nil
    public private(set) var focusedDesktopID: String? = nil

    public init(center: any NotificationDeliveryCenter = SystemNotificationDeliveryCenter()) {
        self.center = center
        super.init()
    }

    public func configure(store: ReflexMobileStore, requestAuthorization: Bool = true) {
        self.store = store
        let initialScope = ReflexOriginScope.scope(for: store.serverURLString)
        self.currentOriginScope = initialScope
        guard !configured else { return }
        configured = true

        center.setCategories([
            ReflexApprovalActionHandler.makeApprovalCategory(),
            ReflexApprovalActionHandler.makeShowMeOnlyCategory(),
        ])

        if !Self.isRunningTests {
            let sysCenter = UNUserNotificationCenter.current()
            sysCenter.delegate = self
            if requestAuthorization && !store.isDemoMode {
                sysCenter.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
            }
        }
        reconcileColdStartDelivered(expectedOriginScope: initialScope)
    }

    public func updateForeground(_ foreground: Bool) {
        isAppForeground = foreground
    }

    public func updateFocus(pane: String?, desktopID: String?) {
        focusedPane = pane
        focusedDesktopID = desktopID
    }

    /// Scopes notifications to the current pairing/server origin and removes all delivered
    /// and pending reflex approval notifications whenever pairing/server origin changes.
    public func updateOrigin(serverURLString: String) {
        let nextScope = ReflexOriginScope.scope(for: serverURLString)
        guard nextScope != currentOriginScope else { return }
        currentOriginScope = nextScope
        invalidateAllApprovalNotifications()
    }

    /// Reconciles already-delivered and pending notifications left in Notification Center
    /// across cold starts, removing any belonging to stale pairings and hydrating
    /// `deliveredIdentifiersByKey` + `deduplicator` for the active origin.
    public func reconcileColdStartDelivered(expectedOriginScope: String) {
        reconciledColdStart = true
        center.fetchDelivered { [weak self] records in
            Task { @MainActor [weak self] in
                guard let self else { return }
                var toRemove: [String] = []
                for record in records where record.identifier.hasPrefix(ReflexNotificationIdentifiers.identifierPrefix) {
                    if let scope = record.originScope, scope == expectedOriginScope,
                       let key = record.deduplicationKey, let rev = record.revision {
                        self.deliveredIdentifiersByKey[key] = record.identifier
                        self.deduplicator.markDelivered(key: key, revision: rev)
                    } else {
                        toRemove.append(record.identifier)
                    }
                }
                if !toRemove.isEmpty {
                    self.center.removeDelivered(withIdentifiers: toRemove)
                }
            }
        }
        center.fetchPending { [weak self] records in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let stalePending = records
                    .filter { $0.identifier.hasPrefix(ReflexNotificationIdentifiers.identifierPrefix) && $0.originScope != expectedOriginScope }
                    .map(\.identifier)
                if !stalePending.isEmpty {
                    self.center.removePending(withIdentifiers: stalePending)
                }
            }
        }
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

    public func reconcile(
        state: StateInfo,
        desktops: [DesktopInfo],
        isDemoMode: Bool,
        serverURLString: String? = nil
    ) {
        guard !isDemoMode else { return }
        let originURL = serverURLString ?? store?.serverURLString ?? ""
        let nextScope = ReflexOriginScope.scope(for: originURL)
        if nextScope != currentOriginScope {
            currentOriginScope = nextScope
            invalidateAllApprovalNotifications()
        } else if !reconciledColdStart {
            reconcileColdStartDelivered(expectedOriginScope: nextScope)
        }

        var candidates: [ReflexApprovalNotificationPayload] = []
        for item in state.inbox {
            if let payload = ReflexApprovalNotificationPayload.from(item: item, originURLString: originURL) {
                candidates.append(payload)
            }
        }
        for desktop in desktops {
            if let payload = ReflexApprovalNotificationPayload.from(desktop: desktop, originURLString: originURL) {
                candidates.append(payload)
            }
        }

        let activeKeys = Set(candidates.map(\.deduplicationKey))
        let prunedKeys = deduplicator.prune(keeping: activeKeys)
        var staleIds = prunedKeys.compactMap { deliveredIdentifiersByKey.removeValue(forKey: $0) }
        for key in Array(deliveredIdentifiersByKey.keys) where !activeKeys.contains(key) {
            if let id = deliveredIdentifiersByKey.removeValue(forKey: key) {
                staleIds.append(id)
            }
        }
        for key in Array(inFlightRevisionsByKey.keys) where !activeKeys.contains(key) {
            inFlightRevisionsByKey.removeValue(forKey: key)
        }
        if !staleIds.isEmpty {
            let uniqueStale = Array(Set(staleIds))
            center.removeDelivered(withIdentifiers: uniqueStale)
            center.removePending(withIdentifiers: uniqueStale)
        }

        for payload in candidates {
            // Check foreground focus BEFORE consuming/marking a revision as seen.
            guard !isForegroundFocused(on: payload) else { continue }
            guard inFlightRevisionsByKey[payload.deduplicationKey] != payload.revision else { continue }
            guard deduplicator.needsNotification(key: payload.deduplicationKey, revision: payload.revision) else {
                continue
            }
            scheduleNotification(for: payload)
        }
    }

    public func reset() {
        currentOriginScope = "unpaired"
        invalidateAllApprovalNotifications()
    }

    private func invalidateAllApprovalNotifications() {
        deduplicator = NotificationDeduplicator()
        let trackedIds = Array(deliveredIdentifiersByKey.values)
        deliveredIdentifiersByKey.removeAll()
        inFlightRevisionsByKey.removeAll()
        if !trackedIds.isEmpty {
            center.removeDelivered(withIdentifiers: trackedIds)
            center.removePending(withIdentifiers: trackedIds)
        }
        center.fetchDelivered { [weak self] records in
            let ids = records
                .filter { $0.identifier.hasPrefix(ReflexNotificationIdentifiers.identifierPrefix) }
                .map(\.identifier)
            guard !ids.isEmpty else { return }
            Task { @MainActor [weak self] in
                self?.center.removeDelivered(withIdentifiers: ids)
            }
        }
        center.fetchPending { [weak self] records in
            let ids = records
                .filter { $0.identifier.hasPrefix(ReflexNotificationIdentifiers.identifierPrefix) }
                .map(\.identifier)
            guard !ids.isEmpty else { return }
            Task { @MainActor [weak self] in
                self?.center.removePending(withIdentifiers: ids)
            }
        }
    }

    private func scheduleNotification(for payload: ReflexApprovalNotificationPayload) {
        let content = UNMutableNotificationContent()
        content.title = payload.title
        content.body = payload.body
        content.sound = .default
        content.categoryIdentifier = payload.categoryIdentifier
        content.userInfo = payload.userInfo()
        if !payload.pane.isEmpty {
            content.threadIdentifier = "\(payload.originScope):\(payload.pane)"
        } else if !payload.machine.isEmpty {
            content.threadIdentifier = "\(payload.originScope):\(payload.machine)"
        }

        let request = UNNotificationRequest(
            identifier: payload.notificationIdentifier,
            content: content,
            trigger: nil
        )
        let key = payload.deduplicationKey
        let revision = payload.revision
        let identifier = payload.notificationIdentifier
        let originScope = payload.originScope
        inFlightRevisionsByKey[key] = revision

        center.add(request) { [weak self] error in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if self.inFlightRevisionsByKey[key] == revision {
                    self.inFlightRevisionsByKey.removeValue(forKey: key)
                }
                guard error == nil else {
                    // Do NOT mark revision as delivered on failure — next reconcile retries.
                    return
                }
                guard self.currentOriginScope == originScope else {
                    // Origin changed while notification was in-flight: remove immediately.
                    self.center.removeDelivered(withIdentifiers: [identifier])
                    self.center.removePending(withIdentifiers: [identifier])
                    return
                }
                self.deduplicator.markDelivered(key: key, revision: revision)
                self.deliveredIdentifiersByKey[key] = identifier
            }
        }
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
        center.add(req) { _ in }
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
            if actionId == UNNotificationDismissActionIdentifier {
                return
            }
            guard let payload = ReflexApprovalNotificationPayload.from(userInfo: userInfo) else {
                if let rawLink = userInfo["deepLink"] as? String,
                   let url = URL(string: rawLink) {
                    _ = self.store?.handleDeepLinkURL(url)
                }
                return
            }

            let activeOriginScope = ReflexOriginScope.scope(
                for: self.store?.serverURLString ?? UserDefaults.standard.string(forKey: "reflex.serverURL") ?? ""
            )
            let result = await ReflexApprovalActionHandler.execute(
                actionIdentifier: actionId,
                payload: payload,
                dispatcher: self.makeDispatcher(),
                currentOriginScope: activeOriginScope
            )
            switch result {
            case .dismissed:
                return
            case .openedDeepLink(let link):
                self.store?.handleDeepLink(link)
            case .queued(let action, _, let dispatchId):
                let verb = action == ReflexNotificationIdentifiers.actionApprove ? "Approval" : "Denial"
                self.store?.statusMessage = dispatchId.map { "\(verb) queued for Mac (#\($0))" } ?? "\(verb) queued for Mac"
                await self.store?.refreshAll()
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
