import PhotosUI
import ReflexShared
import SwiftUI

// MARK: - Parent/Child Hierarchy Builder (mirrors web/app.js renderAgentsParts)

public struct AgentTreeNode: Identifiable, Equatable, Sendable {
    public let agent: AgentInfo
    public let depth: Int

    public var id: String { agent.pane }

    public init(agent: AgentInfo, depth: Int) {
        self.agent = agent
        self.depth = depth
    }
}

public enum AgentTreeBuilder {
    public static func build(from agents: [AgentInfo]) -> [AgentTreeNode] {
        let sorted = agents.sorted { lhs, rhs in
            let left = lhs.createdAtMs ?? 0, right = rhs.createdAtMs ?? 0
            return left != right ? left > right : lhs.pane < rhs.pane
        }
        let listed = Set(sorted.map(\.pane))
        func parentPane(of a: AgentInfo) -> String? {
            guard let p = a.parent, !p.isEmpty, p != a.pane, listed.contains(p) else { return nil }
            return p
        }

        var result: [AgentTreeNode] = []
        var placed = Set<String>()

        func place(_ a: AgentInfo, depth: Int) {
            guard !placed.contains(a.pane) else { return }
            placed.insert(a.pane)
            result.append(AgentTreeNode(agent: a, depth: min(depth, 3)))
            for child in sorted where parentPane(of: child) == a.pane {
                place(child, depth: depth + 1)
            }
        }

        for root in sorted where parentPane(of: root) == nil {
            place(root, depth: 0)
        }
        for remaining in sorted where !placed.contains(remaining.pane) {
            place(remaining, depth: 0)
        }
        return result
    }
}

// MARK: - AgentsScreen

public struct AgentsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    public var onSelectAgent: (AgentInfo) -> Void
    let hideSearch: Bool
    let hideComposer: Bool

    @Environment(\.colorScheme) private var scheme
    @State private var refreshing = false
    @State private var choosingPhoto = false
    @State private var pickedPhoto: PhotosPickerItem?
    @State private var editingSearch = false
    @State private var editingDraft = false
    let onNew: () -> Void

    public var body: some View {
        MobileSurface(snapshot: snapshot, onEditing: { editor in
            editingSearch = editor is UITextField
            editingDraft = editor is UITextView
        }, dispatch: handle)
            .photosPicker(isPresented: $choosingPhoto, selection: $pickedPhoto, matching: .images)
            .onChange(of: pickedPhoto) { _, item in
                guard let item else { return }
                pickedPhoto = nil
                Task { await store.askDraft.attach(item, store: store) }
            }
    }

    private var snapshot: [String: Any] {
        func item(_ i: ItemInfo) -> [String: Any] {
            ["id": String(i.id), "title": i.title, "detail": i.body, "pane": i.pane,
             "dismissible": true, "options": i.options.map { ["key": $0.key, "label": $0.label] }]
        }
        let agents: [[String: Any]] = store.state.railAgents.map { a in
            let profile = a.profile ?? ""
            return ["pane": a.pane, "parent": a.parent ?? "", "seq": a.seq, "status": a.status,
             "createdAtMs": a.createdAtMs ?? 0,
             "title": a.title.isEmpty ? a.name : a.title, "machine": a.machine,
             "profile": profile.isEmpty ? ProfileSpec.split(a.kind).profile : profile,
             "label": [a.name, a.folder].filter { !$0.isEmpty }.joined(separator: " · "),
             "harness": HarnessIdentity.baseKind(a.kind)]
        }
        let stopped = store.stopped.map {
            ["id": $0.id, "title": $0.title_, "detail": "\($0.kind) · \($0.folder) · \($0.line)"]
        }
        let receipts = store.state.receipts.prefix(4).map {
            ["id": String($0.id), "title": $0.label.bare, "detail": $0.detail]
        }
        var payload: [String: Any] = ["screen": "agents", "dark": scheme == .dark, "connected": store.connected,
                "hideSearch": hideSearch && !editingSearch,
                "loading": refreshing || store.connecting,
                "agents": agents,
                "prompts": store.livePrompts.map(item), "updates": store.passiveUpdates.map(item),
                "stopped": stopped, "receipts": receipts]
        if !hideComposer || editingDraft { payload["composer"] = store.askDraft.snapshot(store: store) }
        return payload
    }

    private func handle(_ action: [String: String]) {
        let id = action["id"]
        switch action["type"] {
        case "open", "close":
            guard let agent = store.state.railAgents.first(where: { $0.pane == action["pane"] }) else { return }
            if action["type"] == "close" {
                store.closeAgent(pane: agent.pane)
            } else {
                store.selectedAgentPane = agent.pane
                onSelectAgent(agent)
            }
        case "new": onNew()
        case "pair": store.showPairingSheet = true
        case "attach": choosingPhoto = true
        case "draft", "machine", "submit", "removeImage": store.askDraft.handle(action, store: store)
        case "answer":
            if let item = store.livePrompts.first(where: { String($0.id) == id }),
               let key = action["key"], item.options.contains(where: { $0.key == key }) {
                store.answer(item: item, key: key)
            }
        case "dismiss":
            if let item = store.state.inbox.first(where: { String($0.id) == id }) { store.dismiss(item: item.id) }
        case "clearUpdates": store.dismissAllUpdates()
        case "resume":
            if let session = store.stopped.first(where: { $0.id == id }) { store.resumeStopped(session) }
        case "refresh":
            guard !refreshing else { return }
            refreshing = true
            Task {
                await store.refreshAll()
                refreshing = false
            }
        default: break
        }
    }
}

