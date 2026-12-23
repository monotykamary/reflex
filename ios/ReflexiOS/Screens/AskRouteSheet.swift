import PhotosUI
import ReflexShared
import SwiftUI

// Floating Meniscus Ask & Live Jev `/api/candidates` Routing Sheet:
// - Image attachment (`PhotosPicker`, up to 4 images passed when `useAskImages` is enabled)
// - `@` machine selector (`This Mac`, `@workbench`, etc.)
// - Harness/profile chips with dynamic horizontal edge fade
// - Live debounced `/api/candidates` ranking (zero hardcoded fake scores!).

public struct AskRouteSheet: View {
    @ObservedObject public var store: ReflexMobileStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    @State private var prompt: String = ""
    @State private var selectedHarness: String = "claude[tom]"
    @State private var selectedMachine: String = "."
    @State private var selectedTargetPane: String? = nil
    @State private var thinking: Bool = false
    @State private var loadingCandidates: Bool = false
    @State private var liveRanked: [RankedInfo] = []
    @State private var liveCandidateMs: Int? = nil
    @State private var dispatchReceipt: String? = nil
    @State private var candidateTask: Task<Void, Never>? = nil
    @State private var pickedPhoto: PhotosPickerItem? = nil
    @State private var attachedImages: [(id: UUID, thumb: UIImage, dataURI: String)] = []

    private let defaultHarnesses = ["claude[tom]", "codex[work]", "agy[mono]", "pi", "opencode"]

    public init(store: ReflexMobileStore) {
        self.store = store
    }

    private var harnessChoices: [String] {
        var specs = store.profiles.map(\.spec)
        for h in defaultHarnesses where !specs.contains(h) {
            specs.append(h)
        }
        return specs
    }

    private var knownMachines: [String] {
        var set = Set<String>()
        for a in store.state.railAgents where !a.machine.isEmpty { set.insert(a.machine) }
        for d in store.desktops where !d.local && !d.id.isEmpty { set.insert(d.id) }
        return set.sorted()
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if thinking || loadingCandidates {
                    ThinkingLine()
                }

                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        // Prompt Input + Image Attachment
                        VStack(alignment: .leading, spacing: 8) {
                            ZStack(alignment: .bottomTrailing) {
                                TextField("Ask an agent or describe what to build…", text: $prompt, axis: .vertical)
                                    .font(.system(size: 16))
                                    .lineLimit(3...6)
                                    .padding(14)
                                    .padding(.trailing, 34)
                                    .meniscusContentCard(radius: 16)

                                PhotosPicker(selection: $pickedPhoto, matching: .images, photoLibrary: .shared()) {
                                    Image(systemName: attachedImages.isEmpty ? "photo.badge.plus" : "photo.fill")
                                        .font(.system(size: 16, weight: .semibold))
                                        .foregroundStyle(attachedImages.isEmpty ? Color.secondary : Tone.working)
                                        .frame(width: 34, height: 34)
                                }
                                .buttonStyle(.plain)
                                .padding(8)
                                .accessibilityLabel("Attach image for routing")
                            }

                            if !attachedImages.isEmpty {
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 8) {
                                        ForEach(attachedImages, id: \.id) { img in
                                            ZStack(alignment: .topTrailing) {
                                                Image(uiImage: img.thumb)
                                                    .resizable()
                                                    .aspectRatio(contentMode: .fill)
                                                    .frame(width: 52, height: 52)
                                                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                                Button {
                                                    attachedImages.removeAll { $0.id == img.id }
                                                } label: {
                                                    Image(systemName: "xmark.circle.fill")
                                                        .font(.system(size: 15))
                                                        .foregroundStyle(.white, .black.opacity(0.8))
                                                }
                                                .offset(x: 4, y: -4)
                                            }
                                            .padding(.top, 4)
                                        }
                                    }
                                    .padding(.horizontal, 2)
                                }
                                .horizontalEdgeFade(width: 20)
                            }

