import AppKit
import Combine
import ReflexShared
import SwiftUI

// Unified, connected floating Voice & Companion HUD adapted natively into
// Reflex's Meniscus Light & Dark theme (`raySurface`), featuring Reflex's
// animated lazy-bot pebble mascot across all 6 Benson-inspired pill states:
//   1. Idle ("Ask Reflex…")
//   2. Listening (centered live audio waveform)
//   3. Thinking (eyes glancing up-right + circular ■ stop)
//   4. Acting ("Opening Mail", "Clicking Export" + circular ■ stop)
//   5. Waiting for you (warm amber pill tint + circular ■ stop)
//   6. Muted ("Muted  ⌥M" + sleepy closed eyes + mic.slash)
//
// Geometry:
// - ONE continuous Meniscus glass surface (`cornerRadius: 21`, exact pill at
//   `42pt` tall) that widens smoothly when typing and unfolds downward below a
//   `0.5pt` hairline divider ONLY when there is something to read or decide.

private enum HUDLayout {
    static let maxSurfaceWidth: CGFloat = 436
    static let shadowPadX: CGFloat = 44
    /// Fixed panel width so `NSPanel.frame.origin.x` never shifts horizontally
    /// when the pill widens/narrows — eliminating the AppKit-vs-SwiftUI frame
    /// desync that made the pill jump left before expanding rightwards.
    static let panelWidth: CGFloat = maxSurfaceWidth + shadowPadX * 2
    static let shadowPadTop: CGFloat = 12
    static let shadowPadBottom: CGFloat = 44
    static let headerHeight: CGFloat = 42
    static let cornerRadius: CGFloat = 21
}

private enum PebbleMood: Equatable {
    case idle, listening, thinking, acting, waiting, muted
}

@MainActor
final class VoiceOverlayState: ObservableObject {
    @Published var isTyping = false
    @Published var inputText = ""
    @Published var focusTrigger = 0
    @Published var measuredSize = CGSize(width: HUDLayout.panelWidth, height: 98)

    private var history: [String] = []
    private var historyIndex: Int?
    private var draftBeforeHistory = ""

    func recordHistory(_ command: String) {
        let clean = command.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        if history.last != clean {
            history.append(clean)
            if history.count > 30 { history.removeFirst() }
        }
        historyIndex = nil
        draftBeforeHistory = ""
    }

    func navigateHistoryUp() {
        guard !history.isEmpty else { return }
        if let idx = historyIndex {
            historyIndex = max(0, idx - 1)
        } else {
            draftBeforeHistory = inputText
            historyIndex = history.count - 1
        }
        if let idx = historyIndex { inputText = history[idx] }
    }

    func navigateHistoryDown() {
        guard let idx = historyIndex else { return }
        if idx + 1 < history.count {
            historyIndex = idx + 1
            inputText = history[idx + 1]
        } else {
            historyIndex = nil
            inputText = draftBeforeHistory
        }
    }
}

@MainActor
final class VoiceOverlayController {
    static let shared = VoiceOverlayController()

    private let state = VoiceOverlayState()
    private let engine = VoiceEngine.shared
    private var panel: KeyPanel?
    private var bag = Set<AnyCancellable>()
    private var hotkeyMonitors: [Any] = []
    private var started = false
    private var typingOpenedAt = Date.distantPast
    private var installedHotkey: VoiceHotkey = .doubleControl
    private var lastModifierTap: TimeInterval = 0
    private var trackedModifierDown = false
    private var modifierTapDirty = false
    private let doubleTapWindow: TimeInterval = 0.35
    private var lastGlobalEscAt: TimeInterval = 0
    private var tier1MouseOrigin: NSPoint?
    private var lastFittedHeight: CGFloat = 0
    private var lastFittedScreen: CGRect = .zero

    private init() {}

    func start() {
        guard !started else { return }
        started = true
        engine.startPollingStatus()
        installHotkey()

        engine.$settings
            .map { VoiceHotkey.resolve($0.pushToTalkKey) }
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.restartHotkey()
            }
            .store(in: &bag)

        // Observe all triggers that affect HUD visibility, state, or size.
        Publishers.MergeMany([
            engine.$settings.map { _ in () }.eraseToAnyPublisher(),
            engine.$isListening.map { _ in () }.eraseToAnyPublisher(),
            engine.$isMuted.map { _ in () }.eraseToAnyPublisher(),
            engine.$isLiveCallActive.map { _ in () }.eraseToAnyPublisher(),
            engine.$daemonPhase.map { _ in () }.eraseToAnyPublisher(),
            engine.$activeAction.map { _ in () }.eraseToAnyPublisher(),
            engine.$micPassthroughActive.map { _ in () }.eraseToAnyPublisher(),
            engine.$liveTranscript.map { _ in () }.eraseToAnyPublisher(),
            engine.$lastPrewarmTarget.map { _ in () }.eraseToAnyPublisher(),
            engine.$statusError.map { _ in () }.eraseToAnyPublisher(),
            engine.$isRunningCommand.map { _ in () }.eraseToAnyPublisher(),
            engine.$backgroundPreview.map { _ in () }.eraseToAnyPublisher(),
            engine.$hudResponse.map { _ in () }.eraseToAnyPublisher(),
            engine.$pendingHandoff.map { _ in () }.eraseToAnyPublisher(),
            engine.$agentReply.map { _ in () }.eraseToAnyPublisher(),
            engine.$hudCard.map { _ in () }.eraseToAnyPublisher(),
            engine.$hudPrompt.map { _ in () }.eraseToAnyPublisher(),
            engine.$agenda.map { _ in () }.eraseToAnyPublisher(),
            engine.$pendingClarification.map { _ in () }.eraseToAnyPublisher(),
            engine.$ignoredWhisper.map { _ in () }.eraseToAnyPublisher(),
            engine.$lastUserFollowUp.map { _ in () }.eraseToAnyPublisher(),
            engine.$hudStatusLine.map { _ in () }.eraseToAnyPublisher(),
            engine.$showFloatingHUD.map { _ in () }.eraseToAnyPublisher(),
            state.$isTyping.map { _ in () }.eraseToAnyPublisher(),
            state.$measuredSize.map { _ in () }.eraseToAnyPublisher(),
        ])
        .receive(on: DispatchQueue.main)
        .sink { [weak self] _ in
            self?.syncPanel()
        }
        .store(in: &bag)

        NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.fitPanel() }
            .store(in: &bag)

        syncPanel()
    }

    func restartHotkey() {
        hotkeyMonitors.forEach { NSEvent.removeMonitor($0) }
        hotkeyMonitors.removeAll()
        lastModifierTap = 0
        trackedModifierDown = false
        modifierTapDirty = false
        installHotkey()
    }

    /// Global voice hotkey handler: turns on the microphone (showing the HUD) on
    /// press, and stops/commits (or closes typing) on a second press. Never fires
    /// automatically on launch — strictly user-initiated.
    func toggleVoiceHotkey() {
        if state.isTyping {
            closeTyping()
            return
        }
        if engine.settings.mode == "live_call" {
            if engine.isLiveCallActive {
                engine.stopLiveCall()
            } else {
                engine.showFloatingHUD = true
                syncPanel()
                engine.startLiveCall()
            }
            return
        }
        if engine.isListening {
            engine.stopListeningAndCommit()
        } else {
            engine.showFloatingHUD = true
            syncPanel()
            engine.startListening(fromHotkey: true)
        }
    }

    func toggleTyping() {
        if state.isTyping {
            closeTyping()
        } else {
            openTyping()
        }
    }

    func openTyping() {
        // Non-destructive voice -> typing switch: pause mic ONLY if the user isn't
        // mid-agenda, and keep any open reply/agenda intact below the input bar.
        if engine.isListening && !engine.isAgendaIntakeActive {
            engine.stopListening()
        }
        typingOpenedAt = Date()
        engine.triggerAmbientCapture()
        engine.showFloatingHUD = true
        state.isTyping = true
        state.focusTrigger += 1
        syncPanel()
        if let p = panel {
            p.keyable = true
            p.becomesKeyOnlyIfNeeded = false
            p.sharingType = .readOnly
            p.orderFrontRegardless()
            p.makeKeyAndOrderFront(nil)
            DispatchQueue.main.async { [weak self, weak p] in
                guard let self, let p, self.state.isTyping else { return }
                if !p.isKeyWindow {
                    p.orderFrontRegardless()
                    p.makeKeyAndOrderFront(nil)
                }
                self.state.focusTrigger += 1
            }
        }
    }

    func closeTyping() {
        guard state.isTyping else { return }
        state.isTyping = false
        state.inputText = ""
        if let p = panel {
            p.keyable = false
            p.sharingType = .readOnly
            if p.isKeyWindow { p.resignKey() }
        }
        syncPanel()
    }

    func hideHUD() {
        state.isTyping = false
        state.inputText = ""
        engine.dismissHUDResponse()
        engine.dismissHandoff()
        engine.closeHUDCard()
        engine.dismissAgentReply()
        if engine.hudPrompt != nil { engine.dismissHUDPrompt() }
        if engine.isListening { engine.stopListening() }
        engine.setMuted(false)
        engine.showFloatingHUD = false
        if let p = panel {
            p.keyable = false
            p.sharingType = .readOnly
            if p.isKeyWindow { p.resignKey() }
            if p.isVisible { Panels.fadeOut(p) }
        }
    }

    func submitTyped() {
        let text = state.inputText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            closeTyping()
            return
        }
        state.recordHistory(text)
        state.inputText = ""
        closeTyping()
        engine.submitCommand(text, addressed: true, ptt: true)
    }

    private var hasVisibleAgentReply: Bool {
        guard let reply = engine.agentReply else { return false }
        return !reply.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var hasActiveAgendaStrip: Bool {
        guard let agenda = engine.agenda else { return false }
        if agenda.intakeActive { return true }
        guard agenda.itemCount > 0 else { return false }
        let working = engine.isRunningCommand
            || (engine.daemonPhase != "idle" && engine.daemonPhase != "live_call")
        if working { return true }
        return agenda.items.contains {
            let st = $0.status.lowercased()
            return st == "running" || st == "in_progress" || st == "preview" || st == "previewing" || st == "awaiting_confirmation"
        }
    }

    private var shouldShowPanel: Bool {
        if state.isTyping { return true }
        let voiceEnabled = engine.settings.enabled && engine.settings.mode != "off"
        let hasLiveActivity = engine.isListening
            || engine.isMuted
            || engine.isLiveCallActive
            || engine.isRunningCommand
            || engine.daemonPhase != "idle"
            || !engine.liveTranscript.isEmpty
            || engine.lastPrewarmTarget != nil
            || engine.statusError != nil
            || engine.hudResponse != nil
            || engine.pendingHandoff != nil
            || hasVisibleAgentReply
            || engine.hudCard != nil
            || engine.hudPrompt != nil
            || engine.pendingClarification != nil
            || engine.ignoredWhisper != nil
            || engine.lastUserFollowUp != nil
            || hasActiveAgendaStrip
            || engine.hudStatusLine != nil
        if hasLiveActivity { return true }
        return voiceEnabled && engine.showFloatingHUD
    }

    private func ensurePanel() -> KeyPanel {
        if let panel { return panel }
        let root = VoiceOverlayView(
            engine: engine,
            state: state,
            onOpenTyping: { [weak self] in self?.openTyping() },
            onCloseTyping: { [weak self] in self?.closeTyping() },
            onHideHUD: { [weak self] in self?.hideHUD() },
            onSubmit: { [weak self] in self?.submitTyped() }
        )
        let p = Panels.floating(root, size: minimumSizeForState(), key: false)
        p.level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1)
        p.onEscape = { [weak self] in
            guard let self else { return }
            if self.state.isTyping {
                self.closeTyping()
            } else if self.engine.isRunningCommand || self.engine.daemonPhase != "idle" {
                self.engine.stopActiveAction()
            } else if self.engine.hudPrompt != nil {
                self.engine.dismissHUDPrompt()
            } else if self.engine.pendingClarification != nil {
                self.engine.dismissClarification()
            } else if self.engine.hudCard != nil {
                self.engine.closeHUDCard()
            } else if self.engine.agentReply != nil {
                self.engine.dismissAgentReply()
            } else {
                self.engine.dismissHUDResponse()
                self.engine.dismissHandoff()
            }
        }
        p.onResign = { [weak self] in
            guard let self, self.state.isTyping else { return }
            if Date().timeIntervalSince(self.typingOpenedAt) < 0.25 { return }
            self.closeTyping()
        }
        p.onKeyDown = { [weak self] event in
            guard let self, self.state.isTyping else { return false }
            if event.keyCode == 126 { // Up Arrow -> history up
                self.state.navigateHistoryUp()
                return true
            }
            if event.keyCode == 125 { // Down Arrow -> history down
                self.state.navigateHistoryDown()
                return true
            }
            return false
        }
        panel = p
        return p
    }

    private func minimumSizeForState() -> NSSize {
        let isWorking = engine.isRunningCommand || (engine.daemonPhase != "idle" && engine.daemonPhase != "live_call")
        let hasCaption = !engine.liveTranscript.isEmpty || engine.lastPrewarmTarget != nil
        let hasPiP = isWorking && !state.isTyping && engine.backgroundPreview != nil

        var bodyH: CGFloat = 0
        if engine.statusError != nil {
            bodyH += 40
        }
        if engine.ignoredWhisper != nil {
            bodyH += 34
        }
        if engine.lastUserFollowUp != nil && hasVisibleAgentReply {
            bodyH += 30
        }
        if hasCaption && (hasVisibleAgentReply || engine.hudPrompt != nil || engine.pendingHandoff != nil || engine.hudCard != nil) {
            bodyH += 44
        }
        if engine.pendingClarification != nil {
            bodyH += 36
        }
        if hasActiveAgendaStrip, let agenda = engine.agenda {
            let visibleRows = min(5, agenda.items.count)
            bodyH += 36 + CGFloat(visibleRows) * 24 + (agenda.itemCount > 5 ? 18 : 0)
        }
        if engine.hudPrompt != nil {
            bodyH += 128
        } else if engine.pendingHandoff != nil {
            bodyH += 132
        } else if engine.hudCard != nil {
            bodyH += 108
        } else if hasVisibleAgentReply {
            bodyH += 148
        } else if hasCaption {
            bodyH += 60
        } else if hasPiP {
            bodyH += 152
        } else if engine.hudResponse != nil {
            bodyH += 108
        }

        let contentH = HUDLayout.headerHeight + bodyH
        return NSSize(
            width: HUDLayout.panelWidth,
            height: contentH + HUDLayout.shadowPadTop + HUDLayout.shadowPadBottom
        )
    }

    private func syncPanel() {
        guard shouldShowPanel else {
            if let p = panel, p.isVisible {
                Panels.fadeOut(p)
            }
            return
        }
        let p = ensurePanel()
        p.keyable = state.isTyping
        p.sharingType = .readOnly
        fitPanel()
        if !p.isVisible {
            p.alphaValue = 1
            if state.isTyping {
                p.makeKeyAndOrderFront(nil)
            } else {
                p.orderFrontRegardless()
            }
        } else if state.isTyping && !p.isKeyWindow {
            p.makeKeyAndOrderFront(nil)
        }
    }

    private func fitPanel() {
        guard let p = panel else { return }
        let screen = NSScreen.main?.visibleFrame ?? Panels.screen
        let minSz = minimumSizeForState()
        let h = min(480, max(minSz.height, state.measuredSize.height)).rounded()
        if abs(h - lastFittedHeight) < 1 && screen == lastFittedScreen && p.isVisible {
            return
        }
        lastFittedHeight = h
        lastFittedScreen = screen
        let top = screen.maxY
        Panels.fit(p, to: NSSize(width: HUDLayout.panelWidth, height: h), top: top, midX: screen.midX)
    }

    private func installHotkey() {
        // Dedicated Option+M mute toggle (mirrors Benson's ⌥M mute state).
        let muteHandler: (NSEvent) -> Bool = { [weak self] e in
            guard let self, e.type == .keyDown, !e.isARepeat else { return false }
            let mods = e.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if e.keyCode == 46 && mods == .option { // 'M'
                let enabled = self.engine.settings.enabled && self.engine.settings.mode != "off"
                guard enabled && (self.engine.showFloatingHUD || self.engine.isListening || self.engine.isMuted) else {
                    return false
                }
                Task { @MainActor [weak self] in
                    self?.engine.toggleMute()
                }
                return true
            }
            return false
        }
        if let gm = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { e in _ = muteHandler(e) }) {
            hotkeyMonitors.append(gm)
        }
        if let lm = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { e in
            muteHandler(e) ? nil : e
        }) {
            hotkeyMonitors.append(lm)
        }

        // Global Skydive-style Double-Esc panic stop from ANY frontmost app
        // while Reflex is actively working (no HUD focus required!).
        if let escMon = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { [weak self] e in
            guard let self, e.keyCode == 53, !e.isARepeat else { return }
            let now = ProcessInfo.processInfo.systemUptime
            Task { @MainActor [weak self] in
                guard let self else { return }
                let working = self.engine.isRunningCommand || (self.engine.daemonPhase != "idle" && self.engine.daemonPhase != "live_call")
                guard working else { self.lastGlobalEscAt = 0; return }
                if now - self.lastGlobalEscAt <= 0.42 {
                    self.lastGlobalEscAt = 0
                    self.engine.stopActiveAction()
                } else {
                    self.lastGlobalEscAt = now
                }
            }
        }) {
            hotkeyMonitors.append(escMon)
        }

        // Zero-friction Skydive physical mouse takeover: if a Tier-1 autonomous
        // GUI loop is running and the human deliberately moves their physical
        // mouse (>120pt) or clicks outside the HUD, yield control immediately.
        if let mouseMon = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDown], handler: { [weak self] e in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.engine.daemonPhase == "running_tier1" else {
                    self.tier1MouseOrigin = nil
                    return
                }
                let pt = NSEvent.mouseLocation
                if let p = self.panel, p.isVisible, p.frame.contains(pt) { return }
                if e.type == .leftMouseDown {
                    self.tier1MouseOrigin = nil
                    self.engine.stopActiveAction()
                    return
                }
                if let origin = self.tier1MouseOrigin {
                    let dist = hypot(pt.x - origin.x, pt.y - origin.y)
                    if dist >= 120 {
                        self.tier1MouseOrigin = nil
                        self.engine.stopActiveAction()
                    }
                } else {
                    self.tier1MouseOrigin = pt
                }
            }
        }) {
            hotkeyMonitors.append(mouseMon)
        }

        let hotkey = VoiceHotkey.resolve(engine.settings.pushToTalkKey)
        installedHotkey = hotkey
        guard hotkey != .off else { return }

        switch hotkey {
        case .doubleControl, .doubleCommand:
            let targetMod: NSEvent.ModifierFlags = hotkey == .doubleControl ? .control : .command
            let onFlags: (NSEvent) -> Void = { [weak self] e in
                Task { @MainActor [weak self] in
                    self?.handleDoubleTapFlags(e, target: targetMod)
                }
            }
            let onOtherKey: (NSEvent) -> Void = { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.modifierTapDirty = true
                    self?.lastModifierTap = 0
                }
            }
            if let g = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged, handler: onFlags) {
                hotkeyMonitors.append(g)
            }
            if let gk = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: onOtherKey) {
                hotkeyMonitors.append(gk)
            }
            if let l = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged, handler: { e in
                onFlags(e); return e
            }) {
                hotkeyMonitors.append(l)
            }
            if let lk = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { e in
                onOtherKey(e); return e
            }) {
                hotkeyMonitors.append(lk)
            }

        case .optionSpace, .controlSpace:
            let targetMod: NSEvent.ModifierFlags = hotkey == .optionSpace ? .option : .control
            let handler: (NSEvent) -> Bool = { [weak self] e in
                guard let self, e.type == .keyDown, !e.isARepeat else { return false }
                let mods = e.modifierFlags.intersection(.deviceIndependentFlagsMask)
                if e.keyCode == 49 && mods == targetMod {
                    Task { @MainActor [weak self] in
                        self?.toggleVoiceHotkey()
                    }
                    return true
                }
                return false
            }
            if let g = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { e in _ = handler(e) }) {
                hotkeyMonitors.append(g)
            }
            if let l = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { e in
                handler(e) ? nil : e
            }) {
                hotkeyMonitors.append(l)
            }

        case .off:
            break
        }
    }

    private func handleDoubleTapFlags(_ e: NSEvent, target: NSEvent.ModifierFlags) {
        let mods = e.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let onlyTarget = mods == target
        if onlyTarget && !trackedModifierDown {
            trackedModifierDown = true
            modifierTapDirty = false
        } else if mods.isEmpty && trackedModifierDown {
            trackedModifierDown = false
            guard !modifierTapDirty else { lastModifierTap = 0; return }
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastModifierTap < doubleTapWindow {
                lastModifierTap = 0
                toggleVoiceHotkey()
            } else {
                lastModifierTap = now
            }
        } else if !mods.isEmpty && !onlyTarget {
            modifierTapDirty = true
            lastModifierTap = 0
        }
    }
}

