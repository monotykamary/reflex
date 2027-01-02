import AppKit
import CoreImage.CIFilterBuiltins
import ServiceManagement
import SwiftUI

// Settings, laid out like System Settings: a searchable sidebar of panes with
// coloured icon tiles, and grouped rows — title and explanation on the left,
// the control on the right — so nothing is ever cut off.

enum SettingsPane: String, CaseIterable, Identifiable {
    case general, rail, terminal, routing, voice, projects, machines, profiles, phone, setup, about
    var id: String { rawValue }

    var title: String {
        switch self {
        case .general: return "General"
        case .rail: return "Edge & Rail"
        case .terminal: return "Terminal"
        case .routing: return "Routing"
        case .voice: return "Voice & Control"
        case .projects: return "Projects"
        case .machines: return "Machines"
        case .profiles: return "Profiles"
        case .phone: return "Phone"
        case .setup: return "Setup"
        case .about: return "About"
        }
    }

    var symbol: String {
        switch self {
        case .general: return "gearshape.fill"
        case .rail: return "sidebar.right"
        case .terminal: return "terminal.fill"
        case .routing: return "arrow.triangle.branch"
        case .voice: return "waveform.circle.fill"
        case .projects: return "folder.fill"
        case .machines: return "desktopcomputer"
        case .profiles: return "person.2.fill"
        case .phone: return "iphone"
        case .setup: return "checklist"
        case .about: return "info.circle.fill"
        }
    }

    var tint: Color {
        switch self {
        case .general: return Color(white: 0.45)
        case .rail: return Tone.working
        case .terminal: return Color(white: 0.16)
        case .routing: return Tone.route
        case .voice: return Color(red: 0.36, green: 0.44, blue: 0.98)
        case .projects: return Color(red: 0.2, green: 0.6, blue: 0.95)
        case .machines: return Tone.remote
        case .profiles: return Color(red: 0.93, green: 0.36, blue: 0.55)
        case .phone: return Tone.done
        case .setup: return Tone.blocked
        case .about: return Color(white: 0.45)
        }
    }

    var blurb: String {
        switch self {
        case .general: return "How Reflex starts, where it shows up, and the agent new sessions use."
        case .rail: return "The tab and rail at the right edge of your screen."
        case .terminal: return "Font and colours for agent terminals."
        case .routing: return "A System 1 decision model routes your requests and can guard agent permissions. Pick a provider; it learns from your choices."
        case .voice: return "Hands-free desktop control with local Command Voice, speculative pre-warming, phone mic passthrough, and bounded CUA loops."
        case .projects: return "The folders Reflex can start new sessions in."
        case .machines: return "Your Macs and your Google Cloud, boat, and instabox sandboxes, one mesh: their sessions show up here with this Mac's, and move between them."
        case .profiles: return "Your harnesses' other accounts. Each keeps its own login and sessions, stays signed in on every machine, and a machine can start in one by default."
        case .phone: return "Control your agents and stream your Macs from your phone or browser."
        case .setup: return "Everything Reflex needs, checked live."
        case .about: return "Reflex, herdr-core, and System 1 decision models."
        }
    }

    /// Words the sidebar search matches besides the title.
    var keywords: String {
        switch self {
        case .general: return "login startup dock cmd tab hotkey option double agent harness claude codex pi pi-fabric daemon reflexd restart log appearance light dark keep awake caffeinate sleep battery display"
        case .rail: return "edge tab rail hover delay rest questions surface visible sliver menu bar menubar status icon dock"
        case .terminal: return "font geist mono size theme colour color tokyo night ghostty optimistic typing local echo latency remote sandbox"
        case .routing: return "jev decision provider api key keychain credential typesafe gemini google openai luna openrouter vercel subq extended context 262k test dry run candidates memory forget permission guard auto approve overnight away hook shadow harmless intent"
        case .voice: return "voice control hands free command mic microphone passthrough phone skydive benson speculative early open live call gemini realtime openai cua driver loop jev-fabric gdp-wired privacy shield redact wake word"
        case .projects: return "folders roots repositories index herdr session new project keyword"
        case .machines: return "remote machines ssh tunnel herdr saved machine other mac work laptop tailscale remove forget delete gcp google cloud gcloud compute boat instabox sandbox box template skill move sessions retire approve files commands run trust resume voxl stream desktop screen parsec"
        case .profiles: return "profile account login sign in work personal gig claude codex agy pi pi-fabric opencode amp default holder refresh keys token keychain"
        case .phone: return "browser window android mirror remote qr tailscale https serve network link token voxl desktop stream parsec screen quality bitrate crf preset fps encoder stats audio resize clipboard high profile superfast ultrafast paintover"
        case .setup: return "onboarding install herdr integrations jev accessibility welcome tour guide voxl screen recording desktop stream gcp gcloud google cloud boat instabox sandbox cli update"
        case .about: return "version"
        }
    }
}

/// Which pane is showing, with back/forward history like System Settings.
@MainActor
final class SettingsNav: ObservableObject {
    static let shared = SettingsNav()
    @Published var pane: SettingsPane? = SettingsPane(rawValue: ProcessInfo.processInfo.environment["REFLEX_SETTINGS_TAB"] ?? "") ?? .general {
        didSet {
            guard !travelling, let old = oldValue, old != pane else { return }
            back.append(old)
            forward.removeAll()
        }
    }
    @Published private(set) var back: [SettingsPane] = []
    @Published private(set) var forward: [SettingsPane] = []
    private var travelling = false

    func goBack() { travel(from: &back, to: &forward) }
    func goForward() { travel(from: &forward, to: &back) }

    private func travel(from: inout [SettingsPane], to: inout [SettingsPane]) {
        guard let p = from.popLast() else { return }
        if let cur = pane { to.append(cur) }
        travelling = true
        pane = p
        travelling = false
    }
}

struct SettingsView: View {
    @ObservedObject var nav = SettingsNav.shared
    @ObservedObject var daemon = Daemon.shared
    @ObservedObject var store = Store.shared
    @State private var query = ""

    private var panes: [SettingsPane] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return SettingsPane.allCases }
        return SettingsPane.allCases.filter {
            $0.title.lowercased().contains(q) || $0.keywords.contains(q) || $0.blurb.lowercased().contains(q)
        }
    }

    var body: some View {
        NavigationSplitView {
            List(selection: $nav.pane) {
                identity
                    .listRowSeparator(.hidden)
                    .selectionDisabled()
                Section {
                    ForEach(panes.filter { $0 != .setup && $0 != .about }) { row($0) }
                }
                Section {
                    ForEach(panes.filter { $0 == .setup || $0 == .about }) { row($0) }
                }
            }
            .searchable(text: $query, placement: .sidebar, prompt: "Search settings")
            .navigationSplitViewColumnWidth(min: 210, ideal: 230, max: 280)
            // The sidebar's blur with Raycast's 40% veil, like every Reflex surface.
            .background {
                SurfaceVeil().ignoresSafeArea()
            }
        } detail: {
            Group {
                switch nav.pane ?? .general {
                case .general: GeneralPane()
                case .rail: RailPane()
                case .terminal: TerminalPane()
                case .routing: RoutingPane()
                case .voice: VoicePane()
                case .projects: ProjectsPane()
                case .machines: MachinesPane()
                case .profiles: ProfilesPane()
                case .phone: PhonePane()
                case .setup: SetupPane()
                case .about: AboutPane()
                }
            }
            .formStyle(.grouped)
            .navigationTitle(nav.pane?.title ?? "Settings")
            .toolbar {
                ToolbarItemGroup(placement: .navigation) {
                    Button { nav.goBack() } label: { Image(systemName: "chevron.left") }
                        .disabled(nav.back.isEmpty)
                        .help("Back")
                    Button { nav.goForward() } label: { Image(systemName: "chevron.right") }
                        .disabled(nav.forward.isEmpty)
                        .help("Forward")
                }
            }
        }
        .frame(minWidth: 760, minHeight: 540)
    }

    private func row(_ p: SettingsPane) -> some View {
        Label {
            Text(p.title)
        } icon: {
            IconTile(symbol: p.symbol, tint: p.tint, size: 22)
        }
        .badge(p == .setup ? SetupState.shared.missing : 0)
        .tag(p)
    }

    /// The "account" row: Reflex itself, and whether its daemon is up.
    private var identity: some View {
        HStack(spacing: 10) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 40, height: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text("Reflex").font(.system(size: 13, weight: .semibold))
                HStack(spacing: 5) {
                    Circle().fill(daemon.running ? Tone.done : Tone.blocked).frame(width: 6, height: 6)
                    Text(daemon.running ? agentsLine : "reflexd stopped")
                        .font(.system(size: 11)).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 6)
    }

    private var agentsLine: String {
        let n = store.state.agents.count
        let all = n == 1 ? "1 agent" : "\(n) agents"
        guard Settings.shared.usesCore else { return all + " in herdr" }
        let old = store.state.agents.filter(HerdrMove.inHerdr).count
        return old == 0 ? all : "\(all) · \(old) in herdr"
    }
}

/// System Settings' coloured rounded-square icon.
struct IconTile: View {
    var symbol: String
    var tint: Color
    var size: CGFloat = 22
    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * 0.5, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(tint, in: RoundedRectangle(cornerRadius: size * 0.26, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: size * 0.26, style: .continuous).strokeBorder(.white.opacity(0.12), lineWidth: 0.5))
    }
}

/// The header card at the top of each pane.
struct PaneHeader: View {
    var pane: SettingsPane
    var body: some View {
        VStack(spacing: 8) {
            IconTile(symbol: pane.symbol, tint: pane.tint, size: 56)
            Text(pane.title).font(.system(size: 22, weight: .bold))
            Text(pane.blurb).font(.system(size: 12.5)).foregroundStyle(.secondary)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 10)
    }
}