                            // Machine `@` Selector Strip
                            if !knownMachines.isEmpty {
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 7) {
                                        machineChip(id: ".", label: "This Mac")
                                        ForEach(knownMachines, id: \.self) { m in
                                            machineChip(id: m, label: "@\(m)")
                                        }
                                    }
                                }
                                .horizontalEdgeFade(width: 24)
                            }

                            // Harness / Profile Chips
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 7) {
                                    ForEach(harnessChoices, id: \.self) { h in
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
                            .horizontalEdgeFade(width: 24)
                        }

                        // Ranked Routing Targets (Live `/api/candidates`)
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Image(systemName: "sparkles")
                                    .foregroundStyle(Tone.route)
                                Text("Jev Routing Candidates")
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(.secondary)
                                Spacer()
                                if let ms = liveCandidateMs {
                                    Text("\(ms)ms")
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                }
                            }

                            candidateRow(
                                id: nil,
                                harnessKind: nil,
                                title: "Auto-route with Jev",
                                subtitle: "Picks best live session or spawns \(selectedHarness)\(selectedMachine == "." ? "" : " on @\(selectedMachine)")",
                                status: "working",
                                score: "Auto"
                            )

                            if !liveRanked.isEmpty {
                                ForEach(Array(liveRanked.enumerated()), id: \.offset) { _, cand in
                                    let matched = cand.action.pane.flatMap { p in store.state.railAgents.first { $0.pane == p } }
                                    let pct = max(0, min(100, cand.bp > 100 ? (cand.bp / 100) : cand.bp))
                                    candidateRow(
                                        id: cand.action.pane,
                                        harnessKind: matched?.kind ?? cand.action.kind,
                                        title: cand.label,
                                        subtitle: matched.map { "\($0.spec) · \($0.place)" } ?? (cand.action.cwd ?? cand.action.type),
                                        status: matched?.status ?? "working",
                                        score: "\(pct)%"
                                    )
                                }
                            } else {
                                ForEach(store.state.railAgents) { agent in
                                    candidateRow(
                                        id: agent.pane,
                                        harnessKind: agent.kind,
                                        title: agent.title.isEmpty ? agent.name : agent.title,
                                        subtitle: "\(agent.spec) · \(agent.place)",
                                        status: agent.status,
                                        score: HarnessIdentity.statusWord(agent.status)
                                    )
                                }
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
            .onChange(of: prompt) { _, _ in scheduleCandidatesFetch() }
            .onChange(of: selectedHarness) { _, _ in scheduleCandidatesFetch() }
            .onChange(of: selectedMachine) { _, _ in scheduleCandidatesFetch() }
            .onChange(of: pickedPhoto) { _, item in
                guard let item else { return }
                Task {
                    defer { pickedPhoto = nil }
                    if let data = try? await item.loadTransferable(type: Data.self),
                       let ui = UIImage(data: data),
                       let jpeg = ui.jpegData(compressionQuality: 0.72) {
                        let uri = "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
                        if attachedImages.count < 4 {
                            attachedImages.append((UUID(), ui, uri))
                            scheduleCandidatesFetch()
                        }
                    }
                }
            }
            .onDisappear {
                candidateTask?.cancel()
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func machineChip(id: String, label: String) -> some View {
        let on = selectedMachine == id
        return Button {
            MeniscusHaptics.shared.keyTap()
            selectedMachine = id
        } label: {
            Text(label)
                .font(.system(size: 12, weight: .semibold, design: .monospaced))
                .foregroundStyle(on ? .white : Tone.remote)
                .padding(.horizontal, 10)
                .frame(height: 28)
                .background(on ? Tone.remote : Tone.remote.opacity(0.14), in: Capsule())
        }
        .buttonStyle(Pressable())
    }

    private func candidateRow(id: String?, harnessKind: String?, title: String, subtitle: String, status: String, score: String) -> some View {
        let on = selectedTargetPane == id
        return Button {
            MeniscusHaptics.shared.keyTap()
            selectedTargetPane = id
        } label: {
            HStack(spacing: 11) {
                AgentBead(status: id == nil ? "working" : status, size: 8)
                if let harnessKind, !harnessKind.isEmpty {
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

    private func scheduleCandidatesFetch() {
        candidateTask?.cancel()
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 2 else {
            liveRanked = []
            liveCandidateMs = nil
            loadingCandidates = false
            return
        }
        let harness = selectedHarness
        let machine = selectedMachine
        let imgs = attachedImages.map(\.dataURI)
        candidateTask = Task {
            try? await Task.sleep(for: .milliseconds(220))
            guard !Task.isCancelled else { return }
            loadingCandidates = true
            let res = await store.fetchCandidates(
                text: trimmed,
                harness: harness,
                machine: machine == "." ? nil : machine,
                images: imgs
            )
            guard !Task.isCancelled else { return }
            loadingCandidates = false
            if let res, res.ok {
                liveRanked = res.ranked ?? []
                liveCandidateMs = res.ms
            }
        }
    }

    private func sendNow() {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        thinking = true
        let imgs = attachedImages.map(\.dataURI)
        let machine = selectedMachine
        Task {
            let reply = await store.sendAskPrompt(
                trimmed,
                harness: selectedHarness,
                machine: machine == "." ? nil : machine,
                targetPane: selectedTargetPane,
                images: imgs
            )
            thinking = false
            dispatchReceipt = reply
            prompt = ""
            attachedImages = []
            try? await Task.sleep(for: .milliseconds(650))
            dismiss()
        }
    }
}
