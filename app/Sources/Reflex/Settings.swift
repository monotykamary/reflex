import AppKit
import Foundation
import Security

// User settings (UserDefaults) plus the two secrets: the daemon token (a file
// only this user can read) and an optional Jev API key (Keychain).

final class Settings: ObservableObject {
    static let shared = Settings()

    /// A separate profile (REFLEX_PROFILE=<folder>): its own settings, support
    /// folder, Keychain entry and port — Reflex as a new user meets it, on the
    /// same Mac, without touching the real one. For testing first runs.
    static let profile: String? = ProcessInfo.processInfo.environment["REFLEX_PROFILE"]
    static let profileKey: String? = profile.map { "profile" + $0.replacingOccurrences(of: "/", with: ".") }
    private let d = Settings.profileKey.flatMap { UserDefaults(suiteName: "dev.reflex." + $0) } ?? .standard

    @Published var roots: String {
        didSet {
            d.set(roots, forKey: "roots")
            writeProjectSettings()
        }
    }
    @Published var harness: String { didSet { d.set(harness, forKey: "harness"); Settings.writeDaemonSettings(harness: harness, defaultMachine: defaultMachine) } }
    /// Optional custom `--model` override per harness (`claude`, `codex`, `agy`, `pi`, `pi-fabric`).
    @Published var harnessModels: [String: String] {
        didSet {
            d.set(harnessModels, forKey: "harnessModels")
            Settings.writeDaemonSettings(harness: harness, defaultMachine: defaultMachine, harnessModels: harnessModels)
        }
    }

    func model(for harnessKind: String) -> String {
        harnessModels[harnessKind] ?? ""
    }

