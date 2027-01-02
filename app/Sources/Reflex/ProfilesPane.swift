import SwiftUI

// Settings › Profiles: the harnesses' other accounts (`reflex profile`), how
// each login is kept signed in everywhere (`reflex-keys`: one Mac refreshes
// it and pushes it to the rest), and which one each machine starts a bare
// agent in (`reflex profile default`).

/// One profile's login, as `reflex-keys status --json` reports it.
struct ProfileLogin: Codable, Identifiable, Hashable {
    let profile: String
    let holder: String
    let here: String
    let login: String
    let expires: Double?
    let loginEnds: Double?
    var current: [String]
    var behind: [String]
    let error: String?
    let warnings: [String]?
    var id: String { profile }
    var harness: String { Profiles.split(profile).kind }
    var name: String { Profiles.split(profile).profile }

    /// The machine name from a `behind` entry ("desk-1 (gen 18)" → "desk-1").
    static func machineName(_ entry: String) -> String {
        entry.range(of: " (").map { String(entry[..<$0.lowerBound]) } ?? entry
    }

    /// Drop chips for machines no longer present in `names`.
    func keepingMachines(_ names: Set<String>) -> ProfileLogin {
        var copy = self
        copy.current = current.filter { names.contains($0) }
        copy.behind = behind.filter { names.contains(Self.machineName($0)) }
        return copy
    }
}

/// How much of a login's plan is used, as `reflex-keys usage --json` reports it.
struct LoginUsage: Codable, Identifiable, Hashable {
    struct Window: Codable, Hashable {
        let label: String
        let percent: Int
        let resetsAt: Double?
    }
    let profile: String
    let plan: String?
    let windows: [Window]
    let at: Double
    let error: String?
    var id: String { profile }
    var harness: String { Profiles.split(profile).kind }
    var name: String { Profiles.split(profile).profile }

    /// "Week 31% · resets in 4d", one line a window.
    var summary: String {
        var lines = windows.map { "\($0.label) \($0.percent)% used" + ($0.resetsAt.map { " · resets " + Self.until($0) } ?? "") }
        if let error { lines.append(at > 0 ? "as of \(Self.ago(at)): \(error)" : error) }
        return lines.joined(separator: "\n")
    }

    /// When the used windows come back, said once: "resets in 6h 28m" when every window
    /// resets together, else "Week resets 2 Dec" for each one used. Nil when none is used
    /// (an unused window's time only says when it would start counting).
    var resets: String? {
        let used = windows.filter { $0.percent > 0 && $0.resetsAt != nil }
        guard !used.isEmpty else { return nil }
        let times = windows.compactMap(\.resetsAt)
        if times.count == windows.count, let t = times.first, times.allSatisfy({ abs($0 - t) < 60_000 }) {
            return "resets " + Self.until(t)
        }
        // Else by limit, "resets: 5h in 2h 37m · week 2 Dec", naming the group only where two
        // groups' same limit comes back at different times (each row's tooltip has them all).
        let spans = rows.flatMap { r in
            [(r.short, "5h"), (r.week, "week"), (r.other, r.name)].compactMap { w, span in
                w.flatMap { $0.percent > 0 ? $0.resetsAt.map { (span: span, group: r.name, at: $0) } : nil }
            }
        }
        var parts: [String] = []
        for x in spans {
            let same = spans.filter { $0.span == x.span }
            let clash = same.contains { abs($0.at - x.at) >= 60_000 }
            let text = (clash ? "\(x.group) \(x.span)" : x.span) + " " + Self.until(x.at)
            if !parts.contains(text) { parts.append(text) }
        }
        return "resets: " + parts.joined(separator: " · ")
    }

    /// A group's limits on one row: its week and its 5 hours (either may be missing), or a
    /// window that is neither on a row of its own. "Week" and "5 hours" are the plan's
    /// whole ("All models"); "Gemini · 5h", "Claude & GPT · Week" and Claude's "Week · Fable" a group's.
    struct Row: Hashable {
        let name: String
        var week: Window?
        var short: Window?
        var other: Window?
        var windows: [Window] { [week, short, other].compactMap { $0 } }
        var paired: Bool { week != nil && short != nil }
    }

    var rows: [Row] {
        var out: [Row] = []
        func span(_ s: String) -> Bool? { s == "Week" ? true : (s == "5h" || s == "5 hours") ? false : nil }
        func add(_ name: String, _ w: Window, week: Bool) {
            if let i = out.firstIndex(where: { $0.name == name && $0.other == nil && (week ? $0.week : $0.short) == nil }) {
                if week { out[i].week = w } else { out[i].short = w }
            } else {
                out.append(Row(name: name, week: week ? w : nil, short: week ? nil : w))
            }
        }
        for w in windows {
            let parts = w.label.components(separatedBy: " · ")
            if parts.count == 1, let wk = span(parts[0]) { add("All models", w, week: wk) }
            else if parts.count == 2, let wk = span(parts[1]) { add(parts[0], w, week: wk) }
            else if parts.count == 2, let wk = span(parts[0]) { add(parts[1], w, week: wk) }
            else { out.append(Row(name: w.label, other: w)) }
        }
        return out
    }

