import WebKit
import Foundation
import ReflexShared
import Security
import SwiftUI
#if canImport(WidgetKit)
import WidgetKit
#endif

// MARK: - Shared App Group Snapshot for WidgetKit Quick-Connect

public struct ReflexWidgetMachine: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var online: Bool
    public var live: Bool
    public var locked: Bool
    public var workingAgents: Int
    public var blockedAgents: Int
    public var updatedAt: Date

    public init(
        id: String,
        name: String,
        online: Bool,
        live: Bool,
        locked: Bool,
        workingAgents: Int,
        blockedAgents: Int,
        updatedAt: Date
    ) {
        self.id = id
        self.name = name
        self.online = online
        self.live = live
        self.locked = locked
        self.workingAgents = workingAgents
        self.blockedAgents = blockedAgents
        self.updatedAt = updatedAt
    }
}

public struct ReflexWidgetSnapshot: Codable, Equatable, Sendable {
    public var machines: [ReflexWidgetMachine]
    public var updatedAt: Date

    public init(machines: [ReflexWidgetMachine], updatedAt: Date = Date()) {
        self.machines = machines
        self.updatedAt = updatedAt
    }
}

public enum ReflexWidgetStorageStatus: Equatable, Sendable {
    case available(suite: String)
    case unavailable(suite: String, reason: String)

    public var isAvailable: Bool {
        if case .available = self { return true }
        return false
    }

    public var diagnosticMessage: String {
        switch self {
        case .available(let suite):
            return "App Group active (\(suite))"
        case .unavailable(let suite, let reason):
            return "Widget sync unavailable (\(suite)): \(reason)"
        }
    }
}

public enum ReflexWidgetSnapshotStore {
    public static let suiteName = "group.ai.reflex.mobile"
    public static let storageKey = "reflex.widget.snapshot.v1"
    public static let widgetKind = "ReflexWidget"

    /// Returns the shared App Group UserDefaults when provisioned, or `nil` if unavailable.
    /// Never silently falls back to `.standard` (which is isolated from the Widget extension).
    public static func appGroupDefaults(suiteName: String = suiteName) -> UserDefaults? {
        UserDefaults(suiteName: suiteName)
    }

    public static func storageStatus(suiteName: String = suiteName) -> ReflexWidgetStorageStatus {
        guard UserDefaults(suiteName: suiteName) != nil else {
            return .unavailable(suite: suiteName, reason: "Shared App Group UserDefaults could not be opened")
        }
        if FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: suiteName) == nil {
            return .unavailable(suite: suiteName, reason: "App Group entitlement not provisioned in this build")
        }
        return .available(suite: suiteName)
    }

    @discardableResult
    public static func save(_ snapshot: ReflexWidgetSnapshot, defaults: UserDefaults? = nil) -> Bool {
        guard let store = defaults ?? Self.appGroupDefaults() else { return false }
        guard let data = try? JSONEncoder().encode(snapshot) else { return false }
        store.set(data, forKey: storageKey)
        #if canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: widgetKind)
        #endif
        return true
    }

    public static func load(defaults: UserDefaults? = nil) -> ReflexWidgetSnapshot? {
        guard let store = defaults ?? Self.appGroupDefaults(),
              let data = store.data(forKey: storageKey) else { return nil }
        return try? JSONDecoder().decode(ReflexWidgetSnapshot.self, from: data)
    }

    public static func clear(defaults: UserDefaults? = nil) {
        guard let store = defaults ?? Self.appGroupDefaults() else { return }
        store.removeObject(forKey: storageKey)
        #if canImport(WidgetKit)
        WidgetCenter.shared.reloadTimelines(ofKind: widgetKind)
        #endif
    }

    public static func buildSnapshot(
        desktops: [DesktopInfo],
        agents: [AgentInfo],
        lockedDesktopIDs: Set<String> = [],
        now: Date = Date()
    ) -> ReflexWidgetSnapshot {
        let machines = desktops.map { desktop -> ReflexWidgetMachine in
            let matchingAgents = agents.filter { agent in
                if desktop.local {
                    return agent.machine.isEmpty || agent.machine == desktop.id || agent.machine == desktop.name
                }
                return agent.machine == desktop.id || agent.machine == desktop.name
            }
            let working = matchingAgents.filter { $0.status == "working" }.count
            let blocked = matchingAgents.filter { $0.status == "blocked" }.count
            let phase = desktop.phase.lowercased()
            let isLive = phase == "running" || phase == "live"
            let isLocked = lockedDesktopIDs.contains(desktop.id) || phase == "locked"
            return ReflexWidgetMachine(
                id: desktop.id,
                name: desktop.name,
                online: desktop.online,
                live: isLive,
                locked: isLocked,
                workingAgents: working,
                blockedAgents: blocked,
                updatedAt: now
            )
        }
        return ReflexWidgetSnapshot(machines: machines, updatedAt: now)
    }
}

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

