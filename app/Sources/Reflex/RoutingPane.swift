import SwiftUI

// Settings › Routing: Jev provider & credentials, an inline dry-run tester,
// the opt-in Permission Guard, and inspectable routing memory.

// MARK: - Provider catalogue

private struct JevProviderInfo: Identifiable {
    let id: String
    let name: String
    let subtitle: String
    let symbol: String
    let tint: Color

    var envVar: String { Settings.jevKeyVariable(id) }

    static let all: [JevProviderInfo] = [
        JevProviderInfo(id: "typesafe", name: "TypeSafe Jev", subtitle: "jev-1.16.0 · 0.10+",
                        symbol: "sparkle", tint: Tone.route),
        JevProviderInfo(id: "gemini", name: "Gemini Decision", subtitle: "gemini-decision-2 · 0.10+",
                        symbol: "sparkles", tint: Color(red: 0.26, green: 0.52, blue: 0.96)),
        JevProviderInfo(id: "openai", name: "OpenAI Decisions", subtitle: "gpt-6-luna · 0.10+",
                        symbol: "circle.hexagongrid.fill", tint: Color(red: 0.06, green: 0.64, blue: 0.50)),
        JevProviderInfo(id: "subq", name: "SubQ Snap", subtitle: "Snap · jev-fabric 0.7+",
                        symbol: "bolt.fill", tint: Color(red: 0.93, green: 0.55, blue: 0.2)),
        JevProviderInfo(id: "openrouter", name: "OpenRouter", subtitle: "OpenRouter gateway",
                        symbol: "arrow.triangle.swap", tint: Tone.working),
        JevProviderInfo(id: "vercel", name: "Vercel", subtitle: "AI Gateway",
                        symbol: "triangle.fill", tint: Color(white: 0.52)),
    ]

    static func find(_ id: String) -> JevProviderInfo {
        all.first { $0.id == id } ?? all[0]
    }
}

private enum GateModeInfo: String, CaseIterable, Identifiable {
    case off, harmless, intent
    var id: String { rawValue }

    var title: String {
        switch self {
        case .off: return "Off"
        case .harmless: return "Harmless"
        case .intent: return "Intent-aligned"
        }
    }

    var detail: String {
        switch self {
        case .off: return "Every permission prompt asks you directly."
        case .harmless: return "Approves clearly safe checks and read commands."
        case .intent: return "Approves autonomous work by default. Only asks for severe risks, hard guardrails, or explicit stops."
        }
    }

    var symbol: String {
        switch self {
        case .off: return "shield.slash"
        case .harmless: return "checkmark.shield.fill"
        case .intent: return "sparkles"
        }
    }

    var tint: Color {
        switch self {
        case .off: return Color.secondary
        case .harmless: return Tone.done
        case .intent: return Tone.route
        }
    }
}

/// Validates that a credential command string is a non-empty JSON array of strings.
private enum CredentialCommandCheck {
    case empty
    case valid(count: Int)
    case invalid(String)

    static func evaluate(_ raw: String) -> CredentialCommandCheck {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .empty }
        guard let data = trimmed.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) else {
            return .invalid("Must be valid JSON, e.g. [\"op\", \"read\", \"op://…\"]")
        }
        guard let arr = json as? [String], !arr.isEmpty, arr.allSatisfy({ !$0.isEmpty }) else {
            return .invalid("Must be a non-empty JSON array of strings.")
        }
        return .valid(count: arr.count)
    }

    var isValidOrEmpty: Bool {
        switch self {
        case .empty, .valid: return true
        case .invalid: return false
        }
    }
}

// MARK: - RoutingPane

struct RoutingPane: View {
    @ObservedObject var s = Settings.shared
    @ObservedObject var onboarding = Onboarding.shared
    @ObservedObject var store = Store.shared
    @ObservedObject var memory = Memory.shared

    // Credentials state
    @State private var key = ""
    @State private var savedKeys: Set<String> = []
    @State private var cmdDraft = ""
    @State private var cmdExpanded = false
    @State private var confirmingKeyRemoval = false

    // Dry-run routing tester state
    @State private var probeText = ""
    @State private var probing = false
    @State private var probeResult: CandidatesResponse?
    @State private var probeError: String?

    // Permission guard & memory expansion state
    @State private var showAllDecisions = false
    private enum HistoryFilter: String, CaseIterable {
        case recent = "Recent", escalated = "Escalated", deferred = "Deferred"
    }
    private struct HistoryResponse: Decodable { let events: [GateEventInfo] }
    @State private var historyFilter = HistoryFilter.recent
    @State private var history: [GateEventInfo] = []
    @State private var historyError = false
    @State private var historyRefresh = 0
    @State private var expandedDecisionID: String?
    @State private var memoryExpanded = false
    @State private var confirmingForget = false

    private var currentProvider: JevProviderInfo { JevProviderInfo.find(s.jevProvider) }
    private var hasCredentialCommand: Bool { !s.jevCredentialCommand.isEmpty }
    private var hasKeyForCurrent: Bool { savedKeys.contains(s.jevProvider) }