    func setModel(_ value: String, for harnessKind: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        var next = harnessModels
        if trimmed.isEmpty {
            next.removeValue(forKey: harnessKind)
        } else {
            next[harnessKind] = trimmed
        }
        if next != harnessModels {
            harnessModels = next
        }
    }
    /// Saying this asks for a new project folder (rare by design; see the Ask bar).
    @Published var newKeyword: String { didSet { d.set(newKeyword, forKey: "newKeyword"); writeProjectSettings() } }
    /// Where new project folders are made. Empty: the first project root.
    @Published var newRoot: String {
        didSet {
            d.set(newRoot, forKey: "newRoot")
            writeProjectSettings()
        }
    }
    /// Single folders added from the Ask bar that sit outside the roots.
    @Published var extraFolders: [String] { didSet { d.set(extraFolders, forKey: "extraFolders"); Settings.writeFolders(extraFolders) } }
    @Published var port: Int { didSet { d.set(port, forKey: "port") } }
    @Published var remote: Bool { didSet { d.set(remote, forKey: "remote") } }
    /// Without Tailscale, the phone remote may use this Wi-Fi only when you
    /// say so: plain HTTP there, and its token can type into your agents.
    @Published var remoteLAN: Bool { didSet { d.set(remoteLAN, forKey: "remoteLAN") } }
    @Published var jevProvider: String { didSet { d.set(jevProvider, forKey: "jevProvider") } }
    @Published var decisionImages: Bool {
        didSet {
            d.set(decisionImages, forKey: "decisionImages")
            Settings.writeDaemonSettings(harness: harness, defaultMachine: defaultMachine, decisionImages: decisionImages)
        }
    }
    var routeWithImages: Bool {
        decisionImages && ["typesafe", "subq", "gemini", "openai"].contains(jevProvider)
    }
    @Published var jevLongContext: Bool { didSet { d.set(jevLongContext, forKey: "jevLongContext") } }
    @Published var jevCredentialCommand: String { didSet { d.set(jevCredentialCommand, forKey: "jevCredentialCommand") } }
    @Published var herdrSession: String { didSet { d.set(herdrSession, forKey: "herdrSession") } }
    /// Start herdr's server when it isn't running (after a restart): only
    /// while new sessions start in herdr.
    @Published var startHerdr: Bool { didSet { d.set(startHerdr, forKey: "startHerdr") } }
    /// Where new sessions start: "core" (herdr-core, the default) or "herdr".
    /// Agents already running in either stay listed and reachable.
    @Published var backend: String { didSet { d.set(backend, forKey: "backend") } }
    /// The herdr-core session (HC_SESSION); empty is its default core.
    @Published var coreSession: String { didSet { d.set(coreSession, forKey: "coreSession") } }
    /// Start herdr-core when it isn't running.
    @Published var startCore: Bool { didSet { d.set(startCore, forKey: "startCore") } }
    var usesCore: Bool { backend != "herdr" }
    @Published var showStrip: Bool { didSet { d.set(showStrip, forKey: "showStrip") } }
    /// The rail lives under the menu bar icon instead of at the edge, and
    /// Reflex leaves the Dock.
    @Published var menuBar: Bool { didSet { d.set(menuBar, forKey: "menuBar") } }
    /// Keep the rail on screen instead of revealing it at the edge.
    @Published var railAlways: Bool { didSet { d.set(railAlways, forKey: "railAlways") } }
    /// Let a new question surface at the edge on its own for a few seconds.
    @Published var surfaceQuestions: Bool { didSet { d.set(surfaceQuestions, forKey: "surfaceQuestions") } }
    /// How long the pointer rests on an empty edge before the rail opens.
    @Published var edgeDelay: Double { didSet { d.set(edgeDelay, forKey: "edgeDelay") } }
    /// Keep awake: "off", "agents" (while any agent works) or "always".
    @Published var awakeMode: String { didSet { d.set(awakeMode, forKey: "awakeMode") } }
    /// Keep the display on too, not only the Mac.
    @Published var awakeDisplay: Bool { didSet { d.set(awakeDisplay, forKey: "awakeDisplay") } }
    /// Where "Open in" goes first: "herdr", "dev.herdr.app", "finder" or an app's bundle id.
    @Published var openIn: String { didSet { d.set(openIn, forKey: "openIn") } }
    /// Route `herdr-core` terminal opens/clicks to a running `herdr-app` window
    /// instead of Reflex's own SwiftTerm popout window (falls back if not running).
    @Published var openCoreInHerdrApp: Bool { didSet { d.set(openCoreInHerdrApp, forKey: "openCoreInHerdrApp") } }
    /// On battery at or below this percentage, let the Mac sleep (0: never).
    @Published var awakeBattery: Int { didSet { d.set(awakeBattery, forKey: "awakeBattery") } }
    @Published var onboarded: Bool { didSet { d.set(onboarded, forKey: "onboarded") } }
    /// A regular app (Dock, ⌘Tab, menu bar) rather than menu-bar only.
    @Published var showInDock: Bool { didSet { d.set(showInDock, forKey: "showInDock") } }
    /// Dock and ⌘Tab, unless the menu bar is Reflex's home.
    var regularApp: Bool { showInDock && !menuBar }
    /// "system", "light" or "dark": Reflex's surfaces in either of Raycast's tones.
    @Published var appearance: String { didSet { d.set(appearance, forKey: "appearance") } }
    /// An agent asking to move to another machine (`reflex move`):
    /// "ask" every time, "made" approved when it's a machine Reflex made (a
    /// boat sandbox), or "always".
    @Published var moveApproval: String { didSet { d.set(moveApproval, forKey: "moveApproval") } }
    /// A session elsewhere asking this Mac for files (`reflex files fetch home`)
    /// or a folder's contents: "ask", "made" (boat machines Reflex made), or
    /// "always".
    @Published var fileApproval: String { didSet { d.set(fileApproval, forKey: "fileApproval") } }
    /// A session elsewhere asking to run a command on this Mac (`reflex exec
    /// home`): "ask", "macs" (allowed for your other Macs), or "always"
    /// (boat sandboxes too).
    @Published var runApproval: String { didSet { d.set(runApproval, forKey: "runApproval") } }
    /// Google Cloud project ID for GCP sandboxes: "" resolves from env
    /// (`REFLEX_GCP_PROJECT` / `GCP_PROJECT` / `GOOGLE_CLOUD_PROJECT`) or `gcloud config`.
    @Published var gcpProject: String {
        didSet {
            d.set(gcpProject, forKey: "gcpProject")
            writeProjectSettings()
        }
    }
    /// Google Cloud zone for GCP sandboxes: "" resolves from env, `gcloud config`, or `us-central1-a`.
    @Published var gcpZone: String {
        didSet {
            d.set(gcpZone, forKey: "gcpZone")
            writeProjectSettings()
        }
    }
    /// The GCE machine type for Google Cloud VMs Reflex makes: "" (`e2-standard-4`),
    /// or e.g. `e2-standard-2`, `e2-standard-8`, `n2-standard-4`.
    @Published var gcpMachineType: String {
        didSet {
            d.set(gcpMachineType, forKey: "gcpMachineType")
            writeProjectSettings()
        }
    }
    /// The size of boat machines Reflex makes or resumes: "" (boat's
    /// default, 4 CPUs), "small", "large" or "xlarge".
    @Published var boatType: String { didSet { d.set(boatType, forKey: "boatType") } }
    /// The size of instabox boxes Reflex makes: "" (instabox's default, 4
    /// vCPUs and 8 GiB), or VCPUSxGB ("8x16").
    @Published var instaboxSize: String { didSet { d.set(instaboxSize, forKey: "instaboxSize") } }
    /// Where the ⌥⌥ bar starts new sessions: "" this Mac, a machine's name,
    /// or "gcp" / "boat" / "instabox" (a new machine from your template each time).
    @Published var defaultMachine: String { didSet { d.set(defaultMachine, forKey: "defaultMachine"); Settings.writeDaemonSettings(harness: harness, defaultMachine: defaultMachine) } }
    /// Opt-in Jev permission guard: "off" (default), "harmless", or "intent".
    @Published var gateMode: String { didSet { d.set(gateMode, forKey: "gateMode") } }
    /// Presence mode for Guided Defer: "auto" (idle >= 10m), "on" (Overnight/Away), or "off" (Always active).
    @Published var gateAway: String { didSet { d.set(gateAway, forKey: "gateAway") } }
    /// Auto-defer unanswered permission prompts: "always" (default), "away", or "off".
    @Published var gateAutoDefer: String { didSet { d.set(gateAutoDefer, forKey: "gateAutoDefer") } }
    /// Auto-defer timeout when present (seconds, default 240 = 4 min).
    @Published var gateAutoDeferSec: Int { didSet { d.set(gateAutoDeferSec, forKey: "gateAutoDeferSec") } }
    /// Auto-defer timeout when away (seconds, default 90s).
    @Published var gateAutoDeferAwaySec: Int { didSet { d.set(gateAutoDeferAwaySec, forKey: "gateAutoDeferAwaySec") } }
    /// Undo window before firing TUI auto-approvals in ms (0, 500, 1000, 2000, 3000, 5000).
    @Published var parentPermissionGraceSec: Int { didSet { d.set(parentPermissionGraceSec, forKey: "parentPermissionGraceSec") } }
    @Published var gateUndoMs: Int { didSet { d.set(gateUndoMs, forKey: "gateUndoMs") } }
    /// Shadow mode: evaluate and log Jev's verdict without approving or denying.
    @Published var gateShadow: Bool { didSet { d.set(gateShadow, forKey: "gateShadow") } }
    /// Non-destructive optimistic local echo for remote Macs and cloud sandboxes.
    @Published var optimisticTyping: Bool { didSet { d.set(optimisticTyping, forKey: "optimisticTyping") } }
    /// Opt-in, view-only macOS TCC / system permission dialog observer (default off).
    @Published var watchMacPermissions: Bool { didSet { d.set(watchMacPermissions, forKey: "watchMacPermissions") } }