/// A row's title with an optional explanation under it.
struct RowLabel: View {
    var title: String
    var detail: String?
    init(_ title: String, _ detail: String? = nil) {
        self.title = title
        self.detail = detail
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
            if let detail {
                Text(detail).font(.system(size: 11.5)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// A full-row clickable disclosure for Settings forms: clicking anywhere on
/// the header row toggles it (never just the tiny chevron), and multi-line
/// RowLabel subtitles wrap cleanly without clipping.
struct DisclosureRow<Label: View, Content: View>: View {
    @Binding var isExpanded: Bool
    @ViewBuilder var content: () -> Content
    @ViewBuilder var label: () -> Label
    @State private var hovering = false

    var body: some View {
        Button {
            withAnimation(Motion.enter) { isExpanded.toggle() }
        } label: {
            HStack(alignment: .center, spacing: 8) {
                label()
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(hovering ? .primary : .secondary)
                    .rotationEffect(.degrees(isExpanded ? 90 : 0))
                    .animation(Motion.micro, value: isExpanded)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")

        if isExpanded {
            content()
        }
    }
}

// MARK: - General

/// Keep awake: off, while agents work, or always; a battery floor; the display.
private struct KeepAwakeSection: View {
    @ObservedObject var s = Settings.shared
    @ObservedObject var awake = KeepAwake.shared

    var body: some View {
        Section {
            Picker(selection: $s.awakeMode) {
                Text("Off").tag("off")
                Text("While agents work").tag("agents")
                Text("Always").tag("always")
            } label: {
                RowLabel("Keep the Mac awake", s.awakeMode == "agents"
                         ? "So an agent working through the night isn't stopped by sleep. Lets go a minute after the last one finishes."
                         : (s.awakeMode == "always" ? "While Reflex is running." : "macOS sleeps as usual."))
            }
            if s.awakeMode != "off" {
                Picker(selection: $s.awakeBattery) {
                    Text("Never").tag(0)
                    ForEach([10, 15, 20, 30, 50], id: \.self) { Text("At \($0)%").tag($0) }
                } label: {
                    RowLabel("On battery, let it sleep", "Unplugged and at or below this charge, Reflex stops keeping it awake.")
                }
                Toggle(isOn: $s.awakeDisplay) {
                    RowLabel("Keep the display on too", "Off: the screen may dim and lock; the Mac and your agents keep running.")
                }
            }
        } header: {
            Text("Keep awake")
        } footer: {
            if s.awakeMode != "off" {
                HStack(spacing: 6) {
                    Image(systemName: awake.holding ? "cup.and.saucer.fill" : "cup.and.saucer")
                        .foregroundStyle(awake.holding ? Tone.blocked : Color.secondary)
                    Text(awake.holding ? "Awake — \(awake.reason.lowercasedFirst)" : (awake.reason.isEmpty ? "Not holding: no agent is working." : awake.reason))
                        .font(Type.meta).foregroundStyle(.secondary)
                }
                .animation(Motion.micro, value: awake.holding)
            }
        }
    }
}

private extension String {
    var lowercasedFirst: String { isEmpty ? self : prefix(1).lowercased() + dropFirst() }
}

private struct GeneralPane: View {
    @ObservedObject var s = Settings.shared
    @ObservedObject var daemon = Daemon.shared
    @State private var login = SMAppService.mainApp.status == .enabled
    @State private var loginError: String?
    @State private var portDraft = String(Settings.shared.port)

    var body: some View {
        Form {
            Section { PaneHeader(pane: .general) }
            Section {
                Toggle(isOn: Binding(get: { login }, set: setLogin)) {
                    RowLabel("Open at login", loginError)
                }
                Picker(selection: $s.appearance) {
                    Text("System").tag("system")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                } label: {
                    RowLabel("Appearance", "Reflex's surfaces follow macOS, or stay light or dark.")
                }
                Toggle(isOn: $s.showInDock) {
                    RowLabel("Show in the Dock and ⌘Tab", s.menuBar ? "Off while the rail lives in the menu bar (see Rail), except while a terminal window is open."
                        : "When off, Reflex lives in the menu bar and at the edge, and in the Dock only while a terminal window is open.")
                }
                .disabled(s.menuBar)
                Toggle(isOn: $s.openCoreInHerdrApp) {
                    RowLabel("Open herdr-core agents in herdr-app",
                             "Focus or attach herdr-core terminals in a running herdr-app window instead of Reflex's own window. Falls back to Reflex when herdr-app isn't running.")
                }
                LabeledContent {
                    HStack(spacing: 4) { KeyCap(key: "⌥"); KeyCap(key: "⌥") }
                } label: {
                    RowLabel("Ask", MacControlAccess.current == .all ? "Double-tap Option anywhere." : "Review keyboard access in Setup.")
                }
            }
            KeepAwakeSection()
            Section("reflexd") {
                LabeledContent {
                    HStack {
                        Button("Open Log") { NSWorkspace.shared.open(Daemon.logURL) }
                        Button("Restart") { daemon.restart() }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Circle().fill(daemon.running ? Tone.done : Tone.blocked).frame(width: 7, height: 7)
                        RowLabel(daemon.running ? "Running" : "Stopped", daemon.lastError)
                    }
                }
                LabeledContent {
                    HStack(spacing: 6) {
                        TextField("", text: $portDraft, prompt: Text("47823"))
                            .labelsHidden()
                            .textFieldStyle(.roundedBorder)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                            .frame(width: 76)
                            .onSubmit(applyPort)
                        Button("Apply", action: applyPort)
                            .disabled(parsedPort == nil || parsedPort == s.port)
                    }
                } label: {
                    RowLabel("Local port", "Default 47823. Reflex picks the next free port automatically if it is in use.")
                }
                .onChange(of: s.port) { _, p in portDraft = String(p) }
            }
        }
    }

    private var parsedPort: Int? {
        guard let p = Int(portDraft.trimmingCharacters(in: .whitespacesAndNewlines)), (1024...65535).contains(p) else { return nil }
        return p
    }

    private func applyPort() {
        guard let p = parsedPort, p != s.port else { return }
        s.port = p
        portDraft = String(p)
        daemon.restart()
    }

    private func setLogin(_ on: Bool) {
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            loginError = nil
        } catch {
            loginError = error.localizedDescription
        }
        login = SMAppService.mainApp.status == .enabled
    }
}

// MARK: - Edge & Rail

private struct RailPane: View {
    @ObservedObject var s = Settings.shared
    var body: some View {
        Form {
            Section { PaneHeader(pane: .rail) }
            Section {
                Picker(selection: $s.menuBar) {
                    Text("Screen edge").tag(false)
                    Text("Menu bar").tag(true)
                } label: {
                    RowLabel("Where the rail lives", s.menuBar
                        ? "Click Reflex's menu bar icon for the waiting question or every agent; right-click for the menu. No edge, no Dock icon."
                        : "At the right edge of the screen. In the menu bar, Reflex also leaves the Dock.")
                }
            }
            Section {
                Toggle(isOn: $s.showStrip) {
                    RowLabel("Show the tab while agents are active", "A small tab at the edge: a ring per working agent, amber when one waits, green when done.")
                }
                Toggle(isOn: $s.surfaceQuestions) {
                    RowLabel("Surface new questions", "The rail opens briefly for questions. Permission requests stay until answered, dismissed or withdrawn.")
                }
                Toggle(isOn: $s.railAlways) {
                    RowLabel("Keep the rail open", "Otherwise it opens when you hover the tab or rest on the edge.")
                }
            }
            .disabled(s.menuBar)
            Section {
                Picker(selection: $s.edgeDelay) {
                    Text("Quick (0.3 s)").tag(0.3)
                    Text("Normal (0.5 s)").tag(0.5)
                    Text("Relaxed (0.8 s)").tag(0.8)
                } label: {
                    RowLabel("Rest on the edge", "How long the pointer rests on an empty right edge before the rail opens.")
                }
                .disabled(s.railAlways)
            }
            .disabled(s.menuBar)
        }
    }
}

// MARK: - Terminal

private struct TerminalPane: View {
    @ObservedObject var themes = Themes.shared
    @ObservedObject var settings = Settings.shared
    @State private var query = ""
    @State private var slot: Themes.Slot = Themes.shared.activeSlot
    @State private var listAt: String?

    private func name(_ s: Themes.Slot) -> String { s == .dark ? themes.darkName : themes.lightName }

    /// The slot's themes only: dark ones for Dark, light ones for Light.
    private var names: [String] {
        themes.names.filter { n in
            (query.isEmpty || n.localizedCaseInsensitiveContains(query))
                && (themes.darkness[n].map { $0 == (slot == .dark) } ?? true)
        }
    }

    var body: some View {
        Form {
            Section {
                HStack(spacing: 0) {
                    SlotCard(slot: .dark, name: themes.darkName, inUse: themes.activeSlot == .dark,
                             editing: slot == .dark, family: themes.fontFamily) { withAnimation(Motion.swap) { slot = .dark } }
                    Button { themes.linked.toggle() } label: {
                        Image(systemName: themes.linked ? "link" : "link.badge.plus")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(themes.linked ? Color.accentColor : .secondary)
                            .frame(width: 34, height: 34)
                            .contentShape(Circle())
                    }
                    .buttonStyle(Pressable())
                    .help(themes.linked ? "Paired: picking one picks its sibling" : "Not paired: each slot on its own")
                    SlotCard(slot: .light, name: themes.lightName, inUse: themes.activeSlot == .light,
                             editing: slot == .light, family: themes.fontFamily) { withAnimation(Motion.swap) { slot = .light } }
                }
            }
            Section {
                Picker(selection: $themes.mode) {
                    Text("Follow Reflex").tag(Themes.Mode.follow)
                    Text("Always dark").tag(Themes.Mode.dark)
                    Text("Always light").tag(Themes.Mode.light)
                } label: {
                    RowLabel("Terminal appearance", "Following Reflex, terminals switch with Settings → General → Appearance.")
                }
                Toggle(isOn: $themes.linked) {
                    RowLabel("Keep pairs together", "Picking TokyoNight picks TokyoNight Day, Catppuccin Mocha picks Latte — and back.")
                }
            }
            Section("Start from a pair") {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 132), spacing: 8)], spacing: 8) {
                    ForEach(Themes.starterPairs.filter { themes.names.contains($0.dark) && themes.names.contains($0.light) }) { pair in
                        PairChip(pair: pair, on: themes.darkName == pair.dark && themes.lightName == pair.light) {
                            withAnimation(Motion.swap) { themes.choose(pair) }
                        }
                    }
                }
                .padding(.vertical, 4)
            }
            Section {
                Picker(selection: $themes.fontFamily) {
                    ForEach(Themes.monospacedFamilies, id: \.self) { Text($0).tag($0) }
                } label: {
                    RowLabel("Font", themes.fontFamily == Themes.defaultFamily ? "The default." : "Default: \(Themes.defaultFamily).")
                }
                LabeledContent {
                    Stepper(value: $themes.fontSize, in: 9...22, step: 0.5) {
                        Text(String(format: "%.1f pt", themes.fontSize)).monospacedDigit()
                    }
                } label: {
                    RowLabel("Size")
                }
                Toggle(isOn: $settings.optimisticTyping) {
                    RowLabel("Optimistic typing", "Show keystrokes immediately on remote Macs and sandboxes before the echo returns.")
                }
            }
            Section {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("", text: $query, prompt: Text("Search \(slot == .dark ? "dark" : "light") themes"))
                        .textFieldStyle(.plain)
                }
                // Scrolls itself to the chosen theme, without moving the page.
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(names, id: \.self) { n in
                            ThemeRow(name: n, selected: n == name(slot))
                                .padding(.horizontal, 8).padding(.vertical, 4)
                                .background(n == name(slot) ? Color.accentColor.opacity(0.14) : .clear,
                                            in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                .contentShape(Rectangle())
                                .onTapGesture { withAnimation(Motion.swap) { themes.select(n, for: slot) } }
                                .id(n)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollPosition(id: $listAt, anchor: .center)
                .frame(height: 300)
                .scrollIndicators(.never)
                .onAppear { listAt = name(slot) }
                .onChange(of: slot) { _, s in listAt = name(s) }
                HStack {
                    Button("Import Theme…", action: importTheme)
                    Button("Show Themes Folder") {
                        let dir = Settings.supportDir.appendingPathComponent("themes")
                        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                        NSWorkspace.shared.open(dir)
                    }
                    Spacer()
                }
            } header: {
                HStack {
                    Text("Themes")
                    Spacer()
                    Segmented(selection: $slot, options: [("Dark", .dark), ("Light", .light)])
                }
            } footer: {
                Text("Every Ghostty theme when Ghostty is installed, and any Ghostty-format theme you import.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .onAppear { themes.learnDarkness() }
    }

    private func importTheme() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.prompt = "Import"
        panel.message = "Choose Ghostty-format theme files (palette = N=#rrggbb, background, foreground…)."
        guard panel.runModal() == .OK else { return }
        let added = themes.importThemes(panel.urls)
        if let first = added.first, let t = Themes.load(first) {
            slot = t.isDark ? .dark : .light
            themes.select(first, for: slot)
        }
    }
}

/// One slot as a small terminal: its theme, whether it is in use, and
/// whether the list below is choosing for it.
private struct SlotCard: View {
    var slot: Themes.Slot
    var name: String
    var inUse: Bool
    var editing: Bool
    var family: String
    var pick: () -> Void
    @State private var theme: TermTheme?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let t = theme {
                TerminalPreview(theme: t, family: family, size: 10, compact: true)
            } else {
                RoundedRectangle(cornerRadius: 10).fill(.quaternary).frame(height: 92)
            }
            HStack(spacing: 6) {
                Image(systemName: slot == .dark ? "moon.fill" : "sun.max.fill")
                    .font(.system(size: 10)).foregroundStyle(.secondary)
                Text(name).font(.system(size: 12, weight: .medium)).lineLimit(1)
                    .contentTransition(.interpolate)
                Spacer(minLength: 4)
                if inUse {
                    Text("In use")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Color.accentColor)
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(Color.accentColor.opacity(0.14), in: Capsule())
                        .transition(.opacity)
                }
            }
        }
        .padding(6)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(editing ? Color.accentColor : Color.primary.opacity(0.08), lineWidth: editing ? 2 : 1))
        .contentShape(Rectangle())
        .onTapGesture(perform: pick)
        .task(id: name) { theme = Themes.load(name) }
        .animation(Motion.swap, value: inUse)
    }
}

/// A starter pair: both backgrounds side by side, and the family's name.
private struct PairChip: View {
    var pair: Themes.Pair
    var on: Bool
    var pick: () -> Void
    @State private var dark: TermTheme?
    @State private var light: TermTheme?

    var body: some View {
        Button(action: pick) {
            HStack(spacing: 8) {
                HStack(spacing: 0) {
                    swatch(dark)
                    swatch(light)
                }
                .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(.primary.opacity(0.12)))
                Text(pair.name).font(.system(size: 12, weight: on ? .semibold : .regular)).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(6)
            .background(on ? Color.accentColor.opacity(0.14) : Color.primary.opacity(0.05),
                        in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(Pressable())
        .task {
            dark = Themes.load(pair.dark)
            light = Themes.load(pair.light)
        }
    }

    private func swatch(_ t: TermTheme?) -> some View {
        ZStack {
            Color(hex: t?.background ?? "#808080")
            HStack(spacing: 2) {
                ForEach([1, 2, 4], id: \.self) { i in
                    Circle().fill(Color(hex: t?.palette[i] ?? "#808080")).frame(width: 4, height: 4)
                }
            }
        }
        .frame(width: 26, height: 22)
    }
}

/// A few lines of a fake agent session, in the chosen font and colours.
private struct TerminalPreview: View {
    var theme: TermTheme
    var family: String
    var size: Double
    var compact = false

    private func c(_ i: Int) -> Color { Color(hex: theme.palette[i]) }

    var body: some View {
        let font = Font(Themes.font(family, size: size))
        VStack(alignment: .leading, spacing: 3) {
            (Text("~/VCS/jev-fabric ").foregroundColor(c(4)) + Text("main ").foregroundColor(c(5)) + Text("❯ ").foregroundColor(c(2)) + Text("claude"))
            (Text("● ").foregroundColor(c(2)) + Text("Read ").bold() + Text("src/follow.ts").foregroundColor(c(6)))
            (Text("  + ").foregroundColor(c(2)) + Text("fuel loop bounded at 64").foregroundColor(c(2)))
            if !compact {
                (Text("  - ").foregroundColor(c(1)) + Text("unbounded retry").foregroundColor(c(1)))
            }
            (Text("? ").foregroundColor(c(3)) + Text("Run the tests now? ") + Text("1 Yes  2 No").foregroundColor(c(8)))
        }
        .font(font)
        .foregroundColor(Color(hex: theme.foreground))
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(compact ? 10 : 14)
        .background(Color(hex: theme.background), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.primary.opacity(0.08)))
    }
}

private struct ThemeRow: View {
    var name: String
    var selected: Bool
    @State private var theme: TermTheme?

    var body: some View {
        HStack(spacing: 10) {
            ZStack(alignment: .leading) {
                RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Color(hex: theme?.background ?? "#000000"))
                HStack(spacing: 2) {
                    Text("Aa").font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundStyle(Color(hex: theme?.foreground ?? "#ffffff"))
                    ForEach(Array((theme?.palette ?? []).enumerated()).filter { [1, 2, 3, 4, 5, 6].contains($0.offset) }, id: \.offset) { _, c in
                        Circle().fill(Color(hex: c)).frame(width: 6, height: 6)
                    }
                }
                .padding(.horizontal, 6)
            }
            .frame(width: 92, height: 22)
            .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(.primary.opacity(0.1)))
            Text(name)
            Spacer()
            if selected { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
        }
        .task(id: name) { theme = Themes.load(name) }
    }
}