    var body: some View {
        Form {
            Section { PaneHeader(pane: .routing) }

            jevSection
            credentialsSection
            tryRoutingSection
            permissionGuardSection
            memorySection
        }
        .onAppear {
            refreshKeyFlags()
            syncCmdDraft()
            if hasCredentialCommand { cmdExpanded = true }
            if !onboarding.ping.isOK && onboarding.ping != .testing { onboarding.test() }
            onboarding.refresh()
            onboarding.askLatest()
            onboarding.refreshGateHooks()
            if onboarding.folders.isEmpty && store.state.folders > 0 {
                Task { await onboarding.loadFolders() }
            }
        }
        .onChange(of: s.jevProvider) {
            refreshKeyFlags()
            syncCmdDraft()
        }
        .onChange(of: s.jevLongContext) {
            onboarding.providerChanged()
        }
        .onChange(of: s.jevCredentialCommand) {
            syncCmdDraft()
        }
        .task(id: s.gateMode) {
            await store.syncGateConfig()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                guard !Task.isCancelled else { break }
                await store.syncGateConfig()
            }
        }
        .confirmationDialog("Remove \(currentProvider.name) API key?",
                            isPresented: $confirmingKeyRemoval,
                            titleVisibility: .visible) {
            Button("Remove Key", role: .destructive) {
                onboarding.removeKey()
                refreshKeyFlags()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Deletes the saved \(currentProvider.envVar) entry from your Keychain and restarts reflexd.")
        }
        .confirmationDialog("Forget all routing memory?",
                            isPresented: $confirmingForget,
                            titleVisibility: .visible) {
            Button("Forget All", role: .destructive) {
                withAnimation(Motion.exit) {
                    memory.forget()
                    memoryExpanded = false
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Clears \(memory.corrections) learned \(memory.corrections == 1 ? "correction" : "corrections") and \(memory.sendsCount) recent \(memory.sendsCount == 1 ? "send" : "sends"). \(currentProvider.name) will start fresh on this Mac.")
        }
    }

    // MARK: 1. Jev & Provider

    private var jevSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                LabeledContent {
                    Button(onboarding.ping == .testing ? "Testing…" : "Test") { onboarding.test() }
                        .disabled(onboarding.ping == .testing)
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Circle()
                            .fill(pingTone)
                            .frame(width: 7, height: 7)
                            .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 0.5 }
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(pingHeadline)
                                if let v = onboarding.jevVersion {
                                    Text("jev-fabric \(v)")
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(.tertiary)
                                }
                            }
                            Text(pingSubtitle)
                                .font(.system(size: 11.5))
                                .foregroundStyle(pingSubtitleColor)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                if onboarding.ping == .testing {
                    ThinkingLine()
                        .clipShape(Capsule())
                }
            }

