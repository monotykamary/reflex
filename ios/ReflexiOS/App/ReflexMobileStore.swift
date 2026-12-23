import Foundation
import ReflexShared
import Security
import SwiftUI

// Root observable state store for ReflexiOS:
// - Device-only Keychain credential storage (kSecAttrAccessibleWhenUnlockedThisDeviceOnly)
// - Live /ws/state + REST polling via ReflexCoreBridge (ready for UniFFI ReflexClientFFI)
// - Rich offline Demo Mode (--demo) for effortless Simulator verification & screen recording.

public enum MobileTab: String, CaseIterable, Identifiable, Sendable {
    case agents = "Agents"
    case feed = "Feed"
    case desktops = "Desktops"
    case profiles = "Profiles"
    case settings = "Settings"

    public var id: String { rawValue }

    public var symbol: String {
        switch self {
        case .agents: return "sparkles.rectangle.stack"
        case .feed: return "play.rectangle.on.rectangle"
        case .desktops: return "desktopcomputer"
        case .profiles: return "person.crop.circle.badge.checkmark"
        case .settings: return "gearshape"
        }
    }
}

/// Device-only Keychain storage — never synced to iCloud Keychain (Section 4.3 & 7.2).
public enum DeviceKeychain {
    private static let service = "ai.reflex.mobile.credentials"

