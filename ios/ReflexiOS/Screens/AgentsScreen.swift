import PhotosUI
import ReflexShared
import SwiftUI

// Cohesive Native iOS Meniscus Agents Screen — 1:1 parity with macOS Meniscus & Reflex Web App:
// - Reflex header (`ReflexBrandMark`, "Reflex", live `• N working` pill, Pair QR & `+` actions)
// - Search bar (`Search agents, harnesses, folders, or Macs…`)
// - Horizontal filter chips with real `HarnessLogoBadge` PNGs (`All`, harnesses, machines, statuses)
// - Solid `Needs you` prompt cards with `HarnessLogoBadge`, Open, Dismiss & KeyCap options
// - Flat rounded-16pt surface list with hairline dividers, parent/child `↳` hierarchy (`agent.parent`),
//   animated `AgentBead`, `HarnessLogoBadge`, colored `ProfileBadgePill`, teal `MachineBadgePill`,
//   two-tap armed `×` close, and `>` chevron
// - `Updates` / `All clear` section, `Resumable Sessions`, `Recently`, `+ New / Resume` sheet,
//   and bottom `Ask your agents…` pill bar.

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
    public static func statusOrder(_ status: String) -> Int {
        switch status {
        case "blocked": return 0
        case "working": return 1
        case "done": return 2
        default: return 3
        }
    }

    public static func build(from agents: [AgentInfo]) -> [AgentTreeNode] {
        let sorted = agents.sorted { lhs, rhs in
            let lOrder = statusOrder(lhs.status)
            let rOrder = statusOrder(rhs.status)
            if lOrder != rOrder { return lOrder < rOrder }
            return lhs.seq > rhs.seq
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

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce

    @State private var searchQuery: String = ""
    @State private var filterHarness: String = "all"
    @State private var filterMachine: String = "all"
    @State private var filterStatus: String = "all"
    @State private var armedClosePane: String? = nil
    @State private var showNewResumeSheet: Bool = false
    @State private var inlineAskDraft: String = ""
    @State private var inlineSending: Bool = false
    @State private var inlineAskMachine: String = "."
    @State private var inlinePickedPhoto: PhotosPickerItem? = nil
    @State private var inlineAttachedImages: [(id: UUID, thumb: UIImage, dataURI: String)] = []

    public init(store: ReflexMobileStore, onSelectAgent: @escaping (AgentInfo) -> Void) {
        self.store = store
        self.onSelectAgent = onSelectAgent
    }

    private var allAgents: [AgentInfo] { store.state.railAgents }

    private var distinctHarnesses: [String] {
        Array(Set(allAgents.map { HarnessIdentity.baseKind($0.kind) }.filter { !$0.isEmpty })).sorted()
    }

    private var distinctMachines: [String] {
        Array(Set(allAgents.map(\.machine).filter { !$0.isEmpty })).sorted()
    }

    private var hasActiveFilter: Bool {
        !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || filterHarness != "all"
            || filterMachine != "all"
            || filterStatus != "all"
    }

    private var filteredAgents: [AgentInfo] {
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return allAgents.filter { agent in
            let hk = HarnessIdentity.baseKind(agent.kind)
            let m = agent.machine
            if filterHarness != "all" && hk != filterHarness { return false }
            if filterMachine == "local" && !m.isEmpty { return false }
            if filterMachine != "all" && filterMachine != "local" && m != filterMachine { return false }
            if filterStatus != "all" && agent.status != filterStatus { return false }
            if !q.isEmpty {
                let profile = HarnessIdentity.profileName(for: agent)
                let hay = "\(agent.title) \(agent.name) \(agent.kind) \(profile) \(agent.cwd) \(m) \(m.isEmpty ? "" : "@\(m)")".lowercased()
                if !hay.contains(q) { return false }
            }
            return true
        }
    }

    private var treeNodes: [AgentTreeNode] {
        AgentTreeBuilder.build(from: filteredAgents)
    }

    private var nowMs: Int {
        store.state.now > 0 ? store.state.now : Int(Date().timeIntervalSince1970 * 1000)
    }

    public var body: some View {
        ZStack(alignment: .bottom) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    // 1. Reflex Brand Header
                    reflexHeader

                    // 2. Search Bar
                    if !allAgents.isEmpty {
                        searchBar
                    }

                    // 3. Horizontal Filter Chips (with real HarnessLogoBadge PNGs)
                    if !allAgents.isEmpty {
                        filterChipsStrip
                    }

                    // 4. Live "Needs you" Prompt Cards (solid Meniscus surface)
                    if !store.livePrompts.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(spacing: 6) {
                                Text("Needs you")
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(Tone.blocked)
                                    .textCase(.uppercase)
                                Text("\(store.livePrompts.count)")
                                    .font(.system(size: 11, weight: .bold, design: .rounded))
                                    .foregroundStyle(.black)
                                    .padding(.horizontal, 6.5)
                                    .padding(.vertical, 1.5)
                                    .background(Tone.blocked, in: Capsule())
                            }

                            ForEach(store.livePrompts) { item in
                                let matchedAgent = allAgents.first { $0.pane == item.pane }
                                PeekQuestionCard(
                                    item: item,
                                    harnessKind: matchedAgent?.kind ?? item.agent,
                                    undoMs: store.state.undo,
                                    onOpen: matchedAgent.map { ag in
                                        {
                                            MeniscusHaptics.shared.keyTap()
                                            store.selectedAgentPane = ag.pane
                                            onSelectAgent(ag)
                                        }
                                    },
                                    onAnswer: { key in store.answer(item: item, key: key) },
                                    onDismiss: { store.dismiss(item: item.id) }
                                )
                                .transition(.surface(reduce: reduce))
                            }
                        }
                    }

                    // 5. Agents Section Header + "+ New / Resume"
                    HStack(alignment: .firstTextBaseline) {
                        HStack(spacing: 6) {
                            Text("Agents")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                            Text(hasActiveFilter ? "\(filteredAgents.count)/\(allAgents.count)" : "\(allAgents.count)")
                                .font(.system(size: 12.5, weight: .medium, design: .rounded))
                                .monospacedDigit()
                                .foregroundStyle(.secondary.opacity(0.75))
                        }
                        Spacer()
                        Button {
                            MeniscusHaptics.shared.keyTap()
                            showNewResumeSheet = true
                        } label: {
                            Text("+ New / Resume")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Tone.working)
                        }
                        .buttonStyle(Pressable())
                    }
                    .padding(.top, 2)

                    // 6. Flat Rounded-16pt Agents Tree Surface List
                    if treeNodes.isEmpty {
                        emptyAgentsCard
                    } else {
                        agentsTreeListCard
                    }

                    // 7. Updates OR All Clear Card
                    if !store.passiveUpdates.isEmpty {
                        updatesSection
                    } else if store.livePrompts.isEmpty && !allAgents.isEmpty {
                        allClearCard
                    }

                    // 8. Resumable / Stopped Sessions
                    if !store.stopped.isEmpty {
                        resumableSection
                    }

                    // 9. Recent Dispatches
                    if !store.state.receipts.isEmpty {
                        recentDispatchesSection
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 146)
            }
            .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
            .refreshable {
                await store.refreshAll()
            }

            // 10. Clean bottom fade scrim + Floating "Ask your agents…" Pill Bar
            VStack(spacing: 0) {
                LinearGradient(
                    colors: [
                        MeniscusPalette.canvasBg(scheme).opacity(0.0),
                        MeniscusPalette.canvasBg(scheme).opacity(0.88),
                        MeniscusPalette.canvasBg(scheme),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: 34)
                .allowsHitTesting(false)

                bottomAskBar
                    .padding(.horizontal, 14)
                    .padding(.top, 2)
                    .padding(.bottom, 68)
                    .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea(edges: .bottom))
            }
        }
        .sheet(isPresented: $showNewResumeSheet) {
            NewOrResumeSessionSheet(store: store) { startedPane in
                if let pane = startedPane,
                   let found = store.state.railAgents.first(where: { $0.pane == pane }) {
                    onSelectAgent(found)
                }
            }
        }
        .onChange(of: distinctHarnesses) { _, list in
            if filterHarness != "all" && !list.contains(filterHarness) {
                filterHarness = "all"
            }
        }
        .onChange(of: distinctMachines) { _, list in
            if filterMachine != "all" && filterMachine != "local" && !list.contains(filterMachine) {
                filterMachine = "all"
            }
        }
    }

    // MARK: - Reflex Header

    private var reflexHeader: some View {
        HStack(spacing: 10) {
            ReflexBrandMark(size: 28)

            VStack(alignment: .leading, spacing: 1) {
                Text("Reflex")
                    .font(.system(size: 20, weight: .bold, design: .rounded))
                    .foregroundStyle(.primary)
                if !store.serverName.isEmpty {
                    Text(store.isDemoMode ? "\(store.serverName) · Demo" : store.serverName)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            Spacer(minLength: 6)

            // Live `• N working` status pill (matches web top-right pill)
            HStack(spacing: 6) {
                AgentBead(
                    status: !store.connected ? "blocked" : (store.workingCount > 0 ? "working" : "done"),
                    size: 7.5
                )
                Text(
                    !store.connected
                        ? "Offline"
                        : (store.workingCount > 0 ? "\(store.workingCount) working" : "Ready")
                )
                .font(.system(size: 12, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(.primary.opacity(0.88))
            }
            .padding(.horizontal, 11)
            .frame(height: 32)
            .background(
                scheme == .dark ? Color.white.opacity(0.07) : Color.black.opacity(0.05),
                in: Capsule()
            )
            .overlay(
                Capsule()
                    .strokeBorder(
                        scheme == .dark ? Color.white.opacity(0.11) : Color.black.opacity(0.07),
                        lineWidth: 0.5
                    )
            )

            // Pair QR quick button
            Button {
                MeniscusHaptics.shared.keyTap()
                store.showPairingSheet = true
            } label: {
                Image(systemName: "qrcode.viewfinder")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.primary.opacity(0.84))
                    .frame(width: 32, height: 32)
                    .background(
                        scheme == .dark ? Color.white.opacity(0.07) : Color.black.opacity(0.05),
                        in: Circle()
                    )
                    .overlay(
                        Circle()
                            .strokeBorder(
                                scheme == .dark ? Color.white.opacity(0.11) : Color.black.opacity(0.07),
                                lineWidth: 0.5
                            )
                    )
            }
            .buttonStyle(Pressable())
            .accessibilityLabel("Pair Mac")

            // "+" New / Resume session button
            Button {
                MeniscusHaptics.shared.keyTap()
                showNewResumeSheet = true
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(.primary.opacity(0.9))
                    .frame(width: 32, height: 32)
                    .background(
                        scheme == .dark ? Color.white.opacity(0.09) : Color.black.opacity(0.06),
                        in: Circle()
                    )
                    .overlay(
                        Circle()
                            .strokeBorder(
                                scheme == .dark ? Color.white.opacity(0.13) : Color.black.opacity(0.08),
                                lineWidth: 0.5
                            )
                    )
            }
            .buttonStyle(Pressable())
            .accessibilityLabel("New or resume session")
        }
    }

    // MARK: - Search Bar

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(.secondary)

            TextField("Search agents, harnesses, folders, or Macs…", text: $searchQuery)
                .font(.system(size: 14.5))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()

            if !searchQuery.isEmpty {
                Button {
                    searchQuery = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 14))
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 40)
        .background(
            MeniscusPalette.cardBg(scheme),
            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color.primary.opacity(scheme == .dark ? 0.10 : 0.08), lineWidth: 0.75)
        )
    }

    // MARK: - Horizontal Filter Chips (with real HarnessLogoBadge PNGs)

    private var filterChipsStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 7) {
                // "All" resets harness + status + machine filters cleanly
                filterChip(
                    label: "All",
                    active: filterHarness == "all" && filterStatus == "all" && filterMachine == "all"
                ) {
                    withAnimation(Motion.pick(Motion.micro, reduce: reduce)) {
                        filterHarness = "all"
                        filterStatus = "all"
                        filterMachine = "all"
                    }
                }

                // Harness chips with real PNG marks (`[agy] agy`, `[claude] claude`, `[codex] codex`, `[pi] pi`)
                ForEach(distinctHarnesses, id: \.self) { harness in
                    let active = filterHarness == harness
                    filterChip(
                        label: harness,
                        active: active,
                        harnessKind: harness
                    ) {
                        withAnimation(Motion.pick(Motion.micro, reduce: reduce)) {
                            filterHarness = active ? "all" : harness
                        }
                    }
                }

                // Machine chips when remote Macs exist
                if !distinctMachines.isEmpty {
                    filterChip(
                        label: "This Mac",
                        active: filterMachine == "local",
                        dotColor: nil
                    ) {
                        withAnimation(Motion.pick(Motion.micro, reduce: reduce)) {
                            filterMachine = filterMachine == "local" ? "all" : "local"
                        }
                    }

                    ForEach(distinctMachines, id: \.self) { machine in
                        let active = filterMachine == machine
                        filterChip(
                            label: machine,
                            active: active,
                            dotColor: Tone.remote
                        ) {
                            withAnimation(Motion.pick(Motion.micro, reduce: reduce)) {
                                filterMachine = active ? "all" : machine
                            }
                        }
                    }
                }

                // Status chips (`Working`, `Needs you`, `Done`)
                ForEach([("working", "Working", Tone.working), ("blocked", "Needs you", Tone.blocked), ("done", "Done", Tone.done)], id: \.0) { code, word, color in
                    let active = filterStatus == code
                    filterChip(
                        label: word,
                        active: active,
                        dotColor: color
                    ) {
                        withAnimation(Motion.pick(Motion.micro, reduce: reduce)) {
                            filterStatus = active ? "all" : code
                        }
                    }
                }
            }
            .padding(.vertical, 1)
        }
        .horizontalEdgeFade(width: 24)
    }

    private func filterChip(
        label: String,
        active: Bool,
        harnessKind: String? = nil,
        dotColor: Color? = nil,
        action: @escaping () -> Void
    ) -> some View {
        let fg: Color = active ? MeniscusPalette.canvasBg(scheme) : Color.primary.opacity(0.86)
        let bg: Color = active ? Color.primary : MeniscusPalette.cardBg(scheme)
        return Button {
            MeniscusHaptics.shared.keyTap()
            action()
        } label: {
            HStack(spacing: 5.5) {
                if let harnessKind {
                    HarnessLogoBadge(
                        kind: harnessKind,
                        size: 15,
                        showTile: false,
                        monochromeTint: active ? MeniscusPalette.canvasBg(scheme) : nil
                    )
                } else if let dotColor {
                    Circle()
                        .fill(active ? MeniscusPalette.canvasBg(scheme) : dotColor)
                        .frame(width: 6.5, height: 6.5)
                }

                Text(label)
                    .font(.system(size: 13, weight: active ? .semibold : .medium))
                    .foregroundStyle(fg)
            }
            .padding(.horizontal, 12)
            .frame(height: 32)
            .background(bg, in: Capsule())
            .overlay(
                Capsule()
                    .strokeBorder(
                        active ? Color.clear : Color.primary.opacity(scheme == .dark ? 0.11 : 0.08),
                        lineWidth: 0.75
                    )
            )
        }
        .buttonStyle(Pressable())
    }

    // MARK: - Unified Flat Rounded-16pt Agents Tree List

    private var agentsTreeListCard: some View {
        VStack(spacing: 0) {
            ForEach(Array(treeNodes.enumerated()), id: \.element.id) { index, node in
                AgentTreeRow(
                    node: node,
                    isSelected: store.selectedAgentPane == node.agent.pane,
                    isCloseArmed: armedClosePane == node.agent.pane,
                    onSelect: {
                        armedClosePane = nil
                        MeniscusHaptics.shared.keyTap()
                        store.selectedAgentPane = node.agent.pane
                        onSelectAgent(node.agent)
                    },
                    onTapClose: {
                        if armedClosePane == node.agent.pane {
                            armedClosePane = nil
                            store.closeAgent(pane: node.agent.pane)
                        } else {
                            MeniscusHaptics.shared.keyTap()
                            withAnimation(Motion.micro) {
                                armedClosePane = node.agent.pane
                            }
                        }
                    }
                )

                if index < treeNodes.count - 1 {
                    Divider()
                        .opacity(scheme == .dark ? 0.35 : 0.55)
                        .padding(.leading, 14 + CGFloat(node.depth) * 14)
                }
            }
        }
        .background(
            MeniscusPalette.cardBg(scheme),
            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(Color.primary.opacity(scheme == .dark ? 0.10 : 0.07), lineWidth: 0.75)
        )
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private var emptyAgentsCard: some View {
        VStack(spacing: 8) {
            Image(systemName: hasActiveFilter ? "line.3.horizontal.decrease.circle" : "terminal")
                .font(.system(size: 24, weight: .light))
                .foregroundStyle(.secondary)
            Text(hasActiveFilter ? "No matching agents" : "No active agents")
                .font(.system(size: 14.5, weight: .semibold))
                .foregroundStyle(.primary)
            Text(hasActiveFilter ? "Try clearing your search or filter chips." : "Tap + New / Resume to launch Claude, Codex, Agy, or Pi on your Mac.")
                .font(.system(size: 12.5))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
            if hasActiveFilter {
                Button("Reset Filters") {
                    searchQuery = ""
                    filterHarness = "all"
                    filterMachine = "all"
                    filterStatus = "all"
                }
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Tone.working)
                .padding(.top, 2)
            }
        }
        .padding(.vertical, 26)
        .frame(maxWidth: .infinity)
        .meniscusContentCard(radius: 16)
    }

    // MARK: - Updates & All Clear

    private var updatesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                HStack(spacing: 6) {
                    Text("Updates")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("\(store.passiveUpdates.count)")
                        .font(.system(size: 11.5, weight: .semibold, design: .rounded))
                        .foregroundStyle(.secondary.opacity(0.75))
                }
                Spacer()
                Button("Clear") {
                    store.dismissAllUpdates()
                }
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(Tone.working)
            }

            VStack(spacing: 0) {
                ForEach(Array(store.passiveUpdates.enumerated()), id: \.element.id) { idx, item in
                    let ag = allAgents.first { $0.pane == item.pane }
                    HStack(spacing: 10) {
                        AgentBead(status: item.kind == "ready" || item.kind == "reply" ? "done" : "idle", size: 7.5)
                        HarnessLogoBadge(kind: ag?.kind ?? item.agent, size: 24)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.agent)
                                .font(.system(size: 13, weight: .semibold))
                                .lineLimit(1)
                            Text(item.title)
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                        Spacer(minLength: 6)
                        Text(compactAgo(item.at, nowMs: nowMs))
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(.secondary.opacity(0.75))
                        Button {
                            store.dismiss(item: item.id)
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.horizontal, 13)
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if let ag {
                            store.selectedAgentPane = ag.pane
                            onSelectAgent(ag)
                        }
                    }

                    if idx < store.passiveUpdates.count - 1 {
                        Divider().opacity(0.35).padding(.leading, 14)
                    }
                }
            }
            .meniscusContentCard(radius: 16)
        }
    }

    private var allClearCard: some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.circle")
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(Tone.done)
            VStack(alignment: .leading, spacing: 1) {
                Text("All clear")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(.primary)
                Text("Nothing needs you right now.")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .meniscusContentCard(radius: 16)
    }

    // MARK: - Resumable & Recent Dispatches

    private var resumableSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Resumable Sessions")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.secondary)

            VStack(spacing: 0) {
                ForEach(Array(store.stopped.enumerated()), id: \.element.id) { idx, info in
                    HStack(spacing: 11) {
                        HarnessLogoBadge(kind: info.kind, size: 26)
                            .opacity(0.85)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 5) {
                                Text(info.title_)
                                    .font(.system(size: 14, weight: .semibold))
                                    .lineLimit(1)
                                if let prof = info.profile, !prof.isEmpty {
                                    ProfileBadgePill(kind: info.kind, profile: prof)
                                }
                                if !info.machine.isEmpty {
                                    MachineBadgePill(machine: info.machine)
                                }
                            }
                            Text("\(HarnessIdentity.baseKind(info.kind)) · \(info.folder) · \(info.line)")
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 6)
                        Button("Resume") {
                            store.resumeStopped(info)
                        }
                        .font(.system(size: 12.5, weight: .semibold))
                        .padding(.horizontal, 12)
                        .frame(height: 30)
                        .background(Tone.working.opacity(0.16), in: Capsule())
                        .foregroundStyle(Tone.working)
                        .buttonStyle(Pressable())
                    }
                    .padding(.horizontal, 13)
                    .padding(.vertical, 11)

                    if idx < store.stopped.count - 1 {
                        Divider().opacity(0.35).padding(.leading, 14)
                    }
                }
            }
            .meniscusContentCard(radius: 16)
        }
    }

    private var recentDispatchesSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Recently")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(.secondary)

            VStack(spacing: 0) {
                ForEach(Array(store.state.receipts.prefix(4).enumerated()), id: \.element.id) { idx, r in
                    HStack(spacing: 8) {
                        Image(systemName: r.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(r.ok ? Tone.done : Tone.blocked)
                        Text(r.label.bare)
                            .font(.system(size: 12.5, weight: .medium))
                            .lineLimit(1)
                        Spacer()
                        Text(r.detail)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)

                    if idx < min(4, store.state.receipts.count) - 1 {
                        Divider().opacity(0.3).padding(.leading, 12)
                    }
                }
            }
            .meniscusContentCard(radius: 14)
        }
    }

    // MARK: - Bottom "Ask your agents…" Pill Bar (with Image Attachment + @ Machine Selector)

    private var bottomAskBar: some View {
        let trimmed = inlineAskDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let canSend = !trimmed.isEmpty
        return VStack(alignment: .leading, spacing: 6) {
            if !inlineAttachedImages.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(inlineAttachedImages, id: \.id) { item in
                            ZStack(alignment: .topTrailing) {
                                Image(uiImage: item.thumb)
                                    .resizable()
                                    .aspectRatio(contentMode: .fill)
                                    .frame(width: 42, height: 42)
                                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                Button {
                                    inlineAttachedImages.removeAll { $0.id == item.id }
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .font(.system(size: 13))
                                        .foregroundStyle(.white, .black.opacity(0.75))
                                }
                                .offset(x: 4, y: -4)
                            }
                            .padding(.top, 4)
                        }
                    }
                    .padding(.horizontal, 4)
                }
                .horizontalEdgeFade(width: 18)
            }

            HStack(spacing: 6) {
                // Jev Router Sheet button
                Button {
                    MeniscusHaptics.shared.keyTap()
                    store.showAskSheet = true
                } label: {
                    Image(systemName: "sparkles")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Tone.route)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(Pressable())
                .accessibilityLabel("Open Jev Router")

                // Image attachment picker
                PhotosPicker(selection: $inlinePickedPhoto, matching: .images, photoLibrary: .shared()) {
                    Image(systemName: inlineAttachedImages.isEmpty ? "photo" : "photo.fill")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(inlineAttachedImages.isEmpty ? Color.secondary : Tone.working)
                        .frame(width: 26, height: 28)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Attach image for routing")

                // "@" Machine selector menu
                if !distinctMachines.isEmpty {
                    Menu {
                        Button {
                            inlineAskMachine = "."
                        } label: {
                            Label("This Mac", systemImage: inlineAskMachine == "." ? "checkmark" : "desktopcomputer")
                        }
                        ForEach(distinctMachines, id: \.self) { m in
                            Button {
                                inlineAskMachine = m
                            } label: {
                                Label("@\(m)", systemImage: inlineAskMachine == m ? "checkmark" : "network")
                            }
                        }
                    } label: {
                        Text(inlineAskMachine == "." ? "@" : "@\(inlineAskMachine)")
                            .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                            .foregroundStyle(inlineAskMachine == "." ? Color.secondary : Tone.remote)
                            .padding(.horizontal, 7)
                            .frame(height: 26)
                            .background(
                                (inlineAskMachine == "." ? Color.primary.opacity(0.06) : Tone.remote.opacity(0.15)),
                                in: Capsule()
                            )
                    }
                    .accessibilityLabel("Select target machine")
                }

                TextField("Ask your agents…", text: $inlineAskDraft)
                    .font(.system(size: 14.5))
                    .submitLabel(.send)
                    .onSubmit {
                        submitInlineAsk()
                    }

                Button {
                    if !canSend {
                        MeniscusHaptics.shared.keyTap()
                        store.showAskSheet = true
                    } else {
                        submitInlineAsk()
                    }
                } label: {
                    Image(systemName: inlineSending ? "ellipsis" : "arrow.up")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(!canSend ? Color.secondary : MeniscusPalette.commitPrimaryInk(scheme))
                        .frame(width: 30, height: 30)
                        .background(
                            !canSend
                                ? Color.primary.opacity(0.10)
                                : MeniscusPalette.commitPrimaryBg(scheme),
                            in: Circle()
                        )
                }
                .buttonStyle(Pressable())
                .disabled(inlineSending)
                .accessibilityLabel("Send prompt")
            }
            .padding(.leading, 8)
            .padding(.trailing, 7)
            .frame(height: 44)
            .meniscusGlassCapsule()
        }
        .onChange(of: inlinePickedPhoto) { _, item in
            guard let item else { return }
            Task {
                defer { inlinePickedPhoto = nil }
                if let data = try? await item.loadTransferable(type: Data.self),
                   let ui = UIImage(data: data),
                   let jpeg = ui.jpegData(compressionQuality: 0.72) {
                    let uri = "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
                    if inlineAttachedImages.count < 4 {
                        inlineAttachedImages.append((UUID(), ui, uri))
                    }
                }
            }
        }
    }

    private func submitInlineAsk() {
        let text = inlineAskDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !inlineSending else { return }
        let imgs = inlineAttachedImages.map(\.dataURI)
        let machine = inlineAskMachine
        inlineSending = true
        inlineAskDraft = ""
        inlineAttachedImages = []
        Task {
            _ = await store.sendAskPrompt(text, machine: machine == "." ? nil : machine, images: imgs)
            inlineSending = false
        }
    }
}