    static func until(_ ms: Double) -> String {
        let s = ms / 1000 - Date().timeIntervalSince1970
        if s <= 60 { return "now" }
        if s < 3600 { return "in \(Int(s / 60))m" }
        if s < 36000 { return "in \(Int(s / 3600))h \(Int(s.truncatingRemainder(dividingBy: 3600) / 60))m" }
        if s < 86400 { return "in \(Int(s / 3600))h" }
        let d = Date(timeIntervalSince1970: ms / 1000)
        return s < 86400 * 6 ? d.formatted(.dateTime.weekday(.abbreviated).hour().minute()) : d.formatted(.dateTime.month(.abbreviated).day())
    }

    static func ago(_ ms: Double) -> String {
        let s = Date().timeIntervalSince1970 - ms / 1000
        return s < 3600 ? "\(max(1, Int(s / 60)))m ago" : s < 86400 ? "\(Int(s / 3600))h ago" : "\(Int(s / 86400))d ago"
    }
}

@MainActor
final class ProfilesModel: ObservableObject {
    static let shared = ProfilesModel()

    /// A machine and the profiles on it: which harnesses have one, and its defaults.
    struct Place: Identifiable, Hashable, Codable {
        /// herdr-core's name, "" for this Mac.
        let name: String
        let title: String
        var connected: Bool
        /// Its profiles, as specs ("claude[tom]").
        var profiles: [String] = []
        /// harness → the profile a bare one starts in there.
        var defaults: [String: String] = [:]
        var read = false
        var id: String { name.isEmpty ? "." : name }
    }

    // Opened with what it showed last (kept on disk), refreshed in the background:
    // each machine's row changes as that machine answers, never emptied while loading.
    @Published private(set) var logins: [ProfileLogin] = ViewCache.load("profile-logins") ?? []
    @Published private(set) var places: [Place] = ViewCache.load("profile-places") ?? []
    /// spec → its plan's use (profiles).
    @Published private(set) var usage: [String: LoginUsage] = (ViewCache.load("profile-usage") as [LoginUsage]?)
        .map { Dictionary($0.filter { !$0.name.isEmpty }.map { ($0.profile, $0) }, uniquingKeysWith: { a, _ in a }) } ?? [:]
    private var usageAt: Date = .distantPast
    private var usageBusy = false
    @Published private(set) var busy: Set<String> = []
    /// In-flight default changes (`key(place, harness)` → chosen profile name)
    /// so a concurrent `load()` doesn't overwrite an optimistic selection.
    private var pendingDefaults: [String: String] = [:]
    @Published var failure: String?
    @Published private(set) var loaded = false

    /// The profiles whose login works (nil until their status is known).
    var signedIn: Set<String>? {
        logins.isEmpty ? nil : Set(logins.filter { $0.error == nil && $0.login != "missing" }.map(\.profile))
    }

    /// The harnesses in the order Reflex shows them (most used first).
    nonisolated static let harnesses = HarnessCapabilities.profiles

    /// Usage, read again when it is a few minutes old (the services are asked, not a file).
    func loadUsage(force: Bool = false) async {
        guard !usageBusy, force || Date().timeIntervalSince(usageAt) > 180 else { return }
        usageBusy = true
        defer { usageBusy = false }
        guard let xs = await Blocking.run({ Self.keysUsage() }) else { return }
        usageAt = Date()
        // (Profiles only: logins in your home folder aren't used.)
        let next = Dictionary(xs.filter { !$0.name.isEmpty }.map { ($0.profile, $0) }, uniquingKeysWith: { a, _ in a })
        if next != usage { usage = next; ViewCache.save("profile-usage", xs) }
    }

    nonisolated static func keysUsage() -> [LoginUsage]? {
        let bin = NSHomeDirectory() + "/.local/bin/reflex-keys"
        guard let out = run(bin, ["usage", "--json"]) else { return nil }
        return try? JSONDecoder().decode([LoginUsage].self, from: Data(out.utf8))
    }

    func load() async {
        Task { await loadUsage() }
        let fresh = await Blocking.run { Self.keysStatus() }
        let helper = Boat.helper
        let here = await Blocking.run { Self.run(helper, ["cli", "profile", "ls"]) }
        if here != nil || !places.contains(where: { $0.name.isEmpty }) {
            put(Self.place("", Host.current().localizedName ?? "This Mac", connected: true, ls: here), at: 0)
        }
        let machines = await CoreMachines.list(fresh: 5)
        // Machines gone from herdr-core leave; the rest keep their row while they are read.
        if CoreMachines.listed {
            let names = Set(machines.map(\.name))
            places.removeAll { !$0.name.isEmpty && !names.contains($0.name) }
            // (reflex-keys not answering keeps the accounts shown, minus gone machines.)
            let next = (fresh ?? logins).map { $0.keepingMachines(names) }
            if next != logins { logins = next; ViewCache.save("profile-logins", next) }
        } else if let fresh, fresh != logins {
            logins = fresh
            ViewCache.save("profile-logins", fresh)
        }
        await withTaskGroup(of: Place?.self) { group in
            for m in machines {
                let prior = places.first { $0.name == m.name }
                guard m.state == "connected" else {
                    var p = prior ?? Place(name: m.name, title: m.name, connected: false)
                    p.connected = false
                    put(p)
                    continue
                }
                group.addTask { await Self.remotePlace(m.name) }
            }
            for await p in group { if let p { put(p) } }
        }
        ViewCache.save("profile-places", places)
        Settings.writeDaemonSettings(
            harness: Settings.shared.harness,
            defaultMachine: Settings.shared.defaultMachine,
            choices: Profiles.choices(signedIn: signedIn)
        )
        loaded = true
    }