// MARK: - Projects

private struct ProjectsPane: View {
    @ObservedObject var s = Settings.shared
    @ObservedObject var store = Store.shared

    private var roots: [String] { s.roots.split(separator: ":").map(String.init) }

    var body: some View {
        Form {
            Section { PaneHeader(pane: .projects) }
            Section {
                ForEach(roots, id: \.self) { root in
                    HStack {
                        Image(systemName: "folder.fill").foregroundStyle(Color(red: 0.2, green: 0.6, blue: 0.95))
                        Text(root.abbreviatingHome)
                        Spacer()
                        Button {
                            Onboarding.shared.setRoots(roots.filter { $0 != root })
                        } label: { Image(systemName: "minus.circle.fill").foregroundStyle(.secondary) }
                        .buttonStyle(.plain)
                        .help("Remove")
                    }
                }
                HStack {
                    Button("Add Folder…") { Onboarding.shared.addRoot() }
                    Spacer()
                    Text(store.state.folders == 0 ? "indexing…" : "\(store.state.folders) repositories")
                        .foregroundStyle(.secondary).monospacedDigit()
                }
            } header: {
                Text("Folders")
            } footer: {
                Text("Reflex indexes the repositories under these folders — names, descriptions, recent commits, when you last worked in them — so your decision model can start a session in the right one.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if !s.extraFolders.isEmpty {
                Section {
                    ForEach(s.extraFolders, id: \.self) { f in
                        HStack {
                            Image(systemName: "folder").foregroundStyle(.secondary)
                            Text(f.abbreviatingHome)
                            Spacer()
                            Button {
                                s.extraFolders.removeAll { $0 == f }
                                Task { await Client.local.reindex() }
                            } label: { Image(systemName: "minus.circle.fill").foregroundStyle(.secondary) }
                            .buttonStyle(.plain)
                            .help("Remove")
                        }
                    }
                } header: {
                    Text("Added from the Ask bar")
                } footer: {
                    Text("Single folders you chose with “Choose folder…” that sit outside the folders above.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            Section {
                LabeledContent {
                    TextField("", text: $s.newKeyword, prompt: Text("new project"))
                        .frame(maxWidth: 180)
                        .multilineTextAlignment(.trailing)
                } label: {
                    RowLabel("New project keyword", "Say this in a request to start in a new folder. Otherwise Reflex picks an existing one — or suggests a new folder only when nothing fits, and asks you to name it.")
                }
                Picker(selection: $s.newRoot) {
                    Text("First folder above").tag("")
                    ForEach(roots, id: \.self) { Text($0.abbreviatingHome).tag($0) }
                } label: {
                    RowLabel("New projects go in")
                }
            } header: {
                Text("New projects")
            }
            Section {
                LabeledContent {
                    Button("Rebuild") { Task { await Client.local.reindex() } }
                } label: {
                    RowLabel("Folder index", "Rebuilt on its own every few minutes.")
                }
                Picker(selection: Binding(get: { s.backend }, set: { s.backend = $0; Daemon.shared.restart() })) {
                    Text("herdr-core").tag("core")
                    Text("herdr").tag("herdr")
                } label: {
                    RowLabel("New sessions start in", "Agents already running in either stay listed, and you can still answer and open them.")
                }
                LabeledContent {
                    TextField("", text: $s.coreSession, prompt: Text("default"))
                        .frame(maxWidth: 180)
                        .multilineTextAlignment(.trailing)
                } label: {
                    RowLabel("herdr-core session", "HC_SESSION: leave empty for the default core. Restart reflexd after changing.")
                }
                Toggle(isOn: $s.startCore) {
                    RowLabel("Start herdr-core when it isn't running", "Its agents keep running whatever happens to Reflex; after a reboot it starts again here.")
                }
                LabeledContent {
                    TextField("", text: $s.herdrSession, prompt: Text("default"))
                        .frame(maxWidth: 180)
                        .multilineTextAlignment(.trailing)
                } label: {
                    RowLabel("herdr session", "Leave empty for herdr's default session. Restart reflexd after changing.")
                }
                Toggle(isOn: $s.startHerdr) {
                    RowLabel("Start herdr when it isn't running", "While new sessions start in herdr: after a restart, say, Reflex starts herdr's server in the background, the way herdr itself does.")
                }
            }
        }
    }
}

// MARK: - Machines

private struct MachinesPane: View {
    @ObservedObject var machines = MachinesModel.shared
    @ObservedObject var store = Store.shared
    @ObservedObject var onboarding = Onboarding.shared
    @State private var addOpen = false
    @State private var herdrOpen = !Settings.shared.usesCore

    var body: some View {
        Form {
            Section { PaneHeader(pane: .machines) }
                .onAppear {
                    Machines.shared.refresh()
                    onboarding.refresh()
                    onboarding.askLatest()
                }
            MachineCardsSection()
            SessionsSection()
            TrustSection()
            BoatSection(p: .gcp)
            if onboarding.boatInstalled || Sandbox.boat.installed { BoatSection(p: .boat) }
            BoatSection(p: .instabox)
            if !machines.rows.isEmpty {
                Section {
                    DisclosureRow(isExpanded: $herdrOpen) {
                        ForEach(machines.rows) { m in
                            MachineRow(machine: m, agents: store.state.agents.filter { $0.machine == m.key }.count)
                        }
                    } label: {
                        RowLabel("herdr's machines", "\(machines.rows.count) over Reflex's own ssh tunnels, for sessions still in herdr")
                    }
                }
            }
            Section {
                DisclosureRow(isExpanded: $addOpen) {
                    MachineSteps()
                    AddMachineView()
                } label: {
                    Label("Add a machine", systemImage: "plus.circle.fill").font(.system(size: 13, weight: .medium))
                }
            }
        }
    }
}

/// What each machine is (MacBook Air, Mac mini, Linux), asked once over
/// herdr-core's line: its card's icon and subtitle.
@MainActor
final class MachineKinds: ObservableObject {
    static let shared = MachineKinds()
    @Published private(set) var models: [String: String] = [:]
    private var asked: Set<String> = []

    func look(_ machine: String) {
        guard !asked.contains(machine) else { return }
        asked.insert(machine)
        Task {
            let (code, out) = await Boat.runAt("if [ \"$(uname -s)\" = Darwin ]; then system_profiler SPHardwareDataType 2>/dev/null | sed -n 's/^ *Model Name: //p' | head -1; else echo Linux; fi",
                                               from: machine, dir: "~", timeout: 20)
            let model = out.split(separator: "\n").last.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
            if code == 0, !model.isEmpty { models[machine] = model } else { asked.remove(machine) }
        }
    }

    func symbol(_ machine: String, boat: Bool = false, sandbox: Sandbox? = nil) -> String {
        if sandbox == .gcp { return "cloud.fill" }
        if boat || sandbox == .boat { return "sailboat.fill" }
        if sandbox == .instabox { return "cube.fill" }
        let m = models[machine] ?? ""
        if m.contains("MacBook") { return "laptopcomputer" }
        if m.contains("mini") { return "macmini.fill" }
        if m.contains("Studio") { return "macstudio.fill" }
        if m.contains("Mac Pro") { return "macpro.gen3.fill" }
        if m == "Linux" { return "server.rack" }
        return "desktopcomputer"
    }

    func tint(_ machine: String, boat: Bool = false, sandbox: Sandbox? = nil) -> Color {
        if sandbox == .gcp { return Color(red: 0.26, green: 0.52, blue: 0.96) }
        if boat || sandbox == .boat { return Color(red: 0.11, green: 0.62, blue: 0.86) }
        if sandbox == .instabox { return Color(red: 0.55, green: 0.36, blue: 0.86) }
        return models[machine] == "Linux" ? Color(red: 0.93, green: 0.55, blue: 0.2) : Color(red: 0.42, green: 0.45, blue: 0.95)
    }
}

/// One machine: what it is, how it's connected, its agents, and what you can
/// do with it (a shell there, its sessions here, resume, remove).
private struct MachineCard: View {
    var name: String
    var title: String
    var subtitle: String
    var symbol: String
    var tint: Color
    var status: (tone: Color, text: String)
    var action: (label: String, run: () -> Void, disabled: Bool)? = nil
    var menu: AnyView? = nil
    var hint = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                ZStack(alignment: .bottomTrailing) {
                    Image(systemName: symbol)
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(.white)
                        .frame(width: 38, height: 38)
                        .background(tint.gradient, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    Circle().fill(status.tone)
                        .frame(width: 10, height: 10)
                        .overlay(Circle().strokeBorder(Color(nsColor: .windowBackgroundColor), lineWidth: 2))
                        .offset(x: 3, y: 3)
                }
                Spacer(minLength: 4)
                if let menu {
                    Menu { menu } label: {
                        Image(systemName: "ellipsis.circle")
                            .font(.system(size: 15))
                            .foregroundStyle(.secondary)
                            .frame(width: 24, height: 24, alignment: .topTrailing)
                            .contentShape(Rectangle())
                    }
                    .menuStyle(.button)
                    .buttonStyle(.plain)
                    .menuIndicator(.hidden)
                    .fixedSize()
                }
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                Text(subtitle).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
            }
            HStack(spacing: 6) {
                Text(status.text).font(.system(size: 11.5)).foregroundStyle(.secondary).lineLimit(2, reservesSpace: true)
                Spacer(minLength: 0)
                if let action {
                    Button(action.label, action: action.run).controlSize(.small).disabled(action.disabled)
                }
            }
        }
        .padding(12)
        // Every card the same size: a long status takes its two lines, never more.
        .frame(maxWidth: .infinity, minHeight: 136, maxHeight: 136, alignment: .topLeading)
        .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.primary.opacity(0.08)))
        .help(hint)
    }
}

/// This Mac and every machine herdr-core reaches, as cards.
private struct MachineCardsSection: View {
    @ObservedObject var store = Store.shared
    @ObservedObject private var lifetime = BoatLifetime.shared
    @ObservedObject private var kinds = MachineKinds.shared
    @ObservedObject private var access = FileAccess.shared
    // What it showed last (this run's list, else the last one saved) until the core answers.
    @State private var rows: [CoreMachines.Machine] = CoreMachines.listed ? CoreMachines.known : (ViewCache.load("machines") ?? [])
    @State private var loaded = false
    @State private var removing: CoreMachines.Machine?
    @State private var removingNames: Set<String> = []
    @State private var reconnecting: Set<String> = []
    @State private var failure: String?