            if !onboarding.jevInstalled || onboarding.jevTooOld || onboarding.jevBehind {
                LabeledContent {
                    HStack(spacing: 6) {
                        if onboarding.failures[Onboarding.Tool.jev.rawValue] != nil {
                            Button("Copy Command") { onboarding.copy(Onboarding.Tool.jev.command) }
                                .controlSize(.small)
                        }
                        Button(onboarding.installLabel(.jev)) { onboarding.install(.jev) }
                            .disabled(onboarding.working != nil)
                            .controlSize(.small)
                    }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Image(systemName: onboarding.jevTooOld || !onboarding.jevInstalled ? "exclamationmark.triangle.fill" : "arrow.down.circle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(onboarding.jevTooOld || !onboarding.jevInstalled ? Tone.blocked : Tone.working)
                        RowLabel(
                            onboarding.jevInstalled ? "jev-fabric update" : "jev-fabric not installed",
                            onboarding.jevInstalled ? (onboarding.jevDetail ?? "") : onboarding.installDetail(.jev)
                        )
                    }
                }
            }

            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach(JevProviderInfo.all) { p in
                    ProviderTile(
                        provider: p,
                        selected: s.jevProvider == p.id,
                        credentialBadge: providerBadge(for: p)
                    ) {
                        onboarding.selectProvider(p.id)
                        refreshKeyFlags()
                    }
                }
            }
            .padding(.vertical, 4)

            Toggle(isOn: $s.decisionImages) {
                RowLabel("Use images for routing and permissions",
                         "Ask can send up to four previews while you type. Permission Guard can send up to four small images from your latest local request to supported decision models. Turn off for text-only decisions.")
            }
            if s.jevProvider == "typesafe" {
                Toggle(isOn: $s.jevLongContext) {
                    RowLabel("Extended context (262k)",
                             "Opt-in TypeSafe long-context header (jev-fabric 0.10+). Useful for large routing or gate states; slower than the default window.")
                }
            }
        } header: {
            HStack {
                Text("Decision model")
                Spacer()
                StatusPill(text: headerPingPill.text, symbol: headerPingPill.symbol, tone: headerPingPill.tone)
            }
        }
    }

    private func providerBadge(for p: JevProviderInfo) -> (text: String, tone: Color)? {
        if savedKeys.contains(p.id) { return ("Key saved", Tone.done) }
        if p.id == s.jevProvider && hasCredentialCommand { return ("Command", Tone.route) }
        return nil
    }

    private var pingTone: Color {
        if !onboarding.jevInstalled || onboarding.jevTooOld { return Tone.blocked }
        switch onboarding.ping {
        case .ok: return Tone.done
        case .failed: return Tone.blocked
        case .testing: return Tone.route
        case .idle: return .secondary
        }
    }

    private var pingHeadline: String {
        switch onboarding.ping {
        case .idle: return currentProvider.name
        case .testing: return "Asking \(currentProvider.name)…"
        case .ok: return "Answering via \(currentProvider.name)"
        case .failed: return "\(currentProvider.name) check failed"
        }
    }

    private var pingSubtitle: String {
        switch onboarding.ping {
        case .failed(let e): return e
        case .testing: return "Sending a typed check through reflexd."
        case .idle, .ok: return "Asks one typed question per request; no chat model rewrites your words."
        }
    }

    private var pingSubtitleColor: Color {
        if case .failed = onboarding.ping { return Tone.blocked }
        return .secondary
    }

    private var headerPingPill: (text: String, symbol: String?, tone: Color) {
        if !onboarding.jevInstalled { return ("Not installed", "exclamationmark.triangle.fill", Tone.blocked) }
        if onboarding.jevTooOld { return ("Update needed", "exclamationmark.triangle.fill", Tone.blocked) }
        switch onboarding.ping {
        case .idle: return ("Not tested", nil, .secondary)
        case .testing: return ("Testing…", "sparkle", Tone.route)
        case .ok(let ms): return ("\(ms) ms", "checkmark.circle.fill", Tone.done)
        case .failed: return ("Test failed", "exclamationmark.circle.fill", Tone.blocked)
        }
    }

    // MARK: 2. Credentials

    private var credentialsSection: some View {
        Section {
            LabeledContent {
                HStack(spacing: 6) {
                    SecureField("", text: $key, prompt: Text(hasKeyForCurrent ? "Replace saved key" : "Paste \(currentProvider.name) key"))
                        .frame(maxWidth: 210)
                        .onSubmit(saveKey)
                    Button("Save", action: saveKey)
                        .disabled(key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    if hasKeyForCurrent {
                        Button(role: .destructive) { confirmingKeyRemoval = true } label: {
                            Image(systemName: "trash")
                                .font(.system(size: 12))
                        }
                        .buttonStyle(.borderless)
                        .foregroundStyle(.secondary)
                        .help("Remove saved \(currentProvider.name) key from Keychain")
                    }
                }
            } label: {
                RowLabel("API key", apiKeyDetail)
            }

            DisclosureRow(isExpanded: $cmdExpanded) {
                VStack(alignment: .leading, spacing: 8) {
                    ZStack(alignment: .topLeading) {
                        TextEditor(text: $cmdDraft)
                            .font(.system(size: 11.5, design: .monospaced))
                            .scrollContentBackground(.hidden)
                            .autocorrectionDisabled()
                            .padding(.horizontal, 4).padding(.vertical, 6)
                        if cmdDraft.isEmpty {
                            Text("[\"op\", \"read\", \"op://Vault/Jev/credential\"]")
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(.tertiary)
                                .padding(.horizontal, 9).padding(.vertical, 6)
                                .allowsHitTesting(false)
                        }
                    }
                    .frame(height: 58)
                    .background(Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(cmdValidationBorder, lineWidth: 1))

                    HStack(spacing: 8) {
                        cmdValidationLabel
                        Spacer(minLength: 8)
                        if hasCredentialCommand {
                            Button("Clear") {
                                cmdDraft = ""
                                onboarding.clearCredentialCommand()
                            }
                            .controlSize(.small)
                        }
                        Button("Apply & Test") {
                            onboarding.saveCredentialCommand(cmdDraft)
                        }
                        .controlSize(.small)
                        .disabled(!canApplyCommand)
                    }
                }
            } label: {
                RowLabel("Credential command",
                         hasCredentialCommand
                            ? "Active — prints a key via JSON argv (takes precedence over Keychain)."
                            : "Optional JSON argv (e.g. 1Password CLI) that prints a key instead of storing one in Keychain.")
            }
        } header: {
            HStack {
                Text("Credentials")
                Spacer()
                StatusPill(text: authPill.text, symbol: authPill.symbol, tone: authPill.tone)
            }
        }
    }

    private var apiKeyDetail: String {
        if hasCredentialCommand {
            return "Overridden while a credential command is active. Saving a key clears the command."
        }
        let hint = currentProvider.id == "gemini" ? " (Google AI Studio key)" : ""
        if hasKeyForCurrent {
            return "Saved in your Keychain as \(currentProvider.envVar)\(hint)."
        }
        return "Stored in your Keychain as \(currentProvider.envVar)\(hint)."
    }

    private var authPill: (text: String, symbol: String, tone: Color) {
        if hasCredentialCommand { return ("Command", "terminal.fill", Tone.route) }
        if hasKeyForCurrent { return ("Keychain", "lock.fill", Tone.done) }
        return ("Not set", "exclamationmark.circle", Tone.blocked)
    }

    private var cmdCheck: CredentialCommandCheck { CredentialCommandCheck.evaluate(cmdDraft) }

    private var cmdValidationBorder: Color {
        if case .invalid = cmdCheck { return Tone.blocked.opacity(0.65) }
        return Color.primary.opacity(0.1)
    }

    @ViewBuilder private var cmdValidationLabel: some View {
        switch cmdCheck {
        case .empty:
            Text(hasCredentialCommand ? "Click Apply & Test to switch back to Keychain." : "Prints the raw key to stdout.")
                .font(.system(size: 11)).foregroundStyle(.secondary)
        case .valid(let n):
            Label("Valid JSON argv (\(n) \(n == 1 ? "arg" : "args"))", systemImage: "checkmark.circle.fill")
                .font(.system(size: 11)).foregroundStyle(Tone.done)
        case .invalid(let msg):
            Label(msg, systemImage: "exclamationmark.triangle.fill")
                .font(.system(size: 11)).foregroundStyle(Tone.blocked)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var canApplyCommand: Bool {
        let trimmed = cmdDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard cmdCheck.isValidOrEmpty else { return false }
        return trimmed != s.jevCredentialCommand.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: 3. Try routing (dry run)

    private var tryRoutingSection: some View {
        Section {
            HStack(spacing: 8) {
                Image(systemName: "sparkle")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Tone.route)
                TextField("", text: $probeText, prompt: Text(onboarding.trialSuggestion))
                    .textFieldStyle(.plain)
                    .onSubmit(runProbe)
                if !probeText.isEmpty && !probing {
                    Button {
                        probeText = ""
                        withAnimation(Motion.exit) {
                            probeResult = nil
                            probeError = nil
                        }
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                    .help("Clear")
                }
                Button(probing ? "Routing…" : "Route", action: runProbe)
                    .controlSize(.small)
                    .disabled(probing || probeText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }

            if probing {
                VStack(alignment: .leading, spacing: 6) {
                    ThinkingLine()
                    Text("Asking \(currentProvider.name) to rank your live sessions and folders…")
                        .font(.system(size: 11.5)).foregroundStyle(.secondary)
                }
                .padding(.vertical, 2)
            } else if let err = probeError {
                Label(err, systemImage: "exclamationmark.triangle.fill")
                    .font(.system(size: 12))
                    .foregroundStyle(Tone.blocked)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let res = probeResult {
                ProbeResultCard(response: res) {
                    withAnimation(Motion.exit) { probeResult = nil }
                }
            }
        } header: {
            HStack {
                Text("Try routing")
                Spacer()
                Text("Dry run · nothing sent")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
        }
    }

    private func runProbe() {
        let text = probeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !probing else { return }
        probing = true
        probeError = nil
        Task {
            do {
                let r = try await Client.local.candidates(text, harness: nil)
                await MainActor.run {
                    probing = false
                    if let err = r.error ?? r.decision?.error, !err.isEmpty {
                        withAnimation(Motion.enter) {
                            probeResult = nil
                            probeError = Onboarding.plain(err)
                        }
                    } else {
                        withAnimation(Motion.enter) {
                            probeError = nil
                            probeResult = r
                        }
                    }
                }
            } catch {
                await MainActor.run {
                    probing = false
                    withAnimation(Motion.enter) {
                        probeResult = nil
                        probeError = Daemon.shared.unreachableReason + "."
                    }
                }
            }
        }
    }

    // MARK: 4. Permission Guard

    private var permissionGuardSection: some View {
        Section {
            if let providerErr = store.gateStatus?.providerError, !providerErr.isEmpty, s.gateMode != "off" {
                HStack(spacing: 10) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Permission Guard provider offline (\(providerErr))")
                            .font(.system(size: 12, weight: .semibold))
                        Text("Non-fast-path commands are escalating until \(currentProvider.name) reconnects.")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("Reconnect") {
                        Daemon.shared.retryDecisionKeyIfNeeded(force: true)
                        onboarding.test()
                    }
                    .controlSize(.small)
                }
                .padding(.vertical, 4)
            }

            HStack(spacing: 8) {
                ForEach(GateModeInfo.allCases) { mode in
                    GateModeCard(mode: mode, selected: s.gateMode == mode.rawValue) {
                        guard s.gateMode != mode.rawValue else { return }
                        withAnimation(Motion.enter) { s.gateMode = mode.rawValue }
                        Task { await store.syncGateConfig() }
                    }
                }
            }
            .padding(.vertical, 4)

            Picker(selection: $s.parentPermissionGraceSec) {
                ForEach([5, 15, 30, 60, 120], id: \.self) { seconds in
                    Text("\(seconds) s").tag(seconds)
                }
            } label: {
                RowLabel("Notify parent after",
                         "Wait this long for a child agent’s permission prompt to clear. Deferrals go through immediately. You still see requests for human review right away.")
            }
            .onChange(of: s.parentPermissionGraceSec) { Task { await store.syncGateConfig() } }

            if s.gateMode != "off" {
                Picker(selection: $s.gateAway) {
                    Text("Auto (after 10m idle)").tag("auto")
                    Text("Overnight (Away now)").tag("on")
                    Text("Always active").tag("off")
                } label: {
                    RowLabel("When away", awayDetail)
                }
                .onChange(of: s.gateAway) { Task { await store.syncGateConfig() } }

                Picker(selection: $s.gateAutoDefer) {
                    Text("Always (4m · 90s away)").tag("always")
                    Text("Away only (90s)").tag("away")
                    Text("Off").tag("off")
                } label: {
                    RowLabel("Auto-defer unanswered",
                             "Cancel unanswered permission prompts after a timeout and steer the agent to continue with safe work. Questions and trust prompts always wait for you.")
                }
                .onChange(of: s.gateAutoDefer) { Task { await store.syncGateConfig() } }

                Picker(selection: $s.gateUndoMs) {
                    Text("Instant (0 s)").tag(0)
                    Text("0.5 s").tag(500)
                    Text("1 s").tag(1000)
                    Text("2 s").tag(2000)
                    Text("3 s").tag(3000)
                    Text("5 s").tag(5000)
                } label: {
                    RowLabel("TUI undo delay",
                             "Wait before pressing one-time Yes on fallback terminal prompts. Hook decisions apply immediately.")
                }
                .onChange(of: s.gateUndoMs) { Task { await store.syncGateConfig() } }

                Toggle(isOn: $s.gateShadow) {
                    RowLabel("Shadow mode",
                             "Evaluate and log \(currentProvider.name)'s verdicts without approving or denying anything.")
                }
                .onChange(of: s.gateShadow) { Task { await store.syncGateConfig() } }

                VStack(alignment: .leading, spacing: 10) {
                    LabeledContent {
                        HStack(spacing: 6) {
                            if onboarding.gateHooks.anyInstalled {
                                Button("Remove All") { onboarding.uninstallGateHooks() }
                                    .controlSize(.small)
                                    .disabled(onboarding.gateHooksBusy)
                            }
                            Button(onboarding.gateHooksBusy ? "Working…" : (onboarding.gateHooks.anyInstalled ? "Reinstall All" : "Install All")) {
                                onboarding.installGateHooks()
                            }
                            .controlSize(.small)
                            .disabled(onboarding.gateHooksBusy)
                        }
                    } label: {
                        RowLabel("Harness hooks",
                                 "Click a harness to toggle its hook. Hooks stay strictly inert outside Reflex terminals.")
                    }

                    FlowLayout(spacing: 6) {
                        hookChip("claude", hooked: onboarding.gateHooks.claude)
                        hookChip("agy", hooked: onboarding.gateHooks.agy)
                        hookChip("pi", hooked: onboarding.gateHooks.pi)
                        hookChip("opencode", hooked: onboarding.gateHooks.opencode)
                        hookChip("amp", hooked: onboarding.gateHooks.amp == true)
                        codexChip
                    }
                }
                .padding(.vertical, 2)

            }
            recentDecisionsView
        } header: {
            HStack(spacing: 6) {
                Text("Permission Guard")
                Spacer()
                if s.gateMode == "off" {
                    StatusPill(text: "Off", symbol: nil, tone: .secondary)
                } else {
                    if s.gateShadow {
                        StatusPill(text: "Shadow", symbol: "eye.fill", tone: Tone.blocked)
                            .help("Logging verdicts only — no prompts are auto-approved or deferred.")
                    } else {
                        StatusPill(text: "Active", symbol: "checkmark.shield.fill", tone: Tone.done)
                    }
                    if let st = store.gateStatus {
                        StatusPill(
                            text: st.isAway ? "Away" : "Present",
                            symbol: st.isAway ? "moon.fill" : "person.fill",
                            tone: st.isAway ? Tone.route : Tone.working
                        )
                        .help(presenceTooltip(st))
                    }
                }
            }
        } footer: {
            Text("Hard-blocked destructive commands (rm -rf /, force-push, DB drops, secret exfiltration) and open design questions always escalate to you.")
                .font(Type.meta).foregroundStyle(.secondary)
        }
    }

    private var awayDetail: String {
        switch s.gateAway {
        case "on":
            return "Forced Away — catastrophic commands are auto-blocked (max 2× per turn); safe progress runs uninterrupted."
        case "off":
            return "Always Present — unapproved commands always wait for you directly."
        default:
            if let st = store.gateStatus {
                let state = st.isAway ? "Currently Away" : "Currently Present"
                let idle = Self.formatDuration(st.idleSec)
                return "\(state) (idle \(idle)). Switches to Away after \(st.awayIdleSec / 60)m; only catastrophic commands are auto-blocked (max 2× per turn)."
            }
            return "While you are away (after 10m idle), only catastrophic commands are auto-blocked (max 2× per turn); safe progress keeps running."
        }
    }

    private func presenceTooltip(_ st: GateStatusInfo) -> String {
        switch st.away {
        case "on": return "Overnight mode forced on."
        case "off": return "Away steering disabled (Always active)."
        default: return "Auto presence · idle \(Self.formatDuration(st.idleSec)) (away at \(st.awayIdleSec / 60)m)"
        }
    }

    private func hookChip(_ harness: String, hooked: Bool) -> some View {
        let installedOnMac = onboarding.installed.contains(harness) || (harness == "pi" && onboarding.installed.contains("pi-fabric"))
        return GateHookChip(
            harness: harness,
            installed: hooked,
            available: installedOnMac,
            busy: onboarding.gateHooksBusy
        ) {
            if hooked {
                onboarding.uninstallGateHooks([harness])
            } else {
                onboarding.installGateHooks([harness])
            }
        }
    }

    private var codexChip: some View {
        let hooked = onboarding.gateHooks.codex == "hook"
        let latest = store.gateStatus?.recent.filter { $0.harness == "codex" }.max { $0.at < $1.at }
        let fallback = latest?.source == "tui"
        let tone = hooked && !fallback ? Tone.done : Tone.working
        return Button {
            if hooked {
                onboarding.uninstallGateHooks(["codex"])
            } else {
                onboarding.installGateHooks(["codex"])
            }
        } label: {
            HStack(spacing: 6) {
                HarnessLogo(harness: "codex", size: 18, tile: false)
                Text("codex")
                    .font(.system(size: 11.5, weight: .medium))
                    .lineLimit(1)
                    .fixedSize()
                Text(hooked ? (fallback ? "Last TUI" : latest?.source == "hook" ? "Last hook" : "Installed") : "TUI")
                    .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                    .lineLimit(1)
                    .fixedSize()
                    .foregroundStyle(tone)
                    .padding(.horizontal, 5).padding(.vertical, 1.5)
                    .background(tone.opacity(0.14), in: Capsule())
            }
            .padding(.horizontal, 9)
            .frame(height: 30)
            .background(tone.opacity(0.06), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(tone.opacity(0.22), lineWidth: 0.5))
            .opacity(onboarding.installed.contains("codex") ? 1 : 0.65)
        }
        .buttonStyle(.plain)
        .disabled(onboarding.gateHooksBusy)
        .help(
            hooked
                ? "Codex PermissionRequest hook installed. Recent decisions show whether each prompt used the hook or TUI fallback. Click to remove."
                : "Using Reflex's TUI prompt watcher for Codex. Click to install Codex's native PermissionRequest hook (~/.codex/hooks.json)."
        )
    }

    @ViewBuilder private var recentDecisionsView: some View {
        let latest = store.gateStatus?.recent ?? []
        let recent = historyFilter == .recent ? latest : history
        let refreshKey = "\(historyFilter.rawValue)-\(latest.first?.id ?? "")-\(store.gateStatus?.counts?.total ?? 0)-\(historyRefresh)"
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text("Decisions")
                    .font(.system(size: 12, weight: .semibold))
                Picker("History", selection: $historyFilter) {
                    ForEach(HistoryFilter.allCases, id: \.self) { filter in
                        Text(filter.rawValue).tag(filter)
                    }
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .fixedSize()
                .onChange(of: historyFilter) {
                    history = []
                    historyError = false
                    showAllDecisions = false
                    expandedDecisionID = nil
                }
                Text("\(recent.count)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    historyRefresh += 1
                    Task { await store.syncGateConfig() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 11))
                }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
                .help("Refresh gate status")
            }

            if recent.isEmpty {
                Text(historyError ? "Couldn’t load permission history. Refresh to retry."
                     : historyFilter == .recent ? "No recent decisions." : "No matching decisions in retained history.")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            } else {
                let shown = showAllDecisions ? recent : Array(recent.prefix(5))
                VStack(spacing: 5) {
                    ForEach(shown) { ev in
                        GateDecisionRow(event: ev, expanded: expandedDecisionID == ev.id) {
                            withAnimation(Motion.micro) {
                                expandedDecisionID = expandedDecisionID == ev.id ? nil : ev.id
                            }
                        }
                    }
                }
                if recent.count > 5 {
                    Button(showAllDecisions ? "Show fewer" : "Show all \(recent.count)") {
                        withAnimation(Motion.enter) { showAllDecisions.toggle() }
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(Color.accentColor)
                    .padding(.top, 2)
                }
            }
        }
        .padding(.vertical, 2)
        .task(id: refreshKey) {
            guard historyFilter != .recent else { return }
            let verdicts = historyFilter == .escalated ? "ask" : "defer,reject_hard"
            let result = try? await Client.local.get("/api/gate/log?limit=0&verdict=\(verdicts)", as: HistoryResponse.self)
            guard !Task.isCancelled else { return }
            historyError = result == nil
            history = result?.events.filter { verdicts.split(separator: ",").contains(Substring($0.rawVerdict)) } ?? []
        }
    }

    // MARK: 5. Memory

    private var memorySection: some View {
        Section {
            LabeledContent {
                Button("Forget All", role: .destructive) {
                    if memory.corrections > 0 {
                        confirmingForget = true
                    } else {
                        withAnimation(Motion.exit) {
                            memory.forget()
                            memoryExpanded = false
                        }
                    }
                }
                .disabled(memory.isEmpty)
            } label: {
                RowLabel("Routing memory", memorySummary)
            }

            if !memory.isEmpty {
                DisclosureRow(isExpanded: $memoryExpanded) {
                    VStack(alignment: .leading, spacing: 12) {
                        if !memory.learnedCorrections.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Learned corrections (\(memory.corrections))")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(.secondary)
                                ForEach(Array(memory.learnedCorrections.reversed().prefix(20)), id: \.self) { c in
                                    MemoryCorrectionRow(correction: c) {
                                        withAnimation(Motion.exit) { memory.removeCorrection(c) }
                                    }
                                }
                            }
                        }
                        if !memory.sends.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Recent sends (\(memory.sendsCount))")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(.secondary)
                                ForEach(Array(memory.sends.reversed().prefix(10)), id: \.self) { send in
                                    MemorySendRow(send: send) {
                                        withAnimation(Motion.exit) { memory.removeSend(send) }
                                    }
                                }
                            }
                        }
                    }
                } label: {
                    Text("Inspect learned routes (\(memory.corrections + memory.sendsCount))")
                        .font(.system(size: 12.5))
                }
            }
        } header: {
            Text("Memory")
        }
    }

    private var memorySummary: String {
        if memory.isEmpty {
            return "Remembers your recent sends (6 hours) so follow-ups like \u{201C}also add tests there\u{201D} land in the same session, plus any route you override. Kept on this Mac."
        }
        var parts: [String] = []
        if memory.corrections > 0 {
            parts.append("\(memory.corrections) learned \(memory.corrections == 1 ? "correction" : "corrections")")
        }
        if memory.sendsCount > 0 {
            parts.append("\(memory.sendsCount) recent \(memory.sendsCount == 1 ? "send" : "sends")")
        }
        return parts.joined(separator: " · ") + ". Kept locally on this Mac."
    }

    // MARK: Actions & helpers

    private func saveKey() {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        onboarding.saveKey(trimmed)
        key = ""
        refreshKeyFlags()
    }

    private func refreshKeyFlags() {
        var found: Set<String> = []
        for p in JevProviderInfo.all where Settings.hasJevKey(for: p.id) {
            found.insert(p.id)
        }
        savedKeys = found
    }

    private func syncCmdDraft() {
        if cmdDraft != s.jevCredentialCommand { cmdDraft = s.jevCredentialCommand }
    }

    private static func formatDuration(_ seconds: Int) -> String {
        if seconds < 60 { return "\(seconds)s" }
        if seconds < 3600 { return "\(seconds / 60)m" }
        return "\(seconds / 3600)h \((seconds % 3600) / 60)m"
    }
}