    /// One machine's row, replaced where it is (or added: this Mac first, the rest in order).
    private func put(_ p: Place, at index: Int? = nil) {
        var next = p
        for h in Self.harnesses {
            if let want = pendingDefaults[key(next, h)] {
                next.defaults[h] = want.isEmpty ? nil : want
            }
        }
        if let i = places.firstIndex(where: { $0.id == next.id }) {
            if places[i] != next { places[i] = next }
        } else if let index {
            places.insert(next, at: min(index, places.count))
        } else {
            places.append(next)
        }
    }

    nonisolated static func remotePlace(_ name: String) async -> Place? {
        let out = await Blocking.run {
            CoreMachines.exec(name, #"PATH="$HOME/.local/bin:$PATH"; reflex profile ls"#, input: "", timeout: 20)
        }
        return out.map { place(name, name, connected: true, ls: $0) }
    }

    /// `reflex profile ls`: "claude[tom]" a line, "\tdefault here" after a machine's default.
    nonisolated static func place(_ name: String, _ title: String, connected: Bool, ls: String?) -> Place {
        var p = Place(name: name, title: title, connected: connected)
        guard let ls else { return p }
        p.read = true
        for line in ls.split(separator: "\n") {
            let f = line.split(separator: "\t").map(String.init)
            guard let spec = f.first, spec.hasSuffix("]") else { continue }
            p.profiles.append(spec)
            if f.count > 1, f[1].contains("default") {
                let (k, n) = Profiles.split(spec)
                p.defaults[k] = n
            }
        }
        return p
    }

    /// The profiles a harness has on that machine (their names).
    func names(_ harness: String, on p: Place) -> [String] {
        p.profiles.map(Profiles.split).filter { $0.kind == harness }.map(\.profile).sorted()
    }

    func key(_ p: Place, _ harness: String) -> String { "\(p.id)|\(harness)" }

    /// Make `name` (or "" for your own) what a bare `harness` starts as on that machine.
    /// Applied optimistically and persisted to the cache; rolled back if the machine refuses.
    func setDefault(_ p: Place, harness: String, to name: String) {
        let k = key(p, harness)
        guard !busy.contains(k) else { return }
        let previous = places.first(where: { $0.id == p.id })?.defaults[harness]
        busy.insert(k)
        pendingDefaults[k] = name
        if let i = places.firstIndex(where: { $0.id == p.id }) {
            places[i].defaults[harness] = name.isEmpty ? nil : name
            ViewCache.save("profile-places", places)
        }
        let spec = "\(harness)[\(name)]"
        Task {
            let ok: Bool
            let helper = Boat.helper
            if p.name.isEmpty {
                ok = await Blocking.run { Self.run(helper, ["cli", "profile", "default", spec]) != nil }
            } else {
                ok = await Blocking.run {
                    // (A spec is letters, digits and . _ - : safe in single quotes.)
                    CoreMachines.exec(p.name, #"PATH="$HOME/.local/bin:$PATH"; reflex profile default '"# + spec + "'",
                                      input: "", timeout: 20) != nil
                }
            }
            pendingDefaults[k] = nil
            if !ok {
                if let i = places.firstIndex(where: { $0.id == p.id }) {
                    places[i].defaults[harness] = previous
                    ViewCache.save("profile-places", places)
                }
                failure = "Couldn't set \(spec) as \(p.name.isEmpty ? "this Mac" : p.name)'s default."
            }
            busy.remove(k)
        }
    }

    nonisolated static func keysStatus() -> [ProfileLogin]? {
        let bin = NSHomeDirectory() + "/.local/bin/reflex-keys"
        guard let out = run(bin, ["status", "--json"]),
              let xs = try? JSONDecoder().decode([ProfileLogin].self, from: Data(out.utf8)) else { return nil }
        return xs.sorted { (harnessOrder($0.harness), $0.name) < (harnessOrder($1.harness), $1.name) }
    }

    nonisolated static func harnessOrder(_ h: String) -> Int { harnesses.firstIndex(of: h) ?? harnesses.count }

    /// A program's output when it exits 0.
    nonisolated static func run(_ path: String, _ args: [String]) -> String? {
        let p = Process()
        guard FileManager.default.isExecutableFile(atPath: path) else { return nil }
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        p.environment = HerdrCore.environment()
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let d = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return p.terminationStatus == 0 ? String(decoding: d, as: UTF8.self) : nil
    }
}

/// How each harness looks in Reflex.
enum HarnessLook {
    static func symbol(_ h: String) -> String {
        switch h {
        case "claude": return "sparkle"
        case "codex": return "chevron.left.forwardslash.chevron.right"
        case "agy": return "atom"
        case "pi": return "p.circle.fill"
        case "pi-fabric": return "square.grid.2x2.fill"
        case "opencode": return "curlybraces"
        case "amp": return "bolt.fill"
        default: return "terminal.fill"
        }
    }
    static func tint(_ h: String) -> Color {
        switch h {
        case "claude": return Color(red: 0.85, green: 0.47, blue: 0.34)
        case "codex": return Color(red: 0.42, green: 0.45, blue: 0.98)
        case "agy": return Color(red: 0.26, green: 0.52, blue: 0.96)
        case "pi": return Color(red: 0.55, green: 0.36, blue: 0.96)
        case "pi-fabric": return Color(red: 0.24, green: 0.56, blue: 0.73)
        case "opencode": return Color(red: 0.93, green: 0.62, blue: 0.16)
        case "amp": return Color(red: 0.95, green: 0.33, blue: 0.24)
        default: return Color(white: 0.45)
        }
    }
}

/// A harness's own mark (app/Resources/logos, see PROVENANCE.md), on a tile
/// the same size for every harness. One-colour marks are drawn in the text
/// colour; a harness with no mark gets its symbol.
struct HarnessLogo: View {
    let harness: String
    var size: CGFloat = 30
    var tile = true
    var templateColor: Color? = nil
    var fallbackSymbol: String? = nil
    var fallbackTint: Color? = nil