public enum TerminalStreamMode: String, CaseIterable, Identifiable, Sendable {
    case auto = "auto"
    case single = "single"
    case bytes = "bytes"
    case raw = "raw"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .auto: return "Auto"
        case .single: return "Single"
        case .bytes: return "Bytes"
        case .raw: return "Raw"
        }
    }

    public var queryParam: String {
        switch self {
        case .auto, .single: return "screen-v1"
        case .bytes: return "bytes"
        case .raw: return "raw"
        }
    }

    public var gzipEnabled: Bool {
        self != .raw
    }
}

@MainActor
public final class ReflexMobileStore: ObservableObject {
    @Published public var selectedTab: MobileTab = .agents
    #if DEBUG
    var feedSession = FeedSession()
    #endif
    // A pairing owns its WebKit preferences (keyboard shortcuts and drafts).
    // A new pairing never reuses a prior Mac's storage, even at the same URL.
    private static let webStoreKey = "reflex.webStore"
    private(set) lazy var webDataStore: WKWebsiteDataStore = {
        guard !serverURLString.isEmpty, !isDemoMode else { return .nonPersistent() }
        let saved = UserDefaults.standard.string(forKey: Self.webStoreKey).flatMap(UUID.init(uuidString:))
        let id = saved ?? UUID()
        UserDefaults.standard.set(id.uuidString, forKey: Self.webStoreKey)
        return WKWebsiteDataStore(forIdentifier: id)
    }()

    private func resetWebSession(pairing: Bool) {
        let previous = webDataStore
        if pairing {
            let id = UUID()
            UserDefaults.standard.set(id.uuidString, forKey: Self.webStoreKey)
            webDataStore = WKWebsiteDataStore(forIdentifier: id)
        } else {
            UserDefaults.standard.removeObject(forKey: Self.webStoreKey)
            webDataStore = .nonPersistent()
        }
        // WebKit can still have a view attached until SwiftUI dismantles it.
        if let id = previous.identifier {
            previous.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {
                WKWebsiteDataStore.remove(forIdentifier: id) { _ in }
            }
        }
    }

    @Published public private(set) var isDemoMode: Bool
    @Published public private(set) var connected: Bool = false
    @Published public private(set) var connecting = false
    @Published public private(set) var transportBackend: ReflexCoreTransportBackend = .offlineDemo
    @Published public private(set) var rustCoreReport: ReflexRustSelfTestReport

    @Published public var serverURLString: String
    @Published public var serverToken: String
    @Published public var serverName: String = "Mac Studio"

    @Published public var state: StateInfo = .empty
    @Published public var feed: FeedSnapshotResponse = .empty
    @Published public var stopped: [StoppedInfo] = []
    @Published public var desktops: [DesktopInfo] = []
    @Published public var desktopSettings: VoxlStreamSettings? = nil
    @Published public var desktopSettingsArgs: [String] = []
    @Published public var startingDesktopIDs: Set<String> = []
    @Published public var desktopsLoading: Bool = false
    @Published public var profiles: [DemoProfileCard] = []
    @Published public var profilesLoading: Bool = false
    @Published public var profilesError: String? = nil

    @Published public var selectedAgentPane: String? = nil
    @Published public var activeDesktop: DesktopInfo? = nil
    @Published public var activeDesktopURL: URL? = nil
    @Published public var activeDesktopReadOnly: Bool = false
    @Published public var desktopLaunchError: String? = nil
    @Published public var peekItem: ItemInfo? = nil
    @Published public var pendingDeepLink: ReflexDeepLink? = nil
    @Published public var pendingDeepLinkExpiresAt: Date? = nil
    @Published public var pendingDeepLinkAttempts: Int = 0
    @Published public var pendingDesktopOpenID: String? = nil
    @Published public var hasLoadedDesktopInventory: Bool = false
    @Published public var hasLoadedStateInventory: Bool = false
    @Published public var lockedDesktopIDs: Set<String> = []
    @Published public var unlockRequestDesktopID: String? = nil
    @Published public var unlockFocusToken: Int = 0
    @Published public private(set) var widgetStorageStatus: ReflexWidgetStorageStatus = ReflexWidgetSnapshotStore.storageStatus()
    var askDraft = AskDraft()
    @Published public var showPairingSheet: Bool = false

    @Published public var appearanceMode: AppAppearanceMode = {
        let raw = UserDefaults.standard.string(forKey: "reflex.appearance") ?? AppAppearanceMode.system.rawValue
        return AppAppearanceMode(rawValue: raw) ?? .system
    }() {
        didSet {
            UserDefaults.standard.set(appearanceMode.rawValue, forKey: "reflex.appearance")
        }
    }

    @Published public var terminalThemeName: String = {
        UserDefaults.standard.string(forKey: "reflex.term") ?? ReflexTerminalThemes.autoName
    }() {
        didSet {
            UserDefaults.standard.set(terminalThemeName, forKey: "reflex.term")
            followSystemTerminalTheme = (terminalThemeName == ReflexTerminalThemes.autoName)
            if terminalThemeName != ReflexTerminalThemes.autoName {
                selectedTheme = ReflexTerminalThemes.theme(named: terminalThemeName, colorScheme: .dark)
            }
        }
    }