// MARK: - Subviews

private struct StatusPill: View {
    var text: String
    var symbol: String? = nil
    var tone: Color

    var body: some View {
        HStack(spacing: 4) {
            if let symbol {
                Image(systemName: symbol).font(.system(size: 9.5, weight: .semibold))
            }
            Text(text).font(.system(size: 10.5, weight: .semibold)).monospacedDigit().lineLimit(1)
        }
        .fixedSize()
        .foregroundStyle(tone)
        .padding(.horizontal, 7).padding(.vertical, 2.5)
        .background(tone.opacity(0.14), in: Capsule())
    }
}

/// One Jev provider option as a tactile tile, matching ProfilesPane's StartTile.
private struct ProviderTile: View {
    let provider: JevProviderInfo
    let selected: Bool
    let credentialBadge: (text: String, tone: Color)?
    let pick: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 11, style: .continuous)
        let tint = provider.tint
        Button(action: pick) {
            HStack(spacing: 9) {
                HarnessLogo(harness: provider.id, size: 26, fallbackSymbol: provider.symbol, fallbackTint: tint)
                VStack(alignment: .leading, spacing: 1) {
                    Text(provider.name)
                        .font(.system(size: 12.5, weight: .semibold))
                        .lineLimit(1)
                    if let badge = credentialBadge {
                        HStack(spacing: 4) {
                            Circle().fill(badge.tone).frame(width: 5, height: 5)
                            Text(badge.text)
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    } else {
                        Text(provider.subtitle)
                            .font(.system(size: 10.5))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 14, weight: selected ? .semibold : .regular))
                    .foregroundStyle(selected ? tint : Color.secondary.opacity(0.32))
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tint.opacity(selected ? 0.15 : 0.04), in: shape)
            .overlay(shape.strokeBorder(tint.opacity(selected ? 0.55 : 0.12), lineWidth: selected ? 1 : 0.5))
            .shadow(color: tint.opacity(selected ? 0.2 : 0), radius: 5, y: 1)
            .contentShape(shape)
        }
        .buttonStyle(Pressable())
        .animation(.snappy(duration: 0.18), value: selected)
        .help("\(provider.name) · \(provider.subtitle) (\(provider.envVar))")
        .accessibilityLabel("\(provider.name)\(selected ? ", selected" : "")")
    }
}