#if DEBUG
// MARK: - 1-Tap Peek Question Card (Solid Meniscus Surface + HarnessLogoBadge)

public struct PeekQuestionCard: View {
    public let item: ItemInfo
    public let harnessKind: String
    public let undoMs: Int
    public let onOpen: (() -> Void)?
    public let onAnswer: (String) -> Void
    public let onDismiss: () -> Void
    @State private var chosenKey: String? = nil

    public init(
        item: ItemInfo,
        harnessKind: String = "",
        undoMs: Int = 2000,
        onOpen: (() -> Void)? = nil,
        onAnswer: @escaping (String) -> Void,
        onDismiss: @escaping () -> Void
    ) {
        self.item = item
        self.harnessKind = harnessKind.isEmpty ? item.agent : harnessKind
        self.undoMs = undoMs
        self.onOpen = onOpen
        self.onAnswer = onAnswer
        self.onDismiss = onDismiss
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                AgentBead(status: "blocked", size: 8.5)
                HarnessLogoBadge(kind: harnessKind, size: 24)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.title.isEmpty ? item.agent : item.title)
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                    Text(item.agent)
                        .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(Tone.blocked)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)

                if let onOpen {
                    Button("Open", action: onOpen)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Tone.working)
                        .padding(.horizontal, 9)
                        .frame(height: 26)
                        .background(Tone.working.opacity(0.14), in: Capsule())
                        .buttonStyle(Pressable())
                }

                if chosenKey != nil {
                    CountdownRing(duration: Double(undoMs) / 1000.0, tint: Tone.done)
                } else {
                    Button(action: onDismiss) {
                        Image(systemName: "xmark")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(.secondary)
                            .frame(width: 24, height: 24)
                    }
                    .buttonStyle(.plain)
                }
            }

            if !item.body.isEmpty {
                Text(item.body)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(4)
                    .padding(9)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            // 1-Tap Quick Answer Buttons with Meniscus KeyCap
            VStack(spacing: 6) {
                ForEach(item.options) { opt in
                    let isChosen = chosenKey == opt.key
                    Button {
                        chosenKey = opt.key
                        onAnswer(opt.key)
                    } label: {
                        HStack(spacing: 10) {
                            KeyCap(key: opt.key, tint: isChosen ? Tone.done : Tone.blocked)
                            Text(opt.label)
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(.primary)
                            Spacer()
                            Image(systemName: isChosen ? "checkmark.circle.fill" : "arrow.up.right")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(isChosen ? Tone.done : .secondary)
                        }
                        .padding(.horizontal, 12)
                        .frame(height: 40)
                        .background(
                            (isChosen ? Tone.done.opacity(0.18) : Color.primary.opacity(0.07)),
                            in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                        )
                    }
                    .buttonStyle(Pressable())
                }
            }
        }
        .padding(14)
        .meniscusContentCard(radius: 16)
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(Tone.blocked.opacity(0.45), lineWidth: 1.0)
        )
    }
}