    private init() {
        roots = d.string(forKey: "roots") ?? (NSHomeDirectory() + "/VCS")
        // Profiles only where a harness has them: a bare "agy" saved before
        // becomes "agy[tom]" (this Mac's default profile for it).
        harness = Profiles.resolve(d.string(forKey: "harness") ?? "claude")
        harnessModels = (d.dictionary(forKey: "harnessModels") as? [String: String]) ?? [:]
        newKeyword = d.string(forKey: "newKeyword") ?? "new project"
        newRoot = d.string(forKey: "newRoot") ?? ""
        extraFolders = d.stringArray(forKey: "extraFolders") ?? []
        port = d.object(forKey: "port") as? Int ?? (Settings.profile == nil ? 47823 : 47851)
        remote = d.bool(forKey: "remote")
        remoteLAN = d.bool(forKey: "remoteLAN")
        jevProvider = d.string(forKey: "jevProvider") ?? "typesafe"
        decisionImages = d.object(forKey: "decisionImages") as? Bool ?? true
        jevLongContext = d.bool(forKey: "jevLongContext")
        jevCredentialCommand = d.string(forKey: "jevCredentialCommand") ?? ""
        herdrSession = d.string(forKey: "herdrSession") ?? ""
        startHerdr = d.object(forKey: "startHerdr") as? Bool ?? true
        backend = d.string(forKey: "backend") ?? "core"
        coreSession = d.string(forKey: "coreSession") ?? ""
        startCore = d.object(forKey: "startCore") as? Bool ?? true
        showStrip = d.object(forKey: "showStrip") as? Bool ?? true
        railAlways = d.bool(forKey: "railAlways")
        surfaceQuestions = d.object(forKey: "surfaceQuestions") as? Bool ?? true
        edgeDelay = d.object(forKey: "edgeDelay") as? Double ?? 0.5
        awakeMode = d.string(forKey: "awakeMode") ?? "agents"
        awakeDisplay = d.object(forKey: "awakeDisplay") as? Bool ?? false
        openIn = d.string(forKey: "openIn") ?? "herdr"
        openCoreInHerdrApp = d.bool(forKey: "openCoreInHerdrApp")
        awakeBattery = d.object(forKey: "awakeBattery") as? Int ?? 20
        onboarded = d.bool(forKey: "onboarded")
        showInDock = d.object(forKey: "showInDock") as? Bool ?? true
        menuBar = d.bool(forKey: "menuBar")
        appearance = d.string(forKey: "appearance") ?? "system"
        moveApproval = d.string(forKey: "moveApproval") ?? "ask"
        fileApproval = d.string(forKey: "fileApproval") ?? "ask"
        runApproval = d.string(forKey: "runApproval") ?? "ask"
        gcpProject = d.string(forKey: "gcpProject") ?? ""
        gcpZone = d.string(forKey: "gcpZone") ?? ""
        gcpMachineType = d.string(forKey: "gcpMachineType") ?? ""
        boatType = d.string(forKey: "boatType") ?? ""
        instaboxSize = d.string(forKey: "instaboxSize") ?? ""
        defaultMachine = d.string(forKey: "defaultMachine") ?? ""
        gateMode = d.string(forKey: "gateMode") ?? "off"
        gateAway = d.string(forKey: "gateAway") ?? "auto"
        gateAutoDefer = d.string(forKey: "gateAutoDefer") ?? "always"
        gateAutoDeferSec = d.object(forKey: "gateAutoDeferSec") as? Int ?? 240
        gateAutoDeferAwaySec = d.object(forKey: "gateAutoDeferAwaySec") as? Int ?? 90
        parentPermissionGraceSec = d.object(forKey: "parentPermissionGraceSec") as? Int ?? 60
        gateUndoMs = d.object(forKey: "gateUndoMs") as? Int ?? 0
        gateShadow = d.bool(forKey: "gateShadow")
        optimisticTyping = d.object(forKey: "optimisticTyping") as? Bool ?? true
        watchMacPermissions = d.bool(forKey: "watchMacPermissions")
        Settings.writeFolders(extraFolders)
        writeProjectSettings()
    }