/// One Permission Guard mode card (Off / Harmless / Intent-aligned).
private struct GateModeCard: View {
    let mode: GateModeInfo
    let selected: Bool
    let pick: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 11, style: .continuous)
        let tint = mode.tint
        Button(action: pick) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 5) {
                    Image(systemName: mode.symbol)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(selected ? tint : .secondary)
                    Text(mode.title)
                        .font(.system(size: 12, weight: .semibold))
                        .lineLimit(1)
                    Spacer(minLength: 2)
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 13, weight: selected ? .semibold : .regular))
                        .foregroundStyle(selected ? tint : Color.secondary.opacity(0.3))
                }
                Text(mode.detail)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(2, reservesSpace: true)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .background(tint.opacity(selected ? 0.14 : 0.04), in: shape)
            .overlay(shape.strokeBorder(tint.opacity(selected ? 0.55 : 0.12), lineWidth: selected ? 1 : 0.5))
            .shadow(color: tint.opacity(selected ? 0.18 : 0), radius: 5, y: 1)
            .contentShape(shape)
        }
        .buttonStyle(Pressable())
        .animation(.snappy(duration: 0.18), value: selected)
        .accessibilityLabel("\(mode.title) permission guard\(selected ? ", selected" : "")")
    }
}

/// Interactive per-harness permission gate hook chip.
private struct GateHookChip: View {
    let harness: String
    let installed: Bool
    let available: Bool
    let busy: Bool
    let toggle: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        let tint = installed ? Tone.done : Color.primary
        Button(action: toggle) {
            HStack(spacing: 6) {
                HarnessLogo(harness: harness, size: 18, tile: false)
                Text(harness)
                    .font(.system(size: 11.5, weight: installed ? .semibold : .regular))
                    .lineLimit(1)
                    .fixedSize()
                Image(systemName: installed ? "checkmark.circle.fill" : "circle.dashed")
                    .font(.system(size: 12))
                    .foregroundStyle(installed ? Tone.done : Color.secondary.opacity(0.5))
            }
            .padding(.horizontal, 9)
            .frame(height: 30)
            .background(tint.opacity(installed ? 0.11 : 0.04), in: shape)
            .overlay(shape.strokeBorder(tint.opacity(installed ? 0.35 : 0.1), lineWidth: 0.5))
            .opacity(installed || available ? 1 : 0.55)
            .contentShape(shape)
        }
        .buttonStyle(Pressable())
        .disabled(busy)
        .animation(.snappy(duration: 0.16), value: installed)
        .help(installed
              ? "\(harness) hook installed — click to remove"
              : (available ? "\(harness) hook not installed — click to install" : "\(harness) wasn't found on PATH — click to pre-install hook anyway"))
        .accessibilityLabel("\(harness) gate hook, \(installed ? "installed" : "not installed")")
    }
}