// MARK: - + New / Resume Session Sheet (mirrors web/app.js renderNewSheet)

public struct NewOrResumeSessionSheet: View {
    @ObservedObject public var store: ReflexMobileStore
    public var onCompleted: (String?) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    @State private var tab: String = "spawn"
    @State private var selectedMachine: String = "."
    @State private var folderQuery: String = ""
    @State private var folders: [FolderInfo] = []
    @State private var loadingFolders: Bool = false
    @State private var selectedFolderPath: String = ""
    @State private var selectedHarness: String = "claude"
    @State private var initialPrompt: String = ""
    @State private var resumeQuery: String = ""
    @State private var busy: Bool = false

    private let defaultHarnesses = ["claude", "codex", "agy", "pi", "opencode", "amp"]

    public init(store: ReflexMobileStore, onCompleted: @escaping (String?) -> Void = { _ in }) {
        self.store = store
        self.onCompleted = onCompleted
    }

    private var knownMachines: [String] {
        var set = Set<String>()
        for a in store.state.railAgents where !a.machine.isEmpty { set.insert(a.machine) }
        for d in store.desktops where !d.local && !d.id.isEmpty { set.insert(d.id) }
        return set.sorted()
    }

    private var harnessChoices: [String] {
        var specs: [String] = []
        for p in store.profiles where !specs.contains(p.spec) {
            specs.append(p.spec)
        }
        for base in defaultHarnesses where !specs.contains(where: { HarnessIdentity.baseKind($0) == base }) {
            specs.append(base)
        }
        return specs
    }

    private var filteredStopped: [StoppedInfo] {
        let q = resumeQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return store.stopped }
        return store.stopped.filter {
            "\($0.title_) \($0.kind) \($0.profile ?? "") \($0.cwd) \($0.machine)".lowercased().contains(q)
        }
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Segmented(
                    selection: $tab,
                    options: [
                        ("New Session", "spawn"),
                        ("Resume Recent", "resume"),
                    ]
                )
                .padding(.top, 10)
                .padding(.bottom, 12)