    private func writeProjectSettings() {
        Settings.writeDaemonSettings(harness: harness, defaultMachine: defaultMachine,
                                     decisionImages: decisionImages, newFolderParent: newFolderParent, newKeyword: newKeyword,
                                     gcpProject: gcpProject, gcpZone: gcpZone, gcpMachineType: gcpMachineType,
                                     harnessModels: harnessModels)
    }

    /// Light, dark, or whatever macOS is using. (Agent terminals keep their
    /// own theme's appearance.)
    @MainActor func applyAppearance() {
        switch appearance {
        case "light": NSApp.appearance = NSAppearance(named: .aqua)
        case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
        default: NSApp.appearance = nil
        }
    }

    var rootList: [String] { roots.split(separator: ":").map(String.init) }

    /// Where a new project folder goes.
    var newFolderParent: String {
        newRoot.isEmpty ? (rootList.first ?? NSHomeDirectory()) : newRoot
    }

    /// Is this folder already inside one of the roots (so the index finds it)?
    func covers(_ path: String) -> Bool {
        let p = (path as NSString).standardizingPath
        return rootList.contains { p == $0 || p.hasPrefix(($0 as NSString).standardizingPath + "/") } || extraFolders.contains(p)
    }

    /// Add a folder chosen in the Ask bar to the projects list when the
    /// roots don't already cover it, then re-index.
    func addFolder(_ path: String) {
        let p = (path as NSString).standardizingPath
        guard !covers(p) else { return }
        extraFolders.append(p)
        Task { await Client.local.reindex() }
    }

    static var foldersFile: URL { supportDir.appendingPathComponent("folders.txt") }

    static func writeFolders(_ fs: [String]) {
        try? (fs.joined(separator: "\n") + "\n").write(to: foldersFile, atomically: true, encoding: .utf8)
    }

    static var daemonSettingsFile: URL { supportDir.appendingPathComponent("settings.json") }