    @Published public var selectedTheme: TermTheme = ReflexTerminalThemes.tokyoNight
    @Published public var followSystemTerminalTheme: Bool = {
        (UserDefaults.standard.string(forKey: "reflex.term") ?? ReflexTerminalThemes.autoName) == ReflexTerminalThemes.autoName
    }() {
        didSet {
            if followSystemTerminalTheme && terminalThemeName != ReflexTerminalThemes.autoName {
                terminalThemeName = ReflexTerminalThemes.autoName
            }
        }
    }

    @Published public var terminalFontSize: Double = {
        let saved = UserDefaults.standard.double(forKey: "reflex.fs")
        return saved >= 9 && saved <= 22 ? saved : 12.0
    }() {
        didSet {
            let clamped = max(9.0, min(22.0, terminalFontSize))
            if clamped != terminalFontSize { terminalFontSize = clamped; return }
            UserDefaults.standard.set(clamped, forKey: "reflex.fs")
        }
    }

    @Published public var scaleObserver: Bool = {
        UserDefaults.standard.object(forKey: "reflex.scaleObs") as? Bool ?? true
    }() {
        didSet {
            UserDefaults.standard.set(scaleObserver, forKey: "reflex.scaleObs")
        }
    }

    @Published public var useAskImages: Bool = {
        UserDefaults.standard.object(forKey: "reflex.askImages") as? Bool ?? true
    }() {
        didSet {
            UserDefaults.standard.set(useAskImages, forKey: "reflex.askImages")
        }
    }

    @Published public private(set) var decisionImagesAvailable = false

    @Published public var terminalStreamMode: TerminalStreamMode = {
        let raw = UserDefaults.standard.string(forKey: "reflex.stream") ?? TerminalStreamMode.auto.rawValue
        return TerminalStreamMode(rawValue: raw) ?? .auto
    }() {
        didSet {
            UserDefaults.standard.set(terminalStreamMode.rawValue, forKey: "reflex.stream")
        }
    }

    /// Resolves the active Terminal palette: follows system Light/Dark (Tokyo Night Day / Tokyo Night)
    /// when `"Auto"` is selected, or returns one of the 8 canonical web terminal themes.
    public func resolvedTerminalTheme(for colorScheme: ColorScheme) -> TermTheme {
        if followSystemTerminalTheme || terminalThemeName == ReflexTerminalThemes.autoName {
            return ReflexTerminalThemes.theme(named: ReflexTerminalThemes.autoName, colorScheme: colorScheme)
        }
        return ReflexTerminalThemes.theme(named: terminalThemeName, colorScheme: colorScheme)
    }

    public func selectTerminalTheme(named name: String) {
        terminalThemeName = name
    }

    @Published public var gateMode: String = "harmless"
    @Published public var optimisticEchoEnabled: Bool = {
        UserDefaults.standard.object(forKey: "reflex.echo") as? Bool ?? true
    }() {
        didSet {
            UserDefaults.standard.set(optimisticEchoEnabled, forKey: "reflex.echo")
        }
    }
    @Published public var statusMessage: String? = nil

    public var isSecureOrigin: Bool {
        if isDemoMode { return true }
        guard let url = URL(string: serverURLString) else { return false }
        if url.scheme?.lowercased() == "https" { return true }
        let host = (url.host ?? "").lowercased()
        return host == "localhost" || host == "127.0.0.1" || host == "::1"
    }

    public var connectionOriginSummary: String {
        if isDemoMode { return "Demo Mode (local fixtures)" }
        guard let url = URL(string: serverURLString), !serverURLString.isEmpty else { return "Not paired" }
        let mode = url.scheme?.lowercased() == "https" ? "HTTPS" : (isSecureOrigin ? "Local" : "HTTP")
        return "\(url.absoluteString) (\(mode))"
    }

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
        #if DEBUG
        self.isDemoMode = demoMode
        #else
        self.isDemoMode = false
        #endif