    nonisolated static let images: [String: NSImage] = {
        var out: [String: NSImage] = [:]
        // (The app's Resources/logos, or the checkout's app/Resources/logos under REFLEX_DEV_ROOT.)
        let root = ProcessInfo.processInfo.environment["REFLEX_DEV_ROOT"].map { $0 + "/app/Resources" } ?? (Bundle.main.resourcePath ?? ".")
        let dir = root + "/logos"
        let templateNames: Set<String> = ["opencode", "typesafe", "openai", "openrouter", "vercel"]
        for h in ["claude", "codex", "agy", "pi", "pi-fabric", "amp", "opencode", "typesafe", "gemini", "openai", "openrouter", "vercel", "subq"] {
            guard let im = NSImage(contentsOfFile: "\(dir)/\(h).png") else { continue }
            im.isTemplate = templateNames.contains(h)
            out[h] = im
        }
        return out
    }()

    /// Resolve a known harness kind for an inbox/question item, or nil for Reflex system items.
    static func harness(for item: ItemInfo, agent: AgentInfo? = nil) -> String? {
        if let kind = agent?.kind, !kind.isEmpty { return kind }
        guard item.kind != "route", !item.agent.isEmpty else { return nil }
        let head = item.agent.components(separatedBy: " · ").first ?? item.agent
        let kind = Profiles.split(head).kind
        return ProfilesModel.harnesses.contains(kind) ? kind : nil
    }

    var body: some View {
        let kind = Profiles.split(harness).kind
        let mark = Group {
            if let im = Self.images[kind] ?? (kind == "pi-fabric" ? Self.images["pi"] : nil) {
                Image(nsImage: im).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                    .foregroundStyle(templateColor ?? .primary)
            } else {
                Image(systemName: fallbackSymbol ?? HarnessLook.symbol(kind)).resizable().aspectRatio(contentMode: .fit)
                    .fontWeight(.semibold).foregroundStyle(fallbackTint ?? HarnessLook.tint(kind))
            }
        }
        if tile {
            mark.padding(size * 0.17)
                .frame(width: size, height: size)
                .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: size * 0.26, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: size * 0.26, style: .continuous).strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5))
        } else {
            mark.frame(width: size, height: size)
        }
    }
}

struct ProfilesPane: View {
    @ObservedObject private var model = ProfilesModel.shared
    @ObservedObject private var kinds = MachineKinds.shared
    @ObservedObject private var settings = Settings.shared
    @State private var copied = false

