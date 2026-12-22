import ReflexShared
import SwiftUI

// Agents Screen + 1-Tap Peek Question Cards (with KeyCap numbered options & CountdownRing).

public struct AgentsScreen: View {
    @ObservedObject public var store: ReflexMobileStore
    public var onSelectAgent: (AgentInfo) -> Void
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduce
    @State private var filter: String = "all"

    public init(store: ReflexMobileStore, onSelectAgent: @escaping (AgentInfo) -> Void) {
        self.store = store
        self.onSelectAgent = onSelectAgent
    }

    private var filteredAgents: [AgentInfo] {
        let all = store.state.railAgents
        switch filter {
        case "blocked": return all.filter { $0.status == "blocked" }
        case "working": return all.filter { $0.status == "working" }
        default: return all
        }
    }

    private var groupedByMachine: [(machine: String, agents: [AgentInfo])] {
        let dict = Dictionary(grouping: filteredAgents) { $0.machine.isEmpty ? store.serverName : $0.machine }
        return dict.keys.sorted().map { ($0, dict[$0] ?? []) }
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // Header with connection badge + Quick Ask trigger
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Agents")
                            .font(.system(size: 26, weight: .bold, design: .rounded))
                        HStack(spacing: 6) {
                            AgentBead(status: store.connected ? "done" : "blocked", size: 7)
                            Text(store.isDemoMode ? "\(store.serverName) · Demo Mode" : "\(store.serverName) · Connected")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Button {
                        MeniscusHaptics.shared.keyTap()
                        store.showAskSheet = true
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "sparkles")
                                .foregroundStyle(Tone.route)
                            Text("Ask")
                                .font(.system(size: 13.5, weight: .semibold))
                        }
                        .padding(.horizontal, 14)
                        .frame(height: 36)
                        .meniscusGlassCapsule(interactive: true)
                    }
                    .buttonStyle(Pressable())
                }

                // Segmented Filter
                Segmented(
                    selection: $filter,
                    options: [
                        ("All (\(store.state.railAgents.count))", "all"),
                        ("Asking (\(store.blockedCount))", "blocked"),
                        ("Working", "working"),
                    ]
                )

                // Live 1-Tap Peek Question Cards
                if !store.livePrompts.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Needs Your Input")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Tone.blocked)
                            .textCase(.uppercase)

                        ForEach(store.livePrompts) { item in
                            PeekQuestionCard(
                                item: item,
                                undoMs: store.state.undo,
                                onAnswer: { key in store.answer(item: item, key: key) },
                                onDismiss: { store.dismiss(item: item.id) }
                            )
                            .transition(.surface(reduce: reduce))
                        }
                    }
                }

                // Grouped Agents List (Solid Material Content Cards)
                ForEach(groupedByMachine, id: \.machine) { group in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 6) {
                            Image(systemName: group.machine == store.serverName ? "desktopcomputer" : "server.rack")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(group.machine == store.serverName ? Tone.working : Tone.remote)
                            Text(group.machine)
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(.secondary)
                        }

                        ForEach(group.agents) { agent in
                            AgentRowCard(
                                agent: agent,
                                isSelected: store.selectedAgentPane == agent.pane
                            ) {
                                MeniscusHaptics.shared.keyTap()
                                store.selectedAgentPane = agent.pane
                                onSelectAgent(agent)
                            }
                        }
                    }
                }

                // Stopped / Resumable Sessions
                if !store.stopped.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Resumable Sessions")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.secondary)
                        ForEach(store.stopped) { info in
                            HStack(spacing: 12) {
                                Image(systemName: "arrow.counterclockwise.circle.fill")
                                    .font(.system(size: 20))
                                    .foregroundStyle(.secondary)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(info.title_)
                                        .font(.system(size: 14, weight: .semibold))
                                    Text("\(info.kind) · \(info.line)")
                                        .font(.system(size: 12))
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button("Resume") {
                                    store.resumeStopped(info)
                                }
                                .font(.system(size: 12.5, weight: .semibold))
                                .padding(.horizontal, 12)
                                .frame(height: 30)
                                .background(Tone.working.opacity(0.18), in: Capsule())
                                .foregroundStyle(Tone.working)
                            }
                            .padding(12)
                            .meniscusContentCard(radius: 16)
                        }
                    }
                }

                // Recent Receipts
                if !store.state.receipts.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Recent Dispatches")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.secondary)
                        ForEach(store.state.receipts.prefix(4)) { r in
                            HStack(spacing: 8) {
                                Image(systemName: r.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                                    .font(.system(size: 12))
                                    .foregroundStyle(r.ok ? Tone.done : Tone.blocked)
                                Text(r.label)
                                    .font(.system(size: 12.5, weight: .medium))
                                    .lineLimit(1)
                                Spacer()
                                Text(r.detail)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .meniscusContentCard(radius: 12)
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 96)
        }
        .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
        .refreshable {
            await store.refreshAll()
        }
    }
}

// MARK: - Solid Material Agent Row Card

public struct AgentRowCard: View {
    public let agent: AgentInfo
    public let isSelected: Bool
    public let onTap: () -> Void

    public init(agent: AgentInfo, isSelected: Bool, onTap: @escaping () -> Void) {
        self.agent = agent
        self.isSelected = isSelected
        self.onTap = onTap
    }

    public var body: some View {
        Button(action: onTap) {
            HStack(spacing: 12) {
                AgentBead(status: agent.status, size: 10)
                    .frame(width: 20, height: 20)

                VStack(alignment: .leading, spacing: 3) {
                    Text(agent.title.isEmpty ? agent.name : agent.title)
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)

                    HStack(spacing: 6) {
                        Text(agent.spec)
                            .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                            .foregroundStyle(Tone.of(agent.status))
                        Text("·")
                            .foregroundStyle(.secondary)
                        Text(agent.folder)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                        if agent.remote {
                            Text(agent.machine)
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(Tone.remote)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(Tone.remote.opacity(0.14), in: Capsule())
                        }
                    }
                }

                Spacer(minLength: 6)

                Image(systemName: "terminal")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 32, height: 32)
                    .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            }
            .padding(13)
            .meniscusContentCard(radius: 16)
            .overlay {
                if isSelected {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(Tone.working.opacity(0.55), lineWidth: 1.4)
                }
            }
        }
        .buttonStyle(Pressable())
    }
}

// MARK: - 1-Tap Peek Question Card

public struct PeekQuestionCard: View {
    public let item: ItemInfo
    public let undoMs: Int
    public let onAnswer: (String) -> Void
    public let onDismiss: () -> Void
    @State private var chosenKey: String? = nil

    public init(item: ItemInfo, undoMs: Int = 2000, onAnswer: @escaping (String) -> Void, onDismiss: @escaping () -> Void) {
        self.item = item
        self.undoMs = undoMs
        self.onAnswer = onAnswer
        self.onDismiss = onDismiss
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                AgentBead(status: "blocked", size: 9)
                Text(item.agent)
                    .font(.system(size: 12.5, weight: .bold, design: .monospaced))
                    .foregroundStyle(Tone.blocked)
                Spacer()
                if chosenKey != nil {
                    CountdownRing(duration: Double(undoMs) / 1000.0, tint: Tone.done)
                } else {
                    Button(action: onDismiss) {
                        Image(systemName: "xmark")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(.secondary)
                            .frame(width: 24, height: 24)
                    }
                }
            }

            Text(item.title)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(.primary)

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
        .meniscusContentCard(radius: 18)
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(Tone.blocked.opacity(0.45), lineWidth: 1.1)
        )
    }
}