/// Ranked dry-run result card from `/api/candidates`.
private struct ProbeResultCard: View {
    let response: CandidatesResponse
    let dismiss: () -> Void

    private var threshold: Int { response.threshold ?? 6000 }
    private var ranked: [RankedInfo] { response.ranked ?? [] }
    private var isUnsure: Bool { response.decision?.decision == "choose" }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                StatusPill(
                    text: isUnsure ? "Would ask you" : "Would route",
                    symbol: isUnsure ? "questionmark.circle.fill" : "arrow.turn.down.right",
                    tone: isUnsure ? Tone.blocked : Tone.done
                )
                Spacer(minLength: 4)
                if let ms = response.ms {
                    Text("\(ms) ms")
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .help("Dismiss result")
            }

            if let label = response.decision?.label?.bare, !label.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text(label)
                        .font(.system(size: 12.5, weight: .semibold))
                        .lineLimit(2)
                    if let why = response.decision?.why, !why.isEmpty {
                        Text(why)
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                }
            } else if let why = response.decision?.why, !why.isEmpty {
                Text(why)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            }

            if !ranked.isEmpty {
                VStack(spacing: 5) {
                    ForEach(Array(ranked.prefix(4).enumerated()), id: \.offset) { idx, item in
                        let pct = min(100, max(0, item.bp / 100))
                        let above = item.bp >= threshold
                        HStack(spacing: 8) {
                            Image(systemName: actionSymbol(item.action.type))
                                .font(.system(size: 10.5))
                                .foregroundStyle(idx == 0 && above ? Tone.route : .secondary)
                                .frame(width: 14)
                            Text(item.label.bare)
                                .font(.system(size: 11.5, weight: idx == 0 ? .medium : .regular))
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Spacer(minLength: 6)
                            GeometryReader { g in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Color.primary.opacity(0.08))
                                    Capsule()
                                        .fill((idx == 0 && above ? Tone.route : Color.secondary).opacity(idx == 0 ? 0.85 : 0.45))
                                        .frame(width: max(2, g.size.width * CGFloat(pct) / 100))
                                }
                            }
                            .frame(width: 56, height: 5)
                            Text("\(pct)%")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(idx == 0 && above ? .primary : .secondary)
                                .monospacedDigit()
                                .frame(width: 32, alignment: .trailing)
                        }
                    }
                }
                .padding(.top, 2)
            }
        }
        .padding(10)
        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5))
        .transition(.surface())
    }

    private func actionSymbol(_ type: String) -> String {
        switch type {
        case "prompt": return "terminal"
        case "spawn": return "folder.badge.plus"
        case "resume": return "clock.arrow.circlepath"
        default: return "arrow.right"
        }
    }
}