        if isDemoMode {
            #if DEBUG
            loadDemoFixtures()
            #endif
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

    #if DEBUG
    public func loadDemoFixtures() {
        decisionImagesAvailable = true
        stopSync()
        isDemoMode = true
        connected = true
        transportBackend = .offlineDemo
        state = DemoFixtures.state
        feed = DemoFixtures.feedSnapshot
        stopped = DemoFixtures.stopped
        desktops = DemoFixtures.desktops
        desktopSettings = VoxlStreamSettings()
        desktopSettingsArgs = ["--preset", "superfast", "--crf", "18", "--fps", "60"]
        profiles = DemoFixtures.profiles
        peekItem = DemoFixtures.inbox.first
        selectedAgentPane = DemoFixtures.agents.first?.pane
    }

    #endif

    public func configureServer(url: URL, token: String, name: String? = nil) {
        #if DEBUG
        feedSession = FeedSession()
        #endif
        decisionImagesAvailable = false
        resetWebSession(pairing: true)
        askDraft = AskDraft()
        desktopSettings = nil
        desktopSettingsArgs = []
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
        hasLoadedDesktopInventory = false
        hasLoadedStateInventory = false
        lockedDesktopIDs = []
        unlockRequestDesktopID = nil
        clearPendingDeepLink()
        ReflexNotificationManager.shared.updateOrigin(serverURLString: serverURLString)
        connectConfiguredServer()
    }

    public func unpair() {
        #if DEBUG
        feedSession = FeedSession()
        #endif
        decisionImagesAvailable = false
        resetWebSession(pairing: false)
        askDraft = AskDraft()
        desktopSettings = nil
        desktopSettingsArgs = []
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
        hasLoadedDesktopInventory = false
        hasLoadedStateInventory = false
        lockedDesktopIDs = []
        unlockRequestDesktopID = nil
        clearPendingDeepLink()
        ReflexWidgetSnapshotStore.clear()
        ReflexNotificationManager.shared.reset()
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
        connecting = true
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
            var refreshRouting = Date.distantPast
            while !Task.isCancelled {
                if Date() >= refreshRouting, let client = self?.makeDirectAPIClient() {
                    struct Config: Decodable { let ok: Bool; let decisionImages: Bool }
                    let config = try? await client.get("/api/config", as: Config.self)
                    guard !Task.isCancelled else { return }
                    self?.decisionImagesAvailable = config?.ok == true && config?.decisionImages == true
                    refreshRouting = Date().addingTimeInterval(60)
                }
                await self?.refreshAll()
                try? await Task.sleep(for: .seconds(4))
            }
        }
    }