    public static func save(_ value: String, account: String) {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    public static func load(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public static func delete(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

public enum AppAppearanceMode: String, CaseIterable, Identifiable, Sendable {
    case system = "system"
    case light = "light"
    case dark = "dark"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    public var preferredColorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

@MainActor
public final class ReflexMobileStore: ObservableObject {
    @Published public var selectedTab: MobileTab = .agents
    @Published public var isDemoMode: Bool
    @Published public private(set) var connected: Bool = false
    @Published public private(set) var transportBackend: ReflexCoreTransportBackend = .offlineDemo
    @Published public private(set) var rustCoreReport: ReflexRustSelfTestReport

    @Published public var serverURLString: String
    @Published public var serverToken: String
    @Published public var serverName: String = "Mac Studio"

    @Published public var state: StateInfo = .empty
    @Published public var feed: FeedSnapshotResponse = .empty
    @Published public var stopped: [StoppedInfo] = []
    @Published public var desktops: [DesktopInfo] = []
    @Published public var profiles: [DemoProfileCard] = []

    @Published public var selectedAgentPane: String? = nil
    @Published public var activeDesktop: DesktopInfo? = nil
    @Published public var activeDesktopURL: URL? = nil
    @Published public var peekItem: ItemInfo? = nil
    @Published public var showAskSheet: Bool = false
    @Published public var showPairingSheet: Bool = false

    @Published public var appearanceMode: AppAppearanceMode = {
        let raw = UserDefaults.standard.string(forKey: "reflex.appearance") ?? AppAppearanceMode.system.rawValue
        return AppAppearanceMode(rawValue: raw) ?? .system
    }() {
        didSet {
            UserDefaults.standard.set(appearanceMode.rawValue, forKey: "reflex.appearance")
        }
    }
    @Published public var selectedTheme: TermTheme = .tokyoNight
    @Published public var followSystemTerminalTheme: Bool = true
    @Published public var terminalFontSize: Double = 12.5

    /// Resolves the active Terminal palette: follows system Light/Dark (Tokyo Night Day / Tokyo Night)
    /// when `followSystemTerminalTheme` is enabled, or uses the user's explicit custom selection.
    public func resolvedTerminalTheme(for colorScheme: ColorScheme) -> TermTheme {
        guard followSystemTerminalTheme else { return selectedTheme }
        return colorScheme == .light ? .tokyoNightDay : .tokyoNight
    }
    @Published public var gateMode: String = "harmless"
    @Published public var optimisticEchoEnabled: Bool = true
    @Published public var statusMessage: String? = nil

    private var transport: (any ReflexCoreTransport)?
    private var wsTask: Task<Void, Never>?
    private var pollTask: Task<Void, Never>?

    public init(demoMode: Bool = false) {
        self.rustCoreReport = ReflexCoreBridge.bootstrap()
        let savedURL = UserDefaults.standard.string(forKey: "reflex.serverURL") ?? ""
        let savedToken = DeviceKeychain.load(account: "daemon-token") ?? ""
        let savedName = UserDefaults.standard.string(forKey: "reflex.serverName") ?? ""
        self.serverURLString = savedURL
        self.serverToken = savedToken
        if !savedName.isEmpty {
            self.serverName = savedName
        } else if let host = URL(string: savedURL)?.host, !host.isEmpty {
            self.serverName = host
        }
        self.isDemoMode = demoMode

        if isDemoMode {
            loadDemoFixtures()
        } else if !savedURL.isEmpty {
            connectConfiguredServer()
        } else {
            transportBackend = .swiftDirect
        }
    }

    /// True whenever a real user has not yet paired a Mac (never silently falls back to demo fixtures).
    public var needsPairing: Bool {
        !isDemoMode && serverURLString.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public var livePrompts: [ItemInfo] {
        state.inbox.filter(\.isLivePrompt).sorted { $0.at > $1.at }
    }

    public var passiveUpdates: [ItemInfo] {
        state.inbox.filter { !$0.isLivePrompt }.sorted { $0.at > $1.at }
    }

    public var workingCount: Int {
        state.railAgents.filter { $0.status == "working" }.count
    }

    public var blockedCount: Int {
        state.railAgents.filter { $0.status == "blocked" }.count
    }

    public var selectedAgent: AgentInfo? {
        guard let pane = selectedAgentPane else { return state.railAgents.first }
        return state.railAgents.first { $0.pane == pane } ?? state.railAgents.first
    }

    public func loadDemoFixtures() {
        stopSync()
        isDemoMode = true
        connected = true
        transportBackend = .offlineDemo
        state = DemoFixtures.state
        feed = DemoFixtures.feedSnapshot
        stopped = DemoFixtures.stopped
        desktops = DemoFixtures.desktops
        profiles = DemoFixtures.profiles
        peekItem = DemoFixtures.inbox.first
        selectedAgentPane = DemoFixtures.agents.first?.pane
    }

    public func configureServer(url: URL, token: String, name: String? = nil) {
        serverURLString = url.absoluteString
        serverToken = token
        if let name, !name.isEmpty {
            serverName = name
        } else if let host = url.host, !host.isEmpty {
            serverName = host
        }
        UserDefaults.standard.set(serverURLString, forKey: "reflex.serverURL")
        UserDefaults.standard.set(serverName, forKey: "reflex.serverName")
        DeviceKeychain.save(token, account: "daemon-token")
        isDemoMode = false
        connectConfiguredServer()
    }

    public func unpair() {
        stopSync()
        isDemoMode = false
        connected = false
        serverURLString = ""
        serverToken = ""
        serverName = "Mac Studio"
        state = .empty
        feed = .empty
        stopped = []
        desktops = []
        profiles = []
        selectedAgentPane = nil
        activeDesktop = nil
        activeDesktopURL = nil
        peekItem = nil
        UserDefaults.standard.removeObject(forKey: "reflex.serverURL")
        UserDefaults.standard.removeObject(forKey: "reflex.serverName")
        DeviceKeychain.delete(account: "daemon-token")
    }

    public func pair(baseURL: URL, code: String) async -> Result<String, Error> {
        let client = ReflexAPIClient(base: baseURL, token: "")
        do {
            let res = try await client.pair(code: code)
            guard res.ok, let token = res.token, !token.isEmpty else {
                return .failure(NSError(domain: "ReflexPairing", code: 403, userInfo: [NSLocalizedDescriptionKey: res.error ?? "Pairing code expired or already used."]))
            }
            configureServer(url: baseURL, token: token, name: baseURL.host ?? "Paired Mac")
            return .success(token)
        } catch {
            return .failure(error)
        }
    }

    public func connectConfiguredServer() {
        stopSync()
        guard let url = URL(string: serverURLString), !serverURLString.isEmpty else {
            isDemoMode = false
            connected = false
            transport = nil
            state = .empty
            feed = .empty
            stopped = []
            desktops = []
            profiles = []
            selectedAgentPane = nil
            peekItem = nil
            return
        }
        isDemoMode = false
        let cfg = ReflexCoreConfig(baseURL: url, token: serverToken, machineName: serverName, tailscaleHost: url.host)
        let t = ReflexCoreBridge.makeTransport(config: cfg)
        transport = t
        transportBackend = t.backend

        wsTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let transport = self.transport else { return }
                let socket = transport.openStateSocket()
                socket.resume()
                do {
                    while !Task.isCancelled {
                        let msg = try await socket.receive()
                        let data: Data
                        switch msg {
                        case .string(let s): data = Data(s.utf8)
                        case .data(let d): data = d
                        @unknown default: continue
                        }
                        if let next = try? JSONDecoder().decode(StateInfo.self, from: data) {
                            await self.applyLiveState(next)
                        }
                    }
                } catch {
                    self.connected = false
                }
                socket.cancel(with: .goingAway, reason: nil)
                try? await Task.sleep(for: .seconds(2))
            }
        }

        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refreshAll()
                try? await Task.sleep(for: .seconds(4))
            }
        }
    }

    public func stopSync() {
        wsTask?.cancel()
        wsTask = nil
        pollTask?.cancel()
        pollTask = nil
    }

    public func refreshAll() async {
        if isDemoMode {
            connected = true
            return
        }
        guard let transport else { return }
        do {
            let next = try await transport.fetchState()
            await applyLiveState(next)
        } catch {
            connected = false
        }
        if let snap = await transport.fetchFeed(project: nil) {
            feed = snap
        }
        if let list = await transport.fetchDesktops() {
            desktops = list
        }
        if let st = try? await transport.fetchStopped() {
            stopped = st
        }
        await loadLiveProfiles()
    }

    private func makeDirectAPIClient() -> ReflexAPIClient? {
        guard !isDemoMode, let url = URL(string: serverURLString), !serverURLString.isEmpty else { return nil }
        return ReflexAPIClient(base: url, token: serverToken)
    }

    public func loadLiveProfiles() async {
        guard let client = makeDirectAPIClient() else { return }
        let req = client.request("/api/profiles", timeout: 8)
        guard let (data, _) = try? await URLSession.shared.data(for: req),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (json["ok"] as? Bool) == true,
              let rawList = json["profiles"] as? [[String: Any]] else {
            return
        }
        let mapped: [DemoProfileCard] = rawList.compactMap { item in
            let kind = (item["kind"] as? String) ?? (item["harness"] as? String) ?? ""
            let name = (item["profile"] as? String) ?? (item["name"] as? String)
            let spec = (item["spec"] as? String) ?? ProfileSpec.spec(kind, name)
            let baseKind = HarnessIdentity.baseKind(kind.isEmpty ? spec : kind)
            guard !spec.isEmpty else { return nil }
            let usage = item["usage"] as? [String: Any]
            let plan = (item["plan"] as? String) ?? (usage?["plan"] as? String) ?? "Signed in"
            let windowLabel = (item["window"] as? String) ?? (usage?["window"] as? String) ?? "Usage"
            let percent = (item["percentUsed"] as? Int)
                ?? (usage?["percentUsed"] as? Int)
                ?? (usage?["percent"] as? Int)
                ?? 0
            let resets = (item["resetsIn"] as? String)
                ?? (usage?["resetsIn"] as? String)
                ?? (usage?["summary"] as? String)
                ?? "Active"
            let machines = (item["machines"] as? [String]) ?? [serverName]
            let isDefault = (item["default"] as? Bool) ?? (item["isDefault"] as? Bool) ?? false
            return DemoProfileCard(
                id: spec,
                spec: spec,
                harness: baseKind.isEmpty ? "claude" : baseKind,
                plan: plan,
                windowLabel: windowLabel,
                percentUsed: max(0, min(100, percent)),
                resetsIn: resets,
                syncedMachines: machines,
                isDefault: isDefault
            )
        }
        profiles = mapped
    }

    private func applyLiveState(_ next: StateInfo) async {
        connected = true
        if !next.sameContent(as: state) {
            state = next
        }
        if let freshAsk = next.inbox.first(where: \.isActionableAsk) {
            peekItem = freshAsk
        } else if let current = peekItem, !next.inbox.contains(where: { $0.id == current.id }) {
            peekItem = nil
        }
    }

    // MARK: - Actions (Work in BOTH Live Mode & Demo Mode)

    public func answer(item: ItemInfo, key: String) {
        MeniscusHaptics.shared.dictationCommit()
        state.inbox.removeAll { $0.id == item.id }
        if peekItem?.id == item.id { peekItem = nil }
        if let idx = state.agents.firstIndex(where: { $0.pane == item.pane }) {
            state.agents[idx].status = "working"
        }
        if isDemoMode {
            let opt = item.options.first { $0.key == key }?.label ?? key
            statusMessage = "Answered \(item.agent): \(opt)"
            return
        }
        Task {
            _ = await transport?.answer(item: item.id, pane: item.pane, key: key)
            await refreshAll()
        }
    }

    public func dismiss(item id: Int) {
        MeniscusHaptics.shared.keyTap()
        state.inbox.removeAll { $0.id == id }
        if peekItem?.id == id { peekItem = nil }
        if isDemoMode { return }
        Task {
            _ = await transport?.dismiss(item: id)
            await refreshAll()
        }
    }

    public func dismissAllUpdates() {
        let ids = passiveUpdates.map(\.id)
        guard !ids.isEmpty else { return }
        MeniscusHaptics.shared.keyTap()
        state.inbox.removeAll { !$0.isLivePrompt }
        if isDemoMode { return }
        Task {
            for id in ids {
                _ = await transport?.dismiss(item: id)
            }
            await refreshAll()
        }
    }

    public func closeAgent(pane: String) {
        MeniscusHaptics.shared.modifierToggle()
        state.agents.removeAll { $0.pane == pane }
        state.inbox.removeAll { $0.pane == pane }
        if selectedAgentPane == pane {
            selectedAgentPane = state.railAgents.first?.pane
        }
        if isDemoMode {
            statusMessage = "Closed session"
            return
        }
        Task {
            _ = await transport?.closePane(pane)
            await refreshAll()
        }
    }

    public func focusAgentOnMac(pane: String) {
        MeniscusHaptics.shared.keyTap()
        if isDemoMode {
            statusMessage = "Focused on \(serverName)"
            return
        }
        guard let client = makeDirectAPIClient() else { return }
        Task {
            await client.focus(pane)
        }
    }

    public func fetchTerminalSnapshotText(pane: String) async -> String {
        if isDemoMode {
            return DemoFixtures.demoTerminalTranscript
        }
        guard let client = makeDirectAPIClient() else { return "" }
        return await client.pane(pane, lines: 200)
    }

    public func fetchFolders(query: String, machine: String? = nil) async -> [FolderInfo] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if isDemoMode {
            return DemoFixtures.folders.filter { folder in
                let m = Place.machine(folder.path)
                if let machine, !machine.isEmpty {
                    if machine == "." && !m.isEmpty { return false }
                    if machine != "." && m != machine { return false }
                }
                if q.isEmpty { return true }
                return "\(folder.name) \(folder.short) \(folder.path)".lowercased().contains(q)
            }
        }
        guard let client = makeDirectAPIClient() else { return [] }
        return await client.folders(query, machine: machine)
    }

    public func spawnSession(cwd: String, harnessSpec: String, prompt: String) async -> Bool {
        MeniscusHaptics.shared.dictationCommit()
        let (kind, profile) = ProfileSpec.split(harnessSpec)
        let folderName = (Place.path(cwd) as NSString).lastPathComponent
        let machine = Place.machine(cwd)
        if isDemoMode {
            let pane = (machine.isEmpty ? "core:" : "\(machine)/") + "pane-new-\(Int.random(in: 100...999))"
            let created = AgentInfo(
                pane: pane,
                name: "\(kind)-\(folderName)",
                kind: kind,
                status: "working",
                cwd: Place.path(cwd),
                title: prompt.isEmpty ? "\(harnessSpec) · \(folderName)" : prompt,
                seq: 1,
                session: "sess-\(UUID().uuidString.prefix(8))",
                parent: nil,
                profile: profile.isEmpty ? nil : profile,
                blockKind: nil
            )
            state.agents.insert(created, at: 0)
            selectedAgentPane = created.pane
            statusMessage = "Started \(harnessSpec) in \(folderName)"
            return true
        }
        guard let transport else { return false }
        do {
            _ = try await transport.spawn(cwd: cwd, kind: harnessSpec, text: prompt)
            await refreshAll()
            return true
        } catch {
            statusMessage = "Could not start session: \(error.localizedDescription)"
            return false
        }
    }

    public func replyToFeed(post: FeedPostInfo, body: String, choiceKey: String? = nil, resolve: Bool = false) {
        MeniscusHaptics.shared.dictationCommit()
        let reply = FeedReplyInfo(
            id: "local-\(UUID().uuidString.prefix(8))",
            at: Int(Date().timeIntervalSince1970 * 1000),
            author: "user",
            authorLabel: "You",
            body: body,
            choiceKey: choiceKey,
            images: nil,
            mediaPath: nil,
            mediaDisplayPath: nil,
            mediaIndex: nil,
            mediaCount: nil,
            mediaTimeMs: nil,
            via: "ios"
        )
        if let idx = feed.posts.firstIndex(where: { $0.id == post.id }) {
            feed.posts[idx].replies.append(reply)
            if resolve || choiceKey != nil {
                feed.posts[idx].status = "resolved"
                feed.posts[idx].needsAnswer = false
            }
        }
        if isDemoMode { return }
        Task {
            if let res = await transport?.replyFeed(postId: post.id, body: body, choiceKey: choiceKey, resolve: resolve) {
                feed.confirm(res, for: post.id)
            }
            await refreshAll()
        }
    }

    public func launchDesktop(_ desktop: DesktopInfo) {
        MeniscusHaptics.shared.modifierToggle()
        activeDesktop = desktop
        if isDemoMode {
            activeDesktopURL = nil
            return
        }
        Task {
            if let launch = await transport?.desktopLaunch(machine: desktop.id),
               let raw = launch.url ?? launch.cleanUrl,
               let url = URL(string: raw) {
                activeDesktopURL = url
            } else if let direct = desktop.directUrl ?? desktop.url, let url = URL(string: direct) {
                activeDesktopURL = url
            }
        }
    }

    public func exitDesktop() {
        MeniscusHaptics.shared.keyTap()
        activeDesktop = nil
        activeDesktopURL = nil
    }

    public func makeTerminalSocket(pane: String, cols: Int, rows: Int) -> URLSessionWebSocketTask? {
        guard !isDemoMode else { return nil }
        return transport?.openTerminalSocket(pane: pane, cols: cols, rows: rows)
    }

    public func sendAskPrompt(_ prompt: String, harness: String = "claude[tom]", targetPane: String? = nil) async -> String {
        MeniscusHaptics.shared.dictationCommit()
        if isDemoMode {
            let target = targetPane.flatMap { id in state.agents.first { $0.pane == id } } ?? state.agents.first
            let label = target?.label ?? "\(harness) · reflex"
            state.receipts.insert(
                ReceiptInfo(id: Int.random(in: 1000...9999), label: label, ok: true, detail: "Routed: \(prompt.prefix(48))", at: Int(Date().timeIntervalSince1970 * 1000)),
                at: 0
            )
            return "Routed to \(label)"
        }
        guard let transport else { return "Not connected" }
        do {
            if let pane = targetPane {
                let p = try await transport.send(pane: pane, text: prompt, label: prompt)
                return "Sent: \(p.label)"
            } else {
                let r = try await transport.route(text: prompt, dry: false)
                return r.route?.label ?? "Dispatched"
            }
        } catch {
            return "Error: \(error.localizedDescription)"
        }
    }

    public func resumeStopped(_ info: StoppedInfo) {
        MeniscusHaptics.shared.modifierToggle()
        stopped.removeAll { $0.pane == info.pane }
        let resumed = AgentInfo(
            pane: info.pane,
            name: info.name,
            kind: info.kind,
            status: "working",
            cwd: info.cwd,
            title: info.title_,
            seq: 1,
            session: info.session,
            parent: nil,
            profile: info.profile,
            blockKind: nil
        )
        state.agents.insert(resumed, at: 0)
        selectedAgentPane = resumed.pane
        if isDemoMode { return }
        guard let client = makeDirectAPIClient() else { return }
        Task {
            _ = try? await client.resume(
                cwd: Place.on(info.machine, info.cwd),
                kind: info.kind,
                profile: info.profile,
                session: info.session,
                mode: "resume",
                text: "",
                label: info.title_
            )
            await refreshAll()
        }
    }
}