                if tab == "spawn" {
                    spawnForm
                } else {
                    resumeList
                }
            }
            .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
            .navigationTitle("Start or Resume")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .task {
                if let firstChoice = harnessChoices.first {
                    selectedHarness = firstChoice
                }
                await loadFolders()
            }
            .onChange(of: selectedMachine) { _, _ in
                Task { await loadFolders() }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var spawnForm: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if !knownMachines.isEmpty {
                    VStack(alignment: .leading, spacing: 7) {
                        Text("Machine")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 7) {
                                machinePill(id: ".", label: "This Mac")
                                ForEach(knownMachines, id: \.self) { m in
                                    machinePill(id: m, label: "@\(m)")
                                }
                            }
                        }
                        .horizontalEdgeFade(width: 24)
                    }
                }

                VStack(alignment: .leading, spacing: 7) {
                    Text("Project folder")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.secondary)

                    HStack(spacing: 8) {
                        Image(systemName: "folder")
                            .font(.system(size: 13))
                            .foregroundStyle(.secondary)
                        TextField("Search folders…", text: $folderQuery)
                            .font(.system(size: 14))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .onChange(of: folderQuery) { _, _ in
                                Task { await loadFolders() }
                            }
                    }
                    .padding(.horizontal, 11)
                    .frame(height: 38)
                    .meniscusContentCard(radius: 11)

                    if loadingFolders && folders.isEmpty {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text("Loading folders…").font(.system(size: 12.5)).foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 8)
                    } else if folders.isEmpty {
                        Text("No folders found. Type a path or refresh your Mac index.")
                            .font(.system(size: 12.5))
                            .foregroundStyle(.secondary)
                            .padding(.vertical, 6)
                    } else {
                        VStack(spacing: 0) {
                            ForEach(Array(folders.prefix(8).enumerated()), id: \.element.id) { idx, folder in
                                let picked = selectedFolderPath == folder.path
                                Button {
                                    MeniscusHaptics.shared.keyTap()
                                    selectedFolderPath = folder.path
                                } label: {
                                    HStack(spacing: 10) {
                                        Image(systemName: picked ? "checkmark.circle.fill" : "folder.fill")
                                            .font(.system(size: 14))
                                            .foregroundStyle(picked ? Tone.working : .secondary)
                                        VStack(alignment: .leading, spacing: 1) {
                                            Text(folder.name)
                                                .font(.system(size: 13.5, weight: .semibold))
                                                .foregroundStyle(.primary)
                                            Text(folder.short)
                                                .font(.system(size: 11.5, design: .monospaced))
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                        Spacer()
                                    }
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 9)
                                    .background(picked ? Tone.working.opacity(0.10) : Color.clear)
                                }
                                .buttonStyle(.plain)

                                if idx < min(8, folders.count) - 1 {
                                    Divider().opacity(0.35).padding(.leading, 12)
                                }
                            }
                        }
                        .meniscusContentCard(radius: 13)
                    }
                }

                VStack(alignment: .leading, spacing: 7) {
                    Text("Agent")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 7) {
                            ForEach(harnessChoices, id: \.self) { spec in
                                let active = selectedHarness == spec
                                Button {
                                    MeniscusHaptics.shared.keyTap()
                                    selectedHarness = spec
                                } label: {
                                    HStack(spacing: 5.5) {
                                        HarnessLogoBadge(
                                            kind: spec,
                                            size: 15,
                                            showTile: false,
                                            monochromeTint: active ? MeniscusPalette.canvasBg(scheme) : nil
                                        )
                                        Text(spec)
                                            .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                                            .foregroundStyle(active ? MeniscusPalette.canvasBg(scheme) : .primary)
                                    }
                                    .padding(.horizontal, 11)
                                    .frame(height: 32)
                                    .background(
                                        active ? Color.primary : MeniscusPalette.cardBg(scheme),
                                        in: Capsule()
                                    )
                                    .overlay(
                                        Capsule().strokeBorder(
                                            active ? Color.clear : Color.primary.opacity(0.10),
                                            lineWidth: 0.7
                                        )
                                    )
                                }
                                .buttonStyle(Pressable())
                            }
                        }
                    }
                    .horizontalEdgeFade(width: 24)
                }

                VStack(alignment: .leading, spacing: 7) {
                    Text("Initial prompt (optional)")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                    TextField("What should this agent work on?", text: $initialPrompt, axis: .vertical)
                        .font(.system(size: 14.5))
                        .lineLimit(2...4)
                        .padding(11)
                        .meniscusContentCard(radius: 12)
                }

                Button {
                    startSession()
                } label: {
                    HStack(spacing: 8) {
                        if busy { ProgressView().tint(.white).controlSize(.small) }
                        Text(busy ? "Starting…" : "Start \(selectedHarness) session")
                            .font(.system(size: 15, weight: .semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 46)
                    .background(
                        selectedFolderPath.isEmpty ? Color.secondary.opacity(0.35) : Tone.keyPressedGlow,
                        in: RoundedRectangle(cornerRadius: 13, style: .continuous)
                    )
                }
                .buttonStyle(Pressable())
                .disabled(busy || selectedFolderPath.isEmpty)
            }
            .padding(16)
        }
    }

    private var resumeList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 13))
                        .foregroundStyle(.secondary)
                    TextField("Search recent sessions, harnesses, or folders…", text: $resumeQuery)
                        .font(.system(size: 14))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                .padding(.horizontal, 11)
                .frame(height: 38)
                .meniscusContentCard(radius: 11)

                if filteredStopped.isEmpty {
                    VStack(spacing: 6) {
                        Image(systemName: "clock.arrow.circlepath")
                            .font(.system(size: 26, weight: .light))
                            .foregroundStyle(.secondary)
                        Text("No recent sessions")
                            .font(.system(size: 14.5, weight: .semibold))
                        Text("Stopped or finished Claude, Agy, Pi, and Codex sessions appear here to resume in one tap.")
                            .font(.system(size: 12.5))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 18)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 36)
                    .meniscusContentCard(radius: 15)
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(filteredStopped.enumerated()), id: \.element.id) { idx, info in
                            Button {
                                store.resumeStopped(info)
                                dismiss()
                                onCompleted(info.pane)
                            } label: {
                                HStack(spacing: 11) {
                                    HarnessLogoBadge(kind: info.kind, size: 28)
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 5) {
                                            Text(info.title_)
                                                .font(.system(size: 14, weight: .semibold))
                                                .foregroundStyle(.primary)
                                                .lineLimit(1)
                                            if !info.machine.isEmpty {
                                                MachineBadgePill(machine: info.machine)
                                            }
                                        }
                                        Text("\(HarnessIdentity.baseKind(info.kind)) · \(info.folder) · \(info.line)")
                                            .font(.system(size: 12))
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    Image(systemName: "arrow.uturn.forward.circle.fill")
                                        .font(.system(size: 18))
                                        .foregroundStyle(Tone.working)
                                }
                                .padding(.horizontal, 13)
                                .padding(.vertical, 11)
                            }
                            .buttonStyle(.plain)

                            if idx < filteredStopped.count - 1 {
                                Divider().opacity(0.35).padding(.leading, 14)
                            }
                        }
                    }
                    .meniscusContentCard(radius: 15)
                }
            }
            .padding(16)
        }
    }

    private func machinePill(id: String, label: String) -> some View {
        let active = selectedMachine == id
        return Button {
            MeniscusHaptics.shared.keyTap()
            selectedMachine = id
        } label: {
            Text(label)
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(active ? MeniscusPalette.canvasBg(scheme) : .primary)
                .padding(.horizontal, 11)
                .frame(height: 30)
                .background(active ? Color.primary : MeniscusPalette.cardBg(scheme), in: Capsule())
                .overlay(
                    Capsule().strokeBorder(active ? Color.clear : Color.primary.opacity(0.10), lineWidth: 0.7)
                )
        }
        .buttonStyle(Pressable())
    }

    private func loadFolders() async {
        loadingFolders = true
        let list = await store.fetchFolders(query: folderQuery, machine: knownMachines.isEmpty ? nil : selectedMachine)
        folders = list
        if selectedFolderPath.isEmpty || !list.contains(where: { $0.path == selectedFolderPath }) {
            selectedFolderPath = list.first?.path ?? ""
        }
        loadingFolders = false
    }

    private func startSession() {
        guard !selectedFolderPath.isEmpty, !busy else { return }
        busy = true
        Task {
            let ok = await store.spawnSession(
                cwd: selectedFolderPath,
                harnessSpec: selectedHarness,
                prompt: initialPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            busy = false
            if ok {
                dismiss()
                onCompleted(store.selectedAgentPane)
            }
        }
    }
}
#endif