    var body: some View {
        Form {
            Section { PaneHeader(pane: .profiles) }
            accounts
            startAs
            customModels
            defaults
            Section {
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Add a profile").font(Type.title)
                        Text("In a terminal: sign it in, then hand it to this Mac to keep fresh and share.")
                            .font(Type.meta).foregroundStyle(.secondary)
                        Text("reflex profile login 'claude[work]'\nreflex keys seed 'claude[work]'")
                            .font(Type.mono).textSelection(.enabled).padding(.top, 2)
                    }
                    Spacer()
                    Button(copied ? "Copied" : "Copy") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString("reflex profile login 'claude[work]' && reflex keys seed 'claude[work]'", forType: .string)
                        copied = true
                    }
                    .controlSize(.small)
                }
            }
        }
        .alert("Couldn't change it", isPresented: Binding(get: { model.failure != nil }, set: { if !$0 { model.failure = nil } })) {
            Button("OK", role: .cancel) { model.failure = nil }
        } message: { Text(model.failure ?? "") }
        .task {
            while !Task.isCancelled {
                await model.load()
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }

    // MARK: Accounts

    private var accounts: some View {
        Section {
            if model.logins.isEmpty {
                Text(model.loaded ? "No profile is kept here yet. Sign one in and hand it over (below)." : "Reading…")
                    .font(Type.meta).foregroundStyle(.secondary)
            } else {
                // Every card as tall as the one with the most usage lines.
                let rows = model.usage.values.map { $0.rows.count + ($0.resets == nil ? 0 : 1) }.max() ?? 0
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 10, alignment: .top), GridItem(.flexible(), spacing: 10, alignment: .top)],
                          alignment: .leading, spacing: 10) {
                    ForEach(model.logins) { LoginCard(login: $0, usage: model.usage[$0.profile], rows: rows) }
                }
                .padding(.vertical, 4)
            }
        } header: {
            Text("Accounts")
        } footer: {
            Text("On the Mac listed as the refresh owner, open the ••• menu and choose Sign in again. Reflex opens Terminal and shares the updated login with your other machines. Usage is each plan's, as Claude, ChatGPT and Antigravity report it, read every few minutes: where a plan has both, a bar is its week and the bright line through it its 5 hours. Hover a bar for its numbers.")
                .font(Type.meta).foregroundStyle(.secondary)
        }
    }

    // MARK: New sessions

    private var startAs: some View {
        Section {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 128), spacing: 8)], alignment: .leading, spacing: 8) {
                ForEach(Profiles.choices(signedIn: model.signedIn), id: \.self) { spec in
                    StartTile(spec: spec, on: settings.harness == spec) {
                        guard settings.harness != spec else { return }
                        settings.harness = spec
                        Daemon.shared.restart()
                    }
                }
            }
            .padding(.vertical, 4)
        } header: {
            Text("New sessions start as")
        } footer: {
            Text("When routing or the ⌥⌥ bar starts a session in a folder. Only profiles signed in here (plus pi, pi-fabric, opencode and amp when they have no profile) are offered. Use /agy[mono] or /pi-fabric in the bar to pick another for one session.")
                .font(Type.meta).foregroundStyle(.secondary)
        }
    }

    // MARK: Custom models

    private static let modelHarnesses: [(id: String, name: String, placeholder: String)] = [
        ("claude", "Claude", "e.g. claude-sonnet-4-5"),
        ("codex", "Codex", "e.g. gpt-6.3-astra"),
        ("agy", "Antigravity (agy)", "e.g. gemini-4-hydrogen"),
        ("pi", "pi", "e.g. provider/model-id"),
        ("pi-fabric", "pi-fabric", "e.g. provider/model-id"),
    ]

    private var customModels: some View {
        Section {
            ForEach(Self.modelHarnesses, id: \.id) { item in
                LabeledContent {
                    TextField(
                        "",
                        text: Binding(
                            get: { settings.model(for: item.id) },
                            set: { settings.setModel($0, for: item.id) }
                        ),
                        prompt: Text(item.placeholder)
                    )
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12, design: .monospaced))
                    .frame(width: 240)
                } label: {
                    HStack(spacing: 8) {
                        HarnessLogo(harness: item.id, size: 18, tile: false)
                        Text(item.name)
                            .font(.system(size: 12.5, weight: .medium))
                    }
                }
            }
        } header: {
            Text("Custom models")
        } footer: {
            Text("Optional arbitrary `--model` value passed when Reflex starts a new session with each harness. Leave blank to use the harness's own default. Voice Companion can also set its own separate model override in Settings › Voice & Control.")
                .font(Type.meta).foregroundStyle(.secondary)
        }
    }

    // MARK: Defaults

    private var defaults: some View {
        Section {
            ForEach(model.places) { p in
                PlaceRow(place: p, symbol: kinds.symbol(p.name.isEmpty ? Boat.here : p.name))
            }
        } header: {
            Text("Default on each machine")
        } footer: {
            Text("A bare agent on that machine (claude, codex, agy…) starts in its default. /claude[tom] in the ⌥⌥ bar picks one for a single session. A session stays in the profile it started in.")
                .font(Type.meta).foregroundStyle(.secondary)
        }
    }
}

/// A profile new sessions can start as: its harness's mark and colour, the
/// chosen one filled in.
private struct StartTile: View {
    let spec: String
    let on: Bool
    let pick: () -> Void

    var body: some View {
        let (h, p) = Profiles.split(spec)
        let tint = HarnessLook.tint(h)
        let shape = RoundedRectangle(cornerRadius: 11, style: .continuous)
        Button(action: pick) {
            HStack(spacing: 8) {
                HarnessLogo(harness: h, size: 26)
                VStack(alignment: .leading, spacing: 0) {
                    Text(h).font(.system(size: 12, weight: .semibold)).lineLimit(1)
                    Text(p.isEmpty ? "your own login" : "[\(p)]").font(.system(size: 11, weight: .semibold)).lineLimit(1)
                        .foregroundStyle(p.isEmpty ? Color.secondary : tint)
                }
                Spacer(minLength: 4)
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 14, weight: on ? .semibold : .regular))
                    .foregroundStyle(on ? tint : Color.secondary.opacity(0.35))
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tint.opacity(on ? 0.17 : 0.045), in: shape)
            .overlay(shape.strokeBorder(tint.opacity(on ? 0.6 : 0.14), lineWidth: on ? 1 : 0.5))
            .shadow(color: tint.opacity(on ? 0.25 : 0), radius: 6, y: 1)
            .contentShape(shape)
        }
        .buttonStyle(Pressable())
        .animation(.snappy(duration: 0.18), value: on)
        .help(on ? "New sessions start as \(spec)" : "Start new sessions as \(spec)")
        .accessibilityLabel("\(spec)\(on ? ", chosen" : "")")
    }
}