    var body: some View {
        Section {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 180), spacing: 10, alignment: .top)], alignment: .leading, spacing: 10) {
                thisMac
                ForEach(rows, id: \.name) { card($0) }
            }
            .padding(.vertical, 4)
            if loaded && rows.isEmpty {
                Text("No other machine yet: add one below, or move a session to Google Cloud, boat, or instabox with the box button in its window.")
                    .font(.system(size: 11.5)).foregroundStyle(.secondary)
            }
        } header: {
            HStack {
                Text("Your machines")
                Spacer()
                if !lifetime.awake.isEmpty {
                    Button("Pause All") { lifetime.sleepAll() }
                        .controlSize(.small)
                        .help("Stops Google Cloud VMs and boat sandboxes (disks kept) and pauses instabox boxes (programs kept, only disk costs). Resume brings each back.")
                }
            }
        } footer: {
            Text("herdr-core keeps an ssh line to each. Their sessions join the rail, the inbox and the ⌥⌥ bar with the machine's name, and every Reflex listens on the others for a session asking home.")
                .font(Type.meta).foregroundStyle(.secondary)
        }
        .confirmationDialog("Remove \(removing?.name ?? "")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible) {
            Button("Remove Machine", role: .destructive) {
                guard let m = removing else { return }
                removing = nil
                removingNames.insert(m.name)
                rows.removeAll { $0.name == m.name }
                ViewCache.save("machines", rows)
                Store.shared.forgetMachine(m.name)
                Task { @MainActor in
                    defer { removingNames.remove(m.name) }
                    do {
                        if Boat.made(m.name) { try await Boat.remove(m.name) } else { try await CoreMachines.remove(m.name) }
                    } catch { failure = error.localizedDescription }
                    await load()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(removing.map { Boat.made($0.name) ? "Its \((Sandbox.of($0.name) ?? .gcp).noun) is deleted too, with its disk." : "herdr-core forgets the connection; sessions there keep running, and you can add it again." } ?? "")
        }
        .alert("Couldn't remove it", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("OK", role: .cancel) { failure = nil }
        } message: { Text(failure ?? "") }
        .task {
            kinds.look(Boat.here)
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    private func load() async {
        let fresh = (await CoreMachines.list(fresh: 2)).filter { !removingNames.contains($0.name) }
        // (An answer that didn't come keeps what is shown.)
        guard CoreMachines.listed else { return }
        if fresh != rows { rows = fresh; ViewCache.save("machines", fresh) }
        loaded = true
        for m in rows where m.state == "connected" && !Boat.made(m.name) {
            kinds.look(m.name)
        }
    }

    private func count(_ n: Int) -> String { n == 0 ? "No agents" : n == 1 ? "1 agent" : "\(n) agents" }

    private var thisMac: some View {
        let n = store.state.agents.filter { !$0.remote }.count
        return MachineCard(name: Boat.here, title: Host.current().localizedName ?? "This Mac",
                           subtitle: "This Mac" + (kinds.models[Boat.here].map { " · \($0)" } ?? ""),
                           symbol: kinds.symbol(Boat.here), tint: Color(red: 0.36, green: 0.39, blue: 0.47),
                           status: (Tone.done, count(n)),
                           action: ("Stream", { DesktopStream.open("this-mac") }, false),
                           menu: AnyView(Group {
                               Button("Stream Screen (voxl)") { DesktopStream.open("this-mac") }
                               Button("Open Reflex Web…") { DesktopStream.openWebApp() }
                               Divider()
                               Button("Screen Recording Settings…") { Onboarding.shared.openScreenRecordingSettings() }
                           }),
                           hint: "Where this Reflex runs")
    }

    private func status(_ m: CoreMachines.Machine, agents: Int) -> (tone: Color, text: String) {
        if lifetime.resuming.contains(m.name) { return (Tone.working, "Resuming…") }
        if lifetime.sleeping.contains(m.name) { return (Tone.working, lifetime.turningOff.contains(m.name) ? "Turning off…" : "Pausing…") }
        if reconnecting.contains(m.name) { return (Tone.working, "Connecting…") }
        if lifetime.isDown(m.name) {
            let svc = Sandbox.of(m.name) ?? .gcp
            if lifetime.putDown[m.name] != nil {
                return (Color.secondary, lifetime.downWhy[m.name] == "suspended" ? "Paused; its programs are kept, only its disk costs"
                                                                          : svc == .boat ? "Turned off; its disk is kept 14 days" : "Turned off; its disk is kept")
            }
            if lifetime.downWhy[m.name] == "error" { return (Tone.blocked, "\(svc.title) lost its machine; Resume brings it back") }
            if svc == .gcp { return (Color.secondary, "Stopped after \(BoatLifetime.idleLabel(for: m.name)) idle; its disk is kept") }
            if svc == .instabox { return (Color.secondary, "Paused after \(BoatLifetime.idleLabel(for: m.name)) idle; its programs are kept") }
            return (Color.secondary, "Stopped after an hour idle; its disk is kept 14 days")
        }
        if let p = lifetime.problem[m.name] { return (Tone.blocked, p) }
        switch m.state {
        case "connected": return (Tone.done, count(agents))
        case "connecting": return (Tone.working, "Connecting…")
        case "needs_login": return (Tone.blocked, "Needs you to sign in: hc machine connect \(m.name)")
        case "needs_update": return (Tone.blocked, "Its herdr-core needs an update")
        default: return (Tone.blocked, m.why.isEmpty ? m.state : m.why)
        }
    }

    private func isMac(_ m: CoreMachines.Machine) -> Bool {
        !Boat.made(m.name) && !CoreMachines.sharedByReflex(m.name) && Sandbox.of(m.name) == nil && kinds.models[m.name] != "Linux"
    }

    /// The one button a card shows: Stream a connected Mac, Resume a stopped
    /// sandbox, or Reconnect a machine that dropped.
    private func action(_ m: CoreMachines.Machine) -> (label: String, run: () -> Void, disabled: Bool)? {
        let name = m.name
        if lifetime.resuming.contains(name) { return ("Resuming…", {}, true) }
        if lifetime.isDown(name) { return ("Resume", { BoatLifetime.shared.resume(name) }, false) }
        if reconnecting.contains(name) { return ("Connecting…", {}, true) }
        if m.state == "connected" {
            return isMac(m) ? ("Stream", { DesktopStream.open(name) }, false) : nil
        }
        if m.state == "connecting" { return nil }
        return ("Reconnect", {
            reconnecting.insert(name)
            Task { @MainActor in
                defer { reconnecting.remove(name) }
                _ = try? await HerdrCore.call("machine.connect", ["machine": name], timeout: 30)
                _ = await CoreMachines.list(fresh: 0)
                await load()
            }
        }, false)
    }

    @ViewBuilder private func menu(_ m: CoreMachines.Machine, movable: [AgentInfo]) -> some View {
        if isMac(m) {
            Button("Stream Screen (voxl)") { DesktopStream.open(m.name) }
                .disabled(m.state != "connected")
                .help("Opens \(m.name)'s screen over voxl through Reflex's authenticated browser proxy.")
            Divider()
        }
        Button("Open Terminal There") { OpenIn.openShell(on: m.name, cwd: "") }
            .disabled(m.state != "connected" || OpenIn.terminal == nil)
        Button(movable.isEmpty ? "Move Its Sessions Here" : "Move Its \(movable.count) Session\(movable.count == 1 ? "" : "s") Here") {
            HerdrMove.shared.move(movable, to: Boat.here)
        }
        .disabled(movable.isEmpty)
        // A Mac's protected folders: allowed on its own screen.
        if !Boat.made(m.name), kinds.models[m.name].map({ $0 != "Linux" }) ?? false {
            Menu("Files & Folders on \(m.name)") {
                Text("Open Herdr Core, scroll to the top and choose the folders you need.")
                Button("Open Files & Folders on \(m.name)…") { access.onMac(m.name, open: true) }
                Button("Check folders") { access.onMac(m.name, open: false) }
                if let status = access.remote[m.name] { Text(status) }
            }
            .disabled(m.state != "connected" || access.busy.contains(m.name))
        }
        // A sandbox up: turned off (Google Cloud / boat) or paused (instabox).
        if let svc = Sandbox.of(m.name), svc == .gcp || svc == .instabox || Boat.made(m.name) || CoreMachines.sharedByReflex(m.name) {
            let busy = lifetime.isDown(m.name) || lifetime.sleeping.contains(m.name) || lifetime.resuming.contains(m.name)
            Divider()
            if svc == .instabox {
                Button("Pause") { lifetime.sleep(m.name, off: false) }.disabled(busy)
                    .help("Its memory and programs are kept and it costs only its disk; Resume carries on in seconds.")
            }
            Button(svc == .boat ? "Turn Off (Disk Kept 14 Days)" : "Turn Off") { lifetime.sleep(m.name, off: true) }.disabled(busy)
                .help("Its programs end; its disk is kept. Resume starts it again with its sessions.")
        }
        Divider()
        Button("Remove…", role: .destructive) { removing = m }
    }

    private func subtitle(_ m: CoreMachines.Machine) -> String {
        if Boat.made(m.name), m.name.hasPrefix("lane-") {
            let from = CoreMachines.madeFrom(m.name)
            let kind = Sandbox.of(m.name) == .gcp ? "Google Cloud lane" : "instabox lane"
            return kind + (from.hasPrefix("fork:") ? " · from \(String(from.dropFirst(5)) == Boat.here ? "this Mac" : String(from.dropFirst(5)))" : "")
        }
        if Boat.made(m.name) { return (Sandbox.of(m.name) ?? .gcp).noun }
        if let from = CoreMachines.sharedFrom(m.name) {
            let kind = m.target.contains("gcloud compute ssh") ? "Google Cloud VM" : m.target.contains("boat ssh") ? "boat sandbox" : m.target.contains("instabox ssh") ? "instabox box" : "ssh \(m.target)"
            return kind + " · shared from \(from)"
        }
        if let svc = Sandbox.of(m.name), svc == .gcp || svc == .instabox { return svc.noun }
        if let model = kinds.models[m.name] { return "\(model) · \(m.host.isEmpty ? m.target : m.host)" }
        return m.temporary ? "temporary · \(m.target)" : "ssh \(m.target)"
    }

    private func card(_ m: CoreMachines.Machine) -> some View {
        let detected = Sandbox.of(m.name)
        let svc = (detected == .gcp || detected == .instabox || Boat.made(m.name) || CoreMachines.sharedByReflex(m.name)) ? detected : nil
        let agents = store.state.agents.filter { $0.machine == m.name }
        let movable = agents.filter { HerdrMove.crossMachineKinds.contains($0.kind) && !$0.session.isEmpty }
        let via = m.target.contains(" ssh ") && svc != nil ? m.target : "ssh \(m.target)"
        let hint = via + (m.version.isEmpty ? "" : " · hc \(m.version)")
        return MachineCard(name: m.name, title: m.name, subtitle: subtitle(m),
                           symbol: kinds.symbol(m.name, sandbox: svc), tint: kinds.tint(m.name, sandbox: svc),
                           status: status(m, agents: agents.count), action: action(m),
                           menu: AnyView(menu(m, movable: movable)), hint: hint)
    }
}

/// Where new sessions start, and moving a whole machine's sessions.
private struct SessionsSection: View {
    @ObservedObject var s = Settings.shared
    @ObservedObject private var store = Store.shared
    @ObservedObject private var move = HerdrMove.shared
    @State private var machines: [String] = (CoreMachines.listed ? CoreMachines.known : (ViewCache.load("machines") ?? []))
        .filter { $0.state == "connected" }.map(\.name)
    @State private var from = Boat.here
    @State private var to = ""

    private func label(_ m: String) -> String { m == Boat.here ? "This Mac" : m }

    private var sessions: [AgentInfo] {
        store.state.agents.filter { Boat.name($0.machine) == from && HerdrMove.crossMachineKinds.contains($0.kind) && !$0.session.isEmpty }
    }

    var body: some View {
        Section {
            Picker(selection: $s.defaultMachine) {
                Text("This Mac").tag("")
                ForEach(Sandbox.available) { p in Text("A new \(p.noun)").tag(p.key) }
                ForEach(machines.filter { !Boat.made($0) }, id: \.self) { Text($0).tag($0) }
            } label: {
                Label("Start new sessions on", systemImage: "play.circle")
            }
            .help("The ⌥⌥ bar starts with this @machine; × or ⌫ on the token starts one here instead.")
            LabeledContent {
                HStack(spacing: 6) {
                    Picker("From", selection: $from) {
                        ForEach([Boat.here] + machines, id: \.self) { Text(label($0)).tag($0) }
                    }
                    .labelsHidden().fixedSize()
                    Image(systemName: "arrow.right").foregroundStyle(.secondary)
                    Picker("To", selection: $to) {
                        Text("Choose…").tag("")
                        ForEach(([Boat.here] + machines).filter { $0 != from }, id: \.self) { Text(label($0)).tag($0) }
                    }
                    .labelsHidden().fixedSize()
                    Button(sessions.isEmpty ? "Move" : "Move \(sessions.count)") { move.move(sessions, to: to) }
                        .disabled(sessions.isEmpty || to.isEmpty || to == from)
                }
            } label: {
                Label("Move every session", systemImage: "arrow.left.arrow.right.circle")
            }
            .help("claude, pi, pi-fabric and codex sessions on one machine to another, each with its project and conversation, copied through this Mac. A busy one goes when its turn ends. Retiring a Mac: from the one you keep, move everything off it.")
        } header: {
            Text("Sessions")
        }
        .task {
            while !Task.isCancelled {
                machines = await CoreMachines.list().filter { $0.state == "connected" }.map(\.name)
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }
}

/// What a session on another machine may do here without asking you.
private struct TrustSection: View {
    @ObservedObject var s = Settings.shared

    var body: some View {
        Section {
            Picker(selection: $s.moveApproval) {
                Text("Ask every time").tag("ask")
                Text("Allow for sandboxes Reflex made").tag("made")
                Text("Always allow").tag("always")
            } label: {
                Label("Move itself", systemImage: "shippingbox")
            }
            .help("reflex move: its window shows Move and Not Now. Pressing the box button in its window is your OK by itself.")
            Picker(selection: $s.fileApproval) {
                Text("Ask every time").tag("ask")
                Text("Allow for sandboxes Reflex made").tag("made")
                Text("Always allow").tag("always")
            } label: {
                Label("Take files from this Mac", systemImage: "tray.and.arrow.down")
            }
            .help("reflex files fetch home and ls: its window shows Send and Not Now. Files go to the same ~ path there.")
            Picker(selection: $s.runApproval) {
                Text("Ask every time").tag("ask")
                Text("Allow from my Macs").tag("macs")
                Text("Always allow").tag("always")
            } label: {
                Label("Run commands on this Mac", systemImage: "terminal")
            }
            .help("reflex exec home: its window shows the command with Run and Not Now; its output and exit code go back. Always allow includes boat sandboxes: an agent there runs commands here without asking, so what it read (a web page, a repo) could steer what runs on this Mac.")
        } header: {
            Text("What sessions elsewhere may do")
        } footer: {
            Text(s.runApproval == "always" ? "Commands from Google Cloud, boat, and instabox sandboxes run here without asking." : "Commands from Google Cloud, boat, and instabox sandboxes ask, unless you choose Always allow.")
                .font(Type.meta).foregroundStyle(.secondary)
        }
    }
}

/// Google Cloud, boat.dev, or instabox: the template new machines there start from, their
/// size, and the skill.
private struct BoatSection: View {
    var p: Sandbox
    @ObservedObject var s = Settings.shared
    @ObservedObject private var o = Onboarding.shared
    @ObservedObject private var gcpTemplate = BoatTemplate.gcp
    @ObservedObject private var boatTemplate = BoatTemplate.shared
    @ObservedObject private var instaboxTemplate = BoatTemplate.instabox
    @State private var skill = Boat.skillInstalled
    private var template: BoatTemplate {
        switch p {
        case .gcp: return gcpTemplate
        case .boat: return boatTemplate
        case .instabox: return instaboxTemplate
        }
    }
    private var tool: Onboarding.Tool {
        switch p {
        case .gcp: return .gcp
        case .boat: return .boat
        case .instabox: return .instabox
        }
    }
    private var cliInstalled: Bool {
        switch p {
        case .gcp: return o.gcloudInstalled || p.installed
        case .boat: return o.boatInstalled || p.installed
        case .instabox: return o.instaboxInstalled || p.installed
        }
    }
    private var cliBehind: Bool {
        switch p {
        case .gcp: return false
        case .boat: return o.boatBehind
        case .instabox: return o.instaboxBehind
        }
    }
    private var cliDetail: String? {
        switch p {
        case .gcp: return o.gcloudDetail
        case .boat: return o.boatDetail
        case .instabox: return o.instaboxDetail
        }
    }

    private var templateText: (title: String, tone: Color, detail: String) {
        switch template.state {
        case .unknown: return ("Checking…", .secondary, "")
        case .none: return ("No template yet", Tone.working, "The first move to \(p.title) asks the agent to build one with the reflex skill: this Mac's tools and settings, saved as a private \(p == .gcp ? "Compute Engine image in your GCP project" : "snapshot in your \(p.rawValue) account"). Your logins never go in it.")
        case .current(let built): return ("Up to date", Tone.done, "Built \(Self.day(built)). New \(p.nouns) start from it in seconds.")
        case .stale(let built, let changed): return ("Changed here", Tone.blocked, "Built \(Self.day(built)); changed here since: \(changed.joined(separator: ", ")). Keep if it doesn't matter to your sandboxes; Rebuild… has an agent build it again.")
        }
    }

    var body: some View {
        Section {
            if !cliInstalled {
                if p == .gcp {
                    LabeledContent {
                        HStack(spacing: 6) {
                            if o.failures[tool.rawValue] != nil {
                                Button("Copy Command") { o.copy(tool.command) }.controlSize(.small)
                            }
                            Button(o.installLabel(.gcp)) { o.install(.gcp) }
                                .controlSize(.small)
                                .disabled(o.working != nil)
                                .help(tool.command)
                        }
                    } label: {
                        RowLabel("The gcloud CLI isn't installed",
                                 o.failures[tool.rawValue].map { "Didn't install: \($0)" }
                                    ?? "Install Google Cloud CLI (brew install --cask gcloud-cli) and run gcloud auth login: then the box button in a terminal window moves a session to a new Google Cloud VM.")
                    }
                } else if p == .boat {
                    RowLabel("The boat CLI isn't installed", "Install it from docs.boat.dev and run boat login: then the box button in a terminal window moves a session to a new boat machine.")
                } else {
                    LabeledContent {
                        HStack(spacing: 6) {
                            if o.failures[tool.rawValue] != nil {
                                Button("Copy Command") { o.copy(tool.command) }.controlSize(.small)
                            }
                            Button(o.installLabel(.instabox)) { o.install(.instabox) }
                                .controlSize(.small)
                                .disabled(o.working != nil)
                                .help(tool.command)
                        }
                    } label: {
                        RowLabel("The instabox CLI isn't installed",
                                 o.failures[tool.rawValue].map { "Didn't install: \($0)" }
                                    ?? "Install it from instabox.sh and run instabox login: then the box button in a terminal window moves a session to a new instabox box.")
                    }
                }
            } else {
                let updating = o.working == tool.rawValue
                let failed = o.failures[tool.rawValue] != nil
                LabeledContent {
                    HStack(spacing: 8) {
                        if cliBehind {
                            Text("Update available")
                                .font(.system(size: 11, weight: .semibold))
                                .padding(.horizontal, 8).padding(.vertical, 3)
                                .background(Tone.done.opacity(0.16), in: Capsule())
                                .foregroundStyle(Tone.done)
                        }
                        if failed {
                            Button("Copy Command") { o.copy(tool.updateCommand) }.controlSize(.small)
                        }
                        if p != .gcp && (cliBehind || failed || updating) {
                            Button(updating ? "Updating…" : (failed ? "Try Again" : "Update")) {
                                if p == .boat { o.updateBoat() } else { o.updateInstabox() }
                            }
                            .controlSize(.small)
                            .disabled(o.working != nil)
                            .help(tool.updateCommand)
                        } else if p != .gcp {
                            Button(o.checkingUpdates ? "Checking…" : "Check") { o.checkTools() }
                                .controlSize(.small)
                                .disabled(o.checkingUpdates || o.working != nil)
                                .help("Check for \(p.rawValue) CLI updates")
                        }
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Label("\(p.cliBinary) CLI", systemImage: "terminal")
                        if let cliDetail {
                            Text(cliDetail)
                                .font(.system(size: 11))
                                .foregroundStyle(failed ? Tone.blocked : .secondary)
                                .lineLimit(2)
                        }
                    }
                }
                LabeledContent {
                    HStack(spacing: 8) {
                        Text(templateText.title)
                            .font(.system(size: 11, weight: .semibold))
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .background(templateText.tone.opacity(0.16), in: Capsule())
                            .foregroundStyle(templateText.tone)
                        switch template.state {
                        case .stale:
                            Button("Keep") { template.keep() }.controlSize(.small)
                                .help("What changed doesn't matter to your sandboxes: the template is current as it is.")
                            Button("Rebuild…") { template.rebuild() }.controlSize(.small)
                                .help("Starts a session in which an agent rebuilds the template from this Mac's setup (no session of yours moves).")
                        case .none:
                            Button("Build…") { template.rebuild() }.controlSize(.small)
                                .help("Starts a session in which an agent builds the template from this Mac's setup.")
                        default:
                            Button("Check") { Task { await template.refresh(fresh: 0) } }.controlSize(.small)
                        }
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Label("Template", systemImage: "square.stack.3d.up")
                        if case .stale(_, let changed) = template.state {
                            Text("Changed: " + changed.map { $0.replacingOccurrences(of: NSHomeDirectory(), with: "~") }.joined(separator: ", "))
                                .font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }
                }
                .help(templateText.detail)
            }
            if p == .gcp {
                LabeledContent {
                    TextField("", text: $s.gcpProject, prompt: Text("Auto (env or gcloud config)"))
                        .textFieldStyle(.roundedBorder)
                        .labelsHidden()
                        .frame(maxWidth: 260)
                } label: {
                    Label("Project ID", systemImage: "folder.badge.gearshape")
                }
                .help("Optional GCP project override. Leave blank to resolve from REFLEX_GCP_PROJECT / GCP_PROJECT / GOOGLE_CLOUD_PROJECT or gcloud config.")
                LabeledContent {
                    TextField("", text: $s.gcpZone, prompt: Text("Auto (us-central1-a)"))
                        .textFieldStyle(.roundedBorder)
                        .labelsHidden()
                        .frame(maxWidth: 260)
                } label: {
                    Label("Zone", systemImage: "globe")
                }
                .help("Optional Compute Engine zone override. Leave blank to resolve from REFLEX_GCP_ZONE, gcloud config, or us-central1-a.")
                Picker(selection: $s.gcpMachineType) {
                    Text("Default · e2-standard-4 (4 vCPU, 16 GB)").tag("")
                    Text("e2-standard-2 · 2 vCPU, 8 GB").tag("e2-standard-2")
                    Text("e2-standard-8 · 8 vCPU, 32 GB").tag("e2-standard-8")
                    Text("e2-standard-16 · 16 vCPU, 64 GB").tag("e2-standard-16")
                    Text("n2-standard-4 · 4 vCPU, 16 GB").tag("n2-standard-4")
                    Text("n2-standard-8 · 8 vCPU, 32 GB").tag("n2-standard-8")
                } label: {
                    Label("Machine type", systemImage: "cpu")
                }
                .help("Compute Engine machine type for Google Cloud VMs Reflex makes. Reflex stops idle VMs after 15 minutes (10 minutes for lanes) with their boot disks kept.")
                LabeledContent {
                    Button(skill ? "Reinstall" : "Install") {
                        Boat.install()
                        skill = Boat.skillInstalled
                    }
                    .controlSize(.small)
                } label: {
                    Label(skill ? "Reflex skill installed" : "Reflex skill", systemImage: "graduationcap")
                }
                .help("Teaches claude, pi and codex to move themselves, say what their work needs, ask home, and build your template. In ~/.claude, ~/.codex and ~/.pi, with reflex in ~/.local/bin.")
            } else if p == .boat {
                Picker(selection: $s.boatType) {
                    Text("Default · 4 CPUs, 8 GB").tag("")
                    Text("Large · 8 CPUs, 16 GB, 2× rate").tag("large")
                    Text("Extra large · 16 CPUs, 32 GB").tag("xlarge")
                    Text("Small · 2 CPUs, 4 GB, ½ rate").tag("small")
                } label: {
                    Label("Machine size", systemImage: "cpu")
                }
                .help("For boat machines Reflex makes, and for one it resumes after boat stopped it: a sandbox your lanes keep busy answers slowly over its line (blank windows, slow commands); a bigger one keeps up.")
            } else if cliInstalled {
                Picker(selection: $s.instaboxSize) {
                    Text("Default · 4 vCPUs, 8 GB").tag("")
                    Text("2 vCPUs, 4 GB").tag("2x4")
                    Text("8 vCPUs, 16 GB").tag("8x16")
                    Text("16 vCPUs, 32 GB").tag("16x32")
                    Text("32 vCPUs, 64 GB").tag("32x64")
                } label: {
                    Label("Box size", systemImage: "cpu")
                }
                .help("For instabox boxes Reflex makes (your plan has to offer the size). Reflex pauses an instabox box after 15 minutes idle (10 minutes for lanes), keeping its programs in memory; answering a prompt, opening a terminal, or clicking Resume carries on where it left off.")
            }
        } header: {
            Text(p.title)
        }
        .task { await template.refresh() }
    }

    private static func day(_ iso: String) -> String {
        guard let d = ISO8601DateFormatter().date(from: iso) else { return iso }
        return d.formatted(date: .abbreviated, time: .shortened)
    }
}

private struct MachineRow: View {
    var machine: MachinesModel.Row
    var agents: Int

    private var state: (symbol: String, tone: Color, text: String) {
        switch machine.link {
        case .connected: return ("checkmark.circle.fill", Tone.done, agents == 1 ? "Connected · 1 agent" : "Connected · \(agents) agents")
        case .connecting: return ("arrow.triangle.2.circlepath", Tone.working, "Connecting…")
        case .off: return ("pause.circle", Color.secondary, "Disabled in herdr")
        case .down(let why): return ("exclamationmark.circle.fill", Tone.blocked, why)
        }
    }

    var body: some View {
        LabeledContent {
            MachineActions(name: machine.label, reconnect: machine.link == .off ? nil : {
                Machines.shared.reconnect(machine.key)
            }, reconnectDisabled: machine.link == .connecting, remove: {
                try await Machines.shared.remove(machine.id)
            })
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: state.symbol).foregroundStyle(state.tone)
                    .contentTransition(.symbolEffect(.replace))
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(machine.label)
                        if machine.key != machine.label { MachineChip(machine: machine.key) }
                    }
                    Text("ssh \(machine.target)" + (machine.session.isEmpty || machine.session == "default" ? "" : " · session \(machine.session)"))
                        .font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary).textSelection(.enabled)
                    Text(state.text).font(.system(size: 11.5)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .animation(Motion.enter, value: machine)
    }
}

/// The same confirmed, non-blocking removal for either machine backend.
/// Only saved external machines get these controls; this Mac is never a row.
private struct MachineActions: View {
    let name: String
    var reconnect: (() async -> Void)?
    var reconnectLabel = "Reconnect"
    var reconnectDisabled = false
    var remove: () async throws -> Void
    @State private var confirming = false
    @State private var removing = false
    @State private var failure: String?

    var body: some View {
        HStack(spacing: 8) {
            if let reconnect {
                Button(reconnectLabel) { Task { await reconnect() } }
                    .disabled(removing || reconnectDisabled)
            }
            Button(removing ? "Removing…" : "Remove…", role: .destructive) { confirming = true }
                .disabled(removing)
        }
        .confirmationDialog("Remove \(name)?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Remove Machine", role: .destructive) {
                removing = true
                Task { @MainActor in
                    defer { removing = false }
                    do { try await remove() }
                    catch { failure = error.localizedDescription }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This forgets the saved connection and disconnects it from Reflex. Agents and terminals keep running on that Mac. You can add it again later.")
        }
        .alert("Couldn't remove \(name)", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK", role: .cancel) { failure = nil }
        } message: {
            Text(failure ?? "")
        }
    }
}

// MARK: - Phone

private struct PhonePane: View {
    @AppStorage(DesktopStream.browserKey) private var openInBrowser = false
    @ObservedObject var s = Settings.shared
    @ObservedObject var tailnet = TailnetState.shared
    @ObservedObject var o = Onboarding.shared
    @ObservedObject var camExt = CameraExtensionManager.shared

    private var reach: String {
        guard s.remote else { return "Off: the phone link doesn't work; only this Mac can reach reflexd." }
        if let url = tailnet.httpsURL {
            return "Encrypted over Tailscale HTTPS (\(url)): agents, terminals, and live Mac desktop streaming work anywhere."
        }
        guard let t = tailnet.current else {
            return s.remoteLAN ? "reflexd listens on this Wi-Fi (unencrypted)." : "Needs Tailscale, or this Wi-Fi allowed below."
        }
        return t.userspace ? "Reachable from your tailnet only — Tailscale delivers it to this Mac's localhost."
                           : "reflexd listens on your network; your phone reaches it over Tailscale."
    }

    var body: some View {
        Form {
            Section { PaneHeader(pane: .phone) }
            Section {
                Toggle(isOn: Binding(get: { s.remote }, set: { on in
                    s.remote = on
                    Daemon.shared.restart()
                    if on {
                        if tailnet.current != nil { tailnet.enableHTTPS() }
                    } else {
                        tailnet.disableHTTPS()
                    }
                })) {
                    RowLabel("Allow the phone & web remote", reach)
                }
                LabeledContent {
                    if let t = tailnet.current {
                        Text(t.host ?? "").font(.system(size: 11.5, design: .monospaced)).foregroundStyle(.secondary).textSelection(.enabled)
                    } else {
                        Text(tailnet.checked ? "Not found" : "Looking…").foregroundStyle(.secondary)
                    }
                } label: {
                    RowLabel("Tailscale", tailnet.current.map { $0.userspace ? "Running headless (userspace networking)." : "Running." }
                             ?? "Install Tailscale on this Mac and your phone for a private link that works anywhere.")
                }
                if tailnet.current != nil {
                    LabeledContent {
                        HStack(spacing: 8) {
                            if let url = tailnet.httpsURL {
                                Button("Copy URL") {
                                    NSPasteboard.general.clearContents()
                                    NSPasteboard.general.setString(url, forType: .string)
                                }
                                Button("Turn Off") { tailnet.disableHTTPS() }
                            } else {
                                if tailnet.httpsError?.contains("Tailscale Admin") == true,
                                   let admin = URL(string: "https://login.tailscale.com/admin/dns") {
                                    Button("Tailscale DNS…") { NSWorkspace.shared.open(admin) }
                                }
                                Button(tailnet.configuringHTTPS ? "Enabling…" : "Enable HTTPS") { tailnet.enableHTTPS() }
                                    .disabled(tailnet.configuringHTTPS)
                            }
                        }
                    } label: {
                        RowLabel("Tailscale HTTPS",
                                 tailnet.httpsURL.map { "Serving at \($0). Leaves other Tailscale Serve ports untouched." }
                                 ?? tailnet.httpsError
                                 ?? "Recommended: wraps Reflex in TLS so phone and desktop browsers allow WebCodecs desktop streaming, clipboard, and keyboard lock.")
                    }
                }
                if tailnet.checked && tailnet.current == nil {
                    Toggle(isOn: Binding(get: { s.remoteLAN }, set: { s.remoteLAN = $0; if s.remote { Daemon.shared.restart() } })) {
                        RowLabel("Allow on this Wi-Fi", "Unencrypted: anyone on the network could read what passes — including the key that types into your agents. Only on networks you trust.")
                    }
                }
            }
            .onAppear { tailnet.refresh(); o.refresh(); o.askLatest() }
            Section("Stream Windows") {
                Toggle(isOn: $openInBrowser) {
                    RowLabel("Open in browser", "Open machine streams and Android mirrors in your default browser. When off, each stream opens in its own Reflex window.")
                }
                if !openInBrowser {
                    Text("Click the remote desktop to capture your mouse and keyboard. Press Control–Option–Z to release them. Capture requires Accessibility access on this Mac.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("Desktop Streaming & Audio") {
                CheckRow(ok: Onboarding.shared.voxlInstalled, title: "voxl installed",
                         detail: Onboarding.shared.voxlInstalled ? Onboarding.shared.voxlDetail : Onboarding.shared.installDetail(.voxl),
                         showAccessory: true, updateAvailable: o.voxlBehind) {
                    if o.voxlBehind {
                        Button(o.working == "voxl" ? "Updating…" : "Update voxl") { o.updateVoxl() }
                            .disabled(o.working != nil)
                    } else if o.voxlInstalled {
                        Button("Stream This Mac") { DesktopStream.open("this-mac") }
                    } else {
                        Button(Onboarding.shared.installLabel(.voxl)) { Onboarding.shared.install(.voxl) }
                            .disabled(Onboarding.shared.working != nil)
                    }
                }
                CheckRow(ok: Onboarding.shared.screenRecording, title: "Screen Recording",
                         detail: Onboarding.shared.screenRecording
                             ? "Allowed: this Mac can stream its screen."
                             : "Required to capture this Mac's screen for remote streaming.") {
                    Button("Allow…") { Onboarding.shared.openScreenRecordingSettings() }
                }
                MicrophoneSetupRow()
                CheckRow(ok: o.cameraExtensionReady, title: "Reflex Camera (Virtual Webcam)",
                         detail: o.cameraExtensionDetail,
                         showAccessory: true) {
                    if o.cameraExtensionReady {
                        Button("Extensions…") { o.openCameraExtensionSettings() }
                    } else if camExt.needsRelaunch {
                        Button("Relaunch") { camExt.relaunchApp() }
                    } else if camExt.pendingApproval {
                        Button("Approve…") { o.openCameraExtensionSettings() }
                    } else {
                        Button(camExt.activating ? "Enabling…" : "Enable") {
                            o.enableCameraExtension()
                        }
                        .disabled(camExt.activating)
                    }
                }
                CheckRow(ok: Onboarding.shared.micAllowed, title: "Microphone",
                         detail: Onboarding.shared.micAllowed
                             ? "Allowed: native desktop viewer can send your mic to another Mac."
                             : "Allows Reflex's native desktop viewer to stream your microphone into another Mac.") {
                    Button("Allow…") { Onboarding.shared.requestMicrophone() }
                }
                Toggle(isOn: $s.watchMacPermissions) {
                    RowLabel(
                        "Watch macOS permission dialogs",
                        "Opt-in owner-only, view-only notice in Feed linking to reflex://desktop/this-mac when macOS displays a system permission prompt while a desktop stream or remote viewer is active."
                    )
                }
            }
            .onAppear { Onboarding.shared.refresh() }
            StreamQualitySection()
            Section {
                LabeledContent {
                    HStack(spacing: 8) {
                        Button("Open Web App") { DesktopStream.openWebApp() }
                        Button("Pair a Phone…") { AppDelegate.current?.showPairing() }
                    }
                } label: {
                    RowLabel("Phone & Browser", "Shows a one-time QR code (expires in 10 min) that signs your phone into agents, terminals, and Mac desktop streams.")
                }
                if s.remote {
                    LabeledContent {
                        Button("Sign Out Phones") { Settings.rotateToken(); Daemon.shared.restart() }
                    } label: {
                        RowLabel("Sign out", "Every phone and browser session needs a new code.")
                    }
                }
            }
        }
    }
}

@MainActor
final class VoxlSettingsModel: ObservableObject {
    static let shared = VoxlSettingsModel()
    @Published var settings = Client.VoxlStreamSettings()
    @Published var effectiveArgs: [String] = []
    @Published var loaded = false
    @Published var statusNote: String?
    private var saveTask: Task<Void, Never>?

    func refresh() {
        Task {
            if let res = await Client.local.desktopSettings(), res.ok, let s = res.settings {
                self.settings = s
                self.effectiveArgs = res.args ?? []
                self.loaded = true
            }
        }
    }

    func applyPatch(_ patch: [String: Any], immediate: Bool = true) {
        saveTask?.cancel()
        saveTask = Task {
            if !immediate {
                try? await Task.sleep(nanoseconds: 250_000_000)
                if Task.isCancelled { return }
            }
            if let res = await Client.local.updateDesktopSettings(patch), res.ok, let s = res.settings {
                self.settings = s
                self.effectiveArgs = res.args ?? []
                self.loaded = true
                self.statusNote = res.restarted == true ? "Saved · active stream restarting with new encoder settings" : "Saved"
                let note = self.statusNote
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if !Task.isCancelled && self.statusNote == note {
                    self.statusNote = nil
                }
            }
        }
    }
}

private struct StreamQualitySection: View {
    @ObservedObject private var m = VoxlSettingsModel.shared
    @State private var showAdvanced = false

    private var profileBadge: String {
        let h264 = m.settings.preset == "ultrafast" ? "Baseline" : "High Profile"
        let minM = String(format: m.settings.minKbps % 1000 == 0 ? "%.0f" : "%.1f", Double(m.settings.minKbps) / 1000.0)
        let maxM = String(format: "%.0f", Double(m.settings.maxKbps) / 1000.0)
        let th = m.settings.encoderThreads == 0 ? "auto threads" : "\(m.settings.encoderThreads) threads"
        return "\(h264) (\(m.settings.preset)) · CRF \(m.settings.crf) (still \(m.settings.paintoverCrf)) · \(minM)–\(maxM) Mbps · \(m.settings.framerate) fps · \(th)"
    }

    var body: some View {
        Section {
            Picker(selection: Binding(
                get: { m.settings.profile },
                set: { newVal in
                    guard newVal != "custom" else { return }
                    m.settings.profile = newVal
                    m.applyPatch(["profile": newVal])
                }
            )) {
                Text("Sharp (Recommended)").tag("sharp")
                Text("Balanced").tag("balanced")
                Text("Low Bandwidth").tag("low-bandwidth")
                Text("Stock voxl").tag("stock")
                if m.settings.profile == "custom" {
                    Text("Custom").tag("custom")
                }
            } label: {
                RowLabel("Quality Preset", profileBadge)
            }

            Toggle(isOn: Binding(
                get: { m.settings.showStats },
                set: { v in m.settings.showStats = v; m.applyPatch(["showStats": v, "restart": false]) }
            )) {
                RowLabel("Show Live Stats HUD", "Displays live fps, Mbps, decode/server latency, codec profile, and queue on streams.")
            }

            Toggle(isOn: Binding(
                get: { m.settings.audioEnabled },
                set: { v in m.settings.audioEnabled = v; m.applyPatch(["audioEnabled": v]) }
            )) {
                RowLabel("System Audio", "Stream this Mac's audio to viewers (Opus \(m.settings.audioBitrate / 1000) kbps).")
            }

            if m.settings.audioEnabled {
                Picker(selection: Binding(
                    get: { m.settings.audioBuffer },
                    set: { v in m.settings.audioBuffer = v; m.applyPatch(["audioBuffer": v, "restart": false]) }
                )) {
                    Text("Adaptive (Recommended)").tag("adaptive")
                    Text("Low Latency (50 ms)").tag("low")
                    Text("Smooth (140 ms+)").tag("smooth")
                } label: {
                    RowLabel("Audio Buffer", "Absorbs video bursts and Tailscale jitter at bit-exact pitch with zero-click fades. Reload open stream tabs to apply.")
                }
            }

            Toggle(isOn: Binding(
                get: { m.settings.enableResize },
                set: { v in m.settings.enableResize = v; m.applyPatch(["enableResize": v]) }
            )) {
                RowLabel("Match Viewer Resolution", "Match the viewer’s shape and size. Mac streams prefer HiDPI up to 4K and override manual capture limits. Restart the stream to apply.")
            }

            Picker(selection: Binding(
                get: { m.settings.enableClipboard },
                set: { v in m.settings.enableClipboard = v; m.applyPatch(["enableClipboard": v]) }
            )) {
                Text("Two-way").tag("true")
                Text("To Mac only").tag("in")
                Text("From Mac only").tag("out")
                Text("Off").tag("false")
            } label: {
                RowLabel("Clipboard Sync", "Direction for copy/paste sync between the remote viewer and this Mac.")
            }

            DisclosureRow(isExpanded: $showAdvanced) {
                Picker("x264 Preset", selection: Binding(
                    get: { m.settings.preset },
                    set: { v in m.settings.preset = v; m.applyPatch(["preset": v]) }
                )) {
                    Text("ultrafast (Baseline · no deblock)").tag("ultrafast")
                    Text("superfast (High Profile · Recommended)").tag("superfast")
                    Text("veryfast (High Profile · sharper)").tag("veryfast")
                    Text("faster (High Profile)").tag("faster")
                    Text("fast (High Profile · heavy CPU)").tag("fast")
                }

                Stepper(value: Binding(
                    get: { m.settings.crf },
                    set: { v in m.settings.crf = v; m.applyPatch(["crf": v], immediate: false) }
                ), in: 10...35) {
                    RowLabel("Base Quality (CRF \(m.settings.crf))", "Lower = sharper during motion/video (18 recommended; stock 24).")
                }

                Stepper(value: Binding(
                    get: { m.settings.paintoverCrf },
                    set: { v in m.settings.paintoverCrf = v; m.applyPatch(["paintoverCrf": v], immediate: false) }
                ), in: 8...30) {
                    RowLabel("Still Paint-Over CRF (\(m.settings.paintoverCrf))", "Crisp refinement pass after screen stops moving (12 recommended; stock 16).")
                }

                Stepper(value: Binding(
                    get: { m.settings.paintoverBurst },
                    set: { v in m.settings.paintoverBurst = v; m.applyPatch(["paintoverBurst": v], immediate: false) }
                ), in: 0...8) {
                    RowLabel("Paint-Over Burst (\(m.settings.paintoverBurst) frames)", "Number of sharpening passes when still (0 disables).")
                }

                Stepper(value: Binding(
                    get: { m.settings.paintoverDelayMs },
                    set: { v in m.settings.paintoverDelayMs = v; m.applyPatch(["paintoverDelayMs": v], immediate: false) }
                ), in: 50...1000, step: 25) {
                    RowLabel("Paint-Over Delay (\(m.settings.paintoverDelayMs) ms)", "How long after motion stops before sharpening triggers.")
                }

                Picker("Framerate Cap", selection: Binding(
                    get: { m.settings.framerate },
                    set: { v in m.settings.framerate = v; m.applyPatch(["framerate": v]) }
                )) {
                    ForEach([15, 24, 30, 45, 60, 90, 120], id: \.self) { f in
                        Text("\(f) fps").tag(f)
                    }
                }

                Stepper(value: Binding(
                    get: { m.settings.minKbps },
                    set: { v in
                        m.settings.minKbps = v
                        if m.settings.maxKbps < v { m.settings.maxKbps = v }
                        m.applyPatch(["minKbps": v, "maxKbps": m.settings.maxKbps], immediate: false)
                    }
                ), in: 500...25000, step: 500) {
                    RowLabel("Min Bitrate Floor (\(String(format: "%.1f", Double(m.settings.minKbps) / 1000.0)) Mbps)", "Keep at 1.5–2.0 Mbps so voxl can back off under jitter without choking audio on the shared WebSocket.")
                }

                Stepper(value: Binding(
                    get: { m.settings.maxKbps },
                    set: { v in
                        m.settings.maxKbps = max(v, m.settings.minKbps)
                        m.applyPatch(["maxKbps": m.settings.maxKbps], immediate: false)
                    }
                ), in: 2000...100000, step: 2500) {
                    RowLabel("Max Bitrate Ceiling (\(String(format: "%.1f", Double(m.settings.maxKbps) / 1000.0)) Mbps)", "Upper VBV cap for fast scrolls and fullscreen video.")
                }

                Picker("Encoder Threads", selection: Binding(
                    get: { m.settings.encoderThreads },
                    set: { v in m.settings.encoderThreads = v; m.applyPatch(["encoderThreads": v]) }
                )) {
                    Text("Auto (cores / 4)").tag(0)
                    ForEach([1, 2, 3, 4, 6, 8], id: \.self) { t in
                        Text("\(t) thread\(t == 1 ? "" : "s")").tag(t)
                    }
                }

                Toggle(isOn: Binding(
                    get: { m.settings.adaptiveThreads },
                    set: { v in m.settings.adaptiveThreads = v; m.applyPatch(["adaptiveThreads": v]) }
                )) {
                    RowLabel("Adaptive Threads", "Encode on 1 thread while idle and fan out under heavy motion to save CPU.")
                }

                Stepper(value: Binding(
                    get: { m.settings.convertThreads },
                    set: { v in m.settings.convertThreads = v; m.applyPatch(["convertThreads": v], immediate: false) }
                ), in: 1...8) {
                    RowLabel("Convert Threads (\(m.settings.convertThreads))", "Worker threads for pixel format conversion.")
                }

                Picker("Max Capture Pixels", selection: Binding(
                    get: { m.settings.maxCapturePixels },
                    set: { v in m.settings.maxCapturePixels = v; m.applyPatch(["maxCapturePixels": v]) }
                )) {
                    Text("720p (0.9M px)").tag(921600)
                    Text("1080p (2.1M px)").tag(2073600)
                    Text("1440p (3.7M px)").tag(3686400)
                    Text("2560×1600 (4.1M px)").tag(4096000)
                    Text("4K (8.3M px)").tag(8294400)
                }

                Picker("Capture Scale", selection: Binding(
                    get: { m.settings.captureScale },
                    set: { v in m.settings.captureScale = v; m.applyPatch(["captureScale": v]) }
                )) {
                    Text("Auto (native within budget)").tag(0.0)
                    Text("1.0×").tag(1.0)
                    Text("1.25×").tag(1.25)
                    Text("1.5×").tag(1.5)
                    Text("1.75×").tag(1.75)
                    Text("2.0× (Full Retina)").tag(2.0)
                }

                if m.settings.enableResize {
                    Picker("Resize Scale", selection: Binding(
                        get: { m.settings.resizeScale },
                        set: { v in m.settings.resizeScale = v; m.applyPatch(["resizeScale": v]) }
                    )) {
                        Text("Auto (match capture scale)").tag(0.0)
                        Text("1.0×").tag(1.0)
                        Text("1.25×").tag(1.25)
                        Text("1.5×").tag(1.5)
                        Text("1.75×").tag(1.75)
                        Text("2.0×").tag(2.0)
                    }
                }

                Picker("Audio Bitrate", selection: Binding(
                    get: { m.settings.audioBitrate },
                    set: { v in m.settings.audioBitrate = v; m.applyPatch(["audioBitrate": v]) }
                )) {
                    ForEach([64000, 96000, 128000, 192000, 256000], id: \.self) { b in
                        Text("\(b / 1000) kbps").tag(b)
                    }
                }

                Stepper(value: Binding(
                    get: { m.settings.scrollPxPerNotch },
                    set: { v in m.settings.scrollPxPerNotch = v; m.applyPatch(["scrollPxPerNotch": v], immediate: false) }
                ), in: 40...480, step: 20) {
                    RowLabel("Scroll Speed (\(m.settings.scrollPxPerNotch) px/notch)", "Calibrates remote mouse wheel and trackpad scroll distance.")
                }

                Toggle(isOn: Binding(
                    get: { m.settings.showCursor },
                    set: { v in m.settings.showCursor = v; m.applyPatch(["showCursor": v]) }
                )) {
                    RowLabel("Host Cursor in Video", "Draw the Mac cursor inside the H.264 stream instead of locally on the client.")
                }

                Picker("Horizontal Stripes (Experimental)", selection: Binding(
                    get: { m.settings.stripes },
                    set: { v in m.settings.stripes = v; m.applyPatch(["stripes": v]) }
                )) {
                    Text("1 (Standard)").tag(1)
                    Text("2 stripes").tag(2)
                    Text("4 stripes").tag(4)
                }

                Stepper(value: Binding(
                    get: { m.settings.coalesceUs },
                    set: { v in m.settings.coalesceUs = v; m.applyPatch(["coalesceUs": v], immediate: false) }
                ), in: 0...16000, step: 500) {
                    RowLabel("Frame Coalesce (\(m.settings.coalesceUs) µs)", "Wait before encoding rapid dirty updates (0 = immediate).")
                }

                if !m.effectiveArgs.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(m.effectiveArgs.joined(separator: " "))
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                        HStack {
                            Button("Reset to Sharp") { m.applyPatch(["profile": "sharp"]) }
                            Button("Reset to Stock voxl") { m.applyPatch(["profile": "stock"]) }
                        }
                    }
                    .padding(.top, 4)
                }
            } label: {
                RowLabel("Advanced Encoder & Capture Settings", "Preset, CRF, paint-over, framerate, bitrate, threads, capture scale, and audio.")
            }

            if let note = m.statusNote {
                Text(note)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text("Stream Quality & Encoding")
        }
        .onAppear { m.refresh() }
    }
}

// MARK: - Setup (what onboarding checks, kept here for later)

/// Live checks shared by the Setup pane and the sidebar badge.
@MainActor
final class SetupState: ObservableObject {
    static let shared = SetupState()
    @Published var missing = 0
    private var timer: Timer?

    func start() {
        guard timer == nil else { return }
        update()
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.update() }
        }
    }

    func update() {
        let o = Onboarding.shared
        o.refresh()
        let terminals = Settings.shared.usesCore ? [o.coreInstalled, o.coreRunning] : [o.herdrInstalled, o.herdrRunning, o.integrations]
        let ok = terminals + [o.jevInstalled && !o.jevTooOld, o.trusted]
        missing = ok.filter { !$0 }.count
    }
}

private struct SetupPane: View {
    @ObservedObject var o = Onboarding.shared
    @ObservedObject var s = Settings.shared
    @ObservedObject var store = Store.shared
    @ObservedObject var updater = Updater.shared
    @ObservedObject var camExt = CameraExtensionManager.shared
    var openTour: () -> Void = { AppDelegate.current?.showOnboarding() }

    var body: some View {
        Form {
            Section { PaneHeader(pane: .setup) }
                .onAppear { o.refresh(); o.readHerdrServer(); o.askLatest() }
            if updater.pending != nil || !o.updates.isEmpty {
                Section("Updates") {
                    if let v = updater.pending {
                        LabeledContent {
                            Button("Update…") { Updater.check() }
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Image(systemName: "arrow.down.circle.fill")
                                    .foregroundStyle(Tone.done)
                                RowLabel("Reflex \(v) is available", "Opens Reflex's updater.")
                            }
                        }
                    }
                    ForEach(o.updates) { u in
                        let busy = o.isUpdating(u)
                        let failed = o.failure(for: u) != nil
                        LabeledContent {
                            HStack(spacing: 6) {
                                if failed && !u.restart {
                                    Button("Copy Command") { o.copy(u.tool.updateCommand) }
                                }
                                Button(busy ? (u.restart ? "Restarting…" : "Updating…") : (failed ? "Try Again" : u.action)) {
                                    o.perform(u)
                                }
                                .disabled(o.working != nil)
                                .help(u.restart ? "Restarts herdr to use \(u.version)" : u.tool.updateCommand)
                            }
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Image(systemName: failed ? "exclamationmark.triangle.fill" : "arrow.down.circle.fill")
                                    .foregroundStyle(failed ? Tone.blocked : Tone.done)
                                RowLabel(u.title, o.updateDetail(for: u))
                            }
                        }
                    }
                }
            }
            if s.usesCore {
                Section("herdr-core") {
                    coreInstalledRow
                    CheckRow(ok: o.coreRunning, title: "herdr-core running",
                             detail: o.coreRunning ? count(coreAgents.count) : "Run `hc server start` in a terminal.") {
                        Button("Start") { o.startCore() }.disabled(!o.coreInstalled)
                    }
                    CheckRow(ok: true, title: "Agent status", detail: o.statusDetail) {}
                    piShellsRow
                    FileAccessRow()
                }
                if !herdrAgents.isEmpty {
                    Section {
                        MoveFromHerdr(agents: herdrAgents, coreUp: o.coreRunning)
                    } header: {
                        Text("Move from herdr")
                    } footer: {
                        Text("Between turns, each agent ends in herdr and resumes the same conversation in herdr-core, in the same folder. If a step fails, nothing is lost: the conversation stays in Recent sessions.")
                            .font(.system(size: 11)).foregroundStyle(.secondary)
                    }
                }
            } else {
                Section("herdr") {
                    CheckRow(ok: o.herdrInstalled, title: "herdr installed", detail: o.herdrInstalled ? o.herdrDetail : o.installDetail(.herdr),
                             showAccessory: o.herdrBehind || o.herdrRestartDue || o.working == "herdr" || o.working == "herdr-restart" || o.failures["herdr"] != nil || o.failures["herdr-restart"] != nil,
                             updateAvailable: o.herdrBehind || o.herdrRestartDue) {
                        if !o.herdrInstalled {
                            installButtons(.herdr)
                        } else if o.herdrBehind {
                            HStack(spacing: 6) {
                                if o.failures["herdr"] != nil {
                                    Button("Copy Command") { o.copy(Onboarding.Tool.herdr.updateCommand) }
                                }
                                Button(o.working == "herdr" ? "Updating…" : (o.failures["herdr"] != nil ? "Try Again" : "Update")) { o.updateHerdr() }
                                    .disabled(o.working != nil)
                                    .help("herdr update")
                            }
                        } else {
                            Button(o.working == "herdr-restart" ? "Restarting…" : "Restart herdr…") { o.confirmHerdrRestart() }
                                .disabled(o.working != nil)
                        }
                    }
                    CheckRow(ok: o.herdrRunning, title: "herdr running",
                             detail: o.herdrRunning ? count(store.state.agents.count) : "Run `herdr` in a terminal.") {
                        Button("Copy Command") { o.copy("herdr") }
                    }
                    integrationsRow
                    piShellsRow
                }
                Section("herdr-core") {
                    coreInstalledRow
                }
            }
            Section("Decision Model") {
                CheckRow(ok: o.jevInstalled && !o.jevTooOld, title: "jev-fabric installed", detail: o.jevInstalled ? o.jevDetail : o.installDetail(.jev),
                         showAccessory: o.jevBehind || o.working == "jev-fabric" || o.failures["jev-fabric"] != nil,
                         updateAvailable: o.jevBehind) {
                    installButtons(.jev)
                }
                CheckRow(ok: pingOK, title: "\(Onboarding.providerName(s.jevProvider)) answering", detail: pingDetail, showAccessory: true) {
                    Button(o.ping == .testing ? "Testing…" : "Test") { o.test() }
                }
            }
            Section("Keys") {
                CheckRow(ok: o.trusted, title: MacControlAccess.pane, detail: o.controlAccess.detail, showAccessory: true) {
                    Button(o.controlAccess.action) { AccessGuide.shared.start() }
                }
            }
            Section("Sandboxes") {
                CheckRow(ok: o.gcloudInstalled, title: "Google Cloud (gcloud) installed",
                         detail: o.gcloudInstalled ? o.gcloudDetail : o.installDetail(.gcp),
                         showAccessory: !o.gcloudInstalled || o.working == "gcloud" || o.failures["gcloud"] != nil) {
                    if !o.gcloudInstalled {
                        installButtons(.gcp)
                    }
                }
                if o.boatInstalled || o.working == "boat" || o.failures["boat"] != nil {
                    CheckRow(ok: o.boatInstalled, title: "boat installed",
                             detail: o.boatDetail ?? o.installDetail(.boat),
                             showAccessory: o.boatBehind || o.working == "boat" || o.failures["boat"] != nil,
                             updateAvailable: o.boatBehind) {
                        HStack(spacing: 6) {
                            if o.failures["boat"] != nil {
                                Button("Copy Command") { o.copy(Onboarding.Tool.boat.updateCommand) }
                            }
                            Button(o.working == "boat" ? "Updating…" : (o.failures["boat"] != nil ? "Try Again" : "Update")) {
                                o.updateBoat()
                            }
                            .disabled(o.working != nil)
                            .help(Onboarding.Tool.boat.updateCommand)
                        }
                    }
                }
                CheckRow(ok: o.instaboxInstalled, title: "instabox installed",
                         detail: o.instaboxInstalled ? o.instaboxDetail : o.installDetail(.instabox),
                         showAccessory: o.instaboxBehind || o.working == "instabox" || o.failures["instabox"] != nil,
                         updateAvailable: o.instaboxBehind) {
                    if !o.instaboxInstalled {
                        installButtons(.instabox)
                    } else {
                        HStack(spacing: 6) {
                            if o.failures["instabox"] != nil {
                                Button("Copy Command") { o.copy(Onboarding.Tool.instabox.updateCommand) }
                            }
                            Button(o.working == "instabox" ? "Updating…" : (o.failures["instabox"] != nil ? "Try Again" : "Update")) {
                                o.updateInstabox()
                            }
                            .disabled(o.working != nil)
                            .help(Onboarding.Tool.instabox.updateCommand)
                        }
                    }
                }
            }
            Section("Desktop Streaming (voxl)") {
                CheckRow(ok: o.voxlInstalled, title: "voxl installed",
                         detail: o.voxlInstalled ? o.voxlDetail : o.installDetail(.voxl),
                         showAccessory: o.voxlInstalled, updateAvailable: o.voxlBehind) {
                    if o.voxlBehind {
                        Button(o.working == "voxl" ? "Updating…" : "Update voxl") { o.updateVoxl() }
                            .disabled(o.working != nil)
                    } else if o.voxlInstalled {
                        Button("Stream This Mac") { DesktopStream.open("this-mac") }
                    } else {
                        installButtons(.voxl)
                    }
                }
                CheckRow(ok: o.screenRecording, title: "Screen Recording",
                         detail: o.screenRecording
                             ? "Allowed: voxl can capture this Mac's display on demand."
                             : "Required by voxl to capture this Mac's screen. Add Reflex (or voxl) in Privacy & Security → Screen & System Audio Recording.") {
                    Button("Allow…") { o.openScreenRecordingSettings() }
                }
                MicrophoneSetupRow()
                CheckRow(ok: o.cameraExtensionReady, title: "Reflex Camera (Virtual Webcam)",
                         detail: o.cameraExtensionDetail,
                         showAccessory: true) {
                    if o.cameraExtensionReady {
                        Button("Extensions…") { o.openCameraExtensionSettings() }
                    } else if camExt.needsRelaunch {
                        Button("Relaunch") { camExt.relaunchApp() }
                    } else if camExt.pendingApproval {
                        Button("Approve…") { o.openCameraExtensionSettings() }
                    } else {
                        Button(camExt.activating ? "Enabling…" : "Enable") {
                            o.enableCameraExtension()
                        }
                        .disabled(camExt.activating)
                    }
                }
                CheckRow(ok: o.micAllowed, title: "Microphone",
                         detail: o.micAllowed
                             ? "Allowed: Reflex's native viewer can send your microphone to a streamed Mac."
                             : "Required to send microphone audio when streaming another Mac inside Reflex.") {
                    Button("Allow…") { o.requestMicrophone() }
                }
                CheckRow(ok: o.cameraAllowed, title: "Camera",
                         detail: o.cameraAllowed
                             ? "Allowed: Reflex can access the camera for remote video sessions."
                             : "Optional permission for camera access in Reflex remote sessions.") {
                    Button("Allow…") { o.requestCamera() }
                }
            }
            Section {
                LabeledContent {
                    Button(o.checkingUpdates ? "Checking…" : "Check Now") { o.checkTools() }
                        .disabled(o.checkingUpdates || o.working != nil)
                } label: {
                    RowLabel("CLI updates", "Checks herdr-core, herdr, jev-fabric, boat, and instabox for newer releases.")
                }
                LabeledContent {
                    Button("Show Welcome…", action: openTour)
                } label: {
                    RowLabel("Welcome tour", "The first-run walkthrough: try a request, the double tap, and the edge.")
                }
            }
        }
        .onAppear { SetupState.shared.update(); if o.ping == .idle { o.test() } }
    }

    private var coreAgents: [AgentInfo] { store.state.agents.filter { !HerdrMove.inHerdr($0) } }
    private var herdrAgents: [AgentInfo] { store.state.agents.filter(HerdrMove.inHerdr) }
    private func count(_ n: Int) -> String { n == 1 ? "1 agent" : "\(n) agents" }

    private var coreInstalledRow: some View {
        CheckRow(ok: o.coreInstalled, title: "herdr-core installed", detail: o.coreInstalled ? o.coreDetail : o.installDetail(.core),
                 showAccessory: o.coreBehind || o.working == "herdr-core" || o.failures["herdr-core"] != nil,
                 updateAvailable: o.coreBehind) {
            if !o.coreInstalled {
                installButtons(.core)
            } else {
                HStack(spacing: 6) {
                    if o.failures["herdr-core"] != nil {
                        Button("Copy Command") { o.copy(Onboarding.Tool.core.updateCommand) }
                    }
                    Button(o.working == "herdr-core" ? "Updating…" : (o.failures["herdr-core"] != nil ? "Try Again" : "Update")) { o.updateCore() }
                        .disabled(o.working != nil)
                        .help("hc update: your agents keep running")
                }
            }
        }
    }

    private var integrationsRow: some View {
        CheckRow(ok: o.integrations, title: "Agent integrations",
                 detail: o.integrations ? "Exact session ids and live agent status."
                     : "herdr can't see what \(o.unintegratedNames) is doing without it: no status, and its terminal window shows “no agent”.") {
            Button(o.working == "integrations" ? "Installing…" : "Install") {
                o.run("integrations", o.integrationCommand)
            }
            .disabled(o.working != nil)
        }
    }

    @ViewBuilder private var piShellsRow: some View {
        if o.installed.contains("pi") || o.installed.contains("pi-fabric") {
            CheckRow(ok: o.piShells, title: "pi background shells",
                     detail: "While pi-fabric shells still run after a turn, the session counts as working — no early “finished”, and the Mac stays awake. New pi and pi-fabric sessions pick it up.") {
                Button("Install") { o.installPiShells() }
            }
        }
    }

    /// Install, and once that has failed, the command to run by hand.
    @ViewBuilder private func installButtons(_ tool: Onboarding.Tool) -> some View {
        if o.failures[tool.rawValue] != nil { Button("Copy Command") { o.copy(tool.command) } }
        Button(o.installLabel(tool)) { o.install(tool) }
            .disabled(o.working != nil)
            .help(tool.command)
    }

    private var pingOK: Bool { if case .ok = o.ping { return true } else { return false } }

    private var pingDetail: String {
        switch o.ping {
        case .idle: return "Not tested yet."
        case .testing: return "Asking \(Onboarding.providerName(s.jevProvider))…"
        case .ok(let ms): return "Answered in \(ms) ms."
        case .failed(let e): return e
        }
    }
}

/// The agents still in herdr, each with what its move waits on, and the
/// button that moves them to herdr-core.
private struct MoveFromHerdr: View {
    var agents: [AgentInfo]
    var coreUp: Bool
    @ObservedObject private var move = HerdrMove.shared

    var body: some View {
        let ready = agents.filter { move.readiness($0) == .ready }.count
        let busy = agents.filter { move.readiness($0) == .busy }.count
        LabeledContent {
            if !move.moving.isEmpty {
                Button("Moving…") {}.disabled(true)
            } else if !move.queued.isEmpty {
                Button("Stop Waiting") { move.cancel() }
                    .help("The agents still working stay in herdr")
            } else {
                Button("Move All") { move.move(agents) }
                    .disabled(!coreUp || ready + busy == 0)
            }
        } label: {
            RowLabel(agents.count == 1 ? "1 agent still in herdr" : "\(agents.count) agents still in herdr", summary(ready: ready, busy: busy))
        }
        .onAppear { move.refresh() }
        ForEach(agents) { a in
            LabeledContent {
                if move.readiness(a) == .ready && !move.moving.contains(a.pane) {
                    Button("Move") { move.move([a]) }.disabled(!coreUp || !move.moving.isEmpty)
                }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    AgentGlyph(status: a.status, size: 10, machine: a.machine)
                    RowLabel(a.label, why(a))
                }
            }
        }
        if let p = move.problem {
            Label(p, systemImage: "exclamationmark.triangle.fill")
                .font(.system(size: 11.5)).foregroundStyle(Tone.blocked)
        }
    }

    private func summary(ready: Int, busy: Int) -> String {
        if !coreUp { return "herdr-core isn't running: start it above, then move them." }
        if !move.queued.isEmpty { return "Each one still working moves as soon as it finishes its turn." }
        switch (ready, busy) {
        case (0, 0): return "None of them can move yet: see why below."
        case (_, 0): return ready == agents.count ? "All between turns: they can move now." : "\(ready) can move now."
        case (0, _): return "\(busy) still working: Move All moves each one once it finishes."
        default: return "\(ready) can move now; \(busy) still working move once they finish."
        }
    }

    private func why(_ a: AgentInfo) -> String {
        if move.moving.contains(a.pane) { return "Moving to herdr-core…" }
        if move.queued.contains(a.pane) { return "Moves when this turn ends." }
        switch move.readiness(a) {
        case .ready: return "Between turns · \(a.place)"
        case .busy: return a.status == "blocked" ? "Waiting on you: it can move once answered." : "Working: it can move once it's done."
        case .noSession:
            return Onboarding.integrationFiles[a.kind] != nil
                ? "herdr has no session id for it: run `herdr integration install \(a.kind)`, and it can move after its next turn."
                : "herdr has no session id for this \(a.kind) session yet."
        case .kind: return "\(a.kind) can't be resumed by id: start a new session in herdr-core once it's done."
        case .machine: return "\(a.machine) has no herdr-core connected: add it under Machines first."
        case .notHere: return "Only this Mac's agents move to another machine."
        }
    }
}

private struct MicrophoneSetupRow: View {
    @ObservedObject private var o = Onboarding.shared

    var body: some View {
        CheckRow(ok: o.loopbackReady, title: "Reflex Microphone", detail: o.microphoneDetail, showAccessory: true) {
            HStack(spacing: 6) {
                if o.loopbackReady {
                    Button("Audio MIDI…") { o.openAudioMIDISetup() }
                    Button("Sound…") { o.openSoundSettings() }
                }
                if !o.microphoneReady {
                    if o.microphoneOnDisk {
                        Button("Reload Audio") { o.reloadCoreAudio() }
                    }
                    if !o.microphoneOnDisk || o.failures["reflex-mic"] != nil {
                        Button(o.microphoneOnDisk ? "Reinstall" : "Install") { o.installMicrophone() }
                    }
                    if !o.loopbackReady && o.failures["reflex-mic"] != nil {
                        Button("Use BlackHole") { o.installBlackHole() }
                    }
                }
            }
            .disabled(o.working != nil)
        }
    }
}

private struct CheckRow<Accessory: View>: View {
    var ok: Bool
    var title: String
    var detail: String?
    var showAccessory = false
    var updateAvailable = false
    @ViewBuilder var accessory: Accessory

    var body: some View {
        LabeledContent {
            if !ok || showAccessory { accessory }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: !ok ? "circle.dashed" : updateAvailable ? "arrow.down.circle.fill" : "checkmark.circle.fill")
                    .foregroundStyle(ok ? Tone.done : Tone.blocked)
                    .contentTransition(.symbolEffect(.replace))
                RowLabel(title, detail)
            }
        }
        .animation(Motion.enter, value: ok)
        .animation(Motion.enter, value: updateAvailable)
    }
}