// MARK: - Unified Connected Meniscus Surface (6 Expressive Reflex States)

private struct VoiceOverlayView: View {
    @ObservedObject var engine: VoiceEngine
    @ObservedObject var state: VoiceOverlayState
    var onOpenTyping: () -> Void
    var onCloseTyping: () -> Void
    var onHideHUD: () -> Void
    var onSubmit: () -> Void

    @Environment(\.colorScheme) private var scheme

    private enum HeaderMode: Equatable {
        case idle, listening, thinking, acting, waiting, muted, typing
    }

    private enum BodyKind: Equatable {
        case none
        case prompt(String)
        case handoff(UUID)
        case card(String)
        case reply(String)
        case caption
        case pip
        case response(UUID)
    }

    private var isWorking: Bool {
        engine.isRunningCommand
            || (engine.daemonPhase != "idle" && engine.daemonPhase != "live_call")
            || (engine.agentReply?.streaming == true)
    }

    private var hasCaption: Bool {
        !engine.liveTranscript.isEmpty || engine.lastPrewarmTarget != nil
    }

    private var visibleReply: VoiceAgentReply? {
        guard let r = engine.agentReply, !r.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return nil
        }
        return r
    }

    /// Concrete live action verb ("Opening Mail", "Clicking Export", "Replying") if one is active.
    private var liveActionLabel: String? {
        if let target = engine.lastPrewarmTarget, !target.isEmpty {
            return "Opening \(target)"
        }
        if let statusLine = engine.hudStatusLine, !statusLine.isEmpty {
            return statusLine
        }
        if let act = engine.activeAction, !act.isEmpty {
            return act
        }
        if let reply = engine.agentReply, reply.streaming, !reply.text.isEmpty {
            return "Replying"
        }
        return nil
    }

    private var headerMode: HeaderMode {
        if state.isTyping { return .typing }
        if engine.isWaitingForUser { return .waiting }
        if isWorking {
            return liveActionLabel != nil ? .acting : .thinking
        }
        if engine.isMuted { return .muted }
        if engine.isListening || engine.isLiveCallActive { return .listening }
        return .idle
    }

    private var pebbleMood: PebbleMood {
        switch headerMode {
        case .waiting: return .waiting
        case .acting: return .acting
        case .thinking: return .thinking
        case .muted: return .muted
        case .listening: return .listening
        case .idle, .typing:
            if engine.isWaitingForUser { return .waiting }
            if isWorking { return liveActionLabel != nil ? .acting : .thinking }
            if engine.isMuted { return .muted }
            if engine.isListening || engine.isLiveCallActive { return .listening }
            return .idle
        }
    }

    private var activeBody: BodyKind {
        if let prompt = engine.hudPrompt { return .prompt(prompt.id) }
        if let handoff = engine.pendingHandoff { return .handoff(handoff.id) }
        if let card = engine.hudCard { return .card(card.id) }
        if let reply = visibleReply { return .reply(reply.pane + ":" + reply.prompt) }
        if hasCaption { return .caption }
        if isWorking, !state.isTyping, engine.backgroundPreview != nil { return .pip }
        if let response = engine.hudResponse { return .response(response.id) }
        return .none
    }

    private var hasBody: Bool { activeBody != .none }
    private var hasClarification: Bool { engine.pendingClarification != nil }
    private var showAgendaStrip: Bool {
        guard let agenda = engine.agenda else { return false }
        if agenda.intakeActive { return true }
        guard agenda.itemCount > 0 else { return false }
        if isWorking { return true }
        return agenda.items.contains {
            let st = $0.status.lowercased()
            return st == "running" || st == "in_progress" || st == "preview" || st == "previewing" || st == "awaiting_confirmation"
        }
    }
    private var hasStatusError: Bool {
        guard let e = engine.statusError else { return false }
        return !e.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    private var hasIgnoredWhisper: Bool { engine.ignoredWhisper != nil }
    private var showFollowUpEcho: Bool { engine.lastUserFollowUp != nil && visibleReply != nil }
    private var showInlineCaptionStrip: Bool {
        hasCaption && activeBody != .caption
    }
    private var hasExpandedContent: Bool {
        hasBody || hasClarification || showAgendaStrip || hasStatusError || hasIgnoredWhisper || showFollowUpEcho || showInlineCaptionStrip
    }
    private var isWaitingAmber: Bool { headerMode == .waiting }

    private var surfaceWidth: CGFloat {
        if state.isTyping || hasExpandedContent {
            return (activeBody == .pip && !hasClarification && !showAgendaStrip) ? 304 : 436
        }
        switch headerMode {
        case .typing: return 436
        case .acting: return (engine.isListening || engine.isLiveCallActive) ? 324 : 292
        case .waiting: return 288
        case .listening: return 284
        case .thinking: return (engine.isListening || engine.isLiveCallActive) ? 304 : 256
        case .muted: return 266
        case .idle: return 268
        }
    }

    private var fluidSpring: Animation {
        .spring(response: 0.28, dampingFraction: 0.90)
    }

    private var amberTint: Color {
        scheme == .dark
            ? Color(red: 0.72, green: 0.44, blue: 0.02)
            : Color(red: 0.93, green: 0.63, blue: 0.08)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: HUDLayout.cornerRadius, style: .continuous)

        VStack(spacing: 0) {
            headerRow
                .background(isWaitingAmber ? amberTint.opacity(scheme == .dark ? 0.68 : 0.34) : .clear)

            if hasStatusError, let err = engine.statusError {
                stripDivider
                errorStrip(err)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }

            if showInlineCaptionStrip {
                stripDivider
                captionBody
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }

            if let whisper = engine.ignoredWhisper {
                stripDivider
                ignoredWhisperStrip(whisper)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }

            if showFollowUpEcho, let followUp = engine.lastUserFollowUp {
                stripDivider
                followUpEchoStrip(followUp)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }

            if let clarification = engine.pendingClarification {
                stripDivider
                clarificationStrip(clarification)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }

            if showAgendaStrip, let agenda = engine.agenda {
                stripDivider
                agendaStrip(agenda)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }

            if hasBody {
                stripDivider
                connectedBody
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .frame(width: surfaceWidth, alignment: .top)
        .clipShape(shape)
        .raySurface(shape)
        .overlay(
            shape.strokeBorder(
                isWaitingAmber
                    ? Color.orange.opacity(scheme == .dark ? 0.55 : 0.45)
                    : Color.primary.opacity(scheme == .dark ? 0.14 : 0.08),
                lineWidth: isWaitingAmber ? 0.8 : 0.5
            )
        )
        .shadow(
            color: (isWaitingAmber
                ? Color.orange.opacity(scheme == .dark ? 0.28 : 0.20)
                : Color.black.opacity(scheme == .dark ? (hasExpandedContent ? 0.44 : 0.34) : (hasExpandedContent ? 0.16 : 0.12))),
            radius: hasExpandedContent ? 18 : 13,
            y: hasExpandedContent ? 7 : 4
        )
        .onHover { hovering in
            engine.hudHovered = hovering
        }
        .fixedSize(horizontal: true, vertical: true)
        .padding(.top, HUDLayout.shadowPadTop)
        .padding(.bottom, HUDLayout.shadowPadBottom)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
            if size.height > 1, abs(size.height - state.measuredSize.height) > 1 {
                state.measuredSize = CGSize(width: HUDLayout.panelWidth, height: size.height)
            }
        }
        .animation(fluidSpring, value: headerMode)
        .animation(fluidSpring, value: activeBody)
        .animation(fluidSpring, value: hasClarification)
        .animation(fluidSpring, value: showAgendaStrip)
        .animation(fluidSpring, value: surfaceWidth)
        .frame(width: HUDLayout.panelWidth, alignment: .top)
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private var stripDivider: some View {
        Rectangle()
            .fill(
                isWaitingAmber
                    ? Color.orange.opacity(0.32)
                    : Color.primary.opacity(scheme == .dark ? 0.11 : 0.08)
            )
            .frame(height: 0.5)
            .padding(.horizontal, 14)
    }

    // MARK: - Constant 42pt Top Header Bar (Zero-Jitter Native Morph)

    private var headerRow: some View {
        let isInputEmpty = state.inputText.trimmingCharacters(in: .whitespaces).isEmpty
        let waveColor: Color = engine.micPassthroughActive
            ? Color.green
            : (scheme == .dark ? Color.white.opacity(0.9) : Color.primary.opacity(0.85))
        let waitingTextColor: Color = scheme == .dark ? .white : Color(red: 0.32, green: 0.18, blue: 0.0)
        let shortcutBadge = VoiceHotkey.resolve(engine.settings.pushToTalkKey).badge
        let showShortcutBadge = (headerMode == .idle) && !hasExpandedContent && !shortcutBadge.isEmpty

        return HStack(spacing: 10) {
            ReflexPebbleAvatar(
                mood: pebbleMood,
                levels: engine.barLevels,
                passthroughActive: engine.micPassthroughActive,
                successFlashTick: engine.successFlashTick
            )
            .frame(width: 26, height: 26)

            // Center slot: fixed alignment, clipped, zero horizontal shift during expand/collapse.
            ZStack(alignment: .leading) {
                switch headerMode {
                case .typing:
                    HUDTextField(
                        text: $state.inputText,
                        placeholder: isWorking ? "Steer or interrupt Reflex…" : "Ask Reflex…",
                        focusTrigger: state.focusTrigger,
                        onSubmit: onSubmit,
                        onEscape: onCloseTyping,
                        onHistoryUp: { state.navigateHistoryUp() },
                        onHistoryDown: { state.navigateHistoryDown() }
                    )
                    .frame(height: 22)
                    .transition(.opacity)

                case .listening:
                    Button(action: onOpenTyping) {
                        HStack(spacing: 8) {
                            CenteredLiveWaveform(levels: engine.barLevels, color: waveColor)
                                .frame(height: 20)
                            if engine.micPassthroughActive {
                                Text("Mic")
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(.green)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1.5)
                                    .background(Color.green.opacity(0.14), in: Capsule())
                            }
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .transition(.opacity)

                case .thinking:
                    Button(action: onOpenTyping) {
                        HStack(spacing: 10) {
                            Text("Thinking")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            if engine.isListening || engine.isLiveCallActive {
                                CompactInlineWaveform(levels: engine.barLevels, color: waveColor)
                                    .padding(.trailing, 2)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .transition(.opacity)

                case .acting:
                    Button(action: onOpenTyping) {
                        HStack(spacing: 10) {
                            Text(liveActionLabel ?? "Working")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Spacer(minLength: 8)
                            if engine.isListening || engine.isLiveCallActive {
                                CompactInlineWaveform(levels: engine.barLevels, color: waveColor)
                                    .padding(.trailing, 2)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .transition(.opacity)

                case .waiting:
                    Text("Waiting for you")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(waitingTextColor)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .transition(.opacity)

                case .muted:
                    Button {
                        engine.toggleMute()
                    } label: {
                        HStack(spacing: 7) {
                            Text("Muted")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(.secondary)
                            Text("⌥M")
                                .font(.system(size: 10.5, weight: .medium, design: .rounded))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 6.5)
                                .padding(.vertical, 2)
                                .rayPill(Capsule())
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("Unmute microphone (⌥M)")
                    .transition(.opacity)

                case .idle:
                    Button(action: onOpenTyping) {
                        Text("Ask Reflex…")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .transition(.opacity)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .trailing) {
                // Overlaid (outside HStack layout) so it fades out cleanly in place
                // without ever sliding left when the pill widens into typing mode.
                if !shortcutBadge.isEmpty {
                    Text(shortcutBadge)
                        .font(.system(size: 10, weight: .medium, design: .rounded))
                        .foregroundStyle(.tertiary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1.5)
                        .rayPill(Capsule())
                        .opacity(showShortcutBadge ? 1 : 0)
                        .allowsHitTesting(false)
                        .animation(.easeOut(duration: 0.10), value: showShortcutBadge)
                }
            }

            // Trailing slot: constant persistent structure between idle & typing
            // so the primary circle and close button glide smoothly outward with
            // the pill's right edge — zero leftward bounce or button insertion jank.
            HStack(spacing: 6) {
                primaryTrailingButton(isInputEmpty: isInputEmpty)

                if headerMode == .idle || headerMode == .typing {
                    Button(action: headerMode == .typing ? onCloseTyping : onHideHUD) {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(headerMode == .typing ? Color.secondary : Color.primary.opacity(0.35))
                            .frame(width: 20, height: 22)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .help({
                        if headerMode == .typing { return "Close typing (Esc)" }
                        return shortcutBadge.isEmpty ? "Hide HUD" : "Hide HUD (reopen with \(shortcutBadge))"
                    }())
                }
            }
        }
        .padding(.leading, 8)
        .padding(.trailing, 8)
        .frame(height: HUDLayout.headerHeight)
    }

    @ViewBuilder
    private func primaryTrailingButton(isInputEmpty: Bool) -> some View {
        switch headerMode {
        case .thinking, .acting:
            HStack(spacing: 6) {
                // Keep the mic button always accessible while Reflex is thinking
                // or replying so the user can speak follow-ups or toggle mic anytime.
                Button {
                    if engine.settings.mode == "live_call" {
                        engine.toggleLiveCall()
                    } else {
                        engine.toggleListening()
                    }
                } label: {
                    Image(systemName: engine.isMuted ? "mic.slash.fill" : "mic.fill")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(engine.isListening ? Color.white : Color.primary.opacity(0.8))
                        .frame(width: 28, height: 28)
                        .background(
                            Circle().fill(
                                engine.isListening
                                    ? (engine.micPassthroughActive ? Color.green : Color(red: 0.18, green: 0.76, blue: 0.34))
                                    : (scheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.08))
                            )
                        )
                }
                .buttonStyle(.plain)
                .help(engine.isListening ? "Listening — speak to add or steer (click to stop mic)" : "Turn on mic while Reflex replies")

                Button {
                    if engine.isRunningCommand || (engine.daemonPhase != "idle" && engine.daemonPhase != "live_call") {
                        engine.stopActiveAction()
                    } else {
                        engine.dismissAgentReply()
                    }
                } label: {
                    circularStopGlyph
                }
                .buttonStyle(.plain)
                .help("Stop (Esc)")
            }

        case .waiting:
            Button {
                if engine.hudPrompt != nil {
                    engine.dismissHUDPrompt()
                } else {
                    engine.dismissHandoff()
                }
            } label: {
                circularStopGlyph
            }
            .buttonStyle(.plain)
            .help("Cancel / Dismiss (Esc)")

        case .muted:
            Button {
                engine.toggleMute()
            } label: {
                Image(systemName: "mic.slash.fill")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
                    .background(Color.primary.opacity(scheme == .dark ? 0.14 : 0.09), in: Circle())
            }
            .buttonStyle(.plain)
            .help("Unmute (⌥M)")

        case .listening:
            Button {
                if engine.settings.mode == "live_call" {
                    engine.toggleLiveCall()
                } else {
                    engine.toggleListening()
                }
            } label: {
                Image(systemName: engine.isLiveCallActive ? "phone.down.fill" : "mic.fill")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 28, height: 28)
                    .background(
                        Circle().fill(
                            engine.isLiveCallActive
                                ? Color.red.opacity(0.9)
                                : (engine.micPassthroughActive ? Color.green : Color(red: 0.18, green: 0.76, blue: 0.34))
                        )
                    )
            }
            .buttonStyle(.plain)
            .help(engine.isLiveCallActive ? "Hang up live call" : "Pause listening (⌥M to mute)")

        case .idle, .typing:
            let showSend = (headerMode == .typing) && !isInputEmpty
            Button {
                if showSend {
                    onSubmit()
                } else {
                    if state.isTyping { onCloseTyping() }
                    if engine.settings.mode == "live_call" {
                        engine.toggleLiveCall()
                    } else {
                        engine.toggleListening()
                    }
                }
            } label: {
                ZStack {
                    Circle()
                        .fill(
                            showSend
                                ? Color.accentColor
                                : (engine.isListening
                                    ? Color(red: 0.18, green: 0.76, blue: 0.34)
                                    : (scheme == .dark ? Color.white.opacity(0.14) : Color.black.opacity(0.08)))
                        )
                    Image(systemName: showSend ? "arrow.up" : (engine.settings.mode == "live_call" ? "phone.fill" : "mic.fill"))
                        .font(.system(size: 12, weight: showSend ? .bold : .semibold))
                        .foregroundStyle(
                            (showSend || engine.isListening)
                                ? Color.white
                                : Color.primary.opacity(0.82)
                        )
                }
                .frame(width: 28, height: 28)
                .animation(.easeOut(duration: 0.14), value: showSend)
            }
            .buttonStyle(.plain)
            .help(showSend ? "Send command (Return)" : (engine.isListening ? "Stop listening" : "Start voice control"))
        }
    }

    /// Benson-style crisp high-contrast circular ■ Stop button.
    private var circularStopGlyph: some View {
        ZStack {
            Circle()
                .fill(scheme == .dark ? Color.white.opacity(0.92) : Color.primary.opacity(0.88))
                .frame(width: 28, height: 28)
            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                .fill(scheme == .dark ? Color(white: 0.12) : Color.white)
                .frame(width: 10, height: 10)
        }
    }

    // MARK: - Connected Unfolding Body Sections

    private func errorStrip(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.orange)
            Text(message)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.primary)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Retry") {
                engine.stopListening()
                engine.startListening(fromHotkey: false)
            }
            .buttonStyle(.plain)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, 7)
            .padding(.vertical, 2.5)
            .rayPill(Capsule())

            Button {
                engine.dismissStatusError()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 18, height: 18)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Dismiss error")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }

    private func ignoredWhisperStrip(_ whisper: VoiceIgnoredWhisper) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "ear.badge.waveform")
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(.tertiary)
            Text("Ignored: \"\(whisper.text)\"")
                .font(.system(size: 11, weight: .regular))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Send ↵") {
                engine.sendIgnoredWhisperAnyway()
            }
            .buttonStyle(.plain)
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .rayPill(Capsule())
            .help("Send this utterance to Reflex anyway")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
    }

    private func followUpEchoStrip(_ text: String) -> some View {
        HStack(spacing: 6) {
            Text("You")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 5.5)
                .padding(.vertical, 1.5)
                .rayPill(Capsule())
            Text(text)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.primary.opacity(0.85))
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
    }

    private func clarificationPromptLine(_ slot: VoiceClarificationSlot) -> String {
        let q = slot.question.trimmingCharacters(in: .whitespacesAndNewlines)
        let ctrl = slot.controlName.trimmingCharacters(in: .whitespacesAndNewlines)
        if !q.isEmpty {
            if !ctrl.isEmpty,
               let val = slot.currentValue,
               !q.localizedCaseInsensitiveContains(ctrl) {
                let formatted = val.truncatingRemainder(dividingBy: 1) == 0
                    ? String(format: "%.0f", val)
                    : String(format: "%.1f", val)
                return "\(ctrl) is \(formatted). \(q)"
            }
            return q
        }
        if !ctrl.isEmpty, let val = slot.currentValue {
            let formatted = val.truncatingRemainder(dividingBy: 1) == 0
                ? String(format: "%.0f", val)
                : String(format: "%.1f", val)
            return "\(ctrl) is \(formatted). What value?"
        }
        return ctrl.isEmpty ? "What value would you like?" : "Set \(ctrl) to what value?"
    }

    private func clarificationStrip(_ slot: VoiceClarificationSlot) -> some View {
        HStack(spacing: 8) {
            Button(action: onOpenTyping) {
                HStack(spacing: 7) {
                    Image(systemName: slot.currentValue != nil ? "slider.horizontal.3" : "sparkles")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(Color.accentColor)

                    Text(clarificationPromptLine(slot))
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.tail)

                    Spacer(minLength: 4)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Click to type a value")

            Button {
                engine.dismissClarification()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 18, height: 18)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Dismiss clarification (Esc)")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }

    private func agendaStatusColor(_ item: VoiceAgendaItem) -> Color {
        switch item.status.lowercased() {
        case "done", "completed":
            return .green
        case "running", "in_progress":
            return .accentColor
        case "failed", "error", "blocked":
            return .red
        case "flagged", "awaiting_confirmation":
            return .orange
        default:
            return item.needsConfirmation ? .orange : Color.secondary.opacity(0.55)
        }
    }

    private func agendaStrip(_ agenda: VoiceAgendaSummary) -> some View {
        let visibleItems = Array(agenda.items.prefix(5))
        let totalCount = max(agenda.itemCount, agenda.items.count)
        let overflowCount = max(0, totalCount - visibleItems.count)

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle()
                    .fill(agenda.intakeActive ? Color.green : Color.accentColor)
                    .frame(width: 6, height: 6)

                Text(agenda.intakeActive ? "Agenda Intake" : "Agenda")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.secondary)

                if totalCount > 0 {
                    Text("\(totalCount)")
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 5.5)
                        .padding(.vertical, 1)
                        .rayPill(Capsule())
                }

                if agenda.flaggedCount > 0 {
                    HStack(spacing: 3) {
                        Image(systemName: "flag.fill")
                            .font(.system(size: 8.5, weight: .semibold))
                        Text("\(agenda.flaggedCount)")
                            .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    }
                    .foregroundStyle(.orange)
                    .padding(.horizontal, 5.5)
                    .padding(.vertical, 1)
                    .background(Color.orange.opacity(0.14), in: Capsule())
                }

                Spacer(minLength: 4)

                if totalCount > 0 {
                    Button {
                        engine.dispatchAgenda()
                    } label: {
                        Text("Dispatch")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 2.5)
                            .background(Color.accentColor, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .help("Start executing queued agenda items")

                    Button {
                        engine.clearAgenda()
                    } label: {
                        Text("Clear")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 7.5)
                            .padding(.vertical, 2.5)
                            .rayPill(Capsule())
                    }
                    .buttonStyle(.plain)
                    .help("Clear agenda list")
                }
            }

            if visibleItems.isEmpty {
                Text("Keep speaking — add tasks in one list…")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(visibleItems.enumerated()), id: \.element.id) { offset, item in
                        let displayNum = String(format: "%02d", item.index > 0 ? item.index : offset + 1)
                        let isDone = ["done", "completed"].contains(item.status.lowercased())

                        HStack(spacing: 7) {
                            Text(displayNum)
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .rayPill(Capsule())

                            Circle()
                                .fill(agendaStatusColor(item))
                                .frame(width: 5.5, height: 5.5)

                            Text(item.title)
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(isDone ? .secondary : .primary)
                                .strikethrough(isDone, color: .secondary.opacity(0.6))
                                .lineLimit(1)
                                .truncationMode(.tail)

                            Spacer(minLength: 4)

                            if item.needsConfirmation {
                                HStack(spacing: 3) {
                                    Image(systemName: "flag.fill")
                                        .font(.system(size: 8.5, weight: .semibold))
                                    Text("Confirm")
                                        .font(.system(size: 9.5, weight: .semibold))
                                }
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 5.5)
                                .padding(.vertical, 1.5)
                                .background(Color.orange.opacity(0.14), in: Capsule())
                                .help(item.confirmationReason ?? "Flagged for confirmation before executing")
                            }
                        }
                    }

                    if overflowCount > 0 {
                        Text("+\(overflowCount) more")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(.secondary)
                            .padding(.leading, 2)
                            .padding(.top, 1)
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
    }

    @ViewBuilder
    private var connectedBody: some View {
        switch activeBody {
        case .prompt:
            if let prompt = engine.hudPrompt {
                promptBody(prompt)
            }
        case .handoff:
            if let handoff = engine.pendingHandoff {
                handoffBody(handoff)
            }
        case .card:
            if let card = engine.hudCard {
                agentCardBody(card)
            }
        case .reply:
            if let reply = visibleReply {
                agentReplyBody(reply)
            }
        case .caption:
            captionBody
        case .pip:
            if let bg = engine.backgroundPreview {
                backgroundPiPBody(bg)
            }
        case .response:
            if let response = engine.hudResponse {
                responseBody(response)
            }
        case .none:
            EmptyView()
        }
    }

    private func agentCardBody(_ card: VoiceExternalCard) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 7) {
                Image(systemName: cardIcon(card.kind))
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(cardAccent(card.kind))

                if !card.title.isEmpty {
                    Text(FeedMarkdown.inline(card.title, fontSize: 13, baseBold: true, onDark: scheme == .dark))
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                if !card.pane.isEmpty {
                    Button {
                        engine.openPaneInReflex(card.pane)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "terminal")
                                .font(.system(size: 9.5, weight: .semibold))
                            Text("Terminal")
                                .font(.system(size: 10.5, weight: .semibold))
                        }
                        .foregroundStyle(.primary.opacity(0.85))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .rayPill(Capsule())
                    }
                    .buttonStyle(.plain)
                }

                Button {
                    engine.closeHUDCard()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Close HUD card (Esc)")
            }

            ScrollView(.vertical, showsIndicators: true) {
                FeedMarkdownView(text: card.text, fontSize: 13, onDark: scheme == .dark)
                    .equatable()
                    .foregroundStyle(.primary.opacity(0.92))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxHeight: 220)
            .fixedSize(horizontal: false, vertical: card.text.count < 320)
        }
        .padding(.horizontal, 14)
        .padding(.top, 11)
        .padding(.bottom, 12)
    }

    private func cardIcon(_ kind: String) -> String {
        switch kind {
        case "success": return "checkmark.circle.fill"
        case "error": return "exclamationmark.triangle.fill"
        case "info": return "info.circle.fill"
        default: return "sparkles"
        }
    }

    private func cardAccent(_ kind: String) -> Color {
        switch kind {
        case "success": return .green
        case "error": return .red
        case "info": return .secondary
        default: return .accentColor
        }
    }

    private func agentReplyBody(_ reply: VoiceAgentReply) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 0) {
                        FeedMarkdownView(text: reply.text, fontSize: 13, onDark: scheme == .dark)
                            .equatable()
                            .foregroundStyle(.primary.opacity(0.92))
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                        Color.clear
                            .frame(height: 1)
                            .id("reply-bottom")
                    }
                }
                .frame(maxHeight: 240)
                .fixedSize(horizontal: false, vertical: !reply.streaming && reply.text.count < 320)
                .onChange(of: reply.text.count) { _, _ in
                    if reply.streaming {
                        proxy.scrollTo("reply-bottom", anchor: .bottom)
                    }
                }
            }

            HStack(spacing: 8) {
                HStack(spacing: 5) {
                    HarnessLogo(harness: reply.harness, size: 12, tile: false)
                    Text(reply.harnessSpec)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(.secondary)
                    if reply.streaming {
                        Circle()
                            .fill(Color.accentColor)
                            .frame(width: 5, height: 5)
                    }
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .rayPill(Capsule())

                Spacer(minLength: 4)

                if !reply.pane.isEmpty {
                    Button {
                        engine.openPaneInReflex(reply.pane)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "terminal")
                                .font(.system(size: 9.5, weight: .semibold))
                            Text("Open Terminal")
                                .font(.system(size: 10.5, weight: .semibold))
                        }
                        .foregroundStyle(.primary.opacity(0.85))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3.5)
                        .rayPill(Capsule())
                    }
                    .buttonStyle(.plain)
                    .help("Open live terminal & traces for this agent")
                }

                Button {
                    engine.resetCompanionThread()
                } label: {
                    Text("New")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3.5)
                        .rayPill(Capsule())
                }
                .buttonStyle(.plain)
                .help("Start a fresh companion session")

                Button {
                    engine.dismissAgentReply()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Dismiss reply (Esc)")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 11)
        .padding(.bottom, 12)
    }

    private func promptBody(_ prompt: VoiceInteractivePrompt) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 7) {
                Text(prompt.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.primary)
                Spacer(minLength: 4)
            }

            FeedMarkdownView(text: prompt.body, fontSize: 12.5, onDark: scheme == .dark)
                .equatable()
                .foregroundStyle(.primary.opacity(0.86))
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 7) {
                ForEach(Array(prompt.options.enumerated()), id: \.offset) { idx, option in
                    let isPrimary = idx == 0
                    Button {
                        engine.answerHUDPrompt(id: prompt.id, choice: option)
                    } label: {
                        Text(option)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(isPrimary ? Color.white : Color.primary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6.5)
                            .padding(.horizontal, 10)
                            .background {
                                if isPrimary {
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(Color.orange)
                                } else {
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(Color.primary.opacity(scheme == .dark ? 0.08 : 0.06))
                                }
                            }
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 11)
        .padding(.bottom, 13)
    }

    private var captionBody: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !engine.liveTranscript.isEmpty {
                Text(engine.liveTranscript)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.primary)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let target = engine.lastPrewarmTarget {
                HStack(spacing: 5) {
                    Image(systemName: "bolt.fill")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.orange)
                    Text("Pre-warming \(target)…")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
    }

    private func backgroundPiPBody(_ bg: VoiceBackgroundPreview) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !bg.imageBase64.isEmpty,
               let data = Data(base64Encoded: bg.imageBase64),
               let nsImg = NSImage(data: data) {
                Image(nsImage: nsImg)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
                    .frame(maxWidth: .infinity)
                    .frame(height: 116)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
                    )
            }
            HStack(spacing: 6) {
                Circle()
                    .fill(Color.accentColor)
                    .frame(width: 6, height: 6)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Working in background")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text(bg.title.isEmpty ? bg.app : "\(bg.app) · \(bg.title)")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Button("Show") {
                    engine.focusApp(bg.app)
                }
                .buttonStyle(.plain)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(Color.accentColor)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .rayPill(Capsule())
            }
        }
        .padding(11)
    }

    private func responseBody(_ response: VoiceHUDResponse) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .center, spacing: 7) {
                Image(systemName: responseIcon(response.kind))
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(responseAccent(response.kind))

                Text(response.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)

                Spacer(minLength: 4)

                Button {
                    engine.dismissHUDResponse()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                }
                .buttonStyle(.plain)
            }

            if !response.message.isEmpty {
                ScrollView(.vertical, showsIndicators: true) {
                    FeedMarkdownView(text: response.message, fontSize: 12.5, onDark: scheme == .dark)
                        .equatable()
                        .foregroundStyle(.primary.opacity(0.86))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxHeight: 180)
                .fixedSize(horizontal: false, vertical: response.message.count < 260)
            }

            if !response.detail.isEmpty {
                Text(response.detail)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }

            if let askGoal = response.askAgentGoal, !askGoal.isEmpty {
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    Button {
                        engine.handoffToReflexAgent(askGoal)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "sparkles")
                                .font(.system(size: 10, weight: .semibold))
                            Text("Ask Companion")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Color.accentColor, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 11)
        .padding(.bottom, 12)
    }

    private func handoffBody(_ card: VoiceHandoffCard) -> some View {
        let isPrivacy = card.reason == "privacy_shield"
        let isReadback = card.reason == "parameter_readback"
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: isPrivacy ? "lock.shield.fill" : (isReadback ? "checkmark.shield.fill" : "hand.raised.fill"))
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(isPrivacy ? Color.purple : Color.orange)
                Text(card.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
            }

            Text(card.message)
                .font(.system(size: 12.5))
                .foregroundStyle(.secondary)
                .lineSpacing(1.5)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 8) {
                Button {
                    if isReadback {
                        engine.confirmHandoff(approved: false)
                    } else {
                        engine.dismissHandoff()
                    }
                } label: {
                    Text(isReadback ? "Cancel" : "Dismiss")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.primary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6.5)
                        .rayPill(RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)

                Button {
                    if isReadback {
                        engine.confirmHandoff(approved: true)
                    } else {
                        engine.dismissHandoff()
                    }
                } label: {
                    Text(isReadback ? "Allow" : "Take Over")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6.5)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(isPrivacy ? Color.purple : Color.orange)
                        )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 11)
        .padding(.bottom, 13)
    }

    private func responseIcon(_ kind: VoiceHUDResponse.Kind) -> String {
        switch kind {
        case .success: return "checkmark.circle.fill"
        case .escalated: return "sparkles"
        case .error: return "exclamationmark.triangle.fill"
        case .info: return "info.circle.fill"
        }
    }

    private func responseAccent(_ kind: VoiceHUDResponse.Kind) -> Color {
        switch kind {
        case .success: return .green
        case .escalated: return .accentColor
        case .error: return .red
        case .info: return .secondary
        }
    }
}

