import ReflexShared
import SwiftUI

// Floating Meniscus Ask (⌥⌥) & Jev Routing Sheet (docs/mobile-nimvo-ux-spec.md Sections 1 & 7.1).

public struct AskRouteSheet: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    @State private var prompt: String = ""
    @State private var selectedHarness: String = "claude[tom]"
    @State private var selectedTargetPane: String? = nil
    @State private var thinking: Bool = false
    @State private var dispatchReceipt: String? = nil

    private let harnesses = ["claude[tom]", "codex[work]", "agy[mono]", "pi", "opencode"]

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if thinking {
                    ThinkingLine()
                }

                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        // Prompt Input
                        VStack(alignment: .leading, spacing: 8) {
                            TextField("Ask an agent or describe what to build…", text: $prompt, axis: .vertical)
                                .font(.system(size: 16))
                                .lineLimit(3...6)
                                .padding(14)
                                .meniscusContentCard(radius: 16)

                            // Harness / Profile Chips
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 7) {
                                    ForEach(harnesses, id: \.self) { h in
                                        let on = selectedHarness == h
                                        Button {
                                            MeniscusHaptics.shared.keyTap()
                                            selectedHarness = h
                                        } label: {
                                            HStack(spacing: 5) {
                                                HarnessLogoBadge(
                                                    kind: h,
                                                    size: 14,
                                                    showTile: false,
                                                    monochromeTint: on ? .white : nil
                                                )
                                                Text(h)
                                                    .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                                    .foregroundStyle(on ? .white : .primary)
                                            }
                                            .padding(.horizontal, 11)
                                            .frame(height: 30)
                                            .background(on ? Tone.route : Color.primary.opacity(0.08), in: Capsule())
                                        }
                                        .buttonStyle(Pressable())
                                    }
                                }
                            }
                        }

                        // Ranked Routing Targets
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Image(systemName: "sparkles")
                                    .foregroundStyle(Tone.route)
                                Text("Jev Routing Candidates")
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(.secondary)
                            }

                            // Auto-route option
                            candidateRow(
                                id: nil,
                                harnessKind: nil,
                                title: "Auto-route with Jev",
                                subtitle: "Picks best live session or spawns \(selectedHarness)",
                                status: "working",
                                score: "Auto"
                            )

                            ForEach(Array(store.state.railAgents.enumerated()), id: \.element.id) { idx, agent in
                                candidateRow(
                                    id: agent.pane,
                                    harnessKind: agent.kind,
                                    title: agent.title.isEmpty ? agent.name : agent.title,
                                    subtitle: "\(agent.spec) · \(agent.place)",
                                    status: agent.status,
                                    score: "\(max(62, 96 - idx * 9))%"
                                )
                            }
                        }

                        if let dispatchReceipt {
                            HStack(spacing: 8) {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundStyle(Tone.done)
                                Text(dispatchReceipt)
                                    .font(.system(size: 13, weight: .semibold))
                            }
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Tone.done.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                    }
                    .padding(16)
                }

                // Bottom Dispatch CTA
                HStack {
                    Button {
                        sendNow()
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "paperplane.fill")
                            Text(selectedTargetPane == nil ? "Route with Jev" : "Send to Agent")
                                .font(.system(size: 15, weight: .semibold))
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(height: 48)
                        .background(
                            prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? Color.secondary.opacity(0.35) : Tone.route,
                            in: Capsule()
                        )
                    }
                    .buttonStyle(Pressable())
                    .disabled(prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || thinking)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .background(MeniscusPalette.canvasBg(scheme).ignoresSafeArea())
            .navigationTitle("Reflex Ask")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func candidateRow(id: String?, harnessKind: String?, title: String, subtitle: String, status: String, score: String) -> some View {
        let on = selectedTargetPane == id
        return Button {
            MeniscusHaptics.shared.keyTap()
            selectedTargetPane = id
        } label: {
            HStack(spacing: 11) {
                AgentBead(status: id == nil ? "working" : status, size: 8)
                if let harnessKind {
                    HarnessLogoBadge(kind: harnessKind, size: 22)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(subtitle)
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                Text(score)
                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                    .foregroundStyle(on ? Tone.route : .secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background((on ? Tone.route.opacity(0.18) : Color.primary.opacity(0.06)), in: Capsule())
            }
            .padding(12)
            .meniscusContentCard(radius: 14)
            .overlay {
                if on {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(Tone.route.opacity(0.65), lineWidth: 1.3)
                }
            }
        }
        .buttonStyle(Pressable())
    }

    private func sendNow() {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        thinking = true
        Task {
            try? await Task.sleep(for: .milliseconds(260))
            let reply = await store.sendAskPrompt(trimmed, harness: selectedHarness, targetPane: selectedTargetPane)
            thinking = false
            dispatchReceipt = reply
            prompt = ""
            try? await Task.sleep(for: .milliseconds(700))
            dismiss()
        }
    }
}