// MARK: - About

private struct AboutPane: View {
    @ObservedObject var updater = Updater.shared
    var body: some View {
        Form {
            Section {
                VStack(spacing: 8) {
                    Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 84, height: 84)
                    Text("Reflex").font(.system(size: 22, weight: .bold))
                    Text("Version \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev") (\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "–") · \(Bundle.main.object(forInfoDictionaryKey: "ReflexCommit") as? String ?? "dev"))")
                        .font(.system(size: 12)).foregroundStyle(.secondary)
                    Text("One reflex to every coding agent in herdr-core. Routed by System 1 decision models, with pure core laws proven by gdp-wired.")
                        .font(.system(size: 12.5)).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity).padding(.vertical, 10)
            }
            if Updater.available {
                Section {
                    LabeledContent {
                        Button(updater.pending == nil ? "Check for Updates…" : "Update…") { Updater.check() }
                    } label: {
                        RowLabel(updater.pending.map { "Reflex \($0) is available" } ?? "Updates",
                                 updater.lastCheck.map { "Last checked \($0.formatted(.relative(presentation: .named)))." } ?? "Reflex checks once a day.")
                    }
                    Toggle(isOn: $updater.automaticallyInstalls) {
                        RowLabel("Install updates automatically", "Downloaded in the background and installed when Reflex next quits.")
                    }
                }
            }
            Section {
                LabeledContent("Daemon log") { Button("Open") { NSWorkspace.shared.open(Daemon.logURL) } }
                LabeledContent("Support folder") { Button("Show in Finder") { NSWorkspace.shared.open(Settings.supportDir) } }
            }
        }
    }
}

// MARK: - Phone remote helpers

enum Remote {
    /// IPv4 addresses of this Mac, Tailscale (100.64.0.0/10) first.
    static var addresses: [String] {
        var out: [String] = []
        var ifa: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifa) == 0 else { return [] }
        defer { freeifaddrs(ifa) }
        var p = ifa
        while let i = p {
            if let a = i.pointee.ifa_addr, a.pointee.sa_family == UInt8(AF_INET) {
                var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                getnameinfo(a, socklen_t(a.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST)
                let ip = String(cString: host)
                if !ip.hasPrefix("127.") { out.append(ip) }
            }
            p = i.pointee.ifa_next
        }
        return out.sorted { isTailscale($0) && !isTailscale($1) }
    }

    static func isTailscale(_ ip: String) -> Bool {
        let parts = ip.split(separator: ".").compactMap { Int($0) }
        return parts.count == 4 && parts[0] == 100 && (64...127).contains(parts[1])
    }


    static func qr(_ text: String) -> NSImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8)
        f.correctionLevel = "M"
        guard let img = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else { return nil }
        let rep = NSCIImageRep(ciImage: img)
        let ns = NSImage(size: rep.size)
        ns.addRepresentation(rep)
        return ns
    }
}