// MARK: - Animated Reflex Lazy-Bot Pebble Avatar (from scripts/make-icon.swift)

private struct ReflexPebbleAvatar: View {
    let mood: PebbleMood
    let levels: [Double]
    let passthroughActive: Bool
    let successFlashTick: Int

    @State private var glanceToggle = false
    @State private var showSuccessFlash = false

    private var peak: Double {
        levels.suffix(4).max() ?? 0.08
    }

    /// Authentic Reflex graphite-black badge (`#23252b -> #0b0c0f` from `scripts/make-icon.swift`).
    private var badgeColors: [Color] {
        switch mood {
        case .waiting:
            return [Color(red: 0.45, green: 0.25, blue: 0.02), Color(red: 0.22, green: 0.12, blue: 0.01)]
        case .muted:
            return [Color(red: 0.16, green: 0.17, blue: 0.20), Color(red: 0.08, green: 0.09, blue: 0.11)]
        default:
            return [Color(red: 0.137, green: 0.145, blue: 0.169), Color(red: 0.043, green: 0.047, blue: 0.059)]
        }
    }

    private var ringColor: Color {
        if showSuccessFlash {
            return Color.green.opacity(0.85)
        }
        switch mood {
        case .waiting:
            return Color.orange.opacity(0.85)
        case .listening where passthroughActive:
            return Color.green.opacity(0.75)
        case .listening:
            return Color.white.opacity(0.32)
        case .muted:
            return Color.white.opacity(0.08)
        default:
            return Color.white.opacity(0.14)
        }
    }