    public func stopSync() {
        connecting = false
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
            guard !Task.isCancelled else { return }
            connecting = false
            connected = false
        }
        if var snap = await transport.fetchFeed(project: nil) {
            if selectedTab == .feed { snap.retainLoaded(from: feed) }
            feed = snap
        }
        await refreshDesktops(quiet: true)
        if let st = try? await transport.fetchStopped() {
            stopped = st
        }
        await loadLiveProfiles()
    }

    public func refreshDesktops(quiet: Bool = false) async {
        if isDemoMode {
            if desktopSettings == nil { desktopSettings = VoxlStreamSettings() }
            return
        }
        if !quiet { desktopsLoading = true }
        defer { if !quiet { desktopsLoading = false } }
        if let list = await transport?.fetchDesktops() {
            desktops = list
            hasLoadedDesktopInventory = true
            persistLiveWidgetSnapshot()
            ReflexNotificationManager.shared.reconcile(
                state: state,
                desktops: desktops,
                isDemoMode: isDemoMode,
                serverURLString: serverURLString
            )
        }
        if let client = makeDirectAPIClient(), let sRes = await client.desktopSettings(), sRes.ok {
            if let s = sRes.settings {
                desktopSettings = s
            }
            if let args = sRes.args {
                desktopSettingsArgs = args
            }
        }
    }

    static let resizeHint = "Use the closest available display mode. Portrait requires a portrait mode on the Mac. Changing this setting can restart the stream."

    public func updateDesktopSettings(_ patch: [String: Any]) async {
        if isDemoMode {
            var current = desktopSettings ?? VoxlStreamSettings()
            if let p = patch["profile"] as? String {
                current.profile = p
                switch p {
                case "sharp":
                    current.preset = "superfast"; current.crf = 18; current.paintoverCrf = 12; current.minKbps = 2000; current.maxKbps = 45000; current.framerate = 60
                case "balanced":
                    current.preset = "veryfast"; current.crf = 22; current.paintoverCrf = 16; current.minKbps = 1500; current.maxKbps = 20000; current.framerate = 60
                case "low-bandwidth":
                    current.preset = "ultrafast"; current.crf = 28; current.paintoverCrf = 22; current.minKbps = 800; current.maxKbps = 6000; current.framerate = 30
                case "stock":
                    current.preset = "ultrafast"; current.crf = 23; current.paintoverCrf = 18; current.minKbps = 2000; current.maxKbps = 16000; current.framerate = 60
                default: break
                }
            }
            if let v = patch["showStats"] as? Bool { current.showStats = v }
            if let v = patch["audioEnabled"] as? Bool { current.audioEnabled = v }
            if let v = patch["audioBuffer"] as? String { current.audioBuffer = v }
            if let v = patch["enableResize"] as? Bool { current.enableResize = v }
            if let v = patch["enableClipboard"] as? String { current.enableClipboard = v }
            if let v = patch["preset"] as? String { current.preset = v; current.profile = "custom" }
            if let v = patch["crf"] as? Int { current.crf = v; current.profile = "custom" }
            if let v = patch["paintoverCrf"] as? Int { current.paintoverCrf = v; current.profile = "custom" }
            if let v = patch["paintoverBurst"] as? Int { current.paintoverBurst = v; current.profile = "custom" }
            if let v = patch["paintoverDelayMs"] as? Int { current.paintoverDelayMs = v; current.profile = "custom" }
            if let v = patch["framerate"] as? Int { current.framerate = v; current.profile = "custom" }
            if let v = patch["minKbps"] as? Int { current.minKbps = v; current.profile = "custom" }
            if let v = patch["maxKbps"] as? Int { current.maxKbps = v; current.profile = "custom" }
            if let v = patch["encoderThreads"] as? Int { current.encoderThreads = v; current.profile = "custom" }
            if let v = patch["convertThreads"] as? Int { current.convertThreads = v; current.profile = "custom" }
            if let v = patch["maxCapturePixels"] as? Int { current.maxCapturePixels = v; current.profile = "custom" }
            if let v = patch["captureScale"] as? Double { current.captureScale = v; current.profile = "custom" }
            if let v = patch["audioBitrate"] as? Int { current.audioBitrate = v; current.profile = "custom" }
            if let v = patch["scrollPxPerNotch"] as? Int { current.scrollPxPerNotch = v; current.profile = "custom" }
            if let v = patch["stripes"] as? Int { current.stripes = v; current.profile = "custom" }
            if let v = patch["coalesceUs"] as? Int { current.coalesceUs = v; current.profile = "custom" }
            if let v = patch["adaptiveThreads"] as? Bool { current.adaptiveThreads = v; current.profile = "custom" }
            if let v = patch["showCursor"] as? Bool { current.showCursor = v; current.profile = "custom" }
            desktopSettings = current
            desktopSettingsArgs = ["--preset", current.preset, "--crf", "\(current.crf)", "--fps", "\(current.framerate)"]
            statusMessage = "Stream settings saved"
            return
        }
        guard let client = makeDirectAPIClient() else { return }
        if let res = await client.updateDesktopSettings(patch), res.ok {
            if let s = res.settings { desktopSettings = s }
            if let args = res.args { desktopSettingsArgs = args }
            statusMessage = (res.restarted == true) ? "Stream quality updated (restarting stream…)" : "Stream settings saved"
        } else {
            statusMessage = "Could not save stream settings"
        }
    }

    public func stopDesktop(_ machine: String) async {
        MeniscusHaptics.shared.modifierToggle()
        if isDemoMode {
            if let idx = desktops.firstIndex(where: { $0.id == machine }) {
                desktops[idx].phase = "ready"
                desktops[idx].viewers = 0
            }
            if activeDesktop?.id == machine { exitDesktop() }
            statusMessage = "Desktop stream stopped"
            return
        }
        _ = await transport?.desktopStop(machine: machine)
        if activeDesktop?.id == machine { exitDesktop() }
        await refreshDesktops(quiet: true)
        statusMessage = "Desktop stream stopped"
    }

    public func desktopControl(machine: String, id: String, action: String) async {
        MeniscusHaptics.shared.modifierToggle()
        if action == "pause", let desktop = desktops.first(where: { $0.id == machine }) {
            if !isDemoMode, let client = makeDirectAPIClient() {
                _ = await client.desktopControl(machine, id: id, action: "pause")
            }
            launchDesktop(desktop, readOnly: false)
            return
        }
        if isDemoMode {
            if let idx = desktops.firstIndex(where: { $0.id == machine }), var cua = desktops[idx].cua {
                switch action {
                case "approve", "resume": cua.state = "active"; desktops[idx].cua = cua
                case "pause": cua.state = "paused"; desktops[idx].cua = cua
                case "stop": desktops[idx].cua = nil
                default: break
                }
            }
            statusMessage = "Updated agent desktop control (\(action))"
            return
        }
        guard let client = makeDirectAPIClient() else { return }
        let ok = await client.desktopControl(machine, id: id, action: action)
        statusMessage = ok ? "Updated desktop control" : "Control state changed"
        await refreshDesktops(quiet: true)
    }

    public func openDesktopPermissions(machine: String, pane: String) async {
        MeniscusHaptics.shared.keyTap()
        if isDemoMode {
            statusMessage = "Opened \(pane == "screen" ? "Screen Recording" : "Accessibility") Settings on \(machine)"
            return
        }
        guard let client = makeDirectAPIClient() else { return }
        let req = client.request("/api/desktops/permissions", body: ["machine": machine, "pane": pane], timeout: 8)
        if let (data, _) = try? await URLSession.shared.data(for: req),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            statusMessage = (json["message"] as? String) ?? ((json["ok"] as? Bool) == true ? "Opened System Settings" : "Could not open System Settings")
        } else {
            statusMessage = "Could not open System Settings"
        }
    }

    func makeDirectAPIClient() -> ReflexAPIClient? {
        guard !isDemoMode, let url = URL(string: serverURLString), !serverURLString.isEmpty else { return nil }
        return ReflexAPIClient(base: url, token: serverToken)
    }

    public func loadLiveProfiles() async {
        if isDemoMode {
            profiles = DemoFixtures.profiles
            profilesError = nil
            return
        }
        guard let client = makeDirectAPIClient() else { return }
        profilesLoading = true
        profilesError = nil
        defer { profilesLoading = false }

        let req = client.request("/api/profiles", timeout: 10)
        guard let (data, _) = try? await URLSession.shared.data(for: req),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (json["ok"] as? Bool) == true,
              let rawList = json["profiles"] as? [[String: Any]] else {
            profilesError = "Couldn't refresh profiles. Check your connection and try again."
            return
        }
        let mapped: [DemoProfileCard] = rawList.compactMap { item in
            let rawName = (item["name"] as? String) ?? (item["spec"] as? String) ?? ""
            let rawKind = (item["kind"] as? String) ?? (item["harness"] as? String) ?? ""
            let rawProf = (item["profile"] as? String)
            let spec = !rawName.isEmpty ? rawName : ProfileSpec.spec(rawKind, rawProf)
            let baseKind = HarnessIdentity.baseKind(rawKind.isEmpty ? spec : rawKind)
            guard !spec.isEmpty else { return nil }

            let usage = item["usage"] as? [String: Any]
            let status = item["status"] as? [String: Any]
            let isDefault = (item["isDefault"] as? Bool) ?? (item["default"] as? Bool) ?? false

            let plan = (usage?["plan"] as? String) ?? (item["plan"] as? String) ?? ""
            let usageAt = (usage?["at"] as? Int) ?? (usage?["at"] as? Double).map(Int.init)
            let usageStale = (usage?["stale"] as? Bool) ?? false

            let rawWindows = usage?["windows"] as? [[String: Any]] ?? []
            let parsedWindows: [ProfileUsageWindow] = rawWindows.compactMap { w in
                guard let label = w["label"] as? String else { return nil }
                let pct = (w["percent"] as? Int) ?? (w["percent"] as? Double).map { Int($0.rounded()) } ?? 0
                let resetsAt = (w["resetsAt"] as? Int) ?? (w["resetsAt"] as? Double).map(Int.init)
                return ProfileUsageWindow(label: label, percent: pct, resetsAtMs: resetsAt)
            }

            let fallbackPct = (item["percentUsed"] as? Int)
                ?? (usage?["percentUsed"] as? Int)
                ?? (usage?["percent"] as? Int)
                ?? parsedWindows.first?.percent
                ?? 0
            let fallbackWindow = (item["window"] as? String)
                ?? (usage?["window"] as? String)
                ?? parsedWindows.first?.label
                ?? "Usage"
            let fallbackResets = (item["resetsIn"] as? String)
                ?? (usage?["resetsIn"] as? String)
                ?? (usage?["summary"] as? String)
                ?? "Active"

            let refreshOwner = status?["owner"] as? String
            let tokenExpiresMs = (status?["expires"] as? Int) ?? (status?["expires"] as? Double).map(Int.init)
            let statusWarning = (status?["warning"] as? Bool) ?? false
            let currentMachines = (status?["current"] as? [String]) ?? (item["machines"] as? [String]) ?? []
            let behindMachines = (status?["behind"] as? [String]) ?? []

            return DemoProfileCard(
                id: spec,
                spec: spec,
                harness: baseKind.isEmpty ? "claude" : baseKind,
                plan: plan,
                windowLabel: fallbackWindow,
                percentUsed: max(0, min(100, fallbackPct)),
                resetsIn: fallbackResets,
                syncedMachines: currentMachines,
                behindMachines: behindMachines,
                refreshOwner: refreshOwner,
                tokenExpiresMs: tokenExpiresMs,
                statusWarning: statusWarning,
                usageUpdatedAtMs: usageAt,
                usageStale: usageStale,
                windows: parsedWindows,
                isDefault: isDefault
            )
        }
        profiles = mapped
    }

    private func applyLiveState(_ next: StateInfo) async {
        connecting = false
        connected = true
        hasLoadedStateInventory = true
        if !next.sameContent(as: state) {
            state = next
        }
        if let freshAsk = next.inbox.first(where: \.isActionableAsk) {
            peekItem = freshAsk
        } else if let current = peekItem, !next.inbox.contains(where: { $0.id == current.id }) {
            peekItem = nil
        }
        persistLiveWidgetSnapshot()
        ReflexNotificationManager.shared.reconcile(
            state: state,
            desktops: desktops,
            isDemoMode: isDemoMode,
            serverURLString: serverURLString
        )
    }

    public func persistLiveWidgetSnapshot() {
        guard !isDemoMode, !needsPairing else { return }
        widgetStorageStatus = ReflexWidgetSnapshotStore.storageStatus()
        let snapshot = ReflexWidgetSnapshotStore.buildSnapshot(
            desktops: desktops,
            agents: state.railAgents,
            lockedDesktopIDs: lockedDesktopIDs
        )
        if !ReflexWidgetSnapshotStore.save(snapshot) {
            widgetStorageStatus = .unavailable(
                suite: ReflexWidgetSnapshotStore.suiteName,
                reason: "Failed to persist snapshot to shared App Group container"
            )
        }
    }

    public func updateDesktopLockState(desktopID: String, locked: Bool) {
        guard !desktopID.isEmpty else { return }
        if locked {
            lockedDesktopIDs.insert(desktopID)
        } else {
            lockedDesktopIDs.remove(desktopID)
            if unlockRequestDesktopID == desktopID {
                unlockRequestDesktopID = nil
            }
        }
        persistLiveWidgetSnapshot()
    }

    public func requestDesktopUnlock(desktopID: String) {
        let trimmed = desktopID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isDemoMode, !needsPairing else { return }
        lockedDesktopIDs.insert(trimmed)
        persistLiveWidgetSnapshot()
        unlockRequestDesktopID = trimmed
    }

    public func handOffManualPasswordUnlock(desktopID: String) {
        if unlockRequestDesktopID == desktopID {
            unlockRequestDesktopID = nil
        }
        unlockFocusToken += 1
        statusMessage = "Enter your macOS password on the remote login screen."
    }

    public static let deepLinkTTLSeconds: TimeInterval = 15
    public static let deepLinkMaxInventoryAttempts: Int = 2

    public func clearPendingDeepLink() {
        pendingDeepLink = nil
        pendingDeepLinkExpiresAt = nil
        pendingDeepLinkAttempts = 0
        pendingDesktopOpenID = nil
    }

    @discardableResult
    public func expirePendingDeepLinkIfNeeded(now: Date = Date()) -> Bool {
        guard pendingDeepLink != nil else { return false }
        if let expiresAt = pendingDeepLinkExpiresAt, now >= expiresAt {
            clearPendingDeepLink()
            return true
        }
        if pendingDeepLinkAttempts >= Self.deepLinkMaxInventoryAttempts {
            clearPendingDeepLink()
            return true
        }
        return false
    }

    public func noteDeepLinkInventoryCheck(resolved: Bool, now: Date = Date()) {
        if resolved {
            pendingDeepLink = nil
            pendingDeepLinkExpiresAt = nil
            pendingDeepLinkAttempts = 0
            return
        }
        pendingDeepLinkAttempts += 1
        _ = expirePendingDeepLinkIfNeeded(now: now)
    }

    public func matchedDesktop(for rawID: String) -> DesktopInfo? {
        desktops.first(where: { $0.id == rawID || $0.name == rawID })
    }

    @discardableResult
    public func handleDeepLinkURL(_ url: URL) -> Bool {
        guard let link = ReflexDeepLink.parse(url) else { return false }
        handleDeepLink(link)
        return true
    }

    public func handleDeepLink(_ link: ReflexDeepLink, now: Date = Date()) {
        switch link {
        case .pair:
            clearPendingDeepLink()
            if !needsPairing {
                showPairingSheet = true
            }
        case .desktops:
            clearPendingDeepLink()
            selectedTab = .desktops
        case .approval(_, let pane, let machine, _):
            if let pane, !pane.isEmpty {
                pendingDeepLink = link
                pendingDeepLinkExpiresAt = now.addingTimeInterval(Self.deepLinkTTLSeconds)
                pendingDeepLinkAttempts = 0
                selectedTab = .agents
                selectedAgentPane = pane
            } else if let machine, !machine.isEmpty {
                openDesktopDeepLink(id: machine, link: link, now: now)
            } else {
                clearPendingDeepLink()
                selectedTab = .agents
            }
        case .desktop(let id):
            openDesktopDeepLink(id: id, link: link, now: now)
        }
    }

    public func consumePendingDesktopOpen(id: String) {
        if pendingDesktopOpenID == id {
            pendingDesktopOpenID = nil
        }
        let matchedName = desktops.first(where: { $0.id == id })?.name
        switch pendingDeepLink {
        case .desktop(let target) where target == id || (matchedName != nil && target == matchedName):
            pendingDeepLink = nil
            pendingDeepLinkExpiresAt = nil
            pendingDeepLinkAttempts = 0
        case .approval(_, _, let machine, _) where machine == id || (matchedName != nil && machine == matchedName):
            pendingDeepLink = nil
            pendingDeepLinkExpiresAt = nil
            pendingDeepLinkAttempts = 0
        default:
            break
        }
    }

    private func openDesktopDeepLink(id: String, link: ReflexDeepLink, now: Date) {
        if let matched = matchedDesktop(for: id) {
            selectedTab = .desktops
            pendingDeepLink = link
            pendingDeepLinkExpiresAt = now.addingTimeInterval(Self.deepLinkTTLSeconds)
            pendingDeepLinkAttempts = 0
            pendingDesktopOpenID = matched.id
            if isDemoMode {
                launchDesktop(matched, readOnly: false)
                clearPendingDeepLink()
            }
            return
        }
        if isDemoMode || hasLoadedDesktopInventory {
            // Inventory is already loaded and does not contain this desktop ID — reject cleanly
            // instead of hijacking tabs or dispatching an unvalidated desktop ID.
            clearPendingDeepLink()
            statusMessage = "Desktop '\(id)' is not available on this paired Mac."
            return
        }
        // Cold launch before first desktop inventory load: wait for inventory with a bounded TTL.
        pendingDeepLink = link
        pendingDeepLinkExpiresAt = now.addingTimeInterval(Self.deepLinkTTLSeconds)
        pendingDeepLinkAttempts = 0
        pendingDesktopOpenID = nil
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

    #if DEBUG
    func liveAuthor(of post: FeedPostInfo) -> AgentInfo? {
        if let author = state.agents.first(where: { $0.pane == post.authorPane }) { return author }
        guard let id = post.authorSession, !id.isEmpty else { return nil }
        let machine = post.machine.isEmpty ? PaneAddress.machine(of: post.authorPane) : post.machine
        return state.agents.first {
            $0.machine == machine && !$0.session.isEmpty &&
                ($0.session == id || $0.session.hasSuffix("_" + id + ".jsonl") || id.hasSuffix("_" + $0.session + ".jsonl"))
        }
    }

    func canResumeAuthor(of post: FeedPostInfo) -> Bool {
        if isDemoMode { return stopped.contains { $0.pane == post.authorPane } }
        let kind = post.authorKind.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return !post.cwd.isEmpty && HarnessCapabilities.feedResume.contains(kind)
            && (kind != "amp" || !(post.authorSession ?? "").isEmpty)
    }

    func resumeAuthor(of post: FeedPostInfo) async -> String? {
        if isDemoMode {
            guard let session = stopped.first(where: { $0.pane == post.authorPane }) else { return nil }
            resumeStopped(session)
            return session.pane
        }
        let session = feedSession
        guard let client = makeDirectAPIClient(), let transport,
              let result = await client.feedOpen(id: post.id), result.ok,
              let pane = result.pane, !pane.isEmpty else { return nil }
        let next = try? await transport.fetchState()
        guard session === feedSession else { return nil }
        if let next { await applyLiveState(next) }
        return state.agents.contains(where: { $0.pane == pane }) ? pane : nil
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

    #endif

    public func launchDesktop(_ desktop: DesktopInfo, readOnly: Bool = false) {
        MeniscusHaptics.shared.modifierToggle()
        activeDesktop = desktop
        activeDesktopReadOnly = readOnly
        desktopLaunchError = nil
        if isDemoMode {
            activeDesktopURL = nil
            return
        }

        activeDesktop = nil
        selectedTab = .desktops
    }

    public func exitDesktop() {
        MeniscusHaptics.shared.keyTap()
        activeDesktop = nil
        activeDesktopURL = nil
        activeDesktopReadOnly = false
        desktopLaunchError = nil
    }

    public func makeTerminalSocket(pane: String, cols: Int, rows: Int) -> URLSessionWebSocketTask? {
        guard !isDemoMode else { return nil }
        return transport?.openTerminalSocket(
            pane: pane,
            cols: cols,
            rows: rows,
            stream: terminalStreamMode.queryParam,
            gzip: terminalStreamMode.gzipEnabled
        )
    }

    func fetchCandidates(
        text: String,
        harness: String? = nil,
        machine: String? = nil,
        images: [String] = []
    ) async -> AskRanking? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if isDemoMode {
            let lower = trimmed.lowercased()
            let ranked: [AskRanking.Choice] = state.railAgents.enumerated().map { idx, ag in
                let hay = "\(ag.title) \(ag.name) \(ag.kind) \(ag.cwd) \(ag.machine)".lowercased()
                let tokens = lower.split(separator: " ").map(String.init)
                let hits = tokens.filter { hay.contains($0) }.count
                let pct = min(98, max(54, 72 + hits * 11 - idx * 4))
                return AskRanking.Choice(
                    bp: pct * 100,
                    label: ag.title.isEmpty ? ag.name : ag.title,
                    action: AskRanking.Action(type: "send", pane: ag.pane, cwd: ag.cwd, kind: ag.kind)
                )
            }.sorted { $0.bp > $1.bp }
            return AskRanking(ok: true, ranked: ranked)
        }
        guard let client = makeDirectAPIClient() else { return nil }
        var body: [String: Any] = ["text": trimmed, "memory": ""]
        if let machine { body["machine"] = machine }
        if let harness {
            let spec = ProfileSpec.split(harness)
            body["harness"] = spec.kind
            body["profile"] = spec.profile
        }
        if useAskImages && decisionImagesAvailable {
            // reflexd accepts raw JPEG base64, up to 512 KiB per preview.
            let previews = images.prefix(4).filter { $0.hasPrefix("/9j/") && $0.utf8.count <= 524_288 }
            if !previews.isEmpty { body["images"] = previews }
        }
        return try? await client.post("/api/candidates", body, as: AskRanking.self)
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