/// One Permission Guard recent decision row, expandable to inspect full command & reason.
private struct GateDecisionRow: View {
    let event: GateEventInfo
    let expanded: Bool
    let toggle: () -> Void

    private var badge: (text: String, tone: Color) {
        let base: (String, Color) = {
            if event.source == "prompt" { return ("Needs review", Tone.route) }
            switch event.rawVerdict {
            case "redirect": return ("Redirected", Tone.route)
            case "approve": return ("Approved", Tone.done)
            case "defer": return ("Deferred", Tone.route)
            case "reject_hard": return ("Blocked", Tone.blocked)
            default: return ("Escalated", .secondary)
            }
        }()
        if event.shadow {
            return ("Shadow · \(base.0)", base.1 == .secondary ? .secondary : Tone.blocked)
        }
        return base
    }

    private var ago: String? {
        guard event.at >= 1_000_000_000_000 else { return nil }
        return Memory.relative(Date(timeIntervalSince1970: Double(event.at) / 1000))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .center, spacing: 7) {
                HarnessLogo(harness: event.harness, size: 17, tile: false)
                Text(badge.text)
                    .font(.system(size: 10, weight: .semibold))
                    .lineLimit(1)
                    .fixedSize()
                    .foregroundStyle(badge.tone)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(badge.tone.opacity(0.14), in: Capsule())
                if !expanded {
                    Text(event.command.isEmpty ? event.harness : event.command)
                        .font(.system(size: 11, design: .monospaced))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 4)
                HStack(spacing: 5) {
                    Text(event.source)
                        .font(.system(size: 9.5, weight: .medium, design: .monospaced))
                        .lineLimit(1)
                        .fixedSize()
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 4.5).padding(.vertical, 1)
                        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                    if let ms = event.jevMs {
                        Text("\(ms)ms")
                            .font(.system(size: 10, design: .monospaced))
                            .lineLimit(1)
                            .fixedSize()
                            .foregroundStyle(.tertiary)
                            .monospacedDigit()
                    }
                    if let ago {
                        Text(ago)
                            .font(.system(size: 10))
                            .lineLimit(1)
                            .fixedSize()
                            .foregroundStyle(.tertiary)
                    }
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(.tertiary)
                }
            }

            if expanded, !event.command.isEmpty {
                Text(event.command)
                    .font(.system(size: 11, design: .monospaced))
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            }

            if expanded {
                let metaParts = [
                    event.pane.isEmpty ? nil : event.pane,
                    event.cwd.flatMap { $0.isEmpty ? nil : ($0 as NSString).lastPathComponent },
                    event.session.flatMap { $0.isEmpty ? nil : String($0.prefix(12)) },
                ].compactMap { $0 }
                if !metaParts.isEmpty {
                    Text(metaParts.joined(separator: " · "))
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(.tertiary)
                        .textSelection(.enabled)
                }
            }

            if !event.reason.isEmpty {
                let reasonText = Text(event.reason)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(expanded ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, expanded ? 0 : 24)
                if expanded {
                    reasonText.textSelection(.enabled)
                } else {
                    reasonText
                }
            }
        }
        .padding(.horizontal, 9).padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(expanded ? 0.055 : 0.035), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Color.primary.opacity(expanded ? 0.14 : 0.07), lineWidth: 0.5))
        .contentShape(Rectangle())
        .onTapGesture(perform: toggle)
        .help(expanded ? "Click to collapse" : "Click to expand full command and reason")
    }
}

private struct MemoryCorrectionRow: View {
    let correction: Memory.Correction
    let remove: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("\u{201C}\(correction.text)\u{201D}")
                    .font(.system(size: 11.5, weight: .medium))
                    .lineLimit(2)
                Text("\(Text("Chose \(correction.chose)").foregroundStyle(Tone.done)) \(Text("instead of \(correction.jev)").foregroundStyle(.secondary))")
                    .font(.system(size: 10.5))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 6)
            Text(Memory.relative(correction.at))
                .font(.system(size: 10))
                .foregroundStyle(.tertiary)
            Button(action: remove) {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .help("Forget this correction")
        }
        .padding(.horizontal, 9).padding(.vertical, 7)
        .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}

private struct MemorySendRow: View {
    let send: Memory.Send
    let remove: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("\u{201C}\(send.text)\u{201D}")
                    .font(.system(size: 11.5))
                    .lineLimit(1)
                Text("→ \(send.target)")
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 6)
            Text(Memory.relative(send.at))
                .font(.system(size: 10))
                .foregroundStyle(.tertiary)
            Button(action: remove) {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .help("Remove from recent sends")
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
}