    private var eyeColor: Color {
        switch mood {
        case .waiting: return Color(red: 0.36, green: 0.19, blue: 0.02)
        case .muted: return Color(red: 0.22, green: 0.24, blue: 0.28)
        default: return Color(red: 0.078, green: 0.082, blue: 0.098)
        }
    }

    private var eyeOffset: CGSize {
        switch mood {
        case .thinking:
            return CGSize(width: glanceToggle ? 2.2 : 1.0, height: -1.4)
        case .acting:
            return CGSize(width: glanceToggle ? 1.8 : 0.8, height: 1.1)
        case .listening:
            return CGSize(width: 0.4, height: -CGFloat(min(1.2, peak * 1.6)))
        case .waiting:
            return CGSize(width: 0, height: -0.3)
        case .muted:
            return CGSize(width: 0, height: 1.4)
        case .idle:
            return CGSize(width: 0.8, height: -0.2)
        }
    }

    private var pebbleRoll: Angle {
        switch mood {
        case .muted: return .degrees(0)
        case .thinking: return .degrees(glanceToggle ? -6 : -2)
        case .acting: return .degrees(glanceToggle ? 6 : 2)
        default: return .degrees(-6)
        }
    }

    var body: some View {
        ZStack {
            // Authentic Reflex graphite-black circular badge (`#23252b -> #0b0c0f`).
            Circle()
                .fill(
                    LinearGradient(
                        colors: badgeColors,
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )

            // Reflex's signature light pebble silhouette sitting cleanly inside.
            PebbleShape()
                .fill(
                    RadialGradient(
                        colors: mood == .muted
                            ? [Color(white: 0.78), Color(white: 0.58)]
                            : [Color.white, Color(white: 0.82)],
                        center: UnitPoint(x: 0.62, y: 0.26),
                        startRadius: 1,
                        endRadius: 15
                    )
                )
                .frame(width: 19, height: 17)
                .offset(y: mood == .muted ? 1.8 : 1.2)
                .rotationEffect(pebbleRoll)

            // Expressive eyes: horizontal slit eyes (make-icon.swift) or sleepy arcs when muted.
            Group {
                if mood == .muted {
                    HStack(spacing: 3.5) {
                        SleepyEyeArc()
                            .stroke(eyeColor, style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                            .frame(width: 4.2, height: 2.4)
                        SleepyEyeArc()
                            .stroke(eyeColor, style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                            .frame(width: 4.2, height: 2.4)
                    }
                } else {
                    HStack(spacing: 3.0) {
                        Capsule()
                            .fill(eyeColor)
                            .frame(
                                width: mood == .listening ? 3.6 : 4.0,
                                height: mood == .listening ? (1.9 + CGFloat(min(1.0, peak * 1.4))) : 1.8
                            )
                        Capsule()
                            .fill(eyeColor)
                            .frame(
                                width: mood == .listening ? 3.1 : 3.4,
                                height: mood == .listening ? (1.7 + CGFloat(min(0.9, peak * 1.2))) : 1.6
                            )
                    }
                    .rotationEffect(.degrees(-8))
                }
            }
            .offset(x: eyeOffset.width, y: 1.0 + eyeOffset.height)
            .animation(.easeInOut(duration: 0.22), value: mood)
            .animation(.easeInOut(duration: 0.9), value: glanceToggle)
        }
        .clipShape(Circle())
        .overlay(
            Circle().strokeBorder(ringColor, lineWidth: showSuccessFlash ? 1.5 : 0.8)
        )
        .scaleEffect(showSuccessFlash ? 1.08 : 1.0)
        .animation(.spring(response: 0.24, dampingFraction: 0.72), value: showSuccessFlash)
        .onAppear {
            if mood == .thinking || mood == .acting {
                startGlanceLoop()
            }
        }
        .onChange(of: mood) { _, next in
            if next == .thinking || next == .acting {
                startGlanceLoop()
            } else {
                glanceToggle = false
            }
        }
        .onChange(of: successFlashTick) { _, _ in
            showSuccessFlash = true
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(800))
                showSuccessFlash = false
            }
        }
    }

    private func startGlanceLoop() {
        withAnimation(.easeInOut(duration: 0.95).repeatForever(autoreverses: true)) {
            glanceToggle = true
        }
    }
}

/// Faithful mini vector version of Reflex's pebble body from `scripts/make-icon.swift`.
private struct PebbleShape: Shape {
    func path(in rect: CGRect) -> Path {
        let w = rect.width
        let h = rect.height
        let cx = rect.midX
        var p = Path()
        p.move(to: CGPoint(x: cx, y: rect.minY))
        p.addCurve(
            to: CGPoint(x: rect.maxX, y: rect.minY + h * 0.52),
            control1: CGPoint(x: cx + w * 0.40, y: rect.minY),
            control2: CGPoint(x: rect.maxX, y: rect.minY + h * 0.22)
        )
        p.addCurve(
            to: CGPoint(x: cx, y: rect.maxY),
            control1: CGPoint(x: rect.maxX, y: rect.maxY - h * 0.16),
            control2: CGPoint(x: cx + w * 0.34, y: rect.maxY)
        )
        p.addCurve(
            to: CGPoint(x: rect.minX, y: rect.minY + h * 0.52),
            control1: CGPoint(x: cx - w * 0.34, y: rect.maxY),
            control2: CGPoint(x: rect.minX, y: rect.maxY - h * 0.16)
        )
        p.addCurve(
            to: CGPoint(x: cx, y: rect.minY),
            control1: CGPoint(x: rect.minX, y: rect.minY + h * 0.22),
            control2: CGPoint(x: cx - w * 0.40, y: rect.minY)
        )
        p.closeSubpath()
        return p
    }
}

private struct SleepyEyeArc: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        p.addQuadCurve(
            to: CGPoint(x: rect.maxX, y: rect.minY),
            control: CGPoint(x: rect.midX, y: rect.maxY)
        )
        return p
    }
}