/// One profile's login: who keeps it, how long it lasts, where it is current.
private struct LoginCard: View {
    let login: ProfileLogin
    var usage: LoginUsage?
    var rows = 0
    static let height: CGFloat = 140
    @State private var opening = false

    private var owner: String {
        if login.here == "holder" {
            return (Host.current().localizedName ?? ProcessInfo.processInfo.hostName) + " (this Mac)"
        }
        return login.holder
    }

    private func signIn() async {
        opening = true
        defer { opening = false }
        func quote(_ value: String) -> String {
            "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
        }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("reflex-\(UUID()).command")
        let command = """
        #!/bin/zsh -il
        /bin/rm -f -- "$0"
        exec \(quote(Boat.helper)) cli profile relogin \(quote(login.profile))
        """
        do {
            try command.write(to: file, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
            _ = try await NSWorkspace.shared.open([file], withApplicationAt: URL(fileURLWithPath: "/System/Applications/Utilities/Terminal.app"),
                                                  configuration: NSWorkspace.OpenConfiguration())
        } catch {
            try? FileManager.default.removeItem(at: file)
            ProfilesModel.shared.failure = "Couldn't open Terminal for \(login.profile). \(error.localizedDescription)"
        }
    }

    private var tone: Color {
        if login.error != nil || ["missing", "none", "unreadable"].contains(login.login) { return Tone.blocked }
        if !(login.warnings ?? []).isEmpty || !login.behind.isEmpty { return Tone.blocked }
        return Tone.done
    }

    private var line: String {
        if let e = login.error { return e }
        var parts: [String] = (usage?.plan).map { [$0] } ?? []
        if let t = login.expires { parts.append("token \(Self.left(t))") }
        if !parts.isEmpty { return parts.joined(separator: " · ") }
        switch login.login {
        case "none", "missing": return "No local login"
        case "unreadable": return "Can’t read local login"
        case "placeholder": return "Receives updates"
        default: return "Signed in"
        }
    }

    static func left(_ ms: Double) -> String {
        let s = ms / 1000 - Date().timeIntervalSince1970
        if s <= 0 { return "expired" }
        if s < 3600 { return "\(Int(s / 60))m left" }
        if s < 86400 * 2 { return "\(Int(s / 3600))h left" }
        return "\(Int(s / 86400))d left"
    }

    private func expiryIcon(_ ms: Double) -> some View {
        let date = Date(timeIntervalSince1970: ms / 1000)
        let expired = date <= .now
        let soon = date.timeIntervalSinceNow < 5 * 86400
        let when = date.formatted(date: .abbreviated, time: .shortened)
        let detail = expired ? "Sign-in expired on \(when)." : "Sign-in expires on \(when) (\(Self.left(ms)))."
        let tip = detail + (soon ? " Sign in again on \(owner)." : "")
        return Image(systemName: expired ? "exclamationmark.circle.fill" : soon ? "clock.badge.exclamationmark" : "clock")
            .font(.system(size: 14))
            .foregroundStyle(expired ? Color.red : soon ? Tone.blocked : Color.secondary)
            .frame(width: 22, height: 24)
            .contentShape(Rectangle())
            .accessibilityLabel(tip)
            .help(tip)
    }

    private var actions: some View {
        HStack(spacing: 2) {
            if let end = login.loginEnds { expiryIcon(end) }
            if login.here == "holder" {
                Menu {
                    Button("Sign in again", systemImage: "arrow.clockwise") { Task { await signIn() } }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.system(size: 15))
                        .foregroundStyle(.secondary)
                        .frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .menuStyle(.button)
                .buttonStyle(.plain)
                .menuIndicator(.hidden)
                .disabled(opening)
                .accessibilityLabel("Actions for \(login.profile)")
                .help("Profile actions")
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                HarnessLogo(harness: login.harness, size: 38)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 0) {
                        Text(login.harness).font(.system(size: 13, weight: .semibold))
                        Text("[\(login.name)]").font(.system(size: 13, weight: .semibold)).foregroundStyle(HarnessLook.tint(login.harness))
                    }
                    // The dot beside the first line, however many lines the status takes.
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Circle().fill(tone).frame(width: 6, height: 6)
                            .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 0.5 }
                        Text(line).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
                actions.frame(height: 38, alignment: .top)
            }
            Label("Refresh owner · \(owner)", systemImage: "desktopcomputer")
                .font(.system(size: 11, weight: .medium))
                .fixedSize(horizontal: false, vertical: true)
            UsageBars(usage: usage, harness: login.harness)
            Spacer(minLength: 0)
            FlowChips(chips: chips)
        }
        .padding(11)
        // Every card the same size, whatever it holds: two lines of status, the
        // usage lines of the card with the most, two of machines (taller only if they need more).
        .frame(maxWidth: .infinity, minHeight: LoginCard.height + UsageBars.height(rows), alignment: .topLeading)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
    }

    private var chips: [Chip] {
        var xs: [Chip] = []
        xs += login.current.map { Chip(text: $0, symbol: "checkmark", tint: Tone.done) }
        // "desk-1 (gen 18)" or "desk-1 (Keychain inaccessible)": the machine on the chip, its
        // reason in the tooltip, so a refresh or Keychain error keeps to one line.
        xs += login.behind.map { b in
            let name = ProfileLogin.machineName(b)
            let detail = name == b ? "" : String(b.dropFirst(name.count + 1))
            let isOlderCopy = detail.isEmpty || detail.hasPrefix("(gen ")
            let help = isOlderCopy
                ? "\(name) has an older copy\(detail.isEmpty ? "" : " " + detail); the newest is on its way"
                : "\(name): \(detail.trimmingCharacters(in: CharacterSet(charactersIn: "()")))"
            return Chip(text: name, symbol: isOlderCopy ? "arrow.triangle.2.circlepath" : "exclamationmark.triangle.fill",
                        tint: Tone.blocked, help: help)
        }
        return xs
    }
}

