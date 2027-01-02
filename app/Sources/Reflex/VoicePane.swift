import ReflexShared
import SwiftUI

// Settings › Voice & Control: machine-side Command Voice (default, local STT +
// speculative EarlyOpen + Tier-1 jev-fabric/gdp-wired/cua-driver live loops),
// automatic Reflex Microphone phone passthrough, Privacy Shield, and opt-in
// Duplex Live Call reusing Reflex's existing Gemini/OpenAI Keychain key.

private struct VoiceModeCard: Identifiable {
    let id: String
    let title: String
    let badge: String
    let detail: String
    let symbol: String
    let tint: Color

    static let all: [VoiceModeCard] = [
        VoiceModeCard(
            id: "command",
            title: "Command Voice",
            badge: "Default · $0 idle",
            detail: "On-device streaming speech with Benson-style speculative pre-warming, instant Tier-0 controls, bounded jev-fabric + gdp-wired loops, and automatic escalation to your Reflex agent.",
            symbol: "waveform.badge.mic",
            tint: Color(red: 0.36, green: 0.44, blue: 0.98)
        ),
        VoiceModeCard(
            id: "live_call",
            title: "Duplex Live Call",
            badge: "Opt-in · Reuses Decision Key",
            detail: "Full-duplex spoken conversation via Gemini Live or OpenAI Realtime. Replies stream back over desktop audio to your phone, with local VAD gating and auto-idle hangup.",
            symbol: "phone.connection.fill",
            tint: Tone.done
        ),
        VoiceModeCard(
            id: "off",
            title: "Off",
            badge: "CLI / Agent Only",
            detail: "Disables microphone listening on this machine while keeping `reflex cua do` available for coding agents.",
            symbol: "mic.slash.fill",
            tint: Color.secondary
        ),
    ]
}

private struct CompiledVoiceSkill: Identifiable {
    let id: String
    let title: String
    let tier: String
    let compiler: String
    let cleanRuns: Int
    let failures: Int
    let totalRuns: Int
    let proofSha256: String
    let triggers: [String]
    let allowedBins: [String]
    let allowedTools: [String]
}

struct VoicePane: View {
    @ObservedObject var engine = VoiceEngine.shared
    @ObservedObject var s = Settings.shared
    @ObservedObject var profiles = ProfilesModel.shared

    @State private var probeText = ""
    @State private var probing = false
    @State private var probeResult: VoiceProbeResult?
    @State private var companionModelDraft = ""
    @State private var excludedDraft = ""
    @State private var privacyExpanded = false
    @State private var budgetExpanded = false
    @State private var advancedExpanded = false
    @State private var skills: [CompiledVoiceSkill] = []
    @State private var ftlcAvailable = false
    @State private var loadingSkills = false
    @State private var expandedSkillId: String?
    @State private var expandedSkillSource: String = ""

    private var accent: Color { Color(red: 0.36, green: 0.44, blue: 0.98) }

    private var companionProfileChoices: [String] {
        var list = Profiles.choices(signedIn: profiles.signedIn)
        let current = engine.settings.companionHarness.trimmingCharacters(in: .whitespacesAndNewlines)
        if !current.isEmpty && !list.contains(current) {
            list.insert(current, at: 0)
        }
        return list
    }

    var body: some View {
        Form {
            Section { PaneHeader(pane: .voice) }

            liveHeroSection
            modeSection
            companionSection
            microphoneSection
            speculativeAndPrivacySection
            advancedHeaderSection
            if advancedExpanded {
                loopBudgetSection
                learnedSkillsSection
                testerSection
                activitySection
            }
        }
        .onAppear {
            engine.startPollingStatus()
            companionModelDraft = engine.settings.companionModel
            Task {
                await engine.refreshStatus()
                companionModelDraft = engine.settings.companionModel
                await refreshSkills()
            }
            if !profiles.loaded {
                Task { await profiles.load() }
            }
        }
        .onChange(of: engine.settings.companionModel) { _, next in
            if companionModelDraft != next {
                companionModelDraft = next
            }
        }
        .onDisappear {
            engine.stopPollingStatus()
        }
    }

    // MARK: 1. Live Status & Audio Meter Hero