// MARK: - Compact 5-Bar Inline Waveform (Thinking/Acting + Listening Header)

private struct CompactInlineWaveform: View {
    let levels: [Double]
    let color: Color

    private static let envelope: [Double] = [0.55, 0.85, 1.0, 0.85, 0.55]

    var body: some View {
        HStack(spacing: 2.5) {
            ForEach(0..<5, id: \.self) { i in
                let srcIdx = min(levels.count - 1, (i * levels.count) / 5)
                let raw = levels[srcIdx]
                let shaped = max(0.20, min(1.0, (0.24 + raw * 1.1) * Self.envelope[i]))
                let height = max(3.5, shaped * 14.0)
                Capsule()
                    .fill(color.opacity(0.88))
                    .frame(width: 2.5, height: height)
                    .animation(.easeOut(duration: 0.08), value: height)
            }
        }
        .frame(width: 24, height: 16)
    }
}

// MARK: - Benson-Style Centered 14-Bar Live Audio Waveform

private struct CenteredLiveWaveform: View {
    let levels: [Double]
    let color: Color

    private static let envelope: [Double] = [
        0.34, 0.48, 0.64, 0.78, 0.92, 1.00, 0.96, 1.00, 0.92, 0.78, 0.64, 0.48, 0.34, 0.26
    ]

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<14, id: \.self) { i in
                let srcIdx = min(levels.count - 1, (i * levels.count) / 14)
                let raw = levels[srcIdx]
                let shaped = max(0.16, min(1.0, (0.20 + raw * 1.15) * Self.envelope[i]))
                let height = max(3.5, shaped * 18.0)
                Capsule()
                    .fill(color)
                    .frame(width: 2.5, height: height)
                    .animation(.easeOut(duration: 0.08), value: height)
            }
        }
    }
}