/// A plan's limits, a row a group: its week as a bar, its 5 hours as the bright line
/// through it, and when what is used comes back.
private struct UsageBars: View {
    let usage: LoginUsage?
    let harness: String
    static let row: CGFloat = 17

    static func height(_ rows: Int) -> CGFloat { rows == 0 ? 0 : CGFloat(rows) * row + 4 }

    var body: some View {
        if let u = usage, !u.windows.isEmpty {
            let rows = u.rows, paired = rows.contains(where: \.paired)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(rows, id: \.self) { r in
                    HStack(spacing: 7) {
                        Text(r.name).font(.system(size: 10.5)).foregroundStyle(.secondary)
                            .lineLimit(1).frame(width: 86, alignment: .leading)
                        Stack(week: (r.week ?? r.other).map { Double($0.percent) / 100 },
                              short: r.short.map { Double($0.percent) / 100 },
                              paired: paired, tint: Self.tint(r.windows.map(\.percent).max() ?? 0, harness))
                    }
                    .frame(height: Self.row)
                    .contentShape(Rectangle())
                    .modifier(HoverCard(row: r, harness: harness, tint: Self.tint))
                }
                if let r = u.resets {
                    Text(r).font(.system(size: 10.5).monospacedDigit()).foregroundStyle(.tertiary)
                        .lineLimit(1).truncationMode(.middle).frame(height: Self.row)
                }
            }
            .opacity(u.error == nil ? 1 : 0.55)
            .help(u.error.map { "As of \(LoginUsage.ago(u.at)): \($0)" } ?? "")
        }
    }

    static func tint(_ p: Int, _ harness: String) -> Color { p >= 90 ? Tone.blocked : p >= 75 ? .orange : HarnessLook.tint(harness) }

    /// A row taken apart on hover: each of its limits on a bar of its own, how much is
    /// used, and when it comes back (in a while, and the day and time). Shown a moment
    /// after the pointer settles, so passing over the rows doesn't flash them.
    private struct HoverCard: ViewModifier {
        let row: LoginUsage.Row
        let harness: String
        let tint: (Int, String) -> Color
        @State private var shown = false
        @State private var pending: DispatchWorkItem?

        func body(content: Content) -> some View {
            content
                .onHover { inside in
                    pending?.cancel()
                    if inside {
                        let w = DispatchWorkItem { shown = true }
                        pending = w
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: w)
                    } else {
                        shown = false
                    }
                }
                .popover(isPresented: $shown, arrowEdge: .bottom) { detail }
        }

        private var limits: [(name: String, w: LoginUsage.Window)] {
            [(row.week, "Week"), (row.short, "5 hours"), (row.other, row.name)].compactMap { w, n in w.map { (n, $0) } }
        }

        private var detail: some View {
            VStack(alignment: .leading, spacing: 8) {
                Text(row.name).font(.system(size: 12, weight: .semibold))
                ForEach(limits, id: \.w) { l in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Text(l.name).font(.system(size: 11))
                            Spacer()
                            Text("\(l.w.percent)% used").font(.system(size: 11, weight: .medium).monospacedDigit())
                        }
                        Stack(week: Double(l.w.percent) / 100, short: nil, tint: tint(l.w.percent, harness))
                        Text(l.w.resetsAt.map { at in
                            l.w.percent > 0
                                ? "resets \(LoginUsage.until(at)) · \(Date(timeIntervalSince1970: at / 1000).formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().hour().minute()))"
                                : "nothing used yet"
                        } ?? "no reset time reported")
                        .font(.system(size: 10.5).monospacedDigit()).foregroundStyle(.secondary)
                    }
                }
                if harness == "agy", row.week == nil, row.short != nil {
                    Text("Its weekly limit isn't readable outside agy; agy's own Models & Quota shows it.")
                        .font(.system(size: 10.5)).foregroundStyle(.tertiary).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(12)
            .frame(width: 250, alignment: .leading)
        }
    }

    /// The week fills the track, pale when a 5-hour line runs through it; the 5 hours is
    /// that thin bright line. Either alone is drawn as it is.
    private struct Stack: View {
        let week: Double?
        let short: Double?
        /// On a card that pairs them, a 5 hours alone is still the thin line.
        var paired = false
        let tint: Color
        var body: some View {
            GeometryReader { g in
                let w = { (f: Double) in max(f > 0 ? 4 : 0, g.size.width * min(1, f)) }
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.primary.opacity(0.08))
                    if let week { Capsule().fill(short == nil ? tint : tint.opacity(0.38)).frame(width: w(week)) }
                    if let short { Capsule().fill(tint).frame(width: w(short), height: week == nil && !paired ? 7 : 3) }
                }
            }
            .frame(height: 7)
        }
    }
}