    /// Persists the Mac's default harness/profile, target machine, GCP sandbox settings, and signed-in
    /// harness choices for reflexd, the Rust CLI, and the remote web UI.
    static func writeDaemonSettings(harness: String, defaultMachine: String, choices: [String]? = nil, decisionImages: Bool? = nil, newFolderParent: String? = nil, newKeyword: String? = nil, gcpProject: String? = nil, gcpZone: String? = nil, gcpMachineType: String? = nil, harnessModels: [String: String]? = nil) {
        var payload: [String: Any] = [:]
        if let existing = try? Data(contentsOf: daemonSettingsFile),
           let obj = try? JSONSerialization.jsonObject(with: existing) as? [String: Any] {
            payload = obj
        }
        payload["harness"] = harness
        payload["defaultMachine"] = defaultMachine
        if let decisionImages { payload["decisionImages"] = decisionImages }
        if let newKeyword { payload["newKeyword"] = newKeyword }
        if let newFolderParent { payload["newFolderParent"] = newFolderParent }
        if let choices { payload["choices"] = choices }
        if let gcpProject { payload["gcpProject"] = gcpProject }
        if let gcpZone { payload["gcpZone"] = gcpZone }
        if let gcpMachineType { payload["gcpMachineType"] = gcpMachineType }
        if let harnessModels { payload["harnessModels"] = harnessModels }
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) {
            try? data.write(to: daemonSettingsFile, options: .atomic)
        }
    }

    static var supportDir: URL {
        let url = profile.map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("Reflex", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private static var cachedToken: String?

    /// The daemon's bearer token, created once and kept 0600.
    static var token: String {
        if let t = cachedToken { return t }
        let t = loadToken()
        cachedToken = t
        return t
    }

    private static func loadToken() -> String {
        let url = supportDir.appendingPathComponent("token")
        if let t = try? String(contentsOf: url, encoding: .utf8), !t.isEmpty {
            return t.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        var bytes = [UInt8](repeating: 0, count: 24)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let t = bytes.map { String(format: "%02x", $0) }.joined()
        FileManager.default.createFile(atPath: url.path, contents: Data(t.utf8),
                                       attributes: [.posixPermissions: 0o600])
        return t
    }

    /// This launch's own token, for the Mac app alone (never leaves memory).
    static let sessionToken: String = (0..<24).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()

    /// What reflexd accepts: the phone link's token only while the phone
    /// remote is on — otherwise a phone that still has the link (which a
    /// userspace tailscaled can still deliver to localhost) gets nowhere.
    static var daemonToken: String { Settings.shared.remote ? token : sessionToken }

    static func rotateToken() {
        cachedToken = nil
        try? FileManager.default.removeItem(at: supportDir.appendingPathComponent("token"))
    }

    /// The variable jev-fabric reads each provider's key from.
    static func jevKeyVariable(_ provider: String) -> String {
        switch provider {
        case "gemini": return "GEMINI_API_KEY"
        case "openai": return "OPENAI_API_KEY"
        case "openrouter": return "OPENROUTER_API_KEY"
        case "vercel": return "AI_GATEWAY_API_KEY"
        case "subq": return "SUBQ_API_KEY"
        default: return "TYPESAFE_API_KEY"
        }
    }

    // Jev API key in the Keychain (used when no credential command is set):
    // one per provider, so a TypeSafe key is never sent to another service.
    private static func jevService(for provider: String) -> String {
        "dev.reflex.jev" + (provider == "typesafe" ? "" : "." + provider) + (profileKey.map { "." + $0 } ?? "")
    }

    private static var service: String { jevService(for: Settings.shared.jevProvider) }

    /// Whether a Keychain key exists for `provider` (attributes-only lookup,
    /// so it never reads the secret payload or triggers a Keychain prompt).
    static func hasJevKey(for provider: String) -> Bool {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: jevService(for: provider),
                                kSecReturnAttributes as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess
    }

    // Pass a snapshot of the provider so a delayed read cannot cross accounts.
    static func readJevKeyStatus(for provider: String) -> (key: String?, status: OSStatus) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: jevService(for: provider),
                                kSecReturnData as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        guard status == errSecSuccess,
              let data = out as? Data,
              let key = String(data: data, encoding: .utf8),
              !key.isEmpty else { return (nil, status) }
        return (key, status)
    }

    static func readJevKey(for provider: String) -> String? {
        readJevKeyStatus(for: provider).key
    }

    static var jevKey: String? {
        get { readJevKey(for: Settings.shared.jevProvider) }
        set {
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
            SecItemDelete(q as CFDictionary)
            guard let v = newValue, !v.isEmpty else { return }
            var add = q
            add[kSecValueData as String] = Data(v.utf8)
            SecItemAdd(add as CFDictionary, nil)
        }
    }
}