// MARK: - Flat Tree Agent Row (Cohesive with macOS & Web)

private struct AgentTreeRow: View {
    let node: AgentTreeNode
    let isSelected: Bool
    let isCloseArmed: Bool
    let onSelect: () -> Void
    let onTapClose: () -> Void

    @Environment(\.colorScheme) private var scheme

    private var agent: AgentInfo { node.agent }
    private var baseKind: String { HarnessIdentity.baseKind(agent.kind) }
    private var profile: String { HarnessIdentity.profileName(for: agent) }
    private var titleText: String {
        if !agent.title.isEmpty { return agent.title }
        return "\(baseKind.isEmpty ? agent.name : baseKind) · \(agent.folder)"
    }
    private var subtitleText: String {
        let statusWord = HarnessIdentity.statusWord(agent.status)
        let parts = [baseKind.isEmpty ? agent.kind : baseKind, agent.folder, statusWord].filter { !$0.isEmpty }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 10) {
            // Parent/child tree indentation + crisp `↳` connector
            if node.depth > 0 {
                HStack(spacing: 0) {
                    if node.depth > 1 {
                        Spacer()
                            .frame(width: CGFloat(node.depth - 1) * 14)
                    }
                    Text("↳")
                        .font(.system(size: 13, weight: .medium, design: .rounded))
                        .foregroundStyle(.secondary.opacity(0.65))
                        .frame(width: 14, alignment: .center)
                }
            }

            // Animated status bead
            AgentBead(status: agent.status, size: 8.5)
                .frame(width: 14, height: 14)

            // Real harness PNG badge in rounded-8pt tile
            HarnessLogoBadge(kind: agent.kind, size: 28)

            // Title + profile pill + machine pill (scrollable with edge fade for long titles) / Subtitle
            VStack(alignment: .leading, spacing: 2.5) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        Text(titleText)
                            .font(.system(size: 14.5, weight: .semibold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)

                        if !profile.isEmpty {
                            ProfileBadgePill(kind: agent.kind, profile: profile)
                        }

                        if agent.remote {
                            MachineBadgePill(machine: agent.machine)
                        }
                    }
                }
                .horizontalEdgeFade(width: 24)

                Text(subtitleText)
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            // Two-tap armed close button (`×` -> red `Close`)
            Button(action: onTapClose) {
                if isCloseArmed {
                    Text("Close")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8)
                        .frame(height: 24)
                        .background(Color.red.opacity(0.88), in: Capsule())
                } else {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(.secondary.opacity(0.75))
                        .frame(width: 24, height: 24)
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isCloseArmed ? "Confirm close session" : "Close session")

            // Trailing chevron
            Image(systemName: "chevron.right")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.secondary.opacity(0.55))
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 11)
        .background(isSelected ? Tone.working.opacity(scheme == .dark ? 0.12 : 0.08) : Color.clear)
        .contentShape(Rectangle())
        .onTapGesture(perform: onSelect)
    }
}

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

private func compactAgo(_ atMs: Int, nowMs: Int) -> String {
    let sec = max(0, (nowMs - atMs) / 1000)
    if sec < 60 { return "\(max(1, sec))s" }
    if sec < 3600 { return "\(sec / 60)m" }
    if sec < 86400 { return "\(sec / 3600)h" }
    return "\(sec / 86400)d"
}