private struct Chip: Hashable {
    let text: String
    let symbol: String
    let tint: Color
    var help = ""
}

/// Small capsules that wrap onto more lines.
private struct FlowChips: View {
    let chips: [Chip]
    var body: some View {
        FlowLayout(spacing: 5) {
            ForEach(chips, id: \.self) { c in
                HStack(spacing: 3) {
                    Image(systemName: c.symbol).font(.system(size: 8.5, weight: .bold))
                    Text(c.text).font(.system(size: 10.5, weight: .medium))
                }
                .foregroundStyle(c.tint)
                .padding(.horizontal, 7).padding(.vertical, 2.5)
                .background(c.tint.opacity(0.13), in: Capsule())
                .help(c.help)
            }
        }
    }
}

struct FlowLayout: Layout {
    var spacing: CGFloat = 6
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 300
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0
        for s in subviews {
            let d = s.sizeThatFits(.unspecified)
            if x > 0, x + d.width > width { x = 0; y += row + spacing; row = 0 }
            x += d.width + spacing
            row = max(row, d.height)
        }
        return CGSize(width: width, height: y + row)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, row: CGFloat = 0
        for s in subviews {
            let d = s.sizeThatFits(.unspecified)
            if x > bounds.minX, x + d.width > bounds.maxX { x = bounds.minX; y += row + spacing; row = 0 }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(d))
            x += d.width + spacing
            row = max(row, d.height)
        }
    }
}

/// A machine and, per harness it has profiles for, the one a bare agent starts in.
private struct PlaceRow: View {
    static let pickerWidth: CGFloat = 104
    @ObservedObject private var model = ProfilesModel.shared
    let place: ProfilesModel.Place
    let symbol: String

    private var harnesses: [String] {
        ProfilesModel.harnesses.filter { !model.names($0, on: place).isEmpty }
    }

    var body: some View {
        // Side by side when the pane is wide enough, else the pickers under the name;
        // the name and its state never wrap.
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 10) {
                header
                Spacer(minLength: 8)
                pickers
            }
            VStack(alignment: .leading, spacing: 8) {
                header
                HStack(spacing: 8) { pickers }
            }
        }
        .padding(.vertical, 3)
        .opacity(place.connected ? 1 : 0.55)
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            IconTile(symbol: symbol, tint: place.name.isEmpty ? Color(red: 0.36, green: 0.39, blue: 0.47) : Tone.remote, size: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(place.title).font(Type.title).lineLimit(1).fixedSize()
                HStack(spacing: 4) {
                    Circle().fill(place.connected ? Tone.done : Color.secondary).frame(width: 5, height: 5)
                    Text(place.name.isEmpty ? "This Mac" : place.connected ? (place.read ? "Connected" : "Reading…") : "Away: its defaults show once it's back")
                        .font(.system(size: 10.5)).foregroundStyle(.secondary).lineLimit(1).fixedSize()
                }
            }
        }
    }

    @ViewBuilder private var pickers: some View {
        if place.read && harnesses.isEmpty {
            Text("No profiles there yet").font(Type.meta).foregroundStyle(.secondary)
        }
        ForEach(harnesses, id: \.self) { h in picker(h) }
    }

    private func picker(_ h: String) -> some View {
        let current = place.defaults[h] ?? ""
        let busy = model.busy.contains(model.key(place, h))
        return Menu {
            Section(h) {
                ForEach(model.names(h, on: place), id: \.self) { n in
                    Button { model.setDefault(place, harness: h, to: n) } label: {
                        if n == current { Label(n, systemImage: "checkmark") } else { Text(n) }
                    }
                }
            }
        } label: {
            HStack(spacing: 5) {
                // (The logo and colour say which harness: only the profile is written.)
                HarnessLogo(harness: h, size: 14, tile: false)
                Text(current.isEmpty ? "none" : current).font(.system(size: 11, weight: current.isEmpty ? .regular : .bold)).lineLimit(1).truncationMode(.tail)
                    .foregroundStyle(current.isEmpty ? Color.secondary : HarnessLook.tint(h))
                Spacer(minLength: 2)
                if busy { ProgressView().controlSize(.mini) } else { Image(systemName: "chevron.up.chevron.down").font(.system(size: 7.5, weight: .bold)).foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 9).padding(.vertical, 4)
            .frame(width: PlaceRow.pickerWidth)
            .background(HarnessLook.tint(h).opacity(current.isEmpty ? 0.06 : 0.15), in: Capsule())
            .overlay(Capsule().strokeBorder(HarnessLook.tint(h).opacity(current.isEmpty ? 0.15 : 0.35), lineWidth: 0.5))
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .fixedSize()
        .disabled(!place.connected || busy)
        .help(current.isEmpty ? "No default: a bare \(h) here uses the login in your home folder. Pick a profile." : "A bare \(h) here starts as \(h)[\(current)]")
        .accessibilityLabel("\(h) default: \(current.isEmpty ? "none" : current)")
    }
}