    private var liveHeroSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .center, spacing: 12) {
                    ZStack {
                        Circle()
                            .fill(heroStatusColor.opacity(0.16))
                            .frame(width: 40, height: 40)
                        Image(systemName: heroStatusSymbol)
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(heroStatusColor)
                    }

                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(heroHeadline)
                                .font(.system(size: 13.5, weight: .semibold))
                            statusPill(
                                engine.micPassthroughActive ? "Phone Mic Live" : engine.activeInputName,
                                color: engine.micPassthroughActive ? Tone.done : .secondary
                            )
                        }
                        Text(heroSubtitle)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }

                    Spacer(minLength: 8)

                    HStack(spacing: 8) {
                        if engine.daemonPhase == "running_tier1" || engine.isLiveCallActive {
                            Button("Stop", role: .destructive) {
                                if engine.isLiveCallActive {
                                    engine.stopLiveCall()
                                }
                                Task { await engine.stopActiveWork() }
                            }
                            .controlSize(.small)
                        }

                        if engine.settings.mode == "live_call" {
                            Button(engine.isLiveCallActive ? "Hang Up" : "Start Live Call") {
                                engine.toggleLiveCall()
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(engine.isLiveCallActive ? Tone.blocked : Tone.done)
                            .disabled(!engine.liveCallAvailable && !engine.isLiveCallActive)
                        } else {
                            Button(engine.isListening ? "Pause Listening" : "Start Listening") {
                                engine.toggleListening()
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(engine.isListening ? Color(white: 0.35) : accent)
                            .disabled(!engine.settings.enabled || engine.settings.mode == "off")
                        }
                    }
                }

                // Live 12-bar audio level meter + partial transcript preview
                HStack(spacing: 12) {
                    HStack(alignment: .center, spacing: 3) {
                        ForEach(Array(engine.barLevels.enumerated()), id: \.offset) { _, lvl in
                            Capsule()
                                .fill(
                                    (engine.isListening || engine.isLiveCallActive)
                                        ? (engine.isLiveCallActive ? Tone.done : accent)
                                        : Color.secondary.opacity(0.25)
                                )
                                .frame(width: 3.5, height: max(4, CGFloat(lvl) * 24))
                                .animation(.easeOut(duration: 0.08), value: lvl)
                        }
                    }
                    .frame(height: 26)
                    .padding(.horizontal, 8)
                    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 7, style: .continuous))

                    VStack(alignment: .leading, spacing: 2) {
                        if !engine.liveTranscript.isEmpty {
                            Text("“\(engine.liveTranscript)”")
                                .font(.system(size: 12, weight: .medium))
                                .lineLimit(1)
                        } else if let goal = engine.activeGoal {
                            Text("Working: \(goal)")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(Tone.working)
                                .lineLimit(1)
                        } else {
                            Text(engine.isListening
                                 ? "Say “\(engine.settings.wakeWord.capitalized), open Linear” or any command…"
                                 : "Mic idle · Zero cloud tokens used while waiting")
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }

                        if let prewarm = engine.lastPrewarmTarget {
                            Text("Speculatively pre-warmed \(prewarm)")
                                .font(.system(size: 10.5))
                                .foregroundStyle(accent)
                        }
                    }
                    Spacer()
                }

                if let err = engine.statusError {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(Tone.blocked)
                            .font(.system(size: 11))
                        Text(err)
                            .font(.system(size: 11.5))
                            .foregroundStyle(Tone.blocked)
                    }
                }
            }
            .padding(.vertical, 4)
        }
    }

    // MARK: 2. Voice Mode

    private var modeSection: some View {
        Section {
            VStack(spacing: 8) {
                ForEach(VoiceModeCard.all) { card in
                    let selected = engine.settings.mode == card.id
                    let locked = card.id == "live_call" && !engine.liveCallAvailable
                    Button {
                        var next = engine.settings
                        next.mode = card.id
                        next.enabled = (card.id != "off")
                        Task { await engine.saveSettings(next) }
                    } label: {
                        HStack(alignment: .top, spacing: 11) {
                            IconTile(symbol: card.symbol, tint: selected ? card.tint : Color.secondary.opacity(0.45), size: 28)
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(card.title)
                                        .font(.system(size: 13, weight: .semibold))
                                        .foregroundStyle(.primary)
                                    statusPill(card.badge, color: selected ? card.tint : .secondary)
                                    Spacer()
                                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                        .font(.system(size: 15))
                                        .foregroundStyle(selected ? card.tint : Color.secondary.opacity(0.4))
                                }
                                Text(card.detail)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.leading)
                                    .fixedSize(horizontal: false, vertical: true)
                                if card.id == "live_call" {
                                    HStack(spacing: 5) {
                                        Circle()
                                            .fill(engine.liveCallAvailable ? Tone.done : Tone.working)
                                            .frame(width: 6, height: 6)
                                        Text(liveCallKeyHint)
                                            .font(.system(size: 11))
                                            .foregroundStyle(engine.liveCallAvailable ? Tone.done : .secondary)
                                    }
                                    .padding(.top, 2)
                                }
                            }
                        }
                        .padding(10)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(selected ? card.tint.opacity(0.08) : Color.primary.opacity(0.025))
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(selected ? card.tint.opacity(0.55) : Color.primary.opacity(0.07), lineWidth: selected ? 1.2 : 0.8)
                        )
                        .opacity(locked && !selected ? 0.78 : 1.0)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 2)
        } header: {
            Text("Voice Engine")
        } footer: {
            Text("Command Voice works with every decision provider configured in Settings › Routing (no extra BYOK). Duplex Live Call reuses your Gemini or OpenAI Keychain key automatically.")
        }
    }

    // MARK: 2b. Companion Agent & Profile

    private var companionSection: some View {
        let defaultSpec = s.harness.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "claude" : s.harness
        let desiredSpec = engine.effectiveCompanionSpec
        let desiredKind = Profiles.split(desiredSpec).kind
        let desiredModel = engine.settings.companionModel.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveModel = desiredModel.isEmpty ? s.model(for: desiredKind) : desiredModel
        let runningSpec = engine.companionHarness
        let runningModel = engine.companionModel
        let configDiffers = engine.companionPane != nil
            && ((!runningSpec.isEmpty && runningSpec != desiredSpec) || runningModel != effectiveModel)

        return Section {
            LabeledContent {
                Picker("", selection: binding(\.companionHarness)) {
                    Text("Default (\(defaultSpec))").tag("")
                    Divider()
                    ForEach(companionProfileChoices, id: \.self) { spec in
                        Text(spec).tag(spec)
                    }
                }
                .labelsHidden()
                .frame(width: 220)
            } label: {
                RowLabel(
                    "Companion profile",
                    "Dedicated harness & profile for voice/HUD conversations, independent of your default new-session profile. Reuses the live companion until closed."
                )
            }

            LabeledContent {
                HStack(spacing: 6) {
                    TextField("", text: $companionModelDraft, prompt: Text("Harness default (e.g. gemini-4-hydrogen)"))
                        .labelsHidden()
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12, design: .monospaced))
                        .frame(width: 220)
                        .onSubmit { saveCompanionModel() }
                    if companionModelDraft.trimmingCharacters(in: .whitespacesAndNewlines) != engine.settings.companionModel {
                        Button("Save") { saveCompanionModel() }
                            .controlSize(.small)
                    }
                }
            } label: {
                RowLabel(
                    "Companion model (optional)",
                    "Arbitrary `--model` name used ONLY for the Voice Companion session (does not change normal \(desiredKind) sessions)."
                )
            }

            HStack(spacing: 8) {
                Circle()
                    .fill(engine.companionPane != nil ? Tone.done : Color.secondary.opacity(0.4))
                    .frame(width: 7, height: 7)
                if let pane = engine.companionPane {
                    let modelTag = runningModel.isEmpty ? "" : " · \(runningModel)"
                    Text("Warm: \(runningSpec.isEmpty ? desiredSpec : runningSpec)\(modelTag) (\(pane))")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    if configDiffers {
                        let nextTag = effectiveModel.isEmpty ? desiredSpec : "\(desiredSpec) · \(effectiveModel)"
                        Text("→ \(nextTag) after close")
                            .font(.system(size: 11))
                            .foregroundStyle(.tertiary)
                            .lineLimit(1)
                    }
                } else {
                    let nextTag = effectiveModel.isEmpty ? desiredSpec : "\(desiredSpec) · \(effectiveModel)"
                    Text("Cold · next session will start as \(nextTag)")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                if let pane = engine.companionPane {
                    Button("Open Terminal") {
                        engine.openPaneInReflex(pane)
                    }
                    .controlSize(.small)
                    Button(configDiffers ? "Switch Now" : "Restart") {
                        engine.resetCompanionThread()
                    }
                    .controlSize(.small)
                    .tint(configDiffers ? accent : nil)
                } else {
                    Button("Warm Now") {
                        engine.warmCompanion()
                    }
                    .controlSize(.small)
                }
            }
        } header: {
            Text("Voice Companion")
        }
    }

    private func saveCompanionModel() {
        var next = engine.settings
        next.companionModel = companionModelDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { await engine.saveSettings(next) }
    }

    // MARK: 3. Microphone & Phone Passthrough

    private var microphoneSection: some View {
        Section {
            Toggle(isOn: binding(\.backgroundMode)) {
                RowLabel(
                    "Background Mode (keep your focus & cursor)",
                    "Drive native Mac apps via cua-driver background input and Ardia background tabs without stealing your front window, with a live Mini-PiP card under the HUD."
                )
            }

            Toggle(isOn: binding(\.showVirtualCursor)) {
                RowLabel(
                    "Show virtual agent cursor",
                    "Display Reflex's floating pointer overlay when cua-driver acts on native Mac apps while leaving your real mouse free."
                )
            }

            if engine.settings.showVirtualCursor {
                Toggle(isOn: binding(\.showCursorBadge)) {
                    RowLabel(
                        "Show session badge under virtual cursor",
                        "Label the floating virtual cursor with the active Reflex session."
                    )
                }
            }

            Toggle(isOn: $engine.showFloatingHUD) {
                RowLabel(
                    "Show floating Voice & Command HUD",
                    "Keep a compact top-center glass pill ready on screen for voice, live captions, text responses, and quick typed commands (adapts automatically to Light & Dark Mode)."
                )
            }

            LabeledContent {
                Picker("", selection: binding(\.pushToTalkKey)) {
                    ForEach(VoiceHotkey.allCases) { option in
                        Text(option.title).tag(option.rawValue)
                    }
                }
                .labelsHidden()
                .frame(width: 210)
            } label: {
                RowLabel(
                    "HUD shortcut",
                    "Global shortcut to open or toggle the floating Voice & Command HUD from any app (⌃⌃ avoids conflicts with Reflex's ⌥⌥ Ask bar)."
                )
            }

            LabeledContent {
                let badge = VoiceHotkey.resolve(engine.settings.pushToTalkKey).badge
                Button(badge.isEmpty ? "Open HUD" : "Open HUD (\(badge))") {
                    VoiceOverlayController.shared.openTyping()
                }
                .controlSize(.small)
            } label: {
                RowLabel(
                    "Quick text & steering bar",
                    "Trigger the HUD shortcut anywhere or click the floating pill to type a command, steer an active loop, or view replies."
                )
            }

            Toggle(isOn: binding(\.autoMicPassthrough)) {
                RowLabel(
                    "Auto-switch to Reflex Microphone on phone passthrough",
                    "When you enable Mic Passthrough on your phone in Desktops, Reflex automatically listens on the virtual passthrough input without changing macOS Sound Input."
                )
            }

            LabeledContent {
                HStack(spacing: 6) {
                    Circle()
                        .fill(engine.reflexMicInstalled ? Tone.done : Tone.working)
                        .frame(width: 7, height: 7)
                    Text(engine.reflexMicInstalled ? "Installed" : "Not installed")
                        .font(.system(size: 12))
                        .foregroundStyle(engine.reflexMicInstalled ? .primary : .secondary)
                }
            } label: {
                RowLabel(
                    "Reflex Microphone HAL Driver",
                    "Carries 48 kHz mono phone audio straight into this Mac for hands-free remote voice control."
                )
            }

            LabeledContent {
                TextField("", text: binding(\.wakeWord), prompt: Text("reflex"))
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 140)
            } label: {
                RowLabel(
                    "Wake word",
                    "Say “Hey \(engine.settings.wakeWord.capitalized)…” to address this machine; follow-ups stay open for the window below."
                )
            }

            LabeledContent {
                Stepper(
                    "\(engine.settings.openMicWindowSec)s",
                    value: binding(\.openMicWindowSec),
                    in: 10...600,
                    step: 15
                )
                .monospacedDigit()
            } label: {
                RowLabel(
                    "Open-mic follow-up window",
                    "Keep accepting follow-up commands without repeating the wake word after a spoken action."
                )
            }
        } header: {
            Text("Microphone & Phone Passthrough")
        }
    }

    // MARK: 4. Speculative Speed & Privacy Shield

    private var speculativeAndPrivacySection: some View {
        Section {
            LabeledContent {
                Picker("", selection: binding(\.actionSpeed)) {
                    Text("Deliberate").tag("deliberate")
                    Text("Default").tag("default")
                    Text("Fast").tag("fast")
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(width: 220)
            } label: {
                RowLabel(
                    "Action speed",
                    "Controls pacing between GUI actions and verification checks."
                )
            }

            Toggle(isOn: binding(\.addresseeFilter)) {
                RowLabel(
                    "Addressee filter",
                    "Ignore side-chatter & thinking aloud"
                )
            }

            Toggle(isOn: binding(\.screenShareMode)) {
                RowLabel(
                    "Screen-share privacy mode",
                    "Block browser history, passwords & DMs from opening"
                )
            }

            Toggle(isOn: binding(\.completionChime)) {
                RowLabel(
                    "Completion chime",
                    "Play soft chime when background work finishes"
                )
            }

            Toggle(isOn: binding(\.speculativePrewarm)) {
                RowLabel(
                    "Speculative EarlyOpen",
                    "Pre-launches or focuses mentioned apps and sites while you are still speaking, using cancellable jev-fabric speculative checks."
                )
            }

            Toggle(isOn: binding(\.confirmOutbound)) {
                RowLabel(
                    "Confirm outbound & destructive actions",
                    "Proven gdp-wired CuaLoopGuard hands control to Desktops/Feed before sending messages, deleting files, paying, or changing security settings."
                )
            }

            Toggle(isOn: binding(\.privacyShield)) {
                RowLabel(
                    "Local Privacy Shield & Secret Redaction",
                    "Blocks password managers and banking/vault browser tabs, and redacts API keys, JWTs, SSNs, and Luhn card numbers locally before any decision call."
                )
            }

            DisclosureRow(isExpanded: $privacyExpanded) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        TextField("", text: $excludedDraft, prompt: Text("Add app name (e.g. Signal, BankingApp)"))
                            .labelsHidden()
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { addExcludedApp() }
                        Button("Add") { addExcludedApp() }
                            .disabled(excludedDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    if engine.settings.excludedApps.isEmpty {
                        Text("Built-in protection always covers 1Password, Bitwarden, KeePassXC, Apple Passwords, Keychain Access, crypto wallets, and banking tabs.")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    } else {
                        FlowChips(items: engine.settings.excludedApps) { app in
                            var next = engine.settings
                            next.excludedApps.removeAll { $0 == app }
                            Task { await engine.saveSettings(next) }
                        }
                    }
                }
                .padding(.top, 4)
            } label: {
                RowLabel(
                    "Custom hidden apps",
                    engine.settings.excludedApps.isEmpty
                        ? "Built-in vaults & banking tabs active"
                        : "\(engine.settings.excludedApps.count) custom hidden \(engine.settings.excludedApps.count == 1 ? "app" : "apps")"
                )
            }
        } header: {
            Text("Speculative Speed & Privacy")
        }
    }

    // MARK: 5. Advanced & Learned Skills Disclosure

    private var advancedHeaderSection: some View {
        Section {
            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    advancedExpanded.toggle()
                }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: advancedExpanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 12)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Advanced & Learned Skills")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(.primary)
                        Text(advancedSummarySubtitle)
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if !skills.isEmpty {
                        statusPill("\(skills.count) C23", color: accent)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private var advancedSummarySubtitle: String {
        let l0Count = skills.filter { $0.tier == "l0" }.count
        let skillPart = skills.isEmpty
            ? "No distilled skills yet"
            : "\(skills.count) learned (\(l0Count) native L0)"
        return "\(skillPart) · \(engine.settings.loopMaxSteps)-step loop budget · Dry-run router & timeline"
    }

    // MARK: 5b. Tier-1 Long-Horizon CUA Loop Budgets

    private var loopBudgetSection: some View {
        Section {
            LabeledContent {
                HStack(spacing: 6) {
                    statusPill("cua-driver 0.91.1", color: accent)
                    statusPill("gdp-wired proven", color: Tone.done)
                }
            } label: {
                RowLabel(
                    "Tier-1 Loop Engine",
                    "Persistent cua-driver live + warm jev-fabric serve session bounded by kernel-checked CuaLoopFuel & CuaLoopGuard."
                )
            }

            DisclosureRow(isExpanded: $budgetExpanded) {
                VStack(spacing: 10) {
                    LabeledContent {
                        Stepper(
                            "\(engine.settings.loopMaxSteps) steps",
                            value: binding(\.loopMaxSteps),
                            in: 5...200,
                            step: 5
                        )
                        .monospacedDigit()
                    } label: {
                        RowLabel("Max steps per loop", "Hard fuel cap before escalating to a Reflex coding agent.")
                    }

                    LabeledContent {
                        Stepper(
                            "\(engine.settings.loopMaxUnchanged) ticks",
                            value: binding(\.loopMaxUnchanged),
                            in: 1...10
                        )
                        .monospacedDigit()
                    } label: {
                        RowLabel("Unchanged-screen loop breaker", "Consecutive ticks with no visible change before escalating.")
                    }

                    LabeledContent {
                        Picker("", selection: binding(\.loopTokenBudget)) {
                            Text("100k tokens").tag(100_000)
                            Text("500k tokens").tag(500_000)
                            Text("1M tokens").tag(1_000_000)
                            Text("2M tokens").tag(2_000_000)
                        }
                        .labelsHidden()
                        .frame(width: 140)
                    } label: {
                        RowLabel("Session decision token budget", "Shared jev-fabric serve reported-token cap.")
                    }

                    if engine.settings.mode == "live_call" || engine.liveCallAvailable {
                        LabeledContent {
                            Picker("", selection: binding(\.liveCallIdleSec)) {
                                Text("1 minute").tag(60)
                                Text("2 minutes").tag(120)
                                Text("5 minutes").tag(300)
                                Text("10 minutes").tag(600)
                            }
                            .labelsHidden()
                            .frame(width: 140)
                        } label: {
                            RowLabel("Live Call auto-hangup", "Disconnects Duplex Live Call after silence so audio tokens never leak.")
                        }
                    }
                }
                .padding(.top, 4)
            } label: {
                RowLabel(
                    "Loop fuel & safety budgets",
                    "\(engine.settings.loopMaxSteps) steps · \(engine.settings.loopMaxUnchanged) unchanged max · \(engine.settings.loopTokenBudget / 1000)k token cap"
                )
            }
        } header: {
            Text("Long-Horizon CUA Loop (jev-fabric + gdp-wired)")
        }
    }

    // MARK: 6. Interactive Dry-Run Tester

    private var testerSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    TextField(
                        "",
                        text: $probeText,
                        prompt: Text("Try a phrase: “open Linear”, “click Export”, “write a PR summary”")
                    )
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)
                    .onSubmit { runProbe() }
                    Button(probing ? "Testing…" : "Test Route") { runProbe() }
                        .disabled(probing || probeText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                HStack(spacing: 6) {
                    ForEach(["open Linear", "scroll down", "click the Export button", "write a reply to this PR", "stop"], id: \.self) { sample in
                        Button(sample) {
                            probeText = sample
                            runProbe()
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.mini)
                    }
                }

                if let res = probeResult {
                    HStack(spacing: 8) {
                        statusPill(tierLabel(res.tier), color: tierColor(res.tier))
                        Text(res.detail)
                            .font(.system(size: 11.5))
                            .foregroundStyle(.primary)
                        Spacer()
                        Text("\(res.ms) ms")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.secondary)
                    }
                    .padding(8)
                    .background(tierColor(res.tier).opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
            }
            .padding(.vertical, 2)
        } header: {
            Text("Dry-Run Voice Router")
        }
    }

    // MARK: 7. Live Activity Timeline

    private var activitySection: some View {
        Section {
            if engine.events.isEmpty {
                Text("No voice or Tier-1 CUA loop events yet. Start listening or run `reflex cua do \"...\"`.")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
            } else {
                ForEach(engine.events.prefix(10)) { ev in
                    HStack(spacing: 8) {
                        statusPill(tierLabel(ev.tier), color: tierColor(ev.tier))
                        Text(ev.summary)
                            .font(.system(size: 11.5))
                            .lineLimit(1)
                        Spacer()
                        Text("\(ev.ms) ms")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.tertiary)
                    }
                }
            }
        } header: {
            Text("Recent Voice & Loop Activity")
        }
    }

    // MARK: - Helpers

    private func binding<T>(_ keyPath: WritableKeyPath<VoiceDaemonSettings, T>) -> Binding<T> {
        Binding(
            get: { engine.settings[keyPath: keyPath] },
            set: { val in
                var next = engine.settings
                next[keyPath: keyPath] = val
                Task { await engine.saveSettings(next) }
            }
        )
    }

    private func addExcludedApp() {
        let trimmed = excludedDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var next = engine.settings
        if !next.excludedApps.contains(where: { $0.caseInsensitiveCompare(trimmed) == .orderedSame }) {
            next.excludedApps.append(trimmed)
        }
        excludedDraft = ""
        Task { await engine.saveSettings(next) }
    }

    private func runProbe() {
        let text = probeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        probing = true
        Task {
            probeResult = await engine.probeUtterance(text)
            probing = false
        }
    }

    // MARK: Learned Skills (C23 + FTLC + gdp-wired)

    private var learnedSkillsSection: some View {
        Section {
            HStack(spacing: 8) {
                Text(ftlcAvailable ? "FTLC C23 + gdp-wired compiler active" : "Clang C23 + gdp-wired fallback active")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    Task { await refreshSkills() }
                } label: {
                    if loadingSkills {
                        ProgressView().controlSize(.mini)
                    } else {
                        Label("Refresh", systemImage: "arrow.clockwise")
                            .font(.system(size: 11.5))
                    }
                }
                .controlSize(.small)
            }

            if skills.isEmpty {
                Text("No distilled skills yet. Commands handled by your Voice Companion (like “open Ardia and create a new tab”) are automatically compiled into Seatbelt-sandboxed C23 skills, confirmed at L1, and promoted to native ~5 ms L0 after 3 clean runs.")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ForEach(skills) { sk in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 8) {
                            statusPill(
                                sk.tier == "l0" ? "L0 · Native" : (sk.tier == "quarantined" ? "Quarantined" : "L1 · \(sk.cleanRuns)/3"),
                                color: sk.tier == "l0" ? Tone.done : (sk.tier == "quarantined" ? Tone.blocked : accent)
                            )
                            Text(sk.title)
                                .font(.system(size: 12.5, weight: .medium))
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            Text(sk.compiler)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.tertiary)
                            Button(expandedSkillId == sk.id ? "Hide C23" : "Source") {
                                Task { await toggleSkillSource(sk.id) }
                            }
                            .controlSize(.mini)
                            if sk.tier == "quarantined" || sk.failures > 0 {
                                Button("Heal") {
                                    Task { await performSkillAction("heal", id: sk.id) }
                                }
                                .controlSize(.mini)
                                .help("Run Heuristic Learning repair via Voice Companion (gdp-wired + ftlc --facts gated)")
                            }
                            if sk.tier != "l0" {
                                Button("Promote") {
                                    Task { await performSkillAction("promote", id: sk.id) }
                                }
                                .controlSize(.mini)
                            } else {
                                Button("Demote") {
                                    Task { await performSkillAction("demote", id: sk.id) }
                                }
                                .controlSize(.mini)
                            }
                            Button(role: .destructive) {
                                Task { await performSkillAction("delete", id: sk.id) }
                            } label: {
                                Image(systemName: "trash")
                                    .font(.system(size: 10.5))
                            }
                            .buttonStyle(.borderless)
                        }

                        HStack(spacing: 10) {
                            if let firstTrigger = sk.triggers.first {
                                Text("“\(firstTrigger)”")
                                    .font(.system(size: 11))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            if !sk.allowedBins.isEmpty {
                                Text("bins: \(sk.allowedBins.joined(separator: ", "))")
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .foregroundStyle(.tertiary)
                            }
                            if !sk.proofSha256.isEmpty {
                                Text("proof: \(String(sk.proofSha256.prefix(10)))")
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .foregroundStyle(.tertiary)
                            }
                            Spacer()
                            Text("\(sk.totalRuns) runs")
                                .font(.system(size: 10.5))
                                .foregroundStyle(.tertiary)
                        }

                        if expandedSkillId == sk.id && !expandedSkillSource.isEmpty {
                            ScrollView(.horizontal, showsIndicators: true) {
                                Text(expandedSkillSource)
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .textSelection(.enabled)
                                    .padding(8)
                            }
                            .frame(maxHeight: 180)
                            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
                        }
                    }
                    .padding(.vertical, 3)
                }
            }
        } header: {
            Text("Learned Skills (C23 + FTLC + gdp-wired)")
        }
    }

    private func refreshSkills() async {
        loadingSkills = true
        defer { loadingSkills = false }
        let req = Client.local.request("/api/voice/skills", timeout: 6)
        guard let (data, _) = try? await Client.local.session.data(for: req),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return
        }
        ftlcAvailable = obj["ftlcAvailable"] as? Bool ?? false
        let raw = obj["skills"] as? [[String: Any]] ?? []
        skills = raw.compactMap { d in
            guard let id = d["id"] as? String, !id.isEmpty else { return nil }
            return CompiledVoiceSkill(
                id: id,
                title: d["title"] as? String ?? id,
                tier: d["tier"] as? String ?? "l1",
                compiler: d["compiler"] as? String ?? "ftlc-c23",
                cleanRuns: d["cleanRuns"] as? Int ?? 0,
                failures: d["failures"] as? Int ?? 0,
                totalRuns: d["totalRuns"] as? Int ?? 0,
                proofSha256: d["proofSha256"] as? String ?? "",
                triggers: d["triggers"] as? [String] ?? [],
                allowedBins: d["allowedBins"] as? [String] ?? [],
                allowedTools: d["allowedTools"] as? [String] ?? []
            )
        }
    }

    private func toggleSkillSource(_ id: String) async {
        if expandedSkillId == id {
            expandedSkillId = nil
            expandedSkillSource = ""
            return
        }
        let req = Client.local.request("/api/voice/skills/action", body: ["op": "source", "id": id], timeout: 6)
        guard let (data, _) = try? await Client.local.session.data(for: req),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let src = obj["source"] as? String else {
            return
        }
        expandedSkillId = id
        expandedSkillSource = src
    }

    private func performSkillAction(_ op: String, id: String) async {
        let req = Client.local.request("/api/voice/skills/action", body: ["op": op, "id": id], timeout: 8)
        _ = try? await Client.local.session.data(for: req)
        if op == "delete" && expandedSkillId == id {
            expandedSkillId = nil
            expandedSkillSource = ""
        }
        await refreshSkills()
    }

    private var heroStatusColor: Color {
        if engine.isLiveCallActive { return Tone.done }
        if engine.daemonPhase == "running_tier1" { return Tone.working }
        if engine.isListening { return accent }
        return Color.secondary
    }

    private var heroStatusSymbol: String {
        if engine.isLiveCallActive { return "phone.connection.fill" }
        if engine.daemonPhase == "running_tier1" { return "bolt.horizontal.circle.fill" }
        if engine.isListening { return "waveform" }
        return "mic.fill"
    }

    private var heroHeadline: String {
        if engine.isLiveCallActive { return "Duplex Live Call Active" }
        if engine.daemonPhase == "running_tier1" { return "Running Tier-1 CUA Loop" }
        if engine.isListening { return "Command Voice Listening" }
        return "Voice Control Standby"
    }

    private var heroSubtitle: String {
        if engine.isLiveCallActive {
            return "Streaming full-duplex audio via \(engine.liveCallProvider?.capitalized ?? "Live") · Auto-hangup after \(engine.settings.liveCallIdleSec)s idle"
        }
        if engine.micPassthroughActive {
            return "Receiving live 48 kHz phone audio over Reflex Microphone · Speculative EarlyOpen \(engine.settings.speculativePrewarm ? "on" : "off")"
        }
        return "Decision provider: \(engine.decisionProvider) · \(engine.hasDecisionKey ? "Ready" : "Configure key in Settings › Routing")"
    }

    private var liveCallKeyHint: String {
        if let p = engine.liveCallProvider, engine.liveCallAvailable {
            return "Unlocked via your saved \(p.capitalized) key in Settings › Routing"
        }
        return "Select Gemini Decision or OpenAI Decisions + save key in Settings › Routing to unlock"
    }

    private func tierLabel(_ tier: String) -> String {
        switch tier {
        case "tier0": return "Tier 0 · Local"
        case "skill_l0": return "L0 · C23 Skill"
        case "skill_l1": return "L1 · C23 Skill"
        case "tier1": return "Tier 1 · Loop"
        case "tier2": return "Tier 2 · Agent"
        case "clarify": return "Clarify"
        case "agenda_preview": return "Agenda"
        case "blocked": return "Blocked"
        case "ignored": return "Ignored"
        case "abort": return "Abort"
        default: return tier.capitalized
        }
    }

    private func tierColor(_ tier: String) -> Color {
        switch tier {
        case "tier0", "skill_l0": return Tone.done
        case "skill_l1", "tier1", "agenda_preview": return accent
        case "tier2": return Tone.route
        case "clarify": return Tone.working
        case "abort", "blocked": return Tone.blocked
        default: return .secondary
        }
    }

    private func statusPill(_ text: String, color: Color) -> some View {
        Text(text)
            .font(.system(size: 10.5, weight: .medium))
            .foregroundStyle(color)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(color.opacity(0.12), in: Capsule())
    }
}

private struct FlowChips: View {
    let items: [String]
    let onRemove: (String) -> Void

    var body: some View {
        HStack(spacing: 6) {
            ForEach(items, id: \.self) { item in
                HStack(spacing: 4) {
                    Text(item)
                        .font(.system(size: 11))
                    Button {
                        onRemove(item)
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 10))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Color.primary.opacity(0.06), in: Capsule())
            }
        }
    }
}