// MARK: - Native AppKit TextField for Reliable Non-Activating Panel Typing

private struct HUDTextField: NSViewRepresentable {
    @Binding var text: String
    var placeholder: String
    var focusTrigger: Int
    var onSubmit: () -> Void
    var onEscape: () -> Void
    var onHistoryUp: () -> Void
    var onHistoryDown: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeNSView(context: Context) -> NSTextField {
        let field = NSTextField()
        field.isBordered = false
        field.isBezeled = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.font = .systemFont(ofSize: 13.5, weight: .regular)
        field.textColor = .labelColor
        field.placeholderString = placeholder
        field.lineBreakMode = .byTruncatingHead
        field.usesSingleLineMode = true
        field.cell?.isScrollable = true
        field.cell?.wraps = false
        field.delegate = context.coordinator
        field.stringValue = text
        DispatchQueue.main.async {
            if let win = field.window {
                if !win.isKeyWindow { win.makeKeyAndOrderFront(nil) }
                win.makeFirstResponder(field)
            }
        }
        return field
    }

    func updateNSView(_ nsView: NSTextField, context: Context) {
        context.coordinator.parent = self
        if nsView.stringValue != text {
            nsView.stringValue = text
            if let editor = nsView.currentEditor() {
                editor.selectedRange = NSRange(location: (text as NSString).length, length: 0)
            }
        }
        if nsView.placeholderString != placeholder {
            nsView.placeholderString = placeholder
        }
        if context.coordinator.lastFocusTrigger != focusTrigger {
            context.coordinator.lastFocusTrigger = focusTrigger
            DispatchQueue.main.async {
                if let win = nsView.window {
                    if !win.isKeyWindow { win.makeKeyAndOrderFront(nil) }
                    if win.firstResponder !== nsView.currentEditor() {
                        win.makeFirstResponder(nsView)
                    }
                }
            }
        }
    }

    final class Coordinator: NSObject, NSTextFieldDelegate {
        var parent: HUDTextField
        var lastFocusTrigger = -1

        init(_ parent: HUDTextField) {
            self.parent = parent
        }

        func controlTextDidChange(_ obj: Notification) {
            guard let field = obj.object as? NSTextField else { return }
            if parent.text != field.stringValue {
                parent.text = field.stringValue
            }
        }

        func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
            if commandSelector == #selector(NSResponder.insertNewline(_:)) {
                parent.onSubmit()
                return true
            }
            if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
                parent.onEscape()
                return true
            }
            if commandSelector == #selector(NSResponder.moveUp(_:)) {
                parent.onHistoryUp()
                return true
            }
            if commandSelector == #selector(NSResponder.moveDown(_:)) {
                parent.onHistoryDown()
                return true
            }
            return false
        }
    }
}
